// Tests for web/anvilutil.js: the rows of the anvil's card and their live lines.
const test = require('node:test');
const assert = require('node:assert');
const A = require('../web/anvilutil.js');

const NOW = Date.parse('2026-03-02T12:00:00Z');
const ago = ms => new Date(NOW - ms).toISOString();
const HOUR = 3600e3;
const TABS = [
  { id: 'stats', label: 'Stats', icon: 'chart' }, { id: 'home', label: 'Home', icon: 'home' },
  { id: 'board', label: 'Board', icon: 'columns' },
  { id: 'envs', label: 'Environments', icon: 'server' }, { id: 'settings', label: 'Settings', hidden: true },
];
const world = (over = {}) => ({ tabs: TABS, now: NOW, counts: { working: 2, others: 1, idle: 0 }, asks: [{ since: ago(2 * HOUR) }, { since: ago(600e3) }, { since: '' }], needing: { n: 2, tip: '3 asks in 2 workspaces' }, ...over });
const lineOf = (rows, id) => rows.find(r => r.id === id).line;

test('rows list the views in the card\'s order, Settings last, the current one marked', () => {
  const rows = A.rows(world({ current: 'board' }));
  assert.deepStrictEqual(rows.map(r => r.id), ['home', 'board', 'envs', 'stats', 'settings']);
  assert.deepStrictEqual(rows.filter(r => r.current).map(r => r.id), ['board']);
  assert.deepStrictEqual(rows.map(r => r.icon), ['home', 'columns', 'server', 'chart', 'settings']);
});

test('a hidden view stays off the card, Settings stays on it', () => {
  const rows = A.rows(world({ tabs: TABS.map(t => (t.id === 'envs' ? { ...t, hidden: true } : t)) }));
  assert.deepStrictEqual(rows.map(r => r.id), ['home', 'board', 'stats', 'settings']);
});

test('each row tells its view in one live line', () => {
  const rows = A.rows(world({ board: { tickets: 7, reviews: 1 }, envs: { count: 3, bad: 1, name: 'dev', holder: 'PROJ-12', waiting: 2 }, settings: { nav: 'tree' } }));
  assert.deepStrictEqual(Object.fromEntries(rows.map(r => [r.id, r.line])), {
    home: '3 asks in 2 workspaces · oldest 2h · 2 working · 1 waiting',
    board: '7 tickets · 1 review',
    envs: '3 environments · 1 in trouble · dev held by PROJ-12 · 2 waiting',
    stats: 'Shipped, cycle time, prompts',
    settings: '',
  });
  assert.strictEqual(A.envsLine({ known: false }), 'Environments', 'no number before the environments were read');
});

test('an empty world still says something on every row', () => {
  const rows = A.rows({ tabs: TABS, now: NOW });
  assert.deepStrictEqual(rows.map(r => r.line), ['No workspaces yet', 'No tickets on the board', 'No environments running', 'Shipped, cycle time, prompts', '']);
});

test('Home tells the asks first, then the fleet: stopped, working, waiting', () => {
  assert.strictEqual(lineOf(A.rows(world({ asks: [], counts: { you: 1, idle: 2, done: 1, total: 4 } })), 'home'), 'Nothing needs you · 4 workspaces');
  assert.strictEqual(lineOf(A.rows(world({ asks: [], counts: { working: 1, stopped: 1, total: 2 } })), 'home'), '1 stopped · 1 working');
});

test('the oldest ask reads in minutes, hours, then days', () => {
  const oldest = ms => lineOf(A.rows(world({ counts: {}, needing: null, asks: [{ since: ago(ms) }] })), 'home');
  assert.deepStrictEqual([oldest(20e3), oldest(25 * 60e3), oldest(5 * HOUR), oldest(72 * HOUR)], ['1 ask · oldest 1m', '1 ask · oldest 25m', '1 ask · oldest 5h', '1 ask · oldest 3d']);
  assert.strictEqual(lineOf(A.rows(world({ counts: {}, needing: null, asks: [{ since: '' }] })), 'home'), '1 ask');
});

test('each row has a glance: marks that read at a look, no words', () => {
  const rows = A.rows(world({ counts: { stopped: 2, working: 1, others: 1 }, asks: [{ since: ago(37 * HOUR) }], needing: { n: 20, tip: '20 asks in 8 workspaces' },
    board: { tickets: 35, reviews: 3, requests: 0 }, envs: { count: 7, bad: 0 }, stats: '12 in progress' }));
  assert.deepStrictEqual(Object.fromEntries(rows.map(r => [r.id, r.meta])), {
    home: [{ kind: 'badge', n: 20, tone: 'you' }, { kind: 'age', text: '37h' }, { kind: 'dot', n: 2, tone: 'fail' }, { kind: 'dot', n: 1, tone: 'work' }],
    board: [{ kind: 'count', n: 35 }, { kind: 'badge', n: 3, tone: '' }],
    envs: [{ kind: 'count', n: 7 }],
    stats: [],
    settings: [],
  });
  assert.deepStrictEqual(rows.map(r => r.kbd), ['', '', '', '', ''], 'no view has a shortcut of its own yet');
  assert.strictEqual(A.rows(world({ keys: { settings: '⌘,' } })).pop().kbd, '⌘,');
});

test('Home shows the oldest ask\'s age only once it has waited an hour, and no badge with no ask', () => {
  const meta = (since, needing = null) => A.homeMeta({}, [{ since: ago(since) }], NOW, needing);
  assert.deepStrictEqual(meta(59 * 60e3), [{ kind: 'badge', n: 1, tone: 'you' }]);
  assert.deepStrictEqual(meta(A.AGE_SHOWN), [{ kind: 'badge', n: 1, tone: 'you' }, { kind: 'age', text: '1h' }]);
  assert.deepStrictEqual(meta(5 * HOUR, { n: 3 })[0], { kind: 'badge', n: 3, tone: 'you' }, 'the anvil\'s own count');
  assert.deepStrictEqual(A.homeMeta({ working: 2 }, [], NOW, null), [{ kind: 'dot', n: 2, tone: 'work' }]);
});

test('the Board\'s reviews are orange only when others asked you for them', () => {
  assert.deepStrictEqual(A.boardMeta({ tickets: 4, reviews: 3, requests: 2 }), [{ kind: 'count', n: 4 }, { kind: 'badge', n: 2, tone: 'you' }]);
  assert.deepStrictEqual(A.boardMeta({ tickets: 4, reviews: 3 }), [{ kind: 'count', n: 4 }, { kind: 'badge', n: 3, tone: '' }]);
  assert.strictEqual(A.boardLine({ tickets: 4, reviews: 3, requests: 2 }), '4 tickets · 3 reviews, 2 requested of you');
});

test('an environment shows a dot only where it needs a look', () => {
  assert.deepStrictEqual(A.envsMeta({ count: 3 }), [{ kind: 'count', n: 3 }]);
  assert.deepStrictEqual(A.envsMeta({ count: 3, bad: 1, holder: 'PROJ-12', waiting: 2 }), [{ kind: 'count', n: 3 }, { kind: 'dot', n: 1, tone: 'fail' }, { kind: 'dot', n: 2, tone: 'you' }]);
  assert.deepStrictEqual(A.envsMeta({ count: 3, holder: 'PROJ-12' }), [{ kind: 'count', n: 3 }], 'a lock nobody waits for needs no look');
  assert.deepStrictEqual(A.envsMeta({ known: false }), []);
});
