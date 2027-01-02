// AngelAgent web frontend (PWA) — single-page dashboard, consolidated 2026-11-30.
// Four value-ordered areas (Console > Automate > Memory & Agents > Admin) replace
// the earlier seven-fragment view layout; every backend surface is reachable from
// exactly one place here. The phone apps share this same REST API.
//
// Rendering policy (hard rule, enforced by pi-lens): no innerHTML/outerHTML
// anywhere. All DOM is built through the h() helper with textContent semantics,
// which structurally prevents XSS — no escaping functions to get wrong.
// Storage resilience (2026-12-17): if this browser blocks site data
// (per-site cookie/site-data block, strict privacy settings, some
// extensions), native AA_STORE access THROWS — and this file
// reads it at top level (tenant + gateway token), which killed the
// whole app before boot: static page, inert controls, zero API
// calls (found live in the owner's Edge via the server access log:
// full shell loads, no /api/ traffic at all). AA_STORE probes the
// native store ONCE; if it throws, AA_STORE is an in-memory store
// with the same interface, and EVERY storage touch in this file
// goes through AA_STORE — so no call site can throw, whether or
// not window.AA_STORE itself can be shadowed. The in-memory
// store does not persist across reloads: degraded, but WORKING.
const AA_STORE = (() => {
	try {
		localStorage.setItem("__aa_probe", "1");
		localStorage.removeItem("__aa_probe");
		return localStorage;
	} catch {
		const mem = new Map();
		const shim = {
			getItem: (k) => (mem.has(String(k)) ? mem.get(String(k)) : null),
			setItem: (k, v) => void mem.set(String(k), String(v)),
			removeItem: (k) => void mem.delete(String(k)),
			clear: () => mem.clear(),
			key: (i) => [...mem.keys()][i] ?? null,
			get length() { return mem.size; },
		};
		try { Object.defineProperty(window, "localStorage", { value: shim, configurable: true }); } catch { /* adapter alone suffices */ }
		window.__aaStorageShimmed = true;
		return shim;
	}
})();


// Highlight sweep fallback (styles.css drives the sweep via @property;
// where that is unavailable, drive --hue from here at the same 8s
// rate). Off under prefers-reduced-motion. Tenant brand colors are
// unaffected either way: they override --brand itself, not --hue.
try {
	const sweepReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
	const propertyDriven = typeof CSSPropertyRule !== "undefined" || typeof CSS?.registerProperty === "function";
	if (!sweepReduced && !propertyDriven) {
		const sweepT0 = Date.now();
		const sweepTick = () =>
			document.documentElement.style.setProperty("--hue", `${43 + (((Date.now() - sweepT0) / 8000) * 360) % 360}deg`);
		sweepTick();
		setInterval(sweepTick, 50);
	}
} catch { /* static highlight still applies */ }

const API = ""; // same origin
let currentSession = null;

const $ = (s) => document.querySelector(s);

// h(tag, attrs, ...children): DOM builder with textContent-safe text nodes.
// Attribute names map 1:1 (class/for handled via className/htmlFor); onclick
// style attrs become real listeners so handler values can be functions.
function h(tag, attrs = {}, ...children) {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) {
		if (v == null) continue;
		if (k === "class") el.className = v;
		else if (k.startsWith("on") && typeof v === "function")
			el.addEventListener(k.slice(2), v);
		else el.setAttribute(k, String(v));
	}
	for (const c of children.flat(9)) {
		if (c == null) continue;
		el.append(c instanceof Node ? c : document.createTextNode(String(c)));
	}
	return el;
}
// replaceChildren is the innerHTML-assignment replacement: wipe + append nodes.
const fill = (sel, ...nodes) =>
	$(sel).replaceChildren(...nodes.flat(9).filter((n) => n != null));

