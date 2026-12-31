'use strict';
// bellutil.js: the bell read from CB.activity.sections() (design/activity/CONTRACT.md section 6): the
// list's triage (design/bell2, option A: failed, ready for you, running, ran without you folded by job
// name, already seen) by each job name's tier, whether a record is about a workspace, the bell's marks
// and label, a row's one action and what its Retry says, a failure's pips, the countdown by the
// server's clock, and a row read as one sentence.

const test = require('node:test');
const assert = require('node:assert');
const U = require('../web/bellutil.js');

const NOW = 1_800_000_000_000, MIN = 60e3;
const rec = (id, o = {}) => ({ id, kind: 'job', state: 'done', key: 'ACME-1', text: 'Made its workspace', at: NOW - 10 * MIN, ended: NOW - MIN, seen: false, can: {}, ...o });
const ids = rs => rs.map(r => r.id);

const secs = (o = {}) => ({ pending: [], running: [], fresh: [], earlier: [], ...o });

const job = (id, name, o = {}) => rec(id, { job: { name }, ...o });

test('every job name the app runs has a tier, ready or routine, in the one table; a record that is no job goes by its kind', () => {
  const names = ['walkthrough', 'breakup.propose', 'review.reword', 'stack.check', 'review.add', 'review.post', 'space.create', 'space.open', 'task.start',
    'tickets.push', 'merge.run', 'stack.split', 'breakup.create', 'cleanup', 'sessions.resume'];
  assert.deepStrictEqual(names.filter(n => !U.NAMES[n]), []);
  assert.deepStrictEqual(Object.values(U.NAMES).filter(v => !['ready', 'routine'].includes(v.tier)), []);
  assert.deepStrictEqual(names.filter(n => U.NAMES[n].tier === 'ready'), ['walkthrough', 'breakup.propose', 'review.reword', 'stack.check']);
  for (const [name, r, want] of [
    ['a walkthrough written', job('a', 'walkthrough'), 'ready'],
    ['groups proposed', job('a', 'breakup.propose'), 'ready'],
    ['a review started', job('a', 'review.add'), 'routine'],
    ['a workspace made', job('a', 'space.create'), 'routine'],
    ['a job whose result waits to be looked at, whatever its name', job('a', 'space.open', { job: { name: 'space.open', review: true } }), 'ready'],
    ['a job of a name not in the table', job('a', 'thing.new'), 'routine'],
    ['a hold that went out', rec('a', { kind: 'hold' }), 'routine'],
    ['an undo', rec('a', { kind: 'undo' }), 'routine'],
    ['a result', rec('a', { kind: 'result' }), 'routine'],
    ['a walkthrough stopped: nothing of it waits for you', job('a', 'walkthrough', { state: 'stopped' }), 'routine'],
    ['a failure that can run again, of any name or kind', job('a', 'walkthrough', { state: 'failed', can: { retry: true } }), 'failed'],
    ['a failure with somewhere to go', rec('a', { kind: 'hold', state: 'failed', go: { label: 'Open workspace', view: 'workspace' } }), 'failed'],
    ['a fail note that can run again', rec('a', { kind: 'fail', state: 'failed', can: { retry: true } }), 'failed'],
    ['a fail note with neither ("Could not copy…"): a plain row, ready for you', rec('a', { kind: 'fail', key: '', state: 'failed' }), 'ready'],
    ['a job failed with neither', job('a', 'cleanup', { state: 'failed' }), 'ready'],
  ]) assert.strictEqual(U.tier(r), want, name);
});

