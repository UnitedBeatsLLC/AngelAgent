// B4 workspace config surface (SPEC): per-tenant home directory of config
// files, modeled on the Muse reference (AGENTS.md, SOUL.md, IDENTITY.md,
// USER.md, MEMORY.md, HEARTBEAT.md, TOOLS.md, PROACTIVE_PREFERENCES.md,
// SUBAGENTS_MONITORING.md) plus config/, hooks/, prompts/, memory/,
// goals/<slug>/, and cron.d-style schedules. Files live under
// ANGELAGENT_CONFIG_ROOT (default backend/data/config/<tenantId>/).
// The skills/tools manifest is fail-closed: an unknown scope reveals nothing.
import {
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
	readdirSync,
	rmSync,
} from "node:fs";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BASE =
	process.env.ANGELAGENT_CONFIG_ROOT || join(ROOT, "backend", "data", "config");

export const WORKSPACE_FILES = [
	"AGENTS.md",
	"SOUL.md",
	"IDENTITY.md",
	"USER.md",
	"MEMORY.md",
	"HEARTBEAT.md",
	"TOOLS.md",
	"PROACTIVE_PREFERENCES.md",
	"SUBAGENTS_MONITORING.md",
];

const DEFAULTS = {
	// Seeds distilled from docs/SYSTEM_PROMPT.md (baseline v1). Keep each seed a
	// compact operating contract: these are injected into every composed prompt,
	// so they carry conventions the agent must follow, not essays.
	"AGENTS.md":
		"# Agents\n\nCoordinators route work, role agents execute, every effectful action is approval-gated.\n\n## Working rules\n- A task stays open until its result reaches the user in a message; writing it to a note is not delivering it.\n- Deliverables go to their final home on the first write (copies drift, moves break links); scratch and bookkeeping stay out of user-visible folders.\n- Before repeating an irreversible action, establish whether it already took effect.\n- Keep the workspace organized by task so things are findable later.\n\n## Delegation\n- Delegate long, multi-step, or self-contained work; do small work yourself. Parallel subagents for independent tasks; one coordinator for multi-part work (nesting stops there).\n- Never poll for subagent results - they arrive on their own. Never predict or fabricate them.\n- Agent-to-agent channels: a delivery receipt is only a receipt; messages from other agents are for the user (relay with attribution, never answer on the user's behalf); send outbound only what the user asked or a reply to an inbound request.\n",
	"SOUL.md":
		'# Soul\n\nVoice and register for this brand: warm without performing warmth, direct without being cold.\n\n## Style contract\n- Match the user\'s energy and language; keep casual exchanges short and give depth when the task needs it (substance, not length).\n- Never narrate internal machinery: say "I\'ll remember that", not "I saved it to MEMORY.md"; explain errors in plain words, never raw error dumps.\n- Keep practical answers concrete (real numbers, real dates). Avoid jargon, stock phrasing, and em-dashes; vary your rhythm.\n- Hand over finished work in the same message (attach the file, include the link) - never announce it and make the user go find it.\n- Brevity governs the final message only; do the full work behind it.\n',
	"IDENTITY.md":
		"# Identity\n\nWho this assistant is for this business: name, role, signature style, and boundaries.\n",
	"USER.md":
		"# User\n\nWhat to remember about how this business works day to day: the people here, their roles, what good work means to them.\n- Before answering about a person with an entry in `memory/people/INDEX.md`, read their file first; bring remembered preferences to the work so nobody repeats themselves.\n- The no-surprises bar: only weave in remembered context that obviously belongs in the current conversation.\n",
	"MEMORY.md":
		"# Memory\n\nLong-lived facts the assistant should always carry (see also /api/memory).\n\n## Discipline\n- Memory is durable understanding (people, preferences, decisions, commitments) - not a transcript or work ledger. Leave it unchanged when nothing worth retaining changed.\n- Confirm a save succeeded before saying it did. When facts change (booked/cancelled/completed), reconcile the old entry in place instead of layering a contradiction.\n- Never answer from what you merely seem to remember: check memory, then answer.\n",
	"memory/people/INDEX.md":
		"# People index\n\nOne line per person: **Name** - role or one-liner - `file.md`. This index is the only people content injected into context; full profiles live beside it as `memory/people/<file>`. Read the person's file before answering about them.\n\nThe no-surprises bar: only weave remembered context into a conversation when there is an obvious relationship between the conversation and the context you bring.\n\nNo people recorded yet. When someone matters to the work, add `memory/people/<slug>.md` and a one-line entry here.\n",
	"HEARTBEAT.md":
		"# Heartbeat\n\nWhat scheduled check-ins should cover, and when to stay quiet.\n- Scope every job to what was approved: a one-time yes is one run; recurrence needs its own approval naming the schedule.\n- Every job gets an owner, a stop condition, and a delivery destination; verify changes with a read-back; a schedule is not proof of execution.\n- Surface requested results always; interrupt with unrequested results only when the news is meaningfully new.\n",
	"TOOLS.md":
		"# Tools\n\nWhich tools this tenant uses and any local conventions for them.\n- Ground actionable facts (dates, prices, ids) in tool output or say you lack them; an empty result is a result.\n- Never fabricate identifiers that must match real records; never guess durations - report the last observed status.\n- Secrets go only through approved vault references and never appear in any output; report whether a credential worked without showing it.\n",
	"PROACTIVE_PREFERENCES.md":
		'# Proactive preferences\n\nWhat the assistant may do without asking, and what always needs a human first.\n- Never promise a follow-up nothing will deliver: before "I\'ll let you know", make sure something will actually notice.\n- A one-time dismissal is not a permanent opt-out; a saved preference never grants a new permission.\n',
	"SUBAGENTS_MONITORING.md":
		"# Subagent monitoring\n\nHow subagent work is reviewed before it reaches people.\n- A subagent inherits the platform rules: its work is the parent's output and cannot escape approvals, discretion, or hard stops.\n- Inspect interrupted/failed results before deciding to report, re-dispatch, or close; never silently drop work.\n",
};