// ---- muse-style message cards ----------------------------------------------
// Every message renders as: avatar circle + name/time line + content card +
// quiet actions. The content node is exposed as .msgNode on the wrapper so
// streaming turns can mutate it in place.
const ago = (ts) => {
	const t = new Date(ts || Date.now()).getTime();
	if (!Number.isFinite(t)) return "just now";
	const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.floor(s / 60)}m ago`;
	if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
	return `${Math.floor(s / 86400)}d ago`;
};
const assistantName = () =>
	($("#brandName")?.textContent || "Assistant").trim() + " assistant";
function msgRow(role, content = "", ts = Date.now()) {
	const contentNode = h("div", { class: `msg ${role} msg-card` }, content);
	const row = h(
		"div",
		{ class: `msg-row ${role}` },
		h(
			"div",
			{ class: "msg-avatar", "aria-hidden": "true" },
			role === "user" ? "Y" : ($("#logo")?.textContent || "A").trim()[0] || "A",
		),
		h(
			"div",
			{ class: "msg-col" },
			h(
				"div",
				{ class: "msg-meta" },
				h(
					"span",
					{ class: "msg-name" },
					role === "user" ? "You" : assistantName(),
				),
				h("span", { class: "msg-time" }, ago(ts)),
			),
			contentNode,
			h(
				"div",
				{ class: "msg-actions" },
				h(
					"button",
					{
						type: "button",
						title: "Copy this message to your clipboard",
						onclick: () =>
							navigator.clipboard?.writeText(contentNode.textContent || ""),
					},
					"Copy",
				),
				h(
					"button",
					{
						type: "button",
						title:
							"Quote the start of this message into the composer so you can reply to it",
						onclick: () => {
							const first = (contentNode.textContent || "").slice(0, 70);
							$("#input").value = `Re: ${first}…\n`;
							$("#input").focus();
						},
					},
					"Reply",
				),
			),
		),
	);
	row.msgNode = contentNode;
	return row;
}

// confirmButton: two-step inline confirm replacing window.confirm(). Modal
// dialogs freeze embedded/automated browsers and interrupt keyboard flow; an
// arm-then-fire button is kinder UX and equally safe (first click arms for 4s,
// the second click performs the destructive action).
function confirmButton(
	label,
	action,
	{ title = "", dangerLabel = "Yes, confirm" } = {},
) {
	const btn = h("button", { title }, label);
	let armed = false,
		timer = null;
	btn.onclick = () => {
		if (!armed) {
			armed = true;
			btn.textContent = dangerLabel;
			btn.classList.add("danger");
			timer = setTimeout(() => {
				armed = false;
				btn.textContent = label;
				btn.classList.remove("danger");
			}, 4000);
			return;
		}
		clearTimeout(timer);
		action();
	};
	return btn;
}

// Tenant resolution: the app can drive ANY tenant's white-label surface.
// Precedence: ?tenant= URL param (shareable tenant links) -> saved choice in
// AA_STORE -> demo. Everything below flows through api(), which injects
// the tenant into every call, so the whole UI reflects the tenant identity.
const TENANT =
	new URLSearchParams(location.search).get("tenant") ||
	AA_STORE.getItem("angelagent-tenant") ||
	"demo";

// Session-tenant adoption (Dec 29, 2026): a magic-link session token is
// PINNED to its tenant server-side, but the context above can still
// point at a saved choice or the demo default - every call then 403s
// deny-because-scoped (hit live by the owner on his first sign-in).
// When a session token is present, ask the server whose session it is
// and adopt that tenant before the app settles.
(async () => {
	try {
		const tok = AA_STORE.getItem("angelagent-gateway-token");
		if (!tok) return;
		const r = await fetch("/api/auth/me", {
			headers: { authorization: `Bearer ${tok}` },
		});
		if (!r.ok) return;
		const me = await r.json().catch(() => ({}));
		if (me.tenantId && me.tenantId !== TENANT) {
			AA_STORE.setItem("angelagent-tenant", me.tenantId);
			const u = new URL(location.href);
			u.searchParams.set("tenant", me.tenantId);
			location.replace(u.toString());
		}
	} catch {}
})();
// ---- error surfacing (muse QA finding 2026-12-03: "silence is the app's only
// error mode"). Every failed API call now leaves a VISIBLE trace - a global
// banner that names the failure - even when a call site swallows the error.
// A 401 gets its own actionable message (the workspace is gated).
let bannerTimer = null;
// Two distinct auth states deserve two distinct messages (2026-12-08):
// signed-out (no credential in THIS browser) vs signed-in-but-rejected.
const SIGNED_OUT_MSG =
	"You're signed out of this workspace in this browser. Paste your gateway token in Admin → Config → Gateway token to open it. (No workspace yet? Use Sign up.)";
function showBanner(text, kind = "error") {
	const b = $("#globalBanner");
	if (!b) return;
	b.textContent = text;
	b.className = `banner ${kind}`;
	clearTimeout(bannerTimer);
	bannerTimer = setTimeout(() => b.classList.add("hidden"), 15000);
}

// Front-door contexts (landing / signup): signed-out is the NORMAL state
// there, not an error. A first-time visitor has no session to be signed
// out OF, and the unlock banner on the front door reads as a locked door
// (owner finding, Dec 18 2026: two nights of "the site is broken" that
// were this banner over an unrecognized form). Suppress the signed-out
// banner on the front door; app views keep it, and a REJECTED token (a
// session that actually existed) always banners, everywhere.
function frontDoorContext() {
	try {
		const qv = new URLSearchParams(location.search).get("view");
		if (qv === "signup" || qv === "landing") return true;
		const vis = document.querySelector(".view:not(.hidden)");
		return !!vis && (vis.id === "view-signup" || vis.id === "view-landing");
	} catch {
		return false;
	}
}

// NOTHING FAILS SILENTLY (muse re-check finding 2026-12-03: the banner fixed
// api() failures but pre-flight throws and raw-fetch paths still died quiet).
// These two global hooks catch every unhandled failure at the window level,
// so even code paths we haven't audited leave a visible trace. Actions that
// catch locally still call showBanner() themselves for better wording.
window.addEventListener("unhandledrejection", (e) => {
	if (e.reason?.bannered) {
		// api() already showed the actionable banner. preventDefault() also
		// suppresses the BROWSER's "Uncaught (in promise)" reporting — without
		// it every gated view logs a rejection (QA sweep 2026-12-08: 5 uncaught
		// exceptions for a signed-out visitor across spaces/messages/config).
		e.preventDefault();
		return;
	}
	showBanner(
		`Something failed silently until now: ${String(e.reason?.message || e.reason || "unknown error")}`,
	);
});
window.addEventListener("error", (e) => {
	showBanner(`Unexpected error: ${String(e.message || "unknown")}`);
});

// SIGNED-OUT SHORT-CIRCUIT (2026-12-08): with no credential in the browser
// every gated view's boot call fired a fetch that 401'd — six "Failed to
// load resource: 401" console errors per page load (push/subscriptions,
// tenant, work-accounts, stakeholders, sessions, approvals). The browser's
// NETWORK log cannot be suppressed from JS (the unhandledrejection hook
// covers exceptions, not resource loads), so the only fix is to not fire
// the request. The allowlist mirrors the server's own auth exemptions
// (backend/src/server.js: /api/connector/claim + POST /api/tenants/provision)
// so self-serve signup still works signed-out.
const PUBLIC_UNAUTHED = ["/api/connector/claim", "/api/tenants/provision", "/api/billing/config", "/api/billing/checkout", "/api/billing/status", "/api/billing/claim"];
function unauthedGate(path, quiet) {
	const isPublic = PUBLIC_UNAUTHED.some(
		(pub) => path === pub || path.startsWith(pub + "?"),
	);
	if (isPublic) return null; // caller fetches as normal
	const err = new Error("signed out");
	err.bannered = true; // the window hook must not double-report
	err.signedOut = true;
	if (!quiet && !frontDoorContext()) showBanner(SIGNED_OUT_MSG);
	return err;
}

async function api(path, opts = {}) {
	const token = AA_STORE.getItem("angelagent-gateway-token") || "";
	if (!token) {
		const gateErr = unauthedGate(path, opts.quiet);
		if (gateErr) throw gateErr;
	}
	// opts.quiet: background refresh callers (refreshApprovals) must not
	// re-banner over the specific message the user's own action just showed
	// (Bobbi CDP probe #3, 2026-12-06: the demo-tools failure banner was
	// overwritten by the approvals refresh's generic gate banner).
	const { headers: extraHeaders, quiet, ...rest } = opts;
	const sep = path.includes("?") ? "&" : "?";
	const r = await fetch(
		API + path + sep + "tenant=" + encodeURIComponent(TENANT),
		{
			...rest,
			headers: {
				"content-type": "application/json",
				...(token ? { authorization: `Bearer ${token}` } : {}),
				...(extraHeaders || {}),
			},
		},
	);
	if (!r.ok) {
		const msg = (await r.json().catch(() => ({}))).error || r.status;
		if (quiet) {
			const qerr = new Error(msg);
			qerr.bannered = true;
			qerr.status = r.status;
			throw qerr;
		}
		if (r.status === 401) {
			if (token)
				showBanner(
					"Your gateway token was REJECTED (401). Re-copy it from the server and paste it in Admin → Config → Gateway token.",
				);
			else if (!frontDoorContext()) showBanner(SIGNED_OUT_MSG);
		}
		else if (r.status === 429)
			showBanner(
				"Rate limit reached — the API asked us to slow down. Wait a moment and retry.",
				"warn",
			);
		else showBanner(`Request failed (${r.status}): ${msg} — on ${path}`);
		const bannered = new Error(msg);
		bannered.bannered = true; // the hook below must not double-report this
		bannered.status = r.status; // callers route on status (e.g. 409 duplicate tenant)
		throw bannered;
	}
	return r.json();
}

// ---- branding -------------------------------------------------------------
async function loadTenant() {
	let t;
	try {
		t = await api("/api/tenant");
	} catch (e) {
		if (e?.bannered) return; // gated: api() already showed the unlock banner
		throw e;
	}
	document.title = t.brand.displayName + " - AngelAgent";
	$("#brandName").textContent = t.brand.displayName;
	$("#logo").textContent = t.brand.logoText || "I";
	// Brand pin: only a tenant-CHOSEN color pins --brand. The platform
	// DEFAULTS (#6d28d9, and #7c3aed before it) are assigned to every
	// tenant at creation, chosen by nobody - pinning them froze the
	// house hue sweep in every tenant view (Robert, Dec 21, 2026:
	// "accent color not shifting ub.net"). Defaults leave --brand to
	// the stylesheet, where the sweep drives it.
	const PLATFORM_DEFAULT_BRANDS = ["#6d28d9", "#7c3aed"];
	const tenantBrand = (t.brand.primaryColor || "").toLowerCase();
	if (tenantBrand && !PLATFORM_DEFAULT_BRANDS.includes(tenantBrand)) {
		$("#logo").style.background = t.brand.primaryColor;
		document.documentElement.style.setProperty("--brand", t.brand.primaryColor);
	} else {
		$("#logo").style.background = "";
		document.documentElement.style.removeProperty("--brand");
	}
	// Tenant UI-parity pin: the branded default mode (docs/UI_PARITY_SYSTEM.md
	// §2). ui_mode.js's tier order keeps the explicit ?ui= / toggle override.
	if (t.uiMode && window.AAUi) window.AAUi.setTenantMode(t.uiMode);
	// Tenant context bar (Dec 18 2026 UX pass): the current workspace is
	// unmissable on every view; the demo workspace says so in plain words.
	// (Robert hit the demo trap three times in one morning: his billing
	// requests went out as tenant=demo while he hunted for his own org.)
	const tb = $("#tenantBar");
	if (tb) {
		const isDemo = t.id === "demo";
		tb.classList.toggle("demo", isDemo);
		($("#tenantBarText") || tb).textContent = isDemo
			? "Workspace: DEMO \u2014 you are exploring the demo workspace. Billing, settings and data here are not your organization\u2019s. Open your own workspace from its link (the address carries ?tenant=<your-org-id>)."
			: `Workspace: ${t.brand.displayName} (${t.id}) \u2014 every screen, including Billing, applies to this workspace.`;
	}
	// Tenant switcher (Dec 18 2026 UX pass addendum): the console used to
	// take its workspace only from the URL (?tenant=, then a saved choice,
	// else demo) \u2014 the mechanism behind the morning's three demo-trap
	// hits. GET /api/tenants is already pin-filtered server-side (a tenant
	// credential sees only its own workspace), so the switcher offers
	// exactly what the caller may see; with one visible workspace it stays
	// hidden and the bar is an indicator only.
	const tsw = $("#tenantSwitch");
	if (tsw && !tsw.dataset.wired) {
		tsw.dataset.wired = "1";
		tsw.addEventListener("change", () => {
			const id = tsw.value;
			if (!id || id === t.id) return;
			try { AA_STORE.setItem("angelagent-tenant", id); } catch {}
			const u = new URL(window.location.href);
			u.searchParams.set("tenant", id);
			window.location.href = u.toString();
		});
		try {
			const rows = (await api("/api/tenants", { quiet: true })).tenants || [];
			if (rows.length > 1) {
				tsw.textContent = "";
				for (const r of rows) tsw.append(h("option", { value: r.id }, r.displayName + " (" + r.id + ")"));
				tsw.value = t.id;
				tsw.classList.remove("hidden");
			}
		} catch { /* list unavailable: indicator only */ }
	}
	// Chat header (muse-style): who you are talking to + a plain-language
	// status line describing the live setup.
	const who = $("#chatWith");
	if (who) who.textContent = `Chat with ${t.brand.displayName}`;
	const st = $("#chatStatus");
	if (st)
		st.textContent = `Online · ${t.providerKind || "mock"} provider · tenant ${t.id} · tool calls pause for your approval`;
}

// ---- Console: sessions & chat --------------------------------------------
function applySessionFilter() {
	const q = ($("#sessionSearch")?.value || "").toLowerCase();
	document.querySelectorAll("#sessions li").forEach((li) => {
		li.style.display = !q || li.textContent.toLowerCase().includes(q) ? "" : "none";
	});
}
async function loadSessions() {
	const ss = $("#sessionSearch");
	if (ss && !ss.dataset.wired) { ss.dataset.wired = "1"; ss.addEventListener("input", applySessionFilter); }
	const list = await api("/api/sessions");
	fill(
		"#sessions",
		list.map((s) =>
			h(
				"li",
				{
					class: s.id === currentSession ? "active" : "",
					"data-id": s.id,
					onclick: () => selectSession(s.id),
					title: "Open this conversation",
				},
				h(
					"span",
					{ class: "session-avatar" },
					(s.title || "C").trim()[0] || "C",
				),
				h(
					"span",
					{ class: "session-col" },
					h(
						"span",
						{ class: "session-title" },
						s.title + (s.parentId ? " (side chat)" : ""),
					),
					h(
						"span",
						{ class: "session-meta" },
						`${s.role || "owner"} · ${ago(s.updatedAt || s.createdAt)}`,
					),
				),
				h(
					"button",
					{
						class: "session-menu-btn",
						title: "Session options",
						"aria-label": "Session options",
						onclick: (e) => {
							e.stopPropagation();
							toggleSessionMenu(s, e.currentTarget);
						},
					},
					"\u22ef",
				),
			),
		),
	);
	applySessionFilter();
}
// Session overflow ("...") menu (2027-01-02): Rename + Delete per session.
// One menu at a time, fixed-positioned so the scrolling list never clips it;
// closes on outside click, Escape, or any scroll. Delete reuses the app's
// two-step arm-then-fire pattern (confirmButton) - no modal dialogs.
function closeSessionMenus() {
	document.querySelectorAll(".session-menu").forEach((m) => m.remove());
	document
		.querySelectorAll(".session-menu-btn")
		.forEach((b) => delete b.dataset.menuOpen);
}
function toggleSessionMenu(s, anchorBtn) {
	const wasOpen = anchorBtn.dataset.menuOpen === "1";
	closeSessionMenus();
	if (wasOpen) return;
	anchorBtn.dataset.menuOpen = "1";
	const rect = anchorBtn.getBoundingClientRect();
	const menu = h(
		"div",
		{ class: "overflow-menu session-menu", role: "menu" },
		h(
			"button",
			{
				role: "menuitem",
				onclick: (e) => {
					e.stopPropagation();
					closeSessionMenus();
					const li = document.querySelector(
						`#sessions li[data-id="${s.id}"]`,
					);
					if (li) renameSessionInline(s, li);
				},
			},
			"Rename",
		),
		confirmButton(
			"Delete",
			async () => {
				closeSessionMenus();
				await api("/api/sessions/" + s.id, { method: "DELETE" });
				if (currentSession === s.id) {
					currentSession = null;
					fill("#messages", []);
				}
				await loadSessions();
			},
			{ title: "Delete this session", dangerLabel: "Yes, delete?" },
		),
	);
	menu.style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 130)}px`;
	menu.style.left = `${Math.max(8, rect.right - 176)}px`;
	document.body.appendChild(menu);
}
function renameSessionInline(s, li) {
	const titleEl = li.querySelector(".session-title");
	if (!titleEl) return;
	const input = h("input", {
		class: "session-rename-input",
		value: s.title || "",
		"aria-label": "Rename session",
		maxlength: 200,
	});
	titleEl.replaceWith(input);
	input.focus();
	input.select();
	let settled = false;
	const finish = async (commit) => {
		if (settled) return;
		settled = true;
		const title = input.value.trim();
		if (commit && title && title !== s.title)
			await api("/api/sessions/" + s.id, {
				method: "PATCH",
				body: JSON.stringify({ title }),
			});
		await loadSessions();
	};
	input.addEventListener("keydown", (e) => {
		e.stopPropagation();
		if (e.key === "Enter") finish(true);
		else if (e.key === "Escape") finish(false);
	});
	input.addEventListener("click", (e) => e.stopPropagation());
	input.addEventListener("blur", () => finish(false));
}
document.addEventListener("click", (e) => {
	if (
		!e.target.closest(".session-menu") &&
		!e.target.closest(".session-menu-btn")
	)
		closeSessionMenus();
});
document.addEventListener("keydown", (e) => {
	if (e.key === "Escape") closeSessionMenus();
});
window.addEventListener("scroll", () => closeSessionMenus(), true);

async function selectSession(id) {
	currentSession = id;
	const { messages } = await api("/api/sessions/" + id);
	fill(
		"#messages",
		messages.map((m) => msgRow(m.role, m.content, m.ts)),
	);
	window.aaBottom ? aaBottom($("#messages")) : ($("#messages").scrollTop = 1e9);
	const tl = $("#transcriptLink");
	tl.href = `/api/sessions/${id}/transcript`;
	tl.removeAttribute("aria-disabled");
	await loadSessions();
}
async function newChat(parentId = null) {
	const s = await api("/api/sessions", {
		method: "POST",
		body: JSON.stringify({ parentId, tenantId: TENANT }),
	});
	await selectSession(s.id);
}

// Approvals gate effectful agent actions; the badge lives on the nav and the
// panel lives in the Console because decisions unblock the chat loop itself.
async function refreshApprovals() {
	// Self-guarded (Bobbi CDP probe 2026-12-06): callers fire this after their
	// own try/catch (demo tools, nav switches, boot), and its bare 401 used to
	// escape as an unhandled rejection AND overwrite the caller's specific
	// banner with the generic gate text. api() already banners the failure;
	// here we just leave the panel as-is.
	let list;
	try {
		list = await api("/api/approvals?status=pending", { quiet: true });
	} catch {
		return;
	}
	$("#apprBadge").textContent = list.length || "";
	const decide = (id, decision) => async () => {
		try {
			await api(`/api/approvals/${id}/decide`, {
				method: "POST",
				body: JSON.stringify({ decision, by: "owner" }),
			});
		} catch (err) {
			showBanner(`Approval decision failed: ${String(err?.message || err)}`);
			return;
		}
		refreshApprovals();
		if (currentSession) selectSession(currentSession); // resumed turn appends messages
	};
	fill(
		"#approvals",
		list.length
			? list.map((a) =>
					h(
						"li",
						{ class: "approval" },
						h("strong", {}, a.kind),
						` - ${a.summary} `,
						h(
							"button",
							{
								onclick: decide(a.id, "approved"),
								title: "Execute the paused tool call and resume the agent turn",
							},
							"Approve",
						),
						h(
							"button",
							{
								onclick: decide(a.id, "denied"),
								title:
									"Return the denial to the model as the tool result; nothing external runs",
							},
							"Deny",
						),
					),
				)
			: [],
	);
}

// Session internals: checkpointed tool turns + subagent list (both were
// API-only before the consolidation pass — now the dashboard covers them).
$("#ckptBtn").onclick = async () => {
	// F4: the result node lives inside <details id="sessionTools">. Writing into
	// a closed <details> is invisible (body.innerText skips it) — the probe
	// read a dead click even though the handler spoke. Open the panel first.
	const internals = $("#sessionInternals");
	const panel = $("#sessionTools");
	if (panel && "open" in panel) panel.open = true;
	// No-session used to be a bare `return` - a completely dead click
	// (Bobbi CDP probe 2026-12-06). Say so inline instead.
	if (!currentSession) {
		// Say WHICH problem the user actually has (2026-12-08): signed-out and
		// no-session-yet are different states with different next steps.
		const signedOut = !AA_STORE.getItem("angelagent-gateway-token");
		const msg = signedOut
			? "No session selected - and this browser has no gateway token yet, so sessions can't load at all. Paste the token in Admin → Config → Gateway token first."
			: "No session selected - checkpoints live on a session. Start or open a chat first.";
		if (internals) internals.textContent = msg;
		showBanner(msg, "info");
		return;
	}
	try {
		const ckpts = await api(`/api/sessions/${currentSession}/checkpoints`);
		const msg = ckpts.length
			? ckpts
					.map(
						(c) =>
							`[${c.status}] ${c.toolName || "turn"} ${c.summary || ""} (${c.id})`,
					)
					.join("\n")
			: "No checkpoints in this session.";
		if (internals) internals.textContent = msg;
		showBanner(
			ckpts.length
				? `Checkpoints: ${ckpts.length} in this session.`
				: "No checkpoints in this session.",
			"info",
		);
	} catch (err) {
		inlineFail("#sessionInternals", "Checkpoints", err);
		showBanner(`Checkpoints failed: ${err.message}`);
	}
};
$("#subListBtn").onclick = async () => {
	if (!currentSession) {
		$("#sessionInternals").textContent =
			"No session selected - subagents live on a session. Start or open a chat first (while the workspace is gated, sessions cannot load: paste the gateway token in Admin → Config → Gateway token).";
		return;
	}
	try {
		const subs = await api(`/api/sessions/${currentSession}/subagents`);
		$("#sessionInternals").textContent = subs.length
			? subs.map((s) => `[${s.status}] ${s.id} - ${s.task || ""}`).join("\n")
			: "No subagents in this session.";
	} catch (err) {
		inlineFail("#sessionInternals", "Subagents", err);
	}
};

// ---- Console: chat actions -------------------------------------------------
$("#councilBtn").onclick = async () => {
	const prompt = $("#input").value.trim();
	if (!prompt) {
		// Alert-to-inline doctrine (probe fix 2026-12-08): alert() is
		// auto-accepted by CDP automation and blocks the UI thread - it IS the
		// silent-failure class this campaign exists to kill. The panel's status
		// node is its voice; automation reads the same text we do.
		$("#councilOut").textContent =
			"Type the council question in the message box first.";
	return;
	}
	$("#councilOut").textContent = "council deliberating...";
	// Stuck-state fix (dual-agent audit 2026-12-06): on any failure this label
	// used to stay at "council deliberating..." forever with no error.
	let out;
	try {
		out = await api("/api/council", {
			method: "POST",
			body: JSON.stringify({
				prompt,
				...(currentSession ? { sessionId: currentSession } : {}),
			}),
		});
	} catch (err) {
		inlineFail("#councilOut", "Council", err);
		return;
	}
	const box = $("#messages");
	for (const a of out.answers) {
		box.append(
			msgRow(
				"assistant",
				`[${a.model}] ${a.ok ? a.text : "error: " + a.error}`,
			),
		);
	}
	box.append(
		msgRow("assistant", [
			h("strong", {}, "Council synthesis"),
			h("br"),
			out.synthesis,
		]),
	);
	box.scrollTop = 1e9;
	$("#councilOut").textContent =
		`${out.models.length} models, ${out.usage.inputTokens + out.usage.outputTokens} tokens`;
	if (currentSession) await selectSession(currentSession);
};
$("#subagentBtn").onclick = async () => {
	const task = $("#input").value.trim();
	if (!task) {
		// Same alert-to-inline conversion as the council button (2026-12-08).
		$("#subagentOut").textContent =
			"Type the subagent task in the message box first.";
	return;
	}
	// The running label goes up BEFORE any await, and every failure lands
	// inline (Bobbi CDP probe 2026-12-06: a gated click used to die as an
	// unhandled rejection inside newChat, before the label was ever set).
	$("#subagentOut").textContent = "subagent running...";
	let out;
	try {
		if (!currentSession) await newChat();
		out = await api(`/api/sessions/${currentSession}/subagents`, {
			method: "POST",
			body: JSON.stringify({ task }),
		});
	} catch (err) {
		inlineFail("#subagentOut", "Subagent", err);
		return;
	}
	fill(
		"#subagentOut",
		`subagent ${out.status}: `,
		h(
			"a",
			{ href: `/api/sessions/${out.subagent.id}/transcript`, target: "_blank" },
			"transcript",
		),
	);
	await selectSession(currentSession);
};

// Streaming chat (SSE /chat/stream): renders deltas as they arrive; falls back
// to the plain /chat endpoint if the stream fails before the first delta.
async function streamChat(text) {
	const box = $("#messages");
	const userDiv = msgRow("user", text);
	const asstRow = msgRow("assistant", "...");
	const div = asstRow.msgNode;
	box.append(userDiv, asstRow);
	window.aaFollow ? aaFollow(box) : (box.scrollTop = 1e9);
	let gotDelta = false;
	try {
		// Same auth + tenant as api(): this raw fetch used to send neither,
		// so every authed stream POST 401'd and silently fell back to /chat.
		const streamToken = AA_STORE.getItem("angelagent-gateway-token") || "";
		const r = await fetch(
			`/api/sessions/${currentSession}/chat/stream?tenant=${encodeURIComponent(TENANT)}`,
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					...(streamToken
						? { authorization: `Bearer ${streamToken}` }
						: {}),
				},
				body: JSON.stringify({ text, attachments: takeAttachments() }),
			},
		);
		if (!r.ok || !r.body) throw new Error("stream " + r.status);
		const reader = r.body.getReader(),
			decoder = new TextDecoder();
		let buf = "",
			assembled = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buf += decoder.decode(value, { stream: true });
			let idx;
			while ((idx = buf.indexOf("\n\n")) >= 0) {
				const frame = buf.slice(0, idx);
				buf = buf.slice(idx + 2);
				const line = frame.split("\n").find((l) => l.startsWith("data:"));
				if (!line) continue;
				const evt = JSON.parse(line.slice(5));
				if (evt.type === "delta") {
					gotDelta = true;
					assembled += evt.text;
					div.textContent = assembled;
				}
				if (evt.type === "error") throw new Error(evt.error);
			}
		}
		if (!gotDelta) throw new Error("empty stream");
	} catch (err) {
		if (gotDelta) {
			div.textContent += `\n[stream interrupted: ${err.message}]`;
			return;
		}
		div.remove();
		asstRow.remove();
		userDiv.remove();
		const out = await api(`/api/sessions/${currentSession}/chat`, {
			method: "POST",
			body: JSON.stringify({ text, attachments: takeAttachments() }),
		});
		if (out.fallback) console.warn("provider fallback used");
	}
	await selectSession(currentSession);
}
// Per-action INLINE failure (2026-12-06 dual-agent audit, muse cross-check):
// api() toasts every failure but a single 15s toast is easy to miss, and
// panels kept stale working states ("council deliberating..." forever). Muse's
// verdict was "the inconsistency is the tell" — a few actions surfaced errors
// inline while the rest went quiet. This helper applies the inline pattern
// everywhere: the failure lands in the exact region the user is looking at.
function inlineFail(sel, noun, e) {
	const node = $(sel);
	if (!node) return;
	const gated = /authentication/i.test(String(e?.message || ""));
	const text = `${noun} failed: ${e?.message || "request failed"}${gated ? " — paste the gateway token in Admin → Config → Gateway token" : ""}`;
	if (node.tagName === "UL" || node.tagName === "OL") {
		node.replaceChildren(h("li", {}, text));
	} else {
		node.textContent = text;
	}
}

$("#composer").onsubmit = async (e) => {
	e.preventDefault();
	const text = $("#input").value.trim();
	if (!text) return;
	// Draft preservation (dual-agent audit finding): the draft used to clear
	// BEFORE any send attempt, so a failed session-create ate the user's text.
	// Start the session first; only clear the draft once the send path owns it.
	try {
		if (!currentSession) await newChat();
	} catch (err) {
		$("#messages").append(
			msgRow(
				"assistant",
				`⚠ Couldn't start the chat: ${String(err?.message || err)}${err?.bannered ? " — the workspace is gated; paste the gateway token in Admin → Config → Gateway token." : ""}`,
			),
		);
		window.aaFollow ? aaFollow($("#messages")) : ($("#messages").scrollTop = 1e9); // the feedback row must be SEEN (Dec 9 QA split on whether Send responds)
		return;
	}
	$("#input").value = "";
	if ($("#toolMode")?.checked) {
		// Streaming tool loop: render text deltas + tool activity as they happen.
		const box = $("#messages");
		const userRow = msgRow("user", text);
		const liveRow = msgRow("assistant", "");
		const live = liveRow.msgNode;
		box.append(userRow, liveRow);
		try {
			// Same auth + tenant as api() (see streamChat): the raw fetch
			// sent neither, so authed tool streams 401'd before they started.
			const toolStreamToken =
				AA_STORE.getItem("angelagent-gateway-token") || "";
			const r = await fetch(
				`/api/sessions/${currentSession}/chat/tools/stream?tenant=${encodeURIComponent(TENANT)}`,
				{
					method: "POST",
					headers: {
						"content-type": "application/json",
						...(toolStreamToken
							? { authorization: `Bearer ${toolStreamToken}` }
							: {}),
					},
					body: JSON.stringify({ text, attachments: takeAttachments() }),
				},
			);
			if (!r.ok || !r.body) throw new Error("tool stream unavailable");
			const reader = r.body.getReader(),
				decoder = new TextDecoder();
			let buffer = "";
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				const frames = buffer.split("\n\n");
				buffer = frames.pop() || "";
				for (const frame of frames) {
					const line = frame.split("\n").find((l) => l.startsWith("data:"));
					if (!line) continue;
					const evt = JSON.parse(line.slice(5));
					if (evt.type === "delta") {
						live.textContent += evt.text;
						window.aaFollow ? aaFollow(box) : (box.scrollTop = 1e9);
					}
					if (evt.type === "tool")
						live.textContent += `\n[tool ${evt.name}: ${evt.status}]`;
					if (evt.type === "approval_required")
						showBanner(
							`Approval requested for ${evt.approval.payload.toolName} - see the Approvals panel in the Console. The turn resumes when decided.`,
							"warn",
						);
					if (evt.type === "error") throw new Error(evt.error);
				}
			}
		} catch (err) {
			// The stream path failed - the plain call below is the recovery, but
			// the failure itself stays VISIBLE (the nothing-silently policy).
			showBanner(
				`Tool stream failed (${String(err?.message || err)}); falling back to the standard call.`,
				"warn",
			);
			try {
				const out = await api(`/api/sessions/${currentSession}/chat/tools`, {
					method: "POST",
					body: JSON.stringify({ text, attachments: takeAttachments() }),
				});
				if (out.status === "approval_required")
					showBanner(
						`Approval requested for ${out.approval.payload.toolName} - see the Approvals panel in the Console.`,
						"warn",
					);
			} catch (err2) {
				// The fallback failed too - report inline in the thread, not just a
				// toast the user can miss, and hand the draft back (it was cleared
				// once the send path owned it - a failed send must not eat text).
				if (!$("#input").value) $("#input").value = text;
				$("#messages").append(
					msgRow(
						"assistant",
						`⚠ Send failed: ${String(err2?.message || err2)}${err2?.bannered ? " — paste the gateway token in Admin → Config → Gateway token." : ""}`,
					),
				);
			}
		}
		await selectSession(currentSession);
		refreshApprovals();
		return;
	}
	await streamChat(text).catch((err) => {
		// streamChat failures land inline in the thread (audit 2026-12-06), not
		// only in the transient toast - and the draft comes back so a failed
		// send never eats the user's text.
		if (!$("#input").value) $("#input").value = text;
		$("#messages").append(
			msgRow(
				"assistant",
				`⚠ Send failed: ${String(err?.message || err)}${err?.bannered ? " — paste the gateway token in Admin → Config → Gateway token." : ""}`,
			),
		);
		window.aaFollow ? aaFollow($("#messages")) : ($("#messages").scrollTop = 1e9);
	});
};
document.querySelectorAll("#demoTools [data-tool]").forEach(
	(b) =>
		(b.onclick = async () => {
			// Inline feedback (dual-agent audit 2026-12-06): a failed demo hook
			// used to die as a bare rejection; it now names the action and keeps
			// the demo honest about what happened.
			try {
				if (!currentSession) await newChat();
				const r = await api(`/api/sessions/${currentSession}/tools`, {
					method: "POST",
					body: JSON.stringify({
						toolName: b.dataset.tool,
						summary: "Demo attempt from web UI",
					}),
				});
				showBanner(
					r.status === "approval_required"
						? "Approval requested - see the Approvals panel in the Console."
						: `Tool result: ${r.status}${r.reason ? " (" + r.reason + ")" : ""}`,
					r.status === "approval_required" ? "warn" : "info",
				);
			} catch (err) {
				showBanner(
					`Demo tool \"${b.dataset.tool}\" failed: ${String(err?.message || err)}`,
				);
			}
			refreshApprovals();
		}),
);

