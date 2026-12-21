'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const gu = require('../web/grouputil.js');

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('split right twice makes one row of three, halving the split group', () => {
  let t = gu.leaf('g1');
  t = gu.split(t, 'g1', 'h', 'g2');
  t = gu.split(t, 'g2', 'h', 'g3');
  assert.deepEqual(gu.leaves(t), ['g1', 'g2', 'g3']);
  assert.equal(t.d, 'h');
  close(t.s[0], 0.5); close(t.s[1], 0.25); close(t.s[2], 0.25);
});

test('split down inside a row nests a column; remove collapses it again', () => {
  let t = gu.split(gu.leaf('a'), 'a', 'h', 'b');
  t = gu.split(t, 'b', 'v', 'c');
  assert.deepEqual(t.k[1], { d: 'v', s: [0.5, 0.5], k: [{ g: 'b' }, { g: 'c' }] });
  t = gu.remove(t, 'c');
  assert.deepEqual(gu.leaves(t), ['a', 'b']);
  assert.equal(t.d, 'h');
  close(t.s[0] + t.s[1], 1);
});

test('split refuses a ninth group and splits nested too deep, returning the same leaves', () => {
  let t = gu.leaf('g1');
  for (let i = 2; i <= 8; i++) t = gu.split(t, 'g' + (i - 1), 'h', 'g' + i);
  assert.equal(gu.leaves(t).length, 8);
  assert.deepEqual(gu.leaves(gu.split(t, 'g8', 'v', 'g9')), gu.leaves(t));
  // alternate directions: each split nests one level deeper, up to MAX_DEPTH
  let d = gu.leaf('g1'), n = 1;
  for (; n < 8; n++) {
    const next = gu.split(d, 'g' + n, n % 2 ? 'h' : 'v', 'g' + (n + 1));
    if (gu.leaves(next).length === gu.leaves(d).length) break;
    d = next;
  }
  assert.ok(n < 8, 'a split this deep is refused');
  assert.equal(gu.validTree(d) !== null, true);
});

test('remove gives the space to the previous sibling and keeps the last group', () => {
  let t = gu.split(gu.split(gu.leaf('a'), 'a', 'h', 'b'), 'b', 'h', 'c'); // a .5, b .25, c .25
  t = gu.remove(t, 'b');
  close(t.s[0], 0.75); close(t.s[1], 0.25);
  assert.deepEqual(gu.remove(gu.leaf('a'), 'a'), { g: 'a' });
});

test('normalize merges a split into a parent of the same direction', () => {
  const t = gu.normalize({ d: 'h', s: [0.5, 0.5], k: [{ g: 'a' }, { d: 'h', s: [0.5, 0.5], k: [{ g: 'b' }, { g: 'c' }] }] });
  assert.deepEqual(gu.leaves(t), ['a', 'b', 'c']);
  close(t.s[1], 0.25);
});

test('neighbour finds groups by direction', () => {
  // a | (b over c)
  let t = gu.split(gu.leaf('a'), 'a', 'h', 'b');
  t = gu.split(t, 'b', 'v', 'c');
  assert.equal(gu.neighbour(t, 'a', 'right'), 'b'); // overlaps b and c equally: the first wins
  assert.equal(gu.neighbour(t, 'c', 'left'), 'a');
  assert.equal(gu.neighbour(t, 'b', 'down'), 'c');
  assert.equal(gu.neighbour(t, 'c', 'up'), 'b');
  assert.equal(gu.neighbour(t, 'a', 'left'), null);
});

test('resize clamps weights and validTree rejects broken layouts', () => {
  const t = gu.resize(gu.split(gu.leaf('a'), 'a', 'h', 'b'), [], [0.999, 0.001]);
  assert.ok(t.s[1] >= 0.04);
  assert.equal(gu.validTree({ d: 'h', s: [1], k: [{ g: 'a' }] }), null);
  assert.equal(gu.validTree({ d: 'h', s: [0.5, 0.5], k: [{ g: 'a' }, { g: 'a' }] }), null);
  assert.equal(gu.validTree({ d: 'h', s: [0.5, 0.5], k: [{ g: 'a' }, null] }), null);
  assert.equal(gu.validTree(null), null);
  assert.deepEqual(gu.validTree({ d: 'v', s: [2, 2], k: [{ g: 'a' }, { g: 'b' }] }), { d: 'v', s: [0.5, 0.5], k: [{ g: 'a' }, { g: 'b' }] });
});

