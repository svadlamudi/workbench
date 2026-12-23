// Tests for web/reviewutil.js's review comment helpers: lines on the diff's sides, the change's
// unified diff, threads, counts, markers and the Submit Review… dialog. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { reviewutil: r } = require('../web/reviewutil.js');
const { diffLines } = require('../web/editorutil.js');
const actionutil = require('../web/editoractions.js');

const lc = (os, oe, ms, me) => ({ originalStartLineNumber: os, originalEndLineNumber: oe, modifiedStartLineNumber: ms, modifiedEndLineNumber: me });
const monacoChanges = (a, b) => diffLines(a, b).map(h => lc(h.a0 === h.a1 ? h.a0 : h.a0 + 1, h.a0 === h.a1 ? 0 : h.a1, h.b0 === h.b1 ? h.b0 : h.b0 + 1, h.b0 === h.b1 ? 0 : h.b1));
const gitRuns = (a, b) => diffLines(a, b).map((h, i) => {
  const id = 'h' + i, old = a.slice(h.a0, h.a1);
  if (h.b0 === h.b1) return { kind: 'del', start: h.b0 - 1, end: h.b0 - 1, id, old, ...(h.a0 ? { oldStart: h.a0 } : {}) };
  if (h.a0 === h.a1) return { kind: 'add', start: h.b0, end: h.b1 - 1, id };
  return { kind: 'mod', start: h.b0, end: h.b1 - 1, id, old, ...(h.a0 ? { oldStart: h.a0 } : {}) };
});

// A line added at the top, one inside func A, func B deleted and func C changed.
const BASE = ['package a', '', 'func A() {', '\treturn', '}', '', 'func B() {}', '// B', '', 'func C() {}', 'tail'];
const CUR = ['// doc', 'package a', '', 'func A() {', '\tx := 1', '\treturn', '}', '', '', 'func C() { // changed }', 'tail'];
const SPANS = monacoChanges(BASE, CUR).map(r.spanOf);
const RUNS = gitRuns(BASE, CUR);

test('names the sides of comments and of the diff', () => {
  assert.deepStrictEqual(['old', 'original', 'new', 'modified', undefined].map(r.commentSide), ['old', 'old', 'new', 'new', 'new']);
  assert.deepStrictEqual(['old', 'new', 'original'].map(r.diffSide), ['original', 'modified', 'original']);
});

test('takes a change on a side, or on the other where that side is a gap', () => {
  assert.deepStrictEqual(SPANS, [{ o0: 0, o1: 0, m0: 0, m1: 1 }, { o0: 3, o1: 3, m0: 4, m1: 5 }, { o0: 6, o1: 8, m0: 8, m1: 8 }, { o0: 9, o1: 10, m0: 9, m1: 10 }]);
  assert.deepStrictEqual([r.spanLines(SPANS[2], 'old'), r.spanLines(SPANS[2], 'new'), r.spanLines(SPANS[3], 'modified')], [[7, 8], null, [10, 10]]);
  assert.deepStrictEqual(r.changeTarget(SPANS[2], 'new'), { side: 'old', start: 7, end: 8 }); // a deletion, seen from the current version
  assert.deepStrictEqual(r.changeTarget(SPANS[0], 'original'), { side: 'new', start: 1, end: 1 });
  assert.deepStrictEqual(r.changeTarget(SPANS[3], 'original'), { side: 'old', start: 10, end: 10 });
  assert.deepStrictEqual([r.changeRef(SPANS[3]), r.changeRef(SPANS[2]), r.changeRef({ o0: 0, o1: 2, m0: 0, m1: 0 })], [{ from: 10, to: 10 }, { from: 8, to: 8 }, { from: 1, to: 1 }]);
});

test('reads the lines a selection covers and names lines', () => {
  const sel = (sl, sc, el, ec) => ({ startLineNumber: sl, startColumn: sc, endLineNumber: el, endColumn: ec });
  assert.deepStrictEqual([r.selectionLines(sel(3, 1, 5, 1)), r.selectionLines(sel(3, 2, 5, 4)), r.selectionLines(sel(7, 4, 7, 4))], [[3, 4], [3, 5], [7, 7]]);
  assert.deepStrictEqual([r.lineLabel(12, 12), r.lineLabel(12, 14)], ['L12', 'L12–14']);
  assert.deepStrictEqual(SPANS.map(r.spanHeader), ['@@ -0,0 +1,1 @@', '@@ -3,0 +5,1 @@', '@@ -7,2 +8,0 @@', '@@ -10,1 +10,1 @@']);
});

