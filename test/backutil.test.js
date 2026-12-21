// Tests for web/backutil.js, the way back from a top view to the workspace left for it.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/backutil.js');

const key = (over = {}) => ({ key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...over });

test('backLabel is the ticket key, else the name, else the folder', () => {
  assert.strictEqual(u.backLabel({ key: 'PROJ-12', name: 'proj-12' }, '/home/alex/spaces/proj-12'), 'PROJ-12');
  assert.strictEqual(u.backLabel({ name: 'api' }, '/home/alex/code/api'), 'api');
  assert.strictEqual(u.backLabel(null, '/home/alex/code/web/'), 'web');
  assert.strictEqual(u.backLabel(null, ''), 'the workspace');
});

test('backKey takes ⌘[ anywhere but under a dialog or a claimed key, and Escape only on a top view, outside a field', () => {
  const cases = [
    [key({ key: 'Escape' }), {}, ''],
    [key({ key: 'Escape' }), { inField: true }, ''],
    [key({ key: 'Escape' }), { overlay: true }, ''],
    [key({ key: 'Escape', defaultPrevented: true }), {}, ''],
    [key({ key: 'Escape' }), { view: true }, 'escape'],
    [key({ key: 'Escape' }), { view: true, inField: true }, ''],
    [key({ key: 'Escape' }), { view: true, overlay: true }, ''],
    [key({ key: 'Escape', defaultPrevented: true }), { view: true }, ''],
    [key({ key: 'Escape', isComposing: true }), { view: true }, ''],
    [key({ key: 'Escape', shiftKey: true }), { view: true }, ''],
    [key({ key: 'Escape', metaKey: true }), { view: true }, ''],
    [key({ key: '[', code: 'BracketLeft', metaKey: true }), { inField: true }, 'bracket'],
    [key({ key: '[', code: 'BracketLeft', ctrlKey: true }), {}, 'bracket'],
    [key({ key: '[', code: 'BracketLeft', metaKey: true }), { overlay: true }, ''],
    [key({ key: '[', code: 'BracketLeft', metaKey: true, altKey: true }), {}, ''],
    [key({ key: '[', code: 'BracketLeft' }), {}, ''],
    [key({ key: 'a' }), {}, ''],
  ];
  for (const [e, ctx, want] of cases) assert.strictEqual(u.backKey(e, ctx), want, JSON.stringify([e, ctx]));
});

const m = require('../web/ctxmenu.js');
const setup = require('../web/setuputil.js');
const settings = require('../web/settingsutil.js');

test('placeAnchored keeps a menu inside the window: below, or above when that side has more room, capped to it', () => {
  const below = m.placeAnchored({ left: 100, top: 100, right: 200, bottom: 120 }, 300, 200, 1000, 800);
  assert.deepStrictEqual([below.left, below.top, below.up], [100, 124, false]);
  const up = m.placeAnchored({ left: 900, top: 700, right: 980, bottom: 720 }, 300, 400, 1000, 800);
  assert.deepStrictEqual([up.left, up.top, up.up], [692, 296, true]);
  const tall = m.placeAnchored({ left: 10, top: 300, right: 60, bottom: 320 }, 300, 2000, 1000, 800);
  assert.strictEqual(tall.up, false);
  assert.ok(tall.top + tall.maxHeight <= 800 - 8, 'a menu taller than the window scrolls inside the room it has');
});

const labels = items => items.map(it => (it === 'sep' ? '-' : it.submenu ? `${it.label} ▸ ${it.submenu.map(x => x.label).join(', ')}` : it.label));

