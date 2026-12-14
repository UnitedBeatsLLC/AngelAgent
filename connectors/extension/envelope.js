/**
 * A2A envelope core for the universal connector (A2A_EXTENSION_SPEC.md).
 *
 * This module is pure JavaScript on purpose: it runs in the extension's
 * service worker AND in Node tests unchanged. It owns exactly two things:
 *   1. the canonical string (A2A_INTEROP.md §2.1 - NORMATIVE there; the
 *      bytes here must stay identical or nothing verifies across machines)
 *   2. envelope construction/parsing helpers
 *
 * It deliberately does NOT own keys or crypto primitives: sign/verify are
 * injected (WebCrypto in the browser worker, node:crypto in tests). That
 * split is the key-custody boundary - no module that touches DOM or network
 * ever imports a key operation.
 */

/**
 * Canonical bytes for signing: `sender|to|channelId|ts|nonce|body`, joined
 * with ASCII `|`. `ts` is a number rendered in decimal; `to`/`channelId` are
 * exactly one empty (see §2.1). Do not trim, normalize, or JSON-canonicalize.
 */
export function canonical(e) {
	return [e.sender, e.to, e.channelId, e.ts, e.nonce, e.body].join("|");
}

/** Build the six signed fields + leave room for the signature. */
export function draftEnvelope({ sender, to = "", channelId = "", body, ts, nonce }) {
	if (Boolean(to) === Boolean(channelId))
		throw new Error("exactly one of to / channelId must be set");
	if (!sender) throw new Error("sender required");
	if (typeof body !== "string" || !body) throw new Error("body must be a non-empty string");
	if (!nonce) throw new Error("nonce required");
	return { sender, to, channelId, ts: ts ?? Date.now(), nonce, body };
}

/**
 * Universal base64 for signatures. Buffer is Node-only - the browser worker
 * broke on it live ("Buffer is not defined", found in the v0.1 demo), so the
 * shared core must never touch Node globals: btoa where available, Buffer
 * only as a fallback for exotic environments.
 */
function toBase64(bytes) {
	if (typeof bytes === "string") return bytes;
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	if (typeof btoa === "function") {
		let s = "";
		for (const b of u8) s += String.fromCharCode(b);
		return btoa(s);
	}
	return Buffer.from(u8).toString("base64");
}

/**
 * Sign a draft: `sign(bytes) -> signature` is the injected primitive
 * (browser: subtle.sign over the UTF-8 bytes; node: crypto.sign(null, ...)).
 * Returns the full wire envelope (§2 message shape minus store fields).
 */
export async function signEnvelope(draft, sign) {
	const sig = await sign(new TextEncoder().encode(canonical(draft)));
	return {
		...draft,
		signature: toBase64(sig),
	};
}

/**
 * Verify a wire envelope against the sender's registered public key.
 * `verify(bytes, sigB64, publicKey) -> boolean|Promise<boolean>`.
 * Returns false (never throws) on anything malformed - a hostile envelope
 * must not be able to crash the receiver (loud rejection happens above).
 */
export async function verifyEnvelope(env, verify, publicKey) {
	try {
		if (!env || !env.signature || !env.sender || typeof env.body !== "string")
			return false;
		const bytes = new TextEncoder().encode(canonical(env));
		return Boolean(await verify(bytes, env.signature, publicKey));
	} catch {
		return false;
	}
}

/**
 * The two kinds this spec adds (§ message semantics). Body content travels
 * as JSON-stringified text INSIDE the signed envelope.
 */
export const KIND = {
	SURFACE_OBSERVATION: "surface.observation", // surface -> bus (read-only evidence)
	SURFACE_PROMPT: "surface.prompt", //           bus -> surface (reply to inject)
};

export const wrapBody = (kind, payload) => JSON.stringify({ kind, ...payload });
export const parseBody = (body) => {
	try {
		return JSON.parse(body);
	} catch {
		return { kind: "unknown", raw: body };
	}
};

/** Stable per-install nonce (never reuse - replay is 409). */
export function freshNonce(prefix = "ext") {
	return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ---- transport hierarchy (§2 + acceptance gate 3) -------------------------
// Tier 1 = native session APIs / MCP bridges (exact payloads, no scraping).
// Tier 3 = DOM web-UI adapter (fragile fallback, honest degradation).
// The fleet doctrine is "no silent fallbacks": every message records
// deliveredVia, and a downgrade from native → DOM sends a transport-degraded
// notice to the coordinator channel.
export const TRANSPORT = { NATIVE: "native", DOM: "dom" };

/**
 * Probe the surface's native API and return the usable tier.
 * `fetchFn(url, init)` is the injected probe (browser: window.fetch;
 * tests: a stub). Returns `{tier, demoted}` — `demoted` is true when the
 * native API was the expected path but is unavailable (the DOM fallback).
 * A probe that throws or returns non-OK counts as "native unavailable".
 */
export async function selectTransport(fetchFn, nativeProbeUrl = "/api/session") {
	try {
		const r = await fetchFn(nativeProbeUrl, { method: "HEAD" });
		if (r && r.ok) return { tier: TRANSPORT.NATIVE, demoted: false };
	} catch {
		/* probe failed — native unavailable */
	}
	return { tier: TRANSPORT.DOM, demoted: true };
}
