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
// each is a draft of the review of the ticket's space, shown under its passage, which the review
// bar under the head sends (Submit Review…). While a selection is in the plan or a box has the focus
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

  const svg = (d, w = 14) => `<svg viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    doc: svg('<path d="M3.5 1.5h6l3 3v10h-9z"/><path d="M9.5 1.5v3h3M5.5 7.5h5M5.5 10h5M5.5 12.5h3"/>'),
    outline: svg('<path d="M2.5 4h1M6 4h7.5M4.5 8h1M8 8h5.5M4.5 12h1M8 12h5.5"/>'),
    chev: svg('<path d="M4.5 6.5L8 10l3.5-3.5"/>', 12),
    open: svg('<path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4"/>', 13),
  };
  const SPIN = '<span class="spin"></span>';

  const pane = $('#rpPlan'), strip = $('#rstrip [data-rtool="plan"]');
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
  let outlineOn = store.get('plan.outline', true) !== false;
  let stripSig = '';         // what the strip was last told: its button and title

  const R = reviewutil;
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const textKey = (key, name) => key + '\n' + name;
  const topKey = (path, key, name) => [path, key, name].join('\n');
  const dirOf = path => path.slice(0, path.lastIndexOf('/'));
  const fullTime = at => { const t = Date.parse(at || ''); return Number.isNaN(t) ? '' : new Date(t).toLocaleString(); };

  // here is the workspace shown and its ticket: {path, key, known}, key '' for none and while the
  // board and the ask spaces are still to tell which (known false).
  function here() {
    const ws = CB.ws && CB.ws.active();
    if (!ws || !CB.rp) return { path: '', key: '', known: true };
    return { path: ws.stack ? ws.stack.parent : ws.path, key: CB.rp.ticket(), known: CB.rp.ticketKnown() };
  }
  const entry = key => { if (!tickets.has(key)) tickets.set(key, { plans: null, at: 0, err: '', ask: null }); return tickets.get(key); };
  const plansHere = () => { const h = here(); return h.key && tickets.has(h.key) ? tickets.get(h.key).plans : null; };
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
    const h = here(), plans = plansHere(), title = U.title(plans, picks.get(h.path) || pins.get(h.path) || '', planComments(h.key)), sig = [h.path, title, U.offered(plans, open)].join('\n');
    if (sig === stripSig) return;
    stripSig = sig;
    strip.title = title;
    if (CB.rp) CB.rp.refresh();
  }

  // skeleton builds the tab's parts once: its head, the outline and the plan beside or above each
  // other, and the place for a state (loading, empty, an error).
  function skeleton() {
    if ($('.pl-main', pane)) return;
    pane.innerHTML = '<div class="pl-head hidden"></div><div class="dc-rv hidden"></div><div class="pl-main"><nav class="pl-outline" aria-label="Outline of the plan"></nav>' +
      '<div class="pl-doc" tabindex="-1"><div class="dc-strip hidden"></div><div class="md-body pl-body"></div></div></div><div class="pl-state hidden"></div>';
    const doc = $('.pl-doc', pane), mark = () => { if (!frame) frame = requestAnimationFrame(markRead); };
    doc.addEventListener('scroll', mark, { passive: true });
    doc.addEventListener('toggle', mark, true); // a fold opened or closed moves the headings under it
  }

  // draw draws the tab for the workspace shown: the plan, or what stands in for it.
  function draw() {
    if (!open) return;
    skeleton();
    const h = here(), e = h.key ? tickets.get(h.key) : null, p = shownPlan(h), t = p ? texts.get(textKey(h.key, p.name)) : null;
    const head = $('.pl-head', pane), main = $('.pl-main', pane), state = $('.pl-state', pane);
    const keep = holds(h, p); // the plan shown stays while it is read again
    // a selection in the plan, or a box with the focus or typed text, holds back a new version of it
    const held = keep && !!t && !t.tooLarge && !!t.sig && rendered.sig !== t.sig && !force && dc.holds();
    heldSig = held ? t.sig : '';
    let say = '';
    if (!h.key) say = h.known ? '<div>This workspace has no ticket, so no plan.</div>' : `<div>${SPIN}Finding the workspace's ticket…</div>`;
    else if (!e || !e.plans) say = e && e.err ? retryHTML(`Cannot list ${h.key}'s plans: ${e.err}`) : `<div>${SPIN}Looking for ${esc(h.key)}'s plans…</div>`;
    else if (!p) say = emptyHTML(h.key);
    else if (t && t.err && !t.sig && !keep) say = retryHTML(`Cannot read ${p.name}: ${t.err}`);
    else if (t && t.tooLarge) say = largeHTML(p, t);
    else if (!t && !keep) say = `<div>${SPIN}Reading ${esc(p.name)}…</div>`;
    patch(head, p ? headHTML(p, t, !say, held) : '');
    head.classList.toggle('hidden', !p);
    const rv = $('.dc-rv', pane);
    rv.classList.toggle('hidden', !p || !CB.reviews || !CB.reviews.available());
    if (p && CB.docComments) CB.docComments.bar(rv, spaceOf(h.key), h.key);
    state.classList.toggle('hidden', !say);
    main.classList.toggle('hidden', !!say);
    main.classList.toggle('no-outline', !outlineOn);
    if (say) { patch(state, say); return; }
    if (held) { dc.held(true); return; }
    if (t && !t.tooLarge && t.sig) renderPlan(h, p, t);
  }

  // patch puts html into el unless it holds it already, giving the keyboard back to the control that
  // replaced the focused one.
  function patch(el, html) {
    if (el._html === html) return;
    const a = document.activeElement, act = a && el.contains(a) && a.dataset ? a.dataset.pl : '';
    el._html = html;
    el.innerHTML = html;
    if (act) { const b = $(`[data-pl="${act}"]`, el); if (b) b.focus({ preventScroll: true }); }
  }

  const retryHTML = why => `<div class="pl-err">${esc(why)}</div><button class="tbtn" data-pl="retry" title="Ask Workbench again">Try Again</button>`;

  // emptyHTML says the ticket has no plan yet, and where one comes from: its space's docs folder.
  const emptyHTML = key => `<div>No plan for ${esc(key)} in ${esc(wbprofile.get().spaceDocsFolder)} yet. Its ticket session writes one, <code>${esc(key)}-&lt;name&gt;-plan.md</code>, as it plans the work; it shows here once it is there.</div>`;

  // largeHTML says a plan is more than the tab reads, with Open in editor.
  const largeHTML = (p, t) => `<div>${esc(p.name)} is ${esc(U.sizeText(t.size || p.size))}, more than the ${esc(U.sizeText(U.READ_MAX))} this tab reads: open it in the editor.</div>` +
    `<button class="tbtn primary" data-pl="open" title="${esc(`Open ${tilde(p.path)} in an editor tab`)}">Open in editor</button>`;

  // headHTML is the head of the plan shown: its name, which picks another of several, a brief's chip,
  // when it changed and its size, or that it changed on disk with Show while its re-render is held
  // (held), the chip of its comments, the outline's toggle while the plan shows (shows), and Open in
  // editor.
  function headHTML(p, t, shows, held = false) {
    const plans = plansHere() || [], name = `<span class="pl-name">${esc(p.name)}</span>`;
    const pick = plans.length > 1 ? `<button class="pl-pick" data-pl="pick" data-menu aria-haspopup="menu" title="${esc(`${plans.length} plans: pick the one to show`)}">${name}${ICON.chev}</button>`
      : `<span class="pl-one" title="${esc(tilde(p.path))}">${name}</span>`;
    const failed = t && t.err ? `<span class="pl-err" title="${esc(t.err)}">cannot read it again</span>` : '';
    const meta = held ? '<span class="pl-meta held">changed on disk</span><button class="tbtn pl-show" data-pl="show" title="The plan changed on disk since it was drawn: show the new version">Show</button>'
      : `<span class="pl-meta" title="${esc(`Modified ${fullTime(p.modified)}`)}">${esc(dashutil.ago(p.modified))} · ${esc(U.sizeText(p.size))}</span>`;
    return `${ICON.doc}${pick}${p.brief ? '<span class="pl-chip">Brief</span>' : ''}${meta}${failed}${shows ? dc.chip() : ''}<span class="spacer"></span>` +
      (shows ? `<button class="icon-btn" data-pl="outline" aria-pressed="${outlineOn}" title="${outlineOn ? 'Hide' : 'Show'} the outline">${ICON.outline}</button>` : '') +
      `<button class="tbtn pl-open" data-pl="open" title="${esc(`Open ${tilde(p.path)} in an editor tab, in Editor and Preview, to edit it`)}">${ICON.open}<span class="pl-open-label">Open in editor</span></button>`;
  }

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
    doc.scrollTop = top;
    refocus(spot);
    // the diagrams drawn from their cache come in before the next paint, and may have moved it
    requestAnimationFrame(() => { if (rendered && rendered.sig === t.sig) { doc.scrollTop = top; markRead(); } });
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
        a.href = '#' + new URLSearchParams({ p: (ws && ws.pid) || '', f: l.to }); // a deep link, for a middle click and Copy Link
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
    patch($('.pl-outline', pane), outline.length ? `<div class="pl-ohead">Outline<span class="pl-n">${outline.length}</span></div><ol class="pl-olist">` +
      outline.map((o, k) => `<li><button class="pl-oh" data-k="${k}" data-depth="${o.depth}" title="${esc(o.text)}"><span class="pl-ot">${esc(o.text)}</span></button></li>`).join('') + '</ol>'
      : '<div class="pl-ohead">Outline</div><div class="pl-onone">No headings</div>');
    outlineCounts(dc.counts());
  }

  // outlineCounts gives each entry of the outline the open comments of its section, in the warning
  // colour while one is a draft (doccommentsutil.outlineCounts), in place.
  function outlineCounts(counts) {
    const entries = outline.map(o => ({ line: +(heads[o.i] && heads[o.i].dataset.line) || 0 })), n = doccommentsutil.outlineCounts(entries, counts.placed);
    for (const b of pane.querySelectorAll('.pl-oh[data-k]')) {
      const c = n[+b.dataset.k] || { open: 0, drafts: 0 }, html = c.open ? `<span class="pl-oc${c.drafts ? ' draft' : ''}" title="${esc(plural(c.open, 'comment'))}">${c.open}</span>` : '';
      const was = b.querySelector('.pl-oc');
      if ((was ? was.outerHTML : '') === html) continue;
      if (was) was.remove();
      if (html) b.insertAdjacentHTML('beforeend', html);
    }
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
    const was = $('.pl-oh.cur', nav), now = at >= 0 ? $(`.pl-oh[data-k="${at}"]`, nav) : null;
    if (was === now) return;
    if (was) was.classList.remove('cur');
    if (now) { now.classList.add('cur'); if (nav.offsetParent) reveal(now, nav); }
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
    if (typeof revealEditor === 'function') revealEditor();
    mdSetMode(path, 'split', false);
    openFile(path).catch(() => {});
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
      html: `<span class="mcheck">${cur && p.name === cur.name ? '✓' : ''}</span><span>${esc(p.name)}</span><span class="msub">${p.brief ? 'brief · ' : ''}${esc(dashutil.ago(p.modified))}`
        + `${(dc.counts().byName.get(p.name) || {}).open ? ` · ${esc(plural(dc.counts().byName.get(p.name).open, 'comment'))}` : ''}</span>`,
      title: tilde(p.path),
      action: () => choose(p.name),
    })));
  }

  // toggleOutline shows or hides the outline, in every workspace and for the next page.
  function toggleOutline() {
    outlineOn = !outlineOn;
    store.set('plan.outline', outlineOn);
    draw();
    if (outlineOn) markRead();
  }

  const ACTS = {
    pick: b => pickMenu(b),
    outline: () => toggleOutline(),
    open: () => { const p = shownPlan(here()); if (p) openInEditor(p.path); },
    retry: () => look(),
    show: () => showHeld(),
  };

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
  pane.addEventListener('keydown', e => { if (dc.key(e)) { e.preventDefault(); e.stopPropagation(); } });

  pane.addEventListener('click', e => {
    const b = e.target.closest('[data-pl]');
    if (b && !b.disabled) { ACTS[b.dataset.pl](b); return; }
    const o = e.target.closest('.pl-oh');
    if (o) { jump(heads[outline[+o.dataset.k].i]); return; }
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
    body: () => $('.pl-body', pane),
    scroller: () => $('.pl-doc', pane),
    strip: () => $('.pl-doc > .dc-strip', pane),
    doc: () => {
      const h = here(), main = $('.pl-main', pane);
      return rendered && main && !main.classList.contains('hidden') && rendered.path === h.path && rendered.key === h.key
        ? { ws: h.path, key: h.key, name: rendered.name, markdown: rendered.markdown, truncated: false } : null;
    },
    docs: () => (plansHere() || []).map(p => ({ name: p.name, role: p.brief ? 'brief' : 'plan', run: 0, label: p.brief ? 'the brief' : p.name })),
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
      const rv = $('.dc-rv', pane);
      if (p && rv && CB.docComments) CB.docComments.bar(rv, spaceOf(h.key), h.key);
      stripTitle();
    },
    redraw: () => draw(),
  });

  // toggle shows or hides the Plan tab from the keyboard (Alt+3), as Alt+2 does the Ticket tab: one
  // shown takes the keyboard first.
  function toggle() {
    const showing = () => CB.rp.visible() && CB.rp.active() === 'plan';
    const focus = () => { const doc = $('.pl-main:not(.hidden) .pl-doc', pane); (doc || pane).focus({ preventScroll: true }); };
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
    offered: () => U.offered(plansHere(), open),
  };

  // CB.plan.show shows the Plan tab on one of the ticket's plans (or its brief) by name: the docked
  // Ticket tab's link to the view that takes comments on it.
  CB.plan = {
    show(name) {
      const h = here();
      if (name) picks.set(h.path, name);
      if (CB.rp) CB.rp.show('plan');
      follow();
      look();
    },
  };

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
  CB.on('reviews', () => stripTitle());
  addEventListener('focus', () => { if (open) { look(); loadReview(here().key); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && open) look(); });

  // Alt+3 shows and hides the tab beside the editor of a workspace whose ticket has a plan
  const toggleKey = e => e.code === 'Digit3' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') &&
    !!CB.rp && CB.rp.place() === 'editor' && U.offered(plansHere(), open);
  CB.chords.push({ match: toggleKey, run: toggle });
  CB.help.push([U.SHORTCUT, 'Show / hide the Plan tab, the plan of the workspace\'s ticket (focuses a shown one first)']);
})();
