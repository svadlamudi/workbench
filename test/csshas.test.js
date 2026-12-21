'use strict';
// csshas.test.js: no stylesheet of the page puts a :has() off a selector's subject, such as
// `.a:has(.b) .c` or `body:has(> .m) > .back`. With one such rule Chrome rechecks it on every DOM
// change anywhere, and the page's 42 made every change cost ~200µs instead of ~3µs (r27, r28b:
// the Environments table's eases missed their frames). Say it on the subject (`.c:has(~ .b)`), with a
// sibling combinator (`.b ~ .c`), or with a class the script sets (`.a.chipped .c`).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');

// topLevel splits s at the characters sep matches outside parentheses, keeping each separator
// that keep says to as its own part.
function topLevel(s, sep, keep = () => false) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (!depth && sep.test(ch)) {
      if (cur.trim()) out.push(cur.trim());
      if (keep(ch)) out.push(ch);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// offSubject reports whether a complex selector has a :has() in a compound some combinator follows.
function offSubject(complex) {
  const parts = topLevel(complex, /[\s>+~]/, ch => ch !== ' ' && !/\s/.test(ch));
  return parts.slice(0, -1).some(p => !/^[>+~]$/.test(p) && p.includes(':has('));
}

function selectors(css) {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...bare.matchAll(/([^{};]+)\{/g)].map(m => m[1].trim()).filter(s => s && !s.startsWith('@'));
}

function offenders(css) {
  return selectors(css).filter(sel => topLevel(sel, /,/).some(offSubject));
}

test('offSubject tells a :has() on the subject from one off it', () => {
  const cases = [
    ['.a:has(.b)', false],
    ['.a > .c:has(~ .b)', false],
    ['.x .a:not(:has(> .b:not(:empty)))', false],
    ['#app:not([data-s="l"], [data-s="r"]) .v:is(:hover, :has(:focus-visible))', false],
    ['.a:has(.b) .c', true],
    ['body:has(> .m) > .back', true],
    ['.a:has(+ .b) ~ .c', true],
    ['.p :is(.a:has(.b)) .c', true],
  ];
  assert.deepStrictEqual(cases.map(([sel]) => [sel, offSubject(sel)]), cases);
});

test('no stylesheet puts a :has() off its subject', () => {
  const bad = fs.readdirSync(WEB).filter(f => f.endsWith('.css')).sort()
    .flatMap(f => offenders(fs.readFileSync(path.join(WEB, f), 'utf8')).map(sel => `${f}: ${sel.replace(/\s+/g, ' ')}`));
  assert.deepStrictEqual(bad, []);
});
