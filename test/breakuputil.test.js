// Tests for web/breakuputil.js, the pure helpers of Break Up Changes: the plan made from the changes
// and from a proposal, moving files and editing pieces, what each piece will be, what stands in the
// way, the words, the request and how it went. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/breakuputil.js');

const file = (path, status = 'M', add = 1, del = 0) => ({ path, repo: path.split('/')[0], status, add, del });
const CHANGES = {
  ws: '/home/me/code/spaces/ACME-12', key: 'ACME-12', root: '/home/me/code/spaces/ACME-12-stack', groups: ['G3'], next: 'G4', prefix: 'me/ACME-12-',
  repos: [{ repo: 'api', branch: 'me/ACME-12', base: 'origin/main', fork: 'abc1234', files: 3 }, { repo: 'web', branch: 'me/ACME-12', base: 'origin/main', fork: 'def5678', files: 2 }],
  files: [file('api/a.go', 'A', 10), file('api/b.go', 'M', 3, 2), file('api/c.go', 'D', 0, 7), file('web/x.js', 'A', 4), file('web/y.js', 'M', 1, 1)],
};

test('a fresh plan leaves every file; a proposal keeps known files once and leaves the rest', () => {
  assert.deepStrictEqual(u.fresh(CHANGES), { pieces: [], left: ['api/a.go', 'api/b.go', 'api/c.go', 'web/x.js', 'web/y.js'] });
  const plan = u.fromProposal(CHANGES, { pieces: [
    { title: 'Cache', files: ['api/a.go', 'nope', 'api/a.go', 'web/x.js'], why: 'w' },
    { title: 'Empty', files: ['api/a.go'] },
    { title: 'Store', files: ['api/b.go'] },
  ] });
  assert.deepStrictEqual(plan, { pieces: [{ title: 'Cache', files: ['api/a.go', 'web/x.js'], why: 'w' }, { title: 'Store', files: ['api/b.go'], why: '' }], left: ['api/c.go', 'web/y.js'] });
});

test('moving files keeps the changes\' order; removing a piece leaves its files; pieces reorder', () => {
  let plan = u.addPiece(CHANGES, u.fresh(CHANGES), 'One', ['web/y.js', 'api/a.go']);
  assert.deepStrictEqual(plan.pieces[0].files, ['api/a.go', 'web/y.js']);
  assert.deepStrictEqual(plan.left, ['api/b.go', 'api/c.go', 'web/x.js']);
  plan = u.addPiece(CHANGES, plan, 'Two');
  plan = u.move(CHANGES, plan, ['web/y.js', 'api/c.go'], 1);
  assert.deepStrictEqual(plan.pieces.map(p => p.files), [['api/a.go'], ['api/c.go', 'web/y.js']]);
  plan = u.move(CHANGES, plan, ['api/a.go'], -1);
  assert.deepStrictEqual(plan.left, ['api/a.go', 'api/b.go', 'web/x.js']);
  plan = u.shiftPiece(plan, 1, -1);
  assert.deepStrictEqual(plan.pieces.map(p => p.title), ['Two', 'One']);
  assert.strictEqual(u.shiftPiece(plan, 0, -1), plan, 'the first cannot go earlier');
  plan = u.removePiece(CHANGES, plan, 0);
  assert.deepStrictEqual(plan, { pieces: [{ title: 'One', files: [], why: '' }], left: ['api/a.go', 'api/b.go', 'api/c.go', 'web/x.js', 'web/y.js'] });
  assert.deepStrictEqual(u.retitle(plan, 0, 'Uno').pieces[0].title, 'Uno');
});

test('slugs and ids follow the server', () => {
  assert.strictEqual(u.slugOf('Add the token cache'), 'add-the-token-cache');
  assert.strictEqual(u.slugOf('  Fix: API/v2 (beta)'), 'fix-api-v2-beta');
  assert.strictEqual(u.slugOf('Move every widget sync handler into its own package now'), 'move-every-widget-sync-handler-into-its');
  assert.strictEqual(u.slugOf('!!!'), '');
  assert.deepStrictEqual(u.groupIds(CHANGES, 2), ['G4', 'G5']);
  assert.deepStrictEqual(u.groupIds({ next: 'G1', groups: ['G2'] }, 2), ['G1', 'G3']);
});

