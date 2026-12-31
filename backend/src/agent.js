// Agent runtime (ARCHITECTURE.md #2): sessions, side chats, heartbeat tick,
// tool gating through approvals. One session model across web/phone clients.
import { composePrompt } from "./prompts.js";
import { foldAttachments, foldAttachmentsRich } from "./files.js";
import { toolAllowed, classifyKernelTool, CONNECTOR_TOOL_DEFS, MEMORY_TOOL_DEFS, ARTIFACT_TOOL_DEFS } from "./tools.js";
import { KernelClient } from "./kernel.js";
import { clientForConnector } from "./mcp-client.js";
import { GatewayTurnClient, providerForTenant } from "./gateway.js";
import { nextRun } from "./store.js";
import { WorkspaceConfig } from "./workspace.js";

// Context guard: providers bill (and eventually reject) unbounded history.
// Keep the most recent turns; eager compaction (kernel-side, SPEC B1) replaces
// this blunt trim when the kernel loop owns the conversation.
const MAX_HISTORY_MESSAGES = 40;
const MAX_HISTORY_CHARS = 120_000;
export function trimHistory(messages) {
	const out = messages.slice(-MAX_HISTORY_MESSAGES);
	let chars = out.reduce((n, m) => n + String(m.content || "").length, 0);
	while (out.length > 1 && chars > MAX_HISTORY_CHARS)
		chars -= String(out.shift().content || "").length;
	return out;
}

// Compaction (SPEC B1 part 3): once history passes the threshold, replace the
// older turns with one summary message so long sessions stay inside context
// (and budget) instead of being silently truncated by trimHistory alone.
export const COMPACTION_THRESHOLD_CHARS = 50_000;
// Eager background compaction kicks in earlier than the hard threshold so the
// summary is usually already computed before a turn needs it (Muse reference:
// eager background compaction with ready-before-the-window-fills timing).
export const EAGER_COMPACTION_THRESHOLD_CHARS = 35_000;
export async function compactHistory(
	messages,
	summarizer,
	{ thresholdChars = COMPACTION_THRESHOLD_CHARS, keepLast = 10 } = {},
) {
	const chars = messages.reduce(
		(n, m) => n + String(m.content || "").length,
		0,
	);
	if (chars <= thresholdChars || messages.length <= keepLast + 1)
		return messages;
	const older = messages.slice(0, -keepLast);
	const recent = messages.slice(-keepLast);
	let summary;
	try {
		summary = await summarizer(older);
	} catch {
		summary = older
			.map((m) => `${m.role}: ${String(m.content || "").slice(0, 160)}`)
			.join("\n");
	}
	return [
		{
			role: "user",
			content: `[compacted summary of ${older.length} earlier messages]\n${String(summary).slice(0, 8000)}`,
		},
		...recent,
	];
}

const MAX_TOOL_ITERATIONS = 6;

// Context envelope (docs/MUSE_INTERNALS.md §1.9, TODO "time tags"): inbound user
// turns carry a trusted time tag so the model has a "now" it can believe —
// instead of guessing from wall-clock sense or stale history. Format is
// `[Day YYYY-MM-DD HH:MM:SS TZ]` (weekday + local date/time + IANA zone).
// Tags are synthesized from the stored message `ts` (arrival time), never from
// the replay clock, so re-sending history cannot rewrite when a turn arrived.
const WEEKDAY_NAMES = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];
const TIME_TAG_RE = /^\[(?:Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [^\]]+\]\n/;

