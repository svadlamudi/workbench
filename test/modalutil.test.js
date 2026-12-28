// Tests for web/modalutil.js, the rules of the one modal system: the five widths and the two-column step up, what a key means
// in a dialog, the footer rule, the keys shown in the buttons, the icon a question gets from its
// action's verb, the context line and where Tab goes. test/browser/confirmcases.js and the dialogs'
// own pages test the dialogs themselves. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/modalutil.js');

const web = f => fs.readFileSync(path.join(__dirname, '..', 'web', f), 'utf8');
const key = (k, o = {}) => ({ key: k, ...o });

test('there are five widths, M the one a dialog gets unasked', () => {
  assert.deepStrictEqual(u.SIZES, { s: 380, m: 480, l: 640, xl: 880, xxl: 1040 });
  assert.deepStrictEqual(['s', 'm', 'l', 'xl', 'xxl', 'xxxl', undefined].map(u.sizeOf), ['s', 'm', 'l', 'xl', 'xxl', 'm', 'm']);
  assert.deepStrictEqual(['l', 'xl', 'xxl'].map(u.widthOf), [640, 880, 1040]);
});

test('a list splits in two past 6 rows, a list of blocks from 4, a list read in order never', () => {
  const cases = [
    // [rows, opts, splits]
    [0, {}, false], [6, {}, false], [7, {}, true], [12, {}, true], [40, {}, true],
    [3, { block: true }, false], [4, { block: true }, true], [6, { block: true }, true],
    [12, { order: true }, false], [6, { block: true, order: true }, false], [6, { grid: true }, false], [7, { grid: true }, true],
  ];
  for (const [n, opts, want] of cases) assert.strictEqual(u.splits(n, opts), want, `${n} ${JSON.stringify(opts)}`);
});

test('a dialog steps up to XL when its list splits, and never back down (an XXL one stays XXL)', () => {
  const cases = [
    // [tier it has, rows, opts, tier it takes]
    ['m', 12, {}, 'xl'], ['m', 6, {}, 'm'], ['l', 7, {}, 'xl'], ['l', 3, { block: true }, 'l'], ['l', 4, { block: true }, 'xl'],
    ['s', 2, {}, 's'], ['xl', 2, {}, 'xl'], ['xl', 0, {}, 'xl'], ['m', 12, { order: true }, 'm'], ['xl', 12, { order: true }, 'xl'], ['l', 8, { grid: true }, 'xl'],
    ['xxl', 12, {}, 'xxl'], ['xxl', 4, { block: true }, 'xxl'],
  ];
  for (const [at, n, opts, want] of cases) assert.strictEqual(u.fitOf(at, n, opts), want, `${at} ${n} ${JSON.stringify(opts)}`);
});

test('two columns: the first takes the extra row; ← → go across a line, ↑ ↓ in reading order', () => {
  assert.deepStrictEqual([7, 8, 12, 13].map(u.linesOf), [4, 4, 6, 7]);
  // 7 rows: 0 1 2 3 down the first column, 4 5 6 down the second; row 3 has no neighbour across
  const cases = [
    [0, 7, 'ArrowRight', 4], [4, 7, 'ArrowLeft', 0], [2, 7, 'ArrowRight', 6], [3, 7, 'ArrowRight', -1], [6, 7, 'ArrowLeft', 2],
    [0, 7, 'ArrowLeft', -1], [5, 7, 'ArrowRight', -1], [3, 7, 'ArrowDown', 4], [4, 7, 'ArrowUp', 3], [0, 7, 'ArrowUp', -1], [6, 7, 'ArrowDown', -1],
    [5, 12, 'ArrowRight', 11], [11, 12, 'ArrowLeft', 5], [0, 7, 'Tab', -1],
  ];
  for (const [at, n, key, want] of cases) assert.strictEqual(u.across(at, n, key), want, `${at} of ${n}, ${key}`);
});

