// Tests for web/dashutil.js, the terminal's and the dashboard's pure helpers. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  parseTicketKey, validModel, ticketPrompt, stateRank, bestState, relTime, ago, sessionLabel, groupByTicket,
  tmuxStates, chunkText, backoff, EFFORTS, REVIEW_EFFORTS, PLAN_EFFORTS, PLANNERS, PLANNER_EFFORTS, CODEX_EFFORTS, MODELS, modelNote,
  plannerValue, plannerEffort, optionLines, planFields, previewVars,
  TICKET_STATUSES, lanes, isFinished, laneOf, recentDone, boardLanes, cardSessions, prChips, prSummary, localOf, localSummary,
  killable, busyKillable, resumeCommand, refreshSummary, foldWarnings, refreshToasts, refreshNotice, bannerDismissed, everyText, autoCleanText, autoCleanTip,
  lastRefreshed, summaryCounts, menuLeft, splitTimes, hash,
  displayState, stateLabel, bestDisplayState, ticketStatus, untracked, openAction, paneAction, resumableOutside, projectSlug,
  sessionCwd, shellQuote, resumeLine, deadPane, sessionName, ownsTicket, withTicketSessions,
} = require('../web/dashutil.js');
const wbprofile = require('../web/profile.js');
const PROFILE = require('./fixtures/profile.json'), PROFILE_OFF = require('./fixtures/profile-off.json');
// The profile the helpers read: the example's, everything on; withProfile runs fn under another.
wbprofile.set(PROFILE);
test.after(() => wbprofile.reset());
const withProfile = (p, fn) => { wbprofile.set(p); try { return fn(); } finally { wbprofile.set(PROFILE); } };

test('withTicketSessions: a ticket\'s sessions named by id are the top-level ones of that id; whole ones stay, unknown ids go', () => {
  const live = { id: 'a', state: 'working' }, shell = { id: 'tmux:K-1-sh-1', state: 'idle' }, exited = { id: 'x', state: 'exited' };
  for (const [name, tickets, want] of [
    ['ids and an exited one', [{ key: 'K-1', sessions: ['a', exited, 'tmux:K-1-sh-1'] }], [[live, exited, shell]]],
    ['whole objects, as before', [{ key: 'K-1', sessions: [live, exited] }], [[live, exited]]],
    ['an id no longer at the top', [{ key: 'K-1', sessions: ['gone', 'a'] }], [[live]]],
    ['no sessions, and null', [{ key: 'K-1', sessions: [] }, { key: 'K-2', sessions: null }], [[], null]],
  ]) {
    const data = withTicketSessions({ sessions: [live, shell], tickets });
    assert.deepStrictEqual(data.tickets.map(t => t.sessions), want, name);
  }
  const data = withTicketSessions({ sessions: [live], tickets: [{ key: 'K-1', sessions: ['a'] }] });
  assert.strictEqual(data.tickets[0].sessions[0], live, 'the very object of the top-level list');
  assert.deepStrictEqual(withTicketSessions(null), null);
});

test('takes the ticket key out of a bare key or a Jira link', () => {
  for (const [input, want] of [
    ['ABC-123', 'ABC-123'],
    ['  abc-7 ', 'ABC-7'],
    ['ABC-123 fix the export', 'ABC-123'],
    ['ABC-12-claude', 'ABC-12'],
    ['https://example.atlassian.net/browse/ABC-123', 'ABC-123'],
    ['https://example.atlassian.net/browse/abc-123?focusedCommentId=9', 'ABC-123'],
    ['https://example.atlassian.net/jira/software/c/projects/ABC/boards/12?selectedIssue=ABC-77', 'ABC-77'],
    ['https://example.atlassian.net/jira/software/c/projects/ABC/issues/ABC-5', 'ABC-5'],
    ['https://jira-2.example.com/browse/XY2-9', 'XY2-9'],
  ]) assert.strictEqual(parseTicketKey(input), want, input);
});

test('finds no key in text or links that name no issue', () => {
  for (const input of ['', null, 'ABC', '123', 'A-1', 'fix the export', 'https://jira-2.example.com/jira/software/projects/ABC/boards/12',
    'https://example.atlassian.net/browse/', 'https://example.atlassian.net/jira/your-work?selectedIssue=nope']) {
    assert.strictEqual(parseTicketKey(input), null, String(input));
  }
});

