// System-prompt stack (ARCHITECTURE.md #6): platform core -> tenant persona ->
// role overlay -> session overlay. Versioned layer objects so tenants can edit
// within platform guardrails and every composed prompt is auditable.
import { PLATFORM_CORE_PROMPT } from "./tenant.js";

export const PROMPT_VERSION = "2.0.2"; // v2.0.2: two-tier people index layer (docs/MUSE_INTERNALS.md §1.5)

// Every seeded workspace file composes into the prompt (docs/SYSTEM_PROMPT.md
// promises all of them are injected): identity/voice/ops first, then the
// working conventions (memory + people index, tools, heartbeat, proactive,
// subagents). The people index is cut-down on purpose — full profiles live in
// memory/people/ and are read on demand, never injected.
const WORKSPACE_LAYER_ORDER = [
	"IDENTITY.md",
	"SOUL.md",
	"AGENTS.md",
	"USER.md",
	"MEMORY.md",
	"memory/people/INDEX.md",
	"TOOLS.md",
	"HEARTBEAT.md",
	"PROACTIVE_PREFERENCES.md",
	"SUBAGENTS_MONITORING.md",
];

export function composePrompt({
	tenant,
	role = "owner",
	sessionOverlay = "",
	workspaceFiles = {},
}) {
	const roleCfg = tenant?.roles?.[role] || {};
	const workspaceLayers = WORKSPACE_LAYER_ORDER.filter(
		(name) => workspaceFiles?.[name],
	).map((name) => ({
		name: `workspace:${name}`,
		version: PROMPT_VERSION,
		text: workspaceFiles[name],
	}));
	const layers = [
		{
			name: "platform-core",
			version: PROMPT_VERSION,
			text: PLATFORM_CORE_PROMPT,
		},
		{
			name: "tenant-persona",
			version: PROMPT_VERSION,
			text: tenant?.persona || "",
		},
		...workspaceLayers,
		{
			name: `role:${role}`,
			version: PROMPT_VERSION,
			text: roleCfg.persona || "",
		},
		...(sessionOverlay
			? [{ name: "session", version: PROMPT_VERSION, text: sessionOverlay }]
			: []),
	].filter((l) => l.text);
	return {
		version: PROMPT_VERSION,
		layers,
		text: layers.map((l) => `[${l.name}]\n${l.text}`).join("\n\n"),
	};
}

export function allowedTools(tenant, role = "owner") {
	const tools = tenant?.roles?.[role]?.tools;
	return Array.isArray(tools) ? tools : [];
}