test('a preview names each piece\'s group, branch and bases: stacked chains per repo, separate starts on the base', () => {
  const plan = { pieces: [{ title: 'Cache', files: ['api/a.go', 'web/x.js'] }, { title: 'Cache', files: ['api/b.go'] }, { title: '', files: ['web/y.js'] }], left: ['api/c.go'] };
  const stacked = u.preview(CHANGES, plan, u.STACKED);
  assert.deepStrictEqual(stacked.map(p => [p.id, p.branch, p.repos.map(r => `${r.repo}:${r.base}`).join(' ')]), [
    ['G4', 'me/ACME-12-cache', 'api:origin/main web:origin/main'],
    ['G5', 'me/ACME-12-cache-2', 'api:G4'],
    ['G6', '', 'web:G4'], // no title yet: no branch is named, never one it will not get
  ]);
  assert.deepStrictEqual([stacked[0].files, stacked[0].add, stacked[0].del], [2, 14, 0]);
  const separate = u.preview(CHANGES, plan, u.SEPARATE);
  assert.ok(separate.every(p => p.repos.every(r => r.on === '' && r.base === 'origin/main')));
});

test('check names what is in the way', () => {
  assert.strictEqual(u.check({ pieces: [], left: [] }), 'Add a group first');
  assert.match(u.check({ pieces: [{ title: 'A', files: ['x'] }, { title: 'B', files: [] }] }), /^Group 2 has no files/);
  assert.match(u.check({ pieces: [{ title: '  ', files: ['x'] }] }), /^Group 1 needs a title/);
  assert.deepStrictEqual(u.blocker({ pieces: [{ title: 'A', files: ['x'] }, { title: ' ', files: ['y'] }] }), { why: 'Group 2 needs a title: it is the commit\'s subject', at: 1, field: 'title' });
  assert.deepStrictEqual([u.blocker({ pieces: [{ title: 'A', files: [] }] }).field, u.blocker({ pieces: [{ title: 'A', files: ['x'] }] })], ['files', { why: '', at: -1, field: '' }]);
  assert.match(u.check({ pieces: [{ title: 'x'.repeat(121), files: ['x'] }] }), /longer than 120/);
  assert.strictEqual(u.check({ pieces: [{ title: 'A', files: ['x'] }] }), '');
});

test('the words: summary and plan text', () => {
  assert.strictEqual(u.summary(CHANGES), '5 files in api, web · +18 −10 · against origin/main');
  const plan = { pieces: [{ title: 'A', files: ['api/a.go'] }, { title: 'B', files: ['api/b.go'] }], left: ['api/c.go'] };
  assert.strictEqual(u.planText(CHANGES, plan, u.STACKED), 'Creates 2 groups (G4–G5), each on a branch off the group before it, one commit each. 1 file in no group stays in the workspace alone. The workspace itself stays as it is.');
  assert.match(u.planText(CHANGES, { pieces: [plan.pieces[0]], left: [] }, u.SEPARATE), /^Creates 1 group \(G4\), on a branch of its own, one commit each\. The workspace/);
  assert.match(u.planText(CHANGES, { pieces: [], left: [] }, u.STACKED), /Suggest groups/);
});

test('the request trims titles; the outcome reads success and refusals', () => {
  assert.deepStrictEqual(u.body('/w', 'stacked', { pieces: [{ title: ' A ', files: ['x'], why: 'w' }], left: ['y'] }), { ws: '/w', mode: 'stacked', pieces: [{ title: 'A', files: ['x'] }] });
  const ok = u.outcome({ ok: true, status: 200, json: { groups: [{ id: 'G4' }], notes: ['n'] } });
  assert.deepStrictEqual([ok.ok, ok.groups.length, ok.notes], [true, 1, ['n']]);
  const refused = u.outcome({ ok: false, status: 409, json: { error: 'taken', collisions: ['api: b'] } });
  assert.deepStrictEqual([refused.ok, refused.error, refused.collisions], [false, 'taken', ['api: b']]);
  assert.strictEqual(u.outcome({ ok: false, status: 0, json: null, text: 'offline' }).error, 'offline');
});

