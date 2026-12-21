// Tests for web/handoffutil.js, the hand-off page's parsing: what ships, the changes per repo in merge
// order, the acceptance table, the passes as chips and the question asked first. Run with:
// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/handoffutil.js');

const fixture = () => fs.readFileSync(path.join(__dirname, 'fixtures', 'handoff-proj-12.md'), 'utf8');
const rank = order => repo => (order.includes(repo) ? order.indexOf(repo) : order.length);

test('the sections of a hand-off', () => {
  const h = u.parseHandoff(fixture());
  assert.match(h.ships, /^Approve as admin on "Before you connect"/);
  assert.deepStrictEqual(h.repos.map(r => [r.repo, r.files]), [['web', '30 files, 4 new'], ['lib', '8 files'], ['api', '24 files, 3 new']]);
  assert.deepStrictEqual(h.acceptance.map(r => [r.id, r.state, r.text]), [['R-01', 'pass', 'PASS'], ['R-02', 'pass', 'PASS'], ['R-04', 'partial', 'PARTIAL'], ['R-06', 'pass', 'PASS (tests)']]);
  assert.deepStrictEqual(h.questions.map(q => q.ref), ['R-04']);
});

test('repos go in merge order, lib first', () => {
  const h = u.parseHandoff(fixture());
  assert.deepStrictEqual(u.ordered(h.repos, rank(['lib', 'api'])).map(r => r.repo), ['lib', 'api', 'web']);
  assert.deepStrictEqual(u.ordered(h.repos).map(r => r.repo), ['api', 'lib', 'web']);
});

test('repos listed as items or subsections read too', () => {
  const items = u.parseHandoff('# x\n\n## Changes per repo\n- api (3 files): the route\n- web: the button\n');
  assert.deepStrictEqual(items.repos, [{ repo: 'api', files: '3 files', what: 'the route', points: [] }, { repo: 'web', files: '', what: 'the button', points: [] }]);
  const subs = u.parseHandoff('# x\n\n## Changes\n### api\nThe route.\n### web\n- The button.\n');
  assert.deepStrictEqual(subs.repos.map(r => [r.repo, r.what]), [['api', 'The route.'], ['web', 'The button.']]);
});

test('the chips: passes, fixed and re-tested, declined, the question', () => {
  assert.deepStrictEqual(u.chipsOf(u.parseHandoff(fixture())), [
    { text: '9 passes', tone: 'done' }, { text: '5 fixed, re-tested in QA run 10', tone: 'done' },
    { text: '3 declined as follow-ups', tone: 'idle' }, { text: '1 question: R-04', tone: 'you' }]);
  assert.deepStrictEqual(u.chipsOf(u.parseHandoff('# x\n\n## Passes\n- Pass 1: approve\n')), [{ text: '1 pass', tone: 'done' }]);
});

test('the question asked first: one left for the user, else a criterion left partial', () => {
  assert.strictEqual(u.openQuestion(u.parseHandoff(fixture())).ref, 'R-04');
  const noList = u.parseHandoff('# x\n\n## Acceptance\n| ID | Verdict |\n|---|---|\n| R-01 | PASS |\n| R-02 | UNVERIFIED (no env) |\n');
  assert.strictEqual(u.openQuestion(noList).ref, 'R-02');
  assert.strictEqual(u.openQuestion(noList).text, 'R-02 is unverified (no env): accept it or send it back?');
  assert.strictEqual(u.openQuestion(noList, id => (id === 'R-02' ? 'The button goes to the consent screen' : '')).text, 'R-02: The button goes to the consent screen is unverified (no env)');
  assert.strictEqual(u.openQuestion(u.parseHandoff('# x\n\n## Left for the user\n- None.\n')), null);
});

test('written and the passes against the max', () => {
  const h = u.parseHandoff(fixture());
  assert.match(u.writtenOf(h, '2026-12-16T08:35:00Z', 9), /^written Dec 16 \d\d:35 · after 9 automatic passes \(the max, set in Settings › Agents\)$/);
  assert.strictEqual(u.writtenOf(h, '', 15), 'after 9 automatic passes');
});

