// tests/capability-enforcement.test.js — spec §8 "roles are load-bearing"
// The worker refuses to sign output from a capability the manifest lacks.
// Source-shape checks because worker.js is a service worker with chrome.*
// dependencies (not directly importable in Node tests).
//
//   C-E1: registry.json declares roles on every adapter.
//   C-E2: worker.js has loadAdapterRegistry + findAdapterForUrl + hasCapability.
//   C-E3: the type:"turn" handler checks history-read before signing.
//   C-E4: injectIntoSurface checks prompt-inject before injecting.
//   C-E5: unknown adapters fail closed (hasCapability returns false for null).
//   C-E6: role strings match the spec §8 vocabulary.
//
// Run: node --test tests/capability-enforcement.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY = path.join(root, "connectors", "extension", "adapters", "registry.json");
const WORKER = path.join(root, "connectors", "extension", "worker.js");

// ---- C-E1: registry declares roles on every adapter -----------------------
test("C-E1: registry.json declares roles on every adapter", () => {
	const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
	assert.ok(Array.isArray(registry.adapters) && registry.adapters.length > 0);
	for (const a of registry.adapters) {
		assert.ok(Array.isArray(a.roles), `${a.name} must have a roles array`);
		assert.ok(a.roles.length > 0, `${a.name} must declare at least one role`);
		assert.ok(
			a.roles.includes("history-read") || a.roles.includes("prompt-inject"),
			`${a.name} must declare at least one known role`,
		);
	}
});

// ---- C-E2: worker has the enforcement primitives --------------------------
test("C-E2: worker.js has loadAdapterRegistry + findAdapterForUrl + hasCapability", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	assert.match(src, /function loadAdapterRegistry/, "loadAdapterRegistry exists");
	assert.match(src, /function findAdapterForUrl/, "findAdapterForUrl exists");
	assert.match(src, /function hasCapability/, "hasCapability exists");
	assert.match(src, /chrome\.runtime\.getURL\("adapters\/registry\.json"\)/, "registry loaded via getURL");
});

// ---- C-E3: turn handler checks history-read -------------------------------
test("C-E3: the type:\"turn\" handler checks history-read before signing", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	// The capability check must appear BEFORE sendToBus in the turn handler.
	const turnIdx = src.indexOf('msg?.type !== "turn"');
	assert.ok(turnIdx > -1, "turn handler exists");
	const historyCheck = src.indexOf("history-read", turnIdx);
	const sendIdx = src.indexOf("sendToBus", turnIdx + 100);
	assert.ok(historyCheck > -1, "history-read check exists in turn handler");
	assert.ok(sendIdx > -1, "sendToBus call exists in turn handler");
	assert.ok(historyCheck < sendIdx, "history-read check must come before sendToBus");
	assert.match(src, /capability-denied/, "capability-denied error message exists");
});

// ---- C-E4: injectIntoSurface checks prompt-inject -------------------------
test("C-E4: injectIntoSurface checks prompt-inject before injecting", () => {
	const src = fs.readFileSync(WORKER, "utf8");
	const injectIdx = src.indexOf("async function injectIntoSurface");
	assert.ok(injectIdx > -1, "injectIntoSurface exists");
	const promptCheck = src.indexOf("prompt-inject", injectIdx);
	const sendIdx = src.indexOf("inject-reply", injectIdx + 100);
	assert.ok(promptCheck > -1, "prompt-inject check exists in injectIntoSurface");
	assert.ok(sendIdx > -1, "inject-reply send exists in injectIntoSurface");
	assert.ok(promptCheck < sendIdx, "prompt-inject check must come before inject-reply");
});

// ---- C-E5: unknown adapters fail closed -----------------------------------
test("C-E5: hasCapability returns false for null/unknown adapters", () => {
	// Source-shape: verify the function body returns false when adapter is falsy.
	const src = fs.readFileSync(WORKER, "utf8");
	assert.match(src, /if \(!adapter\) return false/, "hasCapability fails closed on null");
	assert.match(src, /Array\.isArray\(adapter\.roles\)/, "hasCapability validates roles is an array");
});

// ---- C-E6: role strings match spec §8 vocabulary --------------------------
test("C-E6: role strings match the spec §8 vocabulary", () => {
	const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
	const known = new Set(["history-read", "prompt-inject"]);
	for (const a of registry.adapters) {
		for (const r of a.roles) {
			assert.ok(known.has(r), `${a.name}: role "${r}" must be one of ${[...known].join(", ")}`);
		}
	}
});
