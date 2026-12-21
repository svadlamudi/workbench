// Tests for web/envsutil.js, the Environments tab's pure helpers: the one table of every workspace's
// envs joined with the ledger's sandboxes, expiry text, the tab's badge, and the wait page's banner and
// scoped queue. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/envsutil.js');
const P = require('../web/profile.js');

P.set(JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'profile.json'), 'utf8')));

const NOW = Date.parse('2026-12-17T12:00:00Z');
const at = h => new Date(NOW + h * 3600e3).toISOString();

const ALL = {
  workspaces: [
    { workspace: '/ws/PROJ-12', key: 'PROJ-12', envs: [{ name: 'sandbox', kind: 'sandbox', status: 'ready', url: 'https://sb-12.example.test', author: 'ticket' }] },
    { workspace: '/src/api', envs: [{ name: 'local', kind: 'local', status: 'running', url: 'http://localhost:8080' }] },
  ],
  sandboxes: [
    { key: 'PROJ-12', title: 'Export', workspace: '/ws/PROJ-12', sandbox: { id: 'sb-12', state: 'created', expires: at(5), url: 'https://sb-12.example.test', deployed: [{ app: 'api', commit: 'abc1234def', at: at(-1) }] } },
    { key: 'PROJ-9', title: 'Old', workspace: '', sandbox: { id: 'sb-9', state: 'created', expires: at(-2), deployed: [] } },
  ],
};

test('rows joins every workspace\'s envs with the ledger\'s sandboxes, worst first', () => {
  const rs = u.rows(ALL, { tickets: [{ key: 'PROJ-12', title: 'Export links' }], now: NOW });
  assert.deepStrictEqual(rs.map(r => [r.wsName, r.name, r.kind, r.status, r.tone, r.expires.text, r.builds, r.gone]), [
    ['PROJ-9', 'sandbox', 'sandbox', 'up', 'bad', 'ran out 2h ago', '', true],
    ['PROJ-12', 'sandbox', 'sandbox', 'ready', 'warn', 'in 5h', 'api 1h ago', false],
    ['api', 'local', 'local', 'running', 'ok', '–', '', false],
  ]);
  const sb = rs[1];
  assert.deepStrictEqual([sb.title, sb.url, sb.card.alsoLedger, sb.workspace], ['Export links', 'https://sb-12.example.test/', true, '/ws/PROJ-12']);
  assert.strictEqual(u.summary(rs), '3 environments in 3 workspaces · 1 in trouble · 1 expiring within a day');
  assert.deepStrictEqual(u.rows({}, { now: NOW }), []);
});

test('kindsDiffer: the Kind column says something only when the rows are of two kinds or more (Z5-28)', () => {
  assert.strictEqual(u.kindsDiffer([{ kind: 'sandbox' }, { kind: 'sandbox' }]), false);
  assert.strictEqual(u.kindsDiffer([{ kind: 'sandbox' }, { kind: 'staging' }]), true);
  assert.strictEqual(u.kindsDiffer([]), false);
});

