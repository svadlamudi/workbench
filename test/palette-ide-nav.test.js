// Tests for the ⌘K palette's IDE and its places (web/palette-ide-nav.js), loaded with palette.js and
// palettecmds.js on stubs of CB and of app.js's functions and the example profile
// (test/fixtures/profile.json): the commands of the editor, its files, the changes and the review,
// the workspace's tools, its terminals and the workspaces, each with an id of its own, an effect, a
// write saying what it writes, keys the app has, when it applies and what it calls; the editor's
// actions with their keys, in the > scope a section of their own, every one with nothing typed, F1
// in an editor opening it there; the files as GET /api/find answers them, path:line, name:line and
// :line, the recent files and their actions; a line; the file's outline as File Structure listed it
// and the workspace's symbols; the lines of the files that hold the words; the workspaces and the
// terminals with their actions and recents. Their keys and flows in a browser are test/browser/paletteide.html's. Run
// with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const P = require('../web/profile.js');
P.set(JSON.parse(read('test', 'fixtures', 'profile.json')));

// calls records what the stubs were asked to do, as [name, ...args]
const calls = [];
const call = name => (...args) => { calls.push([name, ...args]); };
const named = name => calls.filter(c => c[0] === name);
// actionutil first: editoractions.js runs its page's part only where there is a document
globalThis.actionutil = require('../web/editoractions.js');
globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, getElementById: () => null, activeElement: null };
globalThis.paletteutil = require('../web/paletteutil.js');
globalThis.wbprofile = P;
globalThis.dashutil = require('../web/dashutil.js');
globalThis.wbutil = require('../web/wbutil.js');
globalThis.askspaceutil = require('../web/askspaceutil.js');
globalThis.reviewutil = require('../web/reviewutil.js').reviewutil;
globalThis.themes = require('../web/theme.js');
globalThis.apputil = require('../web/apputil.js');
const mem = new Map();
globalThis.store = { get: (k, d) => (mem.has(k) ? mem.get(k) : d), set: (k, v) => mem.set(k, v) };

// The world: acme's api project open, PROJ-123's workspace a tab, a PR space and a main space, a task
// space, the api project's files and the sessions tmux runs.
const HOME = '/home/you/code';
const API = { id: 'api', name: 'api', path: HOME + '/api' };
const WEB = { id: 'web', name: 'web', path: HOME + '/web' };
const SPACE = { id: 'proj-123', name: 'PROJ-123', path: HOME + '/spaces/PROJ-123' };
const PR = { id: 'acme-api-12', name: 'acme-api-12', path: HOME + '/spaces/ask/acme-api-12' };
const MAIN = { id: 'main', name: 'main', path: HOME + '/spaces/ask/main' };
const TASK = { id: 'tidy', name: 'tidy-logs', path: HOME + '/spaces/tasks/tidy-logs' };
const ASKS = { [PR.path]: { kind: 'pr', path: PR.path, url: 'https://github.com/acme/api/pull/12', title: 'Retry the upload' }, [MAIN.path]: { kind: 'main', path: MAIN.path, trees: [{ name: 'api' }, { name: 'web' }] } };
const DASH = { tickets: [{ key: 'PROJ-123', title: 'Retry the upload worker', status: 'In Progress', space: { path: SPACE.path } }], sessions: [], spaces: [] };
const files = new Map();
const fileState = (p, extra = {}) => ({ path: p, pid: 'api', language: 'go', model: { getVersionId: () => 3, getLineCount: () => 120 }, dirty: () => false, save: call('f.save'), ...extra });
const ui = { tabs: [], active: null, dash: false, activePath: HOME + '/api/worker/retry.go', groups: 1, dirty: [], queued: false, pull: true, offered: true, sessions: [], found: [], wsyms: [], grep: null };

// the editor in front, standing in for Monaco's: its actions as getSupportedActions lists them
const ACTIONS = [
  ['editor.action.addCommentLine', 'Add Line Comment'], ['editor.foldAll', 'Fold All'], ['editor.action.formatDocument', 'Format Document'],
  ['cb.findUsages', 'Find usages'], ['cb.save', 'Save file'], ['cb.closeTab', 'Close tab'], ['cb.sendToClaude', 'Send to Claude Code'],
  ['cb.reviewComment', 'Add review comment…'], ['editor.action.gotoLine', 'Go to line/Column...'], ['cb.nextChange', 'Next change'],
  ['editor.action.quickCommand', 'Command Palette'],
];
const ED = {
  focus: call('ed.focus'),
  // Monaco names the actions an editor was given after that editor, as its getSupportedActions does
  getSupportedActions: () => ACTIONS.map(([id, label]) => ({ id: id.startsWith('cb.') ? 'vs.editor.ICodeEditor:1:' + id : id, label, alias: label })),
  getAction: id => ({ run: () => { calls.push(['ed.run', id]); return Promise.resolve(); } }),
  trigger: call('ed.trigger'),
};

globalThis.S = { projects: [API, WEB, SPACE, PR, MAIN, TASK], pid: 'api', recent: [HOME + '/api/worker/retry.go', HOME + '/api/main.go', HOME + '/api/upload/handler.go'], changes: { files: [{ path: 'x' }] }, chgFilter: 'all' };
globalThis.api = (route, params, opts) => {
  calls.push(['api', route, params]);
  if (route === 'find') return Promise.resolve(ui.found);
  if (route === 'wsymbols') return Promise.resolve(ui.wsyms);
  if (route === 'findinfiles') return Promise.resolve(ui.grep);
  if (route === 'sessions') return Promise.resolve(ui.sessions);
  return Promise.reject(new Error('no route ' + route));
};
for (const name of ['goChange', 'goFileChange', 'toggleReviewed', 'toggleFileReviewed', 'setChangeFilter', 'toggleOldCode', 'addProjectDialog', 'revealEditor', 'toast']) globalThis[name] = call(name);
globalThis.openFile = (p, opts) => { calls.push(['openFile', p, opts]); return Promise.resolve({}); };
globalThis.locateInTree = () => { calls.push(['locateInTree']); return Promise.resolve(); };
globalThis.openHelp = call('openHelp');
globalThis.focusMain = call('focusMain');
globalThis.history = { back: call('history.back'), forward: call('history.forward') };