test('ranges and where Break Up is offered', () => {
  assert.deepStrictEqual(u.rangeOf(['a', 'b', 'c', 'd'], 'c', 'a'), ['a', 'b', 'c']);
  assert.deepStrictEqual(u.rangeOf(['a', 'b'], 'z', 'b'), ['b']);
  assert.strictEqual(u.offered('/home/me/code/spaces/ACME-12', '~/code/spaces', false), true);
  assert.strictEqual(u.offered('/home/me/code/spaces/ACME-12', '~/code/spaces', true), false, 'a group');
  assert.strictEqual(u.offered('/home/me/code/spaces/ACME-12-stack/G1', '~/code/spaces', false), false);
  assert.strictEqual(u.offered('/home/me/src/web', '~/code/spaces', false), false, 'not in spaces');
  assert.strictEqual(u.offered('/home/me/src/web', '', false), true, 'spaces unknown');
  // a3-33: a home folder that is not /Users/x or /home/x still matches a spaces folder written with ~
  assert.strictEqual(u.offered('/private/var/qa/world/home/code/spaces/ACME-12', '~/code/spaces', false), true);
  assert.strictEqual(u.offered('/srv/spaces/ACME-12', '/srv/spaces/', false), true, 'a spaces folder written whole');
  assert.strictEqual(u.offered('/srv/other/ACME-12', '/srv/spaces', false), false);
  assert.strictEqual(u.offered('/code/spaces/ACME-12', '~/code/spaces', false), false, 'no home folder before it');
  assert.deepStrictEqual([u.whyNot('/home/me/code/spaces/ACME-12', '~/code/spaces', false), u.whyNot('', '', false)], ['', 'Open a workspace first']);
  assert.match(u.whyNot('/home/me/code/spaces/ACME-12-stack/G1', '~/code/spaces', true), /already split/);
  assert.match(u.whyNot('/home/me/src/web', '~/code/spaces', false), /spaces folder/);
});

test('a ticket with PRs is not broken up', () => {
  const why = 'KEY-1 already has PRs: a change is broken up before its first PR';
  for (const [args, want] of [
    [['/h/spaces/KEY-1', '/h/spaces', false, 2, 'KEY-1'], why],
    [['/h/spaces/KEY-1', '/h/spaces', false, 0, 'KEY-1'], ''],
    [['/h/spaces/KEY-1', '/h/spaces', false, 1, ''], 'This ticket already has PRs: a change is broken up before its first PR'],
    [['/h/spaces/KEY-1-stack/G1', '/h/spaces', false, 2, 'KEY-1'], 'A group is already split: break up the ticket\'s own space'],
  ]) assert.strictEqual(u.whyNot(...args), want, JSON.stringify(args));
  assert.deepStrictEqual([u.offered('/h/spaces/KEY-1', '/h/spaces', false, 2, 'KEY-1'), u.offered('/h/spaces/KEY-1', '/h/spaces', false, 0, 'KEY-1')], [false, true]);
});

test('the groups are read out of the answer as it streams, cut short anywhere', () => {
  const ANSWER = 'Here is the split:\n```json\n{"pieces": [{"title": "Add the  token cache", "files": ["api/a.go", "api/b.go"], "why": "x"}, ' +
    '{"title": "Use the \\"cache\\" in the UI", "files": ["web/x.js"], "n": 2, "ok": true}], "note": "Cache first,\\nthen the UI."}\n```';
  const upTo = s => ANSWER.slice(0, ANSWER.indexOf(s) + s.length);
  const g = (id, title, files, forming) => ({ id, title, files, forming });
  for (const [label, text, want] of [
    ['no answer yet', '', null],
    ['words before the answer', 'Here is the split:\n```json\n', null],
    ['the answer begins', upTo('{"pieces": ['), { groups: [], note: '' }],
    ['a title cut short: no count before its files', upTo('"Add the  tok'), { groups: [g('G4', 'Add the tok', null, true)], note: '' }],
    ['a key cut short: no count', upTo('"fil'), { groups: [g('G4', 'Add the token cache', null, true)], note: '' }],
    ['the key whole, its list not begun: no count', upTo('"files":'), { groups: [g('G4', 'Add the token cache', null, true)], note: '' }],
    ['its list begun: counted from 0', upTo('"files": ['), { groups: [g('G4', 'Add the token cache', 0, true)], note: '' }],
    ['a file cut short counts', upTo('"api/b'), { groups: [g('G4', 'Add the token cache', 2, true)], note: '' }],
    ['a list cut after a comma', upTo('"api/a.go",'), { groups: [g('G4', 'Add the token cache', 1, true)], note: '' }],
    ['the first group closed', upTo('"why": "x"}'), { groups: [g('G4', 'Add the token cache', 2, false)], note: '' }],
    ['an escape cut in half', upTo('"Use the \\'), { groups: [g('G4', 'Add the token cache', 2, false), g('G5', 'Use the', null, true)], note: '' }],
    ['a number cut short is left out', upTo('"n": 2'), { groups: [g('G4', 'Add the token cache', 2, false), g('G5', 'Use the "cache" in the UI', 1, true)], note: '' }],
    ['the note streaming', upTo('"Cache first,\\nthen'), { groups: [g('G4', 'Add the token cache', 2, false), g('G5', 'Use the "cache" in the UI', 1, false)], note: 'Cache first, then' }],
    ['the whole answer, its fence after', ANSWER, { groups: [g('G4', 'Add the token cache', 2, false), g('G5', 'Use the "cache" in the UI', 1, false)], note: 'Cache first, then the UI.' }],
    ['no JSON after its start', '{"pieces": [ oops', null],
    ['a key that is no string', '{"pieces": [{title: "x"}]}', null],
  ]) assert.deepStrictEqual(u.forming(CHANGES, text), want, label);
});