test('writes a change as a unified diff hunk with the context no other change takes', () => {
  assert.strictEqual(r.unifiedDiff(BASE, CUR, SPANS, 2), '@@ -4,6 +6,4 @@\n \treturn\n }\n \n-func B() {}\n-// B\n \n');
  assert.strictEqual(r.unifiedDiff(BASE, CUR, SPANS, 0), '@@ -1,3 +1,4 @@\n+// doc\n package a\n \n func A() {\n');
  assert.strictEqual(r.unifiedDiff(BASE, CUR, SPANS, 3), '@@ -9,3 +9,3 @@\n \n-func C() {}\n+func C() { // changed }\n tail\n');
  assert.strictEqual(r.unifiedDiff(BASE, CUR, SPANS, 3, 0), '@@ -10,1 +10,1 @@\n-func C() {}\n+func C() { // changed }\n');
  assert.strictEqual(r.unifiedDiff(BASE, CUR, SPANS, 9), '');
  // a new file: no base lines at all
  assert.strictEqual(r.unifiedDiff([], ['a', 'b'], [{ o0: 0, o1: 0, m0: 0, m1: 2 }], 0), '@@ -0,0 +1,2 @@\n+a\n+b\n');
});

test('says what a hunk leaves out', () => {
  assert.strictEqual(r.hunkText({ o0: 4, m0: 3, removed: ['x', 'y'], more: 3 }), '@@ -5,5 +3,0 @@\n-x\n-y\n-… 3 more lines removed\n');
  assert.strictEqual(r.hunkText({ o0: 0, m0: 0, added: ['1', '2', '3', '4', '5'], max: 3 }), '@@ -0,0 +1,5 @@\n+1\n+2\n+3\n… 2 more lines\n');
});

test('writes a run of /api/changes as the same hunk, from the editor\'s lines', () => {
  assert.deepStrictEqual([0, 1, 2, 3].map(j => r.runSpan(RUNS, j)), SPANS);
  assert.strictEqual(r.runSpan(RUNS, 7), null);
  for (const j of [0, 1, 2, 3]) assert.strictEqual(r.runDiff(RUNS, j, CUR).text, r.unifiedDiff(BASE, CUR, SPANS, j), `run ${j}`);
  assert.deepStrictEqual(r.runDiff(RUNS, 2, CUR).span, { o0: 6, o1: 8, m0: 8, m1: 8 });
  assert.strictEqual(r.runDiff([{ kind: 'del', start: 3, end: 3, id: 'a', old: ['x', 'y'], oldStart: 4, oldMore: 3 }], 0, ['a', 'b', 'c', 'd'], 0).text, '@@ -5,5 +4,0 @@\n-x\n-y\n-… 3 more lines removed\n');
  assert.deepStrictEqual([r.runAt(RUNS, 9, 9), r.runAt(RUNS, 7, 7), r.runAt(RUNS, 1, 2), r.runAt(RUNS, 3, 9)], [3, 2, -1, 1]);
});

test('comments in an editor on the lines of a change, or on what a deletion removed', () => {
  assert.deepStrictEqual(r.editorTarget(RUNS, CUR, { a: 10, b: 10, empty: true }), { side: 'new', start: 10, end: 10, anchor: 'func C() { // changed }', hunk: '@@ -10,1 +10,1 @@', run: 3 });
  assert.deepStrictEqual(r.editorTarget(RUNS, CUR, { a: 4, b: 6, empty: false }), { side: 'new', start: 4, end: 6, anchor: 'func A() {\n\tx := 1\n\treturn', hunk: '@@ -3,0 +5,1 @@', run: 1 });
  assert.deepStrictEqual(r.editorTarget(RUNS, CUR, { a: 8, b: 8, empty: true }), { side: 'old', start: 7, end: 8, anchor: 'func B() {}\n// B', hunk: '@@ -7,2 +8,0 @@', run: 2 });
  assert.strictEqual(r.editorTarget(RUNS, CUR, { a: 2, b: 2, empty: true }), null);
  assert.strictEqual(r.editorTarget([], CUR, { a: 1, b: 1, empty: true }), null);
});

