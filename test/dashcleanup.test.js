// Tests for web/dashutil.js's helpers of the Board's Clean up: the tickets it looks at, in the Board's
// order, its header button's label, the dialog's line on what goes, each row's plan and outcome, the
// run's toast and the lines of JSON its answers stream. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { CLEANUP_LOST, END_KEPT, END_KEPT_BY, cleanupCandidates, cleanupLabel, cleanupWhat, cleanupGoes, cleanupLane, endLines, endSummary, cleanupPlan, cleanupOutcome, cleanupSummary, jsonLines } =
  require('../web/dashutil.js');
const wbprofile = require('../web/profile.js');
const PROFILE = require('./fixtures/profile.json');
// The profile the helpers read: the example's, everything on, its tool tix, its merged lane Ready
// to Ship and its staged lane Released.
wbprofile.set(PROFILE);
test.after(() => wbprofile.reset());

const NOW = Date.now();
const day = n => new Date(NOW - n * 86400000).toISOString().slice(0, 10);
const ticket = (key, status, o = {}) => ({ key, title: 'Work on ' + key, status, flags: [], sessions: [], repos: [], completed: day(1), ...o });
const flagged = (key, status, o = {}) => ticket(key, status, { flags: ['cleanup'], ...o });

test('the candidates are the tickets flagged cleanup, lane by lane in the Board\'s order, old ones too', () => {
  const data = {
    tickets: [
      flagged('PROJ-1', 'done', { completed: day(2) }),
      flagged('PROJ-2', 'merged', { jira: { status: 'Released' } }),
      ticket('PROJ-3', 'done'),
      flagged('PROJ-4', 'merged', { jira: { status: 'Ready to Ship' } }),
      flagged('PROJ-5', 'done', { completed: day(40) }), // older than the Done lane shows
      flagged('PROJ-6', 'done', { completed: day(1) }),
      ticket('PROJ-7', 'in-review', { flags: ['review-stale'] }),
    ],
    sessions: [{ id: 'x', state: 'idle' }],
    todo: { issues: [{ key: 'PROJ-8', summary: 'To do' }] },
  };
  assert.deepStrictEqual(cleanupCandidates(data).map(t => t.key), ['PROJ-4', 'PROJ-2', 'PROJ-6', 'PROJ-1', 'PROJ-5']);
  assert.deepStrictEqual(cleanupCandidates(data, new Map([['PROJ-4', 'done']])).map(t => t.key), ['PROJ-2', 'PROJ-4', 'PROJ-6', 'PROJ-1', 'PROJ-5'],
    'a move on its way puts a card in its lane to be');
  assert.deepStrictEqual(cleanupCandidates({ tickets: [ticket('PROJ-3', 'done')] }), []);
  assert.deepStrictEqual(cleanupCandidates(null), []);
});

test('the button says how many tickets it looks at, and why it is off at none', () => {
  assert.deepStrictEqual(cleanupLabel(0), { text: 'Clean up 0', tip: 'No finished ticket has a workspace left' });
  assert.deepStrictEqual(cleanupLabel(3), { text: 'Clean up 3', tip: 'Clean up the 3 finished tickets that keep a workspace, as the refresh closes one out: ' +
    'idle terminals killed, its workspace removed, and a merged one marked done; it shows what goes and asks first' });
  assert.match(cleanupLabel(1).tip, /^Clean up the finished ticket that keeps a workspace/);
});

test('the dialog says what a cleanup removes in one line, and all of it, an icon a line, in the profile\'s words for the docs folder (Z5-15)', () => {
  assert.strictEqual(cleanupWhat(), 'Removes each workspace and its merged branches; nothing is forced.');
  assert.deepStrictEqual(cleanupGoes().map(([, words]) => words), ['Its idle terminals', 'Its space, with the docs and captures in its ticket-docs',
    'Its worktrees, and its branches once merged', 'Its Agent tab conversations', 'Its review, set aside first', 'Its editor drafts', 'A queued pull', 'Its hold on the dev env']);
  assert.ok(cleanupGoes().every(([icon]) => /^[a-z-]+$/.test(icon)));
});

