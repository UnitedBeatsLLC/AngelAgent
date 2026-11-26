// IronBeat web frontend (PWA). One session model with phone apps via the same REST API.
const API = ''; // same origin
let currentSession = null;

const $ = s => document.querySelector(s);
async function api(path, opts = {}) {
  const token = localStorage.getItem('ironbeat-gateway-token') || '';
  const r = await fetch(API + path, { headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) }, ...opts });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
  return r.json();
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function loadTenant() {
  const t = await api('/api/tenant');
  document.title = t.brand.displayName + ' - IronBeat';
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
    const [health, kernel, sandbox, prompt, tools, meter] = await Promise.all([
      api('/api/health'), api('/api/kernel'), api('/api/sandbox'), api('/api/prompt'), api('/api/tools'), api('/api/meter'),
    ]);
    const rows = [
      ['Service', `${health.service} v${health.version} - ok: ${health.ok}`],
      ['TormentNexus kernel', kernel.ok ? `${esc(kernel.service)} v${esc(kernel.version || '?')} at ${esc(kernel.baseUrl)}` : `unavailable at ${esc(kernel.baseUrl)} (${esc(kernel.error || 'down')}) - chat falls back to mock`],
      ['Sandbox VM', sandbox.available ? 'available' : `disabled (${esc(sandbox.tech || 'undecided')}) - ${esc(sandbox.reason || '')}`],
      ['Sandbox contract', (sandbox.contract || []).join(', ')],
      ['Prompt stack', `v${prompt.version}: ` + prompt.layers.map(l => esc(l.name)).join(' -> ')],
      ['Tools', tools.tools.map(t => `${esc(t.name)}${t.approvalClass ? ' [approval: ' + esc(t.approvalClass) + ']' : ''}`).join(', ')],
      ['Model meter (recent)', meter.length ? meter.slice(-5).map(m => `${esc(m.provider)} ok=${m.ok}`).join('; ') : 'no calls yet'],
    ];
    el.innerHTML = '<ul>' + rows.map(r => `<li><strong>${r[0]}:</strong> ${r[1]}</li>`).join('') + '</ul>';
  } catch (e) { el.textContent = 'System status unavailable: ' + e.message; }
}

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
  $('#gwToken').value = localStorage.getItem('ironbeat-gateway-token') || '';
  const conns = await api('/api/connectors');
  $('#connectors').innerHTML = conns.map(c => `<li><strong>${esc(c.name)}</strong> ${esc(c.url)} ${c.credentialsRef ? '[' + esc(c.credentialsRef) + ']' : ''} ${c.lastProbe ? 'probe ok=' + c.lastProbe.ok : ''} <button type="button" data-probe="${esc(c.name)}">Test</button></li>`).join('') || '<li>No connectors.</li>';
  document.querySelectorAll('[data-probe]').forEach(btn => btn.onclick = async () => {
    await api(`/api/connectors/${btn.dataset.probe}/test`, { method: 'POST', body: '{}' });
    loadConfig();
  });
}
$('#gwSave').onclick = () => {
  const v = $('#gwToken').value.trim();
  if (v) localStorage.setItem('ironbeat-gateway-token', v); else localStorage.removeItem('ironbeat-gateway-token');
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

document.querySelectorAll('.nav').forEach(b => b.onclick = () => {
  document.querySelectorAll('.nav').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + b.dataset.view));
  if (b.dataset.view === 'tasks') loadTasks();
  if (b.dataset.view === 'approvals') refreshApprovals();
  if (b.dataset.view === 'memory') loadMemory();
  if (b.dataset.view === 'system') loadSystem();
  if (b.dataset.view === 'config') loadConfig();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
(async () => {
  await loadTenant();
  const list = await api('/api/sessions');
  if (list.length) await selectSession(list[0].id); else await newChat();
  refreshApprovals();
})();
