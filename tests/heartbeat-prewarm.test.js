// heartbeat-prewarm.test.js - runbook pre-flight #3 automated at provision.
//
// The runbook's manual step: "a fresh bridge gets no traffic until its first
// dispatch... Dispatch one expected reject-notice at provision time (it's
// [QA]-ticket-safe and closes itself)." This pins the automation:
//   - leg 1 (warm): a properly signed [QA] dispatch is ACCEPTED = first real
//     traffic through the send pipeline (message.sent audit),
//   - leg 2 (notice): a [QA] dispatch into a "private-chats" channel is
//     REJECTED VISIBLY by the Gate-3 flow-rule visibility gate
//     (message.rejected audit = the expected reject-notice),
//   - the throwaway channel is deleted afterwards (self-closing: only audit
//     entries remain),
//   - the outcome is surfaced in the provision response (never silent).
//
// Run: node --test tests/heartbeat-prewarm.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-prewarm-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;
	const request = async (p, o = {}) => {
		const res = await fetch(base + p, {
			...o,
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(o.headers || {}) },
		});
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	return {
		request,
		dir,
		close: () => new Promise((r) => server.close(r)),
	};
}

const dbOf = (app) => JSON.parse(fs.readFileSync(path.join(app.dir, "db.json"), "utf8"));

test("provision runs the two-leg pre-warm and reports it in the response", async () => {
	const app = await boot();
	try {
		const res = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({
				generateIdentities: true,
				hierarchy: {
					tenantId: "prewarm-llc",
					businessName: "Prewarm LLC",
					layers: [
						{ id: "owner", kind: "owner", name: "Owner", role: "Runs it." },
						{ id: "assistant", kind: "role-agent", name: "Assistant", role: "Helps.", approver: "owner" },
					],
				},
			}),
		});
		assert.equal(res.status, 201, `provision must succeed, got ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
		assert.ok(res.body.prewarm, "the provision response must carry the pre-warm outcome (never silent)");
		assert.equal(res.body.prewarm.warmed, true, `warm leg should be accepted, got: ${JSON.stringify(res.body.prewarm)}`);
		assert.match(
			String(res.body.prewarm.notice),
			/rejected-visibly/,
			`notice leg must land the expected visible rejection, got: ${JSON.stringify(res.body.prewarm)}`,
		);

		// Audit trail: BOTH legs recorded - the warm send and the reject-notice.
		const db = dbOf(app);
		const actions = db.audit.map((e) => e.action);
		assert.ok(actions.includes("message.sent"), `warm leg must leave a message.sent audit, saw: ${JSON.stringify(actions)}`);
		assert.ok(actions.includes("message.rejected"), `notice leg must leave a message.rejected audit, saw: ${JSON.stringify(actions)}`);
		const qaBodies = db.secureMessages.filter((m) => /\[QA\]/.test(m.body || ""));
		assert.ok(qaBodies.length >= 1, "the warm dispatch body must be [QA]-labeled");

		// Self-closing: the throwaway channel is gone afterwards.
		assert.ok(!db.channels["prewarm-llc-qa-prewarm"], "the pre-warm channel must be deleted (self-closing)");
	} finally {
		await app.close();
	}
});

test("single-layer hierarchies skip the pre-warm with a stated reason", async () => {
	const app = await boot();
	try {
		const res = await app.request("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({
				generateIdentities: true,
				hierarchy: {
					tenantId: "solo-llc",
					businessName: "Solo LLC",
					layers: [{ id: "owner", kind: "owner", name: "Owner", role: "Everything." }],
				},
			}),
		});
		assert.equal(res.status, 201);
		assert.deepEqual(res.body.prewarm, { skipped: "needs 2+ generated identities" });
	} finally {
		await app.close();
	}
});
