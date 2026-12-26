'use strict';
// changesutil.test.js: the pure parts of the Changes pane (web/changesutil.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../web/changesutil.js');

const mod = (start, end, gone = 0, more = 0) => ({ kind: 'mod', start, end, old: Array(gone).fill('x'), oldMore: more });
const add = n => ({ kind: 'add', start: 0, end: n - 1 });
const del = (at, gone) => ({ kind: 'del', start: at, end: at, old: Array(gone).fill('x') });
const file = (rel, status, changes, extra = {}) => ({ path: '/ws/' + rel, rel, status, changes, ...extra });
const GROUPS = [
  { repo: 'api', tracked: [file('api/README.md', 'M', [mod(3, 6)]), file('api/export.go', 'A', [add(96)])], deleted: [], untracked: [], count: 2 },
  { repo: 'web', tracked: [file('web/src/api.ts', 'M', [mod(5, 13, 1)])], deleted: [{ rel: 'web/src/old.ts', path: '/ws/web/src/old.ts' }], untracked: [file('web/notes.txt', 'A', [add(2)], { untracked: true })], count: 3 },
];
const STOPS = [{ path: '/ws/api/README.md', rel: 'api/README.md', key: 'a' }, { path: '/ws/api/export.go', rel: 'api/export.go', key: 'b' }, { path: '/ws/web/src/api.ts', rel: 'web/src/api.ts', key: 'c' },
  { path: '/ws/web/src/api.ts', rel: 'web/src/api.ts', key: 'd' }, { path: '/ws/web/notes.txt', rel: 'web/notes.txt', key: 'e' }];

test('letter is the one mark of a file\'s status', () => {
  const cases = [[{ status: 'A' }, false, 'A'], [{ status: 'M' }, false, 'M'], [{ status: 'R100' }, false, 'R'], [{ status: 'A', untracked: true }, false, 'U'], [{ status: 'M' }, true, 'D'], [{}, false, 'M'], [{ status: '?' }, false, 'M'], [null, false, 'M']];
  for (const [f, deleted, want] of cases) assert.equal(U.letter(f, deleted), want, JSON.stringify(f));
});

test('size counts the lines added and removed from the runs, or takes the server\'s counts', () => {
  const cases = [[{ changes: [add(96)] }, [96, 0]], [{ changes: [mod(5, 13, 1)] }, [9, 1]], [{ changes: [mod(0, 0, 1), mod(39, 40)] }, [3, 1]], [{ changes: [del(4, 3)] }, [0, 3]], [{ changes: [mod(1, 1, 2, 5)] }, [1, 7]],
    [{ adds: 2, dels: 1, changes: [] }, [2, 1]], [{ changes: [] }, [0, 0]], [null, [0, 0]]];
  for (const [f, [adds, dels]] of cases) assert.deepEqual(U.size(f), { adds, dels }, JSON.stringify(f));
});

test('statText words a size at the right of a row', () => {
  const cases = [[{ adds: 96, dels: 0 }, '+96'], [{ adds: 9, dels: 1 }, '+9 −1'], [{ adds: 0, dels: 4 }, '−4'], [{ adds: 0, dels: 0 }, ''], [{ adds: 1200, dels: 0 }, '+' + (1200).toLocaleString()]];
  for (const [sz, want] of cases) assert.equal(U.statText(sz), want);
});

test('fileModel is a row: letter, name, its folder in the repo, its stat', () => {
  assert.deepEqual(U.fileModel(file('web/src/invoices/ExportButton.tsx', 'A', [add(41)]), 'web'), { letter: 'A', word: 'added', name: 'ExportButton.tsx', dir: 'src/invoices', rel: 'web/src/invoices/ExportButton.tsx', adds: 41, dels: 0, stat: '+41' });
  assert.deepEqual(U.fileModel(file('api/main.go', 'M', [mod(1, 2, 1)]), 'api'), { letter: 'M', word: 'modified', name: 'main.go', dir: '', rel: 'api/main.go', adds: 2, dels: 1, stat: '+2 −1' });
  assert.deepEqual(U.fileModel({ rel: 'web/src/old.ts', path: '/ws/web/src/old.ts' }, 'web', true), { letter: 'D', word: 'deleted', name: 'old.ts', dir: 'src', rel: 'web/src/old.ts', adds: 0, dels: 0, stat: '' });
  assert.equal(U.fileModel({ rel: 'api/gone.go', dels: 12 }, 'api', true).stat, '−12');
  assert.equal(U.fileModel(file('README.md', 'M', []), '').dir, '');
});

