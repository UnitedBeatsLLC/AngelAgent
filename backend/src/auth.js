// HyperNexus gateway auth (SPEC: HyperNexus sits in front - tenancy, auth,
// keys, rate limits, audit). AngelAgent's Node API is not the public edge.
// Modes (first configured wins):
//   1. SSO JWT (R2): ANGELAGENT_SSO_SECRET set -> Bearer must be a valid
//      HS256 JWT (exp required; iss/aud checked when ANGELAGENT_SSO_ISSUER /
//      ANGELAGENT_SSO_AUDIENCE are set). RS256/JWKS slots in here when the
//      kernel publishes its auth-provider contract - the kernel currently
//      reports zero auth providers and accepts any token on its context
//      endpoint, so it cannot introspect for us yet (checked 2026-11-30).
//   2. Gateway token: ANGELAGENT_AUTH_TOKEN -> shared token from the gateway
//      (Bearer or x-angelagent-gateway-token), timing-safe compared.
//   3. Unset: open dev mode (local only). Health stays public for liveness.
import {
	timingSafeEqual,
	createHmac,
	createPublicKey,
	verify as cryptoVerify,
} from "node:crypto";

function tokenMatches(provided, expected) {
	if (!provided || !expected) return false;
	const a = Buffer.from(String(provided));
	const b = Buffer.from(String(expected));
	return a.length === b.length && timingSafeEqual(a, b);
}

export function verifySsoJwt(
	token,
	secret,
	{ issuer, audience, nowMs = Date.now() } = {},
) {
	const parts = String(token || "").split(".");
	if (parts.length !== 3) return false;
	const [headerB64, claimsB64, sigB64] = parts;
	let header, claims;
	try {
		header = JSON.parse(Buffer.from(headerB64, "base64url").toString());
		claims = JSON.parse(Buffer.from(claimsB64, "base64url").toString());
	} catch {
		return false;
	}
	if (header.alg !== "HS256") return false; // RS256 via JWKS is the noted follow-up
	const expected = createHmac("sha256", secret)
		.update(`${headerB64}.${claimsB64}`)
		.digest();
	const actual = Buffer.from(sigB64, "base64url");
	if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
		return false;
	if (!claims.exp || claims.exp * 1000 <= nowMs) return false;
	if (issuer && claims.iss !== issuer) return false;
	if (audience && claims.aud !== audience) return false;
	return true;
}

// RS256 via JWKS (OIDC discovery-style): ANGELAGENT_SSO_JWKS_URL points at the
// IdP's JWKS document; keys are cached 10 minutes and selected by kid.
let jwksCache = { url: null, keys: new Map(), fetchedAt: 0 };
export async function fetchJwks(url, fetchImpl = fetch) {
	if (jwksCache.url === url && Date.now() - jwksCache.fetchedAt < 600_000)
		return jwksCache.keys;
	const res = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
	if (!res.ok) throw new Error(`jwks ${res.status}`);
	const doc = await res.json();
	const keys = new Map();
	for (const jwk of doc.keys || []) {
		try {
			keys.set(jwk.kid || "", createPublicKey({ key: jwk, format: "jwk" }));
		} catch {
			/* skip unusable keys */
		}
	}
	jwksCache = { url, keys, fetchedAt: Date.now() };
	return keys;
}

export function verifyRs256(
	token,
	publicKey,
	{ issuer, audience, nowMs = Date.now() } = {},
) {
	const parts = String(token || "").split(".");
	if (parts.length !== 3) return false;
	const [headerB64, claimsB64, sigB64] = parts;
	let header, claims;
	try {
		header = JSON.parse(Buffer.from(headerB64, "base64url").toString());
		claims = JSON.parse(Buffer.from(claimsB64, "base64url").toString());
	} catch {
		return false;
	}
	if (header.alg !== "RS256" || !publicKey) return false;
	let ok = false;
	try {
		ok = cryptoVerify(
			"SHA256",
			Buffer.from(`${headerB64}.${claimsB64}`),
			publicKey,
			Buffer.from(sigB64, "base64url"),
		);
	} catch {
		return false;
	}
	if (!ok) return false;
	if (!claims.exp || claims.exp * 1000 <= nowMs) return false;
	if (issuer && claims.iss !== issuer) return false;
	if (audience && claims.aud !== audience) return false;
	return true;
}

export async function ssoKeyFor(token, jwksUrl, fetchImpl = fetch) {
	const [headerB64] = String(token || "").split(".");
	let kid = "";
	try {
		kid = JSON.parse(Buffer.from(headerB64, "base64url").toString()).kid || "";
	} catch {
		return null;
	}
	const keys = await fetchJwks(jwksUrl, fetchImpl).catch(() => new Map());
	return keys.get(kid) || keys.values().next().value || null;
}

export function authStatus() {
	if (process.env.ANGELAGENT_SSO_JWKS_URL)
		return {
			required: true,
			mode: "sso-jwks-rs256",
			header: "Authorization: Bearer <JWT>",
		};
	if (process.env.ANGELAGENT_SSO_SECRET)
		return {
			required: true,
			mode: "sso-jwt",
			header: "Authorization: Bearer <JWT>",
		};
	const required = Boolean(process.env.ANGELAGENT_AUTH_TOKEN);
	return {
		required,
		mode: required ? "gateway-token" : "open-dev",
		header: "Authorization: Bearer <token> or x-angelagent-gateway-token",
	};
}

