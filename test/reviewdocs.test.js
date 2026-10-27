// Tests for web/reviewutil.js's parts for comments on a ticket's documents and the rounds that mix
// kinds: a comment's kind, the counts of each kind, what a scope of kinds covers, the Submit Review…
// dialog's kinds, defaults, scope and plan, an approval's lines, the words at a session's gate, and
// the review bars' buttons. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { reviewutil: r } = require('../web/reviewutil.js');

const GROUPS = [
  { repo: 'worker', tracked: [{ path: '/ws/worker/api.go', rel: 'worker/api.go' }, { path: '/ws/worker/store.go', rel: 'worker/store.go' }], deleted: [], untracked: [] },
  { repo: 'web', tracked: [{ path: '/ws/web/main.go', rel: 'web/main.go' }], deleted: [{ path: '/ws/web/old.go', rel: 'web/old.go' }],
    untracked: [{ path: '/ws/web/new.go', rel: 'web/new.go' }] },
];
const repoAt = rel => r.repoOf(rel, GROUPS.map(g => g.repo));
const at = s => `2026-10-21T10:00:${String(s).padStart(2, '0')}Z`;
const PLAN = 'PROJ-1024-drawer-plan.md', QA2 = 'PROJ-1024-qa-2.md', QA1 = 'PROJ-1024-qa-1.md', HANDOFF = 'PROJ-1024-review.md';
const FEEDBACK = '/Users/me/code/spaces/PROJ-1024/ticket-docs/PROJ-1024-feedback-3.md';

const onDoc = (id, name, role, status, round, start, end, extra = {}, s = 0) => ({ id, kind: 'doc', file: '', side: '', start, end, anchor: 'the passage', status, round,
  body: `About ${id}`, created: at(s), doc: { key: 'PROJ-1024', name, role, ...(role === 'qa' ? { run: +name.match(/qa-(\d+)/)[1] } : {}), path: `/ws/ticket-docs/${name}`, ...extra } });

// PROJ-1024 in round 3: two comments on the plan (a draft, one sent with round 2), one outdated before
// any round took it, a draft on QA 2, one on QA 1 sent with round 1 that QA 2 superseded, one on the
// hand-off sent with round 2, and a draft on code and on a capture.
const COMMENTS = [
  onDoc('p1', PLAN, 'plan', 'draft', 0, 31, 33, { heading: 'Approach › Where the card goes', quote: 'above the Invoice card' }, 1),
  onDoc('p2', PLAN, 'plan', 'submitted', 2, 40, 40, { heading: 'Steps' }, 2),
  onDoc('o1', PLAN, 'plan', 'outdated', 0, 12, 12, { heading: 'Requirements', gone: 'changed' }, 3),
  onDoc('q1', QA2, 'qa', 'draft', 0, 25, 25, { heading: 'Criteria › R-04' }, 4),
  onDoc('q2', QA1, 'qa', 'outdated', 1, 23, 23, { heading: 'Criteria › R-02', gone: 'superseded' }, 5),
  onDoc('h1', HANDOFF, 'handoff', 'submitted', 2, 39, 39, { heading: 'How to see it on dev' }, 6),
  { id: 'l1', file: 'web/main.go', side: 'new', start: 3, end: 3, status: 'draft', round: 0, created: at(7) },
  { id: 'm1', kind: 'media', status: 'draft', round: 0, created: at(8), media: { name: 'proj-1024_after_reports_overview.png', shape: 'point', x: 0.5, y: 0.5, width: 10, height: 10 } },
];
const ROUNDS = [{ n: 1, verdict: 'changes', delivered: 'typed', feedback: '/f1' }, { n: 2, verdict: 'changes', delivered: 'typed', feedback: '/f2' }];
const STATE = { key: 'PROJ-1024', round: 3, comments: COMMENTS, rounds: ROUNDS, edited: [] };
const byId = id => COMMENTS.find(c => c.id === id);
const only = (...ids) => ({ ...STATE, comments: ids.map(byId) });

