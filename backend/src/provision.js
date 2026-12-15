// UnitedCore hierarchy provisioning (R3): accept the hierarchy JSON the
// UnitedCore dashboard exports and turn it into a live AngelAgent tenant -
// roles with scoped tools and prompt overlays, flow rules, and one
// secure-messaging identity per layer (coordinatorId = parent layer).
// Validation mirrors hierarchy/hierarchy.schema.json plus the coordination
// invariants: contractor lanes must expire, approvers must be named
// (unresolved {{TEMPLATE}} placeholders are rejected), ids unique,
// coordinator references must resolve.
import { generateIdentity, signEnvelope, canonicalEnvelope } from "./messaging.js";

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
	{ generateIdentities = true, admissionToken = null } = {},
) {
	const tenant = hierarchyToTenant(h);
	// Re-provisioning must not clobber operator-set inference config: keep the
	// existing provider when the tenant already exists (found during the
	// tenant-zero QA - every proof run reset the provider to mock until its
	// follow-up PUT ran; an operator's choice must survive re-provisioning).
	const existing = store.getTenant(tenant.id);
	if (existing && existing.provider) tenant.provider = existing.provider;
	const agents = [];
	if (messaging && generateIdentities) {
		for (const layer of h.layers) {
			const identity = generateIdentity();
			const agentId = `${h.tenantId}-${layer.id}`;
			const agent = messaging.registerAgent({
				id: agentId,
				platform: "angelagent",
				machine: "",
				// Tenant attribution is load-bearing for the messaging plane (BOTH
				// chains found this independently on 2026-12-07 - the pre-warm chain
				// via its channel-membership gate, the probe chain via the inventory
				// count mismatch): the cross-tenant send denial, per-tenant flow
				// rules, and the teardown sweep all resolve on agent.tenantId.
				// Omitting it put EVERY provisioned agent in "default" - two
				// different customers' agents could message each other freely.
				tenantId: tenant.id,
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
				// Server-internal trusted path: the caller (signup route) has
				// already validated the admission token, so we forward it here
				// to satisfy the Gate 1 check inside registerAgent.
				token: admissionToken || "",
			});
			agents.push({
				layerId: layer.id,
				agentId: agent.id,
				coordinatorId: agent.coordinatorId,
				privateKeyPem: identity.privateKeyPem,
			});
		}
	}
	// Atomicity: only persist the tenant AFTER all agent registrations
	// succeed. A failure mid-registration must leave NO half-provisioned
	// tenant behind (2026-12-15 production defect: putTenant ran first, so
	// a Gate 1 rejection orphaned the tenant record).
	store.putTenant(tenant);
	store.audit(tenant.id, "provisioning", "tenant.provisioned", {
		layers: h.layers.map((l) => l.id),
		agents: agents.map((a) => a.agentId),
	});
	// Runbook pre-flight #3 (heartbeat pre-warm) — automated here instead of
	// leaving it a manual checklist step. See prewarmNotice() for the two-leg
	// rationale; its outcome lands in the provision response (never silent).
	// Belt-and-braces containment: the pre-warm is an enhancement and must
	// NEVER fail provisioning (a QA leg breaking a customer's signup would be
	// indefensible), so even a throw escaping prewarmNotice degrades to a
	// reported outcome.
	let prewarm;
	try {
		prewarm = prewarmNotice(store, messaging, tenant.id, agents);
	} catch (err) {
		prewarm = { failed: String(err?.message || err) };
	}
	return { tenant, agents, prewarm };
}

