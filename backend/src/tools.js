// Tool gateway (ARCHITECTURE.md #4): MCP-shaped tool registry, role-scoped,
// with human approval gates on irreversible (send/purchase/delete) classes.
// HyperNexus (submodule) is the production gateway; this is the in-repo contract + dev implementation.
export const APPROVAL_KINDS = ['send', 'purchase', 'delete'];

export const TOOL_REGISTRY = [
  { name: 'memory.read', scope: 'memory', approvalClass: null, description: 'Read tenant L2 facts for the caller role' },
  { name: 'memory.write', scope: 'memory', approvalClass: null, description: 'Write a tenant L2 fact' },
  { name: 'memory.explain', scope: 'memory', approvalClass: null, description: 'Explain an L2 fact: source lineage and what it replaced (memory_explain)' },
  { name: 'memory.forget', scope: 'memory', approvalClass: null, description: 'Soft-forget an L2 fact by key: stops being retrieved, stays in history, reversible (memory_forget)' },
  { name: 'task.create', scope: 'tasks', approvalClass: null, description: 'Create a task / scheduled task' },
  { name: 'message.send', scope: 'comms', approvalClass: 'send', description: 'Send a message outside the tenant (email/DM/SMS)' },
  { name: 'purchase.create', scope: 'money', approvalClass: 'purchase', description: 'Create a purchase/payment' },
  { name: 'record.delete', scope: 'data', approvalClass: 'delete', description: 'Delete a tenant record' },
  { name: 'artifact.create', scope: 'artifacts', approvalClass: null, description: 'Create an artifact (markdown/code/html/text) in the workspace canvas panel' },
  { name: 'artifact.read', scope: 'artifacts', approvalClass: null, description: 'Read an artifact by id from the workspace canvas panel' },
];

// Agent-facing connector tools (A9 follow-up): the tool loop dispatches these
// LOCALLY through mcp-client.js, not through the kernel. Discovery is safe;
// connector.call is an external effect and always carries an approval intent.
export const CONNECTOR_TOOL_DEFS = [
  {
    name: 'connector.list',
    description:
      'List registered connectors for this tenant (name and kind only; no credentials).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'connector.tools',
    description:
      'List the tools a registered connector exposes (live MCP tools/list).',
    input_schema: {
      type: 'object',
      properties: { connector: { type: 'string' } },
      required: ['connector'],
    },
  },
  {
    name: 'connector.call',
    description:
      'Call a tool on a registered connector. Requires human approval before it runs.',
    input_schema: {
      type: 'object',
      properties: {
        connector: { type: 'string' },
        tool: { type: 'string' },
        arguments: { type: 'object' },
      },
      required: ['connector', 'tool'],
    },
  },
];

// Tenant-local memory tools (TOOL_REGISTRY memory.*): executed by the
// agent runtime against the tenant fact store, never through the kernel
// (the kernel lists memory.* names it cannot execute - 503 "unsupported
// tool fallback", found live 2026-12-31). Schemas mirror the registry
// descriptions so the model can call them properly.
export const MEMORY_TOOL_DEFS = [
  {
    name: 'memory.read',
    description: 'Search tenant L2 facts (long-term memory) for the caller role. Returns matching key/value facts.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look up' },
        limit: { type: 'number', description: 'Max facts to return (default 10)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory.write',
    description: 'Write a tenant L2 fact (long-term memory). Same key overwrites, keeping version history.',
    input_schema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        value: { type: 'string' },
      },
      required: ['key', 'value'],
    },
  },
  {
    name: 'memory.explain',
    description: 'Explain an L2 fact by id: its source lineage and what it replaced.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
      },
      required: ['id'],
    },
  },
  {
    name: 'memory.forget',
    description: 'Soft-forget a tenant L2 fact by key: it stops being retrieved in future turns but remains stored with its history and can be revived by re-stating it. Use when the user asks to forget something. Distinct from deletion.',
    input_schema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'The fact key to forget (as shown by memory.read)' },
      },
      required: ['key'],
    },
  },
];
// Tenant-local artifact tools (parity S2 canvas): executed by the agent
// runtime against the tenant artifact store, never through the kernel.
// artifact.create/read carry approvalClass null in the registry - they
// only touch the tenant's own panel content, so no gate.
export const ARTIFACT_TOOL_DEFS = [
  {
    name: 'artifact.create',
    description: 'Create an artifact in the workspace canvas panel: a titled document the user can open beside the chat. Use for reports, drafts, code, pages, or any sizable content worth keeping visible instead of burying in a chat message.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        kind: { type: 'string', enum: ['markdown', 'code', 'html', 'text'], description: 'How the panel renders it (default markdown)' },
        content: { type: 'string' },
        sessionId: { type: 'string', description: 'Optional session id to attach the artifact to' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'artifact.read',
    description: 'Read an artifact by id (from artifact.create or the panel). Returns title, kind, and full content.',
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
      },
      required: ['id'],
    },
  },
];

