// tests/ws-transport.test.js — minimal WebSocket server (backend/src/ws.js)
// for the A2A_EXTENSION_SPEC §1.1 "persistent WebSocket link to the local
// backend."
//
// Zero external dependencies — raw RFC 6455 framing on node:http upgrade.
//
//   W-T1: encodeTextFrame/decodeFrame round-trip (short payload).
//   W-T2: encodeTextFrame/decodeFrame round-trip (extended 16-bit length).
//   W-T3: decodeFrame returns null on incomplete frame.
//   W-T4: decodeFrame decodes masked client frames (XOR unmask).
//   W-T5: acceptKey computes the RFC 6455 Sec-WebSocket-Accept value.
//   W-T6: isWebSocketUpgrade validates the handshake preconditions.
//   W-T7: WsBroker.broadcast sends to all connected clients.
//   W-T8: WsBroker handles ping/pong and close.
//   W-T9: attachWsBroker wires into an HTTP server (handshake + push).
//
// Run: node --test tests/ws-transport.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
	encodeTextFrame,
	encodePingFrame,
	encodeCloseFrame,
	decodeFrame,
	acceptKey,
	isWebSocketUpgrade,
	WsBroker,
	attachWsBroker,
} from "../backend/src/ws.js";

// ---- W-T1: short round-trip ------------------------------------------------
test("W-T1: encodeTextFrame/decodeFrame round-trip (short payload)", () => {
	const text = "hello world";
	const frame = encodeTextFrame(text);
	const decoded = decodeFrame(frame);
	assert.equal(decoded.opcode, 0x1);
	assert.equal(decoded.payload.toString("utf8"), text);
	assert.equal(decoded.rest.length, 0);
});

// ---- W-T2: extended 16-bit length -----------------------------------------
test("W-T2: encodeTextFrame/decodeFrame round-trip (extended length)", () => {
	const text = "x".repeat(300); // > 125, < 65536
	const frame = encodeTextFrame(text);
	assert.equal(frame[1], 126, "extended 16-bit length indicator");
	const decoded = decodeFrame(frame);
	assert.equal(decoded.opcode, 0x1);
	assert.equal(decoded.payload.toString("utf8"), text);
});

// ---- W-T3: incomplete frame ------------------------------------------------
test("W-T3: decodeFrame returns null on incomplete frame", () => {
	const frame = encodeTextFrame("hello");
	const truncated = frame.subarray(0, frame.length - 1);
	assert.equal(decodeFrame(truncated), null);
	assert.equal(decodeFrame(Buffer.alloc(0)), null);
});

// ---- W-T4: masked client frames --------------------------------------------
test("W-T4: decodeFrame decodes masked client frames", () => {
	const text = "from client";
	const payload = Buffer.from(text, "utf8");
	const maskKey = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
	const masked = Buffer.alloc(payload.length);
	for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ maskKey[i % 4];

	const frame = Buffer.alloc(2 + 4 + payload.length);
	frame[0] = 0x81; // FIN + text
	frame[1] = 0x80 | payload.length; // MASK=1
	maskKey.copy(frame, 2);
	masked.copy(frame, 6);

	const decoded = decodeFrame(frame);
	assert.equal(decoded.opcode, 0x1);
	assert.equal(decoded.payload.toString("utf8"), text);
});

// ---- W-T5: acceptKey -------------------------------------------------------
test("W-T5: acceptKey computes the RFC 6455 Sec-WebSocket-Accept", () => {
	// RFC 6455 §1.3 example: key "dGhlIHNhbXBsZSBub25jZQ==" →
	// "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
	assert.equal(acceptKey("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});

// ---- W-T6: isWebSocketUpgrade ---------------------------------------------
test("W-T6: isWebSocketUpgrade validates handshake preconditions", () => {
	const good = {
		headers: {
			upgrade: "websocket",
			connection: "Upgrade",
			"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
			"sec-websocket-version": "13",
		},
	};
	assert.equal(isWebSocketUpgrade(good), true);
	assert.equal(isWebSocketUpgrade({ headers: {} }), false);
	assert.equal(isWebSocketUpgrade({ headers: { upgrade: "websocket" } }), false);
});

// ---- W-T7: WsBroker.broadcast ---------------------------------------------
function makeFakeSocket() {
	const writes = [];
	return {
		writes,
		write(buf) {
			writes.push(Buffer.from(buf));
			return true;
		},
		end() {},
		destroy() {},
		on() {},
		emit() {},
	};
}

test("W-T7: WsBroker.broadcast sends to all connected clients", () => {
	const broker = new WsBroker();
	const sock1 = makeFakeSocket();
	const sock2 = makeFakeSocket();
	broker.clients.add({ socket: sock1, buf: Buffer.alloc(0) });
	broker.clients.add({ socket: sock2, buf: Buffer.alloc(0) });
	broker.broadcast({ type: "message", text: "hi" });
	assert.equal(sock1.writes.length, 1);
	assert.equal(sock2.writes.length, 1);
	const decoded = decodeFrame(sock1.writes[0]);
	assert.equal(JSON.parse(decoded.payload.toString("utf8")).text, "hi");
});

// ---- W-T8: ping/close frames -----------------------------------------------
test("W-T8: encodePingFrame and encodeCloseFrame produce valid opcodes", () => {
	const ping = encodePingFrame(Buffer.from("p"));
	assert.equal(ping[0] & 0x0f, 0x9, "ping opcode");
	const close = encodeCloseFrame();
	assert.equal(close[0] & 0x0f, 0x8, "close opcode");
});

// ---- W-T9: full handshake + push over real HTTP ----------------------------
test("W-T9: attachWsBroker wires into an HTTP server", async () => {
	const broker = new WsBroker();
	const server = createServer((_req, res) => res.end("http"));
	attachWsBroker(server, broker, "/ws");

	await new Promise((r) => server.listen(0, r));
	const port = server.address().port;

	// open a raw TCP connection and do the WS handshake
	const { default: net } = await import("node:net");
	const sock = net.connect(port);
	await new Promise((r) => sock.on("connect", r));

	const key = "dGhlIHNhbXBsZSBub25jZQ==";
	sock.write(
		`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
	);

	const handshake = await new Promise((resolve) => {
		let data = Buffer.alloc(0);
		sock.on("data", (chunk) => {
			data = Buffer.concat([data, chunk]);
			const s = data.toString("utf8");
			if (s.includes("\r\n\r\n")) resolve(s);
		});
	});
	assert.match(handshake, /101 Switching Protocols/);
	assert.match(handshake, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
	assert.equal(broker.size, 1, "client registered after handshake");

	// broadcast a push and read it back as a WS frame
	broker.broadcast({ type: "message", text: "pushed" });
	const pushed = await new Promise((resolve) => {
		sock.on("data", (chunk) => {
			const f = decodeFrame(chunk);
			if (f) resolve(f);
		});
	});
	assert.equal(pushed.opcode, 0x1);
	assert.equal(JSON.parse(pushed.payload.toString("utf8")).text, "pushed");

	sock.destroy();
	server.close();
});
