// SQLite-backed Store (SPEC B2: dev/prod store behind the Store interface).
// Same API and JSON document shape as the JSON file store, persisted as one
// document row in SQLite (node:sqlite, Node >= 22.5). Swapping to a fully
// relational Postgres schema later only changes this file's internals.
// Select with ANGELAGENT_STORE=sqlite (file: ANGELAGENT_DB with .sqlite suffix).
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { Store, emptyDb } from './store.js';

export class SqliteStore extends Store {
  constructor(file) {
    super(null); // do not let the JSON loader/saver touch the sqlite file
    this.file = file;
    this.sqlite = new DatabaseSync(file);
    this.sqlite.exec('CREATE TABLE IF NOT EXISTS angelagent_db (key TEXT PRIMARY KEY, value TEXT)');
    const row = this.sqlite.prepare('SELECT value FROM angelagent_db WHERE key = ?').get('db');
    if (row?.value) {
      // Hydrate through emptyDb() - the schema's single source of truth.
      // (A hand-copied table list here silently dropped new tables like
      // pairing/connectorTokens and 500'd the connector API on the host.)
      try { this.db = { ...emptyDb(), ...JSON.parse(row.value) }; }
      catch { /* keep the empty db from super */ }
    }
  }

  save() {
    if (!this.sqlite) return;
    this.sqlite.prepare('INSERT INTO angelagent_db (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('db', JSON.stringify(this.db));
  }

  close() { this.sqlite?.close(); this.sqlite = null; }
}

export function isSqliteAvailable() {
  try { return typeof DatabaseSync === 'function' && existsSync(process.execPath); } catch { return false; }
}

export function readJsonDb(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}
