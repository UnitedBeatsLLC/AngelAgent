// tests/identity.test.js - the identity layer (Robert, Dec 20, 2026:
// email / magic-link accounts, approved as proposed: Resend transport,
// 30-day sliding sessions, owner-only v1, Stripe-email auto-bind).
// The isolation contract under test: a session pins its tenant from
// the session record alone, exactly like an apiToken - cross-tenant
// reach is denied, unknown emails enumerate nothing, magic tokens are
// single-use and short-lived, sessions revoke and slide.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { sentMail } from "../backend/src/mail.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot(env = {}) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-identity-"));
	process.env.ANGELAGENT_AUTH_TOKEN = "id-operator-token";
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	process.env.ANGELAGENT_MAIL_TRANSPORT = "capture";
	for (const [k, v] of Object.entries(env)) process.env[k] = v;
	const { server } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const call = async (p, o = {}) => {
		const res = await fetch(base + p, {
			...o,
			headers: { "content-type": "application/json", ...(o.headers || {}) },
		});
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	const as = (token) => ({ authorization: `Bearer ${token}` });
	const OP = as("id-operator-token");
	const provision = async (id) => {
		// A tenant row with an apiToken - the shape demo and the billing-
		// provisioned tenants carry (the plain provision route mints no
		// tenant token; tokens arrive via the operator/billing paths).
		const r = await call("/api/tenants", {
			method: "POST",
			headers: OP,
			body: JSON.stringify({ id, name: id, apiToken: `tok-${id}`, brand: { displayName: id }, provider: { kind: "mock" } }),
		});
		assert.equal(r.status, 201, `create tenant ${id}: ${JSON.stringify(r.body)}`);
		return { ...r.body, apiToken: `tok-${id}` };
	};
	return { call, as, OP, provision, close: () => new Promise((r) => server.close(r)) };
}

const magicFor = async (app, email) => {
	const before = sentMail.length;
	const r = await app.call("/api/auth/magic", { method: "POST", body: JSON.stringify({ email }) });
	assert.equal(r.status, 200);
	assert.match(r.body.message, /If that email has a workspace/);
	return sentMail.slice(before);
};
const tokenFromMail = (m) => new URL(m.url).hash.replace("#ml=", "");

async function boundTenant(app, id, email) {
	const t = await app.provision(id);
	const r = await app.call("/api/tenant/account-email", {
		method: "PUT",
		headers: app.as(t.apiToken),
		body: JSON.stringify({ email }),
	});
	assert.equal(r.status, 200, `bind ${email}: ${JSON.stringify(r.body)}`);
	return t;
}
async function sessionFor(app, email) {
	const mails = await magicFor(app, email);
	assert.equal(mails.length, 1, `one magic mail for ${email}`);
	const ex = await app.call("/api/auth/exchange", {
		method: "POST",
		body: JSON.stringify({ token: tokenFromMail(mails[0]) }),
	});
	assert.equal(ex.status, 200, `exchange: ${JSON.stringify(ex.body)}`);
	return ex.body;
}

test("I-1 unknown email: generic 200, no mail, no token created", async () => {
	const app = await boot();
	try {
		await app.provision("id-a");
		const mails = await magicFor(app, "nobody@nowhere.example");
		assert.equal(mails.length, 0);
	} finally { await app.close(); }
});

test("I-2 bound owner email gets a magic link from the ruled sender", async () => {
	const app = await boot();
	try {
		await boundTenant(app, "id-a", "owner-a@example.com");
		const mails = await magicFor(app, "Owner-A@Example.com"); // case-insensitive
		assert.equal(mails.length, 1);
		assert.equal(mails[0].to, "owner-a@example.com");
		assert.equal(mails[0].from, "sign-in@unitedbeats.net");
		assert.ok(mails[0].url.includes("#ml="), "link carries the token in the fragment");
	} finally { await app.close(); }
});

test("I-3 exchange mints a session that pins its tenant", async () => {
	const app = await boot();
	try {
		const t = await boundTenant(app, "id-a", "owner-a@example.com");
		const s = await sessionFor(app, "owner-a@example.com");
		assert.equal(s.tenantId, "id-a");
		const me = await app.call("/api/auth/me", { headers: app.as(s.sessionToken) });
		assert.equal(me.status, 200);
		assert.equal(me.body.via, "session");
		assert.equal(me.body.email, "owner-a@example.com");
		assert.equal(me.body.tenantId, t.id);
	} finally { await app.close(); }
});

test("I-4 a magic token is single-use: replay is a generic 401", async () => {
	const app = await boot();
	try {
		await boundTenant(app, "id-a", "owner-a@example.com");
		const mails = await magicFor(app, "owner-a@example.com");
		const raw = tokenFromMail(mails[0]);
		const first = await app.call("/api/auth/exchange", { method: "POST", body: JSON.stringify({ token: raw }) });
		assert.equal(first.status, 200);
		const replay = await app.call("/api/auth/exchange", { method: "POST", body: JSON.stringify({ token: raw }) });
		assert.equal(replay.status, 401);
		const forged = await app.call("/api/auth/exchange", { method: "POST", body: JSON.stringify({ token: "not-a-real-token" }) });
		assert.equal(forged.status, 401);
	} finally { await app.close(); }
});

