# A2A Interop Spec — Cross-Implementation Wire Format (v1)

> Purpose: unblock the format-level gap the HyperNexus kernel side flagged —
> *"the box bus predates IronBeat's envelope format, so cross-implementation
> exchange has to be proven with an actual signed message between the two."*
> This doc is the machine-facing contract any implementation (HyperNexus Go
> kernel, other machines, other harnesses) must satisfy to exchange messages
> with AngelAgent. It is derived from the authoritative implementation,
> `backend/src/messaging.js` (v0.10.0+), and the convergence position accepted
> 2026-11-30 (docs/MESSAGING.md is the shared-spec baseline).
>
> Scope per the governing authorization: session input/output only — no
> credential moves, no billing, no outside sends, no deploys.

## 1. Identity

- Algorithm: **Ed25519** (pure, no pre-hash).
- Public key encoding: **SPKI PEM** (`-----BEGIN PUBLIC KEY-----`), stored in
  the registry. Private key: **PKCS8 PEM**, never leaves the agent, never
  transmitted, never stored server-side.
- Agent id: `^[a-z0-9][a-z0-9-_.]{1,80}$` (case-insensitive).
- Registry record: `{id, platform, machine, role, capabilities[], coordinatorId,
  publicKeyPem, transportId, registeredAt, lastSeen}`. `transportId` is the
  agent's id on its home transport (e.g. kernel bus id) — a bridge key, not
  identity.

## 2. Envelope (the signed unit)

```
canonical = sender | to | channelId | ts | nonce | body     (see §2.1)
signature = Ed25519_sign(privateKey, UTF8(canonical))       → base64
message   = { id, sender, to, channelId, ts, nonce, body, signature,
              recipients[], deliveredVia[], at }
```

### 2.1 Canonical string rules (exact)

- Join the six fields with ASCII `|`: `sender|to|channelId|ts|nonce|body`.
- `sender`: registered agent id string, verbatim.
- `to`: recipient agent id for direct messages, **empty string** when the
  message is a channel send.
- `channelId`: channel id for channel sends, **empty string** for direct.
  (`send()` enforces exactly one of `to` / `channelId` non-empty.)
- `ts`: **number** (Unix milliseconds), rendered in decimal. The number is
  part of the signed bytes — serializers must not alter it.
- `nonce`: opaque non-empty string, unique per (sender) forever (see §4).
- `body`: the message body, verbatim UTF-8. Any content type must travel as a
  string (JSON-stringify structured payloads before signing).
- Sign over the UTF-8 bytes of the joined string, **no hashing step** (Ed25519
  hashes internally). Do not canonicalize JSON, trim, or normalize line
  endings — the exact byte sequence is what verifies.

### 2.2 Validation on receipt (order and errors)

| # | Check | Failure |
|---|---|---|
| 1 | `sender` is registered | 403 |
| 2 | `body` non-empty string | 400 |
| 3 | exactly one of `to` / `channelId` | 400 |
| 4 | `to` registered / `channelId` exists | 404 |
| 5 | channel send: `sender` is a channel member | 403 |
| 6 | `ts` within **±5 minutes** of receiver clock | 400 |
| 7 | `nonce` present and not seen from this sender | 409 (replay) |
| 8 | `signature` verifies against `sender`'s registered public key | 403 (forge) |
| 9 | same-tenant routing (direct recipient or channel) | 403 (`cross-tenant send denied`) |
| 10 | flow-rule policy: channel topic is channel-safe (`tenant-visible` / `owner-visible`) | 403 (`flow-rule violation: topic "X" is <visibility>…`) — audited as `message.rejected` |

Checks 1–8 are transport trust; 9–10 are **policy gates** (Gate 2/3,
implemented 2026-12-01) and are evaluated *before* any persistence — a
violation is a visible rejection with a machine-readable reason and an audit
entry, never a silent drop or a silent route.

Only after all eight pass is the nonce recorded and the message persisted.
A replayed or tampered envelope must be rejected *before* any side effect.

### 2.3 Persistence record

`id` (UUID, assigned by the receiving store — not signed, not trusted from the
wire), the six signed fields, `signature`, `recipients` (channel members minus
sender, or `[to]`), `deliveredVia[]` (ordered transport hops, e.g.
`["angelagent-local"]` or `["angelagent-local","hypernexus-bus"]`), `at`
(receipt timestamp). The signed envelope is authoritative; any bridged copy is
a notification.

## 3. Observation rules (read-only, never authority)

`canObserve(agent, channel)` is true iff one of:

