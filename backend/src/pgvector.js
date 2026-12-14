// Postgres-backed vector memory (SPEC B2 production target).
// Transport is the psql CLI (zero npm dependencies); the schema keeps
// embeddings in a REAL[] column so this works on a stock Postgres 18
// without the pgvector extension, and migrates to `vector(384)` + `<=>`
// distance unchanged when pgvector is installed (same table/columns).
// Enable with ANGELAGENT_PSQL (path to psql) + ANGELAGENT_PG_* connection env.
//
// TRANSPORT: 'psql' (default) runs psql on the host. 'guest' runs psql INSIDE
// the user's VM through the vsock guest agent (ANGELAGENT_PG_AGENT_PORT points
// at the agent's TCP relay) — that is the per-VM Postgres placement from
// docs/SPEC.md: the tenant's L2 memory physically lives in their own VM.
import { execFile } from "node:child_process";
import { embedText, cosine } from "./store.js";
import { GuestAgentClient } from "./guest-agent.js";

const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

export class PgVectorStore {
	constructor({
		psql = process.env.ANGELAGENT_PSQL || "psql",
		host = process.env.ANGELAGENT_PG_HOST || "127.0.0.1",
		port = Number(process.env.ANGELAGENT_PG_PORT || 55433),
		user = process.env.ANGELAGENT_PG_USER || "angelagent",
		db = process.env.ANGELAGENT_PG_DB || "angelagent",
		// Guest-transport knobs (ignored by the host transport):
		agentPort = process.env.ANGELAGENT_PG_AGENT_PORT
			? Number(process.env.ANGELAGENT_PG_AGENT_PORT)
			: null,
		guestAgent = null, // test injection seam; defaults to a real vsock client
		guestPsql = process.env.ANGELAGENT_PG_GUEST_PSQL ||
			"/usr/lib/postgresql/16/bin/psql",
		guestHost = process.env.ANGELAGENT_PG_GUEST_HOST || "/tmp", // in-guest unix socket dir
		guestPort = Number(process.env.ANGELAGENT_PG_GUEST_PORT || 5433),
		// Per-tenant guestPort routing (TODO L136): a function (tenantId) => port
		// that maps each tenant to its sandbox session's Postgres port. When
		// set, guest-transport calls route to the per-tenant port; when null,
		// all tenants share the single `guestPort` above (the legacy behavior).
		guestPortFor = null,
		// Exec timeout for the psql child. Injectable for the same reason as
		// guestAgent: the fault harness must exercise the kill path (a hanging
		// psql) in milliseconds, not wait out the 15s production default.
		timeoutMs = Number(process.env.ANGELAGENT_PG_TIMEOUT_MS || 15000),
		// pgvector dialect: "auto" probes for the installed extension at
		// ensureSchema time and picks native `vector(384)` + `<=>` distance when
		// present, else the stock-Postgres `REAL[]` + JS-cosine fallback. Force
		// one side with "pgvector" / "real" (test seam; "auto" is production).
		vector = "auto",
	} = {}) {
		this.psql = psql;
		this.args = [
			"-h",
			host,
			"-p",
			String(port),
			"-U",
			user,
			"-d",
			db,
			"-v",
			"ON_ERROR_STOP=1",
			"-At",
		];
		this.timeoutMs = timeoutMs;
		this.transport = agentPort || guestAgent ? "guest" : "psql";
		this.guestAgent =
			guestAgent ||
			(agentPort ? new GuestAgentClient({ port: agentPort }) : null);
		this.guestPsql = guestPsql;
		this.guestHost = guestHost;
		this.guestPort = guestPort;
		this.guestPortFor = guestPortFor;
		this._guestUser = user;
		this._guestDb = db;
		// Dialect state. "auto" means "not yet probed"; ensureSchema resolves it.
		// vectorEnabled is the flag server.js reads for the health payload.
		this.vectorMode = vector === "auto" ? "auto" : vector;
		this.vectorEnabled = vector === "pgvector";
	}

