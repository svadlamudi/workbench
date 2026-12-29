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

test('the tool is offered in every ticket\'s and no-ticket item\'s space and wherever there are PRs, titled with how many, Send to agent in a ticket\'s space only', () => {
  const ticket = u.toolOf({ workspace: WS, kind: 'ticket', key: 'DEMO-7', session: 'DEMO-7-1', prs: [WORKER, WEB, 'https://github.com/example/worker'] });
  assert.deepStrictEqual(ticket, { on: true, offered: true, n: 2, title: 'PRs: 2', prs: [WORKER, WEB], ticket: true, key: 'DEMO-7', session: 'DEMO-7-1' }, 'a link that names no PR is none');
  const pr = u.toolOf({ workspace: '/home/me/code/spaces/pr-worker-7', kind: 'pr', key: '', session: '', prs: [WORKER] });
  assert.deepStrictEqual([pr.on, pr.offered, pr.title, pr.ticket], [true, true, 'PRs: 1', false], 'a PR space has its PR, and no ticket session');
  const other = u.toolOf({ workspace: '/home/me/src/project', kind: '', prs: [] });
  assert.deepStrictEqual([other.on, other.offered], [false, false], 'another workspace with none: no button');
  assert.deepStrictEqual([u.toolOf(null).on, u.toolOf(null).offered], [false, false], 'before the server answered');
  const none = u.toolOf({ kind: 'ticket', key: 'nt-fix', prs: [] });
  assert.deepStrictEqual([none.on, none.offered, none.title], [false, true, 'PRs: none yet'], 'a no-ticket item before its PRs: the button is there, saying none yet');
  assert.deepStrictEqual([u.toolOf({ kind: 'ticket', key: 'DEMO-9', prs: [] }).offered], [true], 'a ticket\'s space before its PRs');
});

