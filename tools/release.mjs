#!/usr/bin/env node
// tools/release.mjs — the atomic release cut. One command does the whole
// release discipline so no step can drift or get raced:
//
//   VERSION.md bump -> index.html meta sync -> CHANGELOG entry ->
//   VERIFY gate -> atomic commit (version in the message) -> push ->
//   POST-COMMIT PROOF that the commit actually contains the release files.
//
// WHY THIS EXISTS (2026-12-09): a parallel agent lane raced a hand-rolled
// release mid-write — its CHANGELOG write clobbered mine, dropped an entire
// version section, and regressed the index.html version meta. The hand-rolled
// sequence took minutes across many tool calls; this tool shrinks the window
// to milliseconds AND verifies afterwards. The verification is the part that
// turns "I think it committed" into evidence: `git show --name-only` must
// contain every release file, or the tool fails loudly and names what to
// reconcile. Never claim a release green from the push output alone.
//
// Usage:
//   node tools/release.mjs "one-line summary of the release"
//   node tools/release.mjs "summary" --skip-verify   (verify already run)
//   node tools/release.mjs "summary" --no-push       (local-only rehearsal)
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

// ---- pure helpers (exported for tests) -------------------------------------

// bumpPatch("0.44.4") -> "0.44.5". Accepts only a clean x.y.z token.
export function bumpPatch(version) {
	const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
	if (!m) throw new Error(`bumpPatch: not a clean x.y.z version: ${JSON.stringify(version)}`);
	return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

// The changelog section that goes at the TOP of CHANGELOG.md. Kept as pure
// text generation so the exact shape is testable without touching the repo.
export function changelogEntry(version, date, summary) {
	return `## [${version}] - ${date}\n\n- ${summary}\n`;
}

// syncMeta(html, version): rewrite the angelagent-version meta. Throws unless
// there is EXACTLY one occurrence to replace — a missing or doubled meta is
// itself a bug to surface, never something to guess through.
export function syncMeta(html, version) {
	const re = /(<meta name="angelagent-version" content=")[^"]+(" \/>)/g;
	const matches = html.match(re) || [];
	if (matches.length !== 1) {
		throw new Error(`syncMeta: expected exactly 1 version meta, found ${matches.length}`);
	}
	return html.replace(re, `$1${version}$2`);
}

// committedFiles(gitShowOutput): the file list of `git show --name-only
// --format= HEAD` (paths only). Defensive extras: drop indented lines (a
// commit-message line if a caller passes the default format) and known git
// headers — belt-and-braces so a different git invocation cannot smuggle a
// message line in as a "file". Trimming happens AFTER the indentation filter,
// since indentation is exactly the marker that separates message from paths.
export function committedFiles(nameOnlyOutput) {
	return String(nameOnlyOutput)
		.split("\n")
		.filter((l) => l && !/^\s/.test(l))
		.map((l) => l.trim())
		.filter((l) => !l.startsWith("commit ") && !l.startsWith("Author:") &&
			!l.startsWith("Date:") && !/^\d+ files? changed/.test(l));
}

// takenVersions(changelogText): every `## [x.y.z]` header already in the
// changelog. These numbers are CLAIMED — a release must never reuse one.
export function takenVersions(changelogText) {
	return [...String(changelogText).matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)]
		.map((m) => m[1]);
}

// nextFreePatch(version, taken): the first patch number after `version` that
// no existing changelog header claims. WHY: two lanes can both read
// 0.44.6 and both compute 0.44.7 (it happened twice on 2026-12-09 — colliding
// sibling `## [0.44.5]` headers, one clobbered fix). Walking past taken
// numbers shrinks the collision to a millisecond window instead of a
// minutes-long hand-rolled one; the post-commit duplicate proof catches any
// remainder.
export function nextFreePatch(version, taken) {
	const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
	if (!m) throw new Error(`nextFreePatch: not a clean x.y.z version: ${JSON.stringify(version)}`);
	const claimed = new Set(taken);
	let patch = Number(m[3]);
	let candidate;
	do {
		candidate = `${m[1]}.${m[2]}.${++patch}`;
	} while (claimed.has(candidate));
	return candidate;
}

// contentProof(headVersion, headChangelog, headHtml, version): the
// content-level proof that a release landed in HEAD regardless of WHICH
// commit carried it. Returns the list of failed checks (empty = proved).
// WHY (2026-12-09): a parallel lane's `git add .` sweep can commit these
// release files into ITS commit between our writes and our commit — the
// v0.44.36 release crashed exactly there while the content had already
// landed in lane commit d7754a6. The file-list proof alone cannot tell "the
// lane committed my bump" from "the lane reverted my bump" — only content
// can. So an empty commit is not a failure; it is a claim to verify here.
export function contentProof(headVersion, headChangelog, headHtml, version) {
	const missing = [];
	if (String(headVersion).trim() !== version) {
		missing.push(`VERSION.md is ${headVersion || "(none)"} not ${version}`);
	}
	const headers = takenVersions(headChangelog).filter((v) => v === version).length;
	if (headers !== 1) {
		missing.push(`CHANGELOG.md has ${headers} x "## [${version}]" sections (want exactly 1)`);
	}
	if (!String(headHtml).includes(`content="${version}"`)) {
		missing.push(`frontend/index.html version meta is not ${version}`);
	}
	return missing;
}

// ---- the release itself ----------------------------------------------------

function git(...args) {
	return execFileSync("git", args, { encoding: "utf8" });
}

function main() {
	const argv = process.argv.slice(2);
	const skipVerify = argv.includes("--skip-verify");
	const noPush = argv.includes("--no-push");
	const summary = argv.filter((a) => !a.startsWith("--")).join(" ").trim();
	if (!summary) {
		console.error('usage: node tools/release.mjs "<one-line summary>" [--skip-verify] [--no-push]');
		process.exit(2);
	}

	// 1. Single version source: VERSION.md's first semver token (same rule as
	//    backend/src/version.js, which reads it live at runtime).
	const oldVersion = (readFileSync("VERSION.md", "utf8").match(/\d+\.\d+\.\d+/) || [])[0];
	if (!oldVersion) throw new Error("VERSION.md holds no semver token");
	// Skip past any version a parallel lane already claimed in the changelog.
	const changelogBefore = readFileSync("CHANGELOG.md", "utf8");
	const version = nextFreePatch(bumpPatch(oldVersion), takenVersions(changelogBefore));
	const date = new Date().toISOString().slice(0, 10);

	// 2. All three release-file writes in ONE process — this is the race
	//    mitigation: the window between them is microseconds, not the minutes
	//    a multi-call hand-rolled sequence leaves open to parallel lanes.
	writeFileSync("VERSION.md", version + "\n");
	const html = readFileSync("frontend/index.html", "utf8");
	writeFileSync("frontend/index.html", syncMeta(html, version));
	writeFileSync("CHANGELOG.md", changelogEntry(version, date, summary) + changelogBefore);
	console.log(`version: ${oldVersion} -> ${version}`);

	// 3. The repo gate BEFORE the commit: a release never lands unverified.
	if (!skipVerify) {
		console.log("running npm run verify ...");
		// Windows spawning needs shell:true for npm: bare-name execFileSync
		// dies with ENOENT (first dogfood run), and Node >=22 REFUSES to
		// spawn .cmd shims without a shell at all (second run, EINVAL-family
		// block from the batch-injection CVE fix). tools/verify.mjs uses the
		// same shell:true route - that is the repo convention for npm.
		execFileSync("npm", ["run", "verify"], { stdio: "inherit", shell: true });
	}

	// 4. Atomic commit with the version explicitly in the message (rule).
	//    LANE-SWEEP TOLERANCE: when a parallel lane's `git add .` already
	//    swept these files into its own commit, the tree is clean and
	//    `git commit` exits non-zero ("nothing to commit") — which crashed
	//    the 2026-12-09 v0.44.36 release with only a Node stack tail even
	//    though the content had landed. An empty commit is therefore not a
	//    failure: fall through to the content proof, which decides honestly
	//    whether the release is really in HEAD.
	git("add", "-A");
	let absorbedBy = null;
	if (git("status", "--porcelain").trim()) {
		try {
			git("commit", "-m", `release: v${version} - ${summary}`);
		} catch {
			// Lost the race between the status check and the commit — same
			// absorb path, decided by the proof below.
			absorbedBy = git("rev-parse", "--short", "HEAD").trim();
		}
	} else {
		absorbedBy = git("rev-parse", "--short", "HEAD").trim();
	}

	// 5. POST-COMMIT PROOF: the commit must actually contain the release
	//    files. This is the check that would have caught the 2026-12-09
	//    clobber the moment it happened instead of a cycle later.
	//    --format= (empty) makes `git show --name-only` print ONLY the paths —
	//    no commit/Author/Date/message header to confuse with file lines.
	const files = committedFiles(git("show", "--name-only", "--format=", "HEAD"));
	const required = ["VERSION.md", "CHANGELOG.md", "frontend/index.html"];
	const missing = required.filter((f) => !files.includes(f));
	// Duplicate-header proof: exactly ONE `## [version]` section may exist —
	// two colliding siblings is precisely the failure mode of 2026-12-09.
	const headers = takenVersions(readFileSync("CHANGELOG.md", "utf8"))
		.filter((v) => v === version).length;
	if (headers !== 1) {
		console.error(`RELEASE PROOF FAILED: CHANGELOG.md has ${headers} x "## [${version}]" sections (want exactly 1)`);
		console.error("A parallel lane collided on this version. Merge the sibling entries");
		console.error("into one section, then re-run with --skip-verify.");
		process.exit(1);
	}
	if (missing.length) {
		console.error(`RELEASE PROOF FAILED: HEAD does not contain ${missing.join(", ")}`);
		console.error("A parallel write raced the commit. Reconcile CHANGELOG/VERSION by hand,");
		console.error("then re-run with --skip-verify after checking git show --stat HEAD.");
		process.exit(1);
	}
	// Content proof (not just file-list): in the absorb case this is the ONLY
	// thing separating "the lane carried my release" from "the lane reverted
	// my release". Prove the HEAD CONTENT matches the version we wrote.
	const contentMissing = contentProof(
		(git("show", "HEAD:VERSION.md").match(/\d+\.\d+\.\d+/) || [])[0],
		git("show", "HEAD:CHANGELOG.md"),
		git("show", "HEAD:frontend/index.html"),
		version,
	);
	if (contentMissing.length) {
		console.error("RELEASE PROOF FAILED (release content not in HEAD):");
		for (const c of contentMissing) console.error(`  - ${c}`);
		console.error("A parallel lane's commit raced or reverted the release files.");
		console.error("Reconcile VERSION/CHANGELOG/index.html by hand, then re-run with --skip-verify.");
		process.exit(1);
	}

	if (!noPush) git("push");
	console.log(absorbedBy
		? `RELEASE OK v${version} (absorbed by parallel-lane commit ${absorbedBy} - proof: ${required.join(", ")} all in HEAD with matching content)`
		: `RELEASE OK v${version} (proof: ${required.join(", ")} all in HEAD)`);
}

// CLI entry only — importing this module in tests never runs a release.
if (process.argv[1] && process.argv[1].endsWith("release.mjs")) main();
