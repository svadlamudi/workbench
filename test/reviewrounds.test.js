// Tests for web/reviewutil.js's review rounds: what a round covers (the Submit Review… dialog's
// scope picker), each repo's progress, the rounds queued to reach the agent, and an approval's plan,
// its notes and the repos whose commits take a follow-up as the profile has them (the example's,
// test/fixtures/profile.json, and profile-off.json for none). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { reviewutil: r } = require('../web/reviewutil.js');
const P = require('../web/profile.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));

test.beforeEach(() => P.set(ON));
test.afterEach(() => P.reset());

// The Changes view's groups (wbutil.groupChanges) of a ticket workspace with two repos.
const GROUPS = [
  { repo: 'worker', tracked: [{ path: '/ws/worker/api.go', rel: 'worker/api.go' }, { path: '/ws/worker/store.go', rel: 'worker/store.go' }], deleted: [], untracked: [] },
  { repo: 'web', tracked: [{ path: '/ws/web/main.go', rel: 'web/main.go' }], deleted: [{ path: '/ws/web/old.go', rel: 'web/old.go' }],
    untracked: [{ path: '/ws/web/new.go', rel: 'web/new.go' }] },
];
const repoAt = rel => r.repoOf(rel, GROUPS.map(g => g.repo));
const at = s => `2026-10-18T10:00:0${s}Z`;

// Round 1 covered web and reached the agent, round 2 covered worker and waits in the queue.
const STATE = {
  key: 'PROJ-1003', round: 3,
  comments: [
    { id: 'a', file: 'web/main.go', status: 'draft', round: 0, created: at(1) },
    { id: 'b', file: 'web/main.go', status: 'submitted', round: 1, created: at(2) },
    { id: 'c', file: 'worker/api.go', status: 'draft', round: 0, created: at(3) },
    { id: 'd', file: 'worker/api.go', status: 'submitted', round: 2, created: at(4) },
    { id: 'e', file: 'api/x.go', status: 'draft', round: 0, created: at(5) },
    { id: 'f', file: 'web/main.go', status: 'resolved', round: 1, created: at(6) },
  ],
  rounds: [
    { n: 1, verdict: 'changes', delivered: 'typed', scope: { repos: ['web'] } },
    { n: 2, verdict: 'changes', queuedAt: at(7), scope: { repos: ['worker'] } },
  ],
  edited: ['worker/store.go', 'web/main.go'],
};

test('names the repo of a file as the Changes view groups files', () => {
  const dirs = ['', 'worker', 'worker/vendor/x', 'web'];
  assert.deepStrictEqual(['worker/a.go', 'worker/vendor/x/b.go', 'console2/c.go', 'top.md'].map(f => r.repoOf(f, dirs)), ['worker', 'worker/vendor/x', '', '']);
  const sc = { repos: ['worker'], files: ['top.md'] };
  assert.deepStrictEqual(['worker/a.go', 'top.md', 'web/main.go'].map(f => r.inScope(sc, f, f2 => r.repoOf(f2, dirs))), [true, true, false]);
  assert.ok(r.inScope(null, 'anything', () => ''));
  assert.ok(r.sameScope(null, { repos: [], files: [] }) && r.sameScope({ files: ['b', 'a'] }, { files: ['a', 'b'] }) && !r.sameScope({ repos: ['a'] }, null));
});

test('lists what a round can cover, each choice with the comments it sends', () => {
  const choices = r.scopeChoices(STATE, GROUPS, { reviewed: path => path === '/ws/worker/store.go' });
  // d went with round 2, which is queued: it is not sent again
  assert.deepStrictEqual(choices.all, { open: 4, drafts: 3 });
  assert.deepStrictEqual(choices.repos, [{ repo: '', open: 1, drafts: 1 }, { repo: 'web', open: 2, drafts: 1 }, { repo: 'worker', open: 1, drafts: 1 }]);
  assert.deepStrictEqual(choices.files.map(g => [g.repo, g.files.map(f => [f.rel, f.open, f.drafts, f.reviewed])]), [
    ['', [['api/x.go', 1, 1, false]]],
    ['web', [['web/main.go', 2, 1, false], ['web/new.go', 0, 0, false], ['web/old.go', 0, 0, false]]],
    ['worker', [['worker/api.go', 1, 1, false], ['worker/store.go', 0, 0, true]]],
  ]);
  assert.strictEqual(choices.files[2].files[0].path, '/ws/worker/api.go');
  // a repo with nothing to send is a choice only when the dialog opened for it
  const quiet = { round: 1, comments: [], rounds: [] };
  assert.deepStrictEqual(r.scopeChoices(quiet, GROUPS).repos, []);
  assert.deepStrictEqual(r.scopeChoices(quiet, GROUPS, { repo: 'worker' }).repos, [{ repo: 'worker', open: 0, drafts: 0 }]);
  const none = r.scopeChoices(null, []);
  assert.deepStrictEqual([none.all, none.repos, none.files, [...none.avail]], [{ open: 0, drafts: 0 }, [], [], []]);
});

test('lists every repo for an approval, each with the comments it resolves there', () => {
  const quiet = { round: 1, comments: [], rounds: [] };
  assert.deepStrictEqual(r.scopeChoices(quiet, GROUPS, { approve: true }).repos, [{ repo: 'web', open: 0, drafts: 0 }, { repo: 'worker', open: 0, drafts: 0 }]);
  // d went with round 2, which is queued: an approval resolves it all the same
  const choices = r.scopeChoices(STATE, GROUPS, { approve: true });
  assert.deepStrictEqual(choices.all, { open: 5, drafts: 3 });
  assert.deepStrictEqual(choices.repos, [{ repo: '', open: 1, drafts: 1 }, { repo: 'web', open: 2, drafts: 1 }, { repo: 'worker', open: 2, drafts: 1 }]);
  assert.deepStrictEqual(choices.files[2].files.map(f => [f.rel, f.open]), [['worker/api.go', 2], ['worker/store.go', 0]]);
});

test('opens a repo header\'s dialog on Request changes, any other on the verdict its plan picks', () => {
  const quiet = { round: 1, comments: [], rounds: [] };
  const opened = repo => {
    const choice = r.scopeStart(r.scopeChoices(quiet, GROUPS, { repo }), { repo });
    return r.startVerdict(r.submitPlan(quiet, { scope: r.scopeOf(choice), repoAt }), choice);
  };
  assert.deepStrictEqual([opened('worker'), opened(''), opened(null)], ['changes', 'changes', ''], 'no comments anywhere: Everything opens on no verdict, never on Approve (A2-L27)');
  const plan = r.submitPlan(quiet, { repoAt }), all = r.scopeStart(r.scopeChoices(quiet, GROUPS));
  assert.strictEqual(r.startVerdict(plan, all, { asked: r.VERDICT_APPROVE }), 'approve', 'Approve asked for by name (the header\'s primary) opens on it');
  assert.strictEqual(r.startVerdict(plan, all, { asked: r.VERDICT_APPROVE, shipped: true }), '', 'never on work already merged');
  assert.strictEqual(r.startVerdict(plan, all, { asked: r.VERDICT_APPROVE, early: true }), 'changes', 'nor before the hand-off');
  const pr = state => ({ pr: { url: 'https://example.test/pull/1', state } });
  assert.deepStrictEqual([r.shippedOf({ status: 'merged' }), r.shippedOf({ status: 'pr-open', repos: [pr('MERGED'), pr('merged')] }), r.shippedOf({ status: 'pr-open', repos: [pr('MERGED'), pr('OPEN')] }), r.shippedOf({ status: 'awaiting-review', repos: [] }), r.shippedOf(null)],
    [true, true, false, false, false]);
  assert.strictEqual(r.startVerdict(r.submitPlan(STATE, { repoAt }), r.scopeStart(r.scopeChoices(STATE, GROUPS))), 'changes', 'comments open');
});

test('mergedNote says how much of the ticket is merged', () => {
  const pr = (state, mergedAt) => ({ pr: { url: 'https://example.test/pull/1', state, mergedAt } });
  const tail = '. A new round reworks code that already shipped.';
  for (const [repos, want] of [
    [[pr('OPEN')], ''],
    [[], ''],
    [[{ branch: 'me/KEY-1' }], ''],
    [[pr('MERGED')], 'The PR is merged' + tail],
    [[pr('merged'), pr('OPEN')], '1 of 2 PRs are merged' + tail],
    [[pr('OPEN', '2026-12-01T00:00:00Z'), pr('MERGED'), pr('CLOSED')], '2 of 3 PRs are merged' + tail],
    [[pr('MERGED'), pr('MERGED')], 'All 2 PRs are merged' + tail],
    [[...Array(7).fill(pr('MERGED')), pr('OPEN')], '7 of 8 PRs are merged' + tail],
    [Array(8).fill(pr('MERGED')), 'All 8 PRs are merged' + tail],
  ]) assert.strictEqual(r.mergedNote({ repos }), want, JSON.stringify(repos));
  assert.deepStrictEqual([r.mergedNote({}), r.mergedNote(null)], ['', '']);
  assert.strictEqual(r.startVerdict(null, null), 'changes');
});

test('says why Approve waits before the hand-off: a ticket still being planned, else no hand-off yet', () => {
  assert.match(r.approveWait('PROJ-123', 'research'), /PROJ-123 is still being planned\. To approve the plan, answer its session's gate/);
  for (const status of ['implementing', 'verifying', undefined]) {
    assert.match(r.approveWait('PROJ-123', status), /PROJ-123 has no hand-off yet; it is offered once the work is handed off for review\.$/, String(status));
  }
});

test('opens on the repo it was opened for, else on everything, with drafts and reviewed files picked', () => {
  const choices = r.scopeChoices(STATE, GROUPS, { reviewed: path => path === '/ws/worker/store.go', repo: 'worker' });
  const fromRepo = r.scopeStart(choices, { repo: 'worker' });
  assert.deepStrictEqual([fromRepo.code, fromRepo.repo, [...fromRepo.kinds], [...fromRepo.files].sort()], ['repo', 'worker', ['code'], ['api/x.go', 'web/main.go', 'worker/api.go', 'worker/store.go']]);
  assert.deepStrictEqual([r.scopeStart(choices).code, r.scopeStart(choices, { repo: '' }).code], ['all', 'repo']);
  assert.strictEqual(r.scopeOf(r.scopeStart(choices), { avail: choices.avail }), null, 'code alone is offered: everything');
  assert.deepStrictEqual(r.scopeOf(fromRepo), { repos: ['worker'] });
  assert.deepStrictEqual(r.scopeOf({ kinds: new Set(['code']), code: 'files', files: new Set(['b.go', 'a.go']) }), { files: ['a.go', 'b.go'] });
  assert.deepStrictEqual([r.scopeText(null), r.scopeText({ repos: ['web'] }), r.scopeText({ repos: [''], files: ['a', 'b'] }, x => x || 'proj'), r.scopeText({ files: ['x/y.go'] })],
    ['everything', 'web', 'proj and 2 files', 'x/y.go']);
  assert.strictEqual(r.scopeText({ files: [] }), 'no files', 'nothing picked');
});

test('plans a round of a scope: its drafts and comments still open, but those of a round queued', () => {
  const { kinds, ...web } = r.submitPlan(STATE, { scope: { repos: ['web'] }, repoAt });
  assert.deepStrictEqual(web, {
    verdict: 'changes', open: 2, drafts: 1, outdated: 0, left: 0, files: [{ file: 'web/main.go', open: 2, drafts: 1 }], media: [], docs: [], edited: ['web/main.go'],
    round: 3, pending: STATE.rounds[1], queued: [2], key: 'PROJ-1003',
  });
  assert.deepStrictEqual([kinds.code.open, kinds.plan.open], [2, 0]);
  const worker = r.submitPlan(STATE, { scope: { repos: ['worker'] }, repoAt });
  assert.deepStrictEqual([worker.open, worker.drafts, worker.files, worker.edited], [1, 1, [{ file: 'worker/api.go', open: 1, drafts: 1 }], ['worker/store.go']]);
  assert.deepStrictEqual(r.submitPlan(STATE, { scope: { files: ['web/new.go'] }, repoAt }).open, 0);
  // an approval resolves the comments of a round still queued too
  const approve = r.submitPlan(STATE, { scope: { repos: ['worker'] }, repoAt, approve: true });
  assert.deepStrictEqual([approve.open, approve.drafts, approve.files, approve.edited], [2, 1, [{ file: 'worker/api.go', open: 2, drafts: 1 }], ['worker/store.go']]);
  assert.strictEqual(r.submitPlan(STATE, { approve: true }).open, 5);
});

test('knows a round queued goes again only for its own scope with nothing new there', () => {
  const st = { round: 3, comments: [STATE.comments[0], STATE.comments[3]], rounds: STATE.rounds, edited: [] };
  assert.deepStrictEqual(r.nextRound(st, '', { repos: ['worker'] }, repoAt), { n: 2, again: true });
  assert.deepStrictEqual(r.nextRound(st, '', { repos: ['web'] }, repoAt), { n: 3, again: false }, 'another scope, with a draft');
  assert.deepStrictEqual(r.nextRound(st, '', null, repoAt), { n: 3, again: false }, 'everything is another scope');
  assert.deepStrictEqual(r.nextRound({ ...st, edited: ['worker/api.go'] }, '', { repos: ['worker'] }, repoAt), { n: 3, again: false }, 'an edit in the scope');
});

test('says which round Submit sends when a round goes again: the oldest queued, as Send Now does', () => {
  assert.strictEqual(r.againText(STATE, 2), 'Round 2 is queued: sending delivers it now.');
  const behind = { ...STATE, rounds: [{ n: 1, verdict: 'approved', queuedAt: at(1) }, { n: 2, verdict: 'changes', queuedAt: at(2), scope: { repos: ['worker'] } }] };
  assert.strictEqual(r.againText(behind, 2), 'Round 1, an approval, is queued ahead of it: round 1 goes now, and round 2 after it.');
  const changes = { ...behind, rounds: [{ ...behind.rounds[0], verdict: 'changes' }, behind.rounds[1]] };
  assert.strictEqual(r.againText(changes, 2), 'Round 1 is queued ahead of it: round 1 goes now, and round 2 after it.');
  assert.strictEqual(r.againText({ rounds: [{ n: 3, verdict: 'changes' }] }, 3), 'Round 3 reached no agent: sending delivers it again.');
  // the outcome names the round that went when it is not the dialog's
  const went = { ok: true, round: 1, delivered: 'typed', session: 'S', status: 'pr-open', prompt: 'P' };
  assert.strictEqual(r.submitOutcome(went, 200, { key: 'PROJ-1003', verdict: 'changes', round: 2 }).text, 'Round 1, queued ahead of round 2: sent to S; PROJ-1003 is PR open');
  assert.strictEqual(r.submitOutcome({ ...went, round: 2, status: 'implementing' }, 200, { key: 'PROJ-1003', verdict: 'changes', round: 2 }).text, 'Sent to S; PROJ-1003 is implementing');
});

test('says what is left being reviewed after a round of a scope', () => {
  assert.deepStrictEqual(r.restAfter(STATE, { repos: ['web'] }, GROUPS), [], 'worker went with round 2');
  const first = { rounds: [{ n: 1, verdict: 'changes', delivered: 'typed' }] };
  assert.deepStrictEqual(r.restAfter(first, { repos: ['web'] }, GROUPS), [{ repo: 'worker', files: 2 }], 'a round without a scope covered everything before');
  assert.deepStrictEqual(r.restAfter(first, { files: ['worker/api.go'] }, GROUPS), [{ repo: 'worker', files: 1 }, { repo: 'web', files: 3 }]);
  assert.deepStrictEqual(r.restAfter(first, null, GROUPS), []);
  assert.strictEqual(r.restText([{ repo: 'worker', files: 1 }, { repo: '', files: 3 }], x => x || 'proj'), 'worker (1 file) and proj (3 files)');
});

test('counts a partial approval among the rounds with a scope, and an approval of everything as a fresh start', () => {
  const partial = { rounds: [{ n: 1, verdict: 'changes', delivered: 'typed' }, { n: 2, verdict: 'approved', delivered: 'typed', scope: { repos: ['web'] } }] };
  assert.deepStrictEqual(r.restAfter(partial, { files: ['worker/api.go'] }, GROUPS), [{ repo: 'worker', files: 1 }], 'web went with the approval of round 2');
  const queued = { rounds: [{ n: 2, verdict: 'approved', queuedAt: at(1), scope: { files: ['worker/api.go'] } }] };
  assert.deepStrictEqual(r.restAfter(queued, { repos: ['web'] }, GROUPS), [{ repo: 'worker', files: 1 }], 'a queued approval covers its files too');
  const full = { rounds: [...partial.rounds, { n: 3, verdict: 'approved', delivered: 'typed' }] };
  assert.deepStrictEqual(r.restAfter(full, { files: ['worker/api.go'] }, GROUPS), [{ repo: 'worker', files: 1 }, { repo: 'web', files: 3 }]);
});

test('passes over the rounds from GitHub, which cover none of the changes and are not the review\'s round to send again', () => {
  const gh = { n: 2, verdict: 'changes', delivered: 'typed', comments: [], prFeedback: ['PRRT_1', 'PRR_2'] };
  const st = { key: 'PROJ-1003', round: 3, comments: [], edited: [], rounds: [{ n: 1, verdict: 'changes', delivered: 'typed', scope: { repos: ['web'] } }, gh] };
  assert.deepStrictEqual(r.restAfter(st, { repos: ['worker'] }, GROUPS), [], 'web is still under review since round 1, as the server says');
  const plain = { ...st, rounds: [{ n: 1, verdict: 'changes', delivered: 'typed' }, gh] };
  assert.deepStrictEqual(r.restAfter(plain, { repos: ['worker'] }, GROUPS), [{ repo: 'web', files: 3 }], 'a round of everything before it still starts over');
  const approvals = { ...st, rounds: [{ n: 1, verdict: 'approved', delivered: 'typed', scope: { repos: ['worker'] } }, gh] };
  assert.strictEqual(r.approvalLines(approvals, { scope: { repos: ['web'] }, groups: GROUPS, repoAt })[1].text, NOTHING_LEFT, 'worker was approved before the round from GitHub');
  const queued = { ...st, comments: [{ id: 'b', file: 'web/main.go', status: 'submitted', round: 1, created: at(2) }], rounds: [st.rounds[0], { ...gh, delivered: '', queuedAt: at(3) }] };
  assert.strictEqual(r.pendingRound(queued), null);
  assert.deepStrictEqual(r.nextRound(queued), { n: 3, again: false }, 'a submit records a round of its own behind it');
  assert.strictEqual(r.roundsTip(queued), 'Round 1 (web): changes requested\nRound 2: changes requested, queued · 2 comments from GitHub');
  assert.strictEqual(r.roundsTip({ ...st, rounds: [{ ...gh, delivered: '' }] }), 'Round 2: changes requested, not sent yet · 2 comments from GitHub');
});

test('sums up each repo for its header: drafts and changes reviewed of all', () => {
  const stops = [{ path: '/ws/worker/api.go', key: 'worker/api.go\n1' }, { path: '/ws/worker/api.go', key: 'worker/api.go\n2' }, { path: '/ws/worker/store.go', key: 'worker/store.go\n' },
    { path: '/ws/web/main.go', key: 'web/main.go\n1' }, { path: '/ws/web/new.go', key: 'web/new.go\n' }, { path: '/elsewhere.go', key: 'x' }];
  const p = r.repoProgress(GROUPS, STATE.comments, stops, new Set(['worker/api.go\n2', 'worker/store.go\n']));
  assert.deepStrictEqual(Object.fromEntries(p), { worker: { open: 2, drafts: 1, done: 2, total: 3 }, web: { open: 2, drafts: 1, done: 0, total: 2 } });
  assert.deepStrictEqual([...r.repoProgress([], STATE.comments, stops, new Set())], []);
});

test('words the rounds queued on the review bar', () => {
  const n = r.commentCounts(STATE.comments);
  assert.deepStrictEqual(r.queuedRounds(STATE).map(x => x.n), [2]);
  assert.strictEqual(r.barText(3, n, false, [2]), 'Round 3 · 5 comments (3 drafts) · Round 2 queued');
  assert.strictEqual(r.barText(4, n, true, [2, 3]), 'Round 4 · 5 comments (3 drafts) · Rounds 2 and 3 queued', 'queued rounds say more than not sent yet');
  assert.strictEqual(r.barText(3, n, true), 'Round 3 · 5 comments (3 drafts) · not sent yet');
  assert.deepStrictEqual([r.queuedText([]), r.queuedText([4]), r.queuedText([2, 3, 4])], ['', 'Round 4 queued', 'Rounds 2, 3 and 4 queued']);
});

test('counts the approvals queued among the rounds queued, while the round not sent yet asks for changes', () => {
  const st = { round: 5, comments: [], rounds: [
    { n: 2, verdict: 'changes', delivered: 'typed' },
    { n: 3, verdict: 'changes', queuedAt: at(1) },
    { n: 4, verdict: 'approved', queuedAt: at(2), scope: { repos: ['web'] } },
  ] };
  assert.deepStrictEqual(r.queuedRounds(st).map(x => x.n), [3, 4]);
  assert.deepStrictEqual(r.submitPlan(st).queued, [3, 4]);
  assert.strictEqual(r.pendingRound(st), null, 'the last round approves');
  assert.deepStrictEqual(r.nextRound(st), { n: 5, again: false });
  assert.deepStrictEqual(r.queuedRounds({ rounds: [{ n: 4, verdict: 'approved', queuedAt: at(2), delivered: 'typed' }] }), [], 'sent since');
  assert.strictEqual(r.barText(5, r.commentCounts([]), false, [3, 4]), 'Round 5 · No comments · Rounds 3 and 4 queued');
});

test('lists the rounds for the review bar\'s tooltip: what each covered and how it went', () => {
  const when = ms => `@${new Date(ms).toISOString().slice(11, 19)}`;
  const st = { key: 'PROJ-1003', round: 7, rounds: [
    { n: 1, verdict: 'changes', submitted: at(1), delivered: 'typed', comments: ['a', 'b'], scope: { repos: ['web'] } },
    { n: 2, verdict: 'approved', submitted: at(2), delivered: 'typed', comments: ['c'], scope: { repos: ['worker'], files: ['x.go'] } },
    { n: 3, verdict: 'approved', submitted: at(3), queuedAt: at(3), attempts: 1, lastError: 'tmux list-panes: boom', comments: [], scope: { repos: [''] } },
    { n: 4, verdict: 'approved', submitted: at(4), comments: [] },
    { n: 5, verdict: 'changes', submitted: at(5), queuedAt: at(5), comments: ['d'] },
    { n: 6, verdict: 'changes', submitted: 'never', comments: [] },
  ] };
  assert.strictEqual(r.roundsTip(st, x => x || 'proj', when), [
    'Round 1 (web): changes requested, @10:00:01 · 2 comments',
    'Round 2: approved (covers worker and 1 file), @10:00:02 · 1 comment',
    'Round 3: approved (covers proj), queued, @10:00:03\n  last try: tmux list-panes: boom',
    'Round 4: approved, not sent, @10:00:04',
    'Round 5: changes requested, queued, @10:00:05 · 1 comment',
    'Round 6: changes requested, not sent yet',
  ].join('\n'));
  assert.strictEqual(r.roundsTip({ ...st, key: '', rounds: [st.rounds[3]] }, x => x, when), 'Round 4: approved, @10:00:04', 'outside a ticket an approval goes to no agent');
  assert.strictEqual(r.roundsTip({ round: 2, rounds: [] }), 'Round 2: no review submitted yet');
});

test('updates the commits on a branch with a follow-up commit in the granular repos, amended in the others', () => {
  assert.deepStrictEqual([r.UPDATE_AMEND, r.UPDATE_FOLLOW_UP], ['amend', 'follow-up']);
  assert.deepStrictEqual(P.get().granularRepos, ['api', 'worker'], 'the example profile\'s granular repos');
  assert.deepStrictEqual(['api', 'worker', 'jobs', 'web', 'PROJ-1003', 'services/api', 'api-tools', '', undefined].map(n => r.updateDefault(n)),
    ['follow-up', 'follow-up', 'amend', 'amend', 'amend', 'follow-up', 'amend', 'amend', 'amend']);
  P.set(OFF);
  assert.deepStrictEqual(['api', 'jobs', 'services/api', 'web'].map(n => r.updateDefault(n)), ['amend', 'amend', 'amend', 'amend'], 'none granular: every repo amends');
});

// A ticket workspace whose repos have commits on their branch already, as /api/changes's repos say.
const GROUPS_EDGE = [...GROUPS, { repo: 'api', branch: 'PROJ-1003', tracked: [{ path: '/ws/api/x.go', rel: 'api/x.go' }], deleted: [], untracked: [] }];
const REPOS = [
  { path: 'worker', branch: 'PROJ-1003', dirty: true, ahead: 1 },
  { path: 'web', branch: 'PROJ-1003', dirty: false, ahead: 2 }, // its work to commit: web/new.go, unversioned
  { path: 'api', branch: '', dirty: true, ahead: 3 },
  { path: 'jobs', branch: 'PROJ-1003', dirty: true }, // no commits on the branch yet
  { path: 'search', branch: 'PROJ-1003', dirty: false, ahead: 1 }, // nothing to commit
];
const repoAtEdge = rel => r.repoOf(rel, GROUPS_EDGE.map(g => g.repo));

test('lists the repos an approval covers whose commits on the branch it updates', () => {
  const rows = scope => r.updateRepos({ groups: GROUPS_EDGE, repos: REPOS, scope, repoAt: repoAtEdge, repoName: x => x || 'proj' }).map(u => [u.repo, u.label, u.ahead, u.branch, u.mode]);
  const worker = ['worker', 'worker', 1, 'PROJ-1003', 'follow-up'], web = ['web', 'web', 2, 'PROJ-1003', 'amend'], api = ['api', 'api', 3, 'PROJ-1003', 'follow-up'];
  assert.deepStrictEqual(rows(null), [api, web, worker], 'everything; api on the branch its group names');
  assert.deepStrictEqual(rows({ repos: ['api'] }), [api]);
  assert.deepStrictEqual(rows({ files: ['web/new.go', 'worker/api.go'] }), [web, worker], 'the picked files\' repos');
  assert.deepStrictEqual(rows({ repos: ['jobs', 'search'] }), []);
  const root = r.updateRepos({ groups: [{ repo: '', tracked: [], deleted: [], untracked: [{ rel: 'a.go' }] }], repos: [{ path: '', branch: 'b', ahead: 1 }], repoName: x => x || 'api' });
  assert.deepStrictEqual(root.map(u => [u.repo, u.label, u.mode]), [['', 'api', 'follow-up']], 'the root by the project\'s name');
  assert.deepStrictEqual(r.updateRepos({ groups: GROUPS, repos: [{ path: 'worker', dirty: true }] }), [], 'a server that counts no commits ahead');
  assert.deepStrictEqual(r.updateRepos({ groups: GROUPS, repos: [] }), [], 'the dialog of another workspace knows no repos');
  // the ticket's ledger records a commit or PR in worker and api alone: web's commits may be another branch's
  const ours = r.updateRepos({ groups: GROUPS_EDGE, repos: REPOS, repoAt: repoAtEdge, committed: ['worker', 'api', 'jobs'] }).map(u => u.repo);
  assert.deepStrictEqual(ours, ['api', 'worker']);
  assert.deepStrictEqual(r.updateRepos({ groups: GROUPS_EDGE, repos: REPOS, repoAt: repoAtEdge, committed: [] }), [], 'a ticket with nothing recorded');
  assert.deepStrictEqual([r.aheadText({ ahead: 1, branch: 'PROJ-1003' }), r.aheadText({ ahead: 3, branch: '' })], ['1 commit on PROJ-1003', '3 commits on its branch']);
  assert.deepStrictEqual([r.updateText({ label: 'web', ahead: 1, mode: 'amend' }), r.updateText({ label: 'worker', ahead: 2, mode: 'amend' }), r.updateText({ label: 'api', ahead: 3, mode: 'follow-up' })], [
    'web: the agent amends its commit and force-pushes with --force-with-lease', 'worker: the agent amends its commits and force-pushes with --force-with-lease',
    'api: the agent adds a follow-up commit and pushes normally',
  ]);
});

// Round 2 asked for changes in everything and waits in the queue; web has a draft and an outdated comment.
const APPROVING = {
  key: 'PROJ-1003', round: 3,
  comments: [
    { id: 'a', file: 'web/main.go', status: 'draft', round: 0, created: at(1) },
    { id: 'b', file: 'web/main.go', status: 'outdated', round: 1, created: at(2) },
    { id: 'c', file: 'worker/api.go', status: 'submitted', round: 2, created: at(3) },
  ],
  rounds: [{ n: 1, verdict: 'changes', delivered: 'typed' }, { n: 2, verdict: 'changes', queuedAt: at(4) }],
  edited: ['worker/store.go', 'web/main.go'],
};

// The notes of a partial approval the example profile keeps the built-ins of (ui.approve_partial_note,
// ui.approve_finish_note).
const STAYS = 'The ticket stays in review until you approve Everything: its PRs stay drafts.';
const NOTHING_LEFT = 'Nothing else is left to approve: pick Everything instead to finish the review, which marks the PRs ready for review.';

test('plans an approval of a scope: what the agent commits, what is left, the comments, the queue and the commits on the branch', () => {
  const lines = (st, scope, updates = []) => r.approvalLines(st, { scope, groups: GROUPS, repoAt, repoName: x => x || 'proj', updates }).map(l => [l.text, l.warn]);
  // round 2 asks for changes everywhere and is queued: the agent changes web for it, then commits that too
  assert.deepStrictEqual(lines(APPROVING, { repos: ['web'] }, [{ repo: 'web', label: 'web', ahead: 1, mode: 'amend' }]), [
    ['The agent commits web and opens or updates its draft PR; you keep reviewing worker (2 files).', false],
    [STAYS, false],
    ['1 open comment and 1 outdated comment here: approving resolves them.', true],
    ['Round 2 asks for changes here and is queued: the agent makes them first, then commits them with this approval, unreviewed.', true],
    ['web: the agent amends its commit and force-pushes with --force-with-lease.', false],
    ['Your edits to web/main.go go in the commit.', false],
  ]);
  // c went with round 2, which still asks the agent for it: approving resolves the two others
  assert.deepStrictEqual(lines(APPROVING, { files: ['web/main.go', 'worker/api.go'] }).slice(0, 4), [
    ['The agent commits 2 files and opens or updates their draft PRs; you keep reviewing worker (1 file) and web (2 files).', false],
    [STAYS, false],
    ['1 open comment and 1 outdated comment here: approving resolves them.', true],
    ['Round 2 asks for changes here and is queued: the agent makes them first, then commits them with this approval, unreviewed.', true],
  ]);
  // round 2 asks for changes in worker alone: approving web goes after it
  assert.deepStrictEqual(lines(STATE, { repos: ['web'] }), [
    ['The agent commits web and opens or updates its draft PR.', false],
    [STAYS, false],
    ['2 open comments here: approving resolves them.', true],
    ['Round 2 is queued: this approval goes after it.', false],
    ['Your edits to web/main.go go in the commit.', false],
  ]);
  const quiet = { key: 'PROJ-1003', round: 2, comments: [], rounds: [], edited: ['worker/api.go', 'worker/store.go'] };
  assert.deepStrictEqual(lines(quiet, { repos: ['worker', 'web'] }), [
    ['The agent commits worker and web and opens or updates their draft PRs.', false], [NOTHING_LEFT, true], ['Your edits to worker/api.go, worker/store.go go in the commit.', false],
  ]);
  assert.strictEqual(lines({ ...quiet, edited: ['worker/api.go', 'web/main.go'] }, { files: ['worker/api.go', 'web/main.go'] }).pop()[0],
    'Your edits to worker/api.go, web/main.go go in the commits.');
  assert.deepStrictEqual(lines(quiet, { files: [] }), [['Pick the files this approval covers.', false]]);
});

test('words the notes of a partial approval as the profile replaces them', () => {
  P.set({ ...ON, texts: { ...ON.texts, 'ui.approve_partial_note': 'Still in review: the PRs stay drafts.', 'ui.approve_finish_note': 'All approved: pick Everything to finish.' } });
  const note = (rounds, scope) => r.approvalLines({ key: 'PROJ-1003', round: 3, comments: [], edited: [], rounds }, { scope, groups: GROUPS, repoAt })[1];
  assert.deepStrictEqual(note([], { repos: ['web'] }), { text: 'Still in review: the PRs stay drafts.', warn: false });
  assert.deepStrictEqual(note([{ n: 1, verdict: 'approved', delivered: 'typed', scope: { repos: ['worker'] } }], { repos: ['web'] }), { text: 'All approved: pick Everything to finish.', warn: true });
});

test('plans the last part of a review approved part by part: an approval of everything finishes it', () => {
  const second = scopes => r.approvalLines({ key: 'PROJ-1003', round: 3, comments: [], edited: [], rounds: scopes }, { scope: { repos: ['web'] }, groups: GROUPS, repoAt })[1];
  assert.deepStrictEqual(second([{ n: 1, verdict: 'approved', delivered: 'typed', scope: { repos: ['worker'] } }]), { text: NOTHING_LEFT, warn: true }, 'worker was approved in round 1');
  assert.strictEqual(second([{ n: 1, verdict: 'approved', delivered: 'typed', scope: { repos: ['worker'] } }, { n: 2, verdict: 'changes', delivered: 'typed', scope: { files: ['worker/api.go'] } }]).text,
    STAYS, 'changes asked for in worker/api.go since its approval');
  assert.strictEqual(second([{ n: 1, verdict: 'changes', delivered: 'typed', scope: { repos: ['worker'] } }]).text, STAYS, 'worker had changes asked for, never an approval');
  // a round without a scope starts the review over, as for what you keep reviewing
  assert.strictEqual(second([{ n: 1, verdict: 'approved', delivered: 'typed', scope: { repos: ['worker'] } }, { n: 2, verdict: 'approved', delivered: 'typed' }]).text, STAYS);
  assert.strictEqual(second([{ n: 1, verdict: 'changes', delivered: 'typed' }]).text, STAYS);
});

test('plans an approval of everything: the comments it resolves, the rounds queued it takes off the queue or goes after', () => {
  const lines = (st, updates = []) => r.approvalLines(st, { groups: GROUPS, repoAt, repoName: x => x || 'proj', updates }).map(l => [l.text, l.warn]);
  assert.deepStrictEqual(lines(APPROVING, [{ repo: 'api', label: 'api', ahead: 2, mode: 'follow-up' }]), [
    ['2 comments are still open and 1 outdated: approving resolves them.', true],
    ['Round 2 queued, not sent to the agent yet: approving takes it off the queue.', true],
    ['api: the agent adds a follow-up commit and pushes normally.', false],
    ['Your edits to worker/store.go, web/main.go go in the commits.', false],
  ]);
  const behind = { round: 5, comments: [], rounds: [{ n: 3, verdict: 'approved', queuedAt: at(1), scope: { repos: ['worker'] } }, { n: 4, verdict: 'approved', queuedAt: at(2), scope: { repos: ['web'] } }] };
  assert.deepStrictEqual(lines(behind), [['Rounds 3 and 4 are queued: this approval goes after them.', false]], 'only approvals queued: it waits its turn');
  assert.deepStrictEqual(lines({ round: 1, comments: [], rounds: [] }), []);
});

test('plans an approval outside a ticket: it resolves comments and tells no agent anything', () => {
  const lines = (st, scope) => r.approvalLines(st, { scope, groups: GROUPS, repoAt, ticket: false, updates: [{ repo: 'web', label: 'web', ahead: 1, mode: 'amend' }] })
    .map(l => [l.text, l.warn]);
  const told = ['Outside a ticket, approving records the round and resolves its comments; no agent is told.', false];
  assert.deepStrictEqual(lines(APPROVING, { repos: ['web'] }), [['1 open comment and 1 outdated comment here: approving resolves them.', true], told]);
  assert.deepStrictEqual(lines(APPROVING, null), [
    ['2 comments are still open and 1 outdated: approving resolves them.', true], ['Round 2 queued, not sent to the agent yet: approving takes it off the queue.', true], told,
  ]);
  assert.deepStrictEqual(lines({ round: 1, comments: [], rounds: [], edited: ['worker/api.go'] }, { repos: ['worker'] }), [told]);
});

test('sends what the dialog shows: an approval\'s updates of the rows shown, as picked, kept across verdicts and scopes', () => {
  const rows = scope => r.updateRepos({ groups: GROUPS_EDGE, repos: REPOS, scope, repoAt: repoAtEdge, committed: ['worker', 'web', 'api'] });
  const picks = new Map([['web', 'follow-up'], ['api', 'amend']]);
  const body = (verdict, scope, force = false) => r.submitBody({ verdict, summary: '  Ship it.\n', scope, updates: r.pickedUpdates(verdict === 'approve' ? rows(scope) : [], picks), force });
  assert.deepStrictEqual(body('approve', null), { verdict: 'approve', summary: 'Ship it.', scope: null, updates: { worker: 'follow-up', web: 'follow-up', api: 'amend' }, force: false });
  assert.deepStrictEqual(body('changes', { repos: ['web'] }), { verdict: 'changes', summary: 'Ship it.', scope: { repos: ['web'] }, updates: null, force: false });
  assert.deepStrictEqual(body('approve', { repos: ['web'] }).updates, { web: 'follow-up' }, 'back on Approve, the pick stands; api\'s is not sent');
  assert.deepStrictEqual(body('approve', { repos: ['web'] }, true), { verdict: 'approve', summary: 'Ship it.', scope: { repos: ['web'] }, updates: { web: 'follow-up' }, force: true }, 'the force retry');
  assert.deepStrictEqual(body('approve', { repos: ['jobs'] }).updates, null, 'no row shown');
  assert.deepStrictEqual(r.submitBody({ verdict: 'changes', updates: [{ repo: 'worker', mode: 'amend' }] }).updates, null, 'never with changes');
  assert.deepStrictEqual(r.pickedUpdates([{ repo: 'worker', mode: 'amend' }], null), [{ repo: 'worker', mode: 'amend' }]);
});

test('words a round queued, and what the dialog offers then', () => {
  const pick = o => [o.ok, o.queued, o.text, o.sendNow, o.copy];
  const key = { key: 'PROJ-1003', verdict: 'changes' };
  const busy = { ok: false, queued: true, round: 4, delivered: 'none', session: 'PROJ-1003-5', conflict: { error: 'busy', detail: 'claude is busy', name: 'PROJ-1003-5' }, prompt: 'P' };
  assert.deepStrictEqual(pick(r.submitOutcome(busy, 200, key)), [true, true, 'Queued: sends when PROJ-1003-5 is idle', true, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ ...busy, ahead: [3], conflict: { error: 'queued', detail: 'round 3 goes first', name: 'PROJ-1003-5' } }, 200, key)),
    [true, true, 'Queued after round 3: sends when PROJ-1003-5 is idle', true, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ ...busy, conflict: { error: 'waiting', detail: 'permission prompt', name: 'PROJ-1003-5' } }, 200, key)),
    [true, true, 'Queued: sends when PROJ-1003-5 is idle (it waits for you: permission prompt)', true, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ ...busy, session: '', conflict: { error: 'busy' } }, 200, key)), [true, true, "Queued: sends when PROJ-1003's Claude session is idle", true, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ ...busy, session: '', conflict: { error: 'external', detail: 'claude (pid 7) runs PROJ-1003 outside Workbench' } }, 200, key)),
    [true, true, "Queued: PROJ-1003's Claude session runs outside Workbench (claude (pid 7) runs PROJ-1003 outside Workbench): paste the prompt there yourself", false, true]);
  // an approval held back while rounds have not reached the agent asks first
  const held = r.submitOutcome({ ok: false, round: 5, delivered: 'none', pending: [3], conflict: { error: 'undelivered', detail: 'round 3 has not reached the agent yet' } }, 200, { verdict: 'approve' });
  assert.deepStrictEqual([held.ok, held.confirm, held.text], [false, true, "Round 3 hasn't reached the agent yet: approve anyway?"]);
  assert.strictEqual(r.submitOutcome({ pending: [3, 4], conflict: { error: 'undelivered' } }, 200, {}).text, "Rounds 3 and 4 haven't reached the agent yet: approve anyway?");
  assert.deepStrictEqual(pick(r.submitOutcome({ ok: true, round: 4, delivered: 'typed', session: 'S', status: 'implementing' }, 200, key)), [true, false, 'Sent to S; PROJ-1003 is implementing', false, false]);
});