test('tells a comment\'s kind: lines, captures, the plan and the brief, the QA reports and the hand-off', () => {
  const brief = onDoc('b1', 'nt-x-brief.md', 'brief', 'draft', 0, 3, 3);
  assert.deepStrictEqual([byId('l1'), byId('m1'), byId('p1'), brief, byId('q1'), byId('h1')].map(r.commentKind), ['code', 'media', 'plan', 'plan', 'reports', 'reports']);
  assert.deepStrictEqual([r.isLines(byId('l1')), r.isLines(byId('p1')), r.isLines(byId('m1')), r.isDoc(byId('p1')), r.isDoc(byId('m1')), r.isLines(null)], [true, false, false, true, false, false]);
  assert.deepStrictEqual(r.KINDS, ['plan', 'code', 'media', 'reports']);
  assert.deepStrictEqual(r.KINDS.map(k => r.KIND_WORDS[k]), ['The plan', 'Code', 'Screenshots and videos', 'QA reports and the hand-off']);
});

test('says where a comment on a doc is and names its doc', () => {
  assert.strictEqual(r.docPlace(byId('p1')), 'L31–33 · Approach › Where the card goes');
  assert.strictEqual(r.docPlace({ ...byId('q1'), doc: { ...byId('q1').doc, heading: '' } }), 'L25');
  assert.deepStrictEqual([byId('p1'), onDoc('b', 'x-brief.md', 'brief', 'draft', 0, 1, 1), byId('q1'), byId('h1')].map(r.docLabel), ['the plan', 'the brief', 'QA 2', 'the hand-off']);
});

test('counts the comments on docs by name, apart from files, and each kind with its outdated ones and those never sent', () => {
  const n = r.commentCounts(COMMENTS);
  assert.deepStrictEqual([n.open, n.drafts, n.outdated, [...n.byFile.keys()]], [6, 4, 2, ['web/main.go']], 'a doc is no file');
  assert.deepStrictEqual([n.docs.open, n.docs.drafts, [...n.docs.byName]], [4, 2, [[PLAN, { open: 2, drafts: 1 }], [QA2, { open: 1, drafts: 1 }], [HANDOFF, { open: 1, drafts: 0 }]]]);
  assert.deepStrictEqual(n.kinds, {
    plan: { open: 2, drafts: 1, outdated: 1, fresh: 1 }, code: { open: 1, drafts: 1, outdated: 0, fresh: 0 },
    media: { open: 1, drafts: 1, outdated: 0, fresh: 0 }, reports: { open: 2, drafts: 1, outdated: 1, fresh: 0 },
  });
  assert.strictEqual(r.kindsText(n), '2 comments on the plan (1 draft)\n1 comment on screenshots and videos (1 draft)\n2 comments on the QA reports and the hand-off (1 draft)');
  assert.strictEqual(r.barText(3, n), 'Round 3 · 6 comments (4 drafts, 2 outdated)', 'the bar counts every kind');
});

test('covers the comments on docs by a round of everything or of their kind, never by a repo\'s or all the code\'s', () => {
  const [p1, q1, h1, l1] = ['p1', 'q1', 'h1', 'l1'].map(byId);
  const scopes = [null, { plan: true }, { reports: true }, { repos: [''] }, { code: true }, { repos: ['web'], plan: true }];
  assert.deepStrictEqual(scopes.map(sc => [p1, q1, h1, l1].map(c => r.covers(sc, c, repoAt))), [
    [true, true, true, true], [true, false, false, false], [false, true, true, false], [false, false, false, false], [false, false, false, true], [true, false, false, true],
  ]);
  assert.ok(r.inScope({ code: true }, 'anything/at/all.go', repoAt), 'all the code');
  assert.deepStrictEqual([{ plan: true }, { code: true }, { media: true }, { repos: ['x'], plan: true }, null].map(r.leavesCode), [true, false, true, false, false]);
  assert.ok(r.sameScope({ plan: true }, { plan: true, repos: [] }) && r.sameScope({ code: true }, { code: true }));
  assert.ok(!r.sameScope({ plan: true }, { reports: true }) && !r.sameScope({ code: true }, null) && !r.sameScope({ plan: true, media: true }, { plan: true }));
});

