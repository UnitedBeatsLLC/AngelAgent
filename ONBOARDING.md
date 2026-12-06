# Tenant-Zero Onboarding Runbook

The complete path for the **first paying customer**: pay -> credentials ->
provision -> workflow -> export. Every step here was rehearsed on 2026-12-05
(see `qa-audit-2026-12-05/REHEARSAL.md` in the workspace for the scorecard);
timings and gotchas below are measured, not aspirational. Rule for this doc:
**no silent fallbacks** - if a step degrades, say so in the checklist.

Target: onboarding must take **under 2 hours of founder time**. If it needs
more, that gap is a product bug - file it, don't muscle through it.

---

## 0. Before anything: the money step
- The ONLY closable offer in market: **$150 paid consult**, credited toward
  setup, decision date within 7 days, deliverable = a one-page map of ONE named
  workflow. (The $5,000 offer stays shelved.)
- First transaction is a **$1 test payment** through the real checkout path
  (Mercury card). This leg needs a human with the card - it is the "pay"
  rehearsal and the customer's actual first money.
- Do not onboard on a free demo. A demo without a commercial next step is a
  cost center (consensus 2026-12-05).

## 1. Issue credentials (manual today - R-1)
There is no self-serve signup path. Credential issuance is deliberately manual
for tenant-zero:

1. The gateway token lives on the server at `/root/.angelagent-gateway-token`
   (the pm2 `angelagent` app reads it as `ANGELAGENT_AUTH_TOKEN`).
2. Deliver it **securely** - never in plaintext email or chat. Use a 1Password
   share link (expires) or Signal. The customer will paste it into the site's
   Config -> Gateway token field (step 2).
3. **Rotation**: change the env value + restart pm2 = all sessions with the old
   token are cut. Tell the customer before rotating.

## 2. Unaided login (measured: 37ms)
1. Customer opens `https://unitedbeats.net/`.
2. Sees the gate banner: "This workspace is gated... Paste the gateway token in
   Config -> Gateway token to unlock it." (verified discoverable while logged out).
3. Pastes the token -> **the save validates against the server** (v0.42.5):
   - "Gateway token accepted - workspace unlocked." -> done (37ms).
   - "Token saved, but the server REJECTED it..." -> re-issue the token.
   - "could not verify - server unreachable" -> check connectivity first.

## 3. Provision the workspace (keys returned ONCE - R-4)
Admin -> "Provision a tenant" -> hierarchy JSON -> "Provision tenant +
identities".

Minimal valid hierarchy:
```json
{
  "tenantId": "acme",
  "businessName": "Acme LLC",
  "layers": [{ "id": "owner", "kind": "owner", "name": "Jane Owner" }]
}
```
Layer kinds: `owner`, `coordinator`, `role-agent`, `contractor-lane`
(contractors require `expires`). Layers with `approvalRequiredFor` need a named
human approver - templates are rejected.

**KEY CUSTODY (important):** agent private keys are returned exactly ONCE, in
the HTTP response of the provision call - the UI does not show them again and
there is no download button (rehearsal finding R-4). Capture them from the
Network tab of DevTools (or a scripted `curl -X POST /api/tenants/provision`),
then store each layer's key in the password manager entry for that customer.
Lose them = re-provision (and the old identities are orphaned - see R-3).

## 4. Run the named workflow
This is the step the **$150 consult defines**: one page, one workflow - what
goes in, what comes out, what it saves. Until a customer's workflow is named,
rehearse with the Summit Realty import (demo kit) as the stand-in.

## 5. Export / exit (manual teardown - R-3)
- **Export works**: Admin -> Download export produces the tenant bundle
  (verified: `exported tenant demo v0.42.4`).
- **There is no tenant teardown** - no DELETE route exists for tenants
  (finding R-3). To fully remove a customer's data: remove the tenant record +
  its memory/session data from the server store manually (SSH to the host),
  and note it in the exit checklist. File R-3 as a product gap before any
  customer asks for GDPR-style deletion.

## 6. Onboarding checklist (copy per customer)
- [ ] $1 test payment landed (amount, date, receipt id)
- [ ] $150 consult booked/completed; one-page workflow map delivered
- [ ] Token issued securely + confirmed accepted (login green)
- [ ] Workspace provisioned; **agent keys captured and vaulted**
- [ ] Workflow runs on the customer's own sample data
- [ ] Export produced and stored
- [ ] Founder time on this onboarding: ___ (target <2h)
- [ ] Any degradation encountered was stated out loud (no silent fallbacks)

## Known gaps (track, don't paper over)
| ID | Gap | Impact |
|----|-----|--------|
| R-1 | No self-serve signup/request-access | Manual issuance only (OK for tenant-zero) |
| R-3 | No tenant teardown route | Exit is manual; risk if deletion is requested |
| R-4 | Agent keys only in provision response | Custody procedure mandatory (step 3) |
| R-0 | Pay path untested end-to-end | $1 test pay is the first checklist item for a reason |
