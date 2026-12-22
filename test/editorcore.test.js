// Tests for web/editorutil.js, the pure helpers of the Monaco editor core. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/editorutil.js');

test('maps files to Monaco language ids', () => {
  for (const [path, want] of [
    ['/p/main.go', 'go'], ['/p/app.ts', 'typescript'], ['/p/App.tsx', 'typescript'], ['/p/app.js', 'javascript'], ['/p/x.mjs', 'javascript'],
    ['/p/c.yml', 'yaml'], ['/p/c.yaml', 'yaml'], ['/p/package.json', 'json'], ['/p/README.md', 'markdown'], ['/p/db/001.sql', 'pgsql'],
    ['/p/api.proto', 'proto'], ['/p/run.sh', 'shell'], ['/p/rc.zsh', 'shell'], ['/p/.env', 'shell'], ['/p/.env.local', 'shell'], ['/p/.envrc', 'shell'],
    ['/p/Dockerfile', 'dockerfile'], ['/p/Dockerfile.dev', 'dockerfile'], ['/p/Containerfile', 'dockerfile'], ['/p/app.dockerfile', 'dockerfile'],
    ['/p/pyproject.toml', 'ini'], ['/p/setup.ini', 'ini'], ['/p/Makefile', 'makefile'], ['/p/GNUmakefile', 'makefile'], ['/p/rules.mk', 'makefile'],
    ['/p/go.mod', 'gomod'], ['/p/go.work', 'gomod'], ['/p/go.sum', 'plaintext'], ['/p/go.work.sum', 'plaintext'],
    ['/p/LICENSE', 'plaintext'], ['/p/notes.xyz', 'plaintext'], ['/p/.gitignore', 'plaintext'], ['/p/x.py', 'python'], ['/p/x.rs', 'rust'],
  ]) assert.strictEqual(u.languageFor(path), want, path);
});

test('resolves colorize languages from fence tags, ids and file names', () => {
  const known = new Set(['go', 'typescript', 'javascript', 'shell', 'yaml', 'ini', 'makefile', 'gomod', 'pgsql', 'markdown', 'plaintext', 'json', 'proto']);
  for (const [lang, want] of [
    ['go', 'go'], ['golang', 'go'], ['ts', 'typescript'], ['tsx', 'typescript'], ['js', 'javascript'], ['bash', 'shell'], ['console', 'shell'], ['yml', 'yaml'],
    ['toml', 'ini'], ['make', 'makefile'], ['go.mod', 'gomod'], ['sql', 'pgsql'], ['md', 'markdown'], ['protobuf', 'proto'], ['', 'plaintext'], [null, 'plaintext'],
    ['cobol', 'plaintext'], ['x/y/main.go', 'go'], ['config.yaml', 'yaml'], ['Makefile', 'makefile'], ['JSON', 'json'],
  ]) assert.strictEqual(u.colorLanguage(lang, known), want, String(lang));
  assert.strictEqual(u.colorLanguage('cobol'), 'cobol', 'without a known list the id passes through');
});

test('knows which files gopls reads', () => {
  assert.ok(u.goplsFile('/p/a.go'));
  assert.ok(u.goplsFile('/p/go.mod'));
  assert.ok(u.goplsFile('/p/sub/go.work'));
  assert.ok(!u.goplsFile('/p/go.sum'));
  assert.ok(!u.goplsFile('/p/a.ts'));
});

// absolute decodes semantic tokens into [line, char, length, type, mods] tuples.
function absolute(data) {
  const out = [];
  let line = 0, ch = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    if (data[i]) { line += data[i]; ch = data[i + 1]; } else ch += data[i + 1];
    out.push([line, ch, data[i + 2], data[i + 3], data[i + 4]]);
  }
  return out;
}

