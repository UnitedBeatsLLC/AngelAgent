// tests/html-pattern-vflag.test.js — portfolio guard for the HTML `pattern=`
// v-flag class (found 2026-12-09, signup slug).
//
// WHY THIS EXISTS: Chromium 112+ compiles `pattern=` with the RegExp `v` flag.
// Under `v`, a bare literal `-` (and other reserved punctuators) inside a
// character class is a SyntaxError, and per spec an uncompilable pattern
// SILENTLY drops the constraint (`validity.valid: true` for garbage). The
// signup slug shipped `pattern="[a-z0-9-]+"` and the native guard was
// completely dead while looking fine in the markup. The fix was an escaped
// dash (`[a-z0-9\-]+`). This test is the portfolio-level stand-in for "audit
// every pattern= attribute" — any future attribute must compile under `v`.
//
// Scope: frontend markup + frontend JS string templates that emit pattern=.
// A schema-driven `pattern="${schema.pattern}"` was mentioned in the 2026-12-09
// audit notes but no such validator remains in this tree; if one returns, it
// needs the same compile check at the schema-validation boundary.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontendDir = path.join(root, "frontend");

function collectPatternAttrs(src) {
	const out = [];
	// pattern="..." and pattern='...' in HTML / JS template strings
	const re = /pattern\s*=\s*(["'])([^"']*)\1/g;
	let m;
	while ((m = re.exec(src))) out.push(m[2]);
	return out;
}

function walkFrontend(dir) {
	const files = [];
	for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, ent.name);
		if (ent.isDirectory()) files.push(...walkFrontend(p));
		else if (/\.(html?|js|mjs)$/.test(ent.name)) files.push(p);
	}
	return files;
}

test("every HTML pattern= attribute in frontend/ compiles under the RegExp v flag", () => {
	const offenders = [];
	const seen = [];
	for (const file of walkFrontend(frontendDir)) {
		const src = fs.readFileSync(file, "utf8");
		for (const pat of collectPatternAttrs(src)) {
			seen.push({ file: path.relative(root, file), pat });
			try {
				// Chromium 112+ uses 'v'. A throw here is exactly the silent-drop
				// class: the browser would skip the constraint entirely.
				new RegExp(pat, "v");
			} catch (e) {
				offenders.push({ file: path.relative(root, file), pat, err: String(e.message || e) });
			}
		}
	}
	assert.ok(seen.length > 0, "expected at least one pattern= attribute in frontend/ (the signup slug)");
	assert.deepEqual(
		offenders,
		[],
		`pattern= attributes that fail RegExp 'v' compile (Chromium silently DROPS these constraints):\n` +
			offenders.map((o) => `  ${o.file}: pattern="${o.pat}" -> ${o.err}`).join("\n"),
	);
});

test("the known signup slug pattern is the escaped-dash form", () => {
	const html = fs.readFileSync(path.join(frontendDir, "index.html"), "utf8");
	assert.ok(
		html.includes('pattern="[a-z0-9\\-]+"'),
		"signup slug must use an escaped dash ([a-z0-9\\-]+) so the v-flag compile keeps the constraint",
	);
	assert.ok(
		!html.includes('pattern="[a-z0-9-]+"'),
		"bare-dash character class is the silent-drop bug — never ship pattern=\"[a-z0-9-]+\"",
	);
});
