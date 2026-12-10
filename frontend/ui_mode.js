// frontend/ui_mode.js — the parity/enhanced mode flag (docs/UI_PARITY_SYSTEM.md).
//
// WHY THIS EXISTS (Robert's directive, 2026-12-08): customer-facing surfaces
// must look and behave identically to the reference products BY DEFAULT, with
// everything beyond parity kept but hidden behind one switch. Parity is the
// proof ("we can do the same"); enhanced is the close ("...and much better").
//
// SAFE-DEFAULT CONTRACT: enhanced-only elements are hidden by CSS BEFORE this
// file runs and even if it never runs (see the gate at the end of styles.css).
// This module only ever REVEALS them, by publishing data-ui-mode="enhanced"
// on <html>. A failed script load degrades to parity, never to leakage.
//
// This file is an ES module so tests can import the pure resolution logic in
// node without a DOM; the DOM work is isolated in installUiMode() and guarded.

export const UI_MODES = ["parity", "enhanced"];
export const STORAGE_KEY = "angelagent-ui-mode";

// resolveUiMode(search, stored, tenantMode): pure, total, testable.
// Priority (highest wins):
//   1. ?ui=parity|enhanced  — shareable demo links and QA sweeps
//   2. localStorage         — the per-browser choice the toggle writes
//   3. tenant ui.mode       — whitelabel governance (a tenant may ship
//                             parity-only branded apps — the safe default)
//   4. "parity"             — the hard default
// Any unrecognized value at any tier is ignored (falls through), so a stale
// or hand-edited store can never park the UI in a mode that does not exist.
export function resolveUiMode(search = "", stored = null, tenantMode = null) {
	const url = new URLSearchParams(search).get("ui");
	if (UI_MODES.includes(url)) return url;
	if (UI_MODES.includes(stored)) return stored;
	if (UI_MODES.includes(tenantMode)) return tenantMode;
	return "parity";
}

export function isEnhancedMode(mode) {
	return mode === "enhanced";
}

// installUiMode(window, document): publish the resolved mode and mount the
// Admin-area toggle. Idempotent — re-resolves on tenant config arrival
// (setTenantMode) because the tenant tier is fetched after page load.
export function installUiMode(win, doc) {
	const readStore = () => {
		try {
			return win.localStorage.getItem(STORAGE_KEY);
		} catch {
			// Storage can throw in private modes / blocked-cookie contexts.
			// Parity must survive that: treat as "no stored preference".
			return null;
		}
	};
	let tenantMode = null;

	function resolve() {
		return resolveUiMode(win.location.search, readStore(), tenantMode);
	}
	function publish() {
		const mode = resolve();
		doc.documentElement.dataset.uiMode = mode;
		return mode;
	}
	function setMode(mode, persist = true) {
		if (!UI_MODES.includes(mode)) return publish();
		if (persist) {
			try {
				win.localStorage.setItem(STORAGE_KEY, mode);
			} catch {
				/* a blocked store must not block the switch itself */
			}
		}
		return publish();
	}

	const api = {
		mode: resolve,
		isEnhanced: () => isEnhancedMode(resolve()),
		setMode,
		setTenantMode(mode) {
			tenantMode = mode;
			return publish();
		},
	};
	win.AAUi = api;
	publish();

	// Toggle mount: the dashboard's Admin → Interface mode panel. Built with
	// the page's own conventions (plain DOM, title= tooltip on every
	// interactive element — feature discovery is a product requirement).
	const mount = doc.getElementById("uiModeMount");
	if (mount) {
		const input = doc.createElement("input");
		input.type = "checkbox";
		input.id = "uiModeToggle";
		input.checked = isEnhancedMode(resolve());
		input.title =
			"Off (default): parity mode — every screen matches the reference products. On: enhanced mode — reveals everything we do beyond them (see docs/UI_PARITY_SYSTEM.md).";
		input.addEventListener("change", () => {
			setMode(input.checked ? "enhanced" : "parity");
			const label = doc.getElementById("uiModeState");
			if (label) label.textContent = input.checked ? "enhanced" : "parity";
		});
		const label = doc.createElement("label");
		label.htmlFor = "uiModeToggle";
		label.title = input.title;
		label.append(input, doc.createTextNode(" Show enhanced features "));
		const state = doc.createElement("span");
		state.id = "uiModeState";
		state.textContent = resolve();
		mount.replaceChildren(label, state);
	}

	// F6 (2026-12-10 QA): the enhanced-features toggle used to desync across
	// tabs — localStorage is shared, but each tab only republished on its own
	// setMode(). The `storage` event fires in every OTHER tab when the key
	// changes; republish and refresh the toggle so both tabs stay in step.
	// Never persist here: the writing tab already stored the value.
	win.addEventListener("storage", (e) => {
		if (e.key !== null && e.key !== STORAGE_KEY) return;
		const mode = publish();
		const input = doc.getElementById("uiModeToggle");
		if (input) input.checked = isEnhancedMode(mode);
		const label = doc.getElementById("uiModeState");
		if (label) label.textContent = mode;
	});
	return api;
}

// Browser entry point. `typeof document` guard keeps the module importable in
// node tests (where there is no DOM) without branching in the test itself.
if (typeof window !== "undefined" && typeof document !== "undefined") {
	installUiMode(window, document);
}
