'use strict';
// The type scale (D46): theme.js's token math, the sizes Settings keeps (old ones included), the
// keys, and the lint that keeps a px font size out of every stylesheet and inline style.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const themes = require('../web/theme.js');
const shellutil = require('../web/shellutil.js');
const settingsutil = require('../web/settingsutil.js');

const WEB = path.join(__dirname, '..', 'web');

// FIXED are the only rules that keep a px font size, each with why. A rule is named by its file and
// its whole selector.
const FIXED = [
  ['app.css', '.pbadge', 'a letter in a fixed 18px project badge'],
  ['app.css', '.nb .dg', 'the second inside the fixed 20px countdown ring of a hold'],
  ['app.css', '.nb .mk', 'a mark glyph in the fixed 20px box the ring takes on a pill'],
  ['app.css', '.nb .mk.fail i', 'the cross in the fixed 13px red square of a failure'],
  ['app.css', '.mi .pbadge', 'a letter in a fixed 16px project badge'],
  ['artifacts.css', '.af-dot', 'a digit in a fixed 14px comment pin over a capture'],
  ['artifacts.css', '.af-fig.small .af-tag', 'a tag laid over a fixed-size thumbnail'],
  ['artifacts.css', '.af-thumb .af-tag', 'a tag laid over a fixed-size thumbnail'],
  ['bell.css', '.bell[data-bell] > .bell-n', 'count digits in the bell\'s fixed 16px pill'],
  ['bell.css', '.bl-cd', 'a countdown\'s second in a fixed 20px ring'],
  ['dashboard.css', '.bd-tab-badge', 'count digits in a fixed 16px pill'],
  ['dashboard.css', '.bf-avatar', 'initials in a fixed 22px avatar'],
  ['look.css', ':root :is(.tab .tab-badge, .vs-count, .ep-count, .bd-tab-badge, .anv-badge)', 'count digits in the one fixed 16px pill (Z8-19)'],
  ['nav.css', '.rail-chip', 'a count in a fixed 32x20 chip of the 50px rail'],
  ['nav.css', '.wsj-row .av', 'initials in a fixed 18px avatar'],
  ['nav.css', '.wsj-tile .av', 'initials in a fixed avatar'],
  ['nav.css', '.jp-n', 'a digit in a fixed 16px square'],
  ['nav.css', '#wsnav .wn-dash .ws-badge', 'count digits in a fixed 16px pill'],
  ['nav.css', '.ws-gbadge', 'count digits in a fixed 16px pill'],
  ['nav.css', '.rail-fold-asks', 'count digits in a fixed 13px pill of the rail'],
  ['nav.css', '.anv-badge', 'count digits in a fixed 16px pill of the anvil card'],
  ['overview.css', '.wn-rdash .ws-badge', 'count digits in a fixed 14px pill'],
  ['pane.css', '.pa-g.pa-num', 'a digit in a fixed 16px circle'],
  ['pane.css', '.pa-av', 'an initial in a fixed 16px avatar'],
  ['queue.css', '.q-count', 'count digits in a fixed 16px pill'],
  ['review.css', '.cb-rv-od-mark', 'a mark in a fixed 14px circle'],
  ['settings.css', '.sw-n', 'a step number in a fixed 16px circle'],
  ['shell.css', '.st[data-st="done"]::before', 'the check glyph of the fixed 8px state dot'],
  ['shell.css', '.st[data-st="fail"]::before', 'the cross glyph of the fixed 8px state dot'],
  ['shell.css', '.av', 'initials in the fixed 30px avatar'],
  ['shell.css', '.av-badge', 'count digits in a fixed 12px pill on an avatar'],
  ['shell.css', '.av-done', 'the check glyph on an avatar\'s corner'],
  ['shell.css', '.vs-count', 'count digits on a fixed strip icon'],
  ['shell.css', '.tab .tab-badge', 'count digits in a fixed 14px pill'],
  ['shell.css', '.rail-grp', 'a group\'s short name in the fixed 50px rail'],
  ['shell.css', '.rail-parked', 'a count in a fixed 30x18 box of the rail'],
  ['stages.css', '.fx-lane text', 'SVG text in the flow diagram\'s own units: its lanes are drawn at fixed sizes'],
  ['stages.css', '.fx-node .fx-label', 'SVG text in the flow diagram\'s own units: a node is a fixed 168x38'],
  ['stages.css', '.fx-node .fx-sub', 'SVG text in the flow diagram\'s own units: a node is a fixed 168x38'],
  ['stages.css', '.fx-q', 'SVG text in the flow diagram\'s own units: a mark on a fixed node'],
  ['stages.css', '.fx-edge text', 'SVG text in the flow diagram\'s own units: a label on a drawn edge'],
  ['workbench.css', '.ws-stack-caret', 'a caret glyph, not text'],
  ['workbench.css', '.ws-badge', 'count digits in a fixed 16px pill'],
  ['wsswitch.css', '.sw-t > .av .av-badge', 'count digits in a fixed 14px pill on an avatar'],
  ['wsswitch.css', '.wp-n', 'a digit in a fixed 16px square'],
];