test('step notes: plan version, the QA run and whether it is done, the review round', () => {
  assert.deepStrictEqual(u.stepNotes('plan', { planVersion: 'v1' }), { plan: 'v1 ready' });
  assert.deepStrictEqual(u.stepNotes('qa', { qa: { run: 4, live: { checked: 3, total: 6 } } }), { qa: 'QA run 4' });
  assert.deepStrictEqual(u.stepNotes('qa', { qa: { run: 10, live: null } }), { qa: 'QA run 10 done' });
  assert.deepStrictEqual(u.stepNotes('review', { round: 2, handoff: true }), { review: 'round 2' });
  assert.deepStrictEqual(u.stepNotes('review', { handoff: true }), { review: 'ready for you' });
  assert.deepStrictEqual([u.stepNotes('plan', {}), u.stepNotes('qa', { qa: { run: 0 } }), u.stepNotes('review', {}), u.stepNotes('implement', { planVersion: 'v2' })], [{}, {}, {}, {}]);
});

test('inlineHTML renders links, bold, italic and code, and escapes the rest', () => {
  const html = u.inlineHTML('See [PROJ-12](https://tracker.example/browse/PROJ-12): **bold `a<b`** and *soft* <i>raw</i> [x](javascript:alert(1))');
  assert.strictEqual(html, 'See <a href="https://tracker.example/browse/PROJ-12" target="_blank" rel="noopener noreferrer">PROJ-12</a>: <b>bold <code>a&lt;b</code></b> and <i>soft</i> &lt;i&gt;raw&lt;/i&gt; [x](javascript:alert(1))');
  assert.strictEqual(u.inlineHTML(''), '');
});

test('a code span that is one absolute path shows the file\'s name as a link, the path in its tooltip', () => {
  assert.deepStrictEqual(['/home/you/code/spaces/PROJ-12/api/export.go', '~/code/api/export.go:42', 'api/export.go', '/tmp', 'go test ./...', '/home/you/a b/c.go', '/home/you/dir/'].map(u.fileRef),
    [{ path: '/home/you/code/spaces/PROJ-12/api/export.go', name: 'export.go', line: 0 }, { path: '~/code/api/export.go', name: 'export.go', line: 42 }, null, null, null, null, null]);
  assert.strictEqual(u.inlineHTML('Ships `/home/you/code/api/export.go:7` and `make test`'),
    'Ships <a class="ho-file" data-ho-file="/home/you/code/api/export.go" data-line="7" title="/home/you/code/api/export.go"><code>export.go:7</code></a> and <code>make test</code>');
});

const NESTED = `# PROJ-12 hand-off

## What changed, per repo
Each account gets a list of types.

- **lib**:
  - \`types\` on the get, create and update messages
    (code regenerated).
  - \`shared.Types\`, the shared list.
- **api** (\`abc1234\`, pushed; 9 files, 1 new):
  - Migration 000051 adds the column.
    - defaults to all five
  - **Pass 3:** the update path refused more than five entries - dropped later.
- **openapi**: \`openapi.yml\` documents the field.
- **sim (stand-in):** adds a control route.
- **docs**:
  - \`on-call/api.md\` gets an entry: the by-design cases.
  - \`arch/config.md\` changes - and proposal 17 gets a line.
* \`web\` (4 files) — the checkboxes
- Note: nothing else moved.

## Passes
- pass 1
`;

const texts = points => points.map(p => p.text);

test('nested bullets under a repo become its points, and no sub-bullet names a repo', () => {
  const repos = u.parseHandoff(NESTED).repos;
  assert.deepStrictEqual(repos.map(r => r.repo), ['lib', 'api', 'openapi', 'sim', 'docs', 'web']);
  const by = Object.fromEntries(repos.map(r => [r.repo, r]));
  assert.deepStrictEqual(by.lib, { repo: 'lib', files: '', what: '', points: [{ text: '`types` on the get, create and update messages (code regenerated).', depth: 0 }, { text: '`shared.Types`, the shared list.', depth: 0 }] });
  assert.strictEqual(by.api.files, '9 files, 1 new');
  assert.deepStrictEqual(by.api.points.map(p => p.depth), [0, 1, 0]);
  assert.strictEqual(by.api.points[2].text, '**Pass 3:** the update path refused more than five entries - dropped later.');
  assert.deepStrictEqual([by.openapi.what, by.openapi.points], ['`openapi.yml` documents the field.', []]);
  assert.strictEqual(by.sim.what, 'adds a control route.');
  assert.strictEqual(by.docs.points.length, 2);
  assert.deepStrictEqual([by.web.files, by.web.what], ['4 files', 'the checkboxes']);
  assert.ok(repos.every(r => r.what || r.points.length), 'no empty row');
});