test('tidyWorkspace drops repeats and groups by what the user is after, with no catch-all "More"', () => {
  const flat = ['Open Workspace', 'Ticket details', 'Details…', 'Start session…', 'Attach terminal · Resume session', 'Attach', 'Remote Control…', 'Park', 'Clean up…', 'Add to group…', 'Pull in latest main…', 'Rebase onto main…', 'Open in Jira', 'Copy ticket key', 'Reveal in Finder', 'Workspace layout…'].map(label => ({ label }));
  const tidy = labels(m.tidyWorkspace(['sep', ...flat], { session: true }));
  assert.deepStrictEqual(tidy, [
    'Ticket details', 'Ticket ▸ Open in Jira, Copy ticket key', 'Git ▸ Pull in latest main…, Rebase onto main…', 'Agent session ▸ Attach terminal · Resume session, Remote Control…', '-',
    'Park', 'Clean up…', '-', 'Add to group…', 'Reveal in Finder', 'Workspace layout…']);
  assert.ok(!tidy.some(l => /^More\b/.test(l)), 'a submenu is named for what it holds');
  assert.deepStrictEqual(labels(m.tidyWorkspace(['Ticket details', 'Park', 'Close', 'Clean up…', 'Resume'].map(label => ({ label })))), ['Ticket details', '-', 'Park', 'Close', 'Clean up…'], 'Resume is the stopped chip\'s action, not a row among park, close and clean up');
  const idle = labels(m.tidyWorkspace(flat, { session: false }));
  assert.ok(idle.includes('Start session…'), 'a workspace with no session can start one');
  assert.ok(!labels(m.tidyWorkspace(flat, { session: false, chip: true })).includes('Start session…'), 'beside the header chip, which starts it, the menu does not repeat it');
  assert.ok(m.tidyWorkspace(flat).filter(it => it !== 'sep').length <= 12);
  const more = [...flat, { label: 'Review hand-off' }, { label: 'Walkthrough…' }];
  assert.ok(labels(m.tidyWorkspace(more)).join().includes('Review hand-off'));
  assert.ok(!labels(m.tidyWorkspace(more, { primary: 'Review hand-off' })).join().includes('Review hand-off'), 'the row the header chip already offers is left out');
  assert.deepStrictEqual(labels(m.tidyWorkspace([{ label: 'Details…' }, { label: 'Reveal in Finder' }])), ['Details…', '-', 'Reveal in Finder']);
  assert.strictEqual(m.labelOf({ html: '<span class="mcheck">✓</span><span>Pull In Latest Main…</span><span class="msub">⌘P</span>' }), 'Pull In Latest Main…');
});

test('gutter: a menu keeps its check column only when a row can be checked, its icon column only when two rows have icons', () => {
  const cases = [
    [[{}, {}, 'sep', {}], { checks: false, icons: false }, 'plain rows start at the padding'],
    [[{ icon: true }, {}, {}], { checks: false, icons: false }, 'a lone icon reserves nothing'],
    [[{ icon: true }, {}, { icon: true }], { checks: false, icons: true }, 'two icons make a column'],
    [[{ check: true }, {}], { checks: true, icons: false }, 'a list of choices keeps its ticks aligned'],
    [[], { checks: false, icons: false }, 'no rows'],
  ];
  for (const [rows, want, why] of cases) assert.deepStrictEqual(m.gutter(rows), want, why);
});

const probe = over => ({ probe: { git: { found: true, version: '2.47.0' }, gh: { found: true, user: 'alex' }, claude: { found: true, signed_in: true }, ...over }, jira: {} });

test('the Connect headline says found only for what is there, required apart from optional', () => {
  for (const state of [probe({}), probe({ git: { found: false } }), probe({ git: { found: false }, gh: { found: false }, claude: { found: false } })]) {
    const rows = setup.connectRows(state), head = setup.connectHeadline(state);
    const missing = rows.filter(r => r.need === 'required' && r.mark !== 'ok').map(r => r.name);
    assert.deepStrictEqual(head.missing, missing);
    if (!missing.length) assert.match(head.lead, /found everything/);
    else { assert.doesNotMatch(head.title + head.lead, /found most|found everything/); for (const name of missing) assert.ok(head.lead.includes(name), name); }
    if (missing.length >= 2) assert.strictEqual(head.title, 'A few things to connect');
    const ready = setup.readyHeadline(state);
    assert.deepStrictEqual([ready.title, /still missing/.test(ready.lead), /saved/i.test(ready.title + ready.lead)], ['Ready', !!missing.length, false], 'Ready says nothing is saved before its button');
  }
  assert.match(setup.connectHeadline({}).lead, /Looking for/);
  assert.strictEqual(setup.homePath('/Users/alex/code/api'), '~/code/api');
});

