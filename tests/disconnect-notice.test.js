// disconnect-notice.test.js - R-2: disconnects are no longer SILENT.
//
// The rehearsal recorded "R-2: agent key-capability disconnects are SILENT -
// no warning in the workspace; add a disconnect warning (bureau notice) when a
// connected integration stops sending." The staleness flag already existed
// server-side (messaging.discover marks agents stale past 24h) but the UI
// buried it as a "(stale)" text suffix inside the agent list. This pins:
//   - a workspace-level bureau notice that names every disconnected
//     integration and since when (impossible to miss),
//   - a prominent per-agent DISCONNECTED badge (not a text suffix),
//   - the server-side staleness contract the notice is built on.
//
// Run: node --test tests/disconnect-notice.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
const js = fs.readFileSync(path.join(root, "frontend/app.js"), "utf8");

test("the workspace exposes the bureau notice surface", () => {
	assert.ok(html.includes('id="bureauNotice"'), "index.html must carry the bureau notice container");
	assert.match(html, /disconnect/i, "the container's tooltip must explain the disconnect semantics");
	// The renderer names disconnected integrations and says since when.
	assert.ok(js.includes('$("#bureauNotice")'), "app.js must render into the bureau notice");
	assert.match(js, /DISCONNECTED since /, "per-agent badges must be prominent, not a text suffix");
	assert.ok(js.includes("disconnected"), "the notice must count/name disconnected integrations");
	// The old buried marker is gone.
	assert.ok(!js.includes('" (stale)"'), "the buried (stale) suffix must be replaced by the badge");
});

test("staleness is server-computed and drives the notice (discover contract)", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-notice-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server, messaging } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	try {
		const base = `http://localhost:${server.address().port}`;
		const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;
		const request = async (p, o = {}) => {
			const res = await fetch(base + p, {
				...o,
				headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(o.headers || {}) },
			});
			return { status: res.status, body: await res.json().catch(() => ({})) };
		};

		// One fresh agent, one gone quiet for two days.
		messaging.registerAgent({
			id: "fresh-ext",
			platform: "web-extension",
			role: "worker",
			tenantId: "notice-llc",
			publicKeyPem: "test-key-fresh",
		});
		messaging.registerAgent({
			id: "quiet-ext",
			platform: "web-extension",
			role: "worker",
			tenantId: "notice-llc",
			publicKeyPem: "test-key-quiet",
		});
		// Backdate the quiet one the way a real silence looks in the store.
		const quiet = messaging.store.getAgent("quiet-ext");
		messaging.store.putAgent({
			...quiet,
			lastSeen: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
		});

		const res = await request("/api/agents");
		assert.equal(res.status, 200);
		const quietRow = res.body.find((a) => a.id === "quiet-ext");
		const freshRow = res.body.find((a) => a.id === "fresh-ext");
		assert.equal(quietRow?.stale, true, "a two-day-silent integration must be flagged stale");
		assert.ok(quietRow?.lastSeen, "the flag must carry the silence date (the notice prints it)");
		assert.equal(freshRow?.stale, false, "a live integration must not be flagged");
	} finally {
		await new Promise((r) => server.close(r));
	}
});