test('rows are a label per repo, then its files: tracked, deleted, unversioned', () => {
  const rows = U.rows(GROUPS);
  assert.deepEqual(rows.map(r => [r.kind, r.key, r.kind === 'file' ? r.deleted : r.open]), [['repo', 'r:api', true], ['file', 'f:/ws/api/README.md', false], ['file', 'f:/ws/api/export.go', false],
    ['repo', 'r:web', true], ['file', 'f:/ws/web/src/api.ts', false], ['file', 'd:/ws/web/src/old.ts', true], ['file', 'f:/ws/web/notes.txt', false]]);
  assert.deepEqual(U.rows(GROUPS, new Set(['r:web'])).map(r => r.key), ['r:api', 'f:/ws/api/README.md', 'f:/ws/api/export.go', 'r:web']);
  assert.deepEqual(U.rows(null), []);
});

test('fileCounts, fileState and toReview follow the review marks', () => {
  const counts = U.fileCounts(STOPS, new Set(['a', 'c']));
  assert.deepEqual([...counts], [['/ws/api/README.md', { total: 1, done: 1 }], ['/ws/api/export.go', { total: 1, done: 0 }], ['/ws/web/src/api.ts', { total: 2, done: 1 }], ['/ws/web/notes.txt', { total: 1, done: 0 }]]);
  assert.deepEqual(['api/README.md', 'api/export.go', 'web/src/api.ts'].map(rel => U.fileState(counts, { path: '/ws/' + rel })), ['ok', 'open', 'open']);
  assert.deepEqual([U.toReview(counts, { path: '/ws/api/README.md' }), U.toReview(counts, { path: '/ws/web/src/api.ts' }), U.toReview(counts, { path: '/ws/web/src/old.ts' }, true), U.toReview(counts, { path: '/ws/none' })], [false, true, false, false]);
});

test('the chips filter the groups and count their files', () => {
  const counts = U.fileCounts(STOPS, new Set(['a'])), opts = { counts, commented: f => f.rel === 'web/src/api.ts' };
  const names = gs => gs.map(g => [g.repo, [...g.tracked, ...g.deleted, ...g.untracked].map(f => f.rel), g.count]);
  assert.deepEqual(names(U.filtered(GROUPS, 'all', opts)), names(GROUPS));
  assert.deepEqual(names(U.filtered(GROUPS, 'review', opts)), [['api', ['api/export.go'], 1], ['web', ['web/src/api.ts', 'web/notes.txt'], 2]]);
  assert.deepEqual(names(U.filtered(GROUPS, 'commented', opts)), [['web', ['web/src/api.ts'], 1]]);
  assert.deepEqual(U.chips(GROUPS, 'review', opts).map(c => [c.id, c.label, c.count, c.on]), [['all', 'Every file', '', false], ['review', 'To review', 3, true], ['commented', 'Commented', 1, false]]);
  assert.deepEqual(U.chips(GROUPS, 'nope', { counts: new Map() }).map(c => [c.count, c.on]), [['', true], ['', false], ['', false]]);
  assert.equal(U.countFiles(GROUPS), 5);
});

test('progress counts FILES, the one unit of the pane, and segs draw one per file', () => {
  const counts = U.fileCounts(STOPS, new Set(['a', 'c', 'd']));
  const pg = U.progress(GROUPS, counts);
  assert.deepEqual([pg.done, pg.total, pg.deleted, pg.text], [2, 4, 1, '2 of 4 files reviewed']);
  assert.equal(pg.tip, '2 of 4 files reviewed; 1 deleted file has nothing to review');
  assert.deepEqual([...pg.byRepo], [['api', { done: 1, total: 2, deleted: 0 }], ['web', { done: 1, total: 2, deleted: 1 }]]);
  // a repo's count is its rows: the files to review plus the deleted ones
  for (const g of GROUPS) { const r = pg.byRepo.get(g.repo); assert.equal(r.total + r.deleted, U.rows([g]).length - 1); }
  assert.deepEqual([U.progress([], new Map()).text, U.progress([{ repo: 'x', deleted: [{ path: '/a' }] }], new Map()).text], ['', '1 deleted, nothing to review']);
  assert.equal(U.progress([{ repo: 'x', tracked: [file('x/a', 'M', [])] }], new Map()).text, '0 of 1 file reviewed');
  assert.deepEqual([U.repoCount({ done: 1, total: 4, deleted: 0 }), U.repoCount({ done: 0, total: 2, deleted: 1 }), U.repoCount({ done: 0, total: 0, deleted: 2 }), U.repoCount(null)], ['1 of 4', '0 of 2 +1 deleted', '2 deleted', '']);
});

