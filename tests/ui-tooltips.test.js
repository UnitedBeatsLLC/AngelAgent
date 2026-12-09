import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Master directive §1/§5 "zero-ambiguity affordances": every button, link,
// toggle and input must be unambiguous — a clear label or a tooltip, with
// tooltips on icon-only buttons and toggles especially. This suite makes
// that a machine-checked contract over frontend/index.html instead of a
// promise: a control that ships unlabeled fails VERIFY.
//
// A control is "labeled" when any of these hold:
//   1. its own tag carries title= / aria-label= / placeholder=
//   2. it has visible text inside (button/select/textarea bodies)
//   3. it is wrapped in a <label> that carries a tooltip or visible text
//      (the repo's dominant pattern: <label title="..."><input ...> text</label>)
// Hidden inputs are exempt.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = readFileSync(path.join(ROOT, 'frontend', 'index.html'), 'utf8');

const CONTROL = /<(button|input|select|textarea)\b[^>]*>/g;

function isVisibleControl(tag) {
  return !/type="hidden"/.test(tag) && !/hidden(?:="")?/.test(tag);
}

function wrappingLabel(html, tagStart) {
  // Is the control inside a <label>...</label> span? Return that span.
  const open = html.lastIndexOf('<label', tagStart);
  if (open < 0) return '';
  const close = html.indexOf('</label>', tagStart);
  if (close < 0) return '';
  return html.slice(open, close);
}

function labeled(html, match) {
  const tag = match[0];
  const start = match.index;
  if (/title=|aria-label=|placeholder=/.test(tag)) return true;

  const kind = match[1];
  if (kind !== 'input') {
    const close = html.indexOf(`</${kind}>`, start);
    if (close > 0) {
      const inner = html.slice(start, close);
      if (reStripTags(inner).trim()) return true;
    }
  }

  // wrapping-label pattern: the label's own title or text labels the control
  const wrap = wrappingLabel(html, start);
  if (wrap && (/<label[^>]*title=/.test(wrap) || reStripTags(wrap).trim())) return true;

  return false;
}

function reStripTags(s) {
  return s.replace(/<[^>]+>/g, '');
}

test('every visible control in the dashboard has a label or tooltip', () => {
  const gaps = [];
  for (const m of HTML.matchAll(CONTROL)) {
    if (!isVisibleControl(m[0])) continue;
    if (!labeled(HTML, m)) gaps.push(m[0].slice(0, 80));
  }
  assert.deepEqual(
    gaps,
    [],
    `unlabeled controls (zero-ambiguity affordances rule):\n${gaps.join('\n')}`,
  );
});

test('the composer + icon button keeps its tooltip', () => {
  // The command discoverability case the rule calls out explicitly:
  // an icon-only button must explain itself.
  const idx = HTML.indexOf('id="composerPlus"');
  assert.ok(idx > 0, 'composerPlus present');
  const tag = HTML.slice(HTML.lastIndexOf('<button', idx), HTML.indexOf('>', idx));
  assert.match(tag, /title="/, 'icon button must carry a tooltip');
});
