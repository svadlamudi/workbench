// Tests for web/motionutil.js, the pure half of the motion helper, and the source rule that keeps
// every speed in the --motion-* tokens and every Web Animation in motion.js. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../web/motionutil.js');

const WEB = path.join(__dirname, '..', 'web');

// SHEETS_LEFT are the sheets whose own times are not on the tokens yet, by the area that converts
// them in its Motion pass. The list only shrinks: it is empty at the end of the phase.
const SHEETS_LEFT = {};
// ANIMATES_LEFT are the scripts that still call element.animate themselves, by the area that moves
// them onto CB.motion
const ANIMATES_LEFT = {};

test('reads a CSS time as milliseconds', () => {
  for (const [in_, want] of [['170ms', 170], ['.17s', 170], ['0.12s', 120], ['0s', 0], ['0ms', 0], [' 100ms ', 100], ['', 0], ['fast', 0], [null, 0]]) assert.strictEqual(m.ms(in_), want, String(in_));
});

test('eases only the sizes that changed, and the extra numbers asked for', () => {
  for (const [before, after, also, want] of [
    [{ w: 100, h: 26 }, { w: 160, h: 26 }, [], { width: [100, 160] }],
    [{ w: 100, h: 26 }, { w: 100, h: 40 }, [], { height: [26, 40] }],
    [{ w: 100, h: 26 }, { w: 100.3, h: 26.2 }, [], {}],
    [{ w: 100, h: 26, also: { marginLeft: 40 } }, { w: 120, h: 26, also: { marginLeft: 30 } }, ['marginLeft'], { width: [100, 120], marginLeft: [40, 30] }],
    [{ w: 100, h: 26, also: { marginLeft: 40 } }, { w: 100, h: 26, also: { marginLeft: 40 } }, ['marginLeft'], {}],
    [null, { w: 1, h: 1 }, [], {}],
  ]) assert.deepStrictEqual(m.plan(before, after, also), want);
});

test('tells where kept children moved from, which came and which went', () => {
  assert.deepStrictEqual(m.moves({ a: { x: 0, y: 0 }, b: { x: 0, y: 30 }, c: { x: 0, y: 60 } }, { b: { x: 0, y: 0 }, a: { x: 0, y: 30 }, d: { x: 0, y: 60 } }),
    { kept: [{ key: 'b', dx: 0, dy: 30 }, { key: 'a', dx: 0, dy: -30 }], added: ['d'], gone: ['c'] });
  assert.deepStrictEqual(m.moves({ a: { x: 0, y: 0 } }, { a: { x: 0.4, y: 0.6 } }), { kept: [], added: [], gone: [] });
  assert.deepStrictEqual(m.moves({}, {}), { kept: [], added: [], gone: [] });
});

test('moves a list of 60 children, not 61', () => {
  assert.deepStrictEqual([m.listable(0), m.listable(60), m.listable(61)], [true, true, false]);
});

test('the tokens in app.css are the speeds the helper falls back on, and are 0ms for reduced motion', () => {
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  const declared = /\n\s*(--motion-fade:[^\n]*)\n/.exec(css);
  assert.ok(declared, 'the tokens on one line of :root');
  const tokens = Object.fromEntries([...declared[1].matchAll(/--motion-(\w+):\s*([^;]+);/g)].map(t => [t[1], t[2].trim()]));
  assert.deepStrictEqual(tokens, { fade: '100ms', fast: '120ms', size: '170ms', page: '220ms', ease: m.EASE });
  assert.deepStrictEqual(Object.fromEntries(Object.entries(m.SPEEDS).map(([k, v]) => [k, v + 'ms'])), { fade: tokens.fade, fast: tokens.fast, size: tokens.size, page: tokens.page });
  const reducedBlock = /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{([^}]*)\}/.exec(css);
  assert.ok(reducedBlock, 'a reduced-motion :root block');
  assert.deepStrictEqual([...reducedBlock[1].matchAll(/--motion-(\w+):\s*([^;]+);/g)].map(t => [t[1], t[2].trim()]), [['fade', '0ms'], ['fast', '0ms'], ['size', '0ms'], ['page', '0ms']]);
});

