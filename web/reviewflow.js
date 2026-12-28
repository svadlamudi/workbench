'use strict';
// reviewflow.js: the reviewer's flow (FR01-FR06) on the shell's registries. Review spaces get their
// stage, next step and status (reviewstageutil.reviewStageOf, an inventory enricher); reviews asked
// of you with no space yet are inventory items of their own (kind review-request, D17) whose
// activate() opens the request page. The request page (FR01) lists the PRs with Start review, Review
// myself, no agent, and Add to Review board only (Enter starts, Mod+Enter adds); a review space not
// started shows it in its PRs pane. The header's Start review runs the space's reviewer.
(() => {
  const CB = window.CB, U = reviewstageutil, SU = shellutil;
  const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const list = v => (Array.isArray(v) ? v : []);
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  const RQ = { answer: null, marks: [], cards: [], shown: null, at: 0, busy: false, settled: false };
  const READ_EVERY = 60000;
  const EXTRA_EVERY = 120000;    // ms between reads of the spaces' PRs the board's list does not hold
  const DRAFTS_EVERY = 5000;      // a review space shown reads its drafts this often, so the agent's show as they land
  const REFETCH_WAIT = 5000;      // the server is fetching the list anew: read what it got
  const LOCAL_FOR = 180000;       // how long what you just posted stands in for the board's next read
  const R = reviewutil, RV = () => CB.reviews;
  const KEPT = new Map(); // workspace -> the summaries typed in its Submit dialog, by PR url, kept over Cancel (one cleared too: keptOf)
  const PUB = new Map(); // workspace -> {groups, choice, plans, planState, planErr, busy, previews: Set of urls, edit}
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const spaceOf = path => (CB.changes && CB.changes.reviewSpace ? CB.changes.reviewSpace(path) : null);
  const commentsAt = path => { const st = CB.reviews && CB.reviews.state(path); return st ? list(st.comments) : []; };
  const refresh = () => { if (CB.panes) CB.panes.refresh(); CB.emit('primary', {}); };
  const RR = new Map(); // workspace -> {view, at, busy}
  const RR_EVERY = 60000, RR_OPEN = 10000;
  const published = path => commentsAt(path).some(c => c && c.github);
  const WATCH = { spaces: {}, at: 0, auto: false };
  // CLEAN is why a space's clean up did not go when you asked: {reason, forceable, atWork}.
  const CLEAN = new Map();
  // RECHECK is a re-check you started, by space: {name: its session, at, n: the answers it checks};
  // ASKING the spaces whose re-check is being asked for, each with its ask (a promise, ending as it is
  // answered); LATER those to bring up to date once the space is free again (a re-check holds it, or a
  // refresh answered it is busy).
  const RECHECK = new Map(), ASKING = new Map(), LATER = new Map();
  const sessionsNow = () => { const d = CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null; return (d && d.sessions) || []; };
  const recheckNow = (path, sessions = sessionsNow()) => U.recheckOf(RECHECK.get(path), sessions, Date.now());
  const rechecking = path => ASKING.has(path) || recheckNow(path).running;
  const apHosts = new Map();
  const MOVES = new Map(); // workspace -> {sig, moves: Map id -> {was, line, text}}

  const markAt = path => {
    const m = path && CB.ws && typeof CB.ws.askSpace === 'function' ? CB.ws.askSpace(path) : null;
    return m && m.kind === 'review' ? m : null;
  };
  // LOCAL is what you just did on GitHub from here (an approval), by PR url, until the board reads it.
  const LOCAL = new Map();
  const normURL = u => String(u || '').replace(/\/+$/, '').toLowerCase();
  function boardPRs() {
    const a = RQ.answer, read = a ? [...list(a.prs), ...list(a.merged), ...EXTRA.rows] : [...EXTRA.rows];
    for (const [url, x] of LOCAL) {
      const p = read.find(r => normURL(r.url) === url);
      if (Date.now() - x.at > LOCAL_FOR || (p && p.myReview === x.patch.myReview && !p.pushedSinceMyReview)) LOCAL.delete(url);
    }
    if (!LOCAL.size) return read;
    const known = new Set(read.map(p => normURL(p.url)));
    return [...read.map(p => (LOCAL.has(normURL(p.url)) ? { ...p, ...LOCAL.get(normURL(p.url)).patch } : p)), ...[...LOCAL].filter(([url]) => !known.has(url)).map(([url, x]) => ({ url, ...x.patch }))];
  }

  // EXTRA are the spaces' PRs the board's answer does not hold (merged before its window, or never
  // listed), as GET /api/prs/reviews/extra reads them: without it a merged PR would count as open.
  const EXTRA = { rows: [], sig: '', at: 0 };
  async function readExtra() {
    const urls = U.unreadPRs(RQ.marks, RQ.answer ? [...list(RQ.answer.prs), ...list(RQ.answer.merged)] : []), sig = urls.join(',');
    if (!urls.length) { EXTRA.rows = []; EXTRA.sig = ''; return; }
    if (sig === EXTRA.sig && Date.now() - EXTRA.at < EXTRA_EVERY) return;
    try {
      const r = await getJSON('prs/reviews/extra?urls=' + encodeURIComponent(sig));
      EXTRA.rows = list(r && r.prs);
      EXTRA.sig = sig;
      EXTRA.at = Date.now();
    } catch { /* the list alone decides until the next read */ }
  }

  // getJSON reads GET /api/<path>. With tagged, {tag, answer}, the answer it read last and its ETag,
  // it names that answer (If-None-Match) and answers it again on a 304, else keeps the new one there.
  async function getJSON(path, tagged) {
    const res = await fetch('/api/' + path, tagged && tagged.tag ? { headers: { 'If-None-Match': tagged.tag } } : undefined);
    if (tagged && tagged.tag && res.status === 304) return tagged.answer;
    if (!res.ok) throw new Error(res.statusText);
    const answer = await res.json();
    if (tagged) { tagged.tag = res.headers.get('ETag') || ''; tagged.answer = answer; }
    return answer;
  }
  const boardRead = { tag: '', answer: null }; // GET /api/prs/reviews as read here last

  // read takes the board's answer (CB.reviewBoard) or reads it, and the spaces, to know the requests.
  // fresh asks GitHub again (?fresh=1) instead of taking what the board holds: after you posted.
  async function read({ force = false, fresh = false } = {}) {
    if (RQ.busy) { RQ.again = RQ.again || force; RQ.fresh = RQ.fresh || fresh; return; }
    if (!force && Date.now() - RQ.at < READ_EVERY && RQ.answer) return;
    RQ.busy = true;
    try {
      // the board's answer only while it is fresh: the board reads again only while it shows
      const held = !fresh && CB.reviewBoard && CB.reviewBoard.answer ? CB.reviewBoard.answer() : null;
      const own = held && U.freshAnswer(held, Date.now(), READ_EVERY) ? held : null;
      const [answer, marks] = await Promise.all([own ? Promise.resolve(own) : getJSON('prs/reviews' + (fresh ? '?fresh=1' : ''), boardRead).catch(() => RQ.answer), getJSON('askspaces').catch(() => RQ.marks)]);
      RQ.answer = answer;
      RQ.marks = list(marks);
      loadSpaces();
      if (RQ.marks.some(m => m && m.kind === 'review')) await readWatch();
      RQ.cards = answer && !answer.error ? U.requestCards(reviewboardutil.boardOf(answer, { marks: RQ.marks })) : [];
      RQ.at = Date.now();
    } finally {
      RQ.busy = false;
    }
    if (CB.inventory) CB.inventory.refresh();
    const extra = RQ.answer && !RQ.answer.error ? readExtra() : null;
    // the first read settles once its merged PRs are read too (cb:review-flow): Home waits for it
    if (!RQ.settled) { if (extra) await extra; RQ.settled = true; CB.emit('review-flow', {}); }
    if (extra) extra.then(() => { if (CB.inventory) CB.inventory.refresh(); for (const path of apHosts.keys()) renderApproved(path); });
    if (RQ.again || RQ.fresh) { const next = { force: true, fresh: !!RQ.fresh }; RQ.again = RQ.fresh = false; read(next); }
    else if (RQ.answer && RQ.answer.refreshing && !RQ.soon) RQ.soon = setTimeout(() => { RQ.soon = 0; read({ force: true }); }, REFETCH_WAIT);
  }

  // loadSpaces reads the drafts of every review space once known, so its stage is right before it is
  // opened (Home, the rail and ⌘J say what its header will).
  function loadSpaces() {
    if (!CB.reviews || !CB.reviews.available()) return;
    for (const m of RQ.marks) if (m && m.kind === 'review' && m.path) CB.reviews.load(m.path, { maxAge: READ_EVERY }).catch(() => {});
  }

  const cardOfPath = path => RQ.cards.find(c => U.requestPath(c) === path) || null;

  // cardOfMark is a review space's PRs as a request card: its mark's PRs with what the board read.
  function cardOfMark(mark) {
    const prs = U.prsOf(mark, boardPRs());
    const card = RQ.cards.find(c => c.key && c.key === mark.key);
    return { id: mark.key || '', key: mark.key || '', summary: (card && card.summary) || mark.title || '', authors: card ? card.authors : [...new Set(prs.map(p => p.author).filter(Boolean))],
      slack: card ? card.slack : '', prs, created: mark.created || '' };
  }

  // ---- inventory

  // A request leaves the list as soon as a space holds its PRs (the board's next read says so too).
  const heldURLs = () => new Set(RQ.marks.filter(m => m && m.kind === 'review').flatMap(m => list(m.prs).map(p => normURL(p.url))));
  const openCards = () => { const held = heldURLs(); return RQ.cards.filter(c => !list(c.prs).some(p => held.has(normURL(p.url)))); };
  CB.inventory.addSource('review-requests', () => {
    const cards = openCards();
    return {
      items: cards.map(card => ({ ...U.requestItem(card), stage: SU.stageOf(null, { review: true, cur: 'request' }), activate: () => openRequest(card) })),
      asks: cards.map(card => ({ ...U.requestAsk(card), act: { id: 'request', label: 'Open the request', run: () => openRequest(card) } })),
    };
  });

  // selfReviews are the review spaces started with Review myself, no agent: yours to walk at once.
  const SELF_KEY = 'cb.review.self';
  const selfReviews = {
    paths: () => { try { return new Set(JSON.parse(localStorage.getItem(SELF_KEY)) || []); } catch { return new Set(); } },
    add(path) { const s = this.paths(); s.add(path); localStorage.setItem(SELF_KEY, JSON.stringify([...s])); },
  };

  // Review state loads per workspace as it opens (CB.reviews.load), so the stage of a review space
  // not opened yet would read as not started: every review space's comments are read in the
  // background, one at a time, and the inventory told as each arrives. Until then its stage says so.
  const stateLoads = { queue: [], asked: new Set(), failed: new Set(), busy: false };
  function wantState(path) {
    if (!CB.reviews || !CB.reviews.available() || stateLoads.asked.has(path)) return;
    stateLoads.asked.add(path);
    stateLoads.queue.push(path);
    pumpStates();
  }
  async function pumpStates() {
    if (stateLoads.busy) return;
    stateLoads.busy = true;
    while (stateLoads.queue.length) {
      const path = stateLoads.queue.shift();
      try { await CB.reviews.load(path); } catch { stateLoads.failed.add(path); }
      CB.inventory.refresh();
    }
    stateLoads.busy = false;
  }
  const stateKnown = path => !CB.reviews || !CB.reviews.available() || !!CB.reviews.state(path) || stateLoads.failed.has(path);

  CB.inventory.addEnricher('review-stage', (item, ctx) => {
    const mark = item.kind === 'review-request' ? null : markAt(item.path);
    if (!mark) return;
    const self = !mark.reviewer && selfReviews.paths().has(item.path), started = mark.reviewer || self;
    const watch = WATCH.spaces[item.path] || {};
    const prs = watchedPRs(mark, boardPRs(), watch);
    const loaded = stateKnown(item.path);
    if (!loaded) wantState(item.path);
    const sessions = ctx && ctx.dash && ctx.dash.sessions, run = recheckNow(item.path, sessions || []);
    if (run.ended) endRecheck(item.path);
    const reviewing = U.reviewerWorking({ ...mark, path: item.path }, sessions) || ASKING.has(item.path) || run.running;
    const st = loaded ? U.reviewStageOf(mark, CB.reviews ? CB.reviews.state(item.path) : null, reviewing ? { working: true } : started ? { working: false, self } : null, prs, watch)
      : { ...U.loadingStage(reviewing), loading: true };
    if (published(item.path)) readRereview(item.path);
    const stage = SU.stageOf(null, { review: true, cur: st.cur });
    item.reviewPushed = U.pushesOf(mark, watch, rrView(item.path));
    item.stage = PUB.has(item.path) && !st.loading ? SU.stageOf(null, { review: true, cur: 'publish' }) : stage;
    if (self) item.stage = U.selfSteps(item.stage);
    // a published review whose reviewer is at work is its re-check: the agent's turn, not an ask
    const next = reviewing && !st.loading && published(item.path) ? U.recheckNext(list(mark.prs).map(p => p.author).find(Boolean) || '') : st.next;
    item.next = next;
    item.status = st.status;
    item.reviewStage = st.loading ? '' : st.cur;
    item.reviewSelf = self;
    const gone = U.isGone, all = U.prsOf(mark, prs);
    const merged = st.cur === 'approve' && all.length > 0 && all.every(gone);
    item.review = { cur: st.cur, next, status: st.status, loaded, working: reviewing, prs: all, paused: loaded && st.cur === 'approve' && !!watch.paused && !merged, merged, approved: loaded && !!st.approved && !merged,
      cleansAlone: merged && !!WATCH.auto && !watch.paused && !watch.blocked && !CLEAN.has(item.path) };
  });

  // watchedPRs are what the board read of a space's PRs with what the watcher read since: a push past
  // the head the space holds, and a merge or close.
  const lowerKeys = o => new Map(Object.entries(o || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const GONE = { MERGED: 'merged', CLOSED: 'closed' };
  function watchedPRs(mark, read, watch) {
    const pushed = lowerKeys(watch.pushed), states = lowerKeys(watch.states);
    const known = new Set(list(read).map(p => String(p.url || '').toLowerCase()));
    const all = [...list(read), ...list(mark.prs).filter(p => !known.has(String(p.url || '').toLowerCase())).map(p => ({ url: p.url }))];
    return all.map(p => {
      const url = String(p.url || '').toLowerCase(), held = list(mark.prs).find(m => String(m.url || '').toLowerCase() === url);
      const push = pushed.get(url), gone = GONE[states.get(url)];
      const out = { ...p };
      if (U.pushedSince(p, push, held && held.head, watch.checked)) out.pushedSinceMyReview = true;
      if (gone) out.state = gone;
      return out;
    });
  }


  // ---- the request page

  const ciHTML = pr => (pr.ci === 'fail' ? `<span class="rf-ci bad">${CB.icon('x', 12)}CI</span>` : pr.ci === 'pass' ? `<span class="rf-ci ok">${CB.icon('check', 12)}CI</span>` : pr.ci === 'pending' ? '<span class="rf-ci warn">CI</span>' : '<span class="rf-ci"></span>');
  const refOf = pr => `${String(pr.repo || '').split('/').pop()}#${pr.number}`;
  const prRow = pr => `<div class="rf-pr" data-url="${escHtml(pr.url)}"><a class="rf-ref" href="${escHtml(pr.url)}" target="_blank" rel="noopener">${escHtml(refOf(pr))}</a>`
    + `<span class="rf-title">${escHtml(pr.title || '')}</span>${ciHTML(pr)}<span class="rf-chip">${escHtml(pr.myReview ? 'Reviewed' : 'Review required')}</span>`
    + `<span class="rf-size"><span class="rf-add">+${+pr.additions || 0}</span> <span class="rf-del">-${+pr.deletions || 0}</span></span></div>`;

  // requestHTML is the request page (FR01); withStart puts its own Start review in its head (the
  // request item's page, on a top tab with no workspace header).
  function requestHTML(card, { withStart = false } = {}) {
    const prs = list(card.prs).filter(p => p.state !== 'merged'), author = (card.authors && card.authors[0]) || '';
    const pr = list(card.prs).find(p => p && p.url);
    const gh = pr ? `<a href="${escHtml(pr.url)}" target="_blank" rel="noopener">GitHub</a>` : 'GitHub';
    const from = `${escHtml(card.key ? card.key + ' · ' : '')}from ${gh}${card.slack ? ` and <a href="${escHtml(card.slack)}" target="_blank" rel="noopener">Slack</a>` : ''}`;
    const mod = MAC ? '⌘' : 'Ctrl+';
    return `<div class="rf-page" tabindex="0"><div class="rf-head"><h2>${escHtml(U.requestHead(card, author))}</h2><span class="rf-from">${from}</span>`
      + (withStart ? `<button class="bp rf-start" data-act="start" title="${escHtml(U.startConsequence(card))}">Start review</button>` : '') + '</div>'
      + `<div class="rf-prs">${prs.map(prRow).join('') || '<div class="rf-empty">No open PRs</div>'}</div>`
      + `<div class="rf-acts"><button class="btn" data-act="self" title="Makes the review space with a worktree per PR and no agent">Review myself, no agent</button>`
      + `<button class="btn" data-act="board" title="Keeps the request on the Review board for later">Add to Review board only</button>`
      + `<span class="rf-keys"><span class="kd">↵</span> start · <span class="kd">${mod}↵</span> add</span></div>`
      + `<div class="rf-note">${escHtml(U.startConsequence(card))}</div></div>`;
  }

  async function start(card, { agent = true, path = '' } = {}) {
    const A = CB.askSpace;
    if (!A) return null;
    let at = path;
    if (!at) {
      const made = await A.startReview({ key: card.key, urls: list(card.prs).filter(p => p.state !== 'merged').map(p => p.url), chat: agent });
      at = made && made.path;
    }
    if (at) laidOut.add(at);
    if (at && !agent) { selfReviews.add(at); showWalk(at); }
    if (at && agent) { await A.runReviewer(at); showFirstPass(); }
    read({ force: true });
    return at;
  }

  // showWalk lays a review space out for your own pass (FR03): Changes on the left and its first
  // changed file in the review diff, Comments on the right; no agent pane opens.
  async function showWalk(path) {
    const P = CB.panes;
    if (!P) return;
    if (P.maximized('right')) P.maximize('right', false);
    if (P.maximized('bottom')) P.maximize('bottom', false);
    P.hide('bottom');
    P.show('changes', 'review');
    P.show('comments', 'review');
    const first = await firstChange(path);
    if (first && CB.reviews && (CB.ws && CB.ws.current ? CB.ws.current() : path) === path) CB.reviews.open(first, '', false);
  }
  // showRequest lays out a review space nobody started yet (a3-56): Changes on the left with its
  // first changed file in the review diff, and the PRs beside it, never maximized over the code.
  async function showRequest(path) {
    const P = CB.panes;
    if (!P) return;
    if (P.maximized('right')) P.maximize('right', false);
    if (P.maximized('bottom')) P.maximize('bottom', false);
    P.show('changes', 'review');
    P.show('prs', 'review');
    const first = await firstChange(path);
    if (first && CB.reviews && (CB.ws && CB.ws.current ? CB.ws.current() : path) === path) CB.reviews.open(first, '', false);
  }
  // firstChange is the first changed file of the workspace shown, once its changes are read: it hears
  // each read (cb:changes), never a frame, so a read that answers late or a tab that draws no frames
  // (hidden) still lands; '' once another workspace shows, or after CHANGES_WAIT (changes.js waits as
  // long for the same read).
  const CHANGES_WAIT = 15000;
  function firstChange(path) {
    const at = () => { const ch = typeof S !== 'undefined' && S && S.changes; const f = ch && Array.isArray(ch.files) ? ch.files.find(x => x && x.path && x.status !== 'D') : null; return f ? (f.path.startsWith('/') ? f.path : path + '/' + f.path) : ''; };
    const shown = () => (CB.ws && CB.ws.current ? CB.ws.current() : path) === path;
    if (at() || !shown()) return Promise.resolve(shown() ? at() : '');
    return new Promise(resolve => {
      const done = v => { offChanges(); offWs(); clearTimeout(timer); resolve(v); };
      const offChanges = CB.on('changes', () => { if (!shown()) done(''); else if (at()) done(at()); });
      const offWs = CB.on('workspace', () => { if (!shown()) done(''); });
      const timer = setTimeout(() => done(shown() ? at() : ''), CHANGES_WAIT);
    });
  }
  // showFirstPass keeps the reviewer's terminal at the bottom, never maximized, over Changes (FR02).
  function showFirstPass() {
    const P = CB.panes;
    if (!P) return;
    if (P.maximized('bottom')) P.maximize('bottom', false);
    if (P.maximized('right')) P.maximize('right', false);
    P.show('changes', 'review');
  }

  // A review space opened in this browser for the first time takes its stage's layout, once: the
  // published or approved page (the PRs pane maximized), a space not started (Changes + diff + the
  // PRs beside), the reviewer's terminal over Changes, or Changes + diff + Comments for your pass. After that its panes stay as you leave them.
  const LAID_KEY = 'cb.review.laid';
  const laidOut = {
    paths: () => { try { return new Set(JSON.parse(localStorage.getItem(LAID_KEY)) || []); } catch { return new Set(); } },
    add(path) { const s = this.paths(); s.add(path); try { localStorage.setItem(LAID_KEY, JSON.stringify([...s].slice(-200))); } catch { /* storage full: laid out again next time */ } },
  };
  // entered is the workspace whose panes show (cb:workspace told so): the current one is known
  // earlier, while the panes are still those of the workspace before.
  let entered = '';
  function layOutFirstOpen() {
    const path = CB.ws && CB.ws.current ? CB.ws.current() : '', P = CB.panes;
    if (!path || path !== entered || !P || !markAt(path) || PUB.has(path) || (CB.shell.tabs && CB.shell.tabs.current()) || laidOut.paths().has(path)) return;
    const it = CB.inventory && CB.inventory.get(path), stage = it ? it.reviewStage || '' : '';
    if (!stage) return; // not read yet: the next inventory change lays it out
    laidOut.add(path);
    const layout = U.firstLayout(stage);
    if (layout === 'first') showFirstPass();
    else if (layout === 'walk') showWalk(path);
    else if (layout === 'request') showRequest(path);
    else { if (P.maximized('bottom')) P.maximize('bottom', false); P.maximize('prs'); }
  }
  CB.on('workspace', d => { entered = (d && d.path) || ''; setTimeout(layOutFirstOpen, 0); });
  CB.on('inventory', layOutFirstOpen);

  function toBoard() {
    if (CB.shell && CB.shell.tabs) CB.shell.tabs.show('board');
    if (CB.dash && typeof CB.dash.setBoardMode === 'function') CB.dash.setBoardMode('review');
  }

  // Enter on a request page is a chord: the dashboard under the top tabs takes other keys first.
  const enters = new WeakMap();
  const pageOf = e => (e.target && e.target.closest ? e.target.closest('.rf-page') : null);
  CB.chords.push({
    match: e => e.key === 'Enter' && !e.altKey && !e.shiftKey && !!pageOf(e) && !e.target.closest('a,button') && enters.has(pageOf(e)),
    run: e => enters.get(pageOf(e))(e),
  });
  // Esc on the request page goes back where it was opened from (the Review board), as ⌘[ does
  CB.chords.push({
    match: e => e.key === 'Escape' && !e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.defaultPrevented && CB.shell.tabs.current() === 'review-request'
      && !document.querySelector('.modal, #menu:not(.hidden)') && !(CB.menu && CB.menu.isOpen && CB.menu.isOpen()) && !(e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')),
    run: () => CB.shell.tabs.back(),
  });

  function wire(host, card, path) {
    host.onclick = e => {
      const a = e.target.closest('[data-act]');
      if (!a) return;
      if (a.dataset.act === 'start') begin(card, { path });
      else if (a.dataset.act === 'self') begin(card, { agent: false, path });
      else if (a.dataset.act === 'board') toBoard();
    };
    const page = host.querySelector('.rf-page');
    if (page) enters.set(page, e => { if (e.metaKey || e.ctrlKey) toBoard(); else begin(card, { path }); });
  }

  // begin is one start at a time of a request: its primary shows it is going.
  async function begin(card, opts) {
    if (RQ.starting) return null;
    RQ.starting = card.id;
    if (requestHost && RQ.shown === card) mountRequest(requestHost);
    try { return await start(card, opts); } finally { RQ.starting = ''; if (requestHost && RQ.shown === card && CB.shell.tabs.current() === 'review-request') mountRequest(requestHost); }
  }

  // A request with no space yet opens in the workspace frame (FR01): the rail stays, its header
  // carries the stepper, Next and the one primary (Start review), and the request is the PRs pane
  // maximized under it. Nothing is made on disk until Start.
  let requestHost = null;
  function openRequest(card) {
    RQ.shown = card;
    const again = CB.shell.tabs.current() === 'review-request' && requestHost;
    CB.shell.tabs.show('review-request');
    if (again) mountRequest(requestHost);
  }

  const requestItemOf = card => (CB.inventory && CB.inventory.get(U.requestPath(card))) || { ...U.requestItem(card), stage: SU.stageOf(null, { review: true, cur: 'request' }) };

  function frameHTML(card) {
    const it = requestItemOf(card), primary = CB.shell.primary.currentFor(it), busy = RQ.starting === card.id;
    // the primary keeps its slot, off with why, at a step with nothing to do (w127e)
    const bp = primary ? `<button class="bp" data-act="start" title="${escHtml(primary.consequence)}"${busy ? ' disabled' : ''}>${busy ? '<span class="ld-spin"></span>' : ''}${escHtml(primary.label)}</button>`
      : '<button class="bp" data-act="start" disabled title="Nothing to do at this step">Start review</button>';
    return `<div class="rf-frame" data-frame="${escHtml(it.path)}"><div class="rf-wshead"><div class="wh-line">${SU.avatarHTML({ ...it, askCount: 0 }, { sel: false })}`
      + `<span class="wh-id"><span class="wh-top"><span class="wh-key">${escHtml(it.key || it.name)}</span><span class="wh-kind">PR review</span><span class="wh-title" title="${escHtml(it.title)}">${escHtml(it.title)}</span></span>${SU.stepperHTML(it.stage)}</span>`
      + `<span class="wh-right">${SU.nextHTML(it.next)}${bp}</span></div>`
      + `<div class="wh-line rf-wsline2">${SU.dotHTML('you')}<span class="wh-status">${escHtml(it.status || 'Not started')} · no worktrees yet</span></div></div>`
      + `<div class="rf-pane"><div class="pane-head rf-pane-head"><span class="pane-title" role="heading" aria-level="2">${CB.icon('pr', 12)} PRs</span><span class="rf-pane-sub">${escHtml(plural(list(card.prs).filter(p => p.state !== 'merged').length, 'PR'))} to review</span></div>`
      + `<div class="rf-pane-body">${requestHTML(card)}</div></div></div>`;
  }

  // spotIn is the control of host that has the keyboard, to find again once a redraw replaced it:
  // by its action, its link or as the page, and which of those it was
  function spotIn(host) {
    const a = document.activeElement;
    if (!a || !host.contains(a)) return null;
    const sel = a.dataset.act ? `[data-act="${CSS.escape(a.dataset.act)}"]` : a.matches('a[href]') ? `a[href="${CSS.escape(a.getAttribute('href'))}"]` : a.matches('.rf-page') ? '.rf-page' : '';
    return sel ? { sel, at: [...host.querySelectorAll(sel)].indexOf(a) } : null;
  }
  // refocusIn gives the keyboard back to that control as redrawn; false when it is gone or cannot take it
  function refocusIn(host, spot) {
    const el = spot && host.querySelectorAll(spot.sel)[spot.at];
    if (el) el.focus({ preventScroll: true });
    return !!el && document.activeElement === el;
  }

  function mountRequest(host) {
    requestHost = host;
    const card = RQ.shown;
    if (!card) { host.innerHTML = '<div class="rf-page"><div class="rf-empty">No review request picked</div></div>'; return; }
    const spot = spotIn(host);
    host.innerHTML = host._html = frameHTML(card);
    wire(host, card, '');
    if (refocusIn(host, spot)) return;
    // the page takes the keyboard at its first frame (shown by then), unless a control took it first
    const from = document.activeElement;
    requestAnimationFrame(() => {
      const page = host.querySelector('.rf-page'), now = document.activeElement;
      if (page && page.isConnected && (now === from || !now || now === document.body)) page.focus({ preventScroll: true });
    });
  }
  // the frame follows the inventory (its Next, its primary) while it shows
  CB.on('inventory', () => { if (requestHost && RQ.shown && CB.shell.tabs.current() === 'review-request' && frameHTML(RQ.shown) !== requestHost._html) mountRequest(requestHost); });

  CB.shell.tabs.register({
    id: 'review-request', label: 'Review request', order: 90, icon: 'pr', hidden: true, under: 'board',
    mount: mountRequest,
    unmount() { requestHost = null; },
  });


  // STARTING are the items whose Start review was clicked and has not answered: the primary is off
  // meanwhile, so a second click starts nothing twice while the space and its agent are being made.
  const STARTING = new Set();
  async function starting(path, start) {
    if (STARTING.has(path)) return;
    STARTING.add(path);
    CB.emit('primary', {});
    try { await start(); } finally { STARTING.delete(path); CB.emit('primary', {}); }
  }

  CB.shell.primary.register({
    id: 'start-review', order: 30,
    applies: item => item.kind === 'review-request' || (item.reviewStage === 'request' && !!markAt(item.path)),
    label: () => 'Start review',
    consequence: item => U.startConsequence(item.kind === 'review-request' ? item.card : cardOfMark(markAt(item.path))),
    next: () => 'You: start review',
    disabled: item => (STARTING.has(item.path) ? 'Starting the review…' : ''),
    run: item => starting(item.path, () => (item.kind === 'review-request' ? begin(item.card) : begin(cardOfMark(markAt(item.path)), { path: item.path }))),
  });


  // ---- Publish (FR04): Submit review, a dialog over where you are (CB.modal), from the drafts pane's
  // foot, the header's primary and ⌘↵: a row per PR with its tick, verdict and kinds, the summary, a
  // preview of exactly what posts; Submit to GitHub posts it, and a toast per PR says how it went.


  // pubCounts are what Publish posts: the comments picked on the PRs going, and those PRs, one that
  // waits for its summary among them (Submit says so, w127a); body is what posts now.
  function pubCounts(p) {
    const body = R.githubBody(p.groups, p.choice, p.plans), on = p.groups.filter(g => goes(p, g));
    return { comments: on.reduce((n, g) => n + g.drafts.filter(c => p.choice.picked.has(c.id)).length, 0), prs: on.length, body };
  }

  async function openPublish(path) {
    const space = spaceOf(path);
    if (!space) return false;
    let st = CB.reviews.state(path);
    try { st = await CB.reviews.load(path, { maxAge: 3000 }); } catch (err) { if (!st) { CB.notify.fail({ text: 'Cannot load the review: ' + err.message }); return false; } }
    const { groups, other } = R.githubGroups(st && st.comments, space.prs);
    if (!groups.length) { toast('This review space names no pull requests', 4000); return false; }
    const p = { groups, other, choice: R.githubStart(groups), plans: new Map(), planState: 'reading', planErr: '', busy: false, previews: new Set(), pvAll: new Set(), sum: '', typed: new Set() };
    // a blocking draft going on a PR starts its verdict at Request changes
    for (const g of groups) if (g.drafts.some(c => p.choice.picked.has(c.id) && U.kindOf(c) === 'blocking')) p.choice.events.set(g.url, R.GH_REQUEST_CHANGES);
    // the reviewer's suggested verdict and summary per PR (workbench review --verdicts) are where it starts
    for (const [url, v] of Object.entries((st && st.verdicts) || {})) {
      const g = groups.find(x => x.url.toLowerCase() === url.toLowerCase());
      if (!g || !v) continue;
      if (v.event) p.choice.events.set(g.url, v.event);
      if (v.body) p.choice.bodies.set(g.url, v.body);
    }
    // the summaries typed before a Cancel are kept for this space over the reviewer's: one cleared
    // stays cleared (w127a), so the review posts with no summary
    for (const [url, text] of KEPT.get(path) || []) if (groups.some(g => g.url === url)) { p.choice.bodies.set(url, String(text)); p.typed.add(url); }
    if (PUB.has(path) && pubModals.has(path)) { const d = pubModals.get(path); d.m.querySelector('.pb-page').focus({ preventScroll: true }); return true; }
    PUB.set(path, p);
    mountPublish(path);
    refresh();
    try {
      const view = await RV().githubPlan(path);
      for (const x of list(view && view.prs)) p.plans.set(x.url, x);
      p.planState = 'read';
    } catch (err) {
      p.planState = 'failed';
      p.planErr = err.message || String(err);
    }
    // GitHub refuses an approval or a request for changes on your own PR
    for (const g of groups) { const x = p.plans.get(g.url); if (x && x.own && p.choice.events.get(g.url) !== R.GH_COMMENT) p.choice.events.set(g.url, R.GH_COMMENT); }
    if (PUB.get(path) === p) { renderPublish(path); refresh(); }
    return true;
  }

  // closePublish is Cancel, Esc, ✕ and the scrim: nothing posts, and the summaries typed wait for
  // the next open. Not while the post is being asked for; once it is a job, Run in background, Done
  // and Close (postEnded keeps or drops the summaries as it ends).
  async function closePublish(path) {
    const p = PUB.get(path);
    if (!p || p.busy) return;
    if (!p.job) KEPT.set(path, keptOf(p.choice.bodies, p.typed));
    PUB.delete(path);
    unmountPublish(path);
    refresh();
  }

  // keptOf are the summaries a Submit dialog keeps for the next: those with words, and those typed in
  // (typed), a summary cleared among them, but for the PRs gone (gone).
  const keptOf = (bodies, typed, gone = () => false) => new Map([...bodies].filter(([url, b]) => !gone(url) && (String(b).trim() || (typed && typed.has(url)))));

  // whyNotSubmit says what keeps Submit review off before the dialog opens: outdated drafts still in,
  // no draft going. With the dialog open it is whyNotPublish's.
  function whyNotSubmit(path) {
    if (PUB.has(path)) return whyNotPublish(path);
    const stale = U.outdatedPicked(commentsAt(path)).length;
    if (stale) return `${plural(stale, 'outdated draft')} first: move or drop ${stale === 1 ? 'it' : 'them'}`;
    return commentsAt(path).some(c => c && c.status === 'draft' && !c.round && !c.out && !c.github) ? '' : 'Nothing to submit: no draft is in. Tick a draft to submit it';
  }

  // whyNotPublish says what keeps Submit to GitHub off: outdated drafts still in, GitHub being read, a
  // request for changes without a summary (GitHub needs one, w127a), nothing going; each names its PRs.
  function whyNotPublish(path) {
    const p = PUB.get(path);
    if (!p) return 'Open Submit review first';
    const stale = U.outdatedPicked(commentsAt(path)).length;
    if (stale) return `${plural(stale, 'outdated draft')} first: move or drop ${stale === 1 ? 'it' : 'them'}`;
    if (p.job) return '';
    if (p.busy) return 'Posting to GitHub…';
    if (p.planState === 'reading') return 'Reading the pull requests on GitHub first';
    const unsaid = p.groups.filter(g => goes(p, g) && p.choice.events.get(g.url) === R.GH_REQUEST_CHANGES && !String(p.choice.bodies.get(g.url) || '').trim()).map(g => U.prRef(g.url));
    if (unsaid.length) return `Request changes needs a summary on GitHub: write one for ${unsaid.join(', ')}`;
    const moved = p.groups.filter(g => (p.plans.get(g.url) || {}).moved).map(g => U.prRef(g.url));
    const posts = pubCounts(p).body.reviews.length;
    if (moved.length && !posts) return `${moved.join(', ')} moved on GitHub: update to latest first`;
    const open = p.groups.filter(g => !refusedBy(p.plans.get(g.url)));
    // every PR held back by GitHub: its words say why, naming the PR (most of them do already)
    if (!posts && !open.length) {
      if (p.groups.length > 1) return `Nothing to post: ${p.groups.map(g => U.prRef(g.url)).join(', ')} are held back: each one's note says why`;
      const url = p.groups[0].url, err = String((p.plans.get(url) || {}).error || ''), [, , , owner, repo, , n] = url.split('/');
      return `Nothing to post: ${err.includes(`${owner}/${repo}#${n}`) ? err : `${U.prRef(url)}: ${err}`}`;
    }
    if (!posts) return `Nothing to post on ${open.map(g => U.prRef(g.url)).join(', ')}: tick a draft, pick Approve or write a summary`;
    return '';
  }

  // publish is Submit to GitHub: the button busy while the post is asked for; once it is a job the
  // dialog is its view (watchPost). A refusal of the whole stays in the dialog, which stays as it was.
  async function publish(path) {
    const p = PUB.get(path);
    if (!p || whyNotPublish(path)) return;
    const { body } = pubCounts(p);
    p.busy = true;
    p.outcomes = null;
    renderPublish(path);
    refresh();
    const d = pubModals.get(path), post = RV().postToGitHub(path, { ...body, job: true });
    const r = await (d && CB.busy ? CB.busy(d.ok, post, { delay: 0, quiet: true }) : post).catch(err => ({ status: 0, error: err.message || String(err) }));
    p.busy = false;
    const job = r.json && r.json.job;
    if (job && CB.jobs) {
      CB.jobs.started(job);
      POSTS.set(job.id, { path, bodies: new Map(p.choice.bodies), typed: new Set(p.typed) });
      if (PUB.get(path) === p && pubModals.get(path) === d) {
        p.job = job.id;
        watchPost(d.m, job, () => closePublish(path), { dressed: d.handle, body: d.body });
      }
      return;
    }
    p.outcomes = R.githubOutcomes(r.json, r.status, { error: r.error, refs: new Map(p.groups.map(g => [g.url, g.ref])) });
    renderPublish(path);
    refresh();
  }

  // ---- Submit to GitHub and Approve on GitHub as a job (bg-work round 4, the kind review.post): the
  // post answers 202 {job} once it is checked, and the dialog that sent it becomes the job's view
  // (CB.jobs.watch, bg-work 3.1): "Approving on GitHub", each PR a part as it lands; ended, ✓ and what
  // went, or what did not, with Try again, which posts again the PRs that did not go. Run in
  // background (Enter, Esc) closes it; the bell has it, and its Open brings the dialog back
  // (showPost). What a post changes (the PRs' rows, the review's drafts, the stage) follows its end
  // wherever it ended (postEnded).
  const POST_JOB = 'review.post';
  const POSTS = new Map(); // job id -> {path, bodies, typed}: the space a post of this tab is of, and the summaries it sent
  const postBase = r => (/approv/i.test((r && r.text) || '') ? 'Approve on GitHub' : 'Submit to GitHub');
  // openPosted is a done approval's Open PRs: the space, its PRs pane where what comes next is
  function openPosted(r) {
    const g = (r && r.go && r.go.args) || {};
    if (!g.path) return;
    if (CB.ws && CB.ws.current && CB.ws.current() !== g.path && CB.ws.open) CB.ws.open(g.path);
    if (g.pane && CB.panes) CB.panes.maximize(g.pane);
  }
  function watchPost(m, record, close, opts = {}) {
    return CB.jobs.watch(m, record, { close, base: postBase(record), open: openPosted, ...opts });
  }

  // postDialog is a dialog for a post's job: Approve on GitHub's question until it is answered (ask),
  // else, brought back from the bell, the job as it stands.
  function postDialog({ title, text = '', ok = '', record = null, run = null } = {}) {
    document.querySelector('.modal.rf-post')?.remove();
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal rf-post';
    m.setAttribute('data-own-keys', '');
    m.innerHTML = `<div class="form"><h2>${escHtml(title)}</h2>${text ? `<p class="wm-ct rf-post-q">${escHtml(text)}</p>` : ''}<div class="rs-out"></div>`
      + `<div class="row-btns">${ok ? `<button type="button" class="btn cancel">Cancel</button><button type="button" class="btn primary ok">${escHtml(ok)}</button>` : ''}</div></div>`;
    document.body.appendChild(m);
    if (back) back.classList.remove('hidden');
    let busy = false;
    const close = () => {
      if (busy) return;
      m.remove();
      if (back && !document.querySelector('.modal')) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
    const handle = CB.modal ? CB.modal.adopt(m, { size: 'm', icon: 'pr', action: '.ok', note: 'Posts to GitHub as you, not to an agent', close }) : null;
    if (back) back.onclick = close;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
    const watch = rec => { for (const x of m.querySelectorAll('.rf-post-q, .rs-out')) x.remove(); watchPost(m, rec, close, { dressed: handle }); };
    if (record) { watch(record); return m; }
    const yes = m.querySelector('.ok'), no = m.querySelector('.cancel'), out = m.querySelector('.rs-out');
    no.onclick = close;
    yes.onclick = async () => {
      if (busy) return;
      busy = true;
      yes.disabled = no.disabled = true;
      out.className = 'rs-out';
      out.innerHTML = '<span class="ld-spin"></span>Checking the pull requests on GitHub…';
      const r = await run().catch(err => ({ said: err.message || String(err) }));
      busy = false;
      yes.disabled = no.disabled = false;
      if (r && r.job) { watch(r.job); return; }
      // refused, or nothing left to approve: the question stays, saying why
      out.className = 'rs-out warn';
      out.textContent = (r && r.said) || 'Nothing was posted';
      if (r && r.gone) { yes.disabled = true; yes.title = 'Nothing is left to approve'; no.textContent = 'Close'; no.focus(); }
    };
    // an approval cannot be taken back: the keyboard starts on Cancel, as the question did
    no.focus({ preventScroll: true });
    return m;
  }
  const showPost = record => { postDialog({ title: postBase(record), record }); };
  if (CB.jobs) CB.jobs.kind(POST_JOB, { dialog: showPost });

  // postEnded is what a post's end changes, in every tab, the dialog open or not: GitHub is read
  // again for the PRs it touched; an approval stands in for the board's next read (LOCAL); the space's
  // drafts and its re-review are read again. A post of this tab that went whole forgets the
  // summaries typed for it; one that did not keeps them for the next Submit.
  function postEnded(r) {
    const path = (r.place && r.place.ref) || '', res = list(r.job && r.job.result && r.job.result.results);
    for (const x of res) if (x.ok && x.event === R.GH_APPROVE) LOCAL.set(normURL(x.url), { at: Date.now(), patch: { myReview: 'APPROVED', pushedSinceMyReview: false, reRequested: false } });
    for (const x of res) {
      if (!x.ok) continue;
      const { owner, repo } = dashutil.prRef(x.url);
      CB.emit('github-changed', { url: x.url, repo: `${owner}/${repo}` });
    }
    const mine = POSTS.get(r.id);
    POSTS.delete(r.id);
    if (mine && path) {
      if (r.state === 'done') KEPT.delete(path);
      else KEPT.set(path, keptOf(mine.bodies, mine.typed, url => res.some(x => x.ok && x.url === url)));
    }
    if (!path) return;
    if (RV() && RV().load) RV().load(path).catch(() => {});
    if (markAt(path)) readRereview(path, { force: true }).catch(() => {});
    if (CB.inventory) CB.inventory.refresh();
    refresh();
  }
  document.addEventListener('cb:activity', e => {
    for (const r of list(e.detail && e.detail.ended)) if (r && r.kind === 'job' && r.job && r.job.name === POST_JOB) postEnded(r);
  });

  // ---- The Submit dialog in two panes (w127a, the owner's mockup design/submit-review-2pane): on the
  // left (348px) each PR with its tick, its count and its verdict (three buttons, one click each),
  // then the summary, always a field, with the PRs' names to pick whose words it holds; on the right
  // Covers, every draft by PR then file (line, kind, first words), which scrolls by itself and is one
  // Tab stop, an outdated draft flagged on its own row with Show in Comments, and each PR's Preview
  // opening there. Tab reads the left, the right, then the foot. Under 900px of window it is one
  // column at L in this order, the body scrolling as one (reviewflow.css).

  const VERDICTS = [[R.GH_REQUEST_CHANGES, 'Request changes', 'bad'], [R.GH_COMMENT, 'Comment', ''], [R.GH_APPROVE, 'Approve', 'ok']];
  const toneOf = ev => (VERDICTS.find(v => v[0] === ev) || [])[2] || '';
  const bodyOf = (p, url) => String(p.choice.bodies.get(url) || '');
  // staleOf are a PR's outdated drafts still in: Covers lists each on its own row, flagged
  const staleOf = (path, g) => U.outdatedPicked(commentsAt(path)).filter(c => String(c.file || '').startsWith(g.dir + '/'));
  // countOf is what a PR carries, on its row and over its drafts in Covers
  function countOf(p, g, picked, { blocking = false } = {}) {
    if ((refusedBy(p.plans.get(g.url)) || !picked.length) && g.drafts.length) return `${plural(g.drafts.length, 'draft')} held`;
    if (!picked.length) return 'no drafts';
    const n = blocking ? picked.filter(c => U.kindOf(c) === 'blocking').length : 0;
    return plural(picked.length, 'comment') + (n ? ` · ${n} blocking` : '');
  }

  // prHTML is a PR's block on the left: its tick, its name and count, its verdict, and why it is held
  // back or cannot go as it stands.
  function prHTML(p, g) {
    const plan = p.plans.get(g.url) || null, own = !!(plan && plan.own), ev = p.choice.events.get(g.url) || R.GH_COMMENT, ref = U.prRef(g.url);
    const x = R.githubPRPlan(g, p.choice, plan), refused = refusedBy(plan), on = goes(p, g);
    const picked = g.drafts.filter(c => p.choice.picked.has(c.id));
    const tickTip = !g.drafts.length ? 'No comments on it: pick Approve or write a summary to post a review' : on ? 'Goes: click to hold this PR back' : 'Held back: click to submit it';
    const seg = R.githubEvents(own).map(e => {
      const at = e.value === ev;
      return `<button type="button" role="radio" class="pb-verdict ${toneOf(e.value)}" data-act="verdict" data-url="${escHtml(g.url)}" data-ev="${e.value}" aria-checked="${at}"${at ? '' : ' tabindex="-1"'}${e.disabled ? ' disabled' : ''}${e.title ? ` title="${escHtml(e.title)}"` : ''}>${escHtml(e.label)}</button>`;
    }).join('');
    const note = refused ? (plan.moved ? 'Held back: it moved on GitHub' : `Held back: ${plan.error}`) : x.going && x.why ? x.why : '';
    return `<div class="pb-pr p2-pr${on ? '' : ' off'}" data-url="${escHtml(g.url)}"><button class="pb-tick" data-act="tick" data-url="${escHtml(g.url)}" role="checkbox" aria-checked="${on}" aria-label="Submit ${escHtml(ref)}"${g.drafts.length && !refused ? '' : ' disabled'} title="${escHtml(refused ? x.why || plan.error : tickTip)}">${on ? CB.icon('check', 12) : ''}</button>`
      + `<div class="p2-top"><a class="pb-ref" href="${escHtml(g.url)}" target="_blank" rel="noopener">${escHtml(ref)}</a><span class="pb-kinds wclip" title="${escHtml(picked.length ? U.kindText(picked) : '')}">${escHtml(countOf(p, g, picked, { blocking: true }))}</span></div>`
      + `<div class="p2-seg" role="radiogroup" aria-label="${escHtml(ref)}'s verdict">${seg}</div>`
      + (note ? `<span class="p2-note">${escHtml(note)}</span>` : '') + '</div>';
  }

  // sumHeadHTML is the summary's label: whose words the field holds, and with several PRs their names
  // to pick another's, ✓ on those with words.
  function sumHeadHTML(p, url) {
    const one = p.groups.length === 1;
    const tabs = one ? '' : `<span class="p2-tabs" role="tablist" aria-label="Whose summary">${p.groups.map(g => {
      const at = g.url === url;
      return `<button type="button" role="tab" data-act="sumof" data-url="${escHtml(g.url)}" aria-selected="${at}"${at ? '' : ' tabindex="-1"'} title="Write the words of ${escHtml(U.prRef(g.url))}'s review">${escHtml(U.prRef(g.url))}${bodyOf(p, g.url).trim() ? ' ✓' : ''}</button>`;
    }).join('')}</span>`;
    return `<span>Summary${one ? ` on ${escHtml(U.prRef(url))}` : ''}</span>${tabs}`;
  }

  function notesHTML(p) {
    const notes = [];
    if (p.planState === 'reading') notes.push('<div><span class="ld-spin"></span>Reading the pull requests\' diffs on GitHub…</div>');
    if (p.planErr) notes.push(`<div class="warn">Cannot read the pull requests on GitHub (${escHtml(p.planErr)}): GitHub checks each review as it goes</div>`);
    if (p.other.length) notes.push(`<div>${escHtml(plural(p.other.length, 'draft'))} on captures, documents or files of no PR stay here.</div>`);
    for (const o of list(p.outcomes)) notes.push(`<div class="${o.ok ? 'ok' : 'warn'}">${escHtml(o.text)}</div>`);
    return notes.join('');
  }

  // coversHTML is the right pane: a block per PR, its name, title, count and Preview, held back with
  // why and Update to latest when its head moved; its drafts by file, or its Preview when open.
  function coversHTML(path, p) {
    return p.groups.map(g => {
      const plan = p.plans.get(g.url) || null, ref = U.prRef(g.url), refused = refusedBy(plan), on = goes(p, g), open = !refused && p.previews.has(g.url);
      const picked = g.drafts.filter(c => p.choice.picked.has(c.id)), ev = p.choice.events.get(g.url) || R.GH_COMMENT;
      const held = refused ? (plan.moved ? `Its head moved on GitHub since this space took it (${String(plan.head || '').slice(0, 7)}, now ${String(plan.moved).slice(0, 7)})` : plan.error) : '';
      const head = `<div class="p2-gh"><a class="pb-ref" href="${escHtml(g.url)}" target="_blank" rel="noopener" tabindex="-1">${escHtml(ref)}</a><span class="p2-gt wclip" title="${escHtml(g.title)}">${escHtml(g.title)}</span>`
        + `<span class="p2-gn">${escHtml(countOf(p, g, picked))}</span>`
        + (refused ? '' : `<button class="pb-link" data-act="preview" data-url="${escHtml(g.url)}" aria-expanded="${open}">${open ? 'Hide preview' : 'Preview'}</button>`)
        + (held ? `<div class="p2-held"><span>${escHtml(held)}</span>${plan.moved ? `<button class="btn" data-act="catchup" data-url="${escHtml(g.url)}" title="Moves the PR's worktree to its new head; your drafts on changed lines show as outdated. Never automatic.">Update ${escHtml(ref)} to latest</button>` : ''}</div>` : '') + '</div>';
      const row = c => {
        if (c.status === 'outdated') {
          return `<div class="p2-row old" data-id="${escHtml(c.id)}" title="${escHtml(c.body)}"><span class="p2-ln">${c.start}</span><span class="p2-old"><span class="p2-flag">${CB.icon('alert', 12)}outdated</span>`
            + `<span class="p2-w wclip">Its lines changed in a push: move or drop it first</span></span><button class="pb-link" data-act="showcm" data-id="${escHtml(c.id)}">Show in Comments</button></div>`;
        }
        const kind = U.kindOf(c);
        return `<div class="p2-row${on && p.choice.picked.has(c.id) ? '' : ' off'}" data-id="${escHtml(c.id)}" title="${escHtml(c.body)}"><span class="p2-ln">${c.start}</span><span class="p2-k ${kind}">${kind}</span><span class="p2-w wclip">${escHtml(U.coverWords(c))}</span></div>`;
      };
      const body = open ? previewHTML(g, picked, plan, ev, bodyOf(p, g.url), p.pvAll)
        : U.coverFiles([...g.drafts, ...staleOf(path, g)]).map(f => `<div class="p2-f">${f.dir ? `<span class="p2-fd wclip wclip-path">${escHtml(f.dir)}</span>` : ''}<b class="p2-fn">${escHtml((f.dir ? '/' : '') + f.name)}</b></div>${f.drafts.map(row).join('')}`).join('');
      return `<section class="p2-g${on ? '' : ' off'}" data-url="${escHtml(g.url)}" aria-label="${escHtml(ref)}">${head}${body}</section>`;
    }).join('');
  }
  function coversCount(path, p) {
    const drafts = p.groups.flatMap(g => g.drafts), ids = new Set(p.groups.filter(g => goes(p, g)).flatMap(g => g.drafts.filter(c => p.choice.picked.has(c.id)).map(c => c.id)));
    const all = drafts.length + p.groups.reduce((n, g) => n + staleOf(path, g).length, 0);
    return U.coversCount(ids.size, all, new Set(drafts.filter(c => ids.has(c.id)).map(c => c.file)).size);
  }
  const PANES = '<div class="p2-left"><div class="wm-lbl"><span>Pull requests</span></div><div class="pb-prs"></div><div class="wm-lbl p2-sumhd"></div>'
    + '<textarea class="pb-body" aria-label="The review\'s words" spellcheck="true" placeholder="The review\'s words (Markdown)"></textarea><div class="pb-notes"></div></div>'
    + '<div class="p2-right"><div class="wm-lbl"><span>Covers</span><span class="wm-r p2-count"></span></div><div class="p2-cov" tabindex="0" role="group" aria-label="What this review covers"></div></div>';
  const pubSub = path => { const p = PUB.get(path), n = p ? pubCounts(p) : { comments: 0, prs: 0 }; return U.publishSub((RQ.answer && RQ.answer.login) || '', n.comments, n.prs); };

  // refusedBy says GitHub cannot take a PR's review as it stands (its head moved, it cannot be read):
  // its row is held back whatever is ticked.
  const refusedBy = plan => !!(plan && (plan.moved || plan.error));
  const goes = (p, g) => { const plan = p.plans.get(g.url) || null, x = R.githubPRPlan(g, p.choice, plan); return !refusedBy(plan) && (g.drafts.length ? g.drafts.some(c => p.choice.picked.has(c.id)) : x.going); };
  // summaryURL is the PR whose summary the field holds: the one picked by its name or its verdict,
  // else the first with a summary, else the first going, else the first.
  const summaryURL = p => (p.groups.some(g => g.url === p.sum) && p.sum) || (p.groups.find(g => bodyOf(p, g.url).trim()) || p.groups.find(g => goes(p, g)) || p.groups[0]).url;

  // previewHTML is exactly what a PR's review posts: its verdict, its comments inline and its body,
  // the drafts outside its diff folded in, the body rendered as GitHub shows it (CB.pane.words, the
  // renderer of the comments' words).
  // pvWords renders a preview's words as the pane shows a comment's (GitHub's Markdown, no marks);
  // an inline comment is held to about six lines, Show all opening it (clampPreview).
  const pvWords = md => (CB.pane && CB.pane.words ? CB.pane.words(md) : `<div class="cm-words">${escHtml(md)}</div>`);
  function clampPreview(host) {
    for (const c of host.querySelectorAll('.pb-pv-c')) {
      const more = c.parentElement.querySelector('.pb-pv-more');
      const cut = !c.classList.contains('all') && c.scrollHeight > c.clientHeight + 1;
      c.classList.toggle('cut', cut);
      if (more) more.hidden = !cut && !c.classList.contains('all');
    }
  }
  function previewHTML(g, picked, plan, ev, body, all = new Set()) {
    if (!plan) return '<div class="pb-preview"><span class="ld-spin"></span>Reading the diff on GitHub…</div>';
    const pv = U.previewOf(picked, plan.folded, ev, String(body || '').trim());
    const label = (VERDICTS.find(v => v[0] === ev) || [, 'Comment'])[1];
    return `<div class="pb-preview"><div class="pb-pv-h">${escHtml(label)} on ${escHtml(U.prRef(g.url))} · ${escHtml(plural(pv.inline.length, 'inline comment'))}${pv.folded ? ` · ${pv.folded} folded into the body` : ''}${pv.body ? '' : ' · no summary'}</div>`
      + pv.inline.map(c => `<div class="pb-pv-line" data-id="${escHtml(c.id)}"><span class="pb-pv-file">${escHtml(c.file)}</span>`
        + `<div class="pb-pv-c${all.has(c.id) ? ' all' : ''}">${pvWords(c.body)}</div><button class="pb-link pb-pv-more" data-act="pvall" data-id="${escHtml(c.id)}" hidden>${all.has(c.id) ? 'Show less' : 'Show all'}</button></div>`).join('')
      + (pv.body ? `<div class="pb-pv-body">${pvWords(pv.body)}</div>` : '') + '</div>';
  }

  // keyOf names a control of the dialog across a redraw: its act, its PR and its draft or verdict.
  const keyOf = el => (el && el.dataset && el.dataset.act ? [el.dataset.act, el.dataset.url || '', el.dataset.id || el.dataset.ev || ''] : null);
  // refocus puts the focus back on the control a redraw replaced: a verdict's group on its verdict, the
  // summary's names on the one picked, else the same control, else the page.
  function refocus(host, had) {
    const [act, url] = had, sel = `[data-act="${act}"][data-url="${CSS.escape(url)}"]`;
    const el = act === 'verdict' ? host.querySelector(`${sel}[aria-checked="true"]`)
      : act === 'sumof' ? host.querySelector('[data-act="sumof"][aria-selected="true"]')
        : [...host.querySelectorAll('[data-act]')].find(x => JSON.stringify(keyOf(x)) === JSON.stringify(had));
    (el || host).focus({ preventScroll: true });
  }

  // renderPublish draws the dialog's panes again, and its footer: Submit to GitHub, off with the reason
  // on the footer's left line (CB.modal), "Posting to GitHub…" while it posts. The summary's field
  // stays as it is (the words typed, the caret), and so does Covers' box, drawn again inside (its
  // scroll kept). A verdict's three and the summary's names take the arrows as every radiogroup and
  // tablist does (seg.js).
  // A verdict whose tint changed eases to it (CB.motion.tint).
  function renderPublish(path) {
    const d = pubModals.get(path), p = PUB.get(path);
    if (!d || !p || p.job) return;
    const host = d.body;
    if (!host.querySelector(':scope > .p2-left')) host.innerHTML = PANES;
    const at = document.activeElement && host.contains(document.activeElement) ? document.activeElement : null, had = keyOf(at);
    const tints = new Map([...host.querySelectorAll('[data-act="verdict"][aria-checked="true"]')].map(v => { const cs = getComputedStyle(v); return [v.dataset.url, { backgroundColor: cs.backgroundColor, color: cs.color }]; }));
    const url = summaryURL(p), cov = host.querySelector('.p2-cov'), t = host.querySelector('.pb-body');
    host.querySelector('.pb-prs').innerHTML = p.groups.map(g => prHTML(p, g)).join('');
    host.querySelector('.p2-sumhd').innerHTML = sumHeadHTML(p, url);
    if (t.dataset.url !== url || (document.activeElement !== t && t.value !== bodyOf(p, url))) { t.dataset.url = url; t.value = bodyOf(p, url); }
    t.setAttribute('aria-label', `The words of ${U.prRef(url)}'s review`);
    t.disabled = p.busy;
    host.querySelector('.pb-notes').innerHTML = notesHTML(p);
    host.querySelector('.p2-count').textContent = coversCount(path, p);
    cov.innerHTML = coversHTML(path, p);
    clampPreview(host);
    if (CB.motion && CB.motion.tint) for (const v of host.querySelectorAll('[data-act="verdict"][aria-checked="true"]')) { const was = tints.get(v.dataset.url); if (was) CB.motion.tint(v, was); }
    const why = whyNotPublish(path);
    d.ok.textContent = p.busy ? 'Posting to GitHub…' : 'Submit to GitHub';
    const title = d.m.querySelector('h2'), n = pubCounts(p).comments;
    if (title) title.textContent = n ? `Submit ${plural(n, 'comment')} to GitHub` : 'Submit your review to GitHub';
    if (!p.busy && !(CB.busy && CB.busy.is && CB.busy.is(d.ok))) d.ok.disabled = !!why;
    d.cancel.disabled = p.busy;
    d.handle.refresh();
    if (at && !at.isConnected) { if (had) refocus(host, had); else host.focus({ preventScroll: true }); }
  }

  // mountPublish opens the dialog for a space being published; unmountPublish takes it away, the
  // focus going back where it was.
  const pubModals = new Map(); // workspace -> {m, body, ok, cancel, handle, opener}
  function mountPublish(path) {
    unmountPublish(path);
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal pb-dialog pb-two';
    m.setAttribute('data-own-keys', '');
    m.innerHTML = '<div class="form"><h2>Submit your review to GitHub</h2><div class="pb-page" tabindex="-1"></div>'
      + '<div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Submit to GitHub</button></div></div>';
    document.body.appendChild(m);
    if (back) { back.classList.remove('hidden'); back.onclick = () => closePublish(path); }
    const d = { m, body: m.querySelector('.pb-page'), ok: m.querySelector('.ok'), cancel: m.querySelector('.cancel'), opener, handle: { refresh() {}, release() {} } };
    pubModals.set(path, d);
    if (CB.modal) d.handle = CB.modal.adopt(m, { size: 'xl', icon: 'pr', action: '.ok', sub: () => pubSub(path), reason: () => whyNotPublish(path), note: 'Posts to GitHub as you, not to an agent', close: () => closePublish(path) });
    d.cancel.onclick = () => closePublish(path);
    d.ok.onclick = () => publish(path);
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePublish(path); } });
    wirePublish(d.body, path);
    renderPublish(path);
    if (window.wordclip) wordclip.watch(d.body); // its counts, titles, paths and first words cut where a word ends (wordclip.js)
    d.body.focus({ preventScroll: true });
  }
  function unmountPublish(path) {
    const d = pubModals.get(path);
    if (!d) return;
    pubModals.delete(path);
    d.handle.release();
    d.m.remove();
    const back = document.getElementById('modalBack');
    if (back && !document.querySelector('.modal')) { back.classList.add('hidden'); back.onclick = null; }
    if (d.opener && d.opener.isConnected && d.opener !== document.body) d.opener.focus({ preventScroll: true });
  }

  // showInComments leaves the dialog for an outdated draft's row in the Comments pane, where Move,
  // Rewrite and Drop are; the summaries typed wait for the next Submit, as on Cancel.
  function showInComments(path, id) {
    closePublish(path);
    if (CB.panes) CB.panes.show('comments');
    if (CB.commentsPane && CB.commentsPane.select) CB.commentsPane.select(id);
  }

  function wirePublish(host, path) {
    host.onclick = e => {
      const p = PUB.get(path), a = e.target.closest('[data-act]');
      if (!p || !a || a.disabled) return;
      const g = p.groups.find(x => x.url === a.dataset.url);
      switch (a.dataset.act) {
        case 'tick': {
          if (!g || !g.drafts.length) return;
          const on = g.drafts.some(c => p.choice.picked.has(c.id));
          for (const c of g.drafts) if (on) p.choice.picked.delete(c.id); else if (!c.out) p.choice.picked.add(c.id);
          break;
        }
        case 'verdict': if (g) { p.sum = g.url; p.choice.events.set(g.url, a.dataset.ev); } break;
        case 'sumof': if (g) p.sum = g.url; break;
        case 'preview': if (g) { if (p.previews.has(g.url)) p.previews.delete(g.url); else p.previews.add(g.url); } break;
        case 'pvall': { const id = a.dataset.id; if (p.pvAll.has(id)) p.pvAll.delete(id); else p.pvAll.add(id); break; }
        case 'catchup': if (g) catchUp(path, g.url); return;
        case 'showcm': showInComments(path, a.dataset.id); return;
        default: return;
      }
      renderPublish(path);
      refresh();
    };
    host.oninput = e => {
      const p = PUB.get(path);
      if (!p || !e.target.matches('.pb-body') || !e.target.dataset.url) return;
      p.choice.bodies.set(e.target.dataset.url, e.target.value);
      p.typed.add(e.target.dataset.url);
      renderPublish(path);
    };
  }

  // bringUpToDate refreshes a review space's worktrees to their PRs' heads (never forced): false, said,
  // when a worktree was kept or failed.
  // A re-check at work holds the space, and so does a refresh already running (409): either way the
  // space is brought up to date once it is free (later), never said as a failure.
  async function bringUpToDate(path) {
    const mark = markAt(path);
    if (!mark) return false;
    if (rechecking(path)) { later(path, 'The agent is re-checking the answers: the space is brought up to date once it is done'); return false; }
    try {
      const r = await postJSON('askspaces', { kind: 'review', key: mark.key, urls: list(mark.prs).map(p => p.url) });
      const bad = list(r && r.results).filter(x => x.outcome === 'failed' || x.outcome === 'kept');
      if (bad.length) { CB.notify.fail({ text: `Cannot bring ${bad.map(x => x.name).join(', ')} up to date: ${bad[0].note || bad[0].outcome}` }); return false; }
    } catch (err) {
      if (err.status === 409 && BUSY_SPACE.test(err.message)) { later(path, 'The space is busy: it is brought up to date once it is free'); return false; }
      CB.notify.fail({ text: `Cannot bring the space up to date: ${err.message}` });
      return false;
    }
    return true;
  }
  const BUSY_SPACE = /is being made, refreshed or removed/;
  const LATER_EVERY = 5000;
  function later(path, said) {
    if (!LATER.has(path)) toast(said);
    clearTimeout(LATER.get(path));
    LATER.set(path, setTimeout(() => { if (rechecking(path)) { later(path); return; } LATER.delete(path); updateToLatest(path); }, LATER_EVERY));
  }

  // catchUp brings a head-moved PR up to date from the Submit dialog, then reads the drafts again so
  // the outdated ones show and Move takes the header.
  async function catchUp(path, url) {
    if (!await bringUpToDate(path)) return;
    toast(`${U.prRef(url)} is up to date: move or drop its outdated drafts`, 5000);
    await CB.reviews.load(path).catch(() => {});
    MOVES.delete(path);
    if (CB.ws && typeof CB.ws.refreshAskSpaces === 'function') CB.ws.refreshAskSpaces();
    closePublish(path);
    read({ force: true });
  }


  // The drafts left out of a publish (nits start left out): a quiet offer while nothing else is to
  // publish. It puts them back in, as their ticks in the Comments pane do, and opens the Submit dialog.
  const pendingIn = path => commentsAt(path).some(c => c && (c.status === 'draft' || c.status === 'outdated') && !c.round && !c.out && !c.github);
  const keptAt = path => U.notPublished(commentsAt(path));
  async function publishKept(path) {
    const kept = keptAt(path);
    try { for (const c of kept) await CB.reviews.update(path, c.id, { out: false }); } catch (err) { CB.notify.fail({ text: `Cannot include the drafts: ${err.message || err}` }); return; }
    if (CB.inventory) CB.inventory.refresh();
    await openPublish(path);
  }
  CB.shell.primary.register({
    id: 'publish-kept', order: 41,
    applies: item => !!markAt(item.path) && !PUB.has(item.path) && !pendingIn(item.path) && keptAt(item.path).length > 0,
    label: item => U.keptLabel(keptAt(item.path).length),
    consequence: item => U.keptConsequence(keptAt(item.path).length),
    next: () => '',
    run: item => publishKept(item.path),
  });

  // ---- outdated drafts (FX02): the move-drafts primary while any picked draft is outdated

  async function movesOf(path) {
    const stale = U.outdatedPicked(commentsAt(path)), sig = stale.map(c => c.id + ':' + c.updated).join(',');
    const was = MOVES.get(path);
    if (was && was.sig === sig) return was.moves;
    const moves = new Map();
    if (stale.length) {
      try {
        const r = await getJSON('reviews/outdated?' + new URLSearchParams({ workspace: path }));
        for (const m of list(r && r.moves)) moves.set(m.id, m);
      } catch { /* no suggestion: Move asks for the line */ }
    }
    MOVES.set(path, { sig, moves });
    return moves;
  }

  async function postJSON(path, body) {
    const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
    return data;
  }

  async function moveDraft(path, id, line) {
    try { await postJSON('reviews/comments/move', { workspace: path, id, line }); return true; } catch (err) { CB.notify.fail({ text: `Cannot move the draft: ${err.message}` }); return false; }
  }

  async function moveAll(path) {
    const moves = await movesOf(path), stale = U.outdatedPicked(commentsAt(path));
    let n = 0;
    for (const c of stale) { const m = moves.get(c.id); if (m && m.line > 0 && await moveDraft(path, c.id, m.line)) n++; }
    MOVES.delete(path);
    await CB.reviews.load(path).catch(() => {});
    toast(n === stale.length ? `Moved ${plural(n, 'draft')} to the new code` : `Moved ${n} of ${stale.length}: rewrite or drop the rest in Comments`, 5000);
  }

  // dropDraft deletes an outdated draft with no question asked: the undo's Undo (CB.notify) writes it
  // again where it was (POST /api/reviews/comments), as the Comments pane's discard does.
  async function dropDraft(path, id) {
    const c = commentsAt(path).find(x => x && x.id === id);
    let dropped = true;
    try { await postJSON('reviews/comments/delete', { workspace: path, id }); } catch (err) { dropped = false; CB.notify.fail({ text: `Cannot drop the draft: ${err.message}` }); }
    await CB.reviews.load(path).catch(() => {});
    if (!dropped || !c || typeof commentsutil === 'undefined') return;
    CB.notify.undo({ key: (CB.reviews.state(path) || {}).key || '', place: { view: 'comments' }, text: 'Draft dropped', undone: 'The draft is back',
      undo: { method: 'POST', url: '/api/reviews/comments', body: { workspace: path, ...commentsutil.draftFields(c) } } })
      .then(o => { if (o.state === 'undone') CB.reviews.load(path).catch(() => {}); });
  }

  CB.shell.primary.register({
    id: 'move-drafts', order: 35,
    applies: item => !!spaceOf(item.path) && U.outdatedPicked(commentsAt(item.path)).length > 0,
    label: item => U.moveLabel(U.outdatedPicked(commentsAt(item.path)).length),
    consequence: item => U.moveConsequence(U.outdatedPicked(commentsAt(item.path)).length),
    run: item => moveAll(item.path),
  });

  // ---- Re-review (FR05): the Rounds pane of a review space whose PRs moved since you published

  // readRereview reads the re-review of a space at most once in RR_EVERY, unless force; fresh (by
  // default with force: after a write to GitHub) has the server read the PRs' heads again rather than
  // serve those it keeps half a minute, which opening the pane takes.
  async function readRereview(path, { force = false, fresh = force } = {}) {
    const was = RR.get(path);
    if (was && (was.busy || (!force && Date.now() - was.at < RR_EVERY))) return was.view;
    const cur = { view: was ? was.view : null, at: Date.now(), busy: true, read: was ? was.read : 0 };
    RR.set(path, cur);
    if (force) rrChanged(path);
    try { cur.view = await getJSON('reviews/rereview?' + new URLSearchParams({ workspace: path, ...(fresh ? { fresh: '1' } : {}) })); cur.failed = ''; } catch (err) { cur.failed = err.message || String(err); /* keep what was read */ }
    cur.busy = false;
    cur.read = Date.now();
    rrChanged(path);
    refresh();
    return cur.view;
  }
  const rrView = path => (RR.get(path) || {}).view || null;

  // rrChanged says the re-review of a space changed: the Rounds pane draws it (rounds.js).
  const rrChanged = path => CB.emit('rereview', { path });

  async function verify(path, id) {
    const t = list((rrView(path) || {}).threads).find(x => x.id === id);
    if (!t) return;
    try { await postJSON('reviews/comments/checked', { workspace: path, id, checked: !t.myCheck }); } catch (err) { CB.notify.fail({ text: `Cannot keep your check: ${err.message}` }); }
    await readRereview(path, { force: true });
  }

  // reply posts your reply on a comment's thread on GitHub: true once it went.
  async function reply(path, id, text) {
    const t = list((rrView(path) || {}).threads).find(x => x.id === id);
    if (!t || !t.thread || !String(text || '').trim()) return false;
    let ok = false;
    try {
      await postJSON('github/pr/thread/reply', { ws: path, url: t.pr, thread: t.thread, body: String(text) });
      toast('Replied on GitHub', 3000);
      ok = true;
    } catch (err) { CB.notify.fail({ text: `Cannot reply: ${err.message}` }); }
    await readRereview(path, { force: true });
    return ok;
  }

  // recheck runs the review agent on the author's answers: the button is busy (CB.busy) while it is
  // asked, then a toast offers to watch it and the page says the agent re-checks until its session
  // ends. ASKING holds the ask, so a redraw meanwhile keeps the button busy.
  async function recheck(path) {
    if (ASKING.has(path) || recheckNow(path).running) return;
    const n = list((rrView(path) || {}).threads).length, size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {};
    let asked = () => {};
    ASKING.set(path, new Promise(r => { asked = r; }));
    rrChanged(path);
    let r = null;
    try { r = await postJSON('askspaces/review/run', { path, mode: 'recheck', cols: size.cols || 0, rows: size.rows || 0 }); } catch (err) { CB.notify.fail({ text: `Cannot start the re-check: ${err.message}` }); }
    ASKING.delete(path);
    asked();
    if (r && r.name) {
      RECHECK.set(path, { name: r.name, at: Date.now(), n });
      // the dashboard lists the session soon; past the grace a run it never saw at work has ended
      setTimeout(() => { if (CB.inventory) CB.inventory.refresh(); }, U.RECHECK_GRACE + 200);
      if (CB.ws && typeof CB.ws.refreshAskSpaces === 'function') CB.ws.refreshAskSpaces();
      CB.notify.result({ key: (CB.reviews.state(path) || {}).key || '', place: { view: 'rounds' }, text: 'Re-check started', go: { label: 'Watch', run: () => watchRecheck(path) } });
    }
    rrChanged(path);
    if (CB.inventory) CB.inventory.refresh();
  }

  // watchRecheck shows the re-check's terminal, under the page rather than behind it
  async function watchRecheck(path) {
    const run = RECHECK.get(path);
    if (!run || !CB.term || typeof CB.term.show !== 'function') return;
    if (CB.panes && CB.panes.maximized('right')) CB.panes.maximize('right', false);
    await CB.term.show(run.name, { workspace: path });
  }

  // endRecheck is a re-check's session done: the page reads the agent's verdicts
  function endRecheck(path) {
    if (!RECHECK.delete(path)) return;
    readRereview(path, { force: true });
  }

  // refreshRereview reads everything the re-review shows again: the threads, the board's PRs fresh
  // from GitHub and the watcher's pushes.
  function refreshRereview(path) {
    read({ force: true, fresh: true });
    return readRereview(path, { force: true });
  }

  // CB.rereview is a review space's re-review as the Rounds pane draws it (rounds.js: each review
  // posted a round, roundsutil.reviewRounds): its view (GET /api/reviews/rereview) and its reading,
  // what a review's stats read beside it (ctx: the author, the re-check at work, the PRs' CI on the
  // board), the re-check (asked for: busy, the ask's promise; running) and the actions. Each change
  // is said as CB.emit('rereview', {path}).
  const authorOf = path => { const mark = markAt(path); return mark ? list(mark.prs).map(p => p.author).find(Boolean) || '' : ''; };
  function ciOf(path) {
    const mark = markAt(path), out = {};
    if (mark) for (const p of U.prsOf(mark, boardPRs())) if (p && p.url && p.ci) out[normURL(p.url)] = p.ci;
    return out;
  }
  const runOf = path => { const run = RECHECK.get(path); return !ASKING.has(path) && run && recheckNow(path).running ? { running: true, n: run.n, at: run.at } : null; };
  CB.rereview = {
    is: path => !!markAt(path) && published(path),
    view: rrView,
    read: (path, opts) => readRereview(path, opts),
    // open reads again as the pane opens, unless it just did, on the PRs' heads the server keeps half
    // a minute (a switch back reads no GitHub): what it shows is never minutes old
    open: path => readRereview(path, { force: Date.now() - ((RR.get(path) || {}).read || 0) > RR_OPEN, fresh: false }),
    reading: path => !!(RR.get(path) || {}).busy,
    failed: path => (RR.get(path) || {}).failed || '',
    ctx: path => ({ now: Date.now(), author: authorOf(path), run: runOf(path), ci: ciOf(path) }),
    starting: path => ASKING.has(path),
    busy: path => ASKING.get(path) || null,
    running: path => !!runOf(path),
    recheck, verify, reply, watch: watchRecheck, refresh: refreshRereview,
    update: path => updateToLatest(path),
  };

  // targetsOf are the PRs ready to approve that you did not just approve from here; titled, with the
  // titles the space's mark keeps.
  const targetsOf = path => U.approveTargets(rrView(path)).filter(p => !LOCAL.has(normURL(p.url)));
  const titled = path => {
    const by = new Map(list((markAt(path) || {}).prs).map(p => [normURL(p.url), p.title]));
    return targetsOf(path).map(p => ({ ...p, title: p.title || by.get(normURL(p.url)) || '' }));
  };

  // approveOnGitHub asks before it approves the PRs asked about (only: their links, as the question
  // listed them) that are still ready once GitHub is read again; the question's dialog becomes the
  // job's view (postDialog). A PR pushed to since you looked keeps the question, saying so.
  function approveOnGitHub(path, only = null, q = U.approveConfirm(titled(path))) {
    postDialog({ title: q.title, text: q.text, ok: q.ok, run: async () => {
      // an approval goes on GitHub's head now: never on one this space has not shown you
      await readRereview(path, { force: true });
      const targets = targetsOf(path).filter(p => !only || only.includes(normURL(p.url))), mark = markAt(path);
      if (!targets.length) return { said: 'Nothing is left to approve: GitHub has them approved, or they changed', gone: true };
      const behind = U.pushesOf(mark, WATCH.spaces[path] || {}, rrView(path)).filter(p => targets.some(t => normURL(t.url) === normURL(p.url)));
      if (behind.length) {
        if (CB.inventory) CB.inventory.refresh();
        refresh();
        return { said: U.behindText(behind), gone: true };
      }
      const body = { ids: [], reviews: targets.map(p => ({ url: p.url, event: R.GH_APPROVE, body: '' })), job: true };
      const r = await RV().postToGitHub(path, body);
      const job = r.json && r.json.job;
      if (job && CB.jobs) { CB.jobs.started(job); return { job }; }
      const o = R.githubOutcomes(r.json, r.status, { error: r.error, refs: new Map(targets.map(p => [p.url, U.prRef(p.url)])) });
      return { said: o.map(x => x.text).join('; ') };
    } });
  }

  CB.shell.primary.register({
    id: 'approve-gh', order: 37,
    applies: item => !!markAt(item.path) && !PUB.has(item.path) && !commentsAt(item.path).some(c => c && (c.status === 'draft' || c.status === 'outdated') && !c.round && !c.out)
      && list((rrView(item.path) || {}).threads).length > 0 && targetsOf(item.path).length > 0,
    label: item => U.approveLabel(targetsOf(item.path)),
    consequence: item => U.approveConsequence(targetsOf(item.path)),
    next: item => `You: approve ${targetsOf(item.path).map(p => U.prRef(p.url)).join(', ')}`,
    confirm: item => ({ ...U.approveConfirm(titled(item.path)), icon: 'pr' }),
    // its question is a dialog of its own, which becomes the approval's job (approveOnGitHub)
    asks: 'dialog',
    run: (item, q) => approveOnGitHub(item.path, targetsOf(item.path).map(p => normURL(p.url)), q),
  });

  // Re-review with answers still to check: the primary opens the page where you check them; none
  // while the agent re-checks them, so the header reads only its work
  CB.shell.primary.register({
    id: 'rereview', order: 39,
    applies: item => item.reviewStage === 'rereview' && !!markAt(item.path) && !PUB.has(item.path) && published(item.path) && !(item.review && item.review.working)
      && !commentsAt(item.path).some(c => c && (c.status === 'draft' || c.status === 'outdated') && !c.round && !c.out),
    label: item => { const n = list((rrView(item.path) || {}).threads).filter(t => !U.threadDone(t)).length; return n ? `Re-review · ${plural(n, 'thread')} to check` : 'Re-review · see what changed'; },
    consequence: () => 'Opens each published comment beside the author\'s answer and what changed since; nothing posts',
    next: item => (item.next && item.next.actor === 'you' ? item.next.text : 'You: re-review'),
    run: item => { if (CB.panes) CB.panes.maximize('rounds'); refreshRereview(item.path); refresh(); },
  });

  // All merged or closed, or all you approved with nothing pushed or asked since (D38): the one step
  // left is the clean up.
  CB.shell.primary.register({
    id: 'review-cleanup', order: 38,
    applies: item => !!markAt(item.path) && !!item.review && (!!item.review.merged || (!!item.review.approved && !item.review.paused)),
    label: item => (blockOf(item.path) ? 'Clean up again…' : 'Clean up…'),
    consequence: () => 'Shows what goes first (the worktrees, the terminals, drafts not published), then asks; your comments stay on GitHub',
    next: () => '',
    run: item => { if (CB.askSpace && CB.askSpace.cleanUp) CB.askSpace.cleanUp(item.path); else cleanUp(item.path, false); },
  });

  // ---- Approve (FR06): the PRs pane once you approved; the watcher marks pushes and cleans up

  CB.shell.primary.register({
    id: 'resume-watch', order: 38,
    applies: item => item.reviewStage === 'approve' && !!markAt(item.path) && !!(WATCH.spaces[item.path] || {}).paused,
    label: () => 'Resume watching · reads the PRs again',
    consequence: () => 'Watches the PRs again for pushes and merges, and cleans up once they all merge',
    run: item => setPaused(item.path, false),
  });

  async function readWatch() {
    const was = JSON.stringify(WATCH.spaces);
    try { const r = await getJSON('askspaces/watch'); WATCH.spaces = (r && r.spaces) || {}; WATCH.auto = !!(r && r.autoCleanup); WATCH.at = Date.now(); } catch { /* the watcher is off */ }
    // the approved page and the header follow what the watcher read: a merge, a refused clean up
    if (JSON.stringify(WATCH.spaces) !== was) { for (const path of apHosts.keys()) renderApproved(path); if (CB.inventory) CB.inventory.refresh(); }
  }
  async function setPaused(path, paused) {
    try { const r = await postJSON('askspaces/watch', { path, paused }); WATCH.spaces[path] = r.watch; } catch (err) { CB.notify.fail({ text: `Cannot change the watch: ${err.message}` }); }
    renderApproved(path);
    if (CB.inventory) CB.inventory.refresh();
  }

  const blockOf = path => {
    const mine = CLEAN.get(path), w = WATCH.spaces[path] || {};
    return mine ? U.cleanupBlock(mine.reason, mine) : w.blocked ? U.cleanupBlock(w.blocked, { atWork: !!w.atWork, forceable: !!w.forceable }) : null;
  };

  function approvedHTML(path) {
    const mark = markAt(path), rows = U.approvedRows(mark, watchedPRs(mark, boardPRs(), WATCH.spaces[path] || {}));
    const author = list(mark && mark.prs).map(p => p.author).find(Boolean) || '';
    const w = WATCH.spaces[path] || {}, gone = rows.length > 0 && rows.every(r => r.gone), kept = U.notPublished(commentsAt(path)).length;
    const block = blockOf(path);
    const it = CB.inventory && CB.inventory.get(path), done = !gone && !w.paused && !!(it && it.review && it.review.approved);
    const row = r => `<div class="rf-pr"><a class="rf-ref" href="${escHtml(r.url)}" target="_blank" rel="noopener">${escHtml(r.ref)}</a><span class="rf-title">${escHtml(r.title)}</span>`
      + `${ciHTML(r)}<span class="rf-chip${r.gone || r.review === 'Approved' ? ' ok' : ''}">${escHtml(r.gone ? 'Merged or closed' : r.review)}</span></div>`;
    // the header holds Resume while paused and Clean up once all merged: the page repeats neither
    // Pause keeps its place, its state as its label while there is nothing to pause (w127e)
    const pause = gone ? '<button class="btn rf-start" data-act="pause" disabled title="All its PRs merged or closed: nothing is watched">Not watching</button>'
      : w.paused ? '<button class="btn rf-start" data-act="pause" disabled title="Watching is paused: Resume watching is in the header">Paused</button>'
        : '<button class="btn rf-start" data-act="pause" title="Stops watching for pushes and the clean up after merge">Pause watching</button>';
    const waits = gone ? U.watchText(rows, author) : w.paused ? 'Watching is paused: pushes and merges are not read. Resume watching is in the header.' : U.watchText(rows, author);
    const blocked = block ? `<div class="ap-block"><span class="ap-x">${CB.icon('x', 12)}</span><span>Clean up did not go: ${escHtml(block.text)}</span></div>`
      + `<div class="ap-acts">${block.session ? `<button class="btn" data-act="inspect" data-session="${escHtml(block.session)}" title="Opens ${escHtml(block.session)} at the bottom so you can answer or stop it">Open ${escHtml(block.session)}</button>` : ''}`
      + '<button class="btn" data-act="clean" title="Shows what goes first (the worktrees, the terminals, drafts not published), then asks">Clean up again…</button>'
      + (block.force ? '<button class="btn" data-act="force" title="Removes the worktrees even with changes left in them">Force…</button>' : '') + '</div>'
      + (block.forceNote ? `<div class="ap-dim">${escHtml(block.forceNote)}</div>` : '')
      : w.note && !gone ? `<div class="ap-dim">${escHtml(w.note)}</div>` : '';
    return `<div class="rf-page ap-page"><div class="rf-head"><h2>${gone ? 'Merged' : 'Approved'} · ${escHtml((mark && mark.key) || '')}</h2>${pause}</div>`
      + `<div class="rf-prs">${rows.map(row).join('')}</div><div class="ap-boxes">`
      + `<div class="ap-box"><div class="ap-h">${gone ? 'Waiting on' : `Waiting on ${escHtml(author || 'the author')}`}</div><div>${escHtml(waits)}</div></div>`
      + `<div class="ap-box"><div class="ap-h">Clean up</div><div>${escHtml(gone ? U.cleanedText(rows.length, kept) : (done ? U.approvedCleanText(rows.length, !!WATCH.auto) : U.cleanText(rows.length, !!WATCH.auto && !w.paused)) + (kept ? ` ${plural(kept, 'draft')} you did not publish ${kept === 1 ? 'goes' : 'go'} with the space.` : ''))}</div>${blocked}</div></div></div>`;
  }

  // cleanCall asks POST /api/askspaces/cleanup for the space's line: {ok, reason, forceable, atWork}.
  async function cleanCall(path, { force = false, dryRun = false } = {}) {
    const res = await fetch('/api/askspaces/cleanup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [path], ...(force ? { force: [path] } : {}), ...(dryRun ? { dryRun: true } : {}) }) });
    const text = await res.text();
    if (!res.ok) { let msg = text.trim() || res.statusText; try { msg = JSON.parse(text).error || msg; } catch { /* a plain message */ } throw new Error(msg); }
    return text.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).find(l => l && l.path === path) || { ok: false, reason: 'no answer' };
  }

  // cleanUp cleans the space up now. Force is asked only when it would change the outcome: a preview
  // says first what blocks it, and a terminal at work is named instead of a dialog that cannot help.
  async function cleanUp(path, force) {
    let line = null;
    try {
      if (force) {
        const preview = await cleanCall(path, { force: true, dryRun: true });
        if (!preview.ok) { blocked(path, preview); return; }
        if (!await CB.confirm({ title: 'Force the clean up?', text: 'Removes the worktrees with any changes left in them; your comments stay on GitHub. A terminal at work is never ended by Force.', ok: 'Force clean up', danger: true })) return;
      }
      line = await cleanCall(path, { force });
    } catch (err) { CB.notify.fail({ text: `Cannot clean up: ${err.message}` }); return; }
    if (line.ok) {
      CLEAN.delete(path);
      toast('Cleaned up: the worktrees and the review agent are gone', 4000);
      if (CB.ws && typeof CB.ws.closeRemoved === 'function') CB.ws.closeRemoved(path);
    } else blocked(path, line);
    if (CB.ws && typeof CB.ws.refreshAskSpaces === 'function') CB.ws.refreshAskSpaces();
    await readWatch();
    read({ force: true });
    renderApproved(path);
  }
  // blocked keeps and says why a clean up did not go, on the page and in a toast naming the obstruction.
  function blocked(path, line) {
    CLEAN.set(path, { reason: line.reason || 'no answer', forceable: !!line.forceable, atWork: !!line.atWork });
    const b = blockOf(path);
    toast(`Clean up did not go: ${b ? b.text : line.reason}`, 9000);
    if (CB.ws && CB.ws.current && CB.ws.current() === path && CB.panes) CB.panes.show('prs');
    renderApproved(path);
    refresh();
  }
  const inspect = session => { if (CB.term && typeof CB.term.show === 'function') CB.term.show(session); else if (CB.panes) CB.panes.show('terminal'); };

  // renderApproved draws the page again only when its words changed, so it can follow every read
  function renderApproved(path) {
    const h = apHosts.get(path), html = h ? approvedHTML(path) : '';
    if (h && h.rfDrawn !== html) { h.rfDrawn = html; h.innerHTML = html; }
  }
  CB.on('inventory', () => { for (const path of apHosts.keys()) renderApproved(path); });

  const approvedPage = item => ({
    mount(host) {
      host.rfDrawn = '';
      apHosts.set(item.path, host);
      host.onclick = e => {
        const a = e.target.closest('[data-act]');
        if (!a) return;
        if (a.dataset.act === 'pause') setPaused(item.path, !(WATCH.spaces[item.path] || {}).paused);
        // Clean up again… opens the clean-up dialog's dry run, as the header's Clean up… does (M-28)
        else if (a.dataset.act === 'clean' && CB.askSpace && CB.askSpace.cleanUp) CB.askSpace.cleanUp(item.path);
        else if (a.dataset.act === 'clean' || a.dataset.act === 'force') cleanUp(item.path, a.dataset.act === 'force');
        else if (a.dataset.act === 'inspect') inspect(a.dataset.session);
      };
      renderApproved(item.path);
      readWatch().then(() => renderApproved(item.path));
    },
    unmount() { apHosts.delete(item.path); },
  });

  // a review space's PRs pane: the request page before it was started, the approved page once you
  // approved
  CB.panes.override('prs', item => {
    const mark = item && markAt(item.path);
    if (!mark) return null;
    if (item.reviewStage === 'approve') return approvedPage(item);
    if (item.reviewStage !== 'request') return null;
    return {
      mount(host) { const card = cardOfMark(mark); host.innerHTML = requestHTML(card); wire(host, card, item.path); },
      unmount() {},
    };
  });

  // updateToLatest moves the space's worktrees to their PRs' heads when you ask (never on its own),
  // then reads the drafts again: those on changed lines show as outdated, with Move.
  async function updateToLatest(path) {
    if (!await bringUpToDate(path)) return false;
    MOVES.delete(path);
    await CB.reviews.load(path).catch(() => {});
    if (CB.ws && typeof CB.ws.refreshAskSpaces === 'function') CB.ws.refreshAskSpaces();
    await readWatch();
    read({ force: true });
    toast('Updated to the latest: drafts on changed lines show as outdated', 5000);
    return true;
  }
  // pushNotice is what the author pushed while you draft in the space at path, or null: its words,
  // and a link per PR to what changed on GitHub.
  function pushNotice(path) {
    const mark = markAt(path), pushes = mark ? U.pushesOf(mark, WATCH.spaces[path] || {}, rrView(path)) : [];
    if (!pushes.length) return null;
    const author = list(mark.prs).map(p => p.author).find(Boolean) || '';
    const drafting = commentsAt(path).some(c => c && (c.status === 'draft' || c.status === 'outdated') && !c.round && !c.out && !c.github);
    return { text: U.pushedText(author, pushes, drafting ? 'while you draft' : published(path) ? 'since your review' : 'since this space read it'), links: pushes.filter(p => p.head && p.now).map(p => ({ ref: U.prRef(p.url), href: `${p.url}/files/${p.head}..${p.now}` })) };
  }

  CB.on('review-board', () => read({ force: true }));
  CB.on('github-changed', () => read({ force: true, fresh: true }));
  CB.on('askspaces', () => { if (CB.inventory) CB.inventory.refresh(); });
  CB.on('workspace', () => { const path = CB.ws && CB.ws.current ? CB.ws.current() : ''; if (path && markAt(path)) { read(); readWatch().then(refresh); } });
  CB.on('reviews', () => { if (CB.inventory) CB.inventory.refresh(); });
  setTimeout(() => read(), 1500);
  setInterval(() => read(), READ_EVERY);

  CB.on('reviews', () => { for (const path of pubModals.keys()) renderPublish(path); });
  CB.on('github-changed', () => { const path = CB.ws && CB.ws.current ? CB.ws.current() : ''; if (path && markAt(path) && published(path)) readRereview(path, { force: true }); });

  CB.reviewFlow = {
    read, requests: () => RQ.cards, openRequest,
    // settled reports whether the first read answered (the PRs, the spaces, their merged PRs and the
    // watch) and every review space's drafts are read: until then a review space's stage may change.
    settled: () => RQ.settled && RQ.marks.every(m => !m || m.kind !== 'review' || !m.path || stateKnown(m.path)), stageOf: path => { const it = CB.inventory.get(path); return it ? it.reviewStage || '' : ''; },
    openPublish, closePublish, publishing: path => PUB.has(path), whyNotSubmit, submitCount: path => commentsAt(path).filter(c => c && c.status === 'draft' && !c.round && !c.out && !c.github).length, moveDraft, dropDraft, movesOf, readRereview, rereview: rrView, readWatch,
    pushNotice, updateToLatest, isSelf: path => selfReviews.paths().has(path), showWalk, showRequest, isSpace: path => !!markAt(path),
  };
})();
