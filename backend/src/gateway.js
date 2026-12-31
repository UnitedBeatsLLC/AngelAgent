import { KernelClient } from "./kernel.js";

// Model gateway (ARCHITECTURE.md #8): provider adapters, routing/fallback, metering.
// Model-agnostic by design: tenants bring their own key (BYOK) or use platform routing.
// No third-party model name is ever surfaced as the product (tenant-facing copy rule).

export class MockProvider {
	constructor() {
		this.kind = "mock";
	}
	async complete({ system, messages }) {
		const last = [...messages].reverse().find((m) => m.role === "user");
		const text =
			`[mock] AngelAgent agent reply to: "${(last?.content || "").slice(0, 140)}" ` +
			`(system prompt ${system ? system.length : 0} chars, ${messages.length} messages). ` +
			"Configure an openai-compatible provider with a tenant key for live replies.";
		return {
			text,
			usage: {
				inputTokens:
					estimate(system) + estimate(messages.map((m) => m.content).join(" ")),
				outputTokens: estimate(text),
			},
		};
	}
}

export class OpenAICompatibleProvider {
	// Works with any OpenAI-compatible endpoint (hosted APIs and local servers alike).
	constructor({ baseUrl, apiKey, model, timeoutMs }) {
		this.kind = "openai-compatible";
		this.baseUrl = (baseUrl || "https://api.openai.com/v1").replace(/\/$/, "");
		this.apiKey = apiKey || "";
		this.model = model || "gpt-4o-mini";
		// Router timeout (consensus plan item 5): a hung provider must fail
		// LOUDLY at the timeout, never wedge the request forever. Injectable
		// so the fault harness can exercise the kill path in milliseconds.
		this.timeoutMs = timeoutMs ?? 30_000;
	}
	_headers() {
		return {
			"content-type": "application/json",
			...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
		};
	}
	async complete({ system, messages, model = null }) {
		const res = await fetch(`${this.baseUrl}/chat/completions`, {
			method: "POST",
			signal: AbortSignal.timeout(this.timeoutMs),
			headers: {
				"content-type": "application/json",
				...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
			},
			body: JSON.stringify({
				// model override: council-style multi-model calls need per-request
				// model selection on one configured provider (2026-12-08).
				model: model || this.model,
				messages: [
					...(system ? [{ role: "system", content: system }] : []),
					...messages.map((m) => ({ role: m.role, content: wireContent(m.content) })),
				],
			}),
		});
		if (!res.ok)
			throw new Error(
				`provider ${res.status}: ${(await res.text()).slice(0, 200)}`,
			);
		const data = await res.json();
		return {
			text: data.choices?.[0]?.message?.content || "",
			usage: {
				inputTokens:
					data.usage?.prompt_tokens ??
					estimate(messages.map((m) => m.content).join(" ")),
				outputTokens: data.usage?.completion_tokens ?? 0,
			},
		};
	}

	// One model turn with tool calling (OpenAI function-calling wire format).
	// Internal history is Anthropic-shaped (see KernelClient); convert on the
	// way in and normalize tool calls on the way out so the agent tool loop can
	// drive ANY provider, not only the kernel ("use with any LLM service").
	async completeTurn({ system, messages, tools = null }) {
		const res = await fetch(`${this.baseUrl}/chat/completions`, {
			method: "POST",
			signal: AbortSignal.timeout(this.timeoutMs),
			headers: this._headers(),
			body: JSON.stringify({
				model: this.model,
				messages: [
					...(system ? [{ role: "system", content: system }] : []),
					...toOpenAIMessages(messages),
				],
				...(tools?.length ? { tools: toOpenAITools(tools) } : {}),
			}),
		});
		if (!res.ok)
			throw new Error(
				`provider ${res.status}: ${(await res.text()).slice(0, 200)}`,
			);
		const data = await res.json();
		const msg = data.choices?.[0]?.message || {};
		return {
			text: msg.content || "",
			toolCalls: parseOpenAIToolCalls(msg),
			content: msg.content ? [{ type: "text", text: msg.content }] : [],
			stopReason: data.choices?.[0]?.finish_reason || null,
			usage: {
				inputTokens: data.usage?.prompt_tokens ?? 0,
				outputTokens: data.usage?.completion_tokens ?? 0,
			},
		};
	}

