// tests/tenant-manifest.test.js — the tenant-generated PWA manifest
// (backend/src/server.js, spec: docs/UI_PARITY_SYSTEM.md §6 named gap closed).
//
// The manifest is fetched PRE-AUTH by the browser at install time, so its
// tenant resolution cannot use the API's ?tenant= / token scoping alone:
// the real whitelabel key is the Host header matching a tenant's `domain`.
// This boots the REAL server (the repo's standard pattern) and pins all
// three resolution tiers plus the parity chrome discipline.
//
// Run: node --test tests/tenant-manifest.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { fileURLToPath } from "node:url";

async function boot() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-manifest-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	const { server, store } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	return {
		store,
		// node:http, NOT fetch: undici silently drops a set Host header (it is
		// spec-forbidden in fetch), which would make the whitelabel Host tier
		// untestable - the first run of this test failed for exactly that.
		getManifest: (q = "", headers = {}) =>
			new Promise((resolve, reject) => {
				// Explicit host/port: spreading a URL instance yields NO
				// own-enumerable hostname/port (they are prototype getters) -
				// the second run of this test broke all four cases on that.
				const req = http.request(
					{
						hostname: "localhost",
						port: server.address().port,
						path: "/manifest.webmanifest" + q,
						headers,
					},
					(res) => {
						let raw = "";
						res.on("data", (c) => (raw += c));
						res.on("end", () => {
							assert.equal(res.statusCode, 200, "manifest must always be served (install moment)");
							assert.match(res.headers["content-type"] || "", /manifest\+json/);
							resolve(JSON.parse(raw));
						});
					},
				);
				req.on("error", reject);
				req.end();
			}),
		close: () =>
			new Promise((r) =>
				server.close(() => {
					try {
						fs.rmSync(dir, { recursive: true, force: true });
					} catch {}
					r();
				}),
			),
	};
}

function seedBranded(store, id, displayName, logoText, domain) {
	store.putTenant({
		id,
		name: displayName,
		brand: { displayName, primaryColor: "#6d28d9", logoText },
		domain,
		persona: "test",
		roles: {},
		provider: { kind: "mock", model: "mock-1" },
	});
}

test("tier 3: unknown host serves the generic platform manifest", async (t) => {
	const app = await boot();
	t.after(app.close);
	const m = await app.getManifest("", { host: "unknown.example" });
	assert.equal(m.name, "AngelAgent", "the platform host keeps the platform name");
});

test("tier 2: ?tenant= stamps the brand explicitly", async (t) => {
	const app = await boot();
	t.after(app.close);
	seedBranded(app.store, "ma-1", "Acme Ops", "AO", null);
	const m = await app.getManifest("?tenant=ma-1");
	assert.equal(m.name, "Acme Ops", "display name must replace the platform name");
	assert.equal(m.short_name, "AO", "launcher label comes from the brand's logo text");
	assert.match(m.description, /Acme Ops/, "the description must name the tenant");
	// Parity chrome discipline: a brand color must NEVER leak into browser
	// chrome (the seam the PWA budget closed) - theme stays the real paint.
	assert.equal(m.theme_color, "#ffffff");
	assert.equal(m.background_color, "#ffffff");
});

test("tier 1: Host matching a tenant domain stamps the brand (pre-auth)", async (t) => {
	const app = await boot();
	t.after(app.close);
	seedBranded(app.store, "ma-2", "Whitelabel Co", "W", "brand.example.test");
	const m = await app.getManifest("", { host: "brand.example.test" });
	assert.equal(m.name, "Whitelabel Co",
		"a whitelabel domain must get its branded manifest with no auth");
	assert.equal(m.short_name, "W");
});

test("short_name respects the launcher budget when there is no logo text", async (t) => {
	const app = await boot();
	t.after(app.close);
	seedBranded(app.store, "ma-3", "Extremely Long Tenant Display Name", "", null);
	const m = await app.getManifest("?tenant=ma-3");
	assert.equal(m.short_name, "Extremely Lo",
		"trimmed to 12 chars (the launcher label budget)");
});
