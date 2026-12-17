// Billing — the paid signup front door (owner ruling 2026-12-15, Tier 2 #13).
//
// Ruled terms (do not improvise — a terms change is an owner decision):
//   $1 trial per TEAM (not per seat), up to 5 seats, 14 days, $1 charged at
//   trial start; then $50/seat/month or $500/seat/year. Easy cancellation is
//   shown at checkout, on the billing page, and on the accounts page.
//
// Shape: signup form -> plan step -> hosted Stripe Checkout -> payment
// verified SERVER-SIDE (checkout completion + signature-verified webhook)
// -> ONLY THEN provision (the existing provisionHierarchy path). Unpaid or
// abandoned checkouts never provision. The admission-token invite path
// (/api/tenants/provision) keeps working alongside; this is the public door.
//
// Config is ENV ONLY (never in repo/chat/reports):
//   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET,
//   STRIPE_PRICE_TRIAL, STRIPE_PRICE_SEAT_MONTHLY, STRIPE_PRICE_SEAT_ANNUAL
// Unconfigured = fail-closed: the config endpoint says so honestly and the
// checkout endpoint refuses (503) — no fake flow, no silent free signup.
// ANGELAGENT_STRIPE_API_BASE overrides the API base (tests point it at a
// local mock); ANGELAGENT_PUBLIC_BASE_URL overrides the success/cancel
// return base when the request Host is not the public one.
import { createHmac, timingSafeEqual } from "node:crypto";

export const TRIAL_DAYS = 14;
export const TRIAL_PRICE_TEXT = "$1";
export const SEAT_MONTHLY_TEXT = "$50/seat/month";
export const SEAT_ANNUAL_TEXT = "$500/seat/year";
export const MAX_SEATS = 5;

export function billingTerms() {
	return {
		trialDays: TRIAL_DAYS,
		trialPrice: TRIAL_PRICE_TEXT,
		seatMonthly: SEAT_MONTHLY_TEXT,
		seatAnnual: SEAT_ANNUAL_TEXT,
		maxSeats: MAX_SEATS,
		summary:
			"$1 today starts a 14-day trial for your team (up to 5 seats). " +
			"After the trial, $50/seat/month or $500/seat/year. Cancel anytime — " +
			"cancelling during the trial means no further charge.",
	};
}

export function billingConfig(env = process.env) {
	const secretKey = env.STRIPE_SECRET_KEY || null;
	const webhookSecret = env.STRIPE_WEBHOOK_SECRET || null;
	const prices = {
		trial: env.STRIPE_PRICE_TRIAL || null,
		monthly: env.STRIPE_PRICE_SEAT_MONTHLY || null,
		annual: env.STRIPE_PRICE_SEAT_ANNUAL || null,
	};
	const configured = Boolean(
		secretKey && webhookSecret && prices.trial && prices.monthly && prices.annual,
	);
	return {
		configured,
		secretKey,
		webhookSecret,
		prices,
		apiBase: (env.ANGELAGENT_STRIPE_API_BASE || "https://api.stripe.com").replace(/\/$/, ""),
	};
}

// Minimal Stripe REST client (form-encoded, per Stripe's API). One seam for
// every outbound call so tests can point apiBase at a recording mock.
export async function stripeRequest(cfg, method, path, params = null) {
	const opts = {
		method,
		headers: { authorization: `Bearer ${cfg.secretKey}` },
		signal: AbortSignal.timeout(20000),
	};
	if (params) {
		opts.headers["content-type"] = "application/x-www-form-urlencoded";
		opts.body = new URLSearchParams(flattenParams(params)).toString();
	}
	const res = await fetch(`${cfg.apiBase}${path}`, opts);
	const data = await res.json().catch(() => ({}));
	if (!res.ok) {
		const msg = data?.error?.message || `stripe ${method} ${path} -> ${res.status}`;
		const err = new Error(msg);
		err.status = 502;
		err.stripeStatus = res.status;
		throw err;
	}
	return data;
}