test('words how a partial approval went: sent, queued, or done outside a ticket', () => {
  const pick = o => [o.ok, o.queued, o.text, o.sendNow, o.copy];
  const part = { key: 'PROJ-1003', verdict: 'approve', scope: { repos: [''] }, repoName: x => x || 'proj' };
  assert.deepStrictEqual(pick(r.submitOutcome({ ok: true, round: 4, delivered: 'typed', session: 'S', status: 'implementing', prompt: 'P' }, 200, part)),
    [true, false, 'Round 4 approves proj: sent to S; PROJ-1003 is implementing', false, false]);
  assert.strictEqual(r.submitOutcome({ ok: true, round: 4, delivered: 'resumed', session: 'S' }, 200, part).text, 'Round 4 approves proj: resumed S with the review');
  const queued = { ok: false, queued: true, round: 4, delivered: 'none', session: 'S', ahead: [3], conflict: { error: 'queued', detail: 'round 3 goes first', name: 'S' }, prompt: 'P' };
  assert.deepStrictEqual(pick(r.submitOutcome(queued, 200, part)), [true, true, 'Queued after round 3: sends when S is idle', true, false]);
  assert.deepStrictEqual(pick(r.submitOutcome({ ok: true, round: 4, delivered: 'none', session: '', prompt: '' }, 200, { ...part, key: '' })),
    [true, false, 'Round 4 approves proj and resolves its comments', false, false]);
  assert.strictEqual(r.submitOutcome({ ok: true, round: 4, delivered: 'none' }, 200, { ...part, scope: { files: ['a.go', 'b.go'] } }).text, 'Round 4 approves 2 files and resolves their comments');
  // an approval of everything words it as before
  assert.strictEqual(r.submitOutcome({ ok: true, round: 4, delivered: 'typed', session: 'S', status: 'pr-open' }, 200, { key: 'PROJ-1003', verdict: 'approve' }).text, 'Sent to S; PROJ-1003 is PR open');
  assert.strictEqual(r.submitOutcome({ ok: true, round: 4, delivered: 'none' }, 200, { verdict: 'approve' }).text, 'Round 4 is approved and its comments resolved');
});

