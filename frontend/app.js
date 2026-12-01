// AngelAgent web frontend (PWA). One session model with phone apps via the same REST API.
const API = ''; // same origin
let currentSession = null;

const $ = s => document.querySelector(s);
async function api(path, opts = {}) {
  const token = localStorage.getItem('angelagent-gateway-token') || '';
  const { headers: extraHeaders, ...rest } = opts;
  const r = await fetch(API + path, { ...rest, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(extraHeaders || {}) } });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
  return r.json();
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function loadTenant() {
  const t = await api('/api/tenant');
  document.title = t.brand.displayName + ' - AngelAgent';
  $('#brandName').textContent = t.brand.displayName;
  $('#logo').textContent = t.brand.logoText || 'I';
  $('#logo').style.background = t.brand.primaryColor;
  document.documentElement.style.setProperty('--brand', t.brand.primaryColor);
}
async function loadSessions() {
  const list = await api('/api/sessions');
  $('#sessions').innerHTML = list.map(s =>
    `<li data-id="${s.id}" class="${s.id === currentSession ? 'active' : ''}">${esc(s.title)}${s.parentId ? ' (side)' : ''}</li>`).join('');
  document.querySelectorAll('#sessions li').forEach(li => li.onclick = () => selectSession(li.dataset.id));
}
async function selectSession(id) {
  currentSession = id;
  const { messages } = await api('/api/sessions/' + id);
  $('#messages').innerHTML = messages.map(m => `<div class="msg ${m.role}">${esc(m.content)}</div>`).join('');
  $('#messages').scrollTop = 1e9;
  await loadSessions();
}
async function newChat(parentId = null) {
  const s = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ parentId }) });
  await selectSession(s.id);
}
async function refreshApprovals() {
  const list = await api('/api/approvals?status=pending');
  $('#apprBadge').textContent = list.length || '';
  $('#approvals').innerHTML = list.length ? list.map(a =>
    `<li class="approval"><strong>${esc(a.kind)}</strong> - ${esc(a.summary)}
     <button data-decide="approved" data-id="${a.id}">Approve</button>
     <button data-decide="denied" data-id="${a.id}">Deny</button></li>`).join('') : '<li>No pending approvals.</li>';
  document.querySelectorAll('[data-decide]').forEach(b => b.onclick = async () => {
    await api(`/api/approvals/${b.dataset.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: b.dataset.decide, by: 'owner' }) });
    refreshApprovals();
  });
}
// System view: every backend capability surface in one place (health, sandbox, prompt, tools, meter).
async function loadSystem() {
  const el = $('#systemStatus');
  try {
    const [health, kernel, kernelTools, sandbox, prompt, tools, meter] = await Promise.all([
      api('/api/health'), api('/api/kernel'), api('/api/kernel/tools').catch(() => ({ tools: [] })), api('/api/sandbox'), api('/api/prompt'), api('/api/tools'), api('/api/meter'),
    ]);
    const rows = [
      ['Service', `${health.service} v${health.version} - ok: ${health.ok}`],
      ['TormentNexus kernel', kernel.ok ? `${esc(kernel.service)} v${esc(kernel.version || '?')} at ${esc(kernel.baseUrl)}` : `unavailable at ${esc(kernel.baseUrl)} (${esc(kernel.error || 'down')}) - chat falls back to mock`],
      ['Kernel MCP tools', kernelTools.tools?.length ? `${kernelTools.tools.length} available (e.g. ${kernelTools.tools.slice(0, 5).map(t => esc(t.name)).join(', ')})` : 'none listed'],
      ['Sandbox VM', sandbox.available ? 'available' : `disabled (${esc(sandbox.tech || 'undecided')}) - ${esc(sandbox.reason || '')}`],
      ['Sandbox contract', (sandbox.contract || []).join(', ')],
      ['Prompt stack', `v${prompt.version}: ` + prompt.layers.map(l => esc(l.name)).join(' -> ')],
      ['Tools', tools.tools.map(t => `${esc(t.name)}${t.approvalClass ? ' [approval: ' + esc(t.approvalClass) + ']' : ''}`).join(', ')],
      ['Model meter (recent)', meter.length ? meter.slice(-5).map(m => `${esc(m.provider)} ok=${m.ok}`).join('; ') : 'no calls yet'],
    ];
    el.innerHTML = '<ul>' + rows.map(r => `<li><strong>${r[0]}:</strong> ${r[1]}</li>`).join('') + '</ul>';
    const agg = await api('/api/aggregates');
    $('#aggregates').innerHTML = `<ul><li>Sessions: ${agg.sessions} (${agg.sideChats} side chats)</li><li>Approvals: ${agg.approvals.pending} pending / ${agg.approvals.approved} approved / ${agg.approvals.denied} denied</li><li>Tasks: ${agg.tasks.total} (${agg.tasks.objectives} objectives)</li><li>Usage: ${agg.usage.calls} calls, ${agg.usage.inputTokens} in / ${agg.usage.outputTokens} out tokens, ${agg.usage.errors} errors</li><li>Agents registered: ${agg.agents} - push subscriptions: ${agg.pushSubscriptions}</li></ul>`;
  } catch (e) { el.textContent = 'System status unavailable: ' + e.message; }
}

async function loadObjectives() {
  const list = await api('/api/objectives');
  $('#objectives').innerHTML = list.map(o => `<li>[${esc(o.status)}] <strong>${esc(o.title)}</strong> - ${esc(o.objectivePrompt)}${o.lastResult ? '<br>last: ' + esc(String(o.lastResult).slice(0, 140)) : ''}${o.nextRunAt ? '<br>next ' + esc(o.nextRunAt) : ''}</li>`).join('') || '<li>No objectives.</li>';
}
$('#objectiveForm').onsubmit = async e => {
  e.preventDefault();
  const mins = Number($('#objEvery').value);
  await api('/api/objectives', { method: 'POST', body: JSON.stringify({ title: $('#objTitle').value, prompt: $('#objPrompt').value, ...(mins > 0 ? { schedule: { everyMinutes: mins } } : {}) }) });
  $('#objTitle').value = ''; $('#objPrompt').value = ''; $('#objEvery').value = '';
  loadObjectives();
};
$('#objRunBtn').onclick = async () => {
  const out = await api('/api/objectives/run', { method: 'POST', body: '{}' });
  alert(`Objectives ran: ${out.ran.length}`);
  loadObjectives();
};
$('#memSearchForm').onsubmit = async e => {
  e.preventDefault();
  const hits = await api('/api/memory/search?q=' + encodeURIComponent($('#memQuery').value));
  $('#memResults').innerHTML = hits.map(f => `<li><strong>${esc(f.key)}</strong> (score ${f.score}): ${esc(typeof f.value === 'string' ? f.value : JSON.stringify(f.value))}</li>`).join('') || '<li>No matches.</li>';
};
$('#councilBtn').onclick = async () => {
  const prompt = $('#input').value.trim();
  if (!prompt) return alert('Type the council question in the message box first.');
  $('#councilOut').textContent = 'council deliberating...';
  const out = await api('/api/council', { method: 'POST', body: JSON.stringify({ prompt, ...(currentSession ? { sessionId: currentSession } : {}) }) });
  const box = $('#messages');
  for (const a of out.answers) {
    const d = document.createElement('div');
    d.className = 'msg assistant'; d.textContent = `[${a.model}] ${a.ok ? a.text : 'error: ' + a.error}`; box.appendChild(d);
  }
  const s = document.createElement('div');
  s.className = 'msg assistant'; s.innerHTML = `<strong>Council synthesis</strong><br>${esc(out.synthesis)}`; box.appendChild(s);
  box.scrollTop = 1e9;
  $('#councilOut').textContent = `${out.models.length} models, ${out.usage.inputTokens + out.usage.outputTokens} tokens`;
  if (currentSession) await selectSession(currentSession);
};
$('#subagentBtn').onclick = async () => {
  const task = $('#input').value.trim();
  if (!task) return alert('Type the subagent task in the message box first.');
  if (!currentSession) await newChat();
  $('#subagentOut').textContent = 'subagent running...';
  const out = await api(`/api/sessions/${currentSession}/subagents`, { method: 'POST', body: JSON.stringify({ task }) });
  $('#subagentOut').innerHTML = `subagent ${out.status}: <a href="/api/sessions/${out.subagent.id}/transcript" target="_blank">transcript</a>`;
  await selectSession(currentSession);
};

async function loadTasks() {
  const list = await api('/api/tasks');
  $('#tasks').innerHTML = list.map(t => `<li>[${esc(t.status)}] ${esc(t.title)}${t.nextRunAt ? ' - next ' + esc(t.nextRunAt) : ''}
    ${t.status !== 'done' ? `<button data-task-done="${t.id}">Done</button>` : `<button data-task-reopen="${t.id}">Reopen</button>`}</li>`).join('') || '<li>No tasks.</li>';
  document.querySelectorAll('[data-task-done],[data-task-reopen]').forEach(b => b.onclick = async () => {
    const done = b.hasAttribute('data-task-done');
    await api(`/api/tasks/${done ? b.dataset.taskDone : b.dataset.taskReopen}`, { method: 'PATCH', body: JSON.stringify({ status: done ? 'done' : 'todo' }) });
    loadTasks();
  });
}

async function loadMemory() {
  const list = await api('/api/memory');
  $('#facts').innerHTML = list.map(f => `<li><strong>${esc(f.key)}</strong> [${esc(f.role)}]: ${esc(f.value)}</li>`).join('') || '<li>No facts yet.</li>';
}

$('#newChat').onclick = () => newChat();
$('#sideChat').onclick = () => newChat(currentSession);
// Streaming chat (SSE /chat/stream): renders deltas as they arrive; falls back
// to the plain /chat endpoint if the stream fails before the first delta.
async function streamChat(text) {
  const box = $('#messages');
  const userDiv = document.createElement('div');
  userDiv.className = 'msg user'; userDiv.textContent = text; box.appendChild(userDiv);
  const div = document.createElement('div');
  div.className = 'msg assistant'; div.textContent = '...'; box.appendChild(div);
  box.scrollTop = 1e9;
  let gotDelta = false;
  try {
    const r = await fetch(`/api/sessions/${currentSession}/chat/stream`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
    });
    if (!r.ok || !r.body) throw new Error('stream ' + r.status);
    const reader = r.body.getReader(), decoder = new TextDecoder();
    let buf = '', assembled = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const line = frame.split('\n').find(l => l.startsWith('data:'));
        if (!line) continue;
        const evt = JSON.parse(line.slice(5));
        if (evt.type === 'delta') { gotDelta = true; assembled += evt.text; div.textContent = assembled; }
        if (evt.type === 'error') throw new Error(evt.error);
      }
    }
    if (!gotDelta) throw new Error('empty stream');
  } catch (err) {
    if (gotDelta) { div.textContent += `\n[stream interrupted: ${err.message}]`; return; }
    div.remove(); userDiv.remove();
    const out = await api(`/api/sessions/${currentSession}/chat`, { method: 'POST', body: JSON.stringify({ text }) });
    if (out.fallback) console.warn('provider fallback used');
  }
  await selectSession(currentSession);
}
$('#composer').onsubmit = async e => {
  e.preventDefault();
  const text = $('#input').value.trim(); if (!text) return;
  if (!currentSession) await newChat();
  $('#input').value = '';
  if ($('#toolMode')?.checked) {
    // Streaming tool loop: render text deltas + tool activity as they happen.
    const box = $('#messages');
    const userDiv = document.createElement('div');
    userDiv.className = 'msg user'; userDiv.textContent = text; box.appendChild(userDiv);
    const live = document.createElement('div');
    live.className = 'msg assistant'; live.textContent = ''; box.appendChild(live);
    try {
      const r = await fetch(`/api/sessions/${currentSession}/chat/tools/stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
      if (!r.ok || !r.body) throw new Error('tool stream unavailable');
      const reader = r.body.getReader(), decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n'); buffer = frames.pop() || '';
        for (const frame of frames) {
          const line = frame.split('\n').find(l => l.startsWith('data:'));
          if (!line) continue;
          const evt = JSON.parse(line.slice(5));
          if (evt.type === 'delta') { live.textContent += evt.text; box.scrollTop = 1e9; }
          if (evt.type === 'tool') live.textContent += `\n[tool ${evt.name}: ${evt.status}]`;
          if (evt.type === 'approval_required') alert(`Approval requested for ${evt.approval.payload.toolName} - see Approvals tab. The turn resumes when decided.`);
          if (evt.type === 'error') throw new Error(evt.error);
        }
      }
    } catch (err) {
      const out = await api(`/api/sessions/${currentSession}/chat/tools`, { method: 'POST', body: JSON.stringify({ text }) });
      if (out.status === 'approval_required') alert(`Approval requested for ${out.approval.payload.toolName} - see Approvals tab.`);
    }
    await selectSession(currentSession);
    refreshApprovals();
    return;
  }
  await streamChat(text);
};
document.querySelectorAll('#demoTools [data-tool]').forEach(b => b.onclick = async () => {
  if (!currentSession) await newChat();
  const r = await api(`/api/sessions/${currentSession}/tools`, { method: 'POST', body: JSON.stringify({ toolName: b.dataset.tool, summary: 'Demo attempt from web UI' }) });
  alert(r.status === 'approval_required' ? 'Approval requested - see Approvals tab.' : `Tool result: ${r.status}${r.reason ? ' (' + r.reason + ')' : ''}`);
  refreshApprovals();
});
$('#taskForm').onsubmit = async e => {
  e.preventDefault();
  const mins = Number($('#taskEvery').value);
  await api('/api/tasks', { method: 'POST', body: JSON.stringify({ title: $('#taskTitle').value, ...(mins > 0 ? { schedule: { everyMinutes: mins } } : {}) }) });
  $('#taskTitle').value = ''; $('#taskEvery').value = ''; loadTasks();
};
$('#heartbeatBtn').onclick = async () => {
  const out = await api('/api/scheduler/run', { method: 'POST', body: '{}' });
  $('#heartbeatOut').textContent = `scheduler: ${out.dueTaskIds.length} task(s), ${out.objectiveRuns} objective run(s)`;
  loadTasks();
};
$('#factForm').onsubmit = async e => {
  e.preventDefault();
  await api('/api/memory', { method: 'POST', body: JSON.stringify({ key: $('#factKey').value, value: $('#factValue').value, role: $('#factRole').value || '*' }) });
  $('#factKey').value = ''; $('#factValue').value = ''; loadMemory();
};
$('#exportBtn').onclick = async () => {
  const bundle = await api('/api/export');
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `angelagent-export-${bundle.tenant.id}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  $('#exportOut').textContent = `exported tenant ${bundle.tenant.id} v${bundle.version}`;
};
$('#importFile').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const bundle = JSON.parse(await file.text());
    const out = await api('/api/export/import', { method: 'POST', body: JSON.stringify(bundle) });
    $('#exportOut').textContent = 'imported: ' + JSON.stringify(out.imported);
  } catch (err) { $('#exportOut').textContent = err.message; }
};
$('#provisionBtn').onclick = async () => {
  try {
    const hierarchy = JSON.parse($('#hierarchyJson').value);
    const out = await api('/api/tenants/provision', { method: 'POST', body: JSON.stringify({ hierarchy }) });
    $('#provisionOut').textContent = `provisioned ${out.tenant.id} with ${out.agents.length} layer identities (private keys returned once - check the network response to store them)`;
  } catch (err) { $('#provisionOut').textContent = err.message; }
};
$('#tenantForm').onsubmit = async e => {
  e.preventDefault();
  try {
    const t = await api('/api/tenants', { method: 'POST', body: JSON.stringify({ id: $('#tenantId').value, brand: { displayName: $('#tenantBrand').value, primaryColor: $('#tenantColor').value || '#6d28d9', logoText: ($('#tenantBrand').value || 'I').slice(0, 1) }, provider: { kind: $('#tenantProvider').value } }) });
    $('#tenantOut').textContent = `created ${t.id} - open ?tenant=${t.id}`;
  } catch (err) { $('#tenantOut').textContent = err.message; }
};

// Config view: workspace files (edit/save), scoped manifest preview, connectors.
let wsCurrentFile = null;
async function loadConfig() {
  const files = await api('/api/workspace/files');
  $('#wsFiles').innerHTML = files.map(f => `<li><button type="button" data-ws="${esc(f)}">${esc(f)}</button></li>`).join('');
  document.querySelectorAll('[data-ws]').forEach(btn => btn.onclick = async () => {
    wsCurrentFile = btn.dataset.ws;
    const data = await api('/api/workspace/file/' + encodeURIComponent(wsCurrentFile));
    $('#wsEditor').value = data.content;
    $('#wsStatus').textContent = wsCurrentFile;
  });
  const flow = await api('/api/flow-rules');
  $('#flowRules').innerHTML = flow.rules.map(r => `<li><strong>${esc(r.topic)}</strong> [${esc(r.visibility)}] - ${esc(r.description)}</li>`).join('');
  $('#flowEditor').value = JSON.stringify(flow.rules, null, 2);
  $('#gwToken').value = localStorage.getItem('angelagent-gateway-token') || '';
  const conns = await api('/api/connectors');
  $('#connectors').innerHTML = conns.map(c => `<li><strong>${esc(c.name)}</strong> ${esc(c.url)} ${c.credentialsRef ? '[' + esc(c.credentialsRef) + ']' : ''} ${c.lastProbe ? 'probe ok=' + c.lastProbe.ok : ''} <button type="button" data-probe="${esc(c.name)}">Test</button></li>`).join('') || '<li>No connectors.</li>';
  document.querySelectorAll('[data-probe]').forEach(btn => btn.onclick = async () => {
    await api(`/api/connectors/${btn.dataset.probe}/test`, { method: 'POST', body: '{}' });
    loadConfig();
  });
}
$('#flowSave').onclick = async () => {
  try {
    const rules = JSON.parse($('#flowEditor').value);
    await api('/api/flow-rules', { method: 'PUT', body: JSON.stringify({ rules, notifyEmployees: $('#flowNotify').checked }) });
    $('#flowStatus').textContent = 'saved';
    loadConfig();
  } catch (err) { $('#flowStatus').textContent = err.message; }
};
$('#manifestBtn').onclick = async () => {
  const scope = $('#manifestScope').value.trim() || 'owner';
  const out = await api('/api/workspace/manifest?scope=' + encodeURIComponent(scope));
  $('#manifestOut').textContent = JSON.stringify(out, null, 2);
};
$('#gwSave').onclick = () => {
  const v = $('#gwToken').value.trim();
  if (v) localStorage.setItem('angelagent-gateway-token', v); else localStorage.removeItem('angelagent-gateway-token');
  alert(v ? 'Gateway token saved for this browser.' : 'Gateway token cleared.');
};
$('#wsSave').onclick = async () => {
  if (!wsCurrentFile) return;
  await api('/api/workspace/file/' + encodeURIComponent(wsCurrentFile), { method: 'PUT', body: JSON.stringify({ content: $('#wsEditor').value }) });
  $('#wsStatus').textContent = `saved ${wsCurrentFile}`;
};
$('#connForm').onsubmit = async e => {
  e.preventDefault();
  try {
    await api('/api/connectors', { method: 'POST', body: JSON.stringify({ name: $('#connName').value, url: $('#connUrl').value, credentialsRef: $('#connRef').value || undefined }) });
    $('#connName').value = ''; $('#connUrl').value = ''; $('#connRef').value = '';
    loadConfig();
  } catch (err) { alert(err.message); }
};

// Secure messaging: this browser holds its own Ed25519 private key
// (localStorage, never sent anywhere); the server only has the public key.
function pemToDer(pem) {
  const b64 = pem.replace(/-----BEGIN [^-]+-----/, '').replace(/-----END [^-]+-----/, '').replace(/\s+/g, '');
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer;
}
async function signLocal(envelope) {
  const me = JSON.parse(localStorage.getItem('angelagent-agent') || 'null');
  if (!me) throw new Error('register this device first');
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(me.privateKeyPem), { name: 'Ed25519' }, false, ['sign']);
  const canonical = [envelope.sender, envelope.to, envelope.channelId, envelope.ts, envelope.nonce, envelope.body].join('|');
  const sig = await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(canonical));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
async function loadMessages() {
  const me = JSON.parse(localStorage.getItem('angelagent-agent') || 'null');
  $('#agentMe').textContent = me ? `This device: ${me.agent.id} (${me.agent.platform})` : 'This device is not registered yet.';
  const agents = await api('/api/agents');
  $('#agentList').innerHTML = agents.map(a => `<li><strong>${esc(a.id)}</strong> [${esc(a.role)}/${esc(a.platform)}${a.machine ? '@' + esc(a.machine) : ''}]${a.stale ? ' (stale)' : ''}</li>`).join('') || '<li>No agents registered.</li>';
  const channels = await api('/api/channels');
  $('#channelList').innerHTML = channels.map(c => `<li><button type="button" data-channel="${esc(c.id)}"><strong>${esc(c.name)}</strong></button> (${esc(c.id)}) members: ${c.members.map(esc).join(', ')}</li>`).join('') || '<li>No channels yet.</li>';
  document.querySelectorAll('[data-channel]').forEach(btn => btn.onclick = async () => {
    const me2 = JSON.parse(localStorage.getItem('angelagent-agent') || 'null');
    const history = await api('/api/channels/' + btn.dataset.channel + '/messages', { headers: me2 ? { 'x-agent-id': me2.agent.id } : {} });
    $('#msgInbox').innerHTML = history.map(m => `<li><strong>${esc(m.sender)}</strong>: ${esc(m.body)}</li>`).join('') || '<li>No messages in this channel yet.</li>';
    $('#msgChannel').value = btn.dataset.channel;
  });
  if (me) {
    const inbox = await api('/api/messages/inbox?observe=true', { headers: { 'x-agent-id': me.agent.id } });
    $('#msgInbox').innerHTML = inbox.slice(-12).map(m => `<li><strong>${esc(m.sender)}</strong> -> ${esc(m.channelId || m.to)}: ${esc(m.body)}</li>`).join('');
  }
}
$('#agentForm').onsubmit = async e => {
  e.preventDefault();
  const out = await api('/api/agents/register', { method: 'POST', body: JSON.stringify({ id: $('#agentId').value, platform: $('#agentPlatform').value || 'web', role: 'worker', generateKey: true }) });
  localStorage.setItem('angelagent-agent', JSON.stringify(out));
  loadMessages();
};
$('#coordBtn').onclick = async () => {
  const me = JSON.parse(localStorage.getItem('angelagent-agent') || 'null');
  await api('/api/channels/coordinator', { method: 'POST', body: JSON.stringify({ coordinatorId: me?.agent?.id || null }) });
  loadMessages();
};
$('#msgForm').onsubmit = async e => {
  e.preventDefault();
  const me = JSON.parse(localStorage.getItem('angelagent-agent') || 'null');
  if (!me) return alert('Register this device first.');
  const target = $('#msgChannel').value.trim();
  const envelope = target.startsWith('DM:')
    ? { sender: me.agent.id, to: target.slice(3), channelId: '', ts: Date.now(), nonce: crypto.randomUUID(), body: $('#msgBody').value }
    : { sender: me.agent.id, to: '', channelId: target, ts: Date.now(), nonce: crypto.randomUUID(), body: $('#msgBody').value };
  try {
    envelope.signature = await signLocal(envelope);
    await api('/api/messages', { method: 'POST', body: JSON.stringify(envelope) });
    $('#msgBody').value = '';
    loadMessages();
  } catch (err) { alert(err.message + ' (Ed25519 signing needs a current Edge/Chrome)'); }
};

document.querySelectorAll('.nav').forEach(b => b.onclick = () => {
  document.querySelectorAll('.nav').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + b.dataset.view));
  if (b.dataset.view === 'tasks') { loadTasks(); loadObjectives(); }
  if (b.dataset.view === 'approvals') refreshApprovals();
  if (b.dataset.view === 'memory') loadMemory();
  if (b.dataset.view === 'system') { loadSystem(); loadSpaces(); }
  if (b.dataset.view === 'config') loadConfig();
  if (b.dataset.view === 'messages') loadMessages();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

async function loadSpaces() {
  const list = await api('/api/spaces');
  $('#spaceList').innerHTML = list.map(s => `<li><a href="/spaces/${s.id}" target="_blank">${esc(s.name)}</a> (${s.bytes} bytes) <button type="button" data-delspace="${s.id}">Delete</button></li>`).join('') || '<li>No spaces published.</li>';
  document.querySelectorAll('[data-delspace]').forEach(btn => btn.onclick = async () => { await api('/api/spaces/' + btn.dataset.delspace, { method: 'DELETE' }); loadSpaces(); });
}
$('#spaceForm').onsubmit = async e => {
  e.preventDefault();
  await api('/api/spaces', { method: 'POST', body: JSON.stringify({ name: $('#spaceName').value, html: $('#spaceHtml').value || '<h1>Untitled space</h1>' }) });
  $('#spaceName').value = ''; $('#spaceHtml').value = '';
  loadSpaces();
};

function urlB64ToUint8(base64) {
  const raw = atob(base64.replace(/-/g, '+').replace(/_/g, '/').padEnd(base64.length + (4 - base64.length % 4) % 4, '='));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
$('#pushBtn')?.addEventListener('click', async () => {
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { $('#pushStatus').textContent = 'permission not granted'; return; }
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api('/api/push/vapid');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(publicKey) });
    await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify(sub) });
    $('#pushStatus').textContent = 'push enabled on this device';
  } catch (err) { $('#pushStatus').textContent = 'push failed: ' + err.message; }
});
$('#pushTestBtn')?.addEventListener('click', async () => {
  const out = await api('/api/push/test', { method: 'POST', body: '{}' });
  $('#pushStatus').textContent = `test push: sent=${out.sent} failed=${out.failed} subs=${out.subscriptions}`;
});
(async () => {
  await loadTenant();
  const list = await api('/api/sessions');
  if (list.length) await selectSession(list[0].id); else await newChat();
  refreshApprovals();
})();
