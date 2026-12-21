// Tests for the Settings page's pure part: web/settingsutil.js (its schema, search, per-workspace
// override resolution and source tags). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/settingsutil.js');

const serverRow = (key, section, value, source = 'default', extra = {}) => ({ key, section, label: key, value, source, editable: true, ...extra });
const SERVER = [
  serverRow('refresh_every', 'Advanced', '30m', 'config', { file: '/home/alex/.config/workbench/config.json', restart: true }),
  serverRow('agent_model', 'Agents', 'opus', 'profile', { file: '/home/alex/.config/workbench/profile/profile.json', editable: false }),
  serverRow('clones_dir', 'Workspaces', '/home/alex/code', 'plugin', { editable: false }),
  serverRow('ticket_defaults', 'Agents', { plan: 'max' }, 'config'),
  serverRow('mystery', 'Elsewhere', 1),
];

test('every section is in the schema, and every own row names a known section and a default', () => {
  const ids = u.SECTIONS.map(s => s.id);
  assert.deepStrictEqual(u.SECTIONS.map(s => s.name), ['Look & keys', 'Workspaces', 'Layout', 'Agents', 'Connections', 'Projects', 'Advanced']);
  for (const r of u.ROWS) {
    assert.ok(ids.includes(r.section), r.key + ' in ' + r.section);
    if (r.kind !== 'action') assert.ok(r.def !== undefined, r.key + ' has a default');
    if (r.kind === 'seg') assert.ok(r.choices.some(c => String(c[0]) === String(r.def)), r.key + "'s default is a choice");
  }
  const keys = u.ROWS.map(r => r.key);
  for (const k of ['ws.nav', 'rail.hover', 'ws.groupBy', 'ws.switcher', 'launch', 'ui.stripHover', 'ui.stripStyle', 'theme', 'ui.density', 'ui.textSize', 'ui.selectedStyle', 'ui.railLabels', 'ui.hoverCard', 'ticket_defaults.max_passes', 'notify.desktop'])
    assert.ok(keys.includes(k), 'the page has ' + k);
  assert.deepStrictEqual(u.ROWS.filter(r => r.override).map(r => r.key), ['ui.stripHover', 'ui.stripStyle'], 'only Layout is overridable');
});

test('Settings has no Today section: the day start and the tidy model are Advanced, Start each day on Home is Layout (D-help-23, D-30)', () => {
  assert.deepStrictEqual(u.ROWS.filter(r => r.section === 'today' || /^today\./.test(r.key)).map(r => r.key), []);
  // a new day's first view is start-up behaviour: Layout, by On launch, on by default as in force
  const first = u.ROWS.find(r => r.key === 'board.todayFirst');
  assert.deepStrictEqual(first && [first.section, first.kind, first.store, first.def, first.label, u.ROWS.indexOf(first) - u.ROWS.findIndex(r => r.key === 'launch')], ['layout', 'toggle', 'local', true, 'Start each day on Home', 1]);
  const rows = u.allRows([
    { key: 'day_start', section: 'Today', label: 'Day starts at', value: '08:00', default: '08:00', editable: true },
    { key: 'task_model', section: 'Today', label: 'Model that tidies tasks', value: 'haiku', editable: true },
  ]);
  assert.deepStrictEqual(rows.filter(r => r.kind === 'server').map(r => [r.key, r.section]), [['day_start', 'advanced'], ['task_model', 'advanced']], 'the day start shows: Today\'s gear that set it is gone');
  assert.deepStrictEqual(u.search(rows, 'today').map(r => r.key), ['board.todayFirst', 'day_start'], 'searching today finds Start each day on Home and the day start');
});

test('the order row is "List order", its button "Reset order" (D-help-24)', () => {
  const r = u.ROWS.find(x => x.key === 'ui.order');
  assert.deepStrictEqual([r.label, r.action], ['List order', 'Reset order']);
});

test('search reads a short value only; a long one is a stacked row (D-help-25, D-help-26)', () => {
  const rows = u.allRows([
    { key: 'jira_todo_jql', section: 'Connections', label: 'Board to-do JQL', value: 'project = KEY ORDER BY rank', default: '', editable: true },
    { key: 'refresh_every', section: 'Advanced', label: 'Refresh the Board every', value: '30m', default: '30m', editable: true },
  ]);
  const keys = q => u.search(rows, q).map(r => r.key);
  assert.deepStrictEqual([keys('order').includes('jira_todo_jql'), keys('order').includes('ui.order'), keys('30m')], [false, true, ['refresh_every']]);
  const cases = [
    [{ key: 'jira_todo_jql', value: '' }, true],
    [{ key: 'refresh_every', value: '30m' }, false],
    [{ key: 'x', value: 'y'.repeat(49) }, true],
    [{ key: 'x', value: '', def: 'y'.repeat(49) }, true],
    [{ key: 'x', value: 'y'.repeat(48) }, false],
  ];
  for (const [row, want] of cases) assert.strictEqual(u.isLong(row), want, JSON.stringify(row).slice(0, 40));
});