// Stripe form encoding: nested objects -> key[sub]=v, arrays -> key[i][sub]=v.
function flattenParams(obj, prefix = "", out = {}) {
	for (const [k, v] of Object.entries(obj)) {
		const key = prefix ? `${prefix}[${k}]` : k;
		if (v === null || v === undefined) continue;
		if (Array.isArray(v)) {
			v.forEach((item, i) => {
				if (item && typeof item === "object")
					flattenParams(item, `${key}[${i}]`, out);
				else out[`${key}[${i}]`] = String(item);
			});
		} else if (typeof v === "object") flattenParams(v, key, out);
		else out[key] = String(v);
	}
	return out;
}

// One checkout session carrying BOTH charges in the ruled shape: the $1
// trial price as a one-time line item (charged immediately) and the seat
// price as the subscription, which itself trials for TRIAL_DAYS before its
// first invoice — so the customer pays $1 today and the seat price first
// lands on day 15.
export async function createCheckoutSession(cfg, { pendingId, plan, seats, baseUrl, customerEmail }) {
	const seatPrice = plan === "annual" ? cfg.prices.annual : cfg.prices.monthly;
	return stripeRequest(cfg, "POST", "/v1/checkout/sessions", {
		mode: "subscription",
		line_items: [
			{ price: cfg.prices.trial, quantity: 1 },
			{ price: seatPrice, quantity: seats },
		],
		subscription_data: {
			trial_period_days: TRIAL_DAYS,
			description:
				"AngelAgent by United Core — $1 trial (14 days), then per-seat plan. Cancel anytime.",
		},
		metadata: { pendingId },
		client_reference_id: pendingId,
		...(customerEmail ? { customer_email: customerEmail } : {}),
		success_url: `${baseUrl}/?checkout=success&session={CHECKOUT_SESSION_ID}`,
		cancel_url: `${baseUrl}/?checkout=cancelled`,
	});
}

export async function createPortalSession(cfg, { customerId, baseUrl }) {
	return stripeRequest(cfg, "POST", "/v1/billing_portal/sessions", {
		customer: customerId,
		return_url: `${baseUrl}/`,
	});
}

export async function cancelSubscriptionAtPeriodEnd(cfg, subscriptionId) {
	return stripeRequest(cfg, "POST", `/v1/subscriptions/${subscriptionId}`, {
		cancel_at_period_end: true,
	});
}

// Stripe webhook signature: header "t=<ts>,v1=<hex>[,v1=<hex>...]"; signed
// payload is "<t>.<rawBody>" under HMAC-SHA256 with the webhook secret.
// Timing-safe compare + a 5-minute tolerance, per Stripe's own guidance.
export function verifyWebhookSignature(cfg, rawBody, sigHeader, nowSec = Math.floor(Date.now() / 1000)) {
	if (!cfg.webhookSecret) return { ok: false, error: "webhook secret not configured" };
	if (!sigHeader) return { ok: false, error: "missing stripe-signature header" };
	let t = null;
	const v1s = [];
	for (const part of String(sigHeader).split(",")) {
		const [k, v] = part.split("=", 2);
		if (k === "t") t = Number(v);
		if (k === "v1") v1s.push(v);
	}
	if (!t || !v1s.length) return { ok: false, error: "malformed stripe-signature header" };
	if (Math.abs(nowSec - t) > 300) return { ok: false, error: "webhook timestamp outside tolerance" };
	const expected = createHmac("sha256", cfg.webhookSecret)
		.update(`${t}.${rawBody}`)
		.digest("hex");
	const expBuf = Buffer.from(expected);
	const match = v1s.some((v1) => {
		const b = Buffer.from(String(v1));
		return b.length === expBuf.length && timingSafeEqual(b, expBuf);
	});
	return match ? { ok: true } : { ok: false, error: "webhook signature mismatch" };
}

export function publicBaseUrl(req, env = process.env) {
	if (env.ANGELAGENT_PUBLIC_BASE_URL) return env.ANGELAGENT_PUBLIC_BASE_URL.replace(/\/$/, "");
	const proto = req.headers["x-forwarded-proto"] || "https";
	const host = req.headers["x-forwarded-host"] || req.headers.host || "unitedbeats.net";
	return `${proto}://${host}`;
}