test('expiry says when an env goes in the Env card\'s words, with the time left as a bar', () => {
  const E = require('../web/envutil.js');
  assert.deepStrictEqual([u.expiry('', NOW).text, u.expiry(at(0.4), NOW).text, u.expiry(at(30), NOW).text], ['–', 'in 24m', 'in 1d']);
  assert.match(u.expiry(at(-72), NOW).text, /^ran out (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/, 'gone 3 days: the day and the time it went (TB9)');
  for (const h of [0.4, 30, 65, -72]) assert.ok(E.expiresText(at(h), NOW).text.includes(u.expiry(at(h), NOW).text), `the row and the card agree at ${h}h`);
  assert.deepStrictEqual([u.expiry('', NOW).pct, u.expiry(at(-1), NOW).pct, u.expiry(at(84), NOW).pct, u.expiry(at(24 * 30), NOW).pct, u.expiry(at(0.4), NOW).pct], [0, 0, 50, 100, 4]);
  assert.deepStrictEqual([u.expiry(at(3), NOW).tone, u.expiry(at(48), NOW).tone, u.expiry(at(-1), NOW).tone], ['warn', 'dim', 'bad']);
});

const BOARD = {
  tickets: [
    { key: 'PROJ-9', title: 'Restore QA', devEnvLock: 'active', owner: 'alex' },
    { key: 'PROJ-12', title: 'Export', devEnvQueue: 1 },
    { key: 'PROJ-14', title: 'Smoke', devEnvQueue: 2, owner: 'sam' },
    { key: 'PROJ-15', title: 'Retry', devEnvQueue: 3 },
  ],
  devEnv: {
    lock: { ticket: 'PROJ-9', reason: 'restore QA', since: at(-1), expires: at(25 / 60), state: 'active' },
    queue: [
      { ticket: 'PROJ-12', reason: 'R-04: QA a non-admin account', since: at(-0.5), seen: at(0), alive: true, polling: true, pos: 1 },
      { ticket: 'PROJ-14', reason: 'console smoke', since: at(-0.4), seen: at(0), alive: true, polling: true, pos: 2 },
      { ticket: 'PROJ-15', reason: 'deploy', since: at(-0.3), seen: at(0), alive: true, polling: true, pos: 3 },
    ],
  },
};

test('badge counts the waiters; waiting, banner and the scoped queue of a waiting ticket', () => {
  assert.deepStrictEqual(u.badge(BOARD, 'dev'), { n: 3, you: false, tip: '3 tickets waiting for the dev lock: #1 PROJ-12, #2 PROJ-14, #3 PROJ-15' });
  assert.strictEqual(u.badge({ devEnv: { queue: [] } }, 'dev'), null);
  const w = u.waiting(BOARD, 'PROJ-12', NOW);
  assert.deepStrictEqual([w.pos, w.holderKey, w.left], [1, 'PROJ-9', '~25 m']);
  assert.strictEqual(u.banner(w, 'dev', { holderName: 'alex', meanwhile: 'QA run 4 goes on in the sandbox' }),
    'Waiting: dev queue #1 · alex holds it (PROJ-9) for ~25 m · QA run 4 goes on in the sandbox');
  assert.strictEqual(u.waiting(BOARD, 'PROJ-9', NOW), null, 'the holder does not wait');
  assert.deepStrictEqual(u.scopedQueue(BOARD, 'PROJ-12', NOW).map(r => [r.pos, r.who, r.key, r.when]), [
    [1, "PROJ-9's agent", 'PROJ-9', r0when()], [2, 'this workspace', 'PROJ-12', 'next'], [3, "PROJ-14's agent", 'PROJ-14', 'after you'],
  ]);
  assert.match(u.turnText('dev', 15).rest, /Miss it for 15 minutes and you go to the back of the line, not out\./);
  assert.ok(u.granted({ tickets: [{ key: 'PROJ-12', devEnvLock: 'pending' }] }, 'PROJ-12'));
  assert.ok(!u.granted(BOARD, 'PROJ-12'));
});

function r0when() {
  const d = new Date(at(-1));
  return `since ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} · ~25 m left`;
}

test('builds: the commit as the Env card shows it, uncommitted marked, a link where the repo is known', () => {
  const E = require('../web/envutil.js');
  assert.deepStrictEqual(E.buildOf('fff2af20c1 + uncommitted'), { hash: 'fff2af2', full: 'fff2af20c1', dirty: true, text: 'fff2af2 + uncommitted' });
  assert.deepStrictEqual(E.buildOf('06e6eaf'), { hash: '06e6eaf', full: '06e6eaf', dirty: false, text: '06e6eaf' });
  assert.deepStrictEqual(E.buildOf('v1.2'), { hash: 'v1.2', full: 'v1.2', dirty: false, text: 'v1.2' }, 'no hash shows as it is');
  assert.deepStrictEqual(E.buildOf(''), { hash: '', full: '', dirty: false, text: '' });
  // builds recorded at 8 and at 7 characters, as one sandbox's are, read at one length
  assert.deepStrictEqual(['b92df515 + uncommitted', 'd882dfe4 + uncommitted', '3bf156c + uncommitted'].map(c => E.buildOf(c).text), ['b92df51 + uncommitted', 'd882dfe + uncommitted', '3bf156c + uncommitted']);
  const deployed = [{ app: 'api', commit: 'fff2af20c1 + uncommitted', at: at(-0.9) }, { app: 'web', commit: '06e6eafa3b', at: at(-30) }, { app: 'lib' }];
  const bs = u.builds(deployed, { prs: new Map([['web', 'https://github.com/acme/web/pull/88']]), now: NOW });
  const day30h = require('../web/paneutil.js').when(at(-30), NOW);
  assert.deepStrictEqual(bs.map(b => [b.app, b.hash, b.dirty, b.text, b.label, b.when, b.stale, b.url]), [
    ['api', 'fff2af2', true, 'api fff2af2 + uncommitted', 'api 54m ago', '54m ago', false, ''],
    ['web', '06e6eaf', false, 'web 06e6eaf', `web ${day30h}`, day30h, true, 'https://github.com/acme/web/commit/06e6eafa3b'],
    ['lib', '', false, 'lib', 'lib', '', false, ''],
  ]);
  assert.match(day30h, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/, 'a day ago reads as its day and time');
  // W65-3: a deploy is a moment: the table's chip says it as the Env pane does (paneutil.when)
  const whens = u.builds([0.005, 0.9, 8, 30, 240].map((h, i) => ({ app: 'a' + i, commit: 'abc1234', at: at(-h) })), { now: NOW }).map(b => b.when);
  assert.deepStrictEqual(whens.slice(0, 3), ['now', '54m ago', '8h ago']);
  assert.match(whens[3], /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/, 'past a day, the day and the time');
  assert.match(whens[4], /^[A-Z][a-z]{2} \d+$/, 'over a week, the date');
  assert.ok(u.builds([{ app: 'a', commit: 'abc1234', at: at(-3) }], { now: NOW }).every(b => !('age' in b)), 'no age beside it to disagree');
  assert.match(bs[0].tip, /^api: commit fff2af20c1\nwith uncommitted changes of its worktree\ndeployed 54m ago \(/);
  assert.match(bs[1].tip, /Click to open the commit$/);
  assert.strictEqual(bs[2].tip, 'lib: no commit recorded');
  assert.strictEqual(E.card({ name: 'x', deployed }, NOW).deployed[0].build.text, bs[0].text.slice(4), 'the card and the table say one build the same way');
  assert.strictEqual(u.commitURL('https://example.test/not/a/pr', 'abc1234'), '');
  assert.strictEqual(u.commitURL('https://github.com/acme/web/pull/88', 'v1.2'), '');
  const rs = u.rows(ALL, { tickets: [{ key: 'PROJ-12', repos: [{ name: 'api', pr: { url: 'https://github.com/acme/api/pull/41' } }] }], now: NOW });
  assert.strictEqual(rs[1].buildList[0].url, 'https://github.com/acme/api/commit/abc1234def');
  assert.match(u.statusTip(rs[1]), /^ready: needs a look/);
  assert.strictEqual(u.kindTip('sandbox'), 'A sandbox of this ticket alone, made by the ticket tool');
  assert.strictEqual(u.COLUMNS.length, 7);
});

test('builds: app and age, the hash in the tooltip', () => {
  const thu = new Date(2026, 11, 17, 23, 20), now = thu.getTime() + 3 * 86400e3 - 3600e3; // a Thursday 23:20, read three days on
  const deployed = [{ app: 'api', commit: 'abcdef1234', at: new Date(now - 2 * 3600e3).toISOString() }, { app: 'web', commit: '1234567890 + uncommitted', at: thu.toISOString() }];
  const bs = u.builds(deployed, { now });
  assert.deepStrictEqual(bs.map(b => b.label), ['api 2h ago', 'web Thu 23:20']);
  assert.deepStrictEqual(bs.map(b => b.tip.split('\n')[0]), ['api: commit abcdef1234', 'web: commit 1234567890']);
  assert.strictEqual(u.buildsText(deployed, now), 'api 2h ago · web Thu 23:20');
  assert.deepStrictEqual(u.builds([{ app: 'worker', commit: 'abc1234' }], { now }).map(b => b.label), ['worker'], 'no deploy time: the app alone');
});

test('a row shows two builds, the rest in a chip +N that lists them', () => {
  const b = app => ({ app, label: app + ' 2h ago' });
  assert.deepStrictEqual(u.buildCell([b('api'), b('web')]), { shown: [b('api'), b('web')], more: null });
  assert.deepStrictEqual(u.buildCell([b('api'), b('web'), b('worker'), b('jobs')]), { shown: [b('api'), b('web')], more: { text: '+2', tip: 'worker 2h ago\njobs 2h ago' } });
  assert.deepStrictEqual(u.buildCell([]), { shown: [], more: null });
});

test('a record that says nothing is no row: the shared dev env noted in a workspace that never used it', () => {
  const all = { workspaces: [
    { workspace: '/ws/a', key: 'PROJ-1', envs: [{ name: 'dev', kind: 'dev-env' }] },
    { workspace: '/ws/b', key: 'PROJ-2', envs: [{ name: 'dev', kind: 'dev-env', status: 'deployed' }] },
    { workspace: '/ws/c', key: 'PROJ-3', envs: [{ name: 'dev', kind: 'dev-env', url: 'https://dev.example.test' }] },
    // the record as a skill writes it in a workspace that is not on the shared env: hosts and SSH commands alone
    { workspace: '/ws/d', key: 'PROJ-4', envs: [{ name: 'dev', kind: 'dev-env', author: 'ticket', created: '2026-12-16T17:44:22Z', updated: '2026-12-16T17:44:22Z',
      fields: [{ label: 'api host', value: 'dev-api.example.test' }, { label: 'web host', value: 'dev-web.example.test' }],
      commands: [{ label: 'SSH api', cmd: 'ssh dev-api.example.test' }, { label: 'SSH web', cmd: 'ssh dev-web.example.test' }] }] },
    { workspace: '/ws/e', key: 'PROJ-5', envs: [{ name: 'dev', kind: 'dev-env', fields: [{ label: 'web', value: 'https://dev-web.example.test' }], commands: [{ label: 'SSH api', cmd: 'ssh dev-api.example.test' }] }] },
    { workspace: '/ws/f', key: 'PROJ-6', envs: [{ name: 'tool', kind: 'custom', fields: [{ label: 'Host', value: 'tool.example.test' }] }] },
  ] };
  const rs = u.rows(all, { now: NOW });
  assert.deepStrictEqual(rs.map(r => r.wsName).sort(), ['PROJ-2', 'PROJ-3', 'PROJ-6'], 'the dev env\'s standing hosts and commands make no row; another kind\'s fields do');
  assert.strictEqual(u.summary(rs), '3 environments in 3 workspaces');
});
