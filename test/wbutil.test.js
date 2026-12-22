// Tests for web/wbutil.js, the workspace strip and Changes view helpers. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const w = require('../web/wbutil.js');

const pr = (id, path) => ({ id, name: path.slice(path.lastIndexOf('/') + 1), path });
const projects = [pr('proj-1003', '/h/ws/PROJ-1003'), pr('web', '/h/src/web')];
const paths = tabs => tabs.map(t => t.path);

test('takes ticket keys out of keys and Jira links', () => {
  for (const [in_, want] of [
    ['PROJ-1003', 'PROJ-1003'],
    [' proj-12 ', 'PROJ-12'],
    ['https://example.atlassian.net/browse/PROJ-1003', 'PROJ-1003'],
    ['https://example.atlassian.net/browse/PROJ-1003?focusedCommentId=1', 'PROJ-1003'],
    ['https://example.atlassian.net/jira/software/projects/PROJ/boards/1?selectedIssue=PROJ-7', 'PROJ-7'],
    ['https://x/browse/PROJ-1003abc', ''],
    ['PROJ 1003', ''],
    ['1003', ''],
    ['', ''],
    [null, ''],
  ]) assert.strictEqual(w.ticketKey(in_), want, String(in_));
});

test('names a workspace by the ticket its directory is named after', () => {
  assert.strictEqual(w.spaceKey('/h/ws/PROJ-1003'), 'PROJ-1003');
  assert.strictEqual(w.spaceKey('/h/src/web'), '');
  assert.strictEqual(w.spaceKey('/h/ws/proj-1003'), '');
});

test('guesses where a ticket workspace goes', () => {
  const data = { tickets: [{ key: 'PROJ-9', space: { path: '/h/spaces/PROJ-9' } }], spaces: [{ key: 'PROJ-8', path: '/h/other/PROJ-8' }] };
  assert.strictEqual(w.spacePath('PROJ-9', data, projects), '/h/spaces/PROJ-9');
  assert.strictEqual(w.spacePath('PROJ-8', data, projects), '/h/other/PROJ-8');
  assert.strictEqual(w.spacePath('PROJ-1003', null, projects), '/h/ws/PROJ-1003');
  assert.strictEqual(w.spacePath('PROJ-1', null, projects), '/h/ws/PROJ-1');
  assert.strictEqual(w.spacePath('PROJ-1', null, [pr('web', '/h/src/web')]), '');
});

test('cleans a stored tab list', () => {
  assert.deepStrictEqual(w.cleanTabs([{ path: '/a' }, { path: '/a' }, { path: 'rel' }, null, { path: '/b', key: 'KE-1' }, { path: '/c', key: 'bad key' }, { path: '/d', key: 'K-1' }]),
    [{ path: '/a' }, { path: '/b', key: 'KE-1' }, { path: '/c' }, { path: '/d' }]);
  assert.deepStrictEqual(w.cleanTabs('junk'), []);
});

test('matches tabs with projects: open, pending ticket workspaces and gone ones', () => {
  const tabs = w.reconcileTabs([{ path: '/h/ws/PROJ-1003' }, { path: '/h/ws/PROJ-9', key: 'PROJ-9' }, { path: '/h/src/old' }, { path: '/h/src/web' }], projects);
  assert.deepStrictEqual(tabs.map(t => [t.state, t.pid, t.name, t.key]), [
    ['open', 'proj-1003', 'PROJ-1003', 'PROJ-1003'],
    ['pending', null, 'PROJ-9', 'PROJ-9'],
    ['gone', null, 'old', ''],
    ['open', 'web', 'web', ''],
  ]);
  // A pending tab keeps its key across reloads; once its workspace exists the key goes
  assert.deepStrictEqual(w.storedTabs(tabs), [{ path: '/h/ws/PROJ-1003' }, { path: '/h/ws/PROJ-9', key: 'PROJ-9' }, { path: '/h/src/old' }, { path: '/h/src/web' }]);
  const resolved = w.reconcileTabs([{ path: '/h/ws/PROJ-1003', key: 'PROJ-1003' }], projects);
  assert.deepStrictEqual(w.storedTabs(resolved), [{ path: '/h/ws/PROJ-1003' }]);
});

// A ticket's space with a stack beside it: groups G2 and G10 are projects of their own, their stack
// field naming the space; logs/ is no group, so no project.
const SPACE = '/h/ws/ACME-12', ROOT = '/h/ws/ACME-12-stack';
const group = (g, extra = {}) => ({ id: 'acme-12-stack-' + g.toLowerCase(), name: 'ACME-12-stack/' + g, path: `${ROOT}/${g}`, stack: { key: 'ACME-12', parent: SPACE, group: g }, ...extra });
const stacked = [pr('acme-12', SPACE), group('G10'), group('G2'), pr('web', '/h/src/web')];

test('a stack group is its ticket\'s: its key, never a sibling to place a ticket space beside', () => {
  assert.strictEqual(w.spaceKey(ROOT + '/G4'), 'ACME-12');
  assert.strictEqual(w.spaceKey(ROOT + '/G4/'), 'ACME-12');
  assert.strictEqual(w.spaceKey(ROOT + '/ACME-9'), 'ACME-12', 'a group named like another ticket is still this one\'s');
  assert.strictEqual(w.spaceKey('/h/ws/nt-acme12-cache-stack/G1'), 'nt-acme12-cache');
  assert.strictEqual(w.spaceKey(ROOT), '', 'the stack\'s own folder');
  assert.strictEqual(w.spaceKey(ROOT + '/G4/api'), '', 'a repo of a group');
  assert.strictEqual(w.spacePath('ACME-13', null, [group('G4')]), '', 'nothing tells');
  assert.strictEqual(w.spacePath('ACME-13', null, [group('G4'), pr('acme-12', SPACE)]), '/h/ws/ACME-13');
  assert.strictEqual(w.spacePath('ACME-9', null, [pr('g', ROOT + '/ACME-9'), pr('acme-12', SPACE)]), '/h/ws/ACME-9', 'a group named like the ticket is not its space');
});

test('lists a space\'s stack groups in order, and the tab a stack\'s path belongs in', () => {
  assert.deepStrictEqual(w.stackGroups(stacked, SPACE).map(p => p.stack.group), ['G2', 'G10']);
  assert.deepStrictEqual(w.stackGroups(stacked, '/h/src/web'), []);
  assert.deepStrictEqual(w.stackHome(ROOT + '/G10', stacked), { parent: SPACE, group: 'G10' });
  assert.deepStrictEqual(w.stackHome(ROOT, stacked), { parent: SPACE, group: '' }, 'the stack\'s folder, a project before the server hid it');
  assert.strictEqual(w.stackHome(ROOT, [group('G2')]), null, 'not while its space is no project');
  assert.strictEqual(w.stackHome(ROOT + '/logs', stacked), null);
  assert.deepStrictEqual(w.stackHome(ROOT + '/G10/api', stacked), { parent: SPACE, group: 'G10' }, 'a repo of a group');
  assert.deepStrictEqual(w.stackHome(ROOT + '/G2/api/pkg', stacked), { parent: SPACE, group: 'G2' });
  assert.strictEqual(w.stackHome(ROOT + '/G2/api', [...stacked, pr('own', ROOT + '/G2/api')]), null, 'one that is a project of its own');
  assert.strictEqual(w.stackHome(ROOT + '/G20', stacked), null, 'a name that only starts the same');
  assert.strictEqual(w.stackHome(SPACE, stacked), null);
  assert.strictEqual(w.stackHome('/h/src/web', stacked), null);
});

