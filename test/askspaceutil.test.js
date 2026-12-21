// Tests for the ask spaces' pure helpers (web/askspaceutil.js), held to askspace.go's folder names
// by the fixture of testdata/askspace, which go test reads too, the clones' folder as the profile
// names it (test/fixtures/profile.json, and profile-off.json without one), and for askspace.css, whose
// colours are theme tokens as test/theme.test.js holds the other stylesheets to. Run with: node
// --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/askspaceutil.js');
const P = require('../web/profile.js');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const names = JSON.parse(read('testdata', 'askspace', 'names.json'));
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));

test.afterEach(() => P.reset());

const HEAD = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const HEAD2 = '5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f80';
const FORK = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432';
const LINK = 'https://github.com/acme/api/pull/175';
// prAnswer is POST /api/askspaces's answer for api#175, whose worktree became outcome.
const prAnswer = (fresh, result) => ({ kind: 'pr', url: LINK, repo: 'acme/api', number: 175, title: 'Bound the token refresh', state: 'OPEN', base: 'origin/main',
  fork: FORK, trees: [{ name: 'api', dir: 'api', branch: 'main', head: HEAD }], path: '/Users/me/code/spaces/pr-api-175', project: 'pr-api-175', new: fresh,
  results: [{ name: 'api', path: '/Users/me/code/spaces/pr-api-175/api', ...result }] });

test('names a pull request\'s space as askspace.go does, and refuses the links it refuses', () => {
  for (const c of names.prs) {
    const t = u.target(c.url);
    if (!c.name) { assert.strictEqual(t, null, c.url); continue; }
    assert.ok(t, c.url);
    assert.deepStrictEqual([t.name, t.ref, t.url], [c.name, c.ref, c.canonical || c.url], c.url);
  }
  assert.deepStrictEqual(u.target(LINK), { url: LINK, host: 'github.com', owner: 'acme', repo: 'api', number: 175, name: 'pr-api-175', ref: 'api#175' });
  assert.strictEqual(u.target(null), null);
});

test('names a repo\'s worktree folder as askspace.go does', () => {
  for (const c of names.repos) assert.strictEqual(u.treeDir(c.repo), c.dir, c.repo);
  assert.strictEqual(u.slug('a'.repeat(61) + '-b'), 'a'.repeat(60));
  assert.strictEqual(u.slug('ab'.repeat(29) + 'c-xy'), 'ab'.repeat(29) + 'c', 'cut at 60, no dash left at its end');
});

test('makes what was pasted the pull request\'s own link', () => {
  for (const [text, want] of [
    [LINK, LINK],
    ['  ' + LINK + '\n', LINK],
    [LINK + '/files', LINK],
    [LINK + '/files#diff-abc', LINK],
    [LINK + '/commits/' + HEAD, LINK],
    [LINK + '?w=1', LINK],
    [LINK + '#issuecomment-1', LINK],
    ['https://GitHub.com/acme/api/pull/0175/checks', LINK],
    ['acme/api#175', LINK],
    ['https://ghe.example.com/team/svc/pull/12/files', 'https://ghe.example.com/team/svc/pull/12'],
    ['http://github.com/acme/api/pull/175', ''],
    ['https://me@github.com/acme/api/pull/175', ''],
    ['https://github.com/acme/api/issues/175', ''],
    ['https://github.com/acme/api/pull/0', ''],
    ['api#175', ''],
    ['', ''],
  ]) assert.strictEqual(u.normalize(text), want, text);
});

