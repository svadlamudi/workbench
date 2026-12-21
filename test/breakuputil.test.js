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
