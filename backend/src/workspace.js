// B4 workspace config surface (SPEC): per-tenant home directory of config
// files, modeled on the Muse reference (AGENTS.md, SOUL.md, IDENTITY.md,
// USER.md, MEMORY.md, HEARTBEAT.md, TOOLS.md, PROACTIVE_PREFERENCES.md,
// SUBAGENTS_MONITORING.md) plus config/, hooks/, prompts/, memory/,
// goals/<slug>/, and cron.d-style schedules. Files live under
// ANGELAGENT_CONFIG_ROOT (default backend/data/config/<tenantId>/).
// The skills/tools manifest is fail-closed: an unknown scope reveals nothing.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const BASE = process.env.ANGELAGENT_CONFIG_ROOT || join(ROOT, 'backend', 'data', 'config');

export const WORKSPACE_FILES = [
  'AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md', 'MEMORY.md',
  'HEARTBEAT.md', 'TOOLS.md', 'PROACTIVE_PREFERENCES.md', 'SUBAGENTS_MONITORING.md',
];

const DEFAULTS = {
  'AGENTS.md': '# Agents\n\nHow agents in this tenant work together: coordinators route, role agents execute, every effectful action is approval-gated.\n',
  'SOUL.md': '# Soul\n\nThe tenant persona: voice, values, and how the assistant should feel to staff and customers.\n',
  'IDENTITY.md': '# Identity\n\nWho this assistant is for this business (name, role, boundaries).\n',
  'USER.md': '# User\n\nWhat the assistant should remember about how this business works day to day.\n',
  'MEMORY.md': '# Memory\n\nLong-lived facts the assistant should always carry (see also /api/memory).\n',
  'HEARTBEAT.md': '# Heartbeat\n\nWhat scheduled check-ins should cover, and when to stay quiet.\n',
  'TOOLS.md': '# Tools\n\nWhich tools this tenant uses and any local conventions for them.\n',
  'PROACTIVE_PREFERENCES.md': '# Proactive preferences\n\nWhat the assistant may do without asking, and what always needs a human first.\n',
  'SUBAGENTS_MONITORING.md': '# Subagent monitoring\n\nHow subagent work is reviewed before it reaches people.\n',
};

export class WorkspaceConfig {
  constructor(base = BASE) { this.base = base; }

  dirFor(tenantId) { return join(this.base, tenantId); }

  ensure(tenantId) {
    const dir = this.dirFor(tenantId);
    for (const sub of ['config', 'hooks', 'prompts', 'memory', 'goals', 'cron.d']) mkdirSync(join(dir, sub), { recursive: true });
    for (const [name, content] of Object.entries(DEFAULTS)) {
      const file = join(dir, name);
      if (!existsSync(file)) writeFileSync(file, content);
    }
    const manifest = join(dir, 'config', 'skills-manifest.json');
    if (!existsSync(manifest)) {
      writeFileSync(manifest, JSON.stringify({ skills: [{ name: 'core-assistant', scopes: ['owner', 'coordinator'] }], tools: [] }, null, 2));
    }
    return dir;
  }

  listFiles(tenantId) {
    this.ensure(tenantId);
    const dir = this.dirFor(tenantId);
    const out = [];
    const walk = (d, prefix = '') => {
      for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) walk(join(d, e.name), rel);
        else out.push(rel);
      }
    };
    walk(dir);
    return out;
  }

  safePath(tenantId, name) {
    const dir = this.dirFor(tenantId);
    const file = normalize(join(dir, name));
    if (!file.startsWith(dir)) throw new Error('path escapes workspace config');
    return file;
  }

  readFile(tenantId, name) {
    this.ensure(tenantId);
    const file = this.safePath(tenantId, name);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  }

  writeFile(tenantId, name, content) {
    this.ensure(tenantId);
    const file = this.safePath(tenantId, name);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, String(content));
    return { name, bytes: String(content).length };
  }

  readManifest(tenantId) {
    const raw = this.readFile(tenantId, 'config/skills-manifest.json');
    try { return JSON.parse(raw || '{}'); } catch { return { skills: [], tools: [] }; }
  }

  writeManifest(tenantId, manifest) {
    if (!manifest || typeof manifest !== 'object') throw new Error('manifest must be an object');
    this.writeFile(tenantId, 'config/skills-manifest.json', JSON.stringify(manifest, null, 2));
    return this.readManifest(tenantId);
  }

  // Files that feed the system prompt, in layer order.
  promptFiles(tenantId) {
    this.ensure(tenantId);
    const out = {};
    for (const name of ['IDENTITY.md', 'SOUL.md', 'AGENTS.md', 'USER.md', 'PROACTIVE_PREFERENCES.md']) {
      const text = this.readFile(tenantId, name);
      if (text) out[name] = text;
    }
    return out;
  }
}

// Fail-closed scoping: only entries explicitly scoped to `scope` are visible;
// an unknown scope (or a malformed manifest) reveals nothing.
export function visibleForScope(manifest, kind, scope) {
  const entries = Array.isArray(manifest?.[kind]) ? manifest[kind] : [];
  return entries.filter(e => Array.isArray(e?.scopes) && e.scopes.includes(scope)).map(e => e.name);
}
