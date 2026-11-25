// VM/sandbox manager interface (ARCHITECTURE.md #3, PLAN P2).
// v1 ships the contract + a disabled-by-default local stub. Real isolation tech
// (microVM vs container vs full VM) and hosting are Robert-confirm decisions;
// nothing executes tenant code until Robert picks the isolation tech.
export class SandboxManager {
  constructor() { this.sessions = new Map(); }
  capabilities() {
    return {
      available: false,
      tech: null, // Robert-confirm: microvm | container | vm
      reason: 'Sandbox execution disabled - isolation tech is Robert-confirm (ARCHITECTURE.md open decisions)',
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