test('the stylesheet holds the same widths as tokens, each capped at the window less 48px, less 16px under 640px', () => {
  const css = web('modal.css');
  for (const [name, px] of Object.entries(u.SIZES)) assert.match(css, new RegExp(`--wm-${name}: ${px}px;`));
  for (const name of ['s', 'l', 'xl', 'xxl']) assert.match(css, new RegExp(`\\.wm-${name} \\{ width: min\\(var\\(--wm-${name}\\), var\\(--wm-room\\)\\); \\}`));
  assert.match(css, /--wm-room: calc\(100vw - 48px\);/);
  assert.match(css, /@media \(max-width: 639\.98px\) \{ :root \{ --wm-room: calc\(100vw - 16px\); \} \}/);
});

test('two columns are one class of modal.css, down then across, one column again in a narrow window; no dialog keeps a width of its own', () => {
  const css = web('modal.css');
  assert.match(css, /\.wm-cols\.wm-cols \{ display: grid; grid-auto-flow: column; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); grid-template-rows: repeat\(var\(--wm-lines, 1\), auto\);/);
  assert.match(css, /@media \(max-width: 665\.98px\) \{ :root \.modal\.wm\.wm \.wm-cols\.wm-cols \{ grid-auto-flow: row; grid-template-columns: minmax\(0, 1fr\); grid-template-rows: none; \} \}/);
  const leftovers = [['stacks.css', /\.sk-split \{ width/], ['terminal.css', /\.term-(close|end)[^{]*\{ width/], ['breakup.css', /860px/]];
  for (const [file, re] of leftovers) assert.doesNotMatch(web(file), re, file);
  for (const [file, re] of [['breakup.js', /adopt\(m, \{ size: 'xl'/], ['switchperf.js', /adopt\(m, \{ size: 'xl'/]]) assert.match(web(file), re, `${file} is XL always`);
});

test('⌘↵ is the action, ⇧⌘↵ the secondary, Esc cancels, Tab goes round', () => {
  const table = [
    [key('Enter', { metaKey: true }), 'action'], [key('Enter', { ctrlKey: true }), 'action'], [key('Enter', { metaKey: true, shiftKey: true }), 'secondary'],
    [key('Enter'), ''], [key('Enter', { shiftKey: true }), ''], [key('Enter', { metaKey: true, altKey: true }), ''],
    [key('Enter', { metaKey: true, repeat: true }), ''], [key('Enter', { metaKey: true, isComposing: true }), ''],
    [key('Escape'), 'cancel'], [key('Escape', { metaKey: true }), ''], [key('Tab'), 'next'], [key('Tab', { shiftKey: true }), 'prev'], [key('Tab', { ctrlKey: true }), ''],
    [key('x'), ''], [null, ''],
  ];
  for (const [e, want] of table) assert.strictEqual(u.keyOf(e), want, JSON.stringify(e));
});

test('plain Enter takes the action only in a one-line dialog that destroys nothing', () => {
  assert.strictEqual(u.plainEnter({ fields: 1 }), true);
  assert.strictEqual(u.plainEnter({}), true);
  assert.strictEqual(u.plainEnter({ danger: true }), false);
  assert.strictEqual(u.plainEnter({ fields: 2 }), false);
  assert.strictEqual(u.plainEnter({ fields: 1, multiline: true }), false);
});

test('the keys shown inside the buttons', () => {
  assert.deepStrictEqual(['cancel', 'action', 'secondary', 'done', ''].map(u.keyLabel), ['Esc', '⌘↵', '⇧⌘↵', '', '']);
});

test('the footer rule: Cancel, at most one secondary, one action at the far right, one coloured', () => {
  const plan = u.footerPlan([{ role: 'action' }, { role: 'cancel' }, { role: 'secondary' }]);
  assert.deepStrictEqual([plan.order.map(b => b.role), plan.looks, plan.errors], [['cancel', 'secondary', 'action'], ['ghost', 'secondary', 'primary'], []]);
  assert.deepStrictEqual(u.footerPlan([{ role: 'cancel' }, { role: 'action', danger: true }]).looks, ['ghost', 'danger']);
  assert.deepStrictEqual(u.footerPlan([{ role: 'done' }]).errors, []);
  assert.deepStrictEqual(u.footerPlan([{ role: 'done' }]).looks, ['secondary']);
  assert.deepStrictEqual(u.footerPlan([{ role: 'action' }, { role: 'action' }]).errors, ['more than one action']);
  assert.deepStrictEqual(u.footerPlan([{ role: 'action' }, { role: 'secondary' }, { role: 'secondary' }]).errors, ['more than one secondary']);
  assert.deepStrictEqual(u.footerPlan([{ role: 'done' }, { role: 'action' }]).errors, ['Done beside an action']);
  assert.deepStrictEqual(u.footerPlan([{ role: 'cancel' }]).errors, ['no action and no Done']);
});

test('a question gets the icon of its action\'s verb', () => {
  const table = [['Delete', true, 'trash'], ['Discard summary', true, 'trash'], ['Remove', true, 'trash'], ['Force clean up', true, 'trash'], ['Stop now', true, 'stop'], ['Kill session', true, 'stop'],
    ['Cancel round', true, 'stop'], ['Restart', false, 'refresh'], ['Reopen comment', false, 'refresh'], ['Archive', false, 'inbox'], ['Move anyway', false, 'route'], ['Take over', false, 'route'],
    ['Approve anyway', false, 'check'], ['Ready for review', false, 'check'], ['Start and send', false, 'play'], ['Add & Index', false, 'plus'], ['Create workspace', false, 'plus'], ['Commit & open draft PRs', false, 'pr'], ['OK', false, 'help'], ['OK', true, 'alert'], ['', false, 'help']];
  for (const [ok, danger, want] of table) assert.strictEqual(u.iconFor(ok, danger), want, ok);
});

test('every icon the system names is one of the icon set', () => {
  const icons = require('../web/icons.js');
  const named = [...web('modalutil.js').matchAll(/\], '([a-z-]+)'\]/g)].map(m => m[1]).concat(['alert', 'help', 'x', 'check', 'clock', 'chevron-right']);
  for (const n of named) assert.ok(icons.has(n), n);
  for (const [, n] of web('modal.js').matchAll(/icon: '([a-z-]+)'/g)) assert.ok(icons.has(n), n);
});

test('the context line joins what the dialog acts on, the empty parts left out', () => {
  assert.strictEqual(u.contextLine('PROJ-12', 'Export invoices as CSV'), 'PROJ-12 · Export invoices as CSV');
  assert.strictEqual(u.contextLine('PROJ-12', '', null, undefined, ' round 2 '), 'PROJ-12 · round 2');
  assert.strictEqual(u.contextLine(['a', 'b'], 'c'), 'a · b · c');
  assert.strictEqual(u.contextLine(), '');
});

test('Tab goes round the stops and never out', () => {
  const table = [[0, 3, false, 1], [2, 3, false, 0], [0, 3, true, 2], [1, 3, true, 0], [-1, 3, false, 0], [-1, 3, true, 2], [0, 1, false, 0], [0, 0, false, -1]];
  for (const [at, n, back, want] of table) assert.strictEqual(u.trapNext(at, n, back), want, `${at} of ${n}${back ? ' back' : ''}`);
});

test('a progress row is working, done, failed or waiting', () => {
  assert.deepStrictEqual(['run', 'done', 'fail', 'wait', 'other'].map(u.stepState), ['run', 'done', 'fail', 'wait', 'wait']);
  assert.deepStrictEqual(u.STEP_ICONS, { run: '', done: 'check', fail: 'x', wait: 'clock' });
});

test('index.html loads the system before the confirmation dialog, its stylesheet last', () => {
  const index = web('index.html'), at = s => index.indexOf(`src="${s}"`);
  assert.ok(at('icons.js') > 0 && at('icons.js') < at('modalutil.js') && at('modalutil.js') < at('modal.js') && at('modal.js') < at('confirm.js'));
  assert.ok(index.indexOf('href="modal.css"') > index.indexOf('href="look.css"'));
});
