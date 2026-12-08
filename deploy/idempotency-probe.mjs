// Idempotency probe (v0.43.18 contract) — live proof that the messaging API
// treats envelope re-delivery correctly on PRODUCTION:
//
//   1. first delivery            -> 201 Created + a fresh message id
//   2. byte-identical resubmit    -> 200 + {duplicate:true} + the SAME id
//                                   (a transport retry is not a replay; the
//                                   connector's bounded outbox retries by
//                                   design - this is the live-demo blocker's
//                                   "nonce missing or replayed" lead, fixed)
//   3. same nonce, different body -> 409 (the real attack: replay/tamper)
//   4. inbox holds EXACTLY ONE row for the nonce (§12.3 #2's invariant:
//                                   "one envelope, one delivery, ever" - which
//                                   now HOLDS UNDER RETRIES)
//
// Runs on-host like deploy/interop-proof.mjs (the gateway token lives there):
//   node deploy/idempotency-probe.mjs
// Exit 0 = all four checks pass; non-zero = contract broken (do not demo).
//
// Contract note (2026-12-08): registration is TENANT-SCOPED since the
// v0.43.17 "no silent default filing" hardening - an operator caller must
// say which tenant it registers into (?tenant= / body.tenantId), and with
// neither the route FAILS CLOSED (400). This probe registers into the demo
// tenant and labels every artifact [QA-AUDIT-TEST]. There is no agent-delete
// route (tenant teardown is intentionally nuclear), so each run leaves one
// ephemeral registered agent + one message row behind - small, labeled, and
// the price of a live contract proof.
//
// Signing mirrors interop-proof.mjs exactly (spec §2 wire: canonical string
// + raw Ed25519 sign) - an INDEPENDENT implementation, so this probe proves
// the wire contract rather than the library agreeing with itself.

import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const ANGEL = process.env.ANGELAGENT_URL || "http://127.0.0.1:4173";
const TOKEN =
	process.env.ANGELAGENT_TOKEN ||
	(() => {
		try {
			return readFileSync("/root/.angelagent-gateway-token", "utf8").trim();
		} catch {
			return "";
		}
	})();
const AUTH = {
	"content-type": "application/json",
	authorization: `Bearer ${TOKEN}`,
};

const canonical = (e) =>
	[e.sender, e.to, e.channelId, e.ts, e.nonce, e.body].join("|");
function identity() {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
		privateKeyPem: privateKey
			.export({ type: "pkcs8", format: "pem" })
			.toString(),
	};
}
const signEnv = (priv, e) =>
	sign(null, Buffer.from(canonical(e)), priv).toString("base64");

const angel = async (path, opts = {}) => {
	const r = await fetch(ANGEL + path, {
		...opts,
		headers: { ...AUTH, ...(opts.headers || {}) },
	});
	return { status: r.status, body: await r.json().catch(() => ({})) };
};

let failed = 0;
const check = (ok, label, detail) => {
	console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` (${detail})` : ""}`);
	if (!ok) failed++;
};
// A probe that hides the server's reason is a bad probe (2026-12-08: the
// 403 body said "cross-tenant send denied" while the check only printed the
// status code - one extra round trip to learn what the status meant).
const peek = (label, r) => {
	if (r.status >= 400)
		console.log(`  reason[${label}]: ${JSON.stringify(r.body).slice(0, 200)}`);
};

const id = identity();
const sender = `idempotency-probe-${Date.now()}`;
const recipient = `idempotency-probe-recv-${Date.now()}`;
const TENANT = "demo"; // labeled probe artifacts live in the demo tenant
// Register BOTH ends. The probe proves DELIVERY IDEMPOTENCY - the recipient
// is incidental - and the real `coordinator` agent lives in whatever tenant
// the deployment chose (cross-tenant sends are correctly denied, which is
// exactly what a probe hardcoded to `to: coordinator` hit on 2026-12-08).
for (const [aid, role] of [
	[sender, "worker"],
	[recipient, "coordinator"],
]) {
	const reg = await angel(`/api/agents/register?tenant=${TENANT}`, {
		method: "POST",
		body: JSON.stringify({
			id: aid,
			tenantId: TENANT,
			platform: "probe",
			role,
			publicKeyPem: id.publicKeyPem,
		}),
	});
	check(reg.status === 201 || reg.status === 200, `agent registered: ${aid}`, `status ${reg.status}`);
}

const env = {
	sender,
	to: recipient,
	channelId: "",
	ts: Date.now(),
	nonce: `probe-${Date.now()}`,
	body: JSON.stringify({
		kind: "surface.observation",
		text: "[QA-AUDIT-TEST] idempotency probe delivery #1",
	}),
};

// 1) first delivery
const r1 = await angel(`/api/messages?tenant=${TENANT}`, {
	method: "POST",
	body: JSON.stringify({ ...env, signature: signEnv(id.privateKeyPem, env) }),
});
peek("r1", r1);
check(r1.status === 201 && r1.body.id, "first delivery -> 201 + id", `status ${r1.status}`);

// 2) byte-identical resubmission = idempotent ack, same id
const r2 = await angel(`/api/messages?tenant=${TENANT}`, {
	method: "POST",
	body: JSON.stringify({ ...env, signature: signEnv(id.privateKeyPem, env) }),
});
peek("r2", r2);
check(
	r2.status === 200 && r2.body.duplicate === true && r2.body.id === r1.body.id,
	"identical resubmit -> 200 + duplicate:true + SAME id",
	`status ${r2.status} duplicate=${r2.body.duplicate} sameId=${r2.body.id === r1.body.id}`,
);

// 3) same nonce, DIFFERENT payload = replay/tamper -> hard 409
const forged = {
	...env,
	body: JSON.stringify({
		kind: "surface.observation",
		text: "[QA-AUDIT-TEST] FORGED payload",
	}),
};
const r3 = await angel(`/api/messages?tenant=${TENANT}`, {
	method: "POST",
	body: JSON.stringify({ ...forged, signature: signEnv(id.privateKeyPem, forged) }),
});
peek("r3", r3);
check(r3.status === 409, "same nonce + different body -> 409", `status ${r3.status}`);

// 4) the invariant: exactly one row for the nonce despite double submission
const inbox = await angel(`/api/messages/inbox?agent=${recipient}&tenant=${TENANT}`);
const mine = (inbox.body || []).filter((m) => m.nonce === env.nonce);
check(mine.length === 1, "one envelope, one delivery, ever", `rows=${mine.length}`);

console.log(failed === 0 ? "\nIDEMPOTENCY PROBE: CLEAN (4/4)" : `\nIDEMPOTENCY PROBE: ${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
