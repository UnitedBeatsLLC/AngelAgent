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
    if (req.url === '/v1/messages') {
      const b = raw ? JSON.parse(raw) : {};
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
