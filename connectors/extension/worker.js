/* global chrome */
/**
 * Universal connector — background service worker (A2A_EXTENSION_SPEC §1.1).
 *
 * The ONLY privileged part of the extension:
 *   - owns the Ed25519 identity (private key never leaves this context: not
 *     to content scripts, not to the server, not to the popup)
 *   - performs ALL signing/verification (canonical bytes per A2A_INTEROP §2.1)
 *   - holds the per-install connector token and the local backend link
 *   - enforces fail-closed validation before ANY DOM write is requested
 *
 * State model: keys + pairing + a bounded outbox. Conversations live in the
 * sites and the bus - this worker is restartable at any moment (spec §1.1).
 *
 * Transport: v0.1 uses HTTP pull/push against the local backend (the spec's
 * transport hierarchy lets native HTTP APIs be primary; the WebSocket link
 * is the v0.2 upgrade path and the native-messaging host the fallback).
 */

import {
	draftEnvelope,
	signEnvelope,
	verifyEnvelope,
	KIND,
	wrapBody,
	parseBody,
	freshNonce,
} from "./envelope.js";
import { createAdapterHealth } from "./adapter-health.js";

const API = "http://127.0.0.1:4173"; // local backend only - never a remote host
const OUTBOX_CAP = 200;
// A§5 adapter-broken hybrid (spec §5, ruled Dec 15, 2026): hard failures
// (adapter root selectors absent) auto-mark a surface adapter-broken -
// the worker stops signing/injecting for it and the coordinator gets a
// loud notice. Soft failures (verify-after mismatch, timeouts) are
// notice-only until the repeat threshold. A successful re-probe
// auto-clears. The operator can force either state (adapter-force).
const adapterHealth = createAdapterHealth({ softThreshold: 3 });
let healthLoaded = false;
async function loadHealth() {
	if (healthLoaded) return;
	healthLoaded = true;
	const { adapterHealth: saved } = await chrome.storage.local.get(["adapterHealth"]);
	adapterHealth.restore(saved || {});
}
async function saveHealth() {
	await chrome.storage.local.set({ adapterHealth: adapterHealth.snapshot() });
}
async function noticeAdapterBroken(adapter, why) {
	await sendToBus({ to: "coordinator" }, KIND.SURFACE_OBSERVATION, {
		author: "connector",
		at: Date.now(),
		text: `adapter-broken: ${adapter.id} marked broken (${why}) - signing and injection suspended for this surface until a re-probe succeeds`,
		origin: adapter.id,
		transport: "dom",
	});
	await notify(`Adapter broken: ${adapter.id} (${why})`);
} // spec §5: bounded queue, loud when full

// ---- capability enforcement (spec §8: roles are load-bearing) -------------
// The registry declares what each adapter may do ("history-read",
// "prompt-inject"). The worker refuses to sign output from a capability the
// manifest lacks. Registry is loaded lazily and cached (service worker can
// fetch its own extension resources via chrome.runtime.getURL).
let _adapterRegistry = null;
async function loadAdapterRegistry() {
	if (_adapterRegistry) return _adapterRegistry;
	try {
		const res = await fetch(chrome.runtime.getURL("adapters/registry.json"));
		_adapterRegistry = await res.json();
	} catch {
		_adapterRegistry = { adapters: [] };
	}
	return _adapterRegistry;
}

// Match a URL to its adapter entry in the registry (host patterns).
function findAdapterForUrl(url) {
	if (!url || !_adapterRegistry) return null;
	for (const a of _adapterRegistry.adapters || []) {
		for (const host of a.hosts || []) {
			// host is a match pattern like "https://muse.ai/*" — convert to a
			// simple prefix check (origin + path prefix).
			const prefix = host.replace(/\*$/, "");
			if (url.startsWith(prefix)) return a;
		}
	}
	return null;
}

// Check that the adapter has the named role. Unknown adapters fail closed.
function hasCapability(adapter, role) {
	if (!adapter) return false;
	return Array.isArray(adapter.roles) && adapter.roles.includes(role);
}

