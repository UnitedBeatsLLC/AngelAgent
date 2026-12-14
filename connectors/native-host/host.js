#!/usr/bin/env node
// connectors/native-host/host.js — Chrome native messaging bridge (skeleton).
//
// A2A_EXTENSION_SPEC §1.1: "Maintains a persistent WebSocket or native-
// messaging link to the local backend." This is the native-messaging leg:
// Chrome launches this process when the extension calls
// `chrome.runtime.connectNative("com.angelagent.connector")`. Messages flow
// over stdin/stdout as 4-byte little-endian length-prefixed UTF-8 JSON.
//
// The host is a LEAF bridge: it forwards extension messages to the local
// backend (HTTP) and returns backend responses. It never signs, routes, or
// persists anything — the worker's Ed25519 key stays in extension storage.
//
// Wire format (Chrome native messaging):
//   [4-byte LE length][UTF-8 JSON payload]
//
// Message shape (plain JSON, no envelope):
//   { type: "request", method: "GET"|"POST", path: "/api/...", body?: object }
//   { type: "response", status: 200, body: object }
//   { type: "event", event: "...", data: object }   // backend → extension
//
// Run: node connectors/native-host/host.js
// (Chrome runs this automatically when the extension connects.)

import { createInterface } from "node:readline";

const API = process.env.ANGELAGENT_API || "http://127.0.0.1:4173";
const TOKEN = process.env.ANGELAGENT_TOKEN || "";

// ---- Chrome native messaging framing -------------------------------------

/** Encode a JSON payload as a length-prefixed Buffer (Chrome wire format). */
export function encodeMessage(payload) {
	const json = JSON.stringify(payload);
	const body = Buffer.from(json, "utf8");
	const header = Buffer.alloc(4);
	header.writeUInt32LE(body.length, 0);
	return Buffer.concat([header, body]);
}

/**
 * Decode a length-prefixed Chrome native-messaging buffer.
 * Returns `{ message, rest }` where `rest` is any unparsed trailing bytes.
 * Throws on truncated or oversized payloads.
 */
export function decodeMessage(buf) {
	if (buf.length < 4) throw new Error("truncated header");
	const len = buf.readUInt32LE(0);
	if (len > 1024 * 1024) throw new Error(`message too large: ${len} bytes`);
	if (buf.length < 4 + len) throw new Error("truncated body");
	const body = buf.subarray(4, 4 + len);
	const rest = buf.subarray(4 + len);
	return { message: JSON.parse(body.toString("utf8")), rest };
}

// ---- backend bridge -------------------------------------------------------

/**
 * Forward a request to the local backend. Returns `{ status, body }`.
 * Never throws — network errors return a 502-shaped response so the
 * extension sees an honest failure, not a silent drop.
 */
export async function bridgeToBackend(request) {
	const url = `${API}${request.path}`;
	const init = {
		method: request.method || "GET",
		headers: {
			"content-type": "application/json",
			...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}),
		},
	};
	if (request.body !== undefined && init.method !== "GET") {
		init.body = JSON.stringify(request.body);
	}
	try {
		const r = await fetch(url, init);
		const body = await r.json().catch(() => ({}));
		return { status: r.status, body };
	} catch (e) {
		return { status: 502, body: { error: `backend unreachable: ${e.message}` } };
	}
}

// ---- dispatch loop --------------------------------------------------------

/** Handle one extension message. Returns the response payload. */
export async function handleMessage(msg) {
	if (msg?.type === "request") {
		const result = await bridgeToBackend(msg);
		return { type: "response", status: result.status, body: result.body };
	}
	if (msg?.type === "ping") {
		return { type: "pong", at: Date.now() };
	}
	return { type: "error", error: `unknown message type: ${msg?.type}` };
}

// ---- stdio entry point (Chrome launches this) -----------------------------
// Only run the stdio loop when executed directly (not when imported by tests).
const isMain =
	process.argv[1] &&
	(process.argv[1].endsWith("host.js") || process.argv[1].endsWith("host"));

if (isMain) {
	let buf = Buffer.alloc(0);

	process.stdin.on("data", (chunk) => {
		buf = Buffer.concat([buf, chunk]);
		// parse as many complete messages as are buffered
		while (buf.length >= 4) {
			let decoded;
			try {
				decoded = decodeMessage(buf);
			} catch (e) {
				if (e.message === "truncated body") break; // wait for more data
				process.stderr.write(`native-host: decode error: ${e.message}\n`);
				buf = Buffer.alloc(0);
				break;
			}
			buf = decoded.rest;
			handleMessage(decoded.message).then((response) => {
				process.stdout.write(encodeMessage(response));
			});
		}
	});

	process.stdin.on("end", () => process.exit(0));
	process.stdin.on("error", () => process.exit(1));
}
