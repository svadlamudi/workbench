// Tests for web/dockutil.js, the dock layout's pure helpers. Run with: node --test test/
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const d = require('../web/dockutil.js');

const HOMES = { project: 'left', changes: 'left', find: 'left', ticket: 'right', qa: 'right', agent: 'bottom', terminal: 'bottom' };
const homeOf = id => HOMES[id];
const empty = () => d.clean(null);
const slotIn = (state, key, id) => d.slotOf(d.layoutFor(state, key), id, homeOf(id));

test('a stored layout keeps only panes docked in a real slot', () => {
  assert.deepStrictEqual(d.clean({ all: { agent: 'right', 'Bad Id': 'left', qa: 'top' }, own: { 'ws:/w/PROJ-12': { terminal: 'left' }, '': { qa: 'left' } } }),
    { all: { agent: 'right' }, own: { 'ws:/w/PROJ-12': { terminal: 'left' } } });
  for (const junk of [null, 'x', 3, [], { all: [], own: 'no' }]) assert.deepStrictEqual(d.clean(junk), { all: {}, own: {} }, JSON.stringify(junk));
});

test('a pane moves to another slot, and coming home it is no longer listed', () => {
  const moved = d.move(empty(), 'ws:/w/a', 'agent', 'right', homeOf);
  assert.deepStrictEqual(moved.all, { agent: 'right' });
  assert.strictEqual(slotIn(moved, 'ws:/w/a', 'agent'), 'right');
  assert.strictEqual(slotIn(moved, 'ws:/w/b', 'agent'), 'right', 'the layout is the same in every workspace');
  assert.strictEqual(slotIn(moved, 'ws:/w/a', 'terminal'), 'bottom', 'the others stay home');
  assert.deepStrictEqual(d.move(moved, 'ws:/w/a', 'agent', 'bottom', homeOf).all, {});
  assert.strictEqual(d.move(moved, 'ws:/w/a', 'agent', 'top', homeOf), moved, 'no such slot');
});

test('the sidebar\'s two views move each alone, to the same slot or apart', () => {
  const changes = d.move(empty(), 'k', 'changes', 'right', homeOf);
  assert.deepStrictEqual(changes.all, { changes: 'right' }, 'Changes right, Project stays on the left');
  assert.deepStrictEqual(['project', 'changes'].map(id => slotIn(changes, 'k', id)), ['left', 'right']);
  const project = d.move(empty(), 'k', 'project', 'bottom', homeOf);
  assert.deepStrictEqual(project.all, { project: 'bottom' }, 'and Project alone the other way round');
  const both = d.move(changes, 'k', 'project', 'right', homeOf);
  assert.deepStrictEqual(both.all, { changes: 'right', project: 'right' }, 'both in one slot');
  assert.deepStrictEqual(d.move(both, 'k', 'changes', 'left', homeOf).all, { project: 'right' }, 'Changes home again, Project still away');
  assert.strictEqual(['UNITS', 'unitOf', 'unitMembers'].filter(k => k in d).length, 0, 'no unit is left to move panes together');
});

test('a layout kept from when Files was one pane docks both views where it was, in every layout', () => {
  const stored = { all: { files: 'right', agent: 'left' }, own: { 'ws:/w/a': { files: 'bottom' }, 'ws:/w/b': { files: 'right', changes: 'bottom' }, 'ws:/w/c': { project: 'right', changes: 'right' } } };
  const s = d.clean(stored);
  assert.deepStrictEqual(s.all, { project: 'right', changes: 'right', agent: 'left' }, 'the shared one');
  assert.deepStrictEqual(s.own['ws:/w/a'], { project: 'bottom', changes: 'bottom' }, 'a workspace\'s own');
  assert.deepStrictEqual(s.own['ws:/w/b'], { project: 'right', changes: 'bottom' }, 'a view given a slot of its own keeps it');
  assert.deepStrictEqual(s.own['ws:/w/c'], { project: 'right', changes: 'right' }, 'the two moved together stay together');
  assert.deepStrictEqual(d.clean(s), s, 'cleaning again changes nothing');
  assert.deepStrictEqual(d.clean({ all: { files: 'top' } }).all, {}, 'no slot, nothing');
});

