// A§5 adapter-broken HYBRID (docs/A2A_EXTENSION_SPEC.md §5; ruled by
// Robert Dec 15, 2026). Pure state machine - no chrome/DOM deps - so the
// policy is testable outside the worker.
//
//   HARD failure (adapter root selectors absent): mark adapter-broken
//     immediately. The worker then stops signing/injecting for that
//     surface and sends a loud coordinator notice. Other surfaces are
//     unaffected.
//   SOFT failures (verify-after mismatch, timeouts): notice-only until
//     a repeat threshold (default 3 strikes), then mark broken.
//   AUTO-CLEAR: a successful re-probe (root present again, or any
//     successful sign) clears the broken state and the strike count.
//   OPERATOR: force either state at any time; a forced state holds
//     until the next probe/failure/force event re-evaluates it.
//
// Negative contract (from the ruling): a falsely-marked adapter
// recovers via re-probe; a broken one does not keep signing - the
// worker gates on isBroken() before every sign and every injection.

export function createAdapterHealth({ softThreshold = 3 } = {}) {
	const map = new Map();
	const blank = () => ({ state: "ok", softFailures: 0, since: null, forced: false });
	const get = (id) => map.get(id) || blank();
	return {
		isBroken(id) {
			return get(id).state === "broken";
		},
		state(id) {
			return { ...get(id) };
		},
		snapshot() {
			const out = {};
			for (const [k, v] of map) out[k] = { ...v };
			return out;
		},
		restore(snap) {
			map.clear();
			if (snap && typeof snap === "object")
				for (const [k, v] of Object.entries(snap)) map.set(k, { ...blank(), ...v });
		},
		recordHardFailure(id, at = Date.now()) {
			const cur = get(id);
			const changed = cur.state !== "broken";
			map.set(id, { state: "broken", softFailures: cur.softFailures, since: cur.since || at, forced: false });
			return { ...get(id), changed };
		},
		recordSoftFailure(id, at = Date.now()) {
			const cur = get(id);
			const softFailures = cur.softFailures + 1;
			const broken = cur.state === "broken" || softFailures >= softThreshold;
			map.set(id, {
				state: broken ? "broken" : "ok",
				softFailures,
				since: broken ? cur.since || at : cur.since,
				forced: false,
			});
			return { ...get(id), changed: broken && cur.state !== "broken", thresholdReached: broken };
		},
		recordSuccess(id) {
			const cur = get(id);
			const cleared = cur.state === "broken";
			if (cleared || cur.softFailures > 0) map.set(id, blank());
			return { cleared };
		},
		force(id, state, at = Date.now()) {
			const cur = get(id);
			map.set(id, {
				state,
				softFailures: state === "ok" ? 0 : cur.softFailures,
				since: state === "broken" ? cur.since || at : null,
				forced: true,
			});
			return { ...get(id) };
		},
	};
}
