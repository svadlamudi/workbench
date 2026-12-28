// Tests for web/restartutil.js, the pure half of the dialog that resumes the agent sessions a restart
// ended: which rows can be ticked, the groups, what is left, and every sentence it says. The dialog
// itself is test/browser/restartcases.js's. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/restartutil.js');

const NOW = Date.parse('2026-12-27T09:50:04Z');
const at = mins => new Date(NOW - mins * 60000).toISOString();
// row is a payload row of PLAN 2.1 with only what a case says
const row = (id, kind, more = {}) => ({ id, key: id, kind, state: 'stopped', ticket: id, ...more });
const ticks = (...ids) => new Set(ids);

test('a row can be ticked while it is stopped and can resume', () => {
  const cases = [
    // [row, tickable]
    [row('a', 'cut'), true], [row('a', 'wait'), true], [row('a', 'idle'), true],
    [row('a', 'cant'), false], [row('a', 'cut', { state: 'resumed' }), false], [null, false],
  ];
  for (const [r, want] of cases) assert.strictEqual(u.tickable(r), want, JSON.stringify(r));
});

test('left counts the rows still stopped that can resume; none for no record', () => {
  const cases = [
    // [restart, left]
    [null, 0],
    [{ sessions: [] }, 0],
    [{ sessions: [row('a', 'cut'), row('b', 'wait'), row('c', 'cant')] }, 2],
    [{ sessions: [row('a', 'cut', { state: 'resumed' }), row('b', 'idle')] }, 1],
    [{ sessions: [row('a', 'cant'), row('b', 'cant')] }, 0],
  ];
  for (const [r, want] of cases) assert.strictEqual(u.left(r), want, JSON.stringify(r));
});

test('groups go cut, wait, idle, cant, each in the record\'s order, empty ones left out', () => {
  const restart = { sessions: [row('i1', 'idle'), row('c1', 'cut'), row('x1', 'cant'), row('w1', 'wait'), row('c2', 'cut'), row('i2', 'idle'), row('u1', 'odd')] };
  assert.deepStrictEqual(u.groups(restart), [
    { kind: 'cut', ids: ['c1', 'c2'] }, { kind: 'wait', ids: ['w1'] }, { kind: 'idle', ids: ['i1', 'i2', 'u1'] }, { kind: 'cant', ids: ['x1'] },
  ]);
  assert.deepStrictEqual(u.groups({ sessions: [row('w1', 'wait')] }), [{ kind: 'wait', ids: ['w1'] }]);
  assert.deepStrictEqual(u.groups(null), []);
});

test('on open every row that can resume is ticked, idle ones too', () => {
  const restart = { sessions: [row('c1', 'cut'), row('i1', 'idle'), row('x1', 'cant'), row('r1', 'wait', { state: 'resumed' })] };
  assert.deepStrictEqual(u.ticksOnOpen(restart), ['c1', 'i1']);
});

test('a group head is ticked when all, dashed when some, empty when none, and none for a group of no tick', () => {
  const rows = [row('a', 'cut'), row('b', 'cut'), row('r', 'cut', { state: 'resumed' })];
  const cases = [
    // [rows, ticked, head]
    [rows, ticks('a', 'b'), 'all'], [rows, ticks('a'), 'some'], [rows, ticks(), 'none'],
    [[row('x', 'cant'), row('y', 'cant')], ticks('x'), 'none'],
  ];
  for (const [rs, on, want] of cases) assert.strictEqual(u.groupTick(rs, on), want, [...on].join());
});

