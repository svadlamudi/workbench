// Tests for web/reviewutil.js, the pure helpers of the review diff tab. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { reviewutil: r } = require('../web/reviewutil.js');
const { diffLines } = require('../web/editorutil.js');

// lc builds a Monaco ILineChange the way the diff editor reports one (1-based, an end of 0 for an
// empty side whose start is the line before the gap).
const lc = (os, oe, ms, me) => ({ originalStartLineNumber: os, originalEndLineNumber: oe, modifiedStartLineNumber: ms, modifiedEndLineNumber: me });

// monacoChanges are diffLines hunks as the diff editor reports them.
const monacoChanges = (a, b) => diffLines(a, b).map(h => lc(h.a0 === h.a1 ? h.a0 : h.a0 + 1, h.a0 === h.a1 ? 0 : h.a1, h.b0 === h.b1 ? h.b0 : h.b0 + 1, h.b0 === h.b1 ? 0 : h.b1));

// gitRuns are diffLines hunks as /api/changes reports them (gitdiff.go's parseHunks).
const gitRuns = (a, b) => diffLines(a, b).map((h, i) => {
  const id = 'h' + i, old = a.slice(h.a0, h.a1);
  if (h.b0 === h.b1) return { kind: 'del', start: h.b0 - 1, end: h.b0 - 1, id, old, ...(h.a0 ? { oldStart: h.a0 } : {}) };
  if (h.a0 === h.a1) return { kind: 'add', start: h.b0, end: h.b1 - 1, id };
  return { kind: 'mod', start: h.b0, end: h.b1 - 1, id, old, ...(h.a0 ? { oldStart: h.a0 } : {}) };
});

// A line added at the top, one inside func A, func B deleted and func C changed.
const BASE = ['package a', '', 'func A() {', '\treturn', '}', '', 'func B() {}', '// B', '', 'func C() {}', 'tail'];
const CUR = ['// doc', 'package a', '', 'func A() {', '\tx := 1', '\treturn', '}', '', '', 'func C() { // changed }', 'tail'];

test('turns line changes into half-open spans, an empty side being a gap', () => {
  assert.deepStrictEqual(r.spanOf(lc(0, 0, 1, 2)), { o0: 0, o1: 0, m0: 0, m1: 2 }); // inserted at the top
  assert.deepStrictEqual(r.spanOf(lc(4, 5, 3, 0)), { o0: 3, o1: 5, m0: 3, m1: 3 }); // two lines deleted below line 3
  assert.deepStrictEqual(r.spanOf(lc(7, 7, 8, 9)), { o0: 6, o1: 7, m0: 7, m1: 9 });
  assert.deepStrictEqual(['add', 'del', 'mod'], [lc(0, 0, 1, 2), lc(4, 5, 3, 0), lc(7, 7, 8, 9)].map(x => r.kindOf(r.spanOf(x))));
});

test('anchors a span on its first line, or the line above a gap', () => {
  const add = r.spanOf(lc(0, 0, 1, 2)), del = r.spanOf(lc(4, 5, 3, 0)), topDel = r.spanOf(lc(1, 2, 0, 0));
  assert.deepStrictEqual([r.anchorLine(add, 'modified'), r.anchorLine(add, 'original')], [0, 0]);
  assert.deepStrictEqual([r.anchorLine(del, 'modified'), r.anchorLine(del, 'original')], [2, 3]);
  assert.strictEqual(r.anchorLine(topDel, 'modified'), 0);
  assert.deepStrictEqual([...r.anchors([add, del, topDel])], [[0, [0, 2]], [2, [1]]]);
});

test('finds the span at a line, lines winning over a gap drawn there', () => {
  const spans = [{ o0: 0, o1: 0, m0: 0, m1: 2 }, { o0: 4, o1: 6, m0: 6, m1: 6 }, { o0: 7, o1: 8, m0: 7, m1: 9 }];
  assert.deepStrictEqual([0, 1, 2, 5, 6, 7, 8, 9].map(l => r.spanAt(spans, 'modified', l)), [0, 0, -1, 1, -1, 2, 2, -1]);
  assert.deepStrictEqual([0, 3, 4, 5, 7].map(l => r.spanAt(spans, 'original', l)), [0, -1, 1, 1, 2]);
  const touching = [{ o0: 2, o1: 2, m0: 2, m1: 4 }, { o0: 5, o1: 6, m0: 3, m1: 3 }]; // a gap drawn on a line another span covers
  assert.strictEqual(r.spanAt(touching, 'modified', 2), 0);
});

