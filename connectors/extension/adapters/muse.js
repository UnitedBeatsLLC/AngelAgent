/* global chrome */
/**
 * muse.ai surface adapter (A2A_EXTENSION_SPEC §1.2 + §8 manifest).
 *
 * Dumb by contract: it translates the muse DOM into plain turn objects and
 * injects verified replies. It NEVER signs, routes, persists, or decides -
 * a site redesign breaks exactly this file and nothing else.
 *
 * Injection strategy is `focus-type-send` with mandatory verification: after
 * sending, we wait for the message to appear in the thread; if it does not,
 * we report inject.failed rather than pretending (spec §1.2 hard rule 2).
 */

const SELECTORS = {
	message: ".message-card, [data-message]",
	author: ".msg-name, [data-author]",
	timestamp: ".msg-time, time",
	// Composer/send candidates are ORDERED most-specific-first: the generic
	// `textarea` fallback is LAST because a page-level search box otherwise
	// wins querySelector. contenteditable entries cover rich-text composers
	// (2026-12-08 demo: muse.ai variants where the composer is not a textarea
	// at all - those failed with composer-not-found and stalled leg-2).
	composerCandidates: [
		'[data-testid="composer"] textarea',
		'textarea[aria-label*="message" i]',
		'textarea[aria-label*="reply" i]',
		'[contenteditable="true"][role="textbox"]',
		'div[contenteditable="true"]',
		"textarea",
	],
	sendCandidates: [
		'[data-testid="send"]',
		'button[aria-label*="send" i]',
		'form button[type="submit"]',
		'button[type="submit"]',
	],
	// SPA send buttons often carry no aria-label or form semantics - the last
	// resort is a visible-label scan.
	sendLabels: /^(send|↑|➤|→)$/i,
};

// ---- account identity (§12.3 #5 multi-account collision) ------------------
// The binding's value matters less than its STABILITY: it is a change
// detector. If the logged-in account on this surface ever reads differently
// than at pairing, the worker and registry both refuse (fail closed) - two
// accounts on one site must never cross-bind. Best-effort by design: a
// surface that exposes NO account identity yields "" and simply never binds
// (nothing distinguishable = nothing to misattribute).
const ACCOUNT_SELECTORS =
	'[data-testid="account"], [data-testid="user-menu"], [aria-label*="account" i], [class*="user-avatar"]';
function getAccountKey() {
	const el = document.querySelector(ACCOUNT_SELECTORS);
	return el
		? (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 120)
		: "";
}

// ---- transport hierarchy (§2 + acceptance gate 3) -------------------------
// Tier 1 = native API, tier 3 = DOM scraping. The probe is async but the
// adapter needs the tier synchronously in reportNewTurns; resolve once at
// startup and cache. A failed probe = DOM (honest degradation, never silent).
let transportTier = "dom"; // pessimistic default until the probe resolves
let transportDemoted = true;
async function detectTransport() {
	try {
		const r = await fetch("/api/session", { method: "HEAD" });
		if (r && r.ok) {
			transportTier = "native";
			transportDemoted = false;
		}
	} catch {
		/* native API unavailable — DOM fallback */
	}
	return transportTier;
}
detectTransport(); // kick off at load; observations after resolution carry the tier

// ---- harvest (read-only) -------------------------------------------------
function harvestTurns() {
	const turns = [];
	for (const node of document.querySelectorAll(SELECTORS.message)) {
		const author = node.querySelector(SELECTORS.author)?.textContent?.trim() || "unknown";
		const at =
			node.querySelector(SELECTORS.timestamp)?.getAttribute("datetime") ||
			node.querySelector(SELECTORS.timestamp)?.textContent?.trim() ||
			"";
		const text = node.textContent.trim();
		if (text) turns.push({ author, at, text });
	}
	return turns;
}

