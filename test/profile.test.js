// Tests for web/profile.js, the page's profile: the template engine against the cases texts_test.go
// runs too, the load that retries and then fails with what it got, the 401 that goes to the login
// page, and what the page reads of the example profile and of none (test/fixtures/profile.json and
// profile-off.json, which profile_test.go writes from GET /api/profile). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../web/profile.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const CASES = JSON.parse(read('testdata', 'texts', 'cases.json'));
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));
const PULL_PROMPT = JSON.parse(read('test', 'fixtures', 'profile-pull-prompt.json'));

// answer is a fetch answer of status with body.
const answer = (status, body) => ({ ok: status >= 200 && status < 300, status, statusText: status === 500 ? 'Internal Server Error' : '',
  json: async () => JSON.parse(body), text: async () => body });

// stubs are a fetch that answers the next of answers each call (an Error is thrown), a sleep that
// keeps the waits asked for, and a login that counts the redirects.
function stubs(answers) {
  const calls = [], waits = [];
  let logins = 0;
  return {
    calls, waits, logins: () => logins,
    opts: {
      fetch: async (url, init) => {
        calls.push([url, init]);
        const a = answers[calls.length - 1];
        if (a instanceof Error) throw a;
        return a;
      },
      sleep: async ms => { waits.push(ms); },
      login: () => { logins++; },
    },
  };
}

test.afterEach(() => P.reset());

test('fills templates as the Go engine does', () => {
  for (const c of CASES.fill) assert.strictEqual(P.fill(c.tpl, c.vars), c.want, c.name);
  assert.strictEqual(P.fill('[[{a}', { a: 'x' }), '[[x');
  assert.strictEqual(P.fill(null, { a: 'x' }), '');
  assert.strictEqual(P.fill('{a} {b}', null), '');
  assert.strictEqual(P.fill('{n}', { n: 0 }), '0');
});

test('loads the profile, trying again after 1, 2 and 4 s', async () => {
  const s = stubs([new Error('connection refused'), answer(502, ''), answer(500, 'boom'), answer(200, JSON.stringify(ON))]);
  assert.strictEqual(P.isLoaded(), false);
  const got = await P.load(s.opts);
  assert.deepStrictEqual(got, ON);
  assert.deepStrictEqual(s.waits, [1000, 2000, 4000]);
  assert.deepStrictEqual(s.calls.map(c => c[0]), ['/api/profile', '/api/profile', '/api/profile', '/api/profile']);
  assert.strictEqual(s.calls[0][1].cache, 'no-store');
  assert.strictEqual(P.isLoaded(), true);
  assert.strictEqual(P.get(), got);
});

test('fails after four tries, naming the route and the last answer, and loads nothing', async () => {
  const s = stubs([answer(500, 'boom'), answer(500, 'boom'), answer(503, ''), answer(500, 'the config is broken')]);
  await assert.rejects(P.load(s.opts), { message: 'GET /api/profile answered 500: the config is broken' });
  assert.strictEqual(s.calls.length, 4);
  assert.strictEqual(P.isLoaded(), false);
  assert.strictEqual(P.get(), P.DEFAULTS);
  const down = stubs([0, 1, 2, 3].map(() => new Error('Failed to fetch')));
  await assert.rejects(P.load(down.opts), { message: 'GET /api/profile answered Failed to fetch' });
  const unparsed = stubs([0, 1, 2, 3].map(() => answer(200, '{')));
  await assert.rejects(P.load(unparsed.opts), /GET \/api\/profile answered .*JSON/);
  const bare = stubs([0, 1, 2, 3].map(() => answer(500, '')));
  await assert.rejects(P.load(bare.opts), { message: 'GET /api/profile answered 500 Internal Server Error' });
});

