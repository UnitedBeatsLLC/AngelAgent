# A2A Extension Spec — Universal Browser Extension & Connector (v1)

> Companion to [A2A_INTEROP.md](A2A_INTEROP.md) (the wire format). That spec owns
> identity, envelopes, and canonical signing; **this spec owns the transport and
> adapter layer** that lets web chat surfaces (Muse.ai, Grok, Dot, Duet, and any
> standard web chat) join the A2A network **without raw Edge CDP access**.
> Governing scope (unchanged from A2A_INTEROP): session input/output only — no
> credential moves, no billing, no outside sends, no deploys.
> Status: **SPEC — implementation queued.** Debate targets are marked `DECIDE:`.

## 0. Problem statement

Today, cross-harness coordination on shared machines runs through raw Edge CDP
port 9222: powerful, but fragile (input-buffer collisions between agents, shared
tab ownership, full browser control = high blast radius) and impossible to ship
to non-technical users. The extension replaces *ad-hoc CDP driving* with a
principled bridge: web sessions become first-class A2A agents.

## 1. Components (the three-part contract)

### 1.1 Background service worker (the only trusted part)

- Holds the local **Ed25519 keypair** (generated in-place; PKCS8 PEM per
  A2A_INTEROP §1). Private key material lives in extension storage with
  `unexportable` semantics where the platform allows (`DECIDE:` Chrome
  non-extractable CryptoKey vs. WebCrypto in worker storage — trade-off:
  portability vs. extract resistance). **Private keys never leave the device,
  never appear in content scripts, never go to any server.**