// BELONGINGS are what a preview of PROJ-1 lists beyond its tool's clean, as the server words them:
// each kind a thing the ticket holds.
const BELONGINGS = [
  { kind: 'terminals', what: '2 terminals', names: ['PROJ-1-1', 'PROJ-1-sh-1'], goes: true, live: true },
  { kind: 'outside', what: 'a claude outside its terminals', names: ['claude (pid 42) works on PROJ-1 outside Workbench, in ~/ws/PROJ-1'], goes: false, why: 'Workbench never ends it: end it where it runs' },
  { kind: 'jobs', what: '1 running job', names: ['Agent tab: Plan the worker change'], goes: true, live: true, busy: true, note: '1 Agent tab answer being written in its workspace' },
  { kind: 'devenv', what: 'its hold on the dev lock', goes: true, live: true, note: 'the lock goes to the next waiter' },
  { kind: 'chats', what: '1 Agent tab conversation', names: ['Why does the API retry?'], goes: true },
  { kind: 'answering', what: '1 Agent tab conversation being answered', names: ['Plan the worker change'], goes: true, live: true, note: 'its answer is stopped first' },
  { kind: 'review', what: 'a review of 3 comments (1 draft) and 1 round (1 queued)', goes: true, note: 'set aside in the ticket tool\'s backups first' },
  { kind: 'marks', what: '1 board mark of its terminals', names: ['tmux:PROJ-1-sh-1'], goes: true, live: true },
];

test('what else a ticket leaves shows a line per kind, its names after its count, and live work stays while End sessions is off', () => {
  assert.deepStrictEqual(endLines(BELONGINGS).map(l => [l.kind, l.goes, l.busy, l.why]), [
    ['terminals', true, false, ''], ['outside', false, false, 'Workbench never ends it: end it where it runs'], ['jobs', true, true, ''],
    ['devenv', true, false, ''], ['chats', true, false, ''], ['answering', true, false, ''], ['review', true, false, ''], ['marks', true, false, ''],
  ]);
  assert.strictEqual(endLines(BELONGINGS)[0].text, '2 terminals: PROJ-1-1, PROJ-1-sh-1');
  assert.strictEqual(endLines(BELONGINGS)[6].text, 'a review of 3 comments (1 draft) and 1 round (1 queued)');
  const kept = endLines(BELONGINGS, { live: false });
  assert.deepStrictEqual(kept.filter(l => !l.goes).map(l => [l.kind, l.why]), [
    ['terminals', END_KEPT], ['outside', 'Workbench never ends it: end it where it runs'], ['jobs', END_KEPT],
    ['devenv', 'its sessions run on, and may still use it'], ['answering', 'End sessions is off, so its answer is written on'],
    ['marks', 'kept with its terminals, which run on'],
  ], 'what End sessions keeps says why, kind by kind; the other conversations go all the same');
  assert.deepStrictEqual(Object.keys(END_KEPT_BY), ['devenv', 'answering', 'marks']);
  assert.deepStrictEqual(endLines(null), []);
  assert.deepStrictEqual(endLines([{ kind: 'x' }]), [], 'a kind without words shows nothing');
});

test('an outcome sums up what went, and what stayed with why, each kind one item of the list', () => {
  const ended = BELONGINGS.map(b => (b.kind === 'devenv' ? { ...b, goes: false, why: 'tix lock revoke PROJ-1 --to none failed: the queue is busy' }
    : b.kind === 'answering' ? { ...b, goes: false, why: 'End sessions is off, so its answer is written on' } : b));
  assert.deepStrictEqual(endSummary(ended), {
    went: 'ended 2 terminals, 1 running job, 1 Agent tab conversation, a review of 3 comments (1 draft) and 1 round (1 queued) and 1 board mark of its terminals',
    kept: 'kept a claude outside its terminals (Workbench never ends it: end it where it runs); its hold on the dev lock (tix lock revoke PROJ-1 --to none failed: ' +
      'the queue is busy); 1 Agent tab conversation being answered (End sessions is off, so its answer is written on)',
  });
  const waits = [{ kind: 'devenv', what: 'its place in the dev lock\'s queue (#1)', goes: true }, { kind: 'names', what: 'the numbering of its session names (PROJ-1-N)', goes: true }];
  assert.strictEqual(endSummary(waits).went, 'ended its place in the dev lock\'s queue (#1) and the numbering of its session names (PROJ-1-N)',
    'no comma inside a kind breaks the list');
  assert.deepStrictEqual(endSummary([]), { went: '', kept: '' });
});

