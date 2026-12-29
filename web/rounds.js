// rounds.js: the Rounds pane (D42), on the one pane anatomy (paneutil.js, pane.js): a workspace's
// review rounds as outcome bars on one shared scale (roundsutil.roundStats, scaleOf). Under the
// convergence head, each round is one block that never folds: its glyph, name, when and the time it
// took; the outcome bar of what came of its comments with its label line; a thin bar for the size of
// the change after it (GET /api/reviews/rounds/changes, read as the block scrolls into view); its
// check chips (the tests, QA and CI the agent recorded with its outcome); the failing check named;
// the agent's step while it is live.
// Enter or a click on a round opens its detail (CB.pane.drill): below 760px it pushes over the list
// under a back line, docked bottom or maximized it splits (list | note | bar and chips). The detail
// leads with the big outcome bar, the diff bar, the check chips and a small convergence with this
// round lit, then the chips Note · Comments · Changes · Checks. Note is the round's hand-off note in
// full (outcome.text, Markdown), with how the round was sent; a failed round opens on Checks, its
// failing output shown; a live round shows the agent's step and what it has done so far. Esc is the
// only back key, ← → go to the round before and after, J / K move inside. There is no refresh key:
// Refresh is in the slot head's ⋯. What a round did not record (an old one) says "not recorded".
// A review space's Rounds are its reviews posted to GitHub, drawn by the same code (r15): each review
// a round (roundsutil.reviewRounds over CB.rereview, reviewflow.js), its bar what came of its comments
// on GitHub, its diff bar what its PRs changed since (GET /api/reviews/rereview/changes), its chips
// the PRs' CI now; Comments are your comment → their answer with Verify and Reply, and the newest
// review asks the agent to re-check the answers.
// The pure helpers are roundsutil's.