test('triage: failed (seen or not, newest first), ready for you, running, ran without you and already seen; held apart', () => {
  const retry = { retry: true };
  const s = secs({
    pending: [rec('h', { kind: 'hold', state: 'held' })],
    running: [rec('run', { state: 'running' })],
    fresh: [job('walk', 'walkthrough', { ended: NOW - MIN }), job('f-new', 'review.post', { state: 'failed', can: retry, ended: NOW - 2 * MIN }), rec('note', { kind: 'fail', key: '', state: 'failed', ended: NOW - 2.5 * MIN }),
      job('made', 'space.create', { ended: NOW - 3 * MIN })],
    earlier: [job('f-old', 'space.create', { state: 'failed', seen: true, can: retry, ended: NOW - 9 * MIN }), job('f-seen', 'review.add', { state: 'failed', seen: true, go: { label: 'Show on Board', view: 'board' }, ended: NOW - MIN / 2 }),
      job('old', 'walkthrough', { seen: true }), rec('note-seen', { kind: 'fail', key: '', state: 'failed', seen: true })],
  });
  const t = U.triage(s);
  assert.deepStrictEqual({ held: ids(t.held), failed: ids(t.failed), ready: ids(t.ready), running: ids(t.running), routine: ids(t.routine), seen: ids(t.seen) },
    { held: ['h'], failed: ['f-seen', 'f-new', 'f-old'], ready: ['walk', 'note'], running: ['run'], routine: ['made'], seen: ['old', 'note-seen'] });
  assert.deepStrictEqual(ids(U.endedOf(t)), ['f-seen', 'f-new', 'f-old', 'walk', 'note', 'made', 'old', 'note-seen']);
  assert.deepStrictEqual(Object.values(U.triage(secs())).map(v => v.length), [0, 0, 0, 0, 0, 0]);
});

test('ran without you folds the ends of one job name about tickets into one line, at its newest one\'s place, two or more alone', () => {
  const fresh = [
    job('add-1', 'review.add', { key: 'ACME-1', ended: NOW - MIN }),
    job('push-1', 'tickets.push', { key: 'ACME-2', ended: NOW - 2 * MIN }),
    job('add-2', 'review.add', { key: 'ACME-3', ended: NOW - 3 * MIN }),
    rec('sent', { kind: 'hold', key: 'ACME-4', ended: NOW - 4 * MIN }),
    job('add-3', 'review.add', { key: 'ACME-5', ended: NOW - 5 * MIN }),
    rec('sent-2', { kind: 'hold', key: 'ACME-6', ended: NOW - 6 * MIN }),
    job('clean-1', 'cleanup', { key: '', ended: NOW - 7 * MIN }),
    job('clean-2', 'cleanup', { key: '', ended: NOW - 8 * MIN }),
    job('add-stop', 'review.add', { key: 'ACME-7', state: 'stopped', ended: NOW - 9 * MIN }),
    job('add-nokey', 'review.add', { key: '', ended: NOW - 10 * MIN }),
  ];
  const t = U.triage(secs({ fresh }));
  assert.deepStrictEqual(t.routine.map(x => (x.fold ? [x.id, x.words, ids(x.rows)] : x.id)), [
    ['fold:review.add', 'Started 3 reviews', ['add-1', 'add-2', 'add-3']], 'push-1', 'sent', 'sent-2', 'clean-1', 'clean-2', 'add-stop', 'add-nokey']);
  assert.deepStrictEqual(ids(U.rowsOf(t.routine)), ['add-1', 'add-2', 'add-3', 'push-1', 'sent', 'sent-2', 'clean-1', 'clean-2', 'add-stop', 'add-nokey']);
  const two = U.triage(secs({ fresh: [job('p1', 'review.post', { key: 'ACME-1' }), job('p2', 'review.post', { key: 'ACME-2' })] })).routine;
  assert.deepStrictEqual(two.map(x => [x.fold, x.words]), [['review.post', 'Posted 2 reviews to GitHub']]);
  assert.deepStrictEqual(U.triage(secs({ fresh: [job('p1', 'review.post', { key: 'ACME-1' })] })).routine.map(x => x.id), ['p1']);
});