globalThis.CB = {
  chords: [], help: [], on() {}, emit() {},
  ws: {
    active: () => (ui.active ? { path: ui.active, pid: null, key: null } : null), list: () => ui.tabs, open: call('ws.open'), close: call('ws.close'), showDashboard: call('ws.showDashboard'), showHome: call('ws.showHome'),
    isAsk: p => !!ASKS[p], askSpace: p => ASKS[p] || null, isTask: p => p === TASK.path, taskTitle: p => (p === TASK.path ? 'Tidy the worker logs' : ''),
  },
  dash: { data: () => DASH, visible: () => ui.dash, view: () => 'board', setView: call('dash.setView'), cleanable: p => (p === SPACE.path ? 'PROJ-123' : ''), cleanWorkspace: call('dash.cleanWorkspace') },
  groups: {
    activeEditor: () => ED, activePath: () => ui.activePath, closeActive: call('groups.closeActive'), reopenClosed: call('groups.reopenClosed'),
    split: (...a) => { calls.push(['groups.split', ...a]); return Promise.resolve({ id: 2 }); }, focus: call('groups.focus'), list: () => Array.from({ length: ui.groups }, (_, i) => ({ id: i })),
  },
  editor: { fileOf: ed => (ed === ED ? files.get(ui.activePath) || null : null), focused: () => null, keyScope: () => '' },
  files: { peek: p => files.get(p), dirty: () => ui.dirty, saveAll: call('files.saveAll') },
  actions: {
    list: () => [{ id: 'cb.findUsages', label: 'Find usages', kbd: 'Ctrl+G' }, { id: 'cb.sendToClaude', label: 'Send to Claude Code', kbd: 'Ctrl+Alt+K' }],
    run: call('actions.run'), copyText: call('copyText'),
    copyPathItems: p => [{ label: 'Absolute path', action: () => calls.push(['copied', p]) }, '-', { label: 'GitHub link', disabled: true, title: 'No GitHub remote', action: () => calls.push(['github', p]) }],
    openInItems: () => [{ label: 'GoLand', action: call('goland') }],
    gopls: (f, ep) => Promise.resolve(ep === 'symbols' ? [{ name: 'Retry', kind: 12, line: 40, char: 5, detail: 'func(ctx)' }] : []),
  },
  term: { show: call('term.show'), newSession: call('term.newSession'), kill: call('term.kill'), clear: call('term.clear'), open: call('term.open'), shown: () => null, resume: call('term.resume'), restart: call('term.restart') },
  rp: { show: call('rp.show'), hide: call('rp.hide'), place: () => (ui.dash ? 'board' : 'editor'), ticket: () => '', visible: () => true, active: () => 'terminal', maximized: () => false, maximize: call('rp.maximize') },
  rpTabs: { plan: { offered: () => ui.offered }, artifacts: { offered: () => ui.offered }, prs: { offered: () => ui.offered } },
  views: { show: call('views.show') },
  agent: { open: call('agent.open') },
  theme: { current: () => 'material-darker', set: call('theme.set') },
  reviewMode: { start: call('reviewMode.start'), submit: call('reviewMode.submit'), sendNow: call('reviewMode.sendNow') },
  reviews: { available: () => true, state: () => (ui.queued ? { rounds: [{ n: 1, queuedAt: '2026-10-29T10:00:00Z' }] } : { rounds: [] }), editorTarget: () => ({ start: 1 }) },
  pullMain: { applies: p => ui.pull && p === SPACE.path, open: call('pullMain.open') },
  askSpace: { openPR: call('askSpace.openPR'), openMain: call('askSpace.openMain'), cleanUp: call('askSpace.cleanUp'), openReview: call('askSpace.openReview'), runReviewer: call('askSpace.runReviewer') },
  walk: { generate: call('walk.generate') },
  prs: { feedback: call('prs.feedback'), next: call('prs.next'), prev: call('prs.prev') },
  find: { open: call('find.open') },
};
vm.runInThisContext(read('web', 'palette.js'), { filename: 'palette.js' });
const pal = CB.palette;
// MINE are the ids palette-ide-nav.js registers
const MINE = [];
const registerAny = pal.register;
pal.register = def => { MINE.push(def.id); return registerAny(def); };
vm.runInThisContext(read('web', 'palette-ide-nav.js'), { filename: 'palette-ide-nav.js' });
pal.register = registerAny;
vm.runInThisContext(read('web', 'palettecmds.js'), { filename: 'palettecmds.js' });
pal.open = call('palette.open');

// ctx is a palette's context, as palette.js takes it as ⌘K is pressed
const ctx = (origin, extra = {}) => ({ origin, mac: false, editor: null, terminal: null, place: origin === 'board' ? 'board' : 'editor', view: '', dashboard: origin === 'board', workspace: ui.active ? { path: ui.active } : null, ticket: '', opener: null, ...extra });
const cmd = id => pal.commands().find(c => c.id === id);
const applies = (id, c) => { const x = cmd(id); return !!x && (!x.when || !!x.when(c)); };
const provider = id => pal.providers().find(p => p.id === id);
const parse = q => paletteutil.parse(q);
// rows asks a provider as the palette does: its text, the context, a signal, the parsed query
const rows = (id, q, c, signal = new AbortController().signal) => { const p = parse(q); return provider(id).rows(p.text, c, signal, p); };

files.set(HOME + '/api/worker/retry.go', fileState(HOME + '/api/worker/retry.go', { symbols: { version: 3, list: [{ name: 'Retry', kind: 12, line: 40, char: 5, detail: 'func(ctx)' }, { name: 'backoff', kind: 13, line: 12, char: 6 }] } }));
test.beforeEach(() => {
  calls.length = 0;
  Object.assign(ui, { tabs: [{ path: SPACE.path, pid: 'proj-123', key: 'PROJ-123', name: 'PROJ-123', state: 'open' }, { path: API.path, pid: 'api', key: null, name: 'api', state: 'open' }], active: API.path, activePath: HOME + '/api/worker/retry.go', dash: false, groups: 1, dirty: [], queued: false, pull: true, offered: true, found: [], wsyms: [], grep: null });
});

test('the commands: an id of their own beside the built-in ones, a title, an effect, a write saying what it writes, keys the app has', () => {
  const ids = MINE;
  assert.ok(ids.length >= 40, String(ids.length));
  assert.strictEqual(new Set(pal.commands().map(c => c.id)).size, pal.commands().length, 'no id twice among every command');
  const app = fs.readdirSync(path.join(root, 'web')).filter(f => /\.(js|html)$/.test(f) && !/^palette/.test(f)).map(f => read('web', f)).join('\n');
  const known = k => !k || /^Mod\+K /.test(k) || app.includes(`'${k}`) || app.includes(`${k} /`) || app.includes(`/ ${k}`);
  const TERM = ctx('terminal', { terminal: 'api-sh' });
  for (const id of ids) {
    const c = cmd(id);
    for (const where of [ctx('editor', { editor: ED }), ctx('workspace'), TERM]) {
      const r = pal.row(id, where);
      assert.ok(r.title, id);
      assert.ok(known(r.keys), `${id} shows ${r.keys}, a key the app has`);
      if (c.effect === 'dialog') assert.match(r.title, /…$/, id);
      if (c.effect === 'write') assert.ok(r.writes.length && r.subtitle, `${id} says what it writes`);
    }
    assert.ok([undefined, 'read', 'dialog', 'write'].includes(c.effect), id);
    assert.ok(typeof c.run === 'function' || typeof c.choices === 'function', id);
  }
  assert.deepStrictEqual(ids.filter(id => cmd(id).effect === 'write').sort(), ['review.sendNow', 'term.clear', 'term.kill']);
});