test("I-5 cross-tenant: a session cannot reach another workspace", async () => {
	const app = await boot();
	try {
		await boundTenant(app, "id-a", "owner-a@example.com");
		await boundTenant(app, "id-b", "owner-b@example.com");
		const sa = await sessionFor(app, "owner-a@example.com");
		const sb = await sessionFor(app, "owner-b@example.com");
		// A's session listing B's sessions: the pin scopes the list to A.
		const list = await app.call("/api/auth/sessions", { headers: app.as(sa.sessionToken) });
		assert.equal(list.status, 200);
		assert.ok(!list.body.sessions.some((x) => x.email === "owner-b@example.com"));
		// A's session deleting B's session: 404 (not theirs).
		const del = await app.call(`/api/auth/sessions/${sb.sessionToken}`, { method: "DELETE", headers: app.as(sa.sessionToken) });
		assert.equal(del.status, 404);
		// A's session claiming B's bound email: 409, never a silent move.
		const steal = await app.call("/api/tenant/account-email", {
			method: "PUT",
			headers: app.as(sa.sessionToken),
			body: JSON.stringify({ email: "owner-b@example.com" }),
		});
		assert.equal(steal.status, 409);
		// B's session still works after all of that.
		const meB = await app.call("/api/auth/me", { headers: app.as(sb.sessionToken) });
		assert.equal(meB.status, 200);
		assert.equal(meB.body.tenantId, "id-b");
	} finally { await app.close(); }
});

test("I-6 a forged session id authenticates nothing", async () => {
	const app = await boot();
	try {
		await app.provision("id-a");
		const me = await app.call("/api/auth/me", { headers: app.as("forged-session-id-1234567890") });
		assert.equal(me.status, 401);
	} finally { await app.close(); }
});

test("I-7 an expired magic token is refused", async () => {
	const app = await boot({ ANGELAGENT_MAGIC_TTL_MS: "60" });
	try {
		await boundTenant(app, "id-a", "owner-a@example.com");
		const mails = await magicFor(app, "owner-a@example.com");
		await sleep(120);
		const ex = await app.call("/api/auth/exchange", { method: "POST", body: JSON.stringify({ token: tokenFromMail(mails[0]) }) });
		assert.equal(ex.status, 401);
	} finally {
		delete process.env.ANGELAGENT_MAGIC_TTL_MS;
		await app.close();
	}
});

test("I-8 magic requests are rate-limited per email per hour", async () => {
	const app = await boot();
	try {
		await boundTenant(app, "id-a", "owner-a@example.com");
		for (let i = 0; i < 5; i++) await magicFor(app, "owner-a@example.com");
		const before = sentMail.length;
		const sixth = await magicFor(app, "owner-a@example.com");
		assert.equal(sixth.length, 0, "the 6th request sends nothing");
		assert.equal(sentMail.length, before);
	} finally { await app.close(); }
});

test("I-9 sign-out revokes the session immediately", async () => {
	const app = await boot();
	try {
		await boundTenant(app, "id-a", "owner-a@example.com");
		const s = await sessionFor(app, "owner-a@example.com");
		const out = await app.call("/api/auth/signout", { method: "POST", headers: app.as(s.sessionToken) });
		assert.equal(out.status, 200);
		assert.equal(out.body.revoked, true);
		const me = await app.call("/api/auth/me", { headers: app.as(s.sessionToken) });
		assert.equal(me.status, 401);
	} finally { await app.close(); }
});

test("I-10 the session expiry slides when the session is used", async () => {
	const app = await boot({ ANGELAGENT_SESSION_TTL_MS: "10000" });
	try {
		await boundTenant(app, "id-a", "owner-a@example.com");
		const s = await sessionFor(app, "owner-a@example.com");
		const first = Date.parse(s.expiresAt);
		await sleep(1500); // remaining 8.5s < 90% of 10s -> next use slides
		const me = await app.call("/api/auth/me", { headers: app.as(s.sessionToken) });
		assert.equal(me.status, 200);
		assert.ok(Date.parse(me.body.expiresAt) > first, `expiry slid: ${me.body.expiresAt} > ${s.expiresAt}`);
	} finally {
		delete process.env.ANGELAGENT_SESSION_TTL_MS;
		await app.close();
	}
});

test("I-11 an expired session no longer authenticates", async () => {
	const app = await boot({ ANGELAGENT_SESSION_TTL_MS: "80" });
	try {
		await boundTenant(app, "id-a", "owner-a@example.com");
		const s = await sessionFor(app, "owner-a@example.com");
		await sleep(150);
		const me = await app.call("/api/auth/me", { headers: app.as(s.sessionToken) });
		assert.equal(me.status, 401);
	} finally {
		delete process.env.ANGELAGENT_SESSION_TTL_MS;
		await app.close();
	}
});
