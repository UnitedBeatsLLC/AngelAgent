#!/usr/bin/env node
// Repo verify gate: runs the full suite and prints the COMPLETE TAP counts.
// Exits nonzero unless tests>0 and fail==0. The point of this script is that
// nobody (human or agent) can claim green from a truncated tail ever again:
// the counts are parsed, printed, and asserted here.
import { spawnSync } from 'node:child_process';

const testDir = process.argv[2] || 'game';
const r = spawnSync('npm', ['test'], { cwd: testDir, encoding: 'utf8', shell: true });
const out = (r.stdout || '') + (r.stderr || '');
const m = out.match(/# tests (\d+)[\s\S]*?# pass (\d+)[\s\S]*?# fail (\d+)/);
if (!m) {
  console.error(out.slice(-2000));
  console.error('VERIFY: could not parse TAP summary - treating as failure');
  process.exit(2);
}
const [, tests, pass, fail] = m.map(Number);
console.log(`VERIFY ${testDir}: tests=${tests} pass=${pass} fail=${fail}`);
if (tests === 0 || fail !== 0 || pass !== tests) {
  console.error(out.slice(-3000));
  console.error('VERIFY FAILED');
  process.exit(1);
}
console.log('VERIFY OK');