// a file split across groups: api/b.go has three changes, web/y.js one (it moves whole, as a file of
// one change does), the rest move whole for their reasons
const hunk = (id, n, nw, add, del, old = [nw[0], del]) => ({ id, n, old, new: nw, add, del, head: '', cut: false });
const SPLIT = { ...CHANGES, files: CHANGES.files.map(f => (f.path === 'api/b.go' ? { ...f, add: 3, del: 2, hunks: [hunk('h1', 1, [4, 1], 1, 0), hunk('h2', 2, [20, 3], 2, 1), hunk('h3', 3, [40, 0], 0, 1)] }
  : f.path === 'web/y.js' ? { ...f, hunks: [hunk('h9', 1, [2, 1], 1, 1)] } : f)) };
const B = id => `api/b.go#${id}`;

test('a file that can be split is a unit per change; the rest are their paths', () => {
  assert.deepStrictEqual(u.unitsOf(SPLIT), ['api/a.go', B('h1'), B('h2'), B('h3'), 'api/c.go', 'web/x.js', 'web/y.js']);
  assert.deepStrictEqual([u.splittable(SPLIT.files[1]), u.splittable(SPLIT.files[4]), u.splittable(SPLIT.files[0])], [true, false, false]);
  assert.deepStrictEqual([u.pathOf(SPLIT, B('h2')), u.hunkOf(SPLIT, B('h2')).n, u.hunkOf(SPLIT, 'api/a.go')], ['api/b.go', 2, null]);
  assert.deepStrictEqual(u.fresh(SPLIT).left, u.unitsOf(SPLIT));
});

test('moving changes: a file held in part shows its share; all of it back in one place folds back to a whole row', () => {
  let plan = u.addPiece(SPLIT, u.fresh(SPLIT), 'One', ['api/a.go', B('h2')]);
  const one = u.rows(SPLIT, plan.pieces[0].files);
  assert.deepStrictEqual(one.map(r => [r.path, r.whole, r.held.map(x => x.ref), r.of]), [['api/a.go', true, [], 0], ['api/b.go', false, ['h2'], 3]]);
  assert.deepStrictEqual(u.totals(SPLIT, plan.pieces[0].files), { files: 2, add: 12, del: 1 }, 'a group adds up its share');
  assert.deepStrictEqual(u.totals(SPLIT, plan.left), { files: 4, add: 6, del: 9 });
  assert.deepStrictEqual(u.whereElse(SPLIT, plan, 'api/b.go', 0), [{ at: -1, id: 'Not in a group' }]);
  assert.deepStrictEqual(u.whereElse(SPLIT, plan, 'api/b.go', -1), [{ at: 0, id: 'G4' }]);
  plan = u.move(SPLIT, plan, [B('h1'), B('h3')], 0);
  assert.deepStrictEqual(plan.pieces[0].files, ['api/a.go', B('h1'), B('h2'), B('h3')], 'in the changes\' order');
  assert.deepStrictEqual(u.rows(SPLIT, plan.pieces[0].files).map(r => [r.path, r.whole]), [['api/a.go', true], ['api/b.go', true]]);
  assert.deepStrictEqual(u.whereElse(SPLIT, plan, 'api/b.go', 0), []);
});

