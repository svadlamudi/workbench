// Accessibility guards over the whole of web/ (audit z8): what a screen reader is told stays the same
// everywhere. A field is never named by its placeholder alone (Z8-16): the words go as soon as
// something is typed. The browser half (test/browser/lenscases.js) checks the same on every screen as
// it draws. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const SOURCES = fs.readdirSync(WEB).filter(f => /\.(?:js|html)$/.test(f)).sort();
const read = f => fs.readFileSync(path.join(WEB, f), 'utf8');
const lineOf = (src, at) => src.slice(0, at).split('\n').length;

// TAG is an <input> or <textarea> tag written in html or a template, its attributes whole
const TAG = /<(input|textarea)\b((?:[^>"'`$]|"[^"]*"|'[^']*'|`[^`]*`|\$\{[^}]*\}|\$)*)>/g;
// placeholderOnly lists the fields src names by their placeholder alone, [tag, line] each: no
// aria-label, aria-labelledby or id (a <label for>), and no <label> around them
function placeholderOnly(src) {
  const out = [];
  for (const m of src.matchAll(TAG)) {
    const attrs = m[2];
    if (!/\bplaceholder\s*=/.test(attrs) || /\btype=["']?(?:checkbox|radio|hidden|file|range|button|submit)\b/.test(attrs)) continue;
    if (/\baria-label(?:ledby)?\s*=|\bid\s*=/.test(attrs)) continue;
    const before = src.slice(Math.max(0, m.index - 400), m.index);
    if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue;
    out.push([m[0].slice(0, 60), lineOf(src, m.index)]);
  }
  return out;
}

test('the field lint finds a field named by its placeholder alone, and passes a named one', () => {
  const rows = [
    ['<input class="q" placeholder="Search">', 1],
    ['`<textarea rows="3" placeholder="${hint}"></textarea>`', 1],
    ['<input class="q" aria-label="Search" placeholder="Search">', 0],
    ['<label for="x">Site</label><input id="x" placeholder="example.com">', 0],
    ['<label class="ds-check"><span>Site</span><input placeholder="example.com"></label>', 0],
    ['<input type="checkbox" placeholder="x">', 0],
    ['<input class="q">', 0],
  ];
  for (const [src, n] of rows) assert.strictEqual(placeholderOnly(src).length, n, src);
});

test('no field in web/ is named by its placeholder alone (Z8-16)', () => {
  const found = SOURCES.flatMap(f => placeholderOnly(read(f)).map(([tag, line]) => `${f}:${line} ${tag}`));
  assert.deepStrictEqual(found, []);
});

// One of several (Z8-15): a view switch is a tablist of tabs (aria-selected), a choice a radiogroup
// of radios (aria-checked), a toggle a button with aria-pressed (seg.js gives the groups their keys).
// aria-selected and aria-checked belong only to the roles that carry them, never to a plain button.
const ANY_TAG = /<([a-z][a-z0-9]*)\b((?:[^>"'`$]|"[^"]*"|'[^']*'|`[^`]*`|\$\{(?:[^{}]|\{[^{}]*\})*\}|\$)*)>/g;
const ROLE = /\brole=["'`]?([a-z]+|\$\{)/;
const SELECTS = new Set(['tab', 'option', 'row', 'gridcell', 'treeitem', 'columnheader', 'rowheader', '${']);
const CHECKS = new Set(['radio', 'checkbox', 'switch', 'menuitemcheckbox', 'menuitemradio', 'option', '${']);
function misused(f, src) {
  const out = [];
  for (const m of src.matchAll(ANY_TAG)) {
    const [, tag, attrs] = m, role = (ROLE.exec(attrs) || [])[1] || (tag === 'tr' ? 'row' : tag === 'option' ? 'option' : '');
    const cls = (/\bclass=["'`]([\w-]+)/.exec(attrs) || [])[1] || tag;
    if (/\baria-selected=/.test(attrs) && !SELECTS.has(role)) out.push(`${f}:${lineOf(src, m.index)} aria-selected on ${role || tag} (${cls})`);
    if (/\baria-checked=/.test(attrs) && !CHECKS.has(role) && tag !== 'input') out.push(`${f}:${lineOf(src, m.index)} aria-checked on ${role || tag} (${cls})`);
  }
  return out;
}

test('the role lint finds aria-selected or aria-checked on a plain button, and passes a tab, a radio and a row', () => {
  const rows = [
    ['<button data-tab="a" aria-selected="true">A</button>', 1],
    ['<button class="set-card" aria-checked="true">B</button>', 1],
    ['<button role="tab" aria-selected="false">A</button>', 0],
    ['<button role="radio" aria-checked="${on}">B</button>', 0],
    ['<tr class="r" aria-selected="true">', 0],
    ['<button role="switch" aria-checked="false"><i></i></button>', 0],
  ];
  for (const [src, n] of rows) assert.strictEqual(misused('x.js', src).length, n, src);
});

test('no file puts aria-selected or aria-checked on a role that does not carry it (Z8-15)', () => {
  assert.deepStrictEqual(SOURCES.flatMap(f => misused(f, read(f))), []);
});

// A menu or listbox button says whether its popup shows from the start (Z8-14): aria-expanded is
// written "false" with aria-haspopup, and ctxmenu.js flips it as the menu opens and shuts. A dialog's
// opener (aria-haspopup="dialog") is not a disclosure and carries none.
function unexpanded(f, src) {
  const out = [];
  for (const m of src.matchAll(ANY_TAG)) {
    const pop = /\baria-haspopup=["'`]?(true|menu|listbox|tree|grid)\b/.exec(m[2]);
    if (pop && !/\baria-expanded=/.test(m[2])) out.push(`${f}:${lineOf(src, m.index)} ${m[1]} (${(/\bclass=["'`]([\w-]+)/.exec(m[2]) || [])[1] || m[1]})`);
  }
  return out;
}

test('the popup lint finds a menu button without aria-expanded, and passes one with it and a dialog opener', () => {
  const rows = [
    ['<button class="rail-new" aria-haspopup="menu">', 1],
    ['`<button class="pa-more" data-pa="more" aria-haspopup="menu" title="${t}">`', 1],
    ['<button class="rail-new" aria-haspopup="menu" aria-expanded="false">', 0],
    ['<button id="tbPull" aria-haspopup="dialog">', 0],
    ['<button class="plain">', 0],
  ];
  for (const [src, n] of rows) assert.strictEqual(unexpanded('x.js', src).length, n, src);
});

test('no menu button in web/ is written without aria-expanded (Z8-14)', () => {
  assert.deepStrictEqual(SOURCES.flatMap(f => unexpanded(f, read(f))), []);
});

test('the page loads the one key handler of tablists and radiogroups', () => {
  assert.match(read('index.html'), /<script src="seg\.js"><\/script>/);
  const segutil = require('../web/seg.js');
  assert.deepStrictEqual(['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].map(k => segutil.to(k, 0, 3)), [1, 2, 1, 2, 0, 2, -1]);
  assert.deepStrictEqual(['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].map(k => segutil.to(k, 0, 3, 'horizontal')), [1, 2, -1, -1, 0, 2], 'a row: ← → only');
  assert.deepStrictEqual(['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].map(k => segutil.to(k, 0, 3, 'vertical')), [-1, -1, 1, 2], 'a column: ↑ ↓ only');
  assert.match(read('seg.js'), /^\s*addEventListener\('keydown'/m, 'seg.js listens on window, after any group\'s own document listener');
});

// docs/frontend.md › Arrows: the top-level views' tabs activate by hand, every other group on the arrow
test('the top tabs move the focus alone on an arrow; seg.js picks what its arrow lands on', () => {
  const shell = read('shell.js'), start = shell.indexOf("closest('#homeTabs [data-tab]');\n    if (!b || e.altKey");
  assert.ok(start > 0, "shell.js's top-tab key handler is where it was");
  const body = shell.slice(start, shell.indexOf('\n  });', start));
  assert.match(body, /\bto\.focus\(\)/, 'the arrow moves the focus');
  assert.doesNotMatch(body, /showTab\(|\.click\(\)/, 'and opens nothing: Enter or Space does (manual)');
  const seg = read('seg.js');
  assert.match(seg, /next\.focus\([^)]*\);\s*next\.click\(\);/, 'seg.js moves and picks (automatic)');
});
