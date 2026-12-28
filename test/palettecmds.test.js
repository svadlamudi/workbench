// Tests for the ⌘K palette's registry (web/palette.js: register, provide, dispose, what a command
// is as a row, the chord and its help rows) and its built-in commands (web/palettecmds.js: unique
// ids, a title, section and effect each, keys the app has, when each applies by origin, and that each
// calls what its tab, button or key calls), loaded with stubs of CB and the example profile
// (test/fixtures/profile.json; profile-off.json without a dev env). The palette's own files hold no
// confirm(, alert( or prompt(. The dialog and its keys are tested in headless Chrome
// (test/browser/palette.html). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const P = require('../web/profile.js');
const ON = JSON.parse(read('test', 'fixtures', 'profile.json'));
const OFF = JSON.parse(read('test', 'fixtures', 'profile-off.json'));

// The globals palette.js and palettecmds.js find in the page: app.js's CB, store and openHelp,
// theme.js's themes, the util modules.
const calls = [];
const call = name => (...args) => { calls.push([name, ...args]); };
globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, getElementById: () => null };
globalThis.paletteutil = require('../web/paletteutil.js');
globalThis.wbutil = require('../web/wbutil.js');
globalThis.wbprofile = P;
globalThis.dashutil = require('../web/dashutil.js');
globalThis.themes = require('../web/theme.js');
globalThis.actionutil = require('../web/editoractions.js');
const mem = new Map();
globalThis.store = { get: (k, d) => (mem.has(k) ? mem.get(k) : d), set: (k, v) => mem.set(k, v) };
globalThis.openHelp = call('openHelp');
globalThis.focusMain = call('focusMain');
const ui = { rpShown: true, rpMax: false, rpTab: 'terminal', planOffered: false, artifactsOffered: true, prsOffered: false, stacksOffered: false, stackGroup: '', theme: 'material-darker' };
const handlers = {};
const fire = ev => { for (const fn of handlers[ev] || []) fn(); };
globalThis.CB = {
  chords: [], help: [], on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); }, emit() {},
  ws: { showDashboard: call('ws.showDashboard'), active: () => null },
  dash: { setView: call('dash.setView'), visible: () => false, view: () => 'board' },
  views: { show: call('views.show') },
  rp: { show: call('rp.show'), hide: call('rp.hide'), visible: () => ui.rpShown, maximized: () => ui.rpMax, maximize: call('rp.maximize'), active: () => ui.rpTab, place: () => 'editor', ticket: () => '' },
  rpTabs: { plan: { offered: () => ui.planOffered }, artifacts: { offered: () => ui.artifactsOffered }, prs: { offered: () => ui.prsOffered }, stacks: { offered: () => ui.stacksOffered } },
  stacks: { offered: () => ui.stacksOffered, group: () => ui.stackGroup, split: call('stacks.split') },
  term: { open: call('term.open'), shown: () => null },
  agent: { open: call('agent.open') },
  theme: { current: () => ui.theme, set: call('theme.set') },
};
vm.runInThisContext(read('web', 'palette.js'), { filename: 'palette.js' });
vm.runInThisContext(read('web', 'palettecmds.js'), { filename: 'palettecmds.js' });
const pal = CB.palette;

// ctx is a palette's context: where it opened, as palette.js takes it.
const ctx = (origin, extra = {}) => ({ origin, mac: false, editor: null, terminal: null, place: origin === 'board' || origin === 'today' ? 'board' : 'editor', view: '', dashboard: false, workspace: null, ticket: '', opener: null, ...extra });
const BOARD = ctx('board', { dashboard: true, view: 'board' });
const EDITOR = ctx('editor', { ticket: 'PROJ-123', workspace: { path: '/home/you/code/spaces/PROJ-123', pid: 'proj-123', key: 'PROJ-123' } });
const applies = (id, c) => { const cmd = pal.commands().find(x => x.id === id); return !!cmd && (!cmd.when || !!cmd.when(c)); };

test.beforeEach(() => { calls.length = 0; P.set(ON); });
test.afterEach(() => P.reset());

