'use strict';
// groups.js: editor groups. The editor area splits into groups (Split Right, Split Down, sashes
// between them). Each group has a tab strip and one Monaco editor that shows its file tabs (the
// shared CB.files models, a view state per group and file), plus the review (diff) tabs that
// CB.review.mount renders. It owns the tab context menu, dragging tabs between groups, Alt+W, the
// layout saved per project (store key layout.<pid>) and the offer of the drafts no tab shows.
// CB.open, which every Monaco jump goes through, lands here. Classic script: it loads after app.js,
// editor.js and grouputil.js.
(() => {
  const gu = window.grouputil;
  const CB = window.CB;
  const MIN_PX = 120;     // a sash never makes a group narrower or lower than this
  const CLOSED_MAX = 30;  // closed tabs Reopen Closed Tab can bring back
  const PERSIST_MS = 400; // caret and scroll changes are saved once they pause this long
  const TAB_PEEK = 28;    // px of the tab before or after the active one left showing where the strip is cut
  const DRAG_PX = 5;      // a pressed tab moves this far before it is dragged rather than clicked

  // EMPTY_HTML is what an empty editor area lists: the palette's keys, each opening it on its scope,
  // then the editor's own
  const EMPTY_MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const EMPTY_KEYS = [['Search and do anything', 'Mod+K', 'Double Shift'], ['Go to file', 'Ctrl+P'], ['Go to symbol', 'Mod+Shift+N'], ['Recent files', 'Ctrl+E'], ['Run a command', 'Mod+Shift+P'],
    ['Go to declaration', 'Mod+Click'], ['Show usages', 'Ctrl+G']];
  const EMPTY_HTML = '<div class="eg-empty-inner">' + EMPTY_KEYS
    .map(([a, ...keys]) => `<div><span>${a}</span><span>${keys.map(k => `<kbd>${wbutil.keyLabel(k, EMPTY_MAC)}</kbd>`).join(' / ')}</span></div>`).join('') + '</div>';
  const DIFF_ICON = '<svg class="ic" viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="5.5" height="11" rx="1" fill="none" stroke="currentColor" stroke-width="1"/><rect x="9" y="2.5" width="5.5" height="11" rx="1" fill="none" stroke="currentColor" stroke-width="1"/><path d="M3 6h2.5M10.5 6h2.5M10.5 8.5h2.5M3 11h2.5" stroke="currentColor" stroke-width="1.1"/></svg>';
  const LOCK_ICON = '<span class="eg-tab-lock"><svg viewBox="0 0 16 16" width="11" height="11"><rect x="3.5" y="7" width="9" height="7" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.2"/></svg></span>';

  // ---------------------------------------------------------------- small helpers

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fileName = p => p.slice(p.lastIndexOf('/') + 1);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('cb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { if (v == null) localStorage.removeItem('cb.' + k); else localStorage.setItem('cb.' + k, JSON.stringify(v)); } catch { /* private mode or full */ } },
  };
  const notify = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.warn(msg));
  // failed says something did not work: a CB.notify.fail, which stays until acted on (id keeps one)
  const failed = (msg, o = {}) => (window.CB && CB.notify && CB.notify.fail ? CB.notify.fail({ text: msg, ...o }) : console.warn(msg));
  const appState = () => (typeof S !== 'undefined' && S) || null;
  const call = (fn, ...args) => { try { return fn(...args); } catch (err) { console.error(err); return undefined; } };
  const reviewReady = () => !!(CB.review && typeof CB.review.mount === 'function');
  // focusWanted reads open()'s focus option: true, false, or 'soft' (unless a terminal has the keys)
  const focusWanted = f => (f === 'soft' ? !(document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-own-keys]')) : f !== false);

  // getJSON calls the API (app.js's api() is not shared): 401 goes to the login page.
  async function getJSON(path, params) {
    const res = await fetch('/api/' + path + '?' + new URLSearchParams(params));
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    if (!res.ok) { let msg = text.trim(); try { msg = JSON.parse(text).error || msg; } catch { /* plain text */ } throw new Error(msg || res.statusText); }
    return JSON.parse(text);
  }

  async function copyText(text, what) {
    const had = document.activeElement;
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      // the Clipboard API needs a secure context: plain http on another host falls back to execCommand
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;left:-9999px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      if (had && had.focus) had.focus({ preventScroll: true });
    }
    notify(ok ? `Copied ${what}` : `Cannot copy to the clipboard: ${text}`, ok ? 2600 : 8000);
    return ok;
  }

  // ---------------------------------------------------------------- state

  // A group is {id, el, strip, banner, stack, host, divider, empty, editor, tabs: [tab], active:
  // tab|null, mru: [key], seq, asideOver, asideWatch (watchAside)}; a tab is {key, path, kind:
  // 'file'|'review', pinned, preview, view, caret, release, file, rv, rvHost, rvReady, aside}. The
  // editor shows the active file tab's model; each review tab has its own host in the stack, and a
  // tab its aside, hidden while another tab shows.
  // notice is a banner the first group shows (the offer of drafts left behind); offered holds the
  // projects that offer was made for.
  const P = { ready: false, pid: null, root: null, groups: new Map(), active: null, gen: 0, restoring: false, rootEl: null, emitted: null, notice: null, offered: new Set() };
  const closed = [];            // {path, kind, view, caret, group}, for Reopen Closed Tab; the latest last
  const errorCounts = new Map(); // path -> gopls errors, which turn the tab's name red

  const activeGroup = () => P.groups.get(P.active) || P.groups.values().next().value || null;
  const tabOf = (g, key) => g.tabs.find(t => t.key === key) || null;
  const alive = (g, t) => P.groups.get(g.id) === g && g.tabs.includes(t);
  const groupOfTab = t => [...P.groups.values()].find(g => g.tabs.includes(t)) || null;
  const allTabs = () => [...P.groups.values()].flatMap(g => g.tabs);
  const fileOf = t => { const f = CB.files.peek(t.path); return f && !f.model.isDisposed() ? f : null; };
  const isDirty = t => { const f = CB.files.peek(t.path); return !!(f && f.dirty()); };
  const ordered = () => (P.root ? gu.leaves(P.root).map(id => P.groups.get(id)).filter(Boolean) : []);
  const opposite = g => P.groups.get(['right', 'left', 'down', 'up'].map(d => gu.neighbour(P.root, g.id, d)).find(Boolean)) || null;

  // nextId is the lowest free group id, so ids stay small however often groups come and go.
  function nextId() {
    let i = 1;
    while (P.groups.has('g' + i)) i++;
    return 'g' + i;
  }

  function makeTab(path, kind, init = {}) {
    return { key: gu.tabKey(path, kind), path, kind, pinned: !!init.pinned, preview: !!init.preview && !init.pinned, view: init.view || null, caret: init.caret || null,
      release: null, file: null, rv: null, rvHost: null, rvReady: null, aside: null, disposed: false };
  }

  // groupOfEditor finds the group of an editor: its own, or the one whose DOM holds it (a peek
  // view's editor, a side of a review tab's diff editor).
  function groupOfEditor(ed) {
    if (!ed) return null;
    for (const g of P.groups.values()) if (g.editor === ed) return g;
    const node = typeof ed.getDomNode === 'function' && ed.getDomNode();
    if (node) for (const g of P.groups.values()) if (g.el.contains(node)) return g;
    return null;
  }

  function groupOfAny(x) {
    if (!x) return null;
    if (typeof x === 'string') return P.groups.get(x) || null;
    if (typeof x.getModel === 'function') return groupOfEditor(x);
    if (x.nodeType === 1) { const el = x.closest('.eg'); return el ? P.groups.get(el.dataset.g) || null : null; }
    return null;
  }

  // activeEditorOf is the code editor showing the group's visible tab: the group's editor for a
  // file, the modified (file) side of a review tab's diff editor.
  function activeEditorOf(g) {
    const t = g && g.active;
    if (!t) return null;
    if (t.kind === 'file') return g.editor.getModel() ? g.editor : null;
    const v = t.rv;
    let ed = null;
    if (v) for (const name of ['editor', 'getEditor', 'modifiedEditor', 'getModifiedEditor']) {
      const x = typeof v[name] === 'function' ? call(() => v[name]()) : v[name];
      if (x && typeof x.getPosition === 'function') { ed = x; break; }
    }
    if (ed || !t.rvHost || !window.monaco) return ed;
    const f = CB.files.peek(t.path);
    return (f && monaco.editor.getEditors().find(e => { const n = e.getDomNode(); return n && t.rvHost.contains(n) && e.getModel() === f.model; })) || null;
  }

  // ---------------------------------------------------------------- groups and layout

  function rootEl() {
    if (P.rootEl && P.rootEl.isConnected) return P.rootEl;
    let el = document.getElementById('egRoot');
    if (!el) {
      el = document.createElement('div');
      el.id = 'egRoot';
      (document.getElementById('editorWrap') || document.body).prepend(el);
    }
    return (P.rootEl = el);
  }

  const SPARE_MAX = 4;
  const spare = []; // groups a switch took down, kept for newGroup (park)

  function newGroup(id) {
    if (!id || P.groups.has(id)) id = nextId();
    const kept = spare.pop();
    if (kept) {
      kept.id = id;
      kept.el.dataset.g = id;
      P.groups.set(id, kept);
      if (kept.sized) kept.sized.observe(kept.strip);
      call(() => CB.editor.renew(kept.editor));
      return kept;
    }
    const el = document.createElement('div');
    el.className = 'eg';
    el.dataset.g = id;
    el.innerHTML = `<div class="eg-bar"><div class="eg-tabs"></div><div class="eg-tools"></div></div><div class="eg-body"><div class="eg-banner"></div><div class="eg-stack"><div class="eg-host"></div><div class="eg-aside-div"></div><div class="eg-bin hidden" tabindex="0"></div><div class="eg-empty">${EMPTY_HTML}</div></div></div>`;
    const q = s => el.querySelector(s);
    const g = { id, el, strip: q('.eg-tabs'), tools: q('.eg-tools'), banner: q('.eg-banner'), stack: q('.eg-stack'), host: q('.eg-host'), divider: q('.eg-aside-div'), empty: q('.eg-empty'), bin: q('.eg-bin'), editor: null, tabs: [], active: null, mru: [], seq: 0,
      asideOver: null, asideWatch: null };
    P.groups.set(id, g);
    g.editor = CB.editor.create(g.host);
    wireGroup(g);
    return g;
  }

  function wireGroup(g) {
    const ed = g.editor;
    ed.onDidFocusEditorWidget(() => setActive(g));
    ed.onDidChangeCursorPosition(() => {
      if (P.active === g.id && g.active && g.active.kind === 'file') emitCaret(g);
      schedulePersist();
    });
    ed.onDidScrollChange(e => { if (e.scrollTopChanged || e.scrollLeftChanged) schedulePersist(); });
    g.el.addEventListener('mousedown', () => setActive(g), true);
    g.el.addEventListener('focusin', () => setActive(g));
    g.strip.addEventListener('mousedown', e => onStripDown(g, e));
    g.strip.addEventListener('click', e => onStripClick(g, e));
    g.strip.addEventListener('dblclick', e => { const t = tabAt(g, e.target); if (t && !e.target.closest('.eg-tab-x')) keep(t); });
    g.strip.addEventListener('contextmenu', e => { const t = tabAt(g, e.target); if (!t) return; e.preventDefault(); tabMenu(g, t, e.clientX, e.clientY); });
    g.strip.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
    g.strip.addEventListener('mousedown', e => { if (e.target.closest('.eg-more')) { e.preventDefault(); e.stopPropagation(); } }, true);
    g.strip.addEventListener('click', e => { const b = e.target.closest('.eg-more'); if (b) { e.stopPropagation(); moreMenu(g, b); } }, true);
    g.strip.addEventListener('scroll', () => markCut(g), { passive: true });
    if (typeof ResizeObserver === 'function') { g.sized = new ResizeObserver(() => { if (P.groups.get(g.id) === g) fitTabs(g); }); g.sized.observe(g.strip); }
    g.bin.addEventListener('click', e => onBinClick(g, e));
    g.bin.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === g.bin && g.bin.querySelector('.eg-img')) { e.preventDefault(); zoomImage(g); } });
    g.strip.addEventListener('wheel', e => { if (e.deltaY && !e.deltaX) { g.strip.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    g.divider.addEventListener('mousedown', e => dragAside(g, e));
  }

  // fresh leaves one empty group: the start, and what reset and a failed restore come back to.
  function fresh() {
    const g = newGroup('g1');
    P.root = gu.leaf(g.id);
    P.active = g.id;
    renderLayout();
    clearGroup(g);
    return g;
  }

  function teardown() {
    for (const g of P.groups.values()) {
      for (const t of g.tabs) disposeTab(t);
      g.tabs = [];
      watchAside(g, null);
      if (g.sized) g.sized.disconnect();
      g.el.remove();
      if (!park(g)) call(() => g.editor.dispose());
    }
    P.groups.clear();
    P.root = null; P.active = null; P.emitted = null; P.notice = null;
  }

  // A switch keeps its groups' editors (perf r34): teardown parks each group it takes down, out of the
  // page and emptied, and newGroup takes a parked one before it makes one. Monaco rebuilds all its
  // keybindings as an editor's actions come and go, so disposing the editors and making new ones was
  // most of a switch's script. Past SPARE_MAX parked (spare), a group's editor is disposed as before.
  function park(g) {
    if (spare.length >= SPARE_MAX || typeof CB.editor.renew !== 'function' || !call(() => CB.editor.renew(g.editor))) return false;
    g.active = null;
    g.mru = [];
    g.el.classList.remove('active', 'eg-drop');
    loadBar(g, false, { now: true });
    g.el.style.flex = '';
    g.strip.textContent = '';
    g.strip.scrollLeft = 0;
    g.banner.replaceChildren();
    renderBinary(g, null);
    Object.assign(g.host.style, { display: '', right: '0', visibility: '', zIndex: '' });
    g.host.inert = false;
    g.divider.style.display = 'none';
    updateEmpty(g);
    spare.push(g);
    return true;
  }

  // renderLayout builds the split boxes from P.root and puts each group's element into its box.
  // Moving an element keeps its Monaco editor alive; layout() takes the new size at once.
  function renderLayout() {
    const build = (n, path) => {
      if (gu.isLeaf(n)) return P.groups.get(n.g).el;
      const box = document.createElement('div');
      box.className = 'eg-split eg-' + n.d;
      n.k.forEach((c, i) => {
        if (i) box.appendChild(sash(box, path, i, n.d));
        const el = build(c, [...path, i]);
        el.style.flex = `${n.s[i]} 1 0px`;
        box.appendChild(el);
      });
      return box;
    };
    const top = build(P.root, []);
    top.style.flex = '1 1 0px';
    rootEl().replaceChildren(top);
    for (const g of P.groups.values()) g.el.classList.toggle('active', g.id === P.active);
    layoutAll();
  }

  function layoutAll() {
    for (const g of P.groups.values()) {
      call(() => g.editor.layout());
      if (g.active && g.active.kind === 'review') callRv(g.active, 'layout');
    }
  }

  // sash is the handle between children i-1 and i of a split: dragging it trades their sizes (each
  // keeps MIN_PX), double-clicking it shares the split evenly.
  function sash(box, path, i, d) {
    const s = document.createElement('div');
    s.className = 'eg-sash';
    const kids = () => [...box.children].filter(c => !c.classList.contains('eg-sash'));
    s.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const els = kids(), root0 = P.root;
      const px0 = els.map(el => { const r = el.getBoundingClientRect(); return d === 'h' ? r.width : r.height; });
      const at0 = d === 'h' ? e.clientX : e.clientY;
      document.body.classList.add(d === 'h' ? 'eg-resizing-h' : 'eg-resizing-v');
      const move = ev => {
        if (P.root !== root0 && !sameShape(P.root, root0)) return;
        const px = gu.sashMove(px0, i, (d === 'h' ? ev.clientX : ev.clientY) - at0, MIN_PX);
        P.root = gu.resize(P.root, path, px);
        const n = path.reduce((m, j) => m.k[j], P.root);
        els.forEach((el, j) => { el.style.flex = `${n.s[j]} 1 0px`; });
      };
      const up = () => {
        removeEventListener('mousemove', move, true);
        removeEventListener('mouseup', up, true);
        document.body.classList.remove('eg-resizing-h', 'eg-resizing-v');
        schedulePersist();
      };
      addEventListener('mousemove', move, true);
      addEventListener('mouseup', up, true);
    });
    s.addEventListener('dblclick', () => {
      P.root = gu.resize(P.root, path, kids().map(() => 1));
      renderLayout();
      schedulePersist();
    });
    return s;
  }
  const sameShape = (a, b) => JSON.stringify(gu.leaves(a)) === JSON.stringify(gu.leaves(b));

  // splitEmpty adds an empty group beside g ('h': right of it, 'v': below it). When halving g would
  // leave less than MIN_PX, the split it joins is shared evenly instead. It returns the group, or
  // why there is none ('limit': eight groups or nested too deep, 'room'), and then makes none.
  function splitEmpty(g, d) {
    const id = nextId();
    let tree = gu.split(P.root, g.id, d, id);
    if (gu.leaves(tree).length === gu.leaves(P.root).length) return 'limit';
    const along = el => { const r = el.getBoundingClientRect(); return d === 'h' ? r.width : r.height; };
    const size = along(g.el); // 0 while the editor area is hidden: nothing to measure then
    if (size > 0 && size / 2 < MIN_PX) {
      const box = g.el.parentElement, joins = !!box && box.classList.contains('eg-split') && box.classList.contains('eg-' + d);
      const n = joins ? [...box.children].filter(c => !c.classList.contains('eg-sash')).length + 1 : 2;
      if ((joins ? along(box) : along(g.el)) / n < MIN_PX) return 'room';
      const path = gu.pathTo(tree, id).slice(0, -1);
      tree = gu.resize(tree, path, Array(n).fill(1));
    }
    const ng = newGroup(id);
    P.root = tree;
    renderLayout();
    clearGroup(ng);
    emitGroups();
    return ng;
  }

  // removeGroup takes a group out (its tabs close without asking: callers moved or confirmed them);
  // the group beside it gets its space and, when g had it, the focus.
  function removeGroup(g) {
    if (P.groups.get(g.id) !== g || P.groups.size < 2) return;
    const hadFocus = g.el.contains(document.activeElement);
    const fallback = ['left', 'up', 'right', 'down'].map(d => gu.neighbour(P.root, g.id, d)).find(Boolean);
    P.root = gu.remove(P.root, g.id);
    for (const t of g.tabs) disposeTab(t);
    g.tabs = [];
    watchAside(g, null);
    if (g.sized) g.sized.disconnect();
    call(() => g.editor.dispose());
    g.el.remove();
    P.groups.delete(g.id);
    renderLayout();
    if (P.notice) for (const x of P.groups.values()) renderBanner(x); // the first group may be another now
    const next = P.groups.get(fallback) || P.groups.values().next().value;
    if (P.active === g.id) { P.active = null; setActive(next); }
    if (hadFocus) focusGroup(next);
    emitGroups();
    emitActive();
    schedulePersist();
  }

  // setActive makes g the group navigation opens in. quiet leaves cb:active to the caller, which
  // emits it once the tab's file is shown.
  function setActive(g, quiet = false) {
    if (!g || P.groups.get(g.id) !== g || P.active === g.id) return;
    P.active = g.id;
    for (const x of P.groups.values()) x.el.classList.toggle('active', x === g);
    emitGroups();
    if (!quiet) emitActive();
    schedulePersist();
  }

  // focusGroup gives the keyboard to the group's visible tab: the aside covering it (a Markdown
  // preview shown alone), else its editor, or a review tab's diff.
  function focusGroup(g) {
    if (!g) return;
    const t = g.active, a = t && t.aside && t.aside.mode === 'only' ? t.aside : null;
    const pane = a && (a.el.matches('[tabindex]') ? a.el : a.el.querySelector('[tabindex]'));
    if (pane) pane.focus({ preventScroll: true });
    else if (t && t.kind === 'review') callRv(t, 'focus');
    else g.editor.focus();
  }

  // focus moves to a group: an id, 'next'/'prev' in layout order, or the neighbour on a side.
  function focus(target) {
    let g = null;
    if (!target) g = activeGroup();
    else if (P.groups.has(target)) g = P.groups.get(target);
    else if (target === 'next' || target === 'prev') {
      const ids = gu.leaves(P.root || gu.leaf(''));
      const i = ids.indexOf(P.active);
      g = P.groups.get(ids[(i + (target === 'next' ? 1 : -1) + ids.length) % ids.length]);
    } else if (['left', 'right', 'up', 'down'].includes(target) && P.root) g = P.groups.get(gu.neighbour(P.root, P.active, target));
    if (!g) return false;
    setActive(g);
    focusGroup(g);
    return true;
  }

  // ---------------------------------------------------------------- tab strips

  const tabAt = (g, el) => { const n = el && el.closest && el.closest('.eg-tab'); return n ? tabOf(g, n.dataset.k) : null; };

  function changeCls(path) {
    if (typeof changeClass === 'function') return call(changeClass, path) || '';
    const s = appState(), c = s && s.chgByPath && s.chgByPath.get(path);
    return c ? 'chg-' + c.status : '';
  }

  // renderTabs draws a group's tab strip. The tabs shrink to a minimum before the strip scrolls
  // (groups.css); only when they overflow at that minimum does it scroll, the active tab kept whole
  // in view, with "N ▾" pinned at its right end listing every tab and a fade at each cut edge.
  function renderTabs(g) {
    if (P.groups.get(g.id) !== g) return;
    const names = gu.labels(g.tabs.map(t => t.path));
    g.strip.innerHTML = g.tabs.map(t => tabHTML(g, t, names.get(t.path))).join('');
    fitTabs(g);
  }

  function fitTabs(g) {
    const over = g.strip.scrollWidth > g.strip.clientWidth + 1;
    let more = g.strip.querySelector('.eg-more');
    if (over && !more) {
      g.strip.insertAdjacentHTML('beforeend', `<button type="button" class="eg-more" tabindex="-1" title="All ${g.tabs.length} tabs of this group" aria-label="All ${g.tabs.length} tabs of this group">${g.tabs.length}<span class="eg-more-caret">▾</span></button>`);
      more = g.strip.lastElementChild;
    } else if (!over && more) { more.remove(); more = null; }
    const act = g.strip.querySelector('.eg-tab.active');
    if (act && over) {
      // a neighbour peeks out beside it, under the fade, so the cut says there are more
      const a = act.getBoundingClientRect(), s = g.strip.getBoundingClientRect();
      const left = s.left + (act.previousElementSibling ? TAB_PEEK : 0), right = s.right - (more ? more.getBoundingClientRect().width : 0) - (act.nextElementSibling !== more ? TAB_PEEK : 0);
      if (a.left < left || a.width > right - left) g.strip.scrollLeft -= left - a.left;
      else if (a.right > right) g.strip.scrollLeft += a.right - right;
    }
    markCut(g);
  }
  // markCut says which edges of the strip cut a tab, for the fades.
  function markCut(g) {
    const max = g.strip.scrollWidth - g.strip.clientWidth;
    g.strip.classList.toggle('cut-l', g.strip.scrollLeft > 1);
    g.strip.classList.toggle('cut-r', max > 1 && g.strip.scrollLeft < max - 1);
  }
  // moreMenu lists every tab of the group under its "N ▾": a pick shows that tab.
  function moreMenu(g, at) {
    const names = gu.labels(g.tabs.map(t => t.path)), r = at.getBoundingClientRect();
    menu(r.left, r.bottom + 2, g.tabs.map(t => {
      const l = names.get(t.path), f = CB.files.peek(t.path);
      return { label: `${t.kind === 'review' ? 'Changes: ' : ''}${(l && l.name) || fileName(t.path)}${l && l.hint ? '  ' + l.hint : ''}${f && f.dirty() ? '  ●' : ''}`, checked: t === g.active,
        action: guard(() => { history(true); return show(g, t, { focus: true }).then(() => history(false)); }) };
    }));
  }

  function tabHTML(g, t, label) {
    const f = CB.files.peek(t.path), dirty = !!(f && f.dirty()), gone = !!(f && f.conflict && f.conflict.kind === 'deleted');
    const name = (label && label.name) || fileName(t.path), hint = label ? label.hint : '';
    const ro = t.kind === 'file' && f && !f.writable;
    const cls = ['eg-tab', t === g.active && 'active', t.preview && 'preview', t.pinned && 'pinned', dirty && 'dirty', t.kind === 'review' && 'review',
      errorCounts.get(t.path) > 0 && 'err', gone && 'gone', ro && 'ro'].filter(Boolean).join(' ');
    const chg = changeCls(t.path), mark = chg && typeof apputil !== 'undefined' ? apputil.changeMark(chg) : '';
    const s = appState(), base = s && s.changes && s.changes.base;
    const title = [t.path, t.kind === 'review' && `Changes against ${base || 'the base'}`, dirty && 'Unsaved changes', gone && 'Deleted on disk',
      ro && (f.readOnlyReason ? 'Read-only: ' + f.readOnlyReason : 'Read-only'), mark && typeof apputil !== 'undefined' && apputil.changeTitle(chg), t.preview && 'Preview tab: the next file you click replaces it. Double-click it, or the row that opened it, to keep it open'].filter(Boolean).join('\n');
    const icon = t.kind === 'review' ? DIFF_ICON : typeof fileIcon === 'function' ? call(fileIcon, name) || '' : '';
    const agent = t.kind === 'file' && CB.crew && CB.crew.agentMark ? CB.crew.agentMark(t.path) : '';
    return `<div class="${cls}" data-k="${esc(t.key)}" title="${esc(title)}">${icon}<span class="eg-tab-name${chg ? ' ' + esc(chg) : ''}">`
      + `${t.kind === 'review' ? '<span class="eg-tab-kind">Changes:</span> ' : ''}${esc(name)}</span>${mark ? `<span class="eg-tab-mk" aria-hidden="true">${esc(mark)}</span>` : ''}${ro ? LOCK_ICON : ''}${hint ? `<span class="eg-tab-hint">${esc(hint)}</span>` : ''}`
      + `${agent ? `<span class="eg-tab-agent" data-agent="${agent}">agent ${agent}</span>` : ''}`
      + `<span class="eg-tab-x" title="${t.pinned ? 'Unpin' : 'Close (Alt+W)'}"></span></div>`;
  }

  let renderAllTimer = 0;
  function renderAllSoon() {
    if (renderAllTimer) return;
    renderAllTimer = requestAnimationFrame(() => { renderAllTimer = 0; for (const g of P.groups.values()) renderTabs(g); });
  }
  const renderPath = path => { for (const g of P.groups.values()) if (g.tabs.some(t => t.path === path)) renderTabs(g); };

  function updateEmpty(g) { g.empty.classList.toggle('hidden', !!g.active); }

  // renderBanner shows the "changed on disk" / "deleted on disk" banner of the visible file tab, and
  // in the first group the notice.
  function renderBanner(g) {
    g.banner.replaceChildren();
    if (P.notice && g === ordered()[0]) g.banner.appendChild(P.notice);
    const t = g.active, f = t && t.kind === 'file' ? fileOf(t) : null;
    const b = f && CB.files.conflictBanner(f, { onClose: () => closeDeleted(g, t) });
    if (b) g.banner.appendChild(b);
  }

  // closeDeleted closes a tab whose file went away on disk; with its last tab gone, the model goes too.
  function closeDeleted(g, t) {
    const path = t.path;
    return closeTabs(g.id, [t.key], { focus: true }).then(ok => {
      const f = CB.files.peek(path);
      if (ok && f && !allTabs().some(x => x.path === path) && f.conflict && f.conflict.kind === 'deleted') f.dispose();
      return ok;
    });
  }

  function onStripDown(g, e) {
    const t = tabAt(g, e.target);
    if (!t) return;
    if (e.button === 1) { e.preventDefault(); closeTabs(g.id, [t.key]); return; }
    if (e.button !== 0) return;
    e.preventDefault(); // the strip takes no focus: it stays in, or goes to, the editor
    if (e.target.closest('.eg-tab-x')) return; // a click on it closes the tab
    if (g.active !== t) { // a step Back and Forward go through, as opening a file is
      history(true);
      show(g, t, { focus: true }).then(() => history(false), () => {});
    } else { setActive(g); focusGroup(g); }
    startDrag(g, t, e);
  }

  function onStripClick(g, e) {
    const x = e.target.closest('.eg-tab-x'), t = x && tabAt(g, x);
    if (!t) return;
    if (t.pinned) pin(t, false);
    else closeTabs(g.id, [t.key], { focus: true });
  }

  // ---- dragging tabs: within the strip to reorder, onto another group's strip or body to move

  function startDrag(g, t, e) {
    const x0 = e.clientX, y0 = e.clientY;
    let ghost = null, drop = null;
    const move = ev => {
      if (!ghost) {
        if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < DRAG_PX) return;
        ghost = document.createElement('div');
        ghost.className = 'eg-ghost';
        ghost.textContent = (t.kind === 'review' ? 'Changes: ' : '') + fileName(t.path);
        document.body.appendChild(ghost);
        document.body.classList.add('eg-dragging');
      }
      ghost.style.left = ev.clientX + 12 + 'px';
      ghost.style.top = ev.clientY + 10 + 'px';
      drop = dropTarget(ev.clientX, ev.clientY);
      showDrop(drop);
    };
    const end = commit => {
      removeEventListener('mousemove', move, true);
      removeEventListener('mouseup', up, true);
      removeEventListener('keydown', key, true);
      removeEventListener('blur', cancel);
      if (!ghost) return;
      ghost.remove();
      document.body.classList.remove('eg-dragging');
      showDrop(null);
      if (commit && drop) dropTab(g, t, drop);
    };
    const up = () => end(true);
    const key = ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(false); } };
    const cancel = () => end(false);
    addEventListener('mousemove', move, true);
    addEventListener('mouseup', up, true);
    addEventListener('keydown', key, true);
    addEventListener('blur', cancel);
  }

  // dropTarget is where a dragged tab would land: {g, index} on a strip (an insertion point), {g,
  // index: -1} on a group's body, null elsewhere.
  function dropTarget(x, y) {
    const el = document.elementFromPoint(x, y), gel = el && el.closest && el.closest('.eg');
    const g = gel && P.groups.get(gel.dataset.g);
    if (!g) return null;
    if (!g.strip.contains(el)) return { g, index: -1 };
    const mids = [...g.strip.querySelectorAll('.eg-tab')].map(n => { const r = n.getBoundingClientRect(); return r.left + r.width / 2; });
    return { g, index: gu.dropIndex(mids, x) };
  }

  let dropMark = null;
  function showDrop(drop) {
    for (const g of P.groups.values()) g.el.classList.toggle('eg-drop', !!drop && drop.g === g && drop.index < 0);
    if (!drop || drop.index < 0) { if (dropMark) { dropMark.remove(); dropMark = null; } return; }
    const tabs = [...drop.g.strip.querySelectorAll('.eg-tab')], sr = drop.g.strip.getBoundingClientRect();
    const x = tabs.length ? (drop.index < tabs.length ? tabs[drop.index].getBoundingClientRect().left : tabs[tabs.length - 1].getBoundingClientRect().right) : sr.left;
    if (!dropMark) { dropMark = document.createElement('div'); dropMark.className = 'eg-drop-mark'; document.body.appendChild(dropMark); }
    Object.assign(dropMark.style, { left: Math.round(Math.max(sr.left, Math.min(sr.right, x)) - 1) + 'px', top: Math.round(sr.top) + 'px', height: Math.round(sr.height) + 'px' });
  }

  function dropTab(from, t, drop) {
    if (!alive(from, t)) return;
    if (drop.g !== from) { moveTabTo(from, t, drop.g, drop.index).catch(() => {}); return; }
    if (drop.index < 0) return;
    reorder(from, gu.moveTab(from.tabs.map(x => x.key), t.key, drop.index));
  }

  function reorder(g, keys) {
    const byKey = new Map(g.tabs.map(t => [t.key, t]));
    const pinned = new Set(g.tabs.filter(t => t.pinned).map(t => t.key));
    g.tabs = gu.pinnedFirst(keys.filter(k => byKey.has(k)), pinned).map(k => byKey.get(k));
    renderTabs(g);
    schedulePersist();
  }

  // ---------------------------------------------------------------- tabs

  function insertTab(g, t, { after = g.active, index = -1 } = {}) {
    let keys = g.tabs.map(x => x.key).filter(k => k !== t.key);
    if (index >= 0) keys.splice(Math.min(index, keys.length), 0, t.key);
    else keys = gu.insertTab(keys, t.key, after && after.key);
    const byKey = new Map(g.tabs.map(x => [x.key, x]));
    byKey.set(t.key, t);
    const pinned = new Set([...byKey.values()].filter(x => x.pinned).map(x => x.key));
    g.tabs = gu.pinnedFirst(keys, pinned).map(k => byKey.get(k));
  }

  // removeTab drops a tab from its group's lists and lets go of what it holds; the visible tab is
  // the caller's business.
  function removeTab(g, t) {
    g.tabs = g.tabs.filter(x => x !== t);
    g.mru = g.mru.filter(k => k !== t.key);
    disposeTab(t);
  }

  function disposeTab(t) {
    if (t.disposed) return;
    t.disposed = true;
    if (t.release) { const r = t.release; t.release = null; call(r); }
    if (t.rv) { const v = t.rv; t.rv = null; call(() => v.dispose && v.dispose()); }
    if (t.rvHost) { t.rvHost.remove(); t.rvHost = null; }
    dropAside(t);
  }

  const touch = (g, t) => { g.mru = [t.key, ...g.mru.filter(k => k !== t.key)]; };

  // evictOver closes the least recently used tabs beyond MAX_TABS (never pinned, unsaved or kept ones).
  function evictOver(g, keep) {
    const pinned = new Set(g.tabs.filter(t => t.pinned).map(t => t.key));
    const victims = gu.evict(g.tabs.map(t => t.key), gu.MAX_TABS, { mru: g.mru, pinned, keep: keep.key, modified: k => { const t = tabOf(g, k); return !!t && isDirty(t); } });
    for (const k of victims) { const t = tabOf(g, k); if (t && t !== g.active) { remember(g, t); removeTab(g, t); } }
  }

  // saveView remembers the caret and scroll of a file tab the group's editor shows, and the caret of
  // the visible review tab in its file, where the tab lands when it is mounted again.
  function saveView(g, t) {
    if (t && t.kind === 'review') {
      const ed = g.active === t ? activeEditorOf(g) : null, f = CB.files.peek(t.path);
      const p = ed && f && ed.getModel() === f.model ? ed.getPosition() : null;
      if (p) t.caret = [p.lineNumber - 1, p.column - 1];
      return;
    }
    if (!t || t.kind !== 'file' || !t.file || g.editor.getModel() !== t.file.model) return;
    t.view = g.editor.saveViewState();
    const p = g.editor.getPosition();
    if (p) t.caret = [p.lineNumber - 1, p.column - 1];
  }

  function restoreView(g, t) {
    if (t.view) { try { g.editor.restoreViewState(t.view); return; } catch { t.view = null; } }
    if (t.caret) {
      const pos = { lineNumber: t.caret[0] + 1, column: t.caret[1] + 1 };
      g.editor.setPosition(pos);
      g.editor.revealPositionInCenter(pos, monaco.editor.ScrollType.Immediate);
    }
  }

  // place puts the caret or selection where open() was asked to, and flashes a jump's target.
  function place(ed, opts) {
    const model = ed.getModel();
    if (!model) return;
    const now = monaco.editor.ScrollType.Immediate;
    if (opts.view) { try { ed.restoreViewState(opts.view); } catch { /* a view state of other text */ } }
    if (opts.selection) {
      const s = opts.selection, r = 'startLineNumber' in s ? s : { startLineNumber: s.lineNumber, startColumn: s.column, endLineNumber: s.lineNumber, endColumn: s.column };
      ed.setSelection(r);
      ed.revealRangeInCenterIfOutsideViewport(r, now);
    } else if (opts.line != null && isFinite(opts.line)) {
      const pos = { lineNumber: Math.max(1, Math.min(model.getLineCount(), Math.floor(opts.line) + 1)), column: Math.max(1, Math.floor(opts.col || 0) + 1) };
      ed.setPosition(pos);
      if (opts.center) ed.revealPositionInCenterIfOutsideViewport(pos, now); else ed.revealPosition(pos, now);
    }
    if (opts.target) call(CB.decor.flash, ed, opts.target);
  }

  // show makes t the visible tab of group g. A file tab whose model is loaded switches at once: a
  // Monaco jump highlights its target in the source editor right after the opener returns. Other
  // files load first. It resolves to the file's state (null for a review tab whose file isn't loaded)
  // and rejects when the file can't be opened, which drops the tab (opts.chain: resolves after
  // showing the next tab instead, failures collected in opts.failed).
  function show(g, t, opts = {}) {
    const seq = ++g.seq;
    if (g.active !== t) {
      if (g.active) saveView(g, g.active);
      g.active = t;
    }
    touch(g, t);
    if (opts.activate !== false) setActive(g, true);
    renderTabs(g);
    if (t.kind === 'review') return showReview(g, t, opts);
    const have = fileOf(t);
    if (have) return Promise.resolve(attach(g, t, have, opts));
    loadBar(g, true);
    // the focus goes to the file once it loaded only if the user left it where it was meanwhile (a
    // dialog or a terminal opened during a slow load keeps it)
    const from = document.activeElement;
    return CB.files.get(t.path, P.pid ? { pid: P.pid } : undefined).then(f => {
      if (!alive(g, t) || g.seq !== seq) return f; // closed, or another tab shown meanwhile
      const still = document.activeElement === from || document.activeElement === document.body || g.el.contains(document.activeElement);
      return attach(g, t, f, still ? opts : { ...opts, focus: false });
    }, err => {
      if (g.seq === seq) loadBar(g, false);
      const next = failTab(g, t, err, opts);
      if (opts.chain) return next;
      throw err;
    });
  }

  // loadBar is the editor's loading bar (load.js) on its stack: a file that lands within BAR.after
  // shows nothing
  function loadBar(g, on, opts) { CB.load.bar(g.stack, on, opts); }

  function attach(g, t, f, opts) {
    loadBar(g, false);
    if (!t.release) t.release = f.retain();
    t.file = f;
    for (const x of g.tabs) if (x.rvHost) x.rvHost.style.display = 'none';
    g.host.style.display = '';
    if (g.editor.getModel() !== f.model) {
      g.editor.setModel(f.model);
      restoreView(g, t);
    }
    applyAside(g);
    place(g.editor, opts);
    renderBanner(g);
    updateEmpty(g);
    renderBinary(g, f.binary ? f : null);
    if (opts.focus) { if (f.binary) g.bin.focus({ preventScroll: true }); else focusGroup(g); }
    shown(g);
    return f;
  }

  // ---- a file that is no text: a picture shows as a picture (GET /api/raw, through <img>, so an
  // SVG runs nothing), fit to the pane, a click or Enter switching to its real size and back, its
  // pixels and size in the head; any other binary says what it is, with Reveal and Copy path.
  function renderBinary(g, f) {
    const key = f ? `${f.path}#${f.stamp || f.mtime || ''}` : '';
    g.bin.classList.toggle('hidden', !f);
    if (g.bin.dataset.k === key) return;
    g.bin.dataset.k = key;
    g.bin.textContent = '';
    if (!f) return;
    const v = editorutil.binaryView(f.path, f.size), name = fileName(f.path);
    if (v.kind === 'image') {
      g.bin.innerHTML = `<div class="eg-bin-head"><b>${esc(name)}</b><span class="eg-bin-dim"></span><span>${esc(v.size)}</span><span class="eg-bin-sp"></span><button type="button" class="eg-bin-zoom" data-bin="zoom" title="Click the picture, or Enter: its real size and back">Fit</button></div>`
        + '<div class="eg-bin-body fit"><img class="eg-img" alt="" draggable="false"></div>';
      const img = g.bin.querySelector('img');
      img.alt = name;
      img.addEventListener('load', () => { const d = g.bin.querySelector('.eg-bin-dim'); if (d) d.textContent = `${img.naturalWidth} × ${img.naturalHeight} px`; });
      img.addEventListener('error', () => { if (g.bin.dataset.k === key) binaryState(g, f, { ...v, what: `${v.what} that cannot be shown` }); });
      img.src = editorutil.rawURL(f.pid || P.pid, f.path, f.stamp || f.mtime);
    } else binaryState(g, f, v);
  }
  function binaryState(g, f, v) {
    const A = CB.actions || {};
    g.bin.innerHTML = `<div class="eg-bin-state"><b>${esc(fileName(f.path))}</b><p>${esc(v.what)} · ${esc(v.size)}</p><p class="eg-bin-why">It is not text, so the editor does not show it.</p><div class="eg-bin-btns">`
      + `${A.canReveal && A.revealFile ? `<button type="button" class="btn" data-bin="reveal">Reveal in ${esc(A.fileManager === 'Finder' ? 'Finder' : 'file manager')}</button>` : ''}<button type="button" class="btn" data-bin="copy">Copy path</button></div></div>`;
  }
  function zoomImage(g) {
    const body = g.bin.querySelector('.eg-bin-body'), b = g.bin.querySelector('.eg-bin-zoom');
    if (!body) return;
    const fit = body.classList.toggle('fit');
    if (b) b.textContent = fit ? 'Fit' : '100%';
  }
  function onBinClick(g, e) {
    const b = e.target.closest('[data-bin]'), t = g.active, A = CB.actions || {};
    if (!t) return;
    setActive(g);
    if (e.target.closest('.eg-img') || (b && b.dataset.bin === 'zoom')) zoomImage(g);
    else if (b && b.dataset.bin === 'reveal') A.revealFile(t.path);
    else if (b && b.dataset.bin === 'copy' && A.copyText) A.copyText(t.path, 'path');
  }

  function shown(g) {
    renderTabs(g);
    emitActive();
    if (P.active === g.id) emitCaret(g);
    schedulePersist();
  }

  // failTab drops a tab whose file can't be opened (deleted, renamed, outside the project) and
  // shows the next one; it returns that show's promise.
  function failTab(g, t, err, opts) {
    if (!alive(g, t)) return null;
    if (opts.failed) opts.failed.push(t.path);
    else notify(gu.openFailText(t.path, projectRoot(), err));
    if (typeof projectGone === 'function') call(projectGone, err);
    const wasActive = g.active === t, keys = g.tabs.map(x => x.key);
    // the editor may still show the tab before this one: back to it then
    const still = wasActive ? g.tabs.find(x => x !== t && x.kind === 'file' && x.file && g.editor.getModel() === x.file.model) : null;
    removeTab(g, t);
    schedulePersist();
    if (!g.tabs.length && P.groups.size > 1) { removeGroup(g); return null; }
    if (!wasActive) { renderTabs(g); return null; }
    g.active = null;
    const next = still || tabOf(g, gu.nextActive(keys, [t.key], t.key));
    if (!next) { clearGroup(g); return null; }
    const p = show(g, next, { focus: opts.focus, activate: false, failed: opts.failed, chain: opts.chain });
    if (opts.chain) return p;
    p.catch(() => {});
    return null;
  }

  // clearGroup shows a group with no visible tab: the empty state.
  function clearGroup(g) {
    g.active = null;
    g.editor.setModel(null);
    for (const x of g.tabs) if (x.rvHost) x.rvHost.style.display = 'none';
    g.host.style.display = '';
    renderBinary(g, null);
    renderBanner(g);
    loadBar(g, false);
    applyAside(g);
    updateEmpty(g);
    renderTabs(g);
    emitActive();
  }

  // ---- review tabs

  function callRv(t, name, ...args) {
    const v = t && t.rv;
    return v && typeof v[name] === 'function' ? call(() => v[name](...args)) : undefined;
  }

  // mountReview renders a review tab with CB.review.mount(host, path, opts): opts carry the project,
  // the line to land on (else the first difference) and the hooks review.js calls: Jump to Source,
  // the tab moving to another file by itself, closing the tab (its file is gone), keeping a preview.
  function mountReview(g, t, opts = {}) {
    if (!reviewReady()) return false;
    t.rvHost = document.createElement('div');
    t.rvHost.className = 'eg-review';
    g.stack.appendChild(t.rvHost);
    const hooks = { group: g.id, onJumpToSource: (...a) => jumpToSource(t, a), onPath: p => retarget(t, p), onKeep: () => keep(t),
      onClose: () => { const at = groupOfTab(t); return at ? closeTabs(at.id, [t.key], { focus: true }) : false; } };
    if (P.pid) hooks.pid = P.pid;
    if (opts.line != null && isFinite(opts.line)) { hooks.line = Math.floor(opts.line); hooks.col = Math.floor(opts.col || 0); }
    else if (t.caret) { hooks.line = t.caret[0]; hooks.col = t.caret[1]; }
    try {
      const r = CB.review.mount(t.rvHost, t.path, hooks);
      if (r && typeof r.then === 'function') {
        t.rvReady = r.then(v => { if (t.disposed) call(() => v && v.dispose && v.dispose()); else t.rv = v; return v; });
        t.rvReady.catch(err => { console.error(err); const at = groupOfTab(t); if (at) failTab(at, t, err, {}); });
      } else t.rv = r || null;
    } catch (err) {
      console.error(err);
      t.rvHost.remove();
      t.rvHost = null;
      return false;
    }
    return true;
  }

  function showReview(g, t, opts) {
    if (!t.rvHost && !mountReview(g, t, opts)) {
      const next = failTab(g, t, new Error('the review view is not loaded'), opts);
      return opts.chain ? Promise.resolve(next) : Promise.reject(new Error('the review view is not loaded'));
    }
    loadBar(g, false);
    g.host.style.display = 'none';
    renderBinary(g, null);
    renderBanner(g);
    for (const x of g.tabs) if (x.rvHost) x.rvHost.style.display = x === t ? '' : 'none';
    applyAside(g);
    updateEmpty(g);
    return Promise.resolve(t.rvReady).then(() => {
      if (!alive(g, t) || g.active !== t) return null;
      callRv(t, 'layout');
      if (opts.focus) focusGroup(g);
      shown(g);
      return CB.files.peek(t.path) || null;
    });
  }

  // jumpToSource opens the reviewed file in the review tab's group. review.js passes (path, {line,
  // col}) (0-based); {line, col}, a Monaco position {lineNumber, column}, (line, col) and (path, line,
  // col) work too.
  function jumpToSource(t, [a, b, c]) {
    const g = groupOfTab(t) || activeGroup();
    let path = t.path, line, col = 0;
    if (typeof a === 'string' && b && typeof b === 'object') { path = a; [a, b] = [b, undefined]; }
    if (typeof a === 'string') { path = a; line = b; col = c || 0; } else if (a && typeof a === 'object') {
      if (typeof a.path === 'string') path = a.path;
      if (Number.isInteger(a.lineNumber)) { line = a.lineNumber - 1; col = Number.isInteger(a.column) ? a.column - 1 : 0; } else { line = a.line; col = a.col != null ? a.col : a.char != null ? a.char : 0; }
    } else if (typeof a === 'number') { line = a; col = b || 0; }
    return open(path, { line: Number.isInteger(line) ? line : undefined, col: col | 0, center: true, focus: true, push: true, group: g ? g.id : undefined });
  }

  // retarget follows a review tab to another file (the review view's previous/next file).
  function retarget(t, path) {
    const g = groupOfTab(t);
    if (!g || typeof path !== 'string' || !path || path === t.path) return;
    const key = gu.tabKey(path, t.kind), dup = tabOf(g, key);
    if (dup && dup !== t) removeTab(g, dup);
    t.path = path;
    t.key = key;
    t.view = t.caret = null; // they were the other file's
    touch(g, t);
    renderTabs(g);
    emitActive();
    schedulePersist();
  }

  // reuseReview points a review tab's view at path (the reusable preview tab following the Changes
  // view), landing on opts.line when given, else on the first difference.
  function reuseReview(t, path, opts) {
    const land = opts.line != null && isFinite(opts.line) ? { line: Math.floor(opts.line), col: Math.floor(opts.col || 0) } : undefined;
    if (path !== t.path) retarget(t, path);
    callRv(t, 'setPath', path, land);
  }

  function keep(t) {
    if (!t.preview) return;
    t.preview = false;
    const g = groupOfTab(t);
    if (g) renderTabs(g);
    schedulePersist();
  }

  function pin(t, on = !t.pinned) {
    const g = groupOfTab(t);
    if (!g) return;
    t.pinned = on;
    if (on) t.preview = false;
    reorder(g, g.tabs.map(x => x.key));
  }

  // ---- asides: a pane beside a tab's editor or diff (app.js's markdown preview)

  const clampSplit = v => Math.max(0.15, Math.min(0.85, Number.isFinite(+v) ? +v : 0.5));

  // aside shows el beside the editor of path's tab of a kind ('file', or 'review': beside its diff,
  // under its toolbar) while that tab is visible: mode 'split' puts it right of the editor with share
  // split (a divider drags it and tells onSplit), 'only' lets it cover the editor. el null removes
  // it; onDispose runs when it goes (removed, replaced, the tab closed). The el the tab shows already
  // takes the new mode and share. It moves with the tab to another group, and stays with a review tab
  // that moves on to another file, for its owner to replace or remove as that file shows. An aside
  // that had the keyboard hands it to the shown tab (focusGroup) as it changes or goes.
  function aside(groupId, path, el, { kind = 'file', mode = 'split', split = 0.5, onSplit = null, onDispose = null } = {}) {
    const g = P.groups.get(groupId), t = g && tabOf(g, gu.tabKey(path, kind));
    if (!t) return false;
    if (!el && !t.aside) return true;
    const had = !!t.aside && t.aside.box.contains(document.activeElement);
    if (el && t.aside && t.aside.el === el) Object.assign(t.aside, { mode: mode === 'only' ? 'only' : 'split', split: clampSplit(split), onSplit, onDispose });
    else {
      dropAside(t);
      if (el) {
        const box = document.createElement('div');
        box.className = 'eg-aside';
        box.style.display = 'none';
        box.appendChild(el);
        g.stack.insertBefore(box, g.divider);
        t.aside = { box, el, mode: mode === 'only' ? 'only' : 'split', split: clampSplit(split), onSplit, onDispose };
      }
    }
    if (g.active === t) { applyAside(g); if (had) focusGroup(g); }
    schedulePersist(); // a Markdown mode picked, which the layout keeps
    return true;
  }

  function dropAside(t) {
    const a = t.aside;
    if (!a) return;
    t.aside = null;
    a.box.remove();
    if (typeof a.onDispose === 'function') call(a.onDispose);
  }

  // applyAside lays out the visible tab's aside beside its editor, and hides the others. A review tab
  // lays its diff out for the aside itself (its API's beside), under its toolbar, banners and pane
  // headers, which keep the tab's width: the aside lies over the diff and follows its top as banners
  // come and go (watchAside). The host of a tab an aside covers stacks below it, and takes no keys or
  // clicks: hiding it is not enough, as Monaco's diff editor makes its two sides visible itself, and
  // their scrollbars stack above the aside.
  function applyAside(g) {
    const t = g.active, a = t ? t.aside : null, review = !!t && t.kind === 'review';
    for (const x of g.tabs) if (x.aside) x.aside.box.style.display = x.aside === a ? '' : 'none';
    const share = a ? (a.mode === 'only' ? 1 : a.split) : 0, covered = !!a && a.mode === 'only', beside = !!a && a.mode === 'split';
    const diff = review ? callRv(t, 'beside', share) || null : null, host = review ? t.rvHost : g.host;
    if (host) {
      host.style.right = beside && !diff ? share * 100 + '%' : '0';
      host.style.visibility = covered && !diff ? 'hidden' : '';
      host.style.zIndex = covered ? '0' : '';
      host.inert = covered && !diff;
    }
    const top = a && diff ? Math.max(0, diff.getBoundingClientRect().top - g.stack.getBoundingClientRect().top) + 'px' : '0';
    g.divider.style.display = beside ? 'block' : 'none';
    g.divider.style.top = top;
    if (a) { a.box.style.top = top; a.box.style.left = (1 - share) * 100 + '%'; g.divider.style.left = `calc(${(1 - share) * 100}% - 3px)`; }
    watchAside(g, a ? diff : null);
    call(() => g.editor.layout());
  }

  // watchAside follows el, what the visible tab's aside lies over (a review tab's diff, whose top
  // moves as its banners come and go), laying the aside out again as it changes size.
  function watchAside(g, el) {
    if (g.asideOver === el) return;
    if (g.asideWatch) g.asideWatch.disconnect();
    g.asideOver = el;
    if (!el) return;
    if (!g.asideWatch) g.asideWatch = new ResizeObserver(() => { if (P.groups.get(g.id) === g) applyAside(g); });
    g.asideWatch.observe(el);
  }

  function dragAside(g, e) {
    const a = g.active && g.active.aside;
    if (!a || e.button !== 0) return;
    e.preventDefault();
    document.body.classList.add('eg-resizing-h');
    const move = ev => { const r = g.stack.getBoundingClientRect(); a.split = clampSplit((r.right - ev.clientX) / r.width); applyAside(g); };
    const up = () => {
      removeEventListener('mousemove', move, true);
      removeEventListener('mouseup', up, true);
      document.body.classList.remove('eg-resizing-h');
      if (typeof a.onSplit === 'function') call(a.onSplit, a.split);
    };
    addEventListener('mousemove', move, true);
    addEventListener('mouseup', up, true);
  }

  // ---------------------------------------------------------------- opening

  // targetGroup is where open() puts a tab: an explicit group, the side group, the group of the
  // editor a jump starts from, the group showing the tab already, else the active group.
  function targetGroup(key, opts) {
    if (opts.group === 'side') return sideGroup();
    if (opts.group != null && opts.group !== 'active') { const g = P.groups.get(opts.group); if (g) return g; }
    if (opts.editor) { const g = groupOfEditor(opts.editor); if (g) return g; }
    const id = gu.pickGroup([...P.groups.values()].map(g => ({ id: g.id, shown: g.active ? g.active.key : null })), P.active, key);
    return P.groups.get(id) || activeGroup();
  }

  function sideGroup() {
    const g = activeGroup(), right = gu.neighbour(P.root, g.id, 'right');
    if (right && P.groups.get(right)) return P.groups.get(right);
    const ng = splitEmpty(g, 'h');
    return typeof ng === 'string' ? g : ng;
  }

  // reviewPreview finds the one reusable review preview tab, in whichever group it is.
  function reviewPreview() {
    for (const g of ordered()) { const t = g.tabs.find(x => x.kind === 'review' && x.preview); if (t) return { g, t }; }
    return null;
  }

  function history(replace) {
    if (typeof recordHistory === 'function') call(recordHistory, replace);
  }

  // open opens path in a tab and shows it (see the API below). It switches synchronously when the
  // file's model is loaded, and resolves to the file's state.
  function open(path, opts = {}) {
    if (!P.ready) return CB.monaco.then(() => { init(); return open(path, opts); });
    if (typeof path !== 'string' || !path) return Promise.reject(new Error('CB.groups.open: no path'));
    if (opts.push) history(true); // the place left, before anything changes
    const kind = opts.kind === 'review' && reviewReady() ? 'review' : 'file';
    const key = gu.tabKey(path, kind);
    let g = null, t = null;
    // review tabs from the Changes view: the file's review tab if open anywhere, else the one
    // reusable preview tab follows to this file
    if (kind === 'review' && opts.preview && (opts.group == null || opts.group === 'active') && !opts.editor) {
      g = ordered().find(x => tabOf(x, key)) || null;
      if (g) t = tabOf(g, key);
      else {
        const pv = reviewPreview();
        if (pv && !isDirty(pv.t)) {
          ({ g, t } = pv);
          if (t.rvHost) reuseReview(t, path, opts);
          else retarget(t, path); // restored, never shown: it mounts on this path when shown
        }
      }
    }
    if (!g) g = targetGroup(key, opts);
    if (!t) {
      t = tabOf(g, key);
      if (t && t.rvHost && opts.line != null) reuseReview(t, path, opts); // land on that line
    }
    if (t && t.preview && !opts.preview) t.preview = false;
    if (!t) {
      t = makeTab(path, kind, { preview: !!opts.preview });
      const pv = opts.preview ? g.tabs.find(x => x.preview && !isDirty(x)) : null;
      if (pv && pv.kind === 'review' && kind === 'review' && pv.rvHost) {
        t = pv;
        reuseReview(t, path, opts);
      } else if (pv) {
        g.tabs[g.tabs.indexOf(pv)] = t;
        g.mru = g.mru.filter(k => k !== pv.key);
        disposeTab(pv);
      } else insertTab(g, t);
      evictOver(g, t);
    }
    const p = show(g, t, { ...opts, focus: focusWanted(opts.focus === undefined ? true : opts.focus) });
    return opts.push ? p.then(f => { history(false); return f; }) : p;
  }

  // ---------------------------------------------------------------- closing, splitting, moving

  function remember(g, t) {
    if (t === g.active) saveView(g, t);
    closed.push({ path: t.path, kind: t.kind, view: t.view, caret: t.caret, group: g.id });
    if (closed.length > CLOSED_MAX) closed.splice(0, closed.length - CLOSED_MAX);
  }

  // closeTabs closes tabs of a group (keys: paths for file tabs, or opts.kind 'review' for review
  // tabs of those paths). Closing the last tab of a file with unsaved edits asks nothing: its edits
  // are kept as its draft first (CB.files.confirmClose), and an Undo opens those tabs again, the
  // edits still unsaved; a draft that cannot be kept closes nothing, a failure saying why. A group
  // left without tabs goes, unless it is the last one. Resolves to whether the tabs closed.
  async function closeTabs(groupId, keys, opts = {}) {
    const g = groupId == null ? activeGroup() : P.groups.get(groupId);
    if (!g) return false;
    const want = new Set((keys || []).map(k => (opts.kind ? gu.tabKey(k, opts.kind) : k)));
    let tabs = g.tabs.filter(t => want.has(t.key));
    if (!tabs.length) return true;
    const refocus = opts.focus != null ? !!opts.focus : g.el.contains(document.activeElement);
    let dirty = [];
    if (opts.confirm !== false) {
      const leaving = new Set(tabs);
      const last = [...new Set(tabs.map(t => t.path))].filter(p => !allTabs().some(x => !leaving.has(x) && x.path === p));
      dirty = last.filter(p => { const f = CB.files.peek(p); return f && f.dirty(); });
      if (dirty.length && !(await CB.files.confirmClose(dirty))) return false;
      if (P.groups.get(g.id) !== g) return false;
      tabs = g.tabs.filter(t => want.has(t.key)); // the strip may have changed while the dialog was up
      if (!tabs.length) return true;
    }
    for (const t of tabs) remember(g, t);
    const kept = closed.slice(-tabs.length).filter(c => dirty.includes(c.path));
    const next = gu.nextActive(g.tabs.map(t => t.key), tabs.map(t => t.key), g.active && g.active.key);
    const hiding = tabs.includes(g.active);
    for (const t of tabs) removeTab(g, t);
    if (!g.tabs.length && P.groups.size > 1) { removeGroup(g); return true; }
    if (hiding) {
      g.active = null;
      const nt = next && tabOf(g, next);
      if (nt) show(g, nt, { focus: refocus, activate: false }).catch(() => {});
      else clearGroup(g);
    }
    renderTabs(g);
    emitActive();
    schedulePersist();
    if (kept.length) keptUndo(kept);
    return true;
  }

  // keptUndo offers, for 5 s, to open again the tabs of files closed with their unsaved edits kept as
  // drafts (closeTabs): where each was, its edits still unsaved, as the models stayed.
  function keptUndo(kept) {
    const names = [...new Set(kept.map(c => fileName(c.path)))], one = names.length === 1;
    CB.notify.undo({ text: `Closed ${one ? names[0] : names.length + ' files'}: ${one ? 'its' : 'their'} unsaved changes are kept as ${one ? 'a draft' : 'drafts'}`,
      undone: `${one ? names[0] + ' is' : 'They are'} open again, unsaved`,
      undo: () => {
        for (const c of kept) { const i = closed.lastIndexOf(c); if (i >= 0) closed.splice(i, 1); }
        return Promise.all(kept.map(c => {
          const g = P.groups.get(c.group) || activeGroup(), pos = c.view ? { view: c.view } : c.caret ? { line: c.caret[0], col: c.caret[1], center: true } : {};
          return open(c.path, { kind: c.kind, group: g.id, focus: c === kept[kept.length - 1], ...pos }).catch(() => null);
        }));
      } });
  }

  function closeActive() {
    const g = activeGroup();
    return g && g.active ? closeTabs(g.id, [g.active.key], { focus: true }) : Promise.resolve(false);
  }

  // split opens a tab (the visible one by default) in a new group to the right or below; with move
  // it leaves its group (Split and Move), which needs another tab to stay behind.
  function split(groupId, dir = 'right', { move = false, key = null, path = null, kind = 'file' } = {}) {
    const g = (groupId != null && P.groups.get(groupId)) || activeGroup();
    if (!g) return Promise.resolve(null);
    const k = key || (path ? gu.tabKey(path, kind) : g.active && g.active.key);
    const t = k && tabOf(g, k);
    if (!t) { notify('Open a file to split the editor'); return Promise.resolve(null); }
    if (move && g.tabs.length < 2) { notify('Split and Move needs another tab in this group'); return Promise.resolve(null); }
    if (P.groups.size >= gu.MAX_GROUPS) { notify(`The editor holds at most ${gu.MAX_GROUPS} groups`); return Promise.resolve(null); }
    if (t === g.active) saveView(g, t);
    const ng = splitEmpty(g, dir === 'down' || dir === 'v' ? 'v' : 'h');
    if (typeof ng === 'string') { notify(ng === 'room' ? 'Not enough room to split this group' : 'This group cannot be split any further'); return Promise.resolve(null); }
    let p;
    if (move) p = moveTabTo(g, t, ng);
    else {
      const nt = makeTab(t.path, t.kind, { view: t.view, caret: t.caret });
      insertTab(ng, nt);
      p = show(ng, nt, { focus: true });
    }
    return p.then(() => publicGroup(ng), () => publicGroup(ng));
  }

  // moveTabTo moves a tab into another group (dragged there, Move to Opposite Group, Split and
  // Move), keeping its view state, and its diff editor for a review tab.
  function moveTabTo(from, t, to, index = -1) {
    if (!to || to === from || !alive(from, t)) return Promise.resolve(null);
    if (from.active === t) saveView(from, t);
    const dup = tabOf(to, t.key);
    const hiding = from.active === t, keys = from.tabs.map(x => x.key);
    from.tabs = from.tabs.filter(x => x !== t);
    from.mru = from.mru.filter(k => k !== t.key);
    if (dup) disposeTab(t);
    else {
      t.preview = false;
      insertTab(to, t, { index });
      if (t.rvHost) to.stack.appendChild(t.rvHost);
      if (t.aside) to.stack.appendChild(t.aside.box);
    }
    if (!from.tabs.length && P.groups.size > 1) removeGroup(from);
    else {
      if (hiding) {
        from.active = null;
        const nt = tabOf(from, gu.nextActive(keys, [t.key], t.key));
        if (nt) show(from, nt, { focus: false, activate: false }).catch(() => {}); else clearGroup(from);
      }
      renderTabs(from);
    }
    return show(to, dup || t, { focus: true });
  }

  // unsplit moves a group's tabs into the group beside it and removes the group.
  function unsplit(g) {
    const to = opposite(g);
    if (!to) return;
    if (g.active) saveView(g, g.active);
    for (const t of [...g.tabs]) {
      g.tabs = g.tabs.filter(x => x !== t);
      if (tabOf(to, t.key)) { disposeTab(t); continue; }
      t.preview = t.preview && !to.tabs.some(x => x.preview);
      insertTab(to, t, { index: to.tabs.length });
      if (t.rvHost) { t.rvHost.style.display = 'none'; to.stack.appendChild(t.rvHost); }
      if (t.aside) { t.aside.box.style.display = 'none'; to.stack.appendChild(t.aside.box); }
    }
    removeGroup(g);
    renderTabs(to);
    if (to.active) show(to, to.active, { focus: true }).catch(() => {});
    else if (to.tabs.length) show(to, to.tabs[0], { focus: true }).catch(() => {});
  }

  function reopenClosed() {
    const c = closed.pop();
    if (!c) { notify('No closed tab to reopen'); return Promise.resolve(null); }
    const g = P.groups.get(c.group) || activeGroup();
    const pos = c.view ? { view: c.view } : c.caret ? { line: c.caret[0], col: c.caret[1], center: true } : {};
    return open(c.path, { kind: c.kind, group: g.id, focus: true, ...pos });
  }

  // ---------------------------------------------------------------- the tab context menu

  // menu shows items at the pointer with CB.menu, the one menu component (ctxmenu.js).
  const menu = (x, y, items) => CB.menu.open(x, y, items);

  const guard = fn => () => Promise.resolve().then(fn).catch(err => notify(err.message || String(err)));

  function tabMenu(g, t, x, y) {
    const keys = g.tabs.map(k => k.key), pinned = new Set(g.tabs.filter(k => k.pinned).map(k => k.key));
    const set = kind => gu.closeSet(kind, keys, t.key, { pinned, modified: k => { const tab = tabOf(g, k); return !!tab && isDirty(tab); } });
    const close = kind => guard(() => closeTabs(g.id, set(kind), { focus: true }));
    const many = P.groups.size > 1, single = g.tabs.length < 2;
    return menu(x, y, [
      { label: 'Close', kbd: 'Alt+W', action: guard(() => closeTabs(g.id, [t.key], { focus: true })) },
      { label: 'Close other tabs', disabled: !set('others').length, action: close('others') },
      { label: 'Close all tabs', action: close('all') },
      { label: 'Close unmodified tabs', disabled: !set('unmodified').length, action: close('unmodified') },
      { label: 'Close tabs to the left', disabled: !set('left').length, action: close('left') },
      { label: 'Close tabs to the right', disabled: !set('right').length, action: close('right') },
      { label: 'Close all but pinned', hidden: !pinned.size, action: close('allButPinned') },
      '-',
      { label: 'Copy path/reference', items: copyItems(g, t) },
      '-',
      { label: 'Split right', action: guard(() => split(g.id, 'right', { key: t.key })) },
      { label: 'Split and move right', disabled: single, action: guard(() => split(g.id, 'right', { key: t.key, move: true })) },
      { label: 'Split down', action: guard(() => split(g.id, 'down', { key: t.key })) },
      { label: 'Split and move down', disabled: single, action: guard(() => split(g.id, 'down', { key: t.key, move: true })) },
      { label: 'Move to opposite group', hidden: !many, action: guard(() => moveTabTo(g, t, opposite(g))) },
      { label: 'Unsplit', hidden: !many, action: guard(() => unsplit(g)) },
      '-',
      { label: t.pinned ? 'Unpin tab' : 'Pin tab', action: guard(() => pin(t)) },
      { label: 'Keep tab open', hidden: !t.preview, action: guard(() => keep(t)) },
      { label: 'Reopen closed tab', kbd: 'Alt+Shift+T', disabled: !closed.length, action: guard(reopenClosed) },
      { label: 'Select in Project view', kbd: 'Alt+F1', hidden: typeof locateInTree !== 'function', action: guard(() => Promise.resolve(alive(g, t) ? show(g, t, { focus: false }) : null).then(() => locateInTree())) },
    ]);
  }

  // tabSpan is the 1-based lines of a tab's caret or selection, and whether text is selected.
  function tabSpan(g, t) {
    let cur = null;
    const ed = g.active === t ? activeEditorOf(g) : null, sel = ed && ed.getSelection();
    if (sel) cur = { startLine: sel.startLineNumber, endLine: sel.endLineNumber, endColumn: sel.endColumn, empty: sel.isEmpty() };
    else cur = gu.viewCursor(t.view) || (t.caret ? { startLine: t.caret[0] + 1, endLine: t.caret[0] + 1, endColumn: t.caret[1] + 1, empty: true } : null);
    if (!cur) return [1, 1, false];
    const [a, b] = gu.lineSpan(cur);
    return [a, b, !cur.empty];
  }

  function projectOf() { const s = appState(); return s && Array.isArray(s.projects) ? s.projects.find(x => x.id === (P.pid || s.pid)) : null; }
  const projectRoot = () => (projectOf() || {}).path || '';
  function relPath(path) {
    const p = projectOf();
    if (p) return gu.relTo(path, p.path);
    const f = CB.files.peek(path);
    return f && f.rel ? f.rel : path;
  }

  function pidOf() { const s = appState(); return P.pid || (s && s.pid) || ''; }

  async function remote(path) {
    return getJSON('git/remote', { project: pidOf(), path });
  }

  function copyItems(g, t) {
    const path = t.path, rel = relPath(path);
    return [
      { label: 'Absolute path', action: guard(() => copyText(path, path)) },
      { label: 'Path from workspace root', action: guard(() => copyText(rel, rel)) },
      { label: 'Path from repository root', action: guard(async () => { const r = await remote(path); return copyText(r.rel, r.rel); }) },
      { label: 'File name', action: guard(() => copyText(fileName(path), fileName(path))) },
      { label: 'Path:line', action: guard(() => { const [a, b] = tabSpan(g, t), s = `${rel}:${gu.spanText(a, b)}`; return copyText(s, s); }) },
      '-',
      { label: 'Workbench link', action: guard(() => { const [a, b, sel] = tabSpan(g, t); return copyText(gu.deepLink(location.origin + location.pathname, pidOf(), path, a, b, sel), `the link to ${fileName(path)}:${gu.spanText(a, b)}`); }) },
      { label: 'GitHub link', action: guard(async () => {
        const r = await remote(path);
        if (!r.blob) throw new Error(`${fileName(path)}'s repository is not on GitHub`);
        const [a, b] = tabSpan(g, t);
        const notes = [r.refKind === 'branch' && 'the branch head is not pushed yet', (r.refKind === 'default' || r.refKind === 'local') && `linked ${r.ref || 'the default branch'}`, r.dirty && 'uncommitted edits: lines may differ'].filter(Boolean);
        return copyText(gu.githubLink(r.blob, path, a, b), 'the GitHub link' + (notes.length ? ` (${notes.join('; ')})` : ''));
      }) },
    ];
  }

  // ---------------------------------------------------------------- persistence (per project)

  let persistTimer = 0;
  function schedulePersist() {
    if (P.restoring || !P.pid) return;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persist, PERSIST_MS);
  }

  // persist saves the layout of the project the groups show: tree, tabs, visible tabs, carets, and
  // the Markdown modes picked for its files, in file tabs and in review tabs.
  function persist() {
    clearTimeout(persistTimer);
    if (P.restoring || !P.pid || !P.root) return false;
    const groups = new Map();
    for (const g of P.groups.values()) {
      if (g.active) saveView(g, g.active);
      groups.set(g.id, { active: g.active ? g.active.key : null, tabs: g.tabs.map(t => ({ key: t.key, pinned: t.pinned, preview: t.preview, view: t.view, caret: t.caret, md: pickedModes(t.kind).get(t.path) })) });
    }
    store.set('layout.' + P.pid, gu.layoutOf(P.root, groups, P.active));
    return true;
  }

  // pickedModes is app.js's map of the Markdown preview mode picked per file in a kind of tab (path →
  // 'source', 'split' or 'preview'): mdModes for file tabs, mdReviewModes for review tabs, which the
  // layout keeps.
  function pickedModes(kind) {
    const m = kind === 'review' ? (typeof mdReviewModes !== 'undefined' ? mdReviewModes : null) : (typeof mdModes !== 'undefined' ? mdModes : null);
    return m instanceof Map ? m : new Map();
  }

  // restore shows project pid's saved layout (or the tab strip saved before groups, migrated, or one
  // empty group). Each group loads only its visible tab; tabs whose files are gone are dropped. With
  // skipActive the active group shows nothing yet (the caller opens a file there). Resolves to the
  // active path.
  async function restore(pid, { skipActive = false } = {}) {
    await CB.monaco;
    init();
    if (P.pid != null && P.pid !== pid) persist();
    const gen = ++P.gen;
    teardown();
    closed.length = 0;
    P.pid = pid;
    P.restoring = true;
    const failed = [];
    try {
      const saved = gu.validLayout(store.get('layout.' + pid, null)) || gu.validLayout(gu.migrate(store.get('tabs.' + pid, null), store.get('active.' + pid, null)));
      if (saved) {
        for (const s of saved.groups.values()) for (const e of s.tabs) if (e.md && !pickedModes(e.kind).has(e.path)) pickedModes(e.kind).set(e.path, e.md);
        const pending = new Map();
        for (const id of gu.leaves(saved.root)) {
          const s = saved.groups.get(id), g = newGroup(id);
          for (const e of s.tabs) if (e.kind === 'file' || reviewReady()) g.tabs.push(makeTab(e.path, e.kind, e));
          pending.set(g, (s.active && tabOf(g, s.active)) || g.tabs[0] || null);
        }
        P.root = saved.root;
        P.active = saved.active;
        renderLayout();
        const jobs = [];
        for (const [g, t] of pending) {
          if (!t || (skipActive && g.id === P.active)) { clearGroup(g); continue; }
          jobs.push(show(g, t, { focus: g.id === P.active && focusWanted('soft'), activate: false, chain: true, failed }));
        }
        await Promise.all(jobs);
        if (gen === P.gen) pruneEmpty();
      } else fresh();
    } catch (err) {
      console.error('restoring the editor layout', err);
      if (gen === P.gen) { teardown(); fresh(); }
    } finally {
      if (gen === P.gen) P.restoring = false;
    }
    if (gen !== P.gen) return null;
    if (failed.length) notify(failed.length === 1 ? `Cannot reopen ${fileName(failed[0])}: it is gone` : `Cannot reopen ${failed.length} files: they are gone`, 4000);
    for (const g of P.groups.values()) g.el.classList.toggle('active', g.id === P.active);
    persist();
    emitGroups();
    emitActive();
    offerDrafts(pid).catch(err => console.error(err));
    return CB.groups.activePath();
  }

  // pruneEmpty removes groups a restore left without tabs (their files gone), keeping the last.
  function pruneEmpty() {
    for (const g of ordered()) if (!g.tabs.length && P.groups.size > 1) removeGroup(g);
  }

  // reset drops every group and tab (a project switch), leaving one empty group; the layout of the
  // project shown so far is saved first.
  function reset() {
    persist();
    P.gen++;
    teardown();
    P.pid = null;
    P.restoring = false;
    closed.length = 0;
    if (P.ready) fresh();
    emitGroups();
    emitActive();
  }

  // ---------------------------------------------------------------- drafts left behind

  // offerDrafts tells, once per project and page, of the drafts of files no tab shows: unsaved edits
  // the server keeps (editor.js) of another browser, or of a page that went before its layout was
  // saved; not those of a page still open. Open opens the files, their edits coming back as unsaved
  // ones; Discard deletes the drafts.
  async function offerDrafts(pid) {
    if (P.offered.has(pid) || typeof CB.files.drafts !== 'function') return;
    P.offered.add(pid);
    const list = await CB.files.drafts(pid).catch(() => []);
    if (P.pid !== pid) return;
    const tabbed = new Set(allTabs().map(t => t.path));
    const left = list.filter(d => !d.live && !tabbed.has(d.path) && !CB.files.peek(d.path));
    if (!left.length) return;
    const el = document.createElement('div');
    el.className = 'cb-banner cb-banner-info';
    const what = left.length === 1 ? `${fileName(left[0].path)} has` : `${left.length} files have`;
    el.innerHTML = `<span class="cb-banner-msg" title="${esc(left.map(d => d.path).join('\n'))}">${esc(what)} unsaved changes from last time</span>`
      + '<span class="cb-banner-actions"><button data-a="open">Open</button><button data-a="discard">Discard</button></span>';
    el.addEventListener('click', e => {
      const b = e.target.closest('button[data-a]');
      if (!b || P.pid !== pid || P.notice !== el) return;
      if (b.dataset.a === 'open') openDrafts(pid, left).catch(err => notify(err.message));
      else discardDrafts(pid, left, el).catch(err => failed(`Cannot discard the unsaved changes: ${err.message}`));
    });
    setNotice(el);
  }

  function setNotice(el) {
    P.notice = el;
    for (const g of P.groups.values()) renderBanner(g);
  }

  async function openDrafts(pid, left) {
    setNotice(null);
    for (const d of left) {
      if (P.pid !== pid) return;
      await open(d.path, { focus: false }).catch(() => null);
    }
  }

  // discardDrafts deletes the drafts offered, but those of files opened since: their models hold the
  // edits now, and the page answers for their drafts. They cannot be brought back, so it is a hold
  // (CB.notify), asking nothing: the notice (el) goes at once and comes back on Undo or a failure,
  // the drafts deleted only once the hold ends.
  async function discardDrafts(pid, left, el) {
    left = left.filter(d => !CB.files.peek(d.path));
    setNotice(null);
    if (!left.length) return;
    const what = left.length === 1 ? fileName(left[0].path) : `${left.length} files`, paths = left.map(d => d.path);
    const o = await CB.notify.hold({ text: `Discarding the unsaved changes of ${what}`, failed: 'Not discarded', done: `Discarded the unsaved changes of ${what}`, also: 'They cannot be brought back.',
      undone: 'They stay, to open or discard', commit: CB.files.draftsRequest(pid, paths) });
    if (o.state === 'done') { await CB.files.draftsGone(pid, paths); return; }
    if (P.pid === pid && !P.notice && el && left.some(d => !CB.files.peek(d.path))) setNotice(el);
  }

  // ---------------------------------------------------------------- events

  function emitActive() {
    const g = activeGroup(), t = g && g.active;
    const sig = (g ? g.id : '') + '|' + (t ? t.key : '');
    if (sig === P.emitted) return;
    P.emitted = sig;
    CB.emit('active', { path: t ? t.path : null, kind: t ? t.kind : null, group: g ? g.id : null });
  }

  // emitCaret reports the caret of a group's visible tab: its editor's, or for a review tab the
  // diff editor's file side. Not while a file tab's model is still loading.
  function emitCaret(g) {
    const t = g.active;
    if (!t || (t.kind === 'file' && !(t.file && g.editor.getModel() === t.file.model))) return;
    const ed = t.kind === 'file' ? g.editor : activeEditorOf(g), pos = ed && ed.getModel() ? ed.getPosition() : null;
    if (pos) CB.emit('caret', { path: t.path, kind: t.kind, group: g.id, line: pos.lineNumber - 1, col: pos.column - 1 });
  }

  function emitGroups() { CB.emit('groups', { count: P.groups.size, active: P.active }); }

  CB.on('file-dirty', d => {
    for (const t of allTabs()) if (t.path === d.path && d.dirty) t.preview = false; // an edited preview tab stays
    renderPath(d.path);
  });
  CB.on('file-saved', d => renderPath(d.path));
  CB.on('file-reloaded', d => renderPath(d.path));
  CB.on('file-conflict', d => {
    for (const g of P.groups.values()) if (g.active && g.active.kind === 'file' && g.active.path === d.path) renderBanner(g);
    renderPath(d.path);
  });
  CB.on('diagnostics', d => {
    const had = (errorCounts.get(d.path) || 0) > 0;
    if (d.errors) errorCounts.set(d.path, d.errors); else errorCounts.delete(d.path);
    if (had !== d.errors > 0) renderPath(d.path);
  });
  CB.on('changes', renderAllSoon);
  CB.on('crew-activity', renderAllSoon);
  // A model went away under a tab (another module disposed it): the tab loads it again when shown.
  CB.on('file-disposed', d => {
    for (const g of P.groups.values()) for (const t of g.tabs) {
      if (t.path !== d.path || t.kind !== 'file') continue;
      t.file = null;
      t.release = null;
      if (g.active === t) setTimeout(() => { if (alive(g, t) && g.active === t && !g.editor.getModel()) show(g, t, { focus: false, activate: false }).catch(() => {}); }, 0);
    }
  });
  addEventListener('pagehide', () => persist());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persist(); });

  // Alt+W closes the active tab, in editors too (Cmd+W belongs to the browser), and Alt+Shift+T opens
  // the tab closed last again, as the tab menu says, wherever the focus is (Z7-23). Neither in
  // terminals, dialogs, the dashboard, or fields that type text, Monaco's find and rename boxes included.
  const closeKey = e => tabChord(e, 'KeyW', false);
  const reopenKey = e => tabChord(e, 'KeyT', true);
  function tabChord(e, code, shift) {
    if (e.code !== code || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey !== shift || !P.ready) return false;
    const el = e.target;
    if (document.querySelector('.modal') || (typeof dashShown === 'function' && call(dashShown))) return false;
    if (!el || !el.closest) return true;
    if (el.closest('[data-own-keys], .find-widget, .rename-box, .quick-input-widget, .suggest-widget')) return false;
    if (el.closest('input, textarea, select, [contenteditable="true"]') && !(CB.editor && CB.editor.keyScope(el))) return false;
    return true;
  }
  if (Array.isArray(CB.chords)) CB.chords.push({ match: closeKey, run: () => { closeActive(); } }, { match: reopenKey, run: () => { reopenClosed(); } });

  // Editor actions: in every group's F1 palette, with their keys while an editor's text has focus,
  // not its find or rename box, the Go to line box or the palette, which keep their keys.
  function registerActions() {
    const K = monaco.KeyMod, C = monaco.KeyCode;
    const act = (id, label, run, keybindings) => CB.editor.addAction({ id, label, keybindings, keybindingContext: 'editorTextFocus',
      run: ed => { const g = groupOfEditor(ed) || activeGroup(); return g ? run(g) : undefined; } });
    act('cb.closeTab', 'Close tab', g => (g.active ? closeTabs(g.id, [g.active.key], { focus: true }) : undefined), [K.Alt | C.KeyW]);
    act('cb.reopenClosedTab', 'Reopen closed tab', () => reopenClosed(), [K.Alt | K.Shift | C.KeyT]);
    act('cb.splitRight', 'Split right', g => split(g.id, 'right'), [K.WinCtrl | C.Backslash]);
    act('cb.splitDown', 'Split down', g => split(g.id, 'down'), [K.WinCtrl | K.Shift | C.Backslash]);
    act('cb.splitMoveRight', 'Split and move right', g => split(g.id, 'right', { move: true }));
    act('cb.splitMoveDown', 'Split and move down', g => split(g.id, 'down', { move: true }));
    act('cb.moveToOppositeGroup', 'Move tab to opposite group', g => (g.active ? moveTabTo(g, g.active, opposite(g)) : undefined));
    act('cb.unsplit', 'Unsplit', g => unsplit(g));
    act('cb.nextGroup', 'Next editor group', () => focus('next'), [K.WinCtrl | K.Alt | C.Period]);
    act('cb.prevGroup', 'Previous editor group', () => focus('prev'), [K.WinCtrl | K.Alt | C.Comma]);
    act('cb.pinTab', 'Pin or unpin tab', g => (g.active ? pin(g.active) : undefined));
  }

  function init() {
    if (P.ready) return;
    P.ready = true;
    registerActions();
    // a review tab's diff editor belongs to review.js: its caret moves reach cb:caret through here
    monaco.editor.onDidCreateEditor(ed => ed.onDidChangeCursorPosition(() => {
      const g = groupOfEditor(ed);
      if (!g || !g.active || g.active.kind !== 'review' || activeEditorOf(g) !== ed) return;
      if (g === activeGroup()) emitCaret(g);
      schedulePersist();
    }));
    if (!P.groups.size) fresh();
  }
  CB.monaco.then(init, () => { /* editor.js reports it */ });

  // ---------------------------------------------------------------- public API

  function publicGroup(g) {
    if (!g) return null;
    return { id: g.id, el: g.el, editor: g.editor, tools: g.tools, active: g.active ? g.active.path : null, activeKind: g.active ? g.active.kind : null,
      tabs: g.tabs.map(t => ({ path: t.path, kind: t.kind, key: t.key, pinned: t.pinned, preview: t.preview, dirty: isDirty(t) })) };
  }

  function editorFor(path) {
    const a = activeGroup();
    if (a && a.active && a.active.path === path) return activeEditorOf(a);
    for (const g of ordered()) if (g.active && g.active.path === path) return activeEditorOf(g);
    return null;
  }

  CB.groups = {
    active: () => publicGroup(activeGroup()),
    activePath: () => { const g = activeGroup(); return g && g.active ? g.active.path : null; },
    activeKind: () => { const g = activeGroup(); return g && g.active ? g.active.kind : null; },
    activeEditor: () => activeEditorOf(activeGroup()),
    list: () => ordered().map(publicGroup),
    open,
    // keepActive keeps the active tab open when it is a preview: a double click on the row that opened it
    keepActive: () => { const g = activeGroup(); if (g && g.active) keep(g.active); },
    closeTabs,
    closeActive,
    split,
    focus,
    forEachEditor: fn => { for (const g of ordered()) fn(g.editor, publicGroup(g)); },
    reset,
    restore,
    persist,
    forget: pid => { store.set('layout.' + pid, null); },
    savedSpot: pid => gu.savedSpot(store.get('layout.' + pid, null)),
    editorFor,
    groupOf: x => publicGroup(groupOfAny(x)),
    isOpen: (path, kind) => allTabs().some(t => t.path === path && (!kind || t.kind === kind)),
    keep: (path, kind = 'review') => { for (const t of allTabs()) if (t.path === path && t.kind === kind) keep(t); },
    pin: (groupId, path, on, kind = 'file') => { const g = P.groups.get(groupId), t = g && tabOf(g, gu.tabKey(path, kind)); if (t) pin(t, on == null ? !t.pinned : !!on); },
    reopenClosed,
    closedCount: () => closed.length,
    layout: layoutAll,
    aside,
    tabMenu: (groupId, path, x, y, kind = 'file') => { const g = P.groups.get(groupId), t = g && tabOf(g, gu.tabKey(path, kind)); return t ? tabMenu(g, t, x, y) : undefined; },
  };

  // Every Monaco jump (Ctrl/Cmd+Click, Go to Definition, peek's open, references, links) lands here.
  CB.open = (path, opts) => open(path, opts);
})();