// Honest status state on load failure (audit P2, 2026-12-06): a placeholder
// left at "Loading..." forever is the silent-failure class the reviews keep
// flagging - every status node must resolve to TRUTH on every path. A gated
// (401) failure gets the actionable fix, not raw error text.
function statusFail(sel, label, e) {
	const node = $(sel);
	const gated = /authentication/i.test(String(e?.message || ""));
	node.textContent = gated
		? `${label}: gated — paste the gateway token in Admin → Config → Gateway token`
		: `${label}: unavailable (${e?.message || "unknown error"})`;
	node.title = gated
		? "This panel needs the workspace gateway token. Paste it in Admin → Config → Gateway token and it loads automatically."
		: "The load failed; the reason is shown inline. Retrying happens when you switch views.";
}

// ---- Automate: sandbox & VMs ----------------------------------------------
// Full lifecycle coverage (create/exec/snapshot/rollback/pause/resume/destroy)
// for both drivers: the workspace dev cell and real Cloud Hypervisor microVMs.
async function loadSandbox() {
	// Honest loading state (audit P2): "Loading..." is only true while a fetch
	// is in flight - a never-opened view must not claim activity at first
	// paint. fill()/statusFail() resolve this node within the load window.
	$("#sandboxCaps").textContent = "Loading...";
	try {
		const [caps, sessions] = await Promise.all([
			api("/api/sandbox"),
			api("/api/sandbox/sessions"),
		]);
		fill(
			"#sandboxCaps",
			h("strong", {}, caps.driver),
			` driver - ${caps.available ? "available" : "disabled"}: ${caps.reason}`,
			h("br"),
			h(
				"span",
				{
					class: "hint",
					title: "The sandbox lifecycle contract this backend implements",
				},
				"contract: " + (caps.contract || []).join(", "),
			),
		);
		fill(
			"#sandboxList",
			sessions.length
				? sessions.map((s) => {
						const out = h("pre", {
							class: "out",
							"data-sbout": "",
							title: "Command output / action results appear here",
						});
						const cmdInput = h("input", {
							"data-sbcmd": "",
							placeholder: "command to run in the sandbox (e.g. echo hello)",
							size: 34,
							title:
								"Runs inside the sandbox: the workspace cell executes on the host inside the cell dir; the VM driver executes in the guest via the vsock agent",
						});
						const sel = h(
							"select",
							{
								"data-sbsel": "",
								title:
									"Snapshot to roll back to - rollback restores disk and (for VMs) RAM state",
							},
							s.snapshots.map((x) =>
								h("option", { value: x.name }, `${x.name} (${x.at})`),
							),
						);
						// run() wraps one lifecycle action and prints the JSON result inline so
						// every button gives immediate feedback in-place (no alert fatigue).
						const run = async (action, body = {}) => {
							try {
								const r = await api(`/api/sandbox/sessions/${s.id}/${action}`, {
									method: "POST",
									body: JSON.stringify(body),
								});
								out.textContent = JSON.stringify(r, null, 2);
								if (
									action === "destroy" ||
									action === "snapshot" ||
									action === "rollback"
								)
									loadSandbox();
							} catch (err) {
								out.textContent = `${action} failed: ${err.message}`;
							}
						};
						return h(
							"li",
							{ class: "sandbox-card" },
							h("strong", {}, s.userId),
							" ",
							h("code", {}, s.id.slice(0, 8)),
							" ",
							h(
								"span",
								{ class: "hint" },
								`${s.status}${s.paused ? " (paused)" : ""}${s.hypervisor ? " - real VM" : " - workspace cell"}${s.guestPort ? " - guest agent :" + s.guestPort : ""}`,
							),
							h(
								"div",
								{ class: "row" },
								cmdInput,
								h(
									"button",
									{
										onclick: () => run("exec", { cmd: cmdInput.value }),
										title:
											"Execute the command in this sandbox and show stdout/stderr here",
									},
									"Run",
								),
								h(
									"button",
									{
										onclick: () => run("snapshot"),
										title:
											"Snapshot the sandbox state now (VM snapshots pause -> snapshot -> resume automatically)",
									},
									"Snapshot",
								),
								sel,
								h(
									"button",
									{
										onclick: () =>
											sel.value
												? run("rollback", { snapshot: sel.value })
												: showBanner(
														"No snapshot selected - take a snapshot first.",
														"warn",
													),
										title:
											"Roll back to the selected snapshot (VM: shutdown -> restore -> resume)",
									},
									"Roll back",
								),
								h(
									"button",
									{
										onclick: () => run("pause"),
										title:
											"Pause the sandbox - execution is blocked until resumed",
									},
									"Pause",
								),
								h(
									"button",
									{
										onclick: () => run("resume"),
										title: "Resume a paused sandbox",
									},
									"Resume",
								),
								confirmButton("Destroy", () => run("destroy"), {
									title:
										"Destroy this sandbox session (VM: shutdown + delete; workspace dirs are kept for audit) - click twice to confirm",
									dangerLabel: "Yes, destroy",
								}),
							),
							out,
						);
					})
				: [
						h(
							"li",
							{},
							"No sandbox sessions. Create one above (driver must be enabled in the backend).",
						),
					],
		);
	} catch (e) {
		statusFail("#sandboxCaps", "Sandbox status", e);
		statusFail("#sandboxList", "Sandbox machines", e);
	}
}
$("#sandboxForm").onsubmit = async (e) => {
	e.preventDefault();
	try {
		const s = await api("/api/sandbox/sessions", {
			method: "POST",
			body: JSON.stringify({ userId: $("#sandboxUser").value.trim() }),
		});
		$("#sandboxStatus").textContent =
			s.status === "disabled"
				? `disabled: ${s.reason || ""}`
				: `created ${s.id.slice(0, 8)} for ${s.userId}`;
		loadSandbox();
	} catch (err) {
		inlineFail("#sandboxStatus", "Create sandbox", err);
	}
};
$("#sandboxRefresh").onclick = loadSandbox;

// ---- Automate: tasks, objectives, spaces -----------------------------------
// Remove handlers (v0.43.31): wired to the new DELETE surfaces. Feedback is
// banner-first (the alert-free doctrine), failures land inline in the panel.
const removeFact = (id) => async () => {
	try {
		await api(`/api/memory/${id}`, { method: "DELETE" });
	} catch (err) {
		inlineFail("#facts", "Remove fact", err);
		return;
	}
	showBanner("Fact removed.", "info");
	loadMemory();
};
const removeTask = (id) => async () => {
	try {
		await api(`/api/tasks/${id}`, { method: "DELETE" });
	} catch (err) {
		inlineFail("#tasks", "Remove task", err);
		return;
	}
	showBanner("Task removed.", "info");
	loadTasks();
};
// Registry + channel removal (v0.44.22): same contract as removeFact — the
// row's own × is the ONLY sanctioned cleanup path, bound to the row's id
// (never a sole-candidate fallback — the crud-probe false-green lesson).
const removeAgent = (id) => async () => {
	try {
		await api(`/api/agents/${id}`, { method: "DELETE" });
	} catch (err) {
		inlineFail("#agentList", "Remove agent", err);
		return;
	}
	showBanner("Agent removed.", "info");
	loadMessages();
};
const removeChannel = (id) => async () => {
	try {
		await api(`/api/channels/${id}`, { method: "DELETE" });
	} catch (err) {
		inlineFail("#channelList", "Remove channel", err);
		return;
	}
	showBanner("Channel removed.", "info");
	loadMessages();
};
async function loadTasks() {
	const list = await api("/api/tasks");
	const set = (id, status) => async () => {
		await api(`/api/tasks/${id}`, {
			method: "PATCH",
			body: JSON.stringify({ status }),
		});
		loadTasks();
	};
	fill(
		"#tasks",
		list.length
			? list.map((t) =>
					h(
						"li",
						{},
						`[${t.status}] ${t.title}${t.nextRunAt ? " - next " + t.nextRunAt : ""} `,
						t.status !== "done"
							? h(
									"button",
									{
										onclick: set(t.id, "done"),
										title: "Mark this task complete",
									},
									"Done",
								)
							: h(
									"button",
									{ onclick: set(t.id, "todo"), title: "Reopen this task" },
									"Reopen",
								),
						h(
							"button",
							{
								onclick: removeTask(t.id),
								title: "Remove this task entirely - it stops running and leaves the list",
							},
							"×",
						),
					),
				)
			: [h("li", {}, "No tasks.")],
	);
}
async function loadObjectives() {
	const list = await api("/api/objectives");
	fill(
		"#objectives",
		list.length
			? list.map((o) =>
					h(
						"li",
						{},
						h("span", {}, `[${o.status}] `),
						h("strong", {}, o.title),
						` - ${o.objectivePrompt}`,
						o.lastResult ? h("br") : null,
						o.lastResult ? `last: ${String(o.lastResult).slice(0, 140)}` : null,
						o.nextRunAt ? h("br") : null,
						o.nextRunAt ? `next ${o.nextRunAt}` : null,
					),
				)
			: [h("li", {}, "No objectives.")],
	);
}
$("#taskForm").onsubmit = async (e) => {
	e.preventDefault();
	const mins = Number($("#taskEvery").value);
	try {
		await api("/api/tasks", {
			method: "POST",
			body: JSON.stringify({
				title: $("#taskTitle").value,
				...(mins > 0 ? { schedule: { everyMinutes: mins } } : {}),
			}),
		});
	} catch (err) {
		inlineFail("#tasks", "Add task", err);
		return;
	}
	$("#taskTitle").value = "";
	$("#taskEvery").value = "";
	// Positive feedback (probe fix 2026-12-08): the reloaded list was the only
	// success signal - invisible until you notice a new row. Say it out loud.
	showBanner("Task added.", "info");
	loadTasks();
};
// Shared by the Automate button AND the bureau-notice restore button (R-2):
// the restore action must live where the problem is announced. outSel lets
// each caller point at its own status node (Muse audit 2026-12-07 caught the
// notice telling users to "press Heartbeat" in a panel that had none).
async function runHeartbeat(outSel = "#heartbeatOut") {
	let out;
	try {
		out = await api("/api/scheduler/run", { method: "POST", body: "{}" });
	} catch (err) {
		inlineFail(outSel, "Heartbeat", err);
		return;
	}
	const node = typeof outSel === "string" ? $(outSel) : outSel;
	if (node)
		node.textContent =
			`scheduler: ${out.dueTaskIds.length} task(s), ${out.objectiveRuns} objective run(s)`;
	loadTasks();
	loadObjectives();
}
$("#heartbeatBtn").onclick = () => runHeartbeat();
$("#objectiveForm").onsubmit = async (e) => {
	e.preventDefault();
	const mins = Number($("#objEvery").value);
	try {
		await api("/api/objectives", {
			method: "POST",
			body: JSON.stringify({
				title: $("#objTitle").value,
				prompt: $("#objPrompt").value,
				...(mins > 0 ? { schedule: { everyMinutes: mins } } : {}),
			}),
		});
	} catch (err) {
		inlineFail("#objectives", "Add objective", err);
		return;
	}
	$("#objTitle").value = "";
	$("#objPrompt").value = "";
	$("#objEvery").value = "";
	loadObjectives();
};
$("#objRunBtn").onclick = async () => {
	let out;
	try {
		out = await api("/api/objectives/run", { method: "POST", body: "{}" });
	} catch (err) {
		inlineFail("#objectives", "Run objectives", err);
		return;
	}
// Success feedback, alert-free (probe fix 2026-12-08): banners are
	// non-blocking and automation-visible where alert() was neither.
	showBanner(`Objectives ran: ${out.ran.length}`, "info");
	loadObjectives();
};
async function loadSpaces() {
	const list = await api("/api/spaces");
	fill(
		"#spaceList",
		list.length
			? list.map((s) =>
					h(
						"li",
						{},
						h(
							"a",
							{
								href: `/spaces/${s.id}`,
								target: "_blank",
								title: "Open this Space in a new tab",
							},
							s.name,
						),
						` (${s.bytes} bytes) `,
						h(
							"button",
							{
								onclick: async () => {
									await api("/api/spaces/" + s.id, { method: "DELETE" });
									loadSpaces();
								},
								title: "Unpublish this Space",
							},
							"Delete",
						),
					),
				)
			: [h("li", {}, "No spaces published.")],
	);
}
$("#spaceForm").onsubmit = async (e) => {
	e.preventDefault();
	try {
		await api("/api/spaces", {
			method: "POST",
			body: JSON.stringify({
				name: $("#spaceName").value,
				html: $("#spaceHtml").value || "<h1>Untitled space</h1>",
			}),
		});
	} catch (err) {
		// Inline failure; the draft name/HTML stay put (Bobbi CDP probe
		// 2026-12-06: this used to escape as an unhandled rejection).
		inlineFail("#spaceList", "Publish space", err);
		return;
	}
	$("#spaceName").value = "";
	$("#spaceHtml").value = "";
	loadSpaces();
};

// ---- Memory & Agents: L2 facts ---------------------------------------------
async function loadMemory() {
	// Honest loading state (audit P2): same rule as loadSandbox - the chip
	// says "Loading..." only during the real fetch window.
	$("#memBackend").textContent = "Loading...";
	try {
	const [list, backend] = await Promise.all([
		api("/api/memory"),
		api("/api/memory/backend").catch(() => ({ backend: "local", ok: true })),
	]);
	fill(
		"#facts",
		list.length
			? list.map((f) =>
					h(
						"li",
						{},
						h("strong", {}, f.key),
						` [${f.role}]: ${f.value} `,
						h(
							"button",
							{
								onclick: removeFact(f.id),
								title: "Remove this fact from the tenant memory",
							},
							"×",
						),
					),
				)
			: [h("li", {}, "No facts yet.")],
	);
	// Honest search-mode label (consensus 2026-12-05: no green banner over a
	// degraded mode). Vector/semantic recall shows ON only when the store
	// reports it; otherwise we name keyword/FTS explicitly so nobody assumes
	// semantic search is working (the ONNX embedder is not installed).
	$("#memBackend").textContent =
		`search backend: ${backend.backend}${backend.ok ? " (ok)" : " (unhealthy - falling back to local hybrid store)"} · search mode: ${backend.vectorSearch ? "keyword + vector" : "keyword/FTS only - vector search OFF"}`;
	$("#memBackend").title = backend.vectorSearch
		? "Semantic recall is active in this store."
		: "Semantic (vector) recall is disabled in this store - results are keyword/FTS matches only. Fixing this needs the embedding model; until then we say so instead of pretending.";
	} catch (e) {
		// P2 audit fix: the facts call rejects first on a gated workspace and
		// used to kill the function before EITHER status node was updated.
		statusFail("#memBackend", "Memory status", e);
		statusFail("#facts", "Facts", e);
	}
}
$("#factForm").onsubmit = async (e) => {
	e.preventDefault();
	try {
		await api("/api/memory", {
			method: "POST",
			body: JSON.stringify({
				key: $("#factKey").value,
				value: $("#factValue").value,
				role: $("#factRole").value || "*",
			}),
		});
	} catch (err) {
		// Inline failure in the facts region; the draft values stay put.
		inlineFail("#facts", "Add fact", err);
		return;
	}
	$("#factKey").value = "";
	$("#factValue").value = "";
	// Positive feedback, same doctrine as Add task (2026-12-08).
	showBanner("Fact added.", "info");
	loadMemory();
};
$("#memSearchForm").onsubmit = async (e) => {
	e.preventDefault();
	let hits;
	try {
		hits = await api(
			"/api/memory/search?q=" + encodeURIComponent($("#memQuery").value),
		);
	} catch (err) {
		inlineFail("#memResults", "Search", err);
		return;
	}
	fill(
		"#memResults",
		hits.length
			? hits.map((f) =>
					h(
						"li",
						{},
						h("strong", {}, f.key),
						` (score ${f.score}): ${typeof f.value === "string" ? f.value : JSON.stringify(f.value)}`,
					),
				)
			: [h("li", {}, "No matches.")],
	);
};