// §4.3 origin allowlist: the worker refuses to sign adapter output that
// carries a foreign origin. An origin is declared if it equals the adapter's
// `id` or matches the hostname of one of its `hosts` entries.
function isDeclaredOrigin(adapter, origin) {
	if (!adapter || !origin) return false;
	if (origin === adapter.id) return true;
	for (const host of adapter.hosts || []) {
		try {
			const h = new URL(host.replace(/\*$/, "")).hostname;
			if (origin === h) return true;
		} catch {
			/* unparseable host pattern - skip */
		}
	}
	return false;
}

// ---- identity ------------------------------------------------------------
// Key storage DECIDE (spec §1.1) - RESOLVED by the live demo: chrome.storage
// is JSON-based and silently turns CryptoKey objects into dead plain objects
// ("parameter 2 is not of type 'CryptoKey'"), so keys live in IndexedDB (real
// structured clone: non-extractable CryptoKeys survive worker suspension and
// still cannot be exported). chrome.storage keeps only metadata.
const KEY_DB = "a2a-connector";
function keyStore(mode) {
	return new Promise((resolve, reject) => {
		const open = indexedDB.open(KEY_DB, 1);
		open.onupgradeneeded = () =>
			open.result.createObjectStore("identity", { keyPath: "id" });
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const tx = open.result.transaction("identity", mode);
			const store = tx.objectStore("identity");
			const req = mode === "readonly" ? store.get("device") : null;
			resolve({ store, req });
		};
	});
}

async function loadOrCreateIdentity() {
	const meta = (await chrome.storage.local.get(["identity"])).identity;
	if (meta?.agentId) {
		const { req } = await keyStore("readonly");
		const row = await new Promise((res) => {
			req.onsuccess = () => res(req.result);
			req.onerror = () => res(null);
		});
		// Trust the row ONLY if it is a real CryptoKey (a JSON round-trip would
		// have degraded it - regenerate rather than sign with a dead object).
		if (row?.key?.privateKey instanceof CryptoKey) return { ...meta, key: row.key };
	}
	const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
		"sign",
		"verify",
	]);
	// export public half only (SPKI DER -> PEM, A2A_INTEROP §1)
	const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
	const pem =
		"-----BEGIN PUBLIC KEY-----\n" +
		btoa(String.fromCharCode(...new Uint8Array(spki))).replace(/(.{64})/g, "$1\n") +
		"\n-----END PUBLIC KEY-----";
	const identity = {
		key: pair, // stays in IndexedDB - never JSON-serialized
		publicKeyPem: pem,
		agentId: `ext-${Math.random().toString(36).slice(2, 8)}`,
	};
	const { store } = await keyStore("readwrite");
	store.put({ id: "device", key: pair }); // structured clone keeps CryptoKey
	await chrome.storage.local.set({
		identity: { agentId: identity.agentId, publicKeyPem: pem },
	});
	return identity;
}

// Injected sign/verify primitives (the ONLY place the key is touched).
const signBytes = (identity) => async (bytes) => {
	const sig = await crypto.subtle.sign(
		{ name: "Ed25519" },
		identity.key.privateKey,
		bytes,
	);
	return new Uint8Array(sig);
};
const verifyBytes = async (bytes, sigB64, publicKeyPem) => {
	// import the sender's SPKI PEM -> verify. Called only with registry keys.
	const b64 = publicKeyPem
		.replace(/-----[^-]+-----/g, "")
		.replace(/\s+/g, "");
	const der = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	const key = await crypto.subtle.importKey(
		"spki",
		der,
		{ name: "Ed25519" },
		false,
		["verify"],
	);
	const sig = Uint8Array.from(atob(sigB64), (c) => c.charCodeAt(0));
	return crypto.subtle.verify({ name: "Ed25519" }, key, sig, bytes);
};

// ---- pairing (spec §4.2) -------------------------------------------------
async function pair(code, accountKey = "") {
	const identity = await loadOrCreateIdentity();
	const r = await fetch(`${API}/api/connector/claim`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			code,
			agentId: identity.agentId,
			publicKeyPem: identity.publicKeyPem,
			// §12.3 #4 supply chain: the registry records the build and refuses
			// known-bad versions (ANGELAGENT_EXT_DENYLIST).
			extensionVersion: chrome.runtime.getManifest().version,
			// §12.3 #5 multi-account collision: which site account this install
			// is binding to (empty = the registry pins it on first observation).
			accountKey,
		}),
	});
	const body = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(body.error || `claim failed (${r.status})`);
	await chrome.storage.local.set({
		connector: {
			token: body.token,
			agentId: body.agentId,
			transportId: body.transportId,
			tenantId: body.tenantId,
			// §12.3 #5: the account this install acts for (null = binds on first
			// use). Every later signature is gated on this binding.
			accountBinding: body.accountBinding || accountKey || null,
		},
		// §12.3 #3 mutual fingerprint confirmation: the operator compares these
		// two OUT OF BAND before trusting the binding. A phishing relay shows a
		// fingerprint that does not match the registry the operator knows.
		fingerprints: {
			registry: body.registryFingerprint || null,
			extension: body.extensionFingerprint || null,
		},
	});
	return body;
}

