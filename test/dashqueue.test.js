// Tests for web/dashutil.js's helpers of the dev lock and its queue: the Queue view's holder, waiters
// and parked, the Queue tab's count, a ticket's dev chip on the Board (and its tag on Today, todayutil),
// what the Release, Park, Resume and Remove confirms say, what the answers of the Queue view's routes
// come to, and where ↑, ↓ and a drop move a waiter. Run with: node --test test/
process.env.TZ = 'America/New_York'; // the chips' clock times; before any Date
const test = require('node:test');
const assert = require('node:assert');
const {
  REVOKE_PLACES, clockAt, holdOf, idleOf, queueCount, devEnvMark, holderSession, nudgeOf, queueView, revokePlan, cliWords, revokeOutcome, queueOutcome, removeText, stepPlace, dropPlace,
  noticeLine, parkOutcome, parkText, resumeText,
} = require('../web/dashutil.js');
const todayutil = require('../web/todayutil.js');
const wbprofile = require('../web/profile.js');
const PROFILE = require('./fixtures/profile.json'), PROFILE_OFF = require('./fixtures/profile-off.json');
// The profile the helpers read: the example's, everything on; withProfile runs fn under another.
wbprofile.set(PROFILE);
test.after(() => wbprofile.reset());
const withProfile = (p, fn) => { wbprofile.set(p); try { return fn(); } finally { wbprofile.set(PROFILE); } };
// envWith is the example profile with its dev env changed by o.
const envWith = o => ({ ...PROFILE, devEnv: { ...wbprofile.get().devEnv, ...o } });

const NOW = Date.parse('2026-10-20T21:00:00Z'); // 17:00 in New York
const at = min => new Date(NOW + min * 60000).toISOString().replace('.000', '');

// A board where PROJ-1024 holds the lock, its build on dev, three tickets wait for it and one waiter
// stopped polling.
const board = (lock = {}) => ({
  tickets: [
    { key: 'PROJ-1024', title: 'Export links', devEnvLock: 'active' },
    { key: 'PROJ-1035', title: '', jira: { summary: 'Rename the button' }, devEnvQueue: 1 },
    { key: 'PROJ-1036', title: 'Widget scoping', devEnvQueue: 2 },
  ],
  devEnv: {
    deployed: { ticket: 'PROJ-1024', apps: ['web'], at: at(-20) },
    lock: { ticket: 'PROJ-1024', reason: 'deploy + test', since: at(-30), expires: at(40), granted: false, state: 'active', ...lock },
    queue: [
      { ticket: 'PROJ-1035', reason: 'baseline', since: at(-31), seen: at(0), alive: true, pos: 1 },
      { ticket: 'PROJ-1037', reason: '', since: at(-60), seen: at(-10), alive: false, pos: null },
      { ticket: 'PROJ-1036', reason: 'deploy + test', since: at(-12), seen: at(0), alive: true, pos: 2 },
      { ticket: 'PROJ-1038', reason: '', since: at(-1), seen: at(0), alive: true, pos: 3 },
    ],
  },
});

test('counts the live waiters, and reads the holder\'s hold on the lock', () => {
  assert.deepStrictEqual(REVOKE_PLACES, ['back', 'front', 'place']);
  assert.strictEqual(queueCount(board()), 3, 'the stale one has no place');
  assert.strictEqual(queueCount({}), 0);
  assert.strictEqual(queueCount({ devEnv: { queue: [{ ticket: '', pos: 1 }, null, { ticket: 'A-1', pos: 1 }] } }), 1);
  assert.deepStrictEqual([holdOf(board().devEnv.lock), holdOf({ ticket: 'A', state: 'active', granted: true }), holdOf({ ticket: 'A', state: 'expired', granted: true }),
    holdOf(null), holdOf({ ticket: '' })], ['active', 'pending', 'expired', '', '']);
});

test('the Queue view: the holder with its build on dev, the waiters in turn with their titles, the stale ones after', () => {
  const v = queueView(board());
  assert.deepStrictEqual(v.holder, { key: 'PROJ-1024', title: 'Export links', reason: 'deploy + test', since: at(-30), expires: at(40), hold: 'active', idle: false, onDevEnv: true,
    session: null, nudge: null });
  assert.deepStrictEqual(v.waiters.map(w => [w.pos, w.key, w.title, w.reason, w.kept, w.passed, w.note]),
    [[1, 'PROJ-1035', 'Rename the button', 'baseline', '', '', ''], [2, 'PROJ-1036', 'Widget scoping', 'deploy + test', '', '', ''], [3, 'PROJ-1038', '', '', '', '', '']]);
  assert.deepStrictEqual(v.stale.map(w => [w.key, w.pos, w.seen]), [['PROJ-1037', 0, at(-10)]]);
  const revoked = board();
  revoked.devEnv.queue[2].kept = at(55);
  assert.strictEqual(queueView(revoked).waiters[1].kept, at(55), 'a holder a revoke queued again: until when its place is kept');
  assert.deepStrictEqual(v.deployed, board().devEnv.deployed);
  assert.deepStrictEqual(queueView({ devEnv: { lock: { ticket: 'A-1', state: 'expired', granted: true }, queue: [] } }).holder.hold, 'expired');
  assert.deepStrictEqual(queueView(null), { holder: null, waiters: [], stale: [], parked: [], deployed: null, notices: [] }, 'nothing on dev: an empty view');
});

