/* global chrome */
// Popup: pairing + status. Talks only to the worker (chrome.runtime), which
// owns every key and every request - this file is UI only.
const status = document.getElementById("status");
const notice = document.getElementById("notice");

function refresh() {
	chrome.runtime.sendMessage({ type: "status" }, (s) => {
		if (!s) {
			status.textContent = "worker unavailable";
			return;
		}
		status.textContent = s.paired
			? `paired\nagent: ${s.agentId}\ntenant: ${s.tenantId}\noutbox pending: ${s.outbox}`
			: `not paired\nagent (pending): ${s.agentId || "…"}`;
		const broken = Object.entries(s.adapters || {})
			.filter(([, v]) => v.state === "broken")
			.map(([k]) => k);
		if (broken.length) status.textContent += `\nadapter-broken: ${broken.join(", ")}`;
		if (s.lastNotice?.text) {
			notice.className = "notice";
			notice.textContent = s.lastNotice.text;
		}
	});
}

document.getElementById("pair").onclick = () => {
	const code = document.getElementById("code").value.trim();
	if (!code) return;
	status.textContent = "pairing…";
	chrome.runtime.sendMessage({ type: "pair", code }, (r) => {
		if (!r?.ok) {
			notice.className = "notice";
			notice.textContent = r?.error || "pairing failed";
			status.textContent = "not paired";
			return;
		}
		refresh();
	});
};

refresh();

function forceAdapter(state) {
	const id = document.getElementById("adapterId").value.trim();
	if (!id) return;
	chrome.runtime.sendMessage({ type: "adapter-force", id, state }, () => refresh());
}
document.getElementById("forceBroken").onclick = () => forceAdapter("broken");
document.getElementById("forceOk").onclick = () => forceAdapter("ok");
