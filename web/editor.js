'use strict';
// editor.js: the Monaco editor core. It loads Monaco (CB.monaco), its theme, languages and the
// gopls-backed providers, and owns the file models (CB.files): loading, saving, the unsaved buffers
// gopls sees, their drafts on the server (hot exit), diagnostics, and edits other programs make on
// disk. Editor groups, the review tab and the menus build on CB.editor, CB.files and CB.decor.
// Classic script: it loads after vendor/monaco-0.57.0/vs/loader.js and after app.js, which creates
// window.CB.
(() => {
  const U = editorutil;
  const CB = window.CB || (window.CB = {
    emit(name, detail) { document.dispatchEvent(new CustomEvent('cb:' + name, { detail })); },
    on(name, fn) { const h = e => fn(e.detail); document.addEventListener('cb:' + name, h); return () => document.removeEventListener('cb:' + name, h); },
    chords: [], bottomTabs: {}, help: [],
  });

  const VS = 'vendor/monaco-0.57.0/vs';
  const GOPLS_FULL_MAX = 100000; // gopls refuses whole-file semantic tokens above this many bytes
  const STAT_EVERY = 1500;       // ms between checks of the open files on disk
  const MAX_IDLE_MODELS = 30;    // models no tab holds (peek and definition targets) kept for reuse
  const DRAFT_KEEPALIVE = 60 << 10; // bytes of drafts a page going away still sends: keepalive bodies hold 64 KiB in all
  const DRAFT_RETRY = 5000;      // ms before a draft write the network or the server failed goes again
  // baseSize is the editor's font size as Settings has it: its own (ui.editorSize) or the interface's.
  const baseSize = () => (CB.prefs ? themes.codeSize(CB.prefs.get('ui.editorSize', themes.SAME), CB.prefs.get('ui.textSize', themes.TEXT_BASE)) : themes.TEXT_BASE);
  const CODE_SIZE_MIN = 8, CODE_SIZE_MAX = 32;
  const LINE_BASE = 13; // the size whose lines are 20 px high
  const CLIENT = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');

  // INPUT_SELECTOR matches where keys belong to an editor: app.js's window key handler runs only the
  // app chords there. Monaco's find widget, hovers, peek views and quick input live inside
  // .monaco-editor; its context view and menus sit in the editor's host (.cb-editor-host), next to it.
  const INPUT_SELECTOR = '.cb-editor-host, .monaco-editor, .monaco-diff-editor, .context-view, .quick-input-widget, .monaco-menu-container, .cb-compare';
  // WIDGET_INPUTS are the places in an editor where keys type even when its text is read-only.
  const WIDGET_INPUTS = '.find-widget, .rename-box, .quick-input-widget, .suggest-widget, .context-view, .monaco-menu-container, input, textarea:not(.inputarea), [contenteditable="true"]';

  let monaco = null;
  let goplsChanged = null; // a monaco.Emitter: gopls became ready, so tokens and hints are asked again

  // ---------------------------------------------------------------- small helpers

  const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escMd = s => String(s).replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&');
  const fileName = p => p.slice(p.lastIndexOf('/') + 1);
  // namesOf names files: the first four by name, then how many more.
  const namesOf = list => list.slice(0, 4).map(f => fileName(f.path)).join(', ') + (list.length > 4 ? ` and ${list.length - 4} more` : '');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const emit = (name, detail) => CB.emit(name, detail);
  const notify = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.warn(msg));
  // failed says something did not work: a CB.notify.fail, which stays until acted on (id keeps one)
  const failed = (msg, o = {}) => (window.CB && CB.notify && CB.notify.fail ? CB.notify.fail({ text: msg, ...o }) : console.warn(msg));
  const appState = () => (typeof S !== 'undefined' && S) || null;
  const curPid = () => { const s = appState(); return s ? s.pid : null; };
  const projectRoot = pid => { const s = appState(), p = s && Array.isArray(s.projects) ? s.projects.find(x => x.id === pid) : null; return p ? p.path : null; };
  const pref = {
    get(k, d) { try { const v = localStorage.getItem('cb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('cb.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  // req calls the API. Errors carry the HTTP status and the parsed JSON body (a 409's file state).
  async function req(method, path, params = {}, { body, signal, keepalive } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v == null) continue;
      if (Array.isArray(v)) for (const x of v) qs.append(k, x); else qs.append(k, v);
    }
    const q = qs.toString();
    const res = await fetch('/api/' + path + (q ? '?' + q : ''), { method, body, signal, keepalive, headers: body != null ? { 'Content-Type': 'text/plain;charset=utf-8' } : undefined });
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw Object.assign(new Error('unauthorized'), { status: 401 }); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* plain text error */ }
    if (!res.ok) throw Object.assign(new Error((data && data.error) || text.trim() || res.statusText), { status: res.status, data });
    return data;
  }

  // ---------------------------------------------------------------- loading scripts beside Monaco

  // CB.loadScript runs a classic script (xterm.js and its addons, mermaid) once. Monaco's AMD loader
  // defines a global define(), which UMD bundles take to mean "register as an AMD module" instead of
  // setting their globals; mermaid's bundled fastdom checks only typeof define. So the script runs
  // inline with define hidden: inline scripts run during appendChild, so no Monaco chunk can load in
  // that window.
  const scripts = new Map();
  CB.loadScript = src => {
    const url = new URL(src, document.baseURI).href;
    if (!scripts.has(url)) {
      const p = (async () => {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`cannot load ${src}: ${res.status} ${res.statusText}`);
        const el = document.createElement('script');
        el.textContent = (await res.text()) + '\n//# sourceURL=' + url;
        let failed = null;
        const onError = e => { failed = failed || e.error || new Error(e.message); };
        const define = window.define;
        window.addEventListener('error', onError);
        try {
          window.define = undefined;
          document.head.appendChild(el);
        } finally {
          window.define = define;
          window.removeEventListener('error', onError);
        }
        if (failed) throw failed;
      })();
      scripts.set(url, p);
      p.catch(() => scripts.delete(url));
    }
    return scripts.get(url);
  };

  // ---------------------------------------------------------------- Monaco

  CB.monaco = new Promise((resolve, reject) => {
    const amd = window.require;
    if (typeof amd !== 'function' || typeof amd.config !== 'function') {
      reject(new Error('Monaco loader missing: load ' + VS + '/loader.js before editor.js'));
      return;
    }
    amd.config({ paths: { vs: VS } });
    amd(['vs/editor/editor.main'], () => {
      try { monaco = window.monaco; setup(); resolve(monaco); } catch (err) { reject(err); }
    }, err => reject(err instanceof Error ? err : new Error('cannot load Monaco: ' + err)));
  });
  CB.monaco.catch(err => console.error(err));

  function setup() {
    // Bundles injected with <script src> anyway (not through loadScript) then still set their globals
    if (window.define && window.define.amd) delete window.define.amd;
    const L = monaco.languages, ns = n => L[n] || monaco[n];
    // The lean vendor tree has no TypeScript, CSS or HTML workers: their language features stay off
    // (Monarch colouring still works), so opening such a file starts no worker.
    const ts = ns('typescript'), css = ns('css'), html = ns('html'), json = ns('json');
    for (const d of [ts && ts.typescriptDefaults, ts && ts.javascriptDefaults, css && css.cssDefaults, css && css.scssDefaults, css && css.lessDefaults,
      html && html.htmlDefaults, html && html.handlebarDefaults, html && html.razorDefaults]) if (d && d.setModeConfiguration) d.setModeConfiguration({});
    if (json && json.jsonDefaults) json.jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: true, comments: 'ignore', trailingCommas: 'ignore', enableSchemaRequest: false, schemas: [] });
    for (const [name, data] of Object.entries(U.monacoThemes())) monaco.editor.defineTheme(name, data);
    syncTheme();
    registerGrammars();
    goplsChanged = new monaco.Emitter();
    registerProviders();
    registerOpeners();
    keybindings();
    coreActions();
    wirePeekEditors();
    // a diff editor's own onDidDispose never fires: its sides' do, as it goes
    monaco.editor.onDidCreateDiffEditor(d => d.getModifiedEditor().onDidDispose(repointHovers));
    // The editor measures its font when created; JetBrains Mono from Google Fonts may land later
    if (document.fonts) {
      document.fonts.ready.then(() => monaco.editor.remeasureFonts()).catch(() => {});
      document.fonts.addEventListener('loadingdone', () => monaco.editor.remeasureFonts());
    }
  }

  // repointHovers works round Monaco 0.57: each editor made points Monaco's one hover factory at its
  // own services, and a diff editor's two sides' services go with the diff editor. Until another
  // editor is made, every action bar made then throws "InstantiationService has been disposed", the
  // suggest widget of an editor that has not built it yet among them (built when the page is idle,
  // so late on a busy page): that editor shows no completions. An editor made and dropped at once
  // (no model, no DOM in the page, ~2 ms) points the factory back at the page's own services.
  function repointHovers() { monaco.editor.create(document.createElement('div'), { model: null }).dispose(); }

  // monacoTheme is the Monaco theme of the page's colour theme (theme.js). Monaco has one theme for
  // all its editors and for the colour classes of CB.colorize: syncTheme applies the page's on
  // cb:theme, and before colouring code, whichever comes first.
  const monacoTheme = () => themes.monaco(themes.current());
  let shownTheme = '';
  function syncTheme() {
    const name = monacoTheme();
    if (!monaco || name === shownTheme) return;
    monaco.editor.setTheme(name);
    shownTheme = name;
  }
  CB.on('theme', () => {
    syncTheme();
    // the old code shown is coloured again, in the new theme's classes
    if (oldWidget) { const { ed, line } = oldWidget; hideOldCode(); showOldCode(ed, line, { quiet: true }); }
  });

  // registerGrammars adds the languages Monaco lacks: Makefiles and go.mod/go.work.
  function registerGrammars() {
    const L = monaco.languages;
    L.register({ id: 'makefile', filenames: ['Makefile', 'makefile', 'GNUmakefile'], extensions: ['.mk'], aliases: ['Makefile'] });
    L.setMonarchTokensProvider('makefile', { tokenizer: { root: [
      [/#.*$/, 'comment'],
      [/^\s*-?(ifeq|ifneq|ifdef|ifndef|else|endif|include|define|endef|export|unexport|override)\b/, 'keyword'],
      [/^[^\s:#=]+(?=\s*::?(?!=))/, 'type'],
      [/\$[({][^)}]*[)}]|\$[@<^+?*%]/, 'variable'],
      [/"([^"\\]|\\.)*"|'[^']*'/, 'string'],
      [/[:?+!]?=/, 'operator'],
    ] } });
    L.setLanguageConfiguration('makefile', { comments: { lineComment: '#' } });
    L.register({ id: 'gomod', filenames: ['go.mod', 'go.work'], aliases: ['go.mod'] });
    L.setMonarchTokensProvider('gomod', { tokenizer: { root: [
      [/\/\/.*$/, 'comment'],
      [/^\s*(module|go|toolchain|require|replace|exclude|retract|use|godebug|tool)\b/, 'keyword'],
      [/v\d+\.\d+\.\d+[-+\w.]*/, 'number'],
      [/=>/, 'operator'],
      [/"([^"\\]|\\.)*"/, 'string'],
    ] } });
    L.setLanguageConfiguration('gomod', { comments: { lineComment: '//' }, brackets: [['(', ')']] });
  }

  // keybindings frees the keys Workbench owns from Monaco's defaults (the keyboard policy). A rule
  // with command null unbinds a key outright, so Monaco lets the event through; rules added after it
  // still take the key: find next while the find widget is open, and every editor action
  // (CB.editor.addAction), since those bind when an editor is created. Defaults that only move are
  // removed by name ("-command"), which drops that default alone: Alt+Up/Down still page a focused
  // hover.
  function keybindings() {
    const K = monaco.KeyMod, C = monaco.KeyCode;
    const free = keybinding => ({ keybinding, command: null });
    const drop = (keybinding, command) => ({ keybinding, command: '-' + command });
    monaco.editor.addKeybindingRules([
      // Find Usages: Ctrl+G, and Cmd+G except while the find widget is open (then find next)
      free(K.WinCtrl | C.KeyG), free(K.CtrlCmd | C.KeyG),
      { keybinding: K.CtrlCmd | C.KeyG, command: 'editor.action.nextMatchFindAction', when: 'editorFocus && findWidgetVisible' },
      free(K.CtrlCmd | C.KeyE),                       // Recent Files
      free(C.F8), free(K.Shift | C.F8),               // walkthrough steps
      free(K.WinCtrl | C.KeyB),                       // Go to declaration
      free(C.F12), free(K.CtrlCmd | C.F12),           // Go to declaration, File Structure
      free(C.F7), free(K.Shift | C.F7),               // next/previous change
      free(K.Alt | C.F1),                             // Select in Project View
      // Go to line moves to Cmd+L (IntelliJ), off Monaco's expand line selection
      drop(K.CtrlCmd | C.KeyL, 'expandLineSelection'),
      { keybinding: K.CtrlCmd | C.KeyL, command: 'editor.action.gotoLine', when: 'editorFocus' },
      // Alt+Up/Down step through the changes; moving lines goes to Alt+Shift+Up/Down (IntelliJ)
      drop(K.Alt | C.UpArrow, 'editor.action.moveLinesUpAction'), drop(K.Alt | C.DownArrow, 'editor.action.moveLinesDownAction'),
      drop(K.Alt | K.Shift | C.UpArrow, 'editor.action.copyLinesUpAction'), drop(K.Alt | K.Shift | C.DownArrow, 'editor.action.copyLinesDownAction'),
      { keybinding: K.Alt | K.Shift | C.UpArrow, command: 'editor.action.moveLinesUpAction', when: 'editorTextFocus && !editorReadonly' },
      { keybinding: K.Alt | K.Shift | C.DownArrow, command: 'editor.action.moveLinesDownAction', when: 'editorTextFocus && !editorReadonly' },
    ]);
    monaco.editor.registerCommand('cb.hideOldCode', () => { hideOldCode(); });
    monaco.editor.addKeybindingRule({ keybinding: C.Escape, command: 'cb.hideOldCode', when: 'cbOldCodeVisible' });
    // Cmd+S saves in the editors Monaco makes itself too (a peek view's), which have no editor actions
    monaco.editor.registerCommand('cb.saveFocused', () => {
      const ed = monaco.editor.getEditors().find(e => e.hasTextFocus()), f = ed && fileOfModel(ed.getModel());
      return f ? f.save() : undefined;
    });
    monaco.editor.addKeybindingRule({ keybinding: K.CtrlCmd | C.KeyS, command: 'cb.saveFocused', when: 'editorTextFocus' });
  }

  // coreActions are the editor's own commands, in every editor and its F1 palette.
  function coreActions() {
    const K = monaco.KeyMod, C = monaco.KeyCode;
    addAction({ id: 'cb.save', label: 'Save file', keybindings: [K.CtrlCmd | C.KeyS], run: ed => { const f = fileOfModel(ed.getModel()); return f ? f.save() : undefined; } });
    addAction({ id: 'cb.zoomReset', label: 'Reset font size', keybindings: [K.CtrlCmd | C.Digit0], run: ed => setFontSize(ed, baseSize()) });
    for (const t of themes.LIST) addAction({ id: 'cb.theme.' + t.id, label: `Theme: ${t.name}`, run: () => { if (CB.theme) CB.theme.set(t.id); } });
    addAction({
      id: 'cb.contextMenu', label: 'Show editor context menu', keybindings: [K.Shift | C.F10],
      run: ed => {
        const pos = ed.getPosition(), p = pos && ed.getScrolledVisiblePosition(pos), box = ed.getDomNode().getBoundingClientRect();
        runMenuHooks(ed, { x: box.left + (p ? p.left : 0), y: box.top + (p ? p.top + p.height : 0), position: pos, target: null, keyboard: true, event: null });
      },
    });
  }

  // ---------------------------------------------------------------- colorize

  const htmlLines = html => { const parts = String(html).split('<br/>'); if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop(); return parts; };
  const knownLanguages = () => new Set(monaco.languages.getLanguages().map(l => l.id));

  // CB.colorize colours code with Monaco's tokenizer and theme (its .mtkN classes are global, and
  // mean other colours in another theme: cb:theme has the code coloured again): HTML with the lines
  // joined by \n, for <pre> blocks. lang is a fence tag, a Monaco id or a file name.
  // CB.colorizeLines gives one HTML string per line.
  CB.colorizeLines = async (code, lang) => {
    await CB.monaco;
    syncTheme();
    return htmlLines(await monaco.editor.colorize(String(code), U.colorLanguage(lang, knownLanguages()), { tabSize: 4 }));
  };
  CB.colorize = async (code, lang) => (await CB.colorizeLines(code, lang)).join('\n');

  // ---------------------------------------------------------------- files: models and their state

  const files = new Map();      // path -> FileState
  const loads = new Map();      // path -> in-flight load
  const projectGen = new Map(); // pid -> bumped by disposeProject, so loads started before drop their result
  const disposing = new Map();  // pid -> what disposeProject answers, while it asks about the project's unsaved edits
  let useClock = 0;
  // drafts: lists, pid -> promise of a project's drafts (path -> {path, base, client, updated, size,
  // live}), read once per visit of the project; off once the server has no draft routes; restored,
  // the names of files whose edits came back, for one note
  const drafts = { off: false, lists: new Map(), restored: [], restoredTimer: 0 };
  let unloading = false; // pagehide came: models going away keep their drafts

  const fileOfModel = model => { const f = model && files.get(model.uri.path); return f && f.model === model ? f : undefined; };
  const inProject = f => { const root = projectRoot(f.pid); return !!root && f.path.startsWith(root + '/'); };

  // FileState is one file's model and what Workbench knows of it on disk. dirty() compares the
  // model's alternative version id with the one it had when loaded or saved, so undoing back to the
  // saved text is clean again.
  class FileState {
    constructor(path, pid, data) {
      this.path = path;
      this.pid = pid;
      this.marks = null;      // highlighted lines, 0-based inclusive ranges (deep links, walkthrough steps)
      this.markAnchor = null; // where Shift+Click extends marks from
      this.conflict = null;   // {kind: 'modified'|'deleted', hash, stamp, content, kept} while disk and editor disagree
      this.symbols = null;    // {version, list}: /api/symbols as the outline last saw it (breadcrumbs, structure)
      this.refs = 0;          // tabs holding the model (retain)
      this.used = ++useClock;
      this._meta(data);
      this.language = this.binary ? 'plaintext' : U.languageFor(path);
      // A file's model is CB.files' (file: URIs); one somebody else made for the path takes the file.
      const uri = monaco.Uri.file(path), had = monaco.editor.getModel(uri);
      if (had) { had.setValue(data.content); monaco.editor.setModelLanguage(had, this.language); }
      this.model = had || monaco.editor.createModel(data.content, this.language, uri);
      this.savedAlt = this.model.getAlternativeVersionId();
      this._wasDirty = false;
      this._diskStamp = this.stamp; // the stamp the last look at the disk saw
      this._diskGen = 0;            // counts changes seen on disk: answers about the disk from before are stale
      this._q = Promise.resolve();  // buffer uploads, deletes and saves, one at a time
      this._bufVersion = null;      // the version of the buffer the server holds for this page, if any
      this._syncTimer = 0;
      this._saving = null;
      this._reloading = false;
      this._applying = false;
      this._semRange = false;       // gopls refused whole-file tokens: the viewport range provider colours it
      this._noBuffer = false;       // the server keeps no buffer of this file: requests go without v
      this._hints = null;
      this._locs = new Map();
      this._markers = 0;
      this._draftSig = null;        // what the server's draft of the file holds (_sig), null without one
      this._draftClient = null;     // the client that wrote that draft: this page, or the page whose draft it restored
      this._draftTimer = 0;
      this._draftSince = 0;         // when the first edit the draft lacks was made
      this._draftQ = Promise.resolve(); // draft writes and deletes, one at a time
      this._draftBusy = false;      // a write is on its way
      this._draftError = '';        // why the last draft write failed, '' once one went
      this._subs = [this.model.onDidChangeContent(() => this._onContent()), this.model.onWillDispose(() => this._forget())];
    }

    _meta(data) {
      this.rel = data.rel || this.rel || this.path;
      this.branch = data.branch || '';
      this.binary = !!data.binary;
      this.writable = !!data.writable && !this.binary;
      this.readOnlyReason = this.writable ? '' : data.readonly || '';
      this.generated = !!data.generated;
      this.importPath = data.importPath || '';
      this.hash = data.hash || '';
      this.stamp = data.stamp || String(data.mtime || '');
      this.eol = data.eol || (this.binary || typeof data.content !== 'string' ? '' : U.eolOf(data.content) === '\r\n' ? 'crlf' : 'lf');
      this.bom = data.bom != null ? !!data.bom : typeof data.content === 'string' && data.content.charCodeAt(0) === 0xFEFF;
      this.mtime = data.mtime || 0;
      this.size = data.size || 0;
    }

    dirty() { return !this.model.isDisposed() && this.model.getAlternativeVersionId() !== this.savedAlt; }

    // text is the content a save writes: the model's line breaks, with the BOM the file had.
    text() { return this.model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true); }

    // retain keeps the model while a tab shows the file; the returned function lets it go. Models no
    // tab holds stay for reuse until MAX_IDLE_MODELS newer ones push them out (never unsaved ones).
    retain() {
      this.refs++;
      this.used = ++useClock;
      let done = false;
      return () => { if (done) return; done = true; this.refs = Math.max(0, this.refs - 1); this.used = ++useClock; evictIdle(); };
    }

    _syncable() { return this.writable && !this._noBuffer && U.goplsFile(this.path); }
    _enqueue(fn) { const p = this._q.then(fn); this._q = p.catch(() => {}); return p; }

    _onContent() {
      if (this._applying) return;
      this._dirtyChanged();
      if (this.dirty()) this._scheduleDraft(); else this._dropDraft();
      if (!this._syncable()) return;
      clearTimeout(this._syncTimer);
      if (this.dirty()) this._syncTimer = setTimeout(() => { this._enqueue(() => this._upload()).catch(() => {}); }, U.syncDelay(this.model.getValueLength()));
      else if (this._bufVersion != null) this._enqueue(() => this._dropBuffer()).catch(() => {});
    }

    _dirtyChanged() {
      const d = this.dirty();
      if (d === this._wasDirty) return;
      this._wasDirty = d;
      if (d && this.eol === 'mixed' && !this._eolWarned) {
        this._eolWarned = true;
        notify(`${fileName(this.path)} mixes line endings; saving writes ${this.model.getEOL() === '\r\n' ? 'CRLF' : 'LF'} throughout`, 6000);
      }
      emit('file-dirty', { path: this.path, dirty: d });
    }

    // _upload sends the unsaved buffer to the server for gopls, unless it already has this version.
    async _upload() {
      if (this.model.isDisposed() || !this._syncable()) return null;
      if (!this.dirty()) { if (this._bufVersion != null) await this._dropBuffer(); return null; }
      const v = this.model.getVersionId();
      if (this._bufVersion === v) return v;
      let res;
      try {
        res = await req('POST', 'buffer', { project: this.pid, path: this.path, v, version: v, client: CLIENT }, { body: this.model.getValue() });
      } catch (err) {
        if (err.status === 403 || err.status === 404 || err.status === 405) { this._noBuffer = true; return null; }
        throw err;
      }
      if (res && res.kept === false) { this._noBuffer = true; return null; }
      this._bufVersion = v;
      return v;
    }

    async _dropBuffer() {
      this._bufVersion = null;
      await req('DELETE', 'buffer', { project: this.pid, path: this.path, client: CLIENT }).catch(() => {});
    }

    // _synced makes sure gopls sees what the editor shows before a request about a position: the
    // buffer at the current version when unsaved, the file on disk when clean. It returns the
    // version to name in the request (v=), or null.
    async _synced() {
      if (!this._syncable()) return null;
      if (!this.dirty()) { await this._q; return null; }
      clearTimeout(this._syncTimer);
      return this._enqueue(() => this._upload());
    }

    // _sig says what a draft of the model holds: its edits (the alternative version id, which undo
    // returns to) and the base they were made on.
    _sig() { return this.model.getAlternativeVersionId() + '|' + U.draftBase(this); }

    // _draftSafe tells whether leaving the page loses nothing of the file: it has no unsaved edits,
    // or the server's draft holds them.
    _draftSafe() { return !this.dirty() || (!drafts.off && this._draftSig === this._sig()); }

    _draftEnqueue(fn) { const p = this._draftQ.then(fn); this._draftQ = p.catch(() => {}); return p; }

    // _scheduleDraft writes the draft once typing pauses (U.draftDelay).
    _scheduleDraft() {
      if (drafts.off || !this.writable || this._disposed) return;
      const now = Date.now();
      if (!this._draftSince) this._draftSince = now;
      clearTimeout(this._draftTimer);
      this._draftTimer = setTimeout(() => { this._writeDraft().catch(() => {}); }, U.draftDelay(this._draftSince, now));
    }

    // _writeDraft puts the unsaved buffer on the server as the file's draft (PUT /api/drafts) unless
    // the draft there holds it already; a clean model's draft goes instead. keepalive lets the write
    // outlive the page. A write the network or the server failed (a Workbench restarting) goes
    // again after DRAFT_RETRY.
    _writeDraft({ keepalive = false } = {}) {
      clearTimeout(this._draftTimer);
      this._draftTimer = 0;
      return this._draftEnqueue(async () => {
        if (this._disposed || this.model.isDisposed() || drafts.off) return;
        if (!this.dirty()) { await this._deleteDraft(); return; }
        const sig = this._sig();
        this._draftSince = 0;
        if (sig === this._draftSig) return;
        this._draftBusy = true;
        try {
          await req('PUT', 'drafts', { project: this.pid, path: this.path, base: U.draftBase(this), client: CLIENT }, { body: this.text(), keepalive });
          this._draftError = '';
        } catch (err) {
          this._draftError = err.message || String(err);
          if (err.status === 404 || err.status === 405) drafts.off = true;
          else if (!err.status || err.status >= 500) this._draftTimer = setTimeout(() => { this._writeDraft().catch(() => {}); }, DRAFT_RETRY);
          return;
        } finally {
          this._draftBusy = false;
        }
        this._draftSig = sig;
        this._draftClient = CLIENT;
      });
    }

    // _deleteDraft deletes the draft the server holds for this page; a newer one another page wrote
    // stays.
    async _deleteDraft() {
      const client = this._draftClient;
      this._draftSig = this._draftClient = null;
      if (client == null || drafts.off) return;
      await req('DELETE', 'drafts', { project: this.pid, path: this.path, client }).catch(() => {});
    }

    // _dropDraft deletes the file's draft once the writes before are through: the model is clean
    // again (saved, undone to the saved text, reloaded) or its edits were discarded.
    _dropDraft() {
      clearTimeout(this._draftTimer);
      this._draftTimer = 0;
      this._draftSince = 0;
      if (this._draftClient == null && !this._draftBusy) return Promise.resolve();
      return this._draftEnqueue(() => this._deleteDraft());
    }

    // _restore puts a draft back into the model just loaded (from disk, or empty when the file is
    // gone): its text becomes unsaved edits, one undo step from the disk's. The disk changed since
    // the draft's base: the conflict banner (Compare / Load disk version / Keep mine); gone from
    // disk: Save / Close. The page answers for the draft from now on.
    _restore(draft, disk) {
      const how = U.draftRestore(draft, disk);
      if (how === 'skip') return;
      this._draftClient = draft.client || '';
      if (how === 'same') { this._dropDraft(); return; }
      this._setText(draft.text, { eol: /[\r\n]/.test(draft.text) });
      if (how === 'conflict') { this.hash = draft.base; this._setConflict('modified', disk); }
      else if (how === 'deleted') this._setConflict('deleted', null);
      this._draftSig = this._sig();
      noteRestored(this.path);
    }

    // save writes the model to disk: Go files are formatted first (organize imports and gofmt, one
    // undo step) unless format is false, and the server refuses (409) when the file changed on disk
    // since it was loaded.
    // A clean model is not written. It resolves to whether the file was saved. A save asked for
    // while one runs follows it, so what was typed meanwhile is saved too.
    save({ overwrite = false, format = true } = {}) {
      if (this._saving) return this._saveNext || (this._saveNext = this._saving.catch(() => {}).then(() => { this._saveNext = null; return this.save({ overwrite, format }); }));
      this._saving = this._enqueue(() => this._save(overwrite, format)).finally(() => { this._saving = null; });
      return this._saving;
    }

    async _save(overwrite, format) {
      if (this.model.isDisposed()) return false;
      if (!this.writable) { notify(`${fileName(this.path)} is read-only`); return false; }
      const c = this.conflict, gone = !!(c && c.kind === 'deleted');
      if (!this.dirty() && !gone && !overwrite) return true;
      clearTimeout(this._syncTimer);
      if (format && this.language === 'go') await this._format();
      if (this.model.isDisposed()) return false;
      const version = this.model.getVersionId(), alt = this.model.getAlternativeVersionId();
      const base = gone ? 'new' : c && (c.kept || overwrite) && c.hash ? c.hash : this.hash;
      let res;
      try {
        res = await req('PUT', 'file', { project: this.pid, path: this.path, base, version, client: CLIENT }, { body: this.text() });
      } catch (err) {
        if (err.status === 409) { this._conflictFromSave(err.data || {}); return false; }
        failed(`Cannot save ${fileName(this.path)}: ${err.message}`);
        return false;
      }
      this.hash = res.hash || this.hash;
      this.stamp = res.stamp || this.stamp;
      this._diskStamp = this.stamp;
      this.mtime = res.mtime || this.mtime;
      this.size = res.size || this.size;
      this.savedAlt = alt;
      this._bufVersion = null; // the server drops the buffer a save replaces
      if (this.conflict) { this.conflict = null; emit('file-conflict', { path: this.path, kind: null, file: this }); }
      this._dirtyChanged();
      emit('file-saved', { path: this.path, file: this });
      if (this.dirty()) this._onContent(); // typed on while saving: that buffer goes to gopls again, its draft too
      else this._dropDraft();
      refreshChanges();
      applyDiag(this.path);
      return true;
    }

    // _format asks the server for the edits that format the Go buffer and applies them in one undo
    // step, unless the user typed meanwhile. A file that doesn't parse is saved as it is.
    async _format() {
      const v = this.model.getVersionId();
      let res;
      try {
        res = await req('POST', 'format', { project: this.pid, path: this.path, v, version: v, client: CLIENT }, { body: this.model.getValue() });
      } catch (err) {
        if (err.status !== 404 && err.status !== 405) failed(`Not formatted: ${err.message}`, { id: 'format:' + this.path });
        return;
      }
      this._bufVersion = null; // formatting put its own text into the server's buffer
      if (res && res.error && !/CRLF/.test(res.error)) failed(`Not formatted: ${res.error}`, { id: 'format:' + this.path });
      const steps = U.formatSteps(res);
      if (!steps.length || this.model.isDisposed() || this.model.getVersionId() !== v) return;
      this.model.pushStackElement();
      for (const step of steps) this.model.pushEditOperations([], step, () => null);
      this.model.pushStackElement();
    }

    _conflictFromSave(disk) {
      if (disk.exists === false) { this._setConflict('deleted', null); return; }
      this._setConflict('modified', { hash: disk.hash, stamp: disk.stamp });
      this._diskStamp = disk.stamp || this._diskStamp;
    }

    // _setConflict records that disk and editor disagree; the host shows a banner (conflictBanner).
    _setConflict(kind, disk) {
      const c = { kind, hash: (disk && disk.hash) || '', stamp: (disk && disk.stamp) || '', content: disk && typeof disk.content === 'string' && !disk.binary ? disk.content : null, kept: false };
      const was = this.conflict;
      if (was && was.kind === c.kind && was.hash === c.hash && (was.kept || c.kind === 'deleted')) return;
      this.conflict = c;
      emit('file-conflict', { path: this.path, kind, file: this });
      if (this.dirty()) this._scheduleDraft(); // its base may have changed
    }

    // resolveConflict answers the banner: 'disk' loads the file on disk (undoable), 'mine' keeps the
    // editor's text, and the next save overwrites the disk.
    async resolveConflict(choice) {
      const c = this.conflict;
      if (!c) return;
      if (choice === 'mine') {
        this.conflict = { ...c, kept: true };
        emit('file-conflict', { path: this.path, kind: null, kept: true, file: this });
        if (this.dirty()) this._scheduleDraft(); // the disk is the edits' base now
        return;
      }
      if (c.kind === 'deleted') return;
      await this.reload({ force: true });
    }

    // reload reads the file from disk. A clean model takes the new text as minimal edits; an unsaved
    // one gets a conflict unless force. It resolves to whether the model changed.
    async reload({ force = false } = {}) {
      this._reloading = true;
      try {
        const data = await req('GET', 'file', { project: this.pid, path: this.path });
        return this._took(data, force);
      } catch (err) {
        if (err.status === 404) { this._setConflict('deleted', null); return false; }
        throw err;
      } finally {
        this._reloading = false;
      }
    }

    // discard drops the unsaved edits: the model takes the file on disk again. A file gone from disk
    // keeps its text, but not its draft.
    discard() {
      return this.reload({ force: true }).then(changed => {
        if (this.conflict && this.conflict.kind === 'deleted') this._dropDraft();
        return changed;
      });
    }

    _took(data, force) {
      if (this.model.isDisposed()) return false;
      this._diskStamp = data.stamp || this._diskStamp;
      if (data.hash && data.hash === this.hash && !data.binary === !this.binary && !(force && this.dirty())) {
        this.stamp = data.stamp || this.stamp;
        if (this.conflict) {
          this.conflict = null;
          emit('file-conflict', { path: this.path, kind: null, file: this });
          if (this.dirty()) this._scheduleDraft();
        }
        return false;
      }
      if (this.dirty() && !force) { this._setConflict('modified', data); return false; }
      this._applyDisk(data);
      return true;
    }

    // _applyDisk makes the model the file on disk, as minimal edits (_setText).
    _applyDisk(data) {
      const m = this.model, wasWritable = this.writable;
      this._diskGen++;
      this._applying = true;
      try {
        if (data.binary || this.binary) m.setValue(String(data.content || ''));
        else this._setText(data.content);
      } finally {
        this._applying = false;
      }
      this._meta(data);
      this._diskStamp = this.stamp;
      this.savedAlt = m.getAlternativeVersionId();
      this._hints = null;
      if (this.conflict) { this.conflict = null; emit('file-conflict', { path: this.path, kind: null, file: this }); }
      clearTimeout(this._syncTimer);
      if (this._bufVersion != null) this._enqueue(() => this._dropBuffer()).catch(() => {});
      this._dropDraft();
      this._dirtyChanged();
      if (wasWritable !== this.writable) for (const ed of editors) if (ed.getModel() === m) applyReadOnly(ed);
      applyDiag(this.path);
    }

    // _setText gives the model text as edits of the changed hunks only, one undo step, so the caret,
    // folding and decorations elsewhere stay where they were. eol false keeps the model's line break.
    _setText(text, { eol = true } = {}) {
      const m = this.model, content = String(text).replace(/^\uFEFF/, ''), want = U.eolOf(content);
      if (eol && m.getEOL() !== want) m.pushEOL(want === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      const edits = U.reloadEdits(m.getLinesContent(), U.splitLines(content), m.getEOL());
      if (edits.length) { m.pushStackElement(); m.pushEditOperations([], edits, () => null); m.pushStackElement(); }
    }

    _polled() { return !this._disposed && !this.model.isDisposed() && (this.writable || inProject(this)); }

    _onStat(st) {
      if (this._saving || this._reloading || this._disposed) return;
      if (!st.exists) {
        if (!this.conflict || this.conflict.kind !== 'deleted') { this._diskStamp = ''; this._setConflict('deleted', null); }
        return;
      }
      if (st.stamp && st.stamp !== this._diskStamp) {
        this._diskStamp = st.stamp;
        this._diskGen++;
        this.reload().then(changed => { if (changed) { emit('file-reloaded', { path: this.path, file: this }); refreshChanges(this.pid, true); } else if (this.conflict) refreshChanges(this.pid, true); }).catch(() => {});
      }
    }

    // dispose drops the model (and the buffer gopls holds for it, and its draft).
    dispose() {
      if (this._disposed) return;
      this._forget();
      if (!this.model.isDisposed()) this.model.dispose();
    }

    // _forget drops everything but the model itself; it also runs when another module disposes it.
    _forget() {
      if (this._disposed) return;
      this._disposed = true;
      clearTimeout(this._syncTimer);
      if (this._bufVersion != null) req('DELETE', 'buffer', { project: this.pid, path: this.path, client: CLIENT }).catch(() => {});
      if (!unloading) this._dropDraft(); // its edits were discarded
      for (const s of this._subs) s.dispose();
      if (oldWidget && oldWidget.ed.getModel() === this.model) hideOldCode();
      if (files.get(this.path) === this) files.delete(this.path);
      emit('file-disposed', { path: this.path });
    }
  }

  // get loads a file into a model (once; later calls share it). pid names the project the file is
  // read through, the active one by default.
  function getFile(path, { pid } = {}) {
    const have = files.get(path);
    if (have && !have._disposed) { have.used = ++useClock; return Promise.resolve(have); }
    if (loads.has(path)) return loads.get(path);
    const project = pid || curPid();
    const gen = projectGen.get(project) || 0;
    const p = (async () => {
      await CB.monaco;
      if (!project) throw new Error('no project');
      const [disk, list] = await Promise.all([req('GET', 'file', { project, path }).catch(err => err), draftList(project)]);
      const loaded = () => {
        if ((projectGen.get(project) || 0) !== gen) throw new Error('project changed');
        const again = files.get(path);
        return again && !again._disposed ? again : null;
      };
      let again = loaded();
      if (again) return again;
      // A draft of the file comes back into its model; one of a file gone from disk keeps it open
      const draft = list.has(path) ? await req('GET', 'drafts/text', { project, path }).then(d => (d && typeof d.text === 'string' ? d : null), () => null) : null;
      const gone = disk instanceof Error;
      if (gone && !(disk.status === 404 && draft)) throw disk;
      if ((again = loaded())) return again;
      const f = new FileState(path, project, gone ? { path, content: '', writable: true } : disk);
      files.set(path, f);
      if (draft) f._restore(draft, gone ? null : disk);
      applyDiag(path);
      evictIdle();
      startLoops();
      return f;
    })();
    loads.set(path, p);
    p.then(() => loads.delete(path), () => loads.delete(path));
    return p;
  }

  // evictIdle disposes the oldest models no tab holds, keeping MAX_IDLE_MODELS of them.
  function evictIdle() {
    const idle = [...files.values()].filter(f => !f.refs && !f._disposed && !f._saving && !f.dirty() && !f.model.isAttachedToEditor());
    for (const path of U.pickEvictions(idle.map(f => ({ key: f.path, used: f.used })), MAX_IDLE_MODELS)) files.get(path).dispose();
  }

  // refreshChanges reloads the Changes data after Workbench or someone else changed a file; for
  // edits made elsewhere it also re-indexes the project (the tree's dirty marks), debounced.
  let changesTimer = 0, reindexTimer = 0;
  function refreshChanges(pid, external) {
    clearTimeout(changesTimer);
    changesTimer = setTimeout(() => { if (typeof loadChanges === 'function') loadChanges(); }, external ? 500 : 0);
    if (!external || !pid) return;
    clearTimeout(reindexTimer);
    reindexTimer = setTimeout(() => { req('POST', 'projects/reindex', { project: pid }).catch(() => {}); }, 3000);
  }

  // ---------------------------------------------------------------- drafts (hot exit)

  // While a file has unsaved edits its buffer goes to the server as a draft (PUT /api/drafts), so a
  // browser crash, a reload or a Workbench restart loses nothing: a page loading the file puts the
  // draft back as unsaved edits (FileState._restore), and groups.js offers the drafts of files no
  // tab shows. A draft goes once its file is saved, clean again or its edits are discarded.

  // draftList is a project's drafts by path, read once per visit to the project; none where the
  // server keeps no drafts.
  function draftList(pid) {
    if (drafts.off || !pid) return Promise.resolve(new Map());
    let p = drafts.lists.get(pid);
    if (!p) {
      p = req('GET', 'drafts', { project: pid }).then(list => new Map((list || []).map(d => [d.path, d])), err => {
        if (err.status === 404 || err.status === 405) drafts.off = true;
        if (drafts.lists.get(pid) === p) drafts.lists.delete(pid);
        return new Map();
      });
      drafts.lists.set(pid, p);
    }
    return p;
  }

  // keepDrafts writes the unsaved edits of files whose last tabs close as their drafts at once, rather
  // than when typing pauses, so that the close loses nothing: true once the server holds each, else
  // false with a failure saying why, the tabs to stay.
  async function keepDrafts(dirty) {
    await Promise.all(dirty.map(f => f._writeDraft().catch(() => {})));
    const lost = dirty.filter(f => !f._draftSafe());
    if (!lost.length) return true;
    const err = lost.map(f => f._draftError).find(Boolean);
    const why = drafts.off ? 'Workbench keeps no drafts here' : err ? `Workbench did not keep the draft: ${err}` : 'Workbench did not keep the draft';
    CB.notify.fail({ text: `Not closed: the unsaved changes of ${namesOf(lost)} could not be kept`, also: `${why}. Save or discard them, then close.` });
    return false;
  }

  // noteRestored says whose unsaved edits came back, once for the files loading together.
  function noteRestored(path) {
    drafts.restored.push(fileName(path));
    clearTimeout(drafts.restoredTimer);
    drafts.restoredTimer = setTimeout(() => {
      const names = drafts.restored.splice(0);
      notify(`Restored unsaved changes in ${names.length === 1 ? names[0] : names.length + ' files'}`, 3000);
    }, 300);
  }

  // flushDrafts writes the drafts still to write at once rather than when typing pauses: the page
  // went to the background, or goes away. keepalive writes outlive the page but carry
  // DRAFT_KEEPALIVE bytes in all; the bigger ones are left to beforeunload, which asks first.
  function flushDrafts(keepalive) {
    if (drafts.off) return;
    const due = [...files.values()].filter(f => !f._disposed && f.writable && !f._draftBusy && !f._draftSafe());
    if (!keepalive) { for (const f of due) f._writeDraft().catch(() => {}); return; }
    const enc = new TextEncoder();
    const sized = due.filter(f => f.model.getValueLength() <= DRAFT_KEEPALIVE).map(f => ({ key: f.path, bytes: enc.encode(f.text()).length }));
    for (const path of U.keepaliveBatch(sized, DRAFT_KEEPALIVE)) files.get(path)._writeDraft({ keepalive: true }).catch(() => {});
  }

  // recheckDrafts makes sure, as the page comes back to the foreground, that the server still holds
  // the drafts of its unsaved edits: another page may have discarded them as left behind, or written
  // its own since. Those go again (U.draftRecheck).
  async function recheckDrafts() {
    if (drafts.off) return;
    const mine = [...files.values()].filter(f => !f._disposed && f.dirty() && f._draftSig != null);
    for (const pid of new Set(mine.map(f => f.pid))) {
      let list;
      try { list = await req('GET', 'drafts', { project: pid }); } catch { continue; }
      const held = new Map((list || []).map(d => [d.path, d]));
      for (const f of mine) {
        if (f.pid !== pid || f._disposed || U.draftRecheck(held.get(f.path), f._draftClient) === 'ok') continue;
        f._draftSig = null;
        f._scheduleDraft();
      }
    }
  }

  CB.on('project', d => { if (d && d.pid) drafts.lists.delete(d.pid); });

  // ---------------------------------------------------------------- files changed on disk

  let statTimer = 0, statBusy = false, statOff = false;
  const visible = () => document.visibilityState === 'visible';

  function scheduleStat(ms = STAT_EVERY) {
    clearTimeout(statTimer);
    if (!statOff && visible() && files.size) statTimer = setTimeout(pollStat, ms);
  }

  // pollStat compares the stamps of the open files with the disk (one request per project) and
  // reloads the ones that changed: edits from Claude sessions or any other program.
  async function pollStat() {
    clearTimeout(statTimer);
    if (statBusy || statOff) return;
    statBusy = true;
    try {
      const byPid = new Map();
      for (const f of files.values()) if (f._polled()) { if (!byPid.has(f.pid)) byPid.set(f.pid, []); byPid.get(f.pid).push(f.path); }
      for (const [pid, paths] of byPid) {
        for (let i = 0; i < paths.length; i += 200) {
          let res;
          try { res = await req('GET', 'stat', { project: pid, path: paths.slice(i, i + 200), client: CLIENT }); } catch (err) {
            if (err.status === 404 || err.status === 405) { statOff = true; return; }
            continue;
          }
          for (const st of res || []) { const f = files.get(st.path); if (f && f.pid === pid) f._onStat(st); }
        }
      }
    } finally {
      statBusy = false;
      scheduleStat();
    }
  }

  // ---------------------------------------------------------------- diagnostics

  const diag = { pid: null, epoch: '', seq: 0, entries: new Map(), running: false, ctrl: null, off: false, switchedAt: -Infinity };
  // DIAG_QUIET_MS: a switch's reads go first; the long poll, which holds a connection for up to its
  // wait, asks again only this long after the last switch (perf r35)
  const DIAG_QUIET_MS = 2000;

  // diagLoop long-polls gopls's diagnostics of the active project while the page is visible and
  // turns them into markers. Entries for files without a model wait until one is loaded.
  async function diagLoop() {
    let backoff = 0;
    while (!diag.off && visible()) {
      const quiet = diag.switchedAt + DIAG_QUIET_MS - performance.now();
      if (quiet > 0) { await sleep(quiet); continue; }
      const pid = curPid();
      if (!pid || ![...files.values()].some(f => f.pid === pid)) return;
      if (pid !== diag.pid) resetDiag(pid);
      const touch = [...files.values()].filter(f => f.pid === pid && f._bufVersion != null).map(f => f.path);
      diag.ctrl = new AbortController();
      let res;
      try {
        res = await req('GET', 'diagnostics', { project: pid, since: diag.seq, epoch: diag.epoch, wait: 20, touch, client: CLIENT }, { signal: diag.ctrl.signal });
        backoff = 0;
      } catch (err) {
        if (err.name === 'AbortError') continue;
        if (err.status === 404 || err.status === 405) { diag.off = true; return; }
        backoff = Math.min(30000, backoff ? backoff * 2 : 1000);
        await sleep(backoff);
        continue;
      }
      if (pid !== diag.pid || !res) continue;
      if (res.reset || (diag.epoch && res.epoch !== diag.epoch)) clearDiag();
      diag.epoch = res.epoch || '';
      diag.seq = res.seq || 0;
      for (const e of res.files || []) { diag.entries.set(e.path, e); applyDiag(e.path); }
    }
  }

  function startDiag() {
    if (diag.running || diag.off || !monaco) return;
    diag.running = true;
    diagLoop().catch(err => console.error(err)).finally(() => { diag.running = false; });
  }

  function resetDiag(pid) { clearDiag(); diag.pid = pid; diag.epoch = ''; diag.seq = 0; }

  function clearDiag() {
    const paths = [...diag.entries.keys()];
    diag.entries.clear();
    for (const p of paths) applyDiag(p);
  }

  // applyDiag shows the diagnostics of path as markers when they describe what its model holds.
  function applyDiag(path) {
    const f = files.get(path), e = diag.entries.get(path);
    if (!f || f.model.isDisposed()) return;
    if (!e) {
      if (f._markers) { monaco.editor.setModelMarkers(f.model, 'gopls', []); f._markers = 0; emit('diagnostics', { path, errors: 0, warnings: 0, infos: 0, hints: 0 }); }
      return;
    }
    if (!U.diagApplies(e, { dirty: f.dirty(), version: f.model.getVersionId(), hash: f.hash, client: CLIENT })) return;
    const markers = U.diagMarkers(e.diagnostics).map(m => ({
      ...m,
      code: m.code && typeof m.code === 'object' ? { value: m.code.value, target: monaco.Uri.parse(m.code.target) } : m.code,
      relatedInformation: m.relatedInformation && m.relatedInformation.map(r => ({ ...r, resource: monaco.Uri.parse(r.uri) })),
    }));
    monaco.editor.setModelMarkers(f.model, 'gopls', markers);
    f._markers = markers.length;
    emit('diagnostics', { path, ...U.diagCounts(markers) });
  }

  function startLoops() { scheduleStat(); startDiag(); }

  document.addEventListener('visibilitychange', () => {
    if (!visible()) { clearTimeout(statTimer); if (diag.ctrl) diag.ctrl.abort(); flushDrafts(false); return; }
    pollStat();
    // buffers expire on the server while nobody renews them: send the unsaved ones again
    for (const f of files.values()) if (f.dirty() && f._syncable()) { f._bufVersion = null; f._onContent(); }
    startDiag();
    recheckDrafts().catch(() => {});
  });
  window.addEventListener('focus', () => { if (files.size) pollStat(); });
  // A page going away writes the drafts it still owes, and closes its buffers, so gopls goes back to
  // the files on disk: all=1 also covers an upload still in flight, and the paths cover servers that
  // only take paths.
  window.addEventListener('pagehide', () => {
    unloading = true;
    flushDrafts(true);
    const byPid = new Map();
    for (const f of files.values()) if (f._bufVersion != null || (f.dirty() && f._syncable())) { if (!byPid.has(f.pid)) byPid.set(f.pid, []); byPid.get(f.pid).push(f.path); }
    for (const [pid, paths] of byPid) {
      const qs = new URLSearchParams({ project: pid, client: CLIENT, all: '1' });
      for (const p of paths) qs.append('path', p);
      fetch('/api/buffer?' + qs, { method: 'DELETE', keepalive: true }).catch(() => {});
    }
  });
  // Back from the back/forward cache: the server dropped those buffers at pagehide
  window.addEventListener('pageshow', e => {
    if (!e.persisted) return;
    unloading = false;
    for (const f of files.values()) { f._bufVersion = null; if (f.dirty()) f._onContent(); }
    startLoops();
  });
  // Leaving the page asks first only while unsaved edits lack their draft: a write still to come or
  // on its way, one that failed, a server keeping no drafts. The small ones still go (keepalive).
  window.addEventListener('beforeunload', e => {
    flushDrafts(true);
    if ([...files.values()].some(f => !f._draftSafe())) { e.preventDefault(); e.returnValue = ''; }
  });
  const diagSwitched = () => { diag.switchedAt = performance.now(); if (diag.ctrl) diag.ctrl.abort(); };
  CB.on('workspace', diagSwitched);
  CB.on('project', () => { diagSwitched(); startDiag(); for (const f of files.values()) if (f.pid === curPid() && f.dirty() && f._syncable()) { f._bufVersion = null; f._onContent(); } });

  // gopls finished loading: ask again for what failed while it loaded
  const goplsState = new Map();
  CB.on('status', d => {
    if (!d || !d.status || !goplsChanged) return;
    const prev = goplsState.get(d.pid);
    goplsState.set(d.pid, d.status.gopls);
    if (prev && prev !== 'ready' && d.status.gopls === 'ready') {
      for (const f of files.values()) if (f.pid === d.pid) { f._hints = null; f._locs.clear(); }
      goplsChanged.fire();
    }
  });

  // ---------------------------------------------------------------- gopls-backed providers

  // goplsReq asks the server about a file, naming the buffer version when the model is unsaved; a
  // 409 means the server holds another version, so the buffer goes again and the request is retried.
  // at, when set, is the buffer version the answer must describe: if the model moved on before its
  // buffer went out, the request fails as 'busy'.
  async function goplsReq(f, endpoint, params, at) {
    for (let attempt = 0; ; attempt++) {
      const v = await f._synced();
      if (at && v !== at) throw new Error('busy: the buffer changed');
      try {
        const answer = await req('GET', endpoint, { project: f.pid, path: f.path, ...params, client: CLIENT, ...(v ? { v } : {}) });
        if (CB.goplsFailed) { CB.goplsFailed = null; CB.emit('gopls-failed', {}); }
        return answer;
      } catch (err) {
        if (err.status >= 500) { CB.goplsFailed = { text: String(err.message || err), at: Date.now() }; CB.emit('gopls-failed', CB.goplsFailed); }
        if (err.status !== 409 || attempt) throw err;
        f._bufVersion = null;
      }
    }
  }

  const posParams = p => ({ line: p.lineNumber - 1, char: p.column - 1 });
  const LEGEND = { tokenTypes: U.SEM_TYPES, tokenModifiers: U.SEM_MODS };

  // held keeps the models the last answer of each endpoint points into, which its peek may still
  // show (references across many files), until that endpoint answers again.
  const held = new Map(); // endpoint -> releases
  function holdTargets(endpoint, paths) {
    const next = paths.map(p => files.get(p)).filter(Boolean).map(t => t.retain());
    for (const release of held.get(endpoint) || []) release();
    held.set(endpoint, next);
  }

  // locations asks gopls for definition-like locations and loads every target file into a model
  // first: Monaco only peeks, and the opener only switches synchronously, into existing models.
  function locations(endpoint) {
    return async (model, position, extra) => {
      const f = fileOfModel(model);
      if (!f) return [];
      const key = `${endpoint}|${model.getVersionId()}|${position.lineNumber}:${position.column}|${extra ? JSON.stringify(extra) : ''}`;
      const pathsOf = locs => [...new Set(locs.map(l => l.path))].slice(0, 40);
      let p = f._locs.get(key);
      if (!p) {
        p = (async () => {
          const locs = (await goplsReq(f, endpoint, { ...posParams(position), ...(extra || {}) })) || [];
          const loading = []; // each target is held as it loads, so loading the next ones can't evict it
          await Promise.all(pathsOf(locs).map(path => getFile(path, { pid: f.pid }).then(t => { loading.push(t.retain()); }, () => null)));
          holdTargets(endpoint, pathsOf(locs));
          for (const release of loading) release();
          return locs;
        })();
        if (f._locs.size > 20) f._locs.clear();
        f._locs.set(key, p);
        p.catch(() => f._locs.delete(key));
      }
      const locs = await p.catch(err => {
        if (endpoint === 'definition' && !/^busy/.test(String(err && err.message))) failed(`Cannot go to the definition: ${(err && err.message) || err}`);
        return [];
      });
      holdTargets(endpoint, pathsOf(locs));
      return locs.filter(l => fileOfModel(monaco.editor.getModel(monaco.Uri.file(l.path)))).map(l => ({ uri: monaco.Uri.file(l.path), range: U.locRange(l) }));
    };
  }

  // semTokens asks gopls for the semantic tokens of the text Monaco asked about; Monaco moves them
  // along with the edits made while the request ran. That text is the buffer at this version, or the
  // file on disk as loaded; an answer that may describe other text (the buffer moved on before it
  // went out, the disk changed meanwhile, the tokens overrun the lines) fails as 'busy', and Monaco
  // asks again after the next change.
  async function semTokens(f, model, params) {
    const v = model.getVersionId(), gen = f._diskGen;
    let res;
    try { res = await goplsReq(f, 'semantic', params, f.dirty() ? v : 0); } catch (err) {
      if (/too large/i.test(err.message)) f._semRange = true;
      throw /^busy/.test(err.message) ? err : new Error('busy: ' + err.message);
    }
    if (model.isDisposed() || !res || !res.data || !res.legend) return null;
    if (f._diskGen !== gen) throw new Error('busy: the file changed on disk');
    const data = U.remapTokens(res.data, res.legend);
    if (model.getVersionId() === v && !U.tokensFit(data, model.getLineCount(), l => model.getLineLength(l + 1))) throw new Error('busy: tokens for other text');
    return { data };
  }

  function registerProviders() {
    const L = monaco.languages;
    L.registerDocumentSemanticTokensProvider('go', {
      getLegend: () => LEGEND,
      onDidChange: goplsChanged.event,
      // Above 100 KB gopls refuses whole-file tokens. Returning null would mark the tokens complete
      // and stop the range provider; an error saying "busy" leaves it in charge.
      async provideDocumentSemanticTokens(model) {
        const f = fileOfModel(model);
        if (!f) return null;
        if (f._semRange || model.getValueLength() > GOPLS_FULL_MAX) throw new Error('busy: large file, the visible lines are coloured');
        return semTokens(f, model, {});
      },
      releaseDocumentSemanticTokens() {},
    });
    // Monaco drops a range's tokens itself when the model changed meanwhile
    L.registerDocumentRangeSemanticTokensProvider('go', {
      getLegend: () => LEGEND,
      onDidChange: goplsChanged.event,
      async provideDocumentRangeSemanticTokens(model, range) {
        const f = fileOfModel(model);
        if (!f) return null;
        return semTokens(f, model, { start: range.startLineNumber - 1, end: range.endLineNumber }).catch(() => null);
      },
    });
    L.registerHoverProvider('go', {
      async provideHover(model, position) {
        const f = fileOfModel(model), w = model.getWordAtPosition(position);
        if (!f || !w) return null;
        let res;
        try { res = await goplsReq(f, 'hover', posParams(position)); } catch { return null; }
        if (!res || !res.markdown) return null;
        return { range: new monaco.Range(position.lineNumber, w.startColumn, position.lineNumber, w.endColumn), contents: [{ value: res.markdown, isTrusted: false, supportHtml: false }] };
      },
    });
    L.registerInlayHintsProvider('go', {
      onDidChangeInlayHints: goplsChanged.event,
      async provideInlayHints(model, range, token) {
        const none = { hints: [], dispose() {} }, f = fileOfModel(model);
        if (!f) return none;
        const v = model.getVersionId(), gen = f._diskGen;
        if (!f._hints || f._hints.version !== v) f._hints = { version: v, list: goplsReq(f, 'hints', {}, f.dirty() ? v : 0).then(l => (f._diskGen === gen ? l : null), () => null) };
        const hints = f._hints, list = await hints.list;
        if (!list) { if (f._hints === hints) f._hints = null; return none; }
        if (token.isCancellationRequested || model.isDisposed()) return none;
        const K = L.InlayHintKind;
        return {
          hints: U.hintSpecs(list, range.startLineNumber, range.endLineNumber).map(h => ({
            position: { lineNumber: h.lineNumber, column: h.column }, label: h.label,
            kind: h.kind === 'parameter' ? K.Parameter : K.Type, paddingRight: h.kind === 'parameter', paddingLeft: h.kind !== 'parameter',
          })),
          dispose() {},
        };
      },
    });
    L.registerDefinitionProvider('go', { provideDefinition: locations('definition') });
    L.registerImplementationProvider('go', { provideImplementation: locations('implementation') });
    L.registerTypeDefinitionProvider('go', { provideTypeDefinition: locations('typedefinition') });
    const refs = locations('references');
    L.registerReferenceProvider('go', { provideReferences: (model, position, ctx) => refs(model, position, { decl: ctx && ctx.includeDeclaration ? '1' : '0' }) });
    L.registerDocumentHighlightProvider('go', {
      async provideDocumentHighlights(model, position) {
        const f = fileOfModel(model);
        if (!f) return [];
        try {
          const res = await goplsReq(f, 'highlights', posParams(position));
          return (res || []).map(h => ({ range: new monaco.Range(h.line + 1, h.char + 1, h.line + 1, h.endChar + 1), kind: Math.max(0, (h.kind || 1) - 1) }));
        } catch { return []; }
      },
    });
    // Symbols drive sticky scroll (stickyScroll.defaultModel 'outlineModel') and the quick outline;
    // the flat list stays on the file for breadcrumbs and the palette's File Structure (its @ scope).
    L.registerDocumentSymbolProvider('go', {
      displayName: 'gopls',
      async provideDocumentSymbols(model) {
        const f = fileOfModel(model);
        if (!f) return [];
        const v = model.getVersionId();
        let list;
        try { list = await goplsReq(f, 'symbols', {}); } catch { list = f.symbols ? f.symbols.list : []; }
        if (model.isDisposed()) return [];
        if (f.symbols === null || f.symbols.version !== v || f.symbols.list !== list) { f.symbols = { version: v, list: list || [] }; emit('symbols', { path: f.path }); }
        return U.symbolTree(list, model.getLineCount(), n => model.getLineLength(n));
      },
    });
  }

  // ---------------------------------------------------------------- navigation

  // registerOpeners routes every jump Monaco makes (Ctrl/Cmd+Click, Go to Definition, peek's open,
  // references) through CB.open, which manages tabs, groups and history, and opens links from
  // hovers deliberately (gopls hovers link pkg.go.dev).
  function registerOpeners() {
    monaco.editor.registerEditorOpener({
      openCodeEditor(source, resource, selection) {
        if (resource.scheme !== 'file') return false;
        const r = selection && ('startLineNumber' in selection ? selection : { startLineNumber: selection.lineNumber, startColumn: selection.column, endLineNumber: selection.lineNumber, endColumn: selection.column });
        // IntelliJ: on a declaration, Go to declaration shows its usages. alternativeDefinitionCommand
        // '' makes Monaco "jump" to the declaration under the caret, which lands here.
        const model = source.getModel(), pos = source.getPosition(), w = model && pos && model.getWordAtPosition(pos);
        if (r && w && model.uri.toString() === resource.toString() && r.startLineNumber === pos.lineNumber && r.startColumn >= w.startColumn && r.startColumn <= w.endColumn) {
          CB.findUsages(source, { lineNumber: pos.lineNumber, column: w.startColumn });
          return true;
        }
        const target = r ? { line: r.startLineNumber - 1, char: r.startColumn - 1, endChar: r.endLineNumber === r.startLineNumber ? r.endColumn - 1 : r.startColumn - 1 } : null;
        Promise.resolve(CB.open(resource.path, { line: target ? target.line : undefined, col: target ? target.char : 0, center: true, focus: true, push: true, target, editor: source })).catch(() => {});
        return true;
      },
    });
    monaco.editor.registerLinkOpener({
      open(uri) {
        if (uri.scheme === 'http' || uri.scheme === 'https') { window.open(uri.toString(true), '_blank', 'noopener,noreferrer'); return true; }
        if (uri.scheme === 'file') {
          const m = /^L?(\d+)/.exec(uri.fragment || '');
          Promise.resolve(CB.open(uri.path, m ? { line: +m[1] - 1, col: 0, center: true } : {})).catch(() => {});
          return true;
        }
        return false;
      },
    });
  }

  // CB.open opens a file the way the app does (tabs, groups, history): the groups module replaces
  // it. opts: line, col (0-based), center, focus (true, false, 'soft'), push (history), target
  // ({line, char, endChar} to flash) and editor (the source editor of a jump: open in its group).
  // It should switch synchronously when CB.files.peek(path) is loaded, so Monaco's highlight of the
  // jump target lands in the new model. This default uses app.js's openFile, else the source editor.
  if (typeof CB.open !== 'function') {
    CB.open = (path, opts = {}) => {
      if (typeof openFile === 'function') return openFile(path, opts);
      const show = f => {
        const ed = opts.editor || lastFocused || [...editors][0];
        if (!ed) return f;
        if (ed.getModel() !== f.model) ed.setModel(f.model);
        if (opts.line != null) {
          ed.setPosition({ lineNumber: opts.line + 1, column: (opts.col || 0) + 1 });
          ed.revealLineInCenterIfOutsideViewport(opts.line + 1, monaco.editor.ScrollType.Immediate);
        }
        if (opts.target) flash(ed, opts.target);
        if (opts.focus !== false) ed.focus();
        return f;
      };
      const have = files.get(path);
      return have && !have._disposed ? Promise.resolve(show(have)) : getFile(path).then(show);
    };
  }

  // CB.findUsages shows the usages of the symbol at position (Ctrl+Click on a declaration lands
  // here). editoractions.js replaces it with Workbench's usages panel; this default peeks them.
  if (typeof CB.findUsages !== 'function') {
    CB.findUsages = (ed, position) => {
      if (position) ed.setPosition(position);
      ed.trigger('cb', 'editor.action.referenceSearch.trigger', null);
    };
  }

  // ---------------------------------------------------------------- editors

  const editors = new Set();
  const state = new WeakMap(); // editor -> per-editor state
  const menuHooks = new Set();
  const actions = new Map();   // id -> action descriptor, added to every editor
  const ctxKeys = new Map();   // name -> {value, keys: Map(editor -> IContextKey)}
  let lastFocused = null;

  const codeFont = () => (getComputedStyle(document.documentElement).getPropertyValue('--code-font') || '').trim() || '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  const uiFont = () => (getComputedStyle(document.documentElement).getPropertyValue('--ui-font') || '').trim() || 'Inter, -apple-system, "Segoe UI", system-ui, sans-serif';
  const defaultSize = () => Math.min(CODE_SIZE_MAX, Math.max(CODE_SIZE_MIN, +pref.get('codeSize', baseSize()) || baseSize()));
  const lineHeightFor = size => Math.round(size * 20 / LINE_BASE);

  function editorOptions() {
    const size = defaultSize();
    return {
      theme: monacoTheme(), automaticLayout: true, model: null,
      fontFamily: codeFont(), fontSize: size, lineHeight: lineHeightFor(size), fontLigatures: false,
      minimap: { enabled: false }, glyphMargin: true, lineDecorationsWidth: 12, lineNumbersMinChars: 4, folding: true, showFoldingControls: 'mouseover',
      renderLineHighlight: 'all', scrollBeyondLastLine: true, smoothScrolling: false, cursorWidth: 2,
      // overflow widgets escape narrow split groups; the light DOM lets them see the theme variables
      fixedOverflowWidgets: true, useShadowDOM: false,
      contextmenu: false, // Workbench draws its own menu (CB.editor.onContextMenu): Monaco's has no submenus
      stickyScroll: { enabled: true, maxLineCount: 3, defaultModel: 'outlineModel' },
      'semanticHighlighting.enabled': true,
      inlayHints: { enabled: 'on', fontFamily: uiFont(), padding: true },
      hover: { delay: 500, sticky: true },
      occurrencesHighlight: 'singleFile', selectionHighlight: true,
      gotoLocation: { multiple: 'peek', multipleDefinitions: 'peek', alternativeDefinitionCommand: '' },
      definitionLinkOpensInPeek: false, mouseWheelZoom: false, selectOnLineNumbers: false,
      scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12, useShadows: false },
      overviewRulerBorder: false, guides: { indentation: true }, bracketPairColorization: { enabled: false },
      renderWhitespace: 'none', renderValidationDecorations: 'on', unusualLineTerminators: 'off',
    };
  }

  // create makes a Monaco editor in host with Workbench's options, fonts, theme, actions and
  // context keys. opts are Monaco options plus decorate (default true: change bars, line marks,
  // walkthrough badges, the old code of a change, line-number clicks) and zoom (default true:
  // Ctrl/Cmd+wheel sizes this editor's font).
  function create(host, opts = {}) {
    if (!monaco) throw new Error('CB.editor.create: Monaco is not loaded yet (await CB.monaco)');
    const { decorate = true, zoom = true, ...mopts } = opts;
    host.classList.add('cb-editor-host');
    const ed = monaco.editor.create(host, { ...editorOptions(), ...mopts });
    const st = {
      host, decorate, readOnly: !!mopts.readOnly, changesOn: decorate, changesPath: null, chgKey: '',
      chg: ed.createDecorationsCollection(), marks: ed.createDecorationsCollection(), tour: ed.createDecorationsCollection(), actionSubs: new Map(),
      cmt: new Map(), // layer → the comment markers shown (renderComments): {deco, marks, sig, path}
    };
    state.set(ed, st);
    editors.add(ed);
    for (const a of actions.values()) st.actionSubs.set(a.id, ed.addAction(a));
    for (const [name, k] of ctxKeys) k.keys.set(ed, ed.createContextKey(name, k.value));
    // With contextmenu off, macOS selects the word under a right click as a page selection, and every
    // copy (Cmd+C too) then copies that instead of the editor's selection
    const onDown = e => { if (e.button === 2) e.preventDefault(); };
    const onMenu = e => e.preventDefault();
    host.addEventListener('mousedown', onDown, true);
    host.addEventListener('contextmenu', onMenu, true);
    ed.onContextMenu(e => {
      const be = e.event.browserEvent, sel = window.getSelection();
      if (sel && sel.rangeCount && host.contains(sel.anchorNode)) sel.removeAllRanges();
      ed.focus();
      runMenuHooks(ed, { x: be.clientX, y: be.clientY, position: (e.target && e.target.position) || ed.getPosition(), target: e.target, keyboard: false, event: be });
    });
    ed.onDidFocusEditorWidget(() => { lastFocused = ed; });
    ed.onWillChangeModel(() => rememberComments(ed));
    ed.onDidChangeModel(() => onModelChange(ed));
    ed.onDidChangeModelContent(() => { if (oldWidget && oldWidget.ed === ed) hideOldCode(); });
    const offWheel = zoom ? wireZoom(ed, host) : () => {};
    if (decorate) wireGutter(ed);
    ed.onDidDispose(() => {
      editors.delete(ed);
      // Monaco keeps an action's command and keybindings registered until they are disposed
      for (const d of st.actionSubs.values()) d.dispose();
      host.removeEventListener('mousedown', onDown, true);
      host.removeEventListener('contextmenu', onMenu, true);
      offWheel();
      for (const k of ctxKeys.values()) k.keys.delete(ed);
      if (oldWidget && oldWidget.ed === ed) oldWidget = null;
      if (lastFocused === ed) lastFocused = null;
      state.delete(ed);
    });
    onModelChange(ed);
    return ed;
  }

  // renew readies an editor kept for another use (a workspace switch keeps its groups' editors, perf
  // r34) as create() would make it: no model, the font a new editor gets, each context key at the
  // value all editors have, no find widget, not the focused one. False for an editor not made here
  // (or disposed).
  function renew(ed) {
    if (!state.has(ed)) return false;
    ed.setModel(null);
    for (const k of ctxKeys.values()) { const ck = k.keys.get(ed); if (ck && ck.get() !== k.value) ck.set(k.value); }
    const size = defaultSize();
    if (ed.getOption(monaco.editor.EditorOption.fontSize) !== size) ed.updateOptions({ fontSize: size, lineHeight: lineHeightFor(size) });
    const find = ed.getContribution('editor.contrib.findController');
    if (find && find.getState().isRevealed) find.closeFindWidget();
    if (lastFocused === ed) lastFocused = null;
    return true;
  }

  function runMenuHooks(ed, info) {
    for (const fn of menuHooks) { try { fn(ed, info); } catch (err) { console.error(err); } }
  }

  // keyScope tells app.js's window key handler whose key it is at el (the event target): '' outside
  // editors (every app shortcut runs), 'edit' in an editor or its widgets (app chords only; Monaco
  // and the editor actions take the rest), 'read' in the text of a read-only editor (a review tab, a
  // file outside the project), where the single-letter review keys run too since nothing types.
  function keyScope(el) {
    if (!monaco || !el || !el.closest || !el.closest(INPUT_SELECTOR) || el.closest('[data-cb-keys="app"]')) return '';
    if (el.closest(WIDGET_INPUTS)) return 'edit';
    const ed = editorAt(el);
    return ed && ed.getOption(monaco.editor.EditorOption.readOnly) ? 'read' : 'edit';
  }

  // editorAt is the innermost code editor whose DOM holds el: a peek's editor inside its parent's, a
  // side of a diff editor.
  function editorAt(el) {
    let best = null;
    for (const ed of monaco.editor.getEditors()) {
      const node = ed.getDomNode();
      if (node && node.contains(el) && (!best || best.getDomNode().contains(node))) best = ed;
    }
    return best;
  }

  const readOnlyMessage = f => (f.binary ? 'Binary or very large file' : f.readOnlyReason ? 'Read-only: ' + f.readOnlyReason
    : inProject(f) ? 'Read-only: this server does not save files' : 'Read-only: outside the project');

  // applyReadOnly makes an editor read-only for files that can't be saved here.
  function applyReadOnly(ed) {
    const st = state.get(ed), f = fileOfModel(ed.getModel());
    if (!st || st.readOnly) return;
    ed.updateOptions(f && !f.writable ? { readOnly: true, readOnlyMessage: { value: readOnlyMessage(f) } } : { readOnly: false });
  }

  // wirePeekEditors applies the same to the editors peek views show other files in, which Monaco
  // creates itself.
  function wirePeekEditors() {
    monaco.editor.onDidCreateEditor(ed => {
      ed.onDidChangeModel(() => {
        const node = ed.getContainerDomNode(), f = fileOfModel(ed.getModel());
        if (state.has(ed) || !f || !node || !node.closest('.peekview-widget')) return;
        ed.updateOptions(f.writable ? { readOnly: false } : { readOnly: true, readOnlyMessage: { value: readOnlyMessage(f) } });
      });
    });
  }

  function onModelChange(ed) {
    const st = state.get(ed);
    if (!st) return;
    if (oldWidget && oldWidget.ed === ed) hideOldCode();
    applyReadOnly(ed);
    st.chgKey = '';
    for (const c of st.cmt.values()) c.sig = ''; // the markers went with the model before
    renderDecor(ed);
  }

  // wireZoom: Ctrl/Cmd+wheel (or a pinch) sizes this editor's font, keeping the line under the
  // pointer in place; Monaco's own mouseWheelZoom is global and not remembered.
  function wireZoom(ed, host) {
    let acc = 0;
    const onWheel = e => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (!e.target.closest || !e.target.closest('.monaco-editor')) return;
      e.preventDefault();
      e.stopPropagation();
      const r = U.wheelZoom(acc, e.deltaY, e.deltaMode);
      acc = r.acc;
      if (r.step) setFontSize(ed, ed.getOption(monaco.editor.EditorOption.fontSize) + r.step, e.clientY);
    };
    host.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => host.removeEventListener('wheel', onWheel, { capture: true });
  }

  // setFontSize sizes one editor's font, keeping the line at clientY where it is; new editors start
  // at the last size picked.
  function setFontSize(ed, size, clientY) {
    size = Math.min(CODE_SIZE_MAX, Math.max(CODE_SIZE_MIN, Math.round(size)));
    const E = monaco.editor.EditorOption;
    if (size === ed.getOption(E.fontSize)) return;
    const box = ed.getDomNode().getBoundingClientRect();
    const y = clientY != null ? Math.max(0, clientY - box.top) : 0;
    const t = ed.getTargetAtClientPoint(box.left + ed.getLayoutInfo().contentLeft + 4, box.top + y);
    const line = t && t.position ? t.position.lineNumber : ((ed.getVisibleRanges()[0] || {}).startLineNumber || 1);
    const lh0 = ed.getOption(E.lineHeight), off = ed.getScrollTop() + y - ed.getTopForLineNumber(line);
    ed.updateOptions({ fontSize: size, lineHeight: lineHeightFor(size) });
    ed.setScrollTop(ed.getTopForLineNumber(line) + off * ed.getOption(E.lineHeight) / lh0 - y);
    pref.set('codeSize', size);
    notify(`Editor font ${size}px (Ctrl+0 resets)`, 1200);
  }

  // A size picked in Settings (the editor's own, or the interface's it follows) sizes every editor
  // and diff now, and drops the zoom ⌘= left: the setting is the size until an editor is zoomed again.
  function applyBaseSize() {
    const size = baseSize();
    try { localStorage.removeItem('cb.codeSize'); } catch { /* private mode */ }
    if (!monaco) return;
    const opts = { fontSize: size, lineHeight: lineHeightFor(size) };
    for (const d of monaco.editor.getDiffEditors ? monaco.editor.getDiffEditors() : []) d.updateOptions(opts);
    for (const e of monaco.editor.getEditors()) e.updateOptions(opts);
  }
  if (CB.prefs) for (const key of ['ui.textSize', 'ui.editorSize']) CB.prefs.on(key, applyBaseSize);

  // revealLines scrolls 0-based lines a..b into view, centered, or a near the top when too tall.
  function revealLines(ed, a, b = a) {
    const E = monaco.editor.EditorOption, lh = ed.getOption(E.lineHeight);
    const sticky = ed.getOption(E.stickyScroll).enabled ? ed.getOption(E.stickyScroll).maxLineCount * lh : 0;
    ed.setScrollTop(U.revealTop(a, b, { top: n => ed.getTopForLineNumber(n + 1), lineHeight: lh, height: ed.getLayoutInfo().height, sticky }), monaco.editor.ScrollType.Immediate);
  }

  // revealThird scrolls 0-based line a third from the top, where change navigation puts a change.
  function revealThird(ed, line) {
    ed.setScrollTop(Math.max(0, ed.getTopForLineNumber(line + 1) - ed.getLayoutInfo().height / 3), monaco.editor.ScrollType.Immediate);
  }

  function addAction(desc) {
    if (actions.has(desc.id)) removeAction(desc.id);
    actions.set(desc.id, desc);
    for (const ed of editors) state.get(ed).actionSubs.set(desc.id, ed.addAction(desc));
    return { dispose: () => { if (actions.get(desc.id) === desc) removeAction(desc.id); } };
  }

  function removeAction(id) {
    actions.delete(id);
    for (const ed of editors) { const st = state.get(ed), d = st.actionSubs.get(id); if (d) { d.dispose(); st.actionSubs.delete(id); } }
  }

  // contextKey is a context key on every editor (later ones too), for actions' preconditions and
  // keybinding when-clauses; set(v, editor) changes one editor's.
  function contextKey(name, initial) {
    let k = ctxKeys.get(name);
    if (!k) {
      k = { value: initial, keys: new Map() };
      ctxKeys.set(name, k);
      for (const ed of editors) k.keys.set(ed, ed.createContextKey(name, initial));
    }
    return {
      get: ed => (ed && k.keys.get(ed) ? k.keys.get(ed).get() : k.value),
      set: (v, ed) => {
        if (ed) { const ck = k.keys.get(ed); if (ck) ck.set(v); return; }
        k.value = v;
        for (const ck of k.keys.values()) ck.set(v);
      },
      reset: () => { k.value = initial; for (const ck of k.keys.values()) ck.set(initial); },
    };
  }

  // ---------------------------------------------------------------- decorations

  let tourState = null; // {steps, current}: the walkthrough shown, for its badges
  const badgeStyles = new Set();
  // commentMarks are the comment markers of each layer (CB.decor.comments): the review's own
  // (review.js) and GitHub reviewers' (prs.js), layer → path → [{line, kind, hover?, id?, anchor?,
  // reach?, tint?}]; markerAt keeps where those with an id showed last as an editor left their file,
  // layer → path → id → {line, anchor, at} (shownComments').
  const commentMarks = new Map(), markerAt = new Map();
  const REVIEW_LAYER = 'review';
  const MARKER_HOVER = 250; // ms the mouse rests on a comment marker before cb:comment-marker-hover tells

  function renderDecor(ed) {
    const st = state.get(ed);
    if (!st || !st.decorate) return;
    renderChanges(ed);
    renderMarks(ed);
    renderTour(ed);
    renderComments(ed);
  }

  // chgDecoration is a change's bar, its mark in the overview ruler in the theme's colour (CHANGE_RULER)
  const chgDecoration = (sp, range) => ({
    range: range || new monaco.Range(sp.start + 1, 1, sp.end + 1, 1),
    options: {
      description: 'cb-chg', isWholeLine: true, stickiness: 1,
      linesDecorationsClassName: `cb-chg cb-chg-${sp.kind}${sp.top ? ' cb-chg-top' : ''}${sp.ok ? ' cb-chg-ok' : ''}`,
      overviewRuler: { color: { id: U.CHANGE_RULER[sp.kind] + (sp.ok ? 'Reviewed' : '') }, position: monaco.editor.OverviewRulerLane.Left },
    },
  });

  // renderChanges draws the change bars of the editor's file from app.js's S.changes and review
  // marks. While the file has unsaved edits the bars stay where the edits moved them, and only
  // their review state follows, until S.changes describes the saved file again.
  function renderChanges(ed) {
    const st = state.get(ed), model = ed.getModel();
    if (!st) return;
    if (!model || !st.changesOn) { st.chg.clear(); st.chgKey = ''; return; }
    const s = appState(), path = st.changesPath || model.uri.path;
    const file = s && s.chgByPath && s.chgByPath.get(path);
    const specs = U.changeSpecs(file, s && s.reviewed, model.getLineCount());
    const key = path + '@' + specs.map(x => `${x.id}:${x.kind}:${x.start}-${x.end}`).join('|');
    const f = fileOfModel(model), ranges = st.chg.getRanges();
    if (f && f.dirty() && key === st.chgKey && ranges.length === specs.length) st.chg.set(specs.map((sp, i) => chgDecoration(sp, ranges[i])));
    else st.chg.set(specs.map(sp => chgDecoration(sp)));
    st.chgKey = key;
  }

  function renderMarks(ed) {
    const st = state.get(ed), model = ed.getModel(), f = fileOfModel(model);
    if (!st) return;
    st.marks.set(f && f.marks ? U.markSpecs(f.marks, model.getLineCount()).map(m => ({
      range: new monaco.Range(m.line + 1, 1, m.line + 1, 1),
      options: { description: 'cb-mark', isWholeLine: true, className: 'cb-mark' + (m.first ? ' cb-mark-first' : '') + (m.last ? ' cb-mark-last' : ''), lineNumberClassName: 'cb-mark-no' },
    })) : []);
  }

  function badgeClass(label) {
    const cls = U.badgeClass(label);
    if (!badgeStyles.has(cls)) {
      badgeStyles.add(cls);
      const el = document.createElement('style');
      el.textContent = `.monaco-editor .${cls}::before{content:"${String(label).replace(/[^0-9,]/g, '')}"}`;
      document.head.appendChild(el);
    }
    return cls;
  }

  function renderTour(ed) {
    const st = state.get(ed), model = ed.getModel();
    if (!st) return;
    const specs = model && tourState ? U.tourSpecs(tourState.steps, model.uri.path, tourState.current) : [];
    st.tour.set(specs.map(b => ({
      range: new monaco.Range(b.line + 1, 1, b.line + 1, 1),
      options: { description: 'cb-step', glyphMarginClassName: `cb-step ${badgeClass(b.label)}${b.other ? ' cb-step-other' : ''}`, glyphMarginHoverMessage: { value: b.titles.map(escMd).join('\n\n') } },
    })));
  }

  // renderComments puts the comment markers of the editor's file in its glyph margin, a layer at a
  // time: each with its hover, its line tinted with tint, on the line U.markerLine places it. A marker
  // sits at the start of its line, which it follows as lines are added or removed above it, as the
  // file is typed in or changes on disk (reloads are edits of the hunks changed). A layer drawn again
  // keeps the markers with an id whose line and text did not change where the edits since moved them,
  // in this editor or, for its first drawing of a file, in another showing it (keptComments); one
  // given its text goes where that text is near its line; else where it showed as an editor left the
  // file; else on its line. The review's markers, which have no id, go on their line each time.
  function renderComments(ed) {
    const st = state.get(ed), model = ed.getModel();
    if (!st) return;
    const path = model ? model.uri.path : '', n = model ? model.getLineCount() : 0;
    for (const [layer, byPath] of commentMarks) {
      const marks = (path && byPath.get(path)) || [], sig = path + '\n' + JSON.stringify(marks);
      let c = st.cmt.get(layer);
      if (c && c.sig === sig) continue;
      if (!c) st.cmt.set(layer, c = { deco: ed.createDecorationsCollection(), marks: [], sig: '', path: '' });
      const kept = keptComments(ed, layer, path), last = (markerAt.get(layer) || new Map()).get(path) || new Map();
      const lines = marks.some(m => m.anchor && m.anchor.length) ? model.getLinesContent() : [];
      const placed = marks.map(m => ({ ...m, at: U.markerLine(m, { lines, kept, last }) })).filter(m => m.at >= 0 && m.at < n);
      c.deco.set(placed.map(commentDecoration));
      Object.assign(c, { marks: placed, sig, path });
    }
  }

  // commentDecoration is a comment marker as a decoration: its glyph and hover, and a tint of its
  // line, at the line's start, where it never spans another line as text is typed or replaced.
  const commentDecoration = m => ({
    range: new monaco.Range(m.at + 1, 1, m.at + 1, 1),
    options: {
      description: 'cb-cmt', glyphMarginClassName: `cb-cmt cb-cmt-${m.kind}`, stickiness: 1,
      ...(m.hover ? { glyphMarginHoverMessage: { value: m.hover } } : {}),
      ...(m.tint ? { isWholeLine: true, className: `cb-cmt-line cb-cmt-line-${m.kind}` } : {}),
    },
  });

  // shownComments are where the markers of a layer an editor shows are now, by id: {line, anchor,
  // at}, at the 0-based line the edits since they were drawn moved them to.
  function shownComments(c) {
    const out = new Map();
    c.marks.forEach((m, i) => { const r = m.id ? c.deco.getRange(i) : null; if (r) out.set(m.id, { line: m.line, anchor: m.anchor, at: r.startLineNumber - 1 }); });
    return out;
  }

  // keptComments are where the markers of a layer with an id show now in an editor of path
  // (shownComments): this editor's, else, as it draws them for the first time, another's that shows
  // the file already, so that both put them on the same lines.
  function keptComments(ed, layer, path) {
    const c = state.get(ed).cmt.get(layer);
    if (c && c.path === path) return shownComments(c);
    for (const other of editors) {
      const oc = other !== ed && state.has(other) ? state.get(other).cmt.get(layer) : null;
      if (oc && oc.path && oc.path === path && other.getModel() === ed.getModel()) return shownComments(oc);
    }
    return new Map();
  }

  // rememberComments keeps where the markers an editor shows are, as it leaves their file: the
  // markers of its next editor come back there when their text is gone from near their line, while
  // their line and text are as when they showed (editorutil.markerLine).
  function rememberComments(ed) {
    const st = state.get(ed);
    for (const [layer, c] of st ? st.cmt : []) {
      if (!c.path) continue;
      if (!markerAt.has(layer)) markerAt.set(layer, new Map());
      const byPath = markerAt.get(layer);
      if (!byPath.has(c.path)) byPath.set(c.path, new Map());
      for (const [id, k] of shownComments(c)) byPath.get(c.path).set(id, k);
    }
  }

  // commentLayersAt are the layers with a marker on a 0-based line of an editor.
  function commentLayersAt(ed, line) {
    const st = state.get(ed), out = [];
    for (const [layer, c] of st ? st.cmt : []) {
      if (c.marks.some((_, i) => { const r = c.deco.getRange(i); return !!r && r.startLineNumber - 1 === line; })) out.push(layer);
    }
    return out;
  }

  // decorEditorsOf runs fn for every decorating editor that shows model.
  const decorEditorsOf = (model, fn) => { for (const ed of editors) if (ed.getModel() === model && state.get(ed).decorate) fn(ed); };

  // fileTarget resolves what CB.decor.marks takes: an editor, a FileState or a path.
  function fileTarget(t) {
    if (!t) return null;
    if (typeof t === 'string') return files.get(t) || null;
    if (typeof t.getModel === 'function') return fileOfModel(t.getModel()) || null;
    if (t.model && files.get(t.path) === t) return t;
    return null;
  }

  // setMarks highlights lines of a file in every editor showing it (the marks are the file's).
  function setMarks(f, ranges, source, ed) {
    f.marks = ranges && ranges.length ? U.mergeRanges(ranges) : null;
    decorEditorsOf(f.model, renderMarks);
    emit('marks', { path: f.path, ranges: f.marks, source: source || 'api', editor: ed || null });
    return f.marks;
  }

  // wireGutter: line-number clicks mark lines (GitHub style), the change bars show the old code of
  // their change on hover (200 ms) or click, a click on a comment marker tells cb:comment-marker
  // {path, line, editor, layers} (the layers with a marker there), and the mouse resting on one
  // (MARKER_HOVER) tells cb:comment-marker-hover {path, line, editor, layers, on: true}, then {…, on:
  // false} as it leaves.
  function wireGutter(ed) {
    const T = monaco.editor.MouseTargetType;
    let hoverTimer = 0, hoverLine = -1, markTimer = 0, markLine = -1, markTold = false;
    const onBar = e => e.target.type === T.GUTTER_LINE_DECORATIONS && !!e.target.element && !!e.target.element.closest && !!e.target.element.closest('.cb-chg') && !!e.target.position;
    const onMarker = e => e.target.type === T.GUTTER_GLYPH_MARGIN && !!e.target.position && !!e.target.element && !!e.target.element.closest && !!e.target.element.closest('.cb-cmt');
    const markerEvent = line => { const model = ed.getModel(); return { path: model ? model.uri.path : '', line, editor: ed, layers: commentLayersAt(ed, line) }; };
    const leaveMarker = () => {
      clearTimeout(markTimer);
      if (markTold) emit('comment-marker-hover', { ...markerEvent(markLine), on: false });
      markLine = -1;
      markTold = false;
    };
    ed.onMouseDown(e => {
      const be = e.event.browserEvent, model = ed.getModel();
      if (!model || !e.target.position || be.button !== 0) return;
      const line = e.target.position.lineNumber - 1;
      if (onMarker(e)) {
        emit('comment-marker', markerEvent(line));
        return;
      }
      if (e.target.type === T.GUTTER_LINE_NUMBERS) {
        const f = fileOfModel(model);
        if (!f) return;
        const next = U.markClick({ marks: f.marks, anchor: f.markAnchor }, line, { shift: be.shiftKey, add: be.metaKey || be.ctrlKey });
        f.markAnchor = next.anchor;
        setMarks(f, next.marks, 'gutter', ed);
        setTimeout(() => { if (ed.getModel() === model) ed.setPosition({ lineNumber: line + 1, column: 1 }); }, 0);
        return;
      }
      if (onBar(e)) { clearTimeout(hoverTimer); showOldCode(ed, line); return; }
      if (oldWidget && oldWidget.ed === ed && e.target.type !== T.CONTENT_WIDGET) hideOldCode();
    });
    ed.onMouseMove(e => {
      if (onBar(e)) {
        const line = e.target.position.lineNumber - 1;
        if (line !== hoverLine) { hoverLine = line; clearTimeout(hoverTimer); hoverTimer = setTimeout(() => { showOldCode(ed, line, { quiet: true }); }, 200); }
      } else if (hoverLine !== -1) { hoverLine = -1; clearTimeout(hoverTimer); }
      const line = onMarker(e) ? e.target.position.lineNumber - 1 : -1;
      if (line === markLine) return;
      leaveMarker();
      if (line < 0) return;
      markLine = line;
      markTimer = setTimeout(() => { markTold = true; emit('comment-marker-hover', { ...markerEvent(line), on: true }); }, MARKER_HOVER);
    });
    ed.onMouseLeave(() => { hoverLine = -1; clearTimeout(hoverTimer); leaveMarker(); });
  }

  // flash briefly outlines a range (a jump's target): {line, char, endChar} 0-based, or a Monaco range.
  function flash(ed, t) {
    const range = t && 'startLineNumber' in t ? t : new monaco.Range(t.line + 1, t.char + 1, t.line + 1, Math.max(t.char, t.endChar || 0) + 1);
    const c = ed.createDecorationsCollection([{ range, options: { description: 'cb-target', className: 'cb-target', stickiness: 1 } }]);
    setTimeout(() => c.clear(), 1500);
  }

  // ---- the old code of a change: a content widget below its run, coloured by Monaco

  let oldWidget = null, oldSeq = 0;
  const oldKey = () => contextKey('cbOldCodeVisible', false);

  async function showOldCode(ed, line, { quiet = false } = {}) {
    const model = ed.getModel(), s = appState();
    const file = model && s && s.chgByPath && s.chgByPath.get(model.uri.path);
    const c = file && U.changeAt(file.changes, line);
    if (!c) { if (!quiet) notify('No change at the caret'); return false; }
    if (!c.old || !c.old.length) { if (!quiet) notify('New lines, there is no old code'); return false; }
    const key = file.rel + '\n' + c.id;
    if (oldWidget && oldWidget.ed === ed && oldWidget.key === key) return true;
    hideOldCode();
    const seq = ++oldSeq;
    const rows = await CB.colorizeLines(c.old.join('\n'), model.getLanguageId()).catch(() => c.old.map(escHtml));
    if (seq !== oldSeq || ed.getModel() !== model) return false;
    const from = c.oldStart + 1, to = from + c.old.length + (c.oldMore || 0) - 1;
    const base = (s.changes && s.changes.base) || 'the base';
    const node = document.createElement('div');
    node.className = 'cb-old';
    node.innerHTML = `<div class="cb-old-head">${c.kind === 'del' ? 'Deleted' : 'Before'}, in ${escHtml(base)} (line${to > from ? `s ${from}-${to}` : ' ' + from})</div>` +
      `<div class="cb-old-code">${c.old.map((_, j) => `<div class="cb-orow"><span class="cb-ono">${from + j}</span><span>${rows[j] || ''}</span></div>`).join('')}` +
      (c.oldMore ? `<div class="cb-old-more">... ${c.oldMore} more line${c.oldMore === 1 ? '' : 's'}</div>` : '') + '</div>';
    node.addEventListener('mousedown', e => e.stopPropagation());
    const end = Math.min(Math.max(c.kind === 'del' ? c.start : c.end, 0), model.getLineCount() - 1);
    const P = monaco.editor.ContentWidgetPositionPreference;
    const widget = { getId: () => 'cb.oldcode', getDomNode: () => node, getPosition: () => ({ position: { lineNumber: end + 1, column: 1 }, preference: [P.BELOW, P.ABOVE] }), allowEditorOverflow: true };
    ed.addContentWidget(widget);
    oldWidget = { ed, key, widget, line };
    oldKey().set(true, ed);
    return true;
  }

  function hideOldCode() {
    oldSeq++;
    if (!oldWidget) return false;
    const { ed, widget } = oldWidget;
    oldWidget = null;
    ed.removeContentWidget(widget);
    oldKey().set(false, ed);
    return true;
  }

  // oldCode toggles the old code of the change at line (default: the caret's) in ed.
  async function oldCode(ed, line) {
    ed = ed || lastFocused;
    if (!ed || !ed.getModel()) return false;
    if (line == null) line = ed.getPosition().lineNumber - 1;
    if (oldWidget && oldWidget.ed === ed) {
      const s = appState(), file = s && s.chgByPath && s.chgByPath.get(ed.getModel().uri.path);
      const c = file && U.changeAt(file.changes, line);
      const same = c && oldWidget.key === file.rel + '\n' + c.id;
      hideOldCode();
      if (same) return false;
    }
    return showOldCode(ed, line);
  }

  CB.on('changes', () => { for (const ed of editors) renderChanges(ed); });

  // ---------------------------------------------------------------- conflicts on disk

  // conflictBanner builds IntelliJ's banner for a file whose disk content and editor disagree, for
  // the host to put above the editor: Compare / Load disk version / Keep mine, or for a deleted file
  // Save / Close. onCompare replaces the built-in diff, onClose closes the tab.
  function conflictBanner(f, { onCompare, onClose } = {}) {
    const c = f.conflict;
    if (!c || c.kept) return null;
    const el = document.createElement('div');
    el.className = 'cb-banner cb-banner-warn';
    const name = escHtml(fileName(f.path));
    el.innerHTML = c.kind === 'deleted'
      ? `<span class="cb-banner-msg">${name} was deleted on disk${f.dirty() ? '; the editor still has its text' : ''}.</span><span class="cb-banner-actions"><button data-a="save">Save</button>${onClose ? '<button data-a="close">Close</button>' : ''}</span>`
      : `<span class="cb-banner-msg">${name} changed on disk${f.dirty() ? ' while it has unsaved changes here' : ''}.</span><span class="cb-banner-actions"><button data-a="compare">Compare</button><button data-a="disk">Load disk version</button><button data-a="mine">Keep mine</button></span>`;
    el.addEventListener('click', e => {
      const b = e.target.closest('button[data-a]');
      if (!b) return;
      const run = { compare: () => (onCompare ? onCompare(f) : compare(f)), disk: () => f.resolveConflict('disk'), mine: () => f.resolveConflict('mine'), save: () => f.save(), close: () => onClose && onClose(f) }[b.dataset.a];
      Promise.resolve(run && run()).catch(err => notify(err.message));
    });
    return el;
  }

  // compare shows the disk version beside the editor's text in a diff; the right side is the live
  // model, so edits there are edits of the file.
  async function compare(f) {
    let disk = f.conflict && f.conflict.content;
    if (disk == null) {
      try { disk = (await req('GET', 'file', { project: f.pid, path: f.path })).content; } catch (err) { failed('Cannot read the disk version: ' + err.message); return; }
    }
    const back = document.createElement('div');
    back.className = 'cb-compare';
    back.innerHTML = `<div class="cb-compare-box"><div class="cb-compare-head"><span>On disk</span><span>In the editor${f.dirty() ? ' (unsaved)' : ''}</span><button class="cb-compare-close" title="Close (Esc)">&#x2715;</button></div><div class="cb-compare-body"></div></div>`;
    document.body.appendChild(back);
    const original = monaco.editor.createModel(disk, f.model.getLanguageId());
    const de = monaco.editor.createDiffEditor(back.querySelector('.cb-compare-body'), { ...editorOptions(), contextmenu: true, originalEditable: false, renderSideBySide: true });
    de.setModel({ original, modified: f.model });
    const close = () => { de.dispose(); original.dispose(); back.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    back.querySelector('.cb-compare-close').addEventListener('click', close);
    back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  }

  // ---------------------------------------------------------------- public API

  CB.editor = {
    create,
    onContextMenu(fn) { menuHooks.add(fn); return () => menuHooks.delete(fn); },
    addAction,
    contextKey,
    list: () => [...editors],
    renew,
    focused: () => (lastFocused && editors.has(lastFocused) ? lastFocused : null),
    fileOf: ed => (ed ? fileOfModel(ed.getModel()) : undefined),
    keyScope,
    isEditorTarget: el => keyScope(el) !== '',
    INPUT_SELECTOR,
    languageFor: U.languageFor,
    fontSize: defaultSize,
    setFontSize,
    resetZoom: ed => setFontSize(ed, baseSize()),
    baseSize,
    revealLines,
    revealThird,
  };

  CB.files = {
    client: CLIENT,
    get: getFile,
    peek: path => { const f = files.get(path); return f && !f._disposed ? f : undefined; },
    all: () => [...files.values()],
    dirty: () => [...files.values()].filter(f => f.dirty()),
    // leaveSafe tells whether leaving the page loses nothing: every file's unsaved edits are its draft
    // on the server (autoreload.js waits for it, as beforeunload would ask)
    leaveSafe: () => [...files.values()].every(f => f._draftSafe()),
    // confirmClose lets the last tabs of files with unsaved edits close, asking nothing, once their
    // edits are the files' drafts on the server (written at once, keepDrafts): their models stay,
    // unsaved, for the tabs to open again (groups.js's Undo). A draft that cannot be kept keeps the
    // tabs, a failure saying why.
    async confirmClose(paths) {
      const dirty = paths.map(p => files.get(p)).filter(f => f && f.dirty());
      return !dirty.length || keepDrafts(dirty);
    },
    // disposeProject drops the models of a project (a project switch), asking nothing: those with
    // unsaved edits stay, their drafts written at once, and show again with the project's tabs. It
    // answers whether none was kept. It waits on no draft write: the switch sets the project only
    // after it, and a tab picked meanwhile would be read against the project being left. A call for
    // a project on its way meanwhile answers with that one.
    disposeProject(pid) {
      if (disposing.has(pid)) return disposing.get(pid);
      const done = (async () => {
        projectGen.set(pid, (projectGen.get(pid) || 0) + 1);
        const dirty = [...files.values()].filter(f => f.pid === pid && f.dirty());
        for (const f of dirty) f._writeDraft().catch(() => {});
        const discard = !dirty.length;
        for (const ep of [...held.keys()]) holdTargets(ep, []);
        for (const f of [...files.values()].filter(x => x.pid === pid)) if (!f.dirty()) f.dispose();
        if (diag.pid === pid) { if (diag.ctrl) diag.ctrl.abort(); resetDiag(null); }
        return discard;
      })().finally(() => disposing.delete(pid));
      disposing.set(pid, done);
      return done;
    },
    async saveAll() {
      const res = await Promise.all(CB.files.dirty().filter(f => f.writable).map(f => f.save()));
      return res.every(Boolean);
    },
    // drafts lists a project's drafts: [{path, base, client, updated, size, live}], live while the
    // page that wrote one is open.
    drafts: pid => draftList(pid).then(m => [...m.values()]),
    // discardDrafts deletes drafts of a project, whichever page wrote them. A file that loaded one
    // meanwhile shows its edits: they get a draft again.
    async discardDrafts(pid, paths) {
      if (drafts.off || !paths.length) return;
      const list = await draftList(pid);
      for (const p of paths) list.delete(p);
      await req('DELETE', 'drafts', { project: pid, path: paths });
      await CB.files.draftsGone(pid, paths);
    },
    // draftsRequest is the request discardDrafts sends, for a hold (CB.notify) to send in its place;
    // draftsGone is the rest of discardDrafts once it went: the drafts leave the list read, and a file
    // that loaded one meanwhile gets a draft again.
    draftsRequest: (pid, paths) => ({ method: 'DELETE', url: '/api/drafts?' + new URLSearchParams([['project', pid], ...paths.map(p => ['path', p])]) }),
    async draftsGone(pid, paths) {
      const list = await draftList(pid);
      for (const p of paths) list.delete(p);
      for (const p of paths) {
        const f = files.get(p);
        if (f && f.pid === pid && !f._disposed && f.dirty()) { f._draftSig = f._draftClient = null; f._scheduleDraft(); }
      }
    },
    diagnostics: path => (path ? diag.entries.get(path) || null : new Map(diag.entries)),
    poll: () => pollStat(),
    conflictBanner,
    compare,
  };

  CB.decor = {
    // changes draws the change bars of path (default: the editor's file) in ed and keeps them
    // current; changes(ed, false) turns them off for that editor.
    changes(ed, path) {
      const st = state.get(ed);
      if (!st) return;
      st.changesOn = path !== false;
      st.changesPath = typeof path === 'string' ? path : null;
      st.chgKey = '';
      renderChanges(ed);
    },
    // marks highlights 0-based line ranges of a file (target: an editor, a FileState or a path) in
    // every editor showing it; null clears them. It returns the marks set.
    marks(target, ranges) {
      const f = fileTarget(target);
      return f ? setMarks(f, ranges, 'api', target && typeof target.getModel === 'function' ? target : null) : null;
    },
    // tour shows walkthrough step badges in the glyph margin of every editor; steps are app.js's
    // S.tour.steps ({path, ranges, title}), current the active step; null steps clear them.
    tour(_ed, steps, current) {
      tourState = steps && steps.length ? { steps, current: current == null ? -1 : current } : null;
      for (const ed of editors) renderTour(ed);
    },
    // comments shows a layer's comment markers in the glyph margin of every editor, the review's
    // (review.js, the default layer) or GitHub reviewers' ('gh', prs.js): a Map of path → [{line
    // (0-based), kind (its glyph, cb-cmt-<kind>), hover (Markdown, Monaco's hover)?, id?, anchor (the
    // text it is about, its lines; the last on its line)?, reach?, tint?}], replacing the layer's
    // markers of every file. A marker with an anchor shows where that text is near its line now
    // (editorutil.markerLine); one with an id keeps the place edits moved it to while its line and text
    // stay (renderComments), and is found with commentsAt and commentLine. A click on a marker tells
    // cb:comment-marker, a hover cb:comment-marker-hover.
    comments(byPath, layer = REVIEW_LAYER) {
      const marks = byPath instanceof Map ? byPath : new Map(), last = markerAt.get(layer);
      commentMarks.set(layer, marks);
      if (last) for (const path of [...last.keys()]) if (!marks.has(path)) last.delete(path);
      for (const ed of editors) if (state.get(ed).decorate) renderComments(ed);
    },
    // commentsAt are the ids of a layer's markers an editor shows on a 0-based line now.
    commentsAt(ed, layer, line) {
      const c = state.get(ed) && state.get(ed).cmt.get(layer);
      return c ? [...shownComments(c)].filter(([, k]) => k.at === line).map(([id]) => id) : [];
    },
    // commentLine is the 0-based line a layer's marker of id shows on in an editor now, -1 for none.
    commentLine(ed, layer, id) {
      const c = state.get(ed) && state.get(ed).cmt.get(layer), k = c ? shownComments(c).get(id) : null;
      return k ? k.at : -1;
    },
    oldCode,
    hideOldCode,
    flash,
  };
})();
