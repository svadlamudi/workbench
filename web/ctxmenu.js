'use strict';
// ctxmenu.js: CB.menu, the workbench's context menus. A menu opens at the pointer (or below an
// anchor), with submenus, keyboard navigation and type-ahead, and never takes the focus: the editor
// keeps its caret, selection and clipboard target while the menu shows, and the menu reads keys
// through a window listener that runs before app.js's. An item is {label, html, kbd, sub, icon,
// checked, disabled, hidden, action, items} or '-' ('sep' too); items may be an array or a function
// returning one (or a promise of one), read when the submenu opens. The placement and list helpers
// (menuutil) are pure and tested in node; the menu reuses app.css's .menu/.mi look.

const menuutil = (() => {
  // place puts a w×h menu at the pointer (x, y) in a vw×vh viewport: right of and below the pointer,
  // flipped to the left or above where it does not fit, clamped where neither side fits.
  function place(x, y, w, h, vw, vh, margin = 4) {
    const fit = (p, size, view) => (p + size <= view - margin ? p : p - size >= margin ? p - size : Math.max(margin, view - margin - size));
    return { left: Math.round(fit(x, w, vw)), top: Math.round(fit(y, h, vh)) };
  }

  // placeSub puts a submenu beside its parent item (r, a DOMRect-like box): to the right, else to the
  // left, else clamped, its first item level with the parent item (pad is the menu's top padding).
  function placeSub(r, w, h, vw, vh, { margin = 4, pad = 6, overlap = 2 } = {}) {
    const right = r.right - overlap, leftSide = r.left - w + overlap;
    const left = right + w <= vw - margin ? right : leftSide >= margin ? leftSide : Math.max(margin, vw - margin - w);
    const top = Math.max(margin, Math.min(r.top - pad, vh - margin - h));
    return { left: Math.round(left), top: Math.round(top), flipped: left !== right };
  }

  // placeBelow puts a menu under an anchor box, or above it when only that fits (app.js showMenu's
  // rule), left edges aligned and clamped into the viewport.
  function placeBelow(r, w, h, vw, vh, margin = 8) {
    const below = r.bottom + 4, above = r.top - 4 - h;
    const top = below + h > vh - margin && above >= margin ? above : Math.max(margin, Math.min(below, vh - margin - h));
    return { left: Math.round(Math.max(margin, Math.min(r.left, vw - margin - w))), top: Math.round(top) };
  }

  const isSep = it => it === '-' || it === 'sep';

  // visible drops hidden and empty items and the separators that would lead, trail or double up.
  function visible(items) {
    const out = [];
    for (const it of items || []) {
      if (isSep(it)) { if (out.length && !isSep(out[out.length - 1])) out.push('-'); continue; }
      if (it && !it.hidden && (it.label != null || it.html != null)) out.push(it);
    }
    while (out.length && isSep(out[out.length - 1])) out.pop();
    return out;
  }

  const enabled = it => !!it && !isSep(it) && !it.disabled;

  // step is the index of the next enabled item after from in direction dir (+1 or -1), wrapping
  // around; -1 when no item is enabled. from = -1 with dir +1 finds the first.
  function step(items, from, dir) {
    const n = items.length;
    if (!n) return -1;
    let i = from < 0 ? (dir > 0 ? -1 : 0) : from;
    for (let k = 0; k < n; k++) {
      i = (i + dir + n) % n;
      if (enabled(items[i])) return i;
    }
    return -1;
  }

  // edge is the first (dir +1) or last (dir -1) enabled item.
  const edge = (items, dir) => step(items, dir > 0 ? -1 : 0, dir > 0 ? 1 : -1);

  // typeahead is the next enabled item after from whose label starts with ch (case-insensitive),
  // or -1.
  function typeahead(items, from, ch) {
    const c = String(ch).toLowerCase(), n = items.length;
    for (let k = 1; k <= n; k++) {
      const i = (Math.max(from, -1) + k + n) % n, it = items[i];
      if (enabled(it) && String(it.label || '').trim().toLowerCase().startsWith(c)) return i;
    }
    return -1;
  }

  return { place, placeSub, placeBelow, visible, step, edge, typeahead, isSep };
})();

if (typeof module !== 'undefined') module.exports = menuutil;

