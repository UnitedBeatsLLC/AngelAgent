// billing.test.js - the paid signup front door (owner ruling 2026-12-15,
// Tier 2 #13): form -> plan step -> hosted Stripe Checkout -> payment
// verified server-side (signature-verified webhook) -> ONLY THEN provision.
//
// Stripe is mocked at the HTTP boundary (ANGELAGENT_STRIPE_API_BASE points
// at a recording mock) — the suite's existing pattern: no live keys in
// tests, and the real $1 verification happens after the owner arms the
// deployment, as its own step. Pinned here:
//   - unconfigured deployment fails closed (503, honest error, no signup)
//   - checkout session carries the ruled amounts (trial $1 once + seat
//     price x seats, 14-day subscription trial) for BOTH plans
//   - nothing provisions before the webhook; a forged webhook is rejected
//   - a verified completion provisions exactly once (replay-safe), and the
//     one-time agent keys are claimable exactly once
//   - an expired checkout never provisions
//   - cancellation actually reaches Stripe (cancel_at_period_end) and the
//     billing record the accounts/billing surfaces read is maintained
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WH_SECRET = "whsec_test_secret";
const STRIPE_ENV = {
	STRIPE_SECRET_KEY: "sk_test_mock",
	STRIPE_WEBHOOK_SECRET: WH_SECRET,
	STRIPE_PRICE_TRIAL: "price_trial_1",
	STRIPE_PRICE_SEAT_MONTHLY: "price_monthly_50",
	STRIPE_PRICE_SEAT_ANNUAL: "price_annual_500",
};

function startMockStripe() {
	const calls = [];
	let sessionCounter = 0;
	const server = http.createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			const params = Object.fromEntries(new URLSearchParams(raw));
			calls.push({ method: req.method, path: req.url, params });
			res.setHeader("content-type", "application/json");
			if (req.url === "/v1/checkout/sessions") {
				sessionCounter += 1;
				const id = `cs_test_${sessionCounter}`;
				return res.end(JSON.stringify({ id, url: `https://checkout.stripe.test/pay/${id}` }));
			}
			if (req.url === "/v1/billing_portal/sessions")
				return res.end(JSON.stringify({ id: "bps_1", url: "https://billing.stripe.test/portal/xyz" }));
			if (/^\/v1\/subscriptions\//.test(req.url))
				return res.end(JSON.stringify({
					id: req.url.split("/").pop(),
					status: "active",
					cancel_at_period_end: params.cancel_at_period_end === "true",
					current_period_end: 1893456000,
				}));
			res.statusCode = 404;
			return res.end(JSON.stringify({ error: { message: "mock: unknown path" } }));
		});
	});
	return new Promise((resolve) =>
		server.listen(0, () => resolve({ server, calls, base: `http://127.0.0.1:${server.address().port}` })),
	);
}

async function boot({ configured, mock }) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-billing-"));
	process.env.ANGELAGENT_AUTH_TOKEN = `test-owner-${crypto.randomBytes(6).toString("hex")}`;
	process.env.ANGELAGENT_ADMISSION_TOKEN = "test-admission-token";
	process.env.ANGELAGENT_DB = path.join(dir, "db.json");
	if (configured) {
		Object.assign(process.env, STRIPE_ENV);
		process.env.ANGELAGENT_STRIPE_API_BASE = mock.base;
	} else {
		for (const k of Object.keys(STRIPE_ENV)) delete process.env[k];
		delete process.env.ANGELAGENT_STRIPE_API_BASE;
	}
	const { server } = await import(
		`../backend/src/server.js?boot=${crypto.randomBytes(6).toString("hex")}`
	);
	await new Promise((r) => server.listen(0, r));
	const base = `http://localhost:${server.address().port}`;
	const TOKEN = process.env.ANGELAGENT_AUTH_TOKEN;
	const request = async (p, o = {}) => {
		const res = await fetch(base + p, {
			...o,
			headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(o.headers || {}) },
		});
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	const raw = async (p, rawString, headers = {}) => {
		const res = await fetch(base + p, { method: "POST", headers, body: rawString });
		return { status: res.status, body: await res.json().catch(() => ({})) };
	};
	return { base, request, raw, close: () => new Promise((r) => server.close(r)) };
}

