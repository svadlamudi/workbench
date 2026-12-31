'use strict';
// changes.js: the left tool strip's views (#viewProject, #viewChanges) and the Changes pane, on the
// shared pane anatomy (paneutil.js, pane.js, pane.css; its own rules in changespane.css, its pure
// parts in changesutil.js): the pane head names the branch against its base (its menu picks the
// base, or a diff of two review rounds) with the review's progress and its bar; the tabs All | Not
// committed; the filter chips Every file | To review | Commented beside the change arrows (a workspace
// behind origin/main is the head's Pull, not a notice here); then the changed files under a label per repo,
// each one row: the glyph of its review, its status letter, its name, its comments' count and its
// size. The pane is a list (D44): a click, Enter or O opens a row's diff in the editor's preview tab
// (a double click takes the keyboard there), J / K move with the diff following, Space ticks reviewed, Esc goes back
// to the editor; a right click is the row's menu. Docked bottom the repos are columns, maximized the
// list is a table, and opening a diff from there puts the pane back in its slot. Refresh and the pane's other
// actions are in its slot head's ⋯ (dock.js). The review's round is sent from the workspace
// header, not from here: CB.reviewMode starts reviewing a workspace, and opens Submit Review… (POST
// /api/reviews/submit) and Send Now for the header and the other panes. In a review space, others'
// PRs a worktree each, the publish page (reviewflow.js) is the one way the drafts post, as one
// GitHub review per PR (POST /api/reviews/github).