test('words an approval recorded that did not go out: queued after a failed try, or left to paste for a claude outside Workbench', () => {
  const pick = o => [o.ok, o.queued, o.text, o.sendNow, o.copy, o.retry, o.warn];
  const part = { key: 'PROJ-1003', verdict: 'approve', scope: { repos: ['web'] }, repoName: x => x };
  const failed = { ok: false, queued: true, round: 4, delivered: 'none', session: '', conflict: { error: 'failed', detail: 'tmux list-panes: boom' }, prompt: 'P' };
  assert.deepStrictEqual(pick(r.submitOutcome(failed, 200, part)), [true, true, 'Queued: sending it failed (tmux list-panes: boom), and it is tried again shortly', true, false, false, true],
    'Send Now, never Retry, which would approve twice');
  const external = { ok: false, round: 4, delivered: 'none', conflict: { error: 'external', detail: 'claude (pid 7) runs PROJ-1003 outside Workbench' }, prompt: 'P' };
  assert.deepStrictEqual(pick(r.submitOutcome(external, 200, part)), [true, false,
    "Round 4 approves web, not sent: PROJ-1003's Claude session runs outside Workbench (claude (pid 7) runs PROJ-1003 outside Workbench): paste the prompt there yourself",
    false, true, false, false]);
  assert.strictEqual(r.submitOutcome(external, 200, { key: 'PROJ-1003', verdict: 'approve' }).text.split(':')[0], 'Round 4 is approved, not sent');
  // the ticket was not updated once the approval went out: it went, and the dialog says what failed
  const unmarked = { ok: false, round: 4, delivered: 'typed', session: 'S', status: 'implementing', output: 'tix set PROJ-1003 review partial failed: settable fields: status title notes next' };
  assert.deepStrictEqual(pick(r.submitOutcome(unmarked, 200, part)), [true, false,
    'Round 4 approves web: sent to S; PROJ-1003 is implementing; tix set PROJ-1003 review partial failed: settable fields: status title notes next', false, false, false, true]);
});

