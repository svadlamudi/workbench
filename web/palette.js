'use strict';
// palette.js: the ⌘K palette (CB.palette), one input that searches and runs everything: the
// registry of commands and item providers, the dialog with its sections, rows, drill-down into a
// row's actions or choices and arguments, its keys, the ⌘K and ⌘⇧P chords (CB.chords, so they run
// before Monaco, xterm and app.js's shortcuts), the ⌘K button of the workspace strip, the context it
// was opened in, the recents, the providers' runs (debounced, aborted when superseded, late answers
// dropped) and the live region. The built-in commands are palettecmds.js's; the ranking, matching
// and keys are paletteutil.js's. The keys that search open it on a scope: app.js's Go to file,
// Recent Files, Go to symbol, File Structure and double Shift, palette-ide-nav.js's F1 in an editor.
//
// A command is something to do; CB.palette.register(command) answers {dispose()}:
//   id         unique and stable: recents and tests name it (its row's id is 'cmd:' + id)
//   title      a string, or ctx => string for the profile's words
//   subtitle   optional, the same: the second line (a write's: what it writes, in words)
//   keywords   optional: more words it is found by
//   section    where it lists in the All scope: 'Commands' (default) or 'Places'; every command
//              lists in the > scope, the Places ones in ~ too
//   icon       one of ICONS' names
//   keys       optional: the shortcut that does the same elsewhere, as wbutil.keyLabel takes it
//              ('Mod+Shift+F', 'Alt+F12', 'T'; a chord as 'Mod+K Mod+C'): shown, never bound
//   when       optional ctx => bool: whether it applies now, asked on every render
//   here       optional ctx => bool: it is where the palette was opened (left out of Recent)
//   origins    optional: the origins it is likely wanted from ('editor', 'terminal', 'board',
//              'today', 'queue', 'panel', 'workspace'), which lift it by context there
//   suggest    optional: the origins whose empty state suggests it, a list or {origin: priority}
//              (lower first; the default 50, the built-in ones 80 and up)
//   recent     optional false: never kept among the recents nor lifted by them, as a write is not
//              (a layout reset: Reset pane sizes, Reset pane layout)
//   effect     'read' (default), 'dialog' (opens the app's own dialog, which asks; its title ends in
//              "…") or 'write' (writes at once, as its button does)
//   writes     with 'write': what it writes, ['ledger', 'Jira', 'GitHub', 'terminal'], its mark
//   arg        optional {prompt, says, text}: a text it asks for first (the placeholder, the line
//              saying what Enter does, the text to start from); run gets it
//   choices    optional ctx => rows: listed instead of running (Theme, Move to)
//   actions    optional ctx => rows: what Tab lists
//   alt        optional {title, run(ctx)}: ⌘Enter, named in the footer
//   verb       optional: what the footer says Enter does ('Run' for a command)
//   run        (ctx, text) => …: what it does, the function the button or key calls
//
// A provider finds things; CB.palette.provide(provider) answers {dispose()}:
//   id, section   its rows list under section ('Places', 'Tickets', 'Files', 'Jira', 'Ask', …)
//   scope         the prefix that narrows the palette to it ('>', '#', '/', '@', ':', '~', '?');
//                 every provider lists in the All scope too, unless all: false
//   weight        a number or (parsed, ctx) => number, 0.8–1.2, its rows' match is multiplied by
//   min           characters typed before it is asked (default 1; 0 asks it with an empty scope)
//   wait          ms of no typing before it is asked (server searches)
//   rows          (text, ctx, signal, parsed) => rows or a promise of them; signal aborts when a
//                 newer query supersedes it; a rejection shows one row, err.title or "<section>
//                 failed: <message>", Enter asking again when err.retry
//   ranked        its rows come in their own order (the server's): kept, matched only for bolding
//   fallback      its rows always show, after every row that matches (Ask the agent: …, which
//                 scores nothing for the query it repeats), never as the top hit, and are the active
//                 row only while nothing that matches is listed; in its own scope they are what was
//                 asked for, not "nothing found"
//   empty         optional ctx => rows or {name, title, rows} or a list of them: its sections of the
//                 empty state, by name: 'Recent', 'This ticket', 'Needs you', 'Suggested'
//   kinds, recall the recents' kinds it makes rows of again: recall(recent, ctx) answers the row,
//                 null when its thing is gone (the recent is dropped), undefined when not known yet
//   loading       optional: its loading row's words ('Searching Jira…')
//
// A row, as providers, actions and choices give them:
//   {id, kind, title, subtitle, icon, keywords, key, keys, section, effect, writes, off, checked,
//    context (0–150), here, run(ctx, text), alt: {title, run}, actions(ctx), choices(ctx), arg,
//    crumb, verb, indent (an outline's depth), prefer (the row Enter runs among those that match),
//    recent: {kind, ref, id?, title?}}
// id is unique and stable across redraws (the active row is kept by it): 'cmd:<id>', 'view:<id>',
// 'tool:<id>', 'ws:<path>', 'file:<path>', 't:<KEY>', 'j:<KEY>', 'term:<name>', 'chat:<id>'. key
// is what an exact match names (a ticket's key, a link). off says why it cannot run now (dimmed;
// Enter does nothing). recent is what the recents keep of it (none for a write: a write's recent,
// when given, names with its id the item it acted on). A row's run never gets the key or click that
// ran it: the palette closes first, gives the keyboard back, then runs it.
//
// CB.palette.open({scope, query, origin}), close(), isOpen(), context() (the ctx of the palette
// open, null when closed), refresh(providerId?) (draws again, asking that provider anew), state()
// ({scope, query, levels, active, rows} for the tests). ctx: {origin, mac, editor, terminal, place,
// view, dashboard, workspace, ticket, opener}, taken as ⌘K is pressed.

