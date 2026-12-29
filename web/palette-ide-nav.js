'use strict';
// palette-ide-nav.js: the ⌘K palette's IDE and its places (CB.palette.register and provide;
// palette.js documents the API). Of the editor in front: its actions, with the keys Workbench gives
// them, Monaco's ⌘K chords and Monaco's own keys (provider 'editor': in Commands, and in the > scope
// a section of their own listed first, every one with nothing typed, as Monaco's F1 list had them;
// F1 in an editor opens the palette there, a chord of this file's); the workspace's files as Go to
// File finds them (GET /api/find in the server's order, the recent files with nothing typed;
// 'files', the / scope, which Ctrl+P and Ctrl+E open, name:line and :line too); the file's outline
// in its order, whole, and the workspace's symbols ('symbols' and 'wsymbols', the @ scope, which Go
// to Symbol and File Structure open); a line of the file (':', the : scope); the lines of the files
// that hold the words typed ('text', the % scope, git grep as Find in Files searches); beside a
// workspace, Find in files: “…” on the words typed ('find', a fallback of the Ask section). The
// commands of the editor and its files, the changes and the review loop, the workspace's tools and
// its terminals, each calling what its key, button or menu item calls, with that path's own checks
// and dialogs. The places: the workspaces (open tabs, projects, tickets' workspaces, PR and main
// spaces, task spaces) with their tools as actions ('workspaces'), and the terminal sessions
// Workbench runs ('terminals', GET /api/sessions, read as the palette opens and kept 5 s), in Places
// and the ~ scope, both remembered among the recents.

