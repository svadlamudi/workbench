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
// addPaste), and Add & start review that and its review too, with no second dialog: each ticket's
// review space and, with Run the reviewer ticked, its reviewer. Both hand the work to the server as an
// add (submitAdd, askspace's reviewadd.go), which runs as a job (CB.jobs) without the page, and the
// dialog becomes the job's: its line and its cards until you send it to the background (watchAdd),
// the bell telling of its end; the board draws its cards as they fill in, and a failure on its card,
// with Retry and Remove.
// With the profile's slack (the feature slack), Add PRs… takes a Slack message's link too (⌘K's Add
// Slack PRs…, or a link pasted on the board, fills it): the server reads the message through Claude (POST /api/reviews/slack)
// and its text goes the pasted message's way into a card that keeps the link, which the card shows
// and its menu opens; the message then gets the looking reaction, a toast saying so when it does not. A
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
  const u = reviewboardutil, ru = reviewsutil, PU = paneutil;
  const ROUTE = 'prs/reviews';
  const PREFS = 'reviews.prefs', FOLDS = 'reviewboard.folds', ROW_FOLDS = 'reviewboard.rowFolds', DISMISSED = 'reviews.dismissed', TRACKED = 'reviews.tracked', PASTED = 'reviews.pasted', PLACED = 'reviewboard.placed';
  const POLL = 60000;         // ms between reads of the server's cached list while the board shows
  const POLL_STALE = 15000;   // ms before reading again while the server refetches in the background
  const POLL_FETCHING = 4000; // ms before reading again while the server fetches a list it has none of yet
  const FIRST_READ = 3000;    // ms after the Dashboard first shows that the list is read, for the Review mode's count
  const SPACES_EVERY = 30000; // ms between reads of GET /api/askspaces, but for one asked for at once
  const EXTRA_EVERY = 120000; // ms between reads of GET /api/prs/reviews/extra for the same keys and links
  const ADDS = 'reviews/adds'; // the adds Add PRs… hands the server (askspace's reviewadd.go)
  const ADD_JOB = 'review.add'; // the adds' job kind (askspace's reviewaddjob.go)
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

  // Merged starts folded to its strip, a count: what is done is not what the board is for.
  const DEFAULT_FOLDS = { merged: true };
  const st = {
    host: null, page: null, parts: null,
    answer: null,        // the last answer of GET /api/prs/reviews
    answerTag: '',       // its ETag, which the next read names: a 304 keeps it
    error: '',           // why the last read failed (its message)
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
    folds: store.get(FOLDS, DEFAULT_FOLDS) || {},
    rowFolds: store.get(ROW_FOLDS, {}) || {},
    lanes: [],           // the lanes drawn last
    busy: new Map(),     // card id → what of it is on its way: 'open' or 'run'
    extra: { rows: [], ask: '', at: 0, busy: null, error: '' }, // GET /api/prs/reviews/extra's last answer, and what it was asked
    cleaning: null,      // the run of Clean up this page started: {done, total}
    // GET /api/reviews/adds's last answer; the read on its way, and whether another is to follow it;
    // whether the page read them once (primed: a review started before the page reads no spaces); the
    // cards removed and waiting out their Undo (by add, by card id)
    adds: { answer: null, busy: null, again: false, took: 0, changed: '', primed: false, spaced: new Set(), view: null, hidden: new Set(), hiddenCards: new Set() },
  };

  const hostEl = () => (CB.dash && typeof CB.dash.reviewBoardHost === 'function' ? CB.dash.reviewBoardHost() : null);
  const reviewing = () => !!(CB.dash && typeof CB.dash.view === 'function' && CB.dash.view() === 'board' && typeof CB.dash.boardMode === 'function' && CB.dash.boardMode() === u.REVIEW);
  const dashShown = () => !!(CB.dash && CB.dash.visible && CB.dash.visible());
  const github = () => typeof wbprofile !== 'undefined' && wbprofile.feature('github');
  const slackOn = () => github() && wbprofile.feature('slack');
  const shown = () => !!st.host && st.host.isConnected && st.host.contains(st.page) && reviewing() && dashShown();
  const ctx = () => ({ marks: st.marks, tracked: st.tracked, kept: st.kept, prefs: st.prefs, extra: boardExtra(), pasted: st.pasted, placed: st.placed });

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
      const tagged = { tag: st.answer && st.answerTag ? st.answerTag : '' };
      const a = await api(ROUTE, fresh ? { fresh: 1 } : {}, { tagged });
      if (mine !== st.seq) return;
      st.error = '';
      if (!api.SAME || a !== api.SAME) { // a 304 names the answer held: nothing to take in or prune again
        st.answer = a && typeof a === 'object' ? a : { prs: [] };
        st.answerTag = tagged.tag;
        if (!Array.isArray(st.answer.merged)) st.answer.merged = [];
        if (!st.answer.error) keepDismissed(ru.pruneDismissed(st.kept, [...(st.answer.prs || []), ...st.answer.merged]));
        keepTracked(u.pruneTracked(st.tracked, st.answer));
        keepPlaced(u.prunePlaced(st.placed, st.answer, st.pasted));
      }
    } catch (err) {
      if (mine !== st.seq) return;
      st.error = err.message;
    }
    if (st.error || !ru.fetching(st.answer)) CB.pane.answered('reviews');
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
    if (st.answer) CB.emit('review-board', { answer: true });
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
  // at once with now, one read at a time; the board draws again once they changed, and after the
  // first read, which the cards wait for (render). Without the terminals the route is not there, and
  // no space holds anything.
  function readSpaces(now = false) {
    if (st.marksBusy || (!now && Date.now() - st.marksAt < SPACES_EVERY)) return st.marksBusy;
    st.marksBusy = (async () => {
      const first = !st.marksAt;
      let changed = false;
      try {
        const res = await fetch('/api/askspaces');
        const next = res.ok ? await res.json() : [];
        const marks = Array.isArray(next) ? next : [];
        if (JSON.stringify(marks) !== JSON.stringify(st.marks)) { st.marks = marks; changed = true; }
      } catch { /* the next read tries again */ }
      st.marksAt = Date.now();
      st.marksBusy = null;
      if (changed || first) render();
    })();
    return st.marksBusy;
  }

  const markOf = path => st.marks.find(m => m && m.path === path) || null;

  // ---- adds in the background (askspace's reviewadd.go)

  // Add PRs… hands what it was given to the server as an add (POST /api/reviews/adds), a job of kind
  // review.add on the activity store, and becomes the job's dialog (watchAdd) until you send it to
  // the background: the add reads the Slack thread, then each PR from GitHub, then, started, makes the
  // review space and runs its reviewer, with no page open. The board reads the adds (GET
  // /api/reviews/adds) as it loads and whenever their records change (cb:activity: CB.activity's one
  // poll, in the tab that leads), and draws their cards where they will land: a card per ticket, its
  // PRs' rows barred until read, then filling in; Starting the review…; a failure on its card with
  // Retry and Remove. An add that ends while its dialog is closed is the bell's to tell. Nothing of it
  // moves you: no view, workspace or focus changes but by your own click. A reload or another tab
  // finds them as they were.

  // addsShown is the adds as the board draws them: a card removed and waiting out its Undo left out.
  function addsShown() {
    const a = st.adds.answer, hidden = st.adds.hidden;
    if (!a || !hidden.size) return a;
    return { adds: list(a.adds).filter(x => !hidden.has(`${x.id}:slack`)).map(x => ({ ...x, cards: list(x.cards).map((c, i) => (hidden.has(`${x.id}:${i}`) ? { ...c, state: 'gone', prs: [] } : c)) })) };
  }

  // boardExtra is what the board takes in beside the list: the rows GET /api/prs/reviews/extra read,
  // those the adds read, and a stand-in for each PR a live add holds that nothing read yet
  // (reviewboardutil.addStubs), so its card shows at once.
  function boardExtra() {
    const a = st.answer || {}, rows = [...st.extra.rows];
    const have = new Set([...list(a.prs), ...list(a.merged), ...rows].map(p => u.normURL(p && p.url)));
    for (const r of u.addRows(addsShown())) if (!have.has(u.normURL(r.url))) { rows.push(r); have.add(u.normURL(r.url)); }
    return [...rows, ...u.addStubs(addsShown(), have)];
  }

  // boardLanes are the lanes the board draws: boardOf's, a card removed behind its Undo left out, and
  // in To review a card for each Slack thread an add still reads, or failed to.
  function boardLanes() {
    const lanes = u.boardOf(st.answer, { ...ctx(), folds: st.folds, showDismissed: st.showDismissed });
    const gone = st.adds.hiddenCards, slacks = u.addSlacks(addsShown());
    for (const l of lanes) {
      if (gone.size) l.cards = l.cards.filter(c => !gone.has(c.id));
      if (l.id === 'toreview' && slacks.length) { l.cards = [...slacks.map(slackCard), ...l.cards]; l.folded = st.folds.toreview === true; }
      l.count = l.cards.length;
    }
    return lanes;
  }

  // slackCard is the card of a Slack thread an add reads: the thread until its PRs are known.
  const slackCard = x => ({ id: 'add:' + x.id, key: '', name: 'Slack thread', summary: x.state === 'failed' ? 'The Slack thread could not be read' : 'Reading the Slack thread…',
    team: null, authors: [], epic: null, created: x.at, prs: [], lane: 'toreview', auto: 'toreview', placed: false, merged: '', gone: false, space: null, review: '', slack: x.link, slackAdd: x });

  // readAdds reads the adds, one read at a time, one asked meanwhile going after it: it takes a Slack
  // thread read onto the board, draws the add's dialog and the board, and settles what ended. A read
  // that was out while an add was taken in (took) is older than what the page holds: it is dropped,
  // and the adds read again.
  function readAdds() {
    if (st.adds.busy) { st.adds.again = true; return st.adds.busy; }
    const was = st.adds.took;
    st.adds.busy = (async () => {
      let ok = false, stale = false;
      try {
        const res = await fetch('/api/' + ADDS);
        if (res.ok) {
          const a = await res.json();
          stale = st.adds.took !== was;
          if (!stale) { st.adds.answer = { adds: list(a && a.adds) }; ok = true; }
        }
      } catch { /* the next read tries again */ }
      st.adds.busy = null;
      if (ok) {
        const at = list(st.adds.answer.adds).map(x => `${x.id}@${x.changed}`).join(' ');
        st.adds.changed = at;
        foldAdds();
        drawAdd();
        settleAdds();
        render();
      }
      if (stale || st.adds.again) { st.adds.again = false; readAdds(); }
    })();
    return st.adds.busy;
  }

  // took marks an add taken in (its answer replaced, or one more), and reads the records, whose
  // change reads the adds (cb:activity).
  function took(add) {
    st.adds.took++;
    const all = list(st.adds.answer && st.adds.answer.adds).filter(x => x.id !== add.id);
    st.adds.answer = { adds: [...all, add] };
    drawAdd();
    render();
    if (CB.activity) CB.activity.refresh(); else readAdds();
  }

  // onActivity reads the adds when an add's record changed or ended, and the pasted cards again: the
  // tab that made the add keeps its cards there (handAdd), which every tab shares, so an add another
  // tab made shows its cards here once it ends
  let addIds = new Set(); // the adds' records last heard of, so that one removed (Clear in the list) is heard too
  function onActivity(e) {
    const d = e.detail || {}, ids = list(d.changed);
    if (!ids.length || !github() || !CB.activity) return;
    const was = addIds, adds = addIds = new Set(CB.activity.of({ kind: 'job', name: ADD_JOB }).map(r => r.id));
    if (!ids.some(id => adds.has(id) || was.has(id)) && !list(d.ended).some(r => r && r.job && r.job.name === ADD_JOB)) return;
    st.pasted = u.pastedOf(store.get(PASTED, []));
    readAdds();
  }

  // foldAdds takes each Slack thread an add read onto the board, as a pasted message's cards keeping
  // the link, once: the add is marked taken (POST /api/reviews/adds/forget {folded}) for every page.
  function foldAdds() {
    for (const f of u.addFolds(addsShown())) {
      if (f.groups.length) addPasted(f.groups, f.groups[0].slack);
      const add = st.adds.answer.adds.find(x => x.id === f.id);
      if (add) add.folded = true;
      request(ADDS + '/forget', { id: f.id, folded: true });
    }
  }

  // settleAdds settles what the adds read came to: a review started reads the spaces, which put its
  // card in Reviewing (but those started before the page first read them, which the spaces read at
  // load has), and a thread that named no PR is forgotten, its card going; how each ended is its
  // record's, which the dialog and the bell say.
  function settleAdds() {
    const first = !st.adds.primed;
    st.adds.primed = true;
    let spaces = false;
    for (const a of list(st.adds.answer && st.adds.answer.adds)) list(a.cards).forEach((c, i) => {
      if (c && c.state === 'started' && !st.adds.spaced.has(`${a.id}:${i}`)) { st.adds.spaced.add(`${a.id}:${i}`); spaces = true; }
    });
    if (spaces && !first) readSpaces(true);
    for (const a of list(st.adds.answer && st.adds.answer.adds)) { const e = u.addEnd(a); if (e && e.kind === 'empty') forgetAdd(a.id); }
  }

  // retryAdd runs an add's failed step again: card's (its index), else its Slack read.
  async function retryAdd(id, card) {
    const r = await request(ADDS + '/retry', card == null ? { id } : { id, card });
    if (!r.ok || !r.json) { CB.notify.fail({ text: `Cannot try again: ${(r.json && r.json.error) || r.text}` }); readAdds(); return; }
    took(r.json);
  }

  // forgetAdd forgets an add, or one of its cards (card, its index): here (forgotten) and on the server.
  function forgetAdd(id, card = null) {
    forgotten(id, card);
    return request(ADDS + '/forget', forgetBody(id, card));
  }
  const forgetBody = (id, card) => (card == null ? { id } : { id, card });
  function forgotten(id, card) {
    const all = list(st.adds.answer && st.adds.answer.adds);
    if (card == null) st.adds.answer = { adds: all.filter(x => x.id !== id) };
    else { const add = all.find(x => x.id === id); if (add && add.cards[card]) add.cards[card] = { ...add.cards[card], state: 'gone', prs: [] }; }
  }

  // removeAdd is a live card's Remove, a hold (CB.notify): the card leaves the board at once; once the
  // hold goes (POST /api/reviews/adds/forget) its PRs leave the pasted messages and its add is
  // forgotten here too. Undo, or the request refused, puts the card back as it was.
  async function removeAdd(c) {
    const x = c.slackAdd ? { id: c.slackAdd.id, index: null } : u.addOf(addsShown(), c.prs.map(p => p.url));
    if (!x) return;
    const key = x.index == null ? `${x.id}:slack` : `${x.id}:${x.index}`;
    st.adds.hidden.add(key);
    st.adds.hiddenCards.add(c.id);
    render();
    const name = c.slackAdd ? 'the Slack thread' : c.name;
    const o = await CB.notify.hold({ text: `Removing ${name} from the review board`, failed: 'Not removed', done: `Removed ${name} from the review board`, undone: 'it stays on the board',
      commit: { method: 'POST', url: '/api/' + ADDS + '/forget', body: forgetBody(x.id, x.index) } });
    st.adds.hidden.delete(key);
    st.adds.hiddenCards.delete(c.id);
    if (o.state === 'done') {
      if (c.prs.length) keepPasted(u.unpaste(st.pasted, c.prs));
      forgotten(x.id, x.index);
    }
    render();
  }

  // submitAdd hands what Add PRs… was given to the server: a Slack link to read, or the groups of a
  // message read (groups; those of a Slack thread the dialog read too, with its link), Add & start
  // review's start, run and guidance, and the looking reaction where the read asked for it (react). A
  // link a live add holds is not added again: that add is the answer; one on a card put on the board
  // by a paste or an add joins that card, whose review an Add & start review starts; the rest go on
  // the board as pasted cards once the server takes the add, a PR the list put on a ticket's card
  // moving onto its message's card, as the dialog showed it (pasteMark), so that it is on one card
  // either way; a refused add leaves nothing on the board. Without the
  // background route (no terminals), Add only puts the cards on the board, which reads them itself.
  // It answers {id, record} (the add, and its job's record to watch), {said} (done here, its words), or
  // {refused, retry}.
  // One add is handed over at a time, so that the next knows the links the last one holds.
  function submitAdd(what) {
    const go = () => handAdd(what);
    st.adds.handing = (st.adds.handing || Promise.resolve()).then(go, go);
    return st.adds.handing;
  }

  async function handAdd({ slack = '', groups = null, start = false, run = true, guidance = '', react = false } = {}) {
    const onBoard = new Map();
    if (st.answer && !ru.fetching(st.answer)) for (const l of boardLanes()) for (const c of l.cards) for (const pr of c.prs) if (pr.pasted) onBoard.set(u.normURL(pr.url), c);
    const ask = groups ? u.addAsk(groups, { onBoard, holding: u.addHolding(addsShown()), start,
      request: (g, isCard) => { const r = u.startRequest(isCard ? g : pastedCard(g), st.answer, st.prefs.card); return { key: r.key, urls: r.urls }; } }) : null;
    const paste = () => { if (ask && ask.fresh.length) addPasted(ask.fresh, slack); };
    const n = groups ? new Set(groups.flatMap(g => g.urls.map(u.normURL))).size : 0;
    if (ask && !ask.groups.length) {
      const x = !ask.join.length ? u.addOf(addsShown(), ask.held) : null, holder = x && list(st.adds.answer && st.adds.answer.adds).find(a => a.id === x.id);
      if (holder) return { id: holder.id, record: holder.record || '' };
      const at = ask.join.length ? `on the review board already${ask.join.length === 1 ? `: ${ask.join[0].name}` : ''}` : 'being added already';
      return { refused: `${ask.held.length + ask.join.length === 1 ? 'That PR is' : 'Those PRs are'} ${at}` };
    }
    const size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {};
    const body = { slack, groups: ask ? ask.groups : [], start, run, guidance, react, card: st.prefs.card, cols: size.cols || 0, rows: size.rows || 0 };
    const r = await request(ADDS, body);
    if (r.ok && r.json && r.json.id) {
      const { job, ...add } = r.json;
      if (job && CB.jobs) CB.jobs.started(job);
      paste();
      took(add);
      return { id: add.id, record: (job && job.id) || add.record || '' };
    }
    if (r.status === 404 && !r.json && !start && ask) { paste(); readExtra(); return { said: `Added ${plural(n, 'PR')} to the review board` }; }
    const why = (r.json && r.json.error) || r.text || 'no answer';
    return { refused: `Cannot add ${slack && !groups ? 'the Slack thread' : plural(n, 'PR')}: ${why}`, retry: () => submitAdd({ slack, groups, start, run, guidance, react }).then(tellSubmit) };
  }

  // tellSubmit says what came of an add handed over once its dialog had closed: a refusal is a failure
  // (CB.notify.fail) with Try again; an add taken says nothing, its cards on the board.
  function tellSubmit(res) {
    if (res.said) said(res.said, 4000);
    else if (res.refused) CB.notify.fail({ text: res.refused, retry: res.retry || null });
    return res;
  }

  // ---- the add's dialog (bg-work's dialog after submit)

  // drawAdd draws the add's dialog anew from the adds, while one shows (st.adds.view).
  function drawAdd() {
    const v = st.adds.view;
    if (v && v.m.isConnected) v.draw();
    else st.adds.view = null;
  }

  // addModal is the Add PRs dialog's frame, html its body and footer, in the body behind its scrim.
  function addModal(html) {
    document.querySelector('.modal.rb-paste')?.remove();
    const m = document.createElement('div');
    m.className = 'modal dash-new rb-paste';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'rbPasteHead');
    m.innerHTML = `<div class="form"><h2 id="rbPasteHead">Add PRs to review</h2>${html}</div>`;
    document.body.appendChild(m);
    if (window.wordclip) wordclip.watch(m); // its rows' titles cut where a word ends (wordclip.js, W119c)
    document.getElementById('modalBack').classList.remove('hidden');
    return m;
  }

  // showAdd brings an add's dialog back as it stands, of its job's record: Open of the record (the
  // bell's, CB.jobs.open), or a click on its card.
  function showAdd(record) {
    const opener = document.activeElement, m = addModal('<div class="jb-job"></div><div class="row-btns"></div>'), back = document.getElementById('modalBack');
    const close = () => {
      m.remove();
      if (!modalShown()) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    back.onclick = close;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
    const dressed = CB.modal.adopt(m, { size: 'm', icon: 'pr', sub: 'Review board', close });
    watchAdd(m, record, { close, dressed });
    const b = m.querySelector('.row-btns .btn.ok');
    if (b) b.focus({ preventScroll: true });
  }

  // watchAdd makes the Add PRs dialog m its add's job's view (CB.jobs.watch, bg-work's dialog after
  // submit): its line, Stop on it, over its cards, each landing as it ends, Add other PRs opening a
  // new form, and Run in background; ended, how, said here, with Open review space where it started
  // one or Show on Board while the board is out of view, or Close and Try again. The cards are the
  // add's own, as the board draws them; a lone card is not listed again once it ended.
  function watchAdd(m, record, { close, dressed }) {
    const form = m.querySelector('.form');
    m.querySelector('.rb-addrun')?.remove();
    let body = form.querySelector('.jb-job');
    if (!body) { body = document.createElement('div'); body.className = 'jb-job'; form.querySelector('.rb-io').replaceWith(body); }
    const addOf = () => list(st.adds.answer && st.adds.answer.adds).find(x => x.record === record.id) || null;
    let last = addOf();
    if (last) m.dataset.add = last.id;
    const parts = (r, mode) => {
      const a = addOf() || last;
      if (!a) return null;
      last = a;
      m.dataset.add = a.id;
      const ps = u.addParts(a);
      return mode === 'end' && ps.length < 2 ? '' : CB.jobs.partsHTML(ps.map(p => ({ key: p.name, title: p.title !== p.name ? p.title : '', text: p.words, state: p.state })));
    };
    st.adds.view = CB.jobs.watch(m, record, { close, dressed, body, base: 'Add PRs to review', parts,
      more: { label: 'Add other PRs', run: () => { close(); addPRs(''); } },
      offers: r => !(r && r.go && r.go.view === 'board' && seen()),
      open: landAdd });
  }

  // landAdd is an add's Open: the review space it started, else the board
  function landAdd(r) { const go = (r && r.go) || {}; if (go.view === 'workspace' && go.args && go.args.path) showSpace(go.args.path); else showOnBoard(); }

  // ---- mounting

  // ADD_TIP is Add PRs' tooltip; with the profile's slack the same box takes a Slack message's link too
  // FILTERS_TIP is the Filters button's tooltip; renderBar adds the picks that are off (u.offPicks)
  const FILTERS_TIP = 'Teams, CI, drafts, unreviewed, and how the cards and rows are laid out';
  const ADD_TIP = 'Start a card from a message announcing PRs, as the PR announcement copies one, and start their review; pasting one on the board opens it too';
  const ADD_SLACK_TIP = '. A Slack message\'s link works too: Claude reads it through your Slack tools, and it gets a reaction to say you are looking';

  // build makes the page once: the bar (the search box, the team chips, CI, Drafts, Unreviewed, what
  // the filters show, when the list was fetched, Add PRs, Clean up, Refresh), the notes, then the
  // lanes.
  function build() {
    const page = document.createElement('div');
    page.className = 'rb-page';
    const ci = [['all', 'All', 'Every PR, whatever its checks'], ['pass', 'Pass', 'The PRs whose checks pass'], ['fail', 'Fail', 'The PRs whose checks fail']];
    const card = [['ticket', 'Ticket', 'A card per ticket'], ['parent', 'Parent', 'A sub-task\'s PRs on its parent ticket\'s card, each row naming its sub-task']];
    const rows = [['none', 'None', 'The lanes alone'], ['epic', 'Epic', 'A row of lanes per epic, the oldest first, No epic last'], ['team', 'Team', 'A row of lanes per team, yours first, No team last']];
    const seg = (name, label, opts) => `<span class="rb-seg" role="group" aria-label="${h(label)}"><span class="rb-seg-l">${h(label)}</span>` +
      opts.map(([v, text, tip]) => `<button type="button" class="rb-opt hit" data-rb="${name}" data-v="${v}" title="${h(tip)}" aria-pressed="false">${h(text)}</button>`).join('') + '</span>';
    page.innerHTML = '<div class="rb-bar">' +
      `<label class="bd-search rb-search" title="Search the review board: a key, words of a summary or a PR's title, repo#N or an author (/)">${ICON.search}` +
      '<input class="bd-search-in rb-search-in" role="searchbox" spellcheck="false" autocomplete="off" enterkeyhint="search" placeholder="Search reviews" aria-label="Search the review board">' +
      `<button type="button" class="bd-search-x rb-search-x hidden" data-rb="clear" title="Clear the search (Esc)" aria-label="Clear the search">${ICON.x}</button></label>` +
      '<span class="rb-chips" role="group" aria-label="Teams"></span>' +
      '<span class="rb-filters"><button type="button" class="tbtn rb-fbtn" data-rb="filters" aria-expanded="false" aria-haspopup="true" title="' + FILTERS_TIP + '">Filters</button><span class="rb-fpop">' +
      '<span class="rb-chips rb-popchips" role="group" aria-label="Teams"></span>' +
      seg('ci', 'CI', ci) +
      '<label class="rb-check" title="Show every draft PR; without it only those asking your review, held by a space or kept"><input type="checkbox" class="rb-drafts"><span>Drafts</span></label>' +
      '<label class="rb-check" title="Only the cards none of whose PRs anyone reviewed yet, you or another reviewer (bots aside)"><input type="checkbox" class="rb-unreviewed"><span>Unreviewed</span></label>' +
      seg('card', 'Card', card) + seg('rows', 'Rows', rows) + '<span class="rb-teamsnote hidden"></span></span></span>' +
      '<span class="rb-shown"></span><span class="spacer"></span><span class="rb-when"></span>' +
      `<button type="button" class="tbtn rb-addprs" data-rb="add" aria-label="Add PRs" title="${h(ADD_TIP)}">${ICON.plus}<span class="bd-label" data-short="Add">Add PRs</span></button>` +
      '<button type="button" class="tbtn bd-cleanup rb-cleanup" data-rb="cleanup" disabled></button>' +
      '<button type="button" class="tbtn rb-refresh" data-rb="refresh" title="Fetch the pull requests from GitHub again, the merged ones you reviewed too, and their tickets\' teams from Jira"></button></div>' +
      '<div class="rb-notes"></div><div class="rb-lanes" role="list" aria-label="Review board" tabindex="-1"></div>';
    const bar = page.querySelector('.rb-bar');
    bar.addEventListener('click', e => { if (!page.contains(bar)) onClick(e); });
    bar.addEventListener('keydown', e => { if (!page.contains(bar)) onKey(e); });
    st.parts = Object.fromEntries(['chips', 'shown', 'notes', 'when', 'cleanup', 'refresh', 'lanes', 'drafts', 'unreviewed', 'addprs', 'filters', 'fbtn', 'teamsnote', 'popchips'].map(n => [n, bar.querySelector('.rb-' + n) || page.querySelector('.rb-' + n)]));
    st.parts.bar = bar;
    watchBusy(bar);
    // a width the bar was not left at by its own fit measures again (a fit that moves it to a row of its
    // own widens it: that is no reason to measure again), in the next frame: a fit that changes the bar's
    // size inside its own observer's call would leave that observer a change it cannot deliver (an
    // observer loop). A resize of the window fits it at once, before the frame is drawn.
    let fitFrame = 0;
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (bar.clientWidth !== st.barW && !fitFrame) fitFrame = requestAnimationFrame(() => { fitFrame = 0; fitBar(); }); }).observe(bar);
    addEventListener('resize', fitBar);
    st.parts.search = bar.querySelector('.rb-search-in');
    st.parts.searchX = bar.querySelector('.rb-search-x');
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
    // one toolbar: the bar goes in the Board's header, beside the mode switch, where the header has a place for it
    const slot = CB.dash && typeof CB.dash.reviewBarHost === 'function' ? CB.dash.reviewBarHost() : null;
    if (slot && st.parts.bar.parentElement !== slot) { slot.replaceChildren(st.parts.bar); watchBusy(slot.closest('.bd-head') || slot); fitBar(); }
    return true;
  }

  // fitBar keeps the bar inside its slot of the Board's header. The header's row does not wrap and its
  // slot may shrink below what the bar holds, which varies (the teams, when it fetched,
  // the filters said in words), so a fixed breakpoint lets the bar run on over Ask a question. It
  // measures instead: while the bar overflows, it takes the next step (fit-1 … fit-10, each keeping
  // the ones before), the words a reader needs to know what a button does going last: when it fetched
  // goes; the filters fold behind Filters with the teams pressed alone in the row; Refresh shows its
  // icon alone; then Ask a question; then the mode switch; then Clean up; then the tabs; then Add PRs
  // says Add; then its icon alone; last, the bar takes a row of its own under the rest of the header and
  // wraps there, its buttons' words back while they fit its rows.
  // A button down to its icon keeps its name (aria-label) and its tooltip. Each render, resize and
  // move measures again from none.
  const FIT_STEPS = 10;
  const busyIn = root => !!root.querySelector('[aria-busy="true"], .is-busy');
  // fitHeld: a fit that waited on a busy button runs once none is busy in the bar or its header
  const busyWatch = typeof MutationObserver === 'function' ? new MutationObserver(() => {
    const bar = st.parts && st.parts.bar;
    if (st.fitHeld && bar && !busyIn(bar.closest('.bd-head') || bar)) fitBar();
  }) : null;
  const watchBusy = root => { if (busyWatch) busyWatch.observe(root, { subtree: true, attributes: true, attributeFilter: ['aria-busy', 'class'] }); };
  // fitBar fits the bar to its room (fitSteps), then puts the Filters popover, if open, back inside its
  // room: the Filters button moves as the bar refits, which its observer does a frame after a resize.
  function fitBar() {
    if (!fitSteps()) return;
    if (st.parts.filters.classList.contains('open')) placeFilters();
  }
  // fitSteps answers whether the bar is on the page, and fitted.
  function fitSteps() {
    const bar = st.parts && st.parts.bar;
    if (!bar || !bar.isConnected) return false;
    // the header's own steps (Ask, the mode switch, the tabs) read its rb-fit-N, not a :has() of the bar
    const head = bar.closest('.bd-head');
    const set = n => { for (let i = 1; i <= FIT_STEPS; i++) { bar.classList.toggle('fit-' + i, i <= n); if (head) head.classList.toggle('rb-fit-' + i, i <= n); } };
    // over: the bar's parts past its box by any part of a pixel (wbutil.overflows), not a whole one
    const over = () => wbutil.overflows(bar);
    // a busy button keeps its box (CB.busy), not its words': while one is busy the fit only folds, from
    // the steps it has, and only while the bar runs past its room (a real loss of room, the busy box at
    // the width it keeps); nothing is given back. Once the work ends the whole fit runs (fitHeld), so
    // that a busy state alone never changes a step and nothing moves for it.
    if (busyIn(head || bar)) {
      st.fitHeld = true;
      for (let i = 1; i <= FIT_STEPS && over(); i++) if (!bar.classList.contains('fit-' + i)) { bar.classList.add('fit-' + i); if (head) head.classList.add('rb-fit-' + i); }
      st.barW = bar.clientWidth;
      return true;
    }
    st.fitHeld = false;
    let fit = 0;
    set(0);
    while (fit < FIT_STEPS && over()) set(++fit);
    // folding the filters may free the room when it fetched needed
    if (fit > 1) { bar.classList.remove('fit-1'); if (over()) bar.classList.add('fit-1'); if (head) head.classList.toggle('rb-fit-1', bar.classList.contains('fit-1')); }
    // on a row of its own the bar may have room for its buttons' words again: each comes back while
    // the bar keeps as many rows
    if (fit === FIT_STEPS) {
      const rows = () => new Set([...bar.children].filter(c => c.getClientRects().length).map(c => c.offsetTop)).size, had = rows();
      for (const n of [9, 8, 6, 3]) { bar.classList.remove('fit-' + n); if (rows() > had) bar.classList.add('fit-' + n); }
    }
    st.barW = bar.clientWidth;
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
    // before the first list, and while the server fetches one it has none of yet: the wait (the one
    // answer state, paneutil.loading), or why the read failed with Try again. The cards also wait for
    // the first read of the spaces, which put a card under review in Reviewing: drawn before it, that
    // card would show in To review and then jump
    if (!a || ru.fetching(a) || !st.marksAt) {
      st.lanes = [];
      patch(box, !a && st.error ? `<div class="rb-wait">${failHTML()}</div>` : `<div class="rb-wait">${PU.loading({ rows: 3, waited: CB.pane.waiting('reviews', render).waited() })}</div>`);
      return;
    }
    st.lanes = boardLanes();
    renderShown(a);
    const spot = focusSpot(box), now = Date.now(), narrow = u.narrowed(st.prefs);
    const cols = st.lanes.map(l => (l.folded ? 'var(--strip-w)' : 'minmax(var(--lane-min), 1fr)')).join(' ');
    const rows = u.rowsOf(st.lanes, { by: u.inEffect(st.prefs, a).rows, answer: a, folds: st.rowFolds });
    const html = !rows ? st.lanes.map(l => laneHTML(l, a, now, narrow)).join('')
      : rows.length ? rows.map(r => rowHTML(r, cols, a, now)).join('') : `<div class="rb-empty">${narrow ? 'Nothing matches the filters.' : 'Nothing to review.'}</div>`;
    const draw = () => { box.classList.toggle('rb-swim', !!rows); box.style.gridTemplateColumns = rows ? '' : cols; if (box._html !== html) { box._html = html; morph(box, html); } };
    // a card a read moved slides from its old place, from another lane too, and the cards close up
    // where one went and make room where one came in, which fades in; a gone one leaves as a ghost in
    // its lane, which stays the node it was (morph) (CB.motion.move, MO-flows-6); a draw that changes
    // nothing leaves what runs be, and the first lanes drawn are the first paint
    if (box._html === html && box.style.gridTemplateColumns === (rows ? '' : cols)) draw();
    else CB.motion.move(box, draw, c => c.dataset.id || '', { selector: '.rb-card' });
    if (spot) refocus(box, spot);
    readExtra();
  }

  // failHTML is a first read that failed: out of reach in the one sentence every view says it in, else
  // Can't load the reviews. and the server's words; both with Try again.
  const failHTML = () => (PU.unreached(st.error) ? PU.unreachable()
    : PU.err({ title: "Can't load the reviews.", why: st.error, actions: PU.btn('Try again', { act: 'retry', tip: 'Asks the server again now' }) }));

  // readExtra asks GET /api/prs/reviews/extra after the keys and links the board has (extraAsk) when
  // they changed or EXTRA_EVERY after the last ask, one ask at a time, and draws the board with its
  // answer: the tickets' merged PRs and the spaces' PRs gone from the list.
  function readExtra(unseen = false) {
    const x = st.extra;
    if (x.busy) return x.busy;
    if (!st.answer || !(unseen || shown())) return null;
    if (!shown()) st.lanes = ru.fetching(st.answer) ? [] : boardLanes();
    // what a live add holds it reads itself, a PR at a time
    const holding = u.addHolding(addsShown());
    const pasted = st.pasted.map(g => ({ ...g, urls: g.urls.filter(x => !holding.has(u.normURL(x))) })).filter(g => g.urls.length);
    const ask = u.extraAsk(st.lanes, st.answer, st.marks, pasted), sig = `${ask.keys.join(',')}|${ask.urls.join(',')}`;
    if (sig === x.ask && Date.now() - x.at < EXTRA_EVERY) return null;
    if (!ask.keys.length && !ask.urls.length) { Object.assign(x, { ask: sig, at: Date.now(), rows: [] }); return null; }
    x.busy = (async () => {
      try {
        const r = await api('prs/reviews/extra', { keys: ask.keys.join(','), urls: ask.urls.join(',') });
        Object.assign(x, { rows: Array.isArray(r && r.prs) ? r.prs : [], error: (r && r.error) || '' });
        if (!x.error) keepPasted(u.prunePasted(st.pasted, st.answer, x.rows));
      } catch (err) { x.error = err.message; }
      x.busy = null;
      x.ask = sig;
      x.at = Date.now();
      render();
    })();
    return x.busy;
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
  // the list was fetched, Add PRs (its tooltip naming Slack links while the profile has them), Clean
  // up, and Refresh.
  function renderBar() {
    const p = st.prefs, a = st.answer;
    st.parts.addprs.title = ADD_TIP + (slackOn() ? ADD_SLACK_TIP : '');
    const noJira = !!a && a.jira === false; // no parents nor epics read
    for (const b of st.parts.bar.querySelectorAll('.rb-opt')) {
      b.setAttribute('aria-pressed', String(p[b.dataset.rb] === b.dataset.v));
      const off = noJira && ((b.dataset.rb === 'card' && b.dataset.v === 'parent') || (b.dataset.rb === 'rows' && b.dataset.v === 'epic'));
      b.dataset.rbTip = b.dataset.rbTip || b.title;
      b.disabled = off;
      b.title = off ? `${b.dataset.rbTip} (needs Jira with its team field, jira_fields.team)` : b.dataset.rbTip;
    }
    st.parts.drafts.checked = p.drafts;
    st.parts.unreviewed.checked = p.unreviewed;
    st.parts.fbtn.textContent = u.filtersText(p, a);
    st.parts.fbtn.title = [FILTERS_TIP, u.offPicks(p, a)].filter(Boolean).join('\n\n');
    if (document.activeElement !== st.parts.search && st.parts.search.value !== p.ticket) st.parts.search.value = p.ticket;
    st.parts.searchX.classList.toggle('hidden', !p.ticket);
    // the chips in the row and, the same, with the filters: a narrow header's row keeps the pressed ones alone
    const html = a && (a.prs || []).length ? chipsHTML(a) : '';
    for (const host of [st.parts.chips, st.parts.popchips]) {
      const chip = host.contains(document.activeElement) ? document.activeElement.dataset.team : null;
      patch(host, html);
      if (chip != null && !host.contains(document.activeElement)) {
        const n = host.querySelector(`[data-team="${CSS.escape(chip)}"]`);
        if (n) n.focus({ preventScroll: true });
      }
    }
    if (!a || ru.fetching(a)) patch(st.parts.shown, '');
    st.parts.when.textContent = a ? ru.fetchedText(a.fetched) : '';
    st.parts.when.title = a && a.fetched ? paneutil.stamp(a.fetched) : '';
    renderCleanup();
    const busy = (st.loading && st.fresh) || !!(a && a.refreshing);
    st.parts.refresh.disabled = busy;
    st.parts.refresh.setAttribute('aria-label', busy ? 'Fetching…' : 'Refresh');
    patch(st.parts.refresh, busy ? '<span class="ld-spin"></span><span class="bd-label">Fetching…</span>' : `${ICON.refresh}<span class="bd-label">Refresh</span>`);
    fitBar();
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
      (hidden ? `<button type="button" class="rb-link" data-rb="dismissed" aria-pressed="${st.showDismissed}">${st.showDismissed ? 'Hide' : 'Show'} ${plural(hidden, 'removed PR')}</button>`
        : '<button type="button" class="rb-link" data-rb="dismissed" aria-pressed="false" disabled title="No PRs removed from the board">No removed PRs</button>'));
  }

  // renderNotes draws the notes under the bar: why the last read failed, then the answer's own (the
  // last fetch's failure, more PRs than fetched). Teams unknown is no banner: a quiet line with the
  // filters, Teams unknown · Set up…, which opens Settings.
  function renderNotes() {
    const notes = st.error && st.answer ? [{ tone: 'bad', text: `Cannot update the reviews: ${st.error}` }] : [];
    const own = st.answer ? ru.notesOf(st.answer) : [], teams = own.find(n => n.kind === 'teams');
    notes.push(...own.filter(n => n !== teams));
    st.parts.teamsnote.classList.toggle('hidden', !teams);
    patch(st.parts.teamsnote, teams ? `<span title="${h(teams.text)}">Teams unknown</span><span class="bd-sep">·</span><button type="button" class="rb-link" data-rb="setup" title="${h(teams.text)} Opens Settings, Connections.">Set up…</button>` : '');
    patch(st.parts.notes, notes.map(n => `<div class="rb-note" data-tone="${n.tone}">${h(n.text)}` +
      (n.link ? ` <a class="rb-link hit" href="${h(n.link.href)}" target="_blank" rel="noopener">${h(n.link.text)}</a>` : '') + '</div>').join(''));
  }

  // morph draws html into el keeping the nodes it already has, as the Board does (patchList): the
  // lanes, the rows, their lanes and lane bodies stay and are drawn into in turn, each part matched
  // by its key (partKey); a card or any other part that changed is replaced, one that did not is left
  // be; the ghosts CB.motion leaves stay until they go.
  const PARTS = [['rb-lane', e => 'lane:' + e.dataset.lane], ['rb-row', e => 'row:' + e.dataset.row], ['rb-row-lanes', () => 'row-lanes'], ['lane-body', () => 'body'],
    ['lane-strip', () => 'strip'], ['lane-head', () => 'head'], ['rb-row-head', () => 'row-head'], ['rb-card', e => 'card:' + e.dataset.id], ['lane-empty', () => 'empty'], ['rb-empty', () => 'rb-empty'], ['rb-wait', () => 'wait']];
  const DRAWN_INTO = new Set(['rb-lane', 'rb-row', 'rb-row-lanes', 'lane-body']);
  const partOf = e => PARTS.find(([c]) => e.classList.contains(c));
  const partKey = e => { const p = partOf(e); return p ? p[1](e) : ''; };
  function morph(el, html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    morphKids(el, [...t.content.children]);
  }
  function morphKids(el, fresh) {
    const ghost = c => c.classList.contains('mo-ghost');
    const old = new Map([...el.children].filter(c => !ghost(c) && partKey(c)).map(c => [partKey(c), c]));
    const kept = new Set();
    let prev = null;
    for (const f of fresh) {
      const was = partKey(f) && old.get(partKey(f));
      let node = f;
      if (was && was.tagName === f.tagName) {
        node = was;
        if (DRAWN_INTO.has(partOf(f)[0])) {
          // a lane body's style is CB.motion's while a ghost leaves it
          for (const a of [...was.attributes]) if (!f.hasAttribute(a.name) && a.name !== 'style') was.removeAttribute(a.name);
          for (const a of [...f.attributes]) if (was.getAttribute(a.name) !== a.value) was.setAttribute(a.name, a.value);
          morphKids(was, [...f.children]);
        } else if (was.outerHTML !== f.outerHTML) node = f;
        old.delete(partKey(f));
      }
      const at = prev ? prev.nextElementSibling : el.firstElementChild;
      if (node !== at) el.insertBefore(node, at);
      if (node !== was && was) was.remove();
      kept.add(node);
      prev = node;
    }
    for (const c of [...el.children]) if (!kept.has(c) && !ghost(c)) c.remove();
    for (const n of [...el.childNodes]) if (n.nodeType === Node.TEXT_NODE) n.remove();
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
  // that unfolds it, an empty one's tooltip saying why it is empty), else its head (mark, name, count, Collapse) over its cards or its hint, which
  // says the filters hide them while the search box, CI or Unreviewed narrows the board.
  function laneHTML(l, a, now, narrow) {
    const hint = narrow ? 'Nothing here matches the filters.' : l.hint;
    const body = l.cards.length ? l.cards.map(c => cardHTML(c, a, now)).join('') : hint ? `<div class="lane-empty">${h(hint)}</div>` : '';
    return `<section class="lane rb-lane${l.folded ? ' folded' : ''}" data-lane="${l.id}" role="listitem" aria-label="${h(`${l.name}, ${plural(l.count, 'card')}`)}">` +
      `<button type="button" class="lane-strip" data-rb="unfold" data-lane="${l.id}" title="${h(l.count || !hint ? `Show ${l.name}` : `${l.name}: ${hint} Click to show the lane.`)}"><span class="ls-pin"><span class="lane-mark"></span>` +
      `<span class="ls-name">${h(l.name)}</span><span class="ls-count">${l.count}</span></span></button>` +
      `<div class="lane-head"><span class="lane-mark"></span><span class="lane-name" role="heading" aria-level="2">${h(l.name)}</span><span class="lane-count">${l.count}</span><span class="spacer"></span>` +
      `<button type="button" class="lane-fold" data-rb="fold" data-lane="${l.id}" title="Collapse ${h(l.name)}" aria-label="Collapse ${h(l.name)}">${ICON.fold}</button></div>` +
      `<div class="lane-body">${l.folded ? '' : body}</div></section>`;
  }

  // cardHTML is a card: its summary (a lone PR's title), its team and authors, a row per PR, then its
  // key (left out where it would repeat a lone PR's row) with its oldest PR's age, or when it merged, the Slack message its PRs came from, and
  // its actions.
  function cardHTML(c, a, now) {
    if (c.slackAdd) return slackCardHTML(c);
    const add = u.addOf(addsShown(), c.prs.map(p => p.url));
    const title = c.summary || c.name, busy = st.busy.get(c.id) || '';
    const meta = [c.team && (c.team.name || c.team.id), c.authors.join(', ')].filter(Boolean).join(' · ');
    const closed = c.prs.length && c.prs.every(p => p.closed && !p.merged);
    const when = c.lane === 'merged' ? `<span class="rb-age" title="${h(paneutil.stamp(c.merged))}">${h(closed ? `closed ${paneutil.when(Math.min(Date.parse(c.merged), now), now)}` : u.mergedText(c.merged, now))}</span>`
      : `<span class="rb-age" data-tone="${ru.ageTone(c.created, now)}" title="${h(`Its oldest PR opened ${paneutil.stamp(c.created)}`)}">${h(ru.ageText(c.created, now))}</span>`;
    // Run reviewer and Open keep their place on the card, off with why, while it has no review
    // workspace yet or an add holds it (w127e)
    const held = add ? addWords(add) : '';
    const open = c.space
      ? `<button type="button" class="tbtn sm rb-act" data-rb="open" aria-label="Open" title="${h(held || u.spaceTip(c, a, st.prefs.card))}"${held ? ' disabled' : ''}>${ICON.space}<span class="bd-label">Open</span></button>`
      : `<button type="button" class="tbtn sm rb-act" data-rb="open" aria-label="Open review workspace" title="${h(held || u.spaceTip(c, a, st.prefs.card))}"${busy === 'open' || held ? ' disabled' : ''}>` +
        `${busy === 'open' ? '<span class="ld-spin"></span><span class="bd-label">Opening…</span>' : `${ICON.space}<span class="bd-label">Open review workspace</span>`}</button>`;
    const run = c.review ? `<button type="button" class="tbtn sm rb-act" data-rb="run" aria-label="Run reviewer" title="${h(held || `Claude reviews the PRs in a terminal at the space's root (${wbprofile.opLabel('reviewPrs')})`)}"${busy === 'run' || held ? ' disabled' : ''}>` +
      `${busy === 'run' ? '<span class="ld-spin"></span>' : ICON.run}<span class="bd-label">Run reviewer</span></button>`
      : `<button type="button" class="tbtn sm rb-act" data-rb="run" aria-label="Run reviewer" disabled title="${h(held || 'No review workspace yet: open the review workspace first')}">${ICON.run}<span class="bd-label">Run reviewer</span></button>`;
    const lane = id => (u.LANES.find(l => l.id === id) || {}).name || id;
    const moved = c.placed ? `<span class="rb-moved" title="${h(`You moved it here; it goes back to ${lane(c.auto)} once a PR of it changes, or with Return to ${lane(c.auto)} in its menu`)}">moved</span>` : '';
    const slack = c.slack ? `<a class="rb-slack" href="${h(c.slack)}" target="_blank" rel="noopener" title="Open the Slack message its PRs came from" aria-label="Open the Slack message">${ICON.slack}<span>Slack</span></a>` : '';
    const drags = c.lane !== 'merged' && !c.gone && !add;
    // a lone PR's card is named by that PR, which its row says already
    const lone = !c.key && c.prs.length === 1 && c.name === `${ru.shortRepo(c.prs[0].repo)}#${c.prs[0].number}`;
    const adding = add ? ` data-add="${add.state}"${add.state === 'failed' ? '' : ' aria-busy="true"'}` : '';
    return `<article class="bcard rb-card${c.gone ? ' rb-gone' : ''}${c.placed ? ' rb-placed' : ''}" data-id="rb:${h(c.id)}" data-lane="${c.lane}" tabindex="0" draggable="${drags}"${adding} aria-label="${h(`${c.name}: ${title}${c.gone ? ', removed' : ''}${c.placed ? ', moved here by hand' : ''}${add ? `, ${addWords(add)}` : ''}`)}">` +
      `<button type="button" class="bc-more" data-rb="menu" title="${h(c.gone ? 'Open on GitHub, copy the links, restore to the review board' : 'Open on GitHub, copy the links, keep on or remove from the review board')}" aria-label="${h(`${c.name}'s menu`)}">${ICON.more}</button>` +
      `<div class="bc-title wclip" title="${h(title)}">${h(title)}</div>${meta ? `<div class="bc-meta" title="${h(meta)}">${h(meta)}</div>` : ''}` +
      `<ul class="rb-prs">${c.prs.map(pr => prHTML(pr, now, c)).join('')}</ul>` + (add && add.state === 'failed' ? addFailHTML(add) : '') +
      `<div class="bc-foot"><span class="bc-id"><span class="bc-key${lone ? ' rb-dup' : ''}" title="${h(c.key ? `${c.key}: ${c.summary}` : c.name)}">${h(c.name)}</span>${add ? '' : when}${moved}${slack}</span>` +
      `${add ? addLineHTML(add) : ''}<span class="bc-marks">${run}${open}</span></div></article>`;
  }

  // addWords say how a card an add holds stands: its PRs being read, its review starting, or why it stopped.
  function addWords(add) {
    if (add.state === 'failed') return add.error ? u.addError(add) : 'it stopped';
    if (add.state === 'starting') return add.step === 'run' ? 'Starting the reviewer…' : 'Starting the review…';
    const n = Object.values(add.prs).filter(x => x === 'reading').length;
    return n ? `Reading ${plural(n, 'PR')}…` : add.start ? 'Starting the review…' : 'Reading the PRs…';
  }

  // addLineHTML is the job line in a card's foot while its add runs: the spinner and what it does,
  // never a button to press.
  const addLineHTML = add => (add.state === 'failed' ? '' : `<span class="rb-adding" role="status"><span class="ld-spin" aria-hidden="true"></span><span>${h(addWords(add))}</span></span>`);

  // addFailHTML is why an add stopped on its card, with Retry and Remove.
  const addFailHTML = add => `<div class="rb-addfail" role="alert"><div class="rb-addwhy" data-tone="bad">${h(addWords(add))}</div>` +
    '<div class="rb-addacts"><button type="button" class="tbtn sm" data-rb="add-retry" title="Runs what stopped again">Retry</button>' +
    '<button type="button" class="tbtn sm" data-rb="add-remove" title="Takes the card off the board, with Undo for 5 seconds">Remove</button></div></div>';

  // slackCardHTML is the card of a Slack thread an add reads: its rows barred until its PRs are known,
  // or why its read failed, with Retry and Remove.
  function slackCardHTML(c) {
    const x = c.slackAdd, failed = x.state === 'failed';
    const why = failed ? u.slackFailure({ ok: false, json: { error: x.error, mcp: x.mcp }, text: x.error }) : '';
    const slack = `<a class="rb-slack" href="${h(x.link)}" target="_blank" rel="noopener" title="Open the Slack message" aria-label="Open the Slack message">${ICON.slack}<span>Slack</span></a>`;
    return `<article class="bcard rb-card rb-addslack" data-id="rb:${h(c.id)}" data-lane="toreview" tabindex="0" draggable="false" data-add="${failed ? 'failed' : 'reading'}"${failed ? '' : ' aria-busy="true"'} aria-label="${h(failed ? `The Slack thread: ${why}` : 'Reading the Slack thread')}">` +
      `<div class="bc-title wclip">${h(c.summary)}</div>` +
      (failed ? addFailHTML({ state: 'failed', error: why }) : `<div class="rb-prs">${paneutil.skeleton(2)}</div>`) +
      `<div class="bc-foot"><span class="bc-id">${slack}</span>${failed ? '' : '<span class="rb-adding" role="status"><span class="ld-spin" aria-hidden="true"></span><span>Reading the thread…</span></span>'}</div></article>`;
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

  // prHTML is a PR's row, two lines that never wrap apart: repo#n to GitHub, its sub-task on a
  // parent's card, draft and its size; under them, from the ref's edge, its checks, its other reviews
  // and where your review stands, or, merged or closed, so and when.
  function prHTML(pr, now, c) {
    if (pr.adding) return addPRHTML(pr);
    const ci = ru.ciOf(pr), chip = pr.state === 'merged' ? null : ru.reviewChip(pr, now), ref = `${ru.shortRepo(pr.repo)}#${pr.number}`;
    const sub = pr.key && c.key && pr.key !== c.key ? `<span class="rb-sub" title="${h(`${pr.key}: ${(pr.ticket && pr.ticket.summary) || pr.title}`)}">${h(pr.key)}</span>` : '';
    return `<li class="rb-pr" data-state="${pr.state}"><span class="rb-pr-top"><a class="rb-ref" href="${h(pr.url)}" target="_blank" rel="noopener" data-url="${h(pr.url)}" title="${h(`${pr.repo}#${pr.number}: ${pr.title}`)}">${h(ref)}</a>${sub}` +
      (pr.draft ? '<span class="rb-draftmark">draft</span>' : '') +
      `<span class="rb-size" title="${h(`${pr.files || 0} files, ${pr.additions || 0} lines added, ${pr.deletions || 0} deleted`)}"><span class="rb-add">+${+pr.additions || 0}</span><span class="rb-del">-${+pr.deletions || 0}</span></span></span>` +
      '<span class="rb-pr-state">' + (pr.state === 'merged' ? goneHTML(pr, now) + reviewersHTML(pr)
        : `<span class="rb-ci" data-tone="${ci.tone}" title="${h(ci.text)}" role="img" aria-label="${h(ci.text)}"></span>` + reviewersHTML(pr) +
          (chip ? `<span class="dash-chip${chip.tone ? ' ' + chip.tone : ''}" title="${h(chip.tip)}">${h(chip.text)}</span>` : '')) + '</span></li>';
  }

  // addPRHTML is the row of a PR an add has not read: repo#n to GitHub, bars where its size and state
  // go while it is read, else why it has none.
  function addPRHTML(pr) {
    const ref = `${ru.shortRepo(pr.repo)}#${pr.number}`, link = `<a class="rb-ref" href="${h(pr.url)}" target="_blank" rel="noopener" data-url="${h(pr.url)}" title="${h(pr.url)}">${h(ref)}</a>`;
    const why = pr.adding === 'missing' ? 'Not found on GitHub · added as a link' : pr.adding === 'failed' ? 'GitHub did not answer' : '';
    return why ? `<li class="rb-pr rb-pr-add" data-adding="${pr.adding}"><span class="rb-pr-top">${link}</span><span class="rb-pr-state"><span class="rb-addnote">${h(why)}</span></span></li>`
      : `<li class="rb-pr rb-pr-add" data-adding="${h(pr.adding)}" aria-busy="true"><span class="rb-pr-top">${link}<span class="rb-size pa-skl" aria-hidden="true"><i></i></span></span>` +
        '<span class="rb-pr-state pa-skl" aria-hidden="true"><i></i></span></li>';
  }

  // goneHTML says a PR merged, or closed without merging, and how long ago; a merged PR of the
  // ticket you did not review, or one a space holds, says that too.
  function goneHTML(pr, now) {
    const closed = !!pr.closed && !pr.merged, t = closed ? pr.closed : pr.merged || pr.updated;
    const why = pr.by === 'ticket' ? ', a PR of the ticket you did not review' : pr.by === 'space' ? ', still held by a review space' : '';
    return `<span class="rb-gonemark" data-kind="${closed ? 'closed' : 'merged'}" title="${h(`${closed ? 'Closed without merging' : 'Merged'} ${paneutil.stamp(t)}${why}`)}">${closed ? 'closed' : 'merged'}</span>` +
      `<span class="rb-merged">${h(ru.ageText(t, now))}</span>`;
  }

  // ---- actions

  const cardOf = node => {
    const n = node && node.closest('.rb-card'), id = n ? n.dataset.id.slice(3) : '';
    for (const l of st.lanes) { const c = l.cards.find(x => x.id === id); if (c) return c; }
    return null;
  };

  // foldLane folds a lane to a strip or unfolds it, as the store keeps it: by hand, so that an empty
  // lane opened stays open and a full one folded stays folded.
  function foldLane(id, folded) {
    st.folds = { ...st.folds };
    st.folds[id] = !!folded;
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

  // showFilters opens or shuts the filters a narrow header keeps behind its Filters button; a press
  // outside them or Esc shuts them. Open, they keep inside the window (placeFilters), placed again each
  // time the bar fits itself to its room (fitBar), as the window or the Board resizes.
  function showFilters(open) {
    st.parts.filters.classList.toggle('open', open);
    st.parts.fbtn.setAttribute('aria-expanded', String(open));
    document.removeEventListener('pointerdown', outsideFilters, true);
    document.removeEventListener('keydown', escFilters, true);
    if (open) { document.addEventListener('pointerdown', outsideFilters, true); document.addEventListener('keydown', escFilters, true); }
    placeFilters();
  }
  // placeFilters keeps the open popover inside the room it is drawn in (filtersRoom): moved left by as
  // much as it reaches past the room's right edge, never past its left one, and no taller than the room
  // below its top, its choices scrolling inside it (shut, or laid out in the bar's row, it has no box).
  const FILTERS_EDGE = 8;
  function placeFilters() {
    const pop = st.parts.filters.querySelector('.rb-fpop');
    pop.style.left = pop.style.maxHeight = '';
    const r = pop.getBoundingClientRect(), room = filtersRoom(pop), over = r.right - (room.right - FILTERS_EDGE);
    if (over > 0) pop.style.left = `${-Math.max(0, Math.min(over, r.left - (room.left + FILTERS_EDGE)))}px`;
    if (r.bottom > room.bottom - FILTERS_EDGE) pop.style.maxHeight = `${Math.max(0, room.bottom - FILTERS_EDGE - r.top)}px`;
  }
  // filtersRoom is the window less what clips the popover: the inside of each box around it that does
  // not let its content overflow (the Board's scroller, the app).
  function filtersRoom(pop) {
    const room = { left: 0, right: innerWidth, bottom: innerHeight };
    for (let p = pop.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const b = p.getBoundingClientRect(), left = b.left + p.clientLeft, top = b.top + p.clientTop;
      Object.assign(room, { left: Math.max(room.left, left), right: Math.min(room.right, left + p.clientWidth), bottom: Math.min(room.bottom, top + p.clientHeight) });
    }
    return room;
  }
  function outsideFilters(e) { if (!st.parts.filters.contains(e.target)) showFilters(false); }
  function escFilters(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); showFilters(false); st.parts.fbtn.focus(); } }

  const ACTIONS = {
    filters: () => showFilters(!st.parts.filters.classList.contains('open')),
    refresh: () => refresh(),
    setup: () => { showFilters(false); if (CB.settings && CB.settings.open) CB.settings.open('connections'); },
    add: () => addPRs(),
    cleanup: () => cleanupDialog(),
    retry: () => { st.error = ''; load(); },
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
    'add-retry': b => { const c = cardOf(b), x = c && (c.slackAdd ? { id: c.slackAdd.id, index: null } : u.addOf(addsShown(), c.prs.map(p => p.url))); if (x) retryAdd(x.id, x.index); },
    'add-remove': b => { const c = cardOf(b); if (c) removeAdd(c); },
  };

  // onClick runs a control's action. A click elsewhere on a card does nothing: the Board's own
  // handler sees its rb: id and leaves it be.
  function onClick(e) {
    if (e.target.closest('.rb-wait [data-pa="retry"]')) { e.preventDefault(); ACTIONS.retry(); return; }
    const b = e.target.closest('[data-rb]');
    if (!b && !e.target.closest('a, button, input')) { const c = cardOf(e.target); if (c) { e.stopPropagation(); clickCard(c); } return; }
    if (!b || !(st.page.contains(b) || st.parts.bar.contains(b)) || b.tagName === 'INPUT' || b.disabled) return;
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
  // clears the search and CI. Enter on a card does what its click does: its space, else its request
  // page, never making a space; the context menu key and Shift+F10 its menu; the Board's handler, which would act on its own cards,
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
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); clickCard(c); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); e.stopPropagation(); cardMenu(c, card.querySelector('.bc-more')); }
  }

  // cardMenu is a card's menu: its space's Open or Open review workspace, Start review…, Run reviewer,
  // Move to ▸ each lane it can go to and Return to the lane GitHub puts it in once moved, each PR on
  // GitHub, Copy links, Open Slack Message for a card of a Slack message, then Keep on review board for
  // a card a team chip brings, and Remove from review board, or Restore to review board for one
  // removed.
  function cardMenu(c, anchor) {
    if (!CB.menu || typeof CB.menu.openAt !== 'function' || c.slackAdd) return;
    const gh = pr => () => { window.open(pr.url, '_blank', 'noopener'); };
    const ref = pr => `${ru.shortRepo(pr.repo)}#${pr.number}`;
    const moves = u.LANES.map(l => ({ l, rule: u.dropRule(c, l.id) })).filter(x => x.rule && !x.rule.refuse);
    // a row the card's state rules out keeps its place, off, why its second line (w127e)
    const offRow = (label, why) => ({ label, disabled: true, desc: why, title: why }), lane = id => (u.LANES.find(l => l.id === id) || {}).name || '';
    const startWhy = c.space ? 'Its review workspace exists: Open it' : c.gone ? 'Removed from the board: restore it first' : c.lane === 'merged' ? 'Its PRs merged: nothing to review' : '';
    const track = u.trackState(c, { tracked: st.tracked });
    const keepWhy = c.gone ? 'Removed from the board: restore it first' : track === 'tracked' ? 'Already kept on the board' : track !== 'team' ? 'On the board for you already: no team chip brought it' : '';
    CB.menu.openAt(anchor, [
      { label: c.space ? 'Open' : 'Open review workspace', action: () => openCard(c) },
      startWhy ? offRow('Start review…', startWhy) : { label: 'Start review…', action: () => startReview(c) },
      c.review ? { label: 'Run reviewer', action: () => runReviewer(c) } : offRow('Run reviewer', 'No review workspace yet: open the review workspace first'),
      '-',
      moves.length ? { label: 'Move to', items: moves.map(({ l, rule }) => ({ label: rule.act === 'start' ? `${l.name}: Start Review…` : l.name, action: () => perform(rule, c, l.id) })) } : offRow('Move to', c.gone ? 'Removed from the board: restore it first' : 'No lane it can go to now'),
      c.placed ? { label: `Return to ${lane(c.auto)}`, action: () => returnCard(c) } : offRow(`Return to ${lane(c.lane)}`, 'Not moved by hand: it is in the lane GitHub puts it in'),
      '-',
      c.prs.length === 1 ? { label: `Open ${ref(c.prs[0])} on GitHub`, action: gh(c.prs[0]) }
        : { label: 'Open on GitHub', items: c.prs.map(pr => ({ label: ref(pr), action: gh(pr) })) },
      { label: c.prs.length === 1 ? 'Copy link' : 'Copy links', action: () => copyLinks(c) },
      { label: 'Open Slack message', hidden: !c.slack, action: () => { window.open(c.slack, '_blank', 'noopener'); } },
      '-',
      keepWhy ? offRow('Keep on Review board', keepWhy) : { label: 'Keep on Review board', action: () => keepOn(c) },
      c.gone ? { label: 'Restore to Review board', action: () => restore(c) } : { label: 'Remove from Review board', action: () => remove(c) },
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
  // clickCard brings back the dialog of the add a card is in while it runs or stopped (its job's Open,
  // CB.jobs.open), else opens the card's space, else its request page.
  function clickCard(c) {
    const x = c.slackAdd ? { id: c.slackAdd.id } : u.addOf(addsShown(), c.prs.map(p => p.url));
    const a = x && list(st.adds.answer && st.adds.answer.adds).find(y => y.id === x.id);
    if (a && a.record && CB.jobs) { if (!CB.jobs.open(a.record)) showAdd({ id: a.record }); return; }
    if (c.space) showSpace(c.space.path);
    else if (CB.reviewFlow && CB.reviewFlow.openRequest) CB.reviewFlow.openRequest(c);
  }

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
      CB.notify.fail({ text: `Cannot open ${c.name}'s review space: ${why}` });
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

  // startReview shows Open review workspace (askspace.js) filled with a card's review space: its key,
  // a no-ticket key for a card of none, and its PRs; it starts the reviewer as it opens unless unticked.
  function startReview(c) {
    if (!CB.askSpace || typeof CB.askSpace.openReview !== 'function') { toast('Review spaces need the terminals, which are off here'); return; }
    CB.askSpace.openReview(u.startRequest(c, st.answer, st.prefs.card));
  }

  const cardEl = el => (el && el.closest ? el.closest('.rb-card') : null);
  const laneEl = el => (el && el.closest ? el.closest('.rb-lane') : null);
  const DROP_WORDS = { start: 'Start review', place: 'Move here' };

  // markTargets marks each lane with what a drop of the dragged card there does: its words in its
  // head, in its count's place, refused, or nothing (dimmed), as the Implementation board's lanes do.
  function markTargets() {
    for (const l of st.parts.lanes.querySelectorAll('.rb-lane')) {
      const rule = u.dropRule(st.drag.card, l.dataset.lane);
      l.classList.toggle('drop-ok', !!rule && !rule.refuse);
      l.classList.toggle('drop-refused', !!rule && !!rule.refuse);
      l.classList.toggle('drop-no', !rule && l.dataset.lane !== st.drag.card.lane);
      const words = rule ? (rule.refuse ? 'Merges happen on GitHub' : DROP_WORDS[rule.act]) : '';
      for (const part of l.querySelectorAll('.lane-head, .ls-pin')) part.dataset.drop = words;
      // a folded lane says it in its strip's tooltip alone, never as a label over the lanes beside it (Z5-10)
      const strip = l.classList.contains('folded') && words && l.querySelector('.lane-strip');
      if (strip) { if (!('dropTitle' in strip.dataset)) strip.dataset.dropTitle = strip.title; strip.title = words; }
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
      for (const strip of l.querySelectorAll('[data-drop-title]')) { strip.title = strip.dataset.dropTitle; delete strip.dataset.dropTitle; }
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

  // showOnBoard shows the board in Review mode, as Show on Board of a toast away from it does.
  function showOnBoard() {
    if (CB.ws && typeof CB.ws.showDashboard === 'function') CB.ws.showDashboard();
    if (CB.dash && typeof CB.dash.setBoardMode === 'function') CB.dash.setBoardMode(u.REVIEW);
  }
  // said toasts what happened on the board; away from it (a workspace, or a top view over the
  // Dashboard), the toast offers Show on Board, as what a dialog opened there did leaves that in front.
  const seen = () => shown() && st.page.getClientRects().length > 0;
  const said = msg => (seen() ? toast(msg) : CB.notify.result({ text: msg, go: { label: 'Show on Board', run: showOnBoard } }));
  // readUnseen reads the list once for a dialog opened away from the board, which stays hidden.
  function readUnseen() { if (!shown() && !st.answer && !st.loading && github()) load(); }

  // modalShown reports whether a dialog shows; one closed may stay in the page, hidden (the artifacts').
  const modalShown = () => [...document.querySelectorAll('.modal')].some(m => m.getClientRects().length > 0);

  // addPasted puts the PRs a pasted message links on the board, a card per ticket it announces
  // (reviewboardutil.pastesOf, addPaste), the Slack link with each for one Add Slack PRs read.
  function addPasted(groups, slack = '') {
    keepPasted(groups.reduce((pasted, p) => u.addPaste(pasted, slack ? { ...p, slack } : p), st.pasted));
    st.extra.at = 0;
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

  // WHY_NO_START is why Add & start review cannot start a review here, '' when it can.
  const whyNoStart = () => (!CB.askSpace || typeof CB.askSpace.startReview !== 'function' ? 'Starting a review needs the terminals, which are off here: Add only adds the cards'
    : !wbprofile.feature('github') ? 'Starting a review needs GitHub, which is off: turn it on in Settings. Add only adds the cards' : '');

  // prName is a pull request's short name, repo#N, of its GitHub link.
  const prName = url => { const x = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(url); return x ? `${x[1]}#${x[2]}` : url.replace('https://github.com/', ''); };

  // foundHTML is the tick list of what Add PRs… found in a message: a row per pull request, named
  // repo#N with its title, and under it, once GitHub answered (rows, its rows by link in lower case),
  // its card's key where cards differ, author, state, size and CI; a row GitHub has no row for says its
  // card's key and title instead, over a second line saying so (missed: GitHub did not answer), so
  // that it lands at its skeleton's height. off are the links unticked. A row still being read
  // (waiting) is a read row's two lines with bars where GitHub's words go, so that its answer lands in
  // place; while every row is, the list says Reading the pull requests…, and from 3s (still) Still
  // reading… under it. wait is the line's data-wait: all hides the whole list and bars its bars alone,
  // through the quiet start (READ_AFTER), their room kept. A PR of yours (u.isYoursRow) is not for
  // review: its tick off and disabled, its second line saying so, with Open where its ticket's
  // workspace is (pathOf); it is no card, nor added.
  function foundHTML(groups, off, rows = new Map(), { waiting = () => false, still = false, wait = '', missed = false, pathOf = () => '' } = {}) {
    const { n, cards } = u.foundCounts(groups, rows), keyed = groups.length > 1;
    const facts = (p, f) => [keyed && p.key ? `<span class="rb-fk">${h(p.key)}</span>` : '', f.author ? `<span class="rb-fa">${h(f.author)}</span>` : '',
      `<span class="rb-fs" data-state="${f.state}">${f.state}</span>`, `<span class="rb-fz"><span class="rb-add">+${f.add}</span> <span class="rb-del">−${f.del}</span></span>`,
      `<span class="rb-fci" data-tone="${f.ciTone}">${h(f.ci)}</span>`].filter(Boolean).join(' <i aria-hidden="true">·</i> ');
    const urls = groups.flatMap(p => p.urls), reading = urls.every(waiting);
    const row = (p, url) => {
      const f = u.prFacts(rows.get(url.toLowerCase())), card = [p.key, p.title].filter(Boolean).join(' ');
      if (!f && waiting(url)) {
        return `<div class="rb-fw" data-k="pr:${h(url)}"><label class="wm-ck rb-found rb-read rb-wait" data-url="${h(url)}"><input type="checkbox"${off.has(url) ? '' : ' checked'}>` +
          `<span class="wm-ckt"><span class="rb-f1">${CB.icon ? CB.icon('pr', 14) : ''}<b>${h(prName(url))}</b><span class="wm-t pa-skl" aria-hidden="true"><i></i></span></span>` +
          '<small class="rb-f2 pa-skl" aria-hidden="true"><i></i></small></span></label></div>';
      }
      const none = `<span class="rb-fnone">${missed ? 'No details from GitHub' : 'Not found on GitHub'} <i aria-hidden="true">·</i> added as a link</span>`;
      const got = rows.get(url.toLowerCase()), yours = u.isYoursRow(got), path = yours ? pathOf((got && got.key) || p.key) : '';
      const second = yours ? `<span class="rb-fyours">${h(u.YOURS)}</span>${path ? ` <i aria-hidden="true">·</i> <button type="button" class="rb-fopen" data-pa="open" data-path="${h(path)}" title="${h(`Goes to ${String((got && got.key) || p.key).toUpperCase()}'s workspace`)}">Open</button>` : ' <i aria-hidden="true">·</i> <button type="button" class="rb-fopen" data-pa="open" disabled title="No workspace for this ticket here">Open</button>'}`
        : f ? facts(p, f) : none;
      return `<div class="rb-fw" data-k="pr:${h(url)}"><label class="wm-ck rb-found rb-read${f ? '' : ' rb-none'}${yours ? ' rb-yours' : ''}" data-url="${h(url)}"${yours ? ` title="${h(u.YOURS)}"` : ''}><input type="checkbox"${yours ? ' disabled' : off.has(url) ? '' : ' checked'}>` +
        `<span class="wm-ckt"><span class="rb-f1">${CB.icon ? CB.icon('pr', 14) : ''}<b>${h(prName(url))}</b><span class="wm-t wclip">${h((f && f.title) || card || 'The card takes its name')}</span></span>` +
        `<small class="rb-f2 wclip">${second}</small></span></label></div>`;
    };
    const head = reading ? 'Reading the pull requests…' : `Found<span class="wm-r">${n} pull request${n === 1 ? '' : 's'} · ${cards} card${cards === 1 ? '' : 's'}</span>`;
    return `<div class="rb-rl" data-k="found"${wait ? ` data-wait="${wait}"` : ''}${reading ? ' aria-busy="true"' : ''}><div class="wm-lbl">${head}</div>` +
      `<div class="wm-cks" data-wm-fit="rows">${groups.map(p => p.urls.map(url => row(p, url)).join('')).join('')}</div>` +
      (still && urls.some(waiting) ? '<div class="wm-hint rb-still" role="status">Still reading…</div>' : '') + '</div>';
  }

  // READ_AFTER and READ_STILL are the loading contract of what Add PRs… reads (D-help-1): nothing for
  // 300ms from the paste, then the skeleton, then "Still reading…" at 3s; a failed read says why, with
  // Try again.
  const READ_AFTER = 300, READ_STILL = 3000;

  // addPRs shows Add PRs…, which is Add Slack PRs… too: one box that takes a message announcing PRs,
  // PR links or a Slack message's link (text, a paste's). What lands in it is read at once, 300ms after
  // the last change (readFor): a Slack link by the server (POST /api/reviews/slack), then the PRs by
  // GitHub (GET /api/prs/reviews/extra), listed as a tick list, a row per pull request with its title,
  // author, state, size and CI, a PR unticked left out. Neither button waits for that read: Add &
  // start review (⌘↵, with the optional guidance for the reviewer the review space keeps) and Add only
  // (⇧⌘↵) close the dialog as soon as what the box holds parses, a Slack link or PR links, and hand it
  // to the server as an add (submitAdd), whose cards the board draws as they fill in; text with neither
  // says so in the dialog, which stays. An answer that comes after it closed is dropped. It opens over
  // whatever shows, a workspace as the board, and leaves it there (said). It is always a fresh form:
  // while an add runs, one line on top says so, "Adding 3 PRs… · Show", whose Show brings that add's
  // dialog back (runLine).
  function addPRs(text = '') {
    readUnseen();
    const opener = document.activeElement;
    const m = addModal('<div class="rb-addrun hidden" role="status"></div><div class="rb-io">' +
      '<textarea id="rbPasteText" class="rb-paste-text wm-mono" rows="4" spellcheck="false" aria-label="A message, PR links or a Slack link" placeholder="[KEY-123]: What it does&#10;Repo: https://github.com/OWNER/REPO/pull/N&#10;or a Slack message link"></textarea>' +
      '<div class="rb-paste-read" aria-live="polite"></div>' +
      '<div class="rb-rl rb-run-l hidden"><label class="wm-ck wm-one rb-run-row hidden" title="Claude reviews the pull requests in a terminal of the review space once it opens"><input type="checkbox" class="rb-run" checked><span class="wm-ckt">Run the reviewer as it opens</span></label>' +
      `<textarea class="rb-guide" rows="1" spellcheck="true" aria-label="Guidance for the reviewer, optional" title="${h('Add & start review gives it to the review agent, and the review space keeps it for every run of its reviewer, re-checks too')}" placeholder="Optional guidance for the reviewer, e.g. focus on the migration"></textarea></div></div>` +
      '<div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn add" disabled>Add only</button>' +
      `<button type="button" class="btn primary ok" disabled title="${h('Adds the cards and opens each ticket\'s review space at once, its pull requests fetched')}">Add &amp; start review</button></div>`);
    const back = document.getElementById('modalBack');
    const [box, read, ok, addOnly, runRow, runTick, guide] = ['.rb-paste-text', '.rb-paste-read', '.ok', '.add', '.rb-run-row', '.rb-run', '.rb-guide'].map(sel => m.querySelector(sel));
    const off = new Set();
    // toOk: the dialog opened on a message (a paste on the board): the keyboard goes to Add & start
    // review once it is on, unless something was typed
    // sending: the add is being handed over (submitAdd); refused: why the last hand-over was refused
    let groups = [], toOk = false, sending = false, refused = '';
    // rd is the read of what the box holds (readFor): its key (the Slack link, or the PR links), its
    // stage (quiet, reading, still), and once read its groups, GitHub's rows by link, the Slack link
    // and whether to react to it, why it failed, or why GitHub gave no rows (missed). Reads that
    // went are kept by key while the dialog shows, and seen holds every link a read answered for (its
    // row of GitHub, null for none), so a message edited keeps its list while the new links are read;
    // soon is the read waiting for the typing to stop.
    let rd = null, soon = 0;
    const kept = new Map(), seen = new Map();
    const close = () => {
      clearTimeout(soon);
      m.remove();
      if (!modalShown()) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
    const slackOf = () => (slackOn() ? u.slackLinkOf(box.value) : '');
    const keyOf = () => { const slack = slackOf(), urls = slack ? [] : u.pastesOf(box.value).flatMap(p => p.urls); return slack ? `slack ${slack}` : urls.length ? `prs ${urls.join(' ')}` : ''; };
    const current = () => (rd && rd.key === keyOf() ? rd : null);
    const pathOf = key => u.workspaceOf(CB.inventory ? CB.inventory.all() : [], key);
    const yours = url => u.isYoursRow(seen.get(url.toLowerCase()));
    const picked = () => groups.map(p => ({ ...p, urls: p.urls.filter(url => !off.has(url) && !yours(url)) })).filter(p => p.urls.length);
    const readRows = () => new Map([...seen].filter(([, row]) => row));
    // readFor reads what the box holds, the read of the same key kept reused; at is when it landed,
    // which the stages count from. It answers the read once done.
    function readFor(at = Date.now()) {
      clearTimeout(soon);
      const key = keyOf();
      if (!key) { rd = null; return Promise.resolve(null); }
      if (kept.has(key)) { rd = kept.get(key); return rd.promise || Promise.resolve(rd); }
      const me = { key, slack: slackOf(), text: box.value, stage: 'quiet', groups: null, rows: new Map(), link: '', react: false, failed: '', missed: '' };
      kept.set(key, me);
      rd = me;
      const stage = (name, ms) => setTimeout(() => { if (!me.promise) return; me.stage = name; if (rd === me && m.isConnected) show(); }, Math.max(0, ms));
      const timers = [stage('reading', at + READ_AFTER - Date.now()), stage('still', at + READ_STILL - Date.now())];
      me.promise = (async () => {
        if (me.slack) {
          const r = await request('reviews/slack', { link: me.slack });
          const got = r.ok && r.json && typeof r.json.text === 'string' ? u.pastesOf(r.json.text) : [];
          if (!got.length) { me.failed = u.slackFailure(r); return; }
          Object.assign(me, { groups: got, link: r.json.link || me.slack, react: !!r.json.react });
        } else me.groups = u.pastesOf(me.text);
        if (!github()) return;
        try {
          const x = await api('prs/reviews/extra', { urls: me.groups.flatMap(p => p.urls).join(',') });
          for (const row of list(x && x.prs)) if (row && row.url) me.rows.set(String(row.url).toLowerCase(), row);
          me.missed = (x && x.error) || '';
        } catch (err) { me.missed = err.message; }
      })().then(() => {
        for (const url of (me.groups || []).flatMap(p => p.urls)) seen.set(url.toLowerCase(), me.rows.get(url.toLowerCase()) || seen.get(url.toLowerCase()) || null);
        timers.forEach(clearTimeout);
        me.promise = null;
        if (me.failed) kept.delete(key);
        if (rd === me && m.isConnected) show();
        return me;
      });
      return me.promise;
    }
    let dressed = null;
    // can says something is there to add: a Slack link (one not read yet the add reads), or pull
    // requests ticked; the buttons wait for no read
    const can = () => { const r = current(); return sending ? false : slackOf() && !(r && r.groups && !r.failed) ? true : picked().length > 0; };
    // inFlight says what the box holds is still being read (its quiet start too): a Slack message, or
    // pull requests GitHub is asked about, whose rows wait for their words; the buttons do not.
    const inFlight = () => { const r = current(); return !!keyOf() && (!!slackOf() || github()) && (!r || !!r.promise); };
    const ready = () => {
      const none = !can();
      addOnly.disabled = none;
      ok.disabled = none || !!whyNoStart();
      fold(runRow, !(none || whyNoStart()));
      if (dressed) dressed.refresh();
    };
    // whyOff is the footer's reason while nothing can be added: none before anything is typed (the
    // hint under the box says what to paste), so an empty dialog never opens on a warning; none when
    // every PR is yours, which yoursLine says whole under what was found.
    const whyOff = () => (m.dataset.job || !box.value.trim() ? '' : !keyOf() ? 'No PR link in it' : !can() && !u.yoursWhy(groups, readRows()) ? 'Tick a pull request to add' : '');
    // detailsMissed is the footer's line while GitHub did not answer: the add reads them again
    const detailsMissed = () => { const r = current(); return !m.dataset.job && !!r && !r.promise && !!r.missed && picked().length > 0 ? 'Add without details' : ''; };
    const HINT = `Paste the message that announces the pull requests, ${slackOn() ? 'just their links, or a Slack message link' : 'or just their links'}.`;
    // noStart says in full, under what was found, why Add & start review is off while Add only works.
    const noStart = () => (whyNoStart() ? line('no-start', `<div class="wm-hint">${h(whyNoStart())}.</div>`) : '');
    // yoursLine says in full, under what was found, why neither button adds: every PR is yours (the
    // footer's line is too short to hold it whole).
    const yoursLine = rows => { const why = u.yoursWhy(groups, rows); return why ? line('yours', `<div class="wm-hint rb-yourswhy">${h(why)}</div>`) : ''; };
    const again = tip => `<div class="rb-again">${paneutil.btn('Try again', { act: 'retry', tip })}</div>`;
    // readingHTML is a Slack message's read under way: what it reads, the skeleton of its rows, and from
    // 3s "Still reading…"; through its quiet start (quiet) it keeps their room, drawing nothing
    const readingHTML = (slack, still, quiet) => line('reading', `<div class="wm-lbl">${slack ? 'Reading the thread…' : 'Reading the pull requests…'}</div>${paneutil.skeleton(2)}` +
      (still ? '<div class="wm-hint rb-still" role="status">Still reading…</div>' : ''), quiet ? 'all' : '');
    const show = () => {
      const slack = slackOf(), r = current();
      groups = slack ? (r && r.groups) || [] : u.pastesOf(box.value);
      // reading: what it holds is being read and nothing of it was before (a Slack message is read whole)
      const reading = !!keyOf() && (!r || !!r.promise) && (!!slack || !groups.some(p => p.urls.some(url => seen.has(url.toLowerCase()))));
      const rows = readRows();
      // the pull requests GitHub is being asked about: rows waiting for their words, through the quiet
      // start drawn as room alone
      const asking = !slack && inFlight(), quiet = !r || r.stage === 'quiet';
      const waiting = url => asking && !seen.has(url.toLowerCase());
      m.dataset.kind = slack ? 'slack' : 'paste';
      m.dataset.read = !keyOf() ? '' : r && !r.promise ? (r.failed ? 'failed' : 'read') : 'reading';
      paintRead((!box.value.trim() ? line('hint', `<div class="wm-hint">${h(HINT)}</div>`)
        : r && r.failed ? line('failed', `<div class="wm-hint" data-tone="bad">${h(r.failed)}</div>${again('Reads the message in Slack again now')}`)
        : reading && slack ? readingHTML(!!slack, !!r && r.stage === 'still', quiet)
        : groups.length ? foundHTML(groups, off, rows, { waiting, still: !!r && r.stage === 'still', wait: !asking || !quiet ? '' : reading ? 'all' : 'bars', missed: !!r && !!r.missed, pathOf })
          + (r && r.missed ? line('missed', `<div class="wm-hint">GitHub did not say more of them: ${h(r.missed)}</div>${again('Asks GitHub again now')}`) : '') + noStart() + yoursLine(rows)
        : '') + (refused ? line('refused', `<div class="wm-hint" data-tone="bad">${h(refused)}</div>`) : ''));
      ready();
      if (toOk && !ok.disabled && document.activeElement === box) { toOk = false; ok.focus({ preventScroll: true }); }
    };
    // paintRead writes what the dialog read under the box (MO-flows-6): a line or a pull request's row
    // (data-k) it did not show comes in by its height and one it no longer shows goes by its height,
    // so the rows below and the buttons slide (CB.motion enter and leave), a new list coming in as one.
    // A line (.rb-rl) holds the space above it, the box and the lines under it one block of the form
    // (.rb-io), so no gap of the form's jumps as a line comes or goes; the dialog's first paint
    // moves nothing, as fold, which shows or hides Run the reviewer the same way.
    let painted = false;
    const line = (k, html, wait = '') => `<div class="rb-rl" data-k="${k}"${wait ? ` data-wait="${wait}"` : ''}>${html}</div>`;
    function fold(row, on) {
      const l = row.closest('.rb-rl');
      if (on === !l.classList.contains('hidden')) return;
      if (!on && painted) { const ghost = l.cloneNode(true); l.after(ghost); CB.motion.leave(ghost); }
      for (const el of [l, row]) el.classList.toggle('hidden', !on);
      if (on && painted) CB.motion.enter(l);
    }
    let paintedHTML = null;
    function paintRead(html) {
      if (html === paintedHTML) return;
      paintedHTML = html;
      const keyed = () => [...read.querySelectorAll('[data-k]')].filter(e => !e.closest('.mo-ghost'));
      const was = keyed().map(el => ({ el, k: el.dataset.k, up: el.parentElement.closest('[data-k]'), at: [...el.parentElement.children].indexOf(el) }));
      // a line still going (an earlier paint's ghost) goes on where it was
      const going = [...read.children].map((el, at) => ({ el, at })).filter(g => g.el.classList.contains('mo-ghost'));
      read.innerHTML = html;
      for (const g of going) read.insertBefore(g.el, read.children[g.at] || null);
      if (!painted) return;
      const now = new Map(keyed().map(el => [el.dataset.k, el])), had = new Set(was.map(w => w.k));
      for (const [k, el] of now) {
        const up = el.parentElement.closest('[data-k]');
        if (!had.has(k) && (!up || had.has(up.dataset.k))) CB.motion.enter(el);
      }
      for (const w of was) {
        if (now.has(w.k) || (w.up && !now.has(w.up.dataset.k))) continue;
        const host = w.up ? now.get(w.up.dataset.k).querySelector('.wm-cks') : read;
        host.insertBefore(w.el, host.children[w.at] || null);
        CB.motion.leave(w.el);
      }
    }
    // add hands what the box holds to the server (submitAdd): a Slack thread the dialog read with the
    // PRs ticked, else its link to read; the PRs ticked of a message. Taken, the dialog becomes the
    // add's (watchAdd); refused, the form stays as it was, saying why; closed meanwhile, a refusal is
    // a toast (tellSubmit).
    const add = async start => {
      if (!can() || (start && whyNoStart())) return;
      const slack = slackOf(), r = current(), read = !!slack && !!r && !!r.groups && !r.failed;
      const go = slack && !read ? null : picked();
      if (go && !go.length) return;
      const run = runTick.checked, guidance = guide.value;
      sending = true;
      refused = '';
      box.readOnly = guide.readOnly = true;
      m.dataset.sending = '';
      ready();
      const res = await submitAdd({ slack: slack ? (read && r.link) || slack : '', groups: go, start, run, guidance, react: read && r.react });
      sending = false;
      delete m.dataset.sending;
      if (!m.isConnected) { tellSubmit(res); return; }
      if (res.id && res.record) { clearTimeout(soon); watchAdd(m, (CB.activity && CB.activity.all().find(x => x.id === res.record)) || { id: res.record }, { close, dressed }); return; }
      if (res.id) { close(); readAdds(); return; }
      if (res.said) { close(); said(res.said, 4000); return; }
      box.readOnly = guide.readOnly = false;
      refused = res.refused || '';
      show();
      box.focus({ preventScroll: true });
    };
    box.addEventListener('input', () => {
      toOk = false;
      refused = '';
      off.clear();
      clearTimeout(soon);
      const at = Date.now(), key = keyOf();
      rd = kept.get(key) || null;
      if (key && !rd) soon = setTimeout(() => readFor(at), READ_AFTER);
      show();
    });
    read.addEventListener('change', e => {
      const row = e.target.closest('.rb-found');
      if (!row) return;
      if (e.target.checked) off.delete(row.dataset.url); else off.add(row.dataset.url);
      ready();
    });
    read.addEventListener('click', e => {
      const open = e.target.closest('[data-pa="open"]');
      if (open) { e.preventDefault(); close(); if (CB.direct) CB.direct.toWorkspace(open.dataset.path); else CB.inventory.activate(open.dataset.path); return; }
      if (!e.target.closest('[data-pa="retry"]')) return;
      const r = current();
      if (r) kept.delete(r.key);
      readFor();
      show();
      box.focus();
    });
    ok.onclick = () => add(true);
    addOnly.onclick = () => add(false);
    m.querySelector('.cancel').onclick = close;
    back.onclick = close;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
    dressed = CB.modal.adopt(m, { size: 'm', icon: 'pr', sub: () => (m.dataset.job ? 'Review board' : `Review board · a message, PR links${slackOn() ? ' or a Slack link' : ''}`), secondary: '.btn.add', secondaryKey: true, reason: whyOff, note: detailsMissed });
    runLine(m, close);
    box.value = text;
    toOk = !!text;
    if (keyOf()) readFor();
    show();
    painted = true;
    if (text && !ok.disabled) ok.focus(); else box.focus();
  }

  // runLine keeps the Add PRs form's top line while an add runs: the newest's words and Show, which
  // closes the form and brings that add's dialog back (CB.jobs.open); none once none runs, or once the
  // form is an add's own.
  function runLine(m, close) {
    const el = m.querySelector('.rb-addrun');
    if (!el || !CB.activity || !CB.jobs) return;
    const paint = () => {
      if (!el.isConnected) { document.removeEventListener('cb:activity', paint); return; }
      const r = CB.activity.of({ kind: 'job', name: ADD_JOB }).find(jobsutil.runs);
      el.classList.toggle('hidden', !r);
      if (!r) { el.replaceChildren(); delete el.dataset.job; return; }
      const words = `${r.text}…`;
      if (el.dataset.job === r.id && el.dataset.words === words) return;
      el.dataset.job = r.id;
      el.dataset.words = words;
      el.innerHTML = `<span class="ld-spin" aria-hidden="true"></span> <span class="rb-addrun-t">${h(words)}</span> <span class="rb-addrun-dot" aria-hidden="true">·</span> <button type="button" class="tbtn rb-addrun-show">Show</button>`;
      el.querySelector('.rb-addrun-show').onclick = () => { const id = el.dataset.job; close(); CB.jobs.open(id); };
    };
    document.addEventListener('cb:activity', paint);
    paint();
  }

  // addFromSlack is Add Slack PRs…: the one Add PRs dialog, a Slack message's link (link) in its box.
  const addFromSlack = (link = '') => addPRs(link);

  // refresh fetches the list from GitHub anew (?fresh=1) and reads the spaces again.
  // ---- Clean up

  // cleanupCands are the spaces Clean up offers now (reviewboardutil.cleanupCandidates).
  const cleanupCands = () => u.cleanupCandidates(st.answer, { marks: st.marks, extra: st.extra.rows });

  // renderCleanup draws Clean up in the bar: the review and PR spaces whose PRs you all approved or
  // that merged, counted, off at none, spinning while a run this page started goes on; before the
  // first list, which it counts from, off reading Loading… (w127e: it keeps its place).
  function renderCleanup() {
    if (!st.parts) return;
    const b = st.parts.cleanup;
    if (!st.answer && !st.cleaning) {
      b.disabled = true;
      b.title = 'Reading the review board…';
      b.setAttribute('aria-label', 'Clean up: loading');
      patch(b, `${ICON.broom}<span class="bd-label">Loading…</span>`);
      return;
    }
    if (st.cleaning) {
      b.disabled = true;
      b.title = `Cleaning up ${st.cleaning.done} of ${st.cleaning.total}…`;
      b.setAttribute('aria-label', 'Cleaning up');
      patch(b, `<span class="ld-spin"></span><span class="bd-label">Cleaning up</span><span class="bd-n">${st.cleaning.done}/${st.cleaning.total}</span>`);
      return;
    }
    const n = cleanupCands().length, l = u.cleanupLabel(n);
    b.disabled = !n;
    b.title = l.tip;
    b.setAttribute('aria-label', l.text);
    patch(b, `${ICON.broom}<span class="bd-label">Clean up</span><span class="bd-n">${n}</span>`);
    fitBar();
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
      `<span class="cu-lane">${h(u.cleanupWhy(c))}</span></span><span class="cu-plan"><span class="ld-spin"></span>Checking…</span>` +
      '<span class="cu-force off" title="Checking whether a force would change anything…"><input type="checkbox" class="cu-forced" disabled><span>Force</span></span></span></label>';
    // the one line, the rows, then the What goes fold, as the Board's Clean up
    const goes = `<ul class="cu-goes">${u.CLEANUP_GOES.map(([ic, words]) => `<li>${CB.icon ? CB.icon(ic, 14) : ''}<span>${h(words)}</span></li>`).join('')}</ul><div class="cu-keeps">${h(u.CLEANUP_KEEPS)}</div>`;
    m.innerHTML = `<div class="form"><h2 id="rbCleanHead">Clean up review workspaces</h2><div class="dsub-note cu-what">${h(u.CLEANUP_WHAT)}</div>
      <div class="cu-rows" tabindex="-1" data-wm-fit="rows">${cands.map(rowHTML).join('')}</div>
      ${CB.modal && CB.modal.details ? CB.modal.details('What goes', 'terminals, worktrees, folder and more', goes) : ''}
      <div class="cu-job hidden"></div>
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
      ok.disabled = !checked || !n;
      ok.textContent = `Clean up ${n}`;
    };
    // paint shows a row's state (checking, ready, blocked, running, cleaned, failed, or unknown when
    // the run's answer broke off before it) and its text
    const paint = (r, state, text) => {
      r.el.dataset.state = state;
      r.el.querySelector('.cu-plan').innerHTML = (state === 'checking' || state === 'running' ? '<span class="ld-spin"></span>' : '') + h(text);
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
      // Force keeps its place in every row, off with why where it would change nothing (w127e)
      const f = r.el.querySelector('.cu-force');
      f.classList.toggle('off', !p.forceable);
      f.title = p.forceable ? 'Removes the worktrees even with changes left in them' : 'Nothing a force would change';
      forced(r).disabled = !p.forceable;
      paint(r, p.ok ? 'ready' : 'blocked', p.goes);
      ready();
    });
    if (closed) return;
    for (const r of rows.values()) {
      if (r.line) continue;
      r.el.querySelector('.cu-force').title = 'Not checked: nothing a force would change is known';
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
      m.querySelector('.cu-rows').dataset.wmFit = 'order'; // its rows are the run's progress now: one column, read in order
      for (const r of rows.values()) { box(r).disabled = true; forced(r).disabled = true; }
      // Clean up keeps its place, its state as its label, while the run goes and after (w127e)
      ok.disabled = true;
      ok.textContent = 'Cleaning up…';
      ok.title = 'The clean up is running: each row says how it goes';
      cancel.textContent = 'Close';
      cancel.classList.add('primary');
      cancel.focus();
      err.textContent = '';
      renderCleanup();
      // the run's own line: the spinner, which one of how many, the meter (load.js job)
      const jobEl = m.querySelector('.cu-job');
      jobEl.classList.remove('hidden');
      const job = CB.load.job(jobEl, { of: go.length });
      const turn = () => {
        const next = go.find(r => !r.done), done = go.length - go.filter(r => !r.done).length;
        job.set({ what: `Cleaning up ${Math.min(done + 1, go.length)} of ${go.length}`, step: next ? nameOf(next.c.path) : '', n: done });
        if (next && !closed) paint(next, 'running', 'Cleaning up…');
      };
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
      ok.textContent = 'Cleaned up';
      ok.title = 'The clean up ran: each row says how it went';
      st.cleaning = null;
      job.end();
      jobEl.classList.add('hidden');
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

  // cleanup reads the list if it has none, the spaces anew and what the list lacks of them, the board
  // shown or not, then opens Clean up over whatever shows (the palette's Clean Up Review Workspaces…).
  async function cleanup() {
    if (!st.answer) await load();
    await readSpaces(true);
    await readExtra(true);
    cleanupDialog();
  }

  function refresh({ say = false } = {}) {
    if (say && !shown()) said('Reading the pull requests to review from GitHub again');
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
    if (!st.adds.answer && !st.adds.busy && github()) readAdds();
    // the first show reads the list once for the Review mode's count, the board shown or not
    if (d && d.visible && !st.firstRead && !st.answer && github()) st.firstRead = setTimeout(() => { if (!st.answer && !st.loading) load(); }, FIRST_READ);
  });
  addEventListener('focus', () => { if (shown() && Date.now() - st.readAt > POLL) load(); });
  // a space made or removed elsewhere (askspace.js, the workspace strip)
  CB.on('askspaces', () => { if (shown()) readSpaces(true); });
  document.addEventListener('paste', onPaste);
  // an add's record changed: CB.activity's one poll, in whichever tab leads it, tells every tab
  document.addEventListener('cb:activity', onActivity);
  // the pasted cards another tab kept (an add it made ended there after this tab heard the end)
  addEventListener('storage', e => { if (e.key === 'cb.' + PASTED && github()) { st.pasted = u.pastedOf(store.get(PASTED, [])); readAdds(); } });
  // an add's Open (the bell's, a card's) brings its dialog back
  if (CB.jobs) CB.jobs.kind(ADD_JOB, { dialog: r => { showAdd(r); }, land: landAdd });
  // the adds a page before this one handed the server, which run on without it
  if (github()) readAdds();

  // refresh() fetches the list anew and reads the spaces; focusFilter() takes the search box (/);
  // marks() is the ask spaces read last; addPRs() shows Add PRs…, addFromSlack() Add Slack PRs…;
  // slackOn() reports whether the profile has Add Slack PRs.
  window.CB.reviewBoard = { refresh, focusFilter, marks: () => st.marks, answer: () => st.answer, addPRs, addFromSlack, slackOn, cleanup };
})();
