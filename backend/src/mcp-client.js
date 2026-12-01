// MCP client (Model Context Protocol, JSON-RPC 2.0): speak to external MCP
// servers so registered connectors become real tool sources. Zero-dependency
// per house style; two transports:
//   - stdio: spawn the server, newline-delimited JSON-RPC on stdin/stdout
//     (the MCP stdio framing — NOT LSP-style Content-Length headers).
//   - streamable HTTP: POST JSON-RPC to a URL; servers answer with either a
//     direct JSON body or a text/event-stream of `data:` frames (spec
//     2025-03-26 streamable HTTP). Batch arrays are not used (servers may
//     reject them; one request per POST is the compatible subset).
// Handshake order matters: initialize -> notifications/initialized -> then
// tools/list / tools/call. Timeouts everywhere: a hung external server must
// never wedge the backend.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const PROTOCOL_VERSION = '2025-03-26';

export class McpClient {
  // `stdio`: { command, args, env } spawns a local server.
  // `http`:  { url, headers } posts JSON-RPC (env-expanded headers stay out).
  constructor({ command = null, args = [], env = {}, url = null, headers = {}, timeoutMs = 10000, clientName = 'angelagent', clientVersion = '1' } = {}) {
    this.command = command;
    this.args = args;
    this.env = env;
    this.url = url;
    this.headers = headers;
    this.timeoutMs = timeoutMs;
    this.clientName = clientName;
    this.clientVersion = clientVersion;
    this.nextId = 1;
    this.pending = new Map(); // id -> {resolve, reject, timer}
    this.child = null;
    this.serverInfo = null;
    this.closed = false;
  }

  // ---- transports ----------------------------------------------------------
  _startStdio() {
    if (this.child) return;
    this.child = spawn(this.command, this.args, {
      env: { PATH: process.env.PATH, ...this.env }, // scrubbed env: no inherited secrets
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child.on('error', err => this._failAll(new Error(`mcp stdio spawn failed: ${err.message}`)));
    this.child.on('exit', code => {
      if (!this.closed) this._failAll(new Error(`mcp server exited early (code ${code})`));
    });
    // NDJSON framing: one JSON-RPC message per line (MCP stdio transport).
    this.rl = createInterface({ input: this.child.stdout });
    this.rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; } // tolerate stray output
      this._onMessage(msg);
    });
    this.child.stderr?.on('data', () => {}); // drained: server logs must not fill the pipe
  }

  _onMessage(msg) {
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const { resolve, reject, timer } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message || `mcp error ${msg.error.code}`));
      else resolve(msg.result);
    }
    // server-initiated requests/notifications are ignored in this MVP
    // (sampling/roots are client capabilities we do not advertise).
  }

  _failAll(err) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(err);
    }
    this.pending.clear();
  }

  async _send(method, params, { notification = false } = {}) {
    const msg = notification
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id: this.nextId++, method, params };
    if (this.url) return this._sendHttp(msg);
    this._startStdio();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.id);
        reject(new Error(`mcp ${method} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      if (!notification) this.pending.set(msg.id, { resolve, reject, timer });
      else { clearTimeout(timer); resolve(null); }
      this.child.stdin.write(JSON.stringify(msg) + '\n');
    });
  }

  async _sendHttp(msg) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...this.headers },
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (msg.method && msg.id === undefined) return null; // notification: fire and forget
    if (!res.ok) throw new Error(`mcp http ${res.status}`);
    const ctype = res.headers.get('content-type') || '';
    if (ctype.includes('text/event-stream')) {
      // Streamable HTTP: find the frame carrying OUR response id.
      const text = await res.text();
      for (const line of text.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try {
          const frame = JSON.parse(line.slice(5).trim());
          if (frame.id === msg.id) {
            if (frame.error) throw new Error(frame.error.message || 'mcp error');
            return frame.result;
          }
        } catch (err) {
          if (String(err.message) !== 'mcp error') continue; // malformed frame: skip
          throw err;
        }
      }
      throw new Error('mcp sse response missing');
    }
    const json = await res.json();
    if (json.error) throw new Error(json.error.message || 'mcp error');
    return json.result;
  }

  // ---- protocol ------------------------------------------------------------
  async connect() {
    const result = await this._send('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: this.clientName, version: this.clientVersion },
    });
    this.serverInfo = result?.serverInfo || null;
    await this._send('notifications/initialized', {}, { notification: true });
    return {
      protocolVersion: result?.protocolVersion || PROTOCOL_VERSION,
      serverInfo: this.serverInfo,
      capabilities: result?.capabilities || {},
    };
  }

  async listTools() {
    const tools = [];
    let cursor;
    do {
      const r = await this._send('tools/list', cursor ? { cursor } : {});
      tools.push(...(r?.tools || []));
      cursor = r?.nextCursor;
    } while (cursor); // servers paginate; follow nextCursor to exhaustion
    return tools;
  }

  async callTool(name, args = {}) {
    const r = await this._send('tools/call', { name, arguments: args });
    return r; // MCP content blocks ({content:[{type:'text',text}...]}) passed through
  }

  close() {
    this.closed = true;
    this._failAll(new Error('mcp client closed'));
    if (this.child) {
      try { this.child.stdin.end(); } catch { /* already gone */ }
      try { this.child.kill(); } catch { /* already gone */ }
      this.child = null;
    }
  }
}

// Build a client from a connector record. `mcp-stdio` connectors spawn a
// local command (connector.command + connector.args); everything else is an
// HTTP endpoint (connector.url). credentialsRef resolution stays in the vault
// layer — this client never sees raw secrets.
export function clientForConnector(connector) {
  if (connector.kind === 'mcp-stdio') {
    return new McpClient({ command: connector.command, args: connector.args || [] });
  }
  return new McpClient({ url: connector.url });
}

// Handshake probe: initialize + tools/list. Used by POST /api/connectors/{name}/test
// for MCP connectors (a bare HTTP GET cannot speak MCP). Never throws.
export async function probeMcp(connector) {
  const client = clientForConnector(connector);
  try {
    const init = await client.connect();
    const tools = await client.listTools();
    return {
      ok: true,
      server: init.serverInfo?.name || null,
      protocol: init.protocolVersion,
      toolCount: tools.length,
      tools: tools.slice(0, 10).map(t => t.name),
      at: new Date().toISOString(),
    };
  } catch (err) {
    return { ok: false, error: String(err?.message || err), at: new Date().toISOString() };
  } finally {
    client.close();
  }
}
