'use strict';
// review.js: the review diff tab, IntelliJ's "Commit:" diff. The base version (GET /api/file/base)
// is on the left and the file as CB.files holds it on the right, side by side or unified (the
// choice is remembered). Reviewing, both sides are read-only for typing so the single-letter review
// keys work: a reviewed checkbox per change over app.js's review marks (X/Y or a click), F7 through
// the differences and on into the next file of the change set, Jump to Source, revert per change
// (written into the file and saved through CB.files, 409-safe; ⌘Z undoes it), and a banner for
// every edge state. Editing (E, Enter, a double-click on the right or the toolbar's pencil; Esc
// goes back), the right side types into the file's model, ⌘S saves it, and the review keys take Alt.
// groups.js hosts the tabs (CB.review.mount); the pure helpers are reviewutil's.
// Review comments live here too: the store of each workspace's comments (CB.reviews, GET
// /api/reviews and its POST routes), shown as threads under their lines (a view zone holding the
// lines' place and an overlay widget over it), written with the gutter's '+', C or the menus, in
// the editors' gutters (CB.decor.comments' review layer) and Add Review Comment… there; a change
// asked about in the Agent tab (CB.agent.askAbout) or sent to Claude Code (CB.claude.sendChange);
// the comment cards and the box floating over an editor, which the PRs tool (prs.js) shows GitHub
// reviewers' comments in, and its Send to agent round; and the box and the cards of the comments on
// QA captures and on a ticket's docs, which the Artifacts tool (artifacts.js) and the comments on
// documents (doccomments.js) keep in the same store.
// While the Changes view shows a diff of two review rounds (CB.roundView, changes.js), the tab shows
// the file as those rounds' snapshots of the code held it (GET /api/reviews/rounds/file), the older
// on the left (or the base), the newer on the right (or the working file, for now): read-only, with
// no review marks or reverts, the comments sent with each round on its side (roundsutil.roundThreads);
// new comments go on the working changes.
// Classic script: it loads after editor.js.
(() => {
  const R = reviewutil, EU = editorutil, CB = window.CB;
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  const LINE_BASE = 13, CODE_SIZE_MIN = 8, CODE_SIZE_MAX = 32;
  const baseSize = () => (CB.editor && CB.editor.baseSize ? CB.editor.baseSize() : LINE_BASE);
  const MAX_UNDO = 10;          // reverts ⌘Z can undo, per file
  const EDGE_MS = 4000;         // how long "press F7 again for the next file" waits
  const MAPPED = new Set(['diff', 'new', 'nobase']); // kinds whose right side is the file: review marks apply
  const REVERTABLE = new Set(['diff', 'new']);       // ... and there is a base version to put back
  // A side the file lacks is an empty model, which still has one (empty) line: its diff is one
  // "changed" block, coloured as what it is
  const WHOLE = { deleted: 'del', new: 'add', nobase: 'add' };
  const LETTERS = new Set(['toggle', 'toggleFile', 'filter', 'oldCode', 'comment']); // the single-letter review keys
  const DECOR_W = 34;           // px of the strip after the line numbers: the reviewed checkbox, then the comment '+'
  const PLUS_X = 18;            // px into that strip where the '+' begins
  const FRESH = 5000;           // ms a workspace's comments are shown without asking again (a tab showing, focus)
  const THREAD_GAP = 6;         // px of the view zone below a thread's box
  const CARD_ROOM = 420, CARD_INSET = 8; // px: a thread's card with less room than this beside the code starts at the editor's left inset
  const TIGHT_DIFF = 400;       // px of a review tab under which the toolbar has no room for Collapse
  const NARROW_DIFF = 760;      // px of a review tab under which Side-by-side shows unified: two sides and their cards do not fit
  const SIDES_EVEN = 0.5;       // the base side's share of a side-by-side diff
  const EMPTY_SIDE = 0.1;       // the share a new or deleted file's empty side takes: the least Monaco's diff allows

  const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fileName = p => String(p || '').slice(String(p || '').lastIndexOf('/') + 1);
  const appState = () => (typeof S !== 'undefined' && S) || null;
  const curPid = () => { const s = appState(); return s ? s.pid : null; };
  const notify = (msg, ms) => (typeof toast === 'function' ? toast(msg, ms) : console.warn(msg));
  // failed says something did not work: a CB.notify.fail, which stays until acted on (id keeps one)
  const failed = (msg, o = {}) => (window.CB && CB.notify && CB.notify.fail ? CB.notify.fail({ text: msg, ...o }) : console.warn(msg));
  const kbd = (action, mode) => R.kbd(action, MAC, mode);
  const pref = {
    get(k, d) { try { const v = localStorage.getItem('cb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('cb.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const codeFont = () => (getComputedStyle(document.documentElement).getPropertyValue('--code-font') || '').trim() || '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
  const fontSize = () => (CB.editor && CB.editor.fontSize ? CB.editor.fontSize() : Math.min(CODE_SIZE_MAX, Math.max(CODE_SIZE_MIN, +pref.get('codeSize', baseSize()) || baseSize())));
  const lineHeightFor = size => Math.round(size * 20 / LINE_BASE);

  const svg = d => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const ICON = {
    up: svg('M8 13V3M3.5 7.5L8 3l4.5 4.5'),
    down: svg('M8 3v10M3.5 8.5L8 13l4.5-4.5'),
    left: svg('M13 8H3M7.5 3.5L3 8l4.5 4.5'),
    right: svg('M3 8h10M8.5 3.5L13 8l-4.5 4.5'),
    edit: svg('M10.5 2.8l2.7 2.7-7.4 7.4-3.3.6.6-3.3zM9 4.3l2.7 2.7'),
    jump: svg('M7.5 3.5h-3a1 1 0 00-1 1v7a1 1 0 001 1h7a1 1 0 001-1v-3M9.5 2.5h4v4M13.5 2.5L8 8'),
    undo: svg('M6.5 3.5l-3 3 3 3M3.5 6.5h6a3 3 0 010 6h-2'),
    collapse: svg('M2.5 8h11M5.5 2.5L8 5l2.5-2.5M5.5 13.5L8 11l2.5 2.5'),
    more: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.5" cy="8" r="1.2" fill="currentColor"/></svg>',
    viewSide: svg('M2.5 3.5h11v9h-11zM8 3.5v9'),
    viewUnified: svg('M2.5 3.5h11v9h-11zM5 6.5h6M5 9.5h6'),
    ask: svg('M7 1.8l1.25 3.45L11.7 6.5 8.25 7.75 7 11.2 5.75 7.75 2.3 6.5l3.45-1.25zM12.2 10.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55z'),
    lock: '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><rect x="3.5" y="7" width="9" height="7" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>',
  };

  const instances = new Set();
  let lastActive = null; // the tab focused last
  let seq = 0;           // tab ids, which keep the tabs' model URIs apart
  let zoneSeq = 0;       // the comment threads' overlay widget ids
  let composeSeq = 0;    // the comments being written or edited, which keep their boxes apart
  let editHinted = false; // the page's first edit in a review tab said how editing goes

  // ---- review comments: the store

  // The comments of each workspace, by its directory (GET /api/reviews?workspace=, re-anchored by
  // the server as it answers): {workspace, key, round, comments, rounds, edited, committed}. The
  // review tabs, the Changes view's review bar (changes.js), the editors' markers and menus all read
  // them here, and every change tells cb:reviews {workspace}. A server without the routes (no editing
  // there) turns the review comments off.
  // tags holds the ETag of the GET a workspace's comments were read from, which the next GET names: a
  // 304 keeps them as they are, telling and drawing nothing. failed holds why the last GET of a
  // workspace's comments failed, until one answers: a review never read is then not "on its way".
  const RV = { off: false, states: new Map(), loads: new Map(), at: new Map(), gen: new Map(), sending: new Map(), tags: new Map(), failed: new Map() };
  const SAME = Object.freeze({}); // reviewCall's answer to a GET whose If-None-Match the server matched (304)

  const rootOf = pid => { const s = appState(), p = s && Array.isArray(s.projects) ? s.projects.find(x => x.id === pid) : null; return p ? p.path : ''; };
  // currentRoot is the workspace whose review shows: the one being entered (app.js enteringPid), not
  // the one S still holds while the switch lets it go (w125b)
  const enteredPid = () => (typeof enteringPid === 'function' ? enteringPid() : curPid());
  const currentRoot = () => rootOf(enteredPid());
  const relIn = (path, root) => (root && path && path.startsWith(root + '/') ? path.slice(root.length + 1) : '');
  const listOf = v => (Array.isArray(v) ? v : []);
  const emptyState = ws => ({ workspace: ws, key: '', round: 1, comments: [], rounds: [], edited: [] });
  const normalize = (st, ws) => ({ ...emptyState(ws), ...(st || {}), workspace: (st && st.workspace) || ws, comments: listOf(st && st.comments), rounds: listOf(st && st.rounds), edited: listOf(st && st.edited) });

  // reviewCall calls a review route with a JSON body, signal (an AbortSignal) cancelling it. Errors
  // carry the HTTP status and the JSON body. With tagged, {tag}, it names that answer (If-None-Match)
  // and answers SAME on a 304, else leaves the answer's ETag in tagged.tag.
  async function reviewCall(method, path, body, signal, tagged) {
    const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(tagged && tagged.tag ? { 'If-None-Match': tagged.tag } : {}) };
    const res = await fetch('/api/' + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal });
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw Object.assign(new Error('unauthorized'), { status: 401 }); }
    if (tagged && res.status === 304) return SAME;
    if (tagged) tagged.tag = (res.headers && res.headers.get('ETag')) || '';
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* a plain text error */ }
    if (!res.ok) throw Object.assign(new Error((data && data.error) || text.trim() || res.statusText), { status: res.status, data });
    return data;
  }

  // setReviewState keeps a workspace's comments, telling cb:reviews when they changed.
  function setReviewState(ws, st) {
    RV.at.set(ws, Date.now());
    RV.tags.delete(ws);
    const had = RV.states.get(ws);
    if (had && JSON.stringify(had) === JSON.stringify(st)) return;
    RV.states.set(ws, st);
    CB.emit('reviews', { workspace: ws });
  }

  // loadReviews asks for a workspace's comments: one request at a time per workspace, and an answer
  // a change made meanwhile could have outdated is asked again. With maxAge, comments that recent
  // answer without a request.
  function loadReviews(ws = currentRoot(), { maxAge = 0 } = {}) {
    if (!ws || RV.off) return Promise.resolve(null);
    if (maxAge && RV.states.has(ws) && Date.now() - (RV.at.get(ws) || 0) < maxAge) return Promise.resolve(RV.states.get(ws));
    if (RV.loads.has(ws)) return RV.loads.get(ws);
    const gen = RV.gen.get(ws) || 0, tagged = { tag: RV.states.has(ws) ? RV.tags.get(ws) || '' : '' };
    const p = reviewCall('GET', 'reviews?' + new URLSearchParams({ workspace: ws }), undefined, undefined, tagged).then(st => {
      RV.loads.delete(ws);
      RV.failed.delete(ws);
      if ((RV.gen.get(ws) || 0) !== gen) return loadReviews(ws);
      if (st === SAME) { RV.at.set(ws, Date.now()); return RV.states.get(ws); }
      setReviewState(ws, normalize(st, ws));
      RV.tags.set(ws, tagged.tag);
      return RV.states.get(ws);
    }, err => {
      RV.loads.delete(ws);
      // the mux's own 404 is plain text: the routes are not there
      if (err.status === 404 && !err.data) { RV.off = true; CB.emit('reviews', { workspace: ws, off: true }); }
      else { RV.failed.set(ws, err.message || String(err)); CB.emit('reviews', { workspace: ws, failed: true }); }
      throw err;
    });
    RV.loads.set(ws, p);
    return p;
  }

  async function mutate(ws, path, body) {
    RV.gen.set(ws, (RV.gen.get(ws) || 0) + 1);
    return reviewCall('POST', 'reviews/' + path, { workspace: ws, ...body });
  }

  async function addComment(ws, fields) {
    const c = await mutate(ws, 'comments', fields);
    setReviewState(ws, R.mergeComment(RV.states.get(ws) || emptyState(ws), c));
    return c;
  }

  async function updateComment(ws, id, patch) {
    const c = await mutate(ws, 'comments/update', { id, ...patch });
    setReviewState(ws, R.mergeComment(RV.states.get(ws) || emptyState(ws), c));
    return c;
  }

  async function deleteComment(ws, id) {
    await mutate(ws, 'comments/delete', { id });
    setReviewState(ws, R.dropComment(RV.states.get(ws) || emptyState(ws), id));
  }

  // discardDraft deletes a draft with no question asked, the undo's Undo (CB.notify) writing it again
  // where it was (POST /api/reviews/comments): the one Discard of the Comments pane (⌫), a card in the
  // editor and the QA viewer (Z6-22).
  const discarding = new Set();
  async function discardDraft(ws, c) {
    if (!c || discarding.has(c.id)) return false;
    discarding.add(c.id);
    try { await deleteComment(ws, c.id); } catch (err) { CB.notify.fail({ text: `Cannot discard the draft: ${err.message || err}` }); return false; } finally { discarding.delete(c.id); }
    const fields = typeof commentsutil !== 'undefined' ? commentsutil.draftFields(c) : { file: c.file, side: c.side, start: c.start, end: c.end, anchor: c.anchor, body: c.body };
    CB.notify.undo({ key: (RV.states.get(ws) || {}).key || '', place: { view: 'comments' }, text: 'Draft discarded', undone: 'The draft is back',
      undo: { method: 'POST', url: '/api/reviews/comments', body: { workspace: ws, ...fields } } })
      .then(o => { if (o.state === 'undone') loadReviews(ws).catch(() => {}); });
    return true;
  }

  // submitReview sends a round of a workspace's review (POST /api/reviews/submit): scope, null for
  // everything, keeps it to some repos or files, of either verdict; updates, an approval's alone, say
  // how each repo's commits already on its branch take the changes (repo → reviewutil's UPDATE_AMEND
  // or UPDATE_FOLLOW_UP); force approves while rounds have not reached the agent; pastHelpers (Approve
  // anyway) goes past the helpers still at work, though not past a turn at work. sendQueued is Send
  // Now (POST /api/reviews/deliver), the oldest queued round going out now. Both answer {status,
  // json, error} whatever came back, for reviewutil's submitOutcome and sendNowOutcome; the comments
  // are asked for again after.
  async function submitReview(ws, { verdict, summary, scope = null, updates = null, force = false, pastHelpers = false }) {
    const updating = verdict === R.VERDICT_APPROVE && updates && Object.keys(updates).length > 0;
    return roundCall(ws, 'submit', { verdict, summary, ...(scope ? { scope } : {}), ...(updating ? { updates } : {}), ...(force ? { force } : {}), ...(pastHelpers ? { pastHelpers } : {}) });
  }

  async function sendQueued(ws, { round = 0 } = {}) {
    return roundCall(ws, 'deliver', round ? { round } : {});
  }

  // sendPRFeedback is Send to agent (prs.js, POST /api/reviews/pr-feedback): the feedback of the
  // workspace's PRs on GitHub goes to the ticket's session as a round asking for changes, the items
  // of ids, or with none every unresolved one others wrote, of the PRs prs names or of all, which the
  // server then reads alone; it answers as submitReview does.
  async function sendPRFeedback(ws, ids = null, prs = null) {
    return roundCall(ws, 'pr-feedback', { ...(ids && ids.length ? { ids } : {}), ...(prs && prs.length ? { prs } : {}) });
  }

  // githubPlan and postToGitHub are Submit to GitHub… of a review space (changes.js): what posting
  // its drafts would do, by PR (GET /api/reviews/github), and the drafts picked posted as a review per
  // PR (POST /api/reviews/github {ids, reviews}), which answers {status, json, error} whatever came
  // back, the comments asked for again after.
  const githubPlan = ws => reviewCall('GET', 'reviews/github?' + new URLSearchParams({ workspace: ws }));
  async function postToGitHub(ws, body) {
    try {
      return { status: 200, json: await mutate(ws, 'github', body) };
    } catch (err) {
      return { status: err.status || 0, json: err.data || null, error: err.message || String(err) };
    } finally {
      loadReviews(ws).catch(() => {});
    }
  }

  // A round on its way to the agent is "sending" from the click until the review as the server then
  // has it is read: RV.sending (workspace → {round}) is the one place that says so, which the chip
  // (inventory.js), Rounds and Comments read through CB.reviews.sending, so none of them shows the
  // drafts just sent, or a stale action, while the request is out.
  function markSending(ws, round) {
    if (round) RV.sending.set(ws, { round }); else RV.sending.delete(ws);
    CB.emit('round-sending', { workspace: ws, round });
    CB.emit('reviews', { workspace: ws });
  }
  async function roundCall(ws, path, body) {
    const size = CB.term && typeof CB.term.size === 'function' ? CB.term.size() : {}, st = RV.states.get(ws);
    const round = path === 'submit' && body.verdict !== R.VERDICT_CHANGES ? 0 : path === 'deliver' ? body.round || (R.queuedRounds(st)[0] || {}).n || 0 : R.nextRound(st).n;
    if (round) markSending(ws, round);
    try {
      return { status: 200, json: await mutate(ws, path, { ...body, cols: size.cols || 120, rows: size.rows || 32 }) };
    } catch (err) {
      return { status: err.status || 0, json: err.data || null, error: err.message || String(err) };
    } finally {
      loadReviews(ws).catch(() => {}).then(() => { if (round) markSending(ws, 0); });
    }
  }

  // askAgent asks the right panel's Agent about a change (CB.agent.askAbout of agent.js): the
  // workspace's chat opens with the change attached and a question to send in its composer.
  function askAgent(ctx) {
    const A = CB.agent;
    if (!A || typeof A.askAbout !== 'function') { notify('The Agent tab cannot take questions about changes here'); return false; }
    // the question waits in the chat's composer: show Chats (not the session's Feed) so it is seen
    Promise.resolve().then(() => A.askAbout(ctx)).then(() => { if (CB.agentFeed && CB.agentFeed.setMode) CB.agentFeed.setMode('chats'); }).catch(err => notify(err.message || String(err)));
    return true;
  }

  // ---- review comments: Reword…, a draft's words rewritten by Claude

  // A draft's rewording is a job of the activity store (bg-work round 8, review.reword): POST
  // /api/reviews/comments/reword with job answers its record at once, Claude runs on the server
  // whether the page stays or not, and the proposal is the record's result, kept until it is
  // accepted or dismissed. What a card shows is drawn from the records (reviewutil.rewordStages), the
  // same in every tab and after a reload; a change tells cb:reword {workspace} for the review tabs and
  // Reword Reviewer Drafts…. RW.gone are the records taken here (accepted, opened in the edit box,
  // dismissed), left out until the store forgets them; RW.mine the popover's own rewordings, by record,
  // whose words open in the card's edit box as they end (onReady), the card still showing.
  const RW = { pop: null, gone: new Set(), mine: new Map(), accepting: new Set(), labels: new Map(), sig: '' };
  const activity = () => (window.CB && CB.activity) || null;
  const rewordRecords = () => { const a = activity(); return a ? a.of({ name: R.REWORD_JOB }) : []; };
  // a proposal Accept all holds reads accepting on its card until the hold ends; a rewording this tab
  // started has its label (RW.labels) before its run puts it on the record
  const stagesIn = ws => {
    const out = R.rewordStages(rewordRecords(), ws, RW.gone);
    for (const [id, s] of out) {
      if (RW.accepting.has(s.rid)) out.set(id, { ...s, state: 'accepting' });
      else if (!s.label && RW.labels.has(s.rid)) out.set(id, { ...s, label: RW.labels.get(s.rid) });
    }
    return out;
  };
  const stagedOf = (ws, id) => stagesIn(ws).get(id) || null;
  const stagedIn = ws => [...stagesIn(ws)].map(([id, s]) => ({ id, s }));
  const rewordPlace = r => { const ref = String((r && r.place && r.place.ref) || ''), i = ref.lastIndexOf('#'); return i < 0 ? null : { ws: ref.slice(0, i), id: ref.slice(i + 1) }; };

  // takeReword leaves a rewording's record out here at once and has the store forget it.
  function takeReword(ws, rid) {
    if (!rid) return;
    RW.gone.add(rid);
    RW.mine.delete(rid);
    const a = activity();
    if (a) a.forget([rid]).catch(() => {});
    CB.emit('reword', { workspace: ws });
  }

  // rewordsChanged follows the store: a rewording that moved redraws its workspace's cards; one of
  // this tab's popover that ended done opens in its card's edit box (onReady), and one that ended
  // while its card showed, in a tab in sight, was watched: seen.
  function rewordsChanged(detail) {
    const recs = rewordRecords(), sig = recs.map(r => `${r.id}:${r.state}:${r.changed}`).join(' ');
    const ended = ((detail && detail.ended) || []).filter(r => r && r.job && r.job.name === R.REWORD_JOB);
    if (sig === RW.sig && !ended.length) return;
    const was = RW.sig;
    RW.sig = sig;
    const seen = [];
    for (const r of ended) {
      const at = rewordPlace(r);
      if (!at) continue;
      const onReady = RW.mine.get(r.id);
      RW.mine.delete(r.id);
      const s = R.rewordStage(r);
      if (s && s.state === 'ready' && onReady && onReady(s)) { takeReword(at.ws, r.id); continue; }
      if (!document.hidden && cardShown(at.id, at.ws)) seen.push(r.id);
    }
    const a = activity();
    if (a && seen.length) a.seen(seen).catch(() => {});
    if (sig === was) return;
    for (const ws of new Set([...recs, ...ended].map(r => (rewordPlace(r) || {}).ws).filter(Boolean))) CB.emit('reword', { workspace: ws });
    if (!recs.length && was) CB.emit('reword', { workspace: currentRoot() });
  }
  document.addEventListener('cb:activity', e => rewordsChanged(e.detail));

  // rewordDraft asks for a draft reworded as ask says ({instruction, label}: reviewutil.rewordAsk): a
  // job, its record taken in at once. onReady(ready) may take the words proposed as it ends (answering
  // true), which then are not kept. A draft already being reworded goes on as it is; one reworded
  // before gives its proposal up for the new one. It resolves to the record's id, or '' when the
  // server refused it (said in a failure's pill).
  async function rewordDraft(ws, c, ask, onReady = null) {
    const was = stagedOf(ws, c.id);
    if (was && was.state === 'running') return was.rid;
    if (was) takeReword(ws, was.rid);
    let res;
    try {
      res = await reviewCall('POST', 'reviews/comments/reword', { workspace: ws, id: c.id, instruction: ask.instruction, label: ask.label, job: true });
    } catch (err) {
      const text = 'Not reworded: ' + String(err.message || err).replace(/\bclaude(?=\s)/g, 'Claude');
      if (CB.notify && CB.notify.fail) CB.notify.fail({ key: (RV.states.get(ws) || {}).key || '', text, also: ask.label }); else notify(text, 8000);
      return '';
    }
    const rec = res && res.job;
    if (!rec || !rec.id) return '';
    if (onReady) RW.mine.set(rec.id, onReady);
    RW.labels.set(rec.id, ask.label);
    if (CB.jobs && CB.jobs.started) CB.jobs.started(rec); else if (activity()) activity().put(rec);
    rewordsChanged(null);
    CB.emit('reword', { workspace: ws });
    return rec.id;
  }

  // stopReword is a running rewording's Cancel: Claude stopped, and nothing of it kept.
  async function stopReword(ws, s) {
    const a = activity();
    RW.gone.add(s.rid);
    RW.mine.delete(s.rid);
    CB.emit('reword', { workspace: ws });
    if (!a) return;
    await a.stop(s.rid).catch(() => {});
    a.forget([s.rid]).catch(() => {});
  }

  // dropReword is a rewording's Discard or Dismiss, or Cancel while it runs.
  function dropReword(ws, id) {
    const s = stagedOf(ws, id);
    if (!s) return;
    if (s.state === 'running') stopReword(ws, s); else takeReword(ws, s.rid);
  }

  // acceptReword saves the words proposed as the draft's, unless the draft changed since it was
  // reworded (reviewutil.stagedFresh), which leaves the proposal for the user to look at again.
  async function acceptReword(ws, c) {
    const s = stagedOf(ws, c.id);
    if (!s || s.state !== 'ready') return false;
    if (!R.stagedFresh(s, c)) { notify('The comment changed since it was reworded: edit it, or reword it again', 5000); return false; }
    await updateComment(ws, c.id, { body: s.text });
    takeReword(ws, s.rid);
    return true;
  }

  // a rewording's Open (the bell's list, its pill): its draft's card in its review tab
  if (CB.jobs && CB.jobs.kind) CB.jobs.kind(R.REWORD_JOB, { open: r => {
    const at = rewordPlace(r);
    if (!at) return false;
    if (CB.ws && CB.ws.open && currentRoot() !== at.ws) CB.ws.open(at.ws);
    const c = ((RV.states.get(at.ws) || {}).comments || []).find(x => x.id === at.id);
    if (c && c.file) openComment(at.ws + '/' + c.file, c.id);
    return true;
  } });

  // rewordPop is Reword… on a draft's card: a popover under the card (placePop: from its button) with the presets, which
  // reword at a click, and a box to say how (Enter or Reword; Shift+Enter a new line). Once the
  // rewording starts it closes, the card showing it running, with Cancel, which the keyboard goes to;
  // the words proposed then open in the card's edit box (edit(c, {text, label})), the original a click
  // away there, while that card still shows; else they wait on the card, staged. Esc or a click
  // outside closes it.
  function rewordPop(ws, c, from, edit) {
    closeRewordPop();
    const pop = document.createElement('div');
    pop.className = 'cb-rw-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Reword comment');
    pop.setAttribute('data-own-keys', '');
    pop.innerHTML = '<div class="cb-rw-title">Reword with Claude</div><div class="cb-rw-presets">'
      + R.REWORD_PRESETS.map(p => `<button class="tbtn cb-rw-preset" data-p="${escHtml(p.id)}" title="${escHtml(p.instruction)}">${escHtml(p.label)}</button>`).join('') + '</div>'
      + '<textarea class="cb-cm-input cb-rw-how" rows="2" spellcheck="true" aria-label="How to reword it" placeholder="Or say how, e.g. name the retry cap and drop the aside"></textarea>'
      + '<div class="cb-cm-foot"><span class="cb-cm-err"></span><button class="tbtn" data-c="cancel">Cancel</button><button class="tbtn primary" data-c="go">Reword</button></div>';
    document.body.appendChild(pop);
    const ta = pop.querySelector('textarea'), err = pop.querySelector('.cb-cm-err');
    const back = () => { if (from && from.isConnected) from.focus({ preventScroll: true }); };
    const go = preset => {
      const ask = R.rewordAsk(preset, preset ? '' : ta.value);
      if (ask.error) { err.textContent = ask.error; ta.focus(); return; }
      closeRewordPop();
      rewordDraft(ws, c, ask, ready => {
        const cur = (RV.states.get(ws) || emptyState(ws)).comments.find(x => x.id === c.id);
        if (!cur || !R.stagedFresh(ready, cur) || !cardShown(c.id, ws)) return false;
        edit(cur, { text: ready.text, label: ready.label });
        return true;
      }).then(rid => { if (rid) requestAnimationFrame(() => { const b = document.querySelector(`.cb-rv-thread .cb-cm[data-id="${CSS.escape(c.id)}"] [data-c="reword-cancel"]`); if (b) b.focus({ preventScroll: true }); }); });
    };
    pop.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.p) go(b.dataset.p);
      else if (b.dataset.c === 'go') go('');
      else if (b.dataset.c === 'cancel') { closeRewordPop(); back(); }
    });
    pop.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') { e.preventDefault(); closeRewordPop(); back(); } else if (e.key === 'Enter' && e.target === ta && !e.shiftKey) { e.preventDefault(); go(''); }
    });
    const onDown = e => { if (!pop.contains(e.target)) closeRewordPop(); };
    addEventListener('mousedown', onDown, true);
    RW.pop = { el: pop, onDown };
    placePop(pop, from);
    // it comes and goes as a menu does (ctxmenu.js): the popover token, a short fade and rise (Z7-26)
    if (CB.motion) CB.motion.enter(pop, { grow: false, dy: -4 });
    requestAnimationFrame(() => { const first = pop.querySelector('.cb-rw-preset'); if (first) first.focus({ preventScroll: true }); });
  }

  function closeRewordPop() {
    const p = RW.pop;
    if (!p) return;
    RW.pop = null;
    removeEventListener('mousedown', p.onDown, true);
    if (CB.motion) CB.motion.dismiss(p.el, { dy: -4, drop: ['cb-rw-pop'] });
    p.el.remove();
  }

  // placePop puts a popover by its button (from), clear of the card the button is on (Z7-05): below the
  // card, else above it, so the words it works on stay readable; right-aligned to the button.
  function placePop(el, from) {
    const r = from && from.isConnected ? from.getBoundingClientRect() : { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 3, bottom: innerHeight / 3 };
    const card = from && from.isConnected && from.closest('.cb-cm'), around = card ? card.getBoundingClientRect() : r;
    const w = el.offsetWidth, h = el.offsetHeight;
    let top = around.bottom + 4;
    if (top + h > innerHeight - 8 && around.top - 4 - h >= 8) top = around.top - 4 - h;
    el.style.left = Math.round(Math.max(8, Math.min(r.right - w, innerWidth - w - 8))) + 'px';
    el.style.top = Math.round(Math.max(8, Math.min(top, innerHeight - h - 8))) + 'px';
  }

  // REWORD_AT_ONCE is how many of Reword Reviewer Drafts…' start requests are out at once; the
  // server runs Claude a few at a time and queues the rest.
  const REWORD_AT_ONCE = 3;

  // rewordRows are the drafts Reword Reviewer Drafts… lists in a workspace: its agents' drafts
  // (reviewutil.agentDrafts) and any other draft with a rewording staged; rewordCount counts them, 0
  // hiding it.
  const rewordRows = ws => {
    const staged = new Set(stagedIn(ws).map(x => x.id));
    return ((RV.states.get(ws) || {}).comments || []).filter(c => R.rewordable(c) && (R.authorOf(c) || staged.has(c.id)));
  };
  const rewordCount = ws => (ws ? rewordRows(ws).length : 0);

  // rewordDialog is Reword Reviewer Drafts…: the drafts the agents left in the workspace, each ticked,
  // a preset (In my voice first) and words to say how. Reword starts a job for each, which shows on its
  // card (stagedEl) and its row as it runs and ends; Accept all saves those ready that still fit their
  // drafts in one request, held 5 s on the bar with Undo (CB.notify.hold); Discard all drops them all,
  // those running stopped. Closing it (Close, Esc, a click outside) leaves the rewordings going and
  // kept: opened again, in any tab, it lists them.
  function rewordDialog(ws = currentRoot()) {
    if (!ws) return;
    document.querySelector('.modal.rv-reword')?.remove();
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const m = document.createElement('div');
    m.className = 'modal rv-submit rv-reword';
    m.setAttribute('data-own-keys', '');
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'rvRewordHead');
    m.innerHTML = '<div class="form"><h2 id="rvRewordHead">Reword reviewer drafts</h2><div class="dc-title"></div>'
      + '<div class="rs-scopes rw-presets" role="radiogroup" aria-label="How to reword them">' + R.REWORD_PRESETS.map((p, i) => `<label class="rs-s" title="${escHtml(p.instruction)}"><input class="seg-in" type="radio" name="rwPreset" value="${escHtml(p.id)}"${i === R.REWORD_PRESETS.length - 1 ? ' checked' : ''}>${escHtml(p.label)}</label>`).join('')
      + '<label class="rs-s"><input class="seg-in" type="radio" name="rwPreset" value="">Only my words</label></div>'
      + '<textarea class="rw-how" rows="2" spellcheck="true" aria-label="How to reword them" placeholder="And say how, if you like: e.g. no &quot;consider&quot;, name the function"></textarea>'
      + '<div class="rs-files rw-list" data-wm-fit="rows"></div><div class="rs-out"></div>'
      + '<div class="row-btns"><button class="btn" data-rw="discard">Discard all</button><span class="spacer"></span><button class="btn cancel" data-rw="close">Close</button><button class="btn" data-rw="accept">Accept all</button><button class="btn primary" data-rw="go">Reword</button></div></div>';
    document.body.appendChild(m);
    back.classList.remove('hidden');
    if (window.wordclip) wordclip.watch(m); // a draft's file:line keeps its file name and line, its folders given up (wordclip.js, W119f)
    const [title, how, listEl, out, discard, accept, ok] = ['.dc-title', '.rw-how', '.rw-list', '.rs-out', '[data-rw="discard"]', '[data-rw="accept"]', '[data-rw="go"]'].map(sel => m.querySelector(sel));
    const picked = new Set(R.agentDrafts((RV.states.get(ws) || {}).comments).filter(c => !stagedOf(ws, c.id)).map(c => c.id));
    let busy = false;
    const comments = () => (RV.states.get(ws) || emptyState(ws)).comments;
    const rows = () => rewordRows(ws);
    const stateText = s => (!s ? '' : s.state === 'running' ? 'rewording…' : s.state === 'failed' ? 'failed' : s.state === 'accepting' ? 'accepting…' : 'reworded');
    let wasRunning = false;
    const render = () => {
      if (!m.isConnected) return;
      const cs = rows(), n = R.rewordCounts(stagedIn(ws).map(x => x.s)), authors = [...new Set(cs.map(c => R.authorOf(c)).filter(Boolean))];
      title.textContent = [cs.length ? `${cs.length.toLocaleString()} draft${cs.length === 1 ? '' : 's'}${authors.length ? ` by ${authors.join(', ')}` : ''}` : 'No drafts by an agent', R.rewordText(n)].filter(Boolean).join(' · ');
      const focus = m.contains(document.activeElement) && document.activeElement.closest('.rw-list') ? document.activeElement.value : null;
      listEl.innerHTML = cs.map(c => {
        const s = stagedOf(ws, c.id), st = stateText(s);
        return `<label class="rs-f rw-row" title="${escHtml(s && s.state === 'failed' ? s.error : String(c.body || ''))}"><input type="checkbox" value="${escHtml(c.id)}"${picked.has(c.id) ? ' checked' : ''}>`
          + `<span class="rs-fname wclip wclip-path">${escHtml(c.file)}:${escHtml(R.lineLabel(c.start, c.end).slice(1))}${R.commentSide(c.side) === 'old' ? ' (base)' : ''}</span>`
          + (st ? `<span class="rg-where rw-st" data-st="${escHtml(s.state)}">${s.state === 'running' || s.state === 'accepting' ? '<span class="ld-spin"></span>' : ''}${escHtml(st)}</span>` : '')
          + `<span class="rs-n rg-words wclip">${escHtml(String((s && s.state === 'ready' ? s.text : c.body) || '').split('\n')[0].slice(0, 90))}</span></label>`;
      }).join('') || '<div class="rs-n">Nothing to reword: the agents left no drafts here.</div>';
      // a draft's words keep their first word, or 12ch when it is longer, so its file:line gives way
      // first, never they to a sliver ("F.", W120b): each first word read, then each minimum set; cut,
      // they end where a word does (wordclip.js, W121a), whole in the row's tooltip
      const firsts = [...listEl.querySelectorAll('.rw-row .rg-words')].map(el => {
        const t = el.firstChild, w = t && t.nodeType === 3 && /\S+/.exec(t.data);
        if (!w) return null;
        const r = document.createRange();
        r.setStart(t, w.index);
        r.setEnd(t, w.index + w[0].length);
        return [el, r.getBoundingClientRect().width];
      }).filter(Boolean);
      for (const [el, w] of firsts) el.style.minWidth = `min(12ch, ${w}px)`;
      if (focus != null) { const again = [...listEl.querySelectorAll('input')].find(x => x.value === focus); if (again) again.focus(); }
      const going = [...picked].filter(id => cs.some(c => c.id === id)).length;
      ok.textContent = going ? `Reword ${going.toLocaleString()}` : 'Reword';
      ok.disabled = busy || !going;
      accept.disabled = !n.ready;
      accept.classList.toggle('primary', !!n.ready && !n.running);
      ok.classList.toggle('primary', !n.ready || !!n.running);
      discard.disabled = !(n.ready + n.running + n.failed);
      // the last rewording ending with the keyboard in the dialog: Accept all is the action now
      if (wasRunning && !n.running && n.ready && m.contains(document.activeElement) && !document.activeElement.closest('.rw-list, .rw-how')) accept.focus();
      wasRunning = !!n.running;
    };
    const off = CB.on('reword', d => { if (d && d.workspace === ws) render(); });
    const offReviews = CB.on('reviews', d => { if (d && d.workspace === ws) render(); });
    const close = () => {
      off(); offReviews();
      m.remove();
      if (!document.querySelector('.modal')) back.classList.add('hidden');
      back.onclick = null;
      if (opener && document.contains(opener)) opener.focus();
    };
    const go = async () => {
      const ask = R.rewordAsk(m.querySelector('input[name="rwPreset"]:checked')?.value || '', how.value);
      if (ask.error) { out.className = 'rs-out warn'; out.textContent = ask.error; how.focus(); return; }
      const cs = rows().filter(c => picked.has(c.id));
      if (!cs.length || busy) return;
      busy = true;
      const many = `${cs.length.toLocaleString()} draft${cs.length === 1 ? '' : 's'}`;
      out.className = 'rs-out';
      out.textContent = `Rewording ${many}: each shows on its card as it is done, and they go on if you close this.`;
      for (const c of cs) picked.delete(c.id);
      render();
      const started = (await R.eachLimited(cs, REWORD_AT_ONCE, c => rewordDraft(ws, c, ask))).filter(Boolean).length;
      busy = false;
      if (started < cs.length && m.isConnected) {
        out.className = 'rs-out warn';
        out.textContent = `Rewording ${started.toLocaleString()} of ${many}: the rest could not start, each saying why.`;
      }
      render();
    };
    // acceptAll saves the proposals that still fit their drafts in one request (POST
    // /api/reviews/comments/reword/accept), held 5 s on the bar first; the drafts changed since keep
    // their words and their proposals
    const acceptAll = () => {
      const cs = comments(), ready = stagedIn(ws).filter(x => x.s.state === 'ready');
      const fresh = ready.filter(x => R.stagedFresh(x.s, cs.find(c => c.id === x.id))), stale = ready.length - fresh.length;
      const staleText = stale ? `; ${stale.toLocaleString()} changed since ${stale === 1 ? 'it was' : 'they were'} reworded and wait${stale === 1 ? 's' : ''} on ${stale === 1 ? 'its card' : 'their cards'}` : '';
      if (!fresh.length) { out.className = 'rs-out warn'; out.textContent = `Saved none${staleText}.`; return; }
      const ids = fresh.map(x => x.id), noun = `${ids.length.toLocaleString()} reworded draft${ids.length === 1 ? '' : 's'}`;
      const body = { workspace: ws, ids };
      for (const x of fresh) RW.accepting.add(x.s.rid);
      CB.emit('reword', { workspace: ws });
      out.className = 'rs-out';
      out.textContent = `Accepting ${noun}: Undo on the bar keeps their words.`;
      const ended = CB.notify && CB.notify.hold
        ? CB.notify.hold({ key: (RV.states.get(ws) || {}).key || '', place: { view: 'review', ref: ws }, text: `Accepting ${noun}`, done: `Accepted ${noun}`, failed: 'Not all accepted',
          undone: 'The drafts keep their words', commit: { method: 'POST', url: '/api/reviews/comments/reword/accept', body } })
        : reviewCall('POST', 'reviews/comments/reword/accept', body).then(b => ({ state: 'done', answer: { status: 200, body: b } }), err => ({ state: 'failed', answer: { status: 0, body: { error: err.message || String(err) } } }));
      ended.then(async ({ state, answer }) => {
        const a = (answer && answer.body) || {}, saved = Array.isArray(a.saved) ? a.saved : [];
        for (const x of fresh) { RW.accepting.delete(x.s.rid); if (saved.includes(x.id)) RW.gone.add(x.s.rid); }
        if (saved.length) await loadReviews(ws).catch(() => {});
        if (m.isConnected) {
          const left = fresh.length - saved.length + ((a.stale || []).length);
          out.className = 'rs-out' + (state === 'undone' ? '' : state === 'failed' || stale || left ? ' warn' : ' ok');
          out.textContent = state === 'undone' ? 'Not accepted: the rewordings wait on their cards.'
            : state === 'failed' ? `Not all accepted: ${R.rewordFailText(a.error || 'the request failed')}.`
              : `Saved ${saved.length.toLocaleString()} reworded draft${saved.length === 1 ? '' : 's'}${staleText}${(a.stale || []).length ? `; ${a.stale.length.toLocaleString()} changed meanwhile and wait on their cards` : ''}.`;
        }
        CB.emit('reword', { workspace: ws });
      });
    };
    m.addEventListener('click', e => {
      const b = e.target.closest('button[data-rw]');
      if (!b || b.disabled) return;
      if (b.dataset.rw === 'close') close();
      else if (b.dataset.rw === 'go') go();
      else if (b.dataset.rw === 'accept') acceptAll();
      else if (b.dataset.rw === 'discard') { for (const { id } of stagedIn(ws)) dropReword(ws, id); out.className = 'rs-out'; out.textContent = 'Discarded the rewordings: the drafts keep their words.'; }
    });
    listEl.addEventListener('change', e => {
      if (!e.target.matches('input[type="checkbox"]')) return;
      if (e.target.checked) picked.add(e.target.value); else picked.delete(e.target.value);
      render();
    });
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !ok.disabled) { e.preventDefault(); go(); }
    });
    back.onclick = close;
    render();
    (m.querySelector('input[name="rwPreset"]:checked') || ok).focus();
  }

  // cardShown reports whether the card of comment id of workspace ws is in front of the user: ws the
  // workspace shown, no Board or Home over the editor (CB.rp.place 'board'), the card drawn and inside
  // the window and every scroller around it. A card scrolled away, or under Board or Home, is not.
  function cardShown(id, ws) {
    const el = document.querySelector(`.cb-rv-thread .cb-cm[data-id="${CSS.escape(id)}"]`);
    if (!el || (ws && ws !== currentRoot()) || (CB.rp && CB.rp.place && CB.rp.place() === 'board')) return false;
    if (el.checkVisibility && !el.checkVisibility()) return false;
    const r = el.getBoundingClientRect(), inside = b => r.bottom > b.top && r.top < b.bottom && r.right > b.left && r.left < b.right;
    if (!r.width || !r.height || !inside({ top: 0, left: 0, bottom: innerHeight, right: innerWidth })) return false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflow !== 'visible' && !inside(p.getBoundingClientRect())) return false;
    }
    return true;
  }

  // stagedEl is what a draft's card shows of its rewording (c the draft), drawn from its record:
  // running, with Cancel; reworded, the words proposed with Accept (while the draft is as it was
  // reworded), Edit, which opens them in the edit box, and Discard; held by Accept all, the words
  // proposed (Undo is on the bar); failed, "Not reworded" and why, with Try again and Dismiss.
  function stagedEl(s, c) {
    const el = document.createElement('div');
    el.className = 'cb-rw cb-rw-' + s.state;
    const what = `<span class="cb-rw-what" title="${escHtml(s.label)}">`;
    if (s.state === 'running') {
      el.innerHTML = `<div class="cb-rw-head"><span class="ld-spin"></span>${what}${s.label ? `Rewording · ${escHtml(s.label)}…` : 'Rewording…'}</span><span class="spacer"></span><button class="cb-cm-act" data-c="reword-cancel">Cancel</button></div>`;
    } else if (s.state === 'failed') {
      el.innerHTML = `<div class="cb-rw-head">${what}${s.label ? `Not reworded · ${escHtml(s.label)}` : 'Not reworded'}</span><span class="spacer"></span><button class="cb-cm-act" data-c="reword-retry">Try again</button><button class="cb-cm-act" data-c="reword-discard">Dismiss</button></div>`
        + `<div class="cb-rw-note">${escHtml(R.rewordFailText(s.error))}</div>`;
    } else if (s.state === 'accepting') {
      el.innerHTML = `<div class="cb-rw-head"><span class="ld-spin"></span>${what}Accepting · ${escHtml(s.label)}…</span></div><div class="cb-cm-body"></div>`;
      el.querySelector('.cb-cm-body').appendChild(mdFragment(s.text));
    } else {
      const fresh = R.stagedFresh(s, c);
      el.innerHTML = `<div class="cb-rw-head">${what}Reworded · ${escHtml(s.label)}</span><span class="spacer"></span>`
        + (fresh ? '<button class="cb-cm-act cb-rw-ok" data-c="reword-accept" title="Save these words as the comment\'s">Accept</button>'
          : '<button class="cb-cm-act cb-rw-ok" data-c="reword-accept" disabled title="The comment changed since it was reworded: Edit to compare">Accept</button>')
        + '<button class="cb-cm-act" data-c="reword-edit" title="Open these words in the edit box">Edit</button><button class="cb-cm-act" data-c="reword-discard">Discard</button></div>'
        + (fresh ? '' : '<div class="cb-rw-note">The comment changed since it was reworded: Edit to compare, or Discard.</div>') + '<div class="cb-cm-body"></div>';
      el.querySelector('.cb-cm-body').appendChild(mdFragment(s.text));
    }
    return el;
  }

  // ---- review comments: their Markdown and their boxes

  const fullTime = at => { const t = Date.parse(at || ''); return Number.isNaN(t) ? '' : paneutil.stamp(at); };
  // timeAgo is the panes' one time format; a page without the panes says the whole of it.
  const timeAgo = at => (typeof paneutil !== 'undefined' ? paneutil.when(at) : fullTime(at));

  // mdFragment renders a comment's Markdown with the preview's renderer and sanitizer, as the agent's
  // answers are (markdown.js's mdCommentFragment: web links open in a new tab, the images of the
  // attachments folder show, other links and images stay text), its code coloured.
  function mdFragment(md) {
    if (typeof mdCommentFragment !== 'function') { const p = document.createElement('p'); p.textContent = md; return p; }
    const frag = mdCommentFragment(md);
    if (typeof highlightFence === 'function') for (const pre of frag.querySelectorAll('pre[data-lang]')) pre.innerHTML = highlightFence(pre.textContent, pre.dataset.lang);
    if (typeof colorFences === 'function') colorFences(frag);
    return frag;
  }

  // mdInline is one line of a comment's Markdown as inline nodes (its bold, code and links rendered,
  // no block around them): a row's summary.
  function mdInline(line) {
    const out = document.createElement('span'), frag = mdFragment(String(line || '').replace(/^#{1,6}\s+/, '').replace(/^[-*>]\s+/, ''));
    const first = frag.nodeType === 11 ? frag.firstElementChild : frag;
    out.className = 'cb-md-inline';
    if (first && /^(P|H[1-6]|LI)$/.test(first.tagName)) out.append(...first.childNodes); else out.textContent = line;
    return out;
  }

  const grow = ta => { ta.style.height = 'auto'; ta.style.height = Math.min(320, ta.scrollHeight + 2) + 'px'; };

  // composerEl is the box a comment is written or edited in: Markdown, ⌘↩ (Ctrl+Enter) saves, Esc
  // cancels. state: {seq, id (the comment edited), draft, side, start, end, text; title and
  // placeholder for a box that writes no comment on lines; for words Reword… proposed, reworded,
  // their label, and original, the comment's words, which Show original shows under the box}; the
  // box is kept with it, so redrawing what is around it keeps what was typed.
  function composerEl(state, { save, cancel }) {
    if (state.el) return state.el;
    const el = state.el = document.createElement('div');
    el.className = 'cb-cm cb-cm-edit';
    el.setAttribute('data-own-keys', '');
    const title = state.title || (state.id ? (state.reworded ? `Edit comment · reworded: ${state.reworded}` : 'Edit comment') : `Comment on ${R.lineLabel(state.start, state.end)}${state.side === 'old' ? ' (base)' : ''}`);
    const placeholder = state.placeholder != null ? state.placeholder : state.id ? '' : 'Feedback for the agent';
    const orig = state.reworded ? '<button class="cb-cm-act" data-c="orig" aria-expanded="false" title="The comment\'s words before Claude reworded them">Show original</button>'
      : state.id ? '<button class="cb-cm-act" data-c="orig" disabled title="These words were not reworded">Show original</button>' : '';
    el.innerHTML = `<div class="cb-cm-head"><span class="cb-cm-where" title="${escHtml(title)}">${escHtml(title)}</span><span class="spacer"></span>${orig}<span class="cb-cm-hint">Markdown · ${MAC ? '⌘↩' : 'Ctrl+Enter'} saves · Esc cancels${state.id && state.draft === false ? ' · sent: the agent sees the edit only in a later round' : ''}</span></div>` +
      (state.reworded ? '<div class="cb-rw-orig cb-cm-body hidden"></div>' : '') +
      `<textarea class="cb-cm-input" aria-label="${escHtml(title)}" rows="3" spellcheck="true" placeholder="${escHtml(placeholder)}"></textarea>` +
      `<div class="cb-cm-foot"><span class="cb-cm-err"></span><button class="tbtn" data-c="cancel">Cancel</button><button class="tbtn primary" data-c="save">${escHtml(state.saveLabel || (state.id && !state.draft ? 'Save' : 'Save draft'))}</button></div>`;
    const ta = el.querySelector('textarea'), saveBtn = el.querySelector('button[data-c="save"]');
    ta.value = state.text || '';
    CB.attach?.textarea(ta, { kind: 'comment' });
    // Z7-21: nothing to save until there are words, and the button says so
    const canSave = () => { const ok = !!ta.value.trim(); saveBtn.disabled = !ok; saveBtn.title = ok ? '' : 'Write the comment first'; return ok; };
    canSave();
    ta.addEventListener('input', () => { state.text = ta.value; grow(ta); canSave(); });
    ta.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (canSave()) save(); } else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    });
    if (state.reworded) el.querySelector('.cb-rw-orig').appendChild(mdFragment(state.original || ''));
    el.addEventListener('click', e => {
      const b = e.target.closest('button[data-c]');
      if (b && b.dataset.c === 'save') { if (canSave()) save(); } else if (b && b.dataset.c === 'cancel') cancel();
      else if (b && b.dataset.c === 'orig') {
        const shown = el.querySelector('.cb-rw-orig').classList.toggle('hidden') === false;
        b.textContent = shown ? 'Hide original' : 'Show original';
        b.setAttribute('aria-expanded', String(shown));
      }
    });
    requestAnimationFrame(() => grow(ta));
    return el;
  }

  // saveComposed saves what a composer holds, as a new comment or the edited one's body; false with
  // the reason shown in the box when the server refused it.
  async function saveComposed(ws, state) {
    const ta = state.el && state.el.querySelector('textarea'), err = state.el && state.el.querySelector('.cb-cm-err');
    const body = (ta ? ta.value : state.text || '').trim();
    if (!body) { if (ta) ta.focus({ preventScroll: true }); return false; }
    if (state.busy) return false;
    state.busy = true;
    for (const b of state.el ? state.el.querySelectorAll('button') : []) b.disabled = true;
    if (err) err.textContent = '';
    try {
      if (state.id) await updateComment(ws, state.id, { body });
      else await addComment(ws, { file: state.file, side: state.side, start: state.start, end: state.end, anchor: state.anchor, ...(state.hunk ? { hunk: state.hunk } : {}), body });
      return true;
    } catch (e) {
      if (err) err.textContent = e.message || String(e);
      return false;
    } finally {
      state.busy = false;
      for (const b of state.el ? state.el.querySelectorAll('button') : []) b.disabled = false;
    }
  }

  // discardable runs then, a composer closing, at once, asking nothing. With text typed in it (other
  // than what it opened with) an Undo of this tab's offers, for 5 s, to open the box again as it was:
  // reopen(state), which says so where it cannot.
  function discardable(state, then, reopen) {
    const text = String(state.text || '').trim();
    then();
    if (text && text !== String(state.orig || '').trim() && reopen) discardedComment(() => reopen(state));
  }

  // discardedComment is the Undo of a comment box closed with text typed in it (discardable, and the
  // document and capture boxes, doccomments.js and artifacts.js): reopen opens it again as it was.
  function discardedComment(reopen) {
    CB.notify.undo({ text: 'Closed the comment you were writing', undone: 'The comment is back as you left it', undo: reopen });
  }

  // composer is a box to write a comment in outside the review tabs, a comment on a QA capture
  // (artifacts.js): composerEl's, titled title, holding text, a draft's button reading Save Draft.
  // Saving hands the body typed to onSave, whose refusal (a rejected promise) shows in the box, the
  // buttons usable again; Cancel and Esc call onCancel once the box may close (discardable).
  // onReopen opens the box again as it was, the Undo of a Cancel with text typed (discardable); orig
  // is what it opened with, text by default (words brought back are typed, not its own).
  function composer({ title = '', placeholder = 'Feedback for the agent', text = '', orig = text, draft = true, saveLabel = '', onSave, onCancel, onReopen } = {}) {
    const state = { seq: ++composeSeq, id: draft ? '' : 'edit', draft, title, placeholder, text, orig, saveLabel };
    const save = async () => {
      const ta = state.el.querySelector('textarea'), err = state.el.querySelector('.cb-cm-err'), body = ta.value.trim();
      if (!body) { ta.focus({ preventScroll: true }); return; }
      if (state.busy) return;
      state.busy = true;
      for (const b of state.el.querySelectorAll('button')) b.disabled = true;
      err.textContent = '';
      try { await onSave(body); } catch (e) { err.textContent = e.message || String(e); } finally {
        state.busy = false;
        for (const b of state.el.querySelectorAll('button')) b.disabled = false;
      }
    };
    return composerEl(state, { save, cancel: () => { if (!state.busy) discardable(state, onCancel, onReopen); } });
  }

  // focusSoon focuses a textarea once it shows (a view zone's box shows on the editor's next render).
  function focusSoon(ta, tries = 20) {
    if (!ta || !ta.isConnected || tries <= 0) return;
    if (ta.getClientRects().length && ta.offsetParent) { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); if (document.activeElement === ta) return; }
    requestAnimationFrame(() => focusSoon(ta, tries - 1));
  }

  // cardEl is a comment as its thread shows it: status, the agent that wrote it (R.authorLabel; none
  // for the user's own), where it is (its lines, a spot on a capture: R.mediaPlace, or lines of a doc
  // and their headings: R.docPlace) and age, its actions, the words selected of a doc's passage, its
  // Markdown. The user edits, resolves, reopens and deletes an agent's comment as their own.
  // A draft of a review space posted to GitHub (github, the review's address) is resolved there: it
  // links to its review instead of Reopen. In a review tab (ws, its workspace) a draft on lines also
  // has Reword… (R.rewordable), and under its words its rewording (stagedEl).
  // timeNotes are a card's time: a sent comment's when it went, not when it last changed, and
  // "edited" once its words changed since (c.edited), the agent seeing them only in a later round
  // (Z7-24); any other comment's when it last changed.
  function timeNotes(c, ws) {
    if (!c.round) return [{ text: timeAgo(c.updated || c.created), title: fullTime(c.updated || c.created) }];
    const st = RV.states.get(ws), rd = st && (st.rounds || []).find(r => r.n === c.round), at = (rd && rd.submitted) || c.created;
    return [{ text: timeAgo(at), title: `Sent ${fullTime(at)}` },
      ...(c.edited ? [{ text: 'edited', title: `Edited ${fullTime(c.edited)} · the agent sees the new words only if it goes in a later round` }] : [])];
  }

  // replyNote says on a reply's card what it answers (Z6-06): the comment sent before at its place
  function replyNote(c, ws) {
    if (!c.replyTo) return [];
    const st = RV.states.get(ws), parent = st && (st.comments || []).find(x => x.id === c.replyTo);
    const said = parent ? String(parent.body || '').trim().split('\n')[0] : '';
    return [{ text: 'reply', title: said ? `In reply to: ${said}` : 'A reply to the comment sent before at these lines' }];
  }

  // sentWhy is why a comment sent with a round is no longer discarded: it is resolved instead
  const sentWhy = c => `Sent with round ${c.round}: Resolve it instead`;
  // rewordWhy is why Reword… is off on a comment on lines of code: only a draft not yet sent rewords
  const rewordWhy = c => (c.github ? 'Posted to GitHub: only a draft not yet sent can be reworded' : c.round ? `Sent with round ${c.round}: only a draft not yet sent can be reworded` : 'Only a draft can be reworded');

  function cardEl(c, ws = '') {
    const posted = !!c.github, reword = !!ws && R.rewordable(c);
    // a draft is discarded as its row in Comments is, by that word (Z6-22); its Leave out is its tick (draftRow).
    // An action the comment's state rules out keeps its place, off, saying why (w127e); Reword… is
    // for comments on lines of code alone (a document's or a capture's has none).
    const acts = [['edit', 'Edit'], ...(reword ? [['reword', 'Reword…']] : ws && R.isLines(c) ? [['reword', 'Reword…', rewordWhy(c)]] : []), ['discard', 'Discard', c.round ? sentWhy(c) : ''],
      posted ? null : c.status === 'resolved' ? ['reopen', 'Reopen'] : c.status !== 'draft' ? ['resolve', 'Resolve'] : ['resolve', 'Resolve', 'A draft cannot be resolved: it is not sent yet']].filter(Boolean);
    const where = R.isMedia(c) ? R.mediaPlace(c) : R.isDoc(c) ? R.docPlace(c) : R.lineLabel(c.start, c.end) + (R.commentSide(c.side) === 'old' ? ' · base' : '');
    const el = commentCard({
      cls: `cb-cm-${c.status}`, id: c.id, chip: posted ? 'On GitHub' : R.statusLabel(c.status), author: R.authorLabel(c), where,
      notes: [...(c.round ? [{ text: `round ${c.round}` }] : []), ...replyNote(c, ws), ...timeNotes(c, ws)],
      acts: [...acts.map(([c, label, why]) => ({ c, label, why })), ...(posted ? [{ href: c.github, label: 'Open review', title: 'Open the review it was posted with on GitHub' }] : [])],
      quote: R.isDoc(c) && c.doc ? c.doc.quote || '' : '', body: typeof paneutil !== 'undefined' ? paneutil.unprefixed(c.body) : c.body,
    });
    if (ws && typeof commentsutil !== 'undefined' && commentsutil.pending(c)) el.appendChild(draftRow(c, ws));
    const s = reword ? stagedOf(ws, c.id) : null;
    if (s) el.appendChild(stagedEl(s, c));
    return el;
  }

  // draftRow is a draft's own row in a review tab (FB08): in or left out, "draft k of N" of the
  // Comments pane's order, its triage, and Leave out, Use agent's words (once you edited an agent's
  // words) and Ask the agent.
  // The row reads for who reviews: a builder's draft goes with the round, a reviewer's publishes. Its
  // tick is the Comments pane's (in or left out); the buttons wrap under it in a narrow diff.
  function draftRow(c, ws) {
    const U = commentsutil, st = RV.states.get(ws), at = st ? U.positionOf(st.comments, c.id) : null, on = U.included(c), triage = U.triageOf(c);
    const reviewer = !!(CB.changes && CB.changes.reviewSpace && CB.changes.reviewSpace(ws)), sev = U.severityOf(c);
    const kept = !on && !!st && U.keptOf(st.comments).some(x => x.id === c.id);
    const row = document.createElement('div');
    row.className = 'cb-cm-draftrow';
    const btn = (cmd, label, title) => `<button class="cb-cm-btn" data-c="${cmd}" title="${escHtml(title)}">${escHtml(label)}</button>`;
    const state = on ? (reviewer ? 'Publishes' : 'In the round') : kept ? 'Not published' : 'Left out';
    row.innerHTML = `<span class="cb-cm-drafthead"><button class="cb-cm-tick" data-c="out" role="checkbox" aria-checked="${on}" title="${escHtml(U.tickTip(on, { reviewer, kept }))}">${on ? CB.icon('check', 12) : ''}</button>`
      + `<span class="cb-cm-in${on ? ' on' : ''}">${state}</span>`
      + `<span class="cb-cm-sev cb-cm-sev-${sev}">${escHtml(sev)}</span>`
      + `<span class="cb-cm-triage cb-cm-t-${triage}">${escHtml(U.triageChip(c, { reviewer }))}</span>`
      + (at ? `<span class="cb-cm-dim" title="J / K in the Comments pane step the drafts">draft ${at.k} of ${at.n}</span>` : '') + '</span>'
      + '<span class="cb-cm-draftacts">'
      + (c.original ? btn('restore', 'Use agent\'s words', 'Puts back the words the agent wrote') : R.authorLabel(c) ? '<button class="cb-cm-btn" data-c="restore" disabled title="You have not changed the agent\'s words">Use agent\'s words</button>' : '')
      + btn('ask', 'Ask the agent', 'Puts this comment in the Agent pane\'s composer as a question; nothing sends until you do') + '</span>';
    return row;
  }

  // commentCard is a comment's card, the review's own (cardEl) or a GitHub reviewer's (prs.js): its
  // head, a chip, the agent that wrote it (author, its chip's words), where it is, dim notes {text,
  // title?} and actions (buttons {c, label}, or links
  // {href, label, title?} to a web page, as markdown.js keeps them, which open in a new tab), the words
  // quoted of what it is on (quote), over its Markdown (mdFragment, which keeps what it renders from
  // running or loading anything).
  function commentCard({ cls = '', id = '', chip = '', author = '', where = '', notes = [], acts = [], quote = '', body = '' } = {}) {
    const el = document.createElement('div');
    el.className = 'cb-cm' + (cls ? ' ' + cls : '');
    if (id) el.dataset.id = id;
    const web = href => typeof MD_WEB_LINK !== 'undefined' && MD_WEB_LINK.test(href);
    const act = a => (a.href ? (web(a.href) ? `<a class="cb-cm-act" href="${escHtml(a.href)}" target="_blank" rel="noopener noreferrer"${a.title ? ` title="${escHtml(a.title)}"` : ''}>${escHtml(a.label)}</a>` : '')
      : actButton(a));
    el.innerHTML = `<div class="cb-cm-head">${chip ? `<span class="cb-cm-chip">${escHtml(chip)}</span>` : ''}`
      + `${author ? `<span class="cb-cm-author" title="Left by an agent reviewing the changes">${escHtml(author)}</span>` : ''}${where ? `<span class="cb-cm-where">${escHtml(where)}</span>` : ''}` +
      notes.map(n => `<span class="cb-cm-dim"${n.title ? ` title="${escHtml(n.title)}"` : ''}>${escHtml(n.text)}</span>`).join('') +
      '<span class="spacer"></span>' + acts.map(act).join('') +
      (acts.length ? `<button class="cb-cm-fold" title="Its actions: no room for them on the card" aria-label="Actions" aria-haspopup="menu" aria-expanded="false">${ICON.more}</button>` : '') + '</div>' + (quote ? `<div class="cb-cm-quote">“${escHtml(quote)}”</div>` : '') + '<div class="cb-cm-body"></div>';
    el.querySelector('.cb-cm-body').appendChild(mdFragment(body));
    const fold = el.querySelector('.cb-cm-fold');
    if (fold) fold.addEventListener('click', () => foldMenu(fold));
    headFits.observe(el.querySelector('.cb-cm-head'));
    return el;
  }
  // ACT_ICONS are the icons a card's actions take when its head is too narrow for their words
  // (fitHead); an action with none keeps its words.
  const ACT_ICONS = { edit: 'pencil', reword: 'sparkle', discard: 'trash', delete: 'trash', reopen: 'refresh', resolve: 'check' };
  function actButton(a) {
    const name = ACT_ICONS[a.c];
    if (name === 'pencil' && CB.icons && !CB.icons.has('pencil')) CB.icons.add('pencil', '<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/>');
    const icon = name && CB.icon ? CB.icon(name, 12, 'cb-cm-ai') : '';
    return `<button class="cb-cm-act" data-c="${escHtml(a.c)}" title="${escHtml(a.why || a.title || a.label)}" aria-label="${escHtml(a.label)}"${icon ? ' data-ic' : ''}${a.why ? ' disabled' : ''}>${icon}<span class="cb-cm-aw">${escHtml(a.label)}</span></button>`;
  }
  // fitHead fits a card's head in its one row, never leaving anything as a sliver: its dim notes go
  // whole, the last (its date) first (r20fable-2), then its actions become their icons (their words
  // in their tooltips and names), so the agent that wrote it and where it is stay whole; where even
  // the icons do not fit (a 412px window's editor beside the sidebar), they fold into its ⋯ (w127j).
  function fitHead(head) {
    const dims = [...head.querySelectorAll(':scope > .cb-cm-dim')];
    for (const d of dims) d.classList.remove('cb-cm-gone');
    head.classList.remove('cb-cm-iconic', 'cb-cm-folded');
    // cut by any part of a pixel (wbutil.overflows, W120b): the head, and each of its words that clips its own
    const tight = () => wbutil.overflows(head) || [...head.querySelectorAll(':scope > :is(.cb-cm-where, .cb-cm-author, .cb-cm-dim:not(.cb-cm-gone))')].some(wbutil.overflows);
    for (let i = dims.length - 1; i >= 0 && tight(); i--) dims[i].classList.add('cb-cm-gone');
    if (head.querySelector(':scope > .cb-cm-act[data-ic]') && tight()) head.classList.add('cb-cm-iconic');
    if (head.querySelector(':scope > .cb-cm-fold') && tight()) head.classList.add('cb-cm-folded');
  }
  // foldMenu is a folded head's ⋯: each of its actions as a row, as the action's own button does it,
  // one off with its why as its second line
  function foldMenu(fold) {
    if (!CB.menu) return;
    const rows = [...fold.parentElement.querySelectorAll(':scope > .cb-cm-act')].map(b => {
      const label = b.getAttribute('aria-label') || b.textContent.trim();
      return b.disabled ? { label, disabled: true, desc: b.title, title: b.title } : { label, action: () => b.click() };
    });
    // in the diff's view zone ctxmenu takes it for a place of typing and leaves it unmarked: it says
    // so itself
    fold.setAttribute('aria-expanded', 'true');
    CB.menu.openAt(fold, rows, { onClose: () => fold.setAttribute('aria-expanded', 'false') });
  }
  // the heads fit as a thread's box is placed or filled (placeZone, fillZone) and as any card's width
  // changes; fitCards(el) fits the heads in el
  const headFits = new ResizeObserver(es => { for (const e of es) if (e.target.isConnected) fitHead(e.target); else headFits.unobserve(e.target); });
  const fitCards = el => { for (const h of el.querySelectorAll('.cb-cm-head')) if (h.querySelector(':scope > :is(.cb-cm-dim, .cb-cm-act)')) fitHead(h); };

  // commentAction runs a card's Edit, Leave out, Discard (discardDraft: Undo in its toast, no
  // question; 'delete' is its older name), Resolve or Reopen; edit(c) starts editing in place. A review
  // tab's cards also have Reword… (from, the button: rewordPop) and their rewording's Cancel, Accept,
  // Edit, which edits the comment in place with the words proposed (edit(c, {text, label})), and
  // Discard or Dismiss.
  async function commentAction(ws, c, action, edit, from = null) {
    try {
      if (action === 'edit') edit(c);
      else if (action === 'reword') rewordPop(ws, c, from, edit);
      else if (action === 'reword-cancel' || action === 'reword-discard') dropReword(ws, c.id);
      else if (action === 'reword-accept') await acceptReword(ws, c);
      else if (action === 'reword-retry') { const s = stagedOf(ws, c.id); if (s && s.state === 'failed' && activity()) await activity().retry(s.rid); }
      else if (action === 'reword-edit') {
        const s = stagedOf(ws, c.id);
        if (s && s.state === 'ready') { takeReword(ws, s.rid); edit(c, { text: s.text, label: s.label }); }
      }
      else if (action === 'discard' || action === 'delete') await discardDraft(ws, c);
      else if (action === 'resolve' || action === 'reopen') await updateComment(ws, c.id, { status: action === 'resolve' ? 'resolved' : 'open' });
      else if (action === 'out') await updateComment(ws, c.id, { out: !c.out });
      else if (action === 'restore') await updateComment(ws, c.id, { restore: true });
      else if (action === 'ask') askAgent({ workspace: ws, file: c.file || '', from: c.start || 0, to: c.end || 0, side: c.side || 'new', question: c.body });
    } catch (err) { notify(`${action === 'reword-accept' ? 'Cannot save the reworded comment' : `Cannot ${action} the comment`}: ${err.message || err}`, 5000); }
  }

  // fetchBase asks GET /api/file/base for the file's version in the commit its changes are against,
  // for the base the Changes view compares with.
  async function fetchBase(pid, path) {
    const s = appState(), qs = new URLSearchParams({ project: pid || '', path });
    if (s && s.base) qs.set('base', s.base);
    const res = await fetch('/api/file/base?' + qs);
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* a plain text error */ }
    if (!res.ok) throw new Error((data && data.error) || text.trim() || res.statusText);
    return data || {};
  }

  // fetchDisk asks GET /api/file for the file as it is on disk: its text, the saved one.
  async function fetchDisk(pid, path) {
    const res = await fetch('/api/file?' + new URLSearchParams({ project: pid || '', path }));
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || typeof data.content !== 'string') throw new Error((data && data.error) || res.statusText || 'error ' + res.status);
    return data.content;
  }

  // fetchRoundFile asks GET /api/reviews/rounds/file for the file as round n's snapshot of the code held
  // it (n 0: the base the Changes view compares with), answered as GET /api/file/base answers.
  async function fetchRoundFile(ws, n, path) {
    const res = await fetch('/api/reviews/rounds/file?' + new URLSearchParams({ workspace: ws, round: n ? String(n) : 'base', path }));
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* a plain text error */ }
    if (!res.ok) throw new Error((data && data.error) || text.trim() || res.statusText);
    return data || {};
  }

  // jumpDefault opens the file in a regular editor tab, the way the app opens files.
  function jumpDefault(path, line, col) {
    const opts = { line, col, center: true, focus: true, push: true };
    if (CB.groups && typeof CB.groups.open === 'function') return CB.groups.open(path, { ...opts, kind: 'file' });
    return CB.open(path, opts);
  }

  // setReviewedKeys checks off (on) or clears review marks through app.js, which stores them and
  // tells everything showing them (cb:changes).
  function setReviewedKeys(keys, on) {
    if (typeof setReviewed !== 'function') { notify('Review marks are not available here'); return false; }
    setReviewed(keys, on);
    return true;
  }

  // toggleFilter switches the changes F7 steps through between all and the unreviewed ones (U).
  function toggleFilter() {
    const s = appState();
    if (!s) return;
    const mode = s.chgFilter === 'pending' ? 'all' : 'pending';
    if (typeof setChangeFilter === 'function') setChangeFilter(mode);
    else { s.chgFilter = mode; notify(mode === 'pending' ? 'Stepping through unreviewed changes' : 'Stepping through all changes', 1500); }
    for (const t of instances) t.renderBar();
  }

  class ReviewTab {
    constructor(host, opts) {
      this.id = ++seq;
      this.host = host;
      this.opts = opts;
      this.pid = opts.pid || curPid();
      this.path = null;
      this.gen = 0;              // bumped by every setPath: answers about an older file are dropped
      this.file = null;          // the CB.files state of the file, and the release of its retain
      this.snap = null;          // a review round's snapshot of the file, the right side instead (round)
      this.unplaced = 0;         // comments of the rounds shown whose lines their side lacks
      this.release = null;
      this.base = null;          // GET /api/file/base's answer
      this.baseError = '';
      this.fileError = '';
      this.fatal = '';           // why there is no diff editor (Monaco did not load)
      this.view = { kind: 'loading', left: null, right: null };
      this.lineChanges = [];     // the diff's line changes, and as reviewutil spans: the differences
      this.spans = [];
      this.runs = [];            // the file's /api/changes runs on the base side, and their review keys
      this.keys = [];
      this.fileKey = null;       // the review key of a changed file without line runs
      this.spanRuns = [];        // per span, the runs it shows
      this.states = [];          // per span, its review state
      this.anchorMap = new Map();
      this.cur = -1;             // the difference the caret is in, or last went to
      this.side = 'modified';    // the side last focused
      this.result = null;        // the diff's computation result, and the model versions it describes
      this.diffAt = null;
      this.land = null;          // where to put the caret once the diff of a new file is in
      this.edge = null;          // the last "press F7 again" hint
      this.busy = false;         // a revert or its undo is being saved
      this.undo = new Map();     // path -> reverts ⌘Z can undo, the last one last
      this.hidden = new Map();   // path -> banners the user hid
      this.models = { base: null, empty: null, path: null };
      this.layoutMode = pref.get('reviewLayout', 'side') === 'unified' ? 'unified' : 'side';
      this.collapse = !!pref.get('reviewCollapse', false);
      this.mode = 'review';      // or 'edit': the current version is edited in the tab (setMode)
      this.held = '';            // the key that switched the mode, while it repeats
      this.seenChanges = undefined;  // the /api/changes result the left side was last checked against
      this.bannerKey = '';
      this.menuOwn = null;
      this.timers = {};
      this.subs = [];
      this.zones = new Map();    // the comment threads under their lines, by editor and line (addZone)
      this.compose = null;       // the comment being written, shown under the lines it is about (composerEl's state)
      this.unsaved = new Map();  // path -> a comment being written there when the tab moved on, back when it returns
      this.editing = null;       // the comment being edited in place (composerEl's state)
      this.plus = null;          // the changed line under the mouse, whose gutter shows a '+': {side, line}
      this.showOutdated = new Set(); // the outdated comments shown whole, by id
      this.outdatedOpen = false;     // the strip unfolded to its rows
      this.outdatedKey = '';
      this.reveal = null;        // a comment to bring into view once the diff and the comments are in
      this.paneBeside = false;   // a pane of the group lies beside the diff (beside)
      this.disposed = false;
      this.build();
      instances.add(this);
      this.ready = CB.monaco.then(() => { if (!this.disposed) this.init(); });
      this.ready.catch(err => { this.fatal = err.message || String(err); this.present(); });
    }

    // ---- DOM

    build() {
      const root = this.root = document.createElement('div');
      root.className = 'cb-review';
      root.tabIndex = -1;
      root.dataset.layout = this.layoutMode;
      this.fitWatch = new ResizeObserver(() => this.fitLayout());
      this.fitWatch.observe(root);
      root.innerHTML = `<div class="cb-rv-bar" role="toolbar" aria-label="Review">
          <button class="cb-rv-mode" data-a="mode" aria-pressed="false">${ICON.edit}<span class="cb-rv-mode-text">Reviewing</span></button>
          <button class="cb-rv-btn" data-a="undoRevert" disabled title="Nothing reverted to undo" aria-label="Undo Revert">${ICON.undo}</button>
          <span class="cb-rv-sep"></span>
          <button class="cb-rv-btn" data-a="prev" title="Previous difference (${kbd('prev')})">${ICON.up}</button>
          <button class="cb-rv-btn" data-a="next" title="Next difference (${kbd('next')})">${ICON.down}</button>
          <span class="cb-rv-sep"></span>
          <button class="cb-rv-btn" data-a="jump" title="Jump to source (${kbd('jump')})">${ICON.jump}</button>
          <button class="cb-rv-btn" data-a="ask" title="Ask the agent about this change">${ICON.ask}</button>
          <span class="cb-rv-sep"></span>
          <button class="cb-rv-btn" data-a="prevFile" title="Previous file">${ICON.left}</button>
          <span class="cb-rv-files"></span>
          <button class="cb-rv-btn" data-a="nextFile" title="Next file">${ICON.right}</button>
          <span class="cb-rv-sep"></span>
          <span class="cb-rv-seg" role="radiogroup" aria-label="Viewer"><button data-a="side" role="radio" aria-checked="false" title="Side-by-side viewer" aria-label="Side-by-side viewer">${ICON.viewSide}<span class="cb-rv-seg-t">Side-by-side</span></button><button data-a="unified" role="radio" aria-checked="false" title="Unified viewer" aria-label="Unified viewer">${ICON.viewUnified}<span class="cb-rv-seg-t">Unified</span></button></span>
          <button class="cb-rv-btn" data-a="collapse" title="Collapse unchanged fragments">${ICON.collapse}</button>
          <span class="spacer"></span>
          <button class="cb-rv-chip" data-a="filter" aria-pressed="false" title="F7 steps through every change: press for the unreviewed ones only (U)">Unreviewed only</button>
          <span class="cb-rv-count"></span>
          <button class="cb-rv-btn cb-rv-more" data-a="more" title="More: the files, the viewer, the count" aria-label="More" aria-haspopup="menu" aria-expanded="false">${ICON.more}</button>
        </div>
        <div class="cb-rv-banners"></div>
        <div class="cb-rv-outdated hidden"></div>
        <div class="cb-rv-heads"><div class="cb-rv-head cb-rv-head-base"></div><div class="cb-rv-head cb-rv-head-cur"></div></div>
        <div class="cb-rv-body"></div>
        <div class="cb-rv-msg"></div>`;
      const q = s => root.querySelector(s);
      this.el = {
        bar: q('.cb-rv-bar'), files: q('.cb-rv-files'), count: q('.cb-rv-count'), filter: q('[data-a="filter"]'), banners: q('.cb-rv-banners'), outdated: q('.cb-rv-outdated'),
        heads: q('.cb-rv-heads'), base: q('.cb-rv-head-base'), cur: q('.cb-rv-head-cur'), body: q('.cb-rv-body'), msg: q('.cb-rv-msg'), modeText: q('.cb-rv-mode-text'),
        btn: a => q(`[data-a="${a}"]`),
      };
      // The body is an editor host: app.js's key handler treats keys there as the editor's
      this.el.body.classList.add('cb-editor-host');
      // Toolbar buttons don't take the focus from the diff, so keys keep going to it
      this.el.bar.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
      this.el.bar.addEventListener('click', e => {
        const b = e.target.closest('button[data-a]');
        if (!b || b.disabled) return;
        const run = {
          prev: () => this.step(-1), next: () => this.step(1), jump: () => this.jumpToSource(), prevFile: () => this.stepFile(-1), nextFile: () => this.stepFile(1),
          side: () => this.setLayout('side'), unified: () => this.setLayout('unified'), collapse: () => this.setCollapse(!this.collapse), filter: toggleFilter,
          ask: () => this.askAgent(), mode: () => this.toggleMode(), undoRevert: () => this.undoRevert(), more: () => this.barMore(b),
        }[b.dataset.a];
        if (run) run();
      });
      root.addEventListener('keydown', e => this.onModeKey(e));
      this.el.banners.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
      this.el.outdated.addEventListener('click', e => this.onOutdatedClick(e));
      // With Monaco's menu off, macOS would select the word under a right click as a page selection,
      // which every later copy would copy instead of the editor's selection; a comment's box keeps the
      // browser's own menu
      const inThread = e => !!(e.target.closest && e.target.closest('.cb-rv-thread'));
      this.el.body.addEventListener('mousedown', e => { if (e.button === 2 && this.ownMenu() && !inThread(e)) e.preventDefault(); }, true);
      this.el.body.addEventListener('contextmenu', e => { if (this.ownMenu() && !inThread(e)) e.preventDefault(); }, true);
      let acc = 0;
      this.el.body.addEventListener('wheel', e => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        e.stopPropagation();
        const r = EU.wheelZoom(acc, e.deltaY, e.deltaMode);
        acc = r.acc;
        if (r.step && this.diff) this.setFont(this.mod.getOption(window.monaco.editor.EditorOption.fontSize) + r.step);
      }, { capture: true, passive: false });
      if (this.host.isConnected && getComputedStyle(this.host).position === 'static') this.host.style.position = 'relative';
      this.host.appendChild(root);
    }

    // ownMenu tells whether the tab draws Workbench's menu (ctxmenu.js) rather than Monaco's; it is
    // decided when the diff editor is made, as Monaco's own menu is an option of it.
    ownMenu() {
      if (this.menuOwn == null) this.menuOwn = !!(CB.menu && typeof CB.menu.open === 'function');
      return this.menuOwn;
    }

    // init makes the diff editor once Monaco is in.
    init() {
      const m = this.monaco = window.monaco;
      if (getComputedStyle(this.host).position === 'static') this.host.style.position = 'relative';
      const size = fontSize();
      this.diff = m.editor.createDiffEditor(this.el.body, {
        theme: themes.monaco(themes.current()), automaticLayout: true, fontFamily: codeFont(), fontSize: size, lineHeight: lineHeightFor(size), fontLigatures: false,
        minimap: { enabled: false }, glyphMargin: true, lineDecorationsWidth: DECOR_W, lineNumbersMinChars: 4, folding: false,
        renderLineHighlight: 'all', renderLineHighlightOnlyWhenFocus: true, scrollBeyondLastLine: false, smoothScrolling: false, cursorWidth: 2,
        fixedOverflowWidgets: true, useShadowDOM: false, contextmenu: !this.ownMenu(),
        stickyScroll: { enabled: false }, 'semanticHighlighting.enabled': false, inlayHints: { enabled: 'off' }, // the same colours on both sides
        hover: { delay: 500, sticky: true }, mouseWheelZoom: false, renderWhitespace: 'none', unusualLineTerminators: 'off',
        scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12, useShadows: false }, overviewRulerBorder: false, bracketPairColorization: { enabled: false },
        readOnly: true, readOnlyMessage: { value: this.readOnlyText() },
        originalEditable: false, renderSideBySide: this.renderSide(), useInlineViewWhenSpaceIsLimited: false, enableSplitViewResizing: true,
        ignoreTrimWhitespace: false, renderIndicators: false, renderMarginRevertIcon: false, renderGutterMenu: false, renderOverviewRuler: true,
        diffCodeLens: false, diffWordWrap: 'off', diffAlgorithm: 'advanced', maxComputationTime: 5000,
        hideUnchangedRegions: this.hideOptions(), experimental: { showMoves: false },
      });
      this.orig = this.diff.getOriginalEditor();
      this.mod = this.diff.getModifiedEditor();
      // the side edited in the tab, outlined while editing; a double-click in its text edits it
      const cur = this.mod.getContainerDomNode();
      cur.classList.add('cb-rv-side-cur');
      cur.addEventListener('dblclick', e => this.onDouble(e));
      this.marks = this.mod.createDecorationsCollection();
      this.paintMod = this.mod.createDecorationsCollection();
      this.paintOrig = this.orig.createDecorationsCollection();
      this.plusDeco = { original: this.orig.createDecorationsCollection(), modified: this.mod.createDecorationsCollection() };
      this.diff.onDidUpdateDiff(() => this.onDiff());
      for (const [ed, side] of [[this.orig, 'original'], [this.mod, 'modified']]) {
        ed.onDidFocusEditorWidget(() => { this.side = side; lastActive = this; });
        ed.onDidChangeCursorPosition(() => this.onCaret(side));
        ed.onContextMenu(e => this.onMenu(e, side, ed));
        ed.onMouseDown(e => this.onGutter(e, side));
        ed.onMouseMove(e => this.onHover(e, side));
        ed.onMouseLeave(() => this.setPlus(null));
        // A new model drops the editor's view zones: their threads go with them, and come back with
        // the diff
        ed.onDidChangeModel(() => this.dropZones(ed));
        ed.onDidLayoutChange(() => { for (const z of this.zones.values()) if (z.ed === ed) this.placeZone(z); });
        // The tab's actions and the editor's (Back and Forward, Copy link, Send to Claude Code…),
        // whose keys the review chord takes first where they share them; Monaco keeps them
        // registered until they are disposed, with the tab.
        const added = [...this.actions().map(a => ed.addAction(a)), ...(CB.actions && CB.actions.attach ? [CB.actions.attach(ed)] : [])];
        this.subs.push(() => { for (const d of added) d.dispose(); });
      }
      this.orig.onDidLayoutChange(() => this.layoutHeads());
      this.subs.push(
        CB.on('changes', () => this.onChanges()),
        CB.on('switch-wait', () => { if (this.el && this.el.files) this.renderBar(); }),
        CB.on('file-conflict', d => { if (d && d.path === this.path) this.present(); }),
        CB.on('file-dirty', d => { if (d && d.path === this.path) { this.remap(); this.renderMarks(); this.renderHeads(); this.renderBanners(); } }),
        CB.on('file-disposed', d => { if (d && d.path === this.path && this.file) this.onDisposed(); }),
        CB.on('reviews', d => { if (d && (d.off || d.workspace === this.ws())) this.renderComments(); }),
        // the Changes view picked another diff of rounds, or the working changes: the sides follow
        // (a tick later, and only when the rounds shown differ: a file opened right after a pick
        // loads them itself)
        CB.on('round-view', d => {
          if (!d || d.workspace !== this.ws()) return;
          clearTimeout(this.timers.round);
          this.timers.round = setTimeout(() => { if (this.path && !this.disposed && this.shownRound !== JSON.stringify(this.round())) this.setPath(this.path, { land: 'first' }); }, 0);
        }),
        CB.on('round-files', d => { if (d && d.workspace === this.ws()) this.renderBar(); }),
        CB.on('reword', d => { if (d && d.workspace === this.ws()) this.renderZones(); }),
      );
    }

    hideOptions() { return { enabled: this.collapse, contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 }; }

    // actions are the tab's commands in both sides' F1 palettes (and in Monaco's own menu when
    // there is no Workbench menu). The keys come from the review chord, before Monaco sees them.
    actions() {
      const a = (id, label, run, group, order) => ({ id: 'cb.review.' + id, label: 'Review: ' + label, run: () => run(), ...(group ? { contextMenuGroupId: group, contextMenuOrder: order } : {}) });
      return [
        a('mode', `Edit here / back to reviewing (${kbd('edit')} / ${kbd('review')})`, () => this.toggleMode(), '1_review', 0),
        a('toggle', `Toggle reviewed (${kbd('toggle')})`, () => this.toggle(), '1_review', 1),
        a('toggleFile', `Toggle file reviewed (${kbd('toggleFile')})`, () => this.toggleFile(), '1_review', 2),
        a('revert', `Revert change (${kbd('revert')})`, () => this.revert(), '1_review', 3),
        a('undoRevert', `Undo revert (${kbd('undo')})`, () => this.undoRevert()),
        a('comment', `Comment… (${kbd('comment')})`, () => this.commentHere(), '1_review', 4),
        a('ask', 'Ask the agent about this change', () => this.askAgent(), '1_review', 5),
        a('send', 'Send this change to Claude Code', () => this.sendClaude(), '1_review', 6),
        a('next', `Next difference (${kbd('next')})`, () => this.step(1), '2_nav', 1),
        a('prev', `Previous difference (${kbd('prev')})`, () => this.step(-1), '2_nav', 2),
        a('jump', `Jump to source (${kbd('jump')})`, () => this.jumpToSource(), '2_nav', 3),
        a('nextFile', 'Next file', () => this.stepFile(1)),
        a('prevFile', 'Previous file', () => this.stepFile(-1)),
        a('layout', 'Toggle side-by-side / unified viewer', () => this.setLayout(this.layoutMode === 'side' ? 'unified' : 'side')),
        a('collapse', 'Toggle collapse unchanged fragments', () => this.setCollapse(!this.collapse)),
      ];
    }

    // ---- the file shown

    // setPath shows another file: the base version and the file are loaded, then the diff lands on
    // its first difference (land: 'first', 'last', 'pending' (the first unreviewed one) or {line}).
    async setPath(path, { land = 'first', fromHost = true } = {}) {
      if (this.disposed) return;
      const gen = ++this.gen, prev = this.path;
      // the tab keeps the focus while the next file loads, so its keys keep working
      if (this.hasFocus()) this.root.focus();
      if (prev !== path) {
        if (this.compose && String(this.compose.text || '').trim()) this.unsaved.set(prev, this.compose);
        this.compose = this.unsaved.get(path) || null;
        this.unsaved.delete(path);
        this.editing = null;
        this.outdatedKey = '';
        this.outdatedOpen = false;
      }
      this.plus = null;
      // The same file again (another diff of rounds picked): the diff keeps its models, and the file
      // stays held, until the new sides are in; disposing them while Monaco still diffs them fails it
      const same = prev === path, hold = same ? this.release : null;
      if (same) this.release = null;
      this.dropFile({ keep: same });
      this.path = path;
      this.shownRound = JSON.stringify(this.round());
      this.base = null; this.baseError = ''; this.fileError = '';
      this.view = { kind: 'loading', left: null, right: null };
      this.lineChanges = []; this.spans = []; this.spanRuns = []; this.states = []; this.anchorMap = new Map(); this.cur = -1; this.edge = null;
      this.result = null; this.diffAt = null; this.land = land; this.seenChanges = (appState() || {}).changes;
      this.renderAll();
      if (prev !== path) {
        if (!fromHost && this.opts.onPath) { try { this.opts.onPath(path); } catch (err) { console.error(err); } }
        CB.emit('review', { path, prev, tab: this.api });
      }
      await this.ready.catch(() => {});
      if (gen !== this.gen || this.disposed) { if (hold) hold(); return; }
      const [base, file] = await Promise.all([this.loadBase(path), this.loadFile(path)]);
      if (gen !== this.gen || this.disposed) { if (file.release) file.release(); if (hold) hold(); return; }
      if (base.error) this.baseError = base.error; else this.base = base;
      // GET /api/file refuses a path that doesn't resolve (403) as well as a missing file (404):
      // the base answer says whether the working file exists
      if (file.error && !(base.working === false)) this.fileError = file.error;
      this.file = file.f || null;
      this.snap = file.snap || null;
      this.release = file.release || null;
      this.present();
      if (hold) hold();
    }

    async loadBase(path) {
      const rd = this.round();
      try { return rd ? await fetchRoundFile(this.ws(), rd.from, path) : await fetchBase(this.pid, path); } catch (err) { return { error: err.message || String(err) }; }
    }

    // loadFile loads the right side: the working file, or a round's snapshot of it ({snap}).
    async loadFile(path) {
      const rd = this.round();
      if (rd && rd.to) {
        try { return { snap: await fetchRoundFile(this.ws(), rd.to, path) }; } catch (err) { return { error: err.message || String(err) }; }
      }
      try {
        const f = await CB.files.get(path, { pid: this.pid });
        return { f, release: f.retain() };
      } catch (err) {
        return err.status === 404 ? { missing: true } : { error: err.message || String(err) };
      }
    }

    // dropFile lets go of the shown file: the diff shows nothing, the models of the old path go.
    // With keep (the same file again), the diff keeps showing its models, which the new sides reuse.
    dropFile({ keep = false } = {}) {
      if (this.diff && !keep) this.diff.setModel(null);
      if (this.release) this.release();
      this.release = null;
      this.file = null;
      this.snap = null;
      if (keep) return;
      for (const k of ['base', 'empty', 'snap']) if (this.models[k]) { this.models[k].dispose(); this.models[k] = null; }
      this.models.path = null;
    }

    // curInfo describes the working file for reviewutil.viewOf.
    curInfo() {
      const f = this.file;
      if (this.fileError) return { error: this.fileError };
      if (this.snap) return this.snap.reason ? { error: this.snap.reason } : { exists: !!this.snap.exists, binary: !!this.snap.binary, large: !!this.snap.large };
      if (!f || f.model.isDisposed()) return { exists: false };
      const gone = !!(f.conflict && f.conflict.kind === 'deleted');
      return { exists: !gone, binary: f.binary, large: f.binary && /^File too large/.test(f.model.getValue()) };
    }

    // present decides what the tab shows (reviewutil.viewOf) and puts the models in the diff.
    present() {
      if (this.disposed) return;
      const base = this.baseError ? { error: this.baseError } : this.base;
      this.view = this.fatal ? { kind: 'error', which: 'editor', left: null, right: null } : this.diff ? R.viewOf(base, this.curInfo()) : { kind: 'loading', left: null, right: null };
      const v = this.view, hadFocus = this.hasFocus();
      // a file the tab cannot edit (deleted on disk, read-only, the next one) is reviewed again
      const why = this.mode === 'edit' && v.kind !== 'loading' ? this.whyNoEdit() : '';
      if (why) { this.mode = 'review'; this.applyMode(); notify(`Back to reviewing: ${why}`, 4000); }
      if (this.diff) {
        const original = v.left === 'base' ? this.baseModel() : v.left === 'empty' ? this.emptyModel() : null;
        const modified = v.right === 'file' ? (this.snap ? this.snapModel() : this.file.model) : v.right === 'empty' ? this.emptyModel() : null;
        const shown = this.diff.getModel();
        if (original && modified && original !== modified) {
          if (!shown || shown.original !== original || shown.modified !== modified) {
            this.result = null; this.diffAt = null; this.lineChanges = []; this.spans = [];
            this.diff.setModel({ original, modified });
          }
        } else if (shown) this.diff.setModel(null);
        this.applySplit();
      }
      this.remap();
      this.renderAll();
      this.renderComments();
      // the editor's input goes with its model: the keys stay the tab's
      if (hadFocus) this.focus();
    }

    hasFocus() { return this.root.contains(document.activeElement); }

    // fresh tells whether the diff describes the models as they are (it is computed after edits).
    fresh() {
      const model = this.diff && this.diff.getModel();
      return !!(model && this.diffAt && model.modified.getVersionId() === this.diffAt.mod && model.original.getVersionId() === this.diffAt.orig);
    }

    // baseModel is the left side's model: the base content under a URI of this tab (CB.files owns
    // file: URIs and would take over a model at the file's path).
    baseModel() {
      const content = (this.base && this.base.content) || '';
      if (this.models.base && this.models.path === this.path) {
        if (this.models.base.getValue() !== content) this.models.base.setValue(content);
        return this.models.base;
      }
      if (this.models.base) this.models.base.dispose();
      this.models.path = this.path;
      this.models.base = this.monaco.editor.createModel(content, CB.editor.languageFor(this.path), this.monaco.Uri.from({ scheme: 'cb-base', path: this.path, query: 'tab' + this.id }));
      return this.models.base;
    }

    // snapModel is the right side's model while it shows a round's snapshot of the file.
    snapModel() {
      const content = (this.snap && this.snap.content) || '';
      if (this.models.snap && !this.models.snap.isDisposed() && this.models.snapPath === this.path) {
        if (this.models.snap.getValue() !== content) this.models.snap.setValue(content);
        return this.models.snap;
      }
      if (this.models.snap) this.models.snap.dispose();
      this.models.snapPath = this.path;
      this.models.snap = this.monaco.editor.createModel(content, CB.editor.languageFor(this.path), this.monaco.Uri.from({ scheme: 'cb-round', path: this.path, query: 'tab' + this.id }));
      return this.models.snap;
    }

    // round is the diff of review rounds the Changes view picked in the tab's workspace ({from, to};
    // CB.roundView), else null: the tab shows the working changes against the base.
    round() { return CB.roundView && this.ws() ? CB.roundView.get(this.ws()) : null; }

    // changeList is the files the tab steps through: those of the diff of rounds, else the changes.
    changeList() {
      const rd = this.round(), s = appState();
      return R.changeSet(rd ? CB.roundView.changes(this.ws()) : s && s.changes);
    }

    // emptyModel stands for the side a new or deleted file lacks.
    emptyModel() {
      if (!this.models.empty || this.models.empty.isDisposed()) {
        this.models.empty = this.monaco.editor.createModel('', CB.editor.languageFor(this.path || ''), this.monaco.Uri.from({ scheme: 'cb-empty', path: this.path || '/', query: 'tab' + this.id }));
      }
      return this.models.empty;
    }

    // onDiff takes a new diff result: the spans, their review marks, the counter and the banners.
    onDiff() {
      const model = this.diff.getModel(), res = model && this.diff.getDiffComputationResult();
      if (!res) return;
      this.result = res;
      this.diffAt = { orig: model.original.getVersionId(), mod: model.modified.getVersionId() };
      this.lineChanges = this.diff.getLineChanges() || [];
      this.spans = this.lineChanges.map(R.spanOf);
      if (this.cur >= this.spans.length) this.cur = -1;
      this.remap();
      this.renderMarks();
      this.renderBar();
      this.renderBanners();
      // the threads take their room before the caret lands, which they would push down
      this.renderZones();
      this.renderOutdated();
      this.landNow();
      if (this.reveal && this.reveal.path === this.path) this.revealComment(this.reveal.id);
    }

    // remap puts app.js's review marks on the spans: the file's runs, placed on the base side, go
    // to the spans they overlap there.
    remap() {
      const s = appState(), file = s && s.chgByPath && this.path ? s.chgByPath.get(this.path) : null;
      const changes = file && Array.isArray(file.changes) ? file.changes : [];
      this.runs = R.runSpans(changes);
      this.keys = changes.map(c => file.rel + '\n' + c.id);
      this.fileKey = file && !changes.length ? file.rel + '\n' : null;
      const f = this.file, mapped = !this.round() && MAPPED.has(this.view.kind) && !!this.view.left;
      this.spanRuns = mapped ? R.mapRuns(this.spans, this.runs, { pair: !!f && !f.dirty() }) : this.spans.map(() => []);
      this.states = R.spanStates(this.spanRuns, this.keys, s && s.reviewed);
      this.anchorMap = R.anchors(this.spans);
    }

    landNow() {
      if (!this.land || !this.diffAt) return;
      const land = this.land;
      this.land = null;
      if (land && typeof land === 'object' && land.line != null) {
        const line = Math.min(Math.max(0, land.line), this.mod.getModel().getLineCount() - 1);
        this.mod.setPosition({ lineNumber: line + 1, column: (land.col || 0) + 1 });
        this.mod.revealLineInCenter(line + 1, this.monaco.editor.ScrollType.Immediate);
        return;
      }
      if (!this.spans.length) return;
      let i = land === 'pending' ? R.firstSpan(this.spans, 1, k => !!this.states[k] && this.states[k] !== 'all') : R.firstSpan(this.spans, land === 'last' ? -1 : 1, this.navOk());
      if (i < 0) i = land === 'last' ? this.spans.length - 1 : 0;
      this.goTo(i);
    }

    onChanges() {
      const s = appState();
      if (s && s.changes !== this.seenChanges) {
        this.seenChanges = s.changes;
        clearTimeout(this.timers.refresh);
        this.timers.refresh = setTimeout(() => this.refresh(), 200);
      }
      this.remap();
      this.renderMarks();
      this.renderBar();
      this.renderBanners();
    }

    // refresh asks for the base version again after the changes did (a commit, another base): the
    // left side follows. A file missing or failing before is looked for again.
    async refresh() {
      const gen = this.gen, path = this.path;
      if (!path || this.disposed) return;
      const again = !this.file && (this.fileError || this.view.kind === 'gone' || this.view.kind === 'deleted');
      const [base, file] = await Promise.all([this.loadBase(path), again ? this.loadFile(path) : Promise.resolve(null)]);
      if (gen !== this.gen || this.disposed) { if (file && file.release) file.release(); return; }
      let changed = false;
      if (file && file.f) { this.file = file.f; this.release = file.release; this.fileError = ''; changed = true; }
      else if (file && (file.missing || base.working === false) && this.fileError) { this.fileError = ''; changed = true; }
      if (base.error) {
        if (!this.base) { this.baseError = base.error; changed = true; }
      } else {
        const keys = ['exists', 'binary', 'large', 'commit', 'label', 'reason', 'content'];
        if (this.baseError || !this.base || keys.some(k => (this.base[k] ?? null) !== (base[k] ?? null))) changed = true;
        this.base = base;
        this.baseError = '';
      }
      if (changed) this.present();
    }

    // onDisposed: CB.files dropped the model (a project switch); the tab lets go of it and loads the
    // file again while its project is still the one shown.
    onDisposed() {
      const line = this.caret().line;
      if (this.diff) this.diff.setModel(null);
      this.release = null;
      this.file = null;
      if (curPid() === this.pid && this.path) this.setPath(this.path, { land: { line } });
      else this.present();
    }

    // ---- the mode: reviewing, or editing the current version in the tab

    // setMode reviews (both sides read-only, the single-letter review keys) or edits the current
    // version in the tab: its side types into the file's model, which the file's editors share, so
    // ⌘S saves it as there and its tabs show it unsaved; the review keys take Alt
    // (reviewutil.reviewKey). Editing is refused, saying why, without a current version that can be
    // saved; leaving it keeps the unsaved edits. at puts the caret (a double-click's place); else it
    // stays, or comes over from the base side to the same place. Editing wants the diff in view
    // (cb:review-diff).
    setMode(mode, { at = null } = {}) {
      if (mode !== 'edit' && mode !== 'review') return false;
      const why = mode === 'edit' ? this.whyNoEdit() : '';
      if (why) { notify(why, 3000); this.renderBar(); return false; }
      const was = this.mode;
      this.mode = mode;
      if (mode !== was) this.applyMode();
      if (mode !== 'edit') return true;
      CB.emit('review-diff', { tab: this.api });
      this.focusEdit(at);
      if (!editHinted) {
        editHinted = true;
        notify(`Editing: keys type into the file. Esc goes back to reviewing`, 3500);
      }
      return true;
    }

    toggleMode() { return this.setMode(this.mode === 'edit' ? 'review' : 'edit'); }

    // whyNoEdit says why the current version cannot be edited here, '' when it can.
    whyNoEdit() {
      if (this.snap) return 'A review round\'s snapshot is read-only: pick Working changes in the Changes view to edit';
      const f = this.file;
      return R.editRefusal(this.view, f && !f.model.isDisposed() ? { writable: f.writable, reason: f.readOnlyReason } : null, fileName(this.path) || undefined);
    }

    // applyMode makes the current side type while editing, read-only while reviewing, and shows the
    // mode.
    applyMode() {
      const edit = this.mode === 'edit';
      this.root.classList.toggle('cb-rv-editing', edit);
      if (this.diff) this.diff.updateOptions({ readOnly: !edit, readOnlyMessage: { value: this.readOnlyText() } });
      this.renderBar();
      this.renderBanners();
    }

    // readOnlyText is what typing where the tab takes no text says.
    readOnlyText() {
      return this.mode === 'edit' ? 'The base version is read-only' : `Read-only while reviewing: press ${kbd('edit')} to edit the current version here, or Jump to source (${kbd('jump')})`;
    }

    // focusEdit gives the text being edited the keyboard: the caret at at, else where it is, or at
    // the same place when it was on the base side.
    focusEdit(at) {
      if (!this.diff || !this.mod.getModel()) return;
      const c = this.caret(), pos = at || (c.side === 'original' ? { lineNumber: R.mapLine(this.spans, c.line, 'original') + 1, column: 1 } : null);
      this.side = 'modified';
      if (pos) {
        this.mod.setPosition(pos);
        this.mod.revealPositionInCenterIfOutsideViewport(pos, this.monaco.editor.ScrollType.Immediate);
      }
      this.mod.focus();
    }

    // typing tells whether keys at el type: in the text being edited.
    typing(el) {
      const node = this.mode === 'edit' && this.mod ? this.mod.getDomNode() : null;
      return !!node && node.contains(el) && this.mod.hasTextFocus();
    }

    // onModeKey switches the mode on the E, Enter and Esc nothing else took (reviewutil.modeKey):
    // they bubble up here past Monaco, whose widgets keep the ones they use, a comment's box keeps
    // its keys and the menu reads them first (ctxmenu.js). The key that switched types nothing while
    // it repeats.
    onModeKey(e) {
      if (!e.repeat) this.held = '';
      else if (e.code === this.held) { e.preventDefault(); return; }
      const typing = this.typing(e.target), scope = CB.editor && CB.editor.keyScope ? CB.editor.keyScope(e.target) : '';
      const field = scope === 'edit' ? !typing : !scope && !!(e.target.closest && e.target.closest('button, a[href], input, textarea, select, [contenteditable="true"]'));
      const menu = !!(CB.menu && typeof CB.menu.isOpen === 'function' && CB.menu.isOpen());
      const to = R.modeKey(e, { mode: this.mode, typing, taken: e.defaultPrevented || field || menu || !!document.querySelector('.modal') });
      if (!to) return;
      e.preventDefault();
      this.held = e.code;
      this.setMode(to);
    }

    // onDouble: a double-click in the text of the current version while reviewing edits it, the
    // caret where the click was (Monaco selected the word there).
    onDouble(e) {
      if (this.mode === 'edit' || e.button !== 0 || (e.target.closest && e.target.closest('.cb-rv-thread'))) return;
      const T = this.monaco.editor.MouseTargetType, t = this.mod.getTargetAtClientPoint(e.clientX, e.clientY);
      if (t && t.position && (t.type === T.CONTENT_TEXT || t.type === T.CONTENT_EMPTY)) this.setMode('edit', { at: t.position });
    }

    // ---- caret and navigation

    // sideBySide is the layout shown: Side-by-side as picked, unless the tab is too narrow for two
    // readable sides and their comment cards (NARROW_DIFF), where it shows unified and says so.
    sideBySide() { return this.layoutMode === 'side' && !this.narrow; }
    // renderSide is how Monaco draws it: a new or deleted file always as two sides, its empty side
    // as narrow as it goes and with no line numbers, since unified would show the empty side's one
    // line as a phantom row "1" above the file (Z7-12); the tab still reads and acts as the layout
    // picked (sideBySide).
    renderSide() { return this.sideBySide() || !!(this.view && this.emptySide()); }
    fitLayout() {
      const w = this.root ? this.root.clientWidth : 0, narrow = w > 0 && w < NARROW_DIFF;
      this.fitBar(w);
      if (narrow === !!this.narrow) return;
      this.narrow = narrow;
      this.root.dataset.layout = this.sideBySide() ? 'side' : 'unified';
      this.root.classList.toggle('cb-rv-narrow', narrow);
      if (!this.diff) return;
      // the split goes with the layout in one update: Monaco lays a side-by-side that comes back out
      // evenly otherwise, and a new file's empty side would take half the tab again
      this.diff.updateOptions({ renderSideBySide: this.renderSide(), splitViewDefaultRatio: this.splitRatio() });
      if (!this.sideBySide()) this.side = 'modified';
      this.fitBar(w);
      this.renderAll();
      this.renderZones();
    }
    // fitBar fits the toolbar to its tab, so nothing in it is cut off (w127j): snug (its narrow form:
    // icons, the short count, the filter in the ⋯) while the diff is narrow or wherever the wide form
    // does not fit, which it remembers needing (wideNeeds) so the two forms do not take turns; tight
    // (Undo Revert, the file arrows, the viewer, Collapse and the count in the ⋯ too) under
    // TIGHT_DIFF or wherever the snug form does not fit either; tiny (the differences' arrows, Jump
    // to source and Ask in the ⋯ too: the mode and the ⋯ alone) where tight does not fit (a 412px
    // window's editor beside the sidebar).
    fitBar(w) {
      if (!this.root || !this.el) return;
      const r = this.root, bar = this.el.bar, over = () => bar.scrollWidth > bar.clientWidth;
      let snug = !!this.narrow;
      if (!snug && w > 0) {
        if (this.snug && w < (this.wideNeeds || 0)) snug = true;
        else {
          r.classList.remove('cb-rv-snug', 'cb-rv-tight');
          if (over()) { this.wideNeeds = bar.scrollWidth; snug = true; }
        }
      }
      r.classList.toggle('cb-rv-snug', snug);
      r.classList.remove('cb-rv-tight', 'cb-rv-tiny');
      const tight = w > 0 && (w < TIGHT_DIFF || (snug && over()));
      r.classList.toggle('cb-rv-tight', tight);
      r.classList.toggle('cb-rv-tiny', tight && over());
      if (snug === !!this.snug) return;
      this.snug = snug;
      this.fitting = true;
      try { this.renderBar(); } finally { this.fitting = false; }
    }
    // barMore is the narrow toolbar's ⋯ (Z7-27): what it has no room for, of the file counter and its
    // arrows, the viewer, Collapse, Undo Revert, the filter and the count, each as the bar's own button
    // does it (snug, the filter alone; tight, all of them; tiny, the differences' arrows, Jump to
    // source and Ask first).
    barMore(anchor) {
      if (!CB.menu) return;
      const b = a => this.el.btn(a), away = el => !!el && !el.getClientRects().length;
      const row = (label, run, { on = null, off = false, title = '' } = {}) => ({ html: `<span class="mcheck">${on ? '✓' : ''}</span><span>${escHtml(label)}</span>`, action: run || (() => {}), disabled: off || !run, title });
      const files = this.el.files.textContent.trim(), count = this.el.count.textContent.trim(), seg = a => this.el.bar.querySelector(`.cb-rv-seg [data-a="${a}"]`);
      const undo = b('undoRevert'), as = (label, a) => ({ ...row(label, () => b(a).click(), { off: b(a).disabled, title: b(a).disabled ? b(a).title : '' }), desc: b(a).disabled ? b(a).title : '' });
      const items = [...(away(b('prev')) ? [as('Previous difference', 'prev'), as('Next difference', 'next'), as('Jump to source', 'jump'), as('Ask the agent about this change', 'ask'), 'sep'] : []),
        ...(files && away(this.el.files) ? [row(files, null, { title: this.el.files.title })] : []),
        ...(away(b('prevFile')) ? [row('Previous file', () => b('prevFile').click(), { off: b('prevFile').disabled }), row('Next file', () => b('nextFile').click(), { off: b('nextFile').disabled }), 'sep'] : []),
        ...(away(seg('side')) ? [row('Side-by-side', () => seg('side').click(), { on: seg('side').classList.contains('on'), off: seg('side').disabled }), row('Unified', () => seg('unified').click(), { on: seg('unified').classList.contains('on'), off: seg('unified').disabled })] : []),
        ...(away(b('collapse')) ? [row('Collapse unchanged fragments', () => b('collapse').click(), { on: !!this.collapse })] : []),
        ...(away(undo) ? [as('Undo revert', 'undoRevert')] : []),
        row('Unreviewed only', () => this.el.filter.click(), { on: this.el.filter.getAttribute('aria-pressed') === 'true' }),
        ...(count && away(this.el.count) ? ['sep', row(count, null)] : [])];
      CB.menu.openAt(anchor, items);
    }

    editor() { return !this.diff ? null : this.sideBySide() && this.side === 'original' ? this.orig : this.mod; }

    // caret is the focused side and its 0-based caret line.
    caret() {
      const ed = this.editor(), pos = ed && ed.getPosition();
      return { side: ed === this.orig ? 'original' : 'modified', line: pos ? pos.lineNumber - 1 : 0, col: pos ? pos.column - 1 : 0 };
    }

    // current is the span the caret is in, -1 if none.
    current() {
      const c = this.caret();
      return R.spanAt(this.spans, c.side, c.line);
    }

    onCaret(side) {
      if (side !== (this.editor() === this.orig ? 'original' : 'modified')) return;
      const i = this.current();
      if (i >= 0 && i !== this.cur) { this.cur = i; this.renderMarks(); }
    }

    // navOk is which spans F7 visits: all, or with the unreviewed filter (U) the ones not reviewed.
    navOk() {
      const s = appState();
      return s && s.chgFilter === 'pending' ? i => this.states[i] !== 'all' : () => true;
    }

    // goTo puts the caret on a difference, a third from the top.
    goTo(i) {
      const s = this.spans[i];
      if (!s || !this.diff) return;
      this.cur = i;
      this.edge = null;
      const ml = R.anchorLine(s, 'modified'), ol = R.anchorLine(s, 'original');
      const ed = this.editor(), was = ed && ed.getPosition();
      this.orig.setPosition({ lineNumber: ol + 1, column: 1 });
      this.mod.setPosition({ lineNumber: ml + 1, column: 1 });
      if (CB.editor && CB.editor.revealThird) CB.editor.revealThird(this.mod, ml);
      else this.mod.revealLineNearTop(ml + 1, this.monaco.editor.ScrollType.Immediate);
      this.renderMarks();
      // a file just loaded has its caret at 1:1 already, so landing on a change there moves nothing
      // and Monaco says nothing: the host's steppers and tick would still read the file before it
      const now = ed && ed.getPosition();
      if (was && now && was.lineNumber === now.lineNumber && was.column === now.column) CB.emit('caret', { path: this.path, kind: 'review', group: this.opts.group, line: now.lineNumber - 1, col: now.column - 1 });
    }

    // step goes to the next (dir 1) or previous difference. At the last one it says so, and the
    // same key again (within a few seconds) goes on to the next file, as in IntelliJ.
    step(dir) {
      if (!this.diff) return;
      const c = this.caret();
      const i = this.view.left && this.view.right ? R.stepSpan(this.spans, c.side, c.line, dir, this.navOk()) : -1;
      if (i >= 0) { this.goTo(i); return; }
      const next = this.nextFile(dir);
      const where = this.spans.length ? (dir > 0 ? 'Last difference' : 'First difference') : 'No differences';
      if (!next) { notify(`${where}${this.spans.length ? '' : ' here'}, and no ${dir > 0 ? 'next' : 'previous'} file`, 1800); return; }
      const e = this.edge;
      if (e && e.dir === dir && e.path === this.path && Date.now() - e.at < EDGE_MS) { this.open(next.path, dir > 0 ? 'first' : 'last'); return; }
      this.edge = { dir, path: this.path, at: Date.now() };
      notify(`${where}. Press ${kbd(dir > 0 ? 'next' : 'prev')} again to go to ${fileName(next.path)}`, EDGE_MS);
    }

    // nextFile is the file F7 goes on to: the next one in the change set, or with the unreviewed
    // filter the next one with unreviewed changes.
    nextFile(dir) {
      const s = appState(), set = this.changeList();
      const ok = s && s.chgFilter === 'pending' ? e => { const st = fileReview(s.chgStops || [], e.path, this.reviewedSet()); return !!st && st !== 'all'; } : () => true;
      return R.stepFile(set, this.path, dir, ok);
    }

    // stepFile shows the next (dir 1) or previous file of the change set (the toolbar's arrows).
    stepFile(dir) {
      const next = R.stepFile(this.changeList(), this.path, dir);
      if (next) this.open(next.path, 'first');
    }

    // open moves the tab to another file of the change set (its own navigation).
    open(path, land) { return this.setPath(path, { land, fromHost: false }); }

    // ---- review marks

    reviewedSet() { const s = appState(); return (s && s.reviewed) || new Set(); }

    // toggle (X) checks off the change at the caret and goes on to the next unreviewed one, or clears
    // the mark if it was checked. A changed file without line runs is marked as a whole.
    toggle({ advance = true } = {}) {
      if (this.fileKey && !this.runs.length) {
        const on = !this.reviewedSet().has(this.fileKey);
        if (!setReviewedKeys([this.fileKey], on)) return;
        if (on && advance) this.nextUnreviewed(this.spans.length);
        else if (!on) notify('File marked as not reviewed', 1200);
        return;
      }
      const i = this.current();
      if (i < 0) { notify(this.spans.length ? 'No change at the caret' : 'No changes to review here'); return; }
      this.toggleSpans([i], { advance });
    }

    toggleSpans(idx, { advance = false } = {}) {
      const keys = [...new Set(idx.flatMap(i => (this.spanRuns[i] || []).map(j => this.keys[j])))];
      if (!keys.length) { notify(this.whyNoMark()); return; }
      const on = !keys.every(k => this.reviewedSet().has(k));
      if (!setReviewedKeys(keys, on)) return;
      if (on && advance) this.nextUnreviewed(Math.max(...idx));
      else if (!on && advance) notify('Change marked as not reviewed', 1200);
    }

    whyNoMark() {
      if (this.round()) return 'Review marks are for the working changes: pick Working changes in the Changes view';
      const s = appState();
      if (!s || !s.chgByPath || !s.chgByPath.has(this.path)) return `${fileName(this.path)} is not in the changes against ${(s && s.changes && s.changes.base) || 'the base'}`;
      if (this.file && this.file.dirty()) return 'This change is not saved yet: save the file to review it';
      return 'This change is not in the Changes view yet';
    }

    // nextUnreviewed goes to the next unreviewed change after span from: in this file, else in the
    // next file of the change set that has some, else back at the first one here.
    nextUnreviewed(from) {
      const pending = i => !!this.states[i] && this.states[i] !== 'all';
      for (let i = from + 1; i < this.spans.length; i++) if (pending(i)) { this.goTo(i); return; }
      const s = appState(), next = R.pendingFile(R.changeSet(s && s.changes), this.path, (s && s.chgStops) || [], this.reviewedSet());
      if (next) { this.open(next.path, 'pending'); return; }
      const first = R.firstSpan(this.spans, 1, pending);
      if (first >= 0) { this.goTo(first); notify('Wrapped to the first unreviewed change', 1500); return; }
      notify('No more changes');
    }

    // toggleFile (Shift+X) checks off every change of the file and goes on to the next file with
    // unreviewed changes, or clears the marks if all are checked.
    toggleFile({ advance = true } = {}) {
      const s = appState(), stops = ((s && s.chgStops) || []).filter(st => st.path === this.path);
      if (!stops.length) { notify('No changes in this file'); return; }
      const state = fileReview(s.chgStops, this.path, this.reviewedSet());
      if (!setReviewedKeys(stops.map(st => st.key), state !== 'all')) return;
      if (state === 'all') { notify('File marked as not reviewed', 1200); return; }
      if (!advance) return;
      const next = R.pendingFile(R.changeSet(s.changes), this.path, s.chgStops, this.reviewedSet());
      if (next) this.open(next.path, 'pending');
      else notify('No more changes');
    }

    // oldCode (D) shows the old code of the change at the caret: side by side, the caret moves to
    // the other side at the same place (again: back); unified, the old code is inline already.
    oldCode() {
      if (!this.diff || !this.view.left || !this.view.right) return;
      if (!this.sideBySide()) { notify('The old code is inline, above each change (Side-by-side shows it on the left)', 2500); return; }
      const c = this.caret(), to = c.side === 'original' ? 'modified' : 'original', ed = to === 'original' ? this.orig : this.mod;
      const i = this.current();
      const line = i >= 0 ? R.anchorLine(this.spans[i], to) : R.mapLine(this.spans, c.line, c.side);
      ed.setPosition({ lineNumber: line + 1, column: 1 });
      ed.revealLineInCenterIfOutsideViewport(line + 1, this.monaco.editor.ScrollType.Immediate);
      ed.focus();
    }

    // ---- jump, revert, undo

    jumpToSource() {
      if (!this.diff) return;
      if (this.view.right !== 'file') { notify(`${fileName(this.path)} is not in the working tree`); return; }
      const c = this.caret();
      const line = c.side === 'original' ? R.mapLine(this.spans, c.line, 'original') : c.line, col = c.side === 'original' ? 0 : c.col;
      const run = this.opts.onJumpToSource ? () => this.opts.onJumpToSource(this.path, { line, col }) : () => jumpDefault(this.path, line, col);
      Promise.resolve().then(run).catch(err => notify(err.message || String(err)));
    }

    // revertable tells why a change can't be reverted here, '' when it can.
    whyNoRevert() {
      if (this.round()) return 'Reverting puts the base back: pick Working changes in the Changes view';
      const f = this.file;
      if (!REVERTABLE.has(this.view.kind) || !f) return this.view.kind === 'deleted' ? 'The file is not in the working tree' : this.view.kind === 'nobase' ? 'There is no base version to put back' : 'Nothing to revert here';
      if (!f.writable) return f.readOnlyReason ? `Read-only: ${f.readOnlyReason}` : `${fileName(this.path)} is read-only`;
      if (f.conflict && !f.conflict.kept) return `${fileName(this.path)} changed on disk: resolve that first`;
      return '';
    }

    // revert (» or ⟲, Ctrl+Cmd+Right, the menu) writes the base version of a change into the file
    // and saves it. If the disk changed meanwhile (409) nothing is written: the change is taken out
    // of the editor again and the file shows the disk version. Over unsaved edits it asks nothing:
    // they are saved with it, and an Undo (this tab's) puts back both the file on disk as it was saved
    // before and the edits, unsaved again.
    async revert(i) {
      if (!this.diff) return;
      if (this.busy) { notify('Saving…', 1000); return; }
      const why = this.whyNoRevert();
      if (why) { notify(why); return; }
      if (!this.fresh()) { notify('The diff is being updated: try again'); return; }
      const s = this.spans[i == null ? this.current() : i];
      if (!s) { notify('No change at the caret'); return; }
      const f = this.file, model = this.diff.getModel();
      let unsaved = null;
      if (f.dirty()) {
        if (this.readingDisk) return;
        this.readingDisk = true;
        let disk;
        try { disk = await fetchDisk(this.pid, f.path); } catch (err) { failed(`Cannot read ${fileName(f.path)} on disk, so nothing was reverted: ${err.message || err}`); return; } finally { this.readingDisk = false; }
        if (!this.diff || this.busy || this.file !== f || this.diff.getModel() !== model || !this.spans.includes(s)) { notify('The diff changed meanwhile: try again'); return; }
        unsaved = { disk, text: f.model.getValue() };
      }
      const before = f.model.getLinesContent();
      const next = R.revertedLines(before, model.original.getLinesContent(), s);
      this.busy = true;
      try {
        const res = await this.applyAndSave(f, next);
        if (!res.ok || res.noop) return;
        // what ⌘Z puts back, valid while the model is still the one the revert saved; a revert over
        // unsaved edits is taken back by its Undo alone, which leaves them unsaved
        if (!unsaved) {
          const stack = this.undo.get(f.path) || [];
          stack.push({ before: before.join('\n'), model: f.model, alt: res.alt });
          this.undo.set(f.path, stack.slice(-MAX_UNDO));
        }
        this.renderBar();
        if (unsaved) this.unsavedUndo(f, unsaved, res.alt);
        else notify(this.mode === 'edit' ? 'Reverted the change (Undo Revert, in the toolbar, puts it back)' : `Reverted the change (${kbd('undo')} undoes it)`, 2500);
      } finally {
        this.busy = false;
      }
    }

    // unsavedUndo offers, for 5 s, to take back a revert saved over unsaved edits: the file on disk
    // as it was saved before (unsaved.disk), then the edits (unsaved.text) in the editor, unsaved
    // again; nothing once the file changed since the revert saved it (alt).
    unsavedUndo(f, unsaved, alt) {
      const name = fileName(f.path);
      CB.notify.undo({ text: `Reverted the change and saved ${name} with its unsaved changes`, undone: `${name} is as it was, the changes unsaved`,
        undo: async () => {
          if (f._disposed || f.model.isDisposed() || f.model.getAlternativeVersionId() !== alt) { notify(`${name} changed since the revert: undo it in the editor instead`, 4000); return; }
          this.busy = true;
          try {
            const res = await this.applyAndSave(f, EU.splitLines(unsaved.disk));
            if (!res.ok) return;
            const back = EU.reloadEdits(f.model.getLinesContent(), EU.splitLines(unsaved.text), f.model.getEOL());
            if (back.length) { f.model.pushStackElement(); f.model.pushEditOperations([], back, () => null); f.model.pushStackElement(); }
            this.renderBar();
          } finally {
            this.busy = false;
          }
        } });
    }

    // undoRevert (Cmd+Z) puts the last revert of this file back, unless the file changed since.
    async undoRevert() {
      if (!this.diff) return;
      if (this.busy) { notify('Saving…', 1000); return; }
      const f = this.file, stack = f ? this.undo.get(f.path) : null, rec = stack && stack[stack.length - 1];
      if (!rec) { notify('No revert to undo here'); return; }
      if (rec !== this.lastRevert()) {
        this.undo.delete(f.path);
        this.renderBar();
        notify(`${fileName(f.path)} changed since the revert: undo it in the editor instead`, 4000);
        return;
      }
      const why = this.whyNoRevert();
      if (why) { notify(why); return; }
      this.busy = true;
      try {
        const res = await this.applyAndSave(f, EU.splitLines(rec.before));
        if (!res.ok) return;
        stack.pop();
        this.renderBar();
        notify('Undid the revert', 1500);
      } finally {
        this.busy = false;
      }
    }

    // lastRevert is the revert Undo Revert puts back: this file's last, while the file is as that
    // revert saved it.
    lastRevert() {
      const f = this.file, stack = f ? this.undo.get(f.path) : null, rec = stack && stack[stack.length - 1];
      return rec && !f.model.isDisposed() && f.model === rec.model && f.model.getAlternativeVersionId() === rec.alt ? rec : null;
    }

    // saveFile and discardFile are the unsaved-changes banner's Save and Discard: the file saved as ⌘S
    // saves it in its editor, or its unsaved edits dropped at once for the file on disk, in its editor
    // tabs too, which share its model, with an Undo that puts them back, unsaved, while the file is as
    // the discard left it.
    async saveFile() {
      const f = this.file;
      if (!f || !f.dirty()) return;
      try { await f.save(); } catch (err) { notify(err.message || String(err)); }
    }

    async discardFile() {
      const f = this.file;
      if (!f || !f.dirty()) return;
      const kept = f.model.getValue();
      try { await f.discard(); } catch (err) { notify(err.message || String(err)); return; }
      const left = f.model.isDisposed() ? null : f.model.getValue();
      CB.notify.undo({ text: `Discarded the unsaved changes to ${fileName(f.path)}`, undone: 'The changes are back, unsaved',
        undo: () => {
          if (f._disposed || f.model.isDisposed() || f.model.getValue() !== left) { notify(`${fileName(f.path)} changed since: its discarded changes cannot come back`, 4000); return; }
          f.model.pushEditOperations([], [{ range: f.model.getFullModelRange(), text: kept }], () => null);
        } });
    }

    // applyAndSave makes the file's lines next (one undo step) and saves it unformatted, so that only
    // those lines change on disk. A failed save takes the edit out again; on a conflict (409) a file
    // that had no unsaved edits shows the disk version.
    async applyAndSave(f, next) {
      const m = f.model, before = m.getLinesContent(), preAlt = m.getAlternativeVersionId(), wasDirty = f.dirty();
      const edits = EU.reloadEdits(before, next, m.getEOL());
      if (!edits.length) return { ok: true, noop: true };
      m.pushStackElement();
      m.pushEditOperations([], edits, () => null);
      m.pushStackElement();
      let ok = false;
      try { ok = await f.save({ format: false }); } catch (err) { notify(err.message || String(err)); }
      if (ok) return { ok: true, alt: m.getAlternativeVersionId() };
      if (m.isDisposed()) return { ok: false };
      for (let k = 0; k < 4 && m.getAlternativeVersionId() !== preAlt && m.canUndo(); k++) await m.undo();
      if (m.getAlternativeVersionId() !== preAlt) {
        const back = EU.reloadEdits(m.getLinesContent(), before, m.getEOL());
        if (back.length) { m.pushStackElement(); m.pushEditOperations([], back, () => null); m.pushStackElement(); }
      }
      const name = fileName(f.path);
      if (f.conflict && f.conflict.kind === 'modified' && !wasDirty && !f.dirty()) {
        await f.resolveConflict('disk').catch(() => {});
        notify(`${name} changed on disk, so nothing was saved: it shows the disk version now`, 5000);
      } else if (f.conflict) notify(`${name} changed on disk, so nothing was saved`, 5000);
      else notify('Nothing was saved', 3000);
      return { ok: false };
    }

    // ---- review comments

    // ws is the directory of the tab's workspace (its project), which its comments belong to.
    ws() { return rootOf(this.pid); }

    // commentable tells whether the tab takes comments: a diff on screen, on a server with the review
    // routes; whyNoComment says why not.
    commentable() { return !RV.off && !!this.diff && !!(this.view.left && this.view.right) && !!this.ws(); }

    whyNoComment() {
      if (RV.off) return 'Review comments need a server that edits files (a loopback listen, or allow_remote_terminals)';
      if (!this.ws()) return `${fileName(this.path)} is not in a workspace`;
      return 'There is no diff to comment on here';
    }

    reviewState() { return RV.states.get(this.ws()) || null; }

    // emptySide is the diff's side a new or deleted file lacks ('original' or 'modified'), whose one
    // empty line takes no comments; null for a diff of two versions.
    emptySide() { return this.view.left === 'empty' ? 'original' : this.view.right === 'empty' ? 'modified' : null; }

    renderComments() {
      if (this.disposed) return;
      this.renderZones();
      this.renderOutdated();
      if (this.reveal && this.reveal.path === this.path && this.diffAt) this.revealComment(this.reveal.id);
    }

    // zoneSpecs are the threads to show, by editor and the line they go under, and the comment being
    // written in the thread of its lines.
    zoneSpecs() {
      if (!this.commentable() || !this.diffAt) return [];
      const st = this.reviewState(), uni = !this.sideBySide(), specs = new Map();
      const add = (side, end, comments) => {
        const z = R.zoneAfter({ side, end }, this.spans, uni), ed = z.editor === 'original' ? this.orig : this.mod;
        const after = Math.min(Math.max(0, z.after), ed.getModel() ? ed.getModel().getLineCount() : 0);
        const key = z.editor + ':' + after;
        if (!specs.has(key)) specs.set(key, { key, ed, after, comments: [], compose: null });
        specs.get(key).comments.push(...comments);
        return specs.get(key);
      };
      const rd = this.round(), dm = this.diff.getModel();
      const threads = rd && dm ? roundsutil.roundThreads(st ? st.comments : [], this.rel(), rd, dm.original.getLinesContent(), dm.modified.getLinesContent())
        : { threads: R.fileComments(st ? st.comments : [], this.rel()).threads, unplaced: 0 };
      this.unplaced = threads.unplaced;
      for (const t of threads.threads) if (R.diffSide(t.side) !== this.emptySide()) add(t.side, t.end, t.comments);
      if (this.compose) add(this.compose.side, this.compose.end, []).compose = this.compose;
      return [...specs.values()];
    }

    // renderZones shows the threads: a view zone keeps the room of each under its line (the diff
    // editor pads the other side to match), an overlay widget over it holds the comments, so that they
    // stay put while the code scrolls sideways and the editor's mouse and keys leave them alone.
    renderZones() {
      if (!this.diff) return;
      const keep = new Set();
      for (const sp of this.zoneSpecs()) {
        keep.add(sp.key);
        const z = this.zones.get(sp.key) || this.addZone(sp);
        this.fillZone(z, sp);
        this.layoutZone(z);
      }
      for (const [key, z] of this.zones) if (!keep.has(key)) this.removeZone(z);
    }

    addZone(sp) {
      const ed = sp.ed, box = document.createElement('div'), spacer = document.createElement('div'), wid = 'cb.review.thread.' + (++zoneSeq);
      box.className = 'cb-rv-thread';
      box.style.top = '-100000px';
      const z = { key: sp.key, ed, after: sp.after, box, spacer, id: null, els: new Map(), widget: { getId: () => wid, getDomNode: () => box, getPosition: () => null } };
      // Monaco's keybindings and wheel stop at the box: keys type, a wheel scrolls the code
      box.addEventListener('keydown', e => e.stopPropagation());
      box.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey && !(e.target.closest && e.target.closest('textarea'))) ed.delegateScrollFromMouseWheelEvent(e); }, { passive: false });
      box.addEventListener('click', e => this.onThreadClick(e));
      ed.addOverlayWidget(z.widget);
      z.zone = { afterLineNumber: sp.after, heightInPx: 1, domNode: spacer, onDomNodeTop: top => { box.style.top = top + 'px'; } };
      ed.changeViewZones(acc => { z.id = acc.addZone(z.zone); });
      z.ro = new ResizeObserver(() => this.layoutZone(z));
      z.ro.observe(box);
      this.zones.set(sp.key, z);
      this.placeZone(z);
      return z;
    }

    // fillZone puts a thread's comments and composer in its box, keeping the elements that did not
    // change, so that a box being typed in keeps its text, caret and focus.
    fillZone(z, sp) {
      const want = sp.comments.map(c => (this.editing && this.editing.id === c.id
        ? ['e' + this.editing.seq, () => this.composer(this.editing)]
        : [`c:${c.id}:${c.status}:${c.updated || ''}:${c.start}-${c.end}:${c.round || 0}:${R.stageSig(stagedOf(this.ws(), c.id))}`, () => cardEl(c, this.ws())]));
      if (sp.compose) want.push(['n' + sp.compose.seq, () => this.composer(sp.compose)]);
      const keys = new Set(want.map(([key]) => key));
      // what goes first, so that what stays is not moved (moving a box would take its focus)
      for (const [key, el] of z.els) if (!keys.has(key)) el.remove();
      const els = new Map();
      want.forEach(([key, make], i) => {
        const el = z.els.get(key) || make();
        els.set(key, el);
        if (z.box.children[i] !== el) z.box.insertBefore(el, z.box.children[i] || null);
      });
      z.els = els;
      fitCards(z.box);
    }

    // placeZone lines a thread's box up with the code of its editor.
    placeZone(z) {
      // beside the code where there is room; in a narrow editor the card takes the gutter's width too
      // (its view zone is empty there), so its words and buttons are not squeezed into a strip
      const L = z.ed.getLayoutInfo(), room = L.width - L.contentLeft - L.verticalScrollbarWidth - 16;
      const left = room < CARD_ROOM ? CARD_INSET : L.contentLeft;
      z.box.style.left = left + 'px';
      z.box.style.width = Math.max(160, L.width - left - L.verticalScrollbarWidth - 16) + 'px';
      fitCards(z.box);
    }

    // layoutZone gives a thread's view zone the height of its box.
    layoutZone(z) {
      if (this.zones.get(z.key) !== z) return;
      const h = z.box.offsetHeight;
      if (!h || h + THREAD_GAP === z.zone.heightInPx) return;
      z.zone.heightInPx = h + THREAD_GAP;
      z.ed.changeViewZones(acc => acc.layoutZone(z.id));
    }

    removeZone(z) {
      this.zones.delete(z.key);
      z.ro.disconnect();
      z.ed.changeViewZones(acc => acc.removeZone(z.id));
      z.ed.removeOverlayWidget(z.widget);
    }

    // dropZones forgets the threads of an editor whose model went: its view zones went with it.
    dropZones(ed) {
      for (const z of [...this.zones.values()]) {
        if (z.ed !== ed) continue;
        this.zones.delete(z.key);
        z.ro.disconnect();
        ed.removeOverlayWidget(z.widget);
      }
      this.setPlus(null);
    }

    // composer is the box of a comment being written or edited here (composerEl).
    composer(state) {
      return composerEl(state, { save: () => this.saveComposer(state), cancel: () => this.closeComposer(state) });
    }

    async saveComposer(state) {
      if (!(await saveComposed(this.ws(), state))) return;
      const had = !!(state.el && state.el.contains(document.activeElement));
      if (this.compose === state) this.compose = null;
      if (this.editing === state) this.editing = null;
      this.renderZones();
      if (had) this.focus();
    }

    closeComposer(state) {
      discardable(state, () => {
        const had = !!(state.el && state.el.contains(document.activeElement));
        if (this.compose === state) this.compose = null;
        if (this.editing === state) this.editing = null;
        this.renderZones();
        if (had) this.focus();
      }, s => this.reopenComposer(s));
    }

    // reopenComposer opens a box closed with text typed in it again, as it was (discardable's Undo),
    // unless the tab went or another box of its kind holds text of its own.
    reopenComposer(state) {
      const slot = state.id ? 'editing' : 'compose', now = this[slot];
      if (this.disposed) { notify('The review tab it was in is closed: the comment cannot come back', 4000); return; }
      if (now && now !== state && String(now.text || '').trim() && String(now.text || '').trim() !== String(now.orig || '').trim()) {
        notify('Save or cancel the comment being written first, then undo', 4000);
        return;
      }
      this[slot] = state;
      this.renderZones();
      this.showComposer(state);
    }

    // openComposer starts a comment on lines start..end (1-based) of a side ('old' or 'new') under
    // them, its anchor their text now; a comment already being written elsewhere is kept until it
    // is saved or cancelled.
    openComposer(side, start, end) {
      if (!this.commentable()) { notify(this.whyNoComment()); return; }
      if (this.round()) { notify('New comments go on the working changes: pick Working changes in the Changes view to comment', 4000); return; }
      if (R.diffSide(side) === this.emptySide()) { notify(`The ${this.view.kind === 'deleted' ? 'file is deleted' : 'base has no such file'}: comment on the other side`); return; }
      const dm = this.diff.getModel(), model = side === 'old' ? dm.original : dm.modified, max = model.getLineCount();
      start = Math.min(Math.max(1, start), max);
      end = Math.min(Math.max(start, end), max);
      const prev = this.compose, same = prev && prev.side === side && prev.start === start && prev.end === end;
      if (prev && !same && String(prev.text || '').trim()) {
        notify('Save or cancel the comment being written first', 2500);
        this.showComposer(prev);
        return;
      }
      if (!same) {
        const lines = model.getLinesContent();
        const i = this.spans.findIndex(s => { const l = R.spanLines(s, side); return !!l && l[0] <= end && l[1] >= start; });
        this.compose = { seq: ++composeSeq, file: this.rel(), side, start, end, anchor: lines.slice(start - 1, end).join('\n'), hunk: i >= 0 ? R.spanHeader(this.spans[i]) : '', text: '' };
      }
      this.renderZones();
      this.showComposer(this.compose);
    }

    // showComposer brings a composer into view and gives it the keyboard.
    showComposer(state) {
      const z = [...this.zones.values()].find(x => state.el && x.box.contains(state.el));
      if (z) z.ed.revealLineInCenterIfOutsideViewport(Math.max(1, z.after), this.monaco.editor.ScrollType.Immediate);
      focusSoon(state.el && state.el.querySelector('textarea'));
      // the line may show while its zone, under it, does not: scroll by what of the box is still outside
      // the editor, so the whole composer is in view. Measured in the editor's own coordinates (the
      // zone starts under its line; the box sits inside the zone), as Monaco places a new zone's node
      // only on its next render; once more after the zone took the box's height.
      const settle = () => {
        if (!z || !state.el || !state.el.isConnected || !state.el.offsetHeight) return;
        const ed = z.ed, lh = ed.getOption(this.monaco.editor.EditorOption.lineHeight);
        const zoneTop = z.after >= 1 ? ed.getTopForLineNumber(z.after) + lh : 0, top = zoneTop + (state.el.getBoundingClientRect().top - z.box.getBoundingClientRect().top);
        const by = EU.revealDelta({ top, bottom: top + state.el.offsetHeight }, { top: ed.getScrollTop(), bottom: ed.getScrollTop() + ed.getLayoutInfo().height });
        if (by) ed.setScrollTop(ed.getScrollTop() + by);
        ed.render(); // the zone's box is placed on a render: not left where it was while off the viewport
      };
      requestAnimationFrame(settle);
      setTimeout(settle, 160);
    }

    // editComment edits a comment of the tab in place, once the edit of another one may close; with
    // words Reword… proposed ({text, label}), the box holds them, its original a click away, and
    // Cancel throws them away without asking while they are as proposed.
    editComment(c, proposed = null) {
      const prev = this.editing;
      const go = () => {
        if (this.editing !== prev) return;
        const text = proposed ? proposed.text : c.body || '';
        this.editing = { seq: ++composeSeq, id: c.id, draft: !c.round, side: R.commentSide(c.side), start: c.start, end: c.end, text, orig: text,
          ...(proposed ? { reworded: proposed.label, original: c.body || '' } : {}) };
        this.renderZones();
        this.showComposer(this.editing);
      };
      if (prev && prev.id !== c.id) discardable(prev, go, s => this.reopenComposer(s)); else go();
    }

    onThreadClick(e) {
      const b = e.target.closest('button[data-c]'), card = b && b.closest('.cb-cm[data-id]');
      const st = this.reviewState(), c = card && st ? st.comments.find(x => x.id === card.dataset.id) : null;
      if (c) commentAction(this.ws(), c, b.dataset.c, (x, proposed) => this.editComment(x, proposed), b);
    }

    // commentLine comments on a changed line under the gutter's '+', or on the lines selected around
    // it on that side.
    commentLine(side, line) {
      const ed = side === 'original' ? this.orig : this.mod, sel = ed.getSelection();
      let [a, b] = [line + 1, line + 1];
      if (sel && !sel.isEmpty()) {
        const [s0, s1] = R.selectionLines(sel);
        if (s0 <= a && a <= s1) [a, b] = [s0, s1];
      }
      this.openComposer(R.commentSide(side), a, b);
    }

    // commentHere (C, the menu) comments on the lines selected, else on the caret's line of the change it
    // is in (the whole change for a caret on the side that lacks it).
    commentHere(ed = this.editor()) {
      if (!this.commentable()) { notify(this.whyNoComment()); return; }
      if (this.round()) { notify('New comments go on the working changes: pick Working changes in the Changes view to comment', 4000); return; }
      const side = ed === this.orig ? 'original' : 'modified', sel = ed.getSelection(), lacking = side === this.emptySide();
      if (sel && !sel.isEmpty() && !lacking) { const [a, b] = R.selectionLines(sel); this.openComposer(R.commentSide(side), a, b); return; }
      const i = this.current(), pos = ed.getPosition();
      const whole = i >= 0 ? R.changeTarget(this.spans[i], lacking ? (side === 'original' ? 'modified' : 'original') : side) : null;
      const t = EU.caretTarget(whole, R.commentSide(side), lacking || !pos ? 0 : pos.lineNumber);
      if (!t) { notify('Put the caret in a change, or select lines, to comment on them'); return; }
      this.openComposer(t.side, t.start, t.end);
    }

    // onHover shows the '+' of the changed line under the mouse.
    onHover(e, side) {
      const t = e.target, T = this.monaco.editor.MouseTargetType;
      if (!t || !t.position || t.type === T.OVERLAY_WIDGET || t.type === T.CONTENT_VIEW_ZONE || t.type === T.GUTTER_VIEW_ZONE || !this.commentable() || this.round() || side === this.emptySide()) { this.setPlus(null); return; }
      const line = t.position.lineNumber - 1;
      const changed = this.spans.some(s => { const [a, b] = side === 'original' ? [s.o0, s.o1] : [s.m0, s.m1]; return line >= a && line < b; });
      this.setPlus(changed ? { side, line } : null);
    }

    setPlus(p) {
      const was = this.plus;
      if (p === was || (p && was && p.side === was.side && p.line === was.line)) return;
      this.plus = p;
      if (!this.plusDeco) return;
      for (const side of ['original', 'modified']) {
        this.plusDeco[side].set(p && p.side === side ? [{
          range: new this.monaco.Range(p.line + 1, 1, p.line + 1, 1),
          options: { description: 'cb-rv-plus', linesDecorationsClassName: 'cb-rv-plus', linesDecorationsTooltip: 'Comment on this line (or the lines selected around it)' },
        }] : []);
      }
    }

    // changeInfo is change i (default: the one at the caret, else the one gone to last) as the agent
    // and Claude Code take it: its lines and unified diff.
    changeInfo(i = this.current() >= 0 ? this.current() : this.cur) {
      const s = this.spans[i], dm = this.diff && this.diff.getModel();
      if (!s || !dm || !this.view.left || !this.view.right) return null;
      const left = this.view.left === 'empty', right = this.view.right === 'empty';
      const span = left ? { ...s, o0: 0, o1: 0 } : right ? { ...s, m0: 0, m1: 0 } : s;
      const diff = R.unifiedDiff(left ? [] : dm.original.getLinesContent(), right ? [] : dm.modified.getLinesContent(), this.spans.map((x, k) => (k === i ? span : x)), i);
      return { diff, target: R.changeTarget(span, 'new'), ref: R.changeRef(span) };
    }

    askAgent(i) {
      const c = this.changeInfo(i);
      if (!c) { notify(this.spans.length ? 'Put the caret in a change to ask about it' : 'No changes to ask about here'); return; }
      askAgent({ workspace: this.ws(), file: this.rel(), from: c.target.start, to: c.target.end, side: c.target.side, diff: c.diff });
    }

    sendClaude(i) {
      const c = this.changeInfo(i);
      if (!c) { notify(this.spans.length ? 'Put the caret in a change to send it' : 'No changes to send here'); return; }
      if (!CB.claude || typeof CB.claude.sendChange !== 'function') { notify('Claude Code is not available'); return; }
      Promise.resolve(CB.claude.sendChange({ path: this.path, workspace: this.ws(), from: c.ref.from, to: c.ref.to, diff: c.diff })).catch(err => notify(err.message || String(err)));
    }

    // revealComment brings a comment of the file into view and flashes it; one the diff or the
    // store does not have yet waits for them. One shown in the diff wants the diff in view
    // (cb:review-diff).
    revealComment(id) {
      const st = this.reviewState(), c = st && st.comments.find(x => x.id === id);
      if (c && c.status !== 'outdated') CB.emit('review-diff', { tab: this.api });
      if (!this.diffAt || !st) { this.reveal = { path: this.path, id }; return; }
      this.reveal = null;
      if (!c) return;
      // a diff of rounds places a comment where its lines are in that version: go to its thread
      if (this.round()) {
        const z = [...this.zones.values()].find(x => x.box.querySelector(`[data-id="${CSS.escape(id)}"]`));
        if (!z) { notify('This comment\'s lines are not in either version shown', 3000); return; }
        this.side = z.ed === this.orig ? 'original' : 'modified';
        z.ed.setPosition({ lineNumber: Math.max(1, z.after), column: 1 });
        z.ed.revealLineInCenter(Math.max(1, z.after), this.monaco.editor.ScrollType.Immediate);
        this.flash(z.box.querySelector(`[data-id="${CSS.escape(id)}"]`));
        return;
      }
      if (c.status === 'outdated') {
        this.outdatedOpen = true;
        this.showOutdated.add(id);
        this.renderOutdated();
        this.flash(this.el.outdated.querySelector(`[data-id="${CSS.escape(id)}"]`));
        return;
      }
      const z = R.zoneAfter(c, this.spans, !this.sideBySide()), ed = z.editor === 'original' ? this.orig : this.mod;
      const line = z.editor === 'original' || R.commentSide(c.side) === 'new' ? c.start : Math.max(1, z.after);
      this.side = z.editor;
      ed.setPosition({ lineNumber: Math.max(1, line), column: 1 });
      ed.revealLineInCenter(Math.max(1, z.after), this.monaco.editor.ScrollType.Immediate);
      const zone = this.zones.get(z.editor + ':' + z.after);
      this.flash(zone && zone.box.querySelector(`[data-id="${CSS.escape(id)}"]`));
    }

    flash(el) {
      if (!el) return;
      el.classList.remove('cb-cm-flash');
      void el.offsetWidth;
      el.classList.add('cb-cm-flash');
      setTimeout(() => el.classList.remove('cb-cm-flash'), CB.motion ? CB.motion.speed('page') * 7 : 1540); // review.css: the flash's seven page beats
    }

    // renderOutdated sums the file's outdated comments up in one line above the diff ("3 outdated
    // comments", folded: their lines changed since they were written and the server found them
    // nowhere near); a click on the line unfolds them, a row each: where it was, its first line as
    // Markdown, what the agent answered, and Resolve. A click on a row shows the lines it was about,
    // its whole text and the answer whole, with a jump to where those lines were.
    renderOutdated() {
      const st = this.reviewState(), list = !RV.off && this.path && !this.round() ? R.fileComments(st ? st.comments : [], this.rel()).outdated : [];
      const key = `${this.outdatedOpen ? 1 : 0}|${[...this.showOutdated].join()}|` + list.map(c => `${c.id}:${c.updated || ''}:${c.status}`).join(',');
      if (key === this.outdatedKey) return;
      this.outdatedKey = key;
      // MO-flows-4: in the file shown, the line comes in and goes by its height, and folding or
      // unfolding eases the box to its new height; opening a file draws it at once
      const el = this.el.outdated, M = window.CB && CB.motion, same = this.outdatedPath === this.path, was = !el.classList.contains('hidden');
      this.outdatedPath = this.path;
      if (!list.length) {
        if (was && same && M && el.offsetHeight) { const ghost = el.cloneNode(true); el.after(ghost); M.leave(ghost); }
        el.classList.add('hidden');
        el.textContent = '';
        this.outdatedOpen = false;
        return;
      }
      const n = list.length, unfolded = this.outdatedOpen, answered = list.filter(c => c.resolution && c.resolution.did).length;
      const draw = () => {
        el.classList.toggle('open', unfolded);
        el.innerHTML = `<button class="cb-rv-od-head" data-od="fold" aria-expanded="${unfolded}" title="${unfolded ? 'Fold' : `Show ${n === 1 ? 'it' : 'them'}`}: ${n === 1 ? 'its' : 'their'} lines changed since ${n === 1 ? 'it was' : 'they were'} written">`
          + `<span class="cb-rv-od-chev" aria-hidden="true"></span><span class="cb-rv-od-mark">!</span><span class="cb-rv-od-text"><b>${n} outdated comment${n === 1 ? '' : 's'}</b>`
          + `<span class="cb-rv-od-why">${answered ? ` · ${answered === n ? (n === 1 ? 'answered' : 'all answered') : `${answered} answered`}` : ` · ${n === 1 ? 'its' : 'their'} lines changed`}</span></span>`
          + `<span class="cb-rv-od-more">${unfolded ? 'Hide' : 'Show'}</span></button>`;
        if (!unfolded) return;
        for (const c of list) {
          const row = document.createElement('div'), open = this.showOutdated.has(c.id), did = String((c.resolution && c.resolution.did) || '').trim();
          row.className = 'cb-cm cb-cm-outdated cb-rv-od-row' + (open ? ' open' : '');
          row.dataset.id = c.id;
          row.title = open ? '' : 'Show the lines it was about, its whole text and the answer';
          const by = R.authorLabel(c);
          row.innerHTML = `<div class="cb-cm-head"><span class="cb-cm-where">was ${escHtml(R.lineLabel(c.start, c.end))}${R.commentSide(c.side) === 'old' ? ' · base' : ''}</span>` +
            (by ? `<span class="cb-cm-author">${escHtml(by)}</span>` : '') +
            `<span class="cb-rv-od-line"></span>` +
            (!c.round ? '<button class="cb-cm-act" data-c="discard">Discard</button>' : `<button class="cb-cm-act" data-c="discard" disabled title="${escHtml(sentWhy(c))}">Discard</button>`) + '<button class="cb-cm-act" data-c="resolve">Resolve</button></div>';
          // titled as its row in Comments is (commentsutil.tagOf, summaryOf): its tag a small chip, then what it says
          const title = typeof commentsutil !== 'undefined' ? { label: commentsutil.tagOf(c), text: commentsutil.summaryOf(c) } : { label: '', text: String(c.body || '').trim().split('\n')[0] };
          const line = row.querySelector('.cb-rv-od-line');
          if (title.label && title.text) line.append(Object.assign(document.createElement('span'), { className: 'cb-rv-od-label', textContent: title.label }));
          line.append(mdInline(title.text || title.label));
          if (did && !open) {
            const ans = document.createElement('div');
            ans.className = 'cb-rv-od-ans';
            ans.append(Object.assign(document.createElement('b'), { textContent: c.resolution.declined ? 'Agent skipped: ' : 'Agent: ' }), mdInline(did.split('\n')[0]));
            row.appendChild(ans);
          }
          if (open) {
            const anchor = String(c.anchor || '').split('\n').slice(0, 6).join('\n');
            if (anchor.trim()) { const pre = document.createElement('pre'); pre.className = 'cb-rv-od-anchor'; pre.textContent = anchor; row.appendChild(pre); }
            const body = document.createElement('div');
            body.className = 'cb-cm-body';
            body.appendChild(mdFragment(c.body));
            row.appendChild(body);
            if (did) {
              const ans = document.createElement('div');
              ans.className = 'cb-cm-body cb-rv-od-ans';
              ans.append(Object.assign(document.createElement('b'), { textContent: c.resolution.declined ? 'Agent skipped' : 'Agent' }), mdFragment(did));
              row.appendChild(ans);
            }
            const go = document.createElement('div');
            go.className = 'cb-rv-od-acts';
            go.innerHTML = `<button class="cb-cm-act" data-od="goto" title="Puts the caret where those lines were: the code there is what replaced them">Go to ${escHtml(R.lineLabel(c.start, c.end))} now</button>`;
            row.appendChild(go);
          }
          el.appendChild(row);
        }
      };
      el.classList.remove('hidden');
      if (!M || !same) draw();
      else if (!was) { draw(); M.enter(el); }
      else M.resize(el, draw);
    }

    onOutdatedClick(e) {
      if (e.target.closest('[data-od="fold"]')) { this.outdatedOpen = !this.outdatedOpen; this.renderOutdated(); return; }
      const row = e.target.closest('.cb-rv-od-row'), st = this.reviewState(), c = row && st ? st.comments.find(x => x.id === row.dataset.id) : null;
      if (!c) return;
      if (e.target.closest('[data-od="goto"]')) { this.gotoWas(c); return; }
      const b = e.target.closest('button[data-c]');
      if (b) { commentAction(this.ws(), c, b.dataset.c, () => {}); return; }
      if (e.target.closest('.cb-cm-body, .cb-rv-od-anchor') && window.getSelection().toString()) return; // text being selected
      if (this.showOutdated.has(c.id)) this.showOutdated.delete(c.id); else this.showOutdated.add(c.id);
      this.renderOutdated();
    }

    // gotoWas puts the caret where an outdated comment's lines were, on its side, clamped to the file.
    gotoWas(c) {
      const old = R.commentSide(c.side) === 'old' && this.sideBySide(), ed = old ? this.orig : this.mod, max = ed.getModel() ? ed.getModel().getLineCount() : 1;
      const line = Math.min(Math.max(1, c.start || 1), max);
      this.side = old ? 'original' : 'modified';
      ed.setPosition({ lineNumber: line, column: 1 });
      ed.revealLineInCenter(line, this.monaco.editor.ScrollType.Smooth);
      ed.focus();
    }

    // ---- view options

    setLayout(mode) {
      if (mode !== 'side' && mode !== 'unified') return;
      this.layoutMode = mode;
      pref.set('reviewLayout', mode);
      this.root.dataset.layout = this.sideBySide() ? 'side' : 'unified';
      if (mode === 'side' && this.narrow) notify('Side-by-side shows again once the diff is wider; unified meanwhile', 3500);
      if (this.diff) {
        const hadFocus = this.root.contains(document.activeElement);
        this.diff.updateOptions({ renderSideBySide: this.renderSide(), splitViewDefaultRatio: this.splitRatio() });
        if (!this.sideBySide()) this.side = 'modified';
        if (hadFocus) this.focus();
      }
      this.renderAll();
      this.renderZones(); // a base side thread moves between the editors
    }

    setCollapse(on) {
      this.collapse = !!on;
      pref.set('reviewCollapse', this.collapse);
      if (this.diff) this.diff.updateOptions({ hideUnchangedRegions: this.hideOptions() });
      this.renderBar();
    }

    setFont(size) {
      size = Math.min(CODE_SIZE_MAX, Math.max(CODE_SIZE_MIN, Math.round(size)));
      if (!this.diff || size === this.mod.getOption(this.monaco.editor.EditorOption.fontSize)) return;
      this.diff.updateOptions({ fontSize: size, lineHeight: lineHeightFor(size) });
      pref.set('codeSize', size);
      notify(`Editor font ${size}px (${kbd('zoomReset')} resets)`, 1200);
    }

    // ---- mouse and menu

    // onGutter: a click on the '+' of a changed line comments on it, one on a checkbox toggles its
    // change's mark, one on » or ⟲ reverts the change. The '+' and the checkbox share the strip after
    // the line numbers: where the click lands in it tells them apart.
    onGutter(e, side) {
      const T = this.monaco.editor.MouseTargetType, t = e.target, el = t.element;
      if (!t.position || e.event.browserEvent.button !== 0 || !el || !el.closest) return;
      const line = t.position.lineNumber - 1, ed = side === 'original' ? this.orig : this.mod;
      const x = t.type === T.GUTTER_LINE_DECORATIONS && t.detail && t.detail.offsetX != null ? t.detail.offsetX - ed.getLayoutInfo().decorationsLeft : -1;
      if (x >= PLUS_X && this.plus && this.plus.side === side && this.plus.line === line) { this.commentLine(side, line); return; }
      if (side !== 'modified') return;
      const idx = this.anchorMap.get(line);
      if (!idx) return;
      if (t.type === T.GUTTER_LINE_DECORATIONS && x < PLUS_X && el.closest('.cb-rv-box, .cb-rv-plus')) this.toggleSpans(idx);
      else if (t.type === T.GUTTER_GLYPH_MARGIN && el.closest('.cb-rv-rev')) this.revert(idx[0]);
    }

    onMenu(e, side, ed) {
      if (!this.ownMenu()) return;
      const be = e.event.browserEvent, sel = window.getSelection();
      if (be.target && be.target.closest && be.target.closest('.cb-rv-thread')) return; // a comment's box: the browser's menu
      if (sel && sel.rangeCount && this.root.contains(sel.anchorNode)) sel.removeAllRanges();
      ed.focus();
      const pos = (e.target && e.target.position) || ed.getPosition();
      const i = pos ? R.spanAt(this.spans, side, pos.lineNumber - 1) : this.current();
      CB.menu.open(be.clientX, be.clientY, this.menuItems(i, ed));
    }

    // keyMenu opens the menu at the caret (Shift+F10).
    keyMenu() {
      const ed = this.editor();
      if (!ed || !this.ownMenu()) return;
      const pos = ed.getPosition(), p = pos && ed.getScrolledVisiblePosition(pos), box = ed.getDomNode().getBoundingClientRect();
      CB.menu.open(box.left + (p ? p.left : 0), box.top + (p ? p.top + p.height : 0), this.menuItems(this.current(), ed));
    }

    // menuItems are the menu of a change (i, -1 for none) in editor ed; on the file's side the
    // editor's own menu follows (editoractions.js: Copy Special, Find Usages, Open In, Send to Claude
    // Code…).
    menuItems(i, ed) {
      const st = i >= 0 ? this.states[i] : null, s = appState();
      const fileState = s && s.chgStops ? fileReview(s.chgStops, this.path, this.reviewedSet()) : null;
      const sel = ed.getSelection(), stack = this.file ? this.undo.get(this.file.path) : null;
      const editorItems = CB.actions && CB.editor.fileOf(ed) ? CB.actions.menuItems(ed) : null;
      const agent = !!(CB.agent && typeof CB.agent.askAbout === 'function'), claude = !!(CB.claude && typeof CB.claude.sendChange === 'function');
      const edit = this.mode === 'edit', noEdit = edit ? '' : this.whyNoEdit(), k = action => kbd(action, this.mode);
      const own = [
        { label: edit ? 'Back to reviewing' : 'Edit here', kbd: k(edit ? 'review' : 'edit'), disabled: !!noEdit, title: noEdit, action: () => this.toggleMode() },
        '-',
        { label: st === 'all' ? 'Mark as not reviewed' : 'Mark as reviewed', kbd: k('toggle'), disabled: !st, action: () => this.toggleSpans([i]) },
        { label: fileState === 'all' ? 'Mark file as not reviewed' : 'Mark file as reviewed', kbd: k('toggleFile'), disabled: !fileState, action: () => this.toggleFile({ advance: false }) },
        { label: 'Revert change', kbd: k('revert'), disabled: i < 0 || !!this.whyNoRevert(), action: () => this.revert(i) },
        stack && stack.length ? { label: 'Undo revert', kbd: k('undo'), action: () => this.undoRevert() } : { label: 'Undo revert', kbd: k('undo'), disabled: true, desc: 'Nothing reverted to undo', title: 'Nothing reverted to undo' },
        '-',
        { label: 'Comment…', kbd: k('comment'), hidden: RV.off, disabled: !this.commentable() || (i < 0 && (!sel || sel.isEmpty())), title: this.commentable() ? '' : this.whyNoComment(), action: () => this.commentHere(ed) },
        // the one agent row, as a file's menu has (a3-50): the Agent tab, else the workspace's Claude Code
        // prompt, gets the change (Review: Send This Change to Claude Code stays in the F1 palette)
        { label: i < 0 ? 'Ask the agent…' : 'Ask the agent about this change', disabled: i < 0 || !(agent || claude),
          title: i < 0 ? 'Put the caret in a change to ask about it' : agent ? 'Ask about this change in the Agent tab' : claude ? "Paste this change's diff into the workspace's Claude Code prompt" : 'The Agent tab is not loaded',
          action: () => (agent ? this.askAgent(i) : this.sendClaude(i)) },
        { label: 'Send round…', hidden: RV.off || !CB.reviewMode, action: () => CB.reviewMode.submit(this.ws()) },
        { label: 'Reword reviewer drafts…', hidden: RV.off, ...(rewordCount(this.ws()) ? {} : { disabled: true, desc: 'No reviewer agent drafts to reword', title: 'No reviewer agent drafts to reword' }), action: () => rewordDialog(this.ws()) },
        '-',
        { label: 'Next difference', kbd: kbd('next'), action: () => this.step(1) },
        { label: 'Previous difference', kbd: kbd('prev'), action: () => this.step(-1) },
        { label: 'Jump to source', kbd: kbd('jump'), disabled: this.view.right !== 'file', action: () => this.jumpToSource() },
        '-',
        { label: 'Copy', kbd: MAC ? '⌘C' : 'Ctrl+C', hidden: !!editorItems, disabled: !sel || sel.isEmpty(), action: () => { ed.focus(); ed.trigger('menu', 'editor.action.clipboardCopyAction', null); } },
        '-',
        { label: this.layoutMode === 'side' ? 'Unified viewer' : 'Side-by-side viewer', action: () => this.setLayout(this.layoutMode === 'side' ? 'unified' : 'side') },
        { label: this.collapse ? 'Expand unchanged fragments' : 'Collapse unchanged fragments', action: () => this.setCollapse(!this.collapse) },
      ];
      return editorItems ? [...own, '-', ...editorItems] : own;
    }

    // key runs a review chord's action (reviewutil.reviewKey).
    key(action, e) {
      if (e && e.repeat && action !== 'next' && action !== 'prev') return;
      const run = {
        toggle: () => this.toggle(), toggleFile: () => this.toggleFile(), filter: toggleFilter, oldCode: () => this.oldCode(), comment: () => this.commentHere(),
        next: () => this.step(1), prev: () => this.step(-1), revert: () => this.revert(), jump: () => this.jumpToSource(),
        undo: () => this.undoRevert(), zoomReset: () => this.setFont(baseSize()), menu: () => this.keyMenu(),
      }[action];
      if (run) Promise.resolve().then(run).catch(err => console.error(err));
    }

    // ---- rendering

    rel() {
      const s = appState(), c = s && s.chgByPath && s.chgByPath.get(this.path);
      if (this.base && this.base.rel) return this.base.rel;
      if (c && c.rel) return c.rel;
      const d = s && s.changes && Array.isArray(s.changes.deleted) ? s.changes.deleted.find(x => x.path === this.path) : null;
      return d ? d.rel : fileName(this.path);
    }

    renderAll() {
      this.root.classList.toggle('cb-rv-nodiff', !(this.view.left && this.view.right) && this.view.kind !== 'loading');
      this.root.dataset.kind = this.view.kind;
      this.renderHeads();
      this.renderMarks();
      this.renderBar();
      this.renderBanners();
      this.layoutHeads();
    }

    renderHeads() {
      const h = R.baseHeader(this.base, this.rel()), f = this.file, rd = this.round();
      // one line says what a side is: a diff of rounds names its two sides (the tab names the file), and
      // a new or deleted file says so once, on the side that holds it (no banner repeats it)
      const b = this.base || {}, where = `${b.label || 'the base'}${b.short ? ` (${b.short})` : ''}`, kind = this.view.kind;
      const baseText = kind === 'new' ? '' : kind === 'deleted' ? `Deleted file · as in ${where}` : rd && b.commit ? b.label : h.text;
      this.el.base.innerHTML = baseText ? `${ICON.lock}<span class="cb-rv-h">${escHtml(baseText)}</span>` : '';
      this.el.base.title = h.title;
      const cur = this.snap ? `${this.snap.label || `Round ${rd ? rd.to : ''}`} (read-only)` : rd ? 'Now' : 'Current version';
      const what = kind === 'deleted' ? 'Not in the working tree' : kind === 'new' ? `${rd ? cur + ' · n' : 'N'}ew file · not in ${where}` : cur;
      this.el.cur.innerHTML = `<span class="cb-rv-h">${escHtml(what)}${f && f.dirty() && this.view.right === 'file' ? ' <em>(unsaved)</em>' : ''}</span>`;
      const msg = this.view.kind === 'loading' ? '' : this.view.kind === 'binary' ? 'No text to compare' : this.view.kind === 'gone' ? 'Nothing to compare' : this.view.kind === 'error' ? 'Nothing to show' : '';
      this.el.msg.textContent = msg;
    }

    layoutHeads() {
      if (!this.diff) return;
      this.el.base.style.width = this.sideBySide() ? this.orig.getLayoutInfo().width + 'px' : '';
    }

    renderBar() {
      const words = this.barWords();
      this.drawBar();
      // words that grew or shrank the bar fit it again: its tab's size, which fitLayout watches, did not change
      if (this.barWords() !== words && !this.fitting && this.root && this.root.clientWidth > 0) this.fitBar(this.root.clientWidth);
    }
    // barWords are the toolbar's words that size it: the file counter, the count and the mode
    barWords() { return [this.el.files.textContent, this.el.count.textContent, this.el.modeText.innerHTML].join('\n'); }
    drawBar() {
      const s = appState(), set = this.changeList(), at = set.findIndex(e => e.path === this.path), rd = this.round();
      // while a switch (or the boot) waits for the changes: no "No files" before they come (perf-r19)
      const w = !rd && s && !s.changes && CB.switchWait ? CB.switchWait() : null;
      this.el.files.textContent = R.fileText(at, set.length, { loading: w ? w.waited : null });
      this.el.files.title = at >= 0 ? set[at].rel : this.path ? `${this.rel()} is not among the changed files` : '';
      this.el.btn('prevFile').disabled = !R.stepFile(set, this.path, -1);
      this.el.btn('nextFile').disabled = !R.stepFile(set, this.path, 1);
      const shown = !!(this.view.left && this.view.right);
      const fileState = this.fileKey && !this.runs.length ? (this.reviewedSet().has(this.fileKey) ? 'all' : 'none') : null;
      const c = R.counts(this.states);
      // without a diff (a binary file) the counter says whether the file is reviewed
      const whole = this.view.kind === 'binary' && s && s.chgStops ? fileReview(s.chgStops, this.path, this.reviewedSet()) : null;
      // narrow, the counter is reviewed/differences and the sentence is its title
      const said = shown && this.diffAt ? R.countText(c, fileState) : '';
      // MO-flows-4: the count cross-fades in tabular figures as a difference is marked reviewed
      const setCount = t => { if (CB.motion) CB.motion.count(this.el.count, t); else this.el.count.textContent = t; };
      setCount(!shown ? (whole ? (whole === 'all' ? 'Reviewed' : 'Not reviewed') : '') : this.diffAt ? (this.snug ? R.countShort(c, fileState) : said) : '…');
      this.el.count.classList.toggle('all', !rd && ((c.reviewable > 0 && c.reviewed === c.reviewable) || (shown ? fileState : whole) === 'all'));
      this.el.count.title = said;
      if (said) this.el.count.setAttribute('aria-label', said); else this.el.count.removeAttribute('aria-label');
      if (rd) {
        // the diff's heads name its two sides (Round 2 | Now): the toolbar does not say it again
        setCount('');
        this.el.count.removeAttribute('aria-label');
        this.el.count.title = this.unplaced ? `${this.unplaced} comment${this.unplaced === 1 ? '' : 's'} of these rounds could not be placed: their lines are not in this version` : '';
      }
      const only = !!(s && s.chgFilter === 'pending');
      this.el.filter.setAttribute('aria-pressed', String(only));
      this.el.filter.title = only ? 'F7 steps through unreviewed changes only: press for every change (U)' : 'F7 steps through every change: press for the unreviewed ones only (U)';
      for (const [a, on] of [['side', this.sideBySide()], ['unified', !this.sideBySide()]]) { const b = this.el.btn(a); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
      this.el.btn('collapse').classList.toggle('on', this.collapse);
      this.el.btn('collapse').title = this.collapse ? 'Expand unchanged fragments' : 'Collapse unchanged fragments';
      this.el.btn('jump').disabled = this.view.right !== 'file';
      this.el.btn('ask').disabled = !(shown && this.spans.length);
      const edit = this.mode === 'edit', mode = this.el.btn('mode'), why = edit ? '' : this.whyNoEdit();
      mode.classList.toggle('on', edit);
      mode.setAttribute('aria-pressed', String(edit));
      this.el.modeText.innerHTML = edit ? 'Editing<span class="cb-rv-mode-more"> · Esc to leave</span>' : 'Reviewing';
      mode.title = edit ? `Editing the current version: ${MAC ? '⌘S' : 'Ctrl+S'} saves; back to reviewing (${kbd('review')})`
        : why ? `Reviewing (${why})` : `Reviewing: edit the current version here (${kbd('edit')}, Enter or a double-click on it)`;
      // Undo Revert keeps its place, off with why while there is nothing to put back (w127e)
      const undo = this.el.btn('undoRevert'), undoWhy = !this.lastRevert() ? 'Nothing reverted to undo' : !edit ? 'Undo Revert works while editing' : '';
      undo.disabled = !!undoWhy;
      undo.title = undoWhy || 'Undo Revert: put the last reverted change back and save';
    }

    // renderMarks draws the checkboxes and the revert arrows of the changes in the right side's
    // gutter, and colours the changed lines as IntelliJ does: changed blue, added green, deleted grey.
    // cb:review-marks tells the Markdown preview, which marks them too (differences).
    renderMarks() {
      if (!this.diff || !this.marks) return;
      const m = this.monaco, specs = [], paintM = [], paintO = [];
      const revert = !this.whyNoRevert(), uni = !this.sideBySide();
      const shown = !!(this.view.left && this.view.right && this.diffAt);
      if (shown) {
        for (const [line, idx] of this.anchorMap) {
          const states = idx.map(i => this.states[i]).filter(Boolean);
          const range = new m.Range(line + 1, 1, line + 1, 1);
          if (states.length) {
            const cls = states.every(x => x === 'all') ? 'cb-rv-on' : states.some(x => x !== 'none') ? 'cb-rv-some' : 'cb-rv-off';
            specs.push({ range, options: { description: 'cb-rv-box', linesDecorationsClassName: `cb-rv-box ${cls}${idx.includes(this.cur) ? ' cb-rv-cur' : ''}`, stickiness: 1 } });
          }
          if (revert) {
            specs.push({ range, options: { description: 'cb-rv-rev', glyphMarginClassName: 'cb-rv-rev' + (uni ? ' cb-rv-uni' : ''), stickiness: 1,
              glyphMarginHoverMessage: { value: `Revert: put back the base version of this change and save (${kbd('revert')})` } } });
          }
        }
        this.spans.forEach((sp, i) => {
          const kind = WHOLE[this.view.kind] || R.kindOf(sp);
          const cls = `cb-rv-l cb-rv-l-${kind}${this.states[i] === 'all' ? ' cb-rv-l-ok' : ''}`;
          const opts = { description: 'cb-rv-line', isWholeLine: true, className: cls, marginClassName: cls };
          if (sp.m1 > sp.m0 && kind !== 'del') paintM.push({ range: new m.Range(sp.m0 + 1, 1, sp.m1, 1), options: opts });
          if (sp.o1 > sp.o0 && kind !== 'add') paintO.push({ range: new m.Range(sp.o0 + 1, 1, sp.o1, 1), options: opts });
          // the words that changed inside changed lines (Monaco's own word colours would cover whole
          // added and deleted lines too)
          for (const c of (kind === 'mod' && this.lineChanges[i] && this.lineChanges[i].charChanges) || []) {
            const word = { description: 'cb-rv-word', className: 'cb-rv-w' };
            if (c.modifiedEndLineNumber) paintM.push({ range: new m.Range(c.modifiedStartLineNumber, c.modifiedStartColumn, c.modifiedEndLineNumber, c.modifiedEndColumn), options: word });
            if (c.originalEndLineNumber) paintO.push({ range: new m.Range(c.originalStartLineNumber, c.originalStartColumn, c.originalEndLineNumber, c.originalEndColumn), options: word });
          }
        });
      }
      this.marks.set(specs);
      this.paintMod.set(paintM);
      this.paintOrig.set(paintO);
      if (this.api) CB.emit('review-marks', { tab: this.api });
    }

    renderBanners() {
      const f = this.file, v = this.view, res = this.result, s = appState();
      const fileState = s && s.chgStops ? fileReview(s.chgStops, this.path, this.reviewedSet()) : null;
      const list = v.kind === 'loading' ? [] : R.banners(v, {
        rel: this.rel(), base: this.base, error: this.fatal || this.baseError || this.fileError, identical: !!(res && res.identical),
        eol: { base: this.models.base && !this.models.base.isDisposed() ? this.models.base.getEOL() : '', cur: f && !f.model.isDisposed() ? f.model.getEOL() : '' },
        // while editing, the unsaved edits are the tab's own: no banner comes and goes with each save
        quitEarly: !!(res && res.quitEarly), dirty: this.mode !== 'edit' && !!f && !f.model.isDisposed() && f.dirty(), hidden: this.hidden.get(this.path),
        canClose: !!this.opts.onClose, fileState, size: (this.base && this.base.size) || (f && f.size) || 0,
      });
      // a new or deleted file with its diff shown says so in the diff's head, once
      if (v.left && v.right) for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === 'new' || list[i].kind === 'deleted') list.splice(i, 1);
      const conflict = f && f.conflict && !f.conflict.kept ? f.conflict.kind + ':' + f.conflict.hash : '';
      const key = conflict + '|' + list.map(b => b.kind + b.text + b.actions.join()).join('|');
      if (key === this.bannerKey) return;
      this.bannerKey = key;
      const box = this.el.banners;
      box.textContent = '';
      if (conflict && CB.files && CB.files.conflictBanner) {
        const el = CB.files.conflictBanner(f, this.opts.onClose ? { onClose: () => this.opts.onClose() } : {});
        if (el) box.appendChild(el);
      }
      const LABEL = { hide: 'Hide', close: 'Close', retry: 'Try again', review: 'Mark as reviewed', unreview: 'Mark as not reviewed', save: 'Save', discard: 'Discard' };
      for (const b of list) {
        const el = document.createElement('div');
        el.className = `cb-banner cb-rv-ban cb-banner-${b.tone}`;
        el.dataset.kind = b.kind;
        el.innerHTML = `<span class="cb-banner-msg">${escHtml(b.text)}</span>` +
          (b.actions.length ? `<span class="cb-banner-actions">${b.actions.map(a => `<button data-b="${a}">${LABEL[a]}</button>`).join('')}</span>` : '');
        el.title = b.text;
        el.addEventListener('click', e => {
          const btn = e.target.closest('button[data-b]');
          if (!btn) return;
          const run = {
            hide: () => { const h = this.hidden.get(this.path) || new Set(); h.add(b.kind); this.hidden.set(this.path, h); this.renderBanners(); },
            close: () => this.opts.onClose && this.opts.onClose(),
            retry: () => this.setPath(this.path, { land: { line: this.caret().line } }),
            review: () => this.toggleFile({ advance: false }), unreview: () => this.toggleFile({ advance: false }),
            save: () => this.saveFile(), discard: () => this.discardFile(),
          }[btn.dataset.b];
          if (run) run();
        });
        box.appendChild(el);
      }
    }

    // ---- the host's API

    focus() {
      const ed = this.view.left && this.view.right ? this.editor() : null;
      if (ed) ed.focus(); else this.root.focus();
    }

    // differences are the diff's changes as the Markdown preview marks them: their lines on both
    // sides (0-based, half-open: o0, o1, m0, m1), kind ('add', 'del' or 'mod'; a new or deleted
    // file's one change is that), review state ('all', 'some', 'none', or null without review
    // marks) and whether the caret is in it, or went there last (current). None before the diff.
    differences() {
      if (!(this.view.left && this.view.right && this.diffAt)) return [];
      return this.spans.map((s, i) => ({ ...s, kind: WHOLE[this.view.kind] || R.kindOf(s), state: this.states[i], current: i === this.cur }));
    }

    // beside lays the diff out for a pane of the group over it (CB.groups.aside: the Markdown
    // preview), which takes share of the tab's width beside the diff (0 < share < 1), covers it (1)
    // or is not there (0). The diff takes the rest of the width, the toolbar, banners and pane
    // headers keeping all of it; a covered diff takes no keys or clicks. It returns the element the
    // pane lies over.
    beside(share) {
      const body = this.el.body, by = share > 0 && share < 1, covered = share >= 1;
      body.style.marginRight = by ? share * 100 + '%' : '';
      body.style.visibility = covered ? 'hidden' : '';
      body.inert = covered;
      if (by !== this.paneBeside) { this.paneBeside = by; this.applySplit(); }
      return body;
    }

    // applySplit shares the diff's width between its sides: evenly, but for the empty side of a new
    // or deleted file, which holds nothing to read, as little as it can.
    splitRatio() {
      const v = this.view || {}, empty = v.left === 'empty' ? 'left' : v.right === 'empty' ? 'right' : '';
      return empty === 'left' ? EMPTY_SIDE : empty === 'right' ? 1 - EMPTY_SIDE : SIDES_EVEN;
    }
    applySplit() {
      if (!this.diff) return;
      const empty = this.emptySide();
      this.diff.updateOptions({ splitViewDefaultRatio: this.splitRatio(), renderSideBySide: this.renderSide() });
      this.diff.getOriginalEditor().updateOptions({ lineNumbers: empty === 'original' ? 'off' : 'on' });
      this.diff.getModifiedEditor().updateOptions({ lineNumbers: empty === 'modified' ? 'off' : 'on' });
    }

    // layout follows the host's size; groups.js calls it as the tab shows, when its comments are
    // asked for again unless they are fresh.
    layout() {
      this.fitLayout();
      if (this.diff) this.diff.layout();
      this.layoutHeads();
      loadReviews(this.ws(), { maxAge: FRESH }).catch(() => {});
    }

    state() {
      const s = appState(), set = R.changeSet(s && s.changes), c = R.counts(this.states);
      return {
        path: this.path, kind: this.view.kind, loading: this.view.kind === 'loading' || (!!(this.view.left && this.view.right) && !this.fresh()),
        differences: c.differences, reviewable: c.reviewable, reviewed: c.reviewed, current: this.cur, side: this.caret().side,
        file: { index: set.findIndex(e => e.path === this.path), total: set.length }, layout: this.layoutMode, collapse: this.collapse,
        busy: this.busy, undo: this.file ? (this.undo.get(this.file.path) || []).length : 0, mode: this.mode,
      };
    }

    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      this.gen++;
      instances.delete(this);
      if (lastActive === this) lastActive = null;
      for (const off of this.subs) off();
      for (const t of Object.values(this.timers)) clearTimeout(t);
      for (const z of [...this.zones.values()]) this.removeZone(z);
      if (this.fitWatch) this.fitWatch.disconnect();
      if (this.diff) { this.diff.setModel(null); this.diff.dispose(); this.diff = null; }
      this.dropFile();
      this.root.remove();
    }
  }

  // mount shows the review diff of path in host (an element the host sizes and positions) and
  // returns the tab's API. opts: onJumpToSource(path, {line, col}) opens the file (default: a regular
  // tab through CB.groups.open, else CB.open); onPath(path) hears the tab move to another file by
  // itself (next file, next unreviewed change); onClose() closes the tab (offered when the file is
  // gone); pid, the project (default: the active one); line, a 0-based line to land on instead of the
  // first difference.
  function mount(host, path, opts = {}) {
    const t = new ReviewTab(host, opts);
    t.api = {
      get path() { return t.path; },
      get kind() { return t.view.kind; },
      get mode() { return t.mode; },
      focus: () => t.focus(),
      layout: () => t.layout(),
      dispose: () => t.dispose(),
      setPath: (p, o = {}) => t.setPath(p, { land: o.line != null ? { line: o.line, col: o.col } : o.land || 'first', fromHost: true }),
      editor: () => t.editor(),
      diffEditor: () => t.diff || null,
      ready: () => t.ready,
      next: () => t.step(1), prev: () => t.step(-1), nextFile: () => t.stepFile(1), prevFile: () => t.stepFile(-1),
      toggleReviewed: () => t.toggle(), toggleFileReviewed: () => t.toggleFile(),
      revert: i => t.revert(i), undoRevert: () => t.undoRevert(), jumpToSource: () => t.jumpToSource(),
      setLayout: mode => t.setLayout(mode), setCollapse: on => t.setCollapse(on),
      setMode: (mode, o) => t.setMode(mode, o),
      state: () => t.state(),
      comment: () => t.commentHere(), askAgent: () => t.askAgent(), sendClaude: () => t.sendClaude(), revealComment: id => t.revealComment(id),
      differences: () => t.differences(), goTo: i => t.goTo(i), toggleChange: i => t.toggleSpans([i]), beside: share => t.beside(share),
    };
    t.loaded = t.setPath(path, { land: opts.line != null ? { line: opts.line, col: opts.col } : 'first', fromHost: true });
    t.loaded.catch(err => console.error(err));
    return t.api;
  }

  // ---- keys: a chord, which app.js runs before any other key handling, so the review keys reach
  // the tab (wherever its focus is, short of a widget that types, or the letters of the text being
  // edited) and nothing else acts on them.

  function tabAt(el) {
    if (!el || !el.closest || el.closest('.modal')) return null;
    for (const t of instances) if (t.root.contains(el)) return t;
    return null;
  }

  function keyOf(e) {
    const t = tabAt(e.target);
    if (!t) return null;
    const typing = t.typing(e.target), scope = CB.editor && CB.editor.keyScope ? CB.editor.keyScope(e.target) : '';
    if (scope === 'edit' && !typing) return null; // a widget that types: the find widget, a rename box
    if (!scope && e.target.closest('input, textarea, select, [contenteditable="true"]')) return null;
    const action = R.reviewKey(e, { mode: t.mode, typing, mac: MAC });
    if (!action || (action === 'menu' && !t.ownMenu())) return null; // Monaco's own menu takes Shift+F10
    if (LETTERS.has(action) && document.querySelector('.modal')) return null; // a dialog is open: as app.js's letters
    return { t, action };
  }

  CB.chords.push({ match: e => !!keyOf(e), run: e => { const k = keyOf(e); if (k) k.t.key(k.action, e); } });
  CB.help.push(
    ['F7 / Shift+F7 in a review tab', 'Next / previous difference; at the last one, press again for the next file'],
    ['X or Y in a review tab (Shift: the file)', 'Mark the change at the caret as reviewed and go to the next unreviewed one (again: clear the mark)'],
    ['C in a review tab', 'Comment on the lines selected, or on the change at the caret (the gutter\'s + on a changed line: that line)'],
    [`${kbd('revert')} in a review tab`, 'Revert the change at the caret: write the base version into the file and save'],
    [`${kbd('undo')} in a review tab`, 'Undo the last revert and save'],
    [`${kbd('jump')} or F4 in a review tab`, 'Jump to source'],
    ['E, Enter or a double-click in a review tab', `Edit the current version there (Esc: back to reviewing): ${MAC ? '⌘S' : 'Ctrl+S'} saves, and the review keys take Alt: ` +
      ['toggle', 'toggleFile', 'filter', 'oldCode', 'comment'].map(a => kbd(a, 'edit')).join(' / ')],
  );

  // revealComment shows a comment in the review tab of its file on screen, the one focused last
  // first.
  function revealComment(path, id) {
    const tabs = [...instances].filter(t => t.path === path && !t.disposed), shown = tabs.filter(x => x.root.offsetParent);
    const t = shown.find(x => x === lastActive) || shown[0] || tabs[0];
    if (t) t.revealComment(id);
    return !!t;
  }

  // openComment opens a file's review tab at one of its comments.
  function openComment(path, id, focus = true) {
    if (!CB.groups) return Promise.resolve(false);
    return CB.groups.open(path, { kind: 'review', preview: true, focus, push: true }).then(() => revealComment(path, id), () => false);
  }

  // ---- review comments in the editors of the working file: markers, Add Review Comment…, Ask

  // syncMarkers shows the current workspace's open comments on lines in the editors' gutters, a
  // marker's hover holding its comments: the review's layer of the editors' comment markers, beside
  // GitHub reviewers' (prs.js). A comment on a capture or a doc has no file to mark.
  const MARK_LAYER = 'review';
  let markSig = '';
  function syncMarkers() {
    if (!CB.decor || typeof CB.decor.comments !== 'function') return;
    const s = appState(), ws = currentRoot(), st = ws ? RV.states.get(ws) : null, out = new Map();
    for (const file of new Set(st ? st.comments.filter(R.isLines).map(c => c.file) : [])) {
      const path = ws + '/' + file, chg = s && s.chgByPath ? s.chgByPath.get(path) : null;
      const marks = R.commentMarks(st.comments, file, chg ? chg.changes : []);
      if (marks.length) out.set(path, marks.map(m => ({ line: m.line, kind: m.kind, hover: R.markerHover(m.comments) })));
    }
    const sig = JSON.stringify([...out]);
    if (sig === markSig) return;
    markSig = sig;
    CB.decor.comments(out, MARK_LAYER);
  }

  // editorInfo is what an editor of the working file shows of a changed file: the selection
  // (CB.actions.selectionInfo), the file's changes and its workspace; null for other editors.
  function editorInfo(ed) {
    const info = ed && CB.actions ? CB.actions.selectionInfo(ed) : null, s = appState();
    const file = info && info.path && info.inProject && s && s.chgByPath ? s.chgByPath.get(info.path) : null;
    return file ? { info, file, ws: info.root, lines: info.model.getLinesContent() } : null;
  }

  // editorTarget is what Add Review Comment… comments on in an editor (reviewutil.editorTarget), with
  // the workspace and the file; null off the changes.
  function editorTarget(ed) {
    const e = editorInfo(ed);
    const t = e && R.editorTarget(e.file.changes, e.lines, e.info);
    return t ? { ...t, ws: e.ws, file: e.file.rel, path: e.info.path } : null;
  }

  // editorChange is the change at an editor's caret or selection as the agent and Claude Code take
  // it: its lines, side and unified diff; null off the changes.
  function editorChange(ed) {
    const e = editorInfo(ed);
    const j = e ? R.runAt(e.file.changes, e.info.a - 1, (e.info.empty ? e.info.a : e.info.b) - 1) : -1;
    const d = j >= 0 ? R.runDiff(e.file.changes, j, e.lines) : null;
    return d ? { ws: e.ws, file: e.file.rel, path: e.info.path, diff: d.text, target: R.changeTarget(d.span, 'new'), ref: R.changeRef(d.span) } : null;
  }

  const reviewTabOf = ed => (ed && ed.getDomNode() ? tabAt(ed.getDomNode()) : null);

  // floating is what floats over an editor at its lines (floatAt): the comment being written there
  // (its composer's state), like Ask About Selection's box, or a comment's card (a GitHub reviewer's,
  // prs.js). {box, ed, t, state, escape, onDown, subs, onClose}.
  let floating = null;

  // composing reports whether the comment being written in a floating box has text typed in it.
  const composing = () => !!(floating && floating.state && String(floating.state.text || '').trim());

  function commentInEditor(ed) {
    const rt = reviewTabOf(ed);
    if (rt) { rt.commentHere(ed); return; }
    if (RV.off) { notify('Review comments need a server that edits files (a loopback listen, or allow_remote_terminals)'); return; }
    const t = editorTarget(ed);
    if (!t) { notify('Put the caret on a changed line, or select lines of a change, to comment on them'); return; }
    if (composing()) { notify('Save or cancel the comment being written first', 2500); focusSoon(floating.state.el.querySelector('textarea')); return; }
    floatComposer(ed, t, { seq: ++composeSeq, ...t, text: '' });
  }

  // floatComposer floats the box of a comment on lines t of an editor, its state as typed so far; a
  // Cancel with text typed closes it at once, its Undo floating it again as it was.
  function floatComposer(ed, t, state) {
    const box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Review comment');
    const close = () => { if (floating && floating.state === state) closeFloating(); ed.focus(); };
    const reopen = () => {
      if (!ed.getModel() || ed.getModel().isDisposed()) { notify('The editor it was on is closed: the comment cannot come back', 4000); return; }
      if (composing()) { notify('Save or cancel the comment being written first, then undo', 4000); return; }
      floatComposer(ed, t, state);
    };
    box.appendChild(composerEl(state, {
      save: async () => { if (await saveComposed(t.ws, state)) { close(); notify(`Saved a draft comment on ${fileName(t.path)}:${R.lineLabel(state.start, state.end).slice(1)}`, 2500); } },
      cancel: () => discardable(state, close, reopen),
    }));
    floatAt(ed, t, box, { state, keep: () => !!String(state.text || '').trim() });
    focusSoon(box.querySelector('textarea'));
  }

  // floatAt floats box over an editor at lines t ({side, start, end}, as placeFloating takes them) in
  // the place of what floated there; a mousedown outside it closes it unless keep(e) says otherwise.
  // The comment being written (its composer's state) stays where it opened, as Ask About Selection's
  // box does; a card (no state) follows the editor's scrolling, hides while its lines are scrolled out
  // of view, closes as the editor shows another file or goes, and on Esc with escape (escapesCard).
  // onClose runs once it closes. It answers the box, or null while a comment being written with text
  // in it holds the place.
  function floatAt(ed, t, box, { state = null, keep = () => false, escape = false, onClose = null } = {}) {
    if (composing() && floating.state !== state) return null;
    closeFloating();
    box.classList.add('cb-cm-float');
    document.body.appendChild(box);
    placeFloating(box, ed, t);
    const f = { box, ed, t, state, escape, onClose };
    const follow = () => {
      box.style.visibility = linesShown(ed, t) ? '' : 'hidden';
      placeFloating(box, ed, t);
    };
    const gone = () => { if (floating === f) closeFloating(); };
    f.onDown = e => { if (!box.contains(e.target) && !keep(e)) closeFloating(); };
    f.subs = state ? [] : [ed.onDidScrollChange(follow), ed.onDidLayoutChange(follow), ed.onDidChangeModel(gone), ed.onDidDispose(gone)];
    addEventListener('mousedown', f.onDown, true);
    floating = f;
    return box;
  }

  function closeFloating() {
    const f = floating;
    if (!f) return;
    floating = null;
    removeEventListener('mousedown', f.onDown, true);
    for (const s of f.subs || []) s.dispose();
    f.box.remove();
    if (f.onClose) f.onClose();
  }

  // floatLines are the 1-based lines a floating box goes by: a new side target's, else the caret's.
  const floatLines = (ed, t) => { const a = t.side === 'new' ? t.start : ed.getPosition().lineNumber; return [a, t.side === 'new' ? t.end : a]; };

  // linesShown reports whether the last line a box floats by shows in its editor.
  const linesShown = (ed, t) => { const b = floatLines(ed, t)[1]; return ed.getVisibleRanges().some(r => r.startLineNumber <= b && b <= r.endLineNumber); };

  // placeFloating puts the box under the lines, or above them when it does not fit.
  function placeFloating(box, ed, t) {
    const r = ed.getDomNode().getBoundingClientRect(), left = r.left + ed.getLayoutInfo().contentLeft;
    // a box keeps to its editor: never over the panes beside it, whose own controls it would cover (Z6-03)
    box.style.maxWidth = Math.max(280, Math.round(r.right - left - 8)) + 'px';
    const [a, b] = floatLines(ed, t);
    const below = ed.getScrolledVisiblePosition({ lineNumber: b, column: 1 }), above = ed.getScrolledVisiblePosition({ lineNumber: a, column: 1 });
    const w = box.offsetWidth, h = box.offsetHeight;
    let top = below ? r.top + below.top + below.height + 4 : r.top + 40;
    if (top + h > innerHeight - 8 && above && r.top + above.top - 4 - h >= 8) top = r.top + above.top - 4 - h;
    box.style.left = Math.round(Math.max(8, Math.min(left, Math.max(r.left, r.right - w - 8), innerWidth - w - 8))) + 'px';
    box.style.top = Math.round(Math.max(8, Math.min(top, innerHeight - h - 8))) + 'px';
  }

  // escapesCard reports whether Esc closes the card floating over an editor (floatAt's escape): the
  // innermost thing open, under no menu or dialog, while the focus is not in a pane that keeps its
  // keys (a terminal, a chat). Outside the editors it does so first, but in a field that types; in an
  // editor once no Monaco widget took the key (find, suggest, peek), before app.js's Esc there.
  const menuOpen = () => { const m = document.getElementById('menu'); return !!m && !m.classList.contains('hidden'); };
  const escapesCard = e => e.key === 'Escape' && !!floating && floating.escape && !document.querySelector('.modal') && !menuOpen() && !ownsKeys(e.target);
  const inEditor = e => !!CB.editor && !!CB.editor.keyScope(e.target);
  const typesText = el => !!(el && el.closest && el.closest('input, textarea, select, [contenteditable="true"]'));
  CB.chords.push({ match: e => escapesCard(e) && !inEditor(e) && !typesText(e.target), run: () => closeFloating() });
  addEventListener('keydown', e => {
    if (e.defaultPrevented || !escapesCard(e) || !inEditor(e)) return;
    e.preventDefault();
    closeFloating();
  });

  function askInEditor(ed) {
    const rt = reviewTabOf(ed);
    if (rt) { rt.askAgent(); return; }
    const c = editorChange(ed);
    if (!c) { notify('Put the caret on a changed line to ask about its change'); return; }
    askAgent({ workspace: c.ws, file: c.file, from: c.target.start, to: c.target.end, side: c.target.side, diff: c.diff });
  }

  // The current workspace's comments follow its changes (the server re-anchors them as it answers),
  // a workspace switch and the window's focus; the editors' markers follow the comments and the
  // changes, whose runs place a base side comment. A switch reads the comments of the workspace entered
  // as it happens (w131c), not kept ones another view read a moment ago; its changes, kept from a
  // visit before (drawn as it starts) or its first to land, are no change of its files, so they ask
  // nothing more (they had asked again 250ms after, the switch's first read of a review space's
  // comments half a second late).
  let seenChanges, loadTimer = 0;
  const loadSoon = () => { clearTimeout(loadTimer); loadTimer = setTimeout(() => loadReviews().catch(() => {}), 250); };
  CB.on('project', () => { seenChanges = undefined; clearTimeout(loadTimer); closeFloating(); syncMarkers(); loadReviews(currentRoot()).catch(() => {}); });
  CB.on('project-loaded', () => loadReviews(currentRoot(), { maxAge: FRESH }).catch(() => {}));
  CB.on('changes', () => {
    const s = appState();
    if (s && s.changes && s.changes !== seenChanges) {
      const switched = seenChanges === undefined;
      seenChanges = s.changes;
      if (!switched) loadSoon();
    }
    syncMarkers();
  });
  CB.on('reviews', d => { if (d && (d.off || d.workspace === currentRoot())) syncMarkers(); });
  // A click on a comment marker of the review's opens the review tab at its comment
  CB.on('comment-marker', d => {
    const ws = currentRoot(), st = ws ? RV.states.get(ws) : null, s = appState();
    if (!d || !st || (Array.isArray(d.layers) && !d.layers.includes(MARK_LAYER))) return;
    const chg = s && s.chgByPath ? s.chgByPath.get(d.path) : null;
    const m = R.commentMarks(st.comments, relIn(d.path, ws), chg ? chg.changes : []).find(x => x.line === d.line);
    if (m) openComment(d.path, m.comments[0].id);
  });
  addEventListener('focus', () => loadReviews(currentRoot(), { maxAge: FRESH }).catch(() => {}));

  CB.review = {
    mount,
    list: () => [...instances].map(t => t.api),
    // of is the tab whose DOM holds el, or null
    of: el => { const t = tabAt(el); return t ? t.api : null; },
    // active is the tab focused last, or null
    active: () => (lastActive && !lastActive.disposed ? lastActive.api : null),
    revealComment,
  };

  // roundChanges reads a diff of rounds of ws (GET /api/reviews/rounds/changes, from 'base' or a round
  // to a round or 'now') once for every caller asking it while it is out, as the Changes view's diff
  // of rounds and the Rounds pane's last round do at once on a switch: {ok, status, json, text}.
  const roundReads = new Map(); // url -> the read out
  function roundChanges(ws, from, to, { background = false } = {}) {
    return readRounds('/api/reviews/rounds/changes?' + new URLSearchParams({ workspace: ws, from: String(from), to: String(to) }), background);
  }

  // roundBatch reads the changes after each round of ns in one GET (/api/reviews/rounds/changes?rounds=),
  // each up to the next round with a snapshot, the last up to now: json {changes: [{from, to, repos,
  // none?, error?}]} in the order asked; background as roundChanges.
  function roundBatch(ws, ns, { background = false } = {}) {
    return readRounds('/api/reviews/rounds/changes?' + new URLSearchParams({ workspace: ws, rounds: ns.join(',') }), background);
  }

  // readRounds is roundChanges' and roundBatch's GET, read once for the callers asking while it is out.
  function readRounds(url, background) {
    if (roundReads.has(url)) return roundReads.get(url);
    const ask = fetch(url, background ? { sched: 'background' } : undefined).then(async res => {
      if (res.status === 401) location.href = '/login.html' + location.hash;
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    }, err => ({ ok: false, status: 0, json: null, text: err.message || String(err) })).finally(() => roundReads.delete(url));
    roundReads.set(url, ask);
    return ask;
  }

  // CB.reviews: the review comments of the workspaces, by directory (the current one by default).
  CB.reviews = {
    // roundChanges(ws, from, to, {background}) is a diff of rounds, read once for the callers asking
    // while it is out; background (the Rounds pane's reads as its rounds scroll into view) asks the
    // request scheduler (netsched.js) to send it after what was clicked: fetch's sched option, which a
    // fetch without the scheduler ignores
    roundChanges,
    // roundBatch(ws, ns, {background}) is the changes after each round of ns, in one read
    roundBatch,
    available: () => !RV.off,
    workspace: currentRoot,
    state: (ws = currentRoot()) => RV.states.get(ws) || null,
    // failed(ws) is why the last read of a workspace's comments failed, '' once one answered
    failed: ws => RV.failed.get(ws) || '',
    load: (ws, opts) => loadReviews(ws || currentRoot(), opts),
    add: addComment,
    update: updateComment,
    remove: deleteComment,
    discard: discardDraft,
    submit: submitReview,
    sendNow: sendQueued,
    // sending is the round of ws on its way to the agent right now ({round}), null with none
    sending: (ws = currentRoot()) => RV.sending.get(ws) || null,
    // hold marks a round sending from the click, while its Undo window holds it back (round 0 clears)
    hold: (ws, round) => markSending(ws, round),
    sendPRFeedback,
    githubPlan,
    postToGitHub,
    // Reword Reviewer Drafts… (changes.js's menu): rewordCount(ws) is what it has to do there (0 hides
    // it), rewordDrafts(ws) opens it
    rewordCount: (ws = currentRoot()) => rewordCount(ws),
    rewordDrafts: (ws = currentRoot()) => rewordDialog(ws),
    open: openComment,
    askAgent,
    // the cards and the floating box the editors show comments in, for GitHub reviewers' (prs.js):
    // card(fields) builds one as commentCard does; fitCards(el) drops the notes of its heads that do not fit; float(ed, lines, box, opts) floats a box at lines
    // {side, start, end} as floatAt does (null while a comment being written holds the place);
    // floated() is the box floating, closeFloat(box) closes it (with no box, whatever floats)
    card: commentCard,
    fitCards,
    float: floatAt,
    floated: () => (floating ? floating.box : null),
    closeFloat: box => { if (floating && (!box || floating.box === box)) closeFloating(); },
    // the boxes and cards of the comments on QA captures (artifacts.js): composer(opts) is a box to
    // write one in (composer); cardOf(c) a comment's card as its thread shows it (cardEl), and act(ws,
    // c, action, edit) runs one of its buttons (commentAction)
    composer,
    discardedComment,
    cardOf: cardEl,
    act: commentAction,
    // the editors' menu items (editoractions.js)
    editorTarget,
    editorChange,
    commentInEditor,
    askInEditor,
  };
})();
