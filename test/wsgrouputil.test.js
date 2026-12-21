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

test('clean keeps a short label and a pin; setShort and setPinned change them', () => {
  const gs = g.clean([{ id: 'w1', name: 'Investigations', short: ' in vest. ', pinned: true, paths: ['/a'] }, { id: 'w2', name: 'Tickets', pinned: 'yes', paths: [] }]);
  assert.deepStrictEqual(gs.map(x => [x.short, x.pinned]), [['in vest.', true], [undefined, undefined]]);
  const pinned = g.setPinned(gs, 'w2', true);
  assert.deepStrictEqual(pinned.map(x => !!x.pinned), [true, true]);
  assert.deepStrictEqual(g.setPinned(pinned, 'w1', false).map(x => 'pinned' in x), [false, true]);
  assert.deepStrictEqual(g.setShort(gs, 'w2', 'tix').map(x => x.short), ['in vest.', 'tix']);
  assert.strictEqual('short' in g.setShort(gs, 'w1', '')[0], false);
  assert.strictEqual(gs[1].short, undefined);
});

// ---- the avatars' labels

const labelsOf = (...keys) => [...g.avatarLabels(keys.map(k => (typeof k === 'string' ? { path: '/ws/' + k, key: k } : k))).values()];

test('avatarLabels show a ticket\'s, a stack\'s and a review\'s number, at most its last 4 digits', () => {
  assert.deepStrictEqual(labelsOf('PROJ-77', 'PROJ-1104', 'PROJ-12-stack', 'review-proj-1023', 'PROJ-123456'), ['77', '1104', '12', '1023', '3456']);
});

test('avatarLabels give worded items two letters that mean something, never a made-up suffix', () => {
  assert.deepStrictEqual(labelsOf('nt-qa-on-staging', 'nt-codebrowse-for-web-workspace-2'), ['QS', 'CW']);
  const clash = labelsOf('nt-audit-reports', 'nt-audit-rollout', 'nt-audit-rules', 'nt-qa-setup', 'nt-qa-staging');
  assert.strictEqual(new Set(clash).size, clash.length);
  assert.ok(clash.every(l => /^[A-Z][A-Z0-9]$/.test(l)), clash.join(' '));
  assert.deepStrictEqual(clash.slice(0, 2), ['AR', 'AU']);
});

test('avatarLabels let the short name you gave win', () => {
  assert.deepStrictEqual(labelsOf({ path: '/ws/a', key: 'PROJ-7', short: 'pay' }, 'nt-pay-flow'), ['pay', 'PF']);
});

test('moved puts a path before another or last, and leaves unknown paths alone', () => {
  assert.deepStrictEqual(g.moved(['/a', '/b', '/c'], '/c', '/a'), ['/c', '/a', '/b']);
  assert.deepStrictEqual(g.moved(['/a', '/b', '/c'], '/a'), ['/b', '/c', '/a']);
  assert.deepStrictEqual(g.moved(['/a', '/b', '/c'], '/a', '/gone'), ['/b', '/c', '/a']);
  assert.deepStrictEqual(g.moved(['/a', '/b'], '/x', '/a'), ['/a', '/b']);
});

test('beforeOf names where a path goes to move one place up or down', () => {
  const ps = ['/a', '/b', '/c'];
  const cases = { up: [['/b', '/a'], ['/c', '/b'], ['/a', undefined]], down: [['/a', '/c'], ['/b', null], ['/c', undefined], ['/x', undefined]] };
  for (const [path, want] of cases.up) assert.strictEqual(g.beforeOf(ps, path, -1), want, 'up ' + path);
  for (const [path, want] of cases.down) assert.strictEqual(g.beforeOf(ps, path, 1), want, 'down ' + path);
  assert.deepStrictEqual(g.moved(ps, '/a', g.beforeOf(ps, '/a', 1)), ['/b', '/a', '/c']);
  assert.deepStrictEqual(g.moved(ps, '/c', g.beforeOf(ps, '/c', -1)), ['/a', '/c', '/b']);
});

test('steady orders a section by key or name, numbers by value, whatever the cards\' state or activity', () => {
  const cards = [{ path: '/s/PROJ-12', key: 'PROJ-12', status: 'working', activity: 9 }, { path: '/s/PROJ-9', key: 'PROJ-9', status: 'idle', activity: 1 }, { path: '/s/notes', name: 'notes', status: 'waiting', activity: 5 }];
  assert.deepStrictEqual(g.steady(cards), ['/s/notes', '/s/PROJ-9', '/s/PROJ-12']);
  const later = cards.map(c => ({ ...c, status: c.status === 'idle' ? 'waiting' : 'idle', activity: 10 - c.activity })).reverse();
  assert.deepStrictEqual(g.steady(later), g.steady(cards), 'a change of state or activity, or the order they came in, moves nothing');
  assert.deepStrictEqual(g.ranked(g.steady(cards), ['/s/PROJ-12']), ['/s/PROJ-12', '/s/notes', '/s/PROJ-9'], 'a place given by hand stays first');
  assert.deepStrictEqual(g.steady('junk'), []);
});

test('ranked follows the kept order and keeps the rest as they came; placed keeps one section order', () => {
  assert.deepStrictEqual(g.ranked(['/a', '/b', '/c', '/d'], ['/c', '/a']), ['/c', '/a', '/b', '/d']);
  assert.deepStrictEqual(g.ranked(['/a', '/b'], []), ['/a', '/b']);
  assert.deepStrictEqual(g.ranked(['/a', '/b'], 'junk'), ['/a', '/b']);
  const kept = g.placed(['/x', '/b', '/a'], ['/a', '/b', 'rel']);
  assert.deepStrictEqual(kept, ['/x', '/a', '/b']);
  assert.deepStrictEqual(g.placed(kept, ['/b', '/a']), ['/x', '/b', '/a']);
});