test('the dev chip: the lock while a ticket holds it, pending while handed over, amber once it ran out; else its place, behind whom', () => {
  const b = board(), [holder, first, second] = b.tickets;
  assert.deepStrictEqual(devEnvMark(holder, b.devEnv, NOW), { state: 'active', text: 'dev', tone: 'info', label: 'PROJ-1024 holds the dev lock',
    tip: 'Holds the dev lock (deploy + test); it runs out at 17:40 unless its session extends it' });
  assert.deepStrictEqual(devEnvMark(first, b.devEnv, NOW), { state: 'queued', text: 'dev #1', tone: 'dim', label: 'PROJ-1035 is #1 in the dev queue',
    tip: '#1 in the dev queue (baseline), waiting since 16:29, behind PROJ-1024 (holder)' });
  assert.strictEqual(devEnvMark(second, b.devEnv, NOW).tip, '#2 in the dev queue (deploy + test), waiting since 16:48, behind PROJ-1024 (holder) and PROJ-1035');
  assert.strictEqual(devEnvMark(holder, b.devEnv, NOW + 50 * 60000).tip, devEnvMark(holder, b.devEnv, NOW).tip, 'a tooltip drawn once says the same an hour on');
  const handed = board({ ticket: 'PROJ-1035', reason: 'baseline', granted: true, since: at(-1), expires: at(4) });
  handed.devEnv.queue = [{ ...handed.devEnv.queue[2], pos: 1 }];
  assert.deepStrictEqual(devEnvMark({ key: 'PROJ-1035', devEnvLock: 'pending' }, handed.devEnv, NOW), { state: 'pending', text: 'dev', tone: 'info', label: 'PROJ-1035 was handed the dev lock',
    tip: 'Handed the dev lock at 16:59, its turn in the queue (baseline); its session has until 17:04 to take it up, or it passes to the next waiter' });
  assert.strictEqual(devEnvMark({ key: 'PROJ-1036', devEnvQueue: 1 }, handed.devEnv, NOW).tip, '#1 in the dev queue (deploy + test), waiting since 16:48, behind PROJ-1035 (its turn, not taken up yet)');
  const revoked = board();
  revoked.devEnv.queue[2].kept = at(55);
  assert.strictEqual(devEnvMark(second, revoked.devEnv, NOW).tip, '#2 in the dev queue (deploy + test), waiting since 16:48, behind PROJ-1024 (holder) and PROJ-1035; ' +
    'the lock was taken from it, and its place is kept until 17:55 for its session to wait again');
  const lapsed = board({ state: 'expired', expires: at(-5) });
  assert.deepStrictEqual(devEnvMark({ key: 'PROJ-1024', devEnvLock: 'expired' }, lapsed.devEnv, NOW), { state: 'expired', text: 'dev', tone: 'warn', label: "PROJ-1024's dev lock expired",
    tip: 'Its dev lock (deploy + test) ran out at 16:55; Workbench hands it to the first waiter, and while nobody waits its session may still extend it' });
  assert.strictEqual(devEnvMark({ key: 'PROJ-1036', devEnvQueue: 2 }, lapsed.devEnv, NOW).tip.endsWith('behind PROJ-1024 (expired) and PROJ-1035'), true);
  assert.deepStrictEqual(devEnvMark({ key: 'PROJ-1024', devEnvLock: 'active' }, null, NOW).tip, 'Holds the dev lock', 'without the dashboard\'s dev, no details');
  assert.strictEqual(devEnvMark({ key: 'PROJ-1037' }, b.devEnv, NOW), null, 'a stale waiter has no place, so no chip');
  assert.strictEqual(devEnvMark({ key: 'A-1', devEnvLock: 'held' }, b.devEnv, NOW), null);
  assert.strictEqual(devEnvMark(null), null);
});

test('Today tags a ticket\'s hold on the lock and its place as the Board\'s chip does', () => {
  const b = board(), tags = t => todayutil.ticketTags(t, [], NOW, b.devEnv).map(x => [x.text, x.tone]);
  assert.deepStrictEqual(tags({ ...b.tickets[0], deploy: { onDevEnv: true, at: at(-20) } }), [['dev', 'dim'], ['dev lock', 'dim']]);
  assert.deepStrictEqual(tags(b.tickets[1]), [['dev #1', 'dim']]);
  assert.deepStrictEqual(tags({ key: 'X-1', devEnvLock: 'pending' }), [['dev lock pending', 'dim']]);
  assert.deepStrictEqual(tags({ key: 'X-1', devEnvLock: 'expired' }), [['dev lock expired', 'warn']]);
  assert.strictEqual(todayutil.ticketTags(b.tickets[1], [], NOW, b.devEnv)[0].tip, '#1 in the dev queue (baseline), waiting since 16:29, behind PROJ-1024 (holder)');
});

test('a clock time says the day only when it is not today', () => {
  assert.deepStrictEqual([clockAt(at(40), NOW), clockAt(at(-24 * 60), NOW), clockAt('', NOW), clockAt('soon', NOW), clockAt(undefined, NOW)],
    ['17:40', 'Oct 19 17:00', '', '', '']);
});

