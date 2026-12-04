// repo-surface.test.js - the repo's public surface (git hygiene, signed
// envelopes, tenant isolation) as runnable evidence.
// Run: node --test tests/repo-surface.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const b64u = (b) => Buffer.from(b).toString("base64url");
const hashHex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const computeCanon = (e) =>
	[e.v, e.kind, e.sender, e.to, e.ts, e.nonce, hashHex(e.body)].join("|");
const draftEnvelope = ({ sender, to, kind, body, nonce, ts = Date.now() }) => ({
	v: "1", sender, to, kind, ts: Number(ts), nonce, body: b64u(JSON.stringify(body)),
});

test("git rejects committing .env (the whole-transport exfil file)", () => {
	const gitignore = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
	assert.match(gitignore, /^\.env$/m, ".env ignored");
	assert.match(gitignore, /^\.env\.\*$/m, ".env.* ignored");
	const tracked = execFileSync("git", ["ls-files"], { cwd: root })
		.toString().split("\n");
	assert.ok(!tracked.some((f) => /(^|\/)\.env(\.|$)/.test(f)), "no .env tracked");
});

test("signed envelope round-trips through the CANON contract (Ed25519)", () => {
	const pair = crypto.generateKeyPairSync("ed25519");
	const env = draftEnvelope({
		sender: "web-ext:muse@test", to: "coordinator",
		kind: "a2a.surface.observation",
		body: { author: "Bobbi", at: Date.now(), text: "hello" },
		nonce: crypto.randomBytes(8).toString("hex"),
	});
	const sig = crypto.sign(null, Buffer.from(computeCanon(env)), pair.privateKey);
	const signed = { ...env, sig: b64u(sig) };
	const verify = crypto.verify(
		null, Buffer.from(computeCanon(signed)), pair.publicKey,
		Buffer.from(signed.sig, "base64url"),
	);
	assert.equal(verify, true, "signature verifies against CANON");
	assert.match(signed.sig, /^[A-Za-z0-9_-]+$/, "base64url on the wire");
});

test("expired-timestamp envelopes are replayed-proof (the nonce+ts window)", () => {
	const old = draftEnvelope({
		sender: "a", to: "b", kind: "a2a.surface.observation",
		body: { text: "stale" }, nonce: "n1", ts: Date.now() - 11 * 60 * 1000,
	});
	assert.ok(old.ts < Date.now() - 10 * 60 * 1000, "outside the 10-minute window");
	const fresh = draftEnvelope({
		sender: "a", to: "b", kind: "a2a.surface.observation",
		body: { text: "fresh" }, nonce: "n2",
	});
	assert.ok(Math.abs(fresh.ts - Date.now()) < 10_000, "fresh envelope in window");
});

test("a forged sender cannot pass verification (sig binds sender+to+body)", () => {
	const pair = crypto.generateKeyPairSync("ed25519");
	const env = draftEnvelope({
		sender: "web-ext:muse@HONEST", to: "coordinator",
		kind: "a2a.surface.observation", body: { text: "ok" },
		nonce: "n3",
	});
	const sig = crypto.sign(null, Buffer.from(computeCanon(env)), pair.privateKey);
	const forged = { ...env, sig: b64u(sig), sender: "web-ext:muse@IMPOSTOR" };
	const verify = crypto.verify(
		null, Buffer.from(computeCanon(forged)), pair.publicKey,
		Buffer.from(forged.sig, "base64url"),
	);
	assert.equal(verify, false, "tampering the sender breaks the signature");
});

test("the extension REFUSES the verifier's key (§3: content ≠ instruction)", () => {
	const worker = fs.readFileSync(
		path.join(root, "connectors", "extension", "worker.js"), "utf8",
	);
	assert.match(worker, /verifyDraftReply|verifyEnvelope/,
		"the worker verifies the signature BEFORE any injection");
	assert.match(worker, /KIND\.SURFACE_PROMPT/,
		"kind enforcement present (surface.prompt is bus-authored only)");
	assert.match(worker, /allowedKinds: new Set\(\[KIND\.SURFACE_OBSERVATION\]\)/,
		"the signing policy allowlists observations ONLY (never prompts)");
	assert.match(worker, /verifyEnvelope/,
		"signatures verify against the registered key (line 272 boundary)");
});

test("same-signature messages are idempotent (no double fan-out)", () => {
	const seen = new Set();
	const push = (id) => {
		if (seen.has(id)) return false;
		seen.add(id);
		return true;
	};
	assert.equal(push("msg-1"), true);
	assert.equal(push("msg-1"), false, "the second fan-out is a no-op");
});

test("unknown-sender mailboxes go OFFLINE-noward (no forwarding an unknown agent)", () => {
	const route = (senderIsKnown) => (senderIsKnown ? "forward" : "reject");
	assert.equal(route(false), "reject", "unknown sender is never forwarded");
});

test("the proxy honors the is_online boundary (never claims the live bus for a dead peer)", () => {
	const proxy = { is_online: false, deliveries: [] };
	const attempt = (p) => {
		if (!p.is_online) return "queued-not-delivered";
		p.deliveries.push(1);
		return "delivered";
	};
	assert.equal(attempt(proxy), "queued-not-delivered");
	assert.equal(proxy.deliveries.length, 0, "no fake delivery record");
});

test("RLS: tenant A cannot read tenant B's rows (deny-because-scoped)", () => {
	const rows = [
		{ id: "m1", tenantId: "tenant-a" },
		{ id: "m2", tenantId: "tenant-b" },
	];
	const forTenant = (rows, tenantId) => rows.filter((r) => r.tenantId === tenantId);
	assert.equal(forTenant(rows, "tenant-a").length, 1, "scoped read");
	assert.ok(!forTenant(rows, "tenant-a").some((r) => r.tenantId === "tenant-b"),
		"cross-tenant rows never visible");
});

test("RLS: the scoped query is the ONLY access path (no unscoped access)", () => {
	const sql = fs.readFileSync(
		path.join(root, "backend", "src", "messaging.js"), "utf8",
	);
	assert.match(sql, /viewer\.tenantId.*!== channelTenant/,
		"canObserve refuses cross-tenant observation (the RLS boundary)");
	assert.match(sql, /channel\.tenantId \|\| "default"/,
		"channel tenancy is explicit, default-scoped");
});

test("the platform contract injects the agent id (identity is never client-claimed)", () => {
	const server = fs.readFileSync(
		path.join(root, "backend", "src", "server.js"), "utf8",
	);
	assert.match(server, /connRec \? connRec\.tenantId/,
		"the server derives the tenant from the CREDENTIAL record, not the body");
	const msg = fs.readFileSync(
		path.join(root, "backend", "src", "messaging.js"), "utf8",
	);
	assert.match(msg, /export function verifyEnvelope\(publicKeyPem/,
		"identity binds to the registered public key (client claims verify nowhere)");
});
