// The guard of CB.notify (notify.js): no page script keeps an old way of saying something passing.
// toastAction and CB.toast are gone, nothing waits on a toast's closing, no toast() is given a tone,
// and a toast() whose words say something did not work is a CB.notify.fail. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const scripts = fs.readdirSync(WEB).filter(f => f.endsWith('.js')).map(f => ({ f, src: fs.readFileSync(path.join(WEB, f), 'utf8') }));
const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');

// hits lists file:line of every line of the page scripts a pattern matches
const hits = re => scripts.flatMap(({ f, src }) => src.split('\n').map((line, i) => (re.test(line) ? `${f}:${i + 1}: ${line.trim().slice(0, 120)}` : '')).filter(Boolean));

test('toast.js is gone and notify.js loads after motion.js', () => {
  assert.strictEqual(fs.existsSync(path.join(WEB, 'toast.js')), false);
  assert.doesNotMatch(html, /toast\.js/);
  const at = name => html.indexOf(`<script src="${name}"></script>`);
  assert.ok(at('notifyutil.js') > 0 && at('motion.js') > 0 && at('notify.js') > at('motion.js'), 'notifyutil.js, then motion.js, then notify.js');
});

test('no old primitive is left', () => {
  for (const [name, re] of [
    ['toastAction', /\btoastAction\b/],
    ['CB.toast', /\bCB\.toast\b/],
    ['a toast\'s closed promise', /\.closed\.then\(|\.closed\s*&&\s*\w+\.closed\.then/],
    ['a tone given to toast()', /(?<![\w.$])toast\([^;]*\{\s*tone:/],
    ['a timed Undo of its own', /ownKeys:\s*true/],
  ]) assert.deepStrictEqual(hits(re), [], name);
});

test('a toast() saying something did not work is a fail', () => {
  // its words lead with a failure, the contract's own "Not <done>" (Not delivered, Not formatted) too,
  // whether handed to toast(), notify() or CB.notify.say()
  const FAIL = /(?:(?<![\w.$])(?:toast|notify)|\bCB\.notify\.say)\(\s*[`'"](Could not|Couldn't|Cannot|Can't|Failed|Error|Not [a-z]+)\b/;
  assert.deepStrictEqual(hits(FAIL), []);
});
