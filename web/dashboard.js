'use strict';
// dashboard.js: the Dashboard (#dash), its three views under one header: Today, the host today.js
// fills (#dashToday); the Board, a section per epic assigned to you and one for the other cards and
// the sessions of no ticket, over a column per ticket status, whose header chips filter it to the
// cards with sessions waiting for you, at your turn or working, and whose search box to the cards that
// match what is typed, searching Jira when none does; and with a dev env the Queue, the host queue.js
// fills (#dashQueue) with who holds the dev env's lock and who waits for it. With GitHub the Board has
// two modes, Implementation (the board above) and Review, the host reviewboard.js fills
// (#dashReviewBoard) with the PRs you review in lanes, filtered and searched in its own bar, which a
// segmented control leading the header switches, its Review counting the PRs that ask your review. With the Refresh, Clean Up, back to the to-do lane, Track on board, Assign to me
// and New Ticket Session flows, and Ask a question at the header's end (A), which opens askspace.js's
// dialog. It owns the only /api/dashboard poller and emits cb:dashboard, and cb:dash-view as the view
// or the Board's mode changes; CB.dash is the API. What the user's profile names (wbprofile) it reads as it draws, never as it loads. The Board's
// header has Clean up beside Refresh, which cleans up every finished ticket that keeps a workspace.

(() => {
  const POLL_VISIBLE = 2500, POLL_HIDDEN = 15000; // ms; the slow pace also follows a failed poll
  const DONE_DAYS = 14;        // the Done lane shows tickets completed this recently, unless Show older
  const OLDER_DAYS = 3650;     // the window Show older asks the server for
  const MOVE_WAIT = 15000;     // once the server answered, a moved card stops waiting for the ledger to agree after this long
  const FLASH = 6000;          // how long the cards a refresh moved, or a start or a reveal brought, stay lit
  const CARD_SESSIONS = 8;     // sessions a ticket card's session mark lists
  const SEARCH_WAIT = 400;     // ms a search no card matches waits for the typing to stop before Jira is searched
  const TODAY = 'today', BOARD = 'board', QUEUE = 'queue'; // the Dashboard's views (dashutil.dashViews)
  const VIEW_KEYS = { t: TODAY, b: BOARD, q: QUEUE }; // the keys that show them
  const REVIEW_KEY = 'r';      // shows the Board in Review mode, with GitHub on
  const ASK_KEY = 'a';         // opens Ask a Question, on any view
  const ICON_REFRESH = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_MORE = '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="3.5" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.5" cy="8" r="1.2" fill="currentColor"/></svg>';
  const ICON_FOLD = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M9.5 4L5.5 8l4 4M13 4v8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_LOCK = '<svg viewBox="0 0 16 16" width="10" height="10"><rect x="3.5" y="7" width="9" height="7" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
  const ICON_WARN = '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 2l6.5 11.5h-13z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M8 6.5v3.2M8 11.4v.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const ICON_X = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const ICON_CHEVRON = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_PLUS = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const ICON_SEARCH = '<svg viewBox="0 0 16 16" width="13" height="13"><circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.3 10.3l3.2 3.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  // the marks in a card's footer: its PRs and their checks, its flags, its sessions, an assignee
  const markSVG = (body, size = 14) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ICON_PR = markSVG('<circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="12.5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 10.9V6.5a2 2 0 00-2-2H7.3M8.8 3L7.3 4.5 8.8 6"/>');
  const ICON_CHECK = markSVG('<path d="M3.5 8.5l3 3 6-7" stroke-width="1.8"/>', 12);
  const ICON_CROSS = markSVG('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke-width="1.8"/>', 12);
  const ICON_BLOCKED = markSVG('<path d="M5.5 1.8h5l3.7 3.7v5l-3.7 3.7h-5l-3.7-3.7v-5z"/><path d="M5.2 8h5.6" stroke-width="1.6"/>');
  const ICON_PAUSE = markSVG('<circle cx="8" cy="8" r="6"/><path d="M6.6 5.8v4.4M9.4 5.8v4.4"/>');
  const ICON_CIRED = markSVG('<circle cx="8" cy="8" r="6"/><path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2"/>');
  const ICON_CLOCK = markSVG('<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.6"/>');
  const ICON_SANDBOX = markSVG('<path d="M8 1.8l5.4 3v6.4L8 14.2l-5.4-3V4.8z"/><path d="M2.6 4.8L8 7.8l5.4-3M8 7.8v6.4"/>');
  const ICON_DEVENV = markSVG('<rect x="2.5" y="2.5" width="11" height="4.6" rx="1"/><rect x="2.5" y="8.9" width="11" height="4.6" rx="1"/><path d="M5 4.8h.01M5 11.2h.01" stroke-width="2"/>');
  const ICON_BROOM = markSVG('<path d="M13.2 2.3L8.9 7.6"/><path d="M5.6 6.6l4.6 3.3-1.6 3.8c-2 .2-4.4-1.1-6.1-3.2z"/><path d="M5 12.2l1.4-1.6M7.2 13.4l.9-1.9"/>');
  const ICON_PROMPT = markSVG('<path d="M4.5 5.3L7.2 8l-2.7 2.7M8.8 10.7h3" stroke-width="1.6"/>', 12);
  const ICON_PERSON = markSVG('<circle cx="8" cy="5.8" r="2.4"/><path d="M3.6 13.2c.6-2.3 2.3-3.5 4.4-3.5s3.8 1.2 4.4 3.5"/>', 12);
  // the walkthrough's, as the right strip draws it: a route between two stops
  const ICON_WALK = markSVG('<circle cx="3.5" cy="12.5" r="1.8"/><circle cx="12.5" cy="3.5" r="1.8"/><path d="M5.2 12.5h4.3a2.5 2.5 0 000-5h-3a2.5 2.5 0 010-5h4.3"/>');
  // the tabs' icons: a sun for Today, columns for the Board, a line of waiters for the Queue
  const ICON_SUN = markSVG('<circle cx="8" cy="8" r="2.9"/><path d="M8 1.6v1.7M8 12.7v1.7M1.6 8h1.7M12.7 8h1.7M3.5 3.5l1.2 1.2M11.3 11.3l1.2 1.2M3.5 12.5l1.2-1.2M11.3 4.7l1.2-1.2"/>', 15);
  const ICON_COLUMNS = markSVG('<rect x="2" y="2.5" width="12" height="11" rx="1.6"/><path d="M6 2.5v11M10 2.5v11"/>', 15);
  const ICON_QUEUE = markSVG('<rect x="2" y="2.5" width="12" height="3.2" rx="1"/><path d="M2.8 9h10.4M2.8 12.6h10.4"/>', 15);
  // Ask a question's: a speech bubble holding a question mark
  const ICON_ASK = markSVG('<path d="M2.5 3h11v7.5H8l-3 2.5v-2.5H2.5z"/><path d="M6.6 5.5a1.45 1.45 0 112.1 1.3c-.45.24-.7.55-.7 1.05v.2"/><path d="M8 9.35v.01" stroke-width="1.6"/>', 14);
  const P = wbprofile;
  const { TICKET_STATUSES, TODO, briefPath } = dashutil;
  const MERGED = 'merged'; // the merged lane's status
  // The Board's modes: the implementation board of your tickets, and the review board of the PRs you
  // review (reviewboard.js), which needs GitHub.
  const IMPLEMENTATION = 'implementation', REVIEW_MODE = 'review';
  const BOARD_TIPS = {
    [IMPLEMENTATION]: 'Board: your tickets and sessions by status (B)',
    [REVIEW_MODE]: 'Board, Review mode: the pull requests you review, by where they stand (B)',
  };
  const tool = () => P.get().tool;
  // envName is the dev env's name, which every word of its lock says; '' without one.
  const envName = () => (P.get().devEnv || {}).name || '';
  const andList = xs => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs.join(''));

  // refreshTip says what Refresh does, by what is on: the Jira issues of the to-do lane, PR state, CI
  // and Jira status (the ticket tool's board --refresh), recording the PRs GitHub has for branches;
  // then the issues of the merged tickets on to the merged status in Jira, and the close-out of those
  // Done in Jira. Without a ticket tool a refresh only fetches the to-do lane's issues.
  function refreshTip() {
    const jiraOn = P.feature('jira'), gh = P.feature('github'), merged = jiraOn && dashutil.jiraWorkflow().mergedStatus;
    if (!tool()) return jiraOn ? `Pull the Jira issues of ${P.laneName(TODO)}` : 'Read the board again';
    const reads = [...(gh ? ['PR state', 'CI'] : []), ...(jiraOn ? ['Jira status'] : [])];
    return (jiraOn ? `Pull the Jira issues of ${P.laneName(TODO)}, then ` : 'Pull ') + andList(reads.length ? reads : ['the ledger']) +
      (tool() ? ` (${tool()} board --refresh)` : '') + (gh && tool() ? ', recording PRs found on GitHub for branches first' : '') +
      (merged ? `; then move the issues of the merged tickets on to ${merged} in Jira` : '') +
      (jiraOn && tool() ? `${merged ? ', and' : '; then'} close out the merged tickets Done in Jira: kill their idle terminals, clean them up (${tool()} clean) and mark them done` : '');
  }
  const h = v => esc(String(v ?? ''));
  const isURL = u => /^https?:\/\//i.test(u || '');
  const list = v => (Array.isArray(v) ? v : []);
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const firstText = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  const when = t => { const d = new Date(t); return Number.isNaN(+d) ? String(t || '') : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
  const sid = s => s.id || (s.tmux && s.tmux.session) || s.name || String(s.pid || '');

  const el = $('#dash');
  let data = null, error = '', timer = 0, seq = 0, shownSig = '', pointerDown = false, stale = false;
  const collapsed = new Set(list(store.get('board.collapsed', ['parked'])));
  let showOlder = store.get('board.showOlder', false) === true;
  let showDismissed = store.get('board.showDismissed', false) === true; // Done lists the sessions dismissed off the board
  let dismissed = store.get('board.dismissed', '');
  let secFolds = dashutil.foldsOf(store.get('board.collapsedEpics', [])); // the sections collapsed (dashutil.foldKey)
  const moves = new Map();   // key → {status, until}: a move on its way, shown before the ledger has it; until is Infinity while its request is
  const parking = new Map(); // session id → state: a session's mark on its way to the server, shown before it answers
  const flashes = new Map(); // card id → until
  const watch = { known: false, running: false, mine: false, posting: false, finished: '' }; // the refresh job
  let cleaning = null;       // the Board's Clean up this page runs: {done, total} of its tickets, null while none runs
  let menu = null;           // {id, rect, first} of the card menu last opened
  const scrolls = { [TODAY]: null, [BOARD]: null, [QUEUE]: null }; // each view's scroll positions, kept while it is hidden
  let lanes = [];            // the lanes last drawn
  let sections = [];         // the sections last drawn, unfiltered
  const lastView = store.get('board.view', null);
  const OLD_REVIEWS = 'reviews'; // the view the Review mode replaced, which a store may still name: the Board in Review mode
  let view = lastView && [TODAY, BOARD, QUEUE].includes(lastView.view) ? lastView.view : BOARD; // the view shown, which a show picks anew (morning)
  let boardMode = store.get('board.mode', IMPLEMENTATION) === REVIEW_MODE || (lastView && lastView.view === OLD_REVIEWS) ? REVIEW_MODE : IMPLEMENTATION; // the Board's mode picked, kept per browser
  const filters = new Set(); // the states the Board shows the cards of (its pressed chips), in memory only
  let query = '';            // what the Board's search box holds, in memory only as the filters are
  let stage = '';            // the stage of the Jira board the Board shows the cards of (its pressed stage chip), in memory only
  let jira = null;           // the search of Jira for a query no card matches: {q, busy, sent, issues, error, retry}
  let jiraTimer = 0, jiraSeq = 0;
  const assigning = new Set(); // the keys whose Assign to me is on its way
  const takingOver = new Set(); // the keys whose Assign to me asks whether to take the issue over
  const following = new Set(); // the keys whose Move Jira to the merged status is on its way
  const archiving = new Set(); // the keys whose Archive is asked or on its way
  const askingMove = new Map(); // key → {status, until}: a move Jira refused, asked whether to make anyway
  let badgeN = 0, badgeTip = ''; // Today's badge: how many things need you, and what, as today.js tells it
  let reviewN = 0, reviewTip = ''; // the Review mode's: the PRs asking your review, as reviewboard.js tells it
  let announced = null;      // the Today host cb:dash-view told of last
  let switching = false;     // a switch of views is drawing, and tells cb:dash-view itself
  let tabsEl, modeEl, searchEl, searchIn, liveEl, headEl, bannerEl, msgEl, secsEl, todayEl, queueEl, rbEl; // headEl: the header's patched part, beside the tabs and the search box

  // ---- polling

  // poll loads /api/dashboard now and then every 2.5 s while the page is visible, every 15 s while it
  // is hidden, telling the other scripts with cb:dashboard. A newer poll supersedes a running one.
  async function poll() {
    clearTimeout(timer);
    const mine = ++seq;
    let next = document.hidden ? POLL_HIDDEN : POLL_VISIBLE;
    try {
      const d = await api('dashboard', showOlder ? { days: OLDER_DAYS } : {});
      if (mine !== seq) return;
      data = d;
      error = '';
      settleMoves();
      watchRefresh(d.refresh || null);
      CB.emit('dashboard', { data });
    } catch (err) {
      if (mine !== seq) return;
      // The server has no dashboard where it has no terminals: beyond loopback without allow_remote_terminals
      error = err.message === '404 page not found' ? 'the dashboard is off, as Workbench listens beyond loopback and allow_remote_terminals is off' : err.message;
      next = POLL_HIDDEN;
    }
    render();
    timer = setTimeout(poll, next);
  }

  const tickets = () => list(data && data.tickets);
  const ticket = key => tickets().find(t => t.key === key);
  const allSessions = () => [...list(data && data.sessions), ...tickets().flatMap(t => list(t.sessions))];
  const session = id => allSessions().find(s => sid(s) === id);

  // dirsFor lists where a session (of ticket t) may have run, to find its directory from its
  // transcript's folder: its workspace and the repos in it, the ticket workspaces and the projects.
  function dirsFor(s, t) {
    const sp = (t && t.space) || {};
    return [s.workspace, sp.path, ...list(sp.repos).map(r => sp.path + '/' + r), ...list(data && data.spaces).map(x => x && x.path),
      ...S.projects.map(p => p.path)].filter(Boolean);
  }
  const cwdOf = (s, t) => dashutil.sessionCwd(s, dirsFor(s, t || ticket(s.ticket)));

  // onItsWay says why a ticket takes no other move while one of it waits for the server, or for the
  // answer to whether to make it anyway (dashutil.moveOnItsWay), '' when it takes one.
  const onItsWay = key => dashutil.moveOnItsWay(key, moves.get(key) || askingMove.get(key));

  // settleMoves forgets the moves the ledger now agrees with, or that waited too long.
  function settleMoves() {
    const now = Date.now();
    for (const [key, m] of moves) {
      const t = ticket(key);
      if (!t || t.status === m.status || m.until < now) moves.delete(key);
    }
  }

  // watchRefresh follows the refresh job through the polls and reports a run that finished while
  // this page watched it, that this page started, or that ran in the background since the last poll.
  function watchRefresh(r) {
    const fin = (r && r.finishedAt) || '';
    if (!watch.known) {
      Object.assign(watch, { known: true, running: !!(r && r.running), finished: fin });
      return;
    }
    if (r && r.running) { watch.running = true; return; }
    if (fin && fin !== watch.finished && (watch.running || watch.mine || r.trigger === 'auto')) finished(r, watch.mine);
    Object.assign(watch, { running: false, mine: false, finished: fin || watch.finished });
  }

  // finished tells of a finished refresh with a toast, which a background refresh shows only when it
  // changed something (dashutil.refreshToasts) and which counts its warnings only while their banner
  // may show. It lights up the cards it moved, or whose issue it moved in Jira, forgets the details
  // fetched of every issue it changed in Jira, part of the way too, as a move to the merged lane
  // does, and closes the workspace tabs of the tickets it closed out, as Clean Up does,
  // but for the one on screen.
  function finished(r, mine) {
    if (dashutil.refreshToasts(r, mine)) toast(dashutil.refreshSummary(r, { warnings: !dashutil.bannerDismissed(r, dismissed) }), 6000);
    const until = Date.now() + FLASH, inJira = dashutil.jiraMoves(r);
    for (const c of [...list(r.changed), ...inJira.moved]) if (c && c.key) flashes.set('t:' + c.key, until);
    for (const x of inJira.changed) forgetIssue(x.key);
    const onScreen = el.classList.contains('hidden') && CB.ws ? CB.ws.active() : null, screenPath = onScreen ? (onScreen.stack ? onScreen.stack.parent : onScreen.path) : '';
    for (const key of list(r.closed)) {
      const path = wbutil.spacePath(key, data, S.projects);
      if (path && path !== screenPath) closeWorkspaceTab(path);
    }
    setTimeout(render, FLASH + 50);
  }

  const refreshing = () => watch.posting || !!(data && data.refresh && data.refresh.running);

  // ---- rendering

  const selecting = () => { const s = getSelection(); return !!s && !s.isCollapsed && el.contains(s.anchorNode) && !inDrawer(s.anchorNode) && !inPanel(s.anchorNode); };

  // signature sums up what the board shows, so that a poll that changed none of it draws nothing anew:
  // the data less when it was built and when each waiter for the dev env's lock last polled, every 3 s,
  // of which a waiter going stale is what shows (its alive and pos).
  function signature() {
    const { generatedAt, ...rest } = data || {};
    if (rest.devEnv) rest.devEnv = { ...rest.devEnv, queue: list(rest.devEnv.queue).map(({ seen, ...w }) => w) };
    const ui = [error, showOlder, showDismissed, dismissed, watch.posting, cleaning, [...secFolds].sort(), [...collapsed].sort(), [...moves].map(([k, m]) => k + '>' + m.status + (onItsWay(k) ? '…' : '')),
      [...parking], [...flashes.keys()].sort(), [...starting.keys()].sort(), [...tracking].sort(), [...startTitles], view, [...filters].sort(), stage, query, jira,
      [...assigning].sort(), [...following].sort(), mode()];
    return dashutil.hash(JSON.stringify(ui) + JSON.stringify(rest));
  }

  // render redraws what changed since the last draw, and else only moves the ages along. It waits
  // while a button is pressed or text is selected on the board, so a poll never swallows a click or
  // a selection.
  function render(force) {
    if (el.classList.contains('hidden')) return;
    if (pointerDown || selecting()) { stale = true; return; }
    stale = false;
    const now = Date.now();
    for (const [id, until] of flashes) if (until <= now) flashes.delete(id);
    const sig = signature();
    if (force || sig !== shownSig) { shownSig = sig; paint(); }
    updateTimes();
  }

  // tabsHTML are the tabs of the views, in the header's left: built once with the frame and never
  // patched, so a poll never replaces the tab that has the keyboard. Today's carries its badge, the
  // things that need you, and the Queue's, with a dev env, its own, the tickets waiting for its lock.
  const tabsHTML = () => '<div class="bd-tabs" role="tablist" aria-label="Dashboard views">' +
    `<button class="bd-tab" id="bdTabToday" role="tab" data-act="view" data-view="${TODAY}" aria-controls="dashToday" title="Today: what needs you, your list, your pull requests and your day (T)">` +
    `${ICON_SUN}<span class="bd-tab-label">Today</span><span class="bd-tab-badge hidden"></span></button>` +
    `<button class="bd-tab" id="bdTabBoard" role="tab" data-act="view" data-view="${BOARD}" aria-controls="dashBoard" title="Board: your tickets and sessions by status (B)">` +
    `${ICON_COLUMNS}<span class="bd-tab-label">Board</span></button>` +
    (dashutil.dashViews().includes(QUEUE) ? `<button class="bd-tab" id="bdTabQueue" role="tab" data-act="view" data-view="${QUEUE}" aria-controls="dashQueue" ` +
      `title="${h(`Queue: who holds the ${envName()} lock and who waits for it, in turn (Q)`)}">` +
      `${ICON_QUEUE}<span class="bd-tab-label">Queue</span><span class="bd-tab-badge bd-queue-badge hidden"></span></button>` : '') + '</div>';

  // mode is the Board's mode shown: Review only with GitHub on, which the review board reads.
  const mode = () => (boardMode === REVIEW_MODE && P.feature('github') ? REVIEW_MODE : IMPLEMENTATION);
  const reviewing = () => view === BOARD && mode() === REVIEW_MODE;

  // modeHTML is the Board's mode switch, Implementation | Review, leading its header: built once with
  // the frame and never patched, as the tabs are, shown on the Board with GitHub on (syncView). Review
  // carries its badge, the PRs asking your review. A crowded header shows its icons alone, the columns
  // of the board and a pull request.
  const modeHTML = () => '<span class="bd-mode hidden" role="group" aria-label="Board mode">' +
    `<button class="bd-mode-opt" data-act="board-mode" data-mode="${IMPLEMENTATION}" aria-pressed="false" aria-label="Implementation" title="Implementation: your tickets and sessions by status">` +
    `${ICON_COLUMNS}<span class="bd-mode-l">Implementation</span></button>` +
    `<button class="bd-mode-opt" data-act="board-mode" data-mode="${REVIEW_MODE}" aria-pressed="false" aria-label="Review" title="Review: the pull requests you review, in lanes by where your review stands (R)">` +
    `${ICON_PR}<span class="bd-mode-l">Review</span><span class="bd-tab-badge bd-review-badge hidden"></span></button></span>`;

  // searchHTML is the Board's search box, between the tabs and the chips: built once with the frame
  // and never patched, as the tabs are, so that a poll never takes the keyboard or the caret from it. /
  // goes to it (slashKey), and its ✕ shows while it holds something.
  const searchHTML = () => `<label class="bd-search" title="Search the tickets on the Board: a key, words of a title, a session's name or repo#N${P.feature('jira') ? '; Jira too when no card matches' : ''} (/)">` +
    `${ICON_SEARCH}<input class="bd-search-in" role="searchbox" spellcheck="false" autocomplete="off" enterkeyhint="search" placeholder="Search tickets" aria-label="Search the tickets on the Board">` +
    `<button class="bd-search-x hidden" data-act="search-clear" title="Clear the search (Esc)" aria-label="Clear the search">${ICON_X}</button></label>`;

  // Ask a question, at the header's end beside Refresh: built once with the frame and never patched,
  // as the tabs are, so that a poll never replaces it. A opens it too (askKey).
  const ASK_HTML = '<button class="tbtn bd-ask" data-act="ask" aria-keyshortcuts="A" title="Ask how code works, to learn it: an agent reads the code of the repos you pick ' +
    `and answers with links to it, changing nothing (A)">${ICON_ASK}<span class="bd-label">Ask a question</span></button>`;

  // skeleton builds the Dashboard's frame once: the header (the tabs, the search box, the live region
  // that tells a screen reader what the search and the filter show, then what polls patch, then Ask a
  // question), the banner, the message row, the Board's sections and the hosts of Today and the
  // Queue, the views not shown hidden; polls patch what is inside it, so each view keeps its scroll
  // position and unchanged cards their elements. It answers whether it built the frame.
  function skeleton() {
    if (secsEl && el.contains(secsEl)) return false;
    el.innerHTML = `<div class="board"><div class="bd-head">${tabsHTML()}${modeHTML()}${searchHTML()}<span class="bd-live" role="status"></span><div class="bd-headx"></div>${ASK_HTML}</div>` +
      '<div class="bd-banner hidden"></div><div class="bd-msg hidden"></div><div class="bd-secs" id="dashBoard" role="tabpanel" aria-labelledby="bdTabBoard"></div>' +
      '<div class="bd-rb hidden" id="dashReviewBoard" role="tabpanel" aria-labelledby="bdTabBoard" tabindex="-1"><div class="bd-today-wait">The review board loads here</div></div>' +
      '<div class="bd-today" id="dashToday" role="tabpanel" aria-labelledby="bdTabToday" tabindex="-1"><div class="bd-today-wait">Today loads here</div></div>' +
      '<div class="bd-queue" id="dashQueue" role="tabpanel" aria-labelledby="bdTabQueue" tabindex="-1"><div class="bd-today-wait">The queue loads here</div></div></div>';
    [tabsEl, modeEl, searchEl, liveEl, headEl, bannerEl, msgEl, secsEl, todayEl, queueEl, rbEl] =
      ['.bd-tabs', '.bd-mode', '.bd-search', '.bd-live', '.bd-headx', '.bd-banner', '.bd-msg', '.bd-secs', '.bd-today', '.bd-queue', '.bd-rb'].map(s => $(s, el));
    searchIn = $('.bd-search-in', searchEl);
    searchIn.addEventListener('input', () => setQuery(searchIn.value));
    searchIn.addEventListener('keydown', searchBoxKey);
    setQuery(query);
    // the width of what shows of the sections, which their heads take to stay at the board's left
    new ResizeObserver(([e]) => e.target.style.setProperty('--secs-w', e.contentRect.width + 'px')).observe(secsEl);
    syncView();
    return true;
  }

  // movesNow maps the keys of the tickets a move is taking somewhere to the status it takes them to.
  const movesNow = () => new Map([...moves].map(([k, m]) => [k, m.status]));

  // boardOn reports whether the server keeps the marks of the sessions the board parks or dismisses
  // (sessionBoard), which the session cards' Park, Dismiss and Restore need.
  const boardOn = () => !!data && !!data.sessionBoard && typeof data.sessionBoard === 'object';

  // marksNow is those marks by session id, with the ones on their way to the server in place, a mark
  // with no time yet, which no activity undoes; null where the server keeps none.
  function marksNow() {
    if (!boardOn()) return null;
    const marks = { ...data.sessionBoard };
    for (const [id, state] of parking) {
      if (state) marks[id] = { state };
      else delete marks[id];
    }
    return marks;
  }

  // sectionsOf sorts lanes into the Board's sections, the sessions of no ticket by their marks.
  const sectionsOf = ls => dashutil.epicSections(data, ls, { marks: marksNow(), showDismissed });

  // paint draws the header, the banner and the message row, the Queue tab's badge, and the Board's
  // sections while it shows: the cards a filter on shows (dashutil.filterSections). The hosts of Today
  // and the Queue are today.js's and queue.js's to draw.
  function paint() {
    const spot = focusSpot();
    skeleton();
    if (view === BOARD || !data) {
      lanes = data ? dashutil.boardLanes(data, { showOlder, doneDays: DONE_DAYS, moves: movesNow() }) : [];
      sections = data ? sectionsOf(lanes) : [];
    }
    syncQueueBadge();
    patch(headEl, head());
    const b = banner();
    bannerEl.classList.toggle('hidden', !b);
    patch(bannerEl, b);
    const msg = !data ? (error ? `<span class="err">Cannot load the board: ${h(error)}</span>` : '<span class="spin"></span>Loading…')
      : error ? `<span class="err">Cannot update the board: ${h(error)}</span>` : '';
    msgEl.classList.toggle('hidden', !msg);
    patch(msgEl, msg);
    if (view === BOARD && !reviewing()) patchSections(sections);
    const live = liveNote();
    if (liveEl.textContent !== live) liveEl.textContent = live;
    refocus(spot);
    if (!switching) announce();
  }

  // focusSpot records the board's focused control, so that a redraw replacing it (a card whose
  // content changed, or moved lanes, or a row of the issues Jira found) can hand the keyboard to its
  // successor: the card or the row it sits in and a selector for the control in it.
  function focusSpot() {
    const a = document.activeElement;
    if (!a || a === el || !el.contains(a)) return null;
    const c = a.closest('.bcard'), row = a.closest('.bj-row');
    const sel = ['act', 'id', 'name', 'key', 'lane', 'state', 'sid', 'sec'].filter(k => a.dataset[k]).map(k => `[data-${k}="${CSS.escape(a.dataset[k])}"]`).join('');
    return { node: a, card: c && c.dataset.id, row: row && row.dataset.key, sel: a === c ? '' : sel };
  }

  // refocus gives the keyboard back once a redraw replaced the focused control: to the same control
  // of the same card or row, else to that card, or to the first of what that row offers (Assign to me
  // done, the next), else to the board.
  function refocus(spot) {
    if (!spot || spot.node.isConnected || !lost()) return;
    const c = spot.card ? secsEl.querySelector(`.bcard[data-id="${CSS.escape(spot.card)}"]`) : null;
    const row = spot.row ? secsEl.querySelector(`.bj-row[data-key="${CSS.escape(spot.row)}"]`) : null;
    const same = spot.sel ? (c || row || el).querySelector(spot.sel) : null;
    focusBoard(focusable(same) ? same : c || (row && $('.bj-acts > *', row)));
  }

  // patch sets an element's content. When only times differ from what it shows, it updates them
  // in place, so ages moving along never replace elements under the pointer.
  function patch(node, html) {
    const { shape, times } = dashutil.splitTimes(html);
    if (node._shape !== shape) { node.innerHTML = html; node._shape = shape; return; }
    setTimes(node, times);
  }

  function setTimes(node, times) {
    const spans = node.querySelectorAll('[data-t]');
    times.forEach((t, i) => { if (spans[i] && spans[i].dataset.t !== t) spans[i].dataset.t = t; });
  }

  const tpl = document.createElement('template');
  const fromHTML = html => { tpl.innerHTML = html; return tpl.content.firstElementChild; };

  // patchList makes a container's children the items ({id, html}, each root carrying data-id) in
  // order, keeping the elements whose markup is unchanged.
  function patchList(box, items) {
    const old = new Map([...box.children].map(c => [c.dataset.id, c]));
    const seen = new Set();
    let prev = null;
    for (const { id, html } of items) {
      if (seen.has(id)) continue; // a session listed twice
      seen.add(id);
      let node = old.get(id);
      old.delete(id);
      const { shape, times } = dashutil.splitTimes(html);
      if (!node || node._shape !== shape) {
        const fresh = fromHTML(html);
        fresh._shape = shape;
        if (node) node.replaceWith(fresh);
        node = fresh;
      } else setTimes(node, times);
      const at = prev ? prev.nextElementSibling : box.firstElementChild;
      if (node !== at) box.insertBefore(node, at);
      prev = node;
    }
    for (const n of old.values()) n.remove();
  }

  const LANE_HTML = '<button class="lane-strip" data-act="fold"></button><div class="lane-head"></div><div class="lane-body"></div>';

  // fillLane fills a section's column of a lane, folded to a strip (fold) or not; older says whether it
  // holds Show older and Show dismissed, as the Done column of the section of no epic does. While a
  // filter or a search is on (l.filtering) a strip is a column with no card to show, which a click
  // cannot unfold. A strip is one button, its label (its mark, name and count) a part of it that stays
  // in view as the board scrolls, as the head does.
  function fillLane(sec, l, fold, older) {
    const mine = !l.filtering && collapsed.has(l.id);
    sec.classList.toggle('folded', fold);
    const strip = $('.lane-strip', sec);
    strip.dataset.lane = l.id;
    strip.disabled = !mine;
    strip.title = mine ? `Show ${l.name}` : `No cards in ${l.name}`;
    patch(strip, `<span class="ls-pin"><span class="lane-mark"></span><span class="ls-name">${h(l.name)}</span><span class="ls-count">${l.items.length}</span></span>`);
    patch($('.lane-head', sec), laneHead(l));
    patchList($('.lane-body', sec), fold ? [] : laneItems(l, older));
    markOpen(sec);
  }

  const addTodo = () => `Add a no-ticket item to ${P.laneName(TODO)}`;

  // laneHead is a column's head: its name and count, the done tickets and dismissed sessions it hides, in
  // the to-do lane whether its fetch failed and in the section of no epic's a + adding a no-ticket item
  // to it, and Collapse; a filter or a search on leaves out the + and Collapse, as it folds the columns
  // itself.
  function laneHead(l, count = l.items.length) {
    const older = l.id === 'done' && !showOlder && l.older
      ? `<span class="lane-note" title="Done tickets completed more than ${DONE_DAYS} days ago">+${l.older} older</span>` : '';
    const gone = l.id === 'done' && !showDismissed && l.dismissed
      ? `<span class="lane-note" title="Sessions of no ticket dismissed off the board">+${l.dismissed} dismissed</span>` : '';
    const add = l.id === TODO && l.none && !l.filtering && P.feature('ticketTool') ? `<button class="lane-add" data-act="add-todo" title="${h(addTodo())}" aria-label="${h(addTodo())}">${ICON_PLUS}</button>` : '';
    return `<span class="lane-mark"></span><span class="lane-name">${h(l.name)}</span><span class="lane-count">${count}</span>${older}${gone}${l.id === TODO ? todoMark() : ''}${add}` +
      `<span class="spacer"></span>${l.filtering ? '' : `<button class="lane-fold" data-act="fold" data-lane="${h(l.id)}" title="Collapse ${h(l.name)}">${ICON_FOLD}</button>`}`;
  }

  // cardOf is the card of an item of lane id, for patchList, and cardId its id: a session of no ticket
  // ({session, place}), a Jira issue of the to-do lane (jiraItem: the to-do lane's items that are no
  // ticket on the board) or a ticket.
  const jiraItem = (id, it) => id === TODO && !ticket(it.key);
  const cardId = (id, it) => (it.session ? 's:' + sid(it.session) : jiraItem(id, it) ? 'j:' + it.key : 't:' + it.key);
  const cardOf = (id, it) => ({ id: cardId(id, it), html: it.session ? sessionCard(it.session, it.place) : jiraItem(id, it) ? todoCard(it) : ticketCard(it, id) });

  // laneItems are a column's cards, or what it says without any; older adds Show older, and where the
  // server keeps the marks of sessions Show dismissed, while there are sessions dismissed or they show.
  function laneItems(l, older = l.id === 'done') {
    const items = l.items.map(it => cardOf(l.id, it));
    if (!items.length) items.push({ id: '~empty', html: `<div class="lane-empty" data-id="~empty">${emptyText(l)}</div>` });
    if (older) items.push({ id: '~older', html: olderButton('lane-older') });
    if (older && boardOn() && (l.dismissed || showDismissed)) items.push({ id: '~dismissed', html: dismissedButton(l.dismissed) });
    return items;
  }

  const olderButton = cls => (showOlder ? `<button class="${cls}" data-id="~older" data-act="older" title="Hide the tickets completed more than ${DONE_DAYS} days ago">Only the last ${DONE_DAYS} days</button>`
    : `<button class="${cls}" data-id="~older" data-act="older" title="Show the tickets completed more than ${DONE_DAYS} days ago">Show older</button>`);

  // dismissedButton shows the n sessions dismissed off the board in Done, to restore them, or hides them.
  const dismissedButton = n => (showDismissed
    ? '<button class="lane-older" data-id="~dismissed" data-act="show-dismissed" title="Hide the sessions dismissed off the board">Hide dismissed</button>'
    : `<button class="lane-older" data-id="~dismissed" data-act="show-dismissed" title="List the sessions dismissed off the board here, to restore them">Show ${n} dismissed</button>`);

  // ---- the sections: one per epic assigned to you, the section of no epic last (dashutil.epicSections),
  // which holds the sessions of no ticket in its Implementing, or its Parked or Done by their marks
  // (dashutil.sessionPlace). Each is its head, which stays in view,
  // over the columns every section shares (dashutil.boardColumns), 256px at least, those no section
  // has a card in narrow strips, so that a column sits at the same place in each. The board scrolls
  // down through the sections and sideways through the columns of all of them at once, the heads
  // staying at its left.

  const foldKey = dashutil.foldKey;
  const secFolded = s => secFolds.has(foldKey(s.key));

  // patchParts makes the children of box the parts ({id, make, fill}), in order, keeping the elements
  // make made (each carrying data-id) and filling them again.
  function patchParts(box, parts) {
    const old = new Map([...box.children].map(c => [c.dataset.id, c]));
    let prev = null;
    for (const p of parts) {
      let node = old.get(p.id);
      old.delete(p.id);
      if (!node) node = p.make();
      const at = prev ? prev.nextElementSibling : box.firstElementChild;
      if (node !== at) box.insertBefore(node, at);
      prev = node;
      p.fill(node);
    }
    for (const n of old.values()) n.remove();
  }

  const elOf = (tag, cls, attrs) => { const n = document.createElement(tag); n.className = cls; Object.assign(n.dataset, attrs); return n; };

  // narrowed reports whether the Board shows some of its cards only: a chip is pressed, a stage chip
  // too, or a search typed.
  const narrowed = () => filters.size > 0 || !!stage || !!query.trim();

  // unstaged is the sections as the chips and the search show them (dashutil.filterSections and
  // searchSections), whatever the stage: what the stage chips count.
  const unstaged = ss => dashutil.searchSections(dashutil.filterSections(ss, filters), query);

  // narrow is the sections as the chips, the stage chip pressed and the search show them: the cards
  // that pass them all.
  const narrow = ss => dashutil.stageSections(unstaged(ss), stage);

  // patchSections draws the sections, those the chips and the search show (narrow) over the columns
  // they have cards in, and says so when they show none.
  function patchSections(ss) {
    const filtering = narrowed(), shown = narrow(ss);
    const cols = dashutil.boardColumns(shown, lanes, { collapsed, filtering });
    const parts = shown.map(s => ({ id: 'e:' + foldKey(s.key), make: () => sectionEl(s), fill: sec => fillSection(sec, s, cols) }));
    if (filtering && !shown.length) parts.push({ id: '~nomatch', make: () => elOf('div', 'bd-nomatch', { id: '~nomatch' }), fill: n => patch(n, noMatch()) });
    patchParts(secsEl, parts);
    markOpen(secsEl);
  }

  // noMatch is what a search or a filter that shows no card says (dashutil.noMatchText), with the
  // ways back to the cards, over Jira's issues for a search no card matches (jiraPart).
  function noMatch() {
    const ways = [query.trim() && '<button class="bd-link" data-act="search-clear" title="Show the cards the search hides (Esc in the box)">Clear search</button>',
      (filters.size || stage) && '<button class="bd-link" data-act="filter-clear" title="Show the cards the chips hide">Clear filter</button>'].filter(Boolean);
    return `<div class="bd-nm-line"><span>${h(dashutil.noMatchText(query, filters, stage))}</span><span class="bd-sep">·</span>${ways.join('<span class="bd-sep">·</span>')}</div>` +
      jiraPart();
  }

  const sectionEl = s => { const sec = elOf('section', 'ep-sec', { id: 'e:' + foldKey(s.key), sec: s.key }); sec.innerHTML = '<div class="ep-head"></div><div class="ep-cols"></div>'; return sec; };
  const columnEl = (lane, key) => { const n = elOf('div', 'lane ep-col', { id: lane, lane, sec: key }); n.innerHTML = LANE_HTML; return n; };

  // fillSection is a section: its head, and unless it is collapsed its columns (the board's, cols),
  // filled as lanes are. The Done column of the section of no epic holds Show older and Show
  // dismissed, and says how many tickets and sessions it hides. A filter or a search on shows every
  // section it leaves whole, collapsed or not.
  function fillSection(sec, s, cols) {
    const filtering = narrowed();
    const fold = !filtering && secFolded(s), none = !s.key, older = none && !filtering ? (lanes.find(l => l.id === 'done') || {}).older || 0 : 0;
    const dismissed = none && !filtering ? s.dismissed || 0 : 0;
    sec.classList.toggle('folded', fold);
    sec.classList.toggle('ep-none', none);
    patch($('.ep-head', sec), sectionHead(s, fold, filtering));
    const mine = fold ? [] : dashutil.sectionColumns(s, cols), box = $('.ep-cols', sec);
    box.style.gridTemplateColumns = mine.map(c => (c.folded ? 'var(--strip-w)' : 'minmax(var(--lane-min), 1fr)')).join(' ');
    patchParts(box, mine.map(c => ({ id: c.id, make: () => columnEl(c.id, s.key),
      fill: n => fillLane(n, { ...c, older, dismissed, none, filtering }, c.folded, none && c.id === 'done' && !filtering) })));
  }

  // sectionHead is a section's head: its collapse toggle (off while a filter or a search is on), then
  // the epic's key and summary, which show its drawer, its Jira status, how many of its children are
  // done, the section's cards and Open in Jira; the section of no epic says what the board knows of
  // the epics.
  function sectionHead(s, fold, filtering = false) {
    const toggle = filtering ? `<button class="ep-fold" disabled aria-expanded="true" title="A filter or a search shows every section whole">${ICON_CHEVRON}</button>`
      : `<button class="ep-fold" data-act="sec-fold" data-sec="${h(foldKey(s.key))}" aria-expanded="${!fold}" title="${fold ? 'Expand' : 'Collapse'} ${s.key ? h(s.key) : 'the cards of no epic'}">${ICON_CHEVRON}</button>`;
    const count = `<span class="ep-count" title="${s.count === 1 ? '1 card' : s.count + ' cards'}">${s.count}</span>`;
    if (!s.key) return `${toggle}<span class="ep-name">No epic</span>${count}${epicsNote()}`;
    const p = dashutil.epicProgress(s);
    const prog = p ? `<span class="ep-prog" title="${h(p.tip)}"><span class="ep-bar"><span style="width:${p.pct}%"></span></span>${h(p.text)}</span>`
      : `<span class="ep-prog ep-unread" title="Its children were not fetched: the board fetches those of 12 epics, the ones at work first">–</span>`;
    const warn = s.error ? `<span class="lane-warn" title="${h(`Cannot update its children: ${firstText(s.error)}${s.fetched ? '\nShowing those fetched ' + when(s.fetched) : ''}`)}">${ICON_WARN}</span>` : '';
    const status = s.status ? `<span class="ep-status" data-cat="${h(s.category)}" title="${h('Jira status: ' + s.status)}">${h(s.status)}</span>` : '';
    const jira = isURL(s.url) ? `<a class="ep-jira" href="${h(s.url)}" target="_blank" rel="noopener noreferrer" title="${h(s.url)}">Open in Jira${ICON_OPEN}</a>` : '';
    return `${toggle}${typeIcon('Epic', 'ep-type')}<button class="ep-title" data-act="details" data-key="${h(s.key)}" title="${h(`${s.key}${s.summary ? ': ' + s.summary : ''}\nIts details and children`)}">` +
      `<span class="ep-key">${h(s.key)}</span>${s.summary ? `<span class="ep-sum">${h(s.summary)}</span>` : ''}</button>${status}${prog}${count}${warn}${jira}`;
  }

  // epicsNote says, in the section of no epic, that the board has not read the epics yet; while Jira is
  // off it never reads them, and says nothing.
  const epicsNote = () => (data && P.feature('jira') && !Array.isArray(data.epics) ? '<span class="ep-note" title="The board reads the epics from Jira with your to-do issues">epics not read yet</span>' : '');

  // foldSection collapses or expands a section, by its fold key.
  function foldSection(key) {
    secFolds = new Set(dashutil.toggleFold(secFolds, key));
    store.set('board.collapsedEpics', [...secFolds]);
    render();
  }

  // ---- header and banner

  // head is the header beside the tabs: on the Board its filter chips, what a filter on shows and the
  // Jira issues the board does not track; then on every view the dev env's line, on the Board Clean up
  // (cleanupButton), then on every view when the board was refreshed, and Refresh.
  function head() {
    const running = refreshing(), board = view === BOARD && !reviewing();
    const last = dashutil.lastRefreshed(data);
    const every = data && data.refreshEvery > 0 ? `\nAlso runs on its own ${dashutil.everyText(data.refreshEvery)}` : '';
    const tip = refreshTip() + every + (running ? '\nRunning…' : last ? `\nLast refreshed ${when(last)}` : '\nNever refreshed');
    return (board ? boardChips() : '') + `${devEnvHead()}<span class="spacer"></span>` + (board ? cleanupButton() : '') +
      (last ? `<span class="bd-when">refreshed ${time(last, 'ago')}</span>` : '') +
      `<button class="tbtn bd-refresh" data-act="refresh"${running ? ' disabled' : ''} title="${h(tip)}" aria-label="${running ? 'Refreshing…' : 'Refresh'}">` +
      `${running ? '<span class="spin"></span><span class="bd-label">Refreshing…</span>' : ICON_REFRESH + '<span class="bd-label">Refresh</span>'}</button>`;
  }

  // boardChips are the Board's chips: a filter toggle per state, counting the cards pressing it shows
  // (dashutil.filterCounts), of those the search keeps while one is typed, then while a filter or a
  // search is on how many cards they show of all (shownText), with ✕, and the Jira issues in progress
  // the board does not track (untrackedChip). The sessions in each state, which a chip's tooltip adds
  // when they outnumber its cards, are the whole board's, so a search leaves them out.
  function boardChips() {
    const searching = !!query.trim(), n = dashutil.filterCounts(searching ? dashutil.searchSections(sections, query) : sections);
    const sessions = searching ? {} : dashutil.summaryCounts(data);
    return '<span class="bd-chips">' + dashutil.FILTER_STATES.map(st => filterChip(st, n[st], sessions[st])).join('') + '</span>' + stageChips() +
      (narrowed() ? `<span class="bd-filter" title="${h(dashutil.shownTip(query, filters, stage))}">${shownText()}` +
        `<button class="bd-filter-x" data-act="show-all" title="Show every card (Esc)" aria-label="Show every card">${ICON_X}</button></span>` : '') + untrackedChip();
  }

  // stageChips are the chips of the Jira board's stages (dashutil.stages), each counting the cards in
  // its lanes of those the other chips and the search show, pressed while it filters the Board to
  // them; at 0 one is off unless pressed. A narrow board shows their short names. None while the
  // workflow names fewer than two stages, or Jira is off.
  function stageChips() {
    const stages = dashutil.stages();
    if (!stages.length) return '';
    const n = dashutil.stageCounts(unstaged(sections));
    return '<span class="bd-chips bd-stages" role="group" aria-label="Stages">' + stages.map(st => {
      const on = stage === st.id, off = !n[st.id] && !on;
      return `<button class="bd-chip bd-stage${off ? ' zero' : ''}" data-act="stage" data-stage="${st.id}" aria-pressed="${on}"${off ? ' disabled' : ''} ` +
        `title="${h(dashutil.stageTip(st.id, n[st.id], on))}" aria-label="${n[st.id]} ${h(st.name)}">` +
        `<span class="bd-stage-n">${n[st.id]}</span><span class="bd-label">${h(st.name)}</span><span class="bd-short">${h(st.short)}</span></button>`;
    }).join('') + '</span>';
  }

  // shownText says how many cards the chips and the search show, of every card, the to-do lane's left out
  // while a chip is pressed, as the chips never show those.
  function shownText() {
    const count = ss => ss.reduce((sum, s) => sum + s.count, 0);
    return `${count(narrow(sections))} of ${filters.size ? dashutil.filterCounts(sections).total : count(sections)} cards`;
  }

  // liveNote is what the Board's live region tells as the search or the filter changes: how many cards
  // they show (shownText), else that none matches (dashutil.noMatchText) and what the search of Jira
  // came to; '' while neither is on, or on Today.
  function liveNote() {
    if (view !== BOARD || reviewing() || !data || !narrowed()) return '';
    if (narrow(sections).length) return shownText();
    const found = !jira ? '' : jira.busy ? 'Searching Jira…' : jira.error ? `Cannot search Jira: ${firstText(jira.error)}` : dashutil.jiraFound(jira.q, jira.issues.length);
    return [dashutil.noMatchText(query, filters, stage), found].filter(Boolean).join('. ');
  }

  // untrackedChip is the chip of the Jira issues assigned to you that Jira has in progress with no
  // ticket on the board (untracked of /api/dashboard, out of the to-do lane's fetch), which opens
  // their menu (untrackedMenu); '' while there are none. Its tooltip, which says when they were read
  // (untrackedTip), updateTimes keeps current; a narrow board shows "N in Jira".
  function untrackedChip() {
    const u = data && data.untracked, n = list(u && u.issues).length;
    if (!n || !P.feature('jira')) return '';
    return `<button class="bd-chip jira" data-act="untracked" data-menu data-read-at="${h(u.checked || '')}" aria-label="${h(dashutil.untrackedLabel(n))}">` +
      `<span>${n}<span class="bd-label"> in progress</span> in Jira<span class="bd-label">, untracked</span></span></button>`;
  }

  // untrackedTip is the Jira chip's tooltip as of now, for the list the to-do lane's fetch read at
  // checked.
  const untrackedTip = checked => { const td = data && data.todo; return dashutil.untrackedTip({ checked, failed: !!td && td.ok === false, error: (td && td.error) || '' }); };

  // filterChip is a state's chip: its dot and the cards a filter on it shows (cards; sessions counts
  // the sessions in that state), pressed while it filters the Board; at 0 it is off unless pressed.
  // A narrow board shows its dot and number only (dashboard.css).
  function filterChip(state, cards, sessions) {
    const on = filters.has(state), off = !cards && !on;
    return `<button class="bd-chip${off ? ' zero' : ''}" data-act="filter" data-state="${state}" aria-pressed="${on}"${off ? ' disabled' : ''} ` +
      `title="${h(dashutil.filterTip(state, { cards, sessions, pressed: on }))}" aria-label="${cards} ${dashutil.stateLabel(state)}">` +
      `<span class="cb-dot" data-state="${state}"></span><span>${cards}<span class="bd-label"> ${dashutil.stateLabel(state)}</span></span></button>`;
  }

  // The dev env's line tells which ticket runs on the dev env, who holds its lock (handed over while
  // the waiter it went to has not taken it up), how many wait for it and how many are parked; nothing
  // without a dev env. Its tooltip says the lock's reason, then the whole line, its times as clock
  // times, for a header too narrow for it, which cuts its end.
  function devEnvHead() {
    const s = data && data.devEnv, waiting = dashutil.queueCount(data), parked = dashutil.queueView(data).parked.length;
    if (!envName() || !s || (!s.deployed && !s.lock && !waiting && !parked)) return '';
    const parts = [], words = [];
    const d = s.deployed, l = s.lock, at = t => dashutil.clockAt(t);
    if (d) {
      const apps = list(d.apps).length ? ` (${d.apps.join(', ')})` : '';
      parts.push(`${h(envName())} runs <b>${h(d.ticket)}</b>${h(apps)} ${time(d.at, 'ago')}`);
      words.push(`${envName()} runs ${d.ticket}${apps}${at(d.at) ? ', deployed ' + at(d.at) : ''}`);
    }
    if (l) {
      const how = { expired: 'expired', pending: 'handed over, expires' }[dashutil.holdOf(l)] || 'expires';
      parts.push(`lock <b>${h(l.ticket)}</b> ${how} ${time(l.expires, 'ago')}`);
      words.push(`lock ${l.ticket} ${how}${at(l.expires) ? ' ' + at(l.expires) : ''}`);
    }
    for (const part of [waiting && `${waiting} waiting`, parked && `${parked} parked`].filter(Boolean)) { parts.push(part); words.push(part); }
    const tip = [l && l.reason ? 'Lock: ' + l.reason : '', ...words].filter(Boolean).join('\n');
    return `<span class="dash-devenv" title="${h(tip)}">${parts.join(' · ')}</span>`;
  }

  // banner reports the warnings or the error of the last refresh until it is dismissed; a background
  // refresh's come back only when they differ from those dismissed.
  function banner() {
    const r = data && data.refresh;
    if (!r || r.running || !r.finishedAt || dashutil.bannerDismissed(r, dismissed)) return '';
    const warns = list(r.warnings).filter(Boolean);
    if (!r.error && !warns.length) return '';
    const title = r.error ? 'Refresh failed' : `Refresh finished with ${warns.length === 1 ? 'a warning' : warns.length + ' warnings'}`;
    const lines = [...(r.error ? [r.error] : []), ...warns];
    return `<div class="bb ${r.error ? 'err' : 'warn'}">${ICON_WARN}<div class="bb-text"><div><b>${title}</b> ${time(r.finishedAt, 'ago')}</div>` +
      `<ul>${lines.map(w => `<li>${h(w)}</li>`).join('')}</ul></div><button class="icon-btn" data-act="dismiss" title="Dismiss">${ICON_X}</button></div>`;
  }

  // ---- cards: Jira's, the title first, then the parent pill, then a footer with the issue type, key
  // and age on the left and the marks on the right: the PRs, the review, the flags and the sessions

  // ticketCard draws a ticket in its lane, draggable once the ticket is in the ledger, but while a move
  // of it waits for the server (onItsWay). Its title shows its details; a status other than the lane's
  // follows its key (none for a ticket no ledger will hold, dashutil.untracked), and in the review
  // lane a draft badge in place of the pr-open status when no PR mark says so. A ticket not in the ledger yet takes the summary of the to-do issue started here
  // as its title. Its left edge has the colour of its most urgent live session.
  function ticketCard(t, lane) {
    const state = dashutil.bestDisplayState(dashutil.cardStates(t));
    const move = moves.get(t.key);
    const cls = ['bcard'];
    if (state) cls.push('st-' + state);
    if (move) cls.push('moving');
    if (flashes.has('t:' + t.key)) cls.push('flash');
    const title = t.title || (t.jira && t.jira.summary) || startTitles.get(t.key) || t.key;
    const status = dashutil.ticketStatus(t), prs = dashutil.prSummary(t), draft = lane === 'in-review' && t.status === 'pr-open';
    const note = draft ? (prs ? '' : DRAFT_CHIP) : !move && t.status !== lane && !dashutil.untracked(t) ? `<span class="bc-status" title="${h(statusTip(status))}">${h(status || 'no status')}</span>` : '';
    return `<article class="${cls.join(' ')}" data-id="t:${h(t.key)}" tabindex="0" draggable="${t.status && t.status !== 'starting' && !onItsWay(t.key) ? 'true' : 'false'}">${moreButton('t:' + t.key)}` +
      `<div class="bc-title" data-act="details" data-key="${h(t.key)}" title="${h(title)}">${h(title)}</div>${parentRow(t)}` +
      `<div class="bc-foot"><span class="bc-id">${kindIcon(t)}<span class="bc-key" title="${h(keyTip(t))}">${h(t.key)}</span>${move ? '<span class="spin"></span>' : ''}${note}` +
      `${time(t.lastActivity, 'rel', 'Last activity')}</span><span class="bc-marks">${prMark(prs, 't:' + t.key, t.refreshed)}${reviewMark(t)}${walkMark(t)}${devEnvChip(t)}${flagMarks(t, prs)}${sessionMark(t)}</span></div></article>`;
  }

  // parentRow is a card's parent pill, which shows that one's details: its epic, by the epic's tint,
  // or in the section of its epic, one assigned to you, a sub-task's story or task.
  function parentRow(item) {
    const e = dashutil.epicOf(item, epicKeySet());
    const p = dashutil.parentPill(item && item.parent, epicKeySet(), !!e && yourEpicSet().has(e.key));
    if (!p) return '';
    return `<button class="bc-pill${p.epic ? ' epic' : ''}" data-act="details" data-key="${h(p.key)}" title="${h(p.tip + '\nShow its details')}"${p.color ? ` style="--tint:${p.color}"` : ''}>` +
      `${p.color ? '<span class="bc-sq"></span>' : ''}<span class="dc-text">${h(p.text)}</span>${ICON_CHEVRON}</button>`;
  }

  let epicMemo = { data: null, keys: new Set(), mine: new Set() };
  const epicKeySet = () => { if (epicMemo.data !== data) epicMemo = { data, keys: dashutil.epicKeys(data), mine: dashutil.yourEpics(data) }; return epicMemo.keys; };
  const yourEpicSet = () => { epicKeySet(); return epicMemo.mine; };

  // statusTip explains a card's status: one only its sessions know of yet (the texts ui.status_*),
  // else the ledger's.
  const statusTip = status => ({ starting: P.text('ui.status_starting'), 'session exited': P.text('ui.status_exited') })[status] || 'Ledger status';

  const moreButton = id => `<button class="bc-more" data-act="more" data-id="${h(id)}" data-menu title="Actions">${ICON_MORE}</button>`;

  // ntChip marks a no-ticket item, whose brief stands in for a Jira issue.
  const ntChip = key => chip('No ticket', 'nt', `No Jira issue: its brief, ${briefPath(key)}, stands in for one`);

  // kindIcon is the icon of a card's issue type (dashutil.cardKind), which its tooltip names.
  function kindIcon(item) {
    const kind = dashutil.cardKind(item);
    const tip = kind === 'nt' ? `No ticket: its brief, ${briefPath(item.key)}, stands in for a Jira issue` : item.type || 'Issue type not read yet';
    return `<span class="bc-type" title="${h(tip)}">${ICON_TYPE[kind]}</span>`;
  }

  // keyTip is a ticket's key, with its status in Jira when the ledger last synced it.
  function keyTip(t) {
    const j = t.jira || {};
    return t.key + (j.status ? `\nJira: ${j.status}${j.checked ? ', checked ' + when(j.checked) : ''}` : '');
  }

  const CI_MARKS = { green: ICON_CHECK, red: ICON_CROSS, running: '<span class="bf-dot"></span>' };

  // prMark is a card's PR mark (p, dashutil.prSummary): coloured by its state, a check, a cross or a
  // dot for its checks, and how many PRs there are when more than one, which open a menu of them; a
  // single PR opens on GitHub. synced is when the ledger last synced their state and CI.
  function prMark(p, id, synced = '') {
    if (!p) return '';
    const tip = p.tip + (synced && (p.state || p.ci) ? '\nSynced ' + when(synced) : '');
    const inner = ICON_PR + (p.ci ? `<span class="bf-ci" data-ci="${h(p.ci)}">${CI_MARKS[p.ci]}</span>` : '') + (p.count > 1 ? `<span class="bf-n">${p.count}</span>` : '');
    if (p.count === 1) return `<a class="bf-pr" data-state="${h(p.state)}" href="${h(p.prs[0].url)}" target="_blank" rel="noopener" title="${h(tip + '\n' + p.prs[0].url)}">${inner}</a>`;
    return `<button class="bf-pr" data-state="${h(p.state)}" data-act="prs" data-id="${h(id)}" data-menu title="${h(tip)}">${inner}</button>`;
  }

  // reviewMark is the review of a ticket's workspace in short (dashutil.reviewChip), which opens it in
  // review mode while the ticket awaits review there.
  function reviewMark(t) {
    const c = dashutil.reviewChip(t.review), can = dashutil.canReview(t);
    if (!c && !can) return '';
    const text = h(c ? c.short : 'Review'), tone = h(c ? c.tone : 'info');
    if (!can) return `<span class="bf-rev" data-tone="${tone}" title="${h(c.tip)}">${text}</span>`;
    return `<button class="bf-rev go" data-tone="${tone}" data-act="review" data-path="${h(t.space.path)}" title="${h([c && c.tip, REVIEW_TIP].filter(Boolean).join('\n'))}">${text}</button>`;
  }

  const REVIEW_TIP = 'Review the changes in its workspace: comment on them, then send them back or approve';

  // walkMark is the note of an awaiting-review ticket's walkthrough of its changes (dashutil.walkNote):
  // the walkthrough's mark, green once it is ready, pulsing while it is written, its words (Walkthrough
  // ready, Writing walkthrough…) in its tooltip, as the flags have theirs: spelled out they would take
  // the footer a second line. It opens the workspace's Walkthrough tab, which shows the walkthrough or
  // the run writing it.
  function walkMark(t) {
    const n = dashutil.walkNote(t);
    if (!n) return '';
    return `<button class="bf-walk" data-state="${h(n.state)}" data-act="walkthrough" data-path="${h(t.space.path)}" title="${h(n.tip)}" ` +
      `aria-label="${h(n.text)}">${ICON_WALK}</button>`;
  }

  // devEnvChip is a ticket's lock chip (dashutil.devEnvMark): its place in the queue for the dev env's lock,
  // as dev #2, dev parked while the user parked it there, or a lock beside the dev env's name while it
  // holds the lock, dashed while the lock waits for its session to take it up and amber once it ran out;
  // it shows the Queue view at the ticket's row.
  function devEnvChip(t) {
    const m = dashutil.devEnvMark(t, data && data.devEnv);
    if (!m) return '';
    return `<button class="bf-devenv" data-state="${h(m.state)}" data-act="queue-show" data-key="${h(t.key)}" title="${h(m.tip + '\nShow the queue')}" ` +
      `aria-label="${h(m.label + '; show the queue')}">${m.state === 'queued' || m.state === 'parked' ? '' : ICON_LOCK}<span>${h(m.text)}</span></button>`;
  }

  // flagMarks are a ticket's flags, an icon each that its tooltip explains: the ticket check blocked
  // or paused, failing checks no PR mark shows, a stale review, Jira out of step with the ledger
  // (jiraMark), the dev env running it, and why the last refresh could not close it out, whose
  // tooltip updateTimes keeps current. Its hold on the dev env's lock is its lock chip's (devEnvChip).
  function flagMarks(t, prs) {
    const out = [], flags = list(t.flags), hook = t.hook || {};
    const flag = (icon, tone, tip) => out.push(`<span class="bf-flag" data-tone="${tone}" title="${h(tip)}">${icon}</span>`);
    if (flags.includes('hook-blocked')) flag(ICON_BLOCKED, 'bad', 'Ticket check blocked: ' + (firstLine(hook.blockedSummary) || 'it found problems'));
    if (hook.paused) flag(ICON_PAUSE, '', `The ticket check is paused for ${t.key}`);
    if (flags.includes('ci-red') && !(prs && prs.prs.some(p => p.ci === 'red'))) flag(ICON_CIRED, 'bad', 'Checks are failing' + (t.refreshed ? ', synced ' + when(t.refreshed) : ''));
    if (flags.includes('review-stale')) flag(ICON_CLOCK, 'warn', `In ${P.laneName('in-review')} with no activity for 3 days`);
    if (t.mismatch) out.push(jiraMark(t));
    const sb = dashutil.sandboxMark(t);
    if (sb) flag(ICON_SANDBOX, sb.tone, sb.tip);
    if (t.deploy && t.deploy.onDevEnv && envName()) flag(ICON_DEVENV, 'ok', `${envName()} runs ${t.key}${list(t.deploy.apps).length ? ': ' + t.deploy.apps.join(', ') : ''}${t.deploy.at ? ', deployed ' + when(t.deploy.at) : ''}`);
    if (t.autoClean && t.autoClean.blocked) {
      out.push(`<span class="bf-flag" data-tone="warn" data-note="${h(t.autoClean.blocked)}" data-note-at="${h(t.autoClean.at)}" aria-label="${h(dashutil.autoCleanText(t))}">${ICON_BROOM}</span>`);
    }
    return out.join('');
  }

  // jiraMark is a ticket's Jira mismatch flag, its tooltip saying where Jira and the board disagree. A
  // merged ticket whose issue Jira has on its way to the merged status (dashutil.jiraBehind) also says
  // what the refresh made of it (dashutil.mergeNoteText), and its flag opens a menu with Move Jira to
  // the merged status (jiraMenu). While that runs it spins, aria-disabled rather than gone, so that a
  // click on it still opens the menu, whose item says the move is on its way, not the card's workspace.
  function jiraMark(t) {
    const jira = t.jira || {}, behind = dashutil.jiraBehind(t);
    const tip = [t.mismatch, jira.status && 'Jira status: ' + jira.status, jira.checked && 'Jira checked ' + when(jira.checked),
      behind && dashutil.mergeNoteText(t.jiraMerge), behind && moveJiraHint()].filter(Boolean).join('\n');
    if (!behind) return `<span class="bf-flag" data-tone="warn" title="${h(tip)}">${ICON_WARN}</span>`;
    if (following.has(t.key)) {
      return `<button class="bf-flag" data-tone="warn" data-act="jira-mark" data-id="t:${h(t.key)}" data-menu aria-disabled="true" title="${h(movingJira(t.key))}"><span class="spin"></span></button>`;
    }
    return `<button class="bf-flag" data-tone="warn" data-act="jira-mark" data-id="t:${h(t.key)}" data-menu title="${h(tip)}" aria-label="${h(t.mismatch)}">${ICON_WARN}</button>`;
  }

  // The merge follow's words, by the workflow's merged status and the merged lane's name.
  const mergedStatus = () => dashutil.jiraWorkflow().mergedStatus || '';
  const moveJiraHint = () => `Its menu moves the issue to ${mergedStatus()} in Jira, as the refresh does`;
  const moveJiraTip = () => `Walk the issue forward to ${mergedStatus()} in Jira, never back, as moving the card to ${P.laneName(MERGED)} does; ` +
    `the card stays in ${P.laneName(MERGED)}`;
  const moveJiraLabel = () => `Move Jira to ${mergedStatus()}`;
  const movingJira = key => `A move of ${key} to ${mergedStatus()} in Jira is on its way already`;

  // moveJiraItem is Move Jira to the merged status for a merged ticket whose issue Jira has short of
  // there, off while it runs.
  function moveJiraItem(t) {
    if (following.has(t.key)) return offItem(moveJiraLabel(), movingJira(t.key));
    return { html: mi('', moveJiraLabel(), 'from ' + ((t.jira && t.jira.status) || 'Jira')), title: moveJiraTip(), write: ['Jira'], action: () => { moveJira(t.key); } };
  }

  // jiraMenu is the menu of a ticket card's Jira mark: Move Jira to the merged status.
  function jiraMenu(id, anchor) {
    const t = ticket(id.slice(2));
    markMenu('~jira ' + id, anchor, t && dashutil.jiraBehind(t) ? [moveJiraItem(t)] : []);
  }

  // lockTip says until when a ticket holds the dev env's lock, or when it ran out, and why it took it.
  function lockTip(t) {
    const l = data && data.devEnv && data.devEnv.lock, name = envName();
    if (!l || l.ticket !== t.key) return `Holds the ${name} lock`;
    const head = { expired: `Its ${name} lock expired`, pending: `Handed the ${name} lock, its turn in the queue; its session has not taken it up yet, and has until` }[dashutil.holdOf(l)];
    return `${head || `Holds the ${name} lock until`} ${when(l.expires)}${l.reason ? '\n' + l.reason : ''}`;
  }

  // sessionMark is a ticket card's session mark (dashutil.sessionBadge), in an avatar's place: a round
  // badge in the colour of its most urgent session's state, their number on it when there are
  // several, which opens the menu of them with what each offers (sessionsMenu).
  function sessionMark(t) {
    const b = dashutil.sessionBadge(t);
    if (!b) return '';
    const { items, more } = dashutil.sessionMenu(t, 4);
    const tip = [...items.map(i => `${i.name || sid(i.s).slice(0, 8)} · ${dashutil.stateLabel(i.state)}`), more && `+${more} more`, 'Attach, Resume or Details'].filter(Boolean).join('\n');
    const label = b.count === 1 ? `1 session: ${dashutil.stateLabel(b.state)}` : `${b.count} sessions, the most urgent: ${dashutil.stateLabel(b.state)}`;
    return `<button class="bf-sess" data-state="${h(b.state)}" data-act="sessions" data-id="t:${h(t.key)}" data-menu title="${h(tip)}" aria-label="${h(label)}">${b.count > 1 ? b.count : ICON_PROMPT}</button>`;
  }

  // detailOf says why a session is in its state, leaving out what its label already says: a claude
  // session's 'your turn', a shell's 'shell'.
  const detailOf = (s, st) => ((st === 'turn' && s.detail === 'your turn') || (s.agent === 'shell' && s.detail === 'shell') ? '' : s.detail || '');

  // agentOf names a session's program when it is no claude: the login shell's name for a shell, codex.
  const agentOf = s => (s.agent && s.agent !== 'claude' ? (s.agent === 'shell' ? shellName() : s.agent) : '');
  const shellName = () => P.get().shell || 'shell';

  // sessionRow is a session of ticket t in the details drawer: its name, its state, why, and for how
  // long, then its actions.
  function sessionRow(s, t) {
    const st = dashutil.displayState(s), name = dashutil.sessionName(s);
    const detail = [agentOf(s), detailOf(s, st)].filter(Boolean).join(' · ');
    return `<div class="bs-row" title="${h(sessionTip(s, t))}"><span class="cb-dot" data-state="${h(st)}"></span>` +
      (name ? `<span class="bs-name">${h(name)}</span><span class="bs-sep">·</span>` : '') +
      `<span class="bs-state" data-state="${h(st)}">${h(dashutil.stateLabel(st))}</span><span class="bs-detail">${h(detail)}</span>` +
      `${time(s.since || s.lastActive, 'rel', 'Since')}${rowActions(s, t)}</div>`;
  }

  const acts = html => `<span class="bs-acts">${html}</span>`;

  // rowActions are a session row's buttons (dashutil.rowAction): Attach, or Resume once its claude
  // exited, open its workspace and show its terminal there; a conversation that ended with no
  // terminal resumes in a new one; every conversation offers Details, a claude running elsewhere
  // that alone.
  function rowActions(s, t) {
    const tm = s.tmux || {}, b = [];
    switch (dashutil.rowAction(s)) {
      case 'attach': b.push(button('attach', 'Attach', { name: tm.session }, dashutil.attachTip(s, t))); break;
      case 'resume': b.push(button('resume', 'Resume', { name: tm.session }, dashutil.resumeTip(s, t))); break;
      case 'restart': b.push(button('restart', 'Restart', { key: s.ticket || tm.ticket }, RESTART_TIP)); break;
      case 'resume-new': if (cwdOf(s, t)) b.push(button('resume-outside', 'Resume', { sid: sid(s) }, dashutil.resumeTip(s, t))); break;
    }
    if (dashutil.hasConversation(s)) b.push(button('sdetails', 'Details', { sid: sid(s) }, detailsTip(s)));
    return b.length ? acts(b.join('')) : '';
  }

  const RESTART_TIP = 'Claude exited before its first prompt, so there is no conversation to resume: start the ticket session again';
  const DETAILS_TIP = 'Where it runs, its latest turns and the pull requests it mentions';

  // detailsTip says what Details shows, and for a claude running in another app why it offers no
  // Attach.
  function detailsTip(s) {
    if (dashutil.rowAction(s) !== 'details') return DETAILS_TIP;
    const where = (s.host && s.host.app) || 'another terminal';
    return `It runs in ${where}: resuming it here would put two claudes on one conversation.\n${DETAILS_TIP}`;
  }

  function sessionTip(s, t) {
    const tm = s.tmux || {}, tr = s.transcript || {};
    return [tr.title || paneTitle(s), tr.lastPrompt && 'Last prompt: ' + firstText(tr.lastPrompt), s.host && s.host.app && 'Runs in ' + dashutil.hostLabel(s.host),
      s.cwd && 'In ' + tilde(s.cwd), tm.session && 'tmux session ' + tm.session, s.resume && dashutil.resumeLine(s, cwdOf(s, t))].filter(Boolean).join('\n');
  }

  // paneTitle is a pane's title when a program set one (claude's '✳ Title'). A shell's title, or a
  // single word such as tmux's default host name, says nothing.
  function paneTitle(s) {
    const t = String((s.tmux && s.tmux.title) || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
    return s.agent !== 'shell' && /\s/.test(t) ? t : '';
  }

  function prChip(p, synced) {
    const num = p.number ? '#' + p.number : 'PR';
    const tip = [`${p.repo} ${num}`, p.state, p.ci && 'CI ' + p.ci].filter(Boolean).join(' · ') + '\n' + p.url + (synced && (p.state || p.ci) ? '\nSynced ' + when(synced) : '');
    return `<a class="pr-chip" data-state="${h(p.state)}" href="${h(p.url)}" target="_blank" rel="noopener" title="${h(tip)}">` +
      `${p.repo ? `<span class="pr-repo">${h(p.repo)}</span>` : ''}<span class="pr-num">${h(num)}</span>${p.ci ? `<span class="ci-dot" data-ci="${h(p.ci)}"></span>` : ''}</a>`;
  }

  // mentionedPRs sums up the pull requests a session's transcript mentions as prMark takes them, with
  // no state or checks to tell; null for none.
  function mentionedPRs(s) {
    const prs = list(s.transcript && s.transcript.prs).filter(isURL).map(url => ({ repo: (/github\.com\/[^/]+\/([^/]+)\//.exec(url) || [])[1] || '', url,
      number: +((/\/pull\/(\d+)/.exec(url) || [])[1] || 0), state: '', ci: '' }));
    return prs.length ? { state: '', ci: '', count: prs.length, prs, tip: prs.map(p => `${p.repo || 'PR'}${p.number ? ' #' + p.number : ''}`).join('\n') + '\nMentioned in its conversation' } : null;
  }

  // sessionCard is a session of no ticket on the board, in the section of no epic, in the column of its
  // place (dashutil.sessionPlace): its conversation's title, its program and where it runs, its state
  // and why, then a footer as a ticket card's with No ticket in its key's place, since when, and the
  // PRs it mentions. Where the server keeps the marks of sessions, it can be dragged to Parked, Done or
  // Implementing; a dismissed one says so, and one whose mark is on its way waits there, dimmed.
  function sessionCard(s, place) {
    const tr = s.transcript || {};
    const id = 's:' + sid(s), mark = (marksNow() || {})[sid(s)], moving = parking.has(sid(s));
    const st = dashutil.displayState(s);
    const cls = ['bcard', 'bsess'];
    if (st && st !== 'exited') cls.push('st-' + st);
    if (moving) cls.push('moving');
    if (flashes.has(id)) cls.push('flash');
    const name = dashutil.sessionName(s), title = tr.title || paneTitle(s) || name || sid(s).slice(0, 8);
    const meta = [s.agent === 'shell' ? shellName() : s.agent || '', s.host && s.host.app && 'in ' + s.host.app, tilde(s.workspace || s.cwd)].filter(Boolean).join(' · ');
    const placed = dashutil.placeTip(place, mark && mark.at ? when(mark.at) : '');
    const gone = place === dashutil.SESSION_HIDDEN ? `<span class="bc-status" title="${h(placed)}">dismissed</span>` : '';
    return `<article class="${cls.join(' ')}" data-id="${h(id)}" tabindex="0" draggable="${boardOn() && !moving}" title="${h([sessionTip(s), placed].filter(Boolean).join('\n'))}">${moreButton(id)}` +
      `<div class="bc-title">${h(title)}</div><div class="bc-meta">${h(meta)}</div>` +
      `<div class="bc-state"><span class="cb-dot" data-state="${h(st)}"></span>${name ? `<span class="bs-name">${h(name)}</span>` : ''}` +
      `<span class="bs-state" data-state="${h(st)}">${h(dashutil.stateLabel(st))}</span><span class="bs-detail">${h(detailOf(s, st))}</span></div>` +
      `<div class="bc-foot"><span class="bc-id"><span class="bc-type">${ICON_PROMPT}</span><span class="bc-key bc-none">No ticket</span>` +
      `${s.ticket ? `<span class="bc-status" title="Its ticket is not on the board">${h(s.ticket)}</span>` : ''}${gone}${moving ? '<span class="spin"></span>' : ''}` +
      `${time(s.since || s.lastActive, 'rel', 'Since')}</span><span class="bc-marks">${prMark(mentionedPRs(s), id)}</span></div></article>`;
  }

  // chip is a badge; tail is markup after its text (an age).
  const chip = (text, cls = '', title = '', icon = '', tail = '') => `<span class="dash-chip ${cls}"${title ? ` title="${h(title)}"` : ''}>${icon}<span class="dc-text">${h(text)}</span>${tail}</span>`;

  const button = (act, label, attrs = {}, title = '', cls = 'tbtn') => `<button class="${cls}" data-act="${act}"` +
    Object.entries(attrs).map(([k, v]) => (v ? ` data-${k}="${h(v)}"` : '')).join('') + (title ? ` title="${h(title)}"` : '') + `>${h(label)}</button>`;

  // time is an age that keeps itself current: '5m', or with 'ago' '5m ago' and 'in 20m'. Its text and
  // its tooltip (tip and the local time) come from updateTimes.
  function time(t, fmt = 'rel', tip = '', cls = '') {
    if (!t || Number.isNaN(Date.parse(t))) return '';
    return `<span class="dash-time${cls ? ' ' + cls : ''}" data-t="${h(t)}" data-fmt="${fmt}"${tip ? ` data-tip="${h(tip)}"` : ''}></span>`;
  }
  const fmtTime = (t, fmt) => (fmt === 'ago' ? dashutil.ago(t) : dashutil.relTime(t));

  // updateTimes moves the ages under root along: the Dashboard's, or a details view's docked
  // elsewhere; but those of a part that keeps its own (data-own-times: Today, whose ages read in
  // hours up to two days).
  function updateTimes(root = el) {
    for (const t of root.querySelectorAll('[data-t]')) {
      if (t.closest('[data-own-times]')) continue;
      const v = t.dataset.t, text = fmtTime(v, t.dataset.fmt), tip = (t.dataset.tip ? t.dataset.tip + ' ' : '') + when(v);
      if (t.textContent !== text) t.textContent = text;
      if (t.title !== tip) t.title = tip;
    }
    for (const n of root.querySelectorAll('[data-note-at]')) {
      const tip = dashutil.autoCleanTip({ blocked: n.dataset.note, at: n.dataset.noteAt });
      if (n.title !== tip) n.title = tip;
    }
    for (const n of root.querySelectorAll('[data-read-at]')) {
      const tip = untrackedTip(n.dataset.readAt);
      if (n.title !== tip) n.title = tip;
    }
  }

  // firstLine is the first line of a Markdown summary that says something: headings only when
  // there is nothing else.
  function firstLine(md) {
    const lines = String(md || '').split('\n').map(l => l.trim()).filter(Boolean);
    const line = lines.find(l => !l.startsWith('#')) || lines[0] || '';
    return line.replace(/^(#+|>|[-*+]|\d+\.)\s*/, '');
  }

  // ---- menus

  const menuShown = () => !$('#menu').classList.contains('hidden');
  // ours reports whether the shown menu is the board's, not one another script opened since.
  const ours = () => !!menu && menuShown() && $('#menu').firstElementChild === menu.first;
  const mi = (icon, label, sub = '') => `<span class="mcheck">${icon}</span><span>${h(label)}</span>${sub ? `<span class="msub">${h(sub)}</span>` : ''}`;

  // openMenu opens a card's menu at a rect, or closes it when that card's menu is open already.
  function openMenu(id, rect) {
    if (ours() && menu.id === id) { hideMenu(); menu = null; return; }
    const items = cardItems(id);
    if (!items.length) return;
    menu = { id, rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } };
    showAt(items);
  }

  // showAt shows menu items at the open menu's rect, keeping the menu on screen at the right edge.
  // Submenus re-render in place through it, so a card redrawn meanwhile does not move the menu.
  function showAt(items) {
    const r = menu.rect;
    showMenu({ getBoundingClientRect: () => r }, items);
    const m = $('#menu');
    m.style.left = dashutil.menuLeft(r, m.offsetWidth, innerWidth) + 'px';
    menu.first = m.firstElementChild;
  }

  function ticketItems(key) {
    const t = ticket(key);
    if (!t) return [];
    const items = [], finished = dashutil.isFinished(t.status), path = t.space && t.space.path;
    const open = dashutil.openAction(t);
    if (open === 'open') items.push({ html: mi('', 'Open Workspace', tilde(path)), action: () => { openTicket(t); } });
    else if (open === 'wait') items.push({ html: mi('', 'Open Workspace', 'once the session creates it'), title: 'A tab that waits for the ticket session to create ' + tilde(path), action: () => { openTicket(t); } });
    items.push({ html: mi('', 'Start Session…'), title: 'New ticket session for ' + key, action: () => { newTicketSession(key); } });
    const seen = new Set();
    for (const s of list(t.sessions)) {
      const act = s && dashutil.paneAction(s);
      if (!act || seen.has(s.tmux.session)) continue;
      seen.add(s.tmux.session);
      items.push(paneItem(s, act, t));
    }
    const ended = dashutil.resumeSession(t);
    if (ended && dashutil.resumableOutside(ended) && cwdOf(ended, t)) items.push(resumeOutsideItem(ended, t));
    for (const s of dashutil.cardSessions(t, CARD_SESSIONS).rows.filter(x => dashutil.moveOffer(x, t))) items.push(moveItem(s, t));
    const toolOn = P.feature('ticketTool'), writes = [];
    if (toolOn) writes.push({ html: mi('', 'Move to', '▸'), items: () => moveMenu(key), action: () => { showAt(moveItems(key)); return true; } });
    if (dashutil.jiraBehind(t)) writes.push(moveJiraItem(t));
    if (toolOn) writes.push(...queueItems(t));
    if (toolOn) writes.push({ html: mi('', 'Clean Up…'), title: `Remove the workspace, worktrees and merged branches (${tool()} clean)`, action: () => { cleanDialog(key); } });
    const back = backRule(key);
    if (back) writes.push(backItem(key, back, `${dashutil.backLabel()}…`));
    if (toolOn && finished) writes.push({ html: mi('', 'Archive…'), title: `Move the ticket out of the board (${tool()} archive)`, action: () => { archive(key); } });
    if (writes.length) items.push('sep', ...writes);
    const resumeCmd = ended ? dashutil.resumeLine(ended, cwdOf(ended, t)) : '';
    items.push('sep');
    if (isURL(t.jiraUrl)) items.push({ html: mi('', 'Open in Jira'), title: t.jiraUrl, action: () => { window.open(t.jiraUrl, '_blank', 'noopener'); } });
    items.push(...copyItems(key));
    if (resumeCmd) items.push({ html: mi('', 'Copy Resume Command'), title: resumeCmd, action: () => { copy(resumeCmd); } });
    return items;
  }

  // queueItems are a ticket's items of the dev env's queue (the Queue view's Park and Resume…, CB.queue):
  // Park in Queue for a waiter, Park in Queue… for the holder (it asks, as the lock goes to the next
  // waiter), Resume in Queue… for one parked (it asks, as it rejoins the line at the back); none for a
  // ticket of none of them, a holder whose session is gone, or without a dev env.
  function queueItems(t) {
    const name = envName(), q = CB.queue;
    if (!name || !q || typeof q.park !== 'function') return [];
    const v = dashutil.queueView(data), holds = v.holder && v.holder.key === t.key;
    if (t.devEnvParked) {
      return [{ html: mi('', 'Resume in Queue…'), title: `Put ${t.key} back in the ${name} queue's line, at the back; its session is told (asks first)`, write: ['ledger'],
        action: () => { q.resume(t.key); } }];
    }
    if (holds && !(v.holder.session && v.holder.session.state === 'gone')) {
      return [{ html: mi('', 'Park in Queue…'), title: `Take the ${name} lock from ${t.key} and park it: the lock goes to the next waiter, and ${t.key} waits apart from the line until you resume it (asks first)`,
        write: ['ledger'], action: () => { q.park(t.key); } }];
    }
    if (t.devEnvQueue > 0) {
      return [{ html: mi('', 'Park in Queue'), title: `Hold ${t.key} apart from the ${name} queue's line: it gets no turn until you resume it, and its session keeps its wait running`,
        write: ['ledger'], action: () => { q.park(t.key); } }];
    }
    return [];
  }

  // paneItem is the menu item of a session's pane action (dashutil.paneAction), for ticket t.
  function paneItem(s, act, t) {
    const name = s.tmux.session;
    if (act === 'attach') return { html: mi('', 'Attach', name), title: dashutil.attachTip(s, t), action: () => { attach(name); } };
    if (act === 'resume') return { html: mi('', 'Resume', name), title: dashutil.resumeTip(s, t), write: ['terminal'], action: () => { resume(name); } };
    return { html: mi('', 'Restart…', name), title: RESTART_TIP, action: () => { restart(s.ticket || s.tmux.ticket); } };
  }

  // resumeOutsideItem resumes an exited session outside Workbench's tmux in a new terminal.
  function resumeOutsideItem(s, t) {
    const cwd = cwdOf(s, t);
    return { html: mi('', 'Resume in Terminal', tilde(cwd)), title: `${dashutil.resumeTip(s, t)}:\n${dashutil.resumeLine(s, cwd)}`, write: ['terminal'], action: () => { resumeClaude(s, t && t.key); } };
  }

  // moveItem moves a session's conversation into its ticket's workspace (moveSession).
  function moveItem(s, t) {
    const name = dashutil.sessionName(s) || sid(s).slice(0, 8);
    return { html: mi('', `Move into ${t.key}'s workspace`, name), title: moveTip(s, t), write: ['terminal'], action: () => { moveSession(s, t); } };
  }

  // moveTip says how a session's conversation moves into ticket t's workspace, or why it cannot now.
  function moveTip(s, t) {
    const cmd = dashutil.cdCommand(t.space.path), busy = dashutil.busyNote(s);
    switch (dashutil.moveKind(s)) {
      case 'type': return busy || `Types ${cmd} into its claude: the conversation goes on in ${tilde(t.space.path)}`;
      case 'resume': return `Resumes the conversation where it lives, then types ${cmd} into its claude`;
      case 'outside': return `It runs in ${(s.host && s.host.app) || 'another terminal'}, which nothing can be typed into from here: run ${cmd} in it`;
    }
    return '';
  }

  // moveItems is the Move to submenu, in place of the card menu: the ticket tool's set to each status,
  // but the to-do lane's, which sending a ticket back there does (backItem), as a drop there does, and
  // the merged lane's…, which opens the move there & Clean Up for a ticket that keeps something on
  // this machine (moveClean), as a drop there does too, all off while a move of the ticket waits for
  // the server (onItsWay). A card waiting in the to-do lane goes where a drop takes it instead
  // (waitingMoves).
  function moveItems(key) {
    const t = ticket(key);
    if (!t) return [];
    const now = (moves.get(key) || {}).status || t.status, waiting = onItsWay(key);
    const back = now === TODO ? null : backRule(key);
    const head = [{ html: mi('‹', 'Move to'), action: () => { showAt(cardItems('t:' + key)); return true; } }, 'sep'];
    if (now === TODO) return [...head, ...waitingMoves(key)];
    const asks = st => st === MERGED && st !== now && !dashutil.keepsNothing(t, data); // moveClean's dialog opens first
    const item = st => (waiting ? offItem(P.statusLabel(st), waiting, st === now ? '✓' : '')
      : { html: mi(st === now ? '✓' : '', P.statusLabel(st) + (asks(st) ? '…' : '')), title: dashutil.moveTip(t, st, { clean: asks(st) }), write: asks(st) ? undefined : dashutil.jiraFollows(t, st) ? ['ledger', 'Jira'] : ['ledger'], action: () => { if (st !== now) moveOn(key, st); } });
    return [...head, ...TICKET_STATUSES.filter(st => st !== TODO || back).map(st => (st === TODO ? backItem(key, back, `${P.statusLabel(TODO)}…`) : item(st)))];
  }

  // moveMenu is the Move to submenu without its head, the lanes alone, for the palette.
  const moveMenu = key => moveItems(key).slice(2);

  // waitingMoves are the Move to items of a card waiting in the to-do lane: that lane, ticked, then the
  // lanes a drop takes it to (dashutil.dropRule), each doing what that drop does, a launch, the start
  // dialog or a move; the lanes that refuse it are left out.
  function waitingMoves(key) {
    const card = cardInfo('t:' + key), items = [{ html: mi('✓', P.statusLabel(TODO)), title: `${key} waits in ${P.laneName(TODO)}`, action: () => {} }];
    for (const l of dashutil.lanes().filter(x => x.id !== TODO && TICKET_STATUSES.includes(x.id))) {
      const rule = card && dashutil.dropRule(card, l.id);
      if (rule && !rule.refuse) items.push({ html: mi('', l.name), title: dashutil.dropLabel(rule, l.name), write: ['start', 'submit', TODO].includes(rule.act) ? undefined : ['ledger'], action: () => { perform(rule, card); } });
    }
    return items;
  }

  // backTip says what sending a ticket back to the to-do lane does: a no-ticket item waits there, a
  // Jira ticket leaves the board for its issue there, moved back in Jira while the workflow names a
  // status to move it back to.
  function backTip(key) {
    const todo = P.laneName(TODO), reset = `(${tool()} clean --reset)`;
    if (dashutil.isNoTicket(ticket(key) || { key })) return `End its terminals, remove its space and branches ${reset}; it waits in ${todo} with its brief`;
    const reopen = P.feature('jira') ? dashutil.jiraWorkflow().reopenStatus : '';
    return reopen ? `Move it back to ${reopen} in Jira, end its terminals, remove its space and branches ${reset} and archive it: it shows in ${todo} as a Jira issue again`
      : `End its terminals, remove its space and branches ${reset} and archive it, leaving Jira as it is`;
  }

  // backItem is a menu item sending a ticket back to the to-do lane (rule: backRule's), off with the
  // reason as its tooltip while it cannot go.
  function backItem(key, rule, label) {
    if (rule.refuse) return offItem(label, rule.refuse);
    return { html: mi('', label), title: backTip(key), action: () => { todoDialog(key); } };
  }

  // offItem is a menu item that does nothing now, why its tooltip; a click on it leaves the menu open.
  const offItem = (label, why, icon = '') => ({ html: `<span class="mcheck">${icon}</span><span class="bm-off">${h(label)}</span>`, title: why, action: () => true });

  function sessionItems(id) {
    const s = session(id);
    if (!s) return [];
    const tm = s.tmux || {}, items = [], act = dashutil.paneAction(s), t = ticket(s.ticket);
    const details = { html: mi('', 'Details…', 'Space'), title: DETAILS_TIP, action: () => { openSession(id); } };
    if (act) items.push(paneItem(s, act, t));
    if (dashutil.resumableOutside(s) && cwdOf(s, t)) items.push(resumeOutsideItem(s, t));
    if (t && dashutil.moveOffer(s, t)) items.push(moveItem(s, t));
    if (dashutil.createOffer(s)) items.push({ html: mi('', 'Create Workspace…'), title: CREATE_TIP, action: () => { createDialog(id); } });
    if (s.workspace) items.push({ html: mi('', 'Open Workspace', tilde(s.workspace)), action: () => { openPath(s.workspace); } });
    const resumeCmd = dashutil.resumeLine(s, cwdOf(s, t));
    if (resumeCmd) items.push({ html: mi('', 'Copy Resume Command'), title: resumeCmd, action: () => { copy(resumeCmd); } });
    if (s.attach) items.push({ html: mi('', 'Copy Attach Command'), title: s.attach, action: () => { copy(s.attach); } });
    const place = placeItems(s);
    if (place.length) items.push('sep', ...place);
    if (tm.session) items.push('sep', { html: mi('', 'End Session…', tm.session), title: END_TIP, action: () => { kill(tm.session); } });
    return [details, ...(items.length && items[0] !== 'sep' ? ['sep'] : []), ...items];
  }

  const END_TIP = 'End its tmux session: the programs running in it stop';
  // What a session card's menu calls its acts on its place (dashutil.placeActs), and what each does.
  const PLACE_ITEMS = {
    park: ['Park', 'Move it to Parked, out of Implementing: it comes back once it shows activity'],
    dismiss: ['Dismiss', 'Take it off the board: Show dismissed in Done lists it, and it comes back once it shows activity'],
    restore: ['Restore', 'Put it back in Implementing'],
  };

  // placeItems are a session card's Park, Dismiss and Restore, as dragging it to Parked, Done and
  // Implementing does them; none where the server keeps no marks, or for a session of a ticket on the
  // board, which its ticket's card lists.
  function placeItems(s) {
    if (!boardOn() || (s.ticket && ticket(s.ticket))) return [];
    const id = sid(s);
    return dashutil.placeActs(dashutil.sessionPlace(s, marksNow())).map(act => ({ html: mi('', PLACE_ITEMS[act][0]), title: PLACE_ITEMS[act][1], action: () => { placeSession(id, act); } }));
  }

  // untrackedMenu is the menu of the Jira chip, and of Today's line of the same issues: a row per issue
  // Jira has in progress that the board does not track (dashutil.untrackedItems), its type, key,
  // summary and Jira status, then what it offers, a click on the row doing the first: Track on board
  // while a ticket tool records it, Start session… (New Ticket Session) and Open in Jira.
  function untrackedMenu(anchor) {
    markMenu('~untracked', anchor, dashutil.untrackedItems(data).map(untrackedItem));
  }

  function untrackedItem(i) {
    const run = { [dashutil.TRACK]: () => trackIssue(i.key), start: () => newTicketSession(i.key), jira: () => window.open(i.url, '_blank', 'noopener') };
    const html = `${typeIcon(i.type, 'mcheck um-type')}<span class="sm-name">${h(i.key)}</span><span class="um-sum">${h(i.summary)}</span>` +
      `<span class="um-foot">${i.status ? `<span class="msub">${h(i.status)}</span>` : ''}` +
      `${i.acts.map(a => `<span class="sm-act" data-sact="${a}">${h(dashutil.UNTRACKED_ACTS[a])}</span>`).join('')}</span>`;
    const tip = [`${i.key}${i.summary ? ': ' + i.summary : ''}`, i.status && 'Jira: ' + i.status, i.acts.includes(dashutil.TRACK) && TRACK_TIP].filter(Boolean).join('\n');
    return { html, title: tip, action: e => { const b = e.target.closest && e.target.closest('[data-sact]'); run[b ? b.dataset.sact : i.acts[0]](); } };
  }

  // markMenu opens the menu of a mark on a card (id names it) under the mark, or closes it when it is
  // open already.
  function markMenu(id, anchor, items) {
    if (ours() && menu.id === id) { hideMenu(); menu = null; return; }
    if (!items.length) return;
    const r = anchor.getBoundingClientRect();
    menu = { id, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } };
    showAt(items);
  }

  // sessionsMenu is a ticket card's session menu: a row per session its mark counts (the first
  // CARD_SESSIONS), its state, why and since when, then its actions, as the drawer's rows offer them;
  // a click on the row does the first. The rest are in the drawer.
  function sessionsMenu(id, anchor) {
    const t = ticket(id.slice(2));
    if (!t) return;
    const { items, more } = dashutil.sessionMenu(t, CARD_SESSIONS);
    const rows = items.map(it => sessionItem(it, t));
    if (more) rows.push('sep', { html: mi('', `${more} more`, 'Details…'), title: 'Its details list every session', action: () => { openDrawer(t.key); } });
    markMenu('~sessions ' + id, anchor, rows);
  }

  const ACT_LABELS = { attach: 'Attach', resume: 'Resume', restart: 'Restart', 'resume-new': 'Resume', details: 'Details' };

  // sessionItem is a session's row in a session menu ({s, name, state, acts} of dashutil.sessionMenu),
  // for ticket t; Resume in a new terminal needs the directory the conversation ran in.
  function sessionItem({ s, name, state, acts }, t) {
    const can = acts.filter(a => a !== 'resume-new' || cwdOf(s, t)), age = dashutil.relTime(s.since || s.lastActive);
    const detail = [agentOf(s), detailOf(s, state)].filter(Boolean).join(' · ');
    const html = `<span class="mcheck"><span class="cb-dot" data-state="${h(state)}"></span></span><span class="sm-name">${h(name || sid(s).slice(0, 8))}</span>` +
      `<span class="bs-state" data-state="${h(state)}">${h(dashutil.stateLabel(state))}</span>${detail ? `<span class="msub">${h(detail)}</span>` : ''}<span class="spacer"></span>` +
      `${age ? `<span class="sm-age">${h(age)}</span>` : ''}${can.map(a => `<span class="sm-act" data-sact="${a}">${ACT_LABELS[a]}</span>`).join('')}`;
    const act = a => {
      const tm = s.tmux || {};
      if (a === 'attach') attach(tm.session);
      else if (a === 'resume') resume(tm.session);
      else if (a === 'restart') restart(s.ticket || tm.ticket);
      else if (a === 'resume-new') resumeClaude(s, t.key);
      else if (a === 'details') openSession(sid(s), secsEl && secsEl.querySelector(`.bcard[data-id="${CSS.escape('t:' + t.key)}"]`));
    };
    return { html, title: sessionTip(s, t), action: e => { const b = e.target.closest && e.target.closest('[data-sact]'); if (b || can.length) act(b ? b.dataset.sact : can[0]); } };
  }

  // prsMenu is the menu of a card's PRs (a ticket's, or those a session's conversation mentions),
  // each opening on GitHub.
  function prsMenu(id, anchor) {
    const t = id.startsWith('t:') && ticket(id.slice(2)), s = id.startsWith('s:') && session(id.slice(2));
    const p = t ? dashutil.prSummary(t) : s ? mentionedPRs(s) : null;
    const sub = x => [x.state === 'open' && t && t.status === 'pr-open' ? 'draft' : x.state, x.ci && 'CI ' + x.ci].filter(Boolean).join(' · ');
    markMenu('~prs ' + id, anchor, p ? p.prs.map(x => ({ html: mi('', `${x.repo || 'PR'}${x.number ? ' #' + x.number : ''}`, sub(x)), title: x.url,
      action: () => { window.open(x.url, '_blank', 'noopener'); } })) : []);
  }

  // ---- actions

  // post sends a board action as JSON, and get reads a route with params, each answering as answer
  // reads it, so that the status tells a refusal from a failure.
  async function post(path, body) {
    return answer(await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  }
  async function get(path, params) {
    return answer(await fetch('/api/' + path + '?' + new URLSearchParams(params)));
  }

  // answer reads a route's answer: {ok, status, json, text}, json null for a plain message. A 401 goes
  // to the login page as api() does.
  async function answer(res) {
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain error message */ }
    return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
  }
  const failed = err => ({ ok: false, status: 0, json: null, text: err.message });
  const said = r => firstText((r.json && (r.json.output || r.json.error)) || r.text);

  // startRefresh starts a refresh, answering {ok, text}; one running already counts as started.
  async function startRefresh() {
    if (refreshing()) return { ok: true, text: 'A refresh is running already' };
    watch.posting = true;
    render();
    const r = await post('dashboard/refresh', {}).catch(failed);
    watch.posting = false;
    const job = r.json && r.json.refresh;
    let out;
    if (job && (r.ok || r.status === 409)) {
      watch.mine = true;
      watch.running = watch.running || !!job.running;
      data = data && { ...data, refresh: job };
      out = { ok: true, text: r.ok ? 'Refresh started; the board follows it' : 'A refresh is running already' };
    } else {
      out = { ok: false, text: 'Cannot refresh: ' + said(r) };
      toast(out.text, 6000);
    }
    render();
    poll();
    return out;
  }

  // moveTo sets a ticket's status, answering {ok, text}. The card moves at once and waits there,
  // dimmed, until the server answers, then for the ledger. The to-do lane is the move back there,
  // which resets the ticket: its dialog opens. Moved to the merged lane, a Jira ticket's issue goes to
  // the workflow's merged status in Jira first, and moved to the review lane to its review status
  // (wbprofile.jiraGoal), which takes a few twg calls, and the toast says what Jira did
  // (dashutil.moveOutcome); when Jira cannot, the card goes back and the user is asked whether to move
  // it anyway, leaving Jira as it is (dashutil.mergeAnyway, CB.confirm; no other move of it goes while
  // that is asked), else it stays, to be dragged again.
  // Moving it anyway sends leaveJira, and the refresh leaves the issue as it is too; with remember
  // false, as the Today overseer's move sends it, the next refresh takes a merged one's issue to
  // the merged status (dashutil.statusBody). One move of a ticket goes at a time: until the server
  // answers, another is refused with a toast saying why (onItsWay).
  async function moveTo(key, status, { leaveJira = false, remember = true } = {}) {
    const t = ticket(key);
    if (!t) return { ok: false, text: `${key} is not on the board` };
    const waiting = onItsWay(key);
    if (waiting) {
      toast(waiting);
      return { ok: false, text: waiting };
    }
    if (t.status === status) return { ok: true, text: `${key} is in ${P.statusLabel(status)} already` };
    if (status === TODO) {
      const rule = backRule(key);
      if (!rule || rule.refuse) return { ok: false, text: `${key} does not go back to ${P.laneName(TODO)}${rule ? ': ' + rule.refuse : ''}` };
      todoDialog(key);
      return { ok: true, text: `Opened ${dashutil.backLabel()} for ${key}; it goes once confirmed there` };
    }
    const move = { status, until: Infinity };
    moves.set(key, move);
    render();
    const r = await post('tickets/status', dashutil.statusBody(key, status, { leaveJira, remember })).catch(failed);
    const out = dashutil.moveOutcome(key, status, r);
    if (r.json && r.json.jira) forgetIssue(key);
    if (!out.ok) {
      if (moves.get(key) === move) moves.delete(key);
      render();
      if (!out.refused) {
        toast(out.text, 6000);
        return { ok: false, text: out.text };
      }
      const asked = { status, until: Infinity };
      askingMove.set(key, asked);
      const anyway = await CB.confirm({ ...dashutil.mergeAnyway(key, out.refused, status), ok: 'Move Anyway' });
      if (askingMove.get(key) === asked) askingMove.delete(key);
      if (anyway) return moveTo(key, status, { leaveJira: true });
      return { ok: false, text: out.text };
    }
    move.until = Date.now() + MOVE_WAIT;
    toast(out.text, r.json && r.json.jira ? 5000 : undefined);
    poll();
    return { ok: true, text: out.text };
  }

  // moveJira takes a merged ticket's issue to the merged status in Jira (POST
  // /api/tickets/jira-merged), as the refresh does, its Jira mark spinning meanwhile, and toasts
  // how it went (dashutil.jiraMergedOutcome); the drawer showing the issue reads it again, and the
  // next poll shows its new status on the card. The card stays in the merged lane.
  async function moveJira(key) {
    if (!key || following.has(key)) return;
    following.add(key);
    render();
    const r = await post('tickets/jira-merged', { key }).catch(failed);
    following.delete(key);
    const out = dashutil.jiraMergedOutcome(key, r);
    if (r.json && r.json.jira) forgetIssue(key);
    toast(out.text, out.ok ? 5000 : 8000);
    poll();
  }

  // archive archives a ticket (POST /api/tickets/archive) once confirmed.
  async function archive(key) {
    if (archiving.has(key)) return;
    archiving.add(key);
    try {
      if (!(await CB.confirm({ title: `Archive ${key}?`, text: `Its ledger entry moves to the archive and the card leaves the board. Clean up first: ${tool()} clean needs the entry.`,
        ok: 'Archive', danger: true }))) return;
      const r = await post('tickets/archive', { key }).catch(failed);
      if (!r.ok || (r.json && r.json.ok === false)) toast(`Cannot archive ${key}: ${said(r)}`, 6000);
      else toast(said(r) || `${key} archived`);
      poll();
    } finally {
      archiving.delete(key);
    }
  }

  // openTicket shows a ticket's workspace tab: its space when it exists, else a tab waiting for the space
  // a live session of the ticket creates. With no session to create it, an active ticket offers to start
  // one in the New Ticket Session dialog, which moves a no-ticket item waiting in the to-do lane or
  // Parked to Research (dashutil.launchLane); a finished ticket without a space has nothing to show.
  function openTicket(t) {
    const path = t.space && t.space.path;
    switch (dashutil.openAction(t)) {
      case 'open': openPath(path); break;
      case 'wait': if (CB.ws) CB.ws.openTicket(t.key, path); else openPath(path); break;
      case 'start': newTicketSession(t.key); break;
      default: toast(`${t.key} has no workspace on disk`);
    }
  }

  // startReview opens a workspace in review mode (CB.reviewMode), or just the workspace where there
  // is none.
  function startReview(path) {
    if (!path) return;
    if (CB.reviewMode && typeof CB.reviewMode.start === 'function') CB.reviewMode.start(path);
    else openPath(path);
  }

  // openWalkthrough shows a workspace with its Walkthrough tab, where its walkthrough is, or the run
  // writing it.
  function openWalkthrough(path) {
    if (!path) return;
    openPath(path);
    if (CB.rp) CB.rp.show('walkthrough');
  }

  function openPath(path) {
    if (CB.ws && path) { CB.ws.open(path, { activate: true }); return; }
    const p = path && S.projects.find(x => x.path === path);
    if (!p) { toast('No workspace to open'); return; }
    hide();
    switchProject(p.id);
  }

  // openCard does what clicking a card does: a to-do issue opens its details, a ticket its
  // workspace, a session its workspace and terminal as Attach does (resuming a claude that exited on
  // a conversation first), and a session no terminal of Workbench's runs its panel: where it runs,
  // its latest turns and PRs.
  function openCard(id) {
    if (id.startsWith('j:')) { openDrawer(id.slice(2)); return; }
    if (id.startsWith('t:')) { const t = ticket(id.slice(2)); if (t) openTicket(t); return; }
    const s = session(id.slice(2));
    if (!s) return;
    const tm = s.tmux || {};
    if (!tm.session) openSession(sid(s));
    else if (dashutil.paneAction(s) === 'resume') resume(tm.session);
    else attach(tm.session);
  }

  // attach opens a terminal session's workspace and shows the session in its Terminal tab, focused,
  // leaving the board: its ticket's workspace, else the one it is tagged with.
  function attach(name) {
    const s = allSessions().find(x => x && x.tmux && x.tmux.session === name);
    const t = s ? ticket(s.ticket || s.tmux.ticket) : null;
    showIn(name, workspaceOf(s, t), t);
  }

  // workspaceOf is where a session's terminal shows: its ticket's workspace (which its ticket session
  // may still be creating), else the one it is tagged with or works for.
  const workspaceOf = (s, t) => (t && t.space && t.space.path) || (s && ((s.tmux && s.tmux.workspace) || s.workspace)) || '';

  // showIn opens workspace path's tab, a ticket's waiting for its space while its ticket session
  // creates it, and shows terminal session name there, without the board. The terminal opens the
  // tab of the workspace the session is tagged with, when that is another. A directory no tab can
  // show, neither a project nor a ticket's space, keeps the board, the terminal beside it.
  function showIn(name, path, t) {
    if (!CB.term) { toast('The terminal is not available'); return; }
    const space = !!t && !!t.space && t.space.path === path;
    if (CB.ws && path && !space && !wbutil.spaceKey(path) && !S.projects.some(p => p.path === path)) {
      CB.term.show(name, { keepDashboard: true, workspace: path });
      return;
    }
    if (CB.ws && path) {
      if (space && !hasSpace(t)) CB.ws.openTicket(t.key, path);
      else CB.ws.open(path, { activate: true });
    }
    CB.term.show(name, path ? { workspace: path } : {});
  }

  // resumeProblem words why a resume was refused: its 409 {error, detail} says, else the text.
  const resumeProblem = r => firstText((r.json && (r.json.detail || r.json.error)) || r.text);

  // resume restarts claude in a dead pane on its conversation, from the directory the conversation
  // lives in, then shows it as Attach does. When there is none after all (claude exited before its
  // first prompt), a ticket session offers to start again instead.
  async function resume(name) {
    const r = await post('sessions/resume', { name }).catch(failed);
    if (r.status === 409 && r.json && r.json.error === 'no-conversation') { noConversation(name); return; }
    if (!r.ok) { toast('Cannot resume: ' + resumeProblem(r), 6000); return; }
    poll();
    attach(name);
  }

  function noConversation(name) {
    const s = allSessions().find(x => x.tmux && x.tmux.session === name);
    const key = s && s.tmux.role === 'ticket' && (s.ticket || s.tmux.ticket);
    if (!key) { toast(`${name} has no conversation to resume: claude exited before its first prompt. Kill it, or start a new Claude`, 8000); return; }
    toast(`${name} has no conversation to resume; start the ticket session again`, 6000);
    restart(key);
  }

  // restart starts a ticket's session again: the New Ticket Session dialog, whose Replace starts it
  // in the dead pane of the ticket's own session, so the model, effort and instructions can change too.
  function restart(key) {
    if (key) newTicketSession(key);
  }

  // resumeClaude continues a conversation that ended with no terminal (a reboot ends them all) in a
  // new terminal session of its workspace, from the directory the conversation lives in, and shows
  // it there as Attach does.
  async function resumeClaude(s, key) {
    const t = ticket(key || s.ticket), cwd = cwdOf(s, t);
    if (!cwd) { toast('Cannot tell which directory this session ran in; copy its resume command instead', 6000); return; }
    const { cols, rows } = CB.term ? CB.term.size() : { cols: 120, rows: 32 };
    const body = { id: s.id, cwd, cols, rows };
    if (key || s.ticket) body.ticket = key || s.ticket;
    const r = await post('sessions/resume-claude', body).catch(failed);
    const j = r.json || {};
    if (!j.name || !(r.ok || r.status === 409)) { toast('Cannot resume: ' + resumeProblem(r), 6000); return; }
    toast(r.ok ? `Resuming ${body.ticket || s.id.slice(0, 8)} in ${j.name}` : `${j.name} already continues this conversation; showing it`);
    poll();
    if (r.ok) showIn(j.name, j.workspace || workspaceOf(s, t), t);
    else attach(j.name);
  }

  // moveSession moves a conversation into its ticket's workspace with /cd (POST /api/sessions/move):
  // typed into its idle claude, or into the claude resumed for it, which takes a moment; then the
  // workspace and the terminal show, as Attach shows them. Nothing can be typed into a claude running
  // outside Workbench's terminals: its panel says what to run there, the Dashboard brought up for it
  // when the move was asked for beside a workspace (withDashboard).
  async function moveSession(s, t) {
    const kind = dashutil.moveKind(s), busy = dashutil.busyNote(s), name = dashutil.sessionName(s) || 'the conversation';
    const showPanel = () => withDashboard(() => openSession(sid(s)));
    if (kind === 'outside') { showPanel(); return; }
    if (busy) { toast(busy, 6000); return; }
    if (kind === 'resume') toast(`Resuming ${name} to move it into ${t.key}'s workspace…`, 4000);
    const { cols, rows } = CB.term ? CB.term.size() : { cols: 120, rows: 32 };
    const r = await post('sessions/move', { id: s.id, ticket: t.key, cols, rows }).catch(failed);
    const j = r.json || {};
    poll();
    if (!r.ok) {
      toast(dashutil.moveProblem(r.status === 409 ? j : null, said(r)), 8000);
      if (r.status === 409 && j.error === 'external') showPanel();
      return;
    }
    toast(`Moved ${j.name} into ${t.key}'s workspace`);
    showIn(j.name, j.workspace, t);
  }

  async function kill(name) {
    if (CB.term && await CB.term.kill(name)) poll();
  }

  // placeSession parks, dismisses or restores a session of no ticket (act of dashutil.placeActs,
  // POST /api/sessions/board), answering {ok, text}: its card moves at once and waits there, dimmed,
  // until the server answers with the marks, which the board then shows. One change of a session goes
  // at a time.
  async function placeSession(id, act) {
    const s = session(id), state = dashutil.placeState(act);
    if (!s || state === undefined || !boardOn()) return { ok: false, text: 'That session is not on the board' };
    const name = dashutil.sessionName(s) || panelTitle(s);
    if (parking.has(id)) {
      const text = `A change of ${name} is on its way already`;
      toast(text);
      return { ok: false, text };
    }
    parking.set(id, state);
    render();
    const r = await post('sessions/board', { id, state }).catch(failed);
    parking.delete(id);
    const marks = r.json && r.json.sessionBoard;
    if (!r.ok || !marks || typeof marks !== 'object') {
      const text = `Cannot ${PLACE_ITEMS[act][0].toLowerCase()} ${name}: ${said(r)}`;
      toast(text, 6000);
      render();
      return { ok: false, text };
    }
    if (data) data = { ...data, sessionBoard: marks };
    const text = dashutil.placeNote(act, name);
    toast(text, 4000);
    render();
    poll();
    return { ok: true, text };
  }

  let markedIds = null; // the sessions parked or dismissed as of the last poll; null before the first

  // settleMarks lights the cards of the sessions whose marks went since the last poll: those back in
  // Implementing, by a Restore or by themselves once they showed activity.
  function settleMarks() {
    const ids = new Set(boardOn() ? Object.keys(data.sessionBoard) : []), until = Date.now() + FLASH;
    let lit = false;
    for (const id of markedIds || []) if (!ids.has(id) && session(id)) { flashes.set('s:' + id, until); lit = true; }
    if (lit) setTimeout(render, FLASH + 50);
    markedIds = ids;
  }

  // copy puts text on the clipboard; the toast saying so adds note, a warning, for longer.
  function copy(text, note = '') {
    if (!navigator.clipboard) { toast(text + (note ? '\n' + note : ''), 8000); return; }
    navigator.clipboard.writeText(text).then(() => toast('Copied: ' + text + (note ? '. ' + note : ''), note ? 8000 : 2600), () => toast(text, 8000));
  }

  // fold folds or unfolds column id in every section, from its Collapse or its strip (b). The board
  // keeps its scroll position as the column folds: a Collapse pressed on a pinned head deep in a
  // section, whose fold shrinks that section or one above it, can leave the section ending above its
  // pinned heads, out of view. Its head then comes back to the top, with the strip the fold made.
  function fold(id, b) {
    const sec = b && b.classList.contains('lane-fold') ? b.closest('.ep-sec') : null;
    const pinned = sec ? $('.ep-head', sec).offsetHeight + b.closest('.lane-head').offsetHeight : 0;
    if (!collapsed.delete(id)) collapsed.add(id);
    store.set('board.collapsed', [...collapsed]);
    render();
    if (sec && sec.isConnected && sec.getBoundingClientRect().bottom < secsEl.getBoundingClientRect().top + pinned) scrollToSection(sec);
  }

  function toggleOlder() {
    showOlder = !showOlder;
    store.set('board.showOlder', showOlder);
    render();
    poll();
  }

  // toggleDismissed lists the sessions dismissed off the board in Done, to restore them, or hides them.
  function toggleDismissed() {
    showDismissed = !showDismissed;
    store.set('board.showDismissed', showDismissed);
    render();
  }

  function dismiss() {
    dismissed = data && data.refresh ? dashutil.refreshNotice(data.refresh) : '';
    store.set('board.dismissed', dismissed);
    render();
  }

  // ---- the Board's filters: its chips show only the cards with a live session in a state pressed

  // toggleFilter presses a state's chip, or lets it go: the Board shows the cards with a live session
  // in any state pressed (dashutil.filterSections); letting go of the last one shows every card.
  function toggleFilter(state) {
    if (!dashutil.FILTER_STATES.includes(state)) return;
    if (!filters.delete(state)) filters.add(state);
    render();
  }

  // toggleStage presses a stage's chip (dashutil.stages), letting go of any other, or lets it go: the
  // Board shows the cards in that stage's lanes only.
  function toggleStage(id) {
    if (!dashutil.stages().some(st => st.id === id)) return;
    stage = stage === id ? '' : id;
    render();
  }

  // clearFilter lets go of the chips, the stage chips too, showing the cards they hid; it answers
  // whether a chip was pressed.
  function clearFilter() {
    if (!filters.size && !stage) return false;
    filters.clear();
    stage = '';
    render();
    return true;
  }

  // showEvery shows every card again, clearing the search and the chips' filter, a toast saying why
  // when there is a note; it answers whether either was on.
  function showEvery(note = '') {
    if (!narrowed()) return false;
    filters.clear();
    stage = '';
    setQuery('');
    if (note) toast(note, 4000);
    render();
    return true;
  }

  // boardNow is the Board's sections as of the last poll, drawn or not.
  const boardNow = () => (data ? sectionsOf(dashutil.boardLanes(data, { showOlder, doneDays: DONE_DAYS, moves: movesNow() })) : []);

  // reveal clears a search or a filter that would hide a card of the Board (id: t:KEY, j:KEY or
  // s:SID), saying so, for a flow about to show it; they stay for a card the board does not have. It
  // answers whether it cleared them.
  function reveal(id) {
    if (!narrowed() || !data) return false;
    const secs = boardNow();
    const has = ss => ss.some(s => [...s.lanes].some(([lane, items]) => items.some(it => cardId(lane, it) === id)));
    if (!has(secs) || has(narrow(secs))) return false;
    return showEvery(dashutil.clearedNote(id.slice(2), query, filters));
  }

  // ---- the Board's search: its box shows only the cards that match what is typed (setQuery,
  // dashutil.searchSections), with the chips' filter when both are on; a search no card matches is
  // searched in Jira, whose issues the board then lists under its no-match line (jiraPart)

  // setQuery makes q the Board's search: the box and its ✕ show it, the board shows the cards it
  // matches, and Jira is searched for it when it matches none (planJira).
  function setQuery(q) {
    if (searchIn && searchIn.value !== q) searchIn.value = q;
    if (searchEl) $('.bd-search-x', searchEl).classList.toggle('hidden', !q);
    if (q === query) return;
    query = q;
    planJira();
    render();
  }

  // clearSearch empties the search box, which keeps the keyboard.
  function clearSearch() {
    setQuery('');
    if (searchIn && isShown() && view === BOARD) searchIn.focus({ preventScroll: true });
  }

  // searchBoxKey takes the search box's keys: Enter searches Jira at once for a search no card
  // matches, a key held down only once, and Esc clears the search, or once it is empty gives the
  // keyboard back to the board; an open menu has Esc first.
  function searchBoxKey(e) {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) searchJiraNow();
    } else if (e.key === 'Escape' && !menuShown()) {
      e.preventDefault();
      e.stopPropagation();
      if (searchIn.value) setQuery('');
      else focusBoard();
    }
  }

  // slashKey takes the search box on /, typed anywhere on the Board but in a box, the drawer, the
  // session panel, an open menu or a dialog, and never with Ctrl, Alt or Cmd, as / on Today goes to
  // its Ask box; in Review mode it takes the review board's (CB.reviewBoard.focusFilter).
  function slashKey(e) {
    if (e.key !== '/' || view !== BOARD || !searchIn || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return false;
    if (typing(e.target) || inDrawer(e.target) || inPanel(e.target) || menuShown() || document.querySelector('.modal')) return false;
    e.preventDefault();
    if (reviewing()) { if (CB.reviewBoard) CB.reviewBoard.focusFilter(); return true; }
    searchIn.focus({ preventScroll: true });
    searchIn.select();
    return true;
  }

  // planJira has Jira searched for the Board's search (dashutil.jiraQuery: the key it names, else its
  // words) once no card matches it (boardNow) and it has dashutil.JIRA_SEARCH_MIN characters,
  // SEARCH_WAIT after the typing stopped: the board says it searches Jira from then on. A search that
  // matches a card again, or is cleared, drops the search of Jira and what it found; with Jira off
  // nothing searches it.
  function planJira() {
    const q = P.feature('jira') ? dashutil.jiraQuery(query) : '';
    if (!q || dashutil.searchSections(boardNow(), query).length) {
      clearTimeout(jiraTimer);
      if (jira) { jira = null; jiraSeq++; }
      return;
    }
    if (jira && jira.q === q) return;
    clearTimeout(jiraTimer);
    jira = { q, busy: true, sent: false, issues: [], error: '', retry: false };
    jiraTimer = setTimeout(() => searchJira(q), SEARCH_WAIT);
  }

  // searchJiraNow searches Jira at once for a search no card matches, as Enter in the box and Try
  // Again ask, unless that search is on its way already.
  function searchJiraNow() {
    planJira();
    if (jira && !(jira.busy && jira.sent)) searchJira(jira.q);
  }

  // searchJira searches Jira for q (GET /api/jira/search, dashutil.searchOutcome); what comes back once
  // the search changed is dropped.
  async function searchJira(q) {
    clearTimeout(jiraTimer);
    const mine = ++jiraSeq;
    jira = { q, busy: true, sent: true, issues: [], error: '', retry: false };
    render();
    const found = dashutil.searchOutcome(await get('jira/search', { q }).catch(failed));
    if (mine !== jiraSeq || !jira || jira.q !== q) return;
    jira = { q, busy: false, sent: true, ...found };
    render();
  }

  // jiraHit is an issue the search of Jira found, null for one it did not.
  const jiraHit = key => (jira && jira.issues.find(i => i.key === key)) || null;

  // jiraPart is the search of Jira under the line of a search no card matches: Searching Jira… while
  // it waits and runs, then the issues it found, a row each (hitRow), or why there are none, with Try
  // Again when asking again may do better.
  function jiraPart() {
    if (!jira) return '';
    if (jira.busy) return '<div class="bd-jira"><div class="bj-head"><span class="spin"></span>Searching Jira…</div></div>';
    if (jira.error) {
      const again = jira.retry ? '<button class="tbtn" data-act="jira-search">Try Again</button>' : '';
      return `<div class="bd-jira"><div class="bj-err">Cannot search Jira: ${h(firstText(jira.error))}${again}</div></div>`;
    }
    const rows = jira.issues.map(hitRow).join('');
    return `<div class="bd-jira"><div class="bj-head">${h(dashutil.jiraFound(jira.q, jira.issues.length))}</div>${rows ? `<ul class="bj-list">${rows}</ul>` : ''}</div>`;
  }

  // hitRow is an issue the search of Jira found: its type, its key and summary, which show its details,
  // its Jira status and assignee (dashutil.assigneeLabel), then what it offers (dashutil.hitActs):
  // Assign to me, Show for one the board has a card of, or for an epic of yours its section, Track on
  // board, Start…, Open in Jira and Copy Ticket.
  function hitRow(i) {
    const who = dashutil.assigneeLabel(i), section = yourEpicSet().has(i.key) && !ticket(i.key), shown = !section && !!(ticket(i.key) || jiraIssue(i.key));
    const acts = {
      assign: () => assignButton(i.key, i.assignee || ''),
      show: () => button('show', dashutil.HIT_ACTS.show, { key: i.key }, section ? 'Show its section on the board' : 'Show its card on the board'),
      [dashutil.TRACK]: () => button('track', dashutil.HIT_ACTS[dashutil.TRACK], { key: i.key }, TRACK_TIP),
      start: () => button('start', dashutil.HIT_ACTS.start, { key: i.key }, startTip(i.key)),
      jira: () => `<a class="tbtn bj-open" href="${h(i.url)}" target="_blank" rel="noopener noreferrer" title="${h(i.url)}">${h(dashutil.HIT_ACTS.jira)}${ICON_OPEN}</a>`,
      copy: () => button('dd-copy', dashutil.HIT_ACTS.copy, { key: i.key }, `Copy ${i.key} as Markdown, ready to paste into a chat, a doc or an agent: its fields, description and comments`),
    };
    return `<li class="bj-row" data-key="${h(i.key)}">${typeIcon(i.type, 'dd-ic')}` +
      `<button class="dd-link" data-act="details" data-key="${h(i.key)}" title="${h(i.key + '\nIts details')}">${h(i.key)}</button>` +
      `<button class="bj-sum" data-act="details" data-key="${h(i.key)}" title="${h((i.summary || i.key) + '\nIts details')}">${h(i.summary || '')}</button>` +
      `${jiraChip(i.status, i.category)}<span class="dd-who${who.none ? ' none' : ''}" title="${h(who.tip)}">${h(who.text)}</span>` +
      `<span class="bj-acts">${dashutil.hitActs(i, shown, section).map(a => acts[a]()).join('')}</span></li>`;
  }

  // ---- Assign to me: an issue that is not yours assigned to you in Jira, from a row of Jira's
  // issues, an epic child's card menu or the drawer

  // assignTip says what Assign to me does with an issue whose assignee is who ('' for none).
  function assignTip(who) {
    if (who) return `Assigned to ${who} in Jira: Assign to me asks before taking it over`;
    return `Assign it to you in Jira${data && data.jiraTeam ? ', with your team if it has none' : ''}; its status and its board stay as they are`;
  }

  // assignButton is Assign to me for an issue whose assignee is who, off while it runs: aria-disabled
  // rather than disabled, so that it keeps the keyboard through the redraws (assignToMe ignores its
  // clicks meanwhile).
  function assignButton(key, who) {
    const busy = assigning.has(key);
    return `<button class="tbtn" data-act="assign" data-key="${h(key)}" title="${h(assignTip(who))}"${busy ? ' aria-disabled="true"' : ''}>` +
      `${busy ? 'Assigning…' : h(dashutil.HIT_ACTS.assign)}</button>`;
  }

  // assignItem is Assign to me in a card's menu, for an issue whose assignee is who.
  const assignItem = (key, who) => ({ html: mi('', dashutil.HIT_ACTS.assign, who || 'unassigned'), title: assignTip(who), write: ['Jira'], action: () => { assignToMe(key); } });

  // issueMenu is what the row of an issue a search of Jira found offers (dashutil.hitActs), as menu
  // items, for the palette's rows of such issues (hit: as GET /api/jira/search answers it).
  function issueMenu(hit) {
    const key = hit && hit.key;
    if (!key) return [];
    const section = yourEpicSet().has(key) && !ticket(key), shown = !section && !!(ticket(key) || jiraIssue(key));
    const item = {
      assign: () => assignItem(key, hit.assignee || ''),
      show: () => ({ html: mi('', dashutil.HIT_ACTS.show), title: section ? 'Show its section on the board' : 'Show its card on the board', action: () => { withDashboard(() => showCard(key)); } }),
      [dashutil.TRACK]: () => ({ html: mi('', dashutil.HIT_ACTS[dashutil.TRACK]), title: TRACK_TIP, write: ['ledger'], action: () => { trackIssue(key); } }),
      start: () => ({ html: mi('', dashutil.HIT_ACTS.start), title: startTip(key), action: () => { startDialog(key); } }),
      jira: () => ({ html: mi('', dashutil.HIT_ACTS.jira), title: hit.url, action: () => { window.open(hit.url, '_blank', 'noopener'); } }),
      copy: () => ({ html: mi('', dashutil.HIT_ACTS.copy, 'Markdown'), title: 'Its fields, description and comments, with rich text that keeps the link', action: () => { copyTicket(key); } }),
    };
    return dashutil.hitActs(hit, shown, section).map(a => item[a]());
  }

  // assignToMe assigns an issue to you in Jira (POST /api/jira/assign), its buttons off while that
  // runs, and toasts how it went (dashutil.assignOutcome): an issue someone else has asks first
  // (dashutil.takeOver), and taking it over sends reassign. The issue then shows as yours where the
  // board showed whose it is (markAssigned), and the to-do lane lists it once Jira was read again.
  async function assignToMe(key, reassign = false) {
    if (!key || assigning.has(key) || takingOver.has(key)) return;
    assigning.add(key);
    assignChanged(key);
    const r = await post('jira/assign', reassign ? { key, reassign: true } : { key }).catch(failed);
    assigning.delete(key);
    const out = dashutil.assignOutcome(key, r);
    if (out.ok) markAssigned(key);
    assignChanged(key);
    if (out.theirs && !reassign) {
      takingOver.add(key);
      const yes = await CB.confirm({ ...dashutil.takeOver(out.theirs), ok: 'Take Over' });
      takingOver.delete(key);
      if (yes) assignToMe(key, true);
      return;
    }
    toast(out.text, out.ok ? 4000 : 8000);
    if (out.ok) poll();
  }

  // assignChanged redraws what shows an issue's Assign to me: the board, and the details views
  // showing it.
  function assignChanged(key) {
    render();
    for (const v of views()) if (v.key === key) paintDrawer(v);
  }

  // markAssigned shows an issue assigned to you as yours: its row of Jira's issues at once, and its
  // details once they are fetched again.
  function markAssigned(key) {
    if (jira) jira = { ...jira, issues: jira.issues.map(i => (i.key === key ? { ...i, mine: true } : i)) };
    forgetIssue(key);
  }

  // forgetIssue forgets the details fetched of an issue changed in Jira, fetching them again when the
  // drawer shows them.
  function forgetIssue(key) {
    issueCache.delete(key);
    for (const v of views()) if (v.key === key) loadDrawer(v, true);
  }

  // unfoldSections expands the sections holding the cards of ids.
  function unfoldSections(ids) {
    const holds = s => [...s.lanes].some(([lane, items]) => items.some(it => ids.includes(cardId(lane, it))));
    const open = sections.filter(s => secFolded(s) && holds(s)).map(s => foldKey(s.key));
    if (!open.length) return;
    for (const k of open) secFolds.delete(k);
    store.set('board.collapsedEpics', [...secFolds]);
  }

  // showCard lights up the card of a ticket, or of a Jira issue in the to-do lane, and brings it into
  // view on the Board, which shows, unfolding its lane and its section and clearing a filter that would
  // hide it; an epic of yours, which heads a section rather than being a card, shows its section.
  function showCard(key) {
    const t = ticket(key), issue = !t && jiraIssue(key);
    if (!t && yourEpicSet().has(key)) { showSection(key); return; }
    if (!t && !issue) { toast(`${key} is not on the board`); return; }
    const id = (t ? 't:' : 'j:') + key, lane = t ? dashutil.ticketLane(t, (moves.get(key) || {}).status || t.status) : 'todo';
    if (view !== BOARD) setView(BOARD);
    reveal(id);
    if (collapsed.delete(lane)) store.set('board.collapsed', [...collapsed]);
    unfoldSections([id]);
    flashes.set(id, Date.now() + FLASH);
    render();
    setTimeout(render, FLASH + 50);
    const card = secsEl && secsEl.querySelector(`.bcard[data-id="${CSS.escape(id)}"]`);
    if (card) bringIntoView(card);
    else toast(`${key} is not shown: Show older lists the tickets done before`);
  }

  // showSection brings the section of an epic of yours (key) into view on the Board, which shows: a
  // search or a filter that hides it cleared, saying so, the section unfolded and scrolled to the top,
  // and the keyboard, when the board's sections had it, on its epic's title.
  function showSection(key) {
    const a = document.activeElement, keys = el.contains(a) && !inDrawer(a);
    if (view !== BOARD) setView(BOARD);
    if (narrowed() && !narrow(boardNow()).some(s => s.key === key)) showEvery(dashutil.clearedNote(key, query, filters));
    if (secFolds.delete(foldKey(key))) store.set('board.collapsedEpics', [...secFolds]);
    render();
    const sec = secsEl && secsEl.querySelector(`.ep-sec[data-sec="${CSS.escape(key)}"]`);
    if (!sec) return;
    scrollToSection(sec);
    if (keys) focusBoard($('.ep-title', sec));
  }

  // scrollToSection scrolls the board down or up to a section, its head at the top.
  function scrollToSection(sec) {
    secsEl.scrollTop += sec.getBoundingClientRect().top - secsEl.getBoundingClientRect().top;
  }

  // ---- the views: Today, the Board and the Queue, under one header

  // dayNow is the day it is by the clock, days starting at day_start as the Today page last heard it
  // from the server (today.dayStart).
  const dayNow = () => dashutil.dayKey(Date.now(), store.get('today.dayStart', dashutil.DAY_START));

  // syncView shows the view shown and hides the others, and marks its tab: selected, and the
  // keyboard's stop in the tablist (a roving tabindex).
  function syncView() {
    if (!tabsEl) return;
    const review = reviewing();
    secsEl.classList.toggle('hidden', view !== BOARD || review);
    searchEl.classList.toggle('hidden', view !== BOARD || review);
    rbEl.classList.toggle('hidden', !review);
    modeEl.classList.toggle('hidden', view !== BOARD || !P.feature('github'));
    for (const b of modeEl.querySelectorAll('.bd-mode-opt')) b.setAttribute('aria-pressed', String(b.dataset.mode === mode()));
    const boardTab = $('#bdTabBoard', tabsEl);
    if (boardTab) boardTab.title = BOARD_TIPS[mode()];
    todayEl.classList.toggle('hidden', view !== TODAY);
    queueEl.classList.toggle('hidden', view !== QUEUE);
    for (const b of tabsEl.querySelectorAll('.bd-tab')) {
      const on = b.dataset.view === view;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    syncBadge();
    syncQueueBadge();
    syncReviewBadge();
  }

  // syncQueueBadge shows the Queue tab's badge, the tickets waiting for the dev env's lock
  // (dashutil.queueCount), hidden at 0, its tooltip naming them in turn.
  function syncQueueBadge() {
    const n = tabsEl && $('.bd-queue-badge', tabsEl);
    if (!n) return;
    const count = dashutil.queueCount(data), text = count ? String(count) : '';
    const tip = count ? `${count} waiting for the ${envName()} lock: ${dashutil.queueView(data).waiters.map(w => `#${w.pos} ${w.key}`).join(', ')}` : '';
    if (n.textContent !== text) n.textContent = text;
    if (n.title !== tip) n.title = tip;
    n.classList.toggle('hidden', !count);
  }

  // syncBadge shows Today's badge, the things that need you as today.js counts them, hidden at 0;
  // what stays as it was is left alone, as polls set it every 2.5 s.
  function syncBadge() {
    const n = tabsEl && $('#bdTabToday .bd-tab-badge', tabsEl), text = badgeN ? String(badgeN) : '';
    if (!n) return;
    if (n.textContent !== text) n.textContent = text;
    if (n.title !== badgeTip) n.title = badgeTip;
    n.classList.toggle('hidden', !badgeN);
  }

  // badge sets a count and its tooltip: Today's tab's, which today.js sets on every poll, and the
  // Review mode's ('review'), which reviewboard.js sets as its list loads.
  function badge(which, n, tip = '') {
    const count = Math.max(0, Math.floor(+n) || 0), words = count ? String(tip || '') : '';
    if (which === REVIEW_MODE) { [reviewN, reviewTip] = [count, words]; syncReviewBadge(); return; }
    if (which !== TODAY) return;
    [badgeN, badgeTip] = [count, words];
    syncBadge();
  }

  // syncReviewBadge shows the Review mode's badge, the PRs asking your review, hidden at 0.
  function syncReviewBadge() {
    const n = modeEl && $('.bd-review-badge', modeEl), text = reviewN ? String(reviewN) : '';
    if (!n) return;
    if (n.textContent !== text) n.textContent = text;
    if (n.title !== reviewTip) n.title = reviewTip;
    n.classList.toggle('hidden', !reviewN);
  }

  // tellView tells the other scripts the view shown, the Board's mode and the host of Today (cb:dash-view).
  function tellView() {
    announced = todayEl && el.contains(todayEl) ? todayEl : null;
    CB.emit('dash-view', { view, mode: mode(), host: announced });
  }

  // setBoardMode switches the Board between Implementation and Review (with GitHub on), keeping the
  // mode in the store (board.mode), and shows the Board; the other scripts hear of it as of a switch
  // of views (cb:dash-view), so that reviewboard.js draws or stops.
  function setBoardMode(next) {
    if (![IMPLEMENTATION, REVIEW_MODE].includes(next) || (next === REVIEW_MODE && !P.feature('github'))) return;
    const was = view === BOARD ? mode() : '';
    if (was) keepScroll();
    boardMode = next;
    store.set('board.mode', next);
    if (!was) { setView(BOARD); return; }
    if (was === mode()) return;
    if (ours()) hideMenu();
    switching = true;
    try { syncView(); render(true); } finally { switching = false; }
    restoreScroll();
    tellView();
  }

  // announce tells of a frame built anew while the Dashboard shows, whose host of Today is new, as a
  // switch does, so that today.js mounts into it.
  function announce() {
    if (todayEl && todayEl !== announced && !el.classList.contains('hidden')) tellView();
  }

  // setView shows a view of the Dashboard, Today, the Board or the Queue, each keeping its scroll, and
  // tells the other scripts (cb:dash-view); the store keeps the view for the day (board.view). filter
  // (states) replaces the Board's filter and clears its search, so that the Board shows the cards of
  // those states, every one; key brings that card into view on the Board, clearing a search or a
  // filter that would hide it, and lights up that ticket's row on the Queue (CB.queue.reveal).
  function setView(next, { filter, key } = {}) {
    if (!dashutil.dashViews().includes(next)) return;
    const refilter = Array.isArray(filter);
    if (refilter) {
      filters.clear();
      stage = '';
      for (const st of filter) if (dashutil.FILTER_STATES.includes(st)) filters.add(st);
      setQuery('');
    }
    if (next !== view) {
      keepScroll();
      if (ours()) hideMenu();
      view = next;
      store.set('board.view', { view, day: dayNow() });
      switching = true;
      try { syncView(); render(true); } finally { switching = false; }
      restoreScroll();
      tellView();
    } else if (refilter) render();
    if (key && view === BOARD) showCard(dashutil.parseTicketKey(key) || key);
    if (key && view === QUEUE && CB.queue) CB.queue.reveal(key);
  }

  // morning picks the view a show of the hidden Dashboard opens on (dashutil.initialView): Today on
  // its first show of a new day unless Open Today first each morning is off (board.todayFirst), else
  // the view shown last. It answers whether that is another view than the one shown.
  function morning() {
    const next = dashutil.initialView({ stored: store.get('board.view', null), todayFirst: store.get('board.todayFirst', true), today: dayNow() });
    store.set('board.view', next);
    if (next.view === view) return false;
    view = next.view;
    return true;
  }

  const focusTab = () => { const b = tabsEl && $(`.bd-tab[data-view="${view}"]`, tabsEl); if (b) b.focus({ preventScroll: true }); };

  // tabKey moves between the tabs with ←, →, Home and End, as a tablist does, showing the view of the
  // tab it lands on.
  function tabKey(e) {
    const tab = e.target.closest && e.target.closest('.bd-tab');
    if (!tab || e.altKey || e.ctrlKey || e.metaKey) return false;
    const views = dashutil.dashViews(), at = views.indexOf(view);
    const steps = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: views.length - 1 };
    if (!Object.hasOwn(steps, e.key)) return false;
    e.preventDefault();
    setView(views[(steps[e.key] + views.length) % views.length]);
    focusTab();
    return true;
  }

  // typing reports whether keys typed at a node are text: a box, a list to pick from, or text being edited.
  const typing = n => !!n && (!!n.isContentEditable || !!(n.closest && n.closest('input, textarea, select')));

  // askKey opens Ask a Question on A, typed anywhere on the Dashboard but in a box, the drawer, the
  // session panel, a menu or a dialog, and never with Ctrl, Alt or Cmd.
  function askKey(e) {
    if (String(e.key).toLowerCase() !== ASK_KEY || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return false;
    if (typing(e.target) || inDrawer(e.target) || inPanel(e.target) || menuShown() || document.querySelector('.modal')) return false;
    e.preventDefault();
    askQuestion();
    return true;
  }

  // askQuestion opens Ask a Question (CB.askSpace.ask, askspace.js).
  function askQuestion() {
    if (CB.askSpace && typeof CB.askSpace.ask === 'function') CB.askSpace.ask();
    else toast('Ask a Question is not available here');
  }

  // viewKey shows Today on T, the Board on B, the Queue on Q and the Board in Review mode on R (with
  // GitHub on), typed anywhere on the Dashboard but in a box, the drawer, the session panel, a menu or
  // a dialog, and never with Ctrl, Alt or Cmd; the keyboard goes to the tab of the view shown.
  function viewKey(e) {
    const key = String(e.key).toLowerCase(), review = key === REVIEW_KEY && P.feature('github');
    const next = VIEW_KEYS[key];
    if ((!next && !review) || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return false;
    if (typing(e.target) || inDrawer(e.target) || inPanel(e.target) || menuShown() || document.querySelector('.modal')) return false;
    e.preventDefault();
    if (review) setBoardMode(REVIEW_MODE); else setView(next);
    focusTab();
    return true;
  }

  // bringIntoView scrolls the board sideways and down to a card, below its section's head and its
  // lane's, which stay at the top as the board scrolls.
  function bringIntoView(card) {
    if (!secsEl || !secsEl.contains(card)) return;
    const head = $('.ep-head', card.closest('.ep-sec')), laneHead = $('.lane-head', card.closest('.lane'));
    const box = secsEl.getBoundingClientRect(), cr = card.getBoundingClientRect();
    if (cr.left < box.left) secsEl.scrollLeft -= box.left - cr.left + 12;
    else if (cr.right > box.right) secsEl.scrollLeft += cr.right - box.right + 12;
    const top = box.top + head.offsetHeight + laneHead.offsetHeight;
    if (cr.top < top) secsEl.scrollTop -= top - cr.top + 8;
    else if (cr.bottom > box.bottom) secsEl.scrollTop += cr.bottom - box.bottom + 8;
  }

  // closeWorkspaceTab closes a cleaned-up ticket's workspace tab, when the workspace strip offers it.
  function closeWorkspaceTab(path) {
    if (path && CB.ws && typeof CB.ws.close === 'function') CB.ws.close(path);
  }

  const ACTIONS = {
    refresh: () => startRefresh(),
    cleanup: () => cleanupDialog(),
    ask: () => askQuestion(),
    more: (d, b) => openMenu(d.id, b.getBoundingClientRect()),
    attach: d => attach(d.name),
    resume: d => resume(d.name),
    restart: d => restart(d.key),
    'resume-outside': d => { const s = session(d.sid); if (s) resumeClaude(s, s.ticket); },
    clean: d => cleanDialog(d.key),
    fold: (d, b) => { if (!narrowed()) fold(d.lane, b); },
    older: () => toggleOlder(),
    'show-dismissed': () => toggleDismissed(),
    dismiss: () => dismiss(),
    view: d => setView(d.view, d.filter ? { filter: d.filter.split(',') } : {}),
    'board-mode': d => setBoardMode(d.mode),
    filter: d => toggleFilter(d.state),
    stage: d => toggleStage(d.stage),
    'filter-clear': () => clearFilter(),
    'search-clear': () => clearSearch(),
    'show-all': () => showEvery(),
    'jira-search': () => searchJiraNow(),
    assign: d => assignToMe(d.key),
    track: d => trackIssue(d.key),
    untracked: (d, b) => untrackedMenu(b),
    'sec-fold': d => { if (!narrowed()) foldSection(d.sec); },
    'add-todo': () => newTicketSession('', { mode: 'local', start: false }),
    show: d => withDashboard(() => showCard(d.key)),
    'queue-show': d => withDashboard(() => { if (dr) closeDrawer(); setView(QUEUE, { key: d.key }); }),
    sessions: (d, b) => sessionsMenu(d.id, b),
    prs: (d, b) => prsMenu(d.id, b),
    'jira-mark': (d, b) => jiraMenu(d.id, b),
  };

  // ---- Clean Up

  // cleanDialog shows what the ticket tool's clean KEY would remove (its dry run) and what else of the
  // ticket goes with it (the server's belongings: its Agent tab conversations, review, drafts, a queued
  // pull, its dev env lock…), and runs it, after ending the ticket's terminal sessions and its running
  // jobs (End sessions, which names what it ends, unticked while one is at work) and marking it done
  // when asked, and archives it after if asked; its outcome says what went and what stayed, and why.
  // Opened from the ticket's workspace (fromWorkspace: its Clean Up… button, its tab's menu, the
  // palette), a clean that went through shows the Board and closes the workspace's tab, the outcome
  // still in the dialog, and a dialog closed otherwise gives the keyboard back to what opened it. With
  // markDone (a drop on Done) it is Mark Done & Clean Up, which marks a merged ticket done too. With
  // merge (a move to the merged lane from the Board, moveClean) it is the move there & Clean Up: Move &
  // Clean Up moves the ticket first as moveTo does, Jira and its confirm included, as the tool's clean
  // cleans only merged tickets, and cleans it once it moved (dashutil.cleanRun), a move that does not
  // happen, or one the dialog is closed during, cleaning nothing; Just Move, which works while the dry
  // run runs, moves it alone. Neither moves a ticket back that went on to the merged lane
  // or Done after the dialog opened (stays). It offers neither Mark done nor Archive: a merged ticket
  // stays on the board until Jira has it done.
  async function cleanDialog(key, { markDone = false, merge = false, fromWorkspace = false } = {}) {
    const t = ticket(key);
    if (!t) { toast(`${key} is not on the board`); return; }
    closeHelp();
    document.querySelector('.modal.dash-clean')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-clean';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    const space = (t.space && t.space.path) || '';
    let names = dashutil.killable(data, key, space), busy = dashutil.busyKillable(data, names);
    const finished = dashutil.isFinished(t.status);
    const status = P.statusLabel(t.status);
    const named = merge ? `Move to ${h(P.laneName(MERGED))} &amp; Clean Up` : markDone ? 'Mark Done &amp; Clean Up' : 'Clean Up';
    // killLabel words End sessions: the terminals it kills (names) and the running jobs it stops (jobs,
    // the dry run's belonging of them), and what of them is at work, which ending stops and which only
    // the user's tick ends: the terminals the board shows at work (busy), else what the dry run says
    // runs in them (work)
    const killLabel = (jobs = null, work = '') => {
      const n = names.length, k = jobs ? list(jobs.names).length || 1 : 0;
      if (!n && !k) return `No terminal sessions for ${h(key)}`;
      const what = [n ? `kill ${n} terminal session${n === 1 ? '' : 's'}` : '', k ? `stop ${k} running job${k === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
      const atWork = [busy.length ? busy.map(b => `${b.name} is ${b.state}`).join(', ') : work, jobs ? jobs.note || 'at work' : ''].filter(Boolean).join('; ');
      return `End sessions: ${h(what)} for ${h(key)}` + (atWork ? ` <span class="dc-note warn">${h(atWork)}: ending stops what it does</span>` : '');
    };
    m.innerHTML = `<div class="form"><h2>${named} ${h(key)}</h2>${t.title ? `<div class="dc-title">${h(t.title)}</div>` : ''}
      ${merge ? `<div class="dsub-note dc-first">${h(dashutil.mergeFirst(t))}</div>` : ''}
      <label>What <code>${h(tool())} clean ${h(key)}</code> removes</label>
      <div class="dc-out" tabindex="0"><span class="spin"></span>Running ${h(tool())} clean ${h(key)} --dry-run…</div>
      <label class="dc-ends-head hidden">What else of ${h(key)} goes with it</label>
      <div class="dc-ends hidden" tabindex="0"></div>
      <div class="dc-opts">
        <label class="dc-check dc-kill${names.length ? '' : ' off'}"${names.length ? ` title="${h(names.join('\n'))}"` : ''}><input type="checkbox" class="kill"${names.length ? (busy.length ? '' : ' checked') : ' disabled'}>
          <span class="dc-kill-label">${killLabel()}</span></label>
        ${finished || merge ? '' : `<label class="dc-check"><input type="checkbox" class="done"${markDone ? ' checked' : ''}><span>Mark done first <span class="dc-note">${h(key)} is ${h(status)}; ${h(tool())} clean only cleans merged or done tickets</span></span></label>`}
        ${merge ? '' : '<label class="dc-check"><input type="checkbox" class="arch"><span>Archive after cleaning <span class="dc-note">moves the ledger entry out of the board</span></span></label>'}
        <label class="dc-check dc-force hidden"><input type="checkbox" class="force"><span>Force <span class="dc-note">discards what blocks it, after backing the uncommitted changes and unpushed commits up to ${h(P.get().dirs.tickets)}/.backups</span></span></label>
      </div>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button>${merge ? '<button class="btn move">Just Move</button>' : ''}<button class="btn danger ok" disabled>${merge ? 'Move &amp; Clean Up' : markDone ? 'Mark Done &amp; Clean Up' : 'Clean Up'}</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [out, kill, done, arch, force, err, ok, cancel, justMove, endsHead, endsBox] =
      ['.dc-out', '.kill', '.done', '.arch', '.force', '.err', '.btn.ok', '.btn.cancel', '.btn.move', '.dc-ends-head', '.dc-ends'].map(s => $(s, m));
    let dry = false, blocked = false, retry = false, running = false, closed = false, moved = false, plan = '', ends = [];
    // paintEnds lists what else of the ticket goes, as End sessions stands: its live work stays without it
    const paintEnds = () => {
      endsBox.innerHTML = endsHTML(ends, { live: kill.checked && !kill.disabled });
      for (const el of [endsHead, endsBox]) el.classList.toggle('hidden', !ends.length);
    };
    kill.addEventListener('change', paintEnds);
    const close = () => { closed = true; m.remove(); if (!document.querySelector('.modal')) back.classList.add('hidden'); back.onclick = null; giveBack(opener); };
    // stays says why the ticket is not moved: it went on to the merged lane or Done after the dialog
    // opened (a refresh closed it out, say), where it stays; '' otherwise
    const stays = () => { const now = ticket(key); return !finished && now && dashutil.isFinished(now.status) ? `${key} is in ${P.statusLabel(now.status)} already` : ''; };
    const label = () => (merge ? 'Move & ' : markDone ? 'Mark Done & ' : '') + (blocked && force.checked ? 'Force Clean Up' : 'Clean Up');
    const ready = () => {
      ok.disabled = running || !dry || (!merge && !finished && !done.checked) || (blocked && !force.checked);
      if (justMove) justMove.disabled = running;
      if (!retry) ok.textContent = label();
    };
    back.onclick = close;
    cancel.onclick = close;
    ok.onclick = run;
    if (justMove) justMove.onclick = () => { const why = stays(); close(); if (why) toast(why); else moveTo(key, MERGED); };
    if (done) done.addEventListener('change', ready);
    force.addEventListener('change', () => {
      err.textContent = force.checked ? 'Force backs up, then discards, what blocks it above' : `${tool()} clean refuses until what blocks it above is fixed, or Force`;
      ready();
    });
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    cancel.focus();

    const r = await post('tickets/clean', { key, dryRun: true }).catch(failed);
    if (closed) return;
    const step = r.json && list(r.json.steps)[0];
    if (r.ok && r.json && r.json.ok !== false && step) {
      plan = (step.output || '').trimEnd() || '(no output)';
      out.textContent = plan;
      dry = true;
      ends = list(r.json.belongings);
      offerKill(list(r.json.sessions), ends);
      paintEnds();
      if (/blocked by:/.test(step.output || '')) {
        blocked = true;
        $('.dc-force', m).classList.remove('hidden');
        err.textContent = `${tool()} clean refuses until what blocks it above is fixed, or Force`;
      }
    } else {
      out.textContent = (step && step.output) || said(r);
      out.classList.add('bad');
      err.textContent = 'The dry run failed, so there is nothing to clean up';
    }
    ready();

    // offerKill has End sessions go by what the dry run found (sessions, and its belongings, items): the
    // terminals it kills, those the board knows of and any other working in the ticket's space, and its
    // running jobs (an Agent tab answer being written in its workspace, a walkthrough job), which it
    // stops too. It is unticked while one of them is at work, as a terminal at work leaves it, and
    // ticked for terminals found idle where there were none to kill.
    function offerKill(sessions, items) {
      names = [...new Set([...names, ...sessions.filter(Boolean)])].sort();
      busy = dashutil.busyKillable(data, names);
      const jobs = items.find(b => b && b.kind === 'jobs'), terms = items.find(b => b && b.kind === 'terminals');
      const work = terms && terms.busy ? terms.note || 'at work' : '', row = kill.closest('.dc-check'), was = kill.disabled;
      kill.disabled = !names.length && !jobs;
      if (busy.length || work || jobs || kill.disabled) kill.checked = false;
      else if (was) kill.checked = true;
      row.classList.toggle('off', kill.disabled);
      if (names.length) row.title = names.join('\n'); else row.removeAttribute('title');
      $('.dc-kill-label', m).innerHTML = killLabel(jobs, work);
    }

    async function run() {
      const body = { key, dryRun: false, killSessions: kill.checked && !kill.disabled, markDone: !!(done && done.checked), archive: !!(arch && arch.checked), force: blocked && force.checked };
      const inputs = [kill, done, arch, force].filter(c => c && !c.disabled);
      running = true;
      ready();
      err.textContent = '';
      for (const c of inputs) c.disabled = true;
      out.classList.remove('bad');
      const spin = what => { if (!closed) out.innerHTML = `<span class="spin"></span>${h(what)}`; };
      const { moved: move, cleaned: res } = await dashutil.cleanRun({
        move: merge && !moved ? () => {
          const why = stays();
          if (why) return { ok: true, text: why };
          spin(`Moving ${key} to ${P.laneName(MERGED)}…`);
          return moveTo(key, MERGED);
        } : null,
        clean: () => { spin(`Cleaning up ${key}…`); return post('tickets/clean', body).catch(failed); },
        closed: () => closed,
      });
      running = false;
      if (move && !move.ok) {
        if (closed) { toast(`Nothing was cleaned: ${move.text}`, 6000); return; }
        out.textContent = plan;
        err.textContent = `Nothing was cleaned: ${move.text}`;
        for (const c of inputs) c.disabled = false;
        ready();
        return;
      }
      if (!res) { toast(`${move.text}; nothing was cleaned, as Clean Up was closed`, 6000); return; }
      if (move) {
        moved = true;
        justMove.classList.add('hidden');
      }
      const j = res.json || {}, good = res.ok && j.ok === true;
      if (good) {
        // the Board first: closing the tab shown would show the one beside it, over the Board
        if (fromWorkspace) showBoard();
        closeWorkspaceTab(space);
        if (markDone && t.status === 'merged' && !body.archive) moveTo(key, 'done');
        // the outcome lists what went in its place
        endsHead.classList.add('hidden');
        endsBox.classList.add('hidden');
      }
      poll();
      if (closed) { toast(good ? `${key} cleaned up` : `Cleaning up ${key} failed: ${said(res)}`, 6000); return; }
      out.innerHTML = (move ? `<div class="dc-step"><div class="dc-cmd"><span>${h(move.text)}</span></div></div>` : '') + stepsHTML(j, res, key);
      out.scrollTop = out.scrollHeight;
      if (good) {
        ok.classList.add('hidden');
        cancel.textContent = 'Close';
        cancel.classList.add('primary');
        cancel.focus();
        return;
      }
      const bad = list(j.steps).find(s => s.exitCode !== 0);
      err.textContent = bad ? `Stopped at ${bad.cmd} (exit ${bad.exitCode})` : 'Clean up failed';
      out.classList.add('bad');
      retry = true;
      ok.textContent = 'Try Again';
      for (const c of inputs) c.disabled = false;
      ready();
    }
  }

  // stepsHTML shows each step a clean or a move back to the to-do lane of ticket key ran, its output and
  // exit code, then what else of the ticket ended (ended: what went and what stayed), where it kept
  // what it set aside (notes) and what it could not do after them, which did not fail it (warnings);
  // the killed sessions come before the tool's clean that runs after them, not before a dry run of it
  // ahead of them.
  function stepsHTML(j, res, key) {
    const steps = list(j.steps), killed = list(j.killed), notes = list(j.notes).filter(Boolean), warnings = list(j.warnings).filter(Boolean);
    if (!steps.length && !killed.length && !notes.length && !warnings.length) return `<div class="dc-text">${h(j.error || res.text || 'No output')}</div>`;
    const stepHTML = s => `<div class="dc-step"><div class="dc-cmd"><span>$ ${h(s.cmd)}</span><span class="dc-exit ${s.exitCode === 0 ? 'pass' : 'fail'}">exit ${h(s.exitCode)}</span></div>` +
      (s.output ? `<div class="dc-text">${h(String(s.output).trimEnd())}</div>` : '') + '</div>';
    const killedHTML = killed.length ? `<div class="dc-step"><div class="dc-cmd"><span>Killed ${h(killed.join(', '))}</span></div></div>` : '';
    const at = steps.findIndex(s => / clean /.test(` ${s.cmd} `) && !/ --dry-run /.test(` ${s.cmd} `));
    const parts = steps.map(stepHTML);
    parts.splice(at < 0 ? parts.length : at, 0, killedHTML);
    const ended = list(j.ended).length ? `<div class="dc-step"><div class="dc-cmd"><span>What else of ${h(key)} ended</span></div>${endsHTML(j.ended, { outcome: true })}</div>` : '';
    return parts.join('') + ended + notes.map(n => `<div class="dc-step dc-note">${h(n)}</div>`).join('') +
      warnings.map(w => `<div class="dc-step dc-warn">${h(w)}</div>`).join('');
  }

  // endsHTML lists what else a ticket leaves beyond its tool's clean, a preview's belongings or an
  // outcome's ended (dashutil.endLines), a row per kind: what goes, marked when it is at work, and what
  // stays, and why. live false keeps the live work, as End sessions unticked does. An outcome's rows
  // say of each what became of it (the server's note), or that it stayed, and why.
  function endsHTML(items, { live = true, outcome = false } = {}) {
    return dashutil.endLines(items, { live }).map(l => {
      const said = l.goes ? (outcome ? l.note || 'went' : l.note) : `${outcome ? 'stayed' : 'stays'}: ${l.why || 'kept'}`;
      return `<div class="dc-end ${l.goes ? 'goes' : 'stays'}${l.busy && !outcome ? ' busy' : ''}">` +
        `<span class="dc-end-mark" aria-hidden="true">${l.goes ? '•' : '◦'}</span><span class="dc-end-text">${h(l.text)}` +
        (said ? ` <span class="dc-note${l.busy && !outcome ? ' warn' : ''}">${h(said)}</span>` : '') + '</span></div>';
    }).join('');
  }

  // giveBack gives the keyboard back to what had it as a dialog opened (opener) while that is still a
  // control shown, as the workspace's top bar button; else the board takes it while it shows
  // (keepFocus).
  function giveBack(opener) {
    if (opener && opener !== document.body && opener.isConnected && opener.getClientRects().length && !document.querySelector('.modal')) opener.focus({ preventScroll: true });
    if (document.activeElement !== opener) keepFocus(opener);
  }

  // showBoard shows the Board, as a clean from a ticket's workspace ends there.
  function showBoard() {
    if (CB.ws && typeof CB.ws.showDashboard === 'function') CB.ws.showDashboard(); else show();
    setView(BOARD);
  }

  // ---- Clean Up from a ticket's workspace

  // cleanable is the ticket whose Clean Up a workspace (path) offers: the ticket whose own space it is,
  // on the Board, while the ticket tool is on; '' for any other workspace, and before the first poll.
  function cleanable(path) {
    if (!path || !P.feature('ticketTool') || !data) return '';
    const ask = CB.ws && typeof CB.ws.askSpace === 'function' ? CB.ws.askSpace(path) : null;
    const key = dashutil.workspaceTicket(data, path, ask), t = key && ticket(key);
    return t && t.space && t.space.path === path ? key : '';
  }

  // cleanWorkspace opens Clean Up for the ticket of a workspace (path), as from that workspace: a clean
  // that goes through closes its tab and shows the Board.
  function cleanWorkspace(path) {
    const key = cleanable(path);
    if (!key) { toast('Clean Up is for a ticket\'s own workspace on the Board'); return; }
    cleanDialog(key, { fromWorkspace: true });
  }

  // renderWsClean shows the top bar's Clean Up… while the workspace shown is a ticket's own (cleanable).
  function renderWsClean() {
    const b = $('#tbClean');
    if (!b) return;
    if (!b.dataset.bound) {
      b.dataset.bound = '1';
      b.addEventListener('click', () => { const ws = CB.ws && CB.ws.active(); if (ws) cleanWorkspace(ws.stack ? ws.stack.parent : ws.path); });
    }
    const ws = CB.ws && CB.ws.active(), key = ws ? cleanable(ws.stack ? ws.stack.parent : ws.path) : '';
    b.classList.toggle('hidden', !key);
    if (!key) return;
    b.title = `Clean Up ${key}: end its sessions and jobs, then ${tool()} clean removes its workspace; shows what goes and asks first`;
    b.setAttribute('aria-label', `Clean Up ${key}…`);
  }
  CB.on('workspace', renderWsClean);
  CB.on('dashboard', renderWsClean);

  // ---- the Board's Clean up

  // cleanupButton is Clean up in the Board's header, while the ticket tool is on, which the cleanup
  // routes need: it counts the finished tickets that keep a workspace (dashutil.cleanupCandidates), off
  // at none, and spins while a cleanup runs: the one this page started, the dialog closed or not, or
  // one the board says has tickets yet to finish (cleaningUp), another page's or one whose answer broke
  // off.
  function cleanupButton() {
    if (!tool()) return '';
    const away = list(data && data.cleaningUp);
    if (cleaning || away.length) {
      const tip = cleaning ? `Cleaning up ${cleaning.done} of ${cleaning.total}…` : `Cleaning up ${away.join(', ')}…`;
      return `<button class="tbtn bd-cleanup" disabled title="${h(tip)}" aria-label="Cleaning up">` +
        `<span class="spin"></span><span class="bd-label">Cleaning up</span><span class="bd-n">${cleaning ? `${cleaning.done}/${cleaning.total}` : away.length}</span></button>`;
    }
    const n = dashutil.cleanupCandidates(data, movesNow()).length, l = dashutil.cleanupLabel(n);
    return `<button class="tbtn bd-cleanup" data-act="cleanup"${n ? '' : ' disabled'} title="${h(l.tip)}" aria-label="${h(l.text)}">` +
      `${ICON_BROOM}<span class="bd-label">Clean up</span><span class="bd-n">${n}</span></button>`;
  }

  // postLines posts a board action whose answer is a line of JSON per ticket, written as each lands
  // (application/x-ndjson), handing each line to each as it comes: {ok, status, text, lines}, a
  // refusal of the whole request read as answer reads it, or the lines read.
  async function postLines(path, body, each) {
    const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok || !res.body) return { ...(await answer(res)), lines: [] };
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader(), lines = [];
    for (let rest = '', end = false; !end;) {
      const { value, done } = await reader.read();
      end = done;
      const got = dashutil.jsonLines(rest + (value || ''), end);
      rest = got.rest;
      for (const line of got.lines) { lines.push(line); each(line); }
    }
    return { ok: true, status: res.status, text: '', lines };
  }

  // cleanupDialog is the Board's Clean up: a row per finished ticket that keeps a workspace, in the
  // Board's order, each checked at first and previewed at once by a dry run of POST
  // /api/tickets/cleanup, which says what goes (the ticket tool's dry run of its clean and the terminals
  // killed) and whether it is marked done, or why it cannot be cleaned up now: such a row is unchecked
  // and off, with its reason. Clean up N, on once every row is known, cleans up the checked ones, one at
  // a time on the server, each row showing its outcome as it lands, then toasts what it did and reads
  // the board again. Cancel before it starts changes nothing; closing the dialog while it runs stops
  // nothing, and the header's button spins until the run ends. An answer that breaks off leaves the
  // server running (it goes on when its client leaves): the rows it gave no answer for say so, and the
  // header's button spins while the board says the run has tickets yet to finish.
  async function cleanupDialog() {
    const cands = dashutil.cleanupCandidates(data, movesNow());
    if (!cands.length) { toast('No finished ticket has a workspace left'); return; }
    if (cleaning || list(data && data.cleaningUp).length) { toast('A cleanup is running already'); return; }
    closeHelp();
    document.querySelector('.modal.dash-clean')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-clean dash-cleanup';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    const rowHTML = t => `<label class="cu-row" data-key="${h(t.key)}" data-state="checking"><input type="checkbox" class="cu-pick" checked>` +
      `<span class="cu-main"><span class="cu-head"><span class="cu-key">${h(t.key)}</span><span class="cu-title" title="${h(t.title || '')}">${h(t.title || '')}</span>` +
      `<span class="cu-lane">${h(dashutil.cleanupLane(t))}</span></span><span class="cu-plan"><span class="spin"></span>Checking…</span></span></label>`;
    m.innerHTML = `<div class="form"><h2>Clean up finished tickets</h2><div class="dsub-note cu-what">${h(dashutil.cleanupWhat())}</div>
      <div class="cu-rows" tabindex="-1">${cands.map(rowHTML).join('')}</div>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn danger ok" disabled>Clean up</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [err, ok, cancel] = ['.err', '.btn.ok', '.btn.cancel'].map(s => $(s, m));
    const rows = new Map(cands.map(t => [t.key, { t, el: $(`.cu-row[data-key="${CSS.escape(t.key)}"]`, m), line: null }]));
    let checked = false, running = false, closed = false;
    const close = () => { closed = true; m.remove(); if (!document.querySelector('.modal')) back.classList.add('hidden'); back.onclick = null; keepFocus(opener); };
    const box = r => $('.cu-pick', r.el);
    const picked = () => [...rows.values()].filter(r => !box(r).disabled && box(r).checked);
    const ready = () => {
      const n = picked().length;
      ok.disabled = running || !checked || !n;
      ok.textContent = `Clean up ${n}`;
    };
    // holdFocus keeps the keyboard in the dialog while it is open: closing a cleaned-up ticket's
    // workspace tab hands it to the board behind (workspaces.js)
    const holdFocus = () => { if (!closed && !m.contains(document.activeElement)) cancel.focus({ preventScroll: true }); };
    // paint shows a row's state (checking, ready, blocked, running, cleaned, failed, or unknown when the
    // run's answer broke off before it) and its text: what goes, then on a line of its own what follows,
    // or why not
    const paint = (r, state, text, then = '') => {
      r.el.dataset.state = state;
      $('.cu-plan', r.el).innerHTML = (state === 'checking' || state === 'running' ? '<span class="spin"></span>' : '') + h(text) +
        (then ? ` <span class="cu-then">${h(then)}</span>` : '');
    };
    back.onclick = close;
    cancel.onclick = close;
    ok.onclick = run;
    m.addEventListener('change', e => { if (e.target.classList.contains('cu-pick')) ready(); });
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    cancel.focus();
    ready();

    const preview = await postLines('tickets/cleanup', { keys: [...rows.keys()], dryRun: true }, line => {
      const r = rows.get(line && line.key);
      if (!r || closed) return;
      r.line = line;
      const p = dashutil.cleanupPlan(r.t, line);
      if (!p.ok) { box(r).checked = false; box(r).disabled = true; }
      paint(r, p.ok ? 'ready' : 'blocked', p.goes, p.then);
      ready();
    }).catch(failed);
    if (closed) return;
    for (const r of rows.values()) {
      if (r.line) continue;
      box(r).checked = false;
      box(r).disabled = true;
      paint(r, 'blocked', 'Not checked: ' + (preview.ok ? 'the dry run gave no answer for it' : said(preview)));
    }
    if (!preview.ok) err.textContent = 'The dry run failed: ' + said(preview);
    checked = true;
    ready();

    async function run() {
      const go = picked();
      if (!go.length) return;
      running = true;
      cleaning = { done: 0, total: go.length };
      for (const r of rows.values()) box(r).disabled = true;
      ok.classList.add('hidden');
      cancel.textContent = 'Close';
      cancel.classList.add('primary');
      cancel.focus();
      err.textContent = '';
      render();
      const turn = () => { const next = go.find(r => !r.done); if (next && !closed) paint(next, 'running', 'Cleaning up…'); };
      turn();
      const got = [];
      const res = await postLines('tickets/cleanup', { keys: go.map(r => r.t.key) }, line => {
        const r = rows.get(line && line.key);
        if (!r) return;
        got.push(line);
        r.done = true;
        cleaning = { ...cleaning, done: cleaning.done + 1 };
        const out = dashutil.cleanupOutcome(r.t, line);
        if (out.ok) { closeWorkspaceTab((r.t.space && r.t.space.path) || ''); holdFocus(); }
        if (!closed) paint(r, out.ok ? 'cleaned' : 'failed', out.text);
        turn();
        render();
      }).catch(failed);
      running = false;
      cleaning = null;
      // no status: the answer broke off, or never came, and the server may go on; else it refused the
      // whole request, or answered every ticket it ran
      const lost = !res.ok && !res.status, left = go.filter(r => !r.done);
      for (const r of left) {
        if (!closed) paint(r, lost ? 'unknown' : 'failed', lost ? dashutil.CLEANUP_LOST : 'Not cleaned up: ' + (res.ok ? 'the cleanup gave no answer for it' : said(res)));
      }
      toast(res.ok || lost ? dashutil.cleanupSummary(got, lost ? left.length : 0) : 'Clean up failed: ' + said(res), 6000);
      if (!res.ok && !lost && !closed) err.textContent = 'Clean up failed: ' + said(res);
      holdFocus();
      poll();
    }
  }

  // ---- back to the to-do lane

  // The refusal of POST /api/tickets/todo for what blocks the clean, which Force discards.
  const TODO_BLOCKED = 'blocked';

  // backRule is what sending a ticket back to the to-do lane does, as a drop there does it
  // (dashutil.dropRule of its drag info): {act: 'todo'}, with refuse saying why it cannot go; null where
  // it does not apply.
  const backRule = key => { const c = cardInfo('t:' + key); return c ? dashutil.dropRule(c, TODO) : null; };

  // strandedName names a session outside Workbench's terminals for the warning that it keeps running.
  const strandedName = s => [dashutil.sessionName(s) || `A ${agentOf(s) || 'claude'} session`, s.host && s.host.app && `in ${s.host.app}`].filter(Boolean).join(' ');

  // atWork is the sessions at work the board knows of (busy, dashutil.busyKillable), with those a dry
  // run names (more: names, or {name, state}), once each, by name.
  function atWork(busy, more) {
    const all = new Map(busy.map(b => [b.name, b.state]));
    for (const b of list(more)) {
      const name = typeof b === 'string' ? b : b && b.name;
      if (name && !all.has(name)) all.set(name, (b && b.state) || 'working');
    }
    return [...all].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([name, state]) => ({ name, state }));
  }

  // todoDialog sends a ticket back to the to-do lane (POST /api/tickets/todo), as a drop there or its
  // menu item asks, once it said what that does: its Jira issue back to the workflow's first reopen
  // status, as a dry run reads it; its terminals ended, and any other working in its space, a session
  // at work only once Stop is ticked; its space and ticket branches removed, as the dry run of the
  // ticket tool's clean KEY --reset lists them (Force where that is blocked), the branches origin keeps
  // said to be what a restart resumes from; its review set aside, drafts and all; and off the working
  // lanes, a Jira ticket archived, so that it is a Jira issue of the to-do lane again, a no-ticket item
  // waiting there with its brief. A session working
  // in the space outside Workbench's terminals is warned of, as it keeps running. A run refused or
  // failing partway is checked again before Try Again, Force and Stop unticked. A ticket that cannot
  // go back (backRule) gets a toast saying why instead.
  async function todoDialog(key) {
    const t = ticket(key), rule = t ? backRule(key) : null;
    if (!t) { toast(`${key} is not on the board`); return; }
    const todo = P.laneName(TODO), backLabel = dashutil.backLabel();
    if (!rule) { toast(t.status === TODO ? `${key} is in ${todo} already` : `${key} does not go back to ${todo}`); return; }
    if (rule.refuse) { toast(`${key}: ${rule.refuse}`, 5000); return; }
    closeHelp();
    document.querySelector('.modal.dash-clean')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-clean dash-todo';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    const nt = dashutil.isNoTicket(t), space = (t.space && t.space.path) || '', aside = dashutil.reviewAside(t.review);
    const stranded = dashutil.strandedSessions(data, space).map(s => `<div class="dc-note warn">${h(strandedName(s))} keeps running in a deleted folder; quit it yourself</div>`).join('');
    m.innerHTML = `<div class="form"><h2>${h(backLabel)} ${h(key)}</h2>${t.title ? `<div class="dc-title">${h(t.title)}</div>` : ''}
      <div class="dsub-note dt-plan"></div>
      <label>What <code>${h(tool())} clean ${h(key)} --reset</code> removes</label>
      <div class="dc-out" tabindex="0"><span class="spin"></span>Running ${h(tool())} clean ${h(key)} --reset --dry-run…</div>
      <label class="dc-ends-head hidden">What else of ${h(key)} goes with it</label>
      <div class="dc-ends hidden" tabindex="0"></div>
      <div class="dc-opts">
        <div class="dc-line dt-terms"></div>
        <label class="dc-check dt-stop hidden"><input type="checkbox" class="stop"><span class="dt-stop-label"></span></label>
        ${stranded}
        <div class="dc-note dt-origin hidden"></div>
        ${aside ? `<div class="dc-note">${h(aside)}</div>` : ''}
        <label class="dc-check dc-force hidden"><input type="checkbox" class="force"><span>Force <span class="dc-note">discards what blocks it, after backing the uncommitted changes, untracked files and unpushed commits up to ${h(P.get().dirs.tickets)}/.backups</span></span></label>
      </div>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn danger ok" disabled>${h(backLabel)}</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [plan, out, terms, stopRow, stopLabel, stop, origin, forceRow, force, err, ok, cancel] =
      ['.dt-plan', '.dc-out', '.dt-terms', '.dt-stop', '.dt-stop-label', '.stop', '.dt-origin', '.dc-force', '.force', '.err', '.btn.ok', '.btn.cancel'].map(s => $(s, m));
    let names = dashutil.killable(data, key, space), busy = dashutil.busyKillable(data, names), inSpace = [];
    let dry = false, blocked = false, toldBusy = false, retry = false, running = false, closed = false, halt = '', dryText = '';
    const mustStop = () => busy.length > 0 || toldBusy;
    const close = () => { closed = true; m.remove(); if (!document.querySelector('.modal')) back.classList.add('hidden'); back.onclick = null; keepFocus(opener); };
    const ready = () => {
      ok.disabled = running || !dry || !!halt || (mustStop() && !stop.checked) || (blocked && !force.checked);
      if (!retry) ok.textContent = blocked && force.checked ? `Force ${backLabel}` : backLabel;
    };
    // paintTerms says which terminals end, as their workspace goes, those of another workspace working
    // in it named so, and asks to stop those at work.
    const paintTerms = () => {
      const named = names.map(n => (inSpace.includes(n) ? `${n} (another workspace's, working in its space)` : n));
      terms.textContent = !names.length ? `No terminal sessions of ${key} to end`
        : `Ends ${names.length === 1 ? 'its terminal session' : `its ${names.length} terminal sessions`}, ${named.join(', ')}, as its workspace goes away`;
      stopRow.classList.toggle('hidden', !mustStop());
      const what = busy.length ? busy.map(b => `${b.name} (${b.state})`).join(', ') : 'its sessions at work';
      stopLabel.innerHTML = `Stop ${h(what)} <span class="dc-note warn">ending ${busy.length === 1 ? 'it stops what it is' : 'them stops what they are'} doing</span>`;
    };
    // paintPlan says what happens (dashutil.todoPlan), by the Jira issue the dry run read (jira).
    const paintPlan = jira => {
      const p = dashutil.todoPlan(key, { noTicket: nt, jira });
      halt = p.stop;
      plan.innerHTML = h(p.text) + (p.warn ? ` <span class="warn">${h(p.warn)}</span>` : '');
    };
    // applyDry takes what a dry run answered (j, its step): the terminals that end, those at work, the
    // plan, Force while the cleanup is blocked, and what origin keeps. A first dry run adds the
    // terminals to those the board knows of; one after a failed run (fresh) goes by its own alone.
    const applyDry = (j, step, fresh) => {
      dryText = (step.output || '').trimEnd() || '(no output)';
      names = [...new Set([...(fresh ? [] : names), ...list(j.sessions).filter(Boolean)])].sort();
      inSpace = list(j.inSpace).filter(Boolean);
      busy = atWork(fresh ? [] : dashutil.busyKillable(data, names), j.busy);
      paintTerms();
      paintPlan(j.jira || null);
      blocked = /blocked by:/.test(step.output || '');
      forceRow.classList.toggle('hidden', !blocked);
      const ends = list(j.belongings), endsBox = $('.dc-ends', m);
      endsBox.innerHTML = endsHTML(ends);
      for (const el of [$('.dc-ends-head', m), endsBox]) el.classList.toggle('hidden', !ends.length);
      origin.textContent = dashutil.originKept(step.output);
      origin.classList.toggle('hidden', !origin.textContent);
      err.textContent = halt || (blocked ? dashutil.todoProblem(key, { error: TODO_BLOCKED }) : '');
      dry = true;
    };
    back.onclick = close;
    cancel.onclick = close;
    ok.onclick = run;
    stop.addEventListener('change', ready);
    force.addEventListener('change', () => {
      if (!halt) err.textContent = force.checked ? 'Force backs up, then discards, what blocks it above' : dashutil.todoProblem(key, { error: TODO_BLOCKED });
      ready();
    });
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    paintPlan(null);
    paintTerms();
    cancel.focus();

    const r = await post('tickets/todo', { key, dryRun: true }).catch(failed);
    if (closed) return;
    const j = r.json || {}, step = list(j.steps)[0];
    if (r.ok && j.ok !== false && step) {
      applyDry(j, step, false);
      out.textContent = dryText;
    } else {
      out.textContent = (step && step.output) || dashutil.todoProblem(key, r.status === 409 ? j : null, said(r));
      out.classList.add('bad');
      err.textContent = `The dry run failed, so nothing goes back to ${todo}`;
    }
    ready();

    async function run() {
      const body = { key, dryRun: false, force: blocked && force.checked, stopBusy: mustStop() && stop.checked };
      running = true;
      ready();
      err.textContent = '';
      for (const c of [stop, force]) c.disabled = true;
      out.classList.remove('bad');
      out.innerHTML = `<span class="spin"></span>Sending ${h(key)} back to ${h(todo)}…`;
      const res = await post('tickets/todo', body).catch(failed);
      const k = res.json || {}, good = res.ok && k.ok === true, refusal = res.status === 409 ? k : null;
      running = false;
      if (good) {
        closeWorkspaceTab(space);
        if (nt) { flashes.set('t:' + key, Date.now() + FLASH); setTimeout(render, FLASH + 50); }
      }
      poll();
      if (closed) { toast(good ? (nt || P.feature('jira') ? `${key} is back in ${todo}` : `${key} is archived, off the board`) : `${key} did not go back to ${todo}: ${refusal ? dashutil.todoProblem(key, refusal) : said(res)}`, 6000); return; }
      if (good) {
        out.innerHTML = stepsHTML(k, res, key);
        out.scrollTop = out.scrollHeight;
        ok.classList.add('hidden');
        cancel.textContent = 'Close';
        cancel.classList.add('primary');
        cancel.focus();
        return;
      }
      retry = true;
      ok.textContent = 'Try Again';
      const again = dashutil.todoRetry(key, res);
      if (again.ran) {
        out.innerHTML = stepsHTML(k, res, key);
        out.scrollTop = out.scrollHeight;
        out.classList.add('bad');
      } else out.textContent = dryText;
      await recheck(again);
      ready();
    }

    // recheck runs the dry run again after a run that did not go through (dashutil.todoRetry's {why,
    // ran, busy}), refused or failed partway, so that Try Again goes by what blocks the cleanup and what
    // works in the terminals by then, with Force and Stop unticked, rather than by what was agreed to
    // before; Stop stays to tick after terminals at work refused it. Force and Stop come back with the
    // dry run they answer to. What it finds shows under the steps the run took, or after a refusal,
    // which changed nothing, in place of the dry run before. A dry run refused too, the ticket no longer
    // able to go, leaves Try Again off.
    async function recheck({ why, ran, busy: told }) {
      stop.checked = force.checked = dry = false;
      toldBusy = told;
      err.textContent = why;
      ready();
      const r = await post('tickets/todo', { key, dryRun: true }).catch(failed);
      if (closed) return;
      const j = r.json || {}, step = list(j.steps)[0];
      if (!(r.ok && j.ok !== false && step)) {
        const now = (step && step.output && firstText(step.output)) || dashutil.todoProblem(key, r.status === 409 ? j : null, said(r));
        err.textContent = now === why ? why : `${why}; checking again failed: ${now}`;
        out.classList.add('bad');
        return;
      }
      applyDry(j, step, true);
      for (const c of [stop, force]) c.disabled = false;
      if (ran) out.insertAdjacentHTML('beforeend', `<div class="dc-step"><div class="dc-cmd"><span>$ ${h(step.cmd)}, checked again</span></div><div class="dc-text">${h(dryText)}</div></div>`);
      else {
        out.classList.remove('bad');
        out.textContent = dryText;
      }
      out.scrollTop = out.scrollHeight;
      err.textContent = [...new Set([why, err.textContent].filter(Boolean))].join('; ');
    }
  }

  // ---- New Ticket Session

  // The New Ticket Session dialog's two sides: a Jira ticket's session, or a no-ticket item.
  const NEW_MODES = [['jira', 'Jira ticket', 'Start a session for a Jira issue, or again for a ticket on the board'],
    ['local', 'No ticket', 'Track work that has no Jira issue: a brief made of what you type here stands in for one']];
  // newModes are the dialog's sides as the profile has them: No ticket only while a ticket tool keeps
  // the ledger a new item goes in.
  const newModes = () => NEW_MODES.filter(([id]) => id !== 'local' || P.feature('ticketTool'));

  // translit spells a title's letters in ASCII for the key preview, as the server does from the same
  // table; until it has loaded, the preview leaves them out.
  let translit = {};
  fetch('translit.json').then(r => r.json()).then(t => { translit = t; }).catch(() => {});

  // LEVELS are the rows of efforts New Ticket Session and Start Ticket Session take, each a radio group
  // read left to right like a slider, Auto set apart as it is no level: Plan, the plan effort, then
  // Review, the review effort. Each has its label, its group's name and its stops, each stop's tip the
  // profile's text of it (ui.<kind>_<stop>).
  const LEVELS = { plan: { label: 'Plan', name: 'Plan effort', stops: dashutil.PLAN_EFFORTS }, review: { label: 'Review', name: 'Review effort', stops: dashutil.REVIEW_EFFORTS } };
  const capital = s => s[0].toUpperCase() + s.slice(1);
  const stopButtons = (kind, stops, tip) => stops.map(x => `<button type="button" role="radio" data-${kind}="${x}" title="${h(tip(x))}">${capital(x)}</button>`).join('');
  const levelRow = kind => `<div class="dn-field"><label>${LEVELS[kind].label}</label><div class="dn-levels dn-${kind}" role="radiogroup" aria-label="${LEVELS[kind].name}">${
    stopButtons(kind, LEVELS[kind].stops, x => P.text(`ui.${kind}_${x}`))}</div></div>`;

  // PLANNER_TIPS say who drafts the plan, for the Planner row's stops; PLANNER_DEFAULTS what the effort
  // slider's default stop leaves each planner at.
  const PLANNER_TIPS = { session: 'The session drafts its plan itself', fable: 'A Fable subagent drafts the plan', codex: 'Codex drafts the plan, on the model its config names' };
  const PLANNER_DEFAULTS = { session: 'The session plans at its own effort', fable: "Fable's usual effort", codex: "Codex's effort as its config.toml sets it" };

  // plannerRow is the Planner row: who drafts the plan, a switch like the levels' without a level, and
  // beside it the planner's effort, a slider whose first stop, default, leaves the planner's own; its
  // current stop is named beside it.
  const plannerRow = () => `<div class="dn-field"><label>Planner</label><div class="dn-planner-row"><div class="dn-levels dn-planner" role="radiogroup" aria-label="Planner">${
    stopButtons('planner', dashutil.PLANNERS, x => PLANNER_TIPS[x])}</div><span class="dn-pe"><input type="range" class="dn-pe-range" min="0" max="0" step="1" value="0" aria-label="Planner effort">` +
    '<span class="dn-pe-name" aria-hidden="true">default</span></span></div></div>';

  // planRows are the plan options' rows, Planner then Plan, which go just above Review.
  const planRows = () => plannerRow() + levelRow('plan');

  // stopPicker runs a group of stops (a level row's, the Planner's), each data-<kind> its value: a click
  // picks a stop, the arrow keys move along the stops and Home and End to the ends, the stop picked the
  // one Tab reaches; the first stop is picked to begin with, and onPick hears of each pick. It answers
  // {value(), set(stop)}, an unknown stop setting the first.
  function stopPicker(group, kind, onPick = () => {}) {
    const stops = [...group.querySelectorAll(`[data-${kind}]`)], values = stops.map(b => b.dataset[kind]);
    let value = values[0];
    const set = to => {
      value = values.includes(to) ? to : values[0];
      for (const b of stops) { const on = b.dataset[kind] === value; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
    };
    const pick = to => {
      set(to);
      stops[values.indexOf(value)].focus();
      onPick(value);
    };
    group.addEventListener('click', e => {
      const b = e.target.closest(`[data-${kind}]`);
      if (b) pick(b.dataset[kind]);
    });
    group.addEventListener('keydown', e => {
      const at = values.indexOf(value), last = stops.length - 1;
      const to = { ArrowLeft: at - 1, ArrowUp: at - 1, ArrowRight: at + 1, ArrowDown: at + 1, Home: 0, End: last }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      pick(values[Math.max(0, Math.min(last, to))]);
    });
    set(value);
    return { value: () => value, set };
  }

  // reviewPicker runs a dialog's Review row (stopPicker): Auto to begin with.
  const reviewPicker = (m, onPick) => stopPicker($('.dn-review', m), 'review', onPick);

  // planPicker runs a dialog's Planner and Plan rows (planRows): the plan effort, Auto to begin with,
  // and the planner, the session to begin with, whose effort slider runs from default through the
  // planner's efforts (dashutil.PLANNER_EFFORTS), disabled at default while the session plans. A switch
  // of planner keeps the effort picked where the new planner has it, else takes its highest, ultra
  // becoming max for Fable (dashutil.plannerEffort). onPick hears of each change. It answers {value(),
  // set(opts)}: {plan, planner, plannerEffort}, an unknown value setting the default.
  function planPicker(m, onPick = () => {}) {
    const range = $('.dn-pe-range', m), name = $('.dn-pe-name', m);
    let effort = '';
    const levels = () => dashutil.PLANNER_EFFORTS[planner.value()] || [];
    const sync = () => {
      const stops = ['default', ...levels()], at = Math.max(0, stops.indexOf(effort || 'default'));
      range.max = String(stops.length - 1);
      range.value = String(at);
      range.disabled = stops.length === 1;
      range.setAttribute('aria-valuetext', stops[at]);
      range.title = at ? `${capital(planner.value())} at ${stops[at]}` : PLANNER_DEFAULTS[planner.value()];
      name.textContent = stops[at];
    };
    const plan = stopPicker($('.dn-plan', m), 'plan', () => onPick());
    const planner = stopPicker($('.dn-planner', m), 'planner', to => { effort = dashutil.plannerEffort(to, effort); sync(); onPick(); });
    range.addEventListener('input', () => { effort = levels()[+range.value - 1] || ''; sync(); onPick(); });
    const set = (o = {}) => {
      plan.set(o.plan);
      planner.set(o.planner);
      effort = levels().includes(o.plannerEffort) ? o.plannerEffort : '';
      sync();
    };
    set();
    return { value: () => ({ plan: plan.value(), planner: planner.value(), plannerEffort: effort }), set };
  }

  // planPicked reports whether plan options other than the defaults are picked.
  const planPicked = o => o.plan !== 'auto' || o.planner !== 'session';

  // DISCARD_SESSION is what New Ticket Session and Start Ticket Session ask before a click beside them,
  // or Esc in New Ticket Session, drops what was typed (CB.confirm).
  const DISCARD_SESSION = { title: 'Discard this ticket session?', text: 'What you typed is lost.', ok: 'Discard', danger: true };

  // newTicketSession asks for a ticket (its key or Jira link) and, optionally, the model, the effort and
  // extra instructions for the prompt; it then starts claude on the ticket operation for the key in a
  // tmux session and opens the ticket's workspace tab and the session's terminal. When the ticket's
  // session died, Start becomes Replace, which kills it and starts again with these options. Its No
  // ticket side makes a no-ticket item instead: a title, acceptance criteria and guidance become its
  // brief, and its session starts the same way unless it is to wait in the to-do lane. Both sides take
  // the plan options and the review effort, their defaults whenever the dialog opens. The side last used comes back, but a ticket to
  // start (prefill) opens the Jira ticket side. fill, the Agent tab's proposal, picks the side (mode jira
  // or local) and fills in its fields: {title, acs, guidance, model, effort, review, plan, planner,
  // plannerEffort, extra, start}; a drop
  // of a no-ticket item gives the lane it lands on, which the item moves to once its session runs. A
  // no-ticket item of the board to start opens the No ticket side on its brief, which stays as
  // written: its title, criteria and guidance shown read-only, its options filled in when fill names
  // none, and Start starting its session as the Jira ticket side does. Without a ticket tool the
  // dialog has the Jira ticket side alone.
  function newTicketSession(prefill = '', fill = null) {
    closeHelp();
    document.querySelector('.modal.dash-new')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    const sides = newModes();
    m.innerHTML = `<div class="form"><h2>New Ticket Session</h2>
      <div class="dn-mode${sides.length > 1 ? '' : ' hidden'}" role="radiogroup" aria-label="What the session works on">${sides.map(([id, label, tip]) => `<button type="button" role="radio" data-mode="${id}" title="${h(tip)}">${label}</button>`).join('')}</div>
      <div class="dn-part" data-part="jira">
        <label>Ticket</label><input class="tk" spellcheck="false" autocomplete="off" placeholder="${h(P.get().examples.issueKey)} or a Jira link" aria-label="Ticket">
        <div class="dn-hint tk-hint"></div>
      </div>
      <div class="dn-part" data-part="local">
        <label>Title</label><input class="nt-title" maxlength="${dashutil.NO_TICKET_LIMITS.title}" autocomplete="off" placeholder="What the work is" aria-label="Title">
        <div class="dn-hint nt-hint"></div>
        <label>Acceptance criteria <span class="dn-sub">one per line, optional</span></label>
        <textarea class="nt-acs" rows="3" spellcheck="false" placeholder="Each line becomes R-01, R-02… of the brief" aria-label="Acceptance criteria"></textarea>
        <div class="nt-acs-box hidden"><ol class="nt-preview" aria-label="The acceptance criteria as the brief numbers them"></ol></div>
        <label>Guidance <span class="dn-sub">optional</span></label>
        <textarea class="nt-guide" rows="3" spellcheck="false" placeholder="Context, constraints, where to look: the ticket session weighs it as it would a ticket's text" aria-label="Guidance"></textarea>
      </div>
      <div class="dn-row">
        <div class="dn-field"><label>Model</label><input class="model" spellcheck="false" autocomplete="off" placeholder="default" list="dnModels" aria-label="Model"></div>
        <div class="dn-field"><label>Effort</label><select class="effort" aria-label="Effort"><option value="">default</option>${dashutil.EFFORTS.map(x => `<option>${x}</option>`).join('')}</select></div>
      </div>
      <div class="dn-modelwarn hidden"></div>
      ${planRows()}
      ${levelRow('review')}
      <div class="dn-part" data-part="jira"><label>Extra instructions</label><textarea class="extra" rows="4" spellcheck="false" placeholder="Optional; added to the prompt after the ticket key" aria-label="Extra instructions"></textarea></div>
      <div class="dn-part" data-part="local"><label class="ds-check"><input type="checkbox" class="nt-start" checked><span>Start a session now <span class="ds-note"></span></span></label></div>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Start Session</button></div></div>
      <datalist id="dnModels">${dashutil.MODELS.map(x => `<option value="${x}">`).join('')}</datalist>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [tk, model, effort, extra, hint, modelWarn, err, ok] = ['.tk', '.model', '.effort', '.extra', '.tk-hint', '.dn-modelwarn', '.err', '.ok'].map(s => $(s, m));
    const [ntTitle, ntHint, ntAcs, ntBox, ntPreview, ntGuide, ntStart, ntNote] = ['.nt-title', '.nt-hint', '.nt-acs', '.nt-acs-box', '.nt-preview', '.nt-guide', '.nt-start', '.ds-note'].map(s => $(s, m));
    for (const [box, kind] of [[ntGuide, 'guidance'], [extra, 'instructions']]) CB.attach?.textarea(box, { kind });
    const modes = $('.dn-mode', m);
    const review = reviewPicker(m, () => update()), plan = planPicker(m, () => update());
    const options = () => ({ review: review.value(), ...plan.value() });
    // item is the no-ticket item of the board to start, whose brief the No ticket side shows
    const item = dashutil.isNoTicketKey(prefill) && ticket(prefill) && sides.some(([id]) => id === 'local') ? prefill : '';
    let mode = item ? 'local' : fill && fill.mode ? (fill.mode === 'local' ? 'local' : 'jira') : !prefill && store.get('board.newMode', 'jira') === 'local' ? 'local' : 'jira';
    if (!sides.some(([id]) => id === mode)) mode = 'jira';
    let conflict = null; // {key, name, detail} of a dead session a Start ran into (409)
    let dead = null;     // the dead session Start replaces, for the key typed
    let preset = { model: '', effort: '', ...options() }; // the options a no-ticket item's brief filled in
    const dirty = () => tk.value.trim() !== String(prefill || '').trim() || model.value.trim() !== preset.model || effort.value !== preset.effort ||
      Object.entries(options()).some(([k, v]) => v !== preset[k]) || !!extra.value.trim() || (!item && (!!ntTitle.value.trim() || !!ntAcs.value.trim() || !!ntGuide.value.trim()));
    const close = () => { m.remove(); if (!document.querySelector('.modal')) back.classList.add('hidden'); back.onclick = null; };
    const cancel = () => { close(); keepFocus(opener); };
    // dismiss is a click outside or Esc, which could be a slip: it asks before dropping what was typed.
    let asking = false;
    const dismiss = async () => {
      if (asking) return;
      if (dirty()) {
        asking = true;
        const yes = await CB.confirm(DISCARD_SESSION);
        asking = false;
        if (!yes || !m.isConnected) return;
      }
      cancel();
    };
    // startKey is the ticket Start starts: the item on its No ticket side, else the key typed.
    const startKey = () => (item && mode === 'local' ? item : dashutil.parseTicketKey(tk.value));
    const update = () => {
      const key = startKey();
      dead = key ? dashutil.deadPane(data, key) || (conflict && conflict.key === key ? conflict : null) : null;
      hint.innerHTML = ticketHint(key, extra.value, dead, options());
      const criteria = dashutil.criteriaLines(ntAcs.value);
      ntHint.innerHTML = item ? ticketHint(item, '', dead, options()) : localHint(ntTitle.value, ntStart.checked, options());
      ntPreview.innerHTML = criteriaPreview(criteria);
      ntBox.classList.toggle('hidden', !criteria.length);
      ntNote.textContent = ntStart.checked ? '' : `it waits in ${P.laneName(TODO)} until you start it`;
      ok.textContent = mode === 'local' && !item ? (ntStart.checked ? 'Start Session' : `Add to ${P.laneName(TODO)}`) : dead ? 'Replace Session' : 'Start Session';
    };
    const warnModel = () => {
      const note = dashutil.modelNote(model.value);
      modelWarn.textContent = note;
      modelWarn.classList.toggle('hidden', !note);
    };
    // setMode shows one side; picking one by hand makes it the side the dialog opens on next time.
    const setMode = (to, pick) => {
      mode = to;
      if (pick) store.set('board.newMode', to);
      for (const b of modes.children) { const on = b.dataset.mode === to; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
      for (const p of m.querySelectorAll('.dn-part')) p.classList.toggle('hidden', p.dataset.part !== to);
      err.textContent = '';
      update();
    };
    back.onclick = dismiss;
    for (const x of [tk, extra, ntTitle, ntAcs]) x.addEventListener('input', update);
    ntStart.addEventListener('change', update);
    model.addEventListener('input', warnModel);
    modes.addEventListener('click', e => {
      const b = e.target.closest('[data-mode]');
      if (!b || b.dataset.mode === mode) return;
      setMode(b.dataset.mode, true);
      (mode === 'local' ? ntTitle : tk).focus();
    });
    modes.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      setMode(mode === 'jira' ? 'local' : 'jira', true);
      $(`[data-mode="${mode}"]`, modes).focus();
    });
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); dismiss(); }
      else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && (e.target.tagName !== 'TEXTAREA' || e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    });
    $('.cancel', m).onclick = cancel;
    ok.onclick = submit;

    // submitLocal creates the no-ticket item: its brief, its ledger entry and, unless it is to wait
    // in the to-do lane, its session.
    async function submitLocal() {
      err.textContent = '';
      const fields = { title: ntTitle.value.trim(), criteria: dashutil.criteriaLines(ntAcs.value), guidance: ntGuide.value.replace(/^\s*\n/, '').trimEnd(),
        model: model.value.trim(), effort: effort.value, ...options(), start: ntStart.checked };
      const bad = dashutil.noTicketProblem(fields);
      if (bad) {
        err.textContent = bad.message;
        ({ title: ntTitle, criteria: ntAcs, guidance: ntGuide, model, review: $('.dn-review [tabindex="0"]', m), plan: $('.dn-plan [tabindex="0"]', m),
          planner: $('.dn-planner [tabindex="0"]', m), plannerEffort: $('.dn-pe-range', m) })[bad.field].focus();
        return;
      }
      ok.disabled = true;
      try {
        const res = await startLocal(dashutil.localRequest(fields));
        close();
        localCreated(res, fields.start);
        if (!res.started) keepFocus(opener);
      } catch (e) {
        if (e.created) { // made, but something after that failed: trying again would make another
          close();
          keepFocus(opener);
          toast(`Created ${e.created}, but: ${e.message}`, 9000);
          poll();
          return;
        }
        err.textContent = e.message;
        ok.disabled = false;
      }
    }

    async function submit() {
      if (mode === 'local' && !item) { submitLocal(); return; }
      err.textContent = '';
      const key = startKey(), mdl = model.value.trim(), more = mode === 'local' ? '' : extra.value.trim();
      if (!key) { err.textContent = `Enter a ticket key such as ${P.get().examples.issueKey}, or a Jira link`; tk.focus(); return; }
      if (mdl && !dashutil.validModel(mdl)) { err.textContent = 'A model is an alias such as opus, or a full model name'; model.focus(); return; }
      const t = ticket(key), replace = !!dead;
      const lane = fill && fill.lane && key === prefill && t ? fill.lane : dashutil.launchLane(t);
      ok.disabled = true;
      keepTitles(key, summaryOf(key));
      try {
        const res = await startTicket(key, mdl, effort.value, more, replace, options());
        if (res.dead) { // its session died meanwhile: keep everything typed and offer Replace
          conflict = { key, name: res.name, detail: 'exited' };
          update();
          ok.disabled = false;
          ok.focus();
          return;
        }
        close();
        showStarted(key, res, replace);
        // a no-ticket item waiting in the to-do lane or Parked leaves it once its session runs, for the
        // lane it was dropped on
        if (lane && !res.existing && t.status !== lane) moveTo(key, lane);
      } catch (e) {
        err.textContent = e.message;
        ok.disabled = false;
      }
    }

    tk.value = prefill || '';
    if (fill) {
      model.value = fill.model || '';
      effort.value = dashutil.EFFORTS.includes(fill.effort) ? fill.effort : '';
      review.set(fill.review);
      plan.set(fill);
      extra.value = fill.extra || '';
      ntTitle.value = fill.title || '';
      ntAcs.value = list(fill.acs).join('\n');
      ntGuide.value = fill.guidance || '';
      ntStart.checked = fill.start !== false;
    }
    if (item) {
      ntTitle.value = ticket(item).title || '';
      for (const x of [ntTitle, ntAcs, ntGuide]) { x.readOnly = true; x.title = `${item}'s brief stays as written`; }
      ntStart.checked = true;
      ntStart.closest('.ds-check').classList.add('hidden');
    }
    setMode(mode);
    warnModel();
    (item ? ok : mode === 'local' ? ntTitle : tk).focus();
    const optsGiven = !!(fill && (fill.model || fill.effort || fill.review || fill.plan || fill.planner || fill.plannerEffort));
    if (dashutil.isNoTicketKey(prefill) && (item || !optsGiven)) fillFromBrief();

    // fillFromBrief shows the item's brief on the No ticket side, and fills in the model, effort, review
    // effort and plan options it names, as POST /api/sessions/local starts it with, unless fill named
    // options or something was typed meanwhile.
    async function fillFromBrief() {
      const docs = await fetchDocs(prefill);
      if (!m.isConnected) return;
      const md = (dashutil.briefOf(docs && docs.value, prefill) || {}).markdown;
      if (item && md) {
        const f = dashutil.briefFields(md);
        ntTitle.value = f.title || ntTitle.value;
        ntAcs.value = f.criteria.join('\n');
        ntGuide.value = f.guidance;
      }
      if (!optsGiven && !dirty()) {
        const o = dashutil.briefOptions(md);
        model.value = o.model;
        effort.value = o.effort;
        review.set(o.review);
        plan.set(o);
        preset = { model: o.model, effort: o.effort, ...options() };
        warnModel();
      }
      update();
    }
  }

  // ticketHint says what Start will do with the key, and warns when the ticket's session died (Start
  // replaces it), runs already, or the ticket is done, and points to Resume for a conversation that
  // ended outside Workbench. A no-ticket item the board lacks has no brief to work from, maybe. Its
  // tip is the first message, with the options picked ({review, plan, planner, plannerEffort}).
  function ticketHint(key, extra, dead, opts = {}) {
    if (!key) return `Paste a key such as ${h(P.get().examples.issueKey)}, or a Jira link`;
    const t = data && tickets().find(x => x.key === key);
    const g = data && dashutil.groupByTicket(data).find(x => x.key === key && x.state);
    const ours = g && g.sessions.some(s => dashutil.ownsTicket(s, key) && !s.tmux.dead);
    const ended = t && dashutil.resumeSession(t);
    const nt = dashutil.isNoTicketKey(key);
    let note = '';
    if (dead) {
      note = `${h(dead.name)} exited${dead.detail && dead.detail !== 'exited' ? ` (${h(dead.detail)})` : ''}; Replace kills it and starts again with these options.` +
        (dead.resume ? ' To continue its conversation instead, use Resume on its card.' : '');
    } else if (ours) note = `${h(key)} already has a session here; Start shows it.`;
    else if (g) note = `${h(key)} already has a running claude session elsewhere; Start begins another.`;
    else if (t && dashutil.isFinished(t.status)) note = `${h(key)} is ${h(t.status)} on the board.`;
    else if (ended && dashutil.resumableOutside(ended)) note = `The last session of ${h(key)} ended; Start begins a new conversation, Resume on its card continues that one.`;
    else if (nt && data && !t) note = `${h(key)} is not on the board. The session works from its brief, <code>${h(briefPath(key))}</code>; No ticket makes a new item with one.`;
    const title = t && t.title ? `<div class="dn-title">${h(t.title)}${nt ? ' ' + ntChip(key) : ''}</div>` : nt ? `<div class="dn-title">${ntChip(key)}</div>` : '';
    return `Runs <code title="${h(dashutil.ticketPrompt(key, extra, opts))}">${h(P.opLabel('ticket', key))}</code>${extra.trim() ? ' and your instructions' : ''} in a new tmux session, <code>${h(key)}-<i>n</i></code>` +
      title + (note ? `<div class="dn-warn">${note}</div>` : '');
  }

  // localHint says what creating a no-ticket item does: the key it gets (the server makes it from
  // the title, adding -2, -3… while one is taken), its brief, and its session or the to-do lane.
  function localHint(title, start, opts = {}) {
    if (!title.trim()) return 'Work with no Jira issue: its brief, made of what you type here, stands in for one, and its card goes through the board like a ticket\'s';
    const key = dashutil.noTicketKey(title, dashutil.boardKeys(data), translit);
    const then = start ? `then runs <code title="${h(dashutil.ticketPrompt(key, '', opts))}">${h(P.opLabel('ticket', key))}</code> in a new tmux session, <code>${h(key)}-<i>n</i></code>` : `and puts it in ${h(P.laneName(TODO))}`;
    return `Creates <code title="The key is made of the title; -2, -3… are added while one is taken">${h(key)}</code> with its brief, <code>${h(briefPath(key))}</code>, ${then}`;
  }

  // criteriaPreview shows the acceptance criteria as the brief numbers them, marking those it would
  // refuse: past the 30th, or too long.
  function criteriaPreview(criteria) {
    const lim = dashutil.NO_TICKET_LIMITS;
    return criteria.map((c, i) => {
      const why = i >= lim.criteria ? `A brief takes at most ${lim.criteria} criteria` : [...c].length > lim.criterion ? `Longer than ${lim.criterion} characters` : '';
      return `<li${why ? ` class="warn" title="${h(why)}"` : ''}><span class="nt-r">${dashutil.criterionId(i)}</span><span class="nt-ac">${h(c)}</span></li>`;
    }).join('');
  }

  // startTicket asks the server for a ticket session: {name, key, sessionId, workspace}; with
  // replace, the ticket's own session whose claude exited takes it in its pane, keeping its name. A
  // 409 means the ticket has its own session: {name, existing: true} while it runs, {name, dead:
  // true} once its pane died. The fields go as JSON and, for a route reading form values like the
  // core ones do, as query parameters too; opts are the review effort and the plan options ({review,
  // plan, planner, plannerEffort}), a review or plan effort of auto going as none, which it is, and so
  // the session as planner (dashutil.planFields).
  async function startTicket(key, model, effort, extra, replace, opts = {}) {
    const { cols, rows } = CB.term ? CB.term.size() : { cols: 120, rows: 32 };
    const body = { ticket: key, cols, rows };
    if (model) body.model = model;
    if (effort) body.effort = effort;
    if (opts.review && opts.review !== 'auto') body.review = opts.review;
    Object.assign(body, dashutil.planFields(opts));
    if (extra) body.extra = extra;
    if (replace) body.replace = true;
    const res = await fetch('/api/sessions/ticket?' + new URLSearchParams(body), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain error message */ }
    if (res.status === 409 && json && json.name) return json.dead === true ? { ...json, dead: true } : { ...json, existing: true };
    if (!res.ok) throw new Error(text.trim() || res.statusText);
    return json || {};
  }

  // showStarted shows a ticket session New Ticket Session started (res: what the server answered):
  // its workspace's tab and its terminal there.
  function showStarted(key, res, replaced) {
    const name = res.name || '';
    if (CB.ws) CB.ws.openTicket(res.key || key, res.workspace); else hide();
    if (CB.term && name) CB.term.show(name);
    toast(res.existing ? `${key} already has a session; showing it` : replaced ? `Started ${key} again in ${name}` : `Started ${key}`);
    poll();
  }

  // ---- no-ticket items

  const REVEAL_WAIT = 20000; // a new item's or a tracked issue's card is lit when a poll brings it this soon
  const reveals = new Map(); // key → until: new no-ticket items and tracked issues whose card is to be lit

  // startLocal asks POST /api/sessions/local for a no-ticket item: a new one (dashutil.localRequest)
  // or the session of one on the board ({key, start: true}). It answers {key, title, brief, started,
  // name, sessionId, workspace}. A 409 means the item's session exists: {name, existing: true} while
  // it runs, {name, dead: true} once its pane died. A failure that made the item anyway says which
  // in the error's created.
  async function startLocal(body) {
    const { cols, rows } = CB.term ? CB.term.size() : { cols: 120, rows: 32 };
    const r = await post('sessions/local', { ...body, cols, rows });
    if (r.status === 409 && r.json && r.json.name) return r.json.dead === true ? { ...r.json, dead: true } : { ...r.json, existing: true };
    if (r.status === 404 && /page not found/i.test(r.text)) throw new Error('This Workbench cannot make no-ticket items yet');
    if (!r.ok) throw Object.assign(new Error(said(r) || 'The request failed'), { created: (r.json && dashutil.isNoTicketKey(r.json.key) && r.json.key) || '' });
    return r.json || {};
  }

  // localCreated shows what became of a new no-ticket item: its workspace tab and its terminal once
  // its session started, else its card in the to-do lane, lit once a poll brings it.
  function localCreated(res, wanted) {
    const key = res.key || '';
    if (res.started) {
      if (CB.ws) CB.ws.openTicket(key, res.workspace); else hide();
      if (CB.term && res.name) CB.term.show(res.name, { keepDashboard: true, workspace: res.workspace });
      toast(`Started ${key}`);
    } else {
      if (key) reveals.set(key, Date.now() + REVEAL_WAIT);
      if (wanted || res.error) toast(`Created ${key}, but ${res.error ? firstText(res.error) : 'its session did not start'}`, 9000);
      else toast(`Created ${key}; it waits in ${P.laneName(TODO)}`, 5000);
    }
    poll();
  }

  // settleReveals lights the cards of new items a poll brought, unfolding their lane should it be
  // collapsed and clearing a filter that would hide them, and forgets those that waited too long.
  function settleReveals() {
    const now = Date.now();
    for (const [key, until] of reveals) {
      const t = ticket(key);
      if (!t && until >= now) continue;
      reveals.delete(key);
      if (!t) continue;
      reveal('t:' + key);
      if (collapsed.delete(dashutil.ticketLane(t))) store.set('board.collapsed', [...collapsed]);
      flashes.set('t:' + key, now + FLASH);
      setTimeout(render, FLASH + 50);
      setTimeout(() => { const c = secsEl && secsEl.querySelector(`.bcard[data-id="${CSS.escape('t:' + key)}"]`); if (c) bringIntoView(c); }, 0);
    }
  }

  // ---- the keyboard

  // The board owns the keyboard while it shows (data-own-keys); with the focus anywhere else app.js
  // would apply its shortcuts to the hidden editor. A click that focuses nothing (a workspace tab),
  // a redraw replacing the focused control and a closed dialog all leave the focus on the page, so
  // it comes back here.
  const isShown = () => !el.classList.contains('hidden');

  function lost() {
    const a = document.activeElement;
    return !a || a === document.body || a === document.documentElement;
  }

  function focusable(node) {
    return !!node && node.isConnected && el.contains(node) && !node.disabled && node.getClientRects().length > 0;
  }

  // focusBoard gives the keyboard to prefer when that is still a visible control of the board, else
  // to the board itself.
  function focusBoard(prefer) {
    (focusable(prefer) ? prefer : el).focus({ preventScroll: true });
  }

  // keepFocus takes the keyboard back when it fell to the page while the board shows and no dialog
  // is open.
  function keepFocus(prefer) {
    if (isShown() && lost() && !document.querySelector('.modal')) focusBoard(prefer);
  }

  // cover makes what the board covers (the top bar and the main area) inert while it shows, so that
  // neither Tab nor a script can put the keyboard in an editor or terminal nobody sees.
  function cover(on) {
    for (const n of [$('#topbar'), $('#main')]) if (n) n.inert = on;
  }

  // ---- show, hide, wiring

  // viewBox is the scrolling box of the view shown: the Board's sections, or the host of Today or the
  // Queue.
  const viewBox = () => ({ [BOARD]: reviewing() ? rbEl : secsEl, [TODAY]: todayEl, [QUEUE]: queueEl })[view];

  // scrollKey names the scroll kept of the view shown, the Board's in each of its modes.
  const scrollKey = () => (reviewing() ? BOARD + '.' + REVIEW_MODE : view);

  // keepScroll keeps where the view shown is scrolled to, which display: none forgets: the Board's
  // sections down and sideways, Today and the Queue down.
  function keepScroll() {
    const box = viewBox();
    if (box) scrolls[scrollKey()] = { top: box.scrollTop, left: box.scrollLeft };
  }

  // restoreScroll scrolls the view shown back to where it was kept, once the Dashboard shows.
  function restoreScroll() {
    const box = viewBox(), s = scrolls[scrollKey()];
    if (!s || !box || el.classList.contains('hidden')) return;
    box.scrollLeft = s.left;
    box.scrollTop = s.top;
    scrolls[scrollKey()] = null;
  }

  // show puts the Dashboard over the top bar and main area, taking the keyboard from the editor or a
  // terminal underneath, which would otherwise go on receiving keys unseen; shown anew it opens on the
  // view the morning rule picks (morning). Workspace tabs call it on every Dashboard activation, so
  // showing a shown Dashboard only redraws it. Asked before the profile is in, it shows once it is
  // (cb:profile): its frame, built once, and its views would else take the generic defaults.
  function show() {
    if (!P.isLoaded()) { showOnProfile = true; return; }
    const was = !el.classList.contains('hidden');
    const moved = !was && morning();
    el.classList.remove('hidden');
    switching = moved;
    try { syncView(); render(true); } finally { switching = false; }
    if (!was) restoreScroll();
    cover(true);
    if (!el.contains(document.activeElement) && !document.querySelector('.modal')) el.focus({ preventScroll: true });
    if (moved) tellView();
  }

  let showOnProfile = false; // a show asked before the profile was in
  CB.on('profile', () => { if (showOnProfile) { showOnProfile = false; show(); } });

  // hide lets go of the keyboard too: the board owns its keys, so focus left in it would keep every
  // app shortcut away. Hidden views lose their scroll positions, so they are kept for show.
  function hide() {
    showOnProfile = false;
    if (el.classList.contains('hidden')) return;
    keepScroll();
    if (ours()) hideMenu();
    el.classList.add('hidden');
    cover(false);
    if (el.contains(document.activeElement)) document.activeElement.blur();
  }

  el.tabIndex = -1;
  el.setAttribute('data-own-keys', ''); // app shortcuts would act on the hidden editor
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (b && el.contains(b)) { if (ACTIONS[b.dataset.act]) ACTIONS[b.dataset.act](b.dataset, b); return; }
    if (e.target.closest('a')) return;
    const c = e.target.closest('.bcard');
    if (c) openCard(c.dataset.id);
  });
  el.addEventListener('contextmenu', e => {
    const c = e.target.closest('.bcard');
    if (!c || e.target.closest('a')) return;
    e.preventDefault();
    openMenu(c.dataset.id, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY });
  });
  el.addEventListener('keydown', e => {
    if (e.key === 'Escape' && menuShown()) { e.preventDefault(); hideMenu(); return; }
    if (tabKey(e) || viewKey(e) || slashKey(e) || askKey(e)) return;
    const c = e.target.classList && e.target.classList.contains('bcard') ? e.target : null;
    if (c && e.key === 'Enter') { e.preventDefault(); openCard(c.dataset.id); }
    else if (c && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) { e.preventDefault(); openMenu(c.dataset.id, $('.bc-more', c).getBoundingClientRect()); }
  });
  el.addEventListener('scroll', () => { if (ours()) hideMenu(); }, true); // the menu would float away from its card
  // Focus leaving to nothing (a click on a tab of the workspace strip, whose mousedown shows the
  // board and then blurs it) comes back once the click is done with it.
  el.addEventListener('focusout', e => { if (!e.relatedTarget) { const from = e.target; setTimeout(() => keepFocus(from), 0); } });
  // Keys typed while the board shows but the focus is elsewhere (the page, a button of the workspace
  // strip) stop here, before app.js's handler, which this one precedes as app.js adds its own at
  // boot: its shortcuts would act on the hidden editor. Chords still run, open dialogs keep their
  // keys, the right panel beside the board keeps its own (app.js's inRightPanel), Esc still closes
  // an open menu, and a key typed on the page brings the keyboard back.
  addEventListener('keydown', e => {
    if (!isShown() || ownsKeys(e.target) || inRightPanel(e.target) || document.querySelector('.modal')) return;
    if (e.key === 'Escape' && menuShown()) return;
    if (CB.chords.some(c => { try { return c.match(e); } catch { return false; } })) return;
    e.stopImmediatePropagation();
    if (lost()) focusBoard();
  }, true);
  el.addEventListener('mousedown', () => { pointerDown = true; });
  addEventListener('mouseup', () => {
    if (!pointerDown) return;
    pointerDown = false;
    if (stale) setTimeout(render, 0); // after the click this mouseup makes
  });
  document.addEventListener('selectionchange', () => { if (stale && !selecting()) render(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  addEventListener('DOMContentLoaded', poll);

  // ---- the to-do lane

  const TODO_WAIT = 20000; // a started to-do card waits this long for its session to reach the board
  const TITLE_KEEP = 864e5; // a started to-do issue's summary stands in for the ledger's title this long at most
  const ICON_OPEN = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M9.5 2.5h4v4M13.5 2.5L8 8M11.5 9.5v4h-9v-9h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const COPY_WAIT = 3000; // ms Copy Ticket waits for what it has yet to read: well within a click's user activation
  const ICON_COPY = '<svg class="dd-copy-ic" viewBox="0 0 16 16" width="13" height="13"><rect x="5.5" y="5.5" width="8" height="8" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M10.5 3.5v-.7c0-.7-.6-1.3-1.3-1.3H3.8c-.7 0-1.3.6-1.3 1.3v5.4c0 .7.6 1.3 1.3 1.3h.7" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  const typeSVG = body => `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  // Jira's issue type icons, and a brief's for a no-ticket item
  const ICON_TYPE = {
    story: typeSVG('<path d="M4.25 2.25h7.5v11.5L8 11.1l-3.75 2.65z" stroke="#7FB13B"/>'),
    bug: typeSVG('<g stroke="#F15B50" stroke-width="1.4"><ellipse cx="8" cy="9.4" rx="3.3" ry="3.9"/><path d="M5.9 6.1a2.2 2.2 0 014.2 0M8 6.6v6.6M4.7 9.2H2.4M13.6 9.2h-2.3M5 12.3l-1.8 1.2M11 12.3l1.8 1.2M5.3 6.9L3.6 5.6M10.7 6.9l1.7-1.3"/></g>'),
    task: typeSVG('<rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.25" stroke="#4C8DF6"/><path d="M5.2 8.1l1.9 1.9 3.7-4" stroke="#4C8DF6"/>'),
    subtask: typeSVG('<rect x="1.75" y="1.75" width="7" height="7" rx="1.75" stroke="#4C8DF6"/><rect x="7.25" y="7.25" width="7" height="7" rx="1.75" stroke="#4C8DF6"/>'),
    epic: typeSVG('<path d="M9.1 1.9L4 9.1h4.1l-1.2 5L12 6.9H7.9z" stroke="#A57FE8" stroke-width="1.4"/>'),
    nt: typeSVG('<path d="M4 1.9h5.3l2.9 2.9v9.3H4z" stroke="#2AACB8" stroke-width="1.4"/><path d="M9.1 2.1v2.9h2.9M6.2 8.2h3.8M6.2 10.9h3.8" stroke="#2AACB8" stroke-width="1.4"/>'),
    '': typeSVG('<rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.25" stroke="#868A91"/><circle cx="8" cy="8" r="1.6" fill="#868A91" stroke="none"/>'),
  };
  const prioSVG = (d, color) => `<svg viewBox="0 0 16 16" width="14" height="14"><path d="${d}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const ICON_PRIO = {
    highest: prioSVG('M4 8.5l4-4 4 4M4 12.5l4-4 4 4', '#F75464'), high: prioSVG('M4 10.5l4-4 4 4', '#F0846A'),
    medium: prioSVG('M4 6.5h8M4 9.5h8', '#E5C07B'), low: prioSVG('M4 5.5l4 4 4-4', '#548AF7'), lowest: prioSVG('M4 3.5l4 4 4-4M4 7.5l4 4 4-4', '#6CA0DC'),
  };
  const DRAFT_CHIP = '<span class="dash-chip draft" title="Its PRs are drafts (ledger status pr-open)">draft</span>';
  const starting = new Map(); // key → until: to-do issues whose ticket session is starting
  let startTitles = new Map(); // key → summary: to-do issues started here, their card's title until the ledger has one (keepTitles)

  const todos = () => list(data && data.todo && data.todo.issues);
  const todoIssue = key => todos().find(i => i && i.key === key);
  // epicChild is an open child of an epic that is not on the board, as the epics list it.
  const epicChild = key => list(data && data.epics).flatMap(e => list(e && e.children)).find(c => c && c.key === key && !c.onBoard && !ticket(key));
  // jiraIssue is a Jira issue the board shows a card of but does not track: a to-do issue, or an
  // epic's open child.
  const jiraIssue = key => todoIssue(key) || epicChild(key);
  const hasSpace = t => !!((t.local && t.local.space) || (t.space && t.space.exists));
  const typeIcon = (type, cls = 'bj-type') => `<span class="${cls}" title="${h(type || 'Issue')}">${ICON_TYPE[dashutil.issueKind(type)]}</span>`;
  const prioIcon = name => { const p = dashutil.priorityLevel(name); return p ? `<span class="bj-prio" title="${h(name)} priority">${ICON_PRIO[p]}</span>` : ''; };
  const jiraChip = (status, category) => (status ? `<span class="dash-chip jira-st" data-cat="${h(category || '')}" title="${h('Jira status: ' + status)}"><span class="dc-text">${h(status)}</span></span>` : '');

  // todoNote says why the to-do lane has no issues to show: loading, or a failed fetch; '' when it
  // has them or Jira had none.
  function todoNote() {
    const td = data && data.todo;
    if (!P.feature('jira')) return '';
    if (td === null) return '<span class="spin"></span>Loading your Jira issues…';
    if (td && td.ok === false && !list(td.issues).length) return `<span class="err">Cannot load your Jira issues: ${h(firstText(td.error) || 'twg failed')}</span>`;
    return '';
  }

  // todoMark warns in the to-do lane's header when the last fetch failed; its issues are the last
  // good ones.
  function todoMark() {
    const td = data && data.todo;
    if (!td || td.ok !== false || !P.feature('jira')) return '';
    const tip = `Cannot update your Jira issues: ${firstText(td.error) || 'twg failed'}` + (list(td.issues).length ? '\nShowing the last ones fetched' : '') +
      (td.checked ? `\nLast asked ${when(td.checked)}` : '');
    return `<span class="lane-warn" title="${h(tip)}">${ICON_WARN}</span>`;
  }

  // emptyText is what a column with no card says: why it has none; while a filter or a search shows
  // some cards only (l.filtering), only that none matches, as the cards they hide may be there.
  function emptyText(l) {
    if (l.filtering) return 'No matching cards';
    if (l.id === 'done') return l.none ? `No ticket of no epic completed in the last ${DONE_DAYS} days` : `Nothing completed in the last ${DONE_DAYS} days`;
    if (l.id === 'todo') return todoNote() || (P.feature('jira') ? 'No open issues' : 'Nothing waits to start');
    return 'No tickets';
  }

  // todoCard is a Jira issue assigned to the user that the board does not track yet, or grouped by
  // epic an open child of an epic, with the initials of its assignee when it is not yours. Its status
  // shows once work on it started. Dragging it to a working lane starts its ticket session, one of
  // yours Jira has in progress to Awaiting review or the review lane tracks it; clicking it shows its
  // details. It waits, dimmed, while its session starts or its tracking is on its way.
  function todoCard(i) {
    const id = 'j:' + i.key, wait = starting.has(i.key) || tracking.has(i.key), who = dashutil.assigneeBadge(i, !!todoIssue(i.key) || i.mine === true);
    const cls = ['bcard', 'bjira'];
    if (wait) cls.push('moving');
    if (flashes.has(id)) cls.push('flash');
    return `<article class="${cls.join(' ')}" data-id="${h(id)}" tabindex="0" draggable="${wait ? 'false' : 'true'}">${moreButton(id)}` +
      `<div class="bc-title" data-act="details" data-key="${h(i.key)}" title="${h(i.summary || i.key)}">${h(i.summary || i.key)}</div>${parentRow(i)}` +
      `<div class="bc-foot"><span class="bc-id">${kindIcon(i)}<span class="bc-key" title="${h(i.key + (i.status ? '\nJira: ' + i.status : ''))}">${h(i.key)}</span>` +
      `${wait ? '<span class="spin"></span>' : ''}${i.category === 'new' ? '' : jiraChip(i.status, i.category)}</span><span class="bc-marks">${prioIcon(i.priority)}${avatar(who)}</span></div></article>`;
  }

  // avatar is the initials of an issue's assignee in their tint (dashutil.assigneeBadge), or a mark
  // saying it has none.
  const avatar = who => (!who ? '' : who.none ? `<span class="bf-avatar none" title="${h(who.tip)}">${ICON_PERSON}</span>`
    : `<span class="bf-avatar" style="--tint:${who.color}" title="${h(who.tip)}">${h(who.text)}</span>`);

  // markOpen lights the cards whose details the drawer or the session panel shows, the epic's section
  // head, and the issue's row among those the search of Jira found.
  function markOpen(root = secsEl) {
    if (!root) return;
    const ids = dr ? ['j:' + dr.key, 't:' + dr.key] : sp ? ['s:' + sp.id] : [];
    for (const c of root.querySelectorAll('.bcard')) c.classList.toggle('dd-open', ids.includes(c.dataset.id));
    for (const s of root.querySelectorAll('.ep-sec')) s.classList.toggle('dd-open', !!dr && !!s.dataset.sec && s.dataset.sec === dr.key);
    for (const r of root.querySelectorAll('.bj-row')) r.classList.toggle('dd-open', !!dr && r.dataset.key === dr.key);
  }

  // cardItems is a card's menu: a to-do issue's, a ticket's (its details, the hand-off when it awaits
  // review and has a session or a space, and Track on board when a track left it in Research, on
  // top, the ticket tool's writes only while there is one) or a session's. A ticket's opens from More
  // ▾ of its details docked beside a workspace too, where Details…, and Move into its workspace for a
  // conversation running outside Workbench, which shows its panel, bring the Dashboard up
  // (withDashboard).
  function cardItems(id) {
    const key = id.slice(2);
    if (id.startsWith('j:')) return todoItems(key);
    if (!id.startsWith('t:')) return sessionItems(key);
    const items = ticketItems(key), t = ticket(key);
    if (!items.length) return items;
    const what = dashutil.isNoTicket(t) ? 'The brief, local state, hand-off and plans' : 'Jira details, local state, hand-off and plans';
    const top = [{ html: mi('', 'Details…', 'Space'), title: what, action: () => { withDashboard(() => openDrawer(key)); } }];
    if (dashutil.canReview(t)) top.push({ html: mi('', 'Review'), title: REVIEW_TIP, action: () => { startReview(t.space.path); } });
    if (P.feature('ticketTool') && t && t.status === 'awaiting-review' && !dashutil.bareTicket(t)) top.push({ html: mi('', 'Commit & Open Draft PRs…'), title: 'Approve the work: its own Claude session commits it and opens draft PRs', action: () => { submitDialog(key); } });
    if (dashutil.retrackable(t)) top.push({ html: mi('', dashutil.TRACK_LABEL), title: RETRACK_TIP, write: ['ledger'], action: () => { trackIssue(key); } });
    return [...top, 'sep', ...items];
  }

  // todoItems is a to-do card's menu: Details…, Assign to me for an epic's child the server says is
  // not yours (mine false), Track on board for a to-do issue Jira has in progress, Start Session…,
  // then Open in Jira, Copy Ticket, Copy Link and Copy Key.
  function todoItems(key) {
    const i = jiraIssue(key);
    if (!i) return [];
    const items = [{ html: mi('', 'Details…', 'Space'), action: () => { withDashboard(() => openDrawer(key)); } }];
    if (!todoIssue(key) && i.mine === false) items.push(assignItem(key, i.assignee || ''));
    if (dashutil.trackable(todoIssue(key))) items.push({ html: mi('', dashutil.TRACK_LABEL), title: TRACK_TIP, write: ['ledger'], action: () => { trackIssue(key); } });
    items.push({ html: mi('', 'Start Session…'), title: startTip(key), action: () => { startDialog(key); } }, 'sep');
    if (isURL(i.url)) items.push({ html: mi('', 'Open in Jira'), title: i.url, action: () => { window.open(i.url, '_blank', 'noopener'); } });
    items.push(...copyItems(key), { html: mi('', 'Copy Key'), action: () => { copy(key); } });
    return items;
  }

  // beside is how the board shows a terminal session: in the right panel next to the board, in the
  // workspace it belongs to.
  function beside(name, workspace = '') {
    const s = allSessions().find(x => x && x.tmux && x.tmux.session === name);
    const ws = (s && (s.tmux.workspace || s.workspace)) || workspace;
    return ws ? { keepDashboard: true, workspace: ws } : { keepDashboard: true };
  }

  const showSession = (name, workspace) => { if (CB.term && name) CB.term.show(name, beside(name, workspace)); };

  // summaryOf is an issue's summary as the board knows it, from the to-do lane, an epic's children, the
  // search of Jira or its details; '' if unknown.
  const summaryOf = key => { const i = jiraIssue(key) || jiraHit(key), c = issueCache.get(key); return (i && i.summary) || (c && c.value && c.value.summary) || ''; };

  // startTip says what Start Session does with a Jira issue the board does not track: whether it first
  // assigns it to you, puts it on the board and moves it to the workflow's start status, which it does by
  // itself for the issues Jira still has in its To Do category that are yours or nobody's only.
  function startTip(key) {
    const st = jiraState(key), who = dashutil.startNote(st, st && st.mine);
    const moves = P.feature('jira') && st && st.category === 'new' && !who.theirs ? ` once Jira has it assigned to you, on the board and ${dashutil.jiraWorkflow().startStatus}` : '';
    return `Start ${P.opLabel('ticket', key)}${moves}${who.theirs ? `; ${st.assignee}'s issue stays as it is in Jira` : ''}`;
  }

  // keepTitles remembers the summary of a to-do issue whose session starts (key, title) in the store,
  // so that a reload keeps it, and loads startTitles from there without the titles no longer needed
  // (dashutil.startTitles): the ticket has its own, or a day went by.
  function keepTitles(key = '', title = '') {
    const saved = store.get('board.startTitles', {});
    const kept = dashutil.startTitles({ ...saved, ...(key && title ? { [key]: { title, at: Date.now() } } : {}) }, tickets(), Date.now(), TITLE_KEEP);
    if (JSON.stringify(kept) !== JSON.stringify(saved)) store.set('board.startTitles', kept);
    startTitles = new Map(Object.entries(kept).map(([k, v]) => [k, v.title]));
  }

  // settleStarting forgets the to-do issues whose session reached the board (lighting its card, and
  // clearing a filter that would hide it), that left the to-do lane, or that waited too long.
  function settleStarting() {
    const now = Date.now(), keys = new Set([...todos(), ...list(data && data.epics).flatMap(e => list(e && e.children))].map(i => i && i.key));
    for (const [key, until] of starting) {
      if (ticket(key)) { reveal('t:' + key); flashes.set('t:' + key, now + FLASH); setTimeout(render, FLASH + 50); }
      if (ticket(key) || !keys.has(key) || until < now) starting.delete(key);
    }
  }

  // ---- drag and drop: Move to ▸ and the to-do lane's menu are its keyboard twins

  let drag = null; // the card being dragged: {id, kind, key, status, lane, section}, section the key of its section
  // The parts of a lane that stay in view as the board scrolls, its head and its strip's label, which
  // carry what a drop on the lane does (data-drop) for the label under them.
  const PINNED = '.lane-head, .ls-pin';

  // cardInfo is what a drag needs of a card: its kind, key, ledger status (a move's, while one is on
  // its way) and lane, for a to-do issue whether it is one of yours and its Jira category, which Track
  // on board goes by (an epic's child that is no to-do issue of yours has neither), and for a ticket
  // whether it is a no-ticket item, has a live session, is bare (no space, worktree or session) and
  // how many of its PRs may be open and how many ended, as the ledger has them. A session card's key
  // is its session's id, its lane the column of its place.
  function cardInfo(id) {
    if (id.startsWith('j:')) {
      const i = jiraIssue(id.slice(2)), mine = i && todoIssue(i.key);
      return i ? { kind: 'todo', key: i.key, status: '', lane: TODO, mine: !!mine, category: (mine && mine.category) || '' } : null;
    }
    if (id.startsWith('s:')) {
      const s = boardOn() && session(id.slice(2)), lane = s && dashutil.sessionLane(dashutil.sessionPlace(s, marksNow()), showDismissed);
      return lane ? { kind: 'session', key: sid(s), status: '', lane } : null;
    }
    const t = id.startsWith('t:') && ticket(id.slice(2));
    if (!t) return null;
    const status = (moves.get(t.key) || {}).status || t.status;
    return { kind: 'ticket', key: t.key, status, lane: dashutil.ticketLane(t, status), noTicket: dashutil.isNoTicket(t), live: dashutil.hasLive(t), bare: dashutil.bareTicket(t),
      openPRs: dashutil.openPRs(t), endedPRs: dashutil.endedPRs(t) };
  }

  const laneName = id => (lanes.find(l => l.id === id) || dashutil.lanes().find(l => l.id === id) || { name: id }).name;
  const ruleFor = sec => (drag && sec ? dashutil.dropRule(drag, sec.dataset.lane) : null);
  // ownColumn is a lane's column in the dragged card's own section, where a drop
  // in that lane's column of any section lands: the board never changes a card's epic
  // (dashutil.dropTarget).
  const ownColumn = lane => secsEl.querySelector(`.ep-col[data-sec="${CSS.escape(drag.section || '')}"][data-lane="${CSS.escape(lane)}"]`);
  // laneAt is the lane a drag is over: the column of that lane in the dragged card's section.
  function laneAt(target) {
    const at = secsEl && target && target.closest && target.closest('.lane');
    if (!at || !secsEl.contains(at)) return null;
    return drag ? ownColumn(dashutil.dropTarget(drag, at.dataset).lane) || at : at;
  }
  // dropZones are what a drag marks: the columns of the dragged card's section.
  const dropZones = () => (drag ? [...secsEl.querySelectorAll(`.ep-col[data-sec="${CSS.escape(drag.section || '')}"]`)] : []);

  // markTargets shows where the dragged card can go: the lanes it can drop on, labelled with what a
  // drop does, those that refuse it labelled with why (a drop there only says so), and dims the rest.
  function markTargets() {
    if (!drag || !secsEl) return;
    $('.board', el).classList.add('dragging');
    for (const sec of dropZones()) {
      const rule = ruleFor(sec), lane = sec.dataset.lane, label = dashutil.dropLabel(rule, laneName(lane));
      sec.classList.toggle('drop-ok', !!rule && !rule.refuse);
      sec.classList.toggle('drop-refused', !!rule && !!rule.refuse);
      sec.classList.toggle('drop-no', !rule && lane !== drag.lane);
      for (const part of sec.querySelectorAll(PINNED)) part.dataset.drop = label;
    }
  }

  function setOver(sec) {
    const box = secsEl;
    if (!box) return;
    for (const s of box.querySelectorAll('.drop-over')) if (s !== sec) s.classList.remove('drop-over');
    if (sec) sec.classList.add('drop-over');
  }

  // endDrag puts the board back as it was before a drag, and lets the redraws it held back happen: a
  // drag, the board's or one of the Queue's rows, ends without the mouseup that would say so.
  function endDrag() {
    pointerDown = false;
    if (drag) {
      drag = null;
      $('.board', el)?.classList.remove('dragging');
      if (secsEl) {
        for (const sec of secsEl.querySelectorAll('.ep-col')) sec.classList.remove('drop-ok', 'drop-refused', 'drop-no', 'drop-over');
        for (const part of secsEl.querySelectorAll(PINNED)) delete part.dataset.drop;
        for (const c of el.querySelectorAll('.bcard.dragged')) c.classList.remove('dragged');
      }
    }
    if (stale) setTimeout(render, 0);
  }

  // perform does what a drop means; a drop the lane refuses only says why.
  function perform(rule, card) {
    if (rule.refuse) toast(`${card.key}: ${rule.refuse}`, 5000);
    else if (rule.act === 'start') startDialog(card.key);
    else if (rule.act === dashutil.TRACK) trackIssue(card.key, rule.status);
    else if (rule.act === 'launch') newTicketSession(card.key, { lane: rule.status });
    else if (rule.act === 'status') moveTo(card.key, rule.status);
    else if (rule.act === 'done') markDone(card.key);
    else if (rule.act === 'merge') moveClean(card.key);
    else if (rule.act === 'submit') submitDialog(card.key);
    else if (rule.act === TODO) todoDialog(card.key);
    else if (dashutil.placeState(rule.act) !== undefined) placeSession(card.key, rule.act);
  }

  // markDone is a drop on Done: Mark Done & Clean Up, or just the move when the ticket keeps
  // nothing on this machine.
  function markDone(key) {
    const t = ticket(key);
    if (!t) return;
    if (dashutil.doneAction(t, data) === 'mark') moveTo(key, 'done');
    else cleanDialog(key, { markDone: true });
  }

  // moveClean is a move to the merged lane from the Board, a drop or Move to ▸: the move there & Clean
  // Up, or just the move when the ticket keeps nothing on this machine (dashutil.keepsNothing, the
  // test a drop on Done goes by). The refresh's moves, the agent's and Move Jira to the merged status
  // never clean.
  function moveClean(key) {
    const t = ticket(key);
    if (!t) return;
    if (dashutil.keepsNothing(t, data)) moveTo(key, MERGED);
    else cleanDialog(key, { merge: true });
  }

  // moveOn is Move to ▸ status: moveClean for the merged lane, else moveTo.
  function moveOn(key, status) {
    if (status === MERGED) moveClean(key);
    else moveTo(key, status);
  }

  el.addEventListener('dragstart', e => {
    const c = e.target.closest && !e.target.closest('a') && e.target.closest('.bcard');
    const info = c && c.getAttribute('draggable') === 'true' && secsEl && secsEl.contains(c) ? cardInfo(c.dataset.id) : null;
    if (!info) { if (c) e.preventDefault(); return; }
    const col = c.closest('.ep-col');
    drag = { id: c.dataset.id, ...info, section: col ? col.dataset.sec : null };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', info.key);
    if (ours()) hideMenu();
    // after the browser took its picture of the card
    setTimeout(() => { if (drag && drag.id === c.dataset.id) { c.classList.add('dragged'); markTargets(); } }, 0);
  });
  el.addEventListener('dragover', e => {
    if (!drag) return;
    const sec = laneAt(e.target), rule = ruleFor(sec);
    setOver(rule ? sec : null);
    if (!rule) { e.dataTransfer.dropEffect = 'none'; return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  });
  el.addEventListener('dragleave', e => { if (drag && !(e.relatedTarget && secsEl && secsEl.contains(e.relatedTarget))) setOver(null); });
  el.addEventListener('drop', e => {
    if (!drag) { endDrag(); return; } // a drop of the Queue's rows
    const card = drag, rule = ruleFor(laneAt(e.target));
    e.preventDefault();
    endDrag();
    if (rule) perform(rule, card);
  });
  el.addEventListener('dragend', endDrag);

  // giveBack returns the keyboard to what had it before a dialog, or to the card that replaced it
  // in a redraw, else to the board while it shows.
  function giveBack(opener) {
    if (document.querySelector('.modal')) return;
    if (opener && opener.isConnected) { opener.focus({ preventScroll: true }); return; }
    const id = opener && opener.dataset && opener.dataset.id;
    const card = id && secsEl && secsEl.querySelector(`.bcard[data-id="${CSS.escape(id)}"]`);
    if (!el.classList.contains('hidden')) (card || el).focus({ preventScroll: true });
  }

  // ---- starting a to-do issue

  // startDialog starts a to-do issue's ticket session, as New Ticket Session does (ticket, model,
  // effort, plan options, review effort and extra instructions), after readying the issue in Jira when asked, which
  // the issues Jira still has in its To Do category are by default: assigned to you, on the board and
  // in the workflow's start status (POST /api/jira/start). A step in Jira that fails starts nothing:
  // the dialog stays open with the error, and the card in the to-do lane, to start again or without
  // Jira. The board stays, with the session beside it. A click beside it asks before it drops the
  // extra instructions typed, or plan options or a review effort picked. A no-ticket item has no issue to move: New
  // Ticket Session starts it.
  function startDialog(prefill = '') {
    const pre = dashutil.parseTicketKey(prefill);
    if (dashutil.isNoTicketKey(pre)) { newTicketSession(pre); return; }
    closeHelp();
    document.querySelector('.modal.dash-new')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new dash-start';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    m.innerHTML = `<div class="form"><h2>Start Ticket Session</h2>
      <label>Ticket</label><input class="tk" spellcheck="false" autocomplete="off" placeholder="${h(P.get().examples.issueKey)} or a Jira link" aria-label="Ticket">
      <div class="dn-hint"></div>
      <div class="dn-row">
        <div class="dn-field"><label>Model</label><input class="model" spellcheck="false" autocomplete="off" placeholder="default" list="dsModels" aria-label="Model"></div>
        <div class="dn-field"><label>Effort</label><select class="effort" aria-label="Effort"><option value="">default</option>${dashutil.EFFORTS.map(x => `<option>${x}</option>`).join('')}</select></div>
      </div>
      ${planRows()}
      ${levelRow('review')}
      <label>Extra instructions</label><textarea class="extra" rows="3" spellcheck="false" placeholder="Optional; added to the prompt after the ticket key" aria-label="Extra instructions"></textarea>
      <label class="ds-check${P.feature('jira') ? '' : ' hidden'}"><input type="checkbox" class="jira"><span>Move to ${h(dashutil.jiraWorkflow().startStatus)} in Jira <span class="ds-note"></span></span></label>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Start Session</button></div></div>
      <datalist id="dsModels">${(dashutil.MODELS || ['opus', 'sonnet']).map(x => `<option value="${h(x)}">`).join('')}</datalist>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [tk, model, effort, extra, hint, jira, note, err, ok] = ['.tk', '.model', '.effort', '.extra', '.dn-hint', '.jira', '.ds-note', '.err', '.ok'].map(s => $(s, m));
    CB.attach?.textarea(extra, { kind: 'instructions' });
    const review = reviewPicker(m, () => update()), plan = planPicker(m, () => update());
    const options = () => ({ review: review.value(), ...plan.value() });
    let key = null, touched = false, dead = null, lookTimer = 0, theirs = false;
    let seen = null; // {key, st}: what a start that found the issue someone else's read of it in Jira
    const looked = new Set();
    const close = () => {
      clearTimeout(lookTimer);
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      giveBack(opener);
    };
    const update = () => {
      key = dashutil.parseTicketKey(tk.value);
      if (dead && dead.key !== key) dead = null;
      const pane = !dead && key && dashutil.deadPane ? dashutil.deadPane(data, key) : null;
      if (pane) dead = { key, name: pane.name };
      hint.innerHTML = ticketHint(key, extra.value, null, options()) + issueLine(key) +
        (dead ? `<div class="dn-warn">${h(dead.name)} exited; Replace kills it and starts again with these options.</div>` : '');
      ok.textContent = dead ? 'Replace Session' : 'Start Session';
      syncJira();
    };
    let asking = false;
    back.onclick = async () => {
      if (asking) return;
      if (extra.value.trim() || review.value() !== 'auto' || planPicked(plan.value())) {
        asking = true;
        const yes = await CB.confirm(DISCARD_SESSION);
        asking = false;
        if (!yes || !m.isConnected) return;
      }
      close();
    };
    tk.addEventListener('input', update);
    extra.addEventListener('input', update);
    jira.addEventListener('change', () => { touched = true; });
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && (e.target !== extra || e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    });
    $('.cancel', m).onclick = close;
    ok.onclick = submit;

    // issueLine is the summary and Jira state under the hint of a to-do issue, an epic's child or an
    // issue the search of Jira found.
    function issueLine(k) {
      const i = k && !ticket(k) && (jiraIssue(k) || jiraHit(k)), who = i && dashutil.assigneeChip(i);
      return i ? `<div class="dn-title">${h(i.summary || '')}</div><div class="ds-meta">${typeIcon(i.type)}${jiraChip(i.status, i.category)}${prioIcon(i.priority)}<span>${h(i.priority || '')}</span>` +
        `${who ? `<span class="ds-who">${h(who.tip)}</span>` : ''}</div>` : '';
    }

    // syncJira sets the Jira checkbox from what is known of the issue, what a start just read of it
    // first: on for a to-do one unless changed by hand, off and disabled for one past the to-do lane's
    // status; off for a to-do one assigned to someone else, which it says, and which checked takes over
    // (theirs). Else its note says what it does before the session starts (dashutil.jiraPlan). An issue
    // the board doesn't know is looked up once. With Jira off it stays off, and hidden.
    function syncJira() {
      theirs = false;
      if (!P.feature('jira')) { jira.checked = false; jira.disabled = true; return; }
      if (dashutil.isNoTicketKey(key)) { jira.checked = false; jira.disabled = true; note.textContent = `${key} has no Jira issue`; note.classList.remove('warn'); return; }
      const st = seen && seen.key === key ? seen.st : key ? jiraState(key) : null;
      if (key && !st && !looked.has(key)) {
        clearTimeout(lookTimer);
        const k = key;
        lookTimer = setTimeout(() => { looked.add(k); fetchIssue(k).then(() => { if (m.isConnected && key === k) syncJira(); }); }, 350);
      }
      const open = !st || st.category === 'new', who = dashutil.startNote(st, st && st.mine);
      jira.disabled = !open;
      if (!touched || !open) jira.checked = !!st && st.category === 'new' && !who.theirs;
      const plan = dashutil.jiraPlan(st ? st.status || P.laneName(TODO) : '', !!(data && data.jiraTeam));
      note.textContent = !key ? '' : !open ? `${key} is ${st.status || 'past ' + P.laneName(TODO)} in Jira already` : who.theirs ? who.note : plan + (who.note ? ` (${who.note})` : '');
      note.classList.toggle('warn', open && who.theirs);
      theirs = open && who.theirs;
    }

    async function submit() {
      if (ok.disabled) return; // a start is under way: Enter must not send another
      err.textContent = '';
      const k = dashutil.parseTicketKey(tk.value), mdl = model.value.trim();
      if (!k) { err.textContent = `Enter a ticket key such as ${P.get().examples.issueKey}, or a Jira link`; tk.focus(); return; }
      if (mdl && !dashutil.validModel(mdl)) { err.textContent = 'A model is an alias such as opus, or a full model name'; model.focus(); return; }
      ok.disabled = true;
      keepTitles(k, summaryOf(k)); // now: the polls while it starts find the issue gone from the to-do lane
      const label = ok.textContent, transition = jira.checked && !jira.disabled, reassign = transition && theirs;
      if (transition) ok.textContent = 'Updating Jira…';
      try {
        const replace = !!dead && dead.key === k;
        const res = dashutil.isNoTicketKey(k) ? await startTicket(k, mdl, effort.value, extra.value.trim(), replace, options())
          : await startFromJira(k, { model: mdl, effort: effort.value, ...options(), extra: extra.value.trim(), transition, reassign, replace });
        if (res.dead) { // its session died meanwhile: keep everything typed and offer Replace
          dead = { key: k, name: res.name };
          update();
          ok.disabled = false;
          ok.focus();
          return;
        }
        if (m.isConnected) close();
        started(k, res, { open: true });
      } catch (e) {
        if (!m.isConnected) { toast(`Cannot start ${k}: ${e.message}`, 8000); return; } // closed while Jira was being updated
        if (e.jira && e.jira.assignee) { // someone else's in Jira now: say so, and leave taking it over to the box
          seen = { key: k, st: { status: e.jira.status || '', category: 'new', assignee: e.jira.assignee } };
          touched = false;
          syncJira();
        }
        err.textContent = dashutil.startFailure(e.message, e.jira);
        ok.textContent = label;
        ok.disabled = false;
      }
    }

    tk.value = prefill || '';
    update();
    (prefill ? model : tk).focus();
  }

  // jiraState is what the board knows of an issue's Jira status, {status, category}, else null:
  // mine for one of your to-do issues or tickets, else its assignee ('' for none) when known, and
  // mine when the server marks an epic's child yours, or the search of Jira or its details say so.
  function jiraState(key) {
    const i = todoIssue(key), t = ticket(key), e = epicChild(key), f = jiraHit(key), c = issueCache.get(key);
    if (i) return { status: i.status, category: i.category, mine: true };
    if (t && t.jira && t.jira.category) return { status: t.jira.status, category: t.jira.category, mine: true };
    if (e) return { status: e.status, category: e.category, assignee: e.assignee || '', mine: e.mine === true };
    if (f) return { status: f.status, category: f.category, assignee: f.assignee || '', mine: f.mine === true };
    if (c && c.value) return { status: c.value.status, category: c.value.category, assignee: c.value.assignee || '', mine: c.value.mine === true };
    return null;
  }

  // startFromJira asks POST /api/jira/start for a ticket session, with transition after the issue was
  // readied in Jira (assigned to you, on the board, in the start status), with reassign too when it is
  // someone else's and you agreed to take it over: {name, key, sessionId, workspace, jira}. A 409
  // means the session exists: {name, existing: true} while it runs, {name, dead: true} once it died,
  // which replace starts again. When a step in Jira failed nothing started: the error thrown carries
  // the server's jira, which names the step, and whose the issue is when that stopped it. A server
  // without the route starts the session alone.
  async function startFromJira(key, { model, effort, review, plan, planner, plannerEffort, extra, transition, reassign, replace }) {
    const { cols, rows } = CB.term ? CB.term.size() : { cols: 120, rows: 32 };
    const body = { key, transition: !!transition, cols, rows };
    if (model) body.model = model;
    if (effort) body.effort = effort;
    if (review && review !== 'auto') body.review = review;
    Object.assign(body, dashutil.planFields({ plan, planner, plannerEffort }));
    if (extra) body.extra = extra;
    if (reassign) body.reassign = true;
    if (replace) body.replace = true;
    const r = await post('jira/start', body);
    if (r.status === 404 && /page not found/i.test(r.text)) return { ...(await startTicket(key, model, effort, extra, replace, { review, plan, planner, plannerEffort })), jira: null };
    if (r.status === 409 && r.json && r.json.name) return r.json.dead === true ? { ...r.json, dead: true } : { ...r.json, existing: true };
    if (!r.ok) throw Object.assign(new Error(said(r) || `Cannot start ${key}`), { jira: (r.json && r.json.jira) || null });
    return r.json || {};
  }

  // started shows a to-do issue's new session, while the card waits in the to-do lane for the session to
  // reach the board, and says in short what was done in Jira. Started from its dialog (open), it shows
  // the ticket's workspace tab, waiting for the ticket session to make the workspace, and the session's
  // terminal there, as showStarted does; from the Agent tab's proposals, the session beside the board
  // and its workspace a tab behind it.
  function started(key, res, { open = false } = {}) {
    const name = res.name || '', did = dashutil.jiraDone(res.jira);
    if (!res.existing) starting.set(key, Date.now() + TODO_WAIT);
    if (open && CB.ws) {
      CB.ws.openTicket(res.key || key, res.workspace);
      if (CB.term && name) CB.term.show(name);
    } else {
      if (CB.ws && res.workspace) CB.ws.open(res.workspace, { activate: false });
      showSession(name, res.workspace);
    }
    toast((res.existing ? `${key} already has a session; showing it` : `Started ${key}`) + (did ? ` · Jira: ${did}` : ''), did ? 5000 : 4000);
    render();
    poll();
  }

  // ---- Track on board: a Jira issue in progress recorded on the board without a session

  const TRACK_TIP = 'Record it on the board, and its open PRs, without starting a session';
  const RETRACK_TIP = 'Finish tracking it: record its open PRs and move it where they put it, without starting a session';
  const tracking = new Set(); // the to-do issues whose Track on board is on its way

  // trackIssue records a Jira issue in progress on the board, and its open PRs, without a session or a
  // space (POST /api/tickets/track), answering {ok, text}: where its open PRs put it, the review lane (PR
  // open while one is a draft), else in status, the lane it was dropped on, else in Implementing. A
  // ticket a track left in Research is taken up again the same way. Its to-do card waits, dimmed,
  // until the server answers; a toast says where it went or why not (dashutil.trackOutcome), and the
  // poll that follows at once brings its card, lit as a new item's is.
  async function trackIssue(key, status = '') {
    if (tracking.has(key)) {
      const text = `Tracking ${key} is on its way already`;
      toast(text);
      return { ok: false, text };
    }
    tracking.add(key);
    render();
    const r = await post('tickets/track', status ? { key, status } : { key }).catch(failed);
    tracking.delete(key);
    const out = dashutil.trackOutcome(key, r, status);
    if (out.onBoard) reveals.set(key, Date.now() + REVEAL_WAIT);
    toast(out.text, out.ok ? 5000 : 8000);
    render();
    poll();
    return { ok: out.ok, text: out.text };
  }

  // ---- commit and open draft PRs: the hand-off of an approved ticket to its own session

  const SUBMIT_DONE = {
    typed: n => `Typed the commit and draft PR request into ${n}`,
    resumed: n => `Resumed ${n} with the commit and draft PR request`,
    started: n => `Started ${n} with the commit and draft PR request`,
  };

  // submitDialog asks before handing an approved ticket back to its session: POST
  // /api/tickets/submit types the approval (the approve operation, as GET /api/profile previews it)
  // into the ticket's own Claude session, resuming it in a terminal when it exited, and sets the
  // ticket to PR open.
  function submitDialog(key) {
    const t = ticket(key);
    if (!t) { toast(`${key} is not on the board`); return; }
    closeHelp();
    document.querySelector('.modal.dash-submit')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-submit';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    const prompt = dashutil.submitPrompt(key);
    m.innerHTML = `<div class="form"><h2>Commit &amp; Open Draft PRs</h2><div class="dc-title">${h(key)}${t.title ? ' · ' + h(t.title) : ''}</div>
      <label>Sent to ${h(key)}’s own Claude session</label>
      <div class="dsub-prompt">${h(prompt)}</div>
      <div class="dsub-note">${submitNote(t)}</div>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn alt hidden"></button><button class="btn primary ok">Commit &amp; Open Draft PRs</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [err, ok, alt, cancel] = ['.err', '.ok', '.alt', '.cancel'].map(s => $(s, m));
    let busy = false;
    const close = () => {
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      giveBack(opener);
    };
    back.onclick = () => { if (!busy) close(); };
    cancel.onclick = close;
    ok.onclick = () => send(false);
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); if (!busy) close(); } });
    ok.focus();

    function offer(label, fn) {
      alt.textContent = label;
      alt.onclick = fn;
      alt.classList.remove('hidden');
      alt.focus();
    }

    async function send(fresh) {
      busy = true;
      ok.disabled = alt.disabled = true;
      err.textContent = '';
      const { cols, rows } = CB.term ? CB.term.size() : { cols: 120, rows: 32 };
      const r = await post('tickets/submit', fresh ? { key, fresh: true, cols, rows } : { key, cols, rows }).catch(failed);
      busy = false;
      ok.disabled = alt.disabled = false;
      const j = r.json || {};
      if (r.ok && j.name) { // sent; ok false when the status change after it failed
        close();
        if (j.ok !== false) moves.set(key, { status: 'pr-open', until: Date.now() + MOVE_WAIT });
        const sent = (SUBMIT_DONE[j.mode] || SUBMIT_DONE.typed)(j.name);
        toast(j.ok !== false ? `${sent}; ${key} is PR open` : `${sent}, but ${key} could not be set to PR open: ${firstText(j.output) || `${tool()} set failed`}`, j.ok !== false ? 6000 : 9000);
        showSession(j.name, (t.space && t.space.path) || '');
        render();
        poll();
        return;
      }
      alt.classList.add('hidden');
      err.textContent = dashutil.submitProblem(key, r.status === 409 ? j : null, said(r));
      if (r.status === 409 && j.error === 'no-session') offer('Start a New Session', () => send(true));
      else if (r.status === 409 && j.error === 'external') offer('Copy Prompt', () => copy(prompt));
      else if (r.status === 409 && j.name) offer('Show Session', () => { close(); showSession(j.name, (t.space && t.space.path) || ''); });
      ok.textContent = 'Try Again';
    }
  }

  // submitNote says where the request goes, from what the board knows of the ticket's sessions.
  function submitNote(t) {
    const s = dashutil.submitTarget(data, t.key), blocked = dashutil.submitBlocked(s), out = dashutil.submitOutside(data, t, s);
    const then = ` Then ${h(t.key)} moves to ${h(P.laneName('in-review'))}, draft (PR open).`;
    if (s && !s.dead && s.state === 'idle') return `${h(s.name)} is idle: the request is typed into it.${then}`;
    if (blocked) return `<span class="warn">${h(blocked)}</span>${then}`;
    if (out) {
      const where = out.host && out.host.app ? `in ${out.host.app}` : 'outside Workbench';
      return `<span class="warn">${h(dashutil.sessionName(out) || `${t.key}'s claude`)} runs ${h(where)}, where nothing can be typed into it: paste the request there yourself, then move ${h(t.key)} to ${h(P.laneName('in-review'))}.</span>`;
    }
    if (s && s.dead) return `${h(s.name)} exited: it resumes its conversation with the request.${then}`;
    const ended = list(t.sessions).some(x => x && x.state === 'exited' && x.id && !String(x.id).startsWith('tmux:'));
    return (ended ? `A new terminal session, ${h(t.key)}-<i>n</i>, resumes the ticket’s last conversation with the request, where it lives.`
      : `${h(t.key)} has no Claude session to resume; you can start a new one with the request.`) + then;
  }

  // ---- Create Workspace: a ticket and a workspace for a conversation of no ticket

  const CREATE_TIP = 'Give this conversation a ticket and a workspace of its own, and move it there';
  // The dialog's two sides, as New Ticket Session's: a Jira ticket, or a new no-ticket item.
  const CREATE_MODES = [['jira', 'Jira ticket', 'A Jira issue; the board gets it if it lacks it'],
    ['local', 'No ticket', 'A new no-ticket item, its brief made of the title']];

  // createDialog gives a Claude session of no ticket a ticket and a workspace (POST
  // /api/sessions/workspace): a Jira ticket, which the board gets if it lacks it, or a new no-ticket
  // item titled after the conversation; the repos picked, the one its directory is in to begin
  // with; and a base, origin/main or the branch that directory is on. The conversation then moves
  // into the workspace with /cd, and the workspace and its terminal show. Where it lives, its repo
  // and branch and the clones to pick from come from GET /api/sessions/workspace.
  async function createDialog(id) {
    const s = session(id);
    if (!s) return;
    closeHelp();
    document.querySelector('.modal.dash-cw')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new dash-cw';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    const name = dashutil.sessionName(s) || sid(s).slice(0, 8), title = (s.transcript && s.transcript.title) || '';
    m.innerHTML = `<div class="form"><h2>Create Workspace</h2><div class="dc-title">${h(name)}${title ? ' · ' + h(title) : ''}</div>
      <div class="cw-body"><div class="dd-loading"><span class="spin"></span>Looking at where it runs…</div></div>
      <div class="cw-status hidden"><span class="spin"></span>Making the workspace: ${h(tool())} space adds a worktree per repo, which can take a minute</div>
      <div class="err"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok" disabled>Create Workspace</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [body, status, err, ok] = ['.cw-body', '.cw-status', '.err', '.ok'].map(x => $(x, m));
    let busy = false, mode = store.get('board.cwMode', 'jira') === 'local' ? 'local' : 'jira', submit = () => {};
    const close = () => {
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      giveBack(opener);
    };
    back.onclick = () => { if (!busy) close(); };
    $('.cancel', m).onclick = () => { if (!busy) close(); };
    ok.onclick = () => submit();
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); if (!busy) close(); }
      else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); submit(); }
    });
    $('.cancel', m).focus();

    let facts;
    try { facts = await api('sessions/workspace', { id: s.id, cwd: s.cwd || '' }); } catch (e) {
      if (!m.isConnected) return;
      body.innerHTML = `<div class="dd-err">Cannot tell where it runs: ${h(firstText(e.message))}</div>`;
      return;
    }
    if (!m.isConnected) return;
    const repos = list(facts.repos), where = tilde(facts.cwd || s.cwd || '');
    body.innerHTML = `<div class="dn-mode" role="radiogroup" aria-label="What the workspace is for">${CREATE_MODES.map(([k, label, tip]) => `<button type="button" role="radio" data-mode="${k}" title="${h(tip)}">${label}</button>`).join('')}</div>
      <div class="dn-part" data-part="jira"><label>Ticket</label><input class="tk" spellcheck="false" autocomplete="off" placeholder="${h(P.get().examples.issueKey)} or a Jira link" aria-label="Ticket"><div class="dn-hint tk-hint"></div></div>
      <div class="dn-part" data-part="local"><label>Title</label><input class="nt-title" maxlength="${dashutil.NO_TICKET_LIMITS.title}" autocomplete="off" placeholder="What the work is" aria-label="Title"><div class="dn-hint nt-hint"></div></div>
      <label>Repos</label>${repos.length ? `<div class="cw-repos">${repos.map(r => `<label class="ds-check"><input type="checkbox" value="${h(r)}"${r === facts.repo ? ' checked' : ''}><span>${h(r)}</span></label>`).join('')}</div>`
        : `<div class="dn-hint dn-warn">${P.get().dirs.clones ? `No clones under ${h(P.get().dirs.clones)} to make a workspace of` : 'Set clones_dir to pick repos'}</div>`}
      <label>Base</label><input class="cw-base" spellcheck="false" autocomplete="off" list="cwBases" value="origin/main" aria-label="Base">
      <datalist id="cwBases">${dashutil.baseChoices(facts.branch).map(b => `<option value="${h(b)}">`).join('')}</datalist>
      <div class="dn-hint">${facts.branch ? `origin/main, or <code>${h(facts.branch)}</code>, the branch ${h(where)} is on` : 'Where the workspace\'s branches start'}</div>
      <div class="dsub-note cw-note">${createNote(s, where)}</div>`;
    const [modes, tk, tkHint, ntTitle, ntHint, base] = ['.dn-mode', '.tk', '.tk-hint', '.nt-title', '.nt-hint', '.cw-base'].map(x => $(x, body));
    ntTitle.value = dashutil.workspaceTitle(s, facts.prompt);
    const boxes = () => [...body.querySelectorAll('.cw-repos input')];
    const update = () => {
      const key = dashutil.parseTicketKey(tk.value), t = key && ticket(key);
      const known = key && ((t && (t.title || (t.jira && t.jira.summary))) || summaryOf(key));
      tkHint.innerHTML = !key ? `Paste a key such as ${h(P.get().examples.issueKey)}, or a Jira link` : t ? `${h(key)} is on the board${known ? ': ' + h(known) : ''}`
        : `${h(key)} goes on the board${known ? ' as “' + h(known) + '”' : ''}${dashutil.isNoTicketKey(key) ? '; an nt- key needs its item on the board already' : ''}`;
      const ttl = ntTitle.value.trim();
      ntHint.innerHTML = ttl ? `Makes <code>${h(dashutil.noTicketKey(ttl, dashutil.boardKeys(data), translit))}</code> with its brief, as New Ticket Session does` : 'The no-ticket item\'s title, which its key and brief are made of';
      ok.textContent = 'Create Workspace';
    };
    const setMode = (to, pick) => {
      mode = to;
      if (pick) store.set('board.cwMode', to);
      for (const b of modes.children) { const on = b.dataset.mode === to; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
      for (const p of body.querySelectorAll('.dn-part')) p.classList.toggle('hidden', p.dataset.part !== to);
      err.textContent = '';
      update();
    };
    modes.addEventListener('click', e => {
      const b = e.target.closest('[data-mode]');
      if (!b || b.dataset.mode === mode) return;
      setMode(b.dataset.mode, true);
      (mode === 'local' ? ntTitle : tk).focus();
    });
    modes.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      setMode(mode === 'jira' ? 'local' : 'jira', true);
      $(`[data-mode="${mode}"]`, modes).focus();
    });
    for (const x of [tk, ntTitle]) x.addEventListener('input', update);

    submit = async () => {
      if (busy) return;
      err.textContent = '';
      const req = dashutil.workspaceRequest({ id: s.id, mode, ticket: tk.value, title: ntTitle.value, repos: boxes().filter(b => b.checked).map(b => b.value), base: base.value });
      if (req.message) { err.textContent = req.message; ({ ticket: tk, title: ntTitle, base, repos: boxes()[0] || ok })[req.field].focus(); return; }
      const { cols, rows } = CB.term ? CB.term.size() : { cols: 120, rows: 32 };
      busy = true;
      ok.disabled = true;
      ok.textContent = 'Creating…';
      status.classList.remove('hidden');
      const r = await post('sessions/workspace', { ...req.body, cols, rows }).catch(failed);
      busy = false;
      ok.disabled = false;
      ok.textContent = 'Create Workspace';
      status.classList.add('hidden');
      const j = r.json || {};
      poll();
      if (!r.ok) { err.textContent = said(r); return; }
      if (!j.ok) { err.innerHTML = `${h(j.error || 'The workspace was not made')}<div class="dc-out bad">${stepsHTML(j, r)}</div>`; ok.textContent = 'Try Again'; return; }
      close();
      created(s, j);
    };
    setMode(mode);
    ok.disabled = !repos.length;
    (mode === 'local' ? ntTitle : tk).focus();
  }

  // createNote says in the dialog what becomes of the conversation and of the directory it leaves.
  function createNote(s, where) {
    const busy = dashutil.busyNote(s), stays = `Uncommitted changes in ${h(where || 'its directory')} stay there: the workspace starts from the base.`;
    switch (dashutil.moveKind(s)) {
      case 'type': return (busy ? `<span class="warn">${h(busy)}</span> ` : `Then /cd moves the conversation into the workspace. `) + stays;
      case 'resume': return `Then the conversation resumes where it lives and /cd moves it into the workspace. ${stays}`;
      case 'outside': return `It runs in ${h((s.host && s.host.app) || 'another terminal')}: once the workspace is made, run the /cd shown here in it to move it there. ${stays}`;
    }
    return stays;
  }

  // created shows what Create Workspace made: the workspace and the conversation's terminal there
  // once it moved; else the panel of a session running elsewhere, which says what to run in it, or
  // why it did not move.
  function created(s, j) {
    const c = j.conflict || {};
    if (j.moved) {
      toast(`Made ${j.key}'s workspace and moved ${j.moved.name} into it`, 5000);
      showIn(j.moved.name, j.workspace, null);
    } else if (c.error === 'external' && c.command) {
      copy(c.command, `Made ${j.key}'s workspace; run it in ${(s.host && s.host.app) || 'that session'} to move the conversation there`);
      openSession(sid(s));
    } else {
      const why = dashutil.moveProblem(c).replace(/^Not moved: /, '');
      toast(`Made ${j.key}'s workspace, but the conversation did not move: ${why.charAt(0).toLowerCase() + why.slice(1)}`, 9000);
    }
  }

  // ---- the details drawer

  // tabsOf is the drawer's tabs for a key: a no-ticket item's Brief stands in for a Jira ticket's
  // Details, and it has no Jira comments; an epic's Children come first. A dock has no Plans, which
  // the Plan tab beside the workspace shows, as it lists no PRs (viewPRs); viewTabs are a view's.
  const noTicketItem = key => dashutil.isNoTicket(ticket(key) || { key });
  const tabsOf = (key, docked = false) => dashutil.drawerTabs(noTicketItem(key), epicKey(key), docked);
  const viewTabs = v => tabsOf(v.key, v.docked);
  // epicKey reports an epic: one the board lists, or an issue whose type says so.
  const epicKey = key => epicKeySet().has(key) || [todoIssue(key), (issueCache.get(key) || {}).value].some(i => i && dashutil.issueKind(i.type) === 'epic');
  const epicOfKey = key => list(data && data.epics).find(e => e && e.key === key) || null;
  const FRESH = 60000;          // Jira details and docs fetched this recently show without a fetch
  const issueCache = new Map(); // key → {at, value, error, stamp, pending}: GET /api/jira/issue
  const docCache = new Map();   // key → the same for GET /api/tickets/docs
  const DRAWER_TAB = 'board.drawerTab'; // where the store keeps the tab picked last in the drawer
  const DOCK_TAB = 'board.dockTab';     // and in a dock, its own
  // A details view shows a ticket's details: the drawer over the board, or a dock, mounted in a host
  // elsewhere on the page (mountDetails). {box, key, tab, tabKey, opener, docked, live}: its element,
  // its key, the tab it shows and the store key of the tab picked there; the drawer's opener, which
  // gets the keyboard back as it closes; docked for a dock, live while it is mounted.
  let dr = null;                // the drawer while it shows
  let drBox = null;             // its element, kept while hidden
  const docks = new Map();      // host → its dock, kept while unmounted

  const inDrawer = node => !!(dr && drBox && node && drBox.contains(node));
  // views are the details views shown: the drawer while it shows, and the docks mounted; viewOf the
  // one node is in.
  const views = () => [...(dr ? [dr] : []), ...[...docks.values()].filter(v => v.live)];
  const viewOf = node => views().find(v => v.box.contains(node)) || null;
  const fetchIssue = (key, force) => fetchInto(issueCache, 'jira/issue', key, force);
  const fetchDocs = (key, force) => fetchInto(docCache, 'tickets/docs', key, force);

  // openingTab is the tab a view, a dock or not, opens key on: an epic's Children, else the one
  // picked last there.
  function openingTab(key, tabKey, docked = false) {
    const tabs = tabsOf(key, docked);
    return dashutil.drawerTab(tabs, tabs[0][0] === 'children' ? 'children' : store.get(tabKey, 'details'));
  }

  // fetchInto loads key's entry of a cache from an API path, sharing a fetch in flight. A failed
  // fetch keeps the value fetched before.
  function fetchInto(cache, path, key, force) {
    const c = cache.get(key);
    if (c && c.pending) return c.pending;
    if (c && c.value && !c.error && !force && Date.now() - c.at < FRESH) return Promise.resolve(c);
    const pending = api(path, { key })
      .then(value => ({ at: Date.now(), value, stamp: dashutil.hash(JSON.stringify(value)) }),
        e => ({ at: Date.now(), value: c && c.value, stamp: c && c.stamp, error: e.message }))
      .then(r => { cache.set(key, r); return r; });
    cache.set(key, { ...(c || {}), pending });
    return pending;
  }

  // detailsEl builds a details view's element (tag, of class cls): its header, PRs, tabs and body,
  // whose keys, clicks and plans opened go to the view of() answers, null while none shows there.
  function detailsEl(tag, cls, of) {
    const box = document.createElement(tag);
    box.className = cls;
    box.tabIndex = -1;
    box.innerHTML = '<div class="dd-head"></div><div class="dd-prs hidden"></div><div class="dd-tabs" role="tablist"></div><div class="dd-body"></div>';
    box.addEventListener('keydown', e => { const v = of(); if (v) drawerKey(v, e); });
    box.addEventListener('click', e => { const v = of(); if (v) (v.docked ? dockClick : drawerClick)(v, e); });
    box.addEventListener('toggle', e => { const v = of(); if (v && e.target.matches && e.target.matches('details[open]')) fillMarkdowns(v, e.target); }, true);
    return box;
  }

  function drawerEl() {
    if (drBox && drBox.isConnected) return drBox;
    skeleton();
    drBox = detailsEl('aside', 'dd hidden', () => dr);
    drBox.setAttribute('role', 'dialog');
    drBox.insertAdjacentHTML('afterbegin', '<div class="dd-grip" title="Drag to resize; double-click resets"></div>');
    $('.board', el).appendChild(drBox);
    const w = +store.get('board.drawerW', 0);
    if (w) drBox.style.width = w + 'px';
    grip($('.dd-grip', drBox), drBox);
    return drBox;
  }

  // openDrawer shows a ticket's details over the board: its pull requests, its Jira issue, what the
  // board knows of it here, its review hand-off and its plans. Clicking another title shows that
  // one. It takes the place of the session panel.
  function openDrawer(key, opener) {
    if (!key) return;
    if (ours()) hideMenu();
    const from = opener || document.activeElement;
    if (sp) closeSession();
    const box = drawerEl();
    const same = dr && dr.key === key;
    dr = { box, key, tab: same ? dashutil.drawerTab(tabsOf(key), dr.tab) : openingTab(key, DRAWER_TAB), tabKey: DRAWER_TAB, opener: dr && inDrawer(from) ? dr.opener : from };
    box.classList.remove('hidden');
    box.setAttribute('aria-label', `${key} details`);
    loadDrawer(dr, false);
    markOpen();
    box.focus({ preventScroll: true });
  }

  // returnTo is what takes the keyboard back from the drawer or the session panel for what opened it:
  // the opener, or when it shows nowhere (a row's control on Today waiting hidden for its ⋯ menu, or
  // one a repaint replaced) the row holding it, or the row with its data-id that took its place.
  function returnTo(opener) {
    if (!opener || opener.getClientRects().length) return opener;
    const row = opener.closest('[tabindex]');
    if (!row || row.isConnected) return row;
    const id = row.dataset && row.dataset.id;
    return id ? el.querySelector(`[data-id="${CSS.escape(id)}"][tabindex]`) : null;
  }

  function closeDrawer() {
    if (!dr) return;
    const { key, opener } = dr, had = inDrawer(document.activeElement) || document.activeElement === drBox;
    dr = null;
    drBox.classList.add('hidden');
    markOpen();
    if (!had) return;
    const card = secsEl && secsEl.querySelector(`.bcard[data-id="t:${CSS.escape(key)}"], .bcard[data-id="j:${CSS.escape(key)}"], .ep-title[data-key="${CSS.escape(key)}"]`);
    const back = returnTo(opener);
    ((back && back.isConnected && el.contains(back) && back) || card || el).focus({ preventScroll: true });
  }

  // loadDrawer fetches what a details view shows: the docs, the state of the PRs it lists, and the
  // Jira issue unless it is a no-ticket item's, which has none.
  function loadDrawer(v, force) {
    const key = v.key, paint = painter(v);
    if (!noTicketItem(key)) fetchIssue(key, force).then(paint);
    fetchDocs(key, force).then(paint);
    fetchPRs(viewPRs(v), force);
    paint(); // the spinners
  }

  // painter draws a details view once what was fetched for it is in, unless it shows another key or
  // no longer shows by then.
  const painter = v => { const key = v.key; return () => { if (v.key === key && views().includes(v)) paintDrawer(v); }; };

  // viewPRs are the PRs a details view lists, those the ledger recorded for its ticket; a dock lists
  // none, as the PRs tab beside the workspace does.
  const viewPRs = v => { const t = v && !v.docked && ticket(v.key); return t ? dashutil.prURLsOf(t) : []; };

  // refreshDrawer follows a poll in the details views: the drawer, while the board shows, fetches the
  // state of the PRs a refresh found or that was fetched a while ago and draws its state and header,
  // unless text is selected in it; a dock refreshes too (refreshDock), unless text is selected in it.
  function refreshDrawer() {
    const s = getSelection(), selecting = v => !!s && !s.isCollapsed && v.box.contains(s.anchorNode);
    if (dr && !el.classList.contains('hidden')) {
      fetchPRs(viewPRs(dr));
      if (!selecting(dr)) paintDrawer(dr);
    }
    for (const v of views()) if (v.docked && !selecting(v)) refreshDock(v);
  }

  // refreshDock follows a poll in a dock, which may stay open beside the code for long: its Jira
  // issue and docs are fetched again once fetched FRESH ago, a failure too.
  function refreshDock(v) {
    const due = c => !!c && !c.pending && Date.now() - c.at >= FRESH, paint = painter(v);
    if (!noTicketItem(v.key) && due(issueCache.get(v.key))) fetchIssue(v.key, true).then(paint);
    if (due(docCache.get(v.key))) fetchDocs(v.key, true).then(paint);
    paintDrawer(v);
  }

  // paintDrawer draws a details view, giving the keyboard to the control that replaced the focused
  // one.
  function paintDrawer(v) {
    const box = v.box, a = document.activeElement, had = a === box || box.contains(a);
    const sel = had && a !== box ? ['act', 'tab', 'key', 'name', 'url', 'scope'].filter(k => a.dataset && a.dataset[k]).map(k => `[data-${k}="${CSS.escape(a.dataset[k])}"]`).join('') : '';
    drawDrawer(v);
    if (!had || (a.isConnected && box.contains(a))) return;
    ((sel && box.querySelector(sel)) || box).focus({ preventScroll: true });
  }

  // drawDrawer draws a details view from the board's data and what was fetched. Its body is rebuilt
  // only when what it shows changed; the local state, which polls change, is patched.
  function drawDrawer(v) {
    const { box, key, tab } = v, nt = noTicketItem(key);
    const e = epicOfKey(key), t = ticket(key), i = nt ? null : jiraIssue(key) || (e && { ...e, type: 'Epic' }), ic = nt ? {} : issueCache.get(key) || {}, dc = docCache.get(key) || {};
    patch($('.dd-head', box), nt ? briefHead(v, t, dc) : drawerHead(v, t, i, ic));
    const prs = $('.dd-prs', box), urls = viewPRs(v);
    prs.classList.toggle('hidden', !urls.length);
    patch(prs, prSection(urls, 'Pull requests', 'drawer'));
    patch($('.dd-tabs', box), drawerTabs(v, ic.value, dc.value));
    const body = $('.dd-body', box);
    const loading = c => (c.value ? '' : c.error || (c.pending ? 'pending' : ''));
    const kids = tab === 'children' ? dashutil.hash(childrenBody(key)) : ''; // which polls change
    const layout = [key, tab, !!t, ic.stamp || '', loading(ic), dc.stamp || '', loading(dc), kids].join('|');
    if (body._layout !== layout) {
      const top = body._layout && body._layout.startsWith(`${key}|${tab}|`) ? body.scrollTop : 0;
      body._layout = layout;
      body.innerHTML = drawerBody(key, tab, t, ic, dc);
      fillMarkdowns(v, body);
      body.scrollTop = top;
    }
    const local = $('.dd-local', body);
    if (local && t) patch(local, localHTML(key, t));
    docComments(v, body);
    updateTimes(v.docked ? box : el);
  }

  // closeButton closes the drawer; a dock has none, as its host closes it.
  const closeButton = v => (v.docked ? '' : `<button class="icon-btn dd-close" data-act="dd-close" title="Close (Esc)">${ICON_X}</button>`);

  function drawerHead(v, t, i, ic) {
    const key = v.key, x = ic.value || i || {};
    const url = jiraURL(key);
    const status = x.status || (t && t.jira && t.jira.status) || '';
    const category = x.category || (t && t.jira && t.jira.category) || '';
    const ledger = ledgerChip(t);
    const parts = [x.type && h(x.type), x.priority && `${prioIcon(x.priority)}${h(x.priority)}`, ic.value && ic.value.assignee && `Assignee ${h(ic.value.assignee)}`,
      x.updated && `Updated ${time(x.updated, 'ago', 'Updated in Jira')}`].filter(Boolean);
    return `<div class="dd-row">${typeIcon(x.type)}<span class="dd-key">${h(key)}</span>${jiraChip(status, category)}${ledger}` +
      `${ic.pending || docCache.get(key)?.pending ? '<span class="spin" title="Loading"></span>' : ''}<span class="spacer"></span>` +
      `<button class="icon-btn" data-act="dd-reload" title="Fetch the Jira issue and docs again">${ICON_REFRESH}</button>` + copyButtons(key) +
      (url ? `<a class="tbtn dd-jira" href="${h(url)}" target="_blank" rel="noopener noreferrer" title="${h(url)}" aria-label="Open in Jira"><span class="dd-label">Open in Jira</span>${ICON_OPEN}</a>` : '') +
      `${closeButton(v)}</div><h2 class="dd-title">${h(x.summary || (t && t.title) || key)}</h2>` +
      (parts.length ? `<div class="dd-meta">${parts.map(p => `<span>${p}</span>`).join('')}</div>` : '') + drawerActs(v, t, ic.value);
  }

  const ledgerChip = t => (t ? `<span class="dash-chip dd-lane" data-lane="${h(dashutil.ticketLane(t))}" title="Ledger status">${h(P.statusLabel(t.status) || 'no status')}</span>` : '');

  // briefHead is a no-ticket item's drawer header: no Jira issue to show or open, the title its
  // ledger entry or else its brief gives.
  function briefHead(v, t, dc) {
    const key = v.key, brief = dashutil.briefOf(dc.value, key);
    const title = (t && t.title) || (brief && dashutil.briefTitle(brief.markdown)) || key;
    return `<div class="dd-row"><span class="dd-key">${h(key)}</span>${ntChip(key)}${ledgerChip(t)}` +
      `${dc.pending ? '<span class="spin" title="Loading"></span>' : ''}<span class="spacer"></span>` +
      `<button class="icon-btn" data-act="dd-reload" title="Read the brief and docs again">${ICON_REFRESH}</button>` + copyButtons(key) +
      `${closeButton(v)}</div><h2 class="dd-title">${h(title)}</h2>` + drawerActs(v, t);
  }

  // ---- Copy Ticket

  // jiraURL is the page of key's Jira issue as the board knows it: from its details, the to-do lane, an
  // epic or its child, the ticket or a search of Jira; '' for none, a no-ticket item's.
  function jiraURL(key) {
    const t = ticket(key), i = jiraIssue(key) || jiraHit(key), x = (issueCache.get(key) || {}).value;
    return [x && x.url, i && i.url, t && t.jiraUrl, (epicOfKey(key) || {}).url].find(isURL) || '';
  }

  // copyButtons are a details view's Copy Ticket, beside Open in Jira, and its ▾, the menu of what
  // else it copies (copyMenu).
  function copyButtons(key) {
    const tip = noTicketItem(key) ? `Copy ${key} as Markdown: its key, title and brief`
      : `Copy ${key} as Markdown, ready to paste into a chat, a doc or an agent: its fields, description and comments, with rich text that keeps the link`;
    return `<span class="dd-copy"><button class="tbtn" data-act="dd-copy" data-key="${h(key)}" title="${h(tip)}" aria-label="Copy Ticket">${ICON_COPY}<span class="dd-label">Copy Ticket</span></button><button class="tbtn dd-copy-more" data-act="dd-copy-menu" data-key="${h(key)}" data-menu ` +
      `aria-haspopup="menu" aria-label="${h(`More ways to copy ${key}`)}" title="${h(`Copy ${key}'s ticket, key${noTicketItem(key) ? '' : ' or link'}`)}">▾</button></span>`;
  }

  // copyMenu is Copy Ticket's ▾: the ticket, its key, and for a Jira ticket the link to its issue.
  function copyMenu(key, anchor) {
    const url = jiraURL(key);
    const items = [{ html: mi('', 'Copy Ticket', 'Markdown'), title: 'Its fields, description and comments, with rich text that keeps the link', action: () => { copyTicket(key); } },
      { html: mi('', 'Copy Key', key), action: () => { copyTicket(key, 'key'); } }];
    if (url) items.push({ html: mi('', 'Copy Link'), title: url, action: () => { copyTicket(key, 'link'); } });
    markMenu('~copy ' + key, anchor, items);
  }

  // copyItems are a card's Copy Ticket, and Copy Link for a Jira ticket, beside Open in Jira.
  function copyItems(key) {
    const url = jiraURL(key), items = [{ html: mi('', 'Copy Ticket', 'Markdown'), title: noTicketItem(key) ? 'Its key, title and brief' : 'Its fields, description and comments, with rich text that keeps the link', action: () => { copyTicket(key); } }];
    if (url) items.push({ html: mi('', 'Copy Link'), title: url, action: () => { copyTicket(key, 'link'); } });
    return items;
  }

  // copyTicket copies a ticket (how 'ticket') as Markdown with its rich text (ticketCopyOf), its key,
  // or the link to its issue, whose rich text is the key linked. The ticket first waits, COPY_WAIT at
  // most, for its Jira issue, or a no-ticket item's brief, that the page has yet to read: still within
  // the click's user activation, which the clipboard over plain http needs.
  async function copyTicket(key, how = 'ticket') {
    if (how === 'key') return clip(key, `the key ${key}`);
    if (how === 'link') { const url = jiraURL(key); return url ? clip(url, `the link to ${key}`, dashutil.keyLinkHTML(key, url)) : null; }
    const nt = noTicketItem(key);
    await settled(nt ? docCache : issueCache, nt ? fetchDocs : fetchIssue, key);
    const c = ticketCopyOf(key);
    return clip(c.markdown, c.what, richText(c.markdown), `Cannot copy ${key} to the clipboard here`);
  }

  // settled waits, COPY_WAIT at most, for key's entry of a cache to be read, fetching it when the page
  // has none: one read, or whose fetch failed, is ready at once.
  function settled(cache, load, key) {
    const c = cache.get(key);
    if (c && !c.pending && (c.value || c.error)) return Promise.resolve();
    return Promise.race([load(key).catch(() => null), new Promise(r => { setTimeout(r, COPY_WAIT); })]);
  }

  // ticketCopyOf is dashutil.ticketCopy of key with what the page has of it: the Jira issue its
  // details fetched, else what the board knows (its ticket, a to-do issue, an epic or its child, an
  // issue a search found), and a no-ticket item's brief.
  function ticketCopyOf(key) {
    const nt = noTicketItem(key), t = ticket(key), i = jiraIssue(key) || jiraHit(key), e = epicOfKey(key), c = nt ? {} : issueCache.get(key) || {};
    const brief = nt ? dashutil.briefOf((docCache.get(key) || {}).value, key) : null;
    const known = {
      summary: (t && t.title) || (i && i.summary) || (e && e.summary) || summaryOf(key) || (brief ? dashutil.briefTitle(brief.markdown) : ''),
      type: (t && t.type) || (i && i.type) || (e ? 'Epic' : ''), status: (t && t.jira && t.jira.status) || (i && i.status) || (e && e.status) || '',
      priority: i && i.priority, assignee: i ? i.assignee : undefined, parent: (t && t.parent) || (i && i.parent) || null,
    };
    const issue = c.value || null, p = (issue && issue.parent) || known.parent;
    const epic = !!p && (epicKey(p.key) || [t && t.parent, i && i.parent].some(x => x && x.key === p.key && dashutil.issueKind(x.type) === 'epic'));
    return dashutil.ticketCopy({ key, url: jiraURL(key), issue, known, brief: brief ? brief.markdown : '', epic, missing: nt || issue ? '' : c.error ? 'error' : 'loading' });
  }

  // richText is Markdown as the rich text a copy puts beside it: rendered and sanitized as the details
  // render it, without the renderer's own attributes, in an inert template, so no image loads.
  function richText(md) {
    const tpl = document.createElement('template');
    tpl.content.append(sanitizeMarkdownHTML(renderMarkdownDoc(md)));
    for (const n of tpl.content.querySelectorAll('*')) for (const a of [...n.attributes]) if (a.name === 'class' || a.name.startsWith('data-')) n.removeAttribute(a.name);
    return tpl.innerHTML;
  }

  // clip puts text on the clipboard the way the editor's menus do (CB.actions.copyText: over plain
  // http too), with its rich text, html, when given; failed is what a copy that fails says.
  function clip(text, what, html = '', failed = '') {
    if (CB.actions && typeof CB.actions.copyText === 'function') return CB.actions.copyText(text, what, null, { html, failed });
    if (!navigator.clipboard) { toast(failed || text, 8000); return Promise.resolve(false); }
    return navigator.clipboard.writeText(text).then(() => { toast('Copied ' + what); return true; }, () => { toast(failed || text, 8000); return false; });
  }

  // drawerActs are a details view's buttons: in a dock beside a review space Run Reviewer first, then
  // Start Session… for an issue the board does not track, else what its ticket offers (the ticket
  // tool's writes only while there is one), Open Workspace but in a dock beside that workspace, and
  // Assign to me once its Jira issue (issue) says it is not yours.
  function drawerActs(v, t, issue = null) {
    const key = v.key, b = [], assign = issue && issue.mine === false ? assignButton(key, issue.assignee || '') : '';
    const review = reviewSpaceBeside(v);
    if (review) b.push(button('run-reviewer', 'Run Reviewer', { path: review }, `Claude reviews the PRs in a terminal at the space's root (${P.opLabel('reviewPrs')})`));
    if (!t) b.push(button('start', 'Start Session…', { key }, startTip(key), 'tbtn primary'), assign);
    else {
      if (dashutil.canReview(t)) b.push(button('review', 'Review', { path: t.space.path }, REVIEW_TIP));
      const toolOn = P.feature('ticketTool');
      if (toolOn && t.status === 'awaiting-review') b.push(button('submit', 'Commit & Open Draft PRs…', { key }, 'Approve the work: its own Claude session commits it and opens draft PRs', 'tbtn primary'));
      if (hasSpace(t) && !besideSpace(v, t)) b.push(button('dd-open', 'Open Workspace', { key }, tilde(t.space && t.space.path)));
      if (toolOn && dashutil.isFinished(t.status)) b.push(button('clean', 'Clean Up…', { key }, `Remove the workspace, worktrees and merged branches (${tool()} clean)`));
      b.push(assign, `<button class="tbtn" data-act="more" data-id="t:${h(key)}" data-menu title="${toolOn ? 'Move to, sessions and more' : 'Sessions and more'}">More ▾</button>`);
    }
    return `<div class="dd-acts">${b.join('')}</div>`;
  }

  // reviewSpaceBeside is the review space a dock shows beside (the Ticket tab of one, whose key it
  // shows), whose reviewer Run Reviewer starts; '' for none.
  function reviewSpaceBeside(v) {
    const ws = v.docked && CB.ws && CB.ws.active(), mark = ws && typeof CB.ws.askSpace === 'function' ? CB.ws.askSpace(ws.path) : null;
    return mark && mark.kind === 'review' && CB.askSpace && typeof CB.askSpace.runReviewer === 'function' ? ws.path : '';
  }

  // besideSpace reports whether a dock shows beside the workspace of its ticket (t), which Open
  // Workspace would only show again.
  const besideSpace = (v, t) => { const ws = v.docked && CB.ws && CB.ws.active(); return !!ws && !!t.space && (ws.stack ? ws.stack.parent : ws.path) === t.space.path; };

  function drawerTabs(v, issue, docs) {
    const key = v.key, n = { plans: dashutil.plansOf(docs, key).length, comments: issue ? list(issue.comments).length : 0, children: dashutil.epicChildren(data, key).length };
    return viewTabs(v).map(([id, name]) => `<button class="dd-tab" role="tab" data-act="dd-tab" data-tab="${id}" aria-selected="${id === v.tab}" tabindex="${id === v.tab ? 0 : -1}">${name}` +
      (id === 'handoff' && docs && docs.handoff ? '<span class="dd-dot" title="There is a hand-off"></span>' : n[id] ? `<span class="dd-n">${n[id]}</span>` : '') + '</button>').join('');
  }

  function drawerTab(v, tab, focus) {
    if (!viewTabs(v).some(([id]) => id === tab)) return;
    v.tab = tab;
    store.set(v.tabKey, tab);
    paintDrawer(v);
    if (focus) $(`.dd-tab[data-tab="${tab}"]`, v.box).focus({ preventScroll: true });
  }

  const mdSlot = (kind, n = 0) => `<div class="md-body dd-md" data-md="${kind}" data-n="${n}"></div>`;
  // docFile names a doc's file, where it is (its space's docs folder or the docs dir) as its tooltip,
  // when it last changed, and whether only its start is shown; a doc that takes comments (role: plan,
  // brief, qa, handoff) has the place of its comments' count and link (docComments).
  const docFile = (d, role = '') => `<span class="dd-file"><span${d.path ? ` title="${h(tilde(d.path))}"` : ''}>${h(d.name)}</span>${d.modified ? ' · ' + time(d.modified, 'ago', 'Modified') : ''}${d.truncated ? ' · <span class="dd-warn">only its start</span>' : ''}`
    + `${role ? `<span class="dd-cm" data-doc="${h(d.name)}" data-role="${h(role)}"></span>` : ''}</span>`;

  // docComments fills each doc's file line with its open comments while the review of the ticket's
  // space is loaded (CB.reviews.state), and, in a dock beside the ticket's workspace, a link to the
  // view that takes them: the Plan tab for a plan or the brief, the Report for a QA report or the
  // hand-off. The dock shows no comments itself: the Plan tab and the Report do.
  function docComments(v, body) {
    const t = ticket(v.key), space = t && t.space && t.space.exists ? t.space.path : '', st = space && CB.reviews ? CB.reviews.state(space) : null;
    const beside = !!t && besideSpace(v, t) && !!CB.reviews && CB.reviews.available();
    for (const el of body.querySelectorAll('.dd-cm[data-doc]')) {
      const n = st ? list(st.comments).filter(c => c && c.kind === 'doc' && c.doc && c.doc.key === v.key && c.doc.name === el.dataset.doc && (c.status === 'draft' || c.status === 'submitted')).length : 0;
      const plan = el.dataset.role === 'plan' || el.dataset.role === 'brief';
      const link = beside ? `<button class="dd-link" data-act="dd-comment" data-doc="${h(el.dataset.doc)}" data-view="${plan ? 'plan' : 'report'}">Comment in the ${plan ? 'Plan tab (Alt+3)' : 'Report (Alt+4)'}</button>` : '';
      const html = (n ? ` · ${n.toLocaleString()} comment${n === 1 ? '' : 's'}` : '') + (link ? ` · ${link}` : '');
      if (el._html !== html) { el._html = html; el.innerHTML = html; }
    }
  }

  // fetchState is what the drawer shows for something still loading or that failed to; '' once it is there.
  function fetchState(c, what) {
    if (c.value) return '';
    if (c.error) return `<div class="dd-err">Cannot load ${what}: ${h(firstText(c.error))} <button class="tbtn" data-act="dd-reload">Try Again</button></div>`;
    return `<div class="dd-loading"><span class="spin"></span>Loading ${what}…</div>`;
  }

  function drawerBody(key, tab, t, ic, dc) {
    const issue = ic.value, docs = dc.value;
    if (tab === 'brief') return briefBody(key, t, dc);
    if (tab === 'children') return childrenBody(key);
    if (tab === 'handoff') {
      return fetchState(dc, 'the docs') || (docs.handoff ? `<div class="dd-docfile">${docFile(docs.handoff, 'handoff')}</div>${mdSlot('handoff')}`
        : `<div class="dd-empty">No hand-off yet. The ticket session writes <code>${h(P.get().spaceDocsFolder)}/${h(key)}-review.md</code> once its work is reviewed, verified and ready for you.</div>`) +
        qaHTML(docs) + feedbackHTML(docs);
    }
    if (tab === 'plans') {
      const plans = dashutil.plansOf(docs, key);
      return fetchState(dc, 'the docs') || (plans.length ? plans.map((p, n) => `<details class="dd-doc"${n ? '' : ' open'}><summary>${h(dashutil.docLabel(p.name, key))}${docFile(p, 'plan')}</summary>${mdSlot('plan', n)}</details>`).join('')
        : `<div class="dd-empty">No plans for ${h(key)} in ${h(P.get().spaceDocsFolder)}.</div>`);
    }
    if (tab === 'comments') {
      const comments = issue ? list(issue.comments) : [];
      return fetchState(ic, 'the Jira issue') || (comments.length ? comments.map((c, n) => `<div class="dd-comment"><div class="dd-chead"><b>${h(c.author || 'Someone')}</b>${time(c.created, 'ago', 'Commented')}</div>${mdSlot('comment', n)}</div>`).join('')
        : '<div class="dd-empty">No comments.</div>');
    }
    const jira = fetchState(ic, 'the Jira issue');
    return (t ? '<section class="dd-sec dd-local"></section>' : '') + (jira ? `<section class="dd-sec">${jira}</section>` : fieldsHTML(issue) + linksHTML(issue) +
      `<section class="dd-sec"><h3>Description</h3>${String(issue.description || '').trim() ? mdSlot('description') : '<div class="dd-empty">No description.</div>'}</section>`);
  }

  // qaHTML lists, under the hand-off, the reports of the ticket's QA runs, the latest first, each
  // folded as a feedback round is.
  function qaHTML(docs) {
    const runs = dashutil.qaOf(docs);
    if (!runs.length) return '';
    return '<section class="dd-feedback"><h3>QA reports</h3>' + runs.map((d, n) =>
      `<details class="dd-doc"><summary>${h(dashutil.qaLabel(d))}${docFile(d, 'qa')}</summary>${mdSlot('qa', n)}</details>`).join('') + '</section>';
  }

  // feedbackHTML lists, under the hand-off, the review rounds sent back for changes and the approvals
  // that wrote a file, the latest first, each folded as a plan is.
  function feedbackHTML(docs) {
    const rounds = dashutil.feedbackOf(docs);
    if (!rounds.length) return '';
    return '<section class="dd-feedback"><h3>Review feedback</h3>' + rounds.map((d, n) =>
      `<details class="dd-doc"><summary>${h(dashutil.feedbackLabel(d))}${docFile(d)}</summary>${mdSlot('feedback', n)}</details>`).join('') + '</section>';
  }

  // childrenBody is an epic's Children tab: how many of its children are done, then its open
  // children with their assignee, and the lane of those on the board, Start for the others and Show
  // for them; last its tickets on the board that are no open child.
  function childrenBody(key) {
    const e = epicOfKey(key), p = dashutil.epicProgress(e), kids = dashutil.epicChildren(data, key);
    const head = p ? `<div class="dd-progress"><span class="ep-bar"><span style="width:${p.pct}%"></span></span><span>${h(p.tip)}</span>` +
      `<span class="dd-file">fetched ${time(e.fetched, 'ago', 'Fetched')}</span>${e.error ? `<span class="dd-warn" title="${h(e.error)}">· cannot update: ${h(firstText(e.error))}</span>` : ''}</div>`
      : `<div class="dd-empty">${e ? 'Its children were not fetched: the board fetches those of 12 epics, the ones at work first.' : `The board fetches the children of the epics of its tickets and to-do issues, which ${h(key)} is not one of.`}</div>`;
    if (!kids.length) return `<section class="dd-sec">${head}${p ? '<div class="dd-empty">No open children.</div>' : ''}</section>`;
    return `<section class="dd-sec">${head}<ul class="dd-children">${kids.map(childRow).join('')}</ul></section>`;
  }

  // childRow is a child of an epic in its drawer, which shows its own details.
  function childRow(c) {
    const who = dashutil.assigneeChip(c), t = c.ticket;
    const act = t ? button('show', 'Show', { key: c.key }, 'Show its card on the board') : button('start', 'Start…', { key: c.key }, startTip(c.key));
    return `<li>${typeIcon(c.type, 'dd-ic')}<button class="dd-link" data-act="details" data-key="${h(c.key)}">${h(c.key)}</button><span class="dd-sum" title="${h(c.summary)}">${h(c.summary)}</span>` +
      `${jiraChip(c.status, c.category)}${who ? `<span class="dd-who${who.none ? ' none' : ''}" title="${h(who.tip)}">${h(who.text)}</span>` : ''}${t ? ledgerChip(t) : ''}${act}</li>`;
  }

  // briefBody is a no-ticket item's Brief tab: what the board knows of it here, as in Details, then
  // its brief, which stands in for the Jira issue.
  function briefBody(key, t, dc) {
    const brief = dashutil.briefOf(dc.value, key);
    const body = fetchState(dc, 'the brief') || (brief ? `<div class="dd-docfile">${docFile(brief, 'brief')}</div>${mdSlot('brief')}`
      : `<div class="dd-empty">No brief. <code>${h(briefPath(key))}</code> stands in for a Jira issue; the ticket session stops and asks for it while it is missing.</div>`);
    return (t ? '<section class="dd-sec dd-local"></section>' : '') + `<section class="dd-sec dd-brief"><h3>Brief</h3>${body}</section>`;
  }

  function fieldsHTML(x) {
    const row = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : '');
    const p = x.parent && x.parent.key ? x.parent : null;
    return '<section class="dd-sec"><h3>Jira</h3><dl class="dd-grid">' +
      row('Type', x.type ? `${typeIcon(x.type, 'dd-ic')}${h(x.type)}` : '') +
      row('Priority', x.priority ? `${prioIcon(x.priority)}${h(x.priority)}` : '') +
      row('Status', jiraChip(x.status, x.category)) +
      row('Assignee', h(x.assignee || 'Unassigned')) +
      row('Reporter', h(x.reporter || '')) +
      row('Labels', list(x.labels).map(l => `<span class="dash-chip">${h(l)}</span>`).join(' ')) +
      row('Parent', p ? `<button class="dd-link" data-act="details" data-key="${h(p.key)}">${h(p.key)}</button> <span class="dd-sum">${h(p.summary || '')}</span> ${jiraChip(p.status, '')}` : '') +
      row('Created', x.created ? h(when(x.created)) : '') +
      row('Updated', x.updated ? h(when(x.updated)) : '') + '</dl></section>';
  }

  function linksHTML(x) {
    const links = list(x.links).filter(l => l && l.key);
    if (!links.length) return '';
    return `<section class="dd-sec"><h3>Links</h3><ul class="dd-links">${links.map(l => `<li><span class="dd-rel">${h(dashutil.linkPhrase(l))}</span>` +
      `<button class="dd-link" data-act="details" data-key="${h(l.key)}">${h(l.key)}</button><span class="dd-sum">${h(l.summary || '')}</span>${jiraChip(l.status, '')}</li>`).join('')}</ul></section>`;
  }

  // localHTML is what the board knows of a ticket here: its ledger status and next step, repos and
  // PRs, sessions, the dev env, the ticket check, what Clean Up would remove and why a refresh could not.
  function localHTML(key, t) {
    const row = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : '');
    const repos = list(t.repos).filter(r => r && r.name).map(r => {
      const pr = dashutil.prChips({ repos: [r] })[0];
      return `<div class="dd-repo"><span class="dd-rname">${h(r.name)}</span><span class="dd-branch" title="${h(r.worktree ? tilde(r.worktree) : '')}">${h(r.branch || '–')}</span>${pr ? prChip(pr) : ''}</div>`;
    }).join('');
    const { rows, more } = dashutil.cardSessions(t, 8);
    const sessions = rows.length ? `<div class="bc-sessions dd-sessions">${rows.map(s => sessionRow(s, t)).join('')}${more ? `<div class="bs-more">+${more} more</div>` : ''}</div>` : '';
    const { text, tip } = dashutil.localSummary(dashutil.localOf(t));
    return '<h3>On this machine</h3><dl class="dd-grid">' +
      row('Status', dashutil.untracked(t) ? 'none: no ticket tool keeps a ledger here, only its sessions know of it'
        : `<span class="dash-chip dd-lane" data-lane="${h(dashutil.ticketLane(t))}">${h(P.statusLabel(t.status) || 'no status')}</span>${t.status === 'pr-open' ? ' ' + DRAFT_CHIP : ''}`) +
      row('Next', t.next ? `<span class="dd-pre">${h(t.next)}</span>` : '') +
      row('Notes', t.notes ? `<span class="dd-pre">${h(t.notes)}</span>` : '') +
      row('Jira', t.mismatch ? `<span class="dd-warn">${h(t.mismatch)}</span>` : '') +
      row('Repos', repos && `<div class="dd-repos">${repos}</div>`) +
      row('Sessions', sessions) +
      row(h(envName()), devEnvLine(t)) +
      row('Sandbox', sandboxLine(t)) +
      row('Check', hookLine(t)) +
      row('Local', text ? `<span title="${h(tip)}">${h(text)}</span>` : '') +
      row('Auto-clean', autoCleanLine(t)) + '</dl>';
  }

  // autoCleanLine is the whole note of a merged ticket Done in Jira that the last refresh could not
  // close out.
  function autoCleanLine(t) {
    const n = t.autoClean;
    if (!n || !n.blocked) return '';
    return `<span class="dd-warn">Blocked: ${h(n.blocked)}</span><span class="dd-tried">tried ${time(n.at, 'ago', 'Tried')}; retried on the next refresh</span>`;
  }

  // devEnvLine is what a ticket's drawer says of the dev env: its build running there, or the one it last
  // deployed, its hold on the lock, or its place in the queue for it, or that it is parked there, which
  // shows the Queue view; nothing without a dev env.
  function devEnvLine(t) {
    const d = t.deploy, parts = [], name = h(envName());
    if (!name) return '';
    if (d && d.at) parts.push(`${d.onDevEnv ? `runs on ${name}` : `was on ${name}`}${list(d.apps).length ? ` (${h(d.apps.join(', '))})` : ''}, deployed ${time(d.at, 'ago', 'Deployed')}`);
    const hold = { active: `holds the ${name} lock`, pending: `was handed the ${name} lock, not taken up yet`, expired: `its ${name} lock expired` }[t.devEnvLock];
    if (hold) parts.push(`<span title="${h(lockTip(t))}">${hold}</span>`);
    if (t.devEnvQueue > 0) parts.push(`<button class="dd-link" data-act="queue-show" data-key="${h(t.key)}" title="Show the queue">#${+t.devEnvQueue} in the ${name} queue</button>`);
    else if (t.devEnvParked) {
      parts.push(`<button class="dd-link" data-act="queue-show" data-key="${h(t.key)}" title="${h(dashutil.devEnvMark(t, data && data.devEnv).tip + '\nShow the queue')}">parked in the ${name} queue</button>`);
    }
    return parts.join(' · ');
  }

  // sandboxLine is what a ticket's drawer says of its own sandbox: its id, state and expiry, its builds there,
  // and a link to its console; nothing without one.
  function sandboxLine(t) {
    const m = dashutil.sandboxMark(t), s = t.sandbox;
    if (!m) return '';
    const [head, ...rest] = m.tip.split('\n').filter(l => l !== s.url);
    const link = s.url ? ` · <a class="dd-link" href="${h(s.url)}" target="_blank" rel="noopener noreferrer">console</a>` : '';
    return `<span class="dd-sandbox" data-tone="${h(m.tone)}">${h(head.replace(/^Sandbox /, ''))}</span>${rest.length ? ' · ' + h(rest.join(' · ')) : ''}${link}`;
  }

  function hookLine(t) {
    const hk = t.hook || {};
    if (list(t.flags).includes('hook-blocked')) return `<span class="dd-bad" title="${h(hk.blockedSummary || '')}">blocked: ${h(firstLine(hk.blockedSummary) || 'the ticket check found problems')}</span>`;
    if (hk.paused) return 'paused';
    if (hk.checking) return '<span class="spin"></span>checking';
    return hk.passedAt ? `passed ${time(hk.passedAt, 'ago', 'Passed')}` : '';
  }

  // fillMarkdowns renders the Markdown slots under root, in a details view, that show, those of a
  // closed plan waiting until it opens.
  function fillMarkdowns(v, root) {
    const issue = (issueCache.get(v.key) || {}).value, docs = (docCache.get(v.key) || {}).value;
    for (const node of root.querySelectorAll('[data-md]')) {
      if (node.closest('details:not([open])')) continue;
      const n = +node.dataset.n;
      const src = { description: issue && issue.description, comment: issue && list(issue.comments)[n] && issue.comments[n].body,
        handoff: docs && docs.handoff && docs.handoff.markdown, plan: (dashutil.plansOf(docs, v.key)[n] || {}).markdown,
        feedback: (dashutil.feedbackOf(docs)[n] || {}).markdown, qa: (dashutil.qaOf(docs)[n] || {}).markdown, brief: (dashutil.briefOf(docs, v.key) || {}).markdown }[node.dataset.md];
      mdInto(node, src);
    }
  }

  // mdInto renders Markdown into node with the app's renderer and sanitizer. Raw HTML in it keeps none
  // of the app's classes, so it cannot pose as a dialog or a toast; code blocks are highlighted after
  // they are dropped. Web links open in a new tab; other links, those whose address the sanitizer
  // removed, and relative images point nowhere here, so they stay text. The fragment is fixed up
  // while inert, before an image in it could load.
  function mdInto(node, src) {
    const md = String(src || '');
    if (node._md === md) return;
    node._md = md;
    const frag = dropForeignClasses(sanitizeMarkdownHTML(renderMarkdownDoc(md)));
    if (typeof highlightFence === 'function') for (const pre of frag.querySelectorAll('pre[data-lang]')) pre.innerHTML = highlightFence(pre.textContent, pre.dataset.lang);
    for (const a of frag.querySelectorAll('a')) {
      const href = a.getAttribute('href') || '';
      if (/^(https?:|mailto:)/i.test(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      else if (!href.startsWith('#')) { a.removeAttribute('href'); a.title = href || 'Not a link'; a.classList.add('dd-nolink'); }
    }
    for (const img of frag.querySelectorAll('img')) {
      if (/^https?:/i.test(img.getAttribute('src') || '')) { img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; }
      else img.replaceWith(img.alt || '');
    }
    node.replaceChildren(frag);
    if (typeof renderMermaid === 'function') renderMermaid(node);
    if (typeof colorFences === 'function') colorFences(node);
  }

  // drawerClick scrolls to a heading for a link within a document instead of changing the URL,
  // which names the open file.
  function drawerClick(v, e) {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a || !v.box.contains(a)) return;
    e.preventDefault();
    const id = decodeURIComponent(a.getAttribute('href').slice(1)).toLowerCase();
    const body = $('.dd-body', v.box);
    const to = [...body.querySelectorAll('[data-anchor]')].find(x => x.dataset.anchor === id);
    if (to) body.scrollTop += to.getBoundingClientRect().top - body.getBoundingClientRect().top - 8;
  }

  // dockClick takes a click in a dock, out of the board's reach: a link within a document, else its
  // act, as the board runs it (ACTIONS); those that show something on the Dashboard bring it up.
  function dockClick(v, e) {
    drawerClick(v, e);
    const b = !e.defaultPrevented && e.target.closest && e.target.closest('[data-act]');
    if (b && v.box.contains(b) && ACTIONS[b.dataset.act]) ACTIONS[b.dataset.act](b.dataset, b);
  }

  // drawerKey moves between a details view's tabs with ← and →; Esc closes the drawer, while a dock
  // leaves it to its host.
  function drawerKey(v, e) {
    if (e.key === 'Escape' && !v.docked) {
      if (menuShown()) return; // the board's own handler closes the menu first
      e.preventDefault();
      e.stopPropagation();
      closeDrawer();
      return;
    }
    if (e.target.classList && e.target.classList.contains('dd-tab') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const ids = viewTabs(v).map(([id]) => id), at = ids.indexOf(v.tab) + (e.key === 'ArrowRight' ? 1 : -1);
      drawerTab(v, ids[(at + ids.length) % ids.length], true);
    }
  }

  // withDashboard runs fn, which shows something on the Dashboard, the drawer of another issue, a
  // session's panel, a card or a ticket's row on the Queue, bringing the Dashboard up first when a
  // dock beside a workspace asked for it: its tab shows, as a click on it shows it
  // (CB.ws.showDashboard).
  function withDashboard(fn) {
    if (!isShown()) {
      if (CB.ws && typeof CB.ws.showDashboard === 'function') CB.ws.showDashboard();
      else show();
    }
    fn();
  }

  // mountDetails docks a ticket's details (key) in host, an element elsewhere on the page (the right
  // panel's Ticket tab), as the drawer shows them over the board: its header and tabs, with what
  // they offer, filling host, with no grip, close button, card lit, PRs (viewPRs) or Plans
  // (viewTabs), which the panel's PRs and Plan tabs show. Its keys are host's, Esc among them; its
  // tab is its own (DOCK_TAB); it shares the drawer's caches and follows the polls, which run while
  // the Dashboard is hidden too, until unmountDetails. Mounted again with the same key, it shows as
  // it was left.
  function mountDetails(host, key) {
    if (!host || !key) return;
    let v = docks.get(host);
    if (!v || !host.contains(v.box)) {
      const box = detailsEl('div', 'dd dd-pane', () => (docks.get(host) === v && v.live ? v : null));
      box.setAttribute('role', 'region');
      box.addEventListener('scroll', () => { if (ours()) hideMenu(); }, true); // the menu would float away from its button
      v = { box, key: '', tab: '', tabKey: DOCK_TAB, docked: true, live: false };
      docks.set(host, v);
      host.replaceChildren(box);
    }
    if (v.key !== key) Object.assign(v, { key, tab: openingTab(key, DOCK_TAB, true) });
    v.live = true;
    v.box.setAttribute('aria-label', `${key} details`);
    loadDrawer(v, false);
  }

  // unmountDetails stops the details docked in host following the polls, as host hides.
  function unmountDetails(host) {
    const v = docks.get(host);
    if (v) v.live = false;
  }

  // grip resizes a slide-out, the drawer or the session panel, by its left edge; the width is
  // remembered, and a double-click resets it.
  function grip(handle, box) {
    handle.addEventListener('mousedown', e => {
      e.preventDefault();
      const x0 = e.clientX, w0 = box.offsetWidth, max = $('.board', el).clientWidth - 40;
      const mv = ev => { box.style.width = Math.max(360, Math.min(max, w0 + x0 - ev.clientX)) + 'px'; };
      const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); document.body.style.cursor = ''; store.set('board.drawerW', box.offsetWidth); };
      addEventListener('mousemove', mv);
      addEventListener('mouseup', up);
      document.body.style.cursor = 'col-resize';
    });
    handle.addEventListener('dblclick', () => { box.style.width = ''; store.set('board.drawerW', 0); });
  }

  // ---- pull requests: their state on GitHub, in the details drawer and the session panel

  const PR_FRESH = 60000;    // a PR's state fetched this recently shows without a fetch
  const prCache = new Map(); // url → {at, value, error, pending}: GET /api/prs

  // fetchPRs loads the state of pull requests from GitHub through GET /api/prs, which keeps it for two
  // minutes: those not fetched within PR_FRESH, or with force all of them, which the server then
  // fetches again too. A failed fetch keeps the state fetched before. The drawer and panel repaint.
  function fetchPRs(urls, force) {
    const want = list(urls).filter(u => { const c = prCache.get(u); return !(c && c.pending) && (force || !c || Date.now() - c.at >= PR_FRESH); });
    for (let i = 0; i < want.length; i += dashutil.MAX_PRS) {
      const part = want.slice(i, i + dashutil.MAX_PRS);
      const params = part.map(u => ['url', u]);
      if (force) params.push(['fresh', '1']);
      const pending = api('prs', params).then(rows => {
        const got = new Map(list(rows).filter(r => r && r.url).map(r => [r.url, r]));
        for (const u of part) settlePR(u, got.get(u), 'GitHub said nothing of it');
      }, e => { for (const u of part) settlePR(u, null, e.message); }).then(paintPRs);
      for (const u of part) prCache.set(u, { ...(prCache.get(u) || {}), pending });
    }
    if (want.length) paintPRs(); // the spinners
  }

  // settlePR keeps what a fetch found of a PR: its row, or why there is none, beside the row fetched
  // before.
  function settlePR(url, row, why) {
    const old = prCache.get(url) || {}, ok = !!row && !row.error;
    prCache.set(url, { at: Date.now(), value: ok ? row : old.value, error: ok ? '' : (row && row.error) || why });
  }

  function paintPRs() {
    for (const v of views()) paintDrawer(v);
    if (sp) paintSessionPanel();
  }

  // askSpace is the page's PR workspaces (CB.askSpace), null while it has none to open.
  const askSpace = () => (CB.askSpace && typeof CB.askSpace.openPR === 'function' ? CB.askSpace : null);

  // openPRSpace opens a workspace on a pull request through the page's PR workspaces, saying why when
  // it cannot.
  function openPRSpace(url) {
    const spaces = askSpace();
    if (!spaces) { toast('PR workspaces are not available here'); return; }
    Promise.resolve().then(() => spaces.openPR(url)).catch(e => toast(`Cannot open a workspace on ${url}: ${(e && e.message) || e}`, 6000));
  }

  // prSection lists pull requests under a title, with a button fetching them all again; '' for none.
  // scope says whose they are, the drawer's or the session panel's.
  function prSection(urls, title, scope) {
    if (!urls.length) return '';
    const busy = urls.some(u => (prCache.get(u) || {}).pending);
    return `<div class="pr-head"><h3>${h(title)}</h3><span class="dd-n">${urls.length}</span><span class="spacer"></span>` +
      `<button class="icon-btn" data-act="pr-refresh-all" data-scope="${h(scope)}" title="Fetch the state of these pull requests from GitHub again"${busy ? ' disabled' : ''}>${ICON_REFRESH}</button></div>` +
      `<div class="pr-rows">${urls.map(prRowHTML).join('')}</div>`;
  }

  // prRowHTML is a pull request's row: its repo and number linking to GitHub, its state and title,
  // Open PR workspace where the page has PR workspaces and GitHub is on, then its review, comments,
  // unresolved threads, checks, size and last update. It says when the state is loading or could not be fetched.
  function prRowHTML(url) {
    const c = prCache.get(url) || {}, pr = c.value, ref = dashutil.prRef(url);
    const link = `<a class="pr-link" href="${h(url)}" target="_blank" rel="noopener" title="${h(url)}">${h(ref.repo)} #${h(ref.number)}</a>`;
    const buttons = (askSpace() && P.feature('github') ? `<button class="tbtn pr-space" data-act="pr-space" data-url="${h(url)}" title="Open a workspace on this pull request">Open PR workspace</button>` : '') +
      `<button class="icon-btn pr-again" data-act="pr-refresh" data-url="${h(url)}" title="Fetch its state from GitHub again"${c.pending ? ' disabled' : ''}>` +
      `${c.pending ? '<span class="spin"></span>' : ICON_REFRESH}</button>`;
    if (!pr) {
      const note = c.error ? `<span class="pr-err" title="${h(c.error)}">Cannot load its state: ${h(firstText(c.error))}</span>` : c.pending ? 'Loading…' : '';
      return `<div class="pr-row"><div class="pr-top">${link}<span class="pr-title pr-note">${note}</span>${buttons}</div></div>`;
    }
    const st = dashutil.prState(pr), rv = dashutil.reviewSummary(pr), comments = dashutil.commentSummary(pr), threads = dashutil.threadSummary(pr);
    const meta = [
      rv.text && `<span data-tone="${rv.tone}">${h(rv.text)}</span>`,
      comments && `<span>${h(comments)}</span>`,
      threads && `<span data-tone="warn">${h(threads)}</span>`,
      `<span class="pr-ci"><span class="ci-dot" data-ci="${h(pr.checks || 'none')}"></span>${h(dashutil.checksText(pr.checks || 'none'))}</span>`,
      dashutil.diffStat(pr) && `<span class="pr-diff" title="Lines added and deleted"><span class="pr-add">+${h(pr.additions)}</span> <span class="pr-del">−${h(pr.deletions)}</span></span>`,
      pr.updatedAt && `<span>updated ${time(pr.updatedAt, 'ago', 'Updated on GitHub')}</span>`,
      c.error && `<span class="pr-err" title="${h(c.error)}">refresh failed</span>`,
    ].filter(Boolean);
    return `<div class="pr-row"><div class="pr-top">${link}${st.label ? `<span class="pr-st" data-st="${h(st.key)}">${h(st.label)}</span>` : ''}` +
      `<span class="pr-title" title="${h(pr.title || '')}">${h(pr.title || '')}</span>${buttons}</div><div class="pr-meta">${meta.join('')}</div></div>`;
  }

  // ---- the session panel: where a session runs, its latest turns and the PRs it mentions

  const SP_POLL = 3000; // ms between the open panel's reads of its conversation
  const SP_LIMIT = 40;  // messages it shows
  let sp = null;        // the panel while it shows: {id, snap, opener, conv, error, loading, fresh}
  let spBox = null;     // its element, kept while hidden
  let spTimer = 0;

  const inPanel = node => !!(sp && spBox && node && spBox.contains(node));
  // spPRs are the PRs the panel's session mentions, the latest first, then those Claude linked.
  const spPRs = () => (sp ? dashutil.mentionedPRs(sp.conv && sp.conv.prs, sp.snap && sp.snap.transcript && sp.snap.transcript.prs) : []);

  function panelEl() {
    if (spBox && spBox.isConnected) return spBox;
    skeleton();
    spBox = document.createElement('aside');
    spBox.className = 'dd sd hidden';
    spBox.tabIndex = -1;
    spBox.setAttribute('role', 'dialog');
    spBox.innerHTML = '<div class="dd-grip" title="Drag to resize; double-click resets"></div><div class="dd-head"></div><div class="dd-prs hidden"></div>' +
      '<div class="dd-body"><section class="dd-sec sd-conv"><h3>Conversation</h3><div class="sd-more"></div><div class="sd-msgs"></div><div class="sd-state"></div></section></div>';
    $('.board', el).appendChild(spBox);
    const w = +store.get('board.drawerW', 0);
    if (w) spBox.style.width = w + 'px';
    spBox.addEventListener('keydown', panelKey);
    spBox.addEventListener('click', panelClick);
    grip($('.dd-grip', spBox), spBox);
    return spBox;
  }

  // openSession shows a session's panel over the board, in the place of the details drawer: its
  // state, where it runs with Show in, its ticket, the PRs it mentions and its latest turns, read
  // again every SP_POLL while it shows.
  function openSession(id, opener) {
    const s = session(id);
    if (!s) return;
    if (ours()) hideMenu();
    const from = opener || document.activeElement;
    if (dr) closeDrawer();
    const box = panelEl(), same = sp && sp.id === id;
    if (!same) {
      clearTimeout(spTimer);
      sp = { id, snap: s, opener: from, conv: null, error: '', loading: false, fresh: false };
      $('.sd-msgs', box).replaceChildren();
    }
    box.classList.remove('hidden');
    box.setAttribute('aria-label', `${panelTitle(s)}: session`);
    paintSessionPanel();
    $('.dd-body', box).scrollTop = $('.dd-body', box).scrollHeight;
    markOpen();
    box.focus({ preventScroll: true });
    fetchPRs(spPRs());
    if (!same) pollTranscript();
  }

  function closeSession() {
    if (!sp) return;
    const { id, opener } = sp, had = inPanel(document.activeElement) || document.activeElement === spBox;
    sp = null;
    clearTimeout(spTimer);
    spBox.classList.add('hidden');
    markOpen();
    if (!had) return;
    const card = secsEl && secsEl.querySelector(`.bcard[data-id="s:${CSS.escape(id)}"]`);
    const back = returnTo(opener);
    ((back && back.isConnected && el.contains(back) && back) || card || el).focus({ preventScroll: true });
  }

  // reloadSession reads the conversation whole again and fetches its PRs again.
  function reloadSession() {
    if (!sp) return;
    sp.fresh = true;
    fetchPRs(spPRs(), true);
    pollTranscript();
  }

  // pollTranscript reads the panel's conversation (GET /api/sessions/transcript), then again every
  // SP_POLL while the board shows on a visible page; while the transcript stays as it was read, the
  // server only says so.
  async function pollTranscript() {
    clearTimeout(spTimer);
    const mine = sp;
    if (!mine) return;
    const s = mine.snap;
    if (dashutil.hasConversation(s) && !el.classList.contains('hidden') && !document.hidden) {
      mine.loading = !mine.conv;
      const params = dashutil.transcriptParams(s.id, mine.conv, SP_LIMIT, mine.fresh);
      mine.fresh = false;
      try {
        const c = await api('sessions/transcript', params);
        if (sp !== mine) return;
        if (!c.unchanged) { mine.conv = c; fetchPRs(spPRs()); }
        mine.error = '';
      } catch (e) {
        if (sp !== mine) return;
        mine.error = e.message;
      }
      mine.loading = false;
      paintSessionPanel();
    }
    if (sp === mine) spTimer = setTimeout(pollTranscript, SP_POLL);
  }

  // refreshSession follows a poll: the panel's state, where it runs and its actions, unless text is
  // selected in it.
  function refreshSession() {
    if (!sp || el.classList.contains('hidden')) return;
    const s = getSelection();
    if (s && !s.isCollapsed && inPanel(s.anchorNode)) return;
    paintSessionPanel();
  }

  // paintSessionPanel draws the panel from the board's data and the conversation read, keeping the
  // messages drawn already, the conversation scrolled to its end while it was there, and the
  // keyboard on the control that replaced the focused one.
  function paintSessionPanel() {
    if (!sp || !spBox) return;
    const s = sp.snap = session(sp.id) || sp.snap;
    const a = document.activeElement, had = a === spBox || inPanel(a);
    const sel = had && a !== spBox ? ['act', 'url', 'key', 'name', 'scope'].filter(k => a.dataset && a.dataset[k]).map(k => `[data-${k}="${CSS.escape(a.dataset[k])}"]`).join('') : '';
    patch($('.dd-head', spBox), panelHead(s));
    const body = $('.dd-body', spBox), urls = spPRs(), prs = $('.dd-prs', spBox);
    prs.classList.toggle('hidden', !urls.length);
    patch(prs, prSection(urls, 'Pull requests mentioned', 'session'));
    const atEnd = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
    paintConversation(body, s);
    if (atEnd) body.scrollTop = body.scrollHeight;
    updateTimes();
    if (had && !(a.isConnected && spBox.contains(a))) ((sel && spBox.querySelector(sel)) || spBox).focus({ preventScroll: true });
  }

  const panelTitle = s => (s.transcript && s.transcript.title) || paneTitle(s) || s.name || (s.tmux && s.tmux.session) || sid(s).slice(0, 8);

  // panelHead is the panel's header: the session's state and title, where it runs, its ticket, and
  // what can be done with it.
  function panelHead(s) {
    const st = dashutil.displayState(s), title = panelTitle(s), exited = st === 'exited';
    const meta = [s.name && s.name !== title && h(s.name), s.agent && s.agent !== 'claude' && h(s.agent === 'shell' ? shellName() : s.agent),
      (s.since || s.lastActive) && `${exited ? 'Ended' : 'Since'} ${time(s.since || s.lastActive, 'ago', exited ? 'Ended' : 'In this state since')}`,
      s.version && `claude ${h(s.version)}`].filter(Boolean);
    return `<div class="dd-row"><span class="cb-dot" data-state="${h(st)}"></span><span class="bs-state" data-state="${h(st)}">${h(dashutil.stateLabel(st))}</span>` +
      `<span class="sd-detail">${h(detailOf(s, st))}</span>${sp.loading ? '<span class="spin" title="Loading"></span>' : ''}<span class="spacer"></span>` +
      `<button class="icon-btn" data-act="sp-reload" title="Read the conversation and fetch its pull requests again">${ICON_REFRESH}</button>` +
      `<button class="icon-btn dd-close" data-act="sp-close" title="Close (Esc)">${ICON_X}</button></div>` +
      `<h2 class="dd-title">${h(title)}</h2>` + (meta.length ? `<div class="dd-meta">${meta.map(p => `<span>${p}</span>`).join('')}</div>` : '') +
      `<div class="sd-where">${whereHTML(s)}</div>${ticketLine(s)}${panelNotes(s)}<div class="dd-acts">${panelActs(s).join('')}</div>`;
  }

  // cdHere is the /cd that moves the panel's session into its ticket's workspace when only the
  // session itself can run it: it runs outside Workbench's terminals. '' otherwise.
  function cdHere(s) {
    const t = ticket(s.ticket);
    return dashutil.moveOffer(s, t) && dashutil.moveKind(s) === 'outside' ? dashutil.cdCommand(t.space.path) : '';
  }

  // panelNotes say why a claude running in another app has no Attach, and for one of a ticket that
  // works outside the ticket's workspace what to run in it to move it there, with Copy and Show in.
  function panelNotes(s) {
    const out = [], host = s.host || {}, cmd = cdHere(s);
    if (dashutil.rowAction(s) === 'details') {
      out.push(`<div class="sd-why">It runs in ${host.app ? `<b>${h(host.app)}</b>` : 'another terminal'}: resuming it in a terminal here would put two claudes on one conversation.` +
        `${dashutil.focusLabel(host) ? ` ${h(dashutil.focusLabel(host))} brings it up.` : ''}</div>`);
    }
    if (cmd) {
      const show = dashutil.focusLabel(host);
      out.push(`<div class="sd-cd"><div>Run <code>${h(cmd)}</code> in that session to move it into ${h(s.ticket)}'s workspace; nothing can be typed into it from here.</div>` +
        `<div class="sd-cd-btns">${button('sp-copy-cd', 'Copy', {}, cmd)}${show ? button('sp-focus', show, {}, `Bring ${host.app} to the front`) : ''}</div></div>`);
    }
    return out.join('');
  }

  // whereHTML says where a session runs: in a terminal of Workbench's, or the app of another
  // terminal with its tty, and in which directory.
  function whereHTML(s) {
    const tm = s.tmux || {}, cwd = cwdOf(s), host = s.host || {};
    let where;
    if (tm.session) where = `${tm.dead ? 'Ran' : 'Runs'} in Workbench's terminal <b>${h(tm.session)}</b>`;
    else if (s.state === 'exited') where = 'Ran outside Workbench\'s terminals';
    else if (host.app) where = `Runs in <b>${h(host.app)}</b>${host.tty ? ` · ${h(host.tty)}` : ''}`;
    else where = 'Runs outside Workbench\'s terminals';
    return where + (cwd ? ` · <span class="sd-dir" title="${h(cwd)}">${h(tilde(cwd))}</span>` : '');
  }

  // ticketLine names the session's ticket, which opens its details.
  function ticketLine(s) {
    if (!s.ticket) return '';
    const t = ticket(s.ticket), title = (t && (t.title || (t.jira && t.jira.summary))) || summaryOf(s.ticket);
    return `<div class="sd-ticket"><span class="sd-label">Ticket</span><button class="dd-link" data-act="sp-ticket" data-key="${h(s.ticket)}" title="Show the details of ${h(s.ticket)}">${h(s.ticket)}</button>` +
      `${title ? `<span class="dd-sum">${h(title)}</span>` : ''}${ledgerChip(t)}</div>`;
  }

  // panelActs are the panel's buttons: Show Terminal or Resume for a terminal of Workbench's, which
  // open its workspace and show it there; Show in <app> for a session running in another app (Copy
  // Attach Command in another tmux server); Resume Here for one that ended outside them; moving it
  // into its ticket's workspace and Create Workspace for one of no ticket; then Copy Resume Command
  // and Open Workspace.
  function panelActs(s) {
    const tm = s.tmux || {}, b = [], live = s.state !== 'exited', cwd = cwdOf(s), host = s.host || {}, t = ticket(s.ticket);
    if (tm.session && !tm.dead) b.push(button('attach', 'Show Terminal', { name: tm.session }, dashutil.attachTip(s, t), 'tbtn primary'));
    else if (tm.session && dashutil.paneAction(s) === 'resume') b.push(button('resume', 'Resume', { name: tm.session }, dashutil.resumeTip(s, t), 'tbtn primary'));
    const show = !tm.session && live && !cdHere(s) ? dashutil.focusLabel(host) : '';
    if (show) b.push(button('sp-focus', show, {}, host.focus === 'exact' ? `Bring ${host.app} to the front, on this session's tab` : `Bring ${host.app} to the front`, 'tbtn primary'));
    if (!tm.session && live && host.attach) b.push(button('sp-attach-cmd', 'Copy Attach Command', {}, host.attach));
    if (dashutil.resumableOutside(s) && cwd) b.push(button('sp-resume', 'Resume Here', {}, dashutil.resumeTip(s, t), 'tbtn primary'));
    if (dashutil.moveOffer(s, t) && dashutil.moveKind(s) !== 'outside') b.push(button('sp-move', `Move into ${t.key}'s workspace`, {}, moveTip(s, t)));
    if (dashutil.createOffer(s)) b.push(button('sp-create', 'Create Workspace…', {}, CREATE_TIP));
    const cmd = dashutil.resumeCommandOf(s, cwd);
    if (cmd) b.push(button('sp-copy', 'Copy Resume Command', {}, live ? `${cmd}\nExit the session first: two claudes on one conversation write over each other` : cmd));
    if (s.workspace) b.push(button('sp-workspace', 'Open Workspace', {}, tilde(s.workspace)));
    return b;
  }

  // paintConversation draws the latest turns, keeping the messages already drawn and their Markdown.
  function paintConversation(body, s) {
    const c = sp.conv, msgs = c ? list(c.messages) : [], keys = dashutil.messageKeys(msgs);
    const box = $('.sd-msgs', body), byKey = new Map(keys.map((k, i) => [k, msgs[i]]));
    patchList(box, msgs.map((m, i) => ({ id: keys[i], html: messageHTML(m, keys[i]) })));
    for (const node of box.querySelectorAll('[data-sm]')) { const m = byKey.get(node.dataset.sm); if (m) mdInto(node, m.text); }
    patch($('.sd-more', body), c && c.more ? `<div class="sd-note">The last ${msgs.length} messages</div>` : '');
    patch($('.sd-state', body), conversationState(s, c));
  }

  // messageHTML is a message: a prompt, a reply with the tools it called, or a note in between. The
  // texts are Markdown, rendered into their slot (data-sm) as the drawer's documents are.
  function messageHTML(m, key) {
    const k = h(key);
    if (m.role === 'note') return `<div class="sd-msg note" data-id="${k}"><span>${h(m.text)}</span>${time(m.at, 'ago', '')}</div>`;
    const user = m.role === 'user', tools = list(m.tools);
    return `<div class="sd-msg ${user ? 'user' : 'assistant'}" data-id="${k}"><div class="sd-who"><b>${user ? 'You' : 'Claude'}</b>${time(m.at, 'ago', user ? 'Sent' : 'Written')}</div>` +
      (m.text ? `<div class="md-body dd-md sd-md" data-sm="${k}"></div>` : '') +
      (m.truncated ? '<div class="sd-cut">Cut here; the transcript has the rest</div>' : '') +
      (tools.length || m.toolsMore ? `<div class="sd-tools">${m.toolsMore ? `<div class="sd-tool more">${h(m.toolsMore)} earlier tool calls</div>` : ''}${tools.map(toolHTML).join('')}</div>` : '') + '</div>';
  }

  const toolHTML = t => `<div class="sd-tool" title="${h(t.name + (t.detail ? '\n' + t.detail : ''))}"><b>${h(dashutil.toolName(t.name))}</b><span>${h(tilde(t.detail || ''))}</span></div>`;

  // conversationState says why there are no messages to show, or that the latest read failed.
  function conversationState(s, c) {
    if (!dashutil.hasConversation(s)) return '<div class="dd-empty">No conversation: this session runs no claude.</div>';
    if (!c && sp.error) return `<div class="dd-err">Cannot read the conversation: ${h(firstText(sp.error))} <button class="tbtn" data-act="sp-reload">Try Again</button></div>`;
    if (!c) return '<div class="dd-loading"><span class="spin"></span>Reading the conversation…</div>';
    if (!list(c.messages).length) return '<div class="dd-empty">No messages yet.</div>';
    return sp.error ? `<div class="sd-note dd-warn">Cannot read what came since: ${h(firstText(sp.error))}</div>` : '';
  }

  // focusSession brings the app the panel's session runs in to the front, on the session's own tab
  // where the server can tell (POST /api/sessions/focus).
  async function focusSession() {
    const s = sp && sp.snap;
    if (!s) return;
    const r = await post('sessions/focus', s.pid ? { pid: s.pid, id: s.id } : { id: s.id }).catch(failed);
    const j = r.json || {};
    if (r.status === 409 && j.error === 'terminal' && j.name) { attach(j.name); return; }
    if (!r.ok) { toast('Cannot show it: ' + said(r), 6000); return; }
    if (j.dryRun) toast('Dry run: ' + list(j.argv).join(' '), 8000);
    else if (j.focus === 'none' && j.attach) copy(j.attach, 'It runs in another tmux server: attach to it from any terminal');
    else if (j.focus === 'none') toast(`Cannot tell how to show it in ${j.app || 'its app'}`, 6000);
    else if (j.found === false) toast(`${j.app} is in front, but has no tab of this session any more`, 6000);
  }

  // copyResume copies the command continuing the panel's conversation from another terminal. A
  // session still running has to be quit first, or two claudes write the one conversation.
  function copyResume() {
    const s = sp && sp.snap, cmd = s && dashutil.resumeCommandOf(s, cwdOf(s));
    if (!cmd) return;
    const where = (s.host && s.host.app) || (s.tmux && s.tmux.session) || 'its terminal';
    copy(cmd, s.state !== 'exited' ? `It still runs: exit it in ${where} first, or both claudes write the conversation` : '');
  }

  function panelKey(e) {
    if (e.key !== 'Escape' || menuShown()) return;
    e.preventDefault();
    e.stopPropagation();
    closeSession();
  }

  // panelClick keeps a link within a reply from changing the URL, which names the open file.
  function panelClick(e) {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (a && spBox.contains(a)) e.preventDefault();
  }

  Object.assign(ACTIONS, {
    sdetails: (d, b) => withDashboard(() => openSession(d.sid, b.closest('.bcard') || (inDrawer(b) ? dr.opener : b))),
    'sp-close': () => closeSession(),
    'sp-reload': () => reloadSession(),
    'sp-focus': () => focusSession(),
    'sp-copy': () => copyResume(),
    'sp-attach-cmd': () => { const s = sp && sp.snap; if (s && s.host && s.host.attach) copy(s.host.attach); },
    'sp-resume': () => { const s = sp && sp.snap; if (s) resumeClaude(s, s.ticket); },
    'sp-move': () => { const s = sp && sp.snap, t = s && ticket(s.ticket); if (s && t) moveSession(s, t); },
    'sp-copy-cd': () => { const s = sp && sp.snap, cmd = s && cdHere(s); if (cmd) copy(cmd, `Run it in ${(s.host && s.host.app) || 'that session'}`); },
    'sp-create': () => { if (sp) createDialog(sp.id); },
    'sp-workspace': () => { const s = sp && sp.snap; if (s && s.workspace) openPath(s.workspace); },
    'sp-ticket': d => openDrawer(d.key, sp && sp.opener),
    'pr-refresh': d => fetchPRs([d.url], true),
    'pr-refresh-all': (d, b) => fetchPRs(d.scope === 'session' ? spPRs() : viewPRs(viewOf(b)), true),
    'pr-space': d => openPRSpace(d.url),
  });

  Object.assign(ACTIONS, {
    details: (d, b) => withDashboard(() => openDrawer(d.key, b.closest('.bcard') || b)),
    start: d => startDialog(d.key),
    submit: d => submitDialog(d.key),
    review: d => startReview(d.path),
    'run-reviewer': d => CB.askSpace.runReviewer(d.path),
    walkthrough: d => openWalkthrough(d.path),
    'dd-close': () => closeDrawer(),
    'dd-reload': (d, b) => { const v = viewOf(b); if (v) loadDrawer(v, true); },
    'dd-tab': (d, b) => { const v = viewOf(b); if (v) drawerTab(v, d.tab); },
    'dd-open': d => { const t = ticket(d.key); if (t) openTicket(t); },
    'dd-copy': d => copyTicket(d.key),
    'dd-copy-menu': (d, b) => copyMenu(d.key, b),
    'dd-comment': d => { if (d.view === 'plan' && CB.plan) CB.plan.show(d.doc); else if (d.view === 'report' && CB.artifacts && CB.artifacts.report) CB.artifacts.report(d.doc); },
  });

  // The review changed: the docs' file lines count their comments again
  CB.on('reviews', () => { for (const v of views()) { const body = $('.dd-body', v.box); if (body) docComments(v, body); } });
  // The Agent tab wrote to Jira (agent.js): the details of the issues it changed are fetched again where
  // they show, and the board polls, the to-do lane listing an issue it created once Jira was read again
  CB.on('jira-changed', d => { for (const key of list(d && d.keys)) forgetIssue(key); poll(); });
  // The Agent tab (agent.js) or the PRs tab's Ready for review (prs.js) changed a pull request on
  // GitHub, the server forgetting what it read of it, or Ready for review got no answer and may have:
  // what was fetched here goes too, fetched again where a details view or the session panel shows it,
  // and the board polls
  CB.on('github-changed', d => {
    const url = d && d.url;
    if (url) prCache.delete(url);
    if (url && [...views().flatMap(viewPRs), ...spPRs()].includes(url)) fetchPRs([url]);
    poll();
  });

  // Space shows or hides a card's details, as Quick Look does, a session's in the session panel; Esc
  // on the board closes them, and else clears the Board's search and filter.
  el.addEventListener('keydown', e => {
    if (e.key === 'Escape' && dr && !menuShown() && !inDrawer(e.target)) { e.preventDefault(); closeDrawer(); return; }
    if (e.key === 'Escape' && sp && !menuShown() && !inPanel(e.target)) { e.preventDefault(); closeSession(); return; }
    if (e.key === 'Escape' && view === BOARD && !reviewing() && narrowed() && !e.defaultPrevented && !menuShown() && !typing(e.target)) { e.preventDefault(); showEvery(); return; }
    const c = e.target.classList && e.target.classList.contains('bcard') ? e.target : null;
    if (!c || e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey || !/^[jts]:/.test(c.dataset.id)) return;
    e.preventDefault();
    const key = c.dataset.id.slice(2);
    if (c.dataset.id.startsWith('s:')) { if (sp && sp.id === key) closeSession(); else openSession(key, c); return; }
    if (dr && dr.key === key) closeDrawer(); else openDrawer(key, c);
  });

  // The board says when it shows or hides, whoever toggles it (cb:dash {visible}): the layout keeps
  // the status bar away from it.
  let dashShown = null;
  new MutationObserver(() => {
    const visible = !el.classList.contains('hidden');
    if (visible === dashShown) return;
    dashShown = visible;
    CB.emit('dash', { visible });
    if (visible) { refreshDrawer(); refreshSession(); }
  }).observe(el, { attributes: true, attributeFilter: ['class'] });

  // ---- the Agent tab's proposals (agent.js), applied as the board's own flows apply them, each
  // answering {ok, text}

  // startSession starts a ticket's session without a dialog, as its Start Session would with these
  // options, and shows it beside the board: a to-do issue through POST /api/jira/start, readied in Jira
  // first while it is in its To Do category (the start dialog's default) unless transition is false,
  // which leaves Jira as it is, so that a step in Jira that fails starts nothing and says why in a toast
  // too; a no-ticket item through POST /api/sessions/local, any other ticket through POST
  // /api/sessions/ticket. A ticket on the board then moves to lane, when one is given, and a filter that
  // would hide its card goes. A session that died opens the New Ticket Session dialog filled in with
  // these options, whose Replace starts it again with them. A no-ticket item's review effort and plan
  // options are its brief's unless review, plan or planner name them, auto and the session too.
  async function startSession(key, { model = '', effort = '', review = '', plan = '', planner = '', plannerEffort = '', extra = '', lane = '', transition } = {}) {
    const k = dashutil.parseTicketKey(key);
    if (!k) return { ok: false, text: `${key} is not a ticket key` };
    const t = ticket(k), issue = !t && todoIssue(k);
    let res;
    try {
      if (dashutil.isNoTicketKey(k)) {
        res = await startLocal({ key: k, start: true, ...Object.fromEntries(Object.entries({ model, effort, review, plan, planner, plannerEffort }).filter(([, v]) => v)) });
      } else if (issue) {
        keepTitles(k, issue.summary || '');
        res = await startFromJira(k, { model, effort, review, plan, planner, plannerEffort, extra, transition: transition !== false && issue.category === 'new' });
      } else res = await startTicket(k, model, effort, extra, false, { review, plan, planner, plannerEffort });
    } catch (e) {
      if (e.jira) toast(`Cannot start ${k}: ${e.message}`, 8000);
      return { ok: false, text: `Cannot start ${k}: ${e.message}` };
    }
    const name = res.name || '';
    if (res.dead) {
      newTicketSession(k, { mode: 'jira', model, effort, review, plan, planner, plannerEffort, extra });
      return { ok: false, text: `${name || k + "'s session"} exited; Replace Session in the dialog starts it again` };
    }
    if (issue) started(k, res);
    else {
      reveal('t:' + k);
      if (CB.ws && res.workspace) CB.ws.open(res.workspace, { activate: false });
      showSession(name, res.workspace);
      toast(res.existing ? `${k} already has a session; showing it` : `Started ${k}`);
      poll();
    }
    const did = dashutil.jiraDone(res.jira);
    let text = res.existing ? `${k} already has a session, ${name}; showing it` : name ? `Started ${k} in ${name}` : `Started ${k}`;
    if (did) text += `; Jira: ${did}`;
    if (lane && t && t.status !== lane) {
      const moved = await moveTo(k, lane);
      text += moved.ok ? `; moved to ${P.statusLabel(lane)}` : `; ${moved.text}`;
    }
    return { ok: true, text };
  }

  // createItem creates a no-ticket item as the No ticket side of New Ticket Session does, starting its
  // session unless start is false; a session that started shows beside the board, as a launch's does.
  async function createItem({ title = '', acs = [], guidance = '', model = '', effort = '', review = '', plan = '', planner = '', plannerEffort = '', start = true } = {}) {
    const fields = { title: String(title).trim(), criteria: dashutil.criteriaLines(list(acs).join('\n')), guidance: String(guidance || '').trimEnd(),
      model: String(model || '').trim(), effort: dashutil.EFFORTS.includes(effort) ? effort : '', review: dashutil.REVIEW_EFFORTS.includes(review) ? review : '',
      plan: String(plan || ''), planner: String(planner || ''), plannerEffort: String(plannerEffort || ''), start: start !== false };
    const bad = dashutil.noTicketProblem(fields);
    if (bad) return { ok: false, text: bad.message };
    try {
      const res = await startLocal(dashutil.localRequest(fields));
      if (res.started) {
        if (CB.ws && res.workspace) CB.ws.open(res.workspace, { activate: false });
        showSession(res.name || '', res.workspace);
        toast(`Started ${res.key}`);
        poll();
      } else localCreated(res, fields.start);
      if (res.error) return { ok: true, text: `Created ${res.key}, but ${firstText(res.error)}` };
      return { ok: true, text: res.started ? `Created ${res.key} and started its session` : `Created ${res.key}; it waits in ${P.laneName(TODO)}` };
    } catch (e) {
      if (!e.created) return { ok: false, text: e.message };
      poll();
      return { ok: true, text: `Created ${e.created}, but: ${e.message}` };
    }
  }

  // attachTicket opens a ticket's workspace and shows its session there, as Attach on its card does:
  // its own session first (dashutil.ownsTicket), else the first of its terminals that runs; with none
  // running, its own session resumed, when its claude exited on a conversation. A filter that would
  // hide its card on the Board goes.
  function attachTicket(key) {
    const t = ticket(dashutil.parseTicketKey(key) || key);
    if (!t) return { ok: false, text: `${key} is not on the board` };
    reveal('t:' + t.key);
    const live = list(t.sessions).filter(s => s && dashutil.paneAction(s) === 'attach');
    const s = live.find(x => dashutil.ownsTicket(x, t.key)) || live[0];
    if (s) {
      attach(s.tmux.session);
      return { ok: true, text: `Opened ${t.key} and its terminal ${s.tmux.session}` };
    }
    const dead = list(t.sessions).find(x => x && dashutil.ownsTicket(x, t.key) && dashutil.paneAction(x) === 'resume');
    if (!dead) return { ok: false, text: `${t.key} has no running session to attach to` };
    resume(dead.tmux.session);
    return { ok: true, text: `Resuming ${dead.tmux.session} in ${t.key}'s terminal` };
  }

  keepTitles();
  CB.on('dashboard', () => { settleStarting(); settleReveals(); settleMarks(); keepTitles(); refreshDrawer(); refreshSession(); planJira(); });
  // helpRow is a row of the help that the profile words, [keys, what they do] read as the help opens.
  const helpRow = row => ({ get 0() { return row()[0]; }, get 1() { return row()[1]; } });
  // the views' keys and names, as the help lists those the profile has (dashutil.dashViews)
  const VIEW_HELP = { [TODAY]: ['T', 'Today'], [BOARD]: ['B', 'Board'], [QUEUE]: ['Q', 'Queue'] };
  CB.help.push(helpRow(() => {
    const views = [...dashutil.dashViews().map(v => VIEW_HELP[v]), ...(P.feature('github') ? [['R', 'Board in Review mode']] : [])];
    return [views.map(v => v[0]).join(' / '), `Dashboard: ${views.map(v => v[1]).join(' / ')}`];
  }), ['A', 'Dashboard: ask a question about how code works'],
    helpRow(() => ['/', `Board: search the tickets${P.feature('jira') ? ', and Jira when no card matches' : ''}${P.feature('github') ? '; in Review mode the pull requests' : ''}`]),
    ['Esc', 'Board: clear the search and the filter']);

  window.CB.dash = {
    show, hide, newTicketSession, refresh: poll, data: () => data,
    details: key => openDrawer(dashutil.parseTicketKey(key)), start: key => startDialog(key || ''), visible: () => !el.classList.contains('hidden'),
    // the views: the one shown, 'today', 'board' or 'queue'; a switch, {filter, key}; the hosts of
    // Today for today.js and of the Queue for queue.js (null before the frame exists); a badge,
    // Today's tab's or the Review mode's
    view: () => view, setView, todayHost: () => (todayEl && el.contains(todayEl) ? todayEl : null), queueHost: () => (queueEl && el.contains(queueEl) ? queueEl : null), badge,
    // the Board's mode, 'implementation' or 'review', and a switch to one, which shows the Board; the
    // host of the review board for reviewboard.js (null before the frame exists)
    boardMode: mode, setBoardMode, reviewBoardHost: () => (rbEl && el.contains(rbEl) ? rbEl : null),
    // for the Agent tab's proposals: each answers {ok, text}; clean opens the Clean Up dialog
    startSession, createItem, move: moveTo, refreshNow: startRefresh, attach: attachTicket, clean: key => cleanDialog(key),
    // Clean Up from a ticket's workspace: the ticket a workspace's Clean Up is for ('' for none), and
    // the dialog opened as from there, which shows the Board once the clean went through
    cleanable, cleanWorkspace,
    // a ticket's details docked elsewhere, the right panel's Ticket tab: mountDetails(host, key)
    // shows them and follows the polls, unmountDetails(host) stops that as host hides
    mountDetails, unmountDetails,
    // for the ⌘K palette: a card's menu (t:KEY, j:KEY or s:ID) and a ticket's Move to lanes as their
    // items, those that write at once naming what (write), the items of an issue a search of Jira
    // found, Clean up's dialog, what Refresh does, a session's terminal shown as its card's Attach
    // shows it, and the header's chips: a state's or a stage's pressed or let go, every card shown
    // again, and those pressed now with the search
    cardMenu: id => cardItems(id), moveMenu, issueMenu, cleanup: () => cleanupDialog(), refreshTip, attachSession: name => attach(name),
    filter: toggleFilter, stage: toggleStage, showAll: () => showEvery(), filters: () => ({ states: [...filters], stage, query }),
  };
})();