test('offers each kind holding feedback, an outdated comment alone too, and Code for its edits or changed files', () => {
  const choices = r.scopeChoices(STATE, GROUPS);
  assert.deepStrictEqual(choices.kinds.plan, { open: 3, drafts: 2, outdated: 0 }, 'the one never sent is new');
  assert.deepStrictEqual(choices.kinds.reports, { open: 2, drafts: 1, outdated: 1 });
  assert.deepStrictEqual([...choices.avail], ['plan', 'code', 'media', 'reports']);
  const old = r.scopeChoices(only('q2'), []);
  assert.deepStrictEqual([[...old.avail], old.kinds.reports], [['reports'], { open: 0, drafts: 0, outdated: 1 }], 'offered with only an outdated comment');
  const quiet = r.scopeChoices({ key: 'PROJ-1024', comments: [], rounds: [], edited: [] }, GROUPS);
  assert.deepStrictEqual([[...quiet.avail], quiet.kinds.code.changed, quiet.kinds.code.edited], [['code'], 5, 0], 'Code for its changed files alone');
  assert.strictEqual(r.scopeChoices({ comments: [], rounds: [], edited: ['web/main.go'] }, []).kinds.code.edited, 1, 'and your edits');
  assert.deepStrictEqual([...r.scopeChoices({ comments: [], rounds: [] }, []).avail], [], 'nothing to send anywhere');
});

test('starts with every kind holding your feedback checked, Code offered for its changed files unchecked, a repo header\'s Code alone', () => {
  const choices = r.scopeChoices(STATE, GROUPS), every = r.scopeStart(choices);
  assert.deepStrictEqual([[...every.kinds], every.code], [['plan', 'code', 'media', 'reports'], 'all']);
  assert.strictEqual(r.scopeOf(every, { avail: choices.avail }), null, 'every kind offered: a round of everything');
  const planOnly = r.scopeChoices(only('p1'), GROUPS), fromPlan = r.scopeStart(planOnly);
  assert.deepStrictEqual([[...planOnly.avail], [...fromPlan.kinds], r.scopeOf(fromPlan, { avail: planOnly.avail })], [['plan', 'code'], ['plan'], { plan: true }], 'plan drafts alone from the Plan tab');
  const captures = r.scopeChoices(only('m1'), GROUPS);
  assert.deepStrictEqual(r.scopeOf(r.scopeStart(captures), { avail: captures.avail }), { media: true }, 'capture drafts alone with changed files');
  for (const [ids, want] of [[['m1'], { media: true }], [['p1'], { plan: true }]]) {
    const unseen = r.scopeChoices(only(...ids), [], { unseen: true }), start = r.scopeStart(unseen);
    assert.deepStrictEqual([[...unseen.avail].includes('code'), start.kinds.has('code'), unseen.kinds.code.unseen, r.scopeOf(start, { avail: unseen.avail })], [true, false, true, want],
      `${ids} alone, the changed files not shown in the dialog: Code offered unchecked, the round leaving the code out`);
  }
  const repo = r.scopeStart(choices, { repo: 'worker' });
  assert.deepStrictEqual([[...repo.kinds], repo.code, r.scopeOf(repo, { avail: choices.avail })], [['code'], 'repo', { repos: ['worker'] }]);
  const outside = r.scopeStart(r.scopeChoices({ comments: [], rounds: [] }, GROUPS), { kinded: false });
  assert.deepStrictEqual([[...outside.kinds], r.scopeOf(outside, { avail: new Set(['code']) })], [['code'], null], 'outside a ticket: today\'s Everything');
});

