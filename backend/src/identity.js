// Identity layer (Robert, Dec 19-20, 2026: email / magic-link accounts
// so no token is ever pasted; design approved as proposed).
//
// The token layer stays underneath: a tenant apiToken remains the
// operator/fallback credential and the tenant pin mechanism is
// unchanged. This layer adds, on top:
//   accounts     - one owner email per tenant (v1), bound either by
//                  the Stripe checkout email (auto-bind, set on the
//                  tenant as billingEmail by the webhook), lazily on
//                  first magic request, or explicitly by the tenant
//                  via PUT /api/tenant/account-email.
//   loginTokens  - single-use, 15-minute magic links. Only the
//                  SHA-256 hash is stored; the raw token exists only
//                  in the emailed URL fragment (#ml=...), so it never
//                  lands in server logs.
//   authSessions - 30-day SLIDING sessions minted by an exchange.
//                  The session id is the bearer credential; the
//                  gateway resolves it to the tenant pin from this
//                  record alone (sessionPinFor), never from client
//                  input. Revocable per session.
// Isolation contract: a session can only ever pin its own tenant -
// every downstream pin rule (deny-because-scoped, needTenant,
// cross-tenant 404s) applies to it exactly as to an apiToken.
import { randomBytes, createHash } from "node:crypto";

export const normalizeEmail = (e) => String(e || "").trim().toLowerCase();
export const isEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e || "");
const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");

export const magicTtlMs = (env = process.env) =>
	Number(env.ANGELAGENT_MAGIC_TTL_MS) > 0
		? Number(env.ANGELAGENT_MAGIC_TTL_MS)
		: 15 * 60000;
export const sessionTtlMs = (env = process.env) =>
	Number(env.ANGELAGENT_SESSION_TTL_MS) > 0
		? Number(env.ANGELAGENT_SESSION_TTL_MS)
		: 30 * 86400000;
export const MAGIC_RATE_PER_HOUR = 5;

// Resolve an email to its account, lazily binding the Stripe checkout
// email on first use (the design's seed path). Returns null when the
// email is malformed or bound to nothing.
export function resolveAccount(store, email) {
	const em = normalizeEmail(email);
	if (!isEmail(em)) return null;
	const acct = store.getAccount(em);
	if (acct) return acct;
	const t = store
		.listTenants()
		.find((x) => x.billingEmail && normalizeEmail(x.billingEmail) === em);
	if (t) return store.bindAccount(em, t.id);
	return null;
}

// Mint a magic token for a known email. Returns { raw, account }, or
// { rateLimited: true, account }, or null for unknown emails - the
// route answers identically in every case (no enumeration).
export function requestMagicToken(store, email, now = Date.now()) {
	const account = resolveAccount(store, email);
	if (!account) return null;
	if (
		store.countRecentLoginTokens(account.email, now - 3600000) >=
		MAGIC_RATE_PER_HOUR
	)
		return { rateLimited: true, account };
	const raw = randomBytes(32).toString("base64url");
	store.putLoginToken({
		tokenHash: sha256(raw),
		email: account.email,
		tenantId: account.tenantId,
		createdAtMs: now,
		expiresAtMs: now + magicTtlMs(),
		usedAt: null,
	});
	return { raw, account };
}

// Exchange a raw magic token for a session. Single-use, expiry-checked;
// any failure returns null and the route answers one generic 401.
export function exchangeMagicToken(store, raw, now = Date.now()) {
	if (!raw) return null;
	const rec = store.getLoginToken(sha256(raw));
	if (!rec || rec.usedAt || rec.expiresAtMs <= now) return null;
	store.consumeLoginToken(rec.tokenHash);
	const ttl = sessionTtlMs();
	const session = store.createAuthSession({
		id: randomBytes(32).toString("base64url"),
		tenantId: rec.tenantId,
		email: rec.email,
		createdAtMs: now,
		lastSeenAt: new Date(now).toISOString(),
		expiresAtMs: now + ttl,
		revoked: false,
	});
	store.touchAccount(rec.email);
	return session;
}

// Gateway wiring: a live session bearer pins its tenant. Slides the
// expiry forward when the session is used (30-day sliding window).
export function sessionPinFor(store, bearer, now = Date.now()) {
	if (!bearer) return null;
	const s = store.getAuthSession(String(bearer));
	if (!s) return null;
	store.slideAuthSession(s.id, now, sessionTtlMs());
	return s;
}
