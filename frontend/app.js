// IronBeat web frontend (PWA). One session model with phone apps via the same REST API.
const API = ''; // same origin
let currentSession = null;

const $ = s => document.querySelector(s);
async function api(path, opts = {}) {
  const r = await fetch(API + path, { headers: { 'content-type': 'application/json' }, ...opts });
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
  $('#tasks').innerHTML = list.map(t => `<li>[${esc(t.status)}] ${esc(t.title)}${t.nextRunAt ? ' - next ' + esc(t.nextRunAt) : ''}</li>`).join('') || '<li>No tasks.</li>';
}

$('#newChat').onclick = () => newChat();
$('#composer').onsubmit = async e => {
  e.preventDefault();
  const text = $('#input').value.trim(); if (!text) return;
  if (!currentSession) await newChat();
  $('#input').value = '';
  const out = await api(`/api/sessions/${currentSession}/chat`, { method: 'POST', body: JSON.stringify({ text }) });
  await selectSession(currentSession);
  if (out.fallback) console.warn('provider fallback used');
};
document.querySelectorAll('#demoTools [data-tool]').forEach(b => b.onclick = async () => {
  if (!currentSession) await newChat();
  const r = await api(`/api/sessions/${currentSession}/tools`, { method: 'POST', body: JSON.stringify({ toolName: b.dataset.tool, summary: 'Demo attempt from web UI' }) });
  alert(r.status === 'approval_required' ? 'Approval requested - see Approvals tab.' : `Tool result: ${r.status}${r.reason ? ' (' + r.reason + ')' : ''}`);
  refreshApprovals();
});
$('#taskForm').onsubmit = async e => {
  e.preventDefault();
  await api('/api/tasks', { method: 'POST', body: JSON.stringify({ title: $('#taskTitle').value }) });
  $('#taskTitle').value = ''; loadTasks();
};
document.querySelectorAll('.nav').forEach(b => b.onclick = () => {
  document.querySelectorAll('.nav').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'view-' + b.dataset.view));
  if (b.dataset.view === 'tasks') loadTasks();
  if (b.dataset.view === 'approvals') refreshApprovals();
  if (b.dataset.view === 'system') loadSystem();
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
(async () => {
  await loadTenant();
  const list = await api('/api/sessions');
  if (list.length) await selectSession(list[0].id); else await newChat();
  refreshApprovals();
})();
