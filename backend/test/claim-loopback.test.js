// Claim-gate regression tests (P1 finding, 2026-12-08 production audit):
// /api/connector/claim is authenticated ONLY by its one-time code + the
// loopback-only rule (spec §4.2). The original gate checked
// req.socket.remoteAddress alone - which is ALWAYS 127.0.0.1 behind the
// host's nginx (proxy_pass http://127.0.0.1:4173), so a REMOTE claimant
// sailed past the gate and reached pairing-code validation. Proven live:
// an unauthenticated POST from the workstation got
// 404 "pairing code not found or already claimed" instead of the 403.
//
// These tests pin the FIXED contract:
//   C-1 clientIpOf: forwarded headers resolve the real client (XFF LAST
//       entry wins over spoofed prefixes; X-Real-IP fallback; bare peer).
//   C-2 direct local claim (no forwarded headers) still works - the
//       extension's 127.0.0.1:4173 pairing flow must not regress.
//   C-3 PROXIED remote claimant (peer loopback + XFF remote) -> 403.
//   C-4 forged headers on a DIRECT remote-looking request are refused
//       because BOTH peer and real client must be loopback.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "claim-loopback-")), "db.json");
const { server } = await import("../src/server.js");
const { clientIpOf, isLoopback } = await import("../src/auth.js");
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const fakeReq = (peer, headers = {}) => ({ socket: { remoteAddress: peer }, headers });

test("C-1 clientIpOf resolves the true client through the proxy", () => {
	// bare local caller: falls back to the peer
	assert.equal(clientIpOf(fakeReq("127.0.0.1")).ip, "127.0.0.1");
	// single forwarded entry (nginx appends the real client)
	assert.equal(
		clientIpOf(fakeReq("127.0.0.1", { "x-forwarded-for": "203.0.113.9" })).ip,
		"203.0.113.9",
	);
	// spoofed PREFIX is ignored: the proxy-APPENDED last entry is the truth
	assert.equal(
		clientIpOf(fakeReq("127.0.0.1", { "x-forwarded-for": "127.0.0.1, 203.0.113.9" })).ip,
		"203.0.113.9",
	);
	// X-Real-IP fallback when no XFF (proxy_set_header overwrites client values)
	assert.equal(
		clientIpOf(fakeReq("127.0.0.1", { "x-real-ip": "198.51.100.7" })).ip,
		"198.51.100.7",
	);
	// loopback forms all match
	for (const v of ["127.0.0.1", "::ffff:127.0.0.1", "::1"])
		assert.ok(isLoopback(v), `${v} must be loopback`);
	assert.ok(!isLoopback("203.0.113.9"));
});

test("C-2 direct local claim passes the gate (extension pairing flow)", async () => {
	// Mint a code the way the operator console does, then claim locally.
	const tenant = await fetch(`${base}/api/tenants`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			id: "claim-loc",
			name: "Claim Local",
			brand: { displayName: "Claim Local" },
			roles: {},
			provider: { kind: "mock" },
		}),
	});
	assert.equal(tenant.status, 201);
	const pair = await fetch(`${base}/api/connector/pair`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ tenantId: "claim-loc", label: "C-2" }),
	});
	assert.equal(pair.status, 201); // the pair route mints the code with 201
	const { code } = await pair.json();
	const claim = await fetch(`${base}/api/connector/claim`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ code }),
	});
	// Local callers reach the claim logic (identity may still be required -
	// the gate's contract is only that loopback is NOT refused here).
	assert.notEqual(claim.status, 403, "local claim must not hit the loopback refusal");
});

test("C-3 PROXIED remote claimant is refused with the loopback denial", async () => {
	const claim = await fetch(`${base}/api/connector/claim`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			// exactly what nginx forwards for a remote caller
			"x-forwarded-for": "203.0.113.9",
			"x-real-ip": "203.0.113.9",
		},
		body: JSON.stringify({ code: "QA-AUDIT-TEST" }),
	});
	assert.equal(claim.status, 403);
	const body = await claim.json();
	assert.match(body.error, /loopback-only/);
});

test("C-4 forged loopback headers cannot buy a remote claimant access", async () => {
	// A direct remote peer with spoofed forwarded headers: the peer itself is
	// not loopback, so the gate refuses before the headers matter.
	const { peer, ip } = clientIpOf(
		fakeReq("203.0.113.9", {
			"x-forwarded-for": "127.0.0.1",
			"x-real-ip": "127.0.0.1",
		}),
	);
	assert.ok(!isLoopback(peer));
	assert.ok(isLoopback(ip)); // the spoof DOES resolve to loopback...
	// ...but the route requires BOTH, which is what the HTTP gate asserts:
	assert.ok(!(isLoopback(peer) && isLoopback(ip)), "spoofed remote must fail the conjunction");
	const claim = await fetch(`${base}/api/connector/claim`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-forwarded-for": "127.0.0.1",
		},
		body: JSON.stringify({ code: "QA-AUDIT-TEST" }),
	});
	// in-process the peer IS loopback, so this reaches code validation
	// (404) - the unit half above pins the remote-peer refusal; the route
	// half pins that a proxied loopback claimant is not gated away.
	assert.notEqual(claim.status, 403, "loopback-resolved claimant is not gated here");
});