test('the Release confirm says where the lock goes and where its holder queues again', () => {
  const b = board();
  assert.deepStrictEqual(revokePlan(b, 'PROJ-1024'), { to: 'back', next: 'PROJ-1035', at: 3, of: 3,
    text: "The lock goes to PROJ-1035, next in the queue, and PROJ-1024's session is told to stop using dev and to wait for the lock again. PROJ-1024 queues again at #3 of 3." });
  assert.deepStrictEqual(revokePlan(b, 'PROJ-1024', 'front').text.endsWith('PROJ-1024 queues again at #1 of 3, next after PROJ-1035.'), true);
  assert.deepStrictEqual([revokePlan(b, 'PROJ-1024', 'front').to, revokePlan(b, 'PROJ-1024', 'place', '2').to, revokePlan(b, 'PROJ-1024', 'place', 2).at], ['front', '2', 2]);
  assert.deepStrictEqual([revokePlan(b, 'PROJ-1024', 'place', 9).to, revokePlan(b, 'PROJ-1024', 'place', 9).at], ['9', 3], 'a place past the end is the back, as the CLI takes it');
  assert.deepStrictEqual([revokePlan(b, 'PROJ-1024', 'place', 0).to, revokePlan(b, 'PROJ-1024', 'place', 'x').to], ['back', 'back'], 'no place picked yet: the back');
  const alone = { devEnv: { lock: { ticket: 'PROJ-1024', state: 'active' }, queue: [{ ticket: 'PROJ-1037', pos: null }] } };
  assert.deepStrictEqual(revokePlan(alone, 'PROJ-1024'), { to: 'back', next: '', at: 1, of: 1,
    text: "Nobody else waits, so the lock goes free, and PROJ-1024's session is told to stop using dev and to wait for the lock again. PROJ-1024 queues again at #1 of 1." });
});

test('the Remove confirm says what becomes of the waiter\'s session, and of a revoke\'s notice to it', () => {
  const b = board(), wait = "Its session's wait ends, saying PROJ-1036 is no longer in the queue, and it waits again only once told to.";
  assert.deepStrictEqual(removeText(b, 'PROJ-1036'), { title: 'Take PROJ-1036 out of the dev queue?', text: wait });
  b.devEnv.queue[2].kept = at(55);
  b.devEnv.notices = [{ ticket: 'PROJ-1036', session: 'PROJ-1036-1', state: 'delivered' }, { ticket: 'PROJ-1035', session: 'PROJ-1035-1', state: 'queued' }];
  assert.deepStrictEqual(removeText(b, 'PROJ-1036'), { title: 'Take PROJ-1036 out of the dev queue?',
    text: 'It loses the place kept for its session to wait again after the lock was taken from it. ' +
      "Workbench's notice told its session to wait for the lock again, so it may join the queue again: tell it not to." });
  assert.deepStrictEqual(removeText(b, 'PROJ-1035'), { title: 'Take PROJ-1035 out of the dev queue?',
    text: "Its session's wait ends, saying PROJ-1035 is no longer in the queue, and it waits again only once told to. The notice still waiting for its session is dropped." });
});

test('what a revoke, a move and a removal answer comes to, in the ticket tool\'s words', () => {
  const ok = (json, status = 200) => ({ ok: status < 400, status, json, text: JSON.stringify(json) });
  const line = 'dev lock: revoked from PROJ-1024; handed to PROJ-1035. PROJ-1024 is queued again at #3 of 3 (back), its place kept until 2026-10-20T22:00:00Z; ' +
    'its session must stop using dev now, and wait for the lock again.';
  assert.deepStrictEqual(revokeOutcome('PROJ-1024', ok({ ok: true, output: line, notice: { state: 'delivered', outside: false, detail: 'PROJ-1024-1: typed into its idle claude', text: 'The user took…' } })), {
    ok: true, text: 'Revoked from PROJ-1024; handed to PROJ-1035. PROJ-1024 is queued again at #3 of 3 (back), its place kept until 2026-10-20T22:00:00Z; ' +
      'its session must stop using dev now, and wait for the lock again.',
    notice: { state: 'delivered', tone: 'ok', text: "Told PROJ-1024's session: PROJ-1024-1: typed into its idle claude", copy: '' } });
  assert.deepStrictEqual(revokeOutcome('PROJ-1024', ok({ ok: true, output: line, notice: { state: 'delivered', outside: true, text: 'N',
    detail: "PROJ-1024-1: typed into its idle claude; claude (pid 12) runs PROJ-1024 outside Workbench's terminals, in ~/x: tell it yourself" } })).notice,
  { state: 'delivered', tone: 'warn', copy: 'N',
    text: "Told PROJ-1024's session in the terminals, but not the claude outside them: PROJ-1024-1: typed into its idle claude; claude (pid 12) runs PROJ-1024 outside Workbench's terminals, in ~/x: tell it yourself" },
  'told in the terminals, a claude outside them is still the user\'s to tell, with the notice to copy');
  assert.deepStrictEqual(revokeOutcome('PROJ-1024', ok({ ok: true, output: line, notice: { state: 'queued', detail: 'PROJ-1024-1: queued while it waits for an answer (permission prompt)', text: 'N' } })).notice,
    { state: 'queued', tone: 'warn', text: "The notice to PROJ-1024's session waits: PROJ-1024-1: queued while it waits for an answer (permission prompt)", copy: 'N' });
  assert.deepStrictEqual(revokeOutcome('PROJ-1024', ok({ ok: true, output: line, notice: { state: 'none', detail: 'PROJ-1024 has no live Claude session in Workbench\'s terminals to tell', text: 'N' } })).notice,
    { state: 'none', tone: 'warn', text: "Could not tell PROJ-1024's session: PROJ-1024 has no live Claude session in Workbench's terminals to tell", copy: 'N' });
  assert.deepStrictEqual(revokeOutcome('PROJ-1035', ok({ ok: false, output: 'tix: PROJ-1035 does not hold the dev lock (PROJ-1024 since …)' })),
    { ok: false, text: "Cannot revoke PROJ-1035's dev lock: PROJ-1035 does not hold the dev lock (PROJ-1024 since …)", notice: null });
  assert.strictEqual(revokeOutcome('A-1', { ok: false, status: 400, json: null, text: 'bad to "x": back, front or a place from 1' }).text, 'Cannot revoke A-1\'s dev lock: bad to "x": back, front or a place from 1');
  assert.strictEqual(revokeOutcome('A-1', { ok: false, status: 0, json: null, text: '' }).text, "Cannot revoke A-1's dev lock: the request failed");
  assert.deepStrictEqual(queueOutcome('move', 'PROJ-1036', ok({ ok: true, output: 'dev queue: PROJ-1036 is #1 of 3' })), { ok: true, text: 'PROJ-1036 is #1 of 3', note: '' });
  assert.deepStrictEqual(queueOutcome('remove', 'PROJ-1036', ok({ ok: true, output: 'dev queue: PROJ-1036 removed; 2 waiting; handed the free dev lock to PROJ-1035' })),
    { ok: true, text: 'PROJ-1036 removed; 2 waiting; handed the free dev lock to PROJ-1035', note: '' });
  assert.deepStrictEqual(queueOutcome('remove', 'PROJ-1024', ok({ ok: true, output: 'dev queue: PROJ-1024 removed; 2 waiting', dropped: ['PROJ-1024-1', 'PROJ-1024-2'] })),
    { ok: true, text: 'PROJ-1024 removed; 2 waiting',
      note: "The notice still waiting for PROJ-1024-1, PROJ-1024-2 was dropped, so PROJ-1024's session is not told to wait for the lock again." });
  assert.deepStrictEqual(queueOutcome('move', 'A-1', ok({ ok: false, output: 'tix: the dev lock is busy: another tix command kept its claim (/x/.dev-claim.lock, /x/.dev-claim) for 10 s; try again' })),
    { ok: false, text: 'Cannot move A-1: the dev lock is busy: another tix command kept its claim (/x/.dev-claim.lock, /x/.dev-claim) for 10 s; try again', note: '' });
  assert.strictEqual(cliWords('dev lock: A did not take its turn by T; it passes to B\ntix: x\n\n'), 'dev lock: A did not take its turn by T; it passes to B\nx');
  assert.strictEqual(cliWords('ticket: x'), 'ticket: x', 'only the ticket tool\'s own name is its prefix');
});