test('register adds a command, the same id replaces it, dispose removes it, and one with no id or title is refused', () => {
  const n = pal.commands().length;
  const a = pal.register({ id: 'test.a', title: 'A', run: () => 1 });
  assert.strictEqual(pal.commands().length, n + 1);
  const b = pal.register({ id: 'test.a', title: 'A again', run: () => 2 });
  assert.strictEqual(pal.commands().length, n + 1, 'replaced');
  assert.strictEqual(pal.row('test.a', ctx('editor')).title, 'A again');
  a.dispose();
  assert.ok(pal.commands().some(c => c.id === 'test.a'), 'the replaced one\'s dispose leaves the new one');
  b.dispose();
  assert.strictEqual(pal.commands().length, n);
  const errors = [];
  const keep = console.error;
  console.error = (...args) => errors.push(args);
  try {
    assert.doesNotThrow(() => pal.register({ title: 'no id' }).dispose());
    assert.doesNotThrow(() => pal.register({ id: 'x' }).dispose());
    assert.doesNotThrow(() => pal.provide({ id: 'p', section: 'Places' }).dispose());
    pal.register({ id: 'test.bad', title: 'Bad', effect: 'delete' }).dispose();
    pal.register({ id: 'test.alt', title: 'Ticket', run() {}, alt: { title: 'Move', effect: 'write', run() {} } }).dispose();
  } finally { console.error = keep; }
  assert.strictEqual(errors.length, 5);
  assert.ok(!pal.commands().some(c => c.id === 'test.alt'), 'a command whose ⌘Enter writes is refused');
  assert.strictEqual(pal.commands().length, n);
});

test('provide adds a provider in order, the same id replaces it in place, dispose removes it', () => {
  const n = pal.providers().length;
  const rows = () => [];
  const a = pal.provide({ id: 'test.tickets', section: 'Tickets', scope: '#', rows });
  const b = pal.provide({ id: 'test.files', section: 'Files', scope: '/', rows });
  pal.provide({ id: 'test.tickets', section: 'Tickets', scope: '#', rows, wait: 400 });
  assert.deepStrictEqual(pal.providers().slice(n).map(p => [p.id, p.wait]), [['test.tickets', 400], ['test.files', undefined]]);
  a.dispose();
  b.dispose();
  assert.strictEqual(pal.providers().length, n + 1, 'the replaced one\'s dispose removes nothing');
  pal.providers().slice(n).forEach(p => pal.provide(p).dispose());
  assert.strictEqual(pal.providers().length, n);
});

test('a command as a row: its words in the context, its effect, its recent, its lift where it is wanted', () => {
  pal.register({ id: 'test.w', title: c => `Refresh ${c.origin}`, subtitle: 'Reads Jira and moves tickets', effect: 'write', writes: ['ledger', 'Jira'], origins: ['board'], keys: 'Mod+Shift+R', run() {} }).dispose;
  const r = pal.row('test.w', BOARD);
  assert.deepStrictEqual([r.id, r.title, r.effect, r.writes, r.recent, r.context, r.section, r.keys], ['cmd:test.w', 'Refresh board', 'write', ['ledger', 'Jira'], null, 150, 'Commands', 'Mod+Shift+R']);
  assert.strictEqual(pal.row('test.w', EDITOR).context, 0);
  pal.register({ id: 'test.w', title: 'Read', run() {} });
  assert.deepStrictEqual(pal.row('test.w', EDITOR).recent, { kind: 'command', ref: 'test.w' });
  assert.strictEqual(pal.row('test.w', EDITOR).effect, 'read');
  pal.commands().filter(c => c.id === 'test.w').forEach(c => pal.register(c).dispose());
});