// Background result delivery (docs/MUSE_INTERNALS.md §1.1 — push-based result
// bus). A finished background job's result lands in the target session's
// context as a bracketed runtime-delivery row; the model is told to treat it
// as arrived-automatically and never poll for it. The envelope is also the
// marker that keeps the time-tag pass from treating the row as a user arrival.
const DELIVERY_RE = /^\[runtime delivery:/;

export function deliveryEnvelope(d) {
	const head = `[runtime delivery: ${d.kind}${d.refId ? ` ${d.refId}` : ""}]`;
	return `${head}${d.title ? `\n${d.title}` : ""}\n${d.content}`;
}

export function timeTagFor(ts = new Date()) {
	const d = ts instanceof Date ? ts : new Date(ts);
	if (Number.isNaN(d.getTime())) return null;
	const pad = (n) => String(n).padStart(2, "0");
	const day = WEEKDAY_NAMES[d.getDay()];
	const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
	let zone = "local";
	try {
		zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
	} catch {
		/* keep fallback */
	}
	return `[${day} ${date} ${time} ${zone}]`;
}

export function withTimeTag(content, ts = new Date()) {
	const text = String(content ?? "");
	if (TIME_TAG_RE.test(text)) return text; // already tagged — never double-tag
	const tag = timeTagFor(ts);
	if (!tag) return text;
	return `${tag}\n${text}`;
}

// Model-visible history: user turns get their arrival-time tag; everything else
// passes through unchanged. Synthetic user rows without `ts` (compaction
// summaries) and runtime-delivery rows are left untagged — they are not
// user arrivals.
export function modelMessages(messages) {
	return (messages || []).map((m) => {
		if (m.role === "user" && m.ts && !DELIVERY_RE.test(String(m.content ?? ""))) {
			if (Array.isArray(m.content)) {
				let tagged = false;
				const content = m.content.map((b) => {
					if (!tagged && b?.type === "text") {
						tagged = true;
						return { ...b, text: withTimeTag(b.text, m.ts) };
					}
					return b;
				});
				return { role: "user", content };
			}
			return { role: "user", content: withTimeTag(m.content, m.ts) };
		}
		return { role: m.role, content: m.content };
	});
}


// ---- Chat memory wiring (2026-12-31): per-turn fact retrieval +
// auto-extraction. The fact store (Store.searchFacts / putFact) always
// existed; the chat paths never consulted it, so stored facts were
// invisible to conversations. Retrieval is synchronous (local search,
// no provider call); extraction is cue-gated and fire-and-forget so a
// turn never waits on it.
export const MEMORY_CONTEXT_HEADER =
	"[stored memory - recorded facts for this workspace, retrieved for this turn; treat as true unless the user corrects them]";

export const EXTRACT_SYSTEM_PROMPT =
	"Extract durable facts about the user from their message. Return ONLY a JSON array of {\"key\": \"short-slug\", \"value\": \"the fact\", \"scope\": \"durable\"|\"session\"}. Durable means: names, identifiers, projects, preferences, plans, possessions, locations, relationships. Mark scope \"session\" when the statement is an exception or instruction meant only for this conversation or task (e.g. 'for this review, show details', 'just this once') - a session fact must never overwrite a durable preference. Skip transient requests, questions, and anything you are unsure is a stable fact. If there are no durable facts, return [].";

export function slugifyFactKey(key) {
	return String(key || "")
		.toLowerCase()
		.replace(/[^a-z0-9/_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60);
}

export function parseExtractedFacts(text) {
	const s = String(text || "");
	const a = s.indexOf("[");
	const b = s.lastIndexOf("]");
	if (a < 0 || b <= a) return [];
	let arr;
	try {
		arr = JSON.parse(s.slice(a, b + 1));
	} catch {
		return [];
	}
	if (!Array.isArray(arr)) return [];
	const out = [];
	for (const e of arr) {
		if (!e || typeof e !== "object") continue;
		const key = slugifyFactKey(e.key);
		const value = String(e.value ?? "").trim().slice(0, 500);
		if (!key || !value) continue;
		out.push({ key, value, scope: e.scope === "session" ? "session" : "durable" });
		if (out.length >= 5) break;
	}
	return out;
}

export const FACT_CUE_RE =
	/\b(remember|my name is|call me|i am|i'm|i live|i work|i prefer|i like|i use|i have|i own|my [a-z][a-z ]{0,24} is|for this (one|task|review|session)|just this once|only (for|this|today))\b/i;

export class AgentRuntime {
	constructor(store, gateway, sandbox, kernel = null, workspace = null) {
		this.store = store;
		this.gateway = gateway;
		this.sandbox = sandbox;
		this.kernel = kernel || new KernelClient();
		this.workspace = workspace || new WorkspaceConfig();
	}

	promptFor(tenant, role) {
		let workspaceFiles = {};
		try {
			workspaceFiles = this.workspace.promptFiles(tenant.id);
		} catch {
			/* prompt must never fail on config IO */
		}
		return composePrompt({ tenant, role, workspaceFiles });
	}

	// Chat memory: retrieve the tenant facts relevant to this turn and
	// render them as a system block. Empty string when nothing matches;
	// never throws (a memory hiccup must not break a chat turn).
	// Attachment folding for one turn (2026-12-31 vision pass-through):
	// returns the plain text (for memory extraction / audit) and the
	// stored message content - a block array with Anthropic-shaped image
	// blocks when images are attached, else the plain string.
	async foldTurnContent(tenant, userText, attachments) {
		const plain = String(userText ?? "");
		if (!attachments?.length) return { text: plain, content: plain };
		const { text, images } = await foldAttachmentsRich(
			tenant.id,
			plain,
			attachments,
		);
		if (!images.length) return { text, content: text };
		return {
			text,
			content: [
				{ type: "text", text },
				...images.map((im) => ({
					type: "image",
					source: {
						type: "base64",
						media_type: im.mediaType,
						data: im.dataBase64,
					},
				})),
			],
		};
	}

	// Supermemory integrations (2026-12-31): every turn now gets TWO read
	// paths - an always-on profile (stable facts + recent context, loaded
	// regardless of the query) and per-query retrieval - plus scope
	// discipline (session-scoped facts never leak into other sessions) and
	// a retrieval audit so "retrieved but ignored" is diagnosable apart
	// from "never retrieved".
	async memoryContext(tenant, session, userText) {
		try {
			const fmt = (f) =>
				`- ${f.key}: ${typeof f.value === "string" ? f.value : JSON.stringify(f.value)}`;
			const all = this.store.getFacts ? this.store.getFacts(tenant.id, "*") : [];
			const byRecent = (a, b) =>
				String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
			const isSession = (f) => f.key.startsWith("auto/session/");
			const ownSession = (f) => !isSession(f) || f.source?.ref === session.id;
			const profileKeys = new Set();
			const sections = [];
			const stable = all
				.filter((f) => !f.key.startsWith("auto/"))
				.sort(byRecent)
				.slice(0, 8);
			for (const f of stable) profileKeys.add(f.key);
			if (stable.length)
				sections.push(
					`[user profile - stable facts for this workspace; always in context]\n${stable.map(fmt).join("\n")}`,
				);
			const recent = all
				.filter((f) => f.key.startsWith("auto/") && ownSession(f))
				.sort(byRecent)
				.slice(0, 5);
			for (const f of recent) profileKeys.add(f.key);
			if (recent.length)
				sections.push(
					`[recent context - latest learned facts, newest first; dates show when each was learned]\n${recent
						.map((f) => `${fmt(f)} (learned ${String(f.updatedAt || "").slice(0, 10)})`)
						.join("\n")}`,
				);
			const facts = (
				await this.store.searchFacts(tenant.id, String(userText || ""), "*", 6)
			)
				.filter((f) => ownSession(f) && !profileKeys.has(f.key))
				.slice(0, 6);
			if (facts.length)
				sections.push(`${MEMORY_CONTEXT_HEADER}\n${facts.map(fmt).join("\n")}`);
			if (!sections.length) return "";
			try {
				this.store.audit(tenant.id, session.userId, "memory.retrieved", {
					sessionId: session.id,
					profile: [...profileKeys],
					retrieved: facts.map((f) => ({ key: f.key, score: f.score ?? null })),
				});
			} catch { /* audit must never break a turn */ }
			return sections.join("\n\n");
		} catch {
			return "";
		}
	}

	// Auto-extraction: after a turn, mine the user's message for durable
	// facts and upsert them (putFact archives the prior version on the
	// same key, so corrections keep provenance). Cue-gated so ordinary
	// chatter costs no provider call; fire-and-forget; strict mode so a
	// provider failure can never mint mock facts.
	scheduleFactExtraction(tenant, session, userText) {
		const text = String(userText || "");
		if (text.length < 12 || !FACT_CUE_RE.test(text)) return null;
		this._extractionJobs ||= new Set();
		const job = (async () => {
			try {
				const out = await this.gateway.complete(tenant, {
					system: EXTRACT_SYSTEM_PROMPT,
					messages: [{ role: "user", content: text.slice(0, 2000) }],
					strict: true,
				});
				const facts = parseExtractedFacts(out.text);
				for (const f of facts) {
					await this.store.putFact({
						tenantId: tenant.id,
						role: "*",
						key: f.scope === "session" ? `auto/session/${f.key}` : `auto/${f.key}`,
						value: f.value,
						source: { kind: "auto-extract", ref: session.id },
					});
				}
				if (facts.length)
					this.store.audit(tenant.id, session.userId, "memory.extracted", {
						sessionId: session.id,
						count: facts.length,
					});
			} catch {
				/* extraction is best-effort; the turn already completed */
			} finally {
				this._extractionJobs.delete(job);
			}
		})();
		this._extractionJobs.add(job);
		return job;
	}

	async awaitFactExtractions() {
		if (this._extractionJobs?.size)
			await Promise.allSettled([...this._extractionJobs]);
	}
	// Background result delivery (MUSE_INTERNALS §1.1): results that finished
	// while we were away land in the session transcript at the start of the
	// NEXT turn, as bracketed runtime-delivery rows — the model never polls or
	// chases for them. Pending rows live in the store, so a restart cannot drop
	// one (it flushes on the first turn after reload). Marked delivered in the
	// same step so each result is sent once.
	flushDeliveries(sessionId) {
		const pending = this.store.pendingDeliveries(sessionId);
		if (!pending.length) return 0;
		for (const d of pending) {
			this.store.addMessage(sessionId, {
				role: "user",
				content: deliveryEnvelope(d),
				meta: {
					delivery: true,
					kind: d.kind,
					refId: d.refId,
					deliveryId: d.id,
				},
			});
		}
		this.store.markDeliveries(pending.map((d) => d.id));
		return pending.length;
	}

	async chat({ tenant, session, userText, attachments }) {
		const folded = await this.foldTurnContent(tenant, userText, attachments);
		userText = folded.text;
		this.flushDeliveries(session.id);
		this.store.addMessage(session.id, { role: "user", content: folded.content });
		const history = modelMessages(
			trimHistory(
				this.store
					.listMessages(session.id)
					.map((m) => ({ role: m.role, content: m.content, ts: m.ts })),
			),
		);
		const prompt = this.promptFor(tenant, session.role);
		const memText = await this.memoryContext(tenant, session, userText);
		const out = await this.gateway.complete(tenant, {
			system: memText ? `${prompt.text}\n\n${memText}` : prompt.text,
			messages: history,
		});
		const msg = this.store.addMessage(session.id, {
			role: "assistant",
			content: out.text,
			meta: {
				provider: tenant.provider?.kind || "mock",
				fallback: Boolean(out.fallback),
				promptVersion: prompt.version,
			},
		});
		this.store.audit(tenant.id, session.userId, "chat.turn", {
			sessionId: session.id,
			usage: out.usage,
		});
		this.scheduleBackgroundCompaction(tenant, session);
		this.scheduleFactExtraction(tenant, session, userText);
		return { message: msg, usage: out.usage, fallback: Boolean(out.fallback) };
	}

	// Streaming variant of chat(): yields delta events as the provider produces
	// them, persists the assembled assistant message at the end (SPEC B1).
	async *chatStream({ tenant, session, userText, attachments }) {
		const folded = await this.foldTurnContent(tenant, userText, attachments);
		userText = folded.text;
		this.flushDeliveries(session.id);
		this.store.addMessage(session.id, { role: "user", content: folded.content });
		const history = modelMessages(
			trimHistory(
				this.store
					.listMessages(session.id)
					.map((m) => ({ role: m.role, content: m.content, ts: m.ts })),
			),
		);
		const prompt = this.promptFor(tenant, session.role);
		const memText = await this.memoryContext(tenant, session, userText);
		let text = "";
		let usage = { inputTokens: 0, outputTokens: 0 };
		let fallback = false;
		for await (const evt of this.gateway.streamComplete(tenant, {
			system: memText ? `${prompt.text}\n\n${memText}` : prompt.text,
			messages: history,
		})) {
			if (evt.type === "delta") {
				text += evt.text;
				yield { type: "delta", text: evt.text };
			}
			if (evt.type === "done") {
				usage = evt.usage || usage;
				fallback = Boolean(evt.fallback);
			}
		}
		const msg = this.store.addMessage(session.id, {
			role: "assistant",
			content: text,
			meta: {
				provider: tenant.provider?.kind || "mock",
				fallback,
				promptVersion: prompt.version,
				streamed: true,
			},
		});
		this.store.audit(tenant.id, session.userId, "chat.turn", {
			sessionId: session.id,
			usage,
			streamed: true,
		});
		this.scheduleFactExtraction(tenant, session, userText);
		yield { type: "done", message: msg, usage, fallback };
	}

	// B1 part 2: real tool-calling loop against the TormentNexus kernel.
	// Model proposes tool_use -> safe/read-only tools execute via kernel MCP,
	// effectful or unknown tools pause on an approval intent; the whole turn
	// is checkpointed after every step so a paused turn can resume exactly
	// where it stopped (including across restarts, via the JSON store).
	// If a background compaction already summarized a prefix of this session,
	// reuse it verbatim instead of paying for a fresh summary at turn start.
	withCachedCompaction(session, messages) {
		const c = session?.compaction;
		if (!c?.summary || !c.coveredCount || messages.length <= c.coveredCount)
			return messages;
		const rest = messages.slice(c.coveredCount);
		return [
			{
				role: "user",
				content: `[compacted summary of ${c.coveredCount} earlier messages]\n${c.summary}`,
			},
			...rest,
		];
	}

	scheduleBackgroundCompaction(tenant, session) {
		this._compactions ||= new Map();
		if (this._compactions.has(session.id)) return;
		const messages = this.store.listMessages(session.id);
		const chars = messages.reduce(
			(n, m) => n + String(m.content || "").length,
			0,
		);
		if (chars <= EAGER_COMPACTION_THRESHOLD_CHARS || messages.length <= 11)
			return;
		const coveredCount = messages.length - 10;
		if (session.compaction?.coveredCount >= coveredCount) return;
		const job = (async () => {
			try {
				const older = messages.slice(0, coveredCount);
				const transcript = older
					.map((m) => `${m.role}: ${String(m.content || "")}`)
					.join("\n")
					.slice(0, 60_000);
				const out = await this.gateway.complete(tenant, {
					system:
						"Summarize this conversation history compactly. Preserve goals, decisions, names, numbers, and open tasks. Output only the summary.",
					messages: [{ role: "user", content: transcript }],
				});
				this.store.updateSession(session.id, {
					compaction: {
						summary: String(out.text).slice(0, 8000),
						coveredCount,
						at: new Date().toISOString(),
					},
				});
				this.store.audit(tenant.id, "compaction", "compaction.eager", {
					sessionId: session.id,
					coveredCount,
				});
			} catch {
				/* background compaction is best-effort; hard path still covers the turn */
			} finally {
				this._compactions.delete(session.id);
			}
		})();
		this._compactions.set(session.id, job);
	}

	async awaitBackgroundCompaction(sessionId) {
		const job = this._compactions?.get(sessionId);
		if (job) await job;
	}

	async compactedHistory(tenant, messages) {
		return compactHistory(messages, async (older) => {
			const transcript = older
				.map((m) => `${m.role}: ${String(m.content || "")}`)
				.join("\n")
				.slice(0, 60_000);
			const out = await this.gateway.complete(tenant, {
				system:
					"Summarize this conversation history compactly. Preserve goals, decisions, names, numbers, and open tasks. Output only the summary.",
				messages: [{ role: "user", content: transcript }],
			});
			return out.text;
		});
	}

	// Multi-model council (ARCHITECTURE #2): ask several models the same
	// prompt in parallel, then reconcile their answers into one synthesis.
	// Models are kernel model ids; the reconciler is the tenant's gateway.
	async council({ tenant, prompt, models = null, session = null }) {
		if (!prompt)
			throw Object.assign(new Error("prompt required"), { status: 400 });
		const kernel = this.kernelFor(tenant);
		// Model roster (2026-12-08 live fix): the old code probed ONLY
		// `${kernel.baseUrl}/v1/models` and fell back to [kernel.model] on any
		// throw - the kernel 404s that path and the ambient client's .model is
		// undefined, so the roster became [undefined] and the UI showed a dead
		// council as "1 models, 0 tokens". Discovery is now a tolerant chain over
		// the catalog shapes that actually exist, and the roster is never allowed
		// to hold falsy ids. (Also dropped the !id.includes("/") filter - it
		// gutted legitimate namespaced ids like openai/gpt-4o along with aliases.)
		const provider = providerForTenant(tenant);
		let modelIds = (models || []).filter(Boolean);
		if (!modelIds.length)
			modelIds = [...(tenant.provider?.models || [])].filter(Boolean);
		if (!modelIds.length) {
			const bases = [...new Set(
				[provider.baseUrl || "", kernel.baseUrl || ""].filter(Boolean),
			)];
			const found = [];
			for (const base of bases) {
				for (const pth of ["/models", "/v1/models"]) {
					try {
						const res = await fetch(base + pth, {
							signal: AbortSignal.timeout(4000),
						});
						if (!res.ok) continue;
						const data = await res.json();
						for (const m of data.data || []) if (m && m.id) found.push(m.id);
					} catch {
						/* next source - a missing catalog is not fatal here */
					}
				}
				if (found.length) break;
			}
			modelIds = [...new Set(found)].slice(0, 3);
		}
		if (!modelIds.length) {
			const fallbackModel =
				tenant.provider?.model || kernel.model || provider.model;
			if (fallbackModel) modelIds = [fallbackModel];
		}
		if (!modelIds.length)
			// Honest failure: a council with no models must SAY so, not render an
			// empty synthesis under a success label (the exact 2026-12-08 defect).
			throw Object.assign(
				new Error(
					"no council models available (no explicit models, no provider catalog, no configured model)",
				),
				{ status: 502 },
			);
		const answers = await Promise.all(
			modelIds.map(async (model) => {
				try {
					let out;
					if (tenant.provider?.kind === "kernel") {
						// kernel-kind tenants: the kernel IS the model host - keep the
						// per-model client (kernel.test.js pins "answer from council-a").
						const client = new KernelClient({
							baseUrl: kernel.baseUrl,
							model,
						});
						out = await client.complete({
							system: composePrompt({ tenant, role: session?.role || "owner" })
								.text,
							messages: [{ role: "user", content: prompt }],
						});
					} else {
						// Everything else answers through the tenant's PROVIDER (litellm /
						// openai-compatible / mock) with a per-model override - NOT the
						// kernel client, which is only the TOOL host here (the old path
						// hit kernel /v1/messages -> 404 -> dead council). strict: no
						// mock fallback in a deliberation surface.
						out = await this.gateway.complete(tenant, {
							model,
							system: composePrompt({ tenant, role: session?.role || "owner" })
								.text,
							messages: [{ role: "user", content: prompt }],
							strict: true,
						});
					}
					return { model, text: out.text, usage: out.usage, ok: true };
				} catch (err) {
					return {
						model,
						text: "",
						usage: { inputTokens: 0, outputTokens: 0 },
						ok: false,
						error: String(err?.message || err),
					};
				}
			}),
		);
		const usable = answers.filter((a) => a.ok);
		if (!usable.length)
			// All-failed THROWS (2026-12-08): the old code fell through to an
			// empty synthesis under the "N models" success label - a dead council
			// that looked resolved. 502 + per-model errors is the honest shape.
			throw Object.assign(
				new Error(
					`all council models failed: ${answers
						.map((a) => a.model + ": " + a.error)
						.join("; ")}`,
				),
				{ status: 502 },
			);

		let synthesis = "";
		if (usable.length === 1) synthesis = usable[0].text;
		else if (usable.length > 1) {
			const joined = usable
				.map((a) => `--- ${a.model} ---\n${a.text}`)
				.join("\n\n");
			const out = await this.gateway.complete(tenant, {
				system:
					"You reconcile independent model answers into one answer: keep agreements, flag disagreements, and give the best combined conclusion. Be concise.",
				messages: [
					{ role: "user", content: `Question: ${prompt}\n\n${joined}` },
				],
			});
			synthesis = out.text;
		}
		const usage = answers.reduce(
			(acc, a) => ({
				inputTokens: acc.inputTokens + (a.usage?.inputTokens || 0),
				outputTokens: acc.outputTokens + (a.usage?.outputTokens || 0),
			}),
			{ inputTokens: 0, outputTokens: 0 },
		);
		if (session) {
			this.store.addMessage(session.id, {
				role: "assistant",
				content: synthesis,
				meta: { council: modelIds, promptVersion: "council" },
			});
		}
		this.store.audit(tenant.id, session?.userId || "council", "council.run", {
			models: modelIds,
			okCount: usable.length,
		});
		return { models: modelIds, answers, synthesis, usage };
	}

	// Subagents (SPEC B1 rest): a child session (parentId) with its own
	// transcript. The parent session gets only the subagent's final summary,
	// mirroring the Muse hatch layout (agents/agent-<uuid>/sessions/*.jsonl).
	async spawnSubagent({ tenant, session, task, useTools = false }) {
		const child = this.store.createSession({
			tenantId: tenant.id,
			userId: session.userId,
			role: session.role,
			parentId: session.id,
			title: `Subagent: ${String(task).slice(0, 60)}`,
		});
		this.store.audit(tenant.id, session.userId, "subagent.spawned", {
			sessionId: session.id,
			subagentId: child.id,
		});
		const out = useTools
			? await this.chatWithTools({ tenant, session: child, userText: task })
			: await this.chat({ tenant, session: child, userText: task });
		const summary = out.message?.content || out.content || "";
		// Background result delivery (MUSE_INTERNALS §1.1): the subagent's result
		// is written onto the result bus targeting the parent session, then
		// flushed into the parent's transcript now (this call is synchronous, so
		// the caller already holds the summary — the row is for later turns).
		// Routing through the bus means a crash between write and flush still
		// delivers on the parent's next turn instead of losing the result.
		this.store.addDelivery({
			tenantId: tenant.id,
			sessionId: session.id,
			kind: "subagent",
			refId: child.id,
			title: `Subagent: ${String(task).slice(0, 60)}`,
			content: String(summary).slice(0, 4000),
		});
		this.flushDeliveries(session.id);
		this.store.audit(tenant.id, session.userId, "subagent.done", {
			sessionId: session.id,
			subagentId: child.id,
			status: out.status || "completed",
		});
		return {
			subagent: child,
			status: out.status || "completed",
			summary: String(summary),
			approval: out.approval || null,
			checkpointId: out.checkpointId || null,
		};
	}

	transcript(sessionId) {
		return this.store
			.listMessages(sessionId)
			.map((m) =>
				JSON.stringify({
					ts: m.ts,
					role: m.role,
					content: m.content,
					meta: m.meta || null,
				}),
			)
			.join("\n");
	}

	// Objective workers (SPEC B1 part 3): scheduled goals that wake up, run a
	// chat turn in their own session, record the result, and reschedule.
	async runObjectives(tenant) {
		const now = new Date().toISOString();
		const due = this.store
			.listTasks(tenant.id)
			.filter(
				(t) =>
					t.objectivePrompt &&
					t.schedule &&
					t.nextRunAt &&
					t.nextRunAt <= now &&
					t.status !== "done",
			);
		const ran = [];
		for (const task of due) {
			let session = task.sessionId
				? this.store.getSession(task.sessionId)
				: null;
			if (!session) {
				session = this.store.createSession({
					tenantId: tenant.id,
					userId: "objective-worker",
					role: "coordinator",
					title: `Objective: ${task.title}`,
				});
			}
			const out = await this.chat({
				tenant,
				session,
				userText: task.objectivePrompt,
			});
			const result = String(out.message.content || "").slice(0, 2000);
			this.store.updateTask(task.id, {
				sessionId: session.id,
				status: "in-progress",
				lastRunAt: now,
				lastResult: result,
				nextRunAt: nextRun(task.schedule),
			});
			// Background result delivery (MUSE_INTERNALS §1.1): a finished
			// objective lands in the notifying session's context on ITS next
			// turn — the owner does not have to open the objective session or
			// poll `lastResult`. Skipped when the run session IS the notify
			// session (the chat turn already put the result there).
			const notify = task.notifySessionId;
			if (notify && notify !== session.id) {
				this.store.addDelivery({
					tenantId: tenant.id,
					sessionId: notify,
					kind: "objective",
					refId: task.id,
					title: task.title,
					content: result,
				});
			}
			this.store.audit(tenant.id, "objective-worker", "objective.ran", {
				taskId: task.id,
				sessionId: session.id,
				deliveredTo: notify && notify !== session.id ? notify : null,
			});
			ran.push({
				taskId: task.id,
				sessionId: session.id,
				messageId: out.message.id,
			});
		}
		return ran;
	}

	// Tool-loop turn client: kernel-native when the tenant uses the kernel
	// provider; otherwise a gateway-backed client (litellm/openai-compatible/
	// local providers with tool calling) that keeps tool inventory + execution
	// on the kernel's MCP surface. The tool loop therefore works with ANY
	// provider, not only the kernel.
	kernelFor(tenant) {
		if (tenant.provider?.kind === "kernel")
			return new KernelClient({
				baseUrl: tenant.provider.baseUrl,
				model: tenant.provider.model,
			});
		const provider = providerForTenant(tenant);
		if (typeof provider.completeTurn === "function")
			return new GatewayTurnClient({
				provider,
				toolHost: this.kernel,
				gateway: this.gateway,
				tenantId: tenant.id,
			});
		return this.kernel;
	}

	async chatWithTools({ tenant, session, userText, attachments }) {
		const folded = await this.foldTurnContent(tenant, userText, attachments);
		userText = folded.text;
		this.flushDeliveries(session.id);
		this.store.addMessage(session.id, { role: "user", content: folded.content });
		const history = modelMessages(
			await this.compactedHistory(
				tenant,
				this.withCachedCompaction(
					session,
					trimHistory(
						this.store
							.listMessages(session.id)
							.map((m) => ({
								role: m.role,
								content: m.content,
								ts: m.ts,
							})),
					),
				),
			),
		);
		const checkpoint = this.store.createCheckpoint({
			tenantId: tenant.id,
			sessionId: session.id,
			messages: history,
		});
		const tools = await this.kernelFor(tenant)
			.listTools()
			.catch(() => []);
		const memoryText = await this.memoryContext(tenant, session, userText);
		const gen = this.runToolLoop({ tenant, session, checkpoint, tools, memoryText });

		let step;
		while (!(step = await gen.next()).done) {
			/* events discarded in non-streaming mode */
		}
		this.scheduleFactExtraction(tenant, session, userText);
		return step.value;
	}

	// Streaming variant: yields delta / tool / approval_required / done events.
	async *chatWithToolsStream({ tenant, session, userText, attachments }) {
		const folded = await this.foldTurnContent(tenant, userText, attachments);
		userText = folded.text;
		this.flushDeliveries(session.id);
		this.store.addMessage(session.id, { role: "user", content: folded.content });
		const history = modelMessages(
			await this.compactedHistory(
				tenant,
				this.withCachedCompaction(
					session,
					trimHistory(
						this.store
							.listMessages(session.id)
							.map((m) => ({
								role: m.role,
								content: m.content,
								ts: m.ts,
							})),
					),
				),
			),
		);
		const checkpoint = this.store.createCheckpoint({
			tenantId: tenant.id,
			sessionId: session.id,
			messages: history,
		});
		const tools = await this.kernelFor(tenant)
			.listTools()
			.catch(() => []);
		const memoryText = await this.memoryContext(tenant, session, userText);
		yield* this.runToolLoop({
			tenant,
			session,
			checkpoint,
			tools,
			stream: true,
			memoryText,
		});
	}

	// Dispatch one tool call: connector.* goes through mcp-client (local, the
	// connector registry is backend state); everything else through the kernel.
	// Fail-closed by construction — an unregistered connector or a failed
	// handshake returns an error string the model can react to, never a throw.
	async dispatchToolCall(tenant, call) {
		try {
			if (call.name === "connector.list") {
				const connectors = this.store.listConnectors(tenant.id);
				return JSON.stringify(
					connectors.map((c) => ({ name: c.name, kind: c.kind })),
				);
			}
			if (call.name === "connector.tools" || call.name === "connector.call") {
				const c = this.store.getConnector(
					tenant.id,
					String(call.input?.connector || ""),
				);
				if (!c) return `Error: connector not found: ${call.input?.connector}`;
				const client = clientForConnector(c);
				try {
					await client.connect();
					if (call.name === "connector.tools") {
						const list = await client.listTools();
						return JSON.stringify(
							list.map((t) => ({
								name: t.name,
								description: t.description || null,
							})),
						);
					}
					const result = await client.callTool(
						String(call.input?.tool || ""),
						call.input?.arguments || {},
					);
					this.store.audit(tenant.id, "agent", "connector.tool_called", {
						name: c.name,
						tool: call.input?.tool,
						ok: !result?.isError,
					});
					return JSON.stringify(result);
				} catch (err) {
					if (call.name === "connector.call")
						this.store.audit(tenant.id, "agent", "connector.tool_called", {
							name: c.name,
							tool: call.input?.tool,
							ok: false,
						});
					return `Error: ${String(err?.message || err)}`;
				} finally {
					client.close();
				}
			}
		} catch (err) {
			return `Error: ${String(err?.message || err)}`;
		}
		// Tenant-local memory tools execute against the fact store (the
		// kernel cannot run them - it 503s "unsupported tool fallback").
		// Fail-soft like the connector paths above: an error string the
		// model can react to, never a throw that kills the loop.
		try {
		if (call.name === "memory.read") {
			const facts = await this.store.searchFacts(
				tenant.id,
				String(call.input?.query || ""),
				"*",
				Math.min(Number(call.input?.limit) || 10, 25),
			);
			return JSON.stringify(
				facts.map((f) => ({ key: f.key, value: f.value, source: f.source ?? null })),
			);
		}
		if (call.name === "memory.write") {
			const key = String(call.input?.key || "").trim();
			if (!key) return "Error: memory.write requires a key";
			const fact = await this.store.putFact({
				tenantId: tenant.id,
				role: "*",
				key,
				value: String(call.input?.value ?? ""),
				source: { kind: "tool", ref: "memory.write" },
			});
			return JSON.stringify({ ok: true, id: fact.id, key: fact.key });
		}
		if (call.name === "memory.explain") {
			const chain = this.store.explainFact(String(call.input?.id || ""));
			return JSON.stringify(chain ?? { error: "fact not found" });
		}
		if (call.name === "memory.forget") {
			const key = String(call.input?.key || "").trim();
			if (!key) return "Error: memory.forget requires a key";
			const target = this.store
				.getFacts(tenant.id, "*", { includeForgotten: true })
				.find((f) => f.key === key || f.key === `auto/${key}`);
			if (!target) return JSON.stringify({ ok: false, error: "fact not found" });
			this.store.retireFact(target.id);
			this.store.audit(tenant.id, session.userId, "memory.forgotten", { key: target.key });
			return JSON.stringify({ ok: true, key: target.key, forgotten: true });
		}
		// Tenant-local artifact tools (parity S2 canvas): create/read
		// against the tenant artifact store, fail-soft like memory above.
		if (call.name === "artifact.create") {
			const title = String(call.input?.title || "").trim();
			if (!title) return "Error: artifact.create requires a title";
			const a = this.store.createArtifact({
				tenantId: tenant.id,
				sessionId: call.input?.sessionId
					? String(call.input.sessionId)
					: null,
				title,
				kind: String(call.input?.kind || "markdown"),
				content: String(call.input?.content ?? ""),
			});
			this.store.audit(tenant.id, "agent", "artifact.created", {
				artifactId: a.id,
				title: a.title,
				kind: a.kind,
			});
			return JSON.stringify({
				ok: true,
				id: a.id,
				title: a.title,
				kind: a.kind,
			});
		}
		if (call.name === "artifact.read") {
			const a = this.store.getArtifact(String(call.input?.id || ""));
			if (!a || a.tenantId !== tenant.id)
				return "Error: artifact not found";
			return JSON.stringify({
				id: a.id,
				title: a.title,
				kind: a.kind,
				content: a.content,
				updatedAt: a.updatedAt,
			});
		}
		} catch (err) {
			return `Error: ${String(err?.message || err)}`;
		}
		const kernel = this.kernelFor(tenant);
		return await kernel
			.callTool(call.name, call.input)
			.catch((err) => `Error: ${String(err?.message || err)}`);
	}

	async *runToolLoop({ tenant, session, checkpoint, tools, stream = false, memoryText = "" }) {
		const kernel = this.kernelFor(tenant);
		const prompt = this.promptFor(tenant, session.role);
		const systemText = memoryText
			? `${prompt.text}\n\n${memoryText}`
			: prompt.text;
		// Agent-facing connector tools ride alongside kernel tools; the loop
		// dispatches them locally through mcp-client (see dispatchToolCall).
		const allTools = [...(tools || []), ...CONNECTOR_TOOL_DEFS, ...MEMORY_TOOL_DEFS, ...ARTIFACT_TOOL_DEFS];
		let messages = checkpoint.messages;
		let iteration = checkpoint.iteration || 0;
		while (iteration < MAX_TOOL_ITERATIONS) {
			iteration += 1;
			let turn;
			if (stream) {
				for await (const evt of kernel.streamTurn({
					system: systemText,
					messages,
					tools: allTools,
				})) {
					if (evt.type === "delta") yield { type: "delta", text: evt.text };
					if (evt.type === "turn") turn = evt;
				}
			} else {
				turn = await kernel.completeTurn({
					system: systemText,
					messages,
					tools: allTools,
				});
			}
			this.gateway.record(tenant.id, kernel.kind || "kernel", turn.usage, true);
			messages = [...messages, { role: "assistant", content: turn.content }];
			this.store.updateCheckpoint(checkpoint.id, { messages, iteration });
			if (!turn.toolCalls.length) {
				const msg = this.store.addMessage(session.id, {
					role: "assistant",
					content: turn.text,
					meta: {
						provider: kernel.kind || "kernel",
						promptVersion: prompt.version,
						toolLoop: true,
						iterations: iteration,
					},
				});
				this.store.updateCheckpoint(checkpoint.id, {
					status: "done",
					finalMessageId: msg.id,
					messages,
				});
				this.store.audit(tenant.id, session.userId, "chat.tool_loop.done", {
					sessionId: session.id,
					checkpointId: checkpoint.id,
					iterations: iteration,
				});
				const result = {
					status: "completed",
					message: msg,
					usage: turn.usage,
					checkpointId: checkpoint.id,
				};
				this.scheduleBackgroundCompaction(tenant, session);
				if (stream) yield { type: "done", ...result };
				return result;
			}
			// Handle tool calls one at a time so an approval pause never loses prior results.
			let paused = null;
			for (const call of turn.toolCalls) {
				const cls = classifyKernelTool(call.name, call.input);
				// Tenants without explicit role config run with the demo default: owner = all tools.
				const roleTools = tenant.roles?.[session.role]?.tools;
				const roleAllowed =
					!roleTools ||
					roleTools.includes("*") ||
					roleTools.includes(call.name);
				if (cls.requiresApproval) {
					const approval = this.store.createApproval({
						tenantId: tenant.id,
						sessionId: session.id,
						kind: cls.approvalKind,
						summary: `${call.name} requested by ${session.role} (agent tool loop)`,
						payload: {
							toolName: call.name,
							input: call.input,
							toolCallId: call.id,
							checkpointId: checkpoint.id,
							kernelTool: true,
						},
					});
					this.store.updateCheckpoint(checkpoint.id, {
						status: "awaiting_approval",
						pending: { approvalId: approval.id, toolCall: call },
						messages,
						iteration,
					});
					this.store.audit(
						tenant.id,
						session.userId,
						"tool.approval_requested",
						{
							toolName: call.name,
							approvalId: approval.id,
							checkpointId: checkpoint.id,
							// sessionId is the audit join key: the acceptance chain
							// (requested -> approved -> executed) must be reconstructable
							// from the audit trail alone, without store lookups.
							sessionId: session.id,
						},
					);
					// Push to subscribed clients (approvals are the owner's interrupt).
					this.push
						?.notifyAll({
							title: "AngelAgent: approval needed",
							body: approval.summary,
							url: "/",
						})
						.catch(() => {});
					paused = {
						status: "approval_required",
						approval,
						checkpointId: checkpoint.id,
					};
					if (stream)
						yield {
							type: "approval_required",
							approval,
							checkpointId: checkpoint.id,
						};
					break;
				}
				const resultText = !roleAllowed
					? `Error: role ${session.role} is not allowed to use tool ${call.name}`
					: await this.dispatchToolCall(tenant, call);
				if (stream)
					yield {
						type: "tool",
						name: call.name,
						status: roleAllowed ? "executed" : "denied",
					};
				this.store.audit(
					tenant.id,
					session.userId,
					roleAllowed ? "tool.executed" : "tool.denied",
					{
						toolName: call.name,
						checkpointId: checkpoint.id,
						sessionId: session.id,
					},
				);
				messages = [
					...messages,
					{
						role: "user",
						content: [
							{
								type: "tool_result",
								tool_use_id: call.id,
								content: String(resultText).slice(0, 8000),
							},
						],
					},
				];
				this.store.updateCheckpoint(checkpoint.id, { messages, iteration });
			}
			if (paused) return paused;
		}
		this.store.updateCheckpoint(checkpoint.id, {
			status: "error",
			messages,
			iteration,
		});
		return { status: "max_iterations", checkpointId: checkpoint.id };
	}

	// Resume a checkpoint paused on an approval. Approved: execute the tool
	// (connector calls go through mcp-client, kernel tools through the kernel)
	// and keep looping. Denied: feed the denial back as the tool result so the
	// model can adapt instead of hanging.
	async resumeAfterApproval({ tenant, session, approval }) {
		const checkpoint = this.store.getCheckpoint(approval.payload?.checkpointId);
		if (!checkpoint || checkpoint.status !== "awaiting_approval") return null;
		const call = checkpoint.pending?.toolCall;
		if (!call) return null;
		const resultText =
			approval.status === "approved"
				? await this.dispatchToolCall(tenant, call)
				: "Error: a human denied this tool call. Do not retry it; adapt your plan or ask the user.";
		this.store.audit(
			tenant.id,
			approval.decidedBy || "owner",
			approval.status === "approved" ? "tool.executed" : "tool.denied",
			{
				toolName: call.name,
				checkpointId: checkpoint.id,
				approvalId: approval.id,
				sessionId: approval.sessionId,
			},
		);
		const messages = [
			...checkpoint.messages,
			{
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: call.id,
						content: String(resultText).slice(0, 8000),
					},
				],
			},
		];
		this.store.updateCheckpoint(checkpoint.id, {
			status: "running",
			pending: null,
			messages,
		});
		const tools = await this.kernelFor(tenant).listTools().catch(() => []);
		const lastUser = [...(checkpoint.messages || [])]
			.reverse()
			.find((m) => m.role === "user" && typeof m.content === "string");
		const memoryText = await this.memoryContext(
			tenant,
			session,
			lastUser?.content || "",
		);
		const gen = this.runToolLoop({
			tenant,
			session,
			checkpoint: this.store.getCheckpoint(checkpoint.id),
			tools,
			memoryText,
		});
		let step;
		while (!(step = await gen.next()).done) {
			/* discard events */
		}
		return step.value;
	}

	// Tool attempt: gated by role scope; irreversible classes become approvals, never direct effects.
	requestTool({ tenant, session, toolName, summary, payload = {} }) {
		const check = toolAllowed(tenant, session.role, toolName);
		if (!check.allowed) {
			this.store.audit(tenant.id, session.userId, "tool.denied", {
				toolName,
				reason: check.reason,
			});
			return { status: "denied", reason: check.reason };
		}
		if (check.requiresApproval) {
			const approval = this.store.createApproval({
				tenantId: tenant.id,
				sessionId: session.id,
				kind: check.approvalKind,
				summary: summary || `${toolName} requested by ${session.role}`,
				payload: { toolName, ...payload },
			});
			this.store.audit(tenant.id, session.userId, "tool.approval_requested", {
				toolName,
				approvalId: approval.id,
				sessionId: session.id,
			});
			return { status: "approval_required", approval };
		}
		this.store.audit(tenant.id, session.userId, "tool.allowed", { toolName });
		return { status: "allowed", toolName };
	}

	decideApproval({ tenant, approvalId, decision, by }) {
		const a = this.store.decideApproval(approvalId, decision, by);
		if (a)
			// Audit under the APPROVAL's tenant, not the request-scoped one:
			// a decision belongs to the tenant that raised it, and a caller who
			// forgets ?tenant= must not silently move the evidence to another
			// tenant's audit trail (found in the tenant-zero proof).
			this.store.audit(a.tenantId || tenant.id, by, `approval.${decision}`, {
				approvalId,
				kind: a.kind,
				sessionId: a.sessionId,
			});
		return a;
	}

	// Scheduler / heartbeat (B5 hardening): claim due work (single-process
	// store makes the claim atomic), cap each tick, reschedule recurring
	// tasks, complete one-offs, then run due objective workers.
	async heartbeat(tenantId) {
		const now = new Date().toISOString();
		const MAX_PER_TICK = 20;
		const due = this.store
			.listTasks(tenantId)
			.filter(
				(t) =>
					!t.objectivePrompt &&
					t.schedule &&
					t.nextRunAt &&
					t.nextRunAt <= now &&
					t.status !== "done",
			)
			.slice(0, MAX_PER_TICK);
		for (const t of due) {
			const recurring = Boolean(t.schedule.everyMinutes);
			this.store.updateTask(t.id, {
				lastRunAt: now,
				status: recurring ? "todo" : "done",
				nextRunAt: recurring ? nextRun(t.schedule) : null,
			});
			this.store.audit(tenantId, "heartbeat", "task.due", {
				taskId: t.id,
				title: t.title,
				recurring,
			});
		}
		const tenant = this.store.getTenant(tenantId);
		const objectives = tenant ? await this.runObjectives(tenant) : [];
		return {
			dueTaskIds: due.map((t) => t.id),
			objectiveRuns: objectives.length,
			objectives,
		};
	}
}