test('the request names a file held whole under files and one held in part under hunks, by id', () => {
  const plan = { pieces: [{ title: ' One ', files: ['api/a.go', B('h1'), B('h3')] }, { title: 'Two', files: [B('h2'), 'web/y.js'] }, { title: 'All', files: ['web/x.js'] }], left: ['api/c.go'] };
  assert.deepStrictEqual(u.body('/w', 'separate', plan, SPLIT), { ws: '/w', mode: 'separate', pieces: [
    { title: 'One', files: ['api/a.go'], hunks: { 'api/b.go': ['h1', 'h3'] } }, { title: 'Two', files: ['web/y.js'], hunks: { 'api/b.go': ['h2'] } }, { title: 'All', files: ['web/x.js'] }] });
  assert.deepStrictEqual(u.body('/w', 'stacked', { pieces: [{ title: 'A', files: [B('h1'), B('h2'), B('h3')] }], left: [] }, SPLIT, true),
    { ws: '/w', mode: 'stacked', dry: true, pieces: [{ title: 'A', files: ['api/b.go'] }] }, 'every change of a file is the file');
  assert.deepStrictEqual([u.splits(SPLIT, plan), u.splits(SPLIT, u.fresh(SPLIT))], [true, false]);
});

test('a proposal names changes by id; a file named whole takes what is left of it', () => {
  const plan = u.fromProposal(SPLIT, { pieces: [
    { title: 'One', files: ['api/a.go'], hunks: { 'api/b.go': ['h2', 'nope'], 'web/y.js': ['h9'], 'gone.go': ['h1'] } },
    { title: 'Two', files: ['api/b.go'] },
  ] });
  assert.deepStrictEqual(plan.pieces.map(p => p.files), [['api/a.go', B('h2'), 'web/y.js'], [B('h1'), B('h3')]]);
  assert.deepStrictEqual(plan.left, ['api/c.go', 'web/x.js']);
});

test('the words: what is selected, where a change is, its name read out', () => {
  assert.deepStrictEqual([u.unitWords(SPLIT, ['api/a.go', 'web/x.js', B('h1'), B('h2')]), u.unitWords(SPLIT, [B('h1'), B('h2'), B('h3')]), u.unitWords(SPLIT, [B('h3')])],
    ['2 files and 2 changes', '1 file', '1 change']);
  assert.deepStrictEqual([u.linesOf(hunk('a', 1, [13, 1], 1, 0)), u.linesOf(hunk('a', 1, [42, 9], 9, 0)), u.linesOf(hunk('a', 1, [40, 0], 0, 3, [40, 3]))], ['line 13', 'lines 42–50', 'removes lines 40–42']);
  assert.strictEqual(u.unitLabel(SPLIT, B('h2'), 'G11'), 'Change 2 of 3 in b.go, lines 20 to 22, in G11');
  const plan = { pieces: [{ title: 'A', files: [B('h1')] }], left: [B('h2'), B('h3')] };
  assert.match(u.planText(SPLIT, plan, u.STACKED), / 2 changes in no group stay in the workspace alone\./);
});

test('read again under a plan: known changes stay put, gone ones go, new ones are left', () => {
  const plan = { pieces: [{ title: 'A', files: ['api/a.go', B('h1')] }, { title: 'B', files: [B('h2'), 'web/x.js'] }, { title: 'C', files: ['web/y.js'] }], left: [B('h3'), 'api/c.go'] };
  const files = SPLIT.files.map(f => (f.path === 'api/b.go' ? { ...f, hunks: [f.hunks[0], { ...f.hunks[1], id: 'h2b' }, f.hunks[2], hunk('h4', 4, [60, 1], 1, 0)] }
    : f.path === 'web/y.js' ? { ...f, hunks: [hunk('h9', 1, [2, 1], 1, 1), hunk('h8', 2, [9, 1], 1, 0)] } : f));
  const got = u.rebase({ ...SPLIT, files }, plan);
  assert.deepStrictEqual(got.plan, { pieces: [{ title: 'A', files: ['api/a.go', B('h1')] }, { title: 'B', files: ['web/x.js'] }, { title: 'C', files: ['web/y.js#h9', 'web/y.js#h8'] }],
    left: [B('h2b'), B('h3'), B('h4'), 'api/c.go'] });
  assert.deepStrictEqual(got.added, [B('h2b'), B('h4')], 'a file once whole stays whole where it was');
});

