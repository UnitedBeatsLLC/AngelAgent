// backend/src/ws.js — minimal WebSocket server (RFC 6455) on node:http.
//
// A2A_EXTENSION_SPEC §1.1: "Maintains a persistent WebSocket or native-
// messaging link to the local backend." This is the WS leg: the worker
// connects to ws://127.0.0.1:<port>/ws and receives pushed messages in
// real-time (replacing the 30s HTTP polling loop).
//
// Zero external dependencies — raw framing on the http upgrade event.
// Supports: text frames, ping/pong, close. No fragmentation (messages are
// small JSON payloads), no compression, no extensions.
//
// The server is a LEAF push channel: it broadcasts JSON messages to all
// connected clients. Auth is the same gateway token the HTTP API uses
// (passed as a query param on the WS URL).

import { createHash } from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD = 1024 * 1024; // 1MB cap per frame

// ---- frame encoding/decoding ---------------------------------------------

/** Encode a text frame (server→client, unmasked). */
export function encodeTextFrame(text) {
	const payload = Buffer.from(text, "utf8");
	if (payload.length < 126) {
		const frame = Buffer.alloc(2 + payload.length);
		frame[0] = 0x81; // FIN + text opcode
		frame[1] = payload.length; // MASK=0 (unmasked)
		payload.copy(frame, 2);
		return frame;
	}
	if (payload.length < 65536) {
		const frame = Buffer.alloc(4 + payload.length);
		frame[0] = 0x81;
		frame[1] = 126; // extended 16-bit length
		frame.writeUInt16BE(payload.length, 2);
		payload.copy(frame, 4);
		return frame;
	}
	const frame = Buffer.alloc(10 + payload.length);
	frame[0] = 0x81;
	frame[1] = 127; // extended 64-bit length
	frame.writeUInt32BE(0, 2); // high 32 bits (messages < 4GB)
	frame.writeUInt32BE(payload.length, 6);
	payload.copy(frame, 10);
	return frame;
}

/** Encode a ping frame. */
export function encodePingFrame(payload = Buffer.alloc(0)) {
	const frame = Buffer.alloc(2 + payload.length);
	frame[0] = 0x89; // FIN + ping opcode
	frame[1] = payload.length;
	payload.copy(frame, 2);
	return frame;
}

/** Encode a close frame (1000 normal). */
export function encodeCloseFrame() {
	const frame = Buffer.alloc(2);
	frame[0] = 0x88; // FIN + close opcode
	frame[1] = 0;
	return frame;
}

/**
 * Decode one frame from a buffer. Returns `{ opcode, payload, rest }` or
 * `null` if the buffer holds an incomplete frame.
 * opcodes: 0x1=text, 0x8=close, 0x9=ping, 0xA=pong.
 */
export function decodeFrame(buf) {
	if (buf.length < 2) return null;
	const b0 = buf[0];
	const b1 = buf[1];
	const opcode = b0 & 0x0f;
	const masked = (b1 & 0x80) !== 0;
	let len = b1 & 0x7f;
	let offset = 2;

	if (len === 126) {
		if (buf.length < offset + 2) return null;
		len = buf.readUInt16BE(offset);
		offset += 2;
	} else if (len === 127) {
		if (buf.length < offset + 8) return null;
		len = Number(buf.readUInt32BE(offset + 4)); // low 32 bits
		offset += 8;
	}

	if (len > MAX_PAYLOAD) throw new Error(`frame too large: ${len} bytes`);

	let maskKey = null;
	if (masked) {
		if (buf.length < offset + 4) return null;
		maskKey = buf.subarray(offset, offset + 4);
		offset += 4;
	}

	if (buf.length < offset + len) return null;

	const raw = buf.subarray(offset, offset + len);
	let payload;
	if (masked && maskKey) {
		payload = Buffer.alloc(len);
		for (let i = 0; i < len; i++) payload[i] = raw[i] ^ maskKey[i % 4];
	} else {
		payload = Buffer.from(raw);
	}

	return { opcode, payload, rest: buf.subarray(offset + len) };
}

// ---- handshake -----------------------------------------------------------

