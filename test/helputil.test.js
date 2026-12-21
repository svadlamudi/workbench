// Tests for the Help overlay's pure part: web/helputil.js (every legacy row categorized once, the new
// keys, filtering and the sections). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/helputil.js');

// LEGACY are rows as the old shortcuts dialog lists them, a few of each kind.
const LEGACY = [
  ['⌘K', 'Search and run anything: commands, places, tickets, files, the agent (the palette; again to close it)'],
  ['Alt+← / Alt+→', 'Navigate back / forward (also the mouse buttons)'],
  ['⌘B / F12', 'Go to declaration at caret'],
  ['Ctrl+P', 'Go to file: the palette on the files'],
  ['⌘S', 'Save the file (a Go file is formatted and its imports organized first)'],
  ['Alt+2', "Show / hide the Ticket tab (focuses a shown one first)"],
  ['Alt+F12', 'Show / hide the terminal (focuses a shown one first)'],
  ['Ctrl+Alt+[ / Ctrl+Alt+]', 'Previous / next workspace: tab, Tree row or Grid card'],
  ['Alt+↓ / Alt+↑', 'Next / previous change against the base branch, across files (also F7 / Shift+F7)'],
  ['D', 'Show / hide the old code of the change at the caret'],
  ['Alt+F9 / Alt+Shift+F9', "Next / previous unresolved comment of the PRs' reviewers"],
  ['Esc', 'Close popup / usages pane, back to the editor'],
  ['⌘K', 'Search and run anything: commands, places, tickets, files, the agent (the palette; again to close it)'],
];

test('every legacy row lands in one area, once per key, on one line, then the new keys (G-07)', () => {
  const rows = u.categorize(LEGACY, s => s.replace('Mod+', '⌘').replace('Alt+Enter', '⌥⏎'));
  const old = rows.filter(r => !r.isNew);
  assert.strictEqual(old.length, LEGACY.length - 1, 'the repeated row once');
  for (const [keys, text] of LEGACY) assert.ok(old.some(r => r.keys === keys && r.full === text), 'kept: ' + keys);
  for (const r of rows) assert.ok(u.GROUPS.includes(r.group), r.keys + ' in an area');
  for (const r of rows) assert.ok(r.text.length <= u.MAX_TEXT && !/\n/.test(r.text), 'one line: ' + r.text);
  for (const r of rows) assert.ok(r.keys.length <= u.MAX_KEYS, 'one key cell: ' + r.keys);
  assert.deepStrictEqual([u.MAX_KEYS, u.MAX_TEXT], [24, 48]);
  assert.deepStrictEqual(u.SHORT.map(([, t]) => t).filter(t => t.length > u.MAX_TEXT), [], 'every short wording fits');
  assert.deepStrictEqual([...u.NEW_ROWS.map(r => r[2]), ...u.GESTURES.map(g => g[2])].filter(t => t.length > u.MAX_TEXT), [], 'every new row and gesture fits');
  const group = k => old.find(r => r.keys === k).group;
  assert.deepStrictEqual(['⌘K', 'Alt+← / Alt+→', '⌘B / F12', 'Ctrl+P', '⌘S', 'Alt+2', 'Alt+F12', 'Ctrl+Alt+[ / Ctrl+Alt+]', 'Alt+↓ / Alt+↑', 'D', 'Alt+F9 / Alt+Shift+F9', 'Esc'].map(group),
    ['Everywhere', 'Everywhere', 'Editor', 'Editor', 'Editor', 'Workspaces & panes', 'Agent & terminal', 'Workspaces & panes', 'Review', 'Review', 'Review', 'Editor']);
  assert.deepStrictEqual(rows.filter(r => r.isNew).map(r => [r.group, r.keys]), [['Everywhere', '⌘J'], ['Agent & terminal', '⌥⏎']]);
});

