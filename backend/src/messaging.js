// Secure agent-to-agent messaging (docs/MESSAGING.md).
//
// Why: AngelAgent agents run on many surfaces (web, phone, HyperNexus kernel
// sessions, other machines). They need to find each other and talk without
// trusting the transport: every message is an Ed25519-signed envelope,
// verified against the sender's registered public key, with replay
// protection (per-sender nonces + timestamp window). Discovery is the
// agent registry (platform, machine, role, capabilities, hierarchy).
// Hierarchy: each agent may name a coordinatorId; coordinators (and the
// main coordinator) can observe channels of their descendants, nobody else
// can. Group chat = a channel with >2 members. Transports deliver the same
// envelope (local store here; HyperNexus session bus bridge in server.js).
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify, randomUUID } from 'node:crypto';

export const COORDINATOR_CHANNEL_ID = 'coordinator-main';
const TS_WINDOW_MS = 5 * 60 * 1000;

export function generateIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

export function canonicalEnvelope({ sender, to = '', channelId = '', ts, nonce, body }) {
  return [sender, to, channelId, ts, nonce, body].join('|');
}

export function signEnvelope(privateKeyPem, envelope) {
  return sign(null, Buffer.from(canonicalEnvelope(envelope)), createPrivateKey(privateKeyPem)).toString('base64');
}

export function verifyEnvelope(publicKeyPem, envelope, signatureB64) {
  try {
    return verify(null, Buffer.from(canonicalEnvelope(envelope)), createPublicKey(publicKeyPem), Buffer.from(signatureB64, 'base64'));
  } catch { return false; }
}

// Is `agentId` an ancestor coordinator of any channel member (or the agent
// themself)? Walks coordinatorId chains; depth-capped, cycle-safe.
export function canObserve(store, agentId, channel) {
  if (!channel || !agentId) return false;
  if (channel.members.includes(agentId)) return true;
  const agent = store.getAgent(agentId);
  if (agent?.role === 'coordinator' && channel.id === COORDINATOR_CHANNEL_ID) return true;
  for (const memberId of channel.members) {
    let cursor = store.getAgent(memberId);
    const seen = new Set();
    while (cursor?.coordinatorId && !seen.has(cursor.id)) {
      if (cursor.coordinatorId === agentId) return true;
      seen.add(cursor.id);
      cursor = store.getAgent(cursor.coordinatorId);
    }
  }
  return false;
}

export class MessagingService {
  constructor(store, { now = () => Date.now() } = {}) {
    this.store = store;
    this.now = now;
  }

  registerAgent({ id, platform = 'web', machine = '', role = 'worker', capabilities = [], coordinatorId = null, publicKeyPem, transportId = null }) {
    if (!id || !/^[a-z0-9][a-z0-9-_.]{1,80}$/i.test(id)) throw Object.assign(new Error('agent id required (letters, digits, - _ .)'), { status: 400 });
    if (!publicKeyPem) throw Object.assign(new Error('publicKeyPem required (private keys never leave the agent)'), { status: 400 });
    if (coordinatorId && !this.store.getAgent(coordinatorId)) throw Object.assign(new Error('coordinatorId must name a registered agent'), { status: 400 });
    const agent = {
      id, platform, machine, role, capabilities: capabilities.map(String),
      coordinatorId, publicKeyPem, transportId,
      lastSeen: new Date(this.now()).toISOString(), registeredAt: new Date(this.now()).toISOString(),
    };
    this.store.putAgent(agent);
    return agent;
  }

  heartbeat(id) {
    const agent = this.store.getAgent(id);
    if (!agent) return null;
    return this.store.putAgent({ ...agent, lastSeen: new Date(this.now()).toISOString() });
  }

  discover({ role, platform, capability, freshWithinMs = 24 * 3600 * 1000 } = {}) {
    const cutoff = this.now() - freshWithinMs;
    return this.store.listAgents()
      .filter(a => (!role || a.role === role) && (!platform || a.platform === platform) && (!capability || a.capabilities.includes(capability)))
      .map(a => ({ ...a, stale: Date.parse(a.lastSeen) < cutoff }));
  }