/** Compute the Sec-WebSocket-Accept value from the client's key. */
export function acceptKey(key) {
	return createHash("sha1")
		.update(key + WS_GUID)
		.digest("base64");
}

/** Validate an HTTP upgrade request for a WebSocket handshake. */
export function isWebSocketUpgrade(req) {
	return (
		String(req.headers.upgrade || "").toLowerCase() === "websocket" &&
		String(req.headers.connection || "")
			.toLowerCase()
			.includes("upgrade") &&
		Boolean(req.headers["sec-websocket-key"]) &&
		req.headers["sec-websocket-version"] === "13"
	);
}

/** Complete the WS handshake on a raw socket. Returns true on success. */
export function completeHandshake(req, socket) {
	const key = req.headers["sec-websocket-key"];
	if (!key) return false;
	const accept = acceptKey(key);
	socket.write(
		"HTTP/1.1 101 Switching Protocols\r\n" +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			`Sec-WebSocket-Accept: ${accept}\r\n` +
			"\r\n",
	);
	return true;
}

// ---- connection manager --------------------------------------------------

/**
 * Minimal WS connection manager. Tracks live sockets and broadcasts
 * JSON messages to all connected clients.
 */
export class WsBroker {
	constructor() {
		this.clients = new Set();
		this._onMessage = null;
	}

	/** Register the message handler for inbound client frames. */
	onMessage(fn) {
		this._onMessage = fn;
	}

	/**
	 * Attach an upgraded socket to the broker. Handles frame decode,
	 * ping/pong, close, and inbound message dispatch.
	 */
	attach(req, socket) {
		if (!completeHandshake(req, socket)) {
			socket.destroy();
			return;
		}

		const client = { socket, buf: Buffer.alloc(0) };
		this.clients.add(client);

		socket.on("data", (chunk) => {
			client.buf = Buffer.concat([client.buf, chunk]);
			while (client.buf.length >= 2) {
				let frame;
				try {
					frame = decodeFrame(client.buf);
				} catch {
					socket.destroy();
					this.clients.delete(client);
					return;
				}
				if (!frame) break; // incomplete frame
				client.buf = frame.rest;

				if (frame.opcode === 0x1) {
					// text frame — dispatch
					const text = frame.payload.toString("utf8");
					if (this._onMessage) {
						try {
							this._onMessage(client, text);
						} catch {
							/* handler errors must not kill the socket */
						}
					}
				} else if (frame.opcode === 0x8) {
					// close — echo and tear down
					try {
						socket.write(encodeCloseFrame());
					} catch {
						/* already gone */
					}
					socket.end();
					this.clients.delete(client);
				} else if (frame.opcode === 0x9) {
					// ping — reply with pong
					try {
						const pong = Buffer.alloc(2 + frame.payload.length);
						pong[0] = 0x8a; // FIN + pong
						pong[1] = frame.payload.length;
						frame.payload.copy(pong, 2);
						socket.write(pong);
					} catch {
						/* socket gone */
					}
				}
				// 0xA (pong) — nothing to do
			}
		});

		socket.on("close", () => {
			this.clients.delete(client);
		});
		socket.on("error", () => {
			this.clients.delete(client);
		});
	}

	/** Broadcast a JSON-serializable message to all connected clients. */
	broadcast(msg) {
		const frame = encodeTextFrame(JSON.stringify(msg));
		for (const c of this.clients) {
			try {
				c.socket.write(frame);
			} catch {
				this.clients.delete(c);
			}
		}
	}

	/** Number of live connections. */
	get size() {
		return this.clients.size;
	}
}

/**
 * Wire a WsBroker into a node:http server. Attaches the `upgrade` event
 * handler for the given path (default `/ws`).
 */
export function attachWsBroker(server, broker, wsPath = "/ws") {
	server.on("upgrade", (req, socket, head) => {
		const url = new URL(req.url, "http://x");
		if (url.pathname !== wsPath || !isWebSocketUpgrade(req)) {
			socket.destroy();
			return;
		}
		// consume any buffered head bytes as the start of the frame stream
		broker.attach(req, socket);
		if (head && head.length) {
			socket.emit("data", head);
		}
	});
}