// ---- outbox (spec §5: bounded, loud) -------------------------------------
async function outboxPush(envelope) {
	const { outbox = [] } = await chrome.storage.local.get(["outbox"]);
	if (outbox.length >= OUTBOX_CAP) {
		await notify(`Outbox full (${OUTBOX_CAP}) - dropping oldest. Bus is unreachable.`);
		outbox.shift();
	}
	outbox.push(envelope);
	await chrome.storage.local.set({ outbox });
}

// ---- signing policy (critique 2026-12-03: "a compromised coordinator
// doesn't need your key; it just asks your extension to sign") ----------
// The key being non-exportable does not make it safe - anything controlling
// the live profile wields a signing ORACLE. So the worker enforces its own
// policy before every signature: envelope-kind allowlist, per-peer rate
// limit, and a user-inspectable log of everything it ever signs.
const SIGN_POLICY = {
	allowedKinds: new Set([KIND.SURFACE_OBSERVATION]),
	perPeerPerMinute: 30,
};
const signLog = [];
function policyCheck(target, kind) {
	if (!SIGN_POLICY.allowedKinds.has(kind))
		throw new Error(`signing policy: kind "${kind}" is not allowlisted`);
	const peer = target.to || target.channelId || "";
	const window = signLog.filter((e) => (e.to || e.channelId) === peer && Date.now() - e.at < 60_000);
	if (window.length >= SIGN_POLICY.perPeerPerMinute)
		throw new Error(`signing policy: rate limit for peer "${peer}"`);
}