test('remaps gopls semantic tokens, carrying the deltas of dropped tokens', () => {
  // gopls's legend: 'unknown' is a type the theme doesn't style, 'shadowing' a modifier it drops
  const legend = { tokenTypes: ['namespace', 'unknown', 'function', 'variable'], tokenModifiers: ['definition', 'readonly', 'defaultLibrary', 'shadowing'] };
  const toks = [
    [0, 2, 3, 0, 0], // namespace
    [0, 8, 2, 1, 0], // dropped, same line
    [0, 12, 4, 2, 0b0001], // function.definition
    [2, 0, 5, 1, 0], // dropped, new line
    [2, 7, 1, 3, 0b0110], // variable.readonly.defaultLibrary, same line as the dropped one
    [4, 1, 2, 1, 0], // dropped, new line
    [5, 3, 2, 3, 0b1010], // variable.readonly (+shadowing), next line
    [5, 9, 2, 1, 0], // dropped at the end
  ];
  const data = [];
  let pl = 0, pc = 0;
  for (const [l, c, len, t, m] of toks) { data.push(l - pl, l === pl ? c - pc : c, len, t, m); pl = l; pc = c; }
  const out = u.remapTokens(data, legend);
  assert.ok(out instanceof Uint32Array);
  const T = name => u.SEM_TYPES.indexOf(name), M = name => 1 << u.SEM_MODS.indexOf(name);
  assert.deepStrictEqual(absolute(out), [
    [0, 2, 3, T('namespace'), 0],
    [0, 12, 4, T('function'), M('definition')],
    [2, 7, 1, T('variable'), M('readonly') | M('defaultLibrary')],
    [5, 3, 2, T('variable'), M('readonly')],
  ]);
});

test('remaps a legend with every type kept as an identity on positions', () => {
  const legend = { tokenTypes: ['keyword', 'string', 'comment'], tokenModifiers: [] };
  const data = [1, 0, 6, 0, 0, 0, 7, 5, 1, 0, 3, 4, 10, 2, 0];
  const out = u.remapTokens(data, legend);
  assert.deepStrictEqual(absolute(out).map(t => t.slice(0, 3)), absolute(data).map(t => t.slice(0, 3)));
  assert.deepStrictEqual(absolute(out).map(t => t[3]), [u.SEM_TYPES.indexOf('keyword'), u.SEM_TYPES.indexOf('string'), u.SEM_TYPES.indexOf('comment')]);
  assert.strictEqual(u.remapTokens([], legend).length, 0);
});

test('tells whether semantic tokens fit the text they colour', () => {
  const lines = ['package p', '', 'func main() {}'];
  const len = l => lines[l].length;
  // "package" 0:0-7, "p" 0:8-9, "func" 2:0-4, "main" 2:5-9
  const data = [0, 0, 7, 0, 0, 0, 8, 1, 0, 0, 2, 0, 4, 0, 0, 0, 5, 4, 0, 0];
  assert.ok(u.tokensFit(data, lines.length, len));
  assert.ok(u.tokensFit([], 0, len));
  assert.ok(!u.tokensFit([0, 0, 7, 0, 0, 0, 8, 2, 0, 0], lines.length, len), 'runs past the end of a line');
  assert.ok(!u.tokensFit([3, 0, 1, 0, 0], lines.length, len), 'past the last line');
  assert.ok(!u.tokensFit([1, 0, 1, 0, 0], lines.length, len), 'on an empty line');
});

test('theme rules cover every semantic type and modifier subset in legend order', () => {
  const rules = u.themeRules();
  const by = new Map(rules.map(r => [r.token, r]));
  for (const t of u.SEM_TYPES) for (let m = 0; m < 1 << u.SEM_MODS.length; m++) assert.ok(by.has([t, ...u.SEM_MODS.filter((_, i) => m & (1 << i))].join('.')), t + ' ' + m);
  assert.strictEqual(by.get('function').foreground, '56A8F5');
  assert.deepStrictEqual(by.get('type.definition'), { ...by.get('type'), token: 'type.definition' }, 'New UI Dark colours a declaration as its uses');
  assert.strictEqual(by.get('method.deprecated').fontStyle, 'strikethrough');
  assert.deepStrictEqual([by.get('variable.readonly').foreground, by.get('variable.readonly').fontStyle], ['C77DBB', 'italic']);
  assert.deepStrictEqual([by.get('variable.readonly.defaultLibrary').foreground, by.get('variable.readonly.defaultLibrary').fontStyle], ['CF8E6D', '']);
  assert.strictEqual(by.get('type.defaultLibrary').foreground, 'CF8E6D');
  assert.strictEqual(by.get('function.defaultLibrary').foreground, '56A8F5');
  assert.strictEqual(by.get('label').fontStyle, 'italic');
  assert.strictEqual(by.get('keyword').foreground, 'CF8E6D');
});

