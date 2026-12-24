// Tests for the demo world's stand-ins of testdata/demo: gh.mjs, the made-up GitHub of --github, as
// Workbench runs gh (a merge run reading a PR through CI to merged, the searches, the writes), and
// walk.mjs, claude writing a walkthrough of a branch's changes, its stream ending in a result whose
// walkthrough names lines the files have.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync, execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const DEMO = join(__dirname, '..', 'testdata', 'demo');
const T0 = Date.parse('2026-12-01T10:00:00Z');
const URL41 = 'https://github.com/acme/api/pull/41', URL88 = 'https://github.com/acme/web/pull/88', URL39 = 'https://github.com/acme/api/pull/39';

const pr = (url, extra) => {
  const [, , , owner, repo, , n] = url.split('/');
  return { url, owner, repo, number: Number(n), ticket: 'PROJ-13', title: 'PROJ-13: Call them customers', state: 'OPEN', draft: false, ci: 'green',
    head: 'me/PROJ-13', base: 'main', sha: 'abc123', createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-12-01T09:00:00Z', mergedAt: null,
    reviews: [{ login: 'dana', state: 'APPROVED', at: '2026-12-01T08:00:00Z' }], requested: [], ...extra };
};

// world is a gh state of PROJ-13's two approved PRs, api#41's CI running, and PROJ-9's api#39 waiting
// on a review, and the teammates' PRs given; gh runs gh.mjs on it at the clock's ms after T0.
function world(t, teammates = []) {
  const dir = mkdtempSync(join(tmpdir(), 'demo-gh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, 'prs.json');
  writeFileSync(state, JSON.stringify({ ciSeconds: 20, prs: [
    pr(URL41, { ci: 'running' }), pr(URL88),
    pr(URL39, { ticket: 'PROJ-9', title: 'PROJ-9: Remind customers', head: 'me/PROJ-9', reviews: [], requested: ['dana'] }),
    ...teammates,
  ] }));
  const gh = (at, ...args) => {
    const r = spawnSync(process.execPath, [join(DEMO, 'gh.mjs'), ...args], { env: { PATH: process.env.PATH, DEMO_GH_STATE: state, DEMO_GH_NOW: String(T0 + at * 1000) }, encoding: 'utf8' });
    return { out: r.stdout, err: r.stderr, code: r.status };
  };
  return { gh, state };
}

// read is what Workbench's PR query reads of url at second at: its state, CI and merge state.
function read(gh, at, url) {
  const [, , , owner, repo, , n] = url.split('/');
  const r = gh(at, 'api', 'graphql', '-f', 'query=query($owner: String!, $repo: String!, $number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $number) { url } } }',
    '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${n}`);
  if (r.code !== 0) return { code: r.code, err: r.err.trim() };
  const p = JSON.parse(r.out).data.repository.pullRequest;
  if (!p) return { code: r.code, err: 'no pull request in the answer' };
  const rollup = p.commits.nodes[0].commit.statusCheckRollup;
  return { state: p.state, ci: rollup && rollup.state, merge: p.mergeStateStatus, review: p.reviewDecision };
}

const merge = (gh, at, n, repo) => gh(at, 'pr', 'merge', String(n), '-R', repo, '--squash');

test('gh: a merge run\'s reads and merges, CI running until its time, a merge restarting the ticket\'s other PRs\' CI', t => {
  const { gh } = world(t);
  const steps = [
    { name: 'api#41 first read: its CI runs, its clock starts', do: () => read(gh, 0, URL41), want: { state: 'OPEN', ci: 'PENDING', merge: 'BLOCKED', review: 'APPROVED' } },
    { name: 'refused while CI runs', do: () => merge(gh, 5, 41, 'acme/api').code, want: 1 },
    { name: 'still running a second before its time', do: () => read(gh, 19, URL41).ci, want: 'PENDING' },
    { name: 'green at its time, clean', do: () => read(gh, 20, URL41), want: { state: 'OPEN', ci: 'SUCCESS', merge: 'CLEAN', review: 'APPROVED' } },
    { name: 'web#88 green before', do: () => read(gh, 21, URL88).ci, want: 'SUCCESS' },
    { name: 'merges', do: () => { const r = merge(gh, 22, 41, 'acme/api'); return [r.code, r.err.trim()]; }, want: [0, '✓ Squashed and merged pull request acme/api#41 (PROJ-13: Call them customers)'] },
    { name: 'GitHub reports it merged', do: () => read(gh, 23, URL41).state, want: 'MERGED' },
    { name: 'merged again: refused', do: () => merge(gh, 24, 41, 'acme/api').err.trim(), want: 'X Pull request acme/api#41 was already merged' },
    { name: 'web#88\'s CI runs again on its new base', do: () => read(gh, 25, URL88).ci, want: 'PENDING' },
    { name: 'api#39 of another ticket kept its CI', do: () => read(gh, 25, URL39).ci, want: 'SUCCESS' },
    { name: 'and goes green 20s after the merge', do: () => read(gh, 42, URL88).ci, want: 'SUCCESS' },
    { name: 'api#39 waits on a review: refused', do: () => merge(gh, 26, 39, 'acme/api').err.trim(), want: 'X Pull request acme/api#39 is not mergeable: the base branch policy prohibits the merge.' },
    { name: 'the REST read of a merged PR', do: () => JSON.parse(gh(27, 'api', 'repos/acme/api/pulls/41').out), want: { number: 41, html_url: URL41, title: 'PROJ-13: Call them customers', state: 'closed', merged: true, head: { sha: 'abc123', ref: 'me/PROJ-13' }, base: { ref: 'main' } } },
  ];
  for (const s of steps) assert.deepStrictEqual(s.do(), s.want, s.name);
});

test('gh: a PR it has not, and commands it does not do, fail as gh fails', t => {
  const { gh } = world(t);
  const cases = [
    { name: 'no such PR', got: read(gh, 0, 'https://github.com/acme/api/pull/7'), want: { code: 1, err: 'gh: Could not resolve to a PullRequest with the number of 7.' } },
    { name: 'unknown command', got: (r => [r.code, r.err.trim()])(gh(0, 'repo', 'clone', 'acme/api')), want: [1, 'unknown command "repo clone" for "gh"'] },
    { name: 'another host', got: gh(0, 'api', 'graphql', '--hostname', 'ghe.example.com', '-f', 'query={ viewer { login } }').code, want: 1 },
    { name: 'approving one\'s own PR', got: gh(0, 'pr', 'review', '88', '-R', 'acme/web', '--approve').code, want: 1 },
  ];
  for (const c of cases) assert.deepStrictEqual(c.got, c.want, c.name);
});

test('gh: the searches by alias, an @include off left out, viewer and rateLimit; pr list and view; config', t => {
  const { gh } = world(t);
  const query = 'query($named: String!, $asked: String!, $merged: String!, $readMerged: Boolean!) { viewer { login } rateLimit { cost } ' +
    'named: search(type: ISSUE, query: $named, first: 10) { nodes { url } } asked: search(type: ISSUE, query: $asked, first: 10) { nodes { url } } ' +
    'merged: search(type: ISSUE, query: $merged, first: 10) @include(if: $readMerged) { nodes { url } } }';
  const r = JSON.parse(gh(0, 'api', 'graphql', '-f', 'query=' + query, '-f', 'named=is:pr is:open archived:false author:@me "PROJ-13" sort:updated-desc',
    '-f', 'asked=is:pr is:open review-requested:@me', '-f', 'merged=is:merged', '-F', 'readMerged=false').out).data;
  const cases = [
    { name: 'named: PROJ-13\'s open PRs', got: r.named.nodes.map(n => n.url).sort(), want: [URL41, URL88] },
    { name: 'asked of me: none, every PR being mine', got: r.asked.issueCount, want: 0 },
    { name: 'an @include off', got: 'merged' in r, want: false },
    { name: 'viewer', got: r.viewer.login, want: 'jo-example' },
    { name: 'pr list by head', got: JSON.parse(gh(0, 'pr', 'list', '--repo', 'acme/api', '--head', 'me/PROJ-9', '--state', 'all', '--json', 'number,state,url').out), want: [{ number: 39, state: 'OPEN', url: URL39 }] },
    { name: 'pr view by address', got: JSON.parse(gh(0, 'pr', 'view', URL88, '--json', 'number,baseRefName,mergeCommit').out), want: { number: 88, baseRefName: 'main', mergeCommit: null } },
    { name: 'the signed-in user', got: gh(0, 'config', 'get', '-h', 'github.com', 'user').out, want: 'jo-example\n' },
  ];
  for (const c of cases) assert.deepStrictEqual(c.got, c.want, c.name);
});

test('gh: teammates\' PRs: read by link, found by the people qualifiers, with the viewer\'s review and request', t => {
  const URL43 = 'https://github.com/acme/api/pull/43', URL90 = 'https://github.com/acme/web/pull/90', URL44 = 'https://github.com/acme/api/pull/44';
  const { gh } = world(t, [
    pr(URL43, { author: 'dana', ticket: 'PROJ-21', title: 'PROJ-21: Page the invoice export', head: 'dana/PROJ-21', reviews: [], requested: ['jo-example'] }),
    pr(URL90, { author: 'lee', ticket: 'PROJ-22', title: 'PROJ-22: Show an overdue banner', head: 'lee/PROJ-22', sha: 'new456',
      reviews: [{ login: 'jo-example', state: 'CHANGES_REQUESTED', at: '2026-11-30T08:00:00Z', sha: 'old123' }] }),
    pr(URL44, { author: 'lee', ticket: 'PROJ-23', title: 'PROJ-23: Log slow invoice queries', head: 'lee/PROJ-23', reviews: [] }),
  ]);
  const ql = (query, vars) => JSON.parse(gh(0, 'api', 'graphql', '-H', 'X-Github-Next-Global-ID: 1', '-f', 'query=' + query, ...Object.entries(vars).flatMap(([k, v]) => ['-f', `${k}=${v}`])).out).data;
  const links = ql('query($u0: URI!, $u1: URI!, $u2: URI!, $u3: URI!) { viewer { login } u0: resource(url: $u0) { ... on PullRequest { url } } ' +
    'u1: resource(url: $u1) { ... on PullRequest { url } } u2: resource(url: $u2) { ... on PullRequest { url } } u3: resource(url: $u3) { ... on PullRequest { url } } }',
  { u0: URL43, u1: URL90, u2: URL39, u3: 'https://github.com/acme/api/pull/7' });
  const of = n => n && { url: n.url, author: n.author.login, mine: n.viewerDidAuthor, asked: !!n.viewerLatestReviewRequest,
    review: n.viewerLatestReview && [n.viewerLatestReview.state, n.viewerLatestReview.commit.oid, n.headRefOid] };
  const find = q => ql('query($q: String!) { s: search(type: ISSUE, query: $q, first: 10) { nodes { url } } }', { q }).s.nodes.map(n => n.url).sort();
  const cases = [
    { name: 'a teammate\'s PR asking your review, by link', got: of(links.u0), want: { url: URL43, author: 'dana', mine: false, asked: true, review: null } },
    { name: 'one you asked changes of, moved on since', got: of(links.u1), want: { url: URL90, author: 'lee', mine: false, asked: false, review: ['CHANGES_REQUESTED', 'old123', 'new456'] } },
    { name: 'your own, by link', got: of(links.u2), want: { url: URL39, author: 'jo-example', mine: true, asked: false, review: null } },
    { name: 'no PR at the link', got: links.u3, want: null },
    { name: 'asking your review', got: find('is:pr is:open review-requested:@me'), want: [URL43] },
    { name: 'involving you, not yours', got: find('is:pr is:open involves:@me -author:@me'), want: [URL43, URL90] },
    { name: 'reviewed by you, not yours', got: find('is:pr reviewed-by:@me -author:@me'), want: [URL90] },
    { name: 'yours', got: find('is:pr is:open author:@me'), want: [URL39, URL41, URL88] },
    { name: 'a teammate\'s, by name', got: find('is:pr author:lee'), want: [URL44, URL90] },
    { name: 'pr view names its author', got: JSON.parse(gh(0, 'pr', 'view', URL44, '--json', 'author').out), want: { author: { login: 'lee' } } },
  ];
  for (const c of cases) assert.deepStrictEqual(c.got, c.want, c.name);
});

test('gh demo ci sets a PR\'s CI, running for ciSeconds from then', t => {
  const { gh } = world(t);
  const steps = [
    { do: () => gh(100, 'demo', 'ci', URL88, 'red').out, want: `${URL88}: CI red\n` },
    { do: () => read(gh, 101, URL88), want: { state: 'OPEN', ci: 'FAILURE', merge: 'UNSTABLE', review: 'APPROVED' } },
    { do: () => gh(102, 'demo', 'ci', URL88, 'running').code, want: 0 },
    { do: () => [read(gh, 121, URL88).ci, read(gh, 122, URL88).ci], want: ['PENDING', 'SUCCESS'] },
  ];
  for (const [i, s] of steps.entries()) assert.deepStrictEqual(s.do(), s.want, String(i));
});

// walkthrough runs walk.mjs in root as Workbench runs claude, and answers its stream's lines.
function walkthrough(root, prompt) {
  const out = execFileSync(process.execPath, [join(DEMO, 'walk.mjs'), '-p', '--output-format', 'stream-json', '--session-id', 'sess-1', '--', prompt],
    { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } });
  return out.trim().split('\n').map(l => JSON.parse(l));
}

const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' });
function repo(dir, files, changed) {
  mkdirSync(dir, { recursive: true });
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text); }
  g(dir, 'init', '-q', '-b', 'main'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'base');
  g(dir, 'checkout', '-q', '-b', 'me/PROJ-12');
  for (const [f, text] of Object.entries(changed)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text); }
  g(dir, 'add', '-A'); g(dir, 'commit', '-q', '--allow-empty', '-m', 'change');
}
const lines = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
const tourOf = result => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(result)[1]);