test('words how Send Now went', () => {
  const pick = o => [o.ok, o.queued, o.text, o.session];
  const key = { key: 'PROJ-1003' };
  assert.deepStrictEqual(pick(r.sendNowOutcome({ ok: true, round: 4, delivered: 'typed', session: 'PROJ-1003-5', status: 'implementing' }, 200, key)),
    [true, false, 'Round 4 sent to PROJ-1003-5; PROJ-1003 is implementing', 'PROJ-1003-5']);
  assert.deepStrictEqual(pick(r.sendNowOutcome({ ok: true, round: 4, delivered: 'resumed', session: 'PROJ-1003-1' }, 200, key)), [true, false, 'Round 4 resumed PROJ-1003-1', 'PROJ-1003-1']);
  // typed into a claude at work, which Claude Code runs once its turn ends
  assert.deepStrictEqual(pick(r.sendNowOutcome({ ok: true, round: 2, delivered: 'typed', working: true, session: 'PROJ-1003-claude-6', status: 'implementing' }, 200, key)),
    [true, false, 'Round 2 typed into PROJ-1003-claude-6 while it works: Claude Code runs it after this turn; PROJ-1003 is implementing', 'PROJ-1003-claude-6']);
  assert.deepStrictEqual(pick(r.sendNowOutcome({ ok: false, queued: true, round: 4, conflict: { error: 'busy', detail: 'claude is busy', name: 'PROJ-1003-5' } }, 200, key)),
    [false, true, 'Round 4 stays queued: PROJ-1003-5 is working (claude is busy): it goes once PROJ-1003-5 is idle', 'PROJ-1003-5']);
  assert.deepStrictEqual(pick(r.sendNowOutcome({ ok: false, queued: true, round: 4, conflict: { error: 'waiting', detail: 'permission prompt', name: 'S' } }, 200, key)),
    [false, true, 'Round 4 stays queued: S is waiting for you (permission prompt): answer it, then it goes', 'S']);
  assert.deepStrictEqual(pick(r.sendNowOutcome({ error: 'not-queued', detail: 'round 4 is not queued' }, 409, key)), [false, false, 'Round 4 is not queued', '']);
  assert.deepStrictEqual(pick(r.sendNowOutcome(null, 0, { error: 'Failed to fetch' })), [false, false, 'Failed to fetch', '']);
  // pasted into a claude outside Workbench, a round still queued would go again once it exits
  assert.deepStrictEqual(pick(r.sendNowOutcome({ ok: false, queued: true, round: 4, conflict: { error: 'external', detail: 'claude (pid 7) runs PROJ-1003 outside Workbench' } }, 200, key)),
    [false, true, "Round 4 stays queued: PROJ-1003's Claude session runs outside Workbench (claude (pid 7) runs PROJ-1003 outside Workbench): it goes once that claude exits", '']);
  assert.deepStrictEqual(pick(r.sendNowOutcome({ ok: false, round: 4, delivered: 'typed', session: 'S', status: 'pr-open', output: 'ticket set PROJ-1003 status pr-open failed: boom' }, 200, key)),
    [false, false, 'Round 4 sent to S; PROJ-1003 is PR open; ticket set PROJ-1003 status pr-open failed: boom', 'S']);
});