test('the head says when, how long ago and how many; then what is still stopped or cannot resume', () => {
  const nine12 = new Date(2026, 11, 27, 9, 12, 4).toISOString(), now = Date.parse(nine12) + 38 * 60000 + 20000;
  const five = [row('a', 'cut'), row('b', 'cut'), row('c', 'wait'), row('d', 'wait'), row('e', 'idle')];
  const cases = [
    // [restart, mac, head]
    [{ at: nine12, ended: 5, sessions: five }, true, 'This Mac restarted at 09:12, 38 minutes ago, and ended 5 agent sessions. A ticked one continues its conversation in its own directory.'],
    [{ at: nine12, ended: 8, sessions: [...five, row('x', 'cant'), row('y', 'cant'), row('z', 'cant')] }, true,
      "This Mac restarted at 09:12, 38 minutes ago, and ended 8 agent sessions. A ticked one continues its conversation in its own directory; 3 can't."],
    [{ at: nine12, ended: 5, sessions: five.map((r, i) => (i < 3 ? { ...r, state: 'resumed' } : r)) }, true, 'This Mac restarted at 09:12, 38 minutes ago, and ended 5 agent sessions; 2 are still stopped.'],
    [{ at: nine12, ended: 5, sessions: five.map((r, i) => (i ? { ...r, state: 'resumed' } : r)) }, true, 'This Mac restarted at 09:12, 38 minutes ago, and ended 5 agent sessions; 1 is still stopped.'],
    [{ at: nine12, ended: 1, sessions: [row('a', 'idle')] }, false, 'This machine restarted at 09:12, 38 minutes ago, and ended 1 agent session. A ticked one continues its conversation in its own directory.'],
  ];
  for (const [r, mac, want] of cases) assert.strictEqual(u.head(r, { now, mac }), want);
});

test('ago and took word a span whole', () => {
  const cases = [
    // [minutes ago, words]
    [0.5, 'under a minute ago'], [1, '1 minute ago'], [38, '38 minutes ago'], [60, '1 hour ago'], [47 * 60, '47 hours ago'], [48 * 60, '2 days ago'],
  ];
  for (const [m, want] of cases) assert.strictEqual(u.ago(at(m), NOW), want, String(m));
  const spans = [
    // [from, to, took]
    [at(52), at(38), '14 min'], [at(40), at(38), '2 min'], [at(107), at(38), '1h 9m'], ['', at(38), ''], [at(38), '', ''], [at(30), at(38), ''],
  ];
  for (const [a, b, want] of spans) assert.strictEqual(u.took(a, b), want, `${a} ${b}`);
});

test('the bar counts the ticked of those that can be; the carry tick counts the cut off ticked', () => {
  const rows = [row('c1', 'cut'), row('c2', 'cut'), row('w1', 'wait'), row('x1', 'cant'), row('r1', 'cut', { state: 'resumed' })];
  const cases = [
    // [ticked, counts, carry]
    [ticks('c1', 'c2', 'w1'), { on: 3, of: 3 }, { on: true, words: 'Tell the 2 cut off mid-turn to carry on' }],
    [ticks('c2', 'w1'), { on: 2, of: 3 }, { on: true, words: 'Tell the 1 cut off mid-turn to carry on' }],
    [ticks('w1', 'r1'), { on: 1, of: 3 }, { on: false, words: 'None cut off mid-turn is ticked: nothing to carry on' }],
    [ticks(), { on: 0, of: 3 }, { on: false, words: 'None cut off mid-turn is ticked: nothing to carry on' }],
  ];
  for (const [on, want, carry] of cases) {
    assert.deepStrictEqual(u.counts(rows, on), want, [...on].join());
    assert.deepStrictEqual(u.carry(rows, on), carry, [...on].join());
  }
  assert.deepStrictEqual([5, 1, 0].map(u.go), ['Resume 5', 'Resume 1', 'Resume']);
});

