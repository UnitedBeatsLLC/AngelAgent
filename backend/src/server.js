// IronBeat backend HTTP server (zero-dependency, Node >= 22).
// Serves the PWA frontend and the REST API. Data file: IRONBEAT_DB (default backend/data/ironbeat.json).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { SqliteStore } from './sqlite-store.js';
import { seedDemoTenant, validateTenant } from './tenant.js';
import { composePrompt } from './prompts.js';
import { Gateway } from './gateway.js';
import { AgentRuntime } from './agent.js';
import { SandboxManager } from './sandbox.js';
import { KernelClient } from './kernel.js';
import { VERSION } from './version.js';
import { TOOL_REGISTRY } from './tools.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url)); // ironbeat/
const FRONTEND = join(ROOT, 'frontend');
const DB_PATH = process.env.IRONBEAT_DB || join(ROOT, 'backend', 'data', 'ironbeat.json');
const store = process.env.IRONBEAT_STORE === 'sqlite'
  ? new SqliteStore(DB_PATH.replace(/\.json$/, '') + '.sqlite')
  : new Store(DB_PATH);
const gateway = new Gateway(store);
const sandbox = new SandboxManager();
const runtime = new AgentRuntime(store, gateway, sandbox);
const kernel = new KernelClient();
seedDemoTenant(store);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', ...SECURITY_HEADERS }); res.end(JSON.stringify(obj)); };
const MAX_BODY = 1_000_000; // 1 MB request cap: chat payloads never need more
const body = async req => {
  let s = '';
  for await (const c of req) { s += c; if (s.length > MAX_BODY) { const e = new Error('request body too large'); e.status = 413; throw e; } }
  if (!s) return {};
  try { return JSON.parse(s); } catch { const e = new Error('invalid JSON body'); e.status = 400; throw e; }
};
const tenantOf = req => store.getTenant(new URL(req.url, 'http://x').searchParams.get('tenant') || 'demo');

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/health') return json(res, 200, { ok: true, service: 'ironbeat', version: VERSION });
    if (p === '/api/tenant' && req.method === 'GET') {
      const t = tenantOf(req); if (!t) return json(res, 404, { error: 'tenant not found' });
      const { provider, ...safe } = t; return json(res, 200, { ...safe, providerKind: provider?.kind || 'mock' });
    }
    if (p === '/api/tenants' && req.method === 'POST') {
      const t = await body(req); const errs = validateTenant(t);
      if (errs.length) return json(res, 400, { error: errs.join('; ') });
      return json(res, 201, store.putTenant({ createdAt: new Date().toISOString(), ...t }));
    }
    if (p === '/api/prompt' && req.method === 'GET') {
      const t = tenantOf(req); if (!t) return json(res, 404, { error: 'tenant not found' });
      return json(res, 200, composePrompt({ tenant: t, role: url.searchParams.get('role') || 'owner' }));
    }
    if (p === '/api/tools') return json(res, 200, { tools: TOOL_REGISTRY });
    if (p === '/api/kernel') return json(res, 200, await kernel.health());
    if (p === '/api/kernel/tools') {
      try { return json(res, 200, { tools: await kernel.listTools(64) }); }
      catch (err) { return json(res, 502, { error: String(err?.message || err), tools: [] }); }
    }
    if (p === '/api/sandbox') return json(res, 200, sandbox.capabilities());
    if (p === '/api/sandbox/sessions' && req.method === 'POST') {
      const b = await body(req);
      return json(res, 201, await sandbox.create(b.userId || 'demo-user'));
    }
    const sbMatch = p.match(/^\/api\/sandbox\/sessions\/([\w-]+)\/(exec|snapshot|rollback|pause|destroy)$/);
    if (sbMatch && req.method === 'POST') {
      const b = await body(req);
      try {
        if (sbMatch[2] === 'exec') return json(res, 200, await sandbox.exec(sbMatch[1], b.cmd, b.args || []));
        if (sbMatch[2] === 'snapshot') return json(res, 200, await sandbox.snapshot(sbMatch[1]));
        if (sbMatch[2] === 'rollback') return json(res, 200, await sandbox.rollback(sbMatch[1], b.snapshot));
        if (sbMatch[2] === 'pause') return json(res, 200, await sandbox.pause(sbMatch[1]));
        return json(res, 200, await sandbox.destroy(sbMatch[1]));
      } catch (err) { return json(res, 400, { error: String(err?.message || err) }); }
    }
    if (p === '/api/sessions' && req.method === 'GET') {
      const t = tenantOf(req); return json(res, 200, store.listSessions(t.id, url.searchParams.get('user') || 'demo-user'));
    }
    if (p === '/api/sessions' && req.method === 'POST') {
      const b = await body(req); const t = store.getTenant(b.tenantId || 'demo');
      if (!t) return json(res, 404, { error: 'tenant not found' });
      return json(res, 201, store.createSession({ tenantId: t.id, userId: b.userId || 'demo-user', role: b.role || 'owner', parentId: b.parentId || null, title: b.title || '' }));
    }
    const sessMatch = p.match(/^\/api\/sessions\/([\w-]+)$/);
    if (sessMatch && req.method === 'GET') {
      const s = store.getSession(sessMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      // Employee-chat privacy (Bobbi spec, BRANDED_APP_DISCUSSION.md): employee-private by
      // default. The owner sees approvals + aggregates, never another employee's chat content.
      const asUser = url.searchParams.get('user');
      if (asUser && asUser !== s.userId) {
        return json(res, 200, { session: s, messages: [], privacy: 'employee-private', note: 'Chat content is visible only to its employee; owner surface is approvals + aggregates.' });
      }
      return json(res, 200, { session: s, messages: store.listMessages(s.id) });
    }
    const streamMatch = p.match(/^\/api\/sessions\/([\w-]+)\/chat\/stream$/);
    if (streamMatch && req.method === 'POST') {
      const s = store.getSession(streamMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      const t = store.getTenant(s.tenantId); const b = await body(req);
      if (!b.text) return json(res, 400, { error: 'text required' });
      if (String(b.text).length > 32_000) return json(res, 413, { error: 'text too long (max 32000 chars)' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const send = evt => res.write(`data: ${JSON.stringify(evt)}\n\n`);
      try {
        for await (const evt of runtime.chatStream({ tenant: t, session: s, userText: b.text })) send(evt);
      } catch (err) { send({ type: 'error', error: String(err?.message || err) }); }
      return res.end();
    }
    const toolsChatMatch = p.match(/^\/api\/sessions\/([\w-]+)\/chat\/tools$/);
    if (toolsChatMatch && req.method === 'POST') {
      const s = store.getSession(toolsChatMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      const t = store.getTenant(s.tenantId); const b = await body(req);
      if (!b.text) return json(res, 400, { error: 'text required' });
      if (String(b.text).length > 32_000) return json(res, 413, { error: 'text too long (max 32000 chars)' });
      return json(res, 200, await runtime.chatWithTools({ tenant: t, session: s, userText: b.text }));
    }
    const toolsStreamMatch = p.match(/^\/api\/sessions\/([\w-]+)\/chat\/tools\/stream$/);
    if (toolsStreamMatch && req.method === 'POST') {
      const s = store.getSession(toolsStreamMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      const t = store.getTenant(s.tenantId); const b = await body(req);
      if (!b.text) return json(res, 400, { error: 'text required' });
      if (String(b.text).length > 32_000) return json(res, 413, { error: 'text too long (max 32000 chars)' });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const send = evt => res.write(`data: ${JSON.stringify(evt)}\n\n`);
      try {
        for await (const evt of runtime.chatWithToolsStream({ tenant: t, session: s, userText: b.text })) send(evt);
      } catch (err) { send({ type: 'error', error: String(err?.message || err) }); }
      return res.end();
    }
    if (p === '/api/objectives' && req.method === 'GET') { const t = tenantOf(req); return json(res, 200, store.listTasks(t.id).filter(x => x.objectivePrompt)); }
    if (p === '/api/objectives' && req.method === 'POST') {
      const b = await body(req); const t = (b.tenantId && store.getTenant(b.tenantId)) || tenantOf(req);
      if (!t) return json(res, 404, { error: 'tenant not found' });
      if (!b.title || !b.prompt) return json(res, 400, { error: 'title and prompt required' });
      return json(res, 201, store.createTask({ tenantId: t.id, title: b.title, objectivePrompt: b.prompt, schedule: b.schedule || { everyMinutes: 60 } }));
    }
    if (p === '/api/objectives/run' && req.method === 'POST') { const t = tenantOf(req); return json(res, 200, { ran: await runtime.runObjectives(t) }); }
    const subMatch = p.match(/^\/api\/sessions\/([\w-]+)\/subagents$/);
    if (subMatch && req.method === 'GET') {
      const s = store.getSession(subMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      return json(res, 200, store.listSessions(s.tenantId, s.userId).filter(x => x.parentId === s.id));
    }
    if (subMatch && req.method === 'POST') {
      const s = store.getSession(subMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      const t = store.getTenant(s.tenantId); const b = await body(req);
      if (!b.task) return json(res, 400, { error: 'task required' });
      return json(res, 201, await runtime.spawnSubagent({ tenant: t, session: s, task: b.task, useTools: Boolean(b.tools) }));
    }
    const transcriptMatch = p.match(/^\/api\/sessions\/([\w-]+)\/transcript$/);
    if (transcriptMatch && req.method === 'GET') {
      const s = store.getSession(transcriptMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      res.writeHead(200, { 'content-type': 'text/plain', ...SECURITY_HEADERS });
      return res.end(runtime.transcript(s.id));
    }
    const ckptMatch = p.match(/^\/api\/sessions\/([\w-]+)\/checkpoints$/);
    if (ckptMatch && req.method === 'GET') {
      const s = store.getSession(ckptMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      return json(res, 200, store.listCheckpoints(s.id).map(c => ({ id: c.id, status: c.status, iteration: c.iteration, pending: c.pending?.toolCall?.name || null, updatedAt: c.updatedAt })));
    }
    const chatMatch = p.match(/^\/api\/sessions\/([\w-]+)\/chat$/);
    if (chatMatch && req.method === 'POST') {
      const s = store.getSession(chatMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      const t = store.getTenant(s.tenantId); const b = await body(req);
      if (!b.text) return json(res, 400, { error: 'text required' });
      if (String(b.text).length > 32_000) return json(res, 413, { error: 'text too long (max 32000 chars)' });
      return json(res, 200, await runtime.chat({ tenant: t, session: s, userText: b.text }));
    }
    const toolMatch = p.match(/^\/api\/sessions\/([\w-]+)\/tools$/);
    if (toolMatch && req.method === 'POST') {
      const s = store.getSession(toolMatch[1]); if (!s) return json(res, 404, { error: 'session not found' });
      const t = store.getTenant(s.tenantId); const b = await body(req);
      return json(res, 200, runtime.requestTool({ tenant: t, session: s, toolName: b.toolName, summary: b.summary, payload: b.payload || {} }));
    }
    if (p === '/api/tasks' && req.method === 'GET') { const t = tenantOf(req); return json(res, 200, store.listTasks(t.id)); }
    if (p === '/api/tasks' && req.method === 'POST') {
      const b = await body(req); const t = store.getTenant(b.tenantId || 'demo');
      return json(res, 201, store.createTask({ tenantId: t.id, sessionId: b.sessionId || null, title: b.title, schedule: b.schedule || null }));
    }
    const taskMatch = p.match(/^\/api\/tasks\/([\w-]+)$/);
    if (taskMatch && req.method === 'PATCH') {
      const b = await body(req); const t = store.updateTask(taskMatch[1], b);
      return t ? json(res, 200, t) : json(res, 404, { error: 'task not found' });
    }
    if (p === '/api/approvals' && req.method === 'GET') { const t = tenantOf(req); return json(res, 200, store.listApprovals(t.id, url.searchParams.get('status'))); }
    const apprMatch = p.match(/^\/api\/approvals\/([\w-]+)\/decide$/);
    if (apprMatch && req.method === 'POST') {
      const b = await body(req); const t = tenantOf(req);
      const a = runtime.decideApproval({ tenant: t, approvalId: apprMatch[1], decision: b.decision === 'approved' ? 'approved' : 'denied', by: b.by || 'owner' });
      if (!a) return json(res, 404, { error: 'approval not found' });
      // Tool-loop approvals resume their checkpointed turn on decision.
      if (a.payload?.kernelTool && a.payload?.checkpointId) {
        const s = store.getSession(a.sessionId);
        const resumed = s ? await runtime.resumeAfterApproval({ tenant: store.getTenant(a.tenantId) || t, session: s, approval: a }) : null;
        return json(res, 200, { approval: a, resumed });
      }
      return json(res, 200, a);
    }
    if (p === '/api/memory/search' && req.method === 'GET') {
      const t = tenantOf(req); const q = url.searchParams.get('q') || '';
      if (!q) return json(res, 400, { error: 'q required' });
      return json(res, 200, store.searchFacts(t.id, q, url.searchParams.get('role') || '*', Number(url.searchParams.get('limit') || 10)));
    }
    if (p === '/api/memory' && req.method === 'GET') { const t = tenantOf(req); return json(res, 200, store.getFacts(t.id, url.searchParams.get('role') || '*').map(({ embedding, ...f }) => f)); }
    if (p === '/api/memory' && req.method === 'POST') {
      const b = await body(req); const t = store.getTenant(b.tenantId || 'demo');
      return json(res, 201, store.putFact({ tenantId: t.id, role: b.role || '*', key: b.key, value: b.value }));
    }
    if (p === '/api/heartbeat' && req.method === 'POST') { const t = tenantOf(req); return json(res, 200, { dueTaskIds: runtime.heartbeat(t.id) }); }
    if (p === '/api/meter') return json(res, 200, gateway.meter.slice(-100));

    // static PWA frontend
    const rel = p === '/' ? 'index.html' : p.replace(/^\//, '');
    const file = normalize(join(FRONTEND, rel));
    if (!file.startsWith(FRONTEND) || !existsSync(file)) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', ...SECURITY_HEADERS });
    return res.end(await readFile(file));
  } catch (err) {
    return json(res, err.status || 500, { error: String(err?.message || err) });
  }
});

const port = Number(process.env.PORT || 4173);
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  server.listen(port, () => console.log(`IronBeat backend on http://localhost:${port} (tenant: demo, provider: mock)`));
}
export { server, store, runtime };