test('rebuilds the symbol tree from the flat symbol list', () => {
  const lines = ['package p', '', 'type T struct {', '\tA int', '}', '', 'func (t T) M() {', '}', 'func F() {}'];
  const list = [
    { name: 'T', detail: 'struct{...}', kind: 23, depth: 0, start: 2, end: 4, line: 2, char: 5 },
    { name: 'A', detail: 'int', kind: 8, depth: 1, start: 3, end: 3, line: 3, char: 1 },
    { name: '(T).M', detail: 'func()', kind: 6, depth: 0, start: 6, end: 7, line: 6, char: 11 },
    { name: 'F', detail: 'func()', kind: 12, depth: 0, start: 8, end: 99, line: 8, char: 5 },
  ];
  const tree = u.symbolTree(list, lines.length, n => lines[n - 1].length);
  assert.deepStrictEqual(tree.map(s => [s.name, s.kind, s.children.length]), [['T', 22, 1], ['(T).M', 5, 0], ['F', 11, 0]]);
  assert.deepStrictEqual(tree[0].range, { startLineNumber: 3, startColumn: 1, endLineNumber: 5, endColumn: 2 });
  assert.deepStrictEqual(tree[0].selectionRange, { startLineNumber: 3, startColumn: 6, endLineNumber: 3, endColumn: 7 });
  assert.deepStrictEqual(tree[0].children[0].selectionRange, { startLineNumber: 4, startColumn: 2, endLineNumber: 4, endColumn: 3 });
  // a name longer than its line is clipped; a range past the end is clipped to the last line
  assert.deepStrictEqual(tree[1].selectionRange, { startLineNumber: 7, startColumn: 12, endLineNumber: 7, endColumn: 17 });
  assert.deepStrictEqual(tree[2].range, { startLineNumber: 9, startColumn: 1, endLineNumber: 9, endColumn: 12 });
  assert.deepStrictEqual(u.symbolTree([], 0, () => 0), []);
});

// apply applies Monaco-style edits (ranges into the original text, applied together) to lines.
function apply(lines, edits, eol = '\n') {
  const text = lines.join(eol), starts = [0];
  for (const l of lines) starts.push(starts[starts.length - 1] + l.length + eol.length);
  const at = (ln, col) => starts[ln - 1] + col - 1;
  let out = text;
  const spans = edits.map(e => [at(e.range.startLineNumber, e.range.startColumn), at(e.range.endLineNumber, e.range.endColumn), e.text]).sort((x, y) => y[0] - x[0]);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i][1] <= spans[i - 1][0], 'edits overlap');
  for (const [s, e, t] of spans) out = out.slice(0, s) + t + out.slice(e);
  return out;
}

test('reloads a file as minimal edits of the changed hunks', () => {
  const old = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  for (const [next, hunks] of [
    [['a', 'b', 'c', 'd', 'e', 'f', 'g'], 0],
    [['a', 'B', 'c', 'd', 'e', 'f', 'g'], 1],
    [['a', 'b', 'x', 'y', 'c', 'd', 'e', 'f', 'g'], 1],
    [['a', 'b', 'd', 'e', 'f', 'g'], 1],
    [['z', 'a', 'b', 'c', 'd', 'e', 'f', 'g'], 1],
    [['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], 1],
    [['a', 'b', 'c', 'd', 'e'], 1],
    [['A', 'b', 'c', 'd', 'e', 'f', 'G'], 2],
    [['a', 'X', 'c', 'Y', 'e', 'Z', 'g'], 3],
    [['b', 'c', 'd', 'e', 'f'], 2],
    [[''], 1],
  ]) {
    const edits = u.reloadEdits(old, next);
    assert.strictEqual(apply(old, edits), next.join('\n'), JSON.stringify(next));
    assert.strictEqual(edits.length, hunks, 'hunks of ' + JSON.stringify(next));
  }
  assert.strictEqual(apply([''], u.reloadEdits([''], ['x', 'y'])), 'x\ny');
  assert.strictEqual(apply(['x', ''], u.reloadEdits(['x', ''], [''])), '');
  assert.strictEqual(apply(['p', 'q'], u.reloadEdits(['p', 'q'], ['p', 'r', 's'], '\r\n'), '\r\n'), 'p\r\nr\r\ns');
});

test('diffs random line arrays into edits that reproduce the new text', () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 400; round++) {
    const old = Array.from({ length: 1 + rnd(30) }, () => 'l' + rnd(6));
    const next = [...old];
    for (let k = rnd(6); k > 0; k--) {
      const i = rnd(next.length + 1), op = rnd(3);
      if (op === 0) next.splice(i, 0, 'n' + rnd(4));
      else if (op === 1 && next.length > 1) next.splice(Math.min(i, next.length - 1), 1);
      else next[Math.min(i, next.length - 1)] = 'm' + rnd(4);
    }
    assert.strictEqual(apply(old, u.reloadEdits(old, next)), next.join('\n'), JSON.stringify({ old, next }));
  }
});