test('folds the tabs of a stack into their space\'s tab, which shows the group', () => {
  assert.deepStrictEqual(w.foldStacks([{ path: '/h/src/web' }, { path: ROOT + '/G2' }], stacked), [{ path: '/h/src/web' }, { path: SPACE, stack: 'G2' }], 'in the group\'s place');
  assert.deepStrictEqual(w.foldStacks([{ path: SPACE }, { path: '/h/src/web' }, { path: ROOT + '/G10' }], stacked), [{ path: SPACE, stack: 'G10' }, { path: '/h/src/web' }], 'the space open already');
  assert.deepStrictEqual(w.foldStacks([{ path: ROOT + '/G10' }, { path: '/h/src/web' }, { path: SPACE, stack: 'G2' }], stacked), [{ path: SPACE, stack: 'G10' }, { path: '/h/src/web' }], 'the space later in the strip');
  assert.deepStrictEqual(w.foldStacks([{ path: SPACE, stack: 'G2' }, { path: ROOT }], stacked), [{ path: SPACE }], 'the stack\'s folder shows the space');
  const plain = [{ path: SPACE, stack: 'G2' }, { path: '/h/ws/PROJ-9', key: 'PROJ-9' }];
  assert.deepStrictEqual(w.foldStacks(plain, stacked), plain);
  assert.deepStrictEqual(w.foldStacks([{ path: ROOT + '/G2' }], []), [{ path: ROOT + '/G2' }], 'before the projects are known');
});

test('a space\'s tab shows a group of its stack while a project has it, and keeps it across reloads', () => {
  assert.deepStrictEqual(w.cleanTabs([{ path: SPACE, stack: 'G2' }, { path: '/b', stack: '../x' }, { path: '/c', stack: 7 }, { path: '/d', key: 'KE-1', stack: 'G1' }]),
    [{ path: SPACE, stack: 'G2' }, { path: '/b' }, { path: '/c' }, { path: '/d', key: 'KE-1', stack: 'G1' }]);
  const tabs = w.reconcileTabs([{ path: SPACE, stack: 'G10' }, { path: '/h/src/web', stack: 'G2' }, { path: '/h/ws/ACME-13', key: 'ACME-13', stack: 'G1' }], stacked);
  assert.deepStrictEqual(tabs.map(t => [t.state, t.pid, t.key, t.stack, t.spid, t.spath]), [
    ['open', 'acme-12', 'ACME-12', 'G10', 'acme-12-stack-g10', ROOT + '/G10'],
    ['open', 'web', '', '', null, ''],
    ['pending', null, 'ACME-13', '', null, ''],
  ]);
  assert.deepStrictEqual(w.storedTabs(tabs), [{ path: SPACE, stack: 'G10' }, { path: '/h/src/web' }, { path: '/h/ws/ACME-13', key: 'ACME-13' }]);
  const split = w.reconcileTabs([{ path: SPACE, stack: 'G4' }], stacked);
  assert.deepStrictEqual([split[0].stack, split[0].spid, w.storedTabs(split)], ['', null, [{ path: SPACE }]], 'a group split off: the ticket\'s space again');
});

test('inserts, closes and moves tabs', () => {
  const open = [{ path: '/a' }, { path: '/b' }, { path: '/c' }];
  assert.deepStrictEqual(paths(w.insertTab(open, { path: '/x' }, '/a')), ['/a', '/x', '/b', '/c']);
  assert.deepStrictEqual(paths(w.insertTab(open, { path: '/x' }, null)), ['/a', '/b', '/c', '/x']);
  assert.strictEqual(w.insertTab(open, { path: '/b' }, '/c'), open);
  for (const [path, want] of [['/a', '/b'], ['/b', '/c'], ['/c', '/b'], ['/z', null]]) assert.strictEqual(w.neighbour(paths(open), path), want, path);
  assert.strictEqual(w.neighbour(['/a'], '/a'), null);
  for (const [path, i, want] of [['/a', 2, ['/b', '/c', '/a']], ['/c', 0, ['/c', '/a', '/b']], ['/b', 9, ['/a', '/c', '/b']], ['/b', -1, ['/b', '/a', '/c']], ['/z', 0, ['/a', '/b', '/c']]]) {
    assert.deepStrictEqual(paths(w.placeTab(open, path, i)), want, `${path} to ${i}`);
  }
});

test('cycles through tabs, wrapping around', () => {
  const ids = ['#dashboard', '/a', '/b'];
  for (const [cur, dir, want] of [['/a', 1, '/b'], ['/b', 1, '#dashboard'], ['#dashboard', -1, '/b'], ['/zz', 1, '#dashboard'], ['/zz', -1, '/b']]) {
    assert.strictEqual(w.cycle(ids, cur, dir), want, `${cur} ${dir}`);
  }
  assert.strictEqual(w.cycle([], '/a', 1), null);
});

test('a workspace shows its most pressing session state', () => {
  for (const [states, want] of [
    [['idle', 'working', 'waiting'], 'waiting'],
    [['idle', 'working'], 'working'],
    [['exited', 'starting'], 'starting'],
    [['idle', 'exited'], 'exited'],
    [['idle'], 'idle'],
    [['bogus'], ''],
    [[], ''],
  ]) assert.strictEqual(w.aggregate(states), want, states.join());
});

test('attributes sessions to workspaces by tag, then ticket, then directory', () => {
  const ws = { path: '/h/ws/PROJ-1003', key: 'PROJ-1003' }, plain = { path: '/h/src/web', key: '' };
  const cases = [
    [{ tmux: { workspace: '/h/ws/PROJ-1003' } }, true, false],
    [{ workspace: '/h/src/web', ticket: 'PROJ-1003' }, false, true],
    [{ ticket: 'PROJ-1003', cwd: '/h/src/web' }, true, false], // a ticket session runs from a main checkout
    [{ tmux: { ticket: 'PROJ-1003' } }, true, false],
    [{ cwd: '/h/src/web/web' }, false, true],
    [{ cwd: '/h/src/web-2' }, false, false],
    [{}, false, false],
  ];
  for (const [s, inWs, inPlain] of cases) {
    assert.strictEqual(w.inWorkspace(s, ws), inWs, JSON.stringify(s));
    assert.strictEqual(w.inWorkspace(s, plain), inPlain, JSON.stringify(s));
  }
  const data = { sessions: [{ id: '1', agent: 'shell', ticket: 'PROJ-1003', state: 'idle' }, { id: '2', agent: 'codex', cwd: '/h/ws/PROJ-1003/worker', state: 'working' }, null, { id: '3', agent: 'claude', cwd: '/h/src/web', state: 'waiting' }] };
  assert.deepStrictEqual(w.sessionsOf(data, ws).map(s => s.id), ['1', '2']);
  assert.strictEqual(w.workspaceStatus(data, ws), 'working');
  assert.strictEqual(w.workspaceStatus(data, plain), 'waiting');
  assert.strictEqual(w.workspaceStatus(null, ws), '');
});

test('a claude session whose turn ended shows apart from an idle shell', () => {
  const ws = { path: '/h/ws/K-1', key: 'K-1' };
  const status = (...sessions) => w.workspaceStatus({ sessions: sessions.map(s => ({ ticket: 'K-1', ...s })) }, ws);
  assert.strictEqual(status({ state: 'idle', agent: 'shell', detail: 'shell' }), 'idle');
  assert.strictEqual(status({ state: 'idle', agent: 'shell' }, { state: 'idle', agent: 'claude', detail: 'your turn' }), 'turn');
  assert.strictEqual(status({ state: 'idle', tmux: { kind: 'claude' }, detail: 'your turn' }), 'turn');
  assert.strictEqual(status({ state: 'working', agent: 'shell' }), 'idle', 'a busy shell alone is no work of the workspace (D40)');
  assert.strictEqual(status({ state: 'working', agent: 'shell' }, { state: 'idle', agent: 'claude', detail: 'interrupted' }), 'idle', 'a busy shell beside an idle agent stays idle');
  assert.strictEqual(status({ state: 'waiting', tmux: { kind: 'shell' } }, { state: 'working', agent: 'codex' }), 'working', 'a codex counts, the shell does not');
  assert.strictEqual(status(), '', 'no session at all');
  assert.strictEqual(status({ state: 'idle', agent: 'claude', detail: 'interrupted' }), 'idle', 'the user stopped it');
  assert.strictEqual(status({ state: 'idle', agent: 'claude', detail: 'background shell' }), 'working', 'its background shell wakes it');
  assert.strictEqual(status({ state: 'idle', agent: 'claude' }, { state: 'working', agent: 'claude' }), 'turn', 'a reply it waits for goes first');
  assert.strictEqual(status({ state: 'idle', agent: 'claude' }, { state: 'waiting', agent: 'claude' }), 'waiting');
});

