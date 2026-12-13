# muse.ai parity checklist (A6)

> Every row cites a real, existing endpoint/file or is explicitly marked
> missing. Status vocabulary: **done** (feature-complete for the backend
> contract), **partial** (usable but incomplete vs the muse.ai reference),
> **missing** (not built). Sources: `docs/SPEC.md` capability gap table
> (2026-11-25 baseline), first-hand Muse reference notes (`docs/SPEC.md`
> External references), and the live codebase (2026-12-01, v0.28.0).

| muse.ai capability | Status | Backing endpoint / code | Gap notes |
|---|---|---|---|
| Threads + side chats | done | `GET/POST /api/sessions` (side chats via `parentId`), `POST /api/sessions/{id}/chat/stream`, `/chat/tools/stream` | Eager compaction (v0.9.0) + history trimming cover long threads |
| Streaming answers | done | SSE `/chat/stream`, `/chat/tools/stream` (delta + tool + approval events) | — |
| Agent works autonomously | done | `POST /api/sessions/{id}/chat/tools(/stream)`, `GET /api/sessions/{id}/checkpoints`, resume via `POST /api/approvals/{id}/decide` | Checkpointed turns survive restarts (JSON store) |
| Subagents + transcripts | done | `POST/GET /api/sessions/{id}/subagents`, `GET /api/sessions/{id}/transcript` (JSONL) | — |
| Objective workers (self-scheduled goals) | done | `GET/POST /api/objectives`, `POST /api/objectives/run` | — |
| Scheduled tasks + heartbeat | done | `GET/POST /api/tasks`, `PATCH /api/tasks/{id}`, `POST /api/scheduler/run` (`/api/heartbeat` alias), `ANGELAGENT_SCHEDULER_MS` loop | — |
| Full VM per user (shell, files) | done | `GET /api/sandbox`, `GET/POST /api/sandbox/sessions`, `POST .../exec\|snapshot\|rollback\|pause\|resume\|destroy` (Cloud Hypervisor + multi-VM supervisor, in-guest exec over vsock) | Dev `workspace` driver clearly labeled not-a-VM |
| VM snapshots / rollback (RAM state) | done | `POST .../snapshot`, `POST .../rollback` (v0.26.0 RAM-state proof) | — |
| Browser inside the VM (a11y-tree driven) | missing | — | Planned B3 (leased browser VM); no endpoint exists |
| VM quotas (CPU/memory per user) | partial | env `CH_CPUS` / `CH_MEMORY_MB` at create (`backend/src/sandbox.js`) | No per-tenant quota policy or enforcement API yet |
| Config files + layered system prompt | done | `GET/PUT /api/workspace/file/{path}`, `GET /api/workspace/files`, `GET /api/prompt` (platform→tenant→workspace×5→role) | Config file *versioning/history* is missing (overwrite only) |
| Fail-closed skills/tools manifest | done | `GET /api/workspace/manifest?scope=` | Unknown scope → empty (tested) |
| Connector registry (vault refs only) | done | `GET/POST /api/connectors`, `POST /api/connectors/{name}/test`, `DELETE /api/connectors/{name}` | Secret-shaped fields rejected 400 |
| MCP client (external tool servers) | done | `backend/src/mcp-client.js` (JSON-RPC 2.0 over stdio NDJSON + streamable HTTP, initialize/tools/list/tools/call), `GET /api/connectors/{name}/tools`, `POST /api/connectors/{name}/call`, handshake probe on `POST /api/connectors/{name}/test` for `mcp-stdio`/`mcp-http` kinds (v0.30.0) | Agent-initiated calls now dispatch locally via `dispatchToolCall` with fail-closed approval classification (`connector.call` → approval intent, kind from inner tool name); owner-driven calls remain the deliberate human action |
| MCP server (expose AngelAgent) | done | `backend/mcp-server.js` (stdio: sessions/memory/approvals/aggregates/agents) | Read-only tool set by design |
| L1/L2 memory + hybrid vector search | done | `GET/POST /api/memory`, `GET /api/memory/search`, `GET /api/memory/backend`, embeddings never leave the API | 384-dim local embedder; pgvector `vector(384)` migration noted |
| Per-VM Postgres memory placement | done | `PgVectorStore` guest transport (`ANGELAGENT_PG_AGENT_PORT`), reports `postgres-in-vm` (v0.28.0) | Per-tenant guestPort routing still open (TODO) |
| Memory graph / relations + reranker | missing | — | Facts are flat key/value; no relation edges, no reranker |
| Tenant data export/import | done | `GET /api/export`, `POST /api/export/import` | Secret-free bundles, dedupe merge |
| Approval gates (send/purchase/delete) | done | `POST /api/sessions/{id}/tools`, `GET /api/approvals`, `POST /api/approvals/{id}/decide` | Fail-closed classification (`classifyKernelTool`) |
| Push interrupts for approvals | done | `GET /api/push/vapid`, `POST /api/push/subscribe\|test\|unsubscribe` (Web Push RFC 8291/8292) | — |
| Widgets / rich cards | partial | Approvals render kind+summary rows in the Console | No general card/widget surface beyond approvals |
| Multi-model routing + council | done | provider kinds `mock\|openai-compatible\|kernel\|litellm\|local` (`gateway.js`), `POST /api/council` | Local/ollama adapter merged from the parallel lane (v0.28.0) |
| Agent-served "spaces" (mini web apps) | done | `GET/POST /api/spaces`, `DELETE /api/spaces/{id}`, served at `/spaces/{id}` (sandbox CSP) | Moves to per-user VM ingress on the full-VM architecture |
| Secure agent-to-agent messaging | done | `/api/agents(/register|/heartbeat)`,`/api/channels(/join|/{id}/messages)`,`POST /api/messages`,`/api/messages/inbox` (Ed25519-signed) | Protocol adoption by HyperNexus lanes pending (A4) |
| Whitelabel admin (brand/persona/roles CRUD) | partial | `POST /api/tenants` (brand at create), `POST /api/tenants/provision` (roles via hierarchy) | No `GET/PUT /api/tenant/brand\|persona\|roles` CRUD yet — **A2** |
| Per-topic info-flow rules, employee-visible | done | `GET/PUT /api/flow-rules` (shown-to-employees gate), rendered in PWA Admin | — |
| Owner console (aggregates/audit, no content) | done | `GET /api/aggregates`, `GET /api/audit` | — |
| Phone apps (iOS/Android) | missing | `apps/` reserved | Gated on Robert's store accounts (A7) |
| Voice in/out | missing | — | Not started |
| Egress Sentinel (allowlist + HITL + eBPF floor) | missing | — | Planned B3 (IDEAS.md #4) |
| Surrogate credentials (authd-style) | partial | Connector `credentialsRef` vault names only | No credential issuance/leasing runtime |

## Summary counts (2026-12-01, updated after v0.30.0)

- done: 23 · partial: 6 · missing: 5
- Highest-value gaps in order: browser-in-VM, egress Sentinel, whitelabel admin
  follow-through (A3 close), phone shells, memory relations.
