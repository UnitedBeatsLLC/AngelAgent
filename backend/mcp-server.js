#!/usr/bin/env node
// AngelAgent as an MCP server (stdio transport): exposes AngelAgent's own
// surfaces as tools so any MCP client (kernel, Muse, etc.) can call them.
// Read-only by design. Data source: the same store file the API uses
// (ANGELAGENT_DB, default backend/data/angelagent.json; ANGELAGENT_TENANT picks
// the tenant, default 'demo').
// Run: node backend/mcp-server.js
import { createInterface } from 'node:readline';
import { Store } from './src/store.js';
import { VERSION } from './src/version.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const store = new Store(process.env.ANGELAGENT_DB || join(ROOT, 'backend', 'data', 'angelagent.json'));
const TENANT = process.env.ANGELAGENT_TENANT || 'demo';

const TOOLS = [
  { name: 'angelagent_sessions_list', description: 'List AngelAgent chat sessions (and side chats) for the tenant', inputSchema: { type: 'object', properties: {} } },
  { name: 'angelagent_memory_search', description: 'Hybrid keyword+vector search over tenant L2 memory facts', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'angelagent_approvals_list', description: 'List approval requests (pending/approved/denied) for the tenant', inputSchema: { type: 'object', properties: { status: { type: 'string' } } } },
  { name: 'angelagent_aggregates', description: 'Owner aggregates: sessions, approvals, tasks, token usage (no chat content)', inputSchema: { type: 'object', properties: {} } },
  { name: 'angelagent_agents_list', description: 'Secure-messaging agent registry (discovery)', inputSchema: { type: 'object', properties: {} } },
];

function callTool(name, args = {}) {
  switch (name) {
    case 'angelagent_sessions_list': return store.listSessions(TENANT);
    case 'angelagent_memory_search': return store.searchFacts(TENANT, String(args.query || ''));
    case 'angelagent_approvals_list': return store.listApprovals(TENANT, args.status || null);
    case 'angelagent_agents_list': return store.listAgents();
    case 'angelagent_aggregates': {
      const approvals = store.listApprovals(TENANT);
      return {
        sessions: store.listSessions(TENANT).length,
        approvals: { pending: approvals.filter(a => a.status === 'pending').length, total: approvals.length },
        tasks: store.listTasks(TENANT).length,
        agents: store.listAgents().length,
      };
    }
    default: throw new Error(`unknown tool: ${name}`);
  }
}

const rl = createInterface({ input: process.stdin });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\n');
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  try {
    if (method === 'initialize') return send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'angelagent', version: VERSION } } });
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      const data = callTool(params?.name, params?.arguments || {});
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] } });
    }
    if (id !== undefined) return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } });
  } catch (err) {
    if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32000, message: String(err?.message || err) } });
  }
});