test('finds ticket titles', () => {
  const data = { tickets: [{ key: 'PROJ-1003', title: 'CSV export' }, { key: 'PROJ-9', title: '' }] };
  assert.strictEqual(w.ticketTitle(data, 'PROJ-1003'), 'CSV export');
  assert.strictEqual(w.ticketTitle(data, 'PROJ-9'), '');
  assert.strictEqual(w.ticketTitle(data, ''), '');
  assert.strictEqual(w.ticketTitle(undefined, 'PROJ-1003'), '');
});

test('notices a session that stops working', () => {
  const step = (prev, sessions) => w.finishedWork(new Map(Object.entries(prev)), sessions);
  assert.strictEqual(step({}, [{ id: 'a', state: 'working' }]).done, false);
  assert.strictEqual(step({ a: 'working' }, [{ id: 'a', state: 'working' }]).done, false);
  assert.strictEqual(step({ a: 'working' }, [{ id: 'a', state: 'idle' }]).done, true);
  assert.strictEqual(step({ a: 'working' }, [{ id: 'a', state: 'waiting' }]).done, true);
  assert.strictEqual(step({ a: 'working' }, []).done, true);
  assert.strictEqual(step({ a: 'idle' }, [{ id: 'a', state: 'working' }]).done, false);
  assert.deepStrictEqual([...step({}, [{ id: 'a', state: 'idle' }, { tmux: { session: 'K-1-sh-1' }, state: 'working' }]).states], [['a', 'idle'], ['K-1-sh-1', 'working']]);
});

const file = (rel, extra = {}) => ({ path: '/w/' + rel, rel, status: 'M', changes: [], ...extra });
const shape = groups => groups.map(g => [g.repo, g.branch, g.base, g.count, g.tracked.map(f => f.rel), g.untracked.map(f => f.rel)]);

test('groups changes by repo, tracked changes and unversioned files apart', () => {
  const changes = {
    base: 'origin/main',
    files: [file('web/b.go', { repo: 'web' }), file('api/x.go', { repo: 'api', untracked: true, status: 'A' }), file('api/a.go', { repo: 'api' }), file('api/db/m.go', { repo: 'api', status: 'A' })],
    repos: [{ path: 'api', base: 'origin/main', branch: 'me/PROJ-1003', dirty: true }, { path: 'lib', base: 'origin/main', branch: 'main' }, { path: 'web', base: 'origin/master', branch: 'x' }],
  };
  assert.deepStrictEqual(shape(w.groupChanges(changes)), [
    ['api', 'me/PROJ-1003', 'origin/main', 3, ['api/a.go', 'api/db/m.go'], ['api/x.go']],
    ['web', 'x', 'origin/master', 1, ['web/b.go'], []],
  ]);
  assert.strictEqual(w.groupChanges(changes)[0].dirty, true);
});

test('without repo fields, files go to the deepest repo root of the tree and count as tracked', () => {
  const changes = { base: 'origin/main', files: [file('api/a.go'), file('go.work'), file('api/sub/repo/z.go'), file('web/b.go', { status: 'A' })] };
  const hints = [{ path: 'api', branch: 'b1' }, { path: 'api/sub/repo', branch: 'b2', dirty: true }, { path: 'web', branch: 'b3' }];
  assert.deepStrictEqual(shape(w.groupChanges(changes, hints)), [
    ['', '', 'origin/main', 1, ['go.work'], []],
    ['api', 'b1', 'origin/main', 1, ['api/a.go'], []],
    ['api/sub/repo', 'b2', 'origin/main', 1, ['api/sub/repo/z.go'], []],
    ['web', 'b3', 'origin/main', 1, ['web/b.go'], []],
  ]);
  // A project that is one repo: its root hint names the branch
  assert.deepStrictEqual(shape(w.groupChanges({ base: 'main', files: [file('web/app.js')] }, [{ path: '', branch: 'dev' }])), [['', 'dev', 'main', 1, ['web/app.js'], []]]);
  assert.deepStrictEqual(w.groupChanges(null), []);
  assert.deepStrictEqual(w.groupChanges({ base: 'main', files: [] }), []);
});

test('places a file without repo fields by path prefix, not by name prefix', () => {
  assert.strictEqual(w.repoOf({ rel: 'worker-tools/a.go' }, ['worker']), '');
  assert.strictEqual(w.repoOf({ rel: 'worker/a.go' }, ['', 'worker']), 'worker');
  assert.strictEqual(w.repoOf({ rel: 'worker/a.go', repo: '' }, ['worker']), '');
  assert.strictEqual(w.inRepo('worker/db/a.go', 'worker'), 'db/a.go');
  assert.strictEqual(w.inRepo('db/a.go', ''), 'db/a.go');
});

test('counts reviewed stops per file', () => {
  const stops = [{ path: '/a', key: 'a\n1' }, { path: '/a', key: 'a\n2' }, { path: '/b', key: 'b\n' }];
  assert.deepStrictEqual([...w.reviewCounts(stops, new Set(['a\n2', 'b\n']))], [['/a', { total: 2, done: 1 }], ['/b', { total: 1, done: 1 }]]);
});

const groups = w.groupChanges({
  base: 'origin/main',
  files: [file('api/a.go', { repo: 'api' }), file('api/n.txt', { repo: 'api', untracked: true }), file('web/b.go', { repo: 'web' })],
});
const keys = rows => rows.map(r => r.key);

test('lists the rows of the Changes view, without the files of collapsed headers', () => {
  const all = ['r:api', 's:changes:api', 'f:/w/api/a.go', 's:unversioned:api', 'f:/w/api/n.txt', 'r:web', 's:changes:web', 'f:/w/web/b.go'];
  assert.deepStrictEqual(keys(w.changeRows(groups, new Set())), all);
  assert.deepStrictEqual(keys(w.changeRows(groups, new Set(['r:api']))), ['r:api', 'r:web', 's:changes:web', 'f:/w/web/b.go']);
  assert.deepStrictEqual(keys(w.changeRows(groups, new Set(['s:changes:api']))), ['r:api', 's:changes:api', 's:unversioned:api', 'f:/w/api/n.txt', 'r:web', 's:changes:web', 'f:/w/web/b.go']);
  const rows = w.changeRows(groups, new Set(['r:web']));
  assert.deepStrictEqual(rows.map(r => [r.depth, r.open, r.parent]).slice(0, 3), [[0, true, undefined], [1, true, 'r:api'], [2, undefined, 's:changes:api']]);
  assert.strictEqual(rows.find(r => r.key === 'r:web').open, false);
});