test('falls back to one hunk past the edit limit', () => {
  const a = Array.from({ length: 50 }, (_, i) => 'a' + i), b = Array.from({ length: 50 }, (_, i) => 'b' + i);
  assert.deepStrictEqual(u.diffLines(a, b, 10), [{ a0: 0, a1: 50, b0: 0, b1: 50 }]);
  assert.strictEqual(apply(a, u.reloadEdits(a, b)), b.join('\n'));
});

test('splits lines and finds the line break like a Monaco model', () => {
  assert.deepStrictEqual(u.splitLines('a\r\nb\nc\rd'), ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(u.splitLines(''), ['']);
  assert.strictEqual(u.eolOf('a\r\nb\r\nc\n'), '\r\n');
  assert.strictEqual(u.eolOf('a\r\nb\nc\n'), '\n');
  assert.strictEqual(u.eolOf('abc'), '\n');
});

const file = { path: '/p/a.go', rel: 'a.go', status: 'M', changes: [
  { kind: 'add', start: 2, end: 3, id: 'c1' },
  { kind: 'mod', start: 6, end: 6, id: 'c2', old: ['x := 1'], oldStart: 5 },
  { kind: 'del', start: 3, end: 3, id: 'c3', old: ['gone()'], oldStart: 4 },
  { kind: 'del', start: -1, end: -1, id: 'c4', old: ['// top'], oldStart: 0 },
  { kind: 'del', start: 8, end: 8, id: 'c5', old: ['y()'], oldStart: 9 },
  { kind: 'add', start: 40, end: 45, id: 'c6' },
] };

test('builds change bars with review state, deletions and clipping', () => {
  const specs = u.changeSpecs(file, new Set(['a.go\nc2']), 20);
  assert.deepStrictEqual(specs.map(s => [s.id, s.kind, s.start, s.end, s.top, s.ok]), [
    ['c1', 'add', 2, 3, false, false],
    ['c2', 'mod', 6, 6, false, true],
    ['c4', 'del', 0, 0, true, false],
    ['c5', 'del', 8, 8, false, false],
    ['c6', 'add', 19, 19, false, false],
  ]);
  assert.deepStrictEqual(u.changeSpecs(null, new Set(), 10), []);
});

test('finds the change at a line like the gutter marker', () => {
  assert.strictEqual(u.changeAt(file.changes, 3).id, 'c1', 'an added run wins over a deletion on its line');
  assert.strictEqual(u.changeAt(file.changes, 0).id, 'c4');
  assert.strictEqual(u.changeAt(file.changes, 8).id, 'c5');
  assert.strictEqual(u.changeAt(file.changes, 7), null);
});

test('marks lines GitHub style', () => {
  let st = u.markClick(null, 4);
  assert.deepStrictEqual(st, { marks: [[4, 4]], anchor: 4 });
  st = u.markClick(st, 9, { shift: true });
  assert.deepStrictEqual(st, { marks: [[4, 9]], anchor: 4 });
  st = u.markClick(st, 11, { add: true });
  assert.deepStrictEqual(st.marks, [[4, 9], [11, 11]]);
  st = u.markClick(st, 10, { add: true });
  assert.deepStrictEqual(st.marks, [[4, 11]]);
  st = u.markClick({ marks: [[2, 2]], anchor: 2 }, 2);
  assert.deepStrictEqual(st, { marks: null, anchor: 2 }, 'clicking the only marked line clears it');
  assert.deepStrictEqual(u.markSpecs([[1, 2], [5, 5]], 4), [{ line: 1, first: true, last: false }, { line: 2, first: false, last: true }, { line: 3, first: true, last: true }]);
  assert.deepStrictEqual(u.mergeRanges([[5, 6], [1, 2], [3, 3], [9, 9]]), [[1, 3], [5, 6], [9, 9]]);
});

test('labels walkthrough badges by step', () => {
  const steps = [
    { title: 'Start', path: '/p/a.go', ranges: [[10, 12]] },
    { title: 'Elsewhere', path: '/p/b.go', ranges: [[1, 1]] },
    { title: 'Again', path: '/p/a.go', ranges: [[10, 10], [30, 31]] },
    { title: '', path: '/p/a.go', ranges: [[2, 2]] },
    { title: 'No lines', path: '/p/a.go', ranges: [] },
  ];
  assert.deepStrictEqual(u.tourSpecs(steps, '/p/a.go', 2), [
    { line: 2, label: '4', other: true, titles: ['Step 4'] },
    { line: 10, label: '1,3', other: false, titles: ['Step 1: Start', 'Step 3: Again'] },
  ]);
  assert.strictEqual(u.badgeClass('1,3'), 'cb-step-n1-3');
});

test('maps gopls diagnostics to markers and decides when they apply', () => {
  const ms = u.diagMarkers([
    { range: { start: { line: 4, character: 2 }, end: { line: 4, character: 9 } }, severity: 1, message: 'undefined: x', source: 'compiler', code: 'UndeclaredName', codeDescription: { href: 'https://pkg.go.dev/x' } },
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, severity: 2, message: 'unused', tags: [1, 7], relatedInformation: [{ location: { uri: 'file:///p/b.go', range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } } }, message: 'here' }] },
    { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } }, severity: 4, message: 'hint' },
    { message: 'no range' },
  ]);
  assert.strictEqual(ms.length, 3);
  assert.deepStrictEqual(ms[0], { severity: 8, message: 'undefined: x', source: 'compiler', startLineNumber: 5, startColumn: 3, endLineNumber: 5, endColumn: 10, code: { value: 'UndeclaredName', target: 'https://pkg.go.dev/x' } });
  assert.deepStrictEqual(ms[1].tags, [1]);
  assert.deepStrictEqual(ms[1].relatedInformation, [{ uri: 'file:///p/b.go', message: 'here', startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 2 }]);
  assert.deepStrictEqual(u.diagCounts(ms), { errors: 1, warnings: 1, infos: 0, hints: 1 });
  assert.ok(u.diagApplies({ version: 7 }, { dirty: true, version: 7 }));
  assert.ok(u.diagApplies({ version: 7, client: 'me' }, { dirty: true, version: 7, client: 'me' }));
  assert.ok(!u.diagApplies({ version: 7, client: 'other' }, { dirty: true, version: 7, client: 'me' }), "another page's buffer at the same version");
  assert.ok(!u.diagApplies({ version: 6 }, { dirty: true, version: 7 }));
  assert.ok(!u.diagApplies({ version: 0, hash: 'h' }, { dirty: true, version: 7 }));
  assert.ok(u.diagApplies({ version: 0, hash: 'h' }, { dirty: false, hash: 'h' }));
  assert.ok(!u.diagApplies({ version: 0, hash: 'old' }, { dirty: false, hash: 'h' }));
  assert.ok(u.diagApplies({ version: 0 }, { dirty: false, hash: 'h' }));
  assert.ok(!u.diagApplies({ version: 3 }, { dirty: false, hash: 'h' }), 'a buffer version never applies to a clean model');
  assert.ok(!u.diagApplies({ version: 0, hash: 'h', view: 'other' }, { dirty: false, hash: 'h', client: 'me' }), "computed with another page's buffers");
  assert.ok(u.diagApplies({ version: 0, hash: 'h', view: 'me' }, { dirty: false, hash: 'h', client: 'me' }));
  assert.ok(u.diagApplies({ version: 7, client: 'me', view: 'me' }, { dirty: true, version: 7, client: 'me' }));
});