if (typeof document !== 'undefined') (() => {
  const U = menuutil;
  const CB = window.CB || (window.CB = {
    emit(name, detail) { document.dispatchEvent(new CustomEvent('cb:' + name, { detail })); },
    on(name, fn) { const h = e => fn(e.detail); document.addEventListener('cb:' + name, h); return () => document.removeEventListener('cb:' + name, h); },
    chords: [], bottomTabs: {}, help: [],
  });
  const OPEN_DELAY = 90;   // ms the pointer rests on an item before its submenu opens
  const CLOSE_DELAY = 260; // ms before a submenu closes for a sibling the pointer crosses on its way in
  const MODIFIERS = /^(Shift|Control|Alt|AltGraph|Meta|CapsLock|Fn|OS)$/;

  // Extra rules on top of app.css's .menu and .mi: submenu arrows, key labels, disabled items, and
  // a highlight that follows the keyboard as well as the pointer (so .mi:hover is neutralized).
  const style = document.createElement('style');
  style.id = 'cb-menu-style';
  style.textContent = `
.cb-menu { z-index: 2600; min-width: 230px; max-height: calc(100vh - 8px); user-select: none; -webkit-user-select: none; outline: none; }
.cb-menu .cb-mi { height: 26px; gap: 8px; }
.cb-menu .cb-mi:hover { background: none; }
.cb-menu .cb-mi.sel { background: var(--sel); }
.cb-menu .cb-mi.disabled { color: var(--text-dimmer); }
.cb-menu .cb-mi.disabled .cb-mkbd, .cb-menu .cb-mi.disabled .msub { color: var(--text-dimmer); }
.cb-menu .cb-mlabel { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.cb-menu .msub { flex: 0 1 auto; max-width: 240px; }
.cb-menu .cb-mkbd { flex: none; margin-left: 16px; color: var(--text-dim); font-size: 12px; }
.cb-menu .cb-mcheck { flex: none; width: 12px; color: var(--text); }
.cb-menu .cb-mic { flex: none; width: 16px; height: 16px; display: grid; place-items: center; }
.cb-menu .cb-marrow { flex: none; width: 6px; height: 6px; margin: 0 2px 0 10px; border-top: 1.4px solid var(--text-dim); border-right: 1.4px solid var(--text-dim); transform: rotate(45deg); }
.cb-menu .cb-mi.sel .cb-mkbd, .cb-menu .cb-mi.sel .msub { color: var(--text); }
.cb-menu .msep { margin: 4px 4px; }
`;
  document.head.appendChild(style);

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const report = err => { console.error(err); if (typeof toast === 'function') toast(err && err.message ? err.message : String(err), 4000); };

  // M: the open menu. levels[0] is the menu, later ones its open submenus; each level is
  // {el, items, on (the highlighted index, -1 for none), parent, parentIndex, depth}.
  const M = { levels: [], opts: null, timer: 0, listening: false };

  function itemHTML(it, i, checks) {
    if (U.isSep(it)) return '<div class="msep" role="separator"></div>';
    const label = it.html != null ? `<span class="cb-mlabel">${it.html}</span>` : `<span class="cb-mlabel">${esc(it.label)}</span>`;
    return `<div class="mi cb-mi${it.disabled ? ' disabled' : ''}" role="menuitem" data-i="${i}"${it.disabled ? ' aria-disabled="true"' : ''}${it.items ? ' aria-haspopup="menu" aria-expanded="false"' : ''}${it.title ? ` title="${esc(it.title)}"` : ''}>` +
      (checks ? `<span class="cb-mcheck">${it.checked ? '✓' : ''}</span>` : '') +
      (it.icon ? `<span class="cb-mic">${it.icon}</span>` : '') + label +
      (it.sub ? `<span class="msub">${esc(it.sub)}</span>` : '') +
      (it.kbd && !it.items ? `<span class="cb-mkbd">${esc(it.kbd)}</span>` : '') +
      (it.items ? '<span class="cb-marrow"></span>' : '') + '</div>';
  }

  // render builds a level's element, measured off screen; the caller places it.
  function render(items, depth) {
    const el = document.createElement('div');
    el.className = 'menu cb-menu';
    el.setAttribute('role', 'menu');
    el.dataset.depth = String(depth);
    const checks = items.some(it => it && typeof it === 'object' && 'checked' in it);
    el.innerHTML = items.map((it, i) => itemHTML(it, i, checks)).join('');
    el.style.visibility = 'hidden';
    el.style.left = '0px';
    el.style.top = '0px';
    document.body.appendChild(el);
    const level = { el, items, on: -1, parent: null, parentIndex: -1, depth };
    el.addEventListener('mousedown', e => e.preventDefault()); // keep the focus and selection where they are
    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('mousemove', e => { const mi = e.target.closest('.cb-mi'); if (mi) hover(level, +mi.dataset.i); });
    el.addEventListener('mouseenter', () => onEnter(level));
    el.addEventListener('mouseleave', e => onLeave(level, e));
    el.addEventListener('click', e => { const mi = e.target.closest('.cb-mi'); if (mi) choose(level, +mi.dataset.i, false); });
    return level;
  }

  function show(level, pos) {
    level.el.style.left = pos.left + 'px';
    level.el.style.top = pos.top + 'px';
    level.el.style.visibility = '';
  }

  const itemEl = (level, i) => level.el.querySelector(`.cb-mi[data-i="${i}"]`);

  function setActive(level, i) {
    level.on = i;
    for (const mi of level.el.querySelectorAll('.cb-mi')) mi.classList.toggle('sel', +mi.dataset.i === i);
    const el = i >= 0 ? itemEl(level, i) : null;
    if (el) {
      const er = el.getBoundingClientRect(), lr = level.el.getBoundingClientRect();
      if (er.top < lr.top) level.el.scrollTop -= lr.top - er.top + 4;
      else if (er.bottom > lr.bottom) level.el.scrollTop += er.bottom - lr.bottom + 4;
    }
  }

  // resolve reads a submenu's items: an array, or a function returning one or a promise of one.
  function resolve(items) {
    try { return typeof items === 'function' ? items() : items; } catch (err) { report(err); return []; }
  }

  function closeFrom(depth) {
    while (M.levels.length > depth) {
      const l = M.levels.pop();
      l.el.remove();
      if (l.parent) { const p = itemEl(l.parent, l.parentIndex); if (p) p.setAttribute('aria-expanded', 'false'); }
    }
  }

  // openSub shows the submenu of level's item i, highlighting its first item when asked (keyboard).
  function openSub(level, i, selectFirst) {
    const depth = M.levels.indexOf(level);
    if (depth < 0) return;
    closeFrom(depth + 1);
    const it = level.items[i];
    const got = resolve(it.items);
    const fill = items => {
      if (M.levels[depth] !== level || level.on !== i) return;
      closeFrom(depth + 1);
      const list = U.visible(items);
      const sub = render(list.length ? list : [{ label: 'Nothing here', disabled: true }], depth + 1);
      sub.parent = level;
      sub.parentIndex = i;
      M.levels.push(sub);
      const parentEl = itemEl(level, i);
      parentEl.setAttribute('aria-expanded', 'true');
      show(sub, U.placeSub(parentEl.getBoundingClientRect(), sub.el.offsetWidth, sub.el.offsetHeight, innerWidth, innerHeight));
      if (selectFirst) setActive(sub, U.edge(sub.items, 1));
    };
    if (got && typeof got.then === 'function') {
      fill([{ label: 'Loading…', disabled: true }]);
      got.then(items => fill(items || []), err => { report(err); fill([]); });
    } else fill(got || []);
  }

  function hover(level, i) {
    const it = level.items[i];
    if (!it || U.isSep(it)) return;
    const depth = M.levels.indexOf(level);
    const subOpen = M.levels[depth + 1] && M.levels[depth + 1].parentIndex === i;
    if (level.on === i && (subOpen || !it.items)) return;
    setActive(level, i);
    clearTimeout(M.timer);
    M.timer = setTimeout(() => {
      if (M.levels[depth] !== level || level.on !== i) return;
      if (it.items && !it.disabled) openSub(level, i, false); else closeFrom(depth + 1);
    }, it.items ? OPEN_DELAY : M.levels.length > depth + 1 ? CLOSE_DELAY : 0);
  }

  // onEnter: the pointer reached a submenu, so the item that opened it stays highlighted and the
  // submenu stays open, whatever the pointer crossed on the way.
  function onEnter(level) {
    if (!level.parent) return;
    clearTimeout(M.timer);
    if (level.parent.on !== level.parentIndex) setActive(level.parent, level.parentIndex);
  }

  function onLeave(level, e) {
    const to = e.relatedTarget;
    if (to && to.closest && to.closest('.cb-menu')) return;
    const depth = M.levels.indexOf(level);
    if (depth >= 0 && !M.levels[depth + 1]) { clearTimeout(M.timer); setActive(level, -1); }
  }

  function choose(level, i, keyboard) {
    const it = level.items[i];
    if (!it || U.isSep(it) || it.disabled) return;
    if (it.items) {
      const depth = M.levels.indexOf(level), sub = M.levels[depth + 1];
      setActive(level, i);
      clearTimeout(M.timer);
      if (sub && sub.parentIndex === i) { if (keyboard) setActive(sub, U.edge(sub.items, 1)); } else openSub(level, i, keyboard);
      return;
    }
    close();
    if (typeof it.action !== 'function') return;
    // Run in the click (or key) itself: copying to the clipboard needs the user's gesture
    try {
      const r = it.action();
      if (r && typeof r.then === 'function') r.catch(report);
    } catch (err) { report(err); }
  }

  // onKey takes the keys while a menu is open. It is registered when this script loads, before
  // app.js's window handler (boot adds that at DOMContentLoaded), and stops the keys it uses there.
  function onKey(e) {
    if (!M.levels.length) return;
    const level = M.levels[M.levels.length - 1], k = e.key;
    const take = () => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
    if (e.isComposing || e.keyCode === 229) return;
    if (k === 'ArrowDown' || (k === 'Tab' && !e.shiftKey)) { take(); setActive(level, U.step(level.items, level.on, 1)); }
    else if (k === 'ArrowUp' || (k === 'Tab' && e.shiftKey)) { take(); setActive(level, U.step(level.items, level.on, -1)); }
    else if (k === 'Home' || k === 'PageUp') { take(); setActive(level, U.edge(level.items, 1)); }
    else if (k === 'End' || k === 'PageDown') { take(); setActive(level, U.edge(level.items, -1)); }
    else if (k === 'ArrowRight') {
      take();
      const it = level.items[level.on];
      if (it && it.items && !it.disabled) openSub(level, level.on, true);
    } else if (k === 'ArrowLeft') { take(); if (M.levels.length > 1) closeFrom(M.levels.length - 1); }
    else if (k === 'Escape') { take(); close(); }
    else if (k === 'Enter' || k === ' ') { take(); if (level.on >= 0) choose(level, level.on, true); }
    else if (MODIFIERS.test(k)) { /* a modifier alone: the menu stays */ }
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      take();
      const i = U.typeahead(level.items, level.on, k);
      if (i >= 0) setActive(level, i);
    } else close(); // any other key closes the menu and does its usual job
  }
  window.addEventListener('keydown', onKey, true);

  function onDown(e) { if (!(e.target.closest && e.target.closest('.cb-menu'))) close(); }
  function onWheel(e) { if (!(e.target.closest && e.target.closest('.cb-menu'))) close(); }
  function onBlur() { close(); }

  function listen(on) {
    if (on === M.listening) return;
    M.listening = on;
    const f = on ? 'addEventListener' : 'removeEventListener';
    window[f]('mousedown', onDown, true);
    window[f]('wheel', onWheel, true);
    window[f]('resize', onBlur);
    window[f]('blur', onBlur);
  }

  const rectOf = a => (a && typeof a.getBoundingClientRect === 'function' ? a.getBoundingClientRect() : a);

  // open shows a menu at the pointer (x, y), or below opts.anchor (an element or a rect). opts:
  // select 'first' highlights the first item (a menu opened from the keyboard), onClose runs when
  // it closes. It returns {close} or null when no item is left to show.
  function open(x, y, items, opts = {}) {
    close();
    const list = U.visible(resolve(items) || []);
    if (!list.length) return null;
    const level = render(list, 0);
    M.levels = [level];
    M.opts = opts;
    const w = level.el.offsetWidth, h = level.el.offsetHeight;
    show(level, opts.anchor ? U.placeBelow(rectOf(opts.anchor), w, h, innerWidth, innerHeight) : U.place(x, y, w, h, innerWidth, innerHeight));
    if (opts.select === 'first') setActive(level, U.edge(list, 1));
    listen(true);
    return { close, el: level.el };
  }

  function close() {
    clearTimeout(M.timer);
    if (!M.levels.length) return false;
    closeFrom(0);
    listen(false);
    const opts = M.opts;
    M.opts = null;
    if (opts && typeof opts.onClose === 'function') { try { opts.onClose(); } catch (err) { report(err); } }
    return true;
  }

  CB.menu = {
    open,
    // openAt opens a menu below an anchor element (or rect), above it when only that fits.
    openAt: (anchor, items, opts = {}) => open(0, 0, items, { ...opts, anchor }),
    close,
    isOpen: () => M.levels.length > 0,
  };
})();
