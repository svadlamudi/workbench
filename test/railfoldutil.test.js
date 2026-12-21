// Tests for web/railfoldutil.js: the avatars a folded rail section keeps, its tile's dots, and which sections fold in the room the rail has.
const test = require('node:test');
const assert = require('node:assert');
const f = require('../web/railfoldutil.js');

const entry = (path, tone, since = '', asks = 0) => ({ path, tone, since, asks });
const paths = list => list.map(e => e.path);

test('lead is the open one, else one that needs you, else the most recently used, else one at work, else the latest to move', () => {
  const idle = [entry('a', 'idle', '2026-01-01T10:00:00Z'), entry('b', 'idle', '2026-01-03T10:00:00Z'), entry('c', 'done', '2026-01-02T10:00:00Z')];
  const rows = [
    // [entries, sel, used, want]
    [idle, '', [], 'b'],
    [idle, '', ['a', 'c'], 'a'],
    [[...idle, entry('w', 'work')], '', ['a'], 'a'],
    [[...idle, entry('w', 'work')], '', [], 'w'],
    [[...idle, entry('w', 'work')], 'c', [], 'c'],
    [[...idle, entry('w', 'work'), entry('y', 'you', '', 1)], '', ['y', 'w'], 'y'],
    [[entry('y1', 'you'), entry('y2', 'you')], 'y2', [], 'y2'],
    [[entry('x', 'idle'), entry('z', 'idle')], '', [], 'x'],
  ];
  for (const [entries, sel, used, want] of rows) assert.strictEqual(f.lead(entries, sel, used).path, want, JSON.stringify([sel, used]));
  assert.strictEqual(f.lead([]), null);
});

test('a section of one never folds; the others hide all but the lead', () => {
  const one = [entry('a', 'idle')];
  assert.strictEqual(f.foldable(one), false);
  assert.deepStrictEqual(f.split(one, 'dots'), { shown: one, hidden: [] });
  const s = f.split([entry('a', 'idle'), entry('b', 'you'), entry('c', 'work')], 'dots');
  assert.deepStrictEqual([paths(s.shown), paths(s.hidden)], [['b'], ['a', 'c']]);
  for (const how of ['count', 'pill', 'nonsense']) assert.deepStrictEqual(paths(f.split([entry('a', 'idle'), entry('b', 'work')], how).shown), ['b']);
});

test('idle keeps every active one and the selected one, and folds the idle and done', () => {
  const all = [entry('a', 'idle'), entry('b', 'you'), entry('c', 'work'), entry('d', 'done'), entry('e', 'fail'), entry('g', 'wait'), entry('h', 'idle')];
  const s = f.split(all, 'idle', 'h');
  assert.deepStrictEqual([paths(s.shown), paths(s.hidden)], [['b', 'c', 'e', 'g', 'h'], ['a', 'd']]);
  const quiet = f.split([entry('a', 'idle', '2026-01-01T00:00:00Z'), entry('b', 'done', '2026-01-02T00:00:00Z')], 'idle');
  assert.deepStrictEqual([paths(quiet.shown), paths(quiet.hidden)], [['b'], ['a']]);
});

test('dots are one per hidden workspace in its tone, in the section order up to six', () => {
  assert.deepStrictEqual(f.dots([entry('a', 'idle'), entry('b', 'work'), entry('c', 'you')]), ['you', 'work', 'idle']);
  assert.deepStrictEqual(f.dots([]), []);
  assert.deepStrictEqual(f.dots([entry('a', 'odd')]), ['idle']);
});

test('past six dots the ones that matter most stay: you, failed, working, blocked, done, idle', () => {
  const hidden = [...Array(5).fill(0).map((_, i) => entry('i' + i, 'idle')), entry('d', 'done'), entry('b', 'wait'), entry('w', 'work'), entry('x', 'fail'), entry('y', 'you')];
  assert.deepStrictEqual(f.dots(hidden), ['you', 'fail', 'work', 'wait', 'done', 'idle']);
  assert.strictEqual(f.dots(Array(20).fill(0).map((_, i) => entry('i' + i, 'idle'))).length, f.MAX_DOTS);
  assert.deepStrictEqual(f.dots(Array(9).fill(0).map((_, i) => entry('y' + i, i < 7 ? 'you' : 'fail'))), Array(6).fill('you'));
});

