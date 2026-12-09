'use strict';
// reviewboard.js: the Board's Review mode, in the board's host (#dashReviewBoard,
// CB.dash.reviewBoardHost()): the pull requests you review in lanes, To review, Reviewing, Re-review,
// Waiting on author, Approved and Merged (the last 14 days), a card per ticket (a PR of no ticket its
// own), as reviewboardutil.boardOf sorts them. It reads the open pull requests of GET /api/prs/reviews
// as it shows, again every minute while it does (sooner while the server refetches), and once as the
// Dashboard first shows for the Review mode's count of what asks your review (CB.dash.badge); and the
// review and PR spaces of GET /api/askspaces, as it shows and with every read of the list, 30 s apart
// at most. Over the lanes the bar: the search box (/, a key, words of a summary or title, repo#n or an
// author), the team chips (yours by default, All, every team seen, which bring that team's PRs onto
// the board), CI, Drafts, Card (a ticket's PRs, or a parent ticket's with its sub-tasks'), Rows (none,
// a row of lanes per epic, or per team, each folding), what the filters show and Show N removed, then
// when the list was fetched and Refresh (?fresh=1); under it the notes (the last fetch's failure, teams unknown, more PRs than
// fetched). A card shows its key and summary, team, authors, the age of its oldest PR, and a row per
// PR (repo#n to GitHub, its size, CI, where your review stands, draft; a merged one when it merged);
// Each PR's row says who else reviewed it (approved, asked for changes, commented: reviewsutil.reviewersOf)
// and, merged or closed, so. Beside the list the board asks GET /api/prs/reviews/extra after its cards'
// keys and its spaces' links the list has not (reviewboardutil.extraAsk), as they change and two minutes
// apart, for the merged PRs of its tickets, which ride on their cards, and the PRs a space holds that
// merged or closed, which stay on the board in Merged (reviewboardutil.extraOf).
// Open review workspace makes its ticket's review space (POST /api/askspaces {kind: "review", key,
// urls}; a lone PR its PR space, {kind: "pr", url}) and shows it as Ask's start does
// (CB.askSpace.follow), Open shows the space that holds it, Run reviewer starts the reviewer in a
// review space (CB.askSpace.runReviewer); its menu (⋯, the context menu, Shift+F10) opens each PR on
// GitHub, copies the links, Keep on review board keeps a card a team chip brings, Remove from review
// board untracks it or dismisses it until it changes, and Restore to review board brings a removed one
// back. The filters, the lanes' and rows' folds, the dismissals and the kept PRs live in the store
// (reviews.prefs, reviewboard.folds, reviewboard.rowFolds, reviews.dismissed, reviews.tracked, reviews.pasted).
// A message announcing PRs (as pr_announce copies one, or any text linking them) pasted on the board fills Add
// PRs…, whose Add starts a card of its PRs per ticket it announces, kept there (reviewboardutil.pastesOf,
// addPaste), and Add & Start Review that and its review: Open Review Workspace (askspace.js) filled with
// its key and PRs, or, for several tickets, each one's review space and reviewer started in turn.
// With the profile's slack (the feature slack), Add Slack PRs… takes a Slack message's link (a link
// pasted on the board fills it): the server reads the message through Claude (POST /api/reviews/slack)
// and its text goes the pasted message's way into a card that keeps the link, which the card shows
// and its menu opens; the message then gets the looking reaction (POST /api/reviews/slack/react), a
// toast saying so when it does not. A
// card dragged onto a lane, or sent there by its menu's Move to, does what the lane means
// (reviewboardutil.dropRule): Reviewing starts its review, Merged refuses, the others keep it there by
// hand until a PR of it changes (reviewboard.placed). Its cards wear the Board's
// classes (.lane, .bcard); their ids (rb:…) are none the Board acts on, and their keys stay here.
// Clean up in the bar counts the review and PR spaces whose PRs you all approved (nothing pushed nor
// asked again since) or that merged or closed (reviewboardutil.cleanupCandidates); its dialog previews
// each (POST /api/askspaces/cleanup, dryRun), then cleans up the checked ones: their idle terminals
// killed, worktrees and folder removed, what else they left ended, nothing forced.
// CB.reviewBoard is the API: refresh(), focusFilter() (/ on the board), marks(), addPRs() (Add PRs…),
// addFromSlack() (Add Slack PRs…), cleanup() (Clean up).