test('the editor and file commands apply beside a workspace with a file in front, and call what their keys call', () => {
  const EDITOR = ctx('editor', { editor: ED }), TREE = ctx('workspace'), BOARD = ctx('board');
  for (const id of ['file.goto', 'file.structure', 'file.gotoLine', 'file.findInFiles', 'file.save', 'editor.closeTab', 'editor.splitRight', 'editor.locate']) {
    assert.ok(applies(id, EDITOR) && applies(id, TREE), id);
    assert.ok(!applies(id, BOARD), `${id} not over the Board`);
  }
  assert.ok(!applies('editor.nextGroup', EDITOR), 'one group: no next one');
  ui.groups = 2;
  assert.ok(applies('editor.nextGroup', EDITOR));
  assert.ok(!applies('file.saveAll', EDITOR), 'nothing unsaved');
  ui.dirty = [{}, {}];
  assert.strictEqual(pal.row('file.saveAll', EDITOR).subtitle, '2 files with unsaved changes');
  assert.ok(!cmd('editor.commandPalette') && !cmd('file.searchEverywhere'), 'the palette is the command palette and Search Everywhere itself');
  assert.deepStrictEqual(['file.goto', 'file.recent', 'file.gotoSymbol', 'file.structure'].map(id => pal.row(id, EDITOR).keys), ['Ctrl+P', 'Ctrl+E', 'Mod+Shift+N', 'Mod+F12']);
  const run = (id, c = EDITOR) => cmd(id).run(c);
  run('file.goto'); run('file.recent'); run('file.structure'); run('file.gotoLine'); run('file.gotoSymbol'); run('file.searchText'); run('file.findInFiles'); run('file.findInFiles', ctx('workspace', { place: 'editor' }));
  run('file.save'); run('editor.closeTab'); run('editor.splitRight'); run('editor.splitDown'); run('editor.nextGroup'); run('editor.locate'); run('nav.back');
  assert.deepStrictEqual(calls.filter(c => !['ed.focus'].includes(c[0])), [
    ['palette.open', { scope: '/' }], ['palette.open', { scope: '/' }], ['palette.open', { scope: '@' }], ['palette.open', { scope: ':' }], ['palette.open', { scope: '@' }], ['palette.open', { scope: '%' }],
    ['actions.run', 'cb.findInFiles', ED], ['actions.run', 'cb.findInFiles', ED], ['f.save'], ['groups.closeActive'],
    ['groups.split', null, 'right'], ['groups.split', null, 'down'], ['groups.focus', 'next'], ['locateInTree'], ['history.back'],
  ]);
});

