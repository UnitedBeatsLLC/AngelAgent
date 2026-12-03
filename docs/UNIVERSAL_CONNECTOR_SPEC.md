# Universal Session Connector Spec (v1) — browser extension + bridge

> Companion to `A2A_INTEROP.md` (the wire format is normative there; this
> document does not redefine it). Purpose: let **Muse.ai, IronBeat/AngelAgent,
> Grok, Dot, Duet, and any standard web chat** read session history, submit
> prompts, and bidirectionally coordinate with local CLI/TUI and desktop-GUI
> sessions **without raw Edge CDP access**. CDP remains a dev tool, not a
> dependency. Authority: Master Multi-Agent Architecture directive §3
> (2026-12-03) — design contract given there and honored here.

## 0. Layering rule (the one sentence that prevents future mess)

> The **bus carries signed envelopes**; the **extension translates surfaces**;
> no web surface ever becomes a source of truth.

Everything below follows from that: identities, messages, and authorization
live in the local platform (AngelAgent/HyperNexus bus); the extension is a
stateless lens. Closed a browser mid-sentence and nothing is lost.

## 1. Components

```
┌────────────────────────────────────────────────────────────────────┐
│ Browser profile                                                    │
│  ┌──────────────────────┐   ┌───────────────────────────────────┐  │
│  │ Background service   │◄──┤ Per-site adapters (one per chat   │  │
│  │ worker (SW)          │   │ surface: muse, chatgpt, grok, …)  │  │
│  │ • Ed25519 identity   │   │ • DOM read (history harvest)      │  │
│  │ • WS/native bridge   │   │ • DOM write (prompt injection)    │  │
│  │ • envelope sign/verify│  │ • surface events → envelopes      │  │
│  └──────────┬───────────┘   └───────────────────────────────────┘  │
└─────────────┼──────────────────────────────────────────────────────┘
              │ WebSocket (localhost) or native messaging
┌─────────────▼──────────────────────────────────────────────────────┐
│ Local platform: AngelAgent / HyperNexus bus                        │
│  registry • discovery • signed-envelope routing • observation      │
│  coordinator channel • multi-agent group chats • cross-machine     │
└────────────────────────────────────────────────────────────────────┘
```

### 1.1 Background service worker (the only privileged part)

- **Holds the device's Ed25519 identity keypair.** The private key is
  generated in the SW (`crypto.subtle.generateKey`, `extractable: false`
  where supported) and **never leaves the device** — consistent with
  `A2A_INTEROP.md` §1 ("never transmitted, never stored server-side").
- Maintains the **persistent link** to the local bus:
  1. **Primary:** WebSocket to the local AngelAgent/HyperNexus bridge
     (`ws://127.0.0.1:<port>/ws/a2a`) with a one-time pairing (see §4).
  2. **Fallback:** browser native-messaging host (a tiny local binary that
     speaks the same frames) when WS is blocked by browser policy.
- Signs outbound envelopes (`A2A_INTEROP.md` §2.1 canonical string:
  `sender|to|channelId|ts|nonce|body`), verifies inbound ones against the
  registry's SPKI keys, enforces the ±5-minute window and nonce policy
  locally **before** any DOM write.
- Maintains its own small outbox (IndexedDB) for at-least-once delivery;
  dedupe by `id` on the receiver makes retries safe.

### 1.2 Per-site adapters (thin, stateless, replaceable)

An adapter is a **content script + declarative manifest** — no keys, no
routing, no trust decisions. Its whole job: translate.

```yaml
# adapter manifest (example: muse.ai)
id: muse
matches: ["https://muse.ai/*"]
roles: [history-read, prompt-inject]      # what this surface can do
selectors:
  thread_root: "[data-thread]"
  message: ".message-card"
  author: ".msg-name"
  timestamp: ".msg-time"
  composer: "textarea[aria-label='Message']"
  send_button: "button[aria-label='Send']"
harvest:
  fields: { author: author, at: timestamp, text: message }
inject:
  strategy: focus-type-send          # trusted-IME level input
  verify_after: "message appears in thread"
```

**Contract (hard requirements):**

1. **Read:** harvest thread history into canonical `body` strings tagged with
   surface-local author + timestamp. Harvested text is *evidence*, not
   authority — it becomes an A2A envelope only after the SW signs it with
   `kind: "surface.observation"` (observation is read-only, per
   `A2A_INTEROP.md` §3).
2. **Write:** inject inbound replies only after **signature + policy**
   verification passed in the SW (§2.2 order). An adapter can never be handed
   unsigned text. Injection uses focus + trusted input events (the CDP-level
   `Input.insertText` equivalent), then **verifies** the message actually
   appeared; failed verification is reported as `inject.failed`, never faked.
3. **No ambient authority:** adapters receive only the rendered envelope
   (text + display name), never keys, tokens, or other tenants' data.
4. **Replaceability:** a site redesign breaks exactly one adapter file. No
   adapter failure may affect the SW, other adapters, or the bus.

### 1.3 Transport hierarchy (normative)

