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
  const PAIR_META = 172;           // px of a pair row's state cell
  const GRID_RATIO = [0.75, 2.5];  // the shapes a grid tile's frame keeps to, a tall capture contained in a wider one
  const STRIP_MAX = 12;            // figures a strip of the Report shows before "+N more"
  const HINT_OPENS = 3;            // the lightbox's first opens, which show its hint
  const ZOOM_STEP = 1.25, ZOOM_MIN = 0.05, ZOOM_MAX = 8, FIT_MAX = 2, PIXELATED = 2;
  const VIDEO_STEP = 1 / 30;       // s a paused video steps
  const VIDEO_NEAR = 0.05;         // s around its time a pin on a video shows
  const SWIPE_RATIO = 0.02;        // how far the shapes of a before and its after may differ for Swipe
  const SWIPE_STEP = 5;            // % [ and ] move Swipe's divider
  const COMPOSER_W = 380, GAP = 12; // px: a comment's box, and the room around what it floats beside
  const SPEEDS = [0.5, 1, 2];
  const CROP_W = 322;              // px of the rail's preview of an annotated copy
  const CROP_H_MAX = 200;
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
  const VERDICT_WORDS = { pass: 'pass', fail: 'fail', unverified: 'unverified' };
  const SPIN = '<span class="spin"></span>';
  const NOT_SHOWN = 'This capture does not show here, so nothing can be drawn on it';
  const SEEN_SHOWN = 'This is the annotated copy of what a comment was left on: go back to the capture to draw on it';
  const DOUBLE_CLICK = 1000;        // ms a point's box may be open when a double-click comes: its first click's, which it closes
  const RESIZE_SETTLE = 150;        // ms the tab's width stays before the gallery draws again for it

  const pane = $('#rpArtifacts'), strip = $('#rstrip [data-rtool="artifacts"]');
  const tickets = new Map();       // a ticket's key → what the tool has of it (ticketOf)
  const natural = new Map();       // a capture's url → its width and height, read once it loaded (WebP and videos)
  let lastFolders = null; // artifact_dirs as the listings read them (U.sharedFolders), which the first listing of a ticket names; the profile's before any
  let pollTimer = 0;
  let lb = null;                   // the lightbox open

  const list = v => (Array.isArray(v) ? v : []);
  const fullTime = at => { const t = Date.parse(at || ''); return Number.isNaN(t) ? '' : new Date(t).toLocaleString(); };
  const ago = at => (typeof prsutil !== 'undefined' ? prsutil.ago(at) : fullTime(at));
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
  const shown = () => !!CB.rp && CB.rp.place() === 'editor' && CB.rp.visible() && CB.rp.active() === TAB;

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
      if (relisted) {
        t.text = r.text;
        t.seq++;
        t.listing = r.json;
        t.model = null;
        const shared = U.sharedFolders(r.json);
        if (shared.length) lastFolders = shared.map(U.shortPath);
      }
      if (was !== [t.text, t.err, t.off].join('\n') && t === here()) follow();
      if (relisted && lb && lb.t === t) lb.relist();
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
    strip.title = U.toolOf(t && t.listing, t ? openHere(t) : 0).title;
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

  const viewOf = t => (t.view === 'report' || t.view === 'gallery' ? t.view : list(t.listing && t.listing.artifacts).length ? 'gallery' : 'report');

  function setView(t, view) {
    t.view = view;
    store.set('af.view.' + t.key, view);
    render();
    const focus = view === 'report' ? $('.af-report', pane) : $('.af-body', pane);
    if (focus && pane.contains(document.activeElement)) focus.focus({ preventScroll: true });
  }

  // render draws the tab for the workspace shown: what applies of waiting for its ticket, a ticket
  // with none, the routes off, its first listing, one that failed and nothing yet; else the tool's
  // shell (its head, a banner when the last listing failed, the view's bars), then the view.
  function render() {
    const t = here();
    const msg = stateHTML(t);
    if (msg) { pane.dataset.shell = ''; pane.classList.remove('af-stale'); pane.innerHTML = msg; return; }
    const view = viewOf(t), shell = `${t.key}\n${view}`;
    if (pane.dataset.shell !== shell) {
      pane.dataset.shell = shell;
      pane.innerHTML = `<div class="af-head"></div><div class="dc-rv"></div><div class="af-banner hidden"></div><div class="af-main">${view === 'gallery' ? galleryShell() : reportShell()}</div>`;
    }
    $('.af-head', pane).innerHTML = headHTML(t, view);
    drawRvBar(t);
    const banner = $('.af-banner', pane);
    banner.classList.toggle('hidden', !t.err);
    banner.innerHTML = t.err ? `<span>Cannot list ${esc(t.key)}'s captures again: ${esc(t.err)}</span><button class="tbtn" data-af="refresh">Try Again</button>` : '';
    pane.classList.toggle('af-stale', !!t.err);
    if (view === 'gallery') drawGallery(t); else drawReport(t);
  }

  // drawRvBar draws the review bar under the head, for both views (CB.docComments.bar).
  function drawRvBar(t) {
    const el = $('.dc-rv', pane);
    if (!el) return;
    el.classList.toggle('hidden', !CB.reviews || !CB.reviews.available());
    if (CB.docComments) CB.docComments.bar(el, spaceOf(t.key), t.key);
  }

  // stateHTML is what the tab shows instead of the tool, '' once a listing has something.
  function stateHTML(t) {
    const wrap = (key, body) => `<div class="af-head"><span class="af-title">Artifacts</span>${key ? `<span class="af-key">${esc(key)}</span>` : ''}</div><div class="af-empty">${body}</div>`;
    if (!t) {
      const waiting = !CB.dash || !CB.dash.data() || (CB.ws && typeof CB.ws.askKnown === 'function' && !CB.ws.askKnown());
      return wrap('', waiting ? `${SPIN}Finding the workspace's ticket…` : 'Captures belong to a ticket\'s QA: this workspace has no ticket.');
    }
    if (t.off) return wrap(t.key, esc(sentence(t.off)));
    if (!t.listing && t.err) return wrap(t.key, `<div>Cannot list ${esc(t.key)}'s captures: ${esc(t.err)}</div><button class="tbtn" data-af="refresh">Try Again</button>`);
    const docs = wbprofile.get().spaceDocsFolder;
    if (!t.listing) {
      const folders = lastFolders || list(wbprofile.get().dirs.artifacts).map(U.shortPath);
      return wrap(t.key, `${SPIN}Looking for ${esc(t.key)}'s captures in its workspace's ${esc(docs)}/qa${folders.length ? ` and ${esc(folders.join(', '))}` : ''}, and its QA reports in ${esc(docs)}…`);
    }
    if (U.toolOf(t.listing).on) return '';
    const lower = t.key.toLowerCase();
    return wrap(t.key, `<b>No captures, QA report or hand-off for ${esc(t.key)} yet.</b><br>The ticket session saves its captures as <code>${esc(U.shortPath(U.savedIn(t.listing)))}/${esc(lower)}_before_&lt;state&gt;.png</code> and `
      + `<code>…_after_&lt;state&gt;.png</code>, each QA run's report as <code>${esc(docs)}/${esc(t.key)}-qa-&lt;N&gt;.md</code>, then its hand-off, <code>${esc(docs)}/${esc(t.key)}-review.md</code>. They show here as they appear.`);
  }

  function headHTML(t, view) {
    const n = list(t.listing.artifacts).length;
    const seg = ['gallery', 'report'].map(v => `<button data-af-view="${v}" aria-pressed="${v === view}" title="${v === 'gallery' ? 'The captures (G)' : 'The QA report, or the hand-off (R)'}">${capital(v)}</button>`).join('');
    return `<span class="af-title">Artifacts</span><span class="af-n" title="${esc(plural(n, 'capture'))}">${n.toLocaleString()}${t.listing.more ? '+' : ''}</span><span class="af-key">${esc(t.key)}</span>`
      + `<span class="af-seg af-views" role="group" aria-label="View">${seg}</span><span class="spacer"></span>`
      + `<button class="icon-btn${t.ask ? ' busy' : ''}" data-af="refresh" title="List the captures and the QA reports again">${ICON.refresh}</button>`;
  }

  // noteHTML is the note under the bars: the verdicts of the report in use and where they come from,
  // the folders read, and what is left out.
  function noteHTML(t, m) {
    const l = t.listing, parts = [], sep = '<span class="sep">·</span>';
    if (m.criteria.length) parts.push(['pass', 'fail', 'unverified'].map(v => `<span class="vcount" data-v="${v}">${VICON[v]}<b>${m.summary[v]}</b> ${VERDICT_WORDS[v]}</span>`).join(''));
    if (m.newest) parts.push(`<span><button class="af-link" data-af="report" data-doc="${esc(m.newest.name)}" title="${esc(m.newest.name)}">${esc(m.newest.label)}</button>, <span title="${esc(fullTime(m.newest.modified))}">${esc(ago(m.newest.modified))}</span></span>`);
    else if (m.handoff) parts.push(`<span>from the hand-off, <button class="af-link" data-af="report" data-doc="handoff">${esc(m.handoff.name)}</button>: no QA report saved yet</span>`);
    parts.push(`<span>${esc(plural(list(l.artifacts).length, 'capture'))} in ${esc(list(l.folders).map(U.shortPath).join(', ') || 'no folder')}</span>`);
    const skipped = list(l.skipped);
    if (skipped.length) {
      parts.push(`<span class="af-warn" title="${esc(U.skippedTip(l))}">${esc(plural(skipped.length, 'file'))} named for ${esc(t.key)} ${skipped.length === 1 ? 'is' : 'are'} not shown</span>`);
    }
    for (const u of list(l.unreadable)) { const at = u.indexOf(': '); parts.push(`<span class="af-err">Cannot read ${esc(U.shortPath(at > 0 ? u.slice(0, at) : u))}${at > 0 ? ': ' + esc(u.slice(at + 2)) : ''}</span>`); }
    if (l.more) parts.push(`<span class="af-warn">Showing the newest ${list(l.artifacts).length.toLocaleString()} captures</span>`);
    const gone = goneOf(t), lost = mediaOf(t).filter(c => c.status !== 'resolved' && gone.has(c.media.name)).length;
    if (gone.size) {
      parts.push(`<button class="af-link af-warn" data-af="gone" title="${esc(`${[...gone.keys()].join(', ')}: their comments go with every round, outdated, until resolved`)}">`
        + `${esc(plural(lost, 'comment'))} on ${esc(plural(gone.size, 'capture'))} no longer listed</button>`);
    }
    return parts.join(sep);
  }

  // showGone shows the gallery's section of the captures gone from the folders, its first one picked.
  function showGone(t) {
    const first = [...goneOf(t).keys()].sort()[0];
    if (!first) return;
    if (viewOf(t) !== 'gallery') setView(t, 'gallery');
    if (!t.gallery || !t.gallery.order.includes(first)) setFilters(t, U.DEFAULT_FILTERS);
    select(t, first, { focus: true });
  }

  // ---- the gallery

  function galleryShell() {
    return `<div class="af-bar">
      <button class="af-menu" data-af="round" title="Which QA round's captures to show" aria-haspopup="menu">Round <b></b><span class="chev-d"></span></button>
      <span class="af-seg af-phase" role="group" aria-label="Phase"></span>
      <label class="af-check" title="Only the captures with open comments"><input type="checkbox" data-af="comments">With comments <span class="af-n"></span></label>
      <span class="af-search">${ICON.search}<input type="search" data-af="text" placeholder="Filter by state" aria-label="Filter by state or file name" spellcheck="false" autocomplete="off"><kbd>/</kbd></span>
    </div><div class="af-note"></div><div class="af-body" tabindex="-1"></div>`;
  }

  // syncBar shows the filters and the counts of the gallery g in the bar's controls, kept as they are
  // so the filter field keeps its caret.
  function syncBar(t, g) {
    const f = t.filters, round = m => m.rounds.rounds.find(r => r.id === f.round), m = modelOf(t);
    $('[data-af="round"] b', pane).textContent = f.round && round(m) ? round(m).label : 'All rounds';
    $('.af-phase', pane).innerHTML = ['all', 'before', 'after', 'other'].map(p =>
      `<button data-af-phase="${p}" aria-pressed="${f.phase === p}">${capital(p)} <span class="fn">${g.phases[p].toLocaleString()}</span></button>`).join('');
    const box = $('[data-af="comments"]', pane);
    box.checked = f.comments;
    box.parentElement.querySelector('.af-n').textContent = g.commented.toLocaleString();
    const field = $('[data-af="text"]', pane);
    if (field.value !== f.text) field.value = f.text;
  }

  function setFilters(t, patch) {
    t.filters = U.cleanFilters({ ...t.filters, ...patch });
    session.set('af.filters.' + t.key, t.filters);
    drawGallery(t, { top: true });
  }

  const sizeOf = a => natural.get(a.url) || (a.width && a.height ? { w: a.width, h: a.height } : null);
  const gridRatio = a => { const s = sizeOf(a); return Math.min(GRID_RATIO[1], Math.max(GRID_RATIO[0], s ? s.w / s.h : 16 / 10)); };

  // drawContext is what a draw of the gallery reads once for all its tiles: the ticket and its model,
  // the open comments' counts and pins by capture, the captures gone that comments are on, and the
  // room a pair's frame has (half of the row beside the state's cell) and a grid's frames' height,
  // which the tab's width sets (artifacts.css).
  function drawContext(t, body) {
    const css = getComputedStyle(body), w = body.clientWidth - 24 || (CB.rp ? CB.rp.width() - 24 : 600), narrow = w < 560;
    const pins = new Map();
    for (const c of mediaOf(t)) if (!pins.has(c.media.name)) pins.set(c.media.name, U.pinsOf(mediaOf(t), c.media.name));
    return { t, m: modelOf(t), counts: countsOf(t), pins, gone: goneOf(t), width: w,
      pair: { w: Math.max(80, ((narrow ? w : w - PAIR_META - 12) - 12) / 2), h: parseFloat(css.getPropertyValue('--af-h')) || 280 },
      gridH: parseFloat(css.getPropertyValue('--af-g')) || 210 };
  }

  // goneWords says where a capture gone was: "Gone from /tmp" (U.goneFrom).
  const goneWords = a => U.goneFrom(a.path);

  // countOf is a capture's comments as its badge counts them: those open, or for a capture gone every
  // one not resolved, outdated as they are.
  function countOf(ctx, a) {
    if (!a.gone) return ctx.counts.get(a.name);
    const pins = list(ctx.pins.get(a.name));
    return { open: pins.length, drafts: pins.filter(p => p.st === 'draft').length };
  }

  // roomOf is the room a capture's frame has: a pair's, or a grid tile's height times its shape.
  const roomOf = (ctx, a, grid) => (grid ? { w: ctx.gridH * gridRatio(a), h: ctx.gridH } : ctx.pair);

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

  // tileHTML is a capture's tile: its frame (the image contained, sized from the listing before it
  // loads), its tag, comment badge and play badge, then its caption and note. A tile is kept across
  // redraws while its data-sig stays the same.
  function tileHTML(ctx, it, { section, grid = false, tag = true, caption = '' }) {
    const a = it.a, p = it.p, s = sizeOf(a) || { w: 16, h: 10 }, c = countOf(ctx, a), room = roomOf(ctx, a, grid), note = a.gone ? goneWords(a) : ctx.m.notes.get(a.name) || '';
    const tagText = !tag ? '' : PHASE_TAG[p.phase] || p.lead || '';
    const round = it.round !== section ? it.roundLabel : '';
    const words = [PHASE_TAG[p.phase] || capital(p.lead || 'other'), p.label || a.name, it.roundLabel, a.gone ? goneWords(a) : '', c && c.open ? commentWords(c) : ''].filter(Boolean).join(', ');
    const inner = `<div class="af-frame"><div class="af-fit" style="--af-iw:${s.w};--af-ih:${s.h}">${mediaHTML(a, thumbOf(a, room))}${dotsHTML(ctx.pins.get(a.name))}</div>`
      + `${tagText ? `<span class="af-tag">${esc(tagText)}</span>` : ''}${badgeHTML(c)}`
      + `${a.kind !== KINDS.image ? `<span class="af-play">${ICON.play}</span>` : ''}</div>`
      + `<div class="af-cap"><span class="nm" title="${esc(a.name)}">${esc(caption || p.label || a.name)}</span>${round ? `<span class="rd">${esc(round)}</span>` : ''}</div>`
      + (note ? `<div class="af-capnote${a.gone ? ' af-warn' : ''}">${esc(note)}</div>` : '');
    const flex = grid ? ` style="flex:${gridRatio(a)} 1 ${Math.round(room.w)}px"` : '';
    return `<div class="af-tile" role="button" tabindex="-1" data-name="${esc(a.name)}" data-kind="${esc(a.kind)}" data-sig="${hash(inner + flex)}" aria-label="${esc(words)}"${flex}>${inner}</div>`;
  }

  function citesHTML(cites) {
    return cites.length ? `<span class="af-cites">${cites.map(c => `<span class="af-cite" data-v="${esc(c.verdict)}" title="${esc(`${c.id}: ${c.verdict}`)}">${VICON[c.verdict] || ''}${esc(c.id)}</span>`).join('')}</span>` : '';
  }

  // pairHTML is a pair row: the state's cell (its label, variant, the after's type and size, the
  // criteria citing either capture, the comments, Compare), its before and its after.
  function pairHTML(ctx, row, section) {
    const a = row.after.a, s = sizeOf(a), open = [row.before, row.after].map(x => ctx.counts.get(x.name) || { open: 0, drafts: 0 });
    const n = { open: open[0].open + open[1].open, drafts: open[0].drafts + open[1].drafts };
    const cm = n.open ? `<span class="af-cm-n${n.drafts ? ' draft' : ''}">${ICON.talk}${esc(commentWords(n))}</span>` : '';
    const meta = `<div class="af-meta"><span class="af-state">${esc(row.state || a.name)}</span>`
      + `<span class="af-sub">${row.variant ? `<span class="af-chip">${esc(row.variant)}</span>` : ''}<span class="af-chip">${esc(U.typeLabel(row.after.p.ext))}</span>${s ? `${s.w}×${s.h}` : ''}</span>`
      + `${citesHTML(row.cites)}${cm}<button class="tbtn" data-af="compare" data-name="${esc(a.name)}" title="Compare the before and the after (C)">${ICON.compare}Compare</button></div>`;
    return `<div class="af-pair" data-pair="${esc(row.after.name)}">${meta}${tileHTML(ctx, row.before, { section, caption: row.before.name })}${tileHTML(ctx, row.after, { section, caption: row.after.name })}</div>`;
  }

  // sectionHTML is a round's section: its sticky head, then its groups; the tiles of a group of a lead
  // word carry no tag, which the group names, nor those of After only and Before only.
  function sectionHTML(ctx, s) {
    const r = s.round, groups = s.groups.map(g => {
      const count = g.rows ? plural(g.rows.length, 'state') : g.items.length.toLocaleString();
      const head = `<div class="af-group">${esc(g.label)} <span class="af-n">${esc(count)}</span>${g.note ? `<span class="af-warn">${esc(g.note)}</span>` : ''}</div>`;
      if (g.rows) return head + `<div class="af-pairs"><div class="af-cols"><span></span><span>Before</span><span>After</span></div>${g.rows.map(row => pairHTML(ctx, row, r.id)).join('')}</div>`;
      const tagged = g.kind === U.OTHER && g.label === 'Other' || g.kind === U.GONE;
      return head + `<div class="af-grid">${g.items.map(it => tileHTML(ctx, it, { section: r.id, grid: true, tag: tagged })).join('')}</div>`;
    }).join('');
    return `<section class="af-sec" data-round="${esc(r.id)}"><div class="af-sec-head"><span class="af-sec-title">${esc(r.label)}</span>`
      + `<span class="af-sec-sub"${r.at ? ` title="${esc(fullTime(r.at))}"` : ''}>${esc(r.sub)}</span><span class="af-sec-n">${esc(plural(s.n, 'capture'))}</span></div>${groups}</section>`;
  }

  function emptyGalleryHTML(t, g) {
    if (!list(t.listing.artifacts).length) {
      return `<div class="af-empty"><b>No captures for ${esc(t.key)} yet.</b><br>The ticket session saves them as <code>${esc(U.shortPath(U.savedIn(t.listing)))}/${esc(t.key.toLowerCase())}_before_&lt;state&gt;.png</code> and <code>…_after_&lt;state&gt;.png</code>; its ${modelOf(t).newest ? 'QA report' : 'hand-off'} shows in the Report.</div>`;
    }
    return `<div class="af-empty">No captures match these filters${g.why ? `: ${esc(g.why)}` : ''}.<br><button class="tbtn" data-af="clear">Clear Filters</button></div>`;
  }

  // gallerySig is what a draw of the gallery depends on: the listing, the comments on its captures,
  // the filters, and the room its tiles have on this screen.
  const gallerySig = (t, ctx) => JSON.stringify([t.seq, mediaOf(t).map(c => [c.id, c.status, c.round, c.created, c.media.x, c.media.y, c.media.w, c.media.h, c.media.annotatedUrl]),
    t.filters, Math.round(ctx.width), ctx.pair.h, ctx.gridH, devicePixelRatio]);

  // drawGallery draws the gallery of the filters (artifactsutil.galleryOf), keeping the tiles that did
  // not change, so that nothing flashes, the capture at the top of the view where it was, and the
  // selection by name; a filter of a round no longer there is dropped first. A draw of what is drawn
  // already changes nothing but the bar and the note; top scrolls to the top.
  function drawGallery(t, { top = false } = {}) {
    const m = modelOf(t), body = $('.af-body', pane), ctx = drawContext(t, body);
    const filters = U.cleanFilters(t.filters, m.rounds.rounds.map(r => r.id));
    if (filters.round !== t.filters.round) { t.filters = filters; session.set('af.filters.' + t.key, filters); }
    const g = t.gallery = U.galleryOf(t.listing, { rounds: m.rounds, filters: t.filters, counts: ctx.counts, cites: m.cites, gone: [...ctx.gone.values()] });
    syncBar(t, g);
    $('.af-note', pane).innerHTML = noteHTML(t, m);
    const sig = gallerySig(t, ctx);
    if (!top && body._sig === sig) return;
    body._sig = sig;
    const mark = top ? null : scrollMark(body), focused = body.contains(document.activeElement) && document.activeElement.dataset ? document.activeElement.dataset.name : '';
    const sizes = new Map([...body.querySelectorAll('.af-sec')].map(sec => [sec.dataset.round, sec.offsetHeight]));
    const old = new Map();
    for (const el of body.querySelectorAll('.af-tile[data-name]')) old.set(`${el.dataset.name}\n${el.dataset.sig}`, el);
    body.innerHTML = g.sections.length ? g.sections.map(s => sectionHTML(ctx, s)).join('') : emptyGalleryHTML(t, g);
    for (const el of body.querySelectorAll('.af-tile[data-name]')) {
      const k = `${el.dataset.name}\n${el.dataset.sig}`, was = old.get(k);
      if (was) { el.replaceWith(was); old.delete(k); }
    }
    // a section out of view keeps the size it had until it shows, so the sections above the mark take
    // the room they took
    for (const sec of body.querySelectorAll('.af-sec')) if (sizes.get(sec.dataset.round)) sec.style.containIntrinsicSize = `auto ${sizes.get(sec.dataset.round)}px`;
    restoreScroll(body, mark);
    select(t, t.sel && g.order.includes(t.sel) ? t.sel : '', { focus: !!focused, scroll: false });
  }

  // scrollMark is where the gallery is scrolled to, which a draw puts back: the first tile in view (of
  // those of its name, the nth) and how far below the top it sits, else the section in view. A
  // section out of view (content-visibility) is unsized once drawn anew, so scrollTop alone would land
  // elsewhere.
  function scrollMark(body) {
    const top = body.getBoundingClientRect().top;
    for (const sec of body.querySelectorAll('.af-sec')) {
      const r = sec.getBoundingClientRect();
      if (r.bottom <= top) continue;
      const tile = [...sec.querySelectorAll('.af-tile[data-name]')].find(el => el.getBoundingClientRect().bottom > top);
      if (!tile) return { scroll: body.scrollTop, round: sec.dataset.round, at: r.top - top };
      const same = [...body.querySelectorAll(`.af-tile[data-name="${CSS.escape(tile.dataset.name)}"]`)];
      return { scroll: body.scrollTop, name: tile.dataset.name, nth: same.indexOf(tile), at: tile.getBoundingClientRect().top - top };
    }
    return { scroll: body.scrollTop };
  }

  // restoreScroll scrolls the gallery to a mark: its tile, else its section, where it was in view,
  // else to the same scrollTop; to the top without one.
  function restoreScroll(body, mark) {
    body.scrollTop = mark ? mark.scroll : 0;
    if (!mark || !(mark.name || mark.round)) return;
    const el = mark.name ? body.querySelectorAll(`.af-tile[data-name="${CSS.escape(mark.name)}"]`)[mark.nth] || body.querySelector(`.af-tile[data-name="${CSS.escape(mark.name)}"]`)
      : body.querySelector(`.af-sec[data-round="${CSS.escape(mark.round)}"]`);
    if (el) body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - mark.at;
  }

  // select makes a capture the gallery's selection: its tiles ringed, the one the keyboard reaches.
  function select(t, name, { focus = false, scroll = true } = {}) {
    t.sel = name;
    const tiles = [...pane.querySelectorAll('.af-body .af-tile')];
    let first = null;
    for (const el of tiles) {
      const on = !!name && el.dataset.name === name;
      el.classList.toggle('sel', on);
      el.tabIndex = on && !first ? 0 : -1;
      if (on && !first) first = el;
    }
    if (!first && tiles[0]) tiles[0].tabIndex = 0;
    if (first && scroll) reveal(first, $('.af-body', pane));
    if (first && focus) first.focus({ preventScroll: true });
  }

  // step moves the selection: by the gallery's order (dir), or to the tile above or below on screen.
  function step(t, how) {
    const order = t.gallery ? t.gallery.order : [], at = order.indexOf(t.sel), body = $('.af-body', pane);
    if (!order.length) return;
    if (how === 'first' || how === 'last') { select(t, order[how === 'first' ? 0 : order.length - 1], { focus: true }); return; }
    if (how === 'prev' || how === 'next') { select(t, order[at < 0 ? 0 : Math.max(0, Math.min(order.length - 1, at + (how === 'next' ? 1 : -1)))], { focus: true }); return; }
    const cur = pane.querySelector('.af-body .af-tile.sel') || pane.querySelector('.af-body .af-tile');
    if (!cur) return;
    if (how === 'pageUp' || how === 'pageDown') {
      body.scrollTop += (how === 'pageDown' ? 1 : -1) * body.clientHeight;
      const top = body.getBoundingClientRect().top;
      const firstShown = [...body.querySelectorAll('.af-tile')].find(el => el.getBoundingClientRect().bottom > top + 40);
      if (firstShown) select(t, firstShown.dataset.name, { focus: true, scroll: false });
      return;
    }
    const r = cur.getBoundingClientRect(), down = how === 'down', cx = r.left + r.width / 2;
    let best = null, bestScore = Infinity;
    for (const el of body.querySelectorAll('.af-tile')) {
      const q = el.getBoundingClientRect(), dy = down ? q.top - r.bottom : r.top - q.bottom;
      if (dy < -4) continue;
      const score = dy * 4 + Math.abs(q.left + q.width / 2 - cx);
      if (score < bestScore) { best = el; bestScore = score; }
    }
    if (best) select(t, best.dataset.name, { focus: true });
  }

  // stepRound selects the first capture of the round before or after the selection's.
  function stepRound(t, dir) {
    const secs = [...pane.querySelectorAll('.af-body .af-sec')];
    const cur = pane.querySelector('.af-body .af-tile.sel'), at = cur ? secs.indexOf(cur.closest('.af-sec')) : -1;
    const to = secs[Math.max(0, Math.min(secs.length - 1, at + dir))];
    const tile = to && to.querySelector('.af-tile');
    if (!tile) return;
    $('.af-body', pane).scrollTop += to.getBoundingClientRect().top - $('.af-body', pane).getBoundingClientRect().top;
    select(t, tile.dataset.name, { focus: true, scroll: false });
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
    return '<div class="af-src"></div><div class="af-note"></div><div class="af-report" tabindex="-1"></div>';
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

  function drawReport(t) {
    const m = modelOf(t), doc = docOf(t, m), body = $('.af-report', pane);
    $('.af-note', pane).innerHTML = noteHTML(t, m);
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
    const show = (act, title) => `<button class="tbtn af-show" data-af="${act}" title="${esc(title)}">Show</button>`;
    $('.af-src', pane).innerHTML = `<button class="af-menu" data-af="doc" title="Which report to show: the QA reports, newest first, and the hand-off" aria-haspopup="menu">Report <b>${esc(doc.label)}</b><span class="chev-d"></span></button>`
      + `<span class="af-file" title="${esc(fullTime(doc.modified))}">${esc(doc.name)}</span>`
      + (said ? `<span class="af-held">${esc(said)}</span>` + show('show-held', said === 'changed on disk' ? `${what} changed on disk since it was drawn: show the new version`
        : `${capital(said)} since it was drawn: draw it again with them`) : '')
      + (newer ? `<span class="af-held">${esc(newer.label)} is newer</span>` + show('newest', `Show ${newer.label}, the newest QA report, which came while you wrote a comment on this one`) : '')
      + dc.chip() + (why ? `<span class="af-why">${esc(why)}</span>` : '')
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
    if (!plain) stats(node, m, doc);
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
    if (typeof renderMermaid === 'function') renderMermaid(node);
    if (typeof colorFences === 'function') colorFences(node);
    requestAnimationFrame(() => { for (const e of node.querySelectorAll('.af-crit .e')) if (e.scrollHeight > e.clientHeight + 1) e.insertAdjacentHTML('afterend', '<button class="more" data-af="more-ev" data-derived>more</button>'); });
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

  // stats puts the stat tiles of a report's verdicts after its head: Pass, Fail, Unverified, and
  // Findings for a QA report or Captures for the hand-off; "No criteria table in this report" without one.
  function stats(node, m, doc) {
    const criteria = doc.kind === 'qa' ? doc.q.criteria : U.criteriaOf(doc.markdown, m.names, '');
    const sum = U.summaryOf(criteria), box = document.createElement('div');
    const tile = (v, label, val) => `<div class="af-stat"${v ? ` data-v="${v}"` : ''}><span class="lbl">${v ? VICON[v] : ''}${esc(label)}</span><span class="val">${val.toLocaleString()}</span></div>`;
    const last = doc.kind === 'qa' ? tile('', 'Findings', doc.q.findings ? doc.q.findings.rows.length : 0) : tile('', 'Captures', m.names.length);
    box.className = 'af-sum';
    box.dataset.derived = '';
    box.innerHTML = criteria.length ? tile('pass', 'Pass', sum.pass) + tile('fail', 'Fail', sum.fail) + tile('unverified', 'Unverified', sum.unverified) + last
      : '<div class="af-nocrit">No criteria table in this report</div>';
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
      fit.style.setProperty('--af-iw', w);
      fit.style.setProperty('--af-ih', h);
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

  pane.addEventListener('click', e => {
    const t = here();
    if (!t) return;
    const view = e.target.closest('[data-af-view]');
    if (view) { setView(t, view.dataset.afView); return; }
    const phase = e.target.closest('[data-af-phase]');
    if (phase) { setFilters(t, { phase: phase.dataset.afPhase }); return; }
    const b = e.target.closest('[data-af]');
    if (b && b.tagName === 'BUTTON' && !b.disabled) {
      ({
        refresh: () => { load(t, true); loadReview(t); },
        round: () => roundMenu(t, b),
        'show-held': () => showHeld(t),
        newest: () => { t.kept = ''; drawReport(t); },
        clear: () => setFilters(t, U.DEFAULT_FILTERS),
        gone: () => showGone(t),
        compare: () => openLightbox(t, b.dataset.name, { compare: true }),
        doc: () => docMenu(t, b),
        report: () => { if (b.dataset.doc) { t.report = b.dataset.doc; store.set('af.report.' + t.key, t.report); } setView(t, 'report'); },
        more: () => { t.view = 'gallery'; store.set('af.view.' + t.key, 'gallery'); t.filters = U.cleanFilters({ text: b.dataset.prefix }); session.set('af.filters.' + t.key, t.filters); render(); },
        'more-ev': () => { b.previousElementSibling.classList.add('open'); b.remove(); },
      }[b.dataset.af] || (() => {}))();
      return;
    }
    const ev = e.target.closest('.af-crit .e');
    if (ev && !ev.classList.contains('open') && !e.target.closest('a')) { ev.classList.add('open'); ev.nextElementSibling?.matches('.more') && ev.nextElementSibling.remove(); return; }
    const tile = e.target.closest('.af-tile[data-name], .af-fig[data-name]');
    if (!tile || e.target.closest('a, video[controls]')) return;
    const a = t.listing && modelOf(t).byName.get(tile.dataset.name);
    if (tile.matches('.af-fig') && a && a.kind !== KINDS.image && !tile.classList.contains('playing')) { playInline(tile, a); return; }
    if (tile.matches('.af-fig.playing')) return;
    if (tile.matches('.af-tile')) select(t, tile.dataset.name, { scroll: false });
    openLightbox(t, tile.dataset.name);
  });
  pane.addEventListener('change', e => { const t = here(); if (t && e.target.matches('[data-af="comments"]')) setFilters(t, { comments: e.target.checked }); });
  pane.addEventListener('input', e => { const t = here(); if (t && e.target.matches('[data-af="text"]')) setFilters(t, { text: e.target.value }); });

  pane.addEventListener('keydown', e => {
    const t = here();
    if (!t || !t.listing || e.defaultPrevented) return;
    const view = viewOf(t), field = !!(e.target.closest && e.target.closest('input, textarea, select'));
    const action = U.paneKey(e, { view, field });
    const fig = e.target.closest && e.target.closest('.af-tile[data-name], .af-fig[data-name]');
    // in the Report, C compares a figure focused, as in the Gallery, else comments; the other keys of
    // its comments are doccomments.js's
    if (view === 'report' && action === 'comment') {
      e.preventDefault();
      e.stopPropagation();
      if (!fig) dc.comment(); else if (pairOf(t, fig.dataset.name)) openLightbox(t, fig.dataset.name, { compare: true }); else toast('This capture has no before or after to compare with', 2500);
      return;
    }
    if (view === 'report' && !(action === 'open' && fig) && dc.key(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (!action || action === 'clear') return;
    if (action === 'open' && !fig) return;
    e.preventDefault();
    e.stopPropagation();
    ({
      gallery: () => setView(t, 'gallery'),
      report: () => setView(t, 'report'),
      filter: () => $('[data-af="text"]', pane)?.focus(),
      open: () => openLightbox(t, fig.dataset.name),
      compare: () => { if (t.sel && pairOf(t, t.sel)) openLightbox(t, t.sel, { compare: true }); },
      prevRound: () => stepRound(t, -1),
      nextRound: () => stepRound(t, 1),
    }[action] || (() => step(t, action)))();
  });

  // Esc in the gallery's bar or field clears the filters (the field first), before app.js's Esc,
  // which would send the keyboard to the editor
  const clearable = e => {
    const t = here();
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.modal') || !t || !t.listing || viewOf(t) !== 'gallery') return false;
    if (!pane.contains(e.target) || !$('#menu').classList.contains('hidden')) return false;
    const field = e.target.matches && e.target.matches('[data-af="text"]');
    return field ? !!e.target.value || U.filtered(t.filters) : !!e.target.closest('.af-bar, .af-body') && U.filtered(t.filters);
  };
  CB.chords.push({
    match: clearable,
    run: e => {
      const t = here();
      if (e.target.matches('[data-af="text"]') && e.target.value) setFilters(t, { text: '' }); else setFilters(t, U.DEFAULT_FILTERS);
    },
  });

  // roundMenu picks the round the gallery shows: all rounds, or one, with its own captures' count.
  function roundMenu(t, anchor) {
    const m = modelOf(t), item = (label, id, n) => ({ html: `<span class="mcheck">${t.filters.round === id ? '✓' : ''}</span><span>${esc(label)}</span>${n != null ? `<span class="mhint">${n}</span>` : ''}`, action: () => setFilters(t, { round: id }) });
    const counts = (t.gallery || {}).rounds || new Map();
    showMenu(anchor, [item('All rounds', '', null), 'sep', ...m.rounds.rounds.map(r => item(`${r.label} · ${counts.get(r.id) || 0}`, r.id, null))]);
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

    // show loads a capture: over is the after a Swipe lays over the before.
    show(a, { over = null } = {}) {
      this.stopMotion();
      this.a = a;
      this.over = over;
      this.seen = false;
      this.broken = false;
      this.size = sizeOf(a);
      this.canvas.replaceChildren();
      this.layer.replaceChildren();
      this.msg(null);
      const ready = size => { if (this.a !== a) return; this.size = size; if (!natural.has(a.url) && !(a.width && a.height)) natural.set(a.url, size); this.fit(); this.lb.drawLayers(); };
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
        + '<div class="row"><button class="tbtn" data-lb="copy-path">Copy Path</button><button class="tbtn" data-lb="original">Open Original</button></div>'));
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
        if (this.motion === motion) this.broke('<div>This GIF does not decode in this browser.</div><div class="row"><button class="tbtn" data-lb="original">Open Original</button></div>');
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
      this.broke(`<div>Cannot show ${esc(a.name)}${status ? ` (${status})` : ''}.</div><div class="row"><button class="tbtn" data-lb="original">Open Original</button></div>`);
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
  class Lightbox {
    constructor(t, name, { compare = false } = {}) {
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
      this.scrim = document.createElement('div');
      this.scrim.className = 'af-scrim';
      this.el = document.createElement('div');
      this.el.className = 'modal af-lb';
      this.el.tabIndex = -1;
      this.el.setAttribute('role', 'dialog');
      this.el.setAttribute('aria-modal', 'true');
      this.el.setAttribute('data-own-keys', '');
      this.el.innerHTML = '<div class="af-lb-top"></div><div class="af-lb-main"><div class="af-col"><div class="af-sides"></div><div class="af-transport hidden"></div></div>'
        + '<aside class="af-lb-rail"><div class="af-rail-scroll"></div><div class="af-rail-foot"></div></aside></div><div class="af-lb-film"></div>';
      document.body.append(this.scrim, this.el);
      this.top = $('.af-lb-top', this.el);
      this.sides = $('.af-sides', this.el);
      this.transport = $('.af-transport', this.el);
      this.rail = $('.af-rail-scroll', this.el);
      this.foot = $('.af-rail-foot', this.el);
      this.film = $('.af-lb-film', this.el);
      this.scrim.addEventListener('click', () => this.close());
      this.el.addEventListener('click', e => this.click(e));
      this.el.addEventListener('change', e => this.change(e));
      this.el.addEventListener('keydown', e => this.key(e));
      this.el.addEventListener('keyup', e => this.keyUp(e));
      this.el.addEventListener('mouseover', e => this.hover(e, true));
      this.el.addEventListener('mouseout', e => this.hover(e, false));
      // the focus stays in the dialog while no dialog opened over it
      this.onFocus = e => {
        if (!this.el.contains(e.target) && !e.target.closest('.modal, #menu') && this.isTop()) this.el.focus({ preventScroll: true });
      };
      document.addEventListener('focusin', this.onFocus);
      // a key reaching the page's body while the lightbox is on top found the focus taken away (a dialog
      // over it closed, giving the focus back to a control gone since): it is the lightbox's
      this.onKey = e => {
        if ((e.target === document.body || e.target === document.documentElement) && this.isTop()) { this.el.focus({ preventScroll: true }); this.key(e); }
      };
      document.addEventListener('keydown', this.onKey);
      this.onResize = () => { for (const s of this.stages || []) if (s.fitted) s.fit(); else s.apply(); this.drawLayers(); };
      addEventListener('resize', this.onResize);
      const opens = +store.get('af.hints', 0) || 0;
      this.hint = opens < HINT_OPENS;
      store.set('af.hints', opens + 1);
      this.el.focus({ preventScroll: true });
    }

    // close closes the lightbox, once the comment being written is dropped; closed, it does nothing.
    close() {
      if (!this.el.isConnected) return;
      if (this.writing) { this.discardWriting(() => this.close()); return; }
      if (this.drag) this.drag.cancel();
      for (const s of this.stages || []) s.stopMotion();
      document.removeEventListener('focusin', this.onFocus);
      document.removeEventListener('keydown', this.onKey);
      removeEventListener('resize', this.onResize);
      this.el.remove();
      this.scrim.remove();
      // a dialog opened over the lightbox (Submit Review…) leaves the app's scrim to the last dialog
      if (!document.querySelector('.modal')) $('#modalBack').classList.add('hidden');
      lb = null;
      const tile = pane.querySelector(`.af-tile[data-name="${CSS.escape(this.name)}"], .af-fig[data-name="${CSS.escape(this.name)}"]`);
      if (tile && tile.matches('.af-tile')) select(this.t, this.name, { focus: true }); else if (tile) tile.focus({ preventScroll: true });
      else if (this.opener && document.contains(this.opener)) this.opener.focus({ preventScroll: true });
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
    // isTop reports whether the lightbox is the dialog on top, which the keyboard is for.
    isTop() { const modals = document.querySelectorAll('.modal'); return modals[modals.length - 1] === this.el; }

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
      if (!a) { this.close(); return; }
      const mark = this.focusMark();
      this.name = name;
      this.picked = '';
      this.drawing = this.moving = null;
      this.stale = false;
      if (this.cmp && !pairOf(this.t, name)) this.cmp = false;
      const { pair, sides, over } = this.sidesOf(name);
      this.shownUrls = this.urlsOf(name);
      this.el.classList.toggle('af-cmp-on', this.cmp);
      this.el.setAttribute('aria-label', this.cmp ? `Compare ${pair.state}` : name);
      for (const s of this.stages || []) s.stopMotion();
      this.sides.classList.toggle('two', sides.length === 2);
      this.sides.innerHTML = sides.map((x, i) => `<div class="af-side">${this.cmp ? `<div class="af-side-lbl">${this.swipe ? '<span class="af-tag">Before</span> ⇆ <span class="af-tag">After</span>' : `<span class="af-tag">${i ? 'After' : 'Before'}</span>`}<span>${esc(this.swipe ? pair.state : x.name)}</span></div>` : ''}`
        + `<div class="af-stage" data-tool="${this.toolNow()}"></div></div>`).join('');
      this.stages = [...this.sides.querySelectorAll('.af-side')].map((box, i) => new Stage(box, this, i));
      this.stages.forEach((s, i) => s.show(sides[i], { over }));
      if (a.gone) this.seen(mediaOf(this.t).find(c => c.media.name === a.name && c.media.annotatedUrl === a.url));
      if (this.hint && !this.cmp && !a.gone) this.sides.querySelector('.af-stage').insertAdjacentHTML('beforeend', `<div class="af-hint">${this.off() ? 'Scroll to pan, ⌘-scroll to zoom · Esc closes' : 'Drag to draw a box · click to drop a point · scroll to pan, ⌘-scroll to zoom · Esc cancels'}</div>`);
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
      if (!this.capture()) { toast(`${this.name} is gone from its folder`, 4000); this.close(); return; }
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
      if (!this.capture()) { toast(`Every comment on ${this.name} is resolved`, 3000); this.close(); return; }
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

    toggleCompare() {
      const pair = pairOf(this.t, this.name);
      if (!this.cmp && !pair) { toast('This capture has no before or after to compare with', 2500); return; }
      this.cmp = !this.cmp;
      this.swipe = false;
      this.show(this.cmp ? pair.after.name : this.name);
    }

    // swipeable says whether the pair shown is the same shape, within SWIPE_RATIO, which Swipe needs.
    swipeable() {
      const pair = this.cmp && pairOf(this.t, this.name), a = pair && sizeOf(pair.before.a), b = pair && sizeOf(pair.after.a);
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
      this.sides.querySelector('.af-hint')?.remove();
      this.drawTop();
      this.drawTransport();
      this.drawRail();
    }

    // ---- the top bar

    drawTop() {
      const t = this.t, a = this.capture();
      if (!a) return;
      const mark = this.focusMark();
      const p = U.parseName(a.name, t.key), m = modelOf(t), round = a.gone ? { label: 'No longer listed' } : m.rounds.rounds.find(r => r.id === m.rounds.of.get(a.name));
      const zoom = `<span class="vr"></span><span class="af-zoom"><button class="icon-btn" data-lb="out" title="Zoom out (−)">−</button><span class="pct"></span><button class="icon-btn" data-lb="in" title="Zoom in (+)">+</button>`
        + '<button class="tbtn" data-lb="fit" title="Fit (0)">Fit</button><button class="tbtn" data-lb="actual" title="Actual size (1)">1:1</button></span><span class="vr"></span>';
      const off = this.blocked(), tool = this.toolNow();
      const tools = `<span class="af-seg" role="group" aria-label="Tool">${[['pan', 'Pan', 'V', ICON.pan, 'Pan (V); Space and a drag pan with any tool'], ['box', 'Box', 'B', ICON.box, 'Draw a box to comment on (B)'],
        ['point', 'Point', 'P', ICON.point, 'Drop a point to comment on (P)']].map(([id, label, , icon, tip]) => `<button data-lb="tool" data-tool="${id}" aria-pressed="${tool === id}" title="${esc(off && id !== 'pan' ? off : tip)}"${off && id !== 'pan' ? ' disabled' : ''}>${icon}${label}</button>`).join('')}</span>`;
      let head;
      if (this.cmp) {
        const pair = pairOf(t, this.name), pairs = pairsOf(t), at = pairs.findIndex(x => x.after.name === pair.after.name);
        const rl = x => (m.rounds.rounds.find(r => r.id === m.rounds.of.get(x.name)) || {}).label || '';
        head = `<span class="af-lb-name">${esc(pair.state)}</span><span class="af-chip">Before · ${esc(rl(pair.before))}</span><span class="af-chip">After · ${esc(rl(pair.after))}</span>`
          + `${at >= 0 ? `<span class="af-lb-pos">pair ${at + 1} of ${pairs.length}</span>` : ''}<span class="spacer"></span>`
          + `<span class="af-seg" role="group" aria-label="Compare mode"><button data-lb="sbs" aria-pressed="${!this.swipe}" title="Side by side (S switches)">Side by side</button>`
          + `<button data-lb="swipe" aria-pressed="${this.swipe}" title="${this.swipeable() ? 'The after over the before, a divider to drag (S switches; [ and ] move it)' : 'Swipe needs a before and an after of the same shape'}"${this.swipeable() ? '' : ' disabled'}>Swipe</button></span>`
          + `${this.swipe ? '' : tools}${zoom}<button class="tbtn" data-lb="lock" aria-pressed="${this.lock}" title="Zoom and scroll move both sides (L)">Linked</button>`;
      } else {
        const o = this.order(), at = o.indexOf(a.name);
        head = `<span class="af-lb-name" title="${esc(a.path)}">${esc(a.name)}</span>${PHASE_TAG[p.phase] || p.lead ? `<span class="af-tag">${esc(PHASE_TAG[p.phase] || p.lead)}</span>` : ''}`
          + `${p.label ? `<span class="af-chip">${esc(p.label)}</span>` : ''}${round ? `<span class="af-chip">${esc(round.label)}</span>` : ''}<span class="af-lb-pos">${at + 1} of ${o.length}</span><span class="spacer"></span>${tools}${zoom}`;
      }
      const canCompare = this.cmp || !!pairOf(t, this.name);
      this.top.innerHTML = head + `<button class="tbtn" data-lb="compare" aria-pressed="${this.cmp}" title="${this.cmp ? 'Back to the capture alone (C)' : canCompare ? 'Compare the before and the after (C)' : 'No before or after of this state to compare with'}"${canCompare ? '' : ' disabled'}>${ICON.compare}Compare</button>`
        + `<button class="icon-btn" data-lb="more" title="More: Open Original, Copy Path, Show in Gallery…" aria-haspopup="menu">${ICON.more}</button><button class="icon-btn" data-lb="close" title="Close (Esc)">${ICON.close}</button>`;
      this.drawZoom();
      this.refocus(mark);
    }

    drawZoom() { const pct = this.top.querySelector('.pct'), s = this.stages && this.stages[0]; if (pct && s) pct.textContent = `${Math.round(s.view.scale * 100)}%`; }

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

    // discardWriting closes the box being written, then runs then: at once when it holds no text typed,
    // else once the reviewer said Discard (CB.confirm). Another close of the box asked for while the
    // question shows (relist or refresh closing the lightbox on a capture gone) waits for the same
    // answer: Discard runs each in turn once the box is gone, whether this question or the composer's
    // own (review.js asks the same) ended it; Cancel runs none and gives the box the keyboard back.
    discardWriting(then = () => {}) {
      const w = this.writing, ta = w && w.el.querySelector('textarea');
      if (!ta || !ta.value.trim() || ta.value.trim() === (w.orig || '')) { this.endWriting(); then(); return; }
      (w.after = w.after || []).push(then);
      if (w.after.length > 1) return;
      CB.confirm({ title: 'Discard this comment?', ok: 'Discard', danger: true }).then(yes => {
        const after = w.after.splice(0);
        if (!yes) { if (this.writing === w) ta.focus(); return; }
        if (this.writing === w) this.endWriting();
        if (!this.writing) for (const f of after) f();
      });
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
    compose(stage, region, { clicked = false } = {}) {
      if (this.writing) { this.discardWriting(() => this.el.isConnected && this.compose(stage, region, { clicked })); return; }
      const a = stage.a, size = stage.size, firstOnly = a.kind === KINDS.animation && (!stage.motion || stage.motion.kind === 'img-gif');
      const el = CB.reviews.composer({
        title: R.spotLabel({ ...region, width: size.w, height: size.h }) + (stage.now() && !firstOnly ? ` · ${R.frameLabel(this.frameOf(stage))}` : ''),
        placeholder: 'Feedback for the agent',
        onSave: body => this.saveNew(stage, region, body),
        onCancel: () => this.endWriting(),
      });
      el.classList.add('af-composer');
      if (firstOnly) el.querySelector('.cb-cm-head').insertAdjacentHTML('afterend', '<div class="af-cnote">Comments on this GIF go on its first frame in this browser</div>');
      stage.el.append(el);
      this.writing = { stage, region, el, clicked, at: performance.now() };
      if (stage.playing()) stage.togglePlay();
      this.drawLayers();
      this.drawRail();
      this.placeComposer();
      requestAnimationFrame(() => el.querySelector('textarea').focus());
    }

    // edit opens the box of a comment's body, beside its region.
    edit(c) {
      if (this.writing) { this.discardWriting(() => this.el.isConnected && this.edit(c)); return; }
      const s = this.stages.find(x => x.a && x.a.name === c.media.name) || this.stages[0], space = spaceOf(this.t.key);
      const el = CB.reviews.composer({
        title: `Edit comment · ${R.mediaPlace(c)}`, placeholder: '', text: c.body, draft: c.status === 'draft' && !c.round,
        onSave: async body => { await CB.reviews.update(space, c.id, { body }); this.endWriting(); },
        onCancel: () => this.endWriting(),
      });
      el.classList.add('af-composer');
      s.el.append(el);
      this.writing = { stage: s, region: c.media, el, id: c.id, orig: c.body };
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
      try { await CB.reviews.update(spaceOf(this.t.key), c.id, { media: { shape: region.shape, x: region.x, y: region.y, w: region.w, h: region.h } }); } catch (e) { toast(`Cannot move the comment: ${e.message || e}`, 5000); }
      this.drawLayers();
    }

    // ---- the transport of a GIF or a video

    drawTransport() {
      const s = this.stages[0], m = !this.cmp && s && s.motion;
      const on = !!m && m.kind !== 'img-gif' && !s.broken;
      this.transport.classList.toggle('hidden', !on);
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
      if (stage !== this.stages[0] || this.transport.classList.contains('hidden')) { this.drawLayers(); return; }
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
      const cites = m.where.map(w => { const c = w.cites.get(a.name); return c ? `${w.label}: ${[...c.places, ...(c.criteria.length ? [c.criteria.join(', ')] : [])].join('; ')}` : ''; }).filter(Boolean);
      this.rail.innerHTML = `<div class="af-rail-sec"><div class="af-rail-h">Comments <span class="af-n">${pins.length}</span><span class="spacer"></span>`
        + `<label class="af-check"><input type="checkbox" data-lb="resolved"${this.resolved ? ' checked' : ''}>Show resolved</label></div>`
        + (off ? `<div class="af-rail-off">${esc(off)}</div>` : pins.length ? '' : this.blocked() ? `<div class="af-rail-none">${esc(this.blocked())}.</div>`
          : `<div class="af-rail-none">${this.tool === 'pan' ? 'Pick Box or Point, then draw' : 'Drag on the capture to draw a box, or click to drop a point'}, to comment on it.</div>`)
        + '<div class="af-cards"></div></div>'
        + `<div class="af-rail-sec"><div class="af-rail-h">This capture</div><dl class="af-facts">`
        + `<dt>File</dt><dd><code>${esc(U.shortPath(a.path))}</code>${a.gone ? '<span class="af-warn">gone</span>' : ''}<button class="act" data-lb="copy-path">Copy Path</button></dd>`
        + `<dt>Image</dt><dd>${s ? `${s.w}×${s.h} ` : ''}${esc(U.typeLabel(p.ext))} · ${esc(R.sizeText(a.size))}</dd>`
        + `${round ? `<dt>Round</dt><dd title="${esc(round.sub)}">${esc(round.label)}</dd>` : ''}`
        + `${mate ? `<dt>${PHASE_TAG[mate.p.phase]}</dt><dd>${esc(mate.name)}<button class="act" data-lb="compare">Compare</button></dd>` : ''}`
        + cites.map(c => { const i = c.indexOf(': '); return `<dt>${esc(c.slice(0, i))}</dt><dd>${esc(c.slice(i + 2))}</dd>`; }).join('')
        + `<dt>Captured</dt><dd>${esc(fullTime(a.modified))}</dd></dl></div>`;
      const cards = $('.af-cards', this.rail);
      for (const pin of pins) cards.append(this.card(pin, space));
      if (this.writing && !this.writing.id) cards.insertAdjacentHTML('beforeend', `<div class="af-writing"><span class="af-pin" data-st="new">${pins.length + 1}</span>Writing a comment on a ${this.writing.region.shape === 'point' ? 'point' : 'box'}…</div>`);
      this.rail.scrollTop = top;
      const st = reviewOf(t), sb = R.submitButton(st, t.key), next = st ? R.nextRound(st).n : 1;
      this.foot.innerHTML = `<button class="tbtn${sb.primary && !off ? ' primary' : ''}" data-lb="submit" title="${esc(off || sb.title)}"${off ? ' disabled' : ''}>Submit Review…${sb.badge ? ` <span class="n">${sb.badge}</span>` : ''}</button>`
        + `<div class="why">${off ? '' : `Opens Submit Review on round ${next} of ${esc(t.key)}'s review: your comments on captures go with those on code and the documents, each kind one you can leave out.`}</div>`;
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
      const crop = this.cropOf(c);
      if (crop) box.insertAdjacentHTML('beforeend', `<div class="af-anno"><div class="crop" data-lb="seen" data-id="${esc(c.id)}" title="The annotated copy the agent opens: the spot drawn into the capture" style="${crop}"></div></div>`);
      box.dataset.space = space;
      return box;
    }

    // cropOf is the style showing a comment's annotated copy cropped around its spot, at least
    // CROP_MIN of the image wide so a point's ring shows near its own size; '' without a copy.
    cropOf(c) {
      const m = c.media, W = +m.width, H = +m.height;
      if (!m.annotatedUrl || !W || !H) return '';
      const px = R.spotPixels(m), box = m.shape === 'point' ? { x0: px.x, y0: px.y, x1: px.x, y1: px.y } : px;
      const margin = Math.max(24, Math.min(W, H) * 0.06), cw = Math.min(W, Math.max(CROP_MIN, box.x1 - box.x0 + 2 * margin));
      const cx = Math.max(0, Math.min(W - cw, (box.x0 + box.x1) / 2 - cw / 2));
      const ch = Math.min(H, Math.max(box.y1 - box.y0 + 2 * margin, Math.min(cw * CROP_H_MAX / CROP_W, H))), cy = Math.max(0, Math.min(H - ch, (box.y0 + box.y1) / 2 - ch / 2));
      const pos = (at, len, all) => (all > len ? (at / (all - len)) * 100 : 0);
      return `aspect-ratio:${cw.toFixed(1)}/${ch.toFixed(1)};background-image:url(&quot;${esc(m.annotatedUrl)}&quot;);background-size:${((W / cw) * 100).toFixed(3)}% auto;`
        + `background-position:${pos(cx, cw, W).toFixed(3)}% ${pos(cy, ch, H).toFixed(3)}%`;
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
      s.el.querySelector('.af-hint')?.remove();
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
      const b = e.target.closest('[data-lb]');
      if (!b || b.disabled) return;
      const s = this.stages[0], a = this.capture();
      ({
        close: () => this.close(),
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
        submit: () => submitReview(this.t),
        'copy-path': () => a && copy(a.path, 'the path of ' + a.name),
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

    moreMenu(anchor) {
      const t = this.t, a = this.capture(), c = this.picked && this.commentOf(this.picked);
      if (!a) return;
      const item = (label, action, title = '') => ({ html: `<span class="mcheck"></span><span>${esc(label)}</span>`, action, title });
      const p = U.parseName(a.name, t.key), others = p.pair ? list(t.listing.artifacts).filter(x => x.name !== a.name && U.parseName(x.name, t.key).pair === p.pair) : [];
      showMenu(anchor, [
        a.gone ? item('Open the Annotated Copy', () => open(a.url, '_blank', 'noopener'), 'The capture is gone from its folder: this is what is kept of it')
          : item('Open Original', () => open(a.url, '_blank', 'noopener'), 'Open the capture in a new tab'),
        item('Copy Path', () => copy(a.path, 'the path of ' + a.name)),
        ...(c && c.media.annotated ? [item('Copy Annotated Copy\'s Path', () => copy(c.media.annotated, 'the annotated copy\'s path'), 'The copy the agent opens, the spot drawn')] : []),
        item('Show in Gallery', () => { this.close(); setView(t, 'gallery'); select(t, a.name, { focus: true }); }),
        ...(others.length ? ['sep', ...others.map(x => item(`${capital(U.parseName(x.name, t.key).phase)}: ${x.name}`, () => this.show(x.name), fullTime(x.modified)))] : []),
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
      if (e.key === 'Tab') { this.trap(e); return; }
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

    // trap keeps Tab within the dialog.
    trap(e) {
      const all = [...this.el.querySelectorAll('button:not([disabled]), input, select, textarea, [tabindex="0"]')].filter(x => x.offsetParent);
      if (!all.length) return;
      const at = all.indexOf(document.activeElement), next = e.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : (at < 0 || at === all.length - 1 ? 0 : at + 1);
      e.preventDefault();
      all[next].focus();
    }
  }

  // openLightbox opens the lightbox on a capture, compared with its pair with compare, in the
  // gallery's order (that of its filters, though the Report shows).
  function openLightbox(t, name, { compare = false } = {}) {
    if (!t.listing || !captureOf(t, name)) return;
    if (lb) lb.close();
    if (lb) return;
    if (!t.gallery) t.gallery = U.galleryOf(t.listing, { rounds: modelOf(t).rounds, filters: t.filters, counts: countsOf(t), cites: modelOf(t).cites, gone: [...goneOf(t).values()] });
    lb = new Lightbox(t, name, { compare });
  }

  // dc is the Report's comments (CB.docComments.mount): on the report rendered, its documents the QA
  // reports and the hand-off, a box keeping its report shown (t.pin), Show of a strip's row picking
  // that report, and the source line's chip, the picker and the strip's button told the counts.
  const dc = CB.docComments.mount({
    view: 'report',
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
      strip.title = U.toolOf(t.listing, openHere(t)).title;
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
    offered: () => { const t = here(); return !!CB.rp && CB.rp.place() === 'editor' && !!t && U.toolOf(t.listing).on; },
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
  CB.on('reviews', d => {
    const t = here();
    if (!t || !d || (d.workspace !== spaceOf(t.key) && !d.off)) return;
    if (shown() && t.listing && pane.dataset.shell) { drawRvBar(t); if (viewOf(t) === 'gallery') drawGallery(t); else drawReport(t); }
    if (lb && lb.t === t) lb.refresh();
    strip.title = U.toolOf(t.listing, openHere(t)).title;
  });
  addEventListener('focus', () => { const t = here(); if (t) load(t); });
  document.addEventListener('visibilitychange', () => { const t = here(); if (t && shown() && document.visibilityState === 'visible') load(t); });
  // The tab widened or narrowed: once it settles, the gallery draws again, its tiles taking the
  // thumbnails their frames now need (those whose thumbnail stays are kept)
  let resizeTimer = 0;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { const t = here(); if (t && t.listing && shown() && pane.dataset.shell && viewOf(t) === 'gallery') drawGallery(t); }, RESIZE_SETTLE);
  }).observe(pane);

  // Alt+4 shows the tool, gives a shown one the keyboard first, or hides it, as Alt+2 does the Ticket tab
  function toggleTool() {
    const focused = () => pane.contains(document.activeElement);
    if (shown() && !focused()) { ($('.af-body', pane) || $('.af-report', pane) || pane).focus({ preventScroll: true }); return; }
    CB.rp.toggle(TAB);
    if (shown()) ($('.af-body', pane) || $('.af-report', pane) || pane).focus({ preventScroll: true });
  }
  CB.chords.push({
    match: e => e.code === 'Digit4' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') && !!CB.rp && CB.rp.place() === 'editor' && !!CB.rp.ticket(),
    run: toggleTool,
  });
  CB.help.push(
    [U.SHORTCUT, 'Show / hide the Artifacts tab: the ticket\'s QA captures and report (focuses a shown one first)'],
    ['G / R in the Artifacts tab', 'Gallery / Report'],
    ['← → ↑ ↓, Home, End, Page Up / Down in the Gallery', 'Select a capture; [ and ] go by QA round, / filters by state, Esc clears the filters'],
    ['Enter or Space on a capture; C on a pair', 'Open it in the lightbox; compare its before and its after'],
    ['V / B / P in the lightbox', 'Pan / draw a box / drop a point to comment on (Space and a drag pan with any tool)'],
    ['+ / − / 0 / 1 in the lightbox', 'Zoom in / out, fit, actual size (⌘ or Ctrl and scroll, or a pinch, zoom at the pointer; scrolling pans)'],
    ['← → / Home / End / N / Shift+N in the lightbox', 'Previous / next capture, first / last; next / previous comment on the capture'],
    ['Space / , / . in the lightbox', 'Play or pause a GIF or a video; while paused, the previous / next frame'],
    ['C / S / L / [ ] in the lightbox', 'Compare the before and the after; side by side or swipe; link or free the two sides; move the divider'],
    ['Enter / Delete on a draft\'s pin', 'Edit / delete the comment'],
  );

  window.CB.artifacts = {
    // open opens the lightbox on a capture of the ticket of the workspace shown
    open: (name, opts) => { const t = here(); if (t) openLightbox(t, name, opts); },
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
      if (CB.rp) CB.rp.show(TAB);
      if (shown()) render();
    },
    // lightbox is the lightbox open, or null (for the tests and the screenshots)
    lightbox: () => lb,
  };
})();
