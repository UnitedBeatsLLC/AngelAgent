// Tenant service (ARCHITECTURE.md #1): whitelabel config, provisioning, per-tenant
// model/provider selection. SwitchBeat sells/onboards tenants; AngelAgent runs them.
export const PLATFORM_CORE_PROMPT = [
  'You are an AngelAgent agent: a governed member of the tenant\'s agentic hierarchy.',
  'Act only within your role scope. Never send, purchase, or delete anything without a named human\'s approval.',
  'Log what you do. Escalate exceptions to the coordinator. Never present a third-party model name as the product.',
].join(' ');

// Per-topic information-flow rules (Robert-confirmed 2026-11-24): visible in
// the app, agreed with employees, and a rule may only change after the change
// has been shown to the employees it affects.
export const DEFAULT_FLOW_RULES = [
  { topic: 'private-chats', visibility: 'employee-only', description: 'Employee chats are protected: only the employee sees their content.' },
  { topic: 'approvals', visibility: 'owner-visible', description: 'Approval requests and decisions (send/purchase/delete class) are visible to the owner, with the deciding name attached.' },
  { topic: 'shared-work', visibility: 'tenant-visible', description: 'Work outputs an employee shares into a team space are visible to that team.' },
  { topic: 'usage-totals', visibility: 'owner-aggregate', description: 'Owner sees usage totals and rollups with no chat content attached.' },
];

export function defaultTenant(overrides = {}) {
  return {
    id: 'demo',
    name: 'Demo Business',
    flowRules: structuredClone(DEFAULT_FLOW_RULES),
    brand: { displayName: 'Demo Business', primaryColor: '#6d28d9', logoText: 'D' },
    domain: null,
    persona: 'You are the friendly operations assistant for Demo Business.',
    roles: {
      owner: { persona: 'You advise the owner with full operational context.', tools: ['*'] },
      intake: { persona: 'You greet new leads and record their needs.', tools: ['memory.read', 'memory.write'] },
      coordinator: { persona: 'You route work to role agents and reconcile results.', tools: ['memory.read', 'task.create'] },
    },
    provider: { kind: 'mock', model: 'mock-1' }, // kind: mock | openai-compatible (BYOK or platform key)
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

export function validateTenant(t) {
  const errors = [];
  if (!t?.id) errors.push('tenant.id required');
  if (!t?.brand?.displayName) errors.push('tenant.brand.displayName required');
  if (!t?.provider?.kind) errors.push('tenant.provider.kind required');
  return errors;
}

export function seedDemoTenant(store) {
  if (!store.getTenant('demo')) {
    store.putTenant(defaultTenant());
    store.putFact({ tenantId: 'demo', role: '*', key: 'company', value: 'Demo Business - AngelAgent demo tenant' });
  }
  return store.getTenant('demo');
}
