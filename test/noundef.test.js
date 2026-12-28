// A name used that nothing declares throws when its line runs, and node --check, which reads syntax
// only, passes it: w129h, artifacts.js read goneWords, whose definition a rewrite dropped, and a QA
// gallery with one capture gone from disk drew nothing. noundef.js lists such names (Node's own
// acorn parses each script; it needs node --expose-internals, so it runs in a child here). These
// tests hold web/ to none, and the scanner to finding one wherever it is read. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCAN = path.join(__dirname, 'noundef.js');
// scan runs noundef.js on files (all of web/ with none) and answers what it found
function scan(files = []) {
  const r = spawnSync(process.execPath, ['--expose-internals', SCAN, ...files], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
// names scans one script's source (with the others, each one a script of its own) for its names used
// that nothing declares
function names(src, others = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noundef-'));
  const files = [src, ...others].map((s, i) => { const f = path.join(dir, `s${i}.js`); fs.writeFileSync(f, s); return f; });
  try { return scan(files).filter(x => x.file === 's0.js').map(x => x.name); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('web/: every name a script uses is declared, the browser\'s, or set by web/vendor', () => {
  assert.deepStrictEqual(scan(), []);
});

test('a name nothing declares is found wherever it is read', () => {
  const cases = {
    'a call in a function': 'function f(a) { return gone(a); }',
    'an arrow\'s body': 'const f = a => a.gone ? goneWords(a) : "";',
    'a template\'s ${}': 'const f = a => `${gone}`;',
    'a default parameter': 'function f(a = gone) { return a; }',
    'a destructuring default': 'const { a = gone } = {};',
    'a shorthand property': 'const o = { gone };',
    'a computed key': 'const o = { [gone]: 1 };',
    'a class method': 'class C { m() { return gone; } }',
    'a catch block': 'try { f(); } catch (e) { gone(e); } function f() {}',
    'a block\'s let, read outside it': '{ let gone = 1; } gone;',
    'an assignment to it': 'function f() { gone = 1; }',
    'a member\'s object': 'gone.x = 1;',
    'a for-of head': 'for (const x of gone) x;',
    'a switch case': 'switch (1) { case gone: break; }',
  };
  for (const [label, src] of Object.entries(cases)) assert.deepStrictEqual(names(src), [src.includes('goneWords') ? 'goneWords' : 'gone'], label);
});

test('a name declared, a property, a key, a label or a typeof is not', () => {
  const cases = {
    'a hoisted function, called before': 'f(); function f() {}',
    'a var, read before': 'x; var x = 1;',
    'a closure\'s': 'const k = 1; const f = () => () => k;',
    'parameters and their patterns': 'function f({ a, b: [c] }, ...d) { return a + c + d.length; }',
    'a catch parameter': 'try {} catch ({ message }) { message; }',
    'a for head': 'for (let i = 0; i < 2; i++) i; for (const [k, v] of []) k + v;',
    'a named function expression': 'const f = function g() { return g; };',
    'a class, in it': 'class C { static s = C; m() { return C; } }',
    'a property and a key': 'const o = { gone: 1 }; o.gone; o?.other;',
    'a label': 'out: for (;;) { break out; }',
    'typeof': 'const has = typeof gone !== "undefined";',
    'arguments': 'function f() { return arguments.length; }',
    'the browser\'s': 'document.body; fetch("/"); new URL(location.href); requestAnimationFrame(() => {});',
    'another script\'s top': 'helper(); shared.x;',
    'another script\'s window.name': 'fromWindow();',
  };
  const others = ['function helper() {} const shared = {};', 'window.fromWindow = () => 1;'];
  for (const [label, src] of Object.entries(cases)) assert.deepStrictEqual(names(src, others), [], label);
});