test('a 401 goes to the login page at once, without trying again', async () => {
  const s = stubs([answer(401, 'unauthorized'), answer(200, JSON.stringify(ON))]);
  await assert.rejects(P.load(s.opts), err => err.unauthorized === true && err.message === 'unauthorized');
  assert.strictEqual(s.logins(), 1);
  assert.strictEqual(s.calls.length, 1);
  assert.deepStrictEqual(s.waits, []);
  assert.strictEqual(P.isLoaded(), false);
});

test('reads nothing as it loads, and answers the generic defaults until a profile is set', () => {
  assert.strictEqual(P.isLoaded(), false);
  assert.strictEqual(P.get(), P.DEFAULTS);
  assert.ok(Object.isFrozen(P.DEFAULTS.features) && Object.isFrozen(P.DEFAULTS.operations.ticket.skills));
  P.set(ON);
  assert.strictEqual(P.get(), ON);
  P.reset();
  assert.strictEqual(P.get(), P.DEFAULTS);
});

test('the generic defaults are the server\'s answer for no profile, but for the previews it words', () => {
  const { previews: served, ...rest } = OFF;
  const { previews: none, ...defaults } = P.DEFAULTS;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(defaults)), rest);
  assert.deepStrictEqual(Object.keys(none).sort(), Object.keys(served).sort());
});

test('features, texts and examples of the example profile and of none', () => {
  P.set(ON);
  assert.strictEqual(P.feature('devEnv'), true);
  assert.strictEqual(P.feature('nope'), false);
  assert.strictEqual(P.text('ui.status_starting'), 'Not in the ledger yet: /ticket:ticket adds it once it runs');
  assert.strictEqual(P.text('ui.approve_partial_note'), 'The ticket stays in review until you approve Everything: its PRs stay drafts.');
  assert.strictEqual(P.get().examples.issueKey, 'PROJ-123');
  P.set(OFF);
  assert.strictEqual(P.feature('devEnv'), false);
  assert.strictEqual(P.text('ui.status_starting'), 'Not in the ledger yet: its session adds it once it runs');
  P.set({ texts: {} });
  assert.strictEqual(P.text('ui.status_exited'), P.DEFAULTS.texts['ui.status_exited']);
  assert.strictEqual(P.text('ui.no_such'), '');
});