test('the full count is in the tile label only', () => {
  const hidden = [entry('a', 'you', '', 2), entry('b', 'you'), ...Array(7).fill(0).map((_, i) => entry('i' + i, 'idle'))];
  assert.strictEqual(f.title(hidden, 'No epic'), '9 more in No epic');
  assert.strictEqual(f.title(hidden.slice(2), 'No epic', 'idle'), '7 idle in No epic');
  assert.strictEqual(f.label(hidden, 'No epic'), '9 more in No epic, 3 need you. Click to unfold');
  assert.strictEqual(f.label(hidden.slice(2), 'Other'), '7 more in Other. Click to unfold');
  assert.strictEqual(f.asks(hidden), 3);
});

test("a section's label sums it up: its name, its workspaces, how many need you", () => {
  const cases = [
    // [entries, name, summary]
    [[entry('a', 'you'), entry('b', 'you', '', 3), entry('c', 'work'), entry('d', 'idle')], 'No epic', 'No epic · 4 workspaces · 2 need you'],
    [[entry('a', 'you')], 'KEY-1 · Exports', 'KEY-1 · Exports · 1 workspace · 1 needs you'],
    [[entry('a', 'idle'), entry('b', 'done')], 'Other', 'Other · 2 workspaces'],
    [[], 'Reviews', 'Reviews · 0 workspaces'],
  ];
  for (const [entries, name, want] of cases) assert.strictEqual(f.summary(entries, name), want, name);
});

const sec = (id, tones, keep = '', since = '2026-01-01T00:00:00Z') => ({ id, keep, entries: tones.map((tone, i) => ({ path: `${id}/${i}`, tone, since })) });
const idle = n => Array(n).fill('idle');

test('pick chooses the open one, then who needs you, then the most recently used, then who works, then the latest to move, and draws them in the section\'s order', () => {
  const entries = [
    { path: 'old', tone: 'idle', since: '2026-01-01T00:00:00Z' },
    { path: 'new', tone: 'done', since: '2026-03-01T00:00:00Z' },
    { path: 'work', tone: 'work', since: '2026-01-02T00:00:00Z' },
    { path: 'sel', tone: 'idle', since: '2026-01-03T00:00:00Z' },
    { path: 'you1', tone: 'you', since: '2026-01-04T00:00:00Z' },
    { path: 'you2', tone: 'you', since: '2026-01-05T00:00:00Z' },
  ];
  const rows = [
    // [n, sel, used, want]
    [6, '', [], ['old', 'new', 'work', 'sel', 'you1', 'you2']],
    [3, '', [], ['work', 'you1', 'you2']],
    [3, 'sel', [], ['sel', 'you1', 'you2']],
    [3, '', ['old', 'sel'], ['old', 'you1', 'you2']],
    [3, 'old', ['you1', 'work', 'you2'], ['old', 'you1', 'you2']],
    [4, '', ['new', 'old'], ['old', 'new', 'you1', 'you2']],
    [1, 'old', ['you1'], ['old']],
    [2, '', ['sel', 'old'], ['you1', 'you2']],
    [0, 'sel', [], []],
  ];
  for (const [n, sel, used, want] of rows) assert.deepEqual(f.pick(entries, n, sel, used).map(e => e.path), want, JSON.stringify([n, sel, used]));
  assert.deepEqual(f.dots(f.split(entries, 'dots', 'sel', 3).hidden), ['work', 'done', 'idle']);
});