test('a row\'s plan and outcome list what else of the ticket goes, or stays and why', () => {
  const dry = [{ cmd: 'tix clean PROJ-1 --dry-run', exitCode: 0, output: 'PROJ-1 clean would:\n  nothing to remove' }];
  const line = { key: 'PROJ-1', ok: true, steps: dry, sessions: ['PROJ-1-1'], markDone: false, belongings: BELONGINGS.filter(b => b.kind !== 'jobs') };
  assert.strictEqual(cleanupPlan(ticket('PROJ-1', 'done'), line).tool, 0, 'the tool\'s "nothing to remove" is words, not a line of its list');
  assert.strictEqual(cleanupPlan(ticket('PROJ-1', 'done'), line).goes, 'nothing to remove\nkills PROJ-1-1\n' +
    'keeps a claude outside its terminals: claude (pid 42) works on PROJ-1 outside Workbench, in ~/ws/PROJ-1 (Workbench never ends it: end it where it runs)\n' +
    'ends its hold on the dev lock\nends 1 Agent tab conversation: Why does the API retry?\n' +
    'ends 1 Agent tab conversation being answered: Plan the worker change\nends a review of 3 comments (1 draft) and 1 round (1 queued)\n' +
    'ends 1 board mark of its terminals: tmux:PROJ-1-sh-1');
  assert.strictEqual(cleanupOutcome(ticket('PROJ-1', 'done'), { key: 'PROJ-1', ok: true, markDone: true, belongings: [BELONGINGS[3], BELONGINGS[4]] }).text,
    'Cleaned up and marked done; ended its hold on the dev lock and 1 Agent tab conversation');
});

test('a row names its lane as the Board does', () => {
  assert.deepStrictEqual([ticket('PROJ-1', 'done'), ticket('PROJ-2', 'merged', { jira: { status: 'Released' } }), ticket('PROJ-3', 'merged')].map(cleanupLane),
    ['Done', 'Released', 'Ready to Ship']);
});

test('a row\'s plan is what the dry run lists and the terminals killed, then whether it is marked done, or why not', () => {
  const dry = (key, lines) => [{ cmd: `tix clean ${key} --dry-run`, exitCode: 0, output: [`${key} clean would:`, ...lines].join('\n') }];
  const lines = ['  web: remove ~/ws/PROJ-1/web (wtg delete)', '  web: delete merged branch me/PROJ-1', '  space: remove ~/ws/PROJ-1/ticket-docs: 2 docs'];
  assert.deepStrictEqual(cleanupPlan(ticket('PROJ-1', 'done'), { key: 'PROJ-1', ok: true, steps: dry('PROJ-1', lines), sessions: ['PROJ-1-sh-1', 'PROJ-1-2'], markDone: false }), {
    ok: true, goes: 'web: remove ~/ws/PROJ-1/web (wtg delete)\nweb: delete merged branch me/PROJ-1\nspace: remove ~/ws/PROJ-1/ticket-docs: 2 docs\nkills PROJ-1-sh-1, PROJ-1-2', then: '', tool: 3,
  });
  for (const path of ['/Users/Shared/spaces/PROJ-1/web', '/home/build/spaces/PROJ-1/web']) { // the server shows the home directory as ~; a row guesses none
    assert.strictEqual(cleanupPlan(ticket('PROJ-1', 'done'), { key: 'PROJ-1', ok: true, steps: dry('PROJ-1', [`  web: remove ${path} (wtg delete)`]), markDone: false }).goes,
      `web: remove ${path} (wtg delete)`);
  }
  const staged = ticket('PROJ-2', 'merged', { jira: { status: 'Released' } });
  assert.deepStrictEqual(cleanupPlan(staged, { key: 'PROJ-2', ok: true, steps: dry('PROJ-2', []), sessions: [], markDone: true }),
    { ok: true, goes: 'nothing to remove', then: 'marks it done', tool: 0 });
  assert.deepStrictEqual(cleanupPlan(ticket('PROJ-3', 'merged'), { key: 'PROJ-3', ok: true, steps: dry('PROJ-3', ['  web: delete merged branch me/PROJ-3']), markDone: false }),
    { ok: true, goes: 'web: delete merged branch me/PROJ-3', then: 'stays in Ready to Ship until Jira has it done', tool: 1 });
  assert.deepStrictEqual(cleanupPlan(ticket('PROJ-4', 'done'), { key: 'PROJ-4', ok: false, reason: 'claude in PROJ-4-1 is busy', steps: dry('PROJ-4', []) }),
    { ok: false, goes: 'claude in PROJ-4-1 is busy', then: '' });
  assert.deepStrictEqual(cleanupPlan(ticket('PROJ-5', 'done'), null), { ok: false, goes: 'it cannot be cleaned up now', then: '' });
});

