'use strict';
// workspaces.js: the workspace tab strip (#wsbar). Every open workspace is a tab; switching tabs
// switches the project (cb:project keeps the strip in step), and CB.ws is the API for other scripts.
// How the workspaces are navigated is a setting (ws.nav, Settings): 'tree', the default, the side
// pane (wstree.js) in place of the strip; 'tabs', the strip with a tab per open workspace; 'grid', the strip with
// the Workspaces button, which shows every workspace as a card over the window (overview.js), and
// the current workspace's tab alone. Tabs can be put in groups (wsgrouputil): a coloured chip
// before a group's tabs, which a click collapses, and the Tree groups the workspaces the same way;
// CB.ws.groups changes them and cb:ws-groups tells.
// A ticket's space whose stack has groups (<spaces>/<KEY>-stack/<group>, each a project of its own,
// its stack field naming the space) shows them in its tab: the tab's stack chip switches the whole
// workspace to a group, the group's project showing under the space's tab, and back. Groups are
// never tabs of their own.

(() => {
  const DASH = '#dashboard';
  const cover = id => id === DASH; // a tab showing over the workspace
  const NAVS = ['tabs', 'tree', 'grid', 'one']; // the ways to navigate the workspaces (ws.nav)
  const NAV_CHOICES = [
    { id: 'tree', label: 'Rail + Tree', sketch: 'rail' },
    { id: 'tabs', label: 'Tab groups', sketch: 'tabs' },
    { id: 'one', label: 'One tree', sketch: 'one' },
    { id: 'grid', label: 'Workspace map', sketch: 'map' },
  ];
  const G = wsgrouputil;
  const FAST_POLL = 5000;  // how often the project list reloads while a ticket session creates a workspace
  const SLOW_POLL = 10000; // and otherwise while the page shows, as often as the server discovers projects
  const NONE_GRACE = 8000; // how long a new pending tab waits for the dashboard to see its session and its ticket
  const BUSY_WAIT = 15000; // how long a Resume or Restart may take to show on the dashboard
  const FADE = 28;         // px of the strip's edge fades (workbench.css), which a shown tab keeps clear of
  const STACKS_TTL = 60000; // how long GET /api/stacks's answer about a space's groups (their names, PRs) is kept
  const ICON_HOME = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2.5 7.2L8 2.8l5.5 4.4M4 6.2v7.3h3V10h2v3.5h3V6.2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_X = '<svg viewBox="0 0 16 16" width="10" height="10"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const ICON_PLUS = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  const ICON_MORE = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_TICKET = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2.5 4.5h11v2a1.5 1.5 0 000 3v2h-11v-2a1.5 1.5 0 000-3z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/><path d="M10 4.5v7" stroke="currentColor" stroke-width="1.1" stroke-dasharray="1.2 1.3"/></svg>';
  const ICON_TERM = '<svg viewBox="0 0 16 16" width="14" height="14"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M4.5 6l2 2-2 2M8.5 10.5h3" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_FOLDER = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>';
  const ICON_GEAR = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"><path d="M6.9 1.5h2.2l.4 1.9 1.3.7 1.8-.7 1.1 1.9-1.5 1.3v1.5l1.5 1.3-1.1 1.9-1.8-.7-1.3.7-.4 1.9H6.9l-.4-1.9-1.3-.7-1.8.7-1.1-1.9 1.5-1.3V6.6L2.3 5.3l1.1-1.9 1.8.7 1.3-.7z"/><circle cx="8" cy="8" r="2"/></svg>';
  const ICON_PR = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5M9 3l-1.5 1.5L9 6"/></svg>';
  const ICON_MAIN = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v4.3M8 10.2v4.3"/></svg>';
  const ICON_BROOM = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 2.3L8.9 7.6"/><path d="M5.6 6.6l4.6 3.3-1.6 3.8c-2 .2-4.4-1.1-6.1-3.2z"/><path d="M5 12.2l1.4-1.6M7.2 13.4l.9-1.9"/></svg>';
  const ICON_GRID = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>';

  const ICON_GROUP = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"><rect x="1.5" y="4" width="13" height="8.5" rx="2"/><path d="M4.5 4V2.8h7V4" stroke-linecap="round"/></svg>';
  const ICON_PULL = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 2.5v7M5 6.8L8 9.8l3-3M3.5 13h9" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // A page opened on a deep link shows its project. Otherwise the tab shown before returns: the URL
  // of a reloaded page names its open file too, but that is no reason to leave the dashboard.
  const navEntry = performance.getEntriesByType('navigation')[0];
  const bootLink = !(navEntry && (navEntry.type === 'reload' || navEntry.type === 'back_forward')) && /(^#|&)(p|f|tour)=/.test(location.hash);

  let open = wbutil.cleanTabs(store.get('ws.open', [])); // [{path, key?, stack?}] in strip order
  let shown = wbutil.storedShown(store.get('ws.active', null), DASH); // the highlighted tab: DASH or a path
  const NAV_DEFAULT = 'tree';
  const storedNav = () => { const v = store.get('ws.nav', NAV_DEFAULT); return NAVS.includes(v) ? v : NAV_DEFAULT; };
  let nav = storedNav(); // how the workspaces are navigated: one of NAVS
  let groups = G.clean(store.get('ws.groups', [])); // the workspace groups, wsgrouputil's
  // BYS are what the Tabs, the Tree and the Grid group the workspaces by: the user's groups, or
  // Jira's epics; ws.treeBy is where the Tree alone kept it before.
  const BYS = ['groups', 'epic'];
  const storedBy = () => (store.get('ws.groupBy', store.get('ws.treeBy', 'groups')) === 'epic' ? 'epic' : 'groups');
  let groupBy = storedBy();
  let epicShut = new Set([].concat(store.get('ws.epicShut', [])).filter(x => typeof x === 'string')); // the epic chips collapsed in the strip
  const storedEpicOrder = () => [].concat(store.get('ws.epicOrder', [])).filter(x => typeof x === 'string');
  let epicOrder = storedEpicOrder(); // the epics' order the user dragged them into in the Tree (overviewutil.epicSections' rank)
  let recent = wsswitchutil.clean(store.get('ws.recent', [])); // the tabs shown, most recent first: Alt+Tab's order (wsswitch.js)
  // The tab heading the Tree and the Grid, which they share: the work, the review spaces, or all of them
  // (overviewutil.SCOPES); All until one is picked, so that nothing goes from sight.
  const storedScope = () => overviewutil.scopeOf(store.get('ws.scope', overviewutil.SCOPE_DEFAULT));
  let scope = storedScope();
  let restoreTo = bootLink ? null : shown;               // what cb:ready brings back
  let current = null;   // the workspace below the dashboard (a path), null without one
  let tabs = [];        // open, matched with S.projects (wbutil.reconcileTabs)
  let loaded = false;   // S.projects has arrived, so tab states mean something
  let booting = true;   // until cb:ready: the boot switch only loads; cb:ready settles the strip
  let quiet = false;    // the running switchProject was started here: its cb:project changes no tab
  let dash = null;      // the last /api/dashboard data
  let spaces = null;    // wbutil.spacesSig of it
  let dragging = null;  // path of the tab being dragged
  let watchTimer = 0, lastLoad = 0, announced = '', lastHTML = '', lastWait = '', revealed = null;
  const counts = new Map();        // path → changed files, once the Changes list of the workspace loaded
  const pendingSince = new Map();  // path → when its tab was first seen pending, 0 for one the page restored: the first board lists its sessions
  const busy = new Map();          // path → {label, at}: a Resume or Restart of its ticket session on its way
  const noConversation = new Set(); // ids of exited sessions the server found no conversation to resume for
  const taskSpaces = new Map();    // path → TASK.md's title: the task spaces, workspaces whose root holds TASK.md (GET /api/taskspaces)
  const taskMarks = new Map();     // path → title: task spaces made on this page, until the server lists them
  let taskAsk = null, taskOff = false; // GET /api/taskspaces on its way; the server has no such route
  const askSpaces = new Map();     // path → its mark: the ask spaces, PR and main workspaces (GET /api/askspaces)
  const askMarks = new Map();      // path → mark: ask spaces opened on this page, until the server lists them
  let askAsk = null, askOff = false; // GET /api/askspaces on its way; the server has no such route
  let askKnown = false;              // the server told which workspaces are ask spaces (askTold)
  const stackInfo = new Map();     // space path → {at, groups: Map(id → group), ask}: GET /api/stacks's answer

  const bar = $('#wsbar');
  if (window.wordclip) wordclip.watch(bar); // its names and titles cut where a word ends (wordclip.js)
  // The anvil, the app's mark, is the strip's Home tab at its left end (resting on it lists the top
  // views, anvilcard.js); the search (⌘K) and the gear close the strip.
  bar.innerHTML = `<div class="ws-tab ws-dash" data-ws="${DASH}" data-anvil-home aria-label="Home">${anvilutil.markHTML()}<span class="ws-name">Home</span><span class="ws-badge hidden"></span></div>`
    + `<button class="ws-grid" title="Workspace map: every workspace and where it is at">${ICON_GRID}<span>Map</span><span class="ws-gbadge hidden"></span></button>`
    + `<div class="ws-tabs"></div><button class="ws-more" data-menu disabled title="${wbutil.keyTip('All Workspace Tabs (Ctrl+Alt+W)')}">${ICON_MORE}</button>`
    + '<button class="ws-parked hidden" data-menu title="Parked workspaces"></button>'
    + `<button class="ws-add" data-menu title="New: ticket workspace, scratch space, review, a workspace or a terminal">${ICON_PLUS}<span class="ws-add-caret">${window.CB && CB.icon ? CB.icon('chevron-down', 10) : ''}</span></button>`
    + `<button class="ws-search" data-search title="${wbutil.keyTip('Search and run anything (⌘K)')}" aria-label="Search and run commands">${window.CB && CB.icon ? CB.icon('search') : ''}</button>`
    + `<button class="ws-gear" title="Settings: how to navigate the workspaces, the theme">${ICON_GEAR}</button>`;
  const parkedBtn = $('.ws-parked', bar);
  const strip = $('.ws-tabs', bar), dashTab = $('.ws-dash', bar), badge = $('.ws-badge', bar), more = $('.ws-more', bar);
  const gridBtn = $('.ws-grid', bar), gridBadge = $('.ws-gbadge', bar);

  const tilde = p => p.replace(/^\/(Users|home)\/[^/]+/, '~');
  const tab = path => tabs.find(t => t.path === path);
  const isOpen = path => open.some(t => t.path === path);
  // target is the project a tab shows: its stack group's while it shows one
  const target = t => t.spid || t.pid;
  // groupsOf are the projects of a space's stack groups, in order
  const groupsOf = path => wbutil.stackGroups(S.projects, path);
  // homeOf is the tab a path of a stack belongs in (wbutil.stackHome), null for another path
  const homeOf = path => (path && !cover(path) ? wbutil.stackHome(path, S.projects) : null);
  const tabPath = path => { const h = homeOf(path); return h ? h.parent : path; };

  // reconcile folds the tabs of stack groups into their space's tab and matches the tabs with the
  // projects.
  function reconcile() {
    const cur = homeOf(current), sh = homeOf(shown);
    if (cur) current = cur.parent;
    if (sh) shown = sh.parent;
    open = G.together(wbutil.foldStacks(open, S.projects), groups);
    tabs = wbutil.reconcileTabs(open, S.projects);
    if (loaded) open = wbutil.storedTabs(tabs);
    const now = Date.now();
    for (const t of tabs) if (t.state !== 'pending') pendingSince.delete(t.path); else if (!pendingSince.has(t.path)) pendingSince.set(t.path, loaded ? now : 0);
  }

  function persist() {
    store.set('ws.open', wbutil.storedTabs(tabs));
    store.set('ws.active', shown);
  }

  // phaseOf tells what a pending tab waits on (wbutil.pendingState), plus two turns only this page
  // knows: 'busy' while a Resume or Restart it sent has not shown on the dashboard yet, and no
  // phase while a new tab's session, and with it a new ticket on the board, may not have shown yet.
  function phaseOf(t) {
    const st = wbutil.pendingState(dash, t);
    const b = busy.get(t.path);
    if (b) {
      const tm = st.session && st.session.tmux;
      if (st.phase !== 'live' && !(st.phase === 'exited' && tm && tm.deadTime * 1000 >= b.at - 1000) && Date.now() < b.at + BUSY_WAIT) return { phase: 'busy', label: b.label };
      busy.delete(t.path);
    }
    const unseen = st.phase === 'none' || (st.phase === 'cleaned' && !st.status);
    if (unseen && Date.now() - (pendingSince.get(t.path) || 0) < NONE_GRACE) return { phase: '' };
    return st;
  }

  // awaited reports whether a ticket session may be creating the workspace of a pending tab.
  const awaited = () => loaded && tabs.some(t => t.state === 'pending' && ['', 'live', 'busy'].includes(phaseOf(t).phase));

  // cleaned reports a pending tab that waits on nothing, its ticket finished or off the board and
  // its workspace gone: it looks gone.
  const cleaned = t => loaded && t.state === 'pending' && phaseOf(t).phase === 'cleaned';
  const look = t => (cleaned(t) ? 'gone' : t.state);

  // ---- rendering

  // events and a tab shown mark the strip, drawn once a frame (CB.draws, perf r33)
  const view = CB.draws ? CB.draws.surface('workspaces', () => render()) : { mark: () => render() };

  function render() {
    const home = CB.shell.home, asks = home.badge(), n = asks ? asks.n : 0;
    dashTab.classList.toggle('active', home.active());
    badge.textContent = n || '';
    badge.dataset.you = '';
    badge.classList.toggle('hidden', !n);
    const needs = nav === 'grid' && loaded ? tabsNeedingYou() : 0;
    gridBadge.textContent = needs || '';
    gridBadge.classList.toggle('hidden', !needs);
    gridBtn.classList.toggle('active', !!(CB.overview && CB.overview.view()));
    gridBtn.title = wbutil.keyTip(`Workspace map: every workspace and where it is at${nav === 'grid' ? ' (Ctrl+Alt+W)' : ''}`);
    const parked = CB.inventory && nav === 'tabs' ? CB.inventory.all().filter(i => i.parked && !i.hidden && !i.archived).length : 0;
    // in the tabs' strip it keeps its place, off at none (w127b); the other navigations list them
    parkedBtn.textContent = parked ? `+${parked} parked` : 'None parked';
    parkedBtn.classList.toggle('hidden', nav !== 'tabs' || !CB.inventory);
    parkedBtn.disabled = !parked;
    parkedBtn.title = parked ? 'Parked workspaces' : 'No parked workspaces';
    // The Grid's strip holds the current workspace's tab alone: the others are the Grid's cards
    const html = nav === 'grid'
      ? (current && tab(current) ? tabHTML(tab(current)) : '')
      : stripLayout().map(it => (it.chip ? chipHTML(it.chip, it.paths) : tabHTML(tab(it.path), it))).join('');
    if (html !== lastHTML) {
      const left = strip.scrollLeft;
      strip.innerHTML = lastHTML = html;
      strip.scrollLeft = left;
    }
    if (shown !== revealed) { // bring a newly shown tab into view, clear of the edge fades, leaving manual scrolling alone otherwise
      revealed = shown;
      const el = [...strip.children].find(c => c.dataset.ws === shown);
      if (el && !el.classList.contains('ws-hidden')) {
        const er = el.getBoundingClientRect(), sr = strip.getBoundingClientRect();
        if (er.left < sr.left + FADE) strip.scrollLeft -= sr.left + FADE - er.left;
        else if (er.right > sr.right - FADE) strip.scrollLeft += er.right - sr.right + FADE;
      }
    }
    syncOverflow();
  }

  // epicGroups are the strip's groups while it groups by epic: one per epic with a tab, as
  // wsgrouputil's groups are ({id 'e:<KEY>', name, color, collapsed, paths}, with its epic), its
  // tabs in the strip's order, a sub-task's right after its story's; null while it groups by the
  // user's groups, or before the cards (overview.js) can be had.
  function epicGroups() {
    if (groupBy !== 'epic' || !CB.overview) return null;
    const at = new Map(CB.overview.cards().map(c => [c.path, c]));
    const cs = tabs.map(t => at.get(t.path)).filter(Boolean);
    return overviewutil.epicSections(cs, dash, new Set(), '', { keepOrder: true }).filter(s => s.epic)
      .map(s => ({ id: s.id, name: s.name, color: s.epic.color, collapsed: epicShut.has(s.id), paths: s.cards.map(c => c.path), epic: s.epic }));
  }

  // stripLayout is what the strip draws (wsgrouputil.layout): the tabs in their groups, or by epic
  // each epic's tabs together behind its chip where its first tab is, the others in their places.
  function stripLayout() {
    const eg = epicGroups();
    if (!eg) return G.layout(tabs.map(t => t.path), groups, shown);
    return G.layout(G.together(tabs.map(t => t.path), eg, p => p), eg, shown);
  }

  // gcAttr colours a group's chip and tabs: a group's colour by name, an epic's tint as it is.
  const gcAttr = c => (/^(#|var\()/.test(String(c)) ? ` style="--gc: ${esc(c)}"` : ` data-gc="${esc(c)}"`);

  // tabsNeedingYou is the Workspaces button's badge: the listed workspaces whose place is You
  // (steputil.placeOf), the Map's You chip under All with nothing filtered.
  const tabsNeedingYou = () => (CB.inventory ? CB.inventory.all().filter(i => !i.hidden && !i.archived && steputil.placeOf(i) === 'you').length : 0);

  // syncMore words the overflow button: in Tab groups a "+N" tab of the tabs out of sight, badged with
  // their asks; elsewhere the plain chevron.
  function syncMore() {
    const box = strip.getBoundingClientRect();
    const tab = nav === 'tabs' ? wbutil.overflowTab([...strip.querySelectorAll('.ws-tab[data-path]')].map(el => {
      const r = el.getBoundingClientRect(), it = CB.inventory && CB.inventory.get(el.dataset.path);
      return { left: r.left, right: r.right, asks: it ? it.askCount : 0 };
    }), box.left, box.right) : null;
    more.classList.toggle('ws-plus', !!tab);
    more.title = tab ? tab.title : more.disabled ? 'Every tab fits in the strip' : wbutil.keyTip('All Workspace Tabs (Ctrl+Alt+W)');
    const html = tab ? `${esc(tab.label)}${tab.badge ? `<b class="ws-plus-n">${esc(tab.badge)}</b>` : ''}` : ICON_MORE;
    if (more.innerHTML !== html) more.innerHTML = html;
  }

  // syncOverflow fades the edges of the strip that hide tabs and shows the button listing them all.
  function syncOverflow() {
    const o = wbutil.overflow(strip.scrollLeft, strip.clientWidth, strip.scrollWidth);
    // the list of every tab keeps its place while every tab fits, off (w127b)
    more.disabled = !o.over;
    syncMore();
    strip.classList.toggle('fade-l', o.left);
    strip.classList.toggle('fade-r', o.right);
  }

  // statusOf is a tab's session state (wbutil.workspaceStatus), of its space and its stack's groups.
  const statusOf = t => wbutil.aggregate([t.path, ...groupsOf(t.path).map(p => p.path)].map(path => wbutil.workspaceStatus(dash, { path, key: t.key })));

  function tabHTML(t, at = {}) {
    const st = loaded ? statusOf(t) : '';
    const title = wbutil.ticketTitle(dash, t.key);
    const n = counts.get(t.path);
    const cls = ['ws-tab'];
    if (loaded && t.state !== 'open') cls.push('ws-' + look(t));
    if (t.path === shown) cls.push('active'); else if (t.path === current) cls.push('ws-last');
    if (t.path === dragging) cls.push('dragging');
    if (at.group) cls.push('ws-ingroup');
    if (at.last) cls.push('ws-glast');
    if (at.hidden) cls.push('ws-hidden');
    const it = CB.inventory ? CB.inventory.get(t.path) : null;
    const step = it ? wsjumputil.stepOf(it) : null, next = step && step.word !== 'Idle' ? step : null;
    return `<div class="${cls.join(' ')}" data-ws="${esc(t.path)}" data-path="${esc(t.path)}"${at.group ? gcAttr(at.group.color) : ''}${it ? ` data-state="${esc(it.state)}"` : ''} title="${esc(tip(t, st, title, n))}">`
      + (it ? shellutil.dotHTML(it.state) : st ? `<span class="ws-dot ${st}"></span>` : '')
      + `<span class="ws-name">${esc(t.key || t.name)}</span>`
      + (next ? `<span class="ws-next" data-actor="${esc(next.actor)}" data-tone="${esc(next.tone)}" title="${esc(wsjumputil.stepTip(next))}">${wsjumputil.stepHTML(next)}</span>` : '')
      + (t.state === 'open' ? stackChip(t) : '')
      + (taskSpaces.has(t.path) ? '<span class="tw-mark">task</span>' : '')
      + (askSpaces.has(t.path) ? '<span class="as-mark">ask</span>' : '')
      + (title ? `<span class="ws-title wclip">${esc(title)}</span>` : '')
      + (n && !next ? `<span class="ws-count">${n.toLocaleString()}</span>` : '')
      + `<span class="ws-close" title="Close Tab (its sessions keep running)">${ICON_X}</span></div>`;
  }

  // chipHTML is a group's chip before its tabs: its name, and while it is collapsed how many tabs it
  // holds and the dot of the state most worth a look among them.
  function chipHTML(g, paths) {
    const st = loaded ? wbutil.aggregate(paths.map(p => tab(p)).filter(Boolean).map(statusOf)) : '';
    const n = paths.length;
    const name = g.epic ? `Epic ${g.name}${g.epic.summary ? `: ${g.epic.summary}` : ''}` : g.name;
    const title = `${name}: ${n} tab${n === 1 ? '' : 's'}${st ? `, sessions ${st === 'turn' ? 'your turn' : st}` : ''}${g.epic && g.epic.progress ? `, ${g.epic.progress.tip.toLowerCase()}` : ''}\nClick to ${g.collapsed ? 'expand' : 'collapse'}; right-click ${g.epic ? 'for its details' : 'to rename, recolour or ungroup'}`;
    const need = CB.inventory ? paths.filter(p => (CB.inventory.get(p) || {}).askCount > 0).length : 0;
    return `<div class="ws-gchip${g.collapsed ? ' shut' : ''}${g.epic ? ' epic' : ''}" data-gchip="${esc(g.id)}"${gcAttr(g.color)} title="${esc(title)}">`
      + `<span class="ws-gname">${esc(g.name)}</span>`
      + (g.collapsed ? `${st ? `<span class="ws-dot ${st}"></span>` : ''}<span class="ws-gcount">${n}</span>` : '')
      + (need ? `<span class="ws-gneed"> · ${need} needs you</span>` : '')
      + '</div>';
  }

  function tip(t, st, title, n) {
    if (loaded && t.state === 'pending') return waitView(t).text;
    if (loaded && t.state === 'gone') return `${tilde(t.path)} is no longer a project: close the tab, or bring the workspace back`;
    const task = taskSpaces.has(t.path) && `Task space${taskSpaces.get(t.path) ? ': ' + taskSpaces.get(t.path) : ''} (its agent works from TASK.md)`;
    const ask = askSpaces.has(t.path) && (typeof askspaceutil === 'object' ? askspaceutil.tip(askSpaces.get(t.path)) : 'Ask space');
    const group = t.spid && `Stack ${stackutil.stackName(groupInfo(t.path, t.stack))}: ${tilde(t.spath)}`;
    return [tilde(t.path), group, title, task, ask, st && `Sessions: ${st === 'turn' ? 'your turn' : st}`, n != null && `${n.toLocaleString()} changed file${n === 1 ? '' : 's'}`].filter(Boolean).join('\n');
  }

  // ---- the stack of a ticket's space: its groups, the chip and menu that switch between them

  // groupInfo is what GET /api/stacks told of a group of a space's stack ({id, name, branch, prs…}),
  // its id alone until it answered.
  const groupInfo = (path, id) => ((stackInfo.get(path) || {}).groups || new Map()).get(id) || { id };

  // stackChip is the chip after a space's key while its stack has groups: the group it shows, or
  // Stack while it shows the ticket's own space; a click opens the stack menu.
  function stackChip(t) {
    const groups = groupsOf(t.path);
    if (!groups.length) return '';
    const g = t.spid ? groupInfo(t.path, t.stack) : null, n = groups.length;
    const title = (g ? `Showing stack group ${stackutil.stackName(g)} of ${t.key || t.name}` : `${t.key || t.name} has a stack of ${n} group${n === 1 ? '' : 's'}; showing the ticket's own space`)
      + wbutil.keyTip('\nClick to switch the workspace to the ticket\'s space or a group (Alt+Shift+[ / Alt+Shift+])');
    return `<span class="ws-stack${g ? ' on' : ''}" data-menu title="${esc(title)}"><span class="ws-stack-name">${esc(g ? stackutil.stackName(g) : 'Stack')}</span><span class="ws-stack-caret">▾</span></span>`;
  }

  // loadStacks asks GET /api/stacks about a space's stack, one request at a time and at most every
  // STACKS_TTL unless fresh says less: the names, branches and pull requests of its groups, which
  // the chip and the menu show. A space the server finds no stack for (404) has none to tell.
  function loadStacks(path, fresh = STACKS_TTL) {
    const e = stackInfo.get(path) || { at: 0, groups: new Map(), ask: null };
    stackInfo.set(path, e);
    if (e.ask || Date.now() - e.at < fresh) return;
    e.ask = fetch('/api/stacks?' + new URLSearchParams({ ws: path })).then(async res => {
      if (res.status === 401) { location.href = '/login.html' + location.hash; return; }
      e.at = Date.now();
      if (!res.ok) { if (res.status === 404) e.groups = new Map(); return; }
      const d = await res.json();
      e.groups = new Map((Array.isArray(d && d.groups) ? d.groups : []).filter(g => g && typeof g.id === 'string').map(g => [g.id, g]));
      render();
      if (stackMenuOf === path) openStackMenu(path, stackAnchor);
    }).catch(() => {}).finally(() => { e.ask = null; });
  }

  // openStackMenu shows a space's stack menu below its chip (anchor, else its tab's): the ticket's
  // own space, then each group with the dot of its state (stackutil.groupDot, once GET /api/stacks
  // told), checked on the one shown; and Show Stacks Tab where stacks.js offers it.
  // stackMenuOf is the space whose stack menu shows, until that menu closes (the menu draws its rows
  // from the items' words, so no mark of ours is left in it to find)
  let stackAnchor = null, stackMenuOf = ''; // where the stack menu last showed, which a fresh answer redraws it at
  function openStackMenu(path, at = null) {
    const t = tab(path), el = [...strip.children].find(c => c.dataset.ws === path);
    const anchor = at && (at.isConnected || !(at instanceof Element)) ? at : el && $('.ws-stack', el);
    if (!t || t.state !== 'open' || !anchor) return;
    stackAnchor = anchor;
    loadStacks(path, 10000);
    const known = !!(stackInfo.get(path) || {}).at, state = g => stateOf(g);
    const check = on => `<span class="mcheck">${on ? '✓' : ''}</span>`;
    // a pick switches to the workspace too, when the menu was opened from a row of another (Z4-05)
    const pick = id => { setStack(path, id); if (path !== current) activate(path); };
    const items = [{
      html: `${check(!t.spid)}<span class="ws-mi">${ICON_TICKET}</span><span>${esc(t.key || t.name)} (ticket)</span><span class="msub">${esc(tilde(path))}</span>`,
      title: 'The ticket\'s own space', action: () => { pick(''); },
    }, 'sep'];
    for (const p of groupsOf(path)) {
      const id = p.stack.group, g = groupInfo(path, id), st = known ? state(g) : null;
      const name = g.name && g.name !== id ? g.name : '';
      items.push({
        html: `${check(t.spid === p.id)}<span class="ws-mi">${st ? `<span class="ws-sdot" data-tone="${esc(st.tone)}"></span>` : ''}</span><span>${esc(id)}</span>${name ? ` <span class="ws-sname">${esc(name)}</span>` : ''}<span class="msub">${esc(g.branch || tilde(p.path))}</span>`,
        title: [tilde(p.path), g.branch, st ? st.label : ''].filter(Boolean).join('\n'),
        action: () => { pick(id); },
      });
    }
    if (CB.rpTabs && CB.rpTabs.stacks && CB.rp) items.push('sep', { html: '<span class="mcheck"></span><span>Show Stacks tab</span>', title: 'Every group of the stack and where it is at', action: () => { activate(path); CB.rp.show('stacks'); } });
    if (CB.breakup && CB.breakup.takes(path)) items.push({ html: '<span class="mcheck"></span><span>Break up changes…</span>', title: 'Split the ticket\'s own space\'s changes into more pieces of the stack', action: () => { activate(path); setStack(path, ''); CB.breakup.open(path); } });
    const shown = CB.menu ? CB.menu.open(0, 0, items, { anchor, host: '#menu', onClose: () => { if (stackMenuOf === path) stackMenuOf = ''; } }) : null;
    stackMenuOf = shown ? path : '';
  }

  // DOT_TONES are the tones of stackutil.groupDot's dots, in stackstatus's words (its STATES' tones).
  const DOT_TONES = { attention: 'warn', merged: 'merged', open: 'open', draft: 'draft', closed: 'closed', local: 'dim', '': 'none' };

  // stateOf is where a group of /api/stacks is at, as its menu dot shows it: {tone, label}, the Stacks
  // tab's (stackstatus.groupState, with the PR details stacks.js read from GitHub, CB.stacks.details)
  // where that loaded, else stackutil.groupDot's.
  function stateOf(g) {
    if (typeof stackstatus !== 'undefined' && typeof stackstatus.groupState === 'function') {
      const details = CB.stacks && typeof CB.stacks.details === 'function' ? CB.stacks.details() : null;
      try { const s = stackstatus.groupState(g, details); if (s && s.tone) return { tone: s.tone, label: s.label }; } catch (err) { console.error(err); }
    }
    const dot = stackutil.groupDot(g);
    return { tone: DOT_TONES[dot], label: stackutil.DOT_WORDS[dot] };
  }

  // setStackOf records the group a space's tab shows ('' for the ticket's own space).
  function setStackOf(path, group) {
    const o = open.find(x => x.path === path);
    if (!o || (o.stack || '') === (group || '')) return;
    if (group) o.stack = group; else delete o.stack;
    reconcile();
  }

  // follow switches to the project the current tab shows, once its stack group changed. cb:workspace
  // tells the switch once S.pid is the group's (cb:project announces it), so that what it redraws
  // reads the project it is about.
  function follow() {
    const t = current && tab(current);
    persist(); render(); syncWait();
    if (!t || t.state !== 'open' || target(t) === projectHeading()) { announce(); return undefined; }
    return Promise.resolve(switchTo(target(t))).finally(announce);
  }

  // setStack switches a space's tab to a group of its stack, or back to the ticket's space (''); the
  // workspace follows when the tab is the current one. A group the stack lacks changes nothing.
  function setStack(path, group) {
    const t = tab(path);
    if (!t || t.state !== 'open' || (group && !groupsOf(path).some(p => p.stack.group === group))) return undefined;
    setStackOf(path, group || '');
    if (path === current) return follow();
    persist(); render();
    return undefined;
  }

  // stepStack switches the current tab to the next (dir 1) or previous (-1) of the ticket's space
  // and its groups, wrapping around.
  function stepStack(dir) {
    const t = current && tab(current);
    const ids = t && t.state === 'open' ? ['', ...groupsOf(t.path).map(p => p.stack.group)] : [];
    if (ids.length < 2) return undefined;
    return setStack(t.path, wbutil.cycle(ids, t.spid ? t.stack : '', dir));
  }

  // loadTaskSpaces asks which workspaces are task spaces, one request at a time; the ones made on this
  // page stay marked until the server lists them, and a server without the route is asked no more.
  function loadTaskSpaces() {
    if (taskOff || taskAsk) return;
    taskAsk = fetch('/api/taskspaces').then(async res => {
      if (res.status === 404) { taskOff = true; return; }
      if (!res.ok) return;
      const listed = await res.json();
      const next = new Map((Array.isArray(listed) ? listed : []).filter(x => x && typeof x.path === 'string').map(x => [x.path, String(x.title || '')]));
      for (const [path, title] of taskMarks) if (next.has(path)) taskMarks.delete(path); else next.set(path, title);
      if (next.size === taskSpaces.size && [...next].every(([path, title]) => taskSpaces.get(path) === title)) return;
      taskSpaces.clear();
      for (const [path, title] of next) taskSpaces.set(path, title);
      render();
    }).catch(() => {}).finally(() => { taskAsk = null; });
  }

  // loadAskSpaces asks which workspaces are ask spaces, as loadTaskSpaces asks for the task spaces,
  // and tells cb:askspaces when that changed, or as the first answer makes them known (askTold).
  function loadAskSpaces() {
    if (askOff || askAsk) return;
    askAsk = fetch('/api/askspaces').then(async res => {
      if (res.status === 404) { askOff = true; askTold(false); return; }
      if (!res.ok) return;
      const listed = await res.json();
      const next = new Map((Array.isArray(listed) ? listed : []).filter(x => x && typeof x.path === 'string').map(x => [x.path, x]));
      for (const [path, mark] of askMarks) if (next.has(path)) askMarks.delete(path); else next.set(path, mark);
      const changed = JSON.stringify([...next]) !== JSON.stringify([...askSpaces]);
      if (changed) {
        askSpaces.clear();
        for (const [path, mark] of next) askSpaces.set(path, mark);
        render();
      }
      askTold(changed);
    }).catch(() => {}).finally(() => { askAsk = null; });
  }

  // askTold takes the server's answer on the ask spaces, which makes them known (askKnown): until
  // the first, a workspace with no mark may still turn out to be one. cb:askspaces tells that they
  // changed, or that they are known now.
  function askTold(changed) {
    const first = !askKnown;
    askKnown = true;
    if (changed || first) emit('askspaces');
  }

  // waitView says why a workspace has no project, and what can be done about it: {html} for the
  // editor area, with buttons, {text} for the tab's tooltip, and {brief, lead} (plain text and a
  // spinner or dot) for the narrow places, the project tree and the Changes view.
  function waitView(t) {
    const name = t.key || t.name, where = `<code>${esc(tilde(t.path))}</code>`, key = `<b>${esc(name)}</b>`;
    const btn = (act, label, primary) => `<button class="tbtn${primary ? ' primary' : ''}" data-act="${act}">${label}</button>`;
    // off is an act that cannot run now, in its place, off with why (w127b: never hidden by state)
    const off = (act, label, why, primary) => `<button class="tbtn${primary ? ' primary' : ''}" data-act="${act}" disabled title="${esc(why)}">${label}</button>`;
    const close = btn('close', 'Close tab');
    const spin = '<span class="ld-spin"></span>', dot = '<span class="ws-wait-dot"></span>';
    const view = (lead, msg, sub, btns, brief) => ({
      lead, brief,
      text: msg.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
      html: `<div class="ws-wait-msg"><div>${lead}${msg}</div>${sub ? `<div class="ws-wait-sub">${sub}</div>` : ''}${btns ? `<div class="ws-wait-btns">${btns}</div>` : ''}</div>`,
    });
    if (t.state === 'gone') return view('', `${where} is no longer a project`, 'Its directory was deleted, or it left the project list.', close, `${name} is no longer a project`);
    // Show terminal, off while there is no terminal yet or that terminal is the one showing already
    const ph = phaseOf(t), s = ph.session, tname = s && s.tmux && s.tmux.session ? s.tmux.session : '';
    const term = !tname ? off('terminal', 'Show terminal', 'No terminal yet') : CB.term && typeof CB.term.shown === 'function' && CB.term.shown() === tname ? off('terminal', 'Show terminal', 'Its terminal is showing') : btn('terminal', 'Show terminal');
    // how long the wait has been, from the session's start
    const began = s && s.tmux && +s.tmux.created ? +s.tmux.created * 1000 : 0, mins = began ? Math.max(0, Math.floor((Date.now() - began) / 60000)) : 0;
    const age = began ? ` · <span class="ws-wait-age">${mins < 1 ? 'just started' : mins < 60 ? `${mins} min so far` : `${Math.floor(mins / 60)} h so far`}</span>` : '';
    const FILES_LATER = 'Files list here once the workspace exists';
    switch (ph.phase) {
      case 'busy':
        return view(spin, `${ph.label} the ticket session of ${key}…`, '', term + close, `${ph.label} the ticket session of ${name}…`);
      case 'exited': {
        const resumable = !!s.resume && !noConversation.has(s.id || s.tmux.session);
        return view('', `The ticket session of ${key} exited (${esc(wbutil.exitText(s))}) before creating ${where}`,
          resumable ? 'Resume continues its conversation; Restart starts the ticket over.' : 'It never started a conversation, so there is nothing to resume; Restart starts the ticket over.',
          (resumable ? btn('resume', 'Resume', true) : off('resume', 'Resume', 'It never started a conversation: nothing to resume')) + btn('restart', 'Restart', !resumable) + term + close,
          `The ticket session of ${name} exited before creating its workspace`);
      }
      case 'none':
        return view('', `No ticket session is running for ${key}, so nothing creates ${where}`, '', btn('start', 'Start session…', true) + close, `No ticket session is running for ${name}`);
      case 'cleaned': {
        const running = !s ? '' : dashutil.ownsTicket(s, t.key) ? 'Its ticket session is still running.' : 'One of its sessions is still running.';
        return view('', wbutil.cleanedText(key, ph.status), running, btn('close', 'Close tab', true) + term, wbutil.cleanedText(name, ph.status));
      }
    }
    // said once, here: the tree only says what it will hold
    if (s && s.state === 'waiting') return view(dot, `The agent of ${key} is waiting for you${s.detail ? ` (${esc(s.detail)})` : ''}`, `It creates ${where} once it can go on.`, term + close, FILES_LATER);
    return { ...view(spin, `The agent of ${key} is creating its workspace${age}`, where, term + close, FILES_LATER), quiet: true };
  }

  // syncWait covers the editor area while the current workspace has no project yet (or any more),
  // and says why in the project tree too.
  function syncWait() {
    const t = current && loaded ? tab(current) : null;
    let el = $('#wsWait');
    if (!t || t.state === 'open') { if (el) el.remove(); return; }
    const w = waitView(t);
    if (!el) {
      el = document.createElement('div');
      el.id = 'wsWait';
      el.className = 'ws-wait';
      el.addEventListener('click', waitAction);
      $('#editorWrap').appendChild(el);
      lastWait = '';
    }
    if (w.html !== lastWait) el.innerHTML = lastWait = w.html;
    const tree = $('#tree'), msg = tree.querySelector('.tree-msg[data-wait]'), sig = w.lead + w.brief;
    const quiet = w.quiet || /^Files list here/.test(w.brief);
    if (S.pid == null && (!msg || msg.dataset.wait !== sig)) {
      tree.innerHTML = `<div class="tree-msg${quiet ? ' tree-msg-quiet' : ''}" data-wait="${esc(sig)}">${quiet ? '' : w.lead}${esc(w.brief)}</div>`;
    }
  }

  function waitAction(e) {
    const b = e.target.closest('[data-act]');
    const t = b && !b.disabled && current ? tab(current) : null;
    if (!t) return;
    const s = t.state === 'pending' ? phaseOf(t).session : null;
    switch (b.dataset.act) {
      case 'close': close(t.path); break;
      case 'resume': if (s && s.tmux) resume(t, s); break;
      case 'restart': restart(t); break;
      case 'terminal': if (s && s.tmux) callOut('term', 'show', s.tmux.session); break;
      case 'start': callOut('dash', 'newTicketSession', t.key); break;
    }
  }

  // ---- a pending tab's ticket session: Resume, Restart

  // post sends a session request as JSON: {ok, status, json, error}, also when the network fails.
  async function post(path, body) {
    try {
      const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, error: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain error message */ }
      return { ok: res.ok, status: res.status, json, error: (json && json.error) || text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, error: err.message };
    }
  }

  const refreshDash = () => { if (CB.dash && typeof CB.dash.refresh === 'function') CB.dash.refresh(); };

  // resume restarts claude on the exited ticket session's conversation. Without one (the server
  // says no-conversation) the tab offers Restart alone.
  async function resume(t, s) {
    const name = s.tmux.session;
    busy.set(t.path, { label: 'Resuming', at: Date.now() });
    syncWait();
    const r = await post('sessions/resume', { name });
    if (!r.ok) {
      busy.delete(t.path);
      if (r.status === 409 && r.json && r.json.error === 'no-conversation') noConversation.add(s.id || name);
      else CB.notify.fail({ text: `Cannot resume ${name}: ${r.error}` });
      syncWait();
      return;
    }
    callOut('term', 'show', name);
    refreshDash();
  }

  // restart starts the ticket session over, replacing its dead pane.
  async function restart(t) {
    busy.set(t.path, { label: 'Restarting', at: Date.now() });
    syncWait();
    const { cols, rows } = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : { cols: 120, rows: 32 };
    const r = await post('sessions/ticket', { ticket: t.key, cols, rows, replace: true });
    const name = (r.json && r.json.name) || '';
    if (!r.ok) {
      busy.delete(t.path);
      syncWait();
      if (r.status !== 409 || !name) { CB.notify.fail({ text: `Cannot restart ${t.key}: ${r.error}` }); return; }
      if (r.json.dead !== false) { CB.notify.fail({ text: `Cannot restart ${t.key}: the server kept its exited session ${name}` }); return; }
      toast(`${t.key} already has a running session; showing it`);
    }
    if (name) callOut('term', 'show', name);
    refreshDash();
  }

  // announce emits cb:workspace whenever the current workspace, or its project, changes.
  function announce() {
    const ws = CB.ws.active();
    const sig = JSON.stringify(ws);
    if (!ws || sig === announced) return;
    announced = sig;
    emit('workspace', ws);
  }

  // setDash shows the dashboard over the workspace, or hides it; dashboard.js draws it. The board
  // takes the keyboard, which would otherwise stay with the hidden editor.
  function setDash(on) {
    if (CB.dash && typeof CB.dash[on ? 'show' : 'hide'] === 'function') callOut('dash', on ? 'show' : 'hide');
    else $('#dash').classList.toggle('hidden', !on); // dashboard.js missing: an empty cover at least
    const d = $('#dash');
    if (on && !d.contains(document.activeElement)) d.focus({ preventScroll: true });
  }

  // setShown highlights a tab and shows the dashboard over the workspace for DASH; the Grid, shown
  // over the window, goes as another tab shows (a pick from it lands here; the project a pick
  // switches to tells cb:project later, the same tab, which leaves it).
  function setShown(id) {
    const moved = id !== shown;
    shown = id;
    if (recent[0] !== id) { recent = wsswitchutil.remember(recent, id); store.set('ws.recent', recent); }
    if (moved && CB.overview && CB.overview.view()) callOut('overview', 'hide');
    setDash(id === DASH);
    persist(); view.mark(); syncWait(); announce();
  }

  // ---- the way to navigate: tabs, tree, grid

  // applyNav shows the navigation picked: #app's nav-<mode> class lays out the strip and the side
  // pane (app.css), the strip redraws, and cb:ws-nav tells the Tree (wstree.js) and the Grid.
  function applyNav() {
    const app = $('#app');
    for (const m of NAVS) app.classList.toggle('nav-' + m, m === nav);
    if (nav !== 'grid' && CB.overview && CB.overview.view()) callOut('overview', 'hide');
    lastHTML = ''; revealed = null;
    render();
    emit('ws-nav', { nav });
    syncOverflow(); // the strip measured while the Tree's pane still took its room
  }

  // setNav picks how to navigate the workspaces, kept for the next page and the other tabs.
  function setNav(mode) {
    if (!NAVS.includes(mode) || mode === nav) return;
    nav = mode;
    store.set('ws.nav', nav);
    applyNav();
  }

  // navOrder is the order Ctrl+Alt+[ and ] step through: the Dashboard, then the strip's tabs (by
  // epic, as the strip shows them), the Tree's rows or the Grid's cards.
  function navOrder() {
    const shownOrder = (nav === 'tree' || nav === 'one') && CB.wsTree ? CB.wsTree.order() : nav === 'grid' && CB.overview ? CB.overview.order()
      : groupBy === 'epic' ? stripLayout().filter(it => it.path).map(it => it.path) : null;
    return [DASH, ...(Array.isArray(shownOrder) ? shownOrder : open.map(t => t.path))];
  }

  // setGroupBy picks what the Tabs, the Tree and the Grid group the workspaces by, kept for the next
  // page and the other tabs; cb:ws-groupby tells them.
  function setGroupBy(v) {
    if (!BYS.includes(v) || v === groupBy) return;
    groupBy = v;
    store.set('ws.groupBy', groupBy);
    applyGroupBy();
  }

  function applyGroupBy() {
    lastHTML = '';
    render();
    emit('ws-groupby', { by: groupBy });
  }

  // groupByItem is the menu item switching the strip to the other grouping.
  const groupByItem = () => (groupBy === 'epic'
    ? { html: mi('', 'Group tabs by my groups'), title: 'Settings picks it for the Tree and the Grid too', action: () => { setGroupBy('groups'); } }
    : { html: mi('', 'Group tabs by epic'), title: 'Each Jira epic\'s tabs behind its chip, a sub-task after its story; Settings picks it for the Tree and the Grid too', action: () => { setGroupBy('epic'); } });

  // setScope picks the tab the Tree and the Grid show, kept for the next page and the other tabs;
  // cb:ws-scope tells them.
  function setScope(v) {
    if (!overviewutil.SCOPES.some(x => x.id === v) || v === scope) return;
    scope = v;
    store.set('ws.scope', scope);
    emit('ws-scope', { scope });
  }

  // inScope reports whether the Tree's or the Grid's tab shows a workspace: the Tabs show them all.
  // Work is the map's tab (and One tree's): in the Tree it reads as All, as the Tree shows it, so the
  // switcher goes through the rows the Tree has.
  const scopeShown = () => (nav === 'tree' && scope === 'work' ? 'all' : scope);
  const inScope = path => nav === 'tabs' || scopeShown() === 'all' || ((askSpaces.get(path) || {}).kind === 'review') === (scopeShown() === 'reviews');

  // toggleEpic collapses or expands an epic's chip, kept for the next page.
  function toggleEpic(id) {
    if (epicShut.has(id)) epicShut.delete(id); else epicShut.add(id);
    store.set('ws.epicShut', [...epicShut]);
    lastHTML = '';
    render();
  }

  // epicChipMenu is an epic chip's right-click menu.
  function epicChipMenu(el) {
    const g = (epicGroups() || []).find(x => x.id === el.dataset.gchip);
    if (!g) return;
    const key = g.epic.key, tabbed = open.map(t => t.path).filter(p => g.paths.includes(p));
    showMenu(el, [
      { html: mi('', 'Details…'), title: 'The epic\'s details and children, over the board', action: () => { activate(DASH); callOut('dash', 'details', key); } },
      ...(g.epic.url ? [{ html: mi('', 'Open in Jira'), action: () => { window.open(g.epic.url, '_blank', 'noopener'); } }] : []),
      { html: mi('', g.collapsed ? 'Expand' : 'Collapse'), title: 'Click the chip to do the same', action: () => toggleEpic(g.id) },
      'sep',
      { html: mi('', 'Close epic\'s tabs'), title: 'Their sessions keep running', action: () => closeTabs(tabbed, null) },
      'sep', groupByItem(),
    ]);
  }

  // stepNav shows the next (dir 1) or previous (-1) of navOrder, opening a workspace without a tab.
  function stepNav(dir) {
    const id = wbutil.cycle(navOrder(), shown, dir);
    if (!id) return;
    if (id === DASH) showHome(); else if (isOpen(id)) activate(id); else CB.ws.open(id);
  }

  // showHome shows the Home top tab, which every "Home" tab, row, tile and menu item names; the
  // dashboard as it was where the shell has no Home tab.
  function showHome() {
    const tabs = CB.shell && CB.shell.tabs;
    if (!tabs || !tabs.show('home', 'ws')) activate(DASH);
  }

  // navigator shows the way to every workspace: the Grid, the Tree (unfolded, or folded away), or the
  // menu of every tab.
  function navigator() {
    if (nav === 'grid') callOut('overview', 'toggle');
    else if (nav === 'tree') { if (CB.wsTree) CB.wsTree.toggle(); }
    else if (nav === 'one') { const f = $('#wsnav .wn-filter'); if (f) f.focus(); }
    else openTabsMenu(more.classList.contains('hidden') || !more.getClientRects().length ? $('.ws-add', bar) : more);
  }

  // ---- switching, opening and closing

  // switchTo switches the project for a tab this script shows; its cb:project changes no tab.
  function switchTo(pid) {
    quiet = true;
    try { return switchProject(pid, { restore: true }); } finally { quiet = false; }
  }

  // activate shows a tab: the dashboard over the current workspace, or a workspace, switching to its
  // project (a pending or gone workspace has none to switch to).
  async function activate(id) {
    const t = cover(id) ? null : tab(id);
    if (!cover(id) && (!t || !loaded)) return;
    booting = false; restoreTo = null;
    if (!t) { setShown(id); return; }
    current = t.path;
    // the project left reads nothing more while its tab gives way (app.js loadChanges)
    if ((t.state === 'open' ? target(t) : null) !== S.pid) S.leaving = S.pid;
    setShown(t.path);
    if (t.state === 'open') { if (target(t) !== projectHeading()) await switchTo(target(t)); }
    else if (projectHeading() != null) await switchTo(null);
    else renderProjectWidgets(); // from one workspace without a project to another: name this one
  }

  function addTab(path, key) {
    if (isOpen(path)) return;
    open = wbutil.insertTab(open, key ? { path, key } : { path }, current);
    reconcile();
  }

  // closeTabs removes tabs, showing show instead if the shown one goes, and tells cb:workspace-closed
  // for each. The workspaces' sessions keep running.
  function closeTabs(paths, show) {
    const gone = new Set(paths.filter(isOpen));
    if (!gone.size) return;
    open = open.filter(t => !gone.has(t.path));
    for (const p of gone) { counts.delete(p); busy.delete(p); }
    reconcile();
    if (gone.has(current)) current = null;
    if (gone.has(shown)) {
      if (show && isOpen(show)) activate(show); else setShown(DASH);
    } else { persist(); render(); syncWait(); }
    watch();
    for (const path of gone) emit('workspace-closed', { path });
  }

  // close removes a tab, showing its neighbour if it was shown.
  function close(path) {
    if (isOpen(path)) closeTabs([path], wbutil.neighbour(open.map(t => t.path), path));
  }

  // closeRemoved drops the tab of a workspace just cleaned up. Were it showing, the view it was
  // opened from shows instead (as Back would), else Home: never a frame of a folder that is gone.
  function closeRemoved(path) {
    const top = CB.shell && CB.shell.tabs;
    if (shown !== path || !top) { close(path); return; }
    // back first, while the shell still knows the view; then the tab goes with no neighbour shown
    const returned = !!top.backView() && top.back();
    closeTabs([path], null);
    if (!returned) top.show('home', 'back');
  }

  // watch reloads the project list every so often while the page shows, so a workspace deleted
  // (its ticket cleaned up) or created meanwhile changes its tab: more often while a ticket session is
  // creating one.
  function watch() {
    clearTimeout(watchTimer);
    if (!loaded || document.hidden) return;
    watchTimer = setTimeout(reload, awaited() ? FAST_POLL : SLOW_POLL);
  }

  function reload() {
    clearTimeout(watchTimer);
    lastLoad = Date.now();
    loadProjects().catch(() => {}).finally(watch);
  }

  function dragTab(e, path) {
    const x0 = e.clientX;
    let moved = false;
    const move = ev => {
      if (!moved && Math.abs(ev.clientX - x0) < 5) return;
      if (!moved) { moved = true; dragging = path; document.body.classList.add('ws-dragging'); }
      // The tab goes before the first other tab whose middle is right of the pointer
      // Hidden tabs (of a collapsed group) have no width, so the pointer is never left of them. A
      // tab keeps its group: it moves within it, and the others move around the group as a whole.
      const others = [...strip.querySelectorAll('.ws-tab')].filter(el => el.dataset.ws !== path);
      let i = others.findIndex(el => { const r = el.getBoundingClientRect(); return r.width > 0 && ev.clientX < r.left + r.width / 2; });
      if (i < 0) i = others.length;
      const placed = wbutil.placeTab(open, path, i);
      const ordered = G.order(groups, placed.map(t => t.path));
      const next = G.together(placed, ordered);
      if (next.some((t, k) => t.path !== open[k].path)) { groups = ordered; open = next; reconcile(); }
      render();
    };
    const up = () => {
      removeEventListener('mousemove', move);
      removeEventListener('mouseup', up);
      if (!moved) return;
      dragging = null;
      document.body.classList.remove('ws-dragging');
      saveGroups(groups);
    };
    addEventListener('mousemove', move);
    addEventListener('mouseup', up);
  }

  // ---- menus: "+", all tabs, a tab's own

  // callAsk calls the ask spaces' API (CB.askSpace, askspace.js); its errors stay its own.
  function callAsk(fn, ...args) {
    const api = CB.askSpace;
    if (!api || typeof api[fn] !== 'function') { toast('Ask spaces are not available'); return; }
    try { api[fn](...args); } catch (err) { console.error(err); }
  }

  // callOut calls the dashboard's or the terminal's API (CB.dash, CB.term); their errors stay theirs.
  function callOut(ns, fn, ...args) {
    const api = CB[ns];
    if (!api || typeof api[fn] !== 'function') { toast(ns === 'dash' ? 'Ticket sessions are not available' : 'Terminals are not available'); return; }
    try { api[fn](...args); } catch (err) { console.error(err); }
  }

  // offRow is a menu row that cannot run now, in its place: disabled, why its second line and its
  // tooltip (w127b: a menu row is never left out by state)
  const offRow = (label, why) => ({ html: mi('', esc(label), esc(why)), title: why, disabled: true });
  const mi = (icon, label, sub) => `<span class="mcheck ws-mi">${icon}</span><span>${label}</span>${sub ? `<span class="msub">${sub}</span>` : ''}`;
  // subMark is the one mark of a row that opens a submenu: the chevron at the row's right edge.
  const subMark = () => `<span class="mkey mmore">${CB.icon ? CB.icon('chevron-right', 12) : '›'}</span>`;

  // addMenuItems are the strip's + menu's items, as wbutil.addMenuItems names them; openAddMenu
  // shows them below anchor.
  function addMenuItems(anchor) {
    const items = {
      workspace: { html: mi(ICON_FOLDER, 'Open workspace') + subMark(), action: () => { openWorkspaceMenu(anchor); return true; } },
      main: { html: mi(ICON_MAIN, 'Open main workspace…'), title: 'The latest main of the repos you pick, beside an agent that answers how the code works', action: () => callAsk('openMain') },
      pr: { html: mi(ICON_PR, 'Open PR workspace…'), title: 'A pull request at its head, compared with its base, beside an agent that answers questions about it', action: () => callAsk('openPR') },
      review: { html: mi(ICON_PR, 'Open review workspace…'), title: 'A ticket\'s pull requests, a worktree each at its head compared with its own base, beside an agent that answers questions about them', action: () => callAsk('openReview') },
      ticket: { html: mi(ICON_TICKET, 'New ticket workspace…'), title: wbutil.newTicketTitle(), action: () => callOut('dash', 'newTicketSession') },
      terminal: { html: mi(ICON_TERM, 'New terminal'), title: 'A shell in the current workspace', action: () => callOut('term', 'newSession', 'shell') },
      settings: { html: mi(ICON_GEAR, 'Settings…'), title: 'How to navigate the workspaces, and the theme', action: () => callOut('settings', 'open') },
    };
    return wbutil.addMenuItems().map(name => name === 'sep' ? 'sep' : items[name]);
  }

  function openAddMenu(anchor) {
    showMenu(anchor, addMenuItems(anchor));
  }

  // openWorkspaceMenu lists the projects without a tab, in place of the "+" menu.
  function openWorkspaceMenu(anchor) {
    const lc = s => s.toLowerCase();
    const items = [{ html: mi('‹', 'Open workspace'), action: () => { openAddMenu(anchor); return true; } }, 'sep'];
    const rest = S.projects.filter(p => !isOpen(p.path) && !(p.stack && isOpen(p.stack.parent))).sort((a, b) => lc(a.name) < lc(b.name) ? -1 : lc(a.name) > lc(b.name) ? 1 : 0);
    for (const p of rest) items.push({
      html: `<span class="mcheck"></span><span class="pbadge" style="background:${projectColor(p.name)}">${esc(projectInitials(p.name))}</span><span>${esc(p.name)}</span><span class="msub">${esc(tilde(p.path))}</span>`,
      title: p.path,
      action: () => { CB.ws.open(p.path); },
    });
    if (!rest.length) items.push({ html: '<span class="mcheck"></span><span class="msub">Every workspace has a tab</span>', action: () => true });
    showMenu(anchor, items);
  }

  // openTabsMenu lists every tab, for picking one the strip has scrolled out of view.
  function openTabsMenu(anchor) {
    const check = id => `<span class="mcheck">${id === shown ? '✓' : ''}</span>`;
    const items = [{ html: `${check(DASH)}<span class="ws-mi">${ICON_HOME}</span><span>Home</span>`, action: () => { CB.shell.home.show('ws'); } }, 'sep'];
    for (const t of tabs) {
      const st = loaded ? statusOf(t) : '', title = wbutil.ticketTitle(dash, t.key);
      items.push({
        html: `${check(t.path)}<span class="ws-mi">${st ? `<span class="ws-dot ${st}"></span>` : ''}</span><span class="${loaded && t.state !== 'open' ? 'ws-mi-' + look(t) : ''}">${esc(t.key || t.name)}</span>${title ? `<span class="msub">${esc(title)}</span>` : ''}`,
        title: tilde(t.path),
        action: () => { activate(t.path); },
      });
    }
    showMenu(anchor, items);
  }

  // localCleanItems is Clean Up… for a workspace that is no ticket's on the Board and no ask space: a
  // folder of worktrees in the spaces dir (dashboard.js, localCleanable); none for any other.
  function localCleanItems(path) {
    if (!CB.dash || typeof CB.dash.localCleanable !== 'function' || !CB.dash.localCleanable(path)) return [];
    return [{ html: mi(ICON_BROOM, 'Clean up…'), title: 'End its terminals, then remove its worktrees and its folder; shows what goes and asks first. Branches stay in the clones', action: () => CB.dash.cleanWorkspace(path) }];
  }

  // tabMenu is a workspace tab's right-click menu: Ticket details for a workspace that has a ticket,
  // which shows it with its Ticket tab in the right panel (app.js), Pull in latest main… for a
  // ticket's space (changes.js) and Clean Up… for one on the Board (dashboard.js), then closing tabs.
  function tabMenu(el) {
    const path = el.dataset.ws, paths = open.map(t => t.path);
    const others = paths.filter(p => p !== path), right = paths.slice(paths.indexOf(path) + 1);
    const key = dashutil.workspaceTicket(dash, path, askSpaces.get(path) || null);
    const items = key ? [{ html: mi(ICON_TICKET, 'Ticket details', esc(key)), title: `Show ${key}'s details in the Ticket tab beside its code (${TICKET_SHORTCUT})`, action: () => ticketDetails(path) }] : [];
    if (key && (tab(path) || {}).state === 'open' && CB.pullMain && CB.pullMain.applies(path)) items.push({ html: mi(ICON_PULL, 'Pull in latest main…'), title: `Fetch origin main in each repo, choose what to do with each, then have ${key}'s Claude session do it (${wbprofile.opLabel('pullMain', key)} …)`, action: () => CB.pullMain.open(path) });
    if (key && CB.dash && typeof CB.dash.ownTicket === 'function' && CB.dash.ownTicket(path) === key) {
      items.push({ html: mi(ICON_BROOM, 'Clean up…'), title: `End ${key}'s sessions and jobs, then remove its workspace; shows what goes and asks first`, action: () => CB.dash.cleanWorkspace(path) });
    }
    items.push(...localCleanItems(path));
    if (items.length) items.push('sep');
    items.push(...groupItems([path], el));
    items.push('sep');
    items.push({ html: '<span class="mcheck"></span><span>Close tab</span><span class="mkey">Middle-click</span>', title: 'Its sessions keep running', action: () => close(path) });
    // each Close keeps its row, off with why where there is nothing to close (w127b)
    items.push(others.length ? { html: '<span class="mcheck"></span><span>Close other tabs</span>', title: 'Their sessions keep running', action: () => closeTabs(others, path) } : offRow('Close other tabs', 'No other tab open'));
    items.push(right.length ? { html: '<span class="mcheck"></span><span>Close tabs to the right</span>', title: 'Their sessions keep running', action: () => closeTabs(right, path) } : offRow('Close tabs to the right', 'No tab to its right'));
    if ((askSpaces.get(path) || {}).kind === 'review') items.push('sep', { html: mi(ICON_PR, 'Run reviewer'), title: `Claude reviews the PRs in a terminal at the space's root (${wbprofile.opLabel('reviewPrs')})`, action: () => callAsk('runReviewer', path) });
    if (askSpaces.has(path)) items.push('sep', { html: '<span class="mcheck"></span><span>Clean up space…</span>', title: 'End its terminals, then remove its worktrees and its folder; names what goes and asks first. The clones stay', action: () => callAsk('cleanUp', path) });
    showMenu(el, items);
  }

  // workspaceItems are a workspace's own menu items (the shell's ⋯ menu): Ticket details, Pull In
  // Latest Main…, Clean Up…, its group, Run Reviewer and Clean Up Space… as its tab's menu has them.
  function workspaceItems(path, anchor) {
    const key = dashutil.workspaceTicket(dash, path, askSpaces.get(path) || null);
    const items = key ? [{ html: mi(ICON_TICKET, 'Ticket details', esc(key)), title: `Show ${key}'s details in the Ticket tab beside its code (${TICKET_SHORTCUT})`, action: () => ticketDetails(path) }] : [];
    if (key && (tab(path) || {}).state === 'open' && CB.pullMain && CB.pullMain.applies(path)) items.push({ html: mi(ICON_PULL, 'Pull in latest main…'), title: `Fetch origin main in each repo, choose what to do with each, then have ${key}'s Claude session do it`, action: () => CB.pullMain.open(path) });
    if (key && CB.dash && typeof CB.dash.ownTicket === 'function' && CB.dash.ownTicket(path) === key) items.push({ html: mi(ICON_BROOM, 'Clean up…'), title: `End ${key}'s sessions and jobs, then remove its workspace; shows what goes and asks first`, action: () => CB.dash.cleanWorkspace(path) });
    items.push(...localCleanItems(path));
    if (items.length) items.push('sep');
    items.push(...groupItems([path], anchor || document.body));
    if ((askSpaces.get(path) || {}).kind === 'review') items.push('sep', { html: mi(ICON_PR, 'Run reviewer'), title: `Claude reviews the PRs in a terminal at the space's root (${wbprofile.opLabel('reviewPrs')})`, action: () => callAsk('runReviewer', path) });
    if (askSpaces.has(path)) items.push('sep', { html: '<span class="mcheck"></span><span>Clean up space…</span>', title: 'End its terminals, then remove its worktrees and its folder; names what goes and asks first. The clones stay', action: () => callAsk('cleanUp', path) });
    return items;
  }

  // ---- groups

  // saveGroups keeps changed groups, puts each group's tabs together, and tells cb:ws-groups.
  function saveGroups(next) {
    groups = G.clean(next);
    store.set('ws.groups', groups);
    reconcile(); persist(); render();
    emit('ws-groups', { groups: groups.map(g => ({ ...g, paths: [...g.paths] })) });
  }

  const swatch = c => `<span class="ws-swatch" data-gc="${c}"></span>`;

  // groupItems are the menu items putting workspaces in a group: Add to group ▸ (a new one or any
  // other), and Remove from group while they are in one. anchor is where the submenu shows.
  function groupItems(paths, anchor) {
    const ins = paths.map(p => G.groupOf(groups, p)), in1 = ins[0], same = ins.every(g => g === in1);
    const items = [{ html: mi(ICON_GROUP, same && in1 ? 'Move to group' : 'Add to group') + subMark(), title: 'Put it in a group: its tabs sit together behind the group\'s chip, and the Tree shows it there', items: () => addToGroupItems(paths), action: () => { addToGroupMenu(paths, anchor); return true; } }];
    items.push(ins.some(Boolean) ? { html: mi('', same && in1 ? `Remove from ${esc(in1.name)}` : 'Remove from group'), action: () => { saveGroups(G.unassign(groups, paths)); } } : offRow('Remove from group', 'Not in a group'));
    return items;
  }

  // addToGroupMenu lists New group… and each group, in place of the menu that offered it.
  const addToGroupMenu = (paths, anchor) => showMenu(anchor, addToGroupItems(paths));
  function addToGroupItems(paths) {
    const cur = G.groupOf(groups, paths[0]);
    const items = [{ html: mi(ICON_GROUP + '', 'New group…'), title: 'Name a new group and pick its colour', action: () => { editGroup(null, paths); } }];
    if (groups.length) items.push('sep');
    for (const g of groups) items.push({
      html: `<span class="mcheck">${cur && cur.id === g.id && paths.every(p => g.paths.includes(p)) ? '✓' : ''}</span><span class="ws-mi">${swatch(g.color)}</span><span>${esc(g.name)}</span>`,
      action: () => { saveGroups(G.assign(groups, g.id, paths)); },
    });
    return items;
  }

  // chipMenu is a group chip's right-click menu.
  function chipMenu(el) {
    const g = G.byId(groups, el.dataset.gchip);
    if (!g) return;
    const tabbed = open.map(t => t.path).filter(p => g.paths.includes(p));
    showMenu(el, [
      { html: mi('', 'Rename…'), action: () => { editGroup(g.id); } },
      { html: mi(swatch(g.color), 'Colour') + subMark(), action: () => { colourMenu(g.id, el); return true; } },
      { html: mi('', g.collapsed ? 'Expand' : 'Collapse'), title: 'Click the chip to do the same', action: () => { saveGroups(G.setCollapsed(groups, g.id, !g.collapsed)); } },
      'sep',
      { html: mi('', 'Close group\'s tabs'), title: 'Their sessions keep running; the group stays', action: () => closeTabs(tabbed, null) },
      { html: mi('', 'Ungroup'), title: 'The group goes; its workspaces stay', action: () => { saveGroups(G.remove(groups, g.id)); } },
      'sep', groupByItem(),
    ]);
  }

  // colourMenu picks a group's colour.
  function colourMenu(id, anchor) {
    const g = G.byId(groups, id);
    if (!g) return;
    showMenu(anchor, G.COLORS.map(c => ({ html: `<span class="mcheck">${c === g.color ? '✓' : ''}</span><span class="ws-mi">${swatch(c)}</span><span>${c[0].toUpperCase() + c.slice(1)}</span>`, action: () => { saveGroups(G.recolor(groups, id, c)); } })));
  }

  // editGroup asks a group's name and colour: a new group's (id null) for paths, or group id's.
  // Resolves to the group's id, null when cancelled.
  function editGroup(id, paths = []) {
    const g = id ? G.byId(groups, id) : null;
    if (id && !g) return Promise.resolve(null);
    const back = $('#modalBack');
    const m = document.createElement('div');
    m.className = 'modal ws-gdialog';
    let color = g ? g.color : G.nextColor(groups);
    m.innerHTML = `<div class="form"><h2>${g ? 'Edit Group' : 'New group'}</h2>
      <label>Name</label><input class="ws-gin" spellcheck="false" maxlength="${G.MAX_NAME}" autocomplete="off" value="${esc(g ? g.name : G.nextName(groups))}">
      <label>Colour</label><div class="ws-gcolors">${G.COLORS.map(c => `<button type="button" class="ws-gcolor" data-gc="${c}" title="${c}"></button>`).join('')}</div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">${g ? 'Save' : 'Create'}</button></div></div>`;
    document.body.appendChild(m); back.classList.remove('hidden');
    const input = $('.ws-gin', m), was = document.activeElement;
    const paint = () => { for (const b of m.querySelectorAll('.ws-gcolor')) b.classList.toggle('on', b.dataset.gc === color); };
    paint();
    return new Promise(resolve => {
      const done = res => {
        m.remove(); back.classList.add('hidden'); back.onclick = null;
        if (was && was.focus) was.focus({ preventScroll: true });
        resolve(res);
      };
      const ok = () => {
        const name = input.value.trim();
        if (!name) { input.focus(); return; }
        if (g) { saveGroups(G.recolor(G.rename(groups, g.id, name), g.id, color)); done(g.id); return; }
        const made = G.create(groups, { name, color }, paths);
        saveGroups(made.groups);
        done(made.id);
      };
      back.onclick = () => done(null);
      $('.cancel', m).onclick = () => done(null);
      $('.ok', m).onclick = ok;
      $('.ws-gcolors', m).addEventListener('click', e => { const b = e.target.closest('.ws-gcolor'); if (b) { color = b.dataset.gc; paint(); } });
      m.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ok(); } else if (e.key === 'Escape') { e.preventDefault(); done(null); }
        e.stopPropagation();
      });
      input.focus(); input.select();
    });
  }

  // ticketDetails shows a workspace and its ticket's details, the right panel's Ticket tab, which the
  // workspace offers once it shows (activate tells cb:workspace before it awaits the project).
  function ticketDetails(path) {
    activate(path);
    if (CB.rp) CB.rp.show('ticket');
  }

  // ---- events

  bar.addEventListener('mousedown', e => {
    const el = e.target.closest('.ws-tab');
    if (!el) return;
    const id = el.dataset.ws;
    if (e.button === 1) { e.preventDefault(); if (!cover(id)) close(id); return; }
    if (e.button !== 0) return;
    if (e.target.closest('.ws-close')) { close(id); return; }
    if (e.target.closest('.ws-stack')) return; // its click shows the tab and its stack menu
    if (cover(id)) e.preventDefault(); // the click would take back the focus the board gets
    if (id === DASH) CB.shell.home.show('ws'); else activate(id);
    if (!cover(id)) dragTab(e, id);
  });
  strip.addEventListener('mousedown', e => {
    const chip = e.target.closest('.ws-gchip');
    if (!chip || e.button !== 0) return;
    if (chip.dataset.gchip.startsWith('e:')) { toggleEpic(chip.dataset.gchip); return; }
    const g = G.byId(groups, chip.dataset.gchip);
    if (g) saveGroups(G.setCollapsed(groups, g.id, !g.collapsed));
  });
  bar.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
  bar.addEventListener('contextmenu', e => {
    const chip = e.target.closest('.ws-gchip');
    if (chip) { e.preventDefault(); if (chip.dataset.gchip.startsWith('e:')) epicChipMenu(chip); else chipMenu(chip); return; }
    const el = e.target.closest('.ws-tab');
    if (!el || cover(el.dataset.ws)) return;
    e.preventDefault();
    tabMenu(el);
  });
  $('.ws-add', bar).addEventListener('click', e => {
    reload(); // workspaces discovered since, for Open workspace
    if (CB.shell && CB.shell.menus) CB.shell.menus.open('new', e.currentTarget); else openAddMenu(e.currentTarget);
  });
  $('.ws-parked', bar).addEventListener('click', e => {
    const parked = CB.inventory ? CB.inventory.all().filter(i => i.parked && !i.hidden && !i.archived) : [];
    showMenu(e.currentTarget, parked.map(i => ({ html: `<span class="mcheck"></span><span>${esc(i.key || i.name)}</span><span class="msub">${esc(i.title || '')}</span>`, action: () => { CB.inventory.activate(i.path); } })));
  });
  CB.on('ready', () => { if (CB.railPreview) CB.railPreview.attach(strip, '.ws-tab[data-path]', { side: 'bottom' }); });
  for (const ev of ['inventory', 'asks', 'tab']) CB.on(ev, view.mark);
  $('.ws-gear', bar).addEventListener('click', () => callOut('settings', 'open'));
  gridBtn.addEventListener('click', () => callOut('overview', 'toggle'));
  addEventListener('storage', e => { if (e.key === 'cb.ws.nav' && storedNav() !== nav) { nav = storedNav(); applyNav(); } }); // picked in another tab
  addEventListener('storage', e => { if (e.key === 'cb.ws.groupBy' && storedBy() !== groupBy) { groupBy = storedBy(); applyGroupBy(); } });
  addEventListener('storage', e => { if (e.key === 'cb.ws.scope' && storedScope() !== scope) { scope = storedScope(); emit('ws-scope', { scope }); } });
  addEventListener('storage', e => { if (e.key === 'cb.ws.epicOrder') { epicOrder = storedEpicOrder(); emit('ws-epics', { order: [...epicOrder] }); } });
  more.addEventListener('click', e => { if (more.disabled) return; if (more.classList.contains('ws-plus') && CB.wsJump) CB.wsJump.open(); else openTabsMenu(e.currentTarget); });
  strip.addEventListener('click', e => {
    const chip = e.target.closest('.ws-stack'), el = chip && chip.closest('.ws-tab');
    if (!el) return;
    activate(el.dataset.ws);
    openStackMenu(el.dataset.ws);
  });
  strip.addEventListener('wheel', e => { if (e.deltaY) { strip.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
  strip.addEventListener('scroll', syncOverflow, { passive: true });
  const resized = new ResizeObserver(syncOverflow);
  resized.observe(strip);
  resized.observe(bar);

  addEventListener('focus', () => { if (loaded && Date.now() - lastLoad > 2000) reload(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(watchTimer); else if (loaded) reload(); });
  // Every change is stored as it happens; a page going away stores the strip once more
  addEventListener('pagehide', persist);

  CB.on('projects', () => {
    const before = current && tab(current);
    const wasOpen = !!before && before.state === 'open', was = before ? target(before) : null;
    loaded = true;
    loadTaskSpaces();
    loadAskSpaces();
    reconcile();
    for (const x of tabs) if (x.state === 'open' && groupsOf(x.path).length) loadStacks(x.path);
    const t = current && tab(current);
    if (t && !booting) {
      // The workspace a ticket session was creating appeared, or the stack group shown went (split
      // off): switch to what the tab shows now
      if (t.state === 'open' && target(t) !== projectHeading() && (!wasOpen || target(t) !== was || !proj())) switchTo(target(t));
      // Its directory went away: leave the project the server dropped, as for a workspace to come
      else if (t.state !== 'open' && S.pid != null && !proj()) switchTo(null);
    }
    persist(); render(); syncWait(); announce(); watch();
  });

  // Opening a project anywhere (project menu, deep link, Back, walkthrough) shows its tab
  // A stack group's project shows in its space's tab, which takes that group; the space's own
  // project takes the tab back to the ticket's space.
  CB.on('project', d => {
    const p = d && d.pid ? S.projects.find(x => x.id === d.pid) : null;
    if (!p) return;
    const home = homeOf(p.path), path = home ? home.parent : p.path;
    if (quiet) { current = path; render(); syncWait(); announce(); return; }
    if (booting) { if (home && home.group) setStackOf(path, home.group); current = path; render(); syncWait(); announce(); return; }
    addTab(path);
    setStackOf(path, home ? home.group : '');
    current = path;
    // the boot's own switch after the dashboard was picked meanwhile (the anvil, a top view, while the
    // boot waited on Monaco): the project loads under it, and the view picked stays
    if (d.boot && cover(shown)) { persist(); render(); syncWait(); announce(); return; }
    setShown(path);
  });

  CB.on('project-loaded', syncWait);
  CB.on('overview', view.mark); // the Workspaces button shows whether the Grid does

  CB.on('changes', () => {
    const p = proj();
    if (!p || !S.changes) return; // a switch only reset them; the count stays until the new list
    const n = S.changes.files.length + (Array.isArray(S.changes.deleted) ? S.changes.deleted.length : 0), path = tabPath(p.path);
    if (counts.get(path) !== n) { counts.set(path, n); view.mark(); }
  });

  // The dashboard tells the tabs' session states, and a ticket workspace appearing, turning into a
  // project or going away before the next reload would
  CB.on('dashboard', d => {
    dash = d && d.data !== undefined ? d.data : d || null;
    const sig = wbutil.spacesSig(dash);
    if (loaded && spaces !== null && sig !== spaces) reload();
    spaces = sig;
    view.mark(); syncWait();
  });

  // Boot only loaded a project; now show the tab the page showed before, else that project's. The
  // URL of a reloaded page names its last open file, which may be another tab's.
  CB.on('ready', () => {
    if (!booting) return; // a tab was picked meanwhile
    booting = false;
    const want = restoreTo, p = proj(), home = p && homeOf(p.path), at = p ? (home ? home.parent : p.path) : null;
    restoreTo = null;
    const t = want && !cover(want) ? tab(want) : null;
    if (cover(want)) {
      current = at && isOpen(at) ? at : null;
      if (current && home) setStackOf(current, home.group);
      setShown(want);
    } else if (t && (t.state !== 'open' || !p || target(t) !== p.id)) activate(t.path);
    else if (p) { addTab(at); if (home) setStackOf(at, home.group); current = at; setShown(at); }
    else setShown(DASH);
  });

  // The dashboard comes back as soon as the profile is in (cb:profile), which its views are drawn by,
  // still before the first project loads, so the editor doesn't flash first
  CB.on('profile', () => { if (booting && restoreTo === DASH) setDash(true); });

  CB.chords.push({
    match: e => e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && (e.code === 'BracketLeft' || e.code === 'BracketRight') && !document.querySelector('.modal'),
    run: e => { stepNav(e.code === 'BracketRight' ? 1 : -1); },
  });
  CB.chords.push({
    match: e => e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && e.code === 'KeyW' && !document.querySelector('.modal'),
    run: () => { navigator(); },
  });
  CB.chords.push({
    match: e => e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.code === 'BracketLeft' || e.code === 'BracketRight') && !document.querySelector('.modal')
      && !cover(shown) && !!current && groupsOf(current).length > 0,
    run: e => { stepStack(e.code === 'BracketRight' ? 1 : -1); },
  });
  CB.help.push(['Ctrl+Alt+[ / Ctrl+Alt+]', 'Previous / next workspace: tab, Tree row or Grid card'], ['Ctrl+Alt+W', 'The workspace list of your navigation: fold or unfold the Tree, list the tabs in Tab groups, show the map in Grid (the map\'s own button opens it in the others)'],
    ['Middle-click workspace tab', 'Close the workspace tab; its sessions keep running'],
    ['Alt+Shift+[ / Alt+Shift+]', 'Previous / next stack group of the workspace, its ticket\'s own space among them (the stack chip on its tab)']);

  CB.ws = {
    // refreshAskSpaces reads the ask spaces' marks again (a review space refreshed, cleaned up).
    refreshAskSpaces: loadAskSpaces,
    // active is the current workspace, the one below the dashboard while that shows: {path, pid, key}
    // (pid null while a ticket session is still creating it), or null without one. While its tab
    // shows a group of the ticket's stack, path and pid are the group's, key the ticket's, and stack
    // {key, parent, parentPid, group} names the ticket's space and the group.
    active() {
      const t = current && tab(current);
      if (!t) return null;
      if (!t.spid) return { path: t.path, pid: t.pid, key: t.key || null };
      const g = S.projects.find(p => p.id === t.spid), key = (g && g.stack && g.stack.key) || t.key || null;
      return { path: t.spath, pid: t.spid, key, stack: { key, parent: t.path, parentPid: t.pid, group: t.stack } };
    },
    // open adds a tab for a workspace path and, unless activate is false, shows it. A ticket
    // workspace that is not a project yet waits for discovery, like openTicket's. A stack group's
    // path, or one in it, opens its space's tab on that group.
    open(path, { activate: show = true } = {}) {
      if (typeof path !== 'string' || !path.startsWith('/')) return undefined;
      path = path.replace(/(.)\/+$/, '$1');
      const home = homeOf(path);
      if (home) {
        if (!isOpen(home.parent)) addTab(home.parent);
        if (home.group) setStackOf(home.parent, home.group);
        persist(); render(); watch();
        if (show) return activate(home.parent);
        return home.parent === current ? follow() : undefined;
      }
      const known = S.projects.some(p => p.path === path);
      if (!isOpen(path)) { addTab(path, known ? '' : wbutil.spaceKey(path)); persist(); render(); watch(); }
      if (loaded && !known) reload(); // maybe discovered since
      return show ? activate(path) : undefined;
    },
    // openTicket adds a pending tab for a ticket's workspace (path, or where the others are) and
    // shows it; it turns into a normal tab once the ticket session created the workspace.
    openTicket(ticket, path) {
      const key = wbutil.ticketKey(ticket);
      if (!key) return undefined;
      path = typeof path === 'string' && path.startsWith('/') ? path.replace(/(.)\/+$/, '$1') : wbutil.spacePath(key, dash, S.projects);
      if (!path) { CB.notify.fail({ text: `Cannot tell where the workspace of ${key} goes` }); return undefined; }
      const t = open.find(x => x.path === path);
      if (!t) addTab(path, key);
      else if (!S.projects.some(p => p.path === path)) { t.key = key; reconcile(); } // a gone tab waits again
      pendingSince.set(path, Date.now()); // its session may be brand new
      persist(); render(); syncWait(); watch();
      return activate(path);
    },
    // list is the tabs in strip order: {path, pid, key, name, state: 'open' | 'pending' | 'gone',
    // cleaned, note}, cleaned telling a pending one that waits on nothing, as its ticket finished or
    // left the board, and note saying in a line why a pending or gone workspace has no project (''
    // for open).
    // stack the group of its ticket's stack an open tab shows, '' for the ticket's own space.
    list: () => tabs.map(t => ({ path: t.path, pid: t.pid, key: t.key || null, name: t.name, state: t.state, cleaned: cleaned(t), note: loaded && t.state !== 'open' ? waitView(t).brief : '', stack: t.stack || '' })),
    // close removes a workspace's tab (a stack group's: its space's), showing its neighbour; its
    // sessions keep running.
    close: path => { path = tabPath(path); if (isOpen(path)) close(path); },
    closeRemoved: path => closeRemoved(tabPath(path)),
    // setStack switches the current workspace's tab, or the space's at path (or a group's of it), to
    // a group of the ticket's stack, '' back to the ticket's own space; the whole workspace follows.
    setStack: (group, path = current) => (typeof path === 'string' ? setStack(tabPath(path), typeof group === 'string' ? group : '') : undefined),
    // stackOf tells whether a path (a project's, or one in it) is in a group of a ticket's stack, as
    // GET /api/projects tells: {key, parent, group}, else null.
    stackOf(path) {
      const dir = String(path || '').replace(/(.)\/+$/, '$1');
      const p = dir && S.projects.find(x => x.stack && (dir === x.path || dir.startsWith(x.path + '/')));
      return p ? { key: p.stack.key, parent: p.stack.parent, group: p.stack.group } : null;
    },
    // stacks lists the groups of the stack of the ticket's space at parentPath (a group's path names
    // its space too; the current workspace's by default), in order: {id, key, path, pid, name,
    // branch}, name and branch '' until GET /api/stacks told them; [] for a space without a stack.
    stacks(parentPath = current) {
      const parent = tabPath(String(parentPath || '').replace(/(.)\/+$/, '$1'));
      return parent ? groupsOf(parent).map(p => {
        const g = groupInfo(parent, p.stack.group);
        return { id: p.stack.group, key: p.stack.key, path: p.path, pid: p.id, name: String(g.name || ''), branch: String(g.branch || '') };
      }) : [];
    },
    // stepStack switches the current workspace to the next (dir 1) or previous (-1) of its ticket's
    // space and stack groups, as Alt+Shift+] and [ do.
    stepStack: dir => stepStack(dir < 0 ? -1 : 1),
    // showDashboard shows the top tab of the dashboard's view (CB.shell.tabs), Home by default;
    // coverDashboard shows the dashboard over the workspace, as the tabs do.
    showDashboard: () => {
      const tabs = CB.shell && CB.shell.tabs;
      if (!tabs) { activate(DASH); return; }
      tabs.show(tabs.current() || tabs.forView(CB.dash && CB.dash.view ? CB.dash.view() : '') || 'home');
    },
    coverDashboard: () => { activate(DASH); },
    // showHome shows the Home top tab, whatever top tab showed last.
    showHome: () => showHome(),
    // menuItems are a workspace's menu items for the shell's ⋯ menu; addMenuItems the + menu's.
    menuItems: (path, anchor) => (path ? workspaceItems(path, anchor) : []),
    addMenuItems: anchor => { reload(); return addMenuItems(anchor || document.body); },
    // shown is the tab highlighted: '#dashboard' or a workspace path.
    shown: () => shown,
    // recent is the Dashboard's tab and every workspace tab, the most recently shown first, as Alt+Tab
    // goes through them (wsswitch.js); the ones never shown follow in the strip's order. With the Tree
    // or the Grid, those of its tab, and the one shown.
    recent: () => wsswitchutil.order(recent, [DASH, ...open.map(t => t.path)]).filter(id => id === DASH || id === shown || inScope(id)),
    // recentAll is every tab shown, most recent first, the closed ones too: the switcher's row is
    // every workspace that is not parked, not only the tabs.
    recentAll: () => recent.slice(),
    // newItems are the New menu's rows as the + menu draws them ({label, sub, title, action | submenu,
    // disabled: why it is off}), 'sep' between groups: ⌘J offers them when there is no workspace yet.
    newItems: () => { reload(); return newMenuItems(document.body); },
    // current is the path of the workspace below the dashboard (a ticket's space's while it shows a
    // group of its stack), null without one.
    current: () => current,
    // NAVS are the ways to navigate the workspaces; nav is the one picked, setNav picks another.
    NAVS: [...NAVS],
    nav: () => nav,
    setNav: mode => setNav(mode),
    // BYS are what the workspaces may be grouped by; groupBy is the one picked, 'groups' or 'epic',
    // setGroupBy picks another, which cb:ws-groupby tells.
    BYS: [...BYS],
    groupBy: () => groupBy,
    setGroupBy: v => setGroupBy(v),
    // scope is the tab the Tree and the Grid show (overviewutil.SCOPES: 'work', 'reviews' or 'all');
    // setScope picks another, which cb:ws-scope tells.
    scope: () => scope,
    setScope: v => setScope(v),
    // epicOrder is the order the user put the epics in (section ids, overviewutil.epicSections' rank);
    // moveEpic puts epic section id at index among shown (the epic sections' ids as they show), which
    // cb:ws-epics tells.
    epicOrder: () => [...epicOrder],
    moveEpic(id, index, shown) {
      epicOrder = overviewutil.rankAfterMove(epicOrder, shown, id, index);
      store.set('ws.epicOrder', epicOrder);
      emit('ws-epics', { order: [...epicOrder] });
    },
    // navigator shows the way to every workspace, as Ctrl+Alt+W does.
    navigator: () => navigator(),
    // addMenu shows the + menu below anchor: open a workspace, start a ticket session or a terminal.
    addMenu: anchor => { reload(); openAddMenu(anchor); },
    // stackState tells a space's stack: {groups, name} (how many groups, and the one its tab shows, ''
    // for the ticket's own space), null for a workspace without one. stackMenu shows its menu below
    // anchor.
    stackState(path) {
      const n = groupsOf(path).length, t = tab(path);
      if (!n) return null;
      return { groups: n, name: t && t.spid ? stackutil.stackName(groupInfo(path, t.stack)) : '' };
    },
    stackMenu: (path, anchor) => { if (isOpen(path)) openStackMenu(path, anchor); },
    // isOpen is whether a workspace has a tab (a stack menu needs one)
    isOpen,
    // changed is how many files a workspace's Changes list last held, null before it loaded.
    changed: path => (counts.has(path) ? counts.get(path) : null),
    // dashData is the dashboard's last data (cb:dashboard), null before the first.
    dashData: () => dash,
    // groups are the workspace groups (wsgrouputil): list() copies them; the rest change them,
    // which cb:ws-groups tells. edit asks a name and colour, of a new group for paths (id null) or
    // of group id, and resolves to its id, null when cancelled.
    groups: {
      list: () => groups.map(g => ({ ...g, paths: [...g.paths] })),
      edit: (id, paths = []) => editGroup(id || null, Array.isArray(paths) ? paths : []),
      assign: (id, paths, before = null) => saveGroups(G.assign(groups, id, paths, before)),
      unassign: paths => saveGroups(G.unassign(groups, paths)),
      remove: id => saveGroups(G.remove(groups, id)),
      // restore puts back the groups list() gave: a Delete Group taken back
      restore: list => saveGroups((Array.isArray(list) ? list : []).map(g => ({ ...g, paths: [...g.paths] }))),
      move: (id, index) => saveGroups(G.move(groups, id, index)),
      setCollapsed: (id, on) => saveGroups(G.setCollapsed(groups, id, on)),
      // create makes a group of paths without asking ({name, color}), answering its id; rename,
      // setShort (the rail's label) and setPinned (never folds in the rail) change one
      create(spec = {}, paths = []) { const r = G.create(groups, spec, paths); saveGroups(r.groups); return r.id; },
      rename: (id, name) => saveGroups(G.rename(groups, id, name)),
      setShort: (id, short) => saveGroups(G.setShort(groups, id, short)),
      setPinned: (id, on) => saveGroups(G.setPinned(groups, id, on)),
      // menuItems are the Add to group ▸ / Remove from group items for paths (a menu's anchor).
      menuItems: (paths, anchor) => groupItems(paths, anchor),
      // colourMenu shows the colours for group id below anchor.
      colourMenu: (id, anchor) => colourMenu(id, anchor),
      // openAll gives each workspace of group id a tab, showing the first.
      openAll(id) {
        const g = G.byId(groups, id);
        const ps = g ? g.paths.filter(p => isOpen(p) || S.projects.some(x => x.path === p)) : [];
        ps.forEach((p, i) => CB.ws.open(p, { activate: i === 0 }));
      },
      // closeTabs closes the tabs of group id's workspaces; their sessions keep running.
      closeTabs(id) {
        const g = G.byId(groups, id);
        if (g) closeTabs(open.map(t => t.path).filter(p => g.paths.includes(p)), null);
      },
    },
    // isTask reports whether a workspace is a task space, its root holding TASK.md: its tab has the
    // task mark, and the first time it shows the right panel opens on its agent (app.js).
    isTask: path => taskSpaces.has(path),
    // taskTitle is the title of a task space's task (TASK.md's first heading), '' for none
    taskTitle: path => taskSpaces.get(path) || '',
    // markTask makes a workspace a task space before GET /api/taskspaces lists it, for one just made
    // (taskwork.js), with the title of its task.
    markTask(path, title = '') {
      if (typeof path !== 'string' || !path.startsWith('/')) return;
      taskMarks.set(path, String(title));
      taskSpaces.set(path, String(title));
      render();
    },
    // isAsk reports whether a workspace is an ask space, a PR, review or main workspace (askspace.js): its
    // tab has the ask mark, and the first time it shows the right panel opens on its agent (app.js).
    isAsk: path => askSpaces.has(path),
    // askSpace is an ask space's mark as GET /api/askspaces lists it ({kind, url, title, base,
    // trees…}, a review space's {kind: 'review', key, prs…}), null for another workspace.
    askSpace: path => askSpaces.get(path) || null,
    // askKnown reports whether the server told which workspaces are ask spaces yet (GET /api/askspaces
    // answered, or has no such route): until then askSpace's null may be a mark still to come.
    askKnown: () => askKnown,
    // markAsk makes a workspace an ask space before GET /api/askspaces lists it, for one just opened
    // (askspace.js), with its mark.
    markAsk(path, mark = {}) {
      if (typeof path !== 'string' || !path.startsWith('/')) return;
      const m = mark && typeof mark === 'object' ? { ...mark, path } : { path };
      askMarks.set(path, m);
      askSpaces.set(path, m);
      render();
      emit('askspaces');
    },
  };

  // ---- the shell's New and item menus (FS03)

  const outsideSessions = () => (dash && Array.isArray(dash.sessions) ? dash.sessions : []).filter(x => x && !x.ticket && (typeof dashutil.createOffer !== 'function' || dashutil.createOffer(x)));

  // newItem is a New menu row: its icon and label, a few words of what it makes under it, a key;
  // disabled names why it is off, in those words' place.
  function newItem(label, sub, { key = '', title = '', run = null, disabled = '', submenu = null, icon = '' } = {}) {
    if (submenu) return { label, sub, icon, submenu, title };
    if (disabled) return { label, sub, icon, title: disabled, disabled };
    return { label, sub, icon, key, title, run, action: () => { run(); } };
  }

  function newMenuItems(anchor) {
    const sessions = outsideSessions();
    const lc = x => x.toLowerCase();
    const projects = S.projects.filter(p => !isOpen(p.path) && !(p.stack && isOpen(p.stack.parent))).sort((a, b) => (lc(a.name) < lc(b.name) ? -1 : lc(a.name) > lc(b.name) ? 1 : 0));
    // the workspaces closed from the rail (⌘J's Hidden) come first: opening one lists it in the rail again (Z4-03)
    const closed = (CB.inventory ? CB.inventory.all() : []).filter(i => i.hidden && !i.archived).sort((a, b) => (lc(a.key || a.name) < lc(b.key || b.name) ? -1 : 1));
    const openable = [...closed.map(i => ({ label: i.key || i.name, hint: 'closed', title: tilde(i.path), run: () => CB.inventory.activate(i.path) })),
      ...projects.filter(p => !closed.some(i => i.path === p.path)).map(p => ({ label: p.name, hint: tilde(p.path), run: () => CB.ws.open(p.path) }))];
    const spec = {
      ticket: { title: 'Its workspace and ticket session', run: () => callOut('dash', 'newTicketSession', '', { mode: 'jira' }) },
      noticket: { run: () => callOut('dash', 'newTicketSession', '', { mode: 'local' }) },
      scratch: { title: 'A task space with its agent', run: () => callOut('taskWork', 'scratch') },
      ask: { submenu: [
        { label: 'On main…', title: 'The latest main of the repos you pick, beside an agent that answers how the code works', run: () => callAsk('openMain') },
        { label: 'On a PR…', title: 'A pull request at its head, beside an agent that answers questions about it', run: () => callAsk('openPR') },
      ] },
      review: { title: 'A review workspace for the PRs', run: () => (CB.reviewBoard && CB.reviewBoard.addPRs ? CB.reviewBoard.addPRs() : callAsk('openReview')) },
      bring: { submenu: sessions.map(x => ({ label: (x.transcript && x.transcript.title) || x.id, hint: x.state || '', run: () => { const items = CB.dash && CB.dash.cardMenu ? CB.dash.cardMenu('s:' + x.id) : []; if (items.length) showMenu(anchor, items); } })) },
      workspace: { title: 'A project without a tab, or a workspace closed from the rail', submenu: openable.length ? openable : [{ label: 'Every workspace is open', disabled: true }] },
      terminal: { title: 'A shell in the current workspace', run: () => callOut('term', 'newSession', 'shell') },
      folder: { run: () => { if (typeof addProjectDialog === 'function') addProjectDialog(); } },
    };
    return wbutil.newMenuItems({ outside: sessions.length }).map(it => {
      if (it === 'sep') return 'sep';
      const x = spec[it.id];
      if (!it.sub) return { label: it.label, icon: it.icon, ...x };
      return newItem(it.label, it.off || it.sub, { key: it.off ? '' : it.key || '', title: x.title || '', run: x.run, submenu: it.off ? null : x.submenu || null, disabled: it.off, icon: it.icon });
    });
  }

  function itemMenuExtras(x) {
    const path = typeof x === 'string' ? x : x && x.path;
    if (!path) return [];
    const g = G.groupOf(groups, path), out = [];
    if (g) {
      out.push({ label: `Rename “${g.name}”…`, title: 'The group\'s name and colour', run: () => { editGroup(g.id); } });
      out.push({ label: g.pinned ? 'Unpin the group' : 'Pin the group', title: 'A pinned group never folds in the rail', run: () => saveGroups(G.setPinned(groups, g.id, !g.pinned)) });
    }
    if (nav === 'tabs' && isOpen(path)) {
      const paths = open.map(t => t.path), others = paths.filter(p => p !== path), right = paths.slice(paths.indexOf(path) + 1);
      out.push(others.length ? { label: 'Close other tabs', title: 'Their sessions keep running', run: () => closeTabs(others, path) } : { label: 'Close other tabs', desc: 'No other tab open', disabled: 'No other tab open' });
      out.push(right.length ? { label: 'Close tabs to the right', title: 'Their sessions keep running', run: () => closeTabs(right, path) } : { label: 'Close tabs to the right', desc: 'No tab to its right', disabled: 'No tab to its right' });
    }
    return out;
  }

  if (CB.shell && CB.shell.menus) {
    CB.shell.menus.set('new', (item, anchor) => { reload(); return newMenuItems(anchor || document.body); });
    CB.shell.menus.extend('item', itemMenuExtras);
  }

  CB.chords.push({
    match: e => e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey && e.code === 'KeyN' && !document.querySelector('.modal'),
    run: () => callOut('dash', 'newTicketSession', '', { mode: 'jira' }),
  });
  CB.help.push(['Ctrl+Alt+N', 'New ticket workspace: from a Jira ticket']);

  CB.nav = {
    // choices are the ways to navigate the workspaces for Settings' cards: {id, label, sketch}
    choices: () => NAV_CHOICES.map(c => ({ ...c })),
    current: () => nav,
    set: mode => setNav(mode),
  };

  reconcile();
  applyNav();
})();
