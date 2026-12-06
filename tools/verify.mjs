#!/usr/bin/env node
// Repo verify gate: runs the full suite and prints the COMPLETE test counts.
// Exits nonzero unless tests>0 and fail==0. The point of this script is that
// nobody (human or agent) can claim green from a truncated tail ever again:
// the counts are parsed, printed, and asserted here.
import { spawnSync } from 'node:child_process';

const testDir = process.argv[2] || 'game';
const r = spawnSync('npm', ['test'], { cwd: testDir, encoding: 'utf8', shell: true });
const outRaw = (r.stdout || '') + (r.stderr || '');
// Strip ANSI SGR codes FIRST: the reporter decorates `tests 32` with color/dim
// escapes when it thinks it has a TTY, and decoration between the key and the
// number silently defeats the match (caught 2026-12-06 as a flaky VERIFY FAILED
// on a green suite). Parsing must see bare text.
const out = outRaw.replace(/\u001b\[[0-9;]*m/g, '');
// Accept both classic TAP comments (`# tests 70`) and Node 24+ default spec
// reporter (`ℹ tests 70`) — Node 22 -> 24 changed the non-TTY default format and
// broke this gate on 70/70-passing suites. Parse must never depend on one
// reporter's decoration again.
const grab = (key) => {
  const m = out.match(new RegExp(`^[^a-zA-Z0-9]*${key}\\s+(\\d+)`, 'm'));
  return m ? Number(m[1]) : null;
};
const tests = grab('tests');
const pass = grab('pass');
const fail = grab('fail');
if (tests === null || pass === null || fail === null) {
  console.error(out.slice(-2000));
  console.error('VERIFY: could not parse test summary - treating as failure');
  process.exit(2);
}
console.log(`VERIFY ${testDir}: tests=${tests} pass=${pass} fail=${fail}`);
if (tests === 0 || fail !== 0 || pass !== tests) {
  console.error(out.slice(-3000));
  console.error('VERIFY FAILED');
  process.exit(1);
}
console.log('VERIFY OK');
