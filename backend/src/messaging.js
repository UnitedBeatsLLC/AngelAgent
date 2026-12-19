// Secure agent-to-agent messaging (docs/MESSAGING.md).
//
// Why: AngelAgent agents run on many surfaces (web, phone, HyperNexus kernel
// sessions, other machines). They need to find each other and talk without
// trusting the transport: every message is an Ed25519-signed envelope,
// verified against the sender's registered public key, with replay
// protection (per-sender nonces + timestamp window). Discovery is the
// agent registry (platform, machine, role, capabilities, hierarchy).
// Hierarchy: each agent may name a coordinatorId; coordinators (and the
// main coordinator) can observe channels of their descendants, nobody else
// can. Group chat = a channel with >2 members. Transports deliver the same
// envelope (local store here; HyperNexus session bus bridge in server.js).
import {
	generateKeyPairSync,
	createPrivateKey,
	createPublicKey,
	sign,
	verify,
	randomUUID,
} from "node:crypto";
import { writeObservation } from "./observations.js";

export const COORDINATOR_CHANNEL_ID = "coordinator-main";
// Envelope timestamp tolerance (spec §12.3 #6): clock skew across machines is
// declared, not assumed - the fleet has already eaten one shared-state
// contention incident. Deployments widen this via env when their fleet clock
// budget says so; tightening below the replay window reopens replay, so the
// floor is the nonce policy's requirement (§4 of A2A_INTEROP).
const TS_WINDOW_MS = Math.max(
	5 * 60 * 1000,
	Number(process.env.ANGELAGENT_TS_SKEW_MS || 0),
);

// Flow-rule topic -> visibility map used when no tenant resolver is wired
// (mirrors DEFAULT_FLOW_RULES in tenant.js — Robert-confirmed 2026-11-24).
// employee-only and owner-aggregate topics must never fan out to channels:
// a violation is rejected VISIBLY at send time (Gate 3), never silently routed.
export const DEFAULT_FLOW_VISIBILITY = {
	"private-chats": "employee-only",
	approvals: "owner-visible",
	"shared-work": "tenant-visible",
	"usage-totals": "owner-aggregate",
};

// Visibility classes allowed to form/fan out through a channel. employee-only
// stays direct-only (members only, never observable); owner-aggregate is not
// a chat-routable topic at all.
const CHANNEL_SAFE_VISIBILITY = new Set(["tenant-visible", "owner-visible"]);

// §12.2: deliveredVia is POLICY INPUT, not metadata. DOM-tier content (web
// surface adapters) is observation + drafts only — flow rules must be able to
// refuse it for gated topics and approvals. Transport tiers mirror the
// A2A_EXTENSION_SPEC §2 hierarchy: DOM is the scraping fallback, native is
// an authenticated peer (session API / MCP / kernel bus), local is trusted
// internal.
export const TRANSPORT_TIER = { DOM: "dom", NATIVE: "native", LOCAL: "local" };

export function transportTierFor(via) {
	if (!via || via === "local") return TRANSPORT_TIER.LOCAL;
	if (via === "extension" || via.startsWith("extension:")) return TRANSPORT_TIER.DOM;
	return TRANSPORT_TIER.NATIVE;
}

// Topics whose flow rules refuse DOM-tier authors by default. "approvals"
// is the spec's named example (a DOM scrape can lie about who spoke; an
// approval decision must come from an authenticated peer). Extend as owners
// gate more topics.
const DOM_TIER_RESTRICTED_TOPICS = new Set(["approvals"]);

// Per-channel discretion policy (docs/MUSE_INTERNALS.md §1.6, DISCRETION.md
// analog scoped to one channel/contact/room). Two sections, same shape Muse
// uses: a DEFAULT section (platform baseline, seeded on every channel) and a
// USER-RULES section (rules recorded VERBATIM when the user states them — the
// rule itself, not only the detail that came up). A repeated approval of the
// same `kind` promotes those rules to `standing: true` scoped to this channel.
export const DISCRETION_DEFAULTS = [
	"Share only what the task needs — what you read to do the job is not yours to pass on.",
	"Being told something is not permission to relay it.",
	"Send outbound only what the user asked for, or a reply to an inbound request; otherwise offer and wait.",
	"Record a user's standing rule when they state one — the rule itself, not only the detail that came up.",
	"A repeated approval of the same kind becomes a standing rule scoped to this channel.",
];