const PX_FONT = /font-size:\s*[0-9.]+px|font:\s*(?:(?:italic|normal|bold|[1-9]00|650)\s+)*[0-9.]+px/;

// pxRules are the rules of a stylesheet's text that size a font in px, by selector; the :root block
// that defines the tokens is not one.
function pxRules(css) {
  const out = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    if (/^:root$/.test(sel) && /--fs-base:/.test(m[2])) continue;
    if (PX_FONT.test(m[2])) out.push(sel);
  }
  return out;
}

test('type() scales every token from the one size, fonts to the half pixel and heights to the whole', () => {
  const at13 = themes.type(13);
  assert.strictEqual(at13['--ui-size'], '13px');
  assert.strictEqual(at13['--k'], '1');
  for (const [name, px] of Object.entries(themes.FS)) assert.strictEqual(at13['--fs-' + name], px + 'px');
  for (const [name, px] of Object.entries(themes.RHYTHM)) assert.strictEqual(at13['--h-' + name], px + 'px');
  const at18 = themes.type(18);
  assert.deepStrictEqual([at18['--ui-size'], at18['--fs-2xs'], at18['--fs-sm'], at18['--fs-base'], at18['--h-row'], at18['--h-row-lg'], at18['--h-tab'], at18['--h-head'], at18['--h-bar']],
    ['18px', '15px', '16.5px', '18px', '30px', '36px', '42px', '44px', '47px']);
  const at12 = themes.type(12);
  assert.deepStrictEqual([at12['--fs-2xs'], at12['--fs-base'], at12['--h-row'], at12['--h-head']], ['10px', '12px', '20px', '30px']);
  for (let s = themes.TEXT_MIN; s <= themes.TEXT_MAX; s++) {
    const t = themes.type(s);
    for (const [name, value] of Object.entries(t)) if (name.startsWith('--h-')) assert.match(value, /^\d+px$/, `${name} at ${s} is a whole pixel`);
    for (const name of Object.keys(themes.RHYTHM)) assert.ok(parseFloat(t['--h-' + name]) >= parseFloat(t['--fs-base']) * 1.3, `${name} at ${s} holds a line of text`);
  }
});

test('nothing in the scale is under 11px at the default size', () => {
  assert.strictEqual(themes.TEXT_BASE, 13);
  assert.ok(Math.min(...Object.values(themes.FS)) >= 11);
});

test('app.css holds the scale at 13 for a page painted without theme.js', () => {
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  for (const [name, value] of Object.entries(themes.type(13))) assert.match(css, new RegExp(`${name}: ${value.replace('.', '\\.')};`), name);
});

test('a stored size reads as before: 12 to 15 still do, the new 16 to 18 too, anything else is 13', () => {
  for (const old of [12, 13, 14, 15]) {
    assert.strictEqual(themes.textSize(old), old);
    assert.strictEqual(themes.textSize(String(old)), old);
    assert.strictEqual(shellutil.prefValue('ui.textSize', old), old);
    assert.strictEqual(themes.look(() => ({ getItem: k => (k === 'cb.ui.textSize' ? String(old) : null) })).textSize, old);
  }
  for (const size of [16, 17, 18]) assert.strictEqual(shellutil.prefValue('ui.textSize', size), size);
  for (const bad of [11, 19, 30, 'big', null, undefined, '', true]) assert.strictEqual(themes.textSize(bad), 13);
  assert.strictEqual(shellutil.prefValue('ui.textSize', 30), 13);
  assert.strictEqual(shellutil.prefValue('ui.textSize', undefined), 13);
});

