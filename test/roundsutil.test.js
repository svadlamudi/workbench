// Tests for web/roundsutil.js, the pure helpers of the review's rounds: the Rounds tab's cards, newest
// first, with their comments as they stand now, the drafts of the round being written, the head's sum,
// the changes after a round as totals; and a diff of two rounds: the rounds offered and picked, its
// files as the Changes view's, and the comments placed on its sides. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/roundsutil.js');

const line = (id, extra = {}) => ({ id, file: 'api/main.go', side: 'new', start: 4, end: 4, body: `comment ${id}`, status: 'submitted', round: 1, ...extra });
const STATE = {
  workspace: '/ws/DEMO-7', key: 'DEMO-7', round: 4,
  comments: [
    line('a', { status: 'resolved' }),
    line('b', { start: 9, end: 12, round: 2 }),
    { id: 'c', kind: 'doc', doc: { role: 'plan', name: 'DEMO-7-plan.md', heading: 'Approach' }, start: 3, end: 3, body: 'Why?', status: 'outdated', round: 2 },
    line('d', { status: 'draft', round: 0, author: 'reviewer' }),
  ],
  rounds: [
    { n: 1, verdict: 'changes', submitted: '2026-11-10T10:00:00Z', summary: 'First pass.', comments: ['a', 'gone'], feedback: '/docs/DEMO-7-feedback-1.md', delivered: 'typed', deliveredAt: '2026-11-10T10:00:05Z', snapshots: { api: 'abc' } },
    { n: 2, verdict: 'changes', author: 'reviewer', submitted: '2026-11-11T10:00:00Z', comments: ['b', 'c'], queuedAt: '2026-11-11T10:00:01Z', lastError: 'claude is busy' },
    { n: 3, verdict: 'approved', submitted: '2026-11-12T10:00:00Z', comments: [], scope: { repos: ['api'] } },
  ],
};

test('the rounds come newest first, each with its kind, how it went and what it covered', () => {
  const m = u.model(STATE);
  assert.deepStrictEqual(m.rounds.map(r => [r.n, r.kind, r.label, r.state.id]), [
    [3, 'approved', 'Approved', 'unsent'],
    [2, 'agent', 'Changes requested', 'queued'],
    [1, 'changes', 'Changes requested', 'sent'],
  ]);
  const [three, two, one] = m.rounds;
  assert.strictEqual(one.state.text, 'Typed into the session');
  assert.strictEqual(one.state.at, Date.parse('2026-11-10T10:00:05Z'));
  assert.strictEqual(two.state.error, 'claude is busy');
  assert.strictEqual(two.by, 'reviewer · agent');
  assert.match(three.covers, /api/);
  assert.ok(one.snapshots && !two.snapshots, 'a round taken before snapshots has none');
  assert.strictEqual(one.feedback, '/docs/DEMO-7-feedback-1.md');
});

test('an approval outside a ticket goes to no agent: it is recorded', () => {
  const m = u.model({ ...STATE, key: '' });
  assert.strictEqual(m.rounds[0].state.id, 'recorded');
});

test('a round lists the comments it sent as they stand now, and counts those no longer kept', () => {
  const m = u.model(STATE), one = m.rounds[2], two = m.rounds[1];
  assert.deepStrictEqual(one.comments.map(c => [c.id, c.statusLabel, c.where]), [['a', 'Resolved', 'api/main.go:L4']]);
  assert.strictEqual(one.missing, 1);
  assert.deepStrictEqual(two.comments.map(c => [c.id, c.statusLabel, c.where, c.kind]), [
    ['b', 'Open', 'api/main.go:L9–12', 'code'],
    ['c', 'Outdated', 'the plan · L3 · Approach', 'plan'],
  ]);
});

test('the drafts of the round being written, and the head sums the review up', () => {
  const m = u.model(STATE);
  assert.strictEqual(m.next, 4);
  assert.deepStrictEqual(m.drafts.map(c => [c.id, c.statusLabel, c.author]), [['d', 'Draft', 'reviewer · agent']]);
  assert.strictEqual(u.headText(m), '3 rounds · 1 open · 1 draft');
  assert.strictEqual(u.headText(u.model({ comments: [], rounds: [] })), 'No rounds yet');
});

test('the tab is offered for a review with rounds or comments', () => {
  assert.ok(u.offered(STATE));
  assert.ok(u.offered({ rounds: [], comments: [line('x')] }));
  assert.ok(!u.offered({ rounds: [], comments: [] }));
  assert.ok(!u.offered(null));
  assert.strictEqual(u.stripTitle(STATE), 'Rounds: 3 (Alt+6)');
  assert.strictEqual(u.stripTitle(null), 'Rounds (Alt+6)');
});

