// tests/vision-passthrough.test.js — pins the 2026-12-31 vision
// pass-through (rec #5): image attachments reach the model as image
// parts instead of an honest-but-useless note.
//
// WHY: since the Dec 29 attachments build, images were stored and noted
// ("visual content is not passed to the model in this version"). The
// tenant providers are multimodal; the pipeline just never converted.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_FILES_DIR = mkdtempSync(join(tmpdir(), "aa-files-"));

const { saveUploadedFile, foldAttachmentsRich } = await import("../backend/src/files.js");
const { wireContent, toOpenAIMessages } = await import("../backend/src/gateway.js");
const { AgentRuntime, modelMessages } = await import("../backend/src/agent.js");

// 1x1 transparent PNG
const PNG_B64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

test("foldAttachmentsRich returns image parts + folds text files", async () => {
	const img = await saveUploadedFile("t1", { name: "dot.png", mime: "image/png", dataBase64: PNG_B64 });
	const txt = await saveUploadedFile("t1", {
		name: "note.txt",
		mime: "text/plain",
		dataBase64: Buffer.from("hello file").toString("base64"),
	});
	const out = await foldAttachmentsRich("t1", "look at this", [img.id, txt.id]);
	assert.equal(out.images.length, 1);
	assert.equal(out.images[0].mediaType, "image/png");
	assert.equal(out.images[0].dataBase64, PNG_B64);
	assert.ok(out.text.includes("hello file"), "text file folded into text");
	// another tenant's file is invisible (fail-closed scoping intact)
	const other = await foldAttachmentsRich("t2", "look", [img.id]);
	assert.equal(other.images.length, 0);
});

test("wireContent converts Anthropic image blocks to OpenAI image_url parts", () => {
	const content = [
		{ type: "text", text: "what color is this dot?" },
		{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG_B64 } },
	];
	const wire = wireContent(content);
	assert.ok(Array.isArray(wire));
	assert.equal(wire[0].type, "text");
	assert.equal(wire[1].type, "image_url");
	assert.ok(wire[1].image_url.url.startsWith("data:image/png;base64,"));
	assert.equal(wireContent("plain"), "plain");
	const turns = toOpenAIMessages([{ role: "user", content }]);
	assert.equal(turns.length, 1);
	assert.ok(Array.isArray(turns[0].content));
	assert.equal(turns[0].content[1].type, "image_url");
});

test("a chat turn with an image attachment stores + sends image blocks", async () => {
	const img = await saveUploadedFile("t1", { name: "dot.png", mime: "image/png", dataBase64: PNG_B64 });
	const messages = [];
	let sentMessages = null;
	const store = {
		searchFacts: async () => [],
		putFact: async (f) => f,
		pendingDeliveries: () => [],
		markDeliveries: () => {},
		addMessage: (sid, m) => {
			const msg = { id: `m${messages.length + 1}`, ts: new Date().toISOString(), ...m };
			messages.push(msg);
			return msg;
		},
		listMessages: () => messages,
		audit: () => {},
		updateSession: () => {},
	};
	const gateway = {
		complete: async (tenant, { messages: ms }) => {
			sentMessages = ms;
			return { text: "I see a dot", usage: { inputTokens: 1, outputTokens: 1 } };
		},
	};
	const runtime = new AgentRuntime(store, gateway, null, null, { promptFiles: () => ({}) });
	await runtime.chat({
		tenant: { id: "t1", provider: { kind: "mock" } },
		session: { id: "s1", role: "owner", userId: "u1" },
		userText: "what is in this image?",
		attachments: [img.id],
	});
	const userMsg = sentMessages.find((m) => m.role === "user");
	assert.ok(Array.isArray(userMsg.content), "provider received block-array content");
	const imageBlock = userMsg.content.find((b) => b.type === "image");
	assert.ok(imageBlock, "image block present");
	assert.equal(imageBlock.source.data, PNG_B64);
	// and the stored history survives modelMessages with the tag on the text block
	const modeled = modelMessages(messages.map((m) => ({ role: m.role, content: m.content, ts: m.ts })));
	const modeledUser = modeled.find((m) => m.role === "user");
	assert.ok(Array.isArray(modeledUser.content));
	assert.ok(modeledUser.content.some((b) => b.type === "image"));
	assert.ok(modeledUser.content[0].text.includes("what is in this image?"));
});

test("applyTurnTimeout floors vision turns at 120s, leaves text turns alone", async () => {
	const { applyTurnTimeout } = await import("../backend/src/gateway.js");
	const p1 = { timeoutMs: 30_000 };
	applyTurnTimeout(p1, [{ role: "user", content: [{ type: "image", source: { data: "x" } }] }]);
	assert.equal(p1.timeoutMs, 120_000);
	const p2 = { timeoutMs: 30_000 };
	applyTurnTimeout(p2, [{ role: "user", content: "just text" }]);
	assert.equal(p2.timeoutMs, 30_000);
	const p3 = { timeoutMs: 180_000 };
	applyTurnTimeout(p3, [{ role: "user", content: [{ type: "image", source: { data: "x" } }] }]);
	assert.equal(p3.timeoutMs, 180_000, "never lowers a longer timeout");
});