// ---- Memory & Agents: secure messaging -------------------------------------
// This browser holds its own Ed25519 private key (AA_STORE, never sent
// anywhere); the server only ever sees the public key.
// loadMe() reads the device identity defensively: AA_STORE can hold a
// corrupt/partial record (user edits, quota eviction mid-write), and one bad
// parse must degrade to "not registered" instead of breaking every handler.
function loadMe() {
	try {
		return JSON.parse(AA_STORE.getItem("angelagent-agent") || "null");
	} catch {
		return null;
	}
}
function pemToDer(pem) {
	const b64 = pem
		.replace(/-----BEGIN [^-]+-----/, "")
		.replace(/-----END [^-]+-----/, "")
		.replace(/\s+/g, "");
	return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
}
async function signLocal(envelope) {
	const me = loadMe();
	if (!me) throw new Error("register this device first");
	const key = await crypto.subtle.importKey(
		"pkcs8",
		pemToDer(me.privateKeyPem),
		{ name: "Ed25519" },
		false,
		["sign"],
	);
	const canonical = [
		envelope.sender,
		envelope.to,
		envelope.channelId,
		envelope.ts,
		envelope.nonce,
		envelope.body,
	].join("|");
	const sig = await crypto.subtle.sign(
		"Ed25519",
		key,
		new TextEncoder().encode(canonical),
	);
	return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
async function loadMessages() {
	const me = loadMe();
	$("#agentMe").textContent = me
		? `This device: ${me.agent.id} (${me.agent.platform})`
		: "This device is not registered yet.";
	const agents = await api("/api/agents");
	// R-2 bureau notice: "disconnects are SILENT" was a recorded gap — the
	// staleness flag existed but as a buried "(stale)" text suffix. Surface a
	// workspace-level notice naming each disconnected integration and since
	// when, so a stopped integration is impossible to miss (the anti-silent
	// rule applied to liveness).
	const disconnected = agents.filter((a) => a.stale);
	const notice = $("#bureauNotice");
	if (notice) {
		notice.textContent = "";
		if (disconnected.length) {
			notice.append(
				h(
					"strong",
					{ class: "warning" },
					`⚠ ${disconnected.length} integration${disconnected.length > 1 ? "s" : ""} disconnected`,
				),
				h(
					"ul",
					{},
					...disconnected.map((a) =>
						h(
							"li",
							{},
							`${a.id} — silent since ${String(a.lastSeen || "unknown").slice(0, 10)} (no heartbeat; run the button below to restore)`,
						),
					),
				),
				// The restore action lives HERE, next to the problem it fixes —
				// the Automate panel's heartbeat button is in another view.
				h(
					"button",
					{
						type: "button",
						title: "Run all due scheduled tasks and objectives now — a fresh heartbeat restores these integrations' liveness.",
						onclick: () => runHeartbeat("#bureauHeartbeatOut"),
					},
					"Run heartbeat now",
				),
				h("span", { class: "status", id: "bureauHeartbeatOut" }),
			);
		}
	}
	fill(
		"#agentList",
		agents.length
			? agents.map((a) =>
				h(
					"li",
					{},
					h("strong", {}, a.id),
					` [${a.role}/${a.platform}${a.machine ? "@" + a.machine : ""}] `,
					a.stale
						? h(
								"strong",
								{
									class: "warning",
									title: "This integration stopped sending heartbeats — it has been silent since the date shown. Press Heartbeat to restore it.",
								},
								`DISCONNECTED since ${String(a.lastSeen || "unknown").slice(0, 10)}`,
							)
						: "",
					h(
							"button",
							{
								onclick: async () => {
									try {
										await api(`/api/agents/${a.id}/heartbeat`, {
											method: "POST",
											body: "{}",
										});
										loadMessages();
									} catch (err) {
										showBanner(err.message);
									}
								},
								title: "Refresh this agent's heartbeat so it does not go stale",
							},
							"Heartbeat",
						),
					h(
						"button",
						{
							onclick: removeAgent(a.id),
							title: "Remove this agent from the registry entirely",
						},
						"×",
					),
					),
				)
			: [h("li", { class: "empty-state" }, "No agents registered yet \u2014 agent identities appear here when a workspace is created or a key is issued for a layer.")],
	);
	const channels = await api("/api/channels");
	fill(
		"#channelList",
		channels.length
			? channels.map((c) =>
					h(
						"li",
						{},
						h(
							"button",
							{
								onclick: async () => {
									const me2 = loadMe();
									const history = await api(
										"/api/channels/" + c.id + "/messages",
										{ headers: me2 ? { "x-agent-id": me2.agent.id } : {} },
									);
									fill(
										"#msgInbox",
										history.map((m) =>
											h("li", {}, h("strong", {}, m.sender), ": ", m.body),
										),
									);
									$("#msgChannel").value = c.id;
								},
								title:
									"Load this channel's history (observation rules enforced server-side)",
							},
							h("strong", {}, c.name),
						),
						` (${c.id}) members: ${c.members.join(", ")} `,
						h(
							"button",
							{
								onclick: async () => {
									const me2 = loadMe();
									if (!me2) {
										// Alert-to-inline conversion (2026-12-08): a gate that only speaks
										// through a modal is invisible to automation and blocks the thread.
										showBanner("Register this device first.", "warn");
										return;
									}
									try {
										await api(`/api/channels/${c.id}/join`, {
											method: "POST",
											body: JSON.stringify({ agentId: me2.agent.id }),
										});
										loadMessages();
									} catch (err) {
										showBanner(err.message);
									}
								},
								title: "Add this device's agent to this channel",
							},
							"Join",
						),
						h(
							"button",
							{
								onclick: removeChannel(c.id),
								title: "Remove this channel entirely - members lose history access",
							},
							"×",
						),
					),
				)
			: [h("li", {}, "No channels yet.")],
	);
	if (me) {
		const inbox = await api("/api/messages/inbox?observe=true", {
			headers: { "x-agent-id": me.agent.id },
		});
		fill(
			"#msgInbox",
			inbox
				.slice(-12)
				.map((m) =>
					h(
						"li",
						{},
						h("strong", {}, m.sender),
						` -> ${m.channelId || m.to}: `,
						m.body,
					),
				),
		);
	}
}
$("#agentForm").onsubmit = async (e) => {
	e.preventDefault();
	let out;
	try {
		out = await api("/api/agents/register", {
			method: "POST",
			body: JSON.stringify({
				id: $("#agentId").value,
				platform: $("#agentPlatform").value || "web",
				role: "worker",
				generateKey: true,
			}),
		});
	} catch (err) {
		// Never clobber the identity on failure; name the failure instead.
		showBanner(`Register device failed: ${String(err?.message || err)}`);
		return;
	}
	AA_STORE.setItem("angelagent-agent", JSON.stringify(out));
	loadMessages();
};
$("#coordBtn").onclick = async () => {
	const me = loadMe();
	try {
		await api("/api/channels/coordinator", {
			method: "POST",
			body: JSON.stringify({ coordinatorId: me?.agent?.id || null }),
		});
	} catch (err) {
		showBanner(`Coordinator claim failed: ${String(err?.message || err)}`);
		inlineFail("#channelList", "Coordinator claim", err);
		return;
	}
	loadMessages();
};
$("#chanForm").onsubmit = async (e) => {
	e.preventDefault();
	const me = loadMe();
	if (!me) {
		// Was an alert() - invisible to anything but a human eye and it blocks
		// the page (Bobbi CDP probe 2026-12-06). Banner + inline instead.
		showBanner(
			"Register this device first (it becomes the channel creator).",
			"warn",
		);
		$("#channelList").textContent =
			"Register this device first - it becomes the channel creator.";
		return;
	}
	try {
		await api("/api/channels", {
			method: "POST",
			body: JSON.stringify({
				name: $("#chanName").value,
				createdBy: me.agent.id,
			}),
		});
		$("#chanName").value = "";
		loadMessages();
	} catch (err) {
		inlineFail("#channelList", "Create channel", err);
	}
};
$("#msgForm").onsubmit = async (e) => {
	e.preventDefault();
	const me = loadMe();
	if (!me)
		return showBanner("Register this device first.", "warn");
	const target = $("#msgChannel").value.trim();
	const envelope = target.startsWith("DM:")
		? {
				sender: me.agent.id,
				to: target.slice(3),
				channelId: "",
				ts: Date.now(),
				nonce: crypto.randomUUID(),
				body: $("#msgBody").value,
			}
		: {
				sender: me.agent.id,
				to: "",
				channelId: target,
				ts: Date.now(),
				nonce: crypto.randomUUID(),
				body: $("#msgBody").value,
			};
	try {
		envelope.signature = await signLocal(envelope);
		await api("/api/messages", {
			method: "POST",
			body: JSON.stringify(envelope),
		});
		$("#msgBody").value = "";
		loadMessages();
	} catch (err) {
		showBanner(err.message + " (Ed25519 signing needs a current Edge/Chrome)");
	}
};

// ---- Admin: system status, aggregates, audit --------------------------------
// Every backend capability surface in one place (health, kernel, sandbox,
// prompt, tools, meter) — read-only by design.
async function loadSystem() {
	// Honest loading state (audit P2): both admin chips load in this one
	// pass, so both claim "Loading..." only while the fetches run.
	$("#systemStatus").textContent = "Loading...";
	$("#aggregates").textContent = "Loading...";

	try {
		const [health, kernel, kernelTools, sandbox, prompt, tools, meter] =
			await Promise.all([
				api("/api/health"),
				api("/api/kernel"),
				api("/api/kernel/tools").catch(() => ({ tools: [] })),
				api("/api/sandbox"),
				api("/api/prompt"),
				api("/api/tools"),
				api("/api/meter"),
			]);
		const rows = [
			["Service", `${health.service} v${health.version} - ok: ${health.ok}`],
			[
				"Frontend bundle",
				// The Muse audit (2026-12-07) could not confirm which build a browser
				// actually received. This reads the angelagent-version meta tag so
				// the answer is visible without DevTools.
				`v${document.querySelector('meta[name="angelagent-version"]')?.content || "unknown"} (this bundle)`,
			],
			[
				"TormentNexus kernel",
				kernel.ok
					? `${kernel.service} v${kernel.version || "?"} at ${kernel.baseUrl}`
					: `unavailable at ${kernel.baseUrl} (${kernel.error || "down"}) - chat falls back to mock`,
			],
			[
				"Kernel MCP tools",
				kernelTools.tools?.length
					? `${kernelTools.tools.length} available (e.g. ${kernelTools.tools
							.slice(0, 5)
							.map((t) => t.name)
							.join(", ")})`
					: "none listed",
			],
			[
				"Sandbox VM",
				sandbox.available
					? "available"
					: `disabled (${sandbox.tech || "undecided"}) - ${sandbox.reason || ""}`,
			],
			["Sandbox contract", (sandbox.contract || []).join(", ")],
			[
				"Prompt stack",
				`v${prompt.version}: ` + prompt.layers.map((l) => l.name).join(" -> "),
			],
			[
				"Tools",
				tools.tools
					.map(
						(t) =>
							`${t.name}${t.approvalClass ? " [approval: " + t.approvalClass + "]" : ""}`,
					)
					.join(", "),
			],
			[
				"Model meter (recent)",
				meter.length
					? meter
							.slice(-5)
							.map((m) => `${m.provider} ok=${m.ok}`)
							.join("; ")
					: "no calls yet",
			],
		];
		fill(
			"#systemStatus",
			h(
				"ul",
				{},
				rows.map((r) => h("li", {}, h("strong", {}, r[0] + ": "), r[1])),
			),
		);
		const agg = await api("/api/aggregates");
		fill(
			"#aggregates",
			h("ul", {}, [
				h("li", {}, `Sessions: ${agg.sessions} (${agg.sideChats} side chats)`),
				h(
					"li",
					{},
					`Approvals: ${agg.approvals.pending} pending / ${agg.approvals.approved} approved / ${agg.approvals.denied} denied`,
				),
				h(
					"li",
					{},
					`Tasks: ${agg.tasks.total} (${agg.tasks.objectives} objectives)`,
				),
				h(
					"li",
					{},
					`Usage: ${agg.usage.calls} calls, ${agg.usage.inputTokens} in / ${agg.usage.outputTokens} out tokens, ${agg.usage.errors} errors`,
				),
				h(
					"li",
					{},
					`Agents registered: ${agg.agents} - push subscriptions: ${agg.pushSubscriptions}`,
				),
			]),
		);
	} catch (e) {
		statusFail("#systemStatus", "System status", e);
		statusFail("#aggregates", "System aggregates", e);
	}
}
$("#auditBtn").onclick = async () => {
	try {
		const entries = await api("/api/audit?limit=50");
		fill(
			"#auditList",
			entries.length
				? entries.map((a) =>
						h(
							"li",
							{},
							h("strong", {}, a.action),
							` by ${a.actor} `,
							h("span", { class: "hint" }, a.ts),
							h("br"),
							h("span", { class: "hint" }, JSON.stringify(a.detail)),
						),
					)
				: [h("li", {}, "No audit entries.")],
		);
	} catch (err) {
		$("#auditList").textContent = "audit unavailable: " + err.message;
	}
};

// ---- Admin: composed-prompt download (transparency contract) ----------------
// Muse's runtime saves the composed system prompt and hands it over on
// request; the same affordance lands here so the owner can read exactly what
// the agent is running with. /api/prompt has always served the text — this is
// just the missing door. Silent-failure is banned: every outcome hits the
// status span.
$("#promptDownloadBtn").onclick = async () => {
	const out = $("#promptDownloadOut");
	const say = (msg) => {
		if (out) out.textContent = msg;
	};
	say("Composing\u2026");
	try {
		const prompt = await api("/api/prompt?role=owner");
		const text = prompt?.text || "";
		if (!text) {
			say("Composed prompt came back empty — nothing to download.");
			return;
		}
		const version = (prompt.version || "0").replace(/[^\w.-]+/g, "_");
		const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = h("a", {
			href: url,
			download: `composed-prompt-${version}.txt`,
		});
		document.body.append(a);
		a.click();
		a.remove();
		URL.revokeObjectURL(url);
		const layers = (prompt.layers || []).map((l) => l.name).join(" -> ");
		say(`Downloaded composed-prompt-${version}.txt (${prompt.layers?.length || 0} layers: ${layers}).`);
	} catch (err) {
		say("Download failed: " + (err?.message || err));
	}
};

// ---- Admin: tenants & provisioning ------------------------------------------
$("#tenantForm").onsubmit = async (e) => {
	e.preventDefault();
	try {
		const t = await api("/api/tenants", {
			method: "POST",
			body: JSON.stringify({
				id: $("#tenantId").value,
				brand: {
					displayName: $("#tenantBrand").value,
					primaryColor: $("#tenantColor").value || "#6d28d9",
					logoText: ($("#tenantBrand").value || "I").slice(0, 1),
				},
				provider: { kind: $("#tenantProvider").value },
			}),
		});
		$("#tenantOut").textContent = `created ${t.id} - open ?tenant=${t.id}`;
	} catch (err) {
		$("#tenantOut").textContent = err.message;
	}
};
$("#provisionBtn").onclick = async () => {
	if (!$("#hierarchyJson").value.trim()) {
		$("#provisionOut").textContent =
			"Paste the tenant hierarchy JSON first - nothing to provision yet.";
		return;
	}
	// Parse failures get a friendly validation message, not the engine's raw
	// "Unexpected token..." text (Muse audit 2026-12-07).
	let hierarchy;
	try {
		hierarchy = JSON.parse($("#hierarchyJson").value);
	} catch (err) {
		$("#provisionOut").textContent =
			`That is not valid JSON yet: ${String(err?.message || err)} — check for a stray comma, quote, or brace.`;
		return;
	}
	try {
		const out = await api("/api/tenants/provision", {
			method: "POST",
			body: JSON.stringify({ hierarchy }),
		});
		$("#provisionOut").textContent = `provisioned ${out.tenant.id} with ${out.agents.length} layer identities`;
		// R-4 (rehearsal finding): keys used to exist only in the network
		// response. Render the credentials-once capture panel here - same shape
		// as the signup flow, plus a vault-ready download for the operator.
		renderProvisionKeys(out);
	} catch (err) {
		$("#provisionOut").textContent = err.message;
	}
};

// Credentials-once panel (R-4). Keys are inserted as text nodes (the h()
// builder - no innerHTML anywhere), copy per layer, show-on-demand, and one
// JSON download so the operator can vault them without touching DevTools.
function renderProvisionKeys(out) {
	const box = $("#provisionKeys");
	if (!box) return;
	const agents = out.agents || [];
	const download = () => {
		const doc = {
			tenantId: out.tenant?.id || null,
			signinToken: out.tenant?.apiToken || null,
			exportedAt: new Date().toISOString(),
			warning: "Private keys are shown once and never stored server-side. Vault this file.",
			agents: agents.map((a) => ({
				agentId: a.agentId,
				layerId: a.layerId,
				publicKeyPem: a.publicKeyPem || null,
				privateKeyPem: a.privateKeyPem,
			})),
		};
		const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
		const a = h("a", {
			href: URL.createObjectURL(blob),
			download: `${out.tenant?.id || "tenant"}-agent-keys.json`,
		});
		a.click();
		URL.revokeObjectURL(a.href);
	};
	box.textContent = "";
	box.append(
		h("h3", { title: "These private keys exist only in this response - capture them now" }, "One-time agent keys — capture now"),
		h("p", { class: "warning" }, out.warning || "Agent private keys are returned once; store them with each agent/layer."),
		...(out.tenant?.apiToken
			? [
					h("h3", {}, "Sign-in token — the owner's console credential"),
					h("p", {}, "Sign in at unitedbeats.net with this token to open the workspace. Unlike the agent keys it is not one-time: it stays on the tenant and can be re-read in Admin → Billing while signed in."),
					h("ul", {}, h("li", {}, h("strong", {}, "sign-in token"), h("button", { type: "button", title: "Copy the sign-in token", onclick: () => navigator.clipboard?.writeText(out.tenant.apiToken) }, "Copy token"), h("details", {}, h("summary", {}, "Show token"), h("pre", {}, out.tenant.apiToken)))),
				]
			: []),
		h(
			"div",
			{ class: "row" },
			h("button", {
				type: "button",
				title: "Download every key as one JSON file for your vault or password manager (shown once - the server cannot recover them)",
				onclick: download,
			}, "Download all keys (.json)"),
		),
		h(
			"ul",
			{},
			...agents.map((a) =>
				h(
					"li",
					{},
					h("strong", {}, `${a.layerId || "layer"} · ${a.agentId}`),
					h("button", {
						type: "button",
						title: "Copy this layer's private key to your clipboard (shown once)",
						onclick: () => navigator.clipboard?.writeText(a.privateKeyPem),
					}, "Copy key"),
					h("button", {
						type: "button",
						title: "Store this key in THIS browser's key-custody vault (AA_STORE — the key never touches the server)",
						onclick: (e) => {
							custodyPut(out.tenant?.id || null, a.agentId, a.privateKeyPem, { layerId: a.layerId });
							e.target.textContent = "✓ in custody";
						},
					}, "Save to custody"),
					h("details", {}, h("summary", {}, "Show key"), h("pre", {}, a.privateKeyPem)),
				),
			),
		),
	);
}

// ---- Admin: tenant inventory + teardown (R-3) -------------------------------
// Teardown is irreversible, so the UI mirrors the server's exact-match
// discipline: the operator must type the tenant id itself before the DELETE
// goes out. Results (purged counts) render inline instead of a bare alert.
$("#loadTenantsBtn")?.addEventListener("click", loadTenants);
async function loadTenants() {
	const out = $("#tenantListOut");
	try {
		const res = await api("/api/tenants");
		const rows = res.tenants || [];
		out.textContent = rows.length
			? `${rows.length} tenant${rows.length === 1 ? "" : "s"}`
			: "No tenants yet.";
		fill(
			"#tenantList",
			rows.map((t) =>
				h(
					"li",
					{},
					h(
						"div",
						{ class: "row" },
						h("strong", { title: `Created ${t.createdAt || "unknown"}` }, t.id),
						h("span", {}, ` ${t.displayName} · ${t.providerKind}`),
						h(
							"span",
							{ title: "Sessions, agents and memory facts owned by this tenant" },
							` · ${t.counts.sessions} sessions · ${t.counts.agents} agents · ${t.counts.facts} facts`,
						),
						h(
							"button",
							{
								type: "button",
								title: `Irreversibly delete tenant ${t.id} and ALL its data (sessions, memory, keys, audit). You will be asked to type the exact id.`,
								onclick: (e) => teardownTenant(t, e.target.closest("li")),
							},
							"Teardown…",
						),
					),
					h("span", { class: "status" }),
				),
			),
		);
	} catch (err) {
		// Named failure like every other surface ("X failed: ..."): this bare
		// err.message was the one un-prefixed failure line in the app (Muse
		// audit 2026-12-07).
		out.textContent = `Load tenants failed: ${err.message}`;
	}
}
async function teardownTenant(t, li) {
	// Typed confirmation: paste/typos must fail, exactly like the API guard.
	const typed = window.prompt(
		`TEARDOWN IS IRREVERSIBLE.\n\nDeleting "${t.id}" removes its sessions, memory facts, agent keys, audit history and workspace files.\n\nType the exact tenant id to confirm:`,
		"",
	);
	if (typed === null) return; // cancelled
	const status = li?.querySelector(".status");
	try {
		const res = await api(`/api/tenants/${encodeURIComponent(t.id)}?confirm=${encodeURIComponent(typed)}`, {
			method: "DELETE",
		});
		const p = res.purged || {};
		const summary = Object.entries(p)
			.filter(([, n]) => n > 0)
			.map(([k, n]) => `${n} ${k}`)
			.join(", ");
		if (status) status.textContent = `deleted — purged ${summary || "nothing"}`;
		// Refresh the inventory so the row disappears instead of lingering.
		setTimeout(loadTenants, 600);
	} catch (err) {
		// 400 (confirm mismatch), 403 (deny-because-scoped), 404 - all inline.
		if (status) status.textContent = `teardown refused: ${err.message}`;
	}
}

// ---- R-5: work accounts (section 12.3 service-account-address capture) ----
// The capture surface the rehearsal recorded missing ("no service-account-
// address capture field"). Sanctioned automations (Yvonne/Frank-style spans:
// intake + billing + scheduling) act AS these addresses; the session mint
// (POST /api/session) refuses unknown addresses (fail closed) and rides the
// section 12.3 #5 account-binding semantics for paired installs.
async function loadWorkAccounts() {
  const out = $("#workAccountList");
  if (!out) return;
  try {
    const data = await api("/api/work-accounts");
    out.textContent = "";
    if (!data.accounts.length) {
      out.append(h("p", { class: "sub" }, "No work accounts captured yet — capture the service-account addresses your sanctioned automations act AS."));
      return;
    }
    out.append(
      h("ul", {}, ...data.accounts.map((a) =>
        h("li", {},
          h("strong", {}, a.address),
          a.span ? ` [${a.span}]` : "",
          a.agentId ? ` -> ${a.agentId}` : "",
          h("button", {
            title: "Mint a work-account session for this address (POST /api/session) — what a sanctioned automation does at start-of-shift",
            onclick: async (e) => {
              try {
                const r = await api("/api/session", { method: "POST", body: JSON.stringify({ address: a.address }) });
                e.target.textContent = `session ${r.session.id.slice(0, 8)}…`;
                loadWorkAccounts();
              } catch (err) { showBanner(err.message); }
            },
          }, "Mint session"),
          h("button", {
            title: "Remove this work account from the registry (sessions already minted stay in the audit trail)",
            onclick: async () => {
              try {
                await api(`/api/work-accounts?address=${encodeURIComponent(a.address)}`, { method: "DELETE" });
                loadWorkAccounts();
              } catch (err) { showBanner(err.message); }
            },
          }, "Remove"),
        ),
      )),
      data.sessions.length
        ? h("details", {},
            h("summary", {}, `Minted sessions (${data.sessions.length})`),
            h("ul", {}, ...data.sessions.map((s) =>
              h("li", {}, `${s.id.slice(0, 8)}… AS ${s.address}${s.agentId ? ` (${s.agentId})` : ""} via ${s.via}, expires ${String(s.expiresAt).slice(0, 16).replace("T", " ")}`),
            )),
          )
        : null,
    );
  } catch (err) {
    out.textContent = "work accounts unavailable: " + err.message;
  }
}
$("#workAccountAddBtn").onclick = async () => {
  const out = $("#workAccountOut");
  const address = ($("#workAccountAddress").value || "").trim();
  if (!address) { out.textContent = "Type the service-account address first."; return; }
  try {
    await api("/api/work-accounts", {
      method: "POST",
      body: JSON.stringify({
        address,
        span: ($("#workAccountSpan").value || "").trim(),
        agentId: ($("#workAccountAgent").value || "").trim() || null,
      }),
    });
    out.textContent = `captured ${address}`;
    $("#workAccountAddress").value = "";
    loadWorkAccounts();
  } catch (err) {
    out.textContent = "capture refused: " + err.message;
  }
};
window.addEventListener("DOMContentLoaded", loadWorkAccounts);

// ---- R-6: stakeholder import (the section 12.3 existing-circle step) ----
// Reconciles the business's existing circle of clients/partners/contacts into
// the tenant at onboarding (the rehearsal gap: "no existing-stakeholder-import
// step"). Paste CSV rows -> import; re-imports reconcile (safe to re-run).
async function loadStakeholders() {
  const out = $("#stakeholderList");
  if (!out) return;
  try {
    const data = await api("/api/stakeholders");
    out.textContent = "";
    if (!data.stakeholders.length) {
      out.append(h("p", { class: "sub" }, "No stakeholders yet — paste the business's existing circle (CSV: name,email,phone,role) above to reconcile it in."));
      return;
    }
    out.append(
      h("details", { open: true },
        h("summary", {}, `Stakeholders (${data.stakeholders.length})`),
        h("ul", {}, ...data.stakeholders.map((s) =>
          h("li", {},
            h("strong", {}, s.name),
            s.email ? ` · ${s.email}` : "",
            s.phone ? ` · ${s.phone}` : "",
            s.role ? ` [${s.role}]` : "",
            s.reconcileCount ? ` (reconciled ${s.reconcileCount}x)` : "",
            h("button", {
              title: "Remove this stakeholder from the registry (the audit trail keeps the record)",
              onclick: async () => {
                try {
                  await api(`/api/stakeholders?id=${encodeURIComponent(s.id)}`, { method: "DELETE" });
                  loadStakeholders();
                } catch (err) { showBanner(err.message); }
              },
            }, "Remove"),
          ),
        )),
      ),
    );
  } catch (err) {
    out.textContent = "stakeholders unavailable: " + err.message;
  }
}
$("#stakeholderImportBtn").onclick = async () => {
  const out = $("#stakeholderOut");
  const text = ($("#stakeholderCsv").value || "").trim();
  if (!text) { out.textContent = "Paste CSV rows first (name,email,phone,role)."; return; }
  try {
    const r = await api("/api/stakeholders/import", {
      method: "POST",
      body: JSON.stringify({ text, source: ($("#stakeholderSource").value || "").trim() }),
    });
    out.textContent = `added ${r.added} · reconciled ${r.reconciled} · rejected ${r.rejected}`;
    if (r.rejected && r.rejectedRows?.length) {
      out.textContent += ` (first: row ${r.rejectedRows[0].row} — ${r.rejectedRows[0].reason})`;
    }
    $("#stakeholderCsv").value = "";
    loadStakeholders();
  } catch (err) {
    out.textContent = "import refused: " + err.message;
  }
};
window.addEventListener("DOMContentLoaded", loadStakeholders);

// ---- R-4: agent-key custody vault (browser-side only; keys never touch the server) ----
// The one-time capture gap ("no place to PUT the keys"): provisioned private
// keys live in THIS browser's AA_STORE so a reload doesn't lose them.
// The security posture that makes the feature acceptable (pinned by
// tests/key-custody.test.js):
//   - storage is namespaced per tenant+agent: angelagent:keycustody:<tenant>:<agent>,
//   - this module makes NO server calls at all (the server keeps public
//     halves by design; a private key must never ride an outbound request),
//   - export is a client-side Blob download; import is a pasted-PEM recovery.
const CUSTODY_PREFIX = "angelagent:keycustody:";
const custodyKey = (tenantId, agentId) =>
	`${CUSTODY_PREFIX}${tenantId || "unknown"}:${agentId}`;
function custodyPut(tenantId, agentId, privateKeyPem, extra = {}) {
	AA_STORE.setItem(custodyKey(tenantId, agentId), JSON.stringify({
		tenantId: tenantId || null,
		agentId,
		privateKeyPem,
		savedAt: new Date().toISOString(),
		...extra,
	}));
	renderCustodyList();
}
function custodyList() {
	const out = [];
	for (let i = 0; i < AA_STORE.length; i++) {
		const k = AA_STORE.key(i);
		if (k && k.startsWith(CUSTODY_PREFIX)) {
			try {
				out.push(JSON.parse(AA_STORE.getItem(k)));
			} catch { /* skip corrupt rows rather than lose the whole vault */ }
		}
	}
	return out.sort((a, b) => String(a.agentId).localeCompare(String(b.agentId)));
}
function custodyRemove(tenantId, agentId) {
	AA_STORE.removeItem(custodyKey(tenantId, agentId));
	renderCustodyList();
}
function custodyExport() {
	const rows = custodyList();
	const blob = new Blob(
		[
			JSON.stringify(
				{
					exportedAt: new Date().toISOString(),
					warning: "Private keys - vault this file. It never touched the server.",
					agents: rows,
				},
				null,
				2,
			),
		],
		{ type: "application/json" },
	);
	const a = h("a", {
		href: URL.createObjectURL(blob),
		download: `key-custody-${new Date().toISOString().slice(0, 10)}.json`,
	});
	a.click();
	URL.revokeObjectURL(a.href);
}
function renderCustodyList() {
	const box = $("#keyCustodyList");
	if (!box) return;
	const rows = custodyList();
	box.textContent = "";
	if (!rows.length) {
		box.append(
			h(
				"p",
				{ class: "sub" },
				"No keys in custody yet — press \"Save to custody\" on a one-time key above, or import a saved key below.",
			),
		);
		return;
	}
	box.append(
		h(
			"div",
			{ class: "row" },
			h(
				"button",
				{
					type: "button",
					title: "Download the whole custody vault as a JSON file (client-side only — nothing is sent anywhere)",
					onclick: custodyExport,
				},
				"Export custody (.json)",
			),
		),
		h(
			"ul",
			{},
			...rows.map((r) =>
				h(
					"li",
					{},
					h("strong", {}, `${r.agentId}`),
					r.tenantId ? ` · ${r.tenantId}` : "",
					` · saved ${String(r.savedAt || "").slice(0, 10)}`,
					h(
						"button",
						{
							type: "button",
							title: "Remove this key from this browser's custody vault",
							onclick: () => custodyRemove(r.tenantId, r.agentId),
						},
						"Remove",
					),
				),
			),
		),
	);
}
$("#custodyImportBtn").onclick = () => {
	const out = $("#custodyImportOut");
	const tenantId = ($("#custodyImportTenant").value || "").trim();
	const agentId = ($("#custodyImportAgent").value || "").trim();
	const pem = ($("#custodyImportPem").value || "").trim();
	if (!agentId || !pem) {
		out.textContent = "Agent id and a pasted key are both required.";
		return;
	}
	custodyPut(tenantId, agentId, pem, { imported: true });
	out.textContent = "✓ in custody — recovered into this browser.";
	$("#custodyImportPem").value = "";
};
renderCustodyList();

// ---- Admin: whitelabel identity (brand / persona / roles) -------------------
// A2 admin CRUD: each section saves independently and reports server-side
// validation inline (the API is fail-closed and returns the exact error list).
function wlRoleRow(name = "", role = { persona: "", tools: [] }) {
	const nameIn = h("input", {
		placeholder: "role id (e.g. intake)",
		size: "14",
		value: name,
		title: "Role id used in the hierarchy and tool scoping",
	});
	const personaIn = h("input", {
		placeholder: "role persona",
		size: "36",
		value: role.persona || "",
		title: "What this role's agents are - layered into the system prompt",
	});
	const toolsIn = h("input", {
		placeholder: "tools (comma-separated, or *)",
		size: "28",
		value: (role.tools || []).join(", "),
		title: "Explicit tool allowlist for this role - * grants everything",
	});
	return h(
		"li",
		{},
		h(
			"div",
			{ class: "row" },
			nameIn,
			personaIn,
			toolsIn,
			h(
				"button",
				{
					onclick: (e) => {
						// F5: a bare .remove() was a one-click draft mutation with
						// zero confirmation — accidental Remove plus a later Save
						// roles silently dropped a live role. Removal stays local
						// until Save, but it now asks and reports itself.
						const li = e.target.closest("li");
						const name = nameIn.value.trim() || "(unnamed row)";
						if (
							!confirm(
								`Remove the role row "${name}" from this draft?\n\nIt is NOT saved yet. Click Save roles to persist the removal; Cancel keeps the row.`,
							)
						)
							return;
						li.remove();
						$("#wlStatus").textContent =
							`Role "${name}" removed from the draft (not saved yet) — click Save roles to persist.`;
						showBanner(
							`Role "${name}" removed from the draft — Save roles to persist.`,
							"info",
						);
					},
					title: "Remove this role row from the DRAFT (asks first; takes effect on the server only when you Save roles)",
				},
				"Remove",
			),
		),
	);
}
async function loadWhitelabel() {
	try {
		const [brand, persona, roles, ui] = await Promise.all([
			api("/api/tenant/brand"),
			api("/api/tenant/persona"),
			api("/api/tenant/roles"),
			api("/api/tenant/uiMode"),
		]);
		$("#wlDisplayName").value = brand.brand?.displayName || "";
		$("#wlColor").value = brand.brand?.primaryColor || "";
		$("#wlLogo").value = brand.brand?.logoText || "";
		$("#wlPersona").value = persona.persona || "";
		$("#wlUiMode").value = ui.uiMode || "parity";
		fill(
			"#wlRoles",
			Object.entries(roles.roles || {}).map(([name, role]) =>
				wlRoleRow(name, role),
			),
		);
	} catch (e) {
		$("#wlStatus").textContent = "load failed: " + e.message;
	}
}
$("#wlBrandForm").onsubmit = async (e) => {
	e.preventDefault();
	try {
		await api("/api/tenant/brand", {
			method: "PUT",
			body: JSON.stringify({
				brand: {
					displayName: $("#wlDisplayName").value.trim(),
					primaryColor: $("#wlColor").value.trim() || "#6d28d9",
					logoText: $("#wlLogo").value.trim() || "A",
				},
			}),
		});
		// The form hosts one Save button but the API stores sections
		// independently - persist the interface-mode pin alongside the brand
		// and report both halves honestly (a brand save must never silently
		// drop the mode the user just picked).
		const uiSaved = await api("/api/tenant/uiMode", {
			method: "PUT",
			body: JSON.stringify({ uiMode: $("#wlUiMode").value }),
		}).then(() => true).catch(() => false);
		$("#wlStatus").textContent = uiSaved
			? "brand + interface mode saved"
			: "brand saved, interface mode REJECTED (kept old mode)";
		showBanner($("#wlStatus").textContent, uiSaved ? "info" : "warn");
		loadTenant(); // header branding + tenant mode pin update immediately
	} catch (err) {
		$("#wlStatus").textContent = "brand rejected: " + err.message;
		showBanner($("#wlStatus").textContent);
	}
};
$("#wlPersonaSave").onclick = async () => {
	try {
		await api("/api/tenant/persona", {
			method: "PUT",
			body: JSON.stringify({ persona: $("#wlPersona").value }),
		});
		$("#wlStatus").textContent = "persona saved";
		showBanner("persona saved", "info");
	} catch (err) {
		$("#wlStatus").textContent = "persona rejected: " + err.message;
		showBanner($("#wlStatus").textContent);
	}
};
$("#wlAddRole").onclick = () => {
	// F4: a bare DOM append was a silent click to the signed-out probe (and to
	// anyone watching the page). The new row is empty, so say what happened and
	// what the next step is — the fill-then-Save model is not self-evident.
	$("#wlRoles").append(wlRoleRow());
	$("#wlStatus").textContent =
		"Role row added (draft only) — fill it in, then Save roles.";
	showBanner("Role row added (draft only) — fill it in, then Save roles.", "info");
};
$("#wlRolesSave").onclick = async () => {
	const roles = {};
	for (const li of document.querySelectorAll("#wlRoles > li")) {
		const [nameIn, personaIn, toolsIn] = li.querySelectorAll("input");
		const name = nameIn.value.trim();
		if (!name) continue;
		roles[name] = {
			persona: personaIn.value,
			tools: toolsIn.value
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean),
		};
	}
	try {
		await api("/api/tenant/roles", {
			method: "PUT",
			body: JSON.stringify({ roles }),
		});
		$("#wlStatus").textContent = "roles saved";
		showBanner("roles saved", "info");
		loadWhitelabel();
	} catch (err) {
		$("#wlStatus").textContent = "roles rejected: " + err.message;
		showBanner($("#wlStatus").textContent);
	}
};

