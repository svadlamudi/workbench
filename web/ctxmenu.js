'use strict';
// ctxmenu.js: CB.menu, the workbench's one menu component: every menu and context menu is drawn
// here, in one row layout (docs/frontend.md › Menus). A menu opens at the pointer (or by an anchor),
// with submenus, keyboard navigation and type-ahead. A menu button's menu takes the keyboard and names
// its highlighted row (aria-activedescendant), its button marked expanded (aria-haspopup,
// aria-expanded, aria-controls), and gives the keyboard back as it closes; a menu over an editor, a
// field or a terminal never takes it: the editor keeps its caret, selection and clipboard target while
// the menu shows. The menu reads keys through a window listener that runs before app.js's. An item is {label, desc, icon, kbd, hint, checked,
// disabled, hidden, action, items, title, mid (its id in a list the user orders)} or '-' ('sep'
// too); items may be an array or a function returning one (or a promise of one), read when the
// submenu opens. A row is its icon, its label with its description on a dim second line, a hint
// (a count) and the shortcut at its right end, and a chevron when it opens a submenu. app.js's
// showMenu(anchor, items) is CB.menu.show: the same menu in #menu, for items given as html (their
// check, label, sub text and key are read into the row's parts, menuutil.htmlRow). The placement
// and list helpers (menuutil) are pure and tested in node.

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

  // placeAnchored puts a w×h menu by an anchor box r in a vw×vh viewport and caps its height, so it
  // never runs past the window: below the anchor, or above it when it does not fit below and above
  // has more room; maxHeight is the room on the side it opens on (the menu scrolls inside it).
  function placeAnchored(r, w, h, vw, vh, { margin = 8, gap = 4, least = 96 } = {}) {
    const below = vh - margin - (r.bottom + gap), above = r.top - gap - margin;
    const up = h > below && above > below;
    const maxHeight = Math.max(least, Math.floor(up ? above : below));
    const shown = Math.min(h, maxHeight);
    const top = up ? Math.max(margin, r.top - gap - shown) : Math.max(margin, Math.min(r.bottom + gap, vh - margin - shown));
    return { left: Math.round(Math.max(margin, Math.min(r.left, vw - margin - w))), top: Math.round(top), maxHeight, up };
  }

  const isSep = it => it === '-' || it === 'sep' || !!(it && it.sep);

  // labelOf is a menu item's label, whichever shape it has: {label}, or app.js's {html} whose first
  // plain span is the label (its check, twisty and sub text are not).
  function labelOf(it) {
    if (!it || isSep(it)) return '';
    if (it.label != null) return String(it.label).trim();
    const html = String(it.html || '').replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<span class="(?:mcheck|msub|tw|mindent)[^"]*"[^>]*>[\s\S]*?<\/span>/g, '');
    return html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  }

  // WORKSPACE_MENU says where each item of a workspace's ⋯ menu goes, by its label, first match
  // wins: a top group (open, life, group), a submenu named for what it holds, or dropped: as a
  // repeat of another item (same: the label it repeats; it stays when that one is absent), or always
  // (Open Workspace: the menu is the workspace's own, and the rail's menu leads with Open; Resume:
  // a stopped workspace's chip is where its agent is resumed, the one orange action).
  const WORKSPACE_MENU = [
    { re: /^Open Workspace\b/i, drop: true },
    { re: /^Details…/i, drop: true, same: /^(Session|Ticket) details\b/i },
    { re: /^Session details\b/i, drop: true, same: /^Ticket details\b/i },
    { re: /^Attach$/i, drop: true, same: /^Attach terminal\b/i },
    { re: /^Resume\b/i, drop: true },
    { re: /^Open$/i, top: 'open' },
    { re: /^(Session|Ticket) details\b/i, top: 'open' },
    { re: /^Start Session/i, top: 'open', unlessSession: true, unlessChip: true },
    { re: /^(Park|Unpark|Archive)\b/i, top: 'life' },
    { re: /^(Close|Show in the rail)$/i, top: 'life' },
    { re: /^Clean up\b/i, top: 'life' },
    { re: /^(Add to|Move to|Remove from) Group\b|^Remove from /i, top: 'group' },
    { re: /^Move (up|down)$/i, top: 'group' },
    { re: /^(Pull in latest|Rebase\b|Break Up Changes|Stacks…)/i, sub: 'Git' },
    { re: /^(Attach\b|Remote Control)/i, sub: 'Agent session' },
    { re: /^(Move to$|Back to |Open in Jira|Copy ticket|Copy link|Review$|Review hand-off|Run Reviewer|Commit & Open|Walkthrough)/i, sub: 'Ticket' },
  ];
  const SUB_ORDER = ['Ticket', 'Git', 'Agent session'];

  // tidyWorkspace turns a workspace menu's flat items into a short one grouped by what the user is
  // after: this ticket (its details, then Ticket ›, Git › and Agent session ›, each named for what
  // it holds), the workspace's life (park, close, clean up), then its place in the rail with what
  // no rule names. There is no catch-all submenu. Repeats are dropped, "Start Session…" too for a
  // workspace whose session runs or whose header chip offers it beside the menu (chip), and a submenu that would hold one item gives it back to its
  // group. Items keep their own shape; a submenu is {label, submenu: items}.
  function tidyWorkspace(items, { session = false, chip = false, primary = '' } = {}) {
    // primary is the label of the header chip's own action: the row that repeats it is left out
    const offered = String(primary || '').trim().toLowerCase();
    const flat = [];
    for (const it of items || []) {
      if (!it || isSep(it)) continue;
      if (Array.isArray(it.submenu) && /^Ticket$/i.test(labelOf(it))) flat.push(...it.submenu.filter(x => x && !isSep(x)));
      else flat.push(it);
    }
    const labels = flat.map(labelOf);
    const tops = { open: [], life: [], group: [], other: [] }, subs = Object.fromEntries(SUB_ORDER.map(g => [g, []]));
    const seen = new Set();
    flat.forEach((it, i) => {
      const label = labels[i], rule = WORKSPACE_MENU.find(r => r.re.test(label));
      if (!label || seen.has(label.toLowerCase())) return;
      if (rule && rule.drop && (!rule.same || labels.some((l, j) => j !== i && rule.same.test(l)))) return;
      if (rule && ((rule.unlessSession && session) || (rule.unlessChip && chip))) return;
      if (offered && label.toLowerCase() === offered) return;
      seen.add(label.toLowerCase());
      if (rule && rule.top) tops[rule.top].push(it);
      else if (rule && rule.sub) subs[rule.sub].push(it);
      else if (rule && rule.drop) tops.open.push(it);
      else tops.other.push(it);
    });
    const out = [];
    const group = list => { if (list.length) { if (out.length) out.push('sep'); out.push(...list); } };
    group([...tops.open, ...SUB_ORDER.flatMap(g => (subs[g].length > 1 ? [{ label: g, submenu: subs[g] }] : subs[g]))]);
    group(tops.life);
    group([...tops.group, ...tops.other]);
    return out;
  }

  // gutter says which leading columns a menu keeps, from its rows ({check, icon}): the check column
  // when a row can be checked, the icon column when at least two rows have an icon. A menu with
  // neither starts every row's text at its padding, and draws no lone icon.
  function gutter(rows) {
    const list = (rows || []).filter(r => r && !isSep(r));
    return { checks: list.some(r => r.check), icons: list.filter(r => r.icon).length >= 2 };
  }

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

  return { place, placeSub, placeBelow, placeAnchored, visible, step, edge, typeahead, isSep, labelOf, tidyWorkspace, gutter };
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

  // The row: app.css's .menu is the box (its border, fill, padding); these rules are the rows, the
  // same in every menu. A row is as tall as a button (--h-btn), taller only for its description,
  // which wraps rather than cut; the label wraps too, so no menu runs past its max width.
  const style = document.createElement('style');
  style.id = 'cb-menu-style';
  style.textContent = `
.cb-menu { z-index: 2600; min-width: 220px; max-width: min(400px, calc(100vw - 16px)); max-height: calc(100vh - 8px); box-sizing: border-box; user-select: none; -webkit-user-select: none; outline: none; }
.cb-menu > .cb-mi { display: flex; align-items: flex-start; gap: 8px; height: auto; min-height: var(--h-btn, 28px); padding: calc((var(--h-btn, 28px) - 18px * var(--k, 1)) / 2) 10px; box-sizing: border-box; border-radius: 4px; white-space: normal; line-height: calc(18px * var(--k, 1)); cursor: default; }
.cb-menu > .cb-mi:hover { background: none; color: inherit; }
.cb-menu > .cb-mi.sel { background: var(--sel); color: var(--sel-text, var(--text)); }
.cb-menu > .cb-mi.disabled, .cb-menu > .cb-mi.disabled :is(.cb-mic, .cb-mdesc, .cb-mhint, .cb-mkbd, .cb-marrow) { color: var(--text-dimmer); }
.cb-menu .cb-mcheck { flex: none; width: 14px; text-align: center; color: var(--text); }
.cb-menu .cb-mic { flex: none; width: 16px; height: calc(18px * var(--k, 1)); display: grid; place-items: center; color: var(--text-dim); }
.cb-menu .cb-mic svg { width: 16px; height: 16px; }
.cb-menu .cb-mi.sel .cb-mic { color: inherit; }
.cb-menu .cb-mtext { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.cb-menu .cb-mlabel { overflow-wrap: anywhere; }
.cb-menu .cb-mlabel.cb-mhtml { display: flex; align-items: center; gap: 8px; min-width: 0; }
.cb-menu .cb-mdesc { color: var(--text-dim); font-size: var(--fs-2xs, 11px); line-height: calc(15px * var(--k, 1)); overflow-wrap: anywhere; }
.cb-menu .cb-mhint { flex: none; margin-left: 12px; color: var(--text-dim); font-size: var(--fs-xs, 11.5px); font-variant-numeric: tabular-nums; white-space: nowrap; }
.cb-menu kbd.cb-mkbd { flex: none; margin-left: 16px; font: var(--fs-xs, 11.5px) var(--ui-font); line-height: inherit; color: var(--text-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
.cb-menu .cb-marrow { flex: none; width: 12px; height: calc(18px * var(--k, 1)); margin-left: 8px; display: grid; place-items: center; color: var(--text-dim); }
.cb-menu .cb-marrow svg { width: 12px; height: 12px; }
.cb-menu .cb-mi.sel :is(.cb-mdesc, .cb-mhint, .cb-mkbd, .cb-marrow) { color: var(--text); }
.cb-menu .cb-mi.cb-mback { color: var(--text-dim); }
.cb-menu .cb-mi.cb-mback .cb-mic svg { transform: rotate(180deg); width: 12px; height: 12px; }
.cb-menu .msep { margin: 4px 4px; }
.cb-menu.nogutter .cb-mhtml .mcheck { display: none; }
`;
  document.head.appendChild(style);

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // keyText writes an item's key the one way shortcuts are written (wbutil.keyLabel).
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const keyText = kbd => (typeof wbutil !== 'undefined' && wbutil.keyLabel ? wbutil.keyLabel(kbd, MAC) : String(kbd));
  const report = err => { console.error(err); if (typeof toast === 'function') toast(err && err.message ? err.message : String(err), 4000); };

  // M: the open menu. levels[0] is the menu, later ones its open submenus; each level is
  // {el, items, on (the highlighted index, -1 for none), parent, parentIndex, depth}.
  const M = { levels: [], opts: null, timer: 0, listening: false };

  // viaPointer: the last input was the pointer's (a right-click), not a key. A menu the pointer opened
  // gives the keyboard back with no focus ring (Z4-20): a ring on a rail avatar reads as a second
  // selected workspace. The ring comes back with the next key pressed on it.
  let viaPointer = false;
  addEventListener('pointerdown', () => { viaPointer = true; }, true);
  addEventListener('keydown', () => { viaPointer = false; }, true);
  // syncRail tells the rail its keyboard mark may have changed (rail.js kbFocus: the quiet focus is
  // part of it, and setting or lifting it moves no focus)
  const syncRail = () => { if (window.CB && CB.rail && CB.rail.syncKbFocus) CB.rail.syncKbFocus(); };
  function giveBack(el, quiet) {
    if (quiet) {
      el.setAttribute('data-quiet-focus', '');
      const off = () => { el.removeAttribute('data-quiet-focus'); el.removeEventListener('keydown', off); el.removeEventListener('blur', off); syncRail(); };
      el.addEventListener('keydown', off);
      el.addEventListener('blur', off);
    }
    el.focus({ preventScroll: true, focusVisible: !quiet });
    syncRail(); // el may have had the focus already: no focusin then
  }

  // iconHTML is an item's icon: a name of CB.icon's, or html of its own (an svg, a badge).
  const iconHTML = icon => (!icon ? '' : /^[a-z][a-z0-9-]*$/.test(icon) && CB.icon && CB.icons && CB.icons.names().includes(icon) ? CB.icon(icon, 16) : String(icon));
  const chevron = () => (CB.icon ? CB.icon('chevron-right', 12) : '›');

  // DESC, KEY, HINT and MORE are the parts of a row given as html (app.js's classic rows) read into
  // the row's own: its sub text, its shortcut, its count, the mark of a submenu drawn in place.
  const DESC = '.msub, .nm-sub, .mi2-d', KEY = '.mkey:not(.mmore)', HINT = '.mhint', MORE = '.mmore';
  const plainText = el => !el.querySelector('*:not(br)');
  // GLYPH are the characters older rows lead with, as the icons they stand for
  const GLYPH = { '⟳': 'refresh', '+': 'plus', '↗': 'external', '⧉': 'copy' };
  // htmlRow reads a row given as html into {label or labelHTML, desc, icon, checked, back, kbd,
  // hint, more, disabled}: its leading .mcheck (✓ a check, ◂ or .mback back, else an icon), its
  // first words the label, a .msub (.nm-sub, .mi2-d) the description, .mkey the shortcut, .mhint a
  // count; a label holding more than words (a badge, a swatch, a dot) keeps its html.
  function htmlRow(html) {
    const t = document.createElement('template');
    t.innerHTML = String(html);
    let root = t.content;
    const out = {};
    if (root.children.length === 1 && !root.textContent.replace(root.children[0].textContent, '').trim() && root.children[0].matches('.m-disabled, [aria-disabled="true"]')) { out.disabled = true; root = root.children[0]; }
    const take = sel => { const el = root.querySelector(sel); if (!el) return null; el.remove(); return el; };
    const lead = [...root.children].find(c => c.matches('.mcheck'));
    if (lead) {
      lead.remove();
      const txt = lead.textContent.trim();
      if (lead.classList.contains('mback') || txt === '◂' || txt === '‹') out.back = true;
      else if (txt === '✓' || lead.classList.contains('on')) out.checked = true;
      else if (GLYPH[txt] && !lead.firstElementChild) out.icon = GLYPH[txt];
      else if (lead.firstElementChild || txt) out.icon = lead.innerHTML;
    }
    // a list's own icon holder after the check (workspaces.js's .ws-mi) is the row's icon
    const own = !out.icon ? [...root.children].find(c => c.matches('.ws-mi')) : null;
    if (own) { own.remove(); if (own.innerHTML.trim()) out.icon = own.innerHTML; }
    const desc = take(DESC), key = take(KEY), hint = take(HINT), more = take(MORE);
    if (desc && desc.textContent.trim()) out.desc = desc.textContent.trim();
    if (key && key.textContent.trim() && key.textContent.trim() !== '▸') out.kbd = key.textContent.trim();
    else if (key) out.more = true;
    if (hint && hint.textContent.trim()) out.hint = hint.textContent.trim();
    if (more) out.more = true;
    const words = root.textContent.replace(/\s+/g, ' ').trim();
    const parts = [...root.childNodes].filter(n => n.nodeType === 1 || n.textContent.trim());
    if (parts.every(n => n.nodeType !== 1 || plainText(n))) out.label = words;
    else { out.labelHTML = parts.length === 1 && parts[0].nodeType === 1 && parts[0].matches('span:not([class])') ? parts[0].innerHTML : [...root.childNodes].map(n => (n.nodeType === 1 ? n.outerHTML : esc(n.textContent))).join(''); out.label = words; }
    return out;
  }

  // row is an item with its parts as the row draws them: a row given as html read into them.
  function row(it) {
    if (U.isSep(it) || it.html == null) return it;
    const got = htmlRow(it.html);
    return { ...it, ...got, label: it.label != null ? it.label : got.label, labelHTML: got.labelHTML != null ? got.labelHTML : esc(got.label), disabled: it.disabled || got.disabled, html: undefined };
  }

  function itemHTML(it, i, { checks, icons }, ids) {
    if (U.isSep(it)) return '<div class="msep" role="separator"></div>';
    const label = it.labelHTML != null ? `<span class="cb-mlabel${/</.test(it.labelHTML) ? ' cb-mhtml' : ''}">${it.labelHTML}</span>` : `<span class="cb-mlabel">${esc(it.label)}</span>`;
    const desc = it.desc || it.sub;
    const sub = !!it.items || !!it.more;
    return `<div class="mi cb-mi${it.disabled ? ' disabled' : ''}${it.back ? ' cb-mback' : ''}" role="menuitem" id="${ids}-${i}" data-i="${i}"${it.mid ? ` data-mid="${esc(it.mid)}"` : ''}${it.disabled ? ' aria-disabled="true"' : ''}${it.items ? ' aria-haspopup="menu" aria-expanded="false"' : ''}${it.title ? ` title="${esc(it.title)}"` : ''}>` +
      (checks ? `<span class="cb-mcheck">${it.checked ? '✓' : ''}</span>` : '') +
      (icons || it.back ? `<span class="cb-mic">${it.back ? chevron() : iconHTML(it.icon)}</span>` : '') +
      `<span class="cb-mtext">${label}${desc ? `<span class="cb-mdesc">${esc(desc)}</span>` : ''}</span>` +
      (it.hint ? `<span class="cb-mhint">${esc(it.hint)}</span>` : '') +
      (it.kbd && !sub ? `<kbd class="cb-mkbd">${esc(keyText(it.kbd))}</kbd>` : '') +
      (sub ? `<span class="cb-marrow">${chevron()}</span>` : '') + '</div>';
  }

  // leadGutter tells whether a drawn menu keeps a leading column: one row is checked (or leads
  // back), or at least two have an icon (menuutil.gutter).
  function leadGutter(el) {
    const rows = [...el.querySelectorAll('.cb-mi')];
    return rows.some(d => (d.querySelector('.cb-mcheck') || {}).textContent === '✓') || rows.filter(d => { const ic = d.querySelector('.cb-mic'); return ic && ic.innerHTML.trim(); }).length >= 2;
  }

  // render builds a level's element (the host's, #menu, for showMenu's), measured off screen; the
  // caller places it. Its listeners read the level the element shows now.
  function render(items, depth, host) {
    const el = host || document.createElement('div');
    if (!host) el.id = `cb-menu-${M.seq || 0}-${depth}`;
    el.className = 'menu cb-menu';
    el.setAttribute('role', 'menu');
    el.tabIndex = -1;
    el.removeAttribute('aria-activedescendant');
    el.dataset.depth = String(depth);
    delete el.dataset.order;
    el.style.maxHeight = '';
    const rows = items.map(row);
    const cols = U.gutter(rows.map(it => (it && typeof it === 'object' ? { check: !!it.checked || !!it.back, icon: !!it.icon } : it)));
    el.innerHTML = rows.map((it, i) => itemHTML(it, i, cols, el.id + '-' + depth)).join('');
    el.classList.toggle('nogutter', !cols.checks && !cols.icons);
    el.style.visibility = 'hidden';
    el.style.left = '0px';
    el.style.top = '0px';
    if (!el.isConnected) document.body.appendChild(el);
    const level = { el, items: rows, on: -1, parent: null, parentIndex: -1, depth, host: !!host };
    el.cbLevel = level;
    if (!el.cbBound) {
      el.cbBound = true;
      const lv = () => el.cbLevel;
      el.addEventListener('mousedown', e => e.preventDefault()); // keep the focus and selection where they are
      el.addEventListener('contextmenu', e => e.preventDefault());
      el.addEventListener('mousemove', e => { const mi = e.target.closest('.cb-mi'); if (mi && lv()) hover(lv(), +mi.dataset.i); });
      el.addEventListener('mouseenter', () => { if (lv()) onEnter(lv()); });
      el.addEventListener('mouseleave', e => { if (lv()) onLeave(lv(), e); });
      el.addEventListener('click', e => { const mi = e.target.closest('.cb-mi'); if (mi && lv()) choose(lv(), +mi.dataset.i, false, e); });
    }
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
    if (el) level.el.setAttribute('aria-activedescendant', el.id); else level.el.removeAttribute('aria-activedescendant');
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
      const had = l.el.contains(document.activeElement);
      // showMenu's host stays in the page, empty and hidden, for what asks whether #menu shows
      if (l.host) { l.el.cbLevel = null; l.el.innerHTML = ''; l.el.className = 'menu hidden'; l.el.style.visibility = ''; } else l.el.remove();
      if (l.parent) { const p = itemEl(l.parent, l.parentIndex); if (p) p.setAttribute('aria-expanded', 'false'); }
      if (had && l.parent && M.levels.includes(l.parent)) l.parent.el.focus({ preventScroll: true });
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
      if (level.el.contains(document.activeElement)) sub.el.focus({ preventScroll: true });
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

  function choose(level, i, keyboard, e) {
    const it = level.items[i];
    if (!it || U.isSep(it) || it.disabled) return;
    if (it.items) {
      const depth = M.levels.indexOf(level), sub = M.levels[depth + 1];
      setActive(level, i);
      clearTimeout(M.timer);
      if (sub && sub.parentIndex === i) { if (keyboard) setActive(sub, U.edge(sub.items, 1)); } else openSub(level, i, keyboard);
      return;
    }
    // showMenu's rows run before the menu goes (app.js's rule): one answering true keeps it, having
    // drawn it again; one that opened another menu keeps that one
    if (level.host) {
      const seq = M.seq, ev = e || { target: itemEl(level, i), preventDefault() {}, stopPropagation() {} };
      let r;
      try { r = typeof it.action === 'function' ? it.action(ev) : undefined; } catch (err) { report(err); }
      if (r && typeof r.then === 'function') r.catch(report);
      if (r === true) { if (e) e.stopPropagation(); return; }
      if (M.seq === seq) close();
      return;
    }
    // the keyboard goes back to what had it before the menu, so a dialog the item opens gives it back there
    const from = M.from, quiet = M.byPointer, lost = () => !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;
    close();
    if (from && from !== document.body && from.isConnected && lost()) giveBack(from, quiet);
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
    else if (k === 'Escape') { take(); if (M.levels.length > 1) closeFrom(M.levels.length - 1); else { const to = M.opener, quiet = M.byPointer; close(); if (to && to.isConnected && typeof to.focus === 'function') giveBack(to, quiet); } }
    else if (k === 'Enter' || k === ' ') { take(); if (level.on >= 0) choose(level, level.on, true); }
    else if (MODIFIERS.test(k)) { /* a modifier alone: the menu stays */ }
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      take();
      const i = U.typeahead(level.items, level.on, k);
      if (i >= 0) setActive(level, i);
    } else close(); // any other key closes the menu and does its usual job
  }
  window.addEventListener('keydown', onKey, true);

  // KEEP are the anchors that draw showMenu's menu again on their own click (app.js's rule), and an
  // anchor element toggles its menu itself
  const KEEP = '#projBtn, #tbProject, #tbBase, #chgFilter, [data-menu]';
  function onDown(e) {
    const t = e.target;
    if (t.closest && t.closest('.cb-menu')) return;
    const o = M.opts || {};
    if (o.host && t.closest && (t.closest(KEEP) || (o.anchor instanceof Element && o.anchor.contains(t)))) return;
    close();
  }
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
  // typing is where the keyboard stays while a menu shows: a field, an editor or a terminal keeps its
  // caret and selection, so a menu opened from one is read out by its rows' own role alone
  // (a region marked data-own-keys, the Tree or a dialog, is no place of typing: a menu button in it
  // is a menu button, Z8-14)
  const typing = el => !!(el && el.closest && el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor, .xterm'));

  // trigger marks the element a menu opened from as a menu button, expanded while its menu shows
  // (aria-haspopup, aria-expanded, aria-controls): every trigger, from the one opener.
  function trigger(anchor, menuEl) {
    if (!(anchor instanceof Element) || typing(anchor)) return null;
    if (!anchor.hasAttribute('aria-haspopup')) anchor.setAttribute('aria-haspopup', 'menu');
    anchor.setAttribute('aria-expanded', 'true');
    if (menuEl.id) anchor.setAttribute('aria-controls', menuEl.id);
    return anchor;
  }

  // follow keeps a menu button's state on the control that replaces it while its menu shows (the rail
  // or a pane head redrawn, Z8-14): the one control of the same tag, first class, data-* attributes and
  // aria-label is marked expanded, and Esc gives the keyboard back to it.
  const signature = el => {
    const cls = el.classList[0], attrs = [...el.attributes].filter(a => /^data-|^aria-label$/.test(a.name)).map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
    return cls || attrs ? el.tagName.toLowerCase() + (cls ? '.' + CSS.escape(cls) : '') + attrs : '';
  };
  let watcher = null;
  function follow(on) {
    if (watcher) { watcher.disconnect(); watcher = null; }
    if (!on || !M.trigger || typeof MutationObserver === 'undefined') return;
    const sig = signature(M.trigger);
    if (!sig) return;
    watcher = new MutationObserver(() => {
      if (!M.trigger || M.trigger.isConnected || !M.levels.length) return;
      const same = document.querySelectorAll(sig);
      if (same.length !== 1) return;
      const was = M.trigger;
      M.trigger = trigger(same[0], M.levels[0].el);
      if (M.opener === was) M.opener = M.trigger;
    });
    watcher.observe(document.body, { childList: true, subtree: true });
  }

  // open shows a menu at the pointer (x, y), or below opts.anchor (an element or a rect). opts:
  // order names the list its rows are reordered in, select 'first' highlights the first item (a menu opened from the keyboard), onClose runs when
  // it closes. It returns {close} or null when no item is left to show.
  function open(x, y, items, opts = {}) {
    close();
    M.seq = (M.seq || 0) + 1;
    const list = U.visible(resolve(items) || []);
    if (!list.length) return null;
    const host = opts.host ? document.querySelector(opts.host) : null;
    const level = render(list, 0, host);
    if (opts.order) level.el.dataset.order = opts.order; // the list its rows are reordered in (reorder.js)
    M.levels = [level];
    M.opts = opts;
    M.from = document.activeElement;
    M.byPointer = viaPointer;
    M.opener = opts.anchor && typeof opts.anchor.focus === 'function' ? opts.anchor : M.from; // where Esc puts the keyboard back
    M.trigger = trigger(opts.anchor, level.el);
    follow(true);
    if (host) host.classList.remove('hidden');
    const w = level.el.offsetWidth, h = level.el.offsetHeight;
    if (opts.anchor && opts.beside) show(level, U.placeSub(rectOf(opts.anchor), w, h, innerWidth, innerHeight, { overlap: -6 })); // a rail tile's: to its right, as a submenu sits
    else if (opts.anchor) {
      // by its anchor, below or above, never taller than that side (it scrolls inside)
      const p = U.placeAnchored(rectOf(opts.anchor), w, h, innerWidth, innerHeight);
      level.el.style.maxHeight = p.maxHeight + 'px';
      show(level, p);
    } else show(level, U.place(x, y, w, h, innerWidth, innerHeight));
    if (CB.motion) CB.motion.enter(level.el, { grow: false, dy: -4 });
    if (opts.select === 'first') setActive(level, U.edge(list, 1));
    // a menu button's menu takes the keyboard, its highlighted row read out (aria-activedescendant);
    // a menu over a field, an editor or a terminal leaves the keyboard there
    if (M.trigger && !typing(M.from)) level.el.focus({ preventScroll: true });
    listen(true);
    return { close, el: level.el };
  }

  function close() {
    clearTimeout(M.timer);
    if (!M.levels.length) return false;
    // each level goes at once; a still copy of it fades where it was, not a menu to anything that asks
    if (CB.motion) for (const l of M.levels) CB.motion.dismiss(l.el, { dy: -4, drop: ['menu', 'cb-menu'] });
    const had = M.levels.some(l => l.el.contains(document.activeElement));
    closeFrom(0);
    follow(false);
    if (M.trigger) { M.trigger.setAttribute('aria-expanded', 'false'); M.trigger.removeAttribute('aria-controls'); M.trigger = null; }
    // the keyboard the menu took goes back where it was
    const back = [M.from, M.opener].find(x => x && x !== document.body && x.isConnected && typeof x.focus === 'function');
    if (had && back) back.focus({ preventScroll: true });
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
    // show is app.js's showMenu: the menu in #menu by an anchor (an element or {getBoundingClientRect}),
    // its items given as html or as rows, its order list in items.order
    show: (anchor, items) => open(0, 0, items, { anchor, host: '#menu', order: (items && items.order) || '' }),
    close,
    isOpen: () => M.levels.length > 0,
    leadGutter,
  };
})();
