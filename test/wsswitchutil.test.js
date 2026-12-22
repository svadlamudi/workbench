// Tests for web/wsswitchutil.js, the order and picks of the Alt+Tab workspace switcher.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/wsswitchutil.js');

test('remember puts the tab shown first, once', () => {
  assert.deepStrictEqual(u.remember([], '/a'), ['/a']);
  assert.deepStrictEqual(u.remember(['/a', '/b', '/c'], '/c'), ['/c', '/a', '/b']);
  assert.deepStrictEqual(u.remember(['/a'], ''), ['/a']);
  assert.deepStrictEqual(u.remember(null, '#dashboard'), ['#dashboard']);
});

test('remember keeps at most MAX', () => {
  const many = Array.from({ length: u.MAX + 5 }, (_, i) => '/w' + i);
  const r = u.remember(many, '/new');
  assert.strictEqual(r.length, u.MAX);
  assert.strictEqual(r[0], '/new');
});

test('clean drops what is not a string and repeats', () => {
  assert.deepStrictEqual(u.clean(['/a', 3, null, '/a', '', '/b']), ['/a', '/b']);
  assert.deepStrictEqual(u.clean('nope'), []);
});

test('order puts the recently shown first and the rest in strip order', () => {
  const ids = ['#dashboard', '/a', '/b', '/c', '/d'];
  assert.deepStrictEqual(u.order(['/c', '/a', '/gone'], ids), ['/c', '/a', '#dashboard', '/b', '/d']);
  assert.deepStrictEqual(u.order([], ids), ids);
});

test('start picks the one shown before going forward, the least recent going back', () => {
  assert.strictEqual(u.start(4, 1), 1);
  assert.strictEqual(u.start(4, -1), 3);
  assert.strictEqual(u.start(2, -1), 1);
  assert.strictEqual(u.start(1, 1), -1);
  assert.strictEqual(u.start(0, -1), -1);
});

test('step wraps around both ways', () => {
  assert.strictEqual(u.step(3, 4, 1), 0);
  assert.strictEqual(u.step(0, 4, -1), 3);
  assert.strictEqual(u.step(1, 4, 1), 2);
  assert.strictEqual(u.step(0, 0, 1), -1);
});

const DASH = '#dashboard';
const ws = (path, o = {}) => ({ path, ...o });
// an inventory item carries its open asks (askCount is their number): the one bucketing reads them
const you = { asks: [{ id: 'a', state: 'open' }], askCount: 1 }, yours = { step: { actor: 'you' } };

test('scope: the one shown keeps slot 1, then the most recently shown, parked ones left out', () => {
  const items = [ws('/a'), ws('/b'), ws('/c', { parked: true }), ws('/d'), ws('/e', { hidden: true }), ws('/f', { archived: true })];
  const cases = [
    { name: 'pure recency, the tabs then the rest after the ones shown', recent: ['/b', DASH, '/a'], opts: { current: '/b', tabs: ['/d'] }, want: ['/b', DASH, '/a', '/d'] },
    { name: 'the current one first even when it is not the most recent', recent: ['/a', '/b'], opts: { current: '/d' }, want: ['/d', '/a', '/b', DASH] },
    { name: 'Home shown is slot 1', recent: ['/a', DASH], opts: { current: DASH }, want: [DASH, '/a', '/b', '/d'] },
    { name: 'a parked workspace you are in stays, in slot 1', recent: ['/c', '/a'], opts: { current: '/c' }, want: ['/c', '/a', DASH, '/b', '/d'] },
    { name: 'a parked one shown recently is still left out', recent: ['/a', '/c', '/b'], opts: { current: '/a' }, want: ['/a', '/b', DASH, '/d'] },
    { name: 'a workspace without a tab is in the row', recent: [], opts: { current: '/a', tabs: ['/a'] }, want: ['/a', DASH, '/b', '/d'] },
  ];
  for (const c of cases) assert.deepStrictEqual(u.scope(c.recent, items, { dash: DASH, ...c.opts }), c.want, c.name);
});

test('scope: needs you first keeps slot 1 and each part\'s recency', () => {
  const items = [ws('/a'), ws('/b', you), ws('/c'), ws('/d', yours), ws('/p', { parked: true, ...you })];
  const recent = ['/a', '/c', DASH, '/d', '/b'];
  assert.deepStrictEqual(u.scope(recent, items, { current: '/a', dash: DASH, order: 'recent' }), ['/a', '/c', DASH, '/d', '/b']);
  assert.deepStrictEqual(u.scope(recent, items, { current: '/a', dash: DASH, order: 'needs' }), ['/a', '/d', '/b', '/c', DASH]);
  assert.deepStrictEqual(u.scope(recent, items, { current: '/b', dash: DASH, order: 'needs' }), ['/b', '/d', '/a', '/c', DASH], 'the current one is not moved by needing you');
  assert.deepStrictEqual(u.scope(recent, items, { current: '/a', dash: DASH, order: 'nonsense' }), ['/a', '/c', DASH, '/d', '/b'], 'an unknown order is the most recent');
  assert.strictEqual(u.orderOf('needs'), 'needs');
  assert.strictEqual(u.orderOf(undefined), 'recent');
});

