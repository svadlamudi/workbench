// The loading standard (design/loading): four marks in one shared sheet, app.css. This guard holds
// that none of the indicators it replaced comes back in a sheet or a script (each wait is a spinner,
// a skeleton, the bar or the meter), that a spinner turns on one keyframe, and that the tokens are there.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const WEB = path.join(__dirname, '..', 'web');
const files = ext => fs.readdirSync(WEB).filter(f => f.endsWith(ext)).sort().map(f => [f, fs.readFileSync(path.join(WEB, f), 'utf8')]);
const hits = (list, re) => list.flatMap(([f, text]) => text.split('\n').flatMap((line, i) => (re.test(line) ? [`${f}:${i + 1}`] : [])));

test('no sheet keeps an indicator the loading standard replaced', () => {
  const old = /(^|[\s,>+~(])\.(spin|busy-spin|wm-spin|sw-spin|wh-wait|eg-loading|rb-sk)\b|\.icon-btn\.busy\b|\.pa\[data-busy\]|@keyframes (spin|busy-turn|wm-spin|sw-spin|term-spin|wh-wait|eg-load|af-shimmer|blink)\b/;
  assert.deepStrictEqual(hits(files('.css'), old), []);
});

test('no script draws one', () => {
  const old = /class="(spin|busy-spin|wm-spin|sw-spin|wh-wait)[\s"]|'(busy-spin|wh-wait|eg-loading)'|rb-sk/;
  assert.deepStrictEqual(hits([...files('.js'), ...files('.html')], old), []);
});

test('a spinner turns on one keyframe, ld-turn, and nothing else rotates on a loop of its own', () => {
  const turns = hits(files('.css'), /@keyframes [\w-]+ \{ to \{ (transform: rotate|rotate:) ?\(?360deg/);
  assert.deepStrictEqual(turns, ['app.css:' + (fs.readFileSync(path.join(WEB, 'app.css'), 'utf8').split('\n').findIndex(l => l.startsWith('@keyframes ld-turn')) + 1)]);
});

test('the loading tokens are in app.css, neutral', () => {
  const css = fs.readFileSync(path.join(WEB, 'app.css'), 'utf8');
  assert.match(css, /--load-ink: var\(--g-bd\); --load-track: color-mix\(in srgb, var\(--overlay\) 9%, transparent\); --motion-wait: 1\.2s;/);
  assert.doesNotMatch(css.slice(css.indexOf('loading: one standard'), css.indexOf('/* ---------- status bar')), /var\(--work\)|var\(--accent\)/);
});
