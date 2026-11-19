// Tests for web/prsutil.js, the pure helpers of the PRs tool: which workspaces have it, a PR's
// details, the feedback list, its excerpts, places and chips, the markers in the editors and where
// they go, the walk through the unresolved comments, Send to agent, the PR announcement as the
// profile words it (test/fixtures/profile.json, and profile-off.json for the defaults), and Ready for
// review. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/prsutil.js');
const P = require('../web/profile.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));

test.afterEach(() => P.reset());

// The workspace and the feedback of its two PRs as GET /api/prs/feedback answers them (the shapes of
// testdata/prs's feedback fixtures, placed in WS by the server).
const WS = '/home/me/code/spaces/DEMO-7';
const WORKER = 'https://github.com/example/worker/pull/7', WEB = 'https://github.com/example/web/pull/12';
const thread = (id, f) => ({ id, kind: 'thread', url: `${f.pr}#discussion_${id}`, author: 'dave', at: '2026-10-18T08:00:00Z', body: 'Looks off.', resolved: false, outdated: false, side: 'new', ...f });
const worker = {
  url: WORKER, repo: 'example/worker', number: 7, title: 'DEMO-7: Serve the export', state: 'OPEN', draft: true, checkout: WS + '/worker', fetchedAt: '2026-10-20T15:00:00Z',
  items: [
    thread('PRRT_worker_1', { pr: WORKER, path: 'api.go', rel: 'worker/api.go', file: WS + '/worker/api.go', line: 3, startLine: 2, body: 'Return the error here:\n\n```suggestion\nfunc API() error { return serve() }\n```',
      hunk: '@@ -1,3 +1,3 @@\n package worker\n \n-func API() {}\n+func API() { serve() }' }),
    thread('PRRT_worker_2', { pr: WORKER, path: 'api.go', rel: 'worker/api.go', file: WS + '/worker/api.go', line: 3, side: 'old', at: '2026-10-18T08:10:00Z', body: 'Why was the empty API kept until now?',
      hunk: '@@ -1,3 +1,3 @@\n package worker\n \n-func API() {}' }),
    { id: 'PRR_worker_1', kind: 'review', url: WORKER + '#pullrequestreview-401', author: 'dave', at: '2026-10-18T08:15:00Z', body: 'Two small things.', state: 'COMMENTED', resolved: false, outdated: false },
  ],
};
const webPR = {
  url: WEB, repo: 'example/web', number: 12, title: 'DEMO-7: Fix the export button', state: 'OPEN', draft: false, checkout: WS + '/web', fetchedAt: '2026-10-20T15:01:00Z',
  items: [
    thread('PRRT_web_3', { pr: WEB, author: 'carol', path: 'main.go', rel: 'web/main.go', line: 5, resolved: true, body: 'Nit: name it run.', hunk: '@@ -3,3 +3,3 @@\n-func main() {\n+func start() {' }),
    thread('PRRT_web_1', { pr: WEB, author: 'bob', path: 'web/app.js', rel: 'web/web/app.js', line: 3, body: 'Use a constant for the page size.',
      hunk: '@@ -1,2 +1,3 @@\n const x = 1;\n+const pageSize = 50;\n+export const rows = load(pageSize);',
      replies: [{ author: 'me', mine: true, at: '2026-10-18T10:00:00Z', body: 'Which constant?', url: WEB + '#discussion_r102' }] }),
    thread('PRRT_web_2', { pr: WEB, author: 'alice', path: 'web/app.js', rel: 'web/web/app.js', line: 10, startLine: 8, outdated: true, body: 'This loop runs twice.',
      hunk: '@@ -5,4 +5,6 @@ export function exportAll() {\n   for (const r of rows) {\n+    send(r);\n+    send(r);\n   }' }),
    thread('PRRT_web_4', { pr: WEB, author: 'copilot-pull-request-reviewer', bot: true, path: 'web/gone.js', rel: 'web/web/gone.js', line: 7, missing: true, body: 'Possible null dereference.' }),
    { id: 'PRR_web_2', kind: 'review', url: WEB + '#pullrequestreview-201', author: 'bob', at: '2026-10-18T09:05:00Z', body: 'The error paths need work.', state: 'CHANGES_REQUESTED', resolved: false, outdated: false },
    { id: 'PRR_web_3', kind: 'review', url: WEB + '#pullrequestreview-202', author: 'alice', at: '2026-10-18T09:30:00Z', body: 'Looks reasonable so far.', state: 'COMMENTED', resolved: true, outdated: false },
    { id: 'IC_web_1', kind: 'comment', url: WEB + '#issuecomment-301', author: 'carol', at: '2026-10-18T14:00:00Z', body: 'Could this ship behind a flag?', resolved: false, outdated: false },
    { id: 'IC_web_2', kind: 'comment', url: WEB + '#issuecomment-302', author: 'github-actions', bot: true, at: '2026-10-18T14:05:00Z', body: 'Deploy preview ready.', resolved: true, outdated: false },
    { id: 'IC_web_3', kind: 'comment', url: WEB + '#issuecomment-303', author: 'me', mine: true, at: '2026-10-18T15:00:00Z', body: 'PTAL', resolved: false, outdated: false },
  ],
};
const PRS = [worker, webPR];
const ids = xs => xs.map(x => x.id);

test('the tool shows for a workspace with pull requests, titled with how many, Send to agent in a ticket\'s space only', () => {
  const ticket = u.toolOf({ workspace: WS, kind: 'ticket', key: 'DEMO-7', session: 'DEMO-7-1', prs: [WORKER, WEB, 'https://github.com/example/worker'] });
  assert.deepStrictEqual(ticket, { on: true, n: 2, title: 'PRs: 2', prs: [WORKER, WEB], ticket: true, key: 'DEMO-7', session: 'DEMO-7-1' }, 'a link that names no PR is none');
  const pr = u.toolOf({ workspace: '/home/me/code/spaces/pr-worker-7', kind: 'pr', key: '', session: '', prs: [WORKER] });
  assert.deepStrictEqual([pr.on, pr.title, pr.ticket], [true, 'PRs: 1', false], 'a PR space has its PR, and no ticket session');
  assert.strictEqual(u.toolOf({ workspace: '/home/me/src/project', kind: '', prs: [] }).on, false, 'another workspace: no button');
  assert.strictEqual(u.toolOf(null).on, false, 'before the server answered');
  assert.strictEqual(u.toolOf({ kind: 'ticket', key: 'nt-fix', prs: [] }).on, false, 'a no-ticket item before its PRs');
});

test('a PR\'s details: its state, CI and the checks failing with their runs, its review and each reviewer\'s latest, conflicts, threads', () => {
  const row = {
    url: WEB, repo: 'example/web', number: 12, title: 'DEMO-7: Fix the export button', state: 'OPEN', draft: false, reviewDecision: 'CHANGES_REQUESTED',
    approvedBy: ['alice'], changesRequestedBy: ['bob'], reviewRequested: ['carol', 'alice'], updatedAt: '2026-10-20T14:00:00Z',
    reviewers: [{ login: 'bob', state: 'CHANGES_REQUESTED', at: '2026-10-18T09:05:00Z' }, { login: 'alice', state: 'APPROVED', at: '2026-10-18T16:00:00Z' }, { login: 'copilot', bot: true, state: 'COMMENTED' }],
    threads: { unresolved: 2, total: 5, authors: [] }, checks: 'red', mergeable: 'CONFLICTING', mergeState: 'DIRTY',
    failing: [{ name: 'lint', url: 'https://github.com/example/web/actions/runs/1' }, { name: 'ci/legacy', url: '' }, { name: 'evil', url: 'javascript:alert(1)' }],
  };
  const f = u.prFacts(row);
  assert.deepStrictEqual(f.state, { key: 'open', label: 'Open' });
  assert.deepStrictEqual(f.ci, { key: 'red', text: '3 checks failing', failing: [{ name: 'lint', url: 'https://github.com/example/web/actions/runs/1' }, { name: 'ci/legacy', url: '' }, { name: 'evil', url: '' }] },
    'a check without a web page of its run is its name alone');
  assert.deepStrictEqual([f.review.text, f.review.tone], ['Changes requested', 'bad']);
  assert.deepStrictEqual(f.review.people.map(p => [p.login, p.text, p.tone]), [
    ['bob', 'changes requested', 'bad'], ['alice', 'approved, asked again', 'warn'], ['copilot (bot)', 'commented', ''], ['carol', 'requested', 'warn'],
  ], 'each reviewer\'s latest review, then those asked who have not reviewed');
  assert.deepStrictEqual(f.merge, { text: 'Conflicts with its base', tone: 'bad' });
  assert.deepStrictEqual(f.threads, { text: '2 unresolved of 5 threads', tone: 'warn' });
  assert.strictEqual(f.updatedAt, '2026-10-20T14:00:00Z');

  const green = u.prFacts({ ...row, state: 'OPEN', draft: true, checks: 'green', failing: [], mergeable: 'MERGEABLE', mergeState: 'BEHIND', reviewDecision: '', reviewers: [], reviewRequested: [], threads: { unresolved: 0, total: 3 } });
  assert.deepStrictEqual([green.state.key, green.ci.text, green.merge.text, green.review.text, green.review.people, green.threads.text],
    ['draft', 'CI passing', 'Behind its base', '', [], '3 threads, all resolved']);
  assert.strictEqual(u.prFacts({ ...row, state: 'MERGED' }).merge, null, 'a merged PR merges no more');
  assert.strictEqual(u.prFacts({ ...row, mergeable: 'MERGEABLE', mergeState: 'CLEAN' }).merge, null, 'nothing to say');
  assert.deepStrictEqual(u.prFacts({}).threads, { text: 'No review threads', tone: '' }, 'a row without details');
  assert.strictEqual(u.prFacts({ checks: 'running' }).ci.text, 'CI running');
});

test('the feedback is listed by file in the server\'s order, then its conversation; resolved items only with Show resolved', () => {
  const groups = g => g.map(x => [x.label, x.missing, ids(x.items)]);
  assert.deepStrictEqual(groups(u.feedbackGroups(webPR)), [
    ['web/web/app.js', false, ['PRRT_web_1', 'PRRT_web_2']],
    ['web/web/gone.js', true, ['PRRT_web_4']],
    ['Conversation', false, ['PRR_web_2', 'IC_web_1', 'IC_web_3']],
  ]);
  assert.deepStrictEqual(groups(u.feedbackGroups(webPR, { all: true })), [
    ['web/main.go', false, ['PRRT_web_3']],
    ['web/web/app.js', false, ['PRRT_web_1', 'PRRT_web_2']],
    ['web/web/gone.js', true, ['PRRT_web_4']],
    ['Conversation', false, ['PRR_web_2', 'PRR_web_3', 'IC_web_1', 'IC_web_2', 'IC_web_3']],
  ]);
  assert.deepStrictEqual(u.feedbackGroups({ items: [] }), []);
  const above = { ...worker, items: [thread('PRRT_x_new', { pr: WORKER, rel: 'worker/api.go', path: 'api.go', line: 10 }), thread('PRRT_x_old', { pr: WORKER, rel: 'worker/api.go', path: 'api.go', line: 5, side: 'old' })] };
  assert.deepStrictEqual(ids(u.feedbackGroups(above)[0].items), ['PRRT_x_old', 'PRRT_x_new'], 'a file\'s threads as their markers show, the base side among the others');
  assert.strictEqual(u.feedbackCount(webPR), '6 unresolved of 9');
  assert.strictEqual(u.feedbackCount({ items: [] }), '');
});

test('an item\'s row: an excerpt of its words in plain text, where it is, its chips', () => {
  assert.strictEqual(u.excerpt(worker.items[0].body), 'Return the error here: func API() error { return serve() }', 'a suggestion\'s code stays, its fence goes');
  assert.strictEqual(u.excerpt('<!-- bot: meta -->\n## Summary\n> **Bold** and _it_ with `code`, [a link](https://x.example) and ![img](https://y.example/z.png)\n- item one\n1. item two'),
    'Summary Bold and it with code, a link and img item one item two');
  assert.strictEqual(u.excerpt('keep snake_case_names and 2*3*4'), 'keep snake_case_names and 2*3*4');
  const html = u.excerpt('<img src=x onerror=alert(1)><script>alert(1)</script>hi <details><summary>More</summary>text</details>');
  assert.ok(!html.includes('<') && !html.includes('>'), html);
  assert.strictEqual(u.excerpt('x'.repeat(200)).length, 140, 'cut at 140 characters');
  assert.ok(u.excerpt('word '.repeat(60)).endsWith('…'));
  assert.strictEqual(u.excerpt(''), '');

  assert.strictEqual(u.placeOf(worker.items[0]), 'api.go:2–3', 'a thread\'s file and lines');
  assert.strictEqual(u.placeOf(webPR.items[1]), 'app.js:3');
  assert.strictEqual(u.placeOf({ ...webPR.items[1], line: 0, startLine: 0 }), 'app.js', 'a thread on a whole file');
  assert.strictEqual(u.placeOf(worker.items[2]), 'Review');
  assert.strictEqual(u.placeOf(webPR.items[6]), 'Comment');

  const chips = it => u.chipsOf(it).map(c => [c.text, c.tone]);
  assert.deepStrictEqual(chips(worker.items[0]), [['Unresolved', 'open']]);
  assert.deepStrictEqual(chips(worker.items[1]), [['Unresolved', 'open'], ['Base', 'dim']], 'on the lines before the change');
  assert.deepStrictEqual(chips(webPR.items[2]), [['Unresolved', 'open'], ['Outdated', 'outdated']]);
  assert.deepStrictEqual(chips(webPR.items[0]), [['Resolved', 'ok']]);
  assert.deepStrictEqual(chips(webPR.items[3]), [['Unresolved', 'open'], ['Not in this workspace', 'warn'], ['Bot', 'dim']]);
  assert.deepStrictEqual(chips(webPR.items[4]), [['Unresolved', 'open'], ['Changes requested', 'bad']]);
  assert.deepStrictEqual(chips(webPR.items[7]), [['Hidden', 'ok'], ['Bot', 'dim']], 'a comment GitHub hides');
  assert.deepStrictEqual(chips(webPR.items[8]), [['Unresolved', 'open'], ['Yours', 'dim']]);
  const sent = new Map([['PRRT_worker_1', { n: 2, queued: false }], ['PRR_worker_1', { n: 3, queued: true }]]);
  assert.deepStrictEqual(u.chipsOf(worker.items[0], sent).map(c => c.text), ['Unresolved', 'Sent in round 2']);
  assert.deepStrictEqual(u.chipsOf(worker.items[2], sent).map(c => c.text), ['Unresolved', 'Queued in round 3']);
});

test('the Changes view counts the walk\'s threads on the workspace\'s files, by path in the walk\'s order', () => {
  assert.deepStrictEqual([...u.fileThreads(u.walkList(PRS), WS)], [
    [WS + '/worker/api.go', ['PRRT_worker_1', 'PRRT_worker_2']],
    [WS + '/web/web/app.js', ['PRRT_web_1', 'PRRT_web_2']],
  ], 'reviews and comments, resolved threads, your own and those on a file the workspace lacks are left out');
  assert.deepStrictEqual([...u.fileThreads([], WS)], []);
  assert.deepStrictEqual([...u.fileThreads(null, WS)], []);
});

test('Next and Previous walk the unresolved comments of others: by PR, then file, then line, round from the last to the first', () => {
  const walk = u.walkList(PRS);
  assert.deepStrictEqual(walk.map(w => [w.pr, w.id]), [
    [0, 'PRRT_worker_1'], [0, 'PRRT_worker_2'], [0, 'PRR_worker_1'],
    [1, 'PRRT_web_1'], [1, 'PRRT_web_2'], [1, 'PRRT_web_4'], [1, 'PRR_web_2'], [1, 'IC_web_1'],
  ], 'resolved ones and your own are left out; on a line, the new side before the base side');
  const mixed = [{ ...worker, items: [thread('PRRT_n10', { pr: WORKER, rel: 'worker/api.go', path: 'api.go', line: 10 }), thread('PRRT_n50', { pr: WORKER, rel: 'worker/api.go', path: 'api.go', line: 50 }),
    thread('PRRT_o5', { pr: WORKER, rel: 'worker/api.go', path: 'api.go', line: 5, side: 'old' })] }];
  assert.deepStrictEqual(ids(u.walkList(mixed)), ['PRRT_o5', 'PRRT_n10', 'PRRT_n50'], 'by the line each marker shows on, a base side one among the others');
  const added = p => (p === WS + '/worker/api.go' ? [{ kind: 'add', start: 0, end: 9, id: 'a' }] : []);
  assert.deepStrictEqual(ids(u.walkList(mixed, { ws: WS, runsOf: added })), ['PRRT_n10', 'PRRT_o5', 'PRRT_n50'], 'ten lines added above the base side line move its marker below line 10');
  assert.deepStrictEqual(ids(u.walkList(mixed, { ws: WS, runsOf: added })), ids(u.feedbackGroups(mixed[0], { ws: WS, runsOf: added })[0].items), 'the list in the same order');
  const shuffled = u.walkList([{ ...webPR, items: [...webPR.items].reverse() }]);
  assert.deepStrictEqual(ids(shuffled).slice(0, 3), ['PRRT_web_1', 'PRRT_web_2', 'PRRT_web_4'], 'by file and line whatever the order they came in');
  assert.deepStrictEqual(u.walkStep(walk, '', 1), { id: 'PRRT_worker_1', at: 0, wrapped: false }, 'from none: the first');
  assert.deepStrictEqual(u.walkStep(walk, '', -1), { id: 'IC_web_1', at: 7, wrapped: false }, '… or the last');
  assert.deepStrictEqual(u.walkStep(walk, 'PRR_worker_1', 1), { id: 'PRRT_web_1', at: 3, wrapped: false }, 'on into the next PR');
  assert.deepStrictEqual(u.walkStep(walk, 'IC_web_1', 1), { id: 'PRRT_worker_1', at: 0, wrapped: true });
  assert.deepStrictEqual(u.walkStep(walk, 'PRRT_worker_1', -1), { id: 'IC_web_1', at: 7, wrapped: true });
  assert.deepStrictEqual(u.walkStep(walk, 'PRRT_web_3', 1), { id: 'PRRT_worker_1', at: 0, wrapped: false }, 'from a resolved one: the first');
  assert.deepStrictEqual(u.walkStep([walk[0]], 'PRRT_worker_1', 1), { id: 'PRRT_worker_1', at: 0, wrapped: false }, 'one alone');
  assert.strictEqual(u.walkStep([], '', 1), null);
  assert.strictEqual(u.walkText(walk, 'PRRT_web_1'), '4 of 8');
  assert.strictEqual(u.walkText(walk, ''), '– of 8');
  assert.strictEqual(u.walkText([], ''), '');
});

test('a thread\'s marker looks for the end of the diff it was left on; one on the base side goes where its line went past the changes', () => {
  assert.deepStrictEqual(u.anchorOf(worker.items[0]), ['package worker', '', 'func API() { serve() }'], 'the new side\'s lines, their marks off');
  assert.deepStrictEqual(u.anchorOf(webPR.items[1]), ['const x = 1;', 'const pageSize = 50;', 'export const rows = load(pageSize);']);
  assert.deepStrictEqual(u.anchorOf(worker.items[1]), [], 'the base side: the file has those lines no more');
  assert.deepStrictEqual(u.anchorOf(webPR.items[3]), [], 'no diff');
  assert.deepStrictEqual(u.anchorOf({ side: 'new', hunk: '@@ -1 +1,2 @@\n+\n+  ' }), [], 'blank lines find nothing');

  assert.strictEqual(u.lineOf(worker.items[0]), 2, 'GitHub\'s line, 0-based');
  assert.strictEqual(u.lineOf(webPR.items[2]), 9, 'an outdated one at its original line, as the server answers it');
  assert.strictEqual(u.lineOf({ ...worker.items[0], line: 0 }), 0, 'a thread on a whole file: its first line');
  const added = [{ kind: 'add', start: 0, end: 4, id: 'a' }];
  assert.strictEqual(u.lineOf(worker.items[1], added), 7, 'five lines added above it move a base line down five');
  const removed = [{ kind: 'del', start: 1, end: 1, oldStart: 2, old: ['func API() {}'], id: 'd' }];
  assert.strictEqual(u.lineOf(worker.items[1], removed), 1, 'a base line removed: the line the deletion shows on');
  assert.strictEqual(u.lineOf(worker.items[1], []), 2, 'no changes: the same line');
});

test('the markers of a workspace\'s threads, by file: unresolved ones, resolved ones with Show resolved, none for a file it lacks', () => {
  const runsOf = p => (p === WS + '/worker/api.go' ? [{ kind: 'add', start: 0, end: 4, id: 'a' }] : []);
  const marks = u.markersOf(PRS, WS, { runsOf });
  assert.deepStrictEqual([...marks.keys()], [WS + '/worker/api.go', WS + '/web/web/app.js']);
  assert.deepStrictEqual(marks.get(WS + '/worker/api.go').map(m => [m.id, m.line, m.kind, m.anchor.length, m.tint, m.reach]),
    [['PRRT_worker_1', 2, 'gh', 3, true, u.ANCHOR_REACH], ['PRRT_worker_2', 7, 'gh', 0, true, u.ANCHOR_REACH]], 'by line; the base side one past the added lines');
  assert.deepStrictEqual(marks.get(WS + '/web/web/app.js').map(m => [m.id, m.line, m.kind]), [['PRRT_web_1', 2, 'gh'], ['PRRT_web_2', 9, 'gh-od']]);
  const all = u.markersOf(PRS, WS, { all: true });
  assert.deepStrictEqual(all.get(WS + '/web/main.go').map(m => [m.id, m.kind]), [['PRRT_web_3', 'gh-done']]);
  assert.ok(![...all.keys()].some(p => p.endsWith('gone.js')), 'a file the workspace lacks has no marker');
  assert.strictEqual(u.markersOf([], WS).size, 0);
  assert.strictEqual(u.LAYER, 'gh');
});

test('Send to agent sends the ticked comments, else every unresolved one of others, and says how many and to which session', () => {
  const all = u.sendPlan(PRS);
  assert.deepStrictEqual(all, { ids: ['PRRT_worker_1', 'PRRT_worker_2', 'PRR_worker_1', 'PRRT_web_1', 'PRRT_web_2', 'PRRT_web_4', 'PRR_web_2', 'IC_web_1'],
    ticked: false, n: 8, prs: [{ url: WORKER, ref: 'worker#7', n: 3, more: false }, { url: WEB, ref: 'web#12', n: 5, more: false }], again: 0 },
  'the ids of those it counts go: what GitHub has since does not');
  const ticked = u.sendPlan(PRS, new Set(['PRRT_web_1', 'PRRT_web_3', 'IC_web_3']));
  assert.deepStrictEqual(ticked, { ids: ['PRRT_web_1', 'IC_web_3'], ticked: true, n: 2, prs: [{ url: WEB, ref: 'web#12', n: 2, more: false }], again: 0 }, 'your own when ticked; a resolved one never');
  assert.deepStrictEqual(u.sendPlan(PRS, new Set(['PRRT_web_3'])), all, 'only a resolved one ticked: as with none');
  const sent = u.sentRounds([{ n: 2, delivered: 'typed', prFeedback: ['PRRT_worker_1', 'PRR_worker_1'] }, { n: 3, queuedAt: '2026-10-20T15:00:00Z', prFeedback: ['PRR_worker_1'] }, { n: 4 }]);
  assert.deepStrictEqual([...sent], [['PRRT_worker_1', { n: 2, queued: false }], ['PRR_worker_1', { n: 3, queued: true }]], 'the round each went in last');
  assert.strictEqual(u.sendPlan(PRS, new Set(), sent).again, 2);
  assert.deepStrictEqual(u.sendPlan([{ ...worker, items: [] }]), { ids: [], ticked: false, n: 0, prs: [], again: 0 });

  assert.deepStrictEqual(u.sendText(all, { key: 'DEMO-7', session: 'DEMO-7-1' }), { what: '8 comments on worker#7 and web#12', to: "DEMO-7-1, DEMO-7's Claude session", note: '', again: '', more: '' });
  assert.deepStrictEqual(u.sendText(all, { key: 'DEMO-7' }), { what: '8 comments on worker#7 and web#12', to: "DEMO-7's Claude session",
    note: "No Claude session of DEMO-7 runs in Workbench's terminals: sending resumes its conversation, or starts one when it has none.", again: '', more: '' }, 'no session in the terminals');
  const more = u.sendPlan([{ ...worker, more: true }, webPR]);
  assert.deepStrictEqual(more.prs.map(p => p.more), [true, false]);
  assert.strictEqual(u.sendText(more, { key: 'DEMO-7' }).more, 'GitHub has more feedback on worker#7 than Workbench read: only the comments listed here go.');
  assert.strictEqual(u.sendText({ ...all, again: 2 }, { key: 'DEMO-7' }).again, '2 of them went to the agent in an earlier round already.');
  assert.strictEqual(u.sendText({ n: 1, prs: [{ ref: 'worker#7', n: 1 }], again: 1 }, {}).again, 'It went to the agent in an earlier round already.');
  assert.strictEqual(u.sendText({ n: 1, prs: [{ ref: 'worker#7', n: 1 }], again: 0 }, {}).what, '1 comment on worker#7');
});

test('how Send to agent went, as Submit Review… words a round: typed, queued, refused', () => {
  const typed = u.sendOutcome({ ok: true, round: 3, feedback: '/p/DEMO-7-feedback-3.md', delivered: 'typed', session: 'DEMO-7-1', status: 'implementing', prompt: 'DEMO-7 review feedback, round 3 …', items: 8, skipped: [] }, 200, { key: 'DEMO-7' });
  assert.deepStrictEqual([typed.ok, typed.text, typed.session], [true, 'Sent to DEMO-7-1; DEMO-7 is implementing (round 3, 8 comments from GitHub)', 'DEMO-7-1']);
  const queued = u.sendOutcome({ ok: false, queued: true, round: 3, delivered: 'none', session: 'DEMO-7-1', conflict: { error: 'busy', name: 'DEMO-7-1' }, prompt: 'p', items: 2, skipped: ['PRRT_gone'] }, 200, { key: 'DEMO-7' });
  assert.deepStrictEqual([queued.ok, queued.sendNow, queued.text], [true, true, 'Queued: sends when DEMO-7-1 is idle (round 3, 2 comments from GitHub); 1 comment was resolved or gone from GitHub since, and left out']);
  const waiting = u.sendOutcome({ ok: false, queued: true, round: 4, feedback: '/p/DEMO-7-feedback-4.md', delivered: 'none', conflict: { error: 'waiting', name: 'DEMO-7-claude', detail: 'it asks a question' },
    prompt: 'p', items: 2, skipped: [] }, 200, { key: 'DEMO-7' });
  assert.deepStrictEqual([waiting.sendNow, waiting.answer], [false, 'Read review round 4 first: /p/DEMO-7-feedback-4.md'],
    'a session waiting for an answer: the answer that hands it the round, which the tool offers as Copy Answer in place of Send Now');
  const refused = u.sendOutcome(null, 400, { key: 'DEMO-7', error: 'nothing to send: the pull requests have no unresolved comments of others' });
  assert.deepStrictEqual([refused.ok, refused.text], [false, 'nothing to send: the pull requests have no unresolved comments of others']);
  assert.strictEqual(u.sendOutcome(null, 502, { error: 'gh could not read the feedback of example/worker#7: gh is not logged in' }).text, 'gh could not read the feedback of example/worker#7: gh is not logged in');
});

test('times and GitHub\'s budget in words', () => {
  const now = Date.parse('2026-10-20T15:00:00Z');
  assert.strictEqual(u.ago('2026-10-20T14:59:30Z', now), 'just now');
  assert.strictEqual(u.ago('2026-10-20T14:55:00Z', now), '5 min ago');
  assert.strictEqual(u.ago('2026-10-20T12:00:00Z', now), '3 h ago');
  assert.strictEqual(u.ago('2026-10-18T15:00:00Z', now), '2 d ago');
  assert.strictEqual(u.ago('', now), '');
  assert.strictEqual(u.ago('2026-10-21T15:00:00Z', now), '', 'a time to come');
  assert.strictEqual(u.budgetText({ remaining: 420, resetAt: '2026-10-20T16:00:00Z', low: true }, () => '16:00'),
    "GitHub's budget for gh's account is nearly spent (420 points left): feedback is read again after 16:00");
  assert.strictEqual(u.budgetText({ remaining: 4800, resetAt: '2026-10-20T16:00:00Z', low: false }), '');
  assert.strictEqual(u.budgetText(null), '');
});

// The PRs a ticket's ledger records, as GET /api/prs/workspace answers them (recorded), on acme's
// GitHub.
const ghPR = (repo, n) => `https://github.com/acme/${repo}/pull/${n}`;
const rec = (...prs) => prs.map(([repo, n]) => ({ repo, url: ghPR(repo, n) }));
const ticketWS = recorded => ({ workspace: '/home/me/code/spaces/PROJ-1003', kind: 'ticket', key: 'PROJ-1003', title: 'Export invoices as CSV', session: '', prs: [ghPR('web', 253)], recorded });
const SHUFFLED = rec(['web', 252], ['api', 189], ['lib', 243], ['worker', 267], ['infra', 234]);

test('the PR announcement as configured: the ticket, then each PR its ledger records in its merge order, in its words', () => {
  P.set(ON);
  const example = [
    '[PROJ-1003]: Export invoices as CSV',
    '',
    'Lib: https://github.com/acme/lib/pull/243',
    'InfraOps: https://github.com/acme/infra/pull/234',
    'Api: https://github.com/acme/api/pull/189',
    'Worker: https://github.com/acme/worker/pull/267',
    'Web: https://github.com/acme/web/pull/252',
  ].join('\n');
  assert.strictEqual(u.announceText(ticketWS(SHUFFLED)), example, 'the PRs the ledger records, not the inbox\'s web#253 the tab lists too');
  assert.strictEqual(u.announceText(ticketWS([...SHUFFLED].reverse())), example, 'whatever order they come in');
  assert.deepStrictEqual(u.announcePRs(ticketWS(SHUFFLED)).map(r => r.repo), ['lib', 'infra', 'api', 'worker', 'web']);

  const every = rec(['web', 1], ['gateway', 2], ['search', 3], ['mobile', 4], ['worker', 5], ['jobs', 6], ['api', 7], ['infra', 8], ['lib', 9]);
  assert.deepStrictEqual(u.announceText(ticketWS(every)).split('\n').slice(2).map(l => l.slice(0, l.indexOf(':'))),
    ['Lib', 'InfraOps', 'Api', 'Gateway', 'Jobs', 'Mobile', 'Search', 'Worker', 'Web'], 'a repo of no place in the order goes before the last ones, by name');

  const mixed = [{ repo: 'Infra', url: ghPR('infra', 8) }, { repo: 'Web', url: ghPR('web', 9) }, { repo: 'lib', url: ghPR('lib', 7) }];
  assert.deepStrictEqual(u.announceText(ticketWS(mixed)).split('\n').slice(2), ['Lib: https://github.com/acme/lib/pull/7', 'InfraOps: https://github.com/acme/infra/pull/8',
    'Web: https://github.com/acme/web/pull/9'], 'a repo the ledger records in mixed case ranks and is named by its name in lower case');

  const nt = { workspace: '/home/me/code/spaces/nt-fix-export-copy', kind: 'ticket', key: 'nt-fix-export-copy', title: 'Fix the export copy', session: '', prs: [ghPR('web', 255)], recorded: rec(['web', 255]) };
  assert.strictEqual(u.announceText(nt), '[No ticket]: Fix the export copy\n\nWeb: https://github.com/acme/web/pull/255', 'a no-ticket item, and one PR');

  const head = (title, recorded = rec(['api', 189])) => u.announceText({ ...ticketWS(recorded), title }).split('\n')[0];
  assert.strictEqual(head('[CSV] Export the [beta] invoices'), '[PROJ-1003]: [CSV] Export the [beta] invoices', 'a title with brackets, as it is');
  assert.strictEqual(head('  Export invoices\nas CSV '), '[PROJ-1003]: Export invoices as CSV', 'the title on the first line, whatever its spaces');
  assert.strictEqual(head('Fill {key} in [[ {title} ]]'), '[PROJ-1003]: Fill {key} in [[ {title} ]]', 'a title is no template');
  assert.strictEqual(head(''), '[PROJ-1003]:', 'a ticket with no title');

  const odd = [{ repo: 'web', url: 'https://github.com/Acme/web/pull/7' }, { repo: 'api', url: 'https://GHE.example.com/Platform/Api/pull/0042' }];
  assert.strictEqual(u.announceText(ticketWS(odd)), '[PROJ-1003]: Export invoices as CSV\n\nApi: https://GHE.example.com/Platform/Api/pull/0042\nWeb: https://github.com/Acme/web/pull/7',
    'the URLs as recorded');

  assert.strictEqual(u.announceText(ticketWS([])), '', 'no PRs yet');
  assert.strictEqual(u.announceText(ticketWS([{ repo: 'api', url: '' }, { repo: 'worker' }, null])), '', 'a repo without a PR');
  assert.strictEqual(u.announceText({ workspace: '/home/me/code/spaces/pr-web-12', kind: 'pr', key: '', title: '', prs: [ghPR('web', 12)], recorded: [] }), '', 'a PR space records none');
  assert.strictEqual(u.announceText(null), '', 'before the server answered');
  assert.deepStrictEqual(u.announcePRs(null), []);
});

test('the PR announcement by default: every repo by name, as recorded, under the key and the title', () => {
  P.set(OFF);
  assert.strictEqual(u.announceText(ticketWS(SHUFFLED)), ['PROJ-1003: Export invoices as CSV', '', 'api: https://github.com/acme/api/pull/189',
    'infra: https://github.com/acme/infra/pull/234', 'lib: https://github.com/acme/lib/pull/243', 'web: https://github.com/acme/web/pull/252',
    'worker: https://github.com/acme/worker/pull/267'].join('\n'));
  assert.strictEqual(u.announceText({ ...ticketWS([{ repo: 'Infra', url: ghPR('infra', 8) }]), title: '' }), 'PROJ-1003:\n\nInfra: https://github.com/acme/infra/pull/8',
    'a repo as the ledger records it, and no title');
  const nt = { kind: 'ticket', key: 'nt-fix-export-copy', title: 'Fix the export copy', recorded: rec(['web', 255]) };
  assert.strictEqual(u.announceText(nt), 'No ticket: Fix the export copy\n\nweb: https://github.com/acme/web/pull/255');
});

test('the PR announcement\'s button and toast: its label, its tooltip the message after its tip, or why it is off', () => {
  const ticket = u.toolOf(ticketWS(SHUFFLED)), text = () => u.announceText(ticketWS(SHUFFLED));
  P.set(ON);
  assert.deepStrictEqual(u.announcementButton(ticket, text()), { label: 'Copy for chat', title: `Copy the PR links for chat, in merge order:\n\n${text()}`, disabled: false });
  assert.deepStrictEqual(u.announcementButton({ ...ticket, ticket: false }, ''), { label: 'Copy for chat', title: "Copy for chat lists a ticket's PRs: this workspace is no ticket's", disabled: true });
  assert.deepStrictEqual(u.announcementButton(ticket, ''), { label: 'Copy for chat', title: "No PRs yet: PROJ-1003's ledger entry records none", disabled: true });
  assert.deepStrictEqual([u.announcementToast(1, 'PROJ-1003'), u.announcementToast(5, 'PROJ-1003')], ['the PR link of PROJ-1003 for chat', '5 PR links of PROJ-1003 for chat']);
  P.set(OFF);
  assert.deepStrictEqual(u.announcementButton(ticket, text()), { label: 'Copy PR list', title: `Copy the PR links:\n\n${text()}`, disabled: false });
  assert.deepStrictEqual(u.announcementButton({ ...ticket, ticket: false }, ''), { label: 'Copy PR list', title: "Copy PR list lists a ticket's PRs: this workspace is no ticket's", disabled: true });
  assert.deepStrictEqual([u.announcementToast(1, 'nt-fix-export-copy'), u.announcementToast(2, 'PROJ-1003')], ['the PR link of nt-fix-export-copy', '2 PR links of PROJ-1003']);
});

test('Ready for review: on a draft\'s entry alone, of a PR on github.com; its confirm and how it went, in words, no answer told apart', () => {
  const API = 'https://github.com/acme/api/pull/189';
  const row = (state, draft) => ({ url: API, repo: 'acme/api', number: 189, state, draft });
  assert.strictEqual(u.readyOf(API, row('OPEN', true)), true, 'a draft');
  for (const [state, draft] of [['OPEN', false], ['MERGED', false], ['CLOSED', false], ['CLOSED', true]]) {
    assert.strictEqual(u.readyOf(API, row(state, draft)), false, `${state}${draft ? ', a draft once' : ''}`);
  }
  assert.strictEqual(u.readyOf(API, null), false, 'before its details were read');
  assert.strictEqual(u.readyOf(API, { url: API, error: 'gh is not logged in to github.com' }), false, 'details that could not be read');
  assert.strictEqual(u.readyOf('https://ghe.example.com/team/app/pull/3', { ...row('OPEN', true), url: 'https://ghe.example.com/team/app/pull/3' }), false,
    'a draft on GitHub Enterprise, which Workbench writes nothing to');

  assert.strictEqual(u.nameOf(API), 'acme/api#189', 'named as gh names it, its owner too');
  assert.deepStrictEqual(u.readyText(API), { question: 'Mark acme/api#189 ready for review?', note: 'Its reviewers will be notified.' });

  assert.deepStrictEqual(u.readyOutcome({ url: API, repo: 'acme/api', number: 189 }, 200, { url: API }), { ok: true, text: 'acme/api#189 is ready for review' });
  assert.deepStrictEqual(u.readyOutcome({ url: API, repo: 'acme/api', number: 189, already: true }, 200, { url: API }),
    { ok: true, text: 'acme/api#189 was ready for review already' }, 'gh found it ready already');
  const gh = 'GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)';
  assert.deepStrictEqual(u.readyOutcome({ error: gh }, 502, { url: API, error: gh }), { ok: false, text: gh }, 'gh failing, in its own words');
  const merged = 'acme/api#189 is merged: only an open draft can be marked ready for review';
  assert.deepStrictEqual(u.readyOutcome({ error: merged }, 400, { url: API }), { ok: false, text: merged });
  assert.deepStrictEqual(u.readyOutcome(null, 500, { url: API, error: 'Internal Server Error' }), { ok: false, text: 'Internal Server Error' }, 'a plain refusal');
  assert.deepStrictEqual(u.readyOutcome(null, 0, { url: API, error: 'Failed to fetch' }),
    { ok: false, unknown: true, text: 'Workbench did not answer (Failed to fetch): acme/api#189 may be ready for review all the same; refresh to see' },
    'no answer: it may have gone through, which is no failure to say as one');
});

test('index.html loads the PRs tool after the scripts it calls, its helpers first, and its stylesheet', () => {
  const html = read('web', 'index.html'), at = s => html.indexOf(s);
  for (const before of ['src="reviewutil.js"', 'src="dashutil.js"', 'src="app.js"', 'src="editor.js"', 'src="review.js"', 'src="groups.js"', 'src="workspaces.js"', 'src="askspace.js"']) {
    assert.ok(at('src="prsutil.js"') > at(before), before);
  }
  assert.ok(at('src="prs.js"') > at('src="prsutil.js"'));
  assert.ok(at('href="prs.css"') > 0);
  assert.ok(at('data-rtool="prs"') > 0 && at('id="rpPRs"') > 0 && at('data-rp-pane="prs"') > 0, 'its strip button and pane');
});

test('says what Ready for review did with the ticket in Jira', () => {
  const API = 'https://github.com/acme/api/pull/189';
  const answer = (ticket, already = false) => ({ url: API, repo: 'acme/api', number: 189, ...(already ? { already } : {}), ticket });
  assert.deepStrictEqual(u.readyOutcome(answer({ key: 'PROJ-1003', status: 'in-review', text: ' · Jira: In Progress → In Review' }), 200, { url: API }),
    { ok: true, text: 'acme/api#189 is ready for review · Jira: In Progress → In Review' });
  assert.strictEqual(u.readyOutcome(answer({ key: 'PROJ-1004', status: 'pr-open', drafts: ['acme/worker#7'],
    text: ' · PROJ-1004 waits for acme/worker#7, still a draft, before Jira moves' }), 200, { url: API }).text,
  'acme/api#189 is ready for review · PROJ-1004 waits for acme/worker#7, still a draft, before Jira moves', 'another PR still a draft');
  assert.deepStrictEqual(u.readyOutcome(answer({ key: 'PROJ-1034', status: 'in-review',
    text: ' · Jira could not move PROJ-1034 to In Review: PROJ-1034 is Blocked in Jira, not on the way to In Review' }), 200, { url: API }),
  { ok: true, text: 'acme/api#189 is ready for review · Jira could not move PROJ-1034 to In Review: PROJ-1034 is Blocked in Jira, not on the way to In Review' },
  'Jira refusing leaves GitHub as it is');
  assert.deepStrictEqual(u.readyOutcome(answer({ key: 'nt-fix-login', status: 'in-review' }, true), 200, { url: API }),
    { ok: true, text: 'acme/api#189 was ready for review already' }, 'a no-ticket item: nothing in Jira');
});

// A workspace's PRs group by head branch in the server's order, each group with the branches its PRs
// merge into; a PR of no known branch groups under ''. GET /api/prs takes them in chunks.
test('groupsOf groups PRs by head branch, chunks cuts a list', () => {
  const A = 'https://github.com/example/api/pull/40', G = 'https://github.com/example/web/pull/60', C = 'https://github.com/example/app/pull/61';
  const ws = { heads: { [A]: { branch: 'me/DEMO-7' }, [WEB]: { branch: 'me/DEMO-7', base: 'main' }, [G]: { branch: 'me/nt-guard', base: 'me/DEMO-7' }, [C]: { branch: 'me/nt-guard', base: 'main' } } };
  assert.deepStrictEqual(u.groupsOf(ws, [A, WEB, G, C, WORKER]), [
    { branch: 'me/DEMO-7', bases: ['main'], prs: [A, WEB] },
    { branch: 'me/nt-guard', bases: ['me/DEMO-7', 'main'], prs: [G, C] },
    { branch: '', bases: [], prs: [WORKER] },
  ]);
  assert.deepStrictEqual(u.groupsOf(null, [WEB, WORKER]), [{ branch: '', bases: [], prs: [WEB, WORKER] }], 'no heads: one group');
  assert.deepStrictEqual(u.groupsOf(ws, []), []);
  assert.deepStrictEqual(u.chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepStrictEqual(u.chunks([], 20), []);
});

// A PR's own Get feedback puts its answer beside the feedback read before: that PR's anew, the
// others' kept, in the workspace's order, one it no longer lists left out, fetchedAt the earliest.
test('mergeFeedback puts a PR\'s feedback beside the others\'', () => {
  const GONE = 'https://github.com/example/old/pull/1';
  const was = { workspace: WS, kind: 'ticket', key: 'DEMO-7', fetchedAt: '2026-10-20T14:00:00Z', rate: { remaining: 4000 },
    prs: [{ url: WEB, fetchedAt: '2026-10-20T14:00:00Z', items: [] }, { url: GONE, fetchedAt: '2026-10-20T13:00:00Z', items: [] }] };
  const answer = { workspace: WS, kind: 'ticket', key: 'DEMO-7', fetchedAt: '2026-10-20T15:00:00Z', rate: { remaining: 3990 }, prs: [{ url: WORKER, fetchedAt: '2026-10-20T15:00:00Z', items: [{ id: 'x' }] }] };
  const got = u.mergeFeedback(was, answer, [WORKER, WEB]);
  assert.deepStrictEqual(got.prs.map(p => p.url), [WORKER, WEB]);
  assert.deepStrictEqual([got.fetchedAt, got.rate.remaining, got.key], ['2026-10-20T14:00:00Z', 3990, 'DEMO-7']);
  const anew = u.mergeFeedback(got, { ...answer, prs: [{ url: WEB, fetchedAt: '2026-10-20T16:00:00Z', items: [{ id: 'y' }] }] }, [WORKER, WEB]);
  assert.deepStrictEqual(anew.prs.map(p => p.items[0].id), ['x', 'y'], 'read anew, the other kept');
  assert.strictEqual(anew.fetchedAt, '2026-10-20T15:00:00Z');
  const first = u.mergeFeedback(null, answer, [WEB, WORKER]);
  assert.deepStrictEqual([first.prs.length, first.fetchedAt, first.workspace], [1, '2026-10-20T15:00:00Z', WS], 'nothing read before');
});

// Select all ticks the unresolved comments of others of the PRs it is over; once every one is ticked
// it is Deselect all, which unticks every unresolved one there, yours too, leaving other PRs' ticks.
test('pickAll and togglePicks select and deselect a PR\'s comments, or every PR\'s', () => {
  const a = { url: WEB, items: [{ id: 'a1' }, { id: 'a2', mine: true }, { id: 'a3', resolved: true }] }, b = { url: WORKER, items: [{ id: 'b1' }] };
  assert.deepStrictEqual(u.pickAll([a]), { ids: ['a1'], all: false, n: 1, clear: ['a1', 'a2'] });
  const one = u.togglePicks([a], new Set(['b1']));
  assert.deepStrictEqual([...one], ['b1', 'a1'], 'a PR\'s Select all keeps the other PR\'s ticks');
  assert.strictEqual(u.pickAll([a], one).all, true);
  assert.deepStrictEqual([...u.togglePicks([a], new Set([...one, 'a2']))], ['b1'], 'Deselect all unticks yours too, there alone');
  assert.deepStrictEqual([...u.togglePicks([a, b], new Set(['a1']))].sort(), ['a1', 'b1'], 'across PRs, Select all while some are ticked ticks the rest');
  assert.deepStrictEqual([...u.togglePicks([a, b], new Set(['a1', 'b1']))], [], 'and once all are, unticks them');
  assert.deepStrictEqual(u.pickAll([{ url: WEB, items: [{ id: 'x', mine: true }] }]), { ids: [], all: false, n: 0, clear: ['x'] }, 'nothing of others: nothing to tick');
  assert.strictEqual(u.pickAll(null).n, 0);
});