test('a review add of several cards folds a chip a card that started, its count of chips, not of records; its key where it has no parts', () => {
  const parts = (...ps) => ({ name: 'review.add', parts: ps.map(([key, state]) => ({ key, text: '', state })) });
  const many = job('add-4', 'review.add', { key: 'ACME-1', job: parts(['ACME-1', 'started'], ['ACME-2', 'started'], ['ACME-3', 'started'], ['api#9', 'started'], ['ACME-8', 'yours'], ['ACME-9', 'failed']) });
  const one = job('add-1', 'review.add', { key: 'ACME-5', ended: NOW - 2 * MIN });
  const chips = x => x.chips.map(c => [c.key, c.id]);
  let [f] = U.triage(secs({ fresh: [many] })).routine;
  assert.deepStrictEqual([f.id, f.words, ids(f.rows), chips(f)], ['fold:review.add', 'Started 4 reviews', ['add-4'], [['ACME-1', 'add-4'], ['ACME-2', 'add-4'], ['ACME-3', 'add-4'], ['api#9', 'add-4']]]);
  [f] = U.triage(secs({ fresh: [many, one] })).routine;
  assert.deepStrictEqual([f.words, ids(f.rows), chips(f).map(c => c[0])], ['Started 5 reviews', ['add-4', 'add-1'], ['ACME-1', 'ACME-2', 'ACME-3', 'api#9', 'ACME-5']]);
  const lone = job('add-2', 'review.add', { job: parts(['ACME-1', 'started']) });
  assert.deepStrictEqual(U.triage(secs({ fresh: [lone] })).routine.map(x => x.id), ['add-2']);
  assert.deepStrictEqual(U.chipsOf(job('p', 'review.post', { key: 'ACME-4', job: { ...parts(['ACME-1', 'started'], ['ACME-2', 'started']), name: 'review.post' } })), [{ key: 'ACME-4', id: 'p' }]);
  assert.deepStrictEqual(U.chipsOf(job('n', 'review.add', { key: '', job: parts(['ACME-1', 'failed']) })), []);
});

test('about: the workspace shown by its place, a stack group\'s ticket space, or its key', () => {
  const ws = { path: '/ws/ACME-1', key: 'ACME-1' }, group = { path: '/ws/ACME-1-stack/G1', key: 'ACME-1-G1', stack: { parent: '/ws/ACME-1' } };
  const place = rec('place', { key: '', place: { view: 'workspace', ref: '/ws/ACME-1' } });
  assert.deepStrictEqual([place, rec('key'), rec('other', { key: 'ACME-2' }), rec('nokey', { key: '' })].map(r => [U.about(r, ws), U.about(r, group)]),
    [[true, true], [true, false], [false, false], [false, false]]);
  assert.strictEqual(U.about(rec('a'), null), false);
  assert.deepStrictEqual(ids(U.listed(secs({ pending: [rec('h', { kind: 'hold', state: 'held' })], fresh: [rec('n')], earlier: [rec('e', { seen: true })] }))), ['h', 'n', 'e']);
});

test('retryLabel says what Retry runs again: the parts left when some went, else its name\'s words, else Retry', () => {
  for (const [name, r, want] of [
    ['5 of 6 posted', job('a', 'review.post', { state: 'failed', job: { name: 'review.post', parts: [1, 2, 3, 4, 5].map(i => ({ key: 'api#' + i, state: 'done' })).concat([{ key: 'api#6', state: 'failed' }]) } }), 'Retry the 1 left'],
    ['none posted', job('a', 'review.post', { state: 'failed', job: { name: 'review.post', parts: [{ key: 'api#1', state: 'failed' }, { key: 'api#2', state: 'failed' }] } }), 'Post again'],
    ['a walkthrough', job('a', 'walkthrough', { state: 'failed' }), 'Write it again'],
    ['a hold', rec('a', { kind: 'hold', state: 'failed' }), 'Send again'],
    ['a fail note', rec('a', { kind: 'fail', state: 'failed' }), 'Try again'],
    ['a job of no name in the table', job('a', 'thing.new', { state: 'failed' }), 'Retry'],
  ]) assert.strictEqual(U.retryLabel(r), want, name);
});