test('a folded face is a slice of its section: switching between two it shows moves nothing, a hidden one comes in at its own place', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map(p => entry(p, 'idle', '2026-01-01T00:00:00Z'));
  const face = (entries, sel, used) => f.pick(entries, 3, sel, used).map(e => e.path);
  const cases = [
    // [what, got, want]
    ['on a, then b', [face(five, 'a', ['a', 'b', 'c']), face(five, 'b', ['b', 'a', 'c'])], [['a', 'b', 'c'], ['a', 'b', 'c']]],
    ['opening hidden d drops c, the least recently used', face(five, 'd', ['d', 'a', 'b', 'c']), ['a', 'b', 'd']],
    ['opening hidden e, never used', face(five, 'e', ['c', 'b', 'a']), ['b', 'c', 'e']],
    ['hidden e turns to you: c, the least recently used that does not ask, goes; a, open, stays',
      face(five.map(e => (e.path === 'e' ? entry('e', 'you', '', 1) : e)), 'a', ['a', 'b', 'c']), ['a', 'b', 'e']],
    ['three at work: the open one and the one just left both show',
      face([entry('w1', 'work'), entry('w2', 'work'), entry('w3', 'work'), entry('A', 'idle'), entry('B', 'idle')], 'A', ['A', 'B']), ['w1', 'A', 'B']],
  ];
  for (const [what, got, want] of cases) assert.deepEqual(got, want, what);
  const order = five.map(e => e.path), slice = got => got.every((p, i) => i === 0 || order.indexOf(got[i - 1]) < order.indexOf(p));
  const perms = list => (list.length < 2 ? [list] : list.flatMap((x, i) => perms([...list.slice(0, i), ...list.slice(i + 1)]).map(r => [x, ...r])));
  for (const used of perms(['a', 'b', 'c', 'd', 'e'])) for (const n of [1, 2, 3, 4]) assert.ok(slice(face(five, used[0], used).slice(0, n)) && slice(f.pick(five, n, '', used).map(e => e.path)), JSON.stringify([n, used]));
  const parts = f.split(five, 'dots', 'e', 3, ['c', 'b', 'a']);
  assert.deepEqual([paths(parts.shown), paths(parts.hidden)], [['b', 'c', 'e'], ['a', 'd']]);
  for (const how of ['dots', 'count', 'pill', 'idle']) for (const n of [1, 2, 3]) for (const sel of ['a', 'b', 'c', 'd', 'e']) {
    assert.ok(paths(f.split(five, how, sel, n, ['c', 'b', 'a']).shown).includes(sel), JSON.stringify([how, n, sel]));
  }
});

test('a folded section shows 3 unless set, 1 to 5, and one no larger than that never folds', () => {
  assert.deepEqual([undefined, '', '2', 0, 9, 'x', 4.4].map(f.show), [3, 3, 2, 1, 5, 3, 4]);
  assert.deepEqual([f.foldable(idle(3), 3), f.foldable(idle(4), 3), f.foldable(idle(1), 1)], [false, true, false]);
  const three = f.split(idle(3).map((tone, i) => ({ path: 'p' + i, tone })), 'dots', '', 3);
  assert.deepEqual([three.shown.length, three.hidden.length], [3, 0]);
});

test('a section counts at its real height, open or folded', () => {
  const eight = sec('a', idle(8)).entries;
  assert.equal(f.height(eight, false), 8 * 40 + 7 * 10);
  assert.equal(f.height(eight, true, { show: 3 }), 3 * 40 + 2 * 10 + 10 + 40, 'three avatars and the tile of the dots, an avatar\'s size');
  assert.equal(f.height(eight, true, { show: 1, how: 'count' }), 40 + 10 + 40);
  assert.equal(f.height(eight, true, { show: 5, how: 'dots' }), 5 * 40 + 4 * 10 + 10 + 40, 'the tile is one size, however many it hides');
  assert.equal(f.height(eight, true, { show: 1, how: 'pill' }), 40 + 10 + 20);
  assert.equal(f.height(eight, false, { labels: 'two' }) - f.height(eight, false), 34);
});

test('nothing folds while every section fits open', () => {
  const secs = [sec('a', idle(6)), sec('b', idle(5)), sec('c', idle(4))];
  const open = 15 * 40 + 12 * 10 + 2 * f.SECTION_GAP;
  assert.deepEqual([...f.folds(secs, open)], []);
  assert.deepEqual([...f.folds(secs, 2000)], []);
  assert.equal(f.folds(secs, open - 1).size, 1);
});

test('short of room the least relevant sections fold first, and only as many as it takes', () => {
  const secs = [sec('idle-old', idle(6), '', '2026-01-01T00:00:00Z'), sec('you', ['idle', 'you', 'idle', 'idle', 'idle', 'idle']), sec('work', ['work', ...idle(5)]), sec('idle-new', idle(6), '', '2026-02-01T00:00:00Z')];
  const open = 24 * 40 + 20 * 10 + 3 * f.SECTION_GAP, saved = f.height(secs[0].entries, false) - f.height(secs[0].entries, true);
  assert.deepEqual([...f.folds(secs, open - 1)], ['idle-old']);
  assert.deepEqual([...f.folds(secs, open - saved - 1)].sort(), ['idle-new', 'idle-old']);
  assert.deepEqual([...f.folds(secs, open - 2 * saved - 1)].sort(), ['idle-new', 'idle-old', 'work']);
  assert.deepEqual([...f.folds(secs, 10)].sort(), ['idle-new', 'idle-old', 'work', 'you']);
  const alike = [sec('top', idle(6)), sec('low', idle(6))];
  assert.deepEqual([...f.folds(alike, 500)], ['low'], 'of two alike the lower one folds');
});