	// Streaming tool-call turn: text deltas as they arrive, tool_calls
	// fragments accumulated from `delta.tool_calls`, one final {type:'turn'}.
	async *streamTurn({ system, messages, tools = null }) {
		const res = await fetch(`${this.baseUrl}/chat/completions`, {
			method: "POST",
			signal: AbortSignal.timeout(this.timeoutMs),
			headers: this._headers(),
			body: JSON.stringify({
				model: this.model,
				stream: true,
				stream_options: { include_usage: true },
				messages: [
					...(system ? [{ role: "system", content: system }] : []),
					...toOpenAIMessages(messages),
				],
				...(tools?.length ? { tools: toOpenAITools(tools) } : {}),
			}),
		});
		if (!res.ok || !res.body)
			throw new Error(`provider ${res.status}: stream unavailable`);
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let text = "";
		const callAcc = new Map(); // index -> { id, name, args }
		let usage = {
			inputTokens: estimate(
				messages
					.map((m) => (typeof m.content === "string" ? m.content : ""))
					.join(" "),
			),
			outputTokens: 0,
		};
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const frames = buffer.split("\n\n");
			buffer = frames.pop() || "";
			for (const frame of frames) {
				for (const line of frame.split("\n")) {
					if (!line.startsWith("data:")) continue;
					const payload = line.slice(5).trim();
					if (payload === "[DONE]") continue;
					let evt;
					try {
						evt = JSON.parse(payload);
					} catch {
						continue;
					}
					const delta = evt.choices?.[0]?.delta || {};
					if (delta.content) {
						text += delta.content;
						usage.outputTokens += estimate(delta.content);
						yield { type: "delta", text: delta.content };
					}
					for (const tc of delta.tool_calls || []) {
						const slot = callAcc.get(tc.index ?? 0) || {
							id: "",
							name: "",
							args: "",
						};
						if (tc.id) slot.id = tc.id;
						if (tc.function?.name) slot.name += tc.function.name;
						if (tc.function?.arguments) slot.args += tc.function.arguments;
						callAcc.set(tc.index ?? 0, slot);
					}
					if (evt.usage)
						usage = {
							inputTokens: evt.usage.prompt_tokens ?? usage.inputTokens,
							outputTokens: evt.usage.completion_tokens ?? usage.outputTokens,
						};
				}
			}
		}
		const toolCalls = [...callAcc.values()].map((c, i) => ({
			id: c.id || `call_${i}`,
			name: c.name,
			input: safeJson(c.args),
		}));
		yield {
			type: "turn",
			text,
			toolCalls,
			content: [
				...(text ? [{ type: "text", text }] : []),
				...toolCalls.map((c) => ({
					type: "tool_use",
					id: c.id,
					name: c.name,
					input: c.input,
				})),
			],
			usage,
		};
	}

	// OpenAI-style SSE streaming (chat/completions with stream:true) - plain
	// text chat without tools; the tool-call variant is streamTurn above.
	async *streamComplete({ system, messages }) {
		const res = await fetch(`${this.baseUrl}/chat/completions`, {
			method: "POST",
			signal: AbortSignal.timeout(this.timeoutMs),
			headers: this._headers(),
			body: JSON.stringify({
				model: this.model,
				stream: true,
				messages: [
					...(system ? [{ role: "system", content: system }] : []),
					...messages.map((m) => ({ role: m.role, content: wireContent(m.content) })),
				],
			}),
		});
		if (!res.ok || !res.body)
			throw new Error(`provider ${res.status}: stream unavailable`);
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let usage = {
			inputTokens: estimate(
				messages
					.map((m) => (typeof m.content === "string" ? m.content : ""))
					.join(" "),
			),
			outputTokens: 0,
		};
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const frames = buffer.split("\n\n");
			buffer = frames.pop() || "";
			for (const frame of frames) {
				for (const line of frame.split("\n")) {
					if (!line.startsWith("data:")) continue;
					const payload = line.slice(5).trim();
					if (payload === "[DONE]") continue;
					let evt;
					try {
						evt = JSON.parse(payload);
					} catch {
						continue;
					}
					const text = evt.choices?.[0]?.delta?.content || "";
					if (text) {
						usage.outputTokens += estimate(text);
						yield { type: "delta", text };
					}
					if (evt.usage)
						usage = {
							inputTokens: evt.usage.prompt_tokens ?? usage.inputTokens,
							outputTokens: evt.usage.completion_tokens ?? usage.outputTokens,
						};
				}
			}
		}
		yield { type: "done", usage };
	}
}

