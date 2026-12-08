// tools/muse-peek.mjs — READ-ONLY thread-context check for the Muse tab (2026-12-08).
// WHY: the dual-agent audit directive requires confirming the Muse tab's conversation
// context BEFORE dispatching, so we never pollute an unrelated thread. This only
// evaluates DOM state; it types nothing.
import { withPage } from "./cdp.mjs";

await withPage("muse.ai", async (c) => {
	const r = await c.send("Runtime.evaluate", {
		expression: `(() => {
      const pick = (sel) => Array.from(document.querySelectorAll(sel)).map(e => (e.innerText || '').trim()).filter(Boolean);
      // conversation title candidates + the last few message snippets
      return JSON.stringify({
        title: document.title,
        headings: pick('h1, h2, [class*=title], [data-testid*=title]').slice(0, 4),
        recentText: pick('p, [class*=message], [class*=bubble], [data-testid*=message]').slice(-6),
        composerPresent: !!document.querySelector('textarea, [contenteditable="true"], [role="textbox"]'),
      });
    })()`,
		returnByValue: true,
	});
	console.log(r.result.value || r.result.description || "NO DATA");
});