test('a row\'s outcome says it was cleaned up, and marked done or where it stays, or why not in the tool\'s words', () => {
  assert.deepStrictEqual(cleanupOutcome(ticket('PROJ-1', 'done'), { key: 'PROJ-1', ok: true }), { ok: true, text: 'Cleaned up' });
  assert.deepStrictEqual(cleanupOutcome(ticket('PROJ-2', 'merged'), { key: 'PROJ-2', ok: true, markDone: true }), { ok: true, text: 'Cleaned up and marked done' });
  assert.deepStrictEqual(cleanupOutcome(ticket('PROJ-3', 'merged'), { key: 'PROJ-3', ok: true, markDone: false }),
    { ok: true, text: 'Cleaned up; stays in Ready to Ship until Jira has it done' });
  assert.deepStrictEqual(cleanupOutcome(ticket('PROJ-4', 'done'), { key: 'PROJ-4', ok: false, reason: 'web: uncommitted changes in ~/ws/PROJ-4/web' }),
    { ok: false, text: 'web: uncommitted changes in ~/ws/PROJ-4/web' });
  assert.deepStrictEqual(cleanupOutcome(ticket('PROJ-5', 'done'), null), { ok: false, text: 'Not cleaned up: the cleanup gave no answer for it' });
});

test('a row whose clean failed after its terminals were killed says they were', () => {
  const failed = (killed, reason = 'git worktree remove PROJ-1 did not finish:; ~/ws/PROJ-1/web: device busy') => ({ key: 'PROJ-1', ok: false, reason, killed });
  assert.deepStrictEqual(cleanupOutcome(ticket('PROJ-1', 'done'), failed(['PROJ-1-sh-1'])),
    { ok: false, text: 'git worktree remove PROJ-1 did not finish:; ~/ws/PROJ-1/web: device busy; its terminal PROJ-1-sh-1 was killed' });
  assert.deepStrictEqual(cleanupOutcome(ticket('PROJ-1', 'done'), failed(['PROJ-1-sh-1', 'PROJ-1-2', 'PROJ-1-3'], 'cannot kill its terminals: no server')),
    { ok: false, text: 'cannot kill its terminals: no server; its terminals PROJ-1-sh-1, PROJ-1-2 and PROJ-1-3 were killed' });
  assert.strictEqual(cleanupOutcome(ticket('PROJ-1', 'done'), failed([])).text, 'git worktree remove PROJ-1 did not finish:; ~/ws/PROJ-1/web: device busy');
  assert.strictEqual(cleanupSummary([failed(['PROJ-1-sh-1'])]), 'PROJ-1 not: git worktree remove PROJ-1 did not finish:; ~/ws/PROJ-1/web: device busy; its terminal PROJ-1-sh-1 was killed');
  assert.strictEqual(cleanupSummary([failed(['PROJ-1-sh-1']), { key: 'PROJ-2', ok: false, reason: 'busy', killed: [] }, { ...failed(['PROJ-3-sh-1']), key: 'PROJ-3' }]),
    '3 not cleaned up, the terminals of PROJ-1 and PROJ-3 killed');
});