test('steps to the next or previous span from the caret, skipping refused ones', () => {
  const spans = [{ o0: 0, o1: 1, m0: 2, m1: 3 }, { o0: 5, o1: 6, m0: 10, m1: 12 }, { o0: 9, o1: 9, m0: 20, m1: 21 }];
  assert.strictEqual(r.stepSpan(spans, 'modified', 0, 1), 0);
  assert.strictEqual(r.stepSpan(spans, 'modified', 2, 1), 1); // from inside the first
  assert.strictEqual(r.stepSpan(spans, 'modified', 11, 1), 2);
  assert.strictEqual(r.stepSpan(spans, 'modified', 20, 1), -1);
  assert.strictEqual(r.stepSpan(spans, 'modified', 15, -1), 1);
  assert.strictEqual(r.stepSpan(spans, 'modified', 10, -1), 0);
  assert.strictEqual(r.stepSpan(spans, 'modified', 2, -1), -1);
  assert.strictEqual(r.stepSpan(spans, 'modified', 0, 1, i => i !== 0 && i !== 1), 2);
  assert.strictEqual(r.stepSpan(spans, 'original', 4, 1), 1);
  assert.deepStrictEqual([r.firstSpan(spans, 1), r.firstSpan(spans, -1), r.firstSpan(spans, 1, i => i > 0), r.firstSpan([], 1)], [0, 2, 1, -1]);
});

test('maps a line to the other side across changes', () => {
  const spans = monacoChanges(BASE, CUR).map(r.spanOf);
  assert.strictEqual(r.mapLine(spans, 0, 'original'), 1); // a line was inserted above
  assert.strictEqual(r.mapLine(spans, 3, 'original'), 5);
  assert.strictEqual(r.mapLine(spans, 6, 'original'), 7); // func B was deleted: the line above the gap
  assert.strictEqual(r.mapLine(spans, 10, 'original'), 10);
  assert.strictEqual(r.mapLine(spans, 4, 'modified'), 2); // the added line maps to the line above its gap
  assert.strictEqual(r.mapLine(spans, 10, 'modified'), 10);
  assert.strictEqual(r.mapLine([{ o0: 2, o1: 5, m0: 2, m1: 3 }], 4, 'original'), 2); // inside a change: clamped to its lines
});

test('reverts a span to the base lines, and reverting them all gives the base', () => {
  const spans = monacoChanges(BASE, CUR).map(r.spanOf);
  assert.deepStrictEqual(r.revertedLines(CUR, BASE, spans[0]), CUR.slice(1));
  let lines = CUR;
  for (const s of [...spans].reverse()) lines = r.revertedLines(lines, BASE, s);
  assert.deepStrictEqual(lines, BASE);
  assert.deepStrictEqual(r.revertedLines(['a', 'b', ''], ['a', 'b'], r.spanOf(lc(2, 0, 3, 3))), ['a', 'b']); // a trailing newline added
});

test('places git runs on the base side, where edits of the working file do not move them', () => {
  const runs = r.runSpans(gitRuns(BASE, CUR));
  assert.deepStrictEqual(runs.map(x => [x.kind, x.o0, x.o1]), [['add', 0, 0], ['add', 3, 3], ['del', 6, 8], ['mod', 9, 10]]);
  assert.deepStrictEqual(r.runSpans([{ kind: 'mod', start: 0, end: 0, id: 'a', old: ['x'] }]).map(x => [x.o0, x.o1]), [[0, 1]]); // oldStart 0 is left out of the JSON
  assert.deepStrictEqual(r.runSpans([{ kind: 'del', start: 3, end: 3, id: 'a', old: ['x', 'y'], oldStart: 4, oldMore: 3 }]).map(x => [x.o0, x.o1]), [[4, 9]]);
});

test('maps diff spans to the runs they show', () => {
  const spans = monacoChanges(BASE, CUR).map(r.spanOf), runs = r.runSpans(gitRuns(BASE, CUR));
  assert.deepStrictEqual(r.mapRuns(spans, runs), [[0], [1], [2], [3]]);
  // an unsaved line typed at the end: a span of its own without a run; the others keep theirs
  assert.deepStrictEqual(r.mapRuns(monacoChanges(BASE, [...CUR, '// typed']).map(r.spanOf), runs), [[0], [1], [2], [3], []]);
  // and with the lines above it edited too, so the current side moved: still on the base side
  assert.deepStrictEqual(r.mapRuns(monacoChanges(BASE, ['// more', ...CUR]).map(r.spanOf), runs), [[0], [1], [2], [3]]);
  // the diff splits a run in two: both show it
  assert.deepStrictEqual(r.mapRuns([{ o0: 2, o1: 3, m0: 2, m1: 3 }, { o0: 4, o1: 5, m0: 4, m1: 6 }], [{ o0: 2, o1: 5, kind: 'mod' }]), [[0], [0]]);
});