// ---- Admin: workspace config, flow rules, manifest ---------------------------
let wsCurrentFile = null;
async function loadConfig() {
	const files = await api("/api/workspace/files");
	fill(
		"#wsFiles",
		files.map((f) =>
			h(
				"li",
				{},
				h(
					"button",
					{
						onclick: async () => {
							wsCurrentFile = f;
							const data = await api(
								"/api/workspace/file/" + encodeURIComponent(f),
							);
							$("#wsEditor").value = data.content;
							$("#wsStatus").textContent = f;
						},
						title: `Load ${f} into the editor`,
					},
					f,
				),
			),
		),
	);
	const flow = await api("/api/flow-rules");
	fill(
		"#flowRules",
		flow.rules.map((r) =>
			h(
				"li",
				{},
				h("strong", {}, r.topic),
				` [${r.visibility}] - ${r.description}`,
			),
		),
	);
	$("#flowEditor").value = JSON.stringify(flow.rules, null, 2);
	$("#gwToken").value = AA_STORE.getItem("angelagent-gateway-token") || "";
	$("#cfgTenant").value = TENANT;
	const conns = await api("/api/connectors");
	fill(
		"#connectors",
		conns.length
			? conns.map((c) => {
					const connOut = h("pre", {
						class: "out",
						title: "Tool inventory and call results appear here",
					});
					const toolIn = h("input", {
						placeholder: "tool name",
						size: "18",
						title:
							"Exact MCP tool name to invoke (see the Tools button for the live inventory)",
					});
					const argsIn = h("input", {
						placeholder: 'JSON arguments, e.g. {"a": 1}',
						size: "30",
						title:
							"Arguments object passed to the tool as MCP JSON - must be valid JSON",
					});
					return h(
						"li",
						{},
						h("strong", {}, c.name),
						` ${c.url || c.command || ""} ${c.credentialsRef ? "[" + c.credentialsRef + "]" : ""} ${c.lastProbe ? "probe ok=" + c.lastProbe.ok : ""} `,
						h(
							"button",
							{
								onclick: async () => {
									await api(`/api/connectors/${c.name}/test`, {
										method: "POST",
										body: "{}",
									});
									loadConfig();
								},
								title:
									"Probe the connector: HTTP reachability for generic connectors, a full MCP handshake (initialize + tools/list) for mcp-stdio/mcp-http kinds",
							},
							"Test",
						),
						h(
							"button",
							{
								onclick: async () => {
									try {
										const r = await api(`/api/connectors/${c.name}/tools`);
										connOut.textContent = r.tools
											.map(
												(t) =>
													`${t.name}: ${t.description || "(no description)"}`,
											)
											.join("\n");
									} catch (err) {
										connOut.textContent = "tools unavailable: " + err.message;
									}
								},
								title:
									"Live MCP tools/list through a fresh handshake with the external server",
							},
							"Tools",
						),
						confirmButton(
							"Delete",
							async () => {
								await api(`/api/connectors/${c.name}`, { method: "DELETE" });
								loadConfig();
							},
							{
								title:
									"Remove this connector registration (stored credentials live in the vault, not here) - click twice to confirm",
								dangerLabel: "Yes, delete",
							},
						),
						h(
							"div",
							{ class: "row" },
							toolIn,
							argsIn,
							h(
								"button",
								{
									onclick: async () => {
										try {
											const args = argsIn.value.trim()
												? JSON.parse(argsIn.value)
												: {};
											const r = await api(`/api/connectors/${c.name}/call`, {
												method: "POST",
												body: JSON.stringify({
													tool: toolIn.value.trim(),
													arguments: args,
												}),
											});
											connOut.textContent = JSON.stringify(r.result, null, 2);
										} catch (err) {
											connOut.textContent = "call failed: " + err.message;
										}
									},
									title:
										"Call the tool on the external MCP server (owner-driven: clicking Call is the deliberate human action; agent-initiated calls route through approvals)",
								},
								"Call",
							),
						),
						connOut,
					);
				})
			: [h("li", {}, "No connectors.")],
	);
}
$("#flowSave").onclick = async () => {
	if (!$("#flowEditor").value.trim()) {
		$("#flowStatus").textContent =
			"Paste the flow-rules JSON first - nothing to save yet.";
		return;
	}
	try {
		const rules = JSON.parse($("#flowEditor").value);
		await api("/api/flow-rules", {
			method: "PUT",
			body: JSON.stringify({
				rules,
				notifyEmployees: $("#flowNotify").checked,
			}),
		});
		$("#flowStatus").textContent = "saved";
		loadConfig();
	} catch (err) {
		$("#flowStatus").textContent = err.message;
	}
};
$("#manifestBtn").onclick = async () => {
	const scope = $("#manifestScope").value.trim() || "owner";
	let out;
	try {
		out = await api(
			"/api/workspace/manifest?scope=" + encodeURIComponent(scope),
		);
	} catch (err) {
		inlineFail("#manifestOut", "Preview scope", err);
		return;
	}
	$("#manifestOut").textContent = JSON.stringify(out, null, 2);
};
$("#gwSave").onclick = async () => {
	const v = $("#gwToken").value.trim();
	if (v) AA_STORE.setItem("angelagent-gateway-token", v);
	else AA_STORE.removeItem("angelagent-gateway-token");
	if (!v) {
		showBanner("Gateway token cleared.", "info");
		return;
	}
	// Validate before claiming success (rehearsal R-2: a garbage token used to
	// "save" with a success toast while the workspace stayed gated - the very
	// first thing a customer does lied to them). Bare /api/tenant distinguishes
	// cleanly: 401 = token rejected; anything else (200/400 tenant-required) =
	// the auth gate accepted the token.
	try {
		const probe = await fetch("/api/tenant", {
			headers: { Authorization: "Bearer " + v },
		});
		if (probe.status === 401) {
			showBanner(
				"Token saved, but the server REJECTED it. Double-check the value - the workspace stays gated until the token is valid.",
			);
		} else {
			showBanner("Gateway token accepted - workspace unlocked.", "info");
		}
	} catch {
		// Server unreachable: be honest that we could not verify rather than
		// claiming either outcome (no silent fallbacks).
		showBanner(
			"Gateway token saved for this browser (could not verify - server unreachable).",
			"warn",
		);
	}
};
function doTenantSwitch(v) {
	AA_STORE.setItem("angelagent-tenant", v);
	// Reflect the choice in the URL too (?tenant= links stay shareable), then
	// reload so branding, sessions, memory and prompts all re-resolve. This is
	// a same-document history update + reload - no navigation target to
	// redirect to at all (open-redirect surface: none by construction).
	try {
		const qs = new URLSearchParams(location.search);
		qs.set("tenant", v);
		history.replaceState(null, "", `${location.pathname}?${qs.toString()}`);
	} catch {
		/* keep the current URL; the reload below still applies the switch */
	}
	location.reload();
}
$("#tenantSave").onclick = () => {
	// Empty input must NOT silently fall through to "demo" (audit B1: a bare
	// click yanked the dashboard to ?tenant=demo with no user intent). Fail
	// loud and leave state untouched - same alert pattern as #gwSave. Typing
	// "demo" is how you ask for demo; absence of input is not consent.
	const raw = $("#cfgTenant").value.trim();
	if (!raw) {
		showBanner("Enter a tenant id to switch to (e.g. unitedbeats).", "warn");
		return;
	}
	// Unsent-draft guard (audit P2): the switch reloads, which silently ate a
	// composed-but-unsent message. Confirm INLINE first - no modal confirm():
	// dialogs block CDP/automated browsers (the reason approvals use the
	// confirmButton pattern). The bar arms on first click; "Stay here" or a
	// confirmed switch disarms it.
	const draft = ($("#input")?.value || "").trim();
	const bar = $("#tenantSwitchConfirm");
	if (draft && bar && !bar.dataset.armed) {
		bar.dataset.armed = "1";
		bar.textContent = `⚠ Switching tenants discards your unsent draft (${draft.length} chars). `;
		const go = document.createElement("button");
		go.type = "button";
		go.textContent = "Switch anyway";
		go.title = "Proceed with the tenant switch and discard the unsent draft";
		go.onclick = () => {
			bar.textContent = "";
			delete bar.dataset.armed;
			doTenantSwitch(raw);
		};
		const stay = document.createElement("button");
		stay.type = "button";
		stay.textContent = "Stay here";
		stay.title = "Cancel the switch and keep your draft";
		stay.onclick = () => {
			bar.textContent = "";
			delete bar.dataset.armed;
		};
		bar.append(go, stay);
		return;
	}
	if (bar) {
		bar.textContent = "";
		delete bar.dataset.armed;
	}
	doTenantSwitch(raw);
};
$("#wsSave").onclick = async () => {
	if (!wsCurrentFile) {
		$("#wsStatus").textContent = "Select a workspace file first.";
		return;
	}
	try {
		await api("/api/workspace/file/" + encodeURIComponent(wsCurrentFile), {
			method: "PUT",
			body: JSON.stringify({ content: $("#wsEditor").value }),
		});
	} catch (err) {
		$("#wsStatus").textContent = `save failed: ${err.message}`;
		return;
	}
	$("#wsStatus").textContent = `saved ${wsCurrentFile}`;
};
$("#connForm").onsubmit = async (e) => {
	e.preventDefault();
	try {
		const kind = $("#connKind").value;
		// Payload shape follows the transport: stdio MCP servers carry a command
		// + args (spawned directly, scrubbed env); http kinds carry a URL.
		const payload = {
			name: $("#connName").value,
			kind,
			credentialsRef: $("#connRef").value || undefined,
		};
		if (kind === "mcp-stdio") {
			payload.command = $("#connCommand").value.trim();
			payload.args = $("#connArgs")
				.value.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
		} else {
			payload.url = $("#connUrl").value.trim();
		}
		await api("/api/connectors", {
			method: "POST",
			body: JSON.stringify(payload),
		});
		$("#connName").value = "";
		$("#connUrl").value = "";
		$("#connCommand").value = "";
		$("#connArgs").value = "";
		$("#connRef").value = "";
		loadConfig();
	} catch (err) {
		showBanner(`Add connector failed: ${String(err?.message || err)}`);
	}
};