test('the editor and the terminal follow the interface until given a size of their own, 10 to 24', () => {
  assert.strictEqual(shellutil.prefValue('ui.editorSize', undefined), 'same');
  assert.strictEqual(shellutil.prefValue('ui.termSize', undefined), 'same');
  assert.strictEqual(shellutil.prefValue('ui.editorSize', 16), 16);
  assert.strictEqual(shellutil.prefValue('ui.editorSize', '16'), 16);
  assert.strictEqual(shellutil.prefValue('ui.termSize', 9), 'same');
  assert.strictEqual(shellutil.prefValue('ui.termSize', true), 'same');
  assert.strictEqual(themes.codeSize('same', 15), 15);
  assert.strictEqual(themes.codeSize(undefined, 18), 18);
  assert.strictEqual(themes.codeSize(10, 15), 10);
  assert.strictEqual(themes.codeSize(24, 15), 24);
  assert.strictEqual(themes.codeSize(25, 15), 15);
  assert.strictEqual(themes.codeSize('20', 13), 20);
  assert.strictEqual(themes.codePref(9), 'same');
});

test('Settings › Look holds the three sizes', () => {
  const rows = Object.fromEntries(settingsutil.ROWS.filter(r => r.section === 'look').map(r => [r.key, r]));
  assert.deepStrictEqual(rows['ui.textSize'].choices.map(c => c[0]), [12, 13, 14, 15, 16, 17, 18]);
  assert.strictEqual(rows['ui.textSize'].def, 13);
  for (const key of ['ui.editorSize', 'ui.termSize']) assert.deepStrictEqual([rows[key].kind, rows[key].def, rows[key].min, rows[key].max], ['size', 'same', 10, 24]);
});

test('the keys: ⌘+ / ⌘= larger, ⌘− smaller, ⌘0 back to 13, never from an editor or a terminal', () => {
  const k = (key, more = {}) => ({ key, metaKey: true, ...more });
  assert.strictEqual(themes.sizeKey(k('=')), 1);
  assert.strictEqual(themes.sizeKey(k('+', { shiftKey: true })), 1);
  assert.strictEqual(themes.sizeKey(k('-')), -1);
  assert.strictEqual(themes.sizeKey(k('0')), 0);
  assert.strictEqual(themes.sizeKey({ key: '=', ctrlKey: true }), 1);
  assert.strictEqual(themes.sizeKey({ key: '=' }), null);
  assert.strictEqual(themes.sizeKey(k('=', { altKey: true })), null);
  assert.strictEqual(themes.sizeKey(k('k')), null);
  assert.strictEqual(themes.sizeKey(k('='), { editor: true }), null);
  assert.strictEqual(themes.sizeKey(k('0'), { terminal: true }), null);
  assert.strictEqual(themes.stepText(13, 1), 14);
  assert.strictEqual(themes.stepText(18, 1), 18);
  assert.strictEqual(themes.stepText(12, -1), 12);
});

test('the lint finds a px font size, in a declaration or the font shorthand, and passes a token', () => {
  assert.deepStrictEqual(pxRules('.a { font-size: 12px; } .b { font: 600 10.5px/16px Inter; } .c { font: 12px var(--code-font); }'), ['.a', '.b', '.c']);
  assert.deepStrictEqual(pxRules('.a { font-size: var(--fs-sm, 12px); } .b { font: 600 var(--fs-2xs, 11px)/calc(16px * var(--k, 1)) Inter; } .c { font: inherit; height: 12px; }'), []);
});

test('no stylesheet sizes a font in px but the listed fixed ones, each with its reason', () => {
  const allowed = new Set(FIXED.map(([file, sel]) => file + '\t' + sel)), found = new Set(), bad = [];
  for (const [, , why] of FIXED) assert.ok(why && why.length > 8, 'every fixed rule says why');
  for (const file of fs.readdirSync(WEB).filter(f => f.endsWith('.css')).sort()) {
    for (const sel of pxRules(fs.readFileSync(path.join(WEB, file), 'utf8'))) {
      const key = file + '\t' + sel;
      found.add(key);
      if (!allowed.has(key)) bad.push(`${file}: ${sel}`);
    }
  }
  assert.deepStrictEqual(bad, [], 'use a --fs-* token (app.css), or list the rule in FIXED with its reason');
  assert.deepStrictEqual([...allowed].filter(k => !found.has(k)), [], 'a FIXED entry no rule uses any more');
});

test('no script or page writes a px font size into a style', () => {
  const bad = [];
  for (const file of fs.readdirSync(WEB).filter(f => /\.(js|html)$/.test(f)).sort()) {
    fs.readFileSync(path.join(WEB, file), 'utf8').split('\n').forEach((line, i) => { if (PX_FONT.test(line)) bad.push(`${file}:${i + 1}`); });
  }
  assert.deepStrictEqual(bad, []);
});
