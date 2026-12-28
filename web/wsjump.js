'use strict';
// wsjump.js (NAV): ⌘J, the workspace jumper (CB.wsJump). A Mod+J chord (CB.chords: it runs before
// an editor or a terminal sees the key) opens a sheet over whatever shows, while Settings keeps the
// switcher on (ws.switcher). The words typed narrow every workspace of the inventory, the matches
// marked. Two views (D36), the pick kept (jump.view), ⌘G or the toggle switching them:
//   List: the rail's groups in its order (then Parked, Hidden, and the asks of no workspace, which
//     open on the Board), each row with its state chip, and the large preview of the selected one
//     beside (CB.jumpPreview). → steps into the preview's changed files and PRs, ↑↓ move there, ⏎
//     opens the workspace on that exact one, ← steps back.
//   Grid: a column per state, named as everywhere (Needs you, Stopped while any is, Working, Idle,
//     Parked: steputil's one bucketing); the arrows move, ⇥ goes
//     to the next column, and a strip under it says the selected one's lane and chip.
// ⏎ opens the selected workspace where you are needed (CB.direct), ⌘⏎ opens it beside, ⌥⏎ runs its
// primary without switching (offered only where there is one); ⌘⇧F searches the code of the current
// workspace, whose matching files "Also found" counts (GET /api/findinfiles). Esc steps out of the
// preview, clears the words, then closes. The sheet keeps one size whatever matches and whichever
// view shows; its head is the search field ⌘K has (palette.css's .pal-head).
(() => {
  const CB = window.CB;
  const J = wsjumputil;
  const U = shellutil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const FIND_DELAY = 250, LOAD_DELAY = 120;
  const VIEW = 'jump.view';

  let back = null, box = null, input = null, mainEl = null, listEl = null, prevEl = null, gridEl = null, capEl = null, countEl = null, alsoEl = null, footEl = null;
  let sel = '', flat = [], cols = [], news = [], drill = -1, findTimer = 0, findSeq = 0, loadTimer = 0, was = null;

  const isOpen = () => !!box && box.isConnected;
  const item = path => CB.inventory.get(path);
  const primaryOf = path => (CB.shell && CB.shell.primary ? CB.shell.primary.current(path) : null);
  const view = () => (CB.prefs && CB.prefs.get(VIEW, 'list') === 'grid' ? 'grid' : 'list');
  const P = () => CB.jumpPreview;
  const kbd = (...keys) => keys.map(k => `<kbd>${k}</kbd>`).join('');

  function build() {
    back = document.createElement('div');
    back.className = 'modal-back wsj-back';
    box = document.createElement('div');
    box.className = 'modal wsj';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Jump to a workspace');
    box.setAttribute('data-own-keys', '');
    box.innerHTML = `<div class="wsj-in pal-head">${CB.icon('search', 16)}<input class="wsj-q pal-q" type="text" spellcheck="false" autocomplete="off" aria-label="Workspaces matching" placeholder="Jump to a workspace">`
      + '<span class="wsj-n"></span><span class="wsj-views" role="group" aria-label="View">'
      + `<button data-wsj-view="list" aria-label="List with preview" title="List with preview (⌘G)">${CB.icon('list', 14)}</button>`
      + `<button data-wsj-view="grid" aria-label="Grid by state" title="Grid by state (⌘G)">${CB.icon('grid', 14)}</button></span></div>`
      + '<div class="wsj-main"><div class="wsj-left"><div class="wsj-list" role="listbox" aria-label="Workspaces"></div></div>'
      + '<div class="wsj-right"><div class="wsj-prev"></div></div>'
      + '<div class="wsj-grid" role="listbox" aria-label="Workspaces by state"></div></div>'
      + '<div class="wsj-cap"></div><div class="wsj-also hidden"></div><div class="wsj-foot"></div>';
    input = box.querySelector('.wsj-q');
    mainEl = box.querySelector('.wsj-main');
    listEl = box.querySelector('.wsj-list');
    prevEl = box.querySelector('.wsj-prev');
    gridEl = box.querySelector('.wsj-grid');
    capEl = box.querySelector('.wsj-cap');
    countEl = box.querySelector('.wsj-n');
    alsoEl = box.querySelector('.wsj-also');
    footEl = box.querySelector('.wsj-foot');
    input.addEventListener('input', () => { sel = ''; drill = -1; render(); findSoon(); });
    box.addEventListener('scroll', moreHint, true);
    box.addEventListener('keydown', onKey);
    back.addEventListener('mousedown', close);
    box.addEventListener('click', onClick);
    box.addEventListener('dblclick', e => { if (e.target.closest('.wsj-row')) openSel(); });
  }

  function onClick(e) {
    const v = e.target.closest('[data-wsj-view]');
    if (v) { setView(v.dataset.wsjView); return; }
    const entry = e.target.closest('.wsj-prev [data-jp-i]');
    if (entry) { drill = +entry.dataset.jpI; openSel(); return; }
    const sess = e.target.closest('.wsj-prev .ssr');
    if (sess) { const p = sel; if (selItem()) { close(); CB.crew.openSession(p, sess.dataset.sess); } return; }
    if (e.target.closest('.wsj-prev .sc, .wsj-cap .sc')) { chipSel(); return; }
    const row = e.target.closest('.wsj-row');
    if (row && row.classList.contains('wsj-new')) { sel = row.dataset.path; runNew(newSel()); return; }
    if (row) { sel = row.dataset.path; drill = -1; if (e.detail > 1 || e.target.closest('.wsj-key')) openSel(); else render(); input.focus(); return; }
    const b = e.target.closest('[data-wsj]');
    if (b && !b.disabled) ({ open: openSel, act: actSel, beside: besideSel, drill: () => stepIn(), undrill: () => stepOut(), view: () => setView(view() === 'grid' ? 'list' : 'grid'), clear })[b.dataset.wsj]();
    if (e.target.closest('.wsj-also')) searchCode();
  }

  const rowAttrs = (ref, tip) => `role="option" data-path="${esc(ref)}" aria-selected="${ref === sel}" title="${esc(tip)}"`;
  const avatar = (it, size) => U.avatarHTML(it, { size, badge: 0 });
  const ASK_AV = '<span class="av wsj-askav" data-st="you"><span class="av-ini">?</span></span>';

  const rowHTML = (it, q) => `<div class="wsj-row" ${rowAttrs(it.path, J.stepTip(J.stepOf(it)))}>${avatar(it, 24)}`
    + `<span class="wsj-key">${J.highlight(it.key || it.name, q)}</span><span class="wsj-title">${J.highlight(it.title, q)}</span>`
    + `<span class="wsj-chip">${P().rowChip(it)}</span></div>`;

  const askRowHTML = (a, q) => `<div class="wsj-row wsj-ask" ${rowAttrs(J.askRef(a), `Open on Board: reveals ${a.key || 'its ticket'} there`)}>${ASK_AV}`
    + `<span class="wsj-key">${J.highlight(a.key || 'Ask', q)}</span><span class="wsj-title">${J.highlight(a.title, q)}</span>`
    + '<span class="wsj-chip"><span class="wsj-board">On Board</span></span></div>';

  // a grid card says its key whole on the first line; its chip (the state word) and title share the second
  const tileHTML = (it, q) => `<div class="wsj-row wsj-tile" ${rowAttrs(it.path, J.stepTip(J.stepOf(it)))}>${avatar(it, 28)}`
    + `<div class="wsj-tcol"><div class="wsj-l1"><span class="wsj-key">${J.highlight(it.key || it.name, q)}</span></div>`
    + `<div class="wsj-l2"><span class="wsj-chip">${P().rowChip(it)}</span><span class="wsj-title">${J.highlight(it.title, q)}</span></div></div></div>`;

  const askTileHTML = (a, q) => `<div class="wsj-row wsj-tile wsj-ask" ${rowAttrs(J.askRef(a), `Open on Board: reveals ${a.key || 'its ticket'} there`)}>${ASK_AV}`
    + `<div class="wsj-tcol"><div class="wsj-l1"><span class="wsj-key">${J.highlight(a.key || 'Ask', q)}</span></div>`
    + `<div class="wsj-l2"><span class="wsj-chip"><span class="wsj-board">On Board</span></span><span class="wsj-title">${J.highlight(a.title, q)}</span></div></div></div>`;

  const looseAsks = () => CB.inventory.asks().filter(a => !a.workspace);
  const askOf = ref => looseAsks().find(a => J.askRef(a) === ref) || null;
  const selAsk = () => (sel.startsWith('ask:') ? askOf(sel) : null);
  const selItem = () => (sel && !sel.startsWith('ask:') ? item(sel) : null);
  const entries = () => (view() === 'list' && selItem() ? P().entries(sel) : []);

  function render() {
    if (!isOpen()) return;
    const q = input.value, grid = view() === 'grid', loose = looseAsks();
    box.dataset.view = grid ? 'grid' : 'list';
    for (const b of box.querySelectorAll('[data-wsj-view]')) b.setAttribute('aria-pressed', String(b.dataset.wsjView === box.dataset.view));
    const empty = J.emptyState(CB.inventory.all().filter(it => it && it.path && !it.archived).length, loose.length, q);
    box.toggleAttribute('data-none', empty.kind === 'none');
    if (empty.kind === 'none') { renderNone(empty, grid); return; }
    news = [];
    let r;
    if (grid) {
      r = J.columns(CB.inventory.all(), q, { loose });
      cols = r.cols;
      flat = r.flat;
      if (!flat.includes(sel)) sel = flat[0] || '';
      gridEl.innerHTML = cols.map(c => `<div class="wsj-col" data-col="${c.id}" data-tone="${c.tone}"${c.refs.includes(sel) ? ' data-cur' : ''}>`
        + `<div class="wsj-ch"><span class="wsj-cd"></span><b>${esc(c.name)}</b><span class="wsj-cn">${c.refs.length}</span></div>`
        + `<div class="wsj-tiles">${c.items.map(it => tileHTML(it, q)).join('')}${c.asks.map(a => askTileHTML(a, q)).join('')}${c.refs.length ? '' : `<div class="wsj-cnone">${q.trim() ? 'no match' : 'none'}</div>`}</div></div>`).join('');
      listEl.innerHTML = '';
    } else {
      r = J.results(CB.inventory.all(), q, { railGroups: CB.rail && CB.rail.groups ? CB.rail.groups() : null, loose });
      cols = [];
      flat = r.flat;
      if (!flat.includes(sel)) sel = flat[0] || '';
      listEl.innerHTML = r.sections.map(s => `<div class="wsj-sec" data-sec="${esc(s.id)}"><div class="wsj-shead"><span>${esc(s.name)}</span><span class="wsj-sn">${s.items.length + s.asks.length}</span></div>${s.items.map(it => rowHTML(it, q)).join('')}${s.asks.map(a => askRowHTML(a, q)).join('')}</div>`).join('')
        || '<div class="wsj-empty">No workspace matches</div>';
      gridEl.innerHTML = '';
    }
    countEl.textContent = J.countLine(r.n, r.total, q);
    const on = box.querySelector('.wsj-row[aria-selected="true"]');
    if (on) on.scrollIntoView({ block: 'nearest' });
    moreHint();
    renderPreview();
    loadSoon();
  }

  // renderNone is ⌘J with no workspace yet: the heading, then the New menu's rows as rows (the same
  // labels, sub texts and off reasons as the + menu; New terminal left out, there being no workspace
  // for it), the first one on selected; no preview, caption or count.
  function renderNone(empty, grid) {
    news = (CB.ws && CB.ws.newItems ? CB.ws.newItems() : []).filter(it => it !== 'sep' && it.label !== 'New terminal');
    flat = news.map((_, i) => 'new:' + i);
    cols = [];
    if (!flat.includes(sel)) sel = flat[news.findIndex(it => !it.disabled)] || '';
    const html = `<div class="wsj-empty wsj-nonehead">${esc(empty.title)}</div>` + news.map((it, i) => `<div class="wsj-row wsj-new" role="option" data-path="new:${i}" aria-selected="${sel === 'new:' + i}"${it.disabled ? ' aria-disabled="true"' : ''} title="${esc(it.disabled || it.title || '')}">`
      + `<span class="wsj-key">${esc(it.label)}</span><span class="wsj-title">${esc(it.disabled || it.sub || '')}</span></div>`).join('');
    listEl.innerHTML = grid ? '' : html;
    gridEl.innerHTML = grid ? `<div class="wsj-newgrid">${html}</div>` : '';
    countEl.textContent = '';
    prevEl.innerHTML = '';
    capEl.innerHTML = '';
    alsoEl.classList.add('hidden');
    mainEl.removeAttribute('data-drill');
    drill = -1;
    footEl.innerHTML = `<span class="wsj-fk">${kbd('↑', '↓')}move</span><button class="wsj-fk hot" data-wsj="open" tabindex="-1"${newSel() && !newSel().disabled ? '' : ' disabled'}>${kbd('↵')}Start</button>`
      + `<span class="wsj-fsp"></span><button class="wsj-fk" data-wsj="clear" tabindex="-1" title="Esc closes">${kbd('Esc')}close</button>`;
    const on = box.querySelector('.wsj-row[aria-selected="true"]');
    if (on) on.scrollIntoView({ block: 'nearest' });
  }
  const newSel = () => (sel.startsWith('new:') ? news[+sel.slice(4)] || null : null);

  // runNew starts the New row picked: its action, or its submenu as a menu where the row was
  function runNew(it) {
    if (!it || it.disabled) return;
    const row = box.querySelector('.wsj-row[aria-selected="true"]');
    if (it.submenu && typeof showMenu === 'function' && row) {
      showMenu(row, it.submenu.map(x => (x.disabled ? { label: x.label, disabled: true, action: () => true } : { label: x.label, title: x.title || x.hint || '', action: () => { if (x.run) x.run(); } })));
      close();
      return;
    }
    close();
    if (it.action) it.action();
  }

  // moreHint marks a list or column with rows below its edge, so the edge fades (nav.css) and no
  // half-cut row ends it without a hint.
  function moreHint() {
    for (const el of box.querySelectorAll('.wsj-list, .wsj-tiles')) el.toggleAttribute('data-more', el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  }

  function askPreviewHTML(a) {
    return `<div class="wsj-askprev"><b>${esc(a.key || 'Ask')}</b><div>${esc(a.title)}</div>${a.detail ? `<div class="wsj-askdetail">${esc(a.detail)}</div>` : ''}`
      + '<div class="wsj-askdetail">Not in a workspace: ⏎ opens it on the Board.</div></div>';
  }

  function renderPreview() {
    const ask = selAsk(), it = selItem(), grid = view() === 'grid';
    const es = entries();
    if (drill >= es.length) drill = es.length - 1;
    if (grid) {
      prevEl.innerHTML = '';
      capEl.innerHTML = it ? P().caption(it) : ask ? `<b class="jp-key">${esc(ask.key || 'Ask')}</b><span class="jp-title">${esc(ask.title)}</span><span class="jp-sp"></span><span class="wsj-board">Not in a workspace: ⏎ opens it on the Board</span>`
        : `<span class="jp-title">${esc(J.NO_MATCH)}</span>`;
    } else {
      capEl.innerHTML = '';
      prevEl.innerHTML = it ? P().html(it, { drill }) : ask ? askPreviewHTML(ask) : `<div class="wsj-none">${esc(J.NO_MATCH)}</div>`;
      const on = prevEl.querySelector('[data-jp-i][aria-selected="true"]');
      if (on) on.scrollIntoView({ block: 'nearest' });
    }
    mainEl.toggleAttribute('data-drill', drill >= 0);
    renderFoot(it, ask, es);
  }

  function renderFoot(it, ask, es) {
    const grid = view() === 'grid', t = it && J.actTarget(it, primaryOf), words = !!input.value;
    const quit = `<button class="wsj-fk" data-wsj="clear" tabindex="-1" title="Esc ${drill >= 0 ? 'steps back to the list' : words ? 'clears the words' : 'closes'}">${kbd('Esc')}${drill >= 0 ? 'back' : words ? 'clear' : 'close'}</button>`;
    if (drill >= 0) {
      const e = es[drill], what = e.kind === 'file' ? `Open ${e.name}` : `Open ${e.ref} in PRs`;
      footEl.innerHTML = `<span class="wsj-fk">${kbd('↑', '↓')}items</span><button class="wsj-fk hot" data-wsj="open" tabindex="-1" title="Opens ${esc(it.key || it.name)} on it">${kbd('↵')}${esc(what)}</button>`
        + `<button class="wsj-fk" data-wsj="undrill" tabindex="-1">${kbd('←')}back to the list</button><span class="wsj-fsp"></span>${quit}`;
      return;
    }
    footEl.innerHTML = `<span class="wsj-fk">${grid ? kbd('↑', '↓', '←', '→') : kbd('↑', '↓')}move</span>`
      + (grid ? `<span class="wsj-fk">${kbd('⇥')}next column</span>` : '')
      + `<button class="wsj-fk hot" data-wsj="open" tabindex="-1" title="${ask ? 'Opens it on the Board' : 'Switches to it, where you are needed'}"${it || ask ? '' : ' disabled'}>${kbd('↵')}${ask ? 'Open on Board' : 'Open'}</button>`
      // each key keeps its place in the foot, off with why where it has nothing to do (w127b)
      + (t ? `<button class="wsj-fk" data-wsj="act" tabindex="-1" title="${esc(`${t.consequence || t.label}, without switching`)}">${kbd('⌥', '↵')}${esc(t.label)}</button>`
        : it ? `<button class="wsj-fk" data-wsj="act" tabindex="-1" disabled title="Nothing to run for it from here: open it">${kbd('⌥', '↵')}Run it</button>` : '')
      + besideKey(it)
      + (!grid && it ? `<button class="wsj-fk" data-wsj="drill" tabindex="-1"${es.length ? ' title="Steps into its changed files and PRs"' : ' disabled title="No changed files or PRs to step into"'}>${kbd('→')}into the preview</button>` : '')
      + `<span class="wsj-fsp"></span><button class="wsj-fk" data-wsj="view" tabindex="-1" title="Switches the view; the pick is kept">${kbd('⌘', 'G')}${grid ? 'list' : 'grid'}</button>${quit}`;
  }

  // loadSoon reads what the preview of the selected workspace lacks, once the selection rests.
  function loadSoon() {
    clearTimeout(loadTimer);
    const p = sel;
    if (!selItem() || view() !== 'list') return;
    loadTimer = setTimeout(async () => {
      const changed = await P().load(p);
      if (changed && isOpen() && sel === p) renderPreview();
    }, LOAD_DELAY);
  }

  function findSoon() {
    clearTimeout(findTimer);
    alsoEl.classList.add('hidden');
    const q = input.value.trim(), cur = CB.ws && CB.ws.current() && item(CB.ws.current());
    if (q.length < 2 || !cur || !cur.pid) return;
    const seq = ++findSeq;
    findTimer = setTimeout(async () => {
      let n = 0;
      try {
        const r = await fetch(`/api/findinfiles?project=${encodeURIComponent(cur.pid)}&q=${encodeURIComponent(q)}`);
        if (r.ok) n = J.fileCount(await r.json());
      } catch { n = 0; }
      if (seq !== findSeq || !isOpen()) return;
      const line = J.alsoFound(n, q, cur.key || cur.name);
      alsoEl.innerHTML = line ? `<span class="wsj-alsoh">Also found</span><span class="wsj-also-line" role="button" tabindex="-1" title="Search the code of ${esc(cur.key || cur.name)} (⌘⇧F)">${esc(line)}</span>` : '';
      alsoEl.classList.toggle('hidden', !line);
    }, FIND_DELAY);
  }

  function searchCode() {
    const q = input.value.trim();
    close();
    if (CB.find && typeof CB.find.open === 'function') CB.find.open({ query: q });
  }

  function setView(v) {
    const changed = (v === 'grid' ? 'grid' : 'list') !== view();
    if (CB.prefs) CB.prefs.set(VIEW, v === 'grid' ? 'grid' : 'list');
    drill = -1;
    render();
    if (changed) fade();
    input.focus();
  }

  // fade cross-fades the body into the view just drawn (nav.css, off under reduced motion).
  function fade() {
    mainEl.removeAttribute('data-fade');
    void mainEl.offsetWidth;
    mainEl.setAttribute('data-fade', '');
    mainEl.addEventListener('animationend', () => mainEl.removeAttribute('data-fade'), { once: true });
  }

  function move(d) {
    const i = J.step(flat.indexOf(sel), d, flat.length);
    if (i >= 0) { sel = flat[i]; render(); }
  }
  function moveGrid(dir) {
    const to = J.gridMove(cols, sel, dir);
    if (to) { sel = to; render(); }
  }
  function moveDrill(d) { drill = J.drillStep(drill, d, entries().length); renderPreview(); }
  function stepIn() { if (!entries().length) return false; drill = 0; renderPreview(); return true; }
  function stepOut() { drill = -1; renderPreview(); input.focus(); }

  function openSel() {
    const p = sel, ask = selAsk(), entry = drill >= 0 ? entries()[drill] : null;
    if (!p) return;
    if (p.startsWith('new:')) { runNew(newSel()); return; }
    close();
    if (entry) { P().land(p, entry); return; }
    if (ask && ask.workspace && CB.direct) { CB.direct.toAsk(ask); return; }
    if (ask) { if (ask.act && typeof ask.act.run === 'function') ask.act.run(); else if (CB.shell && CB.shell.tabs) CB.shell.tabs.show('home', 'jump'); return; }
    if (CB.direct) CB.direct.toNeed(p); else CB.inventory.activate(p);
  }
  function chipSel() {
    const p = sel;
    if (!selItem()) return;
    close();
    if (CB.crew && CB.crew.goChip) CB.crew.goChip(p); else if (CB.direct) CB.direct.toNeed(p);
  }
  // canBeside tells a workspace has a live agent terminal to show beside (railpreview.js): ⌘⏎ and
  // its footer key are there only then.
  const canBeside = path => !!CB.railPreview && (typeof CB.railPreview.canBeside === 'function' ? CB.railPreview.canBeside(path) : true);
  // besideKey is the foot's ⌘↵ Open beside: off with why for a workspace with no live agent terminal,
  // or the one on screen; out where nothing can show beside (railpreview.js besideOff)
  function besideKey(it) {
    if (!it) return '';
    const off = CB.railPreview && typeof CB.railPreview.besideOff === 'function' ? CB.railPreview.besideOff(it.path) : '';
    if (off === null) return '';
    const why = canBeside(it.path) ? '' : off || 'No live agent terminal to show beside';
    return `<button class="wsj-fk" data-wsj="beside" tabindex="-1"${why ? ` disabled title="${esc(why)}"` : ' title="Show its asks and agent in the bottom pane, staying where you are"'}>${kbd('⌘', '↵')}Open beside</button>`;
  }
  function besideSel() { const p = sel; if (!selItem() || !canBeside(p)) return; close(); CB.railPreview.openBeside(p); }
  function clear() {
    if (drill >= 0) { stepOut(); return; }
    if (!input.value) { close(); return; }
    input.value = ''; sel = ''; render(); findSoon(); input.focus();
  }
  function actSel() {
    const it = selItem(), t = it && J.actTarget(it, primaryOf);
    if (!t) return;
    close();
    t.run();
  }

  const caretAtEnd = () => input.selectionEnd === input.value.length;
  const ARROWS = { ArrowDown: 'down', ArrowUp: 'up', ArrowLeft: 'left', ArrowRight: 'right' };

  function onKey(e) {
    const mod = e.metaKey || e.ctrlKey, grid = view() === 'grid' && !news.length, dir = ARROWS[e.key];
    if (dir && grid) { e.preventDefault(); moveGrid(dir); return; }
    if (dir === 'down' || dir === 'up') { e.preventDefault(); if (drill >= 0) moveDrill(dir === 'down' ? 1 : -1); else move(dir === 'down' ? 1 : -1); return; }
    if (dir === 'right' && drill < 0 && caretAtEnd() && !mod && !e.altKey && !e.shiftKey) { if (stepIn()) e.preventDefault(); return; }
    if (dir && drill >= 0) { e.preventDefault(); if (dir === 'left') stepOut(); return; }
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (e.altKey) actSel(); else if (mod) besideSel(); else openSel();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      clear();
      return;
    }
    if (mod && e.shiftKey && e.code === 'KeyF') { e.preventDefault(); searchCode(); return; }
    if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyG') { e.preventDefault(); e.stopPropagation(); setView(grid ? 'list' : 'grid'); return; }
    if (e.key === 'Tab') { e.preventDefault(); if (grid) moveGrid(e.shiftKey ? 'left' : 'right'); input.focus(); }
  }

  function open(q = '') {
    if (!CB.inventory) return;
    if (!box) build();
    if (!isOpen()) {
      was = document.activeElement;
      document.body.appendChild(back);
      document.body.appendChild(box);
      // the sheet fades in and settles 6px, its scrim fades (motion.js; none under reduced motion)
      if (CB.motion) { CB.motion.enter(back, { grow: false, dy: 0 }); CB.motion.enter(box, { grow: false, dy: -6 }); }
    }
    input.value = q;
    drill = -1;
    sel = CB.ws && CB.ws.current() ? CB.ws.current() : '';
    render();
    findSoon();
    input.focus();
    input.select();
  }

  function close() {
    if (!isOpen()) return;
    clearTimeout(findTimer);
    clearTimeout(loadTimer);
    findSeq++;
    // a still copy fades out where the sheet was; the sheet itself goes now, so the jump never waits
    if (CB.motion) { CB.motion.dismiss(back); CB.motion.dismiss(box); }
    back.remove();
    box.remove();
    if (was && was.isConnected && typeof was.focus === 'function') was.focus({ preventScroll: true });
    was = null;
  }

  const enabled = () => !CB.prefs || CB.prefs.get('ws.switcher', true) !== false;

  CB.chords.push({
    match: e => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyJ' && enabled() && (isOpen() || !document.querySelector('.modal')),
    run: () => (isOpen() ? close() : open()),
  });
  CB.help.push(['Mod+J', 'Jump to any workspace: type to narrow, ⏎ open, ⌘⏎ open beside, ⌥⏎ act on it, → into its files and PRs, ⌘G list or grid']);
  CB.on('inventory', () => { if (isOpen()) render(); });

  CB.wsJump = { open, close, isOpen, selected: () => sel, results: () => [...flat], view, setView: v => { if (isOpen()) setView(v); else if (CB.prefs) CB.prefs.set(VIEW, v === 'grid' ? 'grid' : 'list'); }, drilled: () => drill };
})();