// ---- Admin: export/import ----------------------------------------------------
$("#exportBtn").onclick = async () => {
	let bundle;
	try {
		bundle = await api("/api/export");
	} catch (err) {
		inlineFail("#exportOut", "Export", err);
		return;
	}
	const blob = new Blob([JSON.stringify(bundle, null, 2)], {
		type: "application/json",
	});
	const a = document.createElement("a");
	a.href = URL.createObjectURL(blob);
	a.download = `angelagent-export-${bundle.tenant.id}.json`;
	a.click();
	URL.revokeObjectURL(a.href);
	$("#exportOut").textContent =
		`exported tenant ${bundle.tenant.id} v${bundle.version}`;
};
$("#importFile").onchange = async (e) => {
	const file = e.target.files[0];
	if (!file) return;
	try {
		const bundle = JSON.parse(await file.text());
		const out = await api("/api/export/import", {
			method: "POST",
			body: JSON.stringify(bundle),
		});
		$("#exportOut").textContent = "imported: " + JSON.stringify(out.imported);
	} catch (err) {
		$("#exportOut").textContent = err.message;
	}
};

// ---- Admin: Web Push ---------------------------------------------------------
function urlB64ToUint8(base64) {
	const raw = atob(
		base64
			.replace(/-/g, "+")
			.replace(/_/g, "/")
			.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "="),
	);
	return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
$("#pushBtn")?.addEventListener("click", async () => {
	// F4: requestPermission() can sit on a browser prompt (or hang headless)
	// with zero DOM feedback — the probe and a real user both saw a dead click.
	// Speak first, then speak again on every outcome.
	const say = (msg) => {
		$("#pushStatus").textContent = msg;
		showBanner(msg, "info");
	};
	say("Requesting notification permission on this device…");
	try {
		if (typeof Notification === "undefined" || !Notification.requestPermission) {
			say("push failed: this browser has no Notification API (use a normal window, not an in-app webview without push).");
			return;
		}
		const permission = await Notification.requestPermission();
		if (permission !== "granted") {
			say("permission not granted — push stays off on this device. Allow notifications for this site in the browser's site settings, then try again.");
			return;
		}
		const reg = await navigator.serviceWorker.ready;
		const { publicKey } = await api("/api/push/vapid");
		const sub = await reg.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: urlB64ToUint8(publicKey),
		});
		await api("/api/push/subscribe", {
			method: "POST",
			body: JSON.stringify(sub),
		});
		say("push enabled on this device");
	} catch (err) {
		say("push failed: " + err.message);
	}
});
$("#pushTestBtn")?.addEventListener("click", async () => {
	let out;
	try {
		out = await api("/api/push/test", { method: "POST", body: "{}" });
	} catch (err) {
		$("#pushStatus").textContent = "test push failed: " + err.message;
		return;
	}
	$("#pushStatus").textContent =
		`test push: sent=${out.sent} failed=${out.failed} subs=${out.subscriptions}`;
});
$("#pushUnsubBtn")?.addEventListener("click", async () => {
	try {
		const reg = await navigator.serviceWorker.ready;
		const sub = await reg.pushManager.getSubscription();
		if (sub) {
			await api("/api/push/unsubscribe", {
				method: "POST",
				body: JSON.stringify({ endpoint: sub.endpoint }),
			});
			await sub.unsubscribe();
		}
		$("#pushStatus").textContent = "push disabled on this device";
	} catch (err) {
		$("#pushStatus").textContent = "unsubscribe failed: " + err.message;
	}
});

// ---- Admin: push subscription list (route-vs-UI audit P3) --------------------
// Operators could only see a COUNT of push subscriptions before pruning. This
// renders the masked read model (service origin + device metadata + an opaque
// ref). Raw endpoints embed a push-service secret token in their path, so they
// never leave the server - per-row Unsubscribe prunes by ref instead.
async function renderPushSubs() {
	const box = $("#pushSubs");
	if (!box) return;
	try {
		const { count, subs } = await api("/api/push/subscriptions");
		if (!count) {
			box.textContent = "No push subscriptions registered yet.";
			return;
		}
		box.textContent = "";
		const h = document.createElement("div");
		h.className = "status";
		h.textContent = `${count} subscription${count === 1 ? "" : "s"} (masked)`;
		box.appendChild(h);
		for (const s of subs) {
			const row = document.createElement("div");
			row.className = "row";
			row.title = `ref ${s.ref} - registered ${s.at || "unknown"} from "${s.ua || "unknown device"}". The raw endpoint is never shown: it embeds a secret push-service token.`;
			row.textContent = `${s.origin} - ${s.ua || "unknown device"} - ${s.at || ""} `;
			const del = document.createElement("button");
			del.type = "button";
			del.textContent = "Unsubscribe";
			del.title = "Remove this push subscription (prunes the stored record on the server)";
			del.onclick = async () => {
				await api("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ ref: s.ref }) });
				await renderPushSubs();
				$("#pushStatus").textContent = "subscription pruned";
			};
			row.appendChild(del);
			box.appendChild(row);
		}
	} catch (err) {
		box.textContent = "push subscription list unavailable: " + err.message;
	}
}

// ---- Admin: auth status banner (route-vs-UI audit P2) ------------------------
// /api/auth/status was an orphan route: nothing surfaced WHETHER the workspace
// is gated or how. On gated deployments the honest answer belongs at boot -
// name the mode and the expected header so a 401 is never a mystery. Public
// (ungated) tenants stay silent: no banner to hide behind. Advisory-only:
// a failure here must never block boot.
// Honesty fix (dual-agent audit 2026-12-07): the banner used to say "Workspace
// is gated" even for a visitor who had ALREADY pasted the token - conflating
// "the deployment requires auth" with "you are locked out". Now it reads the
// browser's own token and names the visitor's actual state.
async function authStatusBanner() {
	try {
		const st = await api("/api/auth/status");
		if (st?.required) {
			const hasToken = Boolean(AA_STORE.getItem("angelagent-gateway-token"));
			showBanner(
				hasToken
					? `Gateway token set — calls are authenticated (${st.mode}); header: ${st.header}.`
					: `Workspace is gated (${st.mode}). Calls need ${st.header}.`,
				hasToken ? "ok" : "info",
			);
		}
	} catch { /* advisory-only */ }
}
// ---- self-serve signup (R-1) ------------------------------------------------
// The tenant-zero rehearsal recorded "no self-serve signup on the landing page"
// and ONBOARDING.md was the manual bridge. This closes that gap as a thin,
// honest front end over the EXISTING provisioning contract (pinned by
// tests/signup-selfserve.test.js) — there is deliberately no parallel account
// system, because auth in this product is token-based, not password-based.
// Tenant-controlled strings (names, ids, keys) are rendered with textContent
// via h() only — never innerHTML (XSS-safety is a standing convention here).
const SLUG_RE = /^[a-z0-9-]+$/;
const slugify = (s) =>
	String(s)
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);

// F7 (2026-12-10 QA): auto-fill used to silently strip/replace characters in
// the org id ("Acme & Co" → "acme-co") with no notice — a zero-ambiguity
// violation. Whenever slugify would change what is typed (or auto-fill
// derived a cleaned id), say so in #signupSlugHint instead of mutating quiet.
function flagSlugClean(raw, cleaned) {
	const hint = $("#signupSlugHint");
	if (!hint) return;
	if (!raw || cleaned === raw) {
		hint.classList.add("hidden");
		hint.textContent = "";
		return;
	}
	hint.classList.remove("hidden");
	hint.textContent = `Organization id cleaned to “${cleaned}” — only lowercase letters, digits and dashes are kept.`;
}

// Presets map the "Starting shape" select to hierarchy layers the backend's
// validateHierarchy accepts (kinds: owner | coordinator | role-agent |
// contractor-lane). Layer ids stay stable so the returned keys map back to
// org units when the owner hands them to each agent.
const SIGNUP_PRESETS = {
	solo: (biz, owner) => [
		{ id: "owner", kind: "owner", name: owner, role: `Runs ${biz} and approves what matters.` },
		{ id: "assistant", kind: "role-agent", name: "Assistant", role: "Supports the owner with research, drafting and follow-ups.", approver: "owner" },
	],
	team: (biz, owner) => [
		{ id: "owner", kind: "owner", name: owner, role: `Runs ${biz} and approves what matters.` },
		{ id: "sales", kind: "coordinator", name: "Sales Lead", role: "Owns the pipeline and hands off to delivery.", approver: "owner" },
		{ id: "delivery", kind: "coordinator", name: "Delivery Lead", role: "Owns delivery and escalates to the owner.", approver: "owner" },
		{ id: "assistant", kind: "role-agent", name: "Assistant", role: "Supports every layer with research and drafting.", approver: "owner" },
	],
	full: (biz, owner) => [
		{ id: "owner", kind: "owner", name: owner, role: `Runs ${biz} and approves what matters.` },
		{ id: "sales", kind: "coordinator", name: "Sales Lead", role: "Owns the pipeline; escalates to the owner.", approver: "owner" },
		{ id: "delivery", kind: "coordinator", name: "Delivery Lead", role: "Owns delivery; escalates to the owner.", approver: "owner" },
		{ id: "growth", kind: "coordinator", name: "Growth Lead", role: "Owns marketing and partnerships; escalates to the owner.", approver: "owner" },
		{ id: "sales-agent", kind: "role-agent", name: "Sales Agent", role: "Qualifies leads and drafts proposals.", approver: "sales" },
		{ id: "delivery-agent", kind: "role-agent", name: "Delivery Agent", role: "Schedules jobs and tracks handoffs.", approver: "delivery" },
		{ id: "assistant", kind: "role-agent", name: "Assistant", role: "Supports every layer with research and drafting.", approver: "owner" },
	],
};

// Auto-derive the org id from the business name until the user edits it.
$("#signupBusiness")?.addEventListener("input", () => {
	const slug = $("#signupSlug");
	if (slug && !slug.dataset.touched) {
		const raw = $("#signupBusiness").value;
		const cleaned = slugify(raw);
		slug.value = cleaned;
		flagSlugClean(raw, cleaned);
	}
});
$("#signupSlug")?.addEventListener("input", (e) => {
	e.target.dataset.touched = "1";
	// Clear the custom validity mirror set by the submit-path check above —
	// stale validity would block a corrected resubmit (native v-flag pattern
	// is the primary guard; this keeps the custom mirror from outliving it).
	e.target.setCustomValidity("");
	e.target.removeAttribute("aria-invalid");
	flagSlugClean(e.target.value, slugify(e.target.value));
});

// ---- paid signup: plan step, checkout return, billing card ----------------
let pendingSignup = null;
$("#planBack")?.addEventListener("click", () => {
	$("#planStep").classList.add("hidden");
	$("#signupForm").classList.remove("hidden");
});
$("#planContinue")?.addEventListener("click", async () => {
	const err = $("#planError");
	err.classList.add("hidden");
	if (!pendingSignup) return;
	const plan = document.querySelector("input[name='planChoice']:checked")?.value || "monthly";
	const seats = Number($("#planSeats").value || 1);
	try {
		const res = await api("/api/billing/checkout", {
			method: "POST",
			body: JSON.stringify({ hierarchy: pendingSignup.hierarchy, plan, seats }),
		});
		window.location.assign(res.url);
	} catch (e2) {
		if (e2.status === 409) {
			// Duplicate organization id: an existing owner re-running signup
			// is not an error to strand on - route them to sign-in / claim
			// instead of a dead-end "contact support" (owner finding,
			// Dec 18 2026: the $1 buyer hit exactly this claiming his keys).
			err.textContent = "";
			err.append(
				h("span", {}, "This organization already exists \u2014 if it\u2019s yours, "),
				h(
					"button",
					{ type: "button", class: "linklike", onclick: () => focusSignin() },
					"sign in / claim your account",
				),
				h(
					"span",
					{},
					". Already paid for this organization? Your one-time keys are shown on the page Stripe returned you to after checkout.",
				),
			);
		} else {
			err.textContent = `Checkout failed: ${e2.message}`;
		}
		err.classList.remove("hidden");
	}
});

// Returning from hosted checkout: ?checkout=success&session=... — the
// tenant is provisioned by the signature-verified webhook, which can
// land a breath after the redirect, so poll the status, then claim the
// one-time keys exactly once and render the same credentials panel the
// invite path shows.
// Direct view switch for code that runs BEFORE the nav handlers are
// bound (the checkout-return flow below): mirrors the router's class
// toggles exactly, so the buyer lands on a VISIBLE panel.
// Signup focus (Dec 18 2026 clarity pass): for a SIGNED-OUT visitor the
// signup view hides the console sidebar/topbar (body.signup-focus CSS),
// so the page reads as a signup page instead of a locked dashboard.
function syncSignupFocus(view) {
	const signedOut = !AA_STORE.getItem("angelagent-gateway-token");
	document.body.classList.toggle("signup-focus", view === "signup" && signedOut);
}

