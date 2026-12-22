// Tests for web/wbutil.js's Pull in latest main: the repos GET /api/workspace/main-status answers,
// each row's offered strategies and the choice it starts on, the choices remembered and queued, what
// each row says will happen, the repos up to date in one line, Pull in's words, what it does and types, the badge of the repos behind
// origin/main, and how a Pull in went, with the pull a skill's (SKILL), a prompt's (PROMPT) or the
// built-in's (profile-off.json). Run with: node --test
// test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const w = require('../web/wbutil.js');
const P = require('../web/profile.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));
// SKILL is the example profile with Pull in latest main a skill's, /pull-main, which takes the key and
// the choices as its arguments.
const SKILL = { ...ON, operations: { ...ON.operations, pullMain: { mode: 'skill', skills: ['/pull-main'], label: '/pull-main' } },
  previews: { ...ON.previews, pullMain: '/pull-main {key} {choices}' } };
// PROMPT is the example profile with Pull in latest main its prompt, prompts/pull-main.md
// (test/fixtures/profile-pull-prompt.json).
const PULL_PROMPT = JSON.parse(read('test', 'fixtures', 'profile-pull-prompt.json'));
const PROMPT = { ...ON, operations: { ...ON.operations, pullMain: PULL_PROMPT.operation }, previews: { ...ON.previews, pullMain: PULL_PROMPT.preview } };

test.beforeEach(() => P.set(SKILL));
test.afterEach(() => P.reset());

const PR = 'https://github.com/acme/web/pull/255', BRANCH = 'me/PROJ-1040', CMD = '/pull-main PROJ-1040';
// The offers pullmain.go's mainOffers makes of a repo of each kind.
const SKIP = [{ strategy: 'skip' }], UPDATE = [{ strategy: 'update' }, { strategy: 'skip' }];
const COMMIT = [{ strategy: 'rebase' }, { strategy: 'merge' }, { strategy: 'skip' }];
const COMMIT_PUSHED = [{ strategy: 'rebase', push: 'force' }, { strategy: 'merge', push: 'push' }, { strategy: 'skip' }];
const COMMITS_PUSHED = [{ strategy: 'rebase', push: 'force' }, { strategy: 'squash', push: 'force' }, { strategy: 'merge', push: 'push' }, { strategy: 'skip' }];
// repo is a repo as GET /api/workspace/main-status answers it (pullmain.go's mainRepo), read.
const repo = (name, more = {}) => w.mainRepos({ repos: [{ name, worktree: `/ws/PROJ-1040/${name}`, branch: BRANCH, granular: false, ahead: 1, behind: 0,
  originMain: 'abc1234', uncommitted: [], pushed: false, offers: SKIP, default: 'skip', ...more }] })[0];

// The repos of a ticket: web, a commit pushed with its PR, 3 behind; api, granular, 3 commits pushed,
// 7 behind; docs, only uncommitted work, 2 behind; worker, a commit pushed, up to date; infra, left
// alone.
const web = repo('web', { behind: 3, pushed: true, pr: PR, offers: COMMIT_PUSHED, default: 'rebase' });
const api = repo('api', { ahead: 3, behind: 7, granular: true, pushed: true, offers: COMMITS_PUSHED, default: 'merge' });
const docs = repo('docs', { ahead: 0, behind: 2, uncommitted: ['README.md', 'web/app.ts'], offers: UPDATE, default: 'update' });
const worker = repo('worker', { pushed: true, offers: COMMIT_PUSHED, default: 'skip' });
const infra = repo('infra', { branch: '', ahead: 0, note: 'a rebase is in progress' });
const REPOS = [worker, web, docs, api, infra];

test("reads main-status's repos, an offer, a field missing or of another kind read as none", () => {
  const got = w.mainRepos({ repos: [
    { name: 'web', branch: BRANCH, ahead: 1, merges: 1, behind: 3, uncommitted: ['web/a.ts'], uncommittedMore: 2, pushed: true, pr: PR, granular: false, offers: COMMIT_PUSHED, default: 'rebase', fetchError: 'timed out after 1m0s' },
    { name: 'api', ahead: '2', behind: -1, uncommitted: 'x', offers: [{ strategy: 'rebase', push: 'shove' }, { strategy: 'yolo' }, null], default: 'merge' },
    { name: 'worker', ahead: 0, behind: 42, pushed: true, pr: PR, prMerged: true, offers: UPDATE, default: 'skip' },
    null, 'x',
  ] });
  assert.deepStrictEqual(got, [
    { repo: 'web', branch: BRANCH, ahead: 1, merges: 1, behind: 3, uncommitted: ['web/a.ts'], more: 2, pushed: true, pr: PR, prMerged: false, granular: false,
      offers: [{ strategy: 'rebase', push: 'force' }, { strategy: 'merge', push: 'push' }, { strategy: 'skip', push: '' }], def: 'rebase', note: '', fetchError: 'timed out after 1m0s' },
    { repo: 'api', branch: '', ahead: 2, merges: 0, behind: 0, uncommitted: [], more: 0, pushed: false, pr: '', prMerged: false, granular: false,
      offers: [{ strategy: 'rebase', push: '' }, { strategy: 'skip', push: '' }], def: 'skip', note: '', fetchError: '' },
    { repo: 'worker', branch: '', ahead: 0, merges: 0, behind: 42, uncommitted: [], more: 0, pushed: true, pr: PR, prMerged: true, granular: false,
      offers: [{ strategy: 'update', push: '' }, { strategy: 'skip', push: '' }], def: 'skip', note: '', fetchError: '' },
  ]);
  assert.deepStrictEqual(w.mainRepos(null), []);
  assert.deepStrictEqual(w.mainRepos({ repos: 'x' }), []);
});

test("each row starts on its repo's default, Push when done checked where the branch was pushed before", () => {
  assert.deepStrictEqual(w.pullChoices(REPOS), {
    worker: { strategy: 'skip', push: true }, web: { strategy: 'rebase', push: true }, docs: { strategy: 'update', push: false },
    api: { strategy: 'merge', push: true }, infra: { strategy: 'skip', push: false },
  });
  assert.deepStrictEqual(w.pullChoices([repo('infra', { ahead: 2, behind: 1, offers: [{ strategy: 'rebase' }, { strategy: 'squash' }, { strategy: 'merge' }, { strategy: 'skip' }], default: 'rebase' })]),
    { infra: { strategy: 'rebase', push: false } });
  assert.deepStrictEqual(w.pullChoices([]), {});
});

test('the choices are remembered for the next time, never past a change in what is offered', () => {
  const picked = { web: { strategy: 'merge', push: false }, api: { strategy: 'squash', push: true }, docs: { strategy: 'skip', push: true }, worker: { strategy: 'rebase', push: true } };
  const kept = w.rememberChoices(REPOS, picked);
  assert.deepStrictEqual(kept, {
    web: { offers: 'rebase:force merge:push skip, starting on rebase', strategy: 'merge', push: false },
    api: { offers: 'rebase:force squash:force merge:push skip, starting on merge', strategy: 'squash', push: true },
    docs: { offers: 'update skip, starting on update', strategy: 'skip', push: false }, worker: { offers: 'rebase:force merge:push skip, starting on skip', strategy: 'rebase', push: true },
  });
  // worker is up to date, so the dialog folds it into its up-to-date line: it keeps its default
  assert.deepStrictEqual(w.pullChoices(REPOS, { remembered: kept }), {
    worker: { strategy: 'skip', push: true }, web: { strategy: 'merge', push: false }, docs: { strategy: 'skip', push: false },
    api: { strategy: 'squash', push: true }, infra: { strategy: 'skip', push: false },
  });
  // web was pulled in, so it is up to date and starts on skip: its choice goes
  assert.deepStrictEqual(w.pullChoices([repo('web', { pushed: true, pr: PR, offers: COMMIT_PUSHED, default: 'skip' })], { remembered: kept }), { web: { strategy: 'skip', push: true } });
  // web got a follow-up commit (squash is offered now), api's branch is no longer on origin:
  // their rows start on their defaults again
  const changed = [repo('web', { ahead: 2, behind: 3, pushed: true, offers: COMMITS_PUSHED, default: 'rebase' }),
    repo('api', { ahead: 3, behind: 7, granular: true, offers: [{ strategy: 'rebase' }, { strategy: 'squash' }, { strategy: 'merge' }, { strategy: 'skip' }], default: 'merge' })];
  assert.deepStrictEqual(w.pullChoices(changed, { remembered: kept }), { web: { strategy: 'rebase', push: true }, api: { strategy: 'merge', push: false } });
  assert.deepStrictEqual(w.pullChoices([web], { remembered: { web: { offers: 'rebase:force merge:push skip, starting on rebase', strategy: 'squash', push: true } } }), { web: { strategy: 'rebase', push: true } });
});

test("a queued pull's choices win while they are offered", () => {
  const queued = { web: { strategy: 'merge', push: true }, api: { strategy: 'update', push: false }, docs: { strategy: 'update', push: true } };
  const remembered = { api: { offers: 'rebase:force squash:force merge:push skip, starting on merge', strategy: 'squash', push: false } };
  assert.deepStrictEqual(w.pullChoices([web, api, docs], { queued, remembered }), {
    web: { strategy: 'merge', push: true }, api: { strategy: 'squash', push: false }, docs: { strategy: 'update', push: false },
  });
});

test('the choices Pull in sends: every row, push only where Push when done is checked and offered', () => {
  const choices = { web: { strategy: 'rebase', push: true }, api: { strategy: 'merge', push: false }, docs: { strategy: 'update', push: true }, worker: { strategy: 'squash', push: true } };
  assert.deepStrictEqual(w.pullRepos(REPOS, choices), {
    worker: { strategy: 'skip', push: false }, web: { strategy: 'rebase', push: true }, docs: { strategy: 'update', push: false },
    api: { strategy: 'merge', push: false }, infra: { strategy: 'skip', push: false },
  });
});

test('each row says plainly what will happen', () => {
  const line = (r, strategy, push = true) => w.choiceLine(r, { strategy, push });
  const edge3 = repo('api', { ahead: 3, behind: 7, pushed: true, pr: PR, offers: COMMITS_PUSHED, default: 'rebase' });
  assert.strictEqual(line(edge3, 'rebase'), 'Rebases 3 commits onto origin/main (7 behind), folds conflict fixes into them and force-pushes (lease) to me/PROJ-1040, updating PR #255.');
  assert.strictEqual(line(web, 'rebase'), 'Rebases its commit onto origin/main (3 behind), folds conflict fixes into it and force-pushes (lease) to me/PROJ-1040, updating PR #255.');
  assert.strictEqual(line(api, 'squash'), "Rebases 3 commits onto origin/main (7 behind), squashes them into one with the first one's message and force-pushes (lease) to me/PROJ-1040.");
  assert.strictEqual(line(api, 'merge'), 'Merges origin/main (7 behind) into the branch, puts conflict fixes in the merge commit and pushes to me/PROJ-1040.');
  assert.strictEqual(line(api, 'merge', false), 'Merges origin/main (7 behind) into the branch, puts conflict fixes in the merge commit and pushes nothing.');
  assert.strictEqual(line(docs, 'update'), 'Moves the branch to origin/main (2 behind), keeps 2 uncommitted files, resolves any conflicts and commits nothing.');
  assert.strictEqual(line(repo('docs', { ahead: 0, behind: 1, offers: UPDATE, default: 'update' }), 'update'), 'Moves the branch to origin/main (1 behind).');
  assert.strictEqual(line(docs, 'skip'), 'Leaves it as it is, 2 behind origin/main.');
  assert.strictEqual(line(worker, 'skip'), 'Already up to date.');
  assert.strictEqual(line(worker, 'rebase', false), 'Already up to date: nothing to rebase.');
  assert.strictEqual(line(worker, 'merge', false), 'Already up to date: nothing to merge.');
  assert.strictEqual(line(worker, 'rebase'), "Already up to date: force-pushes (lease) to me/PROJ-1040 if origin's differs.");
  assert.strictEqual(line(worker, 'merge'), "Already up to date: pushes to me/PROJ-1040 if origin's differs.");
  const cloud2 = repo('worker', { ahead: 2, pushed: true, uncommitted: ['a.go'], offers: COMMITS_PUSHED, default: 'skip' });
  assert.strictEqual(line(cloud2, 'squash'), "Squashes 2 commits into one with the first one's message, keeps 1 uncommitted file and force-pushes (lease) to me/PROJ-1040.");
  assert.strictEqual(line(repo('docs', { ahead: 0, uncommitted: ['a.go'], offers: UPDATE, default: 'skip' }), 'update'), 'Already up to date: nothing to update.');
  assert.strictEqual(w.choiceLine(infra), 'Left alone: a rebase is in progress.');
  const never = repo('infra', { ahead: 2, behind: 1, uncommitted: ['a.go'], offers: [{ strategy: 'rebase' }, { strategy: 'squash' }, { strategy: 'merge' }, { strategy: 'skip' }], default: 'rebase' });
  assert.strictEqual(line(never, 'rebase'), 'Rebases 2 commits onto origin/main (1 behind), folds conflict fixes into them, keeps 1 uncommitted file and pushes nothing (never pushed).');
  assert.strictEqual(w.choiceLine(web), w.choiceLine(web, { strategy: 'rebase', push: true }), 'its default without a choice');
  assert.strictEqual(line(web, 'update'), w.choiceLine(web), 'a strategy not offered reads as the default');
});

test("Push when done's tooltip says what it does, or why it is off", () => {
  assert.match(w.pushTip(web, { strategy: 'rebase', push: true }), /^Force-push with the lease/);
  assert.strictEqual(w.pushTip(api, { strategy: 'merge', push: true }), 'Push once the checks pass');
  assert.strictEqual(w.pushTip(web, { strategy: 'skip', push: true }), 'Skip leaves the repo as it is');
  assert.strictEqual(w.pushTip(repo('docs', { ahead: 0, behind: 2, pushed: true, offers: UPDATE, default: 'update' }), { strategy: 'update' }), 'Update to main pushes nothing');
  assert.match(w.pushTip(repo('infra', { behind: 1, offers: COMMIT, default: 'rebase' }), { strategy: 'rebase', push: true }), /^The branch was never pushed/);
});

test('Push when done says Force-push when done after either rebase, which rewrites the branch on origin', () => {
  assert.strictEqual(w.pushLabel(web, { strategy: 'rebase', push: true }), 'Force-push when done');
  assert.strictEqual(w.pushLabel(api, { strategy: 'squash', push: false }), 'Force-push when done', 'unchecked, it still says what it would do');
  assert.strictEqual(w.pushLabel(api, { strategy: 'merge', push: true }), 'Push when done');
  assert.strictEqual(w.pushLabel(api, { strategy: 'skip', push: true }), 'Push when done', 'off with skip');
  assert.strictEqual(w.pushLabel(repo('infra', { behind: 1, offers: COMMIT, default: 'rebase' }), { strategy: 'rebase', push: true }), 'Push when done', 'never pushed: off');
  assert.ok(w.choiceLine(web, { strategy: 'rebase', push: true }).includes(w.FORCE), 'the line names the force-push in the words the dialog marks');
  assert.ok(!w.choiceLine(api, { strategy: 'merge', push: true }).includes(w.FORCE));
});

test('Pull in names how many repos change and how many are force-pushed, off while its choices do nothing', () => {
  const button = choices => w.pullButton(REPOS, { ...w.pullChoices(REPOS), ...choices });
  const one = 'Force-pushes web with the lease, rewriting its branch on origin';
  assert.deepStrictEqual(button({}), { label: 'Pull in 3 repos (1 force-pushed)', title: one, can: true, repos: 3, forced: 1 });
  assert.deepStrictEqual(button({ api: { strategy: 'squash', push: true } }),
    { label: 'Pull in 3 repos (2 force-pushed)', title: 'Force-pushes web and api with the lease, rewriting their branches on origin', can: true, repos: 3, forced: 2 });
  assert.deepStrictEqual(button({ web: { strategy: 'rebase', push: false } }), { label: 'Pull in 3 repos', title: '', can: true, repos: 3, forced: 0 });
  assert.deepStrictEqual(button({ api: { strategy: 'skip', push: true }, docs: { strategy: 'skip' } }), { label: 'Pull in 1 repo (1 force-pushed)', title: one, can: true, repos: 1, forced: 1 });
  // worker is up to date: a rebase of it does nothing, but its push does
  assert.deepStrictEqual(button({ worker: { strategy: 'rebase', push: false } }), { label: 'Pull in 3 repos (1 force-pushed)', title: one, can: true, repos: 3, forced: 1 });
  assert.deepStrictEqual(button({ worker: { strategy: 'rebase', push: true }, api: { strategy: 'squash', push: true } }),
    { label: 'Pull in 4 repos (3 force-pushed)', title: 'Force-pushes worker, web and api with the lease, rewriting their branches on origin', can: true, repos: 4, forced: 3 });
  const none = { web: { strategy: 'skip', push: true }, api: { strategy: 'skip', push: true }, docs: { strategy: 'skip' } };
  assert.deepStrictEqual(button(none), { label: 'Pull in', title: '', can: false, repos: 0, forced: 0 });
  assert.deepStrictEqual(button({ ...none, worker: { strategy: 'merge', push: false } }), { label: 'Pull in', title: '', can: false, repos: 0, forced: 0 });
});

test('the command names every repo by its choice, push after the strategy where Push when done is checked', () => {
  const choices = w.pullChoices(REPOS);
  assert.strictEqual(w.pullCommand('PROJ-1040', REPOS, choices), `${CMD} api=merge,push docs=update infra=skip web=rebase,push worker=skip`);
  assert.strictEqual(w.pullCommand('PROJ-1040', [...REPOS, repo('my notes', { note: 'its name cannot go in /pull-main\'s arguments' })], { ...choices, api: { strategy: 'squash', push: false } }),
    `${CMD} api=squash docs=update infra=skip web=rebase,push worker=skip`);
  assert.strictEqual(w.pullCommand('nt-fix-x', [], {}), '/pull-main nt-fix-x');
});

test("lists a repo's commits ahead and behind, its uncommitted files, and whether it was pushed, with its PR", () => {
  assert.strictEqual(w.repoFacts(repo('web', { behind: 3, uncommitted: ['web/a.ts', 'web/b.ts'], pushed: true, pr: PR })), '1 ahead · 3 behind · 2 uncommitted files · pushed · PR #255');
  assert.strictEqual(w.repoFacts(repo('api', { ahead: 0, behind: 7, granular: true })), '0 ahead · 7 behind · nothing uncommitted · never pushed');
  assert.strictEqual(w.repoFacts(repo('api', { ahead: 2, merges: 1, behind: 7, granular: true, pushed: true })), '2 ahead · 1 merge of main · 7 behind · nothing uncommitted · pushed');
  assert.strictEqual(w.repoFacts(infra), '');
});

test('says in plain words what Pull in does, naming the repos it does something to; its tooltip what it types, and into which session', () => {
  const note = (repos, more = {}) => w.pullNote('PROJ-1040', repos, { ...w.pullChoices(repos), ...more });
  for (const [repos, more, want] of [
    [REPOS, {}, "PROJ-1040's agent pulls in main for web, docs and api, resolves any conflicts by the plan and hand-off, and runs the quick checks before any push."],
    [REPOS, { api: { strategy: 'skip', push: false } }, "PROJ-1040's agent pulls in main for web and docs, resolves any conflicts by the plan and hand-off, and runs the quick checks before any push."],
    [[docs], {}, "PROJ-1040's agent pulls in main for docs, resolves any conflicts by the plan and hand-off, and runs the quick checks before any push."],
  ]) assert.strictEqual(note(repos, more), want);
  assert.ok(!note(REPOS).includes(CMD), 'the command is not in the note');
  assert.strictEqual(w.pullNoteTip('PROJ-1040', 'PROJ-1040-1', `${CMD} web=rebase,push`), `Types ${CMD} web=rebase,push into PROJ-1040-1, PROJ-1040's Claude session`);
  assert.strictEqual(w.pullNoteTip('nt-fix-x', '', '/pull-main nt-fix-x x=update'), "Types /pull-main nt-fix-x x=update into nt-fix-x's Claude session, resumed or started when none runs");
});

test('a repo up to date with nothing to squash folds into one line, each one\'s uncommitted files in its tooltip, and keeps its default', () => {
  const two = repo('sdk', { ahead: 2, pushed: true, offers: COMMITS_PUSHED, default: 'skip' });
  const fresh = repo('site', { ahead: 0, uncommitted: ['a.md', 'b.md'], offers: UPDATE, default: 'skip' });
  for (const [r, want] of [[worker, true], [fresh, true], [two, false], [web, false], [docs, false], [infra, false]]) assert.strictEqual(w.upToDate(r), want, r.repo);
  assert.deepStrictEqual(w.freshLine([web, worker, two, fresh, infra]), { text: 'worker and site are up to date', tip: 'worker: nothing uncommitted\nsite: 2 uncommitted files' });
  assert.deepStrictEqual(w.freshLine([fresh]), { text: 'site is up to date', tip: 'site: 2 uncommitted files' });
  assert.deepStrictEqual(w.freshLine([web, two]), { text: '', tip: '' });
  const asked = { worker: { strategy: 'rebase', push: true }, sdk: { strategy: 'squash', push: true } };
  assert.deepStrictEqual(w.pullChoices([worker, two], { queued: asked }), { worker: { strategy: 'skip', push: true }, sdk: { strategy: 'squash', push: true } },
    'a queued choice of a repo up to date is not taken: it has no card to show it');
});

test('names a PR by its number', () => {
  assert.strictEqual(w.prLabel(PR), 'PR #255');
  assert.strictEqual(w.prLabel('255'), 'PR #255');
  assert.strictEqual(w.prLabel('https://example.com/x'), 'a PR');
  assert.strictEqual(w.prLabel(''), '');
});

test('the dialog pulls in only while a repo is behind, saying so when none is', () => {
  assert.deepStrictEqual(w.pullView(REPOS), { behind: 3, can: true, note: '' });
  assert.deepStrictEqual(w.pullView([worker, repo('api', { granular: true })]), { behind: 0, can: false, note: 'Every repo is up to date with origin/main: nothing to pull in.' });
  assert.deepStrictEqual(w.pullView([infra, worker]), { behind: 0, can: false, note: 'No repo it can move is behind origin/main: nothing to pull in.' });
  assert.strictEqual(w.pullView([]).note, 'The ticket records no repo: nothing to pull in.');
});

test("the badge shows the commits behind origin/main as of the last fetch, with its unit, its tip each repo's lag", () => {
  assert.deepStrictEqual(w.behindBadge(REPOS), { n: 3, commits: 12, text: '12 behind', label: '12 commits behind in 3 repos',
    tip: 'web is 3 commits behind origin/main, docs 2, api 7, as of the last fetch' });
  assert.deepStrictEqual(w.behindBadge([repo('web', { ahead: 0, behind: 1, offers: UPDATE, default: 'update' })]),
    { n: 1, commits: 1, text: '1 behind', label: '1 commit behind in 1 repo', tip: 'web is 1 commit behind origin/main, as of the last fetch' });
  assert.deepStrictEqual(w.behindBadge([worker, infra]), { n: 0, commits: 0, text: '', tip: '', label: '' });
});

test('a repo whose PR is merged starts on Skip, which says why, its row naming the PR merged; the badge leaves it out', () => {
  // api's PR merged into origin/main, 42 commits ago; worker's squashed, its commits left out of main
  const shipped = repo('api', { ahead: 0, behind: 42, pushed: true, pr: 'https://github.com/acme/api/pull/318', prMerged: true, offers: UPDATE, default: 'skip' });
  const squashed = repo('worker', { ahead: 2, behind: 5, pushed: true, pr: 'https://github.com/acme/worker/pull/77', prMerged: true, offers: COMMITS_PUSHED, default: 'skip' });
  assert.strictEqual(w.repoFacts(shipped), '0 ahead · 42 behind · nothing uncommitted · pushed · PR #318 merged');
  assert.strictEqual(w.repoFacts(squashed), '2 ahead · 5 behind · nothing uncommitted · pushed · PR #77 merged');
  assert.deepStrictEqual(w.pullChoices([shipped, squashed, web]), { api: { strategy: 'skip', push: false }, worker: { strategy: 'skip', push: true }, web: { strategy: 'rebase', push: true } });
  assert.strictEqual(w.choiceLine(shipped), 'Leaves it as it is: PR #318 is merged, 42 behind origin/main.');
  assert.strictEqual(w.choiceLine(squashed, { strategy: 'skip', push: true }), 'Leaves it as it is: PR #77 is merged, 5 behind origin/main.');
  assert.strictEqual(w.choiceLine(shipped, { strategy: 'update' }), 'Moves the branch to origin/main (42 behind).', 'another choice says what it does');
  assert.strictEqual(w.choiceLine(repo('api', { pushed: true, pr: PR, prMerged: true, offers: COMMIT_PUSHED, default: 'skip' })), 'Already up to date.');
  assert.deepStrictEqual(w.pullButton([shipped, squashed, web], w.pullChoices([shipped, squashed, web])),
    { label: 'Pull in 1 repo (1 force-pushed)', title: 'Force-pushes web with the lease, rewriting its branch on origin', can: true, repos: 1, forced: 1 });
  assert.deepStrictEqual(w.pullView([shipped, worker]), { behind: 1, can: true, note: '' }, 'a pull can still update it');
  assert.deepStrictEqual(w.behindBadge([shipped, web, squashed, docs]),
    { n: 2, commits: 5, text: '5 behind', label: '5 commits behind in 2 repos', tip: 'web is 3 commits behind origin/main, docs 2, as of the last fetch' });
  assert.deepStrictEqual(w.behindBadge([shipped, squashed, worker]), { n: 0, commits: 0, text: '', tip: '', label: '' }, 'no badge while only repos whose PR merged are behind');
});

test('says how a queued pull left the queue, once the status has it no more', () => {
  const prompt = `${CMD} web=rebase,push`, at = '2026-10-22T10:01:05Z';
  const sent = w.mainLast({ last: { prompt, delivered: 'typed', session: 'PROJ-1040-1', at } });
  assert.deepStrictEqual(sent, { prompt, delivered: 'typed', session: 'PROJ-1040-1', dropped: '', at: Date.parse(at) });
  assert.strictEqual(w.mainLast({}), null);
  assert.strictEqual(w.mainLast({ last: 'x' }), null);
  const was = { at: Date.parse('2026-10-22T10:00:00Z'), prompt };
  assert.strictEqual(w.queueLeft(was, null, sent), sent);
  assert.strictEqual(w.queueLeft(was, was, sent), null, 'still queued');
  assert.strictEqual(w.queueLeft(null, null, sent), null, 'nothing was queued: an older pull');
  assert.strictEqual(w.queueLeft(was, null, { ...sent, at: Date.parse('2026-10-22T09:59:00Z') }), null, 'left before this one was queued');
  assert.strictEqual(w.queueLeft(was, null, null), null);
  // plain words, never the command (the toast's tooltip has it: pullText)
  for (const [l, want] of [
    [sent, "PROJ-1040's queued pull of main went to PROJ-1040-1"],
    [{ ...sent, delivered: 'resumed', session: 'PROJ-1040-2' }, "PROJ-1040's queued pull of main went to PROJ-1040-2, its conversation resumed"],
    [{ ...sent, delivered: 'started', session: 'PROJ-1040-2' }, "PROJ-1040's queued pull of main started PROJ-1040-2"],
    [{ prompt, dropped: 'up-to-date: no repo of PROJ-1040 is behind origin/main as the last fetch left it', at: 1 }, "PROJ-1040's queued pull of main was dropped: up-to-date: no repo of PROJ-1040 is behind origin/main as the last fetch left it"],
  ]) assert.strictEqual(w.leftText(l, 'PROJ-1040'), want);
  assert.strictEqual(w.pullText('PROJ-1040', prompt), prompt, 'the tooltip names what it typed');
});

test('says where Pull in went: typed, typed while it works (Send Now), resumed or started, with the session', () => {
  const cmd = `${CMD} web=rebase,push`, sent = more => ({ ok: true, key: 'PROJ-1040', prompt: cmd, delivered: 'typed', session: 'PROJ-1040-1', ...more });
  const picked = { web: { strategy: 'rebase', push: true }, api: { strategy: 'skip', push: false } };
  assert.deepStrictEqual(w.pullOutcome(sent(), 200, { key: 'PROJ-1040', picked }),
    { ok: true, text: 'Sent to PROJ-1040-1: it pulls in main for web', session: 'PROJ-1040-1', prompt: cmd, retry: false, copy: false, warn: false, queued: false, sendNow: false, look: false, refused: {} });
  for (const [more, want] of [
    [{ working: true }, 'Sent to PROJ-1040-1 while it works: it pulls in main for web after this turn'],
    [{ delivered: 'resumed', session: 'PROJ-1040-2' }, "Resumed PROJ-1040's conversation in PROJ-1040-2: it pulls in main for web"],
    [{ delivered: 'started', session: 'PROJ-1040-2' }, 'Started PROJ-1040-2: it pulls in main for web'],
    [{ ok: false, output: 'the prompt was typed, but its Enter failed' }, 'Sent to PROJ-1040-1: it pulls in main for web, but the prompt was typed, but its Enter failed: press Enter in its terminal'],
  ]) assert.strictEqual(w.pullOutcome(sent(more), 200, { key: 'PROJ-1040', picked }).text, want);
  assert.strictEqual(w.pullOutcome(sent(), 200, { key: 'PROJ-1040' }).text, 'Sent to PROJ-1040-1: it pulls in main', 'with no choices known it names no repo');
  const enter = w.pullOutcome(sent({ ok: false, output: 'x' }), 200, { key: 'PROJ-1040' });
  assert.deepStrictEqual([enter.ok, enter.warn, enter.session], [true, true, 'PROJ-1040-1']);
});

test('a choice refused, as the repos changed since the dialog read them, says why by repo, with Look again', () => {
  const refused = w.pullOutcome({ error: 'refused', detail: 'docs: update is not offered: its branch has 1 commit of its own', repos: { docs: 'update is not offered: its branch has 1 commit of its own' } }, 409, { key: 'PROJ-1040' });
  assert.deepStrictEqual([refused.ok, refused.look, refused.retry, refused.copy, refused.refused], [false, true, false, false, { docs: 'update is not offered: its branch has 1 commit of its own' }]);
  assert.strictEqual(refused.text, 'Not sent: the repos changed since this dialog read them (docs: update is not offered: its branch has 1 commit of its own). Look again to see what each repo offers now.');
  const fresh = w.pullOutcome({ error: 'up-to-date', detail: 'no repo of PROJ-1040 is behind origin/main as the last fetch left it' }, 409, { key: 'PROJ-1040' });
  assert.deepStrictEqual([fresh.text, fresh.look, fresh.retry], ['Nothing to pull in: no repo of PROJ-1040 is behind origin/main as the last fetch left it', true, false]);
  assert.strictEqual(w.pullOutcome({ error: 'all-skipped', detail: 'every repo of PROJ-1040 is skipped: nothing to pull in' }, 409, { key: 'PROJ-1040' }).text,
    'Nothing to pull in: every repo of PROJ-1040 is skipped: nothing to pull in');
});

test('says why Pull in reached no session, offering the command to paste or a retry', () => {
  const cmd = `${CMD} web=rebase`, why = (body, status = 409) => w.pullOutcome({ prompt: cmd, ...body }, status, { key: 'PROJ-1040' });
  assert.deepStrictEqual(why({ error: 'waiting', detail: 'it asks for a permission', name: 'PROJ-1040-1' }),
    { ok: false, text: 'PROJ-1040-1 is waiting for you (it asks for a permission): answer it, then Pull in again', session: 'PROJ-1040-1', prompt: cmd, retry: true, copy: true, warn: false, queued: false, sendNow: false, look: false, refused: {} });
  const outside = why({ error: 'external', detail: 'claude (pid 7) runs PROJ-1040 outside Workbench\'s terminals, in /ws/PROJ-1040' });
  assert.strictEqual(outside.text, "PROJ-1040's Claude session runs outside Workbench (claude (pid 7) runs PROJ-1040 outside Workbench's terminals, in /ws/PROJ-1040): copy the pull's prompt and paste it there yourself");
  assert.deepStrictEqual([outside.copy, outside.retry], [true, false]);
  const busy = why({ error: 'busy', detail: 'claude in PROJ-1040-1 has not registered yet', name: 'PROJ-1040-1' });
  assert.deepStrictEqual([busy.text, busy.retry, busy.copy], ['PROJ-1040-1 is busy (claude in PROJ-1040-1 has not registered yet): Pull in again in a moment', true, false]);
  assert.strictEqual(why({ error: 'submitting', detail: 'Pull in latest main of PROJ-1040 is being sent' }).text, 'Pull in latest main of PROJ-1040 is being sent: Pull in again once it went');
  assert.strictEqual(why({ error: 'no-directory', detail: 'its conversation ran in ~/ws/gone' }).text, "PROJ-1040's Claude session did not take it: its conversation ran in ~/ws/gone");
  const bad = w.pullOutcome(null, 400, { key: 'PROJ-1040', error: 'web\'s strategy "rebsae" is none of rebase, squash, merge, update, skip' });
  assert.deepStrictEqual([bad.ok, bad.text, bad.retry, bad.copy], [false, 'web\'s strategy "rebsae" is none of rebase, squash, merge, update, skip', false, false]);
  const down = w.pullOutcome(null, 0, { key: 'PROJ-1040', error: 'Failed to fetch' });
  assert.deepStrictEqual([down.text, down.retry], ['Cannot reach Workbench: Failed to fetch', true]);
});

test('a pull the session cannot take yet is queued: it goes once the session is idle, Send Now typing it now into one at work', () => {
  const cmd = `${CMD} web=rebase,push api=merge,push`, queued = c => w.pullOutcome({ ok: false, key: 'PROJ-1040', prompt: cmd, session: c.name || '', queued: true, queuedAt: '2026-10-22T10:00:00Z', conflict: c }, 200, { key: 'PROJ-1040', picked: { web: { strategy: 'rebase', push: true }, api: { strategy: 'merge', push: true }, docs: { strategy: 'skip', push: false } } });
  assert.deepStrictEqual(queued({ error: 'busy', detail: 'claude is busy', name: 'PROJ-1040-1' }), {
    ok: true, text: 'Queued: the pull of main for api and web goes to PROJ-1040-1 once it is idle (claude is busy). Send Now types it now, and Claude Code runs it after this turn.',
    session: 'PROJ-1040-1', prompt: cmd, retry: false, copy: false, warn: false, queued: true, sendNow: true, look: false, refused: {},
  });
  const asking = queued({ error: 'waiting', detail: 'permission prompt', name: 'PROJ-1040-1' });
  assert.deepStrictEqual([asking.ok, asking.queued, asking.sendNow, asking.session, asking.text],
    [true, true, false, 'PROJ-1040-1', 'Queued: the pull of main for api and web goes to PROJ-1040-1 once it is idle. It is waiting for you (permission prompt): answer it first.']);
  assert.strictEqual(w.pullOutcome({ ok: true, key: 'PROJ-1040', prompt: cmd, delivered: 'typed', session: 'PROJ-1040-1' }, 200, { key: 'PROJ-1040' }).queued, false);
});

test("reads main-status's queued pull, and says it waits, or that Pull in sends other choices in its place", () => {
  const prompt = `${CMD} web=rebase,push`;
  const q = w.mainQueued({ queued: { key: 'PROJ-1040', prompt, repos: { web: { strategy: 'rebase', push: true }, api: { strategy: 'yolo' }, docs: null }, queuedAt: '2026-10-22T10:00:00Z',
    conflict: { error: 'busy', detail: 'claude is busy', name: 'PROJ-1040-1' }, attempts: 2, lastError: 'external: claude (pid 7) runs PROJ-1040 outside Workbench' } });
  assert.deepStrictEqual(q, { at: Date.parse('2026-10-22T10:00:00Z'), error: 'busy', detail: 'claude is busy', session: 'PROJ-1040-1', lastError: 'external: claude (pid 7) runs PROJ-1040 outside Workbench',
    prompt, repos: { web: { strategy: 'rebase', push: true } } });
  assert.strictEqual(w.queuedText(q, 'PROJ-1040'),
    'Queued: the pull of main for web goes to PROJ-1040-1 once it is idle (claude is busy). Send Now types it now, and Claude Code runs it after this turn. Its last try failed: external: claude (pid 7) runs PROJ-1040 outside Workbench.');
  assert.strictEqual(w.queuedText(q, 'PROJ-1040', prompt), w.queuedText(q, 'PROJ-1040'));
  assert.strictEqual(w.queuedText({ ...q, lastError: '' }, 'PROJ-1040', `${CMD} web=merge docs=update`, { web: { strategy: 'merge', push: false }, docs: { strategy: 'update', push: false } }),
    'Queued: the pull of main for web goes to PROJ-1040-1 once it is idle (claude is busy). Pull in sends the pull of main for docs and web in its place.');
  assert.strictEqual(w.queuedText({ ...q, lastError: '' }, 'PROJ-1040', ''), 'Queued: the pull of main for web goes to PROJ-1040-1 once it is idle (claude is busy).');
  assert.strictEqual(w.queuedText({ error: 'busy' }, 'nt-fix-x'), "Queued: the pull of main goes to nt-fix-x's Claude session once it is idle. Send Now types it now, and Claude Code runs it after this turn.");
  assert.strictEqual(w.mainQueued({ queued: null }), null);
  assert.strictEqual(w.mainQueued({}), null);
  assert.strictEqual(w.mainQueued(null), null);
  assert.deepStrictEqual(w.mainQueued({ queued: { queuedAt: 'x' } }), { at: 0, error: '', detail: '', session: '', lastError: '', prompt: '', repos: {} });
});

test('the strategies, in the order a row offers them, have their words and what each does', () => {
  assert.deepStrictEqual(Object.keys(w.STRATEGIES), ['rebase', 'squash', 'merge', 'update', 'skip']);
  assert.deepStrictEqual(Object.values(w.STRATEGIES).map(s => s[0]), ['Rebase', 'Rebase into one commit', 'Merge', 'Update to main', 'Skip']);
});

test('a pull by a prompt: what Pull in types is the prompt filled in, and its words name it with the choices', () => {
  P.set(PROMPT);
  const choices = w.pullChoices(REPOS), picked = w.pullRepos(REPOS, choices), words = 'api=merge,push docs=update infra=skip web=rebase,push worker=skip';
  const cmd = w.pullCommand('PROJ-1040', REPOS, choices);
  assert.strictEqual(cmd, `Bring PROJ-1040's branches up to date with origin/main, each repo as chosen: ${words}. Leave any repo not named alone. In each named repo's worktree under /home/me/code/spaces/PROJ-1040:\n1. Check that it is on the ticket's branch with no rebase, merge or cherry-pick in progress, then run \`git fetch origin main\`. Stash the uncommitted changes that belong to the work, never web/node_modules, go.work, go.work.sum or anything under /home/me/code/spaces/PROJ-1040/ticket-docs, and bring them back at the end, still uncommitted.\n2. rebase: \`git rebase origin/main\`. squash: rebase, then squash the branch's commits into one with the first one's message. merge: \`git merge origin/main\`. update, for a branch with no commits of its own: \`git merge --ff-only origin/main\`. skip: nothing.\n3. At a conflict you cannot resolve with confidence, put the repo back as it was and say what decision it needs.\n4. Run the repo's quick checks (its build, and the tests of the packages the branch changes) before any push.\n5. With ,push: push once done, with --force-with-lease --force-if-includes after a rebase or squash. Never push a repo without ,push, never create a branch on origin, and stop at a refused push.\nThen record each head you rebased, squashed or merged with \`/home/me/bin/tix repo PROJ-1040 <repo> --commit <sha>\`, add a dated entry for this pull to a "Main pulled in" section at the end of /home/me/code/spaces/PROJ-1040/ticket-docs/PROJ-1040-review.md if the hand-off is written, and report per repo what moved, each conflict, the checks and the push.`);
  assert.strictEqual(w.pullNoteTip('PROJ-1040', 'PROJ-1040-1', cmd, picked), `Types the pull prompt for PROJ-1040 (${words}) into PROJ-1040-1, PROJ-1040's Claude session`);
  const sent = w.pullOutcome({ ok: true, key: 'PROJ-1040', prompt: cmd, delivered: 'typed', session: 'PROJ-1040-1' }, 200, { key: 'PROJ-1040', picked });
  assert.deepStrictEqual([sent.text, sent.prompt, w.pullText('PROJ-1040', sent.prompt, picked)], ['Sent to PROJ-1040-1: it pulls in main for api, docs and web', cmd, `the pull prompt for PROJ-1040 (${words})`],
    'the words are plain, the tooltip names the prompt; Copy Prompt copies it whole');
  const outside = w.pullOutcome({ prompt: cmd, error: 'external', detail: 'claude (pid 7) runs PROJ-1040 outside Workbench\'s terminals' }, 409, { key: 'PROJ-1040', picked });
  assert.deepStrictEqual([outside.text, outside.prompt, outside.copy],
    ["PROJ-1040's Claude session runs outside Workbench (claude (pid 7) runs PROJ-1040 outside Workbench's terminals): copy the pull's prompt and paste it there yourself", cmd, true]);
  const queued = w.pullOutcome({ ok: false, key: 'PROJ-1040', prompt: cmd, session: 'PROJ-1040-1', queued: true, conflict: { error: 'busy', detail: 'claude is busy', name: 'PROJ-1040-1' } }, 200, { key: 'PROJ-1040', picked });
  assert.strictEqual(queued.text, 'Queued: the pull of main for api, docs and web goes to PROJ-1040-1 once it is idle (claude is busy). Send Now types it now, and Claude Code runs it after this turn.');
  const q = w.mainQueued({ queued: { key: 'PROJ-1040', prompt: cmd, repos: picked, conflict: { error: 'busy', name: 'PROJ-1040-1' } } });
  const merge = { ...choices, web: { strategy: 'merge', push: false } }, other = w.pullCommand('PROJ-1040', REPOS, merge);
  assert.strictEqual(w.queuedText(q, 'PROJ-1040', other, w.pullRepos(REPOS, merge)), 'Queued: the pull of main for api, docs and web goes to PROJ-1040-1 once it is idle. '
    + 'Pull in sends the pull of main for api, docs and web in its place.');
  assert.strictEqual(w.queuedText(q, 'PROJ-1040', cmd, picked), w.queuedText(q, 'PROJ-1040'), 'the rows send what is queued');
  assert.strictEqual(w.leftText({ prompt: cmd, delivered: 'typed', session: 'PROJ-1040-1', at: 1 }, 'PROJ-1040'), "PROJ-1040's queued pull of main went to PROJ-1040-1");
});

test('a pull by the built-in prompt, the profile setting none', () => {
  P.set(OFF);
  const choices = w.pullChoices(REPOS), picked = w.pullRepos(REPOS, choices), words = 'api=merge,push docs=update infra=skip web=rebase,push worker=skip';
  const cmd = w.pullCommand('PROJ-1040', REPOS, choices);
  assert.ok(cmd.startsWith(`Pull the latest origin/main into PROJ-1040's repos, each as chosen: ${words}. Leave any repo not named alone. In each named repo's worktree under /home/me/.local/share/workbench/spaces/PROJ-1040:\n1. `), cmd);
  assert.ok(cmd.includes('/home/me/.local/share/workbench/spaces/PROJ-1040/ticket-docs/PROJ-1040-review.md') && !cmd.includes('{'), 'the key filled in everywhere');
  assert.strictEqual(w.pullNoteTip('PROJ-1040', '', cmd, picked), `Types the built-in pull prompt for PROJ-1040 (${words}) into PROJ-1040's Claude session, resumed or started when none runs`);
  assert.strictEqual(w.pullOutcome({ ok: true, key: 'PROJ-1040', prompt: cmd, delivered: 'started', session: 'PROJ-1040-2' }, 200, { key: 'PROJ-1040', picked }).text,
    'Started PROJ-1040-2: it pulls in main for api, docs and web');
  assert.strictEqual(w.queuedText({ error: 'busy' }, 'nt-fix-x'), "Queued: the pull of main goes to nt-fix-x's Claude session once it is idle. Send Now types it now, and Claude Code runs it after this turn.");
});

test('a pull held for the session\'s helpers names them (bg-hold-approve)', () => {
  const q = { error: 'helpers', detail: '2 helpers still running: designer, reviewer', session: 'PROJ-1040-1', lastError: '', prompt: `${CMD} web=rebase`, repos: { web: { strategy: 'rebase', push: false } } };
  assert.strictEqual(w.queuedText(q, 'PROJ-1040'), 'Queued: the pull of main for web goes to PROJ-1040-1 once its 2 helpers finish (designer, reviewer). Send Now types it now, and Claude Code runs it after this turn.');
  assert.strictEqual(w.queuedText({ ...q, detail: '1 helper still running: designer' }, 'PROJ-1040'), 'Queued: the pull of main for web goes to PROJ-1040-1 once its helper finishes (designer). Send Now types it now, and Claude Code runs it after this turn.');
});