const hierarchy = (tenantId, businessName) => ({
	tenantId,
	businessName,
	contactEmail: "owner@example.com",
	layers: [
		{ id: "owner", kind: "owner", name: "Owner" },
		{ id: "assistant", kind: "role-agent", name: "Assistant", approver: "owner" },
	],
});

function signWebhook(payloadObj) {
	const raw = JSON.stringify(payloadObj);
	const t = Math.floor(Date.now() / 1000);
	const v1 = crypto.createHmac("sha256", WH_SECRET).update(`${t}.${raw}`).digest("hex");
	return { raw, header: `t=${t},v1=${v1}` };
}

const completedEvent = (sessionId) => ({
	type: "checkout.session.completed",
	data: { object: { id: sessionId, payment_status: "paid", customer: "cus_123", subscription: "sub_123" } },
});

test("unconfigured deployment fails closed: honest 503, no provision", async () => {
	const mock = await startMockStripe();
	const app = await boot({ configured: false, mock });
	try {
		const cfg = await app.request("/api/billing/config");
		assert.equal(cfg.status, 200);
		assert.equal(cfg.body.configured, false);
		const co = await app.request("/api/billing/checkout", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("nope-co", "Nope Co"), plan: "monthly", seats: 2 }),
		});
		assert.equal(co.status, 503);
		assert.match(co.body.error, /not configured/i);
		const t = await app.request("/api/tenant?tenant=nope-co");
		assert.equal(t.status, 404, "unconfigured checkout must never provision");
	} finally {
		await app.close();
		mock.server.close();
	}
});

