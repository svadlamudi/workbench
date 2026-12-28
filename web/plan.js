'use strict';
// plan.js: the Plan tab, a tab of the right panel beside a workspace whose ticket, or no-ticket item,
// has a plan or a brief (CB.rpTabs.plan; its strip button, "Plan: <file name> (Alt+3)", shows only
// there). It shows the plan whole, as the editor's Markdown preview renders it (markdown.js's
// renderer and sanitizer, Mermaid, coloured code), its lines kept to a readable width: a picker of
// the ticket's plans, newest first, an outline of its headings that jumps to one, unfolding it, and
// marks the one read, and Open in editor, which opens the plan in an editor tab in Editor and Preview
// to edit it there. It reads them from GET /api/tickets/plans: while the tab shows, the listing every
// POLL, and the plan shown again once it changed on disk, its scroll position, folds and keyboard
// kept; while it is hidden only the listing, every LIST_FRESH, so that its button shows once a plan
// is written. Alt+3 shows and hides it. The plan takes comments, as code does (doccomments.js, on the
// plan rendered with lines): select text and press C, or the gutter's +, or J and K to a block and C;
// each is a draft of the review of the ticket's space, shown under its passage; the round goes from
// the workspace header's chip, the pane has no round strip. The pane is on the shared anatomy
// (paneutil.js, pane.js, D39): a head (the plan's name, which picks another of several, one grey
// chip, when it was edited), the tabs Document | Outline | Comments while narrow and the three side
// by side from 760, the outline's and the comments' rows opening in place (Enter on the open row goes
// there), and the pane's actions in its slot head's ⋯. While a selection is in the plan or a box has the focus
// or typed text, a plan changed on disk is not drawn again: the head says so, with Show. The pure
// helpers are planutil's.