const at = s => `2026-10-16T10:00:0${s}Z`;
const COMMENTS = [
  { id: 'a', file: 'x.go', side: 'new', start: 3, end: 4, status: 'draft', round: 0, body: 'Why two lines?', created: at(2) },
  { id: 'b', file: 'x.go', side: 'new', start: 4, end: 4, status: 'submitted', round: 1, body: 'Rename this', created: at(1) },
  { id: 'c', file: 'x.go', side: 'old', start: 7, end: 8, status: 'draft', round: 0, body: 'Keep B', created: at(3) },
  { id: 'd', file: 'x.go', side: 'new', start: 9, end: 9, status: 'outdated', round: 1, body: 'Gone', created: at(4) },
  { id: 'e', file: 'y.go', side: 'new', start: 1, end: 1, status: 'draft', body: 'Hm', created: at(5) },
  { id: 'f', file: 'x.go', side: 'new', start: 1, end: 1, status: 'resolved', round: 1, body: 'Done', created: at(6) },
];

test('sorts a file\'s comments into threads under their last line, the outdated ones apart', () => {
  const fc = r.fileComments(COMMENTS, 'x.go');
  assert.deepStrictEqual(fc.threads.map(t => [t.key, t.comments.map(c => c.id)]), [['old:8', ['c']], ['new:1', ['f']], ['new:4', ['b', 'a']]]);
  assert.deepStrictEqual(fc.outdated.map(c => c.id), ['d']);
  assert.deepStrictEqual(r.fileComments(COMMENTS, 'none.go'), { threads: [], outdated: [] });
  assert.deepStrictEqual(r.fileComments(null, 'x.go'), { threads: [], outdated: [] });
});

test('places a thread under its line, a base one in the unified viewer below its change', () => {
  assert.deepStrictEqual(r.zoneAfter({ side: 'new', end: 5 }, SPANS, true), { editor: 'modified', after: 5 });
  assert.deepStrictEqual(r.zoneAfter({ side: 'old', end: 8 }, SPANS, false), { editor: 'original', after: 8 });
  assert.deepStrictEqual(r.zoneAfter({ side: 'old', end: 8 }, SPANS, true), { editor: 'modified', after: 8 }); // func B, where its deletion shows
  assert.deepStrictEqual(r.zoneAfter({ side: 'old', end: 10 }, SPANS, true), { editor: 'modified', after: 10 });
  assert.deepStrictEqual(r.zoneAfter({ side: 'old', end: 1 }, SPANS, true), { editor: 'modified', after: 2 }); // an unchanged line, mapped
});

test('counts the open comments and drafts, in all and by file, and words the review bar', () => {
  // as the server counts them (the board's chip, what a round sends): an outdated comment is apart
  const n = r.commentCounts(COMMENTS);
  assert.deepStrictEqual([n.open, n.drafts, n.outdated, [...n.byFile]], [4, 3, 1, [['x.go', { open: 3, drafts: 2 }], ['y.go', { open: 1, drafts: 1 }]]]);
  assert.deepStrictEqual([r.isOpen(COMMENTS[5]), r.isDraft(COMMENTS[0]), r.isDraft(COMMENTS[3]), r.isDraft(COMMENTS[4]), r.isOpen(null)], [false, true, false, true, false]);
  assert.strictEqual(r.barText(2, n), 'Round 2 · 4 comments (3 drafts, 1 outdated)');
  assert.strictEqual(r.barText(0, { open: 1, drafts: 0 }), 'Round 1 · 1 comment');
  assert.strictEqual(r.barText(1, r.commentCounts([])), 'Round 1 · No comments');
  assert.strictEqual(r.barText(3, r.commentCounts([COMMENTS[3]])), 'Round 3 · 1 outdated comment', 'the chip says Round 3: no open comment');
  assert.strictEqual(r.barText(8, r.commentCounts([COMMENTS[1]]), true), 'Round 8 · 1 comment · not sent yet');
  assert.deepStrictEqual(['draft', 'submitted', 'outdated', 'resolved', 'odd'].map(r.statusLabel), ['Draft', 'Submitted', 'Outdated', 'Resolved', 'odd']);
});