test('the foot note, first match: nothing ticked, some cannot resume, some unticked, all ticked', () => {
  const five = [row('a', 'cut'), row('b', 'cut'), row('c', 'wait'), row('d', 'wait'), row('e', 'idle')];
  const cant = [row('x', 'cant'), row('y', 'cant'), row('z', 'cant')];
  const cases = [
    // [rows, ticked, note]
    [five, ticks(), 'Nothing is ticked. Tick a session to resume it, or leave them all with Not now.'],
    [[...five, ...cant], ticks('a', 'b', 'c', 'd', 'e'), "3 can't resume and stay in Home. Not now leaves the rest there too."],
    [[...five, ...cant], ticks('a', 'b', 'c'), "3 can't resume and stay in Home. So do the 2 unticked. Not now leaves the rest there too."],
    [[...five, cant[0]], ticks('a', 'b', 'c', 'd'), "1 can't resume and stays in Home. So does the 1 unticked. Not now leaves the rest there too."],
    [five, ticks('a', 'b', 'c'), '2 unticked stay stopped in Home, each with its own Resume.'],
    [five, ticks('a', 'b', 'c', 'd'), '1 unticked stays stopped in Home, with its own Resume.'],
    [five, ticks('a', 'b', 'c', 'd', 'e'), 'Not now leaves all 5 stopped in Home, each with its own Resume.'],
    [[row('a', 'idle')], ticks('a'), 'Not now leaves it stopped in Home, with its own Resume.'],
    [[...five.slice(0, 2), { ...five[2], state: 'resumed' }], ticks('a', 'b'), 'Not now leaves all 2 stopped in Home, each with its own Resume.'],
  ];
  for (const [rows, on, want] of cases) assert.strictEqual(u.note(rows, on), want, [...on].join());
});

test('the preview\'s state line, its cut-off turn and what Resume does', () => {
  const age = t => (t ? '6d' : '');
  const lines = [
    // [row, state line]
    [row('a', 'cut', { doing: 'running Bash', promptAt: at(52), cutAt: at(38) }), 'Cut off mid-turn · running Bash, 14 min in'],
    [row('a', 'cut', { doing: 'running Bash', promptAt: '', cutAt: at(38) }), 'Cut off mid-turn · running Bash'],
    [row('a', 'cut', { doing: '2 helpers running', promptAt: at(46), cutAt: at(38) }), 'Cut off mid-turn · 2 helpers running, 8 min in'],
    [row('a', 'wait', { doing: 'asked a question' }), 'Was waiting on you · asked a question'],
    [row('a', 'wait', { doing: 'plan waits for approval' }), 'Was waiting on you · plan waits for approval'],
    [row('a', 'idle', { doing: 'turn ended', lastActive: at(6 * 1440) }), 'Idle for 6d'],
    [row('a', 'cant', { cant: 'no-directory' }), "Can't resume · directory gone"],
    [row('a', 'cant', { cant: 'no-conversation' }), "Can't resume · no conversation"],
  ];
  for (const [r, want] of lines) assert.strictEqual(u.stateLine(r, age), want);
  const cut = [
    // [a cut-off row, the agent's side of its turn]
    [row('a', 'cut', { doing: 'running Bash', promptAt: at(52), cutAt: at(38) }), 'The restart cut it off 14 min into this turn, while it was running Bash.'],
    [row('a', 'cut', { doing: 'running Bash', promptAt: '', cutAt: at(38) }), 'The restart cut it off while it was running Bash.'],
    [row('a', 'cut', { doing: 'writing its reply', promptAt: at(40), cutAt: at(38) }), 'The restart cut it off 2 min into this turn, while it was writing its reply.'],
    [row('a', 'cut', { doing: '', promptAt: at(40), cutAt: at(38) }), 'The restart cut it off 2 min into this turn.'],
  ];
  for (const [r, want] of cut) assert.strictEqual(u.cutWords(r), want);
  const after = [
    // [kind, carry on, after]
    ['cut', true, 'It is told to carry on from where it stopped'], ['cut', false, 'It waits for your next prompt: carry on is not ticked'],
    ['wait', true, 'It waits for your answer, as it did before'], ['idle', true, 'It waits for your next prompt'],
  ];
  for (const [k, carry, want] of after) assert.strictEqual(u.after(row('a', k), carry), want, `${k} ${carry}`);
});