export function emptyDiscretion() {
	return { defaults: [...DISCRETION_DEFAULTS], rules: [] };
}

// Normalize any stored (possibly legacy/missing) discretion object to the
// full two-section shape so readers never have to null-check.
export function normalizeDiscretion(d) {
	if (!d || typeof d !== "object") return emptyDiscretion();
	return {
		defaults: Array.isArray(d.defaults) && d.defaults.length
			? d.defaults.map(String)
			: [...DISCRETION_DEFAULTS],
		rules: Array.isArray(d.rules) ? d.rules.filter(Boolean) : [],
	};
}

export function generateIdentity() {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
		privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
	};
}

export function canonicalEnvelope({
	sender,
	to = "",
	channelId = "",
	ts,
	nonce,
	body,
}) {
	return [sender, to, channelId, ts, nonce, body].join("|");
}

export function signEnvelope(privateKeyPem, envelope) {
	return sign(
		null,
		Buffer.from(canonicalEnvelope(envelope)),
		createPrivateKey(privateKeyPem),
	).toString("base64");
}

export function verifyEnvelope(publicKeyPem, envelope, signatureB64) {
	try {
		return verify(
			null,
			Buffer.from(canonicalEnvelope(envelope)),
			createPublicKey(publicKeyPem),
			Buffer.from(signatureB64, "base64"),
		);
	} catch {
		return false;
	}
}

// Is `agentId` an ancestor coordinator of any channel member (or the agent
// themself)? Walks coordinatorId chains; depth-capped, cycle-safe.
// Tenant-scoped (Gate 2): cross-tenant observation is denied outright, and
// employee-only-topic channels are strictly member-only (owner views must
// never reach an employee's private channel — flow rules, 2026-11-24).
export function canObserve(store, agentId, channel) {
	if (!channel || !agentId) return false;
	const viewer = store.getAgent(agentId);
	if (!viewer) return false;
	const channelTenant = channel.tenantId || "default";
	if ((viewer.tenantId || "default") !== channelTenant) return false;
	if (channel.members.includes(agentId)) return true;
	if ((channel.topic || "shared-work") === "private-chats") return false;
	if (viewer.role === "coordinator" && channel.id === COORDINATOR_CHANNEL_ID)
		return true;
	for (const memberId of channel.members) {
		let cursor = store.getAgent(memberId);
		const seen = new Set();
		while (cursor?.coordinatorId && !seen.has(cursor.id)) {
			if (cursor.coordinatorId === agentId) return true;
			seen.add(cursor.id);
			cursor = store.getAgent(cursor.coordinatorId);
		}
	}
	return false;
}

export class MessagingService {
	// admissionToken: when set (recommended for any shared deployment — pass
	// ANGELAGENT_ADMISSION_TOKEN from the server), registration AND coordinator
	// claims require it (Gate 1). Policy distribution (who gets tokens) is
	// Robert's ruling; the mechanism is fail-closed once configured.
	// flowRules: optional (topic, tenantId, transportTier) => visibility
	// resolver; defaults to DEFAULT_FLOW_VISIBILITY. The tier is the §12.2
	// policy input — a resolver may tighten visibility for DOM-tier content.
	constructor(
		store,
		{ now = () => Date.now(), admissionToken = null, flowRules = null } = {},
	) {
		this.store = store;
		this.now = now;
		this.admissionToken = admissionToken || null;
		this.flowRules = flowRules;
	}

	visibilityFor(topic, tenantId, tier = TRANSPORT_TIER.LOCAL) {
		if (this.flowRules)
			return this.flowRules(topic, tenantId, tier) || "tenant-visible";
		return DEFAULT_FLOW_VISIBILITY[topic] || "tenant-visible";
	}

