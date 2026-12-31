import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

before(() => {
	process.env.ANGELAGENT_FILES_DIR = mkdtempSync(join(tmpdir(), "aa-files-"));
});

const {
	saveUploadedFile,
	readFileMeta,
	readFileBytes,
	foldAttachments,
	MAX_FILE_BYTES,
} = await import("../backend/src/files.js");

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

test("save + meta round-trip", async () => {
	const meta = await saveUploadedFile("tenant-a", {
		name: "notes.txt",
		mime: "text/plain",
		dataBase64: b64("hello world"),
	});
	assert.equal(meta.name, "notes.txt");
	assert.equal(meta.size, 11);
	const back = await readFileMeta(meta.id);
	assert.equal(back.tenantId, "tenant-a");
});

test("oversize upload is rejected with 413", async () => {
	const big = Buffer.alloc(MAX_FILE_BYTES + 1, 65).toString("base64");
	await assert.rejects(
		() => saveUploadedFile("tenant-a", { name: "big.bin", mime: "application/octet-stream", dataBase64: big }),
		(e) => e.status === 413,
	);
});

test("fold inlines text for the owning tenant only", async () => {
	const meta = await saveUploadedFile("tenant-a", {
		name: "secret-code.txt",
		mime: "text/plain",
		dataBase64: b64("CODEWORD: PLUMERIA-7"),
	});
	const own = await foldAttachments("tenant-a", "what is in my file?", [meta.id]);
	assert.match(own, /PLUMERIA-7/);
	assert.match(own, /\[Attached file: secret-code\.txt\]/);
	const other = await foldAttachments("tenant-b", "what is in my file?", [meta.id]);
	assert.equal(other, "what is in my file?");
});

test("fold notes images honestly without inlining", async () => {
	const meta = await saveUploadedFile("tenant-a", {
		name: "pic.png",
		mime: "image/png",
		dataBase64: b64("not-a-real-png"),
	});
	const out = await foldAttachments("tenant-a", "look", [meta.id]);
	assert.match(out, /\[Attached image: pic\.png/);
	// 2026-12-31: images ARE passed to the model now, via the rich fold
	// (foldAttachmentsRich in the chat paths). This text-only fold must
	// still note the image WITHOUT inlining its base64 payload.
	assert.ok(!out.includes(b64("not-a-real-png")), "text fold must not inline image bytes");
});

test("path-traversal ids are rejected at the module boundary", async () => {
	assert.equal(await readFileMeta("../../package"), null);
	assert.equal(await readFileMeta("..\\..\\secrets"), null);
	assert.equal(await readFileMeta("a/b"), null);
	await assert.rejects(
		() => readFileBytes("../../../etc/passwd"),
		(e) => e.status === 400,
	);
	// A traversal id in the body attachments list folds nothing and throws nothing.
	const out = await foldAttachments("tenant-a", "probe", ["../../package.json"]);
	assert.equal(out, "probe");
});