test('the Comments chip keeps the files with comments and the groups left with any, counting those', () => {
  const kept = w.onlyFiles(groups, f => f.rel !== 'api/a.go');
  assert.deepStrictEqual(kept.map(g => [g.repo, g.count, g.tracked.map(f => f.rel), g.untracked.map(f => f.rel)]), [['api', 1, [], ['api/n.txt']], ['web', 1, ['web/b.go'], []]]);
  assert.deepStrictEqual(keys(w.changeRows(kept, new Set())), ['r:api', 's:unversioned:api', 'f:/w/api/n.txt', 'r:web', 's:changes:web', 'f:/w/web/b.go'], 'a section left empty goes');
  assert.deepStrictEqual(w.onlyFiles(groups, f => f.rel === 'web/b.go').map(g => g.repo), ['web'], 'a repo left empty goes');
  assert.deepStrictEqual(w.onlyFiles(groups, () => false), []);
  assert.strictEqual(groups[0].count, 2, 'the groups given are left as they were');
  const gone = w.groupChanges({ base: 'main', files: [], deleted: [{ repo: 'api', rel: 'api/old.go', path: '/w/api/old.go' }] });
  assert.deepStrictEqual(w.onlyFiles(gone, f => f.rel === 'api/old.go').map(g => g.deleted.length), [1], 'a deleted file keeps its comments too');
});

test('the Comments chip says what it counts, and how to show every file again', () => {
  assert.deepStrictEqual(w.commentsChip(3), { text: 'Comments 3', hidden: false, title: 'Show only the 3 files with open comments (drafts, sent and outdated ones, not resolved)' });
  assert.deepStrictEqual(w.commentsChip(1, { on: true, github: true }), { text: 'Comments 1', hidden: false,
    title: 'Showing only the 1 file with open comments (drafts, sent and outdated ones, not resolved; unresolved GitHub threads too): click, or Esc in the list, to show every file' });
  assert.strictEqual(w.commentsChip(2, { round: true }).title, 'Show only the 2 files with comments sent with these rounds');
  assert.strictEqual(w.commentsChip(1200).text, 'Comments 1,200');
  assert.strictEqual(w.commentsChip(0).hidden, true, 'no file with comments: no chip');
});

test('a header stands for every file under it', () => {
  assert.deepStrictEqual(w.filesUnder(groups, 'r:api'), ['/w/api/a.go', '/w/api/n.txt']);
  assert.deepStrictEqual(w.filesUnder(groups, 's:unversioned:api'), ['/w/api/n.txt']);
  assert.deepStrictEqual(w.filesUnder(groups, 'f:/w/web/b.go'), ['/w/web/b.go']);
  assert.deepStrictEqual(w.filesUnder(groups, 'f:/w/none'), []);
});

test('moves the selection with the arrow keys like a tree', () => {
  const rows = w.changeRows(groups, new Set(['s:unversioned:api']));
  for (const [key, delta, want] of [[null, 1, 'r:api'], [null, -1, 'f:/w/web/b.go'], ['r:api', 1, 's:changes:api'], ['r:api', -1, 'r:api'], ['s:changes:web', 20, 'f:/w/web/b.go']]) {
    assert.strictEqual(w.stepRow(rows, key, delta), want, `${key} ${delta}`);
  }
  assert.strictEqual(w.stepRow([], null, 1), null);
  for (const [key, dir, want] of [
    ['r:api', 1, { select: 's:changes:api' }],
    ['s:unversioned:api', 1, { toggle: 's:unversioned:api' }],
    ['f:/w/api/a.go', 1, {}],
    ['f:/w/api/a.go', -1, { select: 's:changes:api' }],
    ['s:changes:api', -1, { toggle: 's:changes:api' }],
    ['s:unversioned:api', -1, { select: 'r:api' }],
    ['r:api', -1, { toggle: 'r:api' }],
    ['nope', 1, {}],
  ]) assert.deepStrictEqual(w.sideStep(rows, key, dir), want, `${key} ${dir}`);
  const shut = w.changeRows(groups, new Set(['r:web']));
  assert.deepStrictEqual(w.sideStep(shut, 'r:web', -1), {});
});

test('says what an empty Changes view compares with', () => {
  assert.strictEqual(w.noChangesText('origin/main'), 'No changes against origin/main');
  assert.strictEqual(w.noChangesText('HEAD'), 'No uncommitted changes');
  assert.strictEqual(w.noChangesText(''), 'No changes');
});

test('the Tab groups overflow tab counts the tabs out of sight and their asks', () => {
  const tabs = [{ left: 0, right: 100, asks: 1 }, { left: 100, right: 200 }, { left: 200, right: 310, asks: 2 }, { left: 310, right: 420, asks: 3 }, { left: 420, right: 530 }];
  assert.strictEqual(w.overflowTab(tabs, 0, 530), null, 'every tab shows whole');
  assert.strictEqual(w.overflowTab(tabs, 0, 530.5), null, 'a sub-pixel is no overflow');
  assert.deepStrictEqual(w.overflowTab(tabs, 0, 300), { n: 3, asks: 5, label: '+3', badge: '5', title: '3 more workspaces, 5 asks waiting. Click to jump to one' }, 'a clipped tab counts as hidden');
  assert.deepStrictEqual(w.overflowTab(tabs, 50, 600), { n: 1, asks: 1, label: '+1', badge: '1', title: '1 more workspace, 1 ask waiting. Click to jump to one' }, 'hidden on the left counts too');
  assert.deepStrictEqual(w.overflowTab(tabs.slice(0, 2), 0, 150), { n: 1, asks: 0, label: '+1', badge: '', title: '1 more workspace. Click to jump to one' }, 'no asks, no badge');
  assert.strictEqual(w.overflowTab([], 0, 10), null);
});

test('tells which side of a scrolling strip hides content', () => {
  for (const [args, want] of [
    [[0, 500, 500], { over: false, left: false, right: false }],
    [[0, 500, 501], { over: false, left: false, right: false }], // a sub-pixel rounding is no overflow
    [[0, 500, 900], { over: true, left: false, right: true }],
    [[200, 500, 900], { over: true, left: true, right: true }],
    [[400, 500, 900], { over: true, left: true, right: false }],
  ]) assert.deepStrictEqual(w.overflow(...args), want, args.join());
});

test('tells what a pending ticket workspace waits on', () => {
  const ws = { path: '/h/ws/FAIL-1', key: 'FAIL-1' };
  const pane = (session, dead, extra = {}) => ({ session, dead, workspace: '/h/ws/FAIL-1', ticket: 'FAIL-1', ...extra });
  assert.deepStrictEqual(w.pendingState(null, ws), { phase: '' });
  assert.deepStrictEqual(w.pendingState({ sessions: [] }, ws), { phase: 'none' });
  assert.deepStrictEqual(w.pendingState({ sessions: [{ id: 'x', cwd: '/h/src/web', state: 'idle' }] }, ws), { phase: 'none' });
  const helper = { id: 'h', tmux: pane('FAIL-1-sh-1', false), state: 'idle' };
  const ticket = { id: 't', tmux: pane('FAIL-1-claude', false), state: 'starting' };
  assert.strictEqual(w.pendingState({ sessions: [helper, ticket] }, ws).session.id, 't', 'the ticket session first');
  assert.strictEqual(w.pendingState({ sessions: [helper, ticket] }, ws).phase, 'live');
  const dead = { id: 'd', tmux: pane('FAIL-1-claude', true, { deadStatus: 1 }), state: 'exited' };
  const deadShell = { id: 's', tmux: pane('FAIL-1-sh-1', true, { deadStatus: 0 }), state: 'exited' };
  assert.deepStrictEqual(w.pendingState({ sessions: [deadShell, dead] }, ws), { phase: 'exited', session: dead });
  assert.strictEqual(w.pendingState({ sessions: [dead, helper] }, ws).phase, 'live', 'a live session means the workspace may still come');
  // A registry session of the ticket elsewhere counts as live: it may create the workspace
  assert.strictEqual(w.pendingState({ sessions: [dead, { id: 'r', ticket: 'FAIL-1', state: 'working' }] }, ws).session.id, 'r');
  // The ticket's own session is told by its tags, whatever its name
  const adhoc = { id: 'a', tmux: pane('FAIL-1-3', false, { role: 'adhoc' }), state: 'idle' };
  const own = { id: 'o', tmux: pane('FAIL-1-2', false, { role: 'ticket' }), state: 'starting' };
  assert.strictEqual(w.pendingState({ sessions: [adhoc, own] }, ws).session.id, 'o');
  const other = { id: 'x', tmux: pane('FAIL-1-4', false, { role: 'ticket', ticket: 'FAIL-2' }), state: 'idle' };
  assert.strictEqual(w.pendingState({ sessions: [helper, other] }, ws).session.id, 'h', 'another ticket\'s session is not its own');
});