test('where ↑, ↓ and a drop move a waiter, and how a notice reads', () => {
  assert.deepStrictEqual([stepPlace(2, -1, 3), stepPlace(1, -1, 3), stepPlace(3, 1, 3), stepPlace(1, 1, 3), stepPlace(0, 1, 3)], [1, 0, 0, 2, 0]);
  assert.deepStrictEqual([dropPlace(3, 1, false), dropPlace(1, 3, true), dropPlace(1, 3, false), dropPlace(2, 3, false), dropPlace(2, 1, true), dropPlace(3, 1, true)],
    [1, 3, 2, 0, 0, 2], 'before or behind the row dropped on, the dragged one taken out first');
  assert.deepStrictEqual(noticeLine({ ticket: 'PROJ-1024', session: 'PROJ-1024-1', state: 'queued', detail: 'queued while it waits for an answer (permission prompt)', updated: at(-2) }, NOW),
    { tone: 'warn', text: 'PROJ-1024 · PROJ-1024-1: queued while it waits for an answer (permission prompt) (2m ago)' });
  assert.deepStrictEqual([noticeLine({ state: 'delivered' }).tone, noticeLine({ state: 'failed' }).tone, noticeLine({ state: 'dropped' }).tone], ['ok', 'bad', 'dim']);
});

// The queue of part 2: PROJ-1035's lock handed over while its wait wasn't running, its session waiting
// on a permission; PROJ-1036 kept by its session with no wait running; PROJ-1037 passed over after its
// hand-over lapsed; PROJ-1038 polling.
const idleBoard = () => {
  const b = board({ ticket: 'PROJ-1035', reason: 'deploy + test', since: at(-2), expires: at(13), granted: true, idle: true,
    session: { state: 'waiting', detail: 'permission prompt', since: at(-20), id: 's1035', name: 'PROJ-1035-1', tmux: 'PROJ-1035-1' } });
  b.tickets = [{ key: 'PROJ-1035', devEnvLock: 'pending' }, { key: 'PROJ-1036', devEnvQueue: 1 }, { key: 'PROJ-1037', devEnvQueue: 2 }, { key: 'PROJ-1038', devEnvQueue: 3 }];
  b.devEnv.queue = [
    { ticket: 'PROJ-1036', reason: 'deploy + test', since: at(-40), seen: at(-30), ended: at(-25), passed: '', session: true, polling: false, alive: true, pos: 1 },
    { ticket: 'PROJ-1037', reason: '', since: at(-3), seen: at(-50), ended: at(-3), passed: at(-3), session: true, polling: false, alive: true, pos: 2 },
    { ticket: 'PROJ-1038', reason: '', since: at(-1), seen: at(0), ended: '', passed: '', session: false, polling: true, alive: true, pos: 3 },
    { ticket: 'PROJ-1039', reason: '', since: at(-90), seen: at(-60), ended: at(-59), passed: '', session: false, polling: false, alive: false, pos: null },
  ];
  b.devEnv.notices = [
    { kind: 'revoke', ticket: 'PROJ-1024', session: 'PROJ-1024-1', state: 'delivered', detail: 'typed into its idle claude', at: at(-10), updated: at(-10), text: 'The user took…' },
    { kind: 'nudge', ticket: 'PROJ-1035', session: 'PROJ-1035-1', state: 'queued', detail: 'queued while it waits for an answer (permission prompt)', at: at(-2), updated: at(-1), text: 'The dev lock is PROJ-1035\'s now…' },
    { kind: 'nudge', ticket: 'PROJ-1035', session: 'PROJ-1035-2', state: 'delivered', detail: 'typed into its idle claude', at: at(-20), updated: at(-20), text: 'an older hand-over' },
  ];
  return b;
};

