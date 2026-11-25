// VM/sandbox manager interface (ARCHITECTURE.md #3, PLAN P2, docs/SPEC.md).
// v1 ships the contract + a disabled-by-default local stub. Isolation tech is
// LOCKED (Robert, 2026-11-25): full VM per user. Hosting/hypervisor is still
// Robert-confirm; nothing executes tenant code until the VM manager lands (B3).
export class SandboxManager {
  constructor() { this.sessions = new Map(); }
  capabilities() {
    return {
      available: false,
      tech: 'full-vm', // LOCKED 2026-11-25 (docs/SPEC.md); manager not yet implemented
      reason: 'Sandbox execution disabled - full-VM manager not yet implemented (docs/SPEC.md phase B3)',
      contract: ['create(userId)', 'exec(sessionId, cmd)', 'snapshot(sessionId)', 'rollback(sessionId, snap)', 'pause(sessionId)', 'destroy(sessionId)'],
    };
  }
  async create(userId) {
    return { id: null, userId, status: 'disabled', ...this.capabilities() };
  }
  async exec() { throw new Error(this.capabilities().reason); }
  async snapshot() { throw new Error(this.capabilities().reason); }
  async rollback() { throw new Error(this.capabilities().reason); }
  async pause() { throw new Error(this.capabilities().reason); }
  async destroy() { return { status: 'noop' }; }
}
