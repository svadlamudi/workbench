'use strict';
// wstree.js: the Tree (#wsnav), the side pane at the window's left that takes the strip's place while
// Settings has the workspaces navigated by the Tree (CB.ws.nav() 'tree'). Its head holds New Group,
// the + menu, Settings and the fold button; then the Dashboard, the tabs Work, Reviews and All
// (CB.ws.scope, which the Grid shares), a filter with its Group by switch, and the open workspaces
// (the tabs the strip would show) in sections that fold open and shut. The work: by the user's
// groups (CB.ws.groups, wsgrouputil), then the ungrouped ones, or by Jira epic
// (overviewutil.epicSections), a sub-task under its story, as CB.ws.groupBy has the Tabs, the Tree
// and the Grid group them. The review spaces: by their PRs' author (overviewutil.authorSections),
// after the work under All. A row each: its state's dot, its
// name, its stack's chip, and what it was asked. A click opens a workspace; its ✕ (or a middle-click, or Delete) closes it, its
// sessions running on, as closing a tab does; the + menu's Open Workspace brings it back. Dragging
// a row moves it to a group; by epic Jira places them, and their author the review spaces, so those
// rows don't drag. Dragging a group's or an
// epic's head puts it before or after another (Alt+Up and Alt+Down, and its menu's Move Up and Move
// Down, step it), Ungrouped, No epic and Other staying last; the epics' order is CB.ws.epicOrder. The pane folds to a
// rail (ws.navShut; its button, Ctrl+Alt+W) and its right edge resizes it (ws.navW; a double-click
// resets it). overviewutil computes the sections from CB.overview.cards().
(() => {
  const CB = window.CB;
  const U = overviewutil;
  const el = $('#wsnav');
  const STORE_SHUT = 'ws.treeShut', STORE_FOLD = 'ws.navShut', STORE_W = 'ws.navW';
  const WIDTH = 280, MIN_W = 200, MAX_W = 560;
  const TICK = 30000; // the "4m"s go stale this fast

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tilde = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');
  const svg = (body, w = 16) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ICON_HOME = svg('<path d="M2.5 7.2L8 2.8l5.5 4.4M4 6.2v7.3h3V10h2v3.5h3V6.2"/>', 14);
  const ICON_PLUS = svg('<path d="M8 3v10M3 8h10"/>', 14);
  const ICON_GROUP = svg('<rect x="1.5" y="4" width="13" height="8.5" rx="2"/><path d="M4.5 4V2.8h7V4M8 6.5v3.5M6.25 8.25h3.5"/>', 14);
  const ICON_GEAR = svg('<path d="M6.9 1.5h2.2l.4 1.9 1.3.7 1.8-.7 1.1 1.9-1.5 1.3v1.5l1.5 1.3-1.1 1.9-1.8-.7-1.3.7-.4 1.9H6.9l-.4-1.9-1.3-.7-1.8.7-1.1-1.9 1.5-1.3V6.6L2.3 5.3l1.1-1.9 1.8.7 1.3-.7z"/><circle cx="8" cy="8" r="2"/>', 14);
  const ICON_FOLD = svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M5.5 2.5v11M10.5 6L8.5 8l2 2"/>', 14);
  const ICON_UNFOLD = svg('<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M5.5 2.5v11M8.5 6l2 2-2 2"/>', 14);
  const ICON_MORE = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 16 16" width="10" height="10"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const ICON_CARET = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  let text = '';
  let shut = new Set(store.get(STORE_SHUT, []).filter(x => typeof x === 'string')); // the folded sections, '' for Ungrouped
  let folded = store.get(STORE_FOLD, false) === true; // the pane folded to its rail
  let by = CB.ws ? CB.ws.groupBy() : 'groups'; // what the sections are
  let lastBody = '', lastBadge = '', lastScopes = '', dragging = null, tickTimer = 0;

  const on = () => !!CB.ws && CB.ws.nav() === 'tree';
  const widthOf = w => Math.round(Math.max(MIN_W, Math.min(MAX_W, innerWidth * 0.5, +w || WIDTH)));

  el.setAttribute('data-own-keys', ''); // app shortcuts would act on the editor
  el.setAttribute('aria-label', 'Workspaces');
  // The Tree, the leftmost pane, wears the app's logo, which the top bar then leaves out (overview.css)
  const logoEl = $('#topbar .logo');
  const LOGO = logoEl ? logoEl.outerHTML : '';
  el.innerHTML = `<div class="wn-pane">
      <div class="wn-head">
        ${LOGO}<span class="wn-title">Workspaces</span><span class="spacer"></span>
        <button class="icon-btn" data-act="new-group" title="New Group: drag workspaces into it">${ICON_GROUP}</button>
        <button class="icon-btn" data-act="add" data-menu title="Open a workspace, start a ticket session or a terminal">${ICON_PLUS}</button>
        <button class="icon-btn" data-act="settings" title="Settings: how to navigate the workspaces, the theme">${ICON_GEAR}</button>
        <button class="icon-btn" data-act="fold" title="Fold the pane (Ctrl+Alt+W)">${ICON_FOLD}</button>
      </div>
      <div class="wn-dash" data-act="dash" tabindex="0" role="button">${ICON_HOME}<span>Dashboard</span><span class="ws-badge hidden"></span></div>
      <div class="wn-scopes ws-scopes" role="tablist" aria-label="Which workspaces"></div>
      <div class="wn-search"><input class="wn-filter" type="search" spellcheck="false" autocomplete="off" placeholder="Filter workspaces  /"><button class="wn-by" data-act="by" data-menu></button></div>
      <div class="wn-body" role="tree" aria-label="Workspaces"></div>
    </div>
    <div class="wn-rail">
      ${LOGO}
      <button class="icon-btn" data-act="fold" title="Unfold the pane (Ctrl+Alt+W)">${ICON_UNFOLD}</button>
      <button class="icon-btn wn-rdash" data-act="dash" title="Dashboard">${ICON_HOME}<span class="ws-badge hidden"></span></button>
      <span class="wn-rneeds hidden" data-act="fold"></span>
      <span class="spacer"></span>
      <button class="icon-btn" data-act="add" data-menu title="Open a workspace, start a ticket session or a terminal">${ICON_PLUS}</button>
      <button class="icon-btn" data-act="settings" title="Settings">${ICON_GEAR}</button>
    </div>
    <div class="wn-resize" title="Drag to resize, double-click to reset"></div>`;
  const body = $('.wn-body', el), input = $('.wn-filter', el), dashRow = $('.wn-dash', el), needs = $('.wn-rneeds', el), scopesEl = $('.wn-scopes', el);
  const byBtn = $('.wn-by', el), newGroupBtn = $('.wn-head [data-act="new-group"]', el);
  const BY = { groups: { label: 'Groups', name: 'My groups', sub: 'Drag workspaces into them' }, epic: { label: 'Epics', name: 'Epic', sub: 'From Jira, sub-tasks under their story' } };

  // ---- rendering

  function render() {
    if (!on()) return;
    renderBadges();
    if (folded) return;
    if (dragging) return; // a redraw would drop what is dragged; dragend draws
    dashRow.classList.toggle('active', CB.ws.shown() === '#dashboard');
    byBtn.textContent = `${BY[by].label} ▾`;
    byBtn.title = `Grouped by ${BY[by].name.toLowerCase()}: pick how to group the workspaces`;
    newGroupBtn.classList.toggle('hidden', by !== 'groups' || scope() === 'reviews');
    const cards = CB.overview.cards();
    const tabs = scopesHTML(U.scopeCounts(cards), scope());
    if (tabs !== lastScopes) scopesEl.innerHTML = lastScopes = tabs;
    const html = bodyHTML(cards);
    if (html === lastBody) return;
    const f = document.activeElement && body.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    const top = body.scrollTop;
    body.innerHTML = lastBody = html;
    body.scrollTop = top;
    if (f) { const n = body.querySelector(f); if (n) n.focus({ preventScroll: true }); }
  }

  // renderBadges counts the sessions waiting on you on the Dashboard's row and, on the rail, the
  // workspaces that need you.
  function renderBadges() {
    const d = CB.ws.dashData();
    const waiting = d && Array.isArray(d.sessions) ? d.sessions.filter(s => s && s.state === 'waiting').length : 0;
    const you = folded ? CB.overview.cards().filter(c => c.status === 'waiting' || c.status === 'turn').length : 0;
    const sig = `${waiting}|${you}`;
    if (sig === lastBadge) return;
    lastBadge = sig;
    for (const b of el.querySelectorAll('.ws-badge')) { b.textContent = waiting || ''; b.classList.toggle('hidden', !waiting); }
    needs.textContent = you || '';
    needs.title = you ? `${you} workspace${you === 1 ? ' needs' : 's need'} you: unfold the pane` : '';
    needs.classList.toggle('hidden', !you);
  }

  const focusKey = n => {
    const x = n.closest('[data-path], [data-sec]');
    if (!x) return null;
    const cls = x.classList.contains('wn-row') ? '.wn-row' : '.wn-shead';
    return x.dataset.path != null ? `${cls}[data-path="${CSS.escape(x.dataset.path)}"]` : `${cls}[data-sec="${CSS.escape(x.dataset.sec)}"]`;
  };

  const scope = () => (CB.ws ? CB.ws.scope() : U.SCOPE_DEFAULT);

  // scopesHTML is the row of tabs, Work, Reviews and All, each counting its open workspaces.
  const scopesHTML = (n, at) => U.SCOPES.map(x => `<button class="ws-scope" role="tab" data-act="scope" data-scope="${x.id}" aria-selected="${x.id === at}" title="${esc(x.tip)}">`
    + `${esc(x.name)}<span class="ws-scount">${n[x.id]}</span></button>`).join('');

  // bodyHTML is what the tab picked shows (overviewutil.byScope): the work in its sections, then the
  // review spaces by author.
  function bodyHTML(cards) {
    const at = scope(), { work, reviews } = U.byScope(cards, at);
    const html = (at === 'reviews' ? '' : by === 'epic' ? epicTreeHTML(work) : treeHTML(work)) + authorTreeHTML(reviews, at === 'all');
    if (html) return html;
    if (text) return emptyHTML('No workspace matches');
    return emptyHTML(at === 'reviews' ? NO_REVIEWS : NO_OPEN);
  }

  const dot = st => (st ? `<span class="ws-dot ${st}"></span>` : '<span class="ws-dot none"></span>');

  function rowHTML(c, here, shownPath, depth = 0) {
    const words = c.state === 'gone' ? 'No longer a project' : c.state === 'pending' && !c.sessions ? 'Being created' : c.words;
    const you = c.status === 'waiting' || c.status === 'turn';
    const stack = c.state === 'open' ? CB.ws.stackState(c.path) : null;
    const tip = [tilde(c.path), c.ask, words + (c.detail ? `: ${c.detail}` : ''), c.laneName, c.next && `Next: ${c.next}`].filter(Boolean).join('\n');
    const cls = ['wn-row'];
    if (c.state !== 'open') cls.push('pending');
    if (c.path === shownPath) cls.push('active'); else if (c.path === here) cls.push('here');
    if (depth) cls.push('sub');
    return `<div class="${cls.join(' ')}" data-path="${esc(c.path)}" draggable="${by === 'groups' && c.kind !== 'review'}" tabindex="-1" role="treeitem" title="${esc(tip)}">`
      + dot(c.status)
      + `<span class="wn-name">${esc(c.name)}</span>`
      + (stack ? `<span class="wn-stack${stack.name ? ' on' : ''}" data-act="stack" title="Switch to the ticket's space or a group of its stack">${esc(stack.name || 'Stack')} ▾</span>` : '')
      + (you ? `<span class="wn-you" data-st="${c.status}">${esc(c.status === 'waiting' ? 'Needs you' : 'Your turn')}</span>` : `<span class="wn-ago">${esc(c.ago)}</span>`)
      + `<button class="wn-close" data-act="close" title="Close (middle-click): its sessions keep running" aria-label="Close ${esc(c.name)}">${ICON_CLOSE}</button>`
      + `<span class="wn-ask${c.ask ? '' : ' none'}">${esc(c.ask || (c.state !== 'open' ? words : 'Nothing asked yet'))}</span>`
      + '</div>';
  }

  function treeHTML(cards) {
    const groups = CB.ws.groups.list();
    const secs = U.sections(cards, groups, shut, text);
    if (!secs.length) return '';
    const here = CB.ws.current(), shownPath = CB.ws.shown();
    const hint = !groups.length && !text ? '<div class="wn-hint">Group workspaces with <b>New Group</b> above, then drag them in. Drag a group\'s head to reorder the groups.</div>' : '';
    return hint + secs.map(s => {
      const g = !!s.group;
      const need = s.summary.find(x => x.tone === 'waiting');
      const needN = need ? parseInt(need.text, 10) : 0;
      const headHTML = `<div class="wn-shead${s.shut ? ' shut' : ''}" data-sec="${esc(s.id)}" tabindex="-1" role="treeitem" aria-expanded="${!s.shut}"${g ? ` draggable="true" data-gc="${s.color}" title="${esc(MOVE_TIP)}"` : ''}>`
        + `<span class="wn-caret">${ICON_CARET}</span>${g ? '<span class="wn-swatch"></span>' : ''}<span class="wn-sname">${esc(s.name)}</span>`
        + `<span class="wn-scount">${s.cards.length === s.all ? s.all : `${s.cards.length}/${s.all}`}</span>`
        + (needN ? `<span class="wn-sneed" title="${esc(need.text)}">${needN}</span>` : '')
        + '<span class="spacer"></span>'
        + (g ? `<button class="wn-smore" data-act="group-menu" title="Rename, recolour, delete">${ICON_MORE}</button>` : '')
        + '</div>';
      const closed = g && !text ? s.group.paths.filter(p => (CB.ws.askSpace(p) || {}).kind !== 'review').length - s.all : 0; // its review spaces show by author
      const empty = !g ? 'Every open workspace is in a group' : closed ? `${closed} closed: ⋯ › Open All` : 'Drag workspaces here';
      const rows = s.shut ? '' : s.cards.length ? s.cards.map(c => rowHTML(c, here, shownPath)).join('') : `<div class="wn-erow">${empty}</div>`;
      return `<div class="wn-sec${g ? '' : ' loose'}" data-sec="${esc(s.id)}"${g ? ` data-gc="${s.color}"` : ''}>${headHTML}<div class="wn-rows" role="group">${rows}</div></div>`;
    }).join('');
  }

  // epicTreeHTML is the Tree by Jira epic: a section per epic, its head the epic's key and summary,
  // its tint, how many of its children are done; then No epic and Other. A sub-task's row is indented
  // under its story's, or under a head naming the story when the story has no open workspace.
  function epicTreeHTML(cards) {
    const secs = epicSecs(cards, shut, text);
    if (!secs.length) return '';
    const here = CB.ws.current(), shownPath = CB.ws.shown();
    return secs.map(s => {
      const e = s.epic;
      const need = s.summary.find(x => x.tone === 'waiting');
      const needN = need ? parseInt(need.text, 10) : 0;
      const tip = e ? [`Epic ${e.key}${e.summary ? `: ${e.summary}` : ''}`, e.status, e.progress && e.progress.tip, MOVE_TIP].filter(Boolean).join('\n')
        : s.id === U.NO_EPIC ? 'Tickets in no epic' : 'Workspaces of no Jira ticket: no-ticket items, tasks, ask spaces, folders';
      const headHTML = `<div class="wn-shead${s.shut ? ' shut' : ''}" data-sec="${esc(s.id)}" tabindex="-1" role="treeitem" aria-expanded="${!s.shut}"${e ? ' draggable="true"' : ''} title="${esc(tip)}">`
        + `<span class="wn-caret">${ICON_CARET}</span>${e ? '<span class="wn-swatch"></span>' : ''}<span class="wn-sname">${esc(s.name)}</span>`
        + (s.title ? `<span class="wn-stitle">${esc(s.title)}</span>` : '<span class="spacer"></span>')
        + `<span class="wn-scount">${s.cards.length === s.all ? s.all : `${s.cards.length}/${s.all}`}</span>`
        + (needN ? `<span class="wn-sneed" title="${esc(need.text)}">${needN}</span>` : '')
        + (e && e.progress ? `<span class="wn-sprog" title="${esc(e.progress.tip)}">${esc(e.progress.text)}</span>` : '')
        + (e ? `<button class="wn-smore" data-act="epic-menu" title="Details, Open in Jira">${ICON_MORE}</button>` : '')
        + '</div>';
      const rows = s.shut ? '' : s.items.map(i => (i.card ? rowHTML(i.card, here, shownPath, i.depth) : parentHTML(i.parent))).join('');
      return `<div class="wn-sec${e ? ' epic' : ' loose'}" data-sec="${esc(s.id)}"${e ? ` style="--gc: ${esc(e.color)}"` : ''}>${headHTML}<div class="wn-rows" role="group">${rows}</div></div>`;
    }).join('');
  }

  // authorTreeHTML is the review spaces' sections, by the author of their PRs, under a Reviews line
  // when they follow the work (lead): an author's head names them, their login beside a name, and
  // counts their spaces and who needs you.
  function authorTreeHTML(cards, lead) {
    const secs = U.authorSections(cards, shut, text);
    if (!secs.length) return '';
    const here = CB.ws.current(), shownPath = CB.ws.shown();
    return (lead ? '<div class="wn-divider" role="presentation">Reviews</div>' : '') + secs.map(s => {
      const need = s.summary.find(x => x.tone === 'waiting');
      const needN = need ? parseInt(need.text, 10) : 0;
      const tip = s.author ? `Review spaces of ${s.author.name}${s.title ? ` (${s.title})` : ''}: the author of most of each one's PRs` : 'Review spaces whose PRs name no author';
      const headHTML = `<div class="wn-shead${s.shut ? ' shut' : ''}" data-sec="${esc(s.id)}" tabindex="-1" role="treeitem" aria-expanded="${!s.shut}" title="${esc(tip)}">`
        + `<span class="wn-caret">${ICON_CARET}</span><span class="wn-sname">${esc(s.name)}</span>`
        + (s.title ? `<span class="wn-stitle">${esc(s.title)}</span>` : '<span class="spacer"></span>')
        + `<span class="wn-scount">${s.cards.length === s.all ? s.all : `${s.cards.length}/${s.all}`}</span>`
        + (needN ? `<span class="wn-sneed" title="${esc(need.text)}">${needN}</span>` : '')
        + `<button class="wn-smore" data-act="author-menu" title="Close All">${ICON_MORE}</button>`
        + '</div>';
      const rows = s.shut ? '' : s.cards.map(c => rowHTML(c, here, shownPath)).join('');
      return `<div class="wn-sec author" data-sec="${esc(s.id)}">${headHTML}<div class="wn-rows" role="group">${rows}</div></div>`;
    }).join('');
  }

  // parentHTML is the head of the sub-tasks of a story with no open workspace; a click shows its details.
  const parentHTML = p => `<div class="wn-prow" data-key="${esc(p.key)}" title="${esc(`${p.type || 'Parent'} ${p.key}${p.summary ? `: ${p.summary}` : ''}\nClick for its details`)}">`
    + `<span class="wn-pkey">${esc(p.key)}</span><span class="wn-psum">${esc(p.summary)}</span></div>`;

  const MOVE_TIP = 'Drag to reorder (Alt+Up, Alt+Down)';
  const NO_OPEN = 'No open workspaces: the + above opens one, or starts a ticket session';
  const NO_REVIEWS = 'No open review spaces: Start Review on a card of the Review board opens one';
  const emptyHTML = t => `<div class="wn-empty">${esc(t)}</div>`;

  // epicSecs are the Tree's sections by epic, in the order the user put the epics in.
  const epicSecs = (cards, shutNow, textNow) => U.epicSections(cards, CB.ws.dashData(), shutNow, textNow, { rank: CB.ws.epicOrder() });

  // ---- acting

  const saveShut = () => store.set(STORE_SHUT, [...shut]);
  function fold(id, close) {
    if (close) shut.add(id); else shut.delete(id);
    saveShut(); render();
  }

  const openPath = path => { if (CB.ws && path) CB.ws.open(path); };

  // closePath closes a workspace, as closing its tab does: its sessions keep running. The keyboard
  // goes to the row that takes its place.
  function closePath(path) {
    if (!CB.ws || !path) return;
    const items = [...body.querySelectorAll('.wn-row')].map(r => r.dataset.path), i = items.indexOf(path);
    const next = items[i + 1] || items[i - 1] || null;
    const had = document.activeElement && body.contains(document.activeElement);
    CB.ws.close(path);
    render();
    if (had) { const n = next && body.querySelector(`.wn-row[data-path="${CSS.escape(next)}"]`); (n || input).focus({ preventScroll: true }); }
  }

  // rowMenu is a workspace's right-click menu.
  function rowMenu(node) {
    const path = node.dataset.path;
    showMenu(node, [{ html: '<span class="mcheck"></span><span>Open</span>', action: () => openPath(path) }, 'sep', ...CB.ws.groups.menuItems([path], node),
      'sep', { html: '<span class="mcheck"></span><span>Close</span><span class="msub">Middle-click</span>', title: 'Its sessions keep running', action: () => closePath(path) }]);
  }


  // groupMenu is a group's menu, from its ⋯ or a right-click on its head.
  function groupMenu(id, anchor) {
    const g = CB.ws.groups.list().find(x => x.id === id);
    if (!g) return;
    showMenu(anchor, [
      { html: '<span class="mcheck"></span><span>Rename…</span>', action: () => { CB.ws.groups.edit(id); } },
      { html: '<span class="mcheck"></span><span>Colour</span><span class="msub">▸</span>', action: () => { CB.ws.groups.colourMenu(id, anchor); return true; } },
      ...moveItems(id),
      'sep',
      { html: '<span class="mcheck"></span><span>Open All</span>', title: 'Open every workspace of the group, those closed too', action: () => { CB.ws.groups.openAll(id); } },
      { html: '<span class="mcheck"></span><span>Close All</span>', title: 'Close the group\'s workspaces; their sessions keep running, the group stays', action: () => { CB.ws.groups.closeTabs(id); } },
      'sep',
      { html: '<span class="mcheck"></span><span>Delete Group</span>', title: 'Its workspaces stay, ungrouped', action: () => CB.ws.groups.remove(id) },
    ]);
  }

  // epicKey is the Jira key of an epic section's id, '' for No epic, Other and the groups.
  const epicKey = id => (by === 'epic' && id && id.startsWith('e:') && id !== U.NO_EPIC && id !== U.OTHER ? id.slice(2) : '');

  const showDetails = key => { if (!key || !CB.dash) return; CB.ws.showDashboard(); CB.dash.details(key); };

  // epicMenu is an epic section's menu, from its ⋯ or a right-click on its head.
  function epicMenu(id, anchor) {
    const key = epicKey(id), e = key && (epicSecs(CB.overview.cards()).find(s => s.id === id) || {}).epic;
    if (!e) return;
    const paths = [...body.querySelectorAll(`.wn-sec[data-sec="${CSS.escape(id)}"] .wn-row`)].map(r => r.dataset.path);
    showMenu(anchor, [
      { html: '<span class="mcheck"></span><span>Details…</span>', title: `The epic's details and children, over the board`, action: () => showDetails(key) },
      ...(e.url ? [{ html: '<span class="mcheck"></span><span>Open in Jira</span>', action: () => { window.open(e.url, '_blank', 'noopener'); } }] : []),
      ...moveItems(id),
      ...(paths.length ? ['sep', { html: '<span class="mcheck"></span><span>Close All</span>', title: 'Close the epic\'s workspaces; their sessions keep running', action: () => { for (const p of paths) CB.ws.close(p); render(); } }] : []),
    ]);
  }

  const isAuthorSec = id => typeof id === 'string' && id.startsWith('a:');

  // authorMenu is an author section's menu, from its ⋯ or a right-click on its head.
  function authorMenu(id, anchor) {
    const paths = [...body.querySelectorAll(`.wn-sec[data-sec="${CSS.escape(id)}"] .wn-row`)].map(r => r.dataset.path);
    if (!paths.length) return;
    showMenu(anchor, [{ html: '<span class="mcheck"></span><span>Close All</span>', title: 'Close the author\'s review spaces; their sessions keep running', action: () => { for (const p of paths) CB.ws.close(p); render(); } }]);
  }

  // ---- reordering the sections: the groups by groups, the epics by epic

  // movable are the ids of the sections that can be put in order, as they show: the groups, or the
  // epics with an open workspace; Ungrouped, No epic and Other stay last.
  const movable = () => (by === 'epic' ? epicSecs(CB.overview.cards()).filter(s => s.epic).map(s => s.id) : CB.ws.groups.list().map(g => g.id));

  // moveSection puts section id at index among the other movable ones.
  function moveSection(id, index) {
    if (by === 'epic') CB.ws.moveEpic(id, index, movable());
    else CB.ws.groups.move(id, index);
  }

  // stepSection moves section id one place up (d -1) or down (d 1), keeping the keyboard on its head.
  function stepSection(id, d) {
    const ids = movable(), i = ids.indexOf(id), j = i + d;
    if (i < 0 || j < 0 || j >= ids.length) return;
    moveSection(id, j);
  }

  // moveItems are a section's Move Up and Move Down, those that can move it.
  function moveItems(id) {
    const ids = movable(), i = ids.indexOf(id), out = [];
    if (i > 0) out.push({ html: '<span class="mcheck"></span><span>Move Up</span><span class="msub">Alt+↑</span>', action: () => stepSection(id, -1) });
    if (i >= 0 && i < ids.length - 1) out.push({ html: '<span class="mcheck"></span><span>Move Down</span><span class="msub">Alt+↓</span>', action: () => stepSection(id, 1) });
    return out.length ? ['sep', ...out] : [];
  }

  const sectionMenu = (id, anchor) => (isAuthorSec(id) ? authorMenu(id, anchor) : by === 'epic' ? epicMenu(id, anchor) : groupMenu(id, anchor));

  // byMenu picks what the sections are, the user's groups or Jira's epics, for the Tabs and the Grid
  // too (CB.ws.setGroupBy).
  function byMenu(anchor) {
    showMenu(anchor, Object.entries(BY).map(([id, b]) => ({
      html: `<span class="mcheck">${id === by ? '✓' : ''}</span><span>${esc(b.name)}</span><span class="msub">${esc(b.sub)}</span>`,
      action: () => { setBy(id); },
    })));
  }

  const setBy = v => { if (CB.ws) CB.ws.setGroupBy(v); };

  function newGroup() {
    CB.ws.groups.edit(null, []).then(id => { if (id) { shut.delete(id); saveShut(); render(); } });
  }

  // setFolded folds the pane to its rail, or unfolds it, kept for the next page.
  function setFolded(v) {
    folded = !!v;
    store.set(STORE_FOLD, folded);
    layout();
    if (!folded) { lastBody = ''; render(); }
  }

  // layout shows the pane while the Tree is picked, at its width or folded.
  function layout() {
    const show = on();
    el.classList.toggle('hidden', !show);
    el.classList.toggle('folded', show && folded);
    el.style.width = show && !folded ? widthOf(store.get(STORE_W, WIDTH)) + 'px' : '';
    lastBadge = '';
    if (show) render();
  }

  el.addEventListener('click', e => {
    const a = e.target.closest('[data-act]');
    if (!a || !el.contains(a)) return;
    switch (a.dataset.act) {
      case 'new-group': newGroup(); break;
      case 'add': CB.ws.addMenu(a); break;
      case 'settings': if (CB.settings) CB.settings.open(); break;
      case 'fold': setFolded(!folded); break;
      case 'dash': CB.ws.showDashboard(); break;
      case 'group-menu': groupMenu(a.closest('[data-sec]').dataset.sec, a); break;
      case 'epic-menu': epicMenu(a.closest('[data-sec]').dataset.sec, a); break;
      case 'author-menu': authorMenu(a.closest('[data-sec]').dataset.sec, a); break;
      case 'scope': CB.ws.setScope(a.dataset.scope); break;
      case 'by': byMenu(a); break;
      case 'close': { const row = a.closest('.wn-row'); if (row) closePath(row.dataset.path); break; }
      case 'stack': {
        const row = a.closest('.wn-row');
        if (!row) break;
        openPath(row.dataset.path);
        CB.ws.stackMenu(row.dataset.path, a);
        break;
      }
    }
  });
  dashRow.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); CB.ws.showDashboard(); } });

  body.addEventListener('click', e => {
    if (e.target.closest('[data-act]')) return;
    const sh = e.target.closest('.wn-shead');
    if (sh) { fold(sh.dataset.sec, !sh.classList.contains('shut')); return; }
    const pr = e.target.closest('.wn-prow');
    if (pr) { showDetails(pr.dataset.key); return; }
    const r = e.target.closest('.wn-row');
    if (r) openPath(r.dataset.path);
  });
  body.addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest('.wn-row')) e.preventDefault(); }); // no autoscroll
  body.addEventListener('auxclick', e => {
    const r = e.button === 1 && e.target.closest('.wn-row');
    if (r) { e.preventDefault(); closePath(r.dataset.path); }
  });
  body.addEventListener('dblclick', e => {
    const name = e.target.closest('.wn-sname'), sh = name && name.closest('.wn-shead');
    if (sh && sh.dataset.sec && by === 'groups' && !isAuthorSec(sh.dataset.sec)) { e.preventDefault(); CB.ws.groups.edit(sh.dataset.sec); }
  });
  body.addEventListener('contextmenu', e => {
    const r = e.target.closest('.wn-row');
    if (r) { e.preventDefault(); rowMenu(r); return; }
    const sh = e.target.closest('.wn-shead');
    if (sh && sh.dataset.sec) { e.preventDefault(); sectionMenu(sh.dataset.sec, sh); }
  });

  input.addEventListener('input', () => { text = input.value; render(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape' && input.value) { e.preventDefault(); e.stopPropagation(); input.value = ''; text = ''; render(); }
    else if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.isComposing)) {
      const first = body.querySelector('.wn-row, .wn-shead');
      if (!first) return;
      e.preventDefault();
      if (e.key === 'Enter' && first.dataset.path) openPath(first.dataset.path); else first.focus();
    }
  });

  // The keyboard: / to the filter; Up and Down step through the heads and rows, Left folds (or goes
  // to the head), Right unfolds, Enter opens or folds.
  el.addEventListener('keydown', e => {
    if (document.querySelector('.modal')) return;
    if (e.key === '/' && e.target !== input) { e.preventDefault(); input.focus(); input.select(); return; }
    const at = e.target.closest && e.target.closest('.wn-row, .wn-shead');
    if (!at || !body.contains(at)) return;
    const items = [...body.querySelectorAll('.wn-row, .wn-shead')];
    const i = items.indexOf(at);
    const go = j => { const n = items[Math.max(0, Math.min(items.length - 1, j))]; if (n) { n.focus(); n.scrollIntoView({ block: 'nearest' }); } };
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      if (at.classList.contains('wn-shead')) stepSection(at.dataset.sec, e.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); if (at.dataset.path) openPath(at.dataset.path); else fold(at.dataset.sec, !at.classList.contains('shut')); return; }
    if (e.key === 'Delete' && at.dataset.path) { e.preventDefault(); closePath(at.dataset.path); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (i === 0) input.focus(); else go(i - 1); }
    else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (at.classList.contains('wn-shead')) { if (!at.classList.contains('shut')) fold(at.dataset.sec, true); }
      else { const h = at.closest('.wn-sec').querySelector('.wn-shead'); if (h) h.focus(); }
    } else if (e.key === 'ArrowRight' && at.classList.contains('wn-shead') && at.classList.contains('shut')) { e.preventDefault(); fold(at.dataset.sec, false); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); if (at.dataset.path) rowMenu(at); else if (at.dataset.sec) sectionMenu(at.dataset.sec, at); }
  });

  // ---- dragging: a workspace onto a group (its head or a row, which it goes before) or Ungrouped; a
  // group's or an epic's head before or after another's (sectionSpot).

  const clearDrop = () => { for (const n of body.querySelectorAll('.drop, .drop-before, .drop-after')) n.classList.remove('drop', 'drop-before', 'drop-after'); };
  const secEl = id => body.querySelector(`.wn-sec[data-sec="${CSS.escape(id)}"]`);

  // sectionSpot is where a dragged section lands over section node sec at the pointer's y: before
  // it over the top half of its head, else after it; over Ungrouped, No epic or Other, after the
  // last one that moves. {index} among the others, {mark}: the node and the side its line shows on,
  // null when it lands where it is.
  function sectionSpot(sec, y) {
    const id = dragging.sec, ids = movable(), from = ids.indexOf(id), others = ids.filter(x => x !== id);
    if (from < 0) return null;
    const i = others.indexOf(sec.dataset.sec), head = sec.querySelector('.wn-shead');
    let index = others.length;
    if (sec.dataset.sec === id) index = from;
    else if (i >= 0) { const r = head.getBoundingClientRect(); index = i + (y < r.top + r.height / 2 ? 0 : 1); }
    if (index === from) return { index, mark: null };
    const at = index < others.length ? secEl(others[index]) : secEl(others[others.length - 1]);
    return { index, mark: at && { node: at, cls: index < others.length ? 'drop-before' : 'drop-after' } };
  }

  body.addEventListener('dragstart', e => {
    const row = e.target.closest('.wn-row[draggable="true"]'), sh = e.target.closest('.wn-shead[draggable="true"]');
    if (row) dragging = { path: row.dataset.path };
    else if (sh) dragging = { sec: sh.dataset.sec };
    else { e.preventDefault(); return; }
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragging.path || dragging.sec);
    (row || sh).classList.add('dragging');
  });
  body.addEventListener('dragover', e => {
    if (!dragging) return;
    const sec = e.target.closest('.wn-sec');
    if (!sec || (dragging.path && sec.classList.contains('author'))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearDrop();
    if (dragging.sec) {
      const spot = sectionSpot(sec, e.clientY);
      if (spot && spot.mark) spot.mark.node.classList.add(spot.mark.cls);
      return;
    }
    const row = e.target.closest('.wn-row');
    if (row && row.dataset.path !== dragging.path && sec.dataset.sec) row.classList.add('drop-before');
    else sec.classList.add('drop');
  });
  body.addEventListener('dragleave', e => { if (!body.contains(e.relatedTarget)) clearDrop(); });
  body.addEventListener('drop', e => {
    const d = dragging, sec = e.target.closest('.wn-sec');
    if (!d || !sec || (d.path && sec.classList.contains('author'))) { clearDrop(); return; }
    e.preventDefault();
    const id = sec.dataset.sec;
    if (d.sec) {
      const spot = sectionSpot(sec, e.clientY);
      clearDrop();
      if (spot && spot.mark) moveSection(d.sec, spot.index);
      return;
    }
    clearDrop();
    if (!id) CB.ws.groups.unassign([d.path]);
    else {
      const row = e.target.closest('.wn-row');
      CB.ws.groups.assign(id, [d.path], row && row.dataset.path !== d.path ? row.dataset.path : null);
      if (shut.has(id)) fold(id, false);
    }
  });
  body.addEventListener('dragend', () => { dragging = null; clearDrop(); lastBody = ''; render(); });

  // ---- resizing: the right edge; a double-click gives back the width it starts with

  drag($('.wn-resize', el), (dx, start) => {
    const w = widthOf(start + dx);
    el.style.width = w + 'px';
    store.set(STORE_W, w);
  }, () => el.offsetWidth, 'x');
  $('.wn-resize', el).addEventListener('dblclick', () => { store.set(STORE_W, WIDTH); layout(); });
  addEventListener('resize', () => { if (on() && !folded) el.style.width = widthOf(store.get(STORE_W, WIDTH)) + 'px'; });

  // ---- following the app

  function tick() {
    clearTimeout(tickTimer);
    if (!on() || document.hidden) return;
    tickTimer = setTimeout(() => { render(); tick(); }, TICK);
  }

  for (const ev of ['dashboard', 'projects', 'ws-groups', 'askspaces', 'changes', 'workspace', 'dash']) CB.on(ev, () => render());
  CB.on('ws-nav', () => { layout(); tick(); });
  CB.on('ws-groupby', d => { by = d && d.by === 'epic' ? 'epic' : 'groups'; lastBody = ''; render(); });
  CB.on('ws-epics', () => render());
  CB.on('ws-scope', () => { lastBody = ''; render(); });
  document.addEventListener('visibilitychange', () => { if (on() && !document.hidden) { render(); tick(); } });
  addEventListener('storage', e => { if (e.key === 'cb.' + STORE_FOLD && on()) { folded = store.get(STORE_FOLD, false) === true; layout(); } });

  layout(); tick();

  CB.wsTree = {
    // order is the paths of the Tree's rows in the tab picked, every section unfolded, unfiltered
    order() {
      const { work, reviews } = U.byScope(CB.overview.cards(), scope());
      const secs = by === 'epic' ? epicSecs(work) : U.sections(work, CB.ws.groups.list());
      return [...secs, ...U.authorSections(reviews)].flatMap(s => s.cards.map(c => c.path));
    },
    // folded reports whether the pane is folded to its rail; toggle folds or unfolds it, focusing the
    // filter once unfolded
    folded: () => folded,
    toggle() {
      if (!on()) return;
      setFolded(!folded);
      if (!folded) input.focus({ preventScroll: true });
    },
  };
})();