// PROJ-1024 with comments on its QA captures beside one on its code: a draft box, a point sent with
// round 1, a resolved point, and a draft on web's lines.
const onCapture = (id, status, round, name, spot, s) => ({ id, kind: 'media', status, round, created: at(s), media: { name, width: 664, height: 1504, ...spot } });
const OVERVIEW = 'proj-1024_after_reports_overview.png', ACCOUNT = 'proj-1024_after_account_no_invoice.png';
const MEDIA_STATE = {
  key: 'PROJ-1024', round: 2,
  comments: [
    onCapture('m1', 'draft', 0, OVERVIEW, { shape: 'box', x: 0.02711, y: 0.55785, w: 0.94277, h: 0.04654 }, 1),
    onCapture('m2', 'submitted', 1, ACCOUNT, { shape: 'point', x: 0.5, y: 0.5 }, 2),
    onCapture('m3', 'resolved', 1, OVERVIEW, { shape: 'point', x: 0.1, y: 0.1 }, 3),
    { id: 'l1', file: 'web/main.go', side: 'new', start: 3, end: 3, status: 'draft', round: 0, created: at(4) },
  ],
  rounds: [{ n: 1, verdict: 'changes', delivered: 'typed' }],
  edited: [],
};

test('counts the comments on captures by name, apart from those on files', () => {
  const n = r.commentCounts(MEDIA_STATE.comments);
  assert.deepStrictEqual([n.open, n.drafts, [...n.byFile.keys()]], [3, 2, ['web/main.go']]);
  assert.deepStrictEqual([n.media.open, n.media.drafts, [...n.media.byName]], [2, 1, [[OVERVIEW, { open: 1, drafts: 1 }], [ACCOUNT, { open: 1, drafts: 0 }]]]);
  assert.strictEqual(r.kindsText(n), '2 comments on screenshots and videos (1 draft)', 'those on code are the bar\'s own');
  assert.strictEqual(r.kindsText(r.commentCounts([MEDIA_STATE.comments[1]])), '1 comment on screenshots and videos');
  assert.strictEqual(r.kindsText(r.commentCounts([])), '');
});