test('matches a gap a line off, and pairs what is left over in order when asked', () => {
  assert.deepStrictEqual(r.mapRuns([{ o0: 4, o1: 4, m0: 4, m1: 5 }], [{ o0: 5, o1: 5, kind: 'add' }]), [[0]]);
  const spans = [{ o0: 1, o1: 1, m0: 1, m1: 3 }], runs = [{ o0: 3, o1: 3, kind: 'add' }];
  assert.deepStrictEqual(r.mapRuns(spans, runs), [[]]);
  assert.deepStrictEqual(r.mapRuns(spans, runs, { pair: true }), [[0]]);
  assert.deepStrictEqual(r.mapRuns(spans, [{ o0: 3, o1: 5, kind: 'mod' }], { pair: true }), [[]]); // kinds differ
  assert.deepStrictEqual(r.mapRuns(spans, [...runs, { o0: 8, o1: 8, kind: 'add' }], { pair: true }), [[]]); // counts differ
});

test('counts reviewed spans and words the counter', () => {
  const keys = ['a', 'b', 'c'];
  const states = r.spanStates([[0], [1, 2], [], [2]], keys, new Set(['a', 'b']));
  assert.deepStrictEqual(states, ['all', 'some', null, 'none']);
  assert.deepStrictEqual(r.counts(states), { differences: 4, reviewable: 3, reviewed: 1 });
  assert.strictEqual(r.countText(r.counts(states)), '4 differences, 1 reviewed');
  assert.strictEqual(r.countText({ differences: 1, reviewable: 0, reviewed: 0 }), '1 difference');
  assert.strictEqual(r.countText({ differences: 2, reviewable: 0, reviewed: 0 }, 'all'), '2 differences, reviewed');
  assert.strictEqual(r.countText({ differences: 2, reviewable: 0, reviewed: 0 }, 'none'), '2 differences, not reviewed');
  assert.strictEqual(r.countText({ differences: 0, reviewable: 0, reviewed: 0 }), 'No differences');
});

const CHANGES = {
  base: 'origin/main',
  repos: [{ path: '' }, { path: 'svc' }],
  files: [
    { path: '/p/svc/z.go', rel: 'svc/z.go', repo: 'svc', status: 'M', changes: [] },
    { path: '/p/b.go', rel: 'b.go', repo: '', status: 'A', untracked: true, changes: [] },
    { path: '/p/a.go', rel: 'a.go', repo: '', status: 'M', changes: [] },
    { path: '/p/svc/new.go', rel: 'svc/new.go', status: 'A', untracked: true, changes: [] },
  ],
  deleted: [{ repo: '', rel: 'old.go', path: '/p/old.go' }],
};

test('lists the change set in the Changes view order', () => {
  assert.deepStrictEqual(r.changeSet(CHANGES).map(e => [e.rel, e.repo, e.deleted, e.untracked]), [
    ['a.go', '', false, false], ['old.go', '', true, false], ['b.go', '', false, true], ['svc/z.go', 'svc', false, false], ['svc/new.go', 'svc', false, true],
  ]);
  assert.deepStrictEqual(r.changeSet(null), []);
  assert.deepStrictEqual([r.fileText(2, 12), r.fileText(-1, 3), r.fileText(-1, 0)], ['file 3 of 12', 'file – of 3', 'No files']);
});

test('steps through files without wrapping, from outside the set at its ends', () => {
  const set = r.changeSet(CHANGES), rel = e => e && e.rel;
  assert.strictEqual(rel(r.stepFile(set, '/p/a.go', 1)), 'old.go');
  assert.strictEqual(rel(r.stepFile(set, '/p/a.go', -1)), null);
  assert.strictEqual(rel(r.stepFile(set, '/p/svc/new.go', 1)), null);
  assert.strictEqual(rel(r.stepFile(set, '/p/elsewhere.go', 1)), 'a.go');
  assert.strictEqual(rel(r.stepFile(set, '/p/elsewhere.go', -1)), 'svc/new.go');
  assert.strictEqual(rel(r.stepFile(set, '/p/a.go', 1, e => !e.deleted)), 'b.go');
});