test('a row\'s words of where it works become its area, and long words are cut to one line', () => {
  const t = (k, x) => { const r = u.tidy(k, x); return [r.group, r.keys, r.text]; };
  assert.deepStrictEqual(t('J / K', 'Comments pane: the next / previous comment or round line'), ['Comments', 'J / K', 'The next / previous comment or round line']);
  assert.deepStrictEqual(t('C in a review tab', 'Comment on the lines selected (the gutter\'s + on a changed line: that line)'), ['Review', 'C', 'Comment on the lines selected']);
  assert.deepStrictEqual(t('Esc in the Changes view', 'Show every file again, then back to the editor'), ['Changes', 'Esc', 'Show every file again, then back to the editor']);
  assert.deepStrictEqual(t('Space / , / . on a capture', 'Play or pause a GIF or a video; while paused, the previous / next frame'), ['QA & captures', 'Space / , / .', 'Play or pause a GIF or a video']);
  assert.deepStrictEqual(t('Enter / Shift+Enter', 'In the Agent tab: send / new line (↑ in an empty box: the last question)'), ['Agent & terminal', 'Enter / Shift+Enter', 'Send / new line']);
  const long = u.shorten('Show / hide the Ticket tab, the details of the workspace\'s ticket and everything about it in one long line');
  assert.strictEqual(long, 'Show / hide the Ticket tab');
  assert.ok(u.shorten('x'.repeat(200)).length <= u.MAX_TEXT);
});

test('a gesture\'s key cell is its verb, the place joins the words; a long cell is shortened, never wrapped (G-07)', () => {
  const t = (k, x) => { const r = u.tidy(k, x); return [r.group, r.keys, r.text]; };
  const drag = u.tidy('Drag an icon, a tab or a menu row', 'Put it where you want it in its list; Alt+↑/↓ moves the focused one (Settings › Layout › Reset order undoes it all)');
  assert.deepStrictEqual([drag.keys, drag.text.length <= 48, drag.full, drag.allKeys], ['Drag', true, 'Put it where you want it in its list; Alt+↑/↓ moves the focused one (Settings › Layout › Reset order undoes it all)', 'Drag an icon, a tab or a menu row']);
  assert.deepStrictEqual(t('J / K, N / Shift+N, E in the Plan tab and the Report', 'Next / previous block; next / previous comment; edit the comment picked'), ['Plan & Report', 'J / K, N / Shift+N, E', 'Next / previous block']);
  assert.deepStrictEqual(t('Space / , / . on a capture', 'Play or pause a GIF or a video'), ['QA & captures', 'Space / , / .', 'Play or pause a GIF or a video']);
  const cells = [
    ['Click / Shift+Click line number', 'Click / Shift+Click', 'A line number: highlight a line / range'],
    ['Double-click / drag a tab', 'Double-click / drag', 'A tab: keep it open / reorder or move it'],
    ['Middle-click workspace tab', 'Middle-click', 'A workspace tab: close it, its sessions run on'],
    ['Top right of a Markdown file', 'Click', 'Top right of a Markdown file: Editor / Preview'],
    ['Alt+W / middle-click a tab', 'Alt+W / Middle-click', 'Close the tab'],
    ['Ctrl+Backslash / Ctrl+Shift+Backslash', 'Ctrl+\\ / Ctrl+Shift+\\', 'Split the editor right / down'],
    ['X or Y / Shift+X or Shift+Y', 'X, Y / Shift+X, Shift+Y', 'Mark the change reviewed'],
    ['Space / Enter / Alt+↑↓ / Del', 'Space/Enter/Alt+↑↓/Del', 'On a task: check / edit / move / delete'],
    ['Alpha / Bravo / Charlie / Delta / Echo', 'Alpha / Bravo / Charlie…', 'Many keys'],
    ['Double-click a pane header', 'Double-click', 'A pane header: maximize / restore the pane'],
    ['Drag a strip icon or a pane tab', 'Drag', 'A strip icon or pane tab: dock the pane'],
  ];
  assert.deepStrictEqual(t('Double-click a divider', 'Share a split evenly'), ['Editor', 'Double-click', 'A divider: share a split evenly']);
  assert.deepStrictEqual(t('Right-click the long name of a thing', 'Opens its menu with every action it has, the ones you use most first')[1], 'Right-click');
  for (const [keys, cell, words] of cells) {
    const r = u.tidy(keys, words);
    assert.deepStrictEqual([r.keys, r.keys.length <= u.MAX_KEYS, r.text], [cell, true, words], keys);
  }
});

test('two gestures with the same verb in one area are both listed', () => {
  const rows = u.categorize([['Drag an icon, a tab or a menu row', 'Put it where you want it in its list'], ['Drag a strip icon or a pane tab', 'Dock the pane in the left, right or bottom slot']]);
  assert.deepStrictEqual(rows.filter(r => !r.isNew).map(r => [r.group, r.keys]), [['Workspaces & panes', 'Drag'], ['Workspaces & panes', 'Drag']]);
});

