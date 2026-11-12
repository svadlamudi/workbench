'use strict';
// reviews.js: the Dashboard's Reviews view, in the board's host (#dashReviews, CB.dash.reviewsHost()):
// the open pull requests of others to review, as GET /api/prs/reviews answers them, in sections (Needs
// your review, Your team, Waiting on author, Approved, Your PRs, Other teams), each folding with its
// count, the PRs grouped by ticket (a PR of no ticket alone) or by team and then ticket, sorted by age
// or size either way round; over them the bar (Group by, Sort, CI, Show drafts, the ticket box, when
// the list was fetched and Refresh, which fetches it anew with ?fresh=1), the team chips (yours by
// default, All, every team seen) and the notes (the last fetch's failure, teams unknown without Jira).
// A group's Open review workspace makes or brings up to date its ticket's review space (POST
// /api/askspaces {kind: "review", key, urls}; a PR of no ticket its PR space, {kind: "pr", url}) and
// shows it as Ask's start does (CB.askSpace.follow). A PR's Dismiss hides it until it changes. A
// group the Board's Review mode (reviewboard.js) would not show has Add to review board, which tracks
// its PRs there, and one tracked has it pressed, which stops that. The choices, the folds, the
// dismissals and the tracked PRs are kept in the store (reviews.prefs, reviews.folds,
// reviews.dismissed, reviews.tracked). The tab's badge counts what needs your review (CB.dash.badge).
// The list is the review board's too: one read serves both, polled while either shows (watch), told
// as it changes (cb:reviews-list). Pure helpers live in reviewsutil.js. CB.reviewsView is the API:
// refresh(), focusFilter() (/ on the view), and the review board's: state(), read(), sync(),
// watch(), tracked(), dismissed(), keep().

