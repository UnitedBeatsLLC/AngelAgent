// AngelAgent backend HTTP server (zero-dependency, Node >= 22).
// Serves the PWA frontend and the REST API. Data file: ANGELAGENT_DB (default backend/data/angelagent.json).
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Store, readBlend } from "./store.js";
import { WsBroker, attachWsBroker } from "./ws.js";
import { flagModel } from "./embedder.js";
import { SqliteStore } from "./sqlite-store.js";
import { WorkspaceConfig, visibleForScope } from "./workspace.js";
import { DEFAULT_FLOW_RULES } from "./tenant.js";
import {
	authStatus,
	requireGatewayAuth,
	rateLimited,
	tenantPinFor,
	tenantRateLimited,
	clientIpOf,
	isLoopback,
} from "./auth.js";
import { MessagingService, generateIdentity } from "./messaging.js";
import { bearerToken } from "./auth.js";
import { saveUploadedFile, readFileMeta, readFileBytes } from "./files.js";
import { randomBytes } from "node:crypto";
import { PushService } from "./push.js";
import { normalizeEmail, requestMagicToken, exchangeMagicToken, sessionPinFor } from "./identity.js";
import { sendMagicLink } from "./mail.js";
import { validateHierarchy, provisionHierarchy } from "./provision.js";
import { billingConfig, billingTerms, createCheckoutSession, createPortalSession, cancelSubscriptionAtPeriodEnd, verifyWebhookSignature, publicBaseUrl, MAX_SEATS } from "./billing.js";
import { PgVectorStore } from "./pgvector.js";
import {
	validateConnector,
	normalizeConnector,
	probeConnector,
} from "./connectors.js";
import { clientForConnector, probeMcp } from "./mcp-client.js";
import { seedDemoTenant, validateTenant } from "./tenant.js";
import { composePrompt } from "./prompts.js";
import { Gateway } from "./gateway.js";
import { AgentRuntime } from "./agent.js";
import { SandboxManager } from "./sandbox.js";
import { KernelClient } from "./kernel.js";
import { VERSION } from "./version.js";
import { TOOL_REGISTRY } from "./tools.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url)); // AngelAgent/
const FRONTEND = join(ROOT, "frontend");
const DB_PATH =
	process.env.ANGELAGENT_DB || join(ROOT, "backend", "data", "angelagent.json");
const store =
	process.env.ANGELAGENT_STORE === "sqlite"
		? new SqliteStore(DB_PATH.replace(/\.json$/, "") + ".sqlite")
		: new Store(DB_PATH);
const gateway = new Gateway(store);
const sandbox = new SandboxManager();
const runtime = new AgentRuntime(store, gateway, sandbox);
const kernel = new KernelClient();
// Named-tenant A2A bridge gate (TODO L121h / owner item 6, RULED Dec 15:
// "open to named tenants (United Beats first) after Gate 1 policy + item 1
// live" - both conditions met). ANGELAGENT_A2A_TENANTS is a comma-separated
// allowlist of tenant ids permitted to cross the HyperNexus bridge. When set,
// ONLY those tenants' agents are bridged (named-tenant mode). When unset, the
// bridge keeps its prior any-transportId behavior so interop proofs and local
// tests are not narrowed; production should set
// ANGELAGENT_A2A_TENANTS=unitedbeats (the first named tenant).
const a2aTenants = new Set(
	String(process.env.ANGELAGENT_A2A_TENANTS || "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean),
);
function a2aBridgeAllowed(tenantId) {
	// Empty allowlist = unrestricted (compat). Non-empty = named tenants only.
	if (a2aTenants.size === 0) return true;
	return a2aTenants.has(tenantId || "default");
}
const workspace = new WorkspaceConfig();
// Gate 1 + Gate 3 wiring (docs/A2A_INTEROP.md §5): registration/coordinator
// claims require an admission token once ANGELAGENT_ADMISSION_TOKEN is set
// (policy distribution is Robert's ruling; the mechanism is fail-closed once
// configured), and flow-rule visibility resolves per tenant so violations are
// rejected visibly at send time.
const messaging = new MessagingService(store, {
	admissionToken: process.env.ANGELAGENT_ADMISSION_TOKEN || null,
	flowRules: (topic, tenantId) => {
		const t = store.getTenant(tenantId);
		const rules = t?.flowRules?.length ? t.flowRules : DEFAULT_FLOW_RULES;
		return rules.find((r) => r.topic === topic)?.visibility || "tenant-visible";
	},
});
const push = new PushService(store);
runtime.push = push;
// Postgres vector memory (opt-in): ANGELAGENT_PG=on (psql CLI transport).
// guestPortFor (TODO L136 wiring): guest-transport calls route to the owning
// tenant's sandbox-session Postgres port; a tenant with no dedicated VM falls
// back to the shared guestPort inside PgVectorStore.
const pg =
	process.env.ANGELAGENT_PG === "on"
		? new PgVectorStore({ guestPortFor: (tenantId) => sandbox.portForTenant(tenantId) })
		: null;
if (pg)
	pg.ensureSchema().catch((err) =>
		console.error("pg schema init failed:", err.message),
	);
await seedDemoTenant(store);

const MIME = {
	".html": "text/html",
	".js": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".webmanifest": "application/manifest+json",
	".svg": "image/svg+xml",
	".png": "image/png",
};
const SECURITY_HEADERS = {
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"x-frame-options": "DENY",
};
// CSP for the SPA surface (P2, 2026-12-08 audit): one external script, no
// inline blocks, one style attribute - so script-src 'self' is real
// containment while style/img/font stay permissive enough for tenant
// branding. Deliberately NOT in SECURITY_HEADERS: /spaces/:id serves user
// HTML with its own `sandbox` CSP and the spread would silently override it.
const SPA_CSP =
	"default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; " +
	"img-src * data:; font-src * data:; connect-src 'self' https: wss:; " +
	"frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const json = (res, code, obj) => {
	res.writeHead(code, {
		"content-type": "application/json",
		...SECURITY_HEADERS,
	});
	res.end(JSON.stringify(obj));
};
const MAX_BODY = 1_000_000; // 1 MB request cap: chat payloads never need more
const body = async (req) => {
	let s = "";
	for await (const c of req) {
		s += c;
		if (s.length > MAX_BODY) {
			const e = new Error("request body too large");
			e.status = 413;
			throw e;
		}
	}
	if (!s) return {};
	try {
		return JSON.parse(s);
	} catch {
		const e = new Error("invalid JSON body");
		e.status = 400;
		throw e;
	}
};
// Raw-body twin of body(): the Stripe webhook signature is computed over
// the exact bytes, so that route must NOT go through the JSON parser.
const rawBody = async (req) => {
	let s = "";
	for await (const c of req) {
		s += c;
		if (s.length > MAX_BODY) {
			const e = new Error("request body too large");
			e.status = 413;
			throw e;
		}
	}
	return s;
};
// GAP-1/GAP-2 (docs/TENANT-BOUNDARY-MATRIX.md): tenant attribution is
// EXPLICIT and, for tenant tokens, PINNED to the credential. There is no
// silent demo fallback - an unparameterized call fails closed (400) instead
// of reading/writing demo data. A tenant token (tenantPinFor) both
// authenticates and pins: ?tenant= may be absent or equal to the pin, never
// different (deny-because-scoped).
const tenantOf = (req) => {
	const id = new URL(req.url, "http://x").searchParams.get("tenant");
	const pin = req.tenantPin || null;
	if (pin) {
		if (id && id !== pin)
			throw Object.assign(
				new Error(`deny-because-scoped: token is scoped to tenant "${pin}"`),
				{ status: 403 },
			);
		return store.getTenant(pin);
	}
	if (!id)
		throw Object.assign(new Error("tenant must be explicit (?tenant=)"), {
			status: 400,
		});
	return store.getTenant(id); // present-but-unknown -> null -> handlers 404
};
// needTenant(): the 404-fulfilling resolver. tenantOf() deliberately returns
// null for a present-but-unknown (or torn-down) tenant and the early platform
// convention was "handlers 404" - but 20 handlers dereferenced t.id straight
// away, turning a missing tenant into a 500 (found by the cross-lane R-3
// contract test: GET /api/audit?tenant=<torn-down> must be a clean 404).
// New and retrofitted handlers resolve through THIS instead.
const needTenant = (req, res) => {
	const t = tenantOf(req);
	if (!t) {
		json(res, 404, { error: "tenant not found" });
		return null;
	}
	return t;
};
// Same contract for body-based creates: body.tenantId > ?tenant= > pin.
const tenantFromBody = (req, b) => {
	const pin = req.tenantPin || null;
	const id =
		b?.tenantId || new URL(req.url, "http://x").searchParams.get("tenant");
	if (pin) {
		if (id && id !== pin)
			throw Object.assign(
				new Error(`deny-because-scoped: token is scoped to tenant "${pin}"`),
				{ status: 403 },
			);
		return store.getTenant(pin);
	}
	if (!id)
		throw Object.assign(
			new Error("tenant must be explicit (body.tenantId or ?tenant=)"),
			{ status: 400 },
		);
	return store.getTenant(id);
};

