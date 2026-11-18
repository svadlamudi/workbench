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