(() => {
  const VIEW = 'reviews';
  const ROUTE = 'prs/reviews';
  const POLL = 60000;       // ms between reads of the server's cached list while the view shows
  const POLL_STALE = 15000; // ms before reading again while the server refetches in the background
  const POLL_FETCHING = 4000; // ms before reading again while the server fetches a list it has none of yet
  const FIRST_READ = 3000;  // ms after the Dashboard first shows that the list is read, for the tab's badge
  const PREFS = 'reviews.prefs', FOLDS = 'reviews.folds', DISMISSED = 'reviews.dismissed', TRACKED = 'reviews.tracked';
  const u = reviewsutil;
  const board = () => (typeof reviewboardutil !== 'undefined' ? reviewboardutil : null);
  const svg = (body, size = 14) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/>'),
    chevron: svg('<path d="M4 6l4 4 4-4"/>', 12),
    search: svg('<circle cx="7" cy="7" r="4.4"/><path d="M10.3 10.3l3.2 3.2"/>', 13),
    x: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>', 12),
    up: svg('<path d="M8 12.5v-9M4.5 7L8 3.5 11.5 7"/>', 12),
    down: svg('<path d="M8 3.5v9M4.5 9L8 12.5 11.5 9"/>', 12),
    space: svg('<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6 3v10"/>', 12),
    bot: svg('<rect x="3" y="5.5" width="10" height="7.5" rx="2"/><path d="M8 3v2.5M6 9h.01M10 9h.01" stroke-width="1.6"/>', 11),
    // the review board's: its columns, with a plus to add to them or a check once tracked there
    track: svg('<path d="M2.5 3.5h7M2.5 3.5v9h7M6 3.5v9M12 5v6M9 8h6"/>', 12),
    tracked: svg('<path d="M2.5 3.5h7M2.5 3.5v9h7M6 3.5v9M9.5 8.5l2 2 3.5-4.5"/>', 12),
  };
  const h = v => esc(String(v ?? ''));
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;

  const st = {
    host: null, page: null, parts: null,
    answer: null,        // the last answer of GET /api/prs/reviews
    error: '',           // why the last read failed
    loading: false, fresh: false, seq: 0, readAt: 0, timer: 0, firstRead: 0,
    prefs: u.prefsOf(store.get(PREFS, null)),
    folds: store.get(FOLDS, {}) || {},
    kept: store.get(DISMISSED, {}) || {},
    tracked: board() ? board().trackedOf(store.get(TRACKED, {})) : {},
    showDismissed: false,
    watchers: new Set(), // what else shows the list (the review board), each answering whether it shows now
    opening: new Set(),  // the groups whose Open review workspace is on its way, by section and id
  };

  const hostEl = () => (CB.dash && typeof CB.dash.reviewsHost === 'function' ? CB.dash.reviewsHost() : null);
  const viewIsReviews = () => !!(CB.dash && typeof CB.dash.view === 'function' && CB.dash.view() === VIEW);
  const dashViews = () => (typeof dashutil !== 'undefined' ? dashutil.dashViews() : []);
  const dashShown = () => !!(CB.dash && CB.dash.visible && CB.dash.visible());
  const shown = () => !!st.host && st.host.isConnected && st.host.contains(st.page) && viewIsReviews() && dashShown();
  // polling reports whether the list should be kept current: the view shows, or the review board does.
  const polling = () => shown() || [...st.watchers].some(f => { try { return !!f(); } catch { return false; } });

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

  // ---- reading the list

  // load reads the list, the server's cached one unless fresh, which has it fetched from GitHub anew;
  // a newer read supersedes a running one. While the view shows it reads again every minute, sooner
  // while the server says it is refetching.
  async function load({ fresh = false } = {}) {
    clearTimeout(st.timer);
    const mine = ++st.seq;
    st.loading = true;
    st.fresh = fresh;
    render();
    tell();
    try {
      const a = await api(ROUTE, fresh ? { fresh: 1 } : {});
      if (mine !== st.seq) return;
      st.answer = a && typeof a === 'object' ? a : { prs: [] };
      if (!Array.isArray(st.answer.merged)) st.answer.merged = [];
      st.error = '';
      if (!st.answer.error) keepDismissed(u.pruneDismissed(st.kept, [...(st.answer.prs || []), ...st.answer.merged]));
      if (board()) keepTracked(board().pruneTracked(st.tracked, st.answer));
    } catch (err) {
      if (mine !== st.seq) return;
      st.error = err.message;
    }
    st.loading = false;
    st.fresh = false;
    st.readAt = Date.now();
    tellBadge();
    render();
    tell();
    schedule();
  }

  // schedule plans the next read while the view or the review board shows.
  function schedule() {
    clearTimeout(st.timer);
    if (!polling()) return;
    st.timer = setTimeout(() => { if (polling()) load(); }, u.fetching(st.answer) ? POLL_FETCHING : st.answer && (st.answer.stale || st.answer.refreshing) ? POLL_STALE : POLL);
  }

  // tell tells the review board the list as it stands (cb:reviews-list).
  const tell = () => CB.emit('reviews-list', state());

  // state is the list as the review board reads it: the last answer, why the last read failed,
  // whether a read runs (fresh: fetched anew from GitHub), the tracked PRs and the dismissals.
  const state = () => ({ answer: st.answer, error: st.error, loading: st.loading, fresh: st.fresh, readAt: st.readAt, tracked: st.tracked, kept: st.kept });

  // tellBadge has the Reviews tab count what needs your review.
  function tellBadge() {
    if (!st.answer || !CB.dash || typeof CB.dash.badge !== 'function') return;
    const n = u.badgeCount(st.answer, st.prefs, st.kept);
    CB.dash.badge(VIEW, n, n ? `${plural(n, 'pull request')} ${n === 1 ? 'needs' : 'need'} your review` : '');
  }

  // ---- the store

  function setPrefs(change) {
    st.prefs = u.prefsOf({ ...st.prefs, ...change });
    store.set(PREFS, st.prefs);
    tellBadge();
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

  // keep takes what the review board changed, the tracked PRs and the dismissals, and draws the list
  // and the badge with them.
  function keep({ tracked, kept } = {}) {
    if (tracked) keepTracked(tracked);
    if (kept) keepDismissed(kept);
    tellBadge();
    render();
    tell();
  }

  // ---- mounting

  // build makes the page once: the bar, the team chips, the notes and the list, which render fills.
  function build() {
    const page = document.createElement('div');
    page.className = 'rv-page';
    const seg = (name, label, opts) => `<span class="rv-seg" role="group" aria-label="${h(label)}"><span class="rv-seg-l">${h(label)}</span>` +
      opts.map(([v, text, tip]) => `<button type="button" class="rv-opt" data-rv="${name}" data-v="${v}" title="${h(tip)}" aria-pressed="false">${h(text)}</button>`).join('') + '</span>';
    page.innerHTML = '<div class="rv-bar">' +
      seg('group', 'Group', [['ticket', 'Ticket', 'A group per ticket, a PR of no ticket alone'], ['team', 'Team', 'A group per team, its tickets inside']]) +
      seg('sort', 'Sort', [['age', 'Age', 'By age: the oldest first'], ['size', 'Size', 'By size, lines added and deleted: the largest first']]) +
      '<button type="button" class="icon-btn rv-dir" data-rv="reverse" aria-pressed="false"></button>' +
      seg('ci', 'CI', [['all', 'All', 'Every PR, whatever its checks'], ['pass', 'Pass', 'The PRs whose checks pass'], ['fail', 'Fail', 'The PRs whose checks fail']]) +
      '<label class="rv-check" title="List the draft PRs too, in their sections"><input type="checkbox" data-rv="drafts"><span>Show drafts</span></label>' +
      `<label class="bd-search rv-filter" title="Filter by ticket: a key, words of its summary or a PR's title, or repo#N (/)">${ICON.search}` +
      '<input class="bd-search-in rv-filter-in" role="searchbox" spellcheck="false" autocomplete="off" placeholder="Filter by ticket" aria-label="Filter the reviews by ticket">' +
      `<button type="button" class="bd-search-x rv-filter-x hidden" data-rv="clear" title="Clear the filter (Esc)" aria-label="Clear the filter">${ICON.x}</button></label>` +
      '<span class="spacer"></span><span class="rv-when"></span>' +
      '<button type="button" class="tbtn rv-refresh" data-rv="refresh" title="Fetch the open pull requests from GitHub again, and their tickets\' teams from Jira"></button></div>' +
      '<div class="rv-chips" role="group" aria-label="Teams"></div><div class="rv-notes"></div><div class="rv-list" tabindex="-1"></div>';
    st.parts = Object.fromEntries(['bar', 'when', 'refresh', 'chips', 'notes', 'list', 'dir'].map(n => [n, page.querySelector('.rv-' + n)]));
    st.parts.filter = page.querySelector('.rv-filter-in');
    st.parts.filterX = page.querySelector('.rv-filter-x');
    st.parts.drafts = page.querySelector('[data-rv="drafts"]');
    st.parts.filter.value = st.prefs.ticket;
    st.parts.filter.addEventListener('input', () => setPrefs({ ticket: st.parts.filter.value }));
    st.parts.drafts.addEventListener('change', () => setPrefs({ drafts: st.parts.drafts.checked }));
    page.addEventListener('click', onClick);
    page.addEventListener('keydown', onKey);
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

  // sync draws the view as it shows and, while it or the review board shows, reads the list when it
  // has none or it is a minute old.
  function sync() {
    mount();
    if (!polling()) { clearTimeout(st.timer); return; }
    render();
    if (!st.loading && Date.now() - st.readAt > POLL) load();
    else schedule();
  }

  // ---- rendering

  function render() {
    if (!st.page || !shown()) return;
    renderBar();
    renderChips();
    renderNotes();
    renderList();
  }

  function renderBar() {
    const p = st.prefs;
    for (const b of st.parts.bar.querySelectorAll('.rv-opt')) b.setAttribute('aria-pressed', String(p[b.dataset.rv] === b.dataset.v));
    const ageSort = p.sort === 'age', dir = st.parts.dir;
    const words = ageSort ? (p.reverse ? 'Newest first' : 'Oldest first') : (p.reverse ? 'Smallest first' : 'Largest first');
    dir.innerHTML = (ageSort ? !p.reverse : p.reverse) ? ICON.up : ICON.down;
    dir.title = `${words}: turn the order round`;
    dir.setAttribute('aria-label', `${words}; turn the order round`);
    dir.setAttribute('aria-pressed', String(p.reverse));
    st.parts.drafts.checked = p.drafts;
    if (document.activeElement !== st.parts.filter && st.parts.filter.value !== p.ticket) st.parts.filter.value = p.ticket;
    st.parts.filterX.classList.toggle('hidden', !p.ticket);
    const a = st.answer;
    st.parts.when.textContent = a ? u.fetchedText(a.fetched) : '';
    st.parts.when.title = a && a.fetched ? new Date(a.fetched).toLocaleString() : '';
    const busy = (st.loading && st.fresh) || !!(a && a.refreshing);
    st.parts.refresh.disabled = busy;
    st.parts.refresh.innerHTML = busy ? '<span class="spin"></span><span class="bd-label">Fetching…</span>' : `${ICON.refresh}<span class="bd-label">Refresh</span>`;
  }

  function renderChips() {
    const a = st.answer;
    st.parts.chips.classList.toggle('hidden', !a || !list(a.prs).length);
    if (!a) return;
    const html = u.teamChips(a, st.prefs).map(c => `<button type="button" class="bd-chip rv-chip${c.mine ? ' rv-mine' : ''}${c.id === '' ? ' rv-none' : ''}" data-rv="team" data-team="${h(c.id)}" ` +
      `aria-pressed="${c.on}" title="${h(chipTip(c))}"><span class="bd-label">${h(c.name)}</span><span class="rv-n">${c.count}</span></button>`).join('') +
      (st.kept && u.dismissedCount(a, st.prefs, st.kept) ? `<span class="spacer"></span><button type="button" class="rv-link" data-rv="dismissed">${st.showDismissed ? 'Hide' : 'Show'} ${plural(u.dismissedCount(a, st.prefs, st.kept), 'dismissed PR')}</button>` : '');
    patch(st.parts.chips, html);
  }

  const chipTip = c => (c.id === u.ALL ? 'Every team\'s PRs, and those of no team' : c.mine ? `Your team's PRs, and every PR that asks your review or that you reviewed${c.on ? '' : ' (pressed by default)'}`
    : c.id === '' ? 'The PRs whose author review_teams leaves out, and whose ticket has no team or that have no ticket' : `${c.name}'s PRs`);

  function renderNotes() {
    const notes = st.error ? [{ tone: 'bad', text: `Cannot load the reviews: ${st.error}` }] : [];
    if (st.answer) notes.push(...u.notesOf(st.answer));
    patch(st.parts.notes, notes.map(n => `<div class="rv-note" data-tone="${n.tone}">${h(n.text)}` +
      (n.link ? ` <a class="rv-link" href="${h(n.link.href)}" target="_blank" rel="noopener">${h(n.link.text)}</a>` : '') + '</div>').join(''));
  }

  // renderList draws the sections, giving the keyboard back to the control that had it once the
  // list is drawn anew (the same button of the same PR or group), else to the list.
  function renderList() {
    const box = st.parts.list, a = st.answer;
    if (!a) {
      patch(box, st.error ? `<div class="rv-empty"><button type="button" class="tbtn" data-rv="retry">Try again</button></div>`
        : '<div class="rv-empty"><span class="spin"></span>Fetching the open pull requests…</div>');
      return;
    }
    if (u.fetching(a)) { patch(box, `<div class="rv-empty"><span class="spin"></span>${h(u.emptyText(a, st.prefs, st.kept))}</div>`); return; }
    const secs = u.sectionsOf(a, st.prefs, { kept: st.kept, showDismissed: st.showDismissed, folds: st.folds });
    const spot = focusSpot(box);
    patch(box, secs.map(s => sectionHTML(s, a)).join(''));
    if (spot) refocus(box, spot);
  }

  // patch sets an element's markup when it changed.
  function patch(el, html) {
    if (el._html === html) return;
    el._html = html;
    el.innerHTML = html;
  }

  function focusSpot(box) {
    const n = document.activeElement;
    if (!n || !box.contains(n)) return null;
    return ['rv', 'url', 'gid', 'sec', 'key'].filter(k => n.dataset[k]).map(k => `[data-${k}="${CSS.escape(n.dataset[k])}"]`).join('');
  }

  function refocus(box, sel) {
    if (box.contains(document.activeElement)) return;
    const n = sel && box.querySelector(sel);
    (n || box).focus({ preventScroll: true });
  }

  function sectionHTML(s, a) {
    const body = s.folded ? '' : !s.count ? `<div class="rv-empty">${h(u.emptyText(a, st.prefs, st.kept))}</div>`
      : s.teams ? s.teams.map(t => `<div class="rv-team${t.mine ? ' rv-mine' : ''}"><span>${h(t.name)}</span><span class="rv-n">${t.groups.reduce((n, g) => n + g.prs.length, 0)}</span></div>` +
        t.groups.map(g => groupHTML(s, g, a)).join('')).join('')
      : s.groups.map(g => groupHTML(s, g, a)).join('');
    return `<section class="rv-sec" data-section="${s.id}"><h2 class="rv-sec-head"><button type="button" class="rv-fold" data-rv="fold" data-sec="${s.id}" aria-expanded="${!s.folded}">` +
      `${ICON.chevron}<span>${h(s.name)}</span><span class="rv-count">${s.count}</span></button></h2>${body ? `<div class="rv-sec-body">${body}</div>` : ''}</section>`;
  }

  function groupHTML(s, g, a) {
    const head = u.groupHead(g), opening = st.opening.has(s.id + ' ' + g.id);
    const name = g.key ? `<button type="button" class="rv-key" data-rv="key" data-key="${h(g.key)}" title="Filter to ${h(g.key)}">${h(g.key)}</button>`
      : `<a class="rv-key rv-lone" href="${h(g.prs[0].url)}" target="_blank" rel="noopener" title="${h(g.prs[0].repo)}#${g.prs[0].number} on GitHub">${h(head.name)}</a>`;
    const open = `<button type="button" class="tbtn sm rv-open" data-rv="open" data-sec="${s.id}" data-gid="${h(g.id)}" title="${h(u.spaceTip(g, a))}"${opening ? ' disabled' : ''}>` +
      `${opening ? '<span class="spin"></span><span class="bd-label">Opening…</span>' : `${ICON.space}<span class="bd-label">Open review workspace</span>`}</button>`;
    return `<div class="rv-group"><div class="rv-ghead">${name}<span class="rv-gwords">` +
      (head.summary ? `<span class="rv-sum" title="${h(head.summary)}">${h(head.summary)}</span>` : '') +
      `<span class="rv-dot">·</span><span class="rv-repos">${h(head.repos)}</span><span class="rv-dot">·</span><span class="rv-authors">${h(head.authors)}</span></span>${trackButton(s, g)}${open}</div>` +
      `<ul class="rv-prs">${g.prs.map(prHTML).join('')}</ul></div>`;
  }

  // trackButton is a group's Add to review board, pressed while you track every PR of it there; none
  // while the review board shows it anyway (its section, your review of it, a space holding it) or
  // is not there without GitHub.
  function trackButton(s, g) {
    const state = board() ? board().trackState(g, { marks: boardMarks(), tracked: st.tracked, kept: st.kept }) : 'shown';
    if (state === 'shown') return '';
    const on = state === 'tracked', what = g.key || g.name;
    return `<button type="button" class="icon-btn rv-track" data-rv="track" data-sec="${s.id}" data-gid="${h(g.id)}" aria-pressed="${on}" ` +
      `title="${h(on ? `On the review board (Board, Review mode): remove ${what} from it` : `Add ${what} to the review board (Board, Review mode), which shows it in its lanes`)}" ` +
      `aria-label="${h(on ? `Remove ${what} from the review board` : `Add ${what} to review board`)}">${on ? ICON.tracked : ICON.track}</button>`;
  }

  // boardMarks are the review and PR spaces the review board read last (GET /api/askspaces).
  const boardMarks = () => (CB.reviewBoard && typeof CB.reviewBoard.marks === 'function' ? CB.reviewBoard.marks() : []);

  function prHTML(pr) {
    const now = Date.now(), ci = u.ciOf(pr), chip = u.reviewChip(pr, now), gone = u.dismissed(pr, st.kept);
    const decision = u.decisionText(pr.decision);
    const age = u.ageText(pr.created, now);
    return `<li class="rv-pr${gone ? ' rv-gone' : ''}${pr.draft ? ' rv-draft' : ''}" data-url="${h(pr.url)}">` +
      `<span class="rv-repo" title="${h(pr.repo)}">${h(u.shortRepo(pr.repo))}</span>` +
      `<a class="rv-num" href="${h(pr.url)}" target="_blank" rel="noopener" title="Open ${h(pr.repo)}#${pr.number} on GitHub">#${pr.number}</a>` +
      (pr.draft ? '<span class="rv-label rv-draftmark">draft</span>' : '') +
      list(pr.labels).map(l => `<span class="rv-label">${h(l)}</span>`).join('') +
      `<span class="rv-title" title="${h(pr.title)}">${h(pr.title)}</span>` +
      '<span class="rv-right">' +
      `<span class="rv-author" title="${h(u.authorTip(pr))}">${pr.authorBot ? ICON.bot : ''}${h(pr.author)}</span>` +
      `<span class="rv-ci" data-tone="${ci.tone}" title="${h(ci.text)}${decision ? h(`; ${decision}`) : ''}" role="img" aria-label="${h(ci.text)}"></span>` +
      `<span class="rv-size" title="${h(`${pr.files || 0} files, ${pr.additions || 0} lines added, ${pr.deletions || 0} deleted`)}"><span class="rv-add">+${+pr.additions || 0}</span>` +
      `<span class="rv-del">-${+pr.deletions || 0}</span></span>` +
      `<span class="rv-age" data-tone="${u.ageTone(pr.created, now)}" title="${h(`Opened ${new Date(pr.created).toLocaleString()}${pr.updated ? `, updated ${u.ageText(pr.updated, now)} ago` : ''}`)}">${h(age)}</span>` +
      `<span class="rv-me">${chip ? `<span class="dash-chip${chip.tone ? ' ' + chip.tone : ''}" title="${h(chip.tip)}">${h(chip.text)}</span>` : ''}</span>` +
      (gone ? `<button type="button" class="tbtn sm rv-act" data-rv="restore" data-url="${h(pr.url)}" title="Show it again">Restore</button>`
        : `<button type="button" class="icon-btn rv-act" data-rv="dismiss" data-url="${h(pr.url)}" title="Dismiss: hide it until it changes" aria-label="Dismiss ${h(pr.repo)}#${pr.number} until it changes">${ICON.x}</button>`) +
      '</span></li>';
  }

  // ---- actions

  const prOf = url => list(st.answer && st.answer.prs).find(p => p.url === url);

  // groupOf finds a group drawn in a section by its id, as the list now groups it.
  function groupOf(sec, id) {
    const s = u.sectionsOf(st.answer, st.prefs, { kept: st.kept, showDismissed: st.showDismissed, folds: {} }).find(x => x.id === sec);
    return s ? s.groups.find(g => g.id === id) : null;
  }

  const ACTIONS = {
    group: b => setPrefs({ group: b.dataset.v }),
    sort: b => setPrefs({ sort: b.dataset.v }),
    ci: b => setPrefs({ ci: b.dataset.v }),
    reverse: () => setPrefs({ reverse: !st.prefs.reverse }),
    clear: () => { setPrefs({ ticket: '' }); st.parts.filter.focus(); },
    key: b => { setPrefs({ ticket: b.dataset.key }); st.parts.filter.value = b.dataset.key; },
    team: b => setPrefs({ teams: u.toggleTeam(st.prefs, st.answer, b.dataset.team) }),
    dismissed: () => { st.showDismissed = !st.showDismissed; render(); },
    refresh: () => load({ fresh: true }),
    retry: () => load(),
    fold: b => {
      const s = u.SECTIONS.find(x => x.id === b.dataset.sec), folding = b.getAttribute('aria-expanded') === 'true';
      st.folds = { ...st.folds, [b.dataset.sec]: folding };
      if (s && st.folds[s.id] === s.folded) delete st.folds[s.id];
      store.set(FOLDS, st.folds);
      renderList();
    },
    dismiss: b => {
      const pr = prOf(b.dataset.url);
      if (!pr) return;
      keepDismissed(u.dismiss(st.kept, pr));
      tellBadge();
      render();
      toast(`Dismissed ${pr.repo}#${pr.number} until it changes`);
    },
    restore: b => {
      const pr = prOf(b.dataset.url);
      if (!pr) return;
      keepDismissed(u.undismiss(st.kept, pr));
      tellBadge();
      render();
    },
    open: b => openSpace(b.dataset.sec, b.dataset.gid),
    track: b => {
      const g = groupOf(b.dataset.sec, b.dataset.gid), rb = board();
      if (!g || !rb) return;
      const on = b.getAttribute('aria-pressed') === 'true', what = g.key || g.name;
      keep(on ? { tracked: rb.untrack(st.tracked, g.prs) } : { tracked: rb.track(st.tracked, g.prs), kept: g.prs.reduce(u.undismiss, st.kept) });
      toast(on ? `Took ${what} off the review board` : `Added ${what} to the review board`);
    },
  };

  function onClick(e) {
    const b = e.target.closest('[data-rv]');
    if (!b || !st.page.contains(b) || b.tagName === 'INPUT' || b.disabled) return;
    const act = ACTIONS[b.dataset.rv];
    if (act) { e.preventDefault(); act(b); }
  }

  // onKey: Esc in the ticket box clears it, then leaves it.
  function onKey(e) {
    if (e.target !== st.parts.filter || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (st.parts.filter.value) { st.parts.filter.value = ''; setPrefs({ ticket: '' }); } else st.parts.list.focus({ preventScroll: true });
  }

  // openSpace opens a group's review space (its ticket's, with every PR of it listed; a PR of no
  // ticket its own PR space) and shows it as Ask's start does.
  async function openSpace(sec, gid) {
    const g = groupOf(sec, gid), id = sec + ' ' + gid;
    if (!g || st.opening.has(id)) return;
    if (!CB.askSpace || typeof CB.askSpace.follow !== 'function') { toast('Review spaces need the terminals, which are off here'); return; }
    const body = u.spaceRequest(g, st.answer);
    st.opening.add(id);
    renderList();
    const r = await request('askspaces', body);
    st.opening.delete(id);
    renderList();
    if (!r.ok || !r.json) {
      const why = r.status === 404 && !r.json ? 'review spaces need the terminals, which are off here' : (r.json && r.json.error) || r.text || 'no answer';
      toast(`Cannot open ${g.name}'s review space: ${why}`, 8000);
      return;
    }
    await CB.askSpace.follow(r.json);
  }

  // focusFilter gives the ticket box the keyboard, its text selected (/ on the view).
  function focusFilter() {
    if (!mount() || !st.parts) return;
    st.parts.filter.focus({ preventScroll: true });
    st.parts.filter.select();
  }

  // refresh fetches the list from GitHub anew (?fresh=1), as Refresh does.
  function refresh() {
    mount();
    return load({ fresh: true });
  }

  // read reads the list now: fetched anew from GitHub with fresh, as Refresh does, else the server's
  // cached one.
  const read = ({ fresh = false } = {}) => load({ fresh });

  // watch keeps the list current while shows() says something else shows it (the review board),
  // as it is while the view shows; it answers what stops that.
  function watch(shows) {
    st.watchers.add(shows);
    return () => st.watchers.delete(shows);
  }

  CB.on('dash-view', () => sync());
  CB.on('dash', d => {
    sync();
    // the first show reads the list once for the tab's badge, the view shown or not
    if (d && d.visible && !st.firstRead && !st.answer && dashViews().includes(VIEW)) st.firstRead = setTimeout(() => { if (!st.answer && !st.loading) load(); }, FIRST_READ);
  });
  addEventListener('focus', () => { if (polling() && Date.now() - st.readAt > POLL) load(); });

  // refresh() fetches the list anew from GitHub; focusFilter() takes the ticket box (/). For the
  // review board: state() the list as it stands, read({fresh}) a read now, sync() a read when the
  // list is a minute old (else the next planned), watch(shows) polling while it shows, tracked() and
  // dismissed() what the store keeps, keep({tracked, kept}) what it changed of them.
  window.CB.reviewsView = { refresh, focusFilter, state, read, sync, watch, tracked: () => st.tracked, dismissed: () => st.kept, keep };
})();