| Priority | Transport | When |
|---|---|---|
| 1 | **Native session APIs** (platform REST/MCP endpoints, session exports) | whenever the surface exposes one — e.g. AngelAgent's own `/api/*`, kernel MCP |
| 2 | **MCP bridge** (HyperNexus MCP tools for session read/append) | for harness sessions (pi, codex, CLI/TUI) that are MCP-registered |
| 3 | **DOM web-UI adapter** | only for closed, API-less web surfaces (muse-style chat UIs) |

Adapters MUST declare which transport they implement; the SW negotiates
downward and records `deliveredVia[]` on every envelope (spec §2.3) so the
audit trail shows which leg was used.

## 2. Messaging semantics

### 2.1 What flows over the wire

Exactly the `A2A_INTEROP.md` §2 envelope. This spec adds only two `kind`
conventions (inside `body`, JSON-stringified before signing):

| kind | direction | meaning |
|---|---|---|
| `surface.observation` | surface → bus | harvested thread text (read-only evidence) |
| `surface.prompt` | bus → surface | a reply/instruction to inject into the surface's composer |
| `coordinator.brief` / `coordinator.decision` | any ↔ coordinator channel | fleet coordination on the main channel (see §3) |

### 2.2 Validation on receipt (extension side)

The SW runs the full `A2A_INTEROP.md` §2.2 table before any injection, and
**fail-closed**: any failed check = no DOM write + a visible rejection in the
extension popup (with the machine-readable reason). The popup is the only
place rejection reasons surface; the surface itself never shows raw errors.

### 2.3 Multi-machine

Cross-machine legs ride the HyperNexus bus (mesh/gossip endpoints); the
envelope is unchanged, `deliveredVia[]` accumulates hops. The receiving
machine verifies the signature itself — a relayed envelope is never trusted
on the relay's word.

## 3. Coordinator channel & hierarchical observation

- The **main coordinator channel** (`coordinator-main`, per
  `A2A_INTEROP.md` §3 rule 2) can be hosted by **any** platform or machine:
  whoever holds the coordinator identity key. Election is out of scope for
  the wire; the registry records `coordinatorId` chains for observation
  (cycle-safe, depth-capped walking — already implemented in
  `messaging.js`).
- **Group chats** spanning surfaces: a channel is just an envelope fan-out
  list; a message typed in the muse adapter can land in a ChatGPT window and
  a CLI session in the same round, each leg signed and observed.
- **Observation is read-only and non-principal** (Gate 4): the coordinator
  sees across children (tenant-scoped — Gate 2 negative tests apply) but
  cannot send as them. The extension enforces this at the SW layer: outbound
  envelopes must be signed with the **sender's own** key — there is no API
  to sign as someone else.

## 4. Pairing & security model

1. **Pairing:** the local bus issues a one-time pairing code (QR or paste).
   The SW generates its keypair and registers with `publicKeyPem` +
   `transportId: "ext:<profile-hash>"`. The registry admission policy
   (Gate 1) decides whether extension identities may register (Robert's
   ruling pending — default for v1: platform-token-signed pairing only).
2. **Key custody:** keys in the SW's IndexedDB, `extractable: false` where
   supported; export requires an explicit, user-visible action. Losing a
   device = revoke its `id` in the registry (admission layer).
3. **Injection safety:** adapters only write to known composer selectors;
   harvested HTML is rendered as **text**, never `innerHTML` (no XSS from a
   hostile surface); all injection goes through the manifest's strategy.
4. **Tenant scoping:** the SW pins tenants exactly like the platform
   (GAP-1 closed model): a token/identity is bound to its tenant and cannot
   address another (`deny-because-scoped`).
5. **Permission model (browser):** `storage`, `scripting`, host permissions
   per adapter `matches`, `nativeMessaging` optional. No `<all_urls>`.

## 5. Failure modes (all observable, none silent)

| Failure | Behavior |
|---|---|
| Bus unreachable | outbox buffers (cap 200 envelopes), popup shows "disconnected"; retry with backoff |
| Signature invalid / replay / stale ts | reject + popup reason; never injected |
| Site DOM changed | adapter self-reports `inject.failed`/`harvest.empty`; SW marks adapter degraded and says so in the popup |
| Coordinator unreachable | per-`A2A_INTEROP.md`: interop claims stop until a real signed message round-trips |

## 6. Acceptance gates (mirror the interop proof's discipline)

1. **One real signed round-trip per surface adapter**: observation in, prompt
   out, verified end-to-end (surface → SW → bus → SW → surface).
2. **Negative tests on every adapter**: unsigned inbound is never injected;
   cross-tenant envelopes are `deny-because-scoped`; replayed envelopes are
   409-class rejected.
3. **DOM-fallback demotion test**: with the native API stubbed out, the
   adapter demotes to DOM transport and `deliveredVia[]` records it.
4. **Key-custody test**: no code path returns private key bytes outside the
   SW export flow.

## 7. Repo layout (planned)

```
connectors/            (new top-level, this repo)
  extension/           manifest + service worker + popup
  adapters/            muse.js, chatgpt.js, grok.js, dot.js, duet.js, generic.js
  native-host/         WS/native-messaging bridge binary
  SPEC.md              -> docs/UNIVERSAL_CONNECTOR_SPEC.md (this file)
```

Status (2026-12-03): **spec complete, implementation not started** — sequenced
after the tenant-zero depth items per the consensus ship-gate; this document
is the contract any implementation (including a HyperNexus-side co-build) is
checked against.
