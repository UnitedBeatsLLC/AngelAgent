// Tool gateway (ARCHITECTURE.md #4): MCP-shaped tool registry, role-scoped,
// with human approval gates on irreversible (send/purchase/delete) classes.
// HyperNexus (submodule) is the production gateway; this is the in-repo contract + dev implementation.
export const APPROVAL_KINDS = ['send', 'purchase', 'delete'];

export const TOOL_REGISTRY = [
  { name: 'memory.read', scope: 'memory', approvalClass: null, description: 'Read tenant L2 facts for the caller role' },
  { name: 'memory.write', scope: 'memory', approvalClass: null, description: 'Write a tenant L2 fact' },
  { name: 'task.create', scope: 'tasks', approvalClass: null, description: 'Create a task / scheduled task' },
  { name: 'message.send', scope: 'comms', approvalClass: 'send', description: 'Send a message outside the tenant (email/DM/SMS)' },
  { name: 'purchase.create', scope: 'money', approvalClass: 'purchase', description: 'Create a purchase/payment' },
  { name: 'record.delete', scope: 'data', approvalClass: 'delete', description: 'Delete a tenant record' },
];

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
