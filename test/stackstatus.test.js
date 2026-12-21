// Tests for web/stackstatus.js, the pure helpers of the Stacks tab: where a group is at and in which
// precedence, the tab's head, the chain the groups draw as, a group's PR chips and local facts, and
// the Split Off dialog's suggested key, the keys it takes, its ledger search, its plan, its request
// and how that went. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/stackstatus.js');

const SPACES = '/home/me/src/ws';
const NOW = Date.parse('2026-11-12T12:00:00Z');
const PR = (repo, number, extra = {}) => ({ url: `https://github.com/acme/${repo}/pull/${number}`, repo, number, title: '', state: 'OPEN', draft: false, base: 'main', head: 'me/ACME-12-x', ...extra });
const repo = (name, extra = {}) => ({ repo: name, path: `${SPACES}/ACME-12-stack/G1/${name}`, branch: 'me/ACME-12-x', head: 'abc1234', dirty: false, ahead: 0, behind: 0, upstream: true, subject: '', committed: '', ...extra });
const group = (id, extra = {}) => ({ id, path: `${SPACES}/ACME-12-stack/${id}`, project: `acme-12-stack-${id.toLowerCase()}`, branch: `me/ACME-12-${id.toLowerCase()}`, name: id.toLowerCase(), keyHint: '', dirty: false, repos: [repo('api')], prs: [], on: '', onMerged: false, ...extra });
// details are GET /api/prs' rows by address, as prs.js keeps them: {row, at, error}
const details = rows => new Map(rows.map(([url, row]) => [url, { row, at: NOW, error: '' }]));
const state = (g, d) => u.groupState(g, d).id;

test('a group with no PR is Local only until a repo has an upstream, then No PR', () => {
  assert.strictEqual(state(group('G1', { repos: [repo('api', { upstream: false }), repo('web', { upstream: false })] })), 'local');
  assert.strictEqual(state(group('G1', { repos: [repo('api', { upstream: false }), repo('web')] })), 'nopr');
  assert.strictEqual(state(group('G1', { repos: [] })), 'local', 'no repos: nothing pushed');
  assert.deepStrictEqual(u.groupState(group('G1', { repos: [repo('api', { upstream: false })] })), { id: 'local', label: 'Local only', tone: 'dim', open: false, attention: false });
});

test('PRs all merged: Merged; none open but one closed: Closed, whatever else the group says', () => {
  const merged = PR('api', 252, { state: 'MERGED' }), closed = PR('web', 7, { state: 'CLOSED' });
  assert.strictEqual(state(group('G1', { prs: [merged], onMerged: true })), 'merged', 'onMerged does not matter once merged');
  assert.strictEqual(state(group('G1', { prs: [merged, closed] })), 'closed');
  assert.strictEqual(u.groupState(group('G1', { prs: [merged] })).label, 'Merged');
});

test('with a PR open: Needs retarget, then CI failing, then Changes requested, then Draft, then Approved, else In review', () => {
  const a = PR('api', 252), b = PR('web', 7);
  const g = (extra, rows) => state(group('G2', { prs: [a, b], on: 'G1', ...extra }), details(rows));
  const red = { checks: 'red', state: 'OPEN' }, changes = { reviewDecision: 'CHANGES_REQUESTED', state: 'OPEN' }, ok = { reviewDecision: 'APPROVED', state: 'OPEN' };
  assert.strictEqual(g({ onMerged: true }, [[a.url, red], [b.url, changes]]), 'retarget', 'the base merged outranks everything open');
  assert.strictEqual(g({}, [[a.url, red], [b.url, changes]]), 'ci', 'red CI outranks changes requested');
  assert.strictEqual(g({}, [[a.url, ok], [b.url, changes]]), 'changes', 'any one PR asking for changes');
  assert.strictEqual(g({}, [[a.url, ok], [b.url, ok]]), 'approved', 'every open PR approved');
  assert.strictEqual(g({}, [[a.url, ok], [b.url, { reviewDecision: 'REVIEW_REQUIRED', state: 'OPEN' }]]), 'review', 'one still to approve');
  assert.strictEqual(g({}, []), 'review', 'no details read yet');
  assert.strictEqual(state(group('G2', { prs: [{ ...a, draft: true }, { ...b, draft: true }] })), 'draft', 'every open PR a draft');
  assert.strictEqual(state(group('G2', { prs: [{ ...a, draft: true }, b] })), 'review', 'one is not');
  assert.strictEqual(state(group('G2', { prs: [{ ...a, draft: true }] }), details([[a.url, { ...red, draft: true }]])), 'ci', 'a draft with red CI still needs work');
  assert.strictEqual(state(group('G2', { prs: [{ ...a, draft: true }] }), details([[a.url, { state: 'OPEN', draft: false }]])), 'review', 'GitHub\'s details are fresher than the stack\'s');
});

