// Tests for web/findutil.js, the pure parts of the Find pane: a line cut around its match, the meta
// line's words, the options that are not the default, the scope chips, the likely causes of a search
// that found nothing, and what a failed search says. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/findutil.js');

const LONG = '\t\treturn fmt.Errorf("the upload of %s to the bucket %s failed after %d attempts: %w; will retry", name, bucket, n, err)';
const at = (text, word) => { const i = text.indexOf(word); return [i, i + word.length]; };

test('a line that fits keeps its start, less its indentation, the matches moved along', () => {
  assert.deepStrictEqual(u.cutAround('\tfor retry := 0; retry < max; retry++ {', [[5, 10], [17, 22], [30, 35]], 60), { text: 'for retry := 0; retry < max; retry++ {', ranges: [[4, 9], [16, 21], [29, 34]], cut: false });
  assert.deepStrictEqual(u.cutAround('plain', [], 10), { text: 'plain', ranges: [], cut: false });
  assert.deepStrictEqual(u.cutAround('a\tb  ', [[2, 3]], 10), { text: 'a b', ranges: [[2, 3]], cut: false }, 'a tab is one space, the tail trimmed');
});

test('a line whose match would fall off is cut around it, under a leading …', () => {
  for (const room of [20, 30, 41, 60]) {
    const c = u.cutAround(LONG, [at(LONG, 'retry')], room);
    assert.strictEqual(c.cut, true, `cut at ${room}`);
    assert.strictEqual(c.text[0], '…');
    const [s, e] = c.ranges[0];
    assert.strictEqual(c.text.slice(s, e), 'retry', `the match is where its range says at ${room}`);
    assert.ok(e <= room, `the match ends inside ${room} characters (at ${e})`);
  }
  const wide = u.cutAround(LONG, [at(LONG, 'retry')], 200);
  assert.deepStrictEqual([wide.cut, wide.text.startsWith('return fmt.Errorf')], [false, true], 'with the room, from its start');
  const two = u.cutAround('x'.repeat(50) + ' one ' + 'y'.repeat(50) + ' two', [[51, 54], [106, 109]], 30);
  assert.deepStrictEqual(two.ranges.map(([s, e]) => two.text.slice(s, e)), ['one', 'two'], 'later matches move along too');
  const huge = u.cutAround('a'.repeat(30) + 'b'.repeat(40), [[30, 70]], 20);
  assert.deepStrictEqual([huge.text.slice(0, 3), huge.ranges[0][0]], ['…ab', 2], 'a match longer than the room starts right after the cut');
});

test('a line as HTML: escaped, the matches marked, the cut kept', () => {
  assert.strictEqual(u.lineHTML('  if a < b && retry {', [[14, 19]], 80), 'if a &lt; b &amp;&amp; <mark>retry</mark> {');
  const html = u.lineHTML(LONG, [at(LONG, 'retry')], 30);
  assert.ok(html.startsWith('…') && html.includes('<mark>retry</mark>'), html);
  assert.strictEqual(u.lineHTML('abcdef', [[1, 3]], 80, 4), 'a<mark>bc</mark>d', 'at most max characters');
});

test('the characters that fit a width', () => {
  assert.strictEqual(u.room(340), 41);
  assert.strictEqual(u.room(240), 26);
  assert.strictEqual(u.room(0), 8, 'never under eight');
});

test('the meta line: the count left, the time right, a note when capped', () => {
  assert.deepStrictEqual(u.meta({ hits: 100, files: 16, ms: 41, query: 'export' }), { left: '100 matches in 16 files', right: '41 ms', note: '' });
  assert.deepStrictEqual(u.meta({ hits: 1, files: 1, ms: 2, query: 'x' }), { left: '1 match in 1 file', right: '2 ms', note: '' });
  const capped = u.meta({ hits: 500, files: 40, ms: 90, truncated: true, query: 'x' });
  assert.deepStrictEqual([capped.left, capped.right, /cap/.test(capped.note)], ['500+ matches in 40 files', 'capped · 90 ms', true]);
  const late = u.meta({ hits: 3, files: 1, ms: 5000, timedOut: true, query: 'x' });
  assert.deepStrictEqual([late.right, /out of time/.test(late.note)], ['timed out · 5000 ms', true]);
  assert.deepStrictEqual(u.meta({ hits: 0, files: 0, ms: 3, query: 'x' }), { left: 'No matches', right: '3 ms', note: '' });
  assert.deepStrictEqual(u.meta({ busy: true, query: 'x', hits: 4, files: 1 }), { left: 'Searching…', right: '', note: '' });
  assert.deepStrictEqual(u.meta({ query: '' }), { left: '', right: '', note: '' }, 'no query, no line');
});

