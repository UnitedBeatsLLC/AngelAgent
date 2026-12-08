/**
 * tools/qa-rig/diag-ext.mjs - one-shot diagnostic: dump edge://extensions from
 * the rig's throwaway instance so a failed --load-extension shows its reason
 * (manifest error, disabled, or policy conflict) instead of staying invisible.
 */
const CDP = "http://127.0.0.1:9333";

function cdpSession(ws) {
	let seq = 0;
	const pending = new Map();
	ws.addEventListener("message", (ev) => {
		const msg = JSON.parse(ev.data);
		if (msg.id && pending.has(msg.id)) {
			const { resolve: res, reject } = pending.get(msg.id);
			pending.delete(msg.id);
			msg.error ? reject(new Error(msg.error.message)) : res(msg.result);
			return;
		}
	});
	const send = (method, params = {}) =>
		new Promise((res, reject) => {
			const id = ++seq;
			pending.set(id, { resolve: res, reject });
			ws.send(JSON.stringify({ id, method, params }));
		});
	return { send };
}

async function main() {
	// Open a tab on edge://extensions and read what Edge reports.
	const r = await fetch(`${CDP}/json/new?${encodeURIComponent("edge://extensions/")}`, {
		method: "PUT",
	});
	const target = await r.json();
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((res, rej) => {
		ws.addEventListener("open", res, { once: true });
		ws.addEventListener("error", rej, { once: true });
	});
	const { send } = cdpSession(ws);
	await new Promise((r2) => setTimeout(r2, 2500)); // let the page render
	const out = await send("Runtime.evaluate", {
		expression: `document.body.innerText.slice(0, 4000)`,
		returnByValue: true,
	});
	console.log("=== edge://extensions ===");
	console.log(out.result?.value || "(empty)");
	ws.close();
}
main().catch((e) => {
	console.error("diag failed:", e);
	process.exit(1);
});
