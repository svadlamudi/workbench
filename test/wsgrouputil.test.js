// Tests for web/wsgrouputil.js, the workspace groups the strip and the overview's Tree share.
const test = require('node:test');
const assert = require('node:assert');
const g = require('../web/wsgrouputil.js');

const paths = gs => gs.map(x => [x.id, ...x.paths]);

test('clean keeps sane groups and a path in its first group only', () => {
  const gs = g.clean([
    { id: 'w1', name: '  Billing  team ', color: 'blue', paths: ['/a', '/b', 'rel', '/a'] },
    { id: 'w1', name: 'dup id', paths: ['/c'] },
    { id: 'bad', name: 'bad id', paths: ['/d'] },
    { id: 'w2', name: '', color: 'nope', collapsed: 1, paths: ['/b', '/e'] },
    null,
  ]);
  assert.deepStrictEqual(gs, [
    { id: 'w1', name: 'Billing team', color: 'blue', collapsed: false, paths: ['/a', '/b'] },
    { id: 'w2', name: 'Group', color: 'grey', collapsed: true, paths: ['/e'] },
  ]);
  assert.deepStrictEqual(g.clean('junk'), []);
});

test('create takes its paths from other groups and names and colours itself', () => {
  const one = g.create([], {}, ['/a', '/b']);
  assert.strictEqual(one.id, 'w1');
  assert.deepStrictEqual(one.groups[0], { id: 'w1', name: 'Group', color: 'blue', collapsed: false, paths: ['/a', '/b'] });
  const two = g.create(one.groups, { name: 'Infra', color: 'green' }, ['/b']);
  assert.strictEqual(two.id, 'w2');
  assert.deepStrictEqual(paths(two.groups), [['w1', '/a'], ['w2', '/b']]);
  assert.strictEqual(g.nextName(two.groups), 'Group 2');
  assert.strictEqual(g.nextColor(two.groups), 'red');
  assert.deepStrictEqual(paths(one.groups), [['w1', '/a', '/b']], 'the input stays as it was');
});

test('assign moves paths into a group, before a path or last; unassign and remove keep the rest', () => {
  let gs = g.create([], { name: 'A' }, ['/a', '/b']).groups;
  gs = g.create(gs, { name: 'B' }, ['/c']).groups;
  gs = g.assign(gs, 'w2', ['/a'], '/c');
  assert.deepStrictEqual(paths(gs), [['w1', '/b'], ['w2', '/a', '/c']]);
  assert.deepStrictEqual(paths(g.assign(gs, 'w9', ['/b'])), paths(gs), 'an unknown group changes nothing');
  gs = g.unassign(gs, ['/b']);
  assert.deepStrictEqual(paths(gs), [['w1'], ['w2', '/a', '/c']], 'an emptied group stays');
  assert.deepStrictEqual(paths(g.remove(gs, 'w1')), [['w2', '/a', '/c']]);
  assert.strictEqual(g.groupOf(gs, '/c').id, 'w2');
  assert.strictEqual(g.groupOf(gs, '/z'), null);
});

test('rename, recolour, collapse and move change one group', () => {
  let gs = g.create(g.create([], { name: 'A' }).groups, { name: 'B' }).groups;
  gs = g.rename(gs, 'w1', '  Alpha ');
  gs = g.rename(gs, 'w2', '   ');
  gs = g.recolor(gs, 'w1', 'pink');
  gs = g.recolor(gs, 'w2', 'nope');
  gs = g.setCollapsed(gs, 'w2', true);
  assert.deepStrictEqual(gs.map(x => [x.name, x.color, x.collapsed]), [['Alpha', 'pink', false], ['B', 'red', true]]);
  assert.deepStrictEqual(g.move(gs, 'w2', 0).map(x => x.id), ['w2', 'w1']);
  assert.deepStrictEqual(g.move(gs, 'w1', 9).map(x => x.id), ['w2', 'w1']);
});

test('together puts a group\'s tabs where its first one is, in the group\'s order', () => {
  const gs = g.create([], {}, ['/c', '/a']).groups;
  const tabs = ['/x', '/a', '/y', '/c', '/z'].map(path => ({ path }));
  assert.deepStrictEqual(g.together(tabs, gs).map(t => t.path), ['/x', '/c', '/a', '/y', '/z']);
});

test('order follows the strip within a group, leaving its tabless workspaces in place', () => {
  const gs = g.create([], {}, ['/a', '/n', '/b']).groups;
  assert.deepStrictEqual(g.order(gs, ['/b', '/x', '/a'])[0].paths, ['/b', '/n', '/a']);
});

test('layout puts a chip before each group\'s tabs and hides a collapsed group\'s but the shown one', () => {
  let gs = g.create([], { name: 'G' }, ['/a', '/b']).groups;
  gs = g.setCollapsed(gs, 'w1', true);
  const items = g.layout(['/x', '/a', '/b', '/y'], gs, '/b');
  assert.deepStrictEqual(items.map(it => (it.chip ? `chip:${it.chip.id}:${it.paths.join(',')}` : `${it.path}${it.hidden ? ' hidden' : ''}${it.last ? ' last' : ''}`)),
    ['/x', 'chip:w1:/a,/b', '/a hidden', '/b last', '/y']);
});