export async function requireGatewayAuth(req) {
	const bearer = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
	if (process.env.ANGELAGENT_SSO_JWKS_URL) {
		const key = await ssoKeyFor(bearer, process.env.ANGELAGENT_SSO_JWKS_URL);
		return verifyRs256(bearer, key, {
			issuer: process.env.ANGELAGENT_SSO_ISSUER || undefined,
			audience: process.env.ANGELAGENT_SSO_AUDIENCE || undefined,
		});
	}
	if (process.env.ANGELAGENT_SSO_SECRET) {
		return verifySsoJwt(bearer, process.env.ANGELAGENT_SSO_SECRET, {
			issuer: process.env.ANGELAGENT_SSO_ISSUER || undefined,
			audience: process.env.ANGELAGENT_SSO_AUDIENCE || undefined,
		});
	}
	const expected = process.env.ANGELAGENT_AUTH_TOKEN;
	if (!expected) return true;
	return (
		tokenMatches(bearer, expected) ||
		tokenMatches(req.headers["x-angelagent-gateway-token"], expected)
	);
}

// Optional per-IP rate limit (gateway companion control):
// ANGELAGENT_RATE_LIMIT_RPM = requests per minute per IP on /api routes.
const buckets = new Map();
// Resolve the TRUE client address. Behind the local reverse proxy (nginx ->
// 127.0.0.1:4173) the socket PEER is always loopback, so trusting it alone
// made every proxied request look local - the 2026-12-08 audit finding that
// silently defeated the claim route's loopback gate. Trust rules:
//   - forwarded headers only count when the peer is loopback (a direct
//     remote connection - Node binds *:4173 - is refused before any header
//     can be trusted);
//   - X-Forwarded-For's LAST entry is the proxy-APPENDED real client (append
//     semantics: a client can only prepend spoofed prefixes);
//   - X-Real-IP is the nginx-set fallback (proxy_set_header from $remote_addr
//     overwrites any client-supplied value).
export function clientIpOf(req) {
	const peer = String(req.socket?.remoteAddress || "");
	const xff = String(req.headers?.["x-forwarded-for"] || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	const real = String(req.headers?.["x-real-ip"] || "").trim();
	return { peer, ip: xff.at(-1) || real || peer };
}
export const isLoopback = (v) =>
	/^(::ffff:)?127\.0\.0\.1$|^::1$/.test(String(v || ""));
export function rateLimited(
	req,
	rpm = Number(process.env.ANGELAGENT_RATE_LIMIT_RPM || 0),
	nowMs = Date.now(),
) {
	if (!rpm) return false;
	const ip = clientIpOf(req).ip;
	const windowStart = Math.floor(nowMs / 60000);
	const key = `${ip}:${windowStart}`;
	const count = (buckets.get(key) || 0) + 1;
	buckets.set(key, count);
	if (buckets.size > 1000)
		for (const k of buckets.keys())
			if (!k.endsWith(`:${windowStart}`)) buckets.delete(k);
	return count > rpm;
}

// GAP-1 (docs/TENANT-BOUNDARY-MATRIX.md): tenant tokens bind a credential to
// ONE tenant. The presented Bearer is compared against every tenant's
// apiToken (timing-safe); a match both authenticates the caller and PINS it.
// The platform token (requireGatewayAuth) stays admin-scoped (any tenant).
// Returns the pinned tenant id or null (not a tenant token).
export function bearerToken(req) {
	const auth = String(req.headers?.authorization || "");
	return (
		auth.replace(/^Bearer\s+/i, "") ||
		req.headers?.["x-angelagent-gateway-token"] ||
		""
	);
}
export function tenantPinFor(req, tenants) {
	const raw = bearerToken(req);
	if (!raw) return null;
	for (const t of tenants || []) {
		if (t && t.apiToken && tokenMatches(raw, t.apiToken)) return t.id;
	}
	return null;
}

// GAP-3: noisy-neighbor control - a per-tenant request budget so one tenant
// cannot exhaust the shared gateway limit. Keyed by the PINNED or asserted
// tenant (unscoped callers share one bucket).
const tenantBuckets = new Map();
export function tenantRateLimited(
	req,
	rpm = Number(process.env.ANGELAGENT_TENANT_RATE_LIMIT_RPM || 600),
	nowMs = Date.now(),
) {
	if (!rpm) return false;
	const id =
		req.tenantPin ||
		new URL(req.url, "http://x").searchParams.get("tenant") ||
		"unscoped";
	const windowStart = Math.floor(nowMs / 60000);
	const key = `${id}:${windowStart}`;
	const count = (tenantBuckets.get(key) || 0) + 1;
	tenantBuckets.set(key, count);
	if (tenantBuckets.size > 1000)
		for (const k of tenantBuckets.keys())
			if (!k.endsWith(`:${windowStart}`)) tenantBuckets.delete(k);
	return count > rpm;
}