test('a workspace may keep a layout of its own, which the others do not follow', () => {
  const shared = d.move(empty(), 'ws:/w/a', 'terminal', 'right', homeOf);
  const own = d.setOwn(shared, 'ws:/w/a', true);
  assert.ok(d.hasOwn(own, 'ws:/w/a'));
  const here = d.move(own, 'ws:/w/a', 'agent', 'left', homeOf);
  assert.strictEqual(slotIn(here, 'ws:/w/a', 'agent'), 'left');
  assert.strictEqual(slotIn(here, 'ws:/w/b', 'agent'), 'bottom');
  assert.strictEqual(slotIn(here, 'ws:/w/a', 'terminal'), 'right', 'it started as the shared one');
  const back = d.setOwn(here, 'ws:/w/a', false);
  assert.strictEqual(slotIn(back, 'ws:/w/a', 'agent'), 'bottom');
  assert.strictEqual(d.setOwn(back, '', true), back, 'no workspace, no layout of its own');
});

test('Reset layout sends every pane home in the layout in use', () => {
  const own = d.move(d.setOwn(d.move(empty(), 'a', 'qa', 'bottom', homeOf), 'a', true), 'a', 'agent', 'left', homeOf);
  assert.ok(d.moved(own, 'a'));
  const reset = d.reset(own, 'a');
  assert.ok(!d.moved(reset, 'a'));
  assert.deepStrictEqual(reset.all, { qa: 'bottom' }, 'the shared layout is not this workspace\'s to reset');
  assert.deepStrictEqual(d.reset(own, 'b').all, {});
});

test('Move to offers the two other slots', () => {
  assert.deepStrictEqual(d.targets('bottom'), [{ slot: 'left', label: 'Left' }, { slot: 'right', label: 'Right' }]);
  assert.deepStrictEqual(d.targets('left').map(t => t.slot), ['right', 'bottom']);
});

test('a drop lands in the zone under the pointer, and a small move is a click', () => {
  const zones = d.zonesOf({ left: 40, top: 30, right: 1400, bottom: 980 });
  assert.deepStrictEqual(zones.map(z => z.slot), ['left', 'right', 'bottom']);
  assert.strictEqual(d.dropSlot(zones, 60, 500), 'left');
  assert.strictEqual(d.dropSlot(zones, 1390, 40), 'right');
  assert.strictEqual(d.dropSlot(zones, 700, 970), 'bottom');
  assert.strictEqual(d.dropSlot(zones, 700, 200), '', 'over the editor: nowhere');
  const sized = d.zonesOf({ left: 40, top: 30, right: 1400, bottom: 980 }, { left: 340, right: 0, bottom: 280 });
  const zone = slot => sized.find(z => z.slot === slot);
  assert.deepStrictEqual([zone('left').right, zone('bottom').left, zone('bottom').top], [380, 380, 700], 'an open slot gives its zone its own size');
  assert.strictEqual(zone('bottom').right, zone('right').left, 'the bottom zone runs between the side zones');
  assert.ok(d.zonesOf({ left: 0, top: 0, right: 1000, bottom: 800 }, { left: 900 })[0].right <= 400, 'a maximized slot does not take the whole region');
  assert.ok(!d.dragging(10, 10, 13, 12));
  assert.ok(d.dragging(10, 10, 17, 10));
});

test("a slot's tabs: home panes, then the panes moved in, in their order", () => {
  const home = { project: 'left', changes: 'left', find: 'left', agent: 'bottom', terminal: 'bottom', plan: 'right' };
  const homeOf = id => home[id];
  for (const [ids, slot, want] of [
    [['project', 'agent', 'changes', 'terminal'], 'bottom', ['agent', 'terminal', 'project', 'changes']],
    [['agent', 'terminal'], 'bottom', ['agent', 'terminal']],
    [['find', 'agent', 'project', 'terminal', 'changes'], 'bottom', ['agent', 'terminal', 'find', 'project', 'changes']],
    [['changes', 'plan', 'project'], 'right', ['plan', 'changes', 'project']],
    [[], 'left', []],
  ]) assert.deepStrictEqual(d.tabOrder(ids, slot, homeOf), want, ids.join(','));
});
