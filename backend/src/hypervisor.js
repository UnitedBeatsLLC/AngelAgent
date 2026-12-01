// Cloud Hypervisor driver (SPEC B3, locked hypervisor candidate).
// Talks the Cloud Hypervisor REST API (normally over a unix socket on the
// VM host; here over HTTP when CH_API_URL is set, e.g. a WSL-hosted API).
// Lifecycle only: create/boot/pause/resume/snapshot/shutdown/delete.
// In-guest exec needs a guest agent or sshd - that is a guest-image concern,
// so exec() reports it honestly instead of pretending.
// On this Windows host the hypervisor runs inside WSL2 (/dev/kvm present);
// deploy/start-cloud-hypervisor.ps1 brings the API up there.
import { request as httpRequest } from 'node:http';

// Multi-VM mode: deploy/vm-supervisor.py runs one VMM per user inside WSL
// and proxies each VM's API. This client talks to one user's VM through it.
export class SupervisorClient {
  constructor({ baseUrl = process.env.CH_SUPERVISOR_URL || 'http://127.0.0.1:8090' } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async request(method, path, body = null) {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`vm-supervisor ${method} ${path} -> ${res.status}: ${data.error || ''}`);
    return data;
  }

  create(userId, opts = {}) { return this.request('POST', '/vms', { userId, ...opts }); }
  list() { return this.request('GET', '/vms'); }
  restore(userId, snapshot) { return this.request('POST', `/vms/${encodeURIComponent(userId)}/restore`, { snapshot }); }
  remove(userId) { return this.request('DELETE', `/vms/${encodeURIComponent(userId)}`); }
  clientFor(userId) { return new CloudHypervisorClient({ supervisorUrl: this.baseUrl, userId }); }
}

export class CloudHypervisorClient {
  constructor({ baseUrl = process.env.CH_API_URL || 'http://127.0.0.1:8088', socketPath = process.env.CH_API_SOCKET || null, supervisorUrl = null, userId = null } = {}) {
    this.baseUrl = (supervisorUrl || baseUrl).replace(/\/$/, '');
    this.socketPath = socketPath;
    this.apiPrefix = supervisorUrl ? `/vms/${encodeURIComponent(userId)}/api` : '';
  }

  call(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : null;
      const headers = { 'content-type': 'application/json', ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}) };
      const opts = this.socketPath
        ? { socketPath: this.socketPath, path, method, headers }
        : { method, headers, ...parseUrl(this.baseUrl + this.apiPrefix + path) };
      const req = httpRequest(opts, res => {
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => {
          if (res.statusCode >= 400) return reject(new Error(`cloud-hypervisor ${method} ${path} -> ${res.statusCode}: ${data.slice(0, 200)}`));
          try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({ raw: data }); }
        });
      });
      req.on('error', reject);
      req.setTimeout(15000, () => req.destroy(new Error('cloud-hypervisor timeout')));
      if (payload) req.write(payload);
      req.end();
    });
  }

  version() { return this.call('GET', '/api/v1/vmm.ping'); }
  createVm(config) { return this.call('PUT', '/api/v1/vm.create', config); }
  boot() { return this.call('PUT', '/api/v1/vm.boot'); }
  pause() { return this.call('PUT', '/api/v1/vm.pause'); }
  resume() { return this.call('PUT', '/api/v1/vm.resume'); }
  shutdown() { return this.call('PUT', '/api/v1/vm.shutdown'); }
  deleteVm() { return this.call('PUT', '/api/v1/vm.delete'); }
  snapshot(destinationUrl) { return this.call('PUT', '/api/v1/vm.snapshot', { destination_url: destinationUrl }); }
  restore(sourceUrl) { return this.call('PUT', '/api/v1/vm.restore', { source_url: sourceUrl }); }
  info() { return this.call('GET', '/api/v1/vm.info'); }
}

function parseUrl(url) {
  const u = new URL(url);
  return { hostname: u.hostname, port: Number(u.port || 80), path: u.pathname };
}

// Build the vm.create payload for one AngelAgent user VM: identityless boot
// from the shared kernel/initramfs plus the user's persistent disk image.
export function vmConfig({ userId, kernelPath, initramfsPath, diskPath, cpus = 2, memoryMb = 2048, cmdline = 'console=ttyS0 reboot=t panic=1', serialPath = null, vsockSocket = null }) {
  return {
    cpus: { boot_vcpus: cpus, max_vcpus: cpus },
    memory: { size: memoryMb * 1024 * 1024, shared: false },
    payload: { kernel: kernelPath, ...(initramfsPath ? { initramfs: initramfsPath } : {}), cmdline },
    disks: diskPath ? [{ path: diskPath, readonly: false }] : [],
    // File serial output lets the host verify guest boot markers; interactive
    // terminal access still belongs to the VM host tooling.
    serial: serialPath ? { mode: 'File', file: serialPath } : { mode: 'Tty' },
    console: { mode: 'Off' },
    ...(vsockSocket ? { vsock: { cid: 3, socket: vsockSocket } } : {}),
    net: [],
  };
}
