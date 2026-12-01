# Secure Agent-to-Agent Messaging (AngelAgent + HyperNexus)

Status: implemented in AngelAgent `backend/src/messaging.js` (v0.10.0). Proposed as the shared protocol for HyperNexus lanes; the kernel session bus remains a transport, not the trust layer.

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
| `POST /api/messages` | Send signed envelope (direct or channel) |
| `GET /api/messages/inbox?agent=&observe=` | Inbox (+ coordinator observation) |
| `GET /api/channels/{id}/messages` (header `x-agent-id`) | Channel history with observation rules |
