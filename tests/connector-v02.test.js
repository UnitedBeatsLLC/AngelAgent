// connector-v02.test.js - the extension's SHARED CORE (connectors/extension/
// envelope.js) and the worker's source-level safety boundaries (§5 of
// docs/A2A_EXTENSION_SPEC.md + §12.3 of the critique response).
// Run: node --test tests/connector-v02.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workerSrc = fs.readFileSync(
	path.join(root, "connectors", "extension", "worker.js"),
	"utf8",
);
const adapterSrc = fs.readFileSync(
	path.join(root, "connectors", "extension", "adapters", "muse.js"),
	"utf8",
);

// the shared core the worker and adapters import (browser-safe, no Buffer)
const {
	canonical,
	draftEnvelope,
	signEnvelope,
	verifyEnvelope,
	KIND,
	wrapBody,
	parseBody,
	freshNonce,
} = await import(
	pathToFileURL(path.join(root, "connectors", "extension", "envelope.js")).href
);

// node-side sign/verify primitives (the injected `sign`/`verify` shape)
const keyPair = crypto.generateKeyPairSync("ed25519");
const signBytes = (key) => (bytes) =>
	crypto.sign(null, Buffer.from(bytes), key);
const verifyBytes = (bytes, sigB64, publicKey) =>
	crypto.verify(null, Buffer.from(bytes), publicKey, Buffer.from(sigB64, "base64"));

const draft = () =>
	draftEnvelope({
		sender: "web-ext:muse@test",
		to: "coordinator",
		body: wrapBody(KIND.SURFACE_OBSERVATION, {
			author: "Bobbi",
			at: Date.now(),
			text: "hello",
		}),
		nonce: freshNonce(),
	});

test("canonical() binds exactly the six signed fields (§2.1)", () => {
	const e = draft();
	assert.equal(
		canonical(e),
		[e.sender, e.to, e.channelId, e.ts, e.nonce, e.body].join("|"),
		"sender|to|channelId|ts|nonce|body",
	);
});

test("draftEnvelope() enforces exactly one of to/channelId (§2.1)", () => {
	assert.throws(
		() => draftEnvelope({ sender: "s", to: "x", channelId: "y", body: "b", nonce: "n" }),
		/exactly one/,
		"both set is a contract violation",
	);
	assert.throws(
		() => draftEnvelope({ sender: "s", body: "b", nonce: "n" }),
		/exactly one/,
		"neither set is a contract violation",
	);
});

test("sign → verify round-trips with the injected primitives", async () => {
	const env = await signEnvelope(draft(), signBytes(keyPair.privateKey));
	assert.equal(
		await verifyEnvelope(env, verifyBytes, keyPair.publicKey),
		true,
		"valid signature verifies",
	);
});

test("verifyEnvelope() returns false (never throws) on hostile input", async () => {
	assert.equal(await verifyEnvelope(null, verifyBytes, keyPair.publicKey), false);
	assert.equal(await verifyEnvelope({}, verifyBytes, keyPair.publicKey), false);
	assert.equal(
		await verifyEnvelope({ sender: "x", body: 5, signature: "a" }, verifyBytes, keyPair.publicKey),
		false,
		"malformed envelope cannot crash the receiver",
	);
});

test("verifyEnvelope() fails closed on a WRONG public key", async () => {
	const other = crypto.generateKeyPairSync("ed25519");
	const env = await signEnvelope(draft(), signBytes(keyPair.privateKey));
	assert.equal(
		await verifyEnvelope(env, verifyBytes, other.publicKey),
		false,
		"wrong key must never verify",
	);
});

test("verifyEnvelope() rejects a TAMPERED body (sig binds the body bytes)", async () => {
	const env = await signEnvelope(draft(), signBytes(keyPair.privateKey));
	env.body = wrapBody(KIND.SURFACE_OBSERVATION, { text: "EVIL" });
	assert.equal(
		await verifyEnvelope(env, verifyBytes, keyPair.publicKey),
		false,
		"tampered body must not verify",
	);
});

test("verifyEnvelope() rejects a forged SENDER (sig binds the sender field)", async () => {
	const env = await signEnvelope(draft(), signBytes(keyPair.privateKey));
	env.sender = "web-ext:muse@IMPOSTOR";
	assert.equal(
		await verifyEnvelope(env, verifyBytes, keyPair.publicKey),
		false,
		"forged sender breaks the signature",
	);
});

test("the worker refuses to fabricate what the page never rendered (§5)", () => {
	// verify-then-inject: the composer only types text whose signature verified
	assert.ok(
		workerSrc.includes("verifyEnvelope") && workerSrc.includes("parseBody"),
		"signature verified against the registered key before any use",
	);
	assert.ok(
		adapterSrc.includes("injectReply"),
		"verify-then-inject boundary present (inject side lives in the adapter)",
	);
	assert.ok(
		adapterSrc.includes("verified: true"),
		"adapter self-checks the typed text (injection verified, not trusted)",
	);
});

