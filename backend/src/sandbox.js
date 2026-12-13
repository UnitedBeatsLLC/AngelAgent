// VM/sandbox manager (ARCHITECTURE.md #3, SPEC B3). Isolation tech is LOCKED:
// full VM per user (Cloud Hypervisor candidate). This host has no hypervisor
// (Windows, no KVM), so execution drivers are explicit:
//   - driver 'none' (default): contract only, execution disabled. Production
//     full-VM driver plugs in here on a Linux/KVM host.
//   - driver 'workspace' (ANGELAGENT_SANDBOX_DRIVER=workspace): DEV driver.
//     Each sandbox is an isolated workspace directory; commands run with a
//     timeout and a scrubbed environment inside it. This is a cell, not a VM:
//     never enable it for untrusted tenants.
// Snapshots copy the workspace tree; rollback restores it; pause blocks exec.
import { execFile } from "node:child_process";
import {
	CloudHypervisorClient,
	SupervisorClient,
	vmConfig,
} from "./hypervisor.js";
import { GuestAgentClient } from "./guest-agent.js";
import { existsSync, mkdirSync, cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const BASE =
	process.env.ANGELAGENT_WORKSPACES ||
	join(ROOT, "backend", "data", "workspaces");

// execGuestWithBootRetry: a fresh VM's guest agent may still be booting when
// the dashboard fires the first Run, and the relay answers that with a closed
// connection (surfaced as code:1 / "closed without output" or ECONNREFUSED).
// Retry only those specific not-ready signals with a short grace period so the
// common case (create -> immediately run) works; real command failures and
// genuine errors are never retried.
export async function execGuestWithBootRetry(
	command,
	client,
	{ attempts = 4, graceMs = 2500 } = {},
) {
	const notReady = (r) =>
		r && r.code === 1 && /closed without output/.test(r.stderr || "");
	const notReadyErr = (e) =>
		/ECONNREFUSED|ECONNRESET|closed/i.test(String(e?.message || e));
	for (let attempt = 0; ; attempt++) {
		try {
			const r = await client.exec(command);
			if (!notReady(r) || attempt >= attempts - 1) return r;
		} catch (err) {
			if (attempt >= attempts - 1 || !notReadyErr(err)) throw err;
		}
		await new Promise((r) => setTimeout(r, graceMs));
	}
}

export class SandboxManager {
	constructor(driver = process.env.ANGELAGENT_SANDBOX_DRIVER || "none") {
		this.driver = driver;
		this.sessions = new Map();
	}

	capabilities() {
		const enabled =
			this.driver === "workspace" || this.driver === "cloud-hypervisor";
		return {
			available: enabled,
			tech: "full-vm", // LOCKED 2026-11-25 (docs/SPEC.md); hypervisor candidate Cloud Hypervisor
			driver: this.driver,
			reason:
				this.driver === "workspace"
					? "workspace dev driver: per-user isolated directory cell (NOT a VM; dev only)"
					: this.driver === "cloud-hypervisor"
						? "Cloud Hypervisor driver (lifecycle via its REST API; in-guest exec needs a guest agent/sshd in the image)"
						: "Sandbox execution disabled - set ANGELAGENT_SANDBOX_DRIVER=workspace (dev cell) or cloud-hypervisor (real VM)",
			contract: [
				"create(userId)",
				"exec(sessionId, cmd)",
				"snapshot(sessionId)",
				"rollback(sessionId, snap)",
				"pause(sessionId)",
				"resume(sessionId)",
				"destroy(sessionId)",
			],
		};
	}

	dirFor(session) {
		return join(BASE, session.userId, session.id);
	}

	// Session listing for the dashboard Sandbox panel (GET /api/sandbox/sessions).
	// Snapshots are included so the UI can offer rollback targets without a
	// second round trip; embedding/paths are stripped to keep the response small.
	list() {
		return [...this.sessions.values()].map((s) => ({
			id: s.id,
			userId: s.userId,
			tenantId: s.tenantId || null,
			status: s.status,
			paused: !!s.paused,
			hypervisor: !!s.hypervisor,
			guestPort: s.guestPort || null,
			snapshots: s.snapshots.map((x) => ({ name: x.name, at: x.at })),
		}));
	}

	// portForTenant (TODO L136 wiring): resolve a tenant to its sandbox
	// session's in-VM Postgres port. Sessions carry the owning tenantId (set at
	// create); a tenant with no session, or a session with no guestPort, maps
	// to null so PgVectorStore falls back to the shared guestPort.
	portForTenant(tenantId) {
		if (!tenantId) return null;
		for (const s of this.sessions.values()) {
			if (s.tenantId === tenantId && typeof s.guestPort === "number")
				return s.guestPort;
		}
		return null;
	}

	chFor(session) {
		return session?.supervisorUserId
			? new SupervisorClient().clientFor(session.supervisorUserId)
			: new CloudHypervisorClient();
	}

	async create(userId, tenantId = null) {
		if (this.driver === "cloud-hypervisor" && process.env.CH_SUPERVISOR_URL) {
			// Multi-VM mode: the WSL supervisor spawns a dedicated VMM (own API
			// socket, vsock relay port, and persistent disk) for this user.
			const supervisor = new SupervisorClient();
			const record = await supervisor.create(userId, {
				cpus: Number(process.env.CH_CPUS || 1),
				memoryMb: Number(process.env.CH_MEMORY_MB || 512),
			});
			const session = {
				id: randomUUID(),
				userId,
				tenantId,
				status: "running",
				paused: false,
				snapshots: [],
				hypervisor: true,
				supervisorUserId: userId,
				guestPort: record.guestPort,
			};
			this.sessions.set(session.id, session);
			return session;
		}
		if (this.driver === "cloud-hypervisor") {
			const ch = new CloudHypervisorClient();
			const config = vmConfig({
				userId,
				kernelPath: process.env.CH_KERNEL,
				initramfsPath: process.env.CH_INITRAMFS || null,
				diskPath: process.env.CH_DISK_TEMPLATE
					? process.env.CH_DISK_TEMPLATE.replace("{userId}", userId)
					: null,
				cpus: Number(process.env.CH_CPUS || 2),
				memoryMb: Number(process.env.CH_MEMORY_MB || 2048),
				serialPath: process.env.CH_SERIAL_TEMPLATE
					? process.env.CH_SERIAL_TEMPLATE.replace("{userId}", userId)
					: null,
				vsockSocket: process.env.CH_VSOCK_TEMPLATE
					? process.env.CH_VSOCK_TEMPLATE.replace("{userId}", userId)
					: null,
			});
			await ch.createVm(config);
			await ch.boot();
			const session = {
				id: randomUUID(),
				userId,
				tenantId,
				status: "running",
				paused: false,
				snapshots: [],
				hypervisor: true,
			};
			this.sessions.set(session.id, session);
			return session;
		}
		if (this.driver !== "workspace")
			return { id: null, userId, tenantId, status: "disabled", ...this.capabilities() };
		const session = {
			id: randomUUID(),
			userId,
			tenantId,
			status: "running",
			paused: false,
			snapshots: [],
		};
		mkdirSync(this.dirFor(session), { recursive: true });
		this.sessions.set(session.id, session);
		return { ...session, dir: this.dirFor(session) };
	}

	async exec(sessionId, cmd, args = []) {
		const session = this.sessions.get(sessionId);
		if (!session) throw new Error("sandbox session not found");
		if (session.paused) throw new Error("sandbox is paused");
		if (session.hypervisor) {
			// In-guest exec goes through the guest agent (vsock relay). Without a
			// configured relay the honest answer is that exec is unavailable.
			if (
				!session.guestPort &&
				!process.env.CH_GUEST_AGENT_PORT &&
				!process.env.CH_GUEST_AGENT_HOST
			) {
				throw new Error(
					"in-guest exec requires the guest-agent relay (CH_GUEST_AGENT_PORT, see deploy/vsock-relay.py)",
				);
			}
			const command = [
				...(Array.isArray(cmd) ? cmd : String(cmd).split(" ").filter(Boolean)),
				...args,
			].join(" ");
			return execGuestWithBootRetry(
				command,
				new GuestAgentClient(
					session.guestPort ? { port: session.guestPort } : {},
				),
			);
		}
		if (this.driver !== "workspace")
			throw new Error(this.capabilities().reason);
		const command = Array.isArray(cmd)
			? cmd
			: String(cmd).split(" ").filter(Boolean);
		const [bin, ...rest] = command;
		const env = {
			PATH: process.env.PATH,
			SystemRoot: process.env.SystemRoot,
			TEMP: this.dirFor(session),
			HOME: this.dirFor(session),
		};
		return new Promise((resolve, reject) => {
			execFile(
				bin,
				[...rest, ...args],
				{
					cwd: this.dirFor(session),
					env,
					timeout: 30_000,
					maxBuffer: 64_000,
					shell: false,
					windowsHide: true,
				},
				(err, stdout, stderr) => {
					if (err && err.code === undefined && !stdout) return reject(err);
					resolve({
						code: err?.code ?? 0,
						stdout: String(stdout).slice(0, 8000),
						stderr: String(stderr).slice(0, 8000),
					});
				},
			);
		});
	}

	async snapshot(sessionId) {
		const session = this.sessions.get(sessionId);
		if (!session) throw new Error("sandbox session not found");
		if (session.hypervisor) {
			const ch = this.chFor(session);
			const name = `snap-${Date.now()}`;
			const destination = session.supervisorUserId
				? `file:///home/hyper/vmtest/users/${session.userId}-snaps/${name}`
				: `file:///var/lib/angelagent/snapshots/${session.userId}/${name}`;
			// Cloud Hypervisor snapshots a paused VM; resume afterwards either way.
			await ch.pause();
			try {
				await ch.snapshot(destination);
			} finally {
				await ch.resume().catch(() => {});
			}
			const snap = { name, destination, at: new Date().toISOString() };
			session.snapshots.push(snap);
			return snap;
		}
		if (this.driver !== "workspace")
			throw new Error(this.capabilities().reason);
		const name = `snap-${Date.now()}`;
		const target = join(BASE, session.userId, `${session.id}-snaps`, name);
		cpSync(this.dirFor(session), target, { recursive: true });
		session.snapshots.push({
			name,
			path: target,
			at: new Date().toISOString(),
		});
		return { name, at: session.snapshots.at(-1).at };
	}

	async rollback(sessionId, snapName) {
		const session = this.sessions.get(sessionId);
		if (!session) throw new Error("sandbox session not found");
		if (session.hypervisor) {
			const snap = session.snapshots.find((s) => s.name === snapName);
			if (!snap) throw new Error("snapshot not found");
			if (session.supervisorUserId) {
				const result = await new SupervisorClient().restore(
					session.supervisorUserId,
					snap.name,
				);
				session.paused = false;
				return {
					status: "restored",
					snapshot: snapName,
					destination: result.destination,
				};
			}
			const ch = this.chFor(session);
			const sourceUrl =
				snap.destination ||
				`file:///var/lib/angelagent/snapshots/${session.userId}/${snapName}`;
			await ch.shutdown().catch(() => {});
			await ch.deleteVm().catch(() => {});
			await ch.restore(sourceUrl);
			await ch.resume();
			session.paused = false;
			return {
				status: "restored",
				snapshot: snapName,
				destination: sourceUrl.replace("file://", ""),
			};
		}
		const snap = session.snapshots.find((s) => s.name === snapName);
		if (!snap || !existsSync(snap.path)) throw new Error("snapshot not found");
		rmSync(this.dirFor(session), { recursive: true, force: true });
		cpSync(snap.path, this.dirFor(session), { recursive: true });
		return { status: "rolled-back", snapshot: snapName };
	}

	async pause(sessionId) {
		const session = this.sessions.get(sessionId);
		if (!session) throw new Error("sandbox session not found");
		if (session.hypervisor) await this.chFor(session).pause();
		session.paused = true;
		return { status: "paused" };
	}

	// Resume undoes pause(). It exists because pause was previously one-way
	// (only rollback cleared it), which made the dashboard pause button a trap.
	async resume(sessionId) {
		const session = this.sessions.get(sessionId);
		if (!session) throw new Error("sandbox session not found");
		if (session.hypervisor && session.paused)
			await this.chFor(session).resume();
		session.paused = false;
		return { status: "running" };
	}

	async destroy(sessionId) {
		const session = this.sessions.get(sessionId);
		if (!session) return { status: "noop" };
		if (session.supervisorUserId) {
			await new SupervisorClient()
				.remove(session.supervisorUserId)
				.catch(() => {});
		} else if (session.hypervisor) {
			const ch = new CloudHypervisorClient();
			await ch.shutdown().catch(() => {});
			await ch.deleteVm().catch(() => {});
		}
		this.sessions.delete(sessionId);
		return { status: "destroyed" }; // workspace dir kept for audit; purge is an ops action
	}
}
