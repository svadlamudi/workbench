'use strict';
// artifacts.js: the Artifacts tool, a tab of the right panel beside a ticket's workspace
// (CB.rpTabs.artifacts; its strip button, "Artifacts: 9 captures, QA 2", shows once the ticket's
// listing has a capture, a QA report or a hand-off: artifactsutil.toolOf; Alt+4 shows the tab
// whatever it has). It lists the ticket's QA captures and reports (GET /api/artifacts: as the
// workspace shows, on the window's focus, as the tab shows and every 10 s while it shows and the page
// is visible, a listing unchanged answering 304) and shows them in two views. The Gallery: the
// captures by QA round, newest first, each state's before beside its after, filtered by round, phase,
// comments and state, from thumbnails the server makes (GET /api/artifacts/file?thumb=), and last the
// captures gone from the folders that comments are left on, as their annotated copies. The Report:
// the newest QA report, or the hand-off, rendered as the ticket drawer renders documents but for its
// images, its verdicts as chips, its criteria as rows, the captures it cites as strips of figures.
// The Report's text takes comments as the plan's does (doccomments.js, on the report rendered with
// lines, the parts it rebuilds stamped with their source lines and what it draws marked derived).
// The lightbox shows a capture, or a before beside its after (compare), zoomed and panned, a GIF or a
// video played and stepped frame by frame, and takes comments on it: a box or a point drawn on the
// capture, or on the frame shown (whose still is uploaded first, CB.attach.upload), kept in the
// review of the ticket's space as comments of kind media (CB.reviews), shown as pins. The review bar
// under the head, and the lightbox's rail, send them with the review's other comments: Submit
// Review… (CB.reviewMode.submit). The pure helpers are artifactsutil's.

