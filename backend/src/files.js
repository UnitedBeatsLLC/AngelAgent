// files.js - user file attachments (Dec 29, 2026, Robert's composer "+"
// directive). Uploads are stored per-tenant under backend/data/files as
// <id> (bytes) + <id>.json (metadata sidecar). Text files fold into the
// chat prompt as fenced blocks; images and binaries are stored with the
// message and noted honestly (visual/binary content is not passed to the
// model in this version).
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

export const MAX_FILE_BYTES = 512 * 1024;
const TEXT_EXT = new Set(["txt", "md", "markdown", "js", "mjs", "ts", "tsx", "jsx", "json", "csv", "log", "py", "html", "css", "xml", "yml", "yaml", "sh", "java", "c", "h", "cpp", "go", "rs", "rb", "php", "sql", "ini", "toml"]);

export function filesDir() {
	return (
		process.env.ANGELAGENT_FILES_DIR ||
		join(dirname(fileURLToPath(import.meta.url)), "..", "data", "files")
	);
}

function sanitizeName(name) {
	const base = basename(String(name || "file")).replace(/[^\w.\- ]+/g, "_");
	return base.slice(0, 120) || "file";
}

export async function saveUploadedFile(tenantId, { name, mime, dataBase64 }) {
	if (!dataBase64 || typeof dataBase64 !== "string")
		throw Object.assign(new Error("dataBase64 required"), { status: 400 });
	const bytes = Buffer.from(dataBase64, "base64");
	if (bytes.length === 0)
		throw Object.assign(new Error("empty file"), { status: 400 });
	if (bytes.length > MAX_FILE_BYTES)
		throw Object.assign(
			new Error(`file too large (max ${MAX_FILE_BYTES} bytes)`),
			{ status: 413 },
		);
	const id = randomBytes(9).toString("hex");
	const meta = {
		id,
		tenantId,
		name: sanitizeName(name),
		mime: String(mime || "application/octet-stream").slice(0, 100),
		size: bytes.length,
		createdAt: new Date().toISOString(),
	};
	const dir = filesDir();
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, id), bytes);
	await writeFile(join(dir, id + ".json"), JSON.stringify(meta));
	return meta;
}

// Ids are server-generated 18-char hex, but the fold path takes them from the
// request body: validate before any join() so a crafted id can never traverse
// out of the files dir (the GET route already constrains [\w-]+; this closes
// the module boundary against every caller).
const SAFE_ID = /^[\w-]{1,64}$/;

export async function readFileMeta(id) {
	if (!SAFE_ID.test(String(id))) return null;
	try {
		return JSON.parse(await readFile(join(filesDir(), id + ".json"), "utf8"));
	} catch {
		return null;
	}
}

export async function readFileBytes(id) {
	if (!SAFE_ID.test(String(id)))
		throw Object.assign(new Error("bad file id"), { status: 400 });
	return readFile(join(filesDir(), id));
}

export function isTextFile(meta) {
	if (!meta) return false;
	if (/^text\//.test(meta.mime)) return true;
	if (/application\/(json|javascript|xml|x-yaml)/.test(meta.mime)) return true;
	const ext = (meta.name.split(".").pop() || "").toLowerCase();
	return TEXT_EXT.has(ext);
}

export async function foldAttachments(tenantId, userText, attachments) {
	let out = String(userText);
	let used = 0;
	for (const id of (attachments || []).slice(0, 6)) {
		const meta = await readFileMeta(String(id));
		if (!meta || meta.tenantId !== tenantId) continue;
		used++;
		if (isTextFile(meta)) {
			const content = (await readFileBytes(meta.id)).toString("utf8");
			const capped =
				content.length > 24_000
					? content.slice(0, 24_000) + "\n[truncated at 24000 chars]"
					: content;
			out += `\n\n[Attached file: ${meta.name}]\n\`\`\`\n${capped}\n\`\`\``;
		} else if (/^image\//.test(meta.mime)) {
			out += `\n\n[Attached image: ${meta.name} (${meta.mime}, ${meta.size} bytes)]`;
		} else {
			out += `\n\n[Attached file: ${meta.name} (${meta.mime}, ${meta.size} bytes) - stored with this message; binary content is not passed to the model.]`;
		}
	}
	return used ? out : String(userText);
}

// Rich fold (2026-12-31, vision pass-through): like foldAttachments, but
// image attachments come back as base64 parts so the chat paths can put
// them in front of a vision-capable model instead of only noting them.
// Text files still fold into the text; binaries keep the honest note.
export async function foldAttachmentsRich(tenantId, userText, attachments) {
	const images = [];
	let out = String(userText);
	let used = 0;
	for (const id of (attachments || []).slice(0, 6)) {
		const meta = await readFileMeta(String(id));
		if (!meta || meta.tenantId !== tenantId) continue;
		used++;
		if (isTextFile(meta)) {
			const content = (await readFileBytes(meta.id)).toString("utf8");
			const capped =
				content.length > 24_000
					? content.slice(0, 24_000) + "\n[truncated at 24000 chars]"
					: content;
			out += `\n\n[Attached file: ${meta.name}]\n\`\`\`\n${capped}\n\`\`\``;
		} else if (/^image\//.test(meta.mime)) {
			const bytes = await readFileBytes(meta.id);
			images.push({
				mediaType: meta.mime,
				dataBase64: bytes.toString("base64"),
				name: meta.name,
			});
			out += `\n\n[Attached image: ${meta.name}]`;
		} else {
			out += `\n\n[Attached file: ${meta.name} (${meta.mime}, ${meta.size} bytes) - stored with this message; binary content is not passed to the model.]`;
		}
	}
	return { text: used ? out : String(userText), images };
}