test('a pending ticket workspace waits on nothing once its ticket merged, is done or left the board', () => {
  const ws = { path: '/h/ws/PROJ-1035', key: 'PROJ-1035' };
  const ticket = status => ({ key: 'PROJ-1035', status, space: { path: ws.path, exists: false } });
  const board = (tickets, sessions = []) => ({ tickets, sessions, spaces: [{ key: 'PROJ-1', path: '/h/ws/PROJ-1' }] });
  const pane = (session, extra = {}) => ({ session, workspace: ws.path, ticket: 'PROJ-1035', dead: false, ...extra });
  const own = { id: 'o', state: 'working', tmux: pane('PROJ-1035-1', { role: 'ticket' }) };
  const shell = { id: 'sh', state: 'idle', tmux: pane('PROJ-1035-sh-1') };
  const dead = { id: 'd', state: 'exited', tmux: pane('PROJ-1035-2', { role: 'ticket', dead: true, deadStatus: 0 }) };
  assert.deepStrictEqual(w.pendingState(board([ticket('merged')]), ws), { phase: 'cleaned', status: 'merged' });
  assert.deepStrictEqual(w.pendingState(board([ticket('done')]), ws), { phase: 'cleaned', status: 'done' });
  assert.deepStrictEqual(w.pendingState(board([{ key: 'PROJ-1', status: 'implementing' }]), ws), { phase: 'cleaned', status: '' }, 'off the board');
  assert.deepStrictEqual(w.pendingState(board([]), ws), { phase: 'cleaned', status: '' }, 'an empty board');
  assert.deepStrictEqual(w.pendingState(board([ticket('merged')], [shell, own]), ws), { phase: 'cleaned', status: 'merged', session: own }, 'its ticket session still runs');
  assert.deepStrictEqual(w.pendingState(board([], [shell]), ws), { phase: 'cleaned', status: '', session: shell });
  assert.deepStrictEqual(w.pendingState(board([ticket('done')], [dead]), ws), { phase: 'cleaned', status: 'done' }, 'an exited session leaves nothing to resume for it');
  // Still waiting: the board not loaded, the ticket under way, its workspace on disk but no project yet
  assert.deepStrictEqual(w.pendingState(null, ws), { phase: '' });
  assert.deepStrictEqual(w.pendingState({ sessions: [own] }, ws), { phase: 'live', session: own }, 'no tickets listed yet');
  assert.deepStrictEqual(w.pendingState({ sessions: [] }, ws), { phase: 'none' });
  for (const status of ['research', 'implementing', 'pr-open', 'parked', 'starting']) {
    assert.deepStrictEqual(w.pendingState(board([ticket(status)], [own]), ws), { phase: 'live', session: own }, status);
  }
  assert.deepStrictEqual(w.pendingState(board([ticket('implementing')], [dead]), ws), { phase: 'exited', session: dead });
  assert.deepStrictEqual(w.pendingState(board([ticket('research')]), ws), { phase: 'none' });
  const onDisk = { ...board([ticket('merged')], [own]), spaces: [{ key: 'PROJ-1035', path: ws.path }] };
  assert.deepStrictEqual(w.pendingState(onDisk, ws), { phase: 'live', session: own }, 'its workspace is still there');
  // Or still to start: a Jira issue the board lists in To Do or as work it does not track, its
  // session ended before the ledger had it
  const issue = { key: 'PROJ-1035', summary: 'Show totals on the reports page', status: 'In Progress', category: 'indeterminate' };
  const lanes = (todo, untracked) => ({ ...board([{ key: 'PROJ-1', status: 'implementing' }]), todo: todo && { ok: true, issues: todo }, untracked: untracked && { issues: untracked } });
  assert.deepStrictEqual(w.pendingState(lanes([issue], [issue]), ws), { phase: 'none' }, 'in To Do, in progress in Jira');
  assert.deepStrictEqual(w.pendingState(lanes([issue], []), ws), { phase: 'none' }, 'in To Do');
  assert.deepStrictEqual(w.pendingState(lanes([], [issue]), ws), { phase: 'none' }, 'untracked');
  assert.deepStrictEqual(w.pendingState(lanes([{ ...issue, key: 'PROJ-2' }], []), ws), { phase: 'cleaned', status: '' }, 'To Do lists other issues');
  assert.deepStrictEqual(w.pendingState(lanes(null, null), ws), { phase: 'cleaned', status: '' }, 'no To Do lane, as without Jira');
});

test('words why a pending ticket workspace waits on nothing', () => {
  assert.strictEqual(w.cleanedText('PROJ-1035', 'merged'), 'PROJ-1035 was merged and its workspace cleaned up');
  assert.strictEqual(w.cleanedText('<b>K-1</b>', 'done'), '<b>K-1</b> is done and its workspace cleaned up');
  assert.strictEqual(w.cleanedText('nt-fix', ''), 'nt-fix is no longer on the board and its workspace is gone');
});

test('says how a dead pane ended', () => {
  assert.strictEqual(w.exitText({ tmux: { deadStatus: 1 } }), 'status 1');
  assert.strictEqual(w.exitText({ tmux: { deadStatus: 0 } }), 'status 0');
  assert.strictEqual(w.exitText({ tmux: { deadSignal: 9, deadStatus: 1 } }), 'signal 9');
  assert.strictEqual(w.exitText({ tmux: {} }), 'exited');
  assert.strictEqual(w.exitText(null), 'exited');
});

test('notices ticket workspaces appearing, turning into projects and going away', () => {
  const a = { spaces: [{ key: 'K-1', path: '/w/K-1' }, { key: 'K-2', path: '/w/K-2', projectId: 'k-2' }] };
  assert.strictEqual(w.spacesSig(a), w.spacesSig({ spaces: [a.spaces[1], a.spaces[0]] }), 'order does not matter');
  assert.notStrictEqual(w.spacesSig(a), w.spacesSig({ spaces: [{ ...a.spaces[0], projectId: 'k-1' }, a.spaces[1]] }));
  assert.notStrictEqual(w.spacesSig(a), w.spacesSig({ spaces: [a.spaces[1]] }));
  assert.strictEqual(w.spacesSig(null), '');
});