test('a row that cannot resume says why, and whether a new session can start', () => {
  const cases = [
    // [row, why]
    [row('a', 'cant', { cant: 'no-conversation', canStart: true }), { short: 'No conversation', why: 'Claude quit before its first prompt, so it wrote no conversation and claude --resume has nothing to open. A new session starts the ticket again with the same repos.', start: '' }],
    [row('a', 'cant', { cant: 'no-directory', canStart: false }), { short: 'Directory gone', why: 'A conversation only continues from the directory it ran in, and that directory is gone.', start: 'Nothing to start: its workspace is gone too' }],
    [row('a', 'cant', { cant: 'no-directory', canStart: true }), { short: 'Directory gone', why: 'A conversation only continues from the directory it ran in, and that directory is gone. A new session starts the ticket again in its workspace.', start: '' }],
    [row('a', 'cant', { cant: 'no-conversation', canStart: false, ticket: '' }), { short: 'No conversation', why: 'Claude quit before its first prompt, so it wrote no conversation and claude --resume has nothing to open.', start: "Nothing to start here: it was not a ticket's session" }],
  ];
  for (const [r, want] of cases) assert.deepStrictEqual(u.why(r), want, JSON.stringify(r));
  const titles = [
    // [row, the tick's title]
    [row('a', 'cant', { cant: 'no-conversation', cantWhy: 'claude never wrote that conversation: it exited before the first prompt' }), 'Claude never wrote that conversation: it exited before the first prompt'],
    [row('a', 'cant', { cant: 'no-directory', cantWhy: '' }), 'Directory gone'],
    [row('a', 'cut', { state: 'resumed', resumedAs: 'PROJ-12-2' }), 'Resumed in PROJ-12-2'],
    [row('a', 'cut', { state: 'resumed' }), 'Resumed'],
  ];
  for (const [r, want] of titles) assert.strictEqual(u.untickable(r), want);
  assert.deepStrictEqual(['3f2a9c1e-0000-4000-8000-000000000001', 'abc', ''].map(u.shortId), ['3f2a9c1e…', 'abc', '']);
});

test('a time of day is said 24-hour, two digits each', () => {
  const cases = [[new Date(2026, 11, 27, 9, 12), '09:12'], [new Date(2026, 11, 27, 0, 5), '00:05'], [new Date(2026, 11, 27, 23, 59), '23:59']];
  for (const [d, want] of cases) assert.strictEqual(u.clock(d.toISOString()), want);
});

test('with a session Home has no row for, the note says where each kind stays, never "all 5 in Home"', () => {
  const four = [row('a', 'cut'), row('b', 'cut'), row('c', 'wait'), row('d', 'wait')];
  const cases = [
    // [rows, ticked, note]
    [[...four, row('o', 'idle', { home: false, ticket: '' })], ticks('a', 'b', 'c', 'd', 'o'),
      'Not now leaves the 4 ticket sessions stopped in Home, each with its own Resume; the 1 other stays under Resume stopped…'],
    [[...four, row('o', 'idle', { home: false }), row('p', 'idle', { home: false })], ticks('a', 'o'),
      'Not now leaves the 4 ticket sessions stopped in Home, each with its own Resume; the 2 others stay under Resume stopped…'],
    [[row('a', 'cut'), row('o', 'idle', { home: false })], ticks('a', 'o'),
      'Not now leaves the 1 ticket session stopped in Home, with its own Resume; the 1 other stays under Resume stopped…'],
    [[row('o', 'idle', { home: false })], ticks('o'), 'Not now leaves them where they were: the 1 other stays under Resume stopped…'],
    [[...four, row('o', 'idle', { home: false })], ticks(), 'Nothing is ticked. Tick a session to resume it, or leave them all with Not now.'],
  ];
  for (const [rows, on, want] of cases) assert.strictEqual(u.note(rows, on), want, [...on].join());
});

