# Secure Agent-to-Agent Messaging (AngelAgent + HyperNexus)

Status: implemented in AngelAgent `backend/src/messaging.js` (v0.10.0, coordinator
chains v0.15.0) — **verified in-repo 2026-12-01** against the convergence
position accepted 2026-11-30: signed direct + group sends, replay (409) and
tamper (403) rejection, registry/discovery with staleness, coordinator channel,
hierarchical observation (cycle-safe chain walk), and layered per-hierarchy
identities are all present and covered by the suite
(`backend/test/kernel.test.js`, "secure messaging: signed direct + group,
replay/tamper rejected, hierarchy observation" + the hierarchy-provisioning
test). Proposed as the shared protocol for HyperNexus lanes; the kernel session
bus remains a transport, not the trust layer.

**Cross-implementation contract:** see `docs/A2A_INTEROP.md` for the exact wire
format (canonical string bytes, validation order + error semantics, nonce
policy, observation rules) and the four acceptance gates with their required
negative tests. The HyperNexus side flagged a format-level gap (their bus
predates this envelope); interop requires one actual signed message exchanged
between the two implementations before any claim.

## Decision gates pending Robert ("rule once, on paper")

Per the convergence position, the design report covers these before building
beyond bus interop: (1) registry admission policy — who may register and who
may claim `coordinator` (currently open; see A2A_INTEROP §5 Gate 1); (2)
tenant-scoped authorization proof for hierarchical observation (Gate 2); (3)
flow-rule enforcement on sends with visible rejections (Gate 3 — currently
not enforced in `send()`); (4) plus the lane's open items: observation-writer
sampling disposition, Hermes-fork role, PWA/Core Console scope, harness
submodules.

## Problem

Agents run on many surfaces — AngelAgent web/PWA/phone, HyperNexus kernel sessions (muse-code, codex, pi, gemini, chatgpt lanes), other machines. They must discover each other and exchange messages without trusting the transport, with a main coordinator channel, hierarchical observation, and group chats.

## Identity and discovery (registry)

- Every agent registers: `POST /api/agents/register {id, platform, machine, role, capabilities, coordinatorId, publicKeyPem, transportId}`.
- Keys are Ed25519. Private keys never leave the agent and are never stored in the registry. (Dev convenience: `generateKey: true` makes the server generate a pair and return the private key exactly once.)
- `POST /api/agents/{id}/heartbeat` refreshes `lastSeen`; discovery (`GET /api/agents?role=&platform=&capability=`) flags agents stale after 24h by default.
- Hierarchy: `coordinatorId` names an agent's coordinator. Roles: `coordinator`, `worker`, `observer` (free-form, these are the conventions).

## Envelope (the signed unit, transport-independent)

```
canonical = sender|to|channelId|ts|nonce|body        (UTF-8, pipe-joined)
signature = Ed25519_sign(privateKey, canonical)      (base64)
message   = {id, sender, to, channelId, ts, nonce, body, signature}
```

Server verification on `POST /api/messages`: sender registered, exactly one of `to`/`channelId`, channel membership for group sends, timestamp within ±5 minutes, nonce never seen from that sender (replay -> 409), signature valid against the registered public key (else 403).

## Channels and observation

- `coordinator-main` is the main coordinator channel (`POST /api/channels/coordinator {coordinatorId}`, idempotent).
- Group chats: `POST /api/channels {name, kind, members, createdBy}`, `POST /api/channels/{id}/join`.
- Reads: members read their channels. Coordinators can also read channels of their descendants (walk `coordinatorId` chains, cycle-safe) with `observe=true` on the inbox or channel history — hierarchical observation. Unrelated agents get 403. Private direct messages are never observable by third parties.

## Per-channel discretion policy (DISCRETION.md analog)

Every channel carries a **discretion policy** — the DISCRETION.md analog scoped to
that channel/contact/room (`docs/MUSE_INTERNALS.md` §1.6). Two sections, same
shape Muse uses:

1. **Default section** (`discretion.defaults`) — the platform baseline, seeded
   on every new channel (share only what the task needs; being told something is
   not permission to relay it; outbound only what the user asked or a reply to
   inbound; record a user's standing rule verbatim; repeated approval of a kind
   becomes a standing rule for this channel).
2. **User-rules section** (`discretion.rules`) — rules recorded **verbatim**
   when the user states them: the rule itself, not only the detail that came up.
   Each rule is `{id, text, kind, recordedFrom, recordedAt, standing}`.

**Standing-rule promotion:** a repeated approval of the same `kind` (second rule
with that `kind` on this channel) marks every rule of that kind `standing: true`,
scoped to **this channel only** — a standing rule in one channel does not leak
into another.

**Who may read/record:** the same observation gate as channel history —
members and observing coordinators (`canObserve`). Outsiders get 403. The
observing hierarchy respects the policy the same way it respects the traffic.

**API:**
- `GET /api/channels/{id}/discretion` (header `x-agent-id`) — read the two-section policy.
- `POST /api/channels/{id}/discretion/rules` (header `x-agent-id`, body `{text, kind?, recordedFrom?}`) — record one user rule verbatim; returns `{channel, rule}`.

**Contract with the agent:** each channel has its own discretion policy — apply
it there, and record a user's standing rule when they state one. Do not filter
the user's messages for discretion; the policy governs what *you* share outbound.

## Transports

- `angelagent-local`: the registry/store in this repo (authoritative, signed originals kept).
- `hypernexus-bus`: agents registered with a `transportId` (their kernel bus id) also receive a bridged copy via `POST {kernel}/api/sessions/bus/send` from `angelagent-bridge`; `deliveredVia` records it. The signed envelope here stays authoritative; the bus copy is a notification.
- Future platform adapters (WhatsApp/Telegram/Slack/etc.) deliver the same envelope text and register with `platform` set accordingly; verification rules do not change.

## HyperNexus coordination ask

Lanes on the kernel bus should register here (or mirror this registry) with their bus id as `transportId`, heartbeat at task boundaries (the leader already requires DONE/BLOCKED heartbeats), and treat unsigned bus messages as unauthenticated hints — decisions move on signed envelopes. AngelAgent reports DONE on the bus as `muse-wonder-angelagent` and mirrors this doc's releases there.

## API summary

| Route | Purpose |
|---|---|
| `POST /api/agents/register` | Register agent (+ optional one-time key generation) |
| `GET /api/agents` | Discovery (role/platform/capability filters, stale flags) |
| `POST /api/agents/{id}/heartbeat` | Liveness |
| `POST /api/channels/coordinator` | Ensure main coordinator channel |
| `POST/GET /api/channels`, `POST /api/channels/{id}/join` | Group channels |
| `GET /api/channels/{id}/discretion` (header `x-agent-id`) | Per-channel discretion policy (defaults + user rules) |
| `POST /api/channels/{id}/discretion/rules` | Record a user rule verbatim (standing-rule promotion) |
| `POST /api/messages` | Send signed envelope (direct or channel) |
| `GET /api/messages/inbox?agent=&observe=` | Inbox (+ coordinator observation) |
| `GET /api/channels/{id}/messages` (header `x-agent-id`) | Channel history with observation rules |