test('groups deleted files with their repo, in their own section', () => {
  const changes = {
    base: 'origin/main',
    files: [file('api/a.go', { repo: 'api' }), file('api/n.txt', { repo: 'api', untracked: true })],
    deleted: [{ repo: 'api', rel: 'api/z_old.go', path: '/w/api/z_old.go' }, { repo: 'api', rel: 'api/b_old.go', path: '/w/api/b_old.go' }, { repo: 'web', rel: 'web/gone.go', path: '/w/web/gone.go' }, null, { repo: 'x' }],
    repos: [{ path: 'api', base: 'origin/main', branch: 'b' }, { path: 'web', base: 'origin/main', branch: 'b' }],
  };
  const groups = w.groupChanges(changes);
  assert.deepStrictEqual(groups.map(g => [g.repo, g.count, g.tracked.map(f => f.rel), g.deleted.map(f => f.rel), g.untracked.map(f => f.rel)]), [
    ['api', 4, ['api/a.go'], ['api/b_old.go', 'api/z_old.go'], ['api/n.txt']],
    ['web', 1, [], ['web/gone.go'], []], // a repo with deletions only still gets a header
  ]);
  const rows = w.changeRows(groups, new Set());
  assert.deepStrictEqual(rows.map(r => r.key), ['r:api', 's:changes:api', 'f:/w/api/a.go', 's:deleted:api', 'd:/w/api/b_old.go', 'd:/w/api/z_old.go',
    's:unversioned:api', 'f:/w/api/n.txt', 'r:web', 's:deleted:web', 'd:/w/web/gone.go']);
  assert.deepStrictEqual(rows.filter(r => r.deleted).map(r => r.file.rel), ['api/b_old.go', 'api/z_old.go', 'web/gone.go']);
  assert.deepStrictEqual(w.changeRows(groups, new Set(['s:deleted:api'])).filter(r => r.repo === 'api').map(r => r.key), ['f:/w/api/a.go', 'f:/w/api/n.txt']);
  assert.deepStrictEqual(w.filesUnder(groups, 's:deleted:api'), ['/w/api/b_old.go', '/w/api/z_old.go']);
  assert.deepStrictEqual(w.filesUnder(groups, 'd:/w/web/gone.go'), ['/w/web/gone.go']);
  assert.deepStrictEqual(w.filesUnder(groups, 'r:api'), ['/w/api/a.go', '/w/api/b_old.go', '/w/api/z_old.go', '/w/api/n.txt']);
  // Without the field, nothing changes
  assert.deepStrictEqual(w.groupChanges({ base: 'main', files: [file('a.go', { repo: '' })] })[0].deleted, []);
});

test('names the branch all repos share', () => {
  const g = (repo, branch) => ({ repo, branch });
  assert.strictEqual(w.sharedBranch([g('worker', 'b1'), g('api', 'b1')]), 'b1');
  assert.strictEqual(w.sharedBranch([g('', ''), g('worker', 'b1')]), 'b1', 'files outside any repo do not count');
  assert.strictEqual(w.sharedBranch([g('worker', 'b1'), g('api', 'main')]), '');
  assert.strictEqual(w.sharedBranch([g('', '')]), '');
  assert.strictEqual(w.sharedBranch([]), '');
});

test('words the Changes summary as files, changes and reviewed changes', () => {
  assert.strictEqual(w.changesSummary(64, 351, 0), '64 files · 351 changes · 0 reviewed');
  assert.strictEqual(w.changesSummary(1, 1, 1), '1 file · 1 change · 1 reviewed');
  assert.strictEqual(w.changesSummary(1200, 0, 0), `${(1200).toLocaleString()} files · 0 changes · 0 reviewed`);
});

test('keeps a no-ticket item\'s key lowercase in tabs and workspace names', () => {
  for (const [in_, want] of [
    ['nt-fix-export-copy', 'nt-fix-export-copy'],
    [' nt-2026 ', 'nt-2026'],
    ['NT-2026', 'NT-2026'],
    ['nt-Fix', ''],
    ['nt-', ''],
  ]) assert.strictEqual(w.ticketKey(in_), want, in_);
  assert.ok(w.isNoTicketKey('nt-fix') && !w.isNoTicketKey('NT-1') && !w.isNoTicketKey('nt-' + 'x'.repeat(55)));
  assert.strictEqual(w.spaceKey('/h/ws/nt-fix-export-copy'), 'nt-fix-export-copy');
  assert.strictEqual(w.spaceKey('/h/ws/nt-2026'), 'nt-2026');
  assert.strictEqual(w.spaceKey('/h/ws/NT-fix'), '');
  assert.deepStrictEqual(w.cleanTabs([{ path: '/h/ws/nt-fix', key: 'nt-fix' }, { path: '/h/ws/x', key: 'NT-fix' }]), [{ path: '/h/ws/nt-fix', key: 'nt-fix' }, { path: '/h/ws/x' }]);
});

test('waits in a pending tab for a no-ticket item\'s workspace', () => {
  const tabs = w.reconcileTabs([{ path: '/h/ws/nt-fix', key: 'nt-fix' }, { path: '/h/ws/nt-old' }], projects);
  assert.deepStrictEqual(tabs.map(t => [t.state, t.name, t.key]), [['pending', 'nt-fix', 'nt-fix'], ['gone', 'nt-old', 'nt-old']]);
  assert.deepStrictEqual(w.storedTabs(tabs), [{ path: '/h/ws/nt-fix', key: 'nt-fix' }, { path: '/h/ws/nt-old' }]);
  const open = w.reconcileTabs([{ path: '/h/ws/nt-fix', key: 'nt-fix' }], [pr('nt-fix', '/h/ws/nt-fix')]);
  assert.deepStrictEqual(open.map(t => [t.state, t.key]), [['open', 'nt-fix']]);
  assert.strictEqual(w.spacePath('nt-new', null, [pr('nt-fix', '/h/ws/nt-fix')]), '/h/ws/nt-new', 'next to another ticket workspace');
  const s = (id, session, extra = {}) => ({ id, state: 'working', ticket: 'nt-fix', tmux: { session, ticket: 'nt-fix' }, ...extra });
  const data = { sessions: [s('sh', 'nt-fix-sh-1'), s('c', 'nt-fix-claude')] };
  assert.strictEqual(w.pendingState(data, { path: '/h/ws/nt-fix', key: 'nt-fix' }).session.id, 'c', 'its ticket session first');
  assert.strictEqual(w.ticketTitle({ tickets: [{ key: 'nt-fix', title: 'Fix the copy' }] }, 'nt-fix'), 'Fix the copy');
});

test('the stored highlighted tab is the dashboard or a workspace path', () => {
  assert.strictEqual(w.storedShown('#dashboard', '#dashboard'), '#dashboard');
  assert.strictEqual(w.storedShown('/h/ws/PROJ-1003', '#dashboard'), '/h/ws/PROJ-1003');
  for (const bad of [null, undefined, 7, 'relative', '', {}, ['/a']]) assert.strictEqual(w.storedShown(bad, '#dashboard'), null, JSON.stringify(bad));
});

test('the terminal shown last per workspace is cleaned on load and capped, the latest kept', () => {
  assert.deepStrictEqual(w.shownTerms({ '/h/ws/A': 'A-claude', '/h/src/c': 'web-sh-1', rel: 'x-sh-1', '/h/x': 'bad name', '/h/y': 5, '/h/z': '-dash' }),
    { '/h/ws/A': 'A-claude', '/h/src/c': 'web-sh-1' });
  for (const bad of [null, 'junk', 3, ['/a'], undefined]) assert.deepStrictEqual(w.shownTerms(bad), {}, JSON.stringify(bad));
  let shown = {};
  shown = w.rememberShown(shown, '/h/a', 'a-sh-1');
  shown = w.rememberShown(shown, '/h/b', 'b-sh-1');
  shown = w.rememberShown(shown, '/h/a', 'a-claude');
  assert.deepStrictEqual(Object.entries(shown), [['/h/b', 'b-sh-1'], ['/h/a', 'a-claude']], 'a workspace shown again moves to the end');
  for (let i = 0; i < 120; i++) shown = w.rememberShown(shown, `/h/w${i}`, `w${i}-sh-1`);
  const keys = Object.keys(shown);
  assert.strictEqual(keys.length, 100);
  assert.strictEqual(keys[0], '/h/w20', 'the oldest go');
  assert.strictEqual(shown['/h/w119'], 'w119-sh-1');
  assert.deepStrictEqual(w.shownTerms(JSON.parse(JSON.stringify(shown))), shown, 'what is stored comes back as it was');
});