test("paid flow: amounts pinned, provision only on verified webhook, claim once, cancel works", async () => {
	const mock = await startMockStripe();
	const app = await boot({ configured: true, mock });
	try {
		const cfg = await app.request("/api/billing/config");
		assert.equal(cfg.body.configured, true);
		assert.match(cfg.body.terms.summary, /\$1/);
		assert.match(cfg.body.terms.summary, /14-day/);

		// --- checkout (monthly, 3 seats): session shape carries ruled amounts
		const co = await app.request("/api/billing/checkout", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("acme-paid", "Acme Paid"), plan: "monthly", seats: 3 }),
		});
		assert.equal(co.status, 201, JSON.stringify(co.body));
		assert.ok(co.body.url && co.body.sessionId);
		const createCall = mock.calls.find((c) => c.path === "/v1/checkout/sessions");
		assert.ok(createCall, "stripe session creation reached the mock");
		assert.equal(createCall.params["line_items[0][price]"], "price_trial_1");
		assert.equal(createCall.params["line_items[0][quantity]"], "1");
		assert.equal(createCall.params["line_items[1][price]"], "price_monthly_50");
		assert.equal(createCall.params["line_items[1][quantity]"], "3");
		assert.equal(createCall.params["subscription_data[trial_period_days]"], "14");

		// --- nothing provisioned before payment verifies
		let t = await app.request("/api/tenant?tenant=acme-paid");
		assert.equal(t.status, 404);
		let st = await app.request(`/api/billing/status?session=${co.body.sessionId}`);
		assert.equal(st.body.state, "awaiting-payment");

		// --- forged webhook is rejected and provisions nothing
		const forged = await app.raw("/api/billing/webhook", JSON.stringify(completedEvent(co.body.sessionId)), {
			"content-type": "application/json",
			"stripe-signature": `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}`,
		});
		assert.equal(forged.status, 400);
		t = await app.request("/api/tenant?tenant=acme-paid");
		assert.equal(t.status, 404, "forged webhook must not provision");

		// --- verified completion provisions, with the billing record attached
		const ev = signWebhook(completedEvent(co.body.sessionId));
		const wh = await app.raw("/api/billing/webhook", ev.raw, {
			"content-type": "application/json",
			"stripe-signature": ev.header,
		});
		assert.equal(wh.status, 200, JSON.stringify(wh.body));
		assert.equal(wh.body.provisioned, "acme-paid");
		t = await app.request("/api/tenant?tenant=acme-paid");
		assert.equal(t.status, 200);
		const sub = await app.request("/api/billing/subscription?tenant=acme-paid");
		assert.equal(sub.body.billing.plan, "monthly");
		assert.equal(sub.body.billing.seats, 3);
		assert.equal(sub.body.billing.status, "trialing");
		assert.equal(sub.body.billing.customerId, "cus_123");
		assert.equal(sub.body.billing.subscriptionId, "sub_123");
		assert.ok(sub.body.billing.trialEnd, "trial end recorded");

		// --- one-time keys: claimable exactly once
		const claim = await app.request("/api/billing/claim", {
			method: "POST",
			body: JSON.stringify({ session: co.body.sessionId }),
		});
		assert.equal(claim.status, 200);
		assert.ok(Array.isArray(claim.body.agents) && claim.body.agents.length === 2);
		assert.ok(claim.body.agents.every((a) => a.privateKeyPem), "claim returns the one-time keys");
		const claim2 = await app.request("/api/billing/claim", {
			method: "POST",
			body: JSON.stringify({ session: co.body.sessionId }),
		});
		assert.equal(claim2.status, 409, "second claim must be refused");

		// --- webhook replay does not double-provision
		const agentsBefore = await app.request("/api/agents?tenant=acme-paid");
		const wh2 = await app.raw("/api/billing/webhook", ev.raw, {
			"content-type": "application/json",
			"stripe-signature": ev.header,
		});
		assert.equal(wh2.status, 200);
		const agentsAfter = await app.request("/api/agents?tenant=acme-paid");
		assert.equal(
			(agentsAfter.body.agents || agentsAfter.body || []).length,
			(agentsBefore.body.agents || agentsBefore.body || []).length,
			"replay must not mint new agents",
		);

		// --- annual plan carries the annual price
		const co2 = await app.request("/api/billing/checkout", {
			method: "POST",
			body: JSON.stringify({ hierarchy: hierarchy("beta-paid", "Beta Paid"), plan: "annual", seats: 5 }),
		});
		assert.equal(co2.status, 201);
		const annualCall = mock.calls.filter((c) => c.path === "/v1/checkout/sessions").pop();
		assert.equal(annualCall.params["line_items[1][price]"], "price_annual_500");
		assert.equal(annualCall.params["line_items[1][quantity]"], "5");

		// --- expired checkout never provisions
		const evExp = signWebhook({ type: "checkout.session.expired", data: { object: { id: co2.body.sessionId } } });
		const whExp = await app.raw("/api/billing/webhook", evExp.raw, {
			"content-type": "application/json",
			"stripe-signature": evExp.header,
		});
		assert.equal(whExp.status, 200);
		st = await app.request(`/api/billing/status?session=${co2.body.sessionId}`);
		assert.equal(st.body.state, "expired");
		t = await app.request("/api/tenant?tenant=beta-paid");
		assert.equal(t.status, 404, "expired checkout must not provision");

		// --- cancellation reaches Stripe and lands on the record
		const portal = await app.request("/api/billing/portal?tenant=acme-paid", { method: "POST", body: "{}" });
		assert.equal(portal.status, 200);
		assert.ok(portal.body.url, "portal session url returned");
		const cancel = await app.request("/api/billing/cancel?tenant=acme-paid", { method: "POST", body: "{}" });
		assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
		assert.equal(cancel.body.billing.status, "canceling");
		const cancelCall = mock.calls.find((c) => c.path === "/v1/subscriptions/sub_123");
		assert.ok(cancelCall, "cancel reached stripe");
		assert.equal(cancelCall.params.cancel_at_period_end, "true");
	} finally {
		await app.close();
		mock.server.close();
	}
});
