'use strict';
// pane.js: CB.pane, the behaviour every pane shares (Rule 0.7), on paneutil.js's markup and
// pane.css. rows(root, opts) is the one row: a click or Enter opens it in place, J / K (and the
// arrows) move, Esc closes or goes back, ⌘↵ is the action, [ ] step the tabs, / opens the filter
// field, and a right click is the same menu as the row's ⋯ (CB.menu). bar(root, opts) runs the
// toolbar: its filter chips, the Filter menu they fold into when narrow, and the search icon that
// opens a field over the line. stack(host) is the push / back stack of a pane (D42): a pushed view
// takes the pane's place under its back line, Esc or ⌫ returns to what pushed it. busy(root, on)
// shows the refresh hairline. waiting(key, repaint) / answered(key) time a first load's stages
// (paneutil.loading). None of it refreshes on a key: Refresh is in the slot head's ⋯.

(() => {
  const U = paneutil;
  const ROWS = '.pa-row, .pa-mr';
  const inField = t => !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]'));
  // a row in a folded <details> is laid out (its body only skips painting): it is not shown
  // a row shows unless a closed fold holds it; a closed fold's own line (its summary) shows
  const folded = el => { const d = el.closest('details:not([open])'); return !!d && !(el.matches('summary') && el.parentElement === d && !d.parentElement.closest('details:not([open])')); };
  const shownRows = (root, sel) => [...root.querySelectorAll(sel)].filter(el => el.offsetParent !== null && !folded(el));
  const focusOf = el => (el.matches('.pa-row') ? el.querySelector('.tp-cr') || el : el);

  // framed runs fn on the next frame, once however often it is asked before then: a ResizeObserver's
  // callback that measures and redraws inside its own delivery ends in "ResizeObserver loop completed
  // with undelivered notifications".
  const framed = fn => { let pending = 0; return () => { if (pending) return; pending = requestAnimationFrame(() => { pending = 0; fn(); }); }; };

  // rows runs the shared row on root. opts: row (the rows' selector), open(el, e) on a click, Enter
  // or Space, close() answering whether something closed (Esc), select(el) as J / K land on a row,
  // menu(el) answering the row's items (right click, the context-menu key and its [data-pa="more"]),
  // action(el) for ⌘↵, tab(dir) for [ and ], filter() for /, reach(how, el) before J / K move, skip(e) for the events that are not the
  // list's (a pushed view's), group (a selector) for the lists under root that are each their own Tab
  // stop. A handler left out leaves its key alone.
  function rows(root, opts = {}) {
    const sel = opts.row || ROWS;
    const rowAt = t => (t && t.closest ? t.closest(sel) : null);
    const current = () => rowAt(document.activeElement) || root.querySelector(`:is(${sel}).sel, :is(${sel})[data-open]`);
    const go = how => {
      // reach(how, el) lets a list that draws only part of its rows (Comments, perf #7) draw the ones the move goes to
      if (opts.reach) opts.reach(how, current());
      const all = shownRows(root, sel), at = U.move(all.length, all.indexOf(current()), how), el = all[at];
      if (!el) return false;
      rove(el);
      focusOf(el).focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest' });
      if (opts.select) opts.select(el);
      return true;
    };
    // rove keeps the list one Tab stop (the same as Home's rows): the row the arrows are on, else
    // the open or selected one, else the first. Tab from it reaches that row's own buttons, then
    // leaves the list; every other row and its buttons are reached with the arrows.
    const INNER = 'button, a[href], summary, [tabindex]';
    function rove(to) {
      // a list drawn while its pane is hidden has no row showing yet: its rows as they will show
      const seen = shownRows(root, sel), all = seen.length ? seen : [...root.querySelectorAll(sel)].filter(el => !folded(el) && !el.closest('[hidden]'));
      // opts.group names the lists inside root (a pane of several): each is its own Tab stop
      const groupOf = r => (opts.group ? r.closest(opts.group) : null) || root, cur = current(), keeps = new Map();
      for (const r of all) { const g = groupOf(r); if (!keeps.has(g) || r === to || (r === cur && keeps.get(g) !== to)) keeps.set(g, r); }
      for (const r of all) {
        const f = focusOf(r), on = keeps.get(groupOf(r)) === r;
        if (f.tabIndex !== (on ? 0 : -1)) f.tabIndex = on ? 0 : -1;
        for (const b of r.querySelectorAll(INNER)) if (b !== f && !b.closest('.pa-detail, .tp-crx') && rowAt(b) === r && b.tabIndex !== (on ? 0 : -1)) b.tabIndex = on ? 0 : -1;
      }
    }
    let roving = false;
    const roveSoon = () => { if (roving) return; roving = true; queueMicrotask(() => { roving = false; rove(); }); };
    new MutationObserver(roveSoon).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden'] });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(roveSoon).observe(root);
    root.addEventListener('focusin', e => { const el = rowAt(e.target); if (el && root.contains(el) && !skip(e)) rove(el); });
    roveSoon();
    const menuAt = (el, x, y, anchor) => {
      const items = opts.menu ? opts.menu(el) : null;
      if (!items || !items.length || !CB.menu) return false;
      if (anchor) CB.menu.openAt(anchor, items); else CB.menu.open(x, y, items);
      return true;
    };
    const skip = e => !!opts.skip && opts.skip(e);
    root.addEventListener('click', e => {
      if (skip(e)) return;
      const more = e.target.closest('[data-pa="more"]'), el = rowAt(e.target);
      if (!el || !root.contains(el)) return;
      if (more) { e.preventDefault(); e.stopPropagation(); menuAt(el, 0, 0, more); return; }
      if (e.target.closest('a[href], input, textarea, select, video[controls]') || (e.target.closest('button') && !e.target.closest('[data-pa="row"]'))) return;
      if (el.matches('.pa-row') && !e.target.closest('[data-pa="row"]')) return;
      if (opts.open) opts.open(el, e);
    });
    root.addEventListener('contextmenu', e => {
      const el = rowAt(e.target);
      if (!skip(e) && el && root.contains(el) && !inField(e.target) && menuAt(el, e.clientX, e.clientY)) e.preventDefault();
    });
    root.addEventListener('keydown', e => {
      if (e.defaultPrevented || skip(e)) return;
      const action = U.rowKey(e, { field: inField(e.target) }), el = current();
      const done = ({
        next: () => go('next'), prev: () => go('prev'), first: () => go('first'), last: () => go('last'),
        open: () => { if (!el || !opts.open || e.target.closest('button:not([data-pa="row"]), a[href], summary')) return false; opts.open(el, e); return true; },
        close: () => !!opts.close && opts.close() !== false,
        action: () => !!opts.action && !!el && opts.action(el) !== false,
        menu: () => { if (!el) return false; const r = focusOf(el).getBoundingClientRect(); return menuAt(el, r.left + 24, r.bottom); },
        prevTab: () => !!opts.tab && opts.tab(-1) !== false, nextTab: () => !!opts.tab && opts.tab(1) !== false,
        filter: () => !!opts.filter && opts.filter() !== false,
      }[action] || (() => false))();
      if (done) { e.preventDefault(); e.stopPropagation(); }
    });
    return { go, current };
  }

  // bar runs a pane's toolbar (paneutil.bar) wherever it is drawn under root: filter(id) as a chip is
  // picked, there or in the Filter menu the chips fold into, search(text) as the field changes.
  function bar(root, { filter, search, attr = 'data-pa-fc' } = {}) {
    const key = attr.replace(/^data-/, '').replace(/-(\w)/g, (_, c) => c.toUpperCase());
    const openSearch = () => {
      const b = root.querySelector('.pa-bar'), field = b && b.querySelector('[data-pa="search-field"]');
      if (!field) return false;
      b.setAttribute('data-search', '');
      field.focus();
      field.select();
      return true;
    };
    const closeSearch = b => { const field = b.querySelector('[data-pa="search-field"]'); if (field && !field.value) b.removeAttribute('data-search'); };
    root.addEventListener('click', e => {
      const chip = e.target.closest(`.pa-bar [${attr}]`);
      if (chip && !chip.disabled) { if (filter) filter(chip.dataset[key]); return; }
      const fold = e.target.closest('.pa-bar [data-pa="filters"]');
      if (fold) {
        const chips = [...fold.parentElement.querySelectorAll(`[${attr}]`)];
        CB.menu.openAt(fold, chips.map(c => ({ html: `<span class="mcheck">${c.getAttribute('aria-pressed') === 'true' ? '✓' : ''}</span><span>${U.esc(c.firstChild ? c.firstChild.textContent : c.textContent)}</span>`
          + `${c.querySelector('em') ? `<span class="mhint">${U.esc(c.querySelector('em').textContent)}</span>` : ''}`, disabled: c.disabled, action: () => filter && filter(c.dataset[key]) })));
        return;
      }
      if (e.target.closest('.pa-bar [data-pa="search"]')) openSearch();
    });
    root.addEventListener('input', e => { if (e.target.matches('.pa-bar [data-pa="search-field"]') && search) search(e.target.value); });
    root.addEventListener('focusout', e => { if (e.target.matches('.pa-bar [data-pa="search-field"]')) closeSearch(e.target.closest('.pa-bar')); });
    root.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !e.target.matches('.pa-bar [data-pa="search-field"]')) return;
      e.preventDefault();
      e.stopPropagation();
      const b = e.target.closest('.pa-bar');
      if (e.target.value) { e.target.value = ''; if (search) search(''); return; }
      b.removeAttribute('data-search');
      const to = root.querySelector('.pa-mr.sel, .pa-row[data-open] .tp-cr, .pa-mr, .pa-row .tp-cr');
      if (to) to.focus({ preventScroll: true });
    });
    return { openSearch };
  }

  // stack is a pane's push / back stack. host() answers the pane's root (.pa), which panes draw anew.
  // push(el, {onPop, onBack, focus}) shows el in the pane's place (class pa-view); pop() goes back to
  // what pushed it and gives it the focus; Esc and ⌫ in a view pop it unless the view took the key,
  // or run onBack for a view that closes itself (and then drops itself: drop(el)).
  function stack(host) {
    const views = [];
    const root = () => (typeof host === 'function' ? host() : host);
    const sync = () => { const r = root(); if (r) { if (views.length) r.setAttribute('data-pa-view', String(views.length)); else r.removeAttribute('data-pa-view'); } };
    const top = () => views[views.length - 1] || null;
    function push(el, { onPop = null, onBack = null, focus = true } = {}) {
      const r = root();
      if (!r) return null;
      if (top()) top().el.classList.add('hidden');
      const view = { el, onPop, opener: document.activeElement };
      views.push(view);
      el.classList.add('pa-view');
      if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
      r.append(el);
      sync();
      el.addEventListener('keydown', view.key = e => {
        if (e.defaultPrevented || top() !== view) return;
        if ((e.key === 'Escape' || (e.key === 'Backspace' && !inField(e.target))) && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); if (onBack) onBack(); else pop(); }
      });
      if (focus) el.focus({ preventScroll: true });
      return view;
    }
    // remount puts the views back in a root drawn anew.
    function remount() { const r = root(); if (r) for (const v of views) if (v.el.parentElement !== r) r.append(v.el); sync(); }
    function pop({ silent = false } = {}) {
      const view = views.pop();
      if (!view) return false;
      view.el.removeEventListener('keydown', view.key);
      view.el.remove();
      if (top()) top().el.classList.remove('hidden');
      sync();
      if (!silent && view.onPop) view.onPop();
      else if (!silent && view.opener && document.contains(view.opener)) view.opener.focus({ preventScroll: true });
      return true;
    }
    // drop forgets a view removed by its owner.
    function drop(el) { const at = views.findIndex(v => v.el === el); if (at < 0) return; views[at].el.removeEventListener('keydown', views[at].key); views.splice(at, 1); if (top()) top().el.classList.remove('hidden'); sync(); }
    return { push, pop, drop, remount, top, depth: () => views.length };
  }

  // drill is pa-drill (D42, f22rounds): a list whose rows push one detail view inside the pane. In
  // columns (paneutil.colsAt: maximized, docked bottom) nothing is pushed: the list stays at the left with the
  // picked row marked and the detail fills the rest, with no back line; narrower, the detail takes
  // the pane's place under its back line (paneutil.drillCrumb). Esc is the only back key (pushed: back
  // to the list, its scroll and cursor restored; split: the focus goes from the detail to the list),
  // ← → step to the item before and after keeping the view chip, and it is one level deep. The pane
  // puts everything of its list in one child of its root, .pa-drill-list. opts:
  //   root()            the pane's root (.pa), which may be drawn anew
  //   list()            the list's scroller, whose scroll is restored on back
  //   ids()             the items' ids in ← → order
  //   row(id)           the list's row of an item: the cursor returns to it, and it takes .pa-picked
  //   crumb(id)         {back, glyph, name, extra} for the back line
  //   render(id, ctx)   the detail's html under the back line; ctx = {mode, view}. A scroller in it
  //                     marked data-pa-scroll has its scroll kept per item
  //   first(id)         the view chip an item opens on ('' for none)
  //   auto()            the item a split shows unasked (the first, the cursor's)
  //   shown(id, el, ctx) after each draw, to wire what was drawn
  //   esc()             true when Esc closed something of the detail's own first (an open row)
  // It answers {open(id, {view, focus, back}), close(), step(dir), view(v), sync(), current(), mode(),
  // viewOf(id), el()}. sync() is for the pane to call after it redrew its list or its data changed.
  function drill(opts) {
    let st = U.drillReduce(undefined, {}), el = null, origin = null, watched = null, sizer = null;
    const root = () => opts.root();
    const scroller = () => (el ? el.querySelector('[data-pa-scroll]') : null);
    const widthMode = () => { const r = root(), b = r ? r.getBoundingClientRect() : null; return opts.mode ? opts.mode() : b ? U.drillMode(b.width, b.height) : 'push'; };
    const viewOf = id => (st.memo[id] && st.memo[id].view) || (opts.first ? opts.first(id) : '') || '';
    const keep = () => { const sc = scroller(); if (sc && st.open) st = U.drillReduce(st, { type: 'scroll', scroll: sc.scrollTop }); };
    const mark = () => { const r = root(); if (r) for (const x of r.querySelectorAll('.pa-picked')) x.classList.remove('pa-picked'); const row = st.open && opts.row ? opts.row(st.open) : null; if (row) row.classList.add('pa-picked'); };

    function ensure() {
      if (el) return el;
      el = document.createElement('div');
      el.className = 'pa-drill';
      el.tabIndex = -1;
      el.addEventListener('click', e => {
        const b = e.target.closest('button[data-pa-drill]'), chip = e.target.closest('[data-pa-dv]');
        if (b && !b.disabled) { e.stopPropagation(); ({ back, prev: () => step(-1), next: () => step(1) }[b.dataset.paDrill] || (() => {}))(); return; }
        if (chip) { e.stopPropagation(); view(chip.dataset.paDv); }
      });
      el.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        const field = inField(e.target);
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (field) { e.target.blur(); el.focus({ preventScroll: true }); } else if (!(opts.esc && opts.esc())) back(); return; }
        if (field) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { if (step(e.key === 'ArrowLeft' ? -1 : 1)) { e.preventDefault(); e.stopPropagation(); } }
      });
      return el;
    }

    function draw({ enter = false, focus = false } = {}) {
      const r = root();
      if (!r) return;
      if (watched !== r) {
        if (sizer) sizer.disconnect();
        watched = r;
        if (typeof ResizeObserver === 'function') { sizer = new ResizeObserver(framed(() => { if (widthMode() !== st.mode) sync(); })); sizer.observe(r); }
      }
      st = U.drillReduce(st, { type: 'mode', mode: widthMode() });
      if (!st.open) { if (el) el.remove(); r.removeAttribute('data-pa-drill'); mark(); return; }
      const v = ensure(), id = st.open, ctx = { mode: st.mode, view: viewOf(id) };
      const c = opts.crumb ? opts.crumb(id) : {}, at = document.activeElement, had = v.contains(at) ? at : null;
      const hadKey = had && (had.getAttribute('data-pa-dv') || had.getAttribute('data-pa-drill') || (had.closest('[data-id]') || {}).dataset?.id || '');
      v.innerHTML = U.drillCrumb({ back: (origin && origin.label) || c.back, glyph: c.glyph, name: c.name, extra: c.extra, pos: U.drillPos(opts.ids(), id) }) + opts.render(id, ctx);
      if (v.parentElement !== r) r.append(v);
      r.setAttribute('data-pa-drill', st.mode);
      v.classList.toggle('pa-drill-in', enter);
      const sc = scroller(), top = (st.memo[id] || {}).scroll || 0;
      if (sc && top) sc.scrollTop = top;
      mark();
      if (opts.shown) opts.shown(id, v, ctx);
      if (focus) v.focus({ preventScroll: true });
      else if (had && !v.contains(document.activeElement)) {
        const again = hadKey && v.querySelector(`[data-pa-dv="${CSS.escape(hadKey)}"], [data-pa-drill="${CSS.escape(hadKey)}"]:not(:disabled), [data-id="${CSS.escape(hadKey)}"] .tp-cr`);
        (again || v).focus({ preventScroll: true });
      }
    }

    function open(id, { view: v = '', focus = true, auto = false, back: from = null } = {}) {
      if (!id || !opts.ids().includes(id)) return false;
      keep();
      const fresh = !st.open, l = opts.list ? opts.list() : null;
      origin = from;
      st = U.drillReduce(st, { type: 'open', id, auto, view: v, scroll: l ? l.scrollTop : 0 });
      draw({ enter: fresh && widthMode() === 'push', focus });
      return true;
    }
    function close({ focus = true } = {}) {
      if (!st.open) return false;
      keep();
      const { scroll, cursor } = st.list;
      const pushed = st.mode === 'push';
      st = U.drillReduce(st, { type: 'close' });
      origin = null;
      draw();
      const l = opts.list ? opts.list() : null, row = cursor && opts.row ? opts.row(cursor) : null;
      const back = pushed && root() ? root().querySelector(':scope > .pa-drill-list') : null;
      if (back) { back.classList.add('pa-drill-back'); back.addEventListener('animationend', () => back.classList.remove('pa-drill-back'), { once: true }); }
      if (l) l.scrollTop = scroll;
      if (focus && row) { const to = row.matches('button, [tabindex]') ? row : row.querySelector('.tp-cr, button, [tabindex]') || row; to.focus({ preventScroll: true }); }
      if (opts.closed) opts.closed(cursor);
      return true;
    }
    // back is Esc and the back line's ‹: a pushed detail returns to its list (or to the pane it was
    // opened from); a split's hands the focus to the list.
    function back() {
      if (!st.open) return false;
      if (origin && origin.run) { const run = origin.run; close({ focus: false }); run(); return true; }
      if (st.mode === 'split') { const row = opts.row ? opts.row(st.open) : null, to = row && (row.matches('button, [tabindex]') ? row : row.querySelector('.tp-cr, button, [tabindex]')); if (to) to.focus({ preventScroll: true }); return true; }
      return close();
    }
    function step(dir) {
      const to = st.open ? U.drillStep(opts.ids(), st.open, dir) : '';
      if (!to) return false;
      keep();
      st = U.drillReduce(st, { type: 'step', id: to });
      draw({ focus: !el || !el.contains(document.activeElement) });
      const row = opts.row ? opts.row(to) : null;
      if (row && st.mode === 'split') row.scrollIntoView({ block: 'nearest' });
      return true;
    }
    function view(v) {
      if (!st.open || !v || v === viewOf(st.open)) return false;
      st = U.drillReduce(st, { type: 'view', view: v });
      draw();
      return true;
    }
    // sync follows the pane: its list drawn anew, its items changed, its size crossing into columns.
    function sync() {
      keep();
      const m = widthMode();
      st = U.drillReduce(U.drillReduce(st, { type: 'items', ids: opts.ids() }), { type: 'mode', mode: m });
      if (m === 'push' && st.open && st.auto) { st = U.drillReduce(st, { type: 'close' }); origin = null; }
      if (m === 'split' && !st.open) {
        const id = opts.auto ? opts.auto() : opts.ids()[0];
        if (id) st = U.drillReduce(st, { type: 'open', id, auto: true, scroll: 0 });
      }
      draw();
    }
    return { open, close, back, step, view, sync, current: () => st.open, mode: () => st.mode, viewOf, state: () => st, el: () => el };
  }

  const busy = (root, on, opts) => {
    if (!root) return;
    if (on) root.setAttribute('data-busy', ''); else root.removeAttribute('data-busy');
    CB.load.bar(root, !!on, opts);
  };

  // ---- pa-scale (D43, f22plan)

  // scale keeps el.dataset.tier (narrow | medium | short | wide, paneutil.tierOf) in line with el's own
  // size, by a ResizeObserver and the window's resize (the observer alone is not delivered reliably
  // in a headless page); onTier(tier, was) runs as it changes. The layout itself is pane.css's
  // container queries: call this only where the script must know the tier. Answers {tier(), read(),
  // stop()}.
  function scale(el, onTier) {
    const read = () => {
      if (!el || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) return;
      const was = el.dataset.tier || '', tier = U.tierOf(r.width, r.height);
      if (tier === was) return;
      el.dataset.tier = tier;
      if (onTier) onTier(tier, was);
    };
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(framed(read)) : null;
    if (ro) ro.observe(el);
    addEventListener('resize', read);
    read();
    return { tier: () => { read(); return el.dataset.tier || U.tierOf(0, 0); }, read, stop: () => { if (ro) ro.disconnect(); removeEventListener('resize', read); } };
  }
  // tabsFit keeps every tab label of host whole (D-panesB-10 ruling: no tab label is ever cut): when a
  // row of tabs does not fit it steps down, a step at a time, until nothing is cut: 1 the compact
  // words (a tab's short label and count, paneutil.tabs), 2 tighter tabs, 3 the counts of the tabs not
  // shown. A compacted tab keeps its whole words as its accessible name. It reads again as host is
  // drawn again or resized.
  function fitTabs(host) {
    for (const row of host.querySelectorAll('.tp-tabs')) {
      if (!row.getClientRects().length) continue;
      const tabs = [...row.querySelectorAll('.tp-tab')], spans = [...row.querySelectorAll('[data-s]')];
      const words = short => { for (const s of spans) { if (s.dataset.l == null) s.dataset.l = s.textContent; const w = short ? s.dataset.s : s.dataset.l; if (s.textContent !== w) s.textContent = w; } };
      const cut = () => row.scrollWidth > row.clientWidth || tabs.some(t => t.scrollWidth > t.clientWidth);
      row.removeAttribute('data-fit');
      words(false);
      const names = tabs.map(t => { const c = t.querySelector('.tp-c'), n = c ? c.textContent : ''; return `${t.textContent.slice(0, t.textContent.length - n.length).trim()} ${n}`.trim(); });
      let fit = 0;
      while (fit < 3 && cut()) { fit += 1; row.dataset.fit = String(fit); if (fit === 1) words(true); }
      tabs.forEach((t, i) => { if (fit && spans.length) t.setAttribute('aria-label', names[i]); else t.removeAttribute('aria-label'); });
    }
    for (const h of host.querySelectorAll('.tp-head')) fitHead(h);
  }
  // fitHead keeps every word of a pane head whole (K3: a phone's pane cut its key, chip and state word):
  // short of room it gives way a step at a time until nothing in it is cut: 1 the key's compact form
  // (paneutil.head keyShort, its whole words its tooltip), 2 the chip, 3 the age, 4 the state's word,
  // its mark kept, 5 the key's words (its button keeps its icon and caret, the words its name). What
  // gave way is said in the head's tooltip, the state's word in its mark's: down to a 160px pane every
  // part of a head is whole or gone.
  function fitHead(h) {
    if (!h.getClientRects().length) return;
    const k = h.querySelector('.pa-keyt'), box = k && k.closest('.tp-key');
    const chip = h.querySelector(':scope > .tp-chip'), st = h.querySelector(':scope > .tp-status'), age = h.querySelector(':scope > .pa-age');
    if (k && k.dataset.s) {
      if (k.dataset.l == null) k.dataset.l = k.textContent;
      if (k.textContent !== k.dataset.l) k.textContent = k.dataset.l;
      k.removeAttribute('title');
    }
    for (const e of [chip, age]) if (e) delete e.dataset.gone;
    if (k && k.dataset.gone != null) { delete k.dataset.gone; if (box) box.removeAttribute('aria-label'); }
    if (st && st.dataset.bare != null) { delete st.dataset.bare; st.title = st.dataset.tipWas; delete st.dataset.tipWas; if (!st.title) st.removeAttribute('title'); }
    if (h.dataset.tipWas != null) { h.title = h.dataset.tipWas; delete h.dataset.tipWas; if (!h.title) h.removeAttribute('title'); }
    // cut: e's contents pass its content box by any part of a pixel, measured as laid out (the browser
    // draws its ellipsis for a fraction a rounded scrollWidth misses: the PRs head's "3 pull reque…")
    const cut = e => {
      if (!e || !e.getClientRects().length) return false;
      const b = e.getBoundingClientRect(), st = getComputedStyle(e), words = document.createRange();
      words.selectNodeContents(e);
      return words.getBoundingClientRect().right > b.right - parseFloat(st.borderRightWidth) - parseFloat(st.paddingRight) + 0.01;
    };
    const short = () => [k, box, chip, st].some(cut);
    if (!short()) return;
    const gone = [];
    const steps = [
      () => { if (!k || !k.dataset.s) return false; k.textContent = k.dataset.s; k.title = k.dataset.l; return true; },
      () => { if (!chip) return false; chip.dataset.gone = ''; gone.push(chip.textContent); return true; },
      () => { if (!age) return false; age.dataset.gone = ''; gone.push(age.title || age.textContent); return true; },
      () => { if (!st) return false; st.dataset.tipWas = st.title || ''; st.dataset.bare = ''; st.title = st.textContent; return true; },
      () => { if (!k || !(cut(k) || cut(box))) return false; const w = k.dataset.l || k.textContent; k.dataset.gone = ''; gone.unshift(w); if (box) box.setAttribute('aria-label', w); return true; },
    ];
    for (const step of steps) if (step() && !short()) break;
    if (gone.length) { h.dataset.tipWas = h.title || ''; h.title = gone.join(' · '); }
  }
  // counts eases the counts of host's tabs and section heads (MO-panes-1): a pane draws them anew,
  // so each is known by its place (the tab's id, the head's label) and, where its number changed, it
  // cross-fades in tabular figures (CB.motion.count) as the drawing lands; never on the first one
  const COUNTS = '.tp-tab .tp-c, .pa-h > .n, .tp-h > .n';
  function countKey(el) {
    const tab = el.closest('[role="tab"]');
    if (tab) { const a = [...tab.attributes].find(x => /^data-.*tab$/.test(x.name)); return `tab ${a ? a.value : tab.textContent}`; }
    const h = el.parentElement;
    return `h ${h && h.firstChild && h.firstChild.nodeType === 3 ? h.firstChild.textContent : ''}`;
  }
  const countIn = el => { const s = el.firstElementChild && el.firstElementChild.matches('[data-s]') ? el.firstElementChild : el; return { el: s, n: s.dataset.l != null ? s.dataset.l : s.textContent }; };
  // and a state glyph that changes on a tab (a stage's mark) or a row (a verdict, a file ticked
  // reviewed) fades in as the new one (MO-panes-7, 8, 10), each known by its tab's or its row's id
  const GLYPHS = '.tp-tab .pa-g, .pa-row[data-id] > .tp-cr > .pa-g, .tp-crit[data-id] > .tp-cr > .tp-g';
  const glyphKey = g => { const row = g.closest('.pa-row[data-id], .tp-crit[data-id]'); return row && !g.closest('[role="tab"]') ? `r ${row.dataset.list || ''} ${row.dataset.id}` : `g ${countKey(g)}`; };
  // a line's words that change cross-fade (MO-panes-3: a round's fold line, a live round's line),
  // a number in a line counts; and a row new to a list that was there already enters (MO-panes-4:
  // a live round's "so far")
  // (MO-panes-8: a ticket's Activity rows; 9: a QA run's tally; 11: an env's values and its head's
  // chip and state as they arrive)
  const TEXTS = '.pa-rf > summary > .m, .rd-live > span:nth-child(2), .en-row .ev-v, .tp-head .tp-chip, .tp-head .tp-status';
  const NUMS = '.rd-hn, .pl-colold, .qa-tally', ENTERS = '.rd-dsec .pa-row[data-id], .tp-evt';
  const placeKey = el => { const f = el.closest('[data-fold], [data-n], [data-list], [data-j]'); return f ? `${f.dataset.fold || ''}|${f.dataset.n || ''}|${f.dataset.list || ''}|${f.dataset.row || ''}|${f.dataset.j || ''}` : ''; };
  const enterKey = el => el.dataset.id || (el.querySelector('.tp-et') || el).textContent;
  // a segment of a progress bar whose state changes fills to its new colour on the sheet's
  // transition (MO-panes-9, 10): drawn anew, it is put back in its old state for one style read
  const counted = new WeakSet();
  function counts(host) {
    if (!host || counted.has(host) || typeof MutationObserver !== 'function') return;
    counted.add(host);
    let last = null, lastG = null, lastE = new Map(), lastS = new Map(), mo = null;
    const read = () => {
      const now = new Map(), nowG = new Map();
      for (const el of host.querySelectorAll(COUNTS)) { const k = countKey(el); if (!now.has(k)) now.set(k, countIn(el)); }
      for (const el of host.querySelectorAll(NUMS)) { const k = `n ${placeKey(el)}`; if (!now.has(k)) now.set(k, { el, n: el.textContent, num: true }); }
      for (const el of host.querySelectorAll(TEXTS)) { const k = `t ${el.className} ${placeKey(el)}`; if (!now.has(k) && !el.firstElementChild) now.set(k, { el, n: el.textContent, text: true }); }
      const nowE = new Map();
      for (const el of host.querySelectorAll(ENTERS)) { const l = el.parentElement; nowE.set(`${l && l.className} ${enterKey(el)}`, { el, list: l && l.className }); }
      const nowS = new Map();
      for (const seg of host.querySelectorAll('.tp-seg')) [...seg.querySelectorAll(':scope > .tp-segi')].forEach((el, i) => nowS.set(`${placeKey(seg)} ${i}`, { el, st: el.dataset.st || '' }));
      for (const g of host.querySelectorAll(GLYPHS)) { const k = glyphKey(g); if (!nowG.has(k)) nowG.set(k, { el: g, st: g.dataset.st || '' }); }
      // a drawing again with the same number or glyph keeps the node still moving, so a pane drawn
      // twice in a row does not cut its own fade short
      const moving = el => !!el && !!el.getAnimations && el.getAnimations().some(a => a.playState === 'running');
      if (last) {
        for (const [k, c] of now) { const was = last.get(k); if (was && was.n === c.n && was.el !== c.el && moving(was.el)) { c.el.replaceWith(was.el); c.el = was.el; } }
        for (const [k, g] of nowG) { const was = lastG.get(k); if (was && was.st === g.st && was.el !== g.el && moving(was.el)) { g.el.replaceWith(was.el); g.el = was.el; } }
        for (const [k, e] of nowE) { const was = lastE.get(k); if (was && was.el !== e.el && moving(was.el) && was.el.innerHTML === e.el.innerHTML) { e.el.replaceWith(was.el); e.el = was.el; } }
      }
      if (last && CB.motion) {
        for (const [k, c] of now) {
          const was = last.get(k);
          if (!was || was.n === c.n || was.el === c.el) continue;
          c.el.textContent = was.n;
          c.el.setAttribute('data-mo', '');
          if (c.text) CB.motion.text(c.el, c.n, { box: null }); else CB.motion.count(c.el, c.n);
        }
        if (!CB.motion.reduced()) {
          const back = [];
          for (const [k, sg] of nowS) { const was = lastS.get(k); if (was && was.st !== sg.st && was.el !== sg.el) { sg.el.dataset.st = was.st; back.push(sg); } }
          if (back.length) { void host.offsetWidth; for (const sg of back) { getComputedStyle(sg.el).backgroundColor; sg.el.dataset.st = sg.st; } }
        }
        const lists = new Set([...lastE.values()].map(e => e.list));
        for (const [k, e] of nowE) if (!lastE.has(k) && lists.has(e.list)) CB.motion.enter(e.el);
        for (const [k, g] of nowG) {
          const was = lastG.get(k);
          if (was && was.st !== g.st && was.el !== g.el) CB.motion.enter(g.el, { grow: false, dy: 0 });
        }
      }
      last = new Map([...now].map(([k, c]) => [k, { el: c.el, n: c.n }]));
      lastG = new Map([...nowG].map(([k, g]) => [k, { el: g.el, st: g.st }]));
      lastE = nowE;
      lastS = nowS;
      if (mo) mo.takeRecords();
    };
    mo = new MutationObserver(read);
    mo.observe(host, { childList: true, subtree: true, characterData: true });
    read();
  }
  // redraw puts html in host and lets the lists in it move rather than jump (MO-panes-2, 6): each
  // list (lists: their selector) known by its fold's or its own data-fold / data-list is kept as a
  // node, and CB.motion.list moves its kept rows (keyOf, by data-id), brings the new in and lets the
  // gone leave as ghosts that close. Nothing moves on a list's first drawing, or when fresh (another
  // page: a tab, a workspace).
  const listKey = el => { const f = el.closest('[data-fold], [data-list]'); return f ? `${f.dataset.fold || ''}|${f.dataset.list || ''}` : ''; };
  const rowKey = c => (c.dataset && c.dataset.id) || '';
  function redraw(host, html, { lists = '.pa-rfb', keyOf = rowKey, fresh = false } = {}) {
    const olds = new Map(), motion = CB.motion && host.firstChild && !fresh;
    if (motion) for (const el of host.querySelectorAll(lists)) { const k = listKey(el); if (k && !olds.has(k)) olds.set(k, el); }
    if (!olds.size) { host.innerHTML = html; for (const el of host.querySelectorAll(lists)) el.setAttribute('data-mo', ''); return; }
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    for (const nb of tpl.content.querySelectorAll(lists)) {
      const ob = olds.get(listKey(nb));
      if (!ob) { nb.setAttribute('data-mo', ''); continue; }
      olds.delete(listKey(nb));
      CB.motion.list(ob, () => ob.replaceChildren(...nb.childNodes), keyOf);
      for (const a of [...ob.attributes]) if (a.name !== 'data-mo' && a.name !== 'style' && !nb.hasAttribute(a.name)) ob.removeAttribute(a.name);
      for (const a of [...nb.attributes]) if (a.name !== 'style') ob.setAttribute(a.name, a.value);
      ob.setAttribute('data-mo', '');
      nb.replaceWith(ob);
    }
    host.replaceChildren(...tpl.content.childNodes);
  }
  // fitTags fits a row's tag chip (paneutil.tagChip) without cutting its words to "Di…"
  // (r20fable-5): one that cannot show them whole is its kind's colour dot, its words in its tooltip
  // and name; one that has no room for even the dot goes. tagsFit keeps host's chips fitted as it is
  // drawn and as its width changes.
  function fitTags(host) {
    const tags = host ? [...host.querySelectorAll('.pa-tag')] : [];
    for (const t of tags) t.classList.remove('pa-tag-dot-only', 'pa-tag-gone');
    const cut = t => t.clientWidth > 0 && t.scrollWidth > t.clientWidth + 1;
    const dots = tags.filter(cut);
    for (const t of dots) t.classList.add('pa-tag-dot-only');
    const gone = dots.filter(t => t.getBoundingClientRect().width < 15);
    for (const t of gone) t.classList.add('pa-tag-gone');
    fitPlaces(host);
  }
  // fitPlaces marks a heading's place whose last word found no room beside its head (paneutil
  // placeCell, pane.css .fw): the word is on the hidden line, so the head says it is cut (end).
  function fitPlaces(host) {
    for (const f of host ? host.querySelectorAll('.pa-pl > .f.fw') : []) {
      f.classList.remove('end');
      const h = f.firstElementChild, t = f.lastElementChild;
      if (h && t && h.offsetParent && t.offsetTop > h.offsetTop) f.classList.add('end');
    }
  }
  // The fit runs as its triggers come, not on a later frame: rows drawn (a MutationObserver's
  // microtask), the window resized (its event) and the host resized (its ResizeObserver), so nothing
  // reads the rows between their drawing and their fit. tagsSettled() fits every host again now, from
  // the rows as they are laid out at this moment, and resolves once every chip is fitted: the done
  // signal a test waits on. It fits whatever changed the rows, a trigger seen or not (a class, a
  // tier, a focus ring: no childList record and the host as wide as before).
  const TAG_HOSTS = new Set();
  function tagsFit(host) {
    if (!host) return;
    let mo = null;
    const run = () => { if (mo) mo.takeRecords(); if (host.isConnected) fitTags(host); };
    if (typeof MutationObserver === 'function') { mo = new MutationObserver(run); mo.observe(host, { childList: true, subtree: true }); }
    if (typeof ResizeObserver === 'function') new ResizeObserver(run).observe(host);
    addEventListener('resize', run);
    host.addEventListener('toggle', run, true);
    TAG_HOSTS.add({ host, settle: run });
    run();
  }
  const tagsSettled = () => { for (const h of TAG_HOSTS) h.settle(); return Promise.resolve(); };
  // FITS counts the fits tabsFit ran (CB.pane.fits()): a test's measure that a pane's body costs none
  let FITS = 0;
  function tabsFit(host) {
    if (!host) return;
    counts(host);
    // a drawing is fitted before it is painted, never a frame later (pkflash): a MutationObserver's
    // callback runs as a microtask of whatever drew it (a task, a frame's callback), the
    // ResizeObserver's after the frame's layout, before its paint; fitTabs changes nothing of host's
    // own box, so the observer's delivery ends there. Only the heads and rows of tabs are read again: a
    // drawing that adds one or changes what is in one (shape), or its words changed in place, an age or
    // a state word, or a part's fit taken off by a redraw that patches the head's parts in place
    // (data-gone, data-bare: Stacks, w118b) (words: on the heads and rows themselves). The pane's
    // body, its rows' clocks and words, never costs a fit. The words fitTabs puts back are its own
    // changes, not a drawing to read.
    const HEADS = '.tp-head, .tp-tabs';
    let shape = null, words = null;
    const watch = () => { if (!words) return; words.disconnect(); for (const e of host.querySelectorAll(HEADS)) words.observe(e, { characterData: true, subtree: true, attributes: true, attributeFilter: ['data-gone', 'data-bare'] }); };
    const run = () => { if (host.isConnected) { FITS += 1; fitTabs(host); } if (shape) shape.takeRecords(); if (words) words.takeRecords(); watch(); };
    const holds = n => n.nodeType === 1 && (n.matches(HEADS) || !!n.querySelector(HEADS));
    const drawn = rs => rs.some(r => !!r.target.closest(HEADS) || [...r.addedNodes].some(holds));
    if (typeof MutationObserver === 'function') {
      shape = new MutationObserver(rs => { if (drawn(rs)) run(); });
      shape.observe(host, { childList: true, subtree: true });
      words = new MutationObserver(run);
    }
    if (typeof ResizeObserver === 'function') new ResizeObserver(run).observe(host);
    addEventListener('resize', run);
    if (document.fonts) document.fonts.addEventListener('loadingdone', run);
    run();
  }

  // summary registers a pane's collapsed line (fn() answering it from the pane's own state) under its
  // pane id; summaryOf(id) answers it for the strip icon's tooltip (shell.js) and a collapsed head.
  const summary = (name, fn) => U.summary(name, fn);
  const summaryOf = name => U.summaryOf(name);


  // words is a comment's words, or the agent's answer to it, rendered (D-panesA-6): markdown.js's
  // sanitized mdCommentFragment (web links in a new tab, only attachment images), the same in
  // Comments, Rounds and Plan. A row's one line is paneutil.leadLine's; a document keeps its own
  // renderer. Without the renderer the words are text.
  function words(md) {
    const text = String(md == null ? '' : md);
    if (!text.trim()) return '';
    const box = document.createElement('div');
    box.className = 'cm-words';
    if (typeof mdCommentFragment === 'function') { box.classList.add('cm-md'); box.append(mdCommentFragment(text)); } else box.textContent = text;
    return box.outerHTML;
  }

  // reveal is "a click just goes there" (Rule 0.6) for every pane: it brings the editor out from under
  // a maximized pane (app.js revealEditor) and then runs go, which opens the file or the diff at the
  // spot. Every row that shows a thing in the editor goes through it, so no pane can open a file
  // behind itself.
  function reveal(go) {
    if (typeof revealEditor === 'function') revealEditor();
    return typeof go === 'function' ? go() : undefined;
  }

  // Motion (Rule 0.9), once for every pane: a pane that comes into view grows its bars in, and one
  // that is maximized or restored fades in at its new size. Both are a mark on the pane's body for
  // the length of the animation (pane.css), and neither runs under prefers-reduced-motion.
  const MOTION = { grow: 320, fade: 180 };
  const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const timers = new WeakMap();
  function mark(body, name) {
    if (!body || still()) return;
    const attr = `data-pa-${name}`, key = timers.get(body) || {};
    clearTimeout(key[name]);
    body.setAttribute(attr, '');
    key[name] = setTimeout(() => body.removeAttribute(attr), MOTION[name] + 40);
    timers.set(body, key);
  }
  const bodies = () => [...document.querySelectorAll('.rp-body:not(.hidden)')].filter(b => (b.matches('.pa') || b.querySelector('.pa')) && b.getClientRects().length > 0);
  let seen = new Set(), maxed = '';
  function motion() {
    const now = bodies(), max = ['left', 'right', 'bottom'].filter(s => CB.panes && CB.panes.maximized(s)).join(',');
    for (const b of now) { if (max !== maxed) mark(b, 'fade'); else if (!seen.has(b)) mark(b, 'grow'); }
    seen = new Set(now);
    maxed = max;
  }
  // marked before the next paint (W58-10: a frame later, the bars drew whole once and then grew from
  // nothing); a body not laid out yet by then is marked on the frame
  if (CB.on) for (const ev of ['pane', 'pane-max']) CB.on(ev, () => { queueMicrotask(motion); requestAnimationFrame(motion); });

  // waiting is the one clock of a first load (the one answer state, D-help-1): the first call for key
  // starts it and repaints at each stage of paneutil.WAIT (the skeleton, "Still loading…", Try
  // again), and at the skeleton asks whether the server is there at all (CB.reach.check); a later
  // call answers the same record, so a repaint may call it freely. answered(key) stops it, on any
  // answer (ok, error or out of reach). A view sets no timer of its own for this. waited never reads
  // less than the stage whose timer fired: Chrome may fire a 300 ms timer with Date.now 299 ms on,
  // which would paint the skeleton's stage as the quiet one and show nothing until "Still loading…".
  const waits = new Map();
  function waiting(key, repaint) {
    let w = waits.get(key);
    if (w) { w.repaint = repaint || w.repaint; return w; }
    const since = Date.now();
    w = { since, reached: 0, waited: () => Math.max(Date.now() - since, w.reached), repaint, timers: [] };
    w.timers = Object.values(U.WAIT).map(ms => setTimeout(() => {
      if (waits.get(key) !== w) return;
      w.reached = ms;
      if (ms === U.WAIT.skeleton && CB.reach && CB.reach.check) CB.reach.check();
      if (typeof w.repaint === 'function') w.repaint();
    }, ms));
    waits.set(key, w);
    return w;
  }
  function answered(key) {
    const w = waits.get(key);
    if (!w) return;
    w.timers.forEach(clearTimeout);
    waits.delete(key);
  }

  window.CB.pane = { rows, bar, stack, drill, busy, scale, summary, summaryOf, reveal, words, tabsFit, fitTabs, fits: () => FITS, tagsFit, fitTags, tagsSettled, counts, redraw, waiting, answered, util: U };
})();
