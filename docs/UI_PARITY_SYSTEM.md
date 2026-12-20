# UI Parity System — parity by default, superiority behind a switch

> **REVERSED — Robert's ruling, Dec 18, 2026.** The hide-behind-a-switch
> rule in this document is RETIRED, fleet-wide. AngelAgent (and every
> other project) now ALWAYS shows all functionality and features;
> nothing is gated, tucked, or hidden behind a mode switch, tier, or
> toggle. Parity-by-default survives ONLY as a design discipline (match
> the reference products' layout and function); it no longer governs
> VISIBILITY. The mode flag (uiMode parity/enhanced), the ui_mode.js
> resolver, the CSS gate, and the Admin interface-mode controls were
> removed from the live frontend in the Dec 18 2026 UX pass (SW v17).
> Everything below this banner is the historical record of the retired
> system — retained for context, NOT in force.

> **Directive (Robert, 2026-12-08):** every customer-facing surface — web
> interface, web client, mobile app (PWA or store-wrapper), and every branded
> page a whitelabel tenant ships — must be **visually identical in layout and
> function to comparable competing products** by default. All progress beyond
> parity — everything improved beyond the competition or unique to us — is
> **kept, developed continuously, and hidden behind a switch**. Flipping the
> switch reveals the superior experience. The parity/enhanced split is also an
> evolution engine: implementing the same elements multiple ways teaches us
> which layouts are actually most efficient, intuitive, and effective.

## 1. Why this is the right product posture

1. **Parity is the proof.** A prospect comparing AngelAgent to muse.ai (or any
   reference product) must see the same element in the same place doing the
   same thing. "We can do everything they do" should be legible in ten seconds
   of side-by-side looking, not a feature list.
2. **Superiority is the close.** One switch flips the product from "identical"
   to "and much better": our unique capabilities (key custody, council,
   cross-agent memory, flow rules) appear without ever having been removed.
3. **Parity constrains the layout, so invention happens twice.** Every element
   exists in at least two arrangements (reference-matching and ours). Shipping
   both forces the comparison that produces genuinely better layouts instead of
   merely different ones.
4. **Whitelabel safety.** A tenant's branded pages inherit the parity layer, so
   a white-labeled deployment can never accidentally expose half-built
   superiority UX to that tenant's customers.

## 2. The mode flag

One mode drives every surface:

| Mode | Meaning | Default |
|---|---|---|
| `parity` | Reference-matching layout and function; enhanced-only elements hidden | **yes** |
| `enhanced` | Everything: parity base + all beyond-parity features visible | opt-in |

Terminology note (master directive 2026-12-09): the directive calls these the
**standard** and **advanced** views. `parity`/`enhanced` are the pinned code
vocabulary (URL param, storage key, tests); standard == parity and
advanced == enhanced everywhere. No rename — one vocabulary in code, both
names understood in docs.

Resolution order (highest wins), implemented in `frontend/ui_mode.js`:

1. URL: `?ui=parity` / `?ui=enhanced` (shareable demo links, QA sweeps)
2. `localStorage["angelagent-ui-mode"]` (per-browser choice, set by the toggle)
3. Tenant whitelabel config: `ui.mode` (a tenant can ship parity-only branded
   apps — the safe default for white-label)
4. **`parity`** — the hard default

The resolved mode is published as `data-ui-mode` on `<html>`, so CSS gates
without JavaScript: `.enhanced-only { display: none }` under
`[data-ui-mode="parity"]`. Elements opt out of parity simply by carrying
`class="enhanced-only"` or `data-ui="enhanced"`.

**Switch surfaces** (all three write the same store key):
- the `ui=` URL parameter (demos, screenshots, audits),
- the Settings → Interface row in the dashboard (visible toggle, titled),
- the tenant admin's `ui.mode` setting (whitelabel governance).

## 3. Competitor element inventory — the working method

For every element of every competing product, we record **five fields**, then
our equivalence. This is the contract the parity layer is checked against:

| Field | Question it answers |
|---|---|
| **Meaning** | What concept does the element carry (a "session", an "approval card", a "task")? |
| **Purpose** | Why does the user reach for it? What job does it do? |
| **Appearance** | Placement, shape, density, affordances — what makes it recognizable? |
| **Description** | The literal label/tooltip/empty-state copy it shows. |
| **Function** | What happens on interaction; what states it can be in. |

### 3.1 Seed matrix — muse.ai reference surface

Sources: `docs/SPEC.md` (reference architecture), `docs/MUSE_INTERNALS.md`
(behavioral contract), `docs/REFERENCE-REALITY-MATRIX.md` (our honest state),
`tools/qa-audit/` (live sweeps). Status vocabulary: `PARITY` (matches),
`BEHIND` (exists but not yet matching), `ENHANCED` (beyond parity — hidden by
default, listed in §4).

| # | Element | Meaning / Purpose | Appearance | Function | AngelAgent equivalent | Status |
|---|---|---|---|---|---|---|
| 1 | Chat thread + composer | The conversation; the core loop | Message cards: avatar, name/time, content card, quiet actions; composer pinned bottom | Send, stream, edit/retry turns | `frontend/app.js` muse-style message cards (v0.4x) | PARITY |
| 2 | Sessions list | Switchable conversation contexts | Left pane, one row per session, title + age | Create, select, rename, archive | `#sessionsPane` | PARITY |
| 3 | Side chats | Parallel threads with other agents/people | Secondary tab/pane beside main chat | Independent transcripts | Side-chat surfaces | BEHIND (per QA-AUDIT docs) |
| 4 | Task board | Long-running agent work, observable | Card or row list: title, status, progress | Create goal, watch, pause, resume | Automate → tasks/objectives | PARITY |
| 5 | Approval cards | Human gate on sensitive actions | Prominent card: action, target, risk, approve/deny | Approve/deny → agent resumes | Approval resume (live-proven) | PARITY |
| 6 | Scheduled check-ins | Recurring agent heartbeat | Schedule rows + next-run time | CRUD schedules, Web Push | Heartbeat scheduler | PARITY |
| 7 | VM / sandbox view | Watch the agent's machine | Terminal/snapshot panel | Exec, snapshot, rollback, pause | SandboxManager + VM surfaces | PARITY (dev driver) / ENHANCED (microVM) |
| 8 | Memory store | Agent's accumulated knowledge | Fact list with search | Search, pin, edit, forget | Memory & Agents → L2 facts | ENHANCED (hybrid search) |
| 9 | Brand/tenant admin | Whitelabel configuration | Settings forms: name, logo, colors, domain | CRUD tenant identity | Admin → whitelabel identity | PARITY |
| 10 | Auth & account | Sign-in, device identity | Standard auth chrome | Sign in, token custody | Gateway token + Ed25519 device identity | ENHANCED (key custody vault) |

| 11 | Composer tool controls | Gate tool-calling + delegation on the draft | Quiet checkbox + button beside the composer | Toggle tool mode; spawn a subagent on the draft text | `composer` `toolMode` + `subagentBtn` | PARITY |
| 12 | Memory search | Query the agent's accumulated knowledge | Search form above the fact list | Query + ranked results | `memSearchForm` (`memQuery`) | ENHANCED (hybrid vector+keyword behind the parity search box — §4) |
| 13 | Agent registry & channels & secure messaging | Connect other agents; message them by channel | Three small forms in Memory & Agents | Register agent, open channel, send message | `agentForm` / `chanForm` / `msgForm` | ENHANCED (cross-agent bus surface — `data-ui="enhanced"` landed 2026-12-09; debt from the surface's original landing is paid, pinned by tests/parity-tags.test.js) |
| 14 | Objectives (recurring goals) | Standing goals that run on a schedule with a prompt | Separate form + list from one-shot tasks | Create, reschedule, inspect | `objectiveForm` (`objTitle/objPrompt/objEvery`) | PARITY (task-board family) |
| 15 | Spaces (published pages) | Publish named HTML artifacts | Name + HTML textarea + published list | Create / publish | `spaceForm` (`spaceName/spaceHtml`) | BEHIND (parity mapping unresolved — nearest reference is published artifacts; honest row, not gated) |
| 16 | Connectors admin | Wire external services into the tenant | Name + kind select form | Create connector | `connForm` (`connName/connKind`) | PARITY (connected-apps family) |
| 17 | Tenant provisioning (owner) | Create new tenant workspaces | Small form: id, brand, color, provider | Provision tenant | `tenantForm` | PARITY (admin workspace creation) |
| 18 | Workspace config editor | Raw tenant config editing (power tool) | Textarea editor + save | Edit / validate / save config | `wsEditor` | PARITY (advanced-settings family — denser than reference) |
| 19 | Onboarding / signup | Create the first workspace + owner | Multi-field form (business, slug, owner, email, admission, size) | Validation-gated submit (v-flag slug fix, v0.44.6) | `signupForm` | PARITY (row 10 family, extended) |
| 20 | Owner aggregates & audit log | Read-only transparency over usage and actions | Count summary + action log lists | View only (no chat content) | `#aggregates` + audit panel | PARITY (admin dashboard family) |

Rows 11-20 were added 2026-12-09 from the QA form-probe inventory
(`tools/qa-audit/out/form-probe-*/report.json` — 38 labeled controls across
the five views), which is the §6 completeness rule doing its job: elements
the sweeps exercised had to become honest rows.

New rows land whenever a competitor element is observed (QA sweeps, Muse
chat audits, side-by-side reviews). The matrix is the checklist for every UI
change: **an element that is not in the matrix does not ship in parity mode.**

## 4. Hidden-superiority registry — what the switch reveals

Everything here is built, tested, and deliberately invisible in parity mode.
Each row: the capability, why it beats the reference, and its flag.

| Capability | Why it is beyond parity | Gate |
|---|---|---|
| Agent-key custody vault (browser-held Ed25519 keys) | The key never touches the server — the reference has no equivalent | `data-ui="enhanced"` |
| Multi-model council (ask several models, reconcile) | No reference product offers a council surface | `data-ui="enhanced"` |
| Cross-agent session bus / multi-harness coordination | Coordination beyond single-agent chat | `data-ui="enhanced"` (when it gains a surface) |
| Topic-level information-flow rules (visible, agreed) | Privacy model the reference cannot express | **NO GATE — visibility contract** (see below) |
| Hybrid vector+keyword memory with model-tag discipline | Better recall than the reference's store | **NO UI GATE** — implementation superiority behind the parity Memory element (matrix #8) |
| MicroVM path (Cloud Hypervisor) | Real isolation, not container cosplay | **NO UI GATE** — the sandbox panel is a parity element (matrix #7); the driver superiority surfaces as the `sandboxCaps` capability text |
| Tenant-scoped observation log (Fix 3 capture) | A readable, retention-capped record of every verified `surface.observation` envelope the messaging layer accepted — the reference has no equivalent surface | `data-ui="enhanced"` |

**Corrected 2026-12-08 (v0.44.1) after review against PLAN.md P4.** The first
draft of this table gated all five rows. Three of those gates were wrong:

- **Flow rules must stay visible in every mode.** PLAN.md P4 (Robert-confirmed,
  2026-11-24) requires the Muse–Muse connector to show "visible, agreed
  information-flow rules by topic … displayed in-app, and a topic's rule
  changes only after the change is shown to the employee." That is a privacy
  *contract*: hiding the rules behind the enhanced switch would violate the
  model it exists to enforce. Governance-mandated visibility beats parity
  posture.
- **Superior implementation behind a parity element is not a surface.** Hybrid
  search and the microVM driver make parity elements *better*; the elements
  themselves (matrix #7, #8) are reference-matching and stay visible. Gating
  them would remove reference-equivalent UI from parity mode — the exact
  regression the parity rule forbids.

**Rule:** a new beyond-parity feature ships WITH its `data-ui="enhanced"` tag
and a registry row in the same commit. Untagged means parity-visible. Two
exemption classes (each needs a row citing its reason): (1) superior
implementations *behind* parity elements, (2) surfaces whose visibility is a
governance contract. Only genuinely new *surfaces* get the gate.

## 5. The evolution engine — variants and layout ordering

Parity vs enhanced is not only a reveal switch; it is a controlled experiment
system:

1. **Dual implementation.** When we implement a reference element, we keep the
   parity arrangement AND our own arrangement (e.g. sessions list as reference
   rows vs our value-ordered pane). Both are one flag apart.
2. **Variants behind the same gate.** Experimental arrangements get
   `data-ui-variant="name"` and can be swapped via `?variant=`; the parity
   arrangement stays the default. Multiple approaches to the same element can
   be shipped side by side and compared on real tasks.
3. **Ordering principle.** Layout ranks by usage frequency and value:
   core loop first (Console), then scheduled/infrastructure work (Automate),
   then shared state (Memory & Agents), then low-frequency owner tooling
   (Admin) — already the deployed order (2026-11-30 consolidation). Variants
   must declare their ordering hypothesis in one line in the registry so the
   comparison measures something.
4. **Graduation.** When a variant beats the parity arrangement on real usage,
   it becomes the new default arrangement for enhanced mode, and parity mode
   keeps matching the reference. Nothing is lost; the switch keeps both.

## 6. Surface coverage checklist

- [x] **Web client** (`frontend/`): `ui_mode.js` flag mechanism + CSS gate +
      Settings toggle + URL override.
- [x] **PWA / mobile parity budget** (2026-12-09, verified by
      `tests/pwa-parity.test.js`):
      1. **Touch targets**: 44px-class floor (`2.75rem`) on interactive
         controls under `@media (pointer: coarse)`; desktop density untouched.
      2. **Chrome color discipline**: `theme-color` meta == manifest
         `theme_color` == the app's real first paint (`styles.css --bg`,
         `#ffffff`). This caught live drift: the meta still said the retired
         dark design (`#0b0d10`) and the manifest said brand purple — mobile
         browser chrome painted dark against a white app. The test pins all
         three together so they cannot drift apart silently again.
      3. **Install moment** (PLAN.md P5 — "the install is an in-person
         delivery moment"): `manifest.webmanifest` carries name, short_name,
         start_url, standalone display, description, and a maskable icon —
         enough for the install prompt.
      Named gaps CLOSED (2026-12-09): the PNG icon set (192/512/maskable —
      generated from favicon.svg by `tools/gen-icons.mjs`, dimensions pinned
      via IHDR in tests) and the tenant-generated manifest (`GET
      /manifest.webmanifest` stamps brand per request: Host -> tenant.domain
      pre-auth, `?tenant=` explicit, generic fallback). Remaining brand gap:
      icons are platform-mark, not tenant-tinted (a per-tenant icon generator
      is the natural follow-up when tenants bring their own logos).
- [ ] **Store wrapper (Capacitor/TWA)**: rule locked (not yet applicable — no
      wrapper is built): the wrapper **must add or remove NO element** — the
      wrapped web client is the parity surface, full stop. Wrapper-only chrome
      (status-bar padding, back-button handling, splash) is allowed only where
      the platform forces it and must not displace parity elements. Ship only
      under the client's own store account (Apple Guideline 4.3 —
      `docs/BRANDED_APP_DISCUSSION.md`). Verification when built: the ui-sweep
      surface inventory must match the web client's exactly.
- [x] **Whitelabel branded pages** (2026-12-09, v0.44.10): tenant `uiMode`
      defaults to `parity` (fail-closed validation, `/api/tenant/uiMode`
      section route, admin control, boot pin via `AAUi.setTenantMode`);
      branding (name/logo/colors/domain) never alters parity layout. The
      PWA manifest name being tenant-blind is the one named gap (above).
- [x] **Matrix completeness** (2026-12-09): the QA form-probe inventory (38
      labeled controls, 5 views) is fully mapped — §3 rows 1-20 cover every
      form/control family the sweeps exercised. The rule stands: an element
      observed in a sweep that has no row blocks its UI change.

## 7. Honesty doctrine

This file obeys the repo-wide honesty rule (see
`docs/REFERENCE-REALITY-MATRIX.md`): status values are what tests/probes
support. "Parity" claims are verified by the QA audit tooling
(`tools/qa-audit/`) against live pages, not by aspiration. When a row is
wishful, it says `GAP`, and `GAP` rows never render in parity mode as if they
worked.

## 8. Store wrapper parity rule (Apple Guideline 4.3)

A native store wrapper is a PARITY surface: it may add or remove **no
elements** versus the parity web view (the §3 matrix applies verbatim), and it
ships parity-by-default — the enhanced tier behind the same switch, hidden on
store-review builds. The PWA remains the reference parity implementation; a
wrapper exists only to add platform capability (native push, biometric lock,
share/open-in handling), never to change the product. Operational detail —
Guideline 4.3 anti-spam shapes, the minimum native surface, and tenant
branding carry-through — lives in `docs/BRANDED_APP_DISCUSSION.md`
§ Store wrapper rule.