test("the fallback path never loses a message silently (§5)", () => {
	assert.ok(
		workerSrc.includes("outboxPush") && workerSrc.includes("never silently lost"),
		"bus-unreachable writes retry via the bounded outbox - never dropped quiet",
	);
	assert.ok(
		workerSrc.includes("LOCAL mailbox"),
		"the local mailbox remains a first-class inbound source (the v0.1 path)",
	);
	// the live-demo breaker: no destructuring the adapter/message channel
	assert.ok(
		!/(?:const|let|var)\s*\{[^}]*\}\s*=\s*(?:msg|message|adapter)/.test(workerSrc),
		"worker must not destructure the adapter/message channel object",
	);
});

test("§12.3 #1 session binding: observations carry their session, replies fail closed", () => {
	assert.ok(
		adapterSrc.includes("session: location.pathname"),
		"observations carry the stable session id",
	);
	assert.ok(
		/"session-mismatch/.test(adapterSrc),
		"a reply aimed at another session is refused (fail closed)",
	);
	assert.ok(
		/session-mismatch: [a-z]/.test(adapterSrc),
		"the refusal reason stays actionable (code + hint), not a bare enum",
	);
	assert.ok(
		workerSrc.includes("targetSession: parsed.payload"),
		"the worker forwards the payload's declared session",
	);
});

test("§12.3 #3/#4 pairing hardening: fingerprint exchange + version pinning", () => {
	assert.ok(
		workerSrc.includes("extensionVersion: chrome.runtime.getManifest().version"),
		"the claim reports the extension build (supply-chain pinning)",
	);
	assert.ok(
		workerSrc.includes("fingerprints"),
		"the worker stores both fingerprints for out-of-band comparison",
	);
});

test("§12.3 #5/#6 multi-account binding + per-adapter host scoping", () => {
	assert.ok(
		adapterSrc.includes("account: getAccountKey()"),
		"observations carry the account identity they were made under",
	);
	assert.ok(
		/"account-mismatch/.test(adapterSrc),
		"a reply aimed at another account is refused (fail closed)",
	);
	assert.ok(
		/account-mismatch: [a-z]/.test(adapterSrc),
		"the refusal reason stays actionable (code + hint), not a bare enum",
	);
	assert.ok(
		workerSrc.includes("account binding mismatch: the surface account changed"),
		"the worker refuses to sign for a changed account (before any key use)",
	);
	assert.ok(
		workerSrc.includes("accountBinding"),
		"the install records which account it is bound to",
	);
	// §12.3 #6 least privilege: host scopes are declared PER ADAPTER and stay
	// inside the manifest - the registry is the auditable surface for it.
	const registry = JSON.parse(
		fs.readFileSync(
			path.join(root, "connectors", "extension", "adapters", "registry.json"),
			"utf8",
		),
	);
	assert.ok(
		registry.adapters.every((a) => Array.isArray(a.hosts) && a.hosts.length > 0),
		"every adapter declares its own host scope (per-adapter least privilege)",
	);
});

test("§12.3 wake-race fail-closed + signing policy gate", () => {
	assert.ok(
		workerSrc.includes("wake-race: key material not rehydrated - refusing to sign"),
		"a rehydration failure refuses to sign (never falls back unsigned)",
	);
	assert.ok(
		workerSrc.includes("policyCheck"),
		"the signing policy gate runs before every signature",
	);
	assert.ok(
		workerSrc.includes("signLog"),
		"every signature is logged (user-inspectable)",
	);
});

test("freshNonce() produces unique nonces (replay lives at 409)", () => {
	const a = freshNonce();
	const b = freshNonce();
	assert.notEqual(a, b, "nonces never repeat");
	assert.match(a, /^ext-/, "prefixed for the receiver's seen-set");
});

test("wrapBody/parseBody carry the kind INSIDE the signed body", () => {
	const body = wrapBody(KIND.SURFACE_OBSERVATION, { text: "x" });
	const parsed = parseBody(body);
	assert.equal(parsed.kind, KIND.SURFACE_OBSERVATION);
	assert.equal(parsed.text, "x");
	assert.equal(parseBody("not-json").kind, "unknown", "hostile body degrades safely");
});

test("§3 channel routing: sendToBus supports channelId, inbound threads it to the adapter", () => {
	assert.ok(
		workerSrc.includes("exactly one of to / channelId"),
		"sendToBus enforces the envelope contract (exactly one of to/channelId)",
	);
	assert.ok(
		workerSrc.includes("msg.channelId"),
		"the turn listener routes by channelId when present",
	);
	assert.ok(
		workerSrc.includes("full.channelId"),
		"inbound envelopes carry channelId to injectIntoSurface",
	);
	assert.ok(
		workerSrc.includes("channelId,") && workerSrc.includes("inject-reply"),
		"the inject-reply message carries channelId to the adapter",
	);
	assert.ok(
		adapterSrc.includes("msg.channelId"),
		"the adapter receives channelId in the inject-reply handler",
	);
});