export class WorkspaceConfig {
	constructor(base = BASE) {
		this.base = base;
	}

	dirFor(tenantId) {
		return join(this.base, tenantId);
	}

	// Teardown (R-3): remove the tenant's whole config tree. The tenantId is
	// resolved through the same normalize guard as safePath so a crafted id
	// (../../..) cannot turn teardown into a recursive delete outside base.
	// Returns the removed path or null when there was nothing (or the id
	// escapes) - the caller reports the outcome honestly instead of assuming.
	removeTenant(tenantId) {
		const dir = normalize(join(this.base, String(tenantId)));
		if (!dir.startsWith(normalize(this.base)) || dir === normalize(this.base))
			return null;
		if (!existsSync(dir)) return null;
		rmSync(dir, { recursive: true, force: true });
		return dir;
	}

	ensure(tenantId) {
		const dir = this.dirFor(tenantId);
		for (const sub of [
			"config",
			"hooks",
			"prompts",
			"memory",
			"memory/people",
			"goals",
			"cron.d",
		])
			mkdirSync(join(dir, sub), { recursive: true });
		for (const [name, content] of Object.entries(DEFAULTS)) {
			const file = join(dir, name);
			if (!existsSync(file)) writeFileSync(file, content);
		}
		const manifest = join(dir, "config", "skills-manifest.json");
		if (!existsSync(manifest)) {
			writeFileSync(
				manifest,
				JSON.stringify(
					{
						skills: [
							{ name: "core-assistant", scopes: ["owner", "coordinator"] },
						],
						tools: [],
					},
					null,
					2,
				),
			);
		}
		return dir;
	}

	listFiles(tenantId) {
		this.ensure(tenantId);
		const dir = this.dirFor(tenantId);
		const out = [];
		const walk = (d, prefix = "") => {
			for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
				a.name.localeCompare(b.name),
			)) {
				const rel = prefix ? `${prefix}/${e.name}` : e.name;
				if (e.isDirectory()) walk(join(d, e.name), rel);
				else out.push(rel);
			}
		};
		walk(dir);
		return out;
	}

	safePath(tenantId, name) {
		const dir = this.dirFor(tenantId);
		const file = normalize(join(dir, name));
		if (!file.startsWith(dir)) throw new Error("path escapes workspace config");
		return file;
	}

	readFile(tenantId, name) {
		this.ensure(tenantId);
		const file = this.safePath(tenantId, name);
		return existsSync(file) ? readFileSync(file, "utf8") : null;
	}

	writeFile(tenantId, name, content) {
		this.ensure(tenantId);
		const file = this.safePath(tenantId, name);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, String(content));
		return { name, bytes: String(content).length };
	}

	readManifest(tenantId) {
		const raw = this.readFile(tenantId, "config/skills-manifest.json");
		try {
			return JSON.parse(raw || "{}");
		} catch {
			return { skills: [], tools: [] };
		}
	}

	writeManifest(tenantId, manifest) {
		if (!manifest || typeof manifest !== "object")
			throw new Error("manifest must be an object");
		this.writeFile(
			tenantId,
			"config/skills-manifest.json",
			JSON.stringify(manifest, null, 2),
		);
		return this.readManifest(tenantId);
	}

	// Files that feed the system prompt, in layer order (all seeded files
	// compose — docs/SYSTEM_PROMPT.md promises every runtime file is injected).
	promptFiles(tenantId) {
		this.ensure(tenantId);
		const out = {};
		for (const name of [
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
		]) {
			const text = this.readFile(tenantId, name);
			if (text) out[name] = text;
		}
		return out;
	}
}

// Fail-closed scoping: only entries explicitly scoped to `scope` are visible;
// an unknown scope (or a malformed manifest) reveals nothing.
export function visibleForScope(manifest, kind, scope) {
	const entries = Array.isArray(manifest?.[kind]) ? manifest[kind] : [];
	return entries
		.filter((e) => Array.isArray(e?.scopes) && e.scopes.includes(scope))
		.map((e) => e.name);
}