test('names the operations, and fills the previews of what is typed', () => {
  P.set(ON);
  assert.deepStrictEqual(P.op('ticket'), { mode: 'skill', skills: ['/ticket:ticket'], label: '/ticket:ticket' });
  assert.strictEqual(P.opLabel('ticket', 'PROJ-12'), '/ticket:ticket PROJ-12');
  assert.strictEqual(P.opLabel('ticket'), '/ticket:ticket');
  assert.strictEqual(P.opLabel('approve', 'PROJ-12'), '/ticket:commit PROJ-12 and /ticket:draft-pr PROJ-12');
  assert.strictEqual(P.opLabel('pullMain', 'PROJ-12'), '/ticket:pull-main PROJ-12');
  assert.strictEqual(P.op('reviewRound').defersTo, '/ticket:ticket');
  assert.strictEqual(P.preview('ticketStart', { key: 'PROJ-12' }), '/ticket:ticket PROJ-12');
  assert.strictEqual(P.preview('submit', { key: 'nt-fix-login' }), 'nt-fix-login has been reviewed and approved. Run /ticket:commit nt-fix-login, then /ticket:draft-pr nt-fix-login.');
  assert.strictEqual(P.preview('pullMain', { key: 'PROJ-12', choices: 'api=rebase,push' }), '/ticket:pull-main PROJ-12 api=rebase,push');
  P.set({ ...ON, operations: { ...ON.operations, pullMain: PULL_PROMPT.operation }, previews: { ...ON.previews, pullMain: PULL_PROMPT.preview } });
  assert.strictEqual(P.opLabel('pullMain', 'PROJ-12'), 'the pull prompt for PROJ-12');
  assert.strictEqual(P.preview('pullMain', { key: 'PROJ-12', choices: 'api=rebase,push' }),
    "Bring PROJ-12's branches up to date with origin/main, each repo as chosen: api=rebase,push. Leave any repo not named alone. In each named repo's worktree under /home/me/code/spaces/PROJ-12:\n1. Check that it is on the ticket's branch with no rebase, merge or cherry-pick in progress, then run `git fetch origin main`. Stash the uncommitted changes that belong to the work, never web/node_modules, go.work, go.work.sum or anything under /home/me/code/spaces/PROJ-12/ticket-docs, and bring them back at the end, still uncommitted.\n2. rebase: `git rebase origin/main`. squash: rebase, then squash the branch's commits into one with the first one's message. merge: `git merge origin/main`. update, for a branch with no commits of its own: `git merge --ff-only origin/main`. skip: nothing.\n3. At a conflict you cannot resolve with confidence, put the repo back as it was and say what decision it needs.\n4. Run the repo's quick checks (its build, and the tests of the packages the branch changes) before any push.\n5. With ,push: push once done, with --force-with-lease --force-if-includes after a rebase or squash. Never push a repo without ,push, never create a branch on origin, and stop at a refused push.\nThen record each head you rebased, squashed or merged with `/home/me/bin/tix repo PROJ-12 <repo> --commit <sha>`, add a dated entry for this pull to a \"Main pulled in\" section at the end of /home/me/code/spaces/PROJ-12/ticket-docs/PROJ-12-review.md if the hand-off is written, and report per repo what moved, each conflict, the checks and the push.");
  P.set(OFF);
  assert.strictEqual(P.opLabel('ticket', 'PROJ-12'), 'the built-in ticket prompt for PROJ-12');
  assert.strictEqual(P.opLabel('board'), '');
  const start = P.preview('ticketStartNoTicket', { key: 'nt-fix-login', key_lower: 'nt-fix-login', session_id: '<its session id>' });
  assert.match(start, /^Work on nt-fix-login until it is ready for review/);
  assert.match(start, /its brief, \/home\/me\/\.local\/share\/workbench\/docs\/nt-fix-login-brief\.md, stands in/);
  assert.match(P.preview('ticketStart', { key: 'PROJ-12', key_lower: 'proj-12' }), /qa\/proj-12_before_<state>\.png/);
  P.reset();
  assert.strictEqual(P.op('nope').mode, 'builtin');
  assert.strictEqual(P.preview('ticketStart', { key: 'PROJ-12' }), '');
});

test('names the lanes and the statuses by the workflow, with the stage chips and the Jira goals', () => {
  P.set(ON);
  assert.deepStrictEqual(['todo', 'sessions', 'research', 'in-review', 'merged', 'staging', 'done', 'parked'].map(P.laneName),
    ['To Do', 'Sessions', 'Research', 'In Review', 'Ready to Ship', 'Released', 'Done', 'Parked']);
  assert.deepStrictEqual(['todo', 'pr-open', 'in-review', 'merged', 'awaiting-review', 'odd'].map(P.statusLabel),
    ['To Do', 'PR open', 'In Review', 'Ready to Ship', 'Awaiting review', 'odd']);
  assert.deepStrictEqual(P.stages().map(s => [s.id, s.name, s.short]),
    [['progress', 'In Progress', 'Progress'], ['review', 'In Review', 'Review'], ['deploy', 'Ready to Ship', 'Ship'], ['staging', 'Released', 'Released']]);
  assert.deepStrictEqual(['merged', 'in-review', 'done'].map(P.jiraGoal), ['Ready to Ship', 'In Review', '']);
  P.set(OFF);
  assert.deepStrictEqual(['todo', 'in-review', 'merged', 'staging'].map(P.laneName), ['To Do', 'In review', 'Merged', '']);
  assert.deepStrictEqual(P.stages(), []);
  assert.deepStrictEqual(['merged', 'in-review'].map(P.jiraGoal), ['', '']);
});
