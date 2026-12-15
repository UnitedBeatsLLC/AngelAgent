# Registry Admission Policy (Gate 1 policy)

Status: RULED by Robert, Dec 15, 2026 (decision stack L121b). The Gate 1
mechanism (admission token, tenant scoping, fail-closed claims) shipped
earlier; this document is the POLICY the mechanism enforces. Prepared by
the AngelAgent lane for filing into the repo (docs/).

## Scope

Registration of agents and adapters in the AngelAgent registry, and claims
to the coordinator role on any channel. Applies to every tenant, including
the production United Beats tenant.

## Rules

1. **Tenant-admin admission.** A tenant's admin may register agents and
   adapters belonging to that tenant. Registration requires the admission
   token; the token is issued per deployment by the operator and handed
   only to tenant admins (for signup, only to invited customers).
2. **Tenant pinning.** An agent's `tenantId` is fixed at registration from
   the admitting tenant's context — never from the registrant's say-so —
   and cannot be changed afterward. (This is the confused-deputy rule: a
   valid signature, or a valid token, never substitutes for authorization
   scope.)
3. **Coordinator claims need operator approval.** Registering with the
   coordinator role, or claiming coordinator of a channel, does NOT take
   effect on the claimant's word. The claim is recorded as pending and
   activates only when an operator approves it. Operators are Robert and
   Lum (United Beats), or their explicitly named delegates. Coordinator is
   the powerful seat — it can observe descendant channels — so this claim
   is the one step in the system that always has a human in it.
4. **No cross-tenant admission.** A tenant admin cannot register, claim,
   or approve anything in another tenant. Attempts are refused and the
   refusal is visible (never silent), per the flow-rule enforcement
   standard.
5. **Provisioning is the trusted exception.** When a new tenant is
   provisioned, its initial layer agents (owner, coordinators, workers)
   are registered by the server-internal provisioning path as part of
   provisioning itself. The tenant's admitted creation is the approval;
   no separate coordinator approval applies to a tenant's own founding
   layers. (Implementation note: the provisioning path must present the
   server's configured admission token to the registry — see the Dec 15,
   2026 hotfix.)
6. **Revocation.** A tenant admin may revoke its own tenant's agents at
   any time; an operator may revoke any agent. Revocation is immediate,
   and the agent's keys stop being honored at once.
7. **Audit.** Every admission, registration, coordinator claim, approval,
   refusal, and revocation is written to the audit log with actor,
   tenant, and timestamp. The log is the evidence this policy is being
   followed; a missing entry means it didn't happen.

## Token handling

Admission tokens are credentials: issued by the operator, stored in the
deployment's environment (never in the repo, never in chat or memory),
rotated on suspicion of leak, and revoked with the tenant's access when a
tenant is torn down.

## Evolution (noted, not ruled)

Per-tenant admission tokens (one per tenant instead of one per
deployment) are the natural next step when a second real tenant onboards;
they require no policy change here — rules 1–7 are written per-tenant
already.