test('the holder\'s session as the board says it: waiting on you and for what, at its turn, working, idle, or gone', () => {
  const s = o => holderSession({ since: at(-12), id: 'sid', name: 'PROJ-1024-1', tmux: 'PROJ-1024-1', ...o });
  assert.deepStrictEqual(s({ state: 'waiting', detail: 'permission prompt' }),
    { state: 'waiting', text: 'waits on you: permission prompt', tone: 'warn', since: at(-12), id: 'sid', name: 'PROJ-1024-1', tmux: 'PROJ-1024-1' });
  assert.deepStrictEqual([s({ state: 'idle', detail: 'your turn' }), s({ state: 'idle', detail: 'interrupted' }), s({ state: 'idle', detail: 'background shell' }),
    s({ state: 'working', detail: 'running Bash' }), s({ state: 'working', detail: '' }), s({ state: 'starting', detail: 'launching' })].map(x => [x.state, x.text, x.tone]),
  [['turn', 'at its turn', 'warn'], ['idle', 'idle (interrupted)', 'dim'], ['working', 'working: background shell', 'info'], ['working', 'working: running Bash', 'info'], ['working', 'working', 'info'],
    ['starting', 'starting', 'info']]);
  assert.deepStrictEqual(holderSession({ state: 'gone' }), { state: 'gone', text: 'session gone', tone: 'bad', since: '', id: '', name: '', tmux: '' });
  assert.strictEqual(holderSession(null), null, 'an older server says nothing of it');
  const v = queueView(idleBoard());
  assert.deepStrictEqual([v.holder.idle, v.holder.session.text, v.holder.session.tmux], [true, 'waits on you: permission prompt', 'PROJ-1035-1']);
});

test('the nudge of a lock handed over while its wait wasn\'t running: this hand-over\'s, a line per session, its text to copy when one could not be told', () => {
  const v = queueView(idleBoard());
  assert.deepStrictEqual(v.holder.nudge, { lines: [{ tone: 'warn', text: 'The nudge to PROJ-1035-1 waits: queued while it waits for an answer (permission prompt)' }], copy: '' });
  const none = { kind: 'nudge', ticket: 'PROJ-1035', session: '', state: 'none', at: at(-2), text: 'N',
    detail: "claude (pid 12) runs PROJ-1035 outside Workbench's terminals, in ~/code/spaces/PROJ-1035: tell it yourself" };
  assert.deepStrictEqual(nudgeOf([none, { ...none, session: 'PROJ-1035-1', state: 'delivered', detail: 'typed into its idle claude' }], v.holder), {
    lines: [{ tone: 'warn', text: "Could not nudge PROJ-1035's session: claude (pid 12) runs PROJ-1035 outside Workbench's terminals, in ~/code/spaces/PROJ-1035: tell it yourself" },
      { tone: 'ok', text: 'Told PROJ-1035-1 the lock is its own: typed into its idle claude' }], copy: 'N' });
  assert.deepStrictEqual(nudgeOf([{ ...none, session: 'PROJ-1035-1', state: 'failed', detail: 'cannot type into it: x' }], v.holder),
    { lines: [{ tone: 'bad', text: 'Could not nudge PROJ-1035-1: cannot type into it: x' }], copy: 'N' });
  assert.deepStrictEqual(nudgeOf([{ ...none, session: 'PROJ-1035-1', state: 'dropped', detail: 'dropped, as its session ended' }], v.holder).lines,
    [{ tone: 'dim', text: 'The nudge to PROJ-1035-1: dropped, as its session ended' }]);
  assert.strictEqual(nudgeOf([none], { ...v.holder, since: at(-30) }), null, 'another hand-over\'s');
  assert.strictEqual(nudgeOf([none], { ...v.holder, idle: false }), null, 'a lock not handed over idle has none');
  assert.deepStrictEqual([idleOf({ ticket: 'A', state: 'active', granted: true, idle: true }), idleOf({ ticket: 'A', state: 'active', idle: true }),
    idleOf({ ticket: 'A', state: 'expired', granted: true, idle: true }), idleOf({ ticket: 'A', state: 'active', granted: true })], [true, false, false, false],
  'idle only with granted, and only while pending');
});

