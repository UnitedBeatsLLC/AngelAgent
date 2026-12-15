// tests/origin-enforcement.test.js — spec §4.3 "origin allowlist"
// The worker refuses to sign adapter output that carries a foreign origin,
// and stamps signed observations with the matched adapter's declared `id`
// (not a hardcoded surface name).
// Source-shape checks because worker.js is a service worker with chrome.*
// dependencies (not directly importable in Node tests).
//
//   O-L1: registry.json declares id on every adapter.
//   O-L2: worker.js has isDeclaredOrigin.
//   O-L3: the type:"turn" handler refuses foreign origins before signing.
//   O-L4: worker stamps adapter.id, not a hardcoded origin string.
//   O-L5: isDeclaredOrigin fails closed on null adapter.
//   O-L6: adapter id values are bare hostnames (no scheme, path, or wildcard).
//
// Run: node --test tests/origin-enforcement.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY = path.join(root, "connectors", "extension", "adapters", "registry.json");
const WORKER = path.join(root, "connectors", "extension", "worker.js");

// ---- O-L1: registry declares id on every adapter ---------------------------
test("O-L1: registry.json declares id on every adapter", () => {
	const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
	assert.ok(Array.isArray(registry.adapters) && registry.adapters.length > 0);
	for (const a of registry.adapters) {
		assert.ok(typeof a.id === "string" && a.id.length > 0, `${a.name} must have a non-empty id string`);
	}
});

// ---- O-L2: worker has the origin-check primitive ---------------------------
test("O-L2: worker.js has isDeclaredOrigin", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	assert.match(src, /function isDeclaredOrigin/, "isDeclaredOrigin exists");
	assert.match(src, /adapter\.id/, "isDeclaredOrigin references adapter.id");
	assert.match(src, /adapter\.hosts/, "isDeclaredOrigin references adapter.hosts");
});

// ---- O-L3: turn handler refuses foreign origins ---------------------------
test("O-L3: the type:\"turn\" handler refuses foreign origins before signing", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	const turnIdx = src.indexOf('msg?.type !== "turn"');
	assert.ok(turnIdx > -1, "turn handler exists");
	const originCheck = src.indexOf("isDeclaredOrigin", turnIdx);
	const originDenied = src.indexOf("origin-denied", turnIdx);
	const sendIdx = src.indexOf("sendToBus", turnIdx + 100);
	assert.ok(originCheck > -1, "isDeclaredOrigin check exists in turn handler");
	assert.ok(originDenied > -1, "origin-denied error message exists");
	assert.ok(sendIdx > -1, "sendToBus call exists in turn handler");
	assert.ok(originCheck < sendIdx, "origin check must come before sendToBus");
});

// ---- O-L4: worker stamps adapter.id, not hardcoded origin -----------------
test("O-L4: worker stamps adapter.id, not a hardcoded origin string", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	// The old bug: origin: "muse.ai" hardcoded on every observation.
	assert.ok(
		!/origin:\s*"muse\.ai"/.test(src),
		"no hardcoded origin: \"muse.ai\" in worker.js",
	);
	// The turn handler's sendToBus body must use adapter.id for origin.
	const turnIdx = src.indexOf('msg?.type !== "turn"');
	assert.ok(turnIdx > -1, "turn handler exists");
	const adapterIdIdx = src.indexOf("origin: adapter.id", turnIdx);
	assert.ok(adapterIdIdx > -1, "turn handler stamps origin: adapter.id");
});

// ---- O-L5: isDeclaredOrigin fails closed -----------------------------------
test("O-L5: isDeclaredOrigin returns false for null/unknown adapters", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	assert.match(src, /if \(!adapter \|\| !origin\) return false/, "isDeclaredOrigin fails closed on null adapter or empty origin");
});

// ---- O-L6: adapter id values are bare hostnames ---------------------------
test("O-L6: adapter id values are bare hostnames", () => {
	const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
	for (const a of registry.adapters) {
		assert.ok(!a.id.includes("/"), `${a.name}: id "${a.id}" must not contain a path separator`);
		assert.ok(!a.id.includes("*"), `${a.name}: id "${a.id}" must not contain a wildcard`);
		assert.ok(!a.id.includes(":"), `${a.name}: id "${a.id}" must not contain a port`);
		assert.ok(!a.id.startsWith("http"), `${a.name}: id "${a.id}" must not include a scheme`);
	}
});