test('the workspace whose terminal showed beside the board is a path, else none', () => {
  assert.strictEqual(w.boardTerm('/h/ws/PROJ-1003'), '/h/ws/PROJ-1003');
  for (const bad of [null, undefined, '', 'ws/PROJ-1003', 5, ['/h/a'], { path: '/h/a' }]) assert.strictEqual(w.boardTerm(bad), null, JSON.stringify(bad));
});

test('the terminal tabs closed per workspace are cleaned on load and capped, the latest kept', () => {
  assert.deepStrictEqual(w.closedTerms({ '/h/ws/A': ['A-9', 'A-9', 'bad name', 5], rel: ['x-sh-1'], '/h/x': 'A-1', '/h/y': [], '/h/z': ['-dash'] }),
    { '/h/ws/A': ['A-9'] });
  for (const bad of [null, 'junk', 3, ['/a'], undefined]) assert.deepStrictEqual(w.closedTerms(bad), {}, JSON.stringify(bad));
  let closed = w.keepClosed({}, '/h/a', ['a-sh-1']);
  closed = w.keepClosed(closed, '/h/b', ['b-2', 'b-sh-1']);
  closed = w.keepClosed(closed, '/h/a', ['a-sh-1', 'a-3']);
  assert.deepStrictEqual(Object.entries(closed), [['/h/b', ['b-2', 'b-sh-1']], ['/h/a', ['a-sh-1', 'a-3']]], 'a workspace written again moves to the end');
  assert.deepStrictEqual(w.keepClosed(closed, '/h/b', []), { '/h/a': ['a-sh-1', 'a-3'] }, 'none left: the workspace goes');
  for (let i = 0; i < 120; i++) closed = w.keepClosed(closed, `/h/w${i}`, [`w${i}-sh-1`]);
  assert.strictEqual(Object.keys(closed).length, 100);
  assert.deepStrictEqual(w.closedTerms(JSON.parse(JSON.stringify(closed))), closed, 'what is stored comes back as it was');
});

test('the + menu offers a PR\'s workspace while GitHub is on, and work with no ticket while a ticket tool keeps it', () => {
  const ON = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'profile.json'), 'utf8'));
  const OFF = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'profile-off.json'), 'utf8'));
  const P = require('../web/profile.js');
  try {
    P.set(ON);
    assert.deepStrictEqual(w.addMenuItems(), ['workspace', 'main', 'pr', 'review', 'sep', 'ticket', 'terminal', 'sep', 'settings']);
    assert.strictEqual(w.newTicketTitle(), 'Start Claude Code on /ticket:ticket for a Jira ticket, or for work with no ticket');
    P.set(OFF);
    assert.deepStrictEqual(w.addMenuItems(), ['workspace', 'main', 'sep', 'ticket', 'terminal', 'sep', 'settings'], 'GitHub off: no Open PR workspace… nor Open review workspace…');
    assert.strictEqual(w.newTicketTitle(), 'Start Claude Code on the built-in ticket prompt for a Jira ticket', 'no ticket tool: no work with no ticket');
  } finally { P.reset(); }
});

test('the terminal\'s Clear History is Ctrl+L, by the key code xterm.js sends as Ctrl+L, with no other modifier, never while composing', () => {
  // k is a keydown of the key at QWERTY's code place typing key, its keyCode as Chrome gives it
  const k = (code, mods = {}, key = code.slice(-1).toLowerCase()) => ({ code, key, keyCode: /^[a-z]$/.test(key) ? key.toUpperCase().charCodeAt(0) : code.slice(-1).charCodeAt(0), ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...mods });
  assert.strictEqual(w.clearKey(k('KeyL', { ctrlKey: true })), true);
  assert.strictEqual(w.clearKey(k('KeyL', { ctrlKey: true }, 'д')), true, 'a layout of other letters: the key in QWERTY\'s L place, as xterm.js takes it');
  assert.strictEqual(w.clearKey(k('KeyP', { ctrlKey: true }, 'l')), true, 'Dvorak\'s L, in QWERTY\'s P place: its Ctrl+L, which xterm.js sends as \\x0c');
  assert.strictEqual(w.clearKey(k('KeyL', { ctrlKey: true }, 'n')), false, 'Dvorak\'s N, in QWERTY\'s L place: a shell\'s Ctrl+N, which empties no history');
  for (const e of [k('KeyL'), k('KeyL', { metaKey: true }), k('KeyL', { ctrlKey: true, shiftKey: true }), k('KeyL', { ctrlKey: true, altKey: true }), k('KeyL', { ctrlKey: true, metaKey: true }), k('KeyK', { ctrlKey: true }), k('KeyL', { ctrlKey: true, isComposing: true })]) {
    assert.strictEqual(w.clearKey(e), false, JSON.stringify(e));
  }
  assert.strictEqual(w.clearKey(null), false);
  // xterm.js, as vendored, sends Ctrl and a letter by the key code (keyCode − 64: 76 is \x0c)
  const xterm = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'web', 'vendor', 'xterm-6.0.0.js'), 'utf8');
  assert.match(xterm, /(\w)\.keyCode>=65&&\1\.keyCode<=90\?(\w)\.key=String\.fromCharCode\(\1\.keyCode-64\)/, 'the vendored xterm.js maps Ctrl+letter by keyCode');
});

test('the New menu: its rows in order, each off with why while its tool or a session is missing', () => {
  const read = f => JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', f), 'utf8'));
  const P = require('../web/profile.js');
  const rows = items => items.map(i => (i === 'sep' ? 'sep' : `${i.label}${i.off ? ' (off)' : ''}`));
  try {
    P.set(read('profile.json'));
    assert.deepStrictEqual(rows(w.newMenuItems({ outside: 1 })), ['New ticket workspace…', 'Without a ticket…', 'Scratch space…', 'Ask about the code', 'Review PRs…', 'Bring in a running session', 'sep', 'Open workspace', 'New terminal', 'Add project folder…']);
    assert.strictEqual(w.newMenuItems()[0].key, 'Ctrl+Alt+N');
    assert.strictEqual(w.newMenuItems().find(i => i.id === 'bring').off, 'off: no claude runs outside a workspace');
    P.set(read('profile-off.json'));
    const off = w.newMenuItems({ outside: 1 }).filter(i => i !== 'sep' && i.off).map(i => i.id);
    assert.deepStrictEqual(off, ['noticket', 'review']);
    assert.deepStrictEqual(w.newMenuItems({ outside: 1 }).filter(i => i !== 'sep' && i.off).map(i => i.off), ['off: needs the ticket plugin', 'off: turn GitHub on in Settings'], 'the reason reads as the row\'s sub text');
  } finally { P.reset(); }
});