test('a round of PR feedback counts its GitHub items', () => {
  const m = u.model({ key: 'DEMO-7', comments: [], rounds: [{ n: 1, verdict: 'changes', comments: [], prFeedback: ['t1', 't2'], delivered: 'resumed' }] });
  assert.deepStrictEqual([m.rounds[0].kind, m.rounds[0].label, m.rounds[0].github, m.rounds[0].state.text], ['github', 'PR feedback', 2, 'Resumed the session']);
});

test('the changes after a round sum up over its repos, up to a round or to now', () => {
  const ch = { round: 1, to: 2, repos: [
    { repo: 'api', files: [{ path: 'a.go', adds: 3, dels: 1 }, { path: 'b.go', adds: 0, dels: 4 }] },
    { repo: 'web', files: [], error: 'the round\'s snapshot is gone from the repo', cut: true },
  ] };
  const t = u.changesTotals(ch);
  assert.deepStrictEqual(t, { files: 2, adds: 3, dels: 5, to: 2, errors: ['web: the round\'s snapshot is gone from the repo'], cut: true });
  assert.strictEqual(u.changesText(t), '2 files · +3 −5, up to round 2');
  assert.strictEqual(u.changesText(u.changesTotals({ to: 0, repos: [{ repo: '', files: [{ path: 'x', adds: 1, dels: 0 }] }] })), '1 file · +1 −0, up to now');
  assert.strictEqual(u.changesText(u.changesTotals({ to: 0, repos: [] })), 'No changes since');
  assert.strictEqual(u.changesText(u.changesTotals({ to: 3, repos: [] })), 'No changes up to round 3');
  assert.match(u.changesTitle(1, 0), /work tree now/);
});

const SNAPS = {
  key: 'DEMO-7', comments: [],
  rounds: [
    { n: 1, verdict: 'changes', comments: [] },
    { n: 2, verdict: 'changes', comments: [], snapshots: { api: 'b' } },
    { n: 3, verdict: 'changes', comments: [], prFeedback: ['x'] },
    { n: 4, verdict: 'changes', comments: [], snapshots: { api: 'd' } },
  ],
};

test('a diff of rounds offers the rounds with snapshots: now, then each round since the one before', () => {
  assert.deepStrictEqual(u.snapRounds(SNAPS).map(r => r.n), [2, 4]);
  assert.deepStrictEqual(u.toItems(SNAPS), [{ to: 0, label: 'Now', sub: 'since round 4' }, { to: 4, label: 'Round 4', sub: 'since round 2' }, { to: 2, label: 'Round 2', sub: 'since the base' }]);
  assert.deepStrictEqual(u.toItems({ rounds: [{ n: 1 }] }), [], 'no snapshot, no picker');
  assert.deepStrictEqual([u.defaultFrom(SNAPS, 4), u.defaultFrom(SNAPS, 2), u.defaultFrom(SNAPS, 0)], [2, 0, 4]);
  assert.deepStrictEqual(u.fromItems(SNAPS, 4), [{ from: 2, label: 'Round 2' }, { from: 0, label: 'Base' }]);
  assert.deepStrictEqual(u.fromItems(SNAPS, 0).map(i => i.from), [4, 2, 0]);
});

test('a diff of rounds picked holds while its rounds have snapshots', () => {
  assert.deepStrictEqual(u.validSel(SNAPS, { from: 2, to: 4 }), { from: 2, to: 4 });
  assert.deepStrictEqual(u.validSel(SNAPS, { from: 4, to: 0 }), { from: 4, to: 0 });
  assert.deepStrictEqual(u.validSel(SNAPS, { from: 0, to: 2 }), { from: 0, to: 2 });
  for (const bad of [{ from: 1, to: 4 }, { from: 2, to: 3 }, { from: 4, to: 2 }, { from: 0, to: 0 }, { from: 2 }, null]) assert.strictEqual(u.validSel(SNAPS, bad), null, JSON.stringify(bad));
  assert.deepStrictEqual([u.selText({ from: 2, to: 4 }), u.selText({ from: 4, to: 0 }), u.selText({ from: 0, to: 2 })], ['Round 4 vs round 2', 'Now vs round 4', 'Round 2 vs the base']);
});

