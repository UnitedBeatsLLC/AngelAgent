// UnitedCore hierarchy provisioning (R3): accept the hierarchy JSON the
// UnitedCore dashboard exports and turn it into a live AngelAgent tenant -
// roles with scoped tools and prompt overlays, flow rules, and one
// secure-messaging identity per layer (coordinatorId = parent layer).
// Validation mirrors hierarchy/hierarchy.schema.json plus the coordination
// invariants: contractor lanes must expire, approvers must be named
// (unresolved {{TEMPLATE}} placeholders are rejected), ids unique,
// coordinator references must resolve.
import { generateIdentity } from "./messaging.js";

const KINDS = ["owner", "coordinator", "role-agent", "contractor-lane"];

export function validateHierarchy(h) {
	const errors = [];
	if (!h || typeof h !== "object") return ["hierarchy object required"];
	if (!/^[a-z0-9-]+$/.test(h.tenantId || ""))
		errors.push("tenantId required (lowercase letters, digits, -)");
	if (!h.businessName) errors.push("businessName required");
	if (!Array.isArray(h.layers) || h.layers.length < 1)
		errors.push("layers required (at least 1)");
	const ids = new Set();
	for (const layer of h.layers || []) {
		if (!layer.id || !layer.kind || !layer.name) {
			errors.push(
				`layer missing id/kind/name: ${JSON.stringify(layer).slice(0, 60)}`,
			);
			continue;
		}
		if (ids.has(layer.id)) errors.push(`duplicate layer id: ${layer.id}`);
		ids.add(layer.id);
		if (!KINDS.includes(layer.kind))
			errors.push(`layer ${layer.id}: kind must be one of ${KINDS.join(", ")}`);
		if (layer.kind === "contractor-lane" && !layer.expires)
			errors.push(`contractor lane ${layer.id} requires expires`);
		if ((layer.approvalRequiredFor || []).length) {
			const approver = layer.approver || layer.human; // the owner layer approves as its named human
			if (!approver || /{{|}}/.test(approver))
				errors.push(
					`layer ${layer.id}: approver must be a named human (unresolved template or missing)`,
				);
		}
		if (layer.coordinatorId && layer.coordinatorId === layer.id)
			errors.push(`layer ${layer.id}: coordinatorId cannot be itself`);
	}
	for (const layer of h.layers || []) {
		if (layer.coordinatorId && !ids.has(layer.coordinatorId))
			errors.push(
				`layer ${layer.id}: coordinatorId '${layer.coordinatorId}' does not match a layer`,
			);
	}
	return errors;
}

export function hierarchyToTenant(h) {
	const roles = {};
	for (const layer of h.layers) {
		roles[layer.id] = {
			kind: layer.kind,
			coordinatorId: layer.coordinatorId || null,
			memoryScope: layer.memoryScope || "role",
			approver: layer.approver || layer.human || null,
			approvalRequiredFor: layer.approvalRequiredFor || [],
			expires: layer.expires || null,
			tools: layer.kind === "owner" ? ["*"] : layer.tools || [],
			persona: `You are ${layer.name} for ${h.businessName}. ${layer.kind === "owner" ? "You advise the owner with full operational context." : `You work within the ${layer.id} scope and escalate to your coordinator.`}`,
		};
	}
	return {
		id: h.tenantId,
		name: h.businessName,
		brand: {
			displayName: h.businessName,
			primaryColor: h.brand?.color || "#6d28d9",
			logoText: (h.businessName || "I").slice(0, 1),
			logoUrl: h.brand?.logoUrl || null,
		},
		domain: h.brand?.domain || null,
		persona: `You are the assistant for ${h.businessName}.`,
		roles,
		flowRules: (h.flowRules || []).map((r) => ({
			topic: r.topic,
			visibility: r.visibility,
			description: `Visibility: ${r.visibility}${r.shownToEmployees ? " (shown to employees)" : ""}`,
			shownToEmployees: Boolean(r.shownToEmployees),
		})),
		provider: { kind: "mock" },
		onboarding: h.onboarding || null,
		createdAt: new Date().toISOString(),
	};
}

export function provisionHierarchy(
	store,
	messaging,
	h,
	{ generateIdentities = true } = {},
) {
	const tenant = hierarchyToTenant(h);
	// Re-provisioning must not clobber operator-set inference config: keep the
	// existing provider when the tenant already exists (found during the
	// tenant-zero QA - every proof run reset the provider to mock until its
	// follow-up PUT ran; an operator's choice must survive re-provisioning).
	const existing = store.getTenant(tenant.id);
	if (existing && existing.provider) tenant.provider = existing.provider;
	store.putTenant(tenant);
	const agents = [];
	if (messaging && generateIdentities) {
		for (const layer of h.layers) {
			const identity = generateIdentity();
			const agentId = `${h.tenantId}-${layer.id}`;
			const agent = messaging.registerAgent({
				id: agentId,
				platform: "angelagent",
				machine: "",
				// Tenant attribution is load-bearing for the messaging plane: the
				// cross-tenant send denial and per-tenant flow rules both resolve on
				// agent.tenantId. Omitting it here put EVERY provisioned agent in
				// "default" - which silently allowed cross-tenant sends between two
				// different tenants' agents (found by the 2026-12-07 live probe:
				// inventory counted 0 agents while teardown purged 2).
				tenantId: h.tenantId,
				role:
					layer.kind === "owner" || layer.kind === "coordinator"
						? "coordinator"
						: "worker",
				capabilities: layer.tools || [],
				coordinatorId: layer.coordinatorId
					? `${h.tenantId}-${layer.coordinatorId}`
					: null,
				publicKeyPem: identity.publicKeyPem,
				transportId: layer.busId || null,
			});
			agents.push({
				layerId: layer.id,
				agentId: agent.id,
				coordinatorId: agent.coordinatorId,
				privateKeyPem: identity.privateKeyPem,
			});
		}
	}
	store.audit(tenant.id, "provisioning", "tenant.provisioned", {
		layers: h.layers.map((l) => l.id),
		agents: agents.map((a) => a.agentId),
	});
	return { tenant, agents };
}