test('accepts model aliases and full names only', () => {
  for (const m of ['opus', 'sonnet', 'claude-opus-5-5', 'opus[1m]', 'claude-sonnet-4.5']) assert.ok(validModel(m), m);
  for (const m of ['', 'opus 4', 'opus;rm', '$(x)', '-'.repeat(65)]) assert.ok(!validModel(m), m);
  assert.deepStrictEqual(EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('offers the model aliases and warns softly about other models', () => {
  assert.deepStrictEqual(MODELS, ['fable', 'opus', 'sonnet', 'haiku', 'opusplan', 'best']);
  for (const m of ['', '  ', ...MODELS, ' opus ', 'opus[1m]', 'sonnet[1m]', 'fable[1m]']) assert.strictEqual(modelNote(m), '', m);
  assert.match(modelNote('opsu'), /opsu.*not one of fable, opus, sonnet, haiku, opusplan or best/);
  assert.match(modelNote('claude-opus-5-5'), /full model name/i);
  assert.strictEqual(modelNote('opus 4'), '', 'an invalid model is an error, not a warning');
});

test('appends extra instructions to the ticket prompt after a blank line', () => {
  assert.strictEqual(ticketPrompt('ABC-1'), '/ticket:ticket ABC-1');
  assert.strictEqual(ticketPrompt('ABC-1', '  \n '), '/ticket:ticket ABC-1');
  assert.strictEqual(ticketPrompt('ABC-1', ' use the new API\nand test it\n'), '/ticket:ticket ABC-1\n\nuse the new API\nand test it');
  assert.strictEqual(ticketPrompt('nt-fix-login'), '/ticket:ticket nt-fix-login', 'a no-ticket item\'s, from its own preview');
});

test('says a review effort other than auto in the ticket prompt, before the extra instructions, as the server types it', () => {
  assert.deepStrictEqual(REVIEW_EFFORTS, ['auto', 'light', 'medium', 'high', 'max']);
  assert.strictEqual(ticketPrompt('ABC-1', '', 'light'), '/ticket:ticket ABC-1\n\nReview effort: light');
  assert.strictEqual(ticketPrompt('nt-fix-login', ' be quick ', 'max'), '/ticket:ticket nt-fix-login\n\nReview effort: max\n\nbe quick');
  assert.strictEqual(ticketPrompt('ABC-1', 'be quick', 'auto'), '/ticket:ticket ABC-1\n\nbe quick', 'auto adds nothing');
  withProfile({ ...PROFILE, previews: { ...PROFILE.previews, ticketStart: 'Take {key} up at review {review}', ticketStartReview: 'Take {key} up at review {review}' } }, () => {
    assert.strictEqual(ticketPrompt('ABC-1', '', 'high'), 'Take ABC-1 up at review high', 'a prompt that places {review} takes no line');
    assert.strictEqual(ticketPrompt('ABC-1'), 'Take ABC-1 up at review auto');
  });
  withProfile(PROFILE_OFF, () => {
    assert.match(ticketPrompt('ABC-1', 'x', 'medium'), /judge that by the change's risk\.\n5\. [^]*\n\nReview effort: medium\n\nx$/);
  });
});

test('says the plan options in the ticket prompt after the review effort, one block, as the server types them', () => {
  assert.deepStrictEqual(PLAN_EFFORTS, ['auto', 'light', 'medium', 'high', 'max']);
  assert.deepStrictEqual(PLANNERS, ['session', 'fable', 'codex']);
  assert.deepStrictEqual(PLANNER_EFFORTS, { fable: EFFORTS, codex: [...EFFORTS, 'ultra'] });
  assert.deepStrictEqual(CODEX_EFFORTS, PLANNER_EFFORTS.codex);
  const all = { review: 'high', plan: 'max', planner: 'codex', plannerEffort: 'xhigh' };
  assert.strictEqual(ticketPrompt('ABC-1', '', all), '/ticket:ticket ABC-1\n\nReview effort: high\nPlan effort: max\nPlanner: codex at xhigh');
  assert.strictEqual(ticketPrompt('nt-fix-login', ' be quick ', { plan: 'light' }), '/ticket:ticket nt-fix-login\n\nPlan effort: light\n\nbe quick');
  assert.strictEqual(ticketPrompt('ABC-1', '', { planner: 'fable' }), '/ticket:ticket ABC-1\n\nPlanner: fable');
  assert.strictEqual(ticketPrompt('ABC-1', '', { review: 'light', planner: 'fable', plannerEffort: 'max' }), '/ticket:ticket ABC-1\n\nReview effort: light\nPlanner: fable at max');
  assert.strictEqual(ticketPrompt('ABC-1', 'x', { review: 'auto', plan: 'auto', planner: 'session' }), '/ticket:ticket ABC-1\n\nx', 'the defaults add nothing');
  const placing = 'Take {key} at plan {plan}, by {planner}{options}';
  withProfile({ ...PROFILE, previews: { ...PROFILE.previews, ticketStartOptions: placing, ticketStartNoTicketOptions: placing } }, () => {
    assert.strictEqual(ticketPrompt('ABC-1', '', all), 'Take ABC-1 at plan max, by codex at xhigh\n\nReview effort: high', 'a prompt that places {plan} and {planner} takes no line for them');
    assert.strictEqual(ticketPrompt('ABC-1', 'x', { plan: 'light' }), 'Take ABC-1 at plan light, by session\n\nx');
  });
  withProfile({ ...PROFILE, previews: { ...PROFILE.previews, ticketStartOptions: 'Take {key}: {review}, {plan}, {planner}' } }, () => {
    assert.strictEqual(ticketPrompt('ABC-1', '', all), 'Take ABC-1: high, max, codex at xhigh', 'one that places all three takes no {options}');
  });
  withProfile(PROFILE_OFF, () => {
    assert.match(ticketPrompt('ABC-1', 'x', all), /judge that by the change's risk\.\n5\. [^]*\n\nReview effort: high\nPlan effort: max\nPlanner: codex at xhigh\n\nx$/);
  });
});

test('says a planner, clamps its effort to the planner\'s, and sends the plan options but the defaults', () => {
  assert.deepStrictEqual([plannerValue(''), plannerValue('session', 'high'), plannerValue('fable'), plannerValue('codex', 'ultra')], ['session', 'session', 'fable', 'codex at ultra']);
  assert.strictEqual(plannerEffort('fable', 'ultra'), 'max', 'ultra going to Fable becomes max');
  assert.strictEqual(plannerEffort('codex', 'ultra'), 'ultra');
  assert.strictEqual(plannerEffort('codex', 'xhigh'), 'xhigh', 'an effort both take stays');
  assert.strictEqual(plannerEffort('session', 'high'), '', 'the session plans at its own effort');
  assert.strictEqual(plannerEffort('fable', ''), '', 'default stays default');
  assert.deepStrictEqual(optionLines({ review: 'max', plan: 'high', planner: 'fable' }, name => name === 'plan'), ['Review effort: max', 'Planner: fable'], 'but those placed');
  assert.deepStrictEqual(optionLines('light'), ['Review effort: light'], 'a string is the review effort');
  assert.deepStrictEqual(planFields({ plan: 'max', planner: 'codex', plannerEffort: 'ultra' }), { plan: 'max', planner: 'codex', plannerEffort: 'ultra' });
  assert.deepStrictEqual(planFields({ plan: 'auto', planner: 'session', plannerEffort: 'high' }), {}, 'auto, the session and its effort go as none');
  assert.deepStrictEqual(planFields({ planner: 'fable' }), { planner: 'fable' });
  assert.deepStrictEqual(previewVars('ABC-1', { planner: 'codex', plannerEffort: 'low' }),
    { key: 'ABC-1', key_lower: 'abc-1', session_id: '<its session id>', review: 'auto', plan: 'auto', planner: 'codex at low' });
});

test('words the ticket prompt as the server previews it for the key\'s kind, the built-in one with no skill to run', () => {
  withProfile(PROFILE_OFF, () => {
    const jira = ticketPrompt('ABC-1'), nt = ticketPrompt('nt-fix-login', 'start with the tests');
    assert.match(jira, /^Work on ABC-1 until it is ready for review, then stop\./);
    assert.match(jira, /It is the Jira issue ABC-1, which cannot be read from here/);
    assert.match(nt, /its brief, \/home\/me\/\.local\/share\/workbench\/docs\/nt-fix-login-brief\.md, stands in for one/);
    assert.match(nt, /qa\/nt-fix-login_before_<state>\.png/, 'the key in lower case for the captures');
    assert.ok(nt.endsWith('\n\nstart with the tests'), 'the extra instructions after a blank line');
  });
  withProfile({ ...PROFILE, previews: { ...PROFILE.previews, ticketStart: 'Take {key} up; the session is {session_id}' } }, () => {
    assert.strictEqual(ticketPrompt('ABC-1'), 'Take ABC-1 up; the session is <its session id>', 'a token the server fills once the session starts');
  });
});

test('orders states by urgency', () => {
  assert.ok(stateRank('waiting') < stateRank('working'));
  assert.ok(stateRank('idle') < stateRank('exited'));
  assert.ok(stateRank('exited') < stateRank('bogus'));
  assert.strictEqual(bestState(['idle', 'exited', 'working']), 'working');
  assert.strictEqual(bestState(['idle', 'waiting', 'working']), 'waiting');
  assert.strictEqual(bestState([]), '');
  assert.strictEqual(bestState(['bogus']), '');
});

test('says how long ago a time was, compactly; ago is the one clock, paneutil.when (TB9)', () => {
  const now = Date.parse('2026-01-02T12:00:00Z');
  for (const [t, rel, sentence] of [
    ['2026-01-02T11:59:58Z', 'now', 'now'],
    ['2026-01-02T11:59:18Z', '42s', 'now'],
    ['2026-01-02T11:55:00Z', '5m', '5m ago'],
    ['2026-01-02T09:00:00Z', '3h', '3h ago'],
    ['2026-01-02T12:20:00Z', '20m', 'in 20m'],
    ['2026-01-04T12:00:00Z', '2d', 'in 2d'],
    [now - 90000, '1m', '1m ago'],
    ['', '', ''],
    [null, '', ''],
    ['not a time', '', ''],
  ]) {
    assert.strictEqual(relTime(t, now), rel, String(t));
    assert.strictEqual(ago(t, now), sentence, String(t));
  }
  // past a day it is the day and the time, past a week the date: local clock times, so local dates
  const local = new Date(2026, 0, 12, 12, 0).getTime();
  assert.deepStrictEqual([ago(new Date(2026, 0, 9, 23, 20).getTime(), local), ago(new Date(2026, 0, 2, 8, 0).getTime(), local), ago(new Date(2025, 11, 16, 8, 0).toISOString(), local)],
    ['Fri 23:20', 'Jan 2', 'Dec 16 2025']);
});

test('one clock: the same ages read the same words on the Board (relTime, ago) and on Today (waitAge, waitAgo)', () => {
  const today = require('../web/todayutil.js'), now = Date.parse('2026-01-12T12:00:00Z');
  for (const [ago_, age] of [[0, 'now'], [3e3, 'now'], [42e3, '42s'], [5 * 6e4, '5m'], [3 * 36e5, '3h'], [30 * 36e5, '30h'], [47 * 36e5, '47h'], [49 * 36e5, '2d'], [10 * 864e5, '10d']]) {
    const t = now - ago_;
    assert.deepStrictEqual([relTime(t, now), today.waitAge(t, now)], [age, age], `age ${ago_}`);
    assert.strictEqual(today.waitAgo(t, now), ago(t, now), `moment ${ago_}`);
  }
});

test('labels terminal sessions: claude by its name, the others by kind, numbering from the second', () => {
  for (const [s, want] of [
    [{ name: 'ABC-1-4', kind: 'claude', role: 'ticket', ticket: 'ABC-1' }, 'ABC-1-4'],
    [{ name: 'ABC-1-5', kind: 'claude', role: 'adhoc', ticket: 'ABC-1' }, 'ABC-1-5'],
    [{ name: 'nt-fix-login-1', kind: 'claude', role: 'ticket', ticket: 'nt-fix-login' }, 'nt-fix-login-1'],
    [{ name: 'ABC-1-claude', kind: 'claude', role: 'ticket', ticket: 'ABC-1' }, 'ABC-1-claude'],
    [{ name: 'ABC-1-claude-2', kind: 'claude', role: 'adhoc' }, 'ABC-1-claude-2'],
    [{ name: 'ABC-1-sh-1', kind: 'shell', role: 'adhoc' }, 'sh'],
    [{ name: 'ABC-1-sh-3', kind: 'shell', role: 'adhoc' }, 'sh 3'],
    [{ name: 'ABC-1003-codex-2', kind: 'codex', role: 'adhoc' }, 'codex 2'],
    [{ name: 'ABC-1003', kind: 'shell', role: 'adhoc' }, 'sh'],
    [{ name: 'mine', kind: '' }, 'mine'],
  ]) assert.strictEqual(sessionLabel(s), want, s.name);
  withProfile({ ...PROFILE, shell: 'bash' }, () => assert.strictEqual(sessionLabel({ name: 'ABC-1-sh-2', kind: 'shell' }), 'bash 2', 'the login shell\'s name'));
});

const session = (id, state, extra = {}) => ({ id, state, lastActive: '2026-01-02T10:00:00Z', ...extra });
const ticket = (key, column, extra = {}) => ({ key, column, status: 'implementing', lastActivity: '2026-01-01T10:00:00Z', sessions: [], ...extra });

test('groups sessions by ticket, live and urgent groups first', () => {
  const data = {
    sessions: [
      session('s1', 'idle', { ticket: 'ABC-1' }),
      session('s2', 'waiting', { ticket: 'ABC-2' }),
      session('s3', 'working'),
      session('s4', 'working', { ticket: 'ABC-9', tmux: { session: 'ABC-9-claude' } }),
    ],
    tickets: [
      ticket('ABC-1', 'in-progress', { sessions: [session('s1', 'idle', { ticket: 'ABC-1' }), session('s0', 'exited', { ticket: 'ABC-1' })] }),
      ticket('ABC-2', 'in-progress'),
      ticket('ABC-3', 'done', { lastActivity: '2026-01-02T09:00:00Z' }),
      ticket('ABC-4', 'in-review'),
      ticket('ABC-5', 'in-progress', { lastActivity: '2025-12-01T09:00:00Z' }),
    ],
  };
  const groups = groupByTicket(data);
  assert.deepStrictEqual(groups.map(g => [g.key, g.state]), [
    ['ABC-2', 'waiting'], ['ABC-9', 'working'], [null, 'working'], ['ABC-1', 'idle'],
    ['ABC-5', ''], ['ABC-4', ''], ['ABC-3', ''],
  ]);
  const abc1 = groups.find(g => g.key === 'ABC-1');
  assert.deepStrictEqual(abc1.sessions.map(s => s.id), ['s1', 's0']);
  assert.strictEqual(abc1.ticket.column, 'in-progress');
  assert.strictEqual(groups.find(g => g.key === 'ABC-9').ticket, null);
});

test('orders a group with only exited sessions by its board column', () => {
  const groups = groupByTicket({ sessions: [session('x', 'exited', { ticket: 'ABC-1' })], tickets: [ticket('ABC-1', 'done'), ticket('ABC-2', 'in-progress')] });
  assert.deepStrictEqual(groups.map(g => [g.key, g.state]), [['ABC-2', ''], ['ABC-1', '']]);
});

test('maps tmux sessions to their most urgent dashboard state', () => {
  const states = tmuxStates({
    sessions: [session('a', 'idle', { tmux: { session: 'ABC-1-claude' } }), session('b', 'working', { tmux: { session: 'ABC-1-claude' } }), session('c', 'waiting')],
    tickets: [ticket('ABC-2', 'in-progress', { sessions: [session('d', 'exited', { tmux: { session: 'ABC-2-claude' } })] })],
  });
  assert.deepStrictEqual([...states], [['ABC-1-claude', 'working'], ['ABC-2-claude', 'exited']]);
  assert.strictEqual(tmuxStates({}).size, 0);
});

test('tells a claude session whose turn ended from an idle shell', () => {
  const turn = { state: 'idle', agent: 'claude', detail: 'your turn' };
  const shell = { state: 'idle', agent: 'shell', detail: 'shell' };
  assert.strictEqual(displayState(turn), 'turn');
  assert.strictEqual(displayState({ state: 'idle', agent: 'claude', detail: 'background shell' }), 'working', 'its turn ended on a background shell, which wakes it: not the user\'s turn');
  assert.strictEqual(displayState({ state: 'idle', tmux: { kind: 'claude' }, detail: 'your turn' }), 'turn');
  assert.strictEqual(displayState({ state: 'idle', agent: 'claude', detail: 'interrupted' }), 'idle');
  assert.strictEqual(displayState(shell), 'idle');
  assert.strictEqual(displayState({ state: 'idle', agent: 'codex', detail: 'no recent output' }), 'idle');
  assert.strictEqual(displayState({ state: 'working', agent: 'claude' }), 'working');
  assert.strictEqual(stateLabel('turn'), 'your turn');
  assert.strictEqual(stateLabel('idle'), 'idle');
  assert.strictEqual(stateLabel(''), 'unknown');
  assert.strictEqual(bestDisplayState(['idle', 'turn', 'exited']), 'turn');
  assert.strictEqual(bestDisplayState(['turn', 'waiting']), 'waiting');
  assert.deepStrictEqual([bestDisplayState(['turn', 'working']), bestDisplayState(['turn', 'working'], true), bestDisplayState(['waiting', 'working']), bestDisplayState(['nope'])], ['working', 'turn', 'waiting', ''],
    'a turn that merely ended goes behind a session at work unless the step is yours; one that asks you is always first');
  assert.strictEqual(bestDisplayState([]), '');
  const states = tmuxStates({ sessions: [{ id: 'x', ...turn, tmux: { session: 'A-1-claude' } }, { id: 'y', ...shell, tmux: { session: 'A-1-sh-1' } }] });
  assert.deepStrictEqual([...states], [['A-1-claude', 'turn'], ['A-1-sh-1', 'idle']], 'the terminal tabs show it too');
});

test('chunks terminal input without splitting surrogate pairs', () => {
  assert.deepStrictEqual(chunkText('', 4), []);
  assert.deepStrictEqual(chunkText('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  assert.deepStrictEqual(chunkText('ab🚀cd', 3), ['ab', '🚀c', 'd']);
  assert.deepStrictEqual(chunkText('🚀🚀', 1), ['\uD83D', '\uDE80', '\uD83D', '\uDE80']);
  const big = 'é🚀x'.repeat(1000);
  const parts = chunkText(big, 256);
  assert.strictEqual(parts.join(''), big);
  assert.ok(parts.every(p => p.length <= 256 && Buffer.byteLength(p) <= 256 * 3));
});

test('backs off reconnects from half a second up to 30s', () => {
  assert.deepStrictEqual([0, 1, 2, 5, 6, 50].map(backoff), [500, 1000, 2000, 16000, 30000, 30000]);
});

// ---- the board

const DAY = 86400000;
const NOW = Date.parse('2026-03-20T12:00:00Z');
const daysAgo = n => { const d = new Date(NOW - n * DAY); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const card = (key, status, extra = {}) => ({ key, status, started: '2026-03-01', sessions: [], repos: [], ...extra });
const keysOf = lanes => Object.fromEntries(lanes.map(l => [l.id, l.items.map(x => x.key || x.id)]));

test('puts each ticket status in its lane, unknown ones in Implementing', () => {
  for (const s of TICKET_STATUSES) assert.strictEqual(laneOf(s), s === 'pr-open' ? 'in-review' : s);
  assert.strictEqual(laneOf('starting'), 'research');
  assert.strictEqual(laneOf('session exited'), 'research', 'a placeholder ticket stays put when its session exits');
  for (const s of ['blocked', '', undefined, 'Merged']) assert.strictEqual(laneOf(s), 'implementing', String(s));
  assert.deepStrictEqual(lanes().map(l => l.name), ['To Do', 'Sessions', 'Research', 'Implementing', 'Verifying', 'Awaiting review', 'In Review', 'Ready to Ship', 'Released', 'Done', 'Parked']);
  assert.ok(isFinished('merged') && isFinished('done') && !isFinished('in-review'));
});

test('names the lanes as the workflow names its statuses, and without one Workbench\'s own, no staged lane among them', () => {
  withProfile({ ...PROFILE, lanes: { todo: 'Backlog', 'in-review': 'Peer Review', merged: 'Shipped', staging: 'On QA' } }, () => {
    assert.deepStrictEqual(lanes().map(l => l.name), ['Backlog', 'Sessions', 'Research', 'Implementing', 'Verifying', 'Awaiting review', 'Peer Review', 'Shipped', 'On QA', 'Done', 'Parked']);
  });
  withProfile(PROFILE_OFF, () => {
    assert.deepStrictEqual(lanes().map(l => l.name), ['To Do', 'Sessions', 'Research', 'Implementing', 'Verifying', 'Awaiting review', 'In review', 'Merged', 'Done', 'Parked']);
    assert.strictEqual(laneOf('merged', 'Released'), 'merged', 'no staged lane takes a merged ticket');
  });
  assert.strictEqual(laneOf('merged', ' released '), 'staging', 'the staged status, in any case');
});

test('keeps done tickets completed within the window, by date or else by activity', () => {
  assert.ok(recentDone({ completed: daysAgo(3) }, 14, NOW));
  assert.ok(recentDone({ completed: daysAgo(14) }, 14, NOW));
  assert.ok(!recentDone({ completed: daysAgo(20) }, 14, NOW));
  assert.ok(recentDone({ completed: null, lastActivity: new Date(NOW - 2 * DAY).toISOString() }, 14, NOW));
  assert.ok(!recentDone({ completed: null, lastActivity: new Date(NOW - 30 * DAY).toISOString() }, 14, NOW));
  assert.ok(recentDone({ completed: null }, 14, NOW), 'no date at all stays on the board');
});

test('sorts the dashboard into lanes', () => {
  const data = {
    sessions: [
      { id: 'free', state: 'idle', agent: 'shell' },
      { id: 'mine', state: 'working', agent: 'claude', ticket: 'A-1' },
      { id: 'old', state: 'waiting', agent: 'claude', ticket: 'A-99' }, // its ticket is not on the board
    ],
    tickets: [
      card('A-1', 'implementing', { started: '2026-03-02' }),
      card('A-2', 'implementing', { started: '2026-03-05' }),
      card('A-3', 'implementing', { started: '2026-03-01', sessions: [{ id: 'w', state: 'waiting' }] }),
      card('A-4', 'blocked'),
      card('A-5', 'starting'),
      card('A-6', 'merged', { completed: daysAgo(40) }),
      card('A-7', 'done', { completed: daysAgo(2) }),
      card('A-8', 'done', { completed: daysAgo(20) }),
      card('A-9', 'done', { completed: daysAgo(5) }),
      card('A-10', 'parked'),
      card('A-11', 'pr-open'),
      { key: '', status: 'research' },
    ],
  };
  const lanes = boardLanes(data, { now: NOW });
  assert.deepStrictEqual(lanes.map(l => l.id), require('../web/dashutil.js').lanes().map(l => l.id));
  assert.deepStrictEqual(keysOf(lanes), {
    todo: [], sessions: ['old', 'free'], research: ['A-5'], implementing: ['A-3', 'A-2', 'A-1', 'A-4'], verifying: [], 'awaiting-review': [],
    'in-review': ['A-11'], merged: ['A-6'], staging: [], done: ['A-7', 'A-9'], parked: ['A-10'],
  });
  assert.strictEqual(lanes.find(l => l.id === 'done').older, 1);

  const all = boardLanes(data, { now: NOW, showOlder: true, moves: new Map([['A-2', 'in-review']]) });
  assert.deepStrictEqual(keysOf(all).done, ['A-7', 'A-9', 'A-8']);
  assert.strictEqual(all.find(l => l.id === 'done').older, 0);
  assert.deepStrictEqual(keysOf(all)['in-review'], ['A-2', 'A-11']);
});

test('counts the done tickets the server left out among the older ones, until Show older', () => {
  const data = { tickets: [card('A-7', 'done', { completed: daysAgo(2) }), card('A-8', 'done', { completed: daysAgo(20) })], doneOlder: 3 };
  assert.strictEqual(boardLanes(data, { now: NOW }).find(l => l.id === 'done').older, 4);
  assert.strictEqual(boardLanes(data, { now: NOW, showOlder: true }).find(l => l.id === 'done').older, 0);
  assert.strictEqual(boardLanes({ tickets: [], doneOlder: 2 }, { now: NOW }).find(l => l.id === 'done').older, 2, 'with none of them sent');
  assert.strictEqual(boardLanes({ tickets: [], doneOlder: 'x' }, { now: NOW }).find(l => l.id === 'done').older, 0);
});

test('leaves the Sessions lane out when every session has a ticket card', () => {
  const lanes = boardLanes({ sessions: [{ id: 's', state: 'idle', ticket: 'A-1' }], tickets: [card('A-1', 'research')] }, { now: NOW });
  assert.ok(!lanes.some(l => l.id === 'sessions'));
  assert.strictEqual(boardLanes({}).length, require('../web/dashutil.js').lanes().length - 1);
});

test('keeps the sessions of review and PR spaces off the implementation board', () => {
  const sessions = [{ id: 'r', state: 'idle', askspace: 'review' }, { id: 'p', state: 'working', askspace: 'pr' }, { id: 'x', state: 'idle' }];
  const lane = boardLanes({ sessions }, { now: NOW }).find(l => l.id === 'sessions');
  assert.deepStrictEqual(lane.items.map(s => s.id), ['x']);
  assert.ok(!boardLanes({ sessions: sessions.slice(0, 2) }, { now: NOW }).some(l => l.id === 'sessions'));
});

test('leaves the to-do lane out while it has nothing, with neither Jira nor a ticket tool to fill it', () => {
  withProfile(PROFILE_OFF, () => {
    assert.deepStrictEqual(boardLanes({}).map(l => l.id), ['research', 'implementing', 'verifying', 'awaiting-review', 'in-review', 'merged', 'done', 'parked']);
    assert.deepStrictEqual(boardLanes({ tickets: [card('nt-later', 'todo', { noTicket: true })] }).map(l => l.id)[0], 'todo', 'a ticket waiting there keeps it');
  });
  withProfile({ ...PROFILE_OFF, features: { ...PROFILE_OFF.features, ticketTool: true } }, () => assert.strictEqual(boardLanes({})[0].id, 'todo', 'the ticket tool fills it'));
});

test('lists live sessions on a card, then exited ones that tmux can resume', () => {
  const t = card('A-1', 'implementing', { sessions: [
    { id: 'gone', state: 'exited', resume: 'claude --resume gone' },
    { id: 'dead', state: 'exited', tmux: { session: 'A-1-claude', dead: true } },
    { id: 'idle', state: 'idle' },
    { id: 'wait', state: 'waiting' },
    { id: 'work', state: 'working' },
  ] });
  const { rows, more } = cardSessions(t);
  assert.deepStrictEqual(rows.map(s => s.id), ['wait', 'work', 'idle']);
  assert.strictEqual(more, 1);
  assert.deepStrictEqual(cardSessions(t, 5).rows.map(s => s.id), ['wait', 'work', 'idle', 'dead']);
  assert.deepStrictEqual(cardSessions(card('A-2', 'done')), { rows: [], more: 0 });
});

test('lists the latest resumable session of an active ticket whose sessions all ended', () => {
  const ended = [
    { id: '11111111-1111-4111-8111-111111111111', state: 'exited', resume: 'claude --resume 11111111-1111-4111-8111-111111111111', lastActive: '2026-03-01T10:00:00Z' },
    { id: '22222222-2222-4222-8222-222222222222', state: 'exited', resume: 'claude --resume 22222222-2222-4222-8222-222222222222', lastActive: '2026-03-03T10:00:00Z' },
    { id: '33333333-3333-4333-8333-333333333333', state: 'exited', lastActive: '2026-03-04T10:00:00Z' },
  ];
  assert.deepStrictEqual(cardSessions(card('A-1', 'implementing', { sessions: ended })).rows.map(s => s.id), ['22222222-2222-4222-8222-222222222222']);
  assert.deepStrictEqual(cardSessions(card('A-1', 'done', { sessions: ended })).rows, [], 'a finished ticket keeps its card short');
  const live = [...ended, { id: 'w', state: 'working' }];
  assert.deepStrictEqual(cardSessions(card('A-1', 'implementing', { sessions: live })).rows.map(s => s.id), ['w'], 'only when none is live');
});

test('turns recorded PRs into chips', () => {
  const t = card('A-1', 'in-review', { repos: [
    { name: 'worker', branch: 'b' },
    { name: 'web', pr: { url: 'https://github.com/o/web/pull/12', number: 12, state: 'MERGED', ci: 'green' } },
    { name: 'api', pr: { url: 'https://github.com/o/api/pull/7', state: 'OPEN', ci: 'none' } },
    { name: 'evil', pr: { url: 'javascript:alert(1)', number: 1 } },
  ] });
  assert.deepStrictEqual(prChips(t), [
    { repo: 'web', url: 'https://github.com/o/web/pull/12', number: 12, state: 'merged', ci: 'green' },
    { repo: 'api', url: 'https://github.com/o/api/pull/7', number: 7, state: 'open', ci: '' },
  ]);
});

test('sums up a ticket\'s PRs for its card\'s mark: the one furthest from done, the checks that count, how many', () => {
  const pr = (name, n, state, ci = '') => ({ name, pr: { url: `https://github.com/o/${name}/pull/${n}`, number: n, state, ci } });
  const t = (status, ...repos) => card('A-1', status, { repos });
  const mark = p => p && [p.state, p.ci, p.count];
  assert.strictEqual(prSummary(t('implementing')), null);
  assert.deepStrictEqual(prSummary(t('in-review', pr('web', 12, 'OPEN', 'green'))), {
    state: 'open', ci: 'green', count: 1, prs: [{ repo: 'web', url: 'https://github.com/o/web/pull/12', number: 12, state: 'open', ci: 'green' }],
    tip: 'web #12 · open · CI green',
  });
  const draft = prSummary(t('pr-open', pr('web', 12, 'OPEN', 'running'), pr('api', 7, 'MERGED', 'red')));
  assert.deepStrictEqual(mark(draft), ['draft', 'running', 2], 'an open PR of a pr-open ticket is a draft, and only open ones\' checks count');
  assert.strictEqual(draft.tip, 'web #12 · draft · CI running\napi #7 · merged · CI red');
  assert.deepStrictEqual(mark(prSummary(t('in-review', pr('web', 12, 'OPEN', 'green'), pr('api', 7, 'OPEN', 'red')))), ['open', 'red', 2], 'the worst checks');
  assert.deepStrictEqual(mark(prSummary(t('merged', pr('web', 12, 'MERGED', 'green'), pr('api', 7, 'CLOSED', 'red')))), ['merged', 'red', 2], 'none open: those of them all');
  assert.deepStrictEqual(mark(prSummary(t('in-review', pr('web', 12, 'CLOSED')))), ['closed', '', 1]);
  assert.deepStrictEqual(mark(prSummary(t('in-review', pr('web', 12, ''), pr('api', 7, 'MERGED', 'none')))), ['', '', 2], 'a state not known comes before merged');
  assert.strictEqual(prSummary(t('in-review', pr('web', 12, ''))).tip, 'web #12 · state unknown');
});

test('reads local resources, falling back to the ticket view', () => {
  assert.deepStrictEqual(localOf({ local: { space: true, worktrees: ['/w'], branches: ['web:b'] } }), { space: true, worktrees: ['/w'], branches: ['web:b'] });
  assert.deepStrictEqual(localOf({ local: { space: false } }), { space: false, worktrees: [], branches: [] });
  const old = { space: { exists: true }, repos: [
    { worktree: '/src/web/.claude/worktrees/A-1', worktreeExists: true },
    { worktree: '/ws/A-1/api', worktreeExists: true, inSpace: true },
    { worktree: '/src/worker', worktreeExists: true },
    { worktree: '/src/api/.claude/worktrees/A-1', worktreeExists: false },
  ] };
  assert.deepStrictEqual(localOf(old), { space: true, worktrees: ['/src/web/.claude/worktrees/A-1'], branches: [] });
});

test('words local resources compactly', () => {
  assert.deepStrictEqual(localSummary({ space: true, worktrees: [], branches: ['a:x', 'b:x', 'c:x', 'd:x'] }),
    { text: 'space · 4 branches', tip: "The ticket's workspace\nBranch a:x\nBranch b:x\nBranch c:x\nBranch d:x" });
  assert.strictEqual(localSummary({ space: false, worktrees: ['/w'], branches: ['a:x'] }).text, '1 worktree · 1 branch');
  assert.deepStrictEqual(localSummary({ space: false, worktrees: [], branches: [] }), { text: '', tip: '' });
});

test('names the tmux sessions a clean would kill', () => {
  const data = {
    sessions: [
      { id: '1', tmux: { session: 'A-1-claude', ticket: 'A-1' } },
      { id: '2', tmux: { session: 'A-1-sh-1', workspace: '/ws/A-1' } },
      { id: '3', tmux: { session: 'B-2-claude', ticket: 'B-2', workspace: '/ws/B-2' } },
      { id: '4' },
    ],
    tickets: [{ key: 'A-1', sessions: [{ id: '1', tmux: { session: 'A-1-claude', ticket: 'A-1' } }, { id: '5', tmux: { session: 'A-1-codex-2', ticket: 'A-1' } }] }],
  };
  assert.deepStrictEqual(killable(data, 'A-1', '/ws/A-1'), ['A-1-claude', 'A-1-codex-2', 'A-1-sh-1']);
  assert.deepStrictEqual(killable(data, 'A-1', ''), ['A-1-claude', 'A-1-codex-2']);
  assert.deepStrictEqual(killable({}, 'A-1', '/ws/A-1'), []);
});

test('names the sessions a clean would stop at work', () => {
  const data = {
    sessions: [
      { id: '1', state: 'working', tmux: { session: 'A-1-1', ticket: 'A-1' } },
      { id: '2', state: 'idle', tmux: { session: 'A-1-sh-1', ticket: 'A-1' } },
      { id: '3', state: 'waiting', tmux: { session: 'B-2-1', ticket: 'B-2' } },
    ],
    tickets: [{ key: 'A-1', sessions: [{ id: '4', state: 'waiting', tmux: { session: 'A-1-2', ticket: 'A-1' } }, { id: '5', state: 'exited', tmux: { session: 'A-1-3', ticket: 'A-1', dead: true } }] }],
  };
  const names = killable(data, 'A-1', '');
  assert.deepStrictEqual(busyKillable(data, names), [{ name: 'A-1-1', state: 'working' }, { name: 'A-1-2', state: 'waiting' }]);
  assert.deepStrictEqual(busyKillable(data, ['A-1-sh-1', 'A-1-3']), [], 'an idle shell and an exited claude are no work stopped');
  assert.deepStrictEqual(busyKillable({}, names), []);
});

test('copies the resume command of the latest exited session', () => {
  const t = card('A-1', 'done', { sessions: [
    { id: 'a', resume: 'claude --resume a', lastActive: '2026-03-01T10:00:00Z' },
    { id: 'b', resume: 'claude --resume b', lastActive: '2026-03-03T10:00:00Z' },
    { id: 'c', state: 'idle', lastActive: '2026-03-04T10:00:00Z' },
  ] });
  assert.strictEqual(resumeCommand(t), 'claude --resume b');
  assert.strictEqual(resumeCommand(card('A-2', 'done')), '');
});

test('summarises a finished refresh', () => {
  assert.strictEqual(refreshSummary(null), '');
  assert.strictEqual(refreshSummary({ running: true }), 'Refreshing…');
  assert.strictEqual(refreshSummary({ ok: false, error: '\ngh: not logged in\nmore' }), 'Refresh failed: gh: not logged in');
  assert.strictEqual(refreshSummary({ ok: true, changed: [], discovered: [], warnings: [] }), 'Up to date');
  assert.strictEqual(refreshSummary({ ok: true, changed: [{ key: 'A-1', from: 'implementing', to: 'merged' }], discovered: [{}, {}, {}, {}], warnings: ['jira: twg failed'] }),
    'A-1 Implementing → Ready to Ship · found 4 PRs (1 warning)');
  assert.strictEqual(refreshSummary({ ok: true, changed: [{ key: 'A-1', from: 'x', to: 'y' }, {}, {}], discovered: [{}] }), 'Moved 3 on the Board · found 1 PR');
  assert.strictEqual(refreshSummary({ ok: true, changed: [{ key: 'nt-docs', from: 'implementing', to: 'merged' }] }), 'nt-docs Implementing → Ready to Ship', 'a key keeps its case');
});

test("a refresh's one line reads like the owner's example: what moved in Jira, then what closed out", () => {
  const moved = key => ({ key, goal: 'Ready to Ship', statuses: ['In Review', 'Ready to Ship'] });
  assert.strictEqual(refreshSummary({ ok: true, jira: [moved('PROJ-1'), moved('PROJ-2'), moved('PROJ-3')], changed: [{ key: 'PROJ-9', from: 'merged', to: 'done' }], closed: ['PROJ-9'] }),
    'Moved 3 in Jira to Ready to Ship · closed out PROJ-9');
});

test('foldWarnings: a warning said again shows once with its count, the server\'s "×N" read back, in first-come order', () => {
  const JQ = 'jq: parse error: Unfinished JSON term at EOF at line 36, column 5452';
  for (const [warnings, want] of [
    [[], []],
    [null, []],
    [['', '  ', null, 'a'], [{ text: 'a', n: 1 }]],
    [Array(12).fill(JQ), [{ text: JQ, n: 12 }]],
    [[JQ + ' ×12', 'b', JQ, ' b '], [{ text: JQ, n: 13 }, { text: 'b', n: 2 }]],
    [['a ×1', 'a'], [{ text: 'a ×1', n: 1 }, { text: 'a', n: 1 }]],
    [['times ×2 ×3'], [{ text: 'times ×2', n: 3 }]],
  ]) assert.deepStrictEqual(foldWarnings(warnings), want, JSON.stringify(warnings));
});

test('a refresh counts its distinct warnings', () => {
  const JQ = 'jq: parse error: Unfinished JSON term at EOF at line 36, column 5452';
  assert.strictEqual(refreshSummary({ ok: true, changed: [], discovered: [], closed: [], warnings: Array(12).fill(JQ) }), 'Up to date (1 warning)');
  assert.strictEqual(refreshSummary({ ok: true, changed: [], discovered: [], closed: [], warnings: [JQ + ' ×8', 'b'] }), 'Up to date (2 warnings)');
});

test('a refresh that changed nothing says Up to date, counting warnings only while their banner may show', () => {
  const run = more => ({ ok: true, changed: [], discovered: [], closed: [], warnings: [], ...more });
  assert.strictEqual(refreshSummary(run({})), 'Up to date');
  assert.strictEqual(refreshSummary(run({ warnings: ['jira: twg failed'] })), 'Up to date (1 warning)');
  assert.strictEqual(refreshSummary(run({ warnings: ['jira: twg failed'] }), { warnings: false }), 'Up to date', 'its banner dismissed');
  assert.strictEqual(refreshSummary(run({ blocked: [{ key: 'D-3', reason: 'x' }] })), 'Up to date', 'a blocked close-out is its card\'s flag');
});

test('names the tickets a refresh closed out, not again as moved', () => {
  const done = key => ({ key, from: 'merged', to: 'done' });
  assert.strictEqual(refreshSummary({ ok: true, changed: [done('D-1')], closed: ['D-1'] }), 'Closed out D-1');
  assert.strictEqual(refreshSummary({ ok: true, changed: [done('D-1'), done('D-2')], closed: ['D-1', 'D-2'], blocked: [{ key: 'D-3', reason: 'x' }] }),
    'Closed out D-1, D-2');
  assert.strictEqual(refreshSummary({ ok: true, changed: [done('A-1'), done('A-2'), done('A-3')], closed: ['A-1', 'A-2', 'A-3'] }), 'Closed out 3');
  assert.strictEqual(refreshSummary({ ok: true, changed: [{ key: 'A-1', from: 'in-review', to: 'merged' }, { key: 'B-1', from: 'in-review', to: 'done' }], closed: ['B-1'], discovered: [{}], warnings: ['w'] }),
    'A-1 In Review → Ready to Ship · closed out B-1 · found 1 PR (1 warning)');
  assert.strictEqual(refreshSummary({ ok: true, changed: [], closed: [], blocked: [{ key: 'D-3', reason: 'x' }] }), 'Up to date');
});

test('toasts a background refresh only when it changed something', () => {
  const auto = more => ({ ok: true, trigger: 'auto', changed: [], closed: [], discovered: [], warnings: [], ...more });
  assert.strictEqual(refreshToasts(auto({})), false);
  assert.strictEqual(refreshToasts(auto({ warnings: ['jira: twg failed'], blocked: [{ key: 'A-1', reason: 'x' }] })), false);
  assert.strictEqual(refreshToasts(auto({ ok: false, error: 'timed out after 3m0s' })), false);
  assert.strictEqual(refreshToasts(auto({ changed: [{ key: 'A-1', from: 'in-review', to: 'merged' }] })), true);
  assert.strictEqual(refreshToasts(auto({ closed: ['A-1'] })), true);
  assert.strictEqual(refreshToasts(auto({ discovered: [{ key: 'A-1' }] })), true);
  assert.strictEqual(refreshToasts(auto({}), true), true, 'this page asked for a refresh while it ran');
  assert.strictEqual(refreshToasts({ ok: true, trigger: 'manual', changed: [] }), true);
  assert.strictEqual(refreshToasts({ ok: true, changed: [] }), true, 'a server without triggers');
  assert.strictEqual(refreshToasts(null), false);
});

// What a refresh did in Jira for the merged tickets, as its jira lists it.
const walked = { key: 'PROJ-1003', statuses: ['In Progress', 'In Review', 'Ready to Ship'], output: 'PROJ-1003: In Progress → In Review → Ready to Ship' };
const there = { key: 'PROJ-1031', statuses: ['Ready to Ship'], output: 'PROJ-1031 is Ready to Ship in Jira already; left as it is' };
const stuck = { key: 'PROJ-1004', statuses: ['In Review'], error: 'twg jira workitem transition: The transition is not valid for the issue.' };

test('tells what a refresh did in Jira for the merged tickets', () => {
  assert.strictEqual(refreshSummary({ ok: true, changed: [{ key: 'PROJ-1003', from: 'in-review', to: 'merged' }], jira: [walked, there], warnings: [] }),
    'PROJ-1003 In Review → Ready to Ship · moved PROJ-1003 in Jira to Ready to Ship');
  assert.strictEqual(refreshSummary({ ok: true, changed: [], jira: [stuck], warnings: ['PROJ-1004 is merged, but Jira could not move it to Ready to Ship: …'] }),
    'PROJ-1004 not moved in Jira to Ready to Ship (twg jira workitem transition: The transition is not valid for the issue) (1 warning)');
  const many = [walked, { ...walked, key: 'A-1' }, { ...walked, key: 'A-2' }, stuck, { ...stuck, key: 'A-3' }, { ...stuck, key: 'A-4' }];
  assert.strictEqual(refreshSummary({ ok: true, jira: many }), 'Moved 3 in Jira to Ready to Ship · Jira could not move 3 to Ready to Ship');
  assert.strictEqual(refreshSummary({ ok: true, jira: [there] }), 'Up to date', 'an issue there already moved nowhere');
  const goalless = ({ goal, ...x }) => x;
  assert.strictEqual(refreshSummary({ ok: true, jira: many.map(goalless) }), 'Moved 3 in Jira to Ready to Ship · Jira could not move 3 to Ready to Ship', 'an older server names no goal: the merged status');
  withProfile(PROFILE_OFF, () => assert.strictEqual(refreshSummary({ ok: true, jira: many.map(goalless) }), 'Moved 3 in Jira · Jira could not move 3', 'no merged status to name'));
});

test('tells what a refresh did in Jira for the tickets it moved into review, by the Jira status each went toward', () => {
  const reviewed = { key: 'PROJ-1005', goal: 'In Review', statuses: ['In Progress', 'In Review'], output: 'PROJ-1005: In Progress → In Review' };
  const refused = { key: 'PROJ-1006', goal: 'In Review', statuses: ['Blocked'], error: 'PROJ-1006 is Blocked in Jira, not on the way to In Review' };
  assert.strictEqual(refreshSummary({ ok: true, jira: [refused] }), 'PROJ-1006 not moved in Jira to In Review (PROJ-1006 is Blocked in Jira, not on the way to In Review)');
  const many = [reviewed, { ...reviewed, key: 'A-1' }, { ...reviewed, key: 'A-2' }, refused, { ...refused, key: 'A-3' }, { ...refused, key: 'A-4' }];
  assert.strictEqual(refreshSummary({ ok: true, jira: many }), 'Moved 3 in Jira to In Review · Jira could not move 3 to In Review');
  const mixed = [walked, { ...walked, key: 'A-1' }, reviewed, stuck, { ...stuck, key: 'A-3' }, refused];
  assert.strictEqual(refreshSummary({ ok: true, jira: mixed }), 'Moved 3 in Jira · Jira could not move 3');
});

test('lists the issues a refresh changed in Jira, part of the way too, whose details the board then fetches again', () => {
  const { jiraMoves } = require('../web/dashutil.js');
  const partWay = { key: 'PROJ-1005', statuses: ['In Progress', 'In Review'], error: 'moved it to In Review; then twg jira workitem transition: timed out after 1m0s' };
  const sorted = jiraMoves({ jira: [walked, there, stuck, partWay] });
  assert.deepStrictEqual(sorted.moved.map(x => x.key), ['PROJ-1003']);
  assert.deepStrictEqual(sorted.stuck.map(x => x.key), ['PROJ-1004', 'PROJ-1005']);
  assert.deepStrictEqual(sorted.changed.map(x => x.key), ['PROJ-1003', 'PROJ-1005'], 'not the one there already, nor the one that never moved');
  assert.deepStrictEqual(jiraMoves(null), { moved: [], stuck: [], changed: [] });
});

test('toasts a background refresh that moved an issue in Jira, not one that could not', () => {
  const auto = more => ({ ok: true, trigger: 'auto', changed: [], closed: [], discovered: [], warnings: [], ...more });
  assert.strictEqual(refreshToasts(auto({ jira: [walked] })), true);
  assert.strictEqual(refreshToasts(auto({ jira: [stuck, there] })), false, 'its banner tells of the failure');
});

test('dismisses a background refresh banner by what it says, one run by hand by when it ran', () => {
  const run = (trigger, finishedAt, warnings, error = '') => ({ trigger, finishedAt, warnings, error });
  const twg = ['jira: twg batch read failed; statuses may be stale'];
  const dismissed = refreshNotice(run('auto', '2026-10-16T10:00:00Z', twg));
  assert.deepStrictEqual(Object.keys(dismissed), ['at', 'sig']);
  assert.strictEqual(bannerDismissed(run('auto', '2026-10-16T10:30:00Z', twg), dismissed), true, 'the same warning half an hour later');
  assert.strictEqual(bannerDismissed(run('auto', '2026-10-16T10:30:00Z', [...twg, 'A-1 api: no clone']), dismissed), false);
  assert.strictEqual(bannerDismissed(run('auto', '2026-10-16T10:30:00Z', [], 'timed out after 3m0s'), dismissed), false);
  assert.strictEqual(bannerDismissed(run('manual', '2026-10-16T10:30:00Z', twg), dismissed), false, 'by hand, every run reports');
  assert.strictEqual(bannerDismissed(run('manual', '2026-10-16T10:00:00Z', twg), dismissed), true);
  assert.strictEqual(bannerDismissed(run('auto', '2026-10-16T10:30:00Z', twg), refreshNotice(run('manual', '2026-10-16T10:00:00Z', twg))), true,
    'a warning dismissed by hand stays dismissed in the background');
  assert.strictEqual(bannerDismissed(run('manual', '2026-10-16T10:00:00Z', twg), '2026-10-16T10:00:00Z'), true, 'what older pages kept');
  assert.strictEqual(bannerDismissed(run('auto', '2026-10-16T10:00:00Z', twg), '2026-10-16T10:00:00Z'), false);
  assert.strictEqual(bannerDismissed(run('auto', '2026-10-16T10:00:00Z', twg), ''), false);
  assert.strictEqual(bannerDismissed(run('manual', '2026-10-16T10:00:00Z', twg), ''), false);
});

test('counts no warnings in the toast whose banner was dismissed', () => {
  const twg = ['jira: twg batch read failed; statuses may be stale'];
  const run = (trigger, finishedAt, warnings) => ({ ok: true, trigger, finishedAt, changed: [{ key: 'A-1', from: 'merged', to: 'done' }], closed: ['A-1'], warnings });
  const toastOf = (r, dismissed) => refreshSummary(r, { warnings: !bannerDismissed(r, dismissed) });
  const dismissed = refreshNotice(run('auto', '2026-10-16T10:00:00Z', twg));
  assert.strictEqual(toastOf(run('auto', '2026-10-16T10:30:00Z', twg), dismissed), 'Closed out A-1');
  assert.strictEqual(toastOf(run('auto', '2026-10-16T10:30:00Z', [...twg, 'A-2 api: no clone']), dismissed), 'Closed out A-1 (2 warnings)');
  assert.strictEqual(toastOf(run('manual', '2026-10-16T10:30:00Z', twg), dismissed), 'Closed out A-1 (1 warning)');
  assert.strictEqual(refreshSummary(run('auto', '2026-10-16T10:30:00Z', twg)), 'Closed out A-1 (1 warning)');
  assert.strictEqual(refreshSummary({ ok: false, error: 'timed out after 3m0s', warnings: twg }, { warnings: false }), 'Refresh failed: timed out after 3m0s');
});

test('words the background refresh interval', () => {
  assert.strictEqual(everyText(1800), 'every 30 minutes');
  assert.strictEqual(everyText(300), 'every 5 minutes');
  assert.strictEqual(everyText(3600), 'every hour');
  assert.strictEqual(everyText(7200), 'every 2 hours');
  assert.strictEqual(everyText(5400), 'every 90 minutes');
  assert.strictEqual(everyText(330), 'every 330 seconds');
});

test('words why a ticket could not be closed out', () => {
  const now = Date.parse('2026-10-16T12:00:00Z');
  const note = { blocked: 'web: uncommitted changes in ~/code/spaces/PROJ-1003/web', at: '2026-10-16T11:48:00Z' };
  assert.strictEqual(autoCleanText({ key: 'PROJ-1003', autoClean: note }), 'Auto-clean blocked: web: uncommitted changes in ~/code/spaces/PROJ-1003/web');
  assert.strictEqual(autoCleanText({ key: 'PROJ-1003' }), '');
  assert.strictEqual(autoCleanText({ key: 'PROJ-1003', autoClean: { blocked: '', at: '' } }), '');
  assert.strictEqual(autoCleanText(null), '');
  assert.strictEqual(autoCleanTip(note, now), 'Auto-clean blocked: web: uncommitted changes in ~/code/spaces/PROJ-1003/web\nTried 12m ago; retried on the next refresh');
  assert.strictEqual(autoCleanTip({ blocked: 'x', at: '' }, now), 'Auto-clean blocked: x\nRetried on the next refresh');
});

test('tells when PRs and Jira were last pulled', () => {
  assert.strictEqual(lastRefreshed({ refresh: { finishedAt: '2026-03-20T10:00:00Z' }, tickets: [{ refreshed: '2026-03-20T11:00:00Z' }] }), '2026-03-20T10:00:00Z');
  assert.strictEqual(lastRefreshed({ refresh: null, tickets: [{ refreshed: '2026-03-19T11:00:00Z' }, { refreshed: '2026-03-20T09:00:00Z' }, { refreshed: 'x' }, {}] }), '2026-03-20T09:00:00Z');
  assert.strictEqual(lastRefreshed({}), '');
});

test('counts sessions waiting, whose turn it is, and working', () => {
  assert.deepStrictEqual(summaryCounts({ sessions: [{ state: 'waiting' }, { state: 'working' }, { state: 'working' }, { state: 'idle' }, { state: 'constructor' }, null] }), { waiting: 1, turn: 0, working: 2 });
  assert.deepStrictEqual(summaryCounts({ sessions: [{ state: 'idle', agent: 'claude', detail: 'your turn' }, { state: 'idle', agent: 'shell', detail: 'shell' }] }), { waiting: 0, turn: 1, working: 0 });
  assert.deepStrictEqual(summaryCounts(null), { waiting: 0, turn: 0, working: 0 });
});

test('names a starting ticket by whether its session still runs', () => {
  assert.strictEqual(ticketStatus({ status: 'implementing', sessions: [] }), 'implementing');
  assert.strictEqual(ticketStatus({ status: 'starting', sessions: [{ state: 'starting' }] }), 'starting');
  assert.strictEqual(ticketStatus({ status: 'starting', sessions: [{ state: 'idle' }, { state: 'exited' }] }), 'starting');
  assert.strictEqual(ticketStatus({ status: 'starting', sessions: [{ state: 'exited', detail: 'exit 1' }] }), 'session exited');
  assert.strictEqual(ticketStatus({ status: 'starting' }), 'session exited');
  assert.strictEqual(ticketStatus({}), '');
});

test('a ticket only its sessions know of waits for its ledger entry only where a ticket tool keeps the ledger', () => {
  const starting = { status: 'starting', sessions: [{ state: 'working' }] }, exited = { status: 'session exited' };
  assert.deepStrictEqual([starting, exited, { status: 'implementing' }, null].map(untracked), [false, false, false, false], 'a ticket tool will add them');
  withProfile(PROFILE_OFF, () => assert.deepStrictEqual([starting, exited, { status: 'implementing' }, null].map(untracked), [true, true, false, false],
    'no ticket tool: none will come, so its card names no status'));
});

test('opens a ticket only where something will show', () => {
  assert.strictEqual(openAction(card('A-1', 'implementing', { space: { path: '/ws/A-1', exists: true } })), 'open');
  assert.strictEqual(openAction(card('A-1', 'done', { local: { space: true }, space: { path: '/ws/A-1', exists: false } })), 'open');
  assert.strictEqual(openAction(card('A-1', 'implementing', { space: { path: '/ws/A-1', exists: false }, sessions: [{ state: 'starting' }] })), 'wait');
  assert.strictEqual(openAction(card('A-1', 'implementing', { space: { path: '/ws/A-1', exists: false }, sessions: [{ state: 'exited' }] })), 'start');
  assert.strictEqual(openAction(card('A-1', 'parked', { space: { path: '/ws/A-1', exists: false } })), 'start');
  assert.strictEqual(openAction(card('A-1', 'merged', { space: { path: '/ws/A-1', exists: false }, sessions: [{ state: 'idle' }] })), 'none');
  assert.strictEqual(openAction(card('A-1', 'done', { space: { path: '/ws/A-1', exists: false } })), 'none');
});

test('offers Resume only for a conversation there is, and Restart for a ticket session without one', () => {
  const pane = (extra = {}, s = {}) => ({ state: 'exited', agent: 'claude', ...s, tmux: { session: 'A-1-claude', role: 'ticket', ticket: 'A-1', kind: 'claude', dead: true, ...extra } });
  assert.strictEqual(paneAction({ state: 'idle', tmux: { session: 'A-1-claude', dead: false } }), 'attach');
  assert.strictEqual(paneAction(pane({}, { resume: 'claude --resume x' })), 'resume');
  assert.strictEqual(paneAction(pane()), 'restart');
  assert.strictEqual(paneAction(pane({ ticket: '' })), '', 'no ticket to start again');
  assert.strictEqual(paneAction(pane({ role: 'adhoc', session: 'demo-claude-1', ticket: '' })), '');
  assert.strictEqual(paneAction({ state: 'exited', agent: 'shell', tmux: { session: 'A-1-sh-1', dead: true } }), '');
  assert.strictEqual(paneAction({ state: 'exited', resume: 'claude --resume x' }), '', 'no pane of Workbench');
});

test('resumes sessions outside Workbench in a new terminal, in their directory', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const s = { id, state: 'exited', resume: 'claude --resume ' + id, transcript: { path: `/Users/me/.claude/projects/-Users-me-src-web/${id}.jsonl` } };
  assert.ok(resumableOutside(s));
  assert.ok(!resumableOutside({ ...s, resume: '' }), 'no transcript');
  assert.ok(!resumableOutside({ ...s, tmux: { session: 'A-1-claude', dead: true } }), 'Workbench resumes its own panes');
  assert.ok(!resumableOutside({ ...s, state: 'idle' }));
  assert.ok(!resumableOutside({ ...s, id: 'tmux:A-1-claude' }));
  assert.strictEqual(projectSlug('/Users/me/src/web/.claude/worktrees/A-1'), '-Users-me-src-web--claude-worktrees-A-1');
  const dirs = ['/Users/me/src/ws/A-1', '/Users/me/src/web'];
  assert.strictEqual(sessionCwd(s, dirs), '/Users/me/src/web');
  assert.strictEqual(sessionCwd({ ...s, cwd: '/Users/me/src/api' }, dirs), '/Users/me/src/api', 'the server knows best');
  assert.strictEqual(sessionCwd(s, ['/Users/me/src/ws/A-1']), '', 'no directory files its transcripts there');
  assert.strictEqual(sessionCwd({ id, state: 'exited' }, dirs), '');
  assert.strictEqual(shellQuote('/Users/me/src/web'), '/Users/me/src/web');
  assert.strictEqual(shellQuote("/tmp/it's here"), `'/tmp/it'\\''s here'`);
  assert.strictEqual(resumeLine(s, '/Users/me/src/web'), 'cd /Users/me/src/web && claude --resume ' + id);
  assert.strictEqual(resumeLine(s, ''), 'claude --resume ' + id);
  assert.strictEqual(resumeLine({ id }, '/x'), '');
});

test('finds the dead pane a new ticket session would replace: the ticket\'s own, by its tags', () => {
  const pane = (session, ticket, extra = {}) => ({ session, ticket, kind: 'claude', role: 'ticket', dead: true, ...extra });
  const data = {
    sessions: [
      { id: 'tmux:A-1-claude', state: 'exited', detail: 'exit 1', tmux: pane('A-1-claude', 'A-1', { role: '' }) },
      { id: 'live', state: 'working', tmux: pane('B-2-1', 'B-2', { dead: false }) },
      { id: 'tmux:C-3-1', state: 'exited', detail: 'exit 2', tmux: pane('C-3-1', 'C-3', { created: 100 }) },
      { id: 'c3', state: 'exited', detail: 'exit 0', resume: 'claude --resume c3', tmux: pane('C-3-4', 'C-3', { created: 400 }) },
      { id: 'tmux:C-3-5', state: 'idle', tmux: pane('C-3-5', 'C-3', { role: 'adhoc', dead: false }) },
      { id: 'tmux:D-4-2', state: 'exited', tmux: pane('D-4-2', 'D-4', { role: 'adhoc' }) },
    ],
    tickets: [],
  };
  assert.deepStrictEqual(deadPane(data, 'A-1'), { name: 'A-1-claude', detail: 'exit 1', resume: false }, 'named as before');
  assert.strictEqual(deadPane(data, 'B-2'), null, 'a live pane is shown, not replaced');
  assert.deepStrictEqual(deadPane(data, 'C-3'), { name: 'C-3-4', detail: 'exit 0', resume: true }, 'the newest, an ad-hoc one running aside');
  assert.strictEqual(deadPane(data, 'D-4'), null, 'an ad-hoc claude is not the ticket\'s own');
  assert.strictEqual(deadPane(data, 'E-5'), null);
  assert.strictEqual(deadPane(null, 'A-1'), null);
});

test('names a session\'s row, and tells the ticket\'s own session by its tags', () => {
  assert.strictEqual(sessionName({ tmux: { session: 'PROJ-1003-2' }, name: 'PROJ-1003' }), 'PROJ-1003-2', 'the terminal\'s name');
  assert.strictEqual(sessionName({ name: 'jobs-3' }), 'jobs-3', 'Claude\'s own elsewhere');
  assert.strictEqual(sessionName({ id: 'x', state: 'exited' }), '');
  assert.strictEqual(sessionName(null), '');
  const own = (session, tm = {}) => ({ tmux: { session, ticket: 'A-1', kind: 'claude', role: 'ticket', ...tm } });
  assert.ok(ownsTicket(own('A-1-3'), 'A-1'));
  assert.ok(ownsTicket(own('A-1-claude', { role: '' }), 'A-1'), 'named as before');
  assert.ok(ownsTicket(own('A-1-claude', { role: '', kind: 'ticket' }), 'A-1'), 'an old kind');
  assert.ok(!ownsTicket(own('A-1-4', { role: 'adhoc' }), 'A-1'));
  assert.ok(!ownsTicket(own('A-1-3'), 'A-2'));
  assert.ok(!ownsTicket(own('A-1-3', { ticket: '' }), 'A-1'));
  assert.ok(!ownsTicket({ id: 'x', ticket: 'A-1' }, 'A-1'), 'no terminal');
  assert.ok(!ownsTicket(own('A-1-3'), ''));
});

test('keeps a menu under its anchor and on screen', () => {
  assert.strictEqual(menuLeft({ left: 100, right: 124 }, 260, 1600), 100);
  assert.strictEqual(menuLeft({ left: 1560, right: 1584 }, 260, 1600), 1324, 'ends at the anchor\'s right edge');
  assert.strictEqual(menuLeft({ left: 20, right: 44 }, 600, 400), 8, 'wider than the window: from the margin');
  assert.strictEqual(menuLeft({ left: 1590, right: 1640 }, 260, 1600), 1332, 'anchor past the edge: still on screen');
});

test('separates times from markup', () => {
  const a = splitTimes('<span data-t="2026-01-01T00:00:00Z" data-fmt="rel"></span><b data-t="x">');
  assert.deepStrictEqual(a, { shape: '<span data-t="" data-fmt="rel"></span><b data-t="">', times: ['2026-01-01T00:00:00Z', 'x'] });
  assert.strictEqual(splitTimes('<i data-t="later"></i>').shape, splitTimes('<i data-t="sooner"></i>').shape);
  assert.deepStrictEqual(splitTimes('<i>no times</i>'), { shape: '<i>no times</i>', times: [] });
});

test('hashes strings stably', () => {
  assert.strictEqual(hash(''), '811c9dc5');
  assert.strictEqual(hash('a'), 'e40c292c');
  assert.notStrictEqual(hash('{"a":1}'), hash('{"a":2}'));
  assert.match(hash('x'.repeat(10000)), /^[0-9a-f]{8}$/);
});

// ---- the To Do lane, drag and drop, hand-off and details drawer

const { dropRule, dropLabel, startTitles, keepsNothing, doneAction, submitPrompt, submitTarget, submitBlocked, submitProblem, priorityLevel, issueKind, cardKind, linkPhrase, docLabel } = require('../web/dashutil.js');

const issue = (key, extra = {}) => ({ key, summary: 'Do ' + key, status: 'Open', category: 'new', priority: 'Medium', type: 'Story', ...extra });
const todoCard = { kind: 'todo', status: '', lane: 'todo', mine: true, category: 'new' };
const ticketAt = status => ({ kind: 'ticket', status, lane: laneOf(status) });

test('lists Jira issues the board does not track in To Do, in Jira order', () => {
  const data = {
    todo: { ok: true, issues: [issue('J-3'), issue('A-1'), issue('J-1', { category: 'indeterminate' }), { summary: 'no key' }, issue('A-2')] },
    tickets: [card('A-1', 'research'), card('A-2', 'starting')],
  };
  const lanes = boardLanes(data, { now: NOW });
  assert.deepStrictEqual(keysOf(lanes).todo, ['J-3', 'J-1']);
  assert.ok(!lanes.some(l => l.id === 'sessions'), 'no sessions, no Sessions lane');
  assert.deepStrictEqual(keysOf(boardLanes({ todo: null }, { now: NOW })).todo, [], 'To Do shows while its first fetch runs');
});

test('shares the In review lane between PR open and in review, after Awaiting review', () => {
  const lanes = boardLanes({ tickets: [card('A-1', 'pr-open'), card('A-2', 'in-review', { started: '2026-03-04' }), card('A-3', 'awaiting-review')] }, { now: NOW });
  assert.deepStrictEqual(keysOf(lanes)['in-review'], ['A-2', 'A-1']);
  assert.deepStrictEqual(keysOf(lanes)['awaiting-review'], ['A-3']);
  assert.ok(!lanes.some(l => l.id === 'pr-open'));
  const ids = lanes.map(l => l.id);
  assert.ok(ids.indexOf('verifying') < ids.indexOf('awaiting-review') && ids.indexOf('awaiting-review') < ids.indexOf('in-review'));
});

test('starts a To Do issue from the working lanes only: Start session opens, Research only its button on Research', () => {
  for (const lane of ['sessions', 'research', 'implementing', 'verifying']) assert.deepStrictEqual(dropRule(todoCard, lane), { act: 'start', action: lane === 'research' ? 'research' : 'start' }, lane);
  for (const lane of ['todo', 'merged', 'done', 'parked']) assert.strictEqual(dropRule(todoCard, lane), null, lane);
  for (const lane of ['awaiting-review', 'in-review']) {
    assert.deepStrictEqual(dropRule(todoCard, lane), { act: 'track', refuse: 'Start it first, from its card', label: 'Start it first' }, 'Jira has it in To Do: ' + lane);
  }
  withProfile(PROFILE_OFF, () => {
    for (const lane of ['sessions', 'research', 'implementing', 'verifying']) assert.deepStrictEqual(dropRule(todoCard, lane), { act: 'start', action: lane === 'research' ? 'research' : 'start' }, 'it still starts: ' + lane);
    for (const lane of ['awaiting-review', 'in-review']) assert.strictEqual(dropRule(todoCard, lane), null, 'no Track on board, nor its refusal, without a ticket tool: ' + lane);
  });
});

test('moves a ticket by its status, Done, Ready to Ship and the hand-off being their own', () => {
  assert.deepStrictEqual(dropRule(ticketAt('research'), 'implementing'), { act: 'status', status: 'implementing' });
  assert.deepStrictEqual(dropRule(ticketAt('verifying'), 'awaiting-review'), { act: 'status', status: 'awaiting-review' });
  assert.deepStrictEqual(dropRule(ticketAt('verifying'), 'in-review'), { act: 'status', status: 'in-review' });
  assert.deepStrictEqual(dropRule(ticketAt('awaiting-review'), 'in-review'), { act: 'submit' });
  assert.deepStrictEqual(dropRule({ ...ticketAt('awaiting-review'), bare: true }, 'in-review'), { act: 'status', status: 'in-review' },
    'a bare ticket, tracked with no session or space, has no session to commit its work: it just moves');
  for (const s of ['research', 'awaiting-review', 'pr-open', 'in-review', 'parked', 'done']) {
    assert.deepStrictEqual(dropRule(ticketAt(s), 'merged'), { act: 'merge' }, s + ': Move to Ready to Ship & clean up');
  }
  assert.deepStrictEqual(dropRule({ ...ticketAt('in-review'), bare: true }, 'merged'), { act: 'merge' }, 'one with nothing here moves at once, as the board finds it');
  assert.strictEqual(dropRule({ ...ticketAt('merged'), lane: 'staging' }, 'merged'), null, 'Released is merged already');
  assert.strictEqual(dropRule(ticketAt('merged'), 'merged'), null, 'its own lane');
  assert.strictEqual(dropRule({ ...ticketAt('todo'), key: 'nt-fix', noTicket: true }, 'merged'), null, 'a todo item does not skip its work');
  assert.deepStrictEqual(dropRule(ticketAt('merged'), 'parked'), { act: 'status', status: 'parked' });
  assert.deepStrictEqual(dropRule(ticketAt('pr-open'), 'awaiting-review'), { act: 'status', status: 'awaiting-review' });
  for (const s of ['research', 'in-review', 'merged', 'parked', 'blocked']) assert.deepStrictEqual(dropRule(ticketAt(s), 'done'), { act: 'done' }, s);
  assert.strictEqual(dropRule(ticketAt('pr-open'), 'in-review'), null, 'its own lane');
  assert.strictEqual(dropRule(ticketAt('done'), 'done'), null);
  assert.strictEqual(dropRule(ticketAt('research'), 'sessions'), null);
  for (const lane of ['implementing', 'done', 'todo']) assert.strictEqual(dropRule({ ...ticketAt('starting'), key: 'A-1' }, lane), null, 'no ledger entry: ' + lane);
  assert.strictEqual(dropRule({ kind: 'session', status: '', lane: 'sessions' }, 'research'), null);
  assert.strictEqual(dropRule(null, 'research'), null);
});

test('moves a session of no ticket between Implementing, Parked and Done, and nowhere else', () => {
  const at = lane => ({ kind: 'session', key: 'tmux:adhoc-sh-1', status: '', lane });
  assert.deepStrictEqual(dropRule(at('implementing'), 'parked'), { act: 'park' });
  assert.deepStrictEqual(dropRule(at('implementing'), 'done'), { act: 'dismiss' });
  assert.deepStrictEqual(dropRule(at('parked'), 'implementing'), { act: 'restore' });
  assert.deepStrictEqual(dropRule(at('parked'), 'done'), { act: 'dismiss' });
  assert.deepStrictEqual(dropRule(at('done'), 'implementing'), { act: 'restore' }, 'a dismissed one that Show dismissed lists in Done');
  assert.deepStrictEqual(dropRule(at('done'), 'parked'), { act: 'park' });
  for (const lane of ['implementing', 'parked', 'done']) assert.strictEqual(dropRule(at(lane), lane), null, 'its own column: ' + lane);
  for (const lane of ['todo', 'sessions', 'research', 'verifying', 'awaiting-review', 'in-review', 'merged', 'staging']) assert.strictEqual(dropRule(at('implementing'), lane), null, lane);
});

test('labels what a drop does', () => {
  assert.strictEqual(dropLabel({ act: 'status', status: 'merged' }, 'Merged'), 'Move to Merged');
  assert.strictEqual(dropLabel({ act: 'start', action: 'research' }, 'Research'), 'Research only…', 'a drop on Research opens Start session, Research only its button');
  assert.strictEqual(dropLabel({ act: 'start', action: 'start' }, 'Implementing'), 'Start session…');
  assert.strictEqual(dropLabel({ act: 'done' }, 'Done'), 'Mark done & clean up');
  assert.strictEqual(dropLabel({ act: 'merge' }, 'Ready to Ship'), 'Move & clean up');
  assert.strictEqual(dropLabel({ act: 'submit' }, 'In review'), 'Commit & open draft PRs');
  assert.strictEqual(dropLabel({ act: 'park' }, 'Parked'), 'Park');
  assert.strictEqual(dropLabel({ act: 'dismiss' }, 'Done'), 'Dismiss from the board');
  assert.strictEqual(dropLabel({ act: 'restore' }, 'Implementing'), 'Restore to Implementing');
  assert.strictEqual(dropLabel({ act: 'todo' }, 'To Do'), 'Back to To Do');
  assert.strictEqual(dropLabel({ act: 'todo', refuse: 'Close its open PRs first' }, 'To Do'), 'Close its open PRs first', 'a refusal says why');
  assert.strictEqual(dropLabel({ act: 'track', status: 'in-review' }, 'In review'), 'Track on board (no session)');
  assert.strictEqual(dropLabel({ act: 'track', status: 'awaiting-review' }, 'Awaiting review'), 'Track on board (no session)');
  assert.strictEqual(dropLabel({ act: 'track', refuse: 'Start it first, from its card' }, 'In review'), 'Start it first, from its card');
  assert.strictEqual(dropLabel(null, 'Done'), '');
});

test('edgeState: Home\'s state colours the card, yours full where it asks you (asksYou)', () => {
  const { edgeState } = require('../web/dashutil.js');
  assert.deepStrictEqual([
    edgeState('stopped', 'working', true), edgeState('you', 'working', true), edgeState('you', 'turn', false), edgeState('you', 'waiting', false),
    edgeState('agent', 'turn', false), edgeState('', 'turn', false), edgeState('idle', '', false),
  ], ['stopped', 'waiting', 'turn', 'turn', 'working', 'turn', '']);
});

test('asksYou: an ask open whose state word is not Your turn; with none, a session waiting on you (N-15)', () => {
  const { asksYou } = require('../web/dashutil.js');
  const you = { word: 'Reply', actor: 'you', tone: 'you', count: 1 }, open = kind => ({ id: kind, kind, source: 'derived', state: 'open' });
  for (const [why, item, lead, want] of [
    ['a turn that ended', { step: you, asks: [open('turn')] }, 'turn', false],
    ['a session waiting at its prompt', { step: you, asks: [open('waiting')] }, 'waiting', false],
    ['a question', { step: you, asks: [open('question')] }, 'turn', true],
    ['a decision before an ended turn', { step: { ...you, word: 'Decide' }, asks: [open('decision'), open('turn')] }, 'turn', true],
    ['an answered ask', { step: you, asks: [{ ...open('question'), state: 'answered' }] }, 'turn', false],
    ['no ask, a session waiting on you', { step: you, asks: [] }, 'waiting', true],
    ['no ask, a turn', { step: you, asks: [] }, 'turn', false],
    ['nothing', null, '', false],
    // a workspace the inventory has no item of (the Board's edgeOf hands it {asks}): no step, its word guessed from its asks
    ['no step, a turn that ended', { asks: [open('turn')] }, 'turn', false],
    ['no step, a session waiting at its prompt', { asks: [open('waiting')] }, 'waiting', false],
    ['no step, a question', { asks: [open('question')] }, 'turn', true],
    ['no step, a decision', { asks: [open('decision')] }, '', true],
  ]) assert.strictEqual(asksYou(item, lead), want, why);
});

test('N-15: a page without wsjumputil.js (the one state word) fails loudly at the Board\'s words, never reading a turn that ended as a question', () => {
  // dashutil as a browser page loads it: no require, wsjumputil not loaded before it
  const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
  const page = vm.createContext({ wbprofile: require('../web/profile.js') });
  vm.runInContext(`${fs.readFileSync(path.join(__dirname, '..', 'web', 'dashutil.js'), 'utf8')};this.D = dashutil;`, page);
  const turn = { asks: [{ kind: 'turn', state: 'open' }] };
  assert.throws(() => page.D.asksYou(turn, 'turn'), /dashutil needs wsjumputil\.js/);
  assert.throws(() => page.D.dockWord('turn'), /dashutil needs wsjumputil\.js/);
  assert.strictEqual(page.D.asksYou({ asks: [] }, 'waiting'), true, 'with no ask open it needs no word');
});

test('N-15: the ask a turn that ended raises leaves the card at Your turn; a question asks you', () => {
  const { asksYou, edgeState, dockState } = require('../web/dashutil.js');
  const turn = { asks: [{ kind: 'turn', state: 'open' }] };
  const edge = edgeState('you', 'turn', asksYou(turn, 'turn'));
  assert.deepStrictEqual([edge, dockState({ edge, mark: 'turn' }).word], ['turn', 'Your turn']);
  assert.strictEqual(asksYou({ asks: [] }, 'turn'), false);
});

test('a refusal\'s lane label fits a lane', () => {
  const refusals = [
    ...['awaiting-review', 'in-review'].map(lane => dropRule(todoCard, lane)),
    dropRule({ kind: 'ticket', key: 'A-1', status: 'merged', lane: 'merged' }, 'staging'),
    dropRule({ kind: 'ticket', key: 'A-1', status: 'in-review', lane: 'in-review', openPRs: 1 }, 'todo'),
    dropRule({ kind: 'ticket', key: 'A-1', status: 'in-review', lane: 'in-review' }, 'todo'),
  ];
  assert.deepStrictEqual(refusals.map(r => dropLabel(r, 'X')), [
    'Start it first', 'Start it first', 'Follows Jira', 'Close its open PRs first', 'Still in review']);
  for (const r of refusals) {
    assert.ok(dropLabel(r, 'X').length <= 30, dropLabel(r, 'X'));
    assert.ok(r.refuse.length >= dropLabel(r, 'X').length, r.refuse);
  }
});

// ---- Back to To Do

const { TODO, backLabel, openPRs, endedPRs, todoProblem, todoRetry, todoPlan, reviewAside, originKept, strandedSessions, launchLane } = require('../web/dashutil.js');

const dragged = (key, status, extra = {}) => ({ kind: 'ticket', key, status, lane: laneOf(status), noTicket: key.startsWith('nt-'), live: false, openPRs: 0, ...extra });

test('keeps the work waiting to start in To Do, a status of its own, listed first', () => {
  assert.strictEqual(TODO, 'todo');
  assert.strictEqual(TICKET_STATUSES[0], TODO, 'todo first, as ticket set takes it');
  assert.strictEqual(laneOf(TODO), TODO);
  assert.strictEqual(lanes().filter(l => l.id === TODO).length, 1, 'one To Do lane, not one more for the status');
  assert.strictEqual(backLabel(), 'Back to To Do');
  withProfile({ ...PROFILE, lanes: { ...PROFILE.lanes, todo: 'Backlog' } }, () => assert.strictEqual(backLabel(), 'Back to Backlog', 'named as the workflow names it'));
  assert.strictEqual(wbprofile.statusLabel(TODO), 'To Do', 'the label the agent cards give the status (wbprofile.statusLabel)');
});

test('lists the ledger\'s todo items in To Do after the Jira issues, newest first', () => {
  const data = {
    todo: { ok: true, issues: [issue('J-2'), issue('J-1')] },
    tickets: [
      card('nt-old', 'todo', { started: '2026-02-01' }),
      card('nt-new', 'todo', { started: '2026-03-10' }),
      card('A-1', 'research'),
      card('nt-mid', 'todo', { started: '2026-03-05' }),
    ],
  };
  assert.deepStrictEqual(keysOf(boardLanes(data, { now: NOW })).todo, ['J-2', 'J-1', 'nt-new', 'nt-mid', 'nt-old'], 'Jira\'s order first, then by start');
  const moved = boardLanes(data, { now: NOW, moves: new Map([['A-1', 'todo'], ['nt-new', 'research']]) });
  assert.deepStrictEqual(keysOf(moved).todo, ['J-2', 'J-1', 'nt-mid', 'A-1', 'nt-old'], 'a move takes the card along at once, to its place by start');
  assert.deepStrictEqual(keysOf(moved).research, ['nt-new']);
});

test('lists the todo items of one day newest first, by when they went to To Do', () => {
  const at = time => `2026-10-19T${time}:00Z`;
  const data = {
    todo: { ok: true, issues: [] },
    tickets: [
      card('nt-zeta', 'todo', { started: '2026-10-19', updated: at('10:00') }),
      card('nt-alpha', 'todo', { started: '2026-10-19', updated: at('11:00') }),
      card('nt-mid', 'todo', { started: '2026-10-19', updated: at('12:00') }),
      card('DEMO-7', 'todo', { started: '2026-09-02', updated: at('13:00') }),
    ],
  };
  assert.deepStrictEqual(keysOf(boardLanes(data, { now: NOW })).todo, ['DEMO-7', 'nt-mid', 'nt-alpha', 'nt-zeta'],
    'added today in the order zeta, alpha, mid, then one back in To Do that started in September');
});

test('sends a ticket back to To Do from any lane, but not one with open PRs, nor one finished', () => {
  for (const s of ['research', 'implementing', 'verifying', 'awaiting-review', 'parked', 'blocked']) {
    assert.deepStrictEqual(dropRule(dragged('A-1', s), 'todo'), { act: 'todo' }, 'a Jira ticket in ' + s);
    assert.deepStrictEqual(dropRule(dragged('nt-fix', s), 'todo'), { act: 'todo' }, 'a no-ticket item in ' + s);
  }
  const prs = { act: 'todo', refuse: 'Close its open PRs first', label: 'Close its open PRs first' }, inReview = { act: 'todo', refuse: 'Refresh, or move it out of In Review first', label: 'Still in review' };
  assert.deepStrictEqual(dropRule(dragged('A-1', 'awaiting-review', { openPRs: 1 }), 'todo'), prs, 'a partial approval opened PRs while it awaits review');
  assert.deepStrictEqual(dropRule(dragged('A-1', 'pr-open'), 'todo'), inReview, 'its status says its PRs are open, and the ledger records none ended');
  assert.deepStrictEqual(dropRule(dragged('A-1', 'in-review'), 'todo'), inReview);
  assert.deepStrictEqual(dropRule(dragged('A-1', 'in-review', { endedPRs: 2 }), 'todo'), { act: 'todo' }, 'its PRs all closed or merged: their states decide');
  assert.deepStrictEqual(dropRule(dragged('A-1', 'in-review', { openPRs: 1, endedPRs: 1 }), 'todo'), prs);
  for (const s of ['merged', 'done']) assert.strictEqual(dropRule(dragged('A-1', s, { openPRs: 1 }), 'todo'), null, s + ': Clean up suits it');
  assert.strictEqual(dropRule(dragged('nt-fix', 'todo'), 'todo'), null, 'in To Do already');
  for (const s of ['starting', 'session exited']) assert.strictEqual(dropRule(dragged('A-1', s), 'todo'), null, 'no ledger entry: ' + s);
});

test('moves a todo item off To Do only onto Parked or Done, or to start it', () => {
  const nt = dragged('nt-fix', 'todo'), jira = dragged('A-1', 'todo');
  assert.deepStrictEqual(dropRule(nt, 'research'), { act: 'status', status: 'research' }, 'a no-ticket item moves, and no more: its session starts from its card');
  assert.deepStrictEqual(dropRule(nt, 'implementing'), { act: 'status', status: 'implementing' });
  assert.deepStrictEqual(dropRule(nt, 'parked'), { act: 'status', status: 'parked' });
  assert.deepStrictEqual(dropRule(nt, 'done'), { act: 'done' }, 'Done keeps its dialog');
  for (const lane of ['verifying', 'awaiting-review', 'in-review', 'merged', 'sessions']) assert.strictEqual(dropRule(nt, lane), null, lane);
  assert.deepStrictEqual(dropRule({ ...nt, live: true }, 'research'), { act: 'status', status: 'research' }, 'a live session runs it already');
  assert.strictEqual(dropRule({ ...nt, live: true }, 'verifying'), null);
  for (const lane of ['research', 'implementing', 'verifying']) assert.deepStrictEqual(dropRule(jira, lane), { act: 'status', status: lane }, 'a Jira ticket starts as a To Do issue: ' + lane);
  assert.deepStrictEqual(dropRule(jira, 'parked'), { act: 'status', status: 'parked' });
  assert.deepStrictEqual(dropRule(jira, 'done'), { act: 'done' });
  for (const lane of ['awaiting-review', 'in-review', 'merged']) assert.strictEqual(dropRule(jira, lane), null, lane);
});

test('takes no drop of a ticket the ticket tool would do without one', () => {
  const lanes = ['todo', 'research', 'implementing', 'verifying', 'awaiting-review', 'in-review', 'merged', 'done', 'parked'];
  withProfile(PROFILE_OFF, () => {
    for (const s of ['research', 'implementing', 'verifying', 'awaiting-review', 'pr-open', 'in-review', 'merged', 'done', 'parked']) {
      for (const lane of lanes.filter(l => l !== laneOf(s))) {
        assert.strictEqual(dropRule(dragged('A-1', s), lane), null, `a Jira ticket in ${s} onto ${lane}`);
        assert.strictEqual(dropRule(dragged('nt-fix', s), lane), null, `a no-ticket item in ${s} onto ${lane}`);
      }
    }
    assert.strictEqual(dropRule(dragged('A-1', 'in-review'), 'todo'), null, 'no Back to To Do, nor its refusal');
    const nt = dragged('nt-fix', 'todo'), jira = dragged('A-1', 'todo');
    for (const lane of lanes.filter(l => l !== 'todo')) assert.strictEqual(dropRule(nt, lane), null, 'no launch, move or Done of a no-ticket item: ' + lane);
    assert.strictEqual(dropRule({ ...nt, live: true }, 'research'), null);
    for (const lane of ['research', 'implementing', 'verifying', 'awaiting-review', 'in-review', 'merged', 'done', 'parked']) assert.strictEqual(dropRule(jira, lane), null, 'a move is the ticket tool\'s, and a drag starts nothing: ' + lane);
    const at = lane => ({ kind: 'session', key: 'tmux:adhoc-sh-1', status: '', lane });
    assert.deepStrictEqual([dropRule(at('implementing'), 'parked'), dropRule(at('parked'), 'done'), dropRule(at('done'), 'implementing')],
      [{ act: 'park' }, { act: 'dismiss' }, { act: 'restore' }], 'a session\'s marks are no ticket tool\'s');
  });
  withProfile({ ...PROFILE, features: { ...PROFILE.features, ticketTool: false }, tool: '' }, () => {
    assert.deepStrictEqual(dropRule(dragged('A-1', 'merged'), 'staging'), { act: 'status', refuse: 'Released follows Jira: a refresh moves a merged ticket here once Jira says so', label: 'Follows Jira' },
      'the staged lane still says why it takes none');
    assert.strictEqual(dropRule(dragged('A-1', 'merged'), 'done'), null);
  });
});

test('counts a ticket\'s PRs that may be open, and those ended, as the ledger has them', () => {
  const pr = state => ({ name: 'r', pr: { url: 'https://github.com/o/r/pull/1', state } });
  const repos = [pr('OPEN'), pr('MERGED'), pr('open'), { name: 'x' }, pr('CLOSED'), null, pr(undefined), pr('')];
  assert.strictEqual(openPRs(card('A-1', 'awaiting-review', { repos })), 4, 'open, or recorded but not refreshed yet, as a partial approval records them');
  assert.strictEqual(endedPRs(card('A-1', 'awaiting-review', { repos })), 2);
  assert.strictEqual(openPRs(card('A-1', 'research')), 0);
  assert.deepStrictEqual([openPRs(null), endedPRs(null)], [0, 0]);
});

test('words why the server sent nothing back to To Do', () => {
  assert.strictEqual(todoProblem('A-1', { error: 'todo' }), 'A-1 is in To Do already');
  assert.strictEqual(todoProblem('A-1', { error: 'finished' }), 'A-1 is merged or done: Clean up suits it, not Back to To Do');
  assert.strictEqual(todoProblem('A-1', { error: 'open-prs', detail: 'A-1 has open PRs: https://github.com/o/web/pull/12; close them first\nmore' }),
    'A-1 has open PRs: https://github.com/o/web/pull/12; close them first', 'the server says which, or why they may be open');
  assert.strictEqual(todoProblem('A-1', { error: 'open-prs' }), 'A-1 has open PRs: close them first');
  assert.strictEqual(todoProblem('A-1', { error: 'blocked', detail: 'A-1 clean --reset would:\n…' }), 'Back to To Do refuses until what blocks it is fixed, or Force');
  assert.strictEqual(todoProblem('A-1', { error: 'busy', detail: 'A-1-2 is working' }), 'Sessions of A-1 are at work (A-1-2 is working): tick Stop to end them');
  assert.strictEqual(todoProblem('A-1', { error: 'submitting' }), 'A submit or review round of A-1 is running; try again once it is through');
  assert.strictEqual(todoProblem('A-1', { error: 'other' }), 'other');
  assert.strictEqual(todoProblem('A-1', null, 'unknown ticket A-1'), 'unknown ticket A-1');
  assert.strictEqual(todoProblem('A-1', {}), 'The request failed');
});

test('takes up any run that did not go through with the dry run again, never with the choices made before', () => {
  const refused = (error, detail) => ({ ok: false, status: 409, json: { error, detail } });
  assert.deepStrictEqual(todoRetry('A-1', refused('submitting', 'A-1 is under review')),
    { why: 'A submit or review round of A-1 is running (A-1 is under review); try again once it is through', ran: false, busy: false },
    'a refusal changed nothing: its dry run takes the old one\'s place');
  assert.deepStrictEqual(todoRetry('A-1', refused('busy', 'A-1-2 is working')),
    { why: 'Sessions of A-1 are at work (A-1-2 is working): tick Stop to end them', ran: false, busy: true }, 'Stop stays to tick');
  for (const error of ['blocked', 'open-prs', 'todo', 'finished']) assert.strictEqual(todoRetry('A-1', refused(error, '')).ran, false, error);
  const jiraFailed = { ok: true, status: 200, json: { ok: false, steps: [
    { cmd: 'ticket clean A-1 --reset --dry-run', exitCode: 0 }, { cmd: 'twg jira workitem transition --id A-1 --transition-id 11', exitCode: 1 }] } };
  assert.deepStrictEqual(todoRetry('A-1', jiraFailed), { why: 'Stopped at twg jira workitem transition --id A-1 --transition-id 11 (exit 1)', ran: true, busy: false },
    'a run that failed partway: its dry run shows under the steps it took');
  for (const r of [{ ok: false, status: 500, json: null, text: 'boom' }, { ok: false, status: 0, json: null, text: 'Failed to fetch' }, null]) {
    assert.deepStrictEqual(todoRetry('A-1', r), { why: 'Back to To Do failed', ran: true, busy: false }, 'it may have run steps: ' + (r && r.status));
  }
});

test('says what Back to To Do does, by its Jira issue as the dry run read it', () => {
  const tail = ', terminals ended, space (the docs and captures in its ticket-docs with it) and ticket branches removed, taken off the board. It shows in To Do again while it is assigned to you; '
    + 'its docs in ~/notes/docs stay.';
  assert.deepStrictEqual(todoPlan('A-1'), { text: 'Jira back to To Do' + tail, warn: '', stop: '' }, 'before the dry run answered');
  assert.deepStrictEqual(todoPlan('A-1', { jira: { status: 'In Progress', category: 'indeterminate', moves: true } }), { text: 'Jira back to To Do from In Progress' + tail, warn: '', stop: '' });
  assert.deepStrictEqual(todoPlan('A-1', { jira: { status: 'To Do', category: 'new', moves: false } }), { text: 'Jira already To Do' + tail, warn: '', stop: '' });
  assert.deepStrictEqual(todoPlan('A-1', { jira: { status: 'Closed', category: 'done', moves: false } }), { text: 'Nothing changes: Back to To Do stops at Jira, as it never moves an issue back out of done.',
    warn: '', stop: 'A-1 is Closed in Jira; Back to To Do does not move it back' }, 'done in Jira: it stops, the button off');
  const unread = todoPlan('A-1', { jira: { status: '', category: '', moves: false, error: 'twg: not configured\nmore' } });
  assert.deepStrictEqual([unread.text, unread.stop], ['Jira back to To Do' + tail, '']);
  assert.strictEqual(unread.warn, 'Cannot read its status in Jira: twg: not configured. The reset tries to move it back to To Do all the same.');
  assert.deepStrictEqual(todoPlan('nt-fix', { noTicket: true, jira: { category: 'done' } }), { text: 'Its brief stays; its space (the docs and captures in its ticket-docs with it), branches and sessions go; it waits in To Do.', warn: '', stop: '' },
    'a no-ticket item has no Jira issue to move');
  withProfile({ ...PROFILE, jira: { ...PROFILE.jira, reopenStatus: 'Backlog' }, lanes: { ...PROFILE.lanes, todo: 'Backlog' } }, () => {
    assert.ok(todoPlan('A-1', { jira: { status: 'In Progress', category: 'indeterminate', moves: true } }).text.startsWith('Jira back to Backlog from In Progress, terminals ended,'));
  });
  withProfile({ ...PROFILE, jira: { ...PROFILE.jira, reopenStatus: '' } }, () => {
    assert.strictEqual(todoPlan('A-1').text, 'Jira stays as it is' + tail, 'a workflow with no status to move back to leaves Jira alone');
  });
  withProfile(PROFILE_OFF, () => {
    assert.strictEqual(todoPlan('A-1').text, 'Jira stays as it is, terminals ended, space (the docs and captures in its ticket-docs with it) and ticket branches removed, taken off the board ' +
      'and archived; its docs in ~/.local/share/workbench/docs stay.', 'Jira off: no To Do lane lists the issue again');
  });
});

test('says what becomes of the review of the space, and of the branches origin keeps', () => {
  assert.strictEqual(reviewAside(null), '', 'no review');
  assert.strictEqual(reviewAside({ round: 1, open: 0, drafts: 0, outdated: 0, verdict: '' }), '', 'an empty one is not kept');
  assert.strictEqual(reviewAside({ round: 2, open: 3, drafts: 2, outdated: 0, verdict: 'changes' }),
    'Its review is set aside in ~/tickets/.backups, its 2 draft comments never sent with it; started again, the ticket begins a new one.');
  assert.strictEqual(reviewAside({ round: 2, open: 0, drafts: 0, outdated: 1, verdict: 'changes' }),
    'Its review is set aside in ~/tickets/.backups; started again, the ticket begins a new one.');
  const plan = 'A-1 clean --reset would:\n  web: remove /ws/A-1/web (wtg delete)\n  web: delete local branch me/A-1\n';
  assert.strictEqual(originKept(plan), '');
  assert.strictEqual(originKept(plan + '  web: origin keeps me/A-1, which the ticket resumes from when it starts again\n'),
    'Origin keeps the branches it pushed: started again, the ticket resumes from them.');
  assert.strictEqual(originKept(null), '');
});

test('starts a no-ticket item waiting in To Do or Parked by its launch, as a drop on Research does', () => {
  const live = [{ state: 'working' }];
  assert.strictEqual(launchLane(card('nt-later', 'todo', { noTicket: true })), 'research', 'out of To Do once its session starts');
  assert.strictEqual(launchLane(card('nt-later', 'parked', { noTicket: true })), 'research');
  assert.strictEqual(launchLane(card('nt-later', 'todo', { noTicket: true, sessions: live })), '', 'a live session runs it already');
  assert.strictEqual(launchLane(card('nt-later', 'implementing', { noTicket: true })), '', 'at work: the New ticket workspace dialog starts another');
  assert.strictEqual(launchLane(card('DEMO-4', 'todo')), '', 'a Jira ticket starts in the dialog');
  assert.strictEqual(launchLane(null), '');
  withProfile(PROFILE_OFF, () => assert.strictEqual(launchLane(card('nt-later', 'todo', { noTicket: true })), '', 'no ticket tool to launch it: the dialog starts it'));
});

test('finds the sessions a removed space would leave running outside Workbench\'s terminals', () => {
  const outside = { id: 'c1', agent: 'claude', state: 'working', cwd: '/ws/A-1/web', name: 'web-7', host: { app: 'GoLand' } };
  const data = {
    sessions: [outside, { id: 'c2', agent: 'claude', state: 'idle', cwd: '/ws/A-10' }, { id: 'c3', agent: 'claude', state: 'exited', cwd: '/ws/A-1' },
      { id: 'tmux:A-1-2', agent: 'claude', state: 'working', cwd: '/ws/A-1', tmux: { session: 'A-1-2' } }],
    tickets: [{ key: 'A-1', sessions: [outside, { id: 'c4', agent: 'codex', state: 'idle', cwd: '/ws/A-1' }] }],
  };
  assert.deepStrictEqual(strandedSessions(data, '/ws/A-1').map(s => s.id), ['c1', 'c4'], 'live, outside the terminals, in the space; once each');
  assert.deepStrictEqual(strandedSessions(data, ''), [], 'no space');
  assert.deepStrictEqual(strandedSessions(null, '/ws/A-1'), []);
});

// ---- the sessions of no ticket the board parks or dismisses

const { SESSION_HIDDEN, cameBack, sessionPlace, sessionLane, placeTip, placeActs, placeState, placeNote } = require('../web/dashutil.js');

test('places a session of no ticket by its mark, back in Implementing once it showed activity since', () => {
  const at = '2026-10-16T12:00:00Z';
  const shell = (lastActive, since = lastActive) => ({ id: 'tmux:adhoc-sh-1', agent: 'shell', state: 'idle', lastActive, since });
  const quiet = shell('2026-10-16T11:00:00Z');
  const marks = state => ({ 'tmux:adhoc-sh-1': { state, at } });
  assert.strictEqual(sessionPlace(quiet, {}), 'implementing');
  assert.strictEqual(sessionPlace(quiet, null), 'implementing', 'a server keeping no marks');
  assert.strictEqual(sessionPlace(quiet, marks('parked')), 'parked');
  assert.strictEqual(sessionPlace(quiet, marks('dismissed')), SESSION_HIDDEN);
  assert.strictEqual(sessionPlace(quiet, marks('done')), 'implementing', 'a state the board does not know');
  assert.strictEqual(sessionPlace({ ...quiet, id: 'tmux:adhoc-sh-2' }, marks('parked')), 'implementing', 'by its id');
  for (const [s, back, why] of [
    [quiet, false, 'quiet since'],
    [shell(at), false, 'active in the second it was marked, before it'],
    [shell('2026-10-16T12:00:01Z'), true, 'active since'],
    [shell('2026-10-16T11:00:00Z', '2026-10-16T12:05:00Z'), true, 'in a state since, as one that exited'],
    [shell(''), false, 'no activity known'],
  ]) {
    assert.strictEqual(cameBack(s, { state: 'parked', at }), back, why);
    assert.strictEqual(sessionPlace(s, marks('dismissed')), back ? 'implementing' : SESSION_HIDDEN, why);
  }
  assert.strictEqual(cameBack(shell('2026-10-16T13:00:00Z'), { state: 'parked' }), false, 'a mark on its way to the server holds');
  assert.strictEqual(cameBack(quiet, null), false);
  assert.deepStrictEqual(['implementing', 'parked', SESSION_HIDDEN].map(p => sessionLane(p)), ['implementing', 'parked', '']);
  assert.strictEqual(sessionLane(SESSION_HIDDEN, true), 'done', 'Show dismissed lists it in Done');
});

test('offers Park, Dismiss and Restore by where a session card is, as the drops do', () => {
  assert.deepStrictEqual(placeActs('implementing'), ['park', 'dismiss']);
  assert.deepStrictEqual(placeActs('parked'), ['restore', 'dismiss']);
  assert.deepStrictEqual(placeActs(SESSION_HIDDEN), ['restore', 'park']);
  assert.deepStrictEqual(placeActs('elsewhere'), []);
  const onto = { park: 'parked', dismiss: 'done', restore: 'implementing' };
  for (const place of ['implementing', 'parked', SESSION_HIDDEN]) {
    for (const act of placeActs(place)) assert.deepStrictEqual(dropRule({ kind: 'session', lane: sessionLane(place, true) }, onto[act]), { act }, `${place}: ${act}`);
  }
  assert.deepStrictEqual(['park', 'dismiss', 'restore', 'kill'].map(placeState), ['parked', 'dismissed', '', undefined]);
  assert.strictEqual(placeNote('park', 'adhoc-sh-1'), 'Parked adhoc-sh-1: it comes back to Implementing once it shows activity');
  assert.strictEqual(placeNote('dismiss', ''), 'Dismissed the session: it comes back to Implementing once it shows activity; Show dismissed in Done lists it');
  assert.strictEqual(placeNote('restore', 'web-7'), 'web-7 is back in Implementing', 'its name as it is');
  assert.strictEqual(placeNote('restore', ''), 'The session is back in Implementing');
  assert.strictEqual(placeTip('parked', 'Oct 16, 12:00'), 'Parked Oct 16, 12:00: it comes back to Implementing once it shows activity');
  assert.strictEqual(placeTip(SESSION_HIDDEN), 'Dismissed: it comes back to Implementing once it shows activity');
  assert.strictEqual(placeTip('implementing', 'Oct 16, 12:00'), '');
});

test('keeps a started To Do issue\'s summary until its ticket has a title, a day at most', () => {
  const now = Date.parse('2026-10-16T12:00:00Z'), hour = 3600e3;
  const saved = {
    'A-1': { title: 'Add CSV export', at: now - hour },        // starting: no title yet
    'A-2': { title: 'Fix the banner', at: now - hour },        // the ledger has one now
    'A-3': { title: 'Docs', at: now - hour },                  // its Jira summary came
    'A-4': { title: 'Old start', at: now - 25 * hour },        // a day went by
    'A-5': { title: 'Not on the board yet', at: now - 2 * hour },
    'A-6': { title: '', at: now }, 'A-7': { title: 'No time' }, 'A-8': 'junk', 'A-9': null,
  };
  const tickets = [card('A-1', 'starting'), card('A-2', 'research', { title: 'Fix the banner' }), card('A-3', 'research', { jira: { summary: 'Docs' } })];
  assert.deepStrictEqual(startTitles(saved, tickets, now, 24 * hour), {
    'A-1': { title: 'Add CSV export', at: now - hour },
    'A-5': { title: 'Not on the board yet', at: now - 2 * hour },
  });
  assert.deepStrictEqual(Object.keys(startTitles(saved, null, now, 24 * hour)), ['A-1', 'A-2', 'A-3', 'A-5'], 'without a board, only age counts');
  const one = { 'A-1': { title: 'Add CSV export', at: now } };
  assert.deepStrictEqual(startTitles(one, [], now + 24 * hour - 1), one, 'the default keep is a day');
  assert.deepStrictEqual(startTitles(one, [], now + 24 * hour), {});
  for (const junk of [null, undefined, 'x', 42, ['A-1']]) assert.deepStrictEqual(startTitles(junk, tickets, now), {}, String(junk));
});

test('marks a ticket done without a dialog only when nothing of it is left here', () => {
  const none = { space: false, worktrees: [], branches: [] };
  const t = (local, extra = {}) => ({ key: 'A-1', status: 'in-review', space: { path: '/ws/A-1' }, local, ...extra });
  assert.ok(keepsNothing(t(none), {}));
  for (const [local, data, what] of [[{ ...none, space: true }, {}, 'a space'], [{ ...none, worktrees: ['/src/web/.claude/worktrees/A-1'] }, {}, 'a worktree'],
    [{ ...none, branches: ['web:b'] }, {}, 'a branch'], [none, { tickets: [{ key: 'A-1', sessions: [{ id: 's', tmux: { session: 'A-1-claude', ticket: 'A-1' } }] }] }, 'a session'],
    [null, {}, 'unknown without the server\'s local field']]) assert.ok(!keepsNothing(t(local), data), what);
  assert.ok(!keepsNothing(null, {}));
  assert.strictEqual(doneAction(t(none), {}), 'mark');
  assert.strictEqual(doneAction(t({ ...none, branches: ['web:b'] }), {}), 'dialog');
  assert.strictEqual(doneAction(t({ ...none, space: true }), {}), 'dialog');
  assert.strictEqual(doneAction(t({ ...none, worktrees: ['/src/web/.claude/worktrees/A-1'] }), {}), 'dialog');
  assert.strictEqual(doneAction(t(none), { sessions: [{ id: 's', tmux: { session: 'A-1-sh-1', workspace: '/ws/A-1' } }] }), 'dialog', 'a terminal to kill');
  assert.strictEqual(doneAction(t(null), {}), 'dialog', 'unknown without the server\'s local field');
  assert.strictEqual(doneAction(null, {}), 'dialog');
});

test('hands an approved ticket to its own claude session', () => {
  assert.strictEqual(submitPrompt('A-1'), 'A-1 has been reviewed and approved. Run /ticket:commit A-1, then /ticket:draft-pr A-1.');
  withProfile(PROFILE_OFF, () => assert.ok(submitPrompt('A-1').startsWith('A-1 has been reviewed and approved.\n\nCommit the work and open draft pull requests:\n1. In each worktree under /home/me/.local/share/workbench/spaces/A-1 '),
    'without an approve skill, the built-in prompt the server previews'));
  const claude = (session, extra = {}) => ({ id: session, state: 'idle', agent: 'claude', tmux: { session, ticket: 'A-1', kind: 'claude' }, ...extra });
  const data = {
    sessions: [{ id: 'sh', state: 'idle', agent: 'shell', tmux: { session: 'A-1-sh-1', ticket: 'A-1', kind: 'shell' } }, claude('A-1-claude-2', { state: 'working' })],
    tickets: [{ key: 'A-1', sessions: [claude('A-1-claude', { state: 'exited', tmux: { session: 'A-1-claude', ticket: 'A-1', kind: 'claude', dead: true } })] }],
  };
  assert.deepStrictEqual(submitTarget(data, 'A-1'), { name: 'A-1-claude', state: 'exited', dead: true });
  assert.deepStrictEqual(submitTarget({ sessions: data.sessions }, 'A-1'), { name: 'A-1-claude-2', state: 'working', dead: false });
  const own = claude('A-1-3', { tmux: { session: 'A-1-3', ticket: 'A-1', kind: 'claude', role: 'ticket' } });
  assert.deepStrictEqual(submitTarget({ sessions: [...data.sessions, own] }, 'A-1'), { name: 'A-1-3', state: 'idle', dead: false }, 'its own session, by its tags');
  assert.strictEqual(submitTarget({ sessions: [data.sessions[0]] }, 'A-1'), null, 'a shell takes no prompt');
  assert.strictEqual(submitTarget({}, 'A-1'), null);
});

test('says ahead when the hand-off would be refused, and what to do instead', () => {
  const at = (state, dead = false) => ({ name: 'A-1-claude', state, dead });
  assert.strictEqual(submitBlocked(at('working')), 'A-1-claude is working: send this once its turn ends.');
  assert.strictEqual(submitBlocked(at('starting')), 'A-1-claude is starting: send this once its turn ends.');
  assert.strictEqual(submitBlocked(at('waiting')), 'A-1-claude is waiting for you: answer it before you send this.');
  for (const t of [at('idle'), at('exited', true), at('working', true), at(''), null]) assert.strictEqual(submitBlocked(t), '', JSON.stringify(t));
});

test('words why a hand-off was refused', () => {
  assert.strictEqual(submitProblem('A-1', { error: 'busy', detail: 'running Bash' }), "A-1's Claude session is working (running Bash); send it again once its turn ends");
  assert.strictEqual(submitProblem('A-1', { error: 'waiting' }), "A-1's Claude session is waiting for you; answer it first");
  assert.match(submitProblem('A-1', { error: 'external', detail: 'pid 42' }), /outside Workbench \(pid 42\); paste the prompt there yourself$/);
  assert.strictEqual(submitProblem('A-1', { error: 'no-session' }), 'A-1 has no Claude session to resume');
  assert.strictEqual(submitProblem('A-1', { error: 'no-directory', detail: 'its directory is gone' }), "Cannot resume A-1's conversation (its directory is gone)");
  assert.strictEqual(submitProblem('A-1', { error: 'submitting' }), 'The commit and draft PR request of A-1 is on its way already');
  assert.strictEqual(submitProblem('A-1', null, 'ticket CLI failed'), 'ticket CLI failed');
  assert.strictEqual(submitProblem('A-1', {}), 'The request failed');
});

test('reads Jira priorities, issue types and links', () => {
  assert.deepStrictEqual(['Highest', 'Blocker', 'High', 'medium', 'Low', 'Trivial', 'P2', '', null].map(priorityLevel), ['highest', 'highest', 'high', 'medium', 'low', 'lowest', '', '', '']);
  assert.deepStrictEqual(['Story', 'Bug', 'Task', 'Sub-task', 'Subtask', 'Epic', 'Spike', undefined].map(issueKind), ['story', 'bug', 'task', 'subtask', 'subtask', 'epic', '', '']);
  assert.deepStrictEqual([{ key: 'nt-fix-login' }, { key: 'A-1', noTicket: true }, { key: 'A-1', type: 'Story' }, { key: 'A-1', type: 'Sub-task' }, { key: 'A-1', type: 'Epic' },
    { key: 'A-1', type: 'Spike' }, { key: 'A-1', type: '' }, null].map(cardKind), ['nt', 'nt', 'story', 'subtask', 'epic', '', '', ''], 'a card\'s icon: a no-ticket item has its own');
  assert.strictEqual(linkPhrase({ type: 'Blocks', direction: 'outward' }), 'blocks');
  assert.strictEqual(linkPhrase({ type: 'Blocks', direction: 'inward' }), 'is blocked by');
  assert.strictEqual(linkPhrase({ type: 'Relates', direction: 'inward' }), 'relates to');
  assert.strictEqual(linkPhrase({ type: 'is cloned by', direction: 'inward' }), 'is cloned by');
  assert.strictEqual(linkPhrase({}), 'links to');
});

test('names a ticket\'s docs by what follows its key', () => {
  assert.strictEqual(docLabel('PROJ-1-export-plan.md', 'PROJ-1'), 'export-plan');
  assert.strictEqual(docLabel('PROJ-1-review.md', 'PROJ-1'), 'review');
  assert.strictEqual(docLabel('PROJ-1.md', 'PROJ-1'), 'PROJ-1');
  assert.strictEqual(docLabel('notes.md', 'PROJ-1'), 'notes');
});

// ---- no-ticket items

const {
  isNoTicketKey, isNoTicket, hasLive, noTicketSlug, noTicketKey, boardKeys, criteriaLines, criterionId, noTicketProblem, localRequest,
  drawerTabs, drawerTab, headStatus, briefPath, briefOf, plansOf, briefTitle, briefOptions, briefFields, NO_TICKET_LIMITS,
} = require('../web/dashutil.js');

test('reads back what a brief was made of, as local.go writes one', () => {
  const md = '# Fix the copy\n\nKey: nt-fix (no Jira ticket)\n\n## Acceptance criteria\n\n- R-01: it reads well\n- R-02: no typos: none\n\n## Guidance\n\nLook at the footer.\n\n### Notes\n\nAnd the header.\n\n## Options\n\n- Model: opus\n';
  assert.deepStrictEqual(briefFields(md), { title: 'Fix the copy', criteria: ['it reads well', 'no typos: none'], guidance: 'Look at the footer.\n\n### Notes\n\nAnd the header.' });
  assert.deepStrictEqual(briefFields('# Bare\n\nKey: nt-bare (no Jira ticket)\n\n## Acceptance criteria\n\n## Guidance\n'), { title: 'Bare', criteria: [], guidance: '' }, 'none given');
  assert.deepStrictEqual(briefFields('## Guidance\n\n```\n## Options\n```\n\n## Options\n\n- Effort: low\n'), { title: '', criteria: [], guidance: '```\n## Options\n```' }, 'up to the last Options');
  assert.deepStrictEqual(briefFields(undefined), { title: '', criteria: [], guidance: '' });
});

test('reads the options a brief starts its item with, as local.go does', () => {
  const brief = opts => `# Fix the copy\n\nKey: nt-fix\n\n## Acceptance criteria\n\n- R-01: it reads well\n\n## Options\n\n${opts}\n`;
  const none = { model: '', effort: '', review: '', plan: '', planner: '', plannerEffort: '' };
  assert.deepStrictEqual(briefOptions(brief('- Model: opus\n- Effort: high\n- Review effort: max')), { ...none, model: 'opus', effort: 'high', review: 'max' });
  assert.deepStrictEqual(briefOptions(brief('- Model: `claude-opus-5-5[1m]`\n- Effort: XHigh')), { ...none, model: 'claude-opus-5-5[1m]', effort: 'xhigh' }, 'backticks go, case folds');
  assert.deepStrictEqual(briefOptions(brief('- Model: not a model!\n- Effort: huge\n- Review effort: extreme')), none, 'values claude refuses');
  assert.deepStrictEqual(briefOptions(brief('- Effort: low') + '\n## Notes\n\n- Model: sonnet\n'), { ...none, effort: 'low' }, 'the section ends at the next heading');
  assert.deepStrictEqual(briefOptions('## Options\n\n- Model: haiku\n\n## Options\n\n- Effort: max\n'), { ...none, effort: 'max' }, 'the last Options section');
  assert.deepStrictEqual(briefOptions('# Fix the copy\n'), none);
  assert.deepStrictEqual(briefOptions(undefined), none);
  assert.deepStrictEqual(briefOptions(brief('- Review effort: high\n- Plan effort: max\n- Planner: codex at xhigh')),
    { ...none, review: 'high', plan: 'max', planner: 'codex', plannerEffort: 'xhigh' }, 'the plan options local.go writes');
  assert.deepStrictEqual(briefOptions(brief('- Plan effort: `High`\n- Planner: Fable')), { ...none, plan: 'high', planner: 'fable' });
  for (const [line, want] of [['- Plan effort: thorough', none], ['- Planner: gemini', none], ['- Planner: fable at ultra', none], ['- Planner: fable at', none],
    ['- Planner: codex at low at high', none], ['- Planner: session at high', none], ['- Planner: session', { ...none, planner: 'session' }],
    ['- Planner: Codex  at ULTRA', { ...none, planner: 'codex', plannerEffort: 'ultra' }]]) {
    assert.deepStrictEqual(briefOptions(brief(line)), want, line);
  }
});

test('keeps a no-ticket item\'s key as it is, never as a Jira key', () => {
  for (const key of ['nt-fix-export-copy', 'nt-2026', 'nt-a', 'nt-fix-2', ' nt-fix-export-copy ']) assert.strictEqual(parseTicketKey(key), key.trim(), key);
  assert.strictEqual(parseTicketKey('NT-2026'), 'NT-2026', 'upper case is a Jira key');
  for (const key of ['nt-', 'nt--x', 'nt-x-', 'nt-Fix', 'nt-fix restore', 'nt-' + 'x'.repeat(55)]) assert.ok(!isNoTicketKey(key), key);
  assert.ok(isNoTicketKey('nt-' + 'x'.repeat(54)), 'its session, <key>-claude, still fits a tmux name');
  assert.strictEqual(parseTicketKey('nt-Fix'), null);
  assert.ok(!isNoTicketKey('PROJ-1') && !isNoTicketKey(null) && !isNoTicketKey(undefined));
});

test('tells no-ticket items by the server\'s word or by their key', () => {
  assert.ok(isNoTicket({ key: 'nt-fix', jiraUrl: null }));
  assert.ok(isNoTicket({ key: 'odd-key', noTicket: true }));
  assert.ok(!isNoTicket({ key: 'PROJ-1', jiraUrl: 'https://x/browse/PROJ-1' }));
  assert.ok(!isNoTicket(null));
});

test('previews a new item\'s key from its title, as the server makes it', () => {
  const translit = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'web', 'translit.json'), 'utf8'));
  const keys = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'testdata', 'local', 'keys.json'), 'utf8'));
  for (const [title, key] of Object.entries(keys)) assert.strictEqual(noTicketKey(title, new Set(), translit), key, `${title}: local_test.go holds the server to the same keys`);
  assert.strictEqual(noTicketSlug('a'.repeat(39) + ' bc'), 'a'.repeat(39), 'cut at 40 characters, no trailing dash');
  assert.strictEqual(noTicketSlug('x'.repeat(50)).length, 40);
  assert.strictEqual(noTicketSlug('7'.repeat(50)), 'item-' + '7'.repeat(35));
  assert.strictEqual(noTicketSlug('a ' + 'x'.repeat(45)), 'a-' + 'x'.repeat(38), 'not after a word that would lose over half');
  assert.strictEqual(noTicketKey('Fix the copy'), 'nt-fix-the-copy');
  assert.strictEqual(noTicketKey('Fix the copy', new Set(['nt-fix-the-copy', 'nt-fix-the-copy-2'])), 'nt-fix-the-copy-3');
  assert.strictEqual(noTicketKey('!!!'), 'nt-item');
  assert.strictEqual(noTicketKey('nt-role-copy'), 'nt-role-copy', 'a title that starts nt- is not prefixed twice');
  assert.ok(isNoTicketKey(noTicketKey('x'.repeat(80))));
  assert.deepStrictEqual([...boardKeys({ tickets: [{ key: 'nt-a' }, { key: 'A-1' }, null], sessions: [{ ticket: 'nt-b' }, {}] })].sort(), ['A-1', 'nt-a', 'nt-b']);
  assert.strictEqual(boardKeys(null).size, 0);
});

test('reads acceptance criteria one per line, dropping pasted list markers', () => {
  assert.deepStrictEqual(criteriaLines(' Users can copy a link \n\n- Downloads expire\r\n* [ ] Admins see it\n2. Retries are capped\n10) Logs say why\n- R-07: Kept as typed\nR-3 Numbered\n2FA codes still work\n3.5 seconds at most\n   '),
    ['Users can copy a link', 'Downloads expire', 'Admins see it', 'Retries are capped', 'Logs say why', 'Kept as typed', 'Numbered', '2FA codes still work', '3.5 seconds at most']);
  assert.deepStrictEqual(criteriaLines('R-4) Fourth\tline\rr02: fifth\nR2D2 is a robot\n- 1. Nested\n1. [x] R-02: Done\n- \n1234. Kept'),
    ['Fourth line', 'fifth', 'R2D2 is a robot', 'Nested', 'Done', '-', '1234. Kept'], 'what the server would take off is gone already');
  assert.deepStrictEqual(criteriaLines(''), []);
  assert.deepStrictEqual(criteriaLines(null), []);
  assert.deepStrictEqual([0, 8, 29].map(criterionId), ['R-01', 'R-09', 'R-30']);
});

test('checks a new item as the server does', () => {
  const ok = { title: 'Fix the copy', criteria: ['a'], guidance: 'g', model: '' };
  assert.strictEqual(noTicketProblem(ok), null);
  assert.strictEqual(noTicketProblem({ ...ok, criteria: [], guidance: '' }), null, 'criteria and guidance are optional');
  const field = f => (noTicketProblem({ ...ok, ...f }) || {}).field;
  assert.strictEqual(field({ title: '  ' }), 'title');
  assert.strictEqual(field({ title: 'x'.repeat(NO_TICKET_LIMITS.title + 1) }), 'title');
  assert.strictEqual(field({ title: '😀'.repeat(NO_TICKET_LIMITS.title) + 'a' }), 'title');
  assert.strictEqual(field({ title: 'é'.repeat(NO_TICKET_LIMITS.title - 1) + 'a' }), undefined, 'characters, not UTF-16 units or bytes');
  assert.strictEqual(field({ title: '!!!' }), undefined, 'the server keys it nt-item');
  assert.strictEqual(field({ criteria: Array(NO_TICKET_LIMITS.criteria + 1).fill('c') }), 'criteria');
  assert.strictEqual(field({ criteria: Array(NO_TICKET_LIMITS.criteria).fill('c') }), undefined);
  assert.match(noTicketProblem({ ...ok, criteria: ['c', 'x'.repeat(501)] }).message, /^R-02 is longer than 500/);
  assert.strictEqual(field({ guidance: 'x'.repeat(16 << 10) }), undefined);
  assert.strictEqual(field({ guidance: 'é'.repeat(8 << 10) + 'x' }), 'guidance', 'bytes of UTF-8');
  assert.strictEqual(field({ model: 'opus 4' }), 'model');
  for (const review of ['', ...REVIEW_EFFORTS]) assert.strictEqual(field({ review }), undefined, review);
  assert.deepStrictEqual(noTicketProblem({ ...ok, review: 'thorough' }), { field: 'review', message: 'A review effort is one of auto, light, medium, high, max' });
  for (const plan of ['', ...PLAN_EFFORTS]) assert.strictEqual(field({ plan }), undefined, plan);
  for (const planner of ['', ...PLANNERS]) assert.strictEqual(field({ planner }), undefined, planner);
  assert.strictEqual(field({ planner: 'codex', plannerEffort: 'ultra' }), undefined);
  assert.deepStrictEqual(noTicketProblem({ ...ok, plan: 'deep' }), { field: 'plan', message: 'A plan effort is one of auto, light, medium, high, max' });
  assert.deepStrictEqual(noTicketProblem({ ...ok, planner: 'gemini' }), { field: 'planner', message: 'A planner is one of session, fable, codex' });
  assert.deepStrictEqual(noTicketProblem({ ...ok, planner: 'session', plannerEffort: 'high' }),
    { field: 'plannerEffort', message: 'A planner effort takes a planner, fable or codex: the session plans at its own effort' });
  assert.strictEqual(field({ plannerEffort: 'high' }), 'plannerEffort', 'an effort without a planner');
  assert.deepStrictEqual(noTicketProblem({ ...ok, planner: 'fable', plannerEffort: 'ultra' }), { field: 'plannerEffort', message: 'A fable effort is one of low, medium, high, xhigh, max' });
});

test('builds the body of a new item\'s request', () => {
  assert.deepStrictEqual(localRequest({ title: ' Fix ', criteria: ['a', 'b'], guidance: 'g', model: 'opus', effort: 'high', start: true }),
    { title: 'Fix', acs: ['a', 'b'], guidance: 'g', start: true, model: 'opus', effort: 'high' });
  assert.deepStrictEqual(localRequest({ title: 'Fix', criteria: [], guidance: '', model: '', effort: '', start: false }),
    { title: 'Fix', acs: [], guidance: '', start: false });
  assert.deepStrictEqual(localRequest({ title: 'Fix', criteria: [], guidance: '', review: 'light', start: false }),
    { title: 'Fix', acs: [], guidance: '', start: false, review: 'light' });
  assert.deepStrictEqual(localRequest({ title: 'Fix', criteria: [], guidance: '', review: 'auto' }), { title: 'Fix', acs: [], guidance: '', start: true },
    'auto goes as no review effort');
  assert.deepStrictEqual(localRequest({ title: 'Fix', criteria: [], guidance: '', review: 'high', plan: 'max', planner: 'codex', plannerEffort: 'xhigh', start: false }),
    { title: 'Fix', acs: [], guidance: '', start: false, review: 'high', plan: 'max', planner: 'codex', plannerEffort: 'xhigh' });
  assert.deepStrictEqual(localRequest({ title: 'Fix', criteria: [], guidance: '', plan: 'auto', planner: 'session' }), { title: 'Fix', acs: [], guidance: '', start: true },
    'auto and the session go as no plan options');
});

test('starts a parked or research no-ticket item without a live session from Research and Implementing', () => {
  const nt = (status, live = false) => ({ kind: 'ticket', status, lane: laneOf(status), noTicket: true, live });
  assert.deepStrictEqual(dropRule(nt('parked'), 'research'), { act: 'status', status: 'research' });
  assert.deepStrictEqual(dropRule(nt('parked'), 'implementing'), { act: 'status', status: 'implementing' });
  assert.deepStrictEqual(dropRule(nt('research'), 'implementing'), { act: 'status', status: 'implementing' });
  assert.strictEqual(dropRule(nt('research'), 'research'), null, 'its own lane');
  assert.deepStrictEqual(dropRule(nt('parked', true), 'research'), { act: 'status', status: 'research' }, 'a live session runs it already');
  assert.deepStrictEqual(dropRule(nt('verifying'), 'implementing'), { act: 'status', status: 'implementing' });
  assert.deepStrictEqual(dropRule(nt('parked'), 'verifying'), { act: 'status', status: 'verifying' });
  assert.deepStrictEqual(dropRule(nt('parked'), 'done'), { act: 'done' });
  assert.deepStrictEqual(dropRule({ ...nt('parked'), noTicket: false }, 'research'), { act: 'status', status: 'research' }, 'a Jira ticket just moves');
  assert.strictEqual(dropLabel({ act: 'status', status: 'research' }, 'Research'), 'Move to Research', 'a drop moves; it starts nothing');
  assert.ok(hasLive({ sessions: [{ state: 'idle' }] }) && !hasLive({ sessions: [{ state: 'exited' }] }) && !hasLive({}));
});

test('gives a no-ticket item a Brief tab in place of Details, and no Jira comments', () => {
  const ids = tabs => tabs.map(([id]) => id);
  assert.deepStrictEqual(ids(drawerTabs(false)), ['details', 'handoff', 'plans', 'comments']);
  assert.deepStrictEqual(ids(drawerTabs(true)), ['brief', 'handoff', 'plans']);
  assert.strictEqual(drawerTab(drawerTabs(true), 'details'), 'brief');
  assert.strictEqual(drawerTab(drawerTabs(true), 'comments'), 'brief');
  assert.strictEqual(drawerTab(drawerTabs(true), 'plans'), 'plans');
  assert.strictEqual(drawerTab(drawerTabs(false), 'brief'), 'details');
  assert.strictEqual(drawerTab(drawerTabs(false), 'handoff'), 'handoff');
});

test('docked beside a workspace, the details leave the plans to its Plan tab; the drawer keeps them', () => {
  const ids = tabs => tabs.map(([id]) => id);
  assert.deepStrictEqual(ids(drawerTabs(false, false, true)), ['details', 'handoff', 'comments']);
  assert.deepStrictEqual(ids(drawerTabs(true, false, true)), ['brief', 'handoff']);
  assert.deepStrictEqual(ids(drawerTabs(false, true, true)), ['children', 'details', 'handoff', 'comments']);
  assert.deepStrictEqual(ids(drawerTabs(false, false, false)), ['details', 'handoff', 'plans', 'comments'], 'the Board\'s drawer');
  assert.deepStrictEqual(ids(drawerTabs(false, false, false, 2)), ['details', 'prs', 'handoff', 'plans', 'comments'], 'with pull requests, their tab after Details');
  assert.deepStrictEqual(ids(drawerTabs(true, false, false, 1)), ['brief', 'prs', 'handoff', 'plans']);
  assert.deepStrictEqual(ids(drawerTabs(false, true, false, 1)), ['children', 'details', 'prs', 'handoff', 'plans', 'comments']);
  assert.strictEqual(drawerTab(drawerTabs(false), 'prs'), 'details', 'a drawer left on PRs opens a ticket with none on Details');
  assert.deepStrictEqual(headStatus('Ready to Ship', 'READY TO SHIP'), { ledger: 'Ready to Ship', jira: '' }, 'the status once: Jira says the same');
  assert.deepStrictEqual(headStatus('In Review', 'in-review'), { ledger: 'In Review', jira: '' });
  assert.deepStrictEqual(headStatus('Implementing', 'In Progress'), { ledger: 'Implementing', jira: 'In Progress' }, 'Jira only where it differs');
  assert.deepStrictEqual(headStatus('Implementing', 'In Progress', 'In Progress'), { ledger: 'Implementing', jira: '' }, 'nor where it is the status the lane keeps the issue in');
  assert.deepStrictEqual(headStatus('Implementing', 'To Do', 'In Progress'), { ledger: 'Implementing', jira: 'To Do' }, 'an issue that fell behind its lane says so');
  assert.deepStrictEqual(headStatus('', 'To Do'), { ledger: '', jira: 'To Do' }, 'an issue the board does not track has Jira\'s alone');
  assert.strictEqual(drawerTab(drawerTabs(false, false, true), 'plans'), 'details', 'a dock left on Plans opens on Details');
  assert.strictEqual(drawerTab(drawerTabs(true, false, true), 'plans'), 'brief');
});

// ---- the details drawer's other host: the Ticket tab beside a workspace

const { workspaceTicket } = require('../web/dashutil.js');

// A board whose tickets live in spaces, in a worktree of a clone and, done, in main checkouts; with
// the ticket workspaces of the spaces dir, ask and task spaces among them, and a To Do issue.
const spacesBoard = () => ({
  tickets: [
    { key: 'PROJ-1003', status: 'pr-open', space: { path: '/h/ws/PROJ-1003', exists: true },
      repos: [{ name: 'api', worktree: '/h/ws/PROJ-1003/api', worktreeExists: true, inSpace: true, pr: { url: 'https://github.com/acme/api/pull/189', state: 'OPEN' } }],
      local: { space: true, worktrees: ['/h/ws/PROJ-1003/api'], branches: [] } },
    { key: 'PROJ-1031', status: 'in-review', space: { path: '/h/ws/PROJ-1031', exists: false },
      repos: [{ name: 'api', worktree: '/h/src/api/.claude/worktrees/PROJ-1031', worktreeExists: true, inSpace: false, pr: { url: 'https://github.com/acme/api/pull/175', state: 'OPEN' } }],
      local: { space: false, worktrees: ['/h/src/api/.claude/worktrees/PROJ-1031'], branches: [] } },
    { key: 'PROJ-1017', status: 'done', space: { path: '/h/ws/PROJ-1017', exists: false },
      repos: [{ name: 'worker', worktree: '/h/src/worker', worktreeExists: true, inSpace: false }], local: { space: false, worktrees: [], branches: [] } },
    { key: 'nt-fix-copy', status: 'research', noTicket: true, space: { path: '/h/ws/nt-fix-copy', exists: true }, repos: [] },
    { key: 'TOP-1', status: 'research', space: { path: '/h/big', exists: true }, repos: [] },
    { key: 'IN-2', status: 'research', space: { path: '/h/ws/IN-2', exists: false }, local: { space: false, worktrees: ['/h/big/inner'], branches: [] } },
  ],
  spaces: [{ key: 'PROJ-1003', path: '/h/ws/PROJ-1003' }, { key: 'PROJ-99', path: '/h/ws/PROJ-99' }, { key: 'pr-api-175', path: '/h/ws/pr-api-175' },
    { key: 'main', path: '/h/ws/main' }, { key: 'task-notes', path: '/h/ws/task-notes' }],
  todo: { ok: true, issues: [{ key: 'OPS-7', summary: 'Rotate the keys', status: 'Open', category: 'new' }] },
});

test('finds the ticket of a workspace: its space, a worktree of it, or the key it is named after', () => {
  const data = spacesBoard(), of = path => workspaceTicket(data, path);
  assert.strictEqual(of('/h/ws/PROJ-1003'), 'PROJ-1003', 'the ledger\'s space');
  assert.strictEqual(of('/h/ws/PROJ-1003/'), 'PROJ-1003');
  assert.strictEqual(of('/h/ws/PROJ-1003/api'), 'PROJ-1003', 'a repo of the space opened on its own');
  assert.strictEqual(of('/h/ws/PROJ-1003/api/pkg'), 'PROJ-1003', 'nested deeper');
  assert.strictEqual(of('/h/ws/PROJ-10030'), '', 'a name that only starts the same');
  assert.strictEqual(of('/h/src/api/.claude/worktrees/PROJ-1031'), 'PROJ-1031', 'a worktree outside the spaces dir');
  assert.strictEqual(of('/h/src/worker'), '', 'a main checkout a done ticket worked in is no ticket\'s');
  assert.strictEqual(of('/h/ws/nt-fix-copy'), 'nt-fix-copy', 'a no-ticket item\'s space, which shows its brief');
  assert.strictEqual(of('/h/big/inner/pkg'), 'IN-2', 'the innermost of the spaces and worktrees holding it');
  assert.strictEqual(of('/h/big/other'), 'TOP-1');
  assert.strictEqual(of('/h/ws/PROJ-99'), 'PROJ-99', 'a ticket workspace of the spaces dir the board no longer lists');
  for (const path of ['/h/ws/main', '/h/ws/task-notes', '/h/ws/pr-api-175', '/h/src/workbench', '/h/ws']) assert.strictEqual(of(path), '', path);
  assert.strictEqual(workspaceTicket(data, '/h/ws/main/api', { kind: 'main', path: '/h/ws/main' }), '', 'the main space has none');
  assert.strictEqual(workspaceTicket(null, '/h/ws/PROJ-1003'), '', 'before the board loaded');
  assert.strictEqual(workspaceTicket(data, ''), '');
});

test('a group of a ticket\'s stack has its ticket, whatever its folder or branch is called', () => {
  const data = spacesBoard();
  data.tickets.push({ key: 'PROJ-1040', status: 'research', space: { path: '/h/ws/PROJ-1040', exists: true },
    local: { space: true, worktrees: ['/h/ws/PROJ-1003-stack/PROJ-1040/api'], branches: [] } });
  assert.strictEqual(workspaceTicket(data, '/h/ws/PROJ-1003-stack/G4'), 'PROJ-1003');
  assert.strictEqual(workspaceTicket(data, '/h/ws/PROJ-1003-stack/G10/api/pkg'), 'PROJ-1003');
  assert.strictEqual(workspaceTicket(data, '/h/ws/PROJ-1003-stack/PROJ-1040/api'), 'PROJ-1003', 'a ledger pointing a repo at a group worktree');
  assert.strictEqual(workspaceTicket(data, '/h/ws/PROJ-99-stack/G1'), 'PROJ-99', 'a ticket the board no longer lists');
  assert.strictEqual(workspaceTicket(data, '/h/ws/PROJ-1003-stack'), '', 'the stack\'s own folder');
  assert.strictEqual(workspaceTicket(data, '/h/ws/PROJ-1003-stack/G4', { kind: 'main', path: '/h/ws/PROJ-1003-stack/G4' }), '', 'an ask space is its own');
});

test('finds the ticket of a PR space: the one whose repos list the PR, else a key of its title', () => {
  const data = spacesBoard(), pr = (title, url = 'https://github.com/acme/web/pull/9') => workspaceTicket(data, '/h/ws/pr-x-1', { kind: 'pr', url, title });
  assert.strictEqual(pr('Fix the export copy', 'https://github.com/acme/api/pull/175'), 'PROJ-1031', 'the ledger records it');
  assert.strictEqual(pr('', 'https://github.com/Acme/Api/pull/189'), 'PROJ-1003', 'in any case');
  assert.strictEqual(pr('PROJ-1036: Speed up the export'), 'PROJ-1036', 'a key of a project the board knows, on the board or not');
  assert.strictEqual(pr('[proj-12] Lower case'), 'PROJ-12');
  assert.strictEqual(pr('OPS-7 rotate the keys'), 'OPS-7', 'a To Do issue\'s project');
  assert.strictEqual(pr('Handle UTF-8 names and SHA-256 sums for PROJ-71'), 'PROJ-71', 'not UTF-8 nor SHA-256, which are no projects');
  assert.strictEqual(pr('Handle UTF-8 file names'), '', 'without one: no ticket');
  assert.strictEqual(pr(''), '');
  assert.strictEqual(workspaceTicket(data, '/h/ws/pr-x-1', { kind: 'pr' }), '', 'a mark with no PR');
});

test('a review space\'s ticket is the key its marker names, on the board or not', () => {
  const data = spacesBoard(), review = key => workspaceTicket(data, '/h/ws/review-x', { kind: 'review', key, prs: [{ url: 'https://github.com/acme/api/pull/175', title: 'PROJ-1031: Fix' }] });
  assert.strictEqual(review('ABC-12'), 'ABC-12', 'another team\'s ticket, not on the board');
  assert.strictEqual(review('PROJ-1003'), 'PROJ-1003');
  assert.strictEqual(review('nt-fix-export'), 'nt-fix-export');
  assert.strictEqual(review('abc-12'), '', 'no key');
  assert.strictEqual(review(undefined), '', 'a mark with no key: not its PRs\' tickets');
});

test('finds a no-ticket item\'s brief, and keeps it out of its plans', () => {
  const brief = { name: 'nt-fix-brief.md', markdown: '# Fix the copy\n\nKey: nt-fix (no Jira ticket)\n' };
  const plan = { name: 'nt-fix-plan.md', markdown: '# Plan' };
  assert.strictEqual(briefOf({ brief, plans: [plan] }, 'nt-fix'), brief);
  assert.strictEqual(briefOf({ brief: null, plans: [brief, plan] }, 'nt-fix'), brief, 'a server listing it with the plans');
  assert.strictEqual(briefOf({ brief: null, plans: [plan] }, 'nt-fix'), null);
  assert.strictEqual(briefOf(undefined, 'nt-fix'), null);
  assert.strictEqual(briefOf({ brief, plans: [] }, 'PROJ-1'), null, 'a Jira ticket has none');
  assert.deepStrictEqual(plansOf({ plans: [brief, plan] }, 'nt-fix'), [plan]);
  assert.deepStrictEqual(plansOf({ plans: [{ name: 'PROJ-1-brief.md' }] }, 'PROJ-1'), [{ name: 'PROJ-1-brief.md' }]);
  assert.deepStrictEqual(plansOf(null, 'nt-fix'), []);
  assert.strictEqual(briefTitle(brief.markdown), 'Fix the copy');
  assert.strictEqual(briefTitle('Key: x\n## Guidance\n#  Spaced title ##\n'), 'Spaced title');
  assert.strictEqual(briefTitle(''), '');
});

test('names a no-ticket item\'s brief in the docs dir, after its own name', () => {
  assert.strictEqual(briefPath('nt-fix'), 'docs/nt-fix-brief.md');
  assert.strictEqual(withProfile({ ...PROFILE, dirs: { ...PROFILE.dirs, docsName: 'notes' } }, () => briefPath('nt-fix')), 'notes/nt-fix-brief.md');
  wbprofile.reset();
  try { assert.strictEqual(briefPath('nt-fix'), 'docs/nt-fix-brief.md', 'the built-in docs dir'); } finally { wbprofile.set(PROFILE); }
});

test('leaves the To Do lane alone and puts no-ticket items in their status lanes', () => {
  const data = {
    todo: { ok: true, issues: [issue('J-1'), issue('NT-1')] },
    tickets: [card('nt-fix', 'parked', { noTicket: true, jiraUrl: null }), card('nt-2026', 'research', { jiraUrl: null })],
  };
  const lanes = keysOf(boardLanes(data, { now: NOW }));
  assert.deepStrictEqual(lanes.todo, ['J-1', 'NT-1'], 'NT-1 is a Jira issue, not nt-1');
  assert.deepStrictEqual(lanes.parked, ['nt-fix']);
  assert.deepStrictEqual(lanes.research, ['nt-2026']);
});

// ---- what a session offers: Attach and Resume, Details, moving into a workspace, Create workspace

const { rowAction, sessionActs, sessionBadge, sessionMenu, placeOf, attachTip, resumeTip, moveKind, moveOffer, createOffer, busyNote, cdCommand, moveProblem,
  workspaceTitle, createSub, baseChoices, workspaceRequest, submitOutside, repoRow, REPO_ROW } = require('../web/dashutil.js');

const CONV = '33333333-3333-4333-8333-333333333333';
// The kinds of sessions the board shows, of PROJ-1003 unless said: a claude in Workbench's
// terminal (live or exited), a conversation that ended with no terminal, and a claude running in
// another app.
const kinds = {
  live: { id: CONV, agent: 'claude', state: 'idle', detail: 'your turn', ticket: 'PROJ-1003', cwd: '/h/src/web',
    tmux: { session: 'PROJ-1003-2', ticket: 'PROJ-1003', kind: 'claude', role: 'adhoc', workspace: '/h/ws/PROJ-1003', dead: false } },
  dead: { id: CONV, agent: 'claude', state: 'exited', resume: 'claude --resume ' + CONV, ticket: 'PROJ-1003', cwd: '/h/src/web',
    tmux: { session: 'PROJ-1003-claude', ticket: 'PROJ-1003', kind: 'claude', role: 'ticket', workspace: '/h/ws/PROJ-1003', dead: true } },
  ended: { id: CONV, agent: 'claude', state: 'exited', resume: 'claude --resume ' + CONV, ticket: 'PROJ-1003', cwd: '/h/src/web', workspace: '/h/ws/PROJ-1003' },
  outside: { id: CONV, agent: 'claude', state: 'working', ticket: 'PROJ-1003', cwd: '/h/src/web', name: 'web-7', host: { app: 'GoLand', focus: 'app' } },
};
const t1003 = { key: 'PROJ-1003', status: 'implementing', space: { path: '/h/ws/PROJ-1003', exists: true } };

test('finds the claude outside the terminals a submit cannot type into', () => {
  const t = { ...t1003, sessions: [kinds.ended, kinds.outside] };
  assert.strictEqual(submitOutside({}, t, null), kinds.outside, 'no terminal of the ticket\'s: the submit stops at it');
  assert.strictEqual(submitOutside({}, t, { name: 'PROJ-1003-claude', state: 'exited', dead: true }), kinds.outside, 'nor does a dead pane go first');
  assert.strictEqual(submitOutside({}, t, { name: 'PROJ-1003-2', state: 'idle', dead: false }), null, 'a live terminal of the ticket\'s takes the prompt');
  assert.strictEqual(submitOutside({}, { ...t1003, sessions: [kinds.ended, { ...kinds.outside, state: 'exited' }] }, null), null, 'one that ended is resumed instead');
  assert.strictEqual(submitOutside({}, { ...t1003, sessions: [kinds.live] }, null), null);
  // as the server finds it: by the name Claude's registry gives it, or working in the ticket's space
  const named = { ...kinds.outside, ticket: undefined, name: 'PROJ-1003' }, inSpace = { ...kinds.outside, ticket: undefined, name: 'x', cwd: '/h/ws/PROJ-1003/web' };
  assert.strictEqual(submitOutside({ sessions: [named] }, t1003, null), named);
  assert.strictEqual(submitOutside({ sessions: [inSpace] }, t1003, null), inSpace);
  assert.strictEqual(submitOutside({ sessions: [{ ...named, name: 'PROJ-10030' }] }, t1003, null), null, 'another ticket\'s');
  assert.strictEqual(submitOutside({ sessions: [named] }, null, null), null);
});

test('offers Attach, Resume or Details by where a session runs', () => {
  assert.strictEqual(rowAction(kinds.live), 'attach', 'a terminal of Workbench\'s');
  assert.strictEqual(rowAction(kinds.dead), 'resume', 'its claude exited: resumed in place');
  assert.strictEqual(rowAction({ ...kinds.dead, resume: '' }), 'restart', 'the ticket session exited before its first prompt');
  assert.strictEqual(rowAction(kinds.ended), 'resume-new', 'ended with no terminal: resumed in a new one');
  assert.strictEqual(rowAction(kinds.outside), 'details', 'running in another app');
  assert.strictEqual(rowAction({ ...kinds.ended, resume: '' }), '', 'no transcript to resume');
  assert.strictEqual(rowAction({ id: 'tmux:x-sh-1', agent: 'shell', state: 'exited', tmux: { session: 'x-sh-1', kind: 'shell', dead: true } }), '');
  assert.strictEqual(attachTip(kinds.live, t1003), 'Open PROJ-1003 and its terminal');
  assert.strictEqual(resumeTip(kinds.ended, t1003), "Resume this conversation in PROJ-1003's terminal");
  const adhoc = { id: CONV, agent: 'claude', state: 'idle', tmux: { session: 'codebrowse-3', kind: 'claude', workspace: '/h/src/codebrowse' } };
  assert.strictEqual(placeOf(adhoc, null), 'codebrowse', 'a workspace of no ticket by its directory');
  assert.strictEqual(attachTip(adhoc, null), 'Open codebrowse and its terminal');
  assert.strictEqual(resumeTip({ id: CONV }, null), 'Resume this conversation in a terminal');
});

test('marks a ticket\'s card by the session it leads with, and lists them with what each offers', () => {
  const shell = { id: 'tmux:PROJ-1003-sh-1', agent: 'shell', state: 'idle', detail: 'shell', ticket: 'PROJ-1003', tmux: { session: 'PROJ-1003-sh-1', kind: 'shell', dead: false } };
  const t = { ...t1003, sessions: [kinds.live, shell, kinds.outside, kinds.dead] };
  assert.deepStrictEqual(sessionBadge(t), { state: 'working', count: 4 }, 'a session at work goes before one whose turn merely ended, and the dead pane to resume counts too');
  assert.deepStrictEqual(sessionBadge(t, { yours: true }), { state: 'turn', count: 4 }, 'with the workspace\'s step yours, your turn goes first');
  const listed = m => m.items.map(i => [i.name, i.state, i.acts.join(' ')]);
  assert.deepStrictEqual(listed(sessionMenu(t)), [
    ['web-7', 'working', 'details'], ['PROJ-1003-2', 'turn', 'attach'], ['PROJ-1003-sh-1', 'idle', 'attach'], ['PROJ-1003-claude', 'exited', 'resume'],
  ], 'by the state they show as, the mark\'s first, then the panes left to resume in');
  assert.deepStrictEqual(sessionMenu(t, 2).more, 2);
  assert.strictEqual(sessionMenu(t, 8, { yours: true }).items[0].s, kinds.live);
  // an active ticket whose conversations all ended offers the latest, resumed in a new terminal
  const ended = { ...t1003, sessions: [kinds.ended] };
  assert.deepStrictEqual(sessionBadge(ended), { state: 'exited', count: 1 });
  assert.deepStrictEqual(listed(sessionMenu(ended)), [['', 'exited', 'resume-new details']]);
  assert.strictEqual(sessionBadge({ ...ended, status: 'done' }), null, 'a finished ticket keeps none of them');
  assert.strictEqual(sessionBadge({ ...t1003, sessions: [] }), null);
  assert.strictEqual(sessionBadge(null), null);
  // what a row offers: its action, Details beside it for a conversation outside the terminals, or alone
  assert.deepStrictEqual([{ ...kinds.dead, resume: '' }, { id: CONV, agent: 'claude', state: 'exited', tmux: { session: 'x-3', kind: 'claude', dead: true } },
    { id: 'tmux:x-sh-1', agent: 'shell', state: 'exited', tmux: { session: 'x-sh-1', kind: 'shell', dead: true } }].map(sessionActs), [['restart'], ['details'], []]);
});

test('moves a conversation into its ticket\'s workspace the way its kind allows', () => {
  assert.strictEqual(moveKind(kinds.live), 'type');
  assert.strictEqual(moveKind(kinds.dead), 'resume');
  assert.strictEqual(moveKind(kinds.ended), 'resume');
  assert.strictEqual(moveKind(kinds.outside), 'outside');
  assert.strictEqual(moveKind({ ...kinds.dead, resume: '' }), '', 'no conversation to resume');
  assert.strictEqual(moveKind({ ...kinds.live, agent: 'shell', id: 'tmux:x' }), '');
  for (const k of ['live', 'dead', 'ended', 'outside']) assert.ok(moveOffer(kinds[k], t1003), k);
  assert.ok(!moveOffer({ ...kinds.live, cwd: '/h/ws/PROJ-1003/web' }, t1003), 'it works in the workspace already');
  assert.ok(!moveOffer({ ...kinds.live, cwd: '/h/ws/PROJ-1003' }, t1003));
  assert.ok(moveOffer({ ...kinds.live, cwd: '/h/ws/PROJ-10030' }, t1003), 'a sibling is outside');
  assert.ok(!moveOffer({ ...kinds.live, cwd: '' }, t1003), 'nobody knows where it works');
  assert.ok(!moveOffer(kinds.live, { ...t1003, space: { path: '/h/ws/PROJ-1003', exists: false } }), 'no workspace yet');
  assert.ok(moveOffer(kinds.live, { ...t1003, space: { path: '/h/ws/PROJ-1003', exists: false }, local: { space: true } }));
  assert.ok(!moveOffer(kinds.live, null));
  assert.strictEqual(cdCommand('/h/ws/PROJ-1003'), '/cd /h/ws/PROJ-1003');

  // A claude that works, waits or starts is never typed into.
  assert.strictEqual(busyNote(kinds.live), '');
  assert.strictEqual(busyNote({ ...kinds.live, state: 'working' }), 'PROJ-1003-2 is working: move it once its turn ends');
  assert.strictEqual(busyNote({ ...kinds.live, state: 'waiting' }), 'PROJ-1003-2 waits for you: answer it first');
  assert.strictEqual(busyNote({ ...kinds.live, state: 'starting' }), 'PROJ-1003-2 is starting: move it once it is up');
  assert.strictEqual(busyNote(kinds.outside), '', 'nothing is typed into it either way');
  assert.strictEqual(moveProblem({ error: 'busy', detail: 'claude in X is busy' }), 'Not moved: claude in X is busy');
  assert.strictEqual(moveProblem({ error: 'external', command: '/cd /w' }), "Not moved: it runs outside Workbench's terminals, so run /cd /w in it yourself");
  assert.strictEqual(moveProblem({ error: 'timeout', detail: 'claude in X did not go idle within 1m0s' }), 'Not moved: claude in X did not go idle within 1m0s; move it once it is idle');
  assert.strictEqual(moveProblem({ error: 'no-directory', detail: 'gone' }), 'Cannot resume it to move it: gone');
  assert.strictEqual(moveProblem(null, 'Bad Request'), 'Bad Request');
});

test('offers Create workspace for a conversation of no ticket', () => {
  const none = s => ({ ...s, ticket: '', tmux: s.tmux && { ...s.tmux, ticket: '' } });
  for (const k of ['live', 'dead', 'ended', 'outside']) {
    assert.ok(createOffer(none(kinds[k])), k);
    assert.ok(!createOffer(kinds[k]), k + ' of a ticket');
  }
  assert.ok(!createOffer({ id: 'tmux:jobs-sh-1', agent: 'shell', state: 'idle', tmux: { session: 'jobs-sh-1' } }), 'no conversation');
  withProfile(PROFILE_OFF, () => assert.ok(!createOffer(none(kinds.live)), 'no ticket tool to make its ticket and workspace'));
  assert.strictEqual(workspaceTitle({ transcript: { title: '  Fix   the flaky export test ' } }, 'ignored'), 'Fix the flaky export test');
  assert.strictEqual(workspaceTitle({}, '\n  why does the export\nflake?'), 'why does the export');
  assert.strictEqual([...workspaceTitle({}, 'x'.repeat(300))].length, 200);
  for (const [s, prompt, where, want] of [
    [{ id: CONV, transcript: { title: 'Fix the flaky export test' } }, '', '~/code/jobs', 'Fix the flaky export test'],
    [{ id: CONV }, 'Make the export stream rows\nplease', '~/code/jobs', 'Make the export stream rows'],
    [{ id: CONV, tmux: { session: 'jobs-claude' } }, 'Make the export stream rows', '', 'jobs-claude · Make the export stream rows'],
    [{ id: CONV, tmux: { session: 'jobs-claude' } }, '', '', 'jobs-claude'],
    [{ id: CONV }, '', '~/code/jobs', 'A claude session in ~/code/jobs'],
    [{ id: CONV }, '', '', 'A claude session'],
  ]) assert.strictEqual(createSub(s, prompt, where), want, JSON.stringify([s, prompt]));
  assert.deepStrictEqual(baseChoices('me/PROJ-9'), ['origin/main', 'me/PROJ-9']);
  assert.deepStrictEqual(baseChoices(''), ['origin/main']);

  const ok = { id: CONV, mode: 'jira', ticket: 'https://x.atlassian.net/browse/proj-9', repos: ['jobs', 'worker', 'jobs'], base: 'origin/main' };
  assert.deepStrictEqual(workspaceRequest(ok), { body: { id: CONV, ticket: 'PROJ-9', repos: ['jobs', 'worker'] } }, 'origin/main is the CLI\'s own base');
  assert.deepStrictEqual(workspaceRequest({ ...ok, base: ' me/PROJ-9 ' }).body.base, 'me/PROJ-9');
  assert.deepStrictEqual(workspaceRequest({ id: CONV, mode: 'local', title: ' Fix  it ', repos: ['jobs'] }), { body: { id: CONV, title: 'Fix it', repos: ['jobs'] } });
  assert.strictEqual(workspaceRequest({ ...ok, ticket: 'not a key' }).message, 'Enter a ticket key such as PROJ-123, or a Jira link');
  withProfile({ ...PROFILE, examples: { issueKey: 'ACME-42', project: 'ACME' } }, () => assert.strictEqual(workspaceRequest({ ...ok, ticket: '' }).message, 'Enter a ticket key such as ACME-42, or a Jira link'));
  for (const [bad, field] of [
    [{ ...ok, ticket: 'not a key' }, 'ticket'], [{ ...ok, mode: 'local', title: ' ' }, 'title'], [{ ...ok, mode: 'local', title: 'x'.repeat(201) }, 'title'],
    [{ ...ok, repos: [] }, 'repos'], [{ ...ok, base: '--orphan' }, 'base'], [{ ...ok, base: 'main..x' }, 'base'],
  ]) assert.strictEqual(workspaceRequest(bad).field, field, JSON.stringify(bad));
});

// ---- reviews

const { canReview, reviewChip, walkNote, feedbackOf, feedbackLabel, qaOf, qaLabel } = require('../web/dashutil.js');

test('offers Review for a ticket awaiting it in a workspace on disk', () => {
  const at = (status, exists) => ({ key: 'R-1', status, space: { path: '/ws/R-1', exists }, sessions: [] });
  assert.ok(canReview(at('awaiting-review', true)));
  assert.ok(!canReview(at('awaiting-review', false)), 'no workspace to review in');
  assert.ok(!canReview(at('implementing', true)));
  assert.ok(!canReview(null));
});

test('sums up a ticket\'s review on its card, and in short in its footer', () => {
  const ago2h = new Date(NOW - 2 * 3600e3).toISOString();
  assert.strictEqual(reviewChip(null), null);
  assert.strictEqual(reviewChip({ round: 1, open: 0, drafts: 0, outdated: 0, verdict: '', submitted: '' }), null, 'nothing in it yet');
  assert.deepStrictEqual(reviewChip({ round: 1, open: 2, drafts: 2 }, NOW), { text: 'Round 1 · 2 comments to send', short: 'Round 1 · 2 to send', tone: 'you', tip: '2 open comments, 2 not sent yet' });
  assert.deepStrictEqual(reviewChip({ round: 2, open: 3, drafts: 0, outdated: 1, verdict: 'changes', submitted: ago2h }, NOW),
    { text: 'Round 1 · 3 comments', short: 'Round 1 · 3 open', tone: 'none', tip: 'Last round: Changes asked for 2h ago\n3 open comments on current lines\n1 outdated comment' });
  assert.strictEqual(reviewChip({ round: 2, open: 1, verdict: 'changes', submitted: ago2h }, NOW).text, 'Round 1 · 1 comment', 'the last round sent, as the Rounds pane lists it');
  assert.strictEqual(reviewChip({ round: 2, open: 12, drafts: 7, verdict: 'changes', submitted: ago2h }, NOW).short, 'Round 2 · 7 to send', 'the unsent count, as the header says it');
  assert.deepStrictEqual(reviewChip({ round: 2, open: 0, verdict: 'changes', submitted: ago2h }, NOW), { text: 'Round 1', short: 'Round 1', tone: 'none', tip: 'Last round: Changes asked for 2h ago' });
  assert.deepStrictEqual(reviewChip({ round: 3, open: 0, verdict: 'approved', submitted: ago2h }, NOW), { text: 'Approved', short: 'Approved', tone: 'ok', tip: 'Approved 2h ago' });
  assert.deepStrictEqual(reviewChip({ round: 3, open: 1, drafts: 1, verdict: 'approved', submitted: ago2h }, NOW),
    { text: 'Round 3 · 1 comment to send', short: 'Round 3 · 1 to send', tone: 'you', tip: 'Last round: Approved 2h ago\n1 open comment, 1 not sent yet' });
});

test('says a ticket\'s work was approved in part while the last round approved some of it', () => {
  const ago2h = new Date(NOW - 2 * 3600e3).toISOString();
  assert.deepStrictEqual(reviewChip({ round: 4, open: 0, verdict: 'approved', partial: true, submitted: ago2h }, NOW),
    { text: 'Approved in part', short: 'Part approved', tone: 'info', tip: 'Approved in part 2h ago' });
  assert.deepStrictEqual(reviewChip({ round: 4, open: 2, drafts: 0, verdict: 'approved', partial: true, submitted: ago2h }, NOW),
    { text: 'Round 3 · 2 comments', short: 'Round 3 · 2 open', tone: 'none', tip: 'Last round: Approved in part 2h ago\n2 open comments' });
  assert.strictEqual(reviewChip({ round: 4, open: 0, verdict: 'approved', partial: false, submitted: ago2h }, NOW).text, 'Approved');
  assert.strictEqual(reviewChip({ round: 5, open: 0, verdict: 'approved', partial: true, submitted: ago2h, queued: [4] }, NOW).text, 'Round 4 queued', 'queued first');
});

test('shows the rounds queued to reach the agent on the card', () => {
  const ago2h = new Date(NOW - 2 * 3600e3).toISOString();
  assert.deepStrictEqual(reviewChip({ round: 5, open: 2, drafts: 1, verdict: 'changes', submitted: ago2h, queued: [4] }, NOW),
    { text: 'Round 4 queued', short: 'Round 4 queued', tone: 'info', tip: 'Round 4 goes when the agent is idle\nLast round: Changes asked for 2h ago\n2 open comments, 1 not sent yet' });
  assert.deepStrictEqual(reviewChip({ round: 5, open: 0, verdict: 'changes', submitted: ago2h, queued: [3, 4], queueError: 'external: claude (pid 7) runs R-1 outside Workbench' }, NOW),
    { text: 'Rounds 3 and 4 queued', short: '2 rounds queued', tone: 'warn', tip: 'Rounds 3 and 4 go when the agent is idle\nLast try: external: claude (pid 7) runs R-1 outside Workbench\nLast round: Changes asked for 2h ago' });
  assert.strictEqual(reviewChip({ round: 2, open: 0, verdict: 'changes', submitted: ago2h, queued: [] }, NOW).text, 'Round 1');
});

test('notes the walkthrough of an awaiting-review ticket\'s changes on its card, ready or being written', () => {
  const at = (status, walkthrough, path = '/ws/R-1') => ({ key: 'R-1', status, walkthrough, space: { path, exists: true }, sessions: [] });
  assert.deepStrictEqual(walkNote(at('awaiting-review', 'ready')),
    { state: 'ready', text: 'Walkthrough ready', tip: 'Walkthrough ready\nOpen it in its workspace\'s Walkthrough tab' });
  assert.deepStrictEqual(walkNote(at('awaiting-review', 'writing')),
    { state: 'writing', text: 'Writing walkthrough…', tip: 'Writing walkthrough…\nFollow it in its workspace\'s Walkthrough tab' });
  assert.strictEqual(walkNote(at('awaiting-review', '')), null, 'neither');
  assert.strictEqual(walkNote(at('awaiting-review', undefined)), null);
  assert.strictEqual(walkNote(at('awaiting-review', 'stale')), null, 'a state it does not know');
  assert.strictEqual(walkNote(at('implementing', 'writing')), null, 'only an awaiting-review card');
  assert.strictEqual(walkNote(at('awaiting-review', 'ready', '')), null, 'no workspace to open it in');
  assert.strictEqual(walkNote(null), null);
});

test('lists the review feedback by round, the latest first', () => {
  const doc = (round, name = `R-1-feedback-${round}.md`) => ({ name, round, markdown: '# Round ' + round, modified: '' });
  const docs = { feedback: [doc(2), doc(10), { name: 'x' }, doc(1)], plans: [doc(0, 'R-1-plan.md')] };
  assert.deepStrictEqual(feedbackOf(docs).map(feedbackLabel), ['Round 10', 'Round 2', 'Round 1']);
  assert.deepStrictEqual(feedbackOf({}), []);
  assert.deepStrictEqual(feedbackOf(null), []);
  assert.strictEqual(feedbackLabel({ name: 'R-1-feedback-x.md' }), 'R-1-feedback-x.md');
});

test('lists the QA reports by run for the Hand-off tab, the latest first', () => {
  const doc = round => ({ name: `PROJ-1024-qa-${round}.md`, round, markdown: '# PROJ-1024 QA ' + round, modified: '' });
  assert.deepStrictEqual(qaOf({ qa: [doc(1), doc(10), { name: 'x' }, doc(2)], feedback: [doc(3)] }).map(qaLabel), ['QA 10', 'QA 2', 'QA 1']);
  assert.deepStrictEqual([qaOf({}), qaOf(null)], [[], []], 'a server before QA reports');
  assert.strictEqual(qaLabel({ name: 'PROJ-1024-qa-x.md' }), 'PROJ-1024-qa-x.md');
});

// ---- Track on board: the Jira issues in progress the board does not track

const { START_LANES, trackable, bareTicket, retrackable, untrackedLabel, untrackedTip, untrackedItems, UNTRACKED_ACTS, trackOutcome } = require('../web/dashutil.js');

const START_FIRST = 'Start it first, from its card';
const browse = key => 'https://example.atlassian.net/browse/' + key;

test('tracks an issue Jira has in progress, or in review, and nothing else', () => {
  assert.ok(trackable({ key: 'PROJ-1031', category: 'indeterminate' }));
  for (const category of ['new', 'done', '', undefined]) assert.ok(!trackable({ key: 'PROJ-1031', category }), String(category));
  assert.ok(!trackable({ key: 'nt-fix', category: 'indeterminate' }), 'a no-ticket item has no Jira issue');
  assert.ok(!trackable({ category: 'indeterminate' }));
  assert.ok(!trackable(null));
  withProfile(PROFILE_OFF, () => assert.ok(!trackable({ key: 'PROJ-1031', category: 'indeterminate' }), 'no ticket tool to record it'));
});

test('tracks a To Do issue in progress dropped on Awaiting review or In review, starting it still from the working lanes', () => {
  const doing = { kind: 'todo', key: 'PROJ-1031', status: '', lane: 'todo', mine: true, category: 'indeterminate' };
  assert.deepStrictEqual(dropRule(doing, 'awaiting-review'), { act: 'track', status: 'awaiting-review' });
  assert.deepStrictEqual(dropRule(doing, 'in-review'), { act: 'track', status: 'in-review' }, 'the lane\'s status, which open PRs outrank on the server');
  for (const lane of START_LANES) assert.deepStrictEqual(dropRule(doing, lane), { act: 'start', action: lane === 'research' ? 'research' : 'start' }, 'starting stays: ' + lane);
  for (const lane of ['todo', 'merged', 'done', 'parked']) assert.strictEqual(dropRule(doing, lane), null, lane);
  assert.deepStrictEqual(dropRule({ ...doing, category: 'new' }, 'in-review'), { act: 'track', refuse: START_FIRST, label: 'Start it first' }, 'Jira has it in To Do');
  const child = { kind: 'todo', key: 'PROJ-1034', status: '', lane: 'todo', mine: false, category: '' };
  for (const lane of ['awaiting-review', 'in-review']) assert.strictEqual(dropRule(child, lane), null, 'an epic\'s child that is no To Do issue of yours, though in review: ' + lane);
  assert.deepStrictEqual(dropRule(child, 'implementing'), { act: 'start', action: 'start' }, 'it still starts from a working lane');
  assert.deepStrictEqual(dropRule(ticketAt('awaiting-review'), 'in-review'), { act: 'submit' }, 'a ticket keeps its own rules');
  assert.strictEqual(dropRule(dragged('A-1', 'todo'), 'in-review'), null, 'a ticket waiting in To Do is on the board already');
});

test('words the chip of the issues in progress the board does not track, and when they were read', () => {
  assert.strictEqual(untrackedLabel(1), '1 in progress in Jira, untracked');
  assert.strictEqual(untrackedLabel(3), '3 in progress in Jira, untracked');
  const what = 'Jira issues assigned to you that Jira has in progress, or in review, with no ticket on the board. Track on board records one, and its open PRs, without starting a session.';
  const read = new Date(NOW - 2 * 60e3).toISOString();
  assert.strictEqual(untrackedTip({ checked: read }, NOW), what + ' Read 2m ago.');
  assert.strictEqual(untrackedTip({ checked: new Date(NOW - 2e3).toISOString() }, NOW), what + ' Read now.');
  assert.strictEqual(untrackedTip({ checked: '' }, NOW), what, 'never read: no age');
  assert.strictEqual(untrackedTip({ checked: read, failed: true, error: 'twg: exit 1\nunauthorized' }, NOW),
    what + ' Read 2m ago.\nCannot update your Jira issues: twg: exit 1; these are the last ones read');
  assert.strictEqual(untrackedTip({ checked: read, failed: true }, NOW), what + ' Read 2m ago.\nCannot update your Jira issues: twg failed; these are the last ones read');
  withProfile(PROFILE_OFF, () => assert.strictEqual(untrackedTip({ checked: read }, NOW),
    'Jira issues assigned to you that Jira has in progress, or in review, with no ticket on the board. Read 2m ago.', 'no Track on board without a ticket tool'));
});

test('lists each untracked issue in the chip\'s menu with Track on board, Start session… and Open in Jira', () => {
  assert.deepStrictEqual(UNTRACKED_ACTS, { track: 'Track on board', start: 'Start session…', jira: 'Open in Jira' });
  const data = {
    todo: { ok: true, issues: [issue('PROJ-1031', { status: 'In Review', category: 'indeterminate', type: 'Bug', url: browse('PROJ-1031') }), issue('PROJ-12')] },
    untracked: { checked: '2026-03-20T11:58:00Z', issues: [
      { key: 'PROJ-1031', status: 'In Review', updated: '2026-03-20T11:00:00Z', summary: 'Fix the export' },
      { key: 'OPS-3', status: 'In Progress', summary: 'Rotate keys', url: browse('OPS-3'), type: 'Task' },
      { key: 'X-1', summary: 'No link', url: 'javascript:alert(1)' }, { summary: 'no key' }, null,
    ] },
  };
  assert.deepStrictEqual(untrackedItems(data), [
    { key: 'PROJ-1031', summary: 'Fix the export', status: 'In Review', type: 'Bug', url: browse('PROJ-1031'), acts: ['track', 'start', 'jira'] },
    { key: 'OPS-3', summary: 'Rotate keys', status: 'In Progress', type: 'Task', url: browse('OPS-3'), acts: ['track', 'start', 'jira'] },
    { key: 'X-1', summary: 'No link', status: '', type: '', url: '', acts: ['track', 'start'] },
  ], 'the To Do issue fills in its link and type; a link that is no web address is none');
  withProfile(PROFILE_OFF, () => assert.deepStrictEqual(untrackedItems(data).map(i => i.acts), [['start', 'jira'], ['start', 'jira'], ['start']],
    'no Track on board without a ticket tool: a click on the row starts a session'));
  assert.deepStrictEqual(untrackedItems({ todo: data.todo, untracked: null }), []);
  assert.deepStrictEqual(untrackedItems(null), []);
});

test('says in which lane a tracked issue landed, with how many PRs, as the toast after Track on board', () => {
  const answer = json => ({ ok: true, status: 200, json, text: JSON.stringify(json) });
  const pr = (repo, n, draft) => ({ url: `https://github.com/acme/${repo}/pull/${n}`, repo, draft });
  const tracked = (status, prs) => answer({ ok: true, key: 'PROJ-1031', status, prs, steps: [], onBoard: true });
  assert.deepStrictEqual(trackOutcome('PROJ-1031', tracked('in-review', [pr('api', 175, false)])), { ok: true, onBoard: true, text: 'Tracked PROJ-1031 in In Review with 1 PR' });
  assert.strictEqual(trackOutcome('PROJ-1031', tracked('pr-open', [pr('api', 175, true), pr('worker', 260, true)])).text, 'Tracked PROJ-1031 in In Review with 2 PRs',
    'pr-open is In review with draft PRs: the lane the card lands in');
  assert.strictEqual(trackOutcome('PROJ-1031', tracked('implementing', [])).text, 'Tracked PROJ-1031 in Implementing (no open PR found)');
  assert.strictEqual(trackOutcome('PROJ-1031', tracked('awaiting-review', null), 'awaiting-review').text, 'Tracked PROJ-1031 in Awaiting review (no open PR found)', 'the status asked for');
  assert.strictEqual(trackOutcome('PROJ-1031', tracked('in-review', null), 'in-review').text, 'Tracked PROJ-1031 in In Review (no open PR found)', 'dropped on In review');
  assert.strictEqual(trackOutcome('PROJ-1031', tracked('pr-open', [pr('api', 175, true)]), 'in-review').text, 'Tracked PROJ-1031 in In Review with 1 PR', 'the lane it was dropped on');
  assert.strictEqual(trackOutcome('PROJ-1031', tracked('in-review', [pr('api', 175, false), pr('worker', 260, false)]), 'awaiting-review').text,
    'Tracked PROJ-1031 in In Review, not Awaiting review: it has 2 open PRs', 'its open PRs outrank the lane it was dropped on');
});

test('says why Track on board tracked nothing: the server\'s refusal, the ticket CLI\'s failing step or its message', () => {
  const refused = (error, detail) => ({ ok: false, status: 409, json: detail ? { error, detail } : { error }, text: '' });
  assert.deepStrictEqual(trackOutcome('PROJ-1031', refused('tracked')), { ok: false, onBoard: false, text: 'PROJ-1031 is already on the board' });
  assert.strictEqual(trackOutcome('PROJ-1031', refused('done')).text, 'PROJ-1031 is Done in Jira');
  assert.strictEqual(trackOutcome('PROJ-1031', refused('done', 'PROJ-1031 is Ready to Ship in Jira\nmerged')).text, 'PROJ-1031 is Ready to Ship in Jira');
  assert.strictEqual(trackOutcome('PROJ-1022', refused('epic', 'PROJ-1022 is an epic: track its children')).text, 'PROJ-1022 is an epic: track its children');
  assert.strictEqual(trackOutcome('PROJ-1022', refused('epic')).text, 'PROJ-1022 is an epic: track its children');
  assert.strictEqual(trackOutcome('PROJ-1031', refused('submitting', 'a submit of PROJ-1031 is running')).text,
    'PROJ-1031 is busy (a submit of PROJ-1031 is running); try again once that is through');
  const step = (cmd, exitCode = 0, output = '') => ({ cmd, exitCode, output });
  const start = step("ticket start PROJ-1031 --title 'Fix the export'"), repo = 'ticket repo PROJ-1031 api --pr https://github.com/acme/api/pull/175 --branch me/PROJ-1031';
  const failed = (steps, onBoard = false) => ({ ok: true, status: 200, json: { ok: false, key: 'PROJ-1031', steps, onBoard }, text: '' });
  assert.deepStrictEqual(trackOutcome('PROJ-1031', failed([start, step(repo, 1, 'error: no repo api in the ledger\nusage: ticket repo KEY REPO')], true)),
    { ok: false, onBoard: true, text: `Tracked PROJ-1031 in Research, but it stopped at ${repo} (exit 1): error: no repo api in the ledger; Track on board in its menu finishes it` },
    'ticket start went through: the ticket is on the board, in Research');
  assert.deepStrictEqual(trackOutcome('PROJ-1031', failed([step('ticket set PROJ-1031 status in-review', 1, 'ticket: the ledger is locked')], true)),
    { ok: false, onBoard: true, text: 'Tracked PROJ-1031 in Research, but it stopped at ticket set PROJ-1031 status in-review (exit 1): ticket: the ledger is locked; Track on board in its menu finishes it' },
    'a track taken up again, with no start of its own, that failed again');
  assert.deepStrictEqual(trackOutcome('PROJ-1031', failed([step(start.cmd, -1, '')])), { ok: false, onBoard: false, text: `Cannot track PROJ-1031: stopped at ${start.cmd} (exit -1)` });
  assert.deepStrictEqual(trackOutcome('PROJ-1031', failed([step('gh search prs --author @me --state open PROJ-1031', 1, 'gh: not logged in')])),
    { ok: false, onBoard: false, text: 'Cannot track PROJ-1031: stopped at gh search prs --author @me --state open PROJ-1031 (exit 1): gh: not logged in' });
  assert.strictEqual(trackOutcome('nt-fix', { ok: false, status: 400, json: null, text: 'nt-fix is not a Jira key' }).text, 'Cannot track nt-fix: nt-fix is not a Jira key');
  assert.strictEqual(trackOutcome('PROJ-1031', { ok: false, status: 500, json: { ok: false, error: 'cannot read PROJ-1031 in Jira: twg: exit 1' }, text: '' }).text,
    'Cannot track PROJ-1031: cannot read PROJ-1031 in Jira: twg: exit 1');
  assert.strictEqual(trackOutcome('PROJ-1031', refused('other')).text, 'Cannot track PROJ-1031: other', 'a refusal it does not know');
  assert.strictEqual(trackOutcome('PROJ-1031', { ok: false, status: 0, json: null, text: 'Failed to fetch' }).text, 'Cannot track PROJ-1031: Failed to fetch');
  assert.strictEqual(trackOutcome('PROJ-1031', failed([])).text, 'Cannot track PROJ-1031: the request failed');
});

test('tells a bare ticket, with nothing to work in, and the one a track left in Research, which Track on board takes up again', () => {
  const tracked = { key: 'PROJ-1031', status: 'research', repos: [{ name: 'web', pr: { url: 'https://github.com/acme/web/pull/41' } }], sessions: [], space: { path: '/ws/PROJ-1031', exists: false } };
  assert.ok(bareTicket(tracked) && retrackable(tracked));
  assert.ok(bareTicket({ ...tracked, status: 'awaiting-review' }) && !retrackable({ ...tracked, status: 'awaiting-review' }), 'tracked to the end');
  for (const [what, t] of [
    ['a session', { ...tracked, sessions: [{ state: 'exited' }] }],
    ['a space', { ...tracked, space: { path: '/ws/PROJ-1031', exists: true } }],
    ['a space, as ticket clean would find it', { ...tracked, local: { space: true } }],
    ['a worktree', { ...tracked, repos: [{ name: 'web', worktree: '/src/web-PROJ-1031' }] }],
  ]) assert.ok(!bareTicket(t) && !retrackable(t), what);
  assert.ok(!retrackable({ ...tracked, key: 'nt-fix-login', noTicket: true }), 'a no-ticket item has no Jira issue to track');
  assert.ok(!bareTicket(null) && !retrackable(null));
  withProfile(PROFILE_OFF, () => assert.ok(bareTicket(tracked) && !retrackable(tracked), 'no ticket tool to finish the track'));
});

const { JIRA_SEARCH_MIN, HIT_ACTS, jiraQuery, searchOutcome, hitActs, hitShowOff, assigneeLabel, jiraFound, takeOverWords, assignOutcome } = require('../web/dashutil.js');

test('searches Jira for a query of two characters or more, its white space collapsed, and for the key a key or a link names', () => {
  assert.strictEqual(JIRA_SEARCH_MIN, 2);
  const link = `https://example.atlassian.net/browse/DEMO-12?atlOrigin=${'eyJpIjoiNmQ'.repeat(10)}`;
  for (const [q, want] of [['  fix   the\tbutton ', 'fix the button'], ['ab', 'ab'], ['éé', 'éé'], [' a ', ''], ['é', ''], ['', ''], [null, ''],
    [' proj-12 ', 'PROJ-12'], ['utf-8', 'UTF-8'], [link, 'DEMO-12'], ['example.atlassian.net/browse/ab-7', 'AB-7'],
    ['https://example.atlassian.net/jira/software/c/projects/AB/issues/AB-99', 'AB-99']]) {
    assert.strictEqual(jiraQuery(q), want, String(q));
  }
});

test('reads what a search of Jira answered, and whether asking again may do better', () => {
  const r = (status, json, text = '') => ({ ok: status >= 200 && status < 300, status, json, text });
  const issue = { key: 'DEMO-20', summary: 'Export the widget report' };
  assert.deepStrictEqual(searchOutcome(r(200, { query: 'widget', issues: [issue, null, { summary: 'no key' }] })), { issues: [issue], error: '', retry: false });
  assert.deepStrictEqual(searchOutcome(r(200, {})), { issues: [], error: '', retry: false });
  assert.deepStrictEqual(searchOutcome(r(502, null, 'twg jira workitem query: Error in the JQL Query: The text query is not valid.\n')),
    { issues: [], error: 'twg jira workitem query: Error in the JQL Query: The text query is not valid.', retry: true }, 'twg failed: it may pass');
  assert.deepStrictEqual(searchOutcome({ ok: false, status: 0, json: null, text: 'Failed to fetch' }), { issues: [], error: 'Failed to fetch', retry: true }, 'the network');
  assert.deepStrictEqual(searchOutcome(r(400, null, 'a search takes 100 characters at most')),
    { issues: [], error: 'a search takes 100 characters at most', retry: false }, 'a query refused stays refused');
  assert.strictEqual(searchOutcome(r(503, null, 'twg is not configured for this server: set twg_cli')).retry, false, 'so does a server without twg');
  assert.deepStrictEqual(searchOutcome(r(502, null, '')), { issues: [], error: 'the request failed', retry: true });
});

test('offers on the row of an issue Jira found what the issue takes', () => {
  const hit = (extra = {}) => ({ key: 'DEMO-20', summary: 'Export the widget report', status: 'Open', category: 'new', type: 'Story', assignee: '', mine: false,
    url: 'https://example.atlassian.net/browse/DEMO-20', onBoard: false, trackable: false, ...extra });
  assert.deepStrictEqual(Object.keys(HIT_ACTS), ['assign', 'show', 'track', 'start', 'jira', 'copy']);
  assert.strictEqual(HIT_ACTS.assign, 'Assign to me');
  // the Show / Track slot stands: Show off, saying why, where neither is offered (w127d2)
  for (const [name, h, shown, section, want, off] of [
    ['someone else\'s, not on the board: Show off', hit(), false, false, ['assign', 'show', 'start', 'jira', 'copy'], 'No card on the board yet'],
    ['yours: nothing to assign', hit({ mine: true }), false, false, ['show', 'start', 'jira', 'copy'], 'No card on the board yet'],
    ['whose it is unknown: Assign to me could not tell', hit({ mine: null, assignee: 'Ada Example' }), false, false, ['show', 'start', 'jira', 'copy'], 'No card on the board yet'],
    ['one Track on board takes', hit({ category: 'indeterminate', assignee: 'Grace Example', trackable: true }), false, false, ['assign', 'track', 'start', 'jira', 'copy'], 'No card on the board yet'],
    ['not one the server says Track on board refuses, Ready to Ship or an epic', hit({ status: 'Ready to Ship', category: 'indeterminate' }), false, false, ['assign', 'show', 'start', 'jira', 'copy'], 'No card on the board yet'],
    ['one the ledger has is not tracked again', hit({ trackable: true, onBoard: true }), false, false, ['assign', 'show', 'start', 'jira', 'copy'], 'No card on the board yet'],
    ['one the board has a card of shows it', hit({ trackable: true }), true, false, ['assign', 'show', 'start', 'jira', 'copy'], ''],
    ['an epic of yours shows its section, which holds its work', hit({ mine: true, type: 'Epic' }), false, true, ['show', 'jira', 'copy'], ''],
    ['no link to open, nor one to copy', hit({ url: '' }), false, false, ['assign', 'show', 'start'], 'No card on the board yet'],
  ]) assert.deepStrictEqual([hitActs(h, shown, section), hitShowOff(h, shown, section)], [want, off], name);
  withProfile(PROFILE_OFF, () => assert.deepStrictEqual(hitActs(hit({ category: 'indeterminate', trackable: true }), false), ['assign', 'show', 'start', 'jira', 'copy'],
    'no Track on board without a ticket tool: Show stands off'));
});

test('words whose an issue Jira found is, and what a search of Jira found', () => {
  assert.deepStrictEqual(assigneeLabel({ mine: true, assignee: 'Ada Example' }), { text: 'you', tip: 'Assigned to you in Jira', none: false });
  assert.deepStrictEqual(assigneeLabel({ mine: false, assignee: 'Grace Example' }), { text: 'Grace Example', tip: 'Assigned to Grace Example in Jira', none: false });
  assert.deepStrictEqual(assigneeLabel({ mine: null, assignee: 'Ada Example' }), { text: 'Ada Example', tip: 'Assigned to Ada Example in Jira', none: false },
    'whose it is unknown: the name');
  assert.deepStrictEqual(assigneeLabel({ mine: false, assignee: '' }), { text: 'unassigned', tip: 'Unassigned in Jira', none: true });
  assert.strictEqual(jiraFound(' widget ', 0), 'No Jira issue matches “widget”');
  assert.strictEqual(jiraFound('demo-99', 0), 'Jira has no issue DEMO-99 that you can see, nor one that names it');
  assert.strictEqual(jiraFound('DEMO-99', 0), 'Jira has no issue DEMO-99 that you can see, nor one that names it', 'the key the board sent');
  assert.strictEqual(jiraFound('demo-77', 1), '1 issue in Jira');
  assert.strictEqual(jiraFound('widget', 3), '3 issues in Jira, the latest updated first');
  assert.strictEqual(jiraFound('widget', 20), '20 issues in Jira, the 20 updated last');
});

test('says what Assign to me did, or why not, and asks before taking an issue over', () => {
  assert.deepStrictEqual(takeOverWords('PROJ-9', 'Grace Example'),
    { text: 'Taking PROJ-9 from Grace Example', done: 'Took PROJ-9 from Grace Example: it is yours in Jira', failed: 'Not taken over', undone: 'Grace Example keeps PROJ-9' });
  const r = (status, json, text = '') => ({ ok: status >= 200 && status < 300, status, json, text });
  assert.deepStrictEqual(assignOutcome('DEMO-11', r(200, { key: 'DEMO-11', assigned: true })), { ok: true, theirs: '', text: 'Assigned DEMO-11 to you' });
  assert.strictEqual(assignOutcome('demo-11', r(200, { key: 'DEMO-11', assigned: true, team: '00000000-0000-4000-8000-000000000001' })).text,
    'Assigned DEMO-11 to you and set its team', 'the key as the server read it');
  assert.deepStrictEqual(assignOutcome('DEMO-13', r(409, { key: 'DEMO-13', error: 'could not assign DEMO-13 to you: it is assigned to Grace Example in Jira', assignee: 'Grace Example' })),
    { ok: false, theirs: 'Grace Example', text: 'DEMO-13 is assigned to Grace Example in Jira' });
  assert.deepStrictEqual(assignOutcome('DEMO-11', r(502, { key: 'DEMO-11', error: 'could not assign DEMO-11 to you: twg jira workitem update: The team does not exist' })),
    { ok: false, theirs: '', text: 'Could not assign DEMO-11 to you: twg jira workitem update: The team does not exist' });
  assert.strictEqual(assignOutcome('nt-fix', r(400, null, 'nt-fix has no Jira issue to assign')).text, 'Cannot assign nt-fix to you: nt-fix has no Jira issue to assign');
  assert.strictEqual(assignOutcome('DEMO-11', r(503, null, 'twg is not configured for this server: set twg_cli\n')).text,
    'Cannot assign DEMO-11 to you: twg is not configured for this server: set twg_cli');
  assert.strictEqual(assignOutcome('DEMO-11', { ok: false, status: 0, json: null, text: 'Failed to fetch' }).text, 'Cannot assign DEMO-11 to you: Failed to fetch');
  assert.strictEqual(assignOutcome('DEMO-11', r(502, {})).text, 'Cannot assign DEMO-11 to you: the request failed');
});

const { statusBody, jiraFollows, moveTip, mergeFirst, cleanRun, jiraMerged, moveOutcome, moveOnItsWay } = require('../web/dashutil.js');

test('moves a card leaving Jira as it is for good from the confirm, and until the next refresh beside Today', () => {
  assert.deepStrictEqual(statusBody('PROJ-1003', 'merged'), { key: 'PROJ-1003', status: 'merged' }, 'a drag: Jira first');
  assert.deepStrictEqual(statusBody('PROJ-1003', 'merged', { leaveJira: true }), { key: 'PROJ-1003', status: 'merged', leaveJira: true, remember: true },
    'moved anyway in the confirm: the refresh leaves the issue as it is too');
  assert.deepStrictEqual(statusBody('PROJ-1003', 'merged', { leaveJira: true, remember: false }), { key: 'PROJ-1003', status: 'merged', leaveJira: true, remember: false },
    'the Today overseer\'s move: the next refresh takes the issue to Ready to Ship');
  assert.deepStrictEqual(statusBody('PROJ-1003', 'parked', { remember: false }), { key: 'PROJ-1003', status: 'parked' }, 'remember goes with leaveJira alone');
});

test('moves Jira along with a Jira ticket moved to Merged or to in-review alone, and says so in Move to', () => {
  const ticket = { key: 'PROJ-1003', status: 'in-review' };
  assert.ok(jiraFollows(ticket, 'merged'));
  for (const [t, status, what] of [[ticket, 'done', 'another status'], [{ key: 'nt-fix-login', noTicket: true }, 'merged', 'a no-ticket item has no issue'],
    [{ key: 'T-1' }, 'merged', 'no Jira key'], [null, 'merged', 'no ticket']]) assert.ok(!jiraFollows(t, status), what);
  assert.strictEqual(moveTip(ticket, 'merged'), 'Move PROJ-1003 to Ready to Ship in Jira, then move it to Ready to Ship on the board');
  assert.strictEqual(moveTip(ticket, 'parked'), 'Move PROJ-1003 to Parked on the board');
  withProfile(PROFILE_OFF, () => {
    assert.ok(!jiraFollows(ticket, 'merged') && !jiraFollows(ticket, 'in-review'), 'Jira off, and no merged or review status');
    assert.strictEqual(moveTip(ticket, 'merged'), 'Move PROJ-1003 to Merged on the board');
  });
  withProfile({ ...PROFILE, jira: { ...PROFILE.jira, reviewStatus: '' } }, () => {
    assert.ok(!jiraFollows(ticket, 'in-review') && jiraFollows(ticket, 'merged'), 'no review status: a move into review leaves Jira alone');
  });
});

test('says in Move to ▸ Ready to Ship… that Clean up opens first for a ticket that keeps something here', () => {
  const ticket = { key: 'PROJ-1003', status: 'in-review' };
  assert.strictEqual(moveTip(ticket, 'merged', { clean: true }),
    'Move PROJ-1003 to Ready to Ship in Jira, then move it to Ready to Ship on the board; Clean up opens first, to clean up its workspace after the move, or keep it');
  assert.strictEqual(moveTip({ key: 'nt-fix-login', noTicket: true }, 'merged', { clean: true }),
    'Move nt-fix-login to Ready to Ship on the board; Clean up opens first, to clean up its workspace after the move, or keep it', 'a no-ticket item has no issue');
  assert.strictEqual(moveTip(ticket, 'merged', { clean: false }), moveTip(ticket, 'merged'), 'one with nothing here just moves');
});

test('says plainly that Move & clean up moves first, as the ticket tool\'s clean cleans only merged tickets', () => {
  assert.strictEqual(mergeFirst({ key: 'PROJ-1003', status: 'in-review' }),
    'Move & clean up moves PROJ-1003 to Ready to Ship first, in Jira too, as Clean up only works on merged or done tickets, then cleans it up; Just move only moves it, keeping its workspace.');
  assert.strictEqual(mergeFirst({ key: 'nt-fix-login', noTicket: true }),
    'Move & clean up moves nt-fix-login to Ready to Ship first, as Clean up only works on merged or done tickets, then cleans it up; Just move only moves it, keeping its workspace.');
});

// steps is a Clean Up's steps that record their order in ran: a move answering moved, and a clean
// answering {ok: true}.
function steps(moved) {
  const ran = [];
  const move = () => { ran.push('move'); return Promise.resolve(moved); };
  const clean = () => { ran.push('clean'); return Promise.resolve({ ok: true }); };
  return { ran, move, clean };
}

test('Move & clean up moves first, then cleans once the ticket moved', async () => {
  const s = steps({ ok: true, text: 'PROJ-1003 moved to Ready to Ship · Jira: In Review → Ready to Ship' });
  assert.deepStrictEqual(await cleanRun({ move: s.move, clean: s.clean }),
    { moved: { ok: true, text: 'PROJ-1003 moved to Ready to Ship · Jira: In Review → Ready to Ship' }, cleaned: { ok: true } });
  assert.deepStrictEqual(s.ran, ['move', 'clean']);
});

test('Move & clean up cleans nothing when the move does not happen, declined or failed', async () => {
  for (const moved of [{ ok: false, text: 'Jira could not move PROJ-1003 to Ready to Ship: it failed; the card stays where it was' },
    { ok: false, text: 'Cannot move PROJ-1003: ticket: the ledger is locked' }, { ok: false, text: 'A move of PROJ-1003 is on its way already' }]) {
    const s = steps(moved);
    assert.deepStrictEqual(await cleanRun({ move: s.move, clean: s.clean }), { moved, cleaned: null }, moved.text);
    assert.deepStrictEqual(s.ran, ['move'], moved.text);
  }
});

test('Move & clean up cleans nothing once the dialog was closed while the move ran', async () => {
  let closed = false;
  const s = steps({ ok: true, text: 'PROJ-1003 moved to Ready to Ship' });
  const move = () => { closed = true; return s.move(); };
  assert.deepStrictEqual(await cleanRun({ move, clean: s.clean, closed: () => closed }),
    { moved: { ok: true, text: 'PROJ-1003 moved to Ready to Ship' }, cleaned: null });
  assert.deepStrictEqual(s.ran, ['move']);
  const open = steps({ ok: true, text: 'PROJ-1003 moved to Ready to Ship' });
  assert.deepStrictEqual((await cleanRun({ move: open.move, clean: open.clean, closed: () => false })).cleaned, { ok: true }, 'still open, it cleans');
  assert.deepStrictEqual(open.ran, ['move', 'clean']);
});

test('Just move moves alone, a plain Clean up or a Try again after the move only cleans, and Cancel runs nothing', async () => {
  const just = steps({ ok: true, text: 'PROJ-1003 moved to Ready to Ship' });
  assert.deepStrictEqual(await cleanRun({ move: just.move }), { moved: { ok: true, text: 'PROJ-1003 moved to Ready to Ship' }, cleaned: null });
  assert.deepStrictEqual(just.ran, ['move']);
  const again = steps(null);
  assert.deepStrictEqual(await cleanRun({ clean: again.clean }), { moved: null, cleaned: { ok: true } });
  assert.deepStrictEqual(again.ran, ['clean']);
  assert.deepStrictEqual(await cleanRun(), { moved: null, cleaned: null });
});

test('words what moving a ticket to Merged did in Jira', () => {
  assert.strictEqual(jiraMerged({ statuses: ['In Progress', 'In Review', 'Ready to Ship'] }), 'In Progress → In Review → Ready to Ship');
  assert.strictEqual(jiraMerged({ statuses: ['Ready to Ship'] }), 'Ready to Ship already');
  assert.strictEqual(jiraMerged({ statuses: ['Released'] }), 'Released already', 'past it: left as it is');
  for (const step of [{ statuses: [] }, {}, null]) assert.strictEqual(jiraMerged(step), '');
});

test('says how a move went, what Jira did first, and why Jira could not', () => {
  const r = (status, json, text = '') => ({ ok: status >= 200 && status < 300, status, json, text });
  const step = (exitCode, output, statuses) => ({ cmd: 'twg jira workitem get PROJ-1003 --fields status -o json', exitCode, output, statuses });
  assert.deepStrictEqual(moveOutcome('PROJ-1003', 'merged', r(200, { ok: true, output: 'PROJ-1003: status=merged',
    jira: step(0, 'PROJ-1003: In Progress → In Review → Ready to Ship', ['In Progress', 'In Review', 'Ready to Ship']) })),
  { ok: true, refused: '', text: 'PROJ-1003 moved to Ready to Ship · Jira: In Progress → In Review → Ready to Ship' });
  assert.strictEqual(moveOutcome('PROJ-1031', 'merged', r(200, { ok: true, output: '', jira: step(0, 'PROJ-1031 is Ready to Ship in Jira already; left as it is', ['Ready to Ship']) })).text,
    'PROJ-1031 moved to Ready to Ship · Jira: Ready to Ship already');
  assert.deepStrictEqual(moveOutcome('PROJ-1003', 'parked', r(200, { ok: true, output: 'PROJ-1003: status=parked' })),
    { ok: true, refused: '', text: 'PROJ-1003 moved to Parked' }, 'Jira left alone');

  const stuck = 'moved it to In Review; then no transition toward Ready to Ship from In Review (it offers Won\'t Do, In Progress)';
  const refused = moveOutcome('PROJ-1003', 'merged', r(502, { key: 'PROJ-1003', error: `could not move PROJ-1003 to Ready to Ship: ${stuck}; the ticket was not moved`,
    jira: step(1, stuck, ['In Progress', 'In Review']) }));
  assert.deepStrictEqual(refused, { ok: false, refused: stuck, text: `Jira could not move PROJ-1003 to Ready to Ship: ${stuck}; the card stays where it was` });
  assert.strictEqual(moveOutcome('PROJ-1003', 'merged', r(502, { jira: step(1, 'twg jira workitem transition: The transition is not valid for the issue.\n', []) })).refused,
    'twg jira workitem transition: The transition is not valid for the issue', 'its end left to the failure');

  assert.deepStrictEqual(moveOutcome('PROJ-1003', 'merged', r(200, { ok: false, output: 'ticket: the ledger is locked\nmore',
    jira: step(0, 'PROJ-1003: In Review → Ready to Ship', ['In Review', 'Ready to Ship']) })),
  { ok: false, refused: '', text: 'Cannot move PROJ-1003: ticket: the ledger is locked · Jira: In Review → Ready to Ship' }, 'Jira moved, ticket set failed');
  assert.deepStrictEqual(moveOutcome('T-1', 'merged', r(404, null, 'unknown ticket T-1\n')), { ok: false, refused: '', text: 'Cannot move T-1: unknown ticket T-1' });
  assert.strictEqual(moveOutcome('T-1', 'merged', { ok: false, status: 0, json: null, text: 'Failed to fetch' }).text, 'Cannot move T-1: Failed to fetch');
  assert.strictEqual(moveOutcome('T-1', 'merged', r(502, {})).text, 'Cannot move T-1: the request failed', 'a 502 with no Jira step');
});

test('moves Jira to In Review with a Jira ticket moved to in-review, and asks to move it anyway when Jira cannot', () => {
  const r = (status, json) => ({ ok: status >= 200 && status < 300, status, json, text: '' });
  const step = (exitCode, output, statuses) => ({ cmd: 'twg jira workitem get PROJ-1003 --fields status -o json', exitCode, output, statuses });
  const ticket = { key: 'PROJ-1003', status: 'pr-open' };
  assert.ok(jiraFollows(ticket, 'in-review'));
  assert.ok(!jiraFollows(ticket, 'pr-open'), 'draft PRs opened: Jira stays as it is');
  assert.ok(!jiraFollows({ key: 'nt-fix-login', noTicket: true }, 'in-review'), 'a no-ticket item has no issue');
  assert.strictEqual(moveTip(ticket, 'in-review'), 'Move PROJ-1003 to In Review in Jira, then move it to In Review on the board');
  assert.strictEqual(moveTip(ticket, 'pr-open'), 'Move PROJ-1003 to PR open on the board');

  assert.deepStrictEqual(moveOutcome('PROJ-1003', 'in-review', r(200, { ok: true, output: 'PROJ-1003: status=in-review',
    jira: step(0, 'PROJ-1003: In Progress → In Review', ['In Progress', 'In Review']) })),
  { ok: true, refused: '', text: 'PROJ-1003 moved to In Review · Jira: In Progress → In Review' });
  assert.strictEqual(moveOutcome('PROJ-1031', 'in-review', r(200, { ok: true, output: '',
    jira: step(0, 'PROJ-1031 is Ready to Ship in Jira, past In Review; left as it is', ['Ready to Ship']) })).text,
  'PROJ-1031 moved to In Review · Jira: Ready to Ship already', 'past In Review: left as it is');

  const stuck = 'PROJ-1034 is Blocked in Jira, not on the way to In Review';
  const refused = moveOutcome('PROJ-1034', 'in-review', r(502, { key: 'PROJ-1034', error: `could not move PROJ-1034 to In Review: ${stuck}; the ticket was not moved`,
    jira: step(1, stuck, ['Blocked']) }));
  assert.deepStrictEqual(refused, { ok: false, refused: stuck, text: `Jira could not move PROJ-1034 to In Review: ${stuck}; the card stays where it was` });
});

test('takes no other move of a ticket while one waits for the server, as a move to Merged does while Jira walks', () => {
  assert.strictEqual(moveOnItsWay('PROJ-1003', { status: 'merged', until: Infinity }), 'A move of PROJ-1003 is on its way already');
  assert.strictEqual(moveOnItsWay('PROJ-1003', { status: 'merged', until: Date.now() + 15000 }), '', 'answered: it waits for the ledger alone');
  assert.strictEqual(moveOnItsWay('PROJ-1003', undefined), '', 'no move');
});

const { jiraBehind, mergeNoteText, jiraMergedOutcome } = require('../web/dashutil.js');

test('offers Move Jira to Ready to Ship for a merged Jira ticket whose issue is on its way there', () => {
  const merged = (status, category = 'indeterminate') => ({ key: 'PROJ-1003', status: 'merged', jira: { status, category } });
  for (const [status, category] of [['To Do', 'new'], ['In Progress'], ['In Review'], [' in review ']]) assert.ok(jiraBehind(merged(status, category)), status);
  for (const [t, what] of [[merged('Ready to Ship'), 'there already'], [merged('Released'), 'past it'], [merged('Done', 'done'), 'done'],
    [merged('In Review', 'done'), 'done by its category'], [merged('Blocked'), 'off the way'], [{ ...merged('In Progress'), status: 'in-review' }, 'not merged'],
    [{ ...merged('In Progress'), jira: null }, 'Jira not read'], [{ ...merged('In Progress'), key: 'nt-fix-login', noTicket: true }, 'no issue'], [null, 'no ticket']]) {
    assert.ok(!jiraBehind(t), what);
  }
});

test('words what the refresh keeps of a merged ticket\'s issue', () => {
  const why = 'twg jira workitem transition: The issue cannot be read right now.';
  assert.strictEqual(mergeNoteText({ leave: true, at: '2026-10-20T10:00:00Z', retries: false }), 'You moved it to Ready to Ship leaving Jira as it is, and the refresh leaves it so');
  assert.strictEqual(mergeNoteText({ reached: true, at: '2026-10-20T10:00:00Z', retries: false }),
    'It was Ready to Ship in Jira since it merged, and the refresh leaves it as Jira has it now', 'moved back in Jira, by QA reopening it say');
  assert.strictEqual(mergeNoteText({ tries: 1, error: why, retries: true }),
    'The refresh could not move it to Ready to Ship (1 try): twg jira workitem transition: The issue cannot be read right now; it tries again on the next refresh');
  assert.strictEqual(mergeNoteText({ tries: 3, error: why, retries: false }),
    'The refresh could not move it to Ready to Ship in 3 tries, and tries no more: twg jira workitem transition: The issue cannot be read right now');
  for (const note of [null, undefined, {}]) assert.strictEqual(mergeNoteText(note), '');
});

test('says how Move Jira to Ready to Ship went', () => {
  const r = (status, json, text = '') => ({ ok: status >= 200 && status < 300, status, json, text });
  const step = (exitCode, output, statuses) => ({ cmd: 'twg jira workitem get PROJ-1003 --fields status -o json', exitCode, output, statuses });
  assert.deepStrictEqual(jiraMergedOutcome('PROJ-1003', r(200, { key: 'PROJ-1003', jira: step(0, walked.output, walked.statuses) })),
    { ok: true, text: 'PROJ-1003: Jira In Progress → In Review → Ready to Ship' });
  assert.strictEqual(jiraMergedOutcome('PROJ-1031', r(200, { key: 'PROJ-1031', jira: step(0, there.output, there.statuses) })).text, 'PROJ-1031: Jira Ready to Ship already');
  const blocked = 'PROJ-1034 is Blocked in Jira, not on the way to Ready to Ship';
  assert.deepStrictEqual(jiraMergedOutcome('PROJ-1034', r(502, { key: 'PROJ-1034', error: `could not move PROJ-1034 to Ready to Ship: ${blocked}`, jira: step(1, blocked, ['Blocked']) })),
    { ok: false, text: `Jira could not move PROJ-1034 to Ready to Ship: ${blocked}` });
  assert.strictEqual(jiraMergedOutcome('PROJ-12', r(409, null, 'PROJ-12 is in-review on the board, not merged: moving it to Merged takes its issue to Ready to Ship\n')).text,
    'Cannot move PROJ-12 in Jira: PROJ-12 is in-review on the board, not merged: moving it to Merged takes its issue to Ready to Ship');
  assert.strictEqual(jiraMergedOutcome('PROJ-1003', { ok: false, status: 0, json: null, text: 'Failed to fetch' }).text, 'Cannot move PROJ-1003 in Jira: Failed to fetch');
});

test('localWorkspace takes a folder right in the spaces dir only', () => {
  const { localWorkspace } = require('../web/dashutil.js');
  for (const [path, spaces, want] of [
    ['/Users/u/ws/nt-fix', '~/ws', true],
    ['/home/u/ws/nt-fix/', '/home/u/ws', true],
    ['/Users/u/ws/nt-fix/api', '~/ws', false],
    ['/Users/u/src/api', '~/ws', false],
    ['/Users/u/ws', '~/ws', false],
    ['/Users/u/ws/nt-fix', '', false],
    ['/Users/u/ws/ABC-1-stack', '~/ws', false],
    ['/Users/u/ws/_archive', '~/ws', false],
    ['/Users/u/ws/.cache', '~/ws', false],
    ['/Users/u/ws/Archive', '~/ws', false],
  ]) assert.strictEqual(localWorkspace(path, spaces), want, `${path} in ${spaces}`);
  assert.strictEqual(localWorkspace('/data/w/spaces/nt-fix', ['~/ws', '/data/w/spaces']), true);
  assert.strictEqual(localWorkspace('/data/w/spaces/nt-fix', ['~/ws', '']), false);
  assert.strictEqual(require('../web/dashutil.js').spacesDirOf({ spaces: [{ key: 'A-1', path: '/data/w/spaces/A-1' }] }), '/data/w/spaces');
  assert.strictEqual(require('../web/dashutil.js').spacesDirOf({}), '');
});

test('wsCleanPlan words the worktrees, what blocks and the action', () => {
  const { wsCleanPlan, wsCleanDone } = require('../web/dashutil.js');
  assert.deepStrictEqual(wsCleanPlan({ ok: true, trees: [{ name: 'api', branch: 'nt-fix', dirty: 0, unpushed: 0 }, { name: 'web', branch: '', dirty: 0, unpushed: 0 }], sessions: ['nt-fix'], others: [] }), {
    rows: [{ name: 'api', branch: 'nt-fix', note: 'nothing unsaved', warn: false }, { name: 'web', branch: '', note: 'nothing unsaved', warn: false },
      { name: 'Ends 1 terminal', branch: '', note: 'nt-fix', warn: false }],
    blocked: false, stuck: '', goes: 'Removes 2 worktrees and the folder. Branches stay in the clones.', action: 'Remove 2 worktrees', force: 'Force: remove it with what is unsaved',
  });
  const blocked = wsCleanPlan({ ok: false, forceable: true, atWork: true, reason: 'api has 2 uncommitted files', trees: [{ name: 'api', branch: 'b', dirty: 2, unpushed: 1 }], sessions: ['s'], others: ['notes.md'] });
  assert.deepStrictEqual(blocked.rows, [{ name: 'api', branch: 'b', note: '2 uncommitted files · 1 commit no remote branch holds', warn: true },
    { name: 'Ends 1 terminal', branch: '', note: 's', warn: true }, { name: 'Also in the folder', branch: '', note: 'notes.md', warn: true }]);
  assert.deepStrictEqual([blocked.blocked, blocked.stuck, blocked.action, blocked.force], [true, '', 'Remove 1 worktree', 'Force: remove it with what is unsaved, ending the terminal at work']);
  const stuck = wsCleanPlan({ ok: false, reason: 'nt-fix is being made, refreshed or removed', trees: [] });
  assert.deepStrictEqual([stuck.blocked, stuck.stuck, stuck.action], [false, 'nt-fix is being made, refreshed or removed', 'Remove folder']);
  assert.strictEqual(wsCleanPlan({ ok: true, trees: [{ name: 'api', unreadable: true }] }).rows[0].note, 'git cannot read it');
  assert.strictEqual(wsCleanDone('nt-fix', { killed: ['a', 'b'] }), 'Removed nt-fix; ended a, b');
  assert.strictEqual(wsCleanDone('nt-fix', {}), 'Removed nt-fix');
});

test('a card\'s footer shows one mark for what is wrong, every flag in its tooltip', () => {
  const { footFlags } = require('../web/dashutil.js');
  assert.strictEqual(footFlags([{ icon: 'box', tone: 'ok', tip: 'Sandbox e1: up' }, { icon: 'pause', tone: '', tip: 'Check paused' }]), null, 'nothing wrong, no mark');
  assert.deepStrictEqual(footFlags([{ icon: 'box', tone: 'ok', tip: 'Sandbox e1: up' }, { icon: 'clock', tone: 'warn', tip: 'Stale' }, { icon: 'x', tone: 'bad', tip: 'Checks are failing' }]),
    { icon: 'x', tone: 'bad', word: '', more: 1, tip: 'Checks are failing\nStale\nSandbox e1: up' }, 'the worst, how many more, and all of them in words');
  assert.deepStrictEqual(footFlags([{ icon: 'clock', tone: 'warn', tip: 'Stale', word: 'quiet 3 days' }]), { icon: 'clock', tone: 'warn', word: 'quiet 3 days', more: 0, tip: 'Stale' }, 'its word beside its icon');
  const { sessionWord, homeStates, stepChip } = require('../web/dashutil.js');
  assert.deepStrictEqual(['waiting', 'turn', 'working', 'exited', 'nope'].map(sessionWord), ['asks you', 'your turn', 'working', 'stopped', ''], 'a session mark says its state in a word: one that waits, waits on you');
  // a lane is the ticket's status: the card says its workspace's stage only where the two disagree
  assert.deepStrictEqual(stepChip('implementing', 'Review', 'Implementing'), { word: 'Review', tip: 'Its workspace is at Review; the lane (Implementing) is its ticket\'s status' });
  assert.deepStrictEqual([['implementing', 'Implement'], ['research', 'Plan'], ['in-review', 'Review'], ['in-review', 'Ship'], ['awaiting-review', 'Review'], ['merged', 'Ship'], ['done', 'Shipped'], ['implementing', ''], ['todo', 'Research'], ['parked', 'QA']]
    .map(([lane, stage]) => stepChip(lane, stage)), Array(10).fill(null), 'agreeing, no stage, or a lane that stands for none: no chip');
  assert.strictEqual(stepChip('verifying', 'Implement').word, 'Implement');
  // one session at work and one whose turn merely ended: the card leads with working, as Home places the workspace;
  // with the workspace's step yours the turn leads, and a session that asks you leads either way
  const { sessionBadge, sessionMenu, leadState } = require('../web/dashutil.js');
  const sess = (name, state, detail) => ({ id: name, name, agent: 'claude', state, detail });
  const mixed = { key: 'A-1', status: 'implementing', sessions: [sess('A-1-25', 'idle', 'your turn'), sess('A-1-14', 'working', 'responding')] };
  assert.deepStrictEqual([sessionBadge(mixed), sessionWord(sessionBadge(mixed).state), sessionMenu(mixed).items.map(i => i.name)], [{ state: 'working', count: 2 }, 'working', ['A-1-14', 'A-1-25']]);
  assert.deepStrictEqual([sessionBadge(mixed, { yours: true }), sessionMenu(mixed, 8, { yours: true }).items.map(i => i.name)], [{ state: 'turn', count: 2 }, ['A-1-25', 'A-1-14']]);
  const asking = { ...mixed, sessions: [...mixed.sessions, sess('A-1-30', 'waiting', 'permission prompt')] };
  assert.deepStrictEqual([sessionBadge(asking).state, sessionWord(sessionBadge(asking).state), sessionMenu(asking).items[0].name], ['waiting', 'asks you', 'A-1-30']);
  assert.deepStrictEqual([leadState(['turn']), leadState(['idle', 'turn', 'exited']), leadState(['turn', 'starting']), leadState([])], ['turn', 'turn', 'starting', '']);
  assert.deepStrictEqual(['stopped', 'you', 'agent', 'others', 'idle', 'done', 'parked'].map(homeStates), [['stopped'], ['waiting'], ['working'], [], [], [], []],
    'the chips count as Home does: yours need you, a stopped one is stopped, ask or no ask, an agent at work is working, never two');
  const { filterCounts: countsOf } = require('../web/dashutil.js');
  const home = { 'A-1': 'stopped', 'A-2': 'you', 'A-3': 'agent', 'A-4': 'idle' };
  const oneOfEach = [{ key: 'x', lanes: new Map([['implementing', Object.keys(home).map(key => ({ key }))]]) }];
  assert.deepStrictEqual(countsOf(oneOfEach, it => homeStates(home[it.key])), { waiting: 1, stopped: 1, working: 1, total: 4 }, 'Home\'s You, Stopped and Working, a card each');
  assert.strictEqual(footFlags(null), null);
});

test('repoRow: a short list shows whole; a long one shows the repos picked last and those picked now, in the listed order, and counts the rest', () => {
  const ten = ['api', 'web', 'docs', 'infra', 'mobile', 'billing', 'search', 'mailer', 'gateway', 'worker'];
  assert.strictEqual(REPO_ROW, 6);
  assert.deepStrictEqual(repoRow(ten.slice(0, 7)), { shown: ten.slice(0, 7), more: 0 }, 'one more than the row is not worth a More');
  assert.deepStrictEqual(repoRow(ten), { shown: ten.slice(0, 6), more: 4 });
  assert.deepStrictEqual(repoRow(ten, { lastPicked: { worker: 2, mailer: 1 } }), { shown: ['api', 'web', 'docs', 'infra', 'mailer', 'worker'], more: 4 });
  assert.deepStrictEqual(repoRow(ten, { picked: ['gateway'] }), { shown: [...ten.slice(0, 6), 'gateway'], more: 3 }, 'a picked repo never hides behind More');
  assert.deepStrictEqual(repoRow(ten, { open: true }), { shown: ten, more: 0 });
  assert.deepStrictEqual(repoRow(null), { shown: [], more: 0 });
});

test('a lane\'s head says what the lane means and who acts there', () => {
  const { laneTip } = require('../web/dashutil.js');
  assert.strictEqual(laneTip('awaiting-review', 'Awaiting review', 1), 'Awaiting review: 1 card\nThe agent is done and waits for you: look over the change, then open its pull requests.');
  assert.strictEqual(laneTip('custom', 'Custom', 3), 'Custom: 3 cards', 'a lane it does not know says its count alone');
  for (const id of ['todo', 'research', 'implementing', 'verifying', 'awaiting-review', 'in-review', 'merged', 'staging', 'done', 'parked']) assert.ok(laneTip(id, id, 0).includes('\n'), id);
});

test('a card\'s hover says what is next, its sessions, its pull requests and what is wrong', () => {
  const { cardSummary } = require('../web/dashutil.js');
  const t = { key: 'PROJ-7', title: 'Page the export', status: 'pr-open',
    repos: [{ name: 'api', pr: { url: 'https://github.com/acme/api/pull/41', number: 41, state: 'open', ci: 'red' } }],
    sessions: [{ id: 's1', agent: 'claude', state: 'waiting', detail: 'permission prompt' }] };
  const c = cardSummary(t, { step: { word: 'Reply', next: 'Answer its question.', tone: 'you' }, lane: 'In Review', flags: [{ tip: 'Checks are failing' }, null] });
  assert.deepStrictEqual([c.key, c.title, c.lane, c.next, c.flags, c.more], ['PROJ-7', 'Page the export', 'In Review', { word: 'Reply', text: 'Answer its question.', tone: 'you' }, ['Checks are failing'], 0]);
  assert.deepStrictEqual(c.prs, [{ ref: 'api #41', state: 'draft', ci: 'red' }]);
  assert.deepStrictEqual(c.sessions.map(s => [s.state, s.label]), [['waiting', 'asks you']]);
  assert.strictEqual(cardSummary(t, { step: { word: 'Answer', next: 'Answer the 5 threads.' } }).next.text, 'the 5 threads.', 'the step\'s word once');
  const bare = cardSummary({ key: 'PROJ-8' });
  assert.deepStrictEqual([bare.title, bare.next, bare.sessions, bare.prs, bare.flags], ['PROJ-8', null, [], [], []]);
});

test('a board is empty with no card, no epic, no ticket and no session, once its data is in', () => {
  const { boardEmpty } = require('../web/dashutil.js');
  const none = [{ key: '', count: 0 }];
  assert.strictEqual(boardEmpty({ tickets: [], sessions: [] }, none), true);
  assert.strictEqual(boardEmpty(null, none), false, 'not before the data is in');
  assert.strictEqual(boardEmpty({ tickets: [], sessions: [{ id: 's' }] }, none), false);
  assert.strictEqual(boardEmpty({ tickets: [{ key: 'A-1' }] }, none), false, 'a done ticket too old to show is still a ticket');
  assert.strictEqual(boardEmpty({}, [{ key: '', count: 2 }]), false);
  assert.strictEqual(boardEmpty({}, [{ key: 'A-9', count: 0 }, { key: '', count: 0 }]), false, 'an epic of yours with nothing in it yet');
});

const d = require('../web/dashutil.js');

test('a session mark says stopped only where the card\'s edge is red', () => {
  for (const [state, edge, want] of [
    ['exited', 'stopped', 'exited'],
    ['exited', '', 'ended'],
    ['exited', 'turn', 'ended'],
    ['working', 'stopped', 'exited'],
    ['waiting', 'waiting', 'waiting'],
    ['working', 'working', 'working'],
  ]) assert.strictEqual(d.markState(state, edge), want, `${state} on a ${edge || 'plain'} edge`);
  assert.deepStrictEqual(['exited', 'ended'].map(d.sessionWord), ['stopped', 'ended']);
});

test('a card\'s dock shows one state, by priority: Stopped, Asks you or Your turn, a blocked clean-up or check, then working or ended', () => {
  const chip = (word, tone, short = '', act = '') => ['chip', word, tone, short, act], quiet = (word, tone) => ['quiet', word, tone, '', ''];
  const shown = st => st && [st.kind, st.word, st.tone, st.short || '', st.act || ''];
  for (const [input, want, why] of [
    [{ edge: 'stopped', mark: 'exited', cleanBlocked: true, checkBlocked: true }, chip('Stopped', 'stop'), 'stopped above all'],
    [{ edge: '', mark: 'exited' }, chip('Stopped', 'stop'), 'a session mark stopped'],
    [{ edge: 'waiting', mark: 'working', cleanBlocked: true }, chip('Asks you', 'you'), 'an ask open over a blocked clean-up'],
    [{ edge: 'turn', mark: 'turn', checkBlocked: true }, chip('Your turn', 'you'), 'your turn over a blocked check'],
    [{ edge: 'turn', mark: 'waiting' }, chip('Your turn', 'you'), 'a session at its prompt where the edge says your turn, as the Tree words it (N-15)'],
    [{ edge: '', mark: 'waiting' }, chip('Asks you', 'you'), 'a session waiting on you with no workspace to word it'],
    [{ edge: 'turn', mark: 'turn', review: true, cleanBlocked: true }, chip('Review', 'you', '', 'review'), 'a hand-off waiting on you over your turn'],
    [{ edge: 'waiting', mark: 'waiting', review: true }, chip('Asks you', 'you'), 'an ask open over the hand-off'],
    [{ edge: 'stopped', mark: 'exited', review: true }, chip('Stopped', 'stop'), 'stopped over the hand-off'],
    [{ edge: '', mark: '', cleanBlocked: true, checkBlocked: true }, chip('Clean-up blocked', 'block', 'Blocked'), 'clean-up before the check'],
    [{ edge: 'working', mark: 'working', checkBlocked: true }, chip('Check blocked', 'block', 'Blocked'), 'a blocked check over an agent at work'],
    [{ edge: 'working', mark: 'working' }, quiet('working', 'work'), 'at work'],
    [{ edge: 'starting', mark: 'starting' }, quiet('working', 'work'), 'starting is at work'],
    [{ edge: '', mark: 'ended' }, quiet('ended', 'dim'), 'its sessions done'],
    [{ edge: '', mark: '' }, null, 'no session, nothing blocked'],
    // N-15: a merged or done ticket is never your turn; only an explicit ask still asks you there
    [{ edge: 'turn', mark: 'turn', finished: true }, quiet('ended', 'dim'), 'a finished ticket whose agent waits at your turn'],
    [{ edge: '', mark: 'turn', finished: true, cleanBlocked: true }, chip('Clean-up blocked', 'block', 'Blocked'), 'a finished ticket\'s clean-up blocked, not your turn'],
    [{ edge: 'waiting', mark: 'turn', finished: true }, chip('Asks you', 'you'), 'an ask open on a finished ticket'],
    [{ edge: '', mark: 'waiting', finished: true }, chip('Asks you', 'you'), 'a session waiting on you on a finished ticket'],
    [{ edge: 'stopped', mark: 'exited', finished: true }, chip('Stopped', 'stop'), 'a finished ticket\'s agent stopped'],
  ]) assert.deepStrictEqual(shown(d.dockState(input)), want, why);
});

test('the dock\'s words are in one function, a word for every state the dock shows', () => {
  const keys = ['stopped', 'asks', 'review', 'turn', 'clean', 'check', 'blocked', 'working', 'ended'];
  assert.deepStrictEqual(keys.map(d.dockWord), ['Stopped', 'Asks you', 'Review', 'Your turn', 'Clean-up blocked', 'Check blocked', 'Blocked', 'working', 'ended']);
  for (const input of [{ edge: 'stopped' }, { edge: 'waiting' }, { review: true }, { edge: 'turn' }, { cleanBlocked: true }, { checkBlocked: true }, { edge: 'working' }, { mark: 'ended' }]) {
    const st = d.dockState(input);
    assert.strictEqual(st.word, d.dockWord(st.key), JSON.stringify(input));
    if (st.short) assert.strictEqual(st.short, d.dockWord('blocked'));
  }
});

test('a card\'s dock round: Merged once its PRs merged, else its review in short, else none', () => {
  assert.strictEqual(d.dockRound({ state: 'merged' }, d.reviewChip({ verdict: 'approved', round: 3 })), 'Merged');
  assert.strictEqual(d.dockRound({ state: 'open' }, d.reviewChip({ round: 7, open: 32 })), 'Round 7 · 32 open');
  assert.strictEqual(d.dockRound(null, d.reviewChip({ verdict: 'approved', round: 4 })), 'Approved');
  assert.strictEqual(d.dockRound(null, null), '');
});

test('the narrowest dock\'s round: a tick once merged or approved, else the round\'s number alone', () => {
  for (const [prs, review, want] of [
    [{ state: 'merged' }, { round: 4, open: 2 }, '✓'],
    [null, { verdict: 'approved', round: 4 }, '✓'],
    [{ state: 'open' }, { round: 13, open: 32 }, '13'],
    [null, { round: 3, open: 0 }, '3'],
    [null, null, ''],
  ]) assert.strictEqual(d.dockRoundNum(prs, review), want, JSON.stringify([prs, review]));
});

test('a narrow dock\'s round: a tick once merged or approved, else R and the round, and its open comments', () => {
  for (const [prs, review, want] of [
    [{ state: 'merged' }, { round: 4, open: 2 }, '✓'],
    [null, { verdict: 'approved', round: 4 }, '✓'],
    [{ state: 'open' }, { round: 7, open: 32 }, 'R7 · 32'],
    [null, { round: 3, open: 0 }, 'R3'],
    [null, null, ''],
  ]) assert.strictEqual(d.dockRoundShort(prs, review), want, JSON.stringify([prs, review]));
});

test('the need-you chip says the places Home counts that have no card on the Board', () => {
  assert.deepStrictEqual(d.offBoardText(1), { text: ' +1', label: '1 more with no card on the Board',
    tip: '+1 needs you with no card on the Board (an ask of no workspace, a review space or a project): Home lists it' });
  assert.deepStrictEqual([d.offBoardText(2).text, d.offBoardText(2).tip.slice(0, 13)], [' +2', '+2 need you w']);
});

test('a start preselects the permission mode Settings has, else Auto', () => {
  const cases = [
    ['unset', undefined, 'auto'],
    ['empty', '', 'auto'],
    ['set to ask', 'default', 'default'],
    ['set to auto', 'auto', 'auto'],
    ['set to plan', 'plan', 'plan'],
    ['a mode claude has not', 'yolo', 'auto'],
  ];
  for (const [name, setting, want] of cases) assert.strictEqual(require('../web/dashutil.js').permissionPick(setting), want, name);
});
