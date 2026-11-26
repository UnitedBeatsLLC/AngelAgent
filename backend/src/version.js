// Single version source: VERSION.md at the repo root (first **x.y.z** token).
// Application code never hardcodes a version string.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export function readVersion() {
  try {
    const md = readFileSync(join(ROOT, 'VERSION.md'), 'utf8');
    return md.match(/\*\*(\d+\.\d+\.\d+)\*\*/)?.[1] || '0.0.0';
  } catch { return '0.0.0'; }
}

export const VERSION = readVersion();
