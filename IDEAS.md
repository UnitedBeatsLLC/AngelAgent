# AngelAgent — Ideas (aggressive, unconstrained)

> Creative divergence space: pivots, refactors, re-architectures, language ports,
> feature expansions. Nothing here is committed work — it's the "go nuts" list.
> Pragmatic near-term items belong in `TODO.md` instead.

## Language / architecture ports

1. **Rust core (`angelagentd`)**: port the hot path — tool gateway, approval
   engine, envelope verification, guest-agent relay — to a single static Rust
   binary (the Muse reference runs one Rust harness for a reason: eager
   compaction + privsep + one binary to supervise). Keep the Node API as a thin
   BFF during migration. Target: <50 MB RSS, sub-ms tool classification.
2. **Go kernel merge**: since the TormentNexus kernel is already Go and on-box,
   absorb tenant API routes into it as a plugin tier — one process, one config,
   one auth domain. Counter-argument to beat: blast radius of kernel upgrades.
3. **WASM sandbox tier**: for cheap untrusted code (flow-rule expressions,
   manifest validators, user-authored hooks), run Wasmtime/WASM-Edge guests
   *inside* the VM — two isolation layers, microsecond startup, no disk.
4. **eBPF egress floor (Windows: WFP callout driver or WinDivert)**: the
   Sentinel-style MITM proxy with a kernel-enforced per-host allowlist, so the
   proxy policy can't be bypassed by the guest (fake-IP DNS + HITL for tainted
   egress, straight from the Muse writeup).

## Product pivots / expansions

1. **"AngelAgent Spaces" as the app platform**: promote the CSP-sandboxed mini
   web apps into first-class products — per-tenant app store, versioned
   publishes, custom domains, and agent-generated apps (ask the agent for a
   tool → it publishes a Space). Ship the SDK and let tenants build.
2. **Agent-native CRM (aicrm full build)**: the owner-console surface is a
   wedge — go all-in: pipelines, quoting, comms drafting, all through the
   approval-gated tool loop. This is the vertical that pays for the platform.
3. **Council as a product**: multi-model council with weightings, per-task model
   routing, cost/quality dashboards, and "model X disagreed because..." diff
   views. Sell the harness, not the models.
4. **Phone-first frontline mode**: voice-in/voice-out + push approvals + camera
   as an agent tool (field service, inspections). The PWA is 80% there.
5. **Marketplace of manifests**: versioned, signed skills/tools manifests per
   industry (construction, legal, clinics) with one-click tenant provisioning
   from a UnitedCore hierarchy template.
6. **Surrogate-credential vault ("authd 2.0")**: issue single-use scoped
    credentials (including virtual cards) per tool call; the model literally
    cannot leak a secret that never existed outside the call. Stripe Issuing /
    cloud IAM assume-role behind the same interface.

## Infrastructure / ops

1. **Per-VM Postgres everywhere**: finish the pg-rootfs work and make L2 memory
    physically per-tenant inside their VM — "your data lives in your machine" is
    a sales pitch no SaaS competitor can match. Add logical replication for
    owner aggregates only.
2. **Snapshot-based deploys**: ship new platform versions as LUKS2 volume
    grafts (identityless pre-boot pool, replace-don't-reboot). Zero-downtime
    tenant upgrades with instant rollback to the previous volume.
3. **Leased browser VM**: a headless Chrome VM per agent task driven by
    accessibility-tree (not pixels) for web tooling; leases expire, state
    snapshots reusable for logged-in sessions (with tenant vault consent).
4. **Fleet supervisor**: one control plane over many host machines (the WSL
    supervisor generalizes): scheduling VMs across hosts by RAM/KVM capacity,
    live migration of paused VMs via snapshot transfer.
5. **Self-host appliance**: a single signed installer (Windows service +
    systemd units + tray) that stands up the whole stack in one click — the
    "on-prem muse" for regulated industries.

## Wild cards

1. **Agent-to-agent economy**: agents post escrowed tasks to the signed
    messaging bus; other tenants' agents bid. Micropayments settle through the
    same approval-gated purchase tools.
2. **Compile prompts to bytecode**: prompt-stack layers get an optimizer that
    compiles the workspace config into a compact KV cache preamble — cheaper
    and faster turns with the same editable source files.
3. **Formal flow-rule proofs**: encode information-flow rules as taint labels
    and *prove* non-interference per tenant with a lightweight model checker —
    "mathematically cannot leak" is the ultimate privacy pitch.

## 2026-12-06 — post-audit / rehearsal additions (grounded in what the E2E audit + tenant-zero rehearsal actually taught)

1. **Unified tenant registry with first-class `teardown()`.** Today tenant ids live in five stores (tenant-agents, billing, sessions, memory, notification/connected-accounts) with uncoordinated delete paths — the rehearsal's R-3 gap. One registry module, one delete, a "what remains" report per teardown. Kills the silent-half-delete class outright.
2. **Readiness-check-as-product.** The audit's 18-endpoint authenticated matrix + failure-injection suite generalized into a per-customer go-live gate: before a tenant takes real traffic, the system runs the same matrix against THEIR tenant and produces the PASS/WARN/FAIL matrix as a signed artifact. Turns QA methodology into a trust/compliance deliverable ("your workspace passed 17/17 with the gate closed").
3. **Self-hosted escape hatch (export/import fidelity).** The export already round-trips flow rules (proven in rehearsal leg 3, 13.4KB bundle). Push further: a full-tenant import into a fresh self-hosted AngelAgent instance — "your data is yours" as the enterprise closer that defeats lock-out objections.
4. **Universal panel-health chips.** v0.43.3 made 6 status nodes fail honest; generalize it: every data panel carries a live/stale/gated chip, and connected integrations emit a visible disconnect notice (R-2's silent-disconnect fix). The operator should never have to click to discover a panel is lying.
5. **Sealed key-envelope UX (R-4).** The provision flow returns keys once with nowhere friendly to put them. A one-time sealed-envelope UI — copy / download / print-as-paper-backup, with the print sheet doubling as the owner's offline recovery ritual. Designed for non-technical owners, not engineers.
6. **Probe-as-agent-fixture.** The CDP harness (focus-emulation, failure injection, audit sweeper) packaged as an agent-runnable regression fixture the nightly soak can invoke — product UI regressions join API regressions in the daily ledger.
7. **Voice/telephony surface.** The connector's "surface" abstraction (a browser extension translating DOM surfaces to signed envelopes) is deliberately surface-agnostic — the biggest untapped surface is the phone. A Twilio/SignalWire adapter turns "agents that remember" into "the receptionist who remembers every call" for the SMB demo segment. Blast radius: one more adapter over the same signed-envelope core; the idempotent-delivery fix (v0.43.18) is exactly what telephony retries need.
8. **Agent reputation ledger.** Cross-tenant, ANONYMIZED tool-reliability stats (failure rates, recovery times, approval-latency distributions) — a shared ops signal that makes every tenant's agents more reliable without ever sharing a tenant's data. Doubles as the honesty layer behind any marketing reliability claim.
9. **On-prem appliance mode.** The microVM stack packaged as a self-hosted box ("plug in, name your business, your agents run in your closet") for law firms/clinics who cannot send data to a cloud. The per-VM isolation design was BUILT for this placement — mostly packaging + the export/import escape hatch (idea 3) as the migration path in and out.