// One message content for the OpenAI wire: strings pass through; block
// arrays convert text blocks and IMAGE blocks (Anthropic shape ->
// image_url data URIs) so vision attachments reach multimodal models
// (2026-12-31 vision pass-through). Other block types are dropped here;
// tool-shaped histories go through toOpenAIMessages instead.
export function wireContent(content) {
	if (typeof content === "string" || content == null) return content ?? "";
	if (!Array.isArray(content)) return String(content);
	const parts = [];
	for (const b of content) {
		if (b?.type === "text" && b.text) parts.push({ type: "text", text: b.text });
		else if (b?.type === "image" && b.source?.data)
			parts.push({
				type: "image_url",
				image_url: {
					url: `data:${b.source.media_type || "image/png"};base64,${b.source.data}`,
				},
			});
	}
	if (!parts.length) return "";
	if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
	return parts;
}
// ---- internal (Anthropic-shaped) <-> OpenAI wire conversion ----

function safeJson(s) {
	try {
		return JSON.parse(s || "{}");
	} catch {
		return {};
	}
}

// Kernel-shaped tools (name/description/input_schema) -> OpenAI function tools.
export function toOpenAITools(tools) {
	return tools.map((t) => ({
		type: "function",
		function: {
			name: t.name,
			description: t.description || "",
			parameters: t.input_schema ||
				t.inputSchema || { type: "object", properties: {} },
		},
	}));
}

// Internal history -> OpenAI messages. Handles: string content; assistant
// block arrays with tool_use (merged into ONE assistant message with content
// + tool_calls); user tool_result blocks (-> role 'tool').
export function toOpenAIMessages(messages) {
	const out = [];
	for (const m of messages) {
		if (typeof m.content === "string" || m.content == null) {
			out.push({ role: m.role, content: m.content ?? "" });
			continue;
		}
		const blocks = Array.isArray(m.content) ? m.content : [];
		for (const b of blocks) {
			if (b.type === "tool_result") {
				out.push({
					role: "tool",
					tool_call_id: b.tool_use_id,
					content:
						typeof b.content === "string"
							? b.content
							: JSON.stringify(b.content ?? ""),
				});
			}
		}
		const text = blocks
			.filter((b) => b.type === "text" && b.text)
			.map((b) => b.text)
			.join("");
		const imageParts = blocks
			.filter((b) => b.type === "image" && b.source?.data)
			.map((b) => ({
				type: "image_url",
				image_url: {
					url: `data:${b.source.media_type || "image/png"};base64,${b.source.data}`,
				},
			}));
		const calls = blocks
			.filter((b) => b.type === "tool_use")
			.map((b) => ({
				id: b.id,
				type: "function",
				function: { name: b.name, arguments: JSON.stringify(b.input || {}) },
			}));
		if (text || calls.length || imageParts.length) {
			out.push({
				role: m.role,
				content: imageParts.length
					? [...(text ? [{ type: "text", text }] : []), ...imageParts]
					: text || null,
				...(calls.length ? { tool_calls: calls } : {}),
			});
		}
	}
	return out;
}

export function parseOpenAIToolCalls(message) {
	return (message.tool_calls || []).map((tc, i) => ({
		id: tc.id || `call_${i}`,
		name: tc.function?.name || "",
		input: safeJson(tc.function?.arguments),
	}));
}

// Turn client for NON-kernel providers: generation through the tenant's
// provider (litellm/openai-compatible/local), tool inventory + execution
// through the kernel's MCP surface. Same interface as KernelClient so the
// agent tool loop is provider-agnostic.
export class GatewayTurnClient {
	constructor({ provider, toolHost, gateway = null, tenantId = "" }) {
		// Tool turns carry the full tool inventory and legitimately run
		// longer than plain chat turns: the 30s chat timeout aborted
		// approval resumes mid-loop (live failure 2026-12-31: decide ->
		// 500 "operation was aborted due to timeout" after a ~30s turn).
		// Turn clients get a 120s floor. providerForTenant mints a fresh
		// provider per call, so this never widens plain-chat timeouts.
		if (provider && typeof provider.timeoutMs === "number")
			provider.timeoutMs = Math.max(provider.timeoutMs, 120_000);
		this.provider = provider;
		this.toolHost = toolHost; // KernelClient for listTools/callTool
		this.gateway = gateway;
		this.tenantId = tenantId;
		this.kind = provider.kind;
	}
	async listTools(limit = 32) {
		return this.toolHost.listTools(limit);
	}
	async callTool(name, args = {}) {
		return this.toolHost.callTool(name, args);
	}
	async completeTurn({ system, messages, tools = null }) {
		// Metering happens once at the tool-loop level (agent.js runToolLoop);
		// recording here too would double-count every turn.
		try {
			return await this.provider.completeTurn({ system, messages, tools });
		} catch (err) {
			// One retry on a timeout/abort: the retry lands on the warmed
			// provider path (same doctrine as the 2026-12-29 fallback
			// hardening). Any other error is the provider's real answer.
			const msg = String(err?.message || err);
			if (err?.name !== "AbortError" && !/abort|timeout/i.test(msg)) throw err;
			return await this.provider.completeTurn({ system, messages, tools });
		}
	}
	async *streamTurn({ system, messages, tools = null }) {
		yield* this.provider.streamTurn({ system, messages, tools });
	}
}

