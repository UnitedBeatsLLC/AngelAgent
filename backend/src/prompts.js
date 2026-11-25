// System-prompt stack (ARCHITECTURE.md #6): platform core -> tenant persona ->
// role overlay -> session overlay. Versioned layer objects so tenants can edit
// within platform guardrails and every composed prompt is auditable.
import { PLATFORM_CORE_PROMPT } from './tenant.js';

export const PROMPT_VERSION = '1.0.0';

export function composePrompt({ tenant, role = 'owner', sessionOverlay = '' }) {
  const roleCfg = tenant?.roles?.[role] || {};
  const layers = [
    { name: 'platform-core', version: PROMPT_VERSION, text: PLATFORM_CORE_PROMPT },
    { name: 'tenant-persona', version: PROMPT_VERSION, text: tenant?.persona || '' },
    { name: `role:${role}`, version: PROMPT_VERSION, text: roleCfg.persona || '' },
    ...(sessionOverlay ? [{ name: 'session', version: PROMPT_VERSION, text: sessionOverlay }] : []),
  ].filter(l => l.text);
  return {
    version: PROMPT_VERSION,
    layers,
    text: layers.map(l => `[${l.name}]\n${l.text}`).join('\n\n'),
  };
}

export function allowedTools(tenant, role = 'owner') {
  const tools = tenant?.roles?.[role]?.tools;
  return Array.isArray(tools) ? tools : [];
}
