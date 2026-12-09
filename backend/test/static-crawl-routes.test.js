// Crawl-surface contract (v0.44.28) — the 2026-12-09 audit finding: robots.txt
// and sitemap.xml both 404'd on unitedbeats.net ("route enumeration currently
// depends on nav + code"). The five view URLs are real because frontend/app.js
// wires ?view= deep links (hash routes would NOT be fetchable by crawlers and
// are not sitemap-legal):
//
//   R-RB1: /robots.txt is 200 text/plain, allows crawling, names the sitemap.
//   R-SM1: /sitemap.xml is 200 XML listing the root + the five view areas,
//          exactly 6 absolute <loc> entries.
//   R-SM2: locs follow the REQUEST HOST — a whitelabel domain (the
//          excellegacyrealtygroup.site class) gets a self-referential sitemap
//          with zero unitedbeats.net canonical leak.
//
// Boot pattern: memory-role-visibility.test.js (local mode, fresh temp DB).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.ANGELAGENT_DB = join(mkdtempSync(join(tmpdir(), "agstatic-")), "db.json");
delete process.env.ANGELAGENT_PG;
const { server } = await import("../src/server.js");
await new Promise((r) => server.listen(0, r));

// Raw http (not fetch): the Host-header case must be reachable, and fetch
// treats Host as a forbidden header name.
const get = (path, host) =>
	new Promise((resolve) => {
		const req = http.get(
			{
				host: "127.0.0.1",
				port: server.address().port,
				path,
				headers: host ? { host } : {},
			},
			(res) => {
				let body = "";
				res.on("data", (c) => (body += c));
				res.on("end", () =>
					resolve({ status: res.statusCode, type: res.headers["content-type"] || "", body }),
				);
			},
		);
		req.on("error", () => resolve({ status: 0, type: "", body: "" }));
	});

test.after(() => server.close());

test("R-RB1 robots.txt serves, allows, names the sitemap", async () => {
	const r = await get("/robots.txt");
	assert.equal(r.status, 200);
	assert.match(r.type, /text\/plain/);
	assert.match(r.body, /User-agent: \*/);
	assert.match(r.body, /Allow: \//);
	assert.match(r.body, /Sitemap: https?:\/\/[^/]+\/sitemap\.xml/);
});

test("R-SM1 sitemap.xml lists the root and the five view areas", async () => {
	const r = await get("/sitemap.xml");
	assert.equal(r.status, 200);
	assert.match(r.type, /xml/);
	assert.match(r.body, /<urlset /);
	for (const v of ["signup", "console", "automate", "memory", "admin"])
		assert.ok(r.body.includes(`?view=${v}<`), `sitemap must list ${v}`);
	assert.equal((r.body.match(/<loc>/g) || []).length, 6, "root + five views");
	assert.ok(r.body.includes("<loc>https://"), "locs must be absolute");
});

test("R-SM2 sitemap locs follow the request host (whitelabel-safe)", async () => {
	const r = await get("/sitemap.xml", "excellegacyrealtygroup.site");
	assert.ok(r.body.includes("https://excellegacyrealtygroup.site/"), "host-scoped locs");
	assert.ok(!r.body.includes("unitedbeats.net"), "no canonical leak");
});