test('the open PRs alone decide once one is open: a merged PR\'s red CI or review does not count', () => {
  const a = PR('api', 252, { state: 'MERGED' }), b = PR('web', 7);
  assert.strictEqual(state(group('G1', { prs: [a, b] }), details([[a.url, { state: 'MERGED', checks: 'red', reviewDecision: 'CHANGES_REQUESTED' }], [b.url, { state: 'OPEN', reviewDecision: 'APPROVED' }]])), 'approved');
  assert.strictEqual(state(group('G1', { prs: [a, b] }), details([[b.url, { state: 'MERGED' }]])), 'merged', 'details say the open one merged since');
  assert.strictEqual(state(group('G1', { prs: [b] }), new Map([[b.url, { row: null, at: NOW, error: 'gh failed' }]])), 'review', 'a failed read counts as none');
  assert.strictEqual(state(group('G1', { prs: [b] }), { [b.url]: { state: 'OPEN', checks: 'red' } }), 'ci', 'details as a plain object of rows too');
});

test('a base outside the stack: Needs retarget once it merged, as for a group\'s, and a chip naming the branch', () => {
  const a = PR('api', 252, { base: 'me/ACME-9-restore-id' });
  assert.strictEqual(state(group('G2', { prs: [a], on: '', onBranch: 'me/ACME-9-restore-id', onMerged: true })), 'retarget');
  assert.strictEqual(state(group('G2', { prs: [a], on: '', onBranch: 'me/ACME-9-restore-id', onMerged: false })), 'review');
  assert.strictEqual(state(group('G2', { prs: [{ ...a, state: 'MERGED' }], onBranch: 'me/ACME-9-restore-id', onMerged: true })), 'merged', 'nothing open to retarget');
  const chip = (g, link = { on: g.on || '' }) => u.baseChip(g, link);
  assert.deepStrictEqual(chip(group('G2', { onBranch: 'me/ACME-9-restore-id' })), { text: 'on ACME-9-restore-id', title: 'Its PRs are based on me/ACME-9-restore-id' });
  assert.deepStrictEqual(chip(group('G2', { onBranch: 'me/ACME-9-restore-id', onMerged: true })),
    { text: 'on ACME-9-restore-id (merged)', title: 'Its PRs are based on me/ACME-9-restore-id, which merged: retarget them' });
  assert.strictEqual(chip(group('G2', { onBranch: 'release' })).text, 'on release', 'a branch with no owner prefix stays whole');
  assert.deepStrictEqual(chip(group('G3', { on: 'G2', onBranch: 'me/ACME-12-g2', onMerged: true })),
    { text: 'on G2 (merged)', title: 'Its PRs are based on G2\'s branch (me/ACME-12-g2), which merged: retarget them' }, 'a group of the stack is named by its id');
  assert.strictEqual(chip(group('G3', { on: 'G2' })).text, 'on G2', 'on alone, from a server without onBranch');
  assert.strictEqual(chip(group('G1')), null, 'the default branch: no chip');
  assert.strictEqual(chip(group('G3', { on: 'G9', onBranch: '' }), { on: '' }), null, 'chainOf dropped a base outside the stack, onBranch empty');
});

