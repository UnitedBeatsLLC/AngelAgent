// tests/ws-client.test.js — the worker's WebSocket push-channel client
// (connectors/extension/worker.js, A2A_EXTENSION_SPEC §1.1).
//
// The backend pushes messages over ws://<API>/ws in real-time. The worker
// connects on wake, falls back to HTTP polling when WS is unavailable, and
// reconnects after MV3 service-worker suspension.
//
//   W-C1: WS_URL derives from API (http → ws, /ws path).
//   W-C2: connectWs is called on tick (push is primary).
//   W-C3: HTTP polling is the fallback (guarded by wsConnected).
//   W-C4: WS reconnection is guarded (no double-connect while OPEN/CONNECTING).
//   W-C5: onmessage triggers pullFromBus (verify+inject path reused).
//   W-C6: onclose/onerror reset wsConnected (reconnect on next wake).
//
// Run: node --test tests/ws-client.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workerSrc = fs.readFileSync(
	path.join(root, "connectors", "extension", "worker.js"),
	"utf8",
);

// ---- W-C1: WS_URL derivation ----------------------------------------------
test("W-C1: WS_URL derives from API (http → ws, /ws path)", () => {
	// the worker derives WS_URL from API via regex replacement
	assert.match(workerSrc, /WS_URL\s*=\s*API\.replace\(\/\^http\/,\s*"ws"\)\s*\+\s*"\/ws"/, "WS_URL = API.replace(/^http/, 'ws') + '/ws'");
	// https must also become wss (the ^http regex matches both http and https)
	const derive = (api) => api.replace(/^http/, "ws") + "/ws";
	assert.equal(derive("http://127.0.0.1:4173"), "ws://127.0.0.1:4173/ws");
	assert.equal(derive("https://unitedbeats.net"), "wss://unitedbeats.net/ws");
});

// ---- W-C2: connectWs on tick ----------------------------------------------
test("W-C2: connectWs is called on tick (push is primary)", () => {
	// tick() must call connectWs() before the HTTP fallback
	const tickMatch = workerSrc.match(/async function tick\(\)\s*\{[^}]+/);
	assert.ok(tickMatch, "tick() function exists");
	assert.match(tickMatch[0], /connectWs\(\)/, "tick() calls connectWs()");
});

// ---- W-C3: HTTP polling is the fallback -----------------------------------
test("W-C3: HTTP polling is guarded by wsConnected", () => {
	// pullFromBus must only run when WS is not connected
	assert.match(
		workerSrc,
		/if\s*\(!wsConnected\)\s*\{[^}]*pullFromBus/,
		"pullFromBus runs only when !wsConnected",
	);
});

// ---- W-C4: reconnection guard ---------------------------------------------
test("W-C4: connectWs guards against double-connect", () => {
	// connectWs must check readyState before creating a new WebSocket
	assert.match(
		workerSrc,
		/if\s*\(ws\s*&&\s*\(ws\.readyState\s*===\s*0\s*\|\|\s*ws\.readyState\s*===\s*1\)\)\s*return/,
		"connectWs returns early if CONNECTING (0) or OPEN (1)",
	);
});

// ---- W-C5: onmessage triggers pullFromBus ---------------------------------
test("W-C5: WS onmessage triggers pullFromBus", () => {
	assert.match(
		workerSrc,
		/ws\.onmessage\s*=\s*\(\)\s*=>\s*\{[^}]*pullFromBus/,
		"onmessage handler calls pullFromBus",
	);
});

// ---- W-C6: onclose/onerror reset wsConnected ------------------------------
test("W-C6: onclose/onerror reset wsConnected", () => {
	assert.match(
		workerSrc,
		/ws\.onclose\s*=\s*\(\)\s*=>\s*\{[^}]*wsConnected\s*=\s*false/,
		"onclose sets wsConnected = false",
	);
	assert.match(
		workerSrc,
		/ws\.onerror\s*=\s*\(\)\s*=>\s*\{[^}]*wsConnected\s*=\s*false/,
		"onerror sets wsConnected = false",
	);
});
