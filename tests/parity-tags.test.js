import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// §4 of docs/UI_PARITY_SYSTEM.md pins the gating contract: a beyond-parity
// surface ships tagged with data-ui="enhanced" in the SAME commit it lands,
// and the two exemption classes (superior-behind-parity, governance-mandated
// visibility) are deliberately NOT tagged. This suite pins both directions
// so neither drifts: gates that must exist exist, and surfaces that must
// stay visible are not gated.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = readFileSync(path.join(ROOT, 'frontend', 'index.html'), 'utf8');

test('cross-agent bus surface carries the §4 gate (matrix row 13)', () => {
  // The secure-messaging panel (agent registry + channels + signed messaging)
  // is beyond parity: reference chat products have no equivalent. The panel
  // div must be gated as a unit - the bureau-notice warning rides with it.
  const panelIdx = HTML.indexOf('Secure agent messaging');
  assert.ok(panelIdx > 0, 'secure-messaging heading present');
  const openIdx = HTML.lastIndexOf('<div class="panel"', panelIdx);
  assert.ok(openIdx > 0, 'panel container found');
  const tag = HTML.slice(openIdx, panelIdx);
  assert.match(
    tag,
    /data-ui="enhanced"/,
    'secure-messaging panel must be tagged data-ui="enhanced"',
  );
});

// The gate sits ON the elements themselves (not a wrapper div) - return the
// full opening tag enclosing the element that carries the given id.
function enclosingTag(html, id) {
  const idx = html.indexOf(`id="${id}"`);
  assert.ok(idx > 0, `${id} present`);
  const start = html.lastIndexOf('<', idx);
  const end = html.indexOf('>', idx);
  return html.slice(start, end + 1);
}

test('multi-model council controls carry the §4 gate (council row)', () => {
  for (const id of ['councilBtn', 'councilOut']) {
    const tag = enclosingTag(HTML, id);
    assert.match(tag, /data-ui="enhanced"/, `${id} must be gated`);
  }
});

test('exemption class 1 - superior-behind-parity stays visible', () => {
  // Memory search is a PARITY element (matrix row 8) with an ENHANCED
  // implementation behind it (hybrid keyword+vector). The search box must
  // NOT be tagged - the switch must never remove parity elements.
  const idx = HTML.indexOf('id="memSearchForm"');
  assert.ok(idx > 0, 'memory search form present');
  const openIdx = HTML.lastIndexOf('<form', idx);
  const tag = HTML.slice(openIdx, idx);
  assert.doesNotMatch(
    tag,
    /data-ui="enhanced"/,
    'memory search is a parity element - it must never be gated',
  );
});

test('exemption class 2 - governance-mandated visibility stays visible', () => {
  // Flow rules (PLAN.md P4) are a privacy contract: changes must be shown to
  // the employee before applying. The workspace config editor must NOT be
  // gated even though its density is beyond reference.
  const idx = HTML.indexOf('id="wsEditor"');
  assert.ok(idx > 0, 'workspace config editor present');
  const openIdx = HTML.lastIndexOf('<textarea', idx);
  const tag = HTML.slice(openIdx, idx);
  assert.doesNotMatch(
    tag,
    /data-ui="enhanced"/,
    'flow rules are a governance contract - they must never be gated',
  );
});