test('sashMove trades size between the two neighbours, never under the minimum', () => {
  assert.deepEqual(gu.sashMove([400, 400], 1, 100, 120), [500, 300]);
  assert.deepEqual(gu.sashMove([400, 400], 1, 1000, 120), [680, 120]);
  assert.deepEqual(gu.sashMove([400, 400], 1, -1000, 120), [120, 680]);
  assert.deepEqual(gu.sashMove([300, 200, 300], 2, -500, 120), [300, 120, 380]);
  assert.deepEqual(gu.sashMove([100, 100], 1, 30, 120), [100, 100], 'too small to move');
});

test('closeSet implements the tab menu actions', () => {
  const tabs = ['a', 'b', 'c', 'd', 'e'], pinned = new Set(['a']);
  const modified = p => p === 'd';
  assert.deepEqual(gu.closeSet('others', tabs, 'c', { pinned }), ['b', 'd', 'e']);
  assert.deepEqual(gu.closeSet('left', tabs, 'c', { pinned }), ['b']);
  assert.deepEqual(gu.closeSet('right', tabs, 'c', { pinned }), ['d', 'e']);
  assert.deepEqual(gu.closeSet('unmodified', tabs, 'c', { pinned, modified }), ['b', 'c', 'e']);
  assert.deepEqual(gu.closeSet('allButPinned', tabs, 'c', { pinned }), ['b', 'c', 'd', 'e']);
  assert.deepEqual(gu.closeSet('all', tabs, 'c', { pinned }), tabs);
  assert.deepEqual(gu.closeSet('left', tabs, 'zz', { pinned }), []);
});

test('nextActive prefers the right neighbour, then the left one', () => {
  assert.equal(gu.nextActive(['a', 'b', 'c'], ['b'], 'b'), 'c');
  assert.equal(gu.nextActive(['a', 'b', 'c'], ['c'], 'c'), 'b');
  assert.equal(gu.nextActive(['a', 'b', 'c'], ['a'], 'b'), 'b');
  assert.equal(gu.nextActive(['a'], ['a'], 'a'), null);
  assert.equal(gu.nextActive(['a', 'b'], [], null), 'a');
});

test('evict closes the least recently used tabs that are not pinned, modified or kept', () => {
  const tabs = ['a', 'b', 'c', 'd'];
  assert.deepEqual(gu.evict(tabs, 2, { mru: ['d', 'c', 'b', 'a'], pinned: new Set(['a']), keep: 'd' }), ['b', 'c']);
  assert.deepEqual(gu.evict(tabs, 3, { mru: ['a', 'b', 'c', 'd'], modified: p => p === 'd' }), ['c']);
  assert.deepEqual(gu.evict(tabs, 4, {}), []);
});

test('labels add parent directories only to tell files of the same name apart', () => {
  const l = gu.labels(['/w/worker/db/account.go', '/w/api/db/account.go', '/w/worker/main.go', '/w/worker/main.go']);
  assert.deepEqual(l.get('/w/worker/main.go'), { name: 'main.go', hint: '' });
  assert.deepEqual(l.get('/w/worker/db/account.go'), { name: 'account.go', hint: 'worker/db' });
  assert.deepEqual(l.get('/w/api/db/account.go'), { name: 'account.go', hint: 'api/db' });
});

test('tab keys tell a file tab from the review tab of the same path', () => {
  const k = gu.tabKey('/w/a.go', 'review');
  assert.equal(k, 'review:/w/a.go');
  assert.equal(gu.tabKey('/w/a.go', 'file'), '/w/a.go');
  assert.equal(gu.tabKey('/w/a.go'), '/w/a.go');
  assert.equal(gu.keyPath(k), '/w/a.go');
  assert.equal(gu.keyKind(k), 'review');
  assert.equal(gu.keyKind('/w/a.go'), 'file');
  assert.equal(gu.keyPath('/w/a.go'), '/w/a.go');
});