test('tabs carry the files of each scope where known', () => {
  assert.deepEqual(U.tabs(false, { all: 8, local: 3 }).map(t => [t.id, t.label, t.count, t.on]), [['all', 'All', 8, true], ['local', 'Uncommitted', 3, false]]);
  assert.deepEqual(U.tabs(true, { local: 0 }).map(t => [t.count, t.on]), [['', false], [0, true]]);
});

test('cutBranch keeps the key, cutting only where a word ends', () => {
  const ink = s => s.length * 7;
  const cases = [
    [['devuser/KEY-1145', 200], 'devuser/KEY-1145'],
    [['devuser/KEY-1145', 90], '…/KEY-1145'],
    [['me/feature/KEY-1145', 120], 'me…/KEY-1145'],
    [['devuser/KEY-1145', 60], ''],
    [['devuser/KEY-1145-partner-admin', 200], '…/KEY-1145-partner-admin'],
    [['devuser/KEY-1145-partner-admin', 150], '…/KEY-1145-partner…'],
    [['devuser/KEY', 60], '…/KEY'],
    [['main-feature', 50], 'main…'],
    // W122d: never ending inside the ticket key ("…/PROJ…"): the key whole or nothing
    [['me/PROJ-12-stream-the-invoice-export-rows-by-cursor', 70], '…/PROJ-12…'],
    [['me/PROJ-12-stream-the-invoice-export-rows-by-cursor', 69], ''],
    [['me/PROJ-12', 40], ''],
    // with no key the last part keeps its word cuts
    [['me/nt-make-the-csv-export', 70], '…/nt-make…'],
    // not even a first word fits: '' (the head shows the branch's icon alone)
    [['devuser/KEY-1145', 30], ''],
    [['devuser/KEY', 30], ''],
    [['main', 20], ''],
  ];
  for (const [[b, room], want] of cases) assert.equal(U.cutBranch(b, room, ink), want, `${b} in ${room}`);
  // W122c2: the base by whole words, its last part kept while it fits
  const bases = [
    [['origin/main', 200], 'origin/main'],
    [['origin/team/feature/main', 140], 'origin/team/…/main'],
    [['origin/team/feature/main', 100], 'origin/…/main'],
    [['origin/team/feature/main', 60], '…/main'],
    [['origin/release-2', 90], '…/release-2'],
    [['origin/release-2', 70], '…/release…'],
    [['origin/release-2', 40], ''],
    [['release-2026-12', 70], 'release…'],
    [['main', 20], ''],
  ];
  for (const [[b, room], want] of bases) assert.equal(U.cutBase(b, room, ink), want, `base ${b} in ${room}`);
  assert.deepEqual([U.pullLabel(), U.pullLabel(true), U.pullLabel(false, true), U.pullLabel(true, true)], ['Pull', 'Pull queued', 'Pulling…', 'Pulling…']);
  assert.equal(U.most([{ adds: 3, dels: 1 }, { adds: 96, dels: 0 }, {}]), 96);
});

test('summaryLine: the collapsed line, the files reviewed of all', () => {
  const pg = U.progress(GROUPS, U.fileCounts(STOPS, new Set(['a'])));
  assert.deepStrictEqual([pg, U.progress([], new Map()), null].map(U.summaryLine), ['1 of 4 reviewed', '', '']);
});

test('roundEmptyText: a diff of rounds that touched no file says only that', () => {
  assert.deepStrictEqual([{ from: 1, to: 2 }, { from: 0, to: 1 }, { from: 2, to: 0 }, { from: 0, to: 0 }, null].map(U.roundEmptyText),
    ['Round 2 changed no files since round 1', 'Round 1 changed no files against the base', 'No files changed since round 2', 'No files changed', 'No files changed']);
});

