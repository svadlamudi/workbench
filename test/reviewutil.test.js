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

test('countShort is the narrow toolbar\'s counter', () => {
  for (const [c, fileState, want] of [
    [{ differences: 1, reviewable: 1, reviewed: 0 }, null, '0/1'],
    [{ differences: 12, reviewable: 12, reviewed: 7 }, null, '7/12'],
    [{ differences: 0 }, null, '0'],
    [{ differences: 3, reviewable: 0 }, 'all', 'Reviewed'],
    [{ differences: 3, reviewable: 0 }, 'none', 'Not reviewed'],
    [{ differences: 3, reviewable: 0 }, null, '3'],
  ]) assert.strictEqual(r.countShort(c, fileState), want, JSON.stringify([c, fileState]));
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
  // the changes still read: nothing for a fast read, then "Loading files…"; a list there says its place
  for (const [loading, total, want] of [[0, 0, ''], [299, 0, ''], [300, 0, 'Loading files…'], [5000, 0, 'Loading files…'], [400, 3, 'file – of 3'], [null, 0, 'No files']]) {
    assert.strictEqual(r.fileText(-1, total, { loading }), want, `${loading}/${total}`);
  }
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

// ---- a round's one state (roundPhase)

test('a round moves queued → sending → working → answered → done, one word each', () => {
  const R = r, at = '2026-01-10T12:00:00Z';
  const ids = (r, ctx) => R.roundPhase(r, ctx).id;
  const queued = { n: 2, verdict: 'changes', queuedAt: at }, sent = { n: 2, verdict: 'changes', delivered: 'typed', deliveredAt: at };
  assert.strictEqual(ids(null), 'unsent', 'the round being drafted');
  assert.strictEqual(ids(null, { sending: true }), 'sending', 'its Send clicked');
  assert.strictEqual(ids({ n: 2, verdict: 'changes' }), 'unsent', 'recorded, reached no session');
  assert.deepStrictEqual([ids(queued), R.roundPhase({ ...queued, lastError: 'busy: at work' }).error], ['queued', 'busy: at work']);
  assert.strictEqual(ids(queued, { sending: true }), 'sending', 'Send now clicked on a queued round');
  assert.strictEqual(ids(sent, { latest: true, open: 3 }), 'working', 'just delivered, the agent not seen yet: it is with the agent');
  assert.strictEqual(ids(sent, { latest: true, open: 3, agent: 'work' }), 'working');
  assert.strictEqual(ids(sent, { latest: true, open: 3, agent: 'stopped' }), 'stopped', 'a dead session is never "working… 3m so far"');
  assert.strictEqual(ids(sent, { latest: true, open: 3, agent: 'idle' }), 'answered', 'the ticket is back with you: the chip\'s word');
  assert.strictEqual(ids({ ...sent, outcome: { text: 'Fixed two.', at } }, { latest: true, open: 1, agent: 'work' }), 'answered', 'its outcome is recorded');
  assert.strictEqual(ids(sent, { latest: false, open: 2, agent: 'work' }), 'answered', 'only the newest round can be live');
  assert.strictEqual(ids(sent, { latest: true, open: 0, yours: 2 }), 'answered', 'every comment got an answer, some wait on you');
  assert.strictEqual(ids(sent, { latest: true, open: 0 }), 'done');
  assert.deepStrictEqual([ids({ n: 3, verdict: 'approved', delivered: 'typed' }), R.roundPhase({ n: 3, verdict: 'approved' }).word], ['done', 'approved']);
  assert.strictEqual(ids({ n: 3, verdict: 'approved', queuedAt: at }), 'queued', 'an approval waits for the agent as any round');
  for (const p of Object.values(R.ROUND_PHASES)) assert.ok(p.word && p.glyph && p.tone, JSON.stringify(p));
});

test('a round the agent took itself while it was queued is not queued: its outcome says it reached the agent', () => {
  const R = r, at = '2026-01-10T12:00:00Z';
  // as the server keeps it once the outcome is recorded (roundoutcome.go: delivered "taken")
  const taken = { n: 1, verdict: 'changes', author: 'reviewer', delivered: 'taken', deliveredAt: at, outcome: { text: 'Fixed.', commits: '1a2b3c4..5d6e7f8', at } };
  const next = { n: 2, verdict: 'changes', author: 'reviewer', queuedAt: at };
  const st = { rounds: [taken, next] };
  assert.deepStrictEqual(R.queuedRounds(st).map(r => r.n), [2], 'queued only the one not yet delivered');
  assert.strictEqual(R.roundPhase(taken, { open: 2 }).id, 'answered');
  assert.strictEqual(R.DELIVERED.taken, 'The agent took it itself');
  assert.ok(!/queued/.test(R.roundsTip({ rounds: [taken] })), R.roundsTip({ rounds: [taken] }));
});

test('agentOf reads the agent from the item the chip reads', () => {
  const R = r;
  assert.deepStrictEqual([R.agentOf(null), R.agentOf({ step: { tone: 'work' } }), R.agentOf({ agentWorking: true }), R.agentOf({ step: { tone: 'fail' } }), R.agentOf({ state: 'fail' }), R.agentOf({ step: { tone: 'you' } })],
    ['', 'work', 'work', 'stopped', 'stopped', 'idle']);
});

test('queuedWhy is the one line a queued round shows in Rounds and Comments', () => {
  const R = require('../web/reviewutil.js').reviewutil || require('../web/reviewutil.js');
  assert.equal(R.queuedWhy(R.roundPhase({ n: 4, queuedAt: '2026-01-01T00:00:00Z' })), 'goes when the agent is idle');
  assert.equal(R.queuedWhy(R.roundPhase({ n: 4, queuedAt: '2026-01-01T00:00:00Z', lastError: 'no conversation to resume' })), 'last try: no conversation to resume');
  assert.equal(R.queuedWhy(R.roundPhase({ n: 4, queuedAt: '2026-01-01T00:00:00Z', lastError: 'no-session: no conversation of PROJ-12 to resume' })), 'last try: no conversation of PROJ-12 to resume', 'the server\'s reason code is not for reading');
  // Z7-09: an agent not registered yet is no failed try: words, no code, no session id, no "last try"
  const starting = R.queuedWhy(R.roundPhase({ n: 4, queuedAt: '2026-01-01T00:00:00Z', lastError: 'busy: claude in PROJ-12-2 has not registered yet' }));
  assert.equal(starting, 'waits for the agent to start, then goes by itself');
  assert.equal(R.queuedWhy({ error: 'busy: claude in PROJ-12-2 has not registered yet' }), starting);
  const tip = R.roundsTip({ rounds: [{ n: 4, verdict: 'changes', queuedAt: '2026-01-01T00:00:00Z', lastError: 'busy: claude in PROJ-12-2 has not registered yet' }] });
  assert.ok(/waits for the agent to start/.test(tip) && !/busy:|PROJ-12-2|last try/.test(tip), tip);
});

test('a round held for its Undo window says where it goes, and Undo says the drafts are drafts again', () => {
  assert.deepStrictEqual([r.holdText(2, 'PROJ-12'), r.holdText(3, '')], ['Sending round 2 to PROJ-12\'s agent…', 'Sending round 3 to the agent…']);
  assert.strictEqual(r.undoneText(2), 'Round 2 not sent: its comments are drafts again');
});

test('the Terminals pane says a held round is sending, and the round-sent toast names the workspace whose agent started, not its session', () => {
  for (const [label, got, want] of [
    ['held round 2', r.sendingText(2), 'Sending round 2…'],
    ['started for a ticket', r.startedFor('PROJ-12'), "started PROJ-12's agent"],
    ['started for a named space', r.startedFor('scratch'), "started scratch's agent"],
  ]) assert.strictEqual(got, want, label);
});

test('sending a round has one name, the title follows the verdict, and a count that differs from the chip says why', () => {
  assert.deepStrictEqual([r.sendTitle(2), r.approveTitle('PROJ-12'), r.approveTitle('')], ['Send round 2', 'Approve PROJ-12', 'Approve']);
  assert.strictEqual(r.countNote(5, 7, 2), '5 of 7 drafts are in this round; 2 are on outdated lines and go along in a section of their own.');
  assert.strictEqual(r.countNote(6, 7, 1), '6 of 7 drafts are in this round; 1 is on outdated lines and goes along in a section of its own.');
  assert.deepStrictEqual([r.countNote(5, 5, 0), r.countNote(5, 7, 1), r.countNote(5, 7, 0)], ['', '', ''], 'said only when the outdated lines are the whole difference');
});

test('the list of what a round sends says why it counts more than the drafts', () => {
  assert.deepStrictEqual([r.goesText(12, 7), r.goesText(7, 7), r.goesText(1, 0), r.goesText(2, 1)],
    ['12 comments go with it: your 7 drafts and 5 sent before that are still open:', '7 comments go with it:', '1 comment goes with it:', '2 comments go with it: your 1 draft and 1 sent before that is still open:']);
});

test('the send toast says so when the send took a later number than the page named', () => {
  const R = r;
  const sent = { ok: true }, j = { round: 6, delivered: 'typed' };
  assert.equal(R.sentToast(sent, j, 3, 6).text, 'Round 6 sent: 3 comments');
  assert.equal(R.sentToast(sent, j, 3).text, 'Round 6 sent: 3 comments', 'no number was shown');
  assert.equal(R.sentToast(sent, j, 3, 5).text, 'Sent as round 6 (a round 5 file was already there): 3 comments');
  assert.deepEqual(R.sentToast({ ok: true, queued: true }, { round: 6 }, 1, 5), { text: 'Round 6 queued (a round 5 file was already there): 1 comment. It goes when the agent is idle', undo: 6 });
  assert.equal(R.renumbered(5, 5), '');
  assert.equal(R.sentLine('Queued: sends when the agent is idle', 5, 6), 'Sent as round 6 (a round 5 file was already there). Queued: sends when the agent is idle', 'the dialog\'s result line');
  assert.equal(R.sentLine('Sent to the agent', 5, 5), 'Sent to the agent');
});

test('no user-facing string says Submit Review', () => {
  const fs = require('node:fs'), path = require('node:path');
  for (const file of ['changes.js', 'review.js', 'reviewutil.js', 'doccomments.js', 'artifacts.js']) {
    const code = fs.readFileSync(path.join(__dirname, '../web', file), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
    assert.deepEqual(code.match(/Submit Review|'Submit'|>Submit</g), null, file);
  }
});

// W115 (the owner's ruling): the foot stays on a ticket's workspace in every status till it ships;
// Approve is off while anything blocks it, the why saying what, never queued behind the agent or its
// helpers; an idle agent not handed off yet can be asked to.
test('reviewFoot: always there, off while the agent or its helpers work (W115)', () => {
  const me = { name: 'Agent (this session)', kind: 'session', started: '2026-01-01T10:00:00Z' };
  const team = [{ name: 'fable-handoff', kind: 'teammate' }, { name: 'fable-ops-skills', kind: 'teammate' }];
  const foot = o => { const f = r.reviewFoot({ ticket: true, status: 'awaiting-review', next: 2, rounds: [{ n: 1, verdict: 'changes', delivered: 'typed' }], ...o }); return f && [f.label, f.why, f.helpers.length, f.ask]; };
  const NH = "The agent hasn't handed this off for review yet";
  for (const [name, o, want] of [
    ['research, no round, the agent at work', { status: 'research', rounds: [], helpers: [me] }, ['Approve & open draft PRs…', NH, 1, false]],
    ['research, no round, the agent idle: Ask for hand-off', { status: 'research', rounds: [], idle: true }, ['Approve & open draft PRs…', NH, 0, true]],
    ['planning, no round, no session: nothing to ask', { status: 'planning', rounds: [] }, ['Approve & open draft PRs…', NH, 0, false]],
    ['implementing, no round, idle but a helper works: not asked', { status: 'implementing', rounds: [], idle: true, helpers: [team[0]] }, ['Approve & open draft PRs…', NH, 1, false]],
    ['awaiting review, the agent at work', { helpers: [me] }, ['Approve & open draft PRs…', 'The agent is working · you can approve once it finishes', 1, false]],
    ['awaiting review, its helpers at work', { helpers: team }, ['Approve & open draft PRs…', 'Its 2 helpers are still working (fable-handoff, fable-ops-skills) · you can approve once they finish', 2, false]],
    ['awaiting review, one helper', { helpers: [team[0]] }, ['Approve & open draft PRs…', 'Its helper is still working (fable-handoff) · you can approve once it finishes', 1, false]],
    ['the agent and its helpers, PRs open', { prs: 1, helpers: [me, ...team] }, ['Submit review…', 'The agent and its 2 helpers are working (fable-handoff, fable-ops-skills) · you can submit once they finish', 3, false]],
    ['awaiting review, nothing at work: Approve on', { idle: true }, ['Approve & open draft PRs…', '', 0, false]],
    ['drafts still go as a round while helpers work', { going: 2, helpers: team }, ['Send round 2 · 2 comments…', '', 2, false]],
  ]) assert.deepStrictEqual(foot(o), want, name);
  assert.deepStrictEqual([r.helpersLabel([me]), r.helpersLabel([me, ...team]), r.helpersLabel(team)], ['The agent is still working', 'The agent and 2 helpers still working', '2 helpers still working']);
  assert.deepStrictEqual(r.helperRows([me], Date.parse('2026-01-01T10:07:00Z')), [{ name: 'Agent (this session)', kind: 'session', ran: '7 min', quiet: '' }]);
  assert.strictEqual(r.handoffAsk('ACME-12'), 'Please hand ACME-12 off for review now: write the hand-off and set its status to awaiting-review.');
});

test('reviewFoot: the Changes pane foot of a ticket under review (r28)', () => {
  const sent = { n: 1, verdict: 'changes', delivered: 'typed' };
  const foot = o => { const f = r.reviewFoot({ ticket: true, status: 'awaiting-review', next: 2, rounds: [sent], ...o }); return f && [f.label, f.verdict, f.why]; };
  for (const [name, o, want] of [
    ['drafts saved: send the round', { going: 7 }, ['Send round 2 · 7 comments…', 'changes', '']],
    ['one draft', { going: 1 }, ['Send round 2 · 1 comment…', 'changes', '']],
    ['no drafts: approve', {}, ['Approve & open draft PRs…', 'approve', '']],
    ['PRs open: submit, no verdict picked', { prs: 2 }, ['Submit review…', '', '']],
    ['the agent still on the round', { now: { n: 3, phase: r.roundPhase({ delivered: 'typed' }, { latest: true, open: 1, agent: 'work' }) } }, ['Approve & open draft PRs…', 'approve', 'The agent is still on round 3 · you can approve when it answers']],
    ['…with PRs open', { prs: 1, now: { n: 3, phase: r.roundPhase({ delivered: 'typed' }, { latest: true, open: 1, agent: 'work' }) } }, ['Submit review…', '', 'The agent is still on round 3 · you can submit when it answers']],
    ['the agent answered', { now: { n: 3, phase: r.roundPhase({ delivered: 'typed' }, { latest: true, open: 0 }) } }, ['Approve & open draft PRs…', 'approve', '']],
    ['a round queued', { queued: [4] }, ['Approve & open draft PRs…', 'approve', 'Round 4 has not reached the agent yet · it goes when the agent is idle']],
    ['drafts go after a queued round', { going: 2, queued: [4] }, ['Send round 2 · 2 comments…', 'changes', '']],
    ['a round on its way', { going: 2, sending: 2 }, ['Send round 2 · 2 comments…', 'changes', 'Round 2 is on its way to the agent']],
    ['a comment being written', { writing: 1 }, ['Approve & open draft PRs…', 'approve', 'Save or cancel the comment being written first']],
    ['two being written', { going: 1, writing: 2 }, ['Send round 2 · 1 comment…', 'changes', 'Save or cancel the comments being written first']],
    ['approved, PRs not open yet', { rounds: [sent, { n: 2, verdict: 'approve' }] }, ['Approve & open draft PRs…', 'approve', 'Approved in round 2 · the agent is committing and opening the draft PRs']],
    ['not handed off yet', { early: true, earlyWhy: 'no hand-off yet' }, ['Approve & open draft PRs…', 'approve', 'no hand-off yet']],
    ['implementing with a round out', { status: 'implementing', now: { n: 1, phase: r.roundPhase({ delivered: 'typed' }, { latest: true, open: 1, agent: 'work' }) } }, ['Approve & open draft PRs…', 'approve', 'The agent is still on round 1 · you can approve when it answers']],
    ['implementing, no round yet: there, off till the agent hands off (W115)', { status: 'implementing', rounds: [] }, ['Approve & open draft PRs…', 'approve', "The agent hasn't handed this off for review yet"]],
    ['its status not known yet', { status: '', rounds: [] }, null],
    ['done', { status: 'done' }, null],
    ['awaiting review, no round yet', { rounds: [] }, ['Approve & open draft PRs…', 'approve', '']],
    ['merged', { status: 'merged' }, null],
    ['parked', { status: 'parked' }, null],
    ['shipped', { shipped: true }, null],
    ['not a ticket\'s own workspace', { ticket: false }, null],
  ]) assert.deepStrictEqual(foot(o), want, name);
  assert.strictEqual(r.reviewFoot({ ticket: true, status: 'awaiting-review' }).tip, 'The agent commits each repo, pushes the branch and opens draft PRs; drafts notify no one');
  assert.strictEqual(r.reviewFoot({ ticket: true, status: 'awaiting-review', queued: [2] }).tip, 'Round 2 has not reached the agent yet · it goes when the agent is idle');
});

test('latestRound: a ticket\'s newest round and its one state, from its review summary and its agent (r32)', () => {
  const at = o => { const x = r.latestRound(o); return x && [x.n, x.phase.id, x.phase.word]; };
  for (const [name, o, want] of [
    ['no round sent', {}, null],
    ['the agent at work on it', { sent: 2, agent: 'work' }, [2, 'working', 'agent working']],
    ['its session died', { sent: 2, agent: 'stopped' }, [2, 'stopped', 'agent stopped']],
    ['the agent rests, nothing open', { sent: 2 }, [2, 'done', 'done']],
    ['the agent rests, comments of its own left open', { sent: 2, open: 3 }, [2, 'answered', 'answered']],
    ['the open ones are drafts', { sent: 2, open: 3, drafts: 3 }, [2, 'done', 'done']],
    ['approved, with comments of an older round open', { sent: 41, verdict: 'approved', open: 5, agent: 'work' }, [41, 'done', 'approved']],
    ['a round queued', { sent: 3, queued: [4, 5] }, [4, 'queued', 'queued']],
  ]) assert.deepStrictEqual(at(o), want, name);
});

test('approvedToast says what the agent does next', () => {
  for (const [repos, prs, want] of [
    [3, false, 'Approved · the agent is committing and opening 3 draft PRs'],
    [1, false, 'Approved · the agent is committing and opening 1 draft PR'],
    [0, false, 'Approved · the agent is committing and opening the draft PRs'],
    [2, true, 'Approved · the agent is updating 2 PRs'],
  ]) assert.strictEqual(r.approvedToast(repos, prs), want);
});

test('stranded: the first queued round that met no session and no conversation to resume (r29)', () => {
  const q = (n, lastError = '') => ({ n, verdict: 'changes', queuedAt: '2026-01-02T04:20:00Z', ...(lastError ? { lastError } : {}) });
  for (const [name, rounds, want] of [
    ['none queued', [{ n: 1, verdict: 'changes', delivered: 'typed' }], 0],
    ['queued, the agent only busy', [q(2)], 0],
    ['queued, it failed for another reason', [q(2, 'failed: tmux is gone')], 0],
    ['queued with no session', [q(2, 'no-session: no conversation of KEY-1 to resume')], 2],
    ['the first such of two', [q(2), q(3, 'no-session: no conversation of KEY-1 to resume')], 3],
    ['no state', null, 0],
  ]) assert.strictEqual(r.stranded(rounds ? { rounds } : null), want, name);
});

test('reviewFoot: a round with no session to go to starts one, unless drafts or a send come first (r29)', () => {
  const sent = { n: 1, verdict: 'changes', delivered: 'typed' };
  const foot = o => { const f = r.reviewFoot({ ticket: true, status: 'implementing', next: 3, rounds: [sent, { n: 2, verdict: 'changes', queuedAt: 'x' }], queued: [2], ...o }); return f && [f.label, f.act, f.round, f.why]; };
  for (const [name, o, want] of [
    ['stranded: start a session and send it', { stranded: 2 }, ['Start a session and send round 2', 'start', 2, '']],
    ['queued, not stranded: off, it goes by itself', {}, ['Approve & open draft PRs…', 'dialog', 0, 'Round 2 has not reached the agent yet · it goes when the agent is idle']],
    ['stranded with drafts: the round goes, a session started for it', { stranded: 2, going: 3 }, ['Send round 3 · 3 comments…', 'dialog', 0, '']],
    ['stranded while a comment is written', { stranded: 2, writing: 1 }, ['Approve & open draft PRs…', 'dialog', 0, 'Save or cancel the comment being written first']],
  ]) assert.deepStrictEqual(foot(o), want, name);
  assert.match(r.reviewFoot({ ticket: true, status: 'implementing', rounds: [sent], stranded: 2 }).tip, /Settings' permission mode/);
});

test('a round queued with no session to go to offers to start one (r29)', () => {
  const o = r.submitOutcome({ round: 2, queued: true, conflict: { error: 'no-session', detail: 'no conversation of KEY-1 to resume' } }, 200, { key: 'KEY-1', verdict: 'changes' });
  assert.deepStrictEqual([o.ok, o.queued, o.sendNow, o.start, o.text], [true, true, true, true, 'Queued: KEY-1 has no Claude session to send it to, and no conversation to resume']);
  const busy = r.submitOutcome({ round: 2, queued: true, conflict: { error: 'busy' } }, 200, { key: 'KEY-1', verdict: 'changes' });
  assert.strictEqual(!!busy.start, false, 'a busy agent takes it once idle: Send Now');
});

test('helpers: the foot, the outcome and the helper button word what a held round waits for (bg-hold-approve)', () => {
  const team = [{ name: 'fable-handoff', kind: 'teammate', started: new Date(Date.now() - 12 * 60e3).toISOString() }, { name: 'fable-ops-skills', kind: 'teammate' }];
  assert.strictEqual(r.helpersLabel(team), '2 helpers still working');
  assert.strictEqual(r.helpersLabel(team.slice(1)), '1 helper still working');
  assert.strictEqual(r.heldText(2, 'approved', team), 'Approved · goes to the agent once its 2 helpers finish (fable-handoff, fable-ops-skills)');
  assert.strictEqual(r.heldText(3, 'changes', [{ kind: 'workflow' }]), 'Round 3 queued · goes to the agent once its helper finishes (a workflow)');
  assert.strictEqual(r.helpersWait([], '2 helpers still running: designer, reviewer'), 'its 2 helpers finish (designer, reviewer)');
  assert.deepStrictEqual(r.helperRows(team), [{ name: 'fable-handoff', kind: 'teammate', ran: '12 min', quiet: '' }, { name: 'fable-ops-skills', kind: 'teammate', ran: '', quiet: '' }]);
  assert.strictEqual(r.helperRan({ started: '2026-01-01T10:00:00Z' }, Date.parse('2026-01-01T11:05:30Z')), '1 h 5 min');
  const foot = over => r.reviewFoot({ ticket: true, status: 'awaiting-review', rounds: [{ n: 1, verdict: 'changes' }], ...over });
  const free = foot({ helpers: team });
  // nothing held yet: Approve is off while they work, not queued behind them (W115)
  assert.deepStrictEqual([free.label, free.why, free.helpers.length], ['Approve & open draft PRs…', 'Its 2 helpers are still working (fable-handoff, fable-ops-skills) · you can approve once they finish', 2]);
  const held = foot({ rounds: [{ n: 1, verdict: 'changes' }, { n: 2, verdict: 'approved' }], queued: [2], helpers: team });
  assert.strictEqual(held.why, 'Approved · goes to the agent once its 2 helpers finish (fable-handoff, fable-ops-skills)');
  // the held round can go now from the foot (Send now); nothing held, or held for a busy agent, offers none here
  assert.strictEqual(held.sendNowTip, 'Sends round 2 to the agent now, without waiting for its helpers');
  assert.deepStrictEqual([held.sendNow, free.sendNow, foot({ queued: [2] }).sendNow, foot({ queued: [2], helpers: team, writing: 1 }).sendNow], [2, 0, 0, 0]);
  assert.deepStrictEqual(foot({}).helpers, []);
  const out = r.submitOutcome({ queued: true, round: 2, conflict: { error: 'helpers', detail: '2 helpers still running: designer, reviewer', name: 'PROJ-1' } }, 200, { key: 'PROJ-1', verdict: 'approve' });
  assert.deepStrictEqual([out.ok, out.queued, out.sendNow, out.text], [true, true, true, 'Approved · goes to the agent once its 2 helpers finish (designer, reviewer)']);
});

test('Approve anyway: a helper that hangs cannot lock Approve, a quiet one shows, and a round approved anyway waits only for a turn (bghold-escape)', () => {
  const now = Date.parse('2026-12-22T12:00:00Z'), ago = min => new Date(now - min * 60e3).toISOString();
  const team = [{ name: 'fable-handoff', kind: 'teammate', started: ago(40), wrote: ago(25) }, { name: 'fable-ops-skills', kind: 'teammate', started: ago(30), wrote: ago(2) }];
  // a helper quiet 10 min or more says so; one writing, or with no write known, says nothing
  assert.deepStrictEqual(r.helperRows(team, now).map(h => [h.name, h.ran, h.quiet]), [['fable-handoff', '40 min', 'quiet 25 min'], ['fable-ops-skills', '30 min', '']]);
  assert.deepStrictEqual([r.helperQuiet({ wrote: ago(10) }, now), r.helperQuiet({ wrote: ago(9) }, now), r.helperQuiet({}, now), r.helperQuiet({ wrote: ago(65) }, now)], ['quiet 10 min', '', '', 'quiet 1 h 5 min']);
  // the dialog's line on top names who still works
  assert.strictEqual(r.anywayLine(team), '2 helpers still working (fable-handoff, fable-ops-skills): they may still change files after this');
  assert.strictEqual(r.anywayLine([{ name: 'Agent (this session)', kind: 'session' }, team[0]]), '1 helper still working (fable-handoff): it may still change files after this');
  const foot = over => r.reviewFoot({ ticket: true, status: 'awaiting-review', rounds: [{ n: 1, verdict: 'changes' }], ...over });
  // offered while helpers hold Approve; Submit anyway… on a ticket with PRs
  assert.deepStrictEqual([foot({ helpers: team }).anyway, foot({ helpers: team, prs: 2 }).anyway], ['Approve anyway…', 'Submit anyway…']);
  // not for the agent's own turn alone, nor while Approve is off for another reason
  const self = { name: 'Agent (this session)', kind: 'session' };
  assert.deepStrictEqual([foot({ helpers: [self] }).anyway, foot({ helpers: team, writing: 1 }).anyway, foot({ helpers: team, status: 'implementing', rounds: [] }).anyway, foot({}).anyway], ['', '', '', '']);
  assert.strictEqual(foot({ helpers: [self, ...team] }).anyway, 'Approve anyway…');
  // approved anyway and held for a turn at work: it says it waits for the turn alone, and can go now
  const held = foot({ rounds: [{ n: 1, verdict: 'changes' }, { n: 2, verdict: 'approved', pastHelpers: true }], queued: [2], helpers: [self, ...team] });
  assert.deepStrictEqual([held.why, held.sendNow, held.sendNowTip], ['Approved · goes to the agent once its turn ends, without waiting for its helpers', 2, 'Sends round 2 to the agent now: it takes it once its turn ends']);
  const heldNoHelpers = foot({ rounds: [{ n: 1, verdict: 'changes' }, { n: 2, verdict: 'approved', pastHelpers: true }], queued: [2], helpers: [self] });
  assert.deepStrictEqual([heldNoHelpers.why, heldNoHelpers.sendNow], ['Approved · goes to the agent once its turn ends, without waiting for its helpers', 2]);
  // the request says so only when anyway
  assert.strictEqual(r.submitBody({ verdict: 'approve', pastHelpers: true }).pastHelpers, true);
  assert.strictEqual('pastHelpers' in r.submitBody({ verdict: 'approve' }), false);
});

test('Send now while the agent is still starting: off with its reason, and the refusal names no session (Z7-09)', () => {
  const held = { n: 3, queuedAt: 'x', lastError: 'busy: claude in PROJ-12-2 has not registered yet' };
  assert.strictEqual(r.sendNowWhy(held), 'The agent is still starting: Send now works once it is up, and the round goes by itself then');
  assert.strictEqual(r.sendNowWhy({ n: 3, queuedAt: 'x', lastError: '' }), '');
  const o = r.sendNowOutcome({ round: 3, conflict: { error: 'busy', name: 'PROJ-12-2', detail: 'claude in PROJ-12-2 has not registered yet' } }, 200, { key: 'PROJ-12' });
  assert.deepStrictEqual([o.ok, o.queued, o.text, /PROJ-12-2/.test(o.text)], [false, true, 'Round 3 stays queued: the agent is still starting, and it goes by itself once the agent is up', false]);
  // the send that queues behind it says so, and why Send now waits, before the state lists the round
  const q = r.submitOutcome({ round: 3, queued: true, conflict: { error: 'busy', name: 'PROJ-12-2', detail: 'claude in PROJ-12-2 has not registered yet' } }, 200, { key: 'PROJ-12', verdict: 'changes' });
  assert.deepStrictEqual([q.ok, q.queued, q.sendNow, q.why, q.text, /PROJ-12-2/.test(q.text)],
    [true, true, true, r.sendNowWhy(held), 'Queued: the agent is still starting, and the round goes by itself once it is up', false]);
  assert.strictEqual(r.submitOutcome({ round: 3, queued: true, conflict: { error: 'busy', name: 'PROJ-12-2', detail: 'it works' } }, 200, { key: 'PROJ-12', verdict: 'changes' }).why, '');
});

test('a draft left out goes with no round: Send round counts the rest and says how many are left out (A2-17)', () => {
  const line = (id, more) => ({ id, file: 'a.go', side: 'new', start: 1, end: 1, body: id, status: 'draft', round: 0, ...more });
  const st = { round: 3, rounds: [{ n: 1, verdict: 'changes', delivered: 'typed' }, { n: 2, verdict: 'changes', delivered: 'typed' }],
    comments: [line('d1'), line('d2', { out: true }), ...Array.from({ length: 12 }, (_, i) => line('s' + i, { status: 'submitted', round: 2 }))] };
  const p = r.submitPlan(st);
  assert.deepStrictEqual([p.open, p.drafts, p.left], [13, 1, 1]);
  assert.strictEqual(r.goesText(p.open, p.drafts, p.left), '13 comments go with it: your 1 draft and 12 sent before that are still open · 1 left out:');
  // folded, Details says it by its parts, never cut inside one: "left out" kept, no count cut from its noun
  assert.strictEqual(r.foldedLine(r.goesText(p.open, p.drafts, p.left)), '13 comments go with it · 1 left out');
  assert.strictEqual(r.foldedLine(r.goesText(2, 1, 1)), '2 comments go with it · 1 left out');
  assert.strictEqual(r.foldedLine(r.goesText(12, 7)), '12 comments go with it: your 7 drafts and 5 sent before that are still open', 'what fits stays whole');
  assert.strictEqual(r.foldedLine('No comments are open in what this round covers, and outdated ones ask for nothing alone: the summary goes alone.'),
    'No comments are open in what this round covers, and outdated ones ask for…');
  assert.strictEqual(r.foldedLine('Round 3 is held until 12 of the 14 comments of the 2 repos it covers have reached the agent'), 'Round 3 is held until 12 of the 14 comments of the 2 repos it covers have…');
  assert.strictEqual(r.foldedLine(`${'word '.repeat(14)}12 comments`), `${'word '.repeat(14).trim()}…`, 'a count is never the last word left before its noun');
  assert.strictEqual(r.submitPlan(st, { approve: true }).left, 0, 'an approval resolves them all');
});
