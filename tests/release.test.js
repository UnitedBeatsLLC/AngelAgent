// tests/release.test.js — contract tests for tools/release.mjs (the atomic
// release cut). The pure helpers are pinned here so the release discipline
// cannot drift: version bump semantics, the changelog section shape, the
// exactly-one-meta rule, and the post-commit proof file-list parser.
//
// Why these four specifically (2026-12-09 race): the failed release was a
// hand-rolled sequence whose writes and commit got clobbered by a parallel
// lane. The tool's POST-COMMIT PROOF is the guard; these tests pin the
// parsing the guard relies on.
import test from "node:test";
import assert from "node:assert/strict";
import {
	bumpPatch,
	changelogEntry,
	syncMeta,
	committedFiles,
	takenVersions,
	nextFreePatch,
	contentProof,
} from "../tools/release.mjs";

test("bumpPatch: patch-only increment, formatting preserved", () => {
	assert.equal(bumpPatch("0.44.4"), "0.44.5");
	assert.equal(bumpPatch("  1.0.0\n"), "1.0.1");
	assert.equal(bumpPatch("9.9.999"), "9.9.1000");
});

test("bumpPatch: dirty input throws instead of guessing", () => {
	// A garbled VERSION.md must stop the release, never produce a version.
	for (const bad of ["0.44", "v0.44.4", "0.44.4-rc1", "", "banana"]) {
		assert.throws(() => bumpPatch(bad), /not a clean/, `should reject ${bad}`);
	}
});

test("changelogEntry: the exact section shape", () => {
	assert.equal(
		changelogEntry("0.44.5", "2026-12-09", "the summary line"),
		"## [0.44.5] - 2026-12-09\n\n- the summary line\n",
	);
});

test("syncMeta: exactly-one rule", () => {
	const html = '<head><meta name="angelagent-version" content="0.44.1" /></head>';
	assert.equal(
		syncMeta(html, "0.44.5"),
		'<head><meta name="angelagent-version" content="0.44.5" /></head>',
	);
	// Missing meta -> throw. Doubled meta -> throw. Both are bugs to surface.
	assert.throws(() => syncMeta("<head></head>", "1.2.3"), /expected exactly 1/);
	assert.throws(
		() =>
			syncMeta(
				'<meta name="angelagent-version" content="1.0.0" />x' +
					'<meta name="angelagent-version" content="1.0.0" />',
				"1.2.3",
			),
		/expected exactly 1/,
	);
});

test("takenVersions: claims every version header a release must not reuse", () => {
	const log = [
		"## [0.44.6] - 2026-12-09",
		"",
		"- some entry",
		"## [0.44.5] - 2026-12-09",
		"",
		"## [0.44.4] - 2026-12-09",
		"",
		"### not a header, and not a version",
		"## [unreleased] - never matches",
	].join("\n");
	assert.deepEqual(takenVersions(log), ["0.44.6", "0.44.5", "0.44.4"]);
	assert.deepEqual(takenVersions(""), []);
});

test("nextFreePatch: walks past versions a parallel lane already claimed", () => {
	// The exact 2026-12-09 scenario: two lanes both read 0.44.6 and both
	// compute 0.44.7 — the second one must skip to 0.44.8.
	const taken = ["0.44.7", "0.44.5"];
	assert.equal(nextFreePatch("0.44.6", taken), "0.44.8");
	// No collisions -> plain patch bump.
	assert.equal(nextFreePatch("0.44.6", []), "0.44.7");
	// Dense claims -> keeps walking.
	assert.equal(nextFreePatch("1.0.0", ["1.0.1", "1.0.2", "1.0.3"]), "1.0.4");
	// Dirty input throws, same contract as bumpPatch.
	assert.throws(() => nextFreePatch("nope", []), /not a clean/);
});

test("committedFiles: parses real --format= output, keeps only paths", () => {
	// Real `git show --name-only --format= HEAD` output: bare paths, nothing else.
	const out = ["CHANGELOG.md", "VERSION.md", "frontend/index.html", ""].join("\n");
	assert.deepEqual(committedFiles(out), [
		"CHANGELOG.md",
		"VERSION.md",
		"frontend/index.html",
	]);
	// Belt-and-braces: if a caller passes the DEFAULT git format instead,
	// headers and the indented commit message must still not parse as files.
	const withHeader = [
		"commit abc123 (HEAD -> main)",
		"Author: Someone <s@example.com>",
		"Date:   Tue Dec 9 09:04:48 2026 -0500",
		"",
		"    release: v0.44.5 - summary",
		"",
		"CHANGELOG.md",
		"VERSION.md",
		" 3 files changed, 10 insertions(+)",
		"",
	].join("\n");
	assert.deepEqual(committedFiles(withHeader), ["CHANGELOG.md", "VERSION.md"]);
	// The proof check depends on this: a release file absent here == failure.
	const clobbered = out.replace("CHANGELOG.md\n", "");
	assert.ok(!committedFiles(clobbered).includes("CHANGELOG.md"));
});

test("contentProof: a lane-carried release passes with empty failure list", () => {
	const v = "0.44.36";
	assert.deepEqual(
		contentProof(v, `## [${v}] - 2026-12-09\n\n- entry\n`, `<meta name="angelagent-version" content="${v}" />`, v),
		[],
	);
});

test("contentProof: a reverted or wrong VERSION.md is caught", () => {
	const v = "0.44.36";
	const bad = contentProof("0.44.34", `## [${v}] - 2026-12-09\n`, `<meta name="angelagent-version" content="${v}" />`, v);
	assert.equal(bad.length, 1);
	assert.match(bad[0], /VERSION\.md/);
});

test("contentProof: duplicate changelog sections are caught", () => {
	const v = "0.44.36";
	const dup = contentProof(v, `## [${v}] - 2026-12-09\n\n- a\n\n## [${v}] - 2026-12-09\n\n- b\n`, `<meta name="angelagent-version" content="${v}" />`, v);
	assert.equal(dup.length, 1);
	assert.match(dup[0], /CHANGELOG/);
});

test("contentProof: a missing version meta is caught", () => {
	const v = "0.44.36";
	const bad = contentProof(v, `## [${v}] - 2026-12-09\n`, `<meta name="angelagent-version" content="0.44.34" />`, v);
	assert.equal(bad.length, 1);
	assert.match(bad[0], /index\.html/);
});
