'use strict';
// prs.js: the PRs pane, beside every ticket's and no-ticket item's space and any workspace with pull
// requests (CB.rpTabs.prs): its strip button, "PRs: <n>", is always there for them, its dot the PRs
// at a glance (prsutil.glanceOf: failing red, changes requested or your turn orange, all approved and
// green green, else none) and "No PRs yet" with the one next step where there are none. Drawn on the
// one pane anatomy (paneutil.js, pane.js, pane.css; D39, D42).
// Its head says how many PRs, one state word and when GitHub was read; its tabs are Pull requests |
// Feedback | Checks. Pull requests lists the workspace's PRs (GET /api/prs/workspace: its ticket's,
// its no-ticket item's, a PR space's own), a row each that opens in place on its details from GitHub
// (GET /api/prs, read as the pane shows and with Refresh in the slot head's ⋯, never in the
// background): CI as check chips, the review, the threads, the size as a bar, then Open on GitHub,
// Mark ready on a draft (a hold, 5 s to undo; POST /api/prs/ready) and its PR workspace. Feedback reads what
// the reviewers said (GET /api/prs/feedback) the first time it shows: their own comments alone, a row
// each under one line of chips (Open | Resolved | Reviews), opening in place on where it is, what it
// says, the reply box (R; POST /api/github/pr/thread/reply, ⌘/Ctrl+Enter sends), Resolve or Unresolve
// (X; /resolve), Show in editor (O), Include in round (Space), which leaves a thread in Comments as a
// draft for the next round (CB.reviews.add), and Send to agent now, with a note (S); what has no line in the
// workspace goes as a round of its own once confirmed (POST /api/reviews/pr-feedback), as Send all
// open to agent… in the slot head's ⋯ does. Checks, while one fails, lists the failing checks. The
// editors of the files mark each thread on its line with the GitHub mark (CB.decor.comments' GitHub
// layer), whose card (review.js's cards and floating box) shows on a click or a hover; Alt+F9 and
// Alt+Shift+F9 walk the unresolved comments, opening each at its line with its card. A reply posts
// to GitHub after a 5s hold with Undo, from here and from the Comments pane alike, which lists the
// reviewers' threads beside the review's own through CB.prFeedback (the same reads and writes). The PR
// announcement (its label the profile's), a button at the head's right end and an item of
// that ⋯ too, copies the ticket's PRs as its ledger records them, in the words the profile gives it;
// short of room the button is its icon, then gives way to the ⋯ (fitAnnounce). 760px and wider, the
// picked PR's facts and threads show beside the rows.
// Maximized for a ticket's space it is the ship stages. With GitHub off (the profile's github
// feature) it reads nothing of GitHub: the PRs the ledger records, their links and the PR
// announcement. The pure helpers are prsutil's.