  ensureCoordinatorChannel(coordinatorId) {
    let channel = this.store.getChannel(COORDINATOR_CHANNEL_ID);
    if (!channel) {
      channel = {
        id: COORDINATOR_CHANNEL_ID, name: 'Main coordinator', kind: 'coordinator',
        members: coordinatorId ? [coordinatorId] : [], createdBy: coordinatorId || 'system',
        createdAt: new Date(this.now()).toISOString(),
      };
      this.store.putChannel(channel);
    } else if (coordinatorId && !channel.members.includes(coordinatorId)) {
      channel = this.store.putChannel({ ...channel, members: [...channel.members, coordinatorId] });
    }
    return channel;
  }

  createChannel({ id, name, kind = 'group', members = [], createdBy }) {
    if (!name) throw Object.assign(new Error('channel name required'), { status: 400 });
    for (const m of members) if (!this.store.getAgent(m)) throw Object.assign(new Error(`unknown member agent: ${m}`), { status: 400 });
    const channel = {
      id: id || randomUUID(), name, kind,
      members: [...new Set([...(createdBy ? [createdBy] : []), ...members])],
      createdBy: createdBy || null, createdAt: new Date(this.now()).toISOString(),
    };
    return this.store.putChannel(channel);
  }

  joinChannel(channelId, agentId) {
    const channel = this.store.getChannel(channelId);
    if (!channel) return null;
    if (!this.store.getAgent(agentId)) throw Object.assign(new Error('unknown agent'), { status: 400 });
    if (!channel.members.includes(agentId)) this.store.putChannel({ ...channel, members: [...channel.members, agentId] });
    return this.store.getChannel(channelId);
  }

  // Send a signed envelope. Exactly one of `to` (direct) or `channelId`.
  send({ sender, to = '', channelId = '', body, ts, nonce, signature }) {
    const agent = this.store.getAgent(sender);
    if (!agent) throw Object.assign(new Error('sender is not registered'), { status: 403 });
    if (!body || typeof body !== 'string') throw Object.assign(new Error('body required'), { status: 400 });
    if (Boolean(to) === Boolean(channelId)) throw Object.assign(new Error('exactly one of to / channelId required'), { status: 400 });
    if (to && !this.store.getAgent(to)) throw Object.assign(new Error('recipient is not registered'), { status: 404 });
    let channel = null;
    if (channelId) {
      channel = this.store.getChannel(channelId);
      if (!channel) throw Object.assign(new Error('channel not found'), { status: 404 });
      if (!channel.members.includes(sender)) throw Object.assign(new Error('sender is not a channel member'), { status: 403 });
    }
    const tsNum = Number(ts);
    if (!Number.isFinite(tsNum) || Math.abs(this.now() - tsNum) > TS_WINDOW_MS) throw Object.assign(new Error('timestamp outside acceptance window'), { status: 400 });
    if (!nonce || this.store.seenNonce(sender, nonce)) throw Object.assign(new Error('nonce missing or replayed'), { status: 409 });
    const envelope = { sender, to, channelId, ts: tsNum, nonce, body };
    if (!verifyEnvelope(agent.publicKeyPem, envelope, signature || '')) throw Object.assign(new Error('signature verification failed'), { status: 403 });
    this.store.recordNonce(sender, nonce);
    const message = {
      id: randomUUID(), ...envelope, signature,
      recipients: channel ? channel.members.filter(m => m !== sender) : [to],
      deliveredVia: ['angelagent-local'],
      at: new Date(this.now()).toISOString(),
    };
    this.store.addSecureMessage(message);
    return message;
  }

  inbox(agentId, { observe = false } = {}) {
    return this.store.listSecureMessages().filter(m => {
      if (m.recipients.includes(agentId) || m.sender === agentId) return true;
      if (!observe || !m.channelId) return false;
      return canObserve(this.store, agentId, this.store.getChannel(m.channelId));
    });
  }

  channelHistory(agentId, channelId) {
    const channel = this.store.getChannel(channelId);
    if (!channel) return null;
    if (!canObserve(this.store, agentId, channel)) throw Object.assign(new Error('not a member and not an observing coordinator'), { status: 403 });
    return this.store.listSecureMessages().filter(m => m.channelId === channelId);
  }
}