test('asks a new PR space\'s agent about the PR it holds, its head, base and fork named', () => {
  const note = u.prNote(prAnswer(true, { head: HEAD, outcome: 'created' }));
  assert.strictEqual(note, `This workspace is pull request api#175, “Bound the token refresh” (${LINK}): api is checked out at its head 1a2b3c4 and compared with origin/main `
    + 'at 9f8e7d6, where it forked, so its changes are the PR\'s diff. Give me a short overview of what it changes and how, then I\'ll ask about the details.');
  assert.match(u.prNote({ ...prAnswer(true, { head: HEAD, outcome: 'created' }), fork: '' }), /compared with origin\/main, so its changes/);
  assert.match(u.prNote({ url: LINK, path: '/w/pr-api-175', results: [] }), /^This workspace is pull request api#175 \(https:\/\/github.com\/acme\/api\/pull\/175\): it is checked out at its head, so/);
});

test('says what opening a space did to its worktrees', () => {
  assert.strictEqual(u.outcomeText(prAnswer(true, { head: HEAD, outcome: 'created' })), 'Made pr-api-175: api at the PR\'s head 1a2b3c4');
  assert.strictEqual(u.outcomeText(prAnswer(false, { head: HEAD2, outcome: 'updated' })), 'Brought pr-api-175 to the PR\'s latest head 5d6e7f8');
  assert.strictEqual(u.outcomeText(prAnswer(false, { head: HEAD, outcome: 'current' })), 'pr-api-175 is at the PR\'s head 1a2b3c4 already');
  assert.strictEqual(u.outcomeText(prAnswer(false, { head: HEAD2, outcome: 'created' })), 'Made the worktree of pr-api-175 again at the PR\'s head 5d6e7f8');
  assert.strictEqual(u.outcomeText(prAnswer(false, { head: HEAD, outcome: 'kept', note: 'has uncommitted changes' })), 'api has uncommitted changes, so it stays at 1a2b3c4');
  assert.strictEqual(u.outcomeText(prAnswer(false, { outcome: 'failed', note: 'cannot be moved: fatal: no space left' })), 'api failed: cannot be moved: fatal: no space left');
  const main = (fresh, results) => ({ kind: 'main', path: '/Users/me/code/spaces/main', trees: [], new: fresh, results });
  assert.strictEqual(u.outcomeText(main(true, [{ name: 'api', head: HEAD, outcome: 'created' }, { name: 'worker', head: HEAD2, outcome: 'created' }])), 'Made main: api and worker at the latest main');
  assert.strictEqual(u.outcomeText(main(false, [{ name: 'api', head: HEAD2, outcome: 'updated' }, { name: 'worker', head: HEAD, outcome: 'kept', note: 'has commits of its own' },
    { name: 'web', outcome: 'failed', note: 'cannot fetch into ~/code/web: fatal: unable to access' }, { name: 'docs', head: HEAD, outcome: 'current' }])),
  'main: api brought up to date; worker has commits of its own, so it stays at 1a2b3c4; web failed: cannot fetch into ~/code/web: fatal: unable to access');
  assert.strictEqual(u.outcomeText(main(false, [{ name: 'docs', head: HEAD, outcome: 'current' }])), 'main is up to date');
  assert.strictEqual(u.outcomeText(main(false, [{ name: 'api', head: HEAD2, outcome: 'updated' }, { name: 'web', head: HEAD, outcome: 'created' }, { name: 'worker', head: HEAD, outcome: 'updated' }])),
    'main: web added, api and worker brought up to date');
  assert.strictEqual(u.outcomeText({ kind: 'main', path: '/w/main', results: [] }), 'Opened main');
});

test('says what Start does with the PR a lookup found', () => {
  assert.match(u.lookupText({ exists: false }), /^Start makes the space/);
  assert.match(u.lookupText({ exists: true, kept: '' }), /brings it to the PR's latest head/);
  assert.strictEqual(u.lookupText({ exists: true, kept: 'has uncommitted changes' }), 'The space is there and its worktree has uncommitted changes: Start opens it as it is.');
});

test('names the clones\' folder and the main space\'s as the profile has them, and says when there is no clone to pick', () => {
  P.set(ON);
  assert.deepStrictEqual([u.clonesUnder(), u.noClonesText(), u.mainFolder()], [' under ~/code', 'No clones under ~/code', '~/code/spaces/main/']);
  P.set(OFF);
  assert.deepStrictEqual([u.clonesUnder(), u.noClonesText(), u.mainFolder()], ['', 'Set clones_dir to pick repos', '~/.local/share/workbench/spaces/main/']);
});

test('offers every clone for the main space, checked, saying which it holds already', () => {
  assert.deepStrictEqual(u.repoChoices(['worker', 'api', 'api', '', 7, 'web'], { trees: [{ name: 'api' }] }),
    [{ name: 'worker', on: true, there: false }, { name: 'api', on: true, there: true }, { name: 'web', on: true, there: false }]);
  assert.deepStrictEqual(u.repoChoices(null, null), []);
});

test('makes the requests askspace.go takes, and refuses what it would', () => {
  assert.deepStrictEqual(u.prRequest(LINK + '/files'), { body: { kind: 'pr', url: LINK } });
  assert.deepStrictEqual(u.prRequest('acme/api#175'), { body: { kind: 'pr', url: LINK } });
  assert.match(u.prRequest('not a link').message, /pull request's link/);
  assert.deepStrictEqual(u.mainRequest([' api ', 'worker', 'api', '']), { body: { kind: 'main', repos: ['api', 'worker'] } });
  assert.deepStrictEqual(u.mainRequest([]), { message: 'Pick a repo' });
  assert.deepStrictEqual(u.mainRequest(['my_repo', 'my-repo']), { message: 'my_repo and my-repo would share the folder my-repo' });
  assert.deepStrictEqual(u.mainRequest(Array.from({ length: 21 }, (_, i) => 'r' + i)), { message: '21 repos, at most 20' });
});

test('words an ask space\'s tooltip and what cleaning it up removes', () => {
  assert.strictEqual(u.tip(prAnswer(false, {})), 'Ask space: pull request api#175 “Bound the token refresh”, compared with origin/main');
  const main = { kind: 'main', path: '/Users/me/code/spaces/main', trees: [{ name: 'worker' }, { name: 'api' }, { name: 'web' }] };
  assert.strictEqual(u.tip(main), 'Ask space: the latest main of worker, api and web');
  assert.strictEqual(u.tip({ kind: 'main', path: '/w/main' }), 'Ask space: the latest main of the repos picked');
  P.set(ON);
  assert.strictEqual(u.cleanupText(prAnswer(false, {})), 'Removes this PR space from your machine. Your clones under ~/code and their branches stay.');
  assert.strictEqual(u.cleanupDetail(prAnswer(false, {})), 'Removes the worktree of api with git worktree remove, the ref of the PR\'s head Workbench fetched, then the folder. '
    + 'The clones under ~/code, their branches and origin\'s refs stay.');
  assert.strictEqual(u.cleanupText(main), 'Removes this ask space from your machine. Your clones under ~/code and their branches stay.');
  assert.strictEqual(u.cleanupDetail(main), 'Removes the worktrees of worker, api and web with git worktree remove, then the folder. The clones under ~/code, their branches and the refs fetched for the space stay.');
  P.set(OFF);
  assert.strictEqual(u.cleanupDetail(main), 'Removes the worktrees of worker, api and web with git worktree remove, then the folder. The clones, their branches and the refs fetched for the space stay.',
    'no clones_dir');
  assert.deepStrictEqual(u.spaceOf(prAnswer(false, {})), { kind: 'pr', path: '/Users/me/code/spaces/pr-api-175', name: 'pr-api-175', ref: 'api#175', url: LINK, title: 'Bound the token refresh',
    base: 'origin/main', fork: FORK, state: 'open', repos: ['api'] });
});

test('says what a PR space\'s Default base is, and nothing of another workspace\'s', () => {
  assert.strictEqual(u.defaultNote(prAnswer(false, {})), 'where the PR forked from origin/main');
  assert.strictEqual(u.defaultNote({ kind: 'main', path: '/w/main', trees: [{ name: 'api' }] }), '');
  assert.strictEqual(u.defaultNote(null), '');
});

test('askspace.css names no colour but the theme tokens, and only tokens app.css and shell.css define', () => {
  const css = read('web', 'askspace.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.deepStrictEqual(css.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi), null);
  const defined = new Set([...read('web', 'app.css').matchAll(/(--[\w-]+)\s*:/g), ...read('web', 'shell.css').matchAll(/(--[\w-]+)\s*:/g), ...css.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(defined.has(name), `askspace.css uses ${name}, which nothing defines`);
});

test('index.html loads the ask spaces after the scripts they call, the helpers first', () => {
  const html = read('web', 'index.html'), at = s => html.indexOf(s);
  assert.ok(at('href="askspace.css"') > at('href="taskwork.css"'));
  for (const before of ['src="app.js"', 'src="workspaces.js"', 'src="agent.js"', 'src="today.js"']) assert.ok(at('src="askspaceutil.js"') > at(before), before);
  assert.ok(at('src="askspace.js"') > at('src="askspaceutil.js"'));
});

// ---- Ask a Question

test('offers the main space\'s repos to read: those picked last, else those the space holds, every clone for All', () => {
  const clones = ['api', 'worker', 'web'];
  const on = picks => picks.choices.map(c => c.on);
  assert.deepStrictEqual(u.repoPicks(clones, null), { all: false, allowed: true, choices: [{ name: 'api', on: false }, { name: 'worker', on: false }, { name: 'web', on: false }] },
    'none at first, without a main space');
  assert.deepStrictEqual(on(u.repoPicks(clones, null, ['worker', 'api', 'gone'])), [true, true, false], 'those the main space holds');
  assert.strictEqual(u.repoPicks(clones, { all: true }).all, true);
  assert.deepStrictEqual(u.repoPicks(clones, { repos: ['worker', 'gone'] }, ['api']), { all: false, allowed: true, choices: [{ name: 'api', on: false }, { name: 'worker', on: true }, { name: 'web', on: false }] });
  assert.deepStrictEqual(on(u.repoPicks(clones, { repos: ['gone'] }, ['web'])), [false, false, true], 'none of those kept is a clone any more');
  assert.deepStrictEqual(on(u.repoPicks(clones, { repos: ['api', 'worker', 'web'] })), [true, true, true]);
  assert.strictEqual(u.repoPicks(clones, { repos: ['api', 'worker', 'web'] }).all, true);
  assert.deepStrictEqual(u.repoPicks([], { all: true }), { all: false, allowed: true, choices: [] });
  assert.deepStrictEqual(u.repoPicks(['api', 'api', '', 3], 'junk').choices.map(c => c.name), ['api']);
});

test('offers All only while the main space takes every clone, and checks no more than it takes', () => {
  const many = Array.from({ length: u.LIMITS.repos + 1 }, (_, i) => 'repo' + i);
  const picks = u.repoPicks(many, { all: true }, ['repo3', 'repo7']);
  assert.deepStrictEqual([picks.allowed, picks.all], [false, false]);
  const checked = picks.choices.filter(c => c.on).map(c => c.name);
  assert.deepStrictEqual(checked, ['repo3', 'repo7'], 'All kept falls back on the repos the main space holds');
  assert.deepStrictEqual(u.questionRequest({ text: 'How?', where: 'main', repos: checked }), { space: { kind: 'main', repos: checked }, scope: '' });
  assert.strictEqual(u.questionRequest({ text: 'How?', where: 'main', repos: many }).message, `${many.length} repos, at most ${u.LIMITS.repos}`);
  const just = u.repoPicks(many.slice(1), { all: true });
  assert.deepStrictEqual([just.allowed, just.all], [true, true], `${u.LIMITS.repos} clones`);
});

test('keeps the repos picked for next time: All when every clone is, which takes in the clones made since', () => {
  assert.deepStrictEqual(u.keptRepos(['worker', 'api'], ['api', 'worker']), { all: true });
  assert.deepStrictEqual(u.keptRepos(['worker', 'worker', ''], ['api', 'worker']), { repos: ['worker'] });
  assert.deepStrictEqual(u.keptRepos([], ['api']), { repos: [] });
  assert.deepStrictEqual(u.keptRepos(['api'], []), { repos: ['api'] });
  assert.strictEqual(u.repoPicks(['api', 'worker', 'docs'], u.keptRepos(['worker', 'api'], ['api', 'worker'])).all, true, 'a clone made since is read too');
});

test('offers the tickets whose workspace is there, to read as they are, the latest active first', () => {
  const data = { tickets: [
    { key: 'PROJ-1', title: 'One', space: { path: '/w/PROJ-1', exists: true }, lastActivity: '2026-10-20T10:00:00Z' },
    { key: 'PROJ-2', title: 'Two', space: { path: '/w/PROJ-2', exists: false }, lastActivity: '2026-10-21T10:00:00Z' },
    { key: 'PROJ-3', title: 'Three', space: { path: '/w/PROJ-3', exists: true }, lastActivity: '2026-10-21T09:00:00Z' },
    { key: 'PROJ-4', space: { path: 'relative', exists: true } }, { key: 'PROJ-5' }, null,
  ] };
  assert.deepStrictEqual(u.ticketSpaces(data), [{ key: 'PROJ-3', title: 'Three', path: '/w/PROJ-3' }, { key: 'PROJ-1', title: 'One', path: '/w/PROJ-1' }]);
  assert.deepStrictEqual(u.ticketSpaces(null), []);
});

test('checks what a question asks for before anything is made, as the routes would refuse it', () => {
  const q = { text: '  How does a token refresh reach the worker?\n', images: [], where: 'main', repos: ['api', 'worker'], ticket: '', pr: '' };
  assert.deepStrictEqual(u.questionRequest(q), { space: { kind: 'main', repos: ['api', 'worker'] }, scope: '' });
  assert.deepStrictEqual(u.questionRequest({ ...q, where: 'ticket', ticket: '/w/PROJ-3' }), { space: null, scope: '/w/PROJ-3' });
  assert.deepStrictEqual(u.questionRequest({ ...q, where: 'pr', pr: 'acme/api#175' }), { space: { kind: 'pr', url: LINK }, scope: '' });
  assert.deepStrictEqual(u.questionRequest({ ...q, text: '', images: [{ path: '/p/attachments/2026-10-21/a.png' }] }).space, { kind: 'main', repos: ['api', 'worker'] }, 'images alone');
  for (const [bad, message] of [
    [{ ...q, text: ' \n' }, 'Ask a question: type it, or paste an image'],
    [{ ...q, repos: [] }, 'Pick a repo'],
    [{ ...q, repos: ['my_repo', 'my-repo'] }, 'my_repo and my-repo would share the folder my-repo'],
    [{ ...q, where: 'ticket' }, 'Pick a ticket whose workspace is there'],
    [{ ...q, where: 'pr', pr: 'nope' }, 'Paste a pull request\'s link: https://github.com/OWNER/REPO/pull/N'],
    [{ ...q, where: 'web' }, 'Pick where to read: origin/main, a ticket\'s workspace or a pull request'],
  ]) assert.deepStrictEqual(u.questionRequest(bad), { message }, JSON.stringify(bad));
});

test('names where a question was asked: origin/main, the PR, the ticket, else the folder', () => {
  assert.strictEqual(u.whereOf('/w/main', { kind: 'main' }, ''), 'origin/main');
  assert.strictEqual(u.whereOf('/w/pr-api-175', { kind: 'pr', url: LINK }, 'PROJ-1'), 'api#175');
  assert.strictEqual(u.whereOf('/w/PROJ-3', null, 'PROJ-3'), 'PROJ-3');
  assert.strictEqual(u.whereOf('/w/task-x/', null, ''), 'task-x');
});

test('lists the questions asked lately, to reopen, each where it was asked, those of a workspace gone marked', () => {
  const at = h => new Date(Date.UTC(2026, 9, 21, h)).toISOString();
  const convs = [
    { id: 'a', title: 'How does a token refresh reach the worker?', root: '/w/main', updated: at(9), messages: 4, running: false, kind: 'question', toured: true },
    { id: 'b', title: 'Why the UTC fallback?', root: '/w/pr-api-175', updated: at(11), messages: 1, running: true, kind: 'question' },
    { id: 'c', title: '', root: '/w/PROJ-3', updated: at(10), messages: 0, kind: 'question' },
    { id: 'd', title: 'Where is the lock taken?', root: '/w/PROJ-3', updated: at(10), messages: 2, kind: 'question', toured: true },
    { id: 'e', title: 'Gone', root: '/w/main-old', updated: at(8), messages: 2, kind: 'question', toured: true },
    { id: 'f', title: 'A chat', root: '/w/main', updated: at(12), messages: 2, kind: '' },
  ];
  const marks = { '/w/main': { kind: 'main' }, '/w/pr-api-175': { kind: 'pr', url: LINK } };
  const got = u.recentQuestions(convs, { projects: ['/w/main', '/w/pr-api-175', '/w/PROJ-3'], markOf: p => marks[p] || null, keyOf: p => (p === '/w/PROJ-3' ? 'PROJ-3' : '') });
  assert.deepStrictEqual(got.map(q => [q.id, q.title, q.where, q.gone, q.running, q.toured]), [
    ['b', 'Why the UTC fallback?', 'api#175', false, true, false],
    ['d', 'Where is the lock taken?', 'PROJ-3', false, false, true],
    ['a', 'How does a token refresh reach the worker?', 'origin/main', false, false, true],
    ['e', 'Gone', 'main-old', true, false, true],
  ]);
  assert.deepStrictEqual(Object.keys(got[0]).sort(), ['gone', 'id', 'root', 'running', 'title', 'toured', 'updated', 'where']);
  const many = Array.from({ length: 9 }, (_, i) => ({ id: 'q' + i, kind: 'question', title: 'Q' + i, root: '/w/main', updated: at(i), messages: 2 }));
  assert.deepStrictEqual(u.recentQuestions(many, { projects: ['/w/main'] }).map(q => q.id), ['q8', 'q7', 'q6', 'q5', 'q4', 'q3'], `the ${u.RECENT} asked last`);
  assert.deepStrictEqual(u.recentQuestions(null, {}), []);
});

test('says what Ask does where a question reads', () => {
  assert.strictEqual(u.askPlan({ where: 'main', repos: ['api', 'worker'], agent: 'Claude' }),
    'Fetches origin/main into the main space\'s worktrees of api and worker, moving the clean ones only; then Claude reads their code and answers. Nothing is changed.');
  assert.strictEqual(u.askPlan({ where: 'main', repos: [], agent: 'Claude' }), 'Pick the repos to read.');
  assert.strictEqual(u.askPlan({ where: 'ticket', ticket: { key: 'PROJ-3', path: '/w/PROJ-3' }, agent: 'Codex' }),
    'Opens PROJ-3\'s workspace as it is, its branches untouched; then Codex reads its code and answers. Nothing is changed.');
  assert.strictEqual(u.askPlan({ where: 'ticket', ticket: null, agent: 'Claude' }), 'Pick a ticket whose workspace is there.');
  assert.strictEqual(u.askPlan({ where: 'pr', pr: LINK + '/files', agent: 'Claude' }),
    'Fetches api#175 into its PR space, at the PR\'s head; then Claude reads its code and answers. Nothing is changed.');
  assert.strictEqual(u.askPlan({ where: 'pr', pr: '', agent: 'Claude' }), 'Paste the pull request\'s link.');
});

test('a question reads a pull request\'s space only while GitHub is on, which fetches it', () => {
  P.set(ON);
  assert.deepStrictEqual(u.wheres(), [u.MAIN, u.TICKET, u.PR]);
  P.set(OFF);
  assert.deepStrictEqual(u.wheres(), [u.MAIN, u.TICKET], 'GitHub off: no A pull request to pick');
});

// ---- a review space

const WEB = 'https://github.com/acme/web/pull/12';
// reviewAnswer is POST /api/askspaces's answer for ABC-12's review space of api#175 and web#12.
const reviewAnswer = (fresh, results) => ({ kind: 'review', key: 'ABC-12', title: 'Retry the export', path: '/Users/me/code/spaces/review-abc-12', project: 'review-abc-12', new: fresh,
  prs: [{ url: LINK, repo: 'acme/api', number: 175, title: 'Bound the token refresh', base: 'origin/main', fork: FORK, dir: 'api-175', head: HEAD },
    { url: WEB, repo: 'acme/web', number: 12, title: 'Show the retry', base: 'origin/release/2', fork: '', dir: 'web-12', head: HEAD2 }],
  trees: [{ name: 'api', dir: 'api-175', branch: 'main', head: HEAD }, { name: 'web', dir: 'web-12', branch: 'release/2', head: HEAD2 }],
  results });

test('names a ticket\'s review space and its PRs\' worktrees as reviewspace.go does, and refuses the keys it refuses', () => {
  for (const c of names.reviews) {
    assert.strictEqual(u.reviewName(c.key), c.name, c.key);
    assert.strictEqual(u.reviewKey(c.key), c.name ? (c.canonical || c.key) : '', c.key);
  }
  for (const c of names.reviewDirs) assert.strictEqual(u.reviewDir(c.url), c.dir, c.url);
  assert.strictEqual(u.reviewDir(LINK + '/files'), 'api-175');
  assert.strictEqual(u.reviewDir('nope'), '');
  assert.deepStrictEqual(['abc-12', ' proj2-7 ', 'nt-fix', 'nt-12', 'NT-FIX', ''].map(u.typedKey), ['ABC-12', 'PROJ2-7', 'nt-fix', 'NT-12', '', ''], 'typed: a Jira key in any case');
});

test('reads a review space\'s links out of what was pasted, and its request as reviewspace.go would take it', () => {
  assert.deepStrictEqual(u.reviewLinks(`${LINK}/files\n  ${WEB}, acme/api#175\n\n`), { urls: [LINK, WEB], bad: [] });
  assert.deepStrictEqual(u.reviewLinks([LINK, ' ', 'api#175']), { urls: [LINK], bad: ['api#175'] });
  assert.deepStrictEqual(u.reviewRequest({ key: ' abc-12 ', urls: `${LINK}\n${WEB}` }), { body: { kind: 'review', key: 'ABC-12', urls: [LINK, WEB] } });
  assert.deepStrictEqual(u.reviewRequest({ key: 'nt-fix-export', urls: [WEB] }), { body: { kind: 'review', key: 'nt-fix-export', urls: [WEB] } });
  const many = Array.from({ length: 41 }, (_, i) => `https://github.com/acme/api/pull/${i + 1}`);
  for (const [req, want] of [
    [{ key: '', urls: [LINK] }, /Give the ticket's key/],
    [{ key: '../x', urls: [LINK] }, /Give the ticket's key/],
    [{ key: 'ABC-12', urls: '' }, /Paste the ticket's pull requests' links/],
    [{ key: 'ABC-12', urls: `${LINK} https://github.com/acme/api/issues/3` }, /Not a pull request's link: https:\/\/github.com\/acme\/api\/issues\/3/],
    [{ key: 'ABC-12', urls: many }, /41 pull requests, at most 40/],
    [{ key: 'ABC-12', urls: [LINK, 'https://github.com/other/api/pull/175'] }, /would share the folder api-175/],
    [{ key: 'ABC-12', urls: [LINK], guidance: 'é'.repeat(1001) }, /The guidance for the reviewer is too long: at most 2000 bytes/],
  ]) assert.match(u.reviewRequest(req).message || '', want, JSON.stringify(req).slice(0, 60));
  for (const [guidance, want] of [['', undefined], [' \n ', undefined], ['  focus on the migration\nskip vendor/ ', 'focus on the migration\nskip vendor/'], ['x'.repeat(2000), 'x'.repeat(2000)]]) {
    assert.strictEqual(u.reviewRequest({ key: 'ABC-12', urls: [LINK], guidance }).body.guidance, want, JSON.stringify(guidance).slice(0, 30));
  }
  assert.match(u.reviewPlan(u.reviewRequest({ key: 'ABC-12', urls: [LINK, WEB] }), false), /^Start makes review-abc-12: 2 worktrees \(api-175, web-12\) at the PRs' heads/);
  assert.match(u.reviewPlan(u.reviewRequest({ key: 'ABC-12', urls: [LINK] }), true), /^review-abc-12 is there: Start adds the PRs it lacks/);
  assert.match(u.reviewPlan(null), /A worktree of each pull request/);
});

test('names a review space by its ticket and PRs: its tab\'s tooltip, its Default base, its first question, its outcome and its clean up', () => {
  const a = reviewAnswer(true, [{ name: 'api-175', head: HEAD, outcome: 'created' }, { name: 'web-12', head: HEAD2, outcome: 'created' }]);
  const s = u.spaceOf(a);
  assert.deepStrictEqual([s.kind, s.key, s.name, s.repos, s.prs.map(p => `${p.ref} ${p.dir} ${p.base} ${u.short(p.fork)}`)],
    ['review', 'ABC-12', 'review-abc-12', ['api-175', 'web-12'], ['api#175 api-175 origin/main 9f8e7d6', 'web#12 web-12 origin/release/2 ']]);
  assert.strictEqual(u.tip(a), 'Review space: ABC-12 “Retry the export”, 2 pull requests: api#175 and web#12');
  const lots = { ...a, prs: Array.from({ length: 8 }, (_, i) => ({ url: `https://github.com/acme/api/pull/${i + 1}`, dir: `api-${i + 1}` })) };
  assert.strictEqual(u.tip(lots), 'Review space: ABC-12 “Retry the export”, 8 pull requests: api#1, api#2, api#3, api#4, api#5, api#6 and 2 more');
  assert.strictEqual(u.tip({ kind: 'review', path: '/w/review-abc-12' }), 'Review space: review-abc-12, 0 pull requests');
  assert.strictEqual(u.defaultNote(a), 'where each PR forked from its base');
  assert.strictEqual(u.reviewNote(a), 'This workspace holds the pull requests of ABC-12, “Retry the export”, each checked out at its head: api#175 “Bound the token refresh” in api-175/, '
    + 'compared with origin/main at 9f8e7d6; web#12 “Show the retry” in web-12/, compared with origin/release/2. Give me a short overview of what they change together and how, then I\'ll ask about the details.');
  assert.strictEqual(u.outcomeText(a), 'Made review-abc-12: api-175 and web-12 at their PRs\' heads');
  assert.strictEqual(u.outcomeText(reviewAnswer(false, [{ name: 'api-175', head: HEAD2, outcome: 'updated' }, { name: 'web-12', head: HEAD2, outcome: 'kept', note: 'has uncommitted changes' },
    { name: 'db-3', outcome: 'created', head: HEAD }, { name: 'ui-4', outcome: 'failed', note: 'cannot fetch' }])),
  'review-abc-12: db-3 added, api-175 brought to their PRs\' latest heads; web-12 has uncommitted changes, so it stays at 5d6e7f8; ui-4 failed: cannot fetch');
  assert.strictEqual(u.outcomeText(reviewAnswer(false, [{ name: 'api-175', head: HEAD, outcome: 'current' }])), 'review-abc-12 is up to date');
  assert.match(u.cleanupText(a), /^Removes this review space from your machine\. /);
  assert.match(u.cleanupDetail(a), /^Removes the worktrees of api-175 and web-12 with git worktree remove, the refs of the PRs' heads Workbench fetched \(but one another space holds still\), then the folder\. /);
  assert.strictEqual(u.whereOf(a.path, a, ''), 'ABC-12\'s PRs');
});

test('words a clean up\'s preflight: terminals, the one at work and the drafts that go', () => {
  const idle = u.removalPlan({ sessions: ['review-proj-13-1'], belongings: [{ kind: 'terminals', what: '1 terminal', goes: true }] });
  assert.deepStrictEqual(idle, { lines: [{ tone: '', text: 'Ends its session review-proj-13-1.' }], refused: false, needsForce: false,
    force: 'Force: remove uncommitted changes, commits no branch holds and other files of the folder too', remove: 'Clean up' });
  const waiting = u.removalPlan({ sessions: ['review-proj-13-1'], atWork: 'review-proj-13-1 is waiting for you: needs input', waiting: true });
  assert.deepStrictEqual([waiting.lines, waiting.needsForce], [[{ tone: '', text: 'Ends its session review-proj-13-1, which waits for you.' }], false], 'a session that only waits is said once and needs no Force');
  const busy = u.removalPlan({ sessions: ['review-proj-13-1', 'review-proj-13-sh-1'], atWork: 'review-proj-13-sh-1 runs sleep',
    belongings: [{ kind: 'review', what: 'a review of 4 comments (1 draft)', goes: true }] }, ['api/auth.go:12']);
  assert.deepStrictEqual(busy.lines, [
    { tone: 'fail', text: '✕ At work: review-proj-13-sh-1 runs sleep. Cleaning up ends it.' },
    { tone: '', text: 'Ends its sessions review-proj-13-1 and review-proj-13-sh-1.' },
    { tone: 'warn', text: '1 unpublished draft goes with it: api/auth.go:12. Not on the PR; a copy is set aside in the backups.' }]);
  assert.strictEqual(busy.needsForce, true);
  assert.strictEqual(busy.force, 'Force: end the sessions at work');
  assert.strictEqual(busy.remove, 'Clean up and discard 1 draft');
  const counted = u.removalPlan({ sessions: [], belongings: [{ kind: 'review', what: 'a review of 3 comments (2 drafts)', goes: true }], blocked: 'api has uncommitted changes: Force removes them too' });
  assert.strictEqual(counted.remove, 'Clean up and discard 2 drafts', 'the plan\'s own count stands in for a review not read');
  assert.strictEqual(counted.needsForce, true);
  const refused = u.removalPlan({ sessions: [], refused: 'sh-1 also works in ~/code/api' });
  assert.strictEqual(refused.refused, true);
  assert.strictEqual(refused.lines[0].tone, 'fail');
  assert.strictEqual(u.removalPlan(null).remove, 'Clean up');
});
