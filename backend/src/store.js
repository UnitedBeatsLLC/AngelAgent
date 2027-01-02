// L1/L2 memory + persistence. L1 = in-process session cache; L2 = JSON file store on disk.
// Scoped per tenant (and per role for facts). Exportable by design (see ARCHITECTURE.md #5).
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, copyFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

export const emptyDb = () => ({
  tenants: {}, sessions: {}, messages: {}, tasks: {},
  approvals: {}, facts: {}, audit: [], checkpoints: {}, connectors: {},
  agents: {}, channels: {}, secureMessages: [], nonces: {},
  settings: {}, pushSubs: [], spaces: {},
  // Artifacts (parity S2 canvas): tenant-owned content documents the
  // agent or user publishes into the workspace panel. Keyed by id.
  artifacts: {},
  // Fix 3 observation log (observations.js): verified surface.observation
  // records, tenant-scoped, retention-capped per tenant.
  observations: [],
  // Background result delivery (docs/MUSE_INTERNALS.md §1.1 push-based result
  // bus): durable inbox of results waiting to land in a session's context.
  // Survives restart — a pending row is still pending after reload.
  deliveries: {},
  // connector pairing (A2A_EXTENSION_SPEC §4.2): one-time codes minted by the
  // operator, consumed once by an extension install; connectorTokens are the
  // per-install scoped credentials the extension keeps afterwards.
  pairing: {}, connectorTokens: {},
  // R-5 work accounts (service-account-address capture) + their sessions.
  workAccounts: {}, workSessions: {},
  // R-6 stakeholder registry (the section 12.3 existing-circle import).
  stakeholders: {},
  // Paid signup (billing.js): checkout pendings keyed by pending id.
  pendingCheckouts: {},
  // Identity layer (identity.js): accounts keyed by normalized email,
  // loginTokens keyed by the SHA-256 hash of the raw magic token (the
  // raw token is never stored), authSessions keyed by session id.
  accounts: {}, loginTokens: {}, authSessions: {},
});