test('finds the next file with changes not reviewed, wrapping around', () => {
  const set = r.changeSet(CHANGES);
  const stops = [{ path: '/p/a.go', key: 'a.go\n1' }, { path: '/p/b.go', key: 'b.go\n' }, { path: '/p/svc/z.go', key: 'svc/z.go\n' }];
  const rel = e => e && e.rel;
  assert.strictEqual(rel(r.pendingFile(set, '/p/a.go', stops, new Set())), 'b.go'); // old.go has no stops
  assert.strictEqual(rel(r.pendingFile(set, '/p/a.go', stops, new Set(['b.go\n']))), 'svc/z.go');
  assert.strictEqual(rel(r.pendingFile(set, '/p/svc/z.go', stops, new Set(['b.go\n']))), 'a.go');
  assert.strictEqual(rel(r.pendingFile(set, '/p/a.go', stops, new Set(['b.go\n', 'svc/z.go\n']))), null);
});

test('decides what the tab shows for every edge state', () => {
  const base = { exists: true, commit: 'c0ffee00aa', short: 'c0ffee00', label: 'origin/main', content: 'x' };
  const kind = (b, c) => { const v = r.viewOf(b, c); return [v.kind, v.left, v.right]; };
  assert.deepStrictEqual(kind(base, { exists: true }), ['diff', 'base', 'file']);
  assert.deepStrictEqual(kind({ ...base, exists: false }, { exists: true }), ['new', 'empty', 'file']);
  assert.deepStrictEqual(kind({ exists: false, commit: '', reason: 'not in a git repository' }, { exists: true }), ['nobase', 'empty', 'file']);
  assert.deepStrictEqual(kind(base, { exists: false }), ['deleted', 'base', 'empty']);
  assert.deepStrictEqual(kind({ ...base, exists: false }, { exists: false }), ['gone', null, null]);
  assert.deepStrictEqual(kind(base, { exists: true, binary: true }), ['binary', null, null]);
  assert.deepStrictEqual(kind({ ...base, binary: true, large: true }, { exists: true }), ['binary', null, null]);
  assert.strictEqual(r.viewOf({ ...base, binary: true, large: true }, { exists: true }).large, true);
  assert.strictEqual(r.viewOf({ ...base, binary: true }, { exists: false }).deleted, true);
  assert.deepStrictEqual(kind({ error: 'boom' }, { exists: true }), ['error', null, null]);
  assert.strictEqual(r.viewOf(base, { error: 'nope' }).which, 'file');
});

test('words the banners', () => {
  const base = { exists: true, commit: 'c0ffee00aa', short: 'c0ffee00', label: 'origin/main' };
  const texts = (view, ctx) => r.banners(view, { rel: 'a/b.go', base, ...ctx }).map(b => [b.kind, b.text, b.actions.join(',')]);
  assert.deepStrictEqual(texts({ kind: 'diff', left: 'base', right: 'file' }, { identical: true }), [['identical', 'Contents are identical', 'hide']]);
  assert.deepStrictEqual(texts({ kind: 'diff', left: 'base', right: 'file' }, { identical: true, hidden: new Set(['identical']) }), []);
  assert.deepStrictEqual(texts({ kind: 'diff', left: 'base', right: 'file' }, { identical: true, eol: { base: '\r\n', cur: '\n' } }),
    [['identical', 'Contents are identical apart from line breaks (origin/main: CRLF, current: LF)', 'hide']]);
  assert.deepStrictEqual(texts({ kind: 'new', left: 'empty', right: 'file' }, { dirty: true }), [
    ['new', 'New file: a/b.go is not in origin/main (c0ffee00)', ''], ['dirty', 'The current version has unsaved changes: they are part of the diff', 'save,discard'],
  ]);
  assert.deepStrictEqual(texts({ kind: 'deleted', left: 'base', right: 'empty' }, {}), [['deleted', 'Deleted file: a/b.go is in origin/main (c0ffee00), not in the working tree', '']]);
  assert.deepStrictEqual(texts({ kind: 'gone', left: null, right: null }, { canClose: true }), [['gone', 'a/b.go no longer exists, here or in origin/main', 'close']]);
  assert.deepStrictEqual(texts({ kind: 'binary', left: null, right: null }, { fileState: 'none' }), [['binary', 'Binary file: there is no text to compare', 'review']]);
  assert.deepStrictEqual(texts({ kind: 'binary', large: true, left: null, right: null }, { size: 9437184, fileState: 'all' }), [['binary', 'File too large to compare (9 MB)', 'unreview']]);
  assert.deepStrictEqual(texts({ kind: 'nobase', left: 'empty', right: 'file' }, { base: { exists: false, reason: 'not in a git repository' } }), [['nobase', 'No base version: not in a git repository', '']]);
  assert.deepStrictEqual(texts({ kind: 'error', which: 'base', left: null, right: null }, { error: 'boom' }), [['error', 'Cannot load the base version: boom', 'retry']]);
  assert.deepStrictEqual(texts({ kind: 'diff', left: 'base', right: 'file' }, { quitEarly: true }), [['approx', 'The diff took too long to compute and may not be exact', '']]);
});