// ---- runbook pre-flight #3: heartbeat pre-warm (automated at provision) ----
// A fresh tenant's messaging plane has never dispatched anything, so the send
// pipeline's first run (gates, nonce recording, persistence, audit paths) is
// unproven until someone remembers to poke it — the runbook's manual
// "dispatch one expected reject-notice" step. This runs it at provision time
// and closes itself. Two legs, because one dispatch cannot do both jobs
// (policy rejections fire BEFORE transport, so a rejected send never warms
// anything):
//   leg 1 (warm): a PROPERLY SIGNED [QA] envelope first-agent -> second,
//     accepted end-to-end = the first real traffic through the pipeline.
//   leg 2 (notice): a [QA] dispatch into a throwaway channel whose topic is
//     "private-chats" — DEFAULT_FLOW_VISIBILITY maps it to employee-only,
//     which is never channel-safe, so Gate 3 rejects it VISIBLY and writes the
//     message.rejected audit entry: the expected reject-notice.
//   then the throwaway channel is deleted; only audit entries remain.
// Every outcome is reported (the anti-silent-fallback rule): an unexpectedly
// accepted notice leg or a failed warm leg shows up in the response verbatim.
function prewarmNotice(store, messaging, tenantId, agents) {
	if (!messaging || agents.length < 2)
		return { skipped: "needs 2+ generated identities" };
	const [a, b] = agents;
	const stamp = Date.now();

	// Leg 1 — warm the pipeline with a fully valid, signed dispatch.
	let warmed = false;
	try {
		const warmEnv = {
			sender: a.agentId,
			to: b.agentId,
			channelId: "",
			ts: stamp,
			nonce: `qa-prewarm-${stamp}`,
			body: "[QA] bridge pre-warm — first dispatch (expected to be accepted)",
		};
		const warmMsg = messaging.send({ ...warmEnv, signature: signEnvelope(a.privateKeyPem, warmEnv) });
		// The message.sent audit normally written by the /api/messages route;
		// the pre-warm calls messaging.send() directly (it runs inside
		// provisioning), so it mirrors the route's audit shape here - the warm
		// dispatch must be as visible in the trail as any real traffic.
		store.audit("messaging", a.agentId, "message.sent", {
			messageId: warmMsg?.id || null,
			to: b.agentId,
			channelId: null,
			prewarm: true,
		});
		warmed = true;
	} catch (err) {
		// A failed warm leg must NOT break provisioning — report it verbatim.
		warmed = `failed: ${err?.message || err}`;
	}

	// Leg 2 — the expected reject-notice, via the send-time flow-rule gate.
	// The FORMATION gate (createChannel) already blocks unsafe topics outright,
	// so the send-time "cannot fan out" enforcement only fires on a
	// post-formation visibility change — exactly the drift state it exists to
	// catch. The pre-warm engineers that state deliberately (form safe ->
	// retopic -> send -> Gate 3 rejects VISIBLY with its message.rejected
	// audit) to prove the enforcement live at every provision. Contained in
	// full: no pre-warm failure may ever fail the provisioning itself.
	const channelId = `${tenantId}-qa-prewarm`;
	let notice = "not-attempted";
	try {
		const ch = messaging.createChannel({
			id: channelId,
			name: "[QA] bridge pre-warm (self-closing)",
			kind: "group",
			members: [a.agentId, b.agentId],
			createdBy: a.agentId,
			tenantId,
			topic: "shared-work", // formation-safe on purpose; retoped below
		});
		// The drift state: visibility resolved "private-chats" is employee-only
		// (DEFAULT_FLOW_VISIBILITY), which is never channel-safe.
		store.putChannel({ ...ch, topic: "private-chats" });
		const noticeEnv = {
			sender: a.agentId,
			to: "",
			channelId,
			ts: stamp,
			nonce: `qa-prewarm-${stamp}-reject`,
			body: "[QA] expected reject-notice — closes itself",
		};
		try {
			messaging.send({
				...noticeEnv,
				signature: signEnvelope(a.privateKeyPem, noticeEnv),
			});
			// Never silent: if a tenant's own rules override the default
			// visibility, the notice leg is accepted — report the anomaly.
			notice = "unexpectedly-accepted (tenant flow rules made private-chats fan-out safe)";
		} catch (err) {
			notice = /fan out|flow-rule/i.test(String(err?.message || err))
				? "rejected-visibly (message.rejected audit written)"
				: `rejected: ${err?.message || err}`;
		}
	} catch (err) {
		// Even channel formation failing must degrade to a reported skip.
		notice = `skipped: ${err?.message || err}`;
	} finally {
		// Self-closing: the throwaway channel leaves no residue.
		store.deleteChannel(channelId);
	}
	return { warmed, notice };
}