	// Probe for the installed pgvector extension. Detection is by type lookup
	// (`to_regtype('vector')`) rather than CREATE EXTENSION — installing an
	// extension is a superuser action and an ops decision, not something the
	// app should do silently at boot. A probe that errors (stub, permissions,
	// down database) fails soft to the REAL[] dialect.
	async _detectVector(tenantId = null) {
		if (this.vectorMode !== "auto") return this.vectorEnabled;
		try {
			const r = await this.run("SELECT to_regtype('vector')", tenantId);
			this.vectorEnabled = String(r).trim() === "vector";
		} catch {
			this.vectorEnabled = false;
		}
		this.vectorMode = this.vectorEnabled ? "pgvector" : "real";
		return this.vectorEnabled;
	}

	// Build the psql arg list for one call — the port is per-tenant when
	// `guestPortFor` resolves one, otherwise the shared default. A callback
	// that returns null/undefined (tenant has no dedicated VM) falls back to
	// the shared port rather than shipping `-p null` to psql.
	_guestArgs(tenantId) {
		const routed =
			tenantId && this.guestPortFor ? this.guestPortFor(tenantId) : null;
		const port = typeof routed === "number" ? routed : this.guestPort;
		return [
			"-h",
			this.guestHost,
			"-p",
			String(port),
			"-U",
			this._guestUser,
			"-d",
			this._guestDb,
			"-v",
			"ON_ERROR_STOP=1",
			"-tA",
		];
	}

	run(sql, tenantId = null) {
		if (this.transport === "guest") return this.runInGuest(sql, tenantId);
		return new Promise((resolve, reject) => {
			// A .mjs psql path runs through node (used by tests with a stub psql).
			const [cmd, prefix] = this.psql.endsWith(".mjs")
				? [process.execPath, [this.psql]]
				: [this.psql, []];
			execFile(
				cmd,
				[...prefix, ...this.args, "-c", sql],
				{ timeout: this.timeoutMs, windowsHide: true, maxBuffer: 4_000_000 },
				(err, stdout, stderr) => {
					if (err)
						return reject(
							new Error(
								`psql failed: ${String(stderr || err.message).slice(0, 300)}`,
							),
						);
					resolve(String(stdout).trim());
				},
			);
		});
	}

	// runInGuest: ship SQL into the VM as base64 and pipe it through psql there.
	// base64 (busybox has it) sidesteps shell quoting entirely — the guest agent
	// executes the line through a shell, so an inline SQL literal would need
	// double-layer escaping; the encoding removes that whole hazard class.
	async runInGuest(sql, tenantId = null) {
		const b64 = Buffer.from(sql, "utf8").toString("base64");
		const cmd = `echo ${b64} | base64 -d | ${this.guestPsql} ${this._guestArgs(tenantId).join(" ")} -f - 2>&1`;
		const r = await this.guestAgent.exec(cmd);
		if (r.code !== 0)
			throw new Error(
				`guest psql failed: ${String(r.stdout || "").slice(0, 300)}`,
			);
		return String(r.stdout).trim();
	}

	// ensureSchema: create the table in whichever dialect the probe selected,
	// and migrate a pre-existing REAL[] table up to vector(384) when pgvector
	// is now available (the header's "same table/columns" promise). The ALTER
	// is conditional on the column still being an array type — running it
	// against an already-migrated table would needlessly rewrite it.
	async ensureSchema(tenantId = null) {
		await this._detectVector(tenantId);
		const embType = this.vectorEnabled ? "vector(384)" : "REAL[]";
		await this.run(`CREATE TABLE IF NOT EXISTS angelagent_facts (
      tenant_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT '*', key TEXT NOT NULL, value TEXT NOT NULL,
      embedding ${embType} NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id, role, key))`, tenantId);
		if (this.vectorEnabled) {
			const col = await this.run(
				`SELECT data_type FROM information_schema.columns WHERE table_name = 'angelagent_facts' AND column_name = 'embedding'`,
				tenantId,
			);
			if (String(col).trim() === "ARRAY")
				await this.run(
					`ALTER TABLE angelagent_facts ALTER COLUMN embedding TYPE vector(384) USING embedding::vector(384)`,
					tenantId,
				);
		}
	}

	async health(tenantId = null) {
		try {
			return { ok: (await this.run("SELECT 1", tenantId)) === "1" };
		} catch (err) {
			return { ok: false, error: String(err?.message || err) };
		}
	}