test('heads the base pane with the short commit and the file', () => {
  assert.deepStrictEqual(r.baseHeader({ exists: true, commit: 'c0ffee00aa11', short: 'c0ffee00', label: 'origin/main' }, 'a.go'), { text: 'c0ffee00 a.go', title: 'origin/main at c0ffee00aa11' });
  assert.deepStrictEqual(r.baseHeader({ exists: false, commit: 'c0ffee00aa11', label: 'HEAD' }, 'a.go'), { text: 'c0ffee00 a.go', title: 'HEAD at c0ffee00aa11 (no such file there)' });
  assert.deepStrictEqual(r.baseHeader({ exists: false, commit: '', reason: 'not in a git repository' }, 'a.go'), { text: 'a.go', title: 'No base version: not in a git repository' });
  assert.deepStrictEqual([r.sizeText(512), r.sizeText(1536), r.sizeText(12 << 20), r.eolName('crlf'), r.eolName('\n')], ['512 bytes', '1.5 KB', '12 MB', 'CRLF', 'LF']);
});

test('maps keys to review tab actions', () => {
  const k = (key, code, mods = {}) => r.reviewKey({ key, code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
  assert.deepStrictEqual([
    k('x', 'KeyX'), k('y', 'KeyY'), k('X', 'KeyX', { shiftKey: true }), k('≈', 'KeyX', { altKey: true }), k('˛', 'KeyX', { altKey: true, shiftKey: true }),
    k('u', 'KeyU'), k('d', 'KeyD'), k('∂', 'KeyD', { altKey: true }), k('F7', 'F7'), k('F7', 'F7', { shiftKey: true }),
    k('ArrowDown', 'ArrowDown', { altKey: true }), k('ArrowUp', 'ArrowUp', { altKey: true }), k('ArrowRight', 'ArrowRight', { ctrlKey: true, metaKey: true }),
    k('ArrowRight', 'ArrowRight', { ctrlKey: true, altKey: true }), k('ArrowDown', 'ArrowDown', { metaKey: true }), k('F4', 'F4'), k('z', 'KeyZ', { metaKey: true }),
    k('0', 'Digit0', { ctrlKey: true }), k('F10', 'F10', { shiftKey: true }),
  ], ['toggle', 'toggle', 'toggleFile', 'toggle', 'toggleFile', 'filter', 'oldCode', 'oldCode', 'next', 'prev', 'next', 'prev', 'revert', 'revert', 'jump', 'jump', 'undo', 'zoomReset', 'menu']);
  for (const [key, code, mods] of [['x', 'KeyX', { metaKey: true }], ['c', 'KeyC', { metaKey: true }], ['a', 'KeyA'], ['U', 'KeyU', { shiftKey: true }], ['z', 'KeyZ', { metaKey: true, shiftKey: true }],
    ['ArrowDown', 'ArrowDown', { metaKey: true, shiftKey: true }], ['ArrowRight', 'ArrowRight', { metaKey: true }], ['F7', 'F7', { ctrlKey: true }], ['ArrowDown', 'ArrowDown']]) {
    assert.strictEqual(k(key, code, mods), null, `${key} ${JSON.stringify(mods)}`);
  }
  assert.deepStrictEqual([r.kbd('revert', true), r.kbd('revert', false), r.kbd('jump', true), r.kbd('nope', true)], ['⌃⌘→', 'Ctrl+Alt+→', '⌘↓', '']);
});

test('comments with C, which no modifier may come with', () => {
  const k = (key, code, mods = {}) => r.reviewKey({ key, code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
  assert.strictEqual(k('c', 'KeyC'), 'comment');
  assert.deepStrictEqual([k('C', 'KeyC', { shiftKey: true }), k('ç', 'KeyC', { altKey: true }), k('c', 'KeyC', { ctrlKey: true })], [null, null, null]);
  assert.strictEqual(r.kbd('comment', true), 'C');
});
