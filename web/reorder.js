'use strict';
// reorder.js: CB.reorder, the one way a list on the page is put in the user's own order. A list
// registers its items (a selector, an id for each); from then on an item drags to another place in
// its list once the pointer has moved a few px (a press without that travel is still a click), with
// a ghost under the pointer and a line where it would land; Esc lets go of it. Alt+Up/Down (or
// Left/Right) moves the focused item one place, and a right-click on an item that has no menu of
// its own offers Move up and Move down. The order is kept under ui.order.<list> (orderutil.js): an
// item the list gains goes last, one it loses is left out. Lists that share a key share the order
// (the Home tab row and the anvil's card). A list whose items also dock (dock.js: a strip's icons,
// a pane head's tabs) reorders only while the pointer is over the list itself; anywhere else the
// drag is dock.js's. Settings › Layout › Reset order (CB.reorder.reset) forgets every order.
(() => {
  const CB = window.CB;
  const O = orderutil;
  const lists = new Map();
  let drag = null; // {list, el, id, x0, y0, on, pool, boxes, index, inside, ghost, line}
  let lastInside = false;
  const GHOST_DX = 10, GHOST_DY = 12;

  const keyOf = l => O.keyOf(typeof l.key === 'function' ? l.key() : l.key);
  const savedOf = l => O.clean(CB.prefs.get(keyOf(l), []));
  const itemsOf = l => [...document.querySelectorAll(l.selector)].filter(el => !l.filter || l.filter(el));
  const groupOf = (l, el) => (l.group ? String(l.group(el)) : '');
  const seen = el => !!el && el.getClientRects().length > 0;
  const boxOf = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };

  // listOf finds the registered list an element is an item of: {list, el}.
  function listOf(target) {
    if (!(target instanceof Element)) return null;
    for (const l of lists.values()) {
      const el = target.closest(l.selector);
      if (el && (!l.filter || l.filter(el)) && l.idOf(el)) return { list: l, el };
    }
    return null;
  }

  // peers are the items an item trades places with, in the order they show: its list's, or its
  // group's in a grouped list. A list placed by CSS order (place: 'order') keeps its markup as it
  // is, so its items are read in the kept order.
  function peers(l, el) {
    const mine = itemsOf(l).filter(x => groupOf(l, x) === groupOf(l, el));
    if (l.place !== 'order') return mine;
    const kept = O.merge(savedOf(l), mine.map(l.idOf));
    return mine.sort((a, b) => kept.indexOf(l.idOf(a)) - kept.indexOf(l.idOf(b)));
  }

  // applyOrder places a list's items by CSS order, where they sit in more than one box of one row
  // (the header's second line): nothing moves in the markup. host() is told whether an order is kept.
  function applyOrder(l) {
    const items = itemsOf(l), ids = items.map(l.idOf), has = new Set(ids), on = savedOf(l).some(id => has.has(id));
    const kept = O.merge(savedOf(l), ids);
    for (const el of items) el.style.order = on ? String(kept.indexOf(l.idOf(el)) + 1) : '';
    const host = l.host && l.host();
    if (host) host.toggleAttribute('data-ordered', on);
  }

  // apply puts a list's items in the kept order on the page, each group in its own places.
  function apply(name) {
    const l = lists.get(name);
    if (!l) return;
    if (l.place === 'order') { applyOrder(l); return; }
    const items = itemsOf(l);
    if (items.length < 2) return;
    const saved = savedOf(l), byGroup = new Map();
    for (const el of items) byGroup.set(groupOf(l, el), [...(byGroup.get(groupOf(l, el)) || []), el]);
    const next = new Map();
    for (const group of byGroup.values()) {
      const order = O.merge(saved, group.map(l.idOf));
      const sorted = [...group].sort((a, b) => order.indexOf(l.idOf(a)) - order.indexOf(l.idOf(b)));
      group.forEach((el, i) => next.set(el, sorted[i]));
    }
    if (items.every(el => next.get(el) === el)) return;
    const focused = document.activeElement;
    const marks = items.map(el => { const m = document.createComment(''); el.replaceWith(m); return m; });
    items.forEach((el, i) => marks[i].replaceWith(next.get(el)));
    if (focused && items.includes(focused)) focused.focus();
  }

  // order is ids in the order list name keeps; sort puts entries in it (idOf(entry) their id).
  const order = (name, ids) => O.merge(CB.prefs.get(O.keyOf(name), []), ids);
  function sort(name, entries, idOf = x => x.id) {
    const kept = order(name, entries.map(idOf));
    return [...entries].sort((a, b) => kept.indexOf(idOf(a)) - kept.indexOf(idOf(b)));
  }
  const arranged = (name, entries, idOf, isSep) => O.arranged(entries, CB.prefs.get(O.keyOf(name), []), idOf, isSep);

  // commit keeps the order next for the item's peers and redraws every list that shares the key.
  function commit(l, el, next) {
    const key = keyOf(l), id = l.idOf(el);
    CB.prefs.set(key, O.resave(CB.prefs.get(key, []), next));
    for (const other of lists.values()) {
      if (keyOf(other) !== key) continue;
      apply(other.name);
      if (other.changed) other.changed();
    }
    CB.emit('order', { list: key.slice(O.PREFIX.length), id });
  }

  // move steps an item one place up (-1) or down (1) among the ones shown; false when it cannot.
  function move(l, el, by) {
    const shown = peers(l, el).filter(seen), ids = shown.map(l.idOf), id = l.idOf(el);
    if (!O.canStep(ids, id, by)) return false;
    const all = peers(l, el).map(l.idOf), to = ids[ids.indexOf(id) + by];
    const next = by < 0 ? O.moved(all, id, to) : O.moved(all, id, all[all.indexOf(to) + 1] == null ? null : all[all.indexOf(to) + 1]);
    commit(l, el, next);
    const now = itemsOf(l).find(x => l.idOf(x) === id);
    if (now && now.focus && now !== document.activeElement && now.tabIndex >= 0) now.focus();
    return true;
  }

  // ---- dragging

  function begin() {
    const { list: l, el } = drag;
    drag.on = true;
    drag.pool = peers(l, el).filter(seen);
    drag.boxes = drag.pool.map(boxOf);
    const r = el.getBoundingClientRect();
    drag.ghost = el.cloneNode(true);
    drag.ghost.removeAttribute('id');
    drag.ghost.classList.add('ro-ghost');
    Object.assign(drag.ghost.style, { width: r.width + 'px', height: r.height + 'px' });
    drag.dx = drag.x0 - r.left;
    drag.dy = drag.y0 - r.top;
    drag.line = document.createElement('div');
    drag.line.className = 'ro-line';
    drag.line.hidden = true;
    document.body.append(drag.ghost, drag.line);
    document.body.classList.add('reordering');
    el.classList.add('ro-src');
    if (CB.shell && CB.shell.pop) CB.shell.pop.hide();
  }

  function over(x, y) {
    const { list: l, el, pool, boxes } = drag;
    drag.inside = l.docks ? O.within(boxes, x, y, l.axis, 12, 8) : O.within(boxes, x, y, l.axis, 48, 48);
    lastInside = drag.inside;
    const at = drag.inside ? O.insertAt(boxes, x, y, l.axis) : -1, mine = pool.indexOf(el);
    drag.index = at === mine || at === mine + 1 ? -1 : at;
    drag.ghost.style.transform = `translate(${Math.round(x - drag.dx + GHOST_DX)}px, ${Math.round(y - drag.dy + GHOST_DY)}px)`; // off the line it would land on
    drag.ghost.hidden = !!l.docks && !drag.inside;
    const line = drag.index < 0 ? null : O.lineAt(boxes, drag.index, l.axis);
    drag.line.hidden = !line;
    if (line) Object.assign(drag.line.style, { left: line.left + 'px', top: line.top + 'px', width: line.width + 'px', height: line.height + 'px' });
  }

  function end(drop) {
    const d = drag;
    drag = null;
    removeEventListener('mousemove', onMove, true);
    removeEventListener('mouseup', onUp, true);
    removeEventListener('keydown', onEsc, true);
    if (!d || !d.on) return;
    d.ghost.remove();
    d.line.remove();
    d.el.classList.remove('ro-src');
    document.body.classList.remove('reordering');
    // the click that ends a drag is not a click on the item
    const swallow = e => { e.stopPropagation(); e.preventDefault(); };
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, true), 0);
    if (!drop || !d.inside || d.index < 0) return;
    const l = d.list, before = d.pool[d.index] || null;
    const all = peers(l, d.el).map(l.idOf);
    // past the last one shown: before whatever follows it in the list, hidden or not
    const after = before ? l.idOf(before) : (all[all.indexOf(l.idOf(d.pool[d.pool.length - 1])) + 1] || null);
    commit(l, d.el, O.moved(all, d.id, after));
  }

  function onMove(e) {
    if (!drag) return;
    if (!drag.on && O.started(drag.x0, drag.y0, e.clientX, e.clientY)) begin();
    if (drag.on) { e.preventDefault(); over(e.clientX, e.clientY); }
  }
  const onUp = () => end(true);
  function onEsc(e) {
    if (e.key !== 'Escape' || !drag || !drag.on) return;
    e.preventDefault();
    e.stopPropagation();
    lastInside = false;
    end(false);
  }

  document.addEventListener('mousedown', e => {
    lastInside = false;
    if (e.button !== 0 || drag) return;
    const hit = listOf(e.target);
    if (!hit || peers(hit.list, hit.el).filter(seen).length < 2) return;
    drag = { list: hit.list, el: hit.el, id: hit.list.idOf(hit.el), x0: e.clientX, y0: e.clientY, on: false, inside: false, index: -1 };
    addEventListener('mousemove', onMove, true);
    addEventListener('mouseup', onUp, true);
    addEventListener('keydown', onEsc, true);
  });

  // ---- the keyboard, and the menu of an item that has none of its own

  addEventListener('keydown', e => {
    const by = O.keyStep(e);
    if (!by || drag) return;
    const hit = listOf(document.activeElement);
    if (!hit) return;
    e.preventDefault();
    e.stopImmediatePropagation(); // app.js steps through the changes on Alt+Up/Down
    move(hit.list, hit.el, by);
  }, true);

  // moveItems are an item's Move up and Move down, as CB.menu takes them.
  function moveItems(l, el) {
    const ids = peers(l, el).filter(seen).map(l.idOf), id = l.idOf(el), row = l.axis === 'x';
    return [
      { label: row ? 'Move left' : 'Move up', kbd: row ? 'Alt+←' : 'Alt+↑', disabled: !O.canStep(ids, id, -1), action: () => { move(l, el, -1); } },
      { label: row ? 'Move right' : 'Move down', kbd: row ? 'Alt+→' : 'Alt+↓', disabled: !O.canStep(ids, id, 1), action: () => { move(l, el, 1); } },
    ];
  }

  document.addEventListener('contextmenu', e => {
    if (e.defaultPrevented || !CB.menu) return;
    const hit = listOf(e.target);
    if (!hit || hit.list.menu === false || peers(hit.list, hit.el).filter(seen).length < 2) return;
    e.preventDefault();
    CB.menu.open(e.clientX, e.clientY, moveItems(hit.list, hit.el));
  });

  // keptKeys are the prefs of every order the user keeps.
  function keptKeys() {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('cb.') && O.isKey(k.slice(3))) keys.push(k.slice(3)); }
    return keys;
  }
  const redrawAll = () => {
    for (const l of lists.values()) if (l.restore) l.restore(); else if (l.changed) l.changed();
    CB.emit('order', { list: '', id: '' });
  };

  // snapshot is every kept order as it stands ({pref: order}), for putBack: Reset order's Undo.
  const snapshot = () => Object.fromEntries(keptKeys().map(key => [key, CB.prefs.get(key, null)]).filter(([, v]) => v != null));
  // putBack keeps the orders of a snapshot again and has each list draw itself in them.
  function putBack(snap) {
    for (const [key, value] of Object.entries(snap || {})) if (O.isKey(key)) CB.prefs.set(key, value);
    for (const name of lists.keys()) apply(name);
    redrawAll();
  }

  // reset forgets every kept order and has each list draw itself in its own order again.
  function reset() {
    const keys = keptKeys();
    for (const key of keys) CB.prefs.reset(key);
    redrawAll();
    return keys.length;
  }

  CB.reorder = {
    // register makes a list reorderable: {name, key (its pref, the name unless given; a function
    // for a list whose pref depends on what it shows), selector (its items), filter(el), idOf(el),
    // axis ('y' a column, 'x' a row), group(el) (items trade places within their group), docks
    // (dock.js drags its items elsewhere), menu (false: no Move up/down on right-click),
    // changed() (after its order changed), restore() (draw it in its own order, on Reset order),
    // place ('order': its items are placed by CSS order and stay where they are in the markup;
    // host() is the box that holds them, marked data-ordered while an order is kept)}.
    register(spec) { lists.set(spec.name, { axis: 'y', key: spec.name, ...spec }); },
    apply, order, sort, arranged, reset, snapshot, putBack, moveItems,
    // move steps the item with that id in list name one place up (-1) or down (1)
    move(name, id, by) { const l = lists.get(name), el = l && itemsOf(l).find(x => l.idOf(x) === id); return !!el && move(l, el, by); },
    // inside says whether the drag now under way (or just ended) is over its own list: dock.js
    // leaves such a drag alone
    inside: () => lastInside,
    dragging: () => !!drag && drag.on,
    lists: () => [...lists.keys()],
  };

  // ---- the lists

  const stripId = b => b.dataset.rtool || b.dataset.view || b.dataset.lpane || b.dataset.bpane || b.id || '';
  const aboveFill = b => { const fill = b.parentElement && b.parentElement.querySelector(':scope > .vs-fill'); return !!fill && !!(fill.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING); };
  const icons = b => !b.classList.contains('vs-ws');
  const rearrange = () => { if (CB.dock && CB.dock.arrange) CB.dock.arrange(); };
  const retab = () => { if (CB.rp && CB.rp.slots) CB.rp.slots.relayout(); };
  for (const [name, selector, top] of [['strip.left', '#toolstrip > .vs-btn', true], ['strip.leftfoot', '#toolstrip > .vs-btn', false], ['strip.right', '#rstrip > .vs-btn', true], ['strip.rightfoot', '#rstrip > .vs-btn', false]]) {
    CB.reorder.register({ name, selector, filter: b => icons(b) && aboveFill(b) === top, idOf: stripId, docks: true, restore: rearrange });
  }
  for (const slot of ['left', 'right', 'bottom']) {
    CB.reorder.register({ name: 'tabs.' + slot, selector: `.pane-head[data-slot="${slot}"] .pane-tabs > button[data-tab]`, idOf: b => b.dataset.tab, axis: 'x', docks: true, restore: retab });
  }
  CB.reorder.register({ name: 'rail.foot', selector: '.rail .rail-foot > button[data-rail]', idOf: b => b.dataset.rail });
  CB.reorder.register({ name: 'views.tabs', key: 'views', selector: '#homeTabs > .tab[data-tab]', idOf: b => b.dataset.tab, axis: 'x' });
  CB.reorder.register({ name: 'views.card', key: 'views', selector: '.anv-card > .anv-row:not([data-anvil="settings"])', idOf: b => b.dataset.anvil });
  // The workspace header's tools, each known by its own id so a header drawn another way keeps the
  // order: the quiet group after the chip (which stays put), and the git tools, which left the
  // header for the status bar (#sbGit, wsheader.js) and keep their list and their ids.
  CB.reorder.register({ name: 'header.right', selector: '#wsheadLine1 .wh-right > button[data-wh]', idOf: b => b.dataset.wh, axis: 'x' });
  CB.reorder.register({
    name: 'header.tools', selector: '#sbGit > #tbBranch, #sbGit > #tbBase, #sbGit > #tbPull', idOf: b => b.id, axis: 'x',
    place: 'order', host: () => document.getElementById('sbGit'), restore: () => CB.reorder.apply('header.tools'),
  });
  addEventListener('DOMContentLoaded', () => CB.reorder.apply('header.tools'));
  // An open menu's rows (CB.menu and app.js showMenu mark the menu with its list): each within its group.
  CB.reorder.register({
    name: 'menu', key: () => (document.querySelector('.cb-menu[data-order^="menu."]') || document.getElementById('menu') || { dataset: {} }).dataset.order || 'menu', menu: false,
    selector: '.cb-menu[data-order^="menu."] > .mi[data-mid], #menu[data-order^="menu."] > .mi[data-mid]', idOf: d => d.dataset.mid,
    group: d => { let n = 0; for (let p = d.previousElementSibling; p; p = p.previousElementSibling) if (p.classList.contains('msep')) n++; return n; },
  });

  CB.help.push(['Drag an icon, a tab or a menu row', 'Put it where you want it in its list; Alt+↑/↓ moves the focused one (Settings › Layout › Reset order undoes it all)']);
})();
