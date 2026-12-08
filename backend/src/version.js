// Single version source: VERSION.md at the repo root (first **x.y.z** token).
// Application code never hardcodes a version string.
//
// 2026-12-08 fix: this used to match ONLY the bold form `**x.y.z**`, but every
// lane writes VERSION.md as a PLAIN token (`0.43.31`), so the regex never hit
// and /api/health reported 0.0.0 from the fallback - for months of releases.
// Accept the first semver-shaped token however it is styled (plain or bold);
// the file holds nothing but the version, so the first match IS the version.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export function readVersion() {
  try {
    const md = readFileSync(join(ROOT, 'VERSION.md'), 'utf8');
    return md.match(/(\d+\.\d+\.\d+)/)?.[1] || '0.0.0';
  } catch { return '0.0.0'; }
}

export const VERSION = readVersion();