test('the options line stays folded until one of its options is not the default, or it is pressed', () => {
  assert.deepStrictEqual(u.nonDefault({}), []);
  assert.deepStrictEqual(u.nonDefault({ case: true, word: true, regex: true }), [], 'the toggles are in the field, not on the options line');
  assert.deepStrictEqual(u.nonDefault({ mask: ' *.go ' }), ['mask']);
  assert.deepStrictEqual(u.nonDefault({ mask: '  ', scope: 'dir' }), ['scope']);
  assert.deepStrictEqual([u.optionsShown({}, false), u.optionsShown({}, true), u.optionsShown({ mask: '*.go' }, false)], [false, true, true]);
});

test('the scopes as chips: Project always, the repository and folder of the file in the editor', () => {
  const chips = (o, b) => u.scopeChips(o, b).map(c => [c.id, c.on, !!c.disabled]);
  assert.deepStrictEqual(chips({}, {}), [['project', true, false], ['repo', false, true], ['dir', false, true]]);
  assert.deepStrictEqual(chips({ scope: 'dir' }, { dir: 'api/worker', repo: 'api' }), [['project', false, false], ['repo', false, false], ['dir', true, false]]);
  assert.deepStrictEqual(chips({ scope: 'repo' }, { dir: 'api/worker' }), [['project', true, false], ['repo', false, true], ['dir', false, false]], 'a scope the pane has no folder for is the project');
  assert.match(u.scopeChips({}, { dir: 'api/worker' })[2].tip, /api\/worker\//);
});

test('nothing found: the likely causes, each a click, three at most', () => {
  const lines = (o, b) => u.causes(o, b).map(c => `${c.why}: ${c.fix}`);
  assert.deepStrictEqual(lines({}, {}), []);
  assert.deepStrictEqual(lines({ regex: true, scope: 'dir', mask: '*.go, !*_test.go' }, { dir: 'api/worker' }), ['Regex is on: turn it off', 'Only api/worker/: search the project', 'The mask leaves out tests: clear it']);
  assert.deepStrictEqual(lines({ mask: '*.ts' }, {}), ['The mask is *.ts: clear it']);
  assert.deepStrictEqual(lines({ scope: 'dir' }, {}), [], 'a scope with no folder searched the project');
  assert.deepStrictEqual(u.causes({ regex: true, scope: 'repo', mask: 'x', case: true, word: true }, { repo: 'api' }).map(c => c.id), ['regex', 'scope', 'mask']);
  assert.deepStrictEqual(lines({ case: true, word: true }, {}), ['Match case is on: turn it off', 'Whole words only: turn it off']);
});

test('a click on a cause undoes it and nothing else', () => {
  const o = { case: true, word: false, regex: true, mask: '*.go', scope: 'dir' };
  assert.deepStrictEqual(u.fixed(o, 'regex'), { ...o, regex: false });
  assert.deepStrictEqual(u.fixed(o, 'scope'), { ...o, scope: 'project' });
  assert.deepStrictEqual(u.fixed(o, 'mask'), { ...o, mask: '' });
  assert.deepStrictEqual(u.fixed(o, 'case'), { ...o, case: false });
  assert.deepStrictEqual(u.fixed(o, 'again'), o);
  assert.strictEqual(o.regex, true, 'the options given are left alone');
});

test('a search that could not run: in words, the cause apart, one fix', () => {
  assert.deepStrictEqual(u.failure(' fatal: Unmatched ( \n', { regex: true }), { title: 'The regular expression does not parse', why: 'fatal: Unmatched (', fix: { id: 'regex', label: 'Turn regex off' } });
  assert.deepStrictEqual(u.failure('git grep: exit 128', {}), { title: 'The search could not run', why: 'git grep: exit 128', fix: { id: 'again', label: 'Try again' } });
});

test('a file row counts its matches, a line with several counting each', () => {
  assert.strictEqual(u.fileCount([{ m: { ranges: [[0, 1], [4, 5]] } }, { m: { ranges: [] } }, { m: {} }]), 4);
  assert.strictEqual(u.fileCount(null), 0);
});

test('summaryLine: the collapsed line, the matches found', () => {
  const U = require('../web/findutil.js');
  assert.deepStrictEqual([{ hits: 100, query: 'export' }, { hits: 1, query: 'x' }, { hits: 100, truncated: true, query: 'e' }, { hits: 0, query: 'zz' }, { hits: 5, query: '' }, undefined].map(U.summaryLine),
    ['100 matches', '1 match', '100+ matches', 'No matches', '', '']);
});

test('stepLine: the picked line\'s first hit among all of them', () => {
  const F = require('../web/findutil.js');
  assert.deepStrictEqual([F.stepLine([1, 2, 1], 0), F.stepLine([1, 2, 1], 2), F.stepLine([1, 2, 1], 9), F.stepLine([], -1), F.stepLine([1, 1], -1), F.stepLine([3], 0, { more: true })],
    ['hit 1 of 4', 'hit 4 of 4', 'hit 4 of 4', '', 'hit 1 of 2', 'hit 1 of 3+']);
});