test('covers the comments on captures by a round of everything or of the screenshots and videos, never by a repo\'s', () => {
  const [m1, , , l1] = MEDIA_STATE.comments;
  assert.deepStrictEqual([null, { media: true }, { repos: [''] }, { repos: ['web'] }, { files: ['web/main.go'] }].map(sc => [r.covers(sc, m1, repoAt), r.covers(sc, l1, repoAt)]),
    [[true, true], [true, false], [false, false], [false, true], [false, true]]);
  assert.deepStrictEqual([r.namesFiles({ media: true }), r.namesFiles({ repos: [''] }), r.namesFiles(null)], [false, true, false]);
  assert.ok(r.sameScope({ media: true }, { media: true, repos: [] }) && !r.sameScope({ media: true }, null) && !r.sameScope({ media: true }, { repos: ['web'] }));
  assert.deepStrictEqual([r.scopeText({ media: true }), r.scopeText({ repos: ['web'], media: true })], ['the screenshots and videos', 'web and the screenshots and videos']);
  assert.deepStrictEqual(r.restAfter(MEDIA_STATE, { media: true }, GROUPS), [], 'a round of the captures leaves the code as it was');
});

test('plans a round of the screenshots and videos: the comments on captures, none on code', () => {
  const p = r.submitPlan(MEDIA_STATE, { scope: { media: true }, repoAt });
  assert.deepStrictEqual([p.verdict, p.open, p.drafts, p.files, p.media], ['changes', 2, 1, [], [{ name: ACCOUNT, open: 1, drafts: 0 }, { name: OVERVIEW, open: 1, drafts: 1 }]]);
  assert.deepStrictEqual([r.submitPlan(MEDIA_STATE, { scope: { repos: ['web'] }, repoAt })].map(x => [x.open, x.media]), [[1, []]]);
  assert.deepStrictEqual([r.submitPlan(MEDIA_STATE, { scope: { repos: [''] }, repoAt })].map(x => [x.open, x.media]), [[0, []]], 'no comment on a capture is the root repo\'s');
  assert.strictEqual(r.submitPlan(MEDIA_STATE, { repoAt }).media.length, 2, 'everything holds them');
  // a round of the captures not sent goes again while no capture has a draft; a draft on code is not theirs
  const sent = { ...MEDIA_STATE, comments: [MEDIA_STATE.comments[1], MEDIA_STATE.comments[3]], rounds: [{ n: 1, verdict: 'changes', scope: { media: true } }] };
  assert.deepStrictEqual(r.nextRound(sent, '', { media: true }, repoAt), { n: 1, again: true });
  assert.deepStrictEqual(r.nextRound(sent, '', null, repoAt), { n: 2, again: false });
  assert.deepStrictEqual(r.nextRound({ ...sent, comments: MEDIA_STATE.comments }, '', { media: true }, repoAt), { n: 2, again: false }, 'a draft on a capture');
  const root = { ...sent, comments: [MEDIA_STATE.comments[0]], rounds: [{ n: 1, verdict: 'changes', scope: { repos: [''] } }] };
  assert.deepStrictEqual(r.nextRound(root, '', { repos: [''] }, repoAt), { n: 1, again: true }, 'a draft on a capture is not the root repo\'s');
});

