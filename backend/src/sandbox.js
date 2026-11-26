// VM/sandbox manager (ARCHITECTURE.md #3, SPEC B3). Isolation tech is LOCKED:
// full VM per user (Cloud Hypervisor candidate). This host has no hypervisor
// (Windows, no KVM), so execution drivers are explicit:
//   - driver 'none' (default): contract only, execution disabled. Production
//     full-VM driver plugs in here on a Linux/KVM host.
//   - driver 'workspace' (IRONBEAT_SANDBOX_DRIVER=workspace): DEV driver.
//     Each sandbox is an isolated workspace directory; commands run with a
//     timeout and a scrubbed environment inside it. This is a cell, not a VM:
//     never enable it for untrusted tenants.
// Snapshots copy the workspace tree; rollback restores it; pause blocks exec.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const BASE = process.env.IRONBEAT_WORKSPACES || join(ROOT, 'backend', 'data', 'workspaces');

export class SandboxManager {
  constructor(driver = process.env.IRONBEAT_SANDBOX_DRIVER || 'none') {
    this.driver = driver;
    this.sessions = new Map();
  }

  capabilities() {
    const enabled = this.driver === 'workspace';
    return {
      available: enabled,
      tech: 'full-vm', // LOCKED 2026-11-25 (docs/SPEC.md); hypervisor driver lands with B3 hosting
      driver: this.driver,
      reason: enabled
        ? 'workspace dev driver: per-user isolated directory cell (NOT a VM; dev only)'
        : 'Sandbox execution disabled - no hypervisor on this host; set IRONBEAT_SANDBOX_DRIVER=workspace for the dev cell driver',
      contract: ['create(userId)', 'exec(sessionId, cmd)', 'snapshot(sessionId)', 'rollback(sessionId, snap)', 'pause(sessionId)', 'destroy(sessionId)'],
    };
  }

  dirFor(session) { return join(BASE, session.userId, session.id); }

  async create(userId) {
    if (this.driver !== 'workspace') return { id: null, userId, status: 'disabled', ...this.capabilities() };
    const session = { id: randomUUID(), userId, status: 'running', paused: false, snapshots: [] };
    mkdirSync(this.dirFor(session), { recursive: true });
    this.sessions.set(session.id, session);
    return { ...session, dir: this.dirFor(session) };
  }

  async exec(sessionId, cmd, args = []) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('sandbox session not found');
    if (session.paused) throw new Error('sandbox is paused');
    if (this.driver !== 'workspace') throw new Error(this.capabilities().reason);
    const command = Array.isArray(cmd) ? cmd : String(cmd).split(' ').filter(Boolean);
    const [bin, ...rest] = command;
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: this.dirFor(session), HOME: this.dirFor(session) };
    return new Promise((resolve, reject) => {
      execFile(bin, [...rest, ...args], { cwd: this.dirFor(session), env, timeout: 30_000, maxBuffer: 64_000, shell: false, windowsHide: true }, (err, stdout, stderr) => {
        if (err && err.code === undefined && !stdout) return reject(err);
        resolve({ code: err?.code ?? 0, stdout: String(stdout).slice(0, 8000), stderr: String(stderr).slice(0, 8000) });
      });
    });
  }

  async snapshot(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('sandbox session not found');
    if (this.driver !== 'workspace') throw new Error(this.capabilities().reason);
    const name = `snap-${Date.now()}`;
    const target = join(BASE, session.userId, `${session.id}-snaps`, name);
    cpSync(this.dirFor(session), target, { recursive: true });
    session.snapshots.push({ name, path: target, at: new Date().toISOString() });
    return { name, at: session.snapshots.at(-1).at };
  }

  async rollback(sessionId, snapName) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('sandbox session not found');
    const snap = session.snapshots.find(s => s.name === snapName);
    if (!snap || !existsSync(snap.path)) throw new Error('snapshot not found');
    rmSync(this.dirFor(session), { recursive: true, force: true });
    cpSync(snap.path, this.dirFor(session), { recursive: true });
    return { status: 'rolled-back', snapshot: snapName };
  }

  async pause(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('sandbox session not found');
    session.paused = true;
    return { status: 'paused' };
  }

  async destroy(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return { status: 'noop' };
    this.sessions.delete(sessionId);
    return { status: 'destroyed' }; // workspace dir kept for audit; purge is an ops action
  }
}