	registerAgent({
		id,
		platform = "web",
		machine = "",
		role = "worker",
		capabilities = [],
		coordinatorId = null,
		publicKeyPem,
		transportId = null,
		tenantId = "default",
		token = "",
	}) {
		if (this.admissionToken && token !== this.admissionToken) {
			throw Object.assign(
				new Error(
					"admission denied: a valid admission token is required to register" +
						(role === "coordinator" ? " or claim coordinator" : ""),
				),
				{ status: 403 },
			);
		}
		if (!id || !/^[a-z0-9][a-z0-9-_.]{1,80}$/i.test(id))
			throw Object.assign(
				new Error("agent id required (letters, digits, - _ .)"),
				{ status: 400 },
			);
		if (!publicKeyPem)
			throw Object.assign(
				new Error("publicKeyPem required (private keys never leave the agent)"),
				{ status: 400 },
			);
		if (coordinatorId && !this.store.getAgent(coordinatorId))
			throw Object.assign(
				new Error("coordinatorId must name a registered agent"),
				{ status: 400 },
			);
		if (coordinatorId) {
			const coordinator = this.store.getAgent(coordinatorId);
			if (
				coordinator &&
				(coordinator.tenantId || "default") !== (tenantId || "default")
			) {
				throw Object.assign(
					new Error(
						"cross-tenant coordinator denied: coordinator must be in the same tenant",
					),
					{ status: 403 },
				);
			}
		}
		const agent = {
			id,
			platform,
			machine,
			role,
			capabilities: capabilities.map(String),
			coordinatorId,
			publicKeyPem,
			transportId,
			tenantId: tenantId || "default",
			lastSeen: new Date(this.now()).toISOString(),
			registeredAt: new Date(this.now()).toISOString(),
		};
		this.store.putAgent(agent);
		return agent;
	}

	heartbeat(id) {
		const agent = this.store.getAgent(id);
		if (!agent) return null;
		return this.store.putAgent({
			...agent,
			lastSeen: new Date(this.now()).toISOString(),
		});
	}

	discover({
		role,
		platform,
		capability,
		freshWithinMs = 24 * 3600 * 1000,
	} = {}) {
		const cutoff = this.now() - freshWithinMs;
		return this.store
			.listAgents()
			.filter(
				(a) =>
					(!role || a.role === role) &&
					(!platform || a.platform === platform) &&
					(!capability || a.capabilities.includes(capability)),
			)
			.map((a) => ({ ...a, stale: Date.parse(a.lastSeen) < cutoff }));
	}

	ensureCoordinatorChannel(coordinatorId) {
		let channel = this.store.getChannel(COORDINATOR_CHANNEL_ID);
		if (!channel) {
			channel = {
				id: COORDINATOR_CHANNEL_ID,
				name: "Main coordinator",
				kind: "coordinator",
				topic: "shared-work",
				members: coordinatorId ? [coordinatorId] : [],
				createdBy: coordinatorId || "system",
				createdAt: new Date(this.now()).toISOString(),
				discretion: emptyDiscretion(),
			};
			this.store.putChannel(channel);
		} else if (coordinatorId && !channel.members.includes(coordinatorId)) {
			channel = this.store.putChannel({
				...channel,
				members: [...channel.members, coordinatorId],
			});
		}
		return channel;
	}

	createChannel({
		id,
		name,
		kind = "group",
		members = [],
		createdBy,
		tenantId = "default",
		topic = "shared-work",
	}) {
		if (!name)
			throw Object.assign(new Error("channel name required"), { status: 400 });
		const visibility = this.visibilityFor(topic, tenantId || "default");
		if (!CHANNEL_SAFE_VISIBILITY.has(visibility)) {
			throw Object.assign(
				new Error(
					`flow-rule violation: topic "${topic}" is ${visibility} and cannot form a channel`,
				),
				{ status: 403 },
			);
		}
		for (const m of members) {
			const a = this.store.getAgent(m);
			if (!a)
				throw Object.assign(new Error(`unknown member agent: ${m}`), {
					status: 400,
				});
			if ((a.tenantId || "default") !== (tenantId || "default")) {
				throw Object.assign(
					new Error(
						`cross-tenant member denied: ${m} is not in tenant "${tenantId || "default"}"`,
					),
					{ status: 403 },
				);
			}
		}
		const channel = {
			id: id || randomUUID(),
			name,
			kind,
			topic,
			tenantId: tenantId || "default",
			members: [...new Set([...(createdBy ? [createdBy] : []), ...members])],
			createdBy: createdBy || null,
			createdAt: new Date(this.now()).toISOString(),
			discretion: emptyDiscretion(),
		};
		return this.store.putChannel(channel);
	}