test('walk: a space of worktrees gets a walkthrough of the changed files\' first changed lines, a repo at a time, four at most, its result a success', t => {
  const root = mkdtempSync(join(tmpdir(), 'demo-walk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const changedApi = lines(30).replace('line 12\n', 'line 12 changed\nline 12b\n');
  repo(join(root, 'api'), { 'export.go': lines(30), 'README': 'x\n' }, { 'export.go': changedApi, 'csv.go': lines(3), 'z.go': lines(2) });
  repo(join(root, 'web'), { 'src/Button.tsx': lines(5) }, { 'src/Button.tsx': lines(5) + 'added\n', 'src/New.tsx': lines(40) });
  const out = walkthrough(root, 'Write a walkthrough of the ticket\'s changes');
  const result = out.at(-1);
  const tour = tourOf(result.result);
  const cases = [
    { name: 'init, a line of its own, the result', got: out.map(l => l.type), want: ['system', 'assistant', 'result'] },
    { name: 'the session asked for', got: [out[0].session_id, result.session_id], want: ['sess-1', 'sess-1'] },
    { name: 'a success', got: [result.subtype, result.is_error], want: ['success', false] },
    { name: 'its title names the branch', got: tour.title, want: 'The changes on me/PROJ-12' },
    { name: 'a step a changed file, at its first changed lines', got: tour.steps.map(s => [s.file, s.lines]),
      want: [['api/csv.go', '1-3'], ['web/src/Button.tsx', '6'], ['api/export.go', '12-13'], ['web/src/New.tsx', '1-12']] },
    { name: 'every step\'s lines are lines its file has', got: tour.steps.every(s => { const [a, b = a] = s.lines.split('-').map(Number); const n = readFileSync(join(root, s.file), 'utf8').split('\n').length - 1; return a >= 1 && b >= a && b <= n; }), want: true },
  ];
  for (const c of cases) assert.deepStrictEqual(c.got, c.want, c.name);
});

test('walk: asked to fix a walkthrough it writes it again; asked a question it answers without one; nothing changed fails', t => {
  const root = mkdtempSync(join(tmpdir(), 'demo-walk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  repo(join(root, 'app'), { 'main.go': lines(8) }, { 'main.go': lines(9) });
  const fix = walkthrough(join(root, 'app'), 'The walkthrough JSON has problems:\n- lines out of range').at(-1);
  const ask = walkthrough(join(root, 'app'), 'The reviewer asks about the walkthrough').at(-1);
  repo(join(root, 'same'), { 'a.go': lines(3) }, {});
  const none = walkthrough(join(root, 'same'), 'Write a walkthrough').at(-1);
  const cases = [
    { name: 'fix: the walkthrough again, its root the repo', got: tourOf(fix.result).steps.map(s => [s.file, s.lines]), want: [['main.go', '9']] },
    { name: 'ask: a success with no walkthrough', got: [ask.subtype, ask.result.includes('```json')], want: ['success', false] },
    { name: 'nothing changed: an error', got: [none.subtype, none.is_error], want: ['error_during_execution', true] },
  ];
  for (const c of cases) assert.deepStrictEqual(c.got, c.want, c.name);
});

// jobAnswer (jobs.mjs) waits on a job a route started to the end of its record in GET /api/activity:
// its result once done; failed, stopped, gone or not ended in time, an error that says why.
test('jobAnswer: a job waited on to its end, its result once done, why it is not otherwise', async () => {
  const { jobAnswer } = await import(join(DEMO, 'jobs.mjs'));
  const rec = (state, extra = {}) => ({ id: 'j1', state, text: 'Making 2 groups', ...extra });
  const cases = [
    { name: 'done after running', lists: [[rec('running')], [rec('running')], [rec('done', { job: { result: { groups: [{ id: 'G1' }] } } })]], want: { groups: [{ id: 'G1' }] }, reads: 3 },
    { name: 'done at once, beside others', lists: [[{ id: 'j0', state: 'running' }, rec('done', { job: { result: { groups: [] } } })]], want: { groups: [] }, reads: 1 },
    { name: 'failed, its words and second line', lists: [[rec('queued')], [rec('failed', { text: 'Not made: G2 web: cannot commit', also: 'Undid G1' })]], err: 'job j1 failed: Not made: G2 web: cannot commit; Undid G1', reads: 2 },
    { name: 'stopped', lists: [[rec('stopped', { text: 'Stopped: made 1 of 2 groups' })]], err: 'job j1 stopped: Stopped: made 1 of 2 groups', reads: 1 },
    { name: 'gone from the list', lists: [[{ id: 'j0', state: 'done' }]], err: 'job j1 is not in the activity list', reads: 1 },
    { name: 'never ends in time', lists: Array(5).fill([rec('running')]), err: 'job j1 has not ended within 1000 ms: running, Making 2 groups', reads: 5 },
  ];
  for (const c of cases) {
    let reads = 0, t = 0;
    const read = async () => {
      if (reads >= c.lists.length) throw new Error(`read again after the ${c.lists.length} answers it has`);
      return { rev: 1, records: c.lists[reads++] };
    };
    const opts = { every: 250, within: 1000, now: () => t, sleep: async ms => { t += ms; } };
    const got = await jobAnswer(read, 'j1', opts).then(v => ({ v }), e => ({ e: e.message }));
    assert.deepStrictEqual([got, reads], [c.err ? { e: c.err } : { v: c.want }, c.reads], c.name);
  }
});

// settled (jobs.mjs) waits until no job of the key runs: what a job started after (a making's stack
// check) is not cut off; others' jobs and ended ones do not hold it.
test('settled: waits for the running jobs of the key, not for other keys nor ended ones', async () => {
  const { settled } = await import(join(DEMO, 'jobs.mjs'));
  const job = (key, state, text = 'Checking 2 groups') => ({ id: key + state, kind: 'job', key, state, text });
  const cases = [
    { name: 'none running', lists: [[job('PROJ-14', 'done'), job('PROJ-9', 'running')]], reads: 1 },
    { name: 'its check runs, then ends', lists: [[job('PROJ-14', 'done'), job('PROJ-14', 'queued')], [job('PROJ-14', 'running')], [job('PROJ-14', 'failed')]], reads: 3 },
    { name: 'a hold of the key does not hold it', lists: [[{ id: 'h', kind: 'hold', key: 'PROJ-14', state: 'held' }]], reads: 1 },
    { name: 'never settles in time', lists: Array(5).fill([job('PROJ-14', 'running')]), err: "PROJ-14's jobs have not ended within 1000 ms: Checking 2 groups", reads: 5 },
  ];
  for (const c of cases) {
    let reads = 0, t = 0;
    const read = async () => {
      if (reads >= c.lists.length) throw new Error(`read again after the ${c.lists.length} answers it has`);
      return { rev: 1, records: c.lists[reads++] };
    };
    const got = await settled(read, 'PROJ-14', { every: 250, within: 1000, now: () => t, sleep: async ms => { t += ms; } }).then(() => ({}), e => ({ e: e.message }));
    assert.deepStrictEqual([got, reads], [c.err ? { e: c.err } : {}, c.reads], c.name);
  }
});