test('flip: a tap goes to the one shown before, whatever the order', () => {
  const items = [ws('/a'), ws('/b', you), ws('/c')];
  assert.strictEqual(u.flip(['/a', '/c', '/b'], items, { current: '/a', dash: DASH, order: 'needs' }), '/c');
  assert.strictEqual(u.flip(['/a'], [ws('/a')], { current: '/a' }), '');
});

test('digit: 1 to 9 select a tile that is there', () => {
  const cases = [['Digit1', 5, 0], ['Digit5', 5, 4], ['Digit6', 5, -1], ['Numpad3', 5, 2], ['9', 12, 8], ['Digit0', 12, -1], ['KeyA', 12, -1], ['', 3, -1], [null, 3, -1]];
  for (const [key, n, want] of cases) assert.strictEqual(u.digit(key, n), want, `${key} of ${n}`);
});

test('actOf: A runs only Resume, Continue, Send round and Pull, and only as the chip\'s own action', () => {
  const chip = (label, o = {}) => ({ action: { label, own: true, disabled: false, ...o } });
  const cases = [
    { name: 'resume', chip: chip('Resume'), primary: { id: 'resume' }, want: { id: 'resume', label: 'Resume' } },
    { name: 'continue', chip: chip('Continue'), primary: { id: 'stop-pending' }, want: { id: 'stop-pending', label: 'Continue' } },
    { name: 'send round', chip: chip('Send round 2 · 3 drafts'), primary: { id: 'send-round' }, want: { id: 'send-round', label: 'Send round 2 · 3 drafts' } },
    { name: 'pull', chip: chip('Pull'), primary: { id: 'pull' }, want: { id: 'pull', label: 'Pull' } },
    { name: 'a fresh session asks for its repos', chip: chip('Start new session…'), primary: { id: 'resume' }, want: null },
    { name: 'a review of a hand-off needs you there', chip: chip('Review hand-off'), primary: { id: 'answer-ask' }, want: null },
    { name: 'approve is not reversible', chip: chip('Approve: commit, push, draft PR'), primary: { id: 'approve' }, want: null },
    { name: 'merge is not reversible', chip: chip('Merge'), primary: { id: 'merge-run' }, want: null },
    { name: 'clean up asks first', chip: chip('Clean up…'), primary: { id: 'review-cleanup' }, want: null },
    { name: 'a disabled action', chip: chip('Resume', { disabled: true }), primary: { id: 'resume' }, want: null },
    { name: 'a disabled primary', chip: chip('Resume'), primary: { id: 'resume', disabled: 'no session' }, want: null },
    { name: 'an action that is not the step\'s own (an ask to open)', chip: chip('Resume', { own: false }), primary: { id: 'resume' }, want: null },
    { name: 'no action', chip: { action: null }, primary: { id: 'resume' }, want: null },
    { name: 'no primary', chip: chip('Resume'), primary: null, want: null },
    { name: 'no chip', chip: null, primary: { id: 'resume' }, want: null },
  ];
  for (const c of cases) assert.deepStrictEqual(u.actOf(c.chip, c.primary), c.want, c.name);
  assert.deepStrictEqual(u.ACTIONS, ['resume', 'stop-pending', 'send-round', 'pull']);
});

test('needsYou is the one bucketing: an ask or a step of yours, never a stopped agent', () => {
  const stopped = { step: { actor: 'none', tone: 'fail' }, asks: [] };
  assert.deepStrictEqual([you, yours, stopped, { step: { actor: 'agent', tone: 'work' } }, null].map(u.needsYou), [true, true, false, false, false]);
  assert.deepStrictEqual(u.scope([], [ws('/a'), ws('/s', stopped), ws('/y', you)], { current: '/a', order: 'needs' }), ['/a', '/y', '/s']);
});

test('afterClose: closing the workspace shown goes to the one shown before it, else Home (AX-01)', () => {
  const D = '#dashboard', w = (path, over = {}) => ({ path, ...over });
  for (const [why, recent, items, want] of [
    ['the one shown before', ['/a', '/b', D], [w('/a'), w('/b')], '/b'],
    ['Home, shown before it', ['/a', D, '/b'], [w('/a'), w('/b')], D],
    ['past a hidden one', ['/a', '/h', '/b'], [w('/a'), w('/h', { hidden: true }), w('/b')], '/b'],
    ['past a parked one', ['/a', '/p', '/b'], [w('/a'), w('/p', { parked: true }), w('/b')], '/b'],
    ['Home when there is no other', ['/a'], [w('/a')], D],
    ['the one closed is hidden by now', ['/a', '/b'], [w('/a', { hidden: true }), w('/b')], '/b'],
  ]) assert.strictEqual(u.afterClose(recent, items, '/a', D), want, why);
});