test('F1 in an editor opens the palette on its commands; elsewhere, with a modifier, over a dialog or in the Compare dialog it is not the palette\'s', () => {
  const scope = CB.editor.keyScope, query = document.querySelector;
  CB.editor.keyScope = t => (t.name === 'editor' || t.name === 'compare' ? 'edit' : t.name === 'readonly' ? 'read' : '');
  try {
    // an element of that name: the Compare dialog's editor lies inside .cb-compare
    const el = name => ({ name, closest: sel => (name === 'compare' && sel === '.cb-compare' ? {} : null) });
    const f1 = (target, mods = {}) => ({ key: 'F1', code: 'F1', target: el(target), ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
    const chord = CB.chords.find(c => c.match(f1('editor')));
    assert.ok(chord, 'a chord takes F1 in an editor');
    assert.ok(chord.match(f1('readonly')), 'a read-only one too');
    for (const e of [f1('tree'), f1('editor', { altKey: true }), f1('editor', { shiftKey: true }), f1('editor', { metaKey: true })]) assert.ok(!CB.chords.some(c => c.match(e)), JSON.stringify(e));
    assert.ok(!CB.chords.some(c => c.match(f1('compare'))), 'the Compare dialog keeps F1 for Monaco\'s own list, over it');
    document.querySelector = sel => (sel === '.modal' ? {} : null);
    assert.ok(!chord.match(f1('editor')), 'not over a dialog');
    document.querySelector = query;
    chord.run(f1('editor'));
    assert.deepStrictEqual(calls, [['palette.open', { scope: '>' }]]);
  } finally {
    CB.editor.keyScope = scope;
    document.querySelector = query;
  }
});

test('the changes and the review loop: keys in an editor and outside it, each calling its key\'s function', () => {
  const EDITOR = ctx('editor', { editor: ED }), TREE = ctx('workspace');
  assert.strictEqual(pal.row('changes.reviewed', EDITOR).keys, 'Alt+X');
  assert.strictEqual(pal.row('changes.reviewed', TREE).keys, 'X');
  assert.strictEqual(pal.row('changes.unreviewedOnly', TREE).title, 'Step through unreviewed changes only');
  for (const id of ['changes.next', 'changes.prev', 'changes.nextInFile', 'changes.prevInFile', 'changes.reviewed', 'changes.fileReviewed', 'changes.unreviewedOnly', 'changes.oldCode']) cmd(id).run(TREE);
  assert.deepStrictEqual(calls, [['goChange', 1], ['goChange', -1], ['goFileChange', 1], ['goFileChange', -1], ['toggleReviewed'], ['toggleFileReviewed'], ['setChangeFilter', 'pending'], ['toggleOldCode']]);
  const S0 = S.changes;
  S.changes = { files: [] };
  assert.ok(!applies('changes.next', TREE), 'no change, no Next Change');
  S.changes = S0;
  calls.length = 0;
  ui.active = SPACE.path;
  const SP = ctx('workspace');
  assert.ok(applies('review.start', SP) && applies('review.submit', SP) && applies('workspace.pullMain', SP));
  assert.ok(!applies('review.sendNow', SP), 'no round queued');
  ui.queued = true;
  assert.ok(applies('review.sendNow', SP));
  assert.deepStrictEqual(pal.row('review.sendNow', SP).writes, ['terminal']);
  ui.active = API.path;
  assert.ok(!applies('workspace.pullMain', ctx('workspace')), 'Pull in latest main only where it applies');
  ui.active = SPACE.path;
  for (const id of ['review.start', 'review.submit', 'review.sendNow', 'workspace.pullMain']) cmd(id).run(SP);
  assert.deepStrictEqual(calls, [['reviewMode.start', SPACE.path], ['reviewMode.submit', SPACE.path], ['reviewMode.sendNow', SPACE.path], ['pullMain.open', SPACE.path]]);
});

test('Clean up this ticket… is a dialog in a ticket\'s own workspace alone, opening its ticket\'s Clean up from there', () => {
  ui.active = SPACE.path;
  const SP = ctx('workspace');
  assert.ok(applies('workspace.cleanUp', SP));
  const row = pal.row('workspace.cleanUp', SP);
  assert.deepStrictEqual([row.title, row.effect], ['Clean up this ticket…', 'dialog']);
  cmd('workspace.cleanUp').run(SP);
  assert.deepStrictEqual(calls, [['dash.cleanWorkspace', SPACE.path]]);
  for (const p of [API.path, PR.path, TASK.path]) {
    ui.active = p;
    assert.ok(!applies('workspace.cleanUp', ctx('workspace')), p);
  }
  ui.active = SPACE.path;
  ui.dash = true;
  assert.ok(!applies('workspace.cleanUp', ctx('board')), 'not over the Dashboard');
  ui.dash = false;
});

test('the terminals\' commands: new ones in the workspace, Clear History and Kill writes on the one shown, Kill held 5 s', () => {
  const TERM = ctx('terminal', { terminal: 'api-sh' }), BOARD = ctx('board');
  assert.ok(applies('term.new.shell', BOARD), 'a new terminal beside the Board too');
  assert.deepStrictEqual(['shell', 'claude', 'codex'].map(k => cmd('term.new.' + k).title), ['New shell terminal', 'New Claude terminal', 'New Codex terminal'],
    'in sentence case: shell is no name, Claude and Codex are (Z4-10)');
  ui.active = null;
  assert.ok(!applies('term.new.shell', ctx('board')), 'not without a workspace');
  ui.active = API.path;
  assert.ok(!applies('term.clear', ctx('workspace')) && applies('term.clear', TERM));
  const clear = pal.row('term.clear', TERM);
  assert.deepStrictEqual([clear.effect, clear.writes, clear.recent, clear.keys], ['write', ['terminal'], null, 'Ctrl+L'], 'Ctrl+L in the terminal, on the Mac too');
  assert.strictEqual(pal.row('term.kill', TERM).title, 'Kill api-sh');
  cmd('term.new.claude').run(TERM);
  cmd('term.clear').run(TERM);
  cmd('term.kill').run(TERM);
  assert.deepStrictEqual(calls, [['term.newSession', 'claude'], ['term.clear', 'api-sh'], ['term.kill', 'api-sh']]);
});

test('the workspaces\' commands: Open workspace lists the projects without a tab; the tabs cycle with the Dashboard\'s', () => {
  const W = ctx('workspace');
  const choices = cmd('ws.open').choices(W);
  assert.deepStrictEqual(choices.map(c => c.title), ['acme-api-12', 'main', 'tidy-logs', 'web']);
  choices[3].run();
  cmd('ws.next').run(W);
  cmd('ws.prev').run(W);
  cmd('ws.next').run(ctx('board'));
  cmd('ws.close').run(W);
  assert.deepStrictEqual(calls, [['ws.open', WEB.path], ['ws.showHome'], ['ws.open', SPACE.path], ['ws.open', SPACE.path], ['ws.close', API.path]]);
  assert.ok(!applies('ws.cleanUp', W), 'Clean up space… only in an ask space');
  ui.active = PR.path;
  assert.ok(applies('ws.cleanUp', ctx('workspace')));
});

test('a ticket\'s stack: a row per group, back to the ticket\'s space, Next and Previous stack, the tabs cycling from the space\'s', () => {
  const STACK = HOME + '/spaces/PROJ-123-stack';
  const groups = [{ id: 'G2', key: 'PROJ-123', path: STACK + '/G2', pid: 'g2', name: 'token-cache', branch: 'me/PROJ-123-token-cache' }, { id: 'G10', key: 'PROJ-123', path: STACK + '/G10', pid: 'g10', name: '', branch: '' }];
  Object.assign(CB.ws, { stacks: p => (p === SPACE.path ? groups : []), setStack: call('ws.setStack'), stepStack: call('ws.stepStack') });
  globalThis.stackutil = require('../web/stackutil.js');
  try {
    const onSpace = ctx('workspace', { workspace: { path: SPACE.path, pid: 'proj-123', key: 'PROJ-123' } });
    const onGroup = ctx('workspace', { workspace: { path: STACK + '/G2', pid: 'g2', key: 'PROJ-123', stack: { key: 'PROJ-123', parent: SPACE.path, parentPid: 'proj-123', group: 'G2' } } });
    assert.deepStrictEqual(rows('stacks', '>', onSpace).map(r => [r.title, !!r.checked]), [['Switch stack: G2 token-cache', false], ['Switch stack: G10', false]]);
    const there = rows('stacks', '>', onGroup);
    assert.deepStrictEqual(there.map(r => [r.title, !!r.checked]), [['Switch stack: PROJ-123 (ticket)', false], ['Switch stack: G2 token-cache', true], ['Switch stack: G10', false]]);
    assert.match(there[1].subtitle, /^Shown now · me\/PROJ-123-token-cache · /);
    const p = provider('stacks');
    assert.deepStrictEqual([p.section, p.ranked], ['Stack', true], 'in a section of its own, in the stack\'s order');
    assert.deepStrictEqual(rows('stacks', '>g10', onGroup).map(r => r.id), ['stack:G10'], 'the words typed narrow them');
    const recents = { 'stack:G10': { s: 9, at: Date.now() } }, cands = there.map((row, i) => ({ row: { ...row, section: 'Stack' }, order: 1, ranked: true, i }));
    const listed = paletteutil.sections(paletteutil.rank(cands, '', { recents, now: Date.now() }), { scope: '>' })[0].rows.map(r => r.row.id);
    assert.deepStrictEqual(listed, ['stack:', 'stack:G2', 'stack:G10'], 'a group picked often stays in its place');
    there[0].run();
    there[2].run();
    for (const c of [ctx('workspace', { workspace: { path: API.path } }), ctx('board', { workspace: { path: SPACE.path } })]) {
      assert.deepStrictEqual(rows('stacks', '>', c), [], 'a workspace without a stack, and the Board over one');
      assert.ok(!applies('stack.next', c) && !applies('stack.prev', c));
    }
    assert.ok(applies('stack.next', onGroup) && applies('stack.prev', onSpace));
    assert.deepStrictEqual([cmd('stack.next').keys, cmd('stack.prev').keys], ['Alt+Shift+]', 'Alt+Shift+[']);
    assert.strictEqual(pal.row('stack.next', onSpace).subtitle, 'PROJ-123\'s space and its 2 stack groups, in turn');
    cmd('stack.next').run(onGroup);
    cmd('stack.prev').run(onGroup);
    ui.tabs = [{ path: API.path }, { path: SPACE.path }, { path: WEB.path }];
    cmd('ws.next').run(onGroup);
    cmd('ws.close').run(onGroup);
    assert.deepStrictEqual(calls, [['ws.setStack', '', SPACE.path], ['ws.setStack', 'G10', SPACE.path], ['ws.stepStack', 1], ['ws.stepStack', -1], ['ws.open', WEB.path], ['ws.close', STACK + '/G2']]);
  } finally {
    for (const k of ['stacks', 'setStack', 'stepStack']) delete CB.ws[k];
    delete globalThis.stackutil;
  }
});

test('over the Dashboard, the commands of the workspace hidden under it do not apply', () => {
  ui.active = SPACE.path;
  ui.dash = true;
  for (const id of ['workspace.pullMain', 'ws.close', 'review.start', 'review.submit', 'walk.generate']) assert.ok(!applies(id, ctx('board')), id);
  ui.active = PR.path;
  assert.ok(!applies('ws.cleanUp', ctx('board')), 'ws.cleanUp');
  ui.dash = false;
  assert.ok(applies('ws.cleanUp', ctx('workspace')) && applies('ws.close', ctx('workspace')), 'beside it they do');
  ui.active = SPACE.path;
  assert.ok(applies('workspace.pullMain', ctx('workspace')));
});

test('a review space\'s commands: Open review workspace… anywhere while GitHub is on, Run Reviewer beside a review space', () => {
  const REVIEW = HOME + '/spaces/review-abc-12';
  ASKS[REVIEW] = { kind: 'review', path: REVIEW, key: 'ABC-12', prs: [{ url: 'https://github.com/acme/api/pull/175', dir: 'api-175' }] };
  try {
    assert.ok(applies('ws.openReview', ctx('board')) && applies('ws.openReview', ctx('workspace')));
    ui.active = PR.path;
    assert.ok(!applies('ws.runReviewer', ctx('workspace')), 'not in a PR space');
    ui.active = REVIEW;
    assert.ok(applies('ws.runReviewer', ctx('workspace')) && !applies('ws.runReviewer', ctx('board')), 'beside the review space, not over the Board');
    assert.match(pal.row('ws.runReviewer', ctx('workspace')).subtitle, /^Claude reviews ABC-12's PRs in a terminal at the space's root \(the built-in reviewer prompt\)$/);
    cmd('ws.openReview').run(ctx('workspace'));
    cmd('ws.runReviewer').run(ctx('workspace'));
    assert.deepStrictEqual(calls, [['askSpace.openReview'], ['askSpace.runReviewer', REVIEW]]);
  } finally {
    delete ASKS[REVIEW];
  }
});

test('Find in files: “…”, beside a workspace, a fallback of the Ask section that opens Find in Files on the words typed', () => {
  const p = provider('find');
  assert.deepStrictEqual([p.section, p.fallback, p.scope], ['Ask', true, undefined], 'in the All scope only');
  const [r] = rows('find', 'retry count', ctx('workspace'));
  assert.deepStrictEqual([r.id, r.title, r.keys, r.verb, r.effect || 'read'], ['find:text', 'Find in files: “retry count”', 'Mod+Shift+F', 'Find', 'read']);
  r.run();
  assert.deepStrictEqual(calls, [['find.open', { query: 'retry count' }]]);
  assert.deepStrictEqual(rows('find', 'retry', ctx('board')), [], 'not over the Board');
  assert.deepStrictEqual(rows('find', '', ctx('workspace')), [], 'nothing typed');
});

test('the workspaces are made once per opening of the palette and the Board\'s data, not on every keystroke', () => {
  const W = ctx('workspace');
  const looked = dashutil.workspaceTicket;
  let n = 0;
  dashutil.workspaceTicket = (...a) => { n++; return looked(...a); };
  try {
    const first = rows('workspaces', 'p', W);
    const made = n;
    assert.ok(made >= S.projects.length, String(made));
    for (const q of ['pr', 'pro', 'proj']) assert.strictEqual(rows('workspaces', q, W), first, q);
    assert.strictEqual(n, made, 'no workspace\'s ticket looked up again');
    rows('workspaces', 'p', ctx('workspace'));
    assert.strictEqual(n, 2 * made, 'the next opening reads them again');
  } finally { dashutil.workspaceTicket = looked; }
});

test('the editor\'s actions: as F1 lists them, with Workbench\'s keys and Monaco\'s chords, those a command stands for left out', () => {
  const EDITOR = ctx('editor', { editor: ED });
  const got = rows('editor', 'a', EDITOR);
  const ids = got.map(r => r.id);
  for (const id of ['cb.save', 'cb.closeTab', 'editor.action.gotoLine', 'cb.nextChange']) assert.ok(!ids.includes('ed:' + id), `${id} is a command's`);
  assert.ok(!ids.includes('ed:editor.action.quickCommand'), 'Monaco\'s own Command Palette is the > scope itself');
  const by = id => got.find(r => r.id === 'ed:' + id);
  assert.ok(got.every(r => !r.section), 'in the All scope, among the commands');
  assert.deepStrictEqual(rows('editor', '>', EDITOR), [], 'none with nothing typed: the > scope opens on Workbench\'s commands');
  const listed = rows('editor', '>a', EDITOR);
  assert.deepStrictEqual(listed.map(r => r.id), ids, 'the > scope offers every one to what is typed');
  assert.ok(listed.every(r => r.section === 'Editor'), 'in a section of their own there, after the commands');
  assert.deepStrictEqual(rows('editor', '', EDITOR), [], 'never in the empty state');
  assert.strictEqual(by('editor.action.addCommentLine').keys, 'Mod+K Mod+C');
  assert.strictEqual(by('editor.foldAll').keys, 'Mod+K Mod+0');
  assert.strictEqual(by('cb.findUsages').keys, 'Ctrl+G');
  assert.strictEqual(by('editor.action.formatDocument').keys, '');
  const send = by('cb.sendToClaude');
  assert.deepStrictEqual([send.effect, send.writes, send.recent], ['write', ['terminal'], null]);
  assert.match(send.subtitle, /without Enter/);
  assert.strictEqual(by('cb.reviewComment').effect, 'dialog');
  assert.deepStrictEqual(by('cb.findUsages').recent, { kind: 'editor', ref: 'cb.findUsages', title: 'Find usages' });
  by('editor.action.formatDocument').run();
  assert.deepStrictEqual(calls, [['ed.focus'], ['ed.run', 'editor.action.formatDocument']]);
  assert.strictEqual(rows('editor', 'a', EDITOR), got, 'read once per opening');
  assert.deepStrictEqual(rows('editor', 'a', ctx('board')), [], 'no editor in front of the Board');
  assert.strictEqual(provider('editor').weight(parse('fold'), EDITOR), 0.8);
  assert.strictEqual(provider('editor').weight(parse('>fold'), EDITOR), 1);
  assert.strictEqual(provider('editor').recall({ kind: 'editor', ref: 'cb.findUsages' }, EDITOR).id, 'ed:cb.findUsages');
  assert.strictEqual(provider('editor').recall({ kind: 'editor', ref: 'cb.review.next' }, EDITOR), undefined, 'a review tab\'s action waits for one');
  const sugg = provider('editor').empty(EDITOR);
  assert.deepStrictEqual([sugg.name, sugg.rows.map(r => r.id)], ['Suggested', ['ed:cb.reviewComment']]);
});

test('the editor\'s actions show Monaco\'s own keys, as its F1 list did, where Workbench gives them none', () => {
  // chord is a key of Monaco's resolved keybindings: on the Mac ⌘ is its meta key, elsewhere Ctrl
  const mod = pal.mac ? { metaKey: true } : { ctrlKey: true };
  const chord = (keyLabel, mods = {}) => ({ ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, keyLabel, ...mods });
  const BOUND = {
    'editor.action.commentLine': [chord('/', mod)],
    'editor.action.blockComment': [chord('A', { shiftKey: true, altKey: true })],
    'editor.action.copyLinesDownAction': [chord(pal.mac ? '↓' : 'DownArrow', { shiftKey: true, altKey: true })],
    'editor.action.addCommentLine': [chord('K', mod), chord('U', mod)],
    'editor.action.indentLines': [chord(']', { ...mod, ...(pal.mac ? {} : { metaKey: true }) })],
    'vs.editor.ICodeEditor:1:cb.findUsages': [chord('B', mod)],
    'editor.action.broken': 'throws',
  };
  const lookups = [];
  const MONACO_ED = {
    ...ED,
    getSupportedActions: () => [['editor.action.commentLine', 'Toggle Line Comment'], ['editor.action.blockComment', 'Toggle Block Comment'], ['editor.action.copyLinesDownAction', 'Copy Line Down'],
      ['editor.action.addCommentLine', 'Add Line Comment'], ['editor.action.indentLines', 'Indent Line'], ['editor.action.formatDocument', 'Format Document'], ['vs.editor.ICodeEditor:1:cb.findUsages', 'Find usages'],
      ['editor.action.broken', 'Broken']].map(([id, label]) => ({ id, label, alias: label })),
    _standaloneKeybindingService: {
      lookupKeybinding: id => {
        lookups.push(id);
        if (BOUND[id] === 'throws') throw new Error('internals changed');
        return BOUND[id] ? { getChords: () => BOUND[id] } : undefined;
      },
    },
  };
  const warn = console.warn;
  console.warn = () => {};
  let listed;
  try { listed = rows('editor', '>e', ctx('editor', { editor: MONACO_ED })); } finally { console.warn = warn; }
  const keys = Object.fromEntries(listed.map(r => [r.id.slice(3), r.keys]));
  assert.deepStrictEqual(keys, {
    'editor.action.commentLine': 'Mod+/', 'editor.action.blockComment': 'Alt+Shift+A', 'editor.action.copyLinesDownAction': 'Alt+Shift+Down',
    'editor.action.addCommentLine': 'Mod+K Mod+C', 'editor.action.indentLines': pal.mac ? 'Mod+]' : '', 'editor.action.formatDocument': '',
    'cb.findUsages': 'Ctrl+G', 'editor.action.broken': '',
  }, 'Monaco\'s key by the id it names the action by; Workbench\'s own first, its ⌘K chords too; none for a key no spec names (Meta off the Mac) or a lookup that fails');
  assert.deepStrictEqual(lookups, ['editor.action.commentLine', 'editor.action.blockComment', 'editor.action.copyLinesDownAction', 'editor.action.indentLines', 'editor.action.formatDocument', 'editor.action.broken'],
    'Monaco asked only for the actions Workbench gives no key');
  assert.strictEqual(pal.keyText(keys['editor.action.commentLine']), pal.mac ? '⌘/' : 'Ctrl+/', 'shown as the palette shows keys');
});

test('the files: the recent ones with nothing typed, GET /api/find\'s once typing paused, in its order; path:line', async () => {
  const W = ctx('workspace');
  const recent = rows('files', '/', W);
  assert.deepStrictEqual(recent.map(r => r.id), ['file:' + HOME + '/api/main.go', 'file:' + HOME + '/api/upload/handler.go'], 'the file in front left out');
  assert.ok(recent.every(r => r.section === 'Recent Files'), 'under Recent Files, Ctrl+E\'s list');
  const [line] = rows('files', '/:42', W);
  assert.deepStrictEqual([line.id, line.title, line.key], ['line:go', 'Go to line 42', ':42'], ':line alone is a line of the file in front');
  assert.deepStrictEqual(rows('files', 'h', W), [], 'one character in the All scope asks nothing');
  ui.found = [{ rel: 'upload/handler.go' }, { rel: 'worker/handler_test.go' }];
  const found = await rows('files', 'handler', W);
  assert.deepStrictEqual(calls, [['api', 'find', { project: 'api', q: 'handler' }]]);
  assert.deepStrictEqual(found.map(r => [r.title, r.subtitle]), [['handler.go', 'upload'], ['handler_test.go', 'worker']]);
  assert.strictEqual(provider('files').ranked, true, 'kept in the server\'s order');
  calls.length = 0;
  const ctrl = new AbortController();
  const superseded = rows('files', 'hand', W, ctrl.signal);
  ctrl.abort();
  await assert.rejects(superseded);
  assert.deepStrictEqual(calls, [], 'a superseded ask never reaches the server');
  ui.found = [{ rel: 'upload/handler.go' }];
  const [at] = await rows('files', 'upload/handler.go:42', W);
  assert.strictEqual(at.key, 'upload/handler.go:42', 'the file a path names is the top hit');
  assert.strictEqual(provider('files').weight(parse('upload/handler.go:42'), W), 1.2);
  calls.length = 0;
  at.run();
  at.alt.run();
  await new Promise(r => setTimeout(r, 0));
  assert.deepStrictEqual(calls.filter(c => c[0] !== 'revealEditor'), [
    ['openFile', HOME + '/api/upload/handler.go', { line: 41, col: 0, center: true, focus: true }],
    ['groups.split', null, 'right'], ['openFile', HOME + '/api/upload/handler.go', { line: 41, col: 0, center: true, focus: true }],
  ]);
  assert.ok(calls.some(c => c[0] === 'revealEditor'), 'the editor comes out from under the Dashboard first');
  const acts = at.actions();
  assert.deepStrictEqual(acts.map(a => [a.title, a.off || '']), [['Open', ''], ['Open to the side', ''], ['Select in Project view', ''], ['Copy absolute path', ''], ['Copy GitHub link', 'No GitHub remote'], ['Open in GoLand', ''], ['Find in files in its folder…', '']]);
  calls.length = 0;
  acts[3].run();
  acts[6].run();
  assert.deepStrictEqual(calls, [['copied', HOME + '/api/upload/handler.go'], ['find.open', { dir: 'upload' }]]);
  assert.deepStrictEqual(rows('files', 'handler', ctx('board')), [], 'not in the All scope over the Board');
  calls.length = 0;
  const [named42] = await rows('files', '/handler:42', W);
  assert.deepStrictEqual(calls, [['api', 'find', { project: 'api', q: 'handler' }]], 'a name:line that is no path searches the name');
  named42.run();
  assert.deepStrictEqual(calls.filter(c => c[0] === 'openFile'), [['openFile', HOME + '/api/upload/handler.go', { line: 41, col: 0, center: true, focus: true }]], 'and opens at the line');
  const rec = provider('files').recall({ kind: 'file', ref: HOME + '/api/worker/retry.go' }, W);
  assert.strictEqual(rec.here, true, 'the file in front is where the palette opened');
  assert.strictEqual(provider('files').recall({ kind: 'file', ref: HOME + '/web/app.js' }, W), undefined, 'another project\'s file waits');
  const lastFiles = c => provider('files').empty(c).rows.map(r => r.id);
  assert.deepStrictEqual(lastFiles(W), ['file:' + HOME + '/api/main.go'], 'the empty state\'s Recent: the last file but the one in front');
  assert.deepStrictEqual(lastFiles({ ...W, roomy: true }), ['file:' + HOME + '/api/main.go', 'file:' + HOME + '/api/upload/handler.go'], 'on a large screen the last few');
});

test('a line of the file in front, and the symbols of the file and of the workspace', async () => {
  const W = ctx('workspace');
  const [go] = rows('line', ':42:7', W);
  assert.deepStrictEqual([go.title, go.subtitle, go.key], ['Go to line 42, column 7', 'retry.go · 120 lines', '42:7']);
  go.run();
  assert.deepStrictEqual(calls.filter(c => c[0] === 'openFile'), [['openFile', HOME + '/api/worker/retry.go', { line: 41, col: 6, center: true, focus: true }]]);
  assert.strictEqual(rows('line', ':500', W)[0].title, 'Go to line 120', 'past the end: the last line');
  assert.strictEqual(rows('line', ':x', W)[0].off, 'Type a line number, or line:column');
  ui.activePath = null;
  assert.strictEqual(rows('line', ':4', ctx('workspace'))[0].off, 'No file is open');
  assert.strictEqual(rows('symbols', '@', ctx('workspace'))[0].off, 'No file is open', '@ alone says why it lists none');
  ui.activePath = HOME + '/api/worker/retry.go';
  const own = rows('symbols', '@', W);
  assert.deepStrictEqual(own.map(r => [r.title, r.subtitle, r.section]), [['Retry', 'function · func(ctx)', 'Structure'], ['backoff', 'variable', 'Structure']]);
  assert.deepStrictEqual(own[0].recent, { kind: 'file', ref: HOME + '/api/worker/retry.go', id: 'file:' + HOME + '/api/worker/retry.go', title: 'retry.go', subtitle: 'worker' });
  ui.wsyms = [{ name: 'Retry', kind: 12, path: '/usr/lib/go/src/net/http/retry.go', rel: '/usr/lib/go/src/net/http/retry.go', line: 3, char: 5, container: 'http' },
    { name: 'RetryPolicy', kind: 23, path: HOME + '/api/policy/retry.go', rel: 'policy/retry.go', line: 9, char: 5, container: 'policy' }];
  calls.length = 0;
  const ws = await rows('wsymbols', '@Retry', W);
  assert.deepStrictEqual(calls, [['api', 'wsymbols', { project: 'api', q: 'Retry' }]]);
  assert.deepStrictEqual(ws.map(r => [r.title, r.subtitle, r.context]), [['RetryPolicy', 'policy · policy/retry.go', 0], ['Retry', 'http · /usr/lib/go/src/net/http/retry.go', 0]], 'gopls\'s order, the project\'s own first');
  assert.strictEqual(provider('wsymbols').ranked, true);
  assert.deepStrictEqual([provider('symbols').section, provider('wsymbols').section], ['Structure', 'Symbols']);
  ws[0].run();
  assert.deepStrictEqual(calls.filter(c => c[0] === 'openFile'), [['openFile', HOME + '/api/policy/retry.go', { line: 9, col: 5, center: true, focus: true }]]);
  for (const id of ['line', 'symbols', 'wsymbols']) assert.strictEqual(provider(id).all, false, `${id} only in its scope`);
});

test('File Structure: the outline in its order and indented, the symbols the query matches, the one it picked active', () => {
  const W = ctx('workspace');
  files.set(HOME + '/api/server.go', fileState(HOME + '/api/server.go', { symbols: { version: 3, list: [
    { name: 'Server', kind: 23, line: 3, char: 5, depth: 0 }, { name: 'count', kind: 8, line: 4, char: 1, depth: 1 }, { name: 'NewServer', kind: 12, line: 8, char: 5, depth: 0 },
    { name: '(*Server).Count', kind: 6, line: 12, char: 17, depth: 0 }, { name: '(*Server).Counter', kind: 6, line: 16, char: 17, depth: 0 }, { name: 'counted', kind: 13, line: 20, char: 1, depth: 0 },
  ] } }));
  ui.activePath = HOME + '/api/server.go';
  assert.strictEqual(provider('symbols').ranked, true, 'the outline keeps its order');
  const listed = rows('symbols', '@', W);
  assert.deepStrictEqual(listed.map(r => [r.title, r.indent]), [['Server', 0], ['count', 1], ['NewServer', 0], ['(*Server).Count', 0], ['(*Server).Counter', 0], ['counted', 0]]);
  // active is the row the palette makes active for a query: ranked, in the outline's order, the best
  const active = q => {
    const ranked = paletteutil.rank(rows('symbols', '@' + q, W).map((row, i) => ({ row, order: 0, ranked: true, i })), q, {});
    const flat = paletteutil.sections(ranked, { scope: '@' })[0].rows.map(r => ({ ...r.row, score: r.score, match: r.match }));
    return { rows: flat.map(r => r.title), active: flat[paletteutil.pick(flat, { query: q, best: true })].title };
  };
  assert.deepStrictEqual(active('Count'), { rows: ['count', '(*Server).Count', '(*Server).Counter', 'counted'], active: '(*Server).Count' }, 'the method named Count, not the field count');
  assert.deepStrictEqual(active('count').active, 'count', 'the field, typed in its case');
  assert.deepStrictEqual(active('Counte').active, '(*Server).Counter', 'a name it starts, in its case');
  assert.deepStrictEqual(active('srv'), { rows: ['Server', 'NewServer', '(*Server).Count', '(*Server).Counter'], active: 'Server' }, 'its letters in order, the tightest active');
  assert.ok(!rows('symbols', '@srv', W).some(r => r.prefer), 'none named or started so: none preferred');
  const [count] = rows('symbols', '@Count', W).filter(r => r.title === '(*Server).Count');
  assert.strictEqual(count.key, 'Count', 'a method is found by its name after its receiver');
  count.run();
  assert.deepStrictEqual(calls.filter(c => c[0] === 'openFile'), [['openFile', HOME + '/api/server.go', { line: 12, col: 17, center: true, focus: true }]]);
});

test('the text of the files: GET /api/findinfiles once typing paused, its lines in its order, then Find in Files on the words', async () => {
  const W = ctx('workspace');
  assert.strictEqual(provider('text').scope, '%');
  assert.ok(provider('text').ranked && provider('text').all === false, 'in its own scope, in the server\'s order');
  assert.strictEqual(rows('text', '%', W)[0].off, 'Type two characters or more');
  assert.strictEqual(rows('text', '%r', W)[0].off, 'Type two characters or more');
  ui.grep = { matches: [{ path: HOME + '/api/worker/retry.go', rel: 'worker/retry.go', line: 41, col: 6, text: '\tfor retry := 0; retry < max; retry++ {' }], files: 1, truncated: false };
  const got = await rows('text', '%retry <', W);
  assert.deepStrictEqual(named('api'), [['api', 'findinfiles', { project: 'api', q: 'retry <' }]]);
  assert.deepStrictEqual(got.map(r => [r.title, r.subtitle]), [['for retry := 0; retry < max; retry++ {', 'worker/retry.go:42'], ['Find in files: “retry <”', 'In the Find tab, with the search\'s options']]);
  assert.deepStrictEqual(got[0].recent, { kind: 'file', ref: HOME + '/api/worker/retry.go', id: 'file:' + HOME + '/api/worker/retry.go', title: 'retry.go', subtitle: 'worker' }, 'picking a line keeps its file among the recents');
  got[0].run();
  got[1].run();
  assert.deepStrictEqual(calls.filter(c => ['openFile', 'find.open'].includes(c[0])), [['openFile', HOME + '/api/worker/retry.go', { line: 41, col: 6, center: true, focus: true }], ['find.open', { query: 'retry <' }]]);
  ui.grep = { matches: Array.from({ length: 60 }, (_, i) => ({ path: HOME + '/api/a.go', rel: 'a.go', line: i, col: 0, text: 'retry' })), files: 1, truncated: true };
  const many = await rows('text', '%retry', W);
  assert.strictEqual(many.length, 51, 'the first 50, then Find in Files');
  assert.match(many[50].subtitle, /^More than 50 lines hold it/);
  ui.grep = { matches: [], files: 0 };
  const none = await rows('text', '%zzqx', W);
  assert.deepStrictEqual(none.map(r => [r.kind, r.title]), [['message', 'No line of api\'s files holds “zzqx”'], ['action', 'Find in files: “zzqx”']]);
});

test('the workspaces: tabs then projects, each saying what it is; the one the palette opened in is here; their tools as actions', () => {
  const W = ctx('workspace');
  const got = rows('workspaces', 'p', W);
  const by = p => got.find(r => r.id === 'ws:' + p);
  assert.deepStrictEqual(got.slice(0, 2).map(r => r.id), ['ws:' + SPACE.path, 'ws:' + API.path], 'the tabs first, in strip order');
  const space = by(SPACE.path);
  assert.deepStrictEqual([space.title, space.key, space.crumb, space.subtitle], ['PROJ-123  Retry the upload worker', 'PROJ-123', 'PROJ-123', 'Workspace · open tab']);
  assert.deepStrictEqual([by(PR.path).title, by(PR.path).key, by(PR.path).subtitle], ['api#12  Retry the upload', 'https://github.com/acme/api/pull/12', 'PR space']);
  assert.strictEqual(by(MAIN.path).subtitle, 'Main space · the latest main of api, web');
  {
    const REV = { id: 'review-proj-7', name: 'review-proj-7', path: HOME + '/spaces/review-proj-7' }, was = S.projects;
    ASKS[REV.path] = { kind: 'review', path: REV.path, key: 'PROJ-7', trees: [{ dir: 'api-175' }, { dir: 'web-31' }], prs: [{ url: 'https://github.com/acme/api/pull/175', dir: 'api-175' }, { url: 'https://github.com/acme/web/pull/31', dir: 'web-31' }] };
    S.projects = [...was, REV];
    try {
      const rev = rows('workspaces', '', W).find(r => r.id === 'ws:' + REV.path);
      assert.strictEqual(rev.subtitle, 'Review space · api#175, web#31', 'a review space is named one, by its PRs, not "Main space · the latest main of" its folders (N-S6)');
      assert.ok(rows('workspaces', 'review', W).some(r => r.id === 'ws:' + REV.path), 'and found by the word');
    } finally { S.projects = was; delete ASKS[REV.path]; }
  }
  assert.deepStrictEqual([by(TASK.path).title, by(TASK.path).subtitle], ['Tidy the worker logs', 'Task space']);
  assert.strictEqual(by(WEB.path).subtitle, 'Project · ~/code/web', 'only a project says where it is: the spaces share one home path');
  assert.ok(by(API.path).here && !space.here, 'the workspace the palette opened in is here');
  assert.ok(!rows('workspaces', 'p', ctx('board')).some(r => r.here), 'over the Board none is');
  const was = CB.inventory;
  CB.inventory = { get: path => (path === WEB.path ? { path, step: { actor: 'you' } } : path === API.path ? { path } : path === SPACE.path ? { path, step: { tone: 'fail' } } : null),
    bucket: it => (it.step && it.step.actor === 'you' ? 'you' : it.step && it.step.tone === 'fail' ? 'stopped' : 'idle'), all: () => [] };
  try {
    const empty = rows('workspaces', '', W), you = () => Object.fromEntries(rows('workspaces', '', W).filter(r => r.you !== false).map(r => [r.id, r.you]));
    assert.deepStrictEqual(empty.filter(r => r.you !== false).map(r => r.id).sort(), ['ws:' + SPACE.path, 'ws:' + WEB.path].sort(), 'with nothing typed each says whether it needs you, read fresh: a stopped agent does, only you can resume it');
    assert.deepStrictEqual(you(), { ['ws:' + SPACE.path]: 0, ['ws:' + WEB.path]: 0 }, 'without Home\'s ranking, all alike: the tab order then');
    globalThis.homeutil = { rows: () => ({ groups: [{ path: SPACE.path }, { path: '/elsewhere' }, { path: WEB.path }] }) };
    assert.deepStrictEqual(you(), { ['ws:' + SPACE.path]: 0, ['ws:' + WEB.path]: 2 }, 'with it, where Home lists each: the stopped one first, as on Home');
    globalThis.homeutil = { rows: () => ({ groups: [{ path: WEB.path }] }) };
    assert.deepStrictEqual(you(), { ['ws:' + SPACE.path]: 1, ['ws:' + WEB.path]: 0 }, 'one Home does not list comes after those it does');
    assert.ok(rows('workspaces', 'p', W).every(r => !('you' in r)), 'typed, not: the rank alone orders them');
  } finally { CB.inventory = was; delete globalThis.homeutil; }
  const acts = space.actions();
  assert.deepStrictEqual(acts.map(a => a.title), ['Show', 'Terminal', 'Agent', 'Ticket', 'Plan', 'Artifacts', 'Rounds', 'PRs', 'Env', 'Walkthrough', 'Review changes', 'Send round…', 'Pull in latest main…', 'Close tab', 'Copy path']);
  assert.deepStrictEqual(by(PR.path).actions().map(a => a.title), ['Show', 'Terminal', 'Agent', 'PRs', 'Env', 'Walkthrough', 'Review changes', 'Send round…', 'Clean up space…', 'Copy path']);
  assert.ok(!by(WEB.path).actions().some(a => a.title === 'Close tab'), 'no tab to close');
  CB.ws.stacks = p => (p === SPACE.path ? [{ id: 'G1' }, { id: 'G2' }] : []);
  try {
    assert.deepStrictEqual(space.actions().map(a => a.title).slice(3, 9), ['Ticket', 'Plan', 'Artifacts', 'Rounds', 'PRs', 'Stacks'], 'a ticket\'s workspace with a stack has its Stacks tool');
    assert.strictEqual(space.actions().find(a => a.title === 'Stacks').keys, 'Alt+5');
    assert.ok(!by(PR.path).actions().some(a => a.title === 'Stacks'), 'a PR space has none');
  } finally { delete CB.ws.stacks; }
  space.run();
  acts.find(a => a.title === 'Plan').run();
  acts.find(a => a.title === 'Close tab').run();
  space.alt.run();
  assert.deepStrictEqual(calls, [['ws.open', SPACE.path], ['ws.open', SPACE.path], ['rp.show', 'plan', 'api'], ['ws.close', SPACE.path], ['ws.open', SPACE.path], ['term.open']]);
  const typed = rows('workspaces', 'https://github.com/acme/web/pull/7', W);
  const open = typed.find(r => r.id.startsWith('pr-open:'));
  assert.deepStrictEqual([open.title, open.effect, open.key], ['Open PR workspace for web#7…', 'dialog', 'https://github.com/acme/web/pull/7']);
  assert.ok(!rows('workspaces', 'https://github.com/acme/api/pull/12', W).some(r => r.id.startsWith('pr-open:')), 'a PR whose space is open is that space');
  const recall = r => provider('workspaces').recall({ kind: 'workspace', ref: r }, W);
  assert.strictEqual(recall(WEB.path).id, 'ws:' + WEB.path);
  assert.strictEqual(recall(HOME + '/spaces/PROJ-9'), null, 'a workspace gone is dropped from the recents');
});

test('the terminals: read as the palette opens, the workspace\'s lifted, their tab menu\'s items as actions', async () => {
  ui.sessions = [
    { name: 'api-sh', kind: 'shell', workspace: API.path, title: '' },
    { name: 'PROJ-123-1', kind: 'claude', role: 'ticket', ticket: 'PROJ-123', workspace: SPACE.path, dead: true },
  ];
  const T = ctx('terminal', { terminal: 'api-sh' });
  assert.deepStrictEqual(provider('terminals').recall({ kind: 'terminal', ref: 'api-sh', title: 'zsh', subtitle: 'Shell terminal' }, T).title, 'zsh', 'until read, as last seen');
  provider('terminals').empty(T);
  const first = await rows('terminals', 'a', T);
  assert.deepStrictEqual(named('api'), [['api', 'sessions', undefined]]);
  const again = rows('terminals', 'ap', T);
  assert.ok(Array.isArray(again), 'kept: the next keystroke has them at once');
  assert.strictEqual(named('api').length, 1);
  const by = n => first.find(r => r.id === 'term:' + n);
  assert.deepStrictEqual([by('api-sh').context, by('PROJ-123-1').context], [100, 0], 'the workspace\'s own lifted');
  assert.ok(by('api-sh').here, 'the terminal the palette opened from is here');
  assert.strictEqual(by('PROJ-123-1').subtitle, 'Ticket session · exited · ~/code/spaces/PROJ-123');
  const acts = by('PROJ-123-1').actions();
  assert.deepStrictEqual(acts.map(a => [a.title, a.effect || 'read']), [['Show', 'read'], ['Clear history', 'write'], ['Resume Claude', 'write'], ['Restart Claude', 'write'], ['Kill session', 'write'], ['Copy name', 'read']]);
  assert.strictEqual(acts[1].keys, 'Ctrl+L');
  assert.ok(acts.filter(a => a.effect === 'write').every(a => a.writes.includes('terminal') && a.subtitle));
  calls.length = 0;
  by('PROJ-123-1').run();
  acts[1].run();
  acts[2].run();
  acts[4].run();
  assert.deepStrictEqual(calls, [['term.show', 'PROJ-123-1'], ['term.clear', 'PROJ-123-1'], ['term.resume', 'PROJ-123-1'], ['term.kill', 'PROJ-123-1']]);
  assert.ok(!by('api-sh').actions().some(a => /Claude/.test(a.title)), 'a shell has no Resume');
  assert.strictEqual(provider('terminals').recall({ kind: 'terminal', ref: 'gone-sh' }, T), null, 'a session gone is dropped from the recents');
  const B = rows('terminals', 'a', ctx('board'));
  assert.strictEqual(B.find(r => r.id === 'term:api-sh').alt.title, 'Beside the Board');
});