	// ---- per-channel discretion (DISCRETION.md analog, MUSE_INTERNALS §1.6) ----

	// Read the two-section policy for a channel. Members and observing
	// coordinators may read it — the observing hierarchy respects the policy
	// the same way it respects the traffic.
	discretionFor(agentId, channelId) {
		const channel = this.store.getChannel(channelId);
		if (!channel) return null;
		if (!canObserve(this.store, agentId, channel))
			throw Object.assign(
				new Error("not a member and not an observing coordinator"),
				{ status: 403 },
			);
		return normalizeDiscretion(channel.discretion);
	}

	// Record a user rule VERBATIM (the rule itself, not only the detail that
	// came up). `kind` groups rules for standing-rule promotion: a repeated
	// approval of the same kind marks every rule of that kind `standing: true`
	// on THIS channel only.
	recordDiscretionRule(agentId, channelId, { text, kind = "", recordedFrom = "" } = {}) {
		const channel = this.store.getChannel(channelId);
		if (!channel) return null;
		if (!canObserve(this.store, agentId, channel))
			throw Object.assign(
				new Error("not a member and not an observing coordinator"),
				{ status: 403 },
			);
		if (!text || typeof text !== "string" || !text.trim())
			throw Object.assign(new Error("rule text required (recorded verbatim)"), {
				status: 400,
			});
		const discretion = normalizeDiscretion(channel.discretion);
		const k = String(kind || "").trim();
		const rule = {
			id: randomUUID(),
			text: text.trim(),
			kind: k,
			recordedFrom: recordedFrom || agentId,
			recordedAt: new Date(this.now()).toISOString(),
			standing: false,
		};
		// Repeated approval of the same kind -> standing for every rule of
		// that kind (including this one), scoped to this channel.
		if (k && discretion.rules.some((r) => r && r.kind === k)) {
			for (const r of discretion.rules) if (r && r.kind === k) r.standing = true;
			rule.standing = true;
		}
		discretion.rules.push(rule);
		this.store.putChannel({ ...channel, discretion });
		return { channel: this.store.getChannel(channelId), rule };
	}

	joinChannel(channelId, agentId) {
		const channel = this.store.getChannel(channelId);
		if (!channel) return null;
		const agent = this.store.getAgent(agentId);
		if (!agent)
			throw Object.assign(new Error("unknown agent"), { status: 400 });
		if ((agent.tenantId || "default") !== (channel.tenantId || "default")) {
			throw Object.assign(new Error("cross-tenant join denied"), {
				status: 403,
			});
		}
		if (!channel.members.includes(agentId))
			this.store.putChannel({
				...channel,
				members: [...channel.members, agentId],
			});
		return this.store.getChannel(channelId);
	}

