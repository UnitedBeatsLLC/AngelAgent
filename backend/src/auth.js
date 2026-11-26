// HyperNexus gateway auth (SPEC: HyperNexus sits in front - tenancy, auth,
// keys, rate limits, audit). IronBeat's Node API is not the public edge:
// when IRONBEAT_AUTH_TOKEN is set, the gateway in front must present that
// shared token on every /api call (Bearer or x-ironbeat-gateway-token).
// Unset = open dev mode (local only). Health stays public for liveness.
import { timingSafeEqual } from 'node:crypto';

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function authStatus() {
  const required = Boolean(process.env.IRONBEAT_AUTH_TOKEN);
  return { required, mode: required ? 'gateway-token' : 'open-dev', header: 'Authorization: Bearer <token> or x-ironbeat-gateway-token' };
}

export function requireGatewayAuth(req) {
  const expected = process.env.IRONBEAT_AUTH_TOKEN;
  if (!expected) return true;
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return tokenMatches(bearer, expected) || tokenMatches(req.headers['x-ironbeat-gateway-token'], expected);
}