test('a section folded or opened by hand keeps that choice, whatever the room', () => {
  const secs = [sec('shut', idle(6), 'shut'), sec('open', idle(6), 'open'), sec('auto', idle(6))];
  assert.deepEqual([...f.folds(secs, 5000)], ['shut']);
  assert.deepEqual([...f.folds(secs, 10)].sort(), ['auto', 'shut']);
  assert.deepEqual([...f.folds([sec('few', idle(3), 'shut'), sec('one', idle(1))], 5000)], [], 'nothing to hide, nothing folds');
  assert.deepEqual([...f.folds([sec('few', idle(3), 'shut')], 10, { show: 2 })], ['few']);
});

test('short of room with all folded, the folded keep fewer avatars, and the room left goes back to the most relevant', () => {
  const secs = [sec('a', idle(8)), sec('b', ['work', ...idle(7)]), sec('c', idle(8))];
  const at = (...ns) => ns.reduce((sum, n, i) => sum + f.height(secs[i].entries, true, { show: n }), 0) + 2 * f.SECTION_GAP;
  const shows = (room, show = 3) => { const p = f.plan(secs, room, { show }); return [secs.map(s => p.show.get(s.id) || 0), p.fits]; };
  assert.deepEqual(shows(at(3, 3, 3)), [[3, 3, 3], true]);
  assert.deepEqual(shows(at(3, 3, 3) - 1), [[2, 4, 2], true], 'r20fable-3: the working section takes the room back first, the two alike after it');
  assert.deepEqual(shows(at(2, 2, 2)), [[2, 2, 2], true]);
  assert.deepEqual(shows(at(2, 3, 2)), [[2, 3, 2], true]);
  assert.deepEqual(shows(at(1, 1, 1) - 1), [[1, 1, 1], false], 'never fewer than one: the rail scrolls');
  assert.deepEqual(shows(at(4, 5, 4), 5), [[4, 5, 4], true]);
  const drawn = f.plan([{ ...secs[0], open: 300, shut: 90 }, { ...secs[1], open: 300, shut: 90 }], 300 + 90 + f.SECTION_GAP);
  assert.deepEqual([...drawn.folded], ['a'], 'heights as drawn count before the reckoned ones');
  const by = f.plan([{ ...secs[0], open: 300, shutAt: n => n * 40 + 20 }], 110);
  assert.deepEqual([by.show.get('a'), by.fits], [2, true]);
});

test('once the rest fit, a folded section that still fits open is opened again', () => {
  const secs = [sec('big', ['you', ...idle(11)]), sec('small', idle(5)), sec('mid', ['work', ...idle(7)])];
  const h = (i, folded) => f.height(secs[i].entries, folded), gaps = 2 * f.SECTION_GAP;
  const room = h(0, true) + h(1, false) + h(2, true) + gaps;
  assert.deepEqual([...f.folds(secs, room)].sort(), ['big', 'mid'], 'small folded first, and opens again once the larger ones are folded');
  assert.deepEqual([...f.folds(secs, room - 1)].sort(), ['big', 'mid', 'small']);
});

test('a fold hides only what does not fit: at 800, 900 and 1440 tall the left-over room is less than one avatar slot', () => {
  const room = tall => tall - 254; // the rail's scroller at a window that tall, less its padding (800: 546)
  const mixed = (id, n, keep = '', tones = []) => ({ id, keep, entries: Array.from({ length: n }, (_, i) => ({ path: `${id}/${i}`, tone: tones[i] || 'idle', since: '' })) });
  const rows = [
    // [window height, sections, want {id: avatars shown} for the folded ones]
    [800, [mixed('ungrouped', 10), mixed('quiet', 3, 'open'), mixed('parked', 4, 'shut')], { ungrouped: 4, parked: 1 }],
    [900, [mixed('ungrouped', 10), mixed('quiet', 3, 'open'), mixed('parked', 4, 'shut')], { ungrouped: 5, parked: 2 }],
    [1440, [mixed('ungrouped', 20), mixed('asks', 8, '', ['you']), mixed('idle', 6), mixed('parked', 4, 'shut')], { ungrouped: 5, parked: 2 }],
  ];
  for (const [tall, sections, want] of rows) {
    const p = f.plan(sections, room(tall), { show: 3 });
    assert.deepStrictEqual(Object.fromEntries(p.show), want, `${tall}px`);
    const used = sections.reduce((sum, s) => sum + f.height(s.entries, p.show.has(s.id), { show: p.show.get(s.id) }), 0) + (sections.length - 1) * f.SECTION_GAP;
    const autoFolded = sections.some(s => !s.keep && p.show.has(s.id));
    assert.ok(p.fits && used <= room(tall), `${tall}px: fits`);
    if (autoFolded) assert.ok(room(tall) - used < 50, `${tall}px: ${room(tall) - used}px left over while a section is folded`);
  }
});