test('knows the round a submit sends: one no session took goes again while nothing came since', () => {
  const sent = { n: 7, verdict: 'changes', delivered: 'typed', summary: '' }, lost = { n: 8, verdict: 'changes', summary: 'Tighten it' };
  const st = { round: 9, comments: [COMMENTS[1]], rounds: [sent, lost], edited: [] };
  assert.strictEqual(r.pendingRound(st), lost);
  assert.deepStrictEqual(r.nextRound(st), { n: 8, again: true });
  assert.deepStrictEqual(r.nextRound(st, ' Tighten it '), { n: 8, again: true }, 'its own summary');
  assert.deepStrictEqual(r.nextRound(st, 'Something new'), { n: 9, again: false }, 'a new summary makes a new round');
  assert.deepStrictEqual(r.nextRound({ ...st, comments: [COMMENTS[1], COMMENTS[0]] }), { n: 9, again: false }, 'a new draft');
  assert.deepStrictEqual(r.nextRound({ ...st, edited: ['x.go'] }), { n: 9, again: false }, 'an edit');
  assert.strictEqual(r.pendingRound({ ...st, rounds: [sent] }), null, 'the last one went out');
  assert.strictEqual(r.pendingRound({ ...st, rounds: [{ n: 8, verdict: 'approved' }] }), null);
  assert.deepStrictEqual(r.nextRound({ round: 0 }), { n: 1, again: false });
  assert.deepStrictEqual(r.nextRound(null), { n: 1, again: false });
});

test('marks a file\'s open comments in an editor, a base one on the run that removed its lines', () => {
  const marks = r.commentMarks(COMMENTS, 'x.go', RUNS);
  assert.deepStrictEqual(marks.map(m => [m.line, m.kind, m.comments.map(c => c.id)]), [[2, 'draft', ['a']], [3, 'open', ['b']], [7, 'draft', ['c']]]);
  assert.deepStrictEqual(r.commentMarks([{ ...COMMENTS[2], start: 2, end: 2 }], 'x.go', RUNS), []); // no run removed that line
  assert.strictEqual(r.markerHover([COMMENTS[0], COMMENTS[2]]), '**Draft** · L3–4\n\nWhy two lines?\n\n---\n\n**Draft** · L7–8 (base)\n\nKeep B');
});

const CHANGES = {
  base: 'origin/main',
  repos: [{ path: '' }, { path: 'svc' }],
  files: [
    { path: '/p/svc/z.go', rel: 'svc/z.go', repo: 'svc', status: 'M', changes: [] },
    { path: '/p/b.go', rel: 'b.go', repo: '', status: 'A', untracked: true, changes: [] },
    { path: '/p/a.go', rel: 'a.go', repo: '', status: 'M', changes: [] },
  ],
  deleted: [{ repo: '', rel: 'old.go', path: '/p/old.go' }],
};

test('starts a review at the first file with comments, at its first one, else at the first file', () => {
  const cs = [
    { id: '1', file: 'b.go', side: 'new', start: 2, end: 2, status: 'outdated' },
    { id: '2', file: 'svc/z.go', side: 'old', start: 1, end: 1, status: 'draft' },
    { id: '3', file: 'svc/z.go', side: 'new', start: 9, end: 9, status: 'submitted' },
  ];
  assert.deepStrictEqual(r.reviewStart(CHANGES, cs), { path: '/p/svc/z.go', rel: 'svc/z.go', comment: cs[2] });
  assert.deepStrictEqual(r.reviewStart(CHANGES, []), { path: '/p/a.go', rel: 'a.go', comment: null });
  assert.strictEqual(r.reviewStart({ base: 'x', files: [] }, cs), null);
  assert.strictEqual(r.reviewStart(null, cs), null);
});

test('puts a comment the server answered into the state, and takes a deleted one out', () => {
  const st = { round: 2, comments: [{ id: 'a', body: 'x' }, { id: 'b', body: 'y' }] };
  assert.deepStrictEqual(r.mergeComment(st, { id: 'a', body: 'z' }).comments, [{ id: 'b', body: 'y' }, { id: 'a', body: 'z' }]);
  assert.deepStrictEqual(r.mergeComment(null, { id: 'n' }), { comments: [{ id: 'n' }] });
  assert.deepStrictEqual(r.dropComment(st, 'a'), { round: 2, comments: [{ id: 'b', body: 'y' }] });
  assert.strictEqual(st.comments.length, 2);
});