test('the guard finds a transition or an animation with a time of its own', () => {
  assert.deepStrictEqual(m.durationLiterals([
    '.a { transition: opacity .12s ease-out; }',
    '.b { transition: opacity var(--motion-fast) var(--motion-ease); }',
    '.c { animation: spin 1s linear infinite; } /* pulse */',
    '.d { animation: pop 80ms ease-out both; }',
    '.e { transition-duration: 0s !important; animation-duration: .01ms !important; animation-delay: 0s !important; }',
    '.f { transition: background-color var(--motion-fast), box-shadow 120ms; }',
    '.g { animation-name: fade2s; color: red; }',
    '.h { transition-delay: 200ms; }',
    '.i { transition: background 80ms 150ms; }',
    '.j { transition: background var(--motion-fast) 150ms, color var(--motion-fast) var(--motion-ease) 40ms; }',
    '.k { animation: grow var(--motion-size) cubic-bezier(.2, .8, .2, 1) both; transition-duration: .2s, 0s; }',
    '  transition: width 120ms cubic-bezier(.2, 0, 0, 1), margin var(--motion-size); }',
  ].join('\n')), [1, 4, 6, 9, 11, 12]);
});

test('no stylesheet gives a transition or an animation a time of its own, but the sheets not converted yet', () => {
  const bad = [], clean = [];
  for (const file of fs.readdirSync(WEB).filter(f => f.endsWith('.css')).sort()) {
    const lines = m.durationLiterals(fs.readFileSync(path.join(WEB, file), 'utf8'));
    if (file in SHEETS_LEFT) { if (!lines.length) clean.push(file); continue; }
    bad.push(...lines.map(n => `${file}:${n}`));
  }
  assert.deepStrictEqual(bad, [], 'use the --motion-* tokens (app.css), or mark a looping pulse /* pulse */');
  assert.deepStrictEqual(clean, [], 'a sheet on the tokens now: take it off SHEETS_LEFT');
});

test('the guard finds a motion token with no easing (Z4-24)', () => {
  assert.deepStrictEqual(m.easeless([
    '.ib { transition: background var(--motion-fast), color var(--motion-fast); }',
    '.b { transition: opacity var(--motion-fast) var(--motion-ease); }',
    '.c { transition: width var(--motion-size) cubic-bezier(.2, 0, 0, 1), margin var(--motion-size); }',
    '.d { animation: pop var(--motion-fade) ease-out both; }',
    '.e { transition: height var(--motion-size) var(--motion-ease), content-visibility var(--motion-size) allow-discrete var(--motion-ease); }',
    '.f { transition: none; }',
    '.g { animation: in var(--pane-dur) var(--pane-ease); }',
  ].join('\n')), [1, 3]);
});

test('every motion token in the stylesheets runs on an easing, --motion-ease unless one is named (Z4-24)', () => {
  const bad = [];
  for (const file of fs.readdirSync(WEB).filter(f => f.endsWith('.css')).sort()) bad.push(...m.easeless(fs.readFileSync(path.join(WEB, file), 'utf8')).map(n => `${file}:${n}`));
  assert.deepStrictEqual(bad, []);
  const root = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  assert.match(root, /--pane-dur: var\(--motion-fast\); --pane-ease: var\(--motion-ease\);/, 'a pane opens and closes on the tokens');
  assert.match(root, /#wsnav:not\(:has\(\.wn-resize:active\)\) \{ transition: width var\(--motion-size\) var\(--motion-ease\); \}/, 'the Tree unfolding is a size change: --motion-size');
});

test('every pulse beats at --motion-pulse and every spinner turns at --motion-spin (Z8-07)', () => {
  const own = [];
  for (const file of fs.readdirSync(WEB).filter(f => f.endsWith('.css')).sort()) {
    fs.readFileSync(path.join(WEB, file), 'utf8').split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/animation:\s*([\w-]*(?:pulse|spin)[\w-]*)\s+([^\s;]+)/g)) if (m[2] !== (/pulse/.test(m[1]) ? 'var(--motion-pulse)' : 'var(--motion-spin)')) own.push(`${file}:${i + 1}`);
    });
  }
  assert.deepStrictEqual(own, []);
  assert.match(fs.readFileSync(path.join(WEB, 'app.css'), 'utf8'), /--motion-pulse: 1\.6s; --motion-spin: \.8s;/);
});

test('no script but motion.js calls element.animate, but the ones not moved onto CB.motion yet', () => {
  const bad = [], clean = [];
  for (const file of fs.readdirSync(WEB).filter(f => f.endsWith('.js') && f !== 'motion.js').sort()) {
    const calls = fs.readFileSync(path.join(WEB, file), 'utf8').split('\n').map((line, i) => (/\.animate\(/.test(line) ? i + 1 : 0)).filter(Boolean);
    if (file in ANIMATES_LEFT) { if (!calls.length) clean.push(file); continue; }
    bad.push(...calls.map(n => `${file}:${n}`));
  }
  assert.deepStrictEqual(bad, [], 'animate through CB.motion (motion.js)');
  assert.deepStrictEqual(clean, [], 'a script on CB.motion now: take it off ANIMATES_LEFT');
});