test('waiters whose wait isn\'t running: kept by their session, or passed over, as the queue and the chips say', () => {
  const b = idleBoard(), v = queueView(b);
  assert.deepStrictEqual(v.waiters.map(w => [w.pos, w.key, w.passed, w.note]), [
    [1, 'PROJ-1036', '', "its wait isn't running: its Claude session keeps its place, and Workbench tells it when its turn comes"],
    [2, 'PROJ-1037', at(-3), 'passed over, as the lock handed to it lapsed: back in line once its session runs tix lock PROJ-1037, or once you move it'],
    [3, 'PROJ-1038', '', ''],
  ]);
  assert.deepStrictEqual(v.stale.map(w => [w.key, w.note]), [['PROJ-1039', '']]);
  assert.strictEqual(queueCount(b), 3, 'the passed over still wait');
  assert.strictEqual(devEnvMark(b.tickets[3], b.devEnv, NOW).tip, '#3 in the dev queue, waiting since 16:59, behind PROJ-1035 (its turn, not taken up yet), PROJ-1036 and PROJ-1037 (passed over)');
  assert.strictEqual(devEnvMark(b.tickets[2], b.devEnv, NOW).tip,
    '#2 in the dev queue, waiting since 16:57, behind PROJ-1035 (its turn, not taken up yet) and PROJ-1036; passed over, as the lock handed to it lapsed: back in line once its session runs tix lock PROJ-1037, or once you move it');
  withProfile(envWith({ rejoinCmd: '{cli} join {key}' }), () => {
    assert.strictEqual(queueView(b).waiters[1].note, 'passed over, as the lock handed to it lapsed: back in line once its session runs tix join PROJ-1037, or once you move it',
      'the dev env\'s own rejoin command');
  });
  assert.strictEqual(devEnvMark(b.tickets[0], b.devEnv, NOW).tip,
    'Handed the dev lock at 16:58 while its wait wasn\'t running, its turn in the queue (deploy + test); its session has until 17:13 to take it up, which Workbench tells it, or it passes to the next waiter');
  const ended = { ...b.devEnv.queue[0], session: false, seen: at(-1), ended: at(-1) };
  assert.strictEqual(queueView({ devEnv: { queue: [ended] } }).waiters[0].note, 'its wait ran out: it keeps its place if its session waits again within 3 minutes');
  assert.strictEqual(queueView({ devEnv: { queue: [{ ...ended, polling: undefined }] } }).waiters[0].note, '', 'an older server says nothing of polling');
});

test('the Release confirm passes the lock to the first waiter not passed over, saying when its wait isn\'t running', () => {
  const b = idleBoard();
  b.devEnv.lock = { ...b.devEnv.lock, granted: false, idle: false };
  assert.deepStrictEqual(revokePlan(b, 'PROJ-1035'), { to: 'back', next: 'PROJ-1036', at: 3, of: 3,
    text: "The lock goes to PROJ-1036, next in the queue (its wait isn't running, so its session has 15 minutes to take it up, and Workbench tells it), " +
      "and PROJ-1035's session is told to stop using dev and to wait for the lock again. PROJ-1035 queues again at #3 of 3." });
  b.devEnv.queue = b.devEnv.queue.filter(w => w.ticket !== 'PROJ-1036');
  assert.deepStrictEqual([revokePlan(b, 'PROJ-1035').next, revokePlan(b, 'PROJ-1035').text.split(',')[0]], ['PROJ-1038', 'The lock goes to PROJ-1038'], 'past PROJ-1037, passed over');
  b.devEnv.queue = b.devEnv.queue.filter(w => w.ticket === 'PROJ-1037');
  assert.deepStrictEqual(revokePlan(b, 'PROJ-1035'), { to: 'back', next: '', at: 2, of: 2,
    text: "Every other waiter was passed over, so the lock goes free, and PROJ-1035's session is told to stop using dev and to wait for the lock again. PROJ-1035 queues again at #2 of 2." });
});

test('a nudge in the notices, and the Remove confirm reading only a revoke\'s', () => {
  const b = idleBoard();
  assert.deepStrictEqual(noticeLine(b.devEnv.notices[1], NOW), { tone: 'warn', text: 'PROJ-1035 · nudge to PROJ-1035-1: queued while it waits for an answer (permission prompt) (1m ago)' });
  assert.deepStrictEqual(noticeLine({ kind: 'nudge', ticket: 'PROJ-1035', session: '', state: 'none', detail: 'PROJ-1035 has no live Claude session in Workbench\'s terminals to tell', updated: at(-1) }, NOW),
    { tone: 'warn', text: "PROJ-1035 · nudge: PROJ-1035 has no live Claude session in Workbench's terminals to tell (1m ago)" });
  assert.strictEqual(noticeLine(b.devEnv.notices[0], NOW).text, 'PROJ-1024 · PROJ-1024-1: typed into its idle claude (10m ago)');
  b.devEnv.notices.push({ kind: 'nudge', ticket: 'PROJ-1036', session: 'PROJ-1036-1', state: 'delivered' });
  assert.deepStrictEqual(removeText(b, 'PROJ-1036'), { title: 'Take PROJ-1036 out of the dev queue?',
    text: "Its session's wait ends, saying PROJ-1036 is no longer in the queue, and it waits again only once told to." }, 'a nudge told it nothing of waiting again');
});

test('a holder whose session is gone: since when its last claude ended, and a Release that takes it out of the queue, telling nobody', () => {
  assert.deepStrictEqual(holderSession({ state: 'gone', since: at(-5) }), { state: 'gone', text: 'session gone', tone: 'bad', since: at(-5), id: '', name: '', tmux: '' });
  const b = board({ session: { state: 'gone', since: at(-5) } });
  assert.strictEqual(queueView(b).holder.session.since, at(-5));
  assert.deepStrictEqual(revokePlan(b, 'PROJ-1024', 'none'), { to: 'none', next: 'PROJ-1035', at: 0, of: 2,
    text: 'The lock goes to PROJ-1035, next in the queue, and PROJ-1024 leaves the queue: it has no live Claude session to tell, or to wait for the lock again.' });
  b.devEnv.queue = [];
  assert.strictEqual(revokePlan(b, 'PROJ-1024', 'none').text,
    'Nobody else waits, so the lock goes free, and PROJ-1024 leaves the queue: it has no live Claude session to tell, or to wait for the lock again.');
  const line = 'dev lock: revoked from PROJ-1024; handed to PROJ-1035. PROJ-1024 leaves the queue, as its session is gone.';
  assert.deepStrictEqual(revokeOutcome('PROJ-1024', { ok: true, status: 200, json: { ok: true, output: line }, text: '' }),
    { ok: true, text: 'Revoked from PROJ-1024; handed to PROJ-1035. PROJ-1024 leaves the queue, as its session is gone.', notice: null }, 'nobody was to be told');
});