test('the head counts the groups, those merged, open and needing attention, leaving out the zeros', () => {
  const st = id => ({ id, ...u.STATES[id] });
  assert.strictEqual(u.summaryText([st('merged'), st('review'), st('ci'), st('local')]), '4 stacks · 1 merged · 2 open · 1 needs attention');
  assert.strictEqual(u.summaryText([st('retarget'), st('changes')]), '2 stacks · 2 open · 2 need attention');
  assert.strictEqual(u.summaryText([st('nopr')]), '1 stack');
  assert.strictEqual(u.summaryText([]), '0 stacks');
  assert.ok(Object.values(u.STATES).every(s => !s.attention || s.open), 'attention only while a PR is open');
});

test('the chain: depth from on, indent capped, the connector when the base is the card above, a loop cut', () => {
  const gs = [group('G1'), group('G2', { on: 'G1' }), group('G3', { on: 'G2' }), group('G4', { on: 'G2' }), group('G10', { on: 'G9' })];
  assert.deepStrictEqual(u.chainOf(gs), [
    { id: 'G1', on: '', depth: 0, indent: 0, after: false },
    { id: 'G2', on: 'G1', depth: 1, indent: 1, after: true },
    { id: 'G3', on: 'G2', depth: 2, indent: 2, after: true },
    { id: 'G4', on: 'G2', depth: 2, indent: 2, after: false },
    { id: 'G10', on: '', depth: 0, indent: 0, after: false },
  ], 'a base outside the stack counts as main');
  const deep = Array.from({ length: 7 }, (_, i) => group('G' + (i + 1), { on: i ? 'G' + i : '' }));
  assert.deepStrictEqual(u.chainOf(deep).map(c => [c.depth, c.indent]), [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 4], [6, 4]]);
  assert.deepStrictEqual(u.chainOf([group('G1', { on: 'G2' }), group('G2', { on: 'G1' }), group('G3', { on: 'G3' })]).map(c => [c.id, c.on, c.depth]), [['G1', 'G2', 1], ['G2', 'G1', 1], ['G3', '', 0]]);
  assert.deepStrictEqual(u.chainOf([null, { name: 'no id' }]), []);
});

test('PR chips: repo and number, toned by state, with the checks read', () => {
  const a = PR('api', 252, { title: 'Sync widgets', base: 'me/ACME-12-g1' }), b = PR('web', 7, { draft: true }), c = PR('docs', 3, { state: 'MERGED' }), d = PR('cli', 4, { state: 'CLOSED' });
  const chips = u.prChips(group('G2', { prs: [a, b, c, d, { title: 'no url' }] }), details([[a.url, { state: 'OPEN', checks: 'red' }], [b.url, { state: 'OPEN', draft: true, checks: 'none' }]]));
  assert.deepStrictEqual(chips.map(x => [x.text, x.tone, x.ci]), [['api #252', 'open', 'red'], ['web #7', 'draft', ''], ['docs #3', 'merged', ''], ['cli #4', 'closed', '']]);
  assert.strictEqual(chips[0].title, 'api #252: Sync widgets\nopen into me/ACME-12-g1');
});

test('local facts: dirty anywhere, the most ahead and behind, the newest commit\'s age', () => {
  const g = group('G1', { repos: [repo('api', { ahead: 2, committed: '2026-11-12T09:00:00Z' }), repo('web', { behind: 1, dirty: true, committed: '2026-11-10T09:00:00Z' }), repo('docs', { committed: 'never' })] });
  assert.deepStrictEqual(u.localFacts(g, NOW), { dirty: true, ahead: 2, behind: 1, age: '3h', at: '2026-11-12T09:00:00Z' });
  assert.deepStrictEqual(u.localFacts(group('G1', { dirty: true, repos: [] }), NOW), { dirty: true, ahead: 0, behind: 0, age: '', at: '' });
  assert.strictEqual(u.localFacts(group('G1', { repos: [repo('api', { committed: '2026-11-09T12:00:00Z' })] }), NOW).age, '3d');
});

