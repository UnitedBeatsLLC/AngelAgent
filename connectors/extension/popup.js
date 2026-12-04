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
