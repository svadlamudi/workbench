'use strict';
// findinfiles.js: Find in Files (Cmd/Ctrl+Shift+F), the Find pane of the left slot's Find group, on
// the shared pane anatomy (paneutil.js, pane.js, pane.css; D39, D42): the search line with Aa, W and
// .* in the field, the options line (a file mask and the scope chips: project, the active file's
// repository or folder) folded until one is not the default, the meta line, then a row per file and
// its matches as code lines cut around the match. Searched with git grep across the workspace's
// repos (GET /api/findinfiles) as you type; files with unsaved edits are searched in their editor
// models instead, so the results are what the editors show. The hits are the LIST and the editor is
// their detail (D44): no pane tier draws more than the one cut line per hit. ↓ steps from the field
// into the lines; J / K, the arrows and the meta line's ‹ › step hit by hit and the editor follows; a
// click shows a hit in the editor, Enter goes there (and gives a maximized pane its slot back); a
// click or Enter on a file folds it; Esc clears the field, then returns to the editor; a right click
// is the row's menu. The pane takes the width its slot has; docked bottom and 760 or wider the file
// groups flow into columns, maximized the line has the full width. CB.find is the API. The pure parts are
// findutil.js. Loads after editoractions.js (actionutil), ctxmenu.js, paneutil.js and pane.js.

