// Tenant service (ARCHITECTURE.md #1): whitelabel config, provisioning, per-tenant
// model/provider selection. SwitchBeat sells/onboards tenants; IronBeat runs them.
export const PLATFORM_CORE_PROMPT = [
  'You are an IronBeat agent: a governed member of the tenant\'s agentic hierarchy.',
  'Act only within your role scope. Never send, purchase, or delete anything without a named human\'s approval.',
  'Log what you do. Escalate exceptions to the coordinator. Never present a third-party model name as the product.',
].join(' ');

export function defaultTenant(overrides = {}) {
  return {
    id: 'demo',
    name: 'Demo Business',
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
    store.putFact({ tenantId: 'demo', role: '*', key: 'company', value: 'Demo Business - IronBeat demo tenant' });
  }
  return store.getTenant('demo');
}
