// Tests for web/stackutil.js, the helpers of a ticket's stack: the groups' natural order, where a
// path sits in a stack, a group's name and the dot of its state. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const s = require('../web/stackutil.js');

test('orders names as people count: digits by value, letters without case', () => {
  const names = ['G10', 'g2', 'G1', 'logs', 'G2b', 'G02', 'G2', 'a10b2', 'a10b10', 'A9'];
  assert.deepStrictEqual(names.sort(s.naturalCompare), ['A9', 'a10b2', 'a10b10', 'G1', 'G2', 'g2', 'G2b', 'G02', 'G10', 'logs']);
  assert.strictEqual(s.naturalCompare('G4', 'G4'), 0);
  assert.ok(s.naturalCompare(null, 'G1') < 0);
});

test('tells where a path sits in a stack, by its folder names', () => {
  const at = '/h/ws/ACME-12-stack';
  assert.deepStrictEqual(s.parseStackPath('/h/ws/ACME-12-stack/G4'),
    { spaces: '/h/ws', key: 'ACME-12', parent: '/h/ws/ACME-12', root: at, group: 'G4', path: at + '/G4', rest: '' });
  assert.deepStrictEqual(s.parseStackPath('/h/ws/ACME-12-stack/G4/api/pkg/'),
    { spaces: '/h/ws', key: 'ACME-12', parent: '/h/ws/ACME-12', root: at, group: 'G4', path: at + '/G4', rest: 'api/pkg' });
  assert.deepStrictEqual(s.parseStackPath('/h/ws/ACME-12-stack/'), { spaces: '/h/ws', key: 'ACME-12', parent: '/h/ws/ACME-12', root: at, group: '', path: at, rest: '' });
  assert.strictEqual(s.parseStackPath('/h/ws/nt-acme12-cache-stack/launch').key, 'nt-acme12-cache', 'a no-ticket item\'s stack');
  assert.strictEqual(s.parseStackPath('/ACME-1-stack/G1').parent, '/ACME-1', 'right in the root');
  for (const p of ['/h/ws/ACME-12', '/h/ws/acme-12-stack/G1', '/h/ws/NT-x-stack/G1', '/h/ws/stack/G1', 'h/ws/ACME-12-stack/G1', '', null, undefined]) assert.strictEqual(s.parseStackPath(p), null, String(p));
});

test('with the spaces dir given, a stack has to sit right in it', () => {
  assert.strictEqual(s.parseStackPath('/h/ws/', '/h/ws/ACME-12-stack/G4').group, 'G4');
  assert.strictEqual(s.parseStackPath('/h/other', '/h/ws/ACME-12-stack/G4'), null);
  assert.strictEqual(s.parseStackPath('/h/ws', '/h/ws/ACME-1-stack/G1/ACME-2-stack/G2').key, 'ACME-1');
  assert.strictEqual(s.parseStackPath('/h/ws/ACME-1-stack/G1', '/h/ws/ACME-1-stack/G1/ACME-2-stack/G2').key, 'ACME-2');
});

test('names a group by its id and the name its branch gave it', () => {
  assert.strictEqual(s.stackName({ id: 'G4', name: 'widget-sync' }), 'G4 widget-sync');
  assert.strictEqual(s.stackName({ id: 'G4', name: 'G4' }), 'G4', 'the folder name the server fell back on');
  assert.strictEqual(s.stackName({ id: 'G4' }), 'G4');
  assert.strictEqual(s.stackName({ group: 'G5' }), 'G5', 'a project\'s stack field');
  assert.strictEqual(s.stackName(null), '');
  assert.deepStrictEqual(s.sortGroups([{ id: 'G10' }, null, { group: 'G2' }, { id: 'G1' }]).map(g => g.id || g.group), ['G1', 'G2', 'G10']);
});

test('the dot of a group: a retarget first, then its pull requests, then its local work', () => {
  const pr = (state, draft = false) => ({ state, draft });
  const cases = [
    [{ onMerged: true, prs: [pr('OPEN')] }, 'attention'],
    [{ prs: [pr('MERGED'), pr('MERGED')] }, 'merged'],
    [{ prs: [pr('MERGED'), pr('OPEN')] }, 'open'],
    [{ prs: [pr('OPEN', true), pr('OPEN')] }, 'open'],
    [{ prs: [pr('OPEN', true)] }, 'draft'],
    [{ prs: [pr('CLOSED')] }, 'closed'],
    [{ prs: [pr('CLOSED'), pr('MERGED')] }, 'merged'],
    [{ prs: [], dirty: true }, 'local'],
    [{ repos: [{ ahead: 2 }] }, 'local'],
    [{ repos: [{ ahead: 0, dirty: false }] }, ''],
    [null, ''],
  ];
  for (const [g, want] of cases) assert.strictEqual(s.groupDot(g), want, JSON.stringify(g));
  for (const dot of ['attention', 'merged', 'open', 'draft', 'closed', 'local', '']) assert.ok(s.DOT_WORDS[dot], dot);
});
