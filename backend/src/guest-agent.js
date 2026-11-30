// Guest-agent client: runs one shell command inside a Cloud Hypervisor
// guest through the vsock relay (deploy/vsock-relay.py). The guest agent
// (deploy/guest/guest-agent.c) executes the line and appends a
// __AGENT_DONE__:<exit> marker; output is everything before it.
import { connect } from 'node:net';

export class GuestAgentClient {
  constructor({ host = process.env.CH_GUEST_AGENT_HOST || '127.0.0.1', port = Number(process.env.CH_GUEST_AGENT_PORT || 8089), timeoutMs = 30000 } = {}) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
  }

  exec(command) {
    const cmd = String(command || '').replace(/[\r\n]+/g, ' ').trim();
    if (!cmd) return Promise.reject(new Error('command required'));
    return new Promise((resolve, reject) => {
      const socket = connect(this.port, this.host);
      let buffer = '';
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('guest agent timeout')); }, this.timeoutMs);
      socket.on('connect', () => socket.write(cmd + '\n'));
      socket.on('data', chunk => {
        buffer += chunk.toString();
        const marker = buffer.match(/__AGENT_DONE__:(\d+)\n?/);
        if (marker) {
          clearTimeout(timer);
          socket.end();
          resolve({ code: Number(marker[1]), stdout: buffer.slice(0, marker.index).slice(0, 16000), stderr: '' });
        }
      });
      socket.on('end', () => {
        clearTimeout(timer);
        const marker = buffer.match(/__AGENT_DONE__:(\d+)\n?/);
        resolve(marker
          ? { code: Number(marker[1]), stdout: buffer.slice(0, marker.index).slice(0, 16000), stderr: '' }
          : { code: buffer ? 0 : 1, stdout: buffer.slice(0, 16000), stderr: buffer ? '' : 'guest agent closed without output' });
      });
      socket.on('error', err => { clearTimeout(timer); reject(err); });
    });
  }
}