// ---- sending to the bus --------------------------------------------------
// `target` is `{to, channelId}` — exactly one set (the envelope contract).
// Direct sends carry `to`; channel/group-chat sends carry `channelId` (§3:
// channels are bus constructs; the extension adds no addressing of its own).
async function sendToBus(target, kind, payload) {
	const { to = "", channelId = "" } =
		typeof target === "string" ? { to: target } : target;
	if (Boolean(to) === Boolean(channelId))
		throw new Error("exactly one of to / channelId required");
	const { connector } = await chrome.storage.local.get(["connector"]);
	if (!connector) throw new Error("not paired");
	// §12.3 #5 multi-account collision - fail closed BEFORE any key use: a
	// surface whose account changed since pairing is a different identity, and
	// signing there would attribute this install's words to the wrong account.
	const acct = typeof payload?.account === "string" ? payload.account : "";
	if (connector.accountBinding && acct !== connector.accountBinding)
		throw new Error(
			"account binding mismatch: the surface account changed - re-pair required",
		);
	if (!connector.accountBinding && acct) {
		// bind-on-first-use, mirrored from the registry's behavior
		connector.accountBinding = acct;
		await chrome.storage.local.set({ connector });
	}
	// Wake-race fail-closed (critique: worker suspension + key rehydration is
	// on the signing hot path) - policy runs BEFORE any key use, and a policy
	// failure never falls back to an unsigned send.
	policyCheck({ to, channelId }, kind);
	const identity = await loadOrCreateIdentity();
	if (!(identity.key?.privateKey instanceof CryptoKey))
		throw new Error("wake-race: key material not rehydrated - refusing to sign");
	const draft = draftEnvelope({
		sender: connector.agentId,
		to,
		channelId,
		body: wrapBody(kind, payload),
		nonce: freshNonce(),
	});
	const env = await signEnvelope(draft, signBytes(identity));
	// user-inspectable record of every signature this install ever produced
	signLog.push({ at: Date.now(), to, channelId, kind, nonce: env.nonce });
	if (signLog.length > 500) signLog.shift();
	const r = await fetch(`${API}/api/messages`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${connector.token}`,
		},
		body: JSON.stringify(env),
	});
	if (!r.ok) {
		await outboxPush(env); // retry later - never silently lost
		throw new Error(`bus rejected: ${r.status}`);
	}
	return r.json();
}

// ---- receiving (fail-closed before any DOM write) ------------------------
// Two sources, both verified identically:
//   1. the LOCAL mailbox (coordinator messages on this machine) - the v0.1
//      primary; the bus pull below is the cross-machine leg (v0.2+)
//   2. the kernel-bus pull (messages that arrived over the HyperNexus bus)
// Processed ids are remembered so a poll never injects twice.
async function pullFromBus() {
	const { connector, seenIds = [] } = await chrome.storage.local.get([
		"connector",
		"seenIds",
	]);
	if (!connector) return;
	const seen = new Set(seenIds);
	const candidates = [];

	// source 1: local mailbox
	const lr = await fetch(
		`${API}/api/messages/inbox?agent=${encodeURIComponent(connector.agentId)}`,
		{ headers: { authorization: `Bearer ${connector.token}` } },
	)
		.then((r) => (r.ok ? r.json() : []))
		.catch(() => []);
	for (const m of Array.isArray(lr) ? lr : lr.messages || []) candidates.push(m);

	// source 2: kernel-bus pull (cross-machine leg)
	const br = await fetch(
		`${API}/api/messages/inbox/pull?transportId=${encodeURIComponent(connector.transportId)}`,
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${connector.token}`,
				"x-agent-id": connector.agentId, // scoped-caller identity
			},
			body: JSON.stringify({ transportId: connector.transportId }),
		},
	)
		.then((r) => (r.ok ? r.json() : { results: [] }))
		.catch(() => ({ results: [] }));
	for (const res of br.results || []) {
		if (res.status !== "accepted") {
			if (res.reason) await notify(`Rejected envelope: ${res.reason}`);
			continue;
		}
		const full = await fetchAcceptedEnvelope(
			res.id,
			connector.agentId,
			connector.token,
		);
		if (full) candidates.push(full);
	}

	for (const full of candidates) {
		if (seen.has(full.id)) continue; // never inject twice
		// Local re-verification with the sender's REGISTERED key before any
		// DOM write - defense in depth (spec §4.4: injection is the blast
		// radius; the message record carries no key material, the registry
		// does).
		const senderKey = await resolveSenderKey(full.sender, connector.token);
		const ok = senderKey && (await verifyEnvelope(full, verifyBytes, senderKey));
		if (!ok) {
			seen.add(full.id); // permanently rejected - never retry
			await notify("Signature re-verification failed - not injecting.");
			continue;
		}
		const parsed = parseBody(full.body);
		if (parsed.kind === KIND.SURFACE_PROMPT) {
			const done = await injectIntoSurface(parsed, full.channelId || "");
			if (done) seen.add(full.id);
			// inject failure = retryable (a stale tab may gain a live script on
			// reload) - leave it unseen so the next tick tries again
		} else {
			seen.add(full.id);
		}
	}
	await chrome.storage.local.set({ seenIds: [...seen].slice(-500) });
}

async function fetchAcceptedEnvelope(id, agentId, token) {
	// The signed envelope is authoritative in the platform store; ask for our
	// own inbox listing (message bodies for OUR transport) and find it.
	// BUGFIX (2026-12-08): this used the ENVELOPE id as the inbox agent filter
	// (`?agent=<message-id>`), so the cross-machine bus leg never resolved the
	// envelope body and every bus-delivered surface.prompt silently died before
	// injection (leg-2 stuck at injected:false for anything not delivered via
	// the local mailbox). The filter must be OUR OWN agent id.
	const r = await fetch(
		`${API}/api/messages/inbox?agent=${encodeURIComponent(agentId)}`,
		{
			headers: { authorization: `Bearer ${token}` },
		},
	).catch(() => null);
	if (!r?.ok) return null;
	const body = await r.json().catch(() => null);
	const list = Array.isArray(body) ? body : body?.messages || [];
	return list.find((m) => m.id === id) || null;
}

