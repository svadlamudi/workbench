'use strict';
// bellutil.js: the bell read from CB.activity.sections() (design/activity/CONTRACT.md section 6): the
// sections by name and filtered to a workspace, the bell's marks and label, a row's one action, the
// countdown by the server's clock, and a row read as one sentence.

const test = require('node:test');
const assert = require('node:assert');
const U = require('../web/bellutil.js');

const NOW = 1_800_000_000_000, MIN = 60e3;
const rec = (id, o = {}) => ({ id, kind: 'job', state: 'done', key: 'ACME-1', text: 'Made its workspace', at: NOW - 10 * MIN, ended: NOW - MIN, seen: false, can: {}, ...o });
const ids = rs => rs.map(r => r.id);

const secs = (o = {}) => ({ pending: [], running: [], fresh: [], earlier: [], ...o });

test('named: the sections by name in their order, an empty one left out', () => {
  const s = secs({ pending: [rec('h', { kind: 'hold', state: 'held' })], fresh: [rec('n')], earlier: [rec('e', { seen: true })] });
  assert.deepStrictEqual(U.named(s).map(([n, rows]) => [n, ids(rows)]), [['Pending', ['h']], ['New', ['n']], ['Earlier', ['e']]]);
  assert.deepStrictEqual(U.named(secs()), []);
  assert.deepStrictEqual(ids(U.listed(s)), ['h', 'n', 'e']);
});

test('named filtered to the workspace shown: by its place, a stack group\'s ticket space, or its key', () => {
  const ws = { path: '/ws/ACME-1', key: 'ACME-1' };
  const s = secs({ fresh: [rec('place', { key: '', place: { view: 'workspace', ref: '/ws/ACME-1' } }), rec('key'), rec('other', { key: 'ACME-2' }), rec('nokey', { key: '' })] });
  assert.deepStrictEqual(U.named(s, ws).flatMap(([, rows]) => ids(rows)), ['place', 'key']);
  const group = { path: '/ws/ACME-1-stack/G1', key: 'ACME-1-G1', stack: { parent: '/ws/ACME-1' } };
  assert.deepStrictEqual(U.named(s, group).flatMap(([, rows]) => ids(rows)), ['place']);
  assert.deepStrictEqual(U.named(secs({ fresh: [rec('other', { key: 'ACME-2' })] }), ws), []);
  assert.strictEqual(U.about(rec('a'), null), false);
});

test('state: the ring for a running job only, the number of New, the square for any listed failure, and the label', () => {
  const quiet = { running: 0, unread: 0, failed: 0, n: '', label: 'Notifications, nothing new', title: 'Notifications' };
  for (const [name, s, want] of [
    ['quiet', secs(), quiet],
    ['queued and waiting turn no ring', secs({ running: [rec('a', { state: 'queued' }), rec('b', { state: 'waiting' })] }), quiet],
    ['a hold in flight turns no ring', secs({ running: [rec('a', { kind: 'hold', state: 'running' })] }), quiet],
    ['all three', secs({ running: [rec('a', { state: 'running' })], fresh: [rec('b')], earlier: [rec('c', { state: 'failed', seen: true })] }), { running: 1, unread: 1, failed: 1, n: '1', label: 'Notifications: 1 running, 1 unread, 1 failed', title: '1 running · 1 unread · 1 failed' }],
    ['over 99', secs({ fresh: Array.from({ length: 120 }, (_, i) => rec('n' + i)) }), { running: 0, unread: 120, failed: 0, n: '99+', label: 'Notifications: 120 unread', title: '120 unread' }],
  ]) assert.deepStrictEqual(U.state(s), want, name);
  assert.strictEqual(U.state(secs(), true).label, 'Notifications, nothing new, open');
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