test('the same key in one area is listed once; in two areas, once in each', () => {
  const rows = u.categorize([['Esc', 'Close popup / usages pane, back to the editor'], ['Esc', 'Board: clear the search and the filter'], ['J / K', 'Comments pane: next comment'], ['J / K', 'Comments pane: again']]);
  assert.deepStrictEqual(rows.filter(r => !r.isNew).map(r => [r.group, r.keys]), [['Editor', 'Esc'], ['Home & Board', 'Esc'], ['Comments', 'J / K']]);
});

test('byGroup puts the area that had the keyboard first', () => {
  const rows = u.categorize(LEGACY);
  assert.deepStrictEqual(u.byGroup(rows).map(g => g.group)[0], 'Everywhere');
  assert.deepStrictEqual(u.byGroup(rows, 'Review').map(g => g.group)[0], 'Review');
  assert.deepStrictEqual(u.byGroup(rows, 'Nowhere').map(g => g.group)[0], 'Everywhere');
});

test('every CB.help row the scripts push is categorized', () => {
  const web = path.join(__dirname, '..', 'web');
  let pushed = 0;
  for (const f of fs.readdirSync(web).filter(n => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(web, f), 'utf8');
    for (const m of src.matchAll(/\[\s*'([^']{1,60})'\s*,\s*'([^']{4,})'\s*\]/g)) {
      if (!/CB\.help\.push/.test(src)) continue;
      pushed++;
      const [r] = u.categorize([[m[1], m[2]]]);
      assert.ok(u.GROUPS.includes(r.group));
      assert.ok(r.keys.length <= u.MAX_KEYS && r.text.length <= u.MAX_TEXT, `one line: ${r.keys} · ${r.text}`);
    }
  }
  assert.ok(pushed > 10, 'found the pushed rows: ' + pushed);
});

test('filter matches every word in the keys, the words (the whole ones too), the area or new', () => {
  const rows = u.categorize(LEGACY);
  const texts = q => u.filter(rows, q).map(r => r.keys);
  assert.deepStrictEqual(texts('declaration'), ['⌘B / F12']);
  assert.deepStrictEqual(texts('REVIEW unresolved'), ['Alt+F9 / Alt+Shift+F9']);
  assert.deepStrictEqual(texts('formatted'), ['⌘S'], 'the words cut off still match');
  assert.deepStrictEqual(texts('new'), ['Mod+J', 'Alt+Enter']);
  assert.strictEqual(u.filter(rows, '').length, rows.length);
});

test('search reaches the marks, the other marks and the places; found counts it all (G-09)', () => {
  const r = u.search(u.categorize(LEGACY), 'dashed');
  assert.deepStrictEqual([r.keyboard.length, r.marks.map(m => m.name), r.elsewhere.length], [0, ['Yellow dashed ring'], 0]);
  assert.deepStrictEqual(u.search([], 'comments rounds').places.map(p => p.where), ['Right strip']);
  assert.deepStrictEqual(u.search([], 'orange').elsewhere.map(e => e.kind), ['primary'], 'the other marks are filtered too');
  assert.strictEqual(u.found(u.search(u.categorize(LEGACY), 'zzqx')), 0);
  assert.ok(u.found(u.search(u.categorize(LEGACY), 'merge')) > 0);
  assert.deepStrictEqual(u.SECTIONS.map(s => s.name), ['Keyboard', 'Colours & marks', 'Where things live', "What's new"]);
  assert.deepStrictEqual(u.MARKS.map(m => m.state), ['you', 'work', 'wait', 'waitYou', 'idle', 'done', 'fail', 'idle']);
});

test('Where things live numbers the regions of the map it draws, one line each (G-10)', () => {
  const numbered = u.PLACES.filter(p => p.n);
  assert.deepStrictEqual(numbered.map(p => p.n), ['1', '2', '3', '4', '5', '6', '7']);
  assert.deepStrictEqual(u.REGIONS.map(r => r.n), numbered.map(p => p.n), 'every number is a region of the map');
  for (const p of numbered) assert.ok(p.sel && p.region, p.where + ' points at the page');
  for (const p of u.PLACES) assert.ok((p.where + p.what).length <= 80, 'one line: ' + p.where);
});