	// Send a signed envelope. Exactly one of `to` (direct) or `channelId`.
	// Enforces Gates 2+3 before any persistence: cross-tenant routing is
	// denied, and flow-rule violations are rejected VISIBLY (403 + audit),
	// never silently routed. `via` is the origin transport tier (§12.2) —
	// the route sets it from the authenticated caller, never from the body.
	send({ sender, to = "", channelId = "", body, ts, nonce, signature, via = "local" }) {
		const agent = this.store.getAgent(sender);
		if (!agent)
			throw Object.assign(new Error("sender is not registered"), {
				status: 403,
			});
		if (!body || typeof body !== "string")
			throw Object.assign(new Error("body required"), { status: 400 });
		if (Boolean(to) === Boolean(channelId))
			throw Object.assign(new Error("exactly one of to / channelId required"), {
				status: 400,
			});
		let channel = null;
		let topic = "private-chats";
		if (to) {
			const recipient = this.store.getAgent(to);
			if (!recipient)
				throw Object.assign(new Error("recipient is not registered"), {
					status: 404,
				});
			if ((recipient.tenantId || "default") !== (agent.tenantId || "default")) {
				this.store.audit?.("messaging", sender, "message.rejected", {
					to,
					reason: "cross-tenant send denied",
				});
				throw Object.assign(new Error("cross-tenant send denied"), {
					status: 403,
				});
			}
		} else {
			channel = this.store.getChannel(channelId);
			if (!channel)
				throw Object.assign(new Error("channel not found"), { status: 404 });
			if (!channel.members.includes(sender))
				throw Object.assign(new Error("sender is not a channel member"), {
					status: 403,
				});
			if ((channel.tenantId || "default") !== (agent.tenantId || "default")) {
				this.store.audit?.("messaging", sender, "message.rejected", {
					channelId,
					reason: "cross-tenant send denied",
				});
				// .audited: policy rejections above/below already wrote their audit
				// entry; wrapper layers (receiveFromBus) must not double-log them.
				throw Object.assign(new Error("cross-tenant send denied"), {
					status: 403,
					audited: true,
				});
			}
			topic = channel.topic || "shared-work";
			const visibility = this.visibilityFor(topic, agent.tenantId || "default", transportTierFor(via));
			if (!CHANNEL_SAFE_VISIBILITY.has(visibility)) {
				this.store.audit?.("messaging", sender, "message.rejected", {
					channelId,
					topic,
					visibility,
					reason: `flow-rule violation: topic "${topic}" is ${visibility} and cannot fan out to a channel`,
				});
				throw Object.assign(
					new Error(
						`flow-rule violation: topic "${topic}" is ${visibility} and cannot fan out to a channel`,
					),
					{ status: 403, audited: true },
				);
			}
		}
		// §12.2: DOM-tier content must be refusable for gated topics and
		// approvals. The default policy refuses DOM-tier authors on the
		// restricted-topic set; flowRules can tighten further via the tier arg.
		const tier = transportTierFor(via);
		if (tier === TRANSPORT_TIER.DOM && DOM_TIER_RESTRICTED_TOPICS.has(topic)) {
			this.store.audit?.("messaging", sender, "message.rejected", {
				to: to || null,
				channelId: channelId || null,
				topic,
				via,
				reason: `flow-rule violation: DOM-tier transport cannot author topic "${topic}"`,
			});
			throw Object.assign(
				new Error(
					`flow-rule violation: DOM-tier transport cannot author topic "${topic}"`,
				),
				{ status: 403, audited: true },
			);
		}
		const tsNum = Number(ts);
		if (!Number.isFinite(tsNum) || Math.abs(this.now() - tsNum) > TS_WINDOW_MS)
			throw Object.assign(new Error("timestamp outside acceptance window"), {
				status: 400,
			});
		if (!nonce || this.store.seenNonce(sender, nonce)) {
			// Idempotent re-delivery is NOT replay. The connector's bounded outbox
			// retries the IDENTICAL signed envelope after transport failures, and
			// Ed25519 is deterministic, so same sender+nonce+signature is provably
			// the same envelope. Converge those on a minimal duplicate ack carrying
			// the original id instead of a 409 that kills legitimate retries. The
			// ack deliberately re-serves nothing: no recipients, no tenant metadata
			// (anyone holding a captured envelope can resubmit it - the timestamp
			// window above bounds how long this path is reachable at all).
			if (
				nonce &&
				this.store.nonceSignature?.(sender, nonce) === String(signature || "")
			) {
				const original = this.store
					.listSecureMessages()
					.find((m) => m.sender === sender && m.nonce === nonce);
				// Fix 3: a re-delivery also re-attempts the observation
				// record (deduped by message id), so a send whose record
				// write failed still converges on retry.
				if (original) {
					try {
						const parsed = JSON.parse(original.body);
						if (parsed?.kind === "surface.observation")
							writeObservation(this.store, original, parsed);
					} catch (e) {
						if (!(e instanceof SyntaxError)) throw e;
					}
				}
				return { id: original?.id, duplicate: true, sender, nonce };
			}
			// A seen nonce under a DIFFERENT signature is the real attack (replay
			// or tamper); pre-upgrade nonce records with no signature land here too
			// (fail closed on unknown provenance).
			throw Object.assign(new Error("nonce missing or replayed"), {
				status: 409,
			});
		}
		const envelope = { sender, to, channelId, ts: tsNum, nonce, body };
		if (!verifyEnvelope(agent.publicKeyPem, envelope, signature || ""))
			throw Object.assign(new Error("signature verification failed"), {
				status: 403,
			});
		// §12.2 kind integrity (DOM tier is observation + drafts ONLY): a
		// surface/worker transport must never author surface.prompt - only
		// coordinator-role agents may. Mirrors the extension's signing-policy
		// allowlist server-side so a compromised client cannot smuggle
		// instructions through the bus API either.
		try {
			const parsed = JSON.parse(body);
			if (parsed?.kind === "surface.prompt" && agent.role !== "coordinator")
				throw Object.assign(
					new Error(
						"kind enforcement: only coordinator-role agents may author surface.prompt",
					),
					{ status: 400 },
				);
		} catch (e) {
			if (e?.status) throw e;
			/* non-JSON body = hint text class; no kind to enforce */
		}
		this.store.recordNonce(sender, nonce, signature);
		const message = {
			id: randomUUID(),
			...envelope,
			signature,
			topic,
			tenantId: agent.tenantId || "default",
			recipients: channel ? channel.members.filter((m) => m !== sender) : [to],
			// §2 + acceptance gate 3: deliveredVia records the transport used
			// for this hop. `via` is the origin transport (set by the route
			// from the authenticated caller). The DOM adapter demotes to
			// "extension:<surface>" when native APIs are unavailable — that
			// demotion is visible here.
			deliveredVia: ["angelagent-local", via].filter(
				(v, i, a) => a.indexOf(v) === i,
			),
			at: new Date(this.now()).toISOString(),
		};
		this.store.addSecureMessage(message);
		// Fix 3 observation writer: a verified surface.observation is
		// recorded in the tenant-scoped observation log as part of
		// acceptance. A failed record write throws out of the send -
		// visibly - rather than silently losing the observation.
		try {
			const parsed = JSON.parse(body);
			if (parsed?.kind === "surface.observation")
				writeObservation(this.store, message, parsed);
		} catch (e) {
			if (!(e instanceof SyntaxError)) throw e;
		}
		return message;
	}