(() => {
  const U = artifactsutil, R = reviewutil;
  const TAB = 'artifacts';
  const FRESH = 4000;              // ms a listing answers again without asking the server
  const POLL = 10000;              // ms between listings while the tab shows and the page is visible
  const REVIEW_FRESH = 3000;       // ms the review of the ticket's space answers again without asking
  const HOVER_PLAY = 400;          // ms the mouse rests on a GIF's tile before it plays
  const STRIP_MAX = 12;            // figures a strip of the Report shows before "+N more"
  const ZOOM_STEP = 1.25, ZOOM_MIN = 0.05, ZOOM_MAX = 8, FIT_MAX = 1, PIXELATED = 2;
  const VIDEO_STEP = 1 / 30;       // s a paused video steps
  const VIDEO_NEAR = 0.05;         // s around its time a pin on a video shows
  const SWIPE_RATIO = 0.02;        // how far the shapes of a before and its after may differ for Swipe
  const SWIPE_STEP = 5;            // % [ and ] move Swipe's divider
  const COMPOSER_W = 380, GAP = 12; // px: a comment's box, and the room around what it floats beside
  const SPEEDS = [0.5, 1, 2];
  const CROP_W = 322;              // px of the rail's preview of an annotated copy
  const CROP_H_MAX = 200;
  const CMP_ROOM = 700;            // px a pane needs to show a pair side by side, else it maximizes
  const CROP_MIN = 480;            // px of the image the preview shows at least
  const KINDS = { image: 'image', animation: 'animation', video: 'video' };

  const svg = (d, w = 14, sw = 1.3) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.6-3.7M13 2.8v2.6h-2.6"/>'),
    search: svg('<circle cx="7" cy="7" r="4.6"/><path d="M10.4 10.4l3.6 3.6"/>', 12, 1.4),
    talk: svg('<path d="M2.5 3h11v7.5H7L4.5 13v-2.5h-2z"/>', 11, 1.4),
    compare: svg('<rect x="1.5" y="3" width="5.5" height="10" rx="1"/><rect x="9" y="3" width="5.5" height="10" rx="1"/>', 12),
    play: svg('<path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/>', 14),
    pause: svg('<path d="M5 3.5v9M11 3.5v9" stroke-width="2"/>', 14),
    pan: svg('<path d="M8 1.5v13M1.5 8h13M6.3 3.2L8 1.5l1.7 1.7M6.3 12.8L8 14.5l1.7-1.7M3.2 6.3L1.5 8l1.7 1.7M12.8 6.3L14.5 8l-1.7 1.7"/>', 12),
    box: svg('<rect x="2.5" y="3.5" width="11" height="9" rx="1" stroke-dasharray="2.2 1.6"/>', 12),
    point: svg('<circle cx="8" cy="8" r="4.6"/><circle cx="8" cy="8" r="1.1" fill="currentColor"/>', 12),
    back: svg('<path d="M10 3.5L5.5 8l4.5 4.5"/>', 13),
    fwd: svg('<path d="M6 3.5L10.5 8 6 12.5"/>', 13),
    close: svg('<path d="M4 4l8 8M12 4l-8 8"/>', 14),
    more: svg('<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>', 14),
  };
  const VICON = {
    pass: svg('<path d="M3.5 8.5l3 3 6-7"/>', 12, 2),
    fail: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>', 12, 2),
    unverified: svg('<circle cx="8" cy="8" r="6"/><path d="M6.4 6.3a1.7 1.7 0 113 1.3c-.7.4-1.4.8-1.4 1.6"/><path d="M8 11.4v.2"/>', 12, 1.6),
  };
  const SPIN = '<span class="ld-spin"></span>';
  const NOT_SHOWN = 'This capture does not show here, so nothing can be drawn on it';
  const SEEN_SHOWN = 'This is the annotated copy of what a comment was left on: go back to the capture to draw on it';
  const DOUBLE_CLICK = 1000;        // ms a point's box may be open when a double-click comes: its first click's, which it closes
  const RESIZE_SETTLE = 150;        // ms the tab's width stays before the gallery draws again for it

  const pane = $('#rpArtifacts'), strip = $('#rstrip [data-rtool="artifacts"]');
  if (window.wordclip) wordclip.watch(pane); // a row's words cut where a word ends (wordclip.js)
  const tickets = new Map();       // a ticket's key → what the tool has of it (ticketOf)
  const natural = new Map();       // a capture's url → its width and height, read once it loaded (WebP and videos)
  let lastFolders = null; // artifact_dirs as the listings read them (U.sharedFolders), which the first listing of a ticket names; the profile's before any
  let pollTimer = 0;
  let lb = null;                   // the lightbox open

  const list = v => (Array.isArray(v) ? v : []);
  // one time format for every pane (paneutil.when), the whole of it in the tooltip
  const fullTime = at => paneutil.whenTip(at);
  const ago = at => paneutil.when(at);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const capital = s => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const sentence = s => { const t = capital(String(s || '').trim()); return /[.!?]$/.test(t) ? t : t + '.'; };
  const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
  const session = {
    get(k) { try { return JSON.parse(sessionStorage.getItem('cb.' + k) || 'null'); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem('cb.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const copy = (text, what) => (CB.actions && typeof CB.actions.copyText === 'function' ? CB.actions.copyText(text, what)
    : navigator.clipboard.writeText(text).then(() => toast('Copied ' + what), () => toast(text, 8000)));

  // ---- the listing

  // ticketOf is what the tool has of a ticket: its last listing (GET /api/artifacts's answer, its
  // text, which listing it is, seq, and what the tool reads in it, model), why the last ask failed
  // (err), the words of a server without the routes (off), the view and the report picked, the
  // gallery's filters and selection, and why the review refused a comment on a capture (refused).
  function ticketOf(key) {
    if (!tickets.has(key)) {
      tickets.set(key, { key, listing: null, text: '', seq: 0, err: '', off: '', at: 0, ask: null, model: null, gallery: null, refused: '', sel: '',
        view: store.get('af.view.' + key, ''), report: store.get('af.report.' + key, ''), filters: U.cleanFilters(session.get('af.filters.' + key)) });
    }
    return tickets.get(key);
  }

  const keyHere = () => (CB.rp ? CB.rp.ticket() : '');
  const here = () => { const k = keyHere(); return k ? ticketOf(k) : null; };
  // unread says a ticket's captures are not listed yet: the first read on its way, or failed (a server
  // without the routes, off, has none). Not "none": the tab stays offered (its loading, or why it
  // could not with Try again), where reading it as none drew the button off until the list came
  // (w129c2). stripTitleOf is the strip button's title either way.
  const unread = t => !!t && !t.listing && !t.off;
  const stripTitleOf = t => (unread(t) ? U.unreadTitle(!!t.err) : U.toolOf(t && t.listing, t ? openHere(t) : 0).title);
  // slotHere is the slot the layout keeps the pane in (dock.js): the right one unless it was moved.
  const slotHere = () => (CB.dock && typeof CB.dock.slotOf === 'function' && CB.dock.slotOf(TAB)) || 'right';
  const shown = () => !!CB.rp && CB.rp.place() === 'editor' && (CB.panes && typeof CB.panes.visible === 'function' ? CB.panes.visible(slotHere()) && CB.panes.active(slotHere()) === TAB : CB.rp.visible() && CB.rp.active() === TAB);

  // request calls a route: {ok, status, json, text}, also when the network fails; a 401 goes to the
  // login page as api() does. A listing the browser kept answers its 304 itself, as a 200.
  async function request(path) {
    try {
      const res = await fetch('/api/' + path);
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: res.ok ? text : text.trim() || res.statusText };
    } catch {
      return { ok: false, status: 0, json: null, text: 'the server did not answer' };
    }
  }

  // statusOf asks for a capture that did not show, for the reason: {ok, status, text}, the body of an
  // answer that is the capture itself never read, as a video may be 2 GiB.
  async function statusOf(url) {
    try {
      const res = await fetch(url);
      if (res.ok) { res.body?.cancel().catch(() => {}); return { ok: true, status: res.status, text: '' }; }
      return { ok: false, status: res.status, text: (await res.text()).trim() || res.statusText };
    } catch {
      return { ok: false, status: 0, text: 'the server did not answer' };
    }
  }

  // load asks for a ticket's listing, one request at a time and kept FRESH unless force. A server
  // without the routes (403) says why, which the tab shows; a failure keeps the listing had (err). A
  // listing that changed draws the tab and the lightbox open on the ticket again.
  function load(t, force = false) {
    if (t.ask) return t.ask;
    if (!force && (t.listing || t.off) && Date.now() - t.at < FRESH) return Promise.resolve(t);
    t.ask = request('artifacts?' + new URLSearchParams({ key: t.key })).then(r => {
      t.ask = null;
      t.at = Date.now();
      const was = [t.text, t.err, t.off].join('\n'), relisted = r.ok && !!r.json && r.text !== t.text;
      t.off = r.status === 403 ? r.text : '';
      t.err = r.ok || t.off ? '' : r.text;
      t.down = !r.ok && r.status === 0;
      if (r.ok) t.readAt = t.at;
      if (relisted) {
        t.text = r.text;
        t.seq++;
        t.listing = r.json;
        t.model = null;
        t.gallery = null;
        const shared = U.sharedFolders(r.json);
        if (shared.length) lastFolders = shared.map(U.shortPath);
      }
      if (was !== [t.text, t.err, t.off].join('\n') && t === here()) follow();
      if (relisted && lb && lb.t === t) lb.relist();
      if (relisted && t === here() && CB.panes) CB.panes.refresh();
      return t;
    });
    return t.ask;
  }

  // modelOf is what the tool reads in a ticket's listing, kept until the next: the captures by name,
  // the QA reports parsed (newest first), the hand-off, the rounds, the report whose verdicts the tab
  // counts (the newest QA report, else the hand-off) and its criteria, the criteria of the newest QA
  // report naming each capture (cites), the notes the hand-off and that report give the captures, and
  // where each cites them (where).
  function modelOf(t) {
    if (t.model) return t.model;
    const l = t.listing, key = t.key, names = list(l.artifacts).map(a => a.name);
    const reports = list(l.reports).slice().sort((a, b) => b.round - a.round).map(r => ({ ...r, kind: 'qa', label: `QA ${r.round}`, q: U.parseQAReport(r.markdown, names, key) }));
    const handoff = l.handoff ? { ...l.handoff, kind: 'handoff', label: 'Hand-off' } : null, newest = reports[0] || null;
    const criteria = newest ? newest.q.criteria : handoff ? U.criteriaOf(handoff.markdown, names, key) : [], cites = new Map();
    for (const c of newest ? newest.q.criteria : []) for (const n of c.captures) cites.set(n, [...(cites.get(n) || []), { id: c.id, verdict: c.verdict }]);
    const notes = new Map([...(newest ? newest.q.notes : []), ...(handoff ? U.notesOf(handoff.markdown, names, key) : [])]);
    const where = [...(newest ? [{ label: newest.label, cites: U.citesOf(newest.markdown, names, key) }] : []), ...(handoff ? [{ label: 'Hand-off', cites: U.citesOf(handoff.markdown, names, key) }] : [])];
    t.model = { names, byName: new Map(list(l.artifacts).map(a => [a.name, a])), reports, handoff, newest, rounds: U.roundsOf(l), criteria, summary: U.summaryOf(criteria), cites, notes, where };
    return t.model;
  }

  // ---- the review of the ticket's space: the comments on captures

  // spaceOf is the ticket's space, whose review keeps the comments on its captures and documents
  // (CB.docComments.spaceOf).
  const spaceOf = key => (CB.docComments ? CB.docComments.spaceOf(key) : '');

  // offReason says why comments on a ticket's captures cannot be left, '' when they can.
  function offReason(t) {
    if (!CB.reviews || !CB.reviews.available()) return 'Comments on captures need the review routes, which are off here. Viewing works as usual.';
    if (!spaceOf(t.key)) return `Comments on captures go to the review of ${t.key}'s space, which the board does not name yet. Viewing works as usual.`;
    return t.refused;
  }

  const reviewOf = t => { const space = spaceOf(t.key); return space && CB.reviews ? CB.reviews.state(space) : null; };
  const mediaOf = t => list((reviewOf(t) || {}).comments).filter(R.isMedia);
  const countsOf = t => R.commentCounts(mediaOf(t)).media.byName;

  // goneOf is the captures the review's comments are on, not resolved, that the listing no longer
  // has (deleted or renamed): Map name → a capture made of its newest comment, which shows its
  // annotated copy, the one thing left of it (gone); the gallery's last section and the lightbox show
  // them, so that their comments, which go with every round, can be resolved or deleted.
  function goneOf(t) {
    const out = new Map();
    if (!t.listing) return out;
    const byName = modelOf(t).byName;
    for (const c of mediaOf(t)) {
      const m = c.media || {};
      if (c.status === 'resolved' || !m.name || byName.has(m.name) || !m.annotatedUrl) continue;
      const was = out.get(m.name);
      if (was && String(was.at) > String(c.created)) continue;
      out.set(m.name, { name: m.name, path: m.path || '', url: m.annotatedUrl, thumbs: false, type: 'image/png', kind: KINDS.image, size: m.size || 0,
        modified: m.modified || '', width: m.width || 0, height: m.height || 0, gone: true, at: c.created || '' });
    }
    return out;
  }

  // captureOf is a capture of the ticket's by name: the listing's, else one gone that comments are on.
  const captureOf = (t, name) => (t.listing && modelOf(t).byName.get(name)) || goneOf(t).get(name) || null;

  function loadReview(t) {
    const space = spaceOf(t.key);
    if (space && CB.reviews && CB.reviews.available()) CB.reviews.load(space, { maxAge: REVIEW_FRESH }).catch(() => {});
  }

  // submitReview opens Submit Review… on the review of the ticket's space, its comments on captures
  // going with those on code and the documents, each kind one the reviewer can leave out.
  function submitReview(t) {
    const space = spaceOf(t.key);
    if (space && CB.reviewMode) CB.reviewMode.submit(space);
  }

  // openHere is the open comments on a ticket's captures, QA reports and hand-off, which the strip's
  // button counts.
  function openHere(t) {
    const st = reviewOf(t);
    return list(st && st.comments).filter(c => (R.isMedia(c) || (R.isDoc(c) && c.doc && c.doc.key === t.key && R.commentKind(c) === R.KIND_REPORTS))
      && (c.status === 'draft' || c.status === 'submitted')).length;
  }

  // ---- the strip, the tab

  // follow brings the strip's button and the tab in line with the ticket of the workspace shown: the
  // button, titled with what the ticket has, once its listing has something.
  function follow() {
    const t = here();
    strip.title = stripTitleOf(t);
    if (CB.rp) CB.rp.refresh();
    if (shown()) render();
  }

  function startPoll() {
    stopPoll();
    pollTimer = setInterval(() => {
      const t = here();
      if (!t || !shown() || document.visibilityState !== 'visible') return;
      load(t, true);
      loadReview(t);
    }, POLL);
  }
  const stopPoll = () => { clearInterval(pollTimer); pollTimer = 0; };

  // ---- the pane (D39, D42): one head, Criteria | Captures | Report, on the shared anatomy
  // (paneutil.js, pane.css, pane.js)

  const P = paneutil;
  const VIEWS = ['criteria', 'gallery', 'report'];
  const CRIT_ST = { pass: 'ok', partial: 'fail', fail: 'fail', unverified: 'open', running: 'run', waits: 'wait', open: 'open', other: 'none' };
  const CRIT_WORD = { partial: 'partial', fail: 'fail', unverified: 'unverified', running: 'checking', waits: 'waits for env', open: 'not yet' };
  const TALLY = [['ok', 'pass'], ['fail', 'fail'], ['run', 'checking'], ['wait', 'waits for env'], ['open', 'not yet']];
  // wordOf is a criterion's state in a word: the report's own for a verdict Workbench has no name for
  const wordOf = r => (r.state === 'other' ? r.word || 'other' : CRIT_WORD[r.state] || '');
  // runOf is the newest run's state (artifactsutil.runStateOf): the report's Verdict line decides
  const runOf = t => { const m = modelOf(t); return U.runStateOf({ rows: critRows(t), live: U.qaStageOf(t.listing).live, q: m.newest ? m.newest.q : null, split: splitOf(t) }); };
  // splitOf lays the run's rows against the criteria the Ticket pane lists for its ticket
  // (ticketpaneutil.runSplit): the criteria under the id the Ticket shows, the gate items as checks,
  // and the criteria the run left out; while the Ticket has not drawn the ticket, every row as it is.
  function splitOf(t) {
    const rows = critRows(t), tp = typeof ticketpaneutil !== 'undefined' ? ticketpaneutil : null;
    const ticket = tp && CB.ticketPane && CB.ticketPane.rows ? CB.ticketPane.rows(t.key) : null;
    return tp ? tp.runSplit(ticket, rows) : { known: false, criteria: rows.map(r => ({ ...r, shown: r.id })), checks: [], missing: [] };
  }
  const isDropped = r => r.state === 'other' && U.DROPPED.test(r.text || '');
  // critCount is the Criteria tab's count: the Ticket's criteria in the run, not dropped, else (a run
  // of gate items alone) its checks
  const critCount = sp => (sp.known ? sp.criteria.filter(r => !isDropped(r)).length || sp.checks.length : sp.criteria.length);

  // critRows are the criteria of the newest QA report, else the hand-off's, with their states
  // (artifactsutil.acceptanceOf): what the Criteria tab lists and the head tallies.
  function critRows(t) {
    const m = modelOf(t);
    if (!m.rows) { const md = m.newest ? m.newest.markdown : m.handoff ? m.handoff.markdown : ''; m.rows = md ? U.acceptanceOf(md, m.names, t.key).map(r => ({ ...r, captures: r.captures.filter(n => m.byName.has(n)) })) : []; }
    return m.rows;
  }

  // viewOf is the tab shown: the one picked, else Criteria while a report has criteria, else the
  // captures, else the Report.
  function viewOf(t) {
    if (VIEWS.includes(t.view)) return t.view;
    if (!t.listing) return 'gallery';
    return critRows(t).length ? 'criteria' : list(t.listing.artifacts).length ? 'gallery' : 'report';
  }

  const bodyOf = () => $('.af-body', pane) || $('.af-report', pane) || pane;

  function setView(t, view) {
    t.view = view;
    store.set('af.view.' + t.key, view);
    const had = pane.contains(document.activeElement);
    render();
    if (had && !(lb && !splitOn(t))) bodyOf().focus({ preventScroll: true });
  }

  // splitOn says a capture shows beside the list: the pane wide (maximized, or docked bottom), on
  // Criteria or Captures, with a capture to show.
  // tierNow is the pane's pa-scale tier (D43), from its own width and height: short and wide show a
  // capture beside the list, narrow and medium push it over the pane.
  const tierNow = () => { const r = pane.getBoundingClientRect(), tier = paneutil.tierOf(r.width, r.height); if (r.width) pane.dataset.tier = tier; return tier; };
  // A capture needs room beside the list: under 760 wide (a docked-bottom pane beside a tree and a
  // right pane is 480) the list keeps the width and a capture opens over it, as when narrow.
  const splitOn = t => !!t && !!t.listing && viewOf(t) !== 'report' && list(t.listing.artifacts).length > 0 && paneutil.colsAt(tierNow()) && pane.getBoundingClientRect().width >= paneutil.TIER.cols;

  // evOn says the picked criterion's evidence shows beside the list (A2-L12): the pane wide, on
  // Criteria, with criteria and no capture to show there instead. The rows then pick, not open.
  const evOn = t => !!t && !!t.listing && viewOf(t) === 'criteria' && !list(t.listing.artifacts).length && critRows(t).length > 0 && paneutil.colsAt(tierNow()) && pane.getBoundingClientRect().width >= paneutil.TIER.cols;

  // render draws the tab for the workspace shown: what applies of waiting for its ticket, a ticket
  // with none, the routes off, its first listing, one that failed and nothing yet; else the pane's
  // shell (its head and tally, an error over the stale content when the last listing failed, the
  // tabs), then the tab. The capture open stays over, or beside, what is drawn.
  function render() {
    const t = here();
    if (lb && lb.t !== t) lb.close({ force: true });
    const msg = stateHTML(t);
    if (lb) lb.el.remove();
    if (msg) { if (lb) lb.close({ force: true }); pane.dataset.shell = ''; pane.innerHTML = `<div class="tp pa qa">${msg}</div>`; return; }
    const view = viewOf(t), shell = `${t.key}\n${view}`;
    if (pane.dataset.shell !== shell || !$('.qa', pane)) {
      pane.dataset.shell = shell;
      pane.innerHTML = `<div class="tp pa qa" data-view="${view}"><div class="qa-top"></div><div class="qa-banner"></div><div class="tp-main"><div class="qa-tabs"></div><div class="qa-col">${
        view === 'gallery' ? galleryShell() : view === 'report' ? reportShell() : '<div class="tp-body af-body qa-crits" tabindex="-1"></div>'}</div></div></div>`;
    }
    const root = $('.qa', pane);
    $('.qa-top', pane).innerHTML = headHTML(t);
    $('.qa-tabs', pane).innerHTML = tabsHTML(t, view);
    $('.qa-banner', pane).innerHTML = t.err && downOf(t) ? P.unreachable({ stale: true }) : t.err ? P.err({ title: `Cannot list ${t.key}'s captures again`, why: t.err, actions: P.btn('Try again', { data: { af: 'refresh' } }) }) : '';
    root.classList.toggle('af-stale', !!t.err);
    CB.pane.busy(root, !!t.ask && !!t.listing);
    if (view === 'gallery') drawGallery(t); else if (view === 'report') drawReport(t); else drawCriteria(t);
    syncViewer(t);
  }

  function sandboxOf(key) {
    const d = CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null, tk = d && list(d.tickets).find(x => x && x.key === key);
    return tk && typeof envutil !== 'undefined' ? envutil.sandboxEnv(tk) : null;
  }

  // downOf says a ticket's last call never reached Workbench (no answer at all), which reads the same
  // in every pane (paneutil.unreachable)
  const downOf = t => !!t.down || P.unreached(t.err);

  // stateHTML is what the tab shows instead of the pane, '' once a listing has something: the first
  // load as skeleton rows, a failure as an error, nothing yet as the empty state that teaches.
  // qaWait is a first read on the one loading contract (paneutil.loading), what the read it waits on
  const qaWait = what => P.loading({ rows: 4, waited: CB.pane.waiting(`qa ${what}`, () => { if (shown()) render(); }).waited() });
  function stateHTML(t) {
    if (!t) {
      const waiting = !CB.dash || !CB.dash.data() || (CB.ws && typeof CB.ws.askKnown === 'function' && !CB.ws.askKnown());
      if (!waiting) CB.pane.answered('qa ticket');
      return waiting ? P.head({ key: 'QA', ui: true, status: 'Finding the workspace\'s ticket', tone: 'prog' }) + qaWait('ticket')
        : P.empty({ title: 'No ticket here', rows: [{ icon: 'bot', text: 'Captures belong to a ticket\'s QA: this workspace has no ticket' }] });
    }
    CB.pane.answered('qa ticket');
    if (t.listing || t.err || t.off) CB.pane.answered(`qa ${t.key}`);
    if (t.off) return P.empty({ title: 'QA is off here', foot: sentence(t.off) });
    if (!t.listing && t.err && downOf(t)) return P.head({ key: 'QA', ui: true, chip: t.key }) + P.unreachable();
    if (!t.listing && t.err) return P.head({ key: 'QA', ui: true, chip: t.key }) + P.err({ title: `Cannot list ${t.key}'s captures`, why: t.err, actions: P.btn('Try again', { data: { af: 'refresh' } }) });
    const docs = wbprofile.get().spaceDocsFolder;
    if (!t.listing) {
      return P.head({ key: 'QA', ui: true, chip: t.key, status: 'Reading the captures', tone: 'prog' }) + qaWait(t.key);
    }
    if (U.toolOf(t.listing).on) return '';
    return P.empty({ title: 'No QA yet', rows: [{ icon: 'bot', text: 'The agent runs QA after the build gate' }, { icon: 'image', text: 'Captures land here as they are taken' }, { key: '↵', text: 'Opens a capture in this pane' }],
      foot: `Each criterion gets a verdict with the captures that prove it. The report is ${docs}/${t.key}-qa-<N>.md; captures are saved in ${U.shortPath(U.savedIn(t.listing))}.` });
  }

  // headHTML is the pane head and the line under it: the newest run (its menu picks the run whose
  // captures show), "independent" while its worker wrote none of the code (its env is the Report's),
  // one state word and how fresh it is; then, while the run is live, the
  // outcome bar with its label line, else the progress bar and "N of M pass".
  function headHTML(t) {
    const m = modelOf(t), rows = critRows(t), n = rows.length, by = k => rows.filter(r => CRIT_ST[r.state] === k).length, run = runOf(t);
    const fresh = m.newest ? m.newest.modified : m.handoff ? m.handoff.modified : '';
    const right = t.err && t.readAt ? P.age(P.when(t.readAt), { stale: true, tip: 'The last listing that was read' }) : P.age(P.when(fresh), { tip: P.whenTip(fresh) });
    const head = P.head({ key: m.newest ? m.newest.label : m.handoff ? 'Hand-off' : 'Captures', ui: true, menu: m.rounds.rounds.length > 0, act: 'run', tip: 'Which QA run\'s captures show',
      chip: U.independentOf(m.newest && m.newest.q, { live: !!run.live }) ? 'independent' : '', status: run.status, tone: run.tone, right });
    if (!n) return head;
    if (run.live) return head + P.tally(TALLY.map(([k, word]) => [k, by(k), word]));
    return head + staleHTML(t, m) + `<div class="pa-meta">${P.seg(rows.map(r => ({ id: r.id, state: CRIT_ST[r.state], tip: `${r.id} · ${wordOf(r) || 'pass'}` })), 'data-af-crit')}<span class="qa-tally" title="${esc(run.tallyTip || run.tally)}">${esc(run.tally)}</span></div>`;
  }

  // staleHTML is the one line under the head while the newest run is older than the code: the round
  // that changed it since, and Run QA again, which opens the agent's message box holding the ask.
  function staleHTML(t, m) {
    const stale = m.newest ? U.staleOf(m.newest.modified, (reviewOf(t) || {}).rounds) : null;
    if (!stale) return '';
    return P.note(`<b>Older than the code</b> · round ${stale.round} changed it after this run`, P.btn('Run QA again', { data: { af: 'rerun' }, tip: 'Opens the message box of the agent with the ask written: you send it' })).replace('class="pa-note"', 'class="pa-note qa-stale"');
  }
  function rerun(t) {
    const space = spaceOf(t.key);
    if (!space || !CB.wsHeader || !CB.wsHeader.message || !CB.wsHeader.message(space, U.rerunText(t.key))) toast(`Ask the agent of ${t.key} to run QA again: its workspace is not open here`, 6000);
  }

  // the collapsed line (pa-scale): "QA 2 · 4/4 pass"
  if (CB.pane && CB.pane.summary) CB.pane.summary(TAB, () => {
    const t = here();
    if (!t || !t.listing) return '';
    const m = modelOf(t), sp = splitOf(t), rows = (sp.known && sp.criteria.length ? sp.criteria : critRows(t)).filter(r => !isDropped(r)), run = runOf(t), q = m.newest && m.newest.q;
    return U.summaryLine({ run: m.newest ? m.newest.label : '', pass: rows.filter(r => CRIT_ST[r.state] === 'ok').length, fail: rows.filter(r => CRIT_ST[r.state] === 'fail').length, total: rows.length, live: !!run.live, verdict: q && (q.said || q.ok || q.ended) ? run.status : '' });
  });

  function tabsHTML(t, view) {
    const n = list(t.listing.artifacts).length;
    return P.tabs([{ id: 'criteria', label: 'Criteria', count: critCount(splitOf(t)) || '', on: view === 'criteria', tip: 'The evidence by criterion' },
      { id: 'gallery', label: 'Captures', count: n ? `${n.toLocaleString()}${t.listing.more ? '+' : ''}` : '', on: view === 'gallery', tip: 'Every capture, by QA run' },
      { id: 'report', label: 'Report', on: view === 'report', tip: 'The QA report, or the hand-off' }], { attr: 'data-af-view', label: 'QA' });
  }

  // warnHTML are the notices over a list: what the listing left out or could not read, and the
  // comments on captures gone from the folders.
  function warnHTML(t) {
    const l = t.listing, out = [], skipped = list(l.skipped);
    if (skipped.length) out.push(P.note(`<span title="${esc(U.skippedTip(l))}">${esc(plural(skipped.length, 'file'))} named for ${esc(t.key)} ${skipped.length === 1 ? 'is' : 'are'} not shown</span>`));
    for (const u of list(l.unreadable)) { const at = u.indexOf(': '); out.push(P.note(`Cannot read ${esc(U.shortPath(at > 0 ? u.slice(0, at) : u))}${at > 0 ? ': ' + esc(u.slice(at + 2)) : ''}`)); }
    if (l.more) out.push(P.note(`Showing the newest ${list(l.artifacts).length.toLocaleString()} captures`));
    const gone = goneOf(t), lost = mediaOf(t).filter(c => c.status !== 'resolved' && gone.has(c.media.name)).length;
    if (gone.size) out.push(P.note(`<span title="${esc(`${[...gone.keys()].join(', ')}: their comments go with every round, outdated, until resolved`)}">${esc(plural(lost, 'comment'))} on ${esc(plural(gone.size, 'capture'))} no longer listed</span>`, P.btn('Show', { quiet: true, data: { af: 'gone' } })));
    return out.join('');
  }

  // showGone shows the captures gone from the folders in the list, the first one picked.
  function showGone(t) {
    const first = [...goneOf(t).keys()].sort()[0];
    if (!first) return;
    t.only = '';
    if (viewOf(t) !== 'gallery') setView(t, 'gallery');
    if (!t.gallery || !t.gallery.order.includes(first)) setFilters(t, U.DEFAULT_FILTERS);
    select(t, first, { focus: true });
  }

  // ---- Criteria: a row per criterion, opening in place on its evidence and the captures that prove it

  function drawCriteria(t) {
    const m = modelOf(t), body = $('.af-body', pane), rows = critRows(t), counts = countsOf(t), top = body.scrollTop;
    ensureGallery(t);
    if (!rows.length) {
      body.innerHTML = P.empty({ title: 'No criteria yet', rows: [{ icon: 'bot', text: 'The QA report lists each criterion with its verdict' }, { icon: 'image', text: 'Captures shows what was taken so far' }, { key: ']', text: 'Next tab' }] });
      return;
    }
    if (t.crit && !rows.some(r => r.id === t.crit)) t.crit = '';
    const beside = evOn(t), picked = beside ? t.crit || rows[0].id : '';
    const cited = new Set(rows.flatMap(r => r.captures));
    // the Ticket's criteria first, under the ids it shows them by, then the gate items, each under a
    // head of its own while there are gate items
    const sp = splitOf(t), ids = sp.known ? sp.criteria.map(r => r.shown) : [];
    const rowHTML = r => {
      const open = !beside && t.crit === r.id, cm = r.captures.reduce((s, n) => s + ((counts.get(n) || {}).open || 0), 0), word = wordOf(r);
      const ev = word && r.state !== 'unverified' ? esc(word) : `${word ? esc(word) : ''}${P.cmt(cm)}${P.count('image', r.captures.length)}`;
      const shots = r.captures.slice(0, 4).map(n => { const a = m.byName.get(n), ph = PHASE_TAG[U.parseName(n, t.key).phase] || ''; return `<button class="qa-shot" data-af-open="${esc(n)}" title="Open ${esc(n)}" aria-label="Open ${esc(n)}">${thumbHTML(a)}${ph ? `<span class="lbl">${ph}</span>` : ''}</button>`; }).join('');
      const first = r.captures[0], detail = `${r.evidence ? `<p>${esc(r.evidence)}</p>` : ''}${shots ? `<div class="qa-shots">${shots}</div>` : ''}`
        // Compare stands, off with why where there is no pair (w127d)
        + `<div class="tp-btns">${first && pairOf(t, first) ? P.btn('Compare', { key: 'C', data: { 'af-open': first, cmp: '1' }, tip: 'The before beside the after' })
          : P.btn('Compare', { data: { 'af-open': first || '', cmp: '1' }, disabled: true, tip: first ? 'Its capture has no before/after pair' : 'No capture cited' })}`
        + `${r.captures.length > 4 ? `<span class="pa-q">+${r.captures.length - 4} more in Captures</span>` : ''}${!first ? '<span class="pa-q">No capture cited</span>' : ''}</div>`;
      const shown = r.shown || r.id, tp = typeof ticketpaneutil !== 'undefined' ? ticketpaneutil : null;
      const own = tp ? tp.leadRef(r.title, [...ids, r.id, shown]).words : r.title, title = U.critTitle([own, r.named, r.evidence]);
      return P.row({ id: r.id, st: CRIT_ST[r.state] || 'open', label: shown, html: title ? U.inlineCode(title, esc) : '<span class="pa-q">(no text)</span>', ev, evTone: { fail: 'fail', partial: 'fail', running: 'run' }[r.state] || '', open, detail: beside ? '' : detail, tip: shown !== r.id ? `${shown} · ${r.id} in this report` : `${r.id} · ${r.text || word || ''}`, cls: `af-critrow${picked === r.id ? ' qa-pick' : ''}` });
    };
    const html = sp.known && sp.checks.length
      ? (sp.criteria.length ? P.sectionHead('Criteria', critCount({ ...sp, checks: [] })) + sp.criteria.map(rowHTML).join('') : '') + P.sectionHead('Checks', sp.checks.length) + sp.checks.map(rowHTML).join('')
      : (sp.known ? sp.criteria : rows).map(rowHTML).join('');
    drawEvidence(t, beside ? rows.find(r => r.id === picked) : null);
    const sb = sandboxOf(t.key), waits = U.signInRows(rows);
    const notes = (sb ? P.note(`<b>${esc(sb.title)}</b> ${esc(sb.status)}${sb.url ? ` · ${esc(sb.url.replace(/^https?:\/\//, ''))}` : ''}`, P.btn('Logins and builds', { quiet: true, data: { af: 'env' }, tip: 'The Env pane: its logins and builds' })) : '')
      + (waits.length ? P.note(`<b>${esc(waits.map(r => r.id).join(', '))}</b> need${waits.length === 1 ? 's' : ''} a real sign-in on the dev env`, P.btn('Dev env queue', { quiet: true, data: { af: 'env' }, tip: 'The dev env queue and its wait' })) : '');
    const rest = U.uncitedOf(t.gallery.order, cited, m.rounds.of, m.newest ? `qa-${m.newest.round}` : '').filter(n => m.byName.has(n));
    const extra = rest.length ? P.sectionHead('Not cited by a criterion', rest.length) + rest.map(n => rowOf(t, { a: m.byName.get(n), name: n, p: U.parseName(n, t.key) }, counts)).join('') : '';
    body.style.setProperty('--qa-idw', `${U.idWidth([...sp.criteria.map(r => r.shown || r.id), ...sp.checks.map(r => r.id)])}ch`);
    body.innerHTML = `${warnHTML(t)}${html}${notes}${extra}`;
    body.scrollTop = top;
    select(t, t.sel, { scroll: false });
    markShown(t);
  }

  // drawEvidence is the column beside the list (evOn): the picked criterion whole, its verdict in
  // the report's words and its evidence; null takes the column away.
  function drawEvidence(t, r) {
    const root = $('.qa', pane);
    if (!root) return;
    let col = $(':scope > .qa-ev', root);
    root.classList.toggle('qa-evs', !!r);
    if (!r) { if (col) col.remove(); return; }
    if (!col) { col = document.createElement('div'); col.className = 'qa-ev'; col.setAttribute('aria-live', 'polite'); root.append(col); }
    const word = r.text || wordOf(r) || 'not yet';
    col.innerHTML = `<div class="qa-ev-h">${P.glyph(CRIT_ST[r.state] || 'open', '')}<b>${esc(r.id)}</b><span class="m">${esc(word)}</span></div><p class="qa-ev-t">${U.inlineCode(r.title, esc)}</p>`
      + `${P.sectionHead('Evidence')}${r.evidence ? `<p class="qa-ev-p">${U.inlineCode(r.evidence, esc)}</p>` : '<p class="qa-ev-p pa-q">The report gives none for this criterion.</p>'}`
      + `<div class="tp-btns">${P.btn('Show in Report', { quiet: true, data: { 'af-view': 'report' }, tip: 'The QA report this row is from' })}</div>`;
  }

  // openCrit opens a criterion's row in place, closing the one open; beside the list, its first
  // capture shows, or with none to show its evidence does (the row picked, never unpicked).
  function openCrit(t, id, { focus = true } = {}) {
    t.crit = t.crit === id && !evOn(t) ? '' : id;
    drawCriteria(t);
    const row = t.crit && pane.querySelector(`.af-critrow[data-id="${CSS.escape(t.crit)}"]`), r = critRows(t).find(x => x.id === t.crit);
    if (row && focus) { row.querySelector('.tp-cr').focus({ preventScroll: true }); row.scrollIntoView({ block: 'nearest' }); }
    else if (focus) { const was = pane.querySelector(`.af-critrow[data-id="${CSS.escape(id)}"] .tp-cr`); if (was) was.focus({ preventScroll: true }); }
    if (r && r.captures[0] && lb && splitOn(t)) lb.show(r.captures[0]);
  }

  // ---- Captures: one line per capture, or per state taken before and after

  function galleryShell() {
    return '<div class="qa-bar"></div><div class="tp-body af-body" tabindex="-1"></div>';
  }

  // chipOn is the filter chip in use: Pairs, Video, Commented, else All.
  const chipOn = t => (t.only === 'video' ? 'video' : t.filters.phase === U.PAIRS ? 'pairs' : t.filters.comments ? 'commented' : 'all');

  // syncBar draws the toolbar: the four filter chips with their counts, and the search field, kept
  // while it has the keyboard so the caret stays.
  function syncBar(t, g, all) {
    const box = $('.qa-bar', pane), on = chipOn(t), field = box.querySelector('[data-pa="search-field"]');
    const kinds = list(t.listing.artifacts).filter(a => a.kind !== KINDS.image).length, pairs = pairsOf({ gallery: all }).length;
    const sig = JSON.stringify([on, all.order.length, pairs, kinds, all.commented, t.filters.round]);
    if (field && document.activeElement === field) { box._sig = ''; return; }
    if (box._sig === sig && field && field.value === t.filters.text) return;
    box._sig = sig;
    box.innerHTML = P.bar({ attr: 'data-af-fc', search: { placeholder: 'Filter by state', label: 'Filter by state or file name', value: t.filters.text },
      chips: [{ id: 'all', label: 'All', count: all.order.length, on: on === 'all' }, { id: 'pairs', label: 'Pairs', count: pairs, on: on === 'pairs', tip: 'Only the states captured before and after' },
        { id: 'video', label: 'Video', count: kinds, on: on === 'video', tip: 'Only the recordings' }, { id: 'commented', label: 'Commented', count: all.commented, on: on === 'commented', tip: 'Only the captures with open comments' }] });
  }

  function setChip(t, id) {
    t.only = id === 'video' ? 'video' : '';
    setFilters(t, { phase: id === 'pairs' ? U.PAIRS : 'all', comments: id === 'commented' });
  }

  function setFilters(t, patch) {
    t.filters = U.cleanFilters({ ...t.filters, ...patch });
    session.set('af.filters.' + t.key, t.filters);
    if (viewOf(t) === 'gallery') drawGallery(t, { top: true }); else { t.gallery = null; setView(t, 'gallery'); }
  }

  const sizeOf = a => natural.get(a.url) || (a.width && a.height ? { w: a.width, h: a.height } : null);
  // thumbOf is the address a capture's tile loads: its thumbnail at the smallest edge covering the
  // box it shows in (room) on this screen, the capture itself where the server makes none.
  function thumbOf(a, room) {
    if (!a.thumbs) return a.url;
    const s = sizeOf(a) || { w: 16, h: 10 }, k = Math.min(room.w / s.w, room.h / s.h);
    return `${a.url}&thumb=${U.thumbEdge(Math.max(s.w, s.h) * k * (devicePixelRatio || 1))}`;
  }

  // mediaHTML is a capture shown small: its thumbnail (a GIF's first frame, played on a hover), a WebP
  // image itself, a video at its first frame, never played by itself.
  function mediaHTML(a, src) {
    if (a.kind === KINDS.video) return `<video preload="metadata" muted playsinline src="${esc(a.url)}#t=0.1" data-af-media></video>`;
    return `<img alt="" loading="lazy" decoding="async" src="${esc(src)}" data-af-media>`;
  }

  // dotsHTML are the pins of a capture's comments over its image, at their spots (a box's top left).
  const dotsHTML = pins => list(pins).map(p => `<span class="af-dot" data-st="${p.st}" style="left:${p.c.media.x * 100}%;top:${p.c.media.y * 100}%">${p.n}</span>`).join('');

  // commentWords words a capture's open comments: "1 draft comment", "2 comments".
  const commentWords = c => plural(c.open, c.drafts === c.open ? 'draft comment' : 'comment');

  const PHASE_TAG = { before: 'Before', after: 'After' };

  // thumbHTML is a capture shown small, at its own shape: its thumbnail, a video at its first frame.
  function thumbHTML(a) {
    const s = sizeOf(a) || { w: 16, h: 10 };
    return `<span class="pa-th" data-kind="${esc(a.kind)}" style="--pa-w:${s.w};--pa-h:${s.h}">${mediaHTML(a, thumbOf(a, { w: 104, h: 76 }))}</span>`;
  }

  const ridsHTML = cites => (list(cites).length ? `<span class="pa-rid">${esc(cites.map(c => c.id).join(' '))}</span>` : '');
  const KIND_WORD = { video: 'Video', animation: 'GIF' };
  // goneWords says where a capture gone from disk was: "Gone from /tmp" (U.goneFrom). The redesign
  // dropped it while its rows and the annotated copy's label still said it, and a gallery with one gone
  // capture threw and drew nothing (w129h).
  const goneWords = a => U.goneFrom(a.path);

  // rowOf is a capture's line: its thumb, its state's name, then its kind, phase and the criteria
  // citing it; pairHTML a state's line, its before beside its after.
  function rowOf(t, it, counts, section = '') {
    const a = it.a, p = it.p, m = modelOf(t), c = a.gone ? { open: U.pinsOf(mediaOf(t), a.name).length } : counts.get(a.name);
    const meta = [KIND_WORD[a.kind], PHASE_TAG[p.phase] || capital(p.lead || ''), it.roundLabel && it.round !== section ? it.roundLabel : '', a.gone ? goneWords(a) : ''].filter(Boolean).map(esc).join(' · ');
    return P.mediaRow({ thumbs: thumbHTML(a), one: true, name: p.label || a.name, meta: `<span>${meta || esc(U.typeLabel(p.ext))}</span>${ridsHTML(m.cites.get(a.name))}`, comments: c && c.open, sel: t.sel === a.name,
      data: { name: a.name, kind: a.kind }, cls: 'af-tile', tip: a.name });
  }

  function pairHTML(t, row, counts) {
    const n = [row.before, row.after].reduce((s, x) => s + ((counts.get(x.name) || {}).open || 0), 0);
    return P.mediaRow({ thumbs: thumbHTML(row.before.a) + thumbHTML(row.after.a), name: row.state || row.after.name, meta: `<span>Before and after${row.variant ? ` · ${esc(row.variant)}` : ''}</span>${ridsHTML(row.cites)}`, comments: n,
      sel: t.sel === row.after.name || t.sel === row.before.name, data: { name: row.after.name, mate: row.before.name, kind: row.after.a.kind, pair: '1' }, cls: 'af-tile af-pair', tip: `${row.before.name}\n${row.after.name}` });
  }

  function sectionHTML(t, s, counts) {
    const r = s.round;
    return `<section class="af-sec" data-round="${esc(r.id)}">${P.sectionHead(r.label, s.n, r.sub ? `<span class="tp-link" title="${esc([r.sub, r.at ? fullTime(r.at) : ''].filter(Boolean).join(' · '))}">${esc(r.sub)}</span>` : '')}`
      + s.groups.map(g => (g.rows ? g.rows.map(row => pairHTML(t, row, counts)).join('') : g.items.map(it => rowOf(t, it, counts, r.id)).join(''))).join('') + '</section>';
  }

  function emptyGalleryHTML(t, g) {
    if (!list(t.listing.artifacts).length) {
      return P.empty({ title: 'No captures yet', rows: [{ icon: 'image', text: 'Captures land here as they are taken' }, { icon: 'bot', text: `The ${modelOf(t).newest ? 'QA report' : 'hand-off'} shows in Report` }],
        foot: `The ticket session saves them in ${U.shortPath(U.savedIn(t.listing))} as ${t.key.toLowerCase()}_before_<state>.png and …_after_<state>.png.` });
    }
    return P.empty({ title: 'No captures match', rows: [{ icon: 'filter', text: t.only === 'video' ? 'No recording among these captures' : g.why || 'Nothing matches these filters' }], action: P.btn('Clear filters', { key: 'Esc', data: { af: 'clear' } }) });
  }

  // onlyKinds keeps the recordings of a gallery (the Video chip), its order with them.
  function onlyKinds(g) {
    const keep = it => it.a.kind !== KINDS.image;
    const sections = g.sections.map(s => { const groups = s.groups.map(x => (x.rows ? { ...x, rows: x.rows.filter(r => keep(r.after) || keep(r.before)) } : { ...x, items: x.items.filter(keep) })).filter(x => (x.rows || x.items).length);
      return { ...s, groups, n: groups.reduce((n, x) => n + (x.rows ? x.rows.length * 2 : x.items.length), 0) }; }).filter(s => s.groups.length);
    const names = new Set(sections.flatMap(s => s.groups.flatMap(x => (x.rows ? x.rows.flatMap(r => [r.before.name, r.after.name]) : x.items.map(it => it.name)))));
    return { ...g, sections, order: g.order.filter(n => names.has(n)) };
  }

  const galleryArgs = (t, filters) => ({ rounds: modelOf(t).rounds, filters, counts: countsOf(t), cites: modelOf(t).cites, gone: [...goneOf(t).values()] });
  // ensureGallery is the gallery of the filters, which the viewer steps through, made when no list of
  // captures was drawn yet.
  function ensureGallery(t) {
    if (!t.gallery) { const g = U.galleryOf(t.listing, galleryArgs(t, t.filters)); t.gallery = t.only === 'video' ? onlyKinds(g) : g; }
    return t.gallery;
  }

  // drawGallery draws the captures of the filters (artifactsutil.galleryOf) as lines by QA run, the
  // list scrolled where it was and the selection kept by name; a filter of a round no longer there is
  // dropped first; top scrolls to the top.
  function drawGallery(t, { top = false } = {}) {
    const m = modelOf(t), body = $('.af-body', pane), counts = countsOf(t);
    const filters = U.cleanFilters(t.filters, m.rounds.rounds.map(r => r.id));
    if (filters.round !== t.filters.round) { t.filters = filters; session.set('af.filters.' + t.key, filters); }
    const base = U.galleryOf(t.listing, galleryArgs(t, t.filters)), g = t.gallery = t.only === 'video' ? onlyKinds(base) : base;
    syncBar(t, g, U.galleryOf(t.listing, galleryArgs(t, { ...U.DEFAULT_FILTERS, round: t.filters.round })));
    const html = warnHTML(t) + (g.sections.length ? g.sections.map(s => sectionHTML(t, s, counts)).join('') : emptyGalleryHTML(t, g));
    const sig = hash(html), focused = body.contains(document.activeElement) && document.activeElement.dataset ? document.activeElement.dataset.name : '';
    if (top || body._sig !== sig) {
      // a run picked anew fades the captures in; captures arriving in the same run come in, the
      // others moving to make room; the body's first draw does neither
      const scroll = top ? 0 : body.scrollTop, drawn = body._sig !== undefined, draw = () => { body.innerHTML = html; body.scrollTop = scroll; };
      body._sig = sig;
      if (drawn && top) { draw(); CB.motion.enter(body, { dy: 0, grow: false }); }
      else if (drawn) CB.motion.move(body, draw, el => el.dataset.name || '', { selector: '.af-tile[data-name]' });
      else { draw(); body.setAttribute('data-mo', ''); }
    }
    select(t, t.sel && g.order.includes(t.sel) ? t.sel : '', { focus: !!focused, scroll: false });
  }

  // rowsOf are the lines of captures drawn; lineOf the one a capture is on (a pair's holds both).
  const rowsOf = () => [...pane.querySelectorAll('.af-body .af-tile')];
  const lineOf = name => rowsOf().find(el => el.dataset.name === name || el.dataset.mate === name) || null;

  // select makes a capture the list's selection: its line picked, the one the keyboard reaches; with
  // a capture showing beside the list, that capture shows.
  function select(t, name, { focus = false, scroll = true, show = false } = {}) {
    t.sel = name;
    const rows = rowsOf(), first = name ? lineOf(name) : null;
    for (const el of rows) { el.classList.toggle('sel', el === first); el.tabIndex = el === first ? 0 : -1; }
    if (!first && rows[0]) rows[0].tabIndex = 0;
    if (first && scroll) reveal(first, $('.af-body', pane));
    if (first && focus) first.focus({ preventScroll: true });
    if (show && name && lb && lb.name !== name && splitOn(t)) lb.show(name);
  }

  // markShown marks, in Criteria, the criterion whose capture shows beside the list (fill + hairline,
  // pa-picked): the one open if it cites it, else the first that does. Captures marks its own line (select).
  function markShown(t) {
    for (const el of pane.querySelectorAll('.af-critrow.pa-picked')) el.classList.remove('pa-picked');
    if (!lb || lb.t !== t || !splitOn(t) || viewOf(t) !== 'criteria') return;
    const rows = critRows(t), r = rows.find(x => x.id === t.crit && x.captures.includes(lb.name)) || rows.find(x => x.captures.includes(lb.name));
    const el = r && pane.querySelector(`.af-critrow[data-id="${CSS.escape(r.id)}"]`);
    if (el) el.classList.add('pa-picked');
  }

  // step moves the selection over the lines: the next, the previous, the first, the last, a page.
  function step(t, how) {
    const rows = rowsOf(), body = $('.af-body', pane), cur = rows.findIndex(el => el.classList.contains('sel'));
    if (!rows.length) return;
    const page = Math.max(1, Math.floor(body.clientHeight / 48) - 1);
    const at = how === 'pageDown' ? Math.min(rows.length - 1, Math.max(0, cur) + page) : how === 'pageUp' ? Math.max(0, cur - page) : P.move(rows.length, cur, { up: 'prev', down: 'next' }[how] || how);
    select(t, rows[at].dataset.name, { focus: true, show: true });
  }

  // pairOf is the before and the after a capture compares as: the gallery's pair row holding it.
  function pairOf(t, name) {
    for (const s of (t.gallery || {}).sections || []) for (const g of s.groups) for (const row of g.rows || []) if (row.after.name === name || row.before.name === name) return row;
    const m = modelOf(t), a = m.byName.get(name);
    if (!a) return null;
    const p = U.parseName(name, t.key);
    if (!p.pair) return null;
    const mates = list(t.listing.artifacts).filter(x => x.name !== name && U.parseName(x.name, t.key).pair === p.pair);
    const other = mates.find(x => U.parseName(x.name, t.key).phase !== p.phase);
    if (!other) return null;
    const it = x => ({ a: x, name: x.name, p: U.parseName(x.name, t.key) });
    return p.phase === 'after' ? { state: p.label, after: it(a), before: it(other) } : { state: p.label, after: it(other), before: it(a) };
  }

  // pairsOf are the gallery's pair rows, in its order: what compare steps through.
  const pairsOf = t => ((t.gallery || {}).sections || []).flatMap(s => s.groups.flatMap(g => g.rows || []));

  // ---- the Report

  function reportShell() {
    return '<div class="qa-sum"></div><div class="af-src"></div><div class="af-report" tabindex="-1"></div>';
  }

  // docOf is the report the Report shows: the one picked while its file is listed, else the one a box
  // being written keeps shown (t.pin), else the one such a box was on as a newer report came (t.kept,
  // until Show of the newer one), else the newest QA report, else the hand-off.
  function docOf(t, m) {
    const named = name => (name === 'handoff' || (m.handoff && m.handoff.name === name) ? m.handoff : m.reports.find(r => r.name === name));
    return named(t.report) || (t.pin && named(t.pin)) || (t.kept && named(t.kept)) || m.newest || m.handoff;
  }

  // reportDocs are the Report's documents as its picker lists them, for the comments on them.
  const reportDocs = m => [...m.reports.map(r => ({ name: r.name, role: 'qa', run: r.round, label: r.label })),
    ...(m.handoff ? [{ name: m.handoff.name, role: 'handoff', run: 0, label: 'the hand-off' }] : [])];

  // sumHTML is the Report's lead rows: who ran it, when and for how long, and where. The verdict and
  // the tally are the head's, said once (Rule 0.8).
  function sumHTML(t, m, doc) {
    if (!doc) return '';
    const st = U.qaStageOf(t.listing), q = doc.kind === 'qa' ? doc.q : null;
    const worker = q && q.worker ? P.kv('Worker', `<span title="${esc(q.worker)}">${U.independentOf(q) ? 'independent · wrote none of the code' : esc(q.worker)}</span>`) : '';
    const ms = q ? U.tookMs(q.started, q.finished) : -1, took = ms < 0 ? '' : `took ${P.took(ms) || 'under a minute'}`;
    const ran = P.kv('Ran', `<span title="${esc(P.whenTip(doc.modified))}">${esc(P.when(doc.modified))}${took ? ` · ${esc(took)}` : ''}</span>`);
    const env = st.env && doc.kind === 'qa' && m.newest && doc.name === m.newest.name ? P.kv('Env', `<span title="${esc(st.env)}">${esc(st.env)}</span>`) : '';
    return worker + ran + env;
  }

  function drawReport(t) {
    const m = modelOf(t), doc = docOf(t, m), body = $('.af-report', pane);
    $('.qa-sum', pane).innerHTML = sumHTML(t, m, doc);
    if (!doc) {
      $('.af-src', pane).innerHTML = '';
      const docs = esc(wbprofile.get().spaceDocsFolder);
      body.innerHTML = `<div class="af-empty">No QA report or hand-off for ${esc(t.key)} yet. Each QA run's report is <code>${docs}/${esc(t.key)}-qa-&lt;N&gt;.md</code>; the hand-off, written once the work is ready for you, <code>${docs}/${esc(t.key)}-review.md</code>.</div>`;
      body._doc = '';
      return;
    }
    // a capture taken again under its name keeps the listing's length, but not its text
    const sig = `${doc.name}\n${t.seq}`;
    // a selection in the report, or a box with the focus or typed text, holds back a new version of it
    const held = !!body._doc && body._docName === doc.name && body._doc !== sig && !forceReport && dc.holds();
    drawSrc(t, m, doc, held);
    if (held) { dc.held(true); return; }
    if (body._doc !== sig) {
      const scroll = body._docName === doc.name ? body.scrollTop : 0;
      dc.before();
      reportInto(body, t, m, doc);
      body._doc = sig;
      body._docName = doc.name;
      body._md = String(doc.markdown || '');
      body._seen = seenOf(t, m);
      dc.held(false);
      dc.decorate();
      body.scrollTop = scroll;
    } else { syncBadges(body, t); dc.decorate(); }
  }

  // seenOf is what the Report drew a report beside: the QA reports listed, the hand-off's version and
  // the captures' (heldText).
  const seenOf = (t, m) => ({ reports: new Set(m.reports.map(r => r.name)), handoff: m.handoff ? String(m.handoff.modified) : '',
    captures: new Map(list(t.listing.artifacts).map(a => [a.name, `${a.modified}|${a.size}`])) });

  // heldText says what changed since the report shown was drawn while its re-render is held: the
  // report itself, changed on disk, else what came beside it, which its strips and notes show once
  // drawn again: a newer report, the hand-off changed, captures saved or taken again.
  function heldText(t, m, doc, body) {
    if (String(doc.markdown || '') !== body._md || !body._seen) return 'changed on disk';
    const seen = body._seen, parts = [], fresh = m.reports.filter(r => !seen.reports.has(r.name)).map(r => r.label);
    if (fresh.length) parts.push(`${fresh.length > 1 ? `${fresh.slice(0, -1).join(', ')} and ${fresh[fresh.length - 1]} are` : `${fresh[0]} is`} out`);
    if (doc.kind !== 'handoff' && m.handoff && String(m.handoff.modified) !== seen.handoff) parts.push('the hand-off changed');
    const captures = list(t.listing.artifacts).filter(a => seen.captures.get(a.name) !== `${a.modified}|${a.size}`).length;
    if (captures) parts.push(`${plural(captures, 'capture')} saved`);
    return parts.join(' · ') || 'the captures changed';
  }

  // drawSrc is the Report's source line: the report picked, its file, while its re-render is held
  // (held) that it changed on disk or what came beside it, with Show, or that a newer QA report came
  // while a box kept this one (t.kept), with Show, the chip of its comments, why it is the hand-off,
  // and that only its start shows or it is not a QA report's shape.
  function drawSrc(t, m, doc, held) {
    const why = doc.kind === 'handoff' && !m.newest ? `No QA report is saved for ${t.key} yet: the verdicts and the evidence are the hand-off's.` : '';
    const malformed = doc.kind === 'qa' && !doc.q.ok;
    const what = doc.kind === 'qa' ? 'The QA report' : 'The hand-off', said = held ? heldText(t, m, doc, $('.af-report', pane)) : '';
    const newer = !held && !t.pin && t.kept === doc.name && m.newest && m.newest.name !== doc.name ? m.newest : null;
    // Show is one slot that stands: the held or the newest report's Show, else "Up to date" off (w127d)
    const show = (act, title) => `<button class="tbtn af-show" data-af="${act}" title="${esc(title)}">Show</button>`;
    const latest = !said && !newer ? '<button class="tbtn af-show" data-af="show-held" disabled title="The report shown is the latest">Up to date</button>' : '';
    $('.af-src', pane).innerHTML = `<button class="af-menu" data-af="doc" title="Which report to show: the QA reports, newest first, and the hand-off" aria-haspopup="menu" aria-expanded="false">Report <b>${esc(doc.label)}</b><span class="chev-d"></span></button>`
      + `<span class="af-file" title="${esc(fullTime(doc.modified))}">${esc(doc.name)}</span>`
      + (said ? `<span class="af-held">${esc(said)}</span>` + show('show-held', said === 'changed on disk' ? `${what} changed on disk since it was drawn: show the new version`
        : `${capital(said)} since it was drawn: draw it again with them`) : '')
      + (newer ? `<span class="af-held">${esc(newer.label)} is newer</span>` + show('newest', `Show ${newer.label}, the newest QA report, which came while you wrote a comment on this one`) : '')
      + latest + dc.chip() + (why ? `<span class="af-why">${esc(why)}</span>` : '')
      + (doc.truncated ? '<span class="af-warn">Only its first 256 KiB is shown</span>' : '') + (malformed ? '<span class="af-warn">This report does not follow the QA report\'s shape: shown as written</span>' : '');
  }

  // showHeld is Show: the new version of the report drawn now, the selection in it let go; a box with
  // typed text stays, under its passage found again or in the strip, with the keyboard and its caret
  // back, and is scrolled to.
  let forceReport = false;
  function showHeld(t) {
    const s = getSelection(), body = $('.af-report', pane);
    if (s && body && (body.contains(s.anchorNode) || body.contains(s.focusNode))) s.removeAllRanges();
    const back = dc.keep();
    forceReport = true;
    try { drawReport(t); } finally { forceReport = false; }
    requestAnimationFrame(back);
  }

  const badgeHTML = c => (c && c.open ? `<span class="af-badge${c.drafts ? ' draft' : ''}" title="${esc(commentWords(c))}">${ICON.talk}${c.open}</span>` : '');

  // syncBadges shows the comments of the figures of a Report already drawn as they are now.
  function syncBadges(root, t) {
    const counts = countsOf(t);
    for (const fig of root.querySelectorAll('.af-fig[data-name]')) {
      fig.querySelector('.af-badge')?.remove();
      fig.querySelector('.af-frame').insertAdjacentHTML('beforeend', badgeHTML(counts.get(fig.dataset.name)));
    }
  }

  const vchip = v => `<span class="vchip" data-v="${esc(v.verdict)}">${VICON[v.verdict] || ''}${esc(v.verdict === U.OTHER ? v.text || '—' : v.text)}</span>`;

  // figHTML is a capture in a strip of the Report: its frame tagged by phase, its state, its note.
  function figHTML(t, name, { small = false } = {}) {
    const m = modelOf(t), a = m.byName.get(name);
    if (!a) return '';
    const p = U.parseName(name, t.key), s = sizeOf(a) || { w: 16, h: 10 }, c = countsOf(t).get(name), note = small ? '' : m.notes.get(name) || '';
    const h = small ? 96 : 118, room = { w: small ? 96 : 132, h };
    return `<figure class="af-fig${small ? ' small' : ''}" data-name="${esc(name)}" data-kind="${esc(a.kind)}" tabindex="0" role="button" aria-label="${esc(`${PHASE_TAG[p.phase] || capital(p.lead || 'capture')}, ${p.label || name}`)}">`
      + `<div class="af-frame"><div class="af-fit" style="--af-iw:${s.w};--af-ih:${s.h}">${mediaHTML(a, thumbOf(a, room))}</div>`
      + `${PHASE_TAG[p.phase] ? `<span class="af-tag">${PHASE_TAG[p.phase]}</span>` : ''}${a.kind !== KINDS.image ? `<span class="af-play">${ICON.play}</span>` : ''}${badgeHTML(c)}</div>`
      + (small ? '' : `<figcaption title="${esc(name)}">${esc(p.label || name)}</figcaption>${note ? `<span class="note">${esc(note)}</span>` : ''}`) + '</figure>';
  }

  // stripHTML is the strip of the captures a block cites: the first STRIP_MAX, then "+N more", which
  // opens the Gallery on them.
  function stripHTML(t, names, { small = false } = {}) {
    if (!names.length) return '';
    const shown = names.slice(0, STRIP_MAX), more = names.length - shown.length;
    const prefix = names.reduce((p, n) => { let i = 0; while (i < p.length && p[i] === n[i]) i++; return p.slice(0, i); });
    return `<div class="af-strip" data-derived>${shown.map(n => figHTML(t, n, { small })).join('')}`
      + `${more ? `<button class="af-more" data-af="more" data-prefix="${esc(prefix)}" title="Show them all in the Gallery">+${more.toLocaleString()} more</button>` : ''}</div>`;
  }

  // reportInto renders a report's Markdown into node as the ticket drawer renders documents (its
  // sanitizer, the classes it may not borrow dropped, web links in a new tab, other links inert, code
  // coloured, diagrams drawn), but nothing of it ever loads: while the fragment is inert, an image
  // naming a listed capture becomes the text of its address, so its block cites it, and any other its
  // alt text; and a diagram whose source could load something (artifactsutil.plainDiagram), as
  // Mermaid draws an image a node or a label names, shows as its source. Then it is enhanced in place:
  // a QA report's head and build, the stat tiles, criteria tables as rows, a list naming a capture an
  // item as one strip of them with their notes (an item naming none, a capture no folder has now,
  // staying a list under it), a strip after every other block that cites captures, and a hand-off's QA
  // sections first. A QA report that does not parse only gets its strips. It renders with lines, for
  // the comments on the report: every part a person reads keeps its source lines, the parts it
  // rebuilds stamped with them, and what Workbench draws (tiles, counts, strips) is marked derived.
  function reportInto(node, t, m, doc) {
    const frag = dropForeignClasses(sanitizeMarkdownHTML(renderMarkdownDoc(String(doc.markdown || ''), { lines: true })));
    for (const img of frag.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      img.replaceWith(U.refsIn(src, m.names, t.key).length ? src : img.getAttribute('alt') || '');
    }
    for (const block of frag.querySelectorAll('.mermaid-block')) {
      const src = (block.querySelector('.mermaid-src') || block).textContent;
      if (U.plainDiagram(src)) continue;
      const pre = document.createElement('pre'), why = document.createElement('div');
      pre.className = 'af-diagram-src';
      pre.textContent = src;
      if (block.dataset.line) { pre.dataset.line = block.dataset.line; pre.dataset.end = block.dataset.end; pre.dataset.fence = ''; }
      why.className = 'af-diagram-why';
      why.dataset.derived = '';
      why.textContent = 'A diagram shown as its source: it holds markup, a web address or styling, and the Report loads nothing a report names. The ticket drawer draws it.';
      block.replaceWith(why, pre);
    }
    const refs = new Map();
    for (const el of frag.querySelectorAll('p, li, td, th')) {
      const own = [...el.childNodes].filter(n => !(n.nodeType === 1 && /^(UL|OL|TABLE|P)$/.test(n.tagName))).map(n => n.textContent).join(' ');
      const hrefs = [...el.querySelectorAll(':scope > a[href]')].map(a => a.getAttribute('href')).join(' ');
      const found = U.refsIn(`${own} ${hrefs}`, m.names, t.key);
      if (found.length) refs.set(el, found);
    }
    if (typeof highlightFence === 'function') for (const pre of frag.querySelectorAll('pre[data-lang]')) pre.innerHTML = highlightFence(pre.textContent, pre.dataset.lang);
    for (const a of frag.querySelectorAll('a')) {
      const href = a.getAttribute('href') || '';
      if (/^(https?:|mailto:)/i.test(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } else if (!href.startsWith('#')) { a.removeAttribute('href'); a.title = href || 'Not a link'; a.classList.add('af-nolink'); }
    }
    node.replaceChildren(frag);
    const used = new Set(), plain = doc.kind === 'qa' && !doc.q.ok;
    if (doc.kind === 'qa' && doc.q.ok) qaHead(node, t, doc);
    if (doc.kind === 'handoff') orderSections(node);
    if (!plain) noCriteria(node, m, doc);
    if (!plain) for (const table of node.querySelectorAll('table')) criteriaRows(table, t, m, used);
    for (const l of node.querySelectorAll('ul, ol')) {
      const items = [...l.children], named = items.filter(li => list(refs.get(li)).length === 1);
      if (!named.length || !items.every(li => li.tagName === 'LI' && !li.querySelector('ul, ol, table') && (named.includes(li) ? captureItem(li, refs.get(li)[0]) : CAPTURE_PATH.test(li.textContent)))) continue;
      for (const li of named) { used.add(li); li.remove(); }
      l.insertAdjacentHTML('beforebegin', stripHTML(t, [...new Set(named.map(li => refs.get(li)[0]))]));
      if (!l.children.length) l.remove();
    }
    for (const [el, names] of refs) {
      if (!el.isConnected || used.has(el)) continue;
      if (el.tagName === 'TD' || el.tagName === 'TH') stripAfter(el.closest('table'), t, names);
      else if (el.tagName === 'LI') el.insertAdjacentHTML('beforeend', stripHTML(t, names));
      else el.insertAdjacentHTML('afterend', stripHTML(t, names));
    }
    foldSections(node, t, doc);
    if (typeof renderMermaid === 'function') renderMermaid(node);
    if (typeof colorFences === 'function') colorFences(node);
    requestAnimationFrame(() => moreEvidence(node));
  }

  // moreEvidence gives a criterion's evidence clamped to two lines its "more", once it is laid out
  // (a fold opened lays its rows out).
  function moreEvidence(node) {
    for (const e of node.querySelectorAll('.af-crit .e:not(.open)')) {
      if (e.scrollHeight > e.clientHeight + 1 && !(e.nextElementSibling && e.nextElementSibling.matches('.more'))) e.insertAdjacentHTML('afterend', '<button class="more" data-af="more-ev" data-derived>more</button>');
    }
  }

  // ---- the Report as fold lines (D39): a line per section of the document, its content under it

  // foldsOf is what the reader folded of a report by hand: section key → open.
  function foldsOf(t, name) {
    if (!t.folds) t.folds = new Map();
    if (!t.folds.has(name)) t.folds.set(name, new Map());
    return t.folds.get(name);
  }

  // foldSections puts each ## section of the report drawn under a fold line: the section's title, a
  // dim line of what it holds (artifactsutil.foldMeta), and its blocks under it, their source lines
  // kept, so the comments on the report anchor in them as before; the line itself is Workbench's
  // (derived), and the heading it repeats stays in the document, not shown. Open as it first shows:
  // the first section that says something and any with a failure or a finding (foldsOpen), then as
  // the reader left them. What comes before the first ## (the title, the head line) stays on top.
  function foldSections(node, t, doc) {
    const heads = [...node.children].filter(el => el.tagName === 'H2');
    if (!heads.length) return;
    const seen = new Set(), by = foldsOf(t, doc.name);
    const secs = heads.map(h => {
      const els = [];
      for (let n = h.nextElementSibling; n && n.tagName !== 'H2'; n = n.nextElementSibling) els.push(n);
      const own = el => { const c = el.cloneNode(true); for (const x of c.querySelectorAll('[data-derived]')) x.remove(); return c.textContent; };
      const title = own(h).trim(), text = els.filter(el => !el.matches('[data-derived]')).map(own).join(' ');
      let key = U.foldKey(title);
      while (seen.has(key)) key += '-2';
      seen.add(key);
      const q = (sel, map = x => x) => els.flatMap(el => [...(el.matches(sel) ? [el] : []), ...el.querySelectorAll(sel)]).map(map);
      const criteria = q('.af-crit', r => (r.querySelector('.vchip') || { dataset: {} }).dataset.v || '');
      const rows = q('tbody tr').length + q('.af-build > div').length, items = q('li').length, captures = q('.af-fig[data-name]').length;
      const findings = /^findings$/i.test(title) ? (doc.kind === 'qa' && doc.q.findings ? doc.q.findings.rows.length : rows) : 0;
      return { h, els, title, key, criteria, rows, items, captures, text, empty: !text.trim() && !captures, fails: criteria.filter(v => v === 'fail' || v === 'partial').length, findings };
    });
    const dflt = new Set(U.foldsOpen(secs));
    for (const sec of secs) {
      const d = document.createElement('details'), sum = document.createElement('summary'), body = document.createElement('div');
      d.className = 'tp-fold pa-fold qa-rf';
      d.dataset.fold = sec.key;
      d.open = by.has(sec.key) ? by.get(sec.key) : dflt.has(sec.key);
      sum.dataset.derived = '';
      sum.innerHTML = `${P.ic('chevr', 13, 'tp-ic')}<b>${esc(sec.title)}</b><span class="m">${esc(U.foldMeta(sec))}</span><span class="qa-rfc"></span>`;
      body.className = 'qa-rfb';
      sec.h.before(d);
      body.append(sec.h, ...sec.els);
      d.append(sum, body);
    }
  }

  // foldCounts shows on each fold line the comments its section holds, so a folded one says so.
  function foldCounts(body) {
    for (const d of body.querySelectorAll('.qa-rf[data-fold]')) {
      const at = d.querySelector(':scope > summary .qa-rfc');
      if (at) at.innerHTML = P.cmt(d.querySelectorAll('.dc-thread .cb-cm[data-id]').length || '');
    }
  }

  // reportFoot is what ends the Report: "Comments on the report", a fold of this report's comments
  // as rows that go to their passage (opening its fold), then Open in editor and Copy path.
  const FOOT_WORDS = 90;
  function reportFoot(t) {
    const body = $('.af-report', pane), m = t.listing ? modelOf(t) : null, doc = m && docOf(t, m);
    if (!body || !doc || body._docName !== doc.name) return;
    foldCounts(body);
    const placed = list(dc.counts().placed).filter(p => p.c.status !== 'resolved'), drafts = placed.filter(p => p.c.status === 'draft').length;
    const meta = !placed.length ? '0' : [drafts ? plural(drafts, 'draft') : '', placed.length - drafts ? `${placed.length - drafts} open` : ''].filter(Boolean).join(' · ');
    const rows = placed.map(p => `<div class="pa-row" data-st="${p.c.status === 'draft' ? 'draft' : 'open'}" data-id="${esc(p.c.id)}"><button class="tp-cr" data-af="dc-go" data-id="${esc(p.c.id)}" title="Go to its passage">${P.glyph(p.c.status === 'draft' ? 'draft' : 'open')}`
      + `<span class="tp-tx">${esc(String(p.c.body || '').replace(/\s+/g, ' ').slice(0, FOOT_WORDS))}</span><span class="tp-ev">${p.c.status === 'draft' ? 'draft · ' : ''}L${p.start}${p.end > p.start ? `–${p.end}` : ''}</span></button></div>`).join('');
    const html = P.fold('Comments on the report', esc(meta), { open: !!t.footOpen, id: '~comments', body: rows || '<p class="tnote">Select words in the report and press <kbd>C</kbd>, or use the + beside a block.</p>' })
      // they stand, off with why for a report with no file (w127d)
      + `<div class="tp-btns qa-rbtns">${doc.path ? P.btn('Open in editor', { key: 'O', data: { af: 'doc-open' } }) + P.btn('Copy path', { quiet: true, data: { af: 'doc-path' } })
        : P.btn('Open in editor', { data: { af: 'doc-open' }, disabled: true, tip: 'This report has no file on disk' }) + P.btn('Copy path', { quiet: true, data: { af: 'doc-path' }, disabled: true, tip: 'This report has no file on disk' })}</div>`;
    let foot = body.querySelector(':scope > .qa-rfoot');
    if (!foot) { foot = document.createElement('div'); foot.className = 'qa-rfoot'; foot.dataset.derived = ''; }
    if (foot._html !== html) { foot._html = html; foot.innerHTML = html; }
    if (foot !== body.lastElementChild) body.append(foot);
  }

  // A list item is about the capture it names when what it says beside the capture's path fits its
  // note; one naming a capture no folder has now is still a capture's when it holds such a path.
  const NOTE_MAX = 160;
  const CAPTURE_PATH = /[A-Za-z0-9_-]\.(?:png|jpe?g|gif|webp|mp4|webm)\b/i;
  const captureItem = (li, name) => li.textContent.replace(new RegExp(`\\S*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '').trim().length <= NOTE_MAX;

  // stripAfter gathers the captures the cells of a table cite into one strip under it.
  function stripAfter(table, t, names) {
    let s = table.nextElementSibling;
    if (!s || !s.classList.contains('af-cell-strip')) {
      table.insertAdjacentHTML('afterend', '<div class="af-cell-strip" data-derived></div>');
      s = table.nextElementSibling;
      s._names = [];
    }
    s._names = [...new Set([...s._names, ...names])];
    s.innerHTML = stripHTML(t, s._names);
  }

  // qaHead draws a QA report's head: its title, then Run, Verdict, the times and Worker as one line
  // with the verdict a chip, the head lines it renders from taken out, and Build and deploy as a line
  // per repo when its table is the report's own shape.
  function qaHead(node, t, doc) {
    const q = doc.q, h1 = node.querySelector('h1');
    const head = h1 && h1.nextElementSibling && h1.nextElementSibling.tagName === 'P' && /^\s*Run:/i.test(h1.nextElementSibling.textContent) ? h1.nextElementSibling : null;
    const day = s => String(s || '').slice(0, 10), clock = s => String(s || '').replace(/^\d{4}-\d{2}-\d{2}\s*/, '').replace(/\s*UTC$/i, '');
    const when = q.started && q.finished && day(q.started) === day(q.finished) ? `${day(q.started)} ${clock(q.started)}–${clock(q.finished)} UTC` : [q.started, q.finished].filter(Boolean).join(' – ');
    // each part of the line is stamped with the source line it says, found in the head paragraph's
    // lines by its label (the times one span over two lines); one not found carries none
    const src = doccommentsutil.linesOf(doc.markdown), a = head && head.dataset.end ? +head.dataset.line : -1, e = head && head.dataset.end ? +head.dataset.end : -2;
    const at = re => { for (let i = a; i >= 0 && i <= e; i++) if (re.test(src[i] || '')) return i; return -1; };
    const lineOf = (from, to = from) => (from >= 0 && to >= from ? ` data-line="${from}" data-end="${to}"` : '');
    const started = at(/^\s*Started:/i), finished = at(/^\s*Finished:/i);
    const parts = [[`Run ${q.run.n || doc.round}${q.run.why ? `, ${esc(q.run.why)}` : ''}`, lineOf(at(/^\s*Run:/i))],
      [`Verdict ${vchip(q.verdict)}${q.verdict.qualifier ? ` <span class="vnote">${esc(q.verdict.qualifier)}</span>` : ''}`, lineOf(at(/^\s*Verdict:/i))],
      [when && esc(when), lineOf(started >= 0 ? started : finished, Math.max(started, finished))], [q.worker && `Worker: ${esc(q.worker)}`, lineOf(at(/^\s*Worker:/i))]];
    const line = parts.filter(p => p[0]).map(([x, l]) => `<span${l}>${x}</span>`).join('');
    if (head) head.remove();
    const meta = document.createElement('div');
    meta.className = 'af-meta-line';
    meta.innerHTML = line;
    if (h1) h1.after(meta); else node.prepend(meta);
    const build = [...node.querySelectorAll('h2')].find(x => /^build and deploy$/i.test(x.textContent.trim()));
    const table = build && build.nextElementSibling && build.nextElementSibling.tagName === 'TABLE' ? build.nextElementSibling : null;
    if (!table || !q.build.length || !q.build.every(b => b.repo && b.commit)) return;
    const lines = document.createElement('div'), trs = [...table.querySelectorAll('tbody tr')];
    lines.className = 'af-build';
    if (table.dataset.line) { lines.dataset.line = table.dataset.line; lines.dataset.end = table.dataset.end; }
    const rowLines = k => (trs[k] && trs[k].dataset.line ? ` data-line="${trs[k].dataset.line}" data-end="${trs[k].dataset.end}"` : '');
    lines.innerHTML = q.build.map((b, k) => `<div${rowLines(k)} title="${esc(b.built ? 'Built with ' + b.built : '')}">${esc(b.repo)}${b.branch ? ` <code>${esc(b.branch)}</code>` : ''} at <code>${esc(b.commit.replace(/\s*\+\s*uncommitted$/i, ''))}</code>`
      + `${/\+\s*uncommitted$/i.test(b.commit) ? ' + uncommitted' : ''}${b.deployed ? ` · deployed to ${esc(b.deployed)}` : ''}${b.at ? ` ${esc(day(b.at) === day(q.started) ? clock(b.at) : b.at)} UTC` : ''}</div>`).join('');
    table.replaceWith(lines);
  }

  // orderSections puts a hand-off's QA sections first (artifactsutil.sectionOrder), the rest after
  // them as the document has them; what comes before the first ## stays at the top.
  function orderSections(node) {
    const heads = [...node.children].filter(el => el.tagName === 'H2');
    if (heads.length < 2) return;
    const sections = heads.map(h => { const els = [h]; for (let n = h.nextElementSibling; n && n.tagName !== 'H2'; n = n.nextElementSibling) els.push(n); return els; });
    for (const i of U.sectionOrder(heads.map(h => h.textContent))) node.append(...sections[i]);
  }

  // noCriteria says "No criteria table in this report" after the head of one without any. The counts
  // of its verdicts are the head's tally and the lead rows' chips, not tiles.
  function noCriteria(node, m, doc) {
    const criteria = doc.kind === 'qa' ? doc.q.criteria : U.criteriaOf(doc.markdown, m.names, '');
    if (criteria.length) return;
    const box = document.createElement('div');
    box.className = 'af-nocrit';
    box.dataset.derived = '';
    box.textContent = 'No criteria table in this report';
    const after = node.querySelector('.af-meta-line') || node.querySelector('h1');
    let at = after;
    if (doc.kind === 'handoff') for (let n = after && after.nextElementSibling; n && n.tagName !== 'H2'; n = n.nextElementSibling) at = n;
    if (at) at.after(box); else node.prepend(box);
  }

  // criteriaRows turns a criteria table (artifactsutil.criteriaColumns) into rows: the ID, the verdict
  // chip with its qualifier, the title, the evidence clamped to two lines, and the captures it cites;
  // its cells are used, their strips not drawn again.
  function criteriaRows(table, t, m, used) {
    const cols = U.criteriaColumns([...table.querySelectorAll('thead th')].map(th => th.textContent));
    if (!cols) return;
    const rows = [...table.querySelectorAll('tbody tr')].map(tr => {
      const cells = [...tr.children], texts = cells.map(td => td.textContent), c = U.criterionOf(texts, cols, m.names, t.key);
      for (const td of cells) used.add(td);
      const row = document.createElement('div');
      row.className = 'af-crit';
      if (tr.dataset.line) { row.dataset.line = tr.dataset.line; row.dataset.end = tr.dataset.end; }
      const id = c ? c.id : texts[cols.id] || '', v = c || U.verdictOf(texts[cols.verdict]);
      row.innerHTML = `<span class="id">${esc(id)}</span><span class="v">${vchip(v)}${v.qualifier ? `<span class="vnote">${esc(v.qualifier)}</span>` : ''}</span><span class="t"></span><span class="e"></span>${stripHTML(t, c ? c.all : [], { small: true })}`;
      const title = row.querySelector('.t'), ev = row.querySelector('.e');
      if (cols.criterion >= 0 && cells[cols.criterion]) title.append(...cells[cols.criterion].childNodes); else title.textContent = c ? c.title : '';
      if (cols.evidence >= 0 && cells[cols.evidence]) ev.append(...cells[cols.evidence].childNodes);
      if (!title.textContent.trim()) title.remove();
      if (!ev.textContent.trim()) ev.remove();
      return row;
    });
    const box = document.createElement('div');
    box.className = 'af-crits';
    if (table.dataset.line) { box.dataset.line = table.dataset.line; box.dataset.end = table.dataset.end; }
    box.append(...rows);
    const h = table.previousElementSibling;
    if (h && /^H[2-4]$/.test(h.tagName) && !h.querySelector('.af-n')) h.insertAdjacentHTML('beforeend', ` <span class="af-n" data-derived>${rows.length.toLocaleString()}</span>`);
    table.replaceWith(box);
  }

  // ---- the gallery's and the Report's media: loaded, failed, played

  pane.addEventListener('load', e => loaded(e.target), true);
  pane.addEventListener('loadedmetadata', e => loaded(e.target), true);
  pane.addEventListener('error', e => failed(e.target), true);

  // loaded marks a capture's box loaded, and keeps the size of one the listing gave none.
  function loaded(el) {
    if (!el.matches || !el.matches('[data-af-media]')) return;
    const fit = el.closest('.af-fit');
    if (fit) fit.classList.add('ld');
    const w = el.naturalWidth || el.videoWidth, h = el.naturalHeight || el.videoHeight, tile = el.closest('[data-name]'), t = here();
    const a = t && t.listing && tile ? modelOf(t).byName.get(tile.dataset.name) : null;
    if (a && w && h && !(a.width && a.height) && !natural.has(a.url)) {
      natural.set(a.url, { w, h });
      const th = el.closest('.pa-th');
      if (th) { th.style.setProperty('--pa-w', w); th.style.setProperty('--pa-h', h); }
      if (fit) { fit.style.setProperty('--af-iw', w); fit.style.setProperty('--af-ih', h); }
    }
  }

  // failed says a capture cannot show, the server's reason in its title, and that it is gone when the
  // server no longer has it.
  async function failed(el) {
    if (!el.matches || !el.matches('[data-af-media]') || (el.closest('.af-tile') || {}).dataset?.playing) return;
    const fit = el.closest('.af-fit'), src = el.currentSrc || el.getAttribute('src') || '';
    if (!fit) return;
    const r = src ? await statusOf(src) : { ok: false, status: 0, text: '' };
    fit.classList.add('af-fail', 'ld');
    fit.textContent = 'Cannot show this capture';
    fit.title = r.ok ? 'the browser could not show it' : r.text;
    const t = here(), name = (el.closest('[data-name]') || {}).dataset?.name;
    if (r.status === 404 && t && t.listing && name && modelOf(t).byName.has(name)) gone(t, name);
  }

  // gone says a capture went from its folder, and lists the ticket's captures again.
  function gone(t, name) {
    const a = t.listing && modelOf(t).byName.get(name);
    toast(`${name} is gone from ${a ? U.shortPath(a.path.slice(0, a.path.lastIndexOf('/'))) : 'its folder'}`, 4000);
    load(t, true);
  }

  // A GIF's tile plays once the mouse rests on it, or as it takes the focus, and stops as they leave.
  let hoverTimer = 0;
  const gifTile = el => (el && el.closest ? el.closest('.af-tile[data-kind="animation"], .af-fig[data-kind="animation"]') : null);
  function play(tile, on) {
    const img = tile && tile.querySelector('img[data-af-media]'), t = here();
    const a = img && t && t.listing ? modelOf(t).byName.get(tile.dataset.name) : null;
    if (!a || !a.thumbs || !!tile.dataset.playing === on) return;
    if (on) { tile.dataset.thumb = img.getAttribute('src'); tile.dataset.playing = '1'; img.src = a.url; } else { img.src = tile.dataset.thumb; delete tile.dataset.playing; }
    tile.classList.toggle('playing', on);
  }
  pane.addEventListener('mouseover', e => {
    const tile = gifTile(e.target);
    if (!tile || tile.contains(e.relatedTarget)) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => play(tile, true), HOVER_PLAY);
  });
  pane.addEventListener('mouseout', e => {
    const tile = gifTile(e.target);
    if (!tile || tile.contains(e.relatedTarget)) return;
    clearTimeout(hoverTimer);
    if (document.activeElement !== tile) play(tile, false);
  });
  pane.addEventListener('focusin', e => { const tile = gifTile(e.target); if (tile === e.target) play(tile, true); });
  pane.addEventListener('focusout', e => { const tile = gifTile(e.target); if (tile === e.target && !tile.matches(':hover')) play(tile, false); });

  // playInline plays a GIF or a video of the Report where it is: a video with its own controls,
  // muted to start with.
  function playInline(fig, a) {
    const fit = fig.querySelector('.af-fit');
    if (a.kind === KINDS.video) {
      const v = fit.querySelector('video');
      v.controls = true;
      v.play().catch(() => {});
    } else fit.querySelector('img').src = a.url;
    fig.classList.add('playing');
  }

  // ---- the tab's controls and keys

  const inViewer = e => !!lb && lb.el.contains(e.target);

  // The lines of captures and criteria are the shared row (CB.pane.rows): a click or Enter opens, J / K
  // move, [ ] step the tabs, / filters, a right click is the row's menu.
  const item = (label, action, title = '') => ({ html: `<span class="mcheck"></span><span>${esc(label)}</span>`, action, title });
  function rowMenu(t, el) {
    if (el.matches('.af-critrow')) {
      const r = critRows(t).find(x => x.id === el.dataset.id);
      if (!r) return [];
      return [item(t.crit === r.id ? 'Close' : 'Open', () => openCrit(t, r.id)), ...(r.captures[0] ? [item('Open its capture', () => openLightbox(t, r.captures[0]))] : []),
        'sep', item('Copy criterion', () => copy(`${r.id}: ${r.title}`, r.id)), item('Show in the report', () => setView(t, 'report'))];
    }
    const a = captureOf(t, el.dataset.name);
    if (!a) return [];
    return [item('Open', () => openLightbox(t, a.name)), ...(pairOf(t, a.name) ? [item('Compare before and after', () => openLightbox(t, a.name, { compare: true }))] : []),
      'sep', item('Open original', () => open(a.url, '_blank', 'noopener'), 'Open the capture in a new tab'), item('Copy path', () => copy(a.path, 'the path of ' + a.name))];
  }
  if (CB.pane.tabsFit) CB.pane.tabsFit(pane);
  CB.pane.rows(pane, {
    row: '.af-body .af-tile, .af-body .af-critrow',
    skip: inViewer,
    open: el => { const t = here(); if (!t) return; if (el.matches('.af-critrow')) openCrit(t, el.dataset.id); else { select(t, el.dataset.name, { scroll: false }); openLightbox(t, el.dataset.name); } },
    select: el => { const t = here(); if (t && el.matches('.af-tile')) select(t, el.dataset.name, { scroll: false, show: true }); },
    menu: el => { const t = here(); return t ? rowMenu(t, el) : []; },
    tab: dir => { const t = here(); if (!t || !t.listing) return false; setView(t, P.tabStep(VIEWS, viewOf(t), dir)); bodyOf().focus({ preventScroll: true }); return true; },
    filter: () => qaBar.openSearch(),
  });
  const qaBar = CB.pane.bar(pane, { attr: 'data-af-fc', filter: id => { const t = here(); if (t) setChip(t, id); }, search: text => { const t = here(); if (t) setFilters(t, { text }); } });

  pane.addEventListener('click', e => {
    const t = here();
    if (e.target.closest('.pa-still [data-pa="retry"]')) { if (t) refresh(t); else if (CB.dash && CB.dash.refresh) CB.dash.refresh(); return; }
    if (!t || inViewer(e)) return;
    const view = e.target.closest('[data-af-view]');
    if (view) { setView(t, view.dataset.afView); return; }
    const seg = e.target.closest('[data-af-crit]');
    if (seg) { t.crit = ''; if (viewOf(t) !== 'criteria') setView(t, 'criteria'); openCrit(t, seg.dataset.afCrit); return; }
    const run = e.target.closest('[data-pa="run"]');
    if (run) { roundMenu(t, run); return; }
    const shot = e.target.closest('[data-af-open]');
    if (shot && shot.disabled) return;
    if (shot) { openLightbox(t, shot.dataset.afOpen, { compare: !!shot.dataset.cmp }); return; }
    if (e.target.closest('.pa-down [data-pa="retry"]')) { refresh(t); return; }
    const b = e.target.closest('[data-af]');
    if (b && b.tagName === 'BUTTON' && !b.disabled) {
      ({
        refresh: () => refresh(t),
        rerun: () => rerun(t),
        'show-held': () => showHeld(t),
        newest: () => { t.kept = ''; drawReport(t); },
        clear: () => { t.only = ''; setFilters(t, U.DEFAULT_FILTERS); },
        gone: () => showGone(t),
        env: () => CB.panes.show('env', 'qa'),
        doc: () => docMenu(t, b),
        report: () => { if (b.dataset.doc) { t.report = b.dataset.doc; store.set('af.report.' + t.key, t.report); } setView(t, 'report'); },
        more: () => { t.only = ''; t.filters = U.cleanFilters({ text: b.dataset.prefix }); session.set('af.filters.' + t.key, t.filters); setView(t, 'gallery'); },
        'more-ev': () => { b.previousElementSibling.classList.add('open'); b.remove(); },
        'dc-go': () => dc.pick(b.dataset.id),
        'doc-open': () => openDoc(t),
        'doc-path': () => { const d = docOf(t, modelOf(t)); if (d && d.path) copy(d.path, 'the path of ' + d.name); },
      }[b.dataset.af] || (() => {}))();
      return;
    }
    const ev = e.target.closest('.af-crit .e');
    if (ev && !ev.classList.contains('open') && !e.target.closest('a')) { ev.classList.add('open'); ev.nextElementSibling?.matches('.more') && ev.nextElementSibling.remove(); return; }
    const fig = e.target.closest('.af-fig[data-name]');
    if (!fig || e.target.closest('a, video[controls]')) return;
    const a = t.listing && modelOf(t).byName.get(fig.dataset.name);
    if (a && a.kind !== KINDS.image && !fig.classList.contains('playing')) { playInline(fig, a); return; }
    if (fig.matches('.af-fig.playing')) return;
    openLightbox(t, fig.dataset.name);
  });

  const refresh = t => { load(t, true); loadReview(t); if (shown()) render(); };

  // openDoc shows the report's file in the editor (O, Open in editor).
  function openDoc(t) {
    const d = t.listing ? docOf(t, modelOf(t)) : null;
    if (!d || !d.path) return false;
    const go = () => { if (typeof openFile === 'function') Promise.resolve(openFile(d.path)).catch(() => {}); };
    if (CB.pane && CB.pane.reveal) CB.pane.reveal(go); else go();
    return true;
  }

  // a fold of the Report opened or closed: kept as the reader left it, and the comments' marks, which
  // sit beside their passages, placed anew
  pane.addEventListener('toggle', e => {
    const t = here(), d = e.target;
    if (!t || !d.matches || !d.matches('.af-report details[data-fold]')) return;
    const body = $('.af-report', pane);
    if (d.dataset.fold === '~comments') { t.footOpen = d.open; return; }
    if (body && body._docName) foldsOf(t, body._docName).set(d.dataset.fold, d.open);
    if (d.open) moreEvidence(d);
    if (viewOf(t) === 'report') dc.decorate();
  }, true);

  pane.addEventListener('keydown', e => {
    const t = here();
    if (!t || !t.listing || e.defaultPrevented || inViewer(e)) return;
    const view = viewOf(t), field = !!(e.target.closest && e.target.closest('input, textarea, select'));
    const action = U.paneKey(e, { view: view === 'report' ? 'report' : 'gallery', field });
    const fig = e.target.closest && e.target.closest('.af-tile[data-name], .af-fig[data-name]');
    // in the Report, C compares a figure focused, as in the lists, else comments; the other keys of
    // its comments are doccomments.js's
    if (view === 'report' && action === 'comment') {
      e.preventDefault();
      e.stopPropagation();
      if (!fig) dc.comment(); else if (pairOf(t, fig.dataset.name)) openLightbox(t, fig.dataset.name, { compare: true }); else toast('This capture has no before or after to compare with', 2500);
      return;
    }
    if (view === 'report' && !(action === 'open' && fig) && dc.key(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (view === 'report' && !field && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === 'o' || e.key === 'O') && openDoc(t)) { e.preventDefault(); e.stopPropagation(); return; }
    const run = {
      gallery: () => setView(t, 'gallery'),
      report: () => setView(t, 'report'),
      open: () => fig && openLightbox(t, fig.dataset.name),
      compare: () => { const name = view === 'criteria' && t.crit ? (critRows(t).find(r => r.id === t.crit) || { captures: [] }).captures[0] : t.sel; if (name && pairOf(t, name)) openLightbox(t, name, { compare: true }); },
      pageUp: () => step(t, 'pageUp'), pageDown: () => step(t, 'pageDown'),
    }[action];
    if (!run || (action === 'open' && !fig)) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  });

  // Esc closes the criterion open, else clears the list's filters, before app.js's Esc, which would
  // send the keyboard to the editor
  const clearable = e => {
    const t = here();
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.modal') || !t || !t.listing || viewOf(t) === 'report') return false;
    if (!pane.contains(e.target) || inViewer(e) || !$('#menu').classList.contains('hidden') || e.target.matches('[data-pa="search-field"]')) return false;
    return viewOf(t) === 'criteria' ? !!t.crit : U.filtered(t.filters) || !!t.only;
  };
  CB.chords.push({
    match: clearable,
    run: () => {
      const t = here();
      if (viewOf(t) === 'criteria') openCrit(t, t.crit); else { t.only = ''; setFilters(t, U.DEFAULT_FILTERS); }
    },
  });

  // roundMenu picks the QA run whose captures the list shows: every run, or one, with its count.
  function roundMenu(t, anchor) {
    const m = modelOf(t), pick = (label, id) => ({ html: `<span class="mcheck">${t.filters.round === id ? '✓' : ''}</span><span>${esc(label)}</span>`, action: () => setFilters(t, { round: id }) });
    const c = U.runCounts(m.rounds);
    showMenu(anchor, [pick(`Every run · ${plural(c.total, 'capture')}`, ''), 'sep', ...m.rounds.rounds.map(r => pick(`${r.label} · ${plural(c.runs.get(r.id) || 0, 'capture')}`, r.id))]);
  }

  // docMenu picks the report the Report shows: the QA reports, newest first, then the hand-off.
  function docMenu(t, anchor) {
    const m = modelOf(t), cur = docOf(t, m);
    const counted = doc => { const n = dc.counts().byName.get(doc.name); return n && n.open ? ` · ${plural(n.open, 'comment')}` : ''; };
    const item = (doc, value) => ({ html: `<span class="mcheck">${cur === doc ? '✓' : ''}</span><span>${esc(doc.kind === 'qa' ? `${doc.label} · ${ago(doc.modified)}${counted(doc)}` : `Hand-off${counted(doc)}`)}</span>`,
      action: () => { t.report = value; store.set('af.report.' + t.key, value); drawReport(t); } });
    showMenu(anchor, [...m.reports.map(r => item(r, r.name)), ...(m.handoff ? [item(m.handoff, 'handoff')] : [])]);
  }

  // ---- the lightbox

  // A Stage shows one capture in the lightbox, zoomed and panned: an image, a GIF played on a canvas
  // frame by frame (ImageDecoder, where the browser has it), or a video; its comments' regions and
  // pins over it, in a layer the size of the image; and the drawing of new ones.
  class Stage {
    constructor(box, lb, side) {
      this.lb = lb;
      this.side = side;
      this.box = box;
      this.el = box.querySelector('.af-stage');
      this.canvas = document.createElement('div');
      this.canvas.className = 'af-canvas';
      this.layer = document.createElement('div');
      this.layer.className = 'af-layer';
      this.el.append(this.canvas);
      this.view = { scale: 1, x: 0, y: 0 };
      this.size = null;
      this.a = null;
      this.motion = null;   // {kind: 'gif'|'video'|'img-gif', ...} for a GIF or a video
      this.fitted = true;
      this.el.addEventListener('pointerdown', e => this.down(e));
      this.el.addEventListener('wheel', e => this.wheel(e), { passive: false });
      // a double-click fits or zooms to 1:1, its first click's point dropped (a saved comment's pin and
      // the comment's box keep theirs)
      this.el.addEventListener('dblclick', e => {
        if (e.target.closest('.af-pin[data-id], .af-composer')) return;
        this.lb.dropClickedPoint();
        this.toggleFit(this.local(e));
      });
    }

    // whenSized runs fn once the capture shown has its size (at once if it has), not for one shown after.
    whenSized(fn) { if (this.size) fn(); else this.sizedFns.push(fn); }

    // show loads a capture: over is the after a Swipe lays over the before.
    show(a, { over = null } = {}) {
      this.stopMotion();
      this.a = a;
      this.over = over;
      this.seen = false;
      this.broken = false;
      this.size = sizeOf(a);
      this.sizedFns = [];
      this.canvas.replaceChildren();
      this.layer.replaceChildren();
      this.msg(null);
      const ready = size => {
        if (this.a !== a) return;
        this.size = size;
        if (!natural.has(a.url) && !(a.width && a.height)) natural.set(a.url, size);
        this.fit();
        this.lb.drawLayers();
        for (const f of this.sizedFns.splice(0)) f();
      };
      if (a.kind === KINDS.video) this.showVideo(a, ready);
      else if (a.kind === KINDS.animation && typeof ImageDecoder === 'function') this.showGif(a, ready);
      else {
        const img = new Image();
        img.decoding = 'async';
        img.alt = a.name;
        img.onload = () => ready({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => this.failed(a);
        img.src = a.url;
        this.canvas.append(img);
        if (a.kind === KINDS.animation) this.motion = { kind: 'img-gif' };
      }
      if (over) {
        const top = new Image();
        top.className = 'af-over';
        top.src = over.url;
        this.canvas.append(top);
        this.setCut(50);
      }
      this.canvas.append(this.layer);
      if (this.size) this.fit();
    }

    showVideo(a, ready) {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      v.playsInline = true;
      v.src = a.url;
      v.addEventListener('loadedmetadata', () => ready({ w: v.videoWidth, h: v.videoHeight }));
      v.addEventListener('timeupdate', () => this.lb.motionChanged(this));
      v.addEventListener('play', () => this.lb.motionChanged(this));
      v.addEventListener('pause', () => this.lb.motionChanged(this));
      v.addEventListener('error', () => this.broke(`<div>This video's format does not play in this browser.</div><div>${esc(a.name)} · ${esc(R.sizeText(a.size))}</div>`
        + '<div class="row"><button class="tbtn" data-lb="copy-path">Copy path</button><button class="tbtn" data-lb="original">Open original</button></div>'));
      this.canvas.append(v);
      this.motion = { kind: 'video', v, speed: 1 };
    }

    // showGif decodes a GIF's frames as they show (ImageDecoder), their delays read from its bytes.
    async showGif(a, ready) {
      const cv = document.createElement('canvas'), motion = { kind: 'gif', cv, frame: 0, count: 0, delays: [], playing: false, speed: 1, t0: 0, at0: 0, busy: false, dec: null };
      this.canvas.append(cv);
      this.motion = motion;
      try {
        const res = await fetch(a.url);
        if (!res.ok) { this.failed(a, res.status); return; }
        const data = await res.arrayBuffer();
        if (this.motion !== motion) return;
        motion.delays = U.gifDelays(new Uint8Array(data));
        motion.dec = new ImageDecoder({ data, type: 'image/gif' });
        await motion.dec.tracks.ready;
        motion.count = motion.dec.tracks.selectedTrack.frameCount;
        while (motion.delays.length < motion.count) motion.delays.push(100);
        motion.delays.length = motion.count;
        const first = await motion.dec.decode({ frameIndex: 0 });
        cv.width = first.image.displayWidth;
        cv.height = first.image.displayHeight;
        cv.getContext('2d').drawImage(first.image, 0, 0);
        first.image.close();
        ready({ w: cv.width, h: cv.height });
        this.lb.motionChanged(this);
      } catch {
        if (this.motion === motion) this.broke('<div>This GIF does not decode in this browser.</div><div class="row"><button class="tbtn" data-lb="original">Open original</button></div>');
      }
    }

    async gifFrame(i) {
      const m = this.motion;
      if (!m || m.kind !== 'gif' || !m.dec || m.busy) return;
      m.busy = true;
      try {
        const { image } = await m.dec.decode({ frameIndex: i });
        if (this.motion === m) { m.cv.getContext('2d').drawImage(image, 0, 0); m.frame = i; }
        image.close();
      } catch { /* a frame that does not decode keeps the one shown */ } finally { m.busy = false; }
      this.lb.motionChanged(this);
    }

    // tick plays a GIF: the frame the time since it started, at its speed, falls on.
    tick() {
      const m = this.motion;
      if (!m || m.kind !== 'gif' || !m.playing) return;
      const ms = m.at0 + (performance.now() - m.t0) * m.speed, i = U.frameAt(m.delays, ms);
      if (i !== m.frame && !m.busy) this.gifFrame(i);
      m.raf = requestAnimationFrame(() => this.tick());
    }

    playing() { const m = this.motion; return !!m && (m.kind === 'video' ? !m.v.paused : m.kind === 'gif' && m.playing); }

    togglePlay() {
      const m = this.motion;
      if (!m) return;
      if (m.kind === 'video') { if (m.v.paused) m.v.play().catch(() => {}); else m.v.pause(); return; }
      if (m.kind !== 'gif' || !m.count) return;
      m.playing = !m.playing;
      if (m.playing) { m.t0 = performance.now(); m.at0 = U.frameStart(m.delays, m.frame); this.tick(); } else cancelAnimationFrame(m.raf);
      this.lb.motionChanged(this);
    }

    // seek goes to a time (s) of a video, or a frame of a GIF, paused.
    seek({ time = null, frame = null }) {
      const m = this.motion;
      if (!m) return;
      if (m.kind === 'video') { m.v.pause(); if (Number.isFinite(time)) m.v.currentTime = time; return; }
      if (m.kind !== 'gif') return;
      m.playing = false;
      cancelAnimationFrame(m.raf);
      const i = frame != null ? frame : U.frameAt(m.delays, (time || 0) * 1000);
      this.gifFrame(Math.max(0, Math.min(m.count - 1, i)));
    }

    stepMotion(dir) {
      const m = this.motion;
      if (!m || this.playing()) return;
      if (m.kind === 'video') { const to = Math.max(0, m.v.currentTime + dir * VIDEO_STEP), end = U.videoLength(m.v); m.v.currentTime = end ? Math.min(end, to) : to; }
      else if (m.kind === 'gif' && m.count) this.gifFrame((m.frame + dir + m.count) % m.count);
    }

    setSpeed(speed) {
      const m = this.motion;
      if (!m) return;
      if (m.kind === 'video') m.v.playbackRate = speed;
      if (m.kind === 'gif') { if (m.playing) { m.at0 = m.at0 + (performance.now() - m.t0) * m.speed; m.t0 = performance.now(); } m.speed = speed; }
      m.speed = speed;
    }

    // now is where a GIF or a video is: {time (s), frame (a GIF's), duration (0 while a video's is not
    // known), count}.
    now() {
      const m = this.motion;
      if (!m) return null;
      if (m.kind === 'video') return { time: m.v.currentTime || 0, frame: null, duration: U.videoLength(m.v), count: 0 };
      if (m.kind === 'gif') return { time: U.frameStart(m.delays, m.frame) / 1000, frame: m.frame, duration: m.delays.reduce((s, d) => s + d, 0) / 1000, count: m.count };
      return null;
    }

    stopMotion() {
      const m = this.motion;
      if (!m) return;
      if (m.kind === 'gif') { m.playing = false; cancelAnimationFrame(m.raf); if (m.dec) m.dec.close(); }
      if (m.kind === 'video') { m.v.pause(); m.v.removeAttribute('src'); m.v.load(); }
      this.motion = null;
    }

    // still is the frame shown as a PNG, at the capture's own size, uploaded as an image of the review
    // of ticket key (CB.attach.upload), kept in its space while it has one, so that the ticket tool's
    // clean removes it with the captures: what a comment on a GIF, a video or a WebP image is drawn on.
    async still(key) {
      const m = this.motion, src = m && m.kind === 'gif' ? m.cv : m && m.kind === 'video' ? m.v : this.canvas.querySelector('img');
      const w = m && m.kind === 'video' ? m.v.videoWidth : src.naturalWidth || src.width, h = m && m.kind === 'video' ? m.v.videoHeight : src.naturalHeight || src.height;
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      cv.getContext('2d').drawImage(src, 0, 0, w, h);
      const blob = await new Promise((ok, no) => cv.toBlob(b => (b ? ok(b) : no(new Error('the frame could not be drawn'))), 'image/png'));
      if (!CB.attach || typeof CB.attach.upload !== 'function') throw new Error('this page cannot keep the frame\'s still');
      return CB.attach.upload(blob, { key });
    }

    // broke shows why the capture does not show (html), which leaves nothing to draw on.
    broke(html) {
      this.broken = true;
      this.msg(html);
      this.lb.stageFailed();
    }

    failed(a, status = 0) {
      this.broke(`<div>Cannot show ${esc(a.name)}${status ? ` (${status})` : ''}.</div><div class="row"><button class="tbtn" data-lb="original">Open original</button></div>`);
      if (status === 404 || !status) statusOf(a.url).then(r => { if (r.status === 404) gone(this.lb.t, a.name); });
    }

    msg(html) {
      this.el.querySelector('.af-stage-msg')?.remove();
      if (html) this.el.insertAdjacentHTML('beforeend', `<div class="af-stage-msg">${html}</div>`);
    }

    setCut(pct) {
      this.cut = Math.max(0, Math.min(100, pct));
      this.canvas.style.setProperty('--af-cut', this.cut + '%');
      this.lb.drawDivider(this);
    }

    // ---- the view

    room() { return { w: this.el.clientWidth, h: this.el.clientHeight }; }
    fitScale() { const r = this.room(), s = this.size; return s ? Math.min(FIT_MAX, r.w / s.w, r.h / s.h) : 1; }

    fit() {
      if (!this.size) return;
      const r = this.room(), k = this.fitScale();
      this.view = { scale: k, x: (r.w - this.size.w * k) / 2, y: Math.max(0, (r.h - this.size.h * k) / 2) };
      this.fitted = true;
      this.apply();
    }

    // zoomTo sets the scale, the point at (px, py) of the stage staying where it is.
    zoomTo(scale, at = null) {
      if (!this.size) return;
      const r = this.room(), p = at || { x: r.w / 2, y: r.h / 2 }, k = Math.max(Math.min(ZOOM_MIN, this.fitScale()), Math.min(ZOOM_MAX, scale));
      const ix = (p.x - this.view.x) / this.view.scale, iy = (p.y - this.view.y) / this.view.scale;
      this.view = { scale: k, x: p.x - ix * k, y: p.y - iy * k };
      this.fitted = false;
      this.apply();
    }

    toggleFit(at) { if (Math.abs(this.view.scale - 1) < 0.01) this.fit(); else this.zoomTo(1, at); }

    panBy(dx, dy) { this.view = { ...this.view, x: this.view.x + dx, y: this.view.y + dy }; this.fitted = false; this.apply(); }

    // apply lays the canvas out at the view, kept so that the image never leaves the stage: an image
    // narrower than the stage is centred across it, a wider one keeps its edges past the stage's.
    apply(sync = true) {
      if (!this.size) return;
      const r = this.room(), k = this.view.scale, w = this.size.w * k, h = this.size.h * k;
      this.view.x = w <= r.w ? (r.w - w) / 2 : Math.min(0, Math.max(r.w - w, this.view.x));
      this.view.y = h <= r.h ? (r.h - h) / 2 : Math.min(0, Math.max(r.h - h, this.view.y));
      Object.assign(this.canvas.style, { left: this.view.x + 'px', top: this.view.y + 'px', width: w + 'px', height: h + 'px' });
      this.canvas.classList.toggle('pixelated', k >= PIXELATED);
      this.lb.viewChanged(this, sync);
    }

    local(e) { const r = this.el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

    // wheel pans, or with ⌘ or Ctrl (a pinch) zooms at the pointer; over the comment's box or a message
    // it scrolls them instead, never zooming the page.
    wheel(e) {
      if (!this.size) return;
      if (e.target.closest('.af-composer, .af-stage-msg')) { if (e.ctrlKey || e.metaKey) e.preventDefault(); return; }
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoomTo(this.view.scale * Math.exp(-e.deltaY / 200), this.local(e));
      else this.panBy(-e.deltaX, -e.deltaY);
    }

    // down starts what a press on the stage does: a pan with the Pan tool, Space held or comments off;
    // with the Box tool, a draft's box moved (a press inside it, which a click picks) or resized (its
    // handles, once picked); else a box drawn or a point dropped, a press beside the image dropping
    // none. The drag is the lightbox's (lb.drag) until the press ends, or Esc cancels it.
    down(e) {
      if (e.button !== 0 || !this.size || e.target.closest('.af-pin, .af-composer, .af-stage-msg, .af-stage-lbl, button')) return;
      const lb = this.lb, p = this.local(e), start = { ...this.view };
      if (lb.composing()) { lb.flashComposer(); return; }
      const pan = lb.toolNow() === 'pan' || lb.space || lb.swipe;
      const handle = e.target.closest('.af-hd'), region = e.target.closest('.af-region.movable');
      const drag = pan ? { kind: 'pan' } : handle ? { kind: 'resize', corner: handle.dataset.c, c: lb.commentOf(region.dataset.id) }
        : region ? { kind: 'move', c: lb.commentOf(region.dataset.id) } : { kind: 'draw' };
      if (drag.kind === 'pan') { this.el.classList.add('grabbing'); if (lb.space) lb.spaceDragged = true; }
      this.el.setPointerCapture(e.pointerId);
      const move = ev => {
        const q = this.local(ev);
        if (drag.kind === 'pan') { this.view = { ...start, x: start.x + q.x - p.x, y: start.y + q.y - p.y }; this.fitted = false; this.apply(); return; }
        if (drag.kind === 'draw') { lb.drawing = { stage: this, region: U.regionOf({ from: p, to: q, view: this.view, size: this.size, tool: lb.tool }) }; lb.drawLayers(); return; }
        const d = { x: (q.x - p.x) / this.view.scale / this.size.w, y: (q.y - p.y) / this.view.scale / this.size.h };
        drag.to = U.movedRegion(drag.c.media, d.x, d.y, drag.kind === 'resize' ? drag.corner : '');
        lb.moving = { id: drag.c.id, region: drag.to };
        lb.drawLayers();
      };
      const end = () => {
        this.el.removeEventListener('pointermove', move);
        this.el.removeEventListener('pointerup', up);
        this.el.removeEventListener('pointercancel', up);
        if (this.el.hasPointerCapture(e.pointerId)) this.el.releasePointerCapture(e.pointerId);
        this.el.classList.remove('grabbing');
        if (lb.drag === drag) lb.drag = null;
      };
      const up = ev => {
        end();
        if (drag.kind === 'draw') {
          const region = ev.type === 'pointercancel' ? null : U.regionOf({ from: p, to: this.local(ev), view: this.view, size: this.size, tool: lb.tool });
          lb.drawing = null;
          if (region) lb.compose(this, region, { clicked: region.shape === 'point' }); else lb.drawLayers();
        } else if (drag.kind !== 'pan') {
          lb.moving = null;
          if (drag.to) lb.moveComment(drag.c, drag.to); else lb.pick(drag.c.id);
        }
      };
      // Esc: nothing the drag drew stays, and nothing opens as it ends
      drag.cancel = () => { end(); lb.drawing = null; lb.moving = null; lb.drawLayers(); };
      lb.drag = drag;
      this.el.addEventListener('pointermove', move);
      this.el.addEventListener('pointerup', up);
      this.el.addEventListener('pointercancel', up);
    }
  }

  // Lightbox is the dialog showing a ticket's captures one at a time in the gallery's order (or a
  // pair, compared): its top bar, its stages, the transport of a GIF or a video, the rail of the
  // capture's comments and facts, and the filmstrip.
  // The tool row's tools by the order they give way to its ⋯ in a row too narrow, and their names there.
  const TOOL_GIVE = ['sbs', 'pan', 'fit', 'box', 'point', 'swipe', 'before', 'after'];
  const TOOL_NAME = { fit: 'Fit', point: 'Point', box: 'Box', pan: 'Pan', swipe: 'Swipe', sbs: 'Side by side', before: 'Before', after: 'After' };
  const toolId = el => el.dataset.v || el.dataset.tool || 'fit';

  class Lightbox {
    constructor(t, name, { compare = false, auto = false } = {}) {
      this.auto = auto;
      this.t = t;
      this.name = name;
      this.tool = offReason(t) ? 'pan' : 'box';
      this.cmp = compare && !!pairOf(t, name);
      this.swipe = false;
      this.lock = true;
      this.resolved = false;
      this.picked = '';      // the comment whose pin is picked
      this.drag = null;      // the drag on a stage going on, which Esc cancels: {kind, cancel}
      this.drawing = null;   // a box being drawn: {stage, region}
      this.moving = null;    // a draft's box being moved: {id, region}
      this.writing = null;   // the comment being written or edited: {stage, region, el, id, orig, clicked, at}
      this.shownUrls = '';   // the captures the stages show, which a listing may have taken again since
      this.stale = false;    // the capture shown was taken again while a comment was being written
      this.space = false;
      this.opener = document.activeElement;
      this.build();
      this.show(name);
      loadReview(t);
    }

    build() {
      this.el = document.createElement('div');
      this.el.className = 'af-lb';
      this.el.tabIndex = -1;
      this.el.setAttribute('role', 'region');
      this.el.setAttribute('data-own-keys', '');
      this.el.innerHTML = '<div class="af-lb-top"></div><div class="af-lb-main"><div class="af-col"><div class="af-sides"></div><div class="af-transport hidden"></div></div>'
        + '<aside class="af-lb-rail"><div class="af-rail-scroll"></div><div class="af-rail-foot"></div></aside></div><div class="af-lb-film"></div>';
      mountViewer(this);
      this.top = $('.af-lb-top', this.el);
      this.sides = $('.af-sides', this.el);
      this.transport = $('.af-transport', this.el);
      this.rail = $('.af-rail-scroll', this.el);
      this.foot = $('.af-rail-foot', this.el);
      this.film = $('.af-lb-film', this.el);
      this.el.addEventListener('click', e => this.click(e));
      this.el.addEventListener('change', e => this.change(e));
      this.el.addEventListener('keydown', e => this.key(e));
      this.el.addEventListener('keyup', e => this.keyUp(e));
      this.el.addEventListener('mouseover', e => this.hover(e, true));
      this.el.addEventListener('mouseout', e => this.hover(e, false));
      this.onResize = () => { this.fitTools(); for (const s of this.stages || []) if (s.fitted) s.fit(); else s.apply(); this.drawLayers(); };
      addEventListener('resize', this.onResize);
      this.sized = new ResizeObserver(() => { if (this.stages) this.onResize(); else this.fitTools(); });
      this.sized.observe(this.el);
      this.facts = !!store.get('af.facts', false);
      if (!this.auto) this.el.focus({ preventScroll: true });
    }

    // close goes back to the list, once the comment being written is dropped; closed, it does nothing.
    // Beside the list (the wide pane) the capture stays and the list takes the keyboard, unless force.
    close({ force = false } = {}) {
      if (this.closed) return;
      if (!force && splitOn(this.t) && this.el.isConnected) { const line = lineOf(this.name) || bodyOf(); line.focus({ preventScroll: true }); return; }
      if (this.writing) { this.discardWriting(() => this.close({ force })); return; }
      this.closed = true;
      if (this.drag) this.drag.cancel();
      for (const s of this.stages || []) s.stopMotion();
      removeEventListener('resize', this.onResize);
      this.sized.disconnect();
      const had = this.el.contains(document.activeElement);
      nav.drop(this.el);
      this.el.remove();
      lb = null;
      const root = $('.qa', pane);
      if (root) root.classList.remove('qa-split');
      if (!had) return;
      const tile = lineOf(this.name) || pane.querySelector(`.af-fig[data-name="${CSS.escape(this.name)}"]`);
      if (tile && tile.matches('.af-tile')) select(this.t, this.name, { focus: true }); else if (tile) tile.focus({ preventScroll: true });
      else if (this.opener && pane.contains(this.opener)) this.opener.focus({ preventScroll: true }); else bodyOf().focus({ preventScroll: true });
    }

    // ---- what shows

    order() { const o = (this.t.gallery || {}).order || []; return o.includes(this.name) ? o : [this.name, ...o]; }
    // capture is a capture of the ticket's by name, a capture gone that comments are on among them.
    capture(name = this.name) { return captureOf(this.t, name); }
    off() { return offReason(this.t); }
    // blocked says why no box or point can be drawn: the comments off, a capture gone from its folder,
    // one that does not show, or the annotated copy of what a comment was left on in its place.
    blocked() {
      const a = this.capture();
      if (a && a.gone) return `${a.name} is gone from its folder, so nothing can be drawn on it`;
      return this.off() || (list(this.stages).some(s => s.broken) ? NOT_SHOWN : list(this.stages).some(s => s.seen) ? SEEN_SHOWN : '');
    }
    // toolNow is the tool a drag on the capture takes: Pan while drawing is blocked.
    toolNow() { return this.blocked() ? 'pan' : this.tool; }
    // isTop reports that no dialog is over the page, so the keyboard is the viewer's.
    isTop() { return !document.querySelector('.modal'); }

    // sidesOf is what the stages show for a capture: it, or the before and the after of its pair
    // compared, side by side or the after over the before (over).
    sidesOf(name) {
      const a = this.capture(name), pair = this.cmp ? pairOf(this.t, name) : null;
      if (!pair) return { a, pair: null, sides: a ? [a] : [], over: null };
      return { a, pair, sides: this.swipe ? [pair.before.a] : [pair.before.a, pair.after.a], over: this.swipe ? pair.after.a : null };
    }
    urlsOf(name) { const s = this.sidesOf(name); return [...s.sides, s.over].filter(Boolean).map(x => x.url).join('\n'); }

    // show shows a capture, or its pair compared, in the stages: a capture gone, the annotated copy of
    // its newest comment.
    show(name) {
      if (this.writing) { this.discardWriting(() => this.el.isConnected && this.show(name)); return; }
      if (this.drag) this.drag.cancel();
      const a = this.capture(name);
      if (!a) { this.close({ force: true }); return; }
      const mark = this.focusMark();
      this.name = name;
      this.picked = '';
      this.drawing = this.moving = null;
      this.stale = false;
      if (this.cmp && !pairOf(this.t, name)) this.cmp = false;
      this.roomForTwo();
      const { pair, sides, over } = this.sidesOf(name);
      this.shownUrls = this.urlsOf(name);
      this.el.classList.toggle('af-cmp-on', this.cmp);
      this.el.setAttribute('aria-label', this.cmp ? `Compare ${pair.state}` : name);
      queueMicrotask(() => markShown(this.t));
      for (const s of this.stages || []) s.stopMotion();
      this.sides.classList.toggle('two', sides.length === 2);
      this.sides.innerHTML = sides.map((x, i) => `<div class="af-side">${this.cmp ? `<div class="af-side-lbl">${this.swipe ? '<span class="af-tag">Before</span> ⇆ <span class="af-tag">After</span>' : `<span class="af-tag">${i ? 'After' : 'Before'}</span>`}<span class="af-side-nm" title="${esc(this.swipe ? pair.state : x.name)}">${esc(this.swipe ? pair.state : x.name)}</span></div>` : ''}`
        + `<div class="af-stage" data-tool="${this.toolNow()}"></div></div>`).join('');
      this.stages = [...this.sides.querySelectorAll('.af-side')].map((box, i) => new Stage(box, this, i));
      this.stages.forEach((s, i) => s.show(sides[i], { over }));
      if (a.gone) this.seen(mediaOf(this.t).find(c => c.media.name === a.name && c.media.annotatedUrl === a.url));
      this.drawTop();
      this.drawTransport();
      this.drawRail();
      this.drawFilm();
      this.prefetch();
      this.refocus(mark);
    }

    // relist follows a new listing: the capture shown may have gone (the lightbox closes), been taken
    // again or come back (it shows anew, once the comment being written is saved or dropped).
    relist() {
      if (!this.capture()) { toast(`${this.name} is gone from its folder`, 4000); this.close({ force: true }); return; }
      if (this.urlsOf(this.name) !== this.shownUrls) {
        if (!this.writing) { this.show(this.name); return; }
        this.stale = true;
      }
      this.drawTop();
      this.drawRail();
      this.drawFilm();
    }

    // refresh follows the review: the pins, the rail and the counts; a capture gone whose comments are
    // all resolved since leaves.
    refresh() {
      if (!this.capture()) { toast(`Every comment on ${this.name} is resolved`, 3000); this.close({ force: true }); return; }
      if (this.urlsOf(this.name) !== this.shownUrls && !this.writing) { this.show(this.name); return; }
      this.drawLayers();
      this.drawRail();
      this.drawTop();
    }

    // toolsChanged follows what may be drawn changing: the stages' cursors, the tools and the rail.
    toolsChanged() {
      for (const s of this.stages) s.el.dataset.tool = this.toolNow();
      this.drawTop();
      this.drawRail();
    }

    // focusMark names the control of the lightbox holding the focus, which a redraw may take away.
    focusMark() {
      const el = document.activeElement;
      return el && el !== this.el && this.el.contains(el) ? { el, lb: el.dataset.lb || '', tool: el.dataset.tool || '', id: el.dataset.id || '' } : null;
    }

    // refocus gives the keyboard back to the dialog once a redraw took away the control holding it (a
    // focusMark): to that control drawn anew (its data-lb, data-tool and data-id the same), else to the
    // dialog itself. The focus left on the page's body would take the lightbox's keys from it.
    refocus(mark) {
      if (!mark || mark.el.isConnected || !this.isTop()) return;
      const same = mark.lb && [...this.el.querySelectorAll(`[data-lb="${CSS.escape(mark.lb)}"]`)].find(el => (el.dataset.tool || '') === mark.tool && (el.dataset.id || '') === mark.id);
      (same || this.el).focus({ preventScroll: true });
    }

    prefetch() {
      const o = this.order(), at = o.indexOf(this.name);
      for (const n of [o[at - 1], o[at + 1]]) { const a = n && this.capture(n); if (a && a.kind === KINDS.image) new Image().src = a.url; }
    }

    go(how) {
      if (this.cmp) {
        const pairs = pairsOf(this.t), at = pairs.findIndex(p => p.after.name === this.name || p.before.name === this.name);
        if (!pairs.length) return;
        const i = how === 'first' ? 0 : how === 'last' ? pairs.length - 1 : Math.max(0, Math.min(pairs.length - 1, at + (how === 'next' ? 1 : -1)));
        if (i !== at) this.show(pairs[i].after.name);
        return;
      }
      const o = this.order(), at = o.indexOf(this.name);
      const i = how === 'first' ? 0 : how === 'last' ? o.length - 1 : Math.max(0, Math.min(o.length - 1, at + (how === 'next' ? 1 : -1)));
      if (i !== at) this.show(o[i]);
    }

    // roomForTwo maximizes the pane as the two sides first show side by side in a pane under
    // CMP_ROOM wide (Z6-26): two halves of a narrow pane show neither capture.
    roomForTwo() {
      const two = this.cmp && !this.swipe;
      if (two && !this.roomed && CB.panes && typeof CB.panes.maximized === 'function' && !CB.panes.maximized(slotHere()) && pane.getBoundingClientRect().width < CMP_ROOM) CB.panes.maximize(slotHere(), true);
      this.roomed = two;
    }

    toggleCompare() {
      const pair = pairOf(this.t, this.name);
      if (!this.cmp && !pair) { toast('This capture has no before or after to compare with', 2500); return; }
      this.cmp = !this.cmp;
      this.swipe = false;
      this.show(this.cmp ? pair.after.name : this.name);
    }

    // swipeable says whether the pair shown is the same shape, within SWIPE_RATIO, which Swipe needs.
    swipeable() {
      const pair = pairOf(this.t, this.name), a = pair && sizeOf(pair.before.a), b = pair && sizeOf(pair.after.a);
      return !!a && !!b && Math.abs(a.w / a.h - b.w / b.h) / (a.w / a.h) <= SWIPE_RATIO;
    }

    toggleSwipe() {
      if (!this.cmp) return;
      if (!this.swipe && !this.swipeable()) { toast('Swipe needs a before and an after of the same shape', 2500); return; }
      this.swipe = !this.swipe;
      this.show(this.name);
    }

    setTool(tool) {
      if (tool !== 'pan' && this.blocked()) return;
      this.tool = tool;
      for (const s of this.stages) s.el.dataset.tool = tool;
      this.drawTop();
      this.drawLayers();
    }

    // stageFailed follows a capture that does not show: Pan alone, without the transport or the hint.
    stageFailed() {
      for (const s of this.stages) s.el.dataset.tool = this.toolNow();
      this.drawTop();
      this.drawTransport();
      this.drawRail();
    }

    // ---- the top bar

    // drawTop draws the viewer's two lines: the back line (‹ the list, the capture's name, its place
    // in the list, ‹ ›), then the toolbar: how a state taken before and after shows (Before, After,
    // Side by side, Swipe), the tools, Fit and ⋯.
    drawTop() {
      const t = this.t, a = this.capture();
      if (!a) return;
      const mark = this.focusMark();
      const p = U.parseName(a.name, t.key), pair = pairOf(t, this.name), off = this.blocked(), tool = this.toolNow();
      const pairs = pairsOf(t), o = this.order(), at = this.cmp ? pairs.findIndex(x => pair && x.after.name === pair.after.name) : o.indexOf(a.name), n = this.cmp ? pairs.length : o.length;
      const crumb = P.crumb({ back: viewOf(t) === 'criteria' ? 'Criteria' : viewOf(t) === 'report' ? 'Report' : 'Captures', name: (this.cmp && pair ? pair.state : p.label) || a.name, pos: at >= 0 ? `${at + 1} of ${n}` : '', attr: 'data-lbn' });
      const on = this.cmp ? (this.swipe ? 'swipe' : 'sbs') : p.phase;
      const chip = (id, label, tip, disabled = false) => `<button class="pa-fc" data-lb="view" data-v="${id}" aria-pressed="${on === id}" title="${esc(tip)}"${disabled ? ' disabled' : ''}>${label}</button>`;
      const views = pair ? chip('before', 'Before', 'The capture taken before the change') + chip('after', 'After', 'The capture taken after it')
        + chip('sbs', 'Side by side', 'The before beside the after (C)') + chip('swipe', 'Swipe', this.swipeable() ? 'The after over the before, a divider to drag (S; [ and ] move it)' : 'Swipe needs a before and an after of the same shape', !this.swipeable()) : '';
      const TOOL_NAME = { pan: 'Pan', box: 'Draw a box to comment on', point: 'Drop a point to comment on' };
      // the tools stand in Swipe, off, saying why (w127d)
      const swiped = id => (this.swipe ? (id === 'pan' ? 'Panning is off in Swipe: a drag moves the divider' : 'Drawing is off in Swipe') : off && id !== 'pan' ? off : '');
      const tools = [['pan', 'Pan (V); Space and a drag pan with any tool', ICON.pan], ['box', 'Draw a box to comment on (B)', ICON.box], ['point', 'Drop a point to comment on (P)', ICON.point]].map(([id, tip, icon]) =>
        `<button class="pa-ib hit" data-lb="tool" data-tool="${id}" aria-pressed="${!this.swipe && tool === id}" aria-label="${esc(TOOL_NAME[id])}" title="${esc(swiped(id) || tip)}"${swiped(id) ? ' disabled' : ''}>${icon}</button>`).join('');
      this.top.innerHTML = `${crumb}<div class="pa-bar">${views}<span class="tp-sp"></span>${tools}<button class="pa-fc af-fitb" data-lb="fit" title="Fit (0); 1 is the actual size"><span class="pct"></span></button>`
        + `<button class="pa-ib hit" data-lb="more" title="More: zoom, Open original, Copy Path…" aria-label="More" aria-haspopup="menu" aria-expanded="false">${P.ic('more', 14)}</button></div>`;
      this.drawZoom();
      this.fitTools();
      this.refocus(mark);
    }

    drawZoom() { const pct = this.top.querySelector('.pct'), s = this.stages && this.stages[0]; if (pct && s) pct.textContent = s.fitted ? 'Fit' : `${Math.round(s.view.scale * 100)}%`; }

    // fitTools keeps the tool row whole: every tool shows while the row has room; in a row too narrow
    // the last of TOOL_GIVE that are there leave for the row's ⋯ (data-of; moreMenu lists them),
    // measured as drawn (artifactsutil.toolSplit). Nothing is ever cut at the row's edge.
    fitTools() {
      const bar = this.top && this.top.querySelector('.pa-bar'), more = bar && bar.querySelector('[data-lb="more"]');
      if (!bar || !more) return;
      const els = [...bar.querySelectorAll('[data-lb="view"], [data-lb="tool"], [data-lb="fit"]')];
      for (const el of els) el.removeAttribute('data-of');
      if (!bar.clientWidth) return;
      const cs = getComputedStyle(bar), gap = parseFloat(cs.columnGap) || 0, pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const room = bar.clientWidth - pad - more.getBoundingClientRect().width - 2 * gap;
      const out = new Set(U.toolSplit(els.map(el => ({ id: toolId(el), w: el.getBoundingClientRect().width })), room, { gap, order: TOOL_GIVE }));
      for (const el of els) if (out.has(toolId(el))) el.setAttribute('data-of', '');
    }

    viewChanged(stage, sync) {
      if (sync && this.cmp && this.lock && !this.swipe) for (const s of this.stages) if (s !== stage && s.size) { s.view = { ...stage.view }; s.fitted = stage.fitted; s.apply(false); }
      if (stage === this.stages[0]) this.drawZoom();
      if (this.swipe) this.drawDivider(stage);
      this.placeComposer();
    }

    drawDivider(stage) {
      let d = stage.el.querySelector('.af-divider');
      if (!this.swipe) { d?.remove(); return; }
      if (!d) {
        d = document.createElement('div');
        d.className = 'af-divider';
        d.title = 'Drag to compare ([ and ] move it)';
        stage.el.append(d);
        d.addEventListener('pointerdown', e => {
          e.stopPropagation();
          d.setPointerCapture(e.pointerId);
          const move = ev => { const r = stage.canvas.getBoundingClientRect(); stage.setCut((ev.clientX - r.left) / r.width * 100); };
          const up = () => { d.removeEventListener('pointermove', move); d.removeEventListener('pointerup', up); };
          d.addEventListener('pointermove', move);
          d.addEventListener('pointerup', up);
        });
      }
      const r = stage.canvas.getBoundingClientRect(), s = stage.el.getBoundingClientRect();
      Object.assign(d.style, { left: (r.left - s.left + r.width * stage.cut / 100) + 'px' });
    }

    // ---- the comments' regions and pins

    comments(name = this.name) { return U.pinsOf(mediaOf(this.t), name, { resolved: this.resolved }); }
    commentOf(id) { return mediaOf(this.t).find(c => c.id === id) || null; }

    // onFrame reports whether a comment's pin shows on the frame shown: its GIF frame, or within
    // VIDEO_NEAR of its video time; on a still image, always.
    onFrame(stage, c) {
      const now = stage.now(), m = c.media;
      if (!now || stage.motion.kind === 'img-gif') return true;
      if (m.frame != null && now.frame != null) return m.frame === now.frame;
      return m.time == null || Math.abs(m.time - now.time) <= VIDEO_NEAR;
    }

    // drawLayers draws each stage's regions and pins: the comments on its capture, a box being drawn,
    // a draft's box being moved, and the spot being written on.
    drawLayers() {
      for (const s of this.stages || []) {
        if (!s.size || !s.a) continue;
        const out = [];
        const region = (id, r, st, n, { movable = false, hot = false } = {}) => {
          const pt = r.shape === 'point', handles = movable && hot;
          out.push(`<div class="af-region${pt ? ' point' : ''}${movable ? ' movable' : ''}${hot ? ' hot' : ''}" data-st="${st}"${id ? ` data-id="${esc(id)}"` : ''} style="left:${r.x * 100}%;top:${r.y * 100}%;width:${(r.w || 0) * 100}%;height:${(r.h || 0) * 100}%"${movable ? ' title="Drag to move this draft\'s box"' : ''}>`
            + `<span class="af-pin" data-st="${st}"${id ? ` data-id="${esc(id)}"` : ''} title="${st === 'new' ? 'The comment being written' : ''}">${n}</span>`
            + (handles ? ['ne', 'sw', 'se'].map(c => `<span class="af-hd" data-c="${c}" style="left:${c.includes('w') ? 0 : 100}%;top:${c.includes('n') ? 0 : 100}%"></span>`).join('') : '') + '</div>');
        };
        const pins = this.swipe || s.seen ? [] : this.comments(s.a.name);
        for (const p of pins) {
          if (!this.onFrame(s, p.c) || (this.writing && this.writing.id === p.c.id)) continue;
          const moving = this.moving && this.moving.id === p.c.id ? this.moving.region : null;
          const movable = this.toolNow() === 'box' && p.st === 'draft' && p.c.media.shape === 'box';
          region(p.c.id, moving || p.c.media, p.st, p.n, { movable, hot: this.picked === p.c.id });
        }
        const w = this.writing && this.writing.stage === s ? this.writing : this.drawing && this.drawing.stage === s ? this.drawing : null;
        if (w && w.region) region(w.id || '', w.region, w.id ? 'draft' : 'new', w.id ? (pins.find(p => p.c.id === w.id) || {}).n || '' : pins.length + 1, { hot: !!w.id });
        s.layer.innerHTML = out.join('');
      }
      this.drawTicks();
    }

    hover(e, on) {
      const pin = e.target.closest('[data-id]');
      if (!pin || (e.relatedTarget && pin.contains(e.relatedTarget))) return;
      for (const el of this.el.querySelectorAll(`[data-id="${CSS.escape(pin.dataset.id)}"]`)) el.classList.toggle('hot', on || this.picked === pin.dataset.id);
      for (const el of this.rail.querySelectorAll(`.cb-cm[data-id="${CSS.escape(pin.dataset.id)}"]`)) el.classList.toggle('hot', on);
    }

    // pick picks a comment: its pin and its card, the card brought into view, flashing.
    pick(id, { seek = false } = {}) {
      this.picked = id;
      const c = id && this.commentOf(id);
      if (c && seek && (c.media.time != null || c.media.frame != null)) this.stages[0].seek({ time: c.media.time, frame: c.media.frame });
      this.drawLayers();
      const card = id && this.rail.querySelector(`.cb-cm[data-id="${CSS.escape(id)}"]`);
      if (card) {
        reveal(card.closest('.af-card') || card, this.rail);
        card.classList.remove('cb-cm-flash');
        void card.offsetWidth;
        card.classList.add('cb-cm-flash');
      }
    }

    stepComment(dir) {
      const pins = this.comments();
      if (!pins.length) { toast('No comments on this capture', 1500); return; }
      const at = pins.findIndex(p => p.c.id === this.picked);
      this.pick(pins[(at + dir + pins.length) % pins.length].c.id, { seek: true });
    }

    // ---- writing a comment

    composing() { return !!this.writing && !!String(this.writing.el.querySelector('textarea').value || '').trim(); }
    flashComposer() { const ta = this.writing && this.writing.el.querySelector('textarea'); if (ta) ta.focus(); }

    // discardWriting closes the box being written, then runs then, asking nothing: with text typed in
    // it an Undo (this tab's) puts the box back as it was (rewrite).
    discardWriting(then = () => {}) {
      const w = this.writing, ta = w && w.el.querySelector('textarea');
      const typed = !!ta && !!ta.value.trim() && ta.value.trim() !== (w.orig || '');
      this.endWriting();
      then();
      if (typed) CB.reviews.discardedComment(() => this.rewrite(w));
    }

    // rewrite puts a box closed with text typed in it back, as it was: in place while this lightbox
    // still shows its capture, else in the lightbox opened at that capture again, the words typed in
    // a new box; a capture gone is a failure saying so, the words in it for its Copy.
    rewrite(w) {
      const ta = w.el.querySelector('textarea'), typed = ta ? ta.value : '', name = w.stage.a && w.stage.a.name, t = this.t;
      const here = !this.closed && this.el.isConnected && this.stages.includes(w.stage) && w.stage.el.isConnected && !!w.stage.a && w.stage.a.name === name;
      if (!here) {
        if (!t.listing || !captureOf(t, name)) { CB.notify.fail({ key: t.key, text: 'Not brought back: the capture the comment was on is gone', also: typed }); return; }
        if (!shown()) showPane();
        openLightbox(t, name);
        const box = lb, stage = box && box.t === t && (box.stages.find(s => s.a && s.a.name === name) || box.stages[0]);
        if (stage) stage.whenSized(() => box.writeAgain(w, stage, typed));
        return;
      }
      if (this.writing) { toast('Save or cancel the comment being written first, then undo', 4000); return; }
      w.stage.el.append(w.el);
      this.writing = w;
      this.drawLayers();
      this.drawRail();
      this.placeComposer();
      requestAnimationFrame(() => { const ta = w.el.querySelector('textarea'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
    }

    // writeAgain opens a new box for what w was writing (a comment on its region, or the edit of its
    // comment) on stage, the words typed in it.
    writeAgain(w, stage, typed) {
      if (this.writing) { toast('Save or cancel the comment being written first, then undo', 4000); return; }
      if (!w.id) { this.compose(stage, w.region, { text: typed }); return; }
      const c = this.commentOf(w.id);
      if (c) this.edit(c, { text: typed });
      else CB.notify.fail({ key: this.t.key, text: 'Not brought back: the comment was deleted meanwhile', also: typed });
    }

    endWriting() {
      if (!this.writing) return;
      this.writing.el.remove();
      this.writing = null;
      this.el.focus({ preventScroll: true });
      if (this.stale) { this.show(this.name); return; }
      this.drawLayers();
      this.drawRail();
    }

    // dropClickedPoint closes the box a click's point opened when a second click makes the two a
    // double-click, which fits or zooms instead, unless something was typed in it.
    dropClickedPoint() {
      const w = this.writing;
      if (w && w.clicked && !w.id && !this.composing() && performance.now() - w.at < DOUBLE_CLICK) this.endWriting();
    }

    // compose opens the box a comment on a spot is written in, beside its region, as review.js's
    // composer (CB.reviews.composer): a draft of kind media saved in the review of the ticket's space.
    // clicked: a click dropped its point, which a double-click takes back (dropClickedPoint).
    compose(stage, region, { clicked = false, text = '' } = {}) {
      if (this.writing) { this.discardWriting(() => this.el.isConnected && this.compose(stage, region, { clicked, text })); return; }
      const a = stage.a, size = stage.size, firstOnly = a.kind === KINDS.animation && (!stage.motion || stage.motion.kind === 'img-gif');
      let w = null;
      const el = CB.reviews.composer({
        title: R.spotLabel({ ...region, width: size.w, height: size.h }) + (stage.now() && !firstOnly ? ` · ${R.frameLabel(this.frameOf(stage))}` : ''),
        placeholder: 'Feedback for the agent', text, orig: '',
        onSave: body => this.saveNew(stage, region, body),
        onCancel: () => this.endWriting(),
        onReopen: () => this.rewrite(w),
      });
      el.classList.add('af-composer');
      if (firstOnly) el.querySelector('.cb-cm-head').insertAdjacentHTML('afterend', '<div class="af-cnote">Comments on this GIF go on its first frame in this browser</div>');
      stage.el.append(el);
      w = this.writing = { stage, region, el, clicked, at: performance.now() };
      if (stage.playing()) stage.togglePlay();
      this.drawLayers();
      this.drawRail();
      this.placeComposer();
      requestAnimationFrame(() => el.querySelector('textarea').focus());
    }

    // edit opens the box of a comment's body, beside its region.
    edit(c, { text = c.body } = {}) {
      if (this.writing) { this.discardWriting(() => this.el.isConnected && this.edit(c, { text })); return; }
      const s = this.stages.find(x => x.a && x.a.name === c.media.name) || this.stages[0], space = spaceOf(this.t.key);
      let w = null;
      const el = CB.reviews.composer({
        title: `Edit comment · ${R.mediaPlace(c)}`, placeholder: '', text, orig: c.body || '', draft: c.status === 'draft' && !c.round,
        onSave: async body => { await CB.reviews.update(space, c.id, { body }); this.endWriting(); },
        onCancel: () => this.endWriting(),
        onReopen: () => this.rewrite(w),
      });
      el.classList.add('af-composer');
      s.el.append(el);
      w = this.writing = { stage: s, region: c.media, el, id: c.id, orig: c.body };
      this.drawLayers();
      this.placeComposer();
      requestAnimationFrame(() => { const ta = el.querySelector('textarea'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
    }

    // placeComposer floats the box being written beside its region: on its right, else its left,
    // else below it, within the stage.
    placeComposer() {
      const w = this.writing;
      if (!w || !w.stage.size) return;
      const s = w.stage, v = s.view, r = w.region, room = s.room(), el = w.el, cw = Math.min(COMPOSER_W, room.w - 16), ch = el.offsetHeight || 160;
      const x0 = v.x + r.x * s.size.w * v.scale, y0 = v.y + r.y * s.size.h * v.scale, x1 = x0 + (r.w || 0) * s.size.w * v.scale, y1 = y0 + (r.h || 0) * s.size.h * v.scale;
      let left, top;
      if (x1 + GAP + cw <= room.w - 8) { left = x1 + GAP; top = y0 - 8; } else if (x0 - GAP - cw >= 8) { left = x0 - GAP - cw; top = y0 - 8; } else { left = x0; top = y1 + GAP; }
      el.style.width = cw + 'px';
      el.style.left = Math.round(Math.max(8, Math.min(room.w - cw - 8, left))) + 'px';
      el.style.top = Math.round(Math.max(8, Math.min(room.h - ch - 8, top))) + 'px';
    }

    // frameOf is the frame a comment on a GIF or a video goes on: {time, frame}.
    frameOf(stage) {
      const now = stage.now();
      return now ? { time: Math.round(now.time * 1000) / 1000, ...(now.frame != null ? { frame: now.frame } : {}) } : {};
    }

    // saveNew saves a comment on a spot: on a PNG or a JPEG as it is; on a GIF, a video or a WebP image
    // on the still of the frame shown, uploaded first, with its time and a GIF's frame. A refusal shows
    // in the box, the region staying drawn; the review's refusal of the space as no ticket's turns the
    // comments off, saying why.
    async saveNew(stage, region, body) {
      const t = this.t, a = stage.a, space = spaceOf(t.key);
      const media = { key: t.key, name: a.name, shape: region.shape, x: region.x, y: region.y, ...(region.shape === 'box' ? { w: region.w, h: region.h } : {}) };
      if (a.kind !== KINDS.image || a.type === 'image/webp') {
        const still = await stage.still(t.key);
        media.still = still.path;
        if (a.kind !== KINDS.image) Object.assign(media, stage.motion && stage.motion.kind !== 'img-gif' ? this.frameOf(stage) : { time: 0, ...(a.kind === KINDS.animation ? { frame: 0 } : {}) });
      }
      try {
        const c = await CB.reviews.add(space, { kind: R.MEDIA, media, body });
        this.endWriting();
        this.picked = c.id;
        this.drawLayers();
      } catch (e) {
        if (e.status === 400 && /ticket's workspace/.test(e.message || '')) { t.refused = `Comments on captures need the ticket's review: ${e.message}`; this.setTool('pan'); }
        throw e;
      }
    }

    async moveComment(c, region) {
      try { await CB.reviews.update(spaceOf(this.t.key), c.id, { media: { shape: region.shape, x: region.x, y: region.y, w: region.w, h: region.h } }); } catch (e) { CB.notify.fail({ text: `Cannot move the comment: ${e.message || e}` }); }
      this.drawLayers();
    }

    // ---- the transport of a GIF or a video

    // A recording compared or broken keeps its transport, off and saying why (w127d); a still has none.
    drawTransport() {
      const s = this.stages[0], m = !this.cmp && s && s.motion;
      const on = !!m && m.kind !== 'img-gif' && !s.broken, motion = !!s && !!s.motion && s.motion.kind !== 'img-gif';
      this.transport.classList.toggle('hidden', !on && !motion);
      this.transport.toggleAttribute('data-off', !on && motion);
      if (!on && motion) {
        const why = this.cmp ? 'Playback is off while comparing' : 'This recording does not play';
        this.transport.innerHTML = [['play', ICON.play, 'Play'], ['back', ICON.back, 'Previous frame'], ['fwd', ICON.fwd, 'Next frame']].map(([id, icon, name]) => `<button class="icon-btn" data-lb="${id}" disabled aria-label="${name}" title="${why}">${icon}</button>`).join('')
          + `<span class="af-time" title="${why}">Not playing</span>`;
        return;
      }
      if (!on) { this.transport.innerHTML = ''; return; }
      const mark = this.focusMark();
      this.transport.innerHTML = `<button class="icon-btn" data-lb="play" title="Play / pause (Space)">${ICON.play}</button>`
        + `<button class="icon-btn" data-lb="back" title="Previous ${m.kind === 'gif' ? 'frame' : '1/30 s'} (,)">${ICON.back}</button><button class="icon-btn" data-lb="fwd" title="Next ${m.kind === 'gif' ? 'frame' : '1/30 s'} (.)">${ICON.fwd}</button>`
        + '<span class="af-time"></span><div class="af-scrub" title="Seek"><div class="fill"></div><div class="knob"></div></div>'
        + `<select class="af-speed" data-lb="speed" title="Speed">${SPEEDS.map(v => `<option value="${v}"${v === (m.speed || 1) ? ' selected' : ''}>${v}×</option>`).join('')}</select>`;
      const scrub = $('.af-scrub', this.transport);
      scrub.addEventListener('pointerdown', e => {
        if (e.target.closest('.tick') || !(s.now() || {}).duration) return;
        scrub.setPointerCapture(e.pointerId);
        const seek = ev => { const r = scrub.getBoundingClientRect(), now = s.now(), k = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)); if (now) s.seek({ time: k * now.duration }); };
        const up = () => { scrub.removeEventListener('pointermove', seek); scrub.removeEventListener('pointerup', up); };
        seek(e);
        scrub.addEventListener('pointermove', seek);
        scrub.addEventListener('pointerup', up);
      });
      this.motionChanged(s);
      this.refocus(mark);
    }

    // motionChanged follows a GIF or a video playing or stepping: the time, the scrubber, and the
    // pins of the frame shown.
    motionChanged(stage) {
      if (stage !== this.stages[0] || this.transport.classList.contains('hidden') || this.transport.hasAttribute('data-off')) { this.drawLayers(); return; }
      const now = stage.now(), time = $('.af-time', this.transport);
      if (!now || !time) return;
      $('[data-lb="play"]', this.transport).innerHTML = stage.playing() ? ICON.pause : ICON.play;
      for (const b of this.transport.querySelectorAll('[data-lb="back"], [data-lb="fwd"]')) b.disabled = stage.playing();
      time.textContent = R.clockText(now.time) + (now.frame != null ? ` · frame ${now.frame} of ${now.count}` : '');
      const k = now.duration ? Math.min(1, now.time / now.duration) : 0, scrub = $('.af-scrub', this.transport);
      scrub.classList.toggle('off', !now.duration);
      scrub.title = now.duration ? 'Seek' : 'This video does not say how long it is until it has played through: seeking waits for that';
      $('.fill', scrub).style.width = k * 100 + '%';
      $('.knob', scrub).style.left = k * 100 + '%';
      this.drawLayers();
    }

    drawTicks() {
      const scrub = $('.af-scrub', this.transport), s = this.stages && this.stages[0], now = s && s.now();
      if (!scrub || !now || !now.duration) return;
      for (const t of scrub.querySelectorAll('.tick')) t.remove();
      for (const p of this.comments()) {
        const m = p.c.media, at = m.frame != null && s.motion.kind === 'gif' ? U.frameStart(s.motion.delays, m.frame) / 1000 : m.time;
        if (at == null) continue;
        scrub.insertAdjacentHTML('beforeend', `<span class="tick" data-st="${p.st}" data-tick="${esc(p.c.id)}" style="left:${Math.min(100, (at / now.duration) * 100)}%" title="${esc(`${p.n}: ${R.mediaPlace(p.c)}`)}"></span>`);
      }
    }

    // ---- the rail

    drawRail() {
      const t = this.t, a = this.capture(), m = modelOf(t);
      if (!a || this.cmp) return;
      const mark = this.focusMark();
      const pins = this.comments(), off = this.off(), space = spaceOf(t.key), top = this.rail.scrollTop;
      const p = U.parseName(a.name, t.key), round = m.rounds.rounds.find(r => r.id === m.rounds.of.get(a.name)), s = sizeOf(a), pair = pairOf(t, a.name);
      const mate = pair ? (pair.after.name === a.name ? pair.before : pair.after) : null;
      const cited = [...new Set(m.where.flatMap(w => { const c = w.cites.get(a.name); return c ? c.criteria : []; }))];
      const none = !off && !pins.length;
      this.rail.innerHTML = `<div class="af-rail-sec af-rail-cm"${none ? ' data-none' : ''}><div class="af-rail-h">Comments <span class="af-n">${pins.length}</span><span class="spacer"></span>`
        + `<label class="af-check"><input type="checkbox" data-lb="resolved"${this.resolved ? ' checked' : ''}>Show resolved</label></div>`
        + (off ? `<div class="af-rail-off">${esc(off)}</div>` : pins.length ? '' : this.blocked() ? `<div class="af-rail-none">${esc(this.blocked())}.</div>`
          : `<div class="af-rail-none">${this.tool === 'pan' ? 'Pick Box or Point, then draw' : 'Drag on the capture to draw a box, or click to drop a point'}, to comment on it.</div>`)
        + '<div class="af-cards"></div></div>'
        + `<div class="af-rail-sec af-rail-facts"${this.facts ? ' data-open' : ''}><button class="af-rail-h" data-lb="facts" aria-expanded="${!!this.facts}" title="What this capture is">${P.ic('chevr', 12, 'tp-ic')}This capture</button><dl class="af-facts">`
        + `<dt>File</dt><dd><span class="af-fname" title="${esc(U.shortPath(a.path))}">${esc(a.name)}</span>${a.gone ? '<span class="af-warn">gone</span>' : ''}${P.iconBtn('copy', { tip: 'Copy the path', size: 13, data: { lb: 'copy-path' } })}</dd>`
        + `<dt>Image</dt><dd>${s ? `${s.w}×${s.h} ` : ''}${esc(U.typeLabel(p.ext))} · ${esc(R.sizeText(a.size))}</dd>`
        + `${round ? `<dt>Run</dt><dd title="${esc(round.sub)}">${esc(round.label)}</dd>` : ''}`
        + `${mate ? `<dt>Pair</dt><dd><button class="act" data-lb="compare" title="${esc(mate.name)}">Compare with the ${esc(String(PHASE_TAG[mate.p.phase]).toLowerCase())}</button></dd>` : ''}`
        + `${cited.length ? `<dt>Cited by</dt><dd>${esc(cited.join(', '))}</dd>` : ''}`
        + `<dt>Captured</dt><dd title="${esc(fullTime(a.modified))}">${esc(ago(a.modified))}</dd></dl></div>`;
      const cards = $('.af-cards', this.rail);
      for (const pin of pins) cards.append(this.card(pin, space));
      if (this.writing && !this.writing.id) cards.insertAdjacentHTML('beforeend', `<div class="af-writing"><span class="af-pin" data-st="new">${pins.length + 1}</span>Writing a comment on a ${this.writing.region.shape === 'point' ? 'point' : 'box'}…</div>`);
      this.rail.scrollTop = top;
      const st = reviewOf(t), sb = R.submitButton(st, t.key), next = st ? R.nextRound(st).n : 1;
      // no Submit and no instructions here: the header keeps the one primary and says where the drafts go
      this.foot.innerHTML = off ? `<div class="why">${esc(off)}</div>` : sb.badge ? `<div class="why">${sb.badge} draft${sb.badge === 1 ? '' : 's'} for round ${next}</div>` : '';
      this.refocus(mark);
    }

    // card is a comment's card in the rail (CB.reviews.cardOf): its pin's number, its status, where
    // it is, its age and actions, its Markdown; under it the annotated copy, cropped around the spot,
    // and, outdated, why, with what it was left on.
    card(pin, space) {
      const c = pin.c, box = document.createElement('div');
      box.className = 'af-card';
      const card = CB.reviews.cardOf(c);
      card.querySelector('.cb-cm-head').insertAdjacentHTML('afterbegin', `<span class="af-pin" data-st="${pin.st}" data-id="${esc(c.id)}">${pin.n}</span>`);
      const where = card.querySelector('.cb-cm-where');
      if (where) where.title = where.textContent;
      const gone = !!(this.capture(c.media.name) || {}).gone;
      if (c.status === 'outdated' || gone) {
        const why = gone || c.media.gone === 'missing' ? `${c.media.name} is gone from its folder since this comment.` : `${c.media.name} was captured again after this comment.`;
        card.insertAdjacentHTML('beforeend', `<div class="af-gone">${esc(why)} <button data-lb="seen" data-id="${esc(c.id)}">Show what you commented on</button></div>`);
      }
      box.append(card);
      const crop = this.cropOf(c, pin);
      if (crop) box.insertAdjacentHTML('beforeend', `<div class="af-anno"><div class="crop" data-lb="seen" data-id="${esc(c.id)}" title="${crop.plain ? 'The spot on the capture' : 'The annotated copy the agent opens: the spot drawn into the capture'}" style="${crop.style}">${crop.mark}</div></div>`);
      box.dataset.space = space;
      return box;
    }

    // cropOf is a comment's capture cropped around its spot, at least CROP_MIN of the image wide:
    // {style, mark, plain}. A still capture as it was commented on shows plain, its spot marked by the
    // pin the viewer draws (Z6-25: the annotated copy's ring is the agent's); else the annotated copy,
    // the one thing left of what it was left on. null with neither.
    cropOf(c, pin = {}) {
      const m = c.media, W = +m.width, H = +m.height, { url, plain } = U.cropSource(m, this.capture(m.name), c.status);
      if (!url || !W || !H) return null;
      const px = R.spotPixels(m), box = m.shape === 'point' ? { x0: px.x, y0: px.y, x1: px.x, y1: px.y } : px;
      const margin = Math.max(24, Math.min(W, H) * 0.06), cw = Math.min(W, Math.max(CROP_MIN, box.x1 - box.x0 + 2 * margin));
      const cx = Math.max(0, Math.min(W - cw, (box.x0 + box.x1) / 2 - cw / 2));
      const ch = Math.min(H, Math.max(box.y1 - box.y0 + 2 * margin, Math.min(cw * CROP_H_MAX / CROP_W, H))), cy = Math.max(0, Math.min(H - ch, (box.y0 + box.y1) / 2 - ch / 2));
      const pos = (at, len, all) => (all > len ? (at / (all - len)) * 100 : 0), pct = (v, len) => ((v / len) * 100).toFixed(3) + '%';
      const style = `aspect-ratio:${cw.toFixed(1)}/${ch.toFixed(1)};background-image:url(&quot;${esc(url)}&quot;);background-size:${((W / cw) * 100).toFixed(3)}% auto;`
        + `background-position:${pos(cx, cw, W).toFixed(3)}% ${pos(cy, ch, H).toFixed(3)}%`;
      const pt = m.shape === 'point', st = pin.st || 'open';
      const mark = plain ? `<div class="af-region${pt ? ' point' : ''}" data-st="${esc(st)}" style="left:${pct(box.x0 - cx, cw)};top:${pct(box.y0 - cy, ch)};width:${pt ? 0 : pct(box.x1 - box.x0 + 1, cw)};height:${pt ? 0 : pct(box.y1 - box.y0 + 1, ch)}"><span class="af-pin" data-st="${esc(st)}">${esc(String(pin.n || ''))}</span></div>` : '';
      return { style, mark, plain };
    }

    // seen shows in the stage what a comment was left on, an outdated one's above all: its annotated
    // copy, labelled, until Back to the capture.
    seen(c) {
      const s = this.stages[0], a = this.capture();
      if (!c || !c.media.annotatedUrl || this.cmp || !a) return;
      s.show({ ...a, kind: KINDS.image, type: 'image/png', url: c.media.annotatedUrl, width: c.media.width, height: c.media.height });
      s.seen = true;
      const n = (this.comments().find(p => p.c.id === c.id) || {}).n || '';
      s.el.querySelector('.af-stage-lbl')?.remove();
      s.el.insertAdjacentHTML('beforeend', a.gone ? `<div class="af-stage-lbl"><span title="${esc(a.path)}">${esc(goneWords(a))}: the annotated copy kept with comment ${n}</span></div>`
        : `<div class="af-stage-lbl"><span>What you commented on: the annotated copy kept with comment ${n}</span><button class="tbtn" data-lb="back-to">Back to the capture</button></div>`);
      this.drawTransport();
      this.drawLayers();
      this.toolsChanged();
    }

    // ---- the filmstrip

    drawFilm() {
      if (this.cmp) return;
      const mark = this.focusMark();
      const t = this.t, g = t.gallery || { sections: [] }, parts = [], keep = this.film.scrollLeft;
      const tag = a => { const p = U.parseName(a.name, t.key); return p.phase === 'before' ? 'B' : p.phase === 'after' ? 'A' : (p.lead || '·').slice(0, 1).toUpperCase(); };
      g.sections.forEach((s, i) => {
        const names = [];
        for (const grp of s.groups) for (const x of grp.rows || grp.items) for (const n of grp.rows ? [x.before.name, x.after.name] : [x.name]) if (!names.includes(n)) names.push(n);
        if (i) parts.push('<span class="af-film-sep"></span>');
        parts.push(`<span class="af-film-lbl" title="${esc(s.round.label)}">${esc(s.round.id === U.GONE ? 'Gone' : s.round.label.replace(/^Review round /, 'Round '))}</span>`);
        for (const n of names) {
          const a = this.capture(n);
          if (!a) continue;
          const sz = sizeOf(a) || { w: 16, h: 10 }, w = Math.round(Math.max(40, Math.min(120, 64 * sz.w / sz.h)));
          const media = a.kind === KINDS.video ? `<video preload="metadata" muted src="${esc(a.url)}#t=0.1"></video>` : `<img alt="" loading="lazy" src="${esc(a.thumbs ? `${a.url}&thumb=240` : a.url)}">`;
          parts.push(`<div class="af-thumb${n === this.name ? ' cur' : ''}" data-name="${esc(n)}" title="${esc(n)}" style="width:${w}px">${media}<span class="af-tag">${tag(a)}</span></div>`);
        }
      });
      parts.push('<span class="af-film-keys">← → captures · N next comment · C compare</span>');
      this.film.innerHTML = parts.join('');
      this.film.scrollLeft = keep;
      const cur = this.film.querySelector('.af-thumb.cur');
      if (cur) { const r = cur.getBoundingClientRect(), f = this.film.getBoundingClientRect(); if (r.left < f.left || r.right > f.right) this.film.scrollLeft += r.left - f.left - f.width / 2 + r.width / 2; }
      this.refocus(mark);
    }

    // ---- input

    click(e) {
      const pin = e.target.closest('.af-pin[data-id]');
      if (pin && !e.target.closest('.af-card')) { this.pick(pin.dataset.id, { seek: true }); return; }
      const tick = e.target.closest('[data-tick]');
      if (tick) { this.pick(tick.dataset.tick, { seek: true }); return; }
      const thumb = e.target.closest('.af-thumb[data-name]');
      if (thumb) { this.show(thumb.dataset.name); return; }
      const cardAct = e.target.closest('.af-card .cb-cm-act[data-c]');
      if (cardAct) {
        const c = this.commentOf(cardAct.closest('.cb-cm').dataset.id);
        if (c) CB.reviews.act(spaceOf(this.t.key), c, cardAct.dataset.c, x => this.edit(x));
        return;
      }
      const card = e.target.closest('.af-card .cb-cm[data-id]');
      if (card && !e.target.closest('a, button')) { this.pick(card.dataset.id, { seek: true }); return; }
      const nb = e.target.closest('[data-lbn]');
      if (nb) { ({ back: () => this.close({ force: !splitOn(this.t) }), prev: () => this.go('prev'), next: () => this.go('next') }[nb.dataset.lbn] || (() => {}))(); return; }
      const b = e.target.closest('[data-lb]');
      if (!b || b.disabled) return;
      const s = this.stages[0], a = this.capture();
      ({
        close: () => this.close(),
        view: () => this.setMode(b.dataset.v),
        tool: () => this.setTool(b.dataset.tool),
        in: () => s.zoomTo(s.view.scale * ZOOM_STEP),
        out: () => s.zoomTo(s.view.scale / ZOOM_STEP),
        fit: () => s.fit(),
        actual: () => s.zoomTo(1),
        compare: () => this.toggleCompare(),
        sbs: () => { if (this.swipe) this.toggleSwipe(); },
        swipe: () => { if (!this.swipe) this.toggleSwipe(); },
        lock: () => { this.lock = !this.lock; this.drawTop(); },
        more: () => this.moreMenu(b),
        'copy-path': () => a && copy(a.path, 'the path of ' + a.name),
        facts: () => { this.facts = !this.facts; store.set('af.facts', this.facts); this.drawRail(); },
        original: () => a && open(a.url, '_blank', 'noopener'),
        play: () => s.togglePlay(),
        back: () => s.stepMotion(-1),
        fwd: () => s.stepMotion(1),
        seen: () => this.seen(this.commentOf(b.dataset.id)),
        'back-to': () => this.show(this.name),
      }[b.dataset.lb] || (() => {}))();
    }

    change(e) {
      if (e.target.matches('[data-lb="resolved"]')) { this.resolved = e.target.checked; this.drawRail(); this.drawLayers(); }
      if (e.target.matches('[data-lb="speed"]')) this.stages[0].setSpeed(+e.target.value);
    }

    // setMode shows a state taken before and after one of four ways: its before, its after, the two
    // side by side, or the after swiped over the before.
    setMode(mode) {
      const pair = pairOf(this.t, this.name);
      if (!pair) return;
      if (mode === 'before' || mode === 'after') { this.cmp = this.swipe = false; this.show(pair[mode].name); return; }
      if (mode === 'swipe' && !this.swipeable()) { toast('Swipe needs a before and an after of the same shape', 2500); return; }
      this.cmp = true;
      this.swipe = mode === 'swipe';
      this.show(pair.after.name);
    }

    moreMenu(anchor) {
      const t = this.t, a = this.capture(), c = this.picked && this.commentOf(this.picked);
      if (!a) return;
      const item = (label, action, title = '') => ({ html: `<span class="mcheck"></span><span>${esc(label)}</span>`, action, title });
      const p = U.parseName(a.name, t.key), others = p.pair ? list(t.listing.artifacts).filter(x => x.name !== a.name && U.parseName(x.name, t.key).pair === p.pair) : [];
      const folded = [...this.top.querySelectorAll('.pa-bar > [data-of]')].map(el => {
        const id = toolId(el), sel = el.dataset.lb === 'fit' ? '[data-lb="fit"]' : el.dataset.lb === 'view' ? `[data-lb="view"][data-v="${id}"]` : `[data-lb="tool"][data-tool="${id}"]`;
        return { html: `<span class="mcheck">${el.getAttribute('aria-pressed') === 'true' ? '✓' : ''}</span><span>${esc(TOOL_NAME[id] || id)}</span>`, title: el.title, disabled: el.disabled, tool: id,
          action: () => { const b = this.top.querySelector(`.pa-bar > ${sel}`); if (b && !b.disabled) b.click(); } };
      });
      showMenu(anchor, [
        ...(folded.length ? [...folded, 'sep'] : []),
        a.gone ? item('Open the annotated copy', () => open(a.url, '_blank', 'noopener'), 'The capture is gone from its folder: this is what is kept of it')
          : item('Open original', () => open(a.url, '_blank', 'noopener'), 'Open the capture in a new tab'),
        item('Copy path', () => copy(a.path, 'the path of ' + a.name)),
        ...(c && c.media.annotated ? [item('Copy the annotated copy\'s path', () => copy(c.media.annotated, 'the annotated copy\'s path'), 'The copy the agent opens, the spot drawn')] : []),
        item('Show in captures', () => { this.close({ force: !splitOn(t) }); if (viewOf(t) !== 'gallery') setView(t, 'gallery'); select(t, a.name, { focus: true }); }),
        'sep', item('Zoom in', () => this.stages[0].zoomTo(this.stages[0].view.scale * ZOOM_STEP), '+'), item('Zoom out', () => this.stages[0].zoomTo(this.stages[0].view.scale / ZOOM_STEP), '−'),
        item('Actual size', () => this.stages[0].zoomTo(1), '1'), ...(this.cmp && !this.swipe ? [item(this.lock ? 'Free the two sides' : 'Link the two sides', () => { this.lock = !this.lock; }, 'Zoom and scroll move both sides (L)')] : []),
        ...(CB.panes && typeof CB.panes.maximized === 'function' ? [item(CB.panes.maximized(slotHere()) ? 'Restore the pane' : 'Maximize the pane', () => CB.panes.maximize(slotHere(), !CB.panes.maximized(slotHere())), 'The big view is the pane maximized')] : []),
        ...(others.length ? ['sep', ...others.map(x => item(`Show the ${U.parseName(x.name, t.key).phase}`, () => this.show(x.name), `${x.name} · ${fullTime(x.modified)}`))] : []),
      ]);
    }

    // key runs the lightbox's keys (artifactsutil.lbKey); Space held pans, released without a drag
    // plays a GIF or a video. While the ⋯ menu shows, Esc closes it, which the focus left on ⋯.
    key(e) {
      if (e.defaultPrevented) return;
      if (!$('#menu').classList.contains('hidden')) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideMenu(); }
        return;
      }
      const s = this.stages[0], inComposer = !!e.target.closest('.af-composer'), field = !!e.target.closest('input, select, textarea');
      const mode = { compare: this.cmp, swipe: this.swipe, drawing: !!this.drag, composer: inComposer || (field && e.key !== 'Escape'), button: !!e.target.closest('button, a[href]'),
        motion: !!s.motion && s.motion.kind !== 'img-gif' && !this.cmp, paused: !s.playing(), pin: !!this.picked && (this.commentOf(this.picked) || {}).status === 'draft' };
      const action = U.lbKey(e, mode);
      if (!action || (field && action !== 'close')) return;
      e.preventDefault();
      e.stopPropagation();
      if (action === 'space') { if (!e.repeat) { this.space = true; this.spaceDragged = false; for (const st of this.stages) st.el.classList.add('panning'); } return; }
      ({
        close: () => this.close(),
        cancelDraw: () => { if (this.drag) this.drag.cancel(); },
        closeComposer: () => this.discardWriting(),
        leaveCompare: () => this.toggleCompare(),
        prev: () => this.go('prev'), next: () => this.go('next'), first: () => this.go('first'), last: () => this.go('last'),
        zoomIn: () => s.zoomTo(s.view.scale * ZOOM_STEP), zoomOut: () => s.zoomTo(s.view.scale / ZOOM_STEP), fit: () => s.fit(), actual: () => s.zoomTo(1),
        pan: () => this.setTool('pan'), box: () => this.setTool('box'), point: () => this.setTool('point'),
        compare: () => this.toggleCompare(), swipe: () => this.toggleSwipe(), lock: () => { this.lock = !this.lock; this.drawTop(); },
        dividerLeft: () => s.setCut(s.cut - SWIPE_STEP), dividerRight: () => s.setCut(s.cut + SWIPE_STEP),
        nextComment: () => this.stepComment(1), prevComment: () => this.stepComment(-1),
        editComment: () => { const c = this.commentOf(this.picked); if (c) this.edit(c); },
        deleteComment: () => { const c = this.commentOf(this.picked); if (c) CB.reviews.act(spaceOf(this.t.key), c, 'delete'); },
        stepBack: () => s.stepMotion(-1), stepForward: () => s.stepMotion(1),
      }[action] || (() => {}))();
    }

    keyUp(e) {
      if (e.key !== ' ' || !this.space) return;
      this.space = false;
      for (const st of this.stages) st.el.classList.remove('panning');
      const s = this.stages[0];
      if (!this.spaceDragged && s.motion && s.motion.kind !== 'img-gif' && !this.cmp && !e.target.closest('input, textarea, select')) s.togglePlay();
    }
  }

  // openLightbox opens the lightbox on a capture, compared with its pair with compare, in the
  // gallery's order (that of its filters, though the Report shows).
  function openLightbox(t, name, { compare = false, auto = false } = {}) {
    if (!t.listing || !captureOf(t, name)) return;
    ensureGallery(t);
    if (lb && lb.t === t) {
      if (compare !== lb.cmp && (!compare || pairOf(t, name))) { lb.cmp = compare; lb.swipe = false; }
      lb.show(name);
      if (!auto && !splitOn(t)) { lb.auto = false; lb.el.focus({ preventScroll: true }); }
      return;
    }
    if (lb) lb.close({ force: true });
    if (lb) return;
    lb = new Lightbox(t, name, { compare, auto: auto || splitOn(t) });
  }

  // nav is the pane's push / back stack (CB.pane.stack): narrow, the viewer takes the pane's place
  // under its back line; Esc and its ‹ return to the list.
  const nav = CB.pane.stack(() => $('.qa', pane));

  // mountViewer puts the viewer where the pane's width has it: beside the list in the wide pane (the
  // list, the capture, its comments), else over the pane as a pushed view.
  function mountViewer(v) {
    const root = $('.qa', pane);
    if (!root || !$('.tp-main', root)) return;
    const split = splitOn(v.t);
    root.classList.toggle('qa-split', split);
    if (split) { nav.drop(v.el); v.el.classList.remove('pa-view'); if (v.el.parentElement !== root) root.append(v.el); }
    else if (nav.top() && nav.top().el === v.el) nav.remount();
    // Esc (the pane's back) closes the comment box being written first, as the lightbox's own Esc does
    else nav.push(v.el, { focus: false, onBack: () => (v.writing ? v.discardWriting() : v.close({ force: true })) });
  }

  // syncViewer follows the pane's width and tab: wide, a capture always shows beside the list (the
  // one picked, else the first); narrow again, one that only came with the width goes.
  function syncViewer(t) {
    const split = splitOn(t);
    if (lb && lb.t === t && (viewOf(t) === 'report' || (lb.auto && !split))) lb.close({ force: true });
    if (lb && lb.t === t) { mountViewer(lb); markShown(t); return; }
    const root = $('.qa', pane);
    if (root) root.classList.remove('qa-split');
    if (root && viewOf(t) === 'criteria' && evOn(t) !== root.classList.contains('qa-evs')) drawCriteria(t);
    if (!split || lb) return;
    const order = ensureGallery(t).order, crit = viewOf(t) === 'criteria' && critRows(t).find(r => r.id === t.crit);
    const name = (crit && crit.captures[0]) || (t.sel && order.includes(t.sel) ? t.sel : order[0]);
    if (name) { openLightbox(t, name, { auto: true }); if (lb && !t.sel) select(t, name, { scroll: false }); }
    markShown(t);
  }

  // redraw draws the tab shown again, what is open kept.
  function redraw(t) { const v = viewOf(t); if (v === 'gallery') drawGallery(t); else if (v === 'report') drawReport(t); else drawCriteria(t); }

  // dc is the Report's comments (CB.docComments.mount): on the report rendered, its documents the QA
  // reports and the hand-off, a box keeping its report shown (t.pin), Show of a strip's row picking
  // that report, and the source line's chip, the picker and the strip's button told the counts.
  const dc = CB.docComments.mount({
    view: 'report',
    foldOthers: true,
    body: () => $('.af-report', pane),
    scroller: () => $('.af-report', pane),
    doc: () => {
      const t = here(), body = $('.af-report', pane), ws = CB.ws && CB.ws.active();
      if (!t || !t.listing || !body || !body._docName || viewOf(t) !== 'report') return null;
      const d = docOf(t, modelOf(t));
      return d && d.name === body._docName ? { ws: ws ? (ws.stack ? ws.stack.parent : ws.path) : '', key: t.key, name: d.name, markdown: body._md || '', truncated: !!d.truncated } : null;
    },
    docs: () => { const t = here(); return t && t.listing ? reportDocs(modelOf(t)) : []; },
    pin: name => {
      const t = here();
      if (!t) return;
      const was = t.pin;
      t.pin = name || '';
      if (!was || name) return;
      // the box closed: its report stays shown while a newer one came meanwhile, which Show shows
      const m = t.listing ? modelOf(t) : null, now = m && docOf(t, m);
      if (now && now.name !== was && m.reports.concat(m.handoff || []).some(r => r.name === was)) t.kept = was;
      setTimeout(() => { const x = here(); if (x === t && x.listing && viewOf(x) === 'report' && pane.dataset.shell) drawReport(x); });
    },
    show: name => {
      const t = here();
      if (!t || !t.listing) return;
      const m = modelOf(t);
      t.report = m.handoff && m.handoff.name === name ? 'handoff' : name;
      store.set('af.report.' + t.key, t.report);
      if (viewOf(t) !== 'report') setView(t, 'report'); else drawReport(t);
    },
    onCounts: () => {
      const t = here(), src = $('.af-src', pane);
      if (!t || !t.listing) return;
      const chip = src && src.querySelector('[data-dc-chip]'), html = dc.chip();
      if (chip && html) chip.outerHTML = html; else if (chip) chip.remove(); else if (src && html) (src.querySelector('.af-held + .af-show') || src.querySelector('.af-file') || src).insertAdjacentHTML('afterend', html);
      strip.title = stripTitleOf(t);
      if (viewOf(t) === 'report') reportFoot(t);
    },
    redraw: () => { const t = here(); if (t && t.listing && viewOf(t) === 'report' && pane.dataset.shell) drawReport(t); },
  });
  // the comment being written in the lightbox is among the ticket's comments being written, which a
  // round sent now would leave out (Submit Review… asks for them first)
  CB.docComments.writer(key => (lb && lb.t && lb.t.key === key && lb.composing() ? [{ name: lb.name, focus: () => lb.flashComposer() }] : []));

  // ---- wiring

  CB.rpTabs[TAB] = {
    show() {
      const t = here();
      render();
      if (t) { load(t); loadReview(t); }
      startPoll();
    },
    hide: stopPoll,
    offered: () => { const t = here(); return !!CB.rp && CB.rp.place() === 'editor' && !!t && (unread(t) || U.toolOf(t.listing).on); },
  };

  // Another workspace shows: the panel moves to its place first (app.js, on the same event), then the
  // tool follows its ticket, asking for its listing so the strip can offer it
  const ask = () => { const t = here(); if (t) load(t); follow(); };
  CB.on('workspace', () => queueMicrotask(ask));
  // The board and the ask spaces tell which ticket a workspace has, and which space its comments go to
  let seenTicket = '';
  for (const name of ['dashboard', 'askspaces']) {
    CB.on(name, () => {
      const t = here(), key = t ? `${t.key}\n${spaceOf(t.key)}` : '';
      if (key === seenTicket) return;
      seenTicket = key;
      if (t) { load(t); loadReview(t); }
      follow();
    });
  }
  // The board tells when the ticket of the workspace shown moves on (its ledger's updated), and while it
  // is verifying: its session may have saved captures, a QA report or the hand-off since the listing,
  // which the strip's button goes by while the tab is hidden and reads nothing, so the listing is read
  // again at each move, and FRESH apart while it verifies with nothing listed yet
  let seenMove = '';
  CB.on('dashboard', d => {
    const t = here(), row = t && d && d.data ? list(d.data.tickets).find(x => x.key === t.key) : null;
    const move = row ? `${row.key}\n${row.updated}` : '', moved = !!row && seenMove.startsWith(row.key + '\n') && move !== seenMove;
    seenMove = move;
    if (moved) load(t, true);
    else if (row && row.status === 'verifying' && t.listing && !U.toolOf(t.listing).on) load(t);
  });
  // the Ticket pane's criteria for the ticket shown changed: the head, the tabs and Criteria follow
  CB.on('criteria', d => { const t = here(); if (t && d && d.key === t.key && t.listing && shown() && pane.dataset.shell) render(); });
  CB.on('reviews', d => {
    const t = here();
    if (!t || !d || (d.workspace !== spaceOf(t.key) && !d.off)) return;
    if (shown() && t.listing && pane.dataset.shell) redraw(t);
    if (lb && lb.t === t) lb.refresh();
    strip.title = stripTitleOf(t);
  });
  addEventListener('focus', () => { const t = here(); if (t) load(t); });
  document.addEventListener('visibilitychange', () => { const t = here(); if (t && shown() && document.visibilityState === 'visible') load(t); });
  // The tab widened or narrowed: once it settles, a capture shows beside the list or over it
  let resizeTimer = 0;
  const widthChanged = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { const t = here(); if (t && t.listing && shown() && pane.dataset.shell) syncViewer(t); }, RESIZE_SETTLE);
  };
  new ResizeObserver(widthChanged).observe(pane);
  addEventListener('resize', widthChanged);
  CB.on('rpanel', () => { const t = here(); if (t && t.listing && shown() && pane.dataset.shell) syncViewer(t); });

  // Alt+4 shows the tool, gives a shown one the keyboard first, or hides it, as Alt+2 does the Ticket tab
  function toggleTool() {
    const focused = () => pane.contains(document.activeElement);
    if (shown() && !focused()) { bodyOf().focus({ preventScroll: true }); return; }
    CB.rp.toggle(TAB);
    if (shown()) bodyOf().focus({ preventScroll: true });
  }
  CB.chords.push({
    match: e => e.code === 'Digit4' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') && !!CB.rp && CB.rp.place() === 'editor' && !!CB.rp.ticket(),
    run: toggleTool,
  });
  CB.help.push(
    [U.SHORTCUT, 'Show / hide the QA pane: the ticket\'s criteria, captures and report (focuses a shown one first)'],
    ['[ / ] in the QA pane', 'The previous / next tab: Criteria, Captures, Report'],
    ['J / K or ↑ ↓, Home, End in a list', 'Move over the criteria or the captures; / filters by state, Esc clears the filters'],
    ['Enter or Space on a row; C on a pair', 'Open it in the pane; compare its before and its after. Esc goes back'],
    ['V / B / P on a capture', 'Pan / draw a box / drop a point to comment on (Space and a drag pan with any tool)'],
    ['+ / − / 0 / 1 on a capture', 'Zoom in / out, fit, actual size (⌘ or Ctrl and scroll, or a pinch, zoom at the pointer; scrolling pans)'],
    ['← → / Home / End / N / Shift+N on a capture', 'Previous / next capture, first / last; next / previous comment on the capture'],
    ['Space / , / . on a capture', 'Play or pause a GIF or a video; while paused, the previous / next frame'],
    ['C / S / L / [ ] on a capture', 'Compare the before and the after; side by side or swipe; link or free the two sides; move the divider'],
    ['Enter / Delete on a draft\'s pin', 'Edit / delete the comment'],
  );

  const showPane = () => { if (CB.panes && typeof CB.panes.show === 'function') CB.panes.show(TAB); else if (CB.rp) CB.rp.show(TAB); };

  window.CB.artifacts = {
    // open shows a capture of the ticket of the workspace shown in the pane's viewer
    open: (name, opts) => { const t = here(); if (!t) return; if (!shown()) showPane(); openLightbox(t, name, opts); },
    // report shows the Report on one of the ticket's QA reports or its hand-off by name: the docked
    // Ticket tab's link to the view that takes comments on it
    report: name => {
      const t = here();
      if (!t) return;
      const m = t.listing ? modelOf(t) : null;
      t.report = m && m.handoff && m.handoff.name === name ? 'handoff' : name;
      store.set('af.report.' + t.key, t.report);
      t.view = 'report';
      store.set('af.view.' + t.key, 'report');
      showPane();
      if (shown()) render();
    },
    // openAt opens the QA report or hand-off named in an editor tab at lines start..end (1-based),
    // flashed: where a comment on it lives, beside the pane that asked (r21). False when the ticket
    // shown has no document of that name (or its listing is not read yet).
    openAt: (name, { start = 1, end = start } = {}) => {
      const t = here(), m = t && t.listing ? modelOf(t) : null;
      const d = m && (m.handoff && m.handoff.name === name ? m.handoff : m.reports.find(r => r.name === name));
      if (!d || !d.path || typeof openFile !== 'function') return false;
      Promise.resolve(openFile(d.path, { line: Math.max(0, start - 1), center: true, target: { startLineNumber: start, startColumn: 1, endLineNumber: Math.max(start, end), endColumn: 10000 } })).catch(() => {});
      return true;
    },
    // lightbox is the viewer open on a capture, or null (for the tests and the screenshots)
    lightbox: () => lb,
    // stage is the QA stage head of the ticket shown (artifactsutil.qaStageOf), null before a listing
    stage: () => { const t = here(); return t && t.listing ? U.qaStageOf(t.listing) : null; },
    // stageOf is the QA stage of any ticket whose captures were listed, null before (handoff.js's step notes)
    stageOf: key => { const t = key && tickets.get(key); return t && t.listing ? U.qaStageOf(t.listing) : null; },
    // evidence is what shows beside the list in the wide pane: the capture and the criterion opened
    evidence: () => { const t = here(); return t && lb && splitOn(t) ? { name: lb.name, cited: t.crit || '' } : null; },
    // view shows one of the pane's tabs: criteria, gallery (Captures) or report
    view: name => { const t = here(); if (t && t.listing && VIEWS.includes(name)) setView(t, name); },
    // refresh lists the captures and the reports again, as Refresh in the slot head's ⋯ does
    refresh: () => { const t = here(); if (t) refresh(t); },
  };

  // Refresh is in the slot head's ⋯, above the layout's items: no pane refreshes on a key.
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('artifacts', (at, layout) => {
    const t = here();
    if (!t) return false;
    showMenu(at, [{ html: '<span class="mcheck"></span><span>Refresh</span>', title: 'List the captures and the QA reports again', action: () => refresh(t) }, 'sep', ...layout]);
    return true;
  });

})();
