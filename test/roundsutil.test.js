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

test('a round of PR feedback counts its GitHub items, and one the watch sent says it went on its own', () => {
  const cases = [
    ['sent by you', {}, 'PR feedback'],
    ['A-04: queued by the watch', { auto: true }, 'PR feedback · sent automatically'],
  ];
  for (const [name, extra, label] of cases) {
    const m = u.model({ key: 'DEMO-7', comments: [], rounds: [{ n: 1, verdict: 'changes', comments: [], prFeedback: ['t1', 't2'], delivered: 'resumed', ...extra }] });
    assert.deepStrictEqual([m.rounds[0].kind, m.rounds[0].label, m.rounds[0].github, m.rounds[0].state.text], ['github', label, 2, 'Resumed the session'], name);
  }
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
  // the base branch merged in between is said once, with what is left out (A2-L18)
  const merged = u.changesTotals({ to: 0, repos: [{ repo: 'api', files: [{ path: 'x', adds: 1, dels: 0 }], merged: { base: 'origin/main', files: 600, commits: 40 } }, { repo: 'web', files: [], merged: { base: 'origin/main', files: 33, commits: 2 } }] });
  assert.deepStrictEqual([merged.files, merged.merged], [1, { base: 'origin/main', files: 633, commits: 42 }]);
  assert.strictEqual(u.mergedText(merged), 'origin/main was merged in between · 633 files not shown');
  assert.strictEqual(u.mergedText(u.changesTotals({ to: 0, repos: [] })), '');
  assert.strictEqual(u.mergedText(u.changesTotals({ to: 0, repos: [{ files: [], merged: { base: 'origin/main', mixed: true } }] })), 'origin/main came in between: 0 files differ, its own among them.');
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

test('evidenceOf: what the agent did with each comment of the newest round, verified apart from declined', () => {
  const c = (id, extra) => ({ id, file: 'api/a.go', start: 1, end: 1, body: `about ${id}`, status: 'resolved', round: 3, ...extra });
  const st = {
    comments: [
      c('x', { triage: 'you', resolution: { did: 'Reads failed', evidence: ['TestRefusal', 'qa-11 capture'], verified: true } }),
      c('y', { triage: 'agent', resolution: { did: 'Seed row added', evidence: [] } }),
      c('z', { resolution: { did: 'Pre-existing', declined: true } }),
      c('w', { status: 'submitted' }),
    ],
    rounds: [{ n: 2, verdict: 'changes', comments: [] }, { n: 3, verdict: 'changes', delivered: 'typed', comments: ['x', 'y', 'z', 'w'], feedback: '/d/f-3.md' }],
  };
  const ev = u.evidenceOf(st);
  assert.deepStrictEqual(ev.rows.map(r => [r.id, r.tag, r.did, r.evidence, r.verified, r.reopen]), [
    ['x', 'Decision', 'Reads failed', ['TestRefusal', 'qa-11 capture'], true, true],
    ['y', 'For the agent', 'Seed row added', [], false, true],
    ['w', 'For the agent', '', [], false, false],
  ]);
  assert.deepStrictEqual([ev.n, ev.fixed, ev.verified, ev.declined, ev.open, ev.declinedRows.map(r => r.id)], [3, 2, 1, 1, 1, ['z']]);
  assert.deepStrictEqual(u.evidenceChips(ev), ['2 fixed', '1 declined as follow-up', '1 not answered yet']);
  assert.strictEqual(u.evidenceOf({ comments: [], rounds: [] }), null);
});

// ---- the Rounds pane's bars (D42)

const NOW = Date.parse('2026-01-10T12:00:00Z'), ago = m => new Date(NOW - m * 60e3).toISOString();
const BARS = {
  comments: [
    { id: 'a', status: 'resolved', round: 1, resolution: { did: 'fixed it' } }, { id: 'b', status: 'resolved', round: 1, resolution: { did: 'no', declined: true } },
    { id: 'c', status: 'submitted', round: 1, resolution: { did: 'why?' } }, { id: 'd', status: 'submitted', round: 1 },
    { id: 'e', status: 'submitted', round: 2 }, { id: 'f', status: 'submitted', round: 2 }, { id: 'g', status: 'draft' },
  ],
  rounds: [
    { n: 1, verdict: 'request_changes', submitted: ago(120), delivered: 'typed', deliveredAt: ago(120), comments: ['a', 'b', 'c', 'd'], snapshots: { api: 'x' },
      outcome: { text: '## Done\nfixed one', at: ago(90), results: [{ name: 'go test', state: 'fail', summary: '1 failed', output: 'boom' }, { name: 'QA', kind: 'qa', state: 'pass' }] } },
    { n: 2, verdict: 'request_changes', submitted: ago(10), delivered: 'typed', deliveredAt: ago(10), comments: ['e', 'f'] },
  ],
};
const DIFFS = { 1: { adds: 30, dels: 10, files: 3 }, 2: { adds: 5, dels: 0, files: 1 } };

test('a round is what came of its comments, the time it took and the checks it recorded', () => {
  const [two, one] = u.roundStats(BARS, { now: NOW });
  assert.deepStrictEqual([one.id, one.title, one.state, one.failed, one.total, one.took, one.snapshots, one.resultsRecorded, one.fail.name],
    ['1', 'Round 1', 'fail', true, 4, '30m', true, true, 'go test']);
  assert.deepStrictEqual(one.parts, [['ok', 1, 'fixed'], ['rp', 1, 'answered'], ['skp', 1, 'skipped'], ['open', 1, 'open']]);
  assert.deepStrictEqual(one.labels, [['ok', 1, 'fixed'], ['skp', 1, 'skipped'], ['open', 1, 'open'], ['rp', 1, 'answered']], 'the legend partitions the round: a replied comment is said once, its counts add up (Z6-17)');
  const aged = { ...BARS, comments: BARS.comments.concat([{ id: 'h', status: 'outdated', round: 1 }, { id: 'i', status: 'outdated', round: 1, resolution: { did: 'moved' } }]), rounds: [{ ...BARS.rounds[0], comments: ['a', 'b', 'c', 'd', 'h', 'i'] }] };
  const old = u.roundStats(aged, { now: NOW })[0];
  assert.deepStrictEqual(old.labels.slice(-3), [['open', 1, 'open'], ['rp', 1, 'answered'], ['open', 2, 'outdated']], 'the outdated are said apart, answered or not');
  assert.deepStrictEqual([one.labels.reduce((n, p) => n + p[1], 0), old.labels.reduce((n, p) => n + p[1], 0)], [one.total, old.total], 'the legend\'s counts add up to the comments the round sent (Z6-17)');
  assert.deepStrictEqual([old.parts.reduce((n, p) => n + p[1], 0), old.total], [6, 6], 'the bar keeps one segment a comment');
  assert.deepStrictEqual(one.results.map(r => [r.name, r.kind, r.st]), [['go test', 'test', 'fail'], ['QA', 'qa', 'ok']]);
  assert.deepStrictEqual([two.state, two.live, two.parts, two.took, two.resultsRecorded, two.snapshots, two.results], ['run', true, [['run', 2, 'working']], '10m so far', false, false, []],
    'a round with the agent is live; what it did not record is not recorded, not empty');
  assert.deepStrictEqual([u.durText(45e3), u.durText(14 * 60e3), u.durText(3 * 3600e3 + 5 * 60e3)], ['45s', '14m', '3h']);
  assert.deepStrictEqual(BARS.comments.slice(0, 4).map(u.outcomeKind), ['ok', 'skp', 'rp', 'open']);
});

test('the bars share one scale: the round with the most comments, the largest change', () => {
  const stats = u.roundStats(BARS, { now: NOW });
  assert.deepStrictEqual(u.scaleOf(stats, DIFFS), { n: 4, diff: 40 });
  assert.deepStrictEqual(u.scaleOf(stats, {}), { n: 4, diff: 1 }, 'no change read yet: the scale never divides by nothing');
});

test('the convergence head: a column per round oldest first, and how the review is going', () => {
  const stats = u.roundStats(BARS, { now: NOW });
  assert.deepStrictEqual(u.convOf(stats), { cols: [{ id: '1', label: 'R1', n: 4, live: false, st: 'fail' }, { id: '2', label: 'R2', n: 2, live: true, st: 'run' }], text: '4 → 2 comments', word: 'stalled: a check is failing' });
  const passing = { ...BARS, rounds: [{ ...BARS.rounds[0], outcome: { text: 'ok', at: ago(90) } }, BARS.rounds[1]] };
  assert.strictEqual(u.convOf(u.roundStats(passing, { now: NOW })).word, 'in progress', 'a live round is still going');
  assert.deepStrictEqual(u.sinceOf(stats, '2', DIFFS), { first: false, prev: 'Round 1', from: 4, to: 2, diffFrom: '+30 −10', diffTo: '+5 −0' });
  assert.deepStrictEqual(u.sinceOf(stats, '1', DIFFS), { first: true });
  assert.deepStrictEqual(u.sinceOf(stats, '2', { 1: { adds: 0, dels: 0 }, 2: { adds: 0, dels: 0 } }), { first: false, prev: 'Round 1', from: 4, to: 2, diffFrom: '', diffTo: '' }, 'a change of no lines is not a pair to print');
});

test('the review is stalled only while its newest finished round has a failing check', () => {
  const stat = (n, o = {}) => ({ id: String(n), short: `R${n}`, total: 5 - n, live: false, queued: false, failed: false, ...o });
  const word = stats => u.convOf(stats.slice().reverse()).word;
  assert.strictEqual(word([stat(1, { failed: true }), stat(2), stat(3)]), 'converging', 'a failure later rounds passed is history');
  assert.strictEqual(word([stat(1), stat(2, { failed: true })]), 'stalled: a check is failing');
  assert.strictEqual(word([stat(1), stat(2, { failed: true }), stat(3, { live: true })]), 'stalled: a check is failing', 'the round in progress has not passed it yet');
  assert.strictEqual(word([stat(1, { failed: true }), stat(2), stat(3, { live: true })]), 'in progress');
});

test('a round\'s detail opens on its note, a failed one on its checks with the failing output open', () => {
  const [two, one] = u.roundStats(BARS, { now: NOW });
  assert.deepStrictEqual([u.firstView(one), u.firstView(two), u.firstView({ review: true }), u.firstView({ review: true, failed: true })], ['checks', 'note', 'comments', 'comments']);
  assert.deepStrictEqual([u.sideView(one, 'note'), u.sideView(two, 'note'), u.sideView(two, 'changes')], ['checks', 'comments', 'changes'], 'split, the note has its own column: the side shows another view');
  assert.deepStrictEqual([u.openResult(one), u.openResult(two)], ['0', '']);
});

test('the collapsed line: the newest round and how far it is, or the check that failed', () => {
  const stats = u.roundStats(BARS, { now: NOW });
  assert.strictEqual(u.collapsedLine(stats), 'Round 2 · 0 of 2 fixed');
  assert.strictEqual(u.collapsedLine(stats.slice(1)), 'Round 1 · go test failed');
  assert.strictEqual(u.collapsedLine([]), '');
  assert.ok(u.collapsedLine([{ ...stats[1], fail: { name: 'a very long check name indeed' } }]).length <= 24);
});

test('a round\'s stat follows its one state: the agent\'s, a Send just clicked, a round taken while queued', () => {
  const live = u.roundStats(BARS, { now: NOW, agent: 'work' })[0];
  assert.deepStrictEqual([live.phase.id, live.state, live.live, live.took, live.tookText], ['working', 'run', true, '10m so far', '10m so far']);
  const dead = u.roundStats(BARS, { now: NOW, agent: 'stopped' })[0];
  assert.deepStrictEqual([dead.phase.id, dead.state, dead.live, dead.stopped, dead.took, dead.parts], ['stopped', 'fail', false, true, '', [['open', 2, 'open']]], 'a dead session: no "working", no ticking clock');
  assert.strictEqual(u.collapsedLine([dead]), 'Round 2 · agent stopped');
  assert.strictEqual(u.convOf(u.roundStats({ ...BARS, rounds: [BARS.rounds[1]] }, { now: NOW, agent: 'stopped' })).word, 'agent stopped');
  const back = u.roundStats(BARS, { now: NOW, agent: 'idle' })[0];
  assert.deepStrictEqual([back.phase.id, back.state, back.live], ['answered', 'you', false], 'the ticket is back with you: answered, as the chip says');
  const finished = u.roundStats(BARS, { now: NOW })[1];
  assert.deepStrictEqual([finished.took, finished.tookText], ['30m', 'took 30m'], 'a span of time says what it is');
  // an agent's own round, queued while it worked, then answered: the server marks it taken
  const taken = { ...BARS, rounds: [{ n: 1, verdict: 'request_changes', author: 'reviewer', submitted: ago(120), delivered: 'taken', deliveredAt: ago(90), comments: ['a', 'b', 'c', 'd'], outcome: { text: 'Fixed.', commits: '1a2b3c4..5d6e7f8', at: ago(90) } },
    { n: 2, verdict: 'request_changes', author: 'reviewer', submitted: ago(10), queuedAt: ago(10), comments: ['e', 'f'] }] };
  const [q, t] = u.roundStats(taken, { now: NOW, agent: 'work' });
  assert.deepStrictEqual([t.phase.id, t.queued, t.tookText, u.stateOf(t.round, true).text], ['answered', false, 'took 30m', 'The agent took it itself'], 'a round that produced commits is never queued');
  assert.deepStrictEqual([q.phase.id, q.queued, q.took, q.parts], ['queued', true, '', [['wait', 2, 'queued']]], 'queued only the one not yet delivered');
  const sending = u.roundStats(taken, { now: NOW, sending: 2 })[0];
  assert.deepStrictEqual([sending.phase.id, sending.live, sending.queued, sending.state], ['sending', true, false, 'run'], 'Send now clicked: sending, until the server answers');
});

test('while the next round is being sent, the round before it is not the one the agent works on', () => {
  const U = require('../web/roundsutil.js').roundsutil || require('../web/roundsutil.js');
  const st = { round: 2, comments: [{ id: 'a', status: 'submitted', round: 1 }], rounds: [{ n: 1, verdict: 'changes', comments: ['a'], delivered: 'typed', deliveredAt: '2026-01-01T00:00:00Z', submitted: '2026-01-01T00:00:00Z' }] };
  assert.equal(U.roundStats(st, { agent: 'work' })[0].phase.id, 'working');
  assert.equal(U.roundStats(st, { agent: 'work', sending: 2 })[0].phase.id, 'answered');
});

test('41 rounds: the counts are a capped tooltip, the one-line visual keeps the newest columns (A2-L17)', () => {
  const U = require('../web/roundsutil.js');
  const ns = Array.from({ length: 41 }, (_, i) => 14 + (i % 5));
  assert.strictEqual(U.seqText(ns), `14 → … → ${ns.slice(-5).join(' → ')}`);
  assert.strictEqual(U.seqText([8, 5, 2]), '8 → 5 → 2');
  const stats = ns.map((n, i) => ({ id: String(i + 1), short: `R${i + 1}`, total: n })).reverse();
  const c = U.convOf(stats);
  assert.ok(c.text.length < 60 && c.text.endsWith(' comments'), c.text);
  assert.deepStrictEqual([c.cols.length, U.recentCols(c.cols).length, U.recentCols(c.cols).pop().label], [41, 8, 'R41']);
});

test('a check still running on a round that ended is not finished, in grey; a chip clips a shell line (A2-L06, L08)', () => {
  const U = require('../web/roundsutil.js');
  const round = (outcome) => ({ n: 1, delivered: true, deliveredAt: '2026-12-01T10:00:00Z', comments: [], outcome });
  const results = [{ name: 'go test ./...', state: 'pass' }, { name: 'vitest', state: 'run' }];
  const ended = U.roundStat(round({ text: 'done', at: '2026-12-01T10:20:00Z', results }), new Map());
  assert.deepStrictEqual(ended.results.map(x => [x.state, x.st, x.summary]), [['pass', 'ok', ''], ['unfinished', 'none', 'not finished']]);
  assert.strictEqual(U.chipName('cd web && npm run test -- --run src/invoices'), 'cd web && npm run…');
  assert.strictEqual(U.chipName('vitest'), 'vitest');
});

test('the convergence fits its pane: the first round, a gap, the newest; the reading keeps its room (N-P2, A2-06)', () => {
  const U = require('../web/roundsutil.js');
  const cols = Array.from({ length: 41 }, (_, i) => ({ id: String(i + 1), label: `R${i + 1}`, n: 14 - (i % 5) }));
  assert.deepStrictEqual([U.fitCount(482), U.fitCount(380), U.fitCount(120), U.fitCount(2560, { pitch: 29, reserve: 150, pad: 32 }) >= 41], [12, 9, 3, true]);
  const at482 = U.fitCols(cols, U.fitCount(482));
  assert.deepStrictEqual([at482.length, at482[0].label, at482[1].label, at482[1].gap, at482[1].from, at482[1].to, at482[1].count, at482[2].label, at482[at482.length - 1].label], [12, 'R1', '…', true, 'R2', 'R31', 30, 'R32', 'R41']);
  const at3 = U.fitCols(cols, 3);
  assert.deepStrictEqual(at3.map(c => c.label), ['R1', '…', 'R41']);
  assert.strictEqual(U.fitCols(cols, 41).length, 41);
  assert.deepStrictEqual(U.fitCols(cols.slice(0, 5), 9).map(c => c.label), ['R1', 'R2', 'R3', 'R4', 'R5']);
  assert.ok(!U.fitCols(cols, 60).some(c => c.gap));
});

test('a round is dated by its send, the moment Comments says too; a queued one by its queueing (N-P8)', () => {
  const U = require('../web/roundsutil.js');
  const sent = U.roundStat({ n: 1, submitted: '2026-12-01T09:23:00Z', delivered: true, deliveredAt: '2026-12-02T10:14:00Z', comments: [] }, new Map());
  const queued = U.roundStat({ n: 2, submitted: '2026-12-01T09:23:00Z', queuedAt: '2026-12-01T09:30:00Z', comments: [] }, new Map());
  const written = U.roundStat({ n: 3, submitted: '2026-12-01T09:23:00Z', comments: [] }, new Map());
  assert.deepStrictEqual([sent.when, queued.when, written.when], [Date.parse('2026-12-02T10:14:00Z'), Date.parse('2026-12-01T09:30:00Z'), Date.parse('2026-12-01T09:23:00Z')]);
});

test('a live round counts whole minutes, as the age beside it does', () => {
  const sent = new Date(NOW - 7.6 * 60e3).toISOString();
  const st = { comments: [{ id: 'a', status: 'submitted' }], rounds: [{ n: 1, verdict: 'changes', submitted: sent, delivered: 'typed', deliveredAt: sent, comments: ['a'] }] };
  assert.strictEqual(u.roundStats(st, { now: NOW, agent: 'work' })[0].took, '7m so far');
});

test('a round of words alone is not done, nor approved, the moment it is sent', () => {
  const at = m => new Date(NOW - m * 60e3).toISOString();
  const first = { n: 1, verdict: 'changes', submitted: at(90), delivered: 'typed', deliveredAt: at(90), comments: ['a'], outcome: { text: 'ok', at: at(60) } };
  const words = { n: 2, verdict: 'changes', submitted: at(1), delivered: 'typed', deliveredAt: at(1), comments: [], feedback: 'One more pass on the names' };
  const st = { comments: [{ id: 'a', status: 'resolved' }], rounds: [first, words] };
  const cases = [['work', 'working', 'run', 'in progress'], ['stopped', 'stopped', 'fail', 'agent stopped'], ['idle', 'answered', 'you', 'converging']];
  for (const [agent, phase, state, word] of cases) {
    const stats = u.roundStats(st, { now: NOW, agent });
    assert.deepStrictEqual([stats[0].phase.id, stats[0].state, u.convOf(stats).word], [phase, state, word], agent);
  }
  const answered = u.roundStats({ ...st, rounds: [first, { ...words, outcome: { text: 'Renamed', at: at(0) } }] }, { now: NOW, agent: 'idle' });
  assert.deepStrictEqual([answered[0].phase.id, u.convOf(answered).word], ['done', 'converging'], 'answered with nothing open: done, and still no approval');
  const approved = u.roundStats({ ...st, rounds: [first, { n: 2, verdict: 'approved', submitted: at(1), comments: [] }] }, { now: NOW });
  assert.strictEqual(u.convOf(approved).word, 'approved');
});

test('noneText: a PR feedback round says what it sent from GitHub, never "no comments"; an approval and a bare round say theirs', () => {
  const st = { comments: [], rounds: [{ n: 1, verdict: 'changes', comments: [], prFeedback: ['r1'], delivered: 'typed', deliveredAt: '2026-01-02T10:00:00Z' }, { n: 2, verdict: 'approved', comments: [] }, { n: 3, verdict: 'changes', comments: [], delivered: 'typed' }] };
  const stats = u.roundStats(st).reverse();
  assert.deepStrictEqual(stats.map(s => [s.kind, s.total, s.github, u.noneText(s)]), [['github', 0, 1, '1 sent from GitHub'], ['approved', 0, 0, 'approved, no comments'], [stats[2].kind, 0, 0, 'no comments']]);
});

test('draftingText counts what Send carries', () => {
  const cases = [[[9, { going: 20, out: 1 }], 'Drafting round 9 · 20 going · 1 left out'], [[9, { going: 21, out: 0 }], 'Drafting round 9 · 21 drafts'], [[3, { going: 1, out: 0 }], 'Drafting round 3 · 1 draft'],
    // A2-17: the open comments going again are said, so the line adds up to the header's Send count
    [[2, { going: 6, out: 1, again: 5 }], 'Drafting round 2 · 6 drafts + 5 open from earlier rounds · 1 left out'], [[2, { going: 1, out: 0, again: 1 }], 'Drafting round 2 · 1 draft + 1 open from earlier rounds']];
  for (const [args, want] of cases) assert.strictEqual(u.draftingText(...args), want);
});

test('a mixed round is not sized', () => {
  const t = u.changesTotals({ to: 0, repos: [{ repo: 'api', merged: { base: 'origin/main', mixed: true }, files: [{ adds: 5, dels: 1 }, { adds: 2, dels: 0 }] }] });
  assert.deepStrictEqual([u.isMixed(t), u.unsizedText(t), u.mergedText(t), u.unsizedTip(t, 41)],
    [true, 'not sized · origin/main came in', 'origin/main came in between: 2 files differ, its own among them.', '2 files differ between round 41 and now, origin/main\'s among them: they could not be told apart from the ticket\'s']);
  const plain = u.changesTotals({ to: 0, repos: [{ repo: 'api', merged: { base: 'origin/main', files: 6, commits: 2 }, files: [{ adds: 1, dels: 0 }] }] });
  assert.deepStrictEqual([u.isMixed(plain), u.mergedText(plain)], [false, 'origin/main was merged in between · 6 files not shown']);
});

// ---- a review space's reviews as rounds (reviewRounds)

const API = 'https://github.com/acme/api/pull/308', WEB = 'https://github.com/acme/web/pull/44';
const T0 = Date.parse('2026-12-18T09:00:00Z'), iso = ms => new Date(ms).toISOString(), HOUR = 3600000;
const pub = (url, at, ids, extra = {}) => ({ url, at: iso(at), event: 'request_changes', head: `${url.slice(-3)}-${at}`, inline: ids, ...extra });
const thread = (id, pr, extra = {}) => ({ id, pr, body: `sAI:\n\n#### Perceived Problem\nBelieve ${id} is wrong.\n\n#### Why\nx`, resolved: false, replies: [], myCheck: false, ...extra });
const said = (at, body = 'Fixed.') => ({ author: 'alex', at: iso(at), body });
const shape = s => [s.id, s.title, s.label, s.who, s.state, s.parts.map(p => `${p[1]} ${p[2]}`).join(', '), s.labels.length > s.parts.length ? s.labels.slice(-1)[0].slice(1).join(' ') : '', s.tookText];

test('reviewRounds: each review posted is a round, newest first, with what came of its comments, who did what and how long the answers took', () => {
  const cases = [
    ['two PRs posted within two minutes are one review',
      { published: [pub(API, T0, ['a']), pub(WEB, T0 + 60000, ['b'], { event: 'comment' })] },
      { prs: [{ url: API, pushed: false }, { url: WEB }], threads: [thread('a', API), thread('b', WEB)] }, {},
      [['1', 'Review 1', 'changes requested, commented', 'waiting on alex', 'wait', '2 open', '', '']]],
    ['answers to check: the author replied 5h after the review, one blocking still open',
      { published: [pub(API, T0, ['a', 'b', 'c'])] },
      { prs: [{ url: API, pushed: true }], threads: [thread('a', API, { replies: [said(T0 + 2 * HOUR)] }), thread('b', API, { severity: 'blocking', replies: [said(T0 + 5 * HOUR)] }), thread('c', API, { myCheck: true })] }, {},
      [['1', 'Review 1', 'changes requested', 'alex pushed', 'you', '1 resolved, 2 answered', '1 blocking', 'answered in 5h']]],
    ['the agent found one not fixed: disputed, and the review is red',
      { published: [pub(API, T0, ['a', 'b'])] },
      { prs: [{ url: API }], threads: [thread('a', API, { resolved: true, agentCheck: 'not-fixed', replies: [said(T0 + HOUR)] }), thread('b', API, { resolved: true })] }, {},
      [['1', 'Review 1', 'changes requested', 'alex answered', 'fail', '1 resolved, 1 disputed', '', 'answered in 1h']]],
    ['all resolved: done, and an approval reads approved',
      { published: [pub(API, T0, ['a']), pub(API, T0 + 3 * HOUR, [], { event: 'approve', head: `308-${T0}` })] },
      { prs: [{ url: API }], threads: [thread('a', API, { resolved: true, replies: [said(T0 + HOUR)] })] }, {},
      [['2', 'Review 2', 'approved', '', 'ok', '', '', ''], ['1', 'Review 1', 'changes requested', 'alex answered', 'ok', '1 resolved', '', 'answered in 1h']]],
    ['an older review was pushed on when the next one went on another head',
      { published: [pub(API, T0, ['a']), pub(API, T0 + 3 * HOUR, ['b'], { head: 'later' })] },
      { prs: [{ url: API, pushed: false }], threads: [thread('a', API, { myCheck: true }), thread('b', API)] }, { author: 'sam' },
      [['2', 'Review 2', 'changes requested', 'waiting on sam', 'wait', '1 open', '', ''], ['1', 'Review 1', 'changes requested', 'sam pushed', 'ok', '1 resolved', '', '']]],
    ['while the agent re-checks: the newest review is live, its time so far',
      { published: [pub(API, T0, ['a'])] },
      { prs: [{ url: API }], threads: [thread('a', API, { replies: [said(T0 + HOUR)] })] }, { run: { running: true, n: 1, at: T0 + 2 * HOUR }, now: T0 + 2 * HOUR + 3 * 60000 },
      [['1', 'Review 1', 'changes requested', 'alex answered', 'run', '1 answered', '', '3m so far']]],
    ['published before the records were kept: one review of the threads read',
      { comments: [] },
      { prs: [{ url: API, event: 'request_changes' }], threads: [thread('a', API), thread('b', API, { replies: [said(T0)] })] }, {},
      [['1', 'Review 1', 'changes requested', 'alex answered', 'you', '1 answered, 1 open', '', '']]],
    ['the threads not read yet: the checks kept stand for them',
      { published: [pub(API, T0, ['a', 'b'])], comments: [line('a', { status: 'resolved', github: {} }), line('b', { status: 'resolved', github: {} })], checks: { a: { mine: true }, b: { agent: 'answered' } } },
      null, {},
      [['1', 'Review 1', 'changes requested', '', 'you', '1 resolved, 1 answered', '', '']]],
  ];
  for (const [name, st, view, ctx, want] of cases) assert.deepStrictEqual(u.reviewRounds(st, view, { author: 'alex', now: T0 + 10 * HOUR, ...ctx }).map(shape), want, name);
});

test('reviewRounds: CI shows on the newest review alone, its failure named; the PRs\' errors too', () => {
  const st = { published: [pub(API, T0, ['a']), pub(API, T0 + HOUR, ['b']), pub(WEB, T0 + HOUR + 1000, ['c'])] };
  const view = { prs: [{ url: API, error: 'GitHub is down' }, { url: WEB }], threads: [thread('a', API), thread('b', API), thread('c', WEB)] };
  const [newest, older] = u.reviewRounds(st, view, { ci: { [API]: 'fail', [WEB]: 'pass' } });
  assert.deepStrictEqual([newest.results.map(x => [x.name, x.state, x.summary]), newest.failed, newest.fail.name, newest.errors, older.results, older.errors],
    [[['api#308', 'fail', 'checks fail'], ['web#44', 'pass', 'checks pass']], true, 'api#308', ['api#308: GitHub is down'], [], []]);
});

test('reviewConv: a column per review, the comments it left open; collapsedLine counts the resolved', () => {
  const st = { published: [pub(API, T0, ['a', 'b', 'c']), pub(API, T0 + 3 * HOUR, ['d'])] };
  const view = { prs: [{ url: API }], threads: [thread('a', API, { myCheck: true }), thread('b', API), thread('c', API), thread('d', API)] };
  const stats = u.reviewRounds(st, view, {}), c = u.reviewConv(stats);
  assert.deepStrictEqual([c.cols.map(x => [x.label, x.n]), c.text, c.word, u.collapsedLine(stats)], [[['R1', 2], ['R2', 1]], '2 → 1 open', 'converging', 'Review 2 · 0 of 1 resol…']);
  assert.strictEqual(u.reviewDraftingText(3, 4), 'Drafting review 3 · 4 drafts');
});

test('commentWords: past the "sAI:" line and its heads; a lone suggestion as the change', () => {
  const cases = [
    ['sAI:\n\n#### Perceived Problem\nBelieve the retry drops the reason.\n\n#### Why\nx', 'Believe the retry drops the reason.'],
    ['```suggestion\nreturn nil\n```', 'Suggested change: return nil'],
    ['```suggestion\n```', 'Suggests removing these lines'],
  ];
  for (const [body, want] of cases) assert.strictEqual(u.commentWords(body).text, want, body);
});

test('threadKind agrees with reviewstageutil.threadDone on what is done', () => {
  const S = require('../web/reviewstageutil.js');
  const ts = [{ myCheck: true }, { resolved: true }, { resolved: true, agentCheck: 'not-fixed' }, { agentCheck: 'fixed' }, { replies: [{}] }, {}];
  assert.deepStrictEqual(ts.map(u.threadKind), ['ok', 'ok', 'fail', 'rp', 'rp', 'open']);
  assert.deepStrictEqual(ts.map(t => u.threadKind(t) === 'ok'), ts.map(t => !!(S.threadDone || S.reviewstageutil.threadDone)(t)));
});

test('notePlaces: a hand-off note names each comment by its place, not by the id the agent keys it by (Z6-17)', () => {
  const cs = [{ id: '6e4ffe06', at: 'export.go:25' }, { id: 'a1b2c3d4', at: 'plan · Goal' }], at = c => c.at;
  const { text, places } = u.notePlaces('## Round 1\n\n- 6e4ffe06 Named the support request.\n- a1b2c3d4: Moved it.\nSee 6e4ffe06; 6e4ffe0699 stays.', cs, at);
  assert.strictEqual(places.reduce((t, [token, , place]) => t.split(token).join(place), text),
    '## Round 1\n\n- export.go:25 — Named the support request.\n- plan · Goal — Moved it.\nSee export.go:25; 6e4ffe0699 stays.');
  assert.deepStrictEqual(places.map(p => p[1]), ['6e4ffe06', 'a1b2c3d4', '6e4ffe06'], 'each place links to its comment');
  assert.deepStrictEqual(u.notePlaces('- abc Did it.', [{ id: 'abc' }], at), { text: '- abc Did it.', places: [] }, 'a short id is too likely a word to swap');
});