test('Settings folds raw config keys under Advanced and follows the section being read', () => {
  assert.strictEqual(settings.isRawKey({ key: 'agent_cmd', label: 'Agent cmd', editable: true }), true);
  assert.strictEqual(settings.isRawKey({ key: 'refresh_every', label: 'Refresh every', editable: false }), true);
  assert.strictEqual(settings.isRawKey({ key: 'refresh_every', label: 'Refresh the board', editable: true }), false);
  const tops = [{ id: 'look', top: 0 }, { id: 'layout', top: 400 }, { id: 'advanced', top: 900 }];
  assert.deepStrictEqual([0, 380, 500, 2000].map(y => settings.currentSection(tops, y)), ['look', 'layout', 'layout', 'advanced']);
  assert.deepStrictEqual(['config', 'default', 'browser'].map(settings.sourceShown), [true, false, false]);
  assert.deepStrictEqual(settings.SELECTED_STYLES.map(s => s[0]), ['hairline', 'soft', 'raised']);
});

test('backTarget leads from a view to the workspace left, and from a workspace to the view it was opened from', () => {
  const cases = [
    [{ tab: 'board', left: '/s/proj-12' }, { kind: 'workspace', path: '/s/proj-12' }],
    [{ tab: 'board', left: '' }, null],
    [{ workspace: '/s/proj-13', from: { id: 'board', left: '/s/proj-12' } }, { kind: 'view', id: 'board' }],
    [{ workspace: '/s/proj-13', from: { id: 'needs', left: '' } }, { kind: 'view', id: 'needs' }],
    [{ workspace: '/s/proj-12', from: { id: 'board', left: '/s/proj-12' } }, null],
    [{ workspace: '/s/proj-12', from: null }, null],
    [{ workspace: '', from: { id: 'board', left: '' } }, null],
    [{}, null],
  ];
  for (const [state, want] of cases) assert.deepStrictEqual(u.backTarget(state), want, JSON.stringify(state));
});

test('backKey takes ⌘[ in a workspace too', () => {
  assert.strictEqual(u.backKey(key({ key: 'Escape' }), {}), '');
  assert.strictEqual(u.backKey(key({ key: '[', code: 'BracketLeft', metaKey: true }), {}), 'bracket');
});

test('scrollPath names an element by its nearest id, else by its place under the root', () => {
  const node = (localName, id = '') => ({ localName, id, children: [], parentElement: null });
  const add = (parent, child) => { parent.children.push(child); child.parentElement = parent; return child; };
  const root = node('div'), lanes = add(root, node('div', 'lanes')), head = add(root, node('header'));
  add(lanes, node('section'));
  const second = add(lanes, node('section')), list = add(second, node('ul'));
  assert.strictEqual(u.scrollPath(list, root), '#lanes > section:nth-child(2) > ul:nth-child(1)');
  assert.strictEqual(u.scrollPath(lanes, root), '#lanes');
  assert.strictEqual(u.scrollPath(add(head, node('nav')), root), ':scope > header:nth-child(2) > nav:nth-child(1)');
  assert.strictEqual(u.scrollPath(root, root), '');
});