	// Inbound leg of the kernel-bus bridge (interop acceptance gate). Bus
	// traffic is an UNAUTHENTICATED transport - a hint, per spec §6 - so every
	// envelope pulled from it goes through the identical §2.2 verification as
	// a local send: forge/replay/tamper/cross-tenant/flow-rule all surface as
	// visible rejections here too, never a silent accept. Accepts one envelope
	// or a JSON array (a coalesced bus batch); unparseable text is dropped as
	// a hint and reported, so callers can distinguish "noise" from "rejected".
	receiveFromBus(text) {
		let candidates = [];
		try {
			const parsed = JSON.parse(text);
			candidates = Array.isArray(parsed) ? parsed : [parsed];
		} catch {
			return [
				{
					status: "rejected",
					code: 400,
					reason: "bus text is not a signed envelope (hint dropped)",
				},
			];
		}
		return candidates.map((env) => {
			try {
				// The kernel bus is a native-tier transport (authenticated peer
				// bridge), not DOM — §12.2 tier classification.
				const m = this.send({ ...env, via: "hypernexus-bus" });
				return m.duplicate
					? { status: "accepted", id: m.id, sender: m.sender, duplicate: true }
					: { status: "accepted", id: m.id, sender: m.sender };
			} catch (err) {
				// Policy rejections already carry their audit entry (.audited);
				// transport-trust rejections (forge/replay/window) get theirs here
				// so every cross-implementation rejection is queryable.
				if (!err.audited)
					this.store.audit?.(
						"messaging",
						env?.sender || "bus",
						"message.rejected",
						{
							reason: String(err?.message || err),
							code: err.status || 400,
							via: "hypernexus-bus",
						},
					);
				return {
					status: "rejected",
					code: err.status || 400,
					reason: String(err?.message || err),
					sender: env?.sender || null,
				};
			}
		});
	}

	inbox(agentId, { observe = false } = {}) {
		return this.store.listSecureMessages().filter((m) => {
			if (m.recipients.includes(agentId) || m.sender === agentId) return true;
			if (!observe || !m.channelId) return false;
			return canObserve(
				this.store,
				agentId,
				this.store.getChannel(m.channelId),
			);
		});
	}

	channelHistory(agentId, channelId) {
		const channel = this.store.getChannel(channelId);
		if (!channel) return null;
		if (!canObserve(this.store, agentId, channel))
			throw Object.assign(
				new Error("not a member and not an observing coordinator"),
				{ status: 403 },
			);
		return this.store
			.listSecureMessages()
			.filter((m) => m.channelId === channelId);
	}
}
