import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KernelClient } from '../src/kernel.js';

// Stub TormentNexus kernel: Anthropic-style /v1/messages (JSON + SSE), /health.
const stub = createServer((req, res) => {
  let raw = '';
  req.on('data', c => raw += c);
  req.on('end', () => {
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, service: 'hypernexus-go', version: 'stub' })); }
    if (req.url === '/api/mcp/tools') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [
        { name: 'echo', description: 'Echo a message', inputSchema: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] } },
        { name: 'send_message_external', description: 'Send a message outside', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      ] }));
    }
    if (req.url === '/api/mcp/tools/call') {
      const b = raw ? JSON.parse(raw) : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ success: true, data: { content: [{ type: 'text', text: `called ${b.name} ${JSON.stringify(b.arguments || {})}` }] } }));
    }
    if (req.url === '/v1/messages') {
      const b = raw ? JSON.parse(raw) : {};
      if (b.tools?.length) {
        const hasResult = (b.messages || []).some(m => Array.isArray(m.content) && m.content.some(x => x.type === 'tool_result'));
        res.writeHead(200, { 'content-type': 'application/json' });
        if (hasResult) {
          const last = [...b.messages].reverse().find(m => Array.isArray(m.content));
          const resultText = last.content.find(x => x.type === 'tool_result')?.content || '';
          return res.end(JSON.stringify({ content: [{ type: 'text', text: `final after tool: ${resultText}` }], stop_reason: 'end_turn', usage: { input_tokens: 3, output_tokens: 4 } }));
        }
        const userText = String([...(b.messages || [])].reverse().find(m => m.role === 'user')?.content || '');
        const call = userText.includes('danger')
          ? { type: 'tool_use', id: 'call-danger', name: 'send_message_external', input: { text: 'hello outside' } }
          : { type: 'tool_use', id: 'call-echo', name: 'echo', input: { message: 'ping' } };
        return res.end(JSON.stringify({ content: [call], stop_reason: 'tool_use', usage: { input_tokens: 3, output_tokens: 1 } }));
      }
      if (b.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n');
        res.write('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello "}}\n\n');
        res.write('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"kernel"}}\n\n');
        res.write('data: {"type":"message_delta","usage":{"output_tokens":2}}\n\n');
        return res.end('data: {"type":"message_stop"}\n\n');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ content: [{ type: 'text', text: 'kernel reply' }], usage: { input_tokens: 5, output_tokens: 2 } }));
    }
    res.writeHead(404); res.end();
  });
});

let stubUrl;
before(async () => { await new Promise(r => stub.listen(0, r)); stubUrl = `http://localhost:${stub.address().port}`; });
after(() => stub.close());

test('kernel health + non-streaming completion parse Anthropic shape', async () => {
  const k = new KernelClient({ baseUrl: stubUrl, model: 'test-model' });
  assert.equal((await k.health()).ok, true);
  const out = await k.complete({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(out.text, 'kernel reply');
  assert.deepEqual(out.usage, { inputTokens: 5, outputTokens: 2 });
});

test('kernel streaming yields deltas and final usage', async () => {
  const k = new KernelClient({ baseUrl: stubUrl, model: 'test-model' });
  const events = [];
  for await (const e of k.streamComplete({ system: '', messages: [{ role: 'user', content: 'hi' }] })) events.push(e);
  assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Hello kernel');
  assert.deepEqual(events.at(-1), { type: 'done', usage: { inputTokens: 5, outputTokens: 2 } });
});

test('openai-compatible provider streams SSE deltas', async () => {
  const { OpenAICompatibleProvider } = await import('../src/gateway.js');
  const stubOai = createServer((req, res) => {
    let raw = ''; req.on('data', c => raw += c);
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"openai"}}]}\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(r => stubOai.listen(0, r));
  try {
    const p = new OpenAICompatibleProvider({ baseUrl: `http://localhost:${stubOai.address().port}/v1`, apiKey: 'k', model: 'm' });
    const events = [];
    for await (const e of p.streamComplete({ system: '', messages: [{ role: 'user', content: 'hi' }] })) events.push(e);
    assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Hello openai');
    assert.equal(events.at(-1).type, 'done');
  } finally { stubOai.close(); }
});

