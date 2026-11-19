'use strict';
// prs.js: the PRs tool, a tab of the right panel beside a workspace with pull requests (CB.rpTabs.prs;
// its strip button, "PRs: <n>", shows only there). It lists the workspace's PRs (GET
// /api/prs/workspace: its ticket's, its no-ticket item's, a PR space's own) with their details from
// GitHub (GET /api/prs), read as the tab shows and with its refresh button, never in the background.
// Get PR feedback reads what their reviewers said (GET /api/prs/feedback): the list under each PR
// groups it by file, and the editors of those files mark each thread on its line with the GitHub
// mark (CB.decor.comments' GitHub layer), whose card (review.js's cards and floating box) shows on a
// click or a hover. Next and Previous, Alt+F9 and Alt+Shift+F9 too, walk the unresolved comments,
// opening each at its line with its card. Send to agent, once confirmed, hands them, or those ticked,
// to the ticket's Claude session as a review round (POST /api/reviews/pr-feedback). The PR
// announcement copies the ticket's PRs as its ledger records them, in the words the profile gives it.
// Ready for review, on a draft's entry, marks it ready for review once confirmed (POST
// /api/prs/ready). Each review thread has Reply, an inline composer under its row (⌘/Ctrl+Enter sends),
// and Resolve or Unresolve, in its row and on its card (POST /api/github/pr/thread/reply and /resolve),
// after which that PR's feedback is read again: in any workspace whose tab lists the PR, a ticket's, a
// PR space or a review space (whose PRs its marker names). With GitHub off (the profile's github feature) it
// reads nothing of GitHub: it lists the PRs the ledger records, with their links and the PR
// announcement. The pure helpers are prsutil's.

