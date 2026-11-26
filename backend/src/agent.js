// Agent runtime (ARCHITECTURE.md #2): sessions, side chats, heartbeat tick,
// tool gating through approvals. One session model across web/phone clients.
import { composePrompt } from './prompts.js';
import { toolAllowed } from './tools.js';

// Context guard: providers bill (and eventually reject) unbounded history.
// Keep the most recent turns; eager compaction (kernel-side, SPEC B1) replaces
// this blunt trim when the kernel loop owns the conversation.
const MAX_HISTORY_MESSAGES = 40;
const MAX_HISTORY_CHARS = 120_000;
export function trimHistory(messages) {
  let out = messages.slice(-MAX_HISTORY_MESSAGES);
  let chars = out.reduce((n, m) => n + String(m.content || '').length, 0);
  while (out.length > 1 && chars > MAX_HISTORY_CHARS) chars -= String(out.shift().content || '').length;
  return out;
}

export class AgentRuntime {
  constructor(store, gateway, sandbox) {
    this.store = store; this.gateway = gateway; this.sandbox = sandbox;
  }

  async chat({ tenant, session, userText }) {
    this.store.addMessage(session.id, { role: 'user', content: userText });
    const history = trimHistory(this.store.listMessages(session.id)
      .map(m => ({ role: m.role, content: m.content })));
    const prompt = composePrompt({ tenant, role: session.role });
    const out = await this.gateway.complete(tenant, { system: prompt.text, messages: history });
    const msg = this.store.addMessage(session.id, {
      role: 'assistant', content: out.text,
      meta: { provider: tenant.provider?.kind || 'mock', fallback: Boolean(out.fallback), promptVersion: prompt.version },
    });
    this.store.audit(tenant.id, session.userId, 'chat.turn', { sessionId: session.id, usage: out.usage });
    return { message: msg, usage: out.usage, fallback: Boolean(out.fallback) };
  }

  // Streaming variant of chat(): yields delta events as the provider produces
  // them, persists the assembled assistant message at the end (SPEC B1).
  async *chatStream({ tenant, session, userText }) {
    this.store.addMessage(session.id, { role: 'user', content: userText });
    const history = trimHistory(this.store.listMessages(session.id)
      .map(m => ({ role: m.role, content: m.content })));
    const prompt = composePrompt({ tenant, role: session.role });
    let text = '';
    let usage = { inputTokens: 0, outputTokens: 0 };
    let fallback = false;
    for await (const evt of this.gateway.streamComplete(tenant, { system: prompt.text, messages: history })) {
      if (evt.type === 'delta') { text += evt.text; yield { type: 'delta', text: evt.text }; }
      if (evt.type === 'done') { usage = evt.usage || usage; fallback = Boolean(evt.fallback); }
    }
    const msg = this.store.addMessage(session.id, {
      role: 'assistant', content: text,
      meta: { provider: tenant.provider?.kind || 'mock', fallback, promptVersion: prompt.version, streamed: true },
    });
    this.store.audit(tenant.id, session.userId, 'chat.turn', { sessionId: session.id, usage, streamed: true });
    yield { type: 'done', message: msg, usage, fallback };
  }

  // Tool attempt: gated by role scope; irreversible classes become approvals, never direct effects.
  requestTool({ tenant, session, toolName, summary, payload = {} }) {
    const check = toolAllowed(tenant, session.role, toolName);
    if (!check.allowed) {
      this.store.audit(tenant.id, session.userId, 'tool.denied', { toolName, reason: check.reason });
      return { status: 'denied', reason: check.reason };
    }
    if (check.requiresApproval) {
      const approval = this.store.createApproval({
        tenantId: tenant.id, sessionId: session.id,
        kind: check.approvalKind, summary: summary || `${toolName} requested by ${session.role}`, payload: { toolName, ...payload },
      });
      this.store.audit(tenant.id, session.userId, 'tool.approval_requested', { toolName, approvalId: approval.id });
      return { status: 'approval_required', approval };
    }
    this.store.audit(tenant.id, session.userId, 'tool.allowed', { toolName });
    return { status: 'allowed', toolName };
  }

  decideApproval({ tenant, approvalId, decision, by }) {
    const a = this.store.decideApproval(approvalId, decision, by);
    if (a) this.store.audit(tenant.id, by, `approval.${decision}`, { approvalId, kind: a.kind });
    return a;
  }

  // Heartbeat: run due scheduled tasks (creates a coordinator note; real agent runs hook here in P1+).
  heartbeat(tenantId) {
    const due = this.store.listTasks(tenantId)
      .filter(t => t.schedule && t.nextRunAt && t.nextRunAt <= new Date().toISOString() && t.status !== 'done');
    for (const t of due) {
      this.store.updateTask(t.id, { lastRunAt: new Date().toISOString(), status: 'in-progress' });
      this.store.audit(tenantId, 'heartbeat', 'task.due', { taskId: t.id, title: t.title });
    }
    return due.map(t => t.id);
  }
}