// cuts: api/b.go's second change adds 4 lines and its third removes 3, both can be cut; web/x.js is a
// new file, one added block of 4 lines
const cut = (x, lines) => ({ ...x, lines });
const CUT = { ...CHANGES, files: CHANGES.files.map(f => (f.path === 'api/b.go' ? { ...f, add: 5, del: 3, hunks: [hunk('h1', 1, [4, 1], 1, 0), cut(hunk('h2', 2, [20, 4], 4, 0, [19, 0]), 4), cut(hunk('h3', 3, [40, 0], 0, 3, [36, 3]), 3)] }
  : f.path === 'web/x.js' ? { ...f, hunks: [cut(hunk('hx', 1, [1, 4], 4, 0, [0, 0]), 4)] } : f)) };
const L = (id, k) => `api/b.go#${id}:${k}`;

test('a change that can be cut is a unit per line; a new file of one block can be split', () => {
  assert.deepStrictEqual(u.unitsOf(CUT), ['api/a.go', B('h1'), L('h2', 1), L('h2', 2), L('h2', 3), L('h2', 4), L('h3', 1), L('h3', 2), L('h3', 3), 'api/c.go',
    'web/x.js#hx:1', 'web/x.js#hx:2', 'web/x.js#hx:3', 'web/x.js#hx:4', 'web/y.js']);
  assert.deepStrictEqual([u.splittable(CUT.files[3]), u.cuttable(CUT.files[1].hunks[0]), u.lineOf(CUT, L('h3', 2)), u.fileLine(CUT.files[1].hunks[2], 2)], [true, false, 2, 37]);
});

test('lines to parts and back: runs in one place are a part, lettered; touching parts fold; all of them is the change', () => {
  let plan = u.addPiece(CUT, u.fresh(CUT), 'One', [L('h2', 2), L('h2', 3)]);
  const item = r => r.held.map(x => [x.ref, x.n, x.part]);
  assert.deepStrictEqual(u.rows(CUT, plan.pieces[0].files, plan).map(r => [r.path, r.of, item(r)]), [['api/b.go', 5, [['h2:2-3', '2b', true]]]]);
  assert.deepStrictEqual(item(u.rows(CUT, plan.left, plan)[1]), [['h1', '1', false], ['h2:1-1', '2a', true], ['h2:4-4', '2c', true], ['h3', '3', false]]);
  assert.deepStrictEqual(u.cellsOf(CUT, plan, 'api/b.go').map(c => [c.ref, c.at]), [['h1', -1], ['h2:1-1', -1], ['h2:2-3', 0], ['h2:4-4', -1], ['h3', -1]]);
  assert.deepStrictEqual(u.body('/w', 'stacked', plan, CUT).pieces, [{ title: 'One', files: [], hunks: { 'api/b.go': ['h2:2-3'] } }]);
  assert.deepStrictEqual(u.totals(CUT, plan.pieces[0].files), { files: 1, add: 2, del: 0 });
  plan = u.move(CUT, plan, [L('h2', 4)], 0);
  assert.deepStrictEqual(item(u.rows(CUT, plan.pieces[0].files, plan)[0]), [['h2:2-4', '2b', true]], 'parts that touch are one');
  plan = u.move(CUT, plan, [L('h2', 1)], 0);
  assert.deepStrictEqual(item(u.rows(CUT, plan.pieces[0].files, plan)[0]), [['h2', '2', false]], 'every line is the change again');
  assert.deepStrictEqual(u.body('/w', 'stacked', plan, CUT).pieces[0].hunks, { 'api/b.go': ['h2'] });
  plan = u.move(CUT, plan, [L('h3', 1), L('h3', 3)], 0);
  assert.deepStrictEqual(u.body('/w', 'stacked', plan, CUT).pieces[0].hunks, { 'api/b.go': ['h2', 'h3:1-1', 'h3:3-3'] }, 'apart in one place, two parts');
  assert.deepStrictEqual([u.linesOf(CUT.files[1].hunks[1], 2, 3), u.linesOf(CUT.files[1].hunks[2], 1, 2), u.linesOf(CUT.files[1].hunks[2], 3, 3)], ['lines 21–22', 'removes lines 36–37', 'removes line 38']);
  assert.deepStrictEqual(u.totals(CUT, [L('h2', 2), L('h3', 1)]), { files: 1, add: 1, del: 1 });
});