test('sends a choice\'s kinds and code part as the scope POST /api/reviews/submit takes', () => {
  const avail = new Set(r.KINDS), choice = (kinds, code = 'all', extra = {}) => ({ kinds: new Set(kinds), code, repo: '', files: new Set(), ...extra });
  assert.deepStrictEqual([
    r.scopeOf(choice(['plan', 'code'], 'repo', { repo: 'web' }), { avail }),
    r.scopeOf(choice(['plan', 'code', 'media']), { avail }),
    r.scopeOf(choice(['code'], 'files', { files: new Set(['b.go', 'a.go']) }), { avail }),
    r.scopeOf(choice(['reports']), { avail }),
    r.scopeOf(choice([]), { avail }),
    r.scopeOf(choice(['plan', 'code', 'media', 'reports']), { avail }),
  ], [{ repos: ['web'], plan: true }, { code: true, plan: true, media: true }, { files: ['a.go', 'b.go'] }, { reports: true }, {}, null]);
  assert.deepStrictEqual([r.scopeOf(choice(['plan']), { verdict: 'approve', avail }), r.scopeOf(choice(['plan'], 'repo', { repo: 'worker' }), { verdict: 'approve', avail })],
    [null, { repos: ['worker'] }], 'an approval covers its code part alone');
});

test('opens on Request changes before the hand-off, which an approval waits for', () => {
  const quiet = { comments: [], rounds: [] }, choice = r.scopeStart(r.scopeChoices(quiet, GROUPS)), plan = r.submitPlan(quiet, { scope: r.scopeOf(choice), repoAt });
  assert.deepStrictEqual([plan.verdict, r.startVerdict(plan, choice), r.startVerdict(plan, choice, { early: true })], ['approve', 'approve', 'changes']);
});

test('words what a round of kinds covers, as the feedback file does', () => {
  assert.deepStrictEqual([{ plan: true }, { plan: true, repos: ['web'] }, { code: true, media: true }, { reports: true }, { plan: true, files: ['x/y.go'] }, { plan: true, code: true, media: true, reports: true }]
    .map(sc => r.scopeText(sc)), ['the plan', 'the plan and web', 'the code and the screenshots and videos', 'the QA reports and the hand-off', 'the plan and x/y.go',
    'the plan, the code, the screenshots and videos and the QA reports and the hand-off']);
});

test('says what the kinds left unchecked leave for a round of their own', () => {
  const choices = r.scopeChoices(STATE, GROUPS), choice = { ...r.scopeStart(choices), kinds: new Set(['media', 'reports']) };
  assert.strictEqual(r.leftOutText(choices.kinds, choice, choices.avail), 'Left out, for a round of their own: 3 comments on the plan and 1 on code.');
  assert.strictEqual(r.leftOutText(choices.kinds, r.scopeStart(choices), choices.avail), '');
  assert.ok(r.CODE_LEFT_OUT.startsWith('The agent is told you are still reviewing the code'));
});

test('plans a round with the docs\' comments, plans first, an outdated comment never sent as new', () => {
  const p = r.submitPlan(STATE, { repoAt });
  assert.deepStrictEqual(p.docs, [
    { name: PLAN, role: 'plan', run: 0, open: 3, drafts: 2 }, { name: QA2, role: 'qa', run: 2, open: 1, drafts: 1 }, { name: HANDOFF, role: 'handoff', run: 0, open: 1, drafts: 0 },
  ]);
  assert.deepStrictEqual([p.verdict, p.open, p.drafts, p.outdated, p.files.length, p.media.length], ['changes', 7, 5, 1, 1, 1]);
  const fresh = r.submitPlan(only('o1'), { repoAt });
  assert.deepStrictEqual([fresh.verdict, fresh.open, fresh.drafts, fresh.outdated], ['changes', 1, 1, 0], 'it makes a round on its own');
  assert.deepStrictEqual([r.submitPlan(only('q2'), { repoAt }).verdict, r.submitPlan(only('q2'), { repoAt }).outdated], ['approve', 1], 'one sent before asks for nothing alone');
  assert.deepStrictEqual(r.submitPlan(STATE, { scope: { plan: true }, repoAt }).docs.map(d => d.name), [PLAN], 'a round of the plan');
  // a round not sent goes again while nothing new came, a comment outdated before any round being new
  const lost = { ...only('p2'), rounds: [...ROUNDS, { n: 3, verdict: 'changes', scope: { plan: true } }] };
  assert.deepStrictEqual(r.nextRound(lost, '', { plan: true }, repoAt), { n: 3, again: true });
  assert.deepStrictEqual(r.nextRound({ ...lost, comments: [byId('p2'), byId('o1')] }, '', { plan: true }, repoAt), { n: 3, again: false });
});