test('the suggested no-ticket key: nt-, the parent key lowercased with its non-alphanumerics dropped, the group\'s name', () => {
  assert.strictEqual(u.suggestKey('ACME-12', 'widget-sync'), 'nt-acme12-widget-sync');
  assert.strictEqual(u.suggestKey('ACME-12', 'Pause Window!'), 'nt-acme12-pause-window', 'the name as a slug');
  assert.strictEqual(u.suggestKey('ACME-12', '', 'G4'), 'nt-acme12-g4', 'no name: the folder\'s');
  assert.strictEqual(u.suggestKey('nt-acme12-big-split', 'oauth'), 'nt-acme12bigsplit-oauth', 'a no-ticket parent loses its own nt- first');
  for (const k of [u.suggestKey('ACME-12', 'widget-sync'), u.suggestKey('X-1', '--'), u.suggestKey('ACME-12', 'Ünïcode name')]) assert.strictEqual(u.keyKind(k), 'nt', k);
});

test('the keys Split Off takes, and the project a new issue goes in', () => {
  assert.deepStrictEqual(['ACME-9', 'nt-acme12-pause', 'acme-9', 'ACME9', 'nt-', 'nt-Acme', 'nt-a--b', ''].map(u.keyKind), ['jira', 'nt', '', '', '', '', '', '']);
  assert.strictEqual(u.projectOf('ACME-12'), 'ACME');
  assert.strictEqual(u.projectOf('AB2C-1203'), 'AB2C');
  assert.strictEqual(u.projectOf('nt-acme12-x'), '');
});

test('the ledger search: every word in the key or title, a key named whole first, the parent and done tickets left out', () => {
  const tickets = [
    { key: 'ACME-12', title: 'Widget split', column: 'in-progress' },
    { key: 'ACME-90', title: 'Widget sync for ACME-9', column: 'todo' },
    { key: 'ACME-9', title: 'Restore ids', column: 'in-review' },
    { key: 'ACME-91', title: 'Widget sync', column: 'done' },
    { key: 'nt-acme12-pause', title: 'Pause window', column: 'todo' },
    null, { title: 'no key' },
  ];
  const keys = (q, o) => u.ticketMatches(tickets, q, { exclude: 'ACME-12', ...o }).map(t => t.key);
  assert.deepStrictEqual(keys('widget'), ['ACME-90']);
  assert.deepStrictEqual(keys('acme-9'), ['ACME-9', 'ACME-90'], 'the key named whole first');
  assert.deepStrictEqual(keys('PAUSE win'), ['nt-acme12-pause']);
  assert.deepStrictEqual(keys('', { hint: 'ACME-9' }), ['ACME-9'], 'nothing typed: the branch\'s key, if the ledger has it');
  assert.deepStrictEqual(keys('', { hint: 'ACME-77' }), []);
  assert.strictEqual(u.ticketMatches(Array.from({ length: 20 }, (_, i) => ({ key: `ACME-${100 + i}`, title: 'x' })), 'x').length, u.MATCHES_MAX);
});