test('keyLabel writes every shortcut one way: glyphs in the order ⌃ ⌥ ⇧ ⌘ then the key on macOS, Ctrl+Alt+Shift+key elsewhere', () => {
  const cases = [
    ['Ctrl+Alt+N', '⌃⌥N', 'Ctrl+Alt+N'], ['Ctrl+P', '⌃P', 'Ctrl+P'], ['Mod+Shift+P', '⇧⌘P', 'Ctrl+Shift+P'], ['Shift+Mod+P', '⇧⌘P', 'Ctrl+Shift+P'], ['Mod+K', '⌘K', 'Ctrl+K'],
    ['Ctrl+Click', '⌃Click', 'Ctrl+Click'], ['Mod+Alt+K', '⌥⌘K', 'Ctrl+Alt+K'], ['Shift+Alt+Ctrl+Down', '⌃⌥⇧↓', 'Ctrl+Alt+Shift+↓'], ['Alt+2', '⌥2', 'Alt+2'], ['Alt+F12', '⌥F12', 'Alt+F12'],
    ['Mod+Enter', '⌘↵', 'Ctrl+Enter'], ['Enter', '↵', 'Enter'], ['Tab', '⇥', 'Tab'], ['Escape', 'Esc', 'Esc'], ['Escape Escape', 'Esc Esc', 'Esc Esc'], ['Mod+K Mod+C', '⌘K ⌘C', 'Ctrl+K Ctrl+C'],
    ['Alt+F7 / Ctrl+G', '⌥F7 / ⌃G', 'Alt+F7 / Ctrl+G'], ['Double Shift', 'Double Shift', 'Double Shift'], ['Ctrl++', '⌃+', 'Ctrl++'], ['Alt+↑', '⌥↑', 'Alt+↑'], ['⌘C', '⌘C', '⌘C'], ['F8', 'F8', 'F8'], ['?', '?', '?'], ['', '', ''],
  ];
  for (const [spec, mac, other] of cases) assert.deepStrictEqual([w.keyLabel(spec, true), w.keyLabel(spec, false)], [mac, other], spec);
  assert.strictEqual(w.keyLabel(w.NEW_ITEMS.find(x => x.id === 'ticket').key, true), '⌃⌥N', 'the New menu\'s key');
});

test('ariaKeys says a shortcut as aria-keyshortcuts takes it: KeyboardEvent names, Mod by platform, alternatives space-separated', () => {
  const cases = [
    ['Mod+,', 'Meta+,', 'Control+,'], ['Mod+Shift+P', 'Meta+Shift+P', 'Control+Shift+P'], ['Ctrl+Alt+N', 'Control+Alt+N', 'Control+Alt+N'], ['Alt+Down', 'Alt+ArrowDown', 'Alt+ArrowDown'],
    ['Ctrl++', 'Control+Plus', 'Control+Plus'], ['Alt+F7 / Ctrl+G', 'Alt+F7 Control+G', 'Alt+F7 Control+G'], ['Escape', 'Escape', 'Escape'], ['T', 'T', 'T'],
    ['Mod+K Mod+C', '', ''], ['Double Shift', '', ''], ['Ctrl+Click', 'Control+Click', 'Control+Click'], ['', '', ''],
  ];
  for (const [spec, mac, other] of cases) assert.deepStrictEqual([w.ariaKeys(spec, true), w.ariaKeys(spec, false)], [mac, other], spec);
});

test('keyTip rewrites the shortcuts a tooltip names in brackets and leaves other brackets alone', () => {
  const cases = [
    ['Find: usages, history, blame (Ctrl+Shift+F)', 'Find: usages, history, blame (⌃⇧F)', 'Find: usages, history, blame (Ctrl+Shift+F)'],
    ['Previous Change (Alt+Up, Shift+F7)', 'Previous Change (⌥↑, ⇧F7)', 'Previous Change (Alt+↑, Shift+F7)'],
    ['Next Change (Alt+Down, F7)', 'Next Change (⌥↓, F7)', 'Next Change (Alt+↓, F7)'],
    ['Search and run anything (⌘K)', 'Search and run anything (⌘K)', 'Search and run anything (Ctrl+K)'],
    ['Switch (Alt+Shift+[ / Alt+Shift+])', 'Switch (⌥⇧[ / ⌥⇧])', 'Switch (Alt+Shift+[ / Alt+Shift+])'],
    ['Maximize (double-click the header)', 'Maximize (double-click the header)', 'Maximize (double-click the header)'],
    ['Review marks (U)', 'Review marks (U)', 'Review marks (U)'],
  ];
  for (const [text, mac, other] of cases) assert.deepStrictEqual([w.keyTip(text, true), w.keyTip(text, false)], [mac, other], text);
});

test('keyText rewrites every shortcut a sentence or a Help key cell names, wherever it stands', () => {
  const cases = [
    ['Alt+←/Alt+→', '⌥←/⌥→', 'Alt+←/Alt+→'], ['Alt+W / middle-click a tab', '⌥W / middle-click a tab', 'Alt+W / middle-click a tab'],
    ['Mod+J', '⌘J', 'Ctrl+J'], ['Click/Shift+Click line number', 'Click/⇧Click line number', 'Click/Shift+Click line number'],
    ['Ctrl+Alt+Shift+↓/↑', '⌃⌥⇧↓/↑', 'Ctrl+Alt+Shift+↓/↑'], ['also F7 / Shift+F7', 'also F7 / ⇧F7', 'also F7 / Shift+F7'],
    ['Close the tab (Cmd+W is the browser’s)', 'Close the tab (⌘W is the browser’s)', 'Close the tab (Meta+W is the browser’s)'],
    ['⌘+/⌘−/⌘0', '⌘+/⌘−/⌘0', '⌘+/⌘−/⌘0'], ['Nothing to rewrite + here', 'Nothing to rewrite + here', 'Nothing to rewrite + here'], ['', '', ''],
  ];
  for (const [text, mac, other] of cases) assert.deepStrictEqual([w.keyText(text, true), w.keyText(text, false)], [mac, other], text);
});

test('toastDrops: three toasts at most, the oldest leaving first, and the same words renew their toast', () => {
  assert.strictEqual(w.TOAST_MAX, 3);
  assert.deepStrictEqual(w.toastDrops([], 'a'), []);
  assert.deepStrictEqual(w.toastDrops(['a', 'b'], 'c'), []);
  assert.deepStrictEqual(w.toastDrops(['a', 'b', 'c'], 'd'), [0], 'a fourth drops the oldest');
  assert.deepStrictEqual(w.toastDrops(['a', 'b', 'c'], 'b'), [1], 'said again: its toast is replaced, the others stay');
  assert.deepStrictEqual(w.toastDrops(['a', 'b', 'c', 'd'], 'e'), [0, 1]);
});

test('toastDrops: a failure stays past the plain ones; only three failures make the oldest go', () => {
  for (const [live, tag, want] of [
    [[{ tag: 'a', sticky: true }, { tag: 'b' }, { tag: 'c' }], 'd', [1]],
    [[{ tag: 'a', sticky: true }, { tag: 'b', sticky: true }, { tag: 'c', sticky: true }], 'd', [0]],
    [[{ tag: 'a', sticky: true }, { tag: 'b' }], 'a', [0]],
    [['a', 'b'], 'a', [0]],
  ]) assert.deepStrictEqual(w.toastDrops(live, tag), want, JSON.stringify([live, tag]));
});

test('toastTone: a toast whose caller says it failed is a failure; one whose words say so is, unless it offers an action', () => {
  for (const [msg, tone, action, want] of [
    ['Cannot open the file: path must be absolute', '', false, 'error'],
    ['Could not reach the server', '', false, 'error'],
    ["Couldn't save KEY-1", '', false, 'error'],
    ['Failed to pull main', '', false, 'error'],
    ['Invalid branch name', '', false, 'error'],
    ['Error: no such session', '', false, 'error'],
    ['Round 2 failed to send', '', false, 'error'],
    ['Saved', 'error', false, 'error'],
    ['Parked KEY-1 · Undo moves it back to To Do', '', true, ''],
    ['Could not park KEY-1', 'error', true, 'error'],
    ['Could not park KEY-1', '', true, ''],
    ['Pane sizes reset', '', false, ''],
    ['', '', false, ''],
  ]) assert.strictEqual(w.toastTone(msg, tone, action), want, msg);
});

test('signInPath: an expired session goes to the sign-in page, which is told why and keeps the deep link', () => {
  assert.strictEqual(w.signInPath('#p=api&f=main.go'), '/login.html?signedout=1#p=api&f=main.go');
  assert.strictEqual(w.signInPath(''), '/login.html?signedout=1');
  assert.strictEqual(w.signInPath(undefined), '/login.html?signedout=1');
});