(() => {
  const CB = window.CB;
  if (!CB || typeof paletteutil === 'undefined') { console.error('palette.js: load it after app.js and paletteutil.js'); return; }
  const U = paletteutil;
  const MAC = CB.actions && typeof CB.actions.isMac === 'boolean' ? CB.actions.isMac : /Mac|iPhone|iPad/.test(navigator.platform || '') || /Mac OS X/.test(navigator.userAgent || '');
  const EFFECTS = ['read', 'dialog', 'write'];
  const ROOMY_MQ = '(min-width: 1800px) and (min-height: 1000px)'; // palette.css's large screen
  const ORIGINS = ['editor', 'terminal', 'board', 'today', 'queue', 'panel', 'workspace'];
  const STORE_KEY = 'palette.recent';
  const LIVE_WAIT = 400;   // ms after typing stops before the live region says what was found
  const CLICK_GUARD = 400; // ms in which a click after a run is that gesture's second click
  const PAGE = 8;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const report = err => console.error(err);
  const safe = (fn, d) => { try { return fn(); } catch (err) { report(err); return d; } };
  const list = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
  const text = (v, ctx) => (typeof v === 'function' ? String(safe(() => v(ctx), '') ?? '') : v == null ? '' : String(v));
  const isPromise = v => !!v && typeof v.then === 'function';
  // keyText shows a key spec the one way shortcuts are written (wbutil.keyLabel)
  const keyText = spec => wbutil.keyLabel(spec, MAC);
  const recentStore = {
    get: () => { const v = typeof store !== 'undefined' ? store.get(STORE_KEY, []) : []; return Array.isArray(v) ? v : []; },
    set: v => { if (typeof store !== 'undefined') store.set(STORE_KEY, v); },
  };

  const svg = body => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  // ICONS are the rows' glyphs, by name
  const ICONS = {
    command: svg('<path d="M4.5 6l3 2.5-3 2.5M8.5 11.5h3"/><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/>'),
    search: svg('<circle cx="7" cy="7" r="4.6"/><path d="M10.4 10.4l3.6 3.6"/>'),
    you: '<span class="st" data-st="you"></span>', // the app's own needs-you dot (shell.css)
    home: svg('<path d="M2.5 7.5L8 3l5.5 4.5V13.5h-11z"/><path d="M6.5 13.5V10h3v3.5"/>'),
    view: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M1.5 6h13M6 6v7.5"/>'),
    board: svg('<rect x="1.5" y="2.5" width="3.6" height="11" rx="1"/><rect x="6.2" y="2.5" width="3.6" height="7" rx="1"/><rect x="10.9" y="2.5" width="3.6" height="9" rx="1"/>'),
    today: svg('<rect x="1.5" y="3" width="13" height="11" rx="1.5"/><path d="M1.5 6.5h13M5 1.5v3M11 1.5v3"/>'),
    queue: svg('<path d="M3 4h10M3 8h10M3 12h6"/>'),
    tool: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M10 2.5v11"/>'),
    terminal: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M4.5 6l2 2-2 2M8.5 10.5h3"/>'),
    ticket: svg('<path d="M1.5 4h13v2.4a1.6 1.6 0 000 3.2V12h-13V9.6a1.6 1.6 0 000-3.2z"/><path d="M10.5 4.6v6.8" stroke-dasharray="1.3 1.4"/>'),
    file: svg('<path d="M3.5 1.5h6l3 3v10h-9z"/><path d="M9.5 1.5v3h3"/>'),
    folder: svg('<path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z"/>'),
    agent: svg('<path d="M7 1.8l1.25 3.45L11.7 6.5 8.25 7.75 7 11.2 5.75 7.75 2.3 6.5l3.45-1.25z"/><path d="M12.2 10.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55z"/>'),
    ask: svg('<path d="M2.5 3.5h11v7.5H8l-3 2.5v-2.5H2.5z"/><path d="M6.6 6a1.5 1.5 0 112 1.4c-.4.2-.6.5-.6.9M8 9.4v.1"/>'),
    pr: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5M9 3l-1.5 1.5L9 6"/>'),
    refresh: svg('<path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/>'),
    theme: svg('<circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11A5.5 5.5 0 008 2.5z" fill="currentColor"/>'),
    keyboard: svg('<rect x="1.5" y="4" width="13" height="8.5" rx="1.5"/><path d="M4 7h1M7 7h1M10 7h2M4 9.7h8"/>'),
    settings: svg('<path d="M6.9 1.5h2.2l.4 1.9 1.3.7 1.8-.7 1.1 1.9-1.5 1.3v1.5l1.5 1.3-1.1 1.9-1.8-.7-1.3.7-.4 1.9H6.9l-.4-1.9-1.3-.7-1.8.7-1.1-1.9 1.5-1.3V6.6L2.3 5.3l1.1-1.9 1.8.7 1.3-.7z"/><circle cx="8" cy="8" r="2"/>'),
    panel: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M9.5 2.5v11"/>'),
    changes: svg('<path d="M8 2.5v6M5 5.5h6M5 12.5h6"/>'),
    plan: svg('<path d="M3.5 1.5h6l3 3v10h-9z"/><path d="M5.5 7.5h5M5.5 10h5M5.5 12.5h3"/>'),
    image: svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><circle cx="5.5" cy="6.3" r="1.3"/><path d="M2 12l3.6-3.4 2.4 2.2 2.6-3 3.4 4.2"/>'),
    env: svg('<rect x="2" y="2.5" width="12" height="4.5" rx="1"/><rect x="2" y="9" width="12" height="4.5" rx="1"/><path d="M4.6 4.75h.01M4.6 11.25h.01M8 4.75h3.5M8 11.25h3.5"/>'),
    stack: svg('<rect x="1.5" y="2" width="9" height="3.5" rx="1"/><rect x="3.5" y="7" width="9" height="3.5" rx="1"/><rect x="5.5" y="12" width="9" height="3" rx="1"/>'),
    walk: svg('<circle cx="3.5" cy="12.5" r="1.8"/><circle cx="12.5" cy="3.5" r="1.8"/><path d="M5.2 12.5h4.3a2.5 2.5 0 000-5h-3a2.5 2.5 0 010-5h4.3"/>'),
    scope: svg('<path d="M3 5.5h10M3 10.5h10M6.5 2.5l-1.5 11M11 2.5l-1.5 11"/>'),
    recent: svg('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2.2 1.4"/>'),
    line: svg('<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>'),
    symbol: svg('<path d="M5.5 2.5c-1.5 0-2 .8-2 2v1.5c0 1-.5 2-1.5 2 1 0 1.5 1 1.5 2v1.5c0 1.2.5 2 2 2M10.5 2.5c1.5 0 2 .8 2 2v1.5c0 1 .5 2 1.5 2-1 0-1.5 1-1.5 2v1.5c0 1.2-.5 2-2 2"/>'),
    action: svg('<path d="M6 3.5L10.5 8 6 12.5"/>'),
    check: svg('<path d="M3.5 8.5l3 3 6-7"/>'),
    error: svg('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.5M8 10.8v.1"/>'),
    more: svg('<circle cx="4" cy="8" r=".6"/><circle cx="8" cy="8" r=".6"/><circle cx="12" cy="8" r=".6"/>'),
  };
  // a file's row wears the tree's icon of its type (app.js's fileIcon), so a file looks the same in both
  const iconOf = row => (row.fileName && typeof fileIcon === 'function' && fileIcon(row.fileName)) || ICONS[row.icon] || ICONS[{ command: 'command', scope: 'scope', more: 'more', error: 'error' }[row.kind]] || '';

  // ---- the registry

  const commands = new Map(); // id → command, in registration order
  const providers = [];       // in registration order

  function register(cmd) {
    if (!cmd || typeof cmd.id !== 'string' || !cmd.id || cmd.title == null) { console.error('CB.palette.register: a command needs an id and a title', cmd); return { dispose() {} }; }
    if (cmd.effect && !EFFECTS.includes(cmd.effect)) console.error(`CB.palette.register: ${cmd.id}'s effect is one of ${EFFECTS.join(', ')}`);
    if (cmd.alt && cmd.alt.effect === 'write') { console.error(`CB.palette.register: ${cmd.id}'s ⌘Enter writes; a second action is never a write`); return { dispose() {} }; }
    commands.set(cmd.id, cmd);
    if (st.shown) render({ keep: true });
    return { dispose: () => { if (commands.get(cmd.id) === cmd) { commands.delete(cmd.id); if (st.shown) render({ keep: true }); } } };
  }

  function provide(p) {
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.rows !== 'function' || !p.section) { console.error('CB.palette.provide: a provider needs an id, a section and rows()', p); return { dispose() {} }; }
    const at = providers.findIndex(x => x.id === p.id);
    if (at >= 0) providers.splice(at, 1, p); else providers.push(p);
    return { dispose: () => { const i = providers.indexOf(p); if (i >= 0) providers.splice(i, 1); asks.delete(p.id); } };
  }

  const applies = (cmd, ctx) => !cmd.when || !!safe(() => cmd.when(ctx), false);

  // commandRow is a command as a row of the palette, in the context ctx.
  function commandRow(cmd, ctx) {
    const effect = EFFECTS.includes(cmd.effect) ? cmd.effect : 'read';
    const row = {
      id: 'cmd:' + cmd.id, kind: 'command', command: cmd.id, title: text(cmd.title, ctx), subtitle: text(cmd.subtitle, ctx), keywords: cmd.keywords,
      section: cmd.section || 'Commands', icon: cmd.icon || 'command', keys: text(cmd.keys, ctx), effect, verb: cmd.verb,
      context: Array.isArray(cmd.origins) && ctx && cmd.origins.includes(ctx.origin) ? 150 : 0,
      here: typeof cmd.here === 'function' ? !!safe(() => cmd.here(ctx), false) : false,
      recent: effect === 'write' || cmd.recent === false ? null : { kind: 'command', ref: cmd.id },
    };
    if (effect === 'write') row.writes = list(cmd.writes);
    const off = typeof cmd.off === 'function' ? String(safe(() => cmd.off(ctx), '') || '') : '';
    if (off) row.off = off; // why it cannot run here: listed greyed with the reason, never hidden
    if (cmd.arg) row.arg = cmd.arg;
    if (typeof cmd.choices === 'function') row.choices = c => cmd.choices(c);
    if (typeof cmd.actions === 'function') row.actions = c => cmd.actions(c);
    if (cmd.alt && typeof cmd.alt.run === 'function') row.alt = cmd.alt;
    if (typeof cmd.run === 'function') row.run = (c, t) => cmd.run(c, t);
    return row;
  }

  // suggestAt is a command's priority in the empty state of an origin, or -1.
  function suggestAt(cmd, origin) {
    const s = cmd.suggest;
    if (Array.isArray(s)) return s.includes(origin) ? 50 : -1;
    if (s && typeof s === 'object' && typeof s[origin] === 'number') return s[origin];
    return -1;
  }

  // ---- state

  const st = {
    built: false, shown: false, ctx: null, openedAt: 0,
    levels: [],     // [{kind: 'top', scope, query, keep, top}, {kind: 'actions' | 'choices', row, rows, query, keep}, {kind: 'arg', row, text}]
    flat: [],       // the rows shown, in order
    active: -1,
    moved: false,   // a row was moved to, by a key or the pointer, since the query last changed
    touched: false, // something was typed or moved to since the palette opened
    opening: false, // the draw at open is under way: it only changes
    times: { open: 0, key: 0 },
  };
  const asks = new Map(); // provider id → {key, done, rows, ctrl, timer}
  let recents = recentStore.get();
  const clock = () => (typeof CB.palette.clock === 'function' ? CB.palette.clock() : performance.now());
  const level = () => st.levels[st.levels.length - 1];

  // ---- the context

  // takeContext reads where the palette opens from, before its input takes the keyboard.
  function takeContext(origin) {
    const a = document.activeElement;
    const E = CB.editor;
    const inEditor = !!(E && typeof E.keyScope === 'function' && a && E.keyScope(a));
    const inTerm = !!(a && a.closest && a.closest('#rpTerm, .bterm'));
    const inPanel = !!(a && a.closest && a.closest('#rpanel, #rstrip, #bpanel, #toolstrip'));
    const dash = !!(CB.dash && typeof CB.dash.visible === 'function' && CB.dash.visible());
    const view = dash && typeof CB.dash.view === 'function' ? CB.dash.view() || '' : '';
    const o = ORIGINS.includes(origin) ? origin : inEditor ? 'editor' : inTerm ? 'terminal' : inPanel ? 'panel' : dash ? (view || 'board') : 'workspace';
    const call = (obj, fn, d) => (obj && typeof obj[fn] === 'function' ? safe(() => obj[fn](), d) : d);
    return {
      origin: o, mac: MAC, roomy: roomy(),
      editor: inEditor && typeof E.focused === 'function' ? E.focused() : null,
      terminal: call(CB.term, 'shown', null),
      place: call(CB.rp, 'place', ''),
      view, dashboard: dash,
      workspace: call(CB.ws, 'active', null),
      ticket: call(CB.rp, 'ticket', ''),
      opener: a && a !== document.body ? a : null,
    };
  }

  // ---- the DOM, built on the first open

  let back, root, input, chip, says, listEl, foot, live, desc, closeBtn;
  const rowEls = new Map(); // row id → {el, html}, the rows shown
  const groupEls = new Map(); // section key → its group element, kept so its rows move as you type
  const freeIds = [];       // the element ids of rows no longer shown, which new rows take again
  let idCount = 0, liveTimer = 0, lastPointer = '';
  const takeId = () => freeIds.pop() || 'palR' + idCount++;

  function build() {
    back = document.createElement('div');
    back.className = 'pal-back';
    root = document.createElement('div');
    root.className = 'modal pal';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Command palette');
    root.setAttribute('data-own-keys', '');
    root.innerHTML = `<div class="pal-head">${ICONS.search}<span class="pal-chip hidden" aria-hidden="true"></span>`
      + '<input class="pal-q" role="combobox" aria-label="Search and run anything" aria-expanded="true" aria-controls="palList" aria-autocomplete="list" aria-describedby="palDesc" spellcheck="false" autocomplete="off" autocapitalize="off">'
      + `<button type="button" class="pal-x" aria-label="Close">${svg('<path d="M4 4l8 8M12 4l-8 8"/>')}</button></div>`
      + '<div class="pal-says hidden" id="palSays"></div>'
      + '<div class="pal-list" id="palList" role="listbox" aria-label="Results"></div>'
      + '<div class="pal-foot" aria-hidden="true"><div class="pal-keys"></div><div class="pal-scopes"></div></div>'
      + '<div class="pal-live" role="status" aria-live="polite"></div><span id="palDesc" class="pal-live"></span>';
    input = root.querySelector('.pal-q');
    chip = root.querySelector('.pal-chip');
    says = root.querySelector('.pal-says');
    listEl = root.querySelector('.pal-list');
    listEl.setAttribute('data-mo', ''); // drawn at open without the helper; later draws move its sections
    foot = root.querySelector('.pal-foot');
    live = root.querySelector('[role="status"]');
    desc = root.querySelector('#palDesc');
    closeBtn = root.querySelector('.pal-x');
    root.querySelector('.pal-scopes').innerHTML = U.SCOPES.map(s => `<span><kbd>${esc(s.prefix)}</kbd> ${esc(s.hint)}</span>`).join('');

    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onKey);
    back.addEventListener('mousedown', e => { e.preventDefault(); close(); });
    closeBtn.addEventListener('click', () => close());
    chip.addEventListener('mousedown', e => { e.preventDefault(); if (st.levels.length > 1) goBack(); else setScope(''); });
    listEl.addEventListener('mousedown', e => e.preventDefault()); // the keyboard stays in the input
    listEl.addEventListener('mousemove', e => {
      const at = `${e.clientX},${e.clientY}`;
      if (at === lastPointer) return; // a row that came under a still pointer does not take over
      lastPointer = at;
      const el = e.target.closest('.pal-row'), r = el && st.flat[+el.dataset.i];
      if (r && r.kind !== 'message' && r.kind !== 'loading' && !r.stale) { st.moved = true; setActive(+el.dataset.i, { scroll: false }); }
    });
    listEl.addEventListener('click', e => {
      const el = e.target.closest('.pal-row');
      if (!el) return;
      const i = +el.dataset.i, row = st.flat[i];
      setActive(i, { scroll: false });
      if (e.target.closest('.pal-more') && (row.actions || row.choices)) drill(row);
      else runRow(row, e.metaKey || e.ctrlKey ? 'alt' : 'default', e);
    });
    root.addEventListener('focusout', e => {
      if (!st.shown) return;
      const to = e.relatedTarget;
      if (to && root.contains(to)) return;
      if (to) { close({ focus: false }); return; }
      // To nothing: another window (the palette stays) or a click on what takes no focus
      setTimeout(() => { if (st.shown && document.hasFocus() && !root.contains(document.activeElement)) close({ focus: false }); }, 0);
    });
    if (window.visualViewport) visualViewport.addEventListener('resize', fitViewport);
    st.built = true;
  }

  // fitViewport keeps the sheet above an on-screen keyboard at phone width.
  // roomy is a large screen, whose palette is wider and taller (palette.css) and lists more (U.ROOMY).
  const roomy = () => !!window.matchMedia && matchMedia(ROOMY_MQ).matches;

  function fitViewport() {
    if (root && window.visualViewport) root.style.setProperty('--pal-vh', Math.round(visualViewport.height) + 'px');
  }

  // ---- opening and closing

  function open({ scope = '', query = '', origin = '' } = {}) {
    const t0 = performance.now();
    if (st.shown) { setScope(U.scopeOf(scope) ? scope : ''); return; }
    if (!st.built) build();
    if (typeof hideMenu === 'function' && document.getElementById('menu') && !document.getElementById('menu').classList.contains('hidden')) hideMenu();
    if (CB.menu && typeof CB.menu.isOpen === 'function' && CB.menu.isOpen()) CB.menu.close();
    st.ctx = takeContext(origin);
    st.openedAt = clock();
    const parsed = U.parse(query);
    st.levels = [{ kind: 'top', scope: U.scopeOf(scope) ? scope : parsed.scope, query: parsed.scope ? String(query).replace(/^\s*\S/, '') : String(query), keep: '', top: null }];
    st.moved = false;
    st.touched = false;
    recents = recentStore.get();
    fitViewport();
    document.body.append(back, root);
    // the box fades in and settles 4px, its scrim fades (motion.js; none under reduced motion)
    if (CB.motion) { CB.motion.enter(back, { grow: false, dy: 0 }); CB.motion.enter(root, { grow: false, dy: -4 }); }
    st.shown = true;
    root.classList.toggle('pal-term', st.ctx.origin === 'terminal');
    st.opening = true;
    try { render(); } finally { st.opening = false; }
    input.focus({ preventScroll: true });
    st.times.open = performance.now() - t0;
  }

  // close hides the palette, gives the keyboard back to what had it (focus: false when the focus
  // went elsewhere already), and drops what its providers were asked.
  function close({ focus = true } = {}) {
    if (!st.shown) return;
    st.shown = false;
    for (const a of asks.values()) cancel(a);
    asks.clear();
    clearTimeout(liveTimer);
    const ctx = st.ctx;
    if (CB.motion) { CB.motion.dismiss(back); CB.motion.dismiss(root); } // a still copy fades out; the palette goes now
    root.remove();
    back.remove();
    live.textContent = '';
    if (focus) giveBack(ctx);
    st.ctx = null;
    st.levels = [];
    st.flat = [];
    st.active = -1;
  }

  // giveBack gives the keyboard back to the palette's opener: the editor, the terminal, the card;
  // else to the Dashboard or the editor (focusMain).
  function giveBack(ctx) {
    const o = ctx && ctx.opener;
    if (ctx && ctx.origin === 'editor' && ctx.editor && typeof ctx.editor.focus === 'function') { safe(() => ctx.editor.focus()); return; }
    if (o && o.isConnected && o.getClientRects().length) {
      o.focus({ preventScroll: true });
      if (document.activeElement === o) return;
    }
    if (typeof focusMain === 'function') safe(() => focusMain());
  }

  // ---- what the palette lists

  const scopeName = p => (U.scopeOf(p) || { name: '' }).name;
  const loadingRow = p => ({ id: 'loading:' + p.id, kind: 'loading', title: p.loading || `Searching ${String(p.section).toLowerCase()}…`, section: p.section });
  function errorRow(p, err, again) {
    const row = { id: 'error:' + p.id, kind: 'error', title: (err && err.title) || `${p.section} failed: ${(err && err.message) || err}`, section: p.section, icon: 'error', subtitle: (err && err.sub) || '' };
    if (err && err.retry) { row.retry = again; row.verb = 'Try again'; }
    return row;
  }
  const cancel = a => { if (a.ctrl) a.ctrl.abort(); clearTimeout(a.timer); clearTimeout(a.later); };

  // cleanRows takes a provider's answer: the rows with an id and a title, in its section, a second
  // action (⌘Enter) that writes left out, as no gesture of a search result writes but its own row's.
  function cleanRows(rows, p) {
    return list(rows).filter(r => r && typeof r === 'object' && r.id && r.title != null).map(r => {
      const row = { ...r, section: r.section || p.section, effect: EFFECTS.includes(r.effect) ? r.effect : 'read' };
      if (row.alt && (row.alt.effect === 'write' || typeof row.alt.run !== 'function')) {
        if (row.alt.effect === 'write') console.error(`palette: ${row.id}'s ⌘Enter writes; left out`);
        delete row.alt;
      }
      return row;
    });
  }

  // providerRows is what a provider has for the query: its rows at once, or while a server search
  // waits or runs (waitRows) what it had, then a loading row, then what it answered for that very query.
  function providerRows(p, parsed, scope) {
    const key = scope + '\n' + parsed.text;
    const a = asks.get(p.id);
    if (a && a.key === key) return a.done ? a.rows : waitRows(p, a);
    const prev = (a ? (a.done ? a.rows : a.prev) : []).filter(r => r.kind !== 'loading' && r.kind !== 'error');
    if (a) cancel(a);
    asks.delete(p.id);
    const again = () => { asks.delete(p.id); render({ keep: true }); };
    const entry = { key, done: false, rows: [], at: Date.now(), prev };
    if (p.wait > 0) {
      entry.timer = setTimeout(() => { entry.timer = 0; ask(p, parsed, entry, again); }, p.wait);
      asks.set(p.id, entry);
      return waitRows(p, entry);
    }
    const now = ask(p, parsed, entry, again, true);
    return now || waitRows(p, entry);
  }

  // waitRows is what a provider shows while its search runs. An answer within LOADING_AFTER never
  // flashes the loading row and never moves the box: until then the rows it had for the last query
  // stay where they are, stale (no key picks or runs one), with nothing if it had none, and a quiet
  // loading row that only tells the view a search is out; after that, its loading row. The timer that
  // draws it is spent once it runs: Date.now is not the timer's clock, so where it reads a hair short
  // of LOADING_AFTER the draw arms it again for the rest.
  const LOADING_AFTER = (window.paneutil && paneutil.LOADING_AFTER) || 300;
  function waitRows(p, entry) {
    const waited = Date.now() - entry.at;
    if (waited >= LOADING_AFTER) return [loadingRow(p)];
    if (!entry.later) entry.later = setTimeout(() => { entry.later = 0; if (asks.get(p.id) === entry && !entry.done && st.shown) render({ keep: true }); }, LOADING_AFTER - waited);
    return [...entry.prev.map(r => ({ ...r, stale: true })), { ...loadingRow(p), quiet: true }];
  }

  // ask asks a provider; a sync answer comes back (sync), a promise is followed: its rows, or its
  // error's row, drawn once it answers, unless a newer query asked meanwhile.
  function ask(p, parsed, entry, again, sync = false) {
    const ctrl = new AbortController();
    entry.ctrl = ctrl;
    let res;
    try { res = p.rows(parsed.text, st.ctx, ctrl.signal, parsed); } catch (err) {
      report(err);
      const rows = [errorRow(p, err, again)];
      if (sync) return rows;
      Object.assign(entry, { done: true, rows });
      asks.set(p.id, entry);
      render({ keep: true });
      return null;
    }
    if (!isPromise(res)) {
      const rows = cleanRows(res, p);
      if (sync) return rows;
      Object.assign(entry, { done: true, rows });
      asks.set(p.id, entry);
      render({ keep: true });
      return null;
    }
    asks.set(p.id, entry);
    res.then(rows => {
      if (asks.get(p.id) !== entry || !st.shown) return;
      Object.assign(entry, { done: true, rows: cleanRows(rows, p) });
      render({ keep: true });
    }, err => {
      if (asks.get(p.id) !== entry || !st.shown || ctrl.signal.aborted) return;
      if (!(err && err.retry)) report(err);
      Object.assign(entry, { done: true, rows: [errorRow(p, err, again)] });
      render({ keep: true });
    });
    return null;
  }

  // inScope reports whether a provider lists in a scope.
  const inScope = (p, scope) => (scope ? p.scope === scope : p.all !== false);
  const weightOf = (p, parsed, ctx) => (typeof p.weight === 'function' ? +safe(() => p.weight(parsed, ctx), 1) || 1 : typeof p.weight === 'number' ? p.weight : 1);

  // topView is the top level's sections: the empty state, the scopes (? alone), or what the query
  // finds.
  function topView(L, typed) {
    const ctx = st.ctx;
    const parsed = U.parse(L.scope + L.query);
    const q = parsed.text;
    if (L.scope === '?' && !q) return [{ name: 'Scopes', title: 'Scopes', rows: scopeRows() }];
    if (!L.scope && !q) return emptyView(ctx);
    const cands = [];
    const cmdWeight = !L.scope && q.length === 1 ? 0.9 : 1;
    if (!L.scope || L.scope === '>' || L.scope === '~') {
      for (const cmd of commands.values()) {
        if (L.scope === '~' && cmd.section !== 'Places') continue;
        if (!applies(cmd, ctx)) continue;
        cands.push({ row: commandRow(cmd, ctx), weight: cmdWeight, order: 0 });
      }
    }
    let waiting = false, quietly = false;
    providers.forEach((p, i) => {
      if (!inScope(p, L.scope)) return;
      if (q.length < (typeof p.min === 'number' ? p.min : 1)) return;
      const rows = providerRows(p, parsed, L.scope);
      const w = weightOf(p, parsed, ctx);
      for (const row of rows) {
        if (row.quiet) { quietly = true; continue; }
        if (row.kind === 'loading') waiting = true;
        cands.push({ row, weight: w, order: i + 1, ranked: !!p.ranked, fallback: !!p.fallback });
      }
    });
    let ranked = U.tidy(U.rank(cands, q, { recents: U.recentsById(recents), now: Date.now() }));
    if (L.scope === '~' && !q) ranked = U.placesOrder(ranked);
    const qkey = L.scope + '\n' + q;
    if (!L.scope && (typed || !L.top || L.top.query !== qkey)) L.top = { query: qkey, id: U.topHit(ranked) };
    const prefixes = {};
    for (const p of providers) if (p.scope && !prefixes[p.section]) prefixes[p.section] = p.scope;
    prefixes.Commands = '>';
    if (!prefixes.Places) prefixes.Places = '~';
    const secs = U.sections(ranked, { top: L.scope ? '' : L.top.id, scope: L.scope, prefixes, roomy: !!ctx.roomy })
      .map(s => ({ name: s.name, title: s.name, rows: s.rows.map(r => ({ ...r.row, hits: r.hits, score: r.score, match: r.match, fallback: !!r.fallback })) }));
    // a scope of fallbacks only (? asks): their rows are what was asked for
    const asking = !!L.scope && providers.some(p => p.scope === L.scope) && providers.every(p => p.scope !== L.scope || p.fallback);
    const found = ranked.some(r => (asking || !r.fallback) && !['loading', 'error'].includes(r.row.kind));
    // a provider that failed says why in its own row: "nothing matches" above it would say it twice
    // a search out for less than LOADING_AFTER leaves the line as it was: no flash of it either way
    const none = !found && !waiting && q && !ranked.some(r => r.row.kind === 'error') && (!quietly || st.none);
    st.none = !!none;
    if (none) {
      const words = L.scope ? `No ${scopeName(L.scope).toLowerCase()} match “${q}”` : `No commands, places, tickets or files match “${q}”`;
      secs.unshift({ name: '', title: '', rows: [{ id: 'msg:none', kind: 'message', title: words }] });
    }
    return secs;
  }

  // scopeRows are the scopes as rows, for ? alone: Enter or a tap sets one.
  const scopeRows = () => U.SCOPES.filter(s => s.prefix !== '?').map(s => ({ id: 'scope:' + s.prefix, kind: 'scope', icon: 'scope', title: s.name, subtitle: s.placeholder, keys: s.prefix, verb: 'Set scope', scope: s.prefix }))
    .concat({ id: 'scope:?', kind: 'scope', icon: 'ask', title: 'Ask', subtitle: 'Type a question after ? for the agent', keys: '?', verb: 'Set scope', scope: '?' });

  // recentRows are the recents as rows, newest first, but the place the palette was opened in and
  // what cannot run now; a recent whose thing is gone is dropped from the recents.
  function recentRows(ctx) {
    const out = [], keep = [];
    let gone = false;
    for (const e of U.recentOrder(recents)) {
      let row;
      if (e.kind === 'command') {
        const cmd = commands.get(e.ref);
        row = cmd ? (applies(cmd, ctx) ? commandRow(cmd, ctx) : undefined) : null;
      } else {
        const p = providers.find(x => typeof x.recall === 'function' && list(x.kinds).includes(e.kind));
        row = p ? safe(() => p.recall(e, ctx), undefined) : undefined;
      }
      if (row === null) { gone = true; continue; }
      keep.push(e);
      if (row && row.id && !row.here && U.recallable(row)) out.push({ ...row, section: 'Recent', icon: row.icon || 'recent' });
    }
    if (gone) { recents = keep; recentStore.set(recents); }
    return out;
  }

  // emptyView is the empty state: Recent, the providers' sections (This ticket, Needs you),
  // and what the origin suggests.
  function emptyView(ctx) {
    const by = new Map([['Recent', { name: 'Recent', title: 'Recent', rows: recentRows(ctx) }]]);
    for (const p of providers) {
      if (typeof p.empty !== 'function') continue;
      const got = safe(() => p.empty(ctx), null);
      const secs = Array.isArray(got) && got.length && got[0] && Array.isArray(got[0].rows) ? got : Array.isArray(got) ? [{ name: p.section, rows: got }] : got && Array.isArray(got.rows) ? [got] : [];
      for (const s of secs) {
        const name = s.name || p.section;
        const rows = cleanRows(s.rows, { section: name });
        if (by.has(name)) by.get(name).rows.push(...rows); else by.set(name, { name, title: s.title || name, rows });
      }
    }
    const sugg = [...commands.values()].map((cmd, i) => ({ cmd, i, at: suggestAt(cmd, ctx.origin) }))
      .filter(x => x.at >= 0 && applies(x.cmd, ctx)).sort((a, b) => a.at - b.at || a.i - b.i)
      .map(x => ({ ...commandRow(x.cmd, ctx), same: x.cmd.same || '' })).filter(r => !r.here);
    by.set('Suggested', { name: 'Suggested', title: 'Suggested', rows: [...(by.has('Suggested') ? by.get('Suggested').rows : []), ...sugg] });
    const seen = new Set();
    for (const s of by.values()) s.rows = s.rows.filter(r => !seen.has(r.id) && !(r.same && seen.has(r.same)) && seen.add(r.id) && seen.add(r.same || r.id));
    const out = U.emptySections([...by.values()], { roomy: !!ctx.roomy });
    if (window.matchMedia && matchMedia('(max-width: 600px)').matches) out.push({ name: 'Scopes', title: '', rows: [{ id: 'scope:list', kind: 'scope', icon: 'scope', title: 'Scopes', subtitle: 'Search only commands, tickets, files…', scope: '?', verb: 'Show' }] });
    return out;
  }

  // drillView is a row's actions or choices, filtered by the query.
  function drillView(L) {
    const q = L.query.trim();
    if (!q) return [{ name: '', title: '', rows: L.rows }];
    const ranked = U.rank(L.rows.map((row, i) => ({ row, order: i })), q, {});
    const rows = ranked.map(r => ({ ...r.row, hits: r.hits, score: r.score }));
    return [{ name: '', title: '', rows: rows.length ? rows : [{ id: 'msg:none', kind: 'message', title: `No actions match “${q}”` }] }];
  }

  // ---- drawing

  // render draws the level shown: the sections, the active row (kept by id across a redraw that
  // typing did not cause, but a fallback no one moved to, Ask the agent: … active only as nothing
  // else matched yet, which the best row that a late answer brings takes over), the input's chip,
  // the footer and the live region. Only a deliberate move (move: a level in or out) animates the
  // list; typing and the answers it brings just swap the rows, so a key paints in one frame (perf #9).
  function render({ keep = false, typed = false, move = false } = {}) {
    if (!st.shown) return;
    const t0 = performance.now();
    const L = level();
    const cur = st.flat[st.active];
    const keepId = L.keep || (keep && cur && (st.moved || !cur.fallback) ? cur.id : '');
    const secs = L.kind === 'arg' ? [] : L.kind === 'top' ? topView(L, typed) : drillView(L);
    drawHead(L);
    drawList(secs, move && !st.opening);
    const query = L.kind === 'arg' ? '' : L.query;
    const at = U.pick(st.flat, { keep: keepId, query, best: !!query.trim(), choices: L.kind === 'choices' });
    setActive(at, { announce: false });
    L.keep = '';
    const now = st.flat[st.active];
    if (typed && now && now.effect === 'write') say(`${now.title}, ${U.writesText(now.writes) || 'writes at once'}`); // before Enter can run it
    if (typed) announceSoon(); else if (!keep) announceNow();
    st.times.key = performance.now() - t0;
  }

  function drawHead(L) {
    const crumb = st.levels.slice(1).map(l => l.row.crumb || l.row.key || l.row.title).join(' › ');
    const label = L.kind === 'top' ? (L.scope ? scopeName(L.scope) : '') : crumb + ' ›';
    chip.textContent = label;
    chip.classList.toggle('hidden', !label);
    chip.classList.toggle('pal-crumb', L.kind !== 'top');
    const val = L.kind === 'arg' ? L.text : L.query;
    if (input.value !== val) input.value = val;
    input.placeholder = L.kind === 'arg' ? (L.row.arg.prompt || 'Type, then Enter') : L.kind !== 'top' ? (L.kind === 'choices' ? 'Filter choices' : 'Filter actions')
      : L.scope ? (U.scopeOf(L.scope).placeholder) : 'Search or run anything…';
    desc.textContent = L.kind === 'top' ? (L.scope ? `Scope: ${scopeName(L.scope)}` : '') : L.kind === 'arg' ? `${crumb}: ${L.row.arg.says || ''}` : `${L.kind === 'choices' ? 'Choices' : 'Actions'} of ${crumb}`;
    says.textContent = L.kind === 'arg' ? L.row.arg.says || '' : '';
    says.classList.toggle('hidden', L.kind !== 'arg' || !L.row.arg.says);
    listEl.classList.toggle('hidden', L.kind === 'arg');
    input.setAttribute('aria-expanded', L.kind === 'arg' ? 'false' : 'true');
    root.querySelector('.pal-scopes').classList.toggle('hidden', L.kind !== 'top');
  }

  // hilite is a title with its matched ranges bold.
  function hilite(title, hits) {
    const t = String(title);
    if (!hits || !hits.length) return esc(t);
    let out = '', at = 0;
    for (const [a, b] of hits) {
      if (a < at || b > t.length) continue;
      out += esc(t.slice(at, a)) + '<b>' + esc(t.slice(a, b)) + '</b>';
      at = b;
    }
    return out + esc(t.slice(at));
  }

  // rowLabel is what a screen reader reads of a row.
  function rowLabel(r) {
    const parts = [r.title];
    if (r.checked) parts.push('current');
    if (r.subtitle) parts.push(r.subtitle);
    if (r.off) parts.push('unavailable: ' + r.off);
    if (r.effect === 'write') parts.push(U.writesText(r.writes) || 'writes at once');
    else if (r.effect === 'dialog') parts.push('asks first');
    if (r.actions || r.choices) parts.push(r.choices ? 'has choices, Tab' : 'has actions, Tab');
    if (r.keys) parts.push(keyText(r.keys));
    return parts.filter(Boolean).join(', ');
  }

  function rowHTML(r) {
    if (r.kind === 'message') return `<span class="pal-msg">${esc(r.title)}</span>`;
    const indent = r.indent > 0 ? ` style="--pal-indent:${Math.min(8, Math.floor(r.indent))}"` : '';
    const icon = r.kind === 'loading' ? '<span class="ld-spin" aria-hidden="true"></span>' : `<span class="pal-ic" aria-hidden="true"${indent}>${r.checked ? ICONS.check : iconOf(r)}</span>`;
    const mark = r.effect === 'write' && list(r.writes).length ? `<span class="pal-mark">${esc(U.markText(r.writes))}</span>` : '';
    const keys = r.keys ? `<kbd class="pal-k">${esc(keyText(r.keys))}</kbd>` : '';
    // choices drill in (›); a row's other actions are the app's one "more" mark (⋯), never a chevron (D40: a chevron folds)
    const more = r.choices ? '<span class="pal-more" aria-hidden="true" title="Choices (Tab)">›</span>' : r.actions ? '<span class="pal-more pal-acts" aria-hidden="true" title="More actions (Tab)">⋯</span>' : '';
    const sub = r.off || r.subtitle;
    return `${icon}<span class="pal-t">${hilite(r.title, r.hits)}</span>${sub ? `<span class="pal-s">${esc(sub)}</span>` : '<span class="pal-s"></span>'}${mark}${keys}${more}`;
  }

  // drawList draws the sections, reusing each row's element by its id and each section's group by
  // its title. A moving draw (a level in or out) moves the kept rows and sections to their new
  // places, brings new ones in, lets the gone ones leave and eases the list's height, so the box
  // grows and shrinks (CB.motion.list, 60 rows or fewer); every other draw (open, typing, a
  // provider's late answer) only changes, measuring nothing.
  function drawList(secs, moving = false) {
    const flat = [];
    const seen = new Set(), keys = new Set(), groups = [], fill = [];
    secs.forEach((s, si) => {
      if (!s.rows.length) return;
      const key = s.title ? 't:' + s.title : 'n:' + si;
      keys.add(key);
      let group = groupEls.get(key);
      if (!group) {
        group = document.createElement('div');
        group.setAttribute('role', 'group');
        group.dataset.sec = key;
        group.setAttribute('data-mo', '');
        groupEls.set(key, group);
      }
      const kids = [];
      if (s.title) {
        const h = group.querySelector(':scope > .pal-sec') || document.createElement('div');
        h.className = 'pal-sec';
        h.id = 'palSec' + si;
        h.setAttribute('role', 'presentation');
        h.textContent = s.title;
        group.setAttribute('aria-labelledby', h.id);
        kids.push(h);
      } else group.removeAttribute('aria-labelledby');
      for (const r of s.rows) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        const i = flat.length;
        flat.push(r);
        let rec = rowEls.get(r.id);
        if (!rec) {
          const el = document.createElement('div');
          el.id = takeId();
          rec = { el, html: '' };
          rowEls.set(r.id, rec);
        }
        const html = rowHTML(r);
        if (rec.html !== html) { rec.el.innerHTML = html; rec.html = html; }
        const el = rec.el;
        el.className = 'pal-row' + (r.kind === 'message' ? ' pal-message' : '') + (r.kind === 'loading' ? ' pal-loading' : '') + (r.kind === 'error' ? ' pal-error' : '')
          + (r.off ? ' off' : '') + (r.effect === 'write' ? ' write' : '') + (r.fixedSub ? ' pal-fixsub' : '');
        el.dataset.i = i;
        el.dataset.id = r.id;
        if (r.kind === 'message') { el.setAttribute('role', 'presentation'); el.removeAttribute('aria-selected'); el.removeAttribute('aria-label'); }
        else {
          el.setAttribute('role', 'option');
          el.setAttribute('aria-selected', 'false');
          el.setAttribute('aria-label', rowLabel(r));
          if (r.off || r.kind === 'loading' || r.stale) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');
        }
        kids.push(el);
      }
      groups.push(group);
      fill.push([group, kids]);
    });
    for (const k of [...groupEls.keys()]) if (!keys.has(k)) groupEls.delete(k);
    const M = moving && CB.motion && !CB.motion.reduced() ? CB.motion : null;
    const rowKey = n => n.dataset.id || (n.classList.contains('pal-sec') ? 'head' : '');
    const place = () => {
      for (const [g, kids] of fill) if (M && g.isConnected) M.list(g, () => g.replaceChildren(...kids), rowKey); else g.replaceChildren(...kids);
      listEl.replaceChildren(...groups);
    };
    if (M) M.list(listEl, place, g => g.dataset.sec || '', { box: listEl }); else place();
    for (const [id, rec] of rowEls) if (!seen.has(id)) { rec.el.remove(); freeIds.push(rec.el.id); rowEls.delete(id); }
    st.flat = flat;
    st.active = -1;
  }

  // setActive makes a row the active one: its look, the input's aria-activedescendant, the footer.
  function setActive(i, { scroll = true, announce = true } = {}) {
    const old = st.flat[st.active], row = st.flat[i];
    if (old && rowEls.get(old.id)) { const el = rowEls.get(old.id).el; el.classList.remove('on'); if (el.getAttribute('role') === 'option') el.setAttribute('aria-selected', 'false'); }
    st.active = row ? i : -1;
    if (row && rowEls.get(row.id)) {
      const el = rowEls.get(row.id).el;
      el.classList.add('on');
      el.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', el.id);
      // the list's first row (as typing picks it) is shown by the list's top, with nothing measured
      if (scroll) { if (st.flat.findIndex(r => r.kind !== 'message') === i) listEl.scrollTop = 0; else revealRow(el); }
    } else input.removeAttribute('aria-activedescendant');
    drawFoot();
    if (announce && row && row.effect === 'write') say(`${row.title}, ${U.writesText(row.writes) || 'writes at once'}`);
  }

  // revealRow scrolls the list, and only the list, to show a row (and its section's head above the
  // first row of a section).
  function revealRow(el) {
    const lr = listEl.getBoundingClientRect(), er = el.getBoundingClientRect();
    const head = el.previousElementSibling && el.previousElementSibling.classList.contains('pal-sec') ? el.previousElementSibling.getBoundingClientRect().height : 0;
    if (er.top - head < lr.top) listEl.scrollTop -= lr.top - er.top + head;
    else if (er.bottom > lr.bottom) listEl.scrollTop += er.bottom - lr.bottom;
  }

  // verbOf is what the footer says Enter does on a row.
  function verbOf(r) {
    if (!r) return '';
    if (r.verb) return r.verb;
    if (r.kind === 'more') return 'Show more';
    if (r.kind === 'scope') return 'Set scope';
    if (r.choices) return 'Choose';
    if (r.arg) return 'Continue';
    if (!r.run && r.actions) return 'Actions';
    return !r.kind || r.kind === 'command' || r.kind === 'action' ? 'Run' : 'Open';
  }

  function drawFoot() {
    const L = level(), r = st.flat[st.active];
    if (!L) return;
    const k = (key, what) => `<span><kbd>${esc(key)}</kbd> ${esc(what)}</span>`;
    const parts = [];
    if (L.kind === 'arg') parts.push(k(keyText('Enter'), L.row.arg.verb || 'Run'));
    else if (r && !r.off && !r.stale && r.kind !== 'message' && r.kind !== 'loading' && (r.kind !== 'error' || r.retry)) {
      parts.push(k(keyText('Enter'), verbOf(r)));
      if (r.alt) parts.push(k(keyText('Mod+Enter'), r.alt.title));
      if (r.actions || r.choices) parts.push(k(keyText('Tab'), r.choices ? 'Choices' : 'Actions'));
    }
    if (st.levels.length > 1) parts.push(k(keyText('Left'), 'Back'), k(keyText('Escape'), 'Back'));
    else parts.push(k(keyText('Escape'), 'Close'));
    if (!MAC && L.kind === 'top' && !L.scope && !L.query && st.ctx && st.ctx.origin === 'terminal' && st.ctx.terminal) parts.push(k(keyText('Mod+K Mod+K'), 'Kill to end of line'));
    foot.querySelector('.pal-keys').innerHTML = parts.join('');
  }

  // ---- the live region

  function say(words) { live.textContent = ''; if (words) live.textContent = words; }

  function summary() {
    const rows = st.flat.filter(r => r.kind !== 'message' && r.kind !== 'loading');
    const L = level();
    if (L.kind !== 'top') return `${L.kind === 'choices' ? 'Choices' : 'Actions'} of ${L.row.crumb || L.row.key || L.row.title}, ${rows.length}`;
    if (st.flat.some(r => r.id === 'msg:none')) return `No results. ${rows[0] ? rows[0].title : ''}`.trim();
    const r = st.flat[st.active];
    const loading = st.flat.filter(x => x.kind === 'loading').map(x => x.title);
    return [`${rows.length} result${rows.length === 1 ? '' : 's'}${r ? `, top: ${r.title}` : ''}`, r && r.effect === 'write' ? U.writesText(r.writes) : '', ...loading].filter(Boolean).join('. ');
  }
  function announceSoon() { clearTimeout(liveTimer); liveTimer = setTimeout(() => { if (st.shown) say(summary()); }, LIVE_WAIT); }
  function announceNow() { clearTimeout(liveTimer); say(summary()); }

  // ---- keys and actions

  function onInput() {
    const L = level();
    if (L.kind === 'arg') { L.text = input.value; drawFoot(); return; }
    if (L.kind === 'top' && !L.scope) {
      const m = /^\s*([>#/%@:~?])/.exec(input.value);
      if (m) {
        L.scope = m[1];
        input.value = input.value.replace(/^\s*[>#/%@:~?]/, '');
        say(`Scope: ${scopeName(L.scope)}`);
      }
    }
    L.query = input.value;
    L.keep = '';
    st.moved = false;
    st.touched = true;
    render({ typed: true });
  }

  // setScope narrows the top level to a scope ('' for All), keeping what was typed.
  function setScope(scope) {
    while (st.levels.length > 1) st.levels.pop();
    const L = level();
    L.scope = U.scopeOf(scope) ? scope : '';
    L.keep = '';
    st.moved = false;
    render({ typed: true });
    say(L.scope ? `Scope: ${scopeName(L.scope)}` : 'All');
    input.focus({ preventScroll: true });
  }

  function move(d, clamp = false) {
    const at = U.step(st.flat, st.active, d, clamp);
    if (at >= 0) { st.moved = st.touched = true; setActive(at); }
  }

  // drill lists a row's actions (Tab) or choices, the query cleared to filter them.
  function drill(row) {
    if (!row || row.off || !(row.actions || row.choices)) return false;
    const kind = row.choices ? 'choices' : 'actions';
    const rows = cleanRows(safe(() => (row.choices || row.actions)(st.ctx), []), { section: '' });
    const L = level();
    L.keep = st.flat[st.active] ? st.flat[st.active].id : '';
    st.levels.push({ kind, row, rows, query: '', keep: '' });
    st.moved = false;
    render({ move: true });
    return true;
  }

  // goBack goes back one level, to its query and its active row.
  function goBack() {
    if (st.levels.length < 2) return false;
    st.levels.pop();
    const L = level();
    st.moved = false;
    render({ keep: true, move: true });
    say(st.levels.length === 1 ? 'Back to results' : 'Back');
    return !!L;
  }

  // askArg turns the input into a command's argument.
  function askArg(row) {
    const L = level();
    L.keep = st.flat[st.active] ? st.flat[st.active].id : '';
    st.levels.push({ kind: 'arg', row, text: row.arg.text != null ? String(row.arg.text) : '' });
    render({ move: true });
    say(`${row.title}: ${row.arg.says || row.arg.prompt || ''}`);
  }

  // runRow does what Enter (how 'default') or ⌘Enter ('alt') does on a row.
  function runRow(row, how, e) {
    if (!row || row.stale || row.kind === 'message' || row.kind === 'loading') return;
    if (row.kind === 'more' || row.kind === 'scope') { setScope(row.scope); return; }
    if (row.kind === 'error') { if (row.retry) row.retry(); return; }
    if (row.off) { say(`${row.title}: ${row.off}`); return; }
    if (how === 'alt') { if (row.alt) fire(row, (ctx, t) => row.alt.run(ctx, t), e); return; }
    if (row.choices) { drill(row); return; }
    if (row.arg) { askArg(row); return; }
    if (typeof row.run !== 'function') { if (row.actions) drill(row); return; }
    fire(row, row.run, e);
  }

  // fire runs an action: the item it acts on kept among the recents, the palette closed and the
  // keyboard given back first, the gesture that ran it swallowed (one gesture, one run).
  function fire(row, fn, e, argText) {
    const ctx = st.ctx;
    const item = st.levels.length > 1 ? st.levels[1].row : row;
    const kept = U.remember(recents, item, Date.now());
    if (kept !== recents) { recents = kept; recentStore.set(recents); }
    close();
    swallow(e);
    try {
      const r = fn(ctx, argText);
      if (isPromise(r)) r.catch(report);
    } catch (err) { report(err); }
  }

  // swallow keeps the rest of the gesture that ran a row from what gets the keyboard or the pointer
  // next (a Board card, a terminal, a dialog's default button): a held Enter's repeats and its keyup,
  // until that keyup, and a click within 400 ms (a double click's second).
  function swallow(e) {
    const t0 = performance.now();
    const stop = ev => { ev.preventDefault(); ev.stopImmediatePropagation(); };
    const POINTER = ['mousedown', 'mouseup', 'click', 'dblclick'];
    const pointer = ev => { if (performance.now() - t0 <= CLICK_GUARD) stop(ev); };
    for (const type of POINTER) addEventListener(type, pointer, true);
    setTimeout(() => { for (const type of POINTER) removeEventListener(type, pointer, true); }, CLICK_GUARD);
    const key = e && e.type === 'keydown' ? e.key : '';
    if (!key) return;
    const held = ev => { if (ev.key === key && ev.repeat) stop(ev); };
    const press = ev => { if (ev.key === key) stop(ev); };
    const up = ev => { if (ev.key === key) { stop(ev); end(); } };
    const away = ev => { if (ev.target === window) end(); }; // the window lost the keyboard: no keyup comes
    const end = () => {
      removeEventListener('keydown', held, true);
      removeEventListener('keypress', press, true);
      removeEventListener('keyup', up, true);
      removeEventListener('blur', away, true);
    };
    addEventListener('keydown', held, true);
    addEventListener('keypress', press, true);
    addEventListener('keyup', up, true);
    addEventListener('blur', away, true);
  }

  // carryChord reports whether a key ends one of Monaco's ⌘K chords on the editor the palette was
  // opened from: nothing typed or moved to since it opened.
  const carryChord = () => st.ctx && st.ctx.origin === 'editor' && st.ctx.editor && typeof st.ctx.editor.trigger === 'function'
    && st.levels.length === 1 && !level().scope && !input.value && !st.touched;

  function onKey(e) {
    if (e.isComposing || e.keyCode === 229) return;
    const L = level();
    const mod = MAC ? e.metaKey : e.ctrlKey;
    const second = U.secondKey(e, MAC);
    if (second && carryChord()) {
      e.preventDefault();
      e.stopPropagation();
      const ed = st.ctx.editor;
      close({ focus: false });
      safe(() => { ed.focus(); ed.trigger('keyboard', U.MONACO_CMDK[second], null); });
      return;
    }
    const caretAt = n => input.selectionStart === n && input.selectionEnd === n;
    // the keys that search (Go to file, Recent Files, Go to symbol, File Structure) set their scope,
    // keeping what was typed; never the browser's (⌘P prints)
    const to = U.scopeKey(e, MAC);
    if (to !== null) {
      e.preventDefault();
      e.stopPropagation();
      if (L.kind !== 'arg' && (st.levels.length > 1 || L.scope !== to)) setScope(to);
      return;
    }
    switch (e.key) {
      case 'ArrowDown': case 'ArrowUp':
        if (L.kind === 'arg' || e.altKey || e.shiftKey) return;
        e.preventDefault();
        if (mod) { const at = U.step(st.flat, -1, e.key === 'ArrowDown' ? -1 : 1); if (at >= 0) { st.moved = st.touched = true; setActive(at); } } else move(e.key === 'ArrowDown' ? 1 : -1);
        return;
      case 'PageDown': case 'PageUp':
        if (L.kind === 'arg') return;
        e.preventDefault();
        move(e.key === 'PageDown' ? PAGE : -PAGE, true);
        return;
      case 'Enter': {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        if (L.kind === 'arg') {
          const t = input.value.trim();
          if (!t) { say(L.row.arg.prompt || 'Type first'); return; }
          const row = L.row;
          fire(row, row.run, e, t);
          return;
        }
        runRow(st.flat[st.active], mod ? 'alt' : 'default', e);
        return;
      }
      case 'Tab':
        e.preventDefault();
        if (e.shiftKey) { goBack(); return; }
        if (L.kind !== 'arg') drill(st.flat[st.active]);
        return;
      case 'ArrowRight':
        if (L.kind !== 'arg' && !e.shiftKey && !mod && !e.altKey && caretAt(input.value.length)) {
          const r = st.flat[st.active];
          if (r && (r.actions || r.choices) && !r.off) { e.preventDefault(); drill(r); }
        }
        return;
      case 'ArrowLeft':
        if (st.levels.length > 1 && !e.shiftKey && !mod && !e.altKey && (caretAt(0) || !input.value)) { e.preventDefault(); goBack(); }
        return;
      case 'Backspace':
        if (e.altKey || mod) return;
        if (!input.value && st.levels.length > 1) { e.preventDefault(); goBack(); return; }
        if (L.kind === 'top' && L.scope && caretAt(0)) { e.preventDefault(); setScope(''); }
        return;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        if (!goBack()) close();
        return;
      default:
    }
  }

  // ---- the ⌘K chord

  // otherDialog reports a dialog other than the palette, which keeps its keys.
  const otherDialog = () => !!document.querySelector('.modal:not(.pal)');

  // chord runs ⌘K and ⌘⇧P: they open the palette (⌘⇧P on its commands), from a terminal too (whose
  // Clear History is Ctrl+L, terminal.js); open, ⌘K closes it. Off the Mac, from a terminal with
  // nothing typed, a second Ctrl+K soon after the first sends that terminal the Ctrl+K the palette
  // took (a shell's kill to the end of the line).
  function chord(e) {
    const k = U.chordKey(e, MAC);
    if (!st.shown) { open({ scope: k === 'commands' ? '>' : '' }); return; }
    if (k === 'commands') { setScope('>'); return; }
    const ctx = st.ctx, L = st.levels[0];
    const kill = !MAC && ctx.origin === 'terminal' && ctx.terminal && st.levels.length === 1 && !L.scope && !L.query && U.termChord(st.openedAt, clock());
    close();
    if (kill && CB.term && typeof CB.term.input === 'function') CB.term.input(ctx.terminal, '\x0b');
  }

  CB.chords.push({ match: e => !!U.chordKey(e, MAC) && (st.shown || !otherDialog()), run: chord });
  CB.help.push([keyText('Mod+K'), 'Search and run anything: commands, places, tickets, files, the agent (the palette; again to close it)'],
    [keyText('Mod+Shift+P'), 'The palette on its commands'],
    [`${keyText('Mod+K')} then ${keyText('Mod+C')}, ${keyText('Mod+U')}…`, 'In an editor: Monaco\'s own chords on that key, as before (the palette shows between the two keys)']);


  // ---- what opens the search with the pointer ([data-search]): the icon under the anvil on the
  // rail, in the Tree's head and on the tab strip, and the status bar's quiet ⌘K

  // wireSearchBox makes them open the palette, or close it again; the keyboard stays where it was,
  // the palette's context.
  function wireSearchBox() {
    const opener = e => (e.target.closest ? e.target.closest('[data-search]') : null);
    if (!document.addEventListener) return;
    for (const b of document.querySelectorAll('[data-search]')) b.setAttribute('aria-keyshortcuts', MAC ? 'Meta+K' : 'Control+K');
    document.addEventListener('mousedown', e => { if (opener(e)) e.preventDefault(); });
    document.addEventListener('click', e => {
      if (!opener(e)) return;
      e.stopPropagation();
      if (CB.hoverCards) CB.hoverCards.closeAll();
      if (st.shown) close(); else open();
    }, true);
  }
  wireSearchBox();

  CB.palette = {
    register, provide, open, close,
    // commands and providers are what registered, in order
    commands: () => [...commands.values()],
    providers: () => providers.slice(),
    // row is a command as its row in a context, for the tests
    row: (id, ctx = {}) => (commands.has(id) ? commandRow(commands.get(id), ctx) : null),
    isOpen: () => st.shown,
    context: () => (st.shown ? st.ctx : null),
    // refresh draws the palette again, asking a provider anew (providerId) or keeping what was asked
    refresh: providerId => {
      if (providerId) { const a = asks.get(providerId); if (a) cancel(a); asks.delete(providerId); }
      if (st.shown) render({ keep: true });
    },
    // state is what the palette shows, for the tests: its scope, query, levels, active row and rows
    state: () => ({
      shown: st.shown, scope: st.levels[0] ? st.levels[0].scope : '', query: level() ? (level().kind === 'arg' ? level().text : level().query) : '',
      levels: st.levels.map(l => l.kind), active: st.flat[st.active] ? st.flat[st.active].id : '', rows: st.flat.map(r => r.id), times: { ...st.times },
    }),
    keyText,
    mac: MAC,
    clock: null, // () => ms: the clock of a terminal's Ctrl+K Ctrl+K off the Mac (performance.now() unless set)
  };
})();
