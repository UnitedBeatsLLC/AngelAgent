// frontend/ui_mode.js — RETIRED mode flag (Robert's ruling, Dec 18 2026).
//
// The parity/enhanced switch is REMOVED as a product rule: AngelAgent now
// ALWAYS shows all functionality and features; nothing is gated, tucked, or
// hidden behind a mode switch. This module remains only so existing call
// sites (app.js's setTenantMode, the data-ui-mode attribute) keep working:
// it permanently publishes data-ui-mode="enhanced" (the full surface) and
// mounts no toggle. The CSS gate that hid enhanced-only elements is gone
// from styles.css as of the same change. Parity-by-default still governs
// how surfaces are DESIGNED (match the reference products); it no longer
// governs what is VISIBLE.

export const UI_MODES = ["parity", "enhanced"];
export const STORAGE_KEY = "angelagent-ui-mode";

// resolveUiMode: pinned. Every surface renders its full functionality.
export function resolveUiMode() {
	return "enhanced";
}

export function isEnhancedMode() {
	return true;
}

export function installUiMode(win, doc) {
	function publish() {
		doc.documentElement.dataset.uiMode = "enhanced";
		return "enhanced";
	}
	const api = {
		mode: () => "enhanced",
		isEnhanced: () => true,
		setMode: () => publish(),
		setTenantMode: () => publish(),
	};
	win.AAUi = api;
	publish();
	return api;
}

// Browser entry point. `typeof document` guard keeps the module importable
// in node tests without a DOM.
if (typeof window !== "undefined" && typeof document !== "undefined") {
	installUiMode(window, document);
}