function showViewDirect(view) {
	syncSignupFocus(view);
	document.querySelectorAll(".nav").forEach((x) => x.classList.toggle("active", x.dataset.view === view));
	document.querySelectorAll(".view").forEach((v) => v.classList.toggle("hidden", v.id !== "view-" + view));
	const m = document.querySelector("main");
	if (m) m.scrollTop = 0;
}
// Claim panel rendering (Dec 18 2026 UX pass): the one-time keys are
// stashed in sessionStorage (tab-scoped: survives a reload of THIS tab,
// dies when the tab closes, never written to disk) so an accidental
// reload no longer replaces the panel with an empty state. A claim that
// arrives after the keys were already claimed (and no stash survives)
// gets a plain-language explainer with the recovery paths instead of a
// bare error.
function renderClaimPanel(out, res, restored) {
	showViewDirect("signup");
	out.textContent = "";
	const copyBtn = (label, title, text) => h("button", { class: "copy-btn", title, onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(text); b.textContent = "\u2713 Copied"; b.classList.add("copied"); } catch { b.textContent = "Copy blocked \u2014 use Show below"; } } }, label);
	out.append(
		h("h2", {}, "Welcome, " + res.tenant.name + "!"),
		h("p", {}, `Tenant ${res.tenant.id} is live with ${res.agents.length} agent identities. Your 14-day trial has started; the $1 trial charge is on your card.`),
		h("p", { class: "warning" }, res.warning),
		...(restored ? [h("p", { class: "hint" }, "Restored from your claim a moment ago \u2014 reloading this tab keeps these keys on screen; closing the tab clears them.")] : []),
		h("ol", { class: "claim-steps" },
			...(res.signinToken
				? [h("li", {}, h("h3", {}, "Save your sign-in token"), h("p", {}, "Sign in at unitedbeats.net with this token to open your organization's workspace. Treat it like a password. Unlike the agent keys it is not one-time \u2014 you can re-read it later in Admin \u2192 Billing while signed in."), h("ul", {}, h("li", {}, h("strong", {}, "sign-in token"), copyBtn("Copy token", "Copy your sign-in token", res.signinToken), h("details", {}, h("summary", {}, "Show token"), h("pre", {}, res.signinToken)))))]
				: []),
			...(res.tenant?.billingEmail
				? [h("li", {}, h("h3", {}, "Next time, sign in with your email"), h("p", {}, `Use ${res.tenant.billingEmail} on the sign-in card and we will email you a one-time link - no token to paste. The token above still works as a backup.`))]
				: []),
			h("li", {}, h("h3", {}, "Copy each agent key to its layer"), h("ul", {}, ...res.agents.map((ag) => h("li", {}, h("strong", {}, `${ag.layerId} \u00b7 ${ag.agentId}`), copyBtn("Copy key", "Copy this layer's private key", ag.privateKeyPem), h("details", {}, h("summary", {}, "Show key"), h("pre", {}, ag.privateKeyPem)))))),
			h("li", {}, h("h3", {}, "Then hide the keys"), h("p", {}, "Once everything above is saved, clear this panel:"), h("p", {}, h("button", { title: "Clear the keys from this tab once you have saved them", onclick: () => { try { sessionStorage.removeItem("aa-claim-" + res.session); sessionStorage.removeItem("aa-claim-session"); } catch {} out.textContent = "Keys hidden. Your workspace is live \u2014 sign in with your token to open it."; } }, "I\u2019ve saved my keys \u2014 hide them"))),
		),
		h("p", { class: "hint" }, "Manage or cancel your plan anytime in Admin \u2192 Billing."),
	);
}function renderClaimExplainer(out) {
	showViewDirect("signup");
	out.textContent = "";
	out.append(
		h("h2", {}, "Your organization is ready \u2014 its one-time keys were already shown"),
		h("p", {}, "The agent keys for this organization are displayed exactly once, on the first completed claim. This page has already claimed them (most often: the tab was reloaded after they appeared), and they cannot be shown again here."),
		h("p", {}, "If you copied the keys when they appeared, you are all set \u2014 nothing more to do on this page."),
		h("h3", {}, "If you did not copy them"),
		h("p", {}, "Your sign-in token is NOT one-time: sign in with it and open Admin \u2192 Billing \u2014 it is shown at the top of the Billing card. The two agent private keys are the one-time part: contact support with your organization id and ask for a key reissue, and a fresh set will be generated for you."),
	);
}
(async () => {
	const q = new URLSearchParams(window.location.search);
	const out = $("#signupResult");
	if (!out) return;
	if (q.get("checkout") === "cancelled") {
		showViewDirect("signup");
		out.classList.remove("hidden");
		out.textContent = "";
		out.append(h("p", {}, "Checkout cancelled — nothing was charged and no organization was created. You can start again whenever you are ready."));
		history.replaceState(null, "", window.location.pathname);
		return;
	}
	const urlSession = q.get("session");
	if (!urlSession) {
		// Reload case: the first visit strips the checkout params from
		// the URL (the replaceState in the claim flow below), so a
		// reload of the return page arrives with NO session param and
		// the stash would never be consulted. If this tab still holds
		// a claim stash, re-render it. The pointer is written with the
		// stash and cleared by the hide button.
		try {
			const last = sessionStorage.getItem("aa-claim-session");
			const stash = last && sessionStorage.getItem("aa-claim-" + last);
			if (stash) {
				// Render, then re-assert twice: on a cold landing the
				// boot view selection runs AFTER this flow and would
				// hide the signup view again (the same race the claim
				// path's render-time re-assert guards against).
				const restore = () => { showViewDirect("signup"); out.classList.remove("hidden"); renderClaimPanel(out, JSON.parse(stash), true); };
				restore(); setTimeout(restore, 500); setTimeout(restore, 2000);
			}
		} catch { /* storage unavailable: nothing to restore */ }
		return;
	}
	if (q.get("checkout") !== "success") return;
	showViewDirect("signup");
	const session = urlSession;
	try {
		const stash = sessionStorage.getItem("aa-claim-" + session);
		if (stash) { renderClaimPanel(out, JSON.parse(stash), true); return; }
	} catch { /* storage unavailable: fall through to the claim */ }
	out.classList.remove("hidden");
	out.textContent = "Payment received — setting up your organization…";
	history.replaceState(null, "", window.location.pathname);
	for (let i = 0; i < 30; i++) {
		let st = null;
		try { st = await api(`/api/billing/status?session=${encodeURIComponent(session)}`); } catch { /* keep polling */ }
		if (st && st.state === "provisioned") {
			try {
				const res = await api("/api/billing/claim", { method: "POST", body: JSON.stringify({ session }) });
				// Sign-in continuity (Dec 19, 2026): the claim payload carries
				// the tenant's sign-in token - store it as this browser's
				// gateway token so the buyer is signed in here without
				// hand-carrying a raw token out of the panel. The panel
				// still displays it for saving / other devices.
				if (res.signinToken) {
					AA_STORE.setItem("angelagent-gateway-token", res.signinToken);
					const tt = $("#topTrial");
					if (tt) tt.classList.add("hidden");
					const si = $("#topSignin");
					if (si) { si.textContent = "Open workspace"; si.onclick = () => goView("console"); }
				}
				// Re-assert the signup view at render time: on a cold landing
				// the app's boot selects the default (landing) view AFTER this
				// flow's initial switch, so without this the completed claim
				// panel renders into a hidden view (verified Dec 18 2026 in
				// the sign-in-token E2E: panel present, view-landing visible).
				showViewDirect("signup");
				out.textContent = "";
				try { sessionStorage.setItem("aa-claim-" + session, JSON.stringify({ ...res, session })); sessionStorage.setItem("aa-claim-session", session); } catch { /* panel still renders */ }
				out.textContent = "";
				renderClaimPanel(out, res, false);
			} catch (e3) {
				showViewDirect("signup");
				if (e3.status === 409) { renderClaimExplainer(out); } else { out.textContent = `Your organization is provisioned, but the one-time keys could not be claimed here (${e3.message}). Contact support with your organization id.`; }
			}
			return;
		}
		if (st && (st.state === "expired" || st.state === "failed")) {
			showViewDirect("signup");
			out.textContent = "That checkout did not complete, so nothing was provisioned. Start again from the signup form.";
			return;
		}
		await new Promise((r) => setTimeout(r, 2000));
	}
	showViewDirect("signup");
	out.textContent = "Your payment is confirmed; provisioning is taking longer than usual. Refresh in a minute — this same page (the one Stripe returned you to) will show your keys once provisioning finishes. Keep this tab, or its address, until you have claimed them.";
})();

// ---- front door: topbar + landing + sign-in -------------------------------
const goView = (v) =>
	[...document.querySelectorAll(".nav")].find((b) => b.dataset.view === v)?.click();
// Trial CTAs are anchors to /?view=signup: they navigate even if this
// script never runs in a degraded client; when healthy, intercept for
// the in-page switch instead of a full reload.
const ctaTrial = (el) =>
	el?.addEventListener("click", (e) => { e.preventDefault(); goView("signup"); });
ctaTrial($("#topTrial"));
ctaTrial($("#landingTrial"));
ctaTrial($("#pricingTrial"));
$("#signinToSignup")?.addEventListener("click", (e) => { e.preventDefault(); goView("signup"); });
$("#topPricing")?.addEventListener("click", () => {
	goView("landing");
	requestAnimationFrame(() => $("#pricingCard")?.scrollIntoView({ behavior: "smooth", block: "start" }));
});
const focusSignin = () => {
	goView("landing");
	requestAnimationFrame(() => $("#signinToken")?.focus());
};
$("#topSignin")?.addEventListener("click", focusSignin);
$("#landingSignin")?.addEventListener("click", focusSignin);
// Identity layer: magic-link request + link landing. The emailed link
// points at /#ml=<token>; the token rides the fragment so it never
// reaches server logs. On landing we exchange it for a 30-day session
// and store the SESSION id in the same slot the token used - the rest
// of the app just sees a bearer credential, as before.
$("#magicBtn")?.addEventListener("click", async () => {
	const email = $("#signinEmail")?.value.trim();
	const out = $("#signinOut");
	if (!email) {
		out.textContent = "Enter your email first - the one you used at checkout.";
		return;
	}
	out.textContent = "Sending…";
	try {
		await fetch("/api/auth/magic", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email }),
		});
		out.textContent = "If that email has a workspace, a sign-in link is on its way. It works once and expires in 15 minutes.";
	} catch {
		out.textContent = "Could not send just now - try again, or use your sign-in token below.";
	}
});
{
	const ml = new URLSearchParams(String(location.hash || "").replace(/^#/, "")).get("ml");
	if (ml) {
		history.replaceState(null, "", location.pathname + location.search);
		(async () => {
			const out = $("#signinOut");
			try {
				const res = await fetch("/api/auth/exchange", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ token: ml }),
				});
				const data = await res.json().catch(() => ({}));
				if (!res.ok || !data.sessionToken) throw new Error(data.error || "exchange failed");
				AA_STORE.setItem("angelagent-gateway-token", data.sessionToken);
				// The session is pinned to the account's tenant server-side;
				// adopt it locally too, or every call goes out stamped with
				// the previous tenant context and 403s deny-because-scoped.
				if (data.tenantId) {
					try { AA_STORE.setItem("angelagent-tenant", data.tenantId); } catch {}
				}
				location.reload();
			} catch {
				if (out) out.textContent = "That sign-in link is invalid, expired, or already used - request a fresh one above.";
			}
		})();
	}
}
$("#signinBtn")?.addEventListener("click", () => {
	const token = $("#signinToken").value.trim();
	const out = $("#signinOut");
	if (!token) {
		out.textContent = "Paste your sign-in token first — it was shown when your organization was created.";
		return;
	}
	AA_STORE.setItem("angelagent-gateway-token", token);
	out.textContent = "Signed in — opening your workspace…";
	location.reload();
});
// Signed-in visitors get a workspace shortcut instead of trial CTAs.
if (AA_STORE.getItem("angelagent-gateway-token")) {
	const t = $("#topTrial");
	if (t) t.classList.add("hidden");
	const si = $("#topSignin");
	if (si) { si.textContent = "Open workspace"; si.onclick = () => goView("console"); }
}
// ---- billing card (Admin -> Billing) --------------------------------------
async function loadBillingCard() {
	const body = $("#billingBody");
	if (!body) return;
	try {
		const res = await api(`/api/billing/subscription`, { quiet: true });
		const b = res.billing;
		const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString() : "—");
		body.textContent = "";
		// Sign-in token row (Dec 18 2026): every tenant has one (minted at
		// provisioning; the route backfills older tenants lazily). This is
		// also how an owner who claimed before tokens existed receives
		// theirs: sign in, open Admin -> Billing, copy it here.
		try {
			const tok = await api(`/api/billing/signin-token`, { quiet: true });
			if (tok.signinToken)
				body.append(
					h("h3", {}, "Your sign-in token"),
					h("p", { class: "hint" }, "Sign in with this token to open this workspace. Treat it like a password."),
					h("p", {}, h("button", { title: "Copy your sign-in token", onclick: () => navigator.clipboard?.writeText(tok.signinToken) }, "Copy token"), h("details", {}, h("summary", {}, "Show token"), h("pre", {}, tok.signinToken))),
				);
		} catch { /* additive row — the plan card below still renders */ }
		const setBillingBtns = () => {
			const mb = $("#billingManage"), cb = $("#billingCancel");
			if (mb) { mb.disabled = !(b && b.customerId); mb.title = mb.disabled ? "No billing account for this workspace yet — paid plans created at signup manage billing here." : "Open the Stripe customer portal (payment method, invoices, cancellation)"; }
			if (cb) { cb.disabled = !(b && b.subscriptionId); cb.title = cb.disabled ? "No subscription to cancel on this workspace." : "Cancel this plan at the end of the current period — no further charges after that"; }
		};
		if (!b) {
			body.append(h("p", {}, "No paid plan on this workspace (it was provisioned by invite/admission). Paid plans show here with trial and renewal dates."));
			setBillingBtns();
			return;
		}
		body.append(
			h("p", {}, `Plan: ${b.plan} · ${b.seats} seat(s) · status: ${b.status}`),
			h("p", {}, b.status === "trialing" ? `Trial ends ${fmt(b.trialEnd)} — the seat price is first charged then.` : `Current period ends ${fmt(b.currentPeriodEnd)}.`),
			h("p", { class: "hint" }, b.status === "canceling" ? "Cancellation is scheduled: access continues to the period end, then no further charges." : "Cancel anytime — during the trial there is no further charge at all."),
		);
		setBillingBtns();
	} catch {
		body.textContent = "Billing is unavailable right now (signed out or not configured).";
		const mb = $("#billingManage"), cb = $("#billingCancel");
		if (mb) mb.disabled = true;
		if (cb) cb.disabled = true;
	}
}
$("#billingManage")?.addEventListener("click", async () => {
	try {
		const res = await api(`/api/billing/portal`, { method: "POST", body: "{}" });
		window.open(res.url, "_blank");
	} catch (e) { showBanner(`Billing portal failed: ${e.message}`); }
});
$("#billingCancel")?.addEventListener("click", async () => {
	try {
		const res = await api(`/api/billing/cancel`, { method: "POST", body: "{}" });
		showBanner(`Plan will cancel at period end (${res.billing.status}).`);
		loadBillingCard();
	} catch (e) { showBanner(`Cancel failed: ${e.message}`); }
});
loadBillingCard();
$("#signupForm")?.addEventListener("submit", async (e) => {
	e.preventDefault();
	const out = $("#signupResult");
	out.classList.remove("hidden");
	out.textContent = "Creating your organization…";
	const business = $("#signupBusiness").value.trim();
	const slug = $("#signupSlug").value.trim();
	const owner = $("#signupOwner").value.trim();
	const email = $("#signupEmail").value.trim();
	const size = $("#signupSize").value;
	if (!SLUG_RE.test(slug)) {
		// A11y + probe parity (2026-12-09 audit): the custom error used to be a
		// bare <p class="error"> — invisible to :invalid/aria-invalid consumers.
		// Mirror the failure into the constraint-validation surface so screen
		// readers and QA probes both see it. Cleared on the next input event.
		const el = $("#signupSlug");
		if (el) {
			el.setCustomValidity("Organization id must be lowercase letters, digits and dashes.");
			el.setAttribute("aria-invalid", "true");
		}
		out.textContent = "";
		out.append(h("p", { class: "error" }, "Organization id must be lowercase letters, digits and dashes."));
		return;
	}
	// Paid front door (billing): with no admission token, signup goes
	// form -> plan step -> hosted checkout -> provision on the verified
	// webhook. An admission token keeps the invite path below. If paid
	// checkout is not configured on this deployment, say so honestly and
	// STOP — never silently fall through to a free provision.
	if (!$("#signupAdmission").value.trim()) {
		let cfg = null;
		try { cfg = await api("/api/billing/config"); } catch { cfg = null; }
		if (!cfg || !cfg.configured) {
			out.textContent = "";
			out.append(h("p", { class: "error" }, "Paid checkout is not configured on this deployment yet — signup is invite-only right now. If you have an admission token, enter it above and submit again."));
			return;
		}
		pendingSignup = {
			hierarchy: {
				tenantId: slug,
				businessName: business,
				contactEmail: email,
				layers: (SIGNUP_PRESETS[size] || SIGNUP_PRESETS.team)(business, owner),
			},
		};
		$("#planTerms").textContent = cfg.terms.summary;
		$("#signupForm").classList.add("hidden");
		out.textContent = "";
		out.classList.add("hidden");
		// Plan preselection from pricing pages (?plan=annual&seats=2):
		// hypernexus.site's pricing card carries the visitor's choice in.
		try {
			const pq = new URLSearchParams(location.search);
			const pPlan = pq.get("plan");
			if (pPlan === "annual" || pPlan === "monthly") {
				const radio = document.querySelector(`input[name='planChoice'][value='${pPlan}']`);
				if (radio) radio.checked = true;
			}
			const pSeats = Number(pq.get("seats"));
			if (Number.isInteger(pSeats) && pSeats >= 1 && pSeats <= 5) $("#planSeats").value = String(pSeats);
		} catch {}
		$("#planStep").classList.remove("hidden");
		$("#planStep").scrollIntoView({ behavior: "smooth", block: "start" });
		return;
	}
	try {
		const res = await api("/api/tenants/provision", {
			method: "POST",
			// Invite-only deployments gate signup with an admission token (the
			// claims model in messaging.js); open deployments leave it blank.
			headers: $("#signupAdmission").value.trim()
				? { "x-admission-token": $("#signupAdmission").value.trim() }
				: {},
			body: JSON.stringify({
				generateIdentities: true,
				hierarchy: {
					tenantId: slug,
					businessName: business,
					contactEmail: email,
					layers: (SIGNUP_PRESETS[size] || SIGNUP_PRESETS.team)(business, owner),
				},
			}),
		});
		// Credentials-once panel: the keys exist in the DOM only as text nodes.
		out.textContent = "";
		out.append(
			h("h2", { title: "Your organization is provisioned and ready" }, "Welcome, " + business + "!"),
			h("p", {}, `Tenant ${res.tenant.id} is live with ${res.agents.length} agent identities.`),
			h("p", { class: "warning" }, res.warning),
			// Runbook pre-flight #3 outcome — the provision response reports it,
			// so the onboarding panel shows it too (never silent).
			res.prewarm
				? h(
						"p",
						{ class: "sub" },
						`Messaging: ${
							res.prewarm.warmed === true
								? "ready — your agents can send and receive signed messages."
								: "still warming up — your first messages may take a moment."
						}`,
					)
				: null,
			h("h3", {}, "One-time agent keys — copy each to its layer now"),
			h(
				"ul",
				{},
				...res.agents.map((a) =>
					h(
						"li",
						{},
						h("strong", {}, `${a.layerId} · ${a.agentId}`),
						h(
							"button",
							{
								title: "Copy this layer's private key to your clipboard (shown once)",
								onclick: () => navigator.clipboard?.writeText(a.privateKeyPem),
							},
							"Copy key",
						),
						h("details", {}, h("summary", {}, "Show key"), h("pre", {}, a.privateKeyPem)),
					),
				),
			),
			h("h3", {}, "What's next"),
			h(
				"ol",
				{},
				h("li", {}, "Store each key with its agent/layer — they are shown once and cannot be recovered."),
				h("li", {}, "Unlock the workspace with your gateway token (Admin → Config → Gateway token)."),
				h("li", {}, "Open the Console and talk to your owner agent — it already knows your business name and shape."),
			),
		);
	} catch (err) {
		// Surface the server's reason verbatim-ish (409 duplicate, 400 contract…):
		// a signup failure must never look like a success.
		out.textContent = "";
		out.append(h("p", { class: "error" }, "Signup failed: " + err.message));
	}
});

