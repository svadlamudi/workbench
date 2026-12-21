// Tests for web/orderutil.js, the pure helpers of the lists the user reorders. Run with: node --test test/
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const o = require('../web/orderutil.js');

test('a stored order keeps each id once, strings only', () => {
  assert.deepStrictEqual(o.clean(['a', 'b', 'a', 3, '', null, 'c']), ['a', 'b', 'c']);
  assert.deepStrictEqual(o.clean('abc'), []);
  assert.deepStrictEqual(o.clean(null), []);
});

test('merge: the kept order first, new ids last in the list\'s own order, removed ones left out', () => {
  assert.deepStrictEqual(o.merge(['c', 'a'], ['a', 'b', 'c']), ['c', 'a', 'b']);
  assert.deepStrictEqual(o.merge(['c', 'gone', 'a'], ['a', 'c']), ['c', 'a']);
  assert.deepStrictEqual(o.merge([], ['a', 'b']), ['a', 'b']);
  assert.deepStrictEqual(o.merge(null, ['a', 'b']), ['a', 'b']);
  assert.deepStrictEqual(o.merge(['b', 'a'], ['a', 'b', 'x', 'y']), ['b', 'a', 'x', 'y']);
});

test('merge: an id kept twice or listed twice shows once', () => {
  assert.deepStrictEqual(o.merge(['b', 'b', 'a', 'b'], ['a', 'b']), ['b', 'a']);
  assert.deepStrictEqual(o.merge(['b'], ['a', 'a', 'b', 'b', 'c']), ['b', 'a', 'c']);
});

test('moved puts an id before another, or last', () => {
  assert.deepStrictEqual(o.moved(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b']);
  assert.deepStrictEqual(o.moved(['a', 'b', 'c'], 'a', null), ['b', 'c', 'a']);
  assert.deepStrictEqual(o.moved(['a', 'b', 'c'], 'a', 'c'), ['b', 'a', 'c']);
  assert.deepStrictEqual(o.moved(['a', 'b', 'c'], 'a', 'nowhere'), ['b', 'c', 'a']);
  assert.deepStrictEqual(o.moved(['a', 'b', 'c'], 'b', 'b'), ['a', 'b', 'c']);
  assert.deepStrictEqual(o.moved(['a', 'b'], 'x', 'a'), ['a', 'b']);
});

test('stepped moves one place and stays at an end', () => {
  assert.deepStrictEqual(o.stepped(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepStrictEqual(o.stepped(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b']);
  assert.deepStrictEqual(o.stepped(['a', 'b', 'c'], 'a', -1), ['a', 'b', 'c']);
  assert.deepStrictEqual(o.stepped(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c']);
  assert.deepStrictEqual([o.canStep(['a', 'b'], 'a', -1), o.canStep(['a', 'b'], 'a', 1), o.canStep(['a', 'b'], 'x', 1)], [false, true, false]);
});

test('resave: ids the list does not show now keep their places', () => {
  assert.deepStrictEqual(o.resave(['a', 'away', 'b', 'c'], ['c', 'a', 'b']), ['c', 'away', 'a', 'b']);
  assert.deepStrictEqual(o.resave([], ['b', 'a']), ['b', 'a']);
  assert.deepStrictEqual(o.resave(['a'], ['b', 'a', 'new']), ['b', 'a', 'new']);
  assert.deepStrictEqual(o.merge(o.resave(['a', 'away', 'b'], ['b', 'a']), ['a', 'b', 'away']), ['b', 'away', 'a']);
  assert.strictEqual(o.resave(Array.from({ length: 500 }, (_, i) => 'x' + i), ['a']).length, 200);
});

test('arranged: entries trade places only inside their group, separators stay', () => {
  const idOf = e => (e === '-' ? '' : e.id), isSep = e => e === '-';
  const menu = [{ id: 'open' }, { id: 'rename' }, '-', { id: 'park' }, { id: 'close' }];
  assert.deepStrictEqual(o.arranged(menu, ['close', 'rename', 'open'], idOf, isSep).map(e => (e === '-' ? '-' : e.id)), ['rename', 'open', '-', 'close', 'park']);
  assert.deepStrictEqual(o.arranged(menu, [], idOf, isSep), menu);
  const mixed = [{ id: 'a' }, { label: 'no id' }, { id: 'b' }];
  assert.deepStrictEqual(o.arranged(mixed, ['b', 'a'], e => e.id || '').map(e => e.id || 'x'), ['b', 'x', 'a']);
});

test('a press becomes a drag after 4px', () => {
  assert.strictEqual(o.started(10, 10, 12, 12), false);
  assert.strictEqual(o.started(10, 10, 14, 10), true);
  assert.strictEqual(o.started(10, 10, 10, 5), true);
});

test('insertAt, within and lineAt along a column and a row', () => {
  const col = [{ left: 0, top: 0, right: 30, bottom: 30 }, { left: 0, top: 36, right: 30, bottom: 66 }, { left: 0, top: 72, right: 30, bottom: 102 }];
  assert.deepStrictEqual([o.insertAt(col, 5, 5, 'y'), o.insertAt(col, 5, 20, 'y'), o.insertAt(col, 5, 60, 'y'), o.insertAt(col, 5, 500, 'y')], [0, 1, 2, 3]);
  assert.deepStrictEqual([o.within(col, 15, 110, 'y'), o.within(col, 15, 120, 'y'), o.within(col, 45, 50, 'y'), o.within(col, 36, 50, 'y')], [true, false, false, true]);
  assert.deepStrictEqual(o.lineAt(col, 1, 'y'), { left: 0, top: 32, width: 30, height: 2 });
  assert.deepStrictEqual(o.lineAt(col, 0, 'y'), { left: 0, top: -3, width: 30, height: 2 });
  assert.deepStrictEqual(o.lineAt(col, 3, 'y'), { left: 0, top: 103, width: 30, height: 2 });
  const row = [{ left: 0, top: 0, right: 50, bottom: 20 }, { left: 60, top: 0, right: 100, bottom: 20 }];
  assert.deepStrictEqual([o.insertAt(row, 10, 5, 'x'), o.insertAt(row, 40, 5, 'x'), o.insertAt(row, 90, 5, 'x')], [0, 1, 2]);
  assert.deepStrictEqual(o.lineAt(row, 1, 'x'), { left: 54, top: 0, width: 2, height: 20 });
  assert.strictEqual(o.lineAt([], 0, 'x'), null);
  assert.strictEqual(o.within([], 0, 0, 'x'), false);
});

test('Alt+arrows step, any other chord does not', () => {
  assert.deepStrictEqual(['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'a'].map(key => o.keyStep({ key, altKey: true })), [-1, -1, 1, 1, 0]);
  assert.strictEqual(o.keyStep({ key: 'ArrowUp' }), 0);
  assert.strictEqual(o.keyStep({ key: 'ArrowUp', altKey: true, metaKey: true }), 0);
});

test('each list has its own pref key', () => {
  assert.strictEqual(o.keyOf('strip.right'), 'ui.order.strip.right');
  assert.deepStrictEqual([o.isKey('ui.order.views'), o.isKey('ui.order.'), o.isKey('ui.railOrder')], [true, false, false]);
});
