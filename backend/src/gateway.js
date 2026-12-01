import { KernelClient } from './kernel.js';

// Model gateway (ARCHITECTURE.md #8): provider adapters, routing/fallback, metering.
// Model-agnostic by design: tenants bring their own key (BYOK) or use platform routing.
// No third-party model name is ever surfaced as the product (tenant-facing copy rule).

export class MockProvider {
  constructor() { this.kind = 'mock'; }
  async complete({ system, messages }) {
    const last = [...messages].reverse().find(m => m.role === 'user');
    const text = `[mock] AngelAgent agent reply to: "${(last?.content || '').slice(0, 140)}" ` +
      `(system prompt ${system ? system.length : 0} chars, ${messages.length} messages). ` +
      'Configure an openai-compatible provider with a tenant key for live replies.';
    return { text, usage: { inputTokens: estimate(system) + estimate(messages.map(m => m.content).join(' ')), outputTokens: estimate(text) } };
  }
}

export class OpenAICompatibleProvider {
  // Works with any OpenAI-compatible endpoint (hosted APIs and local servers alike).
  constructor({ baseUrl, apiKey, model }) {
    this.kind = 'openai-compatible';
    this.baseUrl = (baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    this.apiKey = apiKey || '';
    this.model = model || 'gpt-4o-mini';
  }
  async complete({ system, messages }) {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
      body: JSON.stringify({
        model: this.model,
        messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
      }),
    });
    if (!res.ok) throw new Error(`provider ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    return {
      text: data.choices?.[0]?.message?.content || '',
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? estimate(messages.map(m => m.content).join(' ')),
        outputTokens: data.usage?.completion_tokens ?? 0,
      },
    };
  }

  // OpenAI-style SSE streaming (chat/completions with stream:true).
  async *streamComplete({ system, messages }) {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}) },
      body: JSON.stringify({
        model: this.model,
        stream: true,
        messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
      }),
    });
    if (!res.ok || !res.body) throw new Error(`provider ${res.status}: stream unavailable`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let usage = { inputTokens: estimate(messages.map(m => m.content).join(' ')), outputTokens: 0 };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';
      for (const frame of frames) {
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          let evt;
          try { evt = JSON.parse(payload); } catch { continue; }
          const text = evt.choices?.[0]?.delta?.content || '';
          if (text) { usage.outputTokens += estimate(text); yield { type: 'delta', text }; }
          if (evt.usage) usage = { inputTokens: evt.usage.prompt_tokens ?? usage.inputTokens, outputTokens: evt.usage.completion_tokens ?? usage.outputTokens };
        }
      }
    }
    yield { type: 'done', usage };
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
      baseUrl: baseUrl || 'http://127.0.0.1:11434/v1',
      apiKey: apiKey || '',
      model: model || 'llama3.1',
    });
    this.kind = 'local';
  }

  // Liveness probe: never throws. A local server being absent is an expected
  // state (the model may simply not be running yet), not an error to surface,
  // so this reports a boolean instead of rejecting.
  async available(timeoutMs = 1500) {
    try {
      const res = await fetch(`${this.baseUrl}/models`, {
        signal: AbortSignal.timeout(timeoutMs),
        ...(this.apiKey ? { headers: { authorization: `Bearer ${this.apiKey}` } } : {}),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

export function providerForTenant(tenant, env = process.env) {
  const p = tenant?.provider || { kind: 'mock' };
  if (p.kind === 'kernel') {
    return new KernelClient({ baseUrl: p.baseUrl || env.ANGELAGENT_KERNEL_URL, model: p.model || env.ANGELAGENT_KERNEL_MODEL });
  }
  if (p.kind === 'litellm') {
    // LiteLLM proxy (SPEC B2): OpenAI-compatible front for every provider,
    // with its own routing/fallback/metering. Default local proxy :4000.
    const provider = new OpenAICompatibleProvider({
      baseUrl: p.baseUrl || env.LITELLM_BASE_URL || 'http://127.0.0.1:4000/v1',
      apiKey: p.apiKey || env.LITELLM_API_KEY || '',
      model: p.model || env.LITELLM_MODEL,
    });
    provider.kind = 'litellm';
    return provider;
  }
  if (p.kind === 'openai-compatible') {
    return new OpenAICompatibleProvider({
      baseUrl: p.baseUrl || env.ANGELAGENT_PROVIDER_BASE_URL,
      apiKey: p.apiKey || env.ANGELAGENT_PROVIDER_API_KEY || '',
      model: p.model || env.ANGELAGENT_PROVIDER_MODEL,
    });
  }
  if (p.kind === 'local' || p.kind === 'ollama') {
    return new LocalProvider({
      baseUrl: p.baseUrl || env.ANGELAGENT_LOCAL_BASE_URL || 'http://127.0.0.1:11434/v1',
      apiKey: p.apiKey || env.ANGELAGENT_LOCAL_API_KEY || '',
      model: p.model || env.ANGELAGENT_LOCAL_MODEL,
    });
  }
  return new MockProvider();
}

// Gateway with ordered fallback + per-tenant metering records.
export class Gateway {
  constructor(store) { this.store = store; this.meter = []; }

  // Streaming completion: yields delta/done events. Providers without a
  // stream implementation degrade to one delta carrying the full text.
  async *streamComplete(tenant, { system, messages }) {
    const primary = providerForTenant(tenant);
    try {
      if (typeof primary.streamComplete === 'function') {
        let usage = { inputTokens: 0, outputTokens: 0 };
        for await (const evt of primary.streamComplete({ system, messages })) {
          if (evt.type === 'done') usage = evt.usage || usage;
          else yield evt;
        }
        this.record(tenant.id, primary.kind, usage, true);
        yield { type: 'done', usage, fallback: false };
        return;
      }
      const out = await primary.complete({ system, messages });
      this.record(tenant.id, primary.kind, out.usage, true);
      yield { type: 'delta', text: out.text };
      yield { type: 'done', usage: out.usage, fallback: false };
    } catch (err) {
      this.record(tenant.id, primary.kind, null, false, String(err.message || err));
      if (primary.kind !== 'mock') {
        const fallback = new MockProvider();
        const out = await fallback.complete({ system, messages });
        this.record(tenant.id, 'mock', out.usage, true, 'fallback');
        yield { type: 'delta', text: out.text };
        yield { type: 'done', usage: out.usage, fallback: true };
        return;
      }
      throw err;
    }
  }
  async complete(tenant, { system, messages }) {
    const primary = providerForTenant(tenant);
    try {
      const out = await primary.complete({ system, messages });
      this.record(tenant.id, primary.kind, out.usage, true);
      return out;
    } catch (err) {
      this.record(tenant.id, primary.kind, null, false, String(err.message || err));
      if (primary.kind !== 'mock') {
        const fallback = new MockProvider();
        const out = await fallback.complete({ system, messages });
        this.record(tenant.id, 'mock', out.usage, true, 'fallback');
        return { ...out, fallback: true };
      }
      throw err;
    }
  }
  record(tenantId, provider, usage, ok, note = '') {
    this.meter.push({ ts: new Date().toISOString(), tenantId, provider, usage, ok, note });
    this.store?.audit(tenantId, 'gateway', ok ? 'model.complete' : 'model.error', { provider, usage, note });
  }
}

const estimate = s => Math.ceil(String(s || '').length / 4);
