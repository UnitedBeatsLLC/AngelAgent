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
	composer: "textarea",
	sendButton: 'button[aria-label="Send"], form button[type="submit"]',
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
				hey came from.
				session: location.pathname,
				// §12.3 #5: and WHICH account they were made under.
				account: getAccountKey(),
			},
			() => void chrome.runtime.lastError, // worker may be asleep; drop quietly
		);
	}
}

const observer = new MutationObserver(() => reportNewTurns());
observer.observe(document.body, { childList: true, subtree: true });
reportNewTurns(); // initial harvest of visible history

// ---- inject (verified) ---------------------------------------------------
async function injectReply(text, targetSession, targetAccount) {
	// §12.3 #1 session-identity binding: a reply aimed at another session must
	// NEVER land in this one (version skew delivers session A's message into
	// session B). Fail closed - the payload's declared session must match this
	// page's stable id exactly when present.
	if (
		targetSession &&
		typeof targetSession === "string" &&
		targetSession !== location.pathname
	)
		return { verified: false, reason: "session-mismatch" };
	// §12.3 #5 multi-account collision: same fail-closed rule for the account
	// - a reply must never post AS an account the install is not bound to.
	if (
		targetAccount &&
		typeof targetAccount === "string" &&
		targetAccount !== getAccountKey()
	)
		return { verified: false, reason: "account-mismatch" };
	const composer =
		document.querySelector(SELECTORS.composer) ||
		document.querySelector("textarea[aria-label='Message']");
	const send =
		document.querySelector(SELECTORS.sendButton) ||
		document.querySelector("form button[type='submit']");
	if (!composer || !send) return { verified: false, reason: "composer-not-found" };

	const before = document.querySelectorAll(SELECTORS.message).length;
	composer.focus();
	// trusted-input path: native setter + input event (React/Vue see it),
	// then a real click on the send control. No innerHTML anywhere.
	const setter = Object.getOwnPropertyDescriptor(
		HTMLTextAreaElement.prototype,
		"value",
	).set;
	setter.call(composer, `↪ ${text}`);
	composer.dispatchEvent(new Event("input", { bubbles: true }));
	send.click();

	// verification: the message must APPEAR in the thread (spec §1.2 rule 2)
	for (let i = 0; i < 20; i++) {
		await new Promise((r) => setTimeout(r, 250));
		const nodes = document.querySelectorAll(SELECTORS.message);
		if (nodes.length > before && nodes[nodes.length - 1].textContent.includes(text.slice(0, 40)))
			return { verified: true };
	}
	return { verified: false, reason: "message-did-not-appear" };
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
		// fail-closed checks
		injectReply(msg.text, msg.targetSession, msg.targetAccount).then(respond);
		return true; // async
	}
});