(() => {
  const u = reviewboardutil, ru = reviewsutil;
  const ROUTE = 'prs/reviews';
  const PREFS = 'reviews.prefs', FOLDS = 'reviewboard.folds', ROW_FOLDS = 'reviewboard.rowFolds', DISMISSED = 'reviews.dismissed', TRACKED = 'reviews.tracked', PASTED = 'reviews.pasted', PLACED = 'reviewboard.placed';
  const POLL = 60000;         // ms between reads of the server's cached list while the board shows
  const POLL_STALE = 15000;   // ms before reading again while the server refetches in the background
  const POLL_FETCHING = 4000; // ms before reading again while the server fetches a list it has none of yet
  const FIRST_READ = 3000;    // ms after the Dashboard first shows that the list is read, for the Review mode's count
  const SPACES_EVERY = 30000; // ms between reads of GET /api/askspaces, but for one asked for at once
  const EXTRA_EVERY = 120000; // ms between reads of GET /api/prs/reviews/extra for the same keys and links
  const svg = (body, size = 12) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/>', 14),
    fold: svg('<path d="M9.5 4L5.5 8l4 4M13 4v8"/>'),
    more: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.5" cy="8" r="1.2" fill="currentColor"/></svg>',
    space: svg('<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6 3v10"/>'),
    run: svg('<path d="M5 3.5v9l7-4.5z"/>'),
    // a PR's other reviews: approved, changes asked, commented
    approved: svg('<path d="M3.5 8.5l3 3 6-7" stroke-width="1.8"/>', 10),
    changes: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke-width="1.8"/>', 10),
    commented: svg('<path d="M2.5 3h11v7.5H8l-3 2.5v-2.5H2.5z"/>', 10),
    search: svg('<circle cx="7" cy="7" r="4.4"/><path d="M10.3 10.3l3.2 3.2"/>', 13),
    x: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
    chevron: svg('<path d="M4 6l4 4 4-4"/>'),
    plus: svg('<path d="M8 3v10M3 8h10"/>', 14),
    slack: svg('<path d="M6.2 2.5l-1.4 11M11.2 2.5l-1.4 11M2.5 5.8h11M2 10.2h11"/>', 14),
    broom: svg('<path d="M13.2 2.3L8.9 7.6"/><path d="M5.6 6.6l4.6 3.3-1.6 3.8c-2 .2-4.4-1.1-6.1-3.2z"/><path d="M5 12.2l1.4-1.6M7.2 13.4l.9-1.9"/>', 14),
  };
  const h = v => esc(String(v ?? ''));
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;

  const st = {
    host: null, page: null, parts: null,
    answer: null,        // the last answer of GET /api/prs/reviews
    error: '',           // why the last read failed
    loading: false, fresh: false, seq: 0, readAt: 0, timer: 0, firstRead: 0,
    prefs: ru.prefsOf(store.get(PREFS, null)),
    kept: store.get(DISMISSED, {}) || {},
    tracked: u.trackedOf(store.get(TRACKED, {})),
    pasted: u.pastedOf(store.get(PASTED, [])), // the messages pasted onto the board, each a card of its PRs
    placed: u.placedOf(store.get(PLACED, {})),   // the cards moved by hand: card id → {lane, at}
    drag: null,          // the card being dragged: {id, card}
    stale: false,        // a render waits for the drag to end
    showDismissed: false,
    marks: [],           // the ask spaces as GET /api/askspaces listed them last
    marksAt: 0, marksBusy: null,
    folds: store.get(FOLDS, {}) || {},
    rowFolds: store.get(ROW_FOLDS, {}) || {},
    lanes: [],           // the lanes drawn last
    busy: new Map(),     // card id → what of it is on its way: 'open' or 'run'
    extra: { rows: [], ask: '', at: 0, busy: false, error: '' }, // GET /api/prs/reviews/extra's last answer, and what it was asked
    cleaning: null,      // the run of Clean up this page started: {done, total}
  };

  const hostEl = () => (CB.dash && typeof CB.dash.reviewBoardHost === 'function' ? CB.dash.reviewBoardHost() : null);
  const reviewing = () => !!(CB.dash && typeof CB.dash.view === 'function' && CB.dash.view() === 'board' && typeof CB.dash.boardMode === 'function' && CB.dash.boardMode() === u.REVIEW);
  const dashShown = () => !!(CB.dash && CB.dash.visible && CB.dash.visible());
  const github = () => typeof wbprofile !== 'undefined' && wbprofile.feature('github');
  const slackOn = () => github() && wbprofile.feature('slack');
  const shown = () => !!st.host && st.host.isConnected && st.host.contains(st.page) && reviewing() && dashShown();
  const ctx = () => ({ marks: st.marks, tracked: st.tracked, kept: st.kept, prefs: st.prefs, extra: st.extra.rows, pasted: st.pasted, placed: st.placed });

  // request sends a change as JSON: {ok, status, json, text}, json null for a plain message.
  async function request(path, body) {
    try {
      const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }

  // ---- the list

  // load reads the list, the server's cached one unless fresh, which has it fetched from GitHub anew;
  // a newer read supersedes a running one. While the board shows it reads again every minute, sooner
  // while the server says it is refetching, and reads the spaces again unless they are fresh.
  async function load({ fresh = false } = {}) {
    clearTimeout(st.timer);
    const mine = ++st.seq;
    st.loading = true;
    st.fresh = fresh;
    render();
    try {
      const a = await api(ROUTE, fresh ? { fresh: 1 } : {});
      if (mine !== st.seq) return;
      st.answer = a && typeof a === 'object' ? a : { prs: [] };
      if (!Array.isArray(st.answer.merged)) st.answer.merged = [];
      st.error = '';
      if (!st.answer.error) keepDismissed(ru.pruneDismissed(st.kept, [...(st.answer.prs || []), ...st.answer.merged]));
      keepTracked(u.pruneTracked(st.tracked, st.answer));
      keepPlaced(u.prunePlaced(st.placed, st.answer, st.pasted));
    } catch (err) {
      if (mine !== st.seq) return;
      st.error = err.message;
    }
    st.loading = false;
    st.fresh = false;
    st.readAt = Date.now();
    tellBadge();
    render();
    if (shown()) readSpaces();
    schedule();
  }

  // schedule plans the next read while the board shows.
  function schedule() {
    clearTimeout(st.timer);
    if (!shown()) return;
    st.timer = setTimeout(() => { if (shown()) load(); }, ru.fetching(st.answer) ? POLL_FETCHING : st.answer && (st.answer.stale || st.answer.refreshing) ? POLL_STALE : POLL);
  }

  // tellBadge has the Review mode count what asks your review.
  function tellBadge() {
    if (!st.answer || !CB.dash || typeof CB.dash.badge !== 'function') return;
    const n = ru.badgeCount(st.answer, st.kept);
    CB.dash.badge(u.REVIEW, n, n ? `${plural(n, 'pull request')} ${n === 1 ? 'asks' : 'ask'} your review` : '');
  }

  // ---- the store

  function setPrefs(change) {
    st.prefs = ru.prefsOf({ ...st.prefs, ...change });
    store.set(PREFS, st.prefs);
    render();
  }

  function keepDismissed(kept) {
    st.kept = kept;
    store.set(DISMISSED, kept);
  }

  function keepTracked(tracked) {
    st.tracked = tracked;
    store.set(TRACKED, tracked);
  }

  // keep takes what a card's menu changed, the kept PRs and the dismissals, and draws the board and the
  // count with them.
  function keepPlaced(placed) {
    st.placed = placed;
    store.set(PLACED, placed);
  }

  function keepPasted(pasted) {
    st.pasted = pasted;
    store.set(PASTED, pasted);
  }

  function keep({ tracked, kept, pasted } = {}) {
    if (pasted) keepPasted(pasted);
    if (tracked) keepTracked(tracked);
    if (kept) keepDismissed(kept);
    tellBadge();
    render();
  }

  // ---- the spaces

  // readSpaces reads the ask spaces (GET /api/askspaces) when the last read is SPACES_EVERY old, or
  // at once with now, one read at a time; the board draws again once they changed. Without the
  // terminals the route is not there, and no space holds anything.
  function readSpaces(now = false) {
    if (st.marksBusy || (!now && Date.now() - st.marksAt < SPACES_EVERY)) return st.marksBusy;
    st.marksBusy = (async () => {
      try {
        const res = await fetch('/api/askspaces');
        const next = res.ok ? await res.json() : [];
        const marks = Array.isArray(next) ? next : [];
        if (JSON.stringify(marks) !== JSON.stringify(st.marks)) { st.marks = marks; render(); }
      } catch { /* the next read tries again */ }
      st.marksAt = Date.now();
      st.marksBusy = null;
    })();
    return st.marksBusy;
  }

  const markOf = path => st.marks.find(m => m && m.path === path) || null;

  // ---- mounting

  // build makes the page once: the bar (the search box, the team chips, CI, Drafts, Unreviewed, what
  // the filters show, when the list was fetched, Add PRs, Add Slack PRs, Clean up, Refresh), the
  // notes, then the lanes.
  function build() {
    const page = document.createElement('div');
    page.className = 'rb-page';
    const ci = [['all', 'All', 'Every PR, whatever its checks'], ['pass', 'Pass', 'The PRs whose checks pass'], ['fail', 'Fail', 'The PRs whose checks fail']];
    const card = [['ticket', 'Ticket', 'A card per ticket'], ['parent', 'Parent', 'A sub-task\'s PRs on its parent ticket\'s card, each row naming its sub-task']];
    const rows = [['none', 'None', 'The lanes alone'], ['epic', 'Epic', 'A row of lanes per epic, the oldest first, No epic last'], ['team', 'Team', 'A row of lanes per team, yours first, No team last']];
    const seg = (name, label, opts) => `<span class="rb-seg" role="group" aria-label="${h(label)}"><span class="rb-seg-l">${h(label)}</span>` +
      opts.map(([v, text, tip]) => `<button type="button" class="rb-opt" data-rb="${name}" data-v="${v}" title="${h(tip)}" aria-pressed="false">${h(text)}</button>`).join('') + '</span>';
    page.innerHTML = '<div class="rb-bar">' +
      `<label class="bd-search rb-search" title="Search the review board: a key, words of a summary or a PR's title, repo#N or an author (/)">${ICON.search}` +
      '<input class="bd-search-in rb-search-in" role="searchbox" spellcheck="false" autocomplete="off" enterkeyhint="search" placeholder="Search reviews" aria-label="Search the review board">' +
      `<button type="button" class="bd-search-x rb-search-x hidden" data-rb="clear" title="Clear the search (Esc)" aria-label="Clear the search">${ICON.x}</button></label>` +
      '<span class="rb-chips" role="group" aria-label="Teams"></span>' +
      seg('ci', 'CI', ci) +
      '<label class="rb-check" title="Show every draft PR; without it only those asking your review, held by a space or kept"><input type="checkbox" class="rb-drafts"><span>Drafts</span></label>' +
      '<label class="rb-check" title="Only the cards none of whose PRs anyone reviewed yet, you or another reviewer (bots aside)"><input type="checkbox" class="rb-unreviewed"><span>Unreviewed</span></label>' +
      seg('card', 'Card', card) + seg('rows', 'Rows', rows) +
      '<span class="rb-shown"></span><span class="spacer"></span><span class="rb-when"></span>' +
      `<button type="button" class="tbtn rb-addprs" data-rb="add" title="Start a card from a message announcing PRs, as the PR announcement copies one, and start their review; pasting one on the board opens it too">${ICON.plus}<span class="bd-label">Add PRs</span></button>` +
      `<button type="button" class="tbtn rb-addslack hidden" data-rb="add-slack" title="Start a card from a Slack message announcing PRs, by its link: Claude reads it through your Slack tools, and it gets a reaction to say you are looking; pasting a link on the board opens it too">${ICON.slack}<span class="bd-label">Add Slack PRs</span></button>` +
      '<button type="button" class="tbtn bd-cleanup rb-cleanup" data-rb="cleanup" disabled></button>' +
      '<button type="button" class="tbtn rb-refresh" data-rb="refresh" title="Fetch the pull requests from GitHub again, the merged ones you reviewed too, and their tickets\' teams from Jira"></button></div>' +
      '<div class="rb-notes"></div><div class="rb-lanes" role="list" aria-label="Review board" tabindex="-1"></div>';
    st.parts = Object.fromEntries(['bar', 'chips', 'shown', 'notes', 'when', 'cleanup', 'refresh', 'lanes', 'drafts', 'unreviewed', 'addslack'].map(n => [n, page.querySelector('.rb-' + n)]));
    st.parts.search = page.querySelector('.rb-search-in');
    st.parts.searchX = page.querySelector('.rb-search-x');
    st.parts.search.value = st.prefs.ticket;
    st.parts.search.addEventListener('input', () => setPrefs({ ticket: st.parts.search.value }));
    st.parts.drafts.addEventListener('change', () => setPrefs({ drafts: st.parts.drafts.checked }));
    st.parts.unreviewed.addEventListener('change', () => setPrefs({ unreviewed: st.parts.unreviewed.checked }));
    page.addEventListener('click', onClick);
    page.addEventListener('contextmenu', onContextMenu);
    page.addEventListener('keydown', onKey);
    page.addEventListener('dragstart', onDragStart);
    page.addEventListener('dragover', onDragOver);
    page.addEventListener('dragleave', onDragLeave);
    page.addEventListener('drop', onDrop);
    page.addEventListener('dragend', e => { e.stopPropagation(); endDrag(); });
    return page;
  }

  // mount puts the page into the board's host, again when the board made a new one.
  function mount() {
    const el = hostEl();
    if (!el) return false;
    if (!st.page) st.page = build();
    if (el !== st.host) { st.host = el; el.replaceChildren(st.page); } else if (!el.contains(st.page)) el.replaceChildren(st.page);
    return true;
  }

  // sync draws the board as it shows, reading the list when it has none or it is a minute old (else
  // at the next planned read), and the spaces again; hidden, it stops reading.
  function sync() {
    if (!mount() || !shown()) { clearTimeout(st.timer); return; }
    render();
    if (!st.loading && Date.now() - st.readAt > POLL) load();
    else schedule();
    readSpaces();
  }

  // ---- rendering

  function render() {
    if (!st.page || !shown()) return;
    if (st.drag) { st.stale = true; return; } // the lanes stay as they are under a dragged card
    const a = st.answer;
    renderBar();
    renderNotes();
    const box = st.parts.lanes;
    if (!a) {
      st.lanes = [];
      patch(box, st.error ? `<div class="rb-empty">Cannot load the reviews: ${h(st.error)} <button type="button" class="tbtn" data-rb="retry">Try again</button></div>`
        : '<div class="rb-empty"><span class="spin"></span>Fetching the pull requests you review…</div>');
      return;
    }
    if (ru.fetching(a)) { st.lanes = []; patch(box, '<div class="rb-empty"><span class="spin"></span>Fetching the pull requests from GitHub…</div>'); return; }
    st.lanes = u.boardOf(a, { ...ctx(), folds: st.folds, showDismissed: st.showDismissed });
    renderShown(a);
    const spot = focusSpot(box), now = Date.now(), narrow = u.narrowed(st.prefs);
    const cols = st.lanes.map(l => (l.folded ? 'var(--strip-w)' : 'minmax(var(--lane-min), 1fr)')).join(' ');
    const rows = u.rowsOf(st.lanes, { by: st.prefs.rows, answer: a, folds: st.rowFolds });
    box.classList.toggle('rb-swim', !!rows);
    box.style.gridTemplateColumns = rows ? '' : cols;
    if (!rows) patch(box, st.lanes.map(l => laneHTML(l, a, now, narrow)).join(''));
    else patch(box, rows.length ? rows.map(r => rowHTML(r, cols, a, now)).join('')
      : `<div class="rb-empty">${narrow ? 'Nothing matches the filters.' : 'Nothing to review.'}</div>`);
    if (spot) refocus(box, spot);
    readExtra();
  }

  // readExtra asks GET /api/prs/reviews/extra after the keys and links the board has (extraAsk) when
  // they changed or EXTRA_EVERY after the last ask, one ask at a time, and draws the board with its
  // answer: the tickets' merged PRs and the spaces' PRs gone from the list.
  function readExtra() {
    const x = st.extra;
    if (!st.answer || x.busy || !shown()) return;
    const ask = u.extraAsk(st.lanes, st.answer, st.marks, st.pasted), sig = `${ask.keys.join(',')}|${ask.urls.join(',')}`;
    if (sig === x.ask && Date.now() - x.at < EXTRA_EVERY) return;
    if (!ask.keys.length && !ask.urls.length) { Object.assign(x, { ask: sig, at: Date.now(), rows: [] }); return; }
    x.busy = true;
    (async () => {
      try {
        const r = await api('prs/reviews/extra', { keys: ask.keys.join(','), urls: ask.urls.join(',') });
        Object.assign(x, { rows: Array.isArray(r && r.prs) ? r.prs : [], error: (r && r.error) || '' });
        if (!x.error) keepPasted(u.prunePasted(st.pasted, st.answer, x.rows));
      } catch (err) { x.error = err.message; }
      x.busy = false;
      x.ask = sig;
      x.at = Date.now();
      render();
    })();
  }

  // rowHTML is a row of the board by epic or team: its head (a chevron that folds it, its epic's key
  // and summary or its team's name, its cards' count) over the lanes, each with the row's cards and no
  // hint when it has none; folded, its head alone.
  function rowHTML(r, cols, a, now) {
    const words = `${r.name}${r.summary ? `: ${r.summary}` : ''}`;
    return `<section class="rb-row${r.folded ? ' folded' : ''}${r.mine ? ' rb-mine' : ''}${r.id === '' ? ' rb-none' : ''}" data-row="${h(r.id)}" role="listitem" aria-label="${h(`${words}, ${plural(r.count, 'card')}`)}">` +
      `<h3 class="rb-row-head"><button type="button" class="rb-row-fold" data-rb="row-fold" data-row="${h(r.id)}" aria-expanded="${!r.folded}" title="${h(`${r.folded ? 'Show' : 'Fold'} ${words}`)}">` +
      `${ICON.chevron}<span class="rb-row-name">${h(r.name)}</span>${r.summary ? `<span class="rb-row-sum">${h(r.summary)}</span>` : ''}<span class="rb-row-n">${r.count}</span></button></h3>` +
      (r.folded ? '' : `<div class="rb-row-lanes" role="list" style="grid-template-columns: ${cols}">` +
        st.lanes.map(l => laneHTML({ ...l, cards: r.lanes[l.id], count: r.lanes[l.id].length, hint: '' }, a, now, false)).join('') + '</div>') + '</section>';
  }

  // renderBar draws the filters as the store keeps them, the team chips with what each brings, when
  // the list was fetched, Add Slack PRs while the profile has it, Clean up, and Refresh.
  function renderBar() {
    const p = st.prefs, a = st.answer;
    st.parts.addslack.classList.toggle('hidden', !slackOn());
    const noJira = !!a && a.jira === false; // no parents nor epics read
    for (const b of st.parts.bar.querySelectorAll('.rb-opt')) {
      b.setAttribute('aria-pressed', String(p[b.dataset.rb] === b.dataset.v));
      const off = noJira && ((b.dataset.rb === 'card' && b.dataset.v === 'parent') || (b.dataset.rb === 'rows' && b.dataset.v === 'epic'));
      b.dataset.tip = b.dataset.tip || b.title;
      b.disabled = off;
      b.title = off ? `${b.dataset.tip} (needs Jira with its team field, jira_fields.team)` : b.dataset.tip;
    }
    st.parts.drafts.checked = p.drafts;
    st.parts.unreviewed.checked = p.unreviewed;
    if (document.activeElement !== st.parts.search && st.parts.search.value !== p.ticket) st.parts.search.value = p.ticket;
    st.parts.searchX.classList.toggle('hidden', !p.ticket);
    const chip = st.parts.chips.contains(document.activeElement) ? document.activeElement.dataset.team : null;
    patch(st.parts.chips, a && (a.prs || []).length ? chipsHTML(a) : '');
    if (chip != null && !st.parts.chips.contains(document.activeElement)) {
      const n = st.parts.chips.querySelector(`[data-team="${CSS.escape(chip)}"]`);
      if (n) n.focus({ preventScroll: true });
    }
    if (!a || ru.fetching(a)) patch(st.parts.shown, '');
    st.parts.when.textContent = a ? ru.fetchedText(a.fetched) : '';
    st.parts.when.title = a && a.fetched ? new Date(a.fetched).toLocaleString() : '';
    renderCleanup();
    const busy = (st.loading && st.fresh) || !!(a && a.refreshing);
    st.parts.refresh.disabled = busy;
    patch(st.parts.refresh, busy ? '<span class="spin"></span><span class="bd-label">Fetching…</span>' : `${ICON.refresh}<span class="bd-label">Refresh</span>`);
  }

  // chipsHTML are the team chips: All, yours first, the others, No team last, each counting the open
  // PRs it brings onto the board through the other filters; a team of none shows only while pressed.
  function chipsHTML(a) {
    const chips = ru.teamChips(a, st.prefs, u.chipCounts(a, ctx())).filter(c => c.id === ru.ALL || c.count || c.on || c.mine);
    return chips.map(c => `<button type="button" class="bd-chip rb-chip${c.mine ? ' rb-mine' : ''}${c.id === '' ? ' rb-none' : ''}" data-rb="team" data-team="${h(c.id)}" ` +
      `aria-pressed="${c.on}" title="${h(chipTip(c))}"><span class="bd-label">${h(c.name)}</span><span class="rb-n">${c.count}</span></button>`).join('');
  }

  const chipTip = c => (c.id === ru.ALL ? 'Every team\'s open PRs, and those of no team' : c.mine ? `Your team's PRs, and every PR asking your review, that you reviewed, a space holds or you keep${c.on ? '' : ' (pressed by default)'}`
    : c.id === '' ? 'The PRs whose author review_teams leaves out, and whose ticket has no team or that have no ticket' : `${c.name}'s open PRs`);

  // renderShown says, while the search box, CI or Unreviewed narrows the board, how many cards they show of all
  // (✕ clears them), and offers the PRs removed from it back.
  function renderShown(a) {
    const n = u.allCards(st.lanes), narrow = u.narrowed(st.prefs);
    const all = narrow ? u.allCards(u.boardOf(a, { ...ctx(), prefs: { ...st.prefs, ticket: '', ci: 'all', unreviewed: false }, showDismissed: st.showDismissed })) : n;
    const hidden = u.hiddenCount(a, ctx());
    if (!hidden) st.showDismissed = false; // nothing removed: the next removal hides its card at once
    patch(st.parts.shown, (narrow ? `<span class="rb-filter">${n} of ${plural(all, 'card')}<button type="button" class="bd-filter-x" data-rb="show-all" title="Clear the search, CI and Unreviewed (Esc)" aria-label="Show every card">${ICON.x}</button></span>` : '') +
      (hidden ? `<button type="button" class="rb-link" data-rb="dismissed" aria-pressed="${st.showDismissed}">${st.showDismissed ? 'Hide' : 'Show'} ${plural(hidden, 'removed PR')}</button>` : ''));
  }

  // renderNotes draws the notes under the bar: why the last read failed, then the answer's own (the
  // last fetch's failure, teams unknown, more PRs than fetched).
  function renderNotes() {
    const notes = st.error && st.answer ? [{ tone: 'bad', text: `Cannot update the reviews: ${st.error}` }] : [];
    if (st.answer) notes.push(...ru.notesOf(st.answer));
    patch(st.parts.notes, notes.map(n => `<div class="rb-note" data-tone="${n.tone}">${h(n.text)}` +
      (n.link ? ` <a class="rb-link" href="${h(n.link.href)}" target="_blank" rel="noopener">${h(n.link.text)}</a>` : '') + '</div>').join(''));
  }

  // patch sets an element's markup when it changed.
  function patch(el, html) {
    if (el._html === html) return;
    el._html = html;
    el.innerHTML = html;
  }

  // focusSpot records the control that has the keyboard in the lanes, as a selector its successor
  // matches once they are drawn anew: the same control of the same card, else the card.
  function focusSpot(box) {
    const n = document.activeElement;
    if (!n || !box.contains(n)) return null;
    const card = n.closest('.rb-card');
    const own = ['rb', 'lane', 'url', 'row'].filter(k => (k === 'row' ? n.dataset.row != null : !!n.dataset[k])).map(k => `[data-${k}="${CSS.escape(n.dataset[k])}"]`).join('');
    return { card: card ? `.rb-card[data-id="${CSS.escape(card.dataset.id)}"]` : '', own: n === card ? '' : own };
  }

  function refocus(box, spot) {
    if (box.contains(document.activeElement)) return;
    const card = spot.card ? box.querySelector(spot.card) : null;
    const n = (spot.own && (card || box).querySelector(spot.own)) || card;
    if (n) n.focus({ preventScroll: true });
  }

  // laneHTML is a lane: as the Board's, a strip while folded (its mark, name and count, a button
  // that unfolds it), else its head (mark, name, count, Collapse) over its cards or its hint, which
  // says the filters hide them while the search box, CI or Unreviewed narrows the board.
  function laneHTML(l, a, now, narrow) {
    const hint = narrow ? 'Nothing here matches the filters.' : l.hint;
    const body = l.cards.length ? l.cards.map(c => cardHTML(c, a, now)).join('') : hint ? `<div class="lane-empty">${h(hint)}</div>` : '';
    return `<section class="lane rb-lane${l.folded ? ' folded' : ''}" data-lane="${l.id}" role="listitem" aria-label="${h(`${l.name}, ${plural(l.count, 'card')}`)}">` +
      `<button type="button" class="lane-strip" data-rb="unfold" data-lane="${l.id}" title="Show ${h(l.name)}"><span class="ls-pin"><span class="lane-mark"></span>` +
      `<span class="ls-name">${h(l.name)}</span><span class="ls-count">${l.count}</span></span></button>` +
      `<div class="lane-head"><span class="lane-mark"></span><span class="lane-name">${h(l.name)}</span><span class="lane-count">${l.count}</span><span class="spacer"></span>` +
      `<button type="button" class="lane-fold" data-rb="fold" data-lane="${l.id}" title="Collapse ${h(l.name)}" aria-label="Collapse ${h(l.name)}">${ICON.fold}</button></div>` +
      `<div class="lane-body">${l.folded ? '' : body}</div></section>`;
  }

  // cardHTML is a card: its summary (a lone PR's title), its team and authors, a row per PR, then its
  // key (repo#n) with its oldest PR's age, or when it merged, the Slack message its PRs came from, and
  // its actions.
  function cardHTML(c, a, now) {
    const title = c.summary || c.name, busy = st.busy.get(c.id) || '';
    const meta = [c.team && (c.team.name || c.team.id), c.authors.join(', ')].filter(Boolean).join(' · ');
    const closed = c.prs.length && c.prs.every(p => p.closed && !p.merged);
    const when = c.lane === 'merged' ? `<span class="rb-age" title="${h(new Date(c.merged).toLocaleString())}">${h(closed ? `closed ${ru.ageText(c.merged, now)} ago` : u.mergedText(c.merged, now))}</span>`
      : `<span class="rb-age" data-tone="${ru.ageTone(c.created, now)}" title="${h(`Its oldest PR opened ${new Date(c.created).toLocaleString()}`)}">${h(ru.ageText(c.created, now))}</span>`;
    const open = c.space
      ? `<button type="button" class="tbtn sm rb-act" data-rb="open" title="${h(u.spaceTip(c, a, st.prefs.card))}">${ICON.space}<span class="bd-label">Open</span></button>`
      : `<button type="button" class="tbtn sm rb-act" data-rb="open" title="${h(u.spaceTip(c, a, st.prefs.card))}"${busy === 'open' ? ' disabled' : ''}>` +
        `${busy === 'open' ? '<span class="spin"></span><span class="bd-label">Opening…</span>' : `${ICON.space}<span class="bd-label">Open review workspace</span>`}</button>`;
    const run = c.review ? `<button type="button" class="tbtn sm rb-act" data-rb="run" title="${h(`Claude reviews the PRs in a terminal at the space's root (${wbprofile.opLabel('reviewPrs')})`)}"${busy === 'run' ? ' disabled' : ''}>` +
      `${busy === 'run' ? '<span class="spin"></span>' : ICON.run}<span class="bd-label">Run reviewer</span></button>` : '';
    const lane = id => (u.LANES.find(l => l.id === id) || {}).name || id;
    const moved = c.placed ? `<span class="rb-moved" title="${h(`You moved it here; it goes back to ${lane(c.auto)} once a PR of it changes, or with Return to ${lane(c.auto)} in its menu`)}">moved</span>` : '';
    const slack = c.slack ? `<a class="rb-slack" href="${h(c.slack)}" target="_blank" rel="noopener" title="Open the Slack message its PRs came from" aria-label="Open the Slack message">${ICON.slack}<span>Slack</span></a>` : '';
    const drags = c.lane !== 'merged' && !c.gone;
    return `<article class="bcard rb-card${c.gone ? ' rb-gone' : ''}${c.placed ? ' rb-placed' : ''}" data-id="rb:${h(c.id)}" data-lane="${c.lane}" tabindex="0" draggable="${drags}" aria-label="${h(`${c.name}: ${title}${c.gone ? ', removed' : ''}${c.placed ? ', moved here by hand' : ''}`)}">` +
      `<button type="button" class="bc-more" data-rb="menu" title="${h(c.gone ? 'Open on GitHub, copy the links, restore to the review board' : 'Open on GitHub, copy the links, keep on or remove from the review board')}" aria-label="${h(`${c.name}'s menu`)}">${ICON.more}</button>` +
      `<div class="bc-title" title="${h(title)}">${h(title)}</div>${meta ? `<div class="bc-meta" title="${h(meta)}">${h(meta)}</div>` : ''}` +
      `<ul class="rb-prs">${c.prs.map(pr => prHTML(pr, now, c)).join('')}</ul>` +
      `<div class="bc-foot"><span class="bc-id"><span class="bc-key" title="${h(c.key ? `${c.key}: ${c.summary}` : c.name)}">${h(c.name)}</span>${when}${moved}${slack}</span>` +
      `<span class="bc-marks">${run}${open}</span></div></article>`;
  }

  // reviewersHTML are the marks of a PR's other reviews: how many approved, asked for changes and
  // commented, the names in their tooltip; GitHub's decision alone for a row from before the reviews
  // were listed (reviewersOf's standIn); '' for none.
  function reviewersHTML(pr) {
    const r = ru.reviewersOf(pr);
    const mark = (tone, kind, n) => `<span class="rb-rv" data-tone="${tone}">${ICON[kind]}<span>${n}</span></span>`;
    const marks = !r.none ? (r.approved.length ? mark('ok', 'approved', r.approved.length) : '') + (r.changes.length ? mark('warn', 'changes', r.changes.length) : '') +
      (r.commented.length ? mark('', 'commented', r.commented.length) : '')
      : r.standIn === 'APPROVED' ? mark('ok', 'approved', '') : r.standIn === 'CHANGES_REQUESTED' ? mark('warn', 'changes', '') : '';
    return marks ? `<span class="rb-revs" title="${h(r.tip)}" role="img" aria-label="${h(r.tip)}">${marks}</span>` : '';
  }

  // prHTML is a PR's row: repo#n to GitHub, its sub-task on a parent's card, draft, its size, its
  // checks, its other reviews, where your review stands; or, merged or closed, so and when.
  function prHTML(pr, now, c) {
    const ci = ru.ciOf(pr), chip = pr.state === 'merged' ? null : ru.reviewChip(pr, now), ref = `${ru.shortRepo(pr.repo)}#${pr.number}`;
    const sub = pr.key && c.key && pr.key !== c.key ? `<span class="rb-sub" title="${h(`${pr.key}: ${(pr.ticket && pr.ticket.summary) || pr.title}`)}">${h(pr.key)}</span>` : '';
    return `<li class="rb-pr" data-state="${pr.state}"><a class="rb-ref" href="${h(pr.url)}" target="_blank" rel="noopener" data-url="${h(pr.url)}" title="${h(`${pr.repo}#${pr.number}: ${pr.title}`)}">${h(ref)}</a>${sub}` +
      (pr.draft ? '<span class="rb-draftmark">draft</span>' : '') +
      `<span class="rb-size" title="${h(`${pr.files || 0} files, ${pr.additions || 0} lines added, ${pr.deletions || 0} deleted`)}"><span class="rb-add">+${+pr.additions || 0}</span><span class="rb-del">-${+pr.deletions || 0}</span></span>` +
      (pr.state === 'merged' ? goneHTML(pr, now) + reviewersHTML(pr)
        : `<span class="rb-ci" data-tone="${ci.tone}" title="${h(ci.text)}" role="img" aria-label="${h(ci.text)}"></span>` + reviewersHTML(pr) +
          (chip ? `<span class="dash-chip${chip.tone ? ' ' + chip.tone : ''}" title="${h(chip.tip)}">${h(chip.text)}</span>` : '')) + '</li>';
  }

  // goneHTML says a PR merged, or closed without merging, and how long ago; a merged PR of the
  // ticket you did not review, or one a space holds, says that too.
  function goneHTML(pr, now) {
    const closed = !!pr.closed && !pr.merged, t = closed ? pr.closed : pr.merged || pr.updated;
    const why = pr.by === 'ticket' ? ', a PR of the ticket you did not review' : pr.by === 'space' ? ', still held by a review space' : '';
    return `<span class="rb-gonemark" data-kind="${closed ? 'closed' : 'merged'}" title="${h(`${closed ? 'Closed without merging' : 'Merged'} ${new Date(t).toLocaleString()}${why}`)}">${closed ? 'closed' : 'merged'}</span>` +
      `<span class="rb-merged">${h(ru.ageText(t, now))}</span>`;
  }

  // ---- actions

  const cardOf = node => {
    const n = node && node.closest('.rb-card'), id = n ? n.dataset.id.slice(3) : '';
    for (const l of st.lanes) { const c = l.cards.find(x => x.id === id); if (c) return c; }
    return null;
  };

  // foldLane folds a lane to a strip or unfolds it, as the store keeps it.
  function foldLane(id, folded) {
    st.folds = { ...st.folds };
    if (folded) st.folds[id] = true; else delete st.folds[id];
    store.set(FOLDS, st.folds);
    render();
    const n = st.parts.lanes.querySelector(folded ? `.lane-strip[data-lane="${id}"]` : `.lane-fold[data-lane="${id}"]`);
    if (n) n.focus({ preventScroll: true });
  }

  // foldRow folds a row of the board (by epic or team) to its head or unfolds it, as the store keeps it.
  function foldRow(id, folded) {
    const key = `${st.prefs.rows}:${id}`;
    st.rowFolds = { ...st.rowFolds };
    if (folded) st.rowFolds[key] = true; else delete st.rowFolds[key];
    store.set(ROW_FOLDS, st.rowFolds);
    render();
  }

  // clearFilters clears the search box, CI and Unreviewed, showing every card the team chips bring.
  function clearFilters() {
    setPrefs({ ticket: '', ci: 'all', unreviewed: false });
    st.parts.search.value = '';
  }

  const ACTIONS = {
    refresh: () => refresh(),
    add: () => addPRs(),
    'add-slack': () => addFromSlack(),
    cleanup: () => cleanupDialog(),
    retry: () => load(),
    clear: () => { setPrefs({ ticket: '' }); st.parts.search.value = ''; st.parts.search.focus(); },
    'show-all': () => { clearFilters(); st.parts.lanes.focus({ preventScroll: true }); },
    ci: b => setPrefs({ ci: b.dataset.v }),
    card: b => setPrefs({ card: b.dataset.v }),
    rows: b => setPrefs({ rows: b.dataset.v }),
    'row-fold': b => foldRow(b.dataset.row, b.getAttribute('aria-expanded') === 'true'),
    team: b => setPrefs({ teams: ru.toggleTeam(st.prefs, st.answer, b.dataset.team) }),
    dismissed: () => { st.showDismissed = !st.showDismissed; render(); },
    fold: b => foldLane(b.dataset.lane, true),
    unfold: b => foldLane(b.dataset.lane, false),
    open: b => { const c = cardOf(b); if (c) openCard(c); },
    run: b => { const c = cardOf(b); if (c) runReviewer(c); },
    menu: b => { const c = cardOf(b); if (c) cardMenu(c, b); },
  };

  // onClick runs a control's action. A click elsewhere on a card does nothing: the Board's own
  // handler sees its rb: id and leaves it be.
  function onClick(e) {
    const b = e.target.closest('[data-rb]');
    if (!b || !st.page.contains(b) || b.tagName === 'INPUT' || b.disabled) return;
    const act = ACTIONS[b.dataset.rb];
    if (act) { e.preventDefault(); act(b); }
  }

  // onContextMenu opens a card's menu at the pointer, in place of the Board's card menu.
  function onContextMenu(e) {
    const c = cardOf(e.target);
    if (!c || e.target.closest('a')) return;
    e.preventDefault();
    e.stopPropagation();
    cardMenu(c, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 });
  }

  // onKey: Esc in the search box clears it, then leaves it for the lanes; Esc elsewhere on the board
  // clears the search and CI. Enter on a card opens its space (Open, else Open review workspace), the
  // context menu key and Shift+F10 its menu; the Board's handler, which would act on its own cards,
  // never sees them.
  function onKey(e) {
    if (e.key === 'Escape' && !e.defaultPrevented && !(CB.menu && typeof CB.menu.isOpen === 'function' && CB.menu.isOpen())) {
      if (e.target === st.parts.search) {
        e.preventDefault();
        e.stopPropagation();
        if (st.parts.search.value) { st.parts.search.value = ''; setPrefs({ ticket: '' }); } else st.parts.lanes.focus({ preventScroll: true });
        return;
      }
      if (u.narrowed(st.prefs) && !(e.target.closest && e.target.closest('input, textarea, select'))) { e.preventDefault(); e.stopPropagation(); clearFilters(); return; }
    }
    const card = e.target.classList && e.target.classList.contains('rb-card') ? e.target : null;
    if (!card || e.altKey || e.ctrlKey || e.metaKey) return;
    const c = cardOf(card);
    if (!c) return;
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); openCard(c); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); e.stopPropagation(); cardMenu(c, card.querySelector('.bc-more')); }
  }

  // cardMenu is a card's menu: its space's Open or Open review workspace, Start review…, Run reviewer,
  // Move to ▸ each lane it can go to and Return to the lane GitHub puts it in once moved, each PR on
  // GitHub, Copy links, Open Slack Message for a card of a Slack message, then Keep on review board for
  // a card a team chip brings, and Remove from review board, or Restore to review board for one
  // removed.
  function cardMenu(c, anchor) {
    if (!CB.menu || typeof CB.menu.openAt !== 'function') return;
    const gh = pr => () => { window.open(pr.url, '_blank', 'noopener'); };
    const ref = pr => `${ru.shortRepo(pr.repo)}#${pr.number}`;
    const moves = u.LANES.map(l => ({ l, rule: u.dropRule(c, l.id) })).filter(x => x.rule && !x.rule.refuse);
    CB.menu.openAt(anchor, [
      { label: c.space ? 'Open' : 'Open Review Workspace', action: () => openCard(c) },
      { label: 'Start Review…', hidden: !!c.space || c.gone || c.lane === 'merged', action: () => startReview(c) },
      { label: 'Run Reviewer', hidden: !c.review, action: () => runReviewer(c) },
      '-',
      { label: 'Move to', hidden: !moves.length, items: moves.map(({ l, rule }) => ({ label: rule.act === 'start' ? `${l.name}: Start Review…` : l.name, action: () => perform(rule, c, l.id) })) },
      { label: `Return to ${(u.LANES.find(l => l.id === c.auto) || {}).name || ''}`, hidden: !c.placed, action: () => returnCard(c) },
      '-',
      c.prs.length === 1 ? { label: `Open ${ref(c.prs[0])} on GitHub`, action: gh(c.prs[0]) }
        : { label: 'Open on GitHub', items: c.prs.map(pr => ({ label: ref(pr), action: gh(pr) })) },
      { label: c.prs.length === 1 ? 'Copy Link' : 'Copy Links', action: () => copyLinks(c) },
      { label: 'Open Slack Message', hidden: !c.slack, action: () => { window.open(c.slack, '_blank', 'noopener'); } },
      '-',
      { label: 'Keep on Review Board', hidden: c.gone || u.trackState(c, { tracked: st.tracked }) !== 'team', action: () => keepOn(c) },
      c.gone ? { label: 'Restore to Review Board', action: () => restore(c) } : { label: 'Remove from Review Board', action: () => remove(c) },
    ], { select: anchor instanceof Element ? 'first' : undefined });
  }

  // copyLinks copies a card's PRs' links, a line each.
  function copyLinks(c) {
    const text = u.linksText(c), what = c.prs.length === 1 ? 'the PR\'s link' : `the links of ${c.prs.length} PRs`;
    if (CB.actions && typeof CB.actions.copyText === 'function') { CB.actions.copyText(text, what); return; }
    navigator.clipboard.writeText(text).then(() => toast('Copied ' + what), () => toast(text, 8000));
  }

  // remove takes a card off the board: its PRs untracked and out of the pasted messages, and those its
  // lanes would show anyway dismissed until they change (reviewboardutil.removal).
  function remove(c) {
    keep({ ...u.removal(c, st.tracked, st.kept), pasted: u.unpaste(st.pasted, c.prs) });
    toast(`Removed ${c.name} from the review board${c.prs.some(p => p.by !== 'tracked') ? ' until it changes' : ''}`);
  }

  // keepOn keeps a card a team chip brings on the board, its open PRs tracked, so that it stays there
  // once the chip is let go.
  function keepOn(c) {
    keep({ tracked: u.track(st.tracked, c.prs.filter(p => p.state !== 'merged')) });
    toast(`Kept ${c.name} on the review board`);
  }

  // restore brings a removed card back, its PRs no longer dismissed.
  function restore(c) {
    keep({ kept: u.restore(c, st.kept) });
    toast(`Restored ${c.name} to the review board`);
  }

  // openCard shows the space holding a card's PRs, or makes it: Open review workspace posts its
  // ticket's review space with every PR of the ticket the list has (a lone PR its PR space), as the
  // Reviews list does, and shows it as Ask's start does (CB.askSpace.follow).
  async function openCard(c) {
    if (c.space) { showSpace(c.space.path); return; }
    if (st.busy.has(c.id)) return;
    if (!CB.askSpace || typeof CB.askSpace.follow !== 'function') { toast('Review spaces need the terminals, which are off here'); return; }
    st.busy.set(c.id, 'open');
    render();
    const r = await request('askspaces', u.openRequest(c, st.answer, st.prefs.card));
    st.busy.delete(c.id);
    render();
    if (!r.ok || !r.json) {
      const why = r.status === 404 && !r.json ? 'review spaces need the terminals, which are off here' : (r.json && r.json.error) || r.text || 'no answer';
      toast(`Cannot open ${c.name}'s review space: ${why}`, 8000);
      return;
    }
    await CB.askSpace.follow(r.json);
    readSpaces(true);
  }

  // showSpace shows a space's tab, marked an ask space first when the workspace strip has not heard
  // of it yet, so that it opens in the agent layout.
  function showSpace(path) {
    const w = CB.ws;
    if (!w || typeof w.open !== 'function') { toast('Workspaces are not available here'); return; }
    const mark = markOf(path);
    if (mark && typeof w.markAsk === 'function' && !(typeof w.isAsk === 'function' && w.isAsk(path))) w.markAsk(path, mark);
    w.open(path);
  }

  // runReviewer starts the reviewer of the review space holding a card's PRs (CB.askSpace.runReviewer).
  async function runReviewer(c) {
    if (!c.review || st.busy.has(c.id)) return;
    if (!CB.askSpace || typeof CB.askSpace.runReviewer !== 'function') { toast('The reviewer needs the terminals, which are off here'); return; }
    const w = CB.ws, mark = markOf(c.review);
    if (w && mark && typeof w.markAsk === 'function' && !(typeof w.askSpace === 'function' && w.askSpace(c.review))) w.markAsk(c.review, mark);
    st.busy.set(c.id, 'run');
    render();
    try { await CB.askSpace.runReviewer(c.review); } finally { st.busy.delete(c.id); render(); }
  }

  // ---- moving cards: dragged onto a lane, or Move to

  // perform does what a drop of card on lane means (reviewboardutil.dropRule): starts its review,
  // keeps it there by hand, or says why not.
  function perform(rule, c, lane) {
    if (!rule) return;
    const name = (u.LANES.find(l => l.id === lane) || {}).name || lane;
    if (rule.refuse) { toast(`${c.name}: ${rule.refuse}`, 5000); return; }
    if (rule.act === 'start') { startReview(c); return; }
    keepPlaced(u.place(st.placed, c, lane));
    toast(lane === c.auto ? `${c.name} is back in ${name}` : `Moved ${c.name} to ${name}, until a PR of it changes`);
    render();
  }

  // returnCard puts a card moved by hand back in the lane GitHub puts it in.
  function returnCard(c) {
    keepPlaced(u.unplace(st.placed, c));
    toast(`${c.name} is back in ${(u.LANES.find(l => l.id === c.auto) || {}).name || c.auto}`);
    render();
  }

  // startReview shows Open Review Workspace (askspace.js) filled with a card's review space: its key,
  // a no-ticket key for a card of none, and its PRs; it starts the reviewer as it opens unless unticked.
  function startReview(c) {
    if (!CB.askSpace || typeof CB.askSpace.openReview !== 'function') { toast('Review spaces need the terminals, which are off here'); return; }
    CB.askSpace.openReview(u.startRequest(c, st.answer, st.prefs.card));
  }

  const cardEl = el => (el && el.closest ? el.closest('.rb-card') : null);
  const laneEl = el => (el && el.closest ? el.closest('.rb-lane') : null);
  const DROP_WORDS = { start: 'Start review', place: 'Move here' };

  // markTargets marks each lane with what a drop of the dragged card there does: its words over the
  // lane, refused (red), or nothing (dimmed), as the Implementation board's lanes do.
  function markTargets() {
    for (const l of st.parts.lanes.querySelectorAll('.rb-lane')) {
      const rule = u.dropRule(st.drag.card, l.dataset.lane);
      l.classList.toggle('drop-ok', !!rule && !rule.refuse);
      l.classList.toggle('drop-refused', !!rule && !!rule.refuse);
      l.classList.toggle('drop-no', !rule && l.dataset.lane !== st.drag.card.lane);
      for (const part of l.querySelectorAll('.lane-head, .ls-pin')) part.dataset.drop = rule ? (rule.refuse ? 'Merges happen on GitHub' : DROP_WORDS[rule.act]) : '';
    }
  }

  function setOver(lane) {
    for (const l of st.parts.lanes.querySelectorAll('.rb-lane')) l.classList.toggle('drop-over', l === lane);
  }

  function endDrag() {
    if (!st.drag) return;
    st.drag = null;
    st.page.classList.remove('rb-dragging');
    for (const l of st.parts.lanes.querySelectorAll('.rb-lane')) {
      l.classList.remove('drop-ok', 'drop-refused', 'drop-no', 'drop-over');
      for (const part of l.querySelectorAll('[data-drop]')) delete part.dataset.drop;
    }
    for (const c of st.parts.lanes.querySelectorAll('.rb-card.dragged')) c.classList.remove('dragged');
    if (st.stale) { st.stale = false; setTimeout(render, 0); }
  }

  // The drag events stop here: the Board's own handlers would refuse a card not of its sections.
  function onDragStart(e) {
    const el = cardEl(e.target);
    if (!el || (e.target.closest && e.target.closest('a'))) return;
    e.stopPropagation();
    const c = cardOf(el);
    if (!c || el.getAttribute('draggable') !== 'true') { e.preventDefault(); return; }
    st.drag = { id: c.id, card: c };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', c.prs.map(p => p.url).join('\n'));
    if (CB.menu && typeof CB.menu.close === 'function') CB.menu.close();
    // after the browser took its picture of the card
    setTimeout(() => { if (st.drag && st.drag.id === c.id) { el.classList.add('dragged'); st.page.classList.add('rb-dragging'); markTargets(); } }, 0);
  }

  function onDragOver(e) {
    if (!st.drag) return;
    e.stopPropagation();
    const l = laneEl(e.target), rule = l ? u.dropRule(st.drag.card, l.dataset.lane) : null;
    setOver(rule ? l : null);
    if (!rule) { e.dataTransfer.dropEffect = 'none'; return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }

  function onDragLeave(e) {
    if (st.drag && !(e.relatedTarget && st.parts.lanes.contains(e.relatedTarget))) setOver(null);
  }

  function onDrop(e) {
    if (!st.drag) return;
    e.stopPropagation();
    e.preventDefault();
    const c = st.drag.card, l = laneEl(e.target), rule = l ? u.dropRule(c, l.dataset.lane) : null;
    endDrag();
    if (rule) perform(rule, c, l.dataset.lane);
  }

  // ---- pasted messages

  // modalShown reports whether a dialog shows; one closed may stay in the page, hidden (the artifacts').
  const modalShown = () => [...document.querySelectorAll('.modal')].some(m => m.getClientRects().length > 0);

  // addPasted puts the PRs a pasted message links on the board, a card per ticket it announces
  // (reviewboardutil.pastesOf, addPaste), the Slack link with each for one Add Slack PRs read, has GET
  // /api/prs/reviews/extra read those the list has not, and says what it added.
  function addPasted(groups, slack = '') {
    keepPasted(groups.reduce((pasted, p) => u.addPaste(pasted, slack ? { ...p, slack } : p), st.pasted));
    st.extra.at = 0;
    const a = st.answer || {}, known = new Set([...list(a.prs), ...list(a.merged)].map(pr => String(pr.url).toLowerCase()));
    const urls = groups.flatMap(p => p.urls), reading = urls.filter(x => !known.has(x.toLowerCase())).length;
    const what = groups.length === 1 ? groups[0].key || groups[0].title || 'a card' : `${groups.length} cards (${groups.map(p => p.key || p.title || 'no ticket').join(', ')})`;
    toast(`Added ${what} to the review board: ${plural(urls.length, 'PR')}${reading ? `, ${reading} of them read from GitHub` : ''}`, 4000);
    render();
  }

  // onPaste fills Add PRs… with a message pasted on the board, outside a text box or a dialog, that
  // links PRs, and Add Slack PRs… with a Slack message's link while the profile has it; other text is
  // left be.
  function onPaste(e) {
    if (!shown() || modalShown()) return;
    const t = e.target;
    if (t && t.closest && t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
    const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    const slack = slackOn() ? u.slackLinkOf(text) : '';
    if (!slack && !u.pastesOf(text).length) return;
    e.preventDefault();
    if (slack) addFromSlack(slack); else addPRs(text);
  }

  // pastedCard is a pasted message's group as Start review takes a card.
  function pastedCard(p) {
    const prs = p.urls.map(url => { const m = url.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/); return { url, repo: m ? m[1] : '', number: m ? +m[2] : 0 }; });
    return { key: p.key, name: p.key, summary: p.title, prs };
  }

  // startPasted starts the review of a pasted message's PRs: one ticket's as Start review does for its
  // card, through Open Review Workspace; several tickets' each without the dialog, its review space
  // made and its reviewer run (as the dialog does by default), one after another.
  async function startPasted(groups) {
    if (groups.length === 1) { startReview(pastedCard(groups[0])); return; }
    const as = CB.askSpace;
    if (!as || typeof as.startReview !== 'function') { toast('Review spaces need the terminals, which are off here'); return; }
    for (const p of groups) {
      const space = await as.startReview(u.startRequest(pastedCard(p), st.answer, st.prefs.card));
      if (space && space.path) await as.runReviewer(space.path);
    }
  }

  // pastedRead says what Add makes of a pasted message's groups: each one's key, title and PRs.
  function pastedRead(groups) {
    const one = p => `${p.key ? `<b>${h(p.key)}</b> ` : ''}${p.title ? h(p.title) : p.key ? '' : '<i>No key or title: the card takes its first PR\'s</i>'}<br>${p.urls.map(x => h(x.replace('https://github.com/', ''))).join('<br>')}`;
    return groups.length === 1 ? one(groups[0]) : `${groups.length} cards, one per ticket:${groups.map(p => `<div class="rb-paste-group">${one(p)}</div>`).join('')}`;
  }

  // addPRs shows Add PRs…: a box for a message announcing PRs (text, a paste's), and what it reads of
  // it (the key, the title, the PRs); Add starts their card, Add & Start Review that and their review
  // (⌘Enter). It shows the board in Review mode first.
  function addPRs(text = '') {
    if (CB.ws && typeof CB.ws.showDashboard === 'function') CB.ws.showDashboard();
    if (CB.dash && typeof CB.dash.setBoardMode === 'function') CB.dash.setBoardMode(u.REVIEW);
    document.querySelector('.modal.rb-paste')?.remove();
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new rb-paste';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'rbPasteHead');
    m.innerHTML = '<div class="form"><h2 id="rbPasteHead">Add PRs to the Review Board</h2>' +
      '<label for="rbPasteText">Message</label>' +
      '<textarea id="rbPasteText" class="rb-paste-text" rows="6" spellcheck="false" placeholder="[KEY-123]: What it does&#10;Repo: https://github.com/OWNER/REPO/pull/N"></textarea>' +
      '<div class="dn-hint rb-paste-read" aria-live="polite"></div>' +
      '<div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn add" disabled>Add</button>' +
      `<button type="button" class="btn primary ok" disabled title="${h('Add its card, then open Open Review Workspace with its PRs, which runs the reviewer as it opens unless unticked; for several tickets, start each one\'s review space and reviewer')}">Add &amp; Start Review</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [box, read, ok, addOnly] = ['.rb-paste-text', '.rb-paste-read', '.ok', '.add'].map(sel => m.querySelector(sel));
    const close = () => {
      m.remove();
      if (!modalShown()) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    const show = () => {
      const groups = u.pastesOf(box.value);
      ok.disabled = addOnly.disabled = !groups.length;
      read.innerHTML = !box.value.trim() ? 'Paste a message that links pull requests on GitHub: their card takes its Jira key and its first line without a link as its title, a card per ticket for a message announcing several.'
        : !groups.length ? 'It links no pull request on GitHub.' : pastedRead(groups);
      return groups;
    };
    const add = start => { const groups = show(); if (!groups.length) return; close(); addPasted(groups); if (start) startPasted(groups); };
    box.addEventListener('input', show);
    ok.onclick = () => add(true);
    addOnly.onclick = () => add(false);
    m.querySelector('.cancel').onclick = close;
    back.onclick = close;
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(true); }
    });
    box.value = text;
    show();
    if (text && !ok.disabled) ok.focus(); else box.focus();
  }

  // addFromSlack shows Add Slack PRs…: a box for a Slack message's link (link, a paste's) and what it
  // makes of it. Add has the server read the message (POST /api/reviews/slack), which takes a while,
  // and starts its cards as Add PRs… does a pasted message's (reviewboardutil.pastesOf), keeping the
  // link; Add & Start Review that and its review (Enter, as the primary button), ⌘Enter Add alone.
  // Why a read failed shows in the dialog, which stays; closed meanwhile, the answer is dropped. Once
  // read, the message gets the looking reaction (lookAt). It shows the board in Review mode first.
  function addFromSlack(link = '') {
    if (CB.ws && typeof CB.ws.showDashboard === 'function') CB.ws.showDashboard();
    if (CB.dash && typeof CB.dash.setBoardMode === 'function') CB.dash.setBoardMode(u.REVIEW);
    document.querySelector('.modal.rb-slackadd')?.remove();
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-new rb-slackadd';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'rbSlackHead');
    m.innerHTML = '<div class="form"><h2 id="rbSlackHead">Add Slack PRs to the Review Board</h2>' +
      '<label for="rbSlackLink">Slack message link</label>' +
      '<input id="rbSlackLink" class="rb-slack-link" type="url" spellcheck="false" autocomplete="off" placeholder="https://WORKSPACE.slack.com/archives/C0123ABCD/p1700000000123456">' +
      '<div class="dn-hint rb-slack-read" aria-live="polite"></div>' +
      '<div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn add" disabled>Add</button>' +
      `<button type="button" class="btn primary ok" disabled title="${h('Add its card, then open Open Review Workspace with its PRs, which runs the reviewer as it opens unless unticked; for several tickets, start each one\'s review space and reviewer')}">Add &amp; Start Review</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [box, read, ok, addOnly] = ['.rb-slack-link', '.rb-slack-read', '.ok', '.add'].map(sel => m.querySelector(sel));
    let busy = false, failed = '';
    const close = () => {
      m.remove();
      if (!modalShown()) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    const show = () => {
      const l = u.slackLinkOf(box.value);
      ok.disabled = addOnly.disabled = !l || busy;
      box.disabled = busy;
      read.dataset.tone = failed && !busy ? 'bad' : '';
      read.innerHTML = busy ? '<span class="spin"></span>Reading the message in Slack…'
        : failed ? h(failed)
          : !box.value.trim() ? 'Paste the link of a Slack message announcing pull requests (Copy link on the message): Claude reads it through your Slack tools, its card keeps the link, and the message gets a reaction to say you are looking.'
            : !l ? 'It is not a Slack message\'s link.' : 'Add reads the message in Slack.';
      return l;
    };
    const add = async start => {
      const l = show();
      if (!l || busy) return;
      busy = true;
      failed = '';
      show();
      const r = await request('reviews/slack', { link: l });
      if (!m.isConnected) return;
      busy = false;
      const groups = r.ok && r.json && typeof r.json.text === 'string' ? u.pastesOf(r.json.text) : [];
      if (!groups.length) {
        failed = r.ok ? 'The message links no pull request on GitHub.' : `Cannot read the message: ${(r.json && r.json.error) || r.text}`;
        show();
        box.focus();
        return;
      }
      close();
      addPasted(groups, r.json.link);
      if (start) startPasted(groups);
      if (r.json.react) lookAt(r.json.link);
    };
    box.addEventListener('input', () => { failed = ''; show(); });
    ok.onclick = () => add(true);
    addOnly.onclick = () => add(false);
    m.querySelector('.cancel').onclick = close;
    back.onclick = close;
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(false); }
      else if (e.key === 'Enter' && e.target === box) { e.preventDefault(); add(true); }
    });
    box.value = link;
    show();
    if (link && !ok.disabled) ok.focus(); else box.focus();
  }

  // lookAt adds the looking reaction to a Slack message the board read (POST /api/reviews/slack/react),
  // saying in a toast when it could not; the card stays whatever becomes of it.
  async function lookAt(link) {
    const r = await request('reviews/slack/react', { link });
    if (!r.ok) toast(`The card is on the board, but ${(r.json && r.json.error) || r.text}`, 8000);
  }

  // refresh fetches the list from GitHub anew (?fresh=1) and reads the spaces again.
  // ---- Clean up

  // cleanupCands are the spaces Clean up offers now (reviewboardutil.cleanupCandidates).
  const cleanupCands = () => u.cleanupCandidates(st.answer, { marks: st.marks, extra: st.extra.rows });

  // renderCleanup draws Clean up in the bar: the review and PR spaces whose PRs you all approved or
  // that merged, counted, off at none, spinning while a run this page started goes on.
  function renderCleanup() {
    const b = st.parts.cleanup;
    if (st.cleaning) {
      b.disabled = true;
      b.title = `Cleaning up ${st.cleaning.done} of ${st.cleaning.total}…`;
      b.setAttribute('aria-label', 'Cleaning up');
      patch(b, `<span class="spin"></span><span class="bd-label">Cleaning up</span><span class="bd-n">${st.cleaning.done}/${st.cleaning.total}</span>`);
      return;
    }
    const n = cleanupCands().length, l = u.cleanupLabel(n);
    b.disabled = !n;
    b.title = l.tip;
    b.setAttribute('aria-label', l.text);
    patch(b, `${ICON.broom}<span class="bd-label">Clean up</span><span class="bd-n">${n}</span>`);
  }

  // postLines posts to a route whose answer is a line of JSON per item, written as each lands
  // (application/x-ndjson), handing each line to each as it comes: {ok, status, text, lines}; a
  // refusal of the whole request as request reads it, a broken answer with status 0.
  async function postLines(path, body, each) {
    let res;
    try {
      res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch (err) { return { ok: false, status: 0, text: err.message, lines: [] }; }
    if (!res.ok || !res.body) {
      const text = (await res.text().catch(() => '')).trim();
      let msg = text || res.statusText;
      try { msg = JSON.parse(text).error || msg; } catch { /* a plain message */ }
      return { ok: false, status: res.status, text: msg, lines: [] };
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader(), lines = [];
    try {
      for (let rest = '', end = false; !end;) {
        const { value, done } = await reader.read();
        end = done;
        const got = dashutil.jsonLines(rest + (value || ''), end);
        rest = got.rest;
        for (const line of got.lines) { lines.push(line); each(line); }
      }
    } catch (err) { return { ok: false, status: 0, text: err.message, lines }; }
    return { ok: true, status: res.status, text: '', lines };
  }

  // cleanupDialog is the review board's Clean up: a row per review or PR space whose PRs you all
  // approved or that merged, each checked at first and previewed at once by a dry run of POST
  // /api/askspaces/cleanup, which says what goes (the terminals killed, the worktrees, what else the
  // space left) or why it cannot be cleaned up now: such a row is unchecked and off, with its reason,
  // and a Force tick when only its worktrees or folder hold it back, which turns it on, checked, to be
  // removed with force. Clean up N, on once every row is known, cleans up the checked ones, one at a time on the server,
  // each row showing its outcome as it lands and its workspace tab closing, then toasts what it did
  // and reads the spaces again. Cancel before it starts changes nothing; closing the dialog while it
  // runs stops nothing.
  async function cleanupDialog() {
    const cands = cleanupCands();
    if (!cands.length) { toast('No review workspace holds only PRs you approved or that merged'); return; }
    if (st.cleaning) { toast('A cleanup is running already'); return; }
    document.querySelector('.modal.rb-clean')?.remove();
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal dash-clean dash-cleanup rb-clean';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'rbCleanHead');
    const titleOf = c => c.prs.map(p => `${p.repo.split('/').pop()}#${p.number}${p.title ? ` ${p.title}` : ''}`).join(' · ');
    const rowHTML = (c, i) => `<label class="cu-row" data-i="${i}" data-state="checking"><input type="checkbox" class="cu-pick" checked>` +
      `<span class="cu-main"><span class="cu-head"><span class="cu-key">${h(c.key || c.name)}</span><span class="cu-title" title="${h(titleOf(c))}">${h(titleOf(c))}</span>` +
      `<span class="cu-lane">${h(u.cleanupWhy(c))}</span></span><span class="cu-plan"><span class="spin"></span>Checking…</span>` +
      '<span class="cu-force hidden"><input type="checkbox" class="cu-forced"><span>Force</span></span></span></label>';
    m.innerHTML = `<div class="form"><h2 id="rbCleanHead">Clean up review workspaces</h2><div class="dsub-note cu-what">${h(u.CLEANUP_WHAT)}</div>
      <div class="cu-rows" tabindex="-1">${cands.map(rowHTML).join('')}</div>
      <div class="err"></div>
      <div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn danger ok" disabled>Clean up</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [err, ok, cancel] = ['.err', '.btn.ok', '.btn.cancel'].map(sel => m.querySelector(sel));
    const rows = new Map(cands.map((c, i) => [c.path, { c, el: m.querySelector(`.cu-row[data-i="${i}"]`), line: null, done: false }]));
    const nameOf = path => { const r = rows.get(path); return r ? r.c.key || r.c.name : path; };
    let checked = false, running = false, closed = false;
    const close = () => {
      closed = true;
      m.remove();
      if (!modalShown()) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    const box = r => r.el.querySelector('.cu-pick'), forced = r => r.el.querySelector('.cu-forced');
    const picked = () => [...rows.values()].filter(r => !box(r).disabled && box(r).checked);
    const ready = () => {
      const n = picked().length;
      ok.disabled = running || !checked || !n;
      ok.textContent = `Clean up ${n}`;
    };
    // paint shows a row's state (checking, ready, blocked, running, cleaned, failed, or unknown when
    // the run's answer broke off before it) and its text
    const paint = (r, state, text) => {
      r.el.dataset.state = state;
      r.el.querySelector('.cu-plan').innerHTML = (state === 'checking' || state === 'running' ? '<span class="spin"></span>' : '') + h(text);
    };
    back.onclick = () => { if (!running) close(); };
    cancel.onclick = close;
    ok.onclick = run;
    m.addEventListener('change', e => {
      if (e.target.classList.contains('cu-forced')) {
        const r = rows.get(cands[+e.target.closest('.cu-row').dataset.i].path);
        box(r).disabled = !e.target.checked;
        box(r).checked = e.target.checked;
      }
      if (e.target.classList.contains('cu-pick') || e.target.classList.contains('cu-forced')) ready();
    });
    // the Force words tick Force, not the row's box the row's label would
    m.addEventListener('click', e => {
      const f = e.target.closest('.cu-force');
      if (!f || e.target.classList.contains('cu-forced')) return;
      e.preventDefault();
      const tick = f.querySelector('.cu-forced');
      if (tick.disabled) return;
      tick.checked = !tick.checked;
      tick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
    cancel.focus();
    ready();

    const preview = await postLines('askspaces/cleanup', { paths: [...rows.keys()], dryRun: true }, line => {
      const r = rows.get(line && line.path);
      if (!r || closed) return;
      r.line = line;
      const p = u.cleanupPlan(line);
      if (!p.ok) { box(r).checked = false; box(r).disabled = true; }
      r.el.querySelector('.cu-force').classList.toggle('hidden', !p.forceable);
      paint(r, p.ok ? 'ready' : 'blocked', p.goes);
      ready();
    });
    if (closed) return;
    for (const r of rows.values()) {
      if (r.line) continue;
      box(r).checked = false;
      box(r).disabled = true;
      paint(r, 'blocked', 'Not checked: ' + (preview.ok ? 'the dry run gave no answer for it' : preview.text));
    }
    if (!preview.ok) err.textContent = 'The dry run failed: ' + preview.text;
    checked = true;
    ready();

    async function run() {
      const go = picked();
      if (!go.length) return;
      running = true;
      st.cleaning = { done: 0, total: go.length };
      for (const r of rows.values()) { box(r).disabled = true; forced(r).disabled = true; }
      ok.classList.add('hidden');
      cancel.textContent = 'Close';
      cancel.classList.add('primary');
      cancel.focus();
      err.textContent = '';
      renderCleanup();
      const turn = () => { const next = go.find(r => !r.done); if (next && !closed) paint(next, 'running', 'Cleaning up…'); };
      turn();
      const got = [];
      const force = go.filter(r => forced(r).checked).map(r => r.c.path);
      const res = await postLines('askspaces/cleanup', { paths: go.map(r => r.c.path), ...(force.length ? { force } : {}) }, line => {
        const r = rows.get(line && line.path);
        if (!r) return;
        got.push(line);
        r.done = true;
        st.cleaning = { ...st.cleaning, done: st.cleaning.done + 1 };
        const out = u.cleanupOutcome(line);
        if (out.ok && CB.ws && typeof CB.ws.close === 'function') {
          CB.ws.close(r.c.path);
          if (!closed && !m.contains(document.activeElement)) cancel.focus({ preventScroll: true });
        }
        if (!closed) paint(r, out.ok ? 'cleaned' : 'failed', out.text);
        turn();
        renderCleanup();
      });
      running = false;
      st.cleaning = null;
      // no status: the answer broke off, and the server may go on; else it refused the whole request,
      // or answered every space it ran
      const lost = !res.ok && !res.status, left = go.filter(r => !r.done);
      for (const r of left) if (!closed) paint(r, lost ? 'unknown' : 'failed', lost ? u.CLEANUP_LOST : 'Not cleaned up: ' + (res.ok ? 'the cleanup gave no answer for it' : res.text));
      toast(res.ok || lost ? u.cleanupSummary(got, nameOf, lost ? left.length : 0) : 'Clean up failed: ' + res.text, 6000);
      if (!res.ok && !lost && !closed) err.textContent = 'Clean up failed: ' + res.text;
      if (typeof loadProjects === 'function') loadProjects().catch(() => {});
      await readSpaces(true);
      render();
    }
  }

  // cleanup shows the board in Review mode, reads the list if it has none and the spaces anew, then
  // opens Clean up (the palette's Clean Up Review Workspaces…).
  async function cleanup() {
    if (CB.ws && typeof CB.ws.showDashboard === 'function') CB.ws.showDashboard();
    if (CB.dash && typeof CB.dash.setBoardMode === 'function') CB.dash.setBoardMode(u.REVIEW);
    if (!st.answer) await load();
    await readSpaces(true);
    cleanupDialog();
  }

  function refresh() {
    mount();
    st.extra.at = 0;
    readSpaces(true);
    return load({ fresh: true });
  }

  // focusFilter gives the search box the keyboard, its text selected (/ on the board).
  function focusFilter() {
    if (!mount() || !st.parts) return;
    st.parts.search.focus({ preventScroll: true });
    st.parts.search.select();
  }

  CB.on('dash-view', () => sync());
  CB.on('dash', d => {
    sync();
    // the first show reads the list once for the Review mode's count, the board shown or not
    if (d && d.visible && !st.firstRead && !st.answer && github()) st.firstRead = setTimeout(() => { if (!st.answer && !st.loading) load(); }, FIRST_READ);
  });
  addEventListener('focus', () => { if (shown() && Date.now() - st.readAt > POLL) load(); });
  // a space made or removed elsewhere (askspace.js, the workspace strip)
  CB.on('askspaces', () => { if (shown()) readSpaces(true); });
  document.addEventListener('paste', onPaste);

  // refresh() fetches the list anew and reads the spaces; focusFilter() takes the search box (/);
  // marks() is the ask spaces read last; addPRs() shows Add PRs…, addFromSlack() Add Slack PRs…;
  // slackOn() reports whether the profile has Add Slack PRs.
  window.CB.reviewBoard = { refresh, focusFilter, marks: () => st.marks, addPRs, addFromSlack, slackOn, cleanup };
})();