test('the Release confirm gives a holder a revoke queued again, whose place is still kept, the usual hand-over', () => {
  const b = idleBoard();
  b.devEnv.lock = { ...b.devEnv.lock, granted: false, idle: false };
  b.devEnv.queue[0].kept = at(50);
  const plan = revokePlan(b, 'PROJ-1035');
  assert.deepStrictEqual([plan.next, plan.text.split(',')[0], plan.text.includes('15 minutes')], ['PROJ-1036', 'The lock goes to PROJ-1036', false]);
});

test('takes the lock\'s timings from the profile: how long a session handed the lock has, and how long a place is kept', () => {
  withProfile(envWith({ grantIdleMinutes: 20, queueGraceMinutes: 5 }), () => {
    const b = idleBoard();
    assert.match(revokePlan(b, 'PROJ-1035').text, /its session has 20 minutes to take it up/);
    const ended = { ...b.devEnv.queue[0], session: false, seen: at(-1), ended: at(-1) };
    assert.strictEqual(queueView({ devEnv: { queue: [ended] } }).waiters[0].note, 'its wait ran out: it keeps its place if its session waits again within 5 minutes');
  });
});

test('names the lock by the dev env, and reads none without one: no chip, nobody waiting, nothing held', () => {
  withProfile(envWith({ name: 'qa' }), () => {
    const b = board();
    assert.deepStrictEqual([devEnvMark(b.tickets[0], b.devEnv, NOW).text, devEnvMark(b.tickets[2], b.devEnv, NOW).text], ['qa', 'qa #2']);
    assert.strictEqual(removeText(b, 'PROJ-1036').title, 'Take PROJ-1036 out of the qa queue?');
    assert.strictEqual(revokeOutcome('PROJ-1024', { ok: true, status: 200, json: { ok: true, output: 'qa lock: revoked from PROJ-1024' } }).text, 'Revoked from PROJ-1024');
  });
  withProfile(PROFILE_OFF, () => {
    const b = board();
    assert.deepStrictEqual([devEnvMark(b.tickets[0], b.devEnv, NOW), devEnvMark(b.tickets[1], b.devEnv, NOW), queueCount(b)], [null, null, 0]);
    assert.deepStrictEqual(queueView(b), { holder: null, waiters: [], stale: [], parked: [], deployed: null, notices: [] });
  });
});

// parkedBoard is board() with PROJ-1036 parked ten minutes ago, apart from the line, with no place, and
// PROJ-1038 second in line.
const parkedBoard = (lock = {}) => {
  const b = board(lock);
  b.tickets[2] = { ...b.tickets[2], devEnvQueue: 0, devEnvParked: at(-10) };
  b.tickets.push({ key: 'PROJ-1038', title: 'Retry the export', devEnvQueue: 2 });
  b.devEnv.queue[2] = { ...b.devEnv.queue[2], parked: at(-10), pos: null };
  b.devEnv.queue[3] = { ...b.devEnv.queue[3], pos: 2 };
  return b;
};

test('the parked: apart from the line, in the queue\'s order with since when, neither waiting nor stale, and no count on the Queue tab', () => {
  const b = parkedBoard(), v = queueView(b);
  assert.deepStrictEqual(v.waiters.map(w => [w.pos, w.key]), [[1, 'PROJ-1035'], [2, 'PROJ-1038']]);
  assert.deepStrictEqual(v.parked.map(w => [w.key, w.title, w.reason, w.parked, w.pos, w.note]), [['PROJ-1036', 'Widget scoping', 'deploy + test', at(-10), 0, '']]);
  assert.deepStrictEqual(v.stale.map(w => w.key), ['PROJ-1037']);
  assert.strictEqual(queueCount(b), 2);
  assert.deepStrictEqual(devEnvMark(b.tickets[2], b.devEnv, NOW), { state: 'parked', text: 'dev parked', tone: 'dim', label: 'PROJ-1036 is parked in the dev queue',
    tip: 'Parked in the dev queue at 16:50 (deploy + test): apart from the line, it gets no turn until you resume it, and its session keeps its wait running' });
  assert.strictEqual(devEnvMark(b.tickets[3], b.devEnv, NOW).tip, '#2 in the dev queue, waiting since 16:59, behind PROJ-1024 (holder) and PROJ-1035', 'none waits behind a parked one');
  assert.strictEqual(removeText(b, 'PROJ-1036').text, 'It loses its parked place: its session\'s wait ends, saying PROJ-1036 is no longer in the queue, and it waits again only once told to.');
});