test('the words for lines: one run named by its file lines; a whole part counts as a change', () => {
  const plan = u.addPiece(CUT, u.fresh(CUT), 'One', [L('h2', 2), L('h2', 3)]);
  assert.deepStrictEqual([u.unitWords(CUT, [L('h2', 2), L('h2', 3)], u.fresh(CUT)), u.unitWords(CUT, [L('h2', 3)], plan), u.unitWords(CUT, [L('h2', 2), L('h2', 3)], plan)],
    ['Lines 21–22 of change 2', 'Line 22 of change 2', '1 change']);
  assert.deepStrictEqual([u.unitWords(CUT, ['api/a.go', L('h2', 2)], u.fresh(CUT)), u.unitWords(CUT, ['web/x.js#hx:1', 'web/x.js#hx:2', 'web/x.js#hx:3', 'web/x.js#hx:4'])], ['1 file and 1 line', '1 file']);
  assert.strictEqual(u.unitLabel(CUT, L('h2', 3), 'G11'), 'Line 22 of change 2 in b.go, in G11');
  const it = u.rows(CUT, plan.pieces[0].files, plan)[0].held[0];
  assert.strictEqual(u.itemLabel('api/b.go', it, 5, 'G4'), 'Change 2b of 5 in b.go, lines 21 to 22, in G4');
});

test('a proposal names lines as id:from-to; lines no piece took join the last piece that has part of the change', () => {
  const plan = u.fromProposal(CUT, { pieces: [
    { title: 'A', hunks: { 'api/b.go': ['h2:1-2', 'h1:1-5'], 'web/x.js': ['hx:3-9'] } },
    { title: 'B', hunks: { 'api/b.go': ['h2:3-3', 'nope:1-2'] } },
  ] });
  assert.deepStrictEqual(plan.pieces.map(p => p.files), [[B('h1'), L('h2', 1), L('h2', 2), 'web/x.js#hx:1', 'web/x.js#hx:2', 'web/x.js#hx:3', 'web/x.js#hx:4'], [L('h2', 3), L('h2', 4)]]);
  assert.deepStrictEqual(plan.left, ['api/a.go', L('h3', 1), L('h3', 2), L('h3', 3), 'api/c.go', 'web/y.js']);
});

test('read again: lines of a change kept stay put; a change that can no longer be cut goes where its first line was', () => {
  const plan = { pieces: [{ title: 'A', files: [L('h2', 1), L('h2', 2), L('h3', 2)] }], left: u.unitsOf(CUT).filter(x => ![L('h2', 1), L('h2', 2), L('h3', 2)].includes(x)) };
  const files = CUT.files.map(f => (f.path === 'api/b.go' ? { ...f, hunks: [f.hunks[0], cut(f.hunks[1], 5), hunk('h3', 3, [40, 0], 0, 3, [36, 3])] } : f));
  const got = u.rebase({ ...CUT, files }, plan);
  assert.deepStrictEqual(got.plan.pieces[0].files, [L('h2', 1), L('h2', 2)]);
  assert.deepStrictEqual(got.added, [L('h2', 5)]);
  assert.ok(got.plan.left.includes(B('h3')) && !got.plan.left.some(x => x.startsWith(B('h3:'))), 'h3 whole, where its first line was');
});