test('opens the same way from the Artifacts tool, the kinds with your feedback checked, Code offered unchecked', () => {
  const choices = r.scopeChoices(MEDIA_STATE, GROUPS);
  assert.deepStrictEqual([choices.all, choices.kinds.media, choices.repos], [{ open: 3, drafts: 2 }, { open: 2, drafts: 1, outdated: 0 }, [{ repo: 'web', open: 1, drafts: 1 }]]);
  assert.deepStrictEqual([...choices.avail], ['code', 'media'], 'the kinds holding something');
  const every = r.scopeStart(choices);
  assert.deepStrictEqual([[...every.kinds], every.code, r.scopeOf(every, { avail: choices.avail })], [['code', 'media'], 'all', null], 'a draft on code and captures: everything');
  assert.strictEqual(r.startVerdict(r.submitPlan(MEDIA_STATE, { repoAt }), every), 'changes');
  // the captures alone hold your feedback: Code is offered for its changed files, unchecked
  const captures = { ...MEDIA_STATE, comments: MEDIA_STATE.comments.filter(r.isMedia) }, only = r.scopeChoices(captures, GROUPS), choice = r.scopeStart(only);
  assert.deepStrictEqual([[...only.avail], [...choice.kinds], r.scopeOf(choice, { avail: only.avail })], [['code', 'media'], ['media'], { media: true }]);
  assert.deepStrictEqual(only.kinds.code, { open: 0, drafts: 0, outdated: 0, edited: 0, changed: 5, unseen: false });
  assert.strictEqual(r.leftOutText(only.kinds, choice, only.avail), '', 'nothing of yours left out');
  // checked off by the reviewer, the code's comments wait for a round of their own
  const noCode = { ...every, kinds: new Set(['media']) };
  assert.deepStrictEqual(r.scopeOf(noCode, { avail: choices.avail }), { media: true });
  assert.strictEqual(r.leftOutText(choices.kinds, noCode, choices.avail), 'Left out, for a round of their own: 1 comment on code.');
  // an approval covers its code part alone, the kinds kept for when it goes back to Request changes
  assert.strictEqual(r.scopeOnVerdict(choice, 'approve'), choice);
  assert.deepStrictEqual([r.scopeOf(choice, { verdict: 'approve' }), r.scopeOf({ ...choice, code: 'repo', repo: 'web' }, { verdict: 'approve' })], [null, { repos: ['web'] }]);
  assert.deepStrictEqual(r.scopeOf({ ...choice, kinds: new Set() }, { avail: only.avail }), {}, 'nothing checked: the dialog sends nothing');
});