test('allRows puts the server rows after the own ones, by section, and leaves out the ones the page draws', () => {
  const rows = u.allRows(SERVER);
  assert.ok(!rows.some(r => r.key === 'ticket_defaults'), 'ticket_defaults is drawn as its fields');
  const order = u.SECTIONS.map(s => s.id);
  const secs = rows.map(r => order.indexOf(r.section));
  assert.deepStrictEqual(secs, [...secs].sort((a, b) => a - b), 'sections in order');
  assert.strictEqual(rows.find(r => r.key === 'mystery').section, 'advanced', 'an unknown section is Advanced');
  const raw = rows.find(r => r.key === 'agent_model');
  assert.deepStrictEqual([raw.section, raw.raw], ['advanced', true], 'a key nobody edits here folds under Advanced');
  assert.deepStrictEqual(u.split(rows).raw.every(r => r.section === 'advanced'), true);
});

test('search matches every word in label, sub, key, section, choices or value, case aside', () => {
  const rows = u.allRows(SERVER);
  const keys = q => u.search(rows, q).map(r => r.key);
  assert.deepStrictEqual(keys('strip'), ['ui.selectedStyle', 'ui.stripHover', 'ui.stripStyle']);
  assert.deepStrictEqual(keys('ROTATED labels'), ['ui.stripStyle']);
  assert.deepStrictEqual(keys('30m'), ['refresh_every']);
  assert.ok(keys('layout').includes('ui.stripStyle'), 'a section name finds its rows');
  assert.deepStrictEqual(keys('no such thing'), []);
  assert.strictEqual(u.search(rows, '  ').length, rows.length);
});

test('resolve: a workspace override wins, else the global value, else the default', () => {
  assert.deepStrictEqual(u.resolve('ui.stripStyle', 'label', { 'ui.stripStyle': 'rotated' }, 'icons'), { value: 'rotated', overridden: true });
  assert.deepStrictEqual(u.resolve('ui.stripStyle', 'label', { 'ui.stripHover': 'expand' }, 'icons'), { value: 'label', overridden: false });
  assert.deepStrictEqual(u.resolve('ui.stripStyle', undefined, null, 'icons'), { value: 'icons', overridden: false });
});

test('overrides are read from storage and counted per key', () => {
  const entries = [
    ['cb.layoutOverride./ws/PROJ-12', JSON.stringify({ 'ui.stripStyle': 'label' })],
    ['cb.layoutOverride./ws/PROJ-14', JSON.stringify({ 'ui.stripStyle': 'rotated', 'ui.stripHover': 'expand' })],
    ['cb.layoutOverride./ws/empty', '{}'],
    ['cb.layoutOverride./ws/bad', '{not json'],
    ['cb.ws.nav', '"tree"'],
  ];
  const o = u.overridesOf(entries);
  assert.deepStrictEqual(Object.keys(o).sort(), ['/ws/PROJ-12', '/ws/PROJ-14']);
  assert.strictEqual(u.overrideCount('ui.stripStyle', o), 2);
  assert.strictEqual(u.overrideCount('ui.stripHover', o), 1);
  assert.strictEqual(u.overrideCount('ui.density', o), 0);
});

test('source tags name the source and the file', () => {
  assert.deepStrictEqual(u.sourceTag({ source: 'config', file: '/c.json' }), { tag: 'config', title: 'Set in /c.json; a change here is saved there' });
  assert.deepStrictEqual(u.sourceTag({ source: 'profile', file: '/p.json' }), { tag: 'profile', title: 'Set by your team\'s profile (/p.json); change it there' });
  assert.strictEqual(u.sourceTag({ source: 'plugin (failed: no team)' }).tag, 'plugin');
  assert.strictEqual(u.sourceTag({ source: 'browser' }).title, 'Kept in this browser');
  assert.strictEqual(u.sourceTag({}).tag, 'default');
  assert.strictEqual(u.sourceTag({ source: 'weird' }).tag, 'default');
});