test('pips: a failure\'s size, a part or a count each; none for fewer than two, more than twelve, or one that did not fail', () => {
  const parts = st => ({ state: 'failed', job: { name: 'review.post', parts: st.map((state, i) => ({ key: 'p' + i, state })) } });
  for (const [name, r, want] of [
    ['parts', rec('a', parts(['done', 'done', 'failed', 'queued'])), ['ok', 'ok', 'bad', 'todo']],
    ['a count', rec('a', { state: 'failed', job: { n: 5, of: 6 } }), ['ok', 'ok', 'ok', 'ok', 'ok', 'bad']],
    ['a count stopped early', rec('a', { state: 'failed', job: { n: 1, of: 3 } }), ['ok', 'bad', 'todo']],
    ['one part', rec('a', parts(['failed'])), []],
    ['thirteen', rec('a', { state: 'failed', job: { n: 2, of: 13 } }), []],
    ['done', rec('a', { job: { n: 5, of: 6 } }), []],
    ['no job', rec('a', { kind: 'fail', state: 'failed' }), []],
  ]) assert.deepStrictEqual(U.pips(r), want, name);
});

test('state: the ring for a running job only, the number of what needs you (failed and ready, not running or ran without you), the square for a pinned failure, and the label', () => {
  const quiet = { running: 0, need: 0, failed: 0, n: '', label: 'Notifications, nothing needs you', title: 'Notifications' };
  const failed = o => rec('f', { state: 'failed', can: { retry: true }, ...o });
  for (const [name, s, want] of [
    ['quiet', secs(), quiet],
    ['queued and waiting turn no ring', secs({ running: [rec('a', { state: 'queued' }), rec('b', { state: 'waiting' })] }), quiet],
    ['a hold in flight turns no ring', secs({ running: [rec('a', { kind: 'hold', state: 'running' })] }), quiet],
    ['what ran without you, unseen, counts nothing', secs({ fresh: [job('a', 'space.create'), job('b', 'review.add'), rec('c', { kind: 'result', auto: true })] }), quiet],
    ['all three', secs({ running: [rec('a', { state: 'running' })], fresh: [job('b', 'walkthrough'), job('m', 'space.create')], earlier: [failed({ seen: true })] }),
      { running: 1, need: 2, failed: 1, n: '2', label: 'Notifications: 1 running, 2 need you, 1 failed', title: '1 running · 2 need you · 1 failed' }],
    ['a fail note with nowhere to go counts while unseen, with no square', secs({ fresh: [rec('n', { kind: 'fail', key: '', state: 'failed' })] }),
      { running: 0, need: 1, failed: 0, n: '1', label: 'Notifications: 1 needs you', title: '1 needs you' }],
    ['…and nothing once seen', secs({ earlier: [rec('n', { kind: 'fail', key: '', state: 'failed', seen: true })] }), quiet],
    ['over 99', secs({ fresh: Array.from({ length: 120 }, (_, i) => job('n' + i, 'walkthrough')) }), { running: 0, need: 120, failed: 0, n: '99+', label: 'Notifications: 120 need you', title: '120 need you' }],
  ]) assert.deepStrictEqual(U.state(s), want, name);
  assert.strictEqual(U.state(secs(), true).label, 'Notifications, nothing needs you, open');
});

