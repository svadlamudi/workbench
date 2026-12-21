// Tests for web/ticketpaneutil.js, the Ticket pane's pure half: the criteria read from a brief or a
// description, their states from the hand-off's Acceptance table, the QA verdicts, the questions and
// what the agent is on, the progress, and the tab remembered. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/ticketpaneutil.js');
const handoffutil = require('../web/handoffutil.js');
const artifactsutil = require('../web/artifactsutil.js');

const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', 'ticketpane', name), 'utf8');
const criteria = () => u.criteriaOf(fixture('brief.md'));
const handoff = () => handoffutil.parseHandoff(fixture('handoff.md'));
const qaRun = n => ({ run: n, criteria: artifactsutil.criteriaOf(fixture(`qa-${n}.md`)) });
const states = (over = {}) => u.statesOf({ criteria: criteria(), ...over });
const byId = rows => Object.fromEntries(rows.map(r => [r.id, r.state]));

test('a brief gives its criteria, in its order, with one line each', () => {
  const c = criteria();
  assert.deepStrictEqual(c.map(r => r.id), ['R-01', 'R-02', 'R-03', 'R-04', 'R-05', 'R-06', 'R-07', 'R-08', 'R-09', 'R-10']);
  assert.strictEqual(c[0].short, 'Every exporter that writes to object storage gets the same retry guarantees');
  assert.match(c[0].text, /`export_bundle`\.$/);
  assert.strictEqual(c[2].short, 'The export form can be submitted with no column ticked');
  assert.strictEqual(c[9].short, "The README's retry table matches the code");
});

test('a description without ids numbers its criteria, and reads none from other sections', () => {
  const c = u.criteriaOf(fixture('description.md'));
  assert.deepStrictEqual(c.map(r => [r.id, r.short]), [['AC-1', 'Throttled uploads back off and finish'],
    ['PROJ-7', 'the progress bar keeps moving while a part retries'], ['AC-3', 'A cancelled export removes its parts']]);
});

test('a text with no criteria heading gives the items that lead with an id', () => {
  assert.deepStrictEqual(u.criteriaOf('Intro.\n\n- R-01: first\n- a note\n- R-02 - second\n').map(r => [r.id, r.text]), [['R-01', 'first'], ['R-02', 'second']]);
  assert.deepStrictEqual(u.criteriaOf(''), []);
});

test('with nothing known every criterion is open', () => {
  assert.deepStrictEqual([...new Set(states().map(r => r.state))], ['open']);
  assert.strictEqual(u.progressOf(states()).text, '10 open');
});

test('the hand-off Acceptance table verifies its passes', () => {
  const rows = states({ acceptance: handoff().acceptance });
  assert.deepStrictEqual(byId(rows), { 'R-01': 'ok', 'R-02': 'ok', 'R-03': 'ok', 'R-04': 'ok', 'R-05': 'ok', 'R-06': 'open', 'R-07': 'ok', 'R-08': 'open', 'R-09': 'ok', 'R-10': 'open' });
  assert.deepStrictEqual(rows.filter(r => r.id === 'R-06' || r.id === 'R-05').map(r => r.verdict), ['PASS (tests)', 'PARTIAL']);
});

test('the question left for the user wins, with what the agent is on next', () => {
  const h = handoff();
  const rows = states({ acceptance: h.acceptance, questions: h.questions, qa: [qaRun(2), qaRun(3)], working: 'On R-08 · editing api/quota/deny.go' });
  assert.deepStrictEqual(rows.map(r => r.state), ['ok', 'ok', 'ok', 'ok', 'ok', 'you', 'ok', 'run', 'ok', 'open']);
  assert.match(rows[5].question.text, /^Should a 503 with Retry-After be retried too\?/);
  const p = u.progressOf(rows);
  assert.deepStrictEqual([p.ok, p.run, p.you, p.open, p.total, p.tab], [7, 1, 1, 1, 10, '7/10']);
  assert.strictEqual(p.text, '7 verified · 1 agent · 1 question · 1 open');
  assert.strictEqual(p.verified, '7 of 10 verified');
  assert.deepStrictEqual(u.needsYou(rows), { id: 'R-06', text: 'Answer R-06: Should a 503 with Retry-After be retried too? The store documents it as safe; the criterion names only 429.' });
});