test('the foot while the batch job runs, and once it ended with failures', () => {
  const rows = new Map([['a', { key: 'PROJ-12' }], ['b', { key: 'PROJ-15' }], ['c', { key: 'PROJ-9' }], ['o', { key: 'scratch', home: false }]]);
  const p = (key, state, more = {}) => ({ key, state, ...more });
  const cases = [
    // [parts, ended, note]
    [[p('a', 'queued'), p('b', 'queued')], false, 'Resuming 1 of 2 · PROJ-12 is starting'],
    [[p('a', 'done'), p('b', 'running'), p('c', 'queued')], false, 'Resuming 2 of 3 · PROJ-15 is starting'],
    [[p('a', 'done'), p('b', 'failed'), p('c', 'running')], false, 'Resuming 3 of 3 · PROJ-9 is starting'],
    [[p('a', 'done'), p('b', 'done')], false, 'Resuming 2 of 2'],
    [[p('a', 'done'), p('b', 'done')], true, ''],
    [[p('a', 'done'), p('b', 'done'), p('c', 'failed', { error: 'no-directory', text: 'Its directory is gone: /gone/api' })], true,
      '2 resumed. PROJ-9 did not: its directory is gone. It stays stopped in Home.'],
    [[p('a', 'done'), p('c', 'failed', { error: 'no-conversation', text: 'No conversation to resume' })], true,
      '1 resumed. PROJ-9 did not: it has no conversation to resume. It stays stopped in Home.'],
    [[p('a', 'done'), p('c', 'failed', { error: 'busy', text: "PROJ-9's push is running." })], true, "1 resumed. PROJ-9 did not: PROJ-9's push is running. It stays stopped in Home."],
    [[p('a', 'failed', { error: 'error', text: 'Not one of this restart\'s sessions' })], true, "None resumed. PROJ-12 did not: not one of this restart's sessions. It stays stopped in Home."],
    [[p('o', 'failed', { error: 'no-directory' })], true, 'None resumed. scratch did not: its directory is gone. It stays under Resume stopped…'],
    [[p('a', 'done'), p('b', 'failed', { error: 'no-directory' }), p('c', 'failed', { error: 'busy', text: 'held' })], true,
      '1 resumed. 2 did not; select one to see why. They stay stopped in Home.'],
    [[p('b', 'failed'), p('o', 'failed')], true, 'None resumed. 2 did not; select one to see why. They stay where they were stopped.'],
    [[p('b', 'running'), p('c', 'queued')], true, 'None resumed. 2 did not; select one to see why. They stay stopped in Home.'],
  ];
  for (const [parts, ended, want] of cases) assert.strictEqual(u.jobNote(parts, rows, ended), want, JSON.stringify(parts));
  assert.deepStrictEqual(['queued', 'running', 'done', 'failed', 'odd'].map(state => u.partWords({ state })), ['', 'Starting…', 'Resumed', 'Failed', '']);
  assert.strictEqual(u.partWords(null), '');
});

test('a new payload while the dialog is open: what closes it, and what each row it has does', () => {
  const rec = (more = {}, rows = [row('a', 'cut'), row('b', 'wait'), row('x', 'cant')]) => ({ boot: 1, answered: '', sessions: rows, ...more });
  const before = rec();
  const cases = [
    // [after, job, answer]
    [null, false, { close: true }],
    [null, true, { close: true }],
    [rec({}, [row('a', 'cut', { state: 'resumed' }), row('b', 'wait', { state: 'resumed' }), row('x', 'cant')]), false, { close: true }],
    [rec({ boot: 2 }), false, { close: true, again: true }],
    [rec({ boot: 2 }), true, { close: true, again: true }],
    [rec({ answered: '2026-12-27T09:51:00Z' }), false, { close: true, silent: true }],
  ];
  for (const [after, job, want] of cases) assert.deepStrictEqual(u.onPayload(before, after, { job }), want, JSON.stringify([after, job]));
  // with its own job, a payload where nothing is left, or answered, keeps it open
  const allDone = rec({ answered: 'x' }, [row('a', 'cut', { state: 'resumed' }), row('b', 'wait', { state: 'resumed' }), row('x', 'cant')]);
  assert.deepStrictEqual(u.onPayload(before, allDone, { job: true }).close, false);
  const after = rec({}, [row('b', 'cant'), row('a', 'cut', { state: 'resumed', resumedAs: 'a-2' }), row('x', 'idle'), row('new', 'cut')]);
  assert.deepStrictEqual(u.onPayload(before, after).rows.map(r => [r.id, r.resumed, r.cant, r.back]),
    [['a', true, false, false], ['b', false, true, false], ['x', false, false, true]]);
  // a row gone from the payload is kept, not dropped
  assert.deepStrictEqual(u.onPayload(before, rec({}, [row('a', 'cut')])).rows.map(r => r.id), ['a']);
});