test('starts the Submit Review… dialog with changes requested while comments are open', () => {
  const { kinds, ...plan } = r.submitPlan({ key: 'PROJ-1003', round: 2, comments: COMMENTS, edited: ['x.go'] });
  assert.deepStrictEqual(plan, {
    verdict: 'changes', open: 4, drafts: 3, outdated: 1, left: 0, edited: ['x.go'], round: 2, pending: null, queued: [], key: 'PROJ-1003',
    files: [{ file: 'x.go', open: 3, drafts: 2 }, { file: 'y.go', open: 1, drafts: 1 }], media: [], docs: [],
  });
  assert.deepStrictEqual(kinds.code, { open: 4, drafts: 3, outdated: 1, fresh: 0 }, 'all of them on code');
  const { kinds: none, ...quiet } = r.submitPlan({ comments: [COMMENTS[5]] });
  assert.deepStrictEqual(quiet, { verdict: 'approve', open: 0, drafts: 0, outdated: 0, left: 0, files: [], media: [], docs: [], edited: [], round: 1, pending: null, queued: [], key: '' });
  assert.deepStrictEqual(none.plan, { open: 0, drafts: 0, outdated: 0, fresh: 0 });
  const outdatedOnly = r.submitPlan({ round: 3, comments: [COMMENTS[3], COMMENTS[5]] });
  assert.deepStrictEqual([outdatedOnly.verdict, outdatedOnly.open, outdatedOnly.outdated], ['approve', 0, 1], 'an outdated comment alone asks for nothing, as the server has it');
  const lost = { n: 2, verdict: 'changes' };
  assert.strictEqual(r.submitPlan({ round: 3, comments: [COMMENTS[1]], rounds: [lost] }).pending, lost);
  assert.strictEqual(r.submitPlan({ round: 3, comments: [COMMENTS[3]], rounds: [lost] }).verdict, 'changes', 'a round no session took goes again by default');
  assert.strictEqual(r.submitPlan({ round: 3, comments: [COMMENTS[3]], rounds: [{ ...lost, delivered: 'typed' }] }).verdict, 'approve');
  assert.strictEqual(r.submitPlan(null).verdict, 'approve');
  assert.deepStrictEqual([r.planText({ open: 4, drafts: 2 }), r.planText({ open: 1, drafts: 1 }), r.planText({ open: 3, drafts: 0 })], ['4 (2 new)', '1', '3']);
});

test('words how a submitted review went, and what the dialog offers then', () => {
  const pick = o => [o.ok, o.text, o.session, o.retry, o.copy];
  const key = { key: 'PROJ-1003' };
  assert.deepStrictEqual(pick(r.submitOutcome({ ok: true, round: 1, delivered: 'typed', session: 'PROJ-1003-3', prompt: 'P', status: '' }, 200, key)), [true, 'Sent to PROJ-1003-3', 'PROJ-1003-3', false, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ ok: true, delivered: 'resumed', session: 'S', status: 'implementing' }, 200, key)), [true, 'Resumed S with the review; PROJ-1003 is implementing', 'S', false, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ ok: true, delivered: 'started', session: 'S', status: 'pr-open' }, 200, key)), [true, 'Started S with the review; PROJ-1003 is PR open', 'S', false, false]);
  const busy = r.submitOutcome({ ok: true, round: 2, delivered: 'none', conflict: { error: 'busy', detail: 'claude is busy', name: 'PROJ-1003-3' }, prompt: 'P' }, 200, key);
  assert.deepStrictEqual([...pick(busy), busy.prompt], [false, 'PROJ-1003-3 is working (claude is busy): retry once its turn ends', 'PROJ-1003-3', true, true, 'P']);
  assert.deepStrictEqual(pick(r.submitOutcome({ error: 'waiting', detail: 'permission prompt', name: 'S' }, 409, key)), [false, 'S is waiting for you (permission prompt): answer it first, then retry', 'S', true, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ delivered: 'none', conflict: { error: 'external' }, prompt: 'P' }, 200, key)), [false, "PROJ-1003's Claude session runs outside Workbench: paste the prompt there yourself", '', false, true]);
  assert.deepStrictEqual(pick(r.submitOutcome({ delivered: 'none', conflict: { error: 'no-session' } }, 200, {})), [false, 'This workspace has no Claude session to send the review to', '', false, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ error: 'boom' }, 500, key)), [false, 'boom', '', true, false]);
  assert.deepStrictEqual(pick(r.submitOutcome(null, 0, { error: 'Failed to fetch' })), [false, 'Failed to fetch', '', true, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ round: 3, delivered: 'none', prompt: 'P' }, 200, key)), [false, 'Round 3 is recorded, but no Claude session took it', '', true, true]);
  // an approval outside a ticket is recorded and resolves the comments: it tells no session anything
  assert.deepStrictEqual(pick(r.submitOutcome({ ok: true, round: 2, delivered: 'none', prompt: '', status: '' }, 200, { verdict: 'approve' })),
    [true, 'Round 2 is approved and its comments resolved', '', false, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ ok: true, round: 2, delivered: 'none', prompt: 'P' }, 200, { ...key, verdict: 'changes' })),
    [false, 'Round 2 is recorded, but no Claude session took it', '', true, true]);
});

