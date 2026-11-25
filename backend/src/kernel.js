// TormentNexus kernel client (docs/SPEC.md B1: runtime = TormentNexus Go kernel
// + Node tenant API). The kernel (HyperNexus/ submodule, Go sidecar on :7778)
// exposes an Anthropic-style inference surface (/v1/messages, /v1/models),
// MCP tool routing, and L1/L2 memory. This client is the one place IronBeat
// speaks to it; everything else goes through the Gateway provider interface.
//
// Env: IRONBEAT_KERNEL_URL (default http://127.0.0.1:7778),
//      IRONBEAT_KERNEL_MODEL (default model id when a tenant names none).

export const DEFAULT_KERNEL_URL = 'http://127.0.0.1:7778';

export class KernelClient {
  constructor({ baseUrl, model, timeoutMs = 60000 } = {}) {
    this.kind = 'kernel';
    this.baseUrl = (baseUrl || process.env.IRONBEAT_KERNEL_URL || DEFAULT_KERNEL_URL).replace(/\/$/, '');
    this.model = model || process.env.IRONBEAT_KERNEL_MODEL || 'muse-spark-1.3-contributor';
    this.timeoutMs = timeoutMs;
  }

  async health() {
    try {
      const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) return { ok: false, baseUrl: this.baseUrl, error: `kernel ${res.status}` };
      const body = await res.json().catch(() => ({}));
      return { ok: true, baseUrl: this.baseUrl, service: body.service || 'hypernexus-go', version: body.version || null };
    } catch (err) {
      return { ok: false, baseUrl: this.baseUrl, error: String(err?.message || err) };
    }
  }

  payload({ system, messages, stream = false }) {
    return {
      model: this.model,
      max_tokens: 4096,
      ...(system ? { system } : {}),
      messages: messages.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
      ...(stream ? { stream: true } : {}),
    };
  }

  // Non-streaming completion (Anthropic-style response -> { text, usage }).
  async complete({ system, messages }) {
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(this.payload({ system, messages })),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`kernel ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    return {
      text,
      usage: {
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      },
    };
  }

  // Streaming completion: yields { type: 'delta', text } then a final
  // { type: 'done', usage }. Parses Anthropic-style SSE (content_block_delta).
  async *streamComplete({ system, messages }) {
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(this.payload({ system, messages, stream: true })),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok || !res.body) throw new Error(`kernel ${res.status}: stream unavailable`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let usage = { inputTokens: 0, outputTokens: 0 };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';
      for (const frame of frames) {
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let evt;
          try { evt = JSON.parse(line.slice(5).trim()); } catch { continue; }
          if (evt.type === 'content_block_delta' && evt.delta?.type === 'text_delta' && evt.delta.text) {
            yield { type: 'delta', text: evt.delta.text };
          } else if (evt.type === 'message_start' && evt.message?.usage) {
            usage.inputTokens = evt.message.usage.input_tokens ?? usage.inputTokens;
          } else if (evt.type === 'message_delta' && evt.usage) {
            usage.outputTokens = evt.usage.output_tokens ?? usage.outputTokens;
          }
        }
      }
    }
    yield { type: 'done', usage };
  }
}
