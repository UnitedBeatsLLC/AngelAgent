#!/usr/bin/env node
// tools/guest-exec.mjs — run a shell command inside a Cloud Hypervisor guest
// through the vsock guest agent's TCP relay (deploy/vsock-relay.py).
//
// The agent protocol: one shell line per connection; stdout is everything
// before the `__AGENT_DONE__:<exit>` marker. The host-side trust boundary is
// the vsock socket file — never expose the relay beyond localhost.
//
// Usage: node tools/guest-exec.mjs <relayPort> <shell command...>
//   node tools/guest-exec.mjs 8095 "psql -h /tmp -p 5433 -U angelagent angelagent -tA -c 'select 1'"
const net = require('node:net');

const port = Number(process.argv[2]);
const cmd = process.argv.slice(3).join(' ');
if (!port || !cmd) {
  console.error('usage: guest-exec.mjs <relayPort> <shell command...>');
  process.exit(2);
}

const s = net.connect(port, '127.0.0.1', () => s.write(cmd + '\n'));
let buf = '';
s.on('data', d => {
  buf += d.toString();
  const m = buf.match(/__AGENT_DONE__:(\d+)\n?/);
  if (m) {
    process.stdout.write(buf.slice(0, m.index));
    s.end();
    process.exit(Number(m[1]));
  }
});
s.on('error', e => {
  console.error('guest-exec:', e.message, '- is the relay up and the guest agent running?');
  process.exit(1);
});
// The immediate-close case is the classic "guest agent not up yet" signal —
// report it explicitly instead of exiting silently with empty output.
s.on('close', () => {
  if (!buf.includes('__AGENT_DONE__')) {
    console.error('guest-exec: connection closed without output (guest agent not running yet?)');
    process.exit(1);
  }
});
setTimeout(() => {
  console.error('guest-exec: timeout after 30s; partial output follows');
  process.stdout.write(buf);
  process.exit(1);
}, 30000);