test('the key map: up and down stop at the ends, Home and End go to the first and the last', () => {
  const cases = [
    // [key, at, n, to]
    ['ArrowDown', 0, 5, 1], ['ArrowDown', 4, 5, 4], ['ArrowUp', 1, 5, 0], ['ArrowUp', 0, 5, 0],
    ['Home', 3, 5, 0], ['End', 1, 5, 4], ['Enter', 2, 5, 2], ['ArrowDown', 0, 0, 0],
  ];
  for (const [key, at, n, want] of cases) assert.strictEqual(u.step(key, at, n), want, `${key} ${at}/${n}`);
});

test('a resumed row\'s state line says where it runs now', () => {
  assert.strictEqual(u.stateLine(row('a', 'cut', { state: 'resumed', resumedAs: 'PROJ-12-2' })), 'Resumed in PROJ-12-2');
});

test('a row a fresh session of its ticket replaced says the ticket started fresh there, not that it resumed', () => {
  const fresh = row('a', 'cut', { state: 'resumed', resumedAs: 'PROJ-12-3', how: 'replaced' });
  assert.strictEqual(u.stateLine(fresh), 'Ticket started fresh in PROJ-12-3');
  assert.strictEqual(u.untickable(fresh), 'Ticket started fresh in PROJ-12-3');
  assert.strictEqual(u.untickable({ ...fresh, resumedAs: '' }), 'Ticket started fresh');
  const words = [
    // [how, the list's word, the state line]
    ['replaced', 'Started fresh', 'Ticket started fresh in PROJ-12-3'],
    ['seen', 'Resumed', 'Resumed in PROJ-12-3'],
    ['route', 'Resumed', 'Resumed in PROJ-12-3'],
    ['job', 'Resumed', 'Resumed in PROJ-12-3'],
    ['', 'Resumed', 'Resumed in PROJ-12-3'],
  ];
  for (const [how, short, line] of words) {
    const r = { ...fresh, how };
    assert.deepStrictEqual([u.resumedWords(r, true), u.stateLine(r)], [short, line], how);
  }
  // beside a label (a key shared with other rows) and a turn that stopped without a reply: the words
  // stay the fresh start's, and the label reads the same as for a resumed row
  const both = { ...fresh, name: 'PROJ-12-1', label: 'PROJ-12-1', stoppedAt: at(400) };
  assert.strictEqual(u.stateLine(both), 'Ticket started fresh in PROJ-12-3');
  assert.deepStrictEqual(u.apart(both), u.apart({ ...both, how: 'route' }));
});

test('the dialog reads its layout when it opens, paints and the window resizes, and places the preview on the 900px media change: no ResizeObserver in restart.js', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'web', 'restart.js'), 'utf8');
  assert.ok(!/ResizeObserver/.test(src), 'restart.js uses a ResizeObserver');
  assert.ok(/matchMedia\(NARROW\)/.test(src) && /const NARROW = '\(max-width: 899\.98px\)'/.test(src), 'restart.js follows the 900px media query');
});