test('maps hints, locations and format steps', () => {
  const hints = [{ line: 0, char: 4, label: 'ctx:' }, { line: 5, char: 2, label: 'int' }, { line: 9, char: 0, label: 'x:' }, { line: 2, char: 1, label: '' }];
  assert.deepStrictEqual(u.hintSpecs(hints, 1, 6), [{ lineNumber: 1, column: 5, label: 'ctx:', kind: 'parameter' }, { lineNumber: 6, column: 3, label: 'int', kind: 'type' }]);
  assert.deepStrictEqual(u.locRange({ line: 3, char: 5, endChar: 9 }), { startLineNumber: 4, startColumn: 6, endLineNumber: 4, endColumn: 10 });
  assert.deepStrictEqual(u.locRange({ line: 3, char: 5 }), { startLineNumber: 4, startColumn: 6, endLineNumber: 4, endColumn: 6 });
  const e = (l1, c1, l2, c2, t) => ({ range: { start: { line: l1, character: c1 }, end: { line: l2, character: c2 } }, newText: t });
  const m = (l1, c1, l2, c2, text) => ({ range: { startLineNumber: l1, startColumn: c1, endLineNumber: l2, endColumn: c2 }, text });
  assert.deepStrictEqual(u.formatSteps({ steps: [[e(0, 0, 0, 0, 'a')], [], [e(1, 2, 1, 4, '')]] }), [[m(1, 1, 1, 1, 'a')], [m(2, 3, 2, 5, '')]]);
  assert.deepStrictEqual(u.formatSteps({ edits: [e(2, 0, 3, 0, 'x\n')] }), [[m(3, 1, 4, 1, 'x\n')]]);
  assert.deepStrictEqual(u.formatSteps({ edits: [e(2, 0, 3, 0, 'x\n')], steps: [[e(0, 0, 0, 0, 'a')], [e(1, 0, 1, 0, 'b')]] }), [[m(3, 1, 4, 1, 'x\n')]], 'one batch of edits wins over the steps');
  assert.deepStrictEqual(u.formatSteps({ edits: [], steps: [] }), []);
  assert.deepStrictEqual(u.formatSteps({ edits: [] }), []);
  assert.deepStrictEqual(u.formatSteps(null), []);
});