// Local model server (Ollama / LM Studio / llama.cpp / vLLM): each exposes an
// OpenAI-compatible /chat/completions, so the wire contract is shared with
// OpenAICompatibleProvider. What is genuinely different is the default endpoint
// and that no API key is expected. It is its own `kind` so a tenant can select
// "local" and so callers can probe availability without attempting a completion.
export class LocalProvider extends OpenAICompatibleProvider {
	constructor({ baseUrl, model, apiKey } = {}) {
		super({
			baseUrl: baseUrl || "http://127.0.0.1:11434/v1",
			apiKey: apiKey || "",
			model: model || "llama3.1",
		});
		this.kind = "local";
	}

	// Liveness probe: never throws. A local server being absent is an expected
	// state (the model may simply not be running yet), not an error to surface,
	// so this reports a boolean instead of rejecting.
	async available(timeoutMs = 1500) {
		try {
			const res = await fetch(`${this.baseUrl}/models`, {
				signal: AbortSignal.timeout(timeoutMs),
				...(this.apiKey
					? { headers: { authorization: `Bearer ${this.apiKey}` } }
					: {}),
			});
			return res.ok;
		} catch {
			return false;
		}
	}
}

export function providerForTenant(tenant, env = process.env) {
	const p = tenant?.provider || { kind: "mock" };
	if (p.kind === "kernel") {
		return new KernelClient({
			baseUrl: p.baseUrl || env.ANGELAGENT_KERNEL_URL,
			model: p.model || env.ANGELAGENT_KERNEL_MODEL,
		});
	}
	if (p.kind === "litellm") {
		// LiteLLM proxy (SPEC B2): OpenAI-compatible front for every provider,
		// with its own routing/fallback/metering. Default local proxy :4000.
		const provider = new OpenAICompatibleProvider({
			baseUrl: p.baseUrl || env.LITELLM_BASE_URL || "http://127.0.0.1:4000/v1",
			apiKey: p.apiKey || env.LITELLM_API_KEY || "",
			model: p.model || env.LITELLM_MODEL,
		});
		provider.kind = "litellm";
		return provider;
	}
	if (p.kind === "openai-compatible") {
		return new OpenAICompatibleProvider({
			baseUrl: p.baseUrl || env.ANGELAGENT_PROVIDER_BASE_URL,
			apiKey: p.apiKey || env.ANGELAGENT_PROVIDER_API_KEY || "",
			model: p.model || env.ANGELAGENT_PROVIDER_MODEL,
		});
	}
	if (p.kind === "local" || p.kind === "ollama") {
		return new LocalProvider({
			baseUrl:
				p.baseUrl ||
				env.ANGELAGENT_LOCAL_BASE_URL ||
				"http://127.0.0.1:11434/v1",
			apiKey: p.apiKey || env.ANGELAGENT_LOCAL_API_KEY || "",
			model: p.model || env.ANGELAGENT_LOCAL_MODEL,
		});
	}
	return new MockProvider();
}

// A tenant may declare a fallback provider (same shape as `provider`)
// under provider.fallback. The Gateway tries it before the mock last
// resort when the primary fails. Returns null when none is declared.
export function fallbackProviderForTenant(tenant, env = process.env) {
	const f = tenant?.provider?.fallback;
	if (!f || typeof f !== "object") return null;
	const provider = providerForTenant({ provider: f }, env);
	const usable = provider.kind === "mock" ? null : provider;
	if (!usable) return null;
	// Fallback hardening (2026-12-29): the Bifrost Cohere leg can stall
	// cold - observed >30s repeatedly and >120s once on 2026-12-29 -
	// while warm calls answer in ~0.2s. The default 30s provider timeout
	// therefore dropped the fallback to the mock last resort. A fallback
	// only fires when the primary is already down, so a longer wait and
	// one retry (the retry lands on the warmed path) beat a mock answer.
	if (typeof provider.timeoutMs === "number") provider.timeoutMs = 120_000;
	const origComplete = provider.complete.bind(provider);
	provider.complete = async (args) => {
		try {
			return await origComplete(args);
		} catch (e) {
			return await origComplete(args);
		}
	};
	return provider;
}

