/* global chrome */
/**
 * Generic web-chat surface adapter (A2A_EXTENSION_SPEC §1.2 + §8 manifest).
 *
 * Template adapter for standard web chat UIs (textarea + send button +
 * message list). Clone this file for a new site and tighten the selectors;
 * a site redesign breaks exactly this file and nothing else.
 *
 * Dumb by contract: translates the DOM into plain turn objects and injects
 * verified replies. NEVER signs, routes, persists, or decides.
 *
 * Injection strategy is `focus-type-send` with mandatory verification: after
 * sending, wait for the message to appear; if it does not, report
 * inject.failed rather than pretending (spec §1.2 hard rule 2).
 */

const SELECTORS = {
	// Heuristic selectors ordered most-specific-first. The generic fallbacks
	// are last because a page-level search box otherwise wins querySelector.
	message: "[data-message], .message, .msg, [role='article'], .chat-message",
	author: "[data-author], .author, .username, .msg-author, [class*='author']",
	timestamp: "time, [datetime], .timestamp, .msg-time, [class*='time']",
	composerCandidates: [
		'[data-testid="composer"] textarea',
		'textarea[aria-label*="message" i]',
		'textarea[aria-label*="reply" i]',
		'textarea[aria-label*="chat" i]',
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
	sendLabels: /^(send|↑|➤|→|submit)$/i,
};

// ---- account identity (§12.3 #5) -----------------------------------------
// Best-effort: a surface that exposes no account identity yields "" and
// never binds (nothing distinguishable = nothing to misattribute).
const ACCOUNT_SELECTORS =
	'[data-testid="account"], [data-testid="user-menu"], [aria-label*="account" i], [class*="user-avatar"], [class*="profile"]';
function getAccountKey() {
	const el = document.querySelector(ACCOUNT_SELECTORS);
	return el
		? (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 120)
		: "";
}

// ---- transport hierarchy (§2 + acceptance gate 3) -------------------------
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
detectTransport();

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

// The observer reports NEW turns only (incremental — the worker signs each).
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
				session: location.pathname,
				account: getAccountKey(),
				transport: transportTier,
			},
			() => void chrome.runtime.lastError,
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
// see it), textContent + InputEvent for contenteditable editors. No innerHTML.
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
	// §12.3 #1: fail closed on session mismatch.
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
	// §12.3 #5: fail closed on account mismatch.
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
				"composer-not-found: open a thread with a visible composer (a thread-less page matches the tab URL)",
		};

	const needle = text.slice(0, 40);
	const beforeNodes = [...document.querySelectorAll(SELECTORS.message)];
	const before = beforeNodes.length;
	const hadNeedleBefore = beforeNodes.some((n) =>
		(n.textContent || "").includes(needle),
	);

	composer.focus();
	typeInto(composer, `↪ ${text}`);
	send.click();

	// verification: the message must APPEAR in the thread (spec §1.2 rule 2).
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
		respond({ ok: true });
		return;
	}
	if (msg?.type === "inject-reply") {
		injectReply(msg.text, msg.targetSession, msg.targetAccount, msg.channelId).then(respond);
		return true; // async
	}
});