test('says what an approval of everything resolves by kind, and warns of a queued round of the plan before a repo\'s', () => {
  assert.strictEqual(r.approvalLines(STATE, { groups: GROUPS, repoAt })[0].text,
    '8 comments are still open, 3 on the plan, 3 on the QA reports and the hand-off and 1 on captures: approving resolves them.');
  const queued = { ...only('p1'), rounds: [...ROUNDS, { n: 3, verdict: 'changes', queuedAt: at(9), scope: { plan: true } }] };
  const lines = r.approvalLines(queued, { scope: { repos: ['web'] }, groups: GROUPS, repoAt }).map(x => x.text);
  assert.ok(lines.includes('Round 3 asks for changes here and is queued: the agent makes them first, then commits them with this approval, unreviewed.'), lines.join(' / '));
});

test('words a round queued while the ticket\'s session waits for an answer, and the answer that hands it over', () => {
  const answer = `Read review round 3 first: ${FEEDBACK}`, three = [{ n: 3, feedback: FEEDBACK }];
  assert.strictEqual(r.answerText(three), answer);
  const waiting = { queued: true, round: 3, feedback: FEEDBACK, prompt: 'P', conflict: { error: 'waiting', name: 'DEMO-7-claude', detail: 'it asks a question' } };
  const o = r.submitOutcome(waiting, 200, { key: 'DEMO-7', verdict: 'changes' });
  assert.deepStrictEqual([o.ok, o.queued, o.sendNow, o.answer, o.text], [true, true, false, answer,
    `Queued: DEMO-7-claude is waiting for your answer (it asks a question). If it asks you a question, answer it with "${answer}" so it takes these comments before it goes on; else round 3 goes once it is idle.`]);
  assert.deepStrictEqual([r.submitOutcome({ ...waiting, ahead: [2] }, 200, { key: 'DEMO-7' }).answer, r.submitOutcome(waiting, 200, {}).answer], ['', ''],
    'rounds ahead of it, the board not saying the session waits, or outside a ticket: today\'s');
  const now = r.sendNowOutcome({ ok: false, ...waiting }, 200, { key: 'DEMO-7' });
  assert.deepStrictEqual([now.queued, now.answer, now.text], [true, answer,
    `Round 3 stays queued: DEMO-7-claude is waiting for your answer (it asks a question). If it asks you a question, answer it with "${answer}" so it takes these comments before it goes on; else round 3 goes once it is idle.`]);
  assert.strictEqual(r.answerCopied(three, 'DEMO-7-claude'),
    `Round 3 stays queued: DEMO-7-claude waits for your answer. "${answer}" is copied: paste it as your answer to hand it the round now, or it goes once DEMO-7-claude is idle.`);
});