test('the run\'s toast names what it cleaned up and what it did not', () => {
  assert.strictEqual(cleanupSummary([{ key: 'PROJ-1', ok: true }, { key: 'PROJ-2', ok: true }]), 'Cleaned up PROJ-1 and PROJ-2');
  assert.strictEqual(cleanupSummary([{ key: 'PROJ-1', ok: true }, { key: 'PROJ-3', ok: false, reason: 'web: uncommitted changes\nmore' }]),
    'Cleaned up PROJ-1; PROJ-3 not: web: uncommitted changes');
  assert.strictEqual(cleanupSummary([1, 2, 3].map(n => ({ key: 'PROJ-' + n, ok: true })).concat([{ key: 'PROJ-4' }, { key: 'PROJ-5' }])),
    'Cleaned up 3 tickets; 2 not cleaned up');
  assert.strictEqual(cleanupSummary([]), 'Nothing was cleaned up');
});

test('the toast of a run whose answer broke off says the server may still be cleaning up the rest', () => {
  assert.strictEqual(cleanupSummary([{ key: 'PROJ-1', ok: true }], 2), 'Cleaned up PROJ-1; no answer for 2 tickets: the connection broke, and the server may still be cleaning them up');
  assert.strictEqual(cleanupSummary([], 1), 'No answer for 1 ticket: the connection broke, and the server may still be cleaning it up');
  assert.match(CLEANUP_LOST, /^No answer: the connection broke, and the server may still be cleaning it up/);
});

test('the lines of JSON a stream gave come out whole, the one not ended yet kept for the next read', () => {
  assert.deepStrictEqual(jsonLines('{"key":"PROJ-1"}\n{"key":"PR'), { lines: [{ key: 'PROJ-1' }], rest: '{"key":"PR' });
  assert.deepStrictEqual(jsonLines('{"key":"PR' + 'OJ-2"}\n'), { lines: [{ key: 'PROJ-2' }], rest: '' });
  assert.deepStrictEqual(jsonLines('{"key":"PROJ-3"}', true), { lines: [{ key: 'PROJ-3' }], rest: '' });
  assert.deepStrictEqual(jsonLines('not json\n\n{"key":"PROJ-4"}\n', true), { lines: [{ key: 'PROJ-4' }], rest: '' });
  assert.deepStrictEqual(jsonLines('', true), { lines: [], rest: '' });
});

test('the Clean up dialog names all its one action does, and says what stays for a ticket it marks done', () => {
  const { cleanLabel, cleanTitle, cleanDoneNote } = require('../web/dashutil.js');
  assert.deepStrictEqual([cleanTitle('PROJ-13'), cleanTitle('')], ['Clean up PROJ-13', 'Clean up workspace']);
  assert.deepStrictEqual([cleanLabel(), cleanLabel({ done: true }), cleanLabel({ merge: true }), cleanLabel({ force: true }), cleanLabel({ done: true, force: true })],
    ['Clean up', 'Mark done & clean up', 'Move & clean up', 'Force clean up', 'Mark done & force clean up']);
  const pr = state => ({ pr: { state } });
  assert.strictEqual(cleanDoneNote({ repos: [pr('OPEN')] }), 'Its PR is still open; cleaning up marks the ticket done and removes its workspace. The branch and the PR stay.');
  assert.strictEqual(cleanDoneNote({ repos: [pr('OPEN'), pr('OPEN'), pr('MERGED')] }), 'Its 2 PRs are still open; cleaning up marks the ticket done and removes its workspace. The branches and the PRs stay.');
  assert.strictEqual(cleanDoneNote({ repos: [] }), 'It is not merged yet; cleaning up marks the ticket done and removes its workspace. Its unmerged branches stay.');
});

test('Park\'s toast says what its Undo restores', () => {
  assert.strictEqual(require('../web/dashutil.js').parkedText('PROJ-9', 'implementing'), `Parked PROJ-9 · Undo moves it back to ${wbprofile.statusLabel('implementing')}`);
});