test('sends a change to Claude Code as its lines over its diff, fenced', () => {
  const diff = r.unifiedDiff(BASE, CUR, SPANS, 2), ref = r.changeRef(SPANS[2]);
  assert.strictEqual(actionutil.pasteText({ path: '/ws/K/svc/x.go', cwd: '/ws/K', a: ref.from, b: ref.to, code: diff.replace(/\n$/, ''), language: 'diff' }),
    'svc/x.go:8\n```diff\n@@ -4,6 +6,4 @@\n \treturn\n }\n \n-func B() {}\n-// B\n \n```\n');
  const mod = r.unifiedDiff(BASE, CUR, SPANS, 1), at1 = r.changeRef(SPANS[1]);
  assert.strictEqual(actionutil.pasteText({ path: '/elsewhere/a.go', cwd: '/ws/K', a: at1.from, b: at1.to, code: mod.replace(/\n$/, ''), language: 'diff' }).split('\n')[0], '/elsewhere/a.go:5');
});

test('names the agent that wrote a comment or a round, and none for the person using Workbench', () => {
  const agent = { ...COMMENTS[0], author: 'reviewer' };
  assert.deepStrictEqual([r.authorOf(agent), r.authorLabel(agent)], ['reviewer', 'reviewer · agent']);
  assert.deepStrictEqual([COMMENTS[0], { author: '' }, null, undefined].map(r.authorLabel), ['', '', '', ''], 'the user\'s own');
  assert.deepStrictEqual(['Reviewer', '1bot', 'a'.repeat(33), 'x<b>', 'code-review-2'].map(a => r.authorLabel({ author: a })),
    ['', '', '', '', 'code-review-2 · agent'], 'a name the server would refuse shows no chip');
  assert.strictEqual(r.markerHover([{ ...agent, start: 3, end: 4, body: 'Check it' }]), '**Draft** · L3–4 · reviewer · agent\n\nCheck it'.replace('L3–4', r.lineLabel(3, 4)));
  const n = r.commentCounts([...COMMENTS, agent, { ...COMMENTS[1], id: 'z', author: 'reviewer' }]);
  const mine = r.commentCounts(COMMENTS);
  assert.deepStrictEqual([n.drafts, n.open], [mine.drafts + 1, mine.open + 2], 'an agent\'s drafts count among those Submit Review sends');
  assert.strictEqual(r.submitButton({ round: 2, comments: [agent], rounds: [] }).badge, 1);
});

test('never takes an agent\'s round for the user\'s to send again', () => {
  const lost = { n: 8, verdict: 'changes', summary: '', author: 'reviewer', comments: ['a'] };
  const st = { round: 9, comments: [], rounds: [{ n: 7, verdict: 'changes', delivered: 'typed', summary: '' }, lost], edited: [] };
  assert.strictEqual(r.pendingRound(st), null);
  assert.deepStrictEqual(r.nextRound(st), { n: 9, again: false });
  const when = ms => '@' + new Date(ms).toISOString().slice(11, 19);
  assert.strictEqual(r.roundsTip({ ...st, rounds: [{ ...lost, submitted: '2026-10-18T10:00:01Z', delivered: 'typed' }] }, x => x, when),
    'Round 8, by reviewer · agent: changes requested, @10:00:01 · 1 comment');
  assert.strictEqual(r.roundsTip({ ...st, rounds: [{ ...lost, queuedAt: '2026-10-18T10:00:02Z' }] }), 'Round 8, by reviewer · agent: changes requested, queued · 1 comment');
  assert.strictEqual(r.roundsTip({ ...st, rounds: [lost] }), 'Round 8, by reviewer · agent: changes requested, not sent yet · 1 comment');
});