(() => {
  const U = prsutil, R = reviewutil;
  const INFO_FRESH = 5000;     // ms a workspace's PRs listed answer again without asking the server
  const DETAILS_FRESH = 60000; // ms the PRs' details show as the tab comes back without reading GitHub again
  const FIND_FRESH = 60000;    // ms a ticket's PRs found on GitHub are not searched for again unless asked
  const PRS_PER_ASK = 20;      // PRs one GET /api/prs names
  const CARD_GRACE = 300;      // ms a card shown on a hover waits for the mouse to come over it

  const svg = (d, w = 14) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.6-3.7M13 2.8v2.6h-2.6"/>'),
    prev: svg('<path d="M10 3.5L5.5 8l4.5 4.5"/>', 12),
    next: svg('<path d="M6 3.5L10.5 8 6 12.5"/>', 12),
    out: svg('<path d="M9.5 2.5h4v4M13.5 2.5L8 8M7 3.5H3.5v9h9V9"/>', 11),
    space: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5M9 3l-1.5 1.5L9 6"/>', 13),
    file: svg('<path d="M3.5 1.5h6l3 3v10h-9z"/>', 12),
    talk: svg('<path d="M2 2.5h12v8H7l-3 3v-3H2z"/>', 12),
    copy: svg('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V3.5a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h2"/>', 12),
    ready: svg('<path d="M1.5 8S3.8 3.5 8 3.5 14.5 8 14.5 8 12.2 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>', 12),
  };
  const SPIN = '<span class="spin"></span>';

  const pane = $('#rpPRs'), strip = $('#rstrip [data-rtool="prs"]');
  const spaces = new Map(); // workspace path → what the tool has of it (spaceOf)
  let showAll = store.get('prs.resolved', false) === true; // Show resolved
  let card = null;          // the card floating over an editor: {box, ed, line, pinned, timer}
  let changes = 0;          // the pull requests changed on GitHub so far, as cb:github-changed tells them

  const list = v => (Array.isArray(v) ? v : []);
  const fullTime = at => { const t = Date.parse(at || ''); return Number.isNaN(t) ? '' : new Date(t).toLocaleString(); };
  const wsPath = () => { const w = CB.ws && CB.ws.active(); return w ? w.path : ''; };
  const here = () => (wsPath() ? spaceOf(wsPath()) : null);
  const shown = () => !!CB.rp && CB.rp.place() === 'editor' && CB.rp.visible() && CB.rp.active() === 'prs';
  const itemsOf = fb => list(fb && fb.prs).flatMap(pr => list(pr && pr.items));
  const itemOf = (sp, id) => itemsOf(sp.feedback).find(it => it.id === id) || null;
  const sentOf = sp => U.sentRounds(((CB.reviews && CB.reviews.state(sp.path)) || {}).rounds);
  const runsOf = path => { const f = S.chgByPath && S.chgByPath.get(path); return f ? f.changes : []; };
  const rootOf = sp => (sp.feedback && sp.feedback.workspace) || sp.path; // where the feedback placed its threads
  const walkOf = sp => (sp && sp.feedback ? U.walkList(sp.feedback.prs, { ws: rootOf(sp), runsOf }) : []);
  const noPRs = path => ({ workspace: path, kind: '', key: '', session: '', prs: [] });
  const github = () => wbprofile.feature('github');

  // spaceOf is what the tool has of a workspace: its PRs listed (info, GET /api/prs/workspace's
  // answer, and why the last ask failed, infoErr), their details by address (details: url → {row, at,
  // error, changed}, changed the change on GitHub told last), its feedback (GET /api/prs/feedback's
  // answer), the requests on their way, the PRs Ready for review is marking (readying) and, for others,
  // why it failed or that it got no answer (readyErr: url → prsutil.readyOutcome's {text, unknown?}),
  // the comments ticked to send (picked), the one gone to last (cur), those shown whole in the list
  // (open), the threads being answered (replying: id → {text, err}, a reply being written) and those
  // whose write runs (threadBusy).
  function spaceOf(path) {
    if (!spaces.has(path)) {
      spaces.set(path, { path, info: null, infoErr: '', infoAt: 0, infoAsk: null, findAsk: null, foundAt: 0, findErr: '', details: new Map(), detailsBusy: false, feedback: null, feedbackErr: '', feedbackBusy: false, readingPR: new Set(),
        readying: new Set(), readyErr: new Map(), picked: new Set(), cur: '', open: new Set(), replying: new Map(), threadBusy: new Set() });
    }
    return spaces.get(path);
  }

  // request calls a route, posting body as JSON when given: {ok, status, json, text}, also when the
  // network fails; a 401 goes to the login page as api() does.
  async function request(path, body) {
    try {
      const res = await fetch('/api/' + path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
  // request at a time and kept INFO_FRESH unless force; the strip's button, the tab and the markers
  // follow. A workspace the server has none for (or a server without the PR routes, 404) has none;
  // an ask that failed otherwise (the server restarting, say) keeps what was listed, saying why
  // (infoErr).
  function loadInfo(sp, force = false) {
    if (sp.infoAsk) return sp.infoAsk;
    if (!force && sp.info && Date.now() - sp.infoAt < INFO_FRESH) return Promise.resolve(sp.info);
    sp.infoAsk = request('prs/workspace?' + new URLSearchParams({ ws: sp.path })).then(r => {
      sp.infoAsk = null;
      sp.infoAt = Date.now();
      const none = r.status === 400 || r.status === 404;
      sp.infoErr = r.ok && r.json || none ? '' : said(r);
      if (r.ok && r.json) sp.info = r.json;
      else if (none) sp.info = noPRs(sp.path);
      if (sp.path === wsPath()) follow();
      if (r.ok && r.json && r.json.kind === 'ticket') findPRs(sp, force);
      return sp.info;
    });
    return sp.infoAsk;
  }

  // findPRs has the server search GitHub for more of a ticket's PRs than its ledger records and the
  // inbox kept (GET /api/prs/workspace?find=1, which keeps a search two minutes), at most once in
  // FIND_FRESH unless force; what it lists then shows, its details read.
  function findPRs(sp, force) {
    if (!github() || sp.findAsk || (!force && Date.now() - (sp.foundAt || 0) < FIND_FRESH)) return;
    sp.findAsk = request('prs/workspace?' + new URLSearchParams({ ws: sp.path, find: '1' })).then(r => {
      sp.findAsk = null;
      sp.foundAt = Date.now();
      if (!r.ok || !r.json) return;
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
  // of it, which is read again.
  async function loadDetails(sp, fresh = false) {
    if (!github()) return;
    const urls = U.toolOf(sp.info).prs.filter(u => { const d = sp.details.get(u); return fresh || !d || Date.now() - d.at >= DETAILS_FRESH; });
    if (!urls.length || sp.detailsBusy) return;
    sp.detailsBusy = true;
    if (shown() && sp.path === wsPath()) render();
    const seen = changes, asks = U.chunks(urls, PRS_PER_ASK).map(part => {
      const params = new URLSearchParams(part.map(u => ['url', u]));
      if (fresh) params.set('fresh', '1');
      return request('prs?' + params).then(r => ({ part, r }));
    });
    const answers = await Promise.all(asks);
    sp.detailsBusy = false;
    const changed = urls.filter(u => (sp.details.get(u) || {}).changed > seen);
    for (const { part, r } of answers) {
      const rows = new Map(list(r.json).filter(x => x && x.url).map(x => [x.url, x]));
      for (const u of part) {
        const row = rows.get(u), was = sp.details.get(u) || {};
        if (changed.includes(u)) continue;
        sp.details.set(u, { at: Date.now(), row: row && !row.error ? row : was.row || null, error: !r.ok ? said(r) : !row ? 'GitHub said nothing of it' : row.error || '' });
      }
    }
    if (shown() && sp.path === wsPath()) render();
    if (changed.length && shown() && sp.path === wsPath()) loadDetails(sp);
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
    if (sp.path !== wsPath()) return;
    syncMarkers();
    if (shown()) render();
  }

  // ---- the strip, the tab and the markers

  // follow brings the strip's button, the tab and the markers in line with the workspace shown: the
  // button, titled with its PRs, for one that has some; the tab hidden for one that has none.
  function follow() {
    const sp = here(), tool = U.toolOf(sp && sp.info);
    strip.title = tool.title;
    if (CB.rp) CB.rp.refresh();
    if (sp && sp.info && !tool.on && shown()) CB.rp.hide();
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

  // ---- the tab

  function render() {
    const sp = here();
    const box = pane.querySelector('.pp-list'), top = box ? box.scrollTop : 0, focused = pane.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    pane.innerHTML = sp && sp.info ? paneHTML(sp) : sp && sp.infoErr ? unknownHTML(sp)
      : `<div class="pp-empty">${SPIN}Looking for this workspace's pull requests…</div>`;
    if (sp) fillCards(sp);
    const now = pane.querySelector('.pp-list');
    if (now) now.scrollTop = top;
    if (focused) { const el = pane.querySelector(focused); if (el) el.focus({ preventScroll: true }); }
  }

  // unknownHTML says why the workspace's pull requests could not be listed, with Try Again.
  const unknownHTML = sp => `<div class="pp-empty"><div class="pp-err">Cannot list this workspace's pull requests: ${esc(sp.infoErr)}</div>`
    + '<button class="tbtn" data-pp="refresh" title="Ask Workbench again">Try Again</button></div>';

  // focusKey is a selector finding again the element of the tab that has the focus, once it is drawn
  // again.
  function focusKey(el) {
    const reply = el.closest('.pp-reply');
    if (reply) return `.pp-reply[data-id="${CSS.escape(reply.dataset.id)}"] textarea`;
    const row = el.closest('[data-id]'), act = el.closest('[data-pp]');
    if (act && act.dataset.pp === 'tick') return `[data-pp="tick"][data-id="${CSS.escape(act.dataset.id)}"]`;
    if (act) return `[data-pp="${CSS.escape(act.dataset.pp)}"]${act.dataset.url ? `[data-url="${CSS.escape(act.dataset.url)}"]` : ''}`;
    return row ? `.pp-item[data-id="${CSS.escape(row.dataset.id)}"]` : null;
  }

  function paneHTML(sp) {
    const tool = U.toolOf(sp.info), fb = sp.feedback, walk = walkOf(sp), gh = github();
    if (!tool.on) return '<div class="pp-empty">This workspace has no pull requests</div>';
    const busy = sp.detailsBusy || sp.feedbackBusy;
    const head = `<div class="pp-head"><span class="pp-title">Pull requests</span><span class="pp-n">${tool.n}</span>` +
      (tool.key ? `<span class="pp-key">${esc(tool.key)}</span>` : '') + '<span class="spacer"></span>' + announceButtonHTML(sp, tool) +
      (gh ? `<label class="pp-all" title="Also list the resolved feedback, and mark its threads in the editors"><input type="checkbox" data-pp="all"${showAll ? ' checked' : ''}>Show resolved</label>` : '') +
      `<button class="icon-btn" data-pp="refresh" title="${gh ? `Read these pull requests from GitHub again${fb ? ', and their feedback' : ''}` : 'List the pull requests again'}"${busy ? ' disabled' : ''}>${ICON.refresh}</button></div>`;
    if (!gh) return head + noteHTML(sp) + listHTML(sp, tool);
    const bar = `<div class="pp-bar"><button class="tbtn primary" data-pp="feedback" title="${esc(`Read what the reviewers of ${tool.n === 1 ? 'its PR' : `all ${tool.n} PRs`} said on GitHub: the review threads, summaries and comments (a PR's own Get feedback reads that one alone)`)}"${sp.feedbackBusy ? ' disabled' : ''}>` +
      `${sp.feedbackBusy ? SPIN + 'Reading GitHub…' : 'Get PR feedback'}</button>` +
      `<span class="pp-walk"><button class="tbtn" data-pp="prev" title="Previous unresolved comment (Alt+Shift+F9)"${walk.length ? '' : ' disabled'}>${ICON.prev}Previous</button>` +
      `<span class="pp-pos" title="The unresolved comments of others, by PR, file and line">${esc(posText(sp, walk))}</span>` +
      `<button class="tbtn" data-pp="next" title="Next unresolved comment (Alt+F9)"${walk.length ? '' : ' disabled'}>Next${ICON.next}</button></span>` +
      '<span class="spacer"></span>' + pickHTML(sp, null) + sendButtonHTML(sp, tool) + '</div>';
    return head + bar + noteHTML(sp) + listHTML(sp, tool);
  }

  // listHTML is the PRs' sections, under a heading for each head branch where they are on more than
  // one: its name, the branches it merges into and how many PRs it has.
  function listHTML(sp, tool) {
    const groups = U.groupsOf(sp.info, tool.prs);
    if (groups.length < 2) return `<div class="pp-list">${tool.prs.map(url => prHTML(sp, url)).join('')}</div>`;
    const headHTML = g => `<div class="pp-bgroup-head"><span class="pp-branch" title="${esc(g.branch ? `Head branch ${g.branch}` : 'Head branch unknown')}">${esc(g.branch || 'Other branches')}</span>` +
      (g.bases.length ? `<span class="pp-base" title="${esc(`Merges into ${g.bases.join(', ')}`)}">→ ${esc(g.bases.join(', '))}</span>` : '') +
      `<span class="spacer"></span><span class="pp-n">${g.prs.length}</span></div>`;
    return `<div class="pp-list">${groups.map(g => `<div class="pp-bgroup">${headHTML(g)}${g.prs.map(url => prHTML(sp, url)).join('')}</div>`).join('')}</div>`;
  }

  // announceButtonHTML is the PR announcement's button (prsutil.announcementButton): on in a ticket's or
  // a no-ticket item's space whose ledger records PRs, its tooltip the message it copies; off, its
  // tooltip says why.
  function announceButtonHTML(sp, tool) {
    const b = U.announcementButton(tool, U.announceText(sp.info));
    return `<button class="tbtn" data-pp="announce" title="${esc(b.title)}" aria-label="${esc(b.label)}"${b.disabled ? ' disabled' : ''}>` +
      `${ICON.copy}<span class="pp-announce">${esc(b.label)}</span></button>`;
  }

  // posText is the walk's count: "3 of 11", nothing before the feedback was read.
  const posText = (sp, walk) => (!sp.feedback ? '' : U.walkText(walk, sp.cur) || 'None open');

  // pickHTML is Select all, Deselect all once each is ticked: over every PR whose feedback was read
  // (url null, the bar's), or over one PR's (its feedback's head), ticking the unresolved comments of
  // others (prsutil.pickAll) or clearing every tick there. Off with none to tick.
  function pickHTML(sp, url) {
    const prs = !sp.feedback ? [] : url ? list(sp.feedback.prs).filter(p => p.url === url) : list(sp.feedback.prs);
    const p = U.pickAll(prs, sp.picked), where = url ? `of ${U.nameOf(url)}` : `of ${prs.length === 1 ? 'the PR read' : `the ${prs.length} PRs read`}`;
    const tip = !sp.feedback ? 'Get PR feedback first' : !p.n ? `No unresolved comments of others ${where}`
      : p.all ? `Untick every comment ${where}` : `Tick the ${p.n} unresolved comment${p.n === 1 ? '' : 's'} of others ${where}, for Send to agent`;
    return `<button class="tbtn${url ? ' pp-pick-pr' : ''}" data-pp="${url ? 'pickpr' : 'pickall'}"${url ? ` data-url="${esc(url)}"` : ''} title="${esc(tip)}"${p.n ? '' : ' disabled'}>` +
      `${p.all ? 'Deselect all' : 'Select all'}</button>`;
  }

  // syncPicks draws again what follows the ticks: Send to agent and the Select all buttons.
  function syncPicks(sp) {
    const tool = U.toolOf(sp.info);
    pane.querySelectorAll('[data-pp="send"]').forEach(b => { b.outerHTML = sendButtonHTML(sp, tool); });
    pane.querySelectorAll('[data-pp="pickall"]').forEach(b => { b.outerHTML = pickHTML(sp, null); });
    pane.querySelectorAll('[data-pp="pickpr"]').forEach(b => { b.outerHTML = pickHTML(sp, b.dataset.url); });
  }

  // pick ticks, or unticks, every comment of the PRs read (url null) or of one PR, as Select all does.
  function pick(sp, url) {
    const prs = list(sp.feedback && sp.feedback.prs).filter(p => !url || p.url === url);
    sp.picked = U.togglePicks(prs, sp.picked);
    render();
  }

  // sendButtonHTML is Send to agent: on in a ticket's space with feedback to send, the ticked comments
  // or else every unresolved one of others; its tooltip says why it is off.
  function sendButtonHTML(sp, tool) {
    const plan = sp.feedback ? U.sendPlan(sp.feedback.prs, sp.picked, sentOf(sp)) : null;
    const why = !tool.ticket ? "Send to agent goes to a ticket's Claude session: this workspace is no ticket's"
      : !plan ? 'Get PR feedback first' : !plan.n ? 'No unresolved comments of others to send' : '';
    const label = plan && plan.ticked ? `Send ${plan.n} to agent…` : 'Send to agent…';
    return `<button class="tbtn" data-pp="send" title="${esc(why || 'Hand the comments to the ticket\'s Claude session as a review round, to address in code (asks first)')}"${why ? ' disabled' : ''}>${esc(label)}</button>`;
  }

  // noteHTML says when the feedback was read and how GitHub's budget stands, or why it could not be
  // read.
  function noteHTML(sp) {
    const fb = sp.feedback, parts = [];
    if (sp.feedbackErr) parts.push(`<span class="pp-err">Cannot read the feedback: ${esc(sp.feedbackErr)}</span>`);
    const of = fb ? list(fb.prs).length : 0, all = U.toolOf(sp.info).n;
    if (fb && fb.fetchedAt) parts.push(`<span title="${esc(fullTime(fb.fetchedAt))}">${of < all ? `Feedback of ${of} of ${all} PRs` : 'Feedback'} read ${esc(U.ago(fb.fetchedAt))}</span>`);
    const low = fb ? U.budgetText(fb.rate) : '';
    if (low) parts.push(`<span class="pp-warn">${esc(low)}</span>`);
    if (sp.infoErr) parts.push(`<span class="pp-err">Cannot list the pull requests again: ${esc(sp.infoErr)}</span>`);
    if (sp.findErr) parts.push(`<span class="pp-warn">Cannot search GitHub for more of its pull requests: ${esc(sp.findErr)}</span>`);
    return parts.length ? `<div class="pp-note">${parts.join('<span class="pp-sep">·</span>')}</div>` : '';
  }

  // prHTML is a PR's section: its ref, state and title, Open on GitHub, Checks, Ready for review on a
  // draft and its PR workspace, why Ready for review failed (or, in the warn tone, that it got no
  // answer and may have marked it all the same), its details, then its feedback once read. With
  // GitHub off it is the PR's ref and its links alone.
  function prHTML(sp, url) {
    const d = sp.details.get(url) || {}, pr = d.row, fpr = sp.feedback ? list(sp.feedback.prs).find(p => p.url === url) : null;
    const ref = U.refOf(url), f = pr ? U.prFacts(pr) : null, title = (pr && pr.title) || (fpr && fpr.title) || '';
    const link = (href, label, tip) => `<a class="tbtn" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(tip)}">${esc(label)}${ICON.out}</a>`;
    const space = github() && CB.askSpace && typeof CB.askSpace.openPR === 'function'
      ? `<button class="icon-btn" data-pp="space" data-url="${esc(url)}" title="Open PR workspace: its head in a worktree, beside an agent to ask about it" aria-label="Open PR workspace">${ICON.space}</button>` : '';
    const top = `<div class="pp-pr-top"><a class="pp-ref" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(url)}">${esc(ref)}</a>` +
      (f && f.state.label ? `<span class="pr-st" data-st="${esc(f.state.key)}">${esc(f.state.label)}</span>` : '') +
      `<span class="pp-pr-title" title="${esc(title)}">${esc(title)}</span></div>`;
    const acts = `<div class="pp-acts">${prFeedbackHTML(sp, url, fpr)}${link(url, 'Open on GitHub', `Open ${ref} on GitHub`)}${link(url + '/checks', 'Checks', `${ref}'s checks on GitHub`)}${readyHTML(sp, url, pr)}${space}</div>`;
    const failed = sp.readyErr.get(url);
    const why = !failed ? '' : failed.unknown ? `<div class="pp-warn pp-ready-err">${esc(failed.text)}</div>`
      : `<div class="pp-err pp-ready-err">Cannot mark it ready for review: ${esc(failed.text)}</div>`;
    const facts = !github() ? '' : f ? factsHTML(f, d.error)
      : `<div class="pp-facts pp-facts-none">${d.error ? `<span class="pp-err">Cannot read it: ${esc(d.error)}</span>` : sp.detailsBusy ? SPIN + 'Reading GitHub…' : ''}</div>`;
    return `<section class="pp-pr" data-url="${esc(url)}">${top}${acts}${why}${facts}${feedbackHTML(sp, fpr)}</section>`;
  }

  // prFeedbackHTML is a PR's own Get feedback: what its reviewers said on GitHub, this PR alone, read
  // again once read; busy while it, or Get PR feedback, reads. With GitHub off, none.
  function prFeedbackHTML(sp, url, fpr) {
    if (!github()) return '';
    const busy = sp.feedbackBusy || sp.readingPR.has(url), name = U.nameOf(url);
    const tip = busy ? `Reading ${name}'s feedback…` : fpr ? `Read ${name}'s feedback again, this PR alone` : `Read what ${name}'s reviewers said on GitHub, this PR alone: its review threads, summaries and comments`;
    return `<button class="tbtn" data-pp="prfeedback" data-url="${esc(url)}" aria-label="Get this PR's feedback" title="${esc(tip)}"${busy ? ' disabled aria-busy="true"' : ''}>` +
      `${busy && sp.readingPR.has(url) ? SPIN : ICON.talk}<span class="pp-prfb">${busy && sp.readingPR.has(url) ? 'Reading…' : fpr ? 'Feedback again' : 'Get feedback'}</span></button>`;
  }

  // readSome is the PRs whose feedback a refresh reads again: null for all of them, where it was read
  // of every PR listed; else those it was read of.
  function readSome(sp) {
    const read = list(sp.feedback && sp.feedback.prs).map(p => p.url), all = U.toolOf(sp.info).prs;
    return all.every(u => read.includes(u)) ? null : read.filter(u => all.includes(u));
  }

  // readyHTML is Ready for review on a draft's entry (prsutil.readyOf), busy while it runs; a narrow
  // tab shows its icon alone, its title saying what it does.
  function readyHTML(sp, url, pr) {
    const busy = sp.readying.has(url);
    if (!busy && (!github() || !U.readyOf(url, pr))) return '';
    const name = U.nameOf(url);
    return `<button class="tbtn" data-pp="ready" data-url="${esc(url)}" aria-label="Ready for review"` +
      ` title="${esc(busy ? `Marking ${name} ready for review…` : `Mark ${name} ready for review: its reviewers are notified (asks first)`)}"${busy ? ' disabled aria-busy="true"' : ''}>` +
      `${busy ? SPIN : ICON.ready}<span class="pp-ready">${busy ? 'Marking ready…' : 'Ready for review'}</span></button>`;
  }

  const toneAttr = t => (t ? ` data-tone="${esc(t)}"` : '');

  // factsHTML lists a PR's details: CI and the checks failing, linking to their runs, its review and
  // each reviewer's latest, a conflict with its base or being behind it, its threads, its last update.
  function factsHTML(f, error) {
    const row = (k, v) => `<span class="pp-k">${k}</span><span class="pp-v">${v}</span>`;
    const failing = f.ci.failing.map(c => (c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer" title="Open its run">${esc(c.name)}</a>` : esc(c.name))).join(', ');
    const people = f.review.people.map(p => `<span class="pp-rv"${toneAttr(p.tone)}${p.at ? ` title="${esc(fullTime(p.at))}"` : ''}><b>${esc(p.login)}</b> ${esc(p.text)}</span>`).join('');
    return '<div class="pp-facts">' +
      row('CI', `<span class="ci-dot" data-ci="${esc(f.ci.key)}"></span><span${toneAttr(f.ci.key === 'red' ? 'bad' : '')}>${esc(f.ci.text)}</span>${failing ? `<span class="pp-failing">${failing}</span>` : ''}`) +
      row('Review', (f.review.text ? `<span class="pp-dec"${toneAttr(f.review.tone)}>${esc(f.review.text)}</span>` : '') + (people || (f.review.text ? '' : '<span class="pp-dim">No reviews yet</span>'))) +
      (f.merge ? row('Merge', `<span${toneAttr(f.merge.tone)}>${esc(f.merge.text)}</span>`) : '') +
      row('Threads', `<span${toneAttr(f.threads.tone)}>${esc(f.threads.text)}</span>`) +
      (f.updatedAt ? row('Updated', `<span title="${esc(fullTime(f.updatedAt))}">${esc(U.ago(f.updatedAt))}</span>${error ? `<span class="pp-err" title="${esc(error)}">refresh failed</span>` : ''}`) : '') +
      '</div>';
  }

  // feedbackHTML is a PR's feedback: by file, then its conversation, or why GitHub gave none.
  function feedbackHTML(sp, fpr) {
    if (!fpr) return '';
    if (fpr.error) return `<div class="pp-fb"><div class="pp-err">GitHub: ${esc(fpr.error)}</div></div>`;
    const items = list(fpr.items), groups = U.feedbackGroups(fpr, { all: showAll, ws: rootOf(sp), runsOf }), sent = sentOf(sp);
    const head = `<div class="pp-fb-head"><span>Feedback</span><span class="pp-n">${esc(U.feedbackCount(fpr))}</span>` +
      (fpr.more ? '<span class="pp-dim" title="GitHub has more threads, replies, reviews or comments than were read: see them there">more on GitHub</span>' : '') +
      (U.pickAll([fpr]).n ? '<span class="spacer"></span>' + pickHTML(sp, fpr.url) : '') + '</div>';
    const none = !items.length ? 'No review comments yet' : `No unresolved feedback: ${items.length.toLocaleString()} resolved`;
    return `<div class="pp-fb">${head}${groups.length ? groups.map(g => groupHTML(sp, g, sent)).join('') : `<div class="pp-none">${none}</div>`}</div>`;
  }

  function groupHTML(sp, g, sent) {
    const talk = g.key === 'conversation';
    return `<div class="pp-group"><div class="pp-file${g.missing ? ' missing' : ''}" title="${esc(g.missing ? `${g.label}: not in this workspace` : g.label)}">${talk ? ICON.talk : ICON.file}` +
      `<span class="pp-fname">${esc(g.label)}</span><span class="pp-n">${g.items.length}</span></div>${g.items.map(it => itemHTML(sp, it, sent)).join('')}</div>`;
  }

  // itemHTML is a comment's row: a tick to send it (an unresolved one), who wrote it and where, its
  // chips and age, a thread's Reply and Resolve or Unresolve (threadActsHTML), an excerpt; shown whole
  // (open), its card under it; being answered, the reply's composer (replyHTML).
  function itemHTML(sp, it, sent) {
    const chips = U.chipsOf(it, sent).map(c => `<span class="pp-chip"${toneAttr(c.tone)}${c.title ? ` title="${esc(c.title)}"` : ''}>${esc(c.text)}</span>`).join('');
    const tick = it.resolved ? '' : `<input type="checkbox" data-pp="tick" data-id="${esc(it.id)}" title="Send this one to the agent (Send to agent sends those ticked, else every unresolved comment of others)"${sp.picked.has(it.id) ? ' checked' : ''}>`;
    const where = U.placeOf(it), whole = sp.open.has(it.id);
    return `<div class="pp-item${it.id === sp.cur ? ' sel' : ''}${it.resolved ? ' resolved' : ''}${whole ? ' whole' : ''}" data-id="${esc(it.id)}" tabindex="0" role="button" aria-label="${esc(`${it.author} on ${where}`)}">` +
      `<span class="pp-tick">${tick}</span><div class="pp-main"><div class="pp-line"><span class="pp-who">${esc(it.author || 'ghost')}</span><span class="pp-place">${esc(where)}</span>${chips}` +
      `<span class="pp-age" title="${esc(fullTime(it.at))}">${esc(U.ago(it.at))}</span>${threadActsHTML(sp, it)}</div><div class="pp-ex">${esc(U.excerpt(it.body))}</div>` +
      (whole ? `<div class="pp-whole" data-card="${esc(it.id)}"></div>` : '') + replyHTML(sp, it) + '</div></div>';
  }

  // threadActsHTML is a thread's Reply and Resolve or Unresolve in its row (prsutil.threadActs), a
  // spinner while one of them runs.
  function threadActsHTML(sp, it) {
    if (sp.threadBusy.has(it.id)) return `<span class="pp-tacts">${SPIN}</span>`;
    const acts = U.threadActs(it, { github: github() });
    return acts.length ? `<span class="pp-tacts">${acts.map(a => `<button class="pp-tact" data-pp="thread" data-act="${esc(a.c)}" data-id="${esc(it.id)}" title="${esc(a.title)}">${esc(a.label)}</button>`).join('')}</span>` : '';
  }

  // replyHTML is the composer of a reply being written to a thread: its text as typed so far, why the
  // last send failed, Cancel and Reply.
  function replyHTML(sp, it) {
    const st = sp.replying.get(it.id);
    if (!st) return '';
    const busy = sp.threadBusy.has(it.id);
    return `<div class="pp-reply" data-id="${esc(it.id)}"><textarea rows="3" spellcheck="true" placeholder="Reply on GitHub (Markdown; ⌘/Ctrl+Enter sends)"${busy ? ' disabled' : ''}>${esc(st.text)}</textarea>` +
      (st.err ? `<div class="pp-err">${esc(st.err)}</div>` : '') +
      `<div class="pp-reply-btns"><button class="tbtn" data-pp="replycancel" data-id="${esc(it.id)}"${busy ? ' disabled' : ''}>Cancel</button>` +
      `<button class="tbtn primary" data-pp="replysend" data-id="${esc(it.id)}"${busy || !st.text.trim() ? ' disabled' : ''}>${busy ? SPIN + 'Replying…' : 'Reply'}</button></div></div>`;
  }

  // fillCards puts the cards of the comments shown whole into their rows.
  function fillCards(sp) {
    for (const slot of pane.querySelectorAll('.pp-whole[data-card]')) {
      const it = itemOf(sp, slot.dataset.card);
      if (it && CB.reviews && CB.reviews.card) slot.appendChild(itemCard(it, sp));
    }
  }

  // itemCard is a comment's card, review.js's (CB.reviews.card): whether it is unresolved, outdated or
  // resolved, its lines, who wrote it and when, Open on GitHub and a thread's Reply and Resolve or
  // Unresolve (cardAct), its Markdown rendered safely, then its replies under it alike.
  function itemCard(it, sp) {
    const RV = CB.reviews, chip = U.chipsOf(it)[0];
    const lines = it.kind !== U.THREAD ? U.placeOf(it) : +it.line > 0 ? R.lineLabel(+it.startLine || +it.line, +it.line) : 'File';
    const where = lines + (it.side === 'old' ? ' · base' : '') + (it.outdated ? ' · outdated' : '');
    const who = (p, at) => [{ text: p.author + (p.bot ? ' (bot)' : '') + (p.mine ? ' (you)' : '') }, { text: U.ago(at), title: fullTime(at) }];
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
    for (const el of pane.querySelectorAll('.pp-item.sel')) el.classList.remove('sel');
    const row = pane.querySelector(`.pp-item[data-id="${CSS.escape(id)}"]`);
    if (row) { row.classList.add('sel'); reveal(row, pane.querySelector('.pp-list')); }
    const pos = pane.querySelector('.pp-pos');
    if (pos && sp.feedback) pos.textContent = posText(sp, walkOf(sp));
  }

  // goTo goes to a comment: a thread on a file of the workspace opens there, out from under the board
  // and a maximized panel, on the line its marker shows on now (else its line, as prsutil.lineOf has
  // it), with its card; a review, a comment or a thread on a file the workspace lacks shows whole in
  // the list.
  async function goTo(sp, it) {
    setCur(sp, it.id);
    if (it.kind !== U.THREAD || it.missing || !it.rel) {
      sp.open.add(it.id);
      if (!shown() && CB.rp) CB.rp.show('prs', 'api');
      render();
      setCur(sp, it.id);
      if (it.missing) toast(`${it.rel || it.path} is not in this workspace: its comment shows in the PRs tab`, 4000);
      return;
    }
    const path = rootOf(sp) + '/' + it.rel, expected = U.lineOf(it, runsOf(path));
    if (typeof revealEditor === 'function') revealEditor();
    try {
      await CB.groups.open(path, { kind: 'file', line: expected, center: true, focus: false, push: true });
    } catch { return; }
    const ed = sp.path === wsPath() && CB.groups.editorFor(path);
    if (!ed) return;
    let line = CB.decor.commentLine(ed, U.LAYER, it.id);
    if (line < 0) line = expected;
    else if (line !== expected) { ed.setPosition({ lineNumber: line + 1, column: 1 }); CB.editor.revealLines(ed, line); }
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
  // paste and Show Terminal once it went, as Submit Review… does.
  async function confirmSend(sp) {
    const info = await loadInfo(sp, true), tool = U.toolOf(info), fb = sp.feedback;
    const why = sp.infoErr ? `Cannot ask Workbench which session takes them: ${sp.infoErr}` : !tool.ticket ? "Send to agent goes to a ticket's Claude session: this workspace is no ticket's"
      : !fb ? 'Get PR feedback first' : !CB.reviews ? 'Sending needs the review routes, which are off here' : '';
    if (why) { toast(why, 4000); return; }
    const plan = U.sendPlan(fb.prs, sp.picked, sentOf(sp));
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
    const showTerminal = session => { if (session && CB.term && typeof CB.term.show === 'function') offer('Show Terminal', () => { close(); CB.term.show(session); }); };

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
        if (o.copy) offer('Copy Prompt', () => copyPrompt(o.prompt));
        ok.textContent = o.retry ? 'Retry' : 'Send';
        return;
      }
      sp.picked.clear();
      if (shown()) render();
      ok.textContent = 'Close';
      ok.onclick = close;
      if (o.sendNow) offer('Send Now', () => sendNow(r.json && r.json.round));
      else if (o.answer) offer('Copy Answer', () => copyAnswer(o.answer));
      else if (o.copy) offer('Copy Prompt', () => copyPrompt(o.prompt));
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
      if (o.queued) { if (o.answer) offer('Copy Answer', () => copyAnswer(o.answer)); return; }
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

  // confirmReady asks before Ready for review marks a draft ready, as GitHub notifies its reviewers
  // (prsutil.readyText), in the confirmation dialog (CB.confirm): Ready for review is the default
  // button; Esc, Cancel and a click outside cancel.
  async function confirmReady(sp, url) {
    if (sp.readying.has(url)) return;
    const words = U.readyText(url);
    if (await CB.confirm({ title: words.question, text: words.note, ok: 'Ready for review' })) markReady(sp, url);
  }

  // markReady marks a draft ready for review (POST /api/prs/ready, as the agent's card does, refusing
  // a PR the workspace does not list, one GitHub has as no open draft and one being marked), its button
  // busy meanwhile. Done, its entry says Open at once and the toast says so, and it is read again here,
  // on the board and on Today (cb:github-changed), as it is where the request got no answer, which may
  // have marked it all the same, its entry saying so; failed, the entry says why, in gh's words where
  // gh failed, the button back, and it is read again, as the server may know it better.
  async function markReady(sp, url) {
    if (sp.readying.has(url)) return;
    const { owner, repo, number } = dashutil.prRef(url);
    sp.readying.add(url);
    sp.readyErr.delete(url);
    if (shown() && sp.path === wsPath()) render();
    const r = await request('prs/ready', { ws: sp.path, repo: `${owner}/${repo}`, number });
    sp.readying.delete(url);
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
    setCur(sp, id);
    if (!shown() && CB.rp) CB.rp.show('prs', 'api');
    render();
    const ta = pane.querySelector(`.pp-reply[data-id="${CSS.escape(id)}"] textarea`);
    if (ta) { ta.focus(); reveal(ta, pane.querySelector('.pp-list')); }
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
  async function threadWrite(sp, it, act, text = '') {
    const url = prOfItem(sp, it.id);
    if (!url || sp.threadBusy.has(it.id)) return;
    sp.threadBusy.add(it.id);
    const st = sp.replying.get(it.id);
    if (st) st.err = '';
    if (shown() && sp.path === wsPath()) render();
    const r = await request(U.threadRoute(act), U.threadBody(sp.path, url, it, act, text));
    sp.threadBusy.delete(it.id);
    const o = U.threadOutcome(r.json, r.status, { act, url, error: said(r) });
    if (o.ok && act === U.THREAD_REPLY) sp.replying.delete(it.id);
    if (!o.ok && act === U.THREAD_REPLY && sp.replying.has(it.id)) sp.replying.get(it.id).err = o.text;
    else toast(o.text, o.ok ? 3000 : 6000);
    if (o.ok || o.unknown) {
      const { owner, repo } = dashutil.prRef(url);
      CB.emit('github-changed', { url, repo: `${owner}/${repo}` });
      loadFeedback(sp, [url]);
    }
    if (shown() && sp.path === wsPath()) render();
  }

  // ---- wiring

  pane.addEventListener('click', e => {
    const sp = here();
    if (!sp) return;
    const b = e.target.closest('[data-pp]');
    if (b && b.tagName === 'BUTTON' && !b.disabled) {
      ({
        refresh: () => { sp.readyErr.clear(); loadInfo(sp, true).then(() => loadDetails(sp, true)); if (sp.feedback) loadFeedback(sp, readSome(sp)); },
        feedback: () => loadFeedback(sp),
        prfeedback: () => loadFeedback(sp, [b.dataset.url]),
        pickall: () => pick(sp, null),
        pickpr: () => pick(sp, b.dataset.url),
        prev: () => step(-1),
        next: () => step(1),
        send: () => confirmSend(sp),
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
    const row = e.target.closest('.pp-item');
    if (!row || b || e.target.closest('a, input, .cb-cm, .pp-reply')) return;
    const it = itemOf(sp, row.dataset.id);
    if (!it) return;
    if (it.kind === U.THREAD && !it.missing && it.rel) { goTo(sp, it); return; }
    if (sp.open.has(it.id)) sp.open.delete(it.id); else sp.open.add(it.id);
    sp.cur = it.id;
    render();
  });
  pane.addEventListener('change', e => {
    const sp = here(), el = e.target;
    if (!sp || !el.dataset || !el.dataset.pp) return;
    if (el.dataset.pp === 'all') {
      showAll = el.checked;
      store.set('prs.resolved', showAll);
      syncMarkers();
      render();
    } else if (el.dataset.pp === 'tick') {
      if (el.checked) sp.picked.add(el.dataset.id); else sp.picked.delete(el.dataset.id);
      syncPicks(sp);
    }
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
  // Enter or Space on a comment's row goes to it, ↑ and ↓ move between the rows
  pane.addEventListener('keydown', e => {
    const row = e.target.classList && e.target.classList.contains('pp-item') ? e.target : null;
    if (!row || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...pane.querySelectorAll('.pp-item')], next = rows[rows.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) { e.preventDefault(); next.focus(); }
  });

  CB.rpTabs.prs = {
    show() {
      const sp = here();
      render();
      if (sp) loadInfo(sp).then(() => { if (shown() && here() === sp) loadDetails(sp); });
    },
    hide() {},
    offered: () => { const sp = here(); return !!sp && U.toolOf(sp.info).on; },
  };

  // Another workspace shows: the panel moves to its place first (app.js, on the same event), then the
  // tool follows it
  CB.on('workspace', () => {
    closeCard();
    queueMicrotask(() => {
      const sp = here();
      if (sp) loadInfo(sp);
      follow();
    });
  });
  // The board's ledger names the PRs of a ticket's space: a PR opened or recorded asks again
  let boardPRs = '';
  CB.on('dashboard', d => {
    const path = wsPath(), t = d && d.data && list(d.data.tickets).find(x => x && x.space && x.space.path === path);
    const sig = path + '\n' + (t ? dashutil.prURLsOf(t).join(' ') : '');
    if (sig === boardPRs) return;
    const first = !boardPRs;
    boardPRs = sig;
    if (!first && path) loadInfo(spaceOf(path), true);
  });
  CB.on('reviews', d => { if (d && d.workspace === wsPath() && shown()) render(); });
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
    list: () => { const sp = here(); return sp ? U.toolOf(sp.info).prs.map(url => { const d = sp.details.get(url); return { url, ref: U.refOf(url), draft: d && d.row ? U.readyOf(url, d.row) : null }; }) : []; },
    // for the Changes view: threads() the unresolved threads of others the feedback read has on the
    // files of the workspace shown, by path (prsutil.fileThreads, empty before Get PR feedback), and
    // open(id) goes to one as Next does
    threads: () => { const sp = here(); return sp && sp.feedback ? U.fileThreads(walkOf(sp), rootOf(sp)) : new Map(); },
    open: id => { const sp = here(), it = sp && itemsOf(sp.feedback).find(x => x.id === id); return it ? goTo(sp, it) : Promise.resolve(); },
  };
})();
