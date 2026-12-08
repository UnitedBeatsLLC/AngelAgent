#!/usr/bin/env node
/**
 * tools/qa-rig/run-rig.mjs - the END-TO-END proof of the A2A connector's
 * leg-2 injection ("surface.prompt lands in the surface composer"), the one
 * hop no unit test or transport probe can see.
 *
 * WHY THIS EXISTS (2026-12-08): leg-2 shipped green on source-shape tests
 * and died in the live demo (injected:false). The transport was proven
 * (deploy/idempotency-probe.mjs CLEAN 4/4) and the adapter logic was proven
 * (tests/adapter-inject.test.js 10/10), but the REAL chain - extension
 * service worker, real pairing, real signing, real content script, real DOM -
 * was only ever observed manually. This rig observes it programmatically.
 *
 * TOPOLOGY (all local, all first-class product surfaces):
 *   backend   : 127.0.0.1:4173  - the extension's hardcoded API (worker.js),
 *               fresh store via ANGELAGENT_DB (open-dev auth = no token)
 *   fake muse : 127.0.0.1:8899  - a page whose DOM exercises the HARDENED
 *               adapter paths: contenteditable composer + aria-label-less
 *               label-scan Send button (exactly the shapes that broke live)
 *   browser   : Edge on a THROWAWAY profile with the rig extension loaded.
 *               Chromium 136+ ignores --remote-debugging-port on the default
 *               profile (by design), so the CDP instance MUST be separate.
 *               The rig extension is a byte-copy of connectors/extension with
 *               ONE difference: manifest matches include the fake-muse origin.
 *
 * PROOF CHAIN exercised here:
 *   provision tenant -> pair (mint code) -> __a2a.pair (claim, loopback) ->
 *   open surface -> register coordinator (role gate) -> sign surface.prompt ->
 *   POST /api/messages -> worker tick (alarm) -> inbox pull ->
 *   fetchAcceptedEnvelope (the leg-2 body-fetch bug fix) -> re-verify
 *   signature -> injectReply (session+account gates PASS positively) ->
 *   native-setter type -> label-scan click -> message appears -> verified.
 * Harvest leg-1 fires too: the page's seed turn is signed and posted as
 * surface.observation on content-script load.
 *
 * SAFETY: fresh temp store, [QA-AUDIT-TEST] payloads only, artifacts live in
 * temp dirs. Never touches the user's Edge profile or the production host.
 *
 * Usage: node tools/qa-rig/run-rig.mjs
 * Exit 0 = the full chain observed (message landed in the composer AND the
 * thread); non-zero = which stage failed is printed with the server/extension
 * reason body (never swallow the reason - see the idempotency-probe lesson).
 *
 * COMPLEXITY NOTE (cc gate, justified): main() is one linear, fail-closed
 * orchestration - its cyclomatic count IS the stage count (boot, wake, pair,
 * register, prompt, inject, assert), not nested logic. Extracting helpers
 * would scatter the stage order this header documents. Split it only if the
 * rig ever grows a second mode.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
	cpSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir, platform } from "node:os";
import { join, resolve } from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
// The rig owns its OWN CDP port (9333): :9222 is the shared/user surface and
// other lanes (and the user's own Edge) compete for it - the first rig runs
// lost that race and drove a stranger's tabs. A dedicated port makes the rig
// contention-proof and keeps the user's session untouchable.
const CDP = "http://127.0.0.1:9333";
const FAKE_PORT = 8899;
const FAKE_ORIGIN = `http://127.0.0.1:${FAKE_PORT}`;
const SESSION_PATH = "/chat/qa-rig-session"; // the page's "session id"
const ACCOUNT_KEY = "qa-rig-account"; // the page's stable account label
const EXT_SRC = join(ROOT, "connectors", "extension");
// UNIQUE per run: the same unpacked path keeps the same extension ID, and
// Edge then reuses its CACHED service-worker script - run 9 executed the
// pre-edit worker while the disk copy was already fixed (the stale
// "no muse.ai tab is open" notice was the tell). A fresh dir = fresh ID =
// guaranteed fresh code.
const EXT_BUILD = join(tmpdir(), `aa-qa-rig-ext-${Date.now()}`);
const EDGE =
	"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const EDGE_PROFILE = "C:\\Users\\hyper\\AppData\\Local\\AA-CDP-Profile";

const log = (...a) => console.log("[rig]", ...a);
const fail = (stage, detail) => {
	console.error(`[rig] FAIL at ${stage}: ${detail}`);
	process.exitCode = 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. build the rig extension --------------------------------------------
// Shipped sources stay the single source of truth; only the manifest's match
// list is patched. The copy is rebuilt every run so the rig always tests the
// CURRENT tree (no stale-copy drift - the exact class that hid the bug).
function buildExtension() {
	rmSync(EXT_BUILD, { recursive: true, force: true });
	mkdirSync(join(EXT_BUILD, "adapters"), { recursive: true });
	for (const f of ["worker.js", "envelope.js", "popup.html", "popup.js"])
		cpSync(join(EXT_SRC, f), join(EXT_BUILD, f));
	cpSync(join(EXT_SRC, "adapters", "muse.js"), join(EXT_BUILD, "adapters", "muse.js"));
	const manifest = JSON.parse(readFileSync(join(EXT_SRC, "manifest.json"), "utf8"));
	manifest.name = "A2A Universal Connector (QA-RIG)";
	const originMatch = `${FAKE_ORIGIN}/*`;
	manifest.content_scripts[0].matches.push(originMatch);
	manifest.host_permissions.push(originMatch);
	writeFileSync(join(EXT_BUILD, "manifest.json"), JSON.stringify(manifest, null, 2));
	// Drift guard: refuse to run a copy that lacks the manifest-driven worker
	// (stale sources or a bad copy must fail HERE, never as a silent
	// injection miss).
	const copiedWorker = readFileSync(join(EXT_BUILD, "worker.js"), "utf8");
	if (!copiedWorker.includes("no surface tab is open"))
		throw new Error("build drift: copied worker.js is not the manifest-driven version");
	log("extension built at", EXT_BUILD);
}

// ---- 2. fake muse surface ---------------------------------------------------
// DOM deliberately exercises the HARDENED selector paths (the live-breakers):
// contenteditable composer (NOT a textarea) and a Send button with no
// aria-label and no form (only its visible label "Send").
const FAKE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>[QA-AUDIT-TEST] fake muse</title></head>
<body>
  <div data-testid="account">${ACCOUNT_KEY}</div>
  <div id="thread">
    <div class="message-card"><span class="msg-name">Seed</span><span class="msg-time">t0</span>existing turn</div>
  </div>
  <div id="composer" contenteditable="true" role="textbox"></div>
  <button id="send">Send</button>
  <script>
    // Mimic muse: clicking Send posts the composer text as a new message
    // card, newest at the END (append-order thread).
    document.getElementById("send").addEventListener("click", () => {
      const c = document.getElementById("composer");
      const text = (c.textContent || "").trim();
      if (!text) return;
      const card = document.createElement("div");
      card.className = "message-card";
      const name = document.createElement("span");
      name.className = "msg-name";
      name.textContent = "You";
      const time = document.createElement("span");
      time.className = "msg-time";
      time.textContent = new Date().toISOString();
      card.appendChild(name);
      card.appendChild(time);
      card.appendChild(document.createTextNode(text));
      document.getElementById("thread").appendChild(card);
      c.textContent = "";
    });
  </script>
</body></html>`;

function startFakeMuse() {
	const server = createServer((req, res) => {
		if (req.url?.startsWith(SESSION_PATH)) {
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			res.end(FAKE_PAGE);
		} else {
			res.writeHead(404).end();
		}
	});
	return new Promise((r) => server.listen(FAKE_PORT, "127.0.0.1", () => r(server)));
}

// ---- 3. local backend on the extension's hardcoded API ---------------------
function startBackend() {
	const db = join(tmpdir(), `aa-qa-rig-store-${Date.now()}.json`);
	const child = spawn(process.execPath, [join(ROOT, "backend", "src", "server.js")], {
		cwd: ROOT,
		env: { ...process.env, ANGELAGENT_DB: db, ANGELAGENT_AUTH_TOKEN: "" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	child.stdout.on("data", () => {});
	// Backend boot noise is useful ONLY when the rig fails - buffer it.
	const errs = [];
	child.stderr.on("data", (d) => errs.push(String(d).slice(0, 400)));
	return { child, errs, db };
}

async function waitHealthy(url, ms = 15000) {
	const t0 = Date.now();
	while (Date.now() - t0 < ms) {
		try {
			const r = await fetch(url);
			if (r.ok) return true;
		} catch {}
		await sleep(250);
	}
	return false;
}

// ---- 4. CDP plumbing (same wire as tools/cdp-audit.cjs) --------------------
function cdpSession(ws) {
	let seq = 0;
	const pending = new Map();
	const events = [];
	ws.addEventListener("message", (ev) => {
		const msg = JSON.parse(ev.data);
		if (msg.id && pending.has(msg.id)) {
			const { resolve: res, reject } = pending.get(msg.id);
			pending.delete(msg.id);
			msg.error ? reject(new Error(msg.error.message)) : res(msg.result);
			return;
		}
		if (msg.method) events.push(msg);
	});
	const send = (method, params = {}) =>
		new Promise((res, reject) => {
			const id = ++seq;
			pending.set(id, { resolve: res, reject });
			ws.send(JSON.stringify({ id, method, params }));
		});
	return { send, events };
}

async function attach(wsUrl) {
	const ws = new WebSocket(wsUrl);
	await new Promise((r, j) => {
		ws.addEventListener("open", r, { once: true });
		ws.addEventListener("error", () =>
			j(new Error(`cdp ws connect failed: ${wsUrl.slice(0, 60)}`)),
			{ once: true },
		);
	});
	return { ws, ...cdpSession(ws) };
}

const listTargets = async () =>
	(await (await fetch(`${CDP}/json/list`)).json()) || [];

// Evaluate an expression in a target and return its value. MV3 service-worker
// targets are EPHEMERAL (the worker stops and restarts constantly), so a
// webSocketDebuggerUrl captured from /json/list goes stale within seconds -
// every eval re-resolves the target by URL and retries on WS failure
// (learned on run 6, where the stale-WS ErrorEvent crashed the rig).
async function evalIn(target, expression) {
	let lastErr = null;
	for (let attempt = 0; attempt < 3; attempt++) {
		const fresh =
			(await listTargets())
				.filter((t) => t.url === target.url && t.type === (target.type || "page"))
				.at(-1) || target; // LAST match: stale duplicates linger in /json/list
		let ws = null;
		try {
			const session = await attach(fresh.webSocketDebuggerUrl);
			ws = session.ws;
			const r = await session.send("Runtime.evaluate", {
				expression,
				returnByValue: true,
				awaitPromise: true,
			});
			if (r.exceptionDetails)
				throw new Error(
					`evaluate threw: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`,
				);
			return r.result?.value;
		} catch (e) {
			lastErr = e;
			await sleep(300);
		} finally {
			try {
				ws?.close();
			} catch {}
		}
	}
	throw lastErr;
}

// ---- 5. Edge (throwaway profile + rig extension) ---------------------------
// Kill ONLY the AA-CDP-Profile instance (the rig's own instrument) - the
// user's default-profile Edge is matched out by the command-line filter.
async function relaunchEdgeWithExtension() {
	if (platform() === "win32") {
		const ps = await new Promise((res) => {
			const p = spawn(
				"powershell",
				[
					"-NoProfile",
					"-Command",
					// Kill any Edge using the rig's THROWAWAY profile - that profile
					// belongs to the rig alone (never the user's session), so a
					// profile-only match is safe AND catches stale rig instances on
					// old ports (a leftover blocks the relaunch via single-instance
					// handoff - learned the hard way on run 3).
					"Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*AA-CDP-Profile*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }",
				],
				{ stdio: ["ignore", "pipe", "ignore"] },
			);
			let out = "";
			p.stdout.on("data", (d) => (out += d));
			p.on("close", () => res(out.trim()));
		});
		log("restarted CDP instance pids:", ps || "(none running)");
		await sleep(1500);
	}
	const args = [
		`--remote-debugging-port=9333`,
		`--user-data-dir=${EDGE_PROFILE}`,
		// Chromium 137+ refuses --load-extension unless this feature is off;
		// without it the extension silently does not load (learned live).
		`--disable-features=DisableLoadExtensionCommandLineSwitch`,
		`--load-extension=${EXT_BUILD}`,
		"--no-first-run",
		"--no-default-browser-check",
	];
	const detached = spawn(EDGE, args, {
		detached: true,
		stdio: "ignore",
		windowsHide: false,
	});
	detached.unref();
	log("Edge relaunched with the rig extension");
}

// ---- 6. the probe wire (independent signing impl, like the probes) ---------
const canonical = (e) => [e.sender, e.to, e.channelId, e.ts, e.nonce, e.body].join("|");
function keypair() {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
		privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
	};
}
const signEnv = (priv, e) =>
	sign(null, Buffer.from(canonical(e)), priv).toString("base64");

// ---- main ------------------------------------------------------------------
let backendChild = null;
let fakeServer = null;
function cleanup() {
	try {
		backendChild?.kill();
	} catch {}
	try {
		fakeServer?.close();
	} catch {}
}

async function main() {
	buildExtension();
	fakeServer = await startFakeMuse();
	log("fake muse at", FAKE_ORIGIN + SESSION_PATH);

	// Preflight: nothing else may own :4173 (the extension's fixed API) -
	// a stray dev instance would silently receive the rig's traffic.
	try {
		const existing = await fetch("http://127.0.0.1:4173/api/health");
		if (existing.ok) {
			fail(
				"preflight",
				"something already serves :4173 - stop it or the rig would pollute it",
			);
			cleanup();
			return;
		}
	} catch {}

	const { child: backend, errs } = startBackend();
	backendChild = backend;
	if (!(await waitHealthy("http://127.0.0.1:4173/api/health"))) {
		fail("backend boot", errs.join(" | ") || "no /api/health within 15s");
		cleanup();
		return;
	}
	log("backend healthy on :4173 (fresh store)");

	await relaunchEdgeWithExtension();
	if (!(await waitHealthy(`${CDP}/json/version`, 20000))) {
		fail("edge cdp", ":9333 never came up (rig instance)");
		cleanup();
		return;
	}

	// Open the fake surface FIRST. This is the wake: an MV3 service-worker
	// target only exists WHILE the worker runs, and a freshly loaded extension
	// has no reason to boot one (the install-time start stops immediately) -
	// polling for the target before any event is why earlier runs found none.
	// The content script's hello message boots the worker (learned on run 5).
	await fetch(`${CDP}/json/new?${encodeURIComponent(FAKE_ORIGIN + SESSION_PATH)}`, {
		method: "PUT",
	});
	await sleep(2500); // content script at document_idle + initial harvest

	// Find the extension service worker target. Match our OWN file precisely -
	// a `type === service_worker` fallback grabbed a stranger's background.js
	// on the first run (the TypeError on __a2a.status was the tell).
	let sw = null;
	for (let i = 0; i < 40 && !sw; i++) {
		sw = (await listTargets()).find((t) => t.url?.endsWith("/worker.js"));
		await sleep(500);
	}
	if (!sw) {
		const all = (await listTargets()).map((t) => `${t.type} ${t.url}`).join(" | ");
		fail("extension load", `no /worker.js target. targets: ${all}`);
		cleanup();
		return;
	}
	log("service worker target:", sw.url);

	// Clean slate: the throwaway profile keeps chrome.storage across runs
	// (old pairing + queued outbox items vs a fresh backend = 403 noise).
	await evalIn(sw, `chrome.storage.local.clear()`);

	const before = await evalIn(sw, `globalThis.__a2a.status()`);
	log("pre-pair status:", JSON.stringify(before));

	// Tenant + pairing. /api/tenants is the minimal create; if the validator
	// wants more, the error body says exactly what (never guess silently).
	const tenantId = "qa-rig";
	let tr = await fetch("http://127.0.0.1:4173/api/tenants", {
		method: "POST",
		headers: { "content-type": "application/json" },
		// validateTenant demands brand.displayName + provider.kind (its 400
		// body listed both - comply with the reason, never guess).
		body: JSON.stringify({
			id: tenantId,
			name: "QA Rig",
			brand: { displayName: "QA Rig" },
			roles: {},
			provider: { kind: "mock" },
		}),
	});
	if (tr.status === 409) {
		// a previous rig run left the tenant - fine, continue
	} else if (!tr.ok) {
		fail("tenant create", `${tr.status} ${JSON.stringify(await tr.json())}`);
		cleanup();
		return;
	}

	const pr = await fetch("http://127.0.0.1:4173/api/connector/pair", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ tenantId, label: "QA-RIG" }),
	});
	if (!pr.ok) {
		fail("pair mint", `${pr.status} ${JSON.stringify(await pr.json())}`);
		cleanup();
		return;
	}
	const { code } = await pr.json();
	const claim = await evalIn(
		sw,
		`globalThis.__a2a.pair(${JSON.stringify(code)})`,
	);
	log("claim result:", JSON.stringify(claim));
	const status = await evalIn(sw, `globalThis.__a2a.status()`);
	if (!status?.paired) {
		fail("pair claim", JSON.stringify({ claim, status }));
		cleanup();
		return;
	}
	log("PAIRED as", status.agentId, "tenant", status.tenantId);

	// Diagnostics channel that survives the MV3 worker's suspension: open the
	// extension POPUP as a tab - it runs with full extension privileges (can
	// read chrome.storage) and never dies like the service worker, so
	// lastNotice (the adapter's loud-failure voice) is always readable.
	const popup = (await (await fetch(
		`${CDP}/json/new?${encodeURIComponent(`chrome-extension://${new URL(sw.url).host}/popup.html`)}`,
		{ method: "PUT" },
	)).json());
	const readNotice = async () =>
		evalIn(
			popup,
			`chrome.storage.local.get(null).then(s => JSON.stringify({ lastNotice: s.lastNotice || null, outbox: (s.outbox || []).length }))`,
		).catch((e) => `unreadable: ${String(e).slice(0, 60)}`);

	// The coordinator leg: register a coordinator-role agent (the §12.2 role
	// gate REJECTS surface.prompt from any other role - so this must be
	// role: "coordinator") and sign the prompt with its key. The id must be
	// the literal "coordinator" - the adapter's default harvest target - so
	// leg-1 surface.observations have somewhere to land.
	const coord = keypair();
	const coordinatorId = "coordinator";
	const reg = await fetch(
		`http://127.0.0.1:4173/api/agents/register?tenant=${tenantId}`,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				id: coordinatorId,
				tenantId,
				platform: "probe",
				role: "coordinator",
				publicKeyPem: coord.publicKeyPem,
			}),
		},
	);
	if (!reg.ok) {
		fail("coordinator register", `${reg.status} ${JSON.stringify(await reg.json())}`);
		cleanup();
		return;
	}

	// Reload the surface so the content script re-runs its harvest NOW that
	// the extension is paired and "coordinator" exists - this is leg-1's real
	// path (page turn -> signed surface.observation -> coordinator inbox),
	// proven in the same run as leg-2.
	const page = (await listTargets()).find((t) =>
		t.url?.startsWith(FAKE_ORIGIN + SESSION_PATH),
	);
	if (!page) {
		fail("surface tab", "fake-muse tab not found after open");
		cleanup();
		return;
	}
	await evalIn(page, `location.reload()`).catch(() => {});
	await sleep(2500); // content script re-runs at document_idle + harvest

	const marker = `[QA-AUDIT-TEST] leg-2 DOM proof ${Date.now()}`;
	const body = JSON.stringify({
		kind: "surface.prompt",
		text: marker,
		// §12.3 #1 + #5 travel WITH the reply and must pass positively:
		payload: { targetSession: SESSION_PATH, targetAccount: ACCOUNT_KEY },
	});
	const env = {
		sender: coordinatorId,
		to: status.agentId,
		channelId: "",
		ts: Date.now(),
		nonce: `qa-rig-${Date.now()}`,
		body,
	};
	const sr = await fetch(`http://127.0.0.1:4173/api/messages?tenant=${tenantId}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ ...env, signature: signEnv(coord.privateKeyPem, env) }),
	});
	const srBody = await sr.json().catch(() => ({}));
	if (sr.status !== 201) {
		fail("surface.prompt send", `${sr.status} ${JSON.stringify(srBody)}`);
		cleanup();
		return;
	}
	log("surface.prompt delivered to bus (id", srBody.id + ")");

	// Fire the poll NOW instead of waiting for the 30s alarm floor. If the
	// worker went idle between checks this eval can fail - that is survivable:
	// the 30s alarm will tick on its own and the poll window covers it.
	await evalIn(sw, `chrome.alarms.create("a2a-poll", { when: Date.now() })`).catch(
		(e) => log("alarm nudge failed (30s timer will cover it):", String(e).slice(0, 80)),
	);

	// Watch the surface DOM for the landing (spec §1.2 rule 2: it must
	// APPEAR in the thread - the adapter verifies before reporting done).
	let landed = null;
	let lastSeenNotice = "";
	for (let i = 0; i < 120 && !landed; i++) {
		const cards = await evalIn(
			page,
			`JSON.stringify([...document.querySelectorAll(".message-card")].map(n => n.textContent))`,
		).catch(() => "[]");
		const list = JSON.parse(cards || "[]");
		landed = list.find((t) => t.includes(marker)) || null;
		if (!landed) {
			// Surface the worker's loud-failure voice as it changes - if the
			// injection path refuses, the reason appears HERE (never swallowed).
			if (i % 10 === 9) {
				const notice = await readNotice();
				if (notice !== lastSeenNotice) {
					log("notice:", notice);
					lastSeenNotice = notice;
				}
			}
			await sleep(500);
		}
	}

	const after = await readNotice();
	log("post-run status:", after);

	// Leg-1 assertion: the harvest's signed surface.observation must have
	// landed in the coordinator's inbox through the real content-script path.
	let observation = null;
	for (let i = 0; i < 20 && !observation; i++) {
		const inboxRes = await fetch(
			`http://127.0.0.1:4173/api/messages/inbox?agent=${coordinatorId}`,
		).catch(() => null);
		const inboxBody = await inboxRes?.json().catch(() => null);
		const list = Array.isArray(inboxBody) ? inboxBody : inboxBody?.messages || [];
		observation =
			list.find((m) => {
				try {
					return JSON.parse(m.body).kind === "surface.observation";
				} catch {
					return false;
				}
			}) || null;
		if (!observation) await sleep(500);
	}

	if (landed && observation) {
		console.log("\nQA-RIG: PASS (leg-1 PASS, leg-2 PASS) - both directions observed.");
		console.log("  leg-2 landed card:", landed.slice(0, 120));
		console.log("  leg-1 observation:", JSON.stringify(observation).slice(0, 160));
	} else if (landed) {
		fail(
			"leg-1",
			`injection landed but no surface.observation reached ${coordinatorId} (leg-2 card: ${landed.slice(0, 80)})`,
		);
	} else {
		fail(
			"leg-2 injection",
			`message never appeared in the thread (lastNotice: ${JSON.stringify(after?.lastNotice)})`,
		);
	}

	cleanup();
}

main().catch((e) => {
	console.error("[rig] crashed:", e);
	cleanup();
	process.exit(1);
});