// The observer reports NEW turns only (incremental - the worker signs each).
const seen = new Set();
function reportNewTurns() {
	for (const turn of harvestTurns()) {
		const key = `${turn.author}|${turn.at}|${turn.text.slice(0, 80)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		// Skip our own injected turns (their text was already sent outbound).
		if (turn.text.startsWith("↪ ")) continue;
		chrome.runtime.sendMessage(
			{
				type: "turn",
				to: "coordinator",
				author: turn.author,
				at: turn.at,
				text: turn.text,
				// §12.3 #1 session-identity binding: observations carry the
				// stable session id so the receiver can prove WHICH session
				// they came from.
				session: location.pathname,
				// §12.3 #5: and WHICH account they were made under.
				account: getAccountKey(),
				// §2 transport tier: records whether this arrived via native
				// API or DOM scraping (acceptance gate 3 — deliveredVia tracks it).
				transport: transportTier,
			},
			() => void chrome.runtime.lastError, // worker may be asleep; drop quietly
		);
	}
}

const observer = new MutationObserver(() => reportNewTurns());
observer.observe(document.body, { childList: true, subtree: true });
// A§5 adapter-broken hybrid (ruled Dec 15, 2026): report root-selector
// health to the worker. Root absent = hard-failure signal (the worker
// marks this surface adapter-broken and stops signing/injecting); root
// present again = the re-probe that auto-clears the mark.
const ROOT_SEL = SELECTORS.thread_root || SELECTORS.root || SELECTORS.message;
let lastRootPresent = null;
function reportRootHealth() {
	const present = Boolean(ROOT_SEL && document.querySelector(ROOT_SEL));
	if (present === lastRootPresent) return;
	lastRootPresent = present;
	chrome.runtime.sendMessage(
		{ type: "adapter-report", status: present ? "root-present" : "root-missing" },
		() => void chrome.runtime.lastError,
	);
}
reportRootHealth();
const healthTimer = setInterval(reportRootHealth, 30000);
healthTimer?.unref?.(); // never hold a host process (or a test harness) alive

reportNewTurns(); // initial harvest of visible history

// ---- inject (verified) ---------------------------------------------------
// First-match helper over the ordered candidate lists. A visible match beats
// a hidden one (a display:none template textarea must never swallow the
// text), but layout is not always observable - so fall back to any enabled
// match rather than failing closed on a layout quirk.
function findComposer() {
	const cands = SELECTORS.composerCandidates;
	for (const sel of cands) {
		const el = document.querySelector(sel);
		if (el && !el.disabled && el.offsetParent != null) return el;
	}
	for (const sel of cands) {
		const el = document.querySelector(sel);
		if (el && !el.disabled) return el;
	}
	return null;
}
function findSend() {
	for (const sel of SELECTORS.sendCandidates) {
		const el = document.querySelector(sel);
		if (el && !el.disabled) return el;
	}
	for (const el of document.querySelectorAll("button, [role=button]")) {
		if (el && !el.disabled && SELECTORS.sendLabels.test((el.textContent || "").trim()))
			return el;
	}
	return null;
}

// trusted-input path: native setter + input event for textarea (React/Vue
// see it), textContent + InputEvent for contenteditable editors. No innerHTML
// anywhere in this file.
function typeInto(el, text) {
	const proto = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
	if (
		proto?.set &&
		(el instanceof HTMLTextAreaElement || el.tagName === "TEXTAREA")
	) {
		proto.set.call(el, text);
		el.dispatchEvent(new Event("input", { bubbles: true }));
		return;
	}
	el.textContent = text;
	el.dispatchEvent(
		typeof InputEvent === "function"
			? new InputEvent("input", { bubbles: true, data: text })
			: new Event("input", { bubbles: true }),
	);
}

async function injectReply(text, targetSession, targetAccount, channelId = "") {
	// §12.3 #1 session-identity binding: a reply aimed at another session must
	// NEVER land in this one (version skew delivers session A's message into
	// session B). Fail closed - the payload's declared session must match this
	// page's stable id exactly when present.
	if (
		targetSession &&
		typeof targetSession === "string" &&
		targetSession !== location.pathname
	)
		return {
			verified: false,
			reason:
				"session-mismatch: this page is a different session - open the target session tab before injecting",
		};
	// §12.3 #5 multi-account collision: same fail-closed rule for the account
	// - a reply must never post AS an account the install is not bound to.
	if (
		targetAccount &&
		typeof targetAccount === "string" &&
		targetAccount !== getAccountKey()
	)
		return {
			verified: false,
			reason:
				"account-mismatch: sign in to the bound account before injecting (this page shows a different account)",
		};
	const composer = findComposer();
	const send = findSend();
	if (!composer || !send)
		return {
			verified: false,
			reason:
				"composer-not-found: open a muse thread with a visible composer (a thread-less page matches the tab URL)",
		};

	const needle = text.slice(0, 40);
	const beforeNodes = [...document.querySelectorAll(SELECTORS.message)];
	const before = beforeNodes.length;
	// If the needle already sits in the thread (a quoted reply), node-count
	// growth is the only acceptable proof - a bare text hit would be stale.
	const hadNeedleBefore = beforeNodes.some((n) =>
		(n.textContent || "").includes(needle),
	);

	composer.focus();
	typeInto(composer, `↪ ${text}`);
	send.click();

	// verification: the message must APPEAR in the thread (spec §1.2 rule 2).
	// Check EVERY rendered node - a last-node check assumes append order and
	// breaks on newest-first threads and virtualized lists (2026-12-08 demo).
	for (let i = 0; i < 20; i++) {
		await new Promise((r) => setTimeout(r, 250));
		const nodes = [...document.querySelectorAll(SELECTORS.message)];
		const hit = nodes.some((n) => (n.textContent || "").includes(needle));
		if (hit && (nodes.length > before || !hadNeedleBefore)) return { verified: true };
	}
	return {
		verified: false,
		reason:
			"message-did-not-appear: the send did not land in the thread - the reply stays queued for retry",
	};
}

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
	if (msg?.type === "ping") {
		// liveness probe from the worker (it prefers tabs whose content script
		// answers - orphaned scripts from before an extension reload never do)
		respond({ ok: true });
		return;
	}
	if (msg?.type === "inject-reply") {
		// §12.3 #1/#5: the declared target session AND account travel to the
		// fail-closed checks. §3: channelId identifies the channel/thread.
		injectReply(msg.text, msg.targetSession, msg.targetAccount, msg.channelId).then(respond);
		return true; // async
	}
});