test('scroll, zoom, timing and eviction helpers', () => {
  const top = n => n * 20;
  assert.strictEqual(u.revealTop(100, 104, { top, lineHeight: 20, height: 600, sticky: 60 }), 2000 - (600 - 100) / 2);
  assert.strictEqual(u.revealTop(100, 140, { top, lineHeight: 20, height: 600, sticky: 60 }), 2000 - 60 - 20);
  assert.strictEqual(u.revealTop(0, 0, { top, lineHeight: 20, height: 600 }), 0);
  assert.deepStrictEqual(u.wheelZoom(0, -120, 0), { acc: 0, step: 1 });
  assert.deepStrictEqual(u.wheelZoom(0, 10, 0), { acc: 10, step: 0 });
  assert.deepStrictEqual(u.wheelZoom(20, 10, 0), { acc: 0, step: -1 });
  assert.deepStrictEqual(u.wheelZoom(0, 3, 1), { acc: 0, step: -1 }, 'a line-mode notch is one step');
  assert.strictEqual(u.syncDelay(5000), 150);
  assert.strictEqual(u.syncDelay(350000), 250);
  assert.strictEqual(u.syncDelay(1e8), 1000);
  assert.deepStrictEqual(u.pickEvictions([{ key: 'a', used: 3 }, { key: 'b', used: 1 }, { key: 'c', used: 2 }], 1), ['b', 'c']);
  assert.deepStrictEqual(u.pickEvictions([{ key: 'a', used: 3 }], 1), []);
});

test('a draft is written once typing pauses, and at the latest a few seconds after the first edit it lacks', () => {
  assert.strictEqual(u.draftDelay(0, 0), 1000, 'the first edit waits for a pause');
  assert.strictEqual(u.draftDelay(0, 3000), 1000, 'typing on keeps waiting for a pause');
  assert.strictEqual(u.draftDelay(0, 4500), 500, 'but not past five seconds after the first edit');
  assert.strictEqual(u.draftDelay(0, 9000), 0, 'already overdue: at once');
  // Typing every 300 ms for ten seconds: each keystroke moves the timer, which still fires five
  // seconds after the first one
  let due = null;
  for (let now = 0; now <= 10000; now += 300) {
    if (due !== null && due <= now) break;
    due = now + u.draftDelay(0, now);
  }
  assert.strictEqual(due, 5000);
});