test('what is left after a making: free lines only, a file made in part never whole, the request says after', () => {
  const hk = (id, n, add, del, more = {}) => ({ id, n, old: [1, del], new: [1, add], add, del, ...more });
  const LEFT = { ...CHANGES, next: 'G5', after: { job: 'j7', mode: 'stacked', made: [{ id: 'G4', title: 'Cache' }], next: 'G5' },
    files: [
      { ...file('api/a.go', 'A', 10), hunks: [hk('ha', 1, 10, 0, { lines: 10, free: [[4, 6], [9, 10]] })], made: ['G4'] },
      { ...file('api/b.go', 'M', 3, 2), hunks: [hk('hb2', 2, 3, 2)], made: ['G4'] },
      file('web/y.js', 'M', 1, 1),
    ] };
  const plan = u.fresh(LEFT);
  assert.deepStrictEqual(plan.left, ['api/a.go#ha:4', 'api/a.go#ha:5', 'api/a.go#ha:6', 'api/a.go#ha:9', 'api/a.go#ha:10', 'api/b.go#hb2', 'web/y.js'],
    'only the free lines are units; one change left of a file made in part is a unit of its own');
  assert.deepStrictEqual(u.unitsOfRef(LEFT, 'api/a.go', 'ha'), ['api/a.go#ha:4', 'api/a.go#ha:5', 'api/a.go#ha:6', 'api/a.go#ha:9', 'api/a.go#ha:10']);
  assert.deepStrictEqual(u.unitsOfRef(LEFT, 'api/a.go', 'ha:1-5'), ['api/a.go#ha:4', 'api/a.go#ha:5']);
  assert.deepStrictEqual(u.partsOf(LEFT, plan, 'api/a.go', 'ha').map(p => [p.from, p.to, p.letter]), [[4, 6, 'a'], [9, 10, 'b']], 'made lines part no run');
  const all = u.addPiece(LEFT, plan, 'Rest', plan.left);
  assert.deepStrictEqual(u.body(LEFT.ws, 'stacked', all, LEFT), { ws: LEFT.ws, mode: 'stacked', after: 'j7',
    pieces: [{ title: 'Rest', files: ['web/y.js'], hunks: { 'api/a.go': ['ha:4-6', 'ha:9-10'], 'api/b.go': ['hb2'] } }] }, 'a file made in part goes by its changes, never whole');
  assert.strictEqual(u.body(CHANGES.ws, 'stacked', u.fresh(CHANGES), CHANGES).after, undefined, 'the whole workspace says no after');
  assert.deepStrictEqual(u.madeOf(LEFT.files[0]), ['G4']);
  const fromIt = u.fromProposal(LEFT, { pieces: [{ title: 'All of a', files: ['api/a.go'] }, { title: 'Lines', hunks: { 'api/a.go': ['ha:1-10'] } }] });
  assert.deepStrictEqual(fromIt.pieces.map(p => p.files), [['api/a.go#ha:4', 'api/a.go#ha:5', 'api/a.go#ha:6', 'api/a.go#ha:9', 'api/a.go#ha:10']], 'a proposal takes only free lines');
});

test('what is left keeps the files\' order: a file whose first lines are made still comes before the next file', () => {
  const hk = (id, add, more = {}) => ({ id, n: 1, old: [0, 0], new: [1, add], add, del: 0, ...more });
  const LEFT = { ...CHANGES, after: { job: 'j7', mode: 'stacked', made: [{ id: 'G1', title: 'Start' }], next: 'G2' },
    files: [{ ...file('api/c.go', 'A', 10), hunks: [hk('hc', 10, { lines: 10, free: [[8, 10]] })], made: ['G1'] }, file('api/d.go', 'A', 4)] };
  const plan = u.fromProposal(LEFT, { pieces: [{ title: 'All', files: ['api/d.go'], hunks: { 'api/c.go': ['hc'] } }] });
  assert.deepStrictEqual(plan.pieces[0].files, ['api/c.go#hc:8', 'api/c.go#hc:9', 'api/c.go#hc:10', 'api/d.go']);
  assert.deepStrictEqual(u.rows(LEFT, plan.pieces[0].files).map(r => r.path), ['api/c.go', 'api/d.go']);
});

test('what is left stacks on the groups made: a repo a made group holds starts on it, the others on their base', () => {
  const LEFT = { ...CHANGES, groups: ['G1', 'G2'], next: 'G3', after: { job: 'j7', mode: 'stacked', made: [{ id: 'G1', title: 'Start', repos: ['api', 'web'] }, { id: 'G2', title: 'More', repos: ['api'] }], next: 'G3' },
    repos: [{ repo: 'api', base: 'origin/main' }, { repo: 'web', base: 'origin/main' }, { repo: 'docs', base: 'origin/main' }],
    files: [file('api/a.go'), file('web/y.js'), file('docs/d.md')] };
  const plan = u.addPiece(LEFT, u.addPiece(LEFT, u.fresh(LEFT), 'One', ['api/a.go', 'docs/d.md']), 'Two', ['web/y.js']);
  const at = mode => u.preview(LEFT, plan, mode).map(p => [p.id, p.repos.map(r => `${r.repo} ← ${r.base}`)]);
  assert.deepStrictEqual(at(u.STACKED), [['G3', ['api ← G2', 'docs ← origin/main']], ['G4', ['web ← G1']]]);
  assert.deepStrictEqual(at(u.SEPARATE), [['G3', ['api ← origin/main', 'docs ← origin/main']], ['G4', ['web ← origin/main']]], 'separate starts every group on its base');
  const bare = { ...LEFT, after: { ...LEFT.after, made: [{ id: 'G1', title: 'Start' }] } };
  assert.deepStrictEqual(u.preview(bare, plan, u.STACKED)[0].repos.map(r => r.base), ['origin/main', 'origin/main'], 'made groups without their repos change nothing');
});