1. `agent` is a channel member, or
2. `agent.role === "coordinator"` and the channel is `coordinator-main`, or
3. `agent` is an **ancestor coordinator** of some channel member — computed by
   walking `coordinatorId` chains (cycle-safe, depth-capped).

Everything else is 403. Direct messages are observable only by sender and
recipient. **Observation is read-only**: it never confers send rights — every
send still requires the sender's own signature (a coordinator cannot forge a
descendant's message). This is Gate 4: the coordinator is a non-principal.

## 4. Nonce policy

Per-sender seen-set maintained by the receiving store
(`seenNonce(sender, nonce)` / `recordNonce(sender, nonce)`), permanent for the
record's lifetime. Implementations may prune with a floor of the timestamp
window (±5 min) at minimum; pruning shorter than that reopens replay.

## 5. Interop proof requirements (the acceptance gates)

The convergence position requires **one actual signed message exchanged
between the AngelAgent implementation and the HyperNexus kernel bus** before
any interop claim, plus the four gates below — each with negative tests on
*both* implementations. **AngelAgent-side status (2026-12-01, after the
three-model consensus): mechanisms for Gates 1–3 are implemented and
negative-tested** (`backend/test/kernel.test.js`, "messaging gates" test);
the Gate 2 cross-implementation proof is DONE (tests/gate2-cross-impl.test.js
G2-A..G2-C, 2026-12-19). The A2A bridge is OPEN TO NAMED TENANTS (owner
item 6, RULED Dec 15): ANGELAGENT_A2A_TENANTS is a comma-separated allowlist
(United Beats first - production should set ANGELAGENT_A2A_TENANTS=unitedbeats).
Unset keeps the prior any-transportId behavior for interop proofs.

- **Gate 1 — Registry admission.** Currently open (any id + keypair may
  register). The policy (who may register; who may claim `role: "coordinator"`
  or join `coordinator-main`) must be specified explicitly and enforced. The
  403 forge rejection is transport-level only and answers neither question.
  Negative test: an unqualified registrant and an unauthorized
  coordinator-claim are both rejected.
- **Gate 2 — Hierarchical observation is a cross-tenant read path.** It ships
  only with tenant-scoped authorization proof. Negative tests: a coordinator
  from tenant A cannot observe tenant B channels; a non-ancestor observer gets
  403 (this one exists in the AngelAgent suite). Required while the v0.9.0
  tenant-isolation flaws stand.
- **Gate 3 — Flow rules apply to messaging.** Per-topic information-flow rules
  (Robert-confirmed 2026-11-24) must be enforced on sends and rejections are
  **visible** (explicit error + audit entry), never silently routed. Negative
  test: a send that would violate a flow rule is rejected with a visible
  reason.
- **Gate 4 — Coordinator is a non-principal.** Observation never becomes
  authorization (§3). Negative test: a coordinator cannot send as, or approve
  for, a descendant.

## 6. Reference vectors

- Implementation: `backend/src/messaging.js` (canonical string, signing,
  validation, observation).
- AngelAgent tests: `backend/test/kernel.test.js` — "secure messaging: signed
  direct + group, replay/tamper rejected, hierarchy observation" (covers §2.2
  checks 7–8 and §3 rules 1/3; Gate negative tests above are additive).
- Bridged transport example: `server.js` `hypernexus-bus` bridge (envelope
  text over `POST {kernel}/api/sessions/bus/send`; unsigned bus traffic is an
  unauthenticated hint).

---

## 7. Interop proof results (2026-12-02) — CLEAN

Run `node deploy/interop-proof.mjs` on the host (both surfaces tried: the
session bus of newer kernels and the a2a-broker history of the deployed
v1.0.13 build). **10/10 gates passed** against the real HyperNexus kernel:

| Gate | Result |
|---|---|
| #1 AngelAgent → kernel: signed envelope bridged to the real kernel bus | PASS |
| #1 kernel-side signature verification (registered public key) | PASS |
| #1 byte-exact body across the wire | PASS |
| #2 kernel → AngelAgent: signed envelope posted on the bus | PASS |
| #2 accepted by AngelAgent after full §2.2 verification | PASS |
| #3 confused deputy (raw foreign bus id) → `deny-because-scoped: transport "X" is not scoped to caller "Y"` | PASS |
| #3 unsigned bus traffic dropped as hint (400) | PASS |
| #3 replayed envelope rejected (409) | PASS |

Findings closed during the run: (a) the bridge previously marked bus delivery
on a 404 (now requires `r.ok`); (b) kernel builds differ in bus surface, so
bridge + pull are dual-surface; (c) string payloads must travel verbatim so
junk reports `hint dropped`, not a sender error. Per the consensus ship-gate
the result is CLEAN → the next target is the tenant-zero production proof.
