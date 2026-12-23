// A function declared twice in one scope: the later declaration silently replaces the earlier one
// for every caller in that scope, before either line runs (inbox2: a second runMoves in prs.js took
// the place of the motion code's, and MO-flows-9's cross-fades stopped). node --check passes it, as
// sloppy and strict scripts both allow it. These tests fail on any web/*.js that does it; the
// scanner below finds function declarations (not expressions) per block, past strings, templates,
// regular expressions and comments. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');

// after these a slash starts a regular expression, not a division
const REGEX_AFTER = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^',
  'return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await', '=>']);
// after these `function NAME` is a declaration (a statement), else an expression
const STATEMENT_AFTER = new Set(['', '{', '}', ';']);

// twiceDeclared is every function name declared more than once in one block of src, as
// "name (lines a, b)", in the order found
function twiceDeclared(src) {
  const blocks = [new Map()], stack = [], out = [];
  let prev = '', prevBeforeAsync = '', i = 0, line = 1;
  const isId = c => /[A-Za-z0-9_$]/.test(c);
  const skipTo = (end, from) => { const j = src.indexOf(end, from); const k = j < 0 ? src.length : j + end.length; for (let p = i; p < k; p++) if (src[p] === '\n') line++; i = k; };
  const quoted = q => { i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; else if (src[i] === '\n') line++; i++; } i++; };
  function template() {
    i++;
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { i++; return; }
      if (c === '$' && src[i + 1] === '{') { i += 2; stack.push('tpl'); return; }
      if (c === '\n') line++;
      i++;
    }
  }
  const regex = () => { i++; let cls = false; while (i < src.length && (cls || src[i] !== '/')) { if (src[i] === '\\') i++; else if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; i++; } i++; while (isId(src[i] || '')) i++; };
  const sig = () => { let j = i; while (/\s/.test(src[j] || '')) j++; return j; };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { skipTo('\n', i); continue; }
    if (c === '/' && src[i + 1] === '*') { skipTo('*/', i + 2); continue; }
    if (c === '"' || c === "'") { quoted(c); prev = 'str'; continue; }
    if (c === '`') { template(); prev = 'str'; continue; }
    if (c === '/' && REGEX_AFTER.has(prev)) { regex(); prev = 're'; continue; }
    if (c === '{') { stack.push('block'); blocks.push(new Map()); prev = '{'; i++; continue; }
    if (c === '}') {
      i++;
      if (stack.pop() === 'tpl') { i--; template(); prev = 'str'; continue; }
      blocks.pop(); prev = '}'; continue;
    }
    if (isId(c)) {
      let j = i; while (isId(src[j] || '')) j++;
      const word = src.slice(i, j), before = prev;
      i = j;
      if (word === 'function') {
        const lead = before === 'async' ? prevBeforeAsync : before;
        i = sig(); if (src[i] === '*') { i++; i = sig(); }
        let k = i; while (isId(src[k] || '')) k++;
        const name = src.slice(i, k);
        if (name && STATEMENT_AFTER.has(lead)) {
          const seen = blocks[blocks.length - 1];
          if (seen.has(name)) out.push(`${name} (lines ${seen.get(name)}, ${line})`); else seen.set(name, line);
        }
        i = k; prev = name || 'function'; continue;
      }
      if (word === 'async') prevBeforeAsync = before;
      prev = word; continue;
    }
    if (c === '=' && src[i + 1] === '>') { prev = '=>'; i += 2; continue; }
    if (c === ')' || c === ']') { prev = c; i++; continue; }
    prev = c; i++;
  }
  return out;
}

test('the scanner finds a function declared twice in one block, and nothing else', () => {
  for (const [label, src, want] of [
    ['twice at the top', 'function a() {}\nfunction b() {}\nfunction a() {}', ['a (lines 1, 3)']],
    ['twice in one function body, as prs.js had runMoves', '(() => {\n  function runMoves(r, o) {}\n  const x = 1;\n  function runMoves(run) { return run; }\n})();', ['runMoves (lines 2, 4)']],
    ['async and generator declarations count', 'async function a() {}\nfunction* a() {}', ['a (lines 1, 2)']],
    ['the same name in two blocks', 'function a() {}\n{ function a() {} }\nif (x) { function a() {} }', []],
    ['a function expression of that name is no declaration', 'function a() {}\nconst b = function a() {};\nf(function a() {});\nx = y || function a() {};', []],
    ['a method is no declaration', 'function a() {}\nconst o = { a() {}, b: function a() {} };', []],
    ['in strings, templates and comments it is no declaration', 'function a() {}\n"function a() {}";\n`function a() {} ${ "{" } function a`;\n// function a() {}\n/* function a() {} */', []],
    ['a template\'s braces close back into it', 'function a() {}\nconst t = `${ { k: 1 }.k } function a() {}`;\nfunction b() {}', []],
    ['a regular expression with braces and slashes is skipped', 'function a() {}\nconst r = /[}/]{2}function a/g;\nfunction c() {}', []],
    ['a division is not taken for a regular expression', 'function a() {}\nconst q = x / 2 / y;\nfunction a() {}', ['a (lines 1, 3)']],
    ['two blocks after one another are two scopes', 'if (x) { function a() {} } else { function a() {} }', []],
  ]) assert.deepStrictEqual(twiceDeclared(src), want, label);
});

test('no web/*.js declares a function twice in one scope', () => {
  const found = fs.readdirSync(WEB).filter(f => f.endsWith('.js')).sort()
    .flatMap(f => twiceDeclared(fs.readFileSync(path.join(WEB, f), 'utf8')).map(d => `${f}: ${d}`));
  assert.deepStrictEqual(found, []);
});