test('a draft names the base a save would: the loaded hash, the disk after Keep mine, new once gone', () => {
  assert.strictEqual(u.draftBase({ hash: 'h1', conflict: null }), 'h1');
  assert.strictEqual(u.draftBase({ hash: 'h1', conflict: { kind: 'modified', hash: 'h2', kept: false } }), 'h1', 'an open conflict keeps the base the edits were made on');
  assert.strictEqual(u.draftBase({ hash: 'h1', conflict: { kind: 'modified', hash: 'h2', kept: true } }), 'h2', 'Keep mine makes the disk the base');
  assert.strictEqual(u.draftBase({ hash: 'h1', conflict: { kind: 'deleted', hash: '', kept: false } }), 'new');
  assert.strictEqual(u.draftBase({ hash: '', conflict: null }), 'new');
});

test('restoring a draft: unsaved edits on the same base, a conflict on changed disk, the deleted banner when gone', () => {
  const draft = { base: 'h1', text: 'package a // mine\n' };
  assert.strictEqual(u.draftRestore(draft, { hash: 'h1', content: 'package a\n' }), 'apply');
  assert.strictEqual(u.draftRestore(draft, { hash: 'h2', content: 'package a // theirs\n' }), 'conflict');
  assert.strictEqual(u.draftRestore(draft, null), 'deleted');
  assert.strictEqual(u.draftRestore(draft, { hash: 'h3', content: 'package a // mine\n' }), 'same', 'saved elsewhere since: nothing to restore');
  assert.strictEqual(u.draftRestore({ base: 'h1', text: '\uFEFFx\n' }, { hash: 'h9', content: 'x\n' }), 'same', 'the BOM is no edit');
  assert.strictEqual(u.draftRestore({ base: 'new', text: 'x\n' }, { hash: 'h1', content: 'y\n' }), 'conflict', 'a draft of a new file meets a file that exists');
  assert.strictEqual(u.draftRestore(draft, { hash: 'h4', binary: true, content: 'Binary file (9 bytes)' }), 'skip');
});

test('a page back in the foreground writes its draft again unless the server still holds it', () => {
  assert.strictEqual(u.draftRecheck({ client: 'me' }, 'me'), 'ok');
  assert.strictEqual(u.draftRecheck(undefined, 'me'), 'write', 'discarded by another page');
  assert.strictEqual(u.draftRecheck({ client: 'other' }, 'me'), 'write', "another page's draft is not taken over this page's unsaved edits");
  assert.strictEqual(u.draftRecheck({ client: 'old' }, 'old'), 'ok', 'a restored draft stays the one the page answers for');
});

test('a page going away sends the drafts that fit in the keepalive budget', () => {
  assert.deepStrictEqual(u.keepaliveBatch([{ key: 'a', bytes: 40 }, { key: 'b', bytes: 30 }, { key: 'c', bytes: 20 }], 64), ['a', 'c']);
  assert.deepStrictEqual(u.keepaliveBatch([{ key: 'a', bytes: 65 }], 64), []);
  assert.deepStrictEqual(u.keepaliveBatch([], 64), []);
});

