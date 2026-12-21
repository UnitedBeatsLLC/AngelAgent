#!/usr/bin/env node
// Repo verify gate: runs the full suites and prints the COMPLETE test counts.
// Exits nonzero unless tests>0 and fail==0 per suite. The point of this script
// is that nobody (human or agent) can claim green from a truncated tail ever
// again: the counts are parsed, printed, and asserted here.
//
// 2026-12-08: extended to the repo-root tests/ suite (15 files, 87 tests) which
// had been running ad hoc and was NOT gated - a green there could rot without
// blocking any deploy. Two suites run SEQUENTIALLY (their files each boot real
// servers on ephemeral ports; sequential keeps the two suites off each other's
// CPU while files within a suite stay node-test-runner parallel).
import { spawnSync, execSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// Strip ANSI SGR codes FIRST: the reporter decorates `tests 32` with color/dim
// escapes when it thinks it has a TTY, and decoration between the key and the
// number silently defeats the match (caught 2026-12-06 as a flaky VERIFY FAILED
// on a green suite). Parsing must see bare text.
// Accept both classic TAP comments (`# tests 70`) and Node 24+ default spec
// reporter (`ℹ tests 70`) - Node 22 -> 24 changed the non-TTY default format and
// broke this gate on 70/70-passing suites. Parse must never depend on one
// reporter's decoration again.
const parseCounts = (outRaw) => {
  const out = outRaw.replace(/\u001b\[[0-9;]*m/g, '');
  const grab = (key) => {
    const m = out.match(new RegExp(`^[^a-zA-Z0-9]*${key}\\s+(\\d+)`, 'm'));
    return m ? Number(m[1]) : null;
  };
  return { out, tests: grab('tests'), pass: grab('pass'), fail: grab('fail') };
};

// Suite timeout (2026-12-21): a test child that finishes its tests but never
// exits (an open handle - e.g. a ref'd setInterval started at module load)
// used to park this gate FOREVER: Dec 18/19 2026 two verify runs froze ~45h
// on adapter-test children pinned by the extension adapters' 30s health
// timer. The source fix lives in the code under test (the timer is unref'd);
// this timeout is only the safety net - fail LOUDLY instead of parking
// silently. Healthy suites complete in ~2 min; 15 min is a ceiling, not a
// target.
const SUITE_TIMEOUT_MS = 15 * 60 * 1000;

const runSuite = (label, cmd, args, cwd) => {
  // maxBuffer: the tests/ suite prints ~50KB of boot noise; the old 1MB default
  // silently truncates (and spawnSync then throws) on a verbose reporter run.
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
    timeout: SUITE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  if (r.error && r.error.code === 'ETIMEDOUT') {
    // On Windows the direct child is a cmd shell wrapping the test runner;
    // kill the whole tree so pinned test processes die with it instead of
    // being orphaned.
    if (process.platform === 'win32' && r.pid) {
      try {
        execSync(`taskkill /PID ${r.pid} /T /F`, { stdio: 'ignore' });
      } catch {}
    }
    const partial = (r.stdout || '') + (r.stderr || '');
    console.error(partial.slice(-2000));
    console.error(
      `VERIFY ${label}: SUITE TIMEOUT after ${SUITE_TIMEOUT_MS / 60000} min - a test process did not exit (open handle?). Treating as failure.`
    );
    process.exit(2);
  }
  const outRaw = (r.stdout || '') + (r.stderr || '');
  const { out, tests, pass, fail } = parseCounts(outRaw);
  if (tests === null || pass === null || fail === null) {
    console.error(out.slice(-2000));
    console.error(`VERIFY ${label}: could not parse test summary - treating as failure`);
    process.exit(2);
  }
  console.log(`VERIFY ${label}: tests=${tests} pass=${pass} fail=${fail}`);
  if (tests === 0 || fail !== 0 || pass !== tests) {
    console.error(out.slice(-3000));
    console.error(`VERIFY FAILED (${label})`);
    process.exit(1);
  }
};

// Suite 1: backend (npm test in testDir) - the original gate surface.
// Default 'backend' (2026-12-08): the old 'game' default was a stale
// template leftover - a bare `node tools/verify.mjs` searched for a
// nonexistent game suite and reported a parse failure that looked like a
// test regression. The real suite name is the honest default; passing an
// explicit dir still works for other checkouts.
const testDir = process.argv[2] || 'backend';
runSuite(testDir, 'npm', ['test'], testDir);

// Suite 2: repo-root tests/ - enumerated explicitly (shell-independent: cmd
// does not glob, and `node --test tests/` mis-parses the bare directory).
const rootTests = readdirSync('tests')
  .filter((f) => f.endsWith('.test.js'))
  .map((f) => join('tests', f));
if (rootTests.length > 0) {
  runSuite('tests/', 'node', ['--test', ...rootTests], '.');
}

console.log('VERIFY OK');