test('server values are worded in one line and typed back to their JSON', () => {
  assert.strictEqual(u.valueText(['acme', 'tools']), 'acme, tools');
  assert.strictEqual(u.valueText({ a: 1 }), '{"a":1}');
  assert.strictEqual(u.valueText(null), '');
  assert.deepStrictEqual(u.parseInput('acme, tools', ['x']), ['acme', 'tools']);
  assert.deepStrictEqual(u.parseInput('["acme"]', null), ['acme']);
  assert.deepStrictEqual(u.parseInput('{"t":["alex"]}', {}), { t: ['alex'] });
  assert.strictEqual(u.parseInput('4', 2), 4);
  assert.strictEqual(u.parseInput('  ', 'x'), '');
  assert.strictEqual(u.parseInput('15m', '30m'), '15m');
});

test('nav cards follow what the workspaces support, in the board\'s order', () => {
  assert.deepStrictEqual(u.navChoices(['tree', 'tabs', 'grid']).map(c => c.id), ['tree', 'tabs', 'grid']);
  assert.deepStrictEqual(u.navChoices().map(c => c.name), ['Rail + Tree', 'Tab groups', 'One tree', 'Workspace map']);
  assert.strictEqual(u.ticketValue({ max_passes: 0 }, 'max_passes', 9), 9);
  assert.strictEqual(u.ticketValue({ plan: 'max' }, 'plan', 'high'), 'max');
});

test('codexView: found with its path and version, missing, loading', () => {
  const install = 'npm install -g @openai/codex';
  const cases = new Map([
    [null, { mark: 'optional', head: 'Looking for Codex…', found: false }],
    [{ found: true, path: '/opt/bin/codex', version: 'codex-cli 1.2.3', cmd: [], model: 'gpt-5', install }, { mark: 'ok', head: 'Codex found · codex-cli 1.2.3', detail: '/opt/bin/codex', model: 'gpt-5', found: true }],
    [{ found: false, cmd: [], model: '', install }, { mark: 'todo', head: 'Codex is not installed', install, bin: '' }],
    [{ found: false, cmd: ['/x/codex'], install }, { head: 'Codex is not installed', detail: 'nothing runs at /x/codex', bin: '/x/codex' }],
    [{ found: false, failed: 'timed out', cmd: [] }, { head: 'Could not look for Codex', detail: 'timed out' }],
  ]);
  for (const [st, want] of cases) {
    const got = u.codexView(st);
    for (const [k, v] of Object.entries(want)) assert.strictEqual(got[k], v, `${JSON.stringify(st)} ${k}`);
  }
  assert.deepStrictEqual([u.codexCmdValue(' /opt/bin/codex '), u.codexCmdValue(''), u.codexCmdValue(null)], [['/opt/bin/codex'], null, null]);
});

test('pathEnds keeps a path\'s last two parts whole, the head giving way in the middle', () => {
  assert.deepStrictEqual(u.pathEnds('~/.local/state/workbench/world/config/config.json'), ['~/.local/state/workbench/world', '/config/config.json']);
  assert.deepStrictEqual(u.pathEnds('~/.config/workbench/config.json'), ['~/.config', '/workbench/config.json']);
  assert.deepStrictEqual([u.pathEnds('~/config.json'), u.pathEnds('')], [['', '~/config.json'], ['', '']]);
});

test('each setting is one row, its options named once (G-14)', () => {
  const keys = u.ROWS.map(r => r.key);
  assert.deepStrictEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], 'no key listed twice');
  const row = k => u.ROWS.find(r => r.key === k);
  assert.deepStrictEqual([row('ui.railLabels').section, row('ui.hoverCard').section], ['layout', 'layout']);
  assert.deepStrictEqual(row('ui.railLabels').choices.map(c => c[0]), ['spine', 'two'], 'the values rail.js reads');
  assert.deepStrictEqual(row('ui.hoverCard').choices.map(c => c[1]), ['Detailed', 'Compact']);
  assert.ok(!keys.includes('connect.jira'), 'Connect Jira sits on the Jira row of Connections');
});

test('the config.json rows the page shows explain themselves in a sentence, their key kept for the tooltip (G-15)', () => {
  const rows = u.serverRows([
    { key: 'refresh_every', label: 'Refresh the Board every', editable: true, value: '0', default: '30m' },
    { key: 'walkthrough_timeout', label: 'Walkthrough time limit', editable: true, value: '20m0s', default: '20m' },
    { key: 'max_gopls', label: 'gopls processes at once', editable: true, value: 3 },
  ]);
  for (const r of rows) assert.ok(r.sub && !r.sub.includes(r.key) && r.sub.length <= 90, r.key + ': ' + r.sub);
  assert.match(rows[0].sub, /0 = only when you press Refresh/);
  assert.deepStrictEqual(rows.map(r => r.value), ['0', '20m', 3], 'durations as one types them');
  assert.deepStrictEqual(['20m0s', '1h30m0s', '2h0m0s', '45s', '08:00', '', 7].map(u.durationText), ['20m', '1h30m', '2h', '45s', '08:00', '', 7]);
});