test('a comment marker shows where its text is near its line, exactly and then but for the white space around each line', () => {
  const anchor = ['package worker', '', 'func API() { serve() }'];
  const file = ['package worker', '', 'func API() { serve() }', '', 'func other() {}'];
  assert.strictEqual(u.anchorLine(file, 2, anchor), 2, 'where it was left');
  const moved = ['// added', '// lines', '// above', ...file];
  assert.strictEqual(u.anchorLine(moved, 2, anchor), 5, 'lines added above move it down');
  assert.strictEqual(u.anchorLine(file.slice(1), 2, anchor.slice(1)), 1, 'lines removed above move it up');
  const indented = ['package worker', '', '    func API() { serve() }   '];
  assert.strictEqual(u.anchorLine(indented, 2, anchor), 2, 'but for the white space around it');
  const twice = ['x', 'func API() { serve() }', 'y', 'z', 'func API() { serve() }', 'w'];
  assert.strictEqual(u.anchorLine(twice, 3, ['func API() { serve() }']), 4, 'the nearest place, below first');
  assert.strictEqual(u.anchorLine(twice, 2, ['func API() { serve() }']), 1);
  const far = [...Array(60).fill('// filler'), ...file];
  assert.strictEqual(u.anchorLine(far, 2, anchor), -1, `beyond ${u.ANCHOR_REACH} lines: nowhere near`);
  assert.strictEqual(u.anchorLine(far, 2, anchor, 200), 62, 'unless it reaches further');
  assert.strictEqual(u.anchorLine(file, 2, ['gone']), -1, 'text no longer there');
  assert.strictEqual(u.anchorLine(file, 2, []), -1, 'no text to look for');
  assert.strictEqual(u.anchorLine(['a'], 0, ['a', 'b', 'c']), -1, 'more text than the file has');
});

test('a comment marker stays where edits moved it, else goes where its text is, else where it showed last, else on its line', () => {
  const lines = ['a', 'b', 'target', 'c'];
  const m = { id: 't1', line: 2, anchor: ['target'] };
  assert.strictEqual(u.markerLine(m, { lines }), 2);
  assert.strictEqual(u.markerLine(m, { lines, kept: new Map([['t1', { line: 2, anchor: ['target'], at: 9 }]]) }), 9, 'drawn already: where the edits since moved it');
  assert.strictEqual(u.markerLine({ ...m, line: 1 }, { lines, kept: new Map([['t1', { line: 2, anchor: ['target'], at: 9 }]]) }), 2, 'its line changed: placed again');
  const left = { line: 2, anchor: ['edited away'], at: 3 };
  assert.strictEqual(u.markerLine({ ...m, anchor: ['edited away'] }, { lines, last: new Map([['t1', left]]) }), 3, 'its text gone: where it showed as its editor left the file');
  assert.strictEqual(u.markerLine({ ...m, anchor: ['edited away'] }, { lines }), 2, 'else its line');
  const base = { id: 't2', line: 9, anchor: [] };
  assert.strictEqual(u.markerLine(base, { lines, last: new Map([['t2', { line: 9, anchor: [], at: 4 }]]) }), 4, 'a base side thread\'s marker, its line the same');
  assert.strictEqual(u.markerLine({ ...base, line: 14 }, { lines, last: new Map([['t2', { line: 9, anchor: [], at: 4 }]]) }), 14,
    'its line moved since it showed (lines added above on disk): its new line');
  assert.strictEqual(u.markerLine({ line: 1, kind: 'open' }, { lines }), 1, 'a review comment\'s marker: its line, as before');
});

test('caretTarget: C with nothing selected comments the caret line inside a change, else the whole change', () => {
  const eu = require('../web/editorutil.js');
  const whole = { side: 'new', start: 1, end: 13 };
  assert.deepStrictEqual(eu.caretTarget(whole, 'new', 3), { side: 'new', start: 3, end: 3 });
  assert.deepStrictEqual(eu.caretTarget(whole, 'new', 14), whole, 'a caret outside the lines takes the whole change');
  assert.deepStrictEqual(eu.caretTarget(whole, 'old', 3), whole, 'a caret on the other side takes the whole change');
  assert.deepStrictEqual(eu.caretTarget(whole, 'new', 0), whole);
  assert.strictEqual(eu.caretTarget(null, 'new', 3), null);
});

test('revealDelta scrolls a box whole into its view, never pushing its top out', () => {
  const eu = require('../web/editorutil.js');
  const view = { top: 100, bottom: 500 };
  assert.strictEqual(eu.revealDelta({ top: 200, bottom: 300 }, view), 0);
  assert.strictEqual(eu.revealDelta({ top: 450, bottom: 560 }, view), 68, 'the bottom plus the pad comes in');
  assert.strictEqual(eu.revealDelta({ top: 60, bottom: 160 }, view), -48, 'a box above comes down');
  assert.strictEqual(eu.revealDelta({ top: 120, bottom: 700 }, view), 12, 'a box taller than the view keeps its top in');
});
