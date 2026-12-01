// Connector registry hardening (SPEC B4). Connectors point at external
// systems (MCP servers, APIs). Secrets never live in the registry: a
// connector carries a credentialsRef naming a vault entry, resolved by the
// gateway at call time (authd-style surrogate credentials). Registration
// rejects any payload that tries to smuggle a secret value in.
const SECRET_KEY = /(api[-_]?key|token|password|passwd|secret|private[-_]?key|authorization|cookie|credential)/i;

export function validateConnector(input) {
  const errors = [];
  if (!input?.name || !/^[a-z0-9][a-z0-9-_]{1,60}$/i.test(input.name)) errors.push('name required (letters, digits, - or _)');
  // Two connector shapes: HTTP MCP servers need a URL; stdio MCP servers need
  // a spawnable command (validated to a conservative charset — a registry entry
  // is data, and data must never smuggle a shell-anything).
  if (input?.kind === 'mcp-stdio') {
    if (!input?.command || typeof input.command !== 'string' || !/^[\w./\\:-]+$/.test(input.command)) {
      errors.push('command required for mcp-stdio connectors (plain executable path/name)');
    }
    if (input?.args && (!Array.isArray(input.args) || input.args.some((a) => typeof a !== 'string'))) {
      errors.push('args must be an array of strings');
    }
  } else if (!input?.url) {
    errors.push('url required');
  } else {
    try {
      new URL(input.url);
    } catch {
      errors.push('url must be a valid URL');
    }
  }
  if (input?.credentialsRef && !/^[a-z0-9][a-z0-9-_:.]{1,120}$/i.test(input.credentialsRef)) errors.push('credentialsRef must be a vault reference name, not a secret');
  const scan = (obj, path = '') => {
    if (!obj || typeof obj !== 'object') return;
    for (const [key, value] of Object.entries(obj)) {
      if (SECRET_KEY.test(key) && key !== 'credentialsRef') errors.push(`secret field not allowed in registry: ${path}${key} (use credentialsRef)`);
      if (value && typeof value === 'object') scan(value, `${path}${key}.`);
    }
  };
  scan(input);
  return errors;
}

export function normalizeConnector(tenantId, input) {
  return {
    tenantId,
    name: input.name,
    kind: input.kind || 'mcp',
    url: input.url || null,
    // stdio MCP transport: command + args are part of the registry record
    // (spawned with a scrubbed env by McpClient — never through a shell).
    command: input.command || null,
    args: Array.isArray(input.args) ? input.args.map(String) : [],
    scopes: Array.isArray(input.scopes) ? input.scopes.map(String) : [],
    credentialsRef: input.credentialsRef || null,
    enabled: input.enabled !== false,
    createdAt: new Date().toISOString(),
    lastProbe: null,
  };
}

// Probe a connector base URL: healthy if it answers at all (any HTTP status
// means reachable; network errors do not). Result is recorded, never throws.
export async function probeConnector(connector, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(connector.url, { method: 'GET', signal: AbortSignal.timeout(5000) });
    return { ok: true, status: res.status, at: new Date().toISOString() };
  } catch (err) {
    return { ok: false, error: String(err?.message || err), at: new Date().toISOString() };
  }
}