(() => {
  const U = actionutil;
  const CB = window.CB;
  const bottom = document.getElementById('bottom');
  if (!CB || !bottom) { console.warn('findinfiles.js: no bottom panel'); return; }
  const DEBOUNCE = 250;   // ms of typing pause before a search
  const COL_MIN = 340;    // px a column of file groups is at least (findinfiles.css's column-width)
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
  // the tab stands in the Find group, off until Find in Files is first opened (w127d2)
  const TAB_OFF = 'Find in files not opened yet (⇧⌘F)';
  tab.className = 'btab';
  tab.disabled = true;
  tab.title = TAB_OFF;
  tab.id = 'bTabFind';
  tab.dataset.t = 'find';
  tab.textContent = 'Find';
  const tabs = bottom.querySelector('.btabs');
  if (tabs) tabs.insertBefore(tab, tabs.querySelector('[data-t="terminal"]'));

  const P = paneutil, FU = findutil;
  const SLIDERS = '<svg class="pa-ic" width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h9"/><path d="M19 6h1"/><circle cx="16" cy="6" r="2.5"/><path d="M4 12h1"/><path d="M11 12h9"/><circle cx="8" cy="12" r="2.5"/><path d="M4 18h9"/><path d="M19 18h1"/><circle cx="16" cy="18" r="2.5"/></svg>';
  const pane = document.createElement('div');
  pane.className = 'cb-find tp pa hidden';
  pane.dataset.pane = 'find';
  pane.innerHTML = `
    <div class="pa-bar fi-search">
      <div class="pa-in f cb-find-field">${P.ic('search', 13)}<input class="cb-find-q" type="text" spellcheck="false" autocomplete="off" placeholder="Find in files" aria-label="Text to find">
        <button class="t cb-find-opt hit" type="button" data-opt="case" title="${wbutil.keyTip('Match case (Alt+C)')}" aria-label="Match case" aria-pressed="false">Aa</button>
        <button class="t cb-find-opt hit" type="button" data-opt="word" title="${wbutil.keyTip('Whole words (Alt+W)')}" aria-label="Whole words" aria-pressed="false">W</button>
        <button class="t cb-find-opt hit" type="button" data-opt="regex" title="${wbutil.keyTip('Regex (Alt+X)')}" aria-label="Regex" aria-pressed="false">.*</button>
      </div>
      <button class="pa-ib" type="button" data-fi="options" title="File mask and scope" aria-label="File mask and scope" aria-pressed="false">${SLIDERS}</button>
    </div>
    <div class="pa-bar fi-opts" hidden>
      <div class="pa-in f fi-maskf"><input class="cb-find-mask" type="text" spellcheck="false" autocomplete="off" placeholder="*.go, !*_test.go" aria-label="File mask" title="Comma-separated file masks; ! leaves files out"></div>
    </div>
    <div class="pa-meta fi-meta"><span class="fi-sum" aria-live="polite"></span><span class="fi-ms"></span>
      <span class="fi-step"><span class="pa-q fi-pos"></span>${P.iconBtn('chevl', { tip: 'Previous hit (K)', data: { fi: 'prev' } })}${P.iconBtn('chevr', { tip: 'Next hit (J)', data: { fi: 'next' } })}</span></div>
    <div class="fi-banner" data-mo=""></div>
    <div class="pa-body fi-body"><div class="pa-scale">
      <div class="pa-list tp-body cb-find-list" role="listbox" aria-label="Find in Files results"></div>
    </div></div>`;
  bottom.appendChild(pane);
  const $p = s => pane.querySelector(s);
  const input = $p('.cb-find-q'), maskEl = $p('.cb-find-mask'), optsEl = $p('.fi-opts'), optsBtn = $p('[data-fi="options"]'), sumEl = $p('.fi-sum'), msEl = $p('.fi-ms'), stepEl = $p('.fi-step'), posEl = $p('.fi-pos'), banner = $p('.fi-banner'), list = $p('.cb-find-list'), bodyEl = $p('.fi-body');
  // before a search the stepper says there is nothing to step through (w127d2)
  posEl.textContent = 'No hits';
  for (const b of stepEl.querySelectorAll('button')) { b.disabled = true; b.title = 'No hits to step through'; }
  // pa-scale (D43) with D44: the pane has a list and no detail or context region at any tier; its
  // tier (data-tier, from its own size) only lays the list out: the file groups in columns when short,
  // one under another with the full width when wide (findinfiles.css). A tier change draws again, the lines cut for their new room.
  const scaler = CB.pane.scale(pane, () => Promise.resolve().then(() => draw()));
  const cols = () => scaler.tier() === 'short';

  // F: the search. opts persist (find.opts); base is the active file's folder and repository when
  // the panel opened, for the Directory and Repository scopes; matches are the shown results, sel
  // the selected one, key what they answer (an equal key needs no new search).
  const F = {
    opts: { case: false, word: false, regex: false, mask: '', scope: 'project', ...pref.get('find.opts', {}) },
    history: (pref.get('find.history', []) || []).filter(q => typeof q === 'string').slice(0, HISTORY),
    base: { dir: '', repo: '' }, matches: [], sel: -1, key: '', seq: 0, ctrl: null, timer: 0, busy: false,
    res: null, unsaved: new Map(), err: '', folded: new Set(), cols: 0, optsOpen: !!pref.get('find.optsOpen', false),
  };

  function saveOpts() { pref.set('find.opts', F.opts); }

  // syncControls shows the options as they are: the toggles in the field, the mask, the scope chips
  // (folding into one menu when narrow: pane.css, CB.pane.bar), and the options line, which stays
  // folded until one of its options is not the default or the sliders button is pressed.
  function syncControls() {
    for (const b of pane.querySelectorAll('.cb-find-opt')) b.setAttribute('aria-pressed', String(!!F.opts[b.dataset.opt]));
    if (maskEl.value !== (F.opts.mask || '')) maskEl.value = F.opts.mask || '';
    const chips = FU.scopeChips(F.opts, F.base), on = chips.find(c => c.on);
    for (const el of optsEl.querySelectorAll('.pa-fc')) el.remove();
    optsEl.insertAdjacentHTML('beforeend', chips.map(c => `<button class="pa-fc" type="button" data-fi-scope="${c.id}" aria-pressed="${c.on}" title="${escHtml(c.tip)}"${c.disabled ? ' disabled' : ''}>${escHtml(c.label)}</button>`).join('')
      + `<button class="pa-fc pa-fcm" type="button" data-pa="filters" aria-haspopup="menu" aria-expanded="false" title="Scope">${escHtml(on.label)}${P.ic('caret', 12)}</button>`);
    const shown = FU.optionsShown({ ...F.opts, scope: on.id }, F.optsOpen);
    optsEl.hidden = !shown;
    optsBtn.setAttribute('aria-pressed', String(shown));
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

  async function search() {
    clearTimeout(F.timer);
    const q = input.value, pid = curPid();
    pref.set('find.last', q); // the search a reload shows again
    if (!q) { clearResults(); return; }
    if (!pid) { clearResults(); return; }
    const d = scopeDir(), dir = d === null ? '' : d;
    const key = requestKey(pid, q, dir), seq = ++F.seq;
    if (F.ctrl) F.ctrl.abort();
    F.ctrl = new AbortController();
    F.busy = true;
    F.asked = Date.now();
    draw();
    let res;
    try {
      const params = { project: pid, q, case: F.opts.case ? 1 : null, word: F.opts.word ? 1 : null, regex: F.opts.regex ? 1 : null, mask: F.opts.mask || null, dir: dir || null };
      res = await CB.actions.api('GET', 'findinfiles', params, { signal: F.ctrl.signal });
    } catch (err) {
      if (seq !== F.seq || err.name === 'AbortError') return;
      Object.assign(F, { busy: false, key, matches: [], sel: -1, res: null, unsaved: new Map(), err: err.message || String(err) });
      F.folded.clear();
      draw();
      return;
    }
    if (seq !== F.seq) return;
    const unsaved = unsavedMatches(pid, q, dir);
    if (key !== F.key) F.folded.clear();
    Object.assign(F, { busy: false, key, res, unsaved, err: '', matches: U.mergeUnsaved(res.matches || [], unsaved) });
    F.sel = F.matches.length ? 0 : -1;
    draw();
    const row = rowOf(F.sel);
    if (row) row.scrollIntoView({ block: 'nearest' });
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

  // fileRow is a file's row (26): the file icon, its name, its folder dim after it, its matches at
  // the right. A click or Enter folds its lines.
  function fileRow(g) {
    const name = U.basename(g.path), dir = U.dirname(g.rel), n = FU.fileCount(g.items), folded = F.folded.has(g.path), lines = g.items.length;
    const tip = `${g.rel}: ${n} match${n === 1 ? '' : 'es'} on ${lines} line${lines === 1 ? '' : 's'}${F.unsaved.has(g.path) ? ', searched in the editor: the file has unsaved edits' : ''}`;
    return `<div class="pa-row fi-file" data-st="none" data-file="${escHtml(g.path)}"${folded ? ' data-folded' : ''}><button class="tp-cr" type="button" data-pa="row" aria-expanded="${!folded}" title="${escHtml(tip)}">${P.ic('file', 13)}`
      + `<span class="tp-tx hi">${escHtml(name)}${dir ? `<span class="d pa-meta-x">${escHtml(dir)}</span>` : ''}</span><span class="tp-ev">${F.unsaved.has(g.path) ? 'unsaved · ' : ''}${n}</span></button></div>`;
  }
  // codeLine is a match's line (22, mono): its number in the gutter, its text cut around the match.
  const codeLine = ({ m, i }) => `<div class="pa-cl${i === F.sel ? ' sel' : ''}" role="option" tabindex="-1" data-i="${i}" aria-selected="${i === F.sel}"><span class="ln">${m.line + 1}</span><span class="c">${FU.lineHTML(m.text, m.ranges, F.cols)}</span></div>`;

  const teach = (c) => `<button class="tr" type="button" data-fi-fix="${c.id}"><span class="tk">${c.id === 'regex' ? '<span class="t on">.*</span>' : c.id === 'case' ? '<span class="t on">Aa</span>' : c.id === 'word' ? '<span class="t on">W</span>' : P.ic(c.id === 'scope' ? 'filter' : 'file', 14)}</span><span>${escHtml(c.why)}: <b>${escHtml(c.fix)}</b></span></button>`;

  // booting is Workbench's first load still under way (CB.boot): no project shows yet, but none is known
  // to be missing, so the list is the one loading contract's skeleton (paneutil.loading), never "No
  // project open".
  const booting = () => !!CB.boot && !CB.boot.done;
  // body is what the list shows: the first load's skeleton while Workbench boots; the teaching empty
  // states (no project, said once it booted; no query, which has no title:
  // the head and the field already say Find in files; nothing found with
  // its likely causes, each a click), a first search's skeleton, or the files and their lines.
  function body() {
    const q = input.value;
    if (!curPid() && booting()) return P.loading({ rows: 6, waited: CB.pane.waiting('find', draw).waited() });
    CB.pane.answered('find');
    if (!curPid()) return P.empty({ title: 'No project open', rows: [{ icon: 'search', text: 'Find searches the files of the project in the editor' }] });
    if (!q) return P.empty({ rows: [{ icon: 'search', text: 'Type to search the project as you type' }, { key: '↓', text: 'Steps into the matches: J and K move, ↵ goes there' }, { icon: 'filter', text: 'The sliders add a file mask and a scope' }],
      foot: 'Aa matches case, W whole words, .* is a regex. Files with unsaved edits are searched as the editor shows them.' });
    if (F.err) return '';
    // a first search's skeleton shows after LOADING_AFTER, so a fast answer never flashes it; until the
    // server answers the list is not empty, it is not known
    if (!F.matches.length && (F.busy || stale())) {
      const waited = Date.now() - (F.asked || 0) >= P.LOADING_AFTER;
      if (!waited) { clearTimeout(F.skTimer); F.skTimer = setTimeout(() => { if (F.busy && !F.matches.length) draw(); }, P.LOADING_AFTER); }
      return waited ? P.skeleton(6) : '';
    }
    if (!F.matches.length) {
      const cs = FU.causes(F.opts, F.base);
      return `<div class="pa-empty fi-none"><div class="eh">Nothing matches <span class="fi-q">${escHtml(q)}</span></div>${cs.map(teach).join('')}`
        + `<p class="tnote">${cs.length ? 'Each line is a click. Options stay folded until one is not the default.' : 'No option narrows this search: the project has no such text.'}</p></div>`;
    }
    const m = FU.meta({ ...metaOf(), query: q });
    const groups = U.groupByFile(F.matches), note = m.note ? `<p class="tnote fi-note">${escHtml(m.note)}</p>` : '';
    // one group per file, its hits one cut line each: the groups flow into columns with room
    return `<div class="fi-groups">${groups.map(g => `<div class="fi-group">${fileRow(g)}<div class="fi-lines"${F.folded.has(g.path) ? ' hidden' : ''}>${g.items.map(codeLine).join('')}</div></div>`).join('')}</div>${note}`;
  }

  const metaOf = () => ({ hits: U.countHits(F.matches), files: new Set(F.matches.map(m => m.path)).size, ms: F.res ? F.res.ms : null, truncated: !!(F.res && F.res.truncated), timedOut: !!(F.res && F.res.timedOut) });

  // draw shows the pane as F has it: the meta line, the failure over the list, the list. The line
  // that had the keyboard keeps it.
  function draw() {
    const q = input.value, res = F.res || {}, had = document.activeElement && bodyEl.contains(document.activeElement) ? document.activeElement : null;
    const keep = had ? (had.closest('.pa-cl') ? `.pa-cl[data-i="${had.closest('.pa-cl').dataset.i}"]` : had.closest('.pa-row') ? `.pa-row[data-file="${CSS.escape(had.closest('.pa-row').dataset.file)}"] .tp-cr` : '') : '';
    const m = FU.meta({ ...metaOf(), query: F.err || !curPid() ? '' : q, busy: F.busy });
    const notes = [...(res.errors || [])];
    if (F.opts.regex && res.engine === 'ere') notes.push('Regular expressions are POSIX ERE here: this git has no PCRE');
    if (F.unsaved.size) notes.push(`Searched ${F.unsaved.size} file${F.unsaved.size === 1 ? '' : 's'} with unsaved edits in the editor`);
    const sum = m.left + (!F.busy && res.errors && res.errors.length ? ' ⚠' : '');
    if (CB.motion) CB.motion.count(sumEl, sum); else sumEl.textContent = sum;
    sumEl.title = notes.join('\n');
    if (CB.motion) CB.motion.text(msEl, m.right, { box: null }); else msEl.textContent = m.right;
    $p('.fi-meta').hidden = !m.left && !m.right;
    CB.pane.busy(pane, F.busy);
    const f = F.err ? FU.failure(F.err, F.opts) : null;
    paintBanner(!f ? '' : P.unreached({ message: F.err }) ? P.unreachable().replace('data-pa="retry"', 'data-fi-fix="again"') : P.err({ title: f.title, why: f.why, actions: P.btn(f.fix.label, { data: { 'fi-fix': f.fix.id } }) }));
    F.cols = FU.room(lineWidth());
    const top = list.scrollTop;
    paintList(body());
    list.scrollTop = top;
    drawStep();
    const to = keep && bodyEl.querySelector(keep);
    if (to) to.focus({ preventScroll: true });
    else if (had) input.focus({ preventScroll: true });
  }

  // lineWidth is the room a hit's line has: the list's, or one column of it where the groups flow
  // into columns (short).
  function lineWidth() {
    const w = list.clientWidth || pane.clientWidth;
    return cols() ? w / Math.max(1, Math.floor(w / COL_MIN)) : w;
  }
  // paintList puts the results in (MO-flows-10). Results arriving where there were none fade in as one
  // block; a new answer moves the files in place, those kept sliding, new ones coming in and gone
  // ones leaving (CB.motion.list); with more than LIST_ROWS rows, before or after, no row moves on
  // its own and the list only changes.
  const LIST_ROWS = 60;
  function paintList(html) {
    const M = CB.motion && !CB.motion.reduced() && !pane.classList.contains('hidden') ? CB.motion : null, was = list.querySelector(':scope > .fi-groups');
    if (!M) { list.innerHTML = html; return; }
    const t = document.createElement('template');
    t.innerHTML = html;
    const now = [...t.content.children].find(c => c.classList.contains('fi-groups')), rows = el => el.querySelectorAll('.pa-row, .pa-cl').length;
    if (!now) { list.innerHTML = html; return; }
    if (!was) { list.replaceChildren(t.content); M.enter(now, { grow: false, dy: 0 }); return; }
    if (rows(was) > LIST_ROWS || rows(now) > LIST_ROWS) { list.replaceChildren(t.content); return; }
    const rest = [...t.content.children].filter(c => c !== now);
    M.list(was, () => { was.replaceChildren(...now.children); [...list.children].filter(c => c !== was).forEach(c => c.remove()); list.append(...rest); },
      g => { const r = g.querySelector(':scope > .pa-row'); return r ? r.dataset.file : ''; });
  }
  // paintBanner puts the failure over the list: one that comes opens its height and fades in, one
  // that goes closes its height, the list sliding with it; another failure in its place fades in.
  let bannerHTML = '';
  function paintBanner(html) {
    if (html === bannerHTML) return;
    bannerHTML = html;
    const M = CB.motion && !CB.motion.reduced() && !pane.classList.contains('hidden') ? CB.motion : null, had = [...banner.children].find(c => !c.classList.contains('mo-ghost'));
    if (!M) { banner.innerHTML = html; return; }
    if (had && !html) { M.leave(had, null, { dy: 0 }); return; }
    const put = () => { if (had) had.remove(); banner.insertAdjacentHTML('afterbegin', html); };
    if (had) M.resize(banner, put); else put();
    M.enter(banner.firstElementChild, had ? { grow: false, dy: 0 } : { dy: 0 });
  }
  // drawStep shows the stepper at the meta line's right: "hit 3 of 100" and ‹ ›.
  const NO_HITS = 'No hits to step through', STEP_TIPS = ['Previous hit (K)', 'Next hit (J)'];
  function drawStep() {
    const words = F.err || !input.value ? '' : FU.stepLine(F.matches.map(m => (m.ranges ? m.ranges.length : 1) || 1), F.sel, { more: !!(F.res && (F.res.truncated || F.res.timedOut)) });
    // with no hits the stepper stands, "No hits", its ‹ › off (w127d2)
    if (CB.motion && words) CB.motion.count(posEl, words); else posEl.textContent = words || 'No hits';
    const [prev, next] = stepEl.querySelectorAll('button');
    prev.disabled = !words || F.sel <= 0;
    next.disabled = !words || F.sel >= F.matches.length - 1;
    prev.title = words ? STEP_TIPS[0] : NO_HITS;
    next.title = words ? STEP_TIPS[1] : NO_HITS;
  }
  // step goes to the hit before or after and the editor follows; the keyboard stays where it is.
  function step(dir) {
    if (!F.matches.length) return;
    select(F.sel < 0 ? 0 : F.sel + dir, true);
  }

  function clearResults() {
    if (F.ctrl) F.ctrl.abort();
    F.seq++;
    Object.assign(F, { matches: [], sel: -1, key: '', busy: false, res: null, unsaved: new Map(), err: '' });
    F.folded.clear();
    draw();
  }

  function remember(q) {
    if (!q) return;
    F.history = [q, ...F.history.filter(x => x !== q)].slice(0, HISTORY);
    pref.set('find.history', F.history);
  }

  // ---- results

  function rowOf(i) { return bodyEl.querySelector(`.pa-cl[data-i="${i}"]`); }

  // select picks a match's line (Fill + hairline); preview shows it in the editor, the keyboard
  // staying where it is.
  function select(i, preview) {
    if (!F.matches.length) return;
    F.sel = Math.max(0, Math.min(F.matches.length - 1, i));
    for (const r of bodyEl.querySelectorAll('.pa-cl.sel')) { r.classList.remove('sel'); r.setAttribute('aria-selected', 'false'); }
    const m = F.matches[F.sel];
    if (m && F.folded.delete(m.path)) draw();
    const row = rowOf(F.sel);
    if (row) {
      row.classList.add('sel');
      row.setAttribute('aria-selected', 'true');
      row.scrollIntoView({ block: 'nearest' });
    }
    drawStep();
    if (preview) openMatch(m, false);
  }

  // fold folds or unfolds a file's lines in place.
  function fold(path) {
    if (!F.folded.delete(path)) F.folded.add(path);
    draw();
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
      await CB.open(m.path, { line: m.line, col: from, center: true, focus: !!focus, push: !!focus, preview: true }); // D44: a preview tab, replaced by the next hit's file unless edited or kept
    } catch (err) { say(`Cannot open ${U.basename(m.path)}: ${err.message}`); return; }
    const ed = editorShowing(m.path);
    if (!ed) return;
    const range = { startLineNumber: m.line + 1, startColumn: from + 1, endLineNumber: m.line + 1, endColumn: to + 1 };
    ed.setSelection(range);
    ed.revealRangeInCenterIfOutsideViewport(range, 1);
    if (focus) ed.focus();
  }

  // goTo opens a hit for good: the editor takes the keyboard, and a maximized pane goes back to its
  // slot so the editor, its detail, shows (D44).
  async function goTo(i) {
    select(i, false);
    await CB.pane.reveal(() => openMatch(F.matches[F.sel], true));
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
    if (input.value) search(); else draw();
  }

  // fix undoes the likely cause a line of the empty state (or the failure's button) names.
  function fix(id) {
    if (id !== 'again') { F.opts = FU.fixed(F.opts, id); saveOpts(); syncControls(); }
    input.focus({ preventScroll: true });
    if (input.value) search(); else draw();
  }

  function setScope(id) {
    if ((id === 'repo' && !F.base.repo) || (id === 'dir' && !F.base.dir)) return;
    F.opts.scope = id;
    saveOpts();
    syncControls();
    if (input.value) search();
  }

  const history = () => (F.history.length ? F.history.map(q => ({ label: q.length > 80 ? q.slice(0, 80) + '…' : q, action: () => { input.value = q; input.focus(); search(); } })) : [{ label: 'No recent searches', disabled: true }]);
  function historyMenu() { if (CB.menu) CB.menu.openAt($p('.cb-find-field'), history(), { select: 'first' }); }

  const copy = (text, what) => navigator.clipboard.writeText(text).then(() => say(`Copied ${what}`), () => say(`Cannot copy ${what}`));
  const relOf = path => { const m = F.matches.find(x => x.path === path); return m ? m.rel || m.path : path; };
  // menuOf is a line's or a file row's ⋯: what a right click shows.
  function menuOf(el) {
    if (el.matches('.pa-cl')) {
      const m = F.matches[+el.dataset.i];
      if (!m) return [];
      return [{ label: 'Open', kbd: '↵', action: () => goTo(+el.dataset.i) }, '-',
        { label: 'Copy path', action: () => copy(`${m.rel || m.path}:${m.line + 1}`, 'the path') }, { label: 'Copy line', action: () => copy(String(m.text).trim(), 'the line') }];
    }
    const path = el.dataset.file, first = F.matches.findIndex(m => m.path === path), folded = F.folded.has(path), all = [...new Set(F.matches.map(m => m.path))];
    return [{ label: 'Open', action: () => { if (first >= 0) goTo(first); } }, { label: folded ? 'Unfold' : 'Fold', kbd: '↵', action: () => fold(path) },
      { label: F.folded.size < all.length ? 'Fold all' : 'Unfold all', action: () => { if (F.folded.size < all.length) for (const p of all) F.folded.add(p); else F.folded.clear(); draw(); } }, '-',
      { label: 'Copy path', action: () => copy(relOf(path), 'the path') }];
  }

  input.addEventListener('input', () => { if (!input.value) clearResults(); else { schedule(); if (!F.matches.length) draw(); } });
  input.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (stale() || F.busy) { remember(input.value); search(); } else if (F.sel >= 0) goTo(F.sel);
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.altKey) { e.preventDefault(); historyMenu(); }
    else if (e.key === 'ArrowDown') {
      // ↓ steps into the matches: the picked line takes the keyboard and shows in the editor
      const row = rowOf(F.sel) || bodyEl.querySelector('.pa-cl') || list.querySelector('.pa-row .tp-cr');
      if (!row) return;
      e.preventDefault();
      e.stopPropagation();
      select(+row.dataset.i, true);
      rowOf(F.sel).focus({ preventScroll: true });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (input.value) { input.value = ''; pref.set('find.last', ''); clearResults(); } else backToEditor();
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && OPT_KEYS[e.code]) { e.preventDefault(); toggle(OPT_KEYS[e.code]); }
  });
  $p('.cb-find-field').addEventListener('mousedown', e => { if (e.target !== input) { e.preventDefault(); input.focus(); } }); // the query keeps the focus
  maskEl.addEventListener('input', () => { F.opts.mask = maskEl.value; saveOpts(); if (input.value) schedule(400); });
  maskEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); search(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (maskEl.value) { maskEl.value = ''; F.opts.mask = ''; saveOpts(); if (input.value) search(); } else { syncControls(); input.focus(); } }
  });
  pane.addEventListener('click', e => {
    const opt = e.target.closest('.cb-find-opt'), fx = e.target.closest('[data-fi-fix]');
    if (opt) toggle(opt.dataset.opt);
    else if (fx) fix(fx.dataset.fiFix);
    else if (e.target.closest('[data-fi="prev"]')) step(-1);
    else if (e.target.closest('[data-fi="next"]')) step(1);
    else if (e.target.closest('[data-fi="options"]')) {
      const forced = FU.nonDefault({ ...F.opts, scope: scopeDir() === null ? 'project' : F.opts.scope }).length > 0;
      if (!forced) F.optsOpen = !F.optsOpen;
      pref.set('find.optsOpen', F.optsOpen);
      syncControls();
      if (F.optsOpen) maskEl.focus();
    }
  });
  bodyEl.addEventListener('dblclick', e => {
    const row = e.target.closest('.pa-cl');
    if (row) goTo(+row.dataset.i).then(() => CB.groups.keepActive()); // a double click keeps the preview tab, as on the tab itself
  });
  // ↑ on the first line gives the keyboard back to the field
  list.addEventListener('keydown', e => {
    if (e.key !== 'ArrowUp' && e.key !== 'k' && e.key !== 'K') return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const first = [...list.querySelectorAll('.pa-row .tp-cr, .pa-cl')].find(el => el.offsetParent !== null);
    if (first && first === document.activeElement) { e.preventDefault(); e.stopPropagation(); input.focus(); input.select(); }
  });

  // The files and their hits are the shared row (CB.pane.rows): J / K and the arrows move and the
  // editor follows the hit, a click shows a hit in the editor (a maximized pane goes back to its slot
  // for it), Enter goes there, a click or Enter on a file folds its lines in place, Esc returns to the
  // editor, / to the field, and a right click is the row's ⋯.
  CB.pane.rows(pane, {
    row: '.cb-find-list .pa-row, .cb-find-list .pa-cl',
    open(el, e) {
      if (el.matches('.pa-row')) { fold(el.dataset.file); return; }
      const i = +el.dataset.i, slot = CB.dock && CB.dock.slotOf ? CB.dock.slotOf('find') : 'left';
      if (e && e.type === 'click' && !(CB.panes && CB.panes.maximized && CB.panes.maximized(slot))) { select(i, true); el.focus({ preventScroll: true }); return; }
      goTo(i);
    },
    select(el) { if (el.matches('.pa-cl')) select(+el.dataset.i, true); },
    close() { if (pane.offsetParent !== null) backToEditor(); return true; }, // app.js's Esc closed the Find group and went back already
    filter() { input.focus(); input.select(); return true; },
    menu: menuOf,
  });
  CB.pane.bar(pane, { attr: 'data-fi-scope', filter: setScope });
  // the collapsed line (pa-scale): "100 matches"
  CB.pane.summary('find', () => FU.summaryLine({ ...metaOf(), query: F.err || !curPid() ? '' : input.value }));

  // the lines are cut around their match for the width the list has
  const refit = () => { if (pane.offsetParent !== null && F.matches.length && FU.room(lineWidth()) !== F.cols) draw(); };
  if (typeof ResizeObserver === 'function') new ResizeObserver(refit).observe(list);
  addEventListener('resize', () => setTimeout(refit, 60)); // the observer alone is not always delivered

  // open shows the Find tab with the query (a one-line selection, say) and searches. opts: query,
  // dir (limit the search to that project directory), focus (the query field, by default).
  function open({ query, dir, focus = true } = {}) {
    takeBase(dir);
    if (dir != null) F.opts.scope = 'dir';
    else if (scopeDir() === null) F.opts.scope = 'project';
    syncControls();
    tab.classList.remove('hidden');
    tab.disabled = false;
    tab.removeAttribute('title');
    if (appFn('showBottom')) window.showBottom('find');
    else { bottom.classList.remove('hidden'); pane.classList.remove('hidden'); }
    if (query != null && query !== '') input.value = query;
    if (focus) { input.focus(); input.select(); }
    if (input.value && (stale() || query != null)) search();
  }

  // name is the pane's title in its group's head, as Changes and the tree have theirs: the Find tab
  // button only shows beside another tab of the group, so alone the head would name nothing.
  const name = () => { const t = bottom.querySelector('#bTitle'), others = [...bottom.querySelectorAll('.btab:not(.hidden):not(:disabled)')].length; if (t && !others) t.textContent = 'Find'; };
  CB.bottomTabs.find = { show() { name(); syncControls(); draw(); }, hide() { clearTimeout(F.timer); } };

  CB.on('project', () => { clearResults(); F.base = { dir: '', repo: '' }; });
  CB.on('booted', () => draw());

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
  draw();

  // Search again and the recent searches are in the slot head's ⋯, above the layout's items.
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('find', (at, layout) => {
    const s = appState();
    if (!s || s.bottomTab !== 'find' || !appFn('showMenu')) return false;
    const item = (label, title, action) => ({ html: `<span class="mcheck"></span><span>${escHtml(label)}</span>`, title, action });
    window.showMenu(at, [item('Search again', 'Run the search again', () => { if (input.value) search(); }),
      ...F.history.slice(0, 6).map(q => item(q.length > 40 ? q.slice(0, 40) + '…' : q, 'A recent search (Alt+Down in the field lists them all)', () => { input.value = q; input.focus(); search(); })), 'sep', ...layout]);
    return true;
  });

  CB.find = {
    open,
    search: () => search(),
    close: () => { if (appFn('closeBottom') && appState() && appState().bottomTab === 'find') window.closeBottom(); },
    results: () => F.matches.slice(),
    selected: () => F.sel,
    options: () => ({ ...F.opts }),
    folded: () => [...F.folded],
  };
})();
