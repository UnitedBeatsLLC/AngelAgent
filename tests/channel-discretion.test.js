// tests/channel-discretion.test.js — per-channel discretion policy
// (docs/MUSE_INTERNALS.md §1.6, DISCRETION.md analog per channel).
//
//   C-D1: a new channel seeds the DEFAULT section (platform baseline) and an
//         empty user-rules section.
//   C-D2: a user rule is recorded VERBATIM (the rule itself, not a summary).
//   C-D3: a repeated approval of the same `kind` promotes that kind to
//         `standing: true`, scoped to that channel only.
//   C-D4: an outsider cannot read or record on the channel (observation gate).
//   C-D5: observing coordinators can read the policy (hierarchy respects it).
//   C-D6: legacy channels without a discretion object normalize to the
//         default shape on read (no crash, no silent drop).
//   C-D7: the prompt contract names per-channel discretion (source pin).
//
// Boot: real Store on a temp file + MessagingService (same pattern as
// backend/test/kernel.test.js messaging cases, without the HTTP layer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "../backend/src/store.js";
import {
	MessagingService,
	DISCRETION_DEFAULTS,
	emptyDiscretion,
	normalizeDiscretion,
	generateIdentity,
} from "../backend/src/messaging.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");

function boot() {
	const store = new Store(
		join(mkdtempSync(join(tmpdir(), "chan-discretion-")), "db.json"),
	);
	const svc = new MessagingService(store);
	const a = generateIdentity();
	const b = generateIdentity();
	const c = generateIdentity();
	svc.registerAgent({
		id: "w1",
		publicKeyPem: a.publicKeyPem,
		role: "worker",
		tenantId: "demo",
	});
	svc.registerAgent({
		id: "w2",
		publicKeyPem: b.publicKeyPem,
		role: "worker",
		tenantId: "demo",
		coordinatorId: "w1",
	});
	svc.registerAgent({
		id: "outsider",
		publicKeyPem: c.publicKeyPem,
		role: "worker",
		tenantId: "demo",
	});
	return { store, svc };
}

test("C-D1 new channel seeds the default section + empty user rules", () => {
	const { svc } = boot();
	const ch = svc.createChannel({
		name: "team",
		members: ["w1", "w2"],
		createdBy: "w1",
		tenantId: "demo",
	});
	assert.ok(ch.discretion, "channel carries a discretion object");
	assert.deepEqual(ch.discretion.defaults, DISCRETION_DEFAULTS);
	assert.deepEqual(ch.discretion.rules, []);
	const d = svc.discretionFor("w1", ch.id);
	assert.deepEqual(d.defaults, DISCRETION_DEFAULTS);
	assert.deepEqual(d.rules, []);
});

test("C-D2 user rule is recorded verbatim", () => {
	const { svc } = boot();
	const ch = svc.createChannel({
		name: "team",
		members: ["w1"],
		createdBy: "w1",
		tenantId: "demo",
	});
	const text =
		"Never forward the client's billing figures to anyone outside this room, including the owner's spouse.";
	const { rule } = svc.recordDiscretionRule("w1", ch.id, {
		text,
		kind: "billing",
		recordedFrom: "user",
	});
	assert.equal(rule.text, text, "rule text is the user's own words, not a summary");
	assert.equal(rule.kind, "billing");
	assert.equal(rule.standing, false);
	assert.equal(rule.recordedFrom, "user");
	const d = svc.discretionFor("w1", ch.id);
	assert.equal(d.rules.length, 1);
	assert.equal(d.rules[0].text, text);
});

test("C-D3 repeated approval of the same kind becomes a standing rule", () => {
	const { svc } = boot();
	const ch = svc.createChannel({
		name: "team",
		members: ["w1"],
		createdBy: "w1",
		tenantId: "demo",
	});
	svc.recordDiscretionRule("w1", ch.id, {
		text: "Do not share revenue numbers in this channel.",
		kind: "billing",
	});
	svc.recordDiscretionRule("w1", ch.id, {
		text: "Also keep the pricing deck out of this room.",
		kind: "billing",
	});
	const d = svc.discretionFor("w1", ch.id);
	assert.equal(d.rules.length, 2);
	assert.ok(d.rules.every((r) => r.standing === true), "both billing rules are standing");
	// a different kind is NOT promoted by the billing approval
	svc.recordDiscretionRule("w1", ch.id, {
		text: "Do not mention the unreleased feature.",
		kind: "product",
	});
	const d2 = svc.discretionFor("w1", ch.id);
	assert.equal(d2.rules.length, 3);
	assert.equal(d2.rules[2].standing, false, "first product rule is not standing");
});

test("C-D4 outsider cannot read or record discretion", () => {
	const { svc } = boot();
	const ch = svc.createChannel({
		name: "team",
		members: ["w1"],
		createdBy: "w1",
		tenantId: "demo",
		topic: "shared-work",
	});
	assert.throws(() => svc.discretionFor("outsider", ch.id), /not a member/);
	assert.throws(
		() => svc.recordDiscretionRule("outsider", ch.id, { text: "sneak" }),
		/not a member/,
	);
});

test("C-D5 observing coordinators can read the policy", () => {
	const { svc } = boot();
	// w1 is w2's coordinator, so w1 observes w2's channel (canObserve walk)
	const ch = svc.createChannel({
		name: "team",
		members: ["w2"],
		createdBy: "w2",
		tenantId: "demo",
	});
	const d = svc.discretionFor("w1", ch.id);
	assert.ok(d, "coordinator can read the policy");
	assert.equal(d.defaults.length, DISCRETION_DEFAULTS.length);
});

test("C-D6 legacy channel without discretion normalizes on read", () => {
	const { store, svc } = boot();
	store.putChannel({
		id: "legacy-1",
		name: "legacy",
		kind: "group",
		topic: "shared-work",
		tenantId: "demo",
		members: ["w1"],
		createdBy: "w1",
		createdAt: new Date().toISOString(),
		// no discretion field at all
	});
	const d = svc.discretionFor("w1", "legacy-1");
	assert.deepEqual(d.defaults, DISCRETION_DEFAULTS);
	assert.deepEqual(d.rules, []);
	// normalizeDiscretion is also total on garbage
	assert.deepEqual(normalizeDiscretion(null).defaults, DISCRETION_DEFAULTS);
	assert.deepEqual(normalizeDiscretion({ rules: "nope" }).rules, []);
	assert.deepEqual(emptyDiscretion().rules, []);
});

test("C-D7 prompt contract names per-channel discretion", () => {
	const tenant = readFileSync(join(repoRoot, "backend/src/tenant.js"), "utf8");
	assert.ok(
		/discretion policy/i.test(tenant),
		"PLATFORM_CORE_PROMPT names the per-channel discretion policy",
	);
	const sys = readFileSync(join(repoRoot, "docs/SYSTEM_PROMPT.md"), "utf8");
	assert.ok(
		/discretion policy/i.test(sys),
		"SYSTEM_PROMPT.md names the per-channel discretion policy",
	);
	const msg = readFileSync(join(repoRoot, "docs/MESSAGING.md"), "utf8");
	assert.ok(
		/discretion/i.test(msg),
		"docs/MESSAGING.md documents per-channel discretion",
	);
});