// Vision turns are slower: an image payload plus a full system prompt
// pushed MiMo past the 30s chat timeout (live failure 2026-12-31: the
// vision proof fell back to a mock answer). When a turn carries image
// blocks, floor the provider timeout at 120s for that call. Providers
// are minted per call, so the bump never leaks into other turns.
export function applyTurnTimeout(provider, messages) {
	const hasImage = (messages || []).some(
		(m) =>
			Array.isArray(m.content) &&
			m.content.some((b) => b?.type === "image"),
	);
	if (hasImage && provider && typeof provider.timeoutMs === "number")
		provider.timeoutMs = Math.max(provider.timeoutMs, 120_000);
	return provider;
}
// Gateway with ordered fallback + per-tenant metering records.
export class Gateway {
	constructor(store) {
		this.store = store;
		this.meter = [];
	}

	// Streaming completion: yields delta/done events. Providers without a
	// stream implementation degrade to one delta carrying the full text.
	async *streamComplete(tenant, { system, messages }) {
		const primary = applyTurnTimeout(providerForTenant(tenant), messages);
		try {
			if (typeof primary.streamComplete === "function") {
				let usage = { inputTokens: 0, outputTokens: 0 };
				for await (const evt of primary.streamComplete({ system, messages })) {
					if (evt.type === "done") usage = evt.usage || usage;
					else yield evt;
				}
				this.record(tenant.id, primary.kind, usage, true);
				yield { type: "done", usage, fallback: false };
				return;
			}
			const out = await primary.complete({ system, messages });
			this.record(tenant.id, primary.kind, out.usage, true);
			yield { type: "delta", text: out.text };
			yield { type: "done", usage: out.usage, fallback: false };
		} catch (err) {
			this.record(
				tenant.id,
				primary.kind,
				null,
				false,
				String(err.message || err),
			);
			const configuredFallback = fallbackProviderForTenant(tenant);
			if (configuredFallback) {
				try {
					const out = await configuredFallback.complete({ system, messages });
					this.record(tenant.id, configuredFallback.kind, out.usage, true, "fallback");
					yield { type: "delta", text: out.text };
					yield { type: "done", usage: out.usage, fallback: true };
					return;
				} catch (fbErr) {
					this.record(tenant.id, configuredFallback.kind, null, false, String(fbErr.message || fbErr));
				}
			}
			if (primary.kind !== "mock") {
				const fallback = new MockProvider();
				const out = await fallback.complete({ system, messages });
				this.record(tenant.id, "mock", out.usage, true, "fallback");
				yield { type: "delta", text: out.text };
				yield { type: "done", usage: out.usage, fallback: true };
				return;
			}
			throw err;
		}
	}
	async complete(tenant, { system, messages, model = null, strict = false }) {
		const primary = applyTurnTimeout(providerForTenant(tenant), messages);
		try {
			const out = await primary.complete({ system, messages, model });
			this.record(tenant.id, primary.kind, out.usage, true);
			return out;
		} catch (err) {
			this.record(
				tenant.id,
				primary.kind,
				null,
				false,
				String(err.message || err),
			);
			// A configured fallback is a REAL provider (e.g. Cohere via
			// Bifrost): unlike the mock, its answer is genuine output, so it
			// is attempted even for strict callers.
			const configuredFallback = fallbackProviderForTenant(tenant);
			if (configuredFallback) {
				try {
					const out = await configuredFallback.complete({ system, messages, model });
					this.record(tenant.id, configuredFallback.kind, out.usage, true, "fallback");
					return { ...out, fallback: true };
				} catch (fbErr) {
					this.record(tenant.id, configuredFallback.kind, null, false, String(fbErr.message || fbErr));
				}
			}
			// strict=true (council answers, 2026-12-08): a mock fallback answer is
			// worse than a failure when the text gets RECONCILED as real output.
			if (!strict && primary.kind !== "mock") {
				const fallback = new MockProvider();
				const out = await fallback.complete({ system, messages, model });
				this.record(tenant.id, "mock", out.usage, true, "fallback");
				return { ...out, fallback: true };
			}
			throw err;
		}
	}
	record(tenantId, provider, usage, ok, note = "") {
		this.meter.push({
			ts: new Date().toISOString(),
			tenantId,
			provider,
			usage,
			ok,
			note,
		});
		this.store?.audit(
			tenantId,
			"gateway",
			ok ? "model.complete" : "model.error",
			{ provider, usage, note },
		);
	}
}

const estimate = (s) => Math.ceil(String(s || "").length / 4);