test('r20fable-3: short of room, a quiet section folded by default keeps one avatar while one that needs you still hides any', () => {
  const mixed = (id, tones, keep = '') => ({ id, keep, entries: tones.map((tone, i) => ({ path: `${id}/${i}`, tone, since: '' })) });
  const you = n => Array(n).fill('you');
  const secs = () => [mixed('ungrouped', [...you(9), 'fail', 'wait']), mixed('quiet', ['idle', 'idle', 'idle', 'idle', 'idle'], 'shut')];
  const slot = f.height(['a', 'b'].map(p => ({ path: p, tone: 'idle' })), false) - f.height([{ path: 'a', tone: 'idle' }], false);
  for (const [label, room, want] of [
    ['room for 4 avatars and both tiles', f.height(secs()[0].entries, true, { show: 3 }) + f.height(secs()[1].entries, true, { show: 1 }) + f.SECTION_GAP, { ungrouped: 3, quiet: 1 }],
    ['one slot more: it goes to the one that needs you', f.height(secs()[0].entries, true, { show: 3 }) + f.height(secs()[1].entries, true, { show: 1 }) + f.SECTION_GAP + slot, { ungrouped: 4, quiet: 1 }],
    ['room for every one that needs you: that section opens, and the quiet one grows', f.height(secs()[0].entries, true, { show: 10 }) + f.height(secs()[1].entries, true, { show: 2 }) + f.SECTION_GAP, { quiet: 2 }],
  ]) assert.deepStrictEqual(Object.fromEntries(f.plan(secs(), room, { show: 3 }).show), want, label);
});

test('r17b: a resting section folds to its tile alone before a section that needs you hides one more', () => {
  const room = tall => tall - 254; // the rail's scroller at a window that tall, less its padding (620: 366)
  const mixed = (id, tones, keep = '', rest = false) => ({ id, keep, rest, entries: tones.map((tone, i) => ({ path: `${id}/${i}`, tone, since: '' })) });
  const nine = ['you', 'you', 'you', 'you', 'you', 'you', 'you', 'you', 'you', 'fail', 'wait', 'done', 'work'];
  const rail = rest => [mixed('billing', ['you', 'idle'], 'open'), mixed('ungrouped', nine), mixed('quiet', ['idle', 'idle', 'idle', 'idle', 'idle'], 'shut', rest)];
  for (const [label, tall, rest, want] of [
    ['1440x620, 9 need you: Quiet is its tile alone, Ungrouped keeps 3', 620, true, { ungrouped: 3, quiet: 0 }],
    ['1280x700, 9 need you: Quiet is its tile alone, Ungrouped keeps 4', 700, true, { ungrouped: 4, quiet: 0 }],
    ['a section folded by hand that is not resting keeps its lead', 620, false, { ungrouped: 2, quiet: 1 }],
  ]) {
    const p = f.plan(rail(rest), room(tall), { show: 3 });
    assert.deepStrictEqual(Object.fromEntries(p.show), want, label);
    assert.ok(p.fits, `${label}: fits`);
  }
  const p = f.plan([mixed('ungrouped', nine), mixed('quiet', ['idle', 'idle', 'idle', 'idle', 'idle'], 'shut', true)], 5000, { show: 3 });
  assert.deepStrictEqual(Object.fromEntries(p.show), { quiet: 3 }, 'with room, a resting section folded by default gets its avatars back, up to its setting');
  const parked = f.plan([mixed('ungrouped', nine), mixed('parked', ['you', 'idle', 'idle', 'idle', 'idle'], 'shut', true)], room(620), { show: 3 });
  assert.ok(parked.show.get('parked') >= 1, 'a parked section with one that needs you is not resting: it keeps its lead');
  const tile = f.split([{ path: 'a', tone: 'idle' }, { path: 'b', tone: 'idle' }], 'dots', '', 0);
  assert.deepStrictEqual([tile.shown.length, tile.hidden.length, f.height(tile.hidden, true, { show: 0 })], [0, 2, 40], 'at 0 a fold is its tile alone: no avatar, no gap above it');
});