test('the PRs at a glance: failing red, changes requested or your turn orange, all approved and green green, else none', () => {
  const g = rows => u.glanceOf(rows);
  const open = (o = {}) => ({ row: { state: 'OPEN', checks: 'green', reviewDecision: 'REVIEW_REQUIRED', draft: false, ...o } });
  assert.deepStrictEqual(g([open({ checks: 'red' }), open({ reviewDecision: 'APPROVED' })]), { tone: 'fail', words: '1 failing' }, 'a check failing is the worst');
  assert.deepStrictEqual(g([open({ checks: 'red' }), open({ reviewDecision: 'CHANGES_REQUESTED' })]), { tone: 'fail', words: '1 failing · 1 needs you' }, 'both said, red wins');
  assert.deepStrictEqual(g([open({ reviewDecision: 'CHANGES_REQUESTED' }), open({ reviewDecision: 'CHANGES_REQUESTED' })]), { tone: 'you', words: '2 need you' });
  assert.deepStrictEqual(g([{ row: null, inbox: { state: 'OPEN', checks: 'green', reviewDecision: '', turn: 'you' } }]), { tone: 'you', words: '1 needs you' }, 'the inbox says whose turn it is, unread by the pane');
  assert.deepStrictEqual(g([open({ reviewDecision: 'APPROVED' }), { inbox: { state: 'OPEN', checks: '', approved: true } }]), { tone: 'done', words: 'all ready to merge' }, 'approved, green or no checks');
  assert.deepStrictEqual(g([open({ reviewDecision: 'APPROVED' })]), { tone: 'done', words: 'ready to merge' });
  assert.deepStrictEqual(g([open({ reviewDecision: 'APPROVED', draft: true })]).tone, '', 'a draft is not ready');
  assert.deepStrictEqual(g([open({ reviewDecision: 'APPROVED', checks: 'running' })]).tone, '', 'checks still running');
  assert.deepStrictEqual(g([open({ reviewDecision: 'APPROVED' }), {}]).tone, '', 'a PR nothing is known of yet keeps it neutral');
  assert.deepStrictEqual(g([open()]), { tone: '', words: '' }, 'waiting on a review: neutral');
  assert.deepStrictEqual(g([{ row: { state: 'MERGED', checks: 'red' } }, { row: { state: 'MERGED' } }]), { tone: '', words: 'all merged' }, 'merged PRs ask nothing');
  assert.deepStrictEqual(g([{ row: { url: WEB, state: 'open', checks: 'red', ledger: true } }]).tone, 'fail', 'the ledger\'s row, GitHub off');
  assert.deepStrictEqual(g([]), { tone: '', words: '' });
  const tool = u.toolOf({ kind: 'ticket', prs: [WORKER, WEB] });
  assert.strictEqual(u.glanceTip(tool, { tone: 'fail', words: '1 failing' }, '2 PRs · CI 1/2'), 'PRs: 2 · 1 failing');
  assert.strictEqual(u.glanceTip(tool, { tone: '', words: '' }, '2 PRs · CI 1/2'), 'PRs: 2 · CI 1/2', 'nothing to say: the CI count as before');
  assert.strictEqual(u.glanceTip(u.toolOf({ kind: 'ticket', prs: [] }), { tone: '', words: '' }, ''), 'PRs: none yet');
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
  assert.strictEqual(u.excerpt('x'.repeat(500)).length, 360, 'cut at 360 characters: the row cuts it to its own width before that');
  assert.ok(u.excerpt('word '.repeat(90)).endsWith('…'));
  assert.strictEqual(u.excerpt('has to mean *all*. Not _none_, and keep issued_at.'), 'has to mean all. Not none, and keep issued_at.');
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

test('GitHub\'s budget in words', () => {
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
  const none = u.toolOf({ ...ticketWS([]), prs: [] });
  assert.deepStrictEqual(u.announcementButton(none, ''), { label: 'Copy for chat', title: "No PRs yet: PROJ-1003's ledger entry records none", disabled: true });
  // a PR GitHub lists (the head's "1 pull request") the ledger does not record: never "No PRs yet" beside it
  assert.deepStrictEqual(u.announcementButton(ticket, ''), { label: 'Copy for chat', disabled: true,
    title: 'Its pull request is on GitHub but not recorded on PROJ-1003 yet: Copy for chat copies the PRs its ledger entry records, which its session records as it opens them' });
  const two = u.toolOf({ ...ticketWS([]), prs: [ghPR('web', 253), ghPR('api', 190)] });
  assert.match(u.announcementButton(two, '').title, /^Its 2 pull requests are on GitHub but not recorded on PROJ-1003 yet: /);
  assert.doesNotMatch(u.announcementButton(two, '').title, /No PRs/);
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

// ---- the ship stages: merge order chain, rows, triage and the merge runner

const SHIP = { lib: 'https://github.com/acme/lib/pull/4', api: 'https://github.com/acme/api/pull/12', web: 'https://github.com/acme/web/pull/30' };
const row = (url, { state = 'OPEN', draft = false, checks = 'green', decision = 'APPROVED', title = 'PROJ-12: change' } = {}) =>
  u.shipRow(url, { url, state, draft, checks, reviewDecision: decision, title, failing: [] });
const rowsOf = spec => Object.entries(spec).map(([name, o]) => row(SHIP[name], o));

test('chainOf orders the PRs as the profile\'s announcement does and numbers them', () => {
  P.set(ON);
  const c = u.chainOf([SHIP.web, SHIP.api, SHIP.lib]);
  assert.deepStrictEqual(c.steps.map(s => s.ref), ['lib#4', 'api#12', 'web#30']);
  assert.strictEqual(c.text, '1. lib → 2. api → 3. web');
});

test('ledgerRow: a PR\'s state and CI as the ledger records them, while GitHub is off', () => {
  const ticket = { key: 'PROJ-12', repos: [{ name: 'api', pr: { url: 'https://github.com/acme/api/pull/41', state: 'OPEN', ci: 'red' } }, { name: 'web' }] };
  const row = u.ledgerRow(ticket, 'https://github.com/acme/api/pull/41');
  const ship = u.shipRow(row.url, row);
  assert.deepStrictEqual([ship.state.key, ship.ci.key, ship.ci.mark, ship.read, ship.approved], ['open', 'red', '✕', true, false]);
  assert.strictEqual(u.ledgerRow(ticket, 'https://github.com/acme/web/pull/88'), null);
  assert.strictEqual(u.ledgerRow(null, 'https://github.com/acme/api/pull/41'), null);
});

test('readyAllHold: Ready for review for all\'s hold, its words and its one request', () => {
  const ws = '/spaces/PROJ-12';
  const cases = [
    { name: 'two drafts', urls: [SHIP.api, SHIP.web], want: {
      text: 'Marking 2 drafts ready for review', done: 'Marked 2 drafts ready for review', failed: 'Not all marked ready', also: 'api#12, web#30',
      commit: { method: 'POST', url: '/api/prs/ready-all', body: { ws, prs: [{ repo: 'acme/api', number: 12 }, { repo: 'acme/web', number: 30 }] } } } },
    { name: 'one draft, named', urls: [SHIP.lib], want: {
      text: 'Marking lib#4 ready for review', done: 'Marked lib#4 ready for review', failed: 'Not marked ready', also: '',
      commit: { method: 'POST', url: '/api/prs/ready-all', body: { ws, prs: [{ repo: 'acme/lib', number: 4 }] } } } },
  ];
  for (const c of cases) assert.deepStrictEqual(u.readyAllHold(c.urls, ws), c.want, c.name);
});

test('shipRow: CI mark, Draft / Open state, approved; readyBatch and mergeable', () => {
  const d = row(SHIP.api, { draft: true, checks: 'red', decision: 'REVIEW_REQUIRED' });
  assert.deepStrictEqual([d.ci.mark, d.state.label, d.approved, d.draft], ['✕', 'Draft', false, true]);
  assert.deepStrictEqual([row(SHIP.web, { checks: 'running' }).ci.mark, row(SHIP.web, { checks: '' }).ci.mark], ['◌', '–']);
  assert.deepStrictEqual(u.readyBatch(rowsOf({ lib: {}, api: { draft: true }, web: { draft: true } })), [SHIP.api, SHIP.web]);
  assert.match(u.readyBatchText([SHIP.api]), /notifies the reviewers of api#12/);
  assert.ok(u.mergeable(rowsOf({ lib: {}, api: {}, web: { state: 'MERGED' } })));
  assert.ok(!u.mergeable(rowsOf({ lib: {}, api: { checks: 'running' } })));
  assert.ok(!u.mergeable(rowsOf({ lib: { decision: 'REVIEW_REQUIRED' } })));
  assert.ok(!u.mergeable([]));
});

test('triageOf: a question is a decision, a change asked for is the agent\'s, praise is FYI; overrides win', () => {
  const cases = [
    ['Should an expired state with admin_consent=True still read approved? Feels like it should re-ask.', 'decision'],
    ['Nit: extract the Approved phase copy into en.ts like the others.', 'agent'],
    ['lint: no-unused-vars', 'agent'],
    ['Nice test table on the error codes.', 'fyi'],
  ];
  for (const [body, want] of cases) assert.strictEqual(u.triageOf({ body, url: 'x' }), want, body);
  assert.strictEqual(u.triageOf({ body: 'Rename it', state: 'CHANGES_REQUESTED' }), 'agent');
  assert.strictEqual(u.triageOf({ body: 'Should we?', url: 'https://x/1' }, { 'https://x/1': 'fyi' }), 'fyi');
  const prs = [{ url: SHIP.api, items: [
    { id: 'a', body: 'Nice work.', at: '2026-12-01T10:00:00Z', url: 'u1' },
    { id: 'b', body: 'Please rename this.', at: '2026-12-01T09:00:00Z', url: 'u2' },
    { id: 'c', body: 'Do we want this?', at: '2026-12-01T11:00:00Z', url: 'u3' },
    { id: 'd', body: 'Mine', mine: true }, { id: 'e', body: 'Done', resolved: true },
  ] }];
  assert.deepStrictEqual(u.triaged(prs).map(it => [it.id, it.triage, it.ref]), [['c', 'decision', 'api#12'], ['b', 'agent', 'api#12'], ['a', 'fyi', 'api#12']]);
});

// serverRun is a run as GET /api/tickets/merge answers it, its steps by url → [state, detail].
const serverRun = (steps, extra = {}) => ({ key: 'PROJ-12', steps: Object.entries(steps).map(([url, [state, detail]]) => ({ url, state, ...(detail ? { detail } : {}) })), ...extra });

test('C5: newlyMerged names the PRs a run merged since it was seen, every one of a run first seen', () => {
  const now = serverRun({ [SHIP.lib]: ['merged'], [SHIP.api]: ['merged'], [SHIP.web]: ['waiting-ci'] });
  for (const [name, was, want] of [
    ['first seen', null, [{ url: SHIP.lib, repo: 'acme/lib' }, { url: SHIP.api, repo: 'acme/api' }]],
    ['api merged since', serverRun({ [SHIP.lib]: ['merged'], [SHIP.api]: ['merging'], [SHIP.web]: ['pending'] }), [{ url: SHIP.api, repo: 'acme/api' }]],
    ['both since', serverRun({ [SHIP.lib]: ['waiting-ci'], [SHIP.api]: ['pending'], [SHIP.web]: ['pending'] }), [{ url: SHIP.lib, repo: 'acme/lib' }, { url: SHIP.api, repo: 'acme/api' }]],
    ['seen merged already', now, []],
  ]) assert.deepStrictEqual(u.newlyMerged(was, now), want, name);
});

test('the server merge run: status, each row\'s text and the summary line', () => {
  const run = serverRun({ [SHIP.lib]: ['merged'], [SHIP.api]: ['waiting-ci', 'CI running'], [SHIP.web]: ['pending'] });
  assert.deepStrictEqual([u.runStatus(null), u.runStatus(run), u.runSummary(run)], ['', 'running', 'Merging 2 of 3']);
  assert.deepStrictEqual([SHIP.lib, SHIP.api, SHIP.web, 'https://x/9'].map(url => u.runRow(run, url)),
    [{ state: 'merged', text: 'merged' }, { state: 'waiting-ci', text: 'CI running' }, { state: 'pending', text: 'queued' }, null]);
  const failed = serverRun({ [SHIP.lib]: ['merged'], [SHIP.api]: ['failed', 'CI failed on acme/api#12 (test)'] }, { failed: { url: SHIP.api, reason: 'CI failed on acme/api#12 (test)' } });
  assert.deepStrictEqual([u.runStatus(failed), u.runSummary(failed), u.runRow(failed, SHIP.api).text], ['failed', 'Stopped at 2 of 2', 'CI failed on acme/api#12 (test)']);
  const paused = serverRun({ [SHIP.lib]: ['merged'], [SHIP.api]: ['pending', 'paused'] }, { paused: true });
  assert.deepStrictEqual([u.runStatus(paused), u.runSummary(paused), u.runRow(paused, SHIP.api).text], ['paused', 'Paused at 2 of 2', 'paused']);
  const cutOff = serverRun({ [SHIP.lib]: ['merged'], [SHIP.api]: ['pending'] }, { paused: true, pausedBy: 'restart' });
  assert.deepStrictEqual([u.runStatus(cutOff), u.runSummary(cutOff)], ['paused', 'Paused at 2 of 2 when Workbench restarted'], 'A-02: a run a restart cut off says so');
  const done = serverRun({ [SHIP.lib]: ['merged'], [SHIP.api]: ['merged'] }, { done: true });
  assert.deepStrictEqual([u.runStatus(done), u.runSummary(done)], ['done', 'Merged all 2']);
});

test('cycleOf: days from started to completed, rounds, PRs merged', () => {
  const t = { started: '2026-12-10', completed: '2026-12-17', review: { round: 10 }, repos: [{ pr: { state: 'MERGED' } }, { pr: { state: 'OPEN' } }, {}] };
  assert.deepStrictEqual(u.cycleOf(t).chips, ['Cycle: 7 days', '10 rounds', '1 of 2 PRs merged']);
  assert.deepStrictEqual(u.cycleOf({}).chips, []);
  assert.deepStrictEqual(u.cycleOf({ review: { round: 2, drafts: 7 } }).chips, ['1 round'], 'the round being drafted is not sent');
  assert.strictEqual(u.cycleOf(t).allMerged, false);
});

test('triageOf: an open thread on a line is the agent\'s unless it is only praise; never every thread FYI', () => {
  const thread = body => ({ kind: 'thread', body, url: 'x' });
  assert.strictEqual(u.triageOf(thread('This loop reads the whole export into memory.')), 'agent');
  assert.strictEqual(u.triageOf(thread('The header row is written twice here.')), 'agent');
  assert.strictEqual(u.triageOf(thread('Nice test table on the error codes.')), 'fyi');
  assert.strictEqual(u.triageOf(thread('LGTM')), 'fyi');
  assert.strictEqual(u.triageOf(thread('Is the limit meant to be per account?')), 'decision');
  assert.strictEqual(u.triageOf({ kind: 'review', body: 'Two things before this can merge.', state: 'changes_requested' }), 'agent');
  assert.strictEqual(u.triageOf({ kind: 'review', body: 'Read through it.' }), 'fyi');
  assert.strictEqual(u.triageOf({ ...thread('This loop reads the whole export into memory.'), resolved: true }), 'fyi');
});

// ---- the pane's rows and words (D39, D42)

const factsOf = row => u.prFacts({ state: 'OPEN', checks: 'green', ...row });

test('rowWord: the one word of a PR\'s row, what most needs saying first', () => {
  const cases = [
    [{ checks: 'red', failing: [{ name: 'lint', url: '' }, { name: 'unit', url: '' }] }, { text: '2 checks failing', tone: 'fail' }],
    [{ checks: 'red' }, { text: 'CI failing', tone: 'fail' }],
    [{ mergeable: 'CONFLICTING' }, { text: 'Conflicts', tone: 'fail' }],
    [{ checks: 'running', reviewDecision: 'REVIEW_REQUIRED' }, { text: 'CI running', tone: 'run' }],
    [{ reviewDecision: 'REVIEW_REQUIRED' }, { text: 'Not approved yet', tone: '' }],
    [{ reviewDecision: 'APPROVED' }, { text: 'Approved', tone: '' }],
    [{ mergeState: 'BEHIND' }, { text: 'Behind', tone: '' }],
    [{}, { text: 'CI passing', tone: '' }],
    [{ state: 'MERGED', checks: 'red' }, { text: 'Merged', tone: '' }],
  ];
  for (const [row, want] of cases) assert.deepStrictEqual(u.rowWord(factsOf(row)), want, JSON.stringify(row));
  assert.deepStrictEqual(u.rowWord(null), { text: '', tone: '' });
  assert.deepStrictEqual(['green', 'red', 'running', 'none', 'odd'].map(u.ciGlyph), ['ok', 'fail', 'run', 'open', 'open']);
});

test('headWord: one state word over the PRs read', () => {
  const cases = [
    [[], { text: '', tone: '' }],
    [[null, null], { text: '', tone: '' }],
    [[{ checks: 'red' }, { checks: 'running' }], { text: 'CI failing on 1', tone: 'fail' }],
    [[{ checks: 'running' }, {}, null], { text: 'CI running on 1', tone: 'prog' }],
    [[{ reviewDecision: 'CHANGES_REQUESTED' }, {}], { text: 'Changes requested on 1', tone: 'wait' }],
    [[{ reviewDecision: 'REVIEW_REQUIRED' }, { reviewDecision: 'REVIEW_REQUIRED' }], { text: 'Not approved yet', tone: '' }],
    [[{ reviewDecision: 'REVIEW_REQUIRED' }, {}], { text: 'Not approved yet on 1', tone: '' }],
    [[{ reviewDecision: 'REVIEW_REQUIRED' }, { reviewDecision: 'REVIEW_REQUIRED' }, { reviewDecision: 'REVIEW_REQUIRED' }], { text: 'Not approved yet', tone: '' }],
    [[{}, { state: 'MERGED' }], { text: 'All passing', tone: 'done' }],
    [[{ checks: 'none' }], { text: '', tone: '' }],
    [[{ state: 'MERGED' }, { state: 'MERGED' }], { text: 'All merged', tone: 'done' }],
    [[{ state: 'MERGED' }, { state: 'CLOSED' }], { text: 'None open', tone: 'done' }],
  ];
  for (const [rows, want] of cases) assert.deepStrictEqual(u.headWord(rows.map(r => r && factsOf(r))), want, JSON.stringify(rows));
});

test('rowState: the glyph and the word agree', () => {
  const url = 'https://github.com/acme/web/pull/88';
  const st = raw => { const r = { url, state: 'OPEN', checks: 'green', failing: [], ...raw }; return u.rowState(u.prFacts(r), u.shipRow(url, r)); };
  const cases = [
    [{ state: 'MERGED', checks: 'red' }, { st: 'ok', text: 'Merged', tone: '' }],
    [{ state: 'CLOSED' }, { st: 'none', text: 'Closed', tone: '' }],
    [{ checks: 'red', failing: [{ name: 'lint', url: '' }, { name: 'unit', url: '' }] }, { st: 'fail', text: '2 checks failing', tone: 'fail' }],
    [{ checks: 'red' }, { st: 'fail', text: 'CI failing', tone: 'fail' }],
    [{ mergeable: 'CONFLICTING', reviewDecision: 'APPROVED' }, { st: 'fail', text: 'Conflicts', tone: 'fail' }],
    [{ checks: 'running', reviewDecision: 'APPROVED' }, { st: 'run', text: 'CI running', tone: 'run' }],
    [{ reviewDecision: 'REVIEW_REQUIRED' }, { st: 'wait', text: 'Not approved yet', tone: '' }],
    [{ checks: 'none' }, { st: 'wait', text: 'Not approved yet', tone: '' }],
    [{ reviewDecision: 'APPROVED' }, { st: 'ok', text: 'Approved', tone: '' }],
    [{ reviewDecision: 'CHANGES_REQUESTED' }, { st: 'you', text: 'Changes requested', tone: 'you' }],
    [{ draft: true, isDraft: true, reviewDecision: 'APPROVED' }, { st: 'draft', text: 'Draft', tone: '' }],
    [{ reviewDecision: 'APPROVED', mergeState: 'BEHIND' }, { st: 'wait', text: 'Behind its base', tone: '' }],
  ];
  for (const [raw, want] of cases) assert.deepStrictEqual(st(raw), want, JSON.stringify(raw));
  assert.deepStrictEqual(u.rowState(null), { st: 'open', text: '', tone: '' });
  // the server's reason where the inbox lists the PR: its word, and a green tick only where it can merge
  const r = { url, state: 'OPEN', checks: 'green', failing: [], reviewDecision: 'APPROVED' };
  assert.deepStrictEqual(u.rowState(u.prFacts(r), u.shipRow(url, r, { inbox: { url, reasons: [{ code: 'waiting-review' }] }, words: () => [{ code: 'waiting-review', text: 'waiting on rev' }] })), { st: 'wait', text: 'Waiting on rev', tone: '' });
  // Z6-18: a reviewer's threads waiting on an answer are yours (orange); failing checks still rank first
  const unanswered = { url, reasons: [{ code: 'unanswered' }, { code: 'checks-red' }] }, words = () => [{ code: 'unanswered', text: '2 unanswered (lin)' }, { code: 'checks-red', text: 'checks failing' }];
  assert.deepStrictEqual(u.rowState(u.prFacts({ ...r, reviewDecision: '' }), u.shipRow(url, { ...r, reviewDecision: '' }, { inbox: unanswered, words })), { st: 'you', text: '2 unanswered (lin)', tone: 'you' });
  const red = { ...r, checks: 'red', failing: [{ name: 'a', url: '' }, { name: 'b', url: '' }, { name: 'c', url: '' }] };
  assert.deepStrictEqual(u.rowState(u.prFacts(red), u.shipRow(url, red, { inbox: unanswered, words })), { st: 'fail', text: '3 checks failing', tone: 'fail' });
});

test('stages: a mark on the first stage not done, ticks on those done, not yet on the rest, the counts the tabs say', () => {
  const urls = n => Array.from({ length: n }, (_, i) => `https://github.com/acme/r${i}/pull/${i + 1}`);
  const ship = (url, o = {}) => u.shipRow(url, { url, state: 'OPEN', checks: 'green', failing: [], reviewDecision: 'APPROVED', ...o });
  const flat = xs => xs.map(x => [x.id, x.st, x.count]);
  const cases = [
    ['two drafts', urls(2).map(x => ship(x, { draft: true, isDraft: true })), 0, [['prs', 'you', 2], ['feedback', 'open', ''], ['merge', 'open', '0 of 2']]],
    ['two open, not approved, 3 open threads', urls(2).map(x => ship(x, { reviewDecision: 'REVIEW_REQUIRED' })), 3, [['prs', 'ok', 2], ['feedback', 'you', 3], ['merge', 'open', '0 of 2']]],
    ['two approved and green, no threads', urls(2).map(x => ship(x)), 0, [['prs', 'ok', 2], ['feedback', 'ok', ''], ['merge', 'you', '0 of 2']]],
    ['7 of 8 merged, the last not approved', urls(8).map((x, i) => ship(x, i < 7 ? { state: 'MERGED' } : { reviewDecision: 'REVIEW_REQUIRED' })), 0, [['prs', 'ok', 8], ['feedback', 'wait', ''], ['merge', 'open', '7 of 8']]],
    ['all merged', urls(2).map(x => ship(x, { state: 'MERGED' })), 0, [['prs', 'ok', 2], ['feedback', 'ok', ''], ['merge', 'ok', '']]],
    ['no PRs', [], null, [['prs', 'open', 0], ['feedback', 'open', ''], ['merge', 'open', '']]],
    ['3 of 5 failing CI, all approved: no stage is done, Pull requests fails', urls(5).map((x, i) => ship(x, i < 3 ? { checks: 'red', failing: [{ name: 'unit', url: '' }] } : {})), 0, [['prs', 'fail', 5], ['feedback', 'open', ''], ['merge', 'open', '0 of 5']]],
    ['one failing, one a draft: failing comes first', [ship(urls(2)[0], { checks: 'red', failing: [{ name: 'lint', url: '' }] }), ship(urls(2)[1], { draft: true, isDraft: true })], 0, [['prs', 'fail', 2], ['feedback', 'open', ''], ['merge', 'open', '0 of 2']]],
    ['the failing PR merged, the other green: done again', [ship(urls(2)[0], { state: 'MERGED', checks: 'red', failing: [{ name: 'lint', url: '' }] }), ship(urls(2)[1])], 0, [['prs', 'ok', 2], ['feedback', 'ok', ''], ['merge', 'you', '1 of 2']]],
  ];
  for (const [name, rows, open, want] of cases) assert.deepStrictEqual(flat(u.stages({ rows, open })), want, name);
  assert.deepStrictEqual(['ok', 'you', 'wait', ''].map(u.stageTip), ['Done', 'Yours to do', 'Waits on a reviewer or CI', '']);
  assert.deepStrictEqual([u.openThreads([null, null]), u.openThreads([{ threads: { unresolved: 2 } }, null, { threads: { unresolved: 1 } }, {}])], [null, 3]);
});

test('threadWords, checkRows and mergedLine', () => {
  assert.deepStrictEqual([{}, { threads: { unresolved: 2, total: 2 } }, { threads: { unresolved: 0, total: 3 } }].map(u.threadWords), ['No review threads', '2 open of 2', '3 resolved']);
  const rows = [{ url: WORKER, f: factsOf({ checks: 'red', failing: [{ name: 'e2e', url: 'https://ci.example/run/1' }, { name: 'lint', url: 'javascript:alert(1)' }] }) },
    { url: WEB, f: factsOf({}) }, { url: WEB, f: null }, { url: WEB, f: factsOf({ state: 'MERGED', checks: 'red', failing: [{ name: 'old', url: '' }] }) }];
  assert.deepStrictEqual(u.checkRows(rows), [{ id: `${WORKER} e2e`, url: WORKER, ref: 'worker#7', name: 'e2e', run: 'https://ci.example/run/1' }, { id: `${WORKER} lint`, url: WORKER, ref: 'worker#7', name: 'lint', run: '' }]);
  assert.strictEqual(u.mergedLine([{ url: WORKER, title: 'Serve the export' }, { url: WEB, title: 'x' }]), `2 · ${u.refOf(WORKER).replace(/#\d+$/, '')}, ${u.refOf(WEB).replace(/#\d+$/, '')}`);
  assert.match(u.mergedLine(['a', 'b', 'c', 'd', 'e', 'f'].map(r => ({ url: `https://github.com/acme/${r}/pull/1` }))), /^6 · a, b, c, d …$/);
  assert.strictEqual(u.mergedLine([]), '');
});

test('the Feedback tab: chips, counts, the rows under a chip and their glyphs', () => {
  const t = (id, f = {}) => ({ id, kind: 'thread', author: 'dave', body: 'x', resolved: false, outdated: false, ...f });
  const prs = [{ url: WORKER, items: [t('a'), t('b', { resolved: true }), t('c', { mine: true }), { id: 'r', kind: 'review', author: 'erin', body: 'LGTM', resolved: false }] },
    { url: WEB, items: [t('d', { outdated: true })] }, { url: 'https://github.com/example/api/pull/3', error: 'not found', items: [] }];
  assert.deepStrictEqual(u.fbCounts(prs), { open: 3, resolved: 1, reviews: 1, forYou: 3 });
  assert.deepStrictEqual(u.fbCounts(prs, WEB), { open: 1, resolved: 0, reviews: 0, forYou: 1 });
  assert.deepStrictEqual(u.fbCounts(null), { open: 0, resolved: 0, reviews: 0, forYou: 0 });
  assert.deepStrictEqual([u.fbFilter('', { open: 2, reviews: 1 }), u.fbFilter('', { open: 0, reviews: 1 }), u.fbFilter('', { open: 0, reviews: 0 }), u.fbFilter('resolved', { open: 0, reviews: 4 }), u.fbFilter('odd', { open: 1, reviews: 0 })],
    ['open', 'reviews', 'open', 'resolved', 'open']);
  const ids = (filter, url) => u.fbList(prs, filter, url).map(g => [g.ref, g.items.map(i => i.id), g.error]);
  assert.deepStrictEqual(ids('open'), [['worker#7', ['a', 'c'], ''], ['web#12', ['d'], ''], ['api#3', [], 'not found']]);
  assert.deepStrictEqual(ids('resolved'), [['worker#7', ['b'], ''], ['api#3', [], 'not found']]);
  assert.deepStrictEqual(ids('reviews', WORKER), [['worker#7', ['r'], '']]);
  assert.deepStrictEqual(ids('open', WEB), [['web#12', ['d'], '']]);
  assert.deepStrictEqual([t('a'), t('b', { resolved: true }), t('d', { outdated: true }), t('c', { mine: true }), t('e', { resolved: true, outdated: true })].map(u.fbGlyph), ['open', 'ok', 'old', 'none', 'ok']);
});

test('draftOf: Send to agent leaves a thread as a draft on its lines; what has no line there has none', () => {
  const it = { id: 't', kind: 'thread', author: 'dave', body: 'Return the error here.\n\nNot nil.', rel: 'worker/api.go', line: 3, startLine: 2, side: 'new' };
  const body = 'PR feedback on worker#7 from dave:\n\n> Return the error here.\n>\n> Not nil.';
  assert.deepStrictEqual(u.draftOf(it, 'worker#7'), { file: 'worker/api.go', side: 'new', start: 2, end: 3, body });
  assert.deepStrictEqual(u.draftOf({ ...it, startLine: 0, side: 'old' }, 'worker#7'), { file: 'worker/api.go', side: 'old', start: 3, end: 3, body });
  assert.strictEqual(u.draftOf({ ...it, startLine: 9 }, 'worker#7').start, 3);
  for (const none of [null, { ...it, kind: 'review' }, { ...it, kind: 'comment' }, { ...it, missing: true }, { ...it, rel: '' }, { ...it, line: 0 }]) assert.strictEqual(u.draftOf(none, 'worker#7'), null);
  assert.strictEqual(u.draftBody({ body: '  one  ' }, 'web#12'), 'PR feedback on web#12:\n\n> one');
});

test('summaryLine: the collapsed line counts the PRs and those whose checks pass', () => {
  const U = require('../web/prsutil.js');
  const f = key => ({ ci: { key } });
  assert.strictEqual(U.summaryLine(2, [f('green'), f('running')]), '2 PRs · CI 1/2');
  assert.strictEqual(U.summaryLine(4, [f('green'), f('green'), f('green'), f('red')]), '4 PRs · CI 3/4');
  assert.strictEqual(U.summaryLine(2, [null, null]), '2 PRs');
  assert.strictEqual(U.summaryLine(1, [f('none')]), '1 PR');
  assert.strictEqual(U.summaryLine(0, []), '');
});

test('waitsOn: one rule for ready to merge, Home\'s ladder\'s: approved with checks green or none; else why not', () => {
  const row = (o = {}) => ({ url: 'https://github.com/acme/web/pull/88', ref: 'web#88', merged: false, read: true, draft: false, approved: true, base: '', state: { key: 'open', label: 'Open' }, ci: { key: 'green' }, ...o });
  const merged = row({ ref: 'api#1', merged: true, state: { key: 'merged' } });
  assert.deepStrictEqual([row({ ci: { key: 'none' } }), row(), row({ ci: { key: 'red' } }), row({ ci: { key: 'running' } }), row({ approved: false }), row({ draft: true, state: { key: 'draft', label: 'Draft' } }),
    row({ base: 'conflict' }), row({ base: 'behind' }), row({ read: false }), row({ state: { key: 'closed', label: 'Closed' } }), merged].map(u.waitsOn),
  ['', '', 'checks failing', 'checks still running', 'not approved yet', 'a draft', 'conflicts with its base', 'behind its base', 'not read from GitHub yet', 'closed', '']);
  const none = u.mergeState([merged, row({ ci: { key: 'none' } })]);
  assert.deepStrictEqual([none.key, none.lead, u.mergeActs('', [merged, row({ ci: { key: 'none' } })]).filter(a => !a.disabled).map(a => a.id)], ['ready', '1 of 2 merged · web#88 is left · approved, no checks: Merge in order is yours to press', ['merge-start']]);
  assert.deepStrictEqual([u.mergeState([merged, row({ approved: false })]).lead, [u.mergeActs('', [merged, row({ approved: false })])[1]].map(x => [x.id, x.disabled])], ['1 of 2 merged · web#88 is left: not approved yet', [['merge-start', true]]]);
  assert.strictEqual(u.mergeState([row({ ref: 'api#2', ci: { key: 'red' } }), row({ approved: false }), row({ ref: 'lib#3' })]).lead, 'Merge in order waits on api#2: checks failing, and 1 more');
  const facts = { state: 'OPEN', checks: '', failing: [], mergeable: 'MERGEABLE', mergeState: 'CLEAN', reviewDecision: '', reviewers: [{ login: 'rev', state: 'APPROVED' }], reviewRequested: [], threads: { unresolved: 0, total: 0, authors: [] } };
  const ship = u.shipRow('https://github.com/acme/web/pull/88', facts);
  assert.deepStrictEqual([ship.approved, ship.base, u.waitsOn(ship), u.shipRow(ship.url, { ...facts, mergeable: 'CONFLICTING' }).base, u.shipRow(ship.url, { ...facts, mergeState: 'BEHIND' }).base], [true, '', '', 'conflict', 'behind']);
});

test('mergeState: the Merge tab says where the merge stands from the PR states', () => {
  const row = (ref, o = {}) => ({ url: `https://github.com/acme/${ref}/pull/1`, ref: `${ref}#1`, merged: false, read: true, draft: false, approved: false, state: { key: 'open' }, ci: { key: 'green' }, ...o });
  const merged = ref => row(ref, { merged: true, state: { key: 'merged' } }), ok = ref => row(ref, { approved: true });
  assert.deepStrictEqual(u.mergeState([merged('api'), merged('web')]), { key: 'done', merged: 2, total: 2, lead: 'All 2 merged' });
  assert.strictEqual(u.mergeState([merged('api')]).lead, 'Merged');
  const part = u.mergeState([...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(merged), row('web')]);
  assert.deepStrictEqual([part.key, part.lead], ['part', '7 of 8 merged · web#1 is left: not approved yet']);
  assert.match(u.mergeState([merged('api'), ok('web')]).lead, /^1 of 2 merged · web#1 is left · approved, CI green: Merge in order is yours to press$/);
  assert.deepStrictEqual([u.mergeState([ok('api'), ok('web')]).key, u.mergeState([ok('api'), ok('web')]).lead], ['ready', 'all 2 approved · CI green · Merge 2 in order is yours to press']);
  assert.deepStrictEqual([u.mergeState([ok('api'), row('web')]).key, u.mergeState([]).key], ['wait', 'wait']);
  for (const rows of [[merged('api'), merged('web')], [merged('api'), row('web')]]) assert.ok(!/yours to press/.test(u.mergeState(rows).lead), 'nothing to press once merged or while one waits');
});

test('sharedTitle: a title every PR carries is said once', () => {
  assert.strictEqual(u.sharedTitle(['PROJ-1: Rename', 'proj-1: rename ', 'PROJ-1: Rename']), 'PROJ-1: Rename');
  assert.deepStrictEqual([u.sharedTitle(['a', 'b']), u.sharedTitle(['a']), u.sharedTitle([]), u.sharedTitle(['', ''])], ['', '', '', '']);
});

test('botReports: a report a tool generated folds by its body shape, whoever posted it (r15fable-3)', () => {
  const table = '| Table | Change |\n|---|---|\n| items | none |';
  const cases = [
    // name, item, folded, line
    ['a person posting a status-icon report with a table', { body: `:white_check_mark: **Database no change**\n\n${table}` }, true, 'Database no change · bot report, no action'],
    ['a person posting a heading and a hidden marker', { body: '<!-- report:schema -->\n## Schema check passed\nNothing to migrate.' }, true, 'Schema check passed · bot report, no action'],
    ['a heading and a details block', { body: '### Bundle size\n<details><summary>files</summary>\n\nsame\n</details>' }, true, 'Bundle size · bot report, no action'],
    ['a generated report that says something failed asks the agent', { body: `:x: **Migration check failed**\n\n${table}` }, false, ''],
    ['one mark alone is a person writing: a table', { body: `Here is what I measured:\n\n${table}` }, false, ''],
    ['one mark alone is a person writing: a heading', { body: '## Thoughts\nLooks good to me.' }, false, ''],
    ['a thread on a line never folds, whatever its shape', { kind: 'thread', body: `:white_check_mark: **Database no change**\n\n${table}` }, false, ''],
    ['your own report stays a row', { mine: true, body: `:white_check_mark: **Database no change**\n\n${table}` }, false, ''],
  ];
  for (const [name, o, folded, line] of cases) {
    const split = u.botReports([{ id: 1, url: 'u1', kind: 'comment', bot: false, mine: false, resolved: false, ...o }]);
    assert.deepStrictEqual([split.bots.length === 1, split.line], [folded, line], name);
  }
  assert.strictEqual(u.botReports([{ id: 1, url: 'u1', kind: 'comment', bot: true, body: `:white_check_mark: ${'Long headline words '.repeat(5)}` }]).line, `${'Long headline words '.repeat(5).slice(0, 59)}… · bot report, no action`, 'a long headline is cut at 60');
});

test('botReports: what bots left that asks nothing folds into one line; emoji codes and tables read as text', () => {
  const it = (id, o = {}) => ({ id, url: `u${id}`, kind: 'comment', body: 'Coverage report: 81%', bot: true, mine: false, resolved: false, ...o });
  const items = [it(1), it(2), it(3, { bot: false, body: 'Should we stream this?' }), it(4, { resolved: true }), it(5)];
  const split = u.botReports(items);
  assert.deepStrictEqual([split.bots.map(x => x.id), split.rest.map(x => x.id), split.line], [[1, 2, 5], [3, 4], '3 bot reports, no action']);
  assert.strictEqual(u.botReports([it(1)]).line, 'Coverage report: 81% · bot report, no action', 'one report folds into its headline');
  assert.deepStrictEqual([u.botReports([it(1)]).head, u.botReports([it(1)]).tail], ['Coverage report: 81%', '· bot report, no action'], 'the headline gives way, the tail stays');
  assert.deepStrictEqual([split.head, split.tail], ['3 bot reports, no action', ''], 'a count line is one part');
  assert.strictEqual(u.botReports([it(1)], { u1: 'decision' }).bots.length, 0, 'a mark set by hand wins');
  // r23: Send to agent sends what the list leaves to act on: the folded no-action reports are not
  // counted or sent; a ticked one is, and one marked by hand as needing a decision is
  const prs = [{ url: 'https://github.com/acme/web/pull/7', items }];
  const plans = [
    [u.sendPlan(prs), [[3], 1]],
    [u.sendPlan(prs, new Set(), new Map(), { u1: 'decision' }), [[1, 3], 2]],
    [u.sendPlan(prs, new Set([2])), [[2], 1]],
    [u.sendPlan([{ url: 'https://github.com/acme/web/pull/7', items: [it(1), it(2), it(5)] }]), [[], 0]],
  ];
  for (const [plan, want] of plans) assert.deepStrictEqual([plan.ids, plan.n], want);
  assert.strictEqual(u.sendAllLabel(u.sendPlan([{ url: 'https://github.com/acme/web/pull/7', items: [it(1), it(2), it(5)] }]).n), 'Nothing to send', 'nine reports folded, no action: Send stands as "Nothing to send"');
  assert.strictEqual(u.emojiText(':white_check_mark: ok :not_a_code_we_know: std::string::npos 10:30:15'), '✅ ok  std::string::npos 10:30:15');
  assert.strictEqual(u.excerpt(':warning: Perf\n\n| Metric | Before | After |\n|---|---:|:--|\n| p95 | 12ms | 14ms |'), '⚠️ Perf');
});

test('Send to agent… of one thread: with a note it is typed to the session with the thread; without one it is a round', () => {
  const it = { ref: 'api#12', rel: 'api/x.go', line: 72, author: 'alex', body: 'Should we re-ask?\n\nMore words.' };
  const msg = u.agentNote(it, '  Yes, re-ask once.  ');
  assert.ok(msg.startsWith('PR feedback on api#12 api/x.go:72 from alex: "Should we re-ask?'));
  assert.ok(msg.includes('\nMy note: Yes, re-ask once.\n'));
  assert.ok(msg.endsWith('Do not reply on GitHub or push: I review and push.'));
  assert.ok(u.agentNote({ ref: 'web#3', body: 'Overall fine.' }, 'ok').startsWith('PR feedback on web#3 from a reviewer: "Overall fine."'));
  assert.deepStrictEqual(['', '  ', 'do it', null].map(u.noteSend), ['round', 'round', 'message', 'round']);
  const kept = u.noted(u.noted(null, 'T1', 1000), 'T2', 2000);
  assert.deepStrictEqual([kept, u.notedAt(kept, 'T1'), u.notedAt(kept, 'T9'), u.notedAt(null, 'T1'), u.notedLine('5m ago'), u.notedLine('')],
    [{ T2: 2000, T1: 1000 }, 1000, 0, 0, 'sent with a note · 5m ago', 'sent with a note']);
});

test('the Merge tab: its action beside the sentence by run state, and the Jira move and Clean up as last steps', () => {
  const r = (merged, ok = true) => ({ ref: 'a#1', merged, approved: ok, ci: { key: ok ? 'ok' : 'bad' }, state: { key: merged ? 'merged' : 'open' } });
  // the same five buttons in every state, each [label, on] (w127d): Ready for review, Merge, the run's
  // Pause or Resume, Try again, Send to the agent
  const acts = (...a) => u.mergeActs(...a).map(x => [x.label, !x.disabled]);
  assert.strictEqual(u.mergeConsequence([{ ref: 'api#1', merged: true }, { ref: 'web#2', merged: false }, { ref: 'docs#3' }]), "Merges web#2, docs#3 one at a time on GitHub, waiting for each next PR's CI; stops on a failure", 'the tooltip names the PRs still to merge, as many as the label counts (N-U9)');
  assert.deepStrictEqual([u.mergeLabel([{ merged: true }, { merged: true }, { merged: false }]), u.mergeLabel([{}, {}]), u.mergeLabel(null)], ['Merge 1 in order', 'Merge 2 in order', 'Merge 0 in order']);
  const states = [
    ['', [r(false)], [['Ready for review', false], ['Merge 1 in order', false], ['Not running', false], ['Try again', false], ['Send to the agent', false]]],
    ['running', [r(false)], [['Ready for review', false], ['Merge 1 in order', false], ['Pause after this PR', true], ['Try again', false], ['Send to the agent', false]]],
    ['paused', [r(false)], [['Ready for review', false], ['Merge 1 in order', false], ['Resume', true], ['Try again', false], ['Send to the agent', false]]],
    ['failed', [r(false)], [['Ready for review', false], ['Merge 1 in order', false], ['Not running', false], ['Try again', true], ['Send to the agent', true]]],
    ['done', [r(true)], [['Ready for review', false], ['Merged', false], ['Not running', false], ['Try again', false], ['Send to the agent', false]]],
    ['', [r(true), r(true)], [['Ready for review', false], ['Merged', false], ['Not running', false], ['Try again', false], ['Send to the agent', false]]],
  ];
  for (const [status, rows, want] of states) assert.deepStrictEqual(acts(status, rows), want, status || 'idle');
  const tips = status => u.mergeActs(status, [r(false)]).filter(x => x.disabled).map(x => [x.id, x.tip]);
  assert.deepStrictEqual(tips('running'), [['merge-ready', 'No drafts to mark ready'], ['merge-start', 'A merge run is under way'], ['merge-retry', 'The merge has not failed'], ['merge-send', 'No merge failure to send']]);
  assert.deepStrictEqual(tips(''), [['merge-ready', 'No drafts to mark ready'], ['merge-start', 'Not yet: it waits on a#1: not read from GitHub yet'], ['merge-pause', 'No merge is running'], ['merge-retry', 'The merge has not failed'], ['merge-send', 'No merge failure to send']]);
  assert.deepStrictEqual(u.mergeActs('done', [r(true)])[1].tip, 'Every PR is merged');
  // disabled, not hidden, with why as its title (W116 #7)
  assert.deepStrictEqual([u.mergeActs('', [r(false)], { github: false })[1]].map(x => [x.id, x.disabled, x.tip]), [['merge-start', true, 'GitHub is off here: merging needs it']]);
  assert.deepStrictEqual([u.mergeActs('', [r(true), r(false, false)])[1]].map(x => [x.label, x.disabled, x.tip]), [['Merge 1 in order', true, 'Not yet: it waits on a#1: not read from GitHub yet']]);
  const wait = u.tailSteps({ done: false, key: 'K-1', status: 'Done', worktrees: 2, sandbox: 'sb1' });
  assert.deepStrictEqual(wait.map(x => [x.id, x.state, x.act, x.off || '']), [['jira', 'wait', '', ''], ['clean', 'wait', 'Clean up…', 'Clean up waits until every PR is merged']]);
  assert.strictEqual(wait[0].text, 'K-1 → Done when the last PR merges');
  assert.strictEqual(wait[1].text, 'removes 2 worktrees, sandbox sb1 and the session; keeps branches, PRs, Jira and the transcript');
  assert.deepStrictEqual(u.tailSteps({ done: true, key: 'K-1', moved: true }).map(x => [x.state, x.act, x.off || '']), [['done', '', ''], ['next', 'Clean up…', '']]);
  assert.deepStrictEqual([0, 1, 4].map(u.sendAllLabel), ['Nothing to send', 'Send 1 to agent…', 'Send 4 to agent…']);
});

test('excerpt drops an emoji code it has no character for; cycleOf takes the rounds sent where the caller has them', () => {
  const u = require('../web/prsutil.js');
  assert.equal(u.excerpt(':yellow_circle: Database no change :made_up_code:\n\n| Level | Impact |\n|---|---|\n| low | none |'), '🟡 Database no change');
  assert.equal(u.excerpt('at 10:30: done'), 'at 10:30: done');
  const t = { started: '2026-12-01T00:00:00Z', review: { round: 42, drafts: 0 }, repos: [] };
  assert.equal(u.cycleOf(t, Date.parse('2026-12-02T00:00:00Z')).rounds, 42);
  assert.equal(u.cycleOf(t, Date.parse('2026-12-02T00:00:00Z'), 41).rounds, 41);
  assert.ok(u.cycleOf(t, Date.parse('2026-12-02T00:00:00Z'), 41).chips.includes('41 rounds'));
});

test('the Merge tab reads the server\'s ready-to-merge where the inbox lists the PR; its own rule only where it does not', () => {
  const url = 'https://github.com/acme/web/pull/88';
  const facts = { url, state: 'OPEN', checks: 'SUCCESS', reviewDecision: 'APPROVED', failing: [] };
  const words = row => row.reasons.map(x => ({ code: x.code, text: { 'changes-requested': 'changes requested (dee)', 'checks-red': 'checks failing', conflict: 'conflict', behind: 'behind its base', 'waiting-review': 'waiting for a review', draft: 'draft' }[x.code] }));
  const held = (reasons, more = {}, row = facts) => u.waitsOn(u.shipRow(url, row, { inbox: { url, reasons: reasons.map(code => ({ code })), ...more }, words }));
  assert.strictEqual(held(['ready-to-merge']), '');
  assert.deepStrictEqual([['changes-requested'], ['checks-red'], ['conflict'], ['behind'], ['waiting-review']].map(r => held(r)),
    ['changes requested (dee)', 'checks failing', 'conflict', 'behind its base', 'waiting for a review']);
  assert.strictEqual(held(['waiting-review', 'draft'], { draft: true }), 'draft');
  // the server wins where the two disagree, either way
  assert.strictEqual(held(['ready-to-merge'], {}, { ...facts, reviewDecision: 'REVIEW_REQUIRED' }), '');
  assert.strictEqual(held(['checks-red']), 'checks failing');
  assert.strictEqual(u.waitsOn(u.shipRow(url, facts)), '');
  // no inbox, or a PR it does not list: the pane's own rule
  assert.strictEqual(u.waitsOn(u.shipRow(url, { ...facts, reviewDecision: 'REVIEW_REQUIRED' }, { inbox: null, words })), 'not approved yet');
  assert.strictEqual(u.waitsOn(u.shipRow(url, { ...facts, reviewDecision: 'CHANGES_REQUESTED' })), 'changes requested');
  assert.strictEqual(u.serverHeld({ url, reasons: [] }, words), null);
  assert.strictEqual(u.serverHeld({ url, reasons: [{ code: 'stale-approval' }] }, null), 'stale approval');
  // merged is merged whatever the inbox last said
  assert.strictEqual(u.waitsOn(u.shipRow(url, { ...facts, state: 'MERGED' }, { inbox: { url, reasons: [{ code: 'checks-red' }] }, words })), '');
});

test('an inbox read before the PR\'s details, of a PR changed since, holds it only by what the details cannot say', () => {
  const url = 'https://github.com/acme/api/pull/41', inboxAt = '2026-12-23T03:05:46Z';
  const green = { url, state: 'OPEN', checks: 'green', reviewDecision: 'APPROVED', mergeState: 'CLEAN', draft: false, failing: [], fetchedAt: '2026-12-23T03:07:10Z' };
  const running = { state: 'OPEN', checks: 'running', reviewDecision: 'APPROVED', mergeState: 'BLOCKED', draft: false };
  const words = row => row.reasons.map(x => ({ code: x.code, text: { 'checks-running': 'checks still running', 'waiting-review': 'waiting on dana', unanswered: '1 unanswered (dee)', 'checks-red': 'checks failing' }[x.code] }));
  const held = (codes, facts, row, at = inboxAt) => u.waitsOn(u.shipRow(url, row, { inbox: { url, ...facts, reasons: codes.map(code => ({ code })) }, inboxAt: at, words }));
  for (const [label, codes, facts, row, at, want] of [
    ['read while CI ran, the details green since: the CI it saw no longer holds', ['checks-running'], running, green, inboxAt, ''],
    ['the old word for it, waiting for a review, neither', ['waiting-review'], running, green, inboxAt, ''],
    ['red checks it saw are gone too once the details are green', ['checks-red'], { ...running, checks: 'red' }, green, inboxAt, ''],
    ['details still running: the PR is as the inbox saw it, which stands', ['checks-running'], running, { ...green, ...running }, inboxAt, 'checks still running'],
    ['waiting on a reviewer, nothing changed since: the inbox names who', ['waiting-review'], { ...running, checks: 'green', reviewDecision: 'REVIEW_REQUIRED', mergeState: 'BLOCKED' }, { ...green, reviewDecision: 'REVIEW_REQUIRED', mergeState: 'BLOCKED' }, inboxAt, 'waiting on dana'],
    ['an unanswered thread still holds: the details cannot say it', ['unanswered'], running, green, inboxAt, '1 unanswered (dee)'],
    ['read after the details: the inbox stands', ['checks-running'], running, green, '2026-12-23T03:08:00Z', 'checks still running'],
    ['read at the same time: the inbox stands', ['checks-running'], running, green, green.fetchedAt, 'checks still running'],
    ['no time on the inbox: it stands', ['checks-running'], running, green, '', 'checks still running'],
    ['no time on the details: the inbox stands', ['checks-running'], running, { ...green, fetchedAt: '' }, inboxAt, 'checks still running'],
  ]) assert.strictEqual(held(codes, facts, row, at), want, label);
});

// b8deep's holds walk: two approved green drafts showed Approved in the Merge tab, Merge 2 in order on,
// as the server said ready-to-merge beside draft. A draft is held, whatever else the reasons say; Merge
// stays, disabled, saying which are drafts, with Ready for review beside it marking just those.
test('the Merge tab holds a draft: Draft on its row, Merge disabled naming the drafts, Ready for review beside it', () => {
  const words = row => row.reasons.map(x => ({ code: x.code, text: { draft: 'draft', 'ready-to-merge': 'ready to merge' }[x.code] }));
  const pr = (repo, n, { draft = true, merged = false } = {}) => {
    const url = `https://github.com/acme/${repo}/pull/${n}`;
    const row = { url, state: merged ? 'MERGED' : 'OPEN', draft, checks: 'SUCCESS', reviewDecision: 'APPROVED', failing: [], mergeable: 'MERGEABLE', mergeState: 'CLEAN' };
    return u.shipRow(url, row, { inbox: { url, draft, reasons: [{ code: 'ready-to-merge' }, ...(draft ? [{ code: 'draft' }] : [])] }, words });
  };
  const api = pr('api', 41), web = pr('web', 88);
  assert.deepStrictEqual([api, web].map(r => [r.ref, u.waitsOn(r), u.mergeChip(r).label, u.mergeChip(r).tone]), [['api#41', 'draft', 'Draft', 'draft'], ['web#88', 'draft', 'Draft', 'draft']]);
  assert.deepStrictEqual(u.mergeActs('', [api, web]).slice(0, 2).map(x => [x.id, x.label, !!x.disabled, x.tip]), [
    ['merge-ready', 'Ready for review', false, 'Marks api#41 and web#88 ready for review; GitHub notifies the reviewers'],
    ['merge-start', 'Merge 2 in order', true, 'api#41 and web#88 are drafts']]);
  assert.deepStrictEqual(u.readyBatch([api, web]), [api.url, web.url]);
  // one draft left, the other approved and green (or merged already): it alone is named and marked
  const ok = pr('web', 88, { draft: false }), done = pr('docs', 3, { draft: true, merged: true });
  assert.deepStrictEqual(u.mergeActs('', [api, ok, done]).slice(0, 2).map(x => [x.id, !!x.disabled, x.tip]), [
    ['merge-ready', false, 'Marks api#41 ready for review; GitHub notifies the reviewers'], ['merge-start', true, 'api#41 is a draft']]);
  assert.deepStrictEqual(u.readyBatch([api, ok, done]), [api.url]);
  // the server's draft holds the PR even when its own row has not said so yet
  const late = u.shipRow(api.url, { url: api.url, state: 'OPEN', checks: 'SUCCESS', reviewDecision: 'APPROVED', failing: [] }, { inbox: { url: api.url, reasons: [{ code: 'ready-to-merge' }, { code: 'draft' }] }, words });
  assert.deepStrictEqual([u.waitsOn(late), u.readyBatch([late, ok])], ['draft', [api.url]]);
  // GitHub off says so first; none a draft and all ready: Merge alone, on
  assert.deepStrictEqual(u.mergeActs('', [api], { github: false }).slice(0, 2).map(x => [x.id, x.tip]), [['merge-ready', 'No drafts to mark ready'], ['merge-start', 'GitHub is off here: merging needs it']]);
  assert.deepStrictEqual(u.mergeActs('', [ok]).slice(0, 2).map(x => [x.id, !!x.disabled]), [['merge-ready', true], ['merge-start', false]]);
});

// fable-loading on mgd2: a closed draft is neither named nor marked (GitHub refuses it)
test('Ready for review leaves a closed draft out, and Merge does not name it', () => {
  const pr = (ref, key) => ({ url: `https://github.com/acme/${ref.replace('#', '/pull/')}`, ref, merged: false, draft: true, state: { key, label: key }, ci: { key: 'ok' }, read: true, held: 'draft' });
  const api = pr('api#41', 'draft'), closed = pr('lib#4', 'closed');
  assert.deepStrictEqual([u.readyBatch([api, closed]), u.mergeActs('', [api, closed])[1].tip], [[api.url], 'api#41 is a draft']);
});

// fable-loading on mgd2: a draft is its flag, whatever words the server's draft reason comes in
test('a PR the server holds as a draft is one, whatever the words of its reason', () => {
  const url = 'https://github.com/acme/api/pull/41';
  const worded = u.shipRow(url, { url, state: 'OPEN', checks: 'SUCCESS', reviewDecision: 'APPROVED', failing: [] },
    { inbox: { url, reasons: [{ code: 'draft' }] }, words: () => [{ code: 'draft', text: 'Draft PR' }] });
  assert.deepStrictEqual([worded.draft, u.readyBatch([worded]), u.mergeActs('', [worded])[1].tip], [true, [url], 'api#41 is a draft']);
});

test('a PR\'s one word in the Merge tab says what holds it, never a bare Open', () => {
  const url = 'https://github.com/acme/web/pull/88', facts = { url, state: 'OPEN', checks: 'SUCCESS', failing: [] };
  const chip = (row, opts) => u.mergeChip(u.shipRow(url, row), opts);
  assert.deepStrictEqual([chip({ ...facts, reviewDecision: 'APPROVED' }), chip({ ...facts, reviewDecision: 'CHANGES_REQUESTED' }), chip({ ...facts, reviewDecision: 'REVIEW_REQUIRED' }),
    chip({ ...facts, state: 'MERGED' }), chip({ ...facts, reviewDecision: 'REVIEW_REQUIRED' }, { merged: true })],
  [{ label: 'Approved', tone: 'approved' }, { label: 'Changes requested', tone: 'bad' }, { label: 'Not approved yet', tone: 'held' }, { label: 'Merged', tone: 'merged' }, { label: 'Merged', tone: 'merged' }]);
  // a draft is "Draft", the word its row in Pull requests has (Z6-23), not "A draft"
  assert.deepStrictEqual(u.mergeChip(u.shipRow(url, { ...facts, draft: true, isDraft: true, reviewDecision: 'APPROVED' })), { label: 'Draft', tone: 'draft' });
});

test('emojiText: common GitHub codes become their character, an unknown code goes, code spans, times and addresses stay', () => {
  assert.strictEqual(u.emojiText(':heavy_minus_sign: No change :white_circle: none :arrow_right: next'), '➖ No change ⚪ none ➡️ next');
  assert.strictEqual(u.emojiText('ok :some_unknown_code: then `:kept_in_code:` at 12:30:45 see https://example.test:8080/a:b:c'), 'ok  then `:kept_in_code:` at 12:30:45 see https://example.test:8080/a:b:c');
  assert.strictEqual(u.emojiText('```\n:heavy_minus_sign:\n```\nafter :x:'), '```\n:heavy_minus_sign:\n```\nafter ❌');
});

test('excerpt: a table never stands in for the first sentence; a comment that is only a table names its header', () => {
  const table = '| Level | Impact | Risk |\n|---|---|---|\n| Database | :heavy_minus_sign: No change | :white_circle: none |';
  assert.strictEqual(u.excerpt(`## Review\n\n${table}\n\nThe migration is safe to run twice.`), 'Review The migration is safe to run twice.');
  assert.strictEqual(u.excerpt(table), 'table: Level · Impact · Risk');
  assert.strictEqual(u.excerpt('---\n<!-- bot -->\nPlain words.'), 'Plain words.');
});

test('readOf: feedback read of some PRs says so and offers the rest; unreadWaiting are the unread a reviewer waits on', () => {
  const all = ['u1', 'u2', 'u3', 'u4', 'u5'];
  assert.deepStrictEqual(u.readOf(['u2'], all), { of: 1, all: 5, partial: true, unread: ['u1', 'u3', 'u4', 'u5'], text: '1 of 5 PRs read', action: 'Read all 5' });
  assert.deepStrictEqual([u.readOf(all, all).partial, u.readOf([], all).partial, u.readOf(['gone'], all).of, u.readOf(all, all).text], [false, false, 0, '']);
  const rows = { u1: { reasons: [{ code: 'new-comment' }] }, u3: { reasons: [{ code: 'ready-to-merge' }] }, u4: { reasons: [{ code: 'draft' }, { code: 'unanswered', n: 2 }] } };
  assert.deepStrictEqual([u.unreadWaiting(['u1', 'u3', 'u4', 'u5'], x => rows[x] || null), u.unreadWaiting(['u1'], null)], [['u1', 'u4'], []]);
});

test('a bot\'s report asks nothing unless it fails', () => {
  const bot = body => ({ bot: true, kind: 'review', body });
  assert.deepStrictEqual(['Coverage 81% (+0.2). Please add tests if you can', '| Level | Impact |\n|---|---|\n| Database | No change |', 'Tests: 120 passed, 0 failed', 'Should we worry?', 'Lint failed on 2 files', ':x: build broken'].map(b => u.triageOf(bot(b))),
    ['fyi', 'fyi', 'fyi', 'fyi', 'agent', 'agent']);
  assert.deepStrictEqual([u.triageOf({ bot: true, kind: 'review', state: 'CHANGES_REQUESTED', body: 'ok' }), u.triageOf({ bot: true, kind: 'thread', body: 'Please rename this' })], ['agent', 'agent']);
});

test('botReports puts people first', () => {
  const items = [{ id: 'b1', bot: true, kind: 'review', body: 'Coverage 81%' }, { id: 'h1', kind: 'comment', body: 'Looks fine to me' }, { id: 'b2', bot: true, kind: 'comment', body: 'Tests: 12 passed' }, { id: 'h2', kind: 'review', state: 'CHANGES_REQUESTED', body: 'Not yet' }];
  const r = u.botReports(items);
  assert.deepStrictEqual([r.rest.map(i => i.id), r.bots.length, r.line], [['h2', 'h1'], 2, '2 bot reports, no action']);
});

test('decisionWord: a review decision as the pane says it', () => {
  for (const [text, want] of [['Review required', 'Not approved yet'], ['Approved', 'Approved'], ['Changes requested', 'Changes requested'], ['', '']]) assert.strictEqual(u.decisionWord(text), want, text);
});

test('stripTip: the strip button says the count once (Z6-31)', () => {
  assert.deepStrictEqual([u.stripTip('PRs: 2', '2 PRs'), u.stripTip('PRs: 2', '2 PRs · CI 1/2'), u.stripTip('PRs: 1', '1 PR · CI 1/1'), u.stripTip('PRs: 0', '')], ['PRs: 2', 'PRs: 2 · CI 1/2', 'PRs: 1 · CI 1/1', 'PRs: 0']);
});

test('pushing asks first, each repo with the commits it sends, five then the rest counted', () => {
  const c = (sha, subject) => ({ sha, subject });
  const five = [c('a1b2c3d', 'Name the cap'), c('b2c3d4e', 'Retry the read'), c('c3d4e5f', 'Drop the aside'), c('d4e5f6a', 'Rename the file'), c('e5f6a7b', 'Lint')];
  const cases = [
    ['one repo, one commit', [{ name: 'api', ahead: 1, commits: [c('a1b2c3d', 'Name the cap')] }],
      { title: 'Push api to GitHub?', text: 'api · 1 commit\na1b2c3d Name the cap\n\nCI runs again; the reviewers see the new commits.', ok: 'Push' }],
    ['two repos, one past five', [{ name: 'api', ahead: 7, commits: five }, { name: 'web', ahead: 2, commits: [c('f6a7b8c', 'Show it'), c('a7b8c9d', 'Test it')] }],
      { title: 'Push api, web to GitHub?', text: 'api · 7 commits\na1b2c3d Name the cap\nb2c3d4e Retry the read\nc3d4e5f Drop the aside\nd4e5f6a Rename the file\ne5f6a7b Lint\n+2 more\n\n'
        + 'web · 2 commits\nf6a7b8c Show it\na7b8c9d Test it\n\nCI runs again; the reviewers see the new commits.', ok: 'Push' }],
    ['commits not listed yet', [{ name: 'api', ahead: 3 }],
      { title: 'Push api to GitHub?', text: 'api · 3 commits\n\nCI runs again; the reviewers see the new commits.', ok: 'Push' }],
  ];
  for (const [name, rows, want] of cases) assert.deepStrictEqual(u.pushConfirm(rows), want, name);
});

test('fbShared: what every row of a PR shares is said once on its head line, not on each row (Z6-29)', () => {
  const it = (id, author) => ({ id, author });
  const sent = new Map([['a', { n: 1 }], ['b', { n: 1 }], ['c', { n: 2 }], ['q', { n: 3, queued: true }]]);
  for (const [name, items, want] of [
    ['two rows sent in round 1 by lee', [it('a', 'lee'), it('b', 'lee')], { round: 'Sent in round 1', author: 'lee' }],
    ['rounds differ, the author shared', [it('a', 'lee'), it('c', 'lee')], { round: '', author: 'lee' }],
    ['one not sent', [it('a', 'lee'), it('x', 'kim')], { round: '', author: '' }],
    ['queued is no round sent yet', [it('q', 'lee'), it('q', 'lee')], { round: '', author: 'lee' }],
    ['a single row keeps its own', [it('a', 'lee')], { round: '', author: '' }],
  ]) assert.deepStrictEqual(u.fbShared(items, sent), want, name);
});
