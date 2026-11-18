'use strict';
// overview.js: the Grid (#overview), which shows every workspace as a card over the whole window, as
// macOS's Mission Control shows its windows, while Settings has the workspaces navigated by the Grid
// (CB.ws.nav() 'grid'): the strip's Workspaces button, Ctrl+Alt+W and the palette show it; its ✕,
// Esc, a click beside it and a pick hide it.
// A card per open workspace (the tabs the strip would show) tells what it was asked (its ticket's
// title, its task's, else its Claude session's), where it is at (its sessions, its lane, Next), its
// group, PRs, changed files and last activity; those waiting on you come first, and a filter and the
// status chips narrow them. A click opens the workspace; its ✕ (or a middle-click) closes it, its
// sessions running on, as closing a tab does; the + menu's Open Workspace brings it back.
// overviewutil computes the cards; CB.overview.cards() gives them to the Workspaces button's badge
// and the Tree (wstree.js) too.
(() => {
  const CB = window.CB;
  const U = overviewutil;
  const el = $('#overview');
  const TICK = 30000; // the "4m ago"s go stale this fast

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tilde = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  const ICON_GRID = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>';
  const ICON_X = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 16 16" width="10" height="10"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const ICON_PR = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5"/></svg>';
  const ICON_FILE = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 2v3.3h3.3"/></svg>';

  let open = false;    // the Grid shows
  let holding = false; // a close from the Grid is on its way: the tab it shows instead leaves the Grid
  let text = '';       // the filter's words
  let filter = 'all';  // the status filter (overviewutil.FILTERS)
  let lastBody = '', lastChips = '', tickTimer = 0, was = null;
  const inerted = new Map(); // what showing the Grid made inert, and whether it was before

  el.tabIndex = -1;
  el.setAttribute('data-own-keys', ''); // app shortcuts would act on the editor below
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Workspaces');
  el.innerHTML = `<div class="ov-sheet">
      <div class="ov-head">
        <div class="ov-title">${ICON_GRID}<span>Workspaces</span></div>
        <input class="ov-filter" type="search" spellcheck="false" autocomplete="off" placeholder="Filter workspaces  /">
        <div class="ov-chips"></div>
        <span class="ov-spacer"></span>
        <button class="ov-close" title="Close (Esc)" aria-label="Close">${ICON_X}</button>
      </div>
      <div class="ov-body"></div>
    </div>`;
  const sheet = $('.ov-sheet', el), body = $('.ov-body', el), input = $('.ov-filter', el), chips = $('.ov-chips', el);

  // ---- data

  // ctx is what overviewutil.cards reads: the projects, the strip's tabs and what workspaces.js knows
  // of each workspace.
  function ctx() {
    const ws = CB.ws;
    const tabs = ws.list();
    const paths = new Set([...S.projects.map(p => p.path), ...tabs.map(t => t.path)]);
    const tasks = new Map(), asks = new Map(), counts = new Map();
    for (const p of paths) {
      if (ws.isTask(p)) tasks.set(p, ws.taskTitle(p));
      const a = ws.askSpace(p);
      if (a) asks.set(p, a);
      const n = ws.changed(p);
      if (n != null) counts.set(p, n);
    }
    return { projects: S.projects, tabs, dash: ws.dashData(), tasks, asks, counts, groups: ws.groups.list(), now: Date.now(), open: true };
  }

  const cards = () => (CB.ws ? U.cards(ctx()) : []);

  // ---- rendering

  function render() {
    if (!open || !CB.ws) return;
    const all = cards();
    const n = U.tally(all, text);
    const chipsHTML = U.FILTERS.map(f => `<button class="ov-chip${f.id === filter ? ' on' : ''}" data-filter="${f.id}"${f.id === 'you' && n.you ? ' data-hot' : ''}>${esc(f.name)}<span>${n[f.id]}</span></button>`).join('');
    if (chipsHTML !== lastChips) chips.innerHTML = lastChips = chipsHTML;
    const html = gridHTML(all);
    if (html === lastBody) return;
    const f = document.activeElement && body.contains(document.activeElement) && document.activeElement.closest('.ov-card');
    const focusPath = f ? f.dataset.path : null;
    const top = body.scrollTop;
    body.innerHTML = lastBody = html;
    body.scrollTop = top;
    if (focusPath != null) { const c = body.querySelector(`.ov-card[data-path="${CSS.escape(focusPath)}"]`); if (c) c.focus({ preventScroll: true }); }
  }

  const dot = st => (st ? `<span class="ws-dot ${st}"></span>` : '<span class="ws-dot none"></span>');
  const ASK_FROM = { session: 'The title of its Claude conversation', prompt: 'Its last prompt', ticket: 'Its ticket\'s title', task: 'Its task (TASK.md)', ask: 'What the space holds' };

  function cardHTML(c, here) {
    const ask = c.ask ? `<div class="ov-ask${c.askFrom === 'prompt' ? ' prompt' : ''}" title="${esc(ASK_FROM[c.askFrom] || '')}">${esc(c.ask)}</div>` : '<div class="ov-ask none">Nothing asked yet</div>';
    const words = c.state === 'gone' ? 'No longer a project' : c.state === 'pending' && !c.sessions ? 'Being created' : c.words;
    const status = `<div class="ov-status"><span class="ov-words" data-st="${c.status}">${esc(words)}</span>${c.detail ? `<span class="ov-detail">${esc(c.detail)}</span>` : ''}${c.laneName ? `<span class="ov-lane" data-lane="${esc(c.lane)}">${esc(c.laneName)}</span>` : ''}</div>`;
    const next = c.next ? `<div class="ov-next" title="${esc(c.next)}"><b>Next</b> ${esc(c.next)}</div>` : '';
    const prs = c.prs.n ? `<span class="ov-meta${c.prs.failing ? ' bad' : ''}" title="${plural(c.prs.n, 'pull request')}${c.prs.merged ? `, ${c.prs.merged} merged` : ''}${c.prs.failing ? `, ${c.prs.failing} failing CI` : ''}">${ICON_PR}${c.prs.n}</span>` : '';
    const changed = c.changed ? `<span class="ov-meta" title="${plural(c.changed, 'changed file')}">${ICON_FILE}${c.changed.toLocaleString()}</span>` : '';
    const group = c.group ? `<span class="ov-group" data-gc="${c.group.color}" title="Group ${esc(c.group.name)}"><i></i>${esc(c.group.name)}</span>` : '';
    return `<div class="ov-card${c.state !== 'open' ? ' pending' : ''}${here ? ' current' : ''}" data-path="${esc(c.path)}" data-st="${c.status}" tabindex="0" title="${esc(tilde(c.path))}">`
      + `<button class="ov-cclose" data-act="close" title="Close (middle-click): its sessions keep running" aria-label="Close ${esc(c.name)}">${ICON_CLOSE}</button>`
      + `<div class="ov-top">${dot(c.status)}<span class="ov-key">${esc(c.name)}</span><span class="ov-kind" data-kind="${c.kind}">${esc(U.KINDS[c.kind])}</span>${here ? '<span class="ov-here" title="The workspace you are in">Current</span>' : ''}</div>`
      + ask + status + next
      + `<div class="ov-foot">${group}<span class="ov-spacer"></span>${prs}${changed}${c.ago ? `<span class="ov-ago" title="Last activity">${esc(c.ago)}</span>` : ''}</div>`
      + '</div>';
  }

  function gridHTML(all) {
    if (!all.length) return emptyHTML('No open workspaces', 'Open one, or start a ticket session, from the + in the strip.');
    const shown = U.sort(all).filter(c => U.match(c, text, filter));
    if (!shown.length) return emptyHTML('No workspace matches', 'Clear the filter, or pick All.');
    const here = CB.ws.current();
    return `<div class="ov-grid">${shown.map(c => cardHTML(c, c.path === here)).join('')}</div>`;
  }

  const emptyHTML = (title, sub) => `<div class="ov-empty"><div>${esc(title)}</div><div class="ov-empty-sub">${esc(sub)}</div></div>`;

  // ---- acting

  function openPath(path) {
    if (CB.ws && path) CB.ws.open(path); // showing it hides the Grid (workspaces.js setShown)
    hide();
  }

  // closePath closes a workspace, as closing its tab does: its sessions keep running. The Grid stays,
  // the keyboard on the card that takes its place.
  function closePath(path) {
    if (!CB.ws || !path) return;
    const items = [...body.querySelectorAll('.ov-card')].map(c => c.dataset.path), i = items.indexOf(path);
    const next = items[i + 1] || items[i - 1] || null;
    const had = document.activeElement && document.activeElement.closest && document.activeElement.closest('.ov-card');
    holding = true;
    try { CB.ws.close(path); } finally { holding = false; }
    render();
    if (had) { const n = next && body.querySelector(`.ov-card[data-path="${CSS.escape(next)}"]`); (n || input).focus({ preventScroll: true }); }
  }

  // cardMenu is a workspace's right-click menu on its card.
  function cardMenu(node) {
    const path = node.dataset.path;
    showMenu(node, [{ html: '<span class="mcheck"></span><span>Open</span>', action: () => openPath(path) }, 'sep', ...CB.ws.groups.menuItems([path], node),
      'sep', { html: '<span class="mcheck"></span><span>Close</span><span class="msub">Middle-click</span>', title: 'Its sessions keep running', action: () => closePath(path) }]);
  }

  el.addEventListener('mousedown', e => { if (e.target === el && e.button === 0) { e.preventDefault(); hide(); } }); // beside the sheet
  $('.ov-close', el).addEventListener('click', () => hide());
  chips.addEventListener('click', e => {
    const f = e.target.closest('[data-filter]');
    if (f) { filter = f.dataset.filter; render(); }
  });

  input.addEventListener('input', () => { text = input.value; render(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.isComposing)) {
      const first = body.querySelector('.ov-card');
      if (!first) return;
      e.preventDefault();
      if (e.key === 'Enter') openPath(first.dataset.path); else first.focus();
    }
  });

  body.addEventListener('click', e => {
    const c = e.target.closest('.ov-card');
    if (!c) return;
    if (e.target.closest('[data-act="close"]')) { e.stopPropagation(); closePath(c.dataset.path); return; }
    openPath(c.dataset.path);
  });
  body.addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest('.ov-card')) e.preventDefault(); }); // no autoscroll
  body.addEventListener('auxclick', e => {
    const c = e.button === 1 && e.target.closest('.ov-card');
    if (c) { e.preventDefault(); closePath(c.dataset.path); }
  });
  body.addEventListener('contextmenu', e => {
    const c = e.target.closest('.ov-card');
    if (c) { e.preventDefault(); cardMenu(c); }
  });

  // Esc hides the Grid, but first clears the filter, and leaves a menu or a dialog over it to close
  // first. This listener comes before app.js's, which would take the key for the editor below.
  addEventListener('keydown', e => {
    if (!open || e.key !== 'Escape' || e.isComposing) return;
    if (!$('#menu').classList.contains('hidden') || document.querySelector('.modal, .pal-back')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.target === input && input.value) { input.value = ''; text = ''; render(); return; }
    hide();
  }, true);

  // The keyboard: / to the filter; the arrows step through the cards as the grid lays them out, Up
  // from the first row going to the filter; Enter opens a card; Tab stays in the Grid.
  el.addEventListener('keydown', e => {
    if (document.querySelector('.modal')) return;
    if (e.key === 'Tab') {
      const stops = [...el.querySelectorAll('input, button, .ov-card')].filter(n => n.offsetParent);
      const i = stops.indexOf(document.activeElement), j = e.shiftKey ? i - 1 : i + 1;
      e.preventDefault();
      (stops[(j + stops.length) % stops.length] || input).focus();
      return;
    }
    if (e.key === '/' && e.target !== input) { e.preventDefault(); input.focus(); input.select(); return; }
    const at = e.target.closest && e.target.closest('.ov-card');
    if (!at || !body.contains(at)) return;
    if (e.key === 'Enter') { e.preventDefault(); openPath(at.dataset.path); return; }
    if (e.key === 'Delete') { e.preventDefault(); closePath(at.dataset.path); return; }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); cardMenu(at); return; }
    const items = [...body.querySelectorAll('.ov-card')], i = items.indexOf(at);
    const cols = Math.max(1, getComputedStyle(at.parentElement).gridTemplateColumns.split(' ').length);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    if (!step) return;
    e.preventDefault();
    if (e.key === 'ArrowUp' && i - cols < 0) { input.focus(); return; }
    const n = items[Math.max(0, Math.min(items.length - 1, i + step))];
    if (n) { n.focus(); n.scrollIntoView({ block: 'nearest' }); }
  });

  // ---- show, hide

  function tick() {
    clearTimeout(tickTimer);
    if (!open || document.hidden) return;
    tickTimer = setTimeout(() => { render(); tick(); }, TICK);
  }

  // setInert makes everything but the Grid inert while it shows, and gives back what each was.
  function setInert(on) {
    if (on) {
      for (const n of $('#app').children) if (n !== el && !inerted.has(n)) { inerted.set(n, n.inert); n.inert = true; }
      return;
    }
    for (const [n, before] of inerted) n.inert = before;
    inerted.clear();
  }

  function show() {
    if (open || !CB.ws || CB.ws.nav() !== 'grid') return;
    open = true;
    was = document.activeElement;
    lastBody = ''; lastChips = '';
    el.classList.remove('hidden');
    $('#app').classList.add('ov-on');
    setInert(true);
    render(); tick();
    const here = CB.ws.current() && body.querySelector(`.ov-card[data-path="${CSS.escape(CB.ws.current())}"]`);
    if (here) here.scrollIntoView({ block: 'nearest' });
    input.focus({ preventScroll: true });
    emit('overview', { open: true });
  }

  function hide() {
    if (!open) return;
    open = false;
    clearTimeout(tickTimer);
    el.classList.add('hidden');
    $('#app').classList.remove('ov-on');
    setInert(false);
    if (el.contains(document.activeElement)) document.activeElement.blur();
    if (was && was.isConnected && typeof was.focus === 'function' && !was.inert) was.focus({ preventScroll: true });
    was = null;
    emit('overview', { open: false });
  }

  for (const ev of ['dashboard', 'projects', 'ws-groups', 'askspaces', 'changes']) CB.on(ev, () => { if (open) render(); });
  document.addEventListener('visibilitychange', () => { if (open && !document.hidden) { render(); tick(); } });

  CB.overview = {
    show,
    hide: () => { if (!holding) hide(); },
    toggle: () => (open ? hide() : show()),
    // view is 'grid' while the Grid shows, else null
    view: () => (open ? 'grid' : null),
    // cards are overviewutil's cards of every workspace, as the Grid shows them
    cards,
    // order is the paths of the cards in the Grid's order, unfiltered
    order: () => U.sort(cards()).map(c => c.path),
  };
})();