(() => {
  const CB = window.CB;
  if (!CB || !CB.palette || typeof paletteutil === 'undefined') { console.error('palette-ide-nav.js: load it after palette.js'); return; }
  const { register, provide } = CB.palette;
  const U = paletteutil;
  const MAC = !!CB.palette.mac;
  const FIND_WAIT = 60;     // ms of no typing before the files are asked for, as Go to file waits
  const FIND_MIN = 2;       // characters before the All scope asks for files
  const WSYM_WAIT = 150;    // ms of no typing before the workspace's symbols are asked for (gopls)
  const TERM_FRESH = 5000;  // ms the terminal sessions read are kept
  const TOOL_WAIT = 3000;   // ms a tool of a workspace just shown is waited for to offer itself
  const RECENT_FILES = 30;  // recent files the / scope lists with nothing typed
  const TEXT_WAIT = 150;    // ms of no typing before the files' text is searched
  const TEXT_MIN = 2;       // characters before it is
  const TEXT_ROWS = 50;     // matching lines the % scope lists; Find in Files lists them all

  const has = (o, k) => !!(o && typeof o[k] === 'function');
  const list = v => (Array.isArray(v) ? v : []);
  const safe = (fn, d) => { try { return fn(); } catch (err) { console.error(err); return d; } };
  // app calls one of app.js's functions, which are global function declarations
  const app = (name, ...args) => (typeof window[name] === 'function' ? window[name](...args) : undefined);
  const appState = () => (typeof S !== 'undefined' && S) || null;
  const say = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.log(msg));
  const quiet = r => { if (r && typeof r.catch === 'function') r.catch(() => {}); return r; }; // the flows toast their own failures
  const base = p => { const s = String(p || ''); return s.slice(s.lastIndexOf('/') + 1); };
  const dirOf = p => { const s = String(p || ''); return s.includes('/') ? s.slice(0, s.lastIndexOf('/')) : ''; };
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  // sleep waits ms, or rejects at once when signal aborts (a newer query superseded the ask)
  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new DOMException('superseded', 'AbortError')); return; }
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('superseded', 'AbortError')); }, { once: true });
  });

  // ---- where the palette was opened

  // beside reports a palette opened beside a workspace: its editor, tree or tools, not the Dashboard
  const beside = ctx => !!ctx && !ctx.dashboard && ctx.place !== 'board';
  const project = () => { const s = appState(); return s && s.pid != null ? list(s.projects).find(p => p.id === s.pid) || null : null; };
  // front is the editor in front: the one the palette was opened from, else beside a workspace the
  // active group's
  const front = ctx => (ctx && ctx.editor) || (beside(ctx) && has(CB.groups, 'activeEditor') ? CB.groups.activeEditor() : null) || null;
  const frontFile = ctx => { const ed = front(ctx); return ed && has(CB.editor, 'fileOf') ? CB.editor.fileOf(ed) || null : null; };
  // frontPath is the file in front: the editor's, else beside a workspace the active tab's
  const frontPath = ctx => { const f = frontFile(ctx); return f ? f.path : beside(ctx) && has(CB.groups, 'activePath') ? CB.groups.activePath() || null : null; };
  const wsOf = ctx => (ctx && ctx.workspace && ctx.workspace.path) || '';
  const hasTab = () => has(CB.groups, 'activePath') && !!CB.groups.activePath();
  const changed = () => { const s = appState(); return !!(s && s.changes && list(s.changes.files).length); };
  const offered = tab => !!(CB.rpTabs && CB.rpTabs[tab] && has(CB.rpTabs[tab], 'offered') && CB.rpTabs[tab].offered());
  const dashData = () => (has(CB.dash, 'data') ? CB.dash.data() : null);
  // needsYou is where the workspace at path stands among those that need you, as Home lists them
  // (homeutil.rows: stopped agents first, then what blocks you most, the longest wait first), else
  // false. Its inventory bucket says whether it does: you, or stopped (only you can resume it). home
  // is Home's order (homeOrder); without it each that needs you stands at 0, the tab order then.
  const NEEDS_YOU = new Set(['you', 'stopped']);
  function needsYou(path, home) {
    if (!has(CB.inventory, 'get') || !has(CB.inventory, 'bucket')) return false;
    const it = CB.inventory.get(path);
    if (!it || !NEEDS_YOU.has(CB.inventory.bucket(it))) return false;
    return home && home.has(path) ? home.get(path) : home ? home.size : 0;
  }
  // homeOrder is Home's Needs you order, path → place, or null without Home's ranking
  function homeOrder() {
    if (typeof homeutil === 'undefined' || !has(homeutil, 'rows') || !has(CB.inventory, 'all')) return null;
    const asks = has(CB.asks, 'list') ? CB.asks.list() : [], d = dashData() || {};
    const groups = safe(() => homeutil.rows(asks, CB.inventory.all(), { sessions: d.sessions || [], now: Date.now() }).groups, []);
    return new Map(list(groups).filter(g => g && g.path).map((g, i) => [g.path, i]));
  }
  const askOf = path => (has(CB.ws, 'askSpace') ? CB.ws.askSpace(path) : null);
  const isTask = path => has(CB.ws, 'isTask') && CB.ws.isTask(path);
  // keyOf is the ticket of a workspace: the Board's (a PR space's is its PR's ticket), else the key its
  // folder is named after
  const keyOf = path => (typeof dashutil !== 'undefined' && dashutil.workspaceTicket(dashData(), path, askOf(path))) || (!askOf(path) && !isTask(path) && typeof wbutil !== 'undefined' ? wbutil.spaceKey(path) : '') || '';
  const reviews = () => (CB.reviews && has(CB.reviews, 'available') && CB.reviews.available() ? CB.reviews : null);
  const queued = path => { const R = reviews(); return R && typeof reviewutil !== 'undefined' ? reviewutil.queuedRounds(R.state(path)).length : 0; };

  // ---- opening files

  // openTo opens a file at a 0-based line and column (none: where it was), bringing the editor out
  // from under the Dashboard first; openFile toasts why it could not.
  function openTo(path, line = null, col = 0) {
    app('revealEditor');
    return quiet(app('openFile', path, line == null ? { focus: true } : { line, col, center: true, focus: true }));
  }
  // openAside opens a file in a group split off to the right of the active one, as Split Right then
  // open does.
  async function openAside(path, line = null, col = 0) {
    app('revealEditor');
    if (hasTab() && has(CB.groups, 'split')) await CB.groups.split(null, 'right').catch(() => null);
    return openTo(path, line, col);
  }
  // copy puts text on the clipboard as the editor's Copy items do, saying what it copied.
  const copy = (text, what) => (has(CB.actions, 'copyText') ? CB.actions.copyText(text, what) : say(text));

  // menuItemRows makes rows of ctxmenu.js's items ({label, sub, disabled, title, hidden, action};
  // '-' goes), their label after a verb: a disabled one is refused, its title saying why.
  // inPhrase is a menu item's label after a verb, in sentence case: a plain first word goes lower case
  // ("Copy absolute path"), a name keeps its capitals ("Open in GoLand", "Copy GitHub link")
  const inPhrase = label => String(label || '').replace(/^[A-Z][a-z]+(?=[\s:/…]|$)/, w => w.toLowerCase());
  const menuItemRows = (items, prefix, verb) => list(items).filter(it => it && it !== '-' && !it.hidden && typeof it.action === 'function')
    .map((it, i) => ({ id: `${prefix}:${i}`, kind: 'action', title: verb + inPhrase(it.label), subtitle: it.sub || '', off: it.disabled ? it.title || 'Not available here' : '', run: () => it.action() }));

  // ---- the editor's actions, as F1 lists them

  // EDITOR_KEYS are the keys of the editor actions Workbench binds outside editoractions.js (editor.js's
  // core actions and keybinding rules, groups.js's actions), as their keybindings name them;
  // CB.actions.list() has editoractions.js's, MONACO_CMDK Monaco's ⌘K chords, and Monaco itself the
  // keys of its other actions (monacoKeys).
  const EDITOR_KEYS = {
    'cb.save': 'Mod+S', 'cb.zoomReset': 'Mod+0', 'cb.contextMenu': 'Shift+F10', 'cb.closeTab': 'Alt+W', 'cb.reopenClosedTab': 'Alt+Shift+T',
    'cb.splitRight': 'Ctrl+Backslash', 'cb.splitDown': 'Ctrl+Shift+Backslash', 'cb.nextGroup': 'Ctrl+Alt+.', 'cb.prevGroup': 'Ctrl+Alt+,',
    'editor.action.gotoLine': 'Mod+L',
    'editor.action.moveLinesUpAction': 'Alt+Shift+Up', 'editor.action.moveLinesDownAction': 'Alt+Shift+Down',
  };
  // CODE_KEYS name the event codes of MONACO_CMDK as key specs do
  const CODE_KEYS = { BracketLeft: '[', BracketRight: ']', Slash: '/', Minus: '-', Equal: '=', Comma: ',', Period: '.' };
  // chordKeys are Monaco's ⌘K chords by the command each runs, as key specs: 'Mod+K Mod+C'.
  function chordKeys() {
    const out = {};
    for (const [spec, id] of Object.entries(U.MONACO_CMDK)) {
      if (out[id]) continue;
      const parts = spec.split('+'), code = parts.pop();
      out[id] = 'Mod+K ' + [...parts, CODE_KEYS[code] || code.replace(/^(Key|Digit)/, '')].join('+');
    }
    return out;
  }
  // editorKeys are the keys shown beside the editor's actions, by action id
  function editorKeys() {
    const out = { ...chordKeys(), ...EDITOR_KEYS };
    if (has(CB.actions, 'list')) for (const a of safe(() => CB.actions.list(), [])) if (a && a.id && a.kbd) out[a.id] = a.kbd;
    return out;
  }
  // MONACO_KEY_NAMES name the keys of Monaco's key labels as key specs do
  const MONACO_KEY_NAMES = { LeftArrow: 'Left', UpArrow: 'Up', RightArrow: 'Right', DownArrow: 'Down', '←': 'Left', '↑': 'Up', '→': 'Right', '↓': 'Down', '\\': 'Backslash' };
  // monacoKeys is the key Monaco binds to an action of an editor (by the id Monaco names it by), as
  // its own F1 list showed it, Workbench's keybinding rules applied: a key spec ('Mod+/', 'Alt+Shift+A',
  // 'Mod+K Mod+C'); '' for none, or for a key a spec cannot name (the Meta key off the Mac). Monaco's
  // API looks up no key, so this asks what its F1 list asks, a standalone editor's keybinding
  // service; an editor without one has none, and a lookup that fails says so once.
  let keysFailed = false;
  function monacoKeys(ed, id) {
    const svc = ed && ed._standaloneKeybindingService;
    if (!svc || typeof svc.lookupKeybinding !== 'function') return '';
    try {
      const kb = svc.lookupKeybinding(id), chords = kb && typeof kb.getChords === 'function' ? list(kb.getChords()) : [];
      const specs = chords.map(c => (c && c.keyLabel && (MAC || !c.metaKey)
        ? [c.ctrlKey && (MAC ? 'Ctrl' : 'Mod'), c.altKey && 'Alt', c.shiftKey && 'Shift', c.metaKey && 'Mod', MONACO_KEY_NAMES[c.keyLabel] || c.keyLabel].filter(Boolean).join('+') : ''));
      return specs.length && specs.every(Boolean) ? specs.join(' ') : '';
    } catch (err) {
      if (!keysFailed) { keysFailed = true; console.warn('palette: Monaco\'s keys cannot be read:', err); }
      return '';
    }
  }
  // EDITOR_WRITES are the editor's actions that type into a session, with what their row says of it
  const EDITOR_WRITES = {
    'cb.sendToClaude': 'Types the selection into the workspace\'s Claude Code prompt, without Enter',
    'cb.review.send': 'Types this change\'s diff into the workspace\'s Claude Code prompt, without Enter',
  };
  // COVERED are the editor's actions a command here stands for, with a row of its own whether an
  // editor is in front or not: the editor's rows leave them out. Monaco's own Command Palette is the
  // > scope itself, which F1 opens.
  const COVERED = new Set(['editor.action.quickCommand']);

  // actionId is an action's own id: Monaco names the actions an editor was given (addAction) after
  // that editor ('vs.editor.ICodeEditor:1:cb.save'), where getAction, Workbench's keys and the
  // commands here know them by their own ('cb.save'), the same in every editor.
  const actionId = id => { const s = String(id || ''); return s.slice(s.lastIndexOf(':') + 1); };

  // runEditorAction runs one of an editor's actions on it, the keyboard in it, as F1 does.
  function runEditorAction(ed, id) {
    if (has(ed, 'focus')) ed.focus();
    const a = has(ed, 'getAction') ? ed.getAction(id) : null;
    if (a && typeof a.run === 'function') return quiet(a.run());
    if (has(ed, 'trigger')) ed.trigger('palette', id, null);
    return undefined;
  }

  // editorRow is an action of an editor as a row ({id, monacoId, label, alias}), with the key Workbench
  // gives it, else Monaco's
  function editorRow(ed, a, keys) {
    const writes = EDITOR_WRITES[a.id];
    const row = {
      id: 'ed:' + a.id, kind: 'action', icon: 'command', title: a.label, subtitle: writes || '', keys: keys[a.id] || monacoKeys(ed, a.monacoId),
      keywords: a.alias && a.alias !== a.label ? [a.alias] : undefined, effect: writes ? 'write' : /…$/.test(a.label) ? 'dialog' : 'read',
      recent: writes ? null : { kind: 'editor', ref: a.id, title: a.label },
      run: () => runEditorAction(ed, a.id),
    };
    if (writes) row.writes = ['terminal'];
    return row;
  }

  // editorRows are the actions of the editor in front as rows, read once per opening of the palette
  const editorCache = new WeakMap(); // ctx → its rows
  function editorRows(ctx) {
    if (!ctx) return [];
    if (editorCache.has(ctx)) return editorCache.get(ctx);
    const ed = front(ctx);
    let rows = [];
    if (ed && has(ed, 'getSupportedActions')) {
      const keys = editorKeys();
      const seen = new Set();
      rows = safe(() => ed.getSupportedActions(), []).filter(a => a && a.id && a.label).map(a => ({ id: actionId(a.id), monacoId: a.id, label: a.label, alias: a.alias }))
        .filter(a => !COVERED.has(a.id) && !seen.has(a.id) && seen.add(a.id)).map(a => editorRow(ed, a, keys));
    }
    editorCache.set(ctx, rows);
    return rows;
  }

  provide({
    id: 'editor', section: 'Commands', scope: '>', min: 0,
    weight: p => (p.scope ? 1 : 0.8),
    // only for words typed: in the > scope a section of their own, after Workbench's commands
    rows: (text, ctx, signal, parsed) => (!text ? [] : parsed && parsed.scope ? editorRows(ctx).map(r => ({ ...r, section: 'Editor' })) : editorRows(ctx)),
    // from an editor whose caret is on a change, its Add Review Comment… first among the suggestions
    empty: ctx => {
      const ed = ctx && ctx.origin === 'editor' ? front(ctx) : null, R = reviews();
      if (!ed || !R || !has(R, 'editorTarget') || !safe(() => R.editorTarget(ed), null)) return [];
      return { name: 'Suggested', title: 'Suggested', rows: editorRows(ctx).filter(r => r.id === 'ed:cb.reviewComment') };
    },
    kinds: ['editor'],
    // an action of another kind of editor (a review tab's) waits for one: never dropped
    recall: (r, ctx) => editorRows(ctx).find(x => x.id === 'ed:' + r.ref),
  });

  // ---- the commands of the editor and its files

  // command registers a command that stands for the editor's actions covers.
  function command(def, covers = []) {
    for (const id of covers) COVERED.add(id);
    return register(def);
  }
  const fileShown = ctx => beside(ctx) && !!frontPath(ctx);
  // canGo says whether the page's history can go Back or Forward, where the browser tells (the
  // Navigation API); true where it cannot tell.
  const canGo = dir => { const n = typeof window !== 'undefined' && window.navigation; return !n || typeof n['canGo' + dir] !== 'boolean' || n['canGo' + dir]; };
  const projectShown = ctx => beside(ctx) && !!project();
  // reopen opens the palette again on a scope, the command run having closed it
  const reopen = scope => CB.palette.open({ scope });

  command({
    id: 'file.goto', title: 'Go to file…', subtitle: 'The workspace\'s files (the / scope)', icon: 'file', keys: 'Ctrl+P', keywords: ['open', 'find file', 'finder'],
    when: projectShown, origins: ['editor'], suggest: { editor: 60, workspace: 60 },
    run: () => reopen('/'),
  });
  command({
    id: 'file.recent', title: 'Recent files', subtitle: 'The files opened lately (the / scope with nothing typed)', icon: 'recent', keys: 'Ctrl+E', keywords: ['history', 'finder'],
    when: projectShown,
    run: () => reopen('/'),
  });
  command({
    id: 'file.structure', title: 'File structure', subtitle: 'The symbols of the file in front (the @ scope)', icon: 'symbol', keys: 'Mod+F12', keywords: ['outline', 'symbols', 'members'],
    when: fileShown, origins: ['editor'],
    run: () => reopen('@'),
  }, ['cb.fileStructure']);
  command({
    id: 'file.gotoLine', title: 'Go to line…', subtitle: 'In the file in front (the : scope)', icon: 'line', keys: 'Mod+L', keywords: ['line', 'column', 'jump'],
    when: fileShown, origins: ['editor'],
    run: () => reopen(':'),
  }, ['cb.gotoLine', 'editor.action.gotoLine']);
  command({
    id: 'file.gotoSymbol', title: 'Go to symbol…', subtitle: 'Of the file, then of the workspace (the @ scope)', icon: 'symbol', keys: 'Mod+Shift+N', keywords: ['function', 'type', 'method', 'outline'],
    when: projectShown, origins: ['editor'],
    run: () => reopen('@'),
  });
  command({
    id: 'file.searchText', title: 'Search text…', subtitle: 'The lines of the workspace\'s files that hold the words, as you type (the % scope)', icon: 'search', keywords: ['grep', 'find', 'text', 'quick search'],
    when: projectShown,
    run: () => reopen('%'),
  });
  command({
    id: 'file.findInFiles', title: 'Find in files…', subtitle: 'Search the workspace\'s text (a one-line selection is the query)', icon: 'search', keys: 'Mod+Shift+F', keywords: ['grep', 'search', 'text'],
    when: projectShown, origins: ['editor'], suggest: { editor: 62 },
    run: ctx => { const ed = front(ctx); if (ed && has(CB.actions, 'run')) return CB.actions.run('cb.findInFiles', ed); return CB.find ? CB.find.open({}) : say('Find in Files is not loaded'); },
  }, ['cb.findInFiles']);
  command({
    id: 'file.save', title: 'Save', subtitle: ctx => { const p = frontPath(ctx); return p ? `${base(p)}${CB.files && CB.files.peek(p) && CB.files.peek(p).dirty() ? ', with unsaved changes' : ''}` : ''; },
    icon: 'file', keys: 'Mod+S', keywords: ['write', 'file'],
    when: ctx => fileShown(ctx) && !!(CB.files && CB.files.peek(frontPath(ctx))), origins: ['editor'],
    run: ctx => { const f = CB.files.peek(frontPath(ctx)); return f ? quiet(f.save()) : undefined; },
  }, ['cb.save']);
  command({
    id: 'file.saveAll', title: 'Save all', subtitle: () => { const n = CB.files.dirty().length; return `${n} file${n === 1 ? '' : 's'} with unsaved changes`; }, icon: 'file', keywords: ['write', 'files'],
    when: () => has(CB.files, 'dirty') && CB.files.dirty().length > 0,
    run: () => quiet(CB.files.saveAll()),
  });
  command({
    id: 'editor.closeTab', title: 'Close tab', subtitle: ctx => base(frontPath(ctx)), icon: 'file', keys: 'Alt+W', keywords: ['editor'],
    when: ctx => fileShown(ctx) && has(CB.groups, 'closeActive'), origins: ['editor'],
    run: () => quiet(CB.groups.closeActive()),
  }, ['cb.closeTab']);
  command({
    id: 'editor.reopenTab', title: 'Reopen closed tab', icon: 'file', keys: 'Alt+Shift+T', keywords: ['editor', 'undo close'],
    when: ctx => beside(ctx) && has(CB.groups, 'reopenClosed') && (!has(CB.groups, 'closedCount') || CB.groups.closedCount() > 0),
    run: () => quiet(CB.groups.reopenClosed()),
  }, ['cb.reopenClosedTab']);
  for (const [dir, title, keys, suggest] of [['right', 'Split right', 'Ctrl+Backslash', { editor: 64 }], ['down', 'Split down', 'Ctrl+Shift+Backslash', null]]) {
    command({
      id: 'editor.split' + dir[0].toUpperCase() + dir.slice(1), title, subtitle: 'The tab in front, in a group of its own', icon: 'view', keys, keywords: ['editor', 'group', 'side'],
      when: ctx => fileShown(ctx) && has(CB.groups, 'split'), origins: ['editor'], ...(suggest ? { suggest } : {}),
      run: () => quiet(CB.groups.split(null, dir)),
    }, ['cb.split' + dir[0].toUpperCase() + dir.slice(1)]);
  }
  for (const [to, title, keys] of [['next', 'Next editor group', 'Ctrl+Alt+.'], ['prev', 'Previous editor group', 'Ctrl+Alt+,']]) {
    command({
      id: 'editor.' + to + 'Group', title, icon: 'view', keys, keywords: ['editor', 'split', 'focus'],
      when: ctx => beside(ctx) && has(CB.groups, 'list') && CB.groups.list().length > 1,
      run: () => CB.groups.focus(to),
    }, ['cb.' + to + 'Group']);
  }
  command({
    id: 'editor.locate', title: 'Select in Project view', subtitle: 'The file in front, in the tree', icon: 'folder', keys: 'Alt+F1', keywords: ['tree', 'reveal', 'locate'],
    when: fileShown, origins: ['editor'],
    run: () => quiet(app('locateInTree')),
  }, ['cb.locate']);
  command({
    id: 'nav.back', title: 'Back', subtitle: 'Where the caret was before', icon: 'recent', keys: 'Alt+Left', keywords: ['navigate', 'history'],
    when: ctx => beside(ctx) && canGo('Back'),
    run: () => history.back(),
  }, ['cb.back']);
  command({
    id: 'nav.forward', title: 'Forward', subtitle: 'Where Back came from', icon: 'recent', keys: 'Alt+Right', keywords: ['navigate', 'history'],
    when: ctx => beside(ctx) && canGo('Forward'),
    run: () => history.forward(),
  }, ['cb.forward']);

  // F1 in an editor opens the palette on its commands, the editor's actions first, where Monaco's own
  // list of them opened, this chord taking F1 before Monaco does. The Compare dialog (editor.js's
  // compare(), over the dialogs) keeps F1 for its editors, Monaco's list opening there over it.
  CB.chords.push({
    match: e => e.key === 'F1' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && has(CB.editor, 'keyScope') && !!CB.editor.keyScope(e.target)
      && !e.target.closest('.cb-compare') && !document.querySelector('.modal'),
    run: () => CB.palette.open({ scope: '>' }),
  });

  // ---- the changes and the review loop

  const workspaceShown = ctx => beside(ctx) && !!wsOf(ctx);
  const inEditor = ctx => !!(ctx && ctx.origin === 'editor');
  const CHANGES = [
    ['next', 'Next change', 'F7', () => app('goChange', 1), 'cb.nextChange'],
    ['prev', 'Previous change', 'Shift+F7', () => app('goChange', -1), 'cb.prevChange'],
    ['nextInFile', 'Next change in this file', 'Ctrl+Alt+Shift+Down', () => app('goFileChange', 1), 'cb.nextFileChange'],
    ['prevInFile', 'Previous change in this file', 'Ctrl+Alt+Shift+Up', () => app('goFileChange', -1), 'cb.prevFileChange'],
  ];
  for (const [id, title, keys, run, covers] of CHANGES) {
    command({ id: 'changes.' + id, title, subtitle: 'Against the base branch', icon: 'changes', keys, keywords: ['diff', 'review', 'changes'], when: ctx => beside(ctx) && changed(), run: () => quiet(run()) }, [covers]);
  }
  command({
    id: 'changes.reviewed', title: 'Mark change as reviewed', subtitle: 'Again to clear it', icon: 'check', keys: ctx => (inEditor(ctx) ? 'Alt+X' : 'X'), keywords: ['review', 'done'],
    when: ctx => beside(ctx) && changed(),
    run: () => app('toggleReviewed'),
  }, ['cb.toggleReviewed']);
  command({
    id: 'changes.fileReviewed', title: 'Mark file as reviewed', subtitle: 'Every change of the file in front; again to clear', icon: 'check', keys: ctx => (inEditor(ctx) ? 'Alt+Shift+X' : 'Shift+X'), keywords: ['review', 'done'],
    when: ctx => beside(ctx) && changed(),
    run: () => app('toggleFileReviewed'),
  }, ['cb.toggleFileReviewed']);
  command({
    id: 'changes.unreviewedOnly', title: () => ((appState() || {}).chgFilter === 'pending' ? 'Step through all changes' : 'Step through unreviewed changes only'), subtitle: 'What Next Change and Previous Change go to', icon: 'changes', keys: ctx => (inEditor(ctx) ? 'Alt+U' : 'U'), keywords: ['filter', 'review', 'pending'],
    when: ctx => beside(ctx) && changed(),
    run: () => app('setChangeFilter', (appState() || {}).chgFilter === 'pending' ? 'all' : 'pending'),
  }, ['cb.toggleUnreviewed']);
  command({
    id: 'changes.oldCode', title: 'Show old code of the change', subtitle: 'At the caret; again to hide it', icon: 'changes', keys: ctx => (inEditor(ctx) ? 'Alt+D' : 'D'), keywords: ['diff', 'before', 'base'],
    when: ctx => fileShown(ctx) && changed(),
    run: () => app('toggleOldCode'),
  }, ['cb.oldCode']);
  command({
    id: 'review.start', title: 'Review changes', subtitle: 'The Changes view and the first file to review, at its comments', icon: 'changes', keywords: ['review', 'diff', 'comments'],
    when: ctx => workspaceShown(ctx) && has(CB.reviewMode, 'start'),
    run: ctx => quiet(CB.reviewMode.start(wsOf(ctx))),
  });
  command({
    id: 'review.submit', title: 'Send round…', subtitle: 'Send the review\'s comments to the agent as a round', icon: 'changes', keywords: ['submit', 'review', 'round', 'comments', 'feedback'],
    effect: 'dialog', when: ctx => workspaceShown(ctx) && has(CB.reviewMode, 'submit') && !!reviews(),
    run: ctx => quiet(CB.reviewMode.submit(wsOf(ctx))),
  });
  command({
    id: 'review.sendNow', title: 'Send review round now', subtitle: 'Types the oldest queued round into the ticket\'s Claude session now', icon: 'changes', keywords: ['review', 'round', 'deliver'],
    effect: 'write', writes: ['terminal'], when: ctx => workspaceShown(ctx) && has(CB.reviewMode, 'sendNow') && queued(wsOf(ctx)) > 0,
    run: ctx => quiet(CB.reviewMode.sendNow(wsOf(ctx))),
  });
  command({
    id: 'workspace.pullMain', title: 'Pull in latest main…', subtitle: 'Fetch origin main in each repo, choose what to do with each', icon: 'changes', keywords: ['rebase', 'merge', 'origin', 'update'],
    effect: 'dialog', when: ctx => workspaceShown(ctx) && has(CB.pullMain, 'applies') && CB.pullMain.applies(wsOf(ctx)),
    run: ctx => quiet(CB.pullMain.open(wsOf(ctx))),
  });
  command({
    id: 'workspace.cleanUp', title: 'Clean up this ticket…', subtitle: 'End its sessions and jobs, then remove its workspace; shows what goes and asks first', icon: 'ticket',
    keywords: ['clean', 'remove', 'finish', 'done', 'end sessions', 'kill'],
    effect: 'dialog', when: ctx => workspaceShown(ctx) && has(CB.dash, 'cleanable') && !!CB.dash.cleanable(wsOf(ctx)),
    run: ctx => quiet(CB.dash.cleanWorkspace(wsOf(ctx))),
  });

  // ---- the workspace's tools

  command({
    id: 'walk.generate', title: 'Generate walkthrough', subtitle: 'The agent writes the workspace\'s changes as a walkthrough', icon: 'walk', keywords: ['tour', 'steps', 'explain'],
    when: ctx => workspaceShown(ctx) && has(CB.walk, 'generate'),
    run: () => { if (has(CB.rp, 'show')) CB.rp.show('walkthrough', 'api'); return quiet(CB.walk.generate()); },
  });
  command({
    id: 'prs.feedback', title: 'Get PR feedback', subtitle: 'What the reviewers of the workspace\'s pull requests said on GitHub', icon: 'pr', keywords: ['github', 'review', 'comments'],
    when: ctx => beside(ctx) && has(CB.prs, 'feedback') && offered('prs'),
    run: () => { CB.rp.show('prs', 'api'); return quiet(CB.prs.feedback()); },
  });
  command({
    id: 'prs.next', title: 'Next PR comment', subtitle: 'The next unresolved comment of the reviewers, at its line', icon: 'pr', keys: 'Alt+F9', keywords: ['github', 'review'],
    when: ctx => beside(ctx) && has(CB.prs, 'next') && offered('prs'),
    run: () => CB.prs.next(),
  });
  command({
    id: 'prs.prev', title: 'Previous PR comment', subtitle: 'The previous unresolved comment of the reviewers', icon: 'pr', keys: 'Alt+Shift+F9', keywords: ['github', 'review'],
    when: ctx => beside(ctx) && has(CB.prs, 'prev') && offered('prs'),
    run: () => CB.prs.prev(),
  });

  // ---- terminals

  // KIND_WORDS name a terminal's kind where it starts a sentence ("Shell terminal · exited"); KIND_MID
  // inside one, in sentence case: shell is no name, Claude and Codex are (Z4-10)
  const KIND_WORDS = { shell: 'Shell', claude: 'Claude', codex: 'Codex' };
  const KIND_MID = { shell: 'shell', claude: 'Claude', codex: 'Codex' };
  // termWhere is where a new terminal shows: the slot the Terminals pane is docked in now.
  function termWhere() {
    const slot = CB.dock && CB.rp && CB.rp.slots && has(CB.dock, 'slotOf') ? CB.dock.slotOf('terminal', CB.rp.place(), CB.rp.slots.key()) : '';
    return slot ? `In the workspace, in the ${slot} slot` : 'In the workspace';
  }
  for (const [kind, priority] of [['shell', 60], ['claude', null], ['codex', null]]) {
    command({
      id: 'term.new.' + kind, title: `New ${KIND_MID[kind]} terminal`, subtitle: () => termWhere(), icon: 'terminal', keywords: ['terminal', 'session', 'tmux', kind],
      when: ctx => !!wsOf(ctx) && has(CB.term, 'newSession'), origins: ['terminal'], ...(priority ? { suggest: { terminal: priority } } : {}),
      run: () => quiet(CB.term.newSession(kind)),
    });
  }
  command({
    id: 'term.clear', title: 'Clear terminal history', subtitle: ctx => `Empties ${ctx.terminal}'s scrollback, which cannot be had back`, icon: 'terminal', keys: 'Ctrl+L', keywords: ['terminal', 'scrollback', 'clear'],
    effect: 'write', writes: ['terminal'], when: ctx => !!ctx.terminal && has(CB.term, 'clear'), origins: ['terminal'], suggest: { terminal: 62 },
    run: ctx => CB.term.clear(ctx.terminal),
  });
  command({
    id: 'term.kill', title: ctx => `Kill ${ctx.terminal}`, subtitle: 'End the session and the programs running in it (5 s to undo)', icon: 'terminal', keywords: ['terminal', 'session', 'end', 'stop'],
    effect: 'write', writes: ['terminal'], when: ctx => !!ctx.terminal && has(CB.term, 'kill'), origins: ['terminal'], suggest: { terminal: 64 },
    run: ctx => quiet(CB.term.kill(ctx.terminal)),
  });

  // ---- workspaces

  const DASH = '#dashboard';
  const tabsNow = () => (has(CB.ws, 'list') ? CB.ws.list() : []);
  // cycleTab shows the workspace tab next to the one shown, the Dashboard's tab among them, as
  // Ctrl+Alt+] and [ do.
  function cycleTab(dir, ctx) {
    const ws = ctx.workspace, shown = ctx.dashboard ? DASH : (ws && ws.stack && ws.stack.parent) || wsOf(ctx) || DASH;
    const next = wbutil.cycle([DASH, ...tabsNow().map(t => t.path)], shown, dir);
    if (next === DASH) CB.ws.showHome(); else if (next) CB.ws.open(next);
  }
  command({
    id: 'ws.open', title: 'Open workspace', subtitle: 'A project without a tab', section: 'Places', icon: 'folder', keywords: ['project', 'workspace', 'switch'],
    when: () => has(CB.ws, 'open') && projectsWithoutTab().length > 0, suggest: { workspace: 75 },
    choices: () => projectsWithoutTab().map(p => ({ id: 'ws:' + p.path, kind: 'workspace', icon: 'folder', title: p.name, subtitle: tilde(p.path), run: () => CB.ws.open(p.path), recent: { kind: 'workspace', ref: p.path, title: p.name, subtitle: tilde(p.path) } })),
  });
  for (const [dir, title, keys] of [[1, 'Next workspace tab', 'Ctrl+Alt+]'], [-1, 'Previous workspace tab', 'Ctrl+Alt+[']]) {
    command({
      id: dir > 0 ? 'ws.next' : 'ws.prev', title, icon: 'view', keys, keywords: ['workspace', 'tab', 'switch'],
      when: () => has(CB.ws, 'list') && tabsNow().length > 0 && typeof wbutil !== 'undefined',
      run: ctx => cycleTab(dir, ctx),
    });
  }
  // the stack of the workspace's ticket (CB.ws.stacks): beside a ticket's space whose stack has
  // groups, a row per group, Switch stack: G4 widget-sync, and one back to the ticket's own space
  // while a group shows, each switching the whole workspace as the stack chip's menu does; Next and
  // Previous stack step through them as Alt+Shift+] and [ do
  function stackHere(ctx) {
    const ws = ctx && ctx.workspace;
    if (!beside(ctx) || !ws || !has(CB.ws, 'stacks') || !has(CB.ws, 'setStack')) return null;
    const parent = ws.stack ? ws.stack.parent : ws.path, groups = safe(() => list(CB.ws.stacks(parent)), []);
    return groups.length ? { parent, key: ws.key || base(parent), group: ws.stack ? ws.stack.group : '', groups } : null;
  }
  const stackName = g => (typeof stackutil !== 'undefined' ? stackutil.stackName(g) : g.id);
  function stackRows(ctx) {
    const h = stackHere(ctx);
    if (!h) return [];
    const rows = h.group ? [{ id: 'stack:', kind: 'command', icon: 'ticket', title: `Switch stack: ${h.key} (ticket)`, subtitle: `The ticket's own space · ${tilde(h.parent)}`, keywords: ['stack', 'group', 'ticket', 'space'], run: () => CB.ws.setStack('', h.parent) }] : [];
    for (const g of h.groups) {
      const on = g.id === h.group;
      rows.push({ id: 'stack:' + g.id, kind: 'command', icon: 'view', title: `Switch stack: ${stackName(g)}`, subtitle: [on ? 'Shown now' : '', g.branch, tilde(g.path)].filter(Boolean).join(' · '),
        keywords: ['stack', 'group', g.branch].filter(Boolean), checked: on, here: on, run: () => CB.ws.setStack(g.id, h.parent) });
    }
    return rows;
  }
  // in a section of their own in the stack's order, the ticket's space first: what was picked last
  // reorders nothing (ranked), so the provider drops the rows the words do not match itself
  provide({ id: 'stacks', section: 'Stack', scope: '>', min: 0, ranked: true, rows: (text, ctx) => stackRows(ctx).filter(r => !text.trim() || !!U.matchRow(text.trim(), r)) });
  for (const [dir, title, keys] of [[1, 'Next stack', 'Alt+Shift+]'], [-1, 'Previous stack', 'Alt+Shift+[']]) {
    command({
      id: dir > 0 ? 'stack.next' : 'stack.prev', title, icon: 'view', keys, keywords: ['stack', 'group', 'switch'],
      subtitle: ctx => { const h = stackHere(ctx); return h ? `${h.key}'s space and its ${h.groups.length} stack group${h.groups.length === 1 ? '' : 's'}, in turn` : ''; },
      when: ctx => !!stackHere(ctx) && has(CB.ws, 'stepStack'),
      run: () => CB.ws.stepStack(dir),
    });
  }
  command({
    id: 'ws.close', title: 'Close workspace tab', subtitle: ctx => `${base(wsOf(ctx))}: its sessions keep running`, icon: 'view', keywords: ['workspace', 'tab'],
    when: ctx => workspaceShown(ctx) && has(CB.ws, 'close'),
    run: ctx => CB.ws.close(wsOf(ctx)),
  });
  command({
    id: 'ws.openMain', title: 'Open main workspace…', subtitle: 'The latest main of the repos you pick, beside an agent that answers how the code works', icon: 'folder', keywords: ['ask', 'main', 'space'],
    effect: 'dialog', when: () => has(CB.askSpace, 'openMain'),
    run: () => quiet(CB.askSpace.openMain()),
  });
  command({
    id: 'ws.openPR', title: 'Open PR workspace…', subtitle: 'A pull request at its head, beside an agent that answers questions about it', icon: 'pr', keywords: ['pull request', 'github', 'ask', 'space'],
    effect: 'dialog', when: () => has(CB.askSpace, 'openPR'),
    run: () => quiet(CB.askSpace.openPR()),
  });
  command({
    id: 'ws.openReview', title: 'Open review workspace…', subtitle: 'A ticket\'s pull requests, a worktree each, beside an agent that answers questions about them', icon: 'pr',
    keywords: ['pull request', 'github', 'review', 'ask', 'space', 'ticket'], effect: 'dialog', when: () => has(CB.askSpace, 'openReview') && wbprofile.feature('github'),
    run: () => quiet(CB.askSpace.openReview()),
  });
  command({
    id: 'ws.runReviewer', title: 'Run reviewer', subtitle: ctx => `Claude reviews ${(askOf(wsOf(ctx)) || {}).key || base(wsOf(ctx))}'s PRs in a terminal at the space's root (${wbprofile.opLabel('reviewPrs')})`, icon: 'pr',
    keywords: ['review', 'pull request', 'claude', 'reviewer', 'ask space'],
    when: ctx => workspaceShown(ctx) && (askOf(wsOf(ctx)) || {}).kind === 'review' && has(CB.askSpace, 'runReviewer'), suggest: { workspace: 70 },
    run: ctx => quiet(CB.askSpace.runReviewer(wsOf(ctx))),
  });
  command({
    id: 'ws.cleanUpLocal', title: 'Clean up this workspace…', subtitle: ctx => `Remove ${base(wsOf(ctx))}'s worktrees and its folder; shows what goes and asks first`, icon: 'folder', keywords: ['clean', 'remove', 'worktree', 'workspace', 'delete'],
    effect: 'dialog', when: ctx => workspaceShown(ctx) && has(CB.dash, 'localCleanable') && CB.dash.localCleanable(wsOf(ctx)), suggest: { workspace: 20 },
    run: ctx => quiet(CB.dash.cleanWorkspace(wsOf(ctx))),
  });
  command({
    id: 'ws.cleanUp', title: 'Clean up space…', subtitle: ctx => `Remove ${base(wsOf(ctx))}'s worktrees and its folder; the clones stay`, icon: 'folder', keywords: ['ask space', 'remove', 'worktree'],
    effect: 'dialog', when: ctx => workspaceShown(ctx) && !!askOf(wsOf(ctx)) && has(CB.askSpace, 'cleanUp'),
    run: ctx => quiet(CB.askSpace.cleanUp(wsOf(ctx))),
  });
  command({
    id: 'project.add', title: 'Add project…', subtitle: 'A folder Workbench lists as a project', icon: 'folder', keywords: ['folder', 'repo', 'workspace'],
    effect: 'dialog', when: () => typeof window.addProjectDialog === 'function',
    run: () => app('addProjectDialog'),
  });

  function projectsWithoutTab() {
    const open = new Set(tabsNow().map(t => t.path));
    return list((appState() || {}).projects).filter(p => p && p.path && !open.has(p.path)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  // ---- the files of the workspace, as Go to file finds them

  const relOf = (path, p) => (p && path.startsWith(p.path + '/') ? path.slice(p.path.length + 1) : path);
  // fileRow is a file of project p as a row; parsed, the query, makes the file it names exactly
  // (path or path:line) its key and gives the line to open at.
  function fileRow(path, p, parsed) {
    const rel = relOf(path, p), where = dirOf(rel) || (p ? p.name : '');
    const exact = !!parsed && parsed.shape === 'path' && (parsed.path === rel || parsed.path === path);
    const line = parsed && parsed.line ? parsed.line - 1 : null, col = parsed && parsed.col ? parsed.col - 1 : 0;
    const row = {
      id: 'file:' + path, kind: 'file', icon: 'file', fileName: base(rel), title: base(rel), subtitle: line != null ? `${where}${where ? ' · ' : ''}line ${line + 1}` : where, keywords: [rel],
      recent: { kind: 'file', ref: path, title: base(rel), subtitle: where },
      verb: 'Open', run: () => openTo(path, line, col), actions: () => fileActions(path, p, line, col),
    };
    if (exact) row.key = parsed.text;
    if (hasTab()) row.alt = { title: 'Open to the side', run: () => openAside(path, line, col) };
    return row;
  }
  // fileActions are what a file's Tab lists: opening it, finding it in the tree, its Copy Path and
  // Open In items as the project tree's menu has them, and Find in Files in its folder.
  function fileActions(path, p, line, col) {
    const rel = relOf(path, p);
    const rows = [
      { id: 'fa:open', kind: 'action', title: 'Open', run: () => openTo(path, line, col) },
      { id: 'fa:side', kind: 'action', title: 'Open to the side', off: hasTab() ? '' : 'No editor is open to split', run: () => openAside(path, line, col) },
      { id: 'fa:locate', kind: 'action', title: 'Select in Project view', keys: 'Alt+F1', run: async () => { await openTo(path, line, col); return quiet(app('locateInTree')); } },
    ];
    if (has(CB.actions, 'copyPathItems')) rows.push(...menuItemRows(safe(() => CB.actions.copyPathItems(path), []), 'fa:copy', 'Copy '));
    if (has(CB.actions, 'openInItems')) rows.push(...menuItemRows(safe(() => CB.actions.openInItems(path), []), 'fa:in', 'Open in '));
    if (has(CB.find, 'open') && rel !== path) rows.push({ id: 'fa:find', kind: 'action', title: 'Find in files in its folder…', subtitle: dirOf(rel) || (p ? p.name : ''), run: () => CB.find.open({ dir: dirOf(rel) }) });
    return rows;
  }
  // recentFiles are the editor's recent files, but the one in front, as rows
  function recentFiles(ctx) {
    const p = project(), s = appState(), here = frontPath(ctx);
    if (!p || !s) return [];
    return list(s.recent).filter(path => path !== here && path.startsWith(p.path + '/')).slice(0, RECENT_FILES).map(path => ({ ...fileRow(path, p, null), icon: 'recent' }));
  }
  const NAME_LINE = /^(.+?):(\d+)(?::(\d+))?$/;
  const ONLY_LINE = /^:(\d+)(?::(\d+))?$/;
  // fileRows are what the / scope and the Files section list: with nothing typed the recent files
  // (Recent Files, Ctrl+E's list); typed, once typing paused, the files GET /api/find answers, in its
  // order (2 characters at least in the All scope); in the / scope a name:line that is no path names
  // the line to open them at, as Go to file took it, and :line alone a line of the file in front.
  function fileRows(text, ctx, signal, parsed) {
    const p = project();
    if (!p || (!beside(ctx) && !parsed.scope)) return [];
    let q = parsed.shape === 'path' ? parsed.path : text, at = parsed;
    if (!q) return parsed.scope === '/' ? recentFiles(ctx).map(r => ({ ...r, section: 'Recent Files' })) : [];
    if (parsed.scope === '/' && ONLY_LINE.test(q)) { const m = ONLY_LINE.exec(q); return [lineRow(ctx, +m[1], +(m[2] || 0), q)]; }
    const nl = parsed.scope === '/' && parsed.shape !== 'path' ? NAME_LINE.exec(q) : null;
    if (nl) { q = nl[1]; at = { ...parsed, line: +nl[2], col: +(nl[3] || 0) }; }
    if (!parsed.scope && q.length < FIND_MIN) return [];
    return sleep(FIND_WAIT, signal).then(() => app('api', 'find', { project: p.id, q }, { signal }))
      .then(found => list(found).filter(x => x && x.rel).map(x => fileRow(p.path + '/' + x.rel, p, at)));
  }
  provide({
    id: 'files', section: 'Files', scope: '/', min: 0, ranked: true, loading: 'Searching files…',
    weight: p => (p.shape === 'path' ? 1.2 : 1),
    rows: fileRows,
    // the empty state's Recent: the editor's last file but the one in front (its last four on a large
    // screen), after the palette's own
    empty: ctx => (beside(ctx) ? { name: 'Recent', title: 'Recent', rows: recentFiles(ctx).slice(0, ctx.roomy ? 4 : 1) } : []),
    kinds: ['file'],
    // another project's file waits for its project to show again
    recall: (r, ctx) => { const p = project(); if (!p || !String(r.ref).startsWith(p.path + '/')) return undefined; return { ...fileRow(r.ref, p, null), here: beside(ctx) && frontPath(ctx) === r.ref }; },
  });

  // knownPath is the file a path typed names (relative to the project, or absolute in it) when the
  // page knows it already, a recent or an open one, '' otherwise
  function knownPath(parsed, p) {
    const want = parsed.path.startsWith('/') ? parsed.path : p.path + '/' + parsed.path.replace(/^\.\//, '');
    const open = path => (CB.files && CB.files.peek(path)) || (has(CB.groups, 'isOpen') && CB.groups.isOpen(path));
    return list((appState() || {}).recent).includes(want) || open(want) ? want : '';
  }
  // The path typed (path or path:line) of a file the page knows answers at once, so that it can be
  // the top hit, which is chosen as a key is typed and never as a server answers; GET /api/find
  // answers the others.
  provide({
    id: 'path', section: 'Files', scope: '/', weight: 1.2,
    rows: (text, ctx, signal, parsed) => {
      const p = project();
      if (!p || parsed.shape !== 'path' || (!beside(ctx) && !parsed.scope)) return [];
      const path = knownPath(parsed, p);
      return path ? [fileRow(path, p, parsed)] : [];
    },
  });

  // Find in files: “…”, beside a workspace: the words typed searched in its files' text by Find in
  // Files (CB.find.open), a fallback of the Ask section beside Ask the agent: …, for words no title
  // matches.
  provide({
    id: 'find', section: 'Ask', fallback: true,
    rows: (text, ctx) => {
      const q = String(text || '').trim(), p = project();
      if (!q || !p || !beside(ctx) || !has(CB.find, 'open')) return [];
      return [{ id: 'find:text', kind: 'action', icon: 'search', title: `Find in files: “${q}”`, subtitle: `The text of ${p.name}'s files`, keys: 'Mod+Shift+F', verb: 'Find', run: () => CB.find.open({ query: q }) }];
    },
  });

  // ---- a line of the file in front

  // lineRow goes to a 1-based line (and column) of the file in front, the last one past its end; key
  // is what was typed for it
  function lineRow(ctx, want, col, key) {
    const path = frontPath(ctx);
    if (!path) return { id: 'line:go', kind: 'action', icon: 'line', title: 'Go to line', off: 'No file is open' };
    const f = CB.files && CB.files.peek(path), n = f && f.model ? f.model.getLineCount() : 0;
    const line = n ? Math.min(want, n) : want;
    return {
      id: 'line:go', kind: 'action', icon: 'line', key, verb: 'Go',
      title: `Go to line ${line}${col ? `, column ${col}` : ''}`, subtitle: `${base(path)}${n ? ` · ${n} lines` : ''}`,
      run: () => openTo(path, Math.max(0, line - 1), Math.max(0, col - 1)),
    };
  }
  provide({
    id: 'line', section: 'Line', scope: ':', all: false, ranked: true,
    rows: (text, ctx, signal, parsed) => {
      if (!frontPath(ctx)) return [lineRow(ctx, 0, 0, '')];
      if (parsed.shape !== 'line') return [{ id: 'line:go', kind: 'action', icon: 'line', title: 'Go to line', off: 'Type a line number, or line:column' }];
      return [lineRow(ctx, parsed.line, parsed.col, parsed.text)];
    },
  });

  // ---- symbols: the file's outline (Structure), then the workspace's (gopls)

  const SYMBOL_KINDS = { 5: 'class', 6: 'method', 7: 'property', 8: 'field', 10: 'enum', 11: 'interface', 12: 'function', 13: 'variable', 14: 'constant', 23: 'struct', 26: 'type parameter' };
  // symbolRow is a symbol as a row: the file's own lifted by context, as the editor in front is where
  // the palette was opened; picking one keeps its file among the recents.
  function symbolRow(s, path, own, p) {
    const rel = relOf(path, p);
    const where = own ? [SYMBOL_KINDS[s.kind], s.detail].filter(Boolean).join(' · ') : [s.container, rel].filter(Boolean).join(' · ');
    return {
      id: `sym:${path}:${s.line}:${s.char || 0}`, kind: 'symbol', icon: 'symbol', title: s.name, subtitle: String(where).slice(0, 160), context: own ? 150 : 0,
      keywords: s.container ? [s.container] : undefined, verb: 'Go to',
      recent: { kind: 'file', ref: path, id: 'file:' + path, title: base(rel), subtitle: dirOf(rel) },
      run: () => openTo(path, s.line, s.char || 0),
      alt: { title: 'Open to the side', run: () => openAside(path, s.line, s.char || 0) },
      actions: () => [
        { id: 'sa:go', kind: 'action', title: 'Go to', run: () => openTo(path, s.line, s.char || 0) },
        { id: 'sa:side', kind: 'action', title: 'Open to the side', run: () => openAside(path, s.line, s.char || 0) },
        { id: 'sa:usages', kind: 'action', title: 'Find usages', keys: 'Ctrl+G', run: async () => { await openTo(path, s.line, s.char || 0); if (has(CB.actions, 'run')) quiet(CB.actions.run('cb.findUsages')); } },
      ],
    };
  }
  // shortName is a symbol's name after its receiver, as a Go method is outlined: "(*Server).Count" is
  // Count
  const shortName = n => { const s = String(n || ''); return s.slice(s.lastIndexOf('.') + 1); };
  // outlineRows are the outline's symbols the query matches, in the outline's order and indented by
  // their depth, each found by its name after its receiver too; the one File Structure picks
  // (apputil.structureBest: the name typed in its case, a method's after its receiver, then a name it
  // starts) preferred, so that it is the row Enter runs, when it is named or started so.
  function outlineRows(syms, text, f, p) {
    const q = String(text || '').trim(), fq = q.toLowerCase();
    const shown = list(syms).filter(s => s && s.name && (!q || U.match(q, s.name) || U.match(q, shortName(s.name))));
    const best = q && typeof apputil !== 'undefined' ? apputil.structureBest(shown.map(s => s.name), q) : -1;
    const starts = s => !!s && (s.name.toLowerCase().startsWith(fq) || shortName(s.name).toLowerCase().startsWith(fq));
    return shown.map((s, i) => ({ ...symbolRow(s, f.path, true, p), section: 'Structure', key: shortName(s.name), indent: s.depth || 0, prefer: i === best && starts(s) }));
  }
  // fileSymbols are the outline of the file in front, as File Structure listed it: the one the editor
  // keeps of its text as it is, else gopls's of it now; with nothing typed and none to list, a row
  // saying why
  function fileSymbols(text, ctx) {
    const path = frontPath(ctx), f = path && CB.files ? CB.files.peek(path) : null, p = project();
    const none = why => (text ? [] : [{ id: 'sym:none', kind: 'action', icon: 'symbol', title: f ? `The symbols of ${base(f.path)}` : 'The symbols of the file', off: why }]);
    if (!f) return none('No file is open');
    const kept = f.symbols && f.model && f.symbols.version === f.model.getVersionId() ? list(f.symbols.list) : null;
    const rows = syms => { const out = outlineRows(syms, text, f, p); return out.length ? out : none('None found (gopls may still be loading)'); };
    if (kept && kept.length) return rows(kept);
    if (f.language === 'go' && has(CB.actions, 'gopls')) return CB.actions.gopls(f, 'symbols', {}).then(rows, () => rows(kept));
    return rows(kept);
  }
  provide({
    id: 'symbols', section: 'Structure', scope: '@', all: false, min: 0, ranked: true, loading: 'Reading the file\'s symbols…',
    rows: fileSymbols,
  });
  // the workspace's symbols in gopls's order, the project's own before those of the modules and the
  // standard library, as Go to symbol listed them
  provide({
    id: 'wsymbols', section: 'Symbols', scope: '@', all: false, min: 1, ranked: true, loading: 'Searching the workspace\'s symbols…',
    rows: (text, ctx, signal) => {
      const p = project();
      if (!p || !beside(ctx)) return [];
      const own = x => x.path.startsWith(p.path + '/');
      return sleep(WSYM_WAIT, signal).then(() => app('api', 'wsymbols', { project: p.id, q: text }, { signal })).then(found => {
        const syms = list(found).filter(x => x && x.name && x.path);
        return [...syms.filter(own), ...syms.filter(x => !own(x))].map(x => symbolRow(x, x.path, false, p));
      }, err => {
        // a gopls that is not installed is said in one plain line, here and in the status bar, never as the raw fork/exec error
        const missing = paletteutil.goplsMissing(err && err.message);
        if (!missing) throw err;
        CB.goplsMissing = missing;
        app('updateStatusBar');
        // the row says what is wrong, its dim half the fix: neither is cut
        const [what, fix] = missing.split(': run ');
        throw Object.assign(new Error(missing), { title: what.replace(/^Workspace symbols/, 'Symbols'), sub: fix || '' });
      });
    },
  });

  // ---- text: the lines of the files that hold the words typed (git grep, as Find in Files)

  // textRow is a matching line: its text, where it is, opened at the match
  function textRow(m, p) {
    const at = `${m.rel}:${m.line + 1}`;
    const row = {
      id: `text:${m.path}:${m.line}:${m.col || 0}`, kind: 'file', icon: 'line', fixedSub: true, title: String(m.text || '').trim().slice(0, 240) || base(m.rel), subtitle: at,
      keywords: [at], verb: 'Open',
      recent: { kind: 'file', ref: m.path, id: 'file:' + m.path, title: base(m.rel), subtitle: dirOf(m.rel) },
      run: () => openTo(m.path, m.line, m.col || 0), actions: () => fileActions(m.path, p, m.line, m.col || 0),
    };
    if (hasTab()) row.alt = { title: 'Open to the side', run: () => openAside(m.path, m.line, m.col || 0) };
    return row;
  }
  // textRows are the lines GET /api/findinfiles finds for the words typed, once typing paused, in
  // its order, the first 50, then Find in Files on them, which lists every one with its options
  function textRows(text, ctx, signal) {
    const p = project(), q = String(text || '').trim();
    if (!p) return [{ id: 'text:none', kind: 'action', icon: 'search', title: 'Search the text of the files', off: 'No project is open' }];
    if (q.length < TEXT_MIN) return [{ id: 'text:none', kind: 'action', icon: 'search', title: `Search the text of ${p.name}'s files`, off: 'Type two characters or more' }];
    return sleep(TEXT_WAIT, signal).then(() => app('api', 'findinfiles', { project: p.id, q }, { signal })).then(res => {
      const matches = list(res && res.matches), rows = matches.slice(0, TEXT_ROWS).map(m => textRow(m, p));
      const more = matches.length > TEXT_ROWS || !!(res && res.truncated);
      if (!matches.length) rows.push({ id: 'text:nothing', kind: 'message', title: `No line of ${p.name}'s files holds “${q}”` });
      if (has(CB.find, 'open')) {
        rows.push({ id: 'text:all', kind: 'action', icon: 'search', title: `Find in files: “${q}”`, subtitle: more ? `More than ${TEXT_ROWS} lines hold it: every one, with the search's options` : 'In the Find tab, with the search\'s options',
          keys: 'Mod+Shift+F', verb: 'Find', run: () => CB.find.open({ query: q }) });
      }
      return rows;
    });
  }
  provide({
    id: 'text', section: 'Text', scope: '%', all: false, min: 0, ranked: true, loading: 'Searching the files\' text…',
    rows: textRows,
  });

  // ---- places: the workspaces

  // place describes a workspace: what it is (a ticket's workspace, a PR, review or main space, a task space,
  // a project), its title and the words it is found by, from its tab (CB.ws.list()) and its project.
  function place(path, t, p) {
    const ask = askOf(path), key = keyOf(path), data = dashData();
    const name = (p && p.name) || (t && t.name) || base(path);
    const state = t ? (t.state === 'pending' ? (t.cleaned ? 'gone' : 'being created') : t.state === 'gone' ? 'gone' : 'open tab') : '';
    if (ask && typeof askspaceutil !== 'undefined') {
      const s = askspaceutil.spaceOf(ask);
      if (s.kind === askspaceutil.PR) return { kind: 'PR space', icon: 'pr', title: `${s.ref || name}${s.title ? '  ' + s.title : ''}`, key: s.url, crumb: s.ref || name, state, ask, ticket: key, words: [s.ref, s.url, s.title, name, 'pr', 'pull request'] };
      if (s.kind === askspaceutil.REVIEW) {
        const refs = list(s.prs).map(pr => pr.ref).filter(Boolean);
        return { kind: 'Review space', icon: 'pr', title: name, crumb: name, state, ask, ticket: key || s.key || '', words: [s.key, name, ...refs, 'review'], what: (refs.length ? refs : s.repos).join(', ') };
      }
      return { kind: 'Main space', icon: 'folder', title: name, crumb: name, state, ask, ticket: '', words: [...s.repos, 'main', 'ask'], what: s.repos.length ? `the latest main of ${s.repos.join(', ')}` : '' };
    }
    if (isTask(path)) {
      const title = has(CB.ws, 'taskTitle') ? CB.ws.taskTitle(path) : '';
      return { kind: 'Task space', icon: 'today', title: title || name, crumb: name, state, ticket: '', words: [name, title, 'task'] };
    }
    if (key) {
      const title = typeof wbutil !== 'undefined' ? wbutil.ticketTitle(data, key) : '';
      return { kind: 'Workspace', icon: 'ticket', title: `${key}${title ? '  ' + title : ''}`, key, crumb: key, state, ticket: key, words: [key, title, name] };
    }
    return { kind: 'Project', icon: 'folder', title: name, crumb: name, state, ticket: '', words: [name] };
  }

  // TOOLS are the tools a workspace's Tab lists, shown once the workspace shows: [tool, title, keys,
  // whether it applies to a place at a path]; Stacks to a ticket's workspace whose stack has groups
  // (CB.ws.stacks)
  const TOOLS = [
    ['ticket', 'Ticket', 'Alt+2', pl => !!pl.ticket],
    ['plan', 'Plan', 'Alt+3', pl => !!pl.ticket && !pl.ask],
    ['artifacts', 'Artifacts', 'Alt+4', pl => !!pl.ticket && !pl.ask],
    ['rounds', 'Rounds', 'Alt+6', pl => !!pl.ticket && !pl.ask],
    ['prs', 'PRs', '', pl => !!pl.ticket || pl.kind === 'PR space' || pl.kind === 'Review space'],
    ['stacks', 'Stacks', 'Alt+5', (pl, path) => !!pl.ticket && has(CB.ws, 'stacks') && CB.ws.stacks(path).length > 0],
    ['env', 'Env', 'Alt+7', () => true],
    ['walkthrough', 'Walkthrough', '', () => true],
  ];
  // showTool shows a workspace, then one of its tools, once that offers itself there (the workspace's
  // project may still be loading), the tool taking the keyboard as its strip button gives it.
  function showTool(path, tab) {
    if (path && has(CB.ws, 'open')) CB.ws.open(path);
    const t0 = Date.now();
    const go = () => {
      const T = CB.rpTabs && CB.rpTabs[tab];
      if (T && has(T, 'offered') && !T.offered() && Date.now() - t0 < TOOL_WAIT) { setTimeout(go, 100); return; }
      CB.rp.show(tab, 'api');
      const pane = document.querySelector(`#rpanel .rp-body[data-rp-pane="${tab}"]`);
      if (pane && !pane.contains(document.activeElement)) pane.focus({ preventScroll: true });
    };
    go();
  }
  // workspaceActions are what a workspace's Tab lists: showing it, with its terminal or its agent, its
  // tools, its review, the tab menu's items that apply (Pull in latest main…, Close Tab, Clean Up
  // Space…) and Copy Path.
  function workspaceActions(path, pl, tab) {
    const open = () => CB.ws.open(path);
    const rows = [
      { id: 'wa:show', kind: 'action', title: 'Show', run: open },
      { id: 'wa:terminal', kind: 'action', title: 'Terminal', keys: 'Alt+F12', run: () => { open(); if (has(CB.term, 'open')) CB.term.open(); } },
      { id: 'wa:agent', kind: 'action', title: 'Agent', subtitle: 'Ask about this workspace', run: () => { open(); if (has(CB.agent, 'open')) CB.agent.open(); } },
    ];
    for (const [tool, title, keys, applies] of TOOLS) if (applies(pl, path)) rows.push({ id: 'wa:' + tool, kind: 'action', title, keys, run: () => showTool(path, tool) });
    if (has(CB.reviewMode, 'start')) rows.push({ id: 'wa:review', kind: 'action', title: 'Review changes', run: () => quiet(CB.reviewMode.start(path)) });
    if (has(CB.reviewMode, 'submit') && reviews()) rows.push({ id: 'wa:submit', kind: 'action', title: 'Send round…', effect: 'dialog', run: () => { if (pl.ask) open(); return quiet(CB.reviewMode.submit(path)); } });
    if (has(CB.pullMain, 'applies') && CB.pullMain.applies(path)) rows.push({ id: 'wa:pull', kind: 'action', title: 'Pull in latest main…', effect: 'dialog', run: () => quiet(CB.pullMain.open(path)) });
    if (tab && has(CB.ws, 'close')) rows.push({ id: 'wa:close', kind: 'action', title: 'Close tab', subtitle: 'Its sessions keep running', run: () => CB.ws.close(path) });
    if (has(CB.dash, 'localCleanable') && CB.dash.localCleanable(path)) rows.push({ id: 'wa:cleanws', kind: 'action', title: 'Clean up…', subtitle: 'Shows what it removes and asks first', effect: 'dialog', run: () => quiet(CB.dash.cleanWorkspace(path)) });
    if (pl.ask && has(CB.askSpace, 'cleanUp')) rows.push({ id: 'wa:clean', kind: 'action', title: 'Clean up space…', subtitle: 'Remove its worktrees and its folder; the clones stay', effect: 'dialog', run: () => quiet(CB.askSpace.cleanUp(path)) });
    rows.push({ id: 'wa:copy', kind: 'action', title: 'Copy path', subtitle: tilde(path), run: () => copy(path, 'path') });
    return rows;
  }
  function workspaceRow(path, t, p, ctx) {
    const pl = place(path, t, p);
    // a project is told apart by where it is; a ticket's, a task's or a PR's space by its key, so the
    // home path every one of them shares is left out
    const subtitle = [pl.kind, pl.what, pl.state, pl.kind === 'Project' ? tilde(path) : ''].filter(Boolean).join(' · ');
    const row = {
      id: 'ws:' + path, kind: 'workspace', icon: pl.icon, title: pl.title, subtitle, keywords: pl.words.filter(Boolean), same: keyOf(path) ? 'ticket:' + keyOf(path) : '',
      here: beside(ctx) && wsOf(ctx) === path, verb: 'Show',
      recent: { kind: 'workspace', ref: path, title: pl.title, subtitle },
      run: () => CB.ws.open(path),
      alt: { title: 'With its terminal', run: () => { CB.ws.open(path); if (has(CB.term, 'open')) CB.term.open(); } },
      actions: () => workspaceActions(path, pl, t),
    };
    if (pl.key) row.key = pl.key;
    row.crumb = pl.crumb;
    return row;
  }
  // places lists the workspaces: the tabs in strip order, then the projects without one
  function places() {
    const projects = list((appState() || {}).projects), seen = new Set(), out = [];
    for (const t of tabsNow()) { if (seen.has(t.path)) continue; seen.add(t.path); out.push([t.path, t, projects.find(p => p.path === t.path) || null]); }
    for (const p of projects) if (p && p.path && !seen.has(p.path)) { seen.add(p.path); out.push([p.path, null, p]); }
    return out;
  }
  // placeRows are the workspaces as rows, made again only when the projects, the tabs, the Board's
  // data or the palette's context change, not on every keystroke: a workspace's ticket is looked up
  // among every ticket of the Board.
  let placeMemo = { key: [], rows: [] };
  function placeRows(ctx) {
    const s = appState();
    const key = [ctx, s && s.projects, dashData(), tabsNow().map(t => [t.path, t.state, t.name, !!t.cleaned].join('\n')).join('\n\n')];
    if (key.some((k, i) => k !== placeMemo.key[i])) placeMemo = { key, rows: places().map(([path, t, p]) => workspaceRow(path, t, p, ctx)) };
    return placeMemo.rows;
  }
  // workspaceRows are the workspaces as rows, and for a PR link typed whose PR has no space open, the
  // row that opens one
  function workspaceRows(text, ctx, signal, parsed) {
    if (!has(CB.ws, 'open')) return [];
    // with nothing typed the ones that need you lead (paletteutil.placesOrder), read fresh each time
    const home = text ? null : homeOrder();
    const rows = text ? placeRows(ctx) : placeRows(ctx).map(r => ({ ...r, you: needsYou(r.id.slice(3), home) }));
    if (parsed && parsed.shape === 'pr' && has(CB.askSpace, 'openPR') && !rows.some(r => r.key === parsed.pr.url)) {
      const url = parsed.pr.url, t = typeof askspaceutil !== 'undefined' ? askspaceutil.target(url) : null, ref = t ? t.ref : `${parsed.pr.repo}#${parsed.pr.number}`;
      return [...rows, { id: 'pr-open:' + url, kind: 'action', icon: 'pr', title: `Open PR workspace for ${ref}…`, subtitle: 'Its head in a worktree, beside an agent to ask about it', key: parsed.text, effect: 'dialog', run: () => quiet(CB.askSpace.openPR(url)) }];
    }
    return rows;
  }
  provide({
    id: 'workspaces', section: 'Places', scope: '~', min: 0, // ~ alone lists them all
    rows: workspaceRows,
    kinds: ['workspace'],
    recall: (r, ctx) => {
      const projects = list((appState() || {}).projects), t = tabsNow().find(x => x.path === r.ref) || null, p = projects.find(x => x.path === r.ref) || null;
      if (t || p) return workspaceRow(r.ref, t, p, ctx);
      // not a project or a tab: gone once the projects are known
      return projects.length ? null : undefined;
    },
  });

  // ---- places: the terminals

  let terms = { at: 0, list: null, ask: null };
  const termsFresh = () => !!terms.list && Date.now() - terms.at < TERM_FRESH;
  // loadTerms reads the sessions Workbench runs (GET /api/sessions), one request at a time, kept
  // TERM_FRESH.
  function loadTerms() {
    if (termsFresh()) return Promise.resolve(terms.list);
    if (!terms.ask) {
      terms.ask = Promise.resolve(app('api', 'sessions')).then(l => { terms = { at: Date.now(), list: list(l), ask: null }; return terms.list; },
        err => { terms.ask = null; throw err; });
    }
    return terms.ask;
  }
  // refreshTerms reads the sessions again behind the list shown, which the palette draws again with
  const refreshTerms = () => loadTerms().then(() => CB.palette.refresh('terminals'), () => {});

  // termActions are what a terminal's Tab lists, as its tab menu has them: Show, Clear History, Resume
  // or Restart Claude for a claude that exited, Kill session…, Copy name.
  function termActions(s) {
    const rows = [{ id: 'ta:show', kind: 'action', title: 'Show', keys: 'Alt+F12', run: () => quiet(CB.term.show(s.name)) }];
    if (has(CB.term, 'clear')) rows.push({ id: 'ta:clear', kind: 'action', title: 'Clear history', subtitle: 'Empties its scrollback, which cannot be had back', keys: 'Ctrl+L', effect: 'write', writes: ['terminal'], run: () => CB.term.clear(s.name) });
    if (s.dead && s.kind === 'claude' && has(CB.term, 'resume')) {
      rows.push({ id: 'ta:resume', kind: 'action', title: 'Resume Claude', subtitle: 'Claude again in this session, on its conversation', effect: 'write', writes: ['terminal'], run: () => quiet(CB.term.resume(s.name)) });
      rows.push({ id: 'ta:restart', kind: 'action', title: 'Restart Claude', subtitle: 'Claude again in this session, in a new conversation', effect: 'write', writes: ['terminal'], run: () => quiet(CB.term.restart(s.name)) });
    }
    if (has(CB.term, 'kill')) rows.push({ id: 'ta:kill', kind: 'action', title: 'Kill session', subtitle: 'Ends it and the programs running in it (5 s to undo)', effect: 'write', writes: ['terminal'], run: () => quiet(CB.term.kill(s.name)) });
    rows.push({ id: 'ta:copy', kind: 'action', title: 'Copy name', subtitle: s.name, run: () => copy(s.name, 'session name') });
    return rows;
  }
  function termRow(s, ctx) {
    const label = typeof dashutil !== 'undefined' ? dashutil.sessionLabel(s) : s.name;
    const ws = s.workspace || '';
    const what = [s.role === 'ticket' ? 'Ticket session' : `${KIND_WORDS[s.kind] || 'Terminal'} terminal`, s.dead ? 'exited' : '', s.title && s.title !== label ? s.title : '', ws ? tilde(ws) : ''].filter(Boolean).join(' · ');
    const row = {
      id: 'term:' + s.name, kind: 'terminal', icon: 'terminal', title: label === s.name ? label : `${label}  ${s.name}`, subtitle: what, key: s.name,
      keywords: [s.name, s.kind, s.ticket, base(ws), 'terminal'].filter(Boolean),
      context: ws && ws === wsOf(ctx) ? 100 : 0, here: !!ctx && ctx.origin === 'terminal' && ctx.terminal === s.name, verb: 'Show',
      recent: { kind: 'terminal', ref: s.name, title: label, subtitle: what },
      run: () => quiet(CB.term.show(s.name)), actions: () => termActions(s),
    };
    if (ctx && ctx.dashboard) row.alt = { title: 'Beside the Board', run: () => quiet(CB.term.show(s.name, { keepDashboard: true })) };
    return row;
  }
  provide({
    id: 'terminals', section: 'Places', scope: '~', min: 0, loading: 'Reading the terminals…',
    rows: (text, ctx) => {
      if (!has(CB.term, 'show')) return [];
      if (!terms.list) return loadTerms().then(l => l.map(s => termRow(s, ctx)));
      if (!termsFresh()) refreshTerms();
      return terms.list.map(s => termRow(s, ctx));
    },
    // the sessions are read as the palette opens, so that typing finds them at once
    empty: () => { if (has(CB.term, 'show')) loadTerms().catch(() => {}); return []; },
    kinds: ['terminal'],
    recall: (r, ctx) => {
      if (!has(CB.term, 'show')) return undefined;
      const s = terms.list && terms.list.find(x => x.name === r.ref);
      if (s) return termRow(s, ctx);
      if (termsFresh()) return null;
      return { ...termRow({ name: r.ref }, ctx), title: r.title || r.ref, subtitle: r.subtitle || '' }; // as last seen, until the list says
    },
  });
})();
