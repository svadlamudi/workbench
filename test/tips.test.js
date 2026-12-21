// tips.js (Z8-20): one tooltip. A control's native title shows in the app's popover, so no file
// shows the browser's own; tiputil's name, content and side are pure. The popover itself, on a
// control's hover, is tested in test/browser/lenscases.js. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const U = require('../web/tips.js');

test('a title alone names its control by its first line, without the key', () => {
  const rows = [
    ['Close', 'Close'],
    ['Search (⌘K)', 'Search'],
    ['Close (Esc)', 'Close'],
    ['Comment (C)', 'Comment'],
    ['Run (all of them)', 'Run (all of them)'],
    ['Find (Ctrl+Shift+F)\nIn the project', 'Find'],
    ['Pause: stops before its next step', 'Pause: stops before its next step'],
    ['', ''],
  ];
  for (const [title, want] of rows) assert.strictEqual(U.nameOf(title), want, title);
});

test('the popover shows a title escaped, a line per line', () => {
  assert.strictEqual(U.tipHTML('a <b> & "c"\nnext'), 'a &lt;b&gt; &amp; &quot;c&quot;<br>next');
});

test('a tip goes below its control, above one at the window\'s foot', () => {
  assert.strictEqual(U.side({ bottom: 100 }, 900), 'bottom');
  assert.strictEqual(U.side({ bottom: 880 }, 900), 'top');
});

test('the page loads the tooltip layer after the popover it shows in', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  const at = f => html.indexOf(`<script src="${f}"></script>`);
  assert.ok(at('shell.js') > 0 && at('tips.js') > at('shell.js'), 'tips.js after shell.js');
});
