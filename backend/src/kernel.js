// TormentNexus kernel client (docs/SPEC.md B1: runtime = TormentNexus Go kernel
// + Node tenant API). The kernel (HyperNexus/ submodule, Go sidecar on :7778)
// exposes an Anthropic-style inference surface (/v1/messages, /v1/models),
// MCP tool routing, and L1/L2 memory. This client is the one place AngelAgent
// speaks to it; everything else goes through the Gateway provider interface.
//
// Env: ANGELAGENT_KERNEL_URL (default http://127.0.0.1:7778),
//      ANGELAGENT_KERNEL_MODEL (default model id when a tenant names none).

export const DEFAULT_KERNEL_URL = 'http://127.0.0.1:7778';

export class KernelClient {
  constructor({ baseUrl, model, timeoutMs = 60000 } = {}) {
    this.kind = 'kernel';
    this.baseUrl = (baseUrl || process.env.ANGELAGENT_KERNEL_URL || DEFAULT_KERNEL_URL).replace(/\/$/, '');
    this.model = model || process.env.ANGELAGENT_KERNEL_MODEL || 'muse-spark-1.3-contributor';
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

  payload({ system, messages, stream = false, tools = null }) {
    return {
      model: this.model,
      max_tokens: 4096,
      ...(system ? { system } : {}),
      // Messages may carry Anthropic content blocks (tool_use / tool_result);
      // plain string content passes through as-is.
      messages: messages.map(m => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: Array.isArray(m.content) ? m.content : String(m.content || ''),
      })),
      ...(tools?.length ? { tools } : {}),
      ...(stream ? { stream: true } : {}),
    };
  }

  // MCP tool inventory from the kernel, shaped for Anthropic tool use.
  async listTools(limit = 32) {
    const res = await fetch(`${this.baseUrl}/api/mcp/tools`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`kernel tools ${res.status}`);
    const data = await res.json();
    const tools = (data.data || []).filter(t => t.name && (t.inputSchema || t.input_schema));
    return tools.slice(0, limit).map(t => ({
      name: t.name,
      description: String(t.description || '').slice(0, 300),
      input_schema: t.inputSchema || t.input_schema,
    }));
  }

  // Execute one MCP tool through the kernel. Returns joined text content.
  async callTool(name, args = {}) {
    const res = await fetch(`${this.baseUrl}/api/mcp/tools/call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, arguments: args }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`kernel tool ${name} ${res.status}`);
    const data = await res.json();
    const blocks = data.data?.content || data.content || [];
    return blocks.filter(b => b.type === 'text').map(b => b.text).join('\n') || JSON.stringify(data.data ?? data).slice(0, 4000);
  }

  // One model turn that may request tools. Returns text + parsed tool calls.
  async completeTurn({ system, messages, tools = null }) {
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(this.payload({ system, messages, tools })),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`kernel ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const content = data.content || [];
    return {
      text: content.filter(b => b.type === 'text').map(b => b.text).join(''),
      toolCalls: content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input || {} })),
      content,
      stopReason: data.stop_reason || null,
      usage: { inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 },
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

  // Streaming turn that may request tools (SPEC B1 part 3). Yields text
  // deltas as they arrive, then one final { type:'turn', text, toolCalls,
  // content, usage } with content blocks reassembled from the SSE stream
  // (tool_use input arrives as partial JSON deltas).
  async *streamTurn({ system, messages, tools = null }) {
    const res = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(this.payload({ system, messages, tools, stream: true })),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok || !res.body) throw new Error(`kernel ${res.status}: stream unavailable`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const blocks = new Map(); // index -> { type, text? , id?, name?, json }
    let usage = { inputTokens: 0, outputTokens: 0 };
    const handle = (evt) => {
      if (evt.type === 'message_start' && evt.message?.usage) usage.inputTokens = evt.message.usage.input_tokens ?? usage.inputTokens;
      if (evt.type === 'message_delta' && evt.usage) usage.outputTokens = evt.usage.output_tokens ?? usage.outputTokens;
      if (evt.type === 'content_block_start') {
        const b = evt.content_block || {};
        blocks.set(evt.index, b.type === 'tool_use'
          ? { type: 'tool_use', id: b.id, name: b.name, json: '' }
          : { type: 'text', text: '' });
      }
      if (evt.type === 'content_block_delta') {
        const blk = blocks.get(evt.index);
        if (!blk) return null;
        if (evt.delta?.type === 'text_delta' && evt.delta.text) {
          blk.text = (blk.text || '') + evt.delta.text;
          return { type: 'delta', text: evt.delta.text };
        }
        if (evt.delta?.type === 'input_json_delta') blk.json += evt.delta.partial_json || '';
      }
      return null;
    };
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
          const out = handle(evt);
          if (out) yield out;
        }
      }
    }
    const content = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => {
      if (b.type === 'tool_use') {
        let input = {};
        try { input = b.json ? JSON.parse(b.json) : {}; } catch { input = {}; }
        return { type: 'tool_use', id: b.id, name: b.name, input };
      }
      return { type: 'text', text: b.text || '' };
    });
    yield {
      type: 'turn',
      text: content.filter(b => b.type === 'text').map(b => b.text).join(''),
      toolCalls: content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input })),
      content, usage,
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
