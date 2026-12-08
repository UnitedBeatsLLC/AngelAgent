#!/usr/bin/env node
// One-shot data repair for the 2026-12-07 attribution fix (v0.43.25).
//
// BEFORE the fix, provision.js registered agents without a tenantId, so every
// provisioned agent landed in "default" - which made the messaging plane's
// cross-tenant denial unreachable between two tenants' agents. The CODE is
// fixed; existing REGISTRY ROWS still carry "default" and must be re-stamped.
//
// Matching rule (conservative): an agent is re-stamped only when its id starts
// with `${tenantId}-` for EXACTLY ONE live tenant (the provision id convention
// `${tenantId}-${layerId}`). Ambiguous or unmatched rows are reported, never
// touched. Dry-run by default; pass --apply to write.
//
// Run on the host with the same env the server uses, e.g.:
//   ANGELAGENT_STORE=sqlite ANGELAGENT_DB=/var/www/angelagent/backend/data/angelagent.db \
//     node /var/www/angelagent/deploy/repair-agent-tenants.mjs --apply
import { Store } from "../backend/src/store.js";
import { SqliteStore } from "../backend/src/sqlite-store.js";

const APPLY = process.argv.includes("--apply");
const dbPath = process.env.ANGELAGENT_DB || "backend/data/angelagent.json";
const store =
	process.env.ANGELAGENT_STORE === "sqlite"
		? new SqliteStore(dbPath.replace(/\.json$/, "") + ".sqlite")
		: new Store(dbPath);

const tenantIds = store.listTenants().map((t) => t.id);
const report = { restamped: [], ambiguous: [], unmatched: [], already: 0 };

// Authoritative fallback map: a connector token records the pairing tenant
// AND the agentId it minted (GAP-1 pinning). For `ext-*` agents that predate
// the attribution fix this is the correct source of truth - better than any
// name heuristic.
const tokenTenantByAgent = new Map();
for (const rec of Object.values(store.db.connectorTokens || {})) {
	if (rec.agentId && rec.tenantId) tokenTenantByAgent.set(rec.agentId, rec.tenantId);
}

for (const agent of store.listAgents()) {
	const current = agent.tenantId || "default";
	if (current !== "default") {
		report.already++;
		continue;
	}
	const matches = tenantIds.filter(
		(id) => String(agent.id).startsWith(`${id}-`) && id !== "default",
	);
	if (matches.length === 1) {
		report.restamped.push({ id: agent.id, from: current, to: matches[0], via: "id-prefix" });
		if (APPLY) store.putAgent({ ...agent, tenantId: matches[0] });
	} else if (matches.length > 1) {
		report.ambiguous.push({ id: agent.id, matches });
	} else if (tokenTenantByAgent.has(agent.id)) {
		const to = tokenTenantByAgent.get(agent.id);
		report.restamped.push({ id: agent.id, from: current, to, via: "connector-token-pin" });
		if (APPLY) store.putAgent({ ...agent, tenantId: to });
	} else {
		report.unmatched.push({ id: agent.id });
	}
}

console.log(
	JSON.stringify(
		{ apply: APPLY, tenants: tenantIds, ...report },
		null,
		1,
	),
);
if (!APPLY) console.log("(dry-run - pass --apply to write)");
store.close?.();
