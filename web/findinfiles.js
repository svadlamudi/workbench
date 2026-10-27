'use strict';
// findinfiles.js: Find in Files (Cmd/Ctrl+Shift+F) in the bottom panel's Find tab: a query with
// Match Case, Words and Regex, file masks and a scope (project, the active file's repository or
// folder), searched with git grep across the workspace's repos (GET /api/findinfiles) as you type.
// Files with unsaved edits are searched in their editor models instead, so the results are what the
// editors show. ↑/↓ preview a result in the active editor group without moving the focus; Enter or
// a double click opens it with the match selected; Esc goes back to the editor. CB.find is the API.
// Loads after editoractions.js (actionutil, CB.menu for the query history).

(() => {
  const U = actionutil;
  const CB = window.CB;
  const bottom = document.getElementById('bottom');
  if (!CB || !bottom) { console.warn('findinfiles.js: no bottom panel'); return; }
  const DEBOUNCE = 250;   // ms of typing pause before a search
  const HISTORY = 20;     // queries remembered (find.history)
  const WORD_SEPARATORS = '`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?'; // Monaco's, for searching unsaved files by whole words
  const OPT_KEYS = { KeyC: 'case', KeyW: 'word', KeyX: 'regex' }; // Alt+C/W/X, as IntelliJ's find

  const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const say = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.log(msg));
  const pref = {
    get(k, d) { try { const v = localStorage.getItem('cb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('cb.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const appState = () => (typeof S !== 'undefined' && S) || null;
  const curPid = () => (appState() || {}).pid || null;
  const rootOf = pid => { const s = appState(), p = s && Array.isArray(s.projects) ? s.projects.find(x => x.id === pid) : null; return p ? p.path : ''; };
  const appFn = name => (typeof window[name] === 'function' ? window[name] : null);
  const icon = name => (appFn('fileIcon') ? window.fileIcon(name) : '');

  // ---- the tab and its pane

  const tab = document.createElement('button');
  tab.className = 'btab hidden';
  tab.id = 'bTabFind';
  tab.dataset.t = 'find';
  tab.textContent = 'Find';
  const tabs = bottom.querySelector('.btabs');
  if (tabs) tabs.insertBefore(tab, tabs.querySelector('[data-t="terminal"]'));

  const pane = document.createElement('div');
  pane.className = 'cb-find hidden';
  pane.dataset.pane = 'find';
  pane.innerHTML = `
    <div class="cb-find-bar">
      <div class="cb-find-field">
        <svg class="cb-find-glass" viewBox="0 0 16 16" width="14" height="14"><circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.4 10.4l3.6 3.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        <button class="cb-find-hist" type="button" title="Recent searches (Alt+Down)" aria-label="Recent searches"><span class="chev-d"></span></button>
        <input class="cb-find-q" type="text" spellcheck="false" autocomplete="off" placeholder="Text to find" aria-label="Text to find">
        <button class="cb-find-opt" type="button" data-opt="case" title="Match Case (Alt+C)" aria-pressed="false">Cc</button>
        <button class="cb-find-opt" type="button" data-opt="word" title="Words (Alt+W)" aria-pressed="false">W</button>
        <button class="cb-find-opt" type="button" data-opt="regex" title="Regex (Alt+X)" aria-pressed="false">.*</button>
      </div>
      <input class="cb-find-mask" type="text" spellcheck="false" autocomplete="off" placeholder="File mask: *.go, !*_test.go" aria-label="File mask" title="Comma-separated file masks; ! leaves files out">
      <select class="cb-find-scope" aria-label="Scope" title="Where to search">
        <option value="project">Project</option>
        <option value="repo">Repository</option>
        <option value="dir">Directory</option>
      </select>
      <span class="cb-find-sum" aria-live="polite"></span>
    </div>
    <div class="blist cb-find-list" tabindex="0" role="listbox" aria-label="Find in Files results"></div>`;
  bottom.appendChild(pane);
  const $p = s => pane.querySelector(s);
  const input = $p('.cb-find-q'), maskEl = $p('.cb-find-mask'), scopeEl = $p('.cb-find-scope'), sumEl = $p('.cb-find-sum'), list = $p('.cb-find-list');

  // F: the search. opts persist (find.opts); base is the active file's folder and repository when
  // the panel opened, for the Directory and Repository scopes; matches are the shown results, sel
  // the selected one, key what they answer (an equal key needs no new search).
  const F = {
    opts: { case: false, word: false, regex: false, mask: '', scope: 'project', ...pref.get('find.opts', {}) },
    history: (pref.get('find.history', []) || []).filter(q => typeof q === 'string').slice(0, HISTORY),
    base: { dir: '', repo: '' }, matches: [], sel: -1, key: '', seq: 0, ctrl: null, timer: 0, busy: false,
  };

  function saveOpts() { pref.set('find.opts', F.opts); }

  function syncControls() {
    for (const b of pane.querySelectorAll('.cb-find-opt')) b.setAttribute('aria-pressed', String(!!F.opts[b.dataset.opt]));
    maskEl.value = F.opts.mask || '';
    const opt = v => scopeEl.querySelector(`option[value="${v}"]`);
    opt('repo').disabled = !F.base.repo;
    opt('repo').textContent = F.base.repo ? `Repository: ${F.base.repo}` : 'Repository';
    opt('dir').disabled = !F.base.dir;
    opt('dir').textContent = F.base.dir ? `Directory: ${F.base.dir}/` : 'Directory';
    scopeEl.value = scopeDir() === null ? 'project' : F.opts.scope;
  }

  // scopeDir is the project directory the search is limited to ('' for all of it), null when the
  // scope names a folder the panel has none for.
  function scopeDir() {
    if (F.opts.scope === 'dir') return F.base.dir || null;
    if (F.opts.scope === 'repo') return F.base.repo || null;
    return '';
  }

  // takeBase reads the Directory and Repository scopes from the focused editor's file.
  function takeBase(dir) {
    const ed = CB.editor && CB.editor.focused(), f = ed && CB.editor.fileOf(ed);
    const pid = curPid(), root = rootOf(pid);
    const rel = f && f.pid === pid ? U.relTo(f.path, root) : null;
    const s = appState(), repo = rel != null ? U.repoOf(rel, s && s.changes && s.changes.repos) : null;
    F.base = { dir: dir != null ? dir : rel ? U.dirname(rel) : '', repo: repo && repo.path ? repo.path : '' };
  }

  // ---- searching

  const requestKey = (pid, q, dir) => JSON.stringify([pid, q, !!F.opts.case, !!F.opts.word, !!F.opts.regex, F.opts.mask || '', dir]);
  const stale = () => { const dir = scopeDir(); return requestKey(curPid(), input.value, dir === null ? '' : dir) !== F.key; };

  function schedule(ms = DEBOUNCE) { clearTimeout(F.timer); F.timer = setTimeout(() => { search(); }, ms); }

  function setSum(text, { error = false, busy = false, title = '' } = {}) {
    sumEl.classList.toggle('err', error);
    sumEl.innerHTML = (busy ? '<span class="spin"></span>' : '') + escHtml(text);
    sumEl.title = title;
  }

  async function search() {
    clearTimeout(F.timer);
    const q = input.value, pid = curPid();
    pref.set('find.last', q); // the search a reload shows again
    if (!q) { clearResults(); return; }
    if (!pid) { setSum('Open a project first', { error: true }); return; }
    const d = scopeDir(), dir = d === null ? '' : d;
    const key = requestKey(pid, q, dir), seq = ++F.seq;
    if (F.ctrl) F.ctrl.abort();
    F.ctrl = new AbortController();
    F.busy = true;
    setSum('Searching…', { busy: true });
    let res;
    try {
      const params = { project: pid, q, case: F.opts.case ? 1 : null, word: F.opts.word ? 1 : null, regex: F.opts.regex ? 1 : null, mask: F.opts.mask || null, dir: dir || null };
      res = await CB.actions.api('GET', 'findinfiles', params, { signal: F.ctrl.signal });
    } catch (err) {
      if (seq !== F.seq || err.name === 'AbortError') return;
      F.busy = false;
      F.key = key;
      F.matches = [];
      F.sel = -1;
      list.innerHTML = '';
      setSum(err.message, { error: true });
      return;
    }
    if (seq !== F.seq) return;
    F.busy = false;
    F.key = key;
    const unsaved = unsavedMatches(pid, q, dir);
    F.matches = U.mergeUnsaved(res.matches || [], unsaved);
    render(res, unsaved);
  }

  // unsavedMatches searches the models of the project's files with unsaved edits in the scope:
  // path → matches (an empty list hides the server's matches of the saved file).
  function unsavedMatches(pid, q, dir) {
    const out = new Map(), root = rootOf(pid);
    if (!root || !CB.files) return out;
    const masks = U.parseMasks(F.opts.mask), s = appState();
    for (const f of CB.files.dirty()) {
      if (f.pid !== pid || f.binary || !f.path.startsWith(root + '/')) continue;
      const rel = f.path.slice(root.length + 1);
      if (dir && !rel.startsWith(dir + '/')) continue;
      if (masks.length && !U.maskMatch(masks, dir ? rel.slice(dir.length + 1) : rel)) continue;
      let found;
      try { found = f.model.findMatches(q, false, !!F.opts.regex, !!F.opts.case, F.opts.word ? WORD_SEPARATORS : null, false, 5000); } catch { continue; }
      const repo = U.repoOf(rel, s && s.changes && s.changes.repos);
      out.set(f.path, U.hitsByLine(found.map(m => m.range), n => f.model.getLineContent(n), { path: f.path, rel, repo: repo ? repo.path : '' }));
    }
    return out;
  }

  function render(res, unsaved) {
    const groups = U.groupByFile(F.matches);
    const notes = [...(res.errors || [])];
    if (F.opts.regex && res.engine === 'ere') notes.push('Regular expressions are POSIX ERE here: this git has no PCRE');
    if (unsaved.size) notes.push(`Searched ${unsaved.size} file${unsaved.size === 1 ? '' : 's'} with unsaved edits in the editor`);
    setSum(U.findSummary({ hits: U.countHits(F.matches), files: groups.length, ms: res.ms, truncated: res.truncated, timedOut: res.timedOut }) + (res.errors && res.errors.length ? ' ⚠' : ''), { title: notes.join('\n') });
    list.innerHTML = groups.map(g => {
      const n = g.items.length, name = U.basename(g.path), dir = U.dirname(g.rel);
      return `<div class="urow file" data-file="${escHtml(g.path)}">${icon(name)}<span>${escHtml(name)}</span><span class="fp">${escHtml(dir)}</span><span class="cnt">${n} line${n === 1 ? '' : 's'}</span>${unsaved.has(g.path) ? '<span class="cb-find-unsaved" title="Searched in the editor: the file has unsaved edits">unsaved</span>' : ''}</div>` +
        g.items.map(({ m, i }) => `<div class="urow item" role="option" data-i="${i}"><span class="ln">${m.line + 1}</span><span class="cb-find-text">${U.markHTML(m.text, m.ranges, escHtml)}</span></div>`).join('');
    }).join('') || '<div class="bmsg">Nothing found</div>';
    F.sel = -1;
    if (F.matches.length) select(0, false);
  }

  function clearResults() {
    if (F.ctrl) F.ctrl.abort();
    F.seq++;
    F.matches = [];
    F.sel = -1;
    F.key = '';
    list.innerHTML = '';
    setSum('');
  }

  function remember(q) {
    if (!q) return;
    F.history = [q, ...F.history.filter(x => x !== q)].slice(0, HISTORY);
    pref.set('find.history', F.history);
  }

  // ---- results

  function rowOf(i) { return list.querySelector(`.urow.item[data-i="${i}"]`); }

  function select(i, preview) {
    if (!F.matches.length) return;
    F.sel = Math.max(0, Math.min(F.matches.length - 1, i));
    for (const r of list.querySelectorAll('.urow.sel')) r.classList.remove('sel');
    const row = rowOf(F.sel);
    if (row) {
      row.classList.add('sel');
      row.setAttribute('aria-selected', 'true');
      if (appFn('reveal')) window.reveal(row, list); else row.scrollIntoView({ block: 'nearest' });
    }
    if (preview) openMatch(F.matches[F.sel], false);
  }

  // editorShowing is the editor that shows path: the active group's, else the focused one, else any.
  function editorShowing(path) {
    const shows = ed => { const m = ed && ed.getModel(); return !!m && m.uri.path === path; };
    const active = CB.groups && typeof CB.groups.activeEditor === 'function' ? CB.groups.activeEditor() : null;
    if (shows(active)) return active;
    const focused = CB.editor.focused();
    if (shows(focused)) return focused;
    return CB.editor.list().find(shows) || null;
  }

  // openMatch shows a result in the active editor group with the match selected; focus moves to the
  // editor only when opening for good (Enter, a double click), which also makes a history entry.
  async function openMatch(m, focus) {
    if (!m) return;
    const r = m.ranges && m.ranges[0] ? m.ranges[0] : [m.col - (m.cut || 0), m.col - (m.cut || 0)];
    const from = (m.cut || 0) + r[0], to = (m.cut || 0) + r[1];
    if (focus) remember(input.value);
    try {
      await CB.open(m.path, { line: m.line, col: from, center: true, focus: !!focus, push: !!focus });
    } catch (err) { say(`Cannot open ${U.basename(m.path)}: ${err.message}`); return; }
    const ed = editorShowing(m.path);
    if (!ed) return;
    const range = { startLineNumber: m.line + 1, startColumn: from + 1, endLineNumber: m.line + 1, endColumn: to + 1 };
    ed.setSelection(range);
    ed.revealRangeInCenterIfOutsideViewport(range, 1);
    if (focus) ed.focus();
  }

  function backToEditor() {
    if (appFn('focusEditor')) { window.focusEditor(); return; }
    const ed = CB.editor.focused() || CB.editor.list()[0];
    if (ed) ed.focus();
  }

  // ---- the controls

  function toggle(opt) {
    F.opts[opt] = !F.opts[opt];
    saveOpts();
    syncControls();
    if (input.value) search();
  }

  function historyMenu() {
    if (!CB.menu) return;
    const items = F.history.length ? F.history.map(q => ({ label: q.length > 80 ? q.slice(0, 80) + '…' : q, action: () => { input.value = q; input.focus(); search(); } })) : [{ label: 'No recent searches', disabled: true }];
    CB.menu.openAt($p('.cb-find-field'), items, { select: 'first' });
  }

  input.addEventListener('input', () => schedule());
  input.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (stale() || F.busy) { remember(input.value); search(); } else if (F.sel >= 0) openMatch(F.matches[F.sel], true);
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.altKey) { e.preventDefault(); historyMenu(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!F.matches.length) return;
      e.preventDefault();
      select(F.sel + (e.key === 'ArrowDown' ? 1 : -1), true);
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); backToEditor(); }
    else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && OPT_KEYS[e.code]) { e.preventDefault(); toggle(OPT_KEYS[e.code]); }
  });
  for (const b of pane.querySelectorAll('.cb-find-opt')) {
    b.addEventListener('mousedown', e => e.preventDefault()); // the query keeps the focus
    b.addEventListener('click', () => toggle(b.dataset.opt));
  }
  $p('.cb-find-hist').addEventListener('mousedown', e => e.preventDefault());
  $p('.cb-find-hist').addEventListener('click', historyMenu);
  maskEl.addEventListener('input', () => { F.opts.mask = maskEl.value; saveOpts(); if (input.value) schedule(400); });
  maskEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); search(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); backToEditor(); }
  });
  scopeEl.addEventListener('change', () => { F.opts.scope = scopeEl.value; saveOpts(); if (input.value) search(); });

  list.addEventListener('click', e => {
    const row = e.target.closest('.urow.item');
    if (row) { select(+row.dataset.i, true); return; }
    const file = e.target.closest('.urow.file');
    if (file) { const i = F.matches.findIndex(m => m.path === file.dataset.file); if (i >= 0) select(i, true); }
  });
  list.addEventListener('dblclick', e => {
    const row = e.target.closest('.urow.item');
    if (row) { F.sel = +row.dataset.i; openMatch(F.matches[F.sel], true); }
  });
  list.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); select(F.sel + (e.key === 'ArrowDown' ? 1 : -1), true); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); select(e.key === 'Home' ? 0 : F.matches.length - 1, true); }
    else if (e.key === 'Enter') { e.preventDefault(); if (F.sel >= 0) openMatch(F.matches[F.sel], true); }
    else if (e.key === 'Escape' && !e.defaultPrevented) backToEditor();
  });

  // open shows the Find tab with the query (a one-line selection, say) and searches. opts: query,
  // dir (limit the search to that project directory), focus (the query field, by default).
  function open({ query, dir, focus = true } = {}) {
    takeBase(dir);
    if (dir != null) F.opts.scope = 'dir';
    else if (scopeDir() === null) F.opts.scope = 'project';
    syncControls();
    tab.classList.remove('hidden');
    if (appFn('showBottom')) window.showBottom('find');
    else { bottom.classList.remove('hidden'); pane.classList.remove('hidden'); }
    if (query != null && query !== '') input.value = query;
    if (focus) { input.focus(); input.select(); }
    if (input.value && (stale() || query != null)) search();
  }

  CB.bottomTabs.find = { show() { syncControls(); }, hide() { clearTimeout(F.timer); } };

  CB.on('project', () => { clearResults(); F.base = { dir: '', repo: '' }; });

  // Cmd/Ctrl+Shift+F everywhere (a chord runs before the editors see the key); a one-line selection
  // in the focused editor becomes the query.
  CB.chords.push({
    match: e => (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.code === 'KeyF' && !(typeof dashShown === 'function' && dashShown()) && !document.querySelector('.modal'),
    run: e => {
      const inEditor = CB.editor && CB.editor.keyScope(e.target);
      const ed = inEditor ? CB.editor.focused() : null, info = ed && CB.actions ? CB.actions.selectionInfo(ed) : null;
      open({ query: info && info.selected && !/[\r\n]/.test(info.selected) ? info.selected : undefined });
    },
  });

  syncControls();

  CB.find = {
    open,
    search: () => search(),
    close: () => { if (appFn('closeBottom') && appState() && appState().bottomTab === 'find') window.closeBottom(); },
    results: () => F.matches.slice(),
    selected: () => F.sel,
    options: () => ({ ...F.opts }),
  };
})();