	async indexFact({ tenantId, role = "*", key, value }) {
		const text = `${key} ${typeof value === "string" ? value : JSON.stringify(value)}`;
		const emb = embedText(text);
		// pgvector takes a text literal cast to vector; the stock path takes an
		// array literal cast to real[]. Same numbers, two dialects.
		const embLit = this.vectorEnabled
			? `'[${emb.join(",")}]'::vector`
			: `ARRAY[${emb.join(",")}]::real[]`;
		await this.run(`INSERT INTO angelagent_facts (tenant_id, role, key, value, embedding, updated_at)
      VALUES (${quote(tenantId)}, ${quote(role)}, ${quote(key)}, ${quote(typeof value === "string" ? value : JSON.stringify(value))}, ${embLit}, now())
      ON CONFLICT (tenant_id, role, key) DO UPDATE SET value = EXCLUDED.value, embedding = EXCLUDED.embedding, updated_at = now()`, tenantId);
	}

	// deleteFact (v0.44.12): the mirror delete the DELETE endpoint was missing.
	// Create dual-writes (store.putFact + indexFact) but delete wrote only the
	// store, so pg.search kept returning deleted facts (found live by
	// tools/qa-audit/crud-probe.mjs, 2026-12-09). Keyed exactly like indexFact's
	// PK (tenant_id, role, key) — 1:1 with the store's fact identity.
	async deleteFact({ tenantId, role = "*", key }) {
		await this.run(
			`DELETE FROM angelagent_facts WHERE tenant_id = ${quote(tenantId)} AND role = ${quote(role)} AND key = ${quote(key)}`,
			tenantId,
		);
	}

	// Hybrid search, same scoring contract as Store.searchFacts.
	// pgvector dialect computes the vector component in SQL with `<=>`
	// (cosine distance) so the native operator does the work; the stock
	// dialect keeps the JS cosine over a REAL[] round-trip. Keyword overlap
	// and the 0.5/0.5 blend stay in JS in both — the scoring contract is
	// unchanged, only where the distance comes from differs.
	async search(tenantId, query, role = "*", limit = 10) {
		const q = embedText(query);
		const rowsJson = this.vectorEnabled
			? await this.run(`SELECT COALESCE(json_agg(row_to_json(t)), '[]') FROM (
      SELECT tenant_id, role, key, value, 1 - (embedding <=> '[${q.join(",")}]'::vector) AS vec_sim
      FROM angelagent_facts WHERE tenant_id = ${quote(tenantId)}) t`, tenantId)
			: await this.run(`SELECT COALESCE(json_agg(row_to_json(t)), '[]') FROM (
      SELECT tenant_id, role, key, value, embedding FROM angelagent_facts WHERE tenant_id = ${quote(tenantId)}) t`, tenantId);
		// Guarded parse: a truncated/garbled response (host psql or guest agent)
		// must surface as a descriptive error, not a raw SyntaxError.
		let rows;
		try {
			rows = JSON.parse(rowsJson || "[]");
		} catch (err) {
			throw new Error(
				`fact rows were not valid JSON (${String(err.message)}): ${String(rowsJson).slice(0, 120)}`,
			);
		}
		const terms = new Set(
			String(query)
				.toLowerCase()
				.split(/[^a-z0-9]+/)
				.filter(Boolean),
		);
		return rows
			.filter((f) => f.role === role || f.role === "*" || role === "*")
			.map((f) => {
				const text = `${f.key} ${f.value}`.toLowerCase();
				const keyword =
					[...terms].filter((t) => text.includes(t)).length /
					Math.max(1, terms.size);
				const vector = this.vectorEnabled
					? Number(f.vec_sim || 0)
					: cosine(q, f.embedding || []);
				return {
					tenantId: f.tenant_id,
					role: f.role,
					key: f.key,
					value: f.value,
					score: Number((0.5 * keyword + 0.5 * Math.max(0, vector)).toFixed(4)),
				};
			})
			.filter((f) => f.score > 0)
			.sort((a, b) => b.score - a.score)
			.slice(0, limit);
	}
}
