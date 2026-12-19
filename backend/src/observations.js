// Fix 3 observation writer (TODO L116; ruled by Robert Dec 15, 2026:
// FULL capture, tenant-scoped, retention-capped; sampling is a config
// knob DEFAULTING TO FULL - a later knob-turn, not a build variant).
//
// Every verified surface.observation envelope accepted by the messaging
// layer is recorded in the tenant's own observation log. Reliability
// contract: the record write is part of acceptance - if it throws, the
// send fails visibly instead of silently losing the observation. The
// connector's idempotent re-deliveries converge through nonce dedupe
// AND re-attempt the record (recordObservation dedupes by message id),
// so a retry after a partial failure lands the record exactly once.

export function observationSampleRate(env = process.env) {
	const raw = Number(env.ANGELAGENT_OBSERVATION_SAMPLE);
	if (!Number.isFinite(raw)) return 1;
	return Math.min(1, Math.max(0, raw));
}

export function observationCap(env = process.env) {
	const raw = Number(env.ANGELAGENT_OBSERVATION_CAP);
	if (!Number.isFinite(raw) || raw <= 0) return 10000;
	return Math.floor(raw);
}

// Deterministic per-envelope sampling (FNV-1a over the message id): the
// same envelope always gets the same decision, so retries converge
// instead of flickering in and out of the log.
export function sampledIn(id, rate) {
	if (rate >= 1) return true;
	if (rate <= 0) return false;
	let h = 2166136261;
	const s = String(id);
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return ((h >>> 0) % 10000) / 10000 < rate;
}

// Record one accepted observation message. Returns { recorded } or
// { recorded: false, sampledOut: true }; store errors propagate to the
// caller on purpose (see the reliability contract above).
export function writeObservation(store, message, parsedBody) {
	if (!sampledIn(message.id, observationSampleRate())) {
		return { recorded: false, sampledOut: true };
	}
	const rec = {
		id: message.id,
		tenantId: message.tenantId || "default",
		channelId: message.channelId || null,
		sender: message.sender,
		recipients: message.recipients || [],
		topic: message.topic || null,
		deliveredVia: message.deliveredVia || [],
		at: message.at,
		envelopeTs: message.ts,
		origin:
			parsedBody?.origin || parsedBody?.adapter?.id || parsedBody?.adapter || null,
		body: parsedBody ?? null,
	};
	const inserted = store.recordObservation(rec, observationCap());
	return { recorded: Boolean(inserted), duplicate: !inserted };
}
