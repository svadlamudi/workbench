// Tests for the build check's words in web/stackstatus.js: a group's results, live or kept, its row's
// words, a repo's line in the detail, the strip's line once a run is over and the hint of a failing
// group in a Stacked stack. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/stackstatus.js');

const res = (repo, state, extra = {}) => ({ repo, state, cmd: 'go build -o /dev/null ./... && go vet ./...', code: state === 'fail' ? 1 : 0, ms: 9000, ...extra });
const group = (id, check, repos = [{ repo: 'api' }]) => ({ id, repos, prs: [], check });

test('a group\'s state is the worst of its repos\'; a live run\'s results win over those kept', () => {
  for (const [states, want] of [[['pass', 'fail'], 'fail'], [['pass', 'run'], 'run'], [['skip', 'pass'], 'pass'], [['base', 'timeout'], 'timeout'], [['stopped', 'base'], 'stopped'], [['skip'], 'skip'], [['wait'], 'wait'], [[], '']]) {
    assert.strictEqual(u.checkState(states.map(s => ({ state: s }))), want, states.join(','));
  }
  const g = group('G11', { state: 'pass', stale: true, repos: [res('api', 'pass')] });
  assert.deepStrictEqual(u.checkOf(g, null), { state: 'pass', stale: true, live: false, repos: [res('api', 'pass')] });
  const run = { units: [{ group: 'G11', repo: 'api', state: 'run' }, { group: 'G12', repo: 'api', state: 'wait' }] };
  assert.deepStrictEqual(u.checkOf(g, run), { state: 'run', stale: false, live: true, repos: [{ group: 'G11', repo: 'api', state: 'run' }] });
  assert.deepStrictEqual(u.checkOf(group('G13', { state: 'pass', repos: [res('web', 'pass')] }), run).live, false, 'a group the run does not check keeps its own');
  assert.strictEqual(u.checkOf(group('G13', null), run), null);
});

test('a group\'s row says its result in quiet words, and "builds", never "works"', () => {
  for (const [repos, extra, want] of [
    [[{ repo: 'api', state: 'run' }], {}, 'building api'],
    [[{ repo: 'api', state: 'wait' }], {}, 'waiting'],
    [[res('api', 'fail'), res('web', 'pass')], {}, 'does not build · api'],
    [[res('api', 'pass')], {}, 'builds'],
    [[res('api', 'pass'), { repo: 'web', state: 'skip', reason: 'dependencies not installed' }], {}, 'builds · web not checked'],
    [[{ repo: 'web', state: 'skip', reason: 'no build command' }], {}, 'not checked: no build command'],
    [[{ repo: 'web', state: 'skip', reason: 'no build command' }, { repo: 'ui', state: 'skip', reason: 'dependencies not installed' }], {}, 'not checked'],
    [[res('api', 'base')], {}, 'fails on main as well'],
    [[res('api', 'timeout', { ms: 300000 })], {}, 'timed out after 5m'],
    [[res('api', 'stopped')], {}, 'stopped'],
    [[res('api', 'fail')], { stale: true }, 'checked before the last commit'],
  ]) {
    assert.strictEqual(u.checkWords({ state: u.checkState(repos), repos, ...extra }), want);
  }
  assert.strictEqual(u.checkWords(null), '');
});

test('a repo\'s line names the command by its first words, the exit and how long', () => {
  assert.strictEqual(u.checkLine(res('api', 'fail')), 'api does not build · go build · exit 1 · 9s');
  assert.strictEqual(u.checkLine(res('api', 'pass', { cmd: '/home/me/bin/check.sh', ms: 108000 })), 'api builds · check.sh · 1m 48s');
  assert.strictEqual(u.checkLine(res('web', 'base', { cmd: 'npm run typecheck', code: 2, ms: 400 })), 'web fails on main as well · npm run typecheck · exit 2 · 0s');
  assert.strictEqual(u.checkLine({ repo: 'web', state: 'skip', reason: 'dependencies not installed' }), 'web not checked: dependencies not installed');
  assert.strictEqual(u.checkLine(res('api', 'timeout', { ms: 300000, cmd: 'cargo check --all-targets' })), 'api timed out after 5m · cargo check');
  for (const [cmd, want] of [['make typecheck', 'make typecheck'], ['go vet ./... | tee x', 'go vet ./...'], ['a b c d', 'a b c'], ['', '']]) assert.strictEqual(u.cmdName(cmd), want);
});

test('the strip\'s line once a run is over: all build, how many do not, else each state counted', () => {
  for (const [states, opts, want] of [
    [['pass', 'pass', 'pass'], { ms: 108000 }, { line: 'All 3 groups build · 1m 48s', failing: false }],
    [['pass'], {}, { line: 'The group builds', failing: false }],
    [['fail', 'pass', 'stopped'], { ms: 108000 }, { line: '1 of 3 groups does not build · 1m 48s', failing: true }],
    [['fail', 'fail', 'pass'], {}, { line: '2 of 3 groups do not build', failing: true }],
    [['pass', 'base', 'skip'], {}, { line: '1 group builds, 1 fails on main as well, 1 not checked', failing: false }],
    [['pass', 'stopped', 'skip'], { stopped: true }, { line: 'Stopped: 1 group builds, 1 stopped, 1 not checked', failing: false }],
    [['timeout', 'timeout'], {}, { line: '2 groups timed out', failing: false }],
    [['pass', 'stale'], {}, { line: '1 group builds, 1 checked before the last commit', failing: false }],
  ]) {
    assert.deepStrictEqual(u.checkSummary(states, opts), want, states.join(','));
  }
});

test('a failing group\'s hint is only the fact that the group built on it builds', () => {
  const g11 = group('G11', { repos: [res('api', 'fail')] });
  const g12 = group('G12', { repos: [res('api', 'pass')] }, [{ repo: 'api', localBase: 'me/ACME-12-g11' }]);
  const g13 = group('G13', { repos: [res('web', 'pass')] }, [{ repo: 'web' }]);
  const of = g => u.checkOf(g, null);
  assert.strictEqual(u.checkHint([g11, g12, g13], 0, of), 'G12 builds, so G11 probably needs something G12 adds.');
  assert.strictEqual(u.checkHint([g11, g13], 0, of), '', 'no group built on it: no hint');
  assert.strictEqual(u.checkHint([g11, { ...g12, check: { repos: [res('api', 'fail')] } }], 0, of), '', 'the group on it fails too: no hint');
  assert.strictEqual(u.checkHint([g11, { ...g12, check: { stale: true, repos: [res('api', 'pass')] } }], 0, of), '', 'its pass is stale: no hint');
  assert.strictEqual(u.checkHint([g11, g12], 1, of), '', 'a passing group has none');
  assert.strictEqual(u.checkHint([{ ...g11, check: { stale: true, repos: [res('api', 'fail')] } }, g12], 0, of), '', 'a stale failure has none');
});