const server = createServer(async (req, res) => {
	const url = new URL(req.url, "http://x");
	const p = url.pathname;
	// CORS: the UnitedCore owner dashboard (dashboard/index.html, opened from
	// disk, Origin: null) and aicrm call this API cross-origin. Echo the
	// caller's origin rather than `*` so credentialed callers aren't locked
	// out later; auth remains the gateway token.
	const origin = req.headers.origin;
	if (origin) {
		res.setHeader("access-control-allow-origin", origin);
		res.setHeader("vary", "Origin");
		res.setHeader(
			"access-control-allow-methods",
			"GET, POST, PUT, DELETE, OPTIONS",
		);
		res.setHeader(
			"access-control-allow-headers",
			"content-type, authorization",
		);
		res.setHeader("access-control-max-age", "600");
	}
	if (req.method === "OPTIONS") {
		res.writeHead(204, SECURITY_HEADERS);
		res.end();
		return;
	}
	try {
		if (p === "/api/health")
			return json(res, 200, {
				ok: true,
				service: "angelagent",
				version: VERSION,
			});
		if (p === "/api/auth/status") return json(res, 200, authStatus());
		if (p.startsWith("/api/") && rateLimited(req))
			return json(res, 429, { error: "rate limit exceeded" });
		if (p.startsWith("/api/")) {
			// GAP-1: a tenant token authenticates AND pins the caller to its
			// tenant (see tenantOf for the enforcement of the pin). An explicit
			// x-tenant-for declaration pins the same way - a declared scope must
			// agree with ?tenant= (a valid credential never substitutes for
			// authorization). Connector tokens (paired extension installs,
			// A2A_EXTENSION_SPEC §4.2) authenticate AND pin to their pairing
			// tenant through the same machinery.
			const tokenPin = tenantPinFor(req, store.listTenants());
			const connRec = store.getConnectorToken(bearerToken(req));
			// Identity layer: a live auth session is a credential of the
			// same class - it authenticates AND pins, resolved from the
			// session record alone (identity.js sessionPinFor).
			const sessRec =
				tokenPin || connRec ? null : sessionPinFor(store, bearerToken(req));
			const claimed = String(req.headers["x-tenant-for"] || "") || null;
			const credPin =
				tokenPin ||
				(connRec ? connRec.tenantId : null) ||
				(sessRec ? sessRec.tenantId : null);
			if (credPin && claimed && claimed !== credPin)
				return json(res, 403, {
					error: `deny-because-scoped: token is scoped to tenant "${credPin}"`,
				});
			req.tenantPin = credPin || claimed;
			req.connector = connRec || null;
			req.authSession = sessRec || null;
			// /api/connector/claim is authenticated by its one-time code + the
			// loopback-only check INSIDE the route (spec §4.2) - a claimant has
			// no other credential yet. Everything else needs one. R-1 self-serve
			// signup is the same class: /api/tenants/provision is how a NEW
			// customer gets their first credential, so it cannot require one.
			// When ANGELAGENT_ADMISSION_TOKEN is set the route enforces it
			// internally (the admission model claims use in messaging.js).
			if (
				!tokenPin &&
				!connRec &&
				!sessRec &&
				p !== "/api/connector/claim" &&
				// Identity layer: magic + exchange are how a user GETS a
				// credential - pre-credential like provision/claim. The
				// magic route answers generically (no enumeration) and
				// the exchange is capability-keyed by the one-time token.
				!(p === "/api/auth/magic" && req.method === "POST") &&
				!(p === "/api/auth/exchange" && req.method === "POST") &&
				!(p === "/api/tenants/provision" && req.method === "POST") &&
				// Paid signup front door (billing.js): config/checkout are
				// pre-credential like provision; the webhook authenticates by
				// Stripe signature; status/claim are capability-keyed by the
				// checkout session id (the one-time claim mirrors provision).
				!(p === "/api/billing/config" && req.method === "GET") &&
				!(p === "/api/billing/checkout" && req.method === "POST") &&
				!(p === "/api/billing/webhook" && req.method === "POST") &&
				!(p === "/api/billing/status" && req.method === "GET") &&
				!(p === "/api/billing/claim" && req.method === "POST") &&
				!(await requireGatewayAuth(req))
			)
				return json(res, 401, { error: "gateway authentication required" });
			// GAP-3: per-tenant budget (noisy-neighbor control).
			if (tenantRateLimited(req))
				return json(res, 429, {
					error: "per-tenant rate limit exceeded",
				});
		}
		if (p === "/api/flow-rules" && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			return json(res, 200, {
				rules: t.flowRules?.length ? t.flowRules : DEFAULT_FLOW_RULES,
				employeeVisible: true,
			});
		}
		if (p === "/api/flow-rules" && req.method === "PUT") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!t) return json(res, 404, { error: "tenant not found" });
			// A topic's rule may only change after the change is shown to employees.
			if (b.notifyEmployees !== true)
				return json(res, 400, {
					error:
						"flow rule changes must be shown to employees first (notifyEmployees=true)",
				});
			if (!Array.isArray(b.rules) || !b.rules.length)
				return json(res, 400, { error: "rules required" });
			const previous = t.flowRules?.length ? t.flowRules : DEFAULT_FLOW_RULES;
			const updated = store.putTenant({ ...t, flowRules: b.rules });
			store.audit(t.id, b.by || "owner", "flow_rules.updated", {
				topics: b.rules.map((r) => r.topic),
				previousTopics: previous.map((r) => r.topic),
				shownToEmployees: true,
			});
			return json(res, 200, {
				rules: updated.flowRules,
				employeeVisible: true,
			});
		}
		if (p === "/api/tenant" && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const { provider, ...safe } = t;
			return json(res, 200, {
				...safe,
				providerKind: provider?.kind || "mock",
			});
		}
		// A2 whitelabel admin CRUD (docs/ai/planning/SUBAGENT_PLAN.md A2):
		// brand/persona/roles are the tenant's user-facing identity. Every PUT is
		// fail-closed: the merged tenant must pass validateTenant and the exact
		// error list comes back on 400; roles get shape validation on top (a role
		// is a persona string + a tool allowlist). Changes are audited like every
		// other admin mutation (owner-visible per the flow rules).
		const brandMatch = p.match(
			/^\/api\/tenant\/(brand|persona|roles|provider|uiMode)$/,
		);
		if (brandMatch && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			if (brandMatch[1] === "provider") {
				// The stored provider can carry the tenant's own API key
				// (tenant-scoped BYOK). Credentials never leave: report only
				// whether a key is set.
				const { apiKey, ...rest } = t.provider || {};
				return json(res, 200, {
					provider: { ...rest, apiKeySet: Boolean(apiKey) },
				});
			}
			return json(res, 200, { [brandMatch[1]]: t[brandMatch[1]] });
		}
		if (brandMatch && req.method === "PUT") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const b = await body(req);
			const section = brandMatch[1];
			const next = b?.[section] !== undefined ? b[section] : b; // accept {brand:{...}} or the bare object
			if (section === "persona") {
				if (typeof next !== "string" || !next.trim())
					return json(res, 400, {
						error: "persona must be a non-empty string",
						errors: ["tenant.persona must be a non-empty string"],
					});
			} else if (section === "uiMode") {
				// Same fail-closed shape as persona: the whole-tenant
				// validateTenant below double-checks it (both layers, like roles).
				if (typeof next !== "string" || !["parity", "enhanced"].includes(next))
					return json(res, 400, {
						error: 'uiMode must be "parity" or "enhanced"',
						errors: ['tenant.uiMode must be "parity" or "enhanced"'],
					});
			} else if (section === "roles") {
				// Shape gate first so role typos never reach the store; then the
				// whole-tenant validation below still runs for the id/brand/provider
				// invariants (fail closed on BOTH layers).
				const roleErrors = [];
				if (!next || typeof next !== "object" || Array.isArray(next))
					roleErrors.push(
						"tenant.roles must be an object of role -> {persona, tools}",
					);
				else
					for (const [name, r] of Object.entries(next)) {
						if (!r || typeof r !== "object")
							roleErrors.push(`role ${name} must be an object`);
						else {
							if (typeof r.persona !== "string" || !r.persona.trim())
								roleErrors.push(
									`role ${name}: persona must be a non-empty string`,
								);
							if (
								!Array.isArray(r.tools) ||
								r.tools.some((x) => typeof x !== "string")
							)
								roleErrors.push(
									`role ${name}: tools must be an array of strings`,
								);
						}
					}
				if (roleErrors.length)
					return json(res, 400, {
						error: roleErrors.join("; "),
						errors: roleErrors,
					});
			}
			if (section === "provider" && next && typeof next === "object") {
				// Tenant-key round-trip rule: GET redacts the key, so an update
				// that omits apiKey means "keep the stored key"; an explicit
				// empty/null apiKey clears it; a non-empty one replaces it.
				if (next.apiKey === undefined) {
					if (t.provider?.apiKey) next.apiKey = t.provider.apiKey;
					else delete next.apiKey;
				} else if (!next.apiKey) delete next.apiKey;
			}
			const merged = { ...t, [section]: next };
			const errs = validateTenant(merged);
			if (errs.length)
				return json(res, 400, { error: errs.join("; "), errors: errs });
			const updated = store.putTenant(merged);
			store.audit(t.id, b.by || "owner", `tenant.${section}.updated`, {
				section,
			});
			if (section === "provider") {
				const { apiKey, ...rest } = updated.provider || {};
				return json(res, 200, {
					provider: { ...rest, apiKeySet: Boolean(apiKey) },
				});
			}
			return json(res, 200, { [section]: updated[section] });
		}
		if (p === "/api/tenants/provision" && req.method === "POST") {
			const b = await body(req);
			const hierarchy = b.hierarchy || b;
			const errors = validateHierarchy(hierarchy);
			if (errors.length) return json(res, 400, { error: errors.join("; ") });
			// Admission gate (R-1 self-serve): this route is pre-credential by
			// design, so a deployment that wants a CLOSED signup sets
			// ANGELAGENT_ADMISSION_TOKEN and hands it to invited customers — the
			// same admission model claims use (messaging.js). Without it, signup
			// is open. Compare is length-checked + timing-safe like the gateway
			// token compare.
			const admission = process.env.ANGELAGENT_ADMISSION_TOKEN || null;
			if (admission) {
				const provided = String(req.headers["x-admission-token"] || b.admissionToken || "");
				const a = Buffer.from(provided);
				const c = Buffer.from(admission);
				if (a.length !== c.length || !timingSafeEqual(a, c))
					return json(res, 403, {
						error: "admission denied: a valid admission token is required to sign up",
					});
			}
			// Self-serve signup (R-1) makes this endpoint customer-facing, so a
			// duplicate tenantId must never silently re-provision an existing
			// organization — that would mint fresh agent keys over live ones and
			// hand them to whoever asked second. Refuse instead.
			if (store.getTenant(hierarchy.tenantId))
				return json(res, 409, {
					error: `tenant "${hierarchy.tenantId}" already exists — pick another organization id or contact support`,
				});
			const { tenant, agents, prewarm } = provisionHierarchy(
				store,
				messaging,
				hierarchy,
				{
					generateIdentities: b.generateIdentities !== false,
					// The route already validated the caller's admission token
					// above; forward the server's configured token so the
					// registerAgent Gate 1 check passes on the trusted path.
					admissionToken: process.env.ANGELAGENT_ADMISSION_TOKEN || null,
				},
			);
			const { provider, ...safe } = tenant;
			return json(res, 201, {
				tenant: { ...safe, providerKind: provider.kind },
				agents,
				// Runbook pre-flight #3 outcome — surfaced, never silent.
				prewarm,
				warning:
					"Agent private keys are returned once; store them with each agent/layer.",
			});
		}
		// ---- Paid signup (billing.js; owner ruling 2026-12-15 Tier 2 #13) ----
		if (p === "/api/billing/config" && req.method === "GET") {
			const cfg = billingConfig();
			return json(res, 200, { configured: cfg.configured, terms: billingTerms() });
		}
		if (p === "/api/billing/checkout" && req.method === "POST") {
			const cfg = billingConfig();
			if (!cfg.configured)
				return json(res, 503, {
					error: "checkout not configured: paid signup is not armed on this deployment (invite signup remains available)",
				});
			const b = await body(req);
			const hierarchy = b.hierarchy || b;
			const errors = validateHierarchy(hierarchy);
			if (errors.length) return json(res, 400, { error: errors.join("; ") });
			const plan = b.plan === "annual" ? "annual" : b.plan === "monthly" ? "monthly" : null;
			if (!plan) return json(res, 400, { error: "plan required (monthly|annual)" });
			const seats = Number(b.seats);
			if (!Number.isInteger(seats) || seats < 1 || seats > MAX_SEATS)
				return json(res, 400, { error: `seats must be an integer 1..${MAX_SEATS}` });
			if (store.getTenant(hierarchy.tenantId))
				return json(res, 409, {
					error: `tenant "${hierarchy.tenantId}" already exists — pick another organization id or contact support`,
				});
			const pending = {
				id: store.id(),
				sessionId: null,
				hierarchy,
				plan,
				seats,
				state: "awaiting-payment",
				createdAt: new Date().toISOString(),
				provision: null,
			};
			store.putPendingCheckout(pending);
			try {
				const session = await createCheckoutSession(cfg, {
					pendingId: pending.id,
					plan,
					seats,
					baseUrl: publicBaseUrl(req),
					customerEmail: hierarchy.contactEmail || null,
				});
				pending.sessionId = session.id;
				store.putPendingCheckout(pending);
				store.audit(hierarchy.tenantId, "billing", "billing.checkout_created", { plan, seats });
				return json(res, 201, { url: session.url, sessionId: session.id });
			} catch (err) {
				pending.state = "failed";
				pending.error = String(err?.message || err);
				store.putPendingCheckout(pending);
				return json(res, 502, { error: `checkout creation failed: ${pending.error}` });
			}
		}
		if (p === "/api/billing/webhook" && req.method === "POST") {
			const cfg = billingConfig();
			if (!cfg.configured)
				return json(res, 503, { error: "billing not configured" });
			const raw = await rawBody(req);
			const verdict = verifyWebhookSignature(cfg, raw, req.headers["stripe-signature"]);
			if (!verdict.ok) return json(res, 400, { error: verdict.error });
			let event;
			try { event = JSON.parse(raw); } catch { return json(res, 400, { error: "invalid event JSON" }); }
			const obj = event?.data?.object || {};
			const findTenantByBilling = () =>
				store.listTenants().find(
					(t) => t.billing && ((obj.subscription && t.billing.subscriptionId === obj.subscription) || (obj.customer && t.billing.customerId === obj.customer) || (obj.id && t.billing.subscriptionId === obj.id)),
				) || null;
			if (event.type === "checkout.session.completed") {
				const pending = store.getPendingCheckoutBySession(obj.id);
				if (!pending) return json(res, 200, { received: true, note: "unknown session" });
				if (pending.state === "provisioned") return json(res, 200, { received: true, note: "already provisioned" });
				if (obj.payment_status && obj.payment_status !== "paid")
					return json(res, 200, { received: true, note: `payment_status=${obj.payment_status}` });
				const { tenant, agents, prewarm } = provisionHierarchy(store, messaging, pending.hierarchy, {
					generateIdentities: true,
					admissionToken: process.env.ANGELAGENT_ADMISSION_TOKEN || null,
				});
				const billing = {
					customerId: obj.customer || null,
					subscriptionId: obj.subscription || null,
					plan: pending.plan,
					seats: pending.seats,
					status: "trialing",
					trialEnd: new Date(Date.now() + 14 * 86400000).toISOString(),
					sessionId: obj.id,
				};
				// Identity layer auto-bind (Robert, Dec 20, 2026): the
				// email that paid becomes the workspace's account email.
				const billingEmail = obj.customer_details?.email || obj.customer_email || null;
				store.putTenant({ ...tenant, billing, ...(billingEmail ? { billingEmail } : {}) });
				if (billingEmail) store.bindAccount(normalizeEmail(billingEmail), tenant.id);
				pending.state = "provisioned";
				pending.provision = { tenantId: tenant.id, agents, prewarm };
				store.putPendingCheckout(pending);
				store.audit(tenant.id, "billing", "billing.provisioned", { plan: pending.plan, seats: pending.seats, sessionId: obj.id });
				return json(res, 200, { received: true, provisioned: tenant.id });
			}
			if (event.type === "checkout.session.expired") {
				const pending = store.getPendingCheckoutBySession(obj.id);
				if (pending && pending.state === "awaiting-payment") {
					pending.state = "expired";
					store.putPendingCheckout(pending);
				}
				return json(res, 200, { received: true });
			}
			if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
				const t = findTenantByBilling();
				if (t && t.billing) {
					const next = { ...t.billing };
					if (obj.id) next.subscriptionId = obj.id;
					if (obj.customer) next.customerId = obj.customer;
					next.status = event.type === "customer.subscription.deleted" ? "canceled" : (obj.status || next.status);
					if (obj.cancel_at_period_end) next.status = "canceling";
					if (obj.trial_end) next.trialEnd = new Date(obj.trial_end * 1000).toISOString();
					if (obj.current_period_end) next.currentPeriodEnd = new Date(obj.current_period_end * 1000).toISOString();
					store.putTenant({ ...t, billing: next });
					store.audit(t.id, "billing", "billing.subscription_event", { type: event.type, status: next.status });
				}
				return json(res, 200, { received: true });
			}
			if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
				const t = findTenantByBilling();
				if (t && t.billing) {
					const status = event.type === "invoice.paid" ? (t.billing.status === "canceling" ? "canceling" : "active") : "past_due";
					store.putTenant({ ...t, billing: { ...t.billing, status } });
					store.audit(t.id, "billing", "billing.invoice_event", { type: event.type, status });
				}
				return json(res, 200, { received: true });
			}
			return json(res, 200, { received: true, note: "unhandled type" });
		}
		if (p === "/api/billing/status" && req.method === "GET") {
			const sessionId = new URL(req.url, "http://x").searchParams.get("session");
			const pending = sessionId ? store.getPendingCheckoutBySession(sessionId) : null;
			if (!pending) return json(res, 404, { error: "unknown checkout session" });
			return json(res, 200, {
				state: pending.state,
				tenantId: pending.state === "provisioned" ? pending.provision?.tenantId || null : null,
			});
		}
		if (p === "/api/billing/claim" && req.method === "POST") {
			const b = await body(req);
			const pending = b.session ? store.getPendingCheckoutBySession(b.session) : null;
			if (!pending) return json(res, 404, { error: "unknown checkout session" });
			if (pending.state !== "provisioned" || !pending.provision)
				return json(res, 409, { error: `checkout is ${pending.state}; nothing to claim` });
			const t = store.getTenant(pending.provision.tenantId);
			const { provider, ...safe } = t || {};
			const out = {
				tenant: t ? { ...safe, providerKind: provider?.kind || "mock" } : null,
				agents: pending.provision.agents,
				prewarm: pending.provision.prewarm,
				warning: "Agent private keys are returned once; store them with each agent/layer.",
			};
			// One-time: the keys leave the server record with this response.
			pending.provision = null;
			pending.claimedAt = new Date().toISOString();
			store.putPendingCheckout(pending);
			store.audit(out.tenant?.id || pending.hierarchy.tenantId, "billing", "billing.claimed", {});
			return json(res, 200, out);
		}
		// ---- identity layer (identity.js; Robert, Dec 20, 2026) ----
		// Magic: ALWAYS the same generic 200, whether or not the email
		// has a workspace (no enumeration). Side effects (token + mail)
		// happen only for a bound account.
		if (p === "/api/auth/magic" && req.method === "POST") {
			const b = await body(req);
			const email = normalizeEmail(b.email);
			try {
				const r = requestMagicToken(store, email);
				if (r && r.raw) {
					const base = String(process.env.ANGELAGENT_PUBLIC_URL || publicBaseUrl(req)).replace(/\/$/, "");
					await sendMagicLink(email, `${base}/#ml=${r.raw}`);
					store.audit(r.account.tenantId, "identity", "identity.magic_sent", { email });
				} else if (r && r.rateLimited) {
					store.audit(r.account.tenantId, "identity", "identity.magic_rate_limited", { email });
				}
			} catch (e) {
				console.error("magic link send failed:", e?.message || e);
			}
			return json(res, 200, { ok: true, message: "If that email has a workspace, a sign-in link is on its way." });
		}
		if (p === "/api/auth/exchange" && req.method === "POST") {
			const b = await body(req);
			const sess = exchangeMagicToken(store, b.token);
			if (!sess)
				return json(res, 401, { error: "that sign-in link is invalid, expired, or already used" });
			store.audit(sess.tenantId, "identity", "identity.session_created", { email: sess.email });
			return json(res, 200, {
				sessionToken: sess.id,
				tenantId: sess.tenantId,
				email: sess.email,
				expiresAt: new Date(sess.expiresAtMs).toISOString(),
			});
		}
		if (p === "/api/auth/me" && req.method === "GET") {
			if (req.authSession)
				return json(res, 200, {
					via: "session",
					email: req.authSession.email,
					tenantId: req.authSession.tenantId,
					expiresAt: new Date(req.authSession.expiresAtMs).toISOString(),
				});
			const t = tenantOf(req);
			if (t) return json(res, 200, { via: "token", tenantId: t.id });
			return json(res, 401, { error: "not signed in" });
		}
		if (p === "/api/auth/signout" && req.method === "POST") {
			if (req.authSession) {
				store.revokeAuthSession(req.authSession.id);
				store.audit(req.authSession.tenantId, "identity", "identity.session_revoked", { self: true });
				return json(res, 200, { revoked: true });
			}
			return json(res, 200, { revoked: false, note: "token credentials end by removing the token from the browser" });
		}
		if (p === "/api/auth/sessions" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(res, 200, {
				sessions: store.listAuthSessions(t.id).map((x) => ({
					id: x.id,
					email: x.email,
					createdAt: x.createdAtMs,
					lastSeenAt: x.lastSeenAt,
					expiresAt: x.expiresAtMs,
					revoked: !!x.revoked,
					current: req.authSession?.id === x.id,
				})),
			});
		}
		const sessDel = p.match(/^\/api\/auth\/sessions\/([\w-]+)$/);
		if (sessDel && req.method === "DELETE") {
			const t = needTenant(req, res);
			if (!t) return;
			const target = store.listAuthSessions(t.id).find((x) => x.id === sessDel[1]);
			if (!target) return json(res, 404, { error: "session not found" });
			store.revokeAuthSession(target.id);
			store.audit(t.id, "identity", "identity.session_revoked", { sessionId: target.id });
			return json(res, 200, { revoked: true, id: target.id });
		}
		// Owner-only v1 binding control: the signed-in workspace sets
		// (or replaces) its one account email. An email bound to a
		// DIFFERENT workspace is a 409, never a silent move.
		if (p === "/api/tenant/account-email" && req.method === "PUT") {
			const t = needTenant(req, res);
			if (!t) return;
			const b = await body(req);
			const email = normalizeEmail(b.email);
			if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
				return json(res, 400, { error: "a valid email is required" });
			const existing = store.getAccount(email);
			if (existing && existing.tenantId !== t.id)
				return json(res, 409, { error: "that email is bound to another workspace" });
			store.bindAccount(email, t.id);
			store.putTenant({ ...t, accountEmail: email });
			store.audit(t.id, "identity", "identity.account_bound", { email });
			return json(res, 200, { email, tenantId: t.id });
		}
		if (p === "/api/billing/signin-token" && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			// Backfill (Dec 18 2026): tenants provisioned before sign-in
			// tokens were minted at provisioning get theirs lazily here.
			// tenantOf pins a tenant-token caller to its OWN tenant, so a
			// caller can only ever read or mint its own token; the operator
			// (gateway token) reads the tenant it pinned or declared.
			if (!t.apiToken) {
				t.apiToken = randomBytes(24).toString("base64url");
				store.putTenant(t);
				store.audit(t.id, "billing", "billing.signin_token_minted", {});
			}
			return json(res, 200, { signinToken: t.apiToken });
		}
		if (p === "/api/billing/subscription" && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			return json(res, 200, { billing: t.billing || null, terms: billingTerms() });
		}
		if (p === "/api/billing/portal" && req.method === "POST") {
			const cfg = billingConfig();
			if (!cfg.configured) return json(res, 503, { error: "billing not configured" });
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			if (!t.billing?.customerId) return json(res, 404, { error: "no billing customer for this tenant" });
			const session = await createPortalSession(cfg, { customerId: t.billing.customerId, baseUrl: publicBaseUrl(req) });
			return json(res, 200, { url: session.url });
		}
		if (p === "/api/billing/cancel" && req.method === "POST") {
			const cfg = billingConfig();
			if (!cfg.configured) return json(res, 503, { error: "billing not configured" });
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			if (!t.billing?.subscriptionId) return json(res, 404, { error: "no subscription for this tenant" });
			const sub = await cancelSubscriptionAtPeriodEnd(cfg, t.billing.subscriptionId);
			const next = { ...t.billing, status: "canceling" };
			if (sub?.current_period_end) next.currentPeriodEnd = new Date(sub.current_period_end * 1000).toISOString();
			store.putTenant({ ...t, billing: next });
			store.audit(t.id, "billing", "billing.cancel_requested", { atPeriodEnd: true });
			return json(res, 200, { billing: next });
		}
		if (p === "/api/tenants" && req.method === "POST") {
			const t = await body(req);
			const errs = validateTenant(t);
			if (errs.length) return json(res, 400, { error: errs.join("; ") });
			return json(
				res,
				201,
				store.putTenant({ createdAt: new Date().toISOString(), ...t }),
			);
		}
		// Tenant inventory for the Admin console's teardown surface (R-3) and
		// the same discretion rule as every aggregate: a pinned tenant credential
		// sees ONLY its own row; the unscoped operator sees all. Safe fields only
		// - apiToken/provider config/roles stay out of this payload entirely.
		if (p === "/api/tenants" && req.method === "GET") {
			const rows = store
				.listTenants()
				.filter((t) => !req.tenantPin || t.id === req.tenantPin)
				.map((t) => ({
					id: t.id,
					name: t.name || null,
					displayName: t.brand?.displayName || t.name || t.id,
					providerKind: t.provider?.kind || "mock",
					createdAt: t.createdAt || null,
					counts: {
						sessions: store.listSessions(t.id).length,
						agents: store.listAgents().filter((a) => a.tenantId === t.id).length,
						facts: store.getFacts(t.id).length,
					},
				}));
			return json(res, 200, { tenants: rows });
		}
		// Tenant teardown (ONBOARDING.md finding R-3): the exit path a customer
		// can request. Irreversible, so it fails closed on every axis:
		//   - a pinned tenant credential may only tear down ITS OWN tenant
		//     (GAP-1 semantics: deny-because-scoped, same wording as the gate);
		//   - an unscoped gateway-auth caller is the operator (the only role that
		//     may remove any tenant);
		//   - confirm must equal the tenant id exactly (the approval-gate
		//     exact-match discipline - a stray DELETE or a half-typed id in a
		//     script cannot destroy a customer);
		//   - the purge itself is one cascade in Store (both backends), and the
		//     audit tombstone is written even though every content row goes.
		// Two transports, ONE guarded handler (cross-lane merge 2026-12-07: this
		// lane shipped DELETE /api/tenants/:id, the parallel lane's tests and
		// clients use POST /api/tenants/teardown with a JSON body - keeping both
		// as alternates costs nothing and every guard applies to each):
		//   DELETE /api/tenants/:id?confirm=<id>
		//   POST   /api/tenants/teardown { tenantId, confirm }
		const tenantDelMatch = p.match(/^\/api\/tenants\/([a-z0-9-]+)$/);
		const tenantTeardownPost =
			p === "/api/tenants/teardown" && req.method === "POST";
		if ((tenantDelMatch && req.method === "DELETE") || tenantTeardownPost) {
			const b = await body(req);
			const tenantId = tenantTeardownPost
				? String(b.tenantId || "")
				: tenantDelMatch
					? tenantDelMatch[1]
					: ""; // unreachable: the gate above requires one of the two shapes
			// R-3 contract pin (cross-lane union 2026-12-07): missing id is its
			// own 400 BEFORE the confirm gate ("" would otherwise pass an empty
			// confirm and fall through to a confusing 404).
			if (!tenantId) return json(res, 400, { error: "tenantId required" });
			// A paired extension's connector token also pins to its tenant, but its
			// capability is observation/prompt - never tenant admin. Teardown is a
			// human/operator action; connector credentials are refused outright.
			if (req.connector)
				return json(res, 403, {
					error:
						"deny-because-scoped: connector tokens cannot perform tenant teardown",
				});
			if (req.tenantPin && req.tenantPin !== tenantId)
				return json(res, 403, {
					error: `deny-because-scoped: token is scoped to tenant "${req.tenantPin}"`,
				});
			const confirm = tenantTeardownPost
				? b.confirm
				: (url.searchParams.get("confirm") ?? b.confirm);
			if (confirm !== tenantId)
				return json(res, 400, {
					error:
						"teardown requires confirmation: send confirm=<tenantId> (exact match)",
				});
			const existing = store.getTenant(tenantId);
			if (!existing) return json(res, 404, { error: "tenant not found" });
			// The registry never empties (R-3 contract pin): the LAST tenant is
			// refused — one stray or scripted cascade must not reduce the
			// deployment to zero tenants.
			if (store.listTenants().length <= 1)
				return json(res, 409, {
					error:
						"refusing to tear down the last tenant — the registry never empties",
				});
			const actor = b.by || (req.tenantPin ? "tenant-owner" : "operator");
			const purged = store.deleteTenantCascade(tenantId, actor);
			// Workspace config tree is on-disk, outside the store: best-effort with
			// an honest report (removeTenant is escape-guarded and nulls when the
			// tree never existed).
			let workspaceRemoved = null;
			try {
				workspaceRemoved = workspace.removeTenant(tenantId);
			} catch (err) {
				workspaceRemoved = `error: ${String(err?.message || err)}`;
			}
			return json(res, 200, {
				deleted: true,
				tornDown: true,
				tenantId,
				name: existing.name || null,
				purged,
				workspaceRemoved,
				note:
					"Agent private keys were never stored server-side; sandbox sessions are user-scoped (not tenant-scoped) and are not removed by teardown.",
			});
		}
		if (p === "/api/prompt" && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			let workspaceFiles = {};
			try {
				workspaceFiles = workspace.promptFiles(t.id);
			} catch {
				/* config IO must not break prompts */
			}
			return json(
				res,
				200,
				composePrompt({
					tenant: t,
					role: url.searchParams.get("role") || "owner",
					workspaceFiles,
				}),
			);
		}
		if (p === "/api/workspace/files" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(res, 200, workspace.listFiles(t.id));
		}
		const wsFileMatch = p.match(/^\/api\/workspace\/file\/(.+)$/);
		if (wsFileMatch && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			try {
				const content = workspace.readFile(
					t.id,
					decodeURIComponent(wsFileMatch[1]),
				);
				return content === null
					? json(res, 404, { error: "file not found" })
					: json(res, 200, {
							name: decodeURIComponent(wsFileMatch[1]),
							content,
						});
			} catch (err) {
				return json(res, 400, { error: String(err?.message || err) });
			}
		}
		if (wsFileMatch && req.method === "PUT") {
			const t = needTenant(req, res);
			if (!t) return;
			const b = await body(req);
			try {
				return json(
					res,
					200,
					workspace.writeFile(
						t.id,
						decodeURIComponent(wsFileMatch[1]),
						b.content || "",
					),
				);
			} catch (err) {
				return json(res, 400, { error: String(err?.message || err) });
			}
		}
		if (p === "/api/workspace/manifest" && req.method === "GET") {
			const t = tenantOf(req);
			// Unknown tenants are a clean 404 here like every sibling handler —
			// without this guard t.id throws and the request 500s (GAP-5, found by
			// backend/test/tenant-isolation.test.js).
			if (!t) return json(res, 404, { error: "tenant not found" });
			const m = workspace.readManifest(t.id);
			const scope = url.searchParams.get("scope");
			return json(
				res,
				200,
				scope
					? {
							scope,
							skills: visibleForScope(m, "skills", scope),
							tools: visibleForScope(m, "tools", scope),
						}
					: m,
			);
		}
		if (p === "/api/workspace/manifest" && req.method === "PUT") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" }); // GAP-5 guard (see GET)
			const b = await body(req);
			try {
				return json(res, 200, workspace.writeManifest(t.id, b));
			} catch (err) {
				return json(res, 400, { error: String(err?.message || err) });
			}
		}
		// ---- connector pairing (A2A_EXTENSION_SPEC §4.2) -----------------------
		// Two-step pairing with hard boundaries: the CODE is minted by an
		// operator holding the gateway token and never travels over the
		// network; the CLAIM is loopback-only, consumes the code exactly once,
		// and returns a per-install connector token that PINS the extension to
		// one tenant (the GAP-1 pin model reuses the request gate).
		if (p === "/api/connector/pair" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const code = randomBytes(9).toString("base64url"); // 12 chars, unguessable
			const rec = {
				code,
				tenantId: t.id,
				label: String(b.label || "extension").slice(0, 60),
				createdAt: new Date().toISOString(),
				expiresAt: Date.now() + 10 * 60 * 1000, // 10 minutes, single use
			};
			store.putPairing(rec);
			// The code itself is a bearer credential - audit the mint WITHOUT it.
			store.audit(t.id, "operator", "connector.pairing_minted", {
				label: rec.label,
				expiresAt: rec.expiresAt,
			});
			return json(res, 201, {
				code,
				expiresAt: rec.expiresAt,
				hint: "Enter this code in the extension within 10 minutes. It can be claimed once, from this machine only.",
			});
		}
		if (p === "/api/connector/claim" && req.method === "POST") {
			// Spec §4.2: no pairing over the network - loopback only.
			// P1 AUDIT FIX (2026-12-08): checking ONLY req.socket.remoteAddress
			// was silently defeated in production - nginx on the host proxies to
			// 127.0.0.1:4173, so every PROXIED request (including remote
			// claimants) looked loopback and reached code validation. The true
			// caller comes from the proxy-aware resolution in clientIpOf; BOTH
			// the peer and the real client must be loopback, so direct remote
			// connections cannot spoof their way past with forged headers.
			const { peer, ip } = clientIpOf(req);
			if (!isLoopback(peer) || !isLoopback(ip))
				return json(res, 403, {
					error: "deny-because-scoped: pairing is loopback-only",
				});
			const b = await body(req);
			const rec = store.takePairing(String(b.code || "")); // one-time
			if (!rec)
				return json(res, 404, {
					error: "pairing code not found or already claimed",
				});
			if (Date.now() > rec.expiresAt)
				return json(res, 410, { error: "pairing code expired" });
			if (!b.agentId || !b.publicKeyPem)
				return json(res, 400, {
					error: "agentId and publicKeyPem required",
				});
			// §12.3 #4 - extension supply chain: one compromised update converts
			// every install into a signing oracle, so the registry records the
			// build and refuses known-bad versions (operator-set denylist).
			const extVersion = String(b.extensionVersion || "unknown");
			const denylist = String(process.env.ANGELAGENT_EXT_DENYLIST || "")
				.split(",")
				.map((v) => v.trim())
				.filter(Boolean);
			if (denylist.includes(extVersion))
				return json(res, 403, {
					error: `supply chain: extension build ${extVersion} is denylisted`,
				});
			// §12.3 #3 - pairing-code phishing: a relayed code must not bind to an
			// attacker registry unseen. Both sides now carry a fingerprint the
			// OPERATOR compares out of band: the extension displays its own (derived
			// from its public key) and this response carries the registry's (derived
			// from the registered identity). Mismatch = do not proceed.
			const crypto = await import("node:crypto");
			const registryFingerprint = crypto
				.createHash("sha256")
				.update(`${rec.tenantId}|${b.agentId}|${b.publicKeyPem}`)
				.digest("hex")
				.slice(0, 16);
			const extensionFingerprint = crypto
				.createHash("sha256")
				.update(String(b.publicKeyPem))
				.digest("hex")
				.slice(0, 16);
			const agent = messaging.registerAgent({
				id: b.agentId,
				platform: "web-extension",
				role: "worker",
				// same attribution contract as provisioning: the pairing tenant owns
				// this install's identity on the bus (the connector token pins to
				// rec.tenantId - the agent record must agree or the messaging
				// plane's cross-tenant checks see "default" and allow anything)
				tenantId: rec.tenantId,
				publicKeyPem: b.publicKeyPem,
				transportId: `ext:${b.agentId}`,
				// ISOLATION: same omission as the provisioning path — the pairing
				// record knows the tenant; without pinning it here the extension
				// agent lands in "default" and escapes cross-tenant gating.
				tenantId: rec.tenantId,
			});
			const token = randomBytes(24).toString("base64url");
			store.putConnectorToken({
				token,
				tenantId: rec.tenantId,
				agentId: agent.id,
				transportId: `ext:${agent.id}`,
				label: rec.label,
				// §12.3 #5 multi-account collision: the install is bound to ONE
				// site account. Null = unbound (pinned on first use, below).
				accountBinding: b.accountKey
					? String(b.accountKey).slice(0, 120)
					: null,
				createdAt: new Date().toISOString(),
			});
			store.audit(rec.tenantId, agent.id, "connector.paired", {
				agentId: agent.id,
				transportId: `ext:${agent.id}`,
				label: rec.label,
				extensionVersion: extVersion,
				registryFingerprint,
				extensionFingerprint,
			});
			return json(res, 201, {
				token,
				agentId: agent.id,
				transportId: `ext:${agent.id}`,
				tenantId: rec.tenantId,
				// mutual fingerprint confirmation (§12.3 #3): the operator compares
				// these two out of band before trusting the binding.
				registryFingerprint,
				extensionFingerprint,
				// §12.3 #5: echo the account binding so the operator sees exactly
				// which account this install can act for (null = binds on first use).
				accountBinding: b.accountKey ? String(b.accountKey).slice(0, 120) : null,
				scope: "session input/output only (A2A_INTEROP governing scope)",
			});
		}
		if (p === "/api/connector/unpair" && req.method === "POST") {
			// Revocation uses the connector's OWN token (or platform auth): an
			// install can kill itself; an operator can kill any install.
			const revoked = store.revokeConnectorToken(bearerToken(req));
			if (!revoked)
				return json(res, 404, { error: "connector token not found" });
			store.audit("messaging", "connector", "connector.unpaired", {});
			return json(res, 200, { revoked: true });
		}
		if (p === "/api/connectors" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(res, 200, store.listConnectors(t.id));
		}
		if (p === "/api/connectors" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			const errors = validateConnector(b);
			if (errors.length) return json(res, 400, { error: errors.join("; ") });
			const c = store.putConnector(normalizeConnector(t.id, b));
			store.audit(t.id, "api", "connector.registered", {
				name: c.name,
				kind: c.kind,
			});
			return json(res, 201, c);
		}
		const connMatch = p.match(
			/^\/api\/connectors\/([\w-]+)(\/(test|tools|call))?$/,
		);
		if (connMatch && req.method === "DELETE" && !connMatch[2]) {
			const t = needTenant(req, res);
			if (!t) return;
			return store.deleteConnector(t.id, connMatch[1])
				? json(res, 200, { deleted: connMatch[1] })
				: json(res, 404, { error: "connector not found" });
		}
		if (connMatch && connMatch[3] === "test" && req.method === "POST") {
			const t = needTenant(req, res);
			if (!t) return;
			const c = store.getConnector(t.id, connMatch[1]);
			if (!c) return json(res, 404, { error: "connector not found" });
			// MCP connectors get a real handshake probe (initialize + tools/list);
			// generic 'mcp' connectors keep the plain HTTP reachability probe
			// (backward compatible — only the explicit mcp-* kinds speak MCP here).
			const probe =
				c.kind === "mcp-stdio" || c.kind === "mcp-http"
					? await probeMcp(c)
					: await probeConnector(c);
			const updated = store.putConnector({ ...c, lastProbe: probe });
			store.audit(t.id, "api", "connector.probed", {
				name: c.name,
				ok: probe.ok,
			});
			return json(res, 200, updated);
		}
		if (connMatch && connMatch[3] === "tools" && req.method === "GET") {
			// Live tools/list through a fresh handshake: the registry stays pure
			// data while the tool inventory always reflects the running server.
			const t = needTenant(req, res);
			if (!t) return;
			const c = store.getConnector(t.id, connMatch[1]);
			if (!c) return json(res, 404, { error: "connector not found" });
			const client = clientForConnector(c);
			try {
				await client.connect();
				return json(res, 200, {
					connector: c.name,
					tools: await client.listTools(),
				});
			} catch (err) {
				return json(res, 502, { error: String(err?.message || err) });
			} finally {
				client.close();
			}
		}
		if (connMatch && connMatch[3] === "call" && req.method === "POST") {
			// Owner-driven tool call: the human clicking Call IS the approval.
			// Agent-initiated calls stay behind the approval-intent machinery
			// (this route is the owner console's direct, deliberate action).
			const t = needTenant(req, res);
			if (!t) return;
			const c = store.getConnector(t.id, connMatch[1]);
			if (!c) return json(res, 404, { error: "connector not found" });
			const b = await body(req);
			if (!b.tool || typeof b.tool !== "string")
				return json(res, 400, { error: "tool required" });
			const client = clientForConnector(c);
			try {
				await client.connect();
				const result = await client.callTool(b.tool, b.arguments || {});
				store.audit(t.id, "api", "connector.tool_called", {
					name: c.name,
					tool: b.tool,
					ok: !result?.isError,
				});
				return json(res, 200, { connector: c.name, tool: b.tool, result });
			} catch (err) {
				store.audit(t.id, "api", "connector.tool_called", {
					name: c.name,
					tool: b.tool,
					ok: false,
				});
				return json(res, 502, { error: String(err?.message || err) });
			} finally {
				client.close();
			}
		}
		// ---- R-5 work accounts: the section 12.3 service-account-address capture ----
		// A work account is a sanctioned automation's service-account address
		// (Yvonne/Frank-style spans: intake + billing + scheduling). The registry
		// is the capture surface the rehearsal recorded missing; sessions mint
		// against these records only (unknown addresses fail closed).
		if (p === "/api/work-accounts" && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			return json(res, 200, {
				accounts: store.listWorkAccounts(t.id),
				sessions: store.listWorkSessions(t.id),
			});
		}
		if (p === "/api/work-accounts" && req.method === "POST") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const b = await body(req);
			const address = String(b.address || "").trim();
			if (!address || address.length > 160)
				return json(res, 400, {
					error: "address required (the service-account address, <= 160 chars)",
				});
			if (store.getWorkAccount(t.id, address))
				return json(res, 409, {
					error: `work account "${address}" already captured for this tenant`,
				});
			const rec = store.putWorkAccount({
				tenantId: t.id,
				address,
				span: String(b.span || "").slice(0, 120),
				agentId: b.agentId ? String(b.agentId).slice(0, 120) : null,
				createdAt: new Date().toISOString(),
			});
			store.audit(t.id, b.by || "owner", "workaccount.captured", {
				address: rec.address,
				span: rec.span,
			});
			return json(res, 201, { workAccount: rec });
		}
		if (p === "/api/work-accounts" && req.method === "DELETE") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const address = String(url.searchParams.get("address") || "").trim();
			if (!address) return json(res, 400, { error: "address required" });
			if (!store.deleteWorkAccount(t.id, address))
				return json(res, 404, { error: `work account "${address}" not found` });
			store.audit(t.id, "owner", "workaccount.removed", { address });
			return json(res, 200, { removed: true, address });
		}
		// Work-account session mint (the endpoint the runbook named
		// POST /api/session). A sanctioned automation mints a session AS its
		// captured work account. Section 12.3 #5 semantics ride along: a paired
		// connector's accountBinding must match the address, and an unbound
		// connector pins on first use (the account rides in the binding so it
		// cannot be forged without voiding the token).
		if (p === "/api/session" && req.method === "POST") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const b = await body(req);
			const address = String(b.address || "").trim();
			if (!address) return json(res, 400, { error: "address required" });
			const acct = store.getWorkAccount(t.id, address);
			if (!acct)
				return json(res, 404, {
					error: `work account "${address}" is not captured for this tenant — capture it first (fail closed)`,
				});
			// Section 12.3 #5: the binding decides who may act AS this account.
			const conn = req.connector || null;
			if (conn) {
				const bound = conn.accountBinding ?? null;
				if (bound && bound.toLowerCase() !== address.toLowerCase())
					return json(res, 403, {
						error: `account binding mismatch: install is bound to "${bound}" (re-pair required)`,
					});
				if (!bound) {
					// Pin on first use (same semantic as the send path).
					store.putConnectorToken({ ...conn, accountBinding: address });
				}
			}
			const ttlHours = Math.min(72, Math.max(1, Number(b.ttlHours) || 12));
			const now = new Date();
			const session = store.putWorkSession({
				id: crypto.randomUUID(),
				tenantId: t.id,
				address: acct.address,
				agentId: b.agentId ? String(b.agentId).slice(0, 120) : (conn ? conn.agentId : null),
				via: conn ? "connector-token" : "gateway",
				mintedAt: now.toISOString(),
				expiresAt: new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString(),
			});
			store.audit(t.id, b.by || "automation", "session.minted", {
				sessionId: session.id,
				address: session.address,
				agentId: session.agentId,
				via: session.via,
			});
			return json(res, 201, { session });
		}
		// ---- R-6: the section 12.3 existing-stakeholder import ----
		// Reconciles a business's EXISTING circle of stakeholders (clients,
		// partners, contacts from their prior CRM) into the tenant at onboarding.
		// Accepts either structured items[] or a raw CSV text blob (name,email,
		// phone,role per line; a "name" header row is skipped). Re-imports
		// RECONCILE by dedupe key (email, else name+phone) instead of duplicating,
		// so the import step is safe to re-run.
		if (p === "/api/stakeholders" && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			return json(res, 200, { stakeholders: store.listStakeholders(t.id) });
		}
		if (p === "/api/stakeholders/import" && req.method === "POST") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const b = await body(req);
			// Normalize the input: items[] rows or a CSV text blob.
			let rows = Array.isArray(b.items) ? b.items : [];
			if (typeof b.text === "string" && b.text.trim()) {
				const lines = b.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
				rows = rows.concat(lines.map((line, i) => {
					const cells = line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
					// Skip an optional header row.
					if (i === 0 && cells[0] && cells[0].toLowerCase() === "name") return null;
					return { name: cells[0] || "", email: cells[1] || "", phone: cells[2] || "", role: cells[3] || "" };
				}).filter(Boolean));
			}
			const limit = 500;
			if (!rows.length) return json(res, 400, { error: "nothing to import: provide items[] or a text CSV blob" });
			if (rows.length > limit) return json(res, 400, { error: `import refused: ${rows.length} rows exceeds the ${limit}-row cap per request` });
			const out = { added: 0, reconciled: 0, rejected: 0, rejectedRows: [] };
			for (let i = 0; i < rows.length; i++) {
				const r = rows[i] || {};
				const name = String(r.name || "").trim().slice(0, 160);
				if (!name) { out.rejected++; if (out.rejectedRows.length < 5) out.rejectedRows.push({ row: i + 1, reason: "name required" }); continue; }
				const email = String(r.email || "").trim().slice(0, 160);
				const phone = String(r.phone || "").trim().slice(0, 60);
				const role = String(r.role || "").trim().slice(0, 120);
				const existing = store.findStakeholder(t.id, email, name, phone);
				if (existing) {
					// Reconcile: fill in any newly-provided fields; count it.
					store.putStakeholder({ ...existing, name, email: email || existing.email, phone: phone || existing.phone, role: role || existing.role, reconciledAt: new Date().toISOString(), reconcileCount: (existing.reconcileCount || 0) + 1 });
					out.reconciled++;
				} else {
					store.putStakeholder({ id: crypto.randomUUID(), tenantId: t.id, name, email, phone, role, source: String(b.source || "").slice(0, 80), createdAt: new Date().toISOString() });
					out.added++;
				}
			}
			store.audit(t.id, b.by || "owner", "stakeholder.imported", { added: out.added, reconciled: out.reconciled, rejected: out.rejected, source: String(b.source || "").slice(0, 80) });
			return json(res, 201, out);
		}
		if (p === "/api/stakeholders" && req.method === "DELETE") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const id = String(url.searchParams.get("id") || "").trim();
			if (!id) return json(res, 400, { error: "id required" });
			const rec = store.getStakeholder(id);
			if (!rec || rec.tenantId !== t.id) return json(res, 404, { error: "stakeholder not found" });
			store.deleteStakeholder(id);
			store.audit(t.id, "owner", "stakeholder.removed", { id, name: rec.name });
			return json(res, 200, { removed: true, id });
		}
		if (p === "/api/tools") return json(res, 200, { tools: TOOL_REGISTRY });
		// ---- secure agent messaging (docs/MESSAGING.md) ----
		if (p === "/api/agents/register" && req.method === "POST") {
			const b = await body(req);
			try {
				const generated = b.generateKey ? generateIdentity() : null;
				// MERGED HARDENING (v0.43.26) - two lanes fixed this route
				// independently and the union of both is the right contract:
				//   1. GAP-1 pin discipline (this lane): a pinned tenant credential
				//      may only register agents INTO its own tenant - a body claim
				//      of a different tenant is deny-because-scoped 403 (the
				//      cross-tenant check would otherwise see matching tenantIds
				//      and let a tenant join another tenant's messaging plane).
				//   2. No silent "default" filing (other lane, v0.43.17): the body
				//      tenantId only wins for UNSCOPED (operator) callers; otherwise
				//      the explicit request context (pin / ?tenant= via tenantOf)
				//      supplies it, and with neither this FAILS CLOSED (400).
				// The one production caller (the frontend device form) already
				// sends ?tenant= via api().
				if (req.tenantPin && b.tenantId && b.tenantId !== req.tenantPin)
					return json(res, 403, {
						error: `deny-because-scoped: token is scoped to tenant "${req.tenantPin}"`,
					});
				const scopedTenant = b.tenantId || tenantOf(req)?.id || null;
				if (!scopedTenant)
					return json(res, 400, {
						error: "tenant scope required (?tenant= or a tenant-scoped credential)",
					});
				const agent = messaging.registerAgent({
					...b,
					tenantId: scopedTenant,
					publicKeyPem: b.publicKeyPem || generated?.publicKeyPem,
				});
				store.audit("messaging", agent.id, "agent.registered", {
					platform: agent.platform,
					role: agent.role,
				});
				// Private key is returned exactly once, only when the server generated it.
				return json(
					res,
					201,
					generated
						? {
								agent,
								privateKeyPem: generated.privateKeyPem,
								warning:
									"Store this private key with the agent; it is never kept here.",
							}
						: { agent },
				);
			} catch (err) {
				return json(res, err.status || 400, {
					error: String(err?.message || err),
				});
			}
		}
		if (p === "/api/agents" && req.method === "GET") {
			return json(
				res,
				200,
				messaging.discover({
					role: url.searchParams.get("role") || undefined,
					platform: url.searchParams.get("platform") || undefined,
					capability: url.searchParams.get("capability") || undefined,
				}),
			);
		}
		const agentMatch = p.match(/^\/api\/agents\/([\w.-]+)\/heartbeat$/);
		if (agentMatch && req.method === "POST") {
			const a = messaging.heartbeat(agentMatch[1]);
			return a
				? json(res, 200, a)
				: json(res, 404, { error: "agent not found" });
		}
		// Registry removal (v0.44.22): the agent registry had NO delete
		// surface - QA residue piled up with no way out (the same gap memory
		// had before v0.43.31; found by tools/qa-audit/form-mutate.mjs).
		// Contract mirrors memory.delete: 404 on missing OR cross-tenant,
		// audit tombstone, 200 ack.
		const agentDel = p.match(/^\/api\/agents\/([\w.-]+)$/);
		if (agentDel && req.method === "DELETE") {
			const t = needTenant(req, res);
			if (!t) return;
			const a = store.getAgent(agentDel[1]);
			if (!a || (a.tenantId || "default") !== t.id)
				return json(res, 404, { error: "agent not found" });
			store.deleteAgent(a.id);
			store.audit(t.id, "owner", "agent.deleted", { agentId: a.id, platform: a.platform });
			return json(res, 200, { ok: true, deleted: a.id });
		}
		if (p === "/api/channels/coordinator" && req.method === "POST") {
			const b = await body(req);
			return json(
				res,
				200,
				messaging.ensureCoordinatorChannel(b.coordinatorId || null),
			);
		}
		if (p === "/api/channels" && req.method === "GET")
			return json(res, 200, store.listChannels());
		if (p === "/api/channels" && req.method === "POST") {
			const b = await body(req);
			try {
				// Tenant derivation matches registerAgent's doctrine (v0.43.26):
				// request context supplies the tenant when the body doesn't.
				// Before this, every UI-created channel silently landed in
				// "default" regardless of ?tenant= (found 2026-12-09 while
				// building the delete surface - strict tenant-scoped deletes
				// exposed it).
				return json(res, 201, messaging.createChannel({ ...b, tenantId: b.tenantId || tenantOf(req)?.id || "default" }));
			} catch (err) {
				return json(res, err.status || 400, {
					error: String(err?.message || err),
				});
			}
		}
		// Channel removal (v0.44.22): same gap as the agent registry - no
		// delete surface at all. Contract mirrors memory.delete (404 on missing
		// OR cross-tenant, audit tombstone, 200 ack); the secure-message history
		// goes WITH the channel so no orphan rows outlive their only read path
		// (channelHistory 404s once the row is gone).
		const chanDel = p.match(/^\/api\/channels\/([\w-]+)$/);
		if (chanDel && req.method === "DELETE") {
			const t = needTenant(req, res);
			if (!t) return;
			const ch = store.getChannel(chanDel[1]);
			if (!ch || (ch.tenantId || "default") !== t.id)
				return json(res, 404, { error: "channel not found" });
			const swept = store.deleteSecureMessagesFor(ch.id);
			store.deleteChannel(ch.id);
			store.audit(t.id, "owner", "channel.deleted", { channelId: ch.id, name: ch.name, sweptMessages: swept });
			return json(res, 200, { ok: true, deleted: ch.id, sweptMessages: swept });
		}
		const joinMatch = p.match(/^\/api\/channels\/([\w-]+)\/join$/);
		if (joinMatch && req.method === "POST") {
			const b = await body(req);
			try {
				const c = messaging.joinChannel(joinMatch[1], b.agentId);
				return c
					? json(res, 200, c)
					: json(res, 404, { error: "channel not found" });
			} catch (err) {
				return json(res, err.status || 400, {
					error: String(err?.message || err),
				});
			}
		}
		// Per-channel discretion (DISCRETION.md analog, MUSE_INTERNALS §1.6):
		// read/record the two-section policy the observing hierarchy respects.
		const discMatch = p.match(/^\/api\/channels\/([\w-]+)\/discretion$/);
		if (discMatch && req.method === "GET") {
			const agentId =
				req.headers["x-agent-id"] || url.searchParams.get("agent");
			try {
				const d = messaging.discretionFor(agentId, discMatch[1]);
				return d
					? json(res, 200, d)
					: json(res, 404, { error: "channel not found" });
			} catch (err) {
				return json(res, err.status || 403, {
					error: String(err?.message || err),
				});
			}
		}
		const discRuleMatch = p.match(/^\/api\/channels\/([\w-]+)\/discretion\/rules$/);
		if (discRuleMatch && req.method === "POST") {
			const agentId =
				req.headers["x-agent-id"] || url.searchParams.get("agent");
			const b = await body(req);
			try {
				const r = messaging.recordDiscretionRule(agentId, discRuleMatch[1], b);
				return r
					? json(res, 201, r)
					: json(res, 404, { error: "channel not found" });
			} catch (err) {
				return json(res, err.status || 400, {
					error: String(err?.message || err),
				});
			}
		}
		const histMatch = p.match(/^\/api\/channels\/([\w-]+)\/messages$/);
		if (histMatch && req.method === "GET") {
			const agentId =
				req.headers["x-agent-id"] || url.searchParams.get("agent");
			try {
				const h = messaging.channelHistory(agentId, histMatch[1]);
				return h
					? json(res, 200, h)
					: json(res, 404, { error: "channel not found" });
			} catch (err) {
				return json(res, err.status || 403, {
					error: String(err?.message || err),
				});
			}
		}
		if (p === "/api/messages" && req.method === "POST") {
			const b = await body(req);
			// §12.3 #5 multi-account collision: a connector install is bound to
			// ONE site account - two accounts on one site across profiles must not
			// cross-bind. The account rides INSIDE the signed body, so a
			// compromised client cannot lie about it without voiding the
			// signature. Fail closed on change: an envelope whose account differs
			// from the binding (including "no account at all") is refused. An
			// unbound install pins its account on first use, then the rule holds.
			const conn = req.connector;
			if (conn) {
				let acct = null;
				try {
					const parsed = JSON.parse(b.body);
					acct =
						typeof parsed?.account === "string" && parsed.account
							? parsed.account.slice(0, 120)
							: null;
				} catch {
					/* hostile body -> the hint path below; unverifiable = not a match */
				}
				const bound = conn.accountBinding ?? null;
				if (bound && acct !== bound)
					return json(res, 403, {
						error: `account binding mismatch: install is bound to account "${bound}" (re-pair required)`,
					});
				if (!bound && acct) {
					store.putConnectorToken({ ...conn, accountBinding: acct });
					store.audit(conn.tenantId, conn.agentId, "connector.account_bound", {
						accountBinding: acct,
					});
				}
			}
			try {
				// §12.2: transport tier is POLICY INPUT. The authenticated caller
				// decides it — a paired connector is DOM-tier (web surface adapter);
				// anything else is local. The body cannot spoof this.
				const message = messaging.send({
					...b,
					via: req.connector ? "extension" : "local",
				});
				// Idempotent re-delivery: the identical envelope was already sent and
				// bridged once. Ack the retry WITHOUT re-bridging (that would be a
				// second delivery on the bus - the exact thing §12.3 #2 forbids) or
				// re-auditing (no send happened). The minimal ack re-serves nothing.
				if (message.duplicate) return json(res, 200, message);
				store.audit("messaging", b.sender, "message.sent", {
					messageId: message.id,
					channelId: message.channelId || null,
					to: message.to || null,
				});
				// HyperNexus bridge: recipients registered with a kernel transportId
				// also get the SIGNED ENVELOPE on the kernel message bus (spec §6 -
				// "envelope text over the bus"). Two kernel surfaces exist across
				// builds (session bus in newer kernels; the a2a broker in the
				// deployed build), so try both and record delivery only when one
				// actually accepted (r.ok - a 404 from one surface is not delivery).
				// The bus is unauthenticated either way: this copy is a hint; the
				// signature is what receivers must check (see receiveFromBus).
				const envelopeWire = JSON.stringify({
					sender: message.sender,
					to: message.to,
					channelId: message.channelId,
					ts: message.ts,
					nonce: message.nonce,
					body: message.body,
					signature: message.signature,
				});
				for (const recipientId of message.recipients) {
					const recipient = store.getAgent(recipientId);
					if (!recipient?.transportId) continue;
					// Named-tenant A2A gate (owner item 6): when the allowlist is
					// configured, only named tenants cross the bridge.
					if (!a2aBridgeAllowed(recipient.tenantId)) continue;
					const posts = [
						{
							url: `${kernel.baseUrl}/api/sessions/bus/send`,
							body: {
								from: "angelagent-bridge",
								to: recipient.transportId,
								text: envelopeWire,
							},
						},
						{
							url: `${kernel.baseUrl}/api/agent/a2a/broadcast`,
							body: {
								sender: "angelagent-bridge",
								recipient: recipient.transportId,
								type: "angelagent.secure.envelope",
								payload: JSON.parse(envelopeWire),
							},
						},
					];
					for (const post of posts) {
						try {
							const r = await fetch(post.url, {
								method: "POST",
								headers: { "content-type": "application/json" },
								body: JSON.stringify(post.body),
								signal: AbortSignal.timeout(4000),
							});
							if (r.ok) {
								store.markDelivered(message.id, "hypernexus-bus");
								break;
							}
						} catch {
							/* bridge is best-effort; local delivery already recorded */
						}
					}
				}
				return json(
					res,
					201,
					store.listSecureMessages().find((m) => m.id === message.id),
				);
			} catch (err) {
				return json(res, err.status || 400, {
					error: String(err?.message || err),
				});
			}
		}
		if (p === "/api/messages/inbox/pull" && req.method === "POST") {
			const b = await body(req);
			const callerId = req.headers["x-agent-id"] || String(b.agent || "");
			const busId = String(b.transportId || "").trim();
			if (!busId)
				return json(res, 400, {
					error: "transportId (kernel bus id) required",
				});
			// Confused-deputy boundary: a raw kernel pointer (someone else's bus
			// id) is NOT authority to read that inbox. The pull is scoped to the
			// caller's own registered transport - denial is explicit and names the
			// scope, per the interop gate (deny-because-scoped, not generic).
			const caller = callerId ? store.getAgent(callerId) : null;
			if (!caller)
				return json(res, 403, {
					error: `deny-because-scoped: caller "${callerId || "anonymous"}" is not a registered agent`,
				});
			if (caller.transportId !== busId)
				return json(res, 403, {
					error: `deny-because-scoped: transport "${busId}" is not scoped to caller "${callerId}"`,
				});
			// Pull the kernel message bus and verify every envelope. The kernel
			// cannot vouch for any of it (unsigned transport), so acceptance is
			// decided ONLY by §2.2 verification - this is the kernel->AngelAgent
			// leg of the interop proof. Same dual-surface handling as the bridge.
			let msgs = [];
			try {
				const surfaces = [
					`${kernel.baseUrl}/api/sessions/bus/inbox?id=${encodeURIComponent(busId)}`,
					`${kernel.baseUrl}/api/agent/a2a/messages`,
				];
				for (const url of surfaces) {
					try {
						const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
						if (!r.ok) continue;
						const data = await r.json();
						const rows = Array.isArray(data)
							? data
							: data.messages || data.pending || data.inbox || data.data || [];
						// normalize both kernel shapes to envelope carrier objects:
						// session-bus rows carry the envelope as .text; a2a rows wrap
						// it as .payload (and only rows addressed to us are candidates)
						msgs = rows
							.map((m) => {
								if (typeof m === "string") return { from: null, text: m };
								const carrier =
									m.text ??
									m.msg ??
									(m.payload != null
										? typeof m.payload === "string"
											? m.payload // verbatim: a string payload is already the hint text
											: JSON.stringify(m.payload)
										: "");
								return {
									from: m.from || m.sender || null,
									to: m.to || m.recipient || null,
									text: carrier,
								};
							})
							.filter((m) => !m.to || m.to === busId);
						if (msgs.length) break;
					} catch {
						/* try the next surface */
					}
				}
			} catch (err) {
				return json(res, 502, {
					error: "kernel bus inbox unavailable: " + String(err?.message || err),
				});
			}
			const results = [];
			for (const msg of msgs) {
				for (const v of messaging.receiveFromBus(msg.text))
					results.push({ from: msg.from || v.sender || null, ...v });
			}
			store.audit("messaging", callerId, "inbox.pulled", {
				transportId: busId,
				pulled: msgs.length,
				accepted: results.filter((x) => x.status === "accepted").length,
			});
			return json(res, 200, { pulled: msgs.length, results });
		}
		if (p === "/api/messages/inbox" && req.method === "GET") {
			const agentId =
				req.headers["x-agent-id"] || url.searchParams.get("agent");
			if (!agentId)
				return json(res, 400, {
					error: "agent required (x-agent-id header or ?agent=)",
				});
			return json(
				res,
				200,
				messaging.inbox(agentId, {
					observe: url.searchParams.get("observe") === "true",
				}),
			);
		}
		if (p === "/api/push/vapid" && req.method === "GET")
			return json(res, 200, { publicKey: push.applicationServerKey() });
		if (p === "/api/push/subscribe" && req.method === "POST") {
			const b = await body(req);
			if (!b.endpoint || !b.keys?.p256dh || !b.keys?.auth)
				return json(res, 400, {
					error: "subscription endpoint and keys required",
				});
			store.addPushSub({
				endpoint: b.endpoint,
				keys: b.keys,
				ua: String(req.headers["user-agent"] || "").slice(0, 120),
				at: new Date().toISOString(),
			});
			return json(res, 201, {
				subscribed: true,
				total: store.listPushSubs().length,
			});
		}
		if (p === "/api/push/unsubscribe" && req.method === "POST") {
			const b = await body(req);
			// endpoint (legacy) or the opaque ref from the admin list (preferred:
			// the raw endpoint embeds a push-service secret token in its path).
			const removed = b.ref
				? store.removePushSubByRef(b.ref)
				: (store.removePushSub(b.endpoint || ""), true);
			return json(res, 200, {
				unsubscribed: removed,
				total: store.listPushSubs().length,
			});
		}
		if (p === "/api/push/test" && req.method === "POST") {
			const b = await body(req);
			return json(
				res,
				200,
				await push.notifyAll({
					title: b.title || "AngelAgent test",
					body: b.body || "Push notifications are working.",
					url: "/",
				}),
			);
		}
		if (p === "/api/push/subscriptions" && req.method === "GET")
			// Admin read model (route-vs-UI audit P3): operators could only see a
			// COUNT before pruning. The rows are MASKED - a push endpoint embeds a
			// secret token in its path, so we return origin + opaque ref + the
		// subscription metadata, never the endpoint or keys.
			return json(res, 200, {
				count: store.listPushSubs().length,
				subs: store.listPushSubs().map((s) => ({
					ref: Store.pushSubRef(s.endpoint),
					origin: (() => { try { return new URL(s.endpoint).origin; } catch { return "(invalid endpoint)"; } })(),
					ua: s.ua || "",
					at: s.at || "",
				})),
			});
		if (p === "/api/kernel") return json(res, 200, await kernel.health());
		if (p === "/api/kernel/tools") {
			try {
				return json(res, 200, { tools: await kernel.listTools(64) });
			} catch (err) {
				return json(res, 502, {
					error: String(err?.message || err),
					tools: [],
				});
			}
		}
		if (p === "/api/sandbox") return json(res, 200, sandbox.capabilities());
		if (p === "/api/sandbox/sessions" && req.method === "GET")
			return json(res, 200, sandbox.list());
		if (p === "/api/sandbox/sessions" && req.method === "POST") {
			const b = await body(req);
			return json(
				res,
				201,
				await sandbox.create(b.userId || "demo-user", b.tenantId || null),
			);
		}
		const sbMatch = p.match(
			/^\/api\/sandbox\/sessions\/([\w-]+)\/(exec|snapshot|rollback|pause|resume|destroy)$/,
		);
		if (sbMatch && req.method === "POST") {
			const b = await body(req);
			// GAP-4 (docs/TENANT-BOUNDARY-MATRIX.md): a raw sandbox session id is
			// not authority to act on it. Lifecycle calls must present the owning
			// user (x-user-id / ?user= / body.userId); a foreign or missing user
			// is a scoped denial, never a quiet success (the matrix's
			// "catastrophic case" is cross-user VM access).
			const sbSess = sandbox.sessions?.get?.(sbMatch[1]);
			if (!sbSess)
				return json(res, 404, { error: "sandbox session not found" });
			const sbUser = String(
				req.headers["x-user-id"] ||
					url.searchParams.get("user") ||
					b.userId ||
					"",
			);
			if (!sbUser || sbUser !== sbSess.userId)
				return json(res, 403, {
					error: `deny-because-scoped: sandbox session is not scoped to caller "${sbUser || "anonymous"}"`,
				});
			try {
				if (sbMatch[2] === "exec")
					return json(
						res,
						200,
						await sandbox.exec(sbMatch[1], b.cmd, b.args || []),
					);
				if (sbMatch[2] === "snapshot")
					return json(res, 200, await sandbox.snapshot(sbMatch[1]));
				if (sbMatch[2] === "rollback")
					return json(res, 200, await sandbox.rollback(sbMatch[1], b.snapshot));
				if (sbMatch[2] === "pause")
					return json(res, 200, await sandbox.pause(sbMatch[1]));
				if (sbMatch[2] === "resume")
					return json(res, 200, await sandbox.resume(sbMatch[1]));
				return json(res, 200, await sandbox.destroy(sbMatch[1]));
			} catch (err) {
				return json(res, 400, { error: String(err?.message || err) });
			}
		}
		if (p === "/api/sessions" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(
				res,
				200,
				store.listSessions(t.id, url.searchParams.get("user") || "demo-user"),
			);
		}
		if (p === "/api/sessions" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!t) return json(res, 404, { error: "tenant not found" });
			return json(
				res,
				201,
				store.createSession({
					tenantId: t.id,
					userId: b.userId || "demo-user",
					role: b.role || "owner",
					parentId: b.parentId || null,
					title: b.title || "",
				}),
			);
		}
		if (p === "/api/files" && req.method === "POST") {
			const t = needTenant(req, res);
			if (!t) return;
			const b = await body(req);
			try {
				const meta = await saveUploadedFile(t.id, b || {});
				return json(res, 201, meta);
			} catch (e) {
				return json(res, e.status || 400, { error: e.message });
			}
		}
		const fileMatch = p.match(/^\/api\/files\/([\w-]+)$/);
		if (fileMatch && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			const meta = await readFileMeta(fileMatch[1]);
			if (!meta || meta.tenantId !== t.id)
				return json(res, 404, { error: "file not found" });
			const bytes = await readFileBytes(fileMatch[1]);
			res.writeHead(200, {
				"content-type": meta.mime || "application/octet-stream",
				"content-length": bytes.length,
				"content-disposition": `inline; filename="${meta.name.replace(/"/g, "")}"`,
			});
			return res.end(bytes);
		}
		const sessMatch = p.match(/^\/api\/sessions\/([\w-]+)$/);
		if (sessMatch && req.method === "GET") {
			const s = store.getSession(sessMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			// Employee-chat privacy (Bobbi spec, BRANDED_APP_DISCUSSION.md): employee-private by
			// default. The owner sees approvals + aggregates, never another employee's chat content.
			const asUser = url.searchParams.get("user");
			if (asUser && asUser !== s.userId) {
				return json(res, 200, {
					session: s,
					messages: [],
					privacy: "employee-private",
					note: "Chat content is visible only to its employee; owner surface is approvals + aggregates.",
				});
			}
			return json(res, 200, { session: s, messages: store.listMessages(s.id) });
		}
		if (sessMatch && (req.method === "PATCH" || req.method === "DELETE")) {
			// Session rename + delete (2027-01-02): tenant-scoped fail-closed,
			// same doctrine as the delete-surfaces pack - a foreign session id
			// is a 404, never a cross-tenant mutation.
			const t = needTenant(req, res);
			if (!t) return;
			const s = store.getSession(sessMatch[1]);
			if (!s || s.tenantId !== t.id)
				return json(res, 404, { error: "session not found" });
			if (req.method === "DELETE") {
				const removed = store.deleteSession(s.id);
				store.audit(t.id, "owner", "session.deleted", { sessionId: s.id });
				return json(res, 200, { ok: true, removed });
			}
			const b = await body(req);
			const title = typeof b.title === "string" ? b.title.trim() : "";
			if (!title)
				return json(res, 400, { error: "title must be a non-empty string" });
			if (title.length > 200)
				return json(res, 413, { error: "title too long (max 200 chars)" });
			const updated = store.updateSession(s.id, { title });
			store.audit(t.id, "owner", "session.renamed", { sessionId: s.id });
			return json(res, 200, { session: updated });
		}
		const streamMatch = p.match(/^\/api\/sessions\/([\w-]+)\/chat\/stream$/);
		if (streamMatch && req.method === "POST") {
			const s = store.getSession(streamMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			const t = store.getTenant(s.tenantId);
			const b = await body(req);
			if (!b.text) return json(res, 400, { error: "text required" });
			if (String(b.text).length > 32_000)
				return json(res, 413, { error: "text too long (max 32000 chars)" });
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive",
			});
			const send = (evt) => res.write(`data: ${JSON.stringify(evt)}\n\n`);
			try {
				for await (const evt of runtime.chatStream({
					tenant: t,
					session: s,
					userText: b.text, attachments: b.attachments || [],
				}))
					send(evt);
			} catch (err) {
				send({ type: "error", error: String(err?.message || err) });
			}
			return res.end();
		}
		const toolsChatMatch = p.match(/^\/api\/sessions\/([\w-]+)\/chat\/tools$/);
		if (toolsChatMatch && req.method === "POST") {
			const s = store.getSession(toolsChatMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			const t = store.getTenant(s.tenantId);
			const b = await body(req);
			if (!b.text) return json(res, 400, { error: "text required" });
			if (String(b.text).length > 32_000)
				return json(res, 413, { error: "text too long (max 32000 chars)" });
			return json(
				res,
				200,
				await runtime.chatWithTools({
					tenant: t,
					session: s,
					userText: b.text, attachments: b.attachments || [],
				}),
			);
		}
		const toolsStreamMatch = p.match(
			/^\/api\/sessions\/([\w-]+)\/chat\/tools\/stream$/,
		);
		if (toolsStreamMatch && req.method === "POST") {
			const s = store.getSession(toolsStreamMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			const t = store.getTenant(s.tenantId);
			const b = await body(req);
			if (!b.text) return json(res, 400, { error: "text required" });
			if (String(b.text).length > 32_000)
				return json(res, 413, { error: "text too long (max 32000 chars)" });
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive",
			});
			const send = (evt) => res.write(`data: ${JSON.stringify(evt)}\n\n`);
			try {
				for await (const evt of runtime.chatWithToolsStream({
					tenant: t,
					session: s,
					userText: b.text, attachments: b.attachments || [],
				}))
					send(evt);
			} catch (err) {
				send({ type: "error", error: String(err?.message || err) });
			}
			return res.end();
		}
		// Spaces (SPEC reference architecture): tenant-published mini web apps.
		// Served HTML is isolated with a sandbox CSP; publishing is tenant-scoped.
		if (p === "/api/spaces" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(
				res,
				200,
				store
					.listSpaces(t.id)
					.map(({ html, ...s }) => ({ ...s, bytes: html.length })),
			);
		}
		if (p === "/api/spaces" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!b.name || !b.html)
				return json(res, 400, { error: "name and html required" });
			if (String(b.html).length > 200_000)
				return json(res, 413, { error: "space html too large (max 200k)" });
			const s = store.putSpace({
				id: store.id(),
				tenantId: t.id,
				name: String(b.name),
				html: String(b.html),
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			});
			store.audit(t.id, "api", "space.published", {
				spaceId: s.id,
				name: s.name,
			});
			return json(res, 201, { id: s.id, name: s.name, url: `/spaces/${s.id}` });
		}
		const spaceDel = p.match(/^\/api\/spaces\/([\w-]+)$/);
		if (spaceDel && req.method === "DELETE")
			return store.deleteSpace(spaceDel[1])
				? json(res, 200, { deleted: spaceDel[1] })
				: json(res, 404, { error: "space not found" });
		const spaceServe = p.match(/^\/spaces\/([\w-]+)$/);
		if (spaceServe && req.method === "GET") {
			const s = store.getSpace(spaceServe[1]);
			if (!s) return json(res, 404, { error: "space not found" });
			res.writeHead(200, {
				"content-type": "text/html",
				"content-security-policy": "sandbox allow-scripts",
				...SECURITY_HEADERS,
			});
			return res.end(s.html);
		}
		if (p === "/api/council" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!t) return json(res, 404, { error: "tenant not found" });
			if (!b.prompt) return json(res, 400, { error: "prompt required" });
			const session = b.sessionId ? store.getSession(b.sessionId) : null;
			try {
				return json(
					res,
					200,
					await runtime.council({
						tenant: t,
						prompt: b.prompt,
						models: b.models || null,
						session,
					}),
				);
			} catch (err) {
				return json(res, err.status || 500, {
					error: String(err?.message || err),
				});
			}
		}
		if (p === "/api/objectives" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(
				res,
				200,
				store.listTasks(t.id).filter((x) => x.objectivePrompt),
			);
		}
		if (p === "/api/objectives" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!t) return json(res, 404, { error: "tenant not found" });
			if (!b.title || !b.prompt)
				return json(res, 400, { error: "title and prompt required" });
			const schedule = b.schedule || { everyMinutes: 60 };
			// First run is due NOW for recurring schedules (then the worker
			// reschedules +everyMinutes after each run). A recurring work item
			// that waits a full period before its first run is a dead letter -
			// found on soak day 1.
			const firstDue = schedule.at ? schedule.at : new Date().toISOString();
			// Upsert by title: recurring work items are declared, not accumulated.
			// Re-posting the same objective updates its schedule/prompt and
			// recomputes nextRunAt instead of leaving a dead duplicate behind
			// (found by the tenant-zero soak - a schedule-shape typo would
			// otherwise create an objective that never fires).
			const existing = store
				.listTasks(t.id)
				.find((x) => x.title === b.title && x.objectivePrompt);
			if (existing) {
				const updated = store.updateTask(existing.id, {
					objectivePrompt: b.prompt,
					schedule,
					nextRunAt: firstDue,
				});
				// Traceability (tenant-zero criterion (a)): a work-item write is an
				// operator action and must leave a readable audit row - the soak
				// reads them, and a silent write is an unauditable change.
				store.audit(t.id, "user", "objective.updated", {
					taskId: existing.id,
					title: b.title,
					schedule,
				});
				return json(res, 200, updated);
			}
			const created = store.createTask({
				tenantId: t.id,
				title: b.title,
				objectivePrompt: b.prompt,
				schedule,
				nextRunAt: firstDue,
				notifySessionId: b.notifySessionId || null,
			});
			store.audit(t.id, "user", "objective.created", {
				taskId: created.id,
				title: b.title,
				schedule,
			});
			return json(res, 201, created);
		}
		if (p === "/api/objectives/run" && req.method === "POST") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(res, 200, { ran: await runtime.runObjectives(t) });
		}
		const subMatch = p.match(/^\/api\/sessions\/([\w-]+)\/subagents$/);
		if (subMatch && req.method === "GET") {
			const s = store.getSession(subMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			return json(
				res,
				200,
				store
					.listSessions(s.tenantId, s.userId)
					.filter((x) => x.parentId === s.id),
			);
		}
		if (subMatch && req.method === "POST") {
			const s = store.getSession(subMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			const t = store.getTenant(s.tenantId);
			const b = await body(req);
			if (!b.task) return json(res, 400, { error: "task required" });
			return json(
				res,
				201,
				await runtime.spawnSubagent({
					tenant: t,
					session: s,
					task: b.task,
					useTools: Boolean(b.tools),
				}),
			);
		}
		const transcriptMatch = p.match(/^\/api\/sessions\/([\w-]+)\/transcript$/);
		if (transcriptMatch && req.method === "GET") {
			const s = store.getSession(transcriptMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			res.writeHead(200, { "content-type": "text/plain", ...SECURITY_HEADERS });
			return res.end(runtime.transcript(s.id));
		}
		const ckptMatch = p.match(/^\/api\/sessions\/([\w-]+)\/checkpoints$/);
		if (ckptMatch && req.method === "GET") {
			const s = store.getSession(ckptMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			return json(
				res,
				200,
				store.listCheckpoints(s.id).map((c) => ({
					id: c.id,
					status: c.status,
					iteration: c.iteration,
					pending: c.pending?.toolCall?.name || null,
					updatedAt: c.updatedAt,
				})),
			);
		}
		const chatMatch = p.match(/^\/api\/sessions\/([\w-]+)\/chat$/);
		if (chatMatch && req.method === "POST") {
			const s = store.getSession(chatMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			const t = store.getTenant(s.tenantId);
			const b = await body(req);
			if (!b.text) return json(res, 400, { error: "text required" });
			if (String(b.text).length > 32_000)
				return json(res, 413, { error: "text too long (max 32000 chars)" });
			return json(
				res,
				200,
				await runtime.chat({ tenant: t, session: s, userText: b.text, attachments: b.attachments || [] }),
			);
		}
		const toolMatch = p.match(/^\/api\/sessions\/([\w-]+)\/tools$/);
		if (toolMatch && req.method === "POST") {
			const s = store.getSession(toolMatch[1]);
			if (!s) return json(res, 404, { error: "session not found" });
			const t = store.getTenant(s.tenantId);
			const b = await body(req);
			return json(
				res,
				200,
				runtime.requestTool({
					tenant: t,
					session: s,
					toolName: b.toolName,
					summary: b.summary,
					payload: b.payload || {},
				}),
			);
		}
		if (p === "/api/tasks" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(res, 200, store.listTasks(t.id));
		}
		if (p === "/api/tasks" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!t) return json(res, 404, { error: "tenant not found" });
			return json(
				res,
				201,
				store.createTask({
					tenantId: t.id,
					sessionId: b.sessionId || null,
					title: b.title,
					schedule: b.schedule || null,
					notifySessionId: b.notifySessionId || b.sessionId || null,
				}),
			);
		}
		const taskMatch = p.match(/^\/api\/tasks\/([\w-]+)$/);
		if (taskMatch && req.method === "PATCH") {
			// Fail-closed tenant scope (v0.43.31, same doctrine as the
			// tenant-write-scope P0): an id-addressed WRITE must still resolve
			// WHO is writing - this route used to let any tenant mutate any
			// task by id (tests never PATCHed, so it hid).
			const t = needTenant(req, res);
			if (!t) return;
			const task = store.getTask(taskMatch[1]);
			if (!task || task.tenantId !== t.id)
				return json(res, 404, { error: "task not found" });
			const b = await body(req);
			const updated = store.updateTask(taskMatch[1], b);
			return updated
				? json(res, 200, updated)
				: json(res, 404, { error: "task not found" });
		}
		if (taskMatch && req.method === "DELETE") {
			// Single-row task removal (v0.43.31). Scoped like PATCH above.
			const t = needTenant(req, res);
			if (!t) return;
			const task = store.getTask(taskMatch[1]);
			if (!task || task.tenantId !== t.id)
				return json(res, 404, { error: "task not found" });
			store.deleteTask(taskMatch[1]);
			store.audit(t.id, "owner", "task.delete", {
				taskId: taskMatch[1],
				title: task.title,
			});
			return json(res, 200, { ok: true, deleted: taskMatch[1] });
		}
		// Artifacts (parity S2 canvas): tenant-scoped content documents.
		// List strips content (bytes only, the spaces-list shape); the
		// id-addressed routes verify ownership before returning - a
		// cross-tenant id is a 404, never a leak (tasks doctrine).
		if (p === "/api/artifacts" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(
				res,
				200,
				store
					.listArtifacts(t.id, url.searchParams.get("session") || null)
					.map(({ content, ...a }) => ({
						...a,
						bytes: (content || "").length,
					})),
			);
		}
		if (p === "/api/artifacts" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!t) return json(res, 404, { error: "tenant not found" });
			if (!b.title || b.content === undefined)
				return json(res, 400, { error: "title and content required" });
			if (String(b.content).length > 200_000)
				return json(res, 413, {
					error: "artifact content too large (max 200k)",
				});
			const a = store.createArtifact({
				tenantId: t.id,
				sessionId: b.sessionId || null,
				title: b.title,
				kind: b.kind || "markdown",
				content: b.content,
			});
			store.audit(t.id, "api", "artifact.created", {
				artifactId: a.id,
				title: a.title,
				kind: a.kind,
			});
			return json(res, 201, a);
		}
		const artifactMatch = p.match(/^\/api\/artifacts\/([\w-]+)$/);
		if (artifactMatch && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			const a = store.getArtifact(artifactMatch[1]);
			if (!a || a.tenantId !== t.id)
				return json(res, 404, { error: "artifact not found" });
			return json(res, 200, a);
		}
		if (artifactMatch && req.method === "PATCH") {
			const t = needTenant(req, res);
			if (!t) return;
			const a = store.getArtifact(artifactMatch[1]);
			if (!a || a.tenantId !== t.id)
				return json(res, 404, { error: "artifact not found" });
			const b = await body(req);
			if (b.content !== undefined && String(b.content).length > 200_000)
				return json(res, 413, {
					error: "artifact content too large (max 200k)",
				});
			const patch = {};
			for (const k of ["title", "kind", "content", "sessionId"])
				if (b[k] !== undefined) patch[k] = b[k];
			const updated = store.updateArtifact(artifactMatch[1], t.id, patch);
			return updated
				? json(res, 200, updated)
				: json(res, 404, { error: "artifact not found" });
		}
		if (artifactMatch && req.method === "DELETE") {
			const t = needTenant(req, res);
			if (!t) return;
			const a = store.getArtifact(artifactMatch[1]);
			if (!a || a.tenantId !== t.id)
				return json(res, 404, { error: "artifact not found" });
			store.deleteArtifact(artifactMatch[1], t.id);
			store.audit(t.id, "owner", "artifact.delete", {
				artifactId: artifactMatch[1],
				title: a.title,
			});
			return json(res, 200, { ok: true, deleted: artifactMatch[1] });
		}
		if (p === "/api/approvals" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(
				res,
				200,
				store.listApprovals(t.id, url.searchParams.get("status")),
			);
		}
		const apprMatch = p.match(/^\/api\/approvals\/([\w-]+)\/decide$/);
		if (apprMatch && req.method === "POST") {
			const b = await body(req);
			const t = needTenant(req, res);
			if (!t) return;
			const a = runtime.decideApproval({
				tenant: t,
				approvalId: apprMatch[1],
				decision: b.decision === "approved" ? "approved" : "denied",
				by: b.by || "owner",
			});
			if (!a) return json(res, 404, { error: "approval not found" });
			// Tool-loop approvals resume their checkpointed turn on decision.
			if (a.payload?.kernelTool && a.payload?.checkpointId) {
				const s = store.getSession(a.sessionId);
				const resumed = s
					? await runtime.resumeAfterApproval({
							tenant: store.getTenant(a.tenantId) || t,
							session: s,
							approval: a,
						})
					: null;
				return json(res, 200, { approval: a, resumed });
			}
			return json(res, 200, a);
		}
		if (p === "/api/memory/backend" && req.method === "GET") {
			// Embedder observability (cutover runbook §2: "do not trust the flag
			// alone"): flagModel is what the flag INTENDS; factsByModel is the
			// runtime truth of what actually produced vectors; blend is the
			// active search weighting (cutover recalibration lives there). Tag
			// counts are aggregate metadata - embedding VECTORS still never
			// leave the API (the v0.27.1 no-leak contract).
			const embedder = {
				flag: process.env.ANGELAGENT_EMBEDDER || "off",
				flagModel: flagModel(),
				factsByModel: store.factsByModel(),
				blend: readBlend(),
			};
			return json(
				res,
				200,
				{
					...(pg
					? {
							// Honest label: when the psql transport runs inside the user's
							// VM (per-VM Postgres placement), say so — the dashboard and
							// operators should know WHERE memory physically lives.
							backend: pg.transport === "guest" ? "postgres-in-vm" : "postgres",
							// Search-mode truth (no-silent-fallbacks): vector search is
							// ON only when the store actually provides it, never assumed.
							vectorSearch: Boolean(pg.vectorEnabled),
							search: pg.vectorEnabled ? "keyword+vector" : "keyword/fts",
							...(await pg.health()),
						}
					: {
							backend: "local-store",
							ok: true,
							// The local store is keyword/FTS only — say so plainly.
							// (Consensus 2026-12-05: a green banner must never hide a
							// degraded mode; the ONNX embedder is not installed.)
							vectorSearch: false,
							search: "keyword/fts",
						}),
					embedder,
				},
			);
		}
		if (p === "/api/observations" && req.method === "GET") {
		const t = needTenant(req, res);
		if (!t) return;
		const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit") || 200)));
		return json(res, 200, { tenantId: t.id, observations: store.listObservations(t.id, limit) });
	}
	if (p === "/api/memory/search" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			const q = url.searchParams.get("q") || "";
			if (!q) return json(res, 400, { error: "q required" });
			if (pg) {
				try {
					const hits = await pg.search(
						t.id,
						q,
						url.searchParams.get("role") || "*",
						Number(url.searchParams.get("limit") || 10),
					);
					// Read-repair (v0.44.12): the pg mirror is derived, and deletes
					// before v0.44.12 never un-indexed — stale rows may already exist.
					// Search must agree with the authoritative store: drop hits whose
					// (role, key) the store no longer has.
					return json(
						res,
						200,
						hits.filter((h) => store.hasFact(t.id, h.role, h.key)),
					);
				} catch {
					/* fall through to the local index; the backend endpoint reports pg health honestly */
				}
			}
			return json(
				res,
				200,
				await store.searchFacts(
					t.id,
					q,
					url.searchParams.get("role") || "*",
					Number(url.searchParams.get("limit") || 10),
				),
			);
		}
		if (p === "/api/memory" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			return json(
				res,
				200,
				store
					.getFacts(t.id, url.searchParams.get("role") || "*")
					.map(({ embedding, embeddingModel, ...f }) => f),
			);
		}
		if (p === "/api/memory" && req.method === "POST") {
			const b = await body(req);
			const t = tenantFromBody(req, b);
			if (!t) return json(res, 404, { error: "tenant not found" });
			// Provenance (MUSE_INTERNALS §1.4): the writer stamps where the fact
			// came from. An explicit b.source (a plain object) wins; otherwise the
			// HTTP surface is the source of record.
			const source =
				b.source && typeof b.source === "object" && !Array.isArray(b.source)
					? b.source
					: { kind: "api", ref: null };
			const fact = await store.putFact({
				tenantId: t.id,
				role: b.role || "*",
				key: b.key,
				value: b.value,
				source,
			});
			if (pg)
				await pg
					.indexFact({
						tenantId: t.id,
						role: b.role || "*",
						key: b.key,
						value: b.value,
					})
					.catch(() => {});
			// Embeddings are internal index data: never leave the API (contract with
			// GET /api/memory and export). Found live in v0.27.1 when the POST
			// response echoed the full 384-dim vector back to the client.
			const { embedding, embeddingModel, ...safeFact } = fact;
			store.audit(t.id, "api", "memory.write", {
				factId: fact.id,
				key: fact.key,
				source: fact.source,
				supersedes: fact.supersedes,
			});
			return json(res, 201, safeFact);
		}
		// memory_explain (MUSE_INTERNALS §1.4): where this fact came from and
		// what it replaced — the source + supersede chain, oldest -> newest.
		const memExplain = p.match(/^\/api\/memory\/([\w-]+)\/explain$/);
		if (memExplain && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			const exp = store.explainFact(memExplain[1]);
			if (!exp || exp.fact.tenantId !== t.id)
				return json(res, 404, { error: "fact not found" });
			return json(res, 200, exp);
		}
		// Single-row fact removal (v0.43.31): facts had NO delete surface
		// (GET/POST only) - QA residue piled up with no way out short of a full
		// tenant teardown, and earlier cycle records wrongly claimed purge.
		const memMatch = p.match(/^\/api\/memory\/([\w-]+)$/);
		if (memMatch && req.method === "DELETE") {
			const t = needTenant(req, res);
			if (!t) return;
			const fact = store.getFact(memMatch[1]);
			if (!fact || fact.tenantId !== t.id)
				return json(res, 404, { error: "fact not found" });
			store.deleteFact(memMatch[1]);
			// Mirror delete (v0.44.12): create dual-writes store + pg.indexFact;
			// delete used to write only the store, so pg.search kept returning
			// deleted facts (found live by tools/qa-audit/crud-probe.mjs). The
			// store stays authoritative (pgvector-failsoft doctrine) — fail-soft
			// here, but LOUD: unlike create, a swallowed failure is unrecoverable
			// through this endpoint (a retry 404s), so it must at least surface
			// in the log.
			if (pg)
				await pg
					.deleteFact({ tenantId: t.id, role: fact.role, key: fact.key })
					.catch((e) =>
						console.error(
							`memory.delete mirror failed for ${fact.key}: ${String(e?.message || e).slice(0, 200)}`,
						),
					);
			store.audit(t.id, "owner", "memory.delete", {
				factId: memMatch[1],
				key: fact.key,
			});
			return json(res, 200, { ok: true, deleted: memMatch[1] });
		}
		if (
			(p === "/api/heartbeat" || p === "/api/scheduler/run") &&
			req.method === "POST"
		) {
			const t = needTenant(req, res);
			if (!t) return;
			return json(res, 200, await runtime.heartbeat(t.id));
		}
		if (p === "/api/meter") return json(res, 200, gateway.meter.slice(-100));
		// Tenant data portability: export is tenant-scoped and secret-free
		// (provider credentials and fact embeddings never leave).
		if (p === "/api/export" && req.method === "GET") {
			const t = tenantOf(req);
			if (!t) return json(res, 404, { error: "tenant not found" });
			const { provider, ...safeTenant } = t;
			const sessions = store.listSessions(t.id);
			return json(res, 200, {
				kind: "angelagent-export",
				version: VERSION,
				exportedAt: new Date().toISOString(),
				tenant: { ...safeTenant, providerKind: provider?.kind || "mock" },
				sessions,
				messages: Object.fromEntries(
					sessions.map((s) => [s.id, store.listMessages(s.id)]),
				),
				tasks: store.listTasks(t.id),
				approvals: store.listApprovals(t.id),
				facts: store.getFacts(t.id).map(({ embedding, embeddingModel, ...f }) => f),
				connectors: store.listConnectors(t.id),
				agents: store.listAgents(),
				channels: store.listChannels(),
			});
		}
		if (p === "/api/export/import" && req.method === "POST") {
			const b = await body(req);
			if (b.kind !== "angelagent-export" || !b.tenant?.id)
				return json(res, 400, { error: "not an angelagent-export bundle" });
			const counts = {
				sessions: 0,
				tasks: 0,
				facts: 0,
				connectors: 0,
				agents: 0,
				channels: 0,
			};
			if (!store.getTenant(b.tenant.id))
				store.putTenant({
					...b.tenant,
					provider: { kind: b.tenant.providerKind || "mock" },
				});
			for (const s of b.sessions || [])
				if (!store.getSession(s.id)) {
					store.db.sessions[s.id] = s;
					store.db.messages[s.id] = b.messages?.[s.id] || [];
					counts.sessions++;
				}
			for (const t2 of b.tasks || [])
				if (!store.getTask(t2.id)) {
					store.db.tasks[t2.id] = t2;
					counts.tasks++;
				}
			for (const f of b.facts || []) {
				const key = `${f.tenantId}:${f.role}:${f.key}`;
				if (!store.db.facts[key]) {
					await store.putFact(f);
					counts.facts++;
				}
			}
			for (const c of b.connectors || [])
				if (!store.getConnector(c.tenantId, c.name)) {
					store.putConnector(c);
					counts.connectors++;
				}
			for (const a of b.agents || [])
				if (!store.getAgent(a.id)) {
					store.putAgent(a);
					counts.agents++;
				}
			for (const c of b.channels || [])
				if (!store.getChannel(c.id)) {
					store.putChannel(c);
					counts.channels++;
				}
			store.save();
			store.audit(b.tenant.id, "api", "export.imported", counts);
			return json(res, 200, { imported: counts });
		}
		// aicrm (owner console) consumer surface: audit trail + aggregates only.
		// Employee chat content is never exposed here (flow rule: owner-aggregate).
		if (p === "/api/audit" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			const limit = Math.min(500, Number(url.searchParams.get("limit") || 100));
			return json(
				res,
				200,
				store.db.audit
					.filter((a) => a.tenantId === t.id)
					.slice(-limit)
					.reverse(),
			);
		}
		if (p === "/api/aggregates" && req.method === "GET") {
			const t = needTenant(req, res);
			if (!t) return;
			const sessions = store.listSessions(t.id);
			const approvals = store.listApprovals(t.id);
			const tasks = store.listTasks(t.id);
			const meter = gateway.meter.filter((m) => m.tenantId === t.id);
			return json(res, 200, {
				tenantId: t.id,
				sessions: sessions.length,
				sideChats: sessions.filter((s) => s.parentId).length,
				approvals: {
					pending: approvals.filter((a) => a.status === "pending").length,
					approved: approvals.filter((a) => a.status === "approved").length,
					denied: approvals.filter((a) => a.status === "denied").length,
				},
				tasks: {
					total: tasks.length,
					done: tasks.filter((x) => x.status === "done").length,
					objectives: tasks.filter((x) => x.objectivePrompt).length,
				},
				usage: {
					calls: meter.length,
					inputTokens: meter.reduce(
						(n, m) => n + (m.usage?.inputTokens || 0),
						0,
					),
					outputTokens: meter.reduce(
						(n, m) => n + (m.usage?.outputTokens || 0),
						0,
					),
					errors: meter.filter((m) => !m.ok).length,
				},
				agents: store.listAgents().length,
				pushSubscriptions: store.listPushSubs().length,
			});
		}

		// Tenant-generated PWA manifest (docs/UI_PARITY_SYSTEM.md §6 named gap,
		// closed 2026-12-09): a branded install must read the TENANT's name,
		// not the hardcoded platform name. This runs pre-auth because the
		// browser fetches the manifest before any login. Resolution order:
		//   1. Host header matching a tenant's whitelabel `domain` (the real
		//      multi-tenant key - a branded domain gets its branded manifest),
		//   2. `?tenant=<id>` (explicit, used by tests and shared links),
		//   3. the generic static file (frontend/manifest.webmanifest) for the
		//      platform's own host - parity default, unchanged behavior.
		// Parity discipline holds regardless of brand: theme_color and
		// background_color stay the real first paint (#ffffff) - a brand color
		// leaking into browser chrome is exactly the seam the PWA budget fixed.
		if (p === "/manifest.webmanifest" && req.method === "GET") {
			const host = String(req.headers.host || "").toLowerCase().split(":")[0];
			const wantId = new URL(req.url, "http://x").searchParams.get("tenant");
			let t = null;
			if (wantId) t = store.getTenant(wantId);
			else if (host)
				t = (store.listTenants() || []).find(
					(x) => String(x.domain || "").toLowerCase() === host,
				) || null;
			if (!t) {
				// Generic default: serve the static file verbatim.
				const generic = normalize(join(FRONTEND, "manifest.webmanifest"));
				if (existsSync(generic)) {
					res.writeHead(200, {
						"content-type": MIME[".webmanifest"],
						"cache-control": "no-cache",
						...SECURITY_HEADERS,
					});
					return res.end(await readFile(generic));
				}
			}
			const base = JSON.parse(
				await readFile(join(FRONTEND, "manifest.webmanifest"), "utf8"),
			);
			const manifest = {
				...base,
				name: t?.brand?.displayName || base.name,
				// short_name has a ~12-char budget on most launchers; the logo
				// text (1-2 letters) or a trimmed display name keeps it tight.
				short_name: t?.brand?.logoText || String(t?.brand?.displayName || base.short_name).slice(0, 12),
				description: t
					? `${t.brand?.displayName || t.name} — powered by AngelAgent.`
					: base.description,
			};
			res.writeHead(200, {
				"content-type": MIME[".webmanifest"],
				"cache-control": "no-cache",
				...SECURITY_HEADERS,
			});
			return res.end(JSON.stringify(manifest, null, 2));
		}

		// Crawl surface (QA audit finding 2026-12-09: both 404'd): robots.txt +
		// a sitemap of the five SPA areas. Views are in-page sections, so the
		// ?view= deep links wired in frontend/app.js make each area a real URL a
		// crawler can fetch — hash routes would NOT be sitemap-legal (crawlers
		// drop fragments). locs are built from the request Host so whitelabel
		// domains get self-referential sitemaps instead of a canonical leak.
		if (p === "/robots.txt" || p === "/sitemap.xml") {
			const host = String(req.headers.host || "unitedbeats.net").replace(
				/[^a-z0-9.:[\]-]/gi,
				"",
			);
			if (p === "/robots.txt") {
				res.writeHead(200, {
					"content-type": "text/plain; charset=utf-8",
					"cache-control": "no-cache",
					...SECURITY_HEADERS,
				});
				return res.end(
					`User-agent: *\nAllow: /\n\nSitemap: https://${host}/sitemap.xml\n`,
				);
			}
			const views = ["signup", "console", "automate", "memory", "admin"];
			const locs = [
				`https://${host}/`,
				...views.map((v) => `https://${host}/?view=${v}`),
			];
			const body =
				'<?xml version="1.0" encoding="UTF-8"?>\n' +
				'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
				locs.map((l) => `  <url><loc>${l}</loc></url>`).join("\n") +
				"\n</urlset>\n";
			res.writeHead(200, {
				"content-type": "application/xml; charset=utf-8",
				"cache-control": "no-cache",
				...SECURITY_HEADERS,
			});
			return res.end(body);
		}

		// static PWA frontend
		const rel = p === "/" ? "index.html" : p.replace(/^\//, "");
		const file = normalize(join(FRONTEND, rel));
		if (!file.startsWith(FRONTEND) || !existsSync(file))
			return json(res, 404, { error: "not found" });
		res.writeHead(200, {
			"content-type": MIME[extname(file)] || "application/octet-stream",
			// STALE-CLIENT FIX (2026-12-06 dual-agent audit): these responses had
			// NO cache headers, so browsers/proxies cached app.js heuristically and
			// kept serving old builds after deploys (Muse's external browser still
			// ran the pre-fix frontend hours after the fix was live). no-cache =
			// revalidate every load (cheap 304s) - correctness over heuristic cache
			// for a tiny SPA. The service worker is network-first as the second
			// layer; nginx also sends no-cache as the third.
			"cache-control": "no-cache",
			"content-security-policy": SPA_CSP,
			...SECURITY_HEADERS,
		});
		return res.end(await readFile(file));
	} catch (err) {
		return json(res, err.status || 500, { error: String(err?.message || err) });
	}
});

const port = Number(process.env.PORT || 4173);
// Optional scheduler loop (B5): ANGELAGENT_SCHEDULER_MS>0 runs a heartbeat
// tick for every tenant on that interval. Off by default (tests, dev).
const schedulerMs = Number(process.env.ANGELAGENT_SCHEDULER_MS || 0);
if (schedulerMs > 0) {
	const timer = setInterval(() => {
		for (const t of store.listTenants())
			runtime
				.heartbeat(t.id)
				.catch((err) => console.error("scheduler tick failed", err.message));
	}, schedulerMs);
	timer.unref();
}
// Listen only when this file is the entry script (tests import it without
// binding). Compare RESOLVED paths: process managers (pm2) may pass argv[1]
// as a path relative to cwd, which a literal comparison rejects.
// Listen unless this module was imported by the test runner (tests bind their
// own ephemeral port). Blocklist, not allowlist: process managers (pm2's
// fork-mode ProcessContainer wrapper) and future launchers import this module
// as argv[1] !== self while still expecting the server to bind.
const entry = process.argv[1] ? resolve(process.argv[1]) : "";
const entryIsTest = /\.test\.(js|mjs|cjs)$/.test(entry);
if (!entryIsTest) {
	server.listen(port, () =>
		console.log(
			`AngelAgent backend on http://localhost:${port} (tenant: demo, provider: mock)`,
		),
	);
	// WS push channel (§1.1 "persistent WebSocket link"): the worker connects
	// here and receives pushed messages in real-time. The broker broadcasts
	// every new secure message to all connected clients.
	const wsBroker = new WsBroker();
	attachWsBroker(server, wsBroker, "/ws");
	// broadcast new messages to WS clients (push replaces the 30s poll)
	const origAddSecureMessage = store.addSecureMessage.bind(store);
	store.addSecureMessage = (m) => {
		const result = origAddSecureMessage(m);
		try {
			wsBroker.broadcast({ type: "message", message: result });
		} catch {
			/* broadcast failures must not break the send path */
		}
		return result;
	};
} else {
	console.log("[boot] listen gate closed (test entry)");
}
export { server, store, runtime, messaging };