test('after a return the view leads back to the workspace just left, the one the rail marks', () => {
  assert.deepStrictEqual(u.viewAfterReturn({ id: 'board', left: '/s/archive' }, '/s/proj-12'), { left: '/s/proj-12', byReturn: true });
  assert.deepStrictEqual(u.viewAfterReturn({ id: 'board', left: '/s/archive' }, ''), { left: '/s/archive', byReturn: false }, 'no workspace shown: where it led before');
  assert.deepStrictEqual(u.viewAfterReturn(null, ''), { left: '', byReturn: false });
});

test('the browser Back leaves a workspace for its view in one press, whatever files were opened since', () => {
  const view = { kind: 'view', id: 'needs' }, ws = { kind: 'workspace', path: '/s/proj-12' };
  const cases = [
    [view, { from: 'needs' }, 'skip', 'off a file entry onto the workspace\'s own: step over it'],
    [view, { view: 'needs' }, 'back', 'onto the view\'s entry'],
    [view, { path: '/s/proj-12/a.go', pid: 'p' }, '', 'a file place: the editor\'s own history'],
    [ws, { from: 'needs' }, 'back', 'forward again, off the view\'s entry'],
    [ws, null, 'back'],
    [ws, { view: 'needs' }, ''],
    [null, { view: 'needs' }, ''],
  ];
  for (const [target, state, want, why] of cases) assert.strictEqual(u.popAction(target, state), want, why);
});

test('a workspace an action opened from another leads back to that one, before any view, and never by the browser\'s Back', () => {
  const origin = { from: '/s/PROJ-12', to: '/s/nt-export' };
  assert.deepStrictEqual(u.backTarget({ workspace: '/s/nt-export', origin, from: { id: 'board', left: '' } }), { kind: 'workspace', path: '/s/PROJ-12', opened: true });
  assert.deepStrictEqual(u.backTarget({ workspace: '/s/PROJ-13', origin, from: { id: 'board', left: '' } }), { kind: 'view', id: 'board' }, 'another workspace keeps its own way back');
  assert.strictEqual(u.backTarget({ workspace: '/s/PROJ-12', origin }), null);
  assert.strictEqual(u.popAction({ kind: 'workspace', path: '/s/PROJ-12', opened: true }, {}), '');
});

test('historyStep: the browser history follows a toggle by the Back button, so Back and Forward retrace it', () => {
  const cases = [
    ['to the workspace from a view entry: a new entry for the workspace', 'workspace', { view: 'board' }, 'from'],
    ['to the workspace from a workspace entry: nothing to add', 'workspace', null, ''],
    ['to the view from the workspace entry opened over it: step back onto the view entry', 'view', { from: 'board' }, 'back'],
    ['to the view from a plain workspace entry: a new entry for the view', 'view', null, 'view'],
    ['to the view while on its entry: nothing to add', 'view', { view: 'board' }, ''],
  ];
  for (const [name, to, state, want] of cases) assert.strictEqual(u.historyStep(to, state), want, name);
  // After a toggle the entry under the browser agrees with what shows, so popAction takes the next press.
  assert.strictEqual(u.popAction({ kind: 'view', id: 'board' }, { view: 'board' }), 'back');
  assert.strictEqual(u.popAction({ kind: 'workspace', path: '/w' }, { from: 'board' }), 'back');
});

test('lastWorkspace is the first workspace shown last that is still open, past the Dashboard', () => {
  for (const [recent, open, want] of [
    [['#dashboard', '/s/key-12', '/s/key-9'], ['/s/key-9', '/s/key-12'], '/s/key-12'],
    [['#dashboard', '/s/gone'], ['/s/key-9'], ''],
    [['/s/gone', '/s/key-9'], ['/s/key-9'], '/s/key-9'],
    [[], [], ''],
    [null, null, ''],
  ]) assert.strictEqual(u.lastWorkspace(recent, open), want, JSON.stringify(recent));
  assert.deepStrictEqual(u.backTarget({ tab: 'board', left: '/s/key-12' }), { kind: 'workspace', path: '/s/key-12' });
});