(() => {
  const U = prsutil, R = reviewutil;
  const INFO_FRESH = 5000;     // ms a workspace's PRs listed answer again without asking the server
  const DETAILS_FRESH = 60000; // ms the PRs' details show as the tab comes back without reading GitHub again
  const CI_POLL = 15000;       // ms between reads of the shown workspace's PRs while one's CI runs (followCI)
  const FIND_FRESH = 60000;    // ms a ticket's PRs found on GitHub are not searched for again unless asked
  const PRS_PER_ASK = 20;      // PRs one GET /api/prs names
  const CARD_GRACE = 300;      // ms a card shown on a hover waits for the mouse to come over it

  const svg = (d, w = 14) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.6-3.7M13 2.8v2.6h-2.6"/>'),
  };
  const SPIN = '<span class="ld-spin"></span>';

  const pane = $('#rpPRs'), strip = $('#rstrip [data-rtool="prs"]');
  if (window.wordclip) wordclip.watch(pane); // a row's words cut where a word ends (wordclip.js)
  const spaces = new Map(); // workspace path → what the tool has of it (spaceOf)
  let showAll = store.get('prs.resolved', false) === true; // Show resolved
  let card = null;          // the card floating over an editor: {box, ed, line, pinned, timer}
  let changes = 0;          // the pull requests changed on GitHub so far, as cb:github-changed tells them

  const list = v => (Array.isArray(v) ? v : []);
  const wsPath = () => { const w = CB.ws && CB.ws.active(); return w ? w.path : ''; };
  const here = () => (wsPath() ? spaceOf(wsPath()) : null);
  // inSlot says whether the pane is the one its own slot shows, wherever it is docked (right, bottom or left).
  const inSlot = id => { const slot = (CB.dock && typeof CB.dock.slotOf === 'function' && CB.dock.slotOf(id)) || 'right'; return CB.panes && typeof CB.panes.visible === 'function' ? CB.panes.visible(slot) && CB.panes.active(slot) === id : CB.rp.visible() && CB.rp.active() === id; };
  const shown = () => !!CB.rp && CB.rp.place() === 'editor' && inSlot('prs');
  const itemsOf = fb => list(fb && fb.prs).flatMap(pr => list(pr && pr.items));
  const itemOf = (sp, id) => itemsOf(sp.feedback).find(it => it.id === id) || null;
  const sentOf = sp => U.sentRounds(((CB.reviews && CB.reviews.state(sp.path)) || {}).rounds);
  const runsOf = path => { const f = typeof S !== 'undefined' && S.chgByPath ? S.chgByPath.get(path) : null; return f ? f.changes : []; };
  const rootOf = sp => (sp.feedback && sp.feedback.workspace) || sp.path; // where the feedback placed its threads
  const walkOf = sp => (sp && sp.feedback ? U.walkList(sp.feedback.prs, { ws: rootOf(sp), runsOf }) : []);
  const noPRs = path => ({ workspace: path, kind: '', key: '', session: '', prs: [] });
  const github = () => wbprofile.feature('github');

  // spaceOf is what the tool has of a workspace: its PRs listed (info, GET /api/prs/workspace's
  // answer, and why the last ask failed, infoErr), their details by address (details: url → {row, at,
  // error, changed}, changed the change on GitHub told last), its feedback (GET /api/prs/feedback's
  // answer), the requests on their way, the PRs Ready for review is marking (readying) and, for others,
  // why it failed or that it got no answer (readyErr: url → prsutil.readyOutcome's {text, unknown?}),
  // the comments Send to agent sends (picked), the one gone to last (cur), the tab shown (tab), the PR,
  // the comment and the check whose rows are open (openPR, openItem, openCheck), the Feedback tab's
  // chip and the PR it keeps to (fbFilter, fbPR), when GitHub was read last (readAt), the threads being answered (replying: id → {text, err}, a reply being written) and those
  // whose write runs (threadBusy).
  function spaceOf(path) {
    if (!spaces.has(path)) {
      spaces.set(path, { path, info: null, infoErr: '', infoAt: 0, infoAsk: null, findAsk: null, foundAt: 0, findErr: '', details: new Map(), detailsBusy: false, feedback: null, feedbackErr: '', feedbackBusy: false, readingPR: new Set(),
        readying: new Set(), readyErr: new Map(), picked: new Set(), cur: '', replying: new Map(), threadBusy: new Set(),
        tab: '', openPR: '', openItem: '', openCheck: '', fbFilter: '', fbPR: '', goneOpen: false, botsOpen: {}, readAt: 0 });
    }
    return spaces.get(path);
  }

  // request calls a route, posting body as JSON when given: {ok, status, json, text}, also when the
  // network fails; a 401 goes to the login page as api() does. sched is the class a read asks
  // netsched for ('visible', say), '' for its own guess.
  async function request(path, body, sched = '') {
    try {
      const res = await fetch('/api/' + path, body === undefined ? (sched ? { sched } : undefined) : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }
  const said = r => (r.status === 404 && !r.json ? 'pull requests need the ticket routes, which are off here' : (r.json && r.json.error) || r.text || 'no answer');

  // ---- reading

  // loadInfo asks which PRs a workspace has (GET /api/prs/workspace, which asks no GitHub), one
  // request at a time and kept INFO_FRESH unless force, which the server reads again too (fresh,
  // past the answer it keeps a few seconds for every tab); the strip's button, the tab and the markers
  // follow. A workspace the server has none for (or a server without the PR routes, 404) has none;
  // an ask that failed otherwise (the server restarting, say) keeps what was listed, saying why
  // (infoErr). A workspace's first read is what its PRs button and pane wait on, never a poll:
  // visible, which a switch's quiet does not hold back (netsched; a switch made without a click or key
  // held it two seconds).
  function loadInfo(sp, force = false) {
    if (sp.infoAsk) return sp.infoAsk;
    if (!force && sp.info && Date.now() - sp.infoAt < INFO_FRESH) return Promise.resolve(sp.info);
    sp.infoAsk = request('prs/workspace?' + new URLSearchParams({ ws: sp.path, ...(force ? { fresh: '1' } : {}) }), undefined, sp.info ? '' : 'visible').then(r => {
      sp.infoAsk = null;
      sp.infoAt = Date.now();
      const none = r.status === 400 || r.status === 404;
      sp.infoErr = r.ok && r.json || none ? '' : said(r);
      if (r.ok && r.json) sp.info = r.json;
      else if (none) sp.info = noPRs(sp.path);
      if (sp.path === wsPath()) follow();
      if (shown() && here() === sp) findPRs(sp, force);
      return sp.info;
    });
    return sp.infoAsk;
  }

  // findPRs has the server search GitHub for more of a ticket's PRs than its ledger records and the
  // inbox kept (GET /api/prs/workspace?find=1, which keeps a search two minutes), at most once in
  // FIND_FRESH unless force, and only for the PRs tool shown: a switch asks GitHub nothing; what it
  // lists then shows, its details read.
  function findPRs(sp, force) {
    if (!sp.info || sp.info.kind !== 'ticket' || !github() || sp.findAsk || (!force && Date.now() - (sp.foundAt || 0) < FIND_FRESH)) return;
    sp.findAsk = request('prs/workspace?' + new URLSearchParams({ ws: sp.path, find: '1' })).then(r => {
      sp.findAsk = null;
      sp.foundAt = Date.now();
      if (!r.ok || !r.json) { sp.findErr = said(r); if (shown() && sp.path === wsPath()) render(); return; }
      const was = U.toolOf(sp.info).prs.join(' ');
      sp.info = r.json;
      sp.infoAt = Date.now();
      sp.findErr = r.json.findError || '';
      if (sp.path !== wsPath()) return;
      follow();
      if (shown()) { render(); if (U.toolOf(sp.info).prs.join(' ') !== was) loadDetails(sp); }
    });
  }

  // loadDetails reads the PRs' details from GitHub (GET /api/prs, which keeps them two minutes): those
  // not read within DETAILS_FRESH, or with fresh all of them, read again by the server too. A read
  // that failed keeps the details read before; one begun before a PR changed on GitHub keeps nothing
  // of it, which is read again. Unless fresh, a PR the server kept past two minutes answers at once,
  // stale (stale=1), while the server reads it again: those are read once more (settle), which waits
  // for that read.
  async function loadDetails(sp, fresh = false, settle = false) {
    if (!github()) return;
    const urls = U.toolOf(sp.info).prs.filter(u => { const d = sp.details.get(u); return fresh || !d || Date.now() - d.at >= DETAILS_FRESH; });
    if (!urls.length) { followCI(sp); return; }
    if (sp.detailsBusy) return;
    sp.detailsBusy = true;
    if (shown() && sp.path === wsPath()) render();
    const seen = changes, asks = U.chunks(urls, PRS_PER_ASK).map(part => {
      const params = new URLSearchParams(part.map(u => ['url', u]));
      if (fresh) params.set('fresh', '1');
      else if (!settle) params.set('stale', '1');
      return request('prs?' + params).then(r => ({ part, r }));
    });
    const answers = await Promise.all(asks);
    sp.detailsBusy = false;
    if (answers.some(a => a.r.ok)) sp.readAt = Date.now();
    const changed = urls.filter(u => (sp.details.get(u) || {}).changed > seen);
    for (const { part, r } of answers) {
      const rows = new Map(list(r.json).filter(x => x && x.url).map(x => [x.url, x]));
      for (const u of part) {
        const row = rows.get(u), was = sp.details.get(u) || {};
        if (changed.includes(u)) continue;
        sp.details.set(u, { at: row && row.stale ? 0 : Date.now(), row: row && !row.error ? row : was.row || null, error: !r.ok ? said(r) : !row ? 'GitHub said nothing of it' : row.error || '' });
      }
    }
    const stale = answers.some(a => list(a.r.json).some(x => x && x.stale));
    if (shown() && sp.path === wsPath()) render();
    if (changed.length && shown() && sp.path === wsPath()) loadDetails(sp);
    else if (stale && !settle) loadDetails(sp, false, true);
    else followCI(sp);
  }

  // followCI reads the PRs again from GitHub every CI_POLL while the pane shows this workspace and an
  // open PR of it has checks running: their end (and Merge in order) shows without a reload. Hidden,
  // or another workspace shown, it stops; the pane showing again reads them as it always does.
  function followCI(sp) {
    clearTimeout(sp.ciTimer);
    sp.ciTimer = 0;
    if (!github() || !shown() || sp.path !== wsPath()) return;
    const running = U.toolOf(sp.info).prs.some(u => { const r = rowOf(sp, u); return !!r && String(r.state || '').toUpperCase() === 'OPEN' && r.checks === 'running'; });
    if (running) sp.ciTimer = setTimeout(() => { sp.ciTimer = 0; if (shown() && sp.path === wsPath()) loadDetails(sp, true); }, CI_POLL);
  }

  // loadFeedback is Get PR feedback: what the reviewers of the workspace's PRs said on GitHub (GET
  // /api/prs/feedback, which keeps it two minutes), read fresh once it was read before; with urls, a
  // PR's own Get feedback, of those PRs alone, put beside what was read of the others
  // (prsutil.mergeFeedback), so that the list, the walk and Send to agent cover the PRs read. The
  // ticks of comments resolved or gone since go.
  async function loadFeedback(sp, urls = null) {
    if (sp.feedbackBusy || !github() || (urls && urls.some(u => sp.readingPR.has(u)))) return;
    const readBefore = new Set(list(sp.feedback && sp.feedback.prs).map(p => p.url));
    const fresh = urls ? urls.some(u => readBefore.has(u)) : !!sp.feedback;
    if (urls) urls.forEach(u => sp.readingPR.add(u)); else sp.feedbackBusy = true;
    sp.feedbackErr = '';
    if (shown()) render();
    const params = new URLSearchParams([['ws', sp.path], ...list(urls).map(u => ['url', u])]);
    if (fresh) params.set('fresh', '1');
    const r = await request('prs/feedback?' + params);
    if (urls) urls.forEach(u => sp.readingPR.delete(u)); else sp.feedbackBusy = false;
    if (r.ok && r.json) {
      sp.feedback = urls ? U.mergeFeedback(sp.feedback, r.json, U.toolOf(sp.info).prs) : r.json;
      const open = new Set(itemsOf(sp.feedback).filter(it => !it.resolved).map(it => it.id));
      for (const id of [...sp.picked]) if (!open.has(id)) sp.picked.delete(id);
    } else sp.feedbackErr = said(r);
    if (CB.reviews && CB.reviews.available()) CB.reviews.load(sp.path, { maxAge: 3000 }).catch(() => {}); // the rounds that sent some
    CB.emit('pr-feedback', { workspace: sp.path }); // the Changes view counts the threads on its files
    // a PR not read whose reviewer waits on an answer (the inbox says so) is read too, so the tab
    // lists every comment an ask counts
    if (urls && r.ok) { const more = U.unreadWaiting(U.readOf(list(sp.feedback && sp.feedback.prs).map(p => p.url), U.toolOf(sp.info).prs).unread, inboxRow).filter(u => !sp.readingPR.has(u)); if (more.length) loadFeedback(sp, more); }
    if (sp.path !== wsPath()) return;
    syncMarkers();
    if (shown()) render();
  }

  // ---- the strip, the tab and the markers

  // follow brings the strip's button, the tab and the markers in line with the workspace shown: the
  // button, titled with its PRs and dotted with how they stand, for a ticket's space and any with
  // PRs; the tab hidden for a workspace it is not offered in.
  function follow() {
    const sp = here(), tool = U.toolOf(sp && sp.info);
    stripTitle();
    if (CB.rp) CB.rp.refresh();
    if (sp && sp.info && !tool.offered && shown()) CB.rp.hide();
    syncMarkers();
    if (shown()) render();
  }

  // syncMarkers marks the threads of the feedback of the workspace shown in its files' editors
  // (prsutil.markersOf, the GitHub layer of CB.decor.comments): the unresolved ones, with Show
  // resolved the resolved ones too, a thread on the base side on the line its line became past the
  // file's changes.
  let markSig = '';
  function syncMarkers() {
    if (!CB.decor || typeof CB.decor.comments !== 'function') return;
    const sp = here(), fb = sp && sp.feedback;
    const marks = fb ? U.markersOf(fb.prs, fb.workspace || sp.path, { all: showAll, runsOf }) : new Map();
    const sig = JSON.stringify([...marks]);
    if (sig === markSig) return;
    markSig = sig;
    CB.decor.comments(marks, U.LAYER);
  }

  // ---- the tab (D39, D42): the one pane anatomy, paneutil.js's markup and pane.js's rows

  const P = paneutil;
  const TAB_PRS = 'prs', TAB_FEEDBACK = 'feedback', TAB_CHECKS = 'checks', TAB_MERGE = 'merge';
  const CHECKS_OFF = 'No failing checks';
  const STALE = 600000;   // ms after which what was read shows grey with its age
  const LINK = 'target="_blank" rel="noopener noreferrer"';
  // a menu row off says why as its second line (off; w127d)
  const menuItem = (label, action, { title = '', disabled = false, check = false, off = '' } = {}) => ({ html: `<span class="mcheck">${check ? '✓' : ''}</span><span>${esc(label)}</span>`, title, disabled: disabled || !!off, ...(off ? { desc: off } : {}), action });
  // pa-scale (D43): the pane's tier from its own size; short and wide lay the picked PR out in columns,
  // narrow and medium push it.
  const tierNow = () => P.tierOf(pane.clientWidth, pane.clientHeight);
  // The stacked tabs of a short pane take 132px: the columns need the low floor beside them, else
  // the picked PR is pushed as in one column.
  const SHORT_TABS = 132;
  const isWide = () => { const t = tierNow(); return P.colsAt(t) && (t !== 'short' || pane.clientWidth >= SHORT_TABS + P.TIER.low); };
  const summaryLine = () => { const sp = here(), tool = U.toolOf(sp && sp.info); return sp && sp.info && tool.on ? U.summaryLine(tool.n, tool.prs.map(u => { const pr = rowOf(sp, u); return pr ? U.prFacts(pr) : null; })) : ''; };
  // glanceNow is the PRs at a glance (prsutil.glanceOf) from what is known without asking GitHub:
  // their details as read, the inbox's rows of them, the ledger's.
  const glanceNow = sp => { const tool = U.toolOf(sp && sp.info); return U.glanceOf(tool.prs.map(url => ({ row: rowOf(sp, url), inbox: github() ? inboxRow(url) : null }))); };
  // unread says the workspace's PRs are not listed yet: the first read is on its way, or it failed.
  // Not "none": the tool stays offered (its pane shows the read, or why it failed with Try again) and
  // its button says so, where reading it as none drew the button off ("No pull requests in this
  // workspace") until the answer came, and a press meanwhile did nothing (w129c).
  const unread = sp => !!sp && !sp.info;
  const UNREAD_TITLE = { reading: 'PRs: reading…', failed: 'PRs: not listed' };
  const stripTitle = () => {
    const sp = here(), read = U.toolOf(sp && sp.info), glance = sp && sp.info ? glanceNow(sp) : { tone: '', words: '' };
    const tool = unread(sp) ? { ...read, title: sp.infoErr ? UNREAD_TITLE.failed : UNREAD_TITLE.reading } : read;
    strip.title = U.glanceTip(tool, glance, summaryLine());
    if (glance.tone) strip.dataset.prTone = glance.tone; else delete strip.dataset.prTone;
  };
  const prRows = (sp, tool) => tool.prs.map(url => {
    const d = sp.details.get(url) || {}, pr = rowOf(sp, url), fpr = sp.feedback ? list(sp.feedback.prs).find(p => p.url === url) : null;
    return { url, ref: U.refOf(url), d, pr, f: pr ? U.prFacts(pr) : null, title: (pr && pr.title) || (fpr && fpr.title) || '' };
  });
  const busyNow = sp => sp.detailsBusy || sp.feedbackBusy || sp.readingPR.size > 0 || !!sp.infoAsk;

  // a Merge row that became merged (MO-panes-7): its chip cross-fades to its new word, and its CI
  // cell, gone from the row, leaves as a ghost that closes; mergeSnap is the rows as drawn before
  const moving = el => !!el && el.getAnimations().some(a => a.playState === 'running');
  // MO-flows-9: a run row's words (merging…, waiting for CI, merged) cross-fade, its live dot comes in
  // and goes by its width, and the run's line counts: its words and its "2 of 3" cross-fade apart
  const RUN_PARTS = ['.ps-sum', '.ps-n', '.ps-rest'];
  const runPart = (el, sel) => { const x = el && el.querySelector(sel); return x ? { el: x, text: x.textContent } : null; };
  function mergeSnap() {
    const snap = new Map([...pane.querySelectorAll('.pp-merge .ps-row[data-url]')].map(r => [r.dataset.url, { chipEl: r.querySelector('.ps-chip'), chip: (r.querySelector('.ps-chip') || {}).textContent || '', ci: r.querySelector('.ps-ci:not([inert])'), ghost: r.querySelector('.ps-ci[inert]'),
      title: runPart(r, '.ps-title'), live: r.querySelector('.ps-live:not([inert])') }]));
    snap.head = RUN_PARTS.map(sel => runPart(pane.querySelector('.pp-merge .ps-head'), sel));
    return snap;
  }
  // runWords cross-fades el (now drawn anew) from the words it had (o): kept as the node it was while
  // it still fades, so a draw mid-change does not cut it
  function runWords(el, o, n) {
    if (!el || !o) return;
    if (o.text === el.textContent) { if (moving(o.el)) el.replaceWith(o.el); return; }
    const now = el.textContent;
    el.textContent = o.text;
    el.setAttribute('data-mo', '');
    if (n) CB.motion.count(el, now); else CB.motion.text(el, now, { box: null });
  }
  function runMoves(r, o) {
    runWords(r.querySelector('.ps-title'), o.title);
    const live = r.querySelector('.ps-live');
    if (live && !o.live) CB.motion.enter(live, { axis: 'x', grow: true });
    else if (!live && o.live && !CB.motion.reduced()) { r.appendChild(o.live); CB.motion.leave(o.live, null, { axis: 'x' }); }
  }
  function mergeMoves(was) {
    if (!CB.motion || !was.size) return;
    const head = pane.querySelector('.pp-merge .ps-head');
    RUN_PARTS.forEach((sel, i) => runWords(head && head.querySelector(sel), was.head[i], sel === '.ps-n'));
    for (const r of pane.querySelectorAll('.pp-merge .ps-row[data-url]')) {
      const o = was.get(r.dataset.url), chip = r.querySelector('.ps-chip');
      if (o) runMoves(r, o);
      if (!o || !chip) continue;
      if (o.chip === chip.textContent) {
        // drawn again mid-change: the moving chip and the leaving ghost stay
        if (moving(o.chipEl)) chip.replaceWith(o.chipEl);
        if (o.ghost && moving(o.ghost) && !r.querySelector('.ps-ci')) r.insertBefore(o.ghost, r.querySelector('.ps-chip'));
        continue;
      }
      const now = chip.textContent;
      chip.textContent = o.chip;
      chip.setAttribute('data-mo', '');
      CB.motion.text(chip, now);
      if (o.ci && !r.querySelector('.ps-ci') && !CB.motion.reduced()) {
        const ghost = o.ci;
        r.insertBefore(ghost, chip);
        CB.motion.leave(ghost, () => ghost.remove(), { axis: 'x' });
      }
    }
  }

  function render() {
    const sp = here();
    const box = pane.querySelector('.tp-body'), top = box ? box.scrollTop : 0, focused = pane.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    const merges = mergeSnap();
    // a first read is on the one loading contract (paneutil.loading)
    const lk = `prs ${sp ? sp.path : ''}`;
    if (sp && (sp.info || sp.infoErr)) CB.pane.answered(lk);
    pane.innerHTML = sp && sp.info ? paneHTML(sp) : sp && sp.infoErr ? unknownHTML(sp)
      : `<div class="tp pa pp"><div class="tp-body" tabindex="-1">${P.loading({ rows: 3, waited: CB.pane.waiting(lk, () => { if (here() === sp) render(); }).waited() })}</div></div>`;
    // a re-read keeps the rows under the bar (drawn anew with them, so told by the pane); a first read
    // is the skeleton alone, never the bar too
    CB.pane.busy(pane.firstElementChild, !!(sp && sp.info && busyNow(sp)), { key: pane });
    if (sp) { fillBodies(sp); wantThreads(sp); }
    mergeMoves(merges);
    pane.dataset.tier = tierNow();
    fitMergeActs();
    fitAnnounce();
    stripTitle();
    const now = pane.querySelector('.tp-body');
    if (now) now.scrollTop = top;
    if (focused) { const el = pane.querySelector(focused); if (el) el.focus({ preventScroll: true }); }
  }

  // announceHTML is the PR announcement's button in the head (prsutil.announcementButton): its tooltip
  // the message it copies, or off with why (no ticket's, or its ledger records no PR yet).
  function announceHTML(sp, tool) {
    const b = U.announcementButton(tool, U.announceText(sp.info));
    return `<button class="pp-ann" data-pp="announce" title="${esc(b.title)}" aria-label="${esc(b.label)}"${b.disabled ? ' disabled' : ''}>${P.ic('copy', 12)}<span class="pp-ann-l">${esc(b.label)}</span></button>`;
  }

  // unknownHTML says why the workspace's pull requests could not be listed, with Try again.
  const unknownHTML = sp => `<div class="tp pa pp"><div class="tp-body" tabindex="-1">${errHTML({ title: 'Cannot list this workspace\'s pull requests', why: sp.infoErr, actions: P.btn('Try again', { data: { pp: 'refresh' }, tip: 'Ask Workbench again' }) })}</div></div>`;
  // errHTML is a failed read: the shared "Can't reach Workbench" with Try again where the server did
  // not answer (never the raw cause), else what failed and why.
  const errHTML = (o, { stale = false } = {}) => (P.unreached({ message: o.why }) ? P.unreachable({ stale }) : P.err(o));

  // focusKey is a selector finding again the element of the tab that has the focus, once it is drawn
  // again.
  function focusKey(el) {
    const reply = el.closest('.pp-reply');
    if (reply) return `.pp-reply[data-id="${CSS.escape(reply.dataset.id)}"] textarea`;
    const row = el.closest('.pa-row[data-id]'), act = el.closest('[data-pp]'), tab = el.closest('[data-pp-tab]'), chip = el.closest('[data-pp-fc]');
    if (act) return `[data-pp="${CSS.escape(act.dataset.pp)}"]${act.dataset.url ? `[data-url="${CSS.escape(act.dataset.url)}"]` : ''}${act.dataset.id ? `[data-id="${CSS.escape(act.dataset.id)}"]` : ''}${act.dataset.act ? `[data-act="${CSS.escape(act.dataset.act)}"]` : ''}`;
    if (tab) return `[data-pp-tab="${CSS.escape(tab.dataset.ppTab)}"]`;
    if (chip) return `[data-pp-fc="${CSS.escape(chip.dataset.ppFc)}"]`;
    if (row) return `.pa-row[data-id="${CSS.escape(row.dataset.id)}"] > [data-pa="row"]`;
    return el.matches('.tp-body') ? '.tp-body' : null;
  }

  // tabOf is the tab shown: the one picked while it is offered; unpicked, a ticket's space opens on
  // Merge once a merge run is kept or every PR can merge, else on Pull requests.
  function tabOf(sp, checks) {
    const merge = mergeOffered(sp);
    if (sp.tab === TAB_FEEDBACK && github()) return TAB_FEEDBACK;
    if (sp.tab === TAB_CHECKS && checks.length) return TAB_CHECKS;
    if (sp.tab === TAB_MERGE && merge) return TAB_MERGE;
    if (!sp.tab && merge && (loadRun(U.toolOf(sp.info).key) || U.mergeable(shipRows(sp)))) return TAB_MERGE;
    return TAB_PRS;
  }
  // mergeOffered: a ticket's space with pull requests has the Merge tab (the merge in order, clean up).
  const mergeOffered = sp => !!sp && !!sp.info && U.toolOf(sp.info).ticket && U.toolOf(sp.info).on;
  // pushedPR is the PR whose facts and threads take the pane's place (one column: narrow, medium).
  const pushedPR = (sp, tab, rows) => (tab === TAB_PRS && !isWide() && sp.openPR ? rows.find(r => r.url === sp.openPR) || null : null);

  // emptyHTML is a workspace with no PRs yet: what shows here once there are, and the one next step.
  // With GitHub on, a ticket's space searches GitHub for its PRs as the pane shows (findPRs); Search
  // GitHub asks again, for a PR opened elsewhere a moment ago. With GitHub off, the ledger's PRs show.
  function emptyHTML(sp, tool, gh) {
    const searching = !!sp.findAsk, find = gh && tool.ticket;
    const foot = !gh ? 'GitHub is off in your profile, so only the PRs the ticket\'s ledger records show here'
      : sp.findErr ? `GitHub could not be searched: ${sp.findErr}` : find && sp.foundAt ? `Searched GitHub ${P.when(sp.foundAt)}` : '';
    return P.empty({ title: 'No PRs yet', rows: [{ icon: 'commit', text: 'Open a PR from this workspace\'s branch: it shows here with its checks, review and threads' }],
      action: find ? P.btn(searching ? 'Searching GitHub…' : 'Search GitHub', { data: { pp: 'find' }, disabled: searching, tip: 'Look on GitHub for PRs of this workspace\'s branches' }) : '', foot });
  }

  function paneHTML(sp) {
    const tool = U.toolOf(sp.info), gh = github();
    if (!tool.on) return `<div class="tp pa pp" data-pp-empty><div class="tp-body" tabindex="-1">${emptyHTML(sp, tool, gh)}</div></div>`;
    const rows = prRows(sp, tool), checks = gh ? U.checkRows(rows) : [], tab = tabOf(sp, checks), wide = isWide();
    const counts = sp.feedback ? U.fbCounts(sp.feedback.prs) : null;
    const word = !gh ? { text: 'GitHub is off', tone: '' } : sp.detailsBusy && !rows.some(r => r.f) ? { text: 'Reading GitHub…', tone: 'prog' } : U.headWord(rows.map(r => r.f));
    // "read now", "read 5m ago": the time never stands bare beside the state word. One stamp per view
    // (Z6-24): on Feedback it is the older of the PRs' and the feedback's reads
    const fbAt = tab === TAB_FEEDBACK && sp.feedback ? Date.parse(sp.feedback.fetchedAt) : NaN, readAt = sp.readAt && !Number.isNaN(fbAt) ? Math.min(sp.readAt, fbAt) : sp.readAt || (Number.isNaN(fbAt) ? 0 : fbAt);
    const read = gh && readAt ? P.age(Date.now() - readAt > STALE ? P.when(readAt) : `read ${P.when(readAt)}`, { stale: Date.now() - readAt > STALE, tip: `Read from GitHub ${P.whenTip(readAt)}` }) : '';
    const head = P.head({ key: `${tool.n} pull request${tool.n === 1 ? '' : 's'}`, keyShort: `${tool.n} PR${tool.n === 1 ? '' : 's'}`, ui: true, status: word.text, tone: word.tone, right: read + announceHTML(sp, tool), tip: tool.key });
    // the stage tabs (D-panesB-10): a mark on the first stage not done, ticks on those done; the
    // Feedback count is the Open chip's once the feedback of every PR is read, the PRs' own threads before
    const fbRead = counts ? U.readOf(list(sp.feedback.prs).map(x => x.url), tool.prs) : null;
    const openN = counts && fbRead.of === fbRead.all ? counts.open : U.openThreads(rows.map(r => r.pr));
    const stage = Object.fromEntries((gh ? U.stages({ rows: shipRows(sp), open: openN }) : []).map(x => [x.id, { ...x, stTip: U.stageTip(x.st) }]));
    const mark = id => (stage[id] && stage[id].st ? { st: stage[id].st, stTip: stage[id].stTip } : {});
    const fbN = stage.feedback ? stage.feedback.count : counts ? counts.open || '' : '';
    const tabs = P.tabs([{ id: TAB_PRS, label: 'Pull requests', short: 'PRs', count: tool.n, on: tab === TAB_PRS, ...mark('prs') },
      ...(gh ? [{ id: TAB_FEEDBACK, label: 'Feedback', count: fbN, on: tab === TAB_FEEDBACK, tip: fbN ? `What the reviewers said on GitHub: ${fbN} open thread${fbN === 1 ? '' : 's'}` : 'What the reviewers said on GitHub', ...mark('feedback') }] : []),
      // Checks stands with GitHub on, off with none failing (w127d)
      ...(checks.length ? [{ id: TAB_CHECKS, label: 'Checks', count: checks.length, on: tab === TAB_CHECKS, tip: 'The checks failing', st: 'fail', stTip: U.stageTip('fail') }] : gh ? [{ id: TAB_CHECKS, label: 'Checks', on: false, tip: CHECKS_OFF }] : []),
      ...(mergeOffered(sp) ? [U.mergeState(shipRows(sp)).key === 'done' ? { id: TAB_MERGE, label: 'Merged', on: tab === TAB_MERGE, tip: 'Every pull request is merged: what is left to clean up', ...mark('merge') }
        : { id: TAB_MERGE, label: 'Merge', count: stage.merge ? stage.merge.count : '', countShort: stage.merge ? String(stage.merge.count).replace(' of ', '/') : '', on: tab === TAB_MERGE, tip: 'Merge in order, then clean up', ...mark('merge') }] : [])], { attr: 'data-pp-tab', label: 'Pull requests' }).replace(`data-pp-tab="${TAB_CHECKS}" aria-selected="false" tabindex="-1" title="${CHECKS_OFF}"`, `data-pp-tab="${TAB_CHECKS}" aria-selected="false" tabindex="-1" disabled title="${CHECKS_OFF}"`);
    const open = `<div class="tp pa pp${wide ? ' pp-wide' : ''}" data-tier="${tierNow()}" data-tab="${tab}"`;
    // one column: the PR picked takes the pane's place under its back line (pa-drill), tabs and list gone
    const pushed = pushedPR(sp, tab, rows);
    if (pushed) return `${open} data-pp-pushed>${drillHTML(sp, pushed, rows)}</div>`;
    const main = tab === TAB_FEEDBACK ? feedbackTabHTML(sp, '') : tab === TAB_CHECKS ? `<div class="tp-body" tabindex="-1">${checksHTML(sp, checks)}</div>`
      : tab === TAB_MERGE ? `<div class="tp-body pp-merge" tabindex="-1">${mergeHTML(sp)}</div>` : prsTabHTML(sp, tool, rows, wide);
    return `${open}>${head}${tabs}<div class="tp-main">${main}</div></div>`;
  }

  // prsTabHTML is the Pull requests tab: what could not be read, then a row per PR, under a line for
  // each head branch where they are on more than one, the merged and closed ones folded away. Wide,
  // the picked PR's facts and its threads show beside the rows instead of under its row.
  function prsTabHTML(sp, tool, rows, wide) {
    const by = new Map(rows.map(r => [r.url, r])), groups = U.groupsOf(sp.info, tool.prs), most = Math.max(0, ...rows.map(r => (r.pr ? (+r.pr.additions || 0) + (+r.pr.deletions || 0) : 0)));
    const inView = r => !(r.f && (r.f.state.key === 'merged' || r.f.state.key === 'closed'));
    const order = mergeOffered(sp) && rows.length > 1 && groups.length <= 1 ? U.mergeOrder(tool.prs) : [];
    const shared = U.sharedTitle(rows.map(r => r.title));
    const row = r => prRowHTML(sp, r, { most, wide, picked: !!picked && picked.url === r.url, ord: order.indexOf(r.url) + 1, of: order.length, shared: !!shared });
    const sharedHead = shared ? `<div class="tp-h pa-h pp-shared"><span>${esc(shared)}</span></div>` : '';
    if (order.length) rows = order.map(u => by.get(u)).filter(Boolean);
    // the PR beside the rows is the one picked, else the first row in view (never one inside a closed fold)
    const picked = wide ? by.get(sp.openPR) || rows.find(inView) || rows[0] : null;
    const ahead = mergeOffered(sp) ? unpushed(sp).map(a => P.note(`<b>${esc(a.name)}</b> · ${a.ahead} local commit${a.ahead === 1 ? '' : 's'} on ${esc(a.branch)}, not pushed${a.dirty ? ' · uncommitted changes too' : ''}`)).join('') : '';
    const notes = ahead + (sp.infoErr ? errHTML({ title: 'Cannot list the pull requests again', why: sp.infoErr }, { stale: true }) : '')
      + (sp.findErr ? P.note(`Cannot search GitHub for more of its pull requests: ${esc(sp.findErr)}`) : '');
    let listHTML;
    if (groups.length > 1) {
      listHTML = groups.map(g => `<div class="tp-h pa-h pp-bh" title="${esc(g.branch ? `Head branch ${g.branch}${g.bases.length ? `, merges into ${g.bases.join(', ')}` : ''}` : 'Head branch unknown')}">`
        + `<span class="pp-branch">${esc(g.branch || 'Other branches')}</span>${g.bases.length ? `<span class="pp-base">→ ${esc(g.bases.join(', '))}</span>` : ''}<span class="n">${g.prs.length}</span></div>`
        + g.prs.map(u => row(by.get(u))).join('')).join('');
    } else {
      const gone = rows.filter(r => r.f && (r.f.state.key === 'merged' || r.f.state.key === 'closed')), open = rows.filter(r => !gone.includes(r));
      const fold = gone.length && open.length;
      listHTML = sharedHead + (fold ? open : rows).map(row).join('')
        + (fold ? P.fold(gone.every(r => r.f.state.key === 'merged') ? 'Merged' : 'Merged and closed', esc(U.mergedLine(gone)), { open: sp.goneOpen || gone.some(r => r.url === sp.openPR), body: gone.map(row).join(''), id: 'gone' }) : '');
    }
    if (!wide || !picked) return `<div class="tp-body" tabindex="-1">${notes}${listHTML}</div>`;
    const facts = `<div class="tp-h pa-h pp-bh pp-fh"><span class="pp-branch">${esc(picked.ref)}</span><span class="pp-base">${esc(picked.title)}</span></div><div class="pp-pad pa-row pp-prx" tabindex="-1" data-url="${esc(picked.url)}">${prDetailHTML(sp, picked, most)}</div>`;
    // a PR with no open threads has no threads column: the rows take the width, its facts beside them
    // (their Threads line says there are none)
    const threads = github() && hasThreads(sp, picked) ? threadsHTML(sp, picked) : '';
    return `<div class="pa-body"><div class="pa-scale${threads ? '' : ' pp-two'}"><div class="pa-list tp-body" tabindex="-1">${notes}${listHTML}</div>`
      + `<div class="pa-detail ${threads ? 'pp-c3' : 'pp-c2'}" tabindex="-1">${threads || facts}</div>${threads ? `<div class="pa-ctx pp-c2">${facts}</div>` : ''}</div></div>`;
  }

  // drillHTML is a PR pushed over the list (one column): its back line, its facts, its open threads.
  function drillHTML(sp, pushed, rows) {
    const at = rows.indexOf(pushed), most = Math.max(0, ...rows.map(r => (r.pr ? (+r.pr.additions || 0) + (+r.pr.deletions || 0) : 0)));
    // ‹ › stand with one PR, off, saying why (w127d)
    const one = rows.length < 2, crumb = P.crumb({ back: 'Pull requests', name: `${pushed.ref} ${pushed.title}`, pos: `${at + 1} of ${rows.length}`, attr: 'data-pp-drill' });
    return (one ? crumb.replace(/title="(Previous|Next) \((K|J)\)"/g, 'disabled title="This workspace has only one PR"') : crumb)
      + `<div class="tp-body pp-drill" tabindex="-1" data-url="${esc(pushed.url)}"><div class="pa-row pp-pr pp-prx" tabindex="-1" data-open data-id="${esc(pushed.url)}" data-url="${esc(pushed.url)}" data-state="${esc(pushed.f ? pushed.f.state.key : '')}"><div class="tp-crx">${prDetailHTML(sp, pushed, most)}</div></div>${threadsHTML(sp, pushed)}</div>`;
  }

  // threadsHTML is the picked PR's open threads. They are read as the PR is picked (wantThreads): a
  // loading row meanwhile, never a button to ask for them (Rule 0.6).
  function threadsHTML(sp, picked) {
    if (!github()) return '';
    const fpr = sp.feedback ? list(sp.feedback.prs).find(p => p.url === picked.url) : null;
    return fpr ? fbRowsHTML(sp, picked.url, U.FB_OPEN) || `<div class="pp-none">No open threads on ${esc(picked.ref)}</div>`
      : sp.feedbackErr ? errHTML({ title: 'Cannot read the feedback', why: sp.feedbackErr, actions: P.btn('Try again', { data: { pp: 'prfeedback', url: picked.url } }) }) : `<div class="pp-threads-wait" data-url="${esc(picked.url)}">${P.skeleton(2)}</div>`;
  }
  // hasThreads says the picked PR's threads column has something to show: open threads, a failed
  // read, or a read still under way. Read with none open, it has nothing: no column.
  function hasThreads(sp, picked) {
    const fpr = sp.feedback ? list(sp.feedback.prs).find(p => p.url === picked.url) : null;
    return !fpr || !!fbRowsHTML(sp, picked.url, U.FB_OPEN);
  }
  // wantThreads reads the feedback of the PR whose threads the pane is waiting to show, once: what
  // was read is kept per PR (sp.feedback), and a failed read waits for Try again.
  function wantThreads(sp) {
    const wait = pane.querySelector('.pp-threads-wait[data-url]'), url = wait ? wait.dataset.url : '';
    if (!url || sp.feedbackBusy || sp.readingPR.has(url) || sp.feedbackErr) return;
    queueMicrotask(() => loadFeedback(sp, [url]));
  }

  // prRowHTML is a PR's row: its state's glyph (the checks' text its tooltip), its ref, Draft beside
  // it on a draft (Z6-23: in that one place on every row, the right edge left to CI), its title with
  // Merged or Closed in dim words where the word does not say it, then its one word (prsutil.rowState:
  // the glyph and the word are one value); open, its facts under it.
  function prRowHTML(sp, r, { most = 0, wide = false, picked = false, ord = 0, of = 0, shared = false } = {}) {
    const f = r.f, open = false, draft = !!f && f.state.key === 'draft';
    const rs = f ? U.rowState(f, U.shipRow(r.url, rowOf(sp, r.url), github() ? { inbox: inboxRow(r.url), inboxAt: inboxAt(), words: reasonWords() } : {})) : null;
    const said = rs ? rs : r.d.error ? { text: 'Cannot read it', tone: 'fail' } : { text: sp.detailsBusy ? 'Reading…' : '', tone: '' };
    const word = draft && said.text === f.state.label ? { ...said, text: '' } : said;
    const mark = draft ? `<span class="pp-d pp-dm">${esc(f.state.label)}</span> ` : '';
    const dim = f && f.state.key && f.state.key !== 'open' && !draft && word.text !== f.state.label ? ` <span class="pp-d">${esc(f.state.label)}</span>` : '';
    return P.row({ id: r.url, st: rs ? rs.st : 'open', glyph: rs ? P.glyph(rs.st, rs.text || f.ci.text) : null,
      label: r.ref, html: (ord ? `<i class="pp-ord" title="${esc(`Merges ${ord} of ${of}`)}">${ord}</i>` : '') + mark + (shared ? '' : esc(r.title)) + dim, ev: esc(word.text), evTone: word.tone, open, detail: open ? prDetailHTML(sp, r, most) : '',
      data: { url: r.url, state: f ? f.state.key : '' }, cls: `pp-pr${picked ? ' sel' : ''}${ord ? ' pp-chained' : ''}${shared ? ' pp-noti' : ''}` });
  }

  // prDetailHTML is a PR's facts as its open row lists them: its checks as chips (those failing by
  // name, linking to their runs), its review, what keeps it from merging, its threads with the way
  // to them, its size and its last update; then what can be done with it. With GitHub off, what the
  // ledger records alone.
  // notReady is why Mark ready is off on a PR that is no draft.
  const notReady = pr => ({ merged: 'It is merged', closed: 'It is closed' }[dashutil.prState(pr).key] || 'Already ready for review');
  function prDetailHTML(sp, r, most = 0) {
    const { url, f, d, pr } = r, name = U.nameOf(url);
    const out = `<a class="tp-btn" href="${esc(url)}" ${LINK} title="${esc(`Open ${r.ref} on GitHub`)}">${P.ic('ext', 12)}Open on GitHub</a>`;
    const more = P.iconBtn('more', { act: 'more', tip: 'More' });
    if (!github()) {
      return (f ? P.kv('CI', `${P.ck(U.ciGlyph(f.ci.key), f.ci.text || 'No checks')} <span class="pa-q pp-ledger">from the ledger, GitHub is off</span>`) : '') + `<div class="tp-btns">${out}<span class="tp-sp"></span>${more}</div>`;
    }
    if (!f) return (d.error ? errHTML({ title: 'Cannot read it', why: d.error }) : sp.detailsBusy ? P.skeleton(2) : '') + `<div class="tp-btns">${out}${P.btn('Mark ready', { data: { pp: 'ready', url }, disabled: true, tip: d.error ? 'Cannot read the PR from GitHub' : 'Reading the PR from GitHub…' })}<span class="tp-sp"></span>${more}</div>`;
    const failing = f.ci.failing.map(c => (c.url ? `<a href="${esc(c.url)}" ${LINK} title="Open its run">${P.ck('fail', c.name)}</a>` : P.ck('fail', c.name))).join('');
    const people = f.review.people.map(p => `<span${p.at ? ` title="${esc(P.whenTip(p.at))}"` : ''}>${esc(p.login)} ${esc(p.text)}</span>`);
    const review = [f.review.text ? `<span>${esc(U.decisionWord(f.review.text))}</span>` : '', ...people].filter(Boolean).join(' · ') || '<span class="pa-q">No reviews yet</span>';
    const busy = sp.readying.has(url), failed = sp.readyErr.get(url);
    const why = !failed ? '' : failed.unknown ? `<div class="pp-ready-err pp-warn">${esc(failed.text)}</div>` : `<div class="pp-ready-err pp-err">Cannot mark it ready for review: ${esc(failed.text)}</div>`;
    // Mark ready stands: off on a PR that is no draft, reading "Ready for review" (w127d)
    const ready = busy || U.readyOf(url, pr) ? P.btn(busy ? 'Marking ready…' : 'Mark ready', { data: { pp: 'ready', url }, disabled: busy, tip: busy ? `Marking ${name} ready for review…` : `Mark ${name} ready for review: its reviewers are notified (5 s to undo)` })
      : P.btn('Ready for review', { data: { pp: 'ready', url }, disabled: true, tip: notReady(pr) });
    const space = CB.askSpace && typeof CB.askSpace.openPR === 'function' ? P.btn('PR workspace', { data: { pp: 'space', url }, quiet: true, tip: 'Open PR workspace: its head in a worktree, beside an agent to ask about it' }) : '';
    return `<div class="pp-facts">${P.kv('CI', failing || P.ck(U.ciGlyph(f.ci.key), f.ci.text || 'No checks'))}${P.kv('Review', review)}${f.merge ? P.kv('Merge', esc(f.merge.text)) : ''}`
      + P.kv('Threads', esc(U.threadWords(pr)))
      + (typeof pr.additions === 'number' ? P.kv('Size', P.diff(pr.additions, pr.deletions, { of: most, width: 70 })) : '')
      + (f.updatedAt ? P.kv('Updated', `<span title="${esc(P.whenTip(f.updatedAt))}">${esc(P.when(f.updatedAt))}</span>${d.error ? ` <span class="pp-err" title="${esc(d.error)}">refresh failed</span>` : ''}`) : '')
      + `</div>${why}<div class="tp-btns">${out}${ready}${space}<span class="tp-sp"></span>${more}</div>`;
  }

  // checksHTML is the Checks tab: a row per failing check, which opens on the way to its run.
  function checksHTML(sp, checks) {
    return checks.map(c => P.row({ id: c.id, st: 'fail', label: c.ref, text: c.name, ev: 'failed', evTone: 'fail', open: sp.openCheck === c.id, cls: 'pp-ck-row', data: { url: c.url },
      detail: `<p>Its log is on GitHub: Workbench reads which checks failed, not what they printed.</p><div class="tp-btns">${c.run ? `<a class="tp-btn" href="${esc(c.run)}" ${LINK}>${P.ic('ext', 12)}Open its run</a>` : `<button class="tp-btn" disabled title="GitHub gave no run link for this check">${P.ic('ext', 12)}Open its run</button>`}`
        + `<a class="tp-btn tp-quiet" href="${esc(c.url + '/checks')}" ${LINK}>All checks of ${esc(c.ref)}</a></div>` })).join('');
  }

  // feedbackTabHTML is the Feedback tab: one line of filter chips with when GitHub was read, then
  // the reviewers' own comments under a line per PR, drawn with the one comment row.
  function feedbackTabHTML(sp) {
    const fb = sp.feedback, url = fb && sp.fbPR && list(fb.prs).some(p => p.url === sp.fbPR) ? sp.fbPR : '';
    const counts = fb ? U.fbCounts(fb.prs, url) : { open: '', resolved: '', reviews: '' }, filter = U.fbFilter(sp.fbFilter, fb ? counts : { open: 1, reviews: 0 });
    const rd = U.readOf(fb ? list(fb.prs).map(p => p.url) : [], U.toolOf(sp.info).prs), partTip = rd.partial ? `, of the ${rd.of} PR${rd.of === 1 ? '' : 's'} read` : '';
    // Read all stands once feedback is read, "All read" when every PR's is (w127d)
    const readAll = rd.partial ? `<button class="pa-fc pp-readall hit" data-pp="readall" title="Read the feedback of the other ${rd.unread.length} too"${sp.feedbackBusy ? ' disabled' : ''}>${esc(rd.action)}</button>`
      : fb ? '<button class="pa-fc pp-readall hit" data-pp="readall" disabled title="Every PR\'s feedback is read">All read</button>' : '';
    // when it was read is the head's one stamp; the bar says only that some PRs are not read yet
    const from = fb && rd.partial ? `<span class="pa-q pp-from" title="${esc(`Feedback of ${rd.of} of ${rd.all} PRs read ${P.whenTip(fb.fetchedAt)}`)}">${esc(rd.text)}</span>` : '';
    const plan = fb && U.toolOf(sp.info).ticket ? U.sendPlan(url ? list(fb.prs).filter(p => p.url === url) : fb.prs, new Set(), sentOf(sp), overrides(sp)) : null, sendAll = U.sendAllLabel(plan ? plan.n : 0);
    // with the ticket tool, Send stands: "Nothing to send" with none (w127d)
    const all1 = !plan ? '' : plan.n ? `<button class="tp-btn pp-sendall hit" data-pp="sendall" title="Hand every unresolved comment of others${url ? ' on ' + esc(U.refOf(url)) : ''} to the ticket's agent as one review round (asks first)">${esc(sendAll)}</button>`
      : `<button class="tp-btn pp-sendall hit" data-pp="sendall" disabled title="No unresolved comments of others to send">${esc(sendAll)}</button>`;
    const only = url ? `<button class="pa-fc pp-only hit" data-pp="fbclear" aria-pressed="true" title="Show every PR's feedback">${esc(U.refOf(url))} ×</button>` : '';
    const bar = P.bar({ chips: [{ id: U.FB_OPEN, label: 'Open', count: counts.open, on: filter === U.FB_OPEN, tip: 'Threads not resolved' + partTip }, { id: U.FB_RESOLVED, label: 'Resolved', count: counts.resolved, on: filter === U.FB_RESOLVED, tip: rd.partial ? 'Threads resolved' + partTip : '' },
      { id: U.FB_REVIEWS, label: 'Reviews', count: counts.reviews, on: filter === U.FB_REVIEWS, tip: 'Review summaries and conversation comments' + partTip }], right: only + readAll + from + all1, attr: 'data-pp-fc' });
    const low = fb ? U.budgetText(fb.rate) : '';
    const notes = (sp.feedbackErr ? errHTML({ title: 'Cannot read the feedback', why: sp.feedbackErr, actions: P.btn('Try again', { data: { pp: 'feedback' } }) }) : '') + (low ? P.note(esc(low)) : '');
    const none = { open: ['No open threads', 'Threads the reviewers resolve move to Resolved.'], resolved: ['Nothing resolved yet', 'A thread resolved here or on GitHub shows under this chip.'], reviews: ['No reviews yet', 'Review summaries and conversation comments show under this chip.'] }[filter];
    const body = !fb ? (sp.feedbackErr ? '' : P.skeleton(3)) : fbRowsHTML(sp, url, filter) || P.empty({ title: none[0], rows: [{ key: 'R', text: 'Reply on GitHub from a thread\'s open row' }, { key: 'Space', text: 'Include in round: a draft in Comments for the next round' }, { key: 'S', text: 'Send to agent now, with a note' }], foot: none[1] });
    return `${bar}<div class="tp-body" tabindex="-1">${notes}${body}</div>`;
  }

  // fbRowsHTML is the comments of the PRs read (of one with url) under a chip, a line per PR.
  function fbRowsHTML(sp, url, filter) {
    const sent = sentOf(sp);
    return U.fbList(sp.feedback.prs, filter, url).map(g => { const shared = U.fbShared(g.items, sent); return `<div class="tp-h pa-h pp-bh"><span class="pp-branch">${esc(g.ref)}</span><span class="n">${g.items.length}</span>`
      + (shared.round ? `<span class="pp-d pp-shared" title="Every comment here went to the agent in that round">${esc(shared.round)}</span>` : '')
      + (shared.author ? `<span class="pa-q pp-shared">${esc(shared.author)}</span>` : '')
      + `${g.more ? '<span class="pp-base" title="GitHub has more threads, replies, reviews or comments than were read: see them there">more on GitHub</span>' : ''}</div>`
      + (g.error ? errHTML({ title: `GitHub gave none of ${g.ref}`, why: g.error }) : '') + botsHTML(sp, g, sent, shared); }).join('');
  }

  // botsHTML is a PR's rows with the machine reports that ask nothing folded into one line, which
  // opens in place ("7 bot reports, no action", or one report's headline); a fold holding the row
  // open or picked is open.
  function botsHTML(sp, g, sent, shared = {}) {
    const split = U.botReports(g.items, overrides(sp)), row = it => fbRowHTML(sp, g, it, sent, shared);
    if (!split.bots.length) return U.peopleFirst(g.items).map(row).join('');
    const open = !!sp.botsOpen[g.url] || split.bots.some(it => it.id === sp.openItem || it.id === sp.cur);
    return split.rest.map(row).join('') + P.fold(split.head, esc(split.tail), { open, body: split.bots.map(row).join(''), id: `bots:${g.url}`, tip: split.line });
  }

  // draftFor is the draft in Comments that Send to agent left for a thread, if it is still one.
  function draftFor(sp, it, ref) {
    const d = U.draftOf(it, ref), st = d && CB.reviews && CB.reviews.state(rootOf(sp));
    return d && st ? list(st.comments).find(c => c && c.status === 'draft' && c.body === d.body) || null : null;
  }

  // fbRowHTML is a comment's row: its glyph (waits, resolved, outdated), its first words, who wrote
  // it and when; open, where it is, the line it is on, what it says and its replies, the reply box,
  // then Include in round (or Send to agent) and Resolve. Its code is a click on the row away (goTo).
  // What every row of its PR shares (shared: U.fbShared) its head line says once, so the row does not.
  function fbRowHTML(sp, g, it, sent, shared = {}) {
    const open = sp.openItem === it.id, chips = U.chipsOf(it, sent).filter(c => (c.tone === 'warn' || c.tone === 'bad' || /sent/i.test(c.text)) && c.text !== shared.round).map(c => `<span class="pp-d"${c.title ? ` title="${esc(c.title)}"` : ''}>${esc(c.text)}</span>`).join(' ');
    const drafted = !!draftFor(sp, it, g.ref);
    // the end is who and the chips, cut first where the row is short, then the date, kept whole
    const ev = `<span class="pp-evl">${drafted ? '<span class="pp-d pp-drafted" title="A draft in Comments, for the next round">draft</span> · ' : ''}${chips ? chips + ' · ' : ''}${shared.author ? '' : `<span title="${esc(it.author || 'ghost')}">${esc(it.author || 'ghost')}</span> ·&nbsp;`}</span><span class="pp-evd" title="${esc(P.whenTip(it.at))}">${esc(P.when(it.at))}</span>`;
    return P.row({ id: it.id, st: U.fbGlyph(it), text: U.excerpt(it.body), ev, open, detail: open ? fbDetailHTML(sp, g, it, drafted) : '', cls: `pa-cr pp-fb-row${it.id === sp.cur ? ' sel' : ''}`, data: { url: g.url } })
      .replace('</button>', `</button><button class="pa-ib pa-more hit" data-pa="more" tabindex="-1" aria-haspopup="menu" aria-expanded="false" title="More (or right-click)" aria-label="More">${P.ic('more', 14)}</button>`);
  }

  function fbDetailHTML(sp, g, it, drafted) {
    const busy = sp.threadBusy.has(it.id), acts = U.threadActs(it, { github: github() }), reply = acts.find(a => a.c === U.THREAD_REPLY), settle = acts.find(a => a.c !== U.THREAD_REPLY);
    const line = U.anchorOf(it).slice(-1)[0], inFile = it.kind === U.THREAD && !it.missing && !!it.rel;
    const place = `<div class="pp-place">${esc(U.placeOf(it))}${it.side === 'old' ? ' · base' : ''}${it.outdated ? ' · outdated' : ''}${it.missing ? ' · not in this workspace' : ''}${notedHTML(sp, it)}</div>`;
    const code = line && line.trim() ? `<div class="pp-cl"><span class="ln">${esc(it.line || '')}</span><span class="c">${esc(line)}</span></div>` : '';
    const replies = list(it.replies).map((r, i) => `<div class="pp-rp"><div class="pp-rp-who"><b>${esc(r.author + (r.bot ? ' (bot)' : '') + (r.mine ? ' (you)' : ''))}</b><span class="pa-q" title="${esc(P.whenTip(r.at))}">${esc(P.when(r.at))}</span></div><div class="pp-md" data-md="${esc(it.id)}" data-reply="${i}"></div></div>`).join('');
    const box = sp.replying.has(it.id) ? replyHTML(sp, it) : reply ? `<button class="pp-rbox" data-pp="thread" data-act="${esc(reply.c)}" data-id="${esc(it.id)}" title="${esc(reply.title)}"${busy ? ' disabled' : ''}><span>Reply on GitHub…</span>${P.kbd('R')}</button>` : '';
    // Space includes a thread in the next round or leaves it out again, as on a draft in Comments; S
    // is Send to agent…, which opens the agent's composer: the thread goes now, with the user's own note
    // they stand on a resolved thread too, off, saying why (w127d)
    const shut = U.isOpen(it) ? '' : 'This thread is resolved';
    const roundWhy = shut || (inFile || drafted ? '' : it.missing ? 'Its file is not in this workspace' : 'Only a comment on a line of code goes in a round: Send to agent… instead');
    const round = roundWhy ? P.btn('Include in round', { data: { pp: 'toagent', id: it.id }, disabled: true, tip: roundWhy })
      : P.btn(drafted ? 'Leave out' : 'Include in round', { key: 'Space', data: { pp: 'toagent', id: it.id }, tip: drafted ? 'Take its draft out of the next round' : 'Leave it in Comments as a draft for the next round, which the header sends' });
    const send = round + (shut ? P.btn('Send to agent…', { data: { pp: 'note', id: it.id }, disabled: true, tip: shut })
      : P.btn('Send to agent…', { key: 'S', data: { pp: 'note', id: it.id }, tip: 'Hand it to the ticket\'s agent now, with a note of yours if you like (your answer, or what to do about it)' }));
    // the thread's mark, stated once, as the control that changes it; off on a resolved thread or one
    // of yours
    const triWhy = shut ? 'Resolved threads need nothing' : it.mine ? 'Your own comment' : '';
    const mark = it.url ? U.triageOf(it, { [it.url]: store.get(triageKey(it.url), '') }) : '';
    const tri = mark ? `<select class="pp-tri" data-pp-tri="${esc(it.id)}" aria-label="What this comment needs" title="${esc(triWhy || 'What this comment needs: yours to change')}"${triWhy ? ' disabled' : ''}>${Object.entries(U.TRIAGE).map(([k, v]) => `<option value="${k}"${k === mark ? ' selected' : ''}>${esc(v.label)}</option>`).join('')}</select>` : '';
    const settleBtn = settle ? P.btn(settle.label, { key: 'X', data: { pp: 'thread', act: settle.c, id: it.id }, tip: settle.title, disabled: busy }) : '';
    return `${place}${code}<div class="pp-md" data-md="${esc(it.id)}"></div>${replies}${box}<div class="tp-btns">${busy ? SPIN : ''}${send}${settleBtn}${tri}</div>`;
  }

  // notedHTML says a thread went to the agent with a note of the user's, and when.
  function notedHTML(sp, it) {
    const at = U.notedAt(store.get(notedKey(sp), {}), it.id);
    return at ? ` · <span class="pp-noted" title="${esc(P.whenTip(at))}">${esc(U.notedLine(P.when(at)))}</span>` : '';
  }

  // startNote is Send to agent… of a thread (id): the agent's one composer (CB.wsHeader.message),
  // where a note of the user's is optional (Z6-13); sendNote sends what it holds.
  function startNote(sp, id) {
    const it = itemOf(sp, id), tool = U.toolOf(sp.info);
    if (!it || !U.isOpen(it)) return;
    if (!tool.ticket) { toast("Send to agent goes to a ticket's Claude session: this workspace is no ticket's", 4000); return; }
    sp.openItem = id;
    const words = { to: `Send ${it.author ? it.author + "'s" : 'this'} thread to ${tool.key}'s agent`, placeholder: 'A note for the agent: your answer, or what to do (optional)',
      consequence: 'goes now with your note; with none, as a round of its own, which asks first', send: 'Send to agent' };
    if (!CB.wsHeader || !CB.wsHeader.message || !CB.wsHeader.message(sp.path, '', { words, empty: true, send: (text, { start }) => sendNote(sp, id, text, start) })) toast(`Send to agent needs ${tool.key}'s workspace open here`, 4000);
  }
  const notedKey = sp => `prs.noted.${sp.path}`;
  // sendNote sends thread id with the user's note (text): typed to the session (prsutil.agentNote),
  // starting one where none runs (start); with no note, as a round of its own (sendOne). True once
  // it went, or the round's own dialog took it.
  async function sendNote(sp, id, text, start = false) {
    const it = itemOf(sp, id);
    if (!it) return false;
    if (U.noteSend(text) === 'round') { sendOne(sp, it); return true; }
    // the ledger first: the thread goes as a round of its own, so Rounds lists it as sent; then the
    // note is typed to the session. A send the ledger refused types nothing.
    const pr = prOfItem(sp, it.id), key = U.toolOf(sp.info).key;
    const r = CB.reviews && pr ? await CB.reviews.sendPRFeedback(sp.path, [it.id], [pr.url]) : { status: 0, error: 'Sending needs the review routes, which are off here' };
    const o = U.sendOutcome(r.json, r.status, { key, error: r.error });
    if (!o.ok) { toast(o.text, 6000); return false; }
    const ok = await message(key, U.agentNote({ ...it, ref: U.refOf(pr) }, text), { fresh: start });
    if (ok) store.set(notedKey(sp), U.noted(store.get(notedKey(sp), {}), it.id, Date.now()));
    if (shown() && sp.path === wsPath()) render();
    return ok;
  }

  // fillBodies renders the Markdown of the comments shown whole into their rows.
  function fillBodies(sp) {
    for (const slot of pane.querySelectorAll('.pp-md[data-md]')) {
      const it = itemOf(sp, slot.dataset.md), src = it && slot.dataset.reply != null ? list(it.replies)[+slot.dataset.reply] : it;
      if (!src) continue;
      if (typeof mdCommentFragment === 'function') slot.appendChild(mdCommentFragment(U.emojiText(src.body || '')));
      else slot.textContent = src.body || '';
    }
  }

  // readSome is the PRs whose feedback a refresh reads again: null for all of them, where it was read
  // of every PR listed; else those it was read of.
  function readSome(sp) {
    const read = list(sp.feedback && sp.feedback.prs).map(p => p.url), all = U.toolOf(sp.info).prs;
    return all.every(u => read.includes(u)) ? null : read.filter(u => all.includes(u));
  }

  // refresh is Refresh in the slot head's ⋯: the PRs listed again, their details read again from
  // GitHub, and the feedback where it was read.
  function refresh(sp) {
    sp.readyErr.clear();
    const done = loadInfo(sp, true).then(() => loadDetails(sp, true));
    if (sp.feedback) loadFeedback(sp, readSome(sp));
    else if (sp.tab === TAB_FEEDBACK) loadFeedback(sp);
    if (shown()) render();
    return done;
  }

  // setTab shows a tab; the Feedback tab reads the feedback the first time it shows, and of every PR
  // where it was read of some only (a PR's own Get feedback), unless a read is on its way.
  function setTab(sp, tab) {
    sp.tab = tab;
    if (tab === TAB_FEEDBACK && github() && !sp.feedbackBusy && (!sp.feedback || (readSome(sp) && !sp.readingPR.size))) loadFeedback(sp);
    render();
  }

  // showItem brings a comment into the Feedback tab's view: its chip, its PR, its row open.
  function showItem(sp, it) {
    sp.tab = TAB_FEEDBACK;
    sp.fbFilter = U.fbKind(it);
    if (sp.fbPR && sp.fbPR !== prOfItem(sp, it.id)) sp.fbPR = '';
    sp.openItem = it.id;
  }

  // toAgent is a thread's Space: it lands in Comments as a draft on its lines, to go out with the
  // next round (the header sends it), or, a draft already, it is left out again. What has no line
  // in the workspace (a review's summary, a conversation comment, a thread on a file the workspace
  // lacks) goes as Send to agent always did, once confirmed (sendOne).
  async function toAgent(sp, it) {
    const ref = U.refOf(prOfItem(sp, it.id)), d = U.draftOf(it, ref), was = draftFor(sp, it, ref);
    if (!was && (!d || !CB.reviews || typeof CB.reviews.add !== 'function')) { sendOne(sp, it); return; }
    try {
      if (was) { await CB.reviews.remove(rootOf(sp), was.id); toast('Left out of the next round', 3000); }
      else { await CB.reviews.add(rootOf(sp), d); toast('Added to the next round as a draft', 3000); }
    } catch (err) {
      CB.notify.fail({ text: `Cannot ${was ? 'leave it out' : 'add it as a draft'}: ${err && err.message ? err.message : err}` });
    }
    if (shown() && sp.path === wsPath()) render();
  }
  // sendOne is Send to agent of one thread: a round of its own, once confirmed.
  function sendOne(sp, it) { sp.picked = new Set([it.id]); confirmSend(sp); }

  // headItems are the pane's own actions in its slot head's ⋯.
  function headItems(sp) {
    const tool = U.toolOf(sp.info), gh = github(), ann = U.announcementButton(tool, U.announceText(sp.info));
    const plan = sp.feedback ? U.sendPlan(sp.feedback.prs, new Set(), sentOf(sp), overrides(sp)) : null;
    const why = !tool.ticket ? "Send to agent goes to a ticket's Claude session: this workspace is no ticket's" : !plan ? 'Read the feedback first (the Feedback tab)' : !plan.n ? 'No unresolved comments of others to send' : '';
    const drafts = gh && tool.ticket ? U.readyBatch(shipRows(sp)) : [];
    return [menuItem('Refresh', () => refresh(sp), { title: gh ? 'Read these pull requests from GitHub again, and their feedback where it was read' : 'List the pull requests again' }),
      menuItem(ann.label, () => copyAnnounce(sp), { title: ann.title, disabled: ann.disabled }),
      menuItem(tool.n === 1 ? 'Open on GitHub' : `Open all ${tool.n} on GitHub`, () => { for (const url of tool.prs) window.open(url, '_blank', 'noopener,noreferrer'); }),
      ...(drafts.length ? [menuItem(`Mark ${drafts.length === 1 ? 'the draft' : `${drafts.length} drafts`} ready for review`, () => readyAll(sp), { title: U.readyBatchText(drafts) })]
        : gh && tool.ticket ? [menuItem('Mark the drafts ready for review', () => {}, { off: 'No drafts to mark ready' })] : []),
      ...(gh ? [menuItem('Show resolved threads in the editors', () => { showAll = !showAll; store.set('prs.resolved', showAll); syncMarkers(); }, { check: showAll, title: 'Also mark the resolved threads on their lines' }),
        menuItem('Send all open to agent…', () => { sp.picked.clear(); confirmSend(sp); }, { title: why || 'Hand every unresolved comment of others to the ticket\'s Claude session as a review round (asks first)', disabled: !!why })] : [])];
  }

  // rowItems are a row's ⋯ and its right click: the same items.
  function rowItems(sp, el) {
    const url = el.dataset.url || '';
    if (el.matches('.pp-pr, .pp-prx')) {
      const pr = rowOf(sp, url), gh = github();
      return [menuItem('Open on GitHub', () => window.open(url, '_blank', 'noopener,noreferrer')), menuItem('Copy link', () => copy(url, `the link of ${U.refOf(url)}`)),
        ...(gh ? [menuItem('Checks on GitHub', () => window.open(url + '/checks', '_blank', 'noopener,noreferrer')),
          menuItem('All its feedback', () => { sp.fbPR = url; sp.fbFilter = ''; sp.tab = TAB_FEEDBACK; loadFeedback(sp, [url]); render(); }, { title: 'What its reviewers said on GitHub, read again: open, resolved and reviews, this PR alone' }),
          menuItem('Mark ready for review', () => confirmReady(sp, url), { off: U.readyOf(url, pr) ? '' : notReady(pr) }),
          ...(CB.askSpace && typeof CB.askSpace.openPR === 'function' ? [menuItem('Open PR workspace', () => CB.askSpace.openPR(url))] : [])] : [])];
    }
    if (el.matches('.pp-fb-row')) {
      const it = itemOf(sp, el.dataset.id);
      if (!it) return [];
      const acts = U.threadActs(it, { github: github(), busy: sp.threadBusy.has(it.id) });
      const ref = U.refOf(prOfItem(sp, it.id)), drafted = !!draftFor(sp, it, ref);
      // the rows stand on a resolved thread too, off with why (w127d)
      const shut = U.isOpen(it) ? '' : 'This thread is resolved', inFile = it.kind === U.THREAD && !it.missing && !!it.rel;
      const fileWhy = it.missing ? 'Its file is not in this workspace' : 'It is on no line of code';
      return [menuItem(drafted ? 'Leave out' : 'Include in round', () => toAgent(sp, it), { off: shut || (drafted || U.draftOf(it, ref) ? '' : fileWhy) }),
        menuItem('Send to agent…', () => startNote(sp, it.id), { title: 'Hand it to the ticket\'s agent now, with a note of yours if you like', off: shut }),
        ...acts.map(a => menuItem(a.label, () => (a.c === U.THREAD_REPLY ? startReply(sp, it.id) : threadWrite(sp, it, a.c)), { title: a.title })),
        menuItem('Show in editor', () => goTo(sp, it), { off: inFile ? '' : fileWhy }),
        ...(it.url ? [menuItem('Open on GitHub', () => window.open(it.url, '_blank', 'noopener,noreferrer'))] : [])];
    }
    if (el.matches('.pp-ck-row')) return [menuItem('All checks on GitHub', () => window.open(url + '/checks', '_blank', 'noopener,noreferrer'))];
    return [];
  }

  // replyHTML is the composer of a reply being written to a thread: its text as typed so far, why the
  // last send failed, Cancel and Reply.
  function replyHTML(sp, it) {
    const st = sp.replying.get(it.id);
    if (!st) return '';
    const busy = sp.threadBusy.has(it.id);
    return `<div class="pp-reply" data-id="${esc(it.id)}"><textarea rows="3" aria-label="Reply on GitHub" spellcheck="true" placeholder="Reply on GitHub (Markdown; ⌘/Ctrl+Enter sends)"${busy ? ' disabled' : ''}>${esc(st.text)}</textarea>` +
      (st.err ? `<div class="pp-err">${esc(st.err)}</div>` : '') +
      `<div class="pp-reply-btns"><span class="pa-q">${P.kbd('⌘↵')} sends · ${P.kbd('Esc')}</span><span class="pa-sp"></span><button class="tbtn" data-pp="replycancel" data-id="${esc(it.id)}"${busy ? ' disabled' : ''}>Cancel</button>` +
      `<button class="tbtn primary" data-pp="replysend" data-id="${esc(it.id)}"${busy || !st.text.trim() ? ' disabled' : ''}>${busy ? SPIN + 'Replying…' : 'Reply'}</button></div></div>`;
  }

  // itemCard is a comment's card, review.js's (CB.reviews.card): whether it is unresolved, outdated or
  // resolved, its lines, who wrote it and when, Open on GitHub and a thread's Reply and Resolve or
  // Unresolve (cardAct), its Markdown rendered safely, then its replies under it alike.
  function itemCard(it, sp) {
    const RV = CB.reviews, chip = U.chipsOf(it)[0];
    const lines = it.kind !== U.THREAD ? U.placeOf(it) : +it.line > 0 ? R.lineLabel(+it.startLine || +it.line, +it.line) : 'File';
    const where = lines + (it.side === 'old' ? ' · base' : '') + (it.outdated ? ' · outdated' : '');
    const who = (p, at) => [{ text: p.author + (p.bot ? ' (bot)' : '') + (p.mine ? ' (you)' : '') }, { text: P.when(at), title: P.whenTip(at) }];
    const el = RV.card({
      cls: 'cb-cm-gh' + (it.resolved ? ' cb-cm-resolved' : it.outdated ? ' cb-cm-outdated' : ''), id: it.id, chip: chip ? chip.text : '', where,
      notes: who(it, it.at), body: it.body,
      acts: [...(it.url ? [{ href: it.url, label: 'Open on GitHub', title: 'Open it on GitHub' }] : []), ...U.threadActs(it, { github: github(), busy: !!sp && sp.threadBusy.has(it.id) })],
    });
    for (const r of list(it.replies)) {
      el.appendChild(RV.card({ cls: 'cb-cm-gh cb-cm-reply', where: r.author + (r.bot ? ' (bot)' : '') + (r.mine ? ' (you)' : ''), notes: [who(r, r.at)[1]],
        acts: r.url ? [{ href: r.url, label: 'Open', title: 'Open the reply on GitHub' }] : [], body: r.body }));
    }
    return el;
  }

  // ---- going to a comment

  // setCur makes a comment the one gone to last: its row selected and in view, the count saying so.
  function setCur(sp, id) {
    sp.cur = id;
    if (!shown() || sp.path !== wsPath()) return;
    for (const el of pane.querySelectorAll('.pp-fb-row.sel')) el.classList.remove('sel');
    const row = pane.querySelector(`.pp-fb-row[data-id="${CSS.escape(id)}"]`);
    if (row) { row.classList.add('sel'); reveal(row, pane.querySelector('.tp-body')); }
  }

  // goTo goes to a comment: a thread on a file of the workspace opens there, out from under the board
  // and a maximized panel, on the line its marker shows on now (else its line, as prsutil.lineOf has
  // it), with its card; a review, a comment or a thread on a file the workspace lacks shows whole in
  // the list. Opened from the pane's own row (card false) the editor shows the line alone: the row
  // shows the thread and its actions, which a card would cover (Z6-03).
  async function goTo(sp, it, { card: withCard = true } = {}) {
    setCur(sp, it.id);
    if (it.kind !== U.THREAD || it.missing || !it.rel) {
      showItem(sp, it);
      if (!shown() && CB.rp) CB.rp.show('prs', 'api');
      render();
      setCur(sp, it.id);
      if (it.missing) toast(`${it.rel || it.path} is not in this workspace: its comment shows in the PRs tab`, 4000);
      return;
    }
    const path = rootOf(sp) + '/' + it.rel, expected = U.lineOf(it, runsOf(path));
    try {
      await CB.pane.reveal(() => CB.groups.open(path, { kind: 'file', line: expected, center: true, focus: false, push: true }));
    } catch { return; }
    const ed = sp.path === wsPath() && CB.groups.editorFor(path);
    if (!ed) return;
    let line = CB.decor.commentLine(ed, U.LAYER, it.id);
    if (line < 0) line = expected;
    else if (line !== expected) { ed.setPosition({ lineNumber: line + 1, column: 1 }); CB.editor.revealLines(ed, line); }
    if (!withCard) { closeCard(); return; }
    const there = itemsAt(ed, line);
    requestAnimationFrame(() => showCard(ed, line, there.some(x => x.id === it.id) ? [it, ...there.filter(x => x.id !== it.id)] : [it], { pinned: true }));
  }

  // step goes to the next (dir 1) or previous (dir -1) unresolved comment of others in the
  // workspace's feedback (prsutil.walkList's order: by PR, file and line), round from the last to
  // the first.
  function step(dir) {
    const sp = here(), walk = walkOf(sp);
    const s = U.walkStep(walk, sp && sp.cur, dir);
    if (!s) { toast(sp && sp.feedback ? 'No unresolved comments of others' : 'Get PR feedback first', 2000); return; }
    if (s.wrapped) toast(dir > 0 ? 'Back at the first comment' : 'Back at the last comment', 1500);
    goTo(sp, walk[s.at].item);
  }

  // ---- the cards over the editors

  // itemsAt are the threads whose markers an editor shows on a line now.
  function itemsAt(ed, line) {
    const sp = here();
    if (!sp || !sp.feedback || !CB.decor || typeof CB.decor.commentsAt !== 'function') return [];
    const ids = new Set(CB.decor.commentsAt(ed, U.LAYER, line));
    return itemsOf(sp.feedback).filter(it => ids.has(it.id));
  }

  // showCard floats the cards of threads over an editor at their line (review.js's floating box):
  // pinned from a click, the list or a step, it stays until a click elsewhere or Esc; from a hover,
  // it goes once the mouse has left both the marker and the card for CARD_GRACE, and a click on it
  // pins it.
  function showCard(ed, line, items, { pinned = false } = {}) {
    if (!items.length || !CB.reviews || typeof CB.reviews.float !== 'function') return;
    const box = document.createElement('div');
    box.className = 'cb-gh-float';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Review comments on GitHub');
    for (const it of items) box.appendChild(itemCard(it, here()));
    box.addEventListener('click', e => { const b = e.target.closest('.cb-cm-act[data-c]'); if (b) cardAct(here(), b); });
    const placed = CB.reviews.float(ed, { side: 'new', start: line + 1, end: line + 1 }, box, { escape: true, onClose: () => { if (card && card.box === box) { clearTimeout(card.timer); card = null; } } });
    if (!placed) { if (pinned) toast('Save or cancel the comment being written first', 2500); return; }
    card = { box, ed, line, pinned, timer: 0 };
    box.addEventListener('mouseenter', () => { if (card && card.box === box) clearTimeout(card.timer); });
    box.addEventListener('mouseleave', () => { if (card && card.box === box && !card.pinned) leaveSoon(); });
    box.addEventListener('mousedown', () => { if (card && card.box === box) card.pinned = true; });
  }

  // leaveSoon closes a card shown on a hover once the mouse stays off it for CARD_GRACE.
  function leaveSoon() {
    const c = card;
    clearTimeout(c.timer);
    c.timer = setTimeout(() => { if (card === c && !c.pinned && !c.box.matches(':hover')) CB.reviews.closeFloat(c.box); }, CARD_GRACE);
  }

  const closeCard = () => { if (card && CB.reviews) CB.reviews.closeFloat(card.box); };

  // A click on a marker of GitHub's shows its threads' cards, pinned (one of the review's own there
  // opens its review tab instead); a hover shows them until the mouse leaves, unless another box
  // floats there.
  CB.on('comment-marker', d => {
    if (!d || !list(d.layers).includes(U.LAYER) || d.layers.includes('review')) return;
    const items = itemsAt(d.editor, d.line);
    if (!items.length) return;
    setCur(here(), items[0].id);
    showCard(d.editor, d.line, items, { pinned: true });
  });
  CB.on('comment-marker-hover', d => {
    if (!d || !list(d.layers).includes(U.LAYER)) return;
    if (!d.on) { if (card && !card.pinned && card.ed === d.editor) leaveSoon(); return; }
    if (card && card.ed === d.editor && card.line === d.line) { clearTimeout(card.timer); return; }
    const other = CB.reviews && CB.reviews.floated();
    if ((card && card.pinned) || (other && (!card || other !== card.box))) return;
    showCard(d.editor, d.line, itemsAt(d.editor, d.line));
  });

  // ---- Send to agent

  // confirmSend asks before Send to agent sends the workspace's feedback: how many comments go, on
  // which PRs and to which session (the ticket's, read again first), and those that went before;
  // then it sends them and says how it went, with Send Now for a round queued, Copy Prompt for one to
  // paste and Show terminal once it went, as Submit Review… does.
  async function confirmSend(sp) {
    const info = await loadInfo(sp, true), tool = U.toolOf(info), fb = sp.feedback;
    const why = sp.infoErr ? `Cannot ask Workbench which session takes them: ${sp.infoErr}` : !tool.ticket ? "Send to agent goes to a ticket's Claude session: this workspace is no ticket's"
      : !fb ? 'Get PR feedback first' : !CB.reviews ? 'Sending needs the review routes, which are off here' : '';
    if (why) { toast(why, 4000); return; }
    const plan = U.sendPlan(fb.prs, sp.picked, sentOf(sp), overrides(sp));
    if (!plan.n) { toast('No unresolved comments of others to send', 3000); return; }
    const words = U.sendText(plan, { key: tool.key, session: tool.session });
    document.querySelector('.modal.pp-send')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal pp-send';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'ppSendHead');
    m.innerHTML = `<div class="form"><h2 id="ppSendHead">Send PR feedback to the agent</h2><div class="rs-plan">
      <div><b>${esc(words.what)}</b> go${plan.n === 1 ? 'es' : ''} to <b>${esc(words.to)}</b>, as a review round${plan.ticked ? ' of the comments ticked' : ''}.</div>
      <ul>${plan.prs.map(p => `<li><span>${esc(p.ref)}</span><span>${esc(`${p.n} comment${p.n === 1 ? '' : 's'}`)}</span></li>`).join('')}</ul>
      ${words.note ? `<div>${esc(words.note)}</div>` : ''}
      ${words.more ? `<div>${esc(words.more)}</div>` : ''}
      ${words.again ? `<div class="warn">${esc(words.again)}</div>` : ''}
      <div>The agent addresses each in code, answers it in the hand-off and sets the ticket awaiting review again. Nothing is written to GitHub, no reply, resolve or PR edit: you answer the reviewers there, or with Reply and Resolve here.</div></div>
      <div class="rs-out"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn alt hidden"></button><button class="btn primary ok">Send</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [out, ok, alt, cancel] = ['.rs-out', '.ok', '.alt', '.cancel'].map(s => $(s, m));
    let busy = false;
    const close = () => {
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
    const offer = (label, fn) => { alt.textContent = label; alt.onclick = fn; alt.classList.remove('hidden'); };
    const say = (text, tone) => { out.className = 'rs-out' + (tone ? ' ' + tone : ''); out.textContent = text; };
    const showTerminal = session => { if (session && CB.term && typeof CB.term.show === 'function') offer('Show terminal', () => { close(); CB.term.show(session); }); };

    async function send() {
      busy = true;
      ok.disabled = alt.disabled = true;
      out.className = 'rs-out';
      out.innerHTML = SPIN + 'Sending…';
      const r = await CB.reviews.sendPRFeedback(sp.path, plan.ids, plan.prs.map(p => p.url));
      busy = false;
      ok.disabled = alt.disabled = false;
      const o = U.sendOutcome(r.json, r.status, { key: tool.key, error: r.error });
      say(o.text, o.warn ? 'warn' : o.ok ? 'ok' : 'bad');
      alt.classList.add('hidden');
      if (!o.ok) {
        if (o.copy) offer('Copy prompt', () => copyPrompt(o.prompt));
        ok.textContent = o.retry ? 'Try again' : 'Send';
        return;
      }
      sp.picked.clear();
      if (shown()) render();
      ok.textContent = 'Close';
      ok.onclick = close;
      if (o.sendNow) offer('Send now', () => sendNow(r.json && r.json.round));
      else if (o.answer) offer('Copy answer', () => copyAnswer(o.answer));
      else if (o.copy) offer('Copy prompt', () => copyPrompt(o.prompt));
      else showTerminal(o.session);
      ok.focus();
    }

    // sendNow is Send Now for the round queued here: the oldest queued round goes at once; a session
    // waiting for an answer is offered the answer that hands it the rounds queued.
    async function sendNow(round) {
      alt.disabled = true;
      out.className = 'rs-out';
      out.innerHTML = SPIN + 'Sending…';
      const st = CB.reviews.state(sp.path), r = await CB.reviews.sendNow(sp.path, { round });
      alt.disabled = false;
      const o = R.sendNowOutcome(r.json, r.status, { key: tool.key, error: r.error, queued: st ? R.queuedRounds(st) : [] });
      say(o.text, o.ok ? 'ok' : 'bad');
      if (o.queued) { if (o.answer) offer('Copy answer', () => copyAnswer(o.answer)); return; }
      alt.classList.add('hidden');
      if (o.ok) showTerminal(o.session);
    }

    const dismiss = () => { if (!busy) close(); };
    back.onclick = dismiss;
    cancel.onclick = dismiss;
    ok.onclick = send;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } });
    ok.focus();
  }

  // copy puts text on the clipboard as the editor's menus do (CB.actions.copyText), its toast naming
  // what was copied.
  const copy = (text, what) => (CB.actions && typeof CB.actions.copyText === 'function' ? CB.actions.copyText(text, what)
    : navigator.clipboard.writeText(text).then(() => toast('Copied ' + what), () => toast(text, 8000)));

  // copyPrompt puts a round's prompt on the clipboard, to paste into the session.
  const copyPrompt = text => copy(text, 'the prompt: paste it into the session');

  // copyAnswer puts the answer that hands rounds to a session waiting for one on the clipboard, to
  // paste as its answer.
  const copyAnswer = text => copy(text, 'the answer: paste it as your answer to the question');

  // copyAnnounce copies the PR announcement: the ticket's PRs as its ledger records them, in merge
  // order (prsutil.announceText), on the clipboard, its toast the profile's (prsutil.announcementToast).
  function copyAnnounce(sp) {
    const text = U.announceText(sp.info), n = U.announcePRs(sp.info).length;
    if (text) copy(text, U.announcementToast(n, sp.info.key));
  }

  // ---- Ready for review

  // confirmReady is Ready for review of one draft: a hold (CB.notify.hold), as GitHub notifies its
  // reviewers, so it goes from Workbench at 0 and its Undo leaves it a draft; no dialog first.
  function confirmReady(sp, url) {
    if (!sp.readying.has(url)) markReady(sp, url, { hold: true });
  }

  // heldReady sends Ready for review as a hold and answers as request does, or null when undone.
  async function heldReady(sp, url, body) {
    const name = U.nameOf(url), key = (sp.info && sp.info.key) || '';
    const o = await CB.notify.hold({ key, place: { view: 'prs', ref: U.refOf(url) }, text: `Marking ${name} ready for review`, failed: 'Not marked ready', done: `Marked ${name} ready for review`, undone: 'it stays a draft',
      commit: { method: 'POST', url: '/api/prs/ready', body } });
    if (o.state === 'undone') return null;
    const a = o.answer || {}, json = a.body && typeof a.body === 'object' ? a.body : null;
    return { ok: o.state === 'done', status: a.status || 0, json, text: typeof a.body === 'string' ? a.body : '' };
  }

  // markReady marks a draft ready for review (POST /api/prs/ready, as the agent's card does, refusing
  // a PR the workspace does not list, one GitHub has as no open draft and one being marked), its button
  // busy meanwhile. Done, its entry says Open at once and the toast says so, and it is read again here,
  // on the board and on Today (cb:github-changed), as it is where the request got no answer, which may
  // have marked it all the same, its entry saying so; failed, the entry says why, in gh's words where
  // gh failed, the button back, and it is read again, as the server may know it better.
  async function markReady(sp, url, { hold = false } = {}) {
    if (sp.readying.has(url)) return;
    const { owner, repo, number } = dashutil.prRef(url);
    sp.readying.add(url);
    sp.readyErr.delete(url);
    if (shown() && sp.path === wsPath()) render();
    const body = { ws: sp.path, repo: `${owner}/${repo}`, number };
    const r = hold ? await heldReady(sp, url, body) : await request('prs/ready', body);
    sp.readying.delete(url);
    if (!r) { if (shown() && sp.path === wsPath()) render(); return; }
    const o = U.readyOutcome(r.json, r.status, { url, error: said(r) }), d = sp.details.get(url);
    if (o.ok) {
      if (d && d.row) sp.details.set(url, { ...d, row: { ...d.row, draft: false } });
      toast(o.text, 4000);
    } else sp.readyErr.set(url, o);
    if (o.ok || o.unknown) CB.emit('github-changed', { url, repo: `${owner}/${repo}` });
    else {
      if (d) sp.details.set(url, { ...d, at: 0 });
      if (shown() && sp.path === wsPath()) loadDetails(sp);
    }
    if (shown() && sp.path === wsPath()) render();
  }

  // ---- answering a thread

  // prOfItem is the address of the PR whose feedback holds an item.
  const prOfItem = (sp, id) => (list(sp.feedback && sp.feedback.prs).find(p => list(p.items).some(x => x.id === id)) || {}).url || '';

  // startReply opens the composer of a reply to a thread under its row in the tab (shown first), its
  // textarea focused; a composer open already keeps what was typed in it.
  function startReply(sp, id) {
    if (!sp.replying.has(id)) sp.replying.set(id, { text: '', err: '' });
    const it = itemOf(sp, id);
    if (it) showItem(sp, it);
    setCur(sp, id);
    if (!shown() && CB.rp) CB.rp.show('prs', 'api');
    render();
    const ta = pane.querySelector(`.pp-reply[data-id="${CSS.escape(id)}"] textarea`);
    if (ta) { ta.focus(); reveal(ta, pane.querySelector('.tp-body')); }
  }

  // cardAct runs a card's Reply (the composer in the tab: startReply), Resolve or Unresolve, a card
  // floating over an editor closing for the composer.
  function cardAct(sp, b) {
    const card = b.closest('.cb-cm[data-id]'), it = sp && card ? itemOf(sp, card.dataset.id) : null;
    if (!it) return;
    if (b.dataset.c === U.THREAD_REPLY) { if (!pane.contains(b)) closeCard(); startReply(sp, it.id); return; }
    threadWrite(sp, it, b.dataset.c);
  }

  // threadWrite replies to a thread with text (act reply), or resolves or unresolves it, on GitHub
  // (POST /api/github/pr/thread/reply or /resolve), its row busy meanwhile. Done, a toast says so,
  // the composer goes, and that PR's feedback is read again here and its details on the board and
  // Today (cb:github-changed), as they are where the request got no answer and may have gone; a reply
  // refused says why in its composer, a resolve in a toast.
  // A reply is a hold (CB.notify): it posts once the hold goes, its Undo keeping it here unsent, its
  // words still in the box (posting to GitHub is one click, and a slip is undone); the hold's own
  // pill says it went, or that it did not. It answers how it went (threadOutcome's), null when
  // undone or not begun.
  const threadSaid = (sp, id) => CB.emit('pr-thread', { workspace: sp.path, id });
  async function threadWrite(sp, it, act, text = '') {
    const url = prOfItem(sp, it.id);
    if (!url || sp.threadBusy.has(it.id)) return null;
    sp.threadBusy.add(it.id);
    const st = sp.replying.get(it.id);
    if (st) st.err = '';
    if (shown() && sp.path === wsPath()) render();
    threadSaid(sp, it.id);
    const held = act === U.THREAD_REPLY;
    let r;
    if (held) {
      const ref = U.refOf(url);
      const h = await CB.notify.hold({ key: (sp.info && sp.info.key) || '', place: { view: 'prs', ref }, text: `Posting your reply on ${ref}`, done: `Posted your reply on ${ref}`, undone: 'it is still in the box',
        commit: { method: 'POST', url: '/api/' + U.threadRoute(act), body: U.threadBody(sp.path, url, it, act, text) } });
      if (h.state === 'undone' || !h.answer) {
        sp.threadBusy.delete(it.id);
        if (shown() && sp.path === wsPath()) render();
        threadSaid(sp, it.id);
        return null;
      }
      r = { ok: h.state === 'done', status: h.answer.status, json: h.answer.body, text: '' };
    } else r = await request(U.threadRoute(act), U.threadBody(sp.path, url, it, act, text));
    sp.threadBusy.delete(it.id);
    threadSaid(sp, it.id);
    const o = U.threadOutcome(r.json, r.status, { act, url, error: said(r) });
    if (o.ok && held) sp.replying.delete(it.id);
    if (!o.ok && held && sp.replying.has(it.id)) sp.replying.get(it.id).err = o.text;
    else if (o.ok && !held) toast(o.text);
    else if (!o.ok && !held) CB.notify.fail({ text: o.text });
    if (o.ok || o.unknown) {
      const { owner, repo } = dashutil.prRef(url);
      CB.emit('github-changed', { url, repo: `${owner}/${repo}` });
      loadFeedback(sp, [url]);
    }
    if (shown() && sp.path === wsPath()) render();
    return o;
  }

  // ---- wiring

  pane.addEventListener('click', e => {
    const sp = here();
    if (!sp) return;
    if (e.target.closest('.pa-down [data-pa="retry"], .pa-still [data-pa="retry"]')) { sp.feedbackErr = ''; refresh(sp); return; }
    const bots = e.target.closest('summary') && e.target.closest('.pa-fold[data-fold^="bots:"]');
    if (bots) sp.botsOpen[bots.dataset.fold.slice(5)] = !bots.open;
    const b = e.target.closest('[data-pp]');
    if (b && b.tagName === 'BUTTON' && !b.disabled) {
      ({
        refresh: () => refresh(sp),
        find: () => { findPRs(sp, true); render(); },
        feedback: () => loadFeedback(sp),
        prfeedback: () => { sp.feedbackErr = ''; loadFeedback(sp, [b.dataset.url]); },
        fbclear: () => { sp.fbPR = ''; render(); },
        readall: () => loadFeedback(sp),
        toagent: () => { const it = itemOf(sp, b.dataset.id); if (it) toAgent(sp, it); },
        sendone: () => { const it = itemOf(sp, b.dataset.id); if (it) sendOne(sp, it); },
        note: () => startNote(sp, b.dataset.id),
        prev: () => step(-1),
        next: () => step(1),
        send: () => confirmSend(sp),
        sendall: () => { sp.picked = new Set(sp.fbPR && sp.feedback ? U.sendPlan(list(sp.feedback.prs).filter(p => p.url === sp.fbPR), new Set(), sentOf(sp), overrides(sp)).ids : []); confirmSend(sp); },
        announce: () => copyAnnounce(sp),
        ready: () => confirmReady(sp, b.dataset.url),
        space: () => CB.askSpace.openPR(b.dataset.url),
        thread: () => { const it = itemOf(sp, b.dataset.id); if (!it) return; if (b.dataset.act === U.THREAD_REPLY) startReply(sp, it.id); else threadWrite(sp, it, b.dataset.act); },
        replysend: () => { const it = itemOf(sp, b.dataset.id), st = sp.replying.get(b.dataset.id); if (it && st && st.text.trim()) threadWrite(sp, it, U.THREAD_REPLY, st.text); },
        replycancel: () => { sp.replying.delete(b.dataset.id); render(); },
      }[b.dataset.pp] || (() => {}))();
      return;
    }
    const act = e.target.closest('.cb-cm-act[data-c]');
    if (act && !act.disabled) { cardAct(sp, act); return; }
    const tab = e.target.closest('[data-pp-tab]');
    if (tab && !tab.disabled) setTab(sp, tab.dataset.ppTab);
  });
  pane.addEventListener('change', e => {
    const sel = e.target.closest && e.target.closest('select[data-pp-tri]'), sp = here(), it = sel && sp ? itemOf(sp, sel.dataset.ppTri) : null;
    if (!it || !U.TRIAGE[sel.value]) return;
    store.set(triageKey(it.url), sel.value);
    CB.emit('primary', { id: 'reply-pr' });
    render();
  });
  // a reply being written keeps what is typed, its Reply on while there is text
  pane.addEventListener('input', e => {
    const box = e.target.closest('.pp-reply'), sp = here();
    if (!box || !sp || !sp.replying.has(box.dataset.id)) return;
    sp.replying.get(box.dataset.id).text = e.target.value;
    const send = box.querySelector('[data-pp="replysend"]');
    if (send && !sp.threadBusy.has(box.dataset.id)) send.disabled = !e.target.value.trim();
  });
  // in a reply's composer, ⌘/Ctrl+Enter sends it and Esc leaves it (its text kept until Cancel)
  pane.addEventListener('keydown', e => {
    const box = e.target.closest && e.target.closest('.pp-reply');
    if (!box) return;
    if (U.sendKey(e)) { e.preventDefault(); box.querySelector('[data-pp="replysend"]').click(); }
    else if (e.key === 'Escape') { e.stopPropagation(); e.target.blur(); }
  });
  // The keys of a comment's open row: R replies, X resolves or unresolves, O shows it in the editor,
  // Space, on the row itself, includes it in the next round or leaves it out again (as on a draft in
  // Comments) and S sends it to the agent as a round of its own. Before the shared row's keys,
  // which would fold the row on Space.
  pane.addEventListener('keydown', e => {
    const sp = here(), row = e.target.closest && e.target.closest('.pp-fb-row[data-open]');
    if (!sp || !row || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target.closest('input, textarea, select')) return;
    const it = itemOf(sp, row.dataset.id), acts = it ? U.threadActs(it, { github: github(), busy: sp.threadBusy.has(it.id) }) : [];
    const settle = acts.find(a => a.c !== U.THREAD_REPLY);
    const run = !it ? null : {
      r: acts.some(a => a.c === U.THREAD_REPLY) ? () => startReply(sp, it.id) : null,
      x: settle ? () => threadWrite(sp, it, settle.c) : null,
      o: it.kind === U.THREAD && !it.missing && it.rel ? () => goTo(sp, it, { card: false }) : null,
      ' ': e.target.matches('[data-pa="row"]') && U.isOpen(it) && (U.draftOf(it, U.refOf(prOfItem(sp, it.id))) || draftFor(sp, it, U.refOf(prOfItem(sp, it.id)))) ? () => toAgent(sp, it) : null,
      s: U.isOpen(it) ? () => startNote(sp, it.id) : null,
    }[e.key.toLowerCase()];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  });
  // The shared row (Rule 0.7): a click or Enter opens a row in place, Esc closes it, J and K move,
  // [ and ] step the tabs, a right click is the row's ⋯. Wide, a PR's row picks the PR shown beside.
  const tabIds = () => [...pane.querySelectorAll('[data-pp-tab]:not(:disabled)')].map(t => t.dataset.ppTab);
  const paneRows = CB.pane.rows(pane, {
    row: '.pp .pa-row',
    group: '.pa-list, .pa-ctx, .pa-detail',
    skip: () => !pane.querySelector('.pp'),
    open: el => {
      const sp = here();
      if (!sp) return;
      if (el.matches('.pp-pr')) sp.openPR = el.dataset.url;
      else if (el.matches('.pp-fb-row')) {
        // a thread on a file of the workspace goes to its line as its row opens (D44: the editor is its detail)
        const it = itemOf(sp, el.dataset.id), opening = sp.openItem !== el.dataset.id;
        sp.openItem = opening ? el.dataset.id : '';
        sp.cur = el.dataset.id;
        if (opening && it && it.kind === U.THREAD && !it.missing && it.rel) goTo(sp, it, { card: false });
      }
      else if (el.matches('.pp-ck-row')) sp.openCheck = sp.openCheck === el.dataset.id ? '' : el.dataset.id;
      render();
      const again = pane.querySelector(`.pa-row[data-id="${CSS.escape(el.dataset.id)}"] > [data-pa="row"]`) || pane.querySelector('.pp-drill');
      if (again) again.focus({ preventScroll: true });
    },
    // short and wide: J and K in the list make the picked PR's columns follow
    select: el => {
      const sp = here();
      if (!sp || !isWide() || !el.matches('.pa-list .pp-pr') || sp.openPR === el.dataset.url) return;
      sp.openPR = el.dataset.url;
      render();
      const again = pane.querySelector(`.pa-row[data-id="${CSS.escape(el.dataset.id)}"] > [data-pa="row"]`);
      if (again) again.focus({ preventScroll: true });
    },
    close: () => {
      const sp = here(), tab = (pane.querySelector('.pp') || { dataset: {} }).dataset.tab;
      if (!sp) return false;
      const drilled = tab === TAB_PRS && !isWide() && !!sp.openPR;
      const field = tab === TAB_CHECKS ? 'openCheck' : tab === TAB_FEEDBACK || isWide() || (drilled && sp.openItem) ? 'openItem' : 'openPR', was = sp[field];
      if (!was) {
        // short and wide: Esc in the picked PR's columns goes back to its row in the list
        const side = document.activeElement && document.activeElement.closest('.pa-detail, .pa-ctx'), row = side && pane.querySelector('.pa-list .pp-pr.sel > [data-pa="row"]');
        if (!row) return false;
        row.focus({ preventScroll: true });
        return true;
      }
      sp[field] = '';
      render();
      const row = pane.querySelector(`.pa-row[data-id="${CSS.escape(was)}"] > [data-pa="row"]`);
      if (row) row.focus({ preventScroll: true });
      return true;
    },
    menu: el => { const sp = here(); return sp ? rowItems(sp, el) : []; },
    tab: dir => { const sp = here(), ids = tabIds(); if (!sp || ids.length < 2) return false; setTab(sp, P.tabStep(ids, (pane.querySelector('.pp') || { dataset: {} }).dataset.tab, dir)); const on = pane.querySelector('[data-pp-tab][aria-selected="true"]'); if (on) on.focus({ preventScroll: true }); return true; },
  });
  CB.pane.bar(pane, { attr: 'data-pp-fc', filter: id => { const sp = here(); if (sp) { sp.fbFilter = id; render(); } } });
  pane.addEventListener('toggle', e => { const sp = here(); if (sp && e.target.matches && e.target.matches('.pa-fold[data-fold="gone"]')) sp.goneOpen = e.target.open; }, true);
  // the picked PR's facts and threads come beside the rows, and go, as the pane's tier changes
  CB.pane.scale(pane, () => { if (shown() && pane.querySelector('.pp')) render(); });
  CB.pane.tabsFit(pane);
  // within the short tier the columns come and go at SHORT_TABS + the low floor, which is no tier's edge
  let colsDrawn = isWide();
  const recol = () => { const now = isWide(); if (now === colsDrawn) return; colsDrawn = now; if (shown() && pane.querySelector('.pp')) render(); };
  // fitMergeActs keeps the Merge tab's five buttons inside the pane (w127i): where they do not all fit
  // on one line, the ones off give way (.fit; Merge N in order stays, off or on, and a busy one keeps
  // its box); what is left wraps inside the pane if it must. It measures again as the pane's width changes.
  function fitMergeActs() {
    const acts = pane.querySelector('.ps-head .ps-acts');
    fitMergeActs.w = pane.clientWidth;
    if (!acts) return;
    acts.classList.remove('fit');
    const tops = new Set([...acts.children].filter(b => b.getClientRects().length).map(b => Math.round(b.getBoundingClientRect().top)));
    acts.classList.toggle('fit', tops.size > 1);
  }
  // fitAnnounce gives the head's PR announcement button way before any of the head's words: a step at a
  // time, its label (its icon stays, its name its tooltip's), then the button itself (its item in the
  // slot head's ⋯ stays), each step fitting the head again (pane.js fitHead) until none of its words
  // had to give way. It measures again as the pane's width changes.
  function fitAnnounce() {
    const h = pane.querySelector('.pp > .tp-head'), b = h && h.querySelector(':scope > [data-pp="announce"]');
    if (!b || !h.getClientRects().length || !CB.pane.fitTabs) return;
    const k = h.querySelector('.pa-keyt');
    const gave = () => !!h.querySelector('[data-gone], [data-bare]') || (!!k && k.dataset.l != null && k.textContent !== k.dataset.l);
    for (const fold of ['', 'icon', 'gone']) {
      if (fold) b.dataset.fold = fold; else delete b.dataset.fold;
      CB.pane.fitTabs(pane);
      if (!gave()) return;
    }
  }
  const refit = () => { if (pane.clientWidth !== fitMergeActs.w) { fitMergeActs(); fitAnnounce(); } };
  if (document.fonts) document.fonts.addEventListener('loadingdone', fitAnnounce);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { recol(); refit(); }).observe(pane);
  addEventListener('resize', () => { recol(); refit(); });
  CB.pane.summary('prs', summaryLine);
  // The pushed PR's back line: back, and the PR before and after.
  pane.addEventListener('click', e => {
    const b = e.target.closest('[data-pp-drill]'), sp = here();
    if (!b || b.disabled || !sp) return;
    const urls = U.toolOf(sp.info).prs, at = urls.indexOf(sp.openPR), was = sp.openPR;
    if (b.dataset.ppDrill === 'back') sp.openPR = '';
    else sp.openPR = urls[Math.max(0, Math.min(urls.length - 1, at + (b.dataset.ppDrill === 'prev' ? -1 : 1)))] || was;
    render();
    const to = sp.openPR ? pane.querySelector(`[data-pp-drill="${b.dataset.ppDrill}"]`) || pane.querySelector('.pp-drill') : pane.querySelector(`.pa-row[data-id="${CSS.escape(was)}"] > [data-pa="row"]`);
    if (to) to.focus({ preventScroll: true });
  });
  // Refresh, the PR announcement and Send all open to agent… are in the slot head's ⋯, above the
  // layout's items: no pane refreshes on a key.
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('prs', (at, layout) => {
    const sp = here();
    if (!sp || !sp.info) return false;
    showMenu(at, [...headItems(sp), 'sep', ...layout]);
    return true;
  });

  // ---- shipping a ticket's PRs: the merge order, the commits not pushed, Ready for review for all, and
  // the Merge tab (the merge in order and clean up). All of it in the one pane, at every tier: maximizing
  // only grows it.

  const RUN_POLL = 3000;
  const triageKey = url => 'prs.triage.' + url;
  const runs = new Map();
  const loadRun = key => (key ? runs.get(key) || null : null);
  // A PR the run merged, seen here first (cb:pr-merged): the PR inbox is read again, and its "Merge …"
  // ask goes (C5). The rows of the PR read the run's word for it already.
  const saveRun = (key, run) => {
    const prev = runs.get(key) || null, was = U.runStatus(prev);
    runs.set(key, run);
    if (was && was !== 'failed' && U.runStatus(run) === 'failed') holdStop(key);
    for (const pr of U.newlyMerged(prev, run)) CB.emit('pr-merged', pr);
    CB.emit('primary', { id: 'merge-run' });
  };
  // A run this page sees stop asks as Blocked (its ask, merge:<KEY>), which the header shows over any
  // primary; until the asks are read with it, the header would offer Merge again, which fails as the
  // run just did. So the primary holds back (W117) until that ask is read, read at once here, or
  // STOP_HOLD passes without it (no ask to wait for).
  const STOP_HOLD = 15000;
  const stopped = new Map();
  function holdStop(key) {
    if (!CB.asks || !CB.asks.list) return;
    stopped.set(key, Date.now());
    if (CB.asks.load) CB.asks.load();
    setTimeout(() => CB.emit('primary', { id: 'merge-run' }), STOP_HOLD);
  }
  function stopHeld(key) {
    const at = stopped.get(key);
    if (!at) return false;
    if (Date.now() - at < STOP_HOLD && !CB.asks.list().some(a => a && a.id === 'merge:' + key)) return true;
    stopped.delete(key);
    return false;
  }
  const overrides = sp => Object.fromEntries(itemsOf(sp.feedback).filter(it => it.url).map(it => [it.url, store.get(triageKey(it.url), '')]).filter(([, v]) => v));
  // inboxRow is a PR's row of the user's inbox (GET /api/inbox's mine, which Today keeps and Home's
  // ladder reads), matched by its address; null where there is none.
  const inboxRow = url => { const ib = CB.today && CB.today.inbox ? CB.today.inbox() : null; return (ib && Array.isArray(ib.mine) ? ib.mine : []).find(r => r && r.url === url) || null; };
  // inboxAt is when that inbox was read from GitHub (its fetchedAt): details read after it outrank it
  const inboxAt = () => { const ib = CB.today && CB.today.inbox ? CB.today.inbox() : null; return (ib && ib.fetchedAt) || ''; };
  const reasonWords = () => (typeof todayutil !== 'undefined' && todayutil.reasonChips ? todayutil.reasonChips : null);
  const shipRows = sp => U.mergeOrder(U.toolOf(sp.info).prs).map(url => U.shipRow(url, rowOf(sp, url), github() ? { inbox: inboxRow(url), inboxAt: inboxAt(), words: reasonWords() } : {}));
  // rowOf is a PR's details as GitHub gave them; while GitHub is off, as the ledger records them.
  const rowOf = (sp, url) => {
    const read = (sp.details.get(url) || {}).row || null;
    return github() ? read : U.ledgerRow(ticketOf(U.toolOf(sp.info).key), url) || read;
  };
  const openDecisions = sp => (sp.feedback ? U.triaged(sp.feedback.prs, overrides(sp)).filter(it => it.triage === 'decision') : []);
  const ticketOf = key => { const d = CB.dash && CB.dash.data ? CB.dash.data() : null; return list(d && d.tickets).find(t => t && t.key === key) || null; };

  // loadAhead reads each repo's commits not pushed (GET /api/workspace/ahead): the server's last
  // answer at once, stale (stale=1), while it reads the repos again, then that read (settle).
  function loadAhead(sp, settle = false) {
    const key = U.toolOf(sp.info).key;
    if (!key || sp.aheadAsk) return;
    sp.aheadAsk = request('workspace/ahead?' + new URLSearchParams({ key, ...(settle ? {} : { stale: '1' }) })).then(r => {
      sp.aheadAsk = null;
      sp.ahead = r.ok && r.json ? list(r.json.repos) : [];
      CB.emit('primary', { id: 'push-fix' });
      if (shown() && sp.path === wsPath()) render();
      if (r.ok && r.json && r.json.stale) loadAhead(sp, true);
    });
  }
  const unpushed = sp => list(sp.ahead).filter(r => r.ahead > 0 && r.pr);

  // ciHTML is a Merge row's CI cell: the checks' glyph, then CI; with none, the words; a merged PR
  // has none (its chip says Merged).
  const ciHTML = (ci, merged) => (merged ? '' : ci.key === 'none' ? `<span class="ps-ci" data-ci="none" title="This pull request has no checks">No checks</span>`
    : `<span class="ps-ci" data-ci="${esc(ci.key)}" title="${esc(ci.text)}">${P.glyph(U.ciGlyph(ci.key), ci.text)}CI</span>`);
  const chipHTML = (label, tone) => `<span class="ps-chip" data-tone="${esc(tone)}">${esc(label)}</span>`;

  // runLineHTML is the run's line in its parts (MO-flows-9): its words, where it is ("2 of 3", "all 3",
  // in tabular figures, as a count), and what follows, each cross-fading on its own as the run goes on
  function runLineHTML(sub) {
    const m = /^(.*?)(\d+ of \d+|all \d+)(.*)$/s.exec(sub);
    return m ? `<span class="ps-sum">${esc(m[1])}</span><span class="ps-n">${esc(m[2])}</span><span class="ps-rest">${esc(m[3])}</span>` : esc(sub);
  }

  // mergeHTML is the Merge tab: the run's state in words, a row per PR in merge order, then what follows the last merge.
  function mergeHTML(sp) {
    const tool = U.toolOf(sp.info), rows = shipRows(sp), run = loadRun(tool.key), status = U.runStatus(run), t = ticketOf(tool.key), wts = list(t && t.repos).filter(r => r.worktreeExists).length;
    const startedAt = run && run.started ? P.when(run.started) : '', ms = U.mergeState(rows), done = ms.key === 'done';
    const sub = done ? (wts || (t && t.sandbox) ? 'Clean up is what remains' : 'Nothing is left to do here') : run ? `${U.runSummary(run)} · started ${startedAt}${status === 'running' ? '; Pause stops after the current PR' : ''}`
      : !github() ? 'GitHub is off here: merging needs it. The order and CI below come from the ledger'
        : ms.lead;
    const stopped = status === 'failed' ? `<div class="ps-note ps-bad"><b>Stopped:</b> ${esc(run.failed.reason)}. Try again merges from that PR on.</div>` : '';
    const acts = U.mergeActs(status, rows, { github: github() }).map(x => `<button class="btn" data-ps="${x.id}" title="${esc(x.tip)}"${x.disabled ? ' disabled' : ''}>${esc(x.label)}</button>`).join('');
    const order = run ? list(run.steps).map(x => x.url) : [];
    const jira = wbprofile.get().jira || {};
    const tail = U.tailSteps({ done, key: tool.key, status: jira.mergedStatus, moved: !!(t && jira.mergedStatus && t.status === jira.mergedStatus), worktrees: wts, sandbox: t && t.sandbox ? t.sandbox.id : '' });
    // a title every PR carries is said once over the rows, as in Pull requests; a row then says what
    // the run says of it, or what it waits on
    const shown = run ? order.map(url => rows.find(r => r.url === url) || U.shipRow(url, null)) : rows, shared = U.sharedTitle(shown.map(r => r.title));
    const sharedHead = shared ? `<div class="tp-h pa-h pp-shared ps-shared"><span class="wclip">${esc(shared)}</span></div>` : '';
    const table = `${sharedHead}<div class="ps-table">${shown.map(r => {
      const res = U.runRow(run, r.url), merging = res && res.state === 'merging', held = !res && github() ? U.waitsOn(r) : '';
      const mc = !github() && !r.merged ? { label: r.state.label || '–', tone: r.state.key } : U.mergeChip(r, { merged: !!res && res.state === 'merged' }), chip = chipHTML(mc.label, mc.tone);
      // the run's word for a PR where the chip does not say it already (Z6-23: never "merged … Merged")
      const step = res && res.text.toLowerCase() !== mc.label.toLowerCase() ? res.text : '';
      return `<div class="ps-row" data-url="${esc(r.url)}"${res ? ` data-res="${esc(res.state)}"` : ''}><b class="ps-ref">${esc(r.ref)}</b><span class="ps-title wclip"${held ? ` title="Waits: ${esc(held)}"` : ''}>${esc(step || (shared ? '' : r.title))}</span>` +
        `${ciHTML(r.ci, mc.tone === 'merged')}${chip}${merging ? '<span class="ps-live"></span>' : ''}</div>`;
    }).join('')}${tail.map(x => `<div class="ps-row ps-step" data-step="${x.id}" data-state="${x.state}"><b class="ps-ref">${esc(x.label)}</b><span class="ps-title wclip">${esc(x.text)}</span>` +
      `${x.act ? `<button class="btn" data-ps="${x.id}" title="${esc(x.off || 'Preview what clean up removes, then confirm')}"${x.off ? ' disabled' : ''}>${esc(x.act)}</button>` : x.state === 'done' ? chipHTML('Done', 'merged') : ''}</div>`).join('')}</div>`;
    const cards = `<div class="ps-cards"><div class="ps-card"><div class="ps-sec">Follow-ups</div>Declined findings can become tickets<div class="ps-row2">` +
        `<button class="btn" data-ps="ask-followups" title="Message the agent to file follow-up tickets from the declined findings">Ask for follow-ups</button></div></div></div>`;
    const rv = CB.reviews && CB.reviews.state ? CB.reviews.state(rootOf(sp)) : null;
    const c = t ? U.cycleOf(t, Date.now(), rv && Array.isArray(rv.rounds) ? rv.rounds.length : null) : null;
    const chips = c ? `<div class="ps-chips">${c.chips.map(x => `<span class="ps-cchip">${esc(x)}</span>`).join('')}<button class="btn-ghost hit" data-ps="stats" title="Open Stats for ${esc(tool.key)}">→ Stats</button></div>` : '';
    return `<div class="ps-head" data-merge="${ms.key}"><b>${done ? esc(ms.lead) : 'Merge and clean up'}</b><span class="ps-dim">${run && !done ? runLineHTML(sub) : esc(sub)}</span>${acts ? `<span class="ps-acts">${acts}</span>` : ''}</div>` + stopped + table + cards + chips;
  }

  // readyAll marks every draft ready for review in one request, held 5 s with Undo first
  // (CB.notify.hold, whose bar and the list say how it went). Gone out, each PR marked is shown so
  // at once and every one is read again, here, on the board and on Today (cb:github-changed), as
  // markReady does one.
  async function readyAll(sp) {
    const drafts = U.readyBatch(shipRows(sp));
    if (!drafts.length) return;
    const out = await CB.notify.hold({ key: U.toolOf(sp.info).key || '', place: { view: 'prs', ref: sp.path }, ...U.readyAllHold(drafts, sp.path) });
    if (out.state === 'undone') return;
    const answered = list(out.answer && out.answer.body && out.answer.body.prs);
    for (const url of drafts) {
      const a = answered.find(p => String(p.url).toLowerCase() === url.toLowerCase()), d = sp.details.get(url);
      if (d) sp.details.set(url, a && !a.error && d.row ? { ...d, row: { ...d.row, draft: false } } : { ...d, at: 0 });
      const { owner, repo } = dashutil.prRef(url);
      CB.emit('github-changed', { url, repo: `${owner}/${repo}` });
    }
    if (shown() && sp.path === wsPath()) { loadDetails(sp); render(); }
  }

  async function message(key, text, { fresh = false } = {}) {
    const r = await request('tickets/message', { key, text, ...(fresh ? { fresh: true } : {}) });
    if (r.ok) toast(`Sent to ${key}'s agent`); else CB.notify.fail({ key, text: `Could not send to ${key}'s agent: ${said(r)}` });
    return r.ok;
  }

  // The server runs the merge (POST /api/tickets/merge): one PR at a time, waiting for the next PR's CI,
  // stopping on the first failure. The page reads its state while the PRs tab shows an unfinished run.
  async function fetchRun(sp) {
    const key = U.toolOf(sp.info).key;
    if (!key) return null;
    const r = await request('tickets/merge?' + new URLSearchParams({ key }));
    const was = runSteps(loadRun(key));
    if (r.ok && r.json) saveRun(key, r.json);
    else if (r.status === 404) saveRun(key, null);
    // a step merged or failed since the run was last saved (by a read or a press): the PRs it moved
    // (merged, their CI run again or red) are read anew, else the rows go on saying what they were
    const moved = was !== null && runSteps(loadRun(key)) !== was;
    if (shown() && sp.path === wsPath()) { if (moved) loadDetails(sp, true); render(); }
    return loadRun(key);
  }
  // runSteps is where a run is, as a string to compare: its steps' states, where it failed, done
  function runSteps(run) { return run ? JSON.stringify([(run.steps || []).map(s => s.state), run.failed && run.failed.url, run.done]) : null; }

  // syncRun reads the run of a ticket's space wherever the workspace shows, the pane open or not, so
  // that the page and the header's primary say what the chip says (a run stopped, say)
  function syncRun(sp) {
    if (!sp || !sp.info || !U.toolOf(sp.info).ticket) return;
    sp.runAt = Date.now();
    fetchRun(sp).then(() => watchRun(sp));
  }

  let runTimer = 0;
  function watchRun(sp) {
    clearTimeout(runTimer);
    const live = ['running', 'paused'].includes(U.runStatus(loadRun(U.toolOf(sp.info).key)));
    if (!live || !shown() || here() !== sp) return;
    runTimer = setTimeout(() => fetchRun(sp).then(() => watchRun(sp)), RUN_POLL);
  }

  async function runPost(sp, path, body, verb) {
    const key = U.toolOf(sp.info).key;
    const r = await request(path, { key, ...body });
    if (r.ok && r.json && r.json.steps) saveRun(key, r.json);
    else if (!r.ok) CB.notify.fail({ text: `Could not ${verb}: ${said(r)}` });
    if (shown() && sp.path === wsPath()) render();
    watchRun(sp);
    return r.ok;
  }

  // Every press that merges on GitHub asks first (hotfix r18h): the PRs it merges, in order, and that
  // it cannot be undone, the keyboard on Cancel. Pausing merges nothing and asks nothing. The header's
  // primary asks through its confirm (shell.js runAsked), then runs the merge itself (MERGE_NOW).
  const mergeQuestion = sp => ({ ...U.mergeConfirm(shipRows(sp)), icon: 'pr' });
  const asked = (question, run) => async (sp, ...a) => (await CB.confirm({ ...question(sp, ...a), start: 'cancel' }) ? run(sp, ...a) : false);
  const MERGE_NOW = {
    start: sp => { sp.tab = TAB_MERGE; return runPost(sp, 'tickets/merge', { order: U.mergeOrder(U.toolOf(sp.info).prs), method: 'squash' }, 'start the merge'); },
    resume: sp => runPost(sp, 'tickets/merge/pause', { on: false }, 'resume the merge'),
    retry: sp => runPost(sp, 'tickets/merge/retry', {}, 'retry the merge'),
  };
  const startMerge = async sp => { sp.tab = TAB_MERGE; return asked(mergeQuestion, MERGE_NOW.start)(sp); };
  const pauseMerge = (sp, on) => (on ? runPost(sp, 'tickets/merge/pause', { on }, 'pause the merge') : asked(mergeQuestion, MERGE_NOW.resume)(sp));
  const retryMerge = asked(mergeQuestion, MERGE_NOW.retry);
  async function sendMergeFailure(sp) {
    const key = U.toolOf(sp.info).key, r = await request('tickets/merge/send', { key });
    if (r.ok) toast(`Sent the failure to ${key}'s agent`); else CB.notify.fail({ key, text: `Could not send to ${key}'s agent: ${said(r)}` });
    if (r.ok) fetchRun(sp);
  }

  const PUSH_JOB = 'tickets.push';
  const pushQuestion = sp => ({ ...U.pushConfirm(unpushed(sp)), icon: 'pr' });
  // pushOf is the push of sp's ticket that runs, its record, else null
  const pushOf = sp => (CB.activity ? CB.activity.of({ key: U.toolOf(sp.info).key, name: PUSH_JOB, kind: 'job' }).find(jobsutil.runs) || null : null);
  // pushNow is Push once its confirm said yes: a refusal is said at once; a push that checks out is a
  // job (tickets.push) whose view takes the confirm's place (pushDialog, bg-work 3.1 class C), the
  // page dimmed from the confirm's answer until it shows.
  async function pushNow(sp) {
    const key = U.toolOf(sp.info).key, repos = unpushed(sp).map(a => a.name);
    if (!repos.length) return;
    const back = $('#modalBack');
    back.classList.remove('hidden');
    const r = await request('tickets/push', { key, repos });
    const job = r.ok && r.json && r.json.job; // 202 started, or 200 joined to the push that runs
    if (!job || !CB.jobs) {
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      CB.notify.fail({ key, text: `Push refused: ${said(r)}` });
      loadAhead(sp);
      return;
    }
    CB.jobs.started(job);
    pushDialog(job);
  }

  // pushDialog is a push's job view: its line over each repo, Run in background, which has the
  // keyboard; ended, how, with Done, or Close and Try again. Esc, a click outside and Run in background
  // close it; the push goes on. It takes the place of the confirm before it: that one's fading copy
  // goes as it shows.
  function pushDialog(job) {
    document.querySelector('.modal.pp-push')?.remove();
    for (const copy of document.querySelectorAll('.cf-dialog.mo-copy')) copy.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal pp-push';
    m.setAttribute('data-own-keys', '');
    m.tabIndex = -1;
    m.innerHTML = '<div class="form"><h2>Push</h2><div class="row-btns"></div></div>';
    document.body.appendChild(m);
    back.classList.remove('hidden');
    m.focus({ preventScroll: true }); // in the view, where CB.jobs.watch gives it to Run in background
    const close = () => {
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
    back.onclick = close;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
    CB.jobs.watch(m, job, { close, base: 'Push' });
  }
  if (CB.jobs) CB.jobs.kind(PUSH_JOB, { dialog: r => pushDialog(r) });

  // a push that ended, its dialog open or not, has its ticket's PRs and unpushed commits read again
  document.addEventListener('cb:activity', e => {
    for (const r of (e.detail && e.detail.ended) || []) {
      if (!r || r.kind !== 'job' || !r.job || r.job.name !== PUSH_JOB) continue;
      for (const sp of spaces.values()) if (sp.info && U.toolOf(sp.info).key === r.key) { loadAhead(sp); loadDetails(sp, true); }
    }
  });

  function shipClick(sp, b) {
    const tool = U.toolOf(sp.info);
    ({
      clean: () => { if (CB.dash && CB.dash.clean) CB.dash.clean(tool.key); },
      'merge-send': () => sendMergeFailure(sp),
      'merge-start': () => startMerge(sp),
      'merge-ready': () => readyAll(sp),
      'merge-pause': () => pauseMerge(sp, true),
      'merge-resume': () => pauseMerge(sp, false),
      'merge-retry': () => retryMerge(sp),
      // the ask goes through the agent's one composer, written for the user to send (Z6-13)
      'ask-followups': () => { if (!CB.wsHeader || !CB.wsHeader.message || !CB.wsHeader.message(sp.path, U.FOLLOWUPS_ASK)) message(tool.key, U.FOLLOWUPS_ASK); },
      stats: () => { if (CB.stats) CB.stats.show(tool.key); },
    }[b.dataset.ps] || (() => {}))();
  }

  pane.addEventListener('click', e => {
    const sp = here(), b = e.target.closest('[data-ps]');
    if (sp && b && b.tagName === 'BUTTON' && !b.disabled) shipClick(sp, b);
  });
  CB.on('rpanel', () => { const sp = here(); if (sp && shown()) { render(); if (mergeOffered(sp)) loadAhead(sp); syncRun(sp); } });
  // an ask changed (a run retried or sent from Home): its run is read again, at most once a poll
  CB.on('asks', () => { if (stopped.size) CB.emit('primary', { id: 'merge-run' }); const sp = here(); if (sp && Date.now() - (sp.runAt || 0) >= RUN_POLL) syncRun(sp); });

  // the primaries of the ship stages: one at a time, the first applying by order
  const spOfItem = item => (item && item.path && spaces.has(item.path) ? spaces.get(item.path) : null);
  const ticketSpace = sp => !!sp && !!sp.info && U.toolOf(sp.info).ticket;
  if (CB.shell && CB.shell.primary) {
    CB.shell.primary.register({
      id: 'merge-run', order: 20,
      applies: item => {
        const sp = spOfItem(item);
        if (!ticketSpace(sp)) return false;
        const key = U.toolOf(sp.info).key, st = U.runStatus(loadRun(key));
        return st ? st !== 'done' && !(st === 'failed' && stopHeld(key)) : U.mergeable(shipRows(sp));
      },
      label: item => {
        const sp = spOfItem(item), st = U.runStatus(loadRun(U.toolOf(sp.info).key));
        return { running: 'Pause after this PR', paused: 'Resume merge', failed: 'Merge again' }[st] || U.mergeLabel(shipRows(sp));
      },
      consequence: item => {
        const sp = spOfItem(item), run = loadRun(U.toolOf(sp.info).key), st = U.runStatus(run);
        if (st === 'running') return 'The PR merging now finishes; the next one waits until you resume';
        if (st === 'paused') return 'Merges the remaining PRs one at a time, waiting for each next PR\'s CI';
        if (st === 'failed') return `Merges again from ${U.refOf(run.failed.url)}; PRs already merged stay merged`;
        return U.mergeConsequence(shipRows(sp));
      },
      confirm: item => { const sp = spOfItem(item); return U.runStatus(loadRun(U.toolOf(sp.info).key)) === 'running' ? null : mergeQuestion(sp); },
      run: item => {
        const sp = spOfItem(item), st = U.runStatus(loadRun(U.toolOf(sp.info).key));
        if (st === 'running') return pauseMerge(sp, true);
        return MERGE_NOW[{ paused: 'resume', failed: 'retry' }[st] || 'start'](sp);
      },
    });
    CB.shell.primary.register({
      id: 'push-fix', order: 21,
      applies: item => { const sp = spOfItem(item); return ticketSpace(sp) && unpushed(sp).length > 0; },
      label: item => { const sp = spOfItem(item), a = unpushed(sp), pr = a.length === 1 ? U.refOf(a[0].pr) : ''; return pr ? `Push fix to ${pr}` : `Push ${a.length} repos`; },
      consequence: item => (pushOf(spOfItem(item)) ? 'The push runs: shows it'
        : `git push ${unpushed(spOfItem(item)).map(a => a.name).join(', ')} to origin; CI runs again. A repo with uncommitted changes is refused.`),
      next: item => { const a = unpushed(spOfItem(item)); return a.length === 1 ? `You: push the fix to ${U.refOf(a[0].pr)}` : `You: push ${a.length} repos`; },
      // while the ticket's push runs, it asks nothing and brings that push's view back
      confirm: item => (pushOf(spOfItem(item)) ? null : pushQuestion(spOfItem(item))),
      run: item => { const sp = spOfItem(item), running = pushOf(sp); return running ? pushDialog(running) : pushNow(sp); },
    });
    CB.shell.primary.register({
      id: 'reply-pr', order: 22,
      applies: item => { const sp = spOfItem(item); return ticketSpace(sp) && openDecisions(sp).length > 0; },
      label: item => `Reply on ${openDecisions(spOfItem(item))[0].ref}…`,
      consequence: () => 'Opens a reply to the reviewer on GitHub; the agent waits for your call',
      run: item => { const sp = spOfItem(item), it = openDecisions(sp)[0]; showItem(sp, it); startReply(sp, it.id); },
    });
  }

  // CB.prFeedback is what the Comments pane reads and does of a workspace's GitHub feedback, the
  // very reads and writes of the Feedback tab: its feedback as read (GET /api/prs/feedback's answer,
  // null before), load (read it where GitHub is on and the workspace has PRs, once), a thread's write
  // in progress (busy), write (Reply after its hold, Resolve, Unresolve: threadWrite) and show (its
  // line in the editor, goTo). pr-feedback says the feedback was read, pr-thread that a write began
  // or ended.
  CB.prFeedback = {
    github: () => github(),
    feedback: path => { const sp = spaces.get(path); return sp ? sp.feedback : null; },
    reading: path => { const sp = spaces.get(path); return !!sp && (sp.feedbackBusy || sp.readingPR.size > 0); },
    error: path => { const sp = spaces.get(path); return sp ? sp.feedbackErr : ''; },
    load: path => {
      if (!path || !github()) return Promise.resolve(null);
      const sp = spaceOf(path);
      return loadInfo(sp).then(() => (U.toolOf(sp.info).on && !sp.feedback && !sp.feedbackBusy ? loadFeedback(sp) : null)).then(() => sp.feedback);
    },
    busy: (path, id) => { const sp = spaces.get(path); return !!sp && sp.threadBusy.has(id); },
    write: (path, id, act, text = '') => { const sp = spaces.get(path), it = sp ? itemOf(sp, id) : null; return it ? threadWrite(sp, it, act, text) : Promise.resolve(null); },
    show: (path, id) => { const sp = spaces.get(path), it = sp ? itemOf(sp, id) : null; return it ? goTo(sp, it, { card: false }) : Promise.resolve(); },
  };

  CB.rpTabs.prs = {
    show() {
      const sp = here();
      render();
      if (sp) loadInfo(sp).then(() => { if (shown() && here() === sp) { findPRs(sp); loadDetails(sp); if (sp.tab === TAB_FEEDBACK && github() && !sp.feedback) loadFeedback(sp); if (U.toolOf(sp.info).ticket) { loadAhead(sp); syncRun(sp); } } });
    },
    hide() {},
    offered: () => { const sp = here(); return !!sp && (unread(sp) || U.toolOf(sp.info).offered); },
  };

  // Another workspace shows: the panel moves to its place first (app.js, on the same event), then the
  // tool follows it
  CB.on('workspace', () => {
    closeCard();
    queueMicrotask(() => {
      const sp = here();
      if (sp) loadInfo(sp).then(() => { if (here() === sp) syncRun(sp); });
      follow();
    });
  });
  // The board's ledger names the PRs of a ticket's space: a PR opened or recorded asks again. A
  // switch is neither: the workspace's own read (CB.on('workspace')) asks for it.
  let boardPRs = '';
  CB.on('dashboard', d => {
    const path = wsPath(), t = d && d.data && list(d.data.tickets).find(x => x && x.space && x.space.path === path);
    const sig = path + '\n' + (t ? dashutil.prURLsOf(t).join(' ') : '');
    if (sig === boardPRs) return;
    const first = !boardPRs || !boardPRs.startsWith(path + '\n');
    boardPRs = sig;
    if (!first && path) loadInfo(spaceOf(path), true);
  });
  CB.on('reviews', d => { if (d && d.workspace === wsPath() && shown()) render(); });
  // the inbox read again: what it says of these PRs (their checks, whose turn) is the button's glance
  CB.on('inbox', () => { if (here()) stripTitle(); });
  // The Agent tab or Ready for review changed a pull request on GitHub, the server forgetting what it
  // read of it, or Ready for review got no answer and may have: what was read here shows until it is
  // read again, at once where the workspace shown lists it, a read begun before keeping nothing of it
  // (loadDetails)
  CB.on('github-changed', d => {
    const url = d && d.url, sp = here();
    if (!url) return;
    changes++;
    for (const s of spaces.values()) { const was = s.details.get(url); if (was) s.details.set(url, { ...was, at: 0, changed: changes }); }
    if (sp && shown() && U.toolOf(sp.info).prs.includes(url)) loadDetails(sp);
  });
  CB.on('changes', syncMarkers);
  CB.on('project-loaded', syncMarkers);
  addEventListener('focus', () => { const sp = here(); if (sp) loadInfo(sp); });

  // Alt+F9 / Alt+Shift+F9 walk the feedback, wherever the focus is, once it was read
  const walkKey = e => e.code === 'F9' && e.altKey && !e.ctrlKey && !e.metaKey && !document.querySelector('.modal') && !dashShown() && walkOf(here()).length > 0;
  CB.chords.push({ match: walkKey, run: e => step(e.shiftKey ? -1 : 1) });
  CB.help.push(['Alt+F9 / Alt+Shift+F9', 'Next / previous unresolved comment of the PRs\' reviewers, opened at its line with its card (once the PRs tab got their feedback)']);

  window.CB.prs = {
    // back leaves the PR pushed (narrow, medium) for the list; tier() is the pane's pa-scale tier
    back: () => { const sp = here(); if (sp && sp.openPR) { sp.openPR = ''; sp.openItem = ''; render(); } },
    tier: () => tierNow(),
    // refresh reads the PRs again as Refresh in the slot head's ⋯ does; tab(id) shows a tab (prs,
    // feedback, checks); menu() is the pane's own items of that ⋯; busy() while something is read
    refresh: () => { const sp = here(); return sp ? refresh(sp) : Promise.resolve(); },
    tab: id => { const sp = here(); if (sp) setTab(sp, id); },
    menu: () => { const sp = here(); return sp && sp.info ? headItems(sp) : []; },
    busy: () => { const sp = here(); return !!sp && busyNow(sp); },
    rows: () => paneRows,
    // row(url) is what GitHub last said of a PR of the workspace shown (GET /api/prs's row), null
    // before it was read: the Ticket pane words a PR from the same row (Z6-18)
    row: url => { const sp = here(), d = sp && sp.details.get(url); return (d && d.row) || null; },
    // feedback reads the feedback of the workspace shown, as Get PR feedback does; with url, that
    // PR's alone, as its own Get feedback does
    feedback: url => { const sp = here(); return sp ? loadFeedback(sp, url ? [url] : null) : Promise.resolve(); },
    // next and prev walk the unresolved comments, as Next and Previous do
    next: () => step(1),
    prev: () => step(-1),
    // for the ⌘K palette: ready(url) and send() ask first, as Ready for review and Send to agent do,
    // for the workspace shown; list() is its PRs as the tab has them, [{url, ref, draft}], draft null
    // until GitHub was read
    ready: url => { const sp = here(); if (sp) confirmReady(sp, url); },
    send: () => { const sp = here(); return sp ? confirmSend(sp) : Promise.resolve(); },
    // ship(v) shows the tab a ship stage is about (open: Pull requests, feedback, merge); merge() starts the run
    ship: v => { const sp = here(); if (sp) setTab(sp, { feedback: TAB_FEEDBACK, merge: TAB_MERGE }[v] || TAB_PRS); },
    merge: () => { const sp = here(); if (sp) startMerge(sp); },
    list: () => { const sp = here(); return sp ? U.toolOf(sp.info).prs.map(url => { const d = sp.details.get(url); return { url, ref: U.refOf(url), draft: d && d.row ? U.readyOf(url, d.row) : null }; }) : []; },
    // for the Changes view: threads() the unresolved threads of others the feedback read has on the
    // files of the workspace shown, by path (prsutil.fileThreads, empty before Get PR feedback), and
    // open(id) goes to one as Next does
    threads: () => { const sp = here(); return sp && sp.feedback ? U.fileThreads(walkOf(sp), rootOf(sp)) : new Map(); },
    open: id => { const sp = here(), it = sp && itemsOf(sp.feedback).find(x => x.id === id); return it ? goTo(sp, it) : Promise.resolve(); },
  };
  // a merge run's record (internal/tickets/mergejob.go) opens here, on Merge, where its line is drawn
  if (CB.jobs && CB.jobs.pane) CB.jobs.pane('merge.run', 'prs', { then: () => CB.prs.ship('merge'), line: '.pp-merge .ps-head' });
})();