// ---- navigation & boot -------------------------------------------------------
// Composer + button (muse's circular plus): a fresh conversation.
// The sidebar #newChat / #sideChat buttons shipped with NO handlers at all -
// completely dead clicks (Bobbi CDP probe 2026-12-06). All three entry
// points now share one guarded starter so a failure names itself in the
// banner instead of dying as an unhandled rejection.
async function startChat(parentId = null) {
	try {
		await newChat(parentId);
	} catch (err) {
		const gated = /authentication/i.test(String(err?.message || ""));
		showBanner(
			`Couldn't start the chat: ${String(err?.message || err)}${gated ? " - paste the gateway token in Admin → Config → Gateway token." : ""}`,
		);
	}
}
$("#composerPlus").onclick = (e) => {
	e.stopPropagation();
	$("#toolsBtn")?.click();
};
$("#plusNewSessionBtn").onclick = () => {
	const p = $("#toolsPop");
	if (p && !p.classList.contains("hidden")) $("#toolsBtn")?.click();
	startChat();
};
$("#newChat").onclick = () => startChat();
$("#sideChat").onclick = () => {
	if (!currentSession) {
		showBanner(
			"Side chats branch from an open conversation - start a new chat first.",
			"warn",
		);
		return;
	}
	startChat(currentSession);
};
// Area switch: lazy-loads each area's data the first time it is opened so the
// Console (the hot path) stays instant.
document.querySelectorAll(".nav").forEach(
	(b) =>
		(b.onclick = () => {
			const view = b.dataset.view;
			// "Approvals" is a jump-to-panel shortcut, not a fifth area (see
			// below), so it must not steal - or WIPE - the highlight. The old
			// expression cleared every entry when the jump was clicked, leaving
			// a nav bar with no active state at all (audit F-2). For the jump we
			// keep the current active entry untouched; area switches highlight
			// themselves as before.
			document
				.querySelectorAll(".nav")
				.forEach((x) =>
					x.classList.toggle(
						"active",
						b.id === "apprNav" ? x.classList.contains("active") : x === b,
					),
				);
			document
				.querySelectorAll(".view")
				.forEach((v) => v.classList.toggle("hidden", v.id !== "view-" + view));
			syncSignupFocus(view);
			// Every area switch starts at the top: <main> keeps its scroll
			// position across views, so a taller previous view lands the new
			// one scrolled down (the offer card's first line was clipped on
			// Get Started). The Approvals jump scrolls to its panel instead
			// and is exempt.
			if (b.id !== "apprNav") document.querySelector("main").scrollTop = 0;
			if (b.id === "apprNav") {
				// "Approvals" nav entry is a jump-to-panel shortcut, not a fifth area.
				// Defer one frame: the console view was display:none until the
				// toggle above ran in this same handler, and a same-task
				// scrollIntoView on the just-unhidden panel no-ops in practice
				// (both Dec 9 QA passes + the Dec 9 fix verification saw the
				// jump land at the top instead of the panel).
				requestAnimationFrame(() => {
					$("#approvalsPanel")?.scrollIntoView({
						behavior: "smooth",
						block: "center",
					});
				});
			}
			if (view === "console") refreshApprovals();
			if (view === "automate") {
				loadSandbox();
				loadTasks();
				loadObjectives();
				loadSpaces();
			}
			if (view === "memory") {
				loadMemory();
				loadMessages();
			}
			if (view === "admin") {
				loadSystem();
				loadWhitelabel();
				loadConfig();
			}
			// Shareable area URLs (?view=console etc.): keep the address bar in
			// sync on real area switches so views are bookmarkable and
			// sitemap.xml can list real URLs (hash routes are dropped by crawlers
			// and are not sitemap-legal). Query params are PRESERVED — the Dec 9
			// dual-agent audit caught the naive `?view=x` replaceState wiping
			// ?tenant= (Muse: "navigating from ?tenant=demo to Admin lands on
			// ?view=admin with the param gone"): mutate only the view key. The
			// Approvals entry is a panel jump INTO console and syncs too (audit:
			// "leaves the URL on the previous view — URL and displayed view
			// disagree"); its separate highlight exception lives above.
			if (view) {
				const u = new URL(location.href);
				u.searchParams.set("view", view);
				history.replaceState(null, "", `${u.pathname}?${u.searchParams.toString()}`);
			}
		}),
);

// Deep-link boot (?view=memory etc.): programmatic click of the matching nav
// entry so highlighting, lazy-loads, scroll-reset and the URL sync all run
// through the ONE code path a manual click uses — no duplicated view-switch
// logic to drift (the crud-probe double-path lesson). Unknown values fall
// through to the default view silently.
{
	const v = new URLSearchParams(location.search).get("view");
	const btn = [...document.querySelectorAll(".nav")].find(
		(b) => b.dataset.view === v,
	);
	if (btn) btn.click();
	else if (new URLSearchParams(location.search).get("checkout")) {
		// Checkout return: the claim flow already switched to the signup
		// view directly; keep it there.
		[...document.querySelectorAll(".nav")]
			.find((b) => b.dataset.view === "signup")
			?.click();
	} else if (!AA_STORE.getItem("angelagent-gateway-token")) {
		// Signed-out visitors get the front door (landing: pricing, sign
		// in, $1 trial), NOT the app console. Signed-in browsers keep the
		// console default.
		[...document.querySelectorAll(".nav")]
			.find((b) => b.dataset.view === "landing")
			?.click();
	}
}

if ("serviceWorker" in navigator)
	navigator.serviceWorker.register("sw.js").catch(() => {});

(async () => {
	// Advisory surfaces FIRST (CDP QA finding, 2026-12-06): these used to run
	// AFTER the awaited boot chain, and on a gated deployment loadTenant/
	// /api/sessions THROW 401 - killing the IIFE before the calls ever ran, so
	// the push list rendered empty exactly where operators need it (gated
	// prod). They are independent of tenant/session state; run them before any
	// 401-throwing await. (The info banner may still be overwritten by the
	// actionable 401 banner afterwards - the more specific message wins.)
	renderPushSubs();
	authStatusBanner();
	await loadTenant();
	try {
		const list = await api("/api/sessions");
		if (list.length) await selectSession(list[0].id);
		else await newChat();
	} catch (e) {
		// Gated or unreachable: the header status must resolve to the truth
		// instead of sitting on "loading workspace details..." forever
		// (Bobbi CDP probe 2026-12-06).
		const st = $("#chatStatus");
		if (st)
			st.textContent = /authentication/i.test(String(e?.message || ""))
				? "Gated - paste the gateway token in Admin → Config → Gateway token to unlock this workspace"
				: `Offline - ${e?.message || "could not load sessions"}`;
	}
	refreshApprovals();
})();

// ---- Consolidation wiring (Dec 29, 2026): header overflow menu,
// composer tools popover, sidebar collapse. Pure relocation UI - every
// control keeps its own handlers; these toggles only show/hide the
// containers the controls now live in.
{
	const closePops = () => {
		$("#overflowMenu")?.classList.add("hidden");
		$("#toolsPop")?.classList.add("hidden");
	};
	$("#overflowBtn")?.addEventListener("click", (e) => {
		e.stopPropagation();
		const m = $("#overflowMenu");
		const willOpen = m?.classList.contains("hidden");
		closePops();
		if (willOpen) m.classList.remove("hidden");
		$("#overflowBtn").setAttribute("aria-expanded", String(!!willOpen));
	});
	$("#overflowMenu")?.addEventListener("click", (e) => {
		if (e.target.closest("button, a")) $("#overflowMenu").classList.add("hidden");
	});
	$("#toolsBtn")?.addEventListener("click", (e) => {
		e.stopPropagation();
		const p = $("#toolsPop");
		const willOpen = p?.classList.contains("hidden");
		closePops();
		if (willOpen) p.classList.remove("hidden");
	});
	document.addEventListener("click", (e) => {
		if (!e.target.closest("#overflowMenu, #toolsPop, #overflowBtn, #toolsBtn, #composerPlus")) closePops();
	});
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape") closePops();
	});
	try {
		if (AA_STORE.getItem("aa.sb") === "collapsed")
			document.body.classList.add("sb-collapsed");
	} catch {}
	$("#sideCollapse")?.addEventListener("click", () => {
		document.body.classList.add("sb-collapsed");
		document.body.classList.remove("sb-open");
		try { AA_STORE.setItem("aa.sb", "collapsed"); } catch {}
	});
	$("#sideOpen")?.addEventListener("click", () => {
		document.body.classList.remove("sb-collapsed");
		document.body.classList.add("sb-open");
		try { AA_STORE.setItem("aa.sb", "open"); } catch {}
	});
	$("#sessionsPane")?.addEventListener("click", (e) => {
		if (window.innerWidth <= 820 && e.target.closest("#sessions, .nav, button"))
			document.body.classList.remove("sb-open");
	});
}

// ---- Attachments (Dec 29, 2026): composer "+" menu -> upload -> chips ->
// the ids ride the chat body; the backend folds text files into the prompt
// and stores images/binaries with the message (see backend/src/files.js).
let pendingAttachments = [];
function renderAttachRow() {
	const row = $("#attachRow");
	if (!row) return;
	row.innerHTML = "";
	row.hidden = pendingAttachments.length === 0;
	for (const att of pendingAttachments) {
		const chip = document.createElement("span");
		chip.className = "attach-chip";
		if (att.thumb) {
			const img = document.createElement("img");
			img.src = att.thumb;
			img.alt = "";
			chip.appendChild(img);
		}
		const label = document.createElement("span");
		label.textContent = att.name;
		chip.appendChild(label);
		const x = document.createElement("button");
		x.type = "button";
		x.textContent = "\u00d7";
		x.title = "Remove attachment";
		x.onclick = () => {
			pendingAttachments = pendingAttachments.filter((q) => q.id !== att.id);
			renderAttachRow();
		};
		chip.appendChild(x);
		row.appendChild(chip);
	}
}
function takeAttachments() {
	const ids = pendingAttachments.map((q) => q.id);
	pendingAttachments = [];
	renderAttachRow();
	return ids;
}
async function uploadAttachment(file) {
	if (file.size > 512 * 1024) {
		showBanner(`"${file.name}" is too large - attachments are capped at 512 KB.`, "warn");
		return;
	}
	const dataUrl = await new Promise((resolve, reject) => {
		const r = new FileReader();
		r.onload = () => resolve(r.result);
		r.onerror = reject;
		r.readAsDataURL(file);
	});
	const dataBase64 = String(dataUrl).split(",")[1] || "";
	try {
		const meta = await api(`/api/files?tenant=${encodeURIComponent(TENANT)}`, {
			method: "POST",
			body: JSON.stringify({ name: file.name, mime: file.type || "application/octet-stream", dataBase64 }),
		});
		pendingAttachments.push({
			id: meta.id,
			name: meta.name,
			thumb: /^image\//.test(meta.mime) ? URL.createObjectURL(file) : null,
		});
		renderAttachRow();
	} catch (e) {
		showBanner(`Attach failed for "${file.name}": ${e.message}`, "warn");
	}
}
$("#attachFileBtn")?.addEventListener("click", () => {
	const inp = $("#attachInput");
	inp.accept = "";
	inp.click();
});
$("#attachImageBtn")?.addEventListener("click", () => {
	const inp = $("#attachInput");
	inp.accept = "image/*";
	inp.click();
});
$("#attachInput")?.addEventListener("change", async (e) => {
	const p = $("#toolsPop");
	if (p && !p.classList.contains("hidden")) $("#toolsBtn")?.click();
	for (const f of e.target.files || []) await uploadAttachment(f);
	e.target.value = "";
	$("#input")?.focus();
});

/* ================= Artifacts panel (parity S2 canvas, v1) =================
   Slide-over panel listing the current session's artifacts (documents
   the agent made with artifact.create, or anything posted to
   /api/artifacts). Rendering is kind-based: markdown gets a small
   escape-first renderer, code/text a plain <pre>, html a sandboxed
   iframe (opaque origin, same posture as published Spaces). */
let artifactSel = null;

function escHtml(s) {
	return String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

// Escape FIRST, then apply a small markdown subset to the escaped text.
// Links only survive for http(s) URLs; everything else stays inert.
function renderMarkdownLite(src) {
	const esc = escHtml(src);
	const fences = [];
	const withFences = esc.replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, code) => {
		fences.push(
			`<pre class="artifact-code"><code>${code.replace(/\n$/, "")}</code></pre>`,
		);
		return "\u0001" + (fences.length - 1) + "\u0001";
	});
	const inline = (t) =>
		t
			.replace(/`([^`]+)`/g, "<code>$1</code>")
			.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
			.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
			.replace(
				/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
				'<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
			);
	return withFences
		.split(/\n{2,}/)
		.map((para) => {
			const trimmed = para.trim();
			const fence = trimmed.match(/^\u0001(\d+)\u0001$/);
			if (fence) return fences[Number(fence[1])];
			const h = trimmed.match(/^(#{1,6})\s+(.*)$/);
			if (h)
				return `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`;
			const lines = trimmed.split("\n");
			if (lines.length > 1 && lines.every((l) => /^\s*[-*]\s+/.test(l)))
				return `<ul>${lines
					.map((l) => `<li>${inline(l.replace(/^\s*[-*]\s+/, ""))}</li>`)
					.join("")}</ul>`;
			return `<p>${inline(para).replace(/\n/g, "<br>")}</p>`;
		})
		.join("");
}

async function loadArtifacts() {
	const list = $("#artifactsList");
	if (!list) return;
	$("#artifactsScope").textContent = currentSession
		? "This conversation"
		: "All conversations";
	list.innerHTML = '<p class="artifacts-empty">Loading\u2026</p>';
	try {
		const rows = await api(
			currentSession
				? `/api/artifacts?session=${encodeURIComponent(currentSession)}`
				: "/api/artifacts",
		);
		if (!rows.length) {
			list.innerHTML =
				'<p class="artifacts-empty">No artifacts yet. When your agent creates a document, draft, or page it will appear here.</p>';
			return;
		}
		list.innerHTML = "";
		for (const a of rows) {
			const row = document.createElement("button");
			row.type = "button";
			row.className =
				"artifact-row" + (a.id === artifactSel ? " active" : "");
			row.dataset.artifactId = a.id;
			row.innerHTML =
				'<span class="artifact-row-title"></span><span class="artifact-kind"></span><span class="artifact-row-time"></span>';
			row.querySelector(".artifact-row-title").textContent = a.title;
			row.querySelector(".artifact-kind").textContent = a.kind;
			row.querySelector(".artifact-row-time").textContent = new Date(
				a.updatedAt,
			).toLocaleString();
			row.addEventListener("click", () => openArtifact(a.id));
			list.appendChild(row);
		}
	} catch (e) {
		list.innerHTML = "";
		const p = document.createElement("p");
		p.className = "artifacts-empty";
		p.textContent = `Could not load artifacts: ${e.message}`;
		list.appendChild(p);
	}
}

async function openArtifact(id) {
	artifactSel = id;
	document
		.querySelectorAll(".artifact-row")
		.forEach((r) =>
			r.classList.toggle("active", r.dataset.artifactId === id),
		);
	try {
		const a = await api(`/api/artifacts/${encodeURIComponent(id)}`);
		$("#artifactViewTitle").textContent = a.title;
		$("#artifactViewKind").textContent = a.kind;
		const del = $("#artifactDelete");
		del.classList.remove("hidden");
		del.dataset.artifactId = a.id;
		const box = $("#artifactContent");
		box.innerHTML = "";
		if (a.kind === "html") {
			const frame = document.createElement("iframe");
			frame.className = "artifact-html";
			frame.setAttribute("sandbox", "allow-scripts");
			frame.title = a.title;
			frame.srcdoc = a.content;
			box.appendChild(frame);
		} else if (a.kind === "markdown") {
			const div = document.createElement("div");
			div.className = "artifact-md";
			div.innerHTML = renderMarkdownLite(a.content);
			box.appendChild(div);
		} else {
			const pre = document.createElement("pre");
			pre.className = "artifact-code";
			pre.textContent = a.content;
			box.appendChild(pre);
		}
	} catch (e) {
		showBanner(`Could not open artifact: ${e.message}`, "warn");
	}
}

function openArtifacts() {
	$("#artifactsPanel")?.classList.remove("hidden");
	loadArtifacts();
}
function closeArtifacts() {
	$("#artifactsPanel")?.classList.add("hidden");
}
$("#artifactsBtn")?.addEventListener("click", openArtifacts);
$("#topArtifacts")?.addEventListener("click", openArtifacts);
$("#artifactsClose")?.addEventListener("click", closeArtifacts);
$("#artifactDelete")?.addEventListener("click", async (e) => {
	const id = e.currentTarget.dataset.artifactId;
	if (!id) return;
	try {
		await api(`/api/artifacts/${encodeURIComponent(id)}`, {
			method: "DELETE",
		});
		artifactSel = null;
		$("#artifactViewTitle").textContent = "";
		$("#artifactViewKind").textContent = "";
		$("#artifactContent").innerHTML = "";
		e.currentTarget.classList.add("hidden");
		await loadArtifacts();
	} catch (err) {
		showBanner(`Delete failed: ${err.message}`, "warn");
	}
});