test('w129b2: a turn that stopped without a reply long before the restart (stoppedAt) reads idle, in its own words', () => {
  const age = t => (t === at(7200) ? '5d' : t ? '38m' : '');
  const stale = row('a', 'idle', { doing: 'last turn stopped without a reply', lastActive: at(38), stoppedAt: at(7200) });
  assert.strictEqual(u.stateLine(stale, age), 'Idle · its last turn stopped 5d ago without a reply');
  assert.strictEqual(u.stateLine({ ...stale, stoppedAt: '' }, age), 'Idle for 38m');
  assert.strictEqual(u.stateLine(stale, () => ''), 'Idle · its last turn stopped long ago without a reply');
  assert.strictEqual(u.staleWords(stale, age), 'This turn stopped 5d ago without a reply, before the restart.');
  assert.strictEqual(u.after(stale, true), 'It waits for your next prompt');
  assert.deepStrictEqual(u.carry([row('c', 'cut'), stale], ticks('c', 'a')), { on: true, words: 'Tell the 1 cut off mid-turn to carry on' });
});

test('w129b/w129b2: a row whose key others share reads apart by its label; the foot names it so', () => {
  const cases = [
    // [row, apart, named, number]
    [{ key: 'PROJ-25', name: 'PROJ-25-2', label: 'Document the cursor', title: 'Cursor paging' }, { n: '', title: 'Document the cursor', form: 'title' }, 'PROJ-25 “Document the cursor”', '#2'],
    [{ key: 'PROJ-12', name: 'PROJ-12-3', label: 'PROJ-12-3', title: 'Export as CSV' }, { n: '#3', title: 'Export as CSV', form: 'name' }, 'PROJ-12 #3', '#3'],
    [{ key: 'scratch', name: 'claude-scratch', label: 'claude-scratch', title: 'Sketch' }, { n: 'claude-scratch', title: 'Sketch', form: 'name' }, 'scratch claude-scratch', ''],
    [{ key: 'PROJ-9', name: 'PROJ-9-1', label: '', title: 'Retry webhooks' }, { n: '', title: 'Retry webhooks', form: '' }, 'PROJ-9', '#1'],
    [{ key: 'PROJ-9', name: 'PROJ-9-', label: 'PROJ-9-', title: 'x' }, { n: 'PROJ-9-', title: 'x', form: 'name' }, 'PROJ-9 PROJ-9-', ''],
  ];
  for (const [r, apart, named, number] of cases) {
    assert.deepStrictEqual(u.apart(r), apart, JSON.stringify(r));
    assert.strictEqual(u.named(r), named, JSON.stringify(r));
    assert.strictEqual(u.number(r), number, JSON.stringify(r));
  }
  const rows = new Map([
    ['x1', { id: 'x1', key: 'PROJ-12', name: 'PROJ-12-1', label: 'PROJ-12-1', home: true }],
    ['x2', { id: 'x2', key: 'PROJ-12', name: 'PROJ-12-2', label: 'PROJ-12-2', home: true }],
    ['y1', { id: 'y1', key: 'PROJ-25', name: 'PROJ-25-1', label: 'Fix the paging test', home: true }],
  ]);
  const p = (key, state, more = {}) => ({ key, state, ...more });
  assert.strictEqual(u.jobNote([p('x1', 'done'), p('x2', 'running')], rows, false), 'Resuming 2 of 2 · PROJ-12 #2 is starting');
  assert.strictEqual(u.jobNote([p('y1', 'queued')], rows, false), 'Resuming 1 of 1 · PROJ-25 “Fix the paging test” is starting');
  assert.strictEqual(u.jobNote([p('x1', 'done'), p('x2', 'failed', { error: 'no-directory' })], rows, true), '1 resumed. PROJ-12 #2 did not: its directory is gone. It stays stopped in Home.');
  assert.strictEqual(u.jobNote([p('x1', 'done'), p('y1', 'failed', { error: 'no-conversation' })], rows, true), '1 resumed. PROJ-25 “Fix the paging test” did not: it has no conversation to resume. It stays stopped in Home.');
});
