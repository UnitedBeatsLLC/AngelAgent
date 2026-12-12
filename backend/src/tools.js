// Tool gateway (ARCHITECTURE.md #4): MCP-shaped tool registry, role-scoped,
// with human approval gates on irreversible (send/purchase/delete) classes.
// HyperNexus (submodule) is the production gateway; this is the in-repo contract + dev implementation.
export const APPROVAL_KINDS = ['send', 'purchase', 'delete'];

export const TOOL_REGISTRY = [
  { name: 'memory.read', scope: 'memory', approvalClass: null, description: 'Read tenant L2 facts for the caller role' },
  { name: 'memory.write', scope: 'memory', approvalClass: null, description: 'Write a tenant L2 fact' },
  { name: 'memory.explain', scope: 'memory', approvalClass: null, description: 'Explain an L2 fact: source lineage and what it replaced (memory_explain)' },
  { name: 'task.create', scope: 'tasks', approvalClass: null, description: 'Create a task / scheduled task' },
  { name: 'message.send', scope: 'comms', approvalClass: 'send', description: 'Send a message outside the tenant (email/DM/SMS)' },
  { name: 'purchase.create', scope: 'money', approvalClass: 'purchase', description: 'Create a purchase/payment' },
  { name: 'record.delete', scope: 'data', approvalClass: 'delete', description: 'Delete a tenant record' },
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

export function classifyKernelTool(name) {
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