test('trimHistory caps count and chars, keeping the newest', async () => {
  const { trimHistory } = await import('../src/agent.js');
  const many = Array.from({ length: 100 }, (_, i) => ({ role: 'user', content: 'm' + i }));
  const out = trimHistory(many);
  assert.equal(out.length, 40);
  assert.equal(out.at(-1).content, 'm99');
});

test('kernel health reports unavailable instead of throwing', async () => {
  const k = new KernelClient({ baseUrl: 'http://127.0.0.1:1', model: 'x' });
  assert.equal((await k.health()).ok, false);
});

test('tool loop: safe tool executes via kernel MCP and completes', async () => {
  const { server } = await import('../src/server.js');
  await new Promise(r => server.listen(0, r));
  const base2 = `http://localhost:${server.address().port}`;
  const post = (p, body) => fetch(base2 + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/api/tenants', { id: 'kt-safe', brand: { displayName: 'KT' }, provider: { kind: 'kernel', baseUrl: stubUrl, model: 'test-model' } })).status, 201);
    const s = await (await post('/api/sessions', { tenantId: 'kt-safe' })).json();
    const out = await (await post(`/api/sessions/${s.id}/chat/tools`, { text: 'please echo ping' })).json();
    assert.equal(out.status, 'completed');
    assert.match(out.message.content, /final after tool: called echo/);
    const ckpts = await (await fetch(`${base2}/api/sessions/${s.id}/checkpoints`)).json();
    assert.equal(ckpts[0].status, 'done');
  } finally { server.close(); }
});

test('tool loop: effectful tool pauses on approval, approval resumes and completes', async () => {
  const { server } = await import('../src/server.js');
  await new Promise(r => server.listen(0, r));
  const base3 = `http://localhost:${server.address().port}`;
  const post = (p, body) => fetch(base3 + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/api/tenants', { id: 'kt-danger', brand: { displayName: 'KT' }, provider: { kind: 'kernel', baseUrl: stubUrl, model: 'test-model' } })).status, 201);
    const s = await (await post('/api/sessions', { tenantId: 'kt-danger' })).json();
    const out = await (await post(`/api/sessions/${s.id}/chat/tools`, { text: 'danger: send this out' })).json();
    assert.equal(out.status, 'approval_required');
    assert.equal(out.approval.kind, 'send');
    let ckpts = await (await fetch(`${base3}/api/sessions/${s.id}/checkpoints`)).json();
    assert.equal(ckpts[0].status, 'awaiting_approval');
    assert.equal(ckpts[0].pending, 'send_message_external');
    const decided = await (await post(`/api/approvals/${out.approval.id}/decide?tenant=kt-danger`, { decision: 'approved', by: 'owner' })).json();
    assert.equal(decided.approval.status, 'approved');
    assert.equal(decided.resumed.status, 'completed');
    assert.match(decided.resumed.message.content, /called send_message_external/);
    ckpts = await (await fetch(`${base3}/api/sessions/${s.id}/checkpoints`)).json();
    assert.equal(ckpts[0].status, 'done');
  } finally { server.close(); }
});

// End-to-end: a kernel-backed tenant streams through the IronBeat API (SSE).
process.env.IRONBEAT_DB = join(mkdtempSync(join(tmpdir(), 'ironbeat-k-')), 'db.json');
const { server } = await import('../src/server.js');
let base;
test('SSE chat/stream endpoint streams kernel deltas and persists the turn', async () => {
  await new Promise(r => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
  try {
    const t = await fetch(base + '/api/tenants', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'kt', brand: { displayName: 'KT' }, provider: { kind: 'kernel', baseUrl: stubUrl, model: 'test-model' } }) });
    assert.equal(t.status, 201);
    const s = await (await fetch(base + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: 'kt' }) })).json();
    const res = await fetch(`${base}/api/sessions/${s.id}/chat/stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi kernel' }) });
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const raw = await res.text();
    const events = raw.split('\n\n').filter(Boolean).map(f => JSON.parse(f.replace(/^data: /, '')));
    assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Hello kernel');
    const done = events.at(-1);
    assert.equal(done.type, 'done');
    assert.equal(done.message.content, 'Hello kernel');
    const kh = await (await fetch(base + '/api/kernel')).json();
    assert.equal(typeof kh.ok, 'boolean'); // live kernel may or may not be running in CI
  } finally { server.close(); }
});