(() => {
  const U = roundsutil, R = reviewutil, P = paneutil;
  const TAB = U.TAB;
  const CHANGES_FRESH = 15000; // ms the changes up to now show again without asking anew

  const pane = $('#rpRounds'), strip = $('#rstrip [data-rtool="rounds"]');
  if (window.wordclip) wordclip.watch(pane); // a row's words cut where a word ends (wordclip.js)
  const openRows = new Map(); // `${workspace}#${round}#${view}` → the row open in place there ('' none)
  const changes = new Map();  // `${workspace}#${n}` → {data, err, at, ask}
  const roundsSig = new Map(); // workspace → the rounds' numbers and snapshots the changes were read for
  let open = false, wasOffered = false;

  const has = (o, f) => !!o && typeof o[f] === 'function';
  const h = v => esc(String(v == null ? '' : v));
  const fullTime = ms => (ms ? P.whenTip(ms) : '');
  const ago = ms => (ms ? timeAgo(ms) : '');
  // slotHere is the slot the layout keeps the pane in (dock.js): the right one unless it was moved.
  const slotHere = () => (CB.dock && typeof CB.dock.slotOf === 'function' && CB.dock.slotOf(TAB)) || 'right';
  const shown = () => open && !!CB.rp && CB.rp.place() === 'editor' && (CB.panes && typeof CB.panes.visible === 'function' ? CB.panes.visible(slotHere()) && CB.panes.active(slotHere()) === TAB : CB.rp.visible() && CB.rp.active() === TAB);
  const here = () => (CB.reviews && CB.reviews.available() ? CB.reviews.workspace() : '');
  const state = ws => (ws && CB.reviews ? CB.reviews.state(ws) : null);
  // failedRead is why the last read of the workspace's review failed, while none answered
  const failedRead = ws => (ws && CB.reviews && has(CB.reviews, 'failed') ? CB.reviews.failed(ws) : '');
  const repoLabel = repo => repo || 'root';
  // RV is the re-review of a review space (reviewflow.js); isReview says the workspace is one whose
  // reviews went to GitHub: its rounds are those reviews.
  const RV = () => CB.rereview || null;
  const isReview = ws => !!(ws && RV() && RV().is(ws));
  const markOf = ws => (CB.ws && has(CB.ws, 'askSpace') ? CB.ws.askSpace(ws) : null);
  let replying = ''; // `${workspace}#${comment}` whose reply box is open

  // offered says whether the strip offers the tab: beside the editor of any workspace, as its empty
  // pane has something to do (Open Comments: w127e, never hidden by state); a review space's comments
  // are drafts of GitHub reviews, which go in no round, and its empty pane has nothing to do, so a
  // review space offers it once it published some: its Re-review page (reviewflow.js).
  function offered() {
    const ws = here();
    if (!ws || !CB.rp || CB.rp.place() !== 'editor') return false;
    const mark = CB.ws && has(CB.ws, 'askSpace') ? CB.ws.askSpace(ws) : null;
    if (mark && mark.kind === 'review') return unreadReview(ws) || (state(ws).comments || []).some(c => c && c.github);
    return true;
  }
  // unreadReview says a review space's review is not read yet: the first read on its way, or failed.
  // Not "no rounds": the tab stays offered (its loading, or why it could not with Try again), where
  // reading it as none drew the button off until the review came (w129c2).
  const unreadReview = ws => !state(ws);

  // follow offers the strip's button while the workspace's review has something to show, and hides
  // the tab once it no longer does: a hide of its own, not the user's, so the place keeps the tab as
  // the user left it (CB.rp.hide's auto). A review not read yet says nothing either way: the tab a
  // place brought back stays until it is (w125b).
  function follow() {
    const ws = here(), now = offered();
    const mark = ws ? markOf(ws) : null;
    if (strip) strip.title = mark && mark.kind === 'review' && unreadReview(ws) ? U.unreadTitle(!!failedRead(ws)) : U.stripTitle(state(ws));
    if (now !== wasOffered) { wasOffered = now; if (CB.rp) CB.rp.refresh(); }
    if (!now && shown() && (!ws || state(ws))) CB.rp.hide(TAB, { auto: true });
  }

  // ---- reading the changes

  async function request(path, init) {
    try {
      const res = await fetch('/api/' + path, init);
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }

  const changesOf = (ws, n) => {
    const k = ws + '#' + n;
    if (!changes.has(k)) changes.set(k, { data: null, err: '', at: 0, ask: null });
    return changes.get(k);
  };

  // staleOf says the changes kept for a round are to be read (again): never read, failed, or up to
  // now and older than CHANGES_FRESH; those up to a later round are read once (they no longer change).
  const staleOf = (c, force = false) => !c.at || force || (c.data && !c.data.to && Date.now() - c.at > CHANGES_FRESH) || !!c.err;

  // loadChanges reads what changed after round n, when stale or forced. quiet is a read of the queue
  // (readNear, mid-render): the caller draws its asking, and it goes to the request scheduler as
  // background work; a forced one (Try again, Refresh, the chip's count) is classed by the scheduler.
  function loadChanges(ws, n, force = false, quiet = false) {
    const c = changesOf(ws, n);
    if (c.ask) return c.ask;
    if (!staleOf(c, force)) return Promise.resolve(c.data);
    const to = nextOf(ws, n);
    c.ask = (isReview(ws) ? request('reviews/rereview/changes?' + new URLSearchParams({ workspace: ws, review: String(n) }), quiet ? { sched: 'background' } : undefined)
      : CB.reviews.roundChanges(ws, n, to || 'now', { background: quiet })).then(r => {
      c.ask = null;
      c.at = Date.now();
      if (r.ok && r.json) { c.data = r.json; c.err = ''; } else c.err = (r.json && r.json.error) || r.text || 'no answer';
      if (shown() && here() === ws) render();
      return c.data;
    });
    if (!quiet && shown() && here() === ws) render();
    return c.ask;
  }

  // ---- reading only the rounds on screen (r31): a round's change is read once its block scrolls
  // into the list, with the round above and below it, and the open round's with the rounds beside
  // it (its band, its "Since" line); the others wait for their turn. A block draws from the round
  // list alone: no round waits for its change to show. Each workspace has its own queue and at most
  // READS_AT_ONCE reads out, and only the one shown sends: the reads of a workspace left (parked by
  // the request scheduler, netsched.js, until it shows again) never hold up the one shown, and its
  // queue waits for its return. A long review so leaves the browser's connections to the GETs of
  // what was clicked. The rounds of a workspace's queue go out together, up to BATCH in one GET
  // (CB.reviews.roundBatch); a review space's (GET /api/reviews/rereview/changes) a round each.
  const NEAR = 1, READS_AT_ONCE = 3, BATCH = 32;
  const onScreen = new Set(); // the ids of the rounds whose blocks show in the list
  const queues = new Map(), reading = new Map(); // workspace → the rounds queued; → its reads out
  let seen = null;
  // watchRows follows the blocks of the list just drawn, across its scroller (drawn anew with it).
  function watchRows() {
    onScreen.clear();
    if (seen) { seen.disconnect(); seen = null; }
    const sc = root && root.querySelector('.rd-list');
    if (!sc || typeof IntersectionObserver !== 'function') return;
    seen = new IntersectionObserver(entries => {
      let more = false;
      for (const e of entries) { const id = e.target.dataset.id; if (e.isIntersecting) { more = more || !onScreen.has(id); onScreen.add(id); } else onScreen.delete(id); }
      if (more) readNear(here());
    }, { root: sc });
    for (const row of sc.querySelectorAll(':scope > .rd-rb')) seen.observe(row);
  }
  // nearOf are the rounds whose changes are wanted now, in the list's order: those on screen and
  // beside them, and the open one's (every round where the page cannot tell what shows).
  function nearOf(ws) {
    const stats = statsOf(ws), want = new Set(), all = typeof IntersectionObserver !== 'function';
    const around = i => { for (let j = i - NEAR; j <= i + NEAR; j++) if (stats[j]) want.add(j); };
    stats.forEach((s, i) => { if (all || onScreen.has(s.id)) around(i); });
    const open = drill && drill.current() ? stats.findIndex(s => s.id === drill.current()) : -1;
    if (open >= 0) around(open);
    return [...want].sort((a, b) => a - b).map(i => stats[i]).filter(s => s.snapshots);
  }
  // readNear queues the stale changes wanted now ahead of those queued before (rounds scrolled past
  // are still read, after the ones on screen) and sends them out.
  function readNear(ws) {
    if (!ws || !state(ws)) return;
    const now = nearOf(ws).filter(s => { const c = changesOf(ws, s.n); return !c.ask && staleOf(c); }).map(s => s.n);
    const fresh = new Set(now);
    queues.set(ws, [...now, ...(queues.get(ws) || []).filter(n => !fresh.has(n))]);
    pump();
  }
  // pump sends the shown workspace's queue, READS_AT_ONCE of its own out at a time, each read taking
  // up to BATCH rounds from the head of the queue.
  function pump() {
    const ws = here(), q = queues.get(ws), most = isReview(ws) ? 1 : BATCH;
    while (q && q.length && (reading.get(ws) || 0) < READS_AT_ONCE) {
      const ns = [];
      while (q.length && ns.length < most) { const n = q.shift(), c = changesOf(ws, n); if (!c.ask && staleOf(c)) ns.push(n); }
      if (!ns.length) continue;
      reading.set(ws, (reading.get(ws) || 0) + 1);
      (ns.length === 1 ? loadChanges(ws, ns[0], false, true) : loadBatch(ws, ns)).finally(() => { reading.set(ws, reading.get(ws) - 1); pump(); });
    }
  }

  // loadBatch reads the changes after each round of ns in one request, in the background
  // (CB.reviews.roundBatch): each round's own answer, or the request's error, and one render for all.
  function loadBatch(ws, ns) {
    const cs = ns.map(n => changesOf(ws, n));
    const ask = CB.reviews.roundBatch(ws, ns, { background: true }).then(r => {
      const got = new Map((r.ok && r.json && Array.isArray(r.json.changes) ? r.json.changes : []).map(d => [d.from, d]));
      const at = Date.now();
      ns.forEach((n, i) => {
        const c = cs[i], d = got.get(n);
        c.ask = null;
        c.at = at;
        if (d && !d.error) { c.data = d; c.err = ''; } else c.err = (d && d.error) || (r.json && r.json.error) || r.text || 'no answer';
      });
      if (shown() && here() === ws) render();
    });
    for (const c of cs) c.ask = ask.then(() => c.data);
    return ask;
  }

  // nextOf is the round after n whose snapshot the changes after n run to, 0 for now.
  function nextOf(ws, n) {
    const r = U.snapRounds(state(ws)).find(x => x.n > n);
    return r ? r.n : 0;
  }

  // forget drops the changes read for a workspace once its rounds changed: the newest round's ran to
  // the work tree, and now run to the round after it.
  function forget(ws, st) {
    const view = isReview(ws) ? RV().view(ws) : null;
    const sig = JSON.stringify([((st && st.rounds) || []).map(r => [r.n, r.snapshots || null]), ((st && st.published) || []).map(p => [p.at, p.head]), ((view && view.prs) || []).map(p => [p.url, p.now || ''])]);
    if (roundsSig.get(ws) === sig) return;
    roundsSig.set(ws, sig);
    for (const k of [...changes.keys()]) if (k.startsWith(ws + '#') && !changes.get(k).ask) changes.delete(k);
  }

  // ---- drawing

  const markdown = text => {
    const box = document.createElement('div');
    box.className = 'rd-md tp-md';
    if (typeof renderMarkdownDoc === 'function' && typeof sanitizeMarkdownHTML === 'function') {
      const frag = sanitizeMarkdownHTML(renderMarkdownDoc(text));
      box.append(typeof dropForeignClasses === 'function' ? dropForeignClasses(frag) : frag);
    } else box.textContent = text;
    return box.outerHTML;
  };

  // whenText is when a round went out, in the one time format of every pane (paneutil.when).
  const whenText = ms => (ms ? P.when(ms) : '');
  // dated is the moment a round is dated by: its send (roundsutil's when), the same one Comments says.
  const dated = s => s.when || s.at;

  let root = null; // the pane's .pa, made once: its list is drawn anew, the detail is the drill's
  function ensureRoot() {
    if (root && root.parentElement === pane) return root;
    pane.textContent = '';
    root = document.createElement('div');
    root.className = 'tp pa rd';
    root.innerHTML = '<div class="rd-vb rd-bw"></div><div class="pa-drill-list"></div>';
    pane.append(root);
    wire(root);
    if (CB.pane.scale) CB.pane.scale(root, () => { if (drill) drill.sync(); drawBand(); });
    if (CB.pane.tagsFit) CB.pane.tagsFit(root);
    if (CB.pane.counts) CB.pane.counts(root);
    return root;
  }
  const listEl = () => (root ? root.querySelector('.pa-drill-list') : null);

  // roundCtx is what a round's one state (reviewutil.roundPhase) reads beside the round itself: what
  // the workspace's agent does, as the header chip reads it (the inventory's item), and the round
  // whose Send was just clicked. Every stat of the pane is made with it, so the pane and the chip agree.
  const roundCtx = ws => ({ agent: R.agentOf(CB.inventory && has(CB.inventory, 'get') ? CB.inventory.get(ws) : null), sending: sendingOf(ws) });
  const sendingOf = ws => { const s = ws && CB.reviews && has(CB.reviews, 'sending') ? CB.reviews.sending(ws) : null; return s ? +s.round || 0 : 0; };
  const statsOf = ws => (isReview(ws) ? U.reviewRounds(state(ws), RV().view(ws), RV().ctx(ws)) : U.roundStats(state(ws), roundCtx(ws)));
  // convOf is the convergence of a list: comments per round, or open comments per review.
  const convOf = stats => (stats.length && stats[0].review ? U.reviewConv(stats) : U.convOf(stats));
  const statOf = (ws, id) => statsOf(ws).find(s => s.id === id) || null;
  // diffsOf are the sizes of the changes after each round, as read so far: id → {adds, dels, files}.
  function diffsOf(ws, stats) {
    const out = {};
    // a round mixed with the base's own change is not sized, so it takes no part in the scale
    for (const s of stats) { const c = changes.get(ws + '#' + s.n); if (c && c.data) { const t = U.changesTotals(c.data); if (!U.isMixed(t)) out[s.id] = { adds: t.adds, dels: t.dels, files: t.files }; } }
    return out;
  }

  const barHTML = (s, of, cls = '') => `<div class="rd-bar${cls}">${s.total ? P.stack(s.parts, { of }) : '<span class="rd-zero" title="No comments"></span>'}</div>`;
  const lblHTML = s => (s.total ? P.lbl(s.labels || s.parts) : `<div class="pa-lbl"><span>${P.glyph('ok', '')}${h(U.noneText(s))}</span></div>`);
  function diffHTML(ws, s, of) {
    const c = changes.get(ws + '#' + s.n);
    if (s.review) return reviewDiffHTML(s, c, of);
    if (!s.snapshots) return '<div class="rd-dbar"><span class="pa-stat" title="This round went out before Workbench kept a snapshot of the code with each round">change not recorded</span></div>';
    if (c && c.err) return `<div class="rd-dbar"><span class="pa-stat rd-errtext" title="${h(c.err)}">cannot read the change</span></div>`;
    if (!c || !c.data) return '<div class="rd-dbar"><span class="pa-stat">reading the change…</span></div>';
    const t = U.changesTotals(c.data);
    if (!t.files) return s.live ? '<div class="rd-dbar"><span class="pa-stat">no changes yet</span></div>' : '';
    if (U.isMixed(t)) return `<div class="rd-dbar"><span class="pa-stat rd-unsized" title="${h(U.unsizedTip(t, s.n))}">${h(U.unsizedText(t))}</span></div>`;
    const merged = U.mergedText(t);
    return `<div class="rd-dbar" title="${h(U.changesTitle(s.n, t.to))}${merged ? h(`\n${merged}${t.merged.mixed ? '' : ': the size is the ticket\'s own change'}`) : ''}">${P.diff(t.adds, t.dels, { of, width: 150, files: t.files })}</div>`;
  }
  // reviewDiffHTML is a review's change bar: what its PRs changed since it, read from the worktrees;
  // a push the space has not fetched yet says so in place of a size.
  function reviewDiffHTML(s, c, of) {
    if (c && c.err) return `<div class="rd-dbar"><span class="pa-stat rd-errtext" title="${h(c.err)}">cannot read the change</span></div>`;
    if (!c || !c.data) return '<div class="rd-dbar"><span class="pa-stat">reading the change…</span></div>';
    const t = U.changesTotals(c.data), behind = (c.data.repos || []).some(r => r.behind);
    const since = `What its PRs changed since review ${s.n}, up to ${t.to ? `review ${t.to}` : 'their heads now'}`;
    if (!t.files) return behind ? '<div class="rd-dbar"><span class="pa-stat" title="The space has not fetched the newest push: Update to latest brings it in">not up to date · update to see</span></div>' : '';
    if (U.isMixed(t)) return `<div class="rd-dbar"><span class="pa-stat rd-unsized" title="${h(since)}: the base branch came in with it">${h(U.unsizedText(t))}</span></div>`;
    return `<div class="rd-dbar" title="${h(since)}${behind ? '\nA PR is not up to date: its newest push is not counted' : ''}">${P.diff(t.adds, t.dels, { of, width: 150, files: t.files })}</div>`;
  }
  const resultName = x => (x.kind === 'qa' ? `QA ${{ pass: 'passed', fail: 'failed', run: 'running', unfinished: 'not finished' }[x.state]}` : x.name);
  function checksHTML(s) {
    if (s.results.length) return `<div class="rd-ckrow">${s.results.map(x => P.ck(x.st, U.chipName(resultName(x)), [resultName(x), x.summary, x.took].filter(Boolean).join(' · '))).join('')}</div>`;
    return ''; // nothing recorded: say nothing here (the Checks view explains it once)
  }
  const failHTML = s => (s.fail ? `<div class="rd-failln">${h([s.fail.name, s.fail.summary].filter(Boolean).join(': '))}</div>` : '');
  // The one line under a round that is not at rest, by its phase: being sent, with the agent at
  // work, the agent stopped on it (with the header's Resume or Start, run from here), or queued.
  // A review's live line is the agent re-checking the author's answers, with Watch (its terminal).
  const S2 = () => (typeof reviewstageutil !== 'undefined' ? reviewstageutil : null);
  const liveText = s => (s.review ? (S2() ? S2().recheckLine(s.liveN) : 'The agent is re-checking the answers…').replace(/…$/, '') : s.phase.id === 'sending' ? `Sending round ${s.n} to the agent` : `Agent · working on round ${s.n}`);
  const liveHTML = s => (s.live ? `<div class="rd-live"${s.review ? ' role="status"' : ''}>${P.glyph('run', '')}<span>${h(liveText(s))}…</span><span class="pa-q">${h(s.took.replace(' so far', ''))}</span>`
    + `${s.review ? `<button class="tp-link" data-rd="watch" title="Shows the agent's terminal">Watch${P.ic('arrow', 11)}</button>` : ''}</div>` : '');
  // recheckHTML is the newest review's ask: the agent re-checks the author's answers against the
  // code. Busy (CB.busy) while it is asked for, off while it runs.
  function recheckHTML(ws, s) {
    if (!s.review || !s.latest || !RV()) return '';
    const b = !s.total ? P.btn('Ask the agent to re-check', { data: { rd: 'recheck' }, disabled: true, tip: 'This review posted no comments to re-check' })
      : RV().starting(ws) ? '<button class="tp-btn" data-rd="recheck">Starting the re-check…</button>'
      : s.live ? '<button class="tp-btn" data-rd="recheck" disabled title="The agent is re-checking the answers now">Re-checking…</button>'
        : P.btn('Ask the agent to re-check', { data: { rd: 'recheck' }, tip: 'Runs the review agent to check the author\'s answers against the code; nothing posts' });
    return `<div class="tp-btns rd-recheck">${b}</div>`;
  }
  // busyRecheck keeps an ask's button busy on each one drawn anew while the re-check is asked for.
  function busyRecheck(ws) {
    const ask = isReview(ws) ? RV().busy(ws) : null;
    if (!ask || !CB.busy || !root) return;
    for (const b of root.querySelectorAll('[data-rd="recheck"]')) if (!(CB.busy.is && CB.busy.is(b))) CB.busy(b, ask, { quiet: true, delay: 0 }).catch(() => {});
  }
  // a queued round says what it waits for and offers to send it now where it is read
  // (Comments has Edit and Cancel round beside it)
  const queuedHTML = s => (s.queued ? `<div class="rd-qrow"><div class="rd-queued">Queued · ${h(R.queuedWhy(s.phase))}</div>${sendNowHTML(s)}</div>` : '');
  // Send now is off, with why, while the round's agent has not registered yet (Z7-09)
  const sendNowHTML = s => { const why = R.sendNowWhy({ lastError: s.phase.error }); return `<button class="tp-link" data-rd="sendnow" data-n="${s.n}"${why ? ` disabled title="${h(why)}"` : ' title="Interrupts the agent and sends the round now"'}>Send now${P.ic('arrow', 11)}</button>`; };
  function stoppedHTML(ws, s) {
    if (!s.stopped) return '';
    const p = CB.shell && CB.shell.primary && has(CB.shell.primary, 'current') ? CB.shell.primary.current(ws) : null;
    const act = p && /^(resume|start|signin-resume)$/.test(p.id) ? `<button class="tp-link" data-rd="resume" title="${h(p.consequence || p.label)}">${h(p.label)}${P.ic('arrow', 11)}</button>` : '';
    return `<div class="rd-stopped">${P.glyph('fail', '')}<span>The agent stopped before it answered round ${s.n}</span><span class="pa-sp"></span>${act}</div>`;
  }

  // roundHTML is a round in the list: it never folds; Enter or a click opens its detail. The card is
  // its title, when and how long, its bar and counts; the verdict shows only where it is not the
  // usual one (approved, PR feedback) and the checks only where one failed: the rest is the detail's.
  function roundHTML(ws, s, scale) {
    const meta = s.review ? [s.who, whenText(dated(s)), s.label].filter(Boolean).join(' · ')
      : [whenText(dated(s)), s.kind === 'changes' || s.kind === 'agent' ? '' : s.label, s.total ? '' : U.noneText(s).replace(/^approved, | from GitHub$/g, '')].filter(Boolean).join(' · ');
    const more = s.review ? `${s.live ? liveHTML(s) : ''}${recheckHTML(ws, s)}` : '';
    return `<div class="rd-rb" data-id="${h(s.id)}" data-st="${h(s.state)}" role="button" tabindex="0" aria-label="${h(s.title)}: open its ${s.review ? 'note' : 'hand-off note'}, comments, changes and checks">`
      + `<div class="rd-rh">${P.glyph(s.state)}<b>${h(s.title)}</b><span class="m" title="${h(fullTime(dated(s)))}">${h(meta)}</span><span class="pa-sp"></span><span class="rd-mini" title="${h((s.labels || s.parts).map(p => `${p[1]} ${p[2]}`).join(' · '))}">${s.total ? P.stack(s.parts, { of: scale.n, small: true }) : ''}</span>${tookHTML(s)}</div>`
      + `${s.total || s.failed || s.queued || s.stopped || s.phase.id === 'sending' || more ? `<div class="rd-in">${barHTML(s, scale.n)}${lblHTML(s)}${s.failed ? checksHTML(s) : ''}${failHTML(s)}${queuedHTML(s)}${stoppedHTML(ws, s)}${s.phase.id === 'sending' ? liveHTML(s) : ''}${more}</div>` : ''}</div>`;
  }

  // tookHTML is how long a round took, said as such ("took 16m"; a live one "3m so far"); in a split
  // list under 760 the word goes and the title stays.
  const tookHTML = s => (s.took ? (s.live || s.queued || s.stopped ? `<span class="pa-q rd-took" title="Since the round was sent">${h(s.took)}</span>`
    : s.review ? `<span class="pa-q rd-took" title="From the review to the author's last answer"><span class="w">answered in </span>${h(s.took)}</span>`
      : `<span class="pa-q rd-took" title="From the send to the agent's answer"><span class="w">took </span>${h(s.took)}</span>`) : '');
  // draftingHTML is the round being written: not a round yet but the way to its drafts, so it is a
  // link line, not a row that opens a detail. The moment its Send is clicked it reads sending, until
  // the server's answer makes it a round of the list.
  // Its count is what Send carries (commentsutil.counts and going: the drafts going, the open comments
  // of earlier rounds going again, and the drafts left out).
  // With no drafts it keeps its place in a list of rounds, off, saying so (w127e).
  const draftingHTML = (m, sending = 0, st = null, listed = false) => {
    const n = C() && st ? C().counts(st.comments) : null, again = C() && st && C().going ? C().going(st.comments, st).again : 0;
    const text = U.draftingText(m.next, n ? { going: n.in, out: n.out - n.kept, again } : { going: m.drafts.length });
    if (!m.drafts.length) return listed ? noDraftsHTML(`Drafting round ${m.next} · no drafts`, 'No drafts yet: comment in the diff, and they collect in Comments') : '';
    return m.drafts.length ? `<button class="rd-drafting"${sending === m.next ? ' data-st="sending"' : ''} data-rd="comments" title="The drafts are in Comments; the header's Send round sends them">${P.glyph(sending === m.next ? 'run' : 'draft')}<span class="m">${sending === m.next ? `Sending round ${m.next} to the agent…` : h(text)}</span><span class="pa-sp"></span>`
    + `<span class="tp-link"><span class="w">Comments</span>${P.ic('arrow', 11)}</span></button>` : '';
  };

  const noDraftsHTML = (text, why) => `<button class="rd-drafting" data-rd="comments" disabled title="${h(why)}">${P.glyph('draft')}<span class="m">${h(text)}</span><span class="pa-sp"></span><span class="tp-link"><span class="w">Comments</span>${P.ic('arrow', 11)}</span></button>`;

  // reviewTopHTML heads a review space's list: what could not be read (GitHub, a PR), then the review
  // being written, its drafts not published yet, a way to them in Comments.
  function reviewTopHTML(ws, stats) {
    const failed = RV() ? RV().failed(ws) : '', errs = [...(failed ? [`Cannot read GitHub (${failed}): this is what was read last`] : []), ...((stats[0] && stats[0].errors) || [])];
    const drafts = ((state(ws) || {}).comments || []).filter(c => c && (c.status === 'draft' || c.status === 'outdated') && !c.round && !c.github).length;
    return `${errs.length ? `<div class="rd-pad">${P.note(h(errs.join(' · ')))}</div>` : ''}`
      + (drafts ? `<button class="rd-drafting" data-rd="comments" title="The drafts are in Comments; the header's Submit to GitHub… posts them">${P.glyph('draft')}<span class="m">${h(U.reviewDraftingText(stats.length + 1, drafts))}</span><span class="pa-sp"></span><span class="tp-link"><span class="w">Comments</span>${P.ic('arrow', 11)}</span></button>`
        : stats.length ? noDraftsHTML(`Drafting review ${stats.length + 1} · no drafts`, 'No drafts yet: comment in the diff; Submit to GitHub… posts them') : '');
  }
  const reviewEmptyHTML = ws => (RV() && !RV().view(ws) ? P.loading({ rows: 3, waited: false }) : P.empty({ title: 'No review posted yet', foot: 'Each review you publish to GitHub is a round here, with what came of its comments.' }));

  // capped gives a convergence its counts as the tooltip and label, cut to roundsutil.seqText (41 rounds)
  const capped = (html, c) => html.replace(/aria-label="[^"]*" title="[^"]*"/, `aria-label="${h(c.text)}" title="${h(c.text)}"`);
  const emptyHTML = () => P.empty({ title: 'No rounds yet', rows: [{ icon: 'comment', text: 'You comment: drafts collect in Comments' }, { icon: 'arrow', text: 'You send the round, from the header chip or ⌘↵' },
    { icon: 'bot', text: 'The agent fixes, replies or skips; its hand-off note lands here' }, { icon: 'check', text: 'You resolve, or go again: each round keeps its own diff' }],
    action: P.btn('Open Comments', { data: { rd: 'comments' } }), foot: 'A round is one batch of comments sent to the agent, and what came back.' });

  // FIT is the room a convergence column and the reading take, small and large (rounds.css's
  // widths); fitted draws only the columns the pane holds (roundsutil.fitCols): the first round, a
  // gap for the ones between and the newest, with the reading always whole.
  const FIT = { small: { pitch: 27, reserve: 120, pad: 24 }, big: { pitch: 29, reserve: 150, pad: 32 } };
  const paneWidth = () => (root ? root.getBoundingClientRect().width : 0);
  const fitOf = big => U.fitCount(paneWidth(), big ? FIT.big : FIT.small);
  const GAP = /<span><em>0<\/em><i style="height:0px"><\/i><u>…<\/u><\/span>/;
  function fitted(c, big) {
    const cols = U.fitCols(c.cols, fitOf(big)), gap = cols.find(x => x.gap);
    const html = capped(P.conv(cols, { word: c.word || ' ' }), c).replace('class="pa-conv"', `class="pa-conv rd-conv${big ? ' big' : ''}"`);
    return gap ? html.replace(GAP, `<span class="rd-gap" title="${h(gap.count === 1 ? gap.from : `${gap.from} to ${gap.to}`)}: not drawn, the pane is too narrow"><u>…</u></span>`) : html;
  }
  const convHTML = stats => fitted(convOf(stats), false);
  // lineHTML is the convergence as one line, clipped to the list column: its visual where the pane is
  // short (docked bottom). The columns are the counts; the words are only the trend and the change.
  function lineHTML(stats) {
    const c = convOf(stats), said = P.convSays(c.cols.map(x => x.n), { word: c.word, since: c.cols.length ? c.cols[0].label : '' });
    return `<div class="rd-vl" title="${h(c.text)}">${P.convMini(U.recentCols(c.cols)).replace('pa-conv-mini', 'pa-conv-mini rd-tiny').replace(/aria-label="[^"]*"/, `aria-label="${h(c.text)}"`)}<b>${h(said.word)}</b><span class="pa-q">${h(said.delta)}</span></div>`;
  }

  // hasCtx says whether the pane is wide enough for the round's comments as a third column.
  const hasCtx = () => !!root && root.getBoundingClientRect().width >= P.TIER.ctx;
  const sentText = s => { if (s.review) return [`posted ${whenText(dated(s))}`, s.tookText].filter(Boolean).join(' · '); const took = s.stopped ? s.phase.word : s.took ? (s.live || s.queued ? s.took : `took ${s.took}`) : ''; return [`${s.queued ? 'queued' : s.round.delivered ? 'sent' : 'recorded'} ${whenText(dated(s))}`, took].filter(Boolean).join(' · '); };

  // bandWideHTML is the visual where the pane is wide (maximized): the whole review and nothing of
  // one round: the convergence large with its reading. A round's own bar, counts, change and checks
  // are in its detail, once.
  const bandWideHTML = stats => fitted(convOf(stats), true);
  function drawBand() {
    const el = root && root.querySelector(':scope > .rd-vb');
    if (!el) return;
    const ws = here(), stats = ws && state(ws) ? statsOf(ws) : [];
    const html = stats.length && root.dataset.tier === 'wide' ? bandWideHTML(stats) : '';
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  // ---- a round's detail

  const viewKey = (ws, id, view) => `${ws}#${id}#${view}`;
  // rowOpen is the row open in place in a view: the one picked, else a failing check's output.
  function rowOpen(ws, s, view) {
    const k = viewKey(ws, s.id, view);
    return openRows.has(k) ? openRows.get(k) : view === 'checks' ? U.openResult(s) : '';
  }

  // bandHTML is a round's head in its detail, the one place its outcome shows whole: when it went
  // and how long it took (titled: left out where the detail's own bar says it), its bar and counts,
  // and the size of its change. Its checks are the Checks chip's (which turns red on a failure) and
  // how it compares with the round before is in its Note.
  function bandHTML(ws, s, stats, { titled = false } = {}) {
    const scale = U.scaleOf(stats, diffsOf(ws, stats));
    // a review's detail keeps the ask its block in the list has: the list is hidden or a column of names
    const ask = s.review ? `${s.live ? liveHTML(s) : ''}${recheckHTML(ws, s)}` : '';
    return `<div class="rd-band">${titled ? '' : `<div class="rd-bm">${h(sentText(s))}</div>`}${s.total ? barHTML(s, 0, ' big') : ''}${lblHTML(s)}${s.snapshots ? diffHTML(ws, s, scale.diff) : ''}${ask}</div>`;
  }
  // sinceHTML is how a round compares with the one before it, in its Note; a change of no lines on
  // either side is left out.
  function sinceHTML(ws, s, stats) {
    const since = U.sinceOf(stats, s.id, diffsOf(ws, stats));
    if (!since || since.first) return '';
    return `<p class="rd-since">Since ${h(since.prev.toLowerCase())}: <b>${since.from} → ${since.to}</b> comments${since.diffFrom && since.diffTo ? ` · change ${h(since.diffFrom)} → <b>${h(since.diffTo)}</b>` : ''}</p>`;
  }

  function chipsHTML(ws, s, on, { comments = true } = {}) {
    const c = changes.get(ws + '#' + s.n), t = c && c.data ? U.changesTotals(c.data) : null, files = t && !U.isMixed(t) ? t.files : '';
    const items = [{ id: 'note', label: 'Note' }, { id: 'comments', label: 'Comments', count: s.total }, { id: 'changes', label: 'Changes', count: files || '' }, { id: 'checks', label: 'Checks', count: s.results.length || '', st: s.failed ? 'fail' : '' }];
    return P.drillChips(items.filter(x => comments || x.id !== 'comments').map(x => ({ ...x, on: x.id === on })), P.iconBtn('more', { tip: 'More', data: { rd: 'more', n: s.n } }));
  }

  const kv = (k, v) => P.kv(k, v);
  // sentHTML is what went out, in one line: who sent how many comments when, and of what; your own
  // summary of the round, labelled, before it. How it reached the agent is behind "What was sent"
  // and shows here only while it has not, or failed to.
  function sentHTML(ws, s) {
    const r = s.round, st = U.stateOf(r, true), covers = r.scope ? R.scopeText(r.scope, repoLabel) : 'everything';
    const tip = `${st.text}${st.at ? ` · ${fullTime(st.at)}` : ''}`;
    const link = r.feedback ? `<button class="tp-link" data-rd="feedback" data-n="${s.n}" title="${h(tip)}">What was sent${P.ic('arrow', 11)}</button>`
      : `<button class="tp-link" data-rd="feedback" data-n="${s.n}" disabled title="Not recorded for this round">What was sent${P.ic('arrow', 11)}</button>`;
    const stuck = st.error || !r.delivered ? kv('Reached', `<span class="rd-state ${h(st.id)}">${h(st.text)}${st.error ? ` · last try: ${h(st.error)}` : ''}</span>`) : '';
    return `${r.summary ? `<div class="rd-dsec"><div class="tp-h">Your summary</div><div class="rd-yours">${markdown(r.summary)}</div></div>` : ''}`
      + `<div class="rd-dsec"><div class="tp-h">Sent<span class="pa-sp"></span>${link}</div><p class="rd-sentl" title="${h(fullTime(dated(s)))}">${h(R.authorLabel(r) || 'You')} sent ${s.total} comment${s.total === 1 ? '' : 's'} ${h(whenText(dated(s)))} (${h(covers)})</p>${stuck}${sinceHTML(ws, s, statsOf(ws))}</div>`;
  }

  const KIND_ST = { ok: 'ok', skp: 'skip', open: 'open', run: 'run', wait: 'wait', fail: 'fail' };
  const kindGlyph = k => (k === 'rp' ? `<i class="pa-g" data-st="none">${P.ic('reply', 12)}</i>` : P.glyph(KIND_ST[k] || 'open'));
  const C = () => (typeof commentsutil !== 'undefined' ? commentsutil : null);
  const placeOf = c => (C() ? C().placeOf(c) : U.whereOf(c));
  // plStyle sets the place column of a round's comment rows to its longest place (paneutil.placeCols).
  const plStyle = s => ` style="--pa-pl:${P.placeCols(s.comments.map(placeOf))}"`;

  // commentRows are a round's comments by what came of them; a click goes to the comment's line in
  // the editor (CB.pane.reveal) and opens the row in place to what the agent did, its evidence and
  // Reopen. Rounds never draws the thread: that is Comments'.
  function commentRows(ws, s, view) {
    const on = rowOpen(ws, s, view), W = U.PART_WORDS.ticket;
    return s.comments.map(c => {
      const k = U.outcomeKind(c), r = c.resolution || {}, open = on === c.id;
      const detail = open ? `${CB.pane.words(r.did || c.body)}${(r.evidence || []).map(x => `<div class="rd-evd">${P.ic('file', 12)}<span>${h(x)}</span></div>`).join('')}`
        + `${r.verified ? `<div class="rd-evd">${P.ic('check', 12)}<span>verified</span><span class="pa-q">checked by the agent</span></div>` : ''}`
        + `<div class="tp-btns">${P.btn('Reopen', { data: { rd: 'reopen', id: c.id }, ...reopenOf(c) })}</div>` : '';
      const lead = P.leadLine(c.body);
      return P.commentRow({ id: c.id, glyph: kindGlyph(s.live && k === 'open' ? 'run' : k), st: KIND_ST[k] || 'open', place: placeOf(c), text: lead.text, tag: lead.tag, word: s.live && k === 'open' ? '' : c.status === 'outdated' ? 'outdated' : W[k], tone: k === 'rp' ? 'you' : '', open, detail, menu: false });
    }).join('');
  }

  // reopenOf is a round's comment's Reopen: on for one resolved here, off with why otherwise (w127e)
  const reopenOf = c => (c.github ? { disabled: true, tip: 'Resolved on GitHub: reopen it there' } : c.status !== 'resolved' ? { disabled: true, tip: 'Not resolved: it is still open' }
    : { tip: 'Opens the comment again: it goes with the next round' });

  // noteHTML is the agent's note with each comment named by its place, a link to its line (Z6-17).
  function noteHTML(ws, s) {
    const { text, places } = U.notePlaces(s.note.text, s.comments, placeOf);
    return places.reduce((html, [token, id, place]) => html.split(token).join(`<button class="tp-link rd-np" data-rd="cmt" data-id="${h(id)}" title="Go to the comment">${h(place)}</button>`), markdown(text));
  }

  // noteView is the round's hand-off note. rows: whether a live round lists its comments so far here
  // (not where they have a column of their own beside it).
  function noteView(ws, s, { rows = true } = {}) {
    if (s.live) {
      const done = s.comments.filter(c => U.outcomeKind(c) !== 'open');
      return `<div class="rd-dsec"><div class="tp-h">Hand-off note</div>${liveHTML(s)}<p class="tp-none">The agent writes the note when the round ends. Until then this is live: what it is on, and what it has finished.</p></div>`
        + `${rows ? `<div class="rd-dsec np"><div class="tp-h rd-pad">So far<span class="rd-hn">${done.length} of ${s.total}</span><span class="pa-sp"></span><button class="tp-link" data-rd="incomments" data-n="${s.n}">In Comments${P.ic('arrow', 11)}</button></div>${commentRows(ws, s, 'note') || '<p class="tp-none rd-pad">Nothing sent with this round.</p>'}</div>` : ''}${sentHTML(ws, s)}`;
    }
    const lead = s.note && s.note.summary ? `<p class="rd-sum">${h(s.note.summary)}</p>` : '';
    const body = s.note ? lead + (s.note.text ? noteHTML(ws, s) : '') : `<p class="tp-none">${s.queued || !s.round.delivered ? 'The round is not with the agent yet.' : s.stopped ? 'The agent stopped before it wrote a note for this round.' : 'No hand-off note was recorded for this round.'}</p>${stoppedHTML(ws, s)}`;
    return `<div class="rd-dsec"><div class="tp-h">Hand-off note<span class="pa-sp"></span>${s.note ? `<span class="pa-q" title="${h(fullTime(s.note.at))}">agent · ${h(whenText(s.note.at))}</span>` : ''}</div>${body}</div>${sentHTML(ws, s)}`;
  }

  function commentsView(ws, s) {
    const rows = commentRows(ws, s, 'comments'), gone = s.missing ? `<p class="tp-none rd-pad">${s.missing.toLocaleString()} resolved long ago, no longer kept here: the round's file has ${s.missing === 1 ? 'it' : 'them'}.</p>` : '';
    const declined = s.comments.filter(c => (c.resolution || {}).declined).length, newest = statsOf(ws).find(x => x.kind !== 'approved' && x.kind !== 'github');
    const offWhy = !declined ? 'The agent declined no comments in this round' : !newest || newest.id !== s.id ? 'Follow-ups are filed from the newest round' : '';
    const follow = `<div class="tp-btns rd-pad"><button class="tp-btn tp-quiet" data-rd="followups"${offWhy ? ` disabled title="${h(offWhy)}"` : ' title="Asks the agent to propose a Jira follow-up for each; you apply each card"'}>${declined ? `File ${declined} Jira follow-up${declined === 1 ? '' : 's'}…` : 'File Jira follow-ups…'}</button></div>`;
    return `<div class="rd-dsec np"><div class="tp-h rd-pad">What came of each comment<span class="pa-sp"></span><button class="tp-link" data-rd="incomments" data-n="${s.n}" title="The threads are in Comments">In Comments${P.ic('arrow', 11)}</button></div>`
      + `${rows || (gone ? '' : `<p class="tp-none rd-pad">${s.github ? `This round sent ${s.github} thread${s.github === 1 ? '' : 's'}, review${s.github === 1 ? '' : 's'} or comment${s.github === 1 ? '' : 's'} from GitHub: see PRs, under Feedback.` : 'This round sent no comments.'}</p>`)}${gone}${follow}</div>`;
  }

  function fileHTML(n, f, { act = 'file', tip = 'show the diff of the rounds' } = {}) {
    const stat = f.binary ? '<span class="pa-q">binary</span>' : `<span class="rd-add">+${f.adds}</span><span class="rd-del">${f.dels ? '−' + f.dels : ''}</span>`;
    return `<button class="rd-fr" data-rd="${act}" data-n="${n}" data-rel="${h(f.rel)}" title="${h(U.STATUS_WORDS[f.status] || f.status)}: ${h(f.rel)}: ${h(tip)}">${P.ic('file', 12)}<span class="rd-fp">${h(f.rel)}</span><span class="pa-sp"></span>${stat}</button>`;
  }

  function changesView(ws, s) {
    if (!s.snapshots) return '<div class="rd-dsec"><div class="tp-h">Changes after this round</div><p class="tp-none">Not recorded: this round went out before Workbench kept a snapshot of the code with each round.</p></div>';
    const c = changes.get(ws + '#' + s.n);
    if (c && c.err) return `<div class="rd-dsec">${P.err({ title: 'Cannot read what changed after this round', why: c.err, actions: P.btn('Try again', { data: { rd: 'reload', n: s.n } }) })}</div>`;
    if (!c || !c.data) return `<div class="rd-dsec">${P.skeleton(3)}</div>`;
    const t = U.changesTotals(c.data), to = t.to ? `round ${t.to}` : 'now', repos = c.data.repos || [];
    const files = repos.flatMap(r => [r.error ? `<p class="rd-errtext">${h(repoLabel(r.repo))}: ${h(r.error)}</p>` : '', ...(r.files || []).map(f => fileHTML(s.n, f)), r.cut ? '<p class="tp-none">More files changed than are listed here.</p>' : '']).join('');
    const known = repos.filter(r => Array.isArray(r.commits)), commits = known.flatMap(r => r.commits);
    const said = s.note && s.note.commits ? kv('Agent', `<span class="rd-fp">${h(s.note.commits)}</span>`) : '';
    const log = !known.length ? (said ? '' : '<p class="tp-none">Commits between the rounds: not recorded.</p>') : !commits.length ? '<p class="tp-none">No commits between: the changes are uncommitted work.</p>'
      : commits.map(k => `<div class="rd-fr rd-commit" title="${h(k.sha)}">${P.ic('commit', 12)}<span class="rd-fp">${h(k.short)} · ${h(k.subject)}</span><span class="pa-sp"></span><span class="pa-q">${h(whenText(Date.parse(k.at || '') || 0))}</span></div>`).join('');
    // what came in from the base is said first, above the files; mixed with them, the files are folded
    const merged = U.mergedText(t) ? `<p class="tp-none rd-merged">${h(U.mergedText(t))}</p>` : '';
    const listed = files && U.isMixed(t) ? P.fold('Files', String(t.files), { open: false, id: 'mixed', body: files }) : files;
    return `<div class="rd-dsec"><div class="tp-h">${h(s.title)} → ${h(to)}</div>${merged}${listed || `<p class="tp-none">${s.live ? 'No changes yet.' : 'No file changed in this round.'}</p>`}`
      + `<div class="tp-btns">${P.btn('Open all', { data: { rd: 'inchanges', n: s.n }, ...(files ? { tip: 'Opens the diff of this round in the editor, the Changes view listing its files; a click on a file opens that file\'s' } : { disabled: true, tip: 'No file changed in this round' }) })}</div></div>`
      + `<div class="rd-dsec"><div class="tp-h">${commits.length ? `${commits.length} commit${commits.length === 1 ? '' : 's'}` : 'Commits'}</div>${log}${said}</div>`
      + `<div class="rd-dsec"><div class="tp-h">Snapshot</div>${kv('Kept', `as the round went out · ${h(whenText(dated(s)))}`)}${kv('Repos', h(Object.keys(s.round.snapshots || {}).map(repoLabel).join(', ')))}</div>`;
  }

  function checksView(ws, s) {
    const on = rowOpen(ws, s, 'checks'), head = `<div class="tp-h rd-pad">Tests and QA of this round<span class="pa-sp"></span><button class="tp-link" data-rd="qa" title="The captures and the QA reports are in QA">QA${P.ic('arrow', 11)}</button></div>`;
    if (!s.results.length) return `<div class="rd-dsec np">${head}<p class="tp-none rd-pad">${s.live ? 'The checks land when the round ends.' : s.note ? 'Not recorded: the agent kept no tests or QA as data with this round. Its note may say what it ran.' : 'Not recorded.'}</p></div>`;
    return `<div class="rd-dsec np">${head}${s.results.map((x, i) => {
      const open = on === String(i);
      const detail = open ? `${x.output ? `<pre class="rd-tout">${h(x.output)}</pre>` : '<p class="tp-none">No output was kept for this check.</p>'}<div class="tp-btns">${P.btn('Copy output', { quiet: true, data: { rd: 'copyout', n: s.n, i }, ...(x.output ? {} : { disabled: true, tip: 'No output was kept for this check' }) })}</div>` : '';
      return P.row({ id: String(i), st: x.st, label: x.kind === 'qa' && !/^qa/i.test(x.name) ? `QA · ${x.name}` : x.name, text: x.summary || { pass: 'passed', fail: 'failed', run: 'running' }[x.state], ev: h(x.took), open, detail, cls: 'rd-ck' });
    }).join('')}</div>`;
  }

  // ---- a review's detail (a review space): the review as posted, its comments with their answers,
  // what its PRs changed since and their CI now

  const reviewWords = { request_changes: 'changes requested', approve: 'approved', comment: 'commented' };
  // reviewNoteView is the review as posted, PR by PR, and your re-review note on what came of it.
  function reviewNoteView(ws, s) {
    const posted = s.records.map(p => kv(U.prRef(p.url), `${h(reviewWords[p.event] || p.event || 'posted')} · ${p.reviewURL ? `<a class="tp-link" href="${h(p.reviewURL)}" target="_blank" rel="noopener" title="Opens the review on GitHub">On GitHub${P.ic('arrow', 11)}</a>` : `<button class="tp-link" disabled title="Posted before Workbench kept the review's link">On GitHub${P.ic('arrow', 11)}</button>`}`)).join('');
    const note = s.note ? `${s.note.summary ? `<p class="rd-sum">${h(s.note.summary)}</p>` : ''}${s.note.text ? markdown(s.note.text) : ''}`
      : '<p class="tp-none">No re-review note yet: the review agent writes one as it re-checks the answers.</p>';
    return `${s.live ? `<div class="rd-dsec">${liveHTML(s)}</div>` : ''}<div class="rd-dsec"><div class="tp-h">Re-review note<span class="pa-sp"></span>${s.note && s.note.at ? `<span class="pa-q" title="${h(fullTime(s.note.at))}">${h(s.note.by || 'agent')} · ${h(whenText(s.note.at))}</span>` : ''}</div>${note}</div>`
      + `<div class="rd-dsec"><div class="tp-h">Posted<span class="pa-sp"></span>${s.at ? `<span class="pa-q" title="${h(fullTime(s.at))}">${h(whenText(s.at))}</span>` : ''}</div>${posted || '<p class="tp-none">Posted before Workbench kept each review.</p>'}`
      + `${s.who ? `<p class="rd-sentl">${h(s.who[0].toUpperCase() + s.who.slice(1))}${s.tookText ? ` · ${h(s.tookText)}` : ''}</p>` : ''}${s.errors.length ? P.note(h(s.errors.join(' · '))) : ''}${sinceHTML(ws, s, statsOf(ws))}</div>`;
  }

  // answerRows are a review's comments as rows: your comment (its lead line) → their answer, its state,
  // and Verify / Reply on each; open, the comment and the answer whole and the thread on GitHub. A
  // click goes to the comment's line in the editor, as a round's comment row does.
  function answerRows(ws, s, view) {
    const on = rowOpen(ws, s, view), mark = markOf(ws);
    const author = mark ? (mark.prs || []).map(p => p.author).find(Boolean) || '' : '';
    return s.threads.map(t => {
      const k = s.kinds.get(t.id) || 'open', st = S2() ? S2().threadState(t) : { text: k, tone: '' }, open = on === t.id, c = findComment(ws, t.id);
      const last = (t.replies || []).slice(-1)[0], words = U.commentWords(t.body);
      const said = last ? `<span class="rd-who">${h(last.author || author)}:</span> ${h(U.commentWords(last.body).raw)}` : t.agentNote ? `<span class="rd-who">agent:</span> ${h(t.agentNote)}` : 'no answer yet';
      // open, the comment whole (past its "sAI:" line), every answer, and the thread on GitHub
      const detail = open ? `<div class="tp-crx">${CB.pane.words(String(t.body || '').replace(/^\s*sAI:[^\n]*\n+/, ''))}${(t.replies || []).map(r => `<p class="rd-reply-full"><b>${h(r.author || author)}:</b> ${h(r.body)}</p>`).join('')}`
        + `${t.agentNote ? `<p class="rd-reply-full"><b>agent:</b> ${h(t.agentNote)}</p>` : ''}<div class="tp-btns">${t.threadURL ? `<a class="tp-link" href="${h(t.threadURL)}" target="_blank" rel="noopener">The thread on GitHub${P.ic('arrow', 11)}</a>` : `<button class="tp-link" disabled title="${h(t.thread ? 'No thread link recorded' : 'Folded into the review\'s body: no thread on GitHub')}">The thread on GitHub${P.ic('arrow', 11)}</button>`}</div></div>` : '';
      const row = P.commentRow({ id: t.id, glyph: kindGlyph(k), st: KIND_ST[k] || 'open', place: c ? placeOf(c) : '', text: words.text, tag: `${U.prRef(t.pr)}${t.severity === 'blocking' ? ' · blocking' : ''}`,
        word: st.text, tone: st.tone === 'you' ? 'you' : '', open, menu: false, tip: words.raw });
      const key = `${ws}#${t.id}`, acts = `<div class="rd-acts"><button class="tp-btn tp-quiet" data-rd="verify" data-id="${h(t.id)}" title="${t.myCheck ? 'Takes back your check' : 'Marks that you checked the answer; nothing posts'}">${t.myCheck ? 'Unverify' : 'Verify'}</button>`
        + `<button class="tp-btn tp-quiet" data-rd="reply" data-id="${h(t.id)}"${t.thread ? ' title="Opens a reply to the thread on GitHub"' : ' disabled title="Folded into the review\'s body: no thread to reply on"'}>Reply…</button></div>`
        + (replying === key ? `<div class="rd-reply"><textarea class="rd-text" rows="2" spellcheck="true" placeholder="Your reply (Markdown)" aria-label="Your reply"></textarea><button class="tp-btn" data-rd="send" data-id="${h(t.id)}" title="Posts on the thread on GitHub as you">Reply on GitHub</button></div>` : '');
      const at = row.indexOf('</button>') + '</button>'.length;
      return `${row.slice(0, at)}${open ? detail : `<div class="rd-said${last || t.agentNote ? '' : ' dim'}">${said}</div>`}${acts}${row.slice(at)}`.replace('class="pa-row pa-cr', 'class="pa-row pa-cr rd-ans');
    }).join('');
  }
  const rowsOf = (ws, s, view) => (s.review ? answerRows(ws, s, view) : commentRows(ws, s, view));

  function reviewCommentsView(ws, s) {
    return `<div class="rd-dsec np"><div class="tp-h rd-pad">Your comments and their answers<span class="pa-sp"></span><button class="tp-link" data-rd="incomments" data-n="${s.n}" title="The comments are in Comments">In Comments${P.ic('arrow', 11)}</button></div>`
      + `${answerRows(ws, s, 'comments') || '<p class="tp-none rd-pad">This review posted no comments.</p>'}</div>`;
  }

  // reviewChangesView is what each PR of a review changed since, files and commits, from the
  // worktrees; GitHub's diff is a link beside. A PR the space has not fetched lately offers Update.
  function reviewChangesView(ws, s) {
    const c = changes.get(ws + '#' + s.n);
    if (c && c.err) return `<div class="rd-dsec">${P.err({ title: 'Cannot read what changed since this review', why: c.err, actions: P.btn('Try again', { data: { rd: 'reload', n: s.n } }) })}</div>`;
    if (!c || !c.data) return `<div class="rd-dsec">${P.skeleton(3)}</div>`;
    const mark = markOf(ws), prOf = dir => ((mark && mark.prs) || []).find(p => p.dir === dir) || null, short = x => String(x || '').slice(0, 7);
    return (c.data.repos || []).map(r => {
      const pr = prOf(r.repo), ref = pr ? U.prRef(pr.url) : r.repo, ghWhy = !pr ? '' : !r.from || !r.to ? 'Not recorded which commit the review saw' : r.from === r.to ? 'Not pushed since this review' : '';
      const gh = !pr ? '' : ghWhy ? `<button class="tp-link" disabled title="${h(ghWhy)}">On GitHub${P.ic('arrow', 11)}</button>`
        : `<a class="tp-link" href="${h(`${pr.url}/files/${r.from}..${r.to}`)}" target="_blank" rel="noopener" title="Opens on GitHub what changed since this review">On GitHub${P.ic('arrow', 11)}</a>`;
      const files = (r.files || []).map(f => fileHTML(s.n, f, { act: 'rfile', tip: 'open the file' })).join('');
      const update = r.behind ? P.btn('Update to latest', { data: { rd: 'update' }, tip: 'Brings the space\'s worktrees to their PRs\' heads; drafts on changed lines show as outdated' })
        : r.error ? P.btn('Update to latest', { data: { rd: 'update' }, disabled: true, tip: `Cannot read ${ref}'s worktree: ${r.error}` }) : P.btn('Up to date', { data: { rd: 'update' }, disabled: true, tip: 'The space has the PR\'s newest push' });
      const body = r.behind ? `<p class="tp-none">Not up to date: the space has not fetched ${h(ref)}'s newest push.</p>`
        : r.error ? `<p class="rd-errtext">${h(r.error)}</p>` : files || '<p class="tp-none">No file changed since.</p>';
      const commits = (r.commits || []).map(k => `<div class="rd-fr rd-commit" title="${h(k.sha)}">${P.ic('commit', 12)}<span class="rd-fp">${h(k.short)} · ${h(k.subject)}</span><span class="pa-sp"></span><span class="pa-q">${h(whenText(Date.parse(k.at || '') || 0))}</span></div>`).join('');
      const merged = r.merged && !r.merged.mixed ? `<p class="tp-none rd-merged">${h(r.merged.base || 'The base branch')} was merged in between${r.merged.files ? ` · ${r.merged.files} file${r.merged.files === 1 ? '' : 's'} not shown` : ''}</p>` : '';
      const same = !r.behind && !r.error && r.from && r.from === r.to;
      const span = same ? 'not pushed since' : `${short(r.from)} → ${r.behind ? 'not fetched' : short(r.to)}`;
      return `<div class="rd-dsec"><div class="tp-h">${h(ref)}<span class="pa-q rd-span">${h(span)}</span><span class="pa-sp"></span>${gh}</div>${merged}${same ? '' : body}${r.cut ? '<p class="tp-none">More files changed than are listed here.</p>' : ''}<div class="tp-btns">${update}</div>`
        + `${commits ? `<div class="tp-h">${r.commits.length} commit${r.commits.length === 1 ? '' : 's'}</div>${commits}` : ''}</div>`;
    }).join('');
  }

  // reviewChecksView is the PRs' CI as the board read it now: on the newest review alone.
  function reviewChecksView(ws, s) {
    const head = '<div class="tp-h rd-pad">CI of the PRs now</div>';
    if (!s.results.length) return `<div class="rd-dsec np">${head}<p class="tp-none rd-pad">${s.latest ? 'The review board has not read the PRs\' CI yet.' : 'CI shows on the newest review: it is the PRs\' CI now, not then.'}</p></div>`;
    return `<div class="rd-dsec np">${head}${s.results.map((x, i) => P.row({ id: String(i), st: x.st, label: x.name, text: x.summary, ev: `<a class="tp-link" href="${h(x.url)}/checks" target="_blank" rel="noopener">On GitHub${P.ic('arrow', 11)}</a>`, cls: 'rd-ck' })).join('')}</div>`;
  }

  const VIEWS = { note: (ws, s, o) => (s.review ? reviewNoteView(ws, s) : noteView(ws, s, o)), comments: (ws, s) => (s.review ? reviewCommentsView(ws, s) : commentsView(ws, s)),
    changes: (ws, s) => (s.review ? reviewChangesView(ws, s) : changesView(ws, s)), checks: (ws, s) => (s.review ? reviewChecksView(ws, s) : checksView(ws, s)) };
  // splitView is the view a detail shows as a column: the chip picked, the round's comments giving
  // way to its note where they have a column of their own.
  const splitView = (s, view, third) => { const v = VIEWS[view] ? view : U.firstView(s); return third && v === 'comments' ? 'note' : v; };
  // detailHTML is a round's detail under the back line: pushed, the band, the four chips and the
  // view picked; split, the note as the reading column and beside it the band, the three other
  // chips and one of Comments, Changes or Checks.
  function detailHTML(ws, id, ctx) {
    const stats = statsOf(ws), s = stats.find(x => x.id === id);
    if (!s) return '';
    if (ctx.mode === 'split') {
      const third = hasCtx() && s.total > 0, view = splitView(s, ctx.view, third);
      const title = `${P.glyph(s.state)}<b class="rd-dn">${h(s.title)}</b><span class="pa-q rd-dw">${h(sentText(s))}</span>`;
      const bar = chipsHTML(ws, s, view, { comments: !third }).replace('<div class="pa-bar pa-drill-bar">', `<div class="pa-bar pa-drill-bar rd-dt">${title}`);
      const side = third ? `<div class="pa-drill-col rd-ctx"><div class="tp-h rd-pad">Comments<span class="rd-hn">${s.total}</span><span class="pa-sp"></span><button class="tp-link" data-rd="incomments" data-n="${s.n}" title="The threads are in Comments">In Comments${P.ic('arrow', 11)}</button></div>`
        + `<div class="pa-drill-scroll"${plStyle(s)}>${rowsOf(ws, s, 'comments')}</div></div>` : '';
      return `<div class="pa-drill-cols"><div class="pa-drill-col rd-dcol">${bar}${bandHTML(ws, s, stats, { titled: true })}<div class="pa-drill-scroll${view === 'note' ? ' rd-read' : ''}" data-pa-scroll${plStyle(s)}>${VIEWS[view](ws, s, { rows: !third })}</div></div>${side}</div>`;
    }
    const view = VIEWS[ctx.view] ? ctx.view : U.firstView(s);
    return `${bandHTML(ws, s, stats)}${chipsHTML(ws, s, view)}<div class="pa-drill-scroll" data-pa-scroll${plStyle(s)}>${VIEWS[view](ws, s)}</div>`;
  }

  // load reads the review and keeps the one answer state (paneutil.answerOf): a server that cannot
  // be reached is one sentence and Try again, never "No rounds yet"; with rounds already read they stay.
  let down = false;
  const load = (ws, opts) => CB.reviews.load(ws, opts).then(x => { if (down) { down = false; render(); } return x; }, err => { if (P.unreached(err) && !down) { down = true; render(); } throw err; });
  let drill = null, listHTML = '';
  // The drill's open round is a workspace's own (r20fable-1): the pane's one drill knows a round by
  // its number only, so another workspace showing closes it, keeping it for when the first shows
  // again; it opens there again only if that round still is there.
  let drillWs = '', reopenId = '';
  const openOf = new Map(); // workspace -> the round it had open
  function switchDrill(ws) {
    if (!drill || ws === drillWs) return;
    if (drillWs) openOf.set(drillWs, drill.current() || '');
    drillWs = ws;
    reopenId = openOf.get(ws) || '';
    if (drill.current()) drill.close({ focus: false });
  }
  // loadingHTML is the first load, on the one loading contract (paneutil.loading)
  const loadKey = ws => `rounds ${ws}`;
  CB.on('booted', () => { if (pane) render(); });
  const loadingHTML = ws => P.loading({ rows: 4, waited: CB.pane.waiting(loadKey(ws), () => { if ((here() || 'boot') === ws && !state(ws)) render(); }).waited() });
  function render() {
    if (!pane) return;
    const ws = here(), st = state(ws), r = ensureRoot(), l = listEl();
    switchDrill(ws);
    if (st || down || failedRead(ws)) CB.pane.answered(loadKey(ws));
    if (!CB.boot || CB.boot.done) CB.pane.answered(loadKey('boot'));
    if (!ws || !st) { onScreen.clear(); if (seen) { seen.disconnect(); seen = null; } l.innerHTML = listHTML = down ? P.unreachable() : ws && failedRead(ws) ? P.err({ title: 'Cannot read the review', why: failedRead(ws), actions: P.btn('Try again', { data: { pa: 'retry' } }) })
      : ws || (CB.boot && !CB.boot.done) ? loadingHTML(ws || 'boot') : P.empty({ title: 'No rounds yet', foot: 'This workspace has no review yet.' }); drill.sync(); return; }
    const review = isReview(ws);
    forget(ws, st);
    const m = U.model(st, { repoName: repoLabel }), stats = statsOf(ws);
    const scale = U.scaleOf(stats, diffsOf(ws, stats));
    const sending = sendingOf(ws);
    const top = review ? reviewTopHTML(ws, stats) : draftingHTML(m, sending, st, stats.length > 0);
    const html = stats.length ? `${convHTML(stats)}${lineHTML(stats)}<div class="tp-body rd-list">${top}${stats.map(s => roundHTML(ws, s, scale)).join('')}</div>`
      : `<div class="tp-body rd-list">${top}${review ? reviewEmptyHTML(ws) : emptyHTML()}</div>`;
    if (html !== listHTML) {
      const sc = r.querySelector('.rd-list'), top = sc ? sc.scrollTop : 0, at = document.activeElement, had = l.contains(at) ? (at.closest('.rd-rb') || {}).dataset?.id : null;
      l.innerHTML = listHTML = html;
      watchRows();
      const now = r.querySelector('.rd-list');
      if (now && top) now.scrollTop = top;
      if (had != null) { const to = had && l.querySelector(`.rd-rb[data-id="${CSS.escape(had)}"]`); (to || root).focus({ preventScroll: true }); }
    }
    readNear(ws);
    CB.pane.busy(r, stats.some(s => { const c = changes.get(ws + '#' + s.n); return !!(c && c.ask && c.data); }) || (review && RV().reading(ws) && !!RV().view(ws)));
    if (reopenId) { const id = reopenId; reopenId = ''; if (stats.some(s => s.id === id)) drill.open(id, { focus: false }); }
    drill.sync();
    drawBand();
    busyRecheck(ws);
  }

  // ---- acting

  const setRow = (ws, id, view, row) => { const k = viewKey(ws, id, view), s = statOf(ws, id); openRows.set(k, s && rowOpen(ws, s, view) === row ? '' : row); };
  // pickRow is a detail row's click and Enter: it opens in place (or closes), and a comment's row
  // opening also goes to its line in the editor, out from under a maximized pane (Rule 0.6).
  function pickRow(ws, id, row) {
    const view = shownView(ws, id, row), s = statOf(ws, id), opening = !!s && rowOpen(ws, s, view) !== row.dataset.id;
    setRow(ws, id, view, row.dataset.id);
    if (!opening || !row.matches('.pa-cr')) return;
    const cid = row.dataset.id, side = row.closest('.rd-ctx') ? '.rd-ctx ' : '';
    // the editor takes the focus as it opens the file: the keys stay with the row that was picked
    Promise.resolve(CB.pane.reveal(() => openComment(ws, findComment(ws, cid)))).catch(() => {}).then(() => {
      const v = drill.el(), to = v && v.querySelector(`${side}.pa-row[data-id="${CSS.escape(cid)}"] .tp-cr`);
      if (to && !root.contains(document.activeElement)) to.focus({ preventScroll: true });
    });
  }
  // shownView is the view a detail's rows are of: the chip picked, or beside the note when split.
  const shownView = (ws, id, at) => { const s = statOf(ws, id); return !s ? '' : at && at.closest && at.closest('.rd-ctx') ? 'comments' : drill.mode() === 'split' ? splitView(s, drill.viewOf(id), hasCtx()) : (VIEWS[drill.viewOf(id)] ? drill.viewOf(id) : U.firstView(s)); };

  // wire runs the pane on its root, once: the round rows and the detail's rows (J / K, Enter, Esc),
  // the drill, and the clicks of both.
  function wire(r) {
    const ids = () => statsOf(here()).map(s => s.id).reverse();
    drill = CB.pane.drill({
      root: () => root, list: () => root.querySelector('.rd-list'), ids,
      row: id => root.querySelector(`.rd-rb[data-id="${CSS.escape(id)}"]`),
      crumb: id => { const s = statOf(here(), id); return s ? { back: 'Rounds', glyph: P.glyph(s.state), name: s.title } : {}; },
      first: id => U.firstView(statOf(here(), id)),
      auto: () => { const all = statsOf(here()); return all.length ? all[0].id : ''; },
      render: (id, ctx) => detailHTML(here(), id, ctx),
      esc: () => { const ws = here(), id = drill.current(), s = statOf(ws, id), view = s && [shownView(ws, id, document.activeElement), shownView(ws, id), 'comments'].find(v => v && rowOpen(ws, s, v)); if (!view) return false; openRows.set(viewKey(ws, id, view), ''); drill.sync(); return true; },
      shown: () => { drawBand(); busyRecheck(here()); readNear(here()); }, closed: () => drawBand(),
    });
    const list = r.querySelector('.pa-drill-list');
    CB.pane.rows(list, {
      row: '.rd-rb',
      open: el => drill.open(el.dataset.id),
      select: el => { if (drill.mode() === 'split') drill.open(el.dataset.id, { focus: false }); },
      menu: el => roundMenu(here(), +el.dataset.id),
    });
    r.addEventListener('keydown', e => {
      const v = drill.el();
      if (!v || !v.contains(e.target) || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea')) return;
      const row = e.target.closest('.pa-row'), ws = here(), id = drill.current();
      if ((e.key === 'o' || e.key === 'O') && row && row.matches('.pa-cr')) { e.preventDefault(); CB.pane.reveal(() => openComment(ws, findComment(ws, row.dataset.id))); return; }
      const all = [...v.querySelectorAll('.pa-row')].filter(x => x.offsetParent !== null);
      const how = { j: 'next', J: 'next', ArrowDown: 'next', k: 'prev', K: 'prev', ArrowUp: 'prev', Home: 'first', End: 'last' }[e.key];
      if (how && all.length && !e.shiftKey) { const to = all[P.move(all.length, all.indexOf(row), how)]; if (to) { e.preventDefault(); e.stopPropagation(); to.querySelector('.tp-cr').focus({ preventScroll: true }); to.scrollIntoView({ block: 'nearest' }); } return; }
      if ((e.key === 'Enter' || e.key === ' ') && row && e.target.matches('.tp-cr')) { e.preventDefault(); e.stopPropagation(); pickRow(ws, id, row); drill.sync(); const again = drill.el().querySelector(`${row.closest('.rd-ctx') ? '.rd-ctx' : '.rd-dcol, .pa-drill'} .pa-row[data-id="${CSS.escape(row.dataset.id)}"] .tp-cr`); if (again) again.focus({ preventScroll: true }); }
    });
    r.addEventListener('click', onClick);
    r.addEventListener('click', e => { if (e.target.closest('[data-pa="retry"]') && here()) load(here()).catch(() => {}); });
    let fit = '';
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (drill) drill.sync(); const now = `${fitOf(false)}/${fitOf(true)}`; if (now !== fit) { fit = now; render(); } }).observe(r);
  }

  // roundMenu is a round's ⋯ in its detail, and its right click in the list.
  function roundMenu(ws, n) {
    const s = statOf(ws, String(n));
    if (!s) return [];
    if (s.review) {
      const gh = s.records.filter(p => p.reviewURL).map(p => ({ label: `${U.prRef(p.url)}: the review on GitHub`, action: () => window.open(p.reviewURL, '_blank', 'noopener') }));
      return [{ label: 'Open', kbd: '↵', action: () => drill.open(s.id) }, { label: 'Comments', action: () => inComments(n) }, ...(gh.length ? ['-', ...gh] : [])];
    }
    return [{ label: 'Open', kbd: '↵', action: () => drill.open(s.id) }, { label: 'Threads (in Comments)', action: () => inComments(n) }, '-',
      s.round.feedback ? { label: 'What was sent', action: () => openFeedback(ws, n) } : offRow('What was sent', 'Not recorded for this round'),
      s.snapshots ? { label: 'Open all changes', action: () => showInChanges(ws, n) } : offRow('Open all changes', 'Not recorded: the round went out before Workbench kept its code')];
  }

  // offRow is a menu row that cannot run now: off, why its second line and its tooltip (w127e)
  const offRow = (label, why) => ({ label, disabled: true, desc: why, title: why });

  const inComments = () => { if (CB.commentsPane) CB.commentsPane.show(); else if (CB.panes) CB.panes.show('comments', 'rounds'); };
  function openFeedback(ws, n) {
    const r = ((state(ws) || {}).rounds || []).find(x => x.n === n);
    if (r && r.feedback && typeof openFile === 'function') openFile(r.feedback).catch(err => CB.notify.fail({ text: `Cannot open ${r.feedback}: ${err.message || err}` }));
  }

  function findComment(ws, id) {
    const st = state(ws);
    return st ? (st.comments || []).find(c => c.id === id) : null;
  }

  // openComment opens a comment where it was written: a file's in its review tab, a capture's in the
  // Artifacts lightbox, the plan's in the Plan tab, a QA report's or the hand-off's in the Report view.
  function openComment(ws, c) {
    if (!c) return;
    if (R.isLines(c)) return CB.reviews ? CB.reviews.open(ws + '/' + c.file, c.id) : undefined;
    if (R.isMedia(c)) { if (CB.artifacts) CB.artifacts.open(c.media && c.media.name); return; }
    if (R.isDoc(c)) {
      const role = c.doc && c.doc.role;
      if ((role === 'plan' || role === 'brief') && CB.rp) CB.rp.show('plan');
      else if (CB.artifacts && has(CB.artifacts, 'report')) CB.artifacts.report(c.doc.name);
    }
  }

  // showInChanges shows the changes after round n in the Changes view, as the diff of round n and the
  // round after it (or now), and opens a file's diff in the editor: rel's, else the first changed.
  function showInChanges(ws, n, rel) {
    if (!CB.roundView) return;
    CB.roundView.show(ws, { from: n, to: nextOf(ws, n) });
    const c = changes.get(ws + '#' + n), first = c && c.data ? (c.data.repos || []).flatMap(r => r.files || [])[0] : null;
    rel = rel || (first && first.rel) || '';
    if (rel && CB.groups) CB.groups.open(ws + '/' + rel, { kind: 'review', preview: true, focus: true, push: true }).catch(() => {});
  }

  // reopen opens a comment again at once, as the Comments pane's Reopen does, with an Undo that puts
  // back the status it had.
  async function reopen(ws, id) {
    const c = findComment(ws, id);
    if (!c) return;
    const was = c.status;
    try { await CB.reviews.update(ws, id, { status: 'open' }); } catch (err) { CB.notify.fail({ text: `Cannot reopen the comment: ${err.message || err}` }); return; }
    const key = ((state(ws) || {}).key) || '';
    CB.notify.undo({ key, place: { view: 'rounds' }, text: 'Comment reopened: it goes with the next round', undone: `The comment is ${was} again`,
      undo: () => CB.reviews.update(ws, id, { status: was }).catch(err => CB.notify.fail({ key, text: `Cannot undo the reopen: ${err.message || err}` })) });
  }

  // followUps asks the workspace's agent to propose a Jira follow-up per declined comment, as cards
  // you apply one by one.
  function followUps(ws) {
    const C = typeof commentsutil !== 'undefined' ? commentsutil : null;
    const ev = U.evidenceOf(state(ws), C ? C.triageOf : undefined, C ? C.summaryOf : undefined);
    if (!ev || !ev.declinedRows.length || !CB.agent || !has(CB.agent, 'askAbout')) return;
    const list = ev.declinedRows.map(x => `- ${x.text}`).join('\n');
    CB.agent.askAbout({ workspace: ws, question: `Propose a Jira follow-up for each comment of round ${ev.n} you declined:\n${list}` });
  }

  // the header's Approve once the agent answered a round with nothing left to send, never while it works on one
  const approvable = path => {
    const st = state(path), mark = CB.ws && has(CB.ws, 'askSpace') ? CB.ws.askSpace(path) : null;
    if (!st || !st.key || (mark && mark.kind === 'review')) return false;
    const m = U.model(st), ev = U.evidenceOf(st);
    return !m.drafts.length && !!ev && ev.delivered && !R.queuedRounds(st).length;
  };
  // inReview says the ticket stands at Review with no PR open yet: the only stage Approve belongs to.
  const inReview = item => {
    const cur = item && item.stage && item.stage.cur;
    if (cur && cur !== 'review') return false;
    const data = CB.dash && has(CB.dash, 'data') ? CB.dash.data() : null;
    const t = item.key && data ? (data.tickets || []).find(x => x && x.key === item.key) : null, repos = t && Array.isArray(t.repos) ? t.repos : [];
    return !item.parked && !repos.some(r => r && r.pr && r.pr.url) && !['merged', 'done'].includes(String((t && (t.status || t.column)) || ''));
  };
  // A round just sent is in flight until the session reports: Approve never shows in that gap.
  const SENT_GAP = 20000, sentAt = new Map();
  const sentJustNow = path => Date.now() - (sentAt.get(path) || 0) < SENT_GAP;
  CB.on('round-sent', d => { if (d && d.workspace) { sentAt.set(d.workspace, Date.now()); CB.emit('primary', {}); setTimeout(() => CB.emit('primary', {}), SENT_GAP + 100); } });
  const repoCount = () => (typeof S !== 'undefined' && S && S.changes && Array.isArray(S.changes.repos) ? S.changes.repos.length : 0);
  if (CB.shell && CB.shell.primary) {
    CB.shell.primary.register({
      id: 'approve', order: 45,
      // the agent idle but not through the last round yet: offered off, with why, not another primary
      applies: item => item.state !== 'work' && inReview(item) && approvable(item.path),
      // off, with the reason the Changes pane's foot gives (the newest round's state, as the chip says
      // it: steputil.roundNow), rather than dropping to another primary (r28)
      disabled: item => {
        const f = CB.changes && CB.changes.footOf ? CB.changes.footOf(item.path) : null;
        return (f && f.verdict === R.VERDICT_APPROVE && f.why) || (sentJustNow(item.path) ? 'The round you sent is on its way to the agent' : '');
      },
      label: () => { const n = repoCount(); return `Approve: commit, push, ${n ? `${n} ` : ''}draft PR${n === 1 ? '' : 's'}`; },
      consequence: () => 'Commits each repo, pushes the branch and opens draft PRs in merge order; drafts notify no one',
      run: item => CB.changes && CB.changes.submitDialog(item.path, { verdict: R.VERDICT_APPROVE }),
    });
  }

  function onClick(e) {
    const ws = here();
    if (!ws) return;
    const el = e.target.closest('[data-rd]');
    if (!el) {
      const row = e.target.closest('.pa-drill .pa-row'), id = drill.current();
      if (row && e.target.closest('[data-pa="row"]')) { const side = !!row.closest('.rd-ctx'); pickRow(ws, id, row); drill.sync(); const again = drill.el().querySelector(`${side ? '.rd-ctx ' : ''}.pa-row[data-id="${CSS.escape(row.dataset.id)}"] .tp-cr`); if (again) again.focus({ preventScroll: true }); }
      return;
    }
    e.stopPropagation();
    const n = +el.dataset.n || 0;
    switch (el.dataset.rd) {
      case 'inchanges': CB.pane.reveal(() => showInChanges(ws, n)); break;
      case 'file': CB.pane.reveal(() => showInChanges(ws, n, el.dataset.rel)); break;
      case 'feedback': CB.pane.reveal(() => openFeedback(ws, n)); break;
      case 'reload': loadChanges(ws, n, true); break;
      case 'resume': { const p = CB.shell && CB.shell.primary ? CB.shell.primary.current(ws) : null; if (p && !p.disabled) p.run(); break; }
      case 'sendnow': if (CB.changes && CB.changes.sendNow) CB.changes.sendNow(ws, n); break;
      case 'reopen': reopen(ws, el.dataset.id); break;
      case 'recheck': if (RV()) RV().recheck(ws); break;
      case 'watch': if (RV()) RV().watch(ws); break;
      case 'update': if (RV()) RV().update(ws); break;
      case 'verify': if (RV()) RV().verify(ws, el.dataset.id); break;
      case 'reply': {
        const key = `${ws}#${el.dataset.id}`;
        replying = replying === key ? '' : key;
        drill.sync();
        const t = root.querySelector('.rd-text');
        if (t) t.focus();
        break;
      }
      case 'send': {
        const box = el.closest('.rd-reply'), text = box ? box.querySelector('.rd-text').value : '';
        if (RV()) RV().reply(ws, el.dataset.id, text).then(ok => { if (ok) { replying = ''; drill.sync(); } });
        break;
      }
      case 'cmt': CB.pane.reveal(() => openComment(ws, findComment(ws, el.dataset.id))); break;
      case 'rfile': CB.pane.reveal(() => { if (CB.groups) return CB.groups.open(ws + '/' + el.dataset.rel, { kind: 'review', preview: true, focus: true, push: true }).catch(() => {}); }); break;
      case 'followups': followUps(ws); break;
      case 'comments': case 'incomments': inComments(n); break;
      case 'qa': if (CB.panes) CB.panes.show('artifacts', 'rounds'); break;
      case 'more': if (CB.menu) CB.menu.openAt(el, roundMenu(ws, n).slice(1)); break;
      case 'copyout': {
        const s = statOf(ws, String(n)), x = s && s.results[+el.dataset.i];
        if (x) navigator.clipboard.writeText(x.output).then(() => toast('Copied the output', 3000), () => CB.notify.fail({ text: 'Cannot copy the output' }));
        break;
      }
    }
  }

  // refresh reads the review again, and every round's changes as its block shows (those on screen at
  // once): Refresh in the slot head's ⋯.
  function refresh() {
    const ws = here();
    if (!ws) return;
    if (CB.reviews) load(ws).catch(err => { if (!P.unreached(err)) CB.notify.fail({ text: `Cannot read the review: ${err.message}` }); });
    if (isReview(ws)) RV().refresh(ws);
    for (const k of [...changes.keys()]) if (k.startsWith(ws + '#')) changesOf(ws, +k.slice(ws.length + 1)).at = 0;
    render();
  }
  if (CB.pane.summary) CB.pane.summary(TAB, () => { const ws = here(); return ws && state(ws) ? U.collapsedLine(statsOf(ws)) : ''; });
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu(TAB, (at, layout) => {
    if (!here() || typeof showMenu !== 'function' || !root || root.parentElement !== pane) return false;
    showMenu(at, [{ html: '<span class="mcheck"></span><span>Refresh</span>', title: 'Read the review and what changed after each round again', action: refresh }, 'sep', ...layout]);
    return true;
  });

  // ---- wiring

  function toggle() {
    const showing = () => CB.rp.visible() && CB.rp.active() === TAB;
    const focus = () => ((drill && drill.current() && drill.mode() === 'push' && drill.el()) || $('.rd-rb', pane) || pane).focus({ preventScroll: true });
    if (showing() && !pane.contains(document.activeElement)) { focus(); return; }
    CB.rp.toggle(TAB);
    if (showing()) focus();
  }

  // show shows the pane; with a round's number, on that round's detail. from 'comments' makes the
  // detail's back line go back to Comments, where it was opened from.
  function show(n, { from = '' } = {}) {
    const ws = here();
    if (!ws || !CB.rp) return;
    if (CB.panes) CB.panes.show(TAB, 'api'); else CB.rp.show(TAB);
    render();
    if (!n || !drill) return;
    drill.open(String(n), { back: from === 'comments' ? { label: 'Comments', run: () => { if (CB.commentsPane) CB.commentsPane.show(); } } : null });
  }

  CB.rpTabs[TAB] = {
    show() {
      open = true;
      const ws = here();
      render();
      if (ws && CB.reviews) load(ws, { maxAge: 5000 }).catch(() => {});
      if (isReview(ws)) RV().open(ws);
    },
    hide() { open = false; },
    offered,
  };

  // CB.rounds is the tool's API: whether the workspace shown has rounds to show, and showing them
  // reviewAnswer is where Review hand-off lands once the agent came back on a round (rule 0.6): the
  // first file that changed since that round, in the "Now vs round N" diff, with the round's detail
  // (its note and what came of each comment) beside it. false when the newest round is not such a
  // one (none sent, one still with the agent, an approval, no snapshot kept): the hand-off shows then.
  async function reviewAnswer(ws) {
    if (!ws || !CB.reviews || !CB.roundView) return false;
    await CB.reviews.load(ws, { maxAge: 5000 }).catch(() => {});
    if (here() !== ws) return false;
    const s = statsOf(ws)[0];
    if (!s || s.kind !== 'changes' && s.kind !== 'agent' || !s.snapshots || !['answered', 'done'].includes(s.phase.id)) return false;
    show(s.n);
    await loadChanges(ws, s.n, true);
    if (here() !== ws) return false;
    showInChanges(ws, s.n);
    return true;
  }
  // answerFiles is what the chip counts once a round is answered: the files changed since the newest
  // round of the workspace shown, {n, files}; null while they are not read yet (they are read then,
  // and again after ANSWER_FRESH while they run to the work tree) and for a workspace not shown.
  const ANSWER_FRESH = 60000;
  function answerFiles(ws) {
    const rounds = ws && ws === here() && state(ws) ? state(ws).rounds || [] : [], r = rounds[rounds.length - 1];
    if (!r || !r.snapshots || !Object.keys(r.snapshots).length) return null;
    const c = changes.get(ws + '#' + r.n);
    if (!c || (!c.ask && (!c.at || (c.data && !c.data.to && Date.now() - c.at > ANSWER_FRESH)))) {
      loadChanges(ws, r.n, true).then(() => { if (CB.inventory && has(CB.inventory, 'refresh')) CB.inventory.refresh(); });
    }
    // a round mixed with the base's own change has no count it can stand behind
    const t = c && c.data ? U.changesTotals(c.data) : null;
    return t && !U.isMixed(t) ? { n: r.n, files: t.files } : null;
  }
  // inventory.js loads after this file: its enricher is added once the scripts have run
  const countForChip = () => { if (CB.inventory && has(CB.inventory, 'addEnricher')) CB.inventory.addEnricher('round-files', it => { const a = it && it.path ? answerFiles(it.path) : null; if (a) it.sinceRound = a; }); };
  if (CB.inventory) countForChip(); else document.addEventListener('DOMContentLoaded', countForChip, { once: true });
  CB.rounds = { offered, show, open: show, refresh, reviewAnswer, answerFiles, drill: () => drill };

  function track() {
    follow();
    if (shown()) render();
  }
  CB.on('workspace', () => queueMicrotask(track));
  CB.on('projects', track);
  // the ask spaces read: a review space's mark known, its button titled as its review is read or not
  CB.on('askspaces', track);
  CB.on('reviews', e => { if (!e || !e.workspace || e.workspace === here()) track(); });
  // a review space's re-review read again, a check kept, a re-check asked for or ended
  CB.on('rereview', e => { if (!e || !e.path || e.path === here()) track(); });
  // the agent's state is part of a round's (working, stopped, answered): the pane follows the chip
  CB.on('inventory', () => { if (shown()) render(); });
  addEventListener('focus', () => { const ws = here(); if (shown() && ws && CB.reviews) load(ws, { maxAge: 5000 }).catch(() => {}); });

  // Alt+6 shows and hides the tab beside the editor of a workspace with a review
  CB.chords.push({
    match: e => e.code === 'Digit6' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') && offered(),
    run: toggle,
  });
  CB.help.push([U.SHORTCUT, 'Show / hide the Rounds pane: each round\'s outcome bar, change and checks; Enter opens a round, Esc goes back, ← → step rounds (focuses a shown one first)']);
})();