test('the plan says where the group\'s repos go', () => {
  const g = group('G4', { repos: [repo('api'), repo('web')] });
  const p = u.splitPlan(g, `${SPACES}/ACME-12`, 'nt-acme12-g4');
  assert.strictEqual(p.target, `${SPACES}/nt-acme12-g4`);
  assert.deepStrictEqual(p.repos, ['api', 'web']);
  assert.strictEqual(p.text, 'Moves its 2 repos (api and web) into nt-acme12-g4\'s own workspace. Branches, commits and PRs stay as they are.');
  assert.strictEqual(u.splitPlan(g, `${SPACES}/ACME-12`, '').text, 'Moves its 2 repos (api and web) into the new issue\'s own workspace. Branches, commits and PRs stay as they are.');
  assert.strictEqual(u.splitPlan(group('G2', { repos: [repo('api')] }), `${SPACES}/ACME-12`, 'KEY-2').text, 'Moves its repo (api) into KEY-2\'s own workspace. Branches, commits and PRs stay as they are.');
  assert.match(u.splitPlan(g, `${SPACES}/ACME-12`, '').target, /<the new issue's key>$/);
});

test('the request: a key to link or a no-ticket key, or a Jira issue the server creates first', () => {
  const ws = `${SPACES}/ACME-12`;
  assert.deepStrictEqual(u.splitBody(ws, 'G4', { mode: 'link', key: ' ACME-9 ', title: 'Restore ids' }), { ws, group: 'G4', key: 'ACME-9', title: 'Restore ids', force: false });
  assert.deepStrictEqual(u.splitBody(ws, 'G4', { mode: 'nt', key: 'nt-acme12-g4', title: ' Pause ', force: true }), { ws, group: 'G4', key: 'nt-acme12-g4', title: 'Pause', force: true });
  assert.deepStrictEqual(u.splitBody(ws, 'G4', { mode: 'jira', project: 'ACME', summary: ' Sync widgets ' }),
    { ws, group: 'G4', title: 'Sync widgets', force: false, create: { project: 'ACME', type: 'Task', summary: 'Sync widgets' } }, 'no key beside create, which the server refuses');
  assert.deepStrictEqual(u.splitBody(ws, 'G4', { mode: 'jira', project: 'ACME', summary: 'Bind', description: ' From ACME-12\'s stack G4. ', key: 'ACME-9' }).create,
    { project: 'ACME', type: 'Task', summary: 'Bind', description: 'From ACME-12\'s stack G4.' });
  assert.ok(!('key' in u.splitBody(ws, 'G4', { mode: 'jira', project: 'ACME', summary: 'Bind', key: 'ACME-9' })), 'one call: the server names the key');
});

test('what stops a split: a project and a summary for a new issue, a key of the right kind otherwise', () => {
  assert.strictEqual(u.splitCheck({ mode: 'jira', project: 'ACME', summary: 'x' }), '');
  assert.match(u.splitCheck({ mode: 'jira', project: 'acme', summary: 'x' }), /project/);
  assert.match(u.splitCheck({ mode: 'jira', project: 'ACME', summary: ' ' }), /summary/);
  assert.strictEqual(u.splitCheck({ mode: 'link', key: 'nt-acme12-g4' }), '', 'an existing no-ticket item links too');
  assert.match(u.splitCheck({ mode: 'link', key: '' }), /Pick/);
  assert.match(u.splitCheck({ mode: 'link', key: 'acme 9' }), /neither/);
  assert.match(u.splitCheck({ mode: 'nt', key: 'ACME-9' }), /no-ticket key/);
  assert.strictEqual(u.splitCheck({ mode: 'nt', key: 'nt-acme12-g4' }), '');
});

test('how a split went: the new space, sessions in the way that force gets past, a key created before a failure', () => {
  const ok = u.splitOutcome({ ok: true, status: 200, json: { key: 'ACME-9', path: `${SPACES}/ACME-9`, project: 'acme-9', moved: ['api'], ledger: true, notes: ['no ticket CLI'], created: true } });
  assert.deepStrictEqual(ok, { ok: true, key: 'ACME-9', path: `${SPACES}/ACME-9`, project: 'acme-9', notes: ['no ticket CLI'], moved: ['api'], created: true, error: '', busy: [], retry: false, jiraOff: false });
  const busy = u.splitOutcome({ ok: false, status: 409, json: { error: 'G4 is in use: ACME-12-sh, agent run', busy: true, terminals: ['ACME-12-sh'], runs: ['agent run'] } });
  assert.deepStrictEqual([busy.busy, busy.error], [['terminal ACME-12-sh', 'agent run'], 'G4 is in use: ACME-12-sh, agent run']);
  assert.deepStrictEqual(u.splitOutcome({ ok: false, status: 409, json: { error: 'G4 is in use', busy: true } }).busy, ['G4 is in use'], 'busy with nothing named: its words');
  assert.deepStrictEqual(u.splitOutcome({ ok: false, status: 409, json: { error: 'nt-acme12-g4 has api already', collisions: ['api'] } }).busy, [], 'repos in the way: force does not help');
  assert.deepStrictEqual(u.splitOutcome({ ok: false, status: 409, json: { error: 'a terminal session' } }).busy, [], 'busy only when the server says so');
  const after = u.splitOutcome({ ok: false, status: 502, json: { key: 'ACME-9', path: `${SPACES}/ACME-9`, project: 'acme-9', moved: ['api'], ledger: false, notes: ['web stayed in G4'], created: true, error: 'git worktree move web: failed' } });
  assert.deepStrictEqual([after.key, after.created, after.moved, after.path, after.notes, after.retry, after.error], ['ACME-9', true, ['api'], `${SPACES}/ACME-9`, ['web stayed in G4'], true, 'git worktree move web: failed'], 'a failed move: what moved, where, and why');
  assert.match(u.failText(after, 'jira'), /^Created ACME-9 in Jira, but the split failed: git worktree move web: failed\. Moved already: api to ~?\/.*ACME-9\. web stayed in G4$/);
  assert.strictEqual(u.failText(u.splitOutcome({ ok: false, status: 409, json: { key: 'ACME-9', error: 'ACME-9 has api, web already', collisions: ['api', 'web'] } }), 'link'), 'ACME-9 has api, web already', 'a key named by a refusal is no issue created');
  assert.deepStrictEqual([after.jiraOff, ok.jiraOff], [false, false]);
  assert.strictEqual(u.splitOutcome({ ok: false, status: 503, json: { error: 'Jira is off: set twg_cli in the config' } }).jiraOff, true, 'Jira off rules out a new issue');
  assert.strictEqual(u.splitOutcome({ ok: false, status: 503, json: { error: 'splitting a stack runs git with the ticket routes, which this server lacks' } }).jiraOff, false, 'no ticket routes: no split at all');
  assert.deepStrictEqual([u.splitOutcome({ ok: false, status: 0, json: null, text: 'Failed to fetch' }).error, u.splitOutcome(null).error], ['Failed to fetch', 'the request failed']);
});

// ---- the pane's rows, bar and head

test('rowState: a group as its row shows it, an attention state first, then its checks, then its review', () => {
  const g = (prs, extra = {}) => group('G1', { prs, repos: [repo('api')], ...extra }), pr = PR('api', 1);
  const of = (grp, row) => u.rowState(grp, row ? details([[pr.url, row]]) : undefined);
  assert.deepStrictEqual(of(g([])), { st: 'open', kind: 'open', word: 'no PR' });
  assert.deepStrictEqual(of(g([PR('api', 1, { state: 'MERGED' })])), { st: 'ok', kind: 'ok', word: 'merged' });
  assert.deepStrictEqual(of(g([PR('api', 1, { state: 'CLOSED' })])), { st: 'skip', kind: 'open', word: 'closed' });
  assert.deepStrictEqual(of(g([pr]), { state: 'OPEN', checks: 'red' }), { st: 'fail', kind: 'fail', word: 'CI failing' });
  assert.deepStrictEqual(of(g([pr], { onMerged: true }), { state: 'OPEN', checks: 'running' }), { st: 'you', kind: 'wait', word: 'needs retarget' });
  assert.deepStrictEqual(of(g([pr]), { state: 'OPEN', reviewDecision: 'CHANGES_REQUESTED', checks: 'green' }), { st: 'you', kind: 'wait', word: 'changes requested' });
  assert.deepStrictEqual(of(g([pr]), { state: 'OPEN', draft: true, checks: 'running' }), { st: 'run', kind: 'run', word: 'CI running' });
  assert.deepStrictEqual(of(g([pr]), { state: 'OPEN', checks: 'green', reviewDecision: 'APPROVED' }), { st: 'ok', kind: 'ok', word: 'approved' });
  assert.deepStrictEqual(of(g([pr]), { state: 'OPEN', checks: 'green', reviewDecision: 'REVIEW_REQUIRED' }), { st: 'ok', kind: 'ok', word: 'CI passing' });
  assert.deepStrictEqual(of(g([pr])), { st: 'wait', kind: 'wait', word: 'in review' });
  assert.deepStrictEqual(of(g([PR('api', 1, { draft: true })])), { st: 'wait', kind: 'wait', word: 'draft' });
});

test('tallyParts: one part per state that has groups, in the bar\'s order, in words', () => {
  const rs = [{ kind: 'open', word: 'no PR' }, { kind: 'run', word: 'CI running' }, { kind: 'ok', word: 'CI passing' }, { kind: 'ok', word: 'merged' }, { kind: 'open', word: 'no PR' }];
  assert.deepStrictEqual(u.tallyParts(rs), [['ok', 1, 'merged'], ['ok', 1, 'PR passing'], ['run', 1, 'CI running'], ['open', 2, 'no PR']]);
  assert.deepStrictEqual(u.tallyParts([]), []);
});

test('headState: the PRs open, red while a CI fails, blue while one runs, green once all merged', () => {
  const a = PR('api', 1), b = PR('web', 2), gs = [group('G1', { prs: [a] }), group('G2', { prs: [b] }), group('G3')];
  assert.deepStrictEqual(u.headState(gs, details([[a.url, { state: 'OPEN', checks: 'green' }], [b.url, { state: 'OPEN', checks: 'running' }]])), { status: '2 PRs open', tone: 'prog' });
  assert.deepStrictEqual(u.headState(gs, details([[a.url, { state: 'OPEN', checks: 'red' }], [b.url, { state: 'OPEN', checks: 'running' }]])), { status: '2 PRs open', tone: 'fail' });
  assert.deepStrictEqual(u.headState(gs.slice(0, 1), details([[a.url, { state: 'MERGED' }]])), { status: 'All merged', tone: 'done' });
  assert.deepStrictEqual(u.headState([group('G1')]), { status: 'No PRs yet', tone: '' });
  assert.deepStrictEqual(u.headState(gs.slice(0, 1)), { status: '1 PR open', tone: '' });
});

test('titleOf: the PR\'s title, else the last commit\'s subject (the title typed), else the branch\'s slug', () => {
  assert.strictEqual(u.titleOf({ id: 'G1', name: 'api-export-route', repos: [{ repo: 'api', subject: 'API: export route' }] }), 'API: export route');
  assert.strictEqual(u.titleOf({ id: 'G1', name: 'api-export-route', repos: [{ repo: 'api', subject: 'fix lint' }], prs: [{ title: 'Export route' }] }), 'Export route');
  assert.strictEqual(u.titleOf({ id: 'G1', name: 'api-export-route', repos: [{ repo: 'api' }] }), 'api-export-route');
  assert.strictEqual(u.titleOf({ id: 'G1' }), 'G1');
});

test('evText: "here" first on the group shown, the PR and its state, or how far behind', () => {
  const a = PR('web', 58), d = details([[a.url, { state: 'OPEN', checks: 'running' }]]);
  assert.strictEqual(u.evText(group('G2', { prs: [a] }), d, { here: true }), 'here · web#58 · CI running');
  assert.strictEqual(u.evText(group('G2', { prs: [a, PR('api', 41)] }), d), 'web#58 +1 · CI running');
  assert.strictEqual(u.evText(group('G3', { repos: [repo('api'), repo('web', { behind: 3 })] })), '3 behind', 'no PR is said once, by the head');
  assert.strictEqual(u.evText(group('G3', { repos: [repo('api')] }), null, { here: true }), 'here');
  assert.strictEqual(u.evText(group('G3', { repos: [repo('api')] })), '');
});

test('localWords: the star in words, a repo each, a clean repo left out', () => {
  assert.strictEqual(u.localWords(group('G2', { repos: [repo('web', { dirty: true, ahead: 1 }), repo('api')] })), 'web · not committed · 1 ahead');
  assert.strictEqual(u.localWords(group('G2', { repos: [repo('web', { behind: 3, upstream: false }), repo('api', { ahead: 2 })] })), 'web · 3 behind · not pushed, api · 2 ahead');
  assert.strictEqual(u.localWords(group('G2', { repos: [repo('api')] })), 'Nothing to commit or push');
  assert.strictEqual(u.localWords(group('G2', { repos: [], dirty: true })), 'Changes not committed');
});

test('prWords, basedOn and sizeOf: the open row\'s facts', () => {
  const a = PR('web', 58, { draft: true }), m = PR('api', 41, { state: 'MERGED' });
  const d = details([[a.url, { state: 'OPEN', draft: true, reviewDecision: 'REVIEW_REQUIRED', checks: 'red', additions: 41, deletions: 2 }]]);
  assert.deepStrictEqual(u.prWords(group('G2', { prs: [a, m] }), d), [{ url: a.url, text: 'web#58 · Draft · review required · CI failing' }, { url: m.url, text: 'api#41 · Merged' }]);
  const gs = [group('G1', { name: 'export-endpoint' }), group('G2', { on: 'G1' })];
  assert.strictEqual(u.basedOn(gs[1], { on: 'G1' }, gs), 'G1 · export-endpoint');
  assert.strictEqual(u.basedOn({ ...gs[1], onMerged: true }, { on: 'G1' }, gs), 'G1 · export-endpoint (merged)');
  assert.strictEqual(u.basedOn(group('G3', { onBranch: 'me/ACME-9-x' }), { on: '' }, gs), 'me/ACME-9-x');
  assert.strictEqual(u.basedOn(group('G3', { prs: [PR('api', 1, { base: 'develop' })] }), { on: '' }, gs), 'develop');
  assert.strictEqual(u.basedOn(group('G3'), { on: '' }, gs), 'main');
  assert.deepStrictEqual(u.sizeOf(group('G2', { prs: [a, m] }), d), { added: 41, removed: 2, known: true });
  assert.deepStrictEqual(u.sizeOf(group('G2', { prs: [a] })), { added: 0, removed: 0, known: false });
});

test('summaryLine: the collapsed line of the pane', () => {
  const U = require('../web/stackstatus.js');
  const S = U.stackstatus || U;
  const pr = (n, state = 'OPEN') => ({ url: `https://github.com/acme/api/pull/${n}`, repo: 'api', number: n, state });
  const groups = [{ id: 'G1', prs: [pr(1)] }, { id: 'G2', prs: [pr(2)] }, { id: 'G3', prs: [] }];
  assert.strictEqual(S.summaryLine(groups, new Map()), `3 groups · ${S.headState(groups, new Map()).status}`);
  assert.match(S.summaryLine(groups, new Map()), /^3 groups · 2 PRs open$/);
  assert.strictEqual(S.summaryLine([], new Map()), '');
});

test('splitToast: the news, then the steps that did not finish in plain words as an error, the raw text its tooltip', () => {
  const o = notes => u.splitOutcome({ ok: true, status: 200, json: { key: 'ACME-9', notes } });
  assert.deepStrictEqual(u.splitToast(o([]), 'G1'), { text: 'G1 split off to ACME-9', error: false, title: '' });
  assert.deepStrictEqual(u.splitToast(o(['ended the terminals ACME-12-sh']), 'G1'), { text: 'G1 split off to ACME-9', error: false, title: '' }, 'news of what it did is no failure');
  const bad = u.splitToast(o(['ended the terminals ACME-12-sh', 'tix set ACME-9 notes x failed: tix: bad field', 'go.work: no such file']), 'G1');
  assert.deepStrictEqual(bad, { text: 'G1 split off to ACME-9, but a ticket tool command failed and the Go workspace file was not updated. Hover for what it said.', error: true,
    title: 'tix set ACME-9 notes x failed: tix: bad field\ngo.work: no such file' });
});