// Kernel MCP tools (SPEC B1 part 2): read-only tools run directly; anything
// effectful or unknown fails closed into an approval intent.
const SAFE_KERNEL_TOOLS = new Set([
  'echo', 'ls', 'read', 'read_file', 'grep', 'search', 'find', 'repomap',
  'codebase_search', 'codebase_outline', 'repograph_search', 'repograph_definitions',
  'repograph_find_references', 'memory_fts_search', 'memory_stats', 'search_memory',
  'get_system_stats', 'list_processes', 'harness_doctor', 'observability_summary',
  'skills_summary', 'mcp_list_tools', 'mcp_list_servers', 'mcp_status', 'billing_status',
  'system_status', 'hello_world', 'memory_scratchpad_get', 'repograph_stats',
]);

export function classifyKernelTool(name, input = {}) {
  // Connector tools (dispatched locally via mcp-client, not the kernel).
  // Discovery is safe; connector.call FAILS CLOSED to an approval intent,
  // with the approval kind classified from the inner connector tool name.
  if (name === 'connector.list' || name === 'connector.tools')
    return { requiresApproval: false, approvalKind: null };
  if (name === 'connector.call') {
    const inner = String(input.tool || '');
    if (/(delete|remove|purge|kill|destroy)/i.test(inner))
      return { requiresApproval: true, approvalKind: 'delete' };
    if (/(purchase|pay|checkout|billing|invoice|card)/i.test(inner))
      return { requiresApproval: true, approvalKind: 'purchase' };
    return { requiresApproval: true, approvalKind: 'send' };
  }
  // Tenant-local memory tools: dispatched by the runtime against the
  // tenant's own fact store (see MEMORY_TOOL_DEFS). The registry marks
  // them approvalClass null - no gate.
  if (name === 'memory.read' || name === 'memory.write' || name === 'memory.explain' || name === 'memory.forget')
    return { requiresApproval: false, approvalKind: null };
  // Tenant-local artifact tools: same doctrine (registry approvalClass
  // null) - dispatched by the runtime against the tenant artifact store.
  if (name === 'artifact.create' || name === 'artifact.read')
    return { requiresApproval: false, approvalKind: null };
  if (SAFE_KERNEL_TOOLS.has(name)) return { requiresApproval: false, approvalKind: null };
  if (/(delete|remove|purge|kill|destroy)/i.test(name)) return { requiresApproval: true, approvalKind: 'delete' };
  if (/(purchase|pay|checkout|billing|invoice|card)/i.test(name)) return { requiresApproval: true, approvalKind: 'purchase' };
  return { requiresApproval: true, approvalKind: 'send' };
}

const BY_NAME = Object.fromEntries(TOOL_REGISTRY.map(t => [t.name, t]));
export const getTool = name => BY_NAME[name] || null;

export function toolAllowed(tenant, role, toolName) {
  const t = getTool(toolName);
  if (!t) return { allowed: false, reason: 'unknown tool' };
  const allowed = tenant?.roles?.[role]?.tools || [];
  if (!(allowed.includes('*') || allowed.includes(toolName))) {
    return { allowed: false, reason: `role ${role} lacks ${toolName}` };
  }
  return { allowed: true, requiresApproval: Boolean(t.approvalClass), approvalKind: t.approvalClass };
}