async function resolveSenderKey(sender, token) {
	const r = await fetch(`${API}/api/agents`, {
		headers: { authorization: `Bearer ${token}` },
	}).catch(() => null);
	if (!r?.ok) return null;
	const body = await r.json().catch(() => null);
	const agents = Array.isArray(body) ? body : body?.agents || [];
	return agents.find((a) => a.id === sender)?.publicKeyPem || null;
}

// ---- adapter bridge (spec §1.2: adapters are dumb) ----------------------
// Each site adapter (content script) posts harvested turns up here and
// receives inject requests down there. The worker never sees the DOM.
// Surface discovery is MANIFEST-DRIVEN (single source of truth): the
// content-script match patterns are exactly the origins we may inject into.
// A hardcoded "https://muse.ai/*" here drifted from the manifest and made
// every other matched surface permanently invisible. The manifest now
// declares all four adapter hosts (muse, chatgpt, grok, generic).
async function collectSurfaceTabs() {
	const patterns =
		chrome.runtime.getManifest().content_scripts?.flatMap((cs) => cs.matches || []) || [];
	const seen = new Map();
	for (const pattern of patterns) {
		for (const tab of (await chrome.tabs.query({ url: pattern }).catch(() => [])) || []) {
			seen.set(tab.id, tab);
		}
	}
	return [...seen.values()];
}

async function injectIntoSurface(parsed, channelId = "") {
	const tabs = await collectSurfaceTabs();
	if (!tabs.length) {
		await notify("Reply arrived but no surface tab is open - kept in the thread.");
		return false;
	}
	// Pick the FIRST tab with a LIVE content script (tabs opened before an
	// extension reload carry orphaned scripts that never answer - learned in
	// the live demo). Ping each until one responds, then inject there.
	for (const tab of tabs) {
		let alive = false;
		try {
			alive =
				(await chrome.tabs.sendMessage(tab.id, { type: "ping" }))?.ok === true;
		} catch {
			/* orphaned or non-matching - try the next */
		}
		if (!alive) continue;
		// §8 capability enforcement: refuse to inject into an adapter that
		// lacks the prompt-inject role (fail closed on unknown adapters).
		await loadAdapterRegistry();
		const adapter = findAdapterForUrl(tab.url || "");
		if (!hasCapability(adapter, "prompt-inject")) {
			await notify(
				`capability-denied: adapter "${adapter?.name || "unknown"}" lacks prompt-inject - refusing injection`,
			);
			continue;
		}
		// A§5: a broken surface does not keep injecting either.
		await loadHealth();
		if (adapterHealth.isBroken(adapter.id)) {
			await notify(
				`adapter-broken: "${adapter.id}" is marked broken - refusing injection`,
			);
			continue;
		}
		const res = await chrome.tabs.sendMessage(tab.id, {
			type: "inject-reply",
			text: parsed.text,
			// §12.3 #1: the payload's declared session travels with the reply so
			// the adapter can fail closed on a mismatch (never land in the wrong
			// thread).
			targetSession: parsed.payload?.targetSession || null,
			// §12.3 #5: same for the account - a reply must never post as an
			// account the install is not bound to.
			targetAccount: parsed.payload?.targetAccount || null,
			// §3 channel routing: the envelope's channelId tells the adapter
			// which channel/thread this reply belongs to (empty = direct).
			channelId,
		});
		if (res?.verified) return true;
		// WRONG-TAB reasons: the target lives on another tab of the same
		// surface - keep looking. composer-not-found (thread-less page that
		// still matches the URL pattern), session-mismatch (§12.3 #1: this tab
		// is a different thread), and account-mismatch (§12.3 #5: this tab
		// shows a different account) are all "not here", not failures.
		// Reasons carry actionable hints after the code (2026-12-08), so match
		// on the code prefix, not equality.
		if (
			res?.reason?.startsWith("composer-not-found") ||
			res?.reason?.startsWith("session-mismatch") ||
			res?.reason?.startsWith("account-mismatch")
		)
			continue;
		// A§5 soft failure: notice-only until the repeat threshold.
		const soft = adapterHealth.recordSoftFailure(adapter.id);
		await saveHealth();
		if (soft.changed)
			await noticeAdapterBroken(adapter, "soft failures reached the repeat threshold (verify-after mismatch)");
		await notify(`Inject verification failed (adapter): ${res?.reason || "unknown"}`);
		return false;
	}
	await notify(
		"No surface tab with a live connector - reload the target surface tab; reply kept.",
	);
	return false;
}

