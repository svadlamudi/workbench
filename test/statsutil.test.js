// Tests for web/statsutil.js: a tile against the period before, the axis under its bars, the list behind a bar.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/statsutil.js');

const tile = (over = {}) => ({ id: 'shipped', label: 'Shipped', value: 6, cover: 'full', prev: 3, prevCover: 'full', delta: 3, buckets: [], ...over });

test('against names the period before and never says one number twice', () => {
  const cases = [
    [tile(), 'week', { dir: 'up', text: '3 from 3 the week before' }],
    [tile({ value: 1, prev: 4, delta: -3 }), 'day', { dir: 'down', text: '3 from 4 the day before' }],
    [tile({ value: 7, prev: 1, delta: 6 }), 'week', { dir: 'up', text: '6 from 1 the week before' }, 'Z5-24: the change, then where it came from'],
    [tile({ value: 3, prev: 3, delta: 0 }), 'month', { dir: 'same', text: 'the same as the 30 days before' }],
    [tile({ prevCover: 'part', delta: null }), 'week', { dir: '', text: 'at least 3 the week before' }],
    [tile({ prev: null, prevCover: 'none', delta: null }), 'week', { dir: '', text: 'the week before is not recorded' }],
    [tile({ prev: 0, prevCover: 'part', delta: null }), 'week', { dir: '', text: 'the week before is only partly recorded' }],
  ];
  for (const [t, per, want] of cases) assert.deepStrictEqual(u.against(t, per), want, want.text);
});

test('axis names both ends and the unit of a bar', () => {
  const short = d => d.slice(5);
  assert.deepStrictEqual(u.axis([{ from: '2026-10-01', to: '2026-10-07' }, { from: '2026-10-08', to: '2026-10-14' }], 'week', short), { from: '10-01', to: 'this week', unit: 'a bar per week' });
  assert.deepStrictEqual(u.axis([{ from: '2026-10-01', to: '2026-10-30' }], 'month', short), { from: '10-01', to: 'these 30 days', unit: 'a bar per 30 days' });
  assert.deepStrictEqual(u.axis([], 'day', short), { from: '', to: '', unit: '' });
});

test('behind lists what a bar counts, or says why it cannot', () => {
  const span = b => `${b.from}..${b.to}`;
  const t = tile({ buckets: [
    { from: 'a', to: 'b', value: null, cover: 'none', keys: [] }, { from: 'c', to: 'd', value: 0, cover: 'full', keys: [] },
    { from: 'e', to: 'f', value: 2, cover: 'full', keys: [] }, { from: 'g', to: 'h', value: 3, cover: 'part', keys: ['PROJ-1', 'nt-notes', 'PROJ-1'] },
  ] });
  assert.deepStrictEqual(u.behind(t, -1, span), { index: 3, title: 'Shipped · g..h', count: 'at least 3', keys: ['PROJ-1', 'nt-notes'], note: '' });
  assert.deepStrictEqual([0, 1, 2].map(i => u.behind(t, i, span).note), ['The history does not reach this far back.', 'Nothing in this period.', 'The history keeps the count of these, not their names.']);
  assert.strictEqual(u.behind(tile(), 0, span), null);
  assert.deepStrictEqual(['PROJ-12', 'nt-write-notes', 'api#41', 'acme/api#41'].map(u.isTicket), [true, true, false, false]);
});

test('isEmpty: a history with nothing shipped, merged or reviewed on any day', () => {
  const cases = [
    [{ days: [] }, true],
    [null, true],
    [{ days: [{ day: '2026-12-01', shipped: 0, merged: 0, reviews: 0 }, { day: '2026-12-02', shipped: null }] }, true],
    [{ days: [{ day: '2026-12-01', shipped: 1 }] }, false],
    [{ days: [{ day: '2026-12-01', shipped: 0, merged: 2 }] }, false],
  ];
  for (const [h, want] of cases) assert.strictEqual(u.isEmpty(h), want, JSON.stringify(h));
});