test('offers no answer for an approval queued at a waiting session: its file is no review round, and Send Now stays', () => {
  const approval = { queued: true, round: 4, feedback: '/ws/DEMO-7/ticket-docs/DEMO-7-approval-4.md', prompt: 'P', conflict: { error: 'waiting', name: 'DEMO-7-claude', detail: 'permission prompt' } };
  const o = r.submitOutcome(approval, 200, { key: 'DEMO-7', verdict: 'approve', scope: { repos: ['web'] } });
  assert.deepStrictEqual([o.answer, o.sendNow, o.text], ['', true, 'Queued: sends when DEMO-7-claude is idle (it waits for you: permission prompt)']);
  const all = r.submitOutcome({ ...approval, feedback: '' }, 200, { key: 'DEMO-7', verdict: 'approve' });
  assert.deepStrictEqual([all.answer, all.sendNow], ['', true], 'an approval of everything with no file');
  assert.strictEqual(r.sendNowOutcome({ ok: false, ...approval }, 200, { key: 'DEMO-7' }).answer, undefined);
  const queued = { ...STATE, rounds: [...ROUNDS, { n: 3, verdict: 'approved', queuedAt: at(9), feedback: '' }, { n: 4, verdict: 'changes', queuedAt: at(10), feedback: FEEDBACK.replace('-3.md', '-4.md') }] };
  assert.strictEqual(r.sendNowTitle(queued, 'DEMO-7', 'DEMO-7-claude'), 'Send round 3 to the agent now, without waiting for its terminal to be idle and quiet',
    'an approval queued first goes in its turn: no answer hands the round after it over ahead of it');
});

test('hands a session waiting for an answer every round queued, oldest first, in one answer', () => {
  const f = n => FEEDBACK.replace('-3.md', `-${n}.md`), round = (n, extra = {}) => ({ n, verdict: 'changes', queuedAt: at(n), feedback: f(n), ...extra });
  const two = [{ n: 3, feedback: f(3) }, { n: 4, feedback: f(4) }], answer = `Read review rounds 3 and 4 first: ${f(3)}, ${f(4)}`;
  assert.deepStrictEqual([r.answerText(two), r.gateRounds([round(3), round(4)])], [answer, two]);
  const behind = { queued: true, round: 4, feedback: f(4), ahead: [3], prompt: 'P', conflict: { error: 'queued', detail: 'round 3 goes first', name: 'DEMO-7-claude' } };
  const o = r.submitOutcome(behind, 200, { key: 'DEMO-7', verdict: 'changes', waiting: 'DEMO-7-claude', queued: [round(3)] });
  assert.deepStrictEqual([o.sendNow, o.answer, o.text], [false, answer,
    `Queued after round 3: DEMO-7-claude is waiting for your answer. If it asks you a question, answer it with "${answer}" so it takes these comments before it goes on; else rounds 3 and 4 go once it is idle.`]);
  assert.strictEqual(r.submitOutcome(behind, 200, { key: 'DEMO-7', verdict: 'changes', waiting: 'DEMO-7-claude', queued: [] }).answer, '', 'a round ahead whose file is not known: none');
  assert.strictEqual(r.submitOutcome(behind, 200, { key: 'DEMO-7', verdict: 'changes', waiting: 'DEMO-7-claude', queued: [round(3, { verdict: 'approved', feedback: '' })] }).answer, '',
    'an approval ahead: none');
  const now = r.sendNowOutcome({ ok: false, round: 3, feedback: f(3), conflict: { error: 'waiting', name: 'DEMO-7-claude' } }, 200, { key: 'DEMO-7', queued: [round(3), round(4)] });
  assert.deepStrictEqual([now.answer, now.rounds.map(x => x.n)], [answer, [3, 4]]);
  assert.strictEqual(r.answerCopied(two, 'DEMO-7-claude'),
    `Rounds 3 and 4 stay queued: DEMO-7-claude waits for your answer. "${answer}" is copied: paste it as your answer to hand it the rounds now, or they go once DEMO-7-claude is idle.`);
  assert.strictEqual(r.sendNowTitle({ ...STATE, rounds: [...ROUNDS, round(3), round(4)] }, 'DEMO-7', 'DEMO-7-claude'),
    `DEMO-7-claude waits for your answer, and Send Now cannot type into it: answer it with "${answer}" to hand it rounds 3 and 4 now; else rounds 3 and 4 go once it is idle.`);
});