test('the chord opens on Ctrl+K off the Mac (⌘K on it) and Ctrl+Shift+P, and its keys are in the shortcuts', () => {
  const k = (code, mods) => ({ code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });
  const chord = CB.chords.find(c => c.match(k('KeyK', pal.mac ? { metaKey: true } : { ctrlKey: true })));
  assert.ok(chord, 'a chord takes the key');
  assert.ok(chord.match(k('KeyP', pal.mac ? { metaKey: true, shiftKey: true } : { ctrlKey: true, shiftKey: true })));
  assert.ok(!chord.match(k('KeyK', {})) && !chord.match(k('KeyJ', { ctrlKey: true, metaKey: true })));
  const keys = CB.help.map(r => r[0]).join(' | ');
  assert.ok(keys.includes(pal.keyText('Mod+K')) && keys.includes(pal.keyText('Mod+Shift+P')), keys);
  assert.strictEqual(pal.keyText('Mod+K Mod+C'), pal.mac ? '⌘K ⌘C' : 'Ctrl+K Ctrl+C');
});

test('the built-in commands: unique ids, a title, a section and an effect each, keys the app has, dialogs ending in …', () => {
  const cmds = pal.commands();
  assert.ok(cmds.length >= 15, String(cmds.length));
  assert.strictEqual(new Set(cmds.map(c => c.id)).size, cmds.length);
  const app = fs.readdirSync(path.join(root, 'web')).filter(f => /\.(js|html)$/.test(f) && !/^palette/.test(f)).map(f => read('web', f)).join('\n');
  for (const c of cmds) {
    for (const origin of ['editor', 'board']) assert.ok(pal.row(c.id, ctx(origin)).title, c.id);
    assert.ok(['Commands', 'Places', undefined].includes(c.section), c.id);
    assert.ok([undefined, 'read', 'dialog', 'write'].includes(c.effect), c.id);
    if (c.effect === 'dialog') assert.match(pal.row(c.id, EDITOR).title, /…$/, c.id);
    if (c.effect === 'write') assert.ok(c.writes && c.writes.length && c.subtitle, c.id);
    if (c.keys) assert.ok(app.includes(`'${c.keys}`) || app.includes(`${c.keys} /`) || app.includes(`/ ${c.keys}`), `${c.id} shows ${c.keys}, which the app has`);
    assert.ok(typeof c.run === 'function' || typeof c.choices === 'function', c.id);
  }
  for (const f of fs.readdirSync(path.join(root, 'web')).filter(n => /^palette.*\.js$/.test(n))) {
    assert.doesNotMatch(read('web', f).replace(/^\s*\/\/.*$/gm, ''), /\b(?:confirm|alert|prompt)\(/, f);
  }
});

test('the palette lists Home once, Today as its keyword, and no Dashboard view twin of a top tab (D-30)', () => {
  const ids = pal.commands().map(c => c.id);
  assert.deepStrictEqual(['view.today', 'view.board', 'view.queue'].filter(id => ids.includes(id)), [], 'the top tabs are the places (place.tab.<id>)');
  const homes = pal.commands().filter(c => (typeof c.title === 'function' ? c.title() : c.title) === 'Home' || /^(tab|place\.tab|home)\.?home|^home\.show$/.test(c.id));
  assert.deepStrictEqual(homes.map(c => c.id), ['dash.show'], 'Home is listed once');
  assert.deepStrictEqual(['home', 'today'].map(k => homes[0].keywords.includes(k)), [true, true], 'typing Today finds Home: Today is no page of its own');
});

test('Board: Implementation and Board: Review switch the Board\'s mode, Review only with GitHub on', () => {
  let mode = 'implementation';
  CB.dash.boardMode = () => mode;
  CB.dash.setBoardMode = m => { calls.push(['dash.setBoardMode', m]); mode = m; };
  try {
    assert.ok(applies('board.mode.implementation', EDITOR) && applies('board.mode.review', BOARD));
    assert.deepStrictEqual(['implementation', 'review'].map(m => pal.row('board.mode.' + m, BOARD).title), ['Board: Implementation', 'Board: Review']);
    const review = pal.commands().find(c => c.id === 'board.mode.review');
    assert.strictEqual(review.here(BOARD), false, 'not the mode shown');
    review.run(EDITOR);
    assert.deepStrictEqual(calls, [['ws.showDashboard'], ['dash.setBoardMode', 'review']]);
    assert.strictEqual(review.here(BOARD), true);
    P.set(OFF);
    assert.ok(!applies('board.mode.review', BOARD) && !applies('board.mode.implementation', BOARD), 'no modes without GitHub');
  } finally {
    delete CB.dash.boardMode;
    delete CB.dash.setBoardMode;
  }
});

test('Add Slack PRs to the Review board… applies while the review board says the profile has it, and shows Add Slack PRs…', () => {
  let slack = true;
  CB.dash.setBoardMode = call('dash.setBoardMode');
  CB.reviewBoard = { addPRs: call('reviewBoard.addPRs'), addFromSlack: call('reviewBoard.addFromSlack'), slackOn: () => slack, refresh() {} };
  try {
    assert.ok(applies('reviewboard.addslack', BOARD) && applies('reviewboard.add', BOARD));
    assert.strictEqual(pal.row('reviewboard.addslack', BOARD).title, 'Add Slack PRs to the Review board…');
    pal.commands().find(c => c.id === 'reviewboard.addslack').run(BOARD);
    assert.deepStrictEqual(calls, [['reviewBoard.addFromSlack']]);
    slack = false;
    assert.ok(!applies('reviewboard.addslack', BOARD) && applies('reviewboard.add', BOARD), 'off without the profile\'s slack');
  } finally {
    delete CB.dash.setBoardMode;
    delete CB.reviewBoard;
  }
});

test('the sidebar views and the tools apply beside a workspace, each as its strip or key shows it', () => {
  assert.ok(applies('view.changes', EDITOR) && !applies('view.changes', BOARD));
  assert.ok(applies('tool.ticket', EDITOR) && !applies('tool.ticket', ctx('editor')), 'Ticket only for a workspace with one');
  assert.strictEqual(pal.row('tool.ticket', EDITOR).subtitle, 'PROJ-123: its details beside the code');
  assert.ok(!applies('tool.plan', EDITOR) && applies('tool.artifacts', EDITOR) && !applies('tool.prs', EDITOR), 'as each tool offers itself');
  assert.ok(applies('tool.terminal', BOARD) && applies('tool.agent', BOARD), 'the terminal and the agent beside the board too');
  assert.strictEqual(pal.row('tool.agent', BOARD).subtitle, 'Ask about the board');
  assert.ok(applies('panel.hide', EDITOR));
  ui.rpShown = false;
  assert.ok(!applies('panel.hide', EDITOR) && !applies('panel.maximize', EDITOR), 'no panel shown');
  ui.rpShown = true;
  ui.rpMax = true;
  assert.strictEqual(pal.row('panel.maximize', EDITOR).title, 'Restore pane');
  ui.rpMax = false;
  const run = id => pal.commands().find(c => c.id === id).run(EDITOR);
  run('view.changes');
  run('tool.terminal');
  run('tool.agent');
  run('panel.maximize');
  assert.deepStrictEqual(calls, [['views.show', 'changes', { focus: true }], ['term.open'], ['agent.open'], ['rp.maximize', true]]);
});

test('⌘K: one row a place (D-29, D-36): Help has the keyboard\'s words, no "Show the" or "Show Draft" twin', () => {
  CB.helpOverlay = { open: call('help.open') };
  const ids = pal.commands().map(c => c.id);
  assert.deepStrictEqual(['help.shortcuts', 'comments.show', 'qa.evidence'].filter(id => ids.includes(id)), []);
  const titles = pal.commands().map(c => (typeof c.title === 'function' ? c.title(EDITOR) : c.title));
  assert.deepStrictEqual(titles.filter(t => /^Show (the|Draft) /.test(t)), []);
  const help = pal.row('help.overlay', EDITOR);
  for (const [query, hit] of [['keyboard shortcuts', true], ['keyboard', true], ['keymap', true], ['help', true], ['colours', true], ['terminal', false]]) {
    assert.strictEqual(!!paletteutil.matchRow(query, help), hit, query);
  }
  assert.ok(applies('help.overlay', EDITOR) && 'editor' in pal.commands().find(c => c.id === 'help.overlay').suggest, 'Help is suggested where Keyboard Shortcuts was');
  pal.commands().find(c => c.id === 'help.overlay').run(EDITOR);
  assert.deepStrictEqual(calls, [['help.open']], 'Help opens on the section it showed last');
  delete CB.helpOverlay;
});

test('Workspaces: Work, Reviews and All pick the Tree\'s and the Grid\'s tab and show it; not with the Tabs', () => {
  const st = { nav: 'tree', scope: 'all', folded: true, grid: false };
  Object.assign(CB.ws, { nav: () => st.nav, scope: () => st.scope, setScope: v => { calls.push(['ws.setScope', v]); st.scope = v; } });
  CB.wsTree = { folded: () => st.folded, toggle: () => { calls.push(['wsTree.toggle']); st.folded = !st.folded; } };
  CB.overview = { show: () => { calls.push(['overview.show']); st.grid = true; }, view: () => (st.grid ? 'grid' : null) };
  CB.notify = { undo: () => Promise.resolve({ state: 'done' }) };
  try {
    assert.deepStrictEqual(['work', 'reviews', 'all'].map(x => pal.row('ws.scope.' + x, EDITOR).title), ['Workspaces: Work', 'Workspaces: Reviews', 'Workspaces: All']);
    const reviews = pal.commands().find(c => c.id === 'ws.scope.reviews');
    reviews.run(EDITOR);
    assert.deepStrictEqual(calls, [['ws.setScope', 'reviews'], ['wsTree.toggle']], 'the Tree unfolds on the tab');
    assert.strictEqual(reviews.here(EDITOR), true);
    calls.length = 0;
    st.nav = 'grid';
    pal.commands().find(c => c.id === 'ws.scope.work').run(EDITOR);
    assert.deepStrictEqual(calls, [['ws.setScope', 'work'], ['overview.show']], 'the Grid shows on the tab');
    st.nav = 'tabs';
    assert.ok(!applies('ws.scope.work', EDITOR) && !applies('ws.scope.all', BOARD), 'the strip has no tabs of these');
  } finally {
    for (const k of ['nav', 'scope', 'setScope']) delete CB.ws[k];
    delete CB.wsTree;
    delete CB.overview;
    delete CB.notify;
  }
});

test('Show only files with comments toggles the Changes view\'s Comments chip, while a changed file has comments', () => {
  const chip = { offered: false, on: false };
  CB.commentsFilter = { offered: () => chip.offered, on: () => chip.on, toggle: () => { calls.push(['commentsFilter.toggle']); chip.on = !chip.on; } };
  try {
    assert.ok(!applies('changes.comments', EDITOR), 'no file with comments');
    chip.offered = true;
    assert.ok(applies('changes.comments', EDITOR) && !applies('changes.comments', BOARD), 'beside a workspace, not over the Dashboard');
    assert.strictEqual(pal.row('changes.comments', EDITOR).title, 'Show only files with comments');
    const cmd = pal.commands().find(c => c.id === 'changes.comments');
    cmd.run(EDITOR);
    assert.strictEqual(pal.row('changes.comments', EDITOR).title, 'Show every changed file', 'on: it turns the chip off');
    cmd.run(EDITOR);
    assert.deepStrictEqual(calls, [['commentsFilter.toggle'], ['commentsFilter.toggle']]);
  } finally { delete CB.commentsFilter; }
});

test('the Stacks tool beside a workspace with a stack (Alt+5), and Split off stack… for the group shown', () => {
  assert.ok(!applies('tool.stacks', EDITOR) && !applies('stack.split', EDITOR), 'no stack');
  ui.stacksOffered = true;
  try {
    assert.ok(applies('tool.stacks', EDITOR) && !applies('tool.stacks', BOARD));
    assert.strictEqual(pal.row('tool.stacks', EDITOR).keys, 'Alt+5');
    assert.ok(!applies('stack.split', EDITOR), 'the ticket\'s own space shown: no group to split');
    ui.stackGroup = 'G4';
    assert.ok(applies('stack.split', EDITOR) && !applies('stack.split', BOARD));
    const split = pal.row('stack.split', EDITOR);
    assert.deepStrictEqual([split.title, split.effect, split.subtitle], ['Split off stack…', 'dialog', 'Move G4 into a workspace and ticket of its own']);
    pal.commands().find(c => c.id === 'stack.split').run(EDITOR);
    pal.commands().find(c => c.id === 'tool.stacks').run(EDITOR);
    assert.deepStrictEqual(calls, [['stacks.split'], ['rp.show', 'stacks', 'api']]);
  } finally { ui.stacksOffered = false; ui.stackGroup = ''; }
});

test('Break Up Changes… and Stacks are found where they could apply: greyed with the reason, never hidden (a3-33)', () => {
  assert.ok(!applies('stack.breakup', EDITOR), 'no Break Up on this page at all');
  const why = { text: '' };
  CB.breakup = { open: call('breakup.open'), offered: () => !why.text, whyNot: () => why.text };
  try {
    assert.ok(applies('stack.breakup', EDITOR) && !applies('stack.breakup', BOARD));
    assert.strictEqual(pal.row('stack.breakup', EDITOR).off, undefined, 'it applies: a live row');
    assert.ok(applies('tool.stacks', EDITOR), 'no stack yet, but one can be made here: Stacks is listed');
    assert.strictEqual(pal.row('tool.stacks', EDITOR).off, 'No stack yet: Break Up Changes… makes one');
    ui.stacksOffered = true;
    assert.strictEqual(pal.row('tool.stacks', EDITOR).off, undefined, 'a stack: a live row');
    ui.stacksOffered = false;
    why.text = 'A group is already split: break up the ticket\'s own space';
    assert.ok(applies('stack.breakup', EDITOR), 'still listed');
    assert.strictEqual(pal.row('stack.breakup', EDITOR).off, why.text);
    assert.ok(!applies('tool.stacks', EDITOR), 'nothing to make a stack of here: Stacks is not offered');
    why.text = 'KEY-1 already has PRs: a change is broken up before its first PR';
    assert.strictEqual(pal.row('stack.breakup', EDITOR).off, why.text, 'a ticket with PRs: greyed with why');
    assert.ok(!applies('tool.stacks', EDITOR), 'and no Stacks row: none can be made');
    assert.ok(pal.commands().find(c => c.id === 'stack.breakup').keywords.includes('break'));
  } finally { delete CB.breakup; ui.stacksOffered = false; }
});

test('Theme lists the themes as its choices, the current one checked, and sets the one picked', () => {
  const theme = pal.row('theme', EDITOR);
  assert.strictEqual(theme.subtitle, 'Material Darker');
  const choices = theme.choices(EDITOR);
  assert.deepStrictEqual(choices.map(c => [c.title, c.checked]), [['Material Darker', true], ['New UI Dark', false]]);
  choices[1].run();
  assert.deepStrictEqual(calls, [['theme.set', 'new-ui-dark']]);
});

test('the empty state suggests the origin\'s commands, and none of them writes', () => {
  for (const origin of ['editor', 'terminal', 'board', 'today']) {
    const sugg = pal.commands().filter(c => c.suggest && (Array.isArray(c.suggest) ? c.suggest.includes(origin) : origin in c.suggest));
    assert.ok(sugg.length >= 1, origin);
    assert.ok(sugg.every(c => !c.effect || c.effect === 'read'), origin);
  }
});

test('one command a pane and a top tab: the tools named as their pane heads name them, no "Pane:" or "Go to" twin', () => {
  const PANES = { comments: ['Comments', 'right'], terminal: ['Terminals', 'bottom'], artifacts: ['QA', 'right'], ticket: ['Ticket', 'right'], find: ['Find', 'left'], project: ['Project', 'left'] };
  CB.panes = { list: () => Object.keys(PANES), get: id => (PANES[id] ? { id, title: PANES[id][0], slot: PANES[id][1] } : null), active: () => '', show: call('panes.show') };
  CB.shell = { tabs: { list: () => [{ id: 'board', label: 'Board' }, { id: 'stats', label: 'Stats' }, { id: 'settings', label: 'Settings', hidden: true }], current: () => '', show: call('tabs.show') } };
  fire('ready');
  const ids = pal.commands().map(c => c.id);
  assert.deepStrictEqual(ids.filter(id => id.startsWith('pane.')), ['pane.comments', 'pane.find'], 'a pane with a command of its own gets no second one');
  assert.deepStrictEqual(ids.filter(id => /^(tab|place\.tab)\./.test(id)), ['place.tab.board', 'place.tab.stats'], 'a top tab once, hidden ones left out');
  assert.deepStrictEqual(['tool.artifacts', 'tool.terminal', 'pane.comments', 'pane.find'].map(id => pal.row(id, EDITOR).title), ['QA', 'Terminals', 'Comments', 'Find']);
  assert.deepStrictEqual(['pane.comments', 'pane.find'].map(id => pal.row(id, EDITOR).subtitle), ['In the right slot', 'In the left slot']);
  assert.deepStrictEqual(['draft', 'drafts', 'triage', 'round'].map(q => !!paletteutil.matchRow(q, pal.row('pane.comments', EDITOR))), [true, true, true, true], 'Comments takes Show Draft Comments\' words (D-29)');
  assert.deepStrictEqual(['evidence', 'captures', 'report'].map(q => !!paletteutil.matchRow(q, pal.row('tool.artifacts', EDITOR))), [true, true, true], 'QA takes Show the QA evidence\'s words');
  CB.dock = { slotOf: id => (id === 'comments' ? 'bottom' : 'left') };
  CB.rp.slots = { key: () => 'all' };
  assert.strictEqual(pal.row('pane.comments', EDITOR).subtitle, 'In the bottom slot', 'the slot it is docked in now');
  delete CB.dock;
  delete CB.rp.slots;
});

test('a Workspaces scope change says what now shows, with Undo; picking the one shown says nothing', () => {
  const st = { scope: 'all' }, said = [];
  Object.assign(CB.ws, { nav: () => 'grid', scope: () => st.scope, setScope: v => { st.scope = v; } });
  CB.overview = { show() {}, view: () => 'grid' };
  CB.notify = { undo: o => { said.push([o.text, 'Undo', o.undo]); return Promise.resolve({ state: 'done' }); } };
  try {
    pal.commands().find(c => c.id === 'ws.scope.reviews').run(EDITOR);
    assert.deepStrictEqual(said.map(x => x.slice(0, 2)), [['Showing review spaces only', 'Undo']]);
    said[0][2]();
    assert.strictEqual(st.scope, 'all', 'Undo puts the scope back');
    pal.commands().find(c => c.id === 'ws.scope.all').run(EDITOR);
    assert.strictEqual(said.length, 1, 'no change, no toast');
  } finally {
    for (const k of ['nav', 'scope', 'setScope']) delete CB.ws[k];
    delete CB.overview;
    delete CB.notify;
  }
});

test('Resume stopped sessions opens the restart\'s dialog again, from anywhere, while any of its sessions can resume (PLAN 4.7)', () => {
  globalThis.restartutil = require('../web/restartutil.js');
  const at = new Date(2026, 11, 27, 9, 12, 4).toISOString();
  let left = 0;
  assert.ok(!applies('restart.resume', BOARD) && !applies('restart.resume', EDITOR), 'no CB.restart: not there');
  CB.restart = { left: () => left, record: () => ({ at }), open: call('restart.open') };
  try {
    assert.ok(!applies('restart.resume', BOARD) && !applies('restart.resume', EDITOR), 'nothing left to resume: gone');
    left = 3;
    assert.ok(applies('restart.resume', BOARD) && applies('restart.resume', EDITOR));
    const row = pal.row('restart.resume', BOARD);
    assert.deepStrictEqual([row.title, row.subtitle, row.section, row.effect], ['Resume stopped sessions', 'The 3 agent sessions the restart at 09:12 ended', 'Commands', 'read']);
    left = 1;
    assert.strictEqual(pal.row('restart.resume', EDITOR).subtitle, 'The agent session the restart at 09:12 ended');
    calls.length = 0;
    pal.commands().find(c => c.id === 'restart.resume').run(EDITOR);
    assert.deepStrictEqual(calls, [['restart.open']]);
  } finally { delete CB.restart; }
});