test('action: one per row', () => {
  for (const [name, r, want] of [
    ['a hold counting', rec('a', { kind: 'hold', state: 'held' }), { a: 'undo', label: 'Undo' }],
    ['an undo in its time', rec('a', { kind: 'undo', until: NOW + 1000, can: { undo: true } }), { a: 'undo', label: 'Undo' }],
    ['an undo past its time', rec('a', { kind: 'undo', until: NOW - 1, can: { undo: true }, go: { label: 'Show' } }), { a: 'open', label: 'Show' }],
    ['a job that can stop', rec('a', { state: 'running', can: { stop: true } }), { a: 'stop', label: 'Stop' }],
    ['a job that cannot', rec('a', { state: 'running' }), null],
    ['a hold in flight', rec('a', { kind: 'hold', state: 'running', can: { stop: true } }), null],
    ['a failed job', rec('a', { state: 'failed', can: { retry: true } }), { a: 'retry', label: 'Retry' }],
    ['a failed job of a name in the table', job('a', 'space.create', { state: 'failed', can: { retry: true } }), { a: 'retry', label: 'Make it again' }],
    ['a failed hold', rec('a', { kind: 'hold', state: 'failed', can: { retry: true } }), { a: 'retry', label: 'Send again' }],
    ['a stopped job', rec('a', { state: 'stopped', can: { retry: true } }), { a: 'retry', label: 'Retry' }],
    ['a failure that cannot run again', rec('a', { state: 'failed', go: { label: 'Open workspace' } }), { a: 'open', label: 'Open workspace' }],
    ['a done one with a place', rec('a', { go: { label: 'Open review', view: 'review' } }), { a: 'open', label: 'Open review' }],
    ['a done one with nowhere to go', rec('a'), null],
  ]) assert.deepStrictEqual(U.action(r, NOW), want, name);
});

test('a countdown reads the server\'s clock, and stands while paused', () => {
  const held = rec('a', { kind: 'hold', state: 'held', until: NOW + 3200 });
  assert.deepStrictEqual([U.left(held, NOW), U.seconds(held, NOW), U.seconds(held, NOW + 3200), U.seconds(held, NOW + 9000)], [3200, 4, 0, 0]);
  const paused = { ...held, until: 0, hold: { paused: true, left: 2100 } };
  assert.deepStrictEqual([U.seconds(paused, NOW), U.seconds(paused, NOW + 60e3)], [3, 3]);
});

test('ago, clock and step', () => {
  assert.deepStrictEqual([0, 44e3, 46e3, 59 * MIN, 61 * MIN, 25 * 60 * MIN, 3 * 24 * 60 * MIN].map(d => U.ago(NOW - d, NOW)), ['now', 'now', '1 min', '59 min', '1 h', '1 d', '3 d']);
  assert.deepStrictEqual([0, 9500, 61e3, 3600e3].map(U.clock), ['0:00', '0:09', '1:01', '60:00']);
  assert.deepStrictEqual([
    rec('a', { state: 'running', job: { step: 'a worktree per repo' } }), rec('a', { state: 'queued' }), rec('a', { state: 'waiting' }),
    rec('a', { state: 'waiting', job: { step: 'CI before the merge' } }), rec('a', { kind: 'hold', state: 'running' }),
  ].map(U.step), ['a worktree per repo', 'queued', 'waiting', 'CI before the merge', '']);
});

test('say reads a row as one sentence, its ticket first', () => {
  for (const [r, want] of [
    [rec('a', { kind: 'hold', state: 'held', text: 'Sending round 2 to the agent', until: NOW + 4100 }), 'ACME-1: Sending round 2 to the agent, 5 seconds to undo'],
    [rec('a', { kind: 'hold', state: 'held', text: 'Sending round 2 to the agent', until: 0, hold: { paused: true, left: 3000 } }), 'ACME-1: Sending round 2 to the agent, 3 seconds to undo, paused'],
    [rec('a', { state: 'running', text: 'Making its workspace', job: { step: 'a worktree per repo' } }), 'ACME-1: Making its workspace, a worktree per repo, running'],
    [rec('a', { state: 'queued', text: 'Making its workspace' }), 'ACME-1: Making its workspace, queued'],
    [rec('a', { state: 'failed', text: 'Not cleaned', also: 'a terminal is at work in it' }), 'ACME-1: Not cleaned: a terminal is at work in it, failed'],
    [rec('a', { state: 'stopped', text: 'Stopped: made 2 of 5 groups' }), 'ACME-1: Stopped: made 2 of 5 groups, stopped'],
    [rec('a', { auto: true, text: 'Sent PR feedback to the agent' }), 'ACME-1: Sent PR feedback to the agent, done by Workbench itself'],
    [rec('a', { key: '', text: 'Cleared 3 notifications' }), 'Cleared 3 notifications'],
  ]) assert.strictEqual(U.say(r, NOW), want);
});