export class Store {
  constructor(file) {
    this.file = file;
    this.db = emptyDb();
    if (file && existsSync(file)) {
      try { this.db = { ...emptyDb(), ...JSON.parse(readFileSync(file, 'utf8')) }; }
      catch {
        // Preserve the corrupt file for forensics instead of silently wiping it.
        try { copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* best effort */ }
        this.db = emptyDb();
      }
    }
  }
  save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    // Atomic replace: a crash mid-write must not truncate the only copy.
    // Windows transiently holds the destination during AV/indexer scans, so
    // the rename gets a bounded retry (seen as EPERM on tmp->db in tests and
    // on the dev host). After the budget, the error surfaces honestly.
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.db, null, 2));
    for (let attempt = 0; ; attempt++) {
      try { renameSync(tmp, this.file); break; }
      catch (err) {
        const transient = err && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY');
        if (!transient || attempt >= 5) throw err;
        // tiny synchronous backoff - saves are infrequent and correctness
        // (single writer) matters more than microseconds here
        const until = Date.now() + 20 * (attempt + 1);
        while (Date.now() < until) { /* spin briefly */ }
      }
    }
  }
  id() { return randomUUID(); }
  now() { return new Date().toISOString(); }

  // ---- audit (append-only) ----
  audit(tenantId, actor, action, detail = {}) {
    this.db.audit.push({ id: this.id(), ts: this.now(), tenantId, actor, action, detail });
    this.save();
  }

  // ---- tenants ----
  putTenant(t) { this.db.tenants[t.id] = t; this.save(); return t; }
  getTenant(id) { return this.db.tenants[id] || null; }
  listTenants() { return Object.values(this.db.tenants); }

  // ---- sessions & side chats (one session model across clients) ----
  createSession({ tenantId, userId, role = 'owner', parentId = null, title = '' }) {
    const s = {
      id: this.id(), tenantId, userId, role, parentId,
      title: title || (parentId ? 'Side chat' : 'New chat'),
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.db.sessions[s.id] = s; this.db.messages[s.id] = [];
    this.save(); return s;
  }
  getSession(id) { return this.db.sessions[id] || null; }
  updateSession(id, patch) {
    const s = this.db.sessions[id]; if (!s) return null;
    Object.assign(s, patch, { updatedAt: this.now() }); this.save(); return s;
  }
  deleteSession(id) {
    const s = this.db.sessions[id]; if (!s) return null;
    const removed = { messages: (this.db.messages[id] || []).length, checkpoints: 0 };
    delete this.db.sessions[id]; delete this.db.messages[id];
    for (const c of Object.values(this.db.checkpoints)) {
      if (c.sessionId === id) { delete this.db.checkpoints[c.id]; removed.checkpoints++; }
    }
    this.save(); return removed;
  }
  listSessions(tenantId, userId) {
    return Object.values(this.db.sessions)
      .filter(s => s.tenantId === tenantId && (!userId || s.userId === userId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  addMessage(sessionId, msg) {
    const m = { id: this.id(), sessionId, ts: this.now(), ...msg };
    (this.db.messages[sessionId] ||= []).push(m);
    const s = this.db.sessions[sessionId]; if (s) s.updatedAt = this.now();
    this.save(); return m;
  }
  listMessages(sessionId) { return this.db.messages[sessionId] || []; }

  // ---- tasks + scheduled tasks / heartbeat ----
  createTask({ tenantId, sessionId = null, title, schedule = null, createdBy = 'user', objectivePrompt = null, nextRunAt = undefined, notifySessionId = null }) {
    const t = {
      id: this.id(), tenantId, sessionId, title, schedule, objectivePrompt, lastResult: null,
      // Where a finished run's result gets delivered (MUSE_INTERNALS §1.1).
      // Distinct from sessionId, which is the run session.
      notifySessionId,
      status: 'todo', createdBy, createdAt: this.now(), updatedAt: this.now(),
      // callers may override the first due time (recurring work items are due
      // on creation, then reschedule +everyMinutes after each run)
      nextRunAt: nextRunAt !== undefined ? nextRunAt : (schedule ? nextRun(schedule) : null), lastRunAt: null,
    };
    this.db.tasks[t.id] = t; this.save(); return t;
  }
  getTask(id) { return this.db.tasks[id] || null; }
  listTasks(tenantId) {
    return Object.values(this.db.tasks).filter(t => t.tenantId === tenantId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  updateTask(id, patch) {
    const t = this.db.tasks[id]; if (!t) return null;
    Object.assign(t, patch, { updatedAt: this.now() }); this.save(); return t;
  }
  // Single-row removal (v0.43.31): the delete-class twin of updateTask. The
  // teardown cascade stays the bulk path; this is the targeted one.
  deleteTask(id) { if (!this.db.tasks[id]) return false; delete this.db.tasks[id]; this.save(); return true; }

  // ---- background result delivery (MUSE_INTERNALS §1.1: push-based result bus) ----
  // A background job's completion is written here and lands in the target
  // session's context on its next turn — the model never polls for it. Rows
  // are durable (in the same JSON document as everything else), so a restart
  // cannot lose an undelivered result.
  addDelivery({ tenantId, sessionId, kind, refId = null, title = '', content }) {
    const d = {
      id: this.id(), tenantId, sessionId, kind, refId, title,
      content: String(content ?? ''), status: 'pending',
      createdAt: this.now(), deliveredAt: null,
    };
    this.db.deliveries[d.id] = d; this.save(); return d;
  }
  pendingDeliveries(sessionId) {
    return Object.values(this.db.deliveries)
      .filter(d => d.sessionId === sessionId && d.status === 'pending')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  markDeliveries(ids) {
    const now = this.now();
    let n = 0;
    for (const id of ids) {
      const d = this.db.deliveries[id];
      if (d && d.status === 'pending') { d.status = 'delivered'; d.deliveredAt = now; n++; }
    }
    if (n) this.save();
    return n;
  }
  listDeliveries(tenantId, sessionId = null) {
    return Object.values(this.db.deliveries)
      .filter(d => d.tenantId === tenantId && (!sessionId || d.sessionId === sessionId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  // ---- approval gates (send/purchase/delete class) ----
  createApproval({ tenantId, sessionId, kind, summary, payload = {} }) {
    const a = {
      id: this.id(), tenantId, sessionId, kind, summary, payload,
      status: 'pending', createdAt: this.now(), decidedAt: null, decidedBy: null,
    };
    this.db.approvals[a.id] = a; this.save(); return a;
  }
  getApproval(id) { return this.db.approvals[id] || null; }
  listApprovals(tenantId, status = null) {
    return Object.values(this.db.approvals)
      .filter(a => a.tenantId === tenantId && (!status || a.status === status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  decideApproval(id, decision, by) {
    const a = this.db.approvals[id]; if (!a) return null;
    a.status = decision; a.decidedAt = this.now(); a.decidedBy = by;
    this.save(); return a;
  }

  // ---- agent-loop checkpoints (SPEC B1 part 2: turns survive approval pauses) ----
  createCheckpoint({ tenantId, sessionId, messages }) {
    const c = {
      id: this.id(), tenantId, sessionId, status: 'running', iteration: 0,
      messages, pending: null, finalMessageId: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.db.checkpoints[c.id] = c; this.save(); return c;
  }
  getCheckpoint(id) { return this.db.checkpoints[id] || null; }
  updateCheckpoint(id, patch) {
    const c = this.db.checkpoints[id]; if (!c) return null;
    Object.assign(c, patch, { updatedAt: this.now() }); this.save(); return c;
  }
  listCheckpoints(sessionId) {
    return Object.values(this.db.checkpoints)
      .filter(c => c.sessionId === sessionId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // ---- spaces: small web apps the agent/tenant publishes, served at /spaces/:id ----
  putPendingCheckout(p) { (this.db.pendingCheckouts ||= {})[p.id] = p; this.save(); return p; }
  getPendingCheckout(id) { return (this.db.pendingCheckouts || {})[id] || null; }
  getPendingCheckoutBySession(sessionId) {
    return Object.values(this.db.pendingCheckouts || {}).find(p => p.sessionId === sessionId) || null;
  }
  deletePendingCheckout(id) { if (!(this.db.pendingCheckouts || {})[id]) return false; delete this.db.pendingCheckouts[id]; this.save(); return true; }
  putSpace(s) { this.db.spaces[s.id] = s; this.save(); return s; }
  getSpace(id) { return this.db.spaces[id] || null; }
  listSpaces(tenantId) { return Object.values(this.db.spaces).filter(s => s.tenantId === tenantId); }
  deleteSpace(id) { if (!this.db.spaces[id]) return false; delete this.db.spaces[id]; this.save(); return true; }

  // ---- artifacts (parity S2 canvas) ----
  // Tenant-scoped fail-closed like facts/tasks: getArtifact is id-only
  // (id-addressed routes verify ownership before returning, the tasks
  // PATCH/DELETE doctrine); list/update/delete take the tenant and
  // refuse foreign rows outright.
  createArtifact({ tenantId, sessionId = null, title, kind = 'markdown', content = '' }) {
    const kinds = ['markdown', 'code', 'html', 'text'];
    const a = {
      id: this.id(), tenantId, sessionId,
      title: String(title || 'Untitled'),
      kind: kinds.includes(kind) ? kind : 'markdown',
      content: String(content ?? ''),
      createdAt: this.now(), updatedAt: this.now(),
    };
    (this.db.artifacts ||= {})[a.id] = a; this.save(); return a;
  }
  getArtifact(id) { return (this.db.artifacts || {})[id] || null; }
  listArtifacts(tenantId, sessionId = null) {
    return Object.values(this.db.artifacts || {})
      .filter(a => a.tenantId === tenantId && (!sessionId || a.sessionId === sessionId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  updateArtifact(id, tenantId, patch) {
    const a = (this.db.artifacts || {})[id];
    if (!a || a.tenantId !== tenantId) return null;
    const kinds = ['markdown', 'code', 'html', 'text'];
    const { id: _id, tenantId: _t, createdAt: _c, ...rest } = patch || {};
    if (rest.kind !== undefined && !kinds.includes(rest.kind)) delete rest.kind;
    if (rest.title !== undefined) rest.title = String(rest.title);
    if (rest.content !== undefined) rest.content = String(rest.content ?? '');
    Object.assign(a, rest, { updatedAt: this.now() }); this.save(); return a;
  }
  deleteArtifact(id, tenantId) {
    const a = (this.db.artifacts || {})[id];
    if (!a || a.tenantId !== tenantId) return false;
    delete this.db.artifacts[id]; this.save(); return true;
  }

  // ---- settings + push subscriptions ----
  getSetting(key) { return this.db.settings[key] ?? null; }
  setSetting(key, value) { this.db.settings[key] = value; this.save(); }
  addPushSub(sub) {
    this.db.pushSubs = this.db.pushSubs.filter(s => s.endpoint !== sub.endpoint);
    this.db.pushSubs.push(sub); this.save(); return sub;
  }
  removePushSub(endpoint) { this.db.pushSubs = this.db.pushSubs.filter(s => s.endpoint !== endpoint); this.save(); }
  // Opaque ref for push subs: a push endpoint embeds a secret token in its
  // path, so the admin list must never echo raw endpoints (discretion). The
  // ref is a stable short hash - enough to identify a row for pruning without
  // leaking the secret. Removal by ref iterates + hash-matches.
  static pushSubRef(endpoint) {
    return createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 12);
  }
  removePushSubByRef(ref) {
    const before = this.db.pushSubs.length;
    this.db.pushSubs = this.db.pushSubs.filter(s => Store.pushSubRef(s.endpoint) !== String(ref));
    this.save();
    return this.db.pushSubs.length < before;
  }
  listPushSubs() { return this.db.pushSubs; }

  // ---- agent registry, channels, secure messages (docs/MESSAGING.md) ----
  putAgent(a) { this.db.agents[a.id] = a; this.save(); return a; }
  getAgent(id) { return this.db.agents[id] || null; }
  // deleteAgent (v0.44.22): the registry had no removal path at all (the gap
  // memory had before v0.43.31) - QA residue piled up with no way out.
  deleteAgent(id) { if (!this.db.agents[id]) return false; delete this.db.agents[id]; this.save(); return true; }
  listAgents() { return Object.values(this.db.agents); }
  putChannel(c) { this.db.channels[c.id] = c; this.save(); return c; }
  getChannel(id) { return this.db.channels[id] || null; }
  deleteChannel(id) { if (!this.db.channels[id]) return false; delete this.db.channels[id]; this.save(); return true; }
  listChannels() { return Object.values(this.db.channels); }
  addSecureMessage(m) { this.db.secureMessages.push(m); this.save(); return m; }
  markDelivered(id, via) {
    const m = this.db.secureMessages.find(x => x.id === id);
    if (m && !m.deliveredVia.includes(via)) { m.deliveredVia.push(via); this.save(); }
    return m || null;
  }
  listSecureMessages() { return this.db.secureMessages; }
  // Fix 3: insert an observation record unless its id is already logged
  // (re-deliveries converge here). Enforces the per-tenant retention cap,
  // pruning that tenant's oldest records first. Returns the record, or
  // null when it was already present.
  recordObservation(rec, cap = 10000) {
    if (this.db.observations.some(o => o.id === rec.id)) return null;
    this.db.observations.push(rec);
    const mine = this.db.observations.filter(o => o.tenantId === rec.tenantId);
    if (mine.length > cap) {
      const drop = new Set(mine.slice(0, mine.length - cap).map(o => o.id));
      this.db.observations = this.db.observations.filter(o => !drop.has(o.id));
    }
    this.save();
    return rec;
  }
  // ---- identity layer (identity.js) ----
  getAccount(email) { return this.db.accounts[email] || null; }
  // Owner-only v1: one account per tenant. Binding an email moves it;
  // binding a tenant's new email retires that tenant's previous one.
  bindAccount(email, tenantId) {
    for (const [e, a] of Object.entries(this.db.accounts)) {
      if (a.tenantId === tenantId && e !== email) delete this.db.accounts[e];
    }
    const prev = this.db.accounts[email];
    const rec = { email, tenantId, createdAt: prev?.createdAt || new Date().toISOString(), lastLoginAt: prev?.lastLoginAt || null };
    this.db.accounts[email] = rec; this.save(); return rec;
  }
  touchAccount(email) {
    const a = this.db.accounts[email];
    if (a) { a.lastLoginAt = new Date().toISOString(); this.save(); }
  }
  putLoginToken(rec) { this.db.loginTokens[rec.tokenHash] = rec; this.save(); return rec; }
  getLoginToken(tokenHash) { return this.db.loginTokens[tokenHash] || null; }
  consumeLoginToken(tokenHash) {
    const r = this.db.loginTokens[tokenHash];
    if (r && !r.usedAt) { r.usedAt = new Date().toISOString(); this.save(); }
    return r || null;
  }
  countRecentLoginTokens(email, sinceMs) {
    return Object.values(this.db.loginTokens).filter(t => t.email === email && t.createdAtMs > sinceMs).length;
  }
  createAuthSession(rec) { this.db.authSessions[rec.id] = rec; this.save(); return rec; }
  getAuthSession(id) {
    const s = this.db.authSessions[id];
    if (!s || s.revoked || s.expiresAtMs <= Date.now()) return null;
    return s;
  }
  // Sliding expiry: extend only when the remaining window has actually
  // been consumed (keeps the write rate at ~one per day per session).
  slideAuthSession(id, nowMs, ttlMs) {
    const s = this.db.authSessions[id];
    if (!s || s.revoked) return null;
    if (s.expiresAtMs - nowMs < ttlMs * 0.9) {
      s.expiresAtMs = nowMs + ttlMs;
      s.lastSeenAt = new Date(nowMs).toISOString();
      this.save();
    }
    return s;
  }
  revokeAuthSession(id) {
    const s = this.db.authSessions[id];
    if (s && !s.revoked) { s.revoked = true; this.save(); }
    return s || null;
  }
  listAuthSessions(tenantId) {
    return Object.values(this.db.authSessions)
      .filter(x => x.tenantId === tenantId)
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  }
  listObservations(tenantId, limit = 200) {
    return this.db.observations.filter(o => o.tenantId === tenantId).slice(-limit).reverse();
  }
  // deleteSecureMessagesFor (v0.44.22): channelHistory reads secure messages
  // by channelId - deleting a channel without them orphans rows whose only
  // read path is already gone. The channel DELETE route sweeps them WITH the
  // row and reports the count (audit honesty).
  deleteSecureMessagesFor(channelId) {
    const before = this.db.secureMessages.length;
    this.db.secureMessages = this.db.secureMessages.filter(m => m.channelId !== channelId);
    this.save();
    return before - this.db.secureMessages.length;
  }
  seenNonce(sender, nonce) { return Boolean(this.db.nonces[`${sender}:${nonce}`]); }
  // Nonce records carry the envelope signature. Ed25519 is deterministic and
  // the signature canon covers every envelope field, so an identical signature
  // IS an identical envelope - which is what distinguishes an idempotent
  // re-delivery (the connector outbox retries by design) from a real replay.
  // Legacy entries are bare timestamps (pre-upgrade); nonceSignature() returns
  // "" for them so messaging fails closed on unknown provenance.
  recordNonce(sender, nonce, sig = "") {
    this.db.nonces[`${sender}:${nonce}`] = { at: Date.now(), sig: String(sig || "") };
    this.save();
  }
  nonceSignature(sender, nonce) {
    const r = this.db.nonces[`${sender}:${nonce}`];
    return r && typeof r === "object" ? r.sig || "" : "";
  }

  // ---- connector registry (B4): MCP/external connectors per tenant ----
  // Hardening: credentials are referenced by vault name only (credentialsRef);
  // secret values never enter this store (enforced in validateConnector).
  putConnector(c) { this.db.connectors[`${c.tenantId}:${c.name}`] = c; this.save(); return c; }
  getConnector(tenantId, name) { return this.db.connectors[`${tenantId}:${name}`] || null; }
  listConnectors(tenantId) { return Object.values(this.db.connectors).filter(c => c.tenantId === tenantId); }
  deleteConnector(tenantId, name) {
    const key = `${tenantId}:${name}`;
    if (!this.db.connectors[key]) return false;
    delete this.db.connectors[key]; this.save(); return true;
  }

  // ---- work accounts (R-5: the section 12.3 service-account-address capture) ----
  // A work account is a SANCTIONED AUTOMATION's service-account address (the
  // Yvonne/Frank-style accounts spanning intake + billing + scheduling). The
  // capture surface records which address each span runs AS; sessions mint
  // against these records only (fail closed on unknown addresses). Keyed like
  // connectors; the address matches case-insensitively but stores verbatim.
  putWorkAccount(a) { this.db.workAccounts[a.tenantId + ':' + String(a.address).toLowerCase()] = a; this.save(); return a; }
  getWorkAccount(tenantId, address) { return this.db.workAccounts[tenantId + ':' + String(address).toLowerCase()] || null; }
  listWorkAccounts(tenantId) { return Object.values(this.db.workAccounts).filter(a => a.tenantId === tenantId); }
  deleteWorkAccount(tenantId, address) {
    const key = tenantId + ':' + String(address).toLowerCase();
    if (!this.db.workAccounts[key]) return false;
    delete this.db.workAccounts[key]; this.save(); return true;
  }
  // Sessions: one per mint, expiring. The record names the work account +
  // bound agent so which automation acts AS which account is answerable.
  putWorkSession(s) { this.db.workSessions[s.id] = s; this.save(); return s; }
  getWorkSession(id) { return this.db.workSessions[id] || null; }
  listWorkSessions(tenantId) { return Object.values(this.db.workSessions).filter(s => s.tenantId === tenantId); }

  // ---- stakeholders (R-6: the section 12.3 existing-stakeholder import) ----
  // A stakeholder is a member of the business's EXISTING circle (a client,
  // partner, or contact carried over from their prior CRM/rollodex). The
  // import step reconciles that circle into the tenant at onboarding instead
  // of starting empty. Dedupe key: email (case-insensitive) when present,
  // else name+phone - a repeated import RECONCILES (updates) rather than
  // duplicating, so re-running an import is safe (idempotent by design).
  putStakeholder(s) { this.db.stakeholders[s.id] = s; this.save(); return s; }
  getStakeholder(id) { return this.db.stakeholders[id] || null; }
  listStakeholders(tenantId) { return Object.values(this.db.stakeholders).filter(s => s.tenantId === tenantId); }
  findStakeholder(tenantId, email, name, phone) {
    const key = email ? String(email).toLowerCase() : null;
    return Object.values(this.db.stakeholders).find((s) => s.tenantId === tenantId &&
      (key ? String(s.email || "").toLowerCase() === key
           : (!s.email && s.name === name && String(s.phone || "") === String(phone || "")))) || null;
  }
  deleteStakeholder(id) {
    if (!this.db.stakeholders[id]) return false;
    delete this.db.stakeholders[id]; this.save(); return true;
  }

  // ---- connector pairing (A2A_EXTENSION_SPEC §4.2) ----
  // One-time pairing codes are minted by an operator holding the gateway
  // token and consumed exactly once by an extension install over loopback.
  // The claim that consumes a code receives a per-install connector token;
  // that token PINS the extension to one tenant (the GAP-1 model) via the
  // request gate. takePairing is atomic-on-purpose: a second claim of the
  // same code finds nothing.
  putPairing(code) { this.db.pairing[code.code] = code; this.save(); return code; }
  takePairing(code) {
    const rec = this.db.pairing[code];
    if (!rec) return null;
    delete this.db.pairing[code]; this.save(); return rec;
  }
  putConnectorToken(rec) { this.db.connectorTokens[rec.token] = rec; this.save(); return rec; }
  getConnectorToken(token) { return this.db.connectorTokens[token] || null; }
  revokeConnectorToken(token) {
    if (!this.db.connectorTokens[token]) return false;
    delete this.db.connectorTokens[token]; this.save(); return true;
  }

  // ---- L2 facts (shared memory, tenant+role scoped) ----
  // Async since the 2026-12-06 embedder consensus: writes embed through the
  // model seam (flag-off = the original hash embedder, behavior-identical) and
  // stamp WHICH embedder produced the vector so search can enforce the
  // no-mix rule. Callers must await (server.js routes and tests do).
  // Provenance (docs/MUSE_INTERNALS.md §1.4): every fact carries WHERE it came
  // from (source: {kind, ref, ...} — which turn/job/writer) and WHAT IT
  // REPLACED. Overwriting a live (tenantId, role, key) does not drop the prior
  // version: it is archived onto the new fact's `history` (newest first) and
  // linked by `supersedes`, so memory_explain can walk the whole replacement
  // chain. `id`/`createdAt`/`updatedAt`/`supersedes`/`history` pass through on
  // export/import so a round-tripped bundle keeps its lineage intact.
  async putFact({ tenantId, role = '*', key, value, source = null,
                  id = null, createdAt = null, updatedAt = null,
                  supersedes = null, history = null }) {
    const { vector, model } = await embedTextAsync(
      `${key} ${typeof value === 'string' ? value : JSON.stringify(value)}`,
    );
    const mapKey = `${tenantId}:${role}:${key}`;
    const prior = this.db.facts[mapKey];
    let chain = Array.isArray(history) ? history : [];
    let sup = supersedes ?? null;
    if (prior) {
      chain = [{
        id: prior.id, value: prior.value, source: prior.source ?? null,
        createdAt: prior.createdAt ?? null, updatedAt: prior.updatedAt,
        supersedes: prior.supersedes ?? null,
      }, ...(prior.history || [])];
      sup = prior.id;
    }
    const now = this.now();
    const f = {
      id: id || this.id(), tenantId, role, key, value,
      createdAt: createdAt || now, updatedAt: updatedAt || now,
      source: source ?? null, supersedes: sup, history: chain,
      forgotten: false, // a fresh assertion revives a forgotten fact (correction semantics)
      embedding: vector, embeddingModel: model,
    };
    this.db.facts[mapKey] = f; this.save(); return f;
  }

  // memory_explain (MUSE_INTERNALS §1.4): where a fact came from and what it
  // replaced. The chain is oldest -> newest with the live fact last; each entry
  // names what superseded it. Embeddings never leave (caller strips or this
  // returns none).
  explainFact(id) {
    const f = this.getFact(id);
    if (!f) return null;
    const archived = [...(f.history || [])].reverse().map((h) => ({
      id: h.id, value: h.value, source: h.source ?? null,
      createdAt: h.createdAt ?? null, updatedAt: h.updatedAt,
      supersedes: h.supersedes ?? null, supersededBy: null,
    }));
    for (let i = 0; i < archived.length; i++)
      archived[i].supersededBy = archived[i + 1]?.id ?? f.id;
    archived.push({
      id: f.id, value: f.value, source: f.source ?? null,
      createdAt: f.createdAt, updatedAt: f.updatedAt,
      supersedes: f.supersedes ?? null, supersededBy: null, current: true,
    });
    return {
      fact: {
        id: f.id, tenantId: f.tenantId, role: f.role, key: f.key,
        value: f.value, source: f.source ?? null,
        createdAt: f.createdAt, updatedAt: f.updatedAt,
        supersedes: f.supersedes ?? null, versions: archived.length,
        forgotten: f.forgotten ?? false,
      },
      chain: archived,
    };
  }

  // Hybrid memory search (SPEC B2): keyword overlap + cosine similarity over
  // 384-dim embeddings (same dimensionality as the Muse reference MiniLM
  // setup). The query embeds through the SAME seam as writes, and only facts
  // from the SAME embedder are cosine-scored (ChatGPT's no-mix rule: a model
  // vector against a hash vector is meaningless - those facts contribute
  // keyword score only). Blend weights are the original 50/50 constants,
  // pending recalibration on a real baseline corpus (consensus step 4).
  async searchFacts(tenantId, query, role = '*', limit = 10) {
    const { vector: q, model: qModel } = await embedTextAsync(query);
    const terms = new Set(String(query).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    return Object.values(this.db.facts)
      .filter(f => f.tenantId === tenantId && !f.forgotten && (f.role === role || f.role === '*' || role === '*'))
      .map(f => {
        const text = `${f.key} ${typeof f.value === 'string' ? f.value : JSON.stringify(f.value)}`.toLowerCase();
        const keyword = [...terms].filter(t => text.includes(t)).length / Math.max(1, terms.size);
        const sameModel = (f.embeddingModel || EMBED_HASH) === qModel;
        const vector = sameModel && f.embedding?.length ? cosine(q, f.embedding) : 0;
        return { ...f, embedding: undefined, embeddingModel: undefined, score: Number((BLEND_KEYWORD * keyword + BLEND_VECTOR * Math.max(0, vector)).toFixed(4)) };
      })
      .filter(f => f.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
  // Aggregate embedder-tag counts (METADATA, not vector data - the no-leak
  // contract strips embeddings from every API surface; these counts are how
  // the cutover probe proves the model path is actually live without
  // trusting the flag: write a fact, watch the model tag's count move.
  // MEMORY_CUTOVER_RUNBOOK §2.
  factsByModel() {
    const counts = {};
    for (const f of Object.values(this.db.facts)) {
      const tag = f.embeddingModel || EMBED_HASH;
      counts[tag] = (counts[tag] || 0) + 1;
    }
    return counts;
  }
  // role='*' is a WILDCARD ("all roles"), not "only untagged" — aligned with
  // searchFacts' semantics. Found live 2026-12-09 (tools/qa-audit/crud-probe.mjs):
  // the old filter hid role-tagged facts from GET /api/memory AND /api/export
  // while search kept returning them ("deleted but still searchable" symptom),
  // and export silently dropped them (portability data loss) — v0.44.12 fix.
  // An explicit role still filters to own-role + shared ('*') facts.
  getFacts(tenantId, role = '*', { includeForgotten = false } = {}) {
    return Object.values(this.db.facts)
      .filter(f => f.tenantId === tenantId && (includeForgotten || !f.forgotten) &&
        (role === '*' || f.role === role || f.role === '*'));
  }
  // Soft-forget (Supermemory lifecycle, 2026-12-31): the fact stops being
  // retrieved or listed but stays stored with its full history, reversible
  // via unretireFact or by simply re-asserting the key (putFact revives).
  // Distinct from deleteFact, which removes the row outright.
  retireFact(id) {
    for (const f of Object.values(this.db.facts))
      if (f.id === id) { f.forgotten = this.now(); this.save(); return true; }
    return false;
  }
  unretireFact(id) {
    for (const f of Object.values(this.db.facts))
      if (f.id === id) { f.forgotten = false; this.save(); return true; }
    return false;
  }
  // FACTS ARE KEYED BY ${tenantId}:${role}:${key}, not by id (putFact) -
  // id lookups must SCAN (caught live: id-keyed deletes 404'd on a fresh
  // create; the fail-closed tests couldn't tell route-miss from not-found).
  getFact(id) { return Object.values(this.db.facts).find(f => f.id === id) || null; }
  // Single-row removal (v0.43.31): facts had no delete surface at all - QA
  // residue piled up with no way out short of a full tenant teardown.
  deleteFact(id) {
    for (const [k, f] of Object.entries(this.db.facts))
      if (f.id === id) { delete this.db.facts[k]; this.save(); return true; }
    return false;
  }
  // Mirror read-repair needs "does the authoritative store still have this
  // (tenantId, role, key)?" — keyed like putFact's identity, unlike getFact
  // which scans by the row id (v0.43.31 lesson).
  hasFact(tenantId, role, key) {
    return Object.values(this.db.facts).some(
      f => f.tenantId === tenantId && f.role === role && f.key === key);
  }

  // ---- tenant teardown (ONBOARDING.md finding R-3) ----
  // One cascade for BOTH store backends (SqliteStore subclasses this and
  // persists the same document), so teardown can never half-purge a tenant on
  // one backend and fully purge it on the other. Every tenant-owned row goes:
  // sessions(+messages), tasks, approvals, facts, checkpoints, connectors,
  // agents, channels, secure messages, replay nonces, pairing codes, connector
  // tokens, spaces, and finally the tenant record itself. The ONLY survivor is
  // one tombstone audit row - the deletion itself must stay reconstructable
  // from the audit trail (same acceptance bar as the tenant-zero proof).
  //
  // Belt-and-braces matching: rows are matched by .tenantId OR by the
  // provision id convention `${tenantId}-${layerId}` (agents/nonces/older
  // secure messages predate their tenantId field), so a legacy row cannot leak
  // past a teardown.
  deleteTenantCascade(tenantId, actor = 'owner') {
    const t = this.db.tenants[tenantId];
    if (!t) return null;
    const idPrefix = `${tenantId}-`;
    const byTenant = (r) => r && (r.tenantId === tenantId || String(r.id || '').startsWith(idPrefix));
    // sweep(): one deletion shape for every keyed table - keeps the cascade a
    // declarative inventory instead of eleven hand-rolled loops
    const sweep = (table, drop = byTenant) => {
      let n = 0;
      for (const [k, v] of Object.entries(table)) if (drop(v, k)) { delete table[k]; n++; }
      return n;
    };
    const purged = {};

    // sessions own their message arrays - drop both
    const sessionIds = Object.values(this.db.sessions).filter(byTenant).map(s => s.id);
    purged.sessions = sessionIds.length;
    purged.messages = sessionIds.reduce((n, id) => n + (this.db.messages[id]?.length || 0), 0);
    for (const id of sessionIds) { delete this.db.sessions[id]; delete this.db.messages[id]; }
    // orphan message arrays (session row missing) keyed to purged sessions
    for (const key of Object.keys(this.db.messages)) {
      if (!this.db.sessions[key]) { purged.messages += this.db.messages[key].length; delete this.db.messages[key]; }
    }

    purged.tasks = sweep(this.db.tasks);
    purged.approvals = sweep(this.db.approvals);
    purged.facts = sweep(this.db.facts);
    purged.checkpoints = sweep(this.db.checkpoints);
    // background deliveries are tenant-owned bus rows (they carry content).
    purged.deliveries = sweep(this.db.deliveries);
    // R-6 stakeholders are tenant-owned: the exit path clears them too.
    purged.stakeholders = sweep(this.db.stakeholders);
    // connectors are keyed `${tenantId}:${name}` - prefix match also catches
    // records whose tenantId field drifted
    purged.connectors = sweep(this.db.connectors, (v, k) => k.startsWith(`${tenantId}:`) || byTenant(v));
    const purgedAgentIds = new Set();
    purged.agents = sweep(this.db.agents, (v, k) => {
      if (!byTenant(v)) return false;
      purgedAgentIds.add(k);
      return true;
    });
    purged.channels = sweep(this.db.channels);
    purged.secureMessages = 0;
    this.db.secureMessages = this.db.secureMessages.filter(m => {
      const drop = byTenant(m) || String(m.sender || '').startsWith(idPrefix);
      if (drop) purged.secureMessages++;
      return !drop;
    });
    // replay nonces are keyed `${sender}:${nonce}` where sender is an agent id.
    // Match the exact purged agent ids plus the dashed provision prefix - a
    // bare tenantId prefix would cross-purge a sibling tenant named
    // "acme2" when tearing down "acme".
    purged.nonces = sweep(this.db.nonces, (_v, k) => {
      const sender = k.slice(0, k.lastIndexOf(':'));
      return purgedAgentIds.has(sender) || sender.startsWith(idPrefix);
    });
    purged.pairing = sweep(this.db.pairing);
    purged.connectorTokens = sweep(this.db.connectorTokens);
    purged.spaces = sweep(this.db.spaces);
    purged.artifacts = sweep((this.db.artifacts ||= {}));

    // audit rows for the tenant go too (they can carry content detail); the
    // tombstone below is the retained evidence of the deletion itself
    purged.audit = 0;
    this.db.audit = this.db.audit.filter(a => {
      const drop = a.tenantId === tenantId;
      if (drop) purged.audit++;
      return !drop;
    });
    delete this.db.tenants[tenantId];
    // tombstone: written after the purge so it cannot purge itself
    this.db.audit.push({
      id: this.id(), ts: this.now(), tenantId, actor,
      action: 'tenant.deleted',
      detail: { name: t.name || null, purged },
    });
    this.save();
    return purged;
  }
}

// Embedder seam lives in embedder.js (2026-12-06 consensus). These exports
// stay here for compatibility (pgvector.js imports them from store.js) and
// for the flag-off path: `embedText` is the deterministic hash embedder.
import { embedTextAsync, hashEmbed, EMBED_HASH } from "./embedder.js";

// Search blend weights (original 50/50; consensus step 4 recalibrates these
// on a real baseline corpus once the model embedder is live - do not "tune"
// them by feel before that). Env-configurable for the cutover (runbook §3:
// measured basis on a real model is vector 0.7 / keyword 0.3) via
// ANGELAGENT_MEMORY_BLEND="vector/keyword" (e.g. "0.7/0.3"); the DEFAULT
// stays 0.5/0.5 so flag-off behavior is byte-identical. Invalid values warn
// loudly and use the default - this codebase does not silently accept
// garbage config (no-silent-fallbacks), and a mis-tuned blend is degradation
// anyway, never data loss.
export function readBlend(spec = process.env.ANGELAGENT_MEMORY_BLEND || "") {
  const s = String(spec).trim();
  const m = s.match(/^(\d(?:\.\d+)?)\/(\d(?:\.\d+)?)$/);
  if (!m) {
    if (s) console.warn(`[memory] ANGELAGENT_MEMORY_BLEND="${s}" is not "vector/keyword" (e.g. 0.7/0.3) - using 0.5/0.5`);
    return { vector: 0.5, keyword: 0.5 };
  }
  const vector = Number(m[1]);
  const keyword = Number(m[2]);
  if (vector <= 0 || keyword <= 0 || vector > 1 || keyword > 1) {
    console.warn(`[memory] ANGELAGENT_MEMORY_BLEND="${s}" out of range (each 0..1, > 0) - using 0.5/0.5`);
    return { vector: 0.5, keyword: 0.5 };
  }
  return { vector, keyword };
}
const { vector: BLEND_VECTOR, keyword: BLEND_KEYWORD } = readBlend();

export function embedText(text) {
  return hashEmbed(text);
}

export function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += a[i] * b[i];
  return dot; // inputs are unit-normalized at embed time
}

// Minimal schedule support: { everyMinutes: n } or { at: ISO }.
export function nextRun(schedule, from = new Date()) {
  if (!schedule) return null;
  if (schedule.everyMinutes) return new Date(from.getTime() + schedule.everyMinutes * 60000).toISOString();
  if (schedule.at) return schedule.at;
  return null;
}
