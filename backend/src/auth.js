// HyperNexus gateway auth (SPEC: HyperNexus sits in front - tenancy, auth,
// keys, rate limits, audit). IronBeat's Node API is not the public edge.
// Modes (first configured wins):
//   1. SSO JWT (R2): IRONBEAT_SSO_SECRET set -> Bearer must be a valid
//      HS256 JWT (exp required; iss/aud checked when IRONBEAT_SSO_ISSUER /
//      IRONBEAT_SSO_AUDIENCE are set). RS256/JWKS slots in here when the
//      kernel publishes its auth-provider contract - the kernel currently
//      reports zero auth providers and accepts any token on its context
//      endpoint, so it cannot introspect for us yet (checked 2026-11-30).
//   2. Gateway token: IRONBEAT_AUTH_TOKEN -> shared token from the gateway
//      (Bearer or x-ironbeat-gateway-token), timing-safe compared.
//   3. Unset: open dev mode (local only). Health stays public for liveness.
import { timingSafeEqual, createHmac } from 'node:crypto';

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifySsoJwt(token, secret, { issuer, audience, nowMs = Date.now() } = {}) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return false;
  const [headerB64, claimsB64, sigB64] = parts;
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString());
    claims = JSON.parse(Buffer.from(claimsB64, 'base64url').toString());
  } catch { return false; }
  if (header.alg !== 'HS256') return false; // RS256 via JWKS is the noted follow-up
  const expected = createHmac('sha256', secret).update(`${headerB64}.${claimsB64}`).digest();
  const actual = Buffer.from(sigB64, 'base64url');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
  if (!claims.exp || claims.exp * 1000 <= nowMs) return false;
  if (issuer && claims.iss !== issuer) return false;
  if (audience && claims.aud !== audience) return false;
  return true;
}

export function authStatus() {
  if (process.env.IRONBEAT_SSO_SECRET) return { required: true, mode: 'sso-jwt', header: 'Authorization: Bearer <JWT>' };
  const required = Boolean(process.env.IRONBEAT_AUTH_TOKEN);
  return { required, mode: required ? 'gateway-token' : 'open-dev', header: 'Authorization: Bearer <token> or x-ironbeat-gateway-token' };
}

export function requireGatewayAuth(req) {
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (process.env.IRONBEAT_SSO_SECRET) {
    return verifySsoJwt(bearer, process.env.IRONBEAT_SSO_SECRET, {
      issuer: process.env.IRONBEAT_SSO_ISSUER || undefined,
      audience: process.env.IRONBEAT_SSO_AUDIENCE || undefined,
    });
  }
  const expected = process.env.IRONBEAT_AUTH_TOKEN;
  if (!expected) return true;
  return tokenMatches(bearer, expected) || tokenMatches(req.headers['x-ironbeat-gateway-token'], expected);
}

// Optional per-IP rate limit (gateway companion control):
// IRONBEAT_RATE_LIMIT_RPM = requests per minute per IP on /api routes.
const buckets = new Map();
export function rateLimited(req, rpm = Number(process.env.IRONBEAT_RATE_LIMIT_RPM || 0), nowMs = Date.now()) {
  if (!rpm) return false;
  const ip = req.socket?.remoteAddress || 'unknown';
  const windowStart = Math.floor(nowMs / 60000);
  const key = `${ip}:${windowStart}`;
  const count = (buckets.get(key) || 0) + 1;
  buckets.set(key, count);
  if (buckets.size > 1000) for (const k of buckets.keys()) if (!k.endsWith(`:${windowStart}`)) buckets.delete(k);
  return count > rpm;
}