test('fileProgress and repoFiles: the pane counts in one unit, files', () => {
  const U = require('../web/changesutil.js');
  const stops = [{ key: 'a', path: '/x/a.go' }, { key: 'b', path: '/x/a.go' }, { key: 'c', path: '/x/b.go' }, { key: 'd', path: '/y/c.go' }];
  assert.deepStrictEqual(U.fileProgress(stops, new Set(['a', 'c'])), { done: 1, total: 3, changes: 4, text: '1 of 3 files reviewed' });
  assert.deepStrictEqual(U.fileProgress(stops, new Set(), 5).text, '0 of 5 files reviewed');
  assert.deepStrictEqual(U.fileProgress([{ key: 'a', path: '/x/a.go' }], new Set(['a'])).text, '1 of 1 file reviewed');
  assert.strictEqual(U.fileProgress([], new Set()).text, '');
  const counts = U.fileCounts(stops, new Set(['a', 'b', 'd']));
  assert.deepStrictEqual([U.repoFiles(counts, ['/x/a.go', '/x/b.go']), U.repoFiles(counts, ['/y/c.go']), U.repoFiles(new Map(), ['/z/d.go', '/z/e.go']), U.repoFiles(counts, [])], ['1 of 2', '1 of 1', '2', '']);
});

test('twins: the names more than one path ends in, whose rows keep their folder', () => {
  assert.deepStrictEqual([...U.twins(['/w/src/a/index.ts', '/w/src/b/index.ts', '/w/src/b/view.ts', '/w/index.ts'])], ['index.ts']);
  assert.deepStrictEqual([...U.twins(['/w/a.go', '/w/b.go'])], []);
  assert.deepStrictEqual([...U.twins()], []);
});

test('cutName: a long name is cut in its middle, the tail starting at a boundary; a name the room holds is whole', () => {
  const m = t => t.length * 10, cut = (n, room) => U.cutName(n, room, m);
  assert.deepStrictEqual([cut('api.ts', 200), cut('', 200), cut(null, 200), cut('ExportButton.test.tsx', 210)], [['api.ts', '', ''], ['', '', ''], ['', '', ''], ['ExportButton.test.tsx', '', '']]);
  // snake: after the underscore, the longest tail within 60% of the room after the "…"
  assert.deepStrictEqual(cut('very_long_formatter_name_for_columns_of_invoices.go', 300), ['very_long_forma', 'tter_name_for_columns_', 'of_invoices.go']);
  assert.deepStrictEqual(cut('very_long_formatter_name_for_columns_of_payments.go', 300)[2], 'of_payments.go');
  // kebab, a path, a camelCase hump, a dot
  assert.deepStrictEqual(cut('some-really-long-kebab-file-name-here.css', 200)[2], 'here.css');
  assert.deepStrictEqual(cut('internal/featureflags/handlers/list.go', 200)[2], 'list.go');
  assert.deepStrictEqual(cut('AdminApprovalFeatureFlag.go', 180), ['AdminAppro', 'valFeature', 'Flag.go']);
  assert.deepStrictEqual(cut('AdminApprovalFeatureFlagHandler.go', 120)[2], '.go');
  // no boundary at all: the last characters 40% of the room holds
  assert.deepStrictEqual(cut('abcdefghijklmnopqrstuvwxyz', 110), ['abcdef', 'ghijklmnopqrstuv', 'wxyz']);
  // every part put back is the name, and what is drawn fits the room
  for (const [n, room] of [['very_long_formatter_name_for_columns_of_invoices.go', 300], ['AdminApprovalFeatureFlag.go', 180], ['abcdefghijklmnopqrstuvwxyz', 110]]) {
    const [h, mid, t] = cut(n, room);
    assert.strictEqual(h + mid + t, n);
    assert.ok(m(h + '…' + t) <= room && mid.length > 0);
  }
  assert.deepStrictEqual(U.tailStarts('a/b_c-d.goX'), [2, 4, 6, 7, 10]);
});

test('shortFoot: a foot label too wide for the foot drops what it adds after its " · " (Z7-25)', () => {
  for (const [label, want] of [['Send round 3 · 12 comments…', 'Send round 3…'], ['Send round 2 · 1 comment', 'Send round 2'], ['Approve & open draft PRs…', 'Approve & open draft PRs…'], ['', '']]) assert.strictEqual(U.shortFoot(label), want, label);
});