(() => {
  const U = planutil;
  const POLL = 2500;        // ms between two looks at the plans while the tab shows
  const REVIEW_POLL = 10000; // ms between two loads of the review of the ticket's space while the tab shows
  const REVIEW_FRESH = 3000; // ms the review answers again without asking
  const LIST_FRESH = 15000; // ms a ticket's plans listed stand while the tab is hidden
  const JUMP_GAP = 8;       // px a jump to a heading leaves above it
  const TEXTS_KEPT = 6;     // the plans read kept, for a plan or a workspace shown again

  const pane = $('#rpPlan'), strip = $('#rstrip [data-rtool="plan"]');
  if (window.wordclip) wordclip.watch(pane); // a row's words cut where a word ends (wordclip.js)
  if (CB.pane && CB.pane.tabsFit) CB.pane.tabsFit(pane);
  const tickets = new Map(); // ticket key → {plans: null until listed, at, err, ask}: its plans as listed
  const texts = new Map();   // ticket key, plan name → {sig, markdown, tooLarge, size, err}: the plans read, the TEXTS_KEPT read last
  const picks = new Map();   // workspace path → the plan picked there by name ('' for the newest)
  const pins = new Map();    // workspace path → the plan a box being written there keeps shown, before the newest
  const tops = new Map();    // workspace path, ticket key, plan name → where the plan was scrolled to there
  let open = false;          // the tab shows (its show and hide hooks)
  let timer = 0, gen = 0;    // the next look, and the look under way, which a newer one makes stale
  let looked = '';           // the workspace and ticket the last look was for
  let rendered = null;       // what the pane holds rendered: {path, key, name, sig, markdown}
  let heldSig = '';          // the version of the plan rendered that a selection or a box holds back, '' for none
  let force = false;         // Show: draw the version held back now
  let reviewAt = 0;          // when the review of the ticket's space was last asked for
  let heads = [], outline = [], frame = 0; // the rendered plan's heading elements, its outline, the outline's mark to come
  let jumped = null;         // the outline's entry the last jump in the rendered plan marks, and where it left it (planutil.currentOf)
  let stripSig = '';         // what the strip was last told: its button and title
  let curK = -2;             // the outline's entry marked as read last
  const P = paneutil;

  const R = reviewutil;
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const textKey = (key, name) => key + '\n' + name;
  const topKey = (path, key, name) => [path, key, name].join('\n');
  const dirOf = path => path.slice(0, path.lastIndexOf('/'));

  // here is the workspace shown and its ticket: {path, key, known}, key '' for none and while the
  // board and the ask spaces are still to tell which (known false).
  function here() {
    const ws = CB.ws && CB.ws.active();
    if (!ws || !CB.rp) return { path: '', key: '', known: true };
    return { path: ws.stack ? ws.stack.parent : ws.path, key: CB.rp.ticket(), known: CB.rp.ticketKnown() };
  }
  const entry = key => { if (!tickets.has(key)) tickets.set(key, { plans: null, at: 0, err: '', ask: null }); return tickets.get(key); };
  const plansHere = () => { const h = here(); return h.key && tickets.has(h.key) ? tickets.get(h.key).plans : null; };
  // unread says the ticket's plans are not listed yet: the first read on its way, or failed. Not
  // "no plan": the tab stays offered (it says it looks for them, or why it could not, with Try
  // again), where reading it as none drew the button off until the list came (w129c2).
  const unread = h => !!h.key && !(tickets.has(h.key) && tickets.get(h.key).plans);
  const offeredNow = () => { const h = here(); return unread(h) || U.offered(plansHere(), open); };
  const shownPlan = h => U.pick(h.key && tickets.has(h.key) ? tickets.get(h.key).plans : null, picks.get(h.path) || pins.get(h.path) || '');
  // holds reports whether the tab holds plan p of the workspace h rendered, in some version
  const holds = (h, p) => !!rendered && !!p && rendered.path === h.path && rendered.key === h.key && rendered.name === p.name;

  // request calls GET /api/<path>: {ok, status, json, text}, also when the network fails; a 401 goes
  // to the login page as api() does.
  async function request(path, params) {
    try {
      const res = await fetch('/api/' + path + '?' + new URLSearchParams(params));
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }

  // ---- the review: comments on the plans

  const spaceOf = key => (CB.docComments ? CB.docComments.spaceOf(key) : '');

  // loadReview asks for the review of the ticket's space, whose comments on the plans the tab shows.
  function loadReview(key) {
    const space = key && spaceOf(key);
    reviewAt = Date.now();
    if (space && CB.reviews && CB.reviews.available()) CB.reviews.load(space, { maxAge: REVIEW_FRESH }).catch(() => {});
  }

  // planComments counts the open comments on a ticket's plans and brief, for the strip's button.
  function planComments(key) {
    const st = key && CB.reviews ? CB.reviews.state(spaceOf(key)) : null;
    return list(st && st.comments).filter(c => R.isDoc(c) && c.doc && c.doc.key === key && R.commentKind(c) === R.KIND_PLAN && (c.status === 'draft' || c.status === 'submitted')).length;
  }

  // ---- reading

  // loadList lists a ticket's plans (GET /api/tickets/plans), one request at a time, standing
  // LIST_FRESH unless force. A server without the route (404) lists none; an ask that failed
  // otherwise keeps what was listed, saying why (err).
  function loadList(key, force = false) {
    const e = entry(key);
    if (e.ask) return e.ask;
    if (!force && e.plans && Date.now() - e.at < LIST_FRESH) return Promise.resolve(e);
    e.ask = request('tickets/plans', { key }).then(r => {
      Object.assign(e, { ask: null, at: Date.now(), err: r.ok || r.status === 404 ? '' : (r.json && r.json.error) || r.text });
      if (r.ok) e.plans = U.plansOf(r.json);
      else if (r.status === 404) e.plans = [];
      return e;
    });
    return e.ask;
  }

  // loadText reads one of a ticket's plans whole (GET /api/tickets/plans with its name), which lists
  // its plans again too. One gone meanwhile (404) leaves the list; a read that failed otherwise keeps
  // what was read before, saying why.
  async function loadText(key, p) {
    const r = await request('tickets/plans', { key, name: p.name }), e = entry(key), id = textKey(key, p.name);
    if (r.ok && r.json && r.json.plan) {
      const t = r.json.plan;
      Object.assign(e, { plans: U.plansOf(r.json), at: Date.now(), err: '' });
      texts.delete(id);
      texts.set(id, { sig: U.sig(t), markdown: String(t.markdown || ''), tooLarge: !!t.tooLarge, size: +t.size || 0, err: '' });
      for (const old of [...texts.keys()].slice(0, Math.max(0, texts.size - TEXTS_KEPT))) texts.delete(old);
    } else if (r.status === 404) {
      e.plans = (e.plans || []).filter(x => x.name !== p.name);
      texts.delete(id);
    } else texts.set(id, { sig: '', markdown: '', tooLarge: false, size: 0, ...texts.get(id), err: r.text });
  }

  // look looks at the plans of the workspace shown while the tab shows: their listing, then the plan
  // to show again when it changed on disk or is another one; then the tab follows, and the next look
  // comes POLL later, none while the page is hidden.
  async function look() {
    clearTimeout(timer);
    if (!open || document.hidden) return;
    const mine = ++gen, h = here();
    looked = h.path + '\n' + h.key;
    if (h.key) {
      const e = await loadList(h.key, true), p = mine === gen ? U.pick(e.plans, picks.get(h.path) || pins.get(h.path) || '') : null;
      const t = p && texts.get(textKey(h.key, p.name)), reread = !!p && (!t || t.err || U.stale({ name: p.name, sig: t.sig }, p));
      if (reread) await loadText(h.key, p);
      if (reread || Date.now() - reviewAt > REVIEW_POLL) loadReview(h.key);
    }
    if (mine !== gen) return;
    follow();
    timer = setTimeout(look, POLL);
  }

  // ---- the strip and the tab

  // follow brings the strip's button and the tab in line with the workspace shown: the button, titled
  // with the plan it shows, while its ticket has one (and while the tab shows); the tab hidden beside
  // a workspace that turns out to have no ticket, else drawn again.
  function follow() {
    const h = here();
    stripTitle();
    if (open && h.path && h.known && !h.key) { CB.rp.hide(); return; }
    draw();
  }

  // stripTitle titles the strip's button with the plan shown and the open comments on the plans.
  function stripTitle() {
    const h = here(), plans = plansHere(), failed = unread(h) && !!entry(h.key).err;
    const title = unread(h) ? U.unreadTitle(failed) : U.title(plans, picks.get(h.path) || pins.get(h.path) || '', planComments(h.key)), sig = [h.path, title, offeredNow()].join('\n');
    if (sig === stripSig) return;
    stripSig = sig;
    strip.title = title;
    if (CB.rp) CB.rp.refresh();
  }

  // skeleton builds the tab's parts once: its head, the outline and the plan beside or above each
  // other, and the place for a state (loading, empty, an error).
  function skeleton() {
    if ($('.pl-main', pane)) return;
    pane.innerHTML = '<div class="tp pa pl" data-tab="document"><div class="pl-head hidden"></div><div class="pl-banner hidden"></div><div class="tp-main pl-wrap"><div class="pl-tabs"></div>'
      + '<div class="pl-main pl-cols pa-body"><div class="pa-scale"><nav class="pl-col pl-ocol pl-outline pa-list" aria-label="Outline of the plan"></nav>'
      + '<div class="pl-col pl-dcol pa-detail"><div class="pl-doc" tabindex="-1"><section class="px-stage fx-host hidden" aria-label="Plan page"></section><div class="dc-strip hidden"></div><div class="md-body pl-body"></div></div></div>'
      + '<div class="pl-col pl-ccol pa-ctx" aria-label="Comments on this plan"></div></div></div></div><div class="pl-state hidden"></div></div>';
    // pa-scale (D43): the pane's tier from its own size; short and wide show the columns, no tabs
    scaler = CB.pane.scale($('.pl', pane), () => { if (open) draw(); });
    // the columns also change inside a tier (docked bottom crossing 1100)
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => { const r = $('.pl', pane); if (open && r && r.dataset.cols && r.dataset.cols !== String(cols())) draw(); }).observe($('.pl', pane));
    pane.addEventListener('toggle', e => { if (e.target.matches && e.target.matches('.pl-ccol details[data-fold="resolved"]')) resolvedOpen = e.target.open; }, true);
    pane.addEventListener('toggle', e => { const f = e.target.matches && e.target.matches('.pl-outline details.pl-og') ? e.target.dataset.fold.slice(3) : ''; if (f) { if (e.target.open) groupsOpen.add(f); else groupsOpen.delete(f); } }, true);
    const doc = $('.pl-doc', pane), mark = () => { if (!frame) frame = requestAnimationFrame(markRead); };
    doc.addEventListener('scroll', mark, { passive: true });
    doc.addEventListener('toggle', mark, true); // a fold opened or closed moves the headings under it
    wireRows();
  }

  // slow is a first read on the one loading contract (paneutil.loading): nothing at first, skeleton
  // rows, "Still loading…", then Try again; what is the read waited on, answered once a draw needs
  // it no more.
  const waiting = { what: '', used: false };
  function slow(what, rows) {
    if (waiting.what && waiting.what !== what) CB.pane.answered(`plan ${waiting.what}`);
    Object.assign(waiting, { what, used: true });
    return P.loading({ rows, waited: CB.pane.waiting(`plan ${what}`, draw).waited() });
  }

  // draw draws the tab for the workspace shown: the plan, or what stands in for it.
  function draw() {
    if (!open) return;
    skeleton();
    const h = here(), e = h.key ? tickets.get(h.key) : null, p = shownPlan(h), t = p ? texts.get(textKey(h.key, p.name)) : null;
    const head = $('.pl-head', pane), state = $('.pl-state', pane);
    const keep = holds(h, p); // the plan shown stays while it is read again
    // a selection in the plan, or a box with the focus or typed text, holds back a new version of it
    const held = keep && !!t && !t.tooLarge && !!t.sig && rendered.sig !== t.sig && !force && dc.holds();
    heldSig = held ? t.sig : '';
    let say = '';
    waiting.used = false;
    if (!h.key) say = h.known ? P.empty({ title: 'No ticket here', rows: [{ icon: 'file', text: 'A plan belongs to a ticket: this workspace has none' }] })
      : P.head({ key: 'Plan', ui: true, status: 'Finding the workspace\'s ticket', tone: 'prog' }) + slow('ticket', 4);
    else if (!e || !e.plans) say = e && e.err ? P.head({ key: 'Plan', ui: true, chip: h.key }) + retryHTML(`Cannot list ${h.key}'s plans`, e.err)
      : P.head({ key: 'Plan', ui: true, chip: h.key, status: 'Looking for the plans', tone: 'prog' }) + slow('list ' + h.key, 4);
    else if (!p) say = emptyHTML(h.key);
    else if (t && t.err && !t.sig && !keep) say = retryHTML(`Cannot read ${p.name}`, t.err);
    else if (t && t.tooLarge) say = largeHTML(p, t);
    else if (!t && !keep) say = slow('text ' + h.key + ' ' + p.name, 6) || ' ';
    if (!waiting.used && waiting.what) { CB.pane.answered(`plan ${waiting.what}`); waiting.what = ''; }
    const root = $('.pl', pane), wrap = $('.pl-wrap', pane), banner = $('.pl-banner', pane);
    patch(head, p ? headHTML(p, t, !say, held) : '');
    head.classList.toggle('hidden', !p);
    // a re-read that failed says so over the plan read before, which stays
    const stale = !say && !!p && !!t && !!t.err;
    patch(banner, stale ? retryHTML(`Cannot read ${p.name} again`, t.err, { stale: true }) : '');
    banner.classList.toggle('hidden', !stale);
    CB.pane.busy(root, !!p && !say && !!e && !!e.ask && !t);
    state.classList.toggle('hidden', !say);
    wrap.classList.toggle('hidden', !!say);
    root.dataset.cols = String(cols());
    root.dataset.tab = cols() === 2 && tabHere(h) === 'document' ? 'outline' : tabHere(h);
    if (say) { patch(state, say); return; }
    drawTabs(h);
    if (held) { dc.held(true); return; }
    if (t && !t.tooLarge && t.sig) renderPlan(h, p, t);
    if (wanted || landed) land();
  }

  // patch puts html into el unless it holds it already, giving the keyboard back to the control that
  // replaced the focused one.
  function patch(el, html) {
    if (el._html === html) return;
    const a = document.activeElement, inside = !!a && el.contains(a), act = inside && a.dataset ? a.dataset.pl : '', row = inside ? a.closest('.pa-row[data-id]') : null, rid = row ? row.dataset.id : '';
    const top = el.scrollTop;
    el._html = html;
    // the Comments column moves its rows as they come, go and move (MO-panes-6)
    // (drawn once, the column is no longer a first paint, whatever the motion setting was then)
    if (CB.motion && el.classList.contains('pl-ccol')) { CB.motion.list(el, () => { el.innerHTML = html; }, c => (c.dataset && c.dataset.id) || ''); el.setAttribute('data-mo', ''); }
    else el.innerHTML = html;
    el.scrollTop = top;
    const again = rid ? [...el.querySelectorAll('.pa-row[data-id]')].find(r => r.dataset.id === rid) : null;
    if (again && (!act || act === 'row')) again.querySelector('.tp-cr').focus({ preventScroll: true });
    else if (act) { const b = $(`[data-pl="${act}"]`, el); if (b) b.focus({ preventScroll: true }); }
    else if (inside && a.dataset && a.dataset.plTab) { const b = $('[data-pl-tab][aria-selected="true"]', el); if (b) b.focus({ preventScroll: true }); }
  }

  // retryHTML is a failed read: a server that could not be reached is the one sentence every pane
  // says (paneutil.unreachable, G-01); any other failure is named, with its cause.
  const retryHTML = (title, why, { stale = false } = {}) => (P.unreached(why) ? P.unreachable({ stale }) : P.err({ title, why, actions: P.btn('Try again', { data: { pl: 'retry' }, tip: 'Ask Workbench again' }) }));

  // emptyHTML says the ticket has no plan yet, and teaches where one comes from: its space's docs folder.
  const emptyHTML = key => P.empty({ title: 'No plan yet',
    rows: [{ icon: 'bot', text: `The ticket session writes ${key}-<name>-plan.md as it plans the work` }, { icon: 'file', text: `It lands in ${wbprofile.get().spaceDocsFolder} and shows here` }, { key: 'C', text: 'Comments on the passage picked, for the next round' }],
    foot: 'A plan takes comments as code does: they go to the agent with the round, from the header.' });

  // largeHTML says a plan is more than the tab reads, with Open in editor.
  const largeHTML = (p, t) => P.empty({ title: `${p.name} is ${U.sizeText(t.size || p.size)}`, rows: [{ icon: 'file', text: `More than the ${U.sizeText(U.READ_MAX)} this pane reads` }],
    action: P.btn('Open in editor', { key: 'O', data: { pl: 'open' }, tip: `Open ${tilde(p.path)} in an editor tab` }) });

  // headHTML is the head of the plan shown: its name, which picks another of several, a brief's chip,
  // when it changed and its size, or that it changed on disk with Show while its re-render is held
  // (held), the chip of its comments, the outline's toggle while the plan shows (shows), and Open in
  // editor. Show and the picker stand: Show reads "Up to date" while nothing is held, and the picker
  // of a ticket with one plan is off, saying so (w127d).
  function headHTML(p, t, shows, held = false) {
    const plans = plansHere() || [], m = U.headOf(p, rendered && rendered.name === p.name ? rendered.markdown : (t && t.markdown) || '');
    const right = held ? `<span class="pa-age pl-meta held">changed on disk</span>${P.btn('Show', { data: { pl: 'show' }, tip: 'The plan changed on disk since it was drawn: show the new version' })}`
      : `<span class="pl-meta">${P.age(`edited ${P.when(p.modified)}`, { tip: `Modified ${P.whenTip(p.modified)} · ${U.sizeText(p.size)}` })}</span>${P.btn('Up to date', { data: { pl: 'show' }, disabled: true, tip: 'The plan shown is the latest version' })}`;
    const where = `${tilde(p.path)} · edited ${P.when(p.modified)}`, one = plans.length < 2;
    return P.head({ key: U.shortName(m.name, here().key), ui: true, icon: 'file', menu: true, tip: one ? `${where}\nThis ticket has one plan` : `${where}\n${plans.length} plans: pick the one to show`, chip: m.chip, right })
      .replace('class="pa-keyt"', 'class="pa-keyt pl-name"').replace('data-pa="menu"', `data-pa="menu" data-pl="pick" data-menu${one ? ' disabled' : ''}`);
  }

  // ---- the tabs and the columns: Document | Outline | Comments while narrow, the three side by side
  // from 760 (plan.css), the last tab picked kept per workspace

  const tabHere = h => U.tabOf(store.get('plan.tab.' + h.path, 'document'));
  let scaler = null;
  // cols is how many columns the pane shows (planutil.colsOf): 1 the tab's one, 2 the outline or the
  // comments beside the document (docked bottom), 3 all of them. sideTabs are the tabs that still
  // pick something then: with 2, Outline | Comments pick the left column.
  const cols = () => { const r = $('.pl', pane); return U.colsOf(scaler ? scaler.tier() : 'narrow', r ? r.getBoundingClientRect().width : 0, P.TIER.ctx); };
  const tabsAt = n => (n === 1 ? U.TABS : n === 2 ? ['outline', 'comments'] : []);
  const stepTab = dir => { const ids = tabsAt(cols()); if (!ids.length) return false; const cur = tabHere(here()); setTab(P.tabStep(ids, ids.includes(cur) ? cur : ids[0], dir), { focus: true }); return true; };
  function setTab(id, { focus = false } = {}) {
    const h = here();
    store.set('plan.tab.' + h.path, U.tabOf(id));
    draw();
    if (focus) focusTab();
  }
  function focusTab() {
    const tab = tabHere(here()), col = $(tab === 'outline' ? '.pl-ocol' : tab === 'comments' ? '.pl-ccol' : '.pl-doc', pane);
    const to = tab === 'document' ? col : $('.pa-row[data-open] .tp-cr, .pa-row .tp-cr', col) || col;
    if (to) { if (!to.hasAttribute('tabindex') && to.tagName !== 'BUTTON') to.tabIndex = -1; to.focus({ preventScroll: true }); }
  }
  function drawTabs(h) {
    const two = cols() === 2, tab = two && tabHere(h) === 'document' ? 'outline' : tabHere(h), n = threadRows(h);
    patch($('.pl-tabs', pane), P.tabs([...(two ? [] : [{ id: 'document', label: 'Document', on: tab === 'document' }]), { id: 'outline', label: 'Outline', count: outline.length || '', on: tab === 'outline' },
      { id: 'comments', label: 'Comments', count: U.openThreads(n) || '', on: tab === 'comments', tip: U.threadsTip(n) }], { attr: 'data-pl-tab', label: 'Views of the plan' }));
    drawComments(h);
  }

  // ---- the plan's own comments as rows (the shared comment row), in the Comments tab or column

  let openRow = { list: '', id: '' }; // the row open in place: of the outline (its k), the other plans (its name) or the comments (its id)
  const isOpen = (listName, id) => openRow.list === listName && openRow.id === String(id);
  // threadRows are a plan's comments as rows: the plan shown's, or the one named.
  function threadRows(h, name = '') {
    const p = name ? { name } : shownPlan(h), st = h.key && CB.reviews ? CB.reviews.state(spaceOf(h.key)) : null;
    return p ? U.threadsOf(list(st && st.comments).filter(c => R.isDoc(c)), h.key, p.name, { resolved: true }) : [];
  }
  // threadActs are a comment's actions [act, label, key, why it is off]: Edit and Discard stand on
  // every comment, off with their reason where they do not apply (w127d)
  const threadActs = r => [['edit', 'Edit', 'E', r.st === 'ok' ? 'Reopen it to edit it' : ''], ['delete', 'Discard', '', r.st === 'draft' ? '' : 'Only a draft can be discarded'],
    ...(r.st === 'draft' ? [] : r.st === 'ok' ? [['reopen', 'Reopen', '', '']] : [['resolve', 'Resolve', '', '']])];
  const actBtns = (r, acts) => acts.map(([a, l, k, off], i) => P.btn(l, { key: off ? '' : k, quiet: i > 0, disabled: !!off, tip: off, data: { pl: 'thread', act: a, id: r.id } })).join('');
  // answerHTML is the agent's answer under a comment, as Comments shows it (an outdated one's too)
  const answerHTML = r => { const did = ((r.c && r.c.resolution) || {}).did; return did ? `<div class="cm-out" data-st="${esc(r.st)}">${P.avatar('bot')}${CB.pane.words(did)}</div>` : ''; };
  function threadDetail(r) {
    const quote = String((r.c.doc && r.c.doc.quote) || '').trim(), by = R.authorLabel ? R.authorLabel(r.c) : '';
    return `${quote ? `<div class="pl-quote">${esc(quote)}</div>` : ''}${CB.pane.words(r.c.body)}${by ? `<div class="tp-dim pl-by">${esc(by)}</div>` : ''}${answerHTML(r)}`
      + `<div class="tp-btns">${actBtns(r, threadActs(r))}</div>`;
  }
  const threadRowHTML = r => P.row({ id: r.id, st: r.st, text: r.text || '(no text)', tag: r.tag, ev: esc(r.word), open: isOpen('cm', r.id), detail: threadDetail(r), data: { list: 'cm' } });
  // drawComments lists the plan's comments: the open ones (the tab's and the head's one count), then
  // the resolved folded under their own line, which keeps how it was left.
  let resolvedOpen = false;
  function drawComments(h) {
    const all = threadRows(h), { open: rows, resolved } = U.threadSplit(all), col = $('.pl-ccol', pane);
    const none = P.empty({ title: 'No comments on this plan', rows: [{ key: 'C', text: 'Comments on the selection or the block picked in the Document' }, { key: 'J', text: 'J and K step through its blocks' }, { icon: 'arrow', text: 'They go to the agent with the round, from the header' }] });
    const old = U.threadCounts(all).outdated, oldNote = old ? `<span class="pl-colold" title="${esc(`${old} of them on a passage that changed since`)}">${old} outdated</span>` : '';
    patch(col, P.sectionHead('Comments', rows.length || '', oldNote).replace('tp-h pa-h', 'tp-h pa-h pl-colh') + (rows.length ? rows.map(threadRowHTML).join('') : all.length ? '<div class="tp-none pl-onone">None open</div>' : none)
      + (resolved.length ? P.fold('Resolved', String(resolved.length), { open: resolvedOpen, id: 'resolved', body: resolved.map(threadRowHTML).join('') }) : ''));
  }
  // docCard is a comment under its passage in the Document: the same shared comment row, opening in
  // place there (its full text and its actions), so a thread looks the same in all three views.
  const docOpen = new Set(), docSeen = new Map(); // docSeen: each card's comment as drawn, for a click while the review is read again
  const docActs = r => threadActs(r).filter(([a]) => a !== 'goto');
  function docRowHTML(r) {
    const by = R.authorLabel ? R.authorLabel(r.c) : '';
    const detail = `${CB.pane.words(r.c.body)}${by ? `<div class="tp-dim pl-by">${esc(by)}</div>` : ''}${answerHTML(r)}`
      + `<div class="tp-btns">${actBtns(r, docActs(r))}</div>`;
    return P.row({ id: r.id, st: r.st, text: r.text || '(no text)', tag: r.tag, ev: esc(r.word), open: docOpen.has(r.id), detail, data: { list: 'doc' } });
  }
  const docRowOf = c => ({ id: String(c.id), c, ...U.threadRow(c) });
  function docCard(c) {
    const el = document.createElement('div');
    el.className = 'cb-cm pl-th';
    el.dataset.id = String(c.id);
    docSeen.set(el.dataset.id, c);
    el.innerHTML = docRowHTML(docRowOf(c));
    return el;
  }
  // docToggle opens a comment of the Document in place, or closes it, and picks it.
  function docToggle(el) {
    const id = el.dataset.id, c = list((CB.reviews.state(spaceOf(here().key)) || {}).comments).find(x => String(x.id) === id) || docSeen.get(id);
    if (!c) return;
    if (docOpen.has(id)) docOpen.delete(id); else docOpen.add(id);
    el.innerHTML = docRowHTML(docRowOf(c));
    dc.pick(id, { scroll: false });
    const b = el.querySelector('.tp-cr');
    if (b) b.focus({ preventScroll: true });
  }
  function docMenu(el) {
    const id = el.dataset.id, c = list((CB.reviews.state(spaceOf(here().key)) || {}).comments).find(x => String(x.id) === id);
    return c ? docActs(docRowOf(c)).map(([a, l, k]) => ({ label: l, kbd: k, action: () => threadAct(id, a) })) : [];
  }

  // threadAct runs a button, or a menu's item, of a comment's row.
  function threadAct(id, action) {
    if (action === 'goto' || action === 'edit') {
      const h = here();
      wanted = { id: String(id), action, at: h.path + '\n' + h.key, since: Date.now() };
      if (cols() === 1) setTab('document');
      requestAnimationFrame(land);
      return;
    }
    dc.act(id, action);
  }
  // A comment asked for (a row's click, Edit) waits in wanted until the Document holds it under its
  // passage: the plan may still be read or drawn when the click comes. land takes it there once it
  // is; a pick lost to a redraw right after (the review read again) is made again for a moment,
  // until the next key, click or scroll in the tab.
  let wanted = null, landed = null;
  const WANT_FOR = 15000, LAND_FOR = 3000;
  const threadEl = id => $(`.pl-wrap:not(.hidden) .pl-doc .dc-thread .cb-cm[data-id="${CSS.escape(id)}"]`, pane);
  function land() {
    const h = here(), at = h.path + '\n' + h.key;
    if (wanted && (wanted.at !== at || Date.now() - wanted.since > WANT_FOR)) wanted = null;
    if (landed && (landed.at !== at || Date.now() - landed.since > LAND_FOR)) landed = null;
    if (!open) return;
    if (wanted && holds(h, shownPlan(h)) && (cols() > 1 || tabHere(h) === 'document') && threadEl(wanted.id)) {
      const w = wanted;
      wanted = null;
      if (w.action === 'edit') dc.act(w.id, 'edit');
      else { dc.pick(w.id); $('.pl-doc', pane).focus({ preventScroll: true }); landed = { id: w.id, at, since: Date.now() }; }
      return;
    }
    if (landed) { const el = threadEl(landed.id); if (el && !el.classList.contains('dc-cur')) dc.pick(landed.id); }
  }
  for (const type of ['keydown', 'mousedown', 'click', 'wheel']) pane.addEventListener(type, () => { landed = null; }, true);

  // renderPlan renders a plan read (t) into the tab, unless it holds it already: when the same plan
  // changes on disk, as its scroll position and folds were there, else as it was left there before;
  // the keyboard stays on what it was on, or its counterpart, a comment's box keeping its text, focus
  // and caret; then its comments go under their passages (doccomments.js). A plan held already has its
  // comments placed again when the plans listed change, as the strip names the other plans' comments.
  function renderPlan(h, p, t) {
    const doc = $('.pl-doc', pane), body = $('.pl-body', pane), same = holds(h, p), listed = (plansHere() || []).map(x => x.name).join('\n');
    if (same && rendered.sig === t.sig) {
      if (rendered.listed !== listed) { rendered.listed = listed; dc.decorate(); }
      return;
    }
    keepTop();
    const top = same ? doc.scrollTop : tops.get(topKey(h.path, h.key, p.name)) || 0;
    const spot = focusSpot(), folds = same ? foldsOf(body) : [];
    if (!same) jumped = null;
    dc.before();
    body.replaceChildren(fragmentOf(t.markdown, dirOf(p.path)));
    refold(body, folds);
    rendered = { path: h.path, key: h.key, name: p.name, sig: t.sig, markdown: t.markdown, listed };
    heldSig = '';
    dc.held(false);
    drawOutline();
    dc.decorate();
    renderMermaid(body);
    colorFences(body);
    stage.draw();
    outlineCounts(dc.counts());
    doc.scrollTop = top;
    refocus(spot);
    // the diagrams drawn from their cache come in before the next paint, and may have moved it
    // the place again once it is laid out, unless a jump or a scroll since moved it (a click on a
    // heading in that frame keeps where it went)
    const put = doc.scrollTop;
    requestAnimationFrame(() => { if (rendered && rendered.sig === t.sig && doc.scrollTop === put) { doc.scrollTop = top; markRead(); } });
  }

  // focusSpot notes the control of the plan or its outline that has the keyboard (a link, a fold's
  // summary, an entry), so that refocus can give the keyboard to its counterpart once they are drawn
  // again: its box, its kind and its place and text among those of its kind there.
  function focusSpot() {
    const a = document.activeElement, box = [$('.pl-outline', pane), $('.pl-body', pane)].find(b => b !== a && b.contains(a));
    return box ? { node: a, box, tag: a.tagName, at: [...box.getElementsByTagName(a.tagName)].indexOf(a), text: a.textContent } : null;
  }

  // refocus gives the keyboard back to the control focusSpot noted, once the plan or its outline was
  // drawn again: while it is there, it kept it; else its counterpart (planutil.counterpart) takes it,
  // or the plan when it has none.
  function refocus(spot) {
    if (!spot || spot.node.isConnected) return;
    const kin = [...spot.box.getElementsByTagName(spot.tag)], k = U.counterpart(kin.map(x => x.textContent), spot.at, spot.text);
    (k >= 0 ? kin[k] : $('.pl-doc', pane)).focus({ preventScroll: true });
  }

  // foldsOf notes which of the plan's folds (<details>) are open, by their summaries' texts, so that
  // refold leaves them so once the same plan is drawn again: a re-read keeps what was unfolded.
  const summaryOf = d => { const s = d.querySelector(':scope > summary'); return s ? s.textContent : ''; };
  const foldsOf = body => [...body.querySelectorAll('details')].map(d => ({ open: d.open, text: summaryOf(d) }));
  function refold(body, folds) {
    const now = [...body.querySelectorAll('details')], texts = now.map(summaryOf);
    folds.forEach((f, i) => { const k = U.counterpart(texts, i, f.text); if (k >= 0) now[k].open = f.open; });
  }

  // keepTop remembers where the plan rendered is scrolled to, for when it shows there again.
  function keepTop() {
    const doc = $('.pl-doc', pane);
    if (rendered && doc && doc.offsetParent) tops.set(topKey(rendered.path, rendered.key, rendered.name), doc.scrollTop);
  }

  // fragmentOf renders a plan as the editor's preview does (markdown.js's renderer and sanitizer, the
  // classes its raw HTML gives dropped, code highlighted), with lines for its comments, and with the
  // links and images of a plan of folder dir (planutil.linkOf, imageOf): web links open in a new tab,
  // a link to a document of the folder opens it in the editor, a link to a heading stays, others are
  // text; an image shows from the web as the drawer's do, or from the attachments folder of pasted
  // images, else as its text.
  function fragmentOf(md, dir) {
    const frag = dropForeignClasses(sanitizeMarkdownHTML(renderMarkdownDoc(md, { lines: true })));
    for (const pre of frag.querySelectorAll('pre[data-lang]')) pre.innerHTML = highlightFence(pre.textContent, pre.dataset.lang);
    const ws = CB.ws && CB.ws.active();
    for (const a of frag.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href'), l = U.linkOf(href, dir);
      if (l.kind === 'web') { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
      else if (l.kind === 'anchor') a.dataset.jump = l.to;
      else if (l.kind === 'doc') {
        a.dataset.doc = l.to;
        a.href = '#' + new URLSearchParams({ p: (ws && ws.pid) || '', f: l.to }); // a deep link, for a middle click and Copy link
        a.title = `Open ${tilde(l.to)} in the editor`;
      } else { a.removeAttribute('href'); a.title = tilde(l.to) || href; a.classList.add('pl-nolink'); }
    }
    for (const img of frag.querySelectorAll('img')) {
      const i = U.imageOf(img.getAttribute('src'), dir), src = i.kind === 'web' ? i.to : i.kind === 'file' ? mdAttachmentURL(i.to) : '';
      if (!src) { img.replaceWith(img.alt || ''); continue; }
      img.src = src;
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
    }
    return frag;
  }

  // drawOutline lists the rendered plan's headings (planutil.outlineOf) for jumps; the same ones listed
  // again keep their entries, its mark and the keyboard.
  function drawOutline() {
    heads = [...$('.pl-body', pane).querySelectorAll('h1, h2, h3, h4, h5, h6')];
    outline = U.outlineOf(heads.map(el => ({ level: +el.tagName.slice(1), text: el.textContent })));
    outlineCounts(dc.counts());
  }

  // outlineCounts draws the outline's rows (planutil.outlineRows). A click or Enter on a heading goes
  // to it in the Document (goSection); a heading with open comments, or the decisions' with a question
  // that waits on you, carries a chip at its right, and the chip (not the row) opens those in place.
  // Then the ticket's other plans, each a click away. A heading of the plan with comments shows their
  // count in its gutter.
  const groupsOpen = new Set(); // the outline's folded runs of like headings (planutil.outlineGroups) left open
  function outlineCounts(counts) {
    const h = here(), p = shownPlan(h), lines = outline.map(o => +(heads[o.i] && heads[o.i].dataset.line) || 0), n = doccommentsutil.outlineCounts(lines.map(line => ({ line })), counts.placed);
    const asks = stage.asks(), rows = U.outlineRows(outline, n, { ask: U.askEntry(outline), questions: asks.length });
    outline.forEach((o, k) => { const el = heads[o.i]; if (!el) return; if (n[k] && n[k].open) el.dataset.plN = String(n[k].open); else delete el.dataset.plN; });
    const placed = list(counts.placed), detail = r => {
      const mine = placed.filter(x => U.sectionOf(lines, x.start) === r.k).map(x => ({ id: x.c.id, ...U.threadRow(x.c) }));
      const q = r.questions ? asks[0] : null;
      return (q ? P.ask({ html: esc(q.text), options: q.options.map((o, i) => ({ label: o.label, data: { pl: 'answer', id: q.id, k: i }, tip: o.recommended ? 'Recommended' : '' })),
        more: P.btn('Other…', { quiet: true, data: { pl: 'goto', k: r.k }, tip: 'Answer in your own words, in the Document' }) }) : '')
        + mine.map(m => `<button class="pl-mini" data-pl="thread" data-act="goto" data-id="${esc(m.id)}" title="Show this comment in the document">${P.glyph(m.st)}<span class="tp-tx">${esc(m.text)}</span>${P.tagChip(m.tag)}<span class="tp-ev">${esc(m.word)}</span></button>`).join('');
    };
    const outlineRow = r => {
      const more = !!(r.questions || r.comments), on = more && isOpen('outline', 'o' + r.k);
      const chip = more ? `<button class="pl-oc" data-pl="chip" data-k="${r.k}" aria-expanded="${!!on}"${r.questions ? ' data-st="you"' : ''} title="${esc(r.questions ? `${r.word}: answer here` : `${plural(r.comments, 'open comment')} in this section: list them here`)}">${r.questions ? esc(r.word) : P.cmt(r.comments)}</button>` : '';
      return P.row({ id: 'o' + r.k, st: r.st, text: r.text, open: on, detail: on ? detail(r) : '', data: { list: 'outline', k: r.k, depth: r.depth }, cls: `pl-o${more ? ' pl-om' : ''}` }).replace('</button>', '</button>' + chip);
    };
    const others = p ? U.otherRows(plansHere(), p.name) : [];
    const html = P.sectionHead('Outline', rows.length || '').replace('tp-h pa-h', 'tp-h pa-h pl-colh')
      + (rows.length ? U.outlineGroups(rows).map(g => (g.row ? outlineRow(g.row)
        : P.fold(g.group, `${g.n}${g.comments ? ` · ${plural(g.comments, 'open comment')}` : ''}`, { open: groupsOpen.has(g.group) || g.rows.some(r => isOpen('outline', 'o' + r.k)), id: 'og:' + g.group, body: g.rows.map(r => outlineRow({ ...r, text: r.tail })).join('') }).replace('pa-fold"', `pa-fold pl-og" data-depth="${g.depth}"`))).join('') : '<div class="tp-none pl-onone">No headings</div>')
      + (others.length ? P.sectionHead('Other plans', others.length) + others.map(o => P.row({ id: 'p:' + o.name, st: 'none', text: U.shortName(o.name, h.key), ev: `${P.cmt((counts.byName.get(o.name) || {}).open || 0)}${esc(o.word)}`,
        data: { list: 'plans', name: o.name }, tip: `${tilde(o.path)} · edited ${P.when(o.modified)} · ${U.sizeText(o.size)}` })).join('') : '');
    patch($('.pl-outline', pane), html);
    curK = -2;
    markRead();
  }

  // topOf is where a heading of the plan is, px from the top of the plan (doc's content), base where
  // that top is on screen (baseOf); Infinity for one folded away, in a closed <details>, which the
  // plan does not show.
  const baseOf = doc => doc.getBoundingClientRect().top - doc.scrollTop;
  const topOf = (el, base) => (el.closest('details:not([open])') ? Infinity : el.getBoundingClientRect().top - base);

  // markRead marks the outline's entry of the section the plan shows at its top, or of the heading
  // jumped to while the plan stays there, keeping it in the outline's view.
  function markRead() {
    frame = 0;
    const doc = $('.pl-doc', pane), nav = $('.pl-outline', pane);
    if (!doc || !doc.offsetParent) return;
    const base = baseOf(doc), at = U.currentOf(outline, heads.map(el => topOf(el, base)), doc.scrollTop, jumped);
    const was = $('.pl-o.cur', nav), now = at >= 0 ? $(`.pl-o[data-k="${at}"]`, nav) : null;
    if (was === now) return;
    if (was) was.classList.remove('cur');
    if (now) { now.classList.add('cur'); if (nav.offsetParent && at !== curK && !nav.contains(document.activeElement)) reveal(now, nav); }
    curK = at;
  }

  // jump scrolls the plan to a heading, JUMP_GAP under the tab's top, unfolding the folds it is in,
  // and marks its entry of the outline while the plan stays there, as one near the plan's end stops
  // short of the top, below another section's heading.
  function jump(el) {
    if (!el) return;
    for (let d = el.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
    const doc = $('.pl-doc', pane), k = U.entryOf(outline, heads.indexOf(el));
    doc.scrollTop += el.getBoundingClientRect().top - doc.getBoundingClientRect().top - JUMP_GAP;
    jumped = k >= 0 ? { k, text: outline[k].text, y: doc.scrollTop, top: topOf(heads[outline[k].i], baseOf(doc)) } : null;
    markRead();
  }

  // jumpTo follows a link to a heading of the plan (#anchor), as the preview does.
  function jumpTo(anchor) {
    const name = anchor.toLowerCase();
    jump([...$('.pl-body', pane).querySelectorAll('[data-anchor]')].find(x => x.dataset.anchor === anchor || x.dataset.anchor === name));
  }

  // ---- what it does

  // openInEditor opens a ticket's doc, of its space's docs folder or of docs_dir, in an editor tab, in
  // Editor and Preview, out from under a maximized panel; the workspace edits it as one of its own
  // files.
  function openInEditor(path) {
    if (!path) return;
    CB.pane.reveal(() => { mdSetMode(path, 'split', false); openFile(path).catch(() => {}); });
  }

  // choose shows another of the ticket's plans in the workspace shown.
  function choose(name) {
    const h = here();
    keepTop();
    picks.set(h.path, name);
    follow();
    look();
  }

  // pickMenu lists the ticket's plans, newest first, to show another.
  function pickMenu(anchor) {
    const h = here(), cur = shownPlan(h);
    showMenu(anchor, (plansHere() || []).map(p => ({
      html: `<span class="mcheck">${cur && p.name === cur.name ? '✓' : ''}</span><span>${esc(p.name)}</span><span class="msub">${p.brief ? 'brief · ' : p.research ? 'research · ' : ''}${esc(P.when(p.modified))}`
        // counted as its Comments tab counts them, the outdated included (Z6-30)
        + `${U.openThreads(threadRows(h, p.name)) ? ` · ${esc(plural(U.openThreads(threadRows(h, p.name)), 'comment'))}` : ''}</span>`,
      title: tilde(p.path),
      action: () => choose(p.name),
    })));
  }

  // goSection is a click or Enter on a heading of the outline (Rule 0.6: a click just goes there): the
  // Document, its tab in one column, scrolled to the heading, which flashes once to say where.
  const FLASH_MS = 900;
  function goSection(k) {
    const o = outline[+k];
    if (!o) return;
    if (cols() === 1) setTab('document');
    requestAnimationFrame(() => {
      const el = heads[o.i];
      jump(el);
      $('.pl-doc', pane).focus({ preventScroll: true });
      if (!el) return;
      el.classList.remove('pl-flash');
      void el.offsetWidth;
      el.classList.add('pl-flash');
      setTimeout(() => el.classList.remove('pl-flash'), FLASH_MS);
    });
  }
  // toggleRow opens a row in place, or closes the one open.
  function toggleRow(listName, id) { openRow = isOpen(listName, id) ? { list: '', id: '' } : { list: listName, id: String(id) }; redrawRows(); }

  const ACTS = {
    pick: b => pickMenu(b),
    open: () => { const p = shownPlan(here()); if (p) openInEditor(p.path); },
    retry: () => look(),
    show: () => showHeld(),
    thread: b => threadAct(b.dataset.id, b.dataset.act),
    goto: b => goSection(b.dataset.k),
    chip: b => toggleRow('outline', 'o' + b.dataset.k),
    plan: b => choose(b.dataset.name),
    answer: b => { stage.pickOption(b.dataset.id, +b.dataset.k); draw(); outlineCounts(dc.counts()); },
  };

  // The rows of the outline, the other plans and the comments are the shared row (CB.pane.rows): a
  // click or Enter goes there (the heading in the Document, the comment under its passage, the other
  // plan). Space opens a row in place instead, where it has more to show (a heading's comments or
  // question, a comment's actions), as a heading's chip does; an outdated comment has no passage left
  // to go to and opens in place. J / K move, Esc closes the open one, [ and ] step the tabs, E edits
  // the comment picked, and a right click is the row's actions. The Document's own keys stay
  // doccomments.js's.
  function redrawRows() { const h = here(); outlineCounts(dc.counts()); drawComments(h); }
  const threadAt = id => threadRows(here()).find(x => x.id === id);
  function rowGo(el) {
    const d = el.dataset;
    if (d.list === 'outline') goSection(d.k);
    else if (d.list === 'plans') choose(d.name);
    else if (threadAt(d.id)) threadAct(d.id, 'goto');
  }
  const opensInPlace = el => (el.dataset.list === 'outline' ? el.classList.contains('pl-om') : el.dataset.list === 'cm');
  function rowMenu(el) {
    const d = el.dataset, item = (label, action, kbd = '', off = '') => (off ? { label, desc: off, disabled: true, action() {} } : { label, kbd, action });
    if (d.list === 'outline' || !el.matches('.pa-row')) return [];
    if (d.list === 'plans') return [item('Open in editor', () => { const p = (plansHere() || []).find(x => x.name === d.name); if (p) openInEditor(p.path); }, 'O')];
    const r = threadAt(d.id);
    return r ? threadActs(r).map(([a, l, k, off]) => item(l, () => threadAct(r.id, a), k, off)) : [];
  }
  function wireRows() {
    const root = $('.pl', pane), inDoc = e => !!(e.target.closest && e.target.closest('.pl-doc, .pl-state'));
    // the outline and the comments are each one Tab stop (group); a folded run of headings is a
    // line of the outline the arrows reach, which Enter folds and unfolds as a summary does
    CB.pane.rows(root, {
      row: '.pa-row, .pl-col details.pa-fold > summary',
      group: '.pl-col',
      skip: inDoc,
      open: (el, e) => {
        if (!el.matches('.pa-row')) return;
        const id = el.dataset.id, listName = el.dataset.list, r = listName === 'cm' ? threadAt(id) : null;
        const inPlace = opensInPlace(el) && ((e && e.type === 'keydown' && e.key === ' ') || (r && r.st === 'old'));
        if (inPlace) toggleRow(listName, id); else rowGo(el);
      },
      close: () => {
        if (openRow.id) { openRow = { list: '', id: '' }; redrawRows(); return true; }
        return false;
      },
      menu: rowMenu,
      tab: stepTab,
    });
    root.addEventListener('keydown', e => {
      if (e.defaultPrevented || inDoc(e) || e.ctrlKey || e.metaKey || e.altKey || (e.target.closest && e.target.closest('input, textarea'))) return;
      const row = e.target.closest && e.target.closest('.pa-row[data-list="cm"]');
      // E does what Edit does: nothing on a resolved comment, whose Edit is off (w127d)
      if (row && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); e.stopPropagation(); const r = threadAt(row.dataset.id); if (!r || r.st !== 'ok') threadAct(row.dataset.id, 'edit'); }
    });
  }

  // showHeld is Show: the new version of the plan drawn now, the selection in it let go; a box with
  // typed text stays, under its passage found again or in the strip, with the keyboard and its caret
  // back, and is scrolled to.
  function showHeld() {
    const s = getSelection(), body = $('.pl-body', pane);
    if (s && body && (body.contains(s.anchorNode) || body.contains(s.focusNode))) s.removeAllRanges();
    const back = dc.keep();
    force = true;
    try { draw(); } finally { force = false; }
    requestAnimationFrame(back); // after renderPlan put the plan's scroll back
  }

  // C, J, K, N, E, Enter and Delete in the plan are its comments' (doccomments.js); the pane binds
  // no other key
  pane.addEventListener('keydown', e => {
    const field = !!(e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]'));
    if (!e.target.closest || !e.target.closest('.pl-doc')) {
      // O is Show in editor everywhere: the plan, in an editor tab
      if (!field && (e.key === 'o' || e.key === 'O') && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); ACTS.open(); }
      return;
    }
    if (!field && (e.key === '[' || e.key === ']') && !e.ctrlKey && !e.metaKey && !e.altKey && stepTab(e.key === '[' ? -1 : 1)) { e.preventDefault(); e.stopPropagation(); return; }
    if (dc.key(e)) { e.preventDefault(); e.stopPropagation(); }
  });

  // a right click on a comment of the Document is its row's actions, as in the Comments tab
  pane.addEventListener('contextmenu', e => {
    const th = e.target.closest && e.target.closest('.pl-th');
    const items = th && CB.menu ? docMenu(th) : [];
    if (items.length) { e.preventDefault(); CB.menu.open(e.clientX, e.clientY, items); }
  });

  pane.addEventListener('click', e => {
    const tab = e.target.closest('[data-pl-tab]');
    if (tab) { setTab(tab.dataset.plTab); return; }
    const th = e.target.closest('.pl-th [data-pa="row"]');
    if (th) { docToggle(th.closest('.pl-th')); return; }
    if (e.target.closest('.pa-down [data-pa="retry"], .pa-still [data-pa="retry"]')) { ACTS.retry(); return; }
    const b = e.target.closest('[data-pl]');
    if (b && !b.disabled && ACTS[b.dataset.pl]) { ACTS[b.dataset.pl](b); return; }
    const x = e.target.closest('[data-px]');
    if (x && !x.disabled) { stage.act(x); return; }
    const a = e.target.closest('a[data-doc], a[data-jump]');
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    if (a.dataset.doc) openInEditor(a.dataset.doc);
    else jumpTo(a.dataset.jump);
  });

  // dc is the plan's comments (CB.docComments.mount): on the plan rendered, its documents the ticket's
  // plans and brief, a box keeping its plan shown (pins) and, once it closes, that plan picked while
  // another one is the newest (a plan saved while the box was open), Show of a strip's row picking
  // that plan, and the head, the outline, the picker and the strip's button told the counts.
  const dc = CB.docComments.mount({
    view: 'plan',
    card: docCard,
    own: true,
    listsOutdated: true,
    body: () => $('.pl-body', pane),
    scroller: () => $('.pl-doc', pane),
    strip: () => $('.pl-doc > .dc-strip', pane),
    doc: () => {
      const h = here(), main = $('.pl-wrap', pane);
      return rendered && main && !main.classList.contains('hidden') && rendered.path === h.path && rendered.key === h.key
        ? { ws: h.path, key: h.key, name: rendered.name, markdown: rendered.markdown, truncated: false } : null;
    },
    docs: () => (plansHere() || []).map(p => ({ name: p.name, role: p.brief ? 'brief' : p.research ? 'research' : 'plan', run: 0, label: p.brief ? 'the brief' : p.research ? 'the research' : p.name })),
    pin: name => {
      const h = here(), was = pins.get(h.path);
      if (name) { pins.set(h.path, name); return; }
      if (!pins.delete(h.path)) return;
      const shown = U.pick(plansHere(), picks.get(h.path) || '');
      if (was && shown && shown.name !== was && (plansHere() || []).some(p => p.name === was)) picks.set(h.path, was);
      setTimeout(() => { follow(); if (open) look(); });
    },
    show: name => choose(name),
    onCounts: counts => {
      const h = here(), p = shownPlan(h), t = p ? texts.get(textKey(h.key, p.name)) : null, head = $('.pl-head', pane);
      if (p && head && !head.classList.contains('hidden')) patch(head, headHTML(p, t, true, !!heldSig));
      outlineCounts(counts);
      if (p && $('.pl-tabs', pane)) drawTabs(h);
      stripTitle();
      if (wanted || landed) queueMicrotask(land);
    },
    redraw: () => draw(),
  });

  // toggle shows or hides the Plan tab from the keyboard (Alt+3), as Alt+2 does the Ticket tab: one
  // shown takes the keyboard first.
  function toggle() {
    const showing = () => CB.rp.visible() && CB.rp.active() === 'plan';
    const focus = () => { const doc = $('.pl-wrap:not(.hidden) .pl-doc', pane); (doc || pane).focus({ preventScroll: true }); };
    if (showing() && !pane.contains(document.activeElement)) { focus(); return; }
    CB.rp.toggle('plan');
    if (showing()) focus();
  }

  CB.rpTabs.plan = {
    show() {
      open = true;
      draw();
      const h = here(), p = shownPlan(h);
      loadReview(h.key);
      if (holds(h, p)) { $('.pl-doc', pane).scrollTop = tops.get(topKey(h.path, h.key, p.name)) || 0; markRead(); } // as it was left, though hidden
      look();
      queueMicrotask(follow); // its button stays while it shows
    },
    hide() {
      keepTop();
      open = false;
      gen++;
      clearTimeout(timer);
    },
    offered: offeredNow,
  };

  // asksRead says the asks were read once (asks.js tells 'asks'): until then a plan not drawn has no
  // count of its open decisions. tellInventory reads the inventory again, so each item's planOpen
  // (the enricher below) follows the plan; the enricher is added once the inventory is there.
  let asksRead = false, enriched = false;
  const tellInventory = () => { enrich(); if (CB.inventory && CB.inventory.refresh) queueMicrotask(() => CB.inventory.refresh()); };
  function enrich() {
    if (enriched || !CB.inventory || !CB.inventory.addEnricher) return;
    enriched = true;
    CB.inventory.addEnricher('plan-open', it => { const n = stage.openOf(it); if (n !== undefined) it.planOpen = n; });
  }
  if (CB.on) CB.on('asks', () => { if (!asksRead) { asksRead = true; tellInventory(); } });
  addEventListener('DOMContentLoaded', enrich);

  // CB.plan.show shows the Plan tab on one of the ticket's plans (or its brief) by name: the docked
  // Ticket tab's link to the view that takes comments on it.
  const stage = planStage({ pane, here, shown: () => rendered, plansHere });
  pane.addEventListener('fx:view', e => stage.view(e.detail.view));

  CB.plan = {
    stage: () => stage.info(),
    // openDecisions is how many decisions the plan of the workspace at path holds open (a number), or
    // undefined while it is not read: where a Decide… lands (the Plan while any, else the agent's prompt)
    openDecisions: path => { const it = CB.inventory && CB.inventory.get ? CB.inventory.get(path) : null; return it ? stage.openOf(it) : undefined; },
    // the pane's pa-scale tier, read from its own size now: narrow | medium | short | wide
    tier: () => { const t = scaler ? scaler.tier() : '', r = $('.pl', pane); if (open && r && r.dataset.cols !== String(cols())) draw(); return t; },
    show(name) {
      const h = here();
      if (name) picks.set(h.path, name);
      if (CB.rp) CB.rp.show('plan');
      follow();
      look();
    },
    // openAt opens the plan named in an editor tab, in Editor and Preview, at lines start..end
    // (1-based), flashed: where a comment on it lives, beside the pane that asked (r21). False when the
    // workspace shown has no plan of that name.
    openAt(name, { start = 1, end = start } = {}) {
      const p = (plansHere() || []).find(x => x.name === name);
      if (!p) return false;
      mdSetMode(p.path, 'split', false);
      openFile(p.path, { line: Math.max(0, start - 1), center: true, target: { startLineNumber: start, startColumn: 1, endLineNumber: Math.max(start, end), endColumn: 10000 } }).catch(() => {});
      return true;
    },
    // open is Open in editor (O) of the plan shown: out from under a maximized pane
    open: () => ACTS.open(),
    // sections are the top headings of the plan the pane last drew ([{k, text}], at most n), for the
    // Ticket pane's Overview; go(k) shows the Plan at that heading
    sections: (n = 8) => outline.map((o, k) => ({ k, text: o.text, depth: o.depth })).filter(o => o.depth === 0).slice(0, n).map(({ k, text }) => ({ k, text })),
    go(k) { if (CB.panes) CB.panes.show('plan', 'ticket'); requestAnimationFrame(() => goSection(k)); },
  };

  // The pane's actions are in its slot head's ⋯, above the layout's items: Open in editor, Show
  // Resolved, Refresh. No pane refreshes on a key.
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('plan', (at, layout) => {
    const p = shownPlan(here()), row = (mark, label, hint = '') => `<span class="mcheck">${mark}</span><span>${label}</span>${hint ? `<span class="mhint">${hint}</span>` : ''}`;
    showMenu(at, [...(p ? [{ html: row('', 'Open in editor', 'O'), title: `Open ${tilde(p.path)} in an editor tab, in Editor and Preview, to edit it`, action: () => openInEditor(p.path) },
      { html: row(dc.resolved() ? '✓' : '', 'Show resolved in the document'), action: () => dc.setResolved(!dc.resolved()) }] : []),
      { html: row('', 'Refresh'), title: 'Read the plans again', action: () => look() }, 'sep', ...layout]);
    return true;
  });

  // track follows the workspace shown and its ticket, as the workspaces, the board and the ask spaces
  // tell: the tab shown looks at once at another workspace's or ticket's plans; hidden, it lists the
  // ticket's plans again once LIST_FRESH passed, so that its button shows once a plan is written.
  function track() {
    const h = here();
    follow();
    if (open) { if (h.path + '\n' + h.key !== looked) look(); return; }
    if (h.key) loadList(h.key).then(() => { if (here().key === h.key) follow(); });
  }
  // Another workspace shows: the panel moves to its place first (app.js, on the same event), then
  // the tab follows it
  CB.on('workspace', () => queueMicrotask(track));
  for (const name of ['dashboard', 'askspaces']) CB.on(name, track);
  // the review changed: the strip's button counts the plans' comments (the comments themselves are
  // doccomments.js's)
  CB.on('reviews', () => { stripTitle(); if (open && $('.pl-tabs', pane) && shownPlan(here())) drawTabs(here()); });
  addEventListener('focus', () => { if (open) { look(); loadReview(here().key); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && open) look(); });

  // Alt+3 shows and hides the tab beside the editor of a workspace whose ticket has a plan
  const toggleKey = e => e.code === 'Digit3' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') &&
    !!CB.rp && CB.rp.place() === 'editor' && U.offered(plansHere(), open);
  CB.chords.push({ match: toggleKey, run: toggle });
  CB.help.push([U.SHORTCUT, 'Show / hide the Plan tab, the plan of the workspace\'s ticket (focuses a shown one first)']);

  // planStage is the top of the Plan tab as a stage page (FB02 research, FB03 plan; FM05 is the tab
  // maximized): the meta line, the title (and a research doc's lede), the plan's first ```flow block
  // with its view chips, then the decisions of its `## Decisions` block as cards to navigate and the
  // one shown with its options, "recommended" and "your pick", and Reply in my words…. Picks are kept
  // per plan until the header's Send N answers (primary plan-answers) sends them through
  // CB.asks.answer. The Plan strip's badge counts the decisions with no pick.
  function planStage({ pane, here, shown, plansHere }) {
    const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];
    const views = new Map(), sels = new Map();
    let info = null;
    const box = () => $('.px-stage', pane);
    const picksKey = i => `plan.picks.${i.key}.${i.name}`;
    const picksOf = i => store.get(picksKey(i), {}) || {};
    const inlineHTML = t => esc(String(t || '')).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    const flowOf = md => { const m = /^ {0,3}(`{3,}|~{3,})flow[^\n]*\n([\s\S]*?)\n {0,3}\1[ \t]*$/m.exec(md); return m ? m[2] : ''; };
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

    function compute() {
      const r = shown(), h = here();
      if (!r || r.path !== h.path || r.key !== h.key) return null;
      const doc = (plansHere() || []).find(p => p.name === r.name) || { name: r.name, modified: '', path: '' };
      const research = U.isResearch(r.name, r.key), decisions = research ? [] : U.decisionsOf(r.markdown), flow = flowOf(r.markdown);
      if (!research && !decisions.length && !flow) return null;
      return { key: r.key, name: r.name, path: doc.path, doc, research, decisions, flow, markdown: r.markdown, ...U.titleOf(r.markdown) };
    }

    const pending = i => (i ? i.decisions.filter(d => !d.answer) : []);
    const unpicked = i => pending(i).filter(d => !U.pickOf(d, picksOf(i)));
    const selOf = i => { const s = sels.get(i.name); return i.decisions.find(d => d.id === s) || unpicked(i)[0] || pending(i)[0] || i.decisions[0]; };

    function cardHTML(i, d, picks, cur) {
      const p = U.pickOf(d, picks), settled = !!p && !p.mine, rec = d.options.find(o => o.recommended);
      const sub = settled ? inlineHTML(p.text) : `<span class="px-open">open · ${p ? `your pick: ${esc(p.text)}` : rec ? `recommended: ${esc(rec.label)}` : 'pick one'}</span>`;
      return `<button class="px-card" role="tab" data-px="dec" data-id="${d.id}" aria-selected="${d === cur}" title="${esc(`Decision ${d.n}: ${d.text}`)}">` +
        `<span class="px-ct">${settled ? '<span class="px-ok">✓</span>' : '<span class="st" data-st="you"></span>'}<span class="px-cn">${d.n} · ${esc(d.text)}</span></span><span class="px-cs">${sub}</span></button>`;
    }

    function detailHTML(i, d, picks) {
      const p = U.pickOf(d, picks), words = p && p.option < 0 && p.text;
      return `<div class="px-dhead">Decision ${d.n} of ${i.decisions.length} · ${esc(d.text)}<span class="px-dhint"> · click any decision above to read or change it</span></div>` +
        `<div class="px-opts">${d.options.map((o, k) => `<div class="px-opt" data-picked="${!!p && p.option === k}">` +
          `<button class="px-pick" data-px="opt" data-id="${d.id}" data-k="${k}" title="${esc(`Pick ${o.label} for decision ${d.n}`)}"><span class="px-num">${CIRCLED[k] || k + 1}</span>` +
          `<span class="px-ol">${esc(o.label)}</span>${o.recommended ? '<span class="px-tag">recommended</span>' : ''}${p && p.option === k ? '<span class="px-tag px-mine">your pick</span>' : ''}</button>` +
          `<div class="px-od">${inlineHTML(o.detail)}</div></div>`).join('')}</div>` +
        `<div class="px-replyrow"><button class="tbtn px-reply" data-px="reply" data-id="${d.id}" title="Answer decision ${d.n} in your own words instead of an option">Reply in my words…</button>` +
        `${words ? `<span class="px-words" title="${esc(p.text)}">Your words: ${esc(p.text)}</span>` : ''}</div><div class="px-composer"></div>`;
    }

    const decisionsOpen = new Set(); // the plans whose answered decisions are left unfolded
    function paint() {
      const s = box();
      if (!s || !info || $('.px-composer > *', s)) return;
      const i = info, picks = picksOf(i), view = views.get(i.name) || '';
      const ws = i.key && CB.inventory ? CB.inventory.all().find(x => x.key === i.key && x.kind === 'ticket') : null;
      let html = `<div class="px-meta">${esc(U.metaOf(i.doc, i.markdown, { picks, key: i.key, working: !ws || ws.state !== 'fail' }))}</div>`;
      if (i.title) html += `<h2 class="px-title">${esc(i.title)}</h2>`;
      if (i.research && i.lede) html += `<p class="px-lede">${inlineHTML(i.lede)}</p>`;
      if (i.flow) html += explainerutil.flowHTML(i.flow, { view, legend: false });
      if (i.decisions.length) {
        const cur = selOf(i);
        // all answered, the block is one line that unfolds (A2-L13): the document is what is read then
        const a = U.answeredOf(i.decisions, picks), done = a.total > 0 && a.answered === a.total;
        const block = `<div class="px-nav" role="tablist" aria-label="Decisions">${i.decisions.map(d => cardHTML(i, d, picks, cur)).join('')}</div>${detailHTML(i, cur, picks)}`;
        html += done ? `<details class="px-dfold" data-px-fold="${esc(i.name)}"${decisionsOpen.has(i.name) ? ' open' : ''}><summary>${P.ic('chevr', 12, 'tp-ic')}<b>Decisions</b><span class="m">${esc(U.answeredLine(a.answered, a.total))}</span></summary>${block}</details>` : block;
      }
      if (s._html !== html) { s._html = html; s.innerHTML = html; }
      if (!s._folds) { s._folds = true; s.addEventListener('toggle', e => { const n = e.target.dataset && e.target.dataset.pxFold; if (n) { if (e.target.open) decisionsOpen.add(n); else decisionsOpen.delete(n); s._html = ''; } }, true); }
    }

    // shownOpen is the open decisions of the plan drawn last, by its ticket: a change tells the
    // inventory, whose items carry it as planOpen.
    let shownOpen = '';
    function changed() {
      if (CB.panes && CB.panes.refresh) CB.panes.refresh();
      if (CB.emit) CB.emit('primary', { id: 'plan-answers' });
      const now = info ? `${info.key}:${pending(info).length}` : '';
      if (now !== shownOpen) { shownOpen = now; tellInventory(); }
    }

    function draw() {
      const s = box(), body = $('.pl-body', pane);
      if (!s || !body) return;
      info = compute();
      s.classList.toggle('hidden', !info);
      for (const x of body.querySelectorAll('.px-dup')) x.classList.remove('px-dup');
      if (!info) { s._html = ''; s.innerHTML = ''; changed(); return; }
      const h1 = body.querySelector('h1');
      if (h1 && info.title) h1.classList.add('px-dup');
      const fb = body.querySelector('.flow-block');
      if (fb && info.flow) fb.classList.add('px-dup');
      if (info.research) for (const para of body.querySelectorAll('p')) if (para.textContent.trim() === info.lede || /^Agents:/.test(para.textContent.trim())) para.classList.add('px-dup');
      s.toggleAttribute('data-research', info.research);
      paint();
      changed();
    }

    function pick(id, choice) {
      const picks = { ...picksOf(info), [id]: choice };
      store.set(picksKey(info), picks);
      paint();
      changed();
    }

    function reply(d) {
      const host = $('.px-composer', box());
      if (!host || !CB.reviews || !CB.reviews.composer) return;
      const p = U.pickOf(d, picksOf(info));
      host.replaceChildren(CB.reviews.composer({
        title: `Decision ${d.n}: ${d.text}`, placeholder: 'Your answer, in your words', text: p && p.option < 0 ? p.text : '', draft: false,
        onSave: async body => { host.replaceChildren(); pick(d.id, { option: -1, text: body }); },
        onCancel: () => { host.replaceChildren(); paint(); },
      }));
      const ta = host.querySelector('textarea');
      if (ta) ta.focus({ preventScroll: true });
    }

    function askAbout(h) {
      const text = sectionText(h), r = shown();
      if (CB.askSpace && CB.askSpace.ask) CB.askSpace.ask({ question: `About "${h.textContent.trim()}" in ${r ? r.name : 'the research'}:\n> ${text.replace(/\n/g, '\n> ')}\n\n` });
    }

    function sectionText(h) {
      const out = [];
      for (let el = h.nextElementSibling; el && !/^H[12]$/.test(el.tagName) && out.join(' ').length < 400; el = el.nextElementSibling) out.push(el.textContent.trim());
      return out.join('\n').slice(0, 400);
    }

    function act(x) {
      if (!info && x.dataset.px !== 'ask') return;
      const d = info && info.decisions.find(y => y.id === x.dataset.id);
      if (x.dataset.px === 'dec' && d) { sels.set(info.name, d.id); paint(); }
      else if (x.dataset.px === 'opt' && d) { sels.set(info.name, d.id); pick(d.id, { option: +x.dataset.k }); }
      else if (x.dataset.px === 'reply' && d) reply(d);
      else if (x.dataset.px === 'ask' && askBtn._head) askAbout(askBtn._head);
    }

    const askBtn = document.createElement('button');
    askBtn.className = 'tbtn px-ask hidden';
    askBtn.dataset.px = 'ask';
    askBtn.textContent = 'Ask about this part';
    askBtn.title = 'Ask a question about this section, quoted (Ask a question)';
    pane.addEventListener('mouseover', e => {
      const doc = $('.pl-doc', pane), h = e.target.closest && e.target.closest('.pl-body h2, .pl-body h3');
      if (!info || !info.research || !h || !doc) return;
      if (askBtn.parentElement !== doc) doc.appendChild(askBtn);
      askBtn._head = h;
      askBtn.style.top = `${h.getBoundingClientRect().top - doc.getBoundingClientRect().top + doc.scrollTop}px`;
      askBtn.classList.remove('hidden');
    });

    function pendingFor(item) {
      if (!item || !item.key) return null;
      if (info && info.key === item.key) return { key: info.key, ref: info.path, decisions: pending(info), picks: picksOf(info) };
      const asks = (CB.asks && CB.asks.list ? CB.asks.list() : []).filter(a => a && a.kind === 'decision' && a.key === item.key && a.state !== 'answered' && a.state !== 'obsolete');
      if (!asks.length) return null;
      const name = String(asks[0].ref || '').replace(/#.*$/, '').split('/').pop();
      const decisions = asks.map(a => ({ n: +(String(a.id).match(/D(\d+)$/) || [0, 0])[1], id: `D${(String(a.id).match(/D(\d+)$/) || [0, 0])[1]}`, text: a.title, options: (a.options || []).map(o => ({ ...o })), answer: '' }));
      return { key: item.key, ref: asks[0].ref || '', decisions, picks: store.get(`plan.picks.${item.key}.${name}`, {}) || {} };
    }

    function choiceOf(d, picks) {
      const p = U.pickOf(d, picks), k = p ? p.option : d.options.findIndex(o => o.recommended);
      return { option: k, label: k >= 0 && d.options[k] ? d.options[k].label : '', text: p && p.option < 0 ? p.text : '' };
    }

    // failedToast says the answers did not get through, with the way to answer by hand: the agent's
    // terminal, where the picker or the prompt is (CB.notify.fail)
    function failedToast(item, text) {
      const open = () => { if (CB.crew && CB.crew.openTerminal) CB.crew.openTerminal(item.path); };
      CB.notify.fail({ key: item.key || '', place: { view: 'plan' }, text, go: { label: 'Open agent terminal', run: open } });
    }

    async function send(item) {
      const s = pendingFor(item);
      if (!s || !s.decisions.length) return;
      const ids = s.decisions.map(d => U.askId(s.key, d.n));
      const choices = Object.fromEntries(s.decisions.map(d => [U.askId(s.key, d.n), choiceOf(d, s.picks)]));
      const r = (await CB.asks.answer({ ids, choices, key: s.key, ref: s.ref })) || { status: 'failed' };
      if (r.status === 'failed') failedToast(item, `${plural(ids.length, 'answer')} did not reach the agent`);
      else toast(r.status === 'queued' ? `${plural(ids.length, 'answer')} queued for the agent` : `${plural(ids.length, 'answer')} sent: the agent revises the plan`);
    }

    if (CB.shell) CB.shell.primary.register({
      id: 'plan-answers', order: 30,
      applies: item => { const s = pendingFor(item); return !!s && s.decisions.length > 0; },
      label: item => { const s = pendingFor(item), rec = s.decisions.filter(d => !U.pickOf(d, s.picks)).length; return `Send ${plural(s.decisions.length, 'answer')}${rec ? ` · ${rec} as recommended` : ''}`; },
      consequence: item => { const s = pendingFor(item), rec = s.decisions.filter(d => !U.pickOf(d, s.picks)).length; return `${rec ? `${plural(rec, 'decision')} you did not pick ${rec === 1 ? 'goes' : 'go'} as recommended; ` : ''}the agent revises the plan, then implements; nothing commits`; },
      disabled: () => (CB.asks && CB.asks.answer ? '' : 'Answers cannot be sent from here'),
      run: item => send(item),
    });

    // the collapsed line (pa-scale): "Plan · 4 comments", or the questions that wait on you
    if (CB.pane && CB.pane.summary) CB.pane.summary('plan', () => {
      const h = here(), p = shownPlan(h);
      return U.summaryLine({ plan: !!p, comments: p ? U.openThreads(threadRows(h)) : 0, questions: info ? unpicked(info).length : 0 });
    });

    if (CB.panes) CB.panes.register({
      ...CB.panes.get('plan'),
      count: () => {
        const item = !info && CB.inventory && CB.ws && CB.ws.active() ? CB.inventory.get(CB.ws.active().path) : null, s = item ? pendingFor(item) : null;
        const n = info ? unpicked(info).length : s ? s.decisions.filter(d => !U.pickOf(d, s.picks)).length : 0;
        return n ? { n, you: true, tip: `${plural(n, 'plan decision')} without a pick` } : null;
      },
    });

    // openOf is how many decisions the plan of item's ticket holds open, the set Send N answers sends
    // (pendingFor): 0 for a workspace with no ticket or none open; undefined while neither its plan
    // nor the asks are read.
    function openOf(item) {
      if (!item) return undefined;
      if (!item.key) return 0;
      if (info && info.key === item.key) return pending(info).length;
      if (!asksRead) return undefined;
      const s = pendingFor(item);
      return s ? s.decisions.length : 0;
    }

    return {
      draw,
      act,
      openOf,
      // the decisions that wait on you with no pick yet, and a pick of one's option: the outline's
      // question row
      asks: () => (info ? unpicked(info) : []),
      pickOption: (id, k) => { if (info && info.decisions.some(d => d.id === id)) { sels.set(info.name, id); pick(id, { option: k }); } },
      view: v => { if (info) { views.set(info.name, v); paint(); } },
      info: () => (info ? { key: info.key, name: info.name, version: info.research ? '' : U.versionOf(info.markdown), research: info.research, decisions: info.decisions.map(d => d.id), open: unpicked(info).map(d => d.id) } : null),
    };
  }
})();
