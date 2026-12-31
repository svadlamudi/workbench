'use strict';
// shell.js: the shell's registries on window.CB, which slices program against: prefs (CB.prefs), the
// top tabs (CB.shell.tabs), the header's one primary (CB.shell.primary), the shared menus
// (CB.shell.menus), the popover layer (CB.shell.pop), help (CB.helpOverlay) and the panes
// (CB.panes, over app.js's three pane slots, CB.rp.slots / CB.rpTabs). Registering an id already taken
// replaces it, so a script loading later overrides a default.
(() => {
  const CB = window.CB;
  const U = shellutil;
  const escHTML = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safe = (fn, fallback) => { try { return fn(); } catch (err) { console.error(err); return fallback; } };
  const byOrder = (a, b) => (a.order || 0) - (b.order || 0);
  const icon = (name, size) => (CB.icon ? CB.icon(name, size) : '');
  CB.shell = CB.shell || {};

  // ---------------------------------------------------------------- prefs

  const OVERRIDE = 'layoutOverride.';
  const prefFns = new Map();
  const tellPref = (key, value) => { for (const fn of prefFns.get(key) || []) safe(() => fn(value, key)); };

  CB.prefs = {
    get(key, def, { workspace } = {}) {
      if (workspace) {
        const o = store.get(OVERRIDE + workspace, null);
        if (o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, key)) return U.prefValue(key, o[key]);
      }
      const v = store.get(key, undefined);
      if (v === undefined) return def !== undefined ? def : U.prefValue(key, undefined);
      return U.prefValue(key, v);
    },
    set(key, value, { workspace } = {}) {
      if (workspace) {
        const o = store.get(OVERRIDE + workspace, {}) || {};
        store.set(OVERRIDE + workspace, { ...o, [key]: value });
      } else store.set(key, value);
      tellPref(key, CB.prefs.get(key, undefined, { workspace }));
      CB.emit('pref', { key, workspace: workspace || '' });
    },
    reset(key, { workspace } = {}) {
      if (workspace) {
        const o = { ...(store.get(OVERRIDE + workspace, {}) || {}) };
        delete o[key];
        store.set(OVERRIDE + workspace, o);
      } else safe(() => localStorage.removeItem('cb.' + key));
      tellPref(key, CB.prefs.get(key, undefined, { workspace }));
      CB.emit('pref', { key, workspace: workspace || '' });
    },
    on(key, fn) {
      prefFns.set(key, [...(prefFns.get(key) || []), fn]);
      return () => prefFns.set(key, (prefFns.get(key) || []).filter(f => f !== fn));
    },
  };
  addEventListener('storage', e => {
    if (!e.key || !e.key.startsWith('cb.') || e.key.startsWith('cb.' + OVERRIDE)) return;
    const key = e.key.slice(3);
    if (prefFns.has(key)) tellPref(key, CB.prefs.get(key));
  });

  // ---------------------------------------------------------------- popover

  const popEl = () => document.getElementById('pop');
  let popTimer = 0;
  // pressed is the box of the control last pressed: a tip stays away from it until the pointer leaves
  // that box, also when the press redraws the control under a still pointer (a new element, so its
  // hover fires again).
  let pressed = null;
  const within = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const onPressed = anchor => { if (!pressed || !anchor) return false; const r = anchor.getBoundingClientRect(); return within(pressed, (r.left + r.right) / 2, (r.top + r.bottom) / 2); };
  CB.shell.pop = {
    show(anchor, content, { side = 'bottom', interactive = false, delay = 0 } = {}) {
      clearTimeout(popTimer);
      if (!interactive && onPressed(anchor)) return;
      const put = () => {
        const p = popEl();
        if (!p || !anchor || !anchor.isConnected) return;
        if (typeof content === 'string') p.innerHTML = content; else { p.textContent = ''; if (content) p.appendChild(content); }
        p.classList.toggle('pop-interactive', !!interactive);
        p.classList.remove('hidden');
        // measured at the window's corner, so its width is its own, not the room its last place left (W133b)
        p.style.left = p.style.top = '0px';
        const at = U.popAt(anchor.getBoundingClientRect(), p.offsetWidth, p.offsetHeight, side, innerWidth, innerHeight);
        p.style.left = at.x + 'px';
        p.style.top = at.y + 'px';
      };
      if (delay > 0) popTimer = setTimeout(put, delay); else put();
    },
    hide() { clearTimeout(popTimer); const p = popEl(); if (p) p.classList.add('hidden'); },
  };

  // ---------------------------------------------------------------- help

  CB.helpOverlay = { open: () => { if (typeof openHelp === 'function') openHelp(); } };

  // ---------------------------------------------------------------- menus

  const providers = new Map();
  // The menus whose rows the user can put in their own order (reorder.js), each row within its
  // group: ui.order.menu.<id>. An item's menu and a workspace's are one list.
  const ORDERED = { workspace: 'menu.workspace', item: 'menu.workspace', new: 'menu.new', agent: 'menu.agent' };
  // A row's id in its menu's order: its own, else its label, else the text of a row given as html.
  const htmlText = html => String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  const menuIdOf = it => (it && typeof it === 'object' && !it.back ? String(it.mid || it.id || it.label || htmlText(it.html)) : '');
  const isSepItem = it => it === 'sep' || !!(it && it.sep);

  // toCtxItem is an item as CB.menu takes it: a row given as html keeps it (the menu reads its
  // parts), one given as a label has its icon, description (desc, sub or a hint: words under the
  // label), aside (a count, a current choice, at the right), key and check drawn by the menu, and a
  // submenu (submenu, or items read when it opens) opens beside its row.
  function toCtxItem(it) {
    if (isSepItem(it)) return '-';
    if (!it) return null;
    const all = list => (Array.isArray(list) ? list.map(toCtxItem).filter(Boolean) : []);
    const sub = it.submenu || it.items;
    const items = Array.isArray(sub) ? all(sub) : typeof sub === 'function' ? () => { const got = sub(); return got && typeof got.then === 'function' ? got.then(all) : all(got); } : undefined;
    const off = !!it.disabled, run = typeof it.run === 'function' ? it.run : typeof it.action === 'function' ? it.action : null;
    const base = { mid: menuIdOf(it), label: it.label, title: off && it.disabled !== true ? String(it.disabled) : it.title || it.consequence || '', disabled: off, items, action: items || off || !run ? undefined : () => run() };
    if (it.html != null) return { ...base, html: it.html };
    return { ...base, labelHTML: it.labelHTML, icon: it.icon || '', desc: it.desc || it.sub || it.hint || '', hint: it.aside || '', kbd: it.key || '', ...('check' in it ? { checked: !!it.check } : {}) };
  }

  // Esc closes the whole menu at once, wherever the keyboard is: a terminal or an editor under it
  // never gets the key.
  window.addEventListener('keydown', e => {
    const m = document.getElementById('menu');
    if (e.key !== 'Escape' || !m || m.classList.contains('hidden')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    hideMenu();
  }, true);

  CB.shell.menus = {
    set(menuId, provider) { providers.set(menuId, { base: provider, extra: (providers.get(menuId) || { extra: [] }).extra }); },
    extend(menuId, provider) { const was = providers.get(menuId) || { base: null, extra: [] }; providers.set(menuId, { base: was.base, extra: [...was.extra, provider] }); },
    items(menuId, item, anchor) {
      const out = [], got = providers.get(menuId);
      for (const p of got ? [got.base, ...got.extra].filter(Boolean) : []) {
        const got = safe(() => p(item, anchor), []);
        if (Array.isArray(got) && got.length) { if (out.length) out.push('sep'); out.push(...got); }
      }
      return out;
    },
    // lead: rows put first, above a line, outside the user's order (the header's tool icons folded into ⋯)
    open(menuId, anchor, item, { lead = [] } = {}) {
      let raw = CB.shell.menus.items(menuId, item, anchor);
      if ((menuId === 'workspace' || menuId === 'item') && typeof menuutil !== 'undefined' && menuutil.tidyWorkspace) raw = menuutil.tidyWorkspace(raw, { session: hasSession(item), chip: menuId === 'workspace', primary: tidyOpts(item).primary });
      const list = ORDERED[menuId];
      const arranged = list && CB.reorder ? CB.reorder.arranged(list, raw, menuIdOf, isSepItem) : raw;
      const rows = lead.length ? [...lead, 'sep', ...arranged] : arranged;
      if (typeof hideMenu === 'function') hideMenu();
      // a rail tile's menu opens to the tile's right, off the rail; any other's below or above its anchor
      CB.menu.openAt(anchor, rows.map(toCtxItem).filter(Boolean), { order: list || '', beside: !!(anchor && anchor.closest && anchor.closest('.rail')) });
    },
  };

  // hasSession reports whether a workspace's agent session is there (working, waiting or paused).
  function hasSession(x) {
    const it = typeof x === 'string' ? CB.inventory && CB.inventory.get(x) : x;
    const st = it && it.card && it.card.status;
    return ['working', 'starting', 'waiting', 'turn'].includes(st) || !!(it && Array.isArray(it.sessions) && it.sessions.length);
  }

  // tidyOpts are what a workspace's menu leaves out for where it stands: the row the header chip already offers.
  function tidyOpts(x) {
    const it = itemOf(x || currentPath());
    const primary = it.path ? safe(() => CB.shell.primary.currentFor(it), null) : null;
    return { primary: primary ? String(primary.label || '') : '' };
  }

  const itemOf = x => (typeof x === 'string' ? (CB.inventory && CB.inventory.get(x)) || { path: x } : x || {});
  const currentPath = () => (CB.ws && CB.ws.current ? CB.ws.current() : null);
  // DASH_ID is Home's id among the workspaces shown (CB.ws.shown, ⌥Tab's row)
  const DASH_ID = '#dashboard';

  // closeInRail hides a workspace from the rail, or lists it again; a Close is taken back from its
  // toast. Closing the one shown goes to the one shown before it, else Home (wsswitchutil.afterClose),
  // so the rail always marks where you are (AX-01); its Undo comes back to it.
  function closeInRail(it) {
    const here = !it.hidden && !!CB.ws && CB.ws.shown() === it.path;
    CB.inventory.hide(it.path, !it.hidden);
    if (here) {
      const to = wsswitchutil.afterClose(CB.ws.recentAll(), CB.inventory.all(), it.path, DASH_ID);
      if (to === DASH_ID) CB.ws.showHome(); else CB.ws.open(to);
    }
    if (!it.hidden) CB.notify.undo({ key: it.key || '', text: `Closed ${it.key || it.name || String(it.path).split('/').pop()}`, undo: () => { CB.inventory.hide(it.path, false); if (here) CB.ws.open(it.path); } });
  }

  CB.shell.closeInRail = closeInRail;

  CB.shell.menus.set('workspace', x => {
    const it = itemOf(x || currentPath()), path = it.path, key = it.key;
    if (!path) return [];
    const out = [];
    if (key && CB.dash && CB.dash.details) out.push({ label: 'Session details', title: `Jira details, local state, hand-off and plans of ${key}`, run: () => CB.dash.details(key) });
    if (CB.ws && CB.ws.menuItems) out.push(...CB.ws.menuItems(path));
    if (key && CB.dash && CB.dash.cardMenu) {
      const sub = safe(() => CB.dash.cardMenu('t:' + key), []);
      if (sub.length) out.push('sep', { label: 'Ticket', submenu: sub });
    }
    if (CB.inventory) out.push('sep', { label: it.hidden ? 'Show in the rail' : 'Close', title: it.hidden ? 'List it in the rail again' : 'Hide it from the rail; its sessions keep running', run: () => closeInRail(it) });
    return out;
  });

  CB.shell.menus.set('new', (item, anchor) => {
    const out = [];
    const ws = CB.ws;
    if (ws && ws.addMenuItems) out.push(...ws.addMenuItems(anchor));
    out.push('sep', { label: 'Add project folder…', run: () => { if (typeof addProjectDialog === 'function') addProjectDialog(); } });
    return out;
  });

  CB.shell.menus.set('agent', () => [
    { label: 'Send selection to Claude', run: () => { if (CB.claude && CB.claude.sendSelection) CB.claude.sendSelection(); else toast('Select code in the editor first'); } },
    { label: 'Agent chat', run: () => CB.panes.show('agent', 'menu') },
    { label: 'Open terminal', run: () => CB.panes.show('terminal', 'menu') },
  ]);

  CB.shell.menus.set('item', x => {
    const it = itemOf(x);
    if (!it.path) return [];
    return [{ label: 'Open', run: () => CB.inventory.activate(it.path) }, 'sep', ...CB.shell.menus.items('workspace', it)];
  });

  // ---------------------------------------------------------------- primary

  const primaries = new Map();
  // runAsked runs a primary, first asking its spec's confirm (item => a CB.confirm question, or null to
  // ask nothing) with the keyboard on Cancel: the primaries the owner's modal rule covers (merge,
  // approve, push on GitHub) carry one (primaryguard.test.js). Unanswerable, it runs nothing. A spec
  // with asks 'dialog' asks it in a dialog of its own, run(item, q): its button is the action, and the
  // same dialog then shows the work (design/bg-work/SPEC.md 3.1, a confirm first).
  function runAsked(spec, item) {
    const q = spec.confirm ? safe(() => spec.confirm(item), null) : null;
    if (!q) return spec.run(item);
    if (spec.asks === 'dialog') return spec.run(item, q);
    if (!CB.confirm) return false;
    return CB.confirm({ ...q, start: 'cancel' }).then(yes => (yes ? spec.run(item) : false));
  }
  CB.shell.primary = {
    register(spec) {
      if (!spec || !spec.id) return;
      primaries.set(spec.id, spec);
      CB.emit('primary', { id: spec.id });
    },
    unregister(id) { if (primaries.delete(id)) CB.emit('primary', { id }); },
    list: () => [...primaries.values()].sort(byOrder).map(p => p.id),
    current(path) {
      const p = path || currentPath();
      const item = p && CB.inventory ? CB.inventory.get(p) : null;
      return item ? CB.shell.primary.currentFor(item) : null;
    },
    // candidatesFor are the primaries that apply to item, in order, each with next, the header's
    // Next for a primary that is the user's step (a spec's next), '' otherwise.
    candidatesFor(item) {
      const ctx = { path: item.path, tab: CB.shell.tabs.current() };
      const out = [];
      for (const spec of [...primaries.values()].sort(byOrder)) {
        if (!safe(() => spec.applies(item, ctx), false)) continue;
        const disabled = spec.disabled ? safe(() => spec.disabled(item), '') : '';
        out.push({
          id: spec.id,
          label: safe(() => spec.label(item), spec.id),
          consequence: spec.consequence ? safe(() => spec.consequence(item), '') : '',
          next: spec.next ? safe(() => spec.next(item), '') : '',
          disabled: disabled || '',
          run: () => runAsked(spec, item),
        });
      }
      return out;
    },
    // currentFor is item's primary: the one that acts on its step (item.step.primary, steputil.js),
    // none when its step has no primary; before a step is known, the first that applies.
    currentFor(item) {
      const all = CB.shell.primary.candidatesFor(item);
      if (!item.step) return all[0] || null;
      const step = CB.inventory && CB.inventory.stepFor ? CB.inventory.stepFor(item, all) : item.step;
      return all.find(p => p.id === step.primary || !steputil.knows(p.id)) || null;
    },
  };

  // ---------------------------------------------------------------- top tabs
  // Legacy tabs are views of the dashboard (#dash, dashboard.js); others mount into a section of
  // #tabview, shown over the dashboard. current() is '' while a workspace shows. The tabs are the
  // Home area's first row (#homebar), shown only while the Home entry of the workspace bar
  // (CB.shell.home, the anvil) is active: one of the listed tabs shows. There is no top bar.

  const tabs = new Map();
  const VIEW_TAB = { today: 'home', board: 'board', queue: 'envs' };
  const LAST_TAB = 'shell.lastTab';
  // bootView is the Dashboard's view as the page left it (board.view {view, day}), read before its
  // first show writes the day it opens on (the morning rule): the boot restores the last top view
  // (lastTab), unless it is a new day and Start each day on Home is on (board.todayFirst)
  const bootView = store.get('board.view', null);
  let active = '';      // the tab chosen last while the dashboard shows
  let mounted = '';     // the non-legacy tab whose section is mounted
  let underFrom = '';   // the view a page under a view (spec.under) was opened from
  const listed = id => !!id && tabs.has(id) && !tabs.get(id).hidden;

  const legacyOf = t => (t && t.legacy && (typeof dashutil === 'undefined' || dashutil.dashViews().includes(t.legacy)) ? t.legacy : '');
  const dashVisible = () => !!(CB.dash && CB.dash.visible && CB.dash.visible());
  const tabview = () => document.getElementById('tabview');
  const sectionOf = id => {
    const host = tabview();
    if (!host) return null;
    let s = host.querySelector(`:scope > section.tabview[data-tab="${CSS.escape(id)}"]`);
    if (!s) {
      s = document.createElement('section');
      s.className = 'tabview hidden';
      s.dataset.tab = id;
      host.appendChild(s);
    }
    return s;
  };

  function unmountCurrent() {
    if (!mounted) return;
    const t = tabs.get(mounted), s = sectionOf(mounted);
    if (t && t.unmount) safe(() => t.unmount());
    if (s) s.classList.add('hidden');
    mounted = '';
  }

  function hideTabview() {
    unmountCurrent();
    const host = tabview();
    if (host) host.classList.add('hidden');
    coverDash();
  }

  // coverDash takes the keyboard from the dashboard while a top tab is drawn over it (Z8-02): its
  // header and views stay laid out under #tabview, and Tab would walk them unseen.
  function coverDash() {
    const dash = document.getElementById('dash'), host = tabview();
    if (dash) dash.inert = !!host && !host.classList.contains('hidden');
  }

  function coverWithDashboard() {
    if (dashVisible()) return;
    if (CB.ws && CB.ws.coverDashboard) CB.ws.coverDashboard();
    else if (CB.dash && CB.dash.show) CB.dash.show();
  }

  // MERGED are the ids of tabs that became part of another: Needs you is Home's list.
  const MERGED = { needs: 'home' };
  function showTab(id, via = 'api') {
    id = MERGED[id] || id;
    const t = tabs.get(id);
    if (!t) return false;
    const was = currentTab();
    if (t.under && was !== id) underFrom = listed(was) ? was : '';
    noteLeaving(id);
    active = id;
    coverWithDashboard();
    // The dashboard's first show of a day turns to Today, whose tab may have shown on the way
    active = id;
    if (listed(id)) store.set(LAST_TAB, id);
    const legacy = legacyOf(t);
    if (legacy) {
      hideTabview();
      if (CB.dash && CB.dash.view && CB.dash.view() !== legacy && CB.dash.setView) CB.dash.setView(legacy);
      if (t.onShow) safe(() => t.onShow());
    } else {
      if (mounted !== id) {
        unmountCurrent();
        const s = sectionOf(id);
        if (s) {
          s.classList.remove('hidden');
          if (t.mount) safe(() => t.mount(s));
          mounted = id;
        }
      }
      const host = tabview();
      if (host) host.classList.remove('hidden');
      coverDash();
    }
    // the view switched to fades in over --motion-fast (W58-10), from a workspace or another view
    const surface = legacy ? document.getElementById('dash') : sectionOf(id);
    if (was !== id && surface && CB.motion) CB.motion.enter(surface, { grow: false, dy: 0 });
    renderTabs();
    CB.emit('tab', { id, via });
    return true;
  }

  function currentTab() {
    if (!dashVisible()) return '';
    if (active && tabs.has(active)) {
      const t = tabs.get(active);
      if (!legacyOf(t) || !CB.dash.view || CB.dash.view() === legacyOf(t)) return active;
    }
    const v = CB.dash.view ? CB.dash.view() : '';
    return VIEW_TAB[v] && tabs.has(VIEW_TAB[v]) ? VIEW_TAB[v] : active;
  }

  function badgeOf(t) {
    if (!t.badge) return null;
    const b = safe(() => t.badge(), null);
    return b && +b.n > 0 ? b : null;
  }

  // viewOrder puts the top views in the order the user gave them (ui.order.views, reorder.js): the
  // Home tab row and the anvil's card share it.
  const viewOrder = list => (CB.reorder ? CB.reorder.sort('views', list) : list);
  CB.prefs.on('ui.order.views', () => renderTabs());

  const tabsDrawn = new WeakMap();
  function renderTabs() {
    const host = document.getElementById('homeTabs');
    if (!host) return;
    coverDash();
    const cur = currentTab(), spec = tabs.get(cur) || {}, home = listed(cur) || !!spec.under, marked = spec.under || cur;
    document.getElementById('app').classList.toggle('home-on', home);
    const back = backHTML();
    placeHeaderBack(cur ? '' : back);
    document.getElementById('homebar').classList.toggle('hidden', !cur || !home);
    const shown = viewOrder([...tabs.values()].filter(t => !t.hidden).sort(byOrder)), stop = shown.some(t => t.id === marked) ? marked : (shown[0] || {}).id;
    // one tab stop, the selected tab's: the arrows move along the row (tabKey)
    const html = !home ? '' : shown.map(t => {
      const b = badgeOf(t);
      const words = t.short ? `<span class="tab-full">${escHTML(t.label)}</span><span class="tab-short" aria-hidden="true">${escHTML(t.short)}</span>` : `<span>${escHTML(t.label)}</span>`;
      return `<button class="tab" role="tab" data-tab="${escHTML(t.id)}" aria-selected="${t.id === marked}" tabindex="${t.id === stop ? 0 : -1}"${b && b.tip ? ` title="${escHTML(b.tip)}"` : ''}>`
        + `${words}${b ? `<span class="tab-badge"${b.you ? ' data-you' : ''}>${+b.n}</span>` : ''}</button>`;
    }).join('');
    // a redraw (a badge's count, the order, a tab registered) keeps the keyboard where it was: the
    // same markup is not drawn again, and a tab that had the focus has it back with the tab stop
    if (tabsDrawn.get(host) !== html) {
      const had = host.contains(document.activeElement) ? document.activeElement.closest('[data-tab]') : null;
      host.innerHTML = html;
      tabsDrawn.set(host, html);
      const to = had && [...host.querySelectorAll('[data-tab]')].find(t => t.dataset.tab === had.dataset.tab);
      if (to) {
        for (const t of host.querySelectorAll('[data-tab]')) t.tabIndex = t === to ? 0 : -1;
        to.focus({ preventScroll: true });
      }
    }
    const tools = document.getElementById('homeTools');
    if (tools) {
      tools.textContent = '';
      const t = home && tabs.get(cur);
      if (t && t.tools) safe(() => t.tools(tools));
    }
    fitTabs();
  }

  // fitTabs gives the row of tabs the room it has (W134e: at 380 and 360 wide Stats was cut to "Sta"):
  // tighter tabs first, then a tab's short label (Envs for Environments, its full name still its
  // accessible name), and if the row still does not fit, it scrolls, the selected tab kept whole in
  // view. Cut is any part of a pixel (wbutil.overflows, as CB.pane.tabsFit reads a pane's tabs), read
  // from the row's start: a row left scrolled reads its end edge in, so a fit that widens its tabs, the
  // browser clamping the scroll to the overflow, would read it as fitting.
  function fitTabs() {
    const host = document.getElementById('homeTabs');
    if (!host || !host.firstElementChild) return;
    host.scrollLeft = 0;
    const over = () => wbutil.overflows(host);
    host.classList.remove('tabs-tight', 'tabs-short');
    if (over()) host.classList.add('tabs-tight');
    if (over()) host.classList.add('tabs-short');
    const sel = host.querySelector('[aria-selected="true"]');
    if (!sel) return;
    const h = host.getBoundingClientRect(), r = sel.getBoundingClientRect();
    if (r.left < h.left) host.scrollLeft -= h.left - r.left;
    else if (r.right > h.right) host.scrollLeft += r.right - h.right;
  }
  // the row fitted again before it is painted as its room changes (its ResizeObserver, after the
  // frame's layout: the window, the view's tools beside it; the row takes the bar's room whatever its
  // tabs, so a fit changes nothing of its box and the observer's delivery ends there) or the page's
  // fonts load; a redraw (a count, a tab more) fits as it draws (renderTabs)
  const tabsRO = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => fitTabs()) : null;
  function watchRow() { const row = document.getElementById('homeTabs'); if (row && tabsRO) tabsRO.observe(row); }
  if (document.getElementById('homeTabs')) watchRow(); else addEventListener('DOMContentLoaded', watchRow);
  if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => fitTabs());

  // ---------------------------------------------------------------- the way back
  // Leaving a workspace for a top view (Home, Board, Environments, Stats, Settings…)
  // remembers the workspace; while that view shows, its avatar on the rail keeps a quiet ring
  // (rail.js data-from) and a click on it, Esc (once the view has nothing of its own to close), ⌘[ and
  // the browser's Back return to it as it was left; the workspace then offers the way back to the
  // view, so the two toggle. No top view nor Settings carries a way back of its own: the rail's or
  // the Tree's ring is it (wstree.js data-from too). Opening another workspace forgets it.

  let leftWorkspace = '';
  // A workspace opened from a listed top view (a Board card, an ask on Home) remembers
  // that view: "‹ Back to Board" heads the workspace header's first line, ⌘[ and the browser's Back return to the view with
  // its scroll places; its filters live in the view. ⌘[ is only taken from the editor while there is
  // such a view to return to.
  let cameFrom = null, returningTo = '', restoring = false, priorLeft = '', leftByReturn = false;
  const scrolls = new Map(); // tab id → Map(element → { path, top, left })
  const workspaceShown = () => (!dashVisible() && CB.ws && CB.ws.current ? CB.ws.current() || '' : '');
  // openedFrom is the workspace an action opened the one shown from ({from, to}: a split-off lands in
  // its new workspace): its header's way back names that workspace until another one shows.
  let openedFrom = null;
  // seeded is the workspace a page that loaded on a top view leads back to, the one shown last before
  // the load, while no workspace was left for the view since: read from the inventory, so Back names
  // it once the workspaces are known and never a bare folder first.
  const seeded = () => {
    if (leftWorkspace || leftByReturn || !currentTab() || !CB.ws || !CB.ws.recentAll || !CB.inventory) return '';
    return backutil.lastWorkspace(CB.ws.recentAll(), CB.inventory.all().filter(i => !i.hidden && !i.archived).map(i => i.path));
  };
  // A page under a view (a tab's spec.under: the review request under the Board) marks that
  // view in the row and leads back to the view it was opened from (underFrom), whose tab is the way
  // back on screen; opened from a workspace, it leads back there as any view does.
  const backTarget = () => {
    const t = tabs.get(currentTab());
    if (t && t.under && underFrom) return { kind: 'view', id: underFrom, under: true };
    return backutil.backTarget({ tab: currentTab(), workspace: workspaceShown(), left: leftWorkspace || seeded(), from: cameFrom, origin: openedFrom });
  };
  const viewRoot = () => document.getElementById('dash') || document.body;

  function noteLeaving(id) {
    returningTo = '';
    if (restoring) return;
    const path = workspaceShown();
    if (!path) return;
    leftWorkspace = path;
    leftByReturn = false;
    cameFrom = null;
    priorLeft = '';
    scrolls.delete(id);
    if (!(history.state && history.state.view)) safe(() => history.pushState({ view: id }, ''));
  }

  function noteEntering() {
    const id = active;
    if (returningTo && returningTo === workspaceShown()) return;
    if (cameFrom || !listed(id)) return;
    const left = leftByReturn ? '' : leftWorkspace || priorLeft;
    if (left && left === workspaceShown()) return;
    cameFrom = { id, left, scroll: [...(scrolls.get(id) || new Map()).values()] };
    if (history.state && history.state.view) safe(() => history.pushState({ from: id }, ''));
  }

  document.addEventListener('scroll', e => {
    const id = currentTab(), el = e.target;
    if (!id || !el || el.nodeType !== 1 || !viewRoot().contains(el)) return;
    if (!scrolls.has(id)) scrolls.set(id, new Map());
    scrolls.get(id).set(el, { el, path: backutil.scrollPath(el, viewRoot()), top: el.scrollTop, left: el.scrollLeft });
  }, true);

  function restoreScroll(marks) {
    for (const m of marks) {
      const el = m.el && m.el.isConnected ? m.el : m.path && safe(() => viewRoot().querySelector(m.path), null);
      if (el && (el.scrollTop !== m.top || el.scrollLeft !== m.left)) el.scrollTo(m.left, m.top);
    }
  }

  function backHTML() {
    const to = backTarget();
    if (!to || to.under) return '';
    const label = to.kind === 'view' ? (tabs.get(to.id) || {}).label || to.id
      : backutil.backLabel(CB.inventory && CB.inventory.get ? CB.inventory.get(to.path) : null, to.path);
    const tip = to.kind === 'view' ? `Back to ${label} as you left it (⌘[)` : to.opened ? `Back to ${label}, where this workspace came from (⌘[)` : `Back to ${label}, the workspace you were in (⌘[)`;
    return `<button type="button" class="tab-back" data-back data-to="${to.kind}" title="${escHTML(tip)}" aria-label="Back to ${escHTML(label)}">${icon('chevron-right', 13)}<span>${escHTML(label)}</span></button>`;
  }

  // placeHeaderBack keeps the way back to a view at the left of the workspace header's first line,
  // which wsheader.js redraws on its own: the button is put back whenever that line changes.
  let headerBack = '', headerBackPlaced = '';
  const headerLine = document.getElementById('wsheadLine1');
  function placeHeaderBack(html = headerBack) {
    headerBack = html;
    if (!headerLine) return;
    const was = headerLine.querySelector(':scope > [data-back]');
    if (was ? headerBackPlaced === html && was === headerLine.firstElementChild : !html) return;
    if (was) was.remove();
    headerBackPlaced = html;
    if (html) headerLine.insertAdjacentHTML('afterbegin', html);
  }
  if (headerLine) new MutationObserver(() => placeHeaderBack()).observe(headerLine, { childList: true });

  // The Back button and ⌘[ toggle between a workspace and a view without the browser moving, so they
  // keep its history in step (backutil.historyStep): the browser's Back after a toggle then takes
  // the toggle back, and Forward takes it again. popping is set while the browser itself moves.
  // ownStep marks the one popstate that the shell's own step back brings, which changes nothing.
  let popping = false, ownStep = 0;
  function stepHistory(to, id) {
    if (popping) return;
    const step = backutil.historyStep(to, history.state);
    if (step === 'back') {
      clearTimeout(ownStep);
      ownStep = setTimeout(() => { ownStep = 0; }, 1000);
      safe(() => history.back());
    } else if (step) safe(() => history.pushState({ [step]: id }, ''));
  }

  function backToWorkspace(path) {
    if (!CB.ws || !CB.ws.open) return false;
    const id = currentTab();
    stepHistory('workspace', id);
    leftWorkspace = '';
    cameFrom = listed(id) ? { id, left: '', scroll: [...(scrolls.get(id) || new Map()).values()] } : null;
    openedFrom = null;
    returningTo = path;
    hideTabview();
    CB.ws.open(path);
    renderTabs();
    return true;
  }

  function backToView(from) {
    const after = backutil.viewAfterReturn(from, workspaceShown());
    cameFrom = null;
    restoring = true;
    const shown = showTab(from.id, 'back');
    restoring = false;
    if (!shown) return false;
    stepHistory('view', from.id);
    leftWorkspace = after.left;
    leftByReturn = after.byReturn;
    renderTabs();
    restoreScroll(from.scroll);
    requestAnimationFrame(() => restoreScroll(from.scroll));
    setTimeout(() => { if (currentTab() === from.id) restoreScroll(from.scroll); }, 250);
    return true;
  }

  function goBack() {
    const to = backTarget();
    if (!to) return false;
    if (to.under) return backToView({ id: to.id, left: leftWorkspace, scroll: [...(scrolls.get(to.id) || new Map()).values()] });
    return to.kind === 'view' ? backToView(cameFrom) : backToWorkspace(to.path);
  }

  CB.on('workspace', () => {
    if (currentTab()) return;
    if (openedFrom && ![openedFrom.from, openedFrom.to].includes(workspaceShown())) openedFrom = null;
    priorLeft = leftWorkspace || priorLeft;
    leftWorkspace = '';
    renderTabs();
  });
  // The browser's Back: off a view's entry it returns to the workspace; onto a view's entry, from a
  // workspace opened there, it returns to that view, in one press whatever files were opened since
  // (backutil.popAction).
  window.addEventListener('popstate', e => {
    if (ownStep) { clearTimeout(ownStep); ownStep = 0; return; }
    const act = backutil.popAction(backTarget(), e.state);
    if (act === 'skip') safe(() => history.back());
    else if (act === 'back') { popping = true; try { goBack(); } finally { popping = false; } }
  });
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('[data-back]')) goBack(); });
  // ⌘[ is taken before the editor's own keys see it, and only while there is somewhere to go back
  // to; Esc only from a view, once the view has left it alone: it comes to the window last
  const FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor, .xterm';
  const backKeyOf = e => {
    const to = backTarget();
    return !to ? '' : backutil.backKey(e, {
      overlay: !!document.querySelector('.modal, .menu:not(.hidden), .lightbox'),
      inField: !!(e.target && e.target.closest && e.target.closest(FIELD)),
      view: !!currentTab(),
    });
  };
  window.addEventListener('keydown', e => {
    if (backKeyOf(e) !== 'bracket') return;
    e.preventDefault(); e.stopPropagation();
    goBack();
  }, true);
  window.addEventListener('keydown', e => {
    if (backKeyOf(e) !== 'escape') return;
    e.preventDefault();
    goBack();
  });

  const lastTab = () => { const id = store.get(LAST_TAB, ''); return listed(id) ? id : 'home'; };
  const needsBadge = () => (tabs.has('home') ? badgeOf(tabs.get('home')) : null);

  // The Home entry heads the workspace bar in every nav mode (the rail, the Tree, Tab groups): active
  // while a listed top tab shows, it brings back the tab used last and carries the Needs you badge.
  CB.shell.home = {
    active: () => listed(currentTab()),
    last: lastTab,
    show: (via = 'home') => showTab(lastTab(), via),
    badge: needsBadge,
    title() {
      const b = needsBadge();
      return `Home: back to ${(tabs.get(lastTab()) || {}).label || 'Home'}${b ? ` · ${b.tip || b.n + ' asks'}` : ''}`;
    },
  };

  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('#homeTabs [data-tab]');
    if (b) showTab(b.dataset.tab, 'tab');
  });
  // tabKey moves the focus along the top tabs as a tablist does (Z4-15): ← and → to the one beside,
  // round at the ends, Home and End to the first and last; Enter or Space then opens it (a button's
  // own). With ⌥ the arrows are the tab menu's Move left and Move right, not this.
  document.addEventListener('keydown', e => {
    const b = e.target.closest && e.target.closest('#homeTabs [data-tab]');
    if (!b || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const row = [...b.parentElement.querySelectorAll('[data-tab]')], i = row.indexOf(b), n = row.length;
    const to = row[e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + n) % n];
    e.preventDefault(); e.stopPropagation();
    for (const t of row) t.tabIndex = t === to ? 0 : -1;
    to.focus();
  });

  CB.shell.tabs = {
    register(spec) {
      if (!spec || !spec.id) return;
      const was = tabs.get(spec.id);
      if (was && mounted === spec.id) unmountCurrent();
      tabs.set(spec.id, { order: 0, label: spec.id, ...spec });
      renderTabs();
      if (was && active === spec.id && dashVisible() && !legacyOf(spec)) showTab(spec.id, 'register');
    },
    show: (id, via) => showTab(id, via),
    current: currentTab,
    back: goBack,
    backTarget: () => (currentTab() ? leftWorkspace || seeded() : ''),
    openedFrom: (from, to) => { openedFrom = from && to && from !== to ? { from, to } : null; renderTabs(); },
    backView: () => { const to = backTarget(); return to && to.kind === 'view' ? to.id : ''; },
    // fit fits the row of tabs to its room now (fitTabs), as its observers do after a frame's layout
    fit: () => fitTabs(),
    list: () => viewOrder([...tabs.values()].sort(byOrder)).map(t => ({ id: t.id, label: t.label, icon: t.icon || '', legacy: legacyOf(t), hidden: !!t.hidden })),
    forView: v => VIEW_TAB[v] || '',
    refresh: renderTabs,
  };

  // restoreLast is the boot's first sight of the Dashboard: the top view the page was left on comes
  // back (bootView). Once, and not over a view chosen first (a tab asked for from a workspace); true
  // when it showed one.
  let restored = false;
  function restoreLast() {
    if (restored) return false;
    if (active) { restored = true; return false; }
    if (!dashVisible()) return false;
    restored = true;
    const opened = store.get('board.view', null), last = store.get(LAST_TAB, '');
    const homeFirst = (!bootView || !opened || bootView.day !== opened.day) && store.get('board.todayFirst', true) !== false;
    if (homeFirst || !listed(last) || last === (VIEW_TAB[CB.dash.view()] || 'home')) return false;
    showTab(last, 'boot');
    return true;
  }

  CB.on('dash', () => {
    if (restoreLast()) return;
    if (dashVisible()) {
      if (!active) active = VIEW_TAB[CB.dash.view()] || 'home';
      const t = tabs.get(active);
      if (t && !legacyOf(t) && mounted !== active) { showTab(active, 'dash'); return; }
      renderTabs();
      return;
    }
    noteEntering();
    priorLeft = '';
    hideTabview();
    // a top view left for the workspace: the workspace fades in where the view was (W63-7), as one
    // view fades in over another
    const centre = document.getElementById('center');
    if (centre && CB.motion) CB.motion.enter(centre, { grow: false, dy: 0 });
    renderTabs();
    CB.emit('tab', { id: '', via: 'workspace' });
  });
  CB.on('dash-view', d => {
    if (restoreLast()) return;
    const t = tabs.get(active);
    if (t && !legacyOf(t)) return;
    const next = d && VIEW_TAB[d.view];
    if (next && (!t || legacyOf(t) !== d.view)) active = next;
    renderTabs();
  });
  for (const ev of ['inventory', 'dashboard']) CB.on(ev, () => renderTabs());

  CB.shell.tabs.register({ id: 'home', label: 'Home', order: 10, icon: 'home', legacy: 'today', key: 'T' });
  CB.shell.tabs.register({ id: 'board', label: 'Board', order: 30, icon: 'columns', legacy: 'board', key: 'B' });
  CB.shell.tabs.register({
    id: 'envs', label: 'Environments', short: 'Envs', order: 40, icon: 'server', legacy: 'queue', key: 'Q',
    mount(host) {
      const items = CB.inventory ? CB.inventory.all().filter(i => !i.hidden && i.kind !== 'project') : [];
      host.innerHTML = `<div class="tv-placeholder"><h2>Environments</h2>${items.map(i => `<div class="tv-row">${U.dotHTML(i.state)}<b>${escHTML(i.key || i.name)}</b><span class="tv-title">${escHTML(i.title)}</span><button class="btn" data-sbx="${escHTML(i.path)}">Sandbox</button></div>`).join('') || '<p>No workspaces.</p>'}</div>`;
      host.onclick = e => {
        const b = e.target.closest('[data-sbx]');
        if (!b) return;
        CB.inventory.activate(b.dataset.sbx);
        setTimeout(() => CB.panes.show('env', 'tab'), 0);
      };
    },
  });
  CB.shell.tabs.register({ id: 'stats', label: 'Stats', order: 50, icon: 'chart', legacy: 'today' });

  // ---------------------------------------------------------------- the page's name (G-24)
  // markPage names what shows, in one place: the window's title, the page's one heading (#pageName,
  // for a screen reader: the header already shows the name) and the one main region, the node that
  // shows it (shellutil.mainOf). It runs where the view changes: a top tab (Settings is one), the
  // Grid, a workspace or a project switch, the Dashboard's own view.
  const MAINS = ['center', 'dash', 'tabview', 'overview'];
  function markPage() {
    const grid = !!(CB.overview && CB.overview.view && CB.overview.view());
    const tab = grid ? '' : currentTab(), t = tab ? tabs.get(tab) : null;
    const review = tab === 'board' && CB.dash && CB.dash.boardMode && CB.dash.boardMode() === 'review';
    const view = grid ? 'map' : review ? 'reviews' : tab || 'ws';
    const ws = view === 'ws' && CB.ws && CB.ws.active ? CB.ws.active() : null;
    const project = view === 'ws' && typeof proj === 'function' ? proj() : null;
    const name = U.pageName({ view, label: t ? t.label : '', ws, project });
    const item = ws && CB.inventory && CB.inventory.all ? CB.inventory.all().find(i => i.path === ws.path) : null;
    document.title = U.titleOf(name);
    const h1 = document.getElementById('pageName');
    if (h1) h1.textContent = item && item.title ? `${name} · ${item.title}` : name;
    const main = U.mainOf(view, !!legacyOf(t));
    for (const id of MAINS) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (id === main) { el.setAttribute('role', 'main'); el.setAttribute('aria-labelledby', 'pageName'); } else { el.removeAttribute('role'); el.removeAttribute('aria-labelledby'); }
    }
  }
  CB.shell.markPage = markPage;
  for (const ev of ['tab', 'dash-view', 'overview', 'project-loaded', 'inventory']) CB.on(ev, () => markPage());

  // ---------------------------------------------------------------- panes
  // The three slots' registry over app.js's slot engine (CB.rp.slots): left (the sidebar's Project
  // and Changes views and the Find group), right (#rpanel, its strip #rstrip drawn from here) and
  // bottom (#bpanel: Agent and Terminals). A pane registered with its own element gets a body in
  // its slot's host and, on the right, a strip button; count() badges its strip button.

  const panes = new Map();
  const overrides = new Map();
  const SLOTS = ['left', 'right', 'bottom'];
  if (CB.icons && !CB.icons.has('dash')) CB.icons.add('dash', '<path d="M5 12h14"/>');
  const eng = () => (CB.rp && CB.rp.slots) || null;
  const HOSTS = { right: 'rpanel', bottom: 'bpanel' };
  // A pane's body is in its home slot's host until the user docks the pane elsewhere (dock.js)
  const ANY_HOST = ['rpanel', 'bpanel', 'sidebar'];
  const bodyIn = (slot, id) => document.querySelector(ANY_HOST.map(h => `#${h} > .rp-body[data-rp-pane="${CSS.escape(id)}"]:not([data-override])`).join(', '));
  const dockedSlot = id => { const e = eng(); return e ? e.slotOf(id) : slotOf(id); };
  const toEl = el => (typeof el === 'string' ? document.querySelector(el) : el instanceof Element ? el : null);
  const slotOf = id => (panes.get(id) || {}).slot || apputil.slotOf(id);
  const stripBtn = id => document.querySelector(['rtool', 'view', 'lpane', 'bpane'].map(a => `.vstrip [data-${a}="${CSS.escape(id)}"]`).join(', '));
  // keyOf is a pane's shortcut as this machine writes it (wbutil.keyLabel: ⌘⇧F on a Mac, Ctrl+Shift+F elsewhere)
  const KEYS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const keyOf = spec => (spec.shortcut ? safe(() => wbutil.keyLabel(spec.shortcut, KEYS_MAC), spec.shortcut) : '');

  // A strip or pane-head button has one tooltip source, data-tip, shown by the popover: its native
  // title is moved there, and a script's later `b.title = …` writes data-tip, so no browser tooltip
  // doubles the popover. A button off with its reason (data-why, app.js stripTool) keeps that reason
  // under the title a tool writes again: the tool knows its title, not why the strip has it off.
  const TIP_SEL = '#rstrip .vs-btn, #toolstrip .vs-btn, .pane-head .pane-act, #sbHelp, #sbSearch';
  const TIP_PROP = {
    configurable: true,
    get() { return this.dataset.tip || ''; },
    set(v) {
      const why = this.dataset.why || '', tip = v ? wbutil.keyTip(String(v)) : '';
      if (tip) this.dataset.tip = why && !tip.endsWith(`\n${why}`) ? `${tip}\n${why}` : tip; else delete this.dataset.tip;
      named(this);
    },
  };
  function tipOnly(b) {
    const native = b.getAttribute('title');
    if (native != null) {
      b.removeAttribute('title');
      if (native) b.dataset.tip = wbutil.keyTip(native);
    }
    if (!Object.prototype.hasOwnProperty.call(b, 'title')) Object.defineProperty(b, 'title', TIP_PROP);
    named(b);
  }
  // named gives an icon button its accessible name: its tooltip's first line, without the key.
  function named(b) {
    const line = (b.dataset.tip || '').split('\n')[0].replace(/\s*\((?:Alt|Ctrl|Shift|Cmd|Mod|⌘|⌥)[^()]*\)/, '').trim();
    if (line && (!b.hasAttribute('aria-label') || b.dataset.named === b.getAttribute('aria-label'))) { b.setAttribute('aria-label', line); b.dataset.named = line; }
  }
  const tipAll = () => document.querySelectorAll(TIP_SEL).forEach(tipOnly);
  CB.shell.tipOwned = el => !!(el && el.matches && el.matches(TIP_SEL)); // tips.js leaves these to the popover here
  const tipWatch = new MutationObserver(records => {
    for (const r of records) if (r.target.matches && r.target.matches(TIP_SEL) && r.target.hasAttribute('title')) tipOnly(r.target);
  });
  function watchTips() {
    for (const id of ['rstrip', 'toolstrip']) {
      const el = document.getElementById(id);
      if (el) tipWatch.observe(el, { subtree: true, attributes: true, attributeFilter: ['title'] });
    }
    tipAll();
  }

  // renderStrip draws the right strip's buttons from the registry, in order, keeping a button a
  // script already titled (its tip stays) and the fold toggle last.
  function renderStrip() {
    const strip = document.getElementById('rstrip');
    if (!strip) return;
    const fill = strip.querySelector('.vs-fill');
    for (const s of [...panes.values()].filter(p => p.slot === 'right').sort(byOrder)) {
      let b = document.querySelector(`.vstrip [data-rtool="${CSS.escape(s.id)}"]`);
      const away = !!b && !strip.contains(b); // docked in another slot: its button is on that strip
      if (!b) {
        b = document.createElement('button');
        b.dataset.rtool = s.id;
        b.className = 'hidden';
        b.dataset.tip = s.title + (s.shortcut ? ` (${keyOf(s)})` : '');
      }
      tipOnly(b);
      if (!b.classList.contains('vs-btn')) {
        b.classList.add('vs-btn', 'ib');
        b.insertAdjacentHTML('afterbegin', icon(s.icon || 'more', 16) + `<span class="vs-label">${escHTML(s.title)}</span>`);
        b.setAttribute('aria-label', s.title);
      }
      if (!away) strip.insertBefore(b, fill);
    }
  }

  function ensureBody(spec) {
    const hostId = HOSTS[spec.slot];
    if (!hostId) return null;
    let body = bodyIn(spec.slot, spec.id);
    const el = toEl(spec.el);
    if (el && !ANY_HOST.some(h => el.parentElement && el.parentElement.id === h)) {
      el.classList.add('rp-body');
      el.dataset.rpPane = spec.id;
      document.getElementById(hostId).appendChild(el);
      body = el;
    }
    if (!body) {
      body = document.createElement('div');
      body.className = 'rp-body hidden';
      body.id = 'rp-' + spec.id;
      body.dataset.rpPane = spec.id;
      body.tabIndex = -1;
      document.getElementById(hostId).appendChild(body);
    }
    return body;
  }

  function renderCount(spec) {
    if (!spec.count) return;
    const b = stripBtn(spec.id);
    if (!b) return;
    const c = safe(() => spec.count(), null);
    let badge = b.querySelector('.vs-count');
    if (!c || !(+c.n > 0)) { if (badge) badge.remove(); delete b.dataset.count; return; }
    if (!badge) { badge = document.createElement('span'); badge.className = 'vs-count'; b.appendChild(badge); }
    badge.textContent = c.n;
    badge.toggleAttribute('data-you', !!c.you);
    b.dataset.count = c.tip || String(c.n);
  }

  // tipOf is a strip button's tooltip: "Name · count · key", then any further lines of its tip. A
  // pane with a collapsed line is that one line alone ("Env · e1 ready · Alt+7"), so the tip never
  // says a state twice nor covers the icons below.
  function tipOf(b) {
    const id = b.dataset.rtool || b.dataset.view || b.dataset.lpane || b.dataset.bpane, spec = id ? panes.get(id) : null;
    const [line, ...more] = (b.dataset.tip || '').split('\n');
    const m = /\s*\(((?:Alt|Ctrl|Shift|Cmd|Mod|Meta|⌘|⌥|⌃|⇧|F\d)[^()]*)\)/.exec(line); // a key as keyTip writes it, on any machine
    const key = m ? m[1] : spec ? keyOf(spec) : '', first = m ? (line.slice(0, m.index) + line.slice(m.index + m[0].length)).trim() : line;
    const count = b.dataset.count && !(b.dataset.tip || '').includes(b.dataset.count) ? b.dataset.count : '';
    // pa-scale (D43): a pane's collapsed line (CB.pane.summary) is its strip icon's tooltip, in place of the count
    const said = id && CB.pane && CB.pane.summaryOf ? safe(() => CB.pane.summaryOf(id), '') : '';
    const name = first || (spec && spec.title) || id;
    return [[said ? paneutil.collapsedLine((spec && spec.title) || name, said) : name, said ? '' : count, key].filter(Boolean).join(' · '), ...(said ? [] : more.filter(Boolean))].join('\n');
  }
  document.addEventListener('mouseover', e => {
    const b = e.target.closest && e.target.closest(TIP_SEL);
    if (!b || b.contains(e.relatedTarget)) return;
    tipOnly(b);
    // a strip that opens to icon + label rows on hover names its buttons itself
    if (b.closest('#app[data-strip-hover="expand"]:not([data-strip-style="label"], [data-strip-style="rotated"]) .vstrip') && b.querySelector('.vs-label')) return;
    const tip = tipOf(b);
    if (!tip) return;
    const side = b.closest('#rstrip') ? 'left' : b.closest('#toolstrip') ? 'right' : b.closest('#statusbar') ? 'top' : 'bottom';
    CB.shell.pop.show(b, escHTML(tip).replace(/\n/g, '<br>'), { side, delay: 350 });
  });
  document.addEventListener('mouseout', e => {
    const b = e.target.closest && e.target.closest(TIP_SEL);
    if (!b || b.contains(e.relatedTarget)) return;
    CB.shell.pop.hide();
  });
  // A press hides the popover, but not a press inside an interactive one: its buttons take the click.
  document.addEventListener('mousedown', e => {
    const p = popEl();
    if (p && p.classList.contains('pop-interactive') && p.contains(e.target)) return;
    const b = e.target.closest && e.target.closest('button, [role="button"], [data-tip], [title], a');
    pressed = b ? b.getBoundingClientRect() : null;
    CB.shell.pop.hide();
  }, true);
  document.addEventListener('mousemove', e => { if (pressed && !within(pressed, e.clientX, e.clientY)) pressed = null; }, true);

  // syncOverride mounts or unmounts the override of a pane for the workspace shown.
  function syncOverride(id) {
    const slot = dockedSlot(id), providers = overrides.get(id) || [], body = bodyIn(slot, id);
    const hostEl = (body && body.parentElement) || document.getElementById(HOSTS[slotOf(id)] || 'rpanel');
    const host = document.querySelector(ANY_HOST.map(h => `#${h} > [data-override][data-rp-pane="${CSS.escape(id)}"]`).join(', '));
    if (host && host.parentElement !== hostEl) hostEl.appendChild(host);
    const path = currentPath();
    const item = path && CB.inventory ? CB.inventory.get(path) : null;
    const e = eng();
    const shown = item && e && e.visible(slot) && e.active(slot) === id;
    let want = null, from = null;
    for (const provider of shown ? providers : []) {
      want = safe(() => provider(item), null);
      if (want) { from = provider; break; }
    }
    const was = host && host._renderer;
    if (was && (!want || host._path !== path || host._from !== from)) { safe(() => was.unmount && was.unmount()); host._renderer = null; host.textContent = ''; }
    if (!want) {
      if (host) host.classList.add('hidden');
      if (body) body.classList.remove('pane-overridden');
      return;
    }
    let h = host;
    if (!h) {
      h = document.createElement('div');
      h.className = 'rp-body pane-override';
      h.dataset.rpPane = id;
      h.dataset.override = '';
      hostEl.appendChild(h);
    }
    if (body) body.classList.add('pane-overridden');
    h.classList.remove('hidden');
    if (!h._renderer) { h._renderer = want; h._path = path; h._from = from; safe(() => want.mount(h)); }
  }
  const syncOverrides = () => { for (const id of overrides.keys()) syncOverride(id); };
  const slotArg = idOrSlot => (SLOTS.includes(idOrSlot) ? idOrSlot : dockedSlot(idOrSlot));

  CB.panes = {
    register(spec) {
      if (!spec || !spec.id) return;
      const s = { order: 0, title: spec.id, ...spec, slot: spec.slot || 'right' };
      panes.set(s.id, s);
      if (s.slot === 'right' && !apputil.RP_PLACES.editor.includes(s.id)) apputil.RP_PLACES.editor.push(s.id);
      if (s.slot !== 'left' && (toEl(s.el) || !bodyIn(s.slot, s.id))) { ensureBody(s); if (CB.dock && CB.rp) CB.dock.apply(CB.rp.place(), CB.rp.slots.key()); }
      if (s.offered) CB.rpTabs[s.id] = { ...(CB.rpTabs[s.id] || {}), offered: s.offered };
      renderStrip();
      renderCount(s);
      if (CB.rp) CB.rp.refresh();
    },
    get: id => (panes.has(id) ? { ...panes.get(id) } : null),
    list: slot => [...panes.values()].filter(p => !slot || p.slot === slot).sort(byOrder).map(p => p.id),
    show(id, via = 'api') { const e = eng(); if (e) e.show(dockedSlot(id), id, via); },
    hide(idOrSlot) {
      const e = eng();
      if (!e) return;
      const slot = slotArg(idOrSlot);
      if (SLOTS.includes(idOrSlot) || e.active(slot) === idOrSlot) e.hide(slot);
    },
    toggle(id, via = 'api') { const e = eng(); if (e) e.toggle(dockedSlot(id), id, via); },
    active(slot = 'right') { const e = eng(); return e && e.visible(slot) ? e.active(slot) : ''; },
    visible(slot = 'right') { const e = eng(); return !!e && e.visible(slot); },
    maximize(idOrSlot = 'right', on = true) {
      const e = eng();
      if (!e) return;
      if (!SLOTS.includes(idOrSlot)) CB.panes.show(idOrSlot);
      e.maximize(slotArg(idOrSlot), on);
    },
    maximized: (slot = 'right') => { const e = eng(); return !!e && e.maximized(slot); },
    minimize(idOrSlot = 'right') { CB.panes.hide(SLOTS.includes(idOrSlot) ? idOrSlot : slotArg(idOrSlot)); },
    // override adds a provider for a pane: the first one that answers a renderer for the workspace
    // wins. It returns a function that takes that provider back; override(paneId) drops them all.
    override(paneId, provider) {
      const providers = overrides.get(paneId) || [];
      if (provider && !providers.includes(provider)) overrides.set(paneId, [...providers, provider]);
      if (!provider) overrides.set(paneId, []);
      syncOverride(paneId);
      return () => {
        overrides.set(paneId, (overrides.get(paneId) || []).filter(p => p !== provider));
        syncOverride(paneId);
      };
    },
    refresh() {
      for (const s of panes.values()) renderCount(s);
      if (CB.rp) CB.rp.refresh();
      syncOverrides();
    },
  };

  CB.on('pane', syncOverrides);
  // events mark the panes' counts, drawn once a frame (CB.draws, perf r33)
  const counts = CB.draws ? CB.draws.surface('pane-counts', () => { syncOverrides(); for (const s of panes.values()) renderCount(s); }) : null;
  for (const ev of ['workspace', 'inventory', 'project']) CB.on(ev, counts ? counts.mark : () => { syncOverrides(); for (const s of panes.values()) renderCount(s); });

  const BUILTIN = [
    ['project', 'left', 'Project', 'folder', 10, 'files', 'Alt+1'], ['changes', 'left', 'Changes', 'diff', 20, 'files', 'Alt+0'], ['find', 'left', 'Find', 'search', 30, 'find', 'Mod+Shift+F'],
    ['comments', 'right', 'Comments', 'comment', 10, 'review'], ['prs', 'right', 'PRs', 'pr', 20], ['ticket', 'right', 'Ticket', 'ticket', 30, '', 'Alt+2'],
    ['plan', 'right', 'Plan', 'plan', 40, '', 'Alt+3'], ['artifacts', 'right', 'QA', 'qa', 50, '', 'Alt+4'], ['env', 'right', 'Env', 'sandbox', 60, '', 'Alt+7'],
    ['rounds', 'right', 'Rounds', 'rounds', 70, 'review', 'Alt+6'], ['stacks', 'right', 'Stacks', 'layers', 80, '', 'Alt+5'], ['walkthrough', 'right', 'Walkthrough', 'route', 90, '', 'F8'],
    ['agent', 'bottom', 'Agent', 'bot', 10], ['terminal', 'bottom', 'Terminals', 'terminal', 20, '', 'Alt+F12'],
  ];
  for (const [id, slot, title, ic, order, group, shortcut] of BUILTIN) {
    if (id !== 'comments' || !panes.has(id)) panes.set(id, { id, slot, title, icon: ic, order, group: group || undefined, shortcut });
  }
  renderStrip();
  watchTips();
})();