test('insertTab, replaceTab, moveTab, dropIndex and pinnedFirst', () => {
  assert.deepEqual(gu.insertTab(['a', 'b'], 'x', 'a'), ['a', 'x', 'b']);
  assert.deepEqual(gu.insertTab(['a', 'b'], 'x', null), ['a', 'b', 'x']);
  assert.deepEqual(gu.insertTab(['a', 'b'], 'b', 'a'), ['a', 'b']);
  assert.deepEqual(gu.replaceTab(['a', 'p', 'b'], 'p', 'x'), ['a', 'x', 'b']);
  assert.deepEqual(gu.replaceTab(['a', 'p', 'x'], 'p', 'x'), ['a', 'x'], 'already open: the preview just goes');
  assert.deepEqual(gu.moveTab(['a', 'b', 'c', 'd'], 'a', 3), ['b', 'c', 'a', 'd']);
  assert.deepEqual(gu.moveTab(['a', 'b', 'c', 'd'], 'd', 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(gu.moveTab(['a', 'b', 'c'], 'b', 1), ['a', 'b', 'c']);
  assert.deepEqual(gu.moveTab(['a', 'b', 'c'], 'b', 2), ['a', 'b', 'c']);
  assert.deepEqual(gu.moveTab(['a', 'b', 'c'], 'a', 99), ['b', 'c', 'a']);
  assert.equal(gu.dropIndex([10, 30, 50], 5), 0);
  assert.equal(gu.dropIndex([10, 30, 50], 31), 2);
  assert.equal(gu.dropIndex([10, 30, 50], 99), 3);
  assert.deepEqual(gu.pinnedFirst(['a', 'b', 'c'], new Set(['c'])), ['c', 'a', 'b']);
});

test('pickGroup opens where the tab is visible already, else in the active group', () => {
  const groups = [{ id: 'g1', shown: '/a' }, { id: 'g2', shown: '/b' }, { id: 'g3', shown: '/b' }];
  assert.equal(gu.pickGroup(groups, 'g1', '/b'), 'g2');
  assert.equal(gu.pickGroup(groups, 'g3', '/b'), 'g3');
  assert.equal(gu.pickGroup(groups, 'g1', '/c'), 'g1');
});

test('layoutOf and validLayout round-trip groups, tabs, pins, previews, views and carets', () => {
  let root = gu.split(gu.leaf('g1'), 'g1', 'h', 'g2');
  root = gu.resize(root, [], [0.3, 0.7]);
  const view = { cursorState: [{ inSelectionMode: false, selectionStart: { lineNumber: 5, column: 1 }, position: { lineNumber: 5, column: 3 } }], viewState: { scrollTop: 40 } };
  const groups = new Map([
    ['g1', { active: '/w/b.go', tabs: [{ key: '/w/a.go', pinned: true }, { key: '/w/b.go', view, caret: [4, 2] }, { key: 'review:/w/c.go', preview: true }] }],
    ['g2', { active: 'review:/w/c.go', tabs: [{ key: 'review:/w/c.go' }] }],
  ]);
  const saved = JSON.parse(JSON.stringify(gu.layoutOf(root, groups, 'g2')));
  assert.equal(saved.v, 1);
  assert.deepEqual(saved.root.s, [0.3, 0.7]);
  assert.deepEqual(saved.root.k[0].tabs[2], { p: '/w/c.go', k: 'review', pv: 1 });
  assert.equal(saved.root.k[1].ak, 'review');
  const back = gu.validLayout(saved);
  assert.equal(back.active, 'g2');
  assert.deepEqual(gu.leaves(back.root), ['g1', 'g2']);
  const g1 = back.groups.get('g1');
  assert.equal(g1.active, '/w/b.go');
  assert.deepEqual(g1.tabs.map(t => [t.key, t.kind, t.pinned, t.preview]), [['/w/a.go', 'file', true, false], ['/w/b.go', 'file', false, false], ['review:/w/c.go', 'review', false, true]]);
  assert.deepEqual(g1.tabs[1].view, view);
  assert.deepEqual(g1.tabs[1].caret, [4, 2]);
  assert.equal(back.groups.get('g2').active, 'review:/w/c.go');
});

test('savedSpot is the visible tab of the saved active group, with its caret line', () => {
  const root = gu.split(gu.leaf('g1'), 'g1', 'h', 'g2');
  const groups = new Map([
    ['g1', { active: '/w/b.go', tabs: [{ key: '/w/a.go' }, { key: '/w/b.go', caret: [4, 2] }] }],
    ['g2', { active: 'review:/w/c.go', tabs: [{ key: 'review:/w/c.go', caret: [11, 0] }, { key: '/w/d.go' }] }],
  ]);
  const saved = l => JSON.parse(JSON.stringify(l));
  assert.deepEqual(gu.savedSpot(saved(gu.layoutOf(root, groups, 'g1'))), { path: '/w/b.go', kind: 'file', line: 4 });
  assert.deepEqual(gu.savedSpot(saved(gu.layoutOf(root, groups, 'g2'))), { path: '/w/c.go', kind: 'review', line: 11 });
  groups.set('g2', { active: '/w/d.go', tabs: [{ key: '/w/d.go' }] });
  assert.deepEqual(gu.savedSpot(saved(gu.layoutOf(root, groups, 'g2'))), { path: '/w/d.go', kind: 'file', line: null }, 'no caret kept');
  groups.set('g2', { active: null, tabs: [] });
  assert.equal(gu.savedSpot(saved(gu.layoutOf(root, groups, 'g2'))), null, 'an empty group');
  assert.equal(gu.savedSpot(null), null);
});

test('validLayout drops bad tab entries instead of failing (tabs: [null] used to crash boot)', () => {
  const saved = { v: 1, active: 'g1', root: { g: 'g1', a: '/w/gone.go', tabs: [null, 7, 'x', { p: 'relative.go' }, { p: '/w/a.go', k: 'weird' }, { p: '/w/a.go', v: [1] }, { p: '/w/a.go' }, { p: '/w/b.go', c: [-1, 2] }, { p: '/w/c.go', pv: 1 }, { p: '/w/d.go', pv: 1 }] } };
  const back = gu.validLayout(saved);
  const g = back.groups.get('g1');
  assert.deepEqual(g.tabs.map(t => t.key), ['/w/a.go', '/w/b.go', '/w/c.go', '/w/d.go']);
  assert.equal(g.tabs[0].view, null, 'an array is no view state');
  assert.equal(g.tabs[1].caret, null);
  assert.deepEqual(g.tabs.map(t => t.preview), [false, false, false, true], 'one preview tab per group');
  assert.equal(g.active, '/w/a.go', 'a missing active tab falls back to the first');
  assert.equal(gu.validLayout({ v: 1, active: 'g1', root: { g: 'g1', tabs: 'nope' } }).groups.get('g1').active, null);
});

test('validLayout rejects what Workbench never wrote', () => {
  for (const bad of [null, undefined, 1, 'x', [], {}, { v: 2, root: { g: 'g1' } }, { v: 1 }, { v: 1, root: [] },
    { v: 1, root: { g: 'evil', tabs: [] } }, { v: 1, root: { d: 'h', s: [1], k: [{ g: 'g1' }] } },
    { v: 1, root: { d: 'h', s: [0.5, 0.5], k: [{ g: 'g1' }, { g: 'g1' }] } }, { v: 1, root: { d: 'x', s: [0.5, 0.5], k: [{ g: 'g1' }, { g: 'g2' }] } }]) {
    assert.equal(gu.validLayout(bad), null, JSON.stringify(bad));
  }
  const many = { v: 1, active: 'nope', root: { g: 'g1', tabs: Array.from({ length: 30 }, (_, i) => ({ p: '/w/f' + i + '.go', pin: i === 29 ? 1 : undefined })) } };
  const g = gu.validLayout(many);
  assert.equal(g.active, 'g1');
  assert.equal(g.groups.get('g1').tabs.length, 20);
  assert.equal(g.groups.get('g1').tabs[0].key, '/w/f29.go', 'pinned tabs survive the cut');
});

test('migrate turns the old single tab strip into a layout of one group', () => {
  const m = gu.migrate([{ path: '/w/a.go', line: 10, col: 2 }, { path: '/w/b.go' }, { path: 'bad' }, { path: '/w/a.go' }, null], '/w/b.go');
  assert.deepEqual(m, { v: 1, active: 'g1', root: { g: 'g1', a: '/w/b.go', tabs: [{ p: '/w/a.go', c: [10, 2] }, { p: '/w/b.go', c: [0, 0] }] } });
  assert.equal(gu.validLayout(m).groups.get('g1').active, '/w/b.go');
  assert.equal(gu.migrate(null, null), null);
  assert.equal(gu.migrate([], null), null);
  assert.equal(gu.migrate([{ path: '/w/a.go' }], '/w/zz.go').root.a, '/w/a.go');
});

test('Copy Path formats: line spans, relative paths, deep links and GitHub links', () => {
  assert.deepEqual(gu.lineSpan({ startLine: 3, endLine: 3, endColumn: 9 }), [3, 3]);
  assert.deepEqual(gu.lineSpan({ startLine: 3, endLine: 6, endColumn: 1 }), [3, 5]);
  assert.deepEqual(gu.lineSpan({ startLine: 3, endLine: 6, endColumn: 4 }), [3, 6]);
  assert.equal(gu.spanText(4, 4), '4');
  assert.equal(gu.spanText(4, 9), '4-9');
  assert.equal(gu.relTo('/w/p/x/y.go', '/w/p'), 'x/y.go');
  assert.equal(gu.relTo('/w/p/x/y.go', '/w/p/'), 'x/y.go');
  assert.equal(gu.relTo('/w/px/y.go', '/w/p'), '/w/px/y.go');
  const gone = new Error('lstat /home/me/w/p/web/foo.js: no such file or directory');
  assert.equal(gu.openFailText('/home/me/w/p/web/foo.js', '/home/me/w/p', gone), "web/foo.js isn't in this worktree any more", 'no system call, no path on disk');
  assert.equal(gu.openFailText('/home/me/w/p/web/foo.js', '', gone), "foo.js isn't in this worktree any more", 'outside a project: the bare name');
  assert.equal(gu.openFailText('/w/p/a.bin', '/w/p', new Error('open /w/p/a.bin: permission denied')), 'Cannot open a.bin: permission denied');
  assert.equal(gu.openFailText('/w/p/d', '/w/p', new Error('is a directory')), 'Cannot open d: is a directory');
  assert.equal(gu.openFailText('/w/p/d', '/w/p', null), 'Cannot open d');
  assert.equal(gu.relTo('/w/p/y.go', null), '/w/p/y.go');
  assert.equal(gu.deepLink('http://h:1/', 'cb', '/w/p/a b.go', 7, 7, false), 'http://h:1/#p=cb&f=%2Fw%2Fp%2Fa+b.go&c=7');
  assert.equal(gu.deepLink('http://h:1/', 'cb', '/w/p/a.go', 7, 9, true), 'http://h:1/#p=cb&f=%2Fw%2Fp%2Fa.go&l=7-9');
  assert.equal(gu.githubLink('https://github.com/o/r/blob/abc/x.go', '/w/x.go', 3, 3), 'https://github.com/o/r/blob/abc/x.go#L3');
  assert.equal(gu.githubLink('https://github.com/o/r/blob/abc/x.go', '/w/x.go', 3, 8), 'https://github.com/o/r/blob/abc/x.go#L3-L8');
  assert.equal(gu.githubLink('https://github.com/o/r/blob/main/README.md', '/w/README.md', 2, 2), 'https://github.com/o/r/blob/main/README.md?plain=1#L2');
  assert.equal(gu.githubLink('https://github.com/o/r/blob/main/x.go', '/w/x.go', 0, 0), 'https://github.com/o/r/blob/main/x.go');
});

test('viewCursor reads the caret and selection from a saved Monaco view state', () => {
  const v = sel => ({ cursorState: [{ inSelectionMode: false, ...sel }] });
  assert.deepEqual(gu.viewCursor(v({ selectionStart: { lineNumber: 9, column: 1 }, position: { lineNumber: 4, column: 5 } })), { startLine: 4, endLine: 9, endColumn: 1, line: 4, column: 5, empty: false });
  assert.deepEqual(gu.viewCursor(v({ selectionStart: { lineNumber: 2, column: 3 }, position: { lineNumber: 2, column: 3 } })), { startLine: 2, endLine: 2, endColumn: 3, line: 2, column: 3, empty: true });
  assert.deepEqual(gu.viewCursor(v({ position: { lineNumber: 7, column: 1 } })), { startLine: 7, endLine: 7, endColumn: 1, line: 7, column: 1, empty: true });
  assert.equal(gu.viewCursor(null), null);
  assert.equal(gu.viewCursor({ cursorState: [] }), null);
  assert.equal(gu.viewCursor({ cursorState: [{ position: { lineNumber: 'x' } }] }), null);
});

test('the layout keeps a review tab where it was and the Markdown modes picked in file and review tabs', () => {
  const view = { cursorState: [{ inSelectionMode: false, selectionStart: { lineNumber: 40, column: 1 }, position: { lineNumber: 42, column: 7 } }], viewState: { scrollTop: 800, scrollLeft: 0 } };
  const groups = new Map([['g1', { active: 'review:/w/a.go', tabs: [
    { key: '/w/README.md', md: 'preview', view },
    { key: '/w/notes.md', md: 'source' },
    { key: '/w/b.go', md: 'split' },
    { key: 'review:/w/a.go', caret: [41, 6] },
    { key: 'review:/w/README.md', md: 'split' },
  ] }]]);
  const saved = JSON.parse(JSON.stringify(gu.layoutOf(gu.leaf('g1'), groups, 'g1')));
  assert.deepEqual(saved.root.tabs[3], { p: '/w/a.go', k: 'review', c: [41, 6] }, 'a review tab keeps its caret');
  assert.deepEqual(saved.root.tabs[4], { p: '/w/README.md', k: 'review', m: 'split' }, 'a review tab keeps its own Markdown mode, apart from the file tab’s');
  const back = gu.validLayout(saved).groups.get('g1');
  assert.equal(back.active, 'review:/w/a.go');
  assert.deepEqual(back.tabs.map(t => [t.key, t.md]), [['/w/README.md', 'preview'], ['/w/notes.md', 'source'], ['/w/b.go', 'split'], ['review:/w/a.go', null], ['review:/w/README.md', 'split']]);
  assert.deepEqual(back.tabs[0].view, view, 'caret, selection and scroll come back');
  assert.deepEqual(back.tabs[3].caret, [41, 6]);
});

test('validLayout drops bad Markdown modes and keeps the rest of the tab', () => {
  const saved = { v: 1, active: 'g1', root: { g: 'g1', a: '/w/a.md', tabs: [{ p: '/w/a.md', m: 'fancy', c: [1, 2] }, { p: '/w/b.md', m: 7 }, { p: '/w/c.md', k: 'review', m: 'split' },
    { p: '/w/d.md', m: 'split' }, { p: '/w/e.md', k: 'review', m: 'Diff' }] } };
  const g = gu.validLayout(saved).groups.get('g1');
  assert.deepEqual(g.tabs.map(t => [t.key, t.md, t.caret]), [['/w/a.md', null, [1, 2]], ['/w/b.md', null, null], ['review:/w/c.md', 'split', null], ['/w/d.md', 'split', null], ['review:/w/e.md', null, null]]);
});