test('says an approval of everything resolves the comments on captures too; a repo\'s, and its progress, leave them', () => {
  assert.strictEqual(r.approvalLines(MEDIA_STATE, { groups: GROUPS, repoAt })[0].text, '3 comments are still open, 2 on captures: approving resolves them.');
  const queued = { ...MEDIA_STATE, rounds: [...MEDIA_STATE.rounds, { n: 2, verdict: 'changes', queuedAt: at(5), scope: { media: true } }], comments: [{ ...MEDIA_STATE.comments[0], status: 'submitted', round: 2 }] };
  const lines = r.approvalLines(queued, { scope: { repos: ['web'] }, groups: GROUPS, repoAt }).map(x => x.text);
  assert.ok(lines.some(t => /Round 2 asks for changes here and is queued: the agent makes them first/.test(t)), `a round of the captures changes code web's approval commits: ${lines.join(' / ')}`);
  const rootLines = r.approvalLines(queued, { scope: { repos: [''] }, groups: GROUPS, repoAt }).map(x => x.text);
  assert.ok(rootLines.some(t => /Round 2 asks for changes here and is queued/.test(t)), `nor the root repo's: ${rootLines.join(' / ')}`);
  assert.deepStrictEqual(r.commentMarks(MEDIA_STATE.comments, 'web/main.go', []).map(m => [m.line, m.kind, m.comments.map(c => c.id)]), [[2, 'draft', ['l1']]]);
  const root = [{ repo: '', tracked: [{ path: '/ws/web/main.go', rel: 'web/main.go' }], deleted: [], untracked: [] }];
  assert.deepStrictEqual(Object.fromEntries(r.repoProgress(root, MEDIA_STATE.comments, [], new Set())), { '': { open: 1, drafts: 1, done: 0, total: 0 } }, 'a comment on a capture is no repo\'s');
});

test('words where a comment on a capture is: its spot in pixels, and its frame or time', () => {
  const box = { shape: 'box', x: 0.02711, y: 0.55785, w: 0.94277, h: 0.04654, width: 664, height: 1504 };
  assert.deepStrictEqual([r.mediaPlace({ media: box }), r.mediaPlace({ media: { ...box, time: 1.749 } })], ['Box 626×70', 'Box 626×70 · 0:01.7']);
  assert.strictEqual(r.mediaPlace({ media: { shape: 'point', x: 0.5, y: 0.5, frame: 37, time: 4.2, width: 100, height: 100 } }), 'Point · Frame 37 · 0:04.2');
  assert.deepStrictEqual([r.frameLabel({ frame: 0 }), r.frameLabel({}), r.frameLabel({ time: 0 })], ['Frame 0', '', '0:00.0']);
  assert.deepStrictEqual([0, 4.2, 4.25, 64.25, 600, -1].map(r.clockText), ['0:00.0', '0:04.2', '0:04.3', '1:04.3', '10:00.0', '0:00.0']);
});

test('passes over an agent\'s rounds, which neither cover nor approve files for the reviewer', () => {
  const agent = { n: 2, verdict: 'changes', delivered: 'typed', author: 'reviewer', comments: ['x'] };
  const st = { key: 'PROJ-1003', round: 3, comments: [], edited: [], rounds: [{ n: 1, verdict: 'changes', delivered: 'typed', scope: { repos: ['web'] } }, agent] };
  assert.deepStrictEqual(r.restAfter(st, { repos: ['worker'] }, GROUPS), [], 'web is still under review since round 1');
  const scoped = { ...st, rounds: [st.rounds[0], { ...agent, scope: { repos: ['worker'] } }] };
  assert.deepStrictEqual(r.restAfter(scoped, { files: ['web/main.go'] }, GROUPS), [{ repo: 'worker', files: 2 }], 'an agent\'s scope covers none of the reviewer\'s files');
  const approvals = { ...st, rounds: [{ n: 1, verdict: 'approved', delivered: 'typed', scope: { repos: ['worker'] } }, agent] };
  assert.strictEqual(r.approvalLines(approvals, { scope: { repos: ['web'] }, groups: GROUPS, repoAt })[1].text, NOTHING_LEFT, 'worker was approved before the agent\'s round');
});
