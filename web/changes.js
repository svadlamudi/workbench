'use strict';
// changes.js: the left tool strip's views (#viewProject, #viewChanges) and the Changes view, the
// workspace's changed files grouped by repo like IntelliJ's Commit window, with the review loop on
// top: the review bar (the round, the open comments, the rounds queued with Send Now, and Submit
// Review…, which hands the review, or a part of it, to the workspace's agent through POST
// /api/reviews/submit: in a ticket's workspace any mix of the comments on the plan, on code, on
// captures and on the QA reports and the hand-off, each kind one the reviewer can leave out), each
// repo's drafts, review progress and Submit…, each file's comment count and, unfolded, its comments
// (review.js's CB.reviews), and the Comments chip, which shows the files with comments alone, a
// click on one opening it at its first comment. CB.reviewMode starts reviewing a workspace, and opens Submit Review… and
// Send Now for the review bars of the Plan tab and the Artifacts tab. In a review space, others' PRs
// a worktree each, the bar's button is Submit to GitHub…, which posts the drafts picked as one GitHub
// review per PR (POST /api/reviews/github) instead of sending a round to an agent.

(() => {
  const VIEWS = ['project', 'changes'];
  const SECTION_NAMES = { changes: 'Changes', deleted: 'Deleted Files', unversioned: 'Unversioned Files' };
  const R = reviewutil;
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const START_WAIT = 15000; // ms reviewMode.start waits for a workspace's changes to load
  const ICON_REFRESH = '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M13 8a5 5 0 11-1.5-3.6M13 2.8v2.6h-2.6" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_EXPAND = '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M4.5 6L8 2.5 11.5 6M4.5 10L8 13.5l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_COLLAPSE = '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M5 2.5L8 5.5l3-3M5 13.5L8 10.5l3 3M3 8h10" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_MORE = '<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="3.5" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="12.5" r="1.2" fill="currentColor"/></svg>';
  const ICON_BRANCH = '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="4.5" cy="4" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="11.5" cy="12" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4.5 5.8V9a3 3 0 003 3h2.2M11.5 10.2V7a3 3 0 00-3-3H6.3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  const ICON_REPO = '<svg class="ic" viewBox="0 0 16 16"><path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z" fill="none" stroke="#AFB1B3" stroke-width="1.1" stroke-linejoin="round"/><circle cx="11.3" cy="10.3" r="2.3" fill="#E0834F"/></svg>';
  const ICON_CMT = '<svg viewBox="0 0 14 12" width="12" height="11"><path d="M1.5 1h11a.5.5 0 01.5.5v6.5a.5.5 0 01-.5.5H6L3.5 11V8.5h-2A.5.5 0 011 8V1.5a.5.5 0 01.5-.5z" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  const ICON_PULL = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 2.5v7M5 6.8L8 9.8l3-3M3.5 13h9" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const LAG_EVERY = 60000;   // ms between two reads of how far a workspace's repos are behind origin/main, for the badge
  const QUEUED_EVERY = 5000; // the same while its pull is queued, until it leaves the queue

  const stored = store.get('leftTool', 'project');
  let view = stored === '' || VIEWS.includes(stored) ? stored : 'project'; // '' hides the sidebar
  let groups = [], rows = [], sel = null; // what the list shows, and the selected row's key
  let shared = '';                        // the branch all repos shown are on, named once in the bar
  let busy = 0, rootBranch = '';
  let watched = { pid: null, states: new Map() }; // session states of the current workspace
  const lags = new Map();        // workspace path → {at, repos, queued, none, pending}: its repos against origin/main as of the last fetch, its queued pull, none once the server says it is no ticket's
  let pullOff = false;           // the server has no Pull in latest main: no route, or its ticket routes are off
  let lagTimer = 0;              // reads the shown workspace's status again while its pull is queued
  const collapsedBy = new Map(); // pid → keys of collapsed headers
  const allBase = new Map();     // pid → the base All returns to from Uncommitted
  const unfoldedBy = new Map();  // pid → keys of the file rows whose comments show under them
  const commentsOnlyBy = new Map(); // pid → whether the Comments chip shows the files with comments alone
  let filtering = false;         // the list as last drawn shows the files with comments alone

  const side = $('#sidebar'), split = $('#splitSide'), pv = $('#viewProject'), cv = $('#viewChanges');
  cv.innerHTML = `<div class="panel-head cv-head">
      <span class="cv-title">Changes</span>
      <span class="cv-seg"><button data-scope="all" title="Changes against the base branch">All</button><button data-scope="local" title="Uncommitted changes only, against HEAD">Uncommitted</button></span>
      <span class="spacer"></span>
      <div class="panel-actions">
        <button class="icon-btn" data-act="refresh" title="Refresh">${ICON_REFRESH}</button>
        <button class="icon-btn" data-act="expand" title="Expand All">${ICON_EXPAND}</button>
        <button class="icon-btn" data-act="collapse" title="Collapse All">${ICON_COLLAPSE}</button>
        <button class="icon-btn cv-more" data-act="more" data-menu title="More Actions">${ICON_MORE}</button>
      </div>
    </div>
    <div class="cv-rd hidden"></div>
    <div class="cv-rv hidden"><span class="cv-rv-text"></span><button class="tbtn hidden" data-act="sendnow">Send Now</button><button class="tbtn" data-act="submit" title="Hand the review to the workspace's agent: request changes, or approve">Submit Review… <span class="n hidden"></span></button></div>
    <div class="cv-bar"><button class="cv-base" data-act="base" data-menu title="Branch to compare with">${ICON_BRANCH}<span class="cv-branchname"></span><span class="cv-dim">vs</span><span class="cv-basename"></span><span class="chev-d"></span></button><button class="cv-pull hidden" data-act="pull" aria-haspopup="dialog">${ICON_PULL}<span class="cv-pull-label">Pull in latest main</span><span class="cv-pull-n hidden"></span></button><button class="cv-chip hidden" data-act="comments" aria-pressed="false">${ICON_CMT}<span class="cv-chip-text"></span></button><span class="cv-sum"></span></div>
    <div class="cv-list" id="cvList" tabindex="0"></div>`;
  const list = $('#cvList'), rvBar = $('.cv-rv', cv), rdBar = $('.cv-rd', cv);

  // ---- a diff of two rounds (roundsutil): the review's rounds kept a snapshot of the code each; the
  // picker shows what changed from one round (or the base) to another (or now) in the list, as files
  // the review tab opens as a diff of those two versions (review.js asks CB.roundView). The rounds
  // picked are kept by workspace, also across a reload; the files are read as they are picked, those
  // up to now again as the changes are.
  const RU = roundsutil;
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
    const q = new URLSearchParams({ workspace: ws, from: s2.from ? String(s2.from) : 'base', to: s2.to ? String(s2.to) : 'now' });
    r.ask = fetch('/api/reviews/rounds/changes?' + q).then(async res => {
      if (res.status === 401) { location.href = '/login.html' + location.hash; return; }
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch { /* a plain message */ }
      if (res.ok && j) { r.data = j; r.err = ''; } else r.err = (j && j.error) || text.trim() || res.statusText;
    }, err => { r.err = err.message || String(err); }).then(() => {
      r.at = Date.now();
      r.ask = null;
      if (curWs() === ws) render();
      CB.emit('round-files', { workspace: ws });
      return r.data;
    });
    return r.ask;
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

  // renderRoundBar shows the picker while the review has rounds with snapshots: what the list shows
  // (the working changes, a round, or now) and, for a round, what it is compared with.
  function renderRoundBar() {
    const ws = curWs(), st = ws && !reviewSpace(ws) ? CB.reviews.state(ws) : null, items = st ? RU.toItems(st) : [];
    rdBar.classList.toggle('hidden', !items.length);
    const s2 = items.length ? roundSel(ws) : null;
    cv.classList.toggle('cv-rdmode', !!s2);
    if (!items.length) return;
    const html = `<span class="cv-rd-lbl">Showing</span><button class="cv-rd-btn${s2 ? ' on' : ''}" data-act="rdto" data-menu title="Pick a review round to see what changed in it">${esc(s2 ? RU.sideName(s2.to, 'to') : 'Working changes')}<span class="chev-d"></span></button>`
      + (s2 ? `<span class="cv-dim">vs</span><button class="cv-rd-btn" data-act="rdfrom" data-menu title="Pick what the round is compared with">${esc(RU.sideName(s2.from, 'from'))}<span class="chev-d"></span></button>`
        + '<span class="spacer"></span><button class="tbtn cv-rd-back" data-act="rdclear" title="Back to the working changes">Working changes</button>' : '');
    if (rdBar._html !== html) { rdBar._html = html; rdBar.innerHTML = html; }
  }

  // openRoundMenu picks the newer side (which 'to': the working changes, now or a round) or the older
  // one ('from': an earlier round or the base).
  function openRoundMenu(anchor, which) {
    const ws = curWs(), st = ws ? CB.reviews.state(ws) : null, s2 = roundSel(ws);
    if (!st) return;
    const item = (label, sub, on, action) => ({ html: `<span class="mcheck">${on ? '✓' : ''}</span><span>${esc(label)}</span>${sub ? `<span class="msub">${esc(sub)}</span>` : ''}`, action });
    const items = which === 'to'
      ? [item('Working changes', `against ${(S.changes && S.changes.base) || 'the base'}`, !s2, () => setRound(ws, null)), 'sep',
        ...RU.toItems(st).map(i => item(i.label, i.sub, !!s2 && s2.to === i.to, () => setRound(ws, { to: i.to, from: RU.defaultFrom(st, i.to) })))]
      : RU.fromItems(st, s2 ? s2.to : 0).map(i => item(i.label, '', !!s2 && s2.from === i.from, () => setRound(ws, { to: s2.to, from: i.from })));
    showMenu(anchor, items);
  }

  rdBar.addEventListener('click', e => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    if (b.dataset.act === 'rdto') openRoundMenu(b, 'to');
    else if (b.dataset.act === 'rdfrom') openRoundMenu(b, 'from');
    else if (b.dataset.act === 'rdclear') setRound(curWs(), null);
  });

  // CB.roundView is the diff of rounds picked, for the review tab and the Rounds tab: get(ws) the
  // rounds picked there ({from, to}, null for the working changes), set(ws, sel) picks them, and
  // changes(ws) their files as GET /api/changes answers (null while not read), and
  // show(ws, sel) shows the Changes view on that diff.
  CB.roundView = { get: roundSel, set: setRound, changes: roundChanges, load: (ws, s2) => loadRound(ws, s2),
    show: (ws, s2) => { if (view !== 'changes') showView('changes'); setRound(ws, s2); } };

  // ---- views

  // showView shows a sidebar view ('' hides the sidebar), optionally focusing it.
  function showView(v, { focus = false } = {}) {
    view = v;
    store.set('leftTool', v);
    CB.emit('sideview', { view: v });
    side.classList.toggle('hidden', !v);
    split.classList.toggle('hidden', !v);
    pv.classList.toggle('hidden', v !== 'project');
    cv.classList.toggle('hidden', v !== 'changes');
    for (const b of document.querySelectorAll('#toolstrip [data-view]')) b.classList.toggle('active', b.dataset.view === v);
    if (v === 'changes') { render(); refresh(); }
    if (focus && v) (v === 'project' ? $('#tree') : list).focus();
  }

  // toggleView is Alt+1 and Alt+0, as in IntelliJ: show and focus the view, or hide it when it has
  // the focus already.
  function toggleView(v) {
    if (view === v && (v === 'project' ? pv : cv).contains(document.activeElement)) { showView(''); focusEditor(); }
    else showView(v, { focus: true });
  }

  // ---- the Changes list

  const collapsed = () => {
    let set = collapsedBy.get(S.pid);
    if (!set) collapsedBy.set(S.pid, set = new Set());
    return set;
  };

  const unfolded = () => {
    let set = unfoldedBy.get(S.pid);
    if (!set) unfoldedBy.set(S.pid, set = new Set());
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

  // withComments gives each file row its comments (found, fileComments' or roundComments'): their
  // count, of drafts and outdated ones, its GitHub threads' and the first of either, which the
  // Comments filter opens it at; and puts the rows of the review comments of the files unfolded
  // under them.
  function withComments(base, found) {
    if (!found.byFile.size && !found.github.size) return base;
    const out = [], open = unfolded(), round = found.round;
    for (const r of base) {
      const mine = r.kind === 'file' ? found.byFile.get(r.file.rel) : null, gh = r.kind === 'file' ? found.github.get(r.file.path) : null;
      if (!mine && !gh) { out.push(r); continue; }
      const row = {
        ...r, comments: mine ? mine.length : 0, github: gh ? gh.length : 0, round, open: !!mine && open.has(r.key),
        drafts: mine && !round ? mine.filter(c => c.status === 'draft').length : 0, outdated: mine && !round ? mine.filter(c => c.status === 'outdated').length : 0,
        first: mine ? { id: mine[0].id } : { github: gh[0] },
      };
      out.push(row);
      if (row.open) for (const c of mine) out.push({ kind: 'comment', key: 'c:' + c.id, depth: r.depth + 1, comment: c, file: r.file, parent: r.key, round });
    }
    return out;
  }

  // commentsOnly reports whether the Comments chip is on in the project shown, as it was left there,
  // also across a reload (`commentsOnly.<project>`).
  function commentsOnly() {
    if (!S.pid) return false;
    if (!commentsOnlyBy.has(S.pid)) commentsOnlyBy.set(S.pid, !!store.get('commentsOnly.' + S.pid, false));
    return commentsOnlyBy.get(S.pid);
  }

  // setCommentsOnly shows the files with comments alone (on), or every file again.
  function setCommentsOnly(on) {
    if (!S.pid || commentsOnly() === on) return;
    commentsOnlyBy.set(S.pid, on);
    store.set('commentsOnly.' + S.pid, on);
    list.scrollTop = 0;
    render();
  }

  // renderChip shows the Comments chip while some changed file has comments (files, of found:
  // fileComments' or roundComments'), pressed while it filters the list.
  function renderChip(files, found) {
    const chip = $('.cv-chip', cv), c = wbutil.commentsChip(files, { on: filtering, round: found.round, github: found.github.size > 0 });
    chip.classList.toggle('hidden', c.hidden);
    chip.classList.toggle('on', filtering);
    chip.setAttribute('aria-pressed', String(filtering));
    chip.title = c.title;
    $('.cv-chip-text', chip).textContent = c.text;
  }

  // toggleComments unfolds or folds a file row's comments; a comment selected goes up to its file.
  function toggleComments(key) {
    const set = unfolded();
    if (set.has(key)) {
      set.delete(key);
      if (rows.some(r => r.key === sel && r.parent === key)) sel = key;
    } else set.add(key);
    render();
  }

  // renderReviewBar shows the review's round, its open comments (those on captures and documents too,
  // which its tooltip names by kind; a click on them opens the Rounds tab, rounds.js), the rounds queued to reach the agent with Send Now (its title
  // the answer that hands the round to a session waiting at its gate), and Submit Review…, badged with
  // the new comments of every kind, where the server has the review routes: the parts the Plan tab's
  // and the Artifacts tab's bars draw too (CB.docComments.bar).
  function renderReviewBar() {
    renderRoundBar();
    const on = !!(CB.reviews && CB.reviews.available() && S.pid);
    rvBar.classList.toggle('hidden', !on);
    if (!on) return;
    const space = reviewSpace(CB.reviews.workspace()), label = $('[data-act="submit"]', rvBar).firstChild;
    label.nodeValue = space ? 'Submit to GitHub… ' : 'Submit Review… ';
    if (space) { renderGitHubBar(space); return; }
    const st = CB.reviews.state(), text = $('.cv-rv-text', rvBar), queued = st ? R.queuedRounds(st) : [];
    const next = st && (queued.length ? { n: Math.max(1, st.round || 1), again: false } : R.nextRound(st)), n = st ? R.commentCounts(st.comments) : null;
    text.textContent = st ? R.barText(next.n, n, next.again, queued.map(r => r.n)) : 'Review';
    const rounds = !!(CB.rounds && CB.rounds.offered());
    text.title = st ? [R.roundsTip(st, repoLabel), R.kindsText(n), rounds ? 'Click to see every round, its comments and what changed after it' : ''].filter(Boolean).join('\n') : '';
    text.classList.toggle('rd-opens', rounds);
    const send = $('[data-act="sendnow"]', rvBar), key = (st && st.key) || '';
    send.classList.toggle('hidden', !queued.length);
    send.title = queued.length ? R.sendNowTitle(st, key, CB.docComments ? CB.docComments.waiting(CB.reviews.workspace()) : '') : '';
    const submit = $('[data-act="submit"]', rvBar), sb = R.submitButton(st, key), badge = $('.n', submit);
    submit.classList.toggle('primary', sb.primary);
    submit.title = sb.title;
    badge.textContent = sb.badge ? sb.badge.toLocaleString() : '';
    badge.classList.toggle('hidden', !sb.badge);
  }

  // reviewSpace is a review space's mark (CB.ws.askSpace) where the workspace at path is one, else null.
  function reviewSpace(path) {
    const mark = path && CB.ws && typeof CB.ws.askSpace === 'function' ? CB.ws.askSpace(path) : null;
    return mark && mark.kind === 'review' ? mark : null;
  }

  // renderGitHubBar is the review bar of a review space: its drafts and those posted, and Submit to
  // GitHub… (reviewutil.githubButton), with no rounds to send.
  function renderGitHubBar(space) {
    const st = CB.reviews.state(), text = $('.cv-rv-text', rvBar), b = R.githubButton(st, space.prs);
    const posted = st ? st.comments.filter(c => c && c.github).length : 0;
    text.textContent = `${b.badge ? plural(b.badge, 'draft') : 'No drafts'}${posted ? ` · ${posted.toLocaleString()} on GitHub` : ''}`;
    text.title = 'Your comments here are drafts of a review on GitHub: Submit to GitHub… posts them, one review per pull request';
    text.classList.remove('rd-opens');
    $('[data-act="sendnow"]', rvBar).classList.add('hidden');
    const submit = $('[data-act="submit"]', rvBar), badge = $('.n', submit);
    submit.classList.toggle('primary', b.primary);
    submit.title = b.title;
    badge.textContent = b.badge ? b.badge.toLocaleString() : '';
    badge.classList.toggle('hidden', !b.badge);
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
    else toast(o.text, o.ok ? 4000 : 8000);
    return o;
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

  // renderHead fills the header and the bar: the branch all repos share, the base, and the counts
  // (deleted files count as changed files, though they have no changes to review).
  function renderHead() {
    const c = S.changes;
    for (const b of cv.querySelectorAll('.cv-seg button')) b.classList.toggle('on', (b.dataset.scope === 'local') === (S.base === 'HEAD'));
    const base = c && c.base ? c.base : S.base || 'default';
    $('.cv-basename', cv).textContent = base;
    $('.cv-branchname', cv).textContent = shared;
    $('.cv-base', cv).title = shared ? `${shared}, changes against ${base}: pick the branch to compare with` : 'Branch to compare with';
    const n = c ? c.files.length + (Array.isArray(c.deleted) ? c.deleted.length : 0) : 0, total = S.chgStops.length;
    const done = n ? S.chgStops.filter(st => S.reviewed.has(st.key)).length : 0;
    const rd = S.pid ? roundShown() : null, t = rd && rd.read.data && !rd.read.data.none ? RU.changesTotals(rd.read.data) : null;
    $('.cv-sum', cv).textContent = rd ? (t && t.files ? `${t.files.toLocaleString()} file${t.files === 1 ? '' : 's'} · +${t.adds.toLocaleString()} −${t.dels.toLocaleString()}` : '') : n ? wbutil.changesSummary(n, total, done) : '';
    cv.classList.toggle('cv-off', !S.pid);
    renderReviewBar();
    renderPull();
  }

  // noProjectText says why there is no project, as the workspace tab tells it (its ticket workspace
  // is still being created, its ticket session exited, its directory is gone), or that there is none.
  function noProjectText() {
    const ws = CB.ws && CB.ws.active();
    const t = ws && CB.ws.list().find(x => x.path === ws.path);
    if (t && t.note) return esc(t.note);
    if (t && t.state === 'pending') return `Waiting for the workspace of ${esc(t.key || t.name)}`;
    if (t && t.state === 'gone') return `${esc(t.name)} is no longer a project`;
    return 'No project';
  }

  // listed is what the list has to show: the diff of rounds picked (rd, its files rdata) or the
  // working changes, else a message in their place (msg); the groups of the changed files (all), the
  // comments counted on them (found) and the groups of the files with comments (commented, files of
  // them), which the Comments chip filters to.
  function listed() {
    const rd = S.pid ? roundShown() : null, rdata = rd && rd.read.data && !rd.read.data.none ? rd.read.data : null;
    let msg = '';
    if (!S.pid) msg = noProjectText();
    else if (rd) msg = rd.read.err ? esc(`Cannot read ${RU.selText(rd.sel)}: ${rd.read.err}`) : !rd.read.data ? '<span class="spin"></span>Loading the round\'s changes…' : rd.read.data.none ? esc(rd.read.data.none) : '';
    else if (!S.changes || S.changes.indexing) msg = '<span class="spin"></span>Loading changes…';
    const all = msg ? [] : wbutil.groupChanges(rdata ? RU.asChanges(rdata, rd.ws) : S.changes, repoHints());
    const found = rd ? roundComments(rd) : fileComments(), commented = wbutil.onlyFiles(all, f => hasComments(found, f));
    return { rd, rdata, msg, all, found, commented, files: commented.reduce((n, g) => n + g.count, 0) };
  }

  function render() {
    if (view !== 'changes') return;
    const { rd, rdata, msg: why, all, found, commented, files } = listed();
    let msg = why;
    shared = wbutil.sharedBranch(all);
    filtering = files > 0 && commentsOnly();
    groups = filtering ? commented : all;
    renderHead();
    renderChip(files, found);
    if (!msg && !groups.length) msg = rd ? esc(`No changes: ${RU.selText(rd.sel)}`) : esc(wbutil.noChangesText(S.changes.base));
    rows = msg ? [] : withComments(wbutil.changeRows(groups, collapsed()), found);
    if (msg) { list.innerHTML = `<div class="cv-msg">${msg}</div>`; return; }
    if (rd) {
      const errs = rdata.repos.filter(r => r.error).map(r => `${repoLabel(r.repo)}: ${r.error}`);
      list.innerHTML = rows.map(r => rowHTML(r, new Map(), new Map(), true)).join('') + errs.map(t => `<div class="cv-msg cv-rd-err">${esc(t)}</div>`).join('');
      return;
    }
    const counts = wbutil.reviewCounts(S.chgStops, S.reviewed), st = reviewState();
    const progress = R.repoProgress(all, st ? st.comments : [], S.chgStops, S.reviewed);
    list.innerHTML = rows.map(r => rowHTML(r, counts, progress)).join('');
  }

  function rowHTML(r, counts, progress, round = false) {
    const cls = ['trow'];
    if (r.key === sel) cls.push('sel');
    const start = `data-k="${esc(r.key)}" style="padding-left:${6 + r.depth * 18}px"`;
    if (r.kind === 'repo') {
      const g = r.group, pr = progress.get(g.repo) || {};
      cls.push('cv-repo');
      if (r.open) cls.push('open');
      const name = repoLabel(g.repo);
      const tip = `${g.repo || 'Project root'}${g.branch ? ' on ' + g.branch : ''}${g.base ? ', changes against ' + g.base : ''}`;
      // a repo's drafts and changes reviewed of all, and Submit… for a round of its files alone
      const drafts = pr.drafts ? `<span class="cv-cmt draft" title="${pr.drafts} draft${pr.drafts === 1 ? '' : 's'} not sent yet">${ICON_CMT}${pr.drafts}</span>` : '';
      const done = pr.total ? `<span class="cv-rprog${pr.done === pr.total ? ' all' : ''}" title="${pr.done} of ${pr.total} change${pr.total === 1 ? '' : 's'} reviewed">${pr.done}/${pr.total}</span>` : '';
      const submit = !round && CB.reviews && CB.reviews.available() ? `<button class="tbtn cv-rsub${pr.drafts ? ' on' : ''}" data-repo="${esc(g.repo)}" title="${esc(`Submit ${name}…: send the review of ${name}'s files to the agent`)}" aria-label="${esc(`Submit ${name}…`)}">Submit…</button>` : '';
      // The bar names the branch all repos share and the base: a row shows only what differs
      return `<div class="${cls.join(' ')}" ${start} title="${esc(tip)}"><span class="tw">${ICON.chev}</span>${ICON_REPO}<span class="tn">${esc(name)}</span>`
        + (g.branch && g.branch !== shared ? `<span class="cv-branch">${esc(g.branch)}</span>` : '')
        + (g.dirty ? '<span class="tdirty" title="Uncommitted changes">★</span>' : '')
        + (g.base && g.base !== S.changes.base ? `<span class="cv-vs">vs ${esc(g.base)}</span>` : '')
        + `<span class="cv-rmeta">${drafts}${done}<span class="cv-n">${g.count.toLocaleString()}</span></span>${submit}</div>`;
    }
    if (r.kind === 'section') {
      cls.push('cv-sec', 'cv-sec-' + r.section);
      if (r.open) cls.push('open');
      return `<div class="${cls.join(' ')}" ${start}><span class="tw">${ICON.chev}</span><span class="tn">${SECTION_NAMES[r.section]}</span>`
        + `<span class="cv-n">${r.count.toLocaleString()} file${r.count === 1 ? '' : 's'}</span></div>`;
    }
    if (r.kind === 'comment') {
      // in a diff of rounds, a comment's lines are those of its round's version: the row names the round
      const c = r.comment, where = r.round ? `Round ${c.round}` : R.lineLabel(c.start, c.end) + (R.commentSide(c.side) === 'old' ? ' (base)' : '');
      cls.push('cv-cm', 'cv-cm-' + c.status);
      const by = R.authorLabel(c);
      return `<div class="${cls.join(' ')}" ${start} data-cid="${esc(String(c.id))}" data-cpath="${esc(r.file.path)}" title="${esc(`${R.statusLabel(c.status)}${by ? ` · ${by}` : ''} · ${where}\n${c.body || ''}`)}">`
        + `<span class="tw"></span><span class="cv-cm-dot"></span><span class="cv-cm-where">${esc(r.round ? `R${c.round}` : R.lineLabel(c.start, c.end))}</span>${by ? `<span class="cb-cm-author">${esc(by)}</span>` : ''}<span class="tn">${esc(String(c.body || '').trim().split('\n')[0])}</span></div>`;
    }
    const f = r.file, rel = wbutil.inRepo(f.rel, r.repo), name = basename(rel), dir = dirname(rel);
    if (r.open) cls.push('open');
    // a file with comments unfolds them under it, its twisty showing
    const tw = `<span class="tw">${r.comments ? ICON.chev : ''}</span>`;
    const live = r.comments - (r.outdated || 0), cmtTip = [live && `${live} open comment${live === 1 ? '' : 's'}`, r.drafts && `${r.drafts} not sent yet`, r.outdated && `${r.outdated} outdated`].filter(Boolean).join(', ');
    const cmts = (!r.comments ? '' : r.round ? `<span class="cv-cmt" title="${r.comments} comment${r.comments === 1 ? '' : 's'} sent with these rounds">${ICON_CMT}${r.comments}</span>`
      : `<span class="cv-cmt${r.drafts ? ' draft' : ''}" title="${cmtTip}">${ICON_CMT}${r.comments}</span>`)
      + (r.github ? `<span class="cv-cmt gh" title="${r.github} unresolved comment${r.github === 1 ? '' : 's'} on GitHub">${ICON_CMT}${r.github}</span>` : '');
    if (r.deleted) {
      cls.push('cv-file', 'cv-D');
      return `<div class="${cls.join(' ')}" ${start} data-gone="${esc(f.path)}" title="${esc(`${f.rel} (deleted)`)}">${tw}${fileIcon(name)}<span class="tn">${esc(name)}</span>`
        + (dir ? `<span class="tpath">${esc(dir)}</span>` : '') + cmts + '</div>';
    }
    const rc = counts.get(f.path);
    cls.push('cv-file', f.untracked ? 'cv-U' : f.status === 'A' ? 'cv-A' : 'cv-M');
    if (rc && rc.done === rc.total) cls.push('cv-done');
    const tip = `${f.rel} (${f.untracked ? 'unversioned' : f.status === 'A' ? 'added' : 'modified'})${rc ? `\n${rc.done}/${rc.total} change${rc.total === 1 ? '' : 's'} reviewed` : ''}${round ? `\n${RU.selText(roundSel())}` : ''}`;
    return `<div class="${cls.join(' ')}" ${start} data-path="${esc(f.path)}" title="${esc(tip)}">${tw}${fileIcon(name)}<span class="tn">${esc(name)}</span>`
      + (dir ? `<span class="tpath">${esc(dir)}</span>` : '') + cmts + '</div>';
  }

  function select(key, scroll) {
    sel = key;
    for (const el of list.querySelectorAll('.trow')) el.classList.toggle('sel', el.dataset.k === key);
    if (scroll) reveal(list.querySelector('.trow.sel'), list);
  }

  // toggle folds or unfolds a header; a selection inside a folded header moves up to it.
  function toggle(key) {
    const set = collapsed();
    if (set.has(key)) set.delete(key);
    else {
      set.add(key);
      const i = rows.findIndex(r => r.key === key);
      for (let j = i + 1; i >= 0 && j < rows.length && rows[j].depth > rows[i].depth; j++) if (rows[j].key === sel) sel = key;
    }
    render();
  }

  function collapseAll() {
    const set = collapsed();
    for (const g of groups) set.add('r:' + g.repo);
    const i = rows.findIndex(r => r.key === sel);
    for (let j = i; j >= 0; j--) if (rows[j].depth === 0) { sel = rows[j].key; break; }
    render();
  }

  // openChange shows a changed file's diff against the base at its first difference, like a click in
  // IntelliJ's Commit window: in the one reusable review preview tab (groups.js, review.js), which
  // shows a deleted file's base version beside an empty side.
  function openChange(path, focus, push = true) {
    CB.groups.open(path, { kind: 'review', preview: true, focus, push }).catch(() => {});
  }

  // openFile opens a file row: while the Comments chip filters the list, at its first comment, a
  // review comment in its review tab or a GitHub thread as the PRs tab goes to it; else its diff.
  function openFile(r, focus, push = true) {
    if (filtering && r.first && r.first.id) openComment(r.file.path, r.first.id, focus);
    else if (filtering && r.first && r.first.github) CB.prs.open(r.first.github);
    else openChange(r.file.path, focus, push);
  }

  // openMoreMenu holds the header's actions its width has no room for, Pull In Latest Main… and, while
  // agents left drafts in the review, Reword Reviewer Drafts… (review.js).
  function openMoreMenu(anchor) {
    const item = (label, action, check = '') => ({ html: `<span class="mcheck">${check}</span><span>${label}</span>`, action });
    const items = [];
    if (!$('.cv-seg', cv).offsetWidth) {
      const local = S.base === 'HEAD';
      items.push(item('All Changes', () => setScope(false), local ? '' : '✓'), item('Uncommitted Changes', () => setScope(true), local ? '✓' : ''), 'sep');
    }
    items.push(item('Refresh', () => { refresh(); }), item('Expand All', () => { collapsed().clear(); render(); }), item('Collapse All', () => collapseAll()));
    const ws = pullSpace();
    if (ws && pullable(ws.path)) items.push('sep', item('Pull In Latest Main…', () => { pullDialog(ws.path); }));
    if (CB.breakup && CB.breakup.offered()) items.push('sep', item('Break Up Changes…', () => { CB.breakup.open(); }));
    if (CB.reviews && CB.reviews.available() && CB.reviews.rewordCount()) items.push('sep', item('Reword Reviewer Drafts…', () => { CB.reviews.rewordDrafts(); }));
    showMenu(anchor, items);
  }

  // toggleReviewedSel marks the selected file, or every file under the selected header, as
  // reviewed, or clears the marks when all are reviewed already.
  function toggleReviewedSel() {
    const paths = new Set(wbutil.filesUnder(groups, sel));
    const keys = S.chgStops.filter(st => paths.has(st.path)).map(st => st.key);
    if (keys.length) setReviewed(keys, keys.some(k => !S.reviewed.has(k)));
  }

  // setScope switches between All (against the base branch) and Uncommitted (against HEAD). Both
  // live in the base the top bar's menu picks; All returns to the base picked before.
  function setScope(local) {
    if (!S.pid || (S.base === 'HEAD') === local) return;
    if (local) { allBase.set(S.pid, S.base); S.base = 'HEAD'; }
    else S.base = allBase.get(S.pid) || '';
    store.set('base.' + S.pid, S.base);
    renderHead();
    refresh();
  }

  async function refresh() {
    if (!S.pid) return;
    const rd = roundShown();
    if (rd) loadRound(rd.ws, rd.sel, true);
    const b = $('[data-act="refresh"]', cv);
    busy++; b.classList.add('busy');
    try { await loadChanges(); } finally { if (--busy === 0) b.classList.remove('busy'); }
  }

  // ---- events

  $('#toolstrip').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.view) showView(view === b.dataset.view ? '' : b.dataset.view, { focus: view !== b.dataset.view });
  });

  cv.querySelector('.cv-head').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.scope) setScope(b.dataset.scope === 'local');
    else if (b.dataset.act === 'refresh') refresh();
    else if (b.dataset.act === 'expand') { collapsed().clear(); render(); }
    else if (b.dataset.act === 'collapse') collapseAll();
    else if (b.dataset.act === 'more') openMoreMenu(b);
  });
  $('.cv-base', cv).addEventListener('click', e => { if (S.pid) openBaseMenu(e.currentTarget); });
  $('.cv-chip', cv).addEventListener('click', () => setCommentsOnly(!filtering));
  for (const b of pullButtons()) b.addEventListener('click', () => { const ws = pullSpace(); if (ws) pullDialog(ws.path); });
  rvBar.addEventListener('click', e => {
    if (e.target.closest('[data-act="submit"]')) submitDialog();
    else if (e.target.closest('[data-act="sendnow"]')) sendNow();
    else if (e.target.closest('.cv-rv-text.rd-opens')) CB.rounds.show();
  });

  list.addEventListener('click', e => {
    const sub = e.target.closest('.cv-rsub');
    if (sub) { submitDialog(undefined, { repo: sub.dataset.repo }); return; }
    const row = e.target.closest('.trow');
    if (!row) return;
    select(row.dataset.k);
    if (row.dataset.cid) { openComment(row.dataset.cpath, row.dataset.cid, false); return; }
    const r = rows.find(x => x.key === row.dataset.k);
    if (r && r.kind === 'file' && e.target.closest('.tw') && r.comments) { toggleComments(r.key); return; }
    if (r && r.kind === 'file') openFile(r, false);
    else toggle(row.dataset.k);
  });
  list.addEventListener('dblclick', e => {
    if (e.target.closest('.cv-rsub')) return;
    const row = e.target.closest('.trow[data-path], .trow[data-gone], .trow[data-cid]');
    const r = row && rows.find(x => x.key === row.dataset.k);
    if (row && row.dataset.cid) openComment(row.dataset.cpath, row.dataset.cid, true);
    else if (r && !e.target.closest('.tw')) openFile(r, true, false);
  });
  list.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const page = Math.max(1, Math.floor(list.clientHeight / 22) - 1);
    let k = null;
    switch (e.key) {
      case 'ArrowDown': k = wbutil.stepRow(rows, sel, 1); break;
      case 'ArrowUp': k = wbutil.stepRow(rows, sel, -1); break;
      case 'PageDown': k = wbutil.stepRow(rows, sel, page); break;
      case 'PageUp': k = wbutil.stepRow(rows, sel, -page); break;
      case 'Home': k = rows.length ? rows[0].key : null; break;
      case 'End': k = rows.length ? rows[rows.length - 1].key : null; break;
      case 'ArrowRight':
      case 'ArrowLeft': {
        const i = rows.findIndex(x => x.key === sel), r = rows[i], right = e.key === 'ArrowRight';
        // a file's comments unfold like a header's rows; a comment steps out to its file
        if (r && r.kind === 'comment') { if (!right) k = r.parent; break; }
        if (r && r.comments && right) { if (!r.open) toggleComments(r.key); else k = rows[i + 1] ? rows[i + 1].key : null; break; }
        if (r && r.comments && r.open) { toggleComments(r.key); break; }
        const step = wbutil.sideStep(rows, sel, right ? 1 : -1);
        if (step.toggle) toggle(step.toggle);
        k = step.select || null;
        break;
      }
      case 'Enter': {
        const r = rows.find(x => x.key === sel);
        if (r && r.kind === 'comment') openComment(r.file.path, r.comment.id, true);
        else if (r && r.kind === 'file') openFile(r, true);
        else if (r) toggle(r.key);
        break;
      }
      default: return;
    }
    e.preventDefault();
    if (k) select(k, true);
  });

  CB.on('changes', () => { const rd = S.pid ? roundShown() : null; if (rd && !rd.sel.to && rd.read.at) loadRound(rd.ws, rd.sel, true); render(); });
  CB.on('project', () => { sel = null; render(); });
  // The list follows the review tab: a review tab moving to another file (its own arrows, F7 into the
  // next file) or brought to the front selects that file's row, without taking the focus
  const followReview = path => {
    if (!path || view !== 'changes') return;
    const r = rows.find(x => x.kind === 'file' && x.file && x.file.path === path);
    if (r && r.key !== sel) select(r.key, true);
  };
  CB.on('review', d => followReview(d && d.path));
  CB.on('active', d => { if (d && d.kind === 'review') followReview(d.path); });
  CB.on('workspace', render);
  CB.on('reviews', d => { if (d && (d.off || !CB.reviews || d.workspace === CB.reviews.workspace())) render(); });
  CB.on('askspaces', () => renderReviewBar()); // a review space known now has Submit to GitHub…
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
  addEventListener('focus', () => { if (view === 'changes') refresh(); });

  const alt = (e, code) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === code && !document.querySelector('.modal');
  CB.chords.push(
    { match: e => alt(e, 'Digit1'), run: () => toggleView('project') },
    { match: e => alt(e, 'Digit0'), run: () => toggleView('changes') },
    // The project tree has to show before it can reveal the open file
    { match: e => alt(e, 'F1'), run: () => { if (view !== 'project') showView('project'); locateInTree(); } },
    { match: e => document.activeElement === list && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && /^[xy]$/i.test(e.key), run: toggleReviewedSel },
    // Esc in the list shows every file again, before the app's Esc takes the keyboard to the editor
    { match: e => document.activeElement === list && filtering && e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && $('#menu').classList.contains('hidden'), run: () => setCommentsOnly(false) },
  );
  CB.help.push(['Alt+0', 'Changes view: the changed files by repo (again: hide the sidebar)'], ['X or Y in the Changes view', 'Mark the selected file, or all files under the selected header, as reviewed (again to clear)'],
    ['Esc in the Changes view', 'Show every file again while the Comments chip shows the files with comments alone']);
  // CB.views: the sidebar's views, for the palette: show(view, {focus}) ('' hides the sidebar),
  // toggle(view) as Alt+1 and Alt+0 do, current() the one shown.
  CB.views = { show: showView, toggle: toggleView, current: () => view };
  // CB.commentsFilter: the Comments chip, for the palette: offered() while a changed file of the
  // project shown has comments, on() whether the list shows those files alone, toggle() as a click on
  // the chip does, showing the Changes view first.
  CB.commentsFilter = {
    offered: () => !!S.pid && listed().files > 0,
    on: () => filtering,
    toggle: () => { if (view !== 'changes') showView('changes'); setCommentsOnly(!filtering); },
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
  // to be saved or cancelled first.
  async function submitDialog(root, { repo = null } = {}) {
    const RV = CB.reviews;
    root = root || (RV && RV.workspace());
    if (!RV || !RV.available() || !root) { toast('Reviews are not available here'); return; }
    const space = reviewSpace(root);
    if (space) { await githubDialog(root, space); return; }
    let st = RV.state(root);
    try { st = await RV.load(root, { maxAge: 3000 }); } catch (err) { if (!st) { toast('Cannot load the review: ' + err.message, 5000); return; } }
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
    m.innerHTML = `<div class="form"><h2>Submit Review</h2><div class="dc-title"></div>
      <label>Summary</label>
      <textarea class="rs-summary" rows="3" spellcheck="true" placeholder="Overall feedback for the agent (Markdown, optional)"></textarea>
      <div class="rs-verdicts">
        <label class="rs-v"><input type="radio" name="rs-verdict" value="${R.VERDICT_CHANGES}"><span><b>Request changes</b><span class="rs-note">The agent gets the comments, researches, implements and verifies again, then asks for another review</span></span></label>
        <label class="rs-v"><input type="radio" name="rs-verdict" value="${R.VERDICT_APPROVE}"><span><b>Approve</b><span class="rs-note">${plan.key ? 'The agent commits and opens draft PRs (or updates them)' : 'Resolves the comments it covers; outside a ticket no agent is told'}</span></span></label>
      </div>
      <div class="rs-scope"><label>Covers</label><div class="rs-kinds hidden"></div><div class="rs-code"><div class="rs-scopes"></div><div class="rs-files hidden"></div></div></div>
      <div class="rs-update hidden"><label>Commits already on the branch</label><div class="rs-urows"></div>
        <div class="rs-unote">Amend folds the changes into the existing commit and force-pushes with --force-with-lease; Follow-up adds a commit and pushes normally.</div></div>
      <div class="rs-plan"></div>
      <div class="rs-out"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn alt hidden"></button><button class="btn primary ok">Submit</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [title, summary, scopeEl, kindsEl, codeEl, scopesEl, filesEl, updateEl, urowsEl, planEl, out, ok, alt, cancel] =
      ['.dc-title', '.rs-summary', '.rs-scope', '.rs-kinds', '.rs-code', '.rs-scopes', '.rs-files', '.rs-update', '.rs-urows', '.rs-plan', '.rs-out', '.ok', '.alt', '.cancel'].map(s => $(s, m));
    CB.attach?.textarea(summary, { kind: 'summary' });
    const radios = [...m.querySelectorAll('input[name="rs-verdict"]')];
    let busy = false, sent = false;
    const start = R.startVerdict(plan, choice, { early });
    for (const r of radios) r.checked = r.value === start;
    const approveRadio = radios.find(r => r.value === R.VERDICT_APPROVE);
    if (early) {
      const label = approveRadio.closest('label');
      approveRadio.disabled = true;
      label.title = earlyWhy;
      label.classList.add('off');
      $('.rs-note', label).textContent = earlyWhy;
    }
    const verdict = () => (radios.find(r => r.checked) || {}).value || start;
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
    const scopeRadio = (value, label, note) => `<label class="rs-s"><input type="radio" name="rs-scope" value="${esc(value)}"><span>${esc(label)}</span><span class="rs-n">${esc(note)}</span></label>`;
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
      scopeEl.classList.toggle('hidden', !gs.length && !under());
      scopesEl.innerHTML = [scopeRadio(R.COVERS_ALL, under() ? 'All code' : 'Everything', counted(under() ? choices.kinds.code : choices.all)),
        ...(gs.length ? [...choices.repos.map(r => scopeRadio(repoValue(r.repo), repoLabel(r.repo), counted(r))), scopeRadio(R.COVERS_FILES, 'Picked files', '')] : [])].join('');
      filesEl.innerHTML = choices.files.map(g => `<div class="rs-frepo">${esc(repoLabel(g.repo))}</div>` + g.files.map(f =>
        `<label class="rs-f"><input type="checkbox" value="${esc(f.rel)}"${choice.files.has(f.rel) ? ' checked' : ''}><span class="rs-fname">${esc(wbutil.inRepo(f.rel, g.repo))}</span>`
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
        + UPDATE_MODES.map(([mode, label]) => `<label><input type="radio" name="rs-update-${i}" value="${mode}"${u.mode === mode ? ' checked' : ''}><span>${label}</span></label>`).join('')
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
      if (unchecked) {
        planEl.innerHTML = '<div>Check what this round sends.</div>';
        ok.disabled = !sent;
        ok.title = sent ? '' : 'Check what this round sends';
        return;
      }
      if (again) parts.push(`<div>${esc(R.againText(st, next.n))}</div>`);
      const row = (name, f) => `<li><span>${esc(name)}</span><span>${esc(R.planText(f))}</span></li>`;
      if (changes && p.open && !again) {
        const docs = roles => p.docs.filter(d => roles.includes(d.role)).map(d => row(d.name, d)).join('');
        parts.push(`<div>${p.open} comment${p.open === 1 ? '' : 's'} go${p.open === 1 ? 'es' : ''} with it${p.drafts && p.drafts < p.open ? ` (${p.drafts} new)` : ''}:</div>`
          + `<ul>${docs(['plan', 'brief'])}${p.files.map(f => row(f.file, f)).join('')}${p.media.map(m => row(m.name, m)).join('')}${docs(['qa', 'handoff'])}</ul>`);
      } else if (changes && !again) parts.push(`<div>No comments are open${scope ? ' in what this round covers' : ''}${p.outdated ? ', and outdated ones ask for nothing alone' : ''}: the summary goes alone.</div>`);
      if (changes && p.outdated && !again) parts.push(`<div>${p.outdated} outdated comment${p.outdated === 1 ? ' goes' : 's go'} along in a section of ${p.outdated === 1 ? 'its' : 'their'} own.</div>`);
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
    };

    const offer = (label, fn) => { alt.textContent = label; alt.onclick = fn; alt.classList.remove('hidden'); };
    const showTerminal = session => { if (session && CB.term && typeof CB.term.show === 'function') offer('Show Terminal', () => { close(); CB.term.show(session); }); };

    async function send(force = false) {
      busy = true;
      ok.disabled = alt.disabled = true;
      out.className = 'rs-out';
      out.innerHTML = '<span class="spin"></span>Submitting…';
      const v = verdict(), scope = scopeNow(), next = R.nextRound(st, summary.value, scope, repoAt), round = v === R.VERDICT_CHANGES && next.again ? next.n : 0;
      const r = await RV.submit(root, R.submitBody({ verdict: v, summary: summary.value, scope, updates: updateRows, force }));
      const o = R.submitOutcome(r.json, r.status, { key: plan.key, error: r.error, verdict: v, scope, repoName: repoLabel, round,
        waiting: CB.docComments ? CB.docComments.waiting(root) : '', queued: R.queuedRounds(st) });
      // an approval held back asks first, the dialog busy until it is answered
      if (o.confirm && await CB.confirm({ title: o.text, ok: 'Approve Anyway' })) return send(true);
      busy = false;
      ok.disabled = alt.disabled = false;
      out.textContent = o.text;
      out.classList.add(o.warn ? 'warn' : o.ok ? 'ok' : 'bad');
      alt.classList.add('hidden');
      if (o.ok) {
        sent = true;
        summary.disabled = true;
        for (const x of m.querySelectorAll('.rs-verdicts input, .rs-scope input, .rs-update input')) x.disabled = true;
        ok.textContent = 'Close';
        ok.onclick = close;
        if (o.sendNow) offer('Send Now', () => sendQueued(r.json && r.json.round));
        else if (o.answer) offer('Copy Answer', () => copyText(o.answer, 'the answer: paste it as your answer to the question'));
        else if (o.copy) offer('Copy Prompt', () => copyText(o.prompt, 'the prompt: paste it there'));
        else showTerminal(o.session);
        ok.focus();
        return;
      }
      if (o.copy) offer('Copy Prompt', () => copyText(o.prompt, 'the prompt: paste it into the session'));
      ok.textContent = o.retry ? 'Retry' : 'Submit';
    }

    // sendQueued is Send Now for the round this dialog queued: the oldest queued round goes at once.
    async function sendQueued(round) {
      alt.disabled = true;
      out.className = 'rs-out';
      out.innerHTML = '<span class="spin"></span>Sending…';
      const queued = R.queuedRounds(RV.state(root) || st), r = await RV.sendNow(root, { round });
      alt.disabled = false;
      const o = R.sendNowOutcome(r.json, r.status, { key: plan.key, error: r.error, queued });
      out.textContent = o.text;
      out.classList.add(o.ok ? 'ok' : 'bad');
      if (o.queued) { if (o.answer) offer('Copy Answer', () => copyText(o.answer, 'the answer: paste it as your answer to the question')); return; }
      alt.classList.add('hidden');
      if (o.ok) showTerminal(o.session);
    }

    // a click outside or Esc asks before throwing away a summary typed and not sent
    let asking = false;
    const dismiss = async () => {
      if (busy || asking) return;
      if (!sent && summary.value.trim()) {
        asking = true;
        const yes = await CB.confirm({ title: 'Discard this review?', text: 'The summary you typed is lost.', ok: 'Discard', danger: true });
        asking = false;
        if (!yes) { summary.focus(); return; }
        if (busy || !m.isConnected) return;
      }
      close();
    };
    back.onclick = dismiss;
    cancel.onclick = () => { if (!busy) close(); };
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

  // githubDialog is Submit to GitHub… of a review space (its directory root, its mark space): its
  // drafts on code grouped by pull request (reviewutil.githubGroups), each with a tick (all ticked),
  // and per PR the review's event, Comment, Approve or Request changes (those two off on your own PR,
  // which GitHub refuses), and its words. What GitHub has of each PR (GET /api/reviews/github) tells
  // which drafts go inline and which, on lines outside its diff, fold into the review's body, and keeps
  // a PR whose head moved or that is closed from going, saying why. Submit posts a review per PR going
  // (POST /api/reviews/github), toasts how each went, tells the board and the PRs tab they changed
  // (cb:github-changed), and closes once all went; else it says which did not and why.
  async function githubDialog(root, space) {
    const RV = CB.reviews;
    let st = RV.state(root);
    try { st = await RV.load(root, { maxAge: 3000 }); } catch (err) { if (!st) { toast('Cannot load the review: ' + err.message, 5000); return; } }
    const { groups, other } = R.githubGroups(st && st.comments, space.prs);
    if (!groups.length) { toast('This review space names no pull requests', 4000); return; }
    const choice = R.githubStart(groups), plans = new Map(), refs = new Map(groups.map(g => [g.url, g.ref]));
    let planState = 'reading', planErr = '', busy = false, done = false;
    document.querySelector('.modal.rv-submit')?.remove();
    const back = $('#modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal rv-submit rv-github';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'rvGitHubHead');
    m.innerHTML = `<div class="form"><h2 id="rvGitHubHead">Submit to GitHub</h2><div class="dc-title"></div>
      <div class="rg-prs"></div><div class="rs-plan rg-note"></div><div class="rs-out"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Submit</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [title, prsEl, note, out, ok, cancel] = ['.dc-title', '.rg-prs', '.rg-note', '.rs-out', '.ok', '.cancel'].map(sel => $(sel, m));
    const nDrafts = groups.reduce((n, g) => n + g.drafts.length, 0);
    title.textContent = [space.key || basename(root), plural(groups.length, 'pull request'), plural(nDrafts, 'draft')].join(' · ');
    const close = () => {
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && document.contains(opener)) opener.focus();
    };

    // draftHTML is a draft's row: its tick, its file in its repo and lines, where it goes once GitHub
    // was read (inline, or folded into the body), its words
    const draftHTML = (g, c) => {
      const plan = plans.get(g.url), where = plan ? (plan.folded || []).includes(c.id) ? 'folded' : 'inline' : '';
      const tip = where === 'folded' ? 'Its lines are outside the pull request\'s diff on GitHub: it goes into the review\'s body, quoted' : where ? 'Goes on its lines in the diff' : '';
      return `<label class="rs-f rg-draft"><input type="checkbox" value="${esc(c.id)}"${choice.picked.has(c.id) ? ' checked' : ''}${done ? ' disabled' : ''}>`
        + `<span class="rs-fname">${esc(wbutil.inRepo(c.file, g.dir))}:${esc(R.lineLabel(c.start, c.end).slice(1))}${R.commentSide(c.side) === 'old' ? ' (base)' : ''}</span>`
        + (where ? `<span class="rg-where" data-where="${where}" title="${esc(tip)}">${where}</span>` : '')
        + `<span class="rs-n rg-words">${esc(String(c.body || '').split('\n')[0].slice(0, 80))}</span></label>`;
    };
    // prHTML is a PR's part: its ref and title (yours, when it is), its drafts, its event and words,
    // and what its review carries or why it does not go (countHTML)
    const prHTML = g => {
      const plan = plans.get(g.url), own = !!(plan && plan.own), ev = choice.events.get(g.url);
      const events = R.githubEvents(own).map(e => `<option value="${e.value}"${e.value === ev ? ' selected' : ''}${e.disabled ? ' disabled' : ''}${e.title ? ` title="${esc(e.title)}"` : ''}>${esc(e.label)}</option>`).join('');
      return `<section class="rg-pr" data-url="${esc(g.url)}"><div class="rg-head"><a class="rg-ref" href="${esc(g.url)}" target="_blank" rel="noopener noreferrer">${esc(g.ref)}</a>`
        + `<span class="rg-title" title="${esc(g.title)}">${esc(g.title)}</span>${own ? '<span class="rg-own" title="You opened it: GitHub takes a comment from you on it, no approval">yours</span>' : ''}</div>`
        + (g.drafts.length ? `<div class="rg-drafts">${g.drafts.map(c => draftHTML(g, c)).join('')}</div>` : '<div class="rs-n">No drafts on it: its review goes alone, if you pick an event or write a few words</div>')
        + `<div class="rg-ev"><select class="rg-event" aria-label="${esc(`${g.ref}'s review`)}"${done ? ' disabled' : ''}>${events}</select>`
        + `<textarea class="rg-body" rows="2" spellcheck="true" placeholder="The review's words (Markdown, optional for an approval or with drafts)"${done ? ' disabled' : ''}></textarea></div>`
        + '<div class="rg-count"></div></section>';
    };
    const renderAll = () => {
      prsEl.innerHTML = groups.map(prHTML).join('');
      for (const sec of prsEl.querySelectorAll('.rg-pr')) $('.rg-body', sec).value = choice.bodies.get(sec.dataset.url) || '';
      renderCounts();
    };
    // renderCounts says what each PR's review carries, or why it does not go, and what Submit posts
    const renderCounts = () => {
      for (const sec of prsEl.querySelectorAll('.rg-pr')) {
        const g = groups.find(x => x.url === sec.dataset.url), p = R.githubPRPlan(g, choice, plans.get(g.url) || null), el = $('.rg-count', sec);
        el.textContent = p.why || R.githubCountText(p);
        el.className = 'rg-count' + (p.why ? ' warn' : p.going ? '' : ' dim');
      }
      const body = R.githubBody(groups, choice, plans), n = body.reviews.length;
      const notes = [];
      if (planState === 'reading') notes.push('<div><span class="spin"></span>Reading the pull requests\' diffs on GitHub…</div>');
      if (planErr) notes.push(`<div class="warn">Cannot read the pull requests on GitHub (${esc(planErr)}): GitHub checks each review as it goes</div>`);
      if (other.length) notes.push(`<div>${esc(plural(other.length, 'draft'))} on captures, documents or files of no pull request stay${other.length === 1 ? 's' : ''} here.</div>`);
      notes.push('<div>Each pull request gets one review, posted as you on GitHub, where its author is notified. A draft posted leaves the drafts here, linking to its review.</div>');
      note.innerHTML = notes.join('');
      if (done) return;
      ok.textContent = n ? `Submit ${plural(n, 'review')}` : 'Submit';
      ok.disabled = busy || !n || planState === 'reading';
      ok.title = !n ? 'Nothing goes: tick drafts, pick an event or write a few words' : planState === 'reading' ? 'Reading the pull requests on GitHub first' : '';
    };

    async function send() {
      const body = R.githubBody(groups, choice, plans);
      if (!body.reviews.length || busy) return;
      busy = true;
      ok.disabled = true;
      out.className = 'rs-out';
      out.innerHTML = '<span class="spin"></span>Posting to GitHub…';
      const r = await RV.postToGitHub(root, body);
      busy = false;
      const outcomes = R.githubOutcomes(r.json, r.status, { error: r.error, refs });
      for (const o of outcomes) toast(o.text, o.ok ? 4000 : 8000);
      const changed = outcomes.some(o => o.unknown) ? body.reviews.map(x => x.url) : outcomes.filter(o => o.ok).map(o => o.url);
      for (const url of changed) {
        const { owner, repo } = dashutil.prRef(url);
        CB.emit('github-changed', { url, repo: `${owner}/${repo}` });
      }
      if (outcomes.length && outcomes.every(o => o.ok)) { close(); return; }
      done = changed.length > 0 || r.status === 200;
      out.innerHTML = outcomes.map(o => `<div class="${o.ok ? 'ok' : 'bad'}">${esc(o.text)}</div>`).join('');
      if (done) {
        ok.textContent = 'Close';
        ok.disabled = false;
        ok.onclick = close;
        renderAll();
      } else renderCounts();
      ok.focus();
    }

    // a click outside or Esc asks before throwing away words typed and not posted
    let asking = false;
    const dismiss = async () => {
      if (busy || asking) return;
      if (!done && [...choice.bodies.values()].some(b => b.trim())) {
        asking = true;
        const yes = await CB.confirm({ title: 'Discard these reviews?', text: 'The words you typed are lost; your drafts stay.', ok: 'Discard', danger: true });
        asking = false;
        if (!yes || busy || !m.isConnected) return;
      }
      close();
    };
    back.onclick = dismiss;
    cancel.onclick = () => { if (!busy) dismiss(); };
    ok.onclick = send;
    prsEl.addEventListener('change', e => {
      const sec = e.target.closest('.rg-pr');
      if (!sec) return;
      if (e.target.matches('.rg-draft input')) { if (e.target.checked) choice.picked.add(e.target.value); else choice.picked.delete(e.target.value); }
      else if (e.target.matches('.rg-event')) choice.events.set(sec.dataset.url, e.target.value);
      renderCounts();
    });
    prsEl.addEventListener('input', e => {
      const sec = e.target.closest('.rg-pr');
      if (sec && e.target.matches('.rg-body')) { choice.bodies.set(sec.dataset.url, e.target.value); renderCounts(); }
    });
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !ok.disabled && !busy) { e.preventDefault(); ok.click(); }
    });
    renderAll();
    ($('.rg-draft input', m) || $('.rg-event', m)).focus();
    try {
      const view = await RV.githubPlan(root);
      for (const p of (view && view.prs) || []) plans.set(p.url, p);
      planState = 'read';
    } catch (err) {
      planState = 'failed';
      planErr = err.message || String(err);
    }
    if (!m.isConnected) return;
    // what GitHub says of a PR may turn its event off: yours, approving it is not offered
    for (const g of groups) { const p = plans.get(g.url); if (p && p.own && choice.events.get(g.url) !== R.GH_COMMENT) choice.events.set(g.url, R.GH_COMMENT); }
    const focused = m.contains(document.activeElement) ? document.activeElement : null, key = focused && focused.closest('.rg-pr') ? [focused.closest('.rg-pr').dataset.url, focused.className, focused.value] : null;
    renderAll();
    if (key) {
      const sec = [...prsEl.querySelectorAll('.rg-pr')].find(x => x.dataset.url === key[0]);
      const again = sec && ([...sec.querySelectorAll('input, select, textarea')].find(x => x.className === key[1] && (x.value === key[2] || x.tagName !== 'INPUT')));
      if (again) again.focus();
    }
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

  // pullButtons are Pull in latest main's buttons: the Changes view's, beside its branch and base, and
  // the top bar's, beside its base, which shows whatever the sidebar does.
  function pullButtons() {
    return [$('.cv-pull', cv), $('#tbPull')].filter(Boolean);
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
  // fetch, for the badge, and its queued pull: GET /api/workspace/main-status with fetch=0, which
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
      lags.set(ws.path, { at: Date.now(), repos: wbutil.mainRepos(r.json), queued, none: false, pending: false });
      if (left) toast(wbutil.leftText(left, ws.key), 8000);
    } else {
      lags.set(ws.path, { at: Date.now(), repos: (l && l.repos) || [], queued: (l && l.queued) || null, none: r.status === 400, pending: false });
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

  // renderPull shows Pull in latest main in a ticket's workspace, badged with the commits its repos
  // are behind origin/main as of the last fetch, but those whose PR is merged (wbutil.behindBadge),
  // and Pull queued while its pull waits for the ticket's claude, whose status it then reads again
  // (watchQueue); a server without it, or a workspace it says is no ticket's, shows none.
  function renderPull() {
    const ws = pullSpace(), on = !!ws && pullable(ws.path), l = on && lags.get(ws.path);
    const badge = wbutil.behindBadge(l ? l.repos : []), q = l && l.queued;
    for (const b of pullButtons()) {
      b.classList.toggle('hidden', !on);
      if (!on) continue;
      const n = $('.cv-pull-n', b);
      n.textContent = badge.text;
      n.classList.toggle('hidden', !badge.n);
      $('.cv-pull-label', b).textContent = q ? 'Pull queued' : 'Pull in latest main';
      b.classList.toggle('queued', !!q);
      b.title = (q ? wbutil.queuedText(q, ws.key) + '\n' : '') + (badge.tip ? badge.tip + '\n' : '')
        + `Pull in latest main: fetch origin main in each repo, choose what to do with each, then have ${ws.key}'s Claude session do it (${wbprofile.opLabel('pullMain', ws.key)} …)`;
      b.setAttribute('aria-label', `Pull in latest main${q ? ', queued' : ''}${badge.n ? `, ${badge.label}` : ''}`);
    }
    watchQueue();
  }

  // pullDialog is Pull in latest main for a ticket's workspace (path). It fetches origin main in each
  // of its repos (GET /api/workspace/main-status: read-only, with a timeout) and shows a row per repo:
  // its branch, its commits ahead and behind, its uncommitted files, whether it was pushed and its PR,
  // merged once it is (wbutil.repoFacts); the strategies offered it, its choice starting on the queued
  // pull's, else the one remembered for the workspace while what the repo is offered and starts on has
  // not changed, else its default, Skip where its PR is merged (wbutil.pullChoices); Push when done
  // where the branch was pushed before, off for update and skip; and what will happen
  // (wbutil.choiceLine). Pull In, naming how many repos its choices do something to and how many are
  // force-pushed (wbutil.pullButton), off while they do nothing, sends the choices (POST
  // /api/workspace/pull-main), which the server checks against the repos, and the ticket's Claude
  // session gets the command naming them (wbutil.pullCommand) as Send to agent reaches it: typed,
  // resumed or started, or queued while its claude works or waits for an answer, with Send Now, which
  // types it into a claude at work too. It says where it went, with Show Terminal. While a pull is
  // queued, Send Now stands in for Pull In as long as the rows keep its choices. A choice refused, the
  // repos having changed since, marks its row, with Look Again. With no repo behind it says so.
  async function pullDialog(path) {
    const key = ticketSpace(path);
    if (!key) { toast('Pull in latest main is for a ticket\'s workspace'); return; }
    document.querySelector('.modal.pm-dialog')?.remove();
    const back = $('#modalBack'), opener = document.activeElement, kept = 'pullChoices.' + path;
    const m = document.createElement('div');
    m.className = 'modal pm-dialog';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'pmHead');
    m.innerHTML = `<div class="form"><h2 id="pmHead">Pull In Latest Main</h2><div class="dc-title">${esc(key)} · ${esc(tildePath(path))}</div>
      <div class="pm-repos"></div><div class="pm-note hidden"></div>
      <div class="rs-out"></div>
      <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn alt hidden"></button><button class="btn primary ok" disabled>Pull In</button></div></div>`;
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [titleEl, reposEl, noteEl, out, ok, alt, cancel] = ['.dc-title', '.pm-repos', '.pm-note', '.rs-out', '.ok', '.alt', '.cancel'].map(s => $(s, m));
    // the repos as the last look read them, each one's choice by name, the pull queued, the ticket's
    // session; sent once the command went, which locks the rows
    let sending = false, closed = false, sent = false, repos = [], choices = {}, queued = null, session = '';
    const close = () => {
      closed = true;
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
    const offer = (label, fn) => { alt.textContent = label; alt.onclick = fn; alt.classList.remove('hidden'); };
    const say = (text, tone) => { out.className = 'rs-out' + (tone ? ' ' + tone : ''); out.textContent = text; };
    const showTerminal = s => { if (s && CB.term && typeof CB.term.show === 'function') offer('Show Terminal', () => { close(); CB.term.show(s); }); };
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
      const files = (x.uncommitted.join('\n') + (x.more ? `\n… and ${x.more.toLocaleString()} more` : '')).trim(), facts = wbutil.repoFacts(x);
      const choice = x.offers.length < 2 ? '' : `<div class="pm-choice"><span class="pm-seg" role="radiogroup" aria-label="${esc(`What Pull In does with ${x.repo}`)}">`
        + x.offers.map(o => `<label title="${esc(wbutil.STRATEGIES[o.strategy][1])}"><input type="radio" name="pm-s-${i}" value="${o.strategy}"><span>${esc(wbutil.STRATEGIES[o.strategy][0])}</span></label>`).join('')
        + '</span>' + (x.offers.some(o => o.push) ? '<label class="pm-push"><input type="checkbox"><span class="pm-push-label"></span></label>' : '') + '</div>';
      return `<li class="pm-row${x.note ? ' pm-skip' : ''}" data-i="${i}"><div class="pm-head"><span class="pm-name">${esc(x.repo)}</span>${x.branch ? `<span class="pm-branch">${esc(x.branch)}</span>` : ''}`
        + (facts ? `<span class="pm-facts"${files ? ` title="${esc(files)}"` : ''}>${esc(facts)}</span>` : '')
        + (x.fetchError ? `<span class="pm-warn">origin main not fetched (${esc(x.fetchError)}): as the last fetch left it</span>` : '')
        + `</div>${choice}<div class="pm-line"></div><div class="pm-why hidden"></div></li>`;
    };
    const rowOf = i => reposEl.querySelector(`.pm-row[data-i="${i}"]`);

    // renderRow sets a row's controls to its choice, off while sending or once sent, and says what
    // will happen.
    const renderRow = i => {
      const x = repos[i], c = choices[x.repo], row = rowOf(i), o = x.offers.find(f => f.strategy === c.strategy), box = $('.pm-push input', row);
      for (const r of row.querySelectorAll('.pm-seg input')) {
        r.checked = r.value === c.strategy;
        r.disabled = sending || sent;
      }
      if (box) {
        const label = box.closest('label'), force = !!(o && o.push === 'force');
        box.checked = !!(o && o.push && c.push);
        box.disabled = !(o && o.push) || sending || sent;
        label.title = wbutil.pushTip(x, c);
        label.classList.toggle('force', force && box.checked);
        $('.pm-push-label', label).textContent = wbutil.pushLabel(x, c);
      }
      const line = wbutil.choiceLine(x, c), cut = line.indexOf(wbutil.FORCE), el = $('.pm-line', row);
      if (cut < 0) el.textContent = line;
      else {
        const mark = document.createElement('span');
        mark.className = 'pm-force';
        mark.textContent = wbutil.FORCE;
        el.replaceChildren(line.slice(0, cut), mark, line.slice(cut + wbutil.FORCE.length));
      }
    };
    const renderRows = () => repos.forEach((_, i) => renderRow(i));

    // renderTotals words Pull In for the rows' choices, off while they do nothing, and, with note, says
    // under the rows what it types and where: while a pull is queued, Send Now stands in for Pull In as
    // long as the rows keep its choices.
    const renderTotals = (note = true) => {
      const v = wbutil.pullView(repos), b = wbutil.pullButton(repos, choices), cmd = wbutil.pullCommand(key, repos, choices), again = !!queued && queued.prompt === cmd;
      const picked = wbutil.pullRepos(repos, choices);
      noteEl.textContent = queued ? wbutil.queuedText(queued, key, b.can ? cmd : '', picked) : b.can ? wbutil.pullNote(key, session, cmd, picked)
        : v.can ? 'Every repo behind origin/main is skipped: choose what to do with one.' : v.note;
      noteEl.classList.toggle('hidden', !note);
      if (again) primary('Send Now', () => pull(true), queued.error === 'waiting' ? `${queued.session || 'Its claude'} is waiting for you: answer it, and the pull goes once it is idle` : SEND_NOW);
      else primary(b.label, () => pull(false), b.can ? b.title : v.can ? 'Every repo behind origin/main is skipped' : v.note);
      ok.disabled = !b.can || (again && queued.error === 'waiting');
    };

    // a row's strategy or Push when done changed: its choice, kept for the next time, what will happen
    // and Pull In's words follow; a refusal it had is past.
    reposEl.addEventListener('change', e => {
      const row = e.target.closest('.pm-row'), i = row ? +row.dataset.i : -1, x = repos[i];
      if (!x || sending || sent) return;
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

    // look fetches origin main in each repo and shows a row for each, on its choice, and a pull
    // already queued.
    async function look() {
      sent = false;
      ok.disabled = true;
      primary('Pull In', () => pull(false));
      cancel.textContent = 'Cancel';
      alt.classList.add('hidden');
      say('');
      noteEl.classList.add('hidden');
      reposEl.innerHTML = '<span class="spin"></span>Fetching origin main in each repo…';
      const r = await request('workspace/main-status', { workspace: path });
      if (closed) return;
      if (!r.ok) {
        reposEl.textContent = '';
        say(`Cannot read the repos against origin/main: ${r.error}`, 'bad');
        if (r.status === 400) {
          lags.set(path, { at: Date.now(), repos: [], queued: null, none: true, pending: false });
          renderPull();
        } else offer('Try Again', look);
        cancel.focus({ preventScroll: true });
        return;
      }
      const j = r.json || {};
      repos = wbutil.mainRepos(j);
      queued = wbutil.mainQueued(j);
      session = String(j.session || '');
      choices = wbutil.pullChoices(repos, { remembered: store.get(kept, null), queued: queued && queued.repos });
      lags.set(path, { at: Date.now(), repos, queued, pending: false });
      renderPull();
      if (j.title) titleEl.textContent = `${key} · ${j.title}`;
      reposEl.innerHTML = repos.length ? `<ul class="pm-list">${repos.map(rowHTML).join('')}</ul>` : '';
      renderRows();
      renderTotals();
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
      out.innerHTML = `<span class="spin"></span>${now ? 'Sending now…' : 'Sending…'}`;
      const { cols, rows } = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : { cols: 120, rows: 32 };
      const picked = wbutil.pullRepos(repos, choices);
      const r = await request('workspace/pull-main', null, { workspace: path, repos: picked, cols, rows, ...(now ? { now: true } : {}) });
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
        say(o.text, o.warn ? 'warn' : 'ok');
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
      if (o.retry) primary('Retry', () => pull(now));
      else {
        renderTotals(false);
        ok.disabled = true;
      }
      say(o.text, 'bad');
      if (o.copy) offer('Copy Prompt', () => copyText(o.prompt, 'the prompt: paste it into the session'));
      else if (o.look || !o.retry) offer('Look Again', look);
      (o.retry ? ok : alt).focus({ preventScroll: true });
    }

    const dismiss = () => { if (!sending) close(); };
    back.onclick = dismiss;
    cancel.onclick = dismiss;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } });
    cancel.focus({ preventScroll: true });
    look();
  }

  // tildePath shortens a home directory to ~.
  const tildePath = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');

  // CB.pullMain opens Pull in latest main for a ticket's workspace (open(path)), as the workspace
  // tab's menu does.
  CB.pullMain = { open: pullDialog, applies: pullable };

  CB.on('changes', () => { readLag(); });
  CB.on('workspace', () => { renderPull(); readLag(); });

  showView(view);
})();