- Maintains a **persistent WebSocket or native-messaging link** to the local
  IronBeat/AngelAgent backend or the HyperNexus kernel bus (`ws://` loopback,
  authenticated by a per-install token written to disk by the local backend at
  pairing time — the pairing ritual is the modern replacement for "the port is
  open").
- Performs all **envelope signing and verification** (canonical string rules per
  A2A_INTEROP §2.1). Content scripts never see key material; they hand over
  plain message fields and receive plain message fields.
- Owns the **registry client**: resolves agent ids → transport routes via the
  discovery registry (A2A_INTEROP §1), maintaining a short-lived route cache.
- State beyond keys and routes: **none**. The worker is restartable at any
  moment; conversations live in the sites and the bus, not in the extension.

### 1.2 Thin per-site adapters (stateless, replaceable)

Each supported surface gets one adapter module that translates between the
site's DOM/web-chat shapes and plain message objects. An adapter MUST NOT sign,
encrypt, route, or persist anything.

```js
// Adapter contract (manifest-registered, capability-declared)
{
  id: "muse.ai",                      // surface id, also the adapter's allowlist entry
  match: (location) => boolean,       // is this page one of ours?
  readSession: () => Message[],       // scrape/normalize the visible transcript
  submitPrompt: (text) => Promise,    // type + send in the site's composer
  observe: (cb) => unsubscribe,       // MutationObserver-style stream of new turns
  injectReply: (text) => Promise,     // present an inbound A2A reply as a clean turn
}
```

- Adapters ship per-site and are **hot-replaceable** (a site redesign breaks one
  adapter, not the system). DOM selectors live only inside adapters.
- `DECIDE:` adapter distribution — bundled with the extension vs. fetched as
  signed "adapter packs" from the registry. v1 ships bundled only (no remote
  code; store-review safe).

### 1.3 The bus (already exists — HyperNexus / IronBeat)

- Cross-machine routing, registry lookup, hierarchical observation, group-chat
  fan-out, and audit all live on the bus. The extension is a **leaf**, never a
  router. Multiple machines' extensions all point at their local backends; the
  backends route across machines over the existing kernel bus / A2A links.

## 2. Transport hierarchy (primary vs fallback)

| Priority | Transport | When | Notes |
|---|---|---|---|
| 1 | **Native session APIs / MCP bridges** | Surface exposes an API or MCP endpoint (e.g. `realestatecrm-*` streamable-http MCP) | Exact payloads, no scraping; use always when available |
| 2 | **Harness-native bridges** | CLI/TUI/desktop harness (pi, claude, aider…) already integrated with the bus | Existing harness catalog entries |
| 3 | **DOM web-UI adapter (fallback)** | Closed, API-less web surfaces (muse.ai web chat, consumer chat UIs) | Fragile by nature; versioned adapters; honest degradation |

**Rule (fleet doctrine — "no silent fallbacks"):** every message records
`deliveredVia` (already in the envelope); when a surface downgrades from
transport 1→3, the coordinator channel gets a visible `transport-degraded`
notice. Silent scraping under a healthy-looking UI is forbidden.

## 3. Message flows

**Outbound (web surface → network):** adapter `observe` detects the user's turn
→ worker normalizes `{sender, to, channelId, ts, nonce, body}` → signs per
A2A_INTEROP §2 → sends over the local WS → bus routes to recipient (direct,
channel broadcast, or group chat) → `deliveredVia: ["extension:muse.ai"]`.

**Inbound (network → web surface):** bus delivers an envelope → worker verifies
signature against the registry public key (reject + audit on failure) →
resolves the target adapter by `channelId` → `injectReply` renders the turn in
the site → delivery receipt back to the bus.

**Group chats:** channels are bus constructs; each participant surface shows
its own view. `recipients[]` fan-out semantics stay exactly as A2A_INTEROP
defines — the extension adds no addressing of its own.

## 4. Security model

1. **Keys**: device-local, worker-held, never transmitted. Rotation = generate
   new keypair + registry update (registry record is per A2A_INTEROP §1).
2. **Pairing**: the local backend writes a one-time pairing token to disk;
   the extension exchanges it over loopback for a session token. No pairing
   over the network.
3. **Origin allowlist**: adapters only run on their exact declared origins;
   the worker refuses to sign adapter output that carries a foreign origin.
4. **Prompt-injection posture** (the hard problem — `DECIDE:` for v1.1): content
   scraped from web surfaces is **untrusted input**. Inbound text is rendered
   as data, never as instructions; system-prompt-shaped content in scraped
   bodies is marked, not executed. The registry records a per-surface trust
   level that the coordinator can require for sensitive channels.
5. **Scope lock**: session input/output only. The extension cannot and will not
   move credentials, trigger billing, send outside messages, or deploy.

## 5. Failure modes (all must be loud)

> **[Ruled Dec 15 (HYBRID) — supersedes the prior §7-class "do not implement" judgment.]** Hard failures (adapter root selectors absent) auto-mark `adapter-broken` in the registry + loud coordinator notice + worker stops signing/injecting for that surface. Soft failures (verify-after mismatch, timeouts) notice-only until a repeat threshold. Auto-clear on a successful re-probe. Operator can force either state anytime. Negative tests required: a falsely-marked adapter recovers; a broken one does not keep signing. Owner queue item 3. **[IMPLEMENTED Dec 19, 2026: connectors/extension/adapter-health.js (pure state machine) + worker sign/inject gates, coordinator notices, popup operator override + status, root-health reporters in all four adapters; pins tests/adapter-health.test.js H-1..H-7.]**

| Failure | Behavior |
|---|---|
| Bus unreachable | Queued locally (bounded, e.g. 50 msgs / 24h), UI shows "disconnected", nothing sent |
| Signature verify fails | Drop + audit record + coordinator notice; never deliver |
| Adapter broken (site redesign) | Surface marked `adapter-broken` in the registry; other surfaces unaffected **[Hybrid ruled Dec 15: hard = auto-mark + stop signing; soft = notice-only w/ threshold; auto-clear on re-probe; operator override]** |
| Transport downgrade (1→3) | `transport-degraded` notice on the coordinator channel |

## 6. Phased implementation

1. **v0.1 — one surface, loopback only:** worker + pairing + one DOM adapter
   (muse.ai), WS to local backend, direct messages only. Prove the signed
   round-trip replaces CDP for one workflow.
2. **v0.2 — channels + group chat + hierarchical observation** (coordinator
   view over child sessions).
3. **v0.3 — native-API transports** (surfaces with APIs skip the DOM), adapter
   packs decision re-evaluated.
4. **v1.0 — multi-machine** across the kernel bus, trust levels enforced,
   injection posture audited.

## 7. Open decisions (for the multi-model council)

- `DECIDE:` key extractability vs. portability (§1.1).
- `DECIDE:` adapter distribution model (§1.2) — bundled only for v0.1 regardless.
- `DECIDE:` prompt-injection trust levels (§4.4) before any surface with write
  access to shared memory joins.
- `DECIDE:` whether the coordinator channel itself can live on a web surface,
  or must stay on a local console (blast-radius question).

## 8. Adapter manifest (declarative half of the §1.2 contract)

The JS contract in §1.2 is the runtime; this manifest is what the registry
stores and the worker enforces (capability declarations are load-bearing:
the worker refuses to sign output from a capability the manifest lacks).

```yaml
# adapter manifest (example: muse.ai)
id: muse
matches: ["https://muse.ai/*"]
roles: [history-read, prompt-inject]      # what this surface may do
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
  strategy: focus-type-send          # trusted-IME-level input
  verify_after: "message appears in thread"   # failed verify = inject.failed,
                                              # never faked (loud failures §5)
```

## 9. Acceptance gates (mirror the interop proof's discipline)

1. **One real signed round-trip per adapter**: observation in, prompt out,
   verified end-to-end (surface → worker → bus → worker → surface).
2. **Negative tests on every adapter**: unsigned inbound is never injected;
   cross-tenant envelopes are `deny-because-scoped` (the GAP-1 closed model
   applies at the extension layer too); a seen nonce under a DIFFERENT
   payload (replay or tamper) is 409-class rejected, while an IDENTICAL
   re-delivery is idempotent by design: 200 + a minimal `duplicate: true` ack
   on the ORIGINAL envelope id - no second row, no re-bridge onto the bus.
   That is what makes retry-based transports (the bounded outbox, bus
   redelivery) safe without violating "one envelope, one delivery, ever"
   (2026-12-06: the old hard-409 on identical resubmission killed legitimate
   retries and was itself the live-demo blocker's "nonce missing or replayed"
   lead; the idempotency key is (sender, nonce, signature) and Ed25519 is
   deterministic, so an identical signature IS an identical envelope).
3. **DOM-fallback demotion test**: with the native API stubbed out, the
   adapter demotes to DOM transport and `deliveredVia[]` records it
   (transport hierarchy §2).
4. **Key-custody test**: no code path returns private-key bytes outside the
   worker's explicit, user-visible export flow.

## 10. Repo layout (planned) + cross-references

```
connectors/            (new top-level, this repo)
  extension/           manifest + service worker + popup
  adapters/            muse.js, chatgpt.js, grok.js, dot.js, duet.js, generic.js
  native-host/         WS/native-messaging bridge binary
```

- Wire format: `A2A_INTEROP.md` (normative; this spec never overrides it).
- Tenant-scoping model: `docs/TENANT-BOUNDARY-MATRIX.md` (GAP-1 closed —
  token↔tenant binding; the worker applies the same pin semantics).
- Evolution of this document: `UNIVERSAL_CONNECTOR_SPEC.md` (2026-12-03
  cross-lane consolidation source — see that file's header).

## 11. v0.1 live demo record (2026-12-03)

Ran the phase-1 proof ("the signed round-trip replaces CDP for one workflow")
in real browsers on the shared workstation against the deployed host (via a
loopback tunnel - the intended local-backend link):

| # | Gate | Result |
|---|---|---|
| 1 | Extension loads in real browsers (Edge 158 + Chrome) | ✅ via the modern path: `Extensions.loadUnpacked` CDP command (`--load-extension` is dead since Chromium 137; `--enable-unsafe-extension-debugging` enables the CDP domain) |
| 2 | Pairing flow live | ✅ operator code (10-min, one-time) → loopback claim → tenant-pinned token (`unitedbeats`); replay refused |
| 3 | **Leg 1 (surface → bus)** | ✅ turn dispatched through the real content-script path on muse.ai → worker signed → coordinator received a verifiable envelope (observed signatures `0XsyNP6L…`, `KJ9kdLj3…`) |
| 4 | **Leg 2 (bus → surface)** | ⏳ worker pulled + signature-verified the reply (loud paths proven: replay 409, composer-not-found, no-live-connector) but the final DOM write is blocked in the AUTOMATED browser: after repeated extension reloads, Chrome stops injecting content scripts until the user grants site access (a user-gesture action that automation cannot perform). In a normal user session this is the one-time "allow site access" click. |
| 5 | Key custody | ✅ non-extractable CryptoKey in IndexedDB survives worker suspension; no export path |
| 6 | Loud failures | ✅ every failure surfaced with machine-readable reasons (the notices ARE the evidence) |

**Live-demo findings fixed in v0.42.1** (all were green in tests, red in the
browser): `chrome.storage` JSON-kills CryptoKeys (→ IndexedDB keystore);
`Buffer` is Node-only in the shared core (→ universal base64 + a
Buffer-shadowing regression guard); MV3 workers suspend (`setInterval` dies →
`chrome.alarms`); tab selection must ping for a live content script and hop
past composer-less muse pages.

**New DECIDE for the council:** content-script site access requires a user
gesture on modern Chromium (unpacked/CDP-loaded extensions inject nothing
until granted). Options: (a) document the one-click pairing ritual to
include "allow site access", (b) native-messaging host as the guaranteed
transport for headless setups, (c) `chrome.userScripts` API variant.

## 12. Council critique response (2026-12-03, muse leg — accepted)

The multi-model critique attacked the v1 spec; its core findings are ACCEPTED
and binding for v0.2+ implementations. The full text lives in the muse
coordination thread (8f3e8782); this section is the normative digest.

### 12.1 Key custody — the claim was wrong; the property is honest now

`extractable: false` stops EXPORT of key bytes via the WebCrypto API. It does
**not** stop USE: anything controlling the live browser profile (DevTools,
OS-session malware, a malicious extension with the right surface) wields a
signing ORACLE — it cannot steal the key, it can have anything signed.

> **Corrected property:** keys are *non-exportable via API; signing requires
> the live profile*. That is an **authentication factor, not a vault.**

Consequences (all binding): the real controls are admission (Gate 1),
authorization independent of signature (Gate 2 — the confused-deputy lesson),
revocation with short discovery TTLs, and a **signing policy inside the
worker** (implemented v0.42.3): envelope-kind allowlist, per-peer rate limit,
user-inspectable log of every signature produced, and **wake-race fail-closed**
(MV3 workers suspend; key rehydration is on the signing hot path — a rehydrate
failure refuses to sign, never falls back to an unsigned send).

### 12.2 DOM tier demoted: observation + drafts only

DOM content is **data, never instructions**. The three provenance problems:
the page can lie about what an agent said (DOM text is not an utterance —
scraping + signing launders data into instructions); the page can read and
spoof injected traffic (in-page confirmations are fakeable); and adapter drift
is a SAFETY failure (a drifted selector can post coordinator traffic into a
public session).

> **Policy:** web surfaces via DOM are observation + draft submission with
> per-send confirmation rendered in **extension chrome** (popup/side panel —
> browser UI the page cannot fake). Autonomous coordinator traffic requires
> the native-session-API or MCP tier, where the channel authenticates the
> peer. `deliveredVia` is promoted from metadata to POLICY INPUT: flow rules
> must be able to refuse DOM-tier content for gated topics and approvals.

### 12.3 Missed failure modes (all v0.2 requirements)

1. **Session-identity binding** — verify a stable session id from the native
   surface before injecting; fail closed on mismatch (skew delivers session
   A's message into session B).
2. **Cross-transport replay** — the same envelope via API and DOM fallback
   must dedupe on envelope id at the receiver (fallback becomes a
   duplicate-execution machine otherwise) — worker seen-set covers the
   single-transport case; receiver-side id dedupe is required.
   *Implemented server-side 2026-12-06:* identical resubmissions converge on
   the ORIGINAL message id via the (sender, nonce, signature) idempotency key
   (200 + `duplicate: true`, nothing stored, no re-bridge); receivers still
   dedupe on id for the DOM-fallback path as this item requires.
3. **Pairing-code phishing** — a relayed code binds the extension to an
   attacker registry; pairing needs **mutual fingerprint confirmation**, not
   just code entry.
4. **Extension supply chain** — one compromised update converts every install
   into a signing oracle; the registry tracks extension version and refuses
   known-bad builds.
5. **Multi-account collision** — two accounts on one site across profiles;
   the adapter must record which account it is bound to and fail closed on
   change. **IMPLEMENTED v0.43.1**: the claim binds `accountKey` (or the
   registry pins it on first use); the account rides INSIDE the signed body so
   it cannot be forged without voiding the signature; the worker refuses to
   sign and the registry refuses (403) when the account differs from the
   binding — including envelopes that carry no account at all (unprovable =
   not the bound account).
6. **Least privilege + clocks** — host permissions per-adapter (never
   `<all_urls>`; an adapter that can read a page can read everything on it);
   envelope expiry must tolerate declared clock skew — assume shared surfaces
   lie and race (the fleet has already eaten one shared-state contention
   incident). **IMPLEMENTED v0.43.1**: every adapter declares its host scope
   in `adapters/registry.json`, enforced bidirectionally against the manifest
   by test (registry ⊆ manifest, no scheme-wide wildcards, no undeclared
   manifest hosts). Clock skew shipped in v0.43.0 (`ANGELAGENT_TS_SKEW_MS`).

### 12.4 Runtime foundation ruling (ITEM 2) — hermes via hyperharness, 3 conditions

Accepted: hermes as a **persona/runtime layer** — the choice is not
hermes-vs-SDK but *where the semantics live*.

1. **Adapter, not fork.** A fork is a merge treadmill (every upstream security
   fix becomes ours). hyperharness is a pinned, versioned adapter — hermes
   stays replaceable.
2. **All AngelAgent semantics stay in the locked base** (identity, tenancy,
   flow rules, approvals, custody live in the Go kernel + tenant API); the
   runtime is a stateless executor holding no credentials of its own. A vendor
   SDK as foundation inverts that: its session/persona model becomes ours, its
   telemetry a cross-tenant leak channel. SDKs are fine as **per-tenant
   options behind the same contract** (same ruling pattern as per-tenant model
   keys).
3. **The white-label test decides ties**: any runtime whose branding, UI
   opinions, or phone-home can surface inside a tenant's branded app is
   disqualified as the default.

**Proof condition:** a contract with one implementation is fiction — before
"runtime layer" is done, a SECOND minimal runtime must pass the same
conformance suite through hyperharness. That is what makes hermes a choice
instead of a dependency.

### 12.5 Honesty correction on record (muse's re-check)

The v0.39.2 QA claims were overstated where cited as "muse-verified":
empty states (11/11) and the footer fix verified FULLY; the banner claim was
PARTIAL (the gated banner exists at load, but chat-send / Add task / Register
device still failed silently per-action). Fixed v0.42.3 with global
`error`/`unhandledrejection` hooks + per-action feedback — the policy is now
*nothing fails silently, by construction*. Ship-gates are lane-reported, not
muse-verified — cited as such from now on.