test('the files of a diff of rounds read as GET /api/changes answers, deleted ones apart', () => {
  const data = { from: 2, to: 4, repos: [{ repo: 'api', files: [{ path: 'a.go', rel: 'api/a.go', status: 'M' }, { path: 'b.go', rel: 'api/b.go', status: 'D' }, { path: 'c.go', rel: 'api/c.go', status: 'A' }] }] };
  assert.deepStrictEqual(u.asChanges(data, '/ws/DEMO-7'), {
    files: [{ path: '/ws/DEMO-7/api/a.go', rel: 'api/a.go', repo: 'api', status: 'M', changes: [] }, { path: '/ws/DEMO-7/api/c.go', rel: 'api/c.go', repo: 'api', status: 'A', changes: [] }],
    deleted: [{ path: '/ws/DEMO-7/api/b.go', rel: 'api/b.go', repo: 'api' }],
    repos: [{ path: 'api' }],
  });
});

test('a comment goes where its anchor is in a version, nearest its own lines', () => {
  const lines = ['a', 'loop()', 'b', 'loop()', 'c'];
  assert.deepStrictEqual(u.placeAnchor(lines, { anchor: 'loop()', start: 5, end: 5 }), { start: 4, end: 4 });
  assert.deepStrictEqual(u.placeAnchor(lines, { anchor: 'loop()', start: 1, end: 1 }), { start: 2, end: 2 });
  assert.deepStrictEqual(u.placeAnchor(lines, { anchor: 'b\nloop()', start: 9, end: 10 }), { start: 3, end: 4 });
  assert.strictEqual(u.placeAnchor(lines, { anchor: 'gone()', start: 2, end: 2 }), null);
  assert.deepStrictEqual(u.placeAnchor(lines, { anchor: '', start: 2, end: 3 }), { start: 2, end: 3 });
});

test('a diff of rounds shows the older round\'s comments on the left and the newer\'s on the right', () => {
  const c = (id, round, anchor, extra = {}) => ({ id, file: 'api/a.go', side: 'new', start: 1, end: 1, anchor, round, status: 'submitted', created: id, ...extra });
  const comments = [c('old', 2, 'x := 1'), c('new', 4, 'y := 2'), c('lost', 4, 'zzz'), c('draft', 0, 'q', { status: 'draft', start: 3, end: 3 }), c('other', 4, 'y := 2', { file: 'api/b.go' })];
  const left = ['x := 1'], right = ['a', 'y := 2'];
  const two = u.roundThreads(comments, 'api/a.go', { from: 2, to: 4 }, left, right);
  assert.deepStrictEqual(two.threads.map(t => [t.side, t.end, t.comments.map(x => x.id)]), [['old', 1, ['old']], ['new', 2, ['new']]]);
  assert.strictEqual(two.unplaced, 1);
  assert.deepStrictEqual([two.threads[1].comments[0].start, two.threads[1].comments[0].end], [2, 2], 'a comment placed says the lines it is on there');
  const now = u.roundThreads(comments, 'api/a.go', { from: 2, to: 0 }, left, right);
  assert.deepStrictEqual(now.threads.map(t => [t.side, t.end, t.comments.map(x => x.id)]), [['old', 1, ['old']], ['new', 1, ['lost', 'new']], ['new', 3, ['draft']]],
    'up to now the right side shows the open comments at their lines, those of the older round aside');
});

test('the page loads the tab after reviewutil and with its pane, button and styles', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  assert.match(html, /<div class="rp-body hidden" id="rpRounds" data-rp-pane="rounds" tabindex="-1"><\/div>/);
  assert.match(html, /<button class="hidden" data-rtool="rounds" title="Rounds \(Alt\+6\)">/);
  assert.match(html, /href="rounds\.css"/);
  assert.ok(html.indexOf('src="roundsutil.js"') > html.indexOf('src="reviewutil.js"') && html.indexOf('src="rounds.js"') > html.indexOf('src="roundsutil.js"'));
  assert.ok(html.indexOf('src="rounds.js"') > html.indexOf('src="changes.js"'), 'after the review bar it opens from');
  assert.ok(html.indexOf('src="roundsutil.js"') < html.indexOf('src="changes.js"'), 'before the Changes view, whose round picker takes it');
});

test('a round carries what came of it once the agent that took it recorded it', () => {
  const st = { ...STATE, rounds: [{ ...STATE.rounds[0], outcome: { text: '  - main.go:4: fixed.\n', at: '2026-11-10T11:00:00Z' } }, STATE.rounds[1]] };
  const [two, one] = u.model(st).rounds;
  assert.deepStrictEqual(one.outcome, { text: '- main.go:4: fixed.', at: Date.parse('2026-11-10T11:00:00Z') });
  assert.strictEqual(two.outcome, null);
  assert.strictEqual(u.outcomeOf({ outcome: { text: ' \n' } }), null, 'a blank outcome is none');
  assert.deepStrictEqual(u.outcomeOf({ outcome: { text: 'Done.' } }), { text: 'Done.', at: 0 });
});