test('QA verdicts stand in while there is no hand-off: the newest run per criterion', () => {
  const rows = states({ qa: [qaRun(3), qaRun(2)] });
  assert.deepStrictEqual(byId(rows), { 'R-01': 'ok', 'R-02': 'ok', 'R-03': 'open', 'R-04': 'ok', 'R-05': 'open', 'R-06': 'open', 'R-07': 'ok', 'R-08': 'open', 'R-09': 'ok', 'R-10': 'open' });
  assert.deepStrictEqual(rows.slice(0, 3).map(r => [r.evidence, r.verdict]), [['qa-3', 'PASS'], ['qa-3', 'PASS'], ['qa-3', 'FAIL']]);
});

test('an open ask naming a criterion is its question, with the ask\'s options as answers', () => {
  const ask = { id: 'a1', state: 'open', title: 'R-06: retry a 503 too?', options: [{ label: 'Retry 503 too' }, { label: 'Only 429' }] };
  const rows = states({ asks: [ask, { id: 'a2', state: 'answered', title: 'R-01: ok?' }] });
  assert.deepStrictEqual([rows[5].state, rows[0].state], ['you', 'open']);
  assert.deepStrictEqual(rows[5].question, { text: 'Retry a 503 too?', options: ['Retry 503 too', 'Only 429'], ask });
  assert.strictEqual(u.answerText('R-06', 'Only 429'), 'R-06: Only 429');
});

test('an id is matched as a word', () => {
  assert.deepStrictEqual([u.mentions('on R-08 now', 'R-08'), u.mentions('on R-081', 'R-08'), u.mentions('XR-08', 'R-08'), u.mentions('(R-08)', 'R-08')], [true, false, false, true]);
});

test('without criteria of its own the ticket lists the hand-off rows, else the QA rows', () => {
  const h = handoff();
  assert.strictEqual(u.statesOf({ acceptance: h.acceptance }).length, 10);
  assert.deepStrictEqual(u.statesOf({ qa: [qaRun(2)] }).map(r => [r.id, r.state]), [['R-01', 'open'], ['R-03', 'ok']]);
  assert.deepStrictEqual(u.statesOf({}), []);
  // one list: a row the hand-off accepted under an id the ticket does not list follows the ticket's own
  const merged = u.statesOf({ criteria: [{ id: 'R-01', text: 'One', short: 'One' }], acceptance: [{ id: 'R-01', title: 'One', state: 'pass', text: 'PASS' }, { id: 'R-09', title: 'Extra', state: 'pass', text: 'PASS' }] });
  assert.deepStrictEqual(merged.map(r => [r.id, r.text, r.state]), [['R-01', 'One', 'ok'], ['R-09', 'Extra', 'ok']]);
});