test('what Park and Resume… ask: the holder\'s lock goes to the next waiter and it waits parked; a resumed one rejoins at the back', () => {
  const b = parkedBoard();
  assert.deepStrictEqual(parkText(b, 'PROJ-1024'), { title: 'Park PROJ-1024 in the dev queue?',
    text: 'The lock goes to PROJ-1035, next in the queue, and PROJ-1024 is parked in the queue, apart from the line: its session is told to stop using dev and to keep waiting, and it gets no turn until you resume it.' });
  assert.deepStrictEqual(revokePlan(b, 'PROJ-1024', 'parked'), { to: 'parked', next: 'PROJ-1035', at: 0, of: 1, text: parkText(b, 'PROJ-1024').text });
  assert.deepStrictEqual(resumeText(b, 'PROJ-1036'), { title: 'Resume PROJ-1036 in the dev queue?',
    text: 'It rejoins the line at the back, #3 of 3, after those who waited meanwhile, and its session is told it is back in line.' });
  const free = parkedBoard();
  free.devEnv.lock = null;
  free.devEnv.queue = [free.devEnv.queue[2]];
  assert.strictEqual(resumeText(free, 'PROJ-1036').text, 'It rejoins the line at the back, #1 of 1, and its session is told it is back in line. Nobody holds the lock, so it goes to the first waiter, PROJ-1036.');
});

test('what a park\'s and a resume\'s answers come to: the tool\'s words without its prefix, how the notice went, or why nothing was done', () => {
  const ok = json => ({ ok: true, status: 200, json, text: '' });
  const told = { state: 'delivered', outside: false, detail: 'PROJ-1036-1: typed into its idle claude', text: 'The user parked…' };
  assert.deepStrictEqual(parkOutcome('park', 'PROJ-1036', ok({ ok: true, output: 'dev queue: PROJ-1036 parked, apart from the line', notice: told })), { ok: true,
    text: 'PROJ-1036 parked, apart from the line', notice: { state: 'delivered', tone: 'ok', text: "Told PROJ-1036's session: PROJ-1036-1: typed into its idle claude", copy: '' } });
  assert.deepStrictEqual(parkOutcome('park', 'PROJ-1024', ok({ ok: true, output: 'dev lock: revoked from PROJ-1024; handed to PROJ-1035', notice: { ...told, state: 'none', detail: 'x', text: 'N' } })),
    { ok: true, text: 'Revoked from PROJ-1024; handed to PROJ-1035', notice: { state: 'none', tone: 'warn', text: "Could not tell PROJ-1024's session: x", copy: 'N' } });
  assert.deepStrictEqual(parkOutcome('resume', 'PROJ-1036', ok({ ok: true, output: 'dev queue: PROJ-1036 is not parked' })), { ok: true, text: 'PROJ-1036 is not parked', notice: null });
  assert.deepStrictEqual(parkOutcome('park', 'PROJ-1', ok({ ok: false, output: 'tix: PROJ-1 is not in the dev queue' })), { ok: false, text: 'Cannot park PROJ-1: PROJ-1 is not in the dev queue', notice: null });
  assert.strictEqual(parkOutcome('resume', 'A-1', { ok: false, status: 400, json: null, text: 'bad to "x": back, front or a place from 1' }).text, 'Cannot resume A-1: bad to "x": back, front or a place from 1');
  assert.deepStrictEqual(['park', 'resume', 'revoke', 'nudge'].map(kind => noticeLine({ kind, ticket: 'PROJ-1036', session: 'PROJ-1036-1', state: 'delivered', detail: 'typed into its idle claude' }, NOW).text),
    ['PROJ-1036 · park to PROJ-1036-1: typed into its idle claude', 'PROJ-1036 · resume to PROJ-1036-1: typed into its idle claude', 'PROJ-1036 · PROJ-1036-1: typed into its idle claude',
      'PROJ-1036 · nudge to PROJ-1036-1: typed into its idle claude']);
});

test('a parked ticket the ticket tool would not resume, its wait not running and no live session of it: its row says why, and its chip does not say its wait runs', () => {
  const b = parkedBoard(), w = b.devEnv.queue[2], tip = () => devEnvMark(b.tickets[2], b.devEnv, NOW).tip;
  Object.assign(w, { seen: at(-120), ended: at(-120), polling: false, session: false, lives: false });
  const why = 'its wait isn\'t running and its ticket has no live Claude session: it can be resumed once its session waits again';
  assert.deepStrictEqual(queueView(b).parked.map(x => [x.key, x.stuck, x.note]), [['PROJ-1036', true, why]]);
  assert.strictEqual(tip(), `Parked in the dev queue at 16:50 (deploy + test): apart from the line, it gets no turn until you resume it; ${why}`);
  Object.assign(w, { session: true, lives: true });
  assert.deepStrictEqual(queueView(b).parked.map(x => [x.stuck, x.note]), [[false, '']], 'its session lives: the tool resumes it');
  assert.strictEqual(tip(), 'Parked in the dev queue at 16:50 (deploy + test): apart from the line, it gets no turn until you resume it; its wait isn\'t running');
  Object.assign(w, { seen: at(0), ended: '', polling: true });
  assert.ok(tip().endsWith('it gets no turn until you resume it, and its session keeps its wait running'), tip());
  assert.strictEqual(devEnvMark(b.tickets[2], null, NOW).tip, 'Parked in the dev queue at 16:50: apart from the line, it gets no turn until you resume it', 'nothing of a wait not read');
});

test('Today says a parked ticket is parked, as its Board chip does', () => {
  const b = parkedBoard();
  assert.deepStrictEqual(todayutil.ticketTags(b.tickets[2], [], NOW, b.devEnv).map(t => [t.text, t.tone]), [['dev parked', 'dim']]);
});