test('repos that head their own block: ### repo (files) or a bold line, each with its list', () => {
  const heads = u.parseHandoff('## Changes by repo\n\n### web (22 files changed, 90+ / 4-)\n- New `rules.ts`. One rule:\n  - Reconnect: a stopped account.\n- `Edit.tsx`: banners first.\n\n### api (1 file)\nThe route.\n').repos;
  assert.deepStrictEqual(heads.map(r => [r.repo, r.files, r.what]), [['web', '22 files changed, 90+ / 4-', ''], ['api', '1 file', 'The route.']]);
  assert.deepStrictEqual(heads[0].points, [{ text: 'New `rules.ts`. One rule:', depth: 0 }, { text: 'Reconnect: a stopped account.', depth: 1 }, { text: '`Edit.tsx`: banners first.', depth: 0 }]);
  const bold = u.parseHandoff('## Changes per repo\nMerge order: **lib** first, then **api**.\n\n**lib** (`abc1234` + uncommitted; 8 files)\n- Proto: one field.\n- Tests: two.\n\n**api** (3 files)\n- the route\n').repos;
  assert.deepStrictEqual(bold, [{ repo: 'lib', files: '8 files', what: '', points: [{ text: 'Proto: one field.', depth: 0 }, { text: 'Tests: two.', depth: 0 }] }, { repo: 'api', files: '3 files', what: 'the route', points: [] }]);
});

test('a bold name with the colon inside and numbered items read too', () => {
  const inside = u.parseHandoff('## Changes per repo\n1. **api:** the route\n   - and its test\n2. **web**: the button\n').repos;
  assert.deepStrictEqual(inside, [{ repo: 'api', files: '', what: 'the route', points: [{ text: 'and its test', depth: 0 }] }, { repo: 'web', files: '', what: 'the button', points: [] }]);
});

test('a list that names no repo gives no rows, and fenced code is not read as items', () => {
  assert.deepStrictEqual(u.parseHandoff('## Changes per repo\n- `on-call/api.md` gets an entry - short\n- nothing - else\n').repos, []);
  assert.deepStrictEqual(texts(u.itemTree(['- a', '```', '- not an item', '```', '  - b'])[0].points), ['b']);
});

test('a section per repo, "## Changes (api)", gives a row per repo with its items as points', () => {
  const h = u.parseHandoff('# PROJ-12\n\n## Changes (api)\n- `export.go`: the route, a row per invoice.\n- `main.go`: wires it.\n\n## Changes (web)\n- `Export.tsx`: the button.\n\n## Changes summary\nnone\n\n## Tests\n- unit\n');
  assert.deepStrictEqual(h.repos, [
    { repo: 'api', files: '', what: '', points: [{ text: '`export.go`: the route, a row per invoice.', depth: 0 }, { text: '`main.go`: wires it.', depth: 0 }] },
    { repo: 'web', files: '', what: '`Export.tsx`: the button.', points: [] },
  ]);
});

test('the question names the id the list shows a folded criterion under, the hand-off\'s own beside it', () => {
  const h = { questions: [], acceptance: [{ id: 'R-04', title: 'Logs name the account', state: 'partial', text: 'PARTIAL (QA 9)' }] };
  const shownOf = id => (id === 'R-04' ? 'AC-4' : id);
  assert.deepStrictEqual(u.openQuestion(h, null, shownOf), { ref: 'R-04', shown: 'AC-4', text: 'AC-4 (R-04): Logs name the account is partial (QA 9)' });
  assert.deepStrictEqual(u.openQuestion(h), { ref: 'R-04', shown: 'R-04', text: 'R-04: Logs name the account is partial (QA 9)' });
  assert.deepStrictEqual(u.openQuestion({ questions: [{ ref: 'R-04', text: 'R-04: keep it?' }] }, null, shownOf), { ref: 'R-04', text: 'R-04: keep it?', shown: 'AC-4' });
  assert.strictEqual(u.openQuestion({ questions: [{ ref: '', text: 'Ship it?' }] }, null, shownOf).shown, '');
});