test('titles the review bars\' buttons: Submit Review… with the new comments by kind, Send Now at the gate', () => {
  const three = { ...STATE, comments: [byId('p1'), { ...byId('l1') }, { ...byId('l1'), id: 'l2' }] };
  assert.deepStrictEqual(r.submitButton(three, 'PROJ-1024'), { badge: 3, primary: true,
    title: 'Send your 3 draft comments in round 3 of PROJ-1024\'s review: 1 on the plan, 2 on code (Submit Review… opens on them)' });
  assert.deepStrictEqual(r.submitButton(only('p2', 'h1'), 'PROJ-1024'), { badge: 0, primary: false, title: '2 comments sent with round 2 are still open: Submit Review… sends them again as round 3' });
  assert.deepStrictEqual(r.submitButton({ round: 1, comments: [] }), { badge: 0, primary: false, title: 'Submit Review…: request changes, or approve' });
  assert.strictEqual(r.submitButton(STATE, 'PROJ-1024').title, 'Send your 5 draft comments in round 3 of PROJ-1024\'s review: 2 on the plan, 1 on code, 1 on screenshots and videos, '
    + '1 on the QA reports and the hand-off (Submit Review… opens on them); 2 comments sent with round 2 are still open and go again with them');
  const queued = { ...STATE, rounds: [...ROUNDS, { n: 3, verdict: 'changes', queuedAt: at(9), feedback: FEEDBACK }] };
  assert.strictEqual(r.sendNowTitle(queued, 'DEMO-7'), 'Send round 3 to the agent now, without waiting for its terminal to be idle and quiet');
  assert.strictEqual(r.sendNowTitle(queued, 'DEMO-7', 'DEMO-7-claude'),
    `DEMO-7-claude waits for your answer, and Send Now cannot type into it: answer it with "Read review round 3 first: ${FEEDBACK}" to hand it round 3 now; else round 3 goes once it is idle.`);
  assert.strictEqual(r.sendNowTitle(STATE, 'DEMO-7', 'DEMO-7-claude'), '', 'nothing queued');
});

test('leaves the files a round of the plan names alone, and stops looking back at a round of all the code', () => {
  const st = rounds => ({ rounds: rounds.map((sc, i) => ({ n: i + 1, verdict: 'changes', delivered: 'typed', scope: sc })) });
  assert.deepStrictEqual(r.restAfter(st([{ repos: ['web'] }, { plan: true }]), { repos: ['worker'] }, GROUPS), [], 'web went with round 1');
  assert.deepStrictEqual(r.restAfter(st([{ repos: ['web'] }, { code: true }, { plan: true }]), { repos: ['worker'] }, GROUPS), [{ repo: 'web', files: 3 }],
    'round 2 covered all of the code');
  assert.deepStrictEqual(r.restAfter(st([]), { plan: true }, GROUPS), [], 'a round leaving the code out names none');
});

test('keeps the comments on docs out of what is on lines: threads, markers, the review\'s start and each repo\'s count', () => {
  const docs = COMMENTS.filter(r.isDoc);
  assert.deepStrictEqual(r.fileComments(docs, ''), { threads: [], outdated: [] });
  assert.deepStrictEqual(r.commentMarks(docs, '', []), []);
  const root = [{ repo: '', tracked: [{ path: '/ws/a.go', rel: 'a.go' }], deleted: [], untracked: [] }];
  assert.deepStrictEqual(Object.fromEntries(r.repoProgress(root, docs, [], new Set())), { '': { open: 0, drafts: 0, done: 0, total: 0 } });
  assert.deepStrictEqual(r.reviewStart({ base: 'b', repos: [{ path: '' }], files: [{ path: '/ws/a.go', rel: 'a.go', repo: '', status: 'M', changes: [] }] }, docs),
    { path: '/ws/a.go', rel: 'a.go', comment: null });
});