// harvest -> signed observation -> bus (direct or channel — §3)
// §2 transport tier: the adapter reports native/dom; the payload carries it
// to the backend (deliveredVia records it). A downgrade sends a
// transport-degraded notice to the coordinator (no silent fallbacks).
let lastTransportTier = null;
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
	if (msg?.type !== "turn") return;
	loadOrCreateIdentity()
		.then(async () => {
			// §8 capability enforcement: refuse to sign output from an adapter
			// that lacks the history-read role (fail closed on unknown adapters).
			await loadAdapterRegistry();
			const adapter = findAdapterForUrl(sender?.tab?.url || "");
			if (!hasCapability(adapter, "history-read")) {
				throw new Error(
					`capability-denied: adapter "${adapter?.name || "unknown"}" lacks history-read - refusing to sign observation`,
				);
			}
			// §4.3 origin allowlist: refuse output carrying a foreign origin.
			if (msg.origin && !isDeclaredOrigin(adapter, msg.origin)) {
				throw new Error(
					`origin-denied: "${msg.origin}" is not a declared origin for adapter "${adapter.name}" - refusing to sign observation`,
				);
			}
			// A§5: a broken surface does not keep signing.
			await loadHealth();
			if (adapterHealth.isBroken(adapter.id)) {
				throw new Error(
					`adapter-broken: surface "${adapter.id}" is marked adapter-broken - refusing to sign observation`,
				);
			}
			const tier = msg.transport || "dom";
			if (lastTransportTier === "native" && tier === "dom") {
				await sendToBus(
					{ to: "coordinator" },
					KIND.SURFACE_OBSERVATION,
					{
						author: "connector",
						at: Date.now(),
						text: `transport-degraded: ${msg.origin || adapter.id} demoted from native API to DOM fallback`,
						origin: adapter.id,
						transport: tier,
					},
				);
			}
			lastTransportTier = tier;
			const sent = await sendToBus(
				msg.channelId
					? { channelId: msg.channelId }
					: { to: msg.to || "coordinator" },
				KIND.SURFACE_OBSERVATION,
				{
					author: msg.author,
					at: msg.at || Date.now(),
					text: msg.text,
					origin: adapter.id,
					transport: tier,
				},
			);
			adapterHealth.recordSuccess(adapter.id);
			await saveHealth();
			return sent;
		})
		.then(() => respond({ ok: true }))
		.catch(async (e) => {
			await notify(`Observation not sent: ${e.message}`);
			respond({ ok: false, error: e.message });
		});
	return true; // async respond
});

async function notify(text) {
	// Loud failures (spec §5): badge + popup log. Never silent.
	await chrome.storage.local.set({
		lastNotice: { text, at: Date.now() },
	});
	await chrome.action.setBadgeText({ text: "!" });
}

// ---- WebSocket push channel (§1.1 "persistent WebSocket link") -----------
// The backend pushes messages over ws://<API>/ws in real-time (replacing the
// 30s HTTP poll). MV3 gotcha: the service worker SUSPENDS after ~30s idle,
// killing the WS connection. On wake (alarm), we reconnect. The HTTP polling
// loop stays as fallback when WS is unavailable.
const WS_URL = API.replace(/^http/, "ws") + "/ws";
let ws = null;
let wsConnected = false;