(() => {
  const VIEWS = ['project', 'changes'];
  const SECTION_NAMES = { changes: 'Changes', deleted: 'Deleted Files', unversioned: 'Unversioned Files' };
  const R = reviewutil;
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const START_WAIT = 15000; // ms reviewMode.start waits for a workspace's changes to load
  const ICON_BRANCH = '<svg class="cvp-bi" aria-hidden="true" viewBox="0 0 16 16" width="14" height="14"><circle cx="4.5" cy="4" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="11.5" cy="12" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4.5 5.8V9a3 3 0 003 3h2.2M11.5 10.2V7a3 3 0 00-3-3H6.3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  const LAG_EVERY = 60000;   // ms between two reads of how far a workspace's repos are behind origin/main, for the badge
  const QUEUED_EVERY = 5000; // the same while its pull is queued, until it leaves the queue

  const stored = store.get('leftTool', 'project');
  let view = stored === '' || VIEWS.includes(stored) ? stored : 'project'; // '' hides the sidebar
  let groups = [], rows = [], sel = null; // what the list shows, and the selected row's key
  let shared = '';                        // the branch all repos shown are on, named once in the bar
  let busy = 0, rootBranch = '';
  let watched = { pid: null, states: new Map() }; // session states of the current workspace
  const lags = new Map();        // workspace path → {at, repos, queued, title, none, pending}: its repos against origin/main as of the last fetch, its queued pull, its ticket's title, none once the server says it is no ticket's
  let pullOff = false;           // the server has no Pull in latest main: no route, or its ticket routes are off
  let lagTimer = 0;              // reads the shown workspace's status again while its pull is queued
  const collapsedBy = new Map(); // pid → keys of collapsed headers
  const allBase = new Map();     // pid → the base All returns to from Uncommitted
  const chipBy = new Map();      // pid → the filter chip picked: all, review or commented
  const tabCounts = new Map();   // pid → {all, local}: the files each tab lists, as last read
  const TAB_COUNT_EVERY = 30000; // ms before the tab not shown counts its files again
  const PAINT_MS = 100; // ms the other tab's count waits for a paint at most
  let noteArgs = [null, null, null]; // what the notices were last drawn from: the diff of rounds, its files, the list's state
  let inEditor = '';             // the path of the file the editor's review tab shows, '' when it shows none
  let filtering = false;         // the list as last drawn shows the files with comments alone

  const side = $('#sidebar'), split = $('#splitSide'), pv = $('#viewProject'), cv = $('#viewChanges');
  const P = paneutil, U = changesutil;
  // The pane on the shared anatomy (pane.css): in the left slot the head row names it once, beside
  // the slot's ⋯, maximize and hide; then the pane head, one row of the tabs and the toolbar (its
  // chips drawn anew, folding into the Filter menu where the row is short; .cv-bar the home of the
  // change arrows, wsheader.js), the progress as a line, the notices and the list. Docked bottom
  // (short) the head and that row are one line (changespane.css).
  cv.innerHTML = `<div class="panel-head cv-head"><span class="cv-title">Changes</span><span class="spacer"></span></div>
    <div class="tp pa cvp" id="cvPane">
      <div class="cvp-hd">
        <div class="cvp-top"></div>
        <div class="cvp-row"><div class="cvp-tabs"></div><div class="pa-bar cvp-bar"><span class="tp-sp"></span><span class="cv-bar"></span></div></div>
      </div>
      <div class="pa-body"><div class="pa-scale">
        <div class="pa-vis cvp-vis"></div>
        <div class="pa-list cvp-lcol">
          <div class="cvp-job"></div>
          <div class="cvp-notes"></div>
          <div class="tp-body cv-list" id="cvList" tabindex="-1"></div>
        </div>
      </div></div>
      <div class="cvp-foot"></div>
    </div>`;
  const list = $('#cvList'), paneEl = $('#cvPane'), topEl = $('.cvp-top', cv), barEl = $('.cvp-bar', cv), notesEl = $('.cvp-notes', cv), jobEl = $('.cvp-job', cv);
  // pullBtn is Pull in latest main's one button, in the Changes head after the branch and its base
  // (placePull): kept here, as the head's redraws take it out of the page and put it back. pulling
  // counts by workspace path the pull requests this tab has in flight (the dialog's fetch of origin
  // main, its send), which it says ("Pulling…") also once the dialog is closed.
  const pullBtn = $('#tbPull'), pulling = new Map();
  // jobLine is the line of the workspace's break-up while it runs (breakup.js, bg-work round 2): where
  // its work lands, a click bringing its dialog back; bound again as the workspace changes (a group
  // of a stack shows none: its ticket's space is the one broken up)
  let jobLine = { ws: null, b: null };
  function bindJobLine() {
    const w = CB.ws && CB.ws.active ? CB.ws.active() : null, ws = (w && !w.stack && w.path) || '';
    if (jobLine.ws === ws) return;
    if (jobLine.b) jobLine.b.stop();
    jobLine = { ws, b: ws && CB.breakup && CB.breakup.line ? CB.breakup.line(jobEl, ws) : null };
  }
  const visEl = $('.cvp-vis', cv), tabsEl = $('.cvp-tabs', cv), footEl = $('.cvp-foot', cv);
  // pa-scale (D43) and D44: the pane is a list at every tier, its detail the diff viewer in the editor.
  // Its tier, from its own size, only gives the list more room: short (docked bottom) a column per
  // repo, wide (maximized) a table with the size of each change, its comments and its review.
  const scaler = CB.pane.scale(paneEl, () => Promise.resolve().then(() => render()));
  if (CB.pane.counts) CB.pane.counts(paneEl);
  const tierNow = () => scaler.tier();

  // ---- a diff of two rounds (roundsutil): the review's rounds kept a snapshot of the code each; the
  // picker shows what changed from one round (or the base) to another (or now) in the list, as files
  // the review tab opens as a diff of those two versions (review.js asks CB.roundView). The rounds
  // picked are kept by workspace, also across a reload; the files are read as they are picked, those
  // up to now again as the changes are.
  const RU = roundsutil;
  const LEFTOVER_WAIT = 600;   // ms a leftover diff tab of an empty diff of rounds gets to settle before it closes
  const ROUND_FRESH = 15000;   // ms the files changed up to now show without asking again
  const picked = new Map();    // workspace → {from, to}, or null for the working changes
  const roundReads = new Map(); // `${workspace}#${from}-${to}` → {data, err, at, ask}
  const curWs = () => (CB.reviews && CB.reviews.available() ? CB.reviews.workspace() || '' : '');

  // roundSel is the diff of rounds picked in a workspace while its rounds still have the snapshots.
  function roundSel(ws = curWs()) {
    if (!ws || !CB.reviews) return null;
    if (!picked.has(ws)) picked.set(ws, store.get('roundView.' + ws, null));
    return RU.validSel(CB.reviews.state(ws), picked.get(ws));
  }

  // setRound picks a diff of rounds in a workspace (null: back to the working changes), reads its
  // files and tells the review tabs (cb:round-view).
  function setRound(ws, sel) {
    sel = sel ? RU.validSel(CB.reviews.state(ws), sel) : null;
    picked.set(ws, sel);
    store.set('roundView.' + ws, sel);
    sel = null;
    list.scrollTop = 0;
    if (sel) loadRound(ws, sel);
    render();
    CB.emit('round-view', { workspace: ws, sel });
  }

  function roundRead(ws, s2) {
    const k = `${ws}#${s2.from}-${s2.to}`;
    if (!roundReads.has(k)) roundReads.set(k, { data: null, err: '', at: 0, ask: null });
    return roundReads.get(k);
  }

  // loadRound reads the files a diff of rounds changed (GET /api/reviews/rounds/changes): those
  // between two rounds once, those up to now again after ROUND_FRESH, or with force.
  function loadRound(ws, s2, force = false) {
    const r = roundRead(ws, s2);
    if (r.ask) return r.ask;
    if (!force && r.at && !r.err && (s2.to || Date.now() - r.at < ROUND_FRESH)) return Promise.resolve(r.data);
    r.ask = CB.reviews.roundChanges(ws, s2.from || 'base', s2.to || 'now').then(res => {
      if (res.status === 401) return;
      if (res.ok && res.json) { r.data = res.json; r.err = ''; } else r.err = (res.json && res.json.error) || res.text;
    }).then(() => {
      r.at = Date.now();
      r.ask = null;
      if (curWs() === ws) render();
      closeLeftover(ws, s2, r);
      CB.emit('round-files', { workspace: ws });
      return r.data;
    });
    return r.ask;
  }

  // closeLeftover closes the preview diff tabs of a workspace once the diff of rounds picked turns
  // out to have changed no file (a3-49): the tab left from the scope before would only say its two
  // sides are identical. A tab the user kept, or one with edits, stays.
  function closeLeftover(ws, s2, r) {
    const now = roundSel(ws);
    if (r.err || !r.data || !now || now.from !== s2.from || now.to !== s2.to || RU.changesTotals(r.data).files || !CB.groups || !CB.groups.list) return;
    // the tab reloads for the new scope as this lands: it closes once its diff settled, not under it
    let done = false;
    const close = () => {
      if (done) return;
      done = true;
      off();
      const still = roundSel(ws);
      if (!still || still.from !== s2.from || still.to !== s2.to) return;
      for (const g of CB.groups.list()) {
        const keys = g.tabs.filter(t => t.kind === 'review' && t.preview && !t.dirty && (t.path === ws || t.path.startsWith(ws + '/'))).map(t => t.key);
        if (keys.length) CB.groups.closeTabs(g.id, keys, { confirm: false, focus: false });
      }
    };
    const off = CB.on('review-diff', () => setTimeout(close, 0));
    setTimeout(close, LEFTOVER_WAIT);
  }

  // roundShown is the diff of rounds the list shows: {ws, sel, read}, or null for the working changes.
  function roundShown() {
    const ws = curWs(), s2 = ws && !reviewSpace(ws) ? roundSel(ws) : null;
    if (!s2) return null;
    const read = roundRead(ws, s2);
    if (!read.at && !read.ask) loadRound(ws, s2);
    return { ws, sel: s2, read };
  }

  // roundChanges is a diff of rounds' files as GET /api/changes answers, the order the review tab
  // steps through them; null while they are not read.
  function roundChanges(ws) {
    const s2 = roundSel(ws), r = s2 ? roundRead(ws, s2) : null;
    return r && r.data && !r.data.none ? RU.asChanges(r.data, ws) : null;
  }

  // roundItems are the head menu's items of the diff of rounds: the newer side (the working changes,
  // now or a round) and, with a round picked, the older one it is compared with (a round or the base).
  function roundItems() {
    const ws = curWs(), st = ws && !reviewSpace(ws) ? CB.reviews.state(ws) : null, to = st ? RU.toItems(st) : [], s2 = to.length ? roundSel(ws) : null;
    if (!to.length) return [];
    const item = (label, sub, on, action) => ({ html: `<span class="mcheck">${on ? '✓' : ''}</span><span>${esc(label)}</span>${sub ? `<span class="msub">${esc(sub)}</span>` : ''}`, action });
    return ['sep', item('Working changes', `against ${(S.changes && S.changes.base) || 'the base'}`, !s2, () => setRound(ws, null)),
      ...to.map(i => item(i.label, i.sub, !!s2 && s2.to === i.to, () => setRound(ws, { to: i.to, from: RU.defaultFrom(st, i.to) }))),
      ...(s2 ? ['sep', ...RU.fromItems(st, s2.to).map(i => item(`Against ${i.label}`, '', s2.from === i.from, () => setRound(ws, { to: s2.to, from: i.from })))] : [])];
  }

  // CB.roundView is the diff of rounds picked, for the review tab and the Rounds tab: get(ws) the
  // rounds picked there ({from, to}, null for the working changes), set(ws, sel) picks them, and
  // changes(ws) their files as GET /api/changes answers (null while not read), and
  // show(ws, sel) shows the Changes view on that diff.
  CB.roundView = { get: roundSel, set: setRound, changes: roundChanges, load: (ws, s2) => loadRound(ws, s2),
    show: (ws, s2) => { if (!changesOn()) showView('changes'); setRound(ws, s2); } };

  // ---- views

  // focusList gives the keyboard to the list: its picked row, else its first.
  function focusList() {
    const el = (sel && rowEl(sel) && rowEl(sel).querySelector('.tp-cr')) || list.querySelector('.pa-row .tp-cr') || list;
    el.focus({ preventScroll: true });
  }

  // Each view docks on its own (dock.js): at home in the sidebar, which shows one of them at a time
  // (view), or away in a slot of its own choosing, where it shows whenever that slot shows it.
  const viewEl = v => (v === 'project' ? pv : cv);
  const home = v => viewEl(v).parentElement === side;
  const viewOn = v => (home(v) ? view === v : !viewEl(v).closest('.hidden'));
  const changesOn = () => viewOn('changes');
  const focusView = v => { if (v === 'project') $('#tree').focus(); else focusList(); };
  const slots = () => (CB.rp && CB.rp.slots) || null;

  // showView shows a sidebar view ('' hides the sidebar), optionally focusing it; a view docked away
  // shows in its slot.
  function showView(v, { focus = false } = {}) {
    if (v && !home(v)) {
      if (slots()) slots().show(slots().slotOf(v), v, 'api');
      if (focus && viewOn(v)) focusView(v);
      return;
    }
    view = v;
    store.set('leftTool', v);
    CB.emit('sideview', { view: v });
    side.classList.toggle('hidden', !v);
    split.classList.toggle('hidden', !v);
    for (const x of VIEWS) if (home(x)) viewEl(x).classList.toggle('hidden', v !== x);
    for (const b of document.querySelectorAll('#toolstrip [data-view]')) b.classList.toggle('active', b.dataset.view === v);
    if (v === 'changes') { render(); refresh({ fresh: false }); }
    if (focus && v) focusView(v);
  }

  // toggleView is Alt+1 and Alt+0, as in IntelliJ: show and focus the view, or hide it when it has
  // the focus already (a view docked away: its slot).
  function toggleView(v) {
    if (!viewOn(v) || !viewEl(v).contains(document.activeElement)) { showView(v, { focus: true }); return; }
    if (home(v)) showView(''); else if (slots()) slots().hide(slots().slotOf(v));
    focusEditor();
  }
  // docked away, the Changes view reads its changes as its slot shows it
  CB.rpTabs.changes = { show: () => { render(); refresh({ fresh: false }); } };

  // ---- the Changes list

  const collapsed = () => {
    let set = collapsedBy.get(S.pid);
    if (!set) collapsedBy.set(S.pid, set = new Set());
    return set;
  };

  // reviewState is the current workspace's review (review.js), null where there are no reviews.
  const reviewState = () => (CB.reviews && CB.reviews.available() ? CB.reviews.state() : null);

  // fileComments are the comments the list counts on its files: the open review comments, by the
  // file's path in the project (byFile), each file's the current version's first, by line, the
  // outdated ones last; and the unresolved GitHub threads of others the PRs tab read on them, by path
  // (github, CB.prs.threads). The comments on QA captures and on a ticket's docs are no file's: the
  // Artifacts tool and the Plan tab list them.
  function fileComments() {
    const st = reviewState(), byFile = new Map();
    for (const c of st ? st.comments : []) if (R.isOpen(c) && R.isLines(c)) { if (!byFile.has(c.file)) byFile.set(c.file, []); byFile.get(c.file).push(c); }
    const side = c => (R.commentSide(c.side) === 'new' ? 0 : 1);
    const order = (x, y) => (x.status === 'outdated') - (y.status === 'outdated') || side(x) - side(y) || x.start - y.start;
    for (const mine of byFile.values()) mine.sort(order);
    const github = CB.prs && typeof CB.prs.threads === 'function' ? CB.prs.threads() : new Map();
    return { byFile, github, round: false };
  }

  // roundComments are the comments a diff of rounds counts on its files, those the review tab shows
  // there: sent with either round (roundsutil.roundThreads), resolved or not, the older round's
  // first, then by line.
  function roundComments(rd) {
    const st = reviewState(), byFile = new Map();
    for (const c of st ? st.comments : []) {
      if (!R.isLines(c) || !c.round || (c.round !== rd.sel.from && c.round !== rd.sel.to)) continue;
      if (!byFile.has(c.file)) byFile.set(c.file, []);
      byFile.get(c.file).push(c);
    }
    for (const mine of byFile.values()) mine.sort((x, y) => x.round - y.round || x.start - y.start);
    return { byFile, github: new Map(), round: true };
  }

  // hasComments reports whether a changed file has comments the list counts (fileComments').
  const hasComments = (found, f) => found.byFile.has(f.rel) || found.github.has(f.path);

  // chipOf is the filter chip picked in the project shown (all, review, commented), as it was left
  // there, also across a reload (`changesChip.<project>`; the Comments chip of before: commentsOnly).
  function chipOf() {
    if (!S.pid) return 'all';
    if (!chipBy.has(S.pid)) {
      const kept = store.get('changesChip.' + S.pid, store.get('commentsOnly.' + S.pid, false) ? 'commented' : 'all');
      chipBy.set(S.pid, U.CHIPS.includes(kept) ? kept : 'all');
    }
    return chipBy.get(S.pid);
  }

  // setChip picks a filter chip. To review also has the change arrows step through the changes not
  // reviewed yet (app.js's filter), and leaving it gives them every change again.
  function setChip(id) {
    const chip = U.CHIPS.includes(id) ? id : 'all';
    if (!S.pid || chipOf() === chip) return;
    const was = chipOf();
    chipBy.set(S.pid, chip);
    store.set('changesChip.' + S.pid, chip);
    if (typeof setChangeFilter === 'function') {
      if (chip === 'review' && S.chgFilter !== 'pending') setChangeFilter('pending');
      else if (was === 'review' && S.chgFilter === 'pending') setChangeFilter('all');
    }
    list.scrollTop = 0;
    render();
  }

  // reviewSpace is a review space's mark (CB.ws.askSpace) where the workspace at path is one, else null.
  function reviewSpace(path) {
    const mark = path && CB.ws && typeof CB.ws.askSpace === 'function' ? CB.ws.askSpace(path) : null;
    return mark && mark.kind === 'review' ? mark : null;
  }

  // repoLabel names a repo of the Changes view: its directory, or for the root the project's name.
  const repoLabel = repo => repo || (proj() ? proj().name : '.');

  // sendNow is Send Now: the oldest queued round of a workspace (the current one by default) goes to
  // its agent at once (POST /api/reviews/deliver), and a toast says how it went. While the ticket's
  // session waits for an answer (at its gate), which nothing types into, it copies the answer that
  // hands it the rounds queued instead (reviewutil.gateRounds: but an approval), and says so.
  async function sendNow(root = CB.reviews && CB.reviews.workspace(), round = 0) {
    const RV = CB.reviews;
    if (!RV || !root) return null;
    const st = RV.state(root), queued = st ? R.queuedRounds(st) : [], rounds = R.gateRounds(queued), who = CB.docComments ? CB.docComments.waiting(root) : '';
    if (who && rounds.length && st.key && !round) { copyAnswer(R.answerText(rounds), R.answerCopied(rounds, who)); return null; }
    const r = await RV.sendNow(root, { round });
    const o = R.sendNowOutcome(r.json, r.status, { key: (RV.state(root) || {}).key || '', error: r.error, queued });
    if (o.answer) copyAnswer(o.answer, R.answerCopied(o.rounds, (r.json.conflict && r.json.conflict.name) || `${st.key}'s Claude session`));
    else if (o.ok) await sentToast(root, o, r.json);
    // a round that stays queued is waiting, not failed: said plainly (Z7-09)
    else if (o.queued) toast(o.text);
    else CB.notify.fail({ key: (st && st.key) || '', place: { view: 'rounds' }, text: o.text });
    return o;
  }

  // queuedToast says a round went to the queue, with Send now (off with its reason while the agent
  // starts) and Undo, which takes it back with its summary (Z7-04).
  // why is the send's own answer's (submitOutcome's), read before the state lists the round.
  function queuedToast(root, text, round, why = '') {
    why = why || R.sendNowWhy(((CB.reviews.state(root) || {}).rounds || []).find(x => x.n === round));
    queuedUndo(root, text, round, why ? null : { label: 'Send now', run: () => sendNow(root, round) });
  }

  // queuedUndo offers Undo for a round on the queue (CB.notify.undo): Workbench takes it back
  // (POST /api/reviews/rounds/unqueue) while it is not delivered, its comments drafts again and its
  // summary kept for the next Send round (Z7-02).
  function queuedUndo(root, text, round, go = null) {
    const key = (CB.reviews.state(root) || {}).key || '';
    CB.notify.undo({ key, place: { view: 'rounds', ref: String(round) }, text, undone: R.undoneText(round), go, undo: { method: 'POST', url: '/api/reviews/rounds/unqueue', body: { workspace: root, round } } })
      .then(o => {
        if (o.state !== 'undone') return;
        tookBack(root, round);
        CB.reviews.load(root).catch(() => {}).then(readBoard);
      });
  }

  // keptSummary is the summary of a round taken back off the queue (Edit, Undo), by workspace: the next
  // Send round dialog starts with it (Z7-02).
  const keptSummary = new Map();
  function tookBack(root, n) {
    const r = (((CB.reviews && CB.reviews.state(root)) || {}).rounds || []).find(x => x && x.n === n);
    if (r && String(r.summary || '').trim()) keptSummary.set(root, r.summary);
  }

  // approvedToast says an approval went to the agent and what it does next, with Show agent for its
  // session's terminal; nothing moves.
  function approvedToast(o, scope, ticket) {
    const repos = scope && scope.repo ? 1 : S.changes && Array.isArray(S.changes.repos) ? S.changes.repos.filter(r => r.base).length : 0;
    const prs = !!ticket && (ticket.repos || []).some(r => r && r.pr && r.pr.url);
    const show = o.session && CB.term && typeof CB.term.show === 'function' ? [{ label: 'Show agent', run: () => CB.term.show(o.session) }] : [];
    CB.notify.result({ key: (ticket && ticket.key) || '', text: R.approvedToast(repos, prs), go: show[0] || null });
  }

  // wsName names a workspace as the rail does: its ticket key, else its name, else its folder.
  const wsName = root => { const it = CB.inventory && typeof CB.inventory.get === 'function' ? CB.inventory.get(root) : null; return (it && (it.key || it.name)) || String(root).split('/').pop(); };

  // sentToast says a round went out in plain words (reviewutil.sentToast), counting the comments it
  // carries from the review read after it; a round only queued offers Undo, which takes it back.
  async function sentToast(root, o, json, shown = 0) {
    const RV = CB.reviews, st = await RV.load(root).catch(() => RV.state(root)), round = ((st && st.rounds) || []).find(x => json && x.n === json.round);
    const t = R.sentToast(o, json, round ? (round.comments || []).length : 0, shown);
    if (t.undo) queuedUndo(root, t.text, t.undo);
    else if (json && json.delivered === 'started' && o.session && CB.term && typeof CB.term.show === 'function') {
      CB.notify.result({ key: (st && st.key) || '', text: `${t.text} · ${R.startedFor(wsName(root))}`, go: { label: 'Show agent', run: () => CB.term.show(o.session) } });
    }
    else toast(t.text, o.ok && !o.warn ? 4000 : 8000);
  }

  // copyAnswer puts the answer that hands a round to a session waiting at its gate on the clipboard,
  // saying so (said).
  function copyAnswer(answer, said) {
    navigator.clipboard.writeText(answer).then(() => toast(said, 9000), () => toast(answer, 9000));
  }

  // openComment opens a comment in its file's review tab (review.js).
  function openComment(path, id, focus) {
    if (CB.reviews) CB.reviews.open(path, id, focus);
  }

  // repoHints are the repo roots the file tree knows, for a backend that doesn't name a file's repo.
  function repoHints() {
    const hints = S.status && S.status.branch ? [{ path: '', branch: S.status.branch, dirty: !!S.status.dirty }] : [];
    for (const [dir, ents] of S.tree) for (const e of ents || []) if (e.dir && e.branch) hints.push({ path: dir ? dir + '/' + e.name : e.name, branch: e.branch, dirty: !!e.dirty });
    return hints;
  }

  // noProjectText says why there is no project, as the workspace tab tells it (its ticket workspace
  // is still being created, its ticket session exited, its directory is gone), or that there is none.
  function noProjectText() {
    const ws = CB.ws && CB.ws.active();
    const t = ws && CB.ws.list().find(x => x.path === ws.path);
    if (t && t.note) return t.note;
    if (t && t.state === 'pending') return `Waiting for the workspace of ${t.key || t.name}`;
    if (t && t.state === 'gone') return `${t.name} is no longer a project`;
    return 'No project';
  }

  // listed is what the list has to show: the diff of rounds picked (rd, its files rdata) or the
  // working changes, else a state in their place (state: none, loading, error or text); the groups of
  // the changed files (all), the comments counted on them (found) and how many files have some (files).
  function listed() {
    const rd = S.pid ? roundShown() : null, rdata = rd && rd.read.data && !rd.read.data.none ? rd.read.data : null;
    let state = null;
    if (!S.pid) state = { kind: 'none', text: noProjectText() };
    else if (rd) state = rd.read.err ? { kind: 'error', title: `Cannot read ${RU.selText(rd.sel)}`, why: rd.read.err } : !rd.read.data ? { kind: 'loading' } : rd.read.data.none ? { kind: 'text', text: rd.read.data.none } : null;
    else if (!S.changes || S.changes.indexing) state = { kind: 'loading' };
    const all = state ? [] : wbutil.groupChanges(rdata ? RU.asChanges(rdata, rd.ws) : S.changes, repoHints());
    const found = rd ? roundComments(rd) : fileComments();
    return { rd, rdata, state, all, found, files: U.countFiles(U.only(all, f => hasComments(found, f))) };
  }

  // tabCount keeps the files each tab lists in a project: the scope shown from its changes, the
  // other read once in a while (GET /api/changes against the other base), so both tabs carry a count.
  function tabCount() {
    const pid = S.pid, c = S.changes;
    if (!pid || !c || c.indexing) return tabCounts.get(pid) || {};
    const t = tabCounts.get(pid) || {}, local = S.base === 'HEAD', other = local ? 'all' : 'local';
    tabCounts.set(pid, t);
    t[local ? 'local' : 'all'] = c.files.length + (Array.isArray(c.deleted) ? c.deleted.length : 0);
    // the other tab's count is asked for after the list is drawn and painted, and not while the list's
    // own read is out (perf-r19 fix 6): it never competes with the read the switch waits on
    if (!t.ask && !(t[other + 'At'] && Date.now() - t[other + 'At'] < TAB_COUNT_EVERY)) {
      t[other + 'At'] = Date.now();
      // after the next paint: a frame, or PAINT_MS where none comes (a hidden tab, a headless run)
      t.ask = new Promise(painted => { const late = setTimeout(painted, PAINT_MS); requestAnimationFrame(() => setTimeout(() => { clearTimeout(late); painted(); }, 0)); })
        .then(() => (changesOut() ? loadChanges({ fresh: false }) : null))
        .then(() => (S.pid === pid ? api('changes', { project: pid, base: local ? allBase.get(pid) || '' : 'HEAD' }) : null))
        .then(res => { if (res) t[other] = Array.isArray(res.files) ? res.files.length + (Array.isArray(res.deleted) ? res.deleted.length : 0) : null; }, () => {})
        .finally(() => { t.ask = null; if (S.pid === pid && changesOn()) render(); });
    }
    return t;
  }

  const setHTML = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; } };

  // renderTop draws the pane head (the branch all repos share against the base, or the diff of rounds
  // picked, with the menu that picks either; at the right the review's progress, or a round's size),
  // the progress bar (a segment per change, green once reviewed) and the tabs All | Not committed.
  // filesPg is the review's progress in files, the pane's one unit (the stops step by change: the tooltip says so)
  // measureIn measures text in a font (a canvas), for the cuts that keep a name's or a branch's end
  let inkOf = null;
  const FIT_TRIES = 5, DIR_MIN = 28, DIR_GAP = 8; // DIR_MIN: a folder narrower than this is a sliver ("…"), not a name
  const measureIn = font => { inkOf = inkOf || document.createElement('canvas').getContext('2d'); inkOf.font = font; return text => inkOf.measureText(text).width; };
  const filesPg = () => U.fileProgress(S.chgStops, S.reviewed, tabCount()[S.base === 'HEAD' ? 'local' : 'all'] || 0);
  function renderTop(rd, rdata) {
    if (!S.pid) { setHTML(topEl, ''); setHTML(visEl, ''); setHTML(tabsEl, ''); return; }
    const c = S.changes, base = c && c.base ? c.base : S.base || 'default';
    const pg = rd ? null : filesPg(), t = rdata ? RU.changesTotals(rdata) : null;
    const key = rd ? `${RU.sideName(rd.sel.to, 'to')}\u0001${RU.sideName(rd.sel.from, 'from')}` : `${shared || 'Changes'}\u0001${base}`;
    const right = rd ? (t && t.files ? `${t.files.toLocaleString()} file${t.files === 1 ? '' : 's'} · +${t.adds.toLocaleString()} −${t.dels.toLocaleString()}` : '') : pg.text;
    const head = P.head({ key, menu: true, act: 'cv-head', tip: rd ? `${RU.selText(rd.sel)}: pick what the list shows` : `${shared ? shared + ', c' : 'C'}hanges against ${base}: pick the branch to compare with, or a review round`,
      right: right ? `<span class="pa-q cv-sum${rd ? '' : ' cv-rev'}">${esc(right)}</span>` : '' })
      .replace('<span class="pa-keyt">', `${ICON_BRANCH}<span class="pa-keyt">`).replace(/<span class="pa-keyt">([^\u0001<]*)\u0001([^<]*)<\/span>/, '<span class="pa-keyt cvp-key"><span class="cvp-bn">$1</span> <span class="cvp-vs">vs</span> <span class="cvp-base">$2</span></span>');
    const meta = pg && pg.total ? `<div class="pa-meta" title="${esc(`${pg.text} · ${plural(pg.changes, 'change')}`)}">${P.seg(U.segs(S.chgStops, S.reviewed))}<span class="cvp-visl">${esc(pg.text)}</span></div>` : '';
    // a tab's name is its own part, so it gives way before its count, which never shrinks
    const tabs = rd ? '' : P.tabs(U.tabs(S.base === 'HEAD', tabCount()), { attr: 'data-cv-tab', label: 'Which changes' }).replace(/(<button class="tp-tab"[^>]*>)([^<]+)(<span class="tp-c">)/g, '$1<span class="cvp-tl">$2</span>$3')
      // too narrow for its name, Uncommitted is its icon and count, its name in its tooltip (Z6-28)
      .replace(/(data-cv-tab="local"[^>]*><span class="cvp-tl">[^<]*<\/span>)/, `$1<span class="cvp-ti" aria-hidden="true">${P.ic('commit', 12)}</span>`);
    setHTML(topEl, head);
    placePull();
    setHTML(visEl, meta);
    setHTML(tabsEl, tabs);
    fitBranch();
  }

  // placePull keeps Pull (#tbPull, one element with its listener) in the head, after the branch and
  // its base, as the head is drawn again.
  function placePull() {
    const hd = topEl.querySelector('.tp-head'), k = hd && hd.querySelector('.tp-key');
    if (k && pullBtn.previousElementSibling !== k) k.after(pullBtn);
  }

  // fitBranch cuts the head's branch to its room keeping the ticket key, its last part, and whole
  // words (changesutil.cutBranch), measured in its own font; " vs <base>" is never cut, and the whole
  // branch stays in the head's tooltip. Where Pull beside it cuts the branch's last part (its key) or
  // leaves it no room at all, Pull is its count alone and the branch gives up its icon (data-tight).
  // Where not even the branch's first word fits, the branch is its icon alone (data-bn="icon"), named
  // by it; where not even that fits beside its base, the icon is named but not drawn (data-bn="none").
  // The branch gives way first: only then is the base cut, by whole words keeping its last part
  // (changesutil.cutBase, data-base="cut"), and where not even "…/<last part's first word>…" fits,
  // " vs <base>" is named but not drawn (data-base="none"); the head's button is then named whole.
  // It runs as the head is drawn and as its width changes.
  function fitBranch() {
    const tight = on => { pullBtn.toggleAttribute('data-tight', on); topEl.toggleAttribute('data-tight', on); };
    tight(false);
    cutBn();
    const bn = topEl.querySelector('.cvp-bn');
    if (!bn || !pullBtn.isConnected || pullBtn.classList.contains('hidden')) return;
    const whole = bn.dataset.whole, key = whole.slice(whole.lastIndexOf('/') + 1);
    if (!bn.clientWidth || wbutil.overflows(bn) || !bn.textContent.endsWith(key)) {
      tight(true);
      cutBn();
    }
  }
  function cutBn() {
    const bn = topEl.querySelector('.cvp-bn');
    if (!bn) return;
    wholeBase();
    fitBn(bn);
    if (topEl.dataset.bn === 'none' && wbutil.overflows(bn.parentElement)) cutBase(bn);
  }
  function fitBn(bn) {
    const whole = bn.dataset.whole || bn.textContent;
    bn.dataset.whole = whole;
    lone(whole, '');
    if (bn.textContent !== whole) bn.textContent = whole;
    if (!wbutil.overflows(bn)) return;
    const cs = getComputedStyle(bn), ink = measureIn(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`);
    // a cut is tried again narrower while it passes its box by any part of a pixel (wbutil.overflows,
    // W120b): whole pixels (scrollWidth) read a letter clipped by 0.4px as fitting
    let cut = '';
    for (let i = 0, room = bn.clientWidth; i < FIT_TRIES; i++) {
      bn.textContent = cut = U.cutBranch(whole, room, ink);
      if (!cut || !wbutil.overflows(bn)) break;
      room -= Math.max(0, bn.scrollWidth - bn.clientWidth) + 1;
    }
    if (cut && !wbutil.overflows(bn)) return;
    lone(whole, 'icon');
    if (wbutil.overflows(bn.parentElement)) lone(whole, 'none');
  }
  // lone gives the branch's place to its icon named by the branch (W122c): drawn ("icon"), or, where
  // the icon does not fit beside the base either (Pull's count of two figures), named only ("none");
  // '' gives the branch its words back
  function lone(whole, how) {
    const bi = topEl.querySelector('.cvp-bi');
    if (how) topEl.dataset.bn = how; else delete topEl.dataset.bn;
    if (!bi) return;
    if (how) { bi.setAttribute('role', 'img'); bi.setAttribute('aria-label', whole); bi.removeAttribute('aria-hidden'); }
    else { bi.removeAttribute('role'); bi.removeAttribute('aria-label'); bi.setAttribute('aria-hidden', 'true'); }
  }
  // wholeBase gives the base its words back; cutBase cuts it to the room its key leaves it, by whole
  // words (W122c2), tried again narrower while the key still passes its box by any part of a pixel
  const fontOf = el => { const cs = getComputedStyle(el); return measureIn(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`); };
  // pastBy is how far el's contents pass the end of its content box, in px
  const pastBy = el => {
    const r = document.createRange(), cs = getComputedStyle(el);
    r.selectNodeContents(el);
    return r.getBoundingClientRect().right - (el.getBoundingClientRect().right - (parseFloat(cs.borderRightWidth) || 0) - (parseFloat(cs.paddingRight) || 0));
  };
  function wholeBase() {
    const base = topEl.querySelector('.cvp-base'), key = topEl.querySelector('.tp-key');
    delete topEl.dataset.base;
    if (key) key.removeAttribute('aria-label');
    if (!base) return;
    const whole = base.dataset.whole || base.textContent;
    base.dataset.whole = whole;
    if (base.textContent !== whole) base.textContent = whole;
  }
  function cutBase(bn) {
    const base = topEl.querySelector('.cvp-base'), keyEl = bn.parentElement;
    if (!base) return;
    const whole = base.dataset.whole, ink = fontOf(base);
    topEl.dataset.base = 'cut';
    const btn = topEl.querySelector('.tp-key');
    if (btn) btn.setAttribute('aria-label', `${bn.dataset.whole} vs ${whole}`);
    let cut = '';
    for (let i = 0, room = base.getBoundingClientRect().width - pastBy(keyEl); i < FIT_TRIES; i++) {
      base.textContent = cut = U.cutBase(whole, room, ink);
      if (!cut || !wbutil.overflows(keyEl)) break;
      room -= Math.max(0, pastBy(keyEl)) + 1;
    }
    if (!cut || wbutil.overflows(keyEl)) { base.textContent = whole; topEl.dataset.base = 'none'; }
  }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => fitBranch()).observe(topEl);

  // renderBar draws the toolbar's filter chips (Every file, To review, Commented), which fold into
  // one Filter menu when the pane is narrow; the change arrows keep their place at its right.
  function renderBar(all, chip, opts) {
    barEl.classList.toggle('hidden', !S.pid);
    const html = P.bar({ chips: U.chips(all, chip, opts), attr: 'data-cv-fc' });
    if (barEl._html === html) return;
    barEl._html = html;
    for (const el of barEl.querySelectorAll(':scope > .pa-fc')) el.remove();
    const t = document.createElement('template');
    t.innerHTML = html;
    // the fold chip's words are their own box: that box cuts them when the row is tight, so the
    // chip itself hides nothing and keeps its click area (.pa-fc's 24px square)
    const fold = t.content.querySelector('.pa-fc.pa-fcm'), words = fold && fold.firstChild;
    if (words && words.nodeType === Node.TEXT_NODE) { const sp = document.createElement('span'); sp.className = 'cvp-fl'; fold.replaceChild(sp, words); sp.appendChild(words); }
    // the folded chip always leads with its funnel, so cut to its least it is never a bare caret
    // (Z7-25); with nothing filtered it is its icon alone (Z6-32): the row's room goes to the tabs, and
    // the words are in its tooltip; a filter picked is said in words after the funnel
    if (fold) fold.insertAdjacentHTML('afterbegin', P.ic('filter', 13));
    if (fold && chip === 'all') {
      fold.classList.add('cvp-fall');
      fold.title = 'Filter: every file';
      fold.setAttribute('aria-label', 'Filter: every file');
    }
    barEl.prepend(...t.content.querySelectorAll('.pa-fc'));
    fitFold();
  }

  // fitFold shows a picked filter's words on the folded chip only whole: cut ("To…"), the chip is its
  // funnel and caret, the words in its tooltip (Z7-25). The row's width, not the chip's, says when to
  // look again, so hiding the words never makes room that brings them back.
  function fitFold() {
    const fold = barEl.querySelector(':scope > .pa-fc.pa-fcm'), fl = fold && fold.querySelector('.cvp-fl');
    if (!fl || fold.classList.contains('cvp-fall')) return;
    fold.classList.remove('cvp-cut');
    const cut = wbutil.overflows(fl);
    fold.classList.toggle('cvp-cut', cut);
    if (cut) fold.setAttribute('aria-label', `Filter: ${fl.textContent.trim()}`); else fold.removeAttribute('aria-label');
    fold.title = cut ? `Filter: ${fl.textContent.trim()}` : 'Filter';
  }
  // the row's width and the pane's tier (narrow, the row stops wrapping) both lay the chip out
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => fitFold()).observe(barEl.parentElement);
  if (barEl.closest('.cvp')) new MutationObserver(() => fitFold()).observe(barEl.closest('.cvp'), { attributes: true, attributeFilter: ['data-tier'] });

  // renderNotes draws what stands between the toolbar and the list: the diff of rounds shown with the
  // way back and what could not be read (the list under it stays). A workspace behind origin/main is
  // the head's Pull (#tbPull), its one place.
  function renderNotes(rd, rdata, state) {
    let html = '';
    // the head names the diff of rounds once; this line is only the way back
    if (rd) html += `<div class="cvp-back">${P.btn('‹ Back to working changes', { act: 'cv-rdclear', quiet: true, tip: `Leaves ${RU.selText(rd.sel)} for the working changes` })}</div>`;
    // the base branch that came in between the rounds, said above the list as Rounds says it
    const merged = rd && rdata ? RU.mergedText(RU.changesTotals(rdata)) : '';
    if (merged) html += `<p class="tp-none cvp-merged">${esc(merged)}</p>`;
    // Workbench not reached: one sentence and Try again, the same in every pane (paneutil.unreachable)
    const failed = (title, why) => (P.unreached({ message: why }) ? P.unreachable({ stale: !!S.changes }).replace('data-pa="retry"', 'data-pa="cv-retry"') : P.err({ title, why, actions: P.btn('Try again', { act: 'cv-retry' }) }));
    if (state && state.kind === 'error') html += failed(state.title, state.why);
    for (const r of rdata ? rdata.repos.filter(x => x.error) : []) html += failed(`Cannot read ${repoLabel(r.repo)}`, r.error);
    setHTML(notesEl, html);
  }

  const EMPTY_ROWS = [{ icon: 'bot', text: 'The agent\'s edits list here as they land' }, { key: '↵', text: 'Opens a file here, then its diff in the editor' }, { key: 'Space', text: 'Ticks a file as reviewed' }];

  // stateHTML is the list's place while there is no list: no project (said only once Workbench has
  // booted), the first load on the one loading contract, nothing to show.
  const reading = state => !!state && (state.kind === 'loading' || (state.kind === 'none' && !!CB.boot && !CB.boot.done));
  function stateHTML(state, rd, chip) {
    if (reading(state)) return P.loading({ rows: 6, waited: CB.pane.waiting('changes', render).waited() });
    if (state && state.kind === 'none') return P.empty({ title: state.text, rows: [{ icon: 'arrow', text: 'Pick a workspace to see its changes' }] });
    if (state && state.kind === 'error') return '';
    if (state && state.kind === 'text') return P.empty({ title: state.text });
    if (chip !== 'all') return P.empty({ title: chip === 'review' ? 'Every change is reviewed' : 'No file has comments', rows: [{ key: 'Esc', text: 'Shows every file again' }], action: P.btn('Every file', { act: 'cv-all' }) });
    if (rd) return P.empty({ title: U.roundEmptyText(rd.sel) });
    return P.empty({ title: wbutil.noChangesText(S.changes.base), rows: EMPTY_ROWS, foot: 'Files group by repo, each with its status letter, comments and size.' });
  }

  function render() {
    if (!changesOn()) return;
    bindJobLine();
    paintFoot();
    const { rd, rdata, state, all, found, files } = listed();
    shared = wbutil.sharedBranch(all);
    const counts = rd ? new Map() : U.fileCounts(S.chgStops, S.reviewed), opts = { counts, commented: f => hasComments(found, f) };
    let chip = chipOf();
    if ((chip === 'commented' && !files) || (chip === 'review' && rd)) chip = 'all';
    filtering = chip === 'commented';
    groups = U.filtered(all, chip, opts);
    rows = state ? [] : U.rows(groups, collapsed());
    for (const r of rows) if (r.kind === 'file') { r.mine = found.byFile.get(r.file.rel) || []; r.gh = found.github.get(r.file.path) || []; r.first = r.mine.length ? { id: r.mine[0].id } : r.gh.length ? { github: r.gh[0] } : null; }
    renderTop(rd, rdata);
    renderBar(all, chip, opts);
    noteArgs = [rd, rdata, state];
    renderPull();
    CB.pane.busy(paneEl, busy > 0 && !!S.changes);
    let html;
    const tier = tierNow(), wide = tier === 'wide';
    paneEl.dataset.cols = tier === 'short' ? 'repos' : wide ? 'table' : '';
    paneEl.toggleAttribute('data-round', !!rd);
    if (!reading(state)) CB.pane.answered('changes');
    if (!rows.length) html = stateHTML(state, rd, chip);
    else {
      const progress = rd ? new Map() : R.repoProgress(all, (reviewState() || { comments: [] }).comments, S.chgStops, S.reviewed);
      const sized = new Map(rdata ? rdata.repos.flatMap(x => (x.files || []).map(f => [f.rel, f])) : []), withSize = f => (sized.has(f.rel) ? { ...f, adds: sized.get(f.rel).adds, dels: sized.get(f.rel).dels } : f);
      const models = new Map(rows.filter(r => r.kind === 'file').map(r => [r.key, U.fileModel(withSize(r.file), r.repo, r.deleted)])), of = U.most([...models.values()]);
      // two files of a repo with one name keep their folder at every width
      const files = rows.filter(r => r.kind === 'file'), twinOf = new Map([...new Set(files.map(r => r.repo))].map(repo => [repo, U.twins(files.filter(r => r.repo === repo).map(r => r.file.path))]));
      // each repo's label and files are one group: a column of its own when docked bottom (short)
      html = (wide ? TABLE_HEAD : '') + rows.map((r, i) => (r.kind === 'repo' ? `${i ? '</div>' : ''}<div class="cvp-grp">${repoHTML(r, progress, counts, rows.filter(x => x.kind === 'file' && x.repo === r.group.repo).map(x => x.file.path))}` : fileHTML(r, models.get(r.key), counts, { round: !!rd, of, wide, shown: !!inEditor && r.file.path === inEditor, twin: twinOf.get(r.repo).has(r.file.path.split('/').pop()) }))).join('') + '</div>';
      if (wide && !rd) setHTML(visEl, bandHTML(rows, models));
    }
    if (list._html === html) return;
    const had = list.contains(document.activeElement), at = had && document.activeElement.closest('.pa-row'), key = at ? at.dataset.k : '';
    list._html = html;
    // files of the same list drawn again move to their new places, new ones come in and gone ones
    // leave; another workspace, round or tier, or rows after a state, draw at once
    const drawnFor = `${curWs()}\n${rd ? RU.selText(rd.sel) : ''}\n${tier}`, same = list._for === drawnFor && list._rows && rows.length > 0;
    list._for = drawnFor;
    list._rows = rows.length > 0;
    if (same) CB.motion.move(list, () => { list.innerHTML = html; }, el => el.dataset.k || '', { selector: '.pa-row[data-k]' });
    else { list.innerHTML = html; if (rows.length) list.setAttribute('data-mo', ''); }
    sizeTable(wide && !!rows.length);
    fitNames();
    const back = key && rowEl(key) && rowEl(key).querySelector('.tp-cr');
    if (back) back.focus({ preventScroll: true }); else if (had) focusList();
  }

  // repoHTML is a repo's label: its name, its files reviewed of all (its files alone where it has none to
  // review; the changes are in its tooltip), what differs from the head (its branch, its base) and its drafts. A click folds it.
  function repoHTML(r, progress, counts, paths) {
    const g = r.group, pr = progress.get(g.repo) || {};
    // its tooltip counts files, as its label does (Z6-15)
    const files = pr.total && paths && paths.length === g.count ? U.repoFiles(counts, paths) : '';
    const tip = `${g.repo || 'Project root'}${g.branch ? ' on ' + g.branch : ''}${g.base ? ', changes against ' + g.base : ''}${files ? `\n${files} file${g.count === 1 ? '' : 's'} reviewed` : ''}${g.dirty ? '\nHas changes not committed' : ''}\nClick to ${r.open ? 'fold' : 'unfold'}`;
    return `<div class="tp-h pa-h cvp-repo" role="button" tabindex="0" data-k="${esc(r.key)}" aria-expanded="${r.open}" title="${esc(tip)}"><span class="cvp-rn">${esc(repoLabel(g.repo))}</span><span class="n">${esc(r.open && paths && paths.length === g.count ? U.repoFiles(counts, paths) : String(g.count || ''))}</span>`
      + (g.branch && g.branch !== shared ? `<span class="cvp-br">${esc(g.branch)}</span>` : '')
      + (g.base && S.changes && g.base !== S.changes.base ? `<span class="cvp-br">vs ${esc(g.base)}</span>` : '')
      + (pr.drafts ? `<span class="cvp-dr" title="${pr.drafts} draft${pr.drafts === 1 ? '' : 's'} not sent yet">${P.cmt(pr.drafts)} draft${pr.drafts === 1 ? '' : 's'}</span>` : '')
      + (r.open ? '' : `<span class="cvp-folded">${plural(g.count, 'file')} folded</span>`) + '</div>';
  }

  // TABLE_HEAD names the table's columns when the pane is maximized (wide), left to right: File,
  // Change, comments (no word), Review (while a row has a word for it: a file part reviewed, "2 of 5
  // changes", or the one the diff viewer shows, "in the editor"; BX-02), Folder.
  const TABLE_HEAD = '<div class="cvp-th" aria-hidden="true"><span class="cvp-tf">File</span><span class="cvp-tc">Change</span><span class="cvp-tm"></span><span class="cvp-tr">Review</span><span class="cvp-tfd">Folder</span></div>';
  const NAME_MIN = 200, NAME_MAX = 480;

  // sizeTable sets the table's File column to its longest name drawn, 200px to 480px (--cv-name),
  // and shows the Review column only while a row has a word for it (data-reviewed).
  function sizeTable(wide) {
    const names = wide ? [...list.querySelectorAll('.cvp-file .cvp-n')] : [];
    const most = names.reduce((w, el) => Math.max(w, el.getBoundingClientRect().width), 0);
    paneEl.style.setProperty('--cv-name', `${Math.ceil(Math.min(NAME_MAX, Math.max(NAME_MIN, most)))}px`);
    paneEl.toggleAttribute('data-reviewed', wide && [...list.querySelectorAll('.cvp-file .cvp-tr')].some(el => el.textContent.trim()));
  }

  // bandHTML is the visual band of the maximized pane (Rule 0.8): the changes reviewed of all as an
  // outcome bar with its label line, and the size of the change by repo on one scale.
  function bandHTML(rows, models) {
    const pg = filesPg(), by = new Map();
    for (const r of rows) if (r.kind === 'file') { const m = models.get(r.key), x = by.get(r.repo) || { adds: 0, dels: 0 }; x.adds += m.adds || 0; x.dels += m.dels || 0; by.set(r.repo, x); }
    const of = Math.max(0, ...[...by.values()].map(x => x.adds + x.dels));
    const parts = [['ok', pg.done, 'files reviewed'], ['open', pg.total - pg.done, 'to review']];
    return `<div class="cvp-band"><div class="cvp-vb"><div class="tp-h pa-h">Reviewed</div>${P.tally(parts) || '<div class="tp-none">No changes to review</div>'}</div>`
      + `<div class="cvp-vb"><div class="tp-h pa-h">Size by repo</div>${[...by].map(([repo, x]) => `<div class="cvp-vr"><span class="cvp-vn">${esc(repoLabel(repo))}</span>${P.diff(x.adds, x.dels, { of, width: 140 })}</div>`).join('')}</div></div>`;
  }

  // fileHTML is a file's row: the glyph of its review (ok once every change is reviewed), its status
  // letter, its name in the one neutral colour with its folder dim after it, its comments' count and
  // its size. Maximized (wide) the row is a table's line: the file, its change-size bar on the list's
  // one scale, its comments, and its review in words ("reviewed", "2 of 5", "in the editor" for the
  // one the diff viewer shows). No code, diff or comment text shows in the pane (D44).
  function fileHTML(r, m, counts, { round, of, wide = false, shown = false, twin = false }) {
    const f = r.file, st = r.deleted || round ? 'none' : U.fileState(counts, f), rc = counts.get(f.path);
    const n = r.mine.length + r.gh.length, drafts = round ? 0 : r.mine.filter(c => c.status === 'draft').length, outdated = round ? 0 : r.mine.filter(c => c.status === 'outdated').length, live = r.mine.length - outdated;
    const cmtTip = round ? (r.mine.length ? `${plural(r.mine.length, 'comment')} sent with these rounds` : '')
      : [live && `${plural(live, 'open comment')}`, drafts && `${drafts} not sent yet`, outdated && `${outdated} outdated`, r.gh.length && `${r.gh.length} unresolved on GitHub`].filter(Boolean).join(', ');
    const tip = `${f.rel} (${m.word}${m.stat ? ', ' + m.stat : ''})${rc ? `\n${rc.done} of ${rc.total} change${rc.total === 1 ? '' : 's'} reviewed` : ''}${cmtTip ? '\n' + cmtTip : ''}${round ? `\n${RU.selText(roundSel())}` : ''}`;
    // a file reviewed whole says so by its tick alone; the column words a part reviewed (Z6-15)
    const word = shown ? 'in the editor' : st !== 'ok' && rc && rc.done ? `${rc.done} of ${rc.total} changes` : '';
    // wide, the folder is the row's last cell, cut at its start so the file's end of the path stays
    const ev = wide ? `<span class="cvp-tc">${m.adds + m.dels ? P.diff(m.adds, m.dels, { of, width: 120 }).replace(/<span class="pa-stat">[^<]*<\/span>$/, `<span class="pa-stat">${esc(m.stat)}</span>`) : ''}</span><span class="cvp-tm">${P.cmt(n)}</span><span class="cvp-tr">${esc(word)}</span>`
        + `<span class="cvp-tfd">${m.dir ? `<bdi dir="ltr">${esc(m.dir)}</bdi>` : ''}</span>`
      : `${P.cmt(n)}${m.stat ? `<span class="pa-stat pa-meta-x">${esc(m.stat)}</span>` : ''}`;
    const nameHTML = name => `<span class="cvp-n">${esc(name)}</span>`; // fitNames cuts the ones the column cannot hold
    return P.row({ id: r.key, st, tip, cls: `cvp-file${r.key === sel ? ' sel' : ''}`, data: { k: r.key, path: r.deleted ? null : f.path, gone: r.deleted ? f.path : null, letter: m.letter },
      glyph: `${P.glyph(st, st === 'ok' ? 'Reviewed' : st === 'open' ? 'Not reviewed yet' : '')}<span class="cvp-l" title="${esc(m.word)}">${m.letter}</span>`,
      html: `${nameHTML(m.name)}${m.dir && !wide ? `<span class="cvp-d pa-meta-x${twin ? ' cvp-twin' : ''}">${esc(m.dir)}</span>` : ''}`, ev });
  }

  // fitNames cuts each name its column cannot hold in the middle (changesutil.cutName), measured in
  // the name's own font so the "…" sits on the head's last letter and the tail starts on a word. The
  // whole name stays the element's text (the part left out is there, not drawn). It runs as the list
  // is drawn and as its width changes.
  function fitNames() {
    for (const el of list.querySelectorAll('.cvp-n')) {
      const name = el.textContent, tx = el.closest('.tp-tx');
      if (el.classList.contains('cut')) { el.classList.remove('cut'); el.textContent = name; }
      if (!tx || !tx.clientWidth) continue;
      // the name comes before its folder: the folder gives way first, and is not drawn at all once
      // it would be a sliver. Only a twin's folder (two files of one name) keeps room, up to a third.
      const dir = el.nextElementSibling;
      if (dir) dir.style.display = '';
      const twin = dir && dir.classList.contains('cvp-twin') ? Math.min(dir.scrollWidth + DIR_GAP, tx.clientWidth / 3) : 0;
      const room = tx.clientWidth - (el.getBoundingClientRect().left - tx.getBoundingClientRect().left) - twin - 2;
      const dirW = dir ? dir.getBoundingClientRect().width : 0; // 0: the tier already keeps it out
      if (dirW && !twin && dirW < DIR_MIN) dir.style.display = 'none';
      if (el.getBoundingClientRect().width <= room + 2) continue;
      if (dirW && !twin) dir.style.display = 'none';
      const cs = getComputedStyle(el), ink = measureIn(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`);
      // cut, then hold the cut to what was drawn: where the canvas measured narrower than the page
      // draws, cut again for less, so the cell never cuts the tail a second time
      for (let i = 0, want = room; i < FIT_TRIES; i++) {
        const [head, mid, tail] = U.cutName(name, want, ink);
        if (!mid) break;
        el.classList.add('cut');
        el.innerHTML = `<span class="h">${esc(head)}</span><span class="m">${esc(mid)}</span><span class="t">${esc(tail)}</span>`;
        const over = el.getBoundingClientRect().width - room;
        if (over <= 0.5) break;
        want -= over + 1;
      }
    }
  }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => fitNames()).observe(list);
  window.addEventListener('resize', () => fitNames());

  const rowEl = key => list.querySelector(`.pa-row[data-k="${CSS.escape(key)}"]`);
  const rowOf = el => (el ? rows.find(x => x.key === el.dataset.k) : null);

  // select picks a row without opening it (the review tab moving to its file, J / K).
  function select(key, scroll) {
    sel = key;
    for (const el of list.querySelectorAll('.pa-row')) el.classList.toggle('sel', el.dataset.k === key);
    if (scroll) reveal(rowEl(key), list);
  }

  // toggle folds or unfolds a repo; a selection inside a folded repo is dropped.
  function toggle(key) {
    const set = collapsed();
    if (set.has(key)) set.delete(key);
    else { set.add(key); if (rows.some(r => r.key === sel && r.parent === key)) sel = null; }
    render();
  }

  function collapseAll() {
    const set = collapsed();
    for (const g of groups) set.add('r:' + g.repo);
    sel = null;
    render();
  }

  // openChange shows a changed file's diff against the base at its first difference, like a click in
  // IntelliJ's Commit window: in the one reusable review preview tab (groups.js, review.js), which
  // shows a deleted file's base version beside an empty side.
  function openChange(path, focus, push = true) {
    return CB.groups.open(path, { kind: 'review', preview: true, focus, push }).catch(() => {});
  }

  // openFile goes to a file row's place in the editor: while the Commented chip filters the list, its
  // first comment, a review comment in its review tab or a GitHub thread as the PRs tab goes to it;
  // else its diff.
  function openFile(r, focus, push = true) {
    if (filtering && r.first && r.first.id) openComment(r.file.path, r.first.id, focus);
    else if (filtering && r.first && r.first.github) CB.prs.open(r.first.github);
    else openChange(r.file.path, focus, push);
  }

  // openRow is a click or Enter on a file row (D44): its diff in the editor's preview tab, the pane
  // back in its slot when it was maximized. The row picked is the file the diff viewer shows.
  function openRow(r, focus) {
    if (!r || r.kind !== 'file') return;
    select(r.key);
    CB.pane.reveal(() => openFile(r, focus));
  }

  // setFileReviewed marks every change of a row's file as reviewed, or clears them when all are.
  function toggleReviewedOf(key) {
    const paths = new Set(wbutil.filesUnder(groups, key));
    const keys = S.chgStops.filter(st => paths.has(st.path)).map(st => st.key);
    if (keys.length) setReviewed(keys, keys.some(k => !S.reviewed.has(k)));
  }
  const toggleReviewedSel = () => { const at = list.querySelector('.pa-row:focus-within') || (sel && rowEl(sel)); if (at) toggleReviewedOf(at.dataset.k); };

  // offRow is a menu row that cannot run now: disabled, why its second line and its tooltip
  const offRow = (label, why) => ({ html: `<span class="mcheck"></span><span>${esc(label)}</span><span class="msub">${esc(why)}</span>`, title: why, disabled: true });

  // rowMenu are a file row's actions: its right click.
  function rowMenu(r) {
    if (!r || r.kind !== 'file') return null;
    const item = (label, action) => ({ html: `<span class="mcheck"></span><span>${label}</span>`, action });
    const rc = U.fileCounts(S.chgStops, S.reviewed).get(r.file.path), items = [item(r.deleted ? 'Open base' : 'Open diff', () => openChange(r.file.path, true))];
    // each row keeps its place, off with why its second line (w127b: a menu row is never left out by state)
    items.push(r.deleted ? offRow('Open file', 'The file was deleted') : item('Open file', () => { CB.groups.open(r.file.path, { focus: true }).catch(() => {}); }));
    items.push(!rc ? offRow('Mark as reviewed', 'No changes to mark in it') : roundShown() ? offRow('Mark as reviewed', 'Not while a round\'s changes show')
      : item(rc.done === rc.total ? 'Mark as not reviewed' : 'Mark as reviewed', () => toggleReviewedOf(r.key)));
    items.push(r.first ? item('Go to its first comment', () => { if (r.first.id) openComment(r.file.path, r.first.id, true); else CB.prs.open(r.first.github); }) : offRow('Go to its first comment', 'No comments on it'));
    items.push('sep', item('Copy path', () => { copyText(r.file.rel, 'the path'); }));
    return items;
  }

  // headMenu is the menu of the pane head's name: the branch to compare with, the diff of rounds.
  function openHeadMenu(anchor) {
    if (!S.pid) return;
    const item = (label, action) => ({ html: `<span class="mcheck"></span><span>${label}</span>`, action });
    showMenu(anchor, [item('Compare with another branch…', () => { setTimeout(() => openBaseMenu(anchor), 0); }), ...roundItems()]);
  }

  // slotMenu are the pane's actions in its slot head's ⋯ (dock.js), above the layout's: Refresh,
  // folding, Pull in latest main…, Break up changes…, Reword reviewer drafts… and the review marks.
  function slotMenu() {
    const item = (label, action) => ({ html: `<span class="mcheck"></span><span>${label}</span>`, action });
    const items = [item('Refresh', () => { refresh(); }), item('Expand all', () => { collapsed().clear(); render(); }), item('Collapse all', () => collapseAll())];
    const ws = pullSpace();
    if (ws && pullable(ws.path)) items.push('sep', item('Pull in latest main…', () => { pullDialog(ws.path); }));
    if (CB.breakup) items.push('sep', CB.breakup.offered() ? item('Break up changes…', () => { CB.breakup.open(); }) : offRow('Break up changes…', 'Nothing to break up here'));
    if (CB.reviews && CB.reviews.available()) items.push('sep', CB.reviews.rewordCount() ? item('Reword reviewer drafts…', () => { CB.reviews.rewordDrafts(); }) : offRow('Reword reviewer drafts…', 'No reviewer drafts to reword'));
    const mine = new Set(S.chgStops.map(st => st.key));
    items.push('sep', S.reviewList.some(k => mine.has(k)) ? item('Clear all review marks', () => setReviewed([...mine], false)) : offRow('Clear all review marks', 'No review marks'));
    return items;
  }
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('changes', (at, layout) => {
    if (!changesOn() || !S.pid) return false;
    showMenu(at, [...slotMenu(), 'sep', ...layout]);
    return true;
  });

  // setScope switches between All (against the base branch) and Not committed (against HEAD). Both
  // live in the base the head's menu picks; All returns to the base picked before.
  function setScope(local) {
    if (!S.pid || (S.base === 'HEAD') === local) return;
    if (local) { allBase.set(S.pid, S.base); S.base = 'HEAD'; }
    else S.base = allBase.get(S.pid) || '';
    store.set('base.' + S.pid, S.base);
    render();
    refresh();
  }

  // refresh reads the changes again; fresh false (the pane shown) joins a read already out
  async function refresh({ fresh = true } = {}) {
    if (!S.pid) return;
    const rd = roundShown();
    if (rd) loadRound(rd.ws, rd.sel, true);
    busy++; CB.pane.busy(paneEl, !!S.changes);
    try { await loadChanges({ fresh }); } finally { if (--busy === 0) CB.pane.busy(paneEl, false); }
  }

  // ---- events

  $('#toolstrip').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.view) showView(view === b.dataset.view ? '' : b.dataset.view, { focus: view !== b.dataset.view });
  });

  for (const el of [topEl, tabsEl]) el.addEventListener('click', e => {
    const head = e.target.closest('[data-pa="cv-head"]'), tab = e.target.closest('[data-cv-tab]');
    if (head) openHeadMenu(head);
    else if (tab) setScope(tab.dataset.cvTab === 'local');
  });
  // ---- the foot (r28, W115): in a ticket's own workspace till its work ships, one button that opens
  // Send round here, worded for what it would do (reviewutil.reviewFoot): send the drafts, approve and
  // have the agent open draft PRs, or submit once PRs are open; off, with the reason beside it, while
  // it cannot go: before the hand-off (with Ask for hand-off when the agent is idle), and while the
  // agent or its helpers work, which the spinner button beside it lists. It never leaves the workspace.
  function footOf(root) {
    const RV = CB.reviews, st = root && RV && RV.available() ? RV.state(root) : null;
    if (!st || !st.key || reviewSpace(root)) return null;
    const data = CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null;
    const t = data ? (data.tickets || []).find(x => x && x.key === st.key) : null;
    const C = typeof commentsutil !== 'undefined' ? commentsutil : null, drafts = C ? C.counts(st.comments).in : 0;
    const writing = CB.docComments && typeof CB.docComments.writing === 'function' ? CB.docComments.writing(st.key).length : 0;
    const item = CB.inventory && typeof steputil !== 'undefined' ? CB.inventory.get(root) : null;
    return R.reviewFoot({
      ticket: true, status: String((t && t.status) || ''), shipped: R.shippedOf(t), prs: t ? (t.repos || []).filter(r => r && r.pr && r.pr.url).length : 0,
      going: drafts && C ? C.going(st.comments, st).all : 0, next: R.nextRound(st).n, rounds: st.rounds,
      now: item ? steputil.roundNow(item) : null, queued: R.queuedRounds(st).map(r => r.n), helpers: item ? steputil.blockersOf(item) : [], idle: !!item && steputil.agentIdleOf(item),
      sending: ((RV.sending && RV.sending(root)) || {}).round || 0, stranded: R.stranded(st), early: !!st.beforeHandoff, earlyWhy: st.beforeHandoff ? R.approveWait(st.key, t && t.status) : '', writing,
    });
  }
  let footShown = '';
  // footLabel is the foot button's label as it fits the foot (Z7-25): whole, else without what it
  // adds after its " · " (changesutil.shortFoot), the whole label in its tooltip.
  let footCanvas = null;
  function footLabel(label) {
    const btn = footEl.querySelector('.cm-submit-btn'), room = footEl.clientWidth;
    if (!btn || !room) return label;
    const cs = getComputedStyle(btn), ctx = (footCanvas = footCanvas || document.createElement('canvas')).getContext('2d');
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const wrap = footEl.querySelector('.cm-submit'), ws = wrap ? getComputedStyle(wrap) : null, inset = ws ? parseFloat(ws.paddingLeft) + parseFloat(ws.paddingRight) : 0;
    return ctx.measureText(label).width + pad <= room - inset ? label : U.shortFoot(label);
  }
  // the label refit on the next frame: a redraw inside the observer's delivery can change the foot's
  // height (a reason gone since the last draw), resizing the list beside it after its observers were
  // told, the loop error (w132e)
  if (typeof ResizeObserver === 'function') { let fitting = 0; new ResizeObserver(() => { if (footShown && !fitting) fitting = requestAnimationFrame(() => { fitting = 0; if (footShown) paintFoot(); }); }).observe(footEl); }
  // helpersBtn is the foot's helper button (bg-hold-approve): beside Approve while the session's
  // helpers would hold a round, a neutral spinner named for them; a click lists them (helpersPop).
  const helpersBtn = hs => {
    const label = R.helpersLabel(hs);
    return `<button type="button" class="cm-helpers" data-act="cv-helpers" data-spins aria-haspopup="dialog" aria-expanded="false" aria-label="${esc(label)}" title="${esc(label)}"><span class="ld-spin" aria-hidden="true"></span></button>`;
  };
  // sendNowBtn is the foot's Send now while a round waits for the session's helpers, or, approved
  // anyway, for its turn (its tooltip, tip, says which): it goes now, the
  // way out when a helper hangs
  const sendNowBtn = (n, tip) => `<button type="button" class="cm-sendnow" data-act="cv-sendnow" data-round="${n}" title="${esc(tip)}">Send now</button>`;
  // ASK_BTN is the foot's Ask for hand-off, by why Approve is off while the agent, idle, has handed
  // nothing off for review yet (askHandoff)
  const ASK_BTN = '<button type="button" class="cm-ask" data-act="cv-ask-handoff" title="Sends the agent one line asking it to hand off for review (5 s to undo)">Ask for hand-off</button>';
  let footHelpers = [], footAnyway = '';
  function paintFoot() {
    const root = CB.reviews && CB.reviews.workspace(), f0 = changesOn() && root ? footOf(root) : null;
    const short = f0 ? footLabel(f0.label) : '', f = f0 && { ...f0, label: short, tip: short === f0.label ? f0.tip : `${f0.label}\n${f0.tip}` };
    const hs = (f && f.helpers) || [];
    footHelpers = hs;
    footAnyway = (f && f.anyway) || '';
    const html = f ? `<div class="cm-submit" title="${esc(f.tip)}"><button class="cm-submit-btn" data-act="cv-submit" data-verdict="${esc(f.verdict)}"${f.act === 'start' ? ` data-start="${f.round}"` : ''}${f.why ? ' disabled' : ''} title="${esc(f.tip)}">${esc(f.label)}</button>`
      + `${hs.length ? helpersBtn(hs) : ''}${f.sendNow ? sendNowBtn(f.sendNow, f.sendNowTip) : ''}${f.why ? `<span class="cm-submit-why">${esc(f.why)}</span>` : ''}${f.ask ? ASK_BTN : ''}</div>` : '';
    if (html === footShown) return;
    footShown = html;
    const M = CB.motion, btn = footEl.querySelector('.cm-submit-btn');
    if (!f || !btn || !M) {
      footEl.innerHTML = html;
      footEl.classList.toggle('hidden', !html);
      helpersPopSync();
      return;
    }
    // MO-flows-5: the button stays (Send round → Sending → sent → Approve): its label cross-fades
    // while its width eases to the new one, and the reason beside it comes or goes
    const wrap = btn.parentElement;
    wrap.title = f.tip;
    btn.title = f.tip;
    btn.dataset.verdict = f.verdict;
    if (f.act === 'start') btn.dataset.start = f.round; else delete btn.dataset.start;
    btn.disabled = !!f.why;
    M.text(btn, f.label, { was: btn.textContent });
    // the helper button comes with the first helper and fades out once the last ends (no fade under
    // reduced motion, motion.js), taking no room while none runs
    const hb = wrap.querySelector('.cm-helpers:not(.mo-ghost)');
    if (hs.length && hb) { const label = R.helpersLabel(hs); hb.setAttribute('aria-label', label); hb.title = label; }
    else if (hs.length) M.enter(btn.insertAdjacentElement('afterend', Object.assign(document.createElement('template'), { innerHTML: helpersBtn(hs) }).content.firstElementChild), { axis: 'x', dy: 0 });
    else if (hb) M.leave(hb, null, { axis: 'x', dy: 0 });
    const sn = wrap.querySelector('.cm-sendnow:not(.mo-ghost)');
    if (f.sendNow && sn) Object.assign(sn, { title: f.sendNowTip }).dataset.round = f.sendNow;
    else if (f.sendNow) M.enter((wrap.querySelector('.cm-helpers:not(.mo-ghost)') || btn).insertAdjacentElement('afterend', Object.assign(document.createElement('template'), { innerHTML: sendNowBtn(f.sendNow, f.sendNowTip) }).content.firstElementChild), { axis: 'x', dy: 0 });
    else if (sn) M.leave(sn, null, { axis: 'x', dy: 0 });
    const why = wrap.querySelector('.cm-submit-why:not(.mo-ghost)');
    if (f.why && why) M.text(why, f.why, { box: null, was: why.textContent });
    else if (f.why) M.enter(wrap.appendChild(Object.assign(document.createElement('span'), { className: 'cm-submit-why', textContent: f.why })), { axis: 'x', dy: 0 });
    else if (why) M.leave(why, null, { axis: 'x', dy: 0 });
    const ask = wrap.querySelector('.cm-ask:not(.mo-ghost)');
    if (f.ask && !ask) M.enter(wrap.appendChild(Object.assign(document.createElement('template'), { innerHTML: ASK_BTN }).content.firstElementChild), { axis: 'x', dy: 0 });
    else if (!f.ask && ask) M.leave(ask, null, { axis: 'x', dy: 0 });
    helpersPopSync();
  }
  // helpersPop lists the helpers the foot's helper button stands for: each one's name, kind and how
  // long it has run, where known, and how long it has been quiet once that is a while (a stuck one
  // shows). It is a dialog by the button; Esc or a click outside closes it, the keyboard going back
  // to the button; it follows the list as it changes and closes with the last, and stays by the
  // button the foot shows, drawn anew or moved by a resize. While helpers hold Approve, its Approve
  // anyway… (Submit anyway… on a ticket with PRs) opens the Approve dialog, which is the confirm
  // (bghold-escape).
  let helpPop = null;
  function helpersRowsHTML(hs) {
    return `<div class="cv-help-title">${esc(R.helpersLabel(hs))}</div><ul class="cv-help-list">` + R.helperRows(hs).map(h =>
      `<li class="cv-help-row"><span class="cv-help-name">${esc(h.name)}</span><span class="cv-help-kind">${esc(h.kind)}</span>${h.ran ? `<span class="cv-help-ran">${esc(h.ran)}</span>` : ''}${h.quiet ? `<span class="cv-help-quiet">${esc(h.quiet)}</span>` : ''}</li>`).join('') + '</ul>'
      + (footAnyway ? `<div class="cv-help-foot"><button type="button" class="btn cv-help-anyway" data-act="cv-anyway">${esc(footAnyway)}</button></div>` : '');
  }
  // approveAnyway opens the Approve dialog from the helper list, past the helpers still working
  function approveAnyway() {
    const hs = footHelpers.filter(h => h && h.kind !== 'session'), b = footEl.querySelector('.cm-submit-btn');
    closeHelpersPop();
    submitDialog(CB.reviews.workspace(), { verdict: (b && b.dataset.verdict) || '', anyway: hs });
  }
  function helpersPop(from) {
    if (helpPop) { closeHelpersPop(); return; }
    const pop = document.createElement('div');
    pop.className = 'cv-help-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', R.helpersLabel(footHelpers));
    pop.tabIndex = -1;
    pop.innerHTML = helpersRowsHTML(footHelpers);
    pop.addEventListener('click', e => { if (e.target.closest('[data-act="cv-anyway"]')) approveAnyway(); });
    document.body.appendChild(pop);
    const onDown = e => { if (helpPop && !pop.contains(e.target) && !helpPop.from.contains(e.target)) closeHelpersPop(); };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeHelpersPop(true); } };
    const onResize = () => placeHelpersPop();
    addEventListener('mousedown', onDown, true);
    addEventListener('keydown', onKey, true);
    addEventListener('resize', onResize);
    helpPop = { el: pop, from, onDown, onKey, onResize };
    placeHelpersPop();
    from.setAttribute('aria-expanded', 'true');
    if (CB.motion) CB.motion.enter(pop, { grow: false, dy: 4 });
    pop.focus({ preventScroll: true });
  }
  // placeHelpersPop puts the open list above its button, or below it where there is no room above,
  // inside the window
  function placeHelpersPop() {
    if (!helpPop) return;
    const pop = helpPop.el, r = helpPop.from.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    const top = r.top - 6 - h >= 8 ? r.top - 6 - h : r.bottom + 6;
    pop.style.left = Math.round(Math.max(8, Math.min(r.left, innerWidth - w - 8))) + 'px';
    pop.style.top = Math.round(Math.max(8, Math.min(top, innerHeight - h - 8))) + 'px';
  }
  function closeHelpersPop(back = false) {
    const p = helpPop;
    if (!p) return;
    helpPop = null;
    removeEventListener('mousedown', p.onDown, true);
    removeEventListener('keydown', p.onKey, true);
    removeEventListener('resize', p.onResize);
    if (CB.motion) CB.motion.dismiss(p.el, { dy: 4, drop: ['cv-help-pop'] });
    p.el.remove();
    const btn = footEl.querySelector('.cm-helpers:not(.mo-ghost)') || p.from;
    if (btn && btn.isConnected) { btn.setAttribute('aria-expanded', 'false'); if (back) btn.focus({ preventScroll: true }); }
  }
  // helpersPopSync keeps an open list as the helpers change, by the button the foot now shows (one
  // drawn anew says it is expanded), and closes it once none is left.
  function helpersPopSync() {
    if (!helpPop) return;
    const b = footEl.querySelector('.cm-helpers:not(.mo-ghost)');
    if (!footHelpers.length || !b) { closeHelpersPop(); return; }
    helpPop.el.setAttribute('aria-label', R.helpersLabel(footHelpers));
    helpPop.el.innerHTML = helpersRowsHTML(footHelpers);
    helpPop.from = b;
    b.setAttribute('aria-expanded', 'true');
    placeHelpersPop();
  }
  footEl.addEventListener('click', e => {
    const h = e.target.closest('[data-act="cv-helpers"]');
    if (h) { helpersPop(h); return; }
    const ak = e.target.closest('[data-act="cv-ask-handoff"]');
    if (ak) { askHandoff(CB.reviews.workspace()); return; }
    const sn = e.target.closest('[data-act="cv-sendnow"]');
    if (sn) { if (!sn.disabled) sendNow(CB.reviews.workspace(), +sn.dataset.round); return; }
    const b = e.target.closest('[data-act="cv-submit"]');
    if (!b || b.disabled) return;
    if (b.dataset.start) { b.disabled = true; sendNow(CB.reviews.workspace(), +b.dataset.start).finally(() => { footShown = ''; paintFoot(); }); return; }
    submitDialog(CB.reviews.workspace(), { verdict: b.dataset.verdict || '' });
  });
  for (const ev of ['reviews', 'dashboard', 'round-sent', 'primary', 'workspace']) CB.on(ev, () => queueMicrotask(paintFoot));
  // a comment box opened, saved or dropped moves the focus: the foot's "being written" follows it,
  // and the header's primary, told by cb:primary when the count of comments being written changes
  let footFrame = 0, writingWas = 0;
  const writingNow = () => {
    const RV = CB.reviews, ws = RV && RV.available() ? RV.workspace() : '', st = ws ? RV.state(ws) : null;
    return st && st.key && CB.docComments && typeof CB.docComments.writing === 'function' ? CB.docComments.writing(st.key).length : 0;
  };
  const footDraw = () => {
    paintFoot();
    const n = writingNow();
    if (n !== writingWas) { writingWas = n; CB.emit('primary', { id: 'writing' }); }
  };
  const foot = CB.draws ? CB.draws.surface('changes-foot', footDraw) : null;
  const footSoon = () => {
    if (foot) { foot.mark(); return; }
    if (!footFrame) footFrame = requestAnimationFrame(() => { footFrame = 0; footDraw(); });
  };
  document.addEventListener('focusin', footSoon);
  document.addEventListener('focusout', footSoon);

  notesEl.addEventListener('click', e => {
    const b = e.target.closest('[data-pa]');
    if (!b) return;
    if (b.dataset.pa === 'cv-rdclear') setRound(curWs(), null);
    else if (b.dataset.pa === 'cv-retry' || b.dataset.pa === 'retry') refresh();
  });
  for (const b of pullButtons()) b.addEventListener('click', () => { const ws = pullSpace(); if (ws) pullDialog(ws.path); });
  CB.pane.bar(paneEl, { attr: 'data-cv-fc', filter: setChip });

  // The open row's own buttons, its comments, and a repo's label, which folds it.
  list.addEventListener('click', e => {
    if (e.target.closest('.pa-still [data-pa="retry"]')) { refresh(); return; }
    const repo = e.target.closest('.cvp-repo');
    if (repo) { toggle(repo.dataset.k); return; }
    if (e.target.closest('[data-pa="cv-all"]')) { setChip('all'); return; }
    const r = rowOf(e.target.closest('.pa-row'));
    if (!r) return;
  });
  list.addEventListener('dblclick', e => {
    const r = rowOf(e.target.closest('.pa-row'));
    // a double click keeps the diff's tab open, as on the tab itself: the next row gets a new preview
    if (r && r.kind === 'file' && e.target.closest('[data-pa="row"]')) CB.pane.reveal(() => (filtering && r.first ? openFile(r, true, false) : openChange(r.file.path, true, false).then(() => CB.groups.keepActive())));
  });
  // Space ticks the row as reviewed and O shows it in the editor, before the shared row's keys.
  list.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.target.closest('input, textarea')) return;
    const el = e.target.closest('.pa-row'), r = rowOf(el);
    if (!r || r.kind !== 'file') return;
    if (e.key === ' ' && !e.target.closest('button:not([data-pa="row"])')) { e.preventDefault(); toggleReviewedOf(r.key); }
    else if (e.key === 'o' || e.key === 'O') { e.preventDefault(); openRow(r, true); }
  });
  // The shared row (pane.js): a click or Enter opens a file's diff in the editor; J / K move and the
  // diff follows; Esc shows every file again, then leaves the key to the app, which takes the
  // keyboard to the editor; [ ] step the tabs; a right click is the row's menu.
  // a repo's label is a button to the keyboard too: the arrows reach it, Enter or Space folds it, and
  // the focus stays on it through the redraw
  list.addEventListener('keydown', e => {
    const repo = e.target.matches && e.target.matches('.cvp-repo') ? e.target : null;
    if (!repo || (e.key !== 'Enter' && e.key !== ' ') || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    const k = repo.dataset.k;
    toggle(k);
    const again = list.querySelector(`.cvp-repo[data-k="${CSS.escape(k)}"]`);
    if (again) again.focus({ preventScroll: true });
  });
  // The list is one Tab stop, on its files (J / K step file to file, the diff following). A repo's
  // label is beside them: ← from a file goes to its repo's label, ↓ or → from a label to its first
  // file (the next label where it is folded), ↑ to the file or label before it. With every repo
  // folded the first label is the stop.
  const labels = () => [...list.querySelectorAll('.cvp-repo')];
  const lines = () => [...list.querySelectorAll('.pa-row > .tp-cr, .cvp-repo')].filter(el => el.offsetParent !== null && !el.closest('.mo-ghost'));
  const repoStops = () => { const files = !!list.querySelector('.pa-row'); labels().forEach((l, i) => { const t = !files && i === 0 ? 0 : -1; if (l.tabIndex !== t) l.tabIndex = t; }); };
  new MutationObserver(repoStops).observe(list, { childList: true, subtree: true });
  repoStops();
  list.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const label = e.target.matches && e.target.matches('.cvp-repo') ? e.target : null, file = !label && e.target.closest ? e.target.closest('.pa-row > .tp-cr') : null;
    const all = lines(), at = all.indexOf(label || file);
    const to = file && e.key === 'ArrowLeft' ? all.slice(0, at).reverse().find(el => el.matches('.cvp-repo'))
      : label && (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'j') ? all[at + 1]
        : label && (e.key === 'ArrowUp' || e.key === 'k') ? all[at - 1] : null;
    if (!to) return;
    e.preventDefault();
    e.stopPropagation();
    to.focus({ preventScroll: true });
    to.scrollIntoView({ block: 'nearest' });
  });
  CB.pane.rows(list, {
    row: '.pa-row',
    open: (el, e) => openRow(rowOf(el), e.type === 'keydown'),
    select: el => {
      const r = rowOf(el);
      select(el.dataset.k);
      if (r && r.kind === 'file') openFile(r, false, false); // the diff viewer follows J / K
    },
    close: () => {
      if (!$('#menu').classList.contains('hidden')) return false;
      if (chipOf() !== 'all') { setChip('all'); return true; }
      return false;
    },
    menu: el => rowMenu(rowOf(el)),
    tab: () => setScope(S.base !== 'HEAD'),
  });

  // the collapsed line (pa-scale): "2 of 10 reviewed"
  CB.pane.summary('changes', () => (S.pid && S.changes ? U.summaryLine(filesPg()) : ''));

  // the working changes read again (a save, a commit, a switch's read landing) read a diff of rounds up
  // to now again; the kept list a switch draws while its read is out does not
  // events mark the list, drawn once a frame (CB.draws, perf r33)
  const drawn = CB.draws ? CB.draws.surface('changes', () => render()) : { mark: () => render() };
  CB.on('changes', () => { const rd = S.pid ? roundShown() : null; if (rd && !rd.sel.to && rd.read.at && !changesOut()) loadRound(rd.ws, rd.sel, true); drawn.mark(); });
  CB.on('project', () => { sel = null; drawn.mark(); });
  // The list follows the review tab: a review tab moving to another file (its own arrows, F7 into the
  // next file) or brought to the front selects that file's row, without taking the focus
  const followReview = path => {
    if (!path || !changesOn()) return;
    const r = rows.find(x => x.kind === 'file' && x.file && x.file.path === path);
    if (r && r.key !== sel) select(r.key, true);
  };
  const editorShows = path => { if (path === inEditor) return; inEditor = path; if (tierNow() === 'wide') render(); };
  CB.on('review', d => { if (d && d.path) editorShows(d.path); followReview(d && d.path); });
  CB.on('active', d => { editorShows(d && d.kind === 'review' && d.path ? d.path : ''); if (d && d.kind === 'review') followReview(d.path); });
  CB.on('workspace', render);
  CB.on('reviews', d => { if (d && (d.off || !CB.reviews || d.workspace === CB.reviews.workspace())) render(); });
  CB.on('pr-feedback', d => { if (d && CB.ws && CB.ws.active() && d.workspace === CB.ws.active().path) render(); }); // the GitHub threads on its files
  // The root repo's branch arrives with the status; it names the root group on an older backend
  CB.on('status', () => {
    const b = (S.status && S.status.branch) || '';
    if (b !== rootBranch) { rootBranch = b; if (S.changes && !S.changes.repos) render(); }
  });
  // An agent in this workspace finished working: its edits are in. Without a project, the reason
  // shown may have changed (its ticket session exited, say). The board also tells of the rounds the
  // dispatcher sent meanwhile: a review whose queue changed there is asked for again.
  CB.on('dashboard', d => {
    const p = proj();
    if (!p) { if (!S.pid) render(); return; }
    const data = d && d.data !== undefined ? d.data : d;
    const sessions = wbutil.sessionsOf(data, { path: p.path, key: wbutil.spaceKey(p.path) });
    const { states, done } = wbutil.finishedWork(watched.pid === p.id ? watched.states : new Map(), sessions);
    watched = { pid: p.id, states };
    if (done) refresh();
    const card = data && Array.isArray(data.tickets) ? data.tickets.find(t => t && t.space && t.space.path === p.path) : null;
    const st = reviewState();
    if (card && st && st.workspace === p.path && String((card.review && card.review.queued) || []) !== String(R.queuedRounds(st).map(r => r.n))) {
      CB.reviews.load(p.path, { maxAge: 2000 }).catch(() => {});
    }
  });
  addEventListener('focus', () => { if (changesOn()) refresh(); });

  const alt = (e, code) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === code && !document.querySelector('.modal');
  CB.chords.push(
    { match: e => alt(e, 'Digit1'), run: () => toggleView('project') },
    { match: e => alt(e, 'Digit0'), run: () => toggleView('changes') },
    // The project tree has to show before it can reveal the open file
    { match: e => alt(e, 'F1'), run: () => { if (!viewOn('project')) showView('project'); locateInTree(); } },
    { match: e => list.contains(document.activeElement) && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && /^[xy]$/i.test(e.key), run: toggleReviewedSel },
  );
  CB.help.push(['Alt+0', 'Changes view: the changed files by repo (again: hide the sidebar)'], ['Enter or a click in the Changes view', 'Open the file\'s diff in the editor (O too; J / K move and the diff follows)'],
    ['Space, X or Y in the Changes view', 'Mark the picked file as reviewed (again to clear)'],
    ['Esc in the Changes view', 'Show every file again, then back to the editor']);
  // CB.views: the sidebar's views, for the palette: show(view, {focus}) ('' hides the sidebar; a view
  // docked away shows in its slot), toggle(view) as Alt+1 and Alt+0 do, current() the one the
  // sidebar shows, shown(view) whether a view shows, wherever it is docked.
  CB.views = { show: showView, toggle: toggleView, current: () => view, shown: viewOn };
  // CB.commentsFilter: the Commented chip, for the palette: offered() while a changed file of the
  // project shown has comments, on() whether the list shows those files alone, toggle() as a click on
  // the chip does, showing the Changes view first.
  CB.commentsFilter = {
    offered: () => !!S.pid && listed().files > 0,
    on: () => filtering,
    toggle: () => { if (!changesOn()) showView('changes'); setChip(filtering ? 'all' : 'commented'); },
  };

  // ---- the review loop: Submit Review… and CB.reviewMode

  // copyText puts text on the clipboard the way the editor menus do.
  function copyText(text, what) {
    if (CB.actions && typeof CB.actions.copyText === 'function') return CB.actions.copyText(text, what);
    return navigator.clipboard.writeText(text).then(() => toast('Copied ' + what), () => toast(text, 8000));
  }

  // submitDialog hands the review of a workspace (its directory, the current one by default) back to
  // its agent (POST /api/reviews/submit): a summary, the verdict (Request changes, which sends the
  // open comments for the agent to research, implement and verify again, the default while comments
  // are open in what it covers, opened for a repo, or before the ticket's work is handed off; Approve,
  // which in a ticket workspace has it commit and open or update draft PRs, and waits for the hand-off),
  // what the round covers (in a ticket's workspace, a round asking for changes covers the kinds of
  // feedback checked, each with its counts, every kind holding your feedback checked to begin with,
  // and under Code all of it, a repo, the one it opened for with repo, or files picked by repo; an
  // approval, everything, a repo or files picked; the repos and files of the current workspace only,
  // which the Changes view knows), for a ticket's approval how the commits it has on each branch take
  // its changes, what goes with it and what is left out, then how it went: sent to its session,
  // queued until the agent can take it (with Send Now, or Copy Answer for a session waiting at its
  // gate), or why not with Retry and Copy Prompt. An approval of everything while rounds have not
  // reached the agent asks first, then goes with force. While a comment on the ticket's documents or
  // captures is being written (CB.docComments.writing), it does not open: that box takes the keyboard,
  // to be saved or cancelled first. Opened by Approve anyway (anyway: the helpers still working), it
  // says who still works on top, and the round goes past them (pastHelpers), though not past a turn
  // at work (bghold-escape).
  async function submitDialog(root, { repo = null, verdict: asked = '', anyway = null } = {}) {
    const RV = CB.reviews;
    root = root || (RV && RV.workspace());
    if (!RV || !RV.available() || !root) { toast('Reviews are not available here'); return; }
    if (reviewSpace(root)) { await openPublish(root); return; }
    let st = RV.state(root);
    try { st = await RV.load(root, { maxAge: 3000 }); } catch (err) { if (!st) { CB.notify.fail({ text: 'Cannot load the review: ' + err.message }); return; } }
    // a comment still being written on the ticket's documents or captures would not go with the round:
    // it is saved or cancelled first, as a review tab asks of its own
    const writing = st && st.key && CB.docComments ? CB.docComments.writing(st.key) : [];
    if (writing.length) {
      const names = [...new Set(writing.map(w => w.name))], on = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
      toast(`Save or cancel ${writing.length === 1 ? 'the comment' : `the ${writing.length} comments`} being written on ${on} first: a round sends the comments saved`, 6000);
      writing[0].focus();
      return;
    }
    const here = root === RV.workspace() && S.changes && !S.changes.indexing;
    const gs = here ? wbutil.groupChanges(S.changes, repoHints()) : [], infos = here && Array.isArray(S.changes.repos) ? S.changes.repos : [];
    const dirs = gs.map(g => g.repo), repoAt = rel => R.repoOf(rel, dirs), opened = here ? repo : null;
    const choicesFor = (approve, keep) => R.scopeChoices(st, gs, { reviewed: path => fileReview(S.chgStops, path, S.reviewed) === 'all', repo: keep, approve, unseen: !here });
    // a ticket's review has kinds of feedback, each offered while it holds something (avail), Code
    // also while the dialog cannot see the changes (unseen); its work not handed off yet
    // (beforeHandoff), Approve waits, as it commits and opens draft PRs
    const kinded = !!(st && st.key), every = choicesFor(false, opened), avail = kinded ? every.avail : new Set([R.KIND_CODE]);
    const choice = R.scopeStart(every, { repo: opened, kinded });
    const ticket = kinded && CB.dash && typeof CB.dash.data === 'function' && CB.dash.data() ? (CB.dash.data().tickets || []).find(x => x && x.key === st.key) : null;
    const early = kinded && !!st.beforeHandoff;
    const earlyWhy = early ? R.approveWait(st.key, ticket && ticket.status) : '';
    const plan = R.submitPlan(st, { scope: R.scopeOf(choice, { avail }), repoAt });
    document.querySelector('.modal.rv-submit')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal rv-submit';
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    const anywayText = anyway ? R.anywayLine(anyway) : '';
    m.innerHTML = `<div class="form"><h2>Send round</h2>${anywayText ? `<div class="wm-hint rs-anyway" role="note">${esc(anywayText)}</div>` : ''}<div class="dc-title hidden"></div><div class="wm-hint rs-merged hidden"></div>
      <div class="rs-verdicts" role="radiogroup" aria-label="Verdict">
        <label class="rs-v"><input class="seg-in" type="radio" name="rs-verdict" value="${R.VERDICT_CHANGES}"><span><b>Request changes</b><span class="rs-note">The agent reworks, verifies and asks for another review.</span></span></label>
        <label class="rs-v"><input class="seg-in" type="radio" name="rs-verdict" value="${R.VERDICT_APPROVE}"><span><b>Approve</b><span class="rs-note">${plan.key ? 'The agent commits and opens draft PRs, or updates them.' : 'Resolves the comments it covers; outside a ticket no agent is told.'}</span></span></label>
      </div>
      <div class="wm-hint rs-vhint"></div>
      <div class="wm-lbl" id="rsSummaryLabel">Summary<span class="wm-r">optional · Markdown</span></div>
      <textarea class="rs-summary" rows="3" spellcheck="true" aria-labelledby="rsSummaryLabel" placeholder="Overall feedback for the agent"></textarea>
      <div class="rs-scope"><div class="wm-lbl">Covers</div><div class="rs-kinds hidden"></div><div class="rs-code"><div class="rs-scopes"></div><div class="rs-files hidden"></div></div></div>
      <div class="rs-update hidden"><div class="wm-lbl" title="Amend folds the changes into the existing commit and force-pushes with --force-with-lease; Follow-up adds a commit and pushes normally.">Commits already on the branch</div><div class="rs-urows"></div></div>
      <details class="wm-disc rs-details"><summary>${CB.icon ? CB.icon('chevron-right', 12) : ''}<span>Details</span><span class="wm-disc-r"></span></summary><div class="wm-disc-in"><div class="rs-plan"></div></div></details>
      <div class="rs-out"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn alt hidden"></button><button class="btn primary ok">Send round</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    if (window.wordclip) wordclip.watch(m); // a picked file's path keeps its name, its middle given up (wordclip.js, W119e)
    const [title, summary, scopeEl, kindsEl, codeEl, scopesEl, filesEl, updateEl, urowsEl, planEl, out, ok, alt, cancel] =
      ['.dc-title', '.rs-summary', '.rs-scope', '.rs-kinds', '.rs-code', '.rs-scopes', '.rs-files', '.rs-update', '.rs-urows', '.rs-plan', '.rs-out', '.ok', '.alt', '.cancel'].map(s => $(s, m));
    CB.attach?.textarea(summary, { kind: 'summary' });
    if (keptSummary.has(root)) summary.value = keptSummary.get(root);
    const radios = [...m.querySelectorAll('input[name="rs-verdict"]')];
    let busy = false, sent = false;
    // shipped: the ticket's work is merged or done, so there is nothing for an approval to commit
    const shipped = kinded && R.shippedOf(ticket);
    const mergedLine = $('.rs-merged', m), merged = kinded ? R.mergedNote(ticket) : '';
    mergedLine.textContent = merged;
    mergedLine.classList.toggle('hidden', !merged);
    const start = R.startVerdict(plan, choice, { early, asked, shipped });
    for (const r of radios) r.checked = r.value === start;
    if (asked && start === asked) Object.assign(choice, R.scopeOnVerdict(choice, start));
    const approveRadio = radios.find(r => r.value === R.VERDICT_APPROVE);
    if (early) {
      const label = approveRadio.closest('label');
      approveRadio.disabled = true;
      label.title = earlyWhy;
      label.classList.add('off');
      $('.rs-note', label).textContent = earlyWhy;
    }
    if (shipped && !early) {
      const label = approveRadio.closest('label');
      approveRadio.disabled = true;
      label.title = R.SHIPPED_WHY;
      label.classList.add('off');
      $('.rs-note', label).textContent = R.SHIPPED_WHY;
    }
    // verdict is the one picked; '' until the reviewer picks, when the dialog opened on none
    const verdict = () => (radios.find(r => r.checked) || {}).value || '';
    // the one hint under the verdicts is the picked verdict's; Details carries a summary of what goes,
    // and opens itself when something there warns
    const paintHint = () => { const on = radios.find(r => r.checked); $('.rs-vhint', m).textContent = on ? $('.rs-note', on.closest('label')).textContent : shipped && !early ? R.SHIPPED_WHY : ''; };
    // Details stays as the reviewer left it (Z7-18); folded, its summary line names the first of what it
    // holds, open it names nothing, so no line is said twice (Z7-08)
    const paintDetails = () => {
      const d = $('.rs-details', m), lines = [...planEl.children], places = planEl.querySelectorAll('li').length;
      d.classList.toggle('hidden', !lines.length);
      $('.wm-disc-r', d).textContent = lines.length && !d.open ? R.foldedLine(lines[0].textContent) + (places ? ` · ${plural(places, 'place')}` : '') : '';
    };
    $('.rs-details', m).addEventListener('toggle', () => paintDetails());
    const dressed = CB.modal?.adopt(m, { size: 'l', icon: 'send', sub: () => title.textContent, reason: () => ok.title, close: () => dismiss() });
    // scopeNow is what the round covers as POST /api/reviews/submit takes it (reviewutil.scopeOf)
    const scopeNow = () => R.scopeOf(choice, { verdict: verdict(), avail });
    // under = the code's part shows under Code, a row of the kinds, for a ticket's round asking for changes
    const under = () => kinded && verdict() === R.VERDICT_CHANGES;
    const close = () => {
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && document.contains(opener)) opener.focus();
    };

    // the scope picker: in a ticket's review asking for changes, the kinds of feedback, each a checkbox
    // with what goes of it (renderKinds), and under Code its part; else that part alone: everything
    // (all of the code), each repo with comments to send (for an approval, every repo), or the files
    // picked. renderScopes draws the part for the verdict picked, keeping what is picked there. The
    // review of a workspace the Changes view does not show has no repos or files to pick.
    let nFiles = 0;
    const counted = c => (c.open ? `${c.open} comment${c.open === 1 ? '' : 's'}${c.drafts && c.drafts < c.open ? ` (${c.drafts} new)` : ''}` : 'no comments');
    const scopeRadio = (value, label, note) => `<label class="rs-s"><input class="seg-in" type="radio" name="rs-scope" value="${esc(value)}"><span>${esc(label)}</span><span class="rs-n">${esc(note)}</span></label>`;
    const repoValue = repo => `${R.COVERS_REPO}:${repo}`;
    const pickedText = () => { const n = $(`input[value="${R.COVERS_FILES}"] ~ .rs-n`, scopesEl); if (n) n.textContent = `${choice.files.size} of ${nFiles} file${nFiles === 1 ? '' : 's'}`; };
    // kindNote is a kind's count: what goes of it, its outdated comments, for Code your edits or else
    // the changed files, which the dialog may not see
    const kindNote = k => {
      const c = every.kinds[k], parts = [c.open || !c.outdated ? counted(c) : ''];
      if (c.outdated) parts.push(plural(c.outdated, 'outdated comment'));
      if (k === R.KIND_CODE) parts.push(c.edited ? `your edits to ${plural(c.edited, 'file')}` : !c.open && !c.outdated && c.changed ? plural(c.changed, 'changed file') : '',
        c.unseen ? 'changed files not shown here' : '');
      return parts.filter(Boolean).join(' · ');
    };
    kindsEl.innerHTML = R.KINDS.map(k => `<label class="rs-k" data-k="${k}"><input type="checkbox" value="${k}"><span class="rs-kname">${esc(R.KIND_WORDS[k])}</span><span class="rs-n"></span></label>`).join('');
    const renderKinds = () => {
      kindsEl.classList.toggle('hidden', !under());
      if (under() && codeEl.parentElement !== kindsEl) kindsEl.querySelector('[data-k="code"]').after(codeEl);
      if (!under() && codeEl.parentElement !== scopeEl) scopeEl.append(codeEl);
      codeEl.classList.toggle('rs-under', under());
      for (const k of R.KINDS) {
        const row = kindsEl.querySelector(`[data-k="${k}"]`), box = row.querySelector('input'), on = avail.has(k);
        box.checked = choice.kinds.has(k);
        box.disabled = !on || sent;
        row.classList.toggle('off', !on);
        row.title = on ? '' : 'Nothing to send here';
        row.querySelector('.rs-n').textContent = kindNote(k);
      }
      codeEl.classList.toggle('hidden', !gs.length || (under() && !choice.kinds.has(R.KIND_CODE)));
    };
    const renderScopes = () => {
      const approve = verdict() === R.VERDICT_APPROVE, choices = choicesFor(approve, choice.code === R.COVERS_REPO ? choice.repo : opened), top = filesEl.scrollTop;
      nFiles = choices.files.reduce((n, g) => n + g.files.length, 0);
      // with no comment anywhere a round has no repo to narrow to: the empty repos are not offered
      const anyOpen = choices.repos.some(r => r.open);
      scopeEl.classList.toggle('hidden', !gs.length && !under());
      scopesEl.innerHTML = [scopeRadio(R.COVERS_ALL, under() ? 'All code' : 'Everything', counted(under() ? choices.kinds.code : choices.all)),
        ...(gs.length ? [...choices.repos.filter(r => approve || anyOpen || r.open || (choice.code === R.COVERS_REPO && choice.repo === r.repo)).map(r => scopeRadio(repoValue(r.repo), repoLabel(r.repo), counted(r))), scopeRadio(R.COVERS_FILES, 'Picked files', '')] : [])].join('');
      filesEl.innerHTML = choices.files.map(g => `<div class="rs-frepo">${esc(repoLabel(g.repo))}</div>` + g.files.map(f =>
        `<label class="rs-f"><input type="checkbox" value="${esc(f.rel)}"${choice.files.has(f.rel) ? ' checked' : ''}><span class="rs-fname wclip wclip-path">${esc(wbutil.inRepo(f.rel, g.repo))}</span>`
        + (f.open ? `<span class="rs-n">${esc(R.planText(f))}</span>` : '') + (f.reviewed ? '<span class="rs-ok" title="All its changes are marked reviewed">✓</span>' : '') + '</label>').join('')).join('');
      for (const r of scopesEl.querySelectorAll('input')) r.checked = r.value === (choice.code === R.COVERS_REPO ? repoValue(choice.repo) : choice.code);
      filesEl.classList.toggle('hidden', choice.code !== R.COVERS_FILES);
      filesEl.scrollTop = top;
      pickedText();
      renderKinds();
    };

    // the commits a ticket has on the branch of each repo an approval covers with work to commit (the
    // repos whose commit or PR its ledger records, st.committed), and how they take its changes: as
    // picked here (picked, by repo, kept across verdicts and scopes), else as R.updateDefault has it.
    // The rows are drawn again only when the repos change, so a radio keeps the focus.
    const picked = new Map();
    let updateRows = [], rowsKey = '';
    const UPDATE_MODES = [[R.UPDATE_AMEND, 'Amend + force-push'], [R.UPDATE_FOLLOW_UP, 'Follow-up commit']];
    const renderUpdates = scope => {
      updateRows = verdict() === R.VERDICT_APPROVE && plan.key
        ? R.pickedUpdates(R.updateRepos({ groups: gs, repos: infos, scope, repoAt, repoName: repoLabel, committed: st.committed || [] }), picked) : [];
      updateEl.classList.toggle('hidden', !updateRows.length);
      const key = JSON.stringify(updateRows.map(u => u.repo));
      if (key === rowsKey) return;
      rowsKey = key;
      urowsEl.innerHTML = updateRows.map((u, i) => `<div class="rs-u" data-repo="${esc(u.repo)}"><span class="rs-uname">${esc(u.label)}</span><span class="rs-n">${esc(R.aheadText(u))}</span>`
        + `<span class="rs-useg" role="radiogroup" aria-label="${esc(`How ${u.label}'s commits take the changes`)}">`
        + UPDATE_MODES.map(([mode, label]) => `<label><input class="seg-in" type="radio" name="rs-update-${i}" value="${mode}"${u.mode === mode ? ' checked' : ''}><span>${label}</span></label>`).join('')
        + '</span></div>').join('');
    };

    // renderPlan says what goes with the verdict and the scope picked: the comments a round sends by
    // document, file and capture (the plan's first, the QA reports' and the hand-off's last) and the
    // outdated ones, the kinds left out for a round of their own, that the code is still being reviewed
    // when the round leaves it out, the files the reviewer edited here and the part of the code still
    // being reviewed, or what an approval commits, resolves and waits for and how it updates the
    // commits on each branch (R.approvalLines); and the round, a round no session took going again
    // while nothing came since (R.nextRound), as the server sends it, after the rounds queued ahead of
    // it (R.againText).
    const renderPlan = () => {
      const v = verdict(), changes = v === R.VERDICT_CHANGES, scope = scopeNow(), parts = [];
      // nothing checked of the kinds offered: the round sends nothing, so the plan says only that
      const unchecked = changes && kinded && avail.size > 0 && ![...avail].some(k => choice.kinds.has(k));
      const p = R.submitPlan(st, { scope, repoAt }), next = R.nextRound(st, summary.value, scope, repoAt);
      const again = !sent && changes && !unchecked && next.again;
      renderUpdates(scope);
      title.textContent = [plan.key || basename(root), 'Round ' + (changes && !unchecked ? next.n : p.round), ...(unchecked ? ['nothing checked'] : scope ? [R.scopeText(scope, repoLabel)] : [])].join(' · ')
        + (again ? ', not sent yet' : '');
      // no verdict picked yet: the primary is neutral and off, so neither a click nor ⌘↵ sends anything
      ok.classList.toggle('primary', !!v || sent);
      ok.classList.toggle('rs-unpicked', !v && !sent);
      // nothing to narrow before a verdict is picked: Covers shows with the verdict
      if (!v && !sent) scopeEl.classList.add('hidden');
      if (!v && !sent) {
        planEl.innerHTML = '';
        ok.disabled = true;
        ok.title = R.PICK_VERDICT;
        ok.textContent = 'Send round';
        paintHint();
        paintDetails();
        dressed?.refresh();
        return;
      }
      if (unchecked) {
        planEl.innerHTML = '';
        ok.disabled = !sent;
        ok.title = sent ? '' : 'Check what this round sends';
        // the primary and the title follow the verdict here too, with no count: nothing is checked (CX-01)
        if (!sent && ok.textContent !== 'Try again') ok.textContent = R.sendTitle(p.round);
        const head = m.querySelector('h2');
        if (head && !sent) head.textContent = R.sendTitle(p.round);
        paintHint();
        paintDetails();
        dressed?.refresh();
        return;
      }
      if (again) parts.push(`<div>${esc(R.againText(st, next.n))}</div>`);
      // a row's name is cut where a word ends; a file's is a path that keeps its name (wordclip.js, W120b)
      const row = (name, f, path = false) => `<li><span class="wclip${path ? ' wclip-path' : ''}">${esc(name)}</span><span>${esc(R.planText(f))}</span></li>`;
      if (changes && p.open && !again) {
        const docs = roles => p.docs.filter(d => roles.includes(d.role)).map(d => row(d.name, d)).join('');
        parts.push(`<div>${esc(R.goesText(p.open, p.drafts, p.left))}</div>`
          + `<ul>${docs(['plan', 'brief'])}${p.files.map(f => row(f.file, f, true)).join('')}${p.media.map(m => row(m.name, m)).join('')}${docs(['qa', 'handoff'])}</ul>`);
      } else if (changes && !again) parts.push(`<div>No comments are open${scope ? ' in what this round covers' : ''}${p.outdated ? ', and outdated ones ask for nothing alone' : ''}: the summary goes alone.</div>`);
      const drafted = typeof commentsutil !== 'undefined' ? commentsutil.counts(st.comments).in : 0;
      const why = changes && !again && !scope ? R.countNote(p.open, drafted, p.outdated) : '';
      if (why) parts.push(`<div>${esc(why)}</div>`);
      else if (changes && p.outdated && !again) parts.push(`<div>${p.outdated} outdated comment${p.outdated === 1 ? ' goes' : 's go'} along in a section of ${p.outdated === 1 ? 'its' : 'their'} own.</div>`);
      if (changes && !again && kinded) {
        const left = R.leftOutText(every.kinds, choice, avail), code = every.kinds.code;
        if (left) parts.push(`<div>${esc(left)}</div>`);
        if (!choice.kinds.has(R.KIND_CODE) && (code.changed > 0 || code.open > 0 || code.unseen)) parts.push(`<div>${esc(R.CODE_LEFT_OUT)}</div>`);
      }
      if (changes && !again) {
        const rest = R.restAfter(st, scope, gs);
        if (rest.length) parts.push(`<div>The agent is told you are still reviewing ${esc(R.restText(rest, repoLabel))}, and leaves those files alone.</div>`);
        if (p.queued.length) parts.push(`<div>${esc(R.queuedText(p.queued))}: this round goes after ${p.queued.length === 1 ? 'it' : 'them'}.</div>`);
      }
      if (changes && p.edited.length) parts.push(`<div>You edited ${esc(R.filesText(p.edited))} here: the agent is told.</div>`);
      if (!changes) {
        for (const l of R.approvalLines(st, { scope, groups: gs, repoAt, repoName: repoLabel, updates: updateRows, ticket: !!plan.key })) {
          parts.push(`<div${l.warn ? ' class="warn"' : ''}>${esc(l.text)}</div>`);
        }
      }
      planEl.innerHTML = parts.join('');
      // Picked files with none picked, where the code is covered
      const none = choice.code === R.COVERS_FILES && !choice.files.size && (!changes || !kinded || choice.kinds.has(R.KIND_CODE));
      ok.disabled = !sent && (none || changes && !p.open && !again && !summary.value.trim());
      ok.title = !ok.disabled ? '' : none ? `Pick the files this ${changes ? 'round' : 'approval'} covers` : 'Write a summary, or leave comments, to request changes';
      if (!sent && ok.textContent !== 'Try again') ok.textContent = changes ? `${R.sendTitle(next.n)}${p.open ? ` · ${p.open}` : ''}` : 'Approve';
      // the title names what the primary does, so it follows the verdict
      const head = m.querySelector('h2');
      if (head && !sent) head.textContent = changes ? R.sendTitle(unchecked ? p.round : next.n) : R.approveTitle(plan.key);
      paintHint();
      paintDetails();
      dressed?.refresh();
    };

    const offer = (label, fn) => { alt.textContent = label; alt.onclick = fn; alt.classList.remove('hidden'); };

    async function send(force = false) {
      busy = true;
      ok.disabled = alt.disabled = true;
      out.className = 'rs-out';
      const v = verdict(), scope = scopeNow(), next = R.nextRound(st, summary.value, scope, repoAt), round = v === R.VERDICT_CHANGES && next.again ? next.n : 0;
      out.innerHTML = `<span class="ld-spin"></span>${v === R.VERDICT_APPROVE ? 'Approving…' : `Sending round ${next.n}…`}`;
      const r = await RV.submit(root, R.submitBody({ verdict: v, summary: summary.value, scope, updates: updateRows, force, pastHelpers: !!anywayText }));
      const o = R.submitOutcome(r.json, r.status, { key: plan.key, error: r.error, verdict: v, scope, repoName: repoLabel, round,
        waiting: CB.docComments ? CB.docComments.waiting(root) : '', queued: R.queuedRounds(st) });
      // an approval held back asks first, the dialog busy until it is answered
      if (o.confirm && await CB.confirm({ title: o.text, ok: 'Approve anyway' })) return send(true);
      busy = false;
      ok.disabled = alt.disabled = false;
      const made = +(r.json && r.json.round) || 0;
      out.textContent = o.ok && v === R.VERDICT_CHANGES ? R.sentLine(o.text, next.n, made) : o.text;
      out.classList.add(o.queued ? 'wait' : o.warn ? 'warn' : o.ok ? 'ok' : 'bad');
      alt.classList.add('hidden');
      if (o.ok) {
        sent = true;
        summary.disabled = true;
        for (const x of m.querySelectorAll('.rs-verdicts input, .rs-scope input, .rs-update input')) x.disabled = true;
        ok.textContent = 'Close';
        ok.onclick = close;
        // queued: the dialog closes to a toast with Send now and Undo (Z7-04); with no session to go to,
        // the send starts one with the round at once (Z7-03, r29)
        if (o.sendNow) {
          close();
          keptSummary.delete(root);
          if (o.start || R.stranded(RV.state(root))) await sendNow(root, made);
          else queuedToast(root, o.text, made, o.why);
          return;
        }
        if (o.answer) offer('Copy answer', () => copyText(o.answer, 'the answer: paste it as your answer to the question'));
        else if (o.copy) offer('Copy prompt', () => copyText(o.prompt, 'the prompt: paste it there'));
        else {
          // it went: the dialog closes where it opened and a toast says what happens next (r28)
          close();
          keptSummary.delete(root);
          if (v === R.VERDICT_APPROVE) approvedToast(o, scope, ticket);
          else await sentToast(root, o, r.json, next.n);
          return;
        }
        ok.focus();
        return;
      }
      if (o.copy) offer('Copy prompt', () => copyText(o.prompt, 'the prompt: paste it into the session'));
      ok.textContent = o.retry ? 'Try again' : $('h2', m).textContent;
    }

    // sendQueued is Send Now for the round this dialog queued: the oldest queued round goes at once.
    async function sendQueued(round) {
      alt.disabled = true;
      out.className = 'rs-out';
      out.innerHTML = '<span class="ld-spin"></span>Sending…';
      const queued = R.queuedRounds(RV.state(root) || st), r = await RV.sendNow(root, { round });
      alt.disabled = false;
      const o = R.sendNowOutcome(r.json, r.status, { key: plan.key, error: r.error, queued });
      out.textContent = o.text;
      out.classList.add(o.ok ? 'ok' : o.queued ? 'wait' : 'bad');
      if (o.queued) { if (o.answer) offer('Copy answer', () => copyText(o.answer, 'the answer: paste it as your answer to the question')); return; }
      alt.classList.add('hidden');
      // it went, a session started for it if none ran: the dialog closes to a toast, nothing moves (r29)
      if (o.ok) { close(); await sentToast(root, o, r.json); }
    }

    // a click outside, Esc or Cancel closes with no question: a summary typed and not sent is kept as
    // the round's draft, which the dialog opens with next time (CX-03; modals are for merge, approve,
    // push and clean up again)
    const dismiss = () => {
      if (busy) return;
      if (!sent && summary.value.trim()) keptSummary.set(root, summary.value);
      close();
    };
    back.onclick = dismiss;
    cancel.onclick = dismiss;
    ok.onclick = () => send();
    for (const r of radios) r.addEventListener('change', () => { Object.assign(choice, R.scopeOnVerdict(choice, verdict())); renderScopes(); renderPlan(); });
    kindsEl.addEventListener('change', e => {
      const box = e.target.closest('.rs-k input');
      if (!box) return;
      if (box.checked) choice.kinds.add(box.value); else choice.kinds.delete(box.value);
      renderKinds();
      renderPlan();
    });
    urowsEl.addEventListener('change', e => {
      const row = e.target.closest('.rs-u');
      if (row) { picked.set(row.dataset.repo, e.target.value); renderPlan(); }
    });
    scopesEl.addEventListener('change', e => {
      const v = e.target.value;
      choice.code = [R.COVERS_ALL, R.COVERS_FILES].includes(v) ? v : R.COVERS_REPO;
      if (choice.code === R.COVERS_REPO) choice.repo = v.slice(repoValue('').length);
      filesEl.classList.toggle('hidden', choice.code !== R.COVERS_FILES);
      renderPlan();
    });
    filesEl.addEventListener('change', e => {
      if (e.target.checked) choice.files.add(e.target.value); else choice.files.delete(e.target.value);
      pickedText();
      renderPlan();
    });
    summary.addEventListener('input', renderPlan);
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !ok.disabled && !busy) { e.preventDefault(); ok.click(); }
    });
    renderScopes();
    renderPlan();
    summary.focus();
  }

  // A review space has one way to GitHub: the publish page (reviewflow.js), in its PRs pane, which
  // keeps every check the old Submit to GitHub dialog made (what GitHub has of each PR, heads that
  // moved, your own PRs, outdated drafts) and posts only from the header's Publish.
  function openPublish(root) {
    if (CB.reviewFlow && typeof CB.reviewFlow.openPublish === 'function') return CB.reviewFlow.openPublish(root);
    toast('The publish page is not available here', 5000);
    return Promise.resolve(false);
  }

  // changesOf waits until the project pid shows its changes (S.changes), START_WAIT at most. A
  // change set made before the project's first index found its repos (indexing) is not them yet.
  function changesOf(pid) {
    const loaded = () => S.pid === pid && S.changes && !S.changes.indexing;
    if (loaded()) return Promise.resolve(S.changes);
    return new Promise(resolve => {
      const done = v => { off(); clearTimeout(timer); resolve(v); };
      const off = CB.on('changes', () => { if (S.pid !== pid) done(null); else if (loaded()) done(S.changes); });
      const timer = setTimeout(() => done(S.pid === pid ? S.changes : null), START_WAIT);
    });
  }

  // startReview shows a workspace for review: its tab, the Changes view, and the review tab of its
  // first file with comments open, at the first of them, else of its first changed file.
  async function startReview(path) {
    if (typeof path !== 'string' || !path.startsWith('/')) return false;
    path = path.replace(/(.)\/+$/, '$1');
    if (CB.ws && typeof CB.ws.open === 'function') await CB.ws.open(path, { activate: true });
    else { const p = S.projects.find(x => x.path === path); if (p && p.id !== S.pid) await switchProject(p.id); }
    const p = proj();
    if (!p || p.path !== path) { toast(`${basename(path)} is not a project yet: it can be reviewed once its workspace exists`, 5000); return false; }
    showView('changes');
    const changes = await changesOf(p.id);
    if (S.pid !== p.id) return false;
    const st = CB.reviews ? await CB.reviews.load(path, { maxAge: 3000 }).catch(() => null) : null;
    const at = R.reviewStart(changes, st ? st.comments : []);
    if (!at) { toast(!changes ? 'The changes did not load' : changes.indexing ? `${p.name} is still being indexed: review it in a moment` : wbutil.noChangesText(changes.base), 4000); return false; }
    const row = rows.find(r => r.kind === 'file' && r.file.path === at.path);
    if (row) select(row.key, true);
    if (at.comment) openComment(at.path, at.comment.id, true);
    else await CB.groups.open(at.path, { kind: 'review', preview: true, focus: true, push: true }).catch(() => {});
    return true;
  }

  // CB.reviewMode: the review loop's entry points, for the board, the review tabs, and the review bars
  // of the Plan tab and the Artifacts tab and the lightbox's rail: start reviewing a workspace, open
  // Submit Review… on its review (submit(ws)), and Send Now (sendNow(ws)).
  CB.reviewMode = { start: startReview, submit: submitDialog, sendNow };

  // ---- Pull in latest main

  // ticketSpace is the ticket of a workspace Pull in latest main applies to: a ticket's space, named
  // after its key; '' for a group of its stack (whose branch may chain on another group's), an ask
  // space, a task space or any other workspace.
  function ticketSpace(path) {
    const key = typeof stackutil !== 'undefined' && stackutil.parseStackPath(path) ? '' : wbutil.spaceKey(path), W = CB.ws;
    return key && !(W && typeof W.isAsk === 'function' && W.isAsk(path)) && !(W && typeof W.isTask === 'function' && W.isTask(path)) ? key : '';
  }

  // pullSpace is the workspace shown while it is a ticket's ({path, key}), null otherwise: the project
  // of the workspace tab shown (CB.ws.active), which cb:workspace may tell before S.pid follows it.
  function pullSpace() {
    const ws = CB.ws && typeof CB.ws.active === 'function' ? CB.ws.active() : null;
    const p = ws ? (ws.pid && S.projects.find(x => x.id === ws.pid)) || null : S.pid && proj(), key = p ? ticketSpace(p.path) : '';
    return key ? { path: p.path, key } : null;
  }

  // pullable reports a ticket's workspace Pull in latest main can pull into: the server has it, with
  // a ticket tool (the profile's ticketTool feature), and has not said the workspace is no ticket's
  // (a key-named folder the ledger has no ticket of).
  function pullable(path) {
    return !pullOff && wbprofile.feature('ticketTool') && !!ticketSpace(path) && !(lags.get(path) || {}).none;
  }

  function pullButtons() { return [pullBtn]; }

  // inFlight counts a pull request of the workspace at path in pulling while it runs
  async function inFlight(path, run) {
    pulling.set(path, (pulling.get(path) || 0) + 1);
    renderPull();
    try { return await run(); } finally {
      const n = pulling.get(path) - 1;
      if (n > 0) pulling.set(path, n); else pulling.delete(path);
      renderPull();
    }
  }

  // request calls the API, a body as JSON: {ok, status, json, error}, also when the network fails; a
  // 401 goes to the login page as api() does.
  async function request(path, params, body) {
    try {
      const url = '/api/' + path + (params ? '?' + new URLSearchParams(params) : '');
      const res = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, error: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain error message */ }
      return { ok: res.ok, status: res.status, json, error: (json && json.error) || text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, error: err.message };
    }
  }

  // readLag reads how far the shown ticket workspace's repos are behind origin/main as of the last
  // fetch, for Pull's count, and its queued pull: GET /api/workspace/main-status with fetch=0, which
  // fetches nothing, once a minute at most, and every QUEUED_EVERY while a pull is queued, which a
  // toast tells of once it leaves the queue: typed into the ticket's session, or dropped and why. A
  // 400 says the workspace is no ticket's: it has no button then. Without a ticket tool it reads
  // nothing.
  async function readLag() {
    const ws = pullSpace(), l = ws && lags.get(ws.path);
    if (!ws || !wbprofile.feature('ticketTool') || (l && (l.pending || Date.now() - l.at < (l.queued ? QUEUED_EVERY : LAG_EVERY)))) return;
    lags.set(ws.path, { at: 0, repos: [], queued: null, ...l, pending: true });
    const r = await request('workspace/main-status', { workspace: ws.path, fetch: '0' });
    if (r.ok) {
      const queued = wbutil.mainQueued(r.json), left = wbutil.queueLeft(l && l.queued, queued, wbutil.mainLast(r.json));
      lags.set(ws.path, { at: Date.now(), repos: wbutil.mainRepos(r.json), queued, title: String((r.json && r.json.title) || ''), none: false, pending: false });
      if (left) toast(wbutil.leftText(left, ws.key), 8000, { title: left.prompt ? `Typed ${wbutil.pullText(ws.key, left.prompt)}` : '' });
    } else {
      lags.set(ws.path, { at: Date.now(), repos: (l && l.repos) || [], queued: (l && l.queued) || null, title: (l && l.title) || '', none: r.status === 400, pending: false });
    }
    pullOff = r.status === 404 || r.status === 503;
    renderPull();
  }

  // watchQueue reads the shown workspace's status again in QUEUED_EVERY while its pull is queued,
  // keeping a read already waiting, which the renders would otherwise put off.
  function watchQueue() {
    const ws = pullSpace(), l = ws && lags.get(ws.path);
    if (!(l && l.queued)) { clearTimeout(lagTimer); lagTimer = 0; return; }
    if (!lagTimer) lagTimer = setTimeout(() => { lagTimer = 0; readLag().finally(watchQueue); }, QUEUED_EVERY);
  }

  // renderPull shows the head's Pull in every ticket's workspace, never hidden for its state (W122):
  // its repos behind origin/main as of the last fetch, but those whose PR is merged (wbutil.behindBadge),
  // a neutral count of their commits; Pull queued while its pull waits for the ticket's claude, whose
  // status it then reads again (watchQueue); Pulling… with the spinner while this tab has its pull in
  // flight. Up to date, it is off and says so ("Up to date", folded to its ↓ where the head is tight,
  // the why in its tooltip and name), and before its first read it is off, its ↓ alone. A server
  // without it, or a workspace it says is no ticket's, has no Pull in latest main: none shows there.
  // Pull in latest main… stays in the slot head's ⋯ (it fetches again).
  function renderPull() {
    const ws = pullSpace(), on = !!ws && pullable(ws.path), l = on && lags.get(ws.path);
    const badge = wbutil.behindBadge(l ? l.repos : []), q = l && l.queued, running = on && pulling.has(ws.path);
    const read = !!l && l.at > 0, fresh = on && read && !badge.n && !q && !running, unread = on && !read && !q && !running;
    for (const b of pullButtons()) {
      b.classList.toggle('hidden', !on);
      b.disabled = fresh || unread;
      b.toggleAttribute('data-fresh', fresh);
      b.toggleAttribute('data-unread', unread);
      if (!on) continue;
      const n = $('.cv-pull-n', b);
      n.textContent = badge.commits && !running ? badge.commits.toLocaleString() : '';
      n.classList.toggle('hidden', !badge.n || running);
      b.toggleAttribute('data-n', !!badge.n && !running);
      $('.cv-pull-label', b).textContent = fresh ? 'Up to date' : changesutil.pullLabel(!!q, running);
      const spin = $('.ld-spin', b);
      if (running && !spin) b.insertAdjacentHTML('afterbegin', '<span class="ld-spin" aria-hidden="true"></span>');
      else if (!running && spin) spin.remove();
      b.classList.toggle('queued', !!q);
      b.toggleAttribute('data-pulling', running);
      if (b.isConnected) fitBranch();
      if (running) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
      if (fresh || unread) {
        const why = fresh ? 'Up to date with origin/main' : 'Reading how far behind origin/main it is';
        b.title = fresh ? `${why}\nAs of the last fetch: Pull in latest main… in ⋯ fetches again` : why;
        b.setAttribute('aria-label', `Pull in latest main: ${why[0].toLowerCase()}${why.slice(1)}`);
        continue;
      }
      b.title = (running ? 'Pulling in latest main: open it to see how it goes\n' : '') + (q ? wbutil.queuedText(q, ws.key) + '\n' : '') + (badge.tip ? badge.tip + '\n' : '')
        + `Pull in latest main: fetch origin main in each repo, choose what to do with each, then have ${ws.key}'s Claude session do it (${wbprofile.opLabel('pullMain', ws.key)} …)`;
      b.setAttribute('aria-label', `Pull in latest main${running ? ', pulling' : q ? ', queued' : ''}${badge.n ? `, ${badge.label}` : ''}`);
    }
    watchQueue();
    if (changesOn()) renderNotes(...noteArgs);
  }

  // pullDialog is Pull in latest main for a ticket's workspace (path). It fetches origin main in each
  // of its repos (GET /api/workspace/main-status: read-only, with a timeout) and shows a card per repo,
  // one layout for every repo, so that a fetch's answer changes words and what is off, never the
  // dialog's height (W132 walk): a repo up to date has its choices off, saying so (FRESH_WHY): its branch,
  // once in the subtitle where every repo shares it, its commits ahead and behind, its uncommitted files, whether it was pushed and its PR,
  // merged once it is (wbutil.repoFacts); the strategies offered it, its choice starting on the queued
  // pull's, else the one remembered for the workspace while what the repo is offered and starts on has
  // not changed, else its default, Skip where its PR is merged (wbutil.pullChoices); Push when done
  // where the branch was pushed before, off for update and skip; and what will happen
  // (wbutil.choiceLine), then in plain words what Pull in does, its command in the tooltip
  // (wbutil.pullNote). Pull In, naming how many repos its choices do something to and how many are
  // force-pushed (wbutil.pullButton), off while they do nothing, sends the choices (POST
  // /api/workspace/pull-main), which the server checks against the repos, and the ticket's Claude
  // session gets the command naming them (wbutil.pullCommand) as Send to agent reaches it: typed,
  // resumed or started, or queued while its claude works or waits for an answer, with Send Now, which
  // types it into a claude at work too. It says where it went, with Show terminal. While a pull is
  // queued, Send Now stands in for Pull in as long as the rows keep its choices. A choice refused, the
  // repos having changed since, marks its row, with Look again. With no repo behind it says so.
  async function pullDialog(path) {
    const key = ticketSpace(path);
    if (!key) { toast('Pull in latest main is for a ticket\'s workspace'); return; }
    const back = $('#modalBack'), opener = document.activeElement, kept = 'pullChoices.' + path;
    // the dialog opens on the click (w132g): on the rows kept of path, else a card per repo the board
    // names for its ticket, reading (readingRows), each in the layout its answer keeps. Only with
    // neither does it wait for the first status to answer (L-3): the fetch it starts is look's, and its
    // answer, when it came first, is drawn before the dialog shows (W132 walk).
    const last = lags.get(path), kept0 = last && last.repos && last.repos.length ? last : null, named = kept0 ? null : readingRows(key);
    let started = kept0 || named ? null : inFlight(path, () => request('workspace/main-status', { workspace: path }));
    let answered = started ? await firstRows(path, started) : null;
    document.querySelector('.modal.pm-dialog')?.remove();
    const m = document.createElement('div');
    m.className = 'modal pm-dialog';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'pmHead');
    m.innerHTML = `<div class="form"><h2 id="pmHead">Pull in latest main</h2><div class="dc-title">${esc(key)} · ${esc(tildePath(path))}</div>
      <div class="pm-repos"></div><div class="pm-note wclip tip-host hidden"></div>
      <div class="rs-out"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn alt hidden"></button><button class="btn primary ok" disabled>Pull in</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [titleEl, reposEl, noteEl, out, ok, alt, cancel] = ['.dc-title', '.pm-repos', '.pm-note', '.rs-out', '.ok', '.alt', '.cancel'].map(s => $(s, m));
    // its lines cut where a word ends, given their words back as the dialog's width changes (fitLines)
    if (window.wordclip) wordclip.watch(m);
    if (window.ResizeObserver) new ResizeObserver(() => fitLines()).observe(m);
    // the repos as the last look read them, each one's choice by name, the pull queued, the ticket's
    // session, the branch every repo is on ('' where they differ); sent once the command went, which
    // locks the rows
    let sending = false, closed = false, sent = false, looking = false, repos = [], choices = {}, queued = null, session = '', branch = '';
    const close = () => {
      closed = true;
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
    const offer = (label, fn) => { alt.textContent = label; alt.onclick = fn; alt.classList.remove('hidden'); };
    const say = (text, tone, tip = '') => { out.className = 'rs-out' + (tone ? ' ' + tone : ''); out.textContent = text; out.title = tip; };
    const showTerminal = s => { if (s && CB.term && typeof CB.term.show === 'function') offer('Show terminal', () => { close(); CB.term.show(s); }); };
    // primary labels the primary button and has it do fn; a Close takes Cancel's place.
    const primary = (label, fn, title = '') => {
      ok.textContent = label;
      ok.onclick = fn;
      ok.title = title;
      cancel.classList.toggle('hidden', label === 'Close');
    };
    const SEND_NOW = 'Type it now, into a claude at work too: Claude Code runs it after this turn';

    // rowHTML is a repo's row, i its place: its name, branch and facts (wbutil.repoFacts), its
    // uncommitted files in their tooltip, a fetch that failed, which leaves it as the last fetch did;
    // the strategies offered it when it has a choice, with Push when done where the branch was pushed
    // before; and what will happen, then why a choice was refused.
    const rowHTML = (x, i) => {
      const files = (x.uncommitted.join('\n') + (x.more ? `\n… and ${x.more.toLocaleString()} more` : '')).trim(), facts = x.reading ? READING_FACTS : wbutil.repoFacts(x);
      // every card has its choices' row, one offer or many, so that it keeps one layout (w132g)
      const choice = `<div class="pm-choice"><span class="pm-seg tip-host" role="radiogroup" aria-label="${esc(`What Pull in does with ${x.repo}`)}">`
        + x.offers.map(o => `<label title="${esc(wbutil.STRATEGIES[o.strategy][1])}"><input class="seg-in" type="radio" name="pm-s-${i}" value="${o.strategy}">${strategyWords(o.strategy)}</label>`).join('')
        + '</span>' + (x.offers.some(o => o.push) ? '<label class="pm-push"><input type="checkbox"><span class="pm-push-label wclip"></span></label>' : '') + '</div>';
      return `<li class="pm-row${x.note ? ' pm-skip' : ''}" data-i="${i}"><div class="pm-head"><span class="pm-name">${esc(x.repo)}</span>${x.branch && !branch ? `<span class="pm-branch">${esc(x.branch)}</span>` : ''}`
        + (facts ? `<span class="pm-facts wclip tip-host"${files ? ` data-files="${esc(files)}"` : ''}>${esc(facts)}</span>` : '')
        + (x.fetchError ? `<span class="pm-warn wclip tip-host">origin main not fetched (${esc(x.fetchError)}): as the last fetch left it</span>` : '')
        + `</div>${choice}<div class="pm-line wclip tip-host"></div><div class="pm-why hidden"></div></li>`;
    };
    // SHORT_WORDS are the strategies' words for a narrow dialog where their whole ones are long
    const SHORT_WORDS = { squash: 'One commit', update: 'Update' };
    // strategyWords is a strategy's words in its pill: its short ones too where it has them (SHORT_WORDS),
    // which every card shows in their place when one card's whole words run past its edge (fitLines)
    const strategyWords = v => (SHORT_WORDS[v] ? `<span class="pm-words">${esc(wbutil.STRATEGIES[v][0])}</span><span class="pm-short">${esc(SHORT_WORDS[v])}</span>` : `<span>${esc(wbutil.STRATEGIES[v][0])}</span>`);
    // pillTip is a pill's tooltip: its whole words while it shows its short ones, then what it does or why it is off
    // (data-pm-tip). Each tooltip here is a title, its parts kept apart from data-tip, which tips.js
    // takes as a tip someone else shows: so the app's popover shows it (w132i)
    const pillTip = el => { const whole = reposEl.dataset.words === 'short' && el.querySelector('.pm-words'); el.title = [whole ? whole.textContent : '', el.dataset.pmTip || ''].filter(Boolean).join('\n\n'); };
    const rowOf = i => reposEl.querySelector(`.pm-row[data-i="${i}"]`);
    // FRESH_WHY is why a repo up to date offers no choice; ALL_FRESH why Pull in is off when every one is
    const FRESH_WHY = 'Already up to date with origin/main: nothing to pull in', ALL_FRESH = 'Every repo is already up to date: nothing to pull in';
    // a card reading its status (readingRows) says so where its facts go, its choices off till then
    const READING_FACTS = 'Reading it against origin/main…', READING = 'Reading the repos against origin/main', READING_NOTE = 'Reading each repo against origin/main: the cards fill in as it answers.';

    // renderRow sets a row's controls to its choice, off while sending or once sent, and says what
    // will happen.
    const renderRow = i => {
      const x = repos[i], c = choices[x.repo], row = rowOf(i), o = x.offers.find(f => f.strategy === c.strategy), box = $('.pm-push input', row);
      const fresh = !x.reading && wbutil.upToDate(x), why = x.reading ? READING : fresh ? FRESH_WHY : x.note ? `Left alone: ${x.note}` : '', seg = $('.pm-seg', row);
      // its choices off with why: on the group too, which a pointer over an option that is off reaches;
      // the group says it is off, so its checked option reads off too (app.css, w133a)
      if (seg) { seg.title = why; seg.setAttribute('aria-disabled', String(!!why)); }
      for (const r of row.querySelectorAll('.pm-seg input')) {
        r.checked = r.value === c.strategy;
        r.disabled = sending || sent || looking || !!why;
        r.closest('label').dataset.pmTip = why || wbutil.STRATEGIES[r.value][1];
        pillTip(r.closest('label'));
      }
      if (box) {
        const label = box.closest('label'), force = !!(o && o.push === 'force');
        box.checked = !!(o && o.push && c.push);
        box.disabled = !(o && o.push) || sending || sent || looking || fresh;
        label.dataset.pmTip = why || wbutil.pushTip(x, c);
        label.classList.toggle('force', force && box.checked);
        $('.pm-push-label', label).textContent = wbutil.pushLabel(x, c);
      }
      const line = x.reading ? '' : wbutil.choiceLine(x, c), cut = line.indexOf(wbutil.FORCE), el = $('.pm-line', row);
      if (cut < 0) el.textContent = line;
      else {
        const mark = document.createElement('span');
        mark.className = 'pm-force';
        mark.textContent = wbutil.FORCE;
        el.replaceChildren(line.slice(0, cut), mark, line.slice(cut + wbutil.FORCE.length));
      }
    };
    const renderRows = () => repos.forEach((_, i) => renderRow(i));

    // renderTotals words Pull in for the rows' choices, off while they do nothing, and, with note, says
    // under the rows what it types and where: while a pull is queued, Send Now stands in for Pull in as
    // long as the rows keep its choices.
    // A card's line and the note keep their two lines, its facts one (workbench.css: their room, and no more): one cut
    // there, its last words given up where a word ends (wordclip), has its whole words as its tooltip,
    // the note's before what it already says there (noteTip). fitLines sets them after each draw and as
    // the dialog's width changes.
    let noteTip = '';
    const cutOf = el => el.getClientRects().length > 0 && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    const fitLines = () => {
      // the strategies in their short words on every card at once, where one card's whole words run past
      // its edge (a narrow dialog: Rebase into one commit and Skip past a card at 412, W132 walk), so
      // that no card's choices' row nor height turns on what it offers; their whole words in their tooltip
      const over = () => [...reposEl.querySelectorAll('.pm-choice')].some(c => c.scrollWidth > c.clientWidth + 1);
      if (reposEl.dataset.words === 'short') { delete reposEl.dataset.words; if (over()) reposEl.dataset.words = 'short'; } else if (over()) reposEl.dataset.words = 'short';
      reposEl.querySelectorAll('.pm-seg label').forEach(pillTip);
      for (const el of reposEl.querySelectorAll('.pm-line, .pm-warn')) el.title = cutOf(el) ? el.textContent : '';
      // a card's facts and its Push when done: their words when cut, then what their tooltip says (data-files:
      // its uncommitted files; data-pm-tip: what Push when done does, or why it is off)
      for (const el of reposEl.querySelectorAll('.pm-facts')) el.title = [cutOf(el) ? el.textContent : '', el.dataset.files || ''].filter(Boolean).join('\n\n');
      for (const el of reposEl.querySelectorAll('.pm-push')) { const w = el.querySelector('.pm-push-label'); el.title = [w && cutOf(w) ? w.textContent : '', el.dataset.pmTip || ''].filter(Boolean).join('\n\n'); }
      noteEl.title = [cutOf(noteEl) ? noteEl.textContent : '', noteTip].filter(Boolean).join('\n\n');
    };
    const renderTotals = (note = true) => {
      totals(note);
      fitLines();
    };
    const totals = note => {
      if (repos.some(r => r.reading)) {
        noteEl.textContent = READING_NOTE;
        noteTip = '';
        noteEl.classList.toggle('hidden', !note);
        primary('Pull in', () => pull(false), READING);
        ok.disabled = true;
        return;
      }
      const v = wbutil.pullView(repos), b = wbutil.pullButton(repos, choices), cmd = wbutil.pullCommand(key, repos, choices), again = !!queued && queued.prompt === cmd;
      const picked = wbutil.pullRepos(repos, choices);
      noteEl.textContent = queued ? wbutil.queuedText(queued, key, b.can ? cmd : '', picked) : b.can ? wbutil.pullNote(key, repos, choices)
        : v.can ? 'Every repo behind origin/main is skipped: choose what to do with one.' : v.note;
      noteTip = queued ? `Queued: ${wbutil.pullText(key, queued.prompt, queued.repos)}` : b.can ? wbutil.pullNoteTip(key, session, cmd, picked) : '';
      noteEl.classList.toggle('hidden', !note);
      if (again) primary('Send now', () => pull(true), queued.error === 'waiting' ? `${queued.session || 'Its claude'} is waiting for you: answer it, and the pull goes once it is idle` : SEND_NOW);
      else primary(b.label, () => pull(false), b.can ? b.title : v.can ? 'Every repo behind origin/main is skipped' : repos.length && repos.every(wbutil.upToDate) ? ALL_FRESH : v.note);
      ok.disabled = !b.can || (again && queued.error === 'waiting');
    };

    // a row's strategy or Push when done changed: its choice, kept for the next time, what will happen
    // and Pull in's words follow; a refusal it had is past.
    reposEl.addEventListener('change', e => {
      const row = e.target.closest('.pm-row'), i = row ? +row.dataset.i : -1, x = repos[i];
      if (!x || sending || sent || looking) return;
      if (e.target.type === 'radio') choices[x.repo].strategy = e.target.value;
      else if (e.target.type === 'checkbox') choices[x.repo].push = e.target.checked;
      store.set(kept, wbutil.rememberChoices(repos, choices));
      row.classList.remove('pm-refused');
      $('.pm-why', row).classList.add('hidden');
      renderRow(i);
      say('');
      alt.classList.add('hidden');
      renderTotals();
    });

    // drawRepos shows a row for each repo of list, on its choice, and the pull queued (j: what
    // main-status answered, its title and session).
    function drawRepos(list, j = {}) {
      repos = list;
      branch = wbutil.sharedBranch(repos);
      choices = wbutil.pullChoices(repos, { remembered: store.get(kept, null), queued: queued && queued.repos });
      titleEl.textContent = [key, branch, j.title || tildePath(path)].filter(Boolean).join(' · ');
      reposEl.innerHTML = repos.length ? `<ul class="pm-list" data-wm-fit="block">${repos.map(rowHTML).join('')}</ul>` : '';
      renderRows();
      renderTotals();
    }

    // look fetches origin main in each repo and shows a row for each, on its choice, and a pull
    // already queued. While it fetches, the repos as the last fetch left them stand in its rows, held
    // under the loading bar, so that the dialog opens at once at the height it keeps (Z8-05,
    // design/bg-work round 7): the ones the page read last (lags), else the status read at once
    // without a fetch (main-status fetch=0), which the fetch's answer replaces whenever it comes.
    async function look() {
      sent = false;
      ok.disabled = true;
      primary('Pull in', () => pull(false));
      cancel.textContent = 'Cancel';
      alt.classList.add('hidden');
      say('');
      noteEl.classList.add('hidden');
      let fetched = false;
      const hold = l => {
        looking = true;
        queued = l.queued || null;
        drawRepos(l.repos, { title: l.title });
        ok.disabled = true;
        // the rows kept while their fetch runs wear the loading bar (CB.load.bar): nothing resizes
        if (CB.load) CB.load.bar(reposEl, true);
      };
      const last = lags.get(path), first = started, answer = answered, kept = last && last.repos && last.repos.length ? last : null;
      started = answered = null;
      // the fetch answered before the dialog showed: its rows are drawn now, in this task, so the
      // dialog is first laid out on them, never on the spinner (the height it would ease from)
      if (answer) { show(answer); return; }
      // else the rows kept; else a card per repo the board names, reading, which the kept status (fetch=0)
      // and the fetch fill in place; with neither, the spinner
      const named = kept ? null : readingRows(key);
      if (kept) hold(kept);
      else if (named) hold(named);
      else reposEl.innerHTML = '<span class="ld-spin"></span>Fetching origin main in each repo…';
      if (!kept) {
        if (!first) request('workspace/main-status', { workspace: path, fetch: '0' }).then(k => {
          if (fetched || closed || !k.ok) return;
          const l = { at: Date.now(), repos: wbutil.mainRepos(k.json), queued: wbutil.mainQueued(k.json), title: String((k.json && k.json.title) || ''), none: false, pending: false };
          if (!l.repos.length) return;
          lags.set(path, l);
          hold(l);
        });
      }
      const r = await (first || inFlight(path, () => request('workspace/main-status', { workspace: path })));
      fetched = true;
      show(r);
    }

    // show draws what the fetch answered (r), or why it could not.
    function show(r) {
      looking = false;
      if (CB.load) CB.load.bar(reposEl, false);
      if (closed) return;
      if (!r.ok) {
        reposEl.textContent = '';
        say(`Cannot read the repos against origin/main: ${r.error}`, 'bad');
        if (r.status === 400) {
          lags.set(path, { at: Date.now(), repos: [], queued: null, none: true, pending: false });
          renderPull();
        } else offer('Try again', look);
        cancel.focus({ preventScroll: true });
        return;
      }
      const j = r.json || {};
      queued = wbutil.mainQueued(j);
      session = String(j.session || '');
      drawRepos(wbutil.mainRepos(j), j);
      lags.set(path, { at: Date.now(), repos, queued, title: String(j.title || ''), pending: false });
      renderPull();
      if (queued) showTerminal(queued.session);
      (ok.disabled ? cancel : ok).focus({ preventScroll: true });
    }

    // pull sends the rows' choices to the ticket's session, now (Send Now) into a claude at work too,
    // and says where the command went: typed, resumed or started, or queued, with Send Now; or why
    // not, a choice refused marking its row.
    async function pull(now) {
      sending = true;
      renderRows();
      ok.disabled = alt.disabled = true;
      out.className = 'rs-out';
      out.innerHTML = `<span class="ld-spin"></span>${now ? 'Sending now…' : 'Sending…'}`;
      const { cols, rows } = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : { cols: 120, rows: 32 };
      const picked = wbutil.pullRepos(repos, choices);
      const r = await inFlight(path, () => request('workspace/pull-main', null, { workspace: path, repos: picked, cols, rows, ...(now ? { now: true } : {}) }));
      sending = false;
      ok.disabled = alt.disabled = false;
      const o = wbutil.pullOutcome(r.json, r.status, { key, error: r.error, picked }), l = lags.get(path);
      alt.classList.add('hidden');
      if (o.ok) {
        queued = o.queued ? { ...wbutil.mainQueued({ queued: r.json }), repos: picked } : null;
        sent = !o.queued;
        if (l) lags.set(path, { ...l, queued });
        renderPull();
        renderRows();
        renderTotals(false);
        say(o.text, o.warn ? 'warn' : 'ok', `Typed ${wbutil.pullText(key, o.prompt, picked)}`);
        cancel.textContent = 'Close';
        if (!o.queued) primary('Close', close);
        else if (!o.sendNow) ok.disabled = true;
        showTerminal(o.session);
        (ok.disabled ? alt : ok).focus({ preventScroll: true });
        return;
      }
      renderRows();
      for (const [name, why] of Object.entries(o.refused)) {
        const i = repos.findIndex(x => x.repo === name), row = i >= 0 && rowOf(i);
        if (!row) continue;
        row.classList.add('pm-refused');
        $('.pm-why', row).textContent = `Refused: ${why}`;
        $('.pm-why', row).classList.remove('hidden');
      }
      if (o.retry) primary('Try again', () => pull(now));
      else {
        renderTotals(false);
        ok.disabled = true;
      }
      say(o.text, 'bad', o.copy ? `The prompt: ${wbutil.pullText(key, o.prompt, picked)}` : '');
      if (o.copy) offer('Copy prompt', () => copyText(o.prompt, 'the prompt: paste it into the session'));
      else if (o.look || !o.retry) offer('Look again', look);
      (o.retry ? ok : alt).focus({ preventScroll: true });
    }

    const dismiss = () => { if (!sending) close(); };
    back.onclick = dismiss;
    cancel.onclick = dismiss;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } });
    cancel.focus({ preventScroll: true });
    look();
  }

  // readingRows are the cards Pull in latest main opens on before any status of the workspace is read
  // (w132g): one per repo the board's ticket (key) names, in the status's order (by name), reading,
  // with its branch and the ticket's title: {repos, title, queued}; null while the board names none.
  function readingRows(key) {
    const arr = v => (Array.isArray(v) ? v : []);
    const t = arr(((CB.dash && typeof CB.dash.data === 'function' && CB.dash.data()) || {}).tickets).find(x => x && x.key === key);
    const named = arr(t && t.repos).filter(r => r && r.name).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    if (!named.length) return null;
    const repos = named.map(r => ({ repo: String(r.name), branch: String(r.branch || ''), ahead: 0, merges: 0, behind: 0, uncommitted: [], more: 0, pushed: false, pr: '', prMerged: false,
      granular: false, offers: [{ strategy: 'skip', push: '' }], def: 'skip', note: '', fetchError: '', reading: true }));
    return { repos, title: String(t.title || ''), queued: null };
  }

  // firstRows waits for the first of path's statuses to answer, the dialog opening on it: the kept one
  // (main-status fetch=0, which fetches nothing), its rows kept (lags) for look to hold under the
  // loading bar while the fetch runs (null); else fetching's, the fetch's answer itself.
  function firstRows(path, fetching) {
    let fetched = false;
    const done = fetching.then(r => { fetched = true; return r; });
    const kept = request('workspace/main-status', { workspace: path, fetch: '0' }).then(k => {
      const l = k.ok && { at: Date.now(), repos: wbutil.mainRepos(k.json), queued: wbutil.mainQueued(k.json), title: String((k.json && k.json.title) || ''), none: false, pending: false };
      if (fetched || !l || !l.repos.length) return done;
      lags.set(path, l);
      return null;
    });
    return Promise.race([kept, done]);
  }

  // tildePath shortens a home directory to ~.
  const tildePath = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');

  // sendRound sends the drafts of a workspace (the current one by default) as one round asking for
  // changes, as Submit Review… does with no summary and every file, and says how it went. It is a
  // hold (CB.notify.hold): Workbench sends it at 0, and its Undo sends nothing and the drafts stay
  // drafts. A round the agent cannot take now is queued, and its Undo takes it back for as long as it
  // is not delivered. A second send while one is held is the same send. From the click until the
  // agent's tab shows, a Terminals pane with no tab says so (CB.term.starting): "Sending round N…"
  // with an Undo of the same hold, then "Starting the agent…", never the first-run "No terminal" in
  // between (Z7-22).
  const held = new Map();
  // askHandoff types one line into the ticket's idle session asking it to hand its work off for
  // review (POST /api/tickets/message), as a hold (CB.notify.hold) whose Undo sends nothing. A second
  // click while one is held is the same ask. It answers whether the line went.
  const asking = new Map();
  function askHandoff(root) {
    const st = root && CB.reviews ? CB.reviews.state(root) || {} : {}, key = st.key || '';
    if (!key) return Promise.resolve(false);
    if (asking.has(root)) return asking.get(root);
    const p = CB.notify.hold({ key, text: `Asking ${key}'s agent to hand off for review`, done: `Asked ${key}'s agent to hand off for review`, failed: 'Not asked',
      undone: `${key}'s agent was not asked`, commit: { method: 'POST', url: '/api/tickets/message', body: { key, text: R.handoffAsk(key) } } })
      .then(o => o.state === 'done')
      .finally(() => asking.delete(root));
    asking.set(root, p);
    return p;
  }
  const term = () => (CB.term && typeof CB.term.starting === 'function' ? CB.term : null);
  function sendRound(root = CB.reviews && CB.reviews.workspace()) {
    const RV = CB.reviews;
    if (!RV || !root) return Promise.resolve(null);
    if (held.has(root)) return held.get(root);
    const st = RV.state(root) || {}, n = R.nextRound(st).n, hold = typeof RV.hold === 'function' ? RV.hold : () => {};
    // every surface reads the round as sending from the click on, Undo taking the mark back
    hold(root, n);
    const size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {};
    const out = CB.notify.hold({
      key: st.key || '', place: { view: 'rounds', ref: String(n) }, text: R.holdText(n, st.key || ''), done: `Sent round ${n}`, undone: 'its comments are drafts again',
      commit: { method: 'POST', url: '/api/reviews/submit', body: { workspace: root, ...R.submitBody({ verdict: R.VERDICT_CHANGES }), cols: size.cols || 120, rows: size.rows || 32 } },
    });
    if (term()) term().starting(root, R.sendingText(n), { undo: () => out.cancel() });
    const sending = out.then(o => {
      held.delete(root);
      if (o.state !== 'undone') return deliverRound(root, o);
      if (term()) term().starting(root, '');
      hold(root, 0);
      return null;
    });
    held.set(root, sending);
    return sending;
  }

  // deliverRound reads what the round's send answered (the hold's answer) as Submit Review's does
  async function deliverRound(root, sent) {
    const RV = CB.reviews, st = RV.state(root) || {}, waiting = CB.docComments ? CB.docComments.waiting(root) : '';
    CB.emit('round-sent', { workspace: root });
    const a = sent.answer || {}, body = a.body && typeof a.body === 'object' ? a.body : null;
    const r = { status: a.status || 0, json: body, error: sent.state === 'done' ? '' : (body && body.error) || 'Not sent' };
    await RV.load(root).catch(() => {});
    if (typeof RV.hold === 'function') RV.hold(root, 0);
    const o = R.submitOutcome(r.json, r.status, { key: st.key || '', error: r.error, verdict: R.VERDICT_CHANGES, repoName: repoLabel, waiting, queued: R.queuedRounds(st) });
    const round = +(r.json && r.json.round) || 0;
    // no agent is on its way when the round only queued, was copied as an answer or failed
    if (term() && !(o.ok && !o.queued && !o.answer)) term().starting(root, '');
    if (o.answer) copyAnswer(o.answer, R.answerCopied(o.rounds || [], waiting || `${st.key}'s Claude session`));
    else if (o.queued && round && o.start) return (await sendNow(root, round)) || o; // no session: start one with the round, one action (Z7-03)
    else if (o.queued && round) queuedToast(root, `${o.text}${R.renumbered(+st.round || 0, round)}`, round, o.why);
    else if (o.ok) await sentToast(root, o, r.json, +st.round || 0);
    else if (sent.state === 'done') CB.notify.fail({ key: st.key || '', place: { view: 'rounds' }, text: o.text }); // a send that failed is said by its hold
    readBoard();
    return o;
  }

  // readBoard reads the board again, so the header chip words the round as the queue has it.
  const readBoard = () => { if (CB.dash && typeof CB.dash.refresh === 'function') CB.dash.refresh(); };

  // CB.changes: the review's dialogs and sends, for the Comments and Rounds panes (comments.js,
  // rounds.js) and the reviewer's pages (reviewflow.js).
  CB.changes = {
    submitDialog, sendRound, sendNow, reviewSpace, tookBack,
    // footOf is the Changes pane's foot for the workspace at path (reviewutil.reviewFoot), null with none
    footOf,
    githubDialog: (root = CB.reviews && CB.reviews.workspace()) => (reviewSpace(root) ? openPublish(root) : Promise.resolve()),
  };

  // CB.pullMain opens Pull in latest main for a ticket's workspace (open(path)), as the workspace
  // tab's menu does.
  // behind is the head's count of commits behind origin/main ('' for none), for the workspace menu's hint
  CB.pullMain = { open: pullDialog, applies: pullable, behind: () => (pullBtn.classList.contains('hidden') || !pullBtn.hasAttribute('data-n') ? '' : $('.cv-pull-n', pullBtn).textContent) };

  // the badge is read once the changes landed: not beside a switch's read, nor on the kept list it
  // draws first; a workspace shown with no read to wait for (the first one, a project's own) reads it
  // at once
  const lagSettled = () => !changesOut() && !S.leaving;
  CB.on('changes', () => { if (lagSettled()) readLag(); });
  CB.on('workspace', () => { renderPull(); if (lagSettled()) readLag(); });

  showView(view);
})();