test('the Description drops the title and the key line the head already shows', () => {
  const body = u.bodyOf(fixture('brief.md'), { title: 'Export retries: fixes from the full-repo review', key: 'nt-export-retries' });
  assert.match(body, /^## Acceptance criteria/);
  assert.match(u.bodyOf('# Another heading\n\ntext', { title: 'The title' }), /^# Another heading/);
  assert.strictEqual(u.bodyOf('plain text'), 'plain text');
});

test('the tab remembered per workspace, Overview first', () => {
  assert.strictEqual(u.tabOf({}, 'PROJ-12'), 'overview');
  const saved = u.remember(u.remember({}, 'PROJ-12', 'criteria'), 'nt-export-retries', 'activity');
  assert.deepStrictEqual([u.tabOf(saved, 'PROJ-12'), u.tabOf(saved, 'nt-export-retries'), u.tabOf(saved, 'PROJ-13'), u.tabOf({ x: 'gone' }, 'x')], ['criteria', 'activity', 'overview', 'overview']);
  assert.deepStrictEqual(u.TABS.map(([id]) => id), ['overview', 'criteria', 'description', 'activity']);
});

test('the source chip, the status word and a PR\'s checks', () => {
  assert.deepStrictEqual([u.sourceOf(true), u.sourceOf(false)], ['Local', 'Jira']);
  assert.deepStrictEqual([u.statusOf({ jira: 'In Progress' }), u.statusOf({ ledger: 'Open' }), u.statusOf({ jira: 'Done', category: 'done' })],
    [{ word: 'In Progress', tone: 'idle', tip: 'Status' }, { word: 'Open', tone: 'idle', tip: 'Status' }, { word: 'Done', tone: 'done', tip: 'Status' }]);
  // the pill says where the ticket is in the header's word; the Jira status stays in its tooltip
  assert.deepStrictEqual([u.statusOf({ stage: 'Plan', jira: 'In Progress', category: 'indeterminate', ledger: 'Research' }), u.statusOf({ stage: 'Review', ledger: 'Awaiting review' }), u.statusOf({ stage: 'Shipped', jira: 'Done' }), u.statusOf({ stage: 'Research', ledger: 'To Do' })],
    [{ word: 'Plan', tone: 'idle', tip: 'Stage · Jira: In Progress' }, { word: 'Review', tone: 'idle', tip: 'Stage' }, { word: 'Shipped', tone: 'done', tip: 'Stage · Jira: Done' }, { word: 'Research', tone: 'idle', tip: 'Stage' }]);
  // Z6-18: a PR's state in the PRs pane's words; unanswered comments wait on you (orange), never red
  assert.deepStrictEqual([u.ciOf({ state: 'open' }, '2 unanswered (lin)'), u.ciOf({ state: 'open' }, 'changes requested'), u.ciOf({ state: 'open' }, 'checks failing')].map(c => c.tone), ['you', 'you', 'fail']);
  assert.deepStrictEqual([{ st: 'fail', text: '3 checks failing' }, { st: 'you', text: '2 unanswered' }, { st: 'run', text: 'CI running' }, { st: 'wait', text: 'Not approved yet' }, { st: 'draft', text: 'Draft' }].map(u.standWords),
    [{ text: '3 checks failing', tone: 'fail' }, { text: '2 unanswered', tone: 'you' }, { text: 'CI running', tone: 'run' }, { text: 'Not approved yet', tone: 'idle' }, { text: 'Draft', tone: 'idle' }]);
  // Z6-14: blue is an agent at work, never a stage under way with nothing running
  assert.deepStrictEqual([u.statusOf({ stage: 'Review' }).tone, u.statusOf({ stage: 'Review' }, { working: true }).tone, u.statusOf({ stage: 'Shipped' }, { working: true }).tone], ['idle', 'work', 'done']);
  assert.deepStrictEqual([u.ciOf({ ci: 'passing' }), u.ciOf({ ci: 'running' }), u.ciOf({ ci: 'failing' }), u.ciOf({ state: 'merged', ci: 'passing' })].map(c => c.text), ['CI passed', 'CI running', 'CI failed', 'Merged']);
});

test('summaryLine: the pane collapsed to its strip icon', () => {
  const U = require('../web/ticketpaneutil.js');
  assert.deepStrictEqual([{ total: 3, ok: 0, you: 0 }, { total: 3, ok: 2, you: 1 }, { total: 4, ok: 4, you: 2 }, { total: 0 }, null].map(U.summaryLine), ['0/3 criteria', '1 question · 2/3 criteria', '2 questions · 4/4 criteria', '', '']);
});

test('nextRows: Next leads with the header\'s one state; a held question follows the working agent', () => {
  const need = { id: 'D30', text: 'Answer D30: Which cursor?' };
  assert.deepStrictEqual(u.nextRows({ need, working: 'Round 8 · editing export.go', turn: false }).map(r => [r.who, r.also, r.text]),
    [['agent', false, 'Round 8 · editing export.go'], ['you', true, 'Also waiting on you: D30: Which cursor?']]);
  assert.deepStrictEqual(u.nextRows({ need, working: 'x', turn: true }).map(r => [r.who, r.also]), [['you', false], ['agent', false]]);
  assert.deepStrictEqual(u.nextRows({ need }).map(r => r.who), ['you']);
  assert.deepStrictEqual(u.nextRows({}), []);
});

test('a dropped criterion reads dropped and is out of the count', () => {
  const rows = u.statesOf({ criteria: [{ id: 'R-01', text: 'One' }, { id: 'R-02', text: 'Two' }, { id: 'R-03', text: 'Three' }],
    acceptance: [{ id: 'R-01', title: 'One', state: 'pass', text: 'PASS' }, { id: 'R-02', title: 'Two', state: 'fail', text: 'Dropped: moved to a follow-up' }] });
  assert.deepStrictEqual(rows.map(r => [r.id, r.state, r.dropped]), [['R-01', 'ok', false], ['R-02', 'open', true], ['R-03', 'open', false]]);
  const p = u.progressOf(rows);
  assert.deepStrictEqual([p.total, p.ok, p.dropped, p.tab, p.verified], [2, 1, 1, '1/2', '1 of 2 verified · 1 dropped']);
});

test('pointsLine joins a repo\'s points without ".;": a point that ends its sentence is followed by a space', () => {
  const line = pts => u.pointsLine(pts.map(text => ({ text })));
  assert.deepStrictEqual([line(['Adds the column (code regenerated).', 'Restore reads it']), line(['One', 'Two']), line(['Only']), line(['**Bold stop.**', 'next', '']), line([])],
    ['Adds the column (code regenerated). Restore reads it', 'One; Two', 'Only', '**Bold stop.** next', '']);
});

test('statesOf never puts a verdict where the criterion goes: a row nothing describes is bare, one with nothing at all is left out', () => {
  const rows = u.statesOf({ acceptance: [{ id: 'R-06', title: 'Six', state: 'pass', text: 'PASS' }, { id: 'R-07', title: '', state: 'fail', text: 'Dropped: out of scope' }, { id: 'R-08', title: '', state: 'open', text: '' }] });
  assert.deepStrictEqual(rows.map(r => [r.id, r.short, r.text, r.bare, r.verdict, r.dropped]), [['R-06', 'Six', 'Six', false, 'PASS', false], ['R-07', '', '', true, 'Dropped: out of scope', true]]);
});

// The shapes a hand-off's Acceptance comes in: with the criterion's words (id | criterion | verdict |
// evidence), and without (id | verdict | evidence), where the ticket lists its own AC items and the
// R- ids are the plan's.
test('a hand-off table of id | verdict | evidence takes its words from the plan, else the QA report, never from the verdict', () => {
  const acceptance = [
    { id: 'R-01', title: '', state: 'pass', text: 'PASS (QA 4; flag-off leg QA 7)', evidence: 'qa-4' },
    { id: 'R-02', title: '', state: 'pass', text: 'PASS (simulated)', evidence: '' },
    { id: 'R-04', title: '', state: 'partial', text: 'PARTIAL (QA 9)', evidence: '' },
    { id: 'R-09', title: '', state: 'pass', text: 'PASS', evidence: '' },
  ];
  const criteria = u.criteriaOf('## Acceptance criteria\n- The admin sees the consent step\n- A member does not\n');
  const named = u.criteriaOf('# Plan\n\n## Requirements\n- **R-01**: The consent step lists the scopes asked for.\n- R-02: The button goes to the org consent.\n');
  const qa = [{ run: 9, criteria: [{ id: 'R-04', verdict: 'other', text: 'PARTIAL', title: 'A declined consent says why' }, { id: 'R-01', verdict: 'pass', text: 'PASS', title: 'QA words for one' }] }];
  const rows = u.statesOf({ criteria, acceptance, qa, named });
  assert.deepStrictEqual(rows.map(r => [r.id, r.short, r.bare, r.state]), [
    ['AC-1', 'The admin sees the consent step', false, 'open'], ['AC-2', 'A member does not', false, 'open'],
    ['R-01', 'The consent step lists the scopes asked for', false, 'ok'], ['R-02', 'The button goes to the org consent', false, 'ok'],
    ['R-04', 'A declined consent says why', false, 'open'], ['R-09', '', true, 'ok']]);
  assert.deepStrictEqual(rows.filter(r => /^R-/.test(r.id)).map(r => r.verdict), ['PASS (QA 4; flag-off leg QA 7)', 'PASS (simulated)', 'PARTIAL (QA 9)', 'PASS']);
  assert.ok(rows.every(r => !/^(PASS|PARTIAL|FAIL)/.test(r.short) && !/^(PASS|PARTIAL|FAIL)/.test(r.text)));
  // with the words in the table itself, they are the table's
  assert.deepStrictEqual(u.statesOf({ acceptance: [{ id: 'R-01', title: 'From the table', state: 'pass', text: 'PASS' }], named }).map(r => r.short), ['From the table']);
  // QA alone: the report's criterion, not the id twice or its verdict
  assert.deepStrictEqual(u.statesOf({ qa }).map(r => [r.id, r.short]), [['R-04', 'A declined consent says why'], ['R-01', 'QA words for one']]);
});

test('a requirement the hand-off lists under its own id is the ticket\'s criterion: one row, counted once', () => {
  const criteria = [{ id: 'AC-1', text: 'The "Before you connect" page lists what the admin needs.' }, { id: 'AC-2', text: 'The button goes to the consent screen' }, { id: 'AC-3', text: 'A failed consent says why' }];
  const row = (id, title, state = 'pass', text = 'PASS (QA 4)') => ({ id, title, state, text, evidence: '' });
  // full match: marks, quotes, punctuation and case aside; one more R row the ticket does not list
  const full = u.statesOf({ criteria, acceptance: [row('R-01', 'the **Before you connect** page lists what the admin needs'), row('R-02', 'The button goes to the consent screen.'), row('R-03', 'A failed consent says why'), row('R-04', 'Logs name the account', 'partial', 'PARTIAL (QA 9)')] });
  assert.deepStrictEqual(full.map(r => [r.id, r.also, r.state]), [['AC-1', 'R-01', 'ok'], ['AC-2', 'R-02', 'ok'], ['AC-3', 'R-03', 'ok'], ['R-04', '', 'open']]);
  assert.strictEqual(u.progressOf(full).verified, '3 of 4 verified');
  // partial overlap: only the row whose words are the criterion's merges
  const part = u.statesOf({ criteria, acceptance: [row('R-01', 'A failed consent says why'), row('R-02', 'Something else entirely')] });
  assert.deepStrictEqual(part.map(r => [r.id, r.also, r.state]), [['AC-1', '', 'open'], ['AC-2', '', 'open'], ['AC-3', 'R-01', 'ok'], ['R-02', '', 'ok']]);
  // no overlap: both lists stay
  const none = u.statesOf({ criteria, acceptance: [row('R-01', 'Other words one'), row('R-02', 'Other words two')] });
  assert.deepStrictEqual(none.map(r => r.id), ['AC-1', 'AC-2', 'AC-3', 'R-01', 'R-02']);
  // an R row with no words merges with nothing, by position least of all; one naming the id does
  const bare = u.statesOf({ criteria, acceptance: [row('R-01', ''), row('R-02', 'Covers AC-2')] });
  assert.deepStrictEqual(bare.map(r => [r.id, r.also, r.bare]), [['AC-1', '', false], ['AC-2', 'R-02', false], ['AC-3', '', false], ['R-01', '', true]]);
  // reordered: each finds its own
  const turned = u.statesOf({ criteria, acceptance: [row('R-01', 'A failed consent says why', 'fail', 'FAIL'), row('R-02', 'The "Before you connect" page lists what the admin needs'), row('R-03', 'The button goes to the consent screen')] });
  assert.deepStrictEqual(turned.map(r => [r.id, r.also, r.state]), [['AC-1', 'R-02', 'ok'], ['AC-2', 'R-03', 'ok'], ['AC-3', 'R-01', 'open']]);
  // the shorter is how the longer begins, four words or more; three words are not enough
  assert.deepStrictEqual([u.sameAs({ id: 'AC-9', text: 'The export streams its rows' }, { id: 'R-1', text: 'The export streams its rows, a page at a time' }), u.sameAs({ id: 'AC-9', text: 'The export streams' }, { id: 'R-1', text: 'The export streams its rows' })], [true, false]);
  // one requirement said two ways (N-S4): the same number and the same lead of four words or more
  // merge; the same lead under another number, or the same number with another lead, do not
  const twice = [
    [{ id: 'AC-2', text: 'The button sends the admin to Microsoft\'s v2 admin consent endpoint' }, { id: 'R-02', text: 'The button sends the admin to https://login.example.test/adminconsent' }, true],
    [{ id: 'AC-2', text: 'The button sends the admin to Microsoft\'s v2 admin consent endpoint' }, { id: 'R-03', text: 'The button sends the admin to https://login.example.test/adminconsent' }, false],
    [{ id: 'AC-2', text: 'The button sends the admin to the consent page' }, { id: 'R-02', text: 'A failed consent says why' }, false],
    [{ id: 'AC-2', text: 'The button sends it' }, { id: 'R-02', text: 'The button sends nothing' }, false],
  ];
  for (const [c, o, want] of twice) assert.strictEqual(u.aliases([c], [o]).get(c.id) === o.id, want, `${c.id} / ${o.id}`);
  const ns4 = u.statesOf({ criteria: [{ id: 'AC-1', text: 'A failed consent says why' }, { id: 'AC-2', text: 'The button sends the admin to Microsoft\'s v2 admin consent endpoint' }],
    acceptance: [row('R-01', 'A failed consent says why'), row('R-02', 'The button sends the admin to https://login.example.test/adminconsent')] });
  assert.deepStrictEqual(ns4.map(r => [r.id, r.also, r.state]), [['AC-1', 'R-01', 'ok'], ['AC-2', 'R-02', 'ok']]);
  // QA verdicts under the other id carry over too, and a question on it is the criterion's
  const qa = u.statesOf({ criteria, qa: [{ run: 4, criteria: [{ id: 'R-01', verdict: 'pass', text: 'PASS', title: 'A failed consent says why' }] }], questions: [{ ref: 'R-01', text: 'R-01: keep the old words?' }] });
  assert.deepStrictEqual(qa.map(r => [r.id, r.also, r.state]), [['AC-1', '', 'open'], ['AC-2', '', 'open'], ['AC-3', 'R-01', 'you']]);
  assert.deepStrictEqual([u.wordsFor(full, 'R-02'), u.wordsFor(full, 'AC-2'), u.wordsFor(bare, 'R-01'), u.wordsFor(full, 'R-99')], ['The button goes to the consent screen', 'The button goes to the consent screen', '', '']);
});

test('ciOf with the server\'s answer: Ready once it can merge, else the reason; merged and closed stay; without it the checks, else Open', () => {
  const texts = [u.ciOf({ state: 'open' }, ''), u.ciOf({ state: 'open', ci: 'passing' }, 'changes requested (rev)'), u.ciOf({ state: 'open' }, 'a draft'), u.ciOf({ state: 'merged' }, 'checks failing'),
    u.ciOf({ state: 'open', ci: 'passing' }, null), u.ciOf({ state: 'open' }, null), u.ciOf({ state: 'open' })];
  assert.deepStrictEqual(texts.map(c => [c.text, c.tone]), [['Ready', 'ok'], ['Changes requested (rev)', 'you'], ['A draft', 'idle'], ['Merged', 'ok'], ['CI passed', 'ok'], [u.UNREAD, 'idle'], [u.UNREAD, 'idle']]);
});

test('readRow: a board PR the PR routes read is their row, so the Merge tab\'s rule can run; one never read is none', () => {
  const tests = [
    { name: 'never read', pr: { url: 'u', state: 'OPEN', ci: 'green' }, want: null },
    { name: 'changes requested', pr: { url: 'u', state: 'OPEN', read: true, reviewDecision: 'CHANGES_REQUESTED', checks: 'green', mergeable: 'MERGEABLE', mergeState: 'BLOCKED', title: 'Rename', readAt: 't' },
      want: { url: 'u', title: 'Rename', state: 'OPEN', draft: false, reviewDecision: 'CHANGES_REQUESTED', reviewers: [], checks: 'green', mergeable: 'MERGEABLE', mergeState: 'BLOCKED', fetchedAt: 't' } },
    { name: 'approved by a reviewer where no decision is required', pr: { url: 'u', state: 'open', read: true, approved: true, draft: true },
      want: { url: 'u', title: '', state: 'OPEN', draft: true, reviewDecision: '', reviewers: [{ state: 'APPROVED' }], checks: '', mergeable: '', mergeState: '', fetchedAt: '' } },
    { name: 'approved by its decision', pr: { url: 'u', state: 'OPEN', read: true, approved: true, reviewDecision: 'APPROVED' },
      want: { url: 'u', title: '', state: 'OPEN', draft: false, reviewDecision: 'APPROVED', reviewers: [], checks: '', mergeable: '', mergeState: '', fetchedAt: '' } },
  ];
  for (const t of tests) assert.deepStrictEqual(u.readRow(t.pr), t.want, t.name);
  assert.deepStrictEqual([u.ciOf({ state: 'open' }, '', { approved: true }), u.ciOf({ state: 'open' }, '')].map(c => c.text), ['Approved', 'Ready']);
});

test('what the data names maps a row to its criterion before the words do; a leading article is no difference; nothing looser', () => {
  const criteria = [{ id: 'AC-1', text: 'The button sends the admin to the vendor\'s consent page' }, { id: 'AC-2', text: 'docs.example.test setup page and the status page say the same' }, { id: 'AC-3', text: 'A failed consent says why' }];
  const row = (id, title, evidence = '', state = 'pass', text = 'PASS (QA 4)') => ({ id, title, state, text, evidence });
  // a leading article aside, the words are the same: one row
  const article = u.statesOf({ criteria, acceptance: [row('R-02', 'The docs.example.test setup page and the status page say the same')] });
  assert.deepStrictEqual(article.map(r => [r.id, r.also, r.state]), [['AC-1', '', 'open'], ['AC-2', 'R-02', 'ok'], ['AC-3', '', 'open']]);
  // the same beginning, then a name in one and an address in the other: under the same number it is
  // one requirement said two ways (N-S4); under another number both stay
  const apart = u.statesOf({ criteria, acceptance: [row('R-01', 'The button sends the admin to https://login.example.test/consent')] });
  assert.deepStrictEqual(apart.map(r => [r.id, r.also]), [['AC-1', 'R-01'], ['AC-2', ''], ['AC-3', '']]);
  const apartToo = u.statesOf({ criteria, acceptance: [row('R-05', 'The button sends the admin to https://login.example.test/consent')] });
  assert.deepStrictEqual(apartToo.map(r => [r.id, r.also]), [['AC-1', ''], ['AC-2', ''], ['AC-3', ''], ['R-05', '']]);
  // ...unless the row says which criterion it is, in any column: its evidence, its verdict, the plan's line for it
  const byEvidence = u.statesOf({ criteria, acceptance: [row('R-01', 'The button sends the admin to https://login.example.test/consent', 'Covers AC-1; seen in QA 4')] });
  assert.deepStrictEqual(byEvidence.map(r => [r.id, r.also, r.state]), [['AC-1', 'R-01', 'ok'], ['AC-2', '', 'open'], ['AC-3', '', 'open']]);
  const byVerdict = u.statesOf({ criteria, acceptance: [row('R-01', 'Sends the admin on', '', 'pass', 'PASS (AC-1, QA 4)')] });
  assert.deepStrictEqual(byVerdict.map(r => [r.id, r.also]), [['AC-1', 'R-01'], ['AC-2', ''], ['AC-3', '']]);
  const byPlan = u.statesOf({ criteria, acceptance: [row('R-01', '')], named: [{ id: 'R-01', text: 'Consent redirect (AC-1)' }] });
  assert.deepStrictEqual(byPlan.map(r => [r.id, r.also]), [['AC-1', 'R-01'], ['AC-2', ''], ['AC-3', '']]);
  // the criterion naming the row counts too
  const byCrit = u.statesOf({ criteria: [{ id: 'AC-1', text: 'Consent redirect works (R-07)' }], acceptance: [row('R-07', 'Something worded otherwise')] });
  assert.deepStrictEqual(byCrit.map(r => [r.id, r.also]), [['AC-1', 'R-07']]);
  // what is named wins over words that would pair it elsewhere; never by number
  const wins = u.statesOf({ criteria, acceptance: [row('R-03', 'A failed consent says why', 'see AC-1'), row('R-01', 'Other words entirely')] });
  assert.deepStrictEqual(wins.map(r => [r.id, r.also]), [['AC-1', 'R-03'], ['AC-2', ''], ['AC-3', ''], ['R-01', '']]);
  // a row naming several criteria maps to none by that; its words still may
  const several = u.statesOf({ criteria, acceptance: [row('R-09', 'A failed consent says why', 'with AC-1 and AC-2')] });
  assert.deepStrictEqual(several.map(r => [r.id, r.also]), [['AC-1', ''], ['AC-2', ''], ['AC-3', 'R-09']]);
  // shownId: the id the list shows a folded row under
  assert.deepStrictEqual([u.shownId(byEvidence, 'R-01'), u.shownId(byEvidence, 'AC-1'), u.shownId(byEvidence, 'R-99'), u.shownId([], 'R-01')], ['AC-1', 'AC-1', 'R-99', 'R-01']);
});

test('leadRef takes off a leading reference', () => {
  const cases = [
    [['(AC-2): The button goes on'], { ref: 'AC-2', words: 'The button goes on' }],
    [['(AC-2) The button goes on'], { ref: 'AC-2', words: 'The button goes on' }],
    [['(AC-2)'], { ref: 'AC-2', words: '' }],
    [['AC-2: The button goes on', ['AC-2']], { ref: 'AC-2', words: 'The button goes on' }],
    [['AC-2 - The button goes on', ['AC-2']], { ref: 'AC-2', words: 'The button goes on' }],
    [['AC-2: The button goes on'], { ref: '', words: 'AC-2: The button goes on' }],
    [['API-2 is slow', ['AC-2']], { ref: '', words: 'API-2 is slow' }],
  ];
  for (const [args, want] of cases) assert.deepStrictEqual(u.leadRef(...args), want, args[0]);
});

const SKILL_HANDOFF = '# Hand-off\n\n## Acceptance\n\n| ID | Verdict | Evidence |\n|---|---|---|\n| R-01 (AC-1) | PASS | qa-1 |\n| R-02 (AC-2) | PASS | qa-1 |\n| R-03 | UNVERIFIED | none |\n';
const SKILL_PLAN = '# Plan\n\n## Requirements\n- R-01 (AC-1): The button sends the admin to https://login.example.test/consent\n- R-02 (AC-2): Members never see the button\n- R-03: Proposed: audit line\n';

test('the skill\'s forms fold and read as words', () => {
  const rows = u.statesOf({ criteria: u.criteriaOf('## Acceptance criteria\n- The admin is sent on\n- A member is not\n- An audit line is written\n'), acceptance: handoffutil.parseHandoff(SKILL_HANDOFF).acceptance, named: u.criteriaOf(SKILL_PLAN) });
  assert.deepStrictEqual(rows.map(r => [r.id, r.also, r.state]), [['AC-1', 'R-01', 'ok'], ['AC-2', 'R-02', 'ok'], ['AC-3', '', 'open'], ['R-03', '', 'open']]);
  assert.strictEqual(u.progressOf(rows).verified, '2 of 4 verified');
});

test('with no criteria of the ticket\'s own, a row\'s words are never its reference', () => {
  const rows = u.statesOf({ criteria: [], acceptance: handoffutil.parseHandoff(SKILL_HANDOFF).acceptance, named: u.criteriaOf(SKILL_PLAN) });
  assert.deepStrictEqual(rows.map(r => [r.id, r.short]), [['R-01', 'The button sends the admin to https://login.example.test/consent'], ['R-02', 'Members never see the button'], ['R-03', 'Proposed: audit line']]);
});

test('runSplit lays a run against the Ticket\'s criteria: criteria under the shown id, checks, and what the run left out', () => {
  const ticket = [{ id: 'AC-1', also: 'R-01' }, { id: 'AC-2', also: '' }, { id: 'AC-3', also: 'R-03', dropped: true }, { id: 'R-09', also: '' }];
  const run = [{ id: 'R-01', title: 'AC-1: a' }, { id: 'R-02', title: 'AC-2: b' }, { id: 'GATE-1', title: 'Lint' }, { id: 'R-03', title: 'c' }];
  const s = u.runSplit(ticket, run);
  assert.deepStrictEqual([s.known, s.criteria.map(r => [r.id, r.shown]), s.checks.map(r => r.id), s.missing], [true, [['R-01', 'AC-1'], ['R-02', 'AC-2'], ['R-03', 'AC-3']], ['GATE-1'], ['R-09']]);
  const none = u.runSplit(null, run);
  assert.deepStrictEqual([none.known, none.criteria.map(r => [r.id, r.shown]), none.checks, none.missing], [false, [['R-01', 'R-01'], ['R-02', 'R-02'], ['GATE-1', 'GATE-1'], ['R-03', 'R-03']], [], []]);
});

test('criteriaRead: the criteria are known once the description (or brief) and the docs are read', () => {
  const cases = [
    [{ loading: false }, true],
    [{ loading: true, docs: {}, issue: { summary: 'x' } }, false],
    [{ loading: true, docs: {}, issue: { description: '' } }, true],
    [{ loading: true, docs: null, issue: { description: 'd' } }, false],
    [{ loading: true, noTicket: true, docs: {}, brief: { markdown: 'b' } }, true],
    [null, false],
  ];
  for (const [ctx, want] of cases) assert.strictEqual(u.criteriaRead(ctx), want, JSON.stringify(ctx));
});