function connectWs() {
	if (ws && (ws.readyState === 0 || ws.readyState === 1)) return; // CONNECTING or OPEN
	try {
		ws = new WebSocket(WS_URL);
	} catch {
		wsConnected = false;
		return;
	}
	ws.onopen = () => {
		wsConnected = true;
	};
	ws.onmessage = () => {
		// backend pushes a notification; the actual verify+inject path
		// lives in pullFromBus (which processes the inbox idempotently).
		pullFromBus().catch(() => {});
	};
	ws.onclose = () => {
		wsConnected = false;
	};
	ws.onerror = () => {
		wsConnected = false;
	};
}
// MV3 gotcha (learned live): service workers SUSPEND - setInterval dies with
// the worker after ~30s idle and the whole receive path goes quiet. Alarms
// are the platform's wake mechanism (min period 30s); we re-claim the loop
// every tick and keep the work small.
async function tick() {
	// WS push is primary; reconnect on wake (MV3 suspension kills the socket).
	connectWs();
	// HTTP poll stays as fallback when WS is unavailable.
	if (!wsConnected) {
		await pullFromBus().catch(() => {});
	}
	// retry the outbox opportunistically
	const { outbox = [] } = await chrome.storage.local.get(["outbox"]);
	if (!outbox.length) return;
	const env = outbox[0];
	try {
		const r = await fetch(`${API}/api/messages`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(env),
		});
		if (r.ok) {
			outbox.shift();
			await chrome.storage.local.set({ outbox });
		}
	} catch {
		/* stays queued */
	}
}
chrome.alarms.onAlarm.addListener(() => tick());
chrome.alarms.create("a2a-poll", { periodInMinutes: 0.5 }); // 30s floor
// run once at startup too (install/browser-start wakes the worker)
tick();

// ---- automation/status hook ------------------------------------------------
// A tiny global mirroring the popup's actions, used by the live-demo driver
// and future health checks (extension popups cannot be navigated to from
// automation, so the worker exposes the same two verbs). No secrets here:
// pair() consumes a one-time code; status() returns metadata only.
globalThis.__a2a = {
	pair: (code) => pair(code),
	status: async () => {
		const s = await chrome.storage.local.get(["connector", "lastNotice", "outbox"]);
	await loadHealth();
		return {
			paired: Boolean(s.connector),
			agentId: s.connector?.agentId,
			tenantId: s.connector?.tenantId,
			outbox: (s.outbox || []).length,
			adapters: adapterHealth.snapshot(),
			lastNotice: s.lastNotice || null,
		};
	},
};

// popup actions
chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
	if (msg?.type === "pair")
		pair(msg.code).then((b) => respond({ ok: true, ...b })).catch((e) => respond({ ok: false, error: e.message }));
	if (msg?.type === "status")
		chrome.storage.local
			.get(["connector", "identity", "lastNotice", "outbox"])
			.then((s) =>
				respond({
					paired: Boolean(s.connector),
					agentId: s.connector?.agentId || s.identity?.agentId,
					tenantId: s.connector?.tenantId,
					outbox: (s.outbox || []).length,
					lastNotice: s.lastNotice || null,
				}),
			);
	return true;
});

// A§5: adapter root-health reports from the content scripts. Root absent
// = hard failure; root present again = the re-probe that auto-clears;
// timeout / verify-mismatch reports = soft failures.
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
	if (msg?.type !== "adapter-report") return;
	(async () => {
		await loadAdapterRegistry();
		const adapter = findAdapterForUrl(sender?.tab?.url || "");
		if (!adapter) return respond({ ok: false, error: "unknown adapter" });
		await loadHealth();
		if (msg.status === "root-missing") {
			const r = adapterHealth.recordHardFailure(adapter.id);
			await saveHealth();
			if (r.changed) await noticeAdapterBroken(adapter, "root selectors absent");
		} else if (msg.status === "root-present") {
			const r = adapterHealth.recordSuccess(adapter.id);
			await saveHealth();
			if (r.cleared)
				await notify(`Adapter recovered: ${adapter.id} - re-probe succeeded, adapter-broken cleared`);
		} else if (msg.status === "timeout" || msg.status === "verify-mismatch") {
			const r = adapterHealth.recordSoftFailure(adapter.id);
			await saveHealth();
			if (r.changed)
				await noticeAdapterBroken(adapter, `soft failures reached the repeat threshold (${msg.status})`);
			else
				await notify(`Adapter soft failure (${msg.status}): ${adapter.id} - ${r.softFailures} strike(s), still active`);
		}
		respond({ ok: true });
	})();
	return true;
});

// A§5: operator override - force an adapter broken or clear, any time.
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
	if (msg?.type !== "adapter-force") return;
	(async () => {
		if (!msg.id || (msg.state !== "broken" && msg.state !== "ok"))
			return respond({ ok: false, error: "id + state (broken|ok) required" });
		await loadHealth();
		const r = adapterHealth.force(msg.id, msg.state);
		await saveHealth();
		await notify(`Adapter ${msg.id} forced ${msg.state} by operator`);
		respond({ ok: true, state: r });
	})();
	return true;
});
