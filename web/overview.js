'use strict';
// overview.js: the Grid (#overview), which shows every workspace as a card over the whole window, as
// macOS's Mission Control shows its windows, while Settings has the workspaces navigated by the Grid
// (CB.ws.nav() 'grid'): the strip's Workspaces button, Ctrl+Alt+W and the palette show it; its ✕,
// Esc, a click beside it and a pick hide it.
// A card per workspace the inventory lists (CB.inventory: every one the rail shows, open in this
// browser or not, the hidden and archived left out) tells what it was asked (its ticket's
// title, its task's, else its Claude session's), where it is at (its sessions, its lane, a Next that
// adds to them), its
// group, PRs, changed files and last activity; those waiting on you come first, and a filter and the
// status chips narrow them. The tabs Work, Reviews and All (CB.ws.scope, which the Tree shares) show
// the work, the review spaces or both. Its Group by button (CB.ws.groupBy, which the Tabs and the
// Tree follow too) sections the work by the user's groups, while there are any, or by Jira epic, then
// No epic and Other, a sub-task's card after its story's and naming it; the review spaces go by their
// PRs' author (overviewutil.authorSections), after the work under All. A click opens the workspace; its ✕ (or a middle-click) closes it, its
// sessions running on, as the rail's Close does: hidden from the rail until shown again.
// overviewutil computes the cards; CB.overview.cards() gives the open tabs' to the Workspaces
// button's badge and the strip (workspaces.js) too.
(() => {
  const CB = window.CB;
  const U = overviewutil;
  const el = $('#overview');
  const TICK = 30000; // the "4m ago"s go stale this fast

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tilde = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // ---- motion (CB.motion): the Map's, the Cards' and the Tree's live changes, shared as CB.mapMotion

  const M = () => CB.motion;
  const keyed = (box, keyOf) => [...box.children].filter(c => !c.classList.contains('mo-ghost') && keyOf(c));
  // same tells a node drawn before from its new markup, the helper's own marks aside (data-mo, and
  // the tabular figures count gives a number)
  const bare = html => html.replace(/ data-mo=""/g, '').replace(/ class="mo-n"/g, '').replace(/ mo-n(?=[ "])/g, '');
  const same = (o, n) => bare(o.outerHTML) === bare(n.outerHTML);
  // recount cross-fades a number drawn anew from was, the one it replaced: the old one, then the new
  function recount(el, was) {
    if (!el || was == null || el.textContent === was) return;
    const now = el.textContent;
    M().count(el, was);
    M().count(el, now);
  }

  // swapRow draws a row of chips or tabs anew (html): a chip's number cross-fades, a chip whose width
  // changed eases to it, one that came grows in by its width and one that went closes by its width,
  // so its neighbours slide. settle runs once the new row is in and before anything moves (the head
  // measures the chips at their own widths there). A row's first paint (quiet: the view's), or
  // reduced motion: the change. A chip pressed or let go in the drawing eases its colours to it
  // (restyle, W65).
  function swapRow(box, html, keyOf, numSel, settle, quiet = false) {
    const seen = !quiet && !!M() && box.isConnected && box.hasAttribute('data-mo-row') && !M().reduced();
    box.setAttribute('data-mo-row', '');
    if (!seen) { box.innerHTML = html; if (settle) settle(); return; }
    const kids = keyed(box, keyOf), num = c => (c.querySelector(numSel) || {}).textContent;
    const was = new Map(kids.map((c, i) => { const r = c.getBoundingClientRect(); return [keyOf(c), { node: c, n: num(c), box: { w: r.width, h: r.height }, look: [c.className, c.getAttribute('aria-pressed')], next: kids[i + 1] ? keyOf(kids[i + 1]) : '' }]; }));
    box.innerHTML = html;
    const now = new Map(keyed(box, keyOf).map(c => [keyOf(c), c]));
    restyle(box, [...now], was);
    if (settle) settle();
    for (const [k, c] of now) {
      const o = was.get(k);
      if (!o || (!o.box.w && c.getClientRects().length)) { M().enter(c, { axis: 'x' }); continue; }
      recount(c.querySelector(numSel), o.n);
      M().resize(c, null, { from: o.box });
    }
    for (const [k, o] of was) {
      if (now.has(k)) continue;
      box.insertBefore(o.node, (now.get(o.next) || null));
      M().leave(o.node, null, { axis: 'x' });
    }
  }

  // restyle starts the colour transition (look.css, --motion-fade) of each chip of a row drawn anew
  // that was pressed or let go, from the look it had in the last drawing (was): a transition, unlike
  // an animation, wins over the pressed look's !important. It runs before anything reads the row's
  // layout, so the look they had is the chips' first.
  function restyle(box, chips, was) {
    const look = c => [c.className, c.getAttribute('aria-pressed')];
    const put = (c, [k, p]) => { c.className = k; if (p == null) c.removeAttribute('aria-pressed'); else c.setAttribute('aria-pressed', p); };
    const turned = chips.map(([k, c]) => [c, was.get(k), look(c)]).filter(([, o, l]) => o && (o.look[0] !== l[0] || o.look[1] !== l[1]));
    if (!turned.length) return;
    for (const [c, o] of turned) put(c, o.look);
    void box.offsetWidth;
    for (const [c, , l] of turned) put(c, l);
  }

  // morph draws a box's children anew from html, keyed (keyOf): one whose markup is the same stays,
  // adopt(old, new) may update a kept one in place (true: keep it), and CB.motion.list moves the kept
  // ones to their new places, brings the new in and lets the gone leave (none past 60, or on the box's
  // first paint). opts.box eases a box's size with it (a section's rows folding).
  function morph(box, html, keyOf, adopt, opts = {}) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    // a draw of what is drawn already changes nothing, and leaves what moves moving
    const fresh = [...tpl.content.children], olds = keyed(box, keyOf);
    if (fresh.length === olds.length && fresh.every((n, i) => same(olds[i], n)) && box.children.length === olds.length + box.querySelectorAll(':scope > .mo-ghost').length) return;
    const swap = () => {
      const olds = new Map(keyed(box, keyOf).map(c => [keyOf(c), c]));
      box.replaceChildren(...[...tpl.content.children].map(n => {
        const o = olds.get(keyOf(n));
        return o && (same(o, n) || (adopt && adopt(o, n))) ? o : n;
      }));
    };
    if (M()) M().list(box, swap, keyOf, opts); else swap();
  }

  // attrsFrom gives old the attributes of new (the helper's mark kept)
  function attrsFrom(o, n) {
    for (const a of [...o.attributes]) if (a.name !== 'data-mo' && !n.hasAttribute(a.name)) o.removeAttribute(a.name);
    for (const a of [...n.attributes]) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
  }

  // seen marks a box as painted (the helper's data-mo), for one drawn without it on a first paint
  const seen = box => { if (box) box.setAttribute('data-mo', ''); };

  // wordsOf are the words of a head's parts (sel) before it is drawn anew; retell, once the new head
  // is in, cross-fades each part whose words changed from them: a plain number in tabular figures
  // (CB.motion.count), other words easing the part's width (CB.motion.text, "3 workspaces", "Parked
  // 2"). A part the head did not have comes in by its width; one it lost just goes.
  const wordsOf = (head, sel) => (head ? [...head.querySelectorAll(sel)].map(e => e.textContent) : []);
  function retell(was, head, sel) {
    if (!M() || !head) return;
    const now = [...head.querySelectorAll(sel)];
    if (!was.length) { for (const el of now) M().enter(el, { axis: 'x' }); return; }
    if (now.length !== was.length) return;
    now.forEach((el, i) => {
      const w = was[i], t = el.textContent;
      if (w === t) return;
      if (/^\d+$/.test(w) && /^\d+$/.test(t)) { recount(el, w); return; }
      M().text(el, w);
      M().text(el, t);
    });
  }

  CB.mapMotion = { swapRow, morph, attrsFrom, recount, seen, wordsOf, retell };

  const ICON_GRID = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>';
  const ICON_X = '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 16 16" width="10" height="10"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  const ICON_PR = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5"/></svg>';
  const ICON_FILE = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 2v3.3h3.3"/></svg>';

  let open = false;    // the Grid shows
  let holding = false; // a close from the Grid is on its way: the tab it shows instead leaves the Grid
  let text = '';       // the filter's words
  let filter = 'all';  // the who-acts chip (overviewutil.MAP_CHIPS), one for the Cards and the map; 'all' none
  let lastBody = '', lastChips = '', lastScopes = '', lastHead = '', tickTimer = 0, was = null, fresh = false;
  const inerted = new Map(); // what showing the Grid made inert, and whether it was before

  el.tabIndex = -1;
  el.setAttribute('data-own-keys', ''); // app shortcuts would act on the editor below
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Workspaces');
  el.innerHTML = `<div class="ov-sheet">
      <div class="ov-head">
        <div class="ov-title">${ICON_GRID}<span>Workspaces</span></div>
        <div class="ov-scopes ws-scopes" role="tablist" aria-label="Which workspaces"></div>
        <input class="ov-filter" type="search" spellcheck="false" autocomplete="off" placeholder="Filter  /" aria-label="Filter workspaces by name, ticket or ask">
        <div class="ov-chips"></div>
        <button class="ov-by" data-menu></button>
        <span class="ov-spacer"></span>
        <div class="ov-views" role="tablist" aria-label="Show as"><button class="ov-view" data-view="map" role="tab">Map</button><button class="ov-view" data-view="cards" role="tab">Cards</button></div>
        <button class="ov-close" title="Close (Esc)" aria-label="Close">${ICON_X}</button>
      </div>
      <div class="ov-body"></div>
      <div class="ov-map hidden"></div>
    </div>`;
  const mapEl = $('.ov-map', el);
  const head = $('.ov-head', el);

  // placeChips puts the chip row beside the rest of the head while all of it fits there, else on a
  // line of its own under the title and the tabs: all the chips or none move. It measures what each
  // part needs whatever the row's place (the filter at its least, the chips at their own widths), so
  // the answer for a width is one, and a resize never sets it flipping.
  function placeChips() {
    if (!open || !head.clientWidth) return;
    const cs = getComputedStyle(head), gap = parseFloat(cs.columnGap) || 0;
    const parts = [...head.children].filter(c => c.getClientRects().length && !c.classList.contains('ov-spacer'));
    const chipRow = $('.ov-chips', head), chipGap = parseFloat(getComputedStyle(chipRow).columnGap) || 0, chipEls = [...chipRow.children].filter(c => !c.classList.contains('mo-ghost'));
    chipRow.classList.remove('fit');
    // a sheet still easing in is drawn scaled: its rects are taken back to layout pixels
    const k = head.getBoundingClientRect().width / head.offsetWidth || 1, w0 = x => x.getBoundingClientRect().width / k;
    const width = (c, chips) => (c === chipRow ? chips.reduce((w, x) => w + w0(x), 0) + chipGap * Math.max(0, chips.length - 1)
      : c === input ? parseFloat(getComputedStyle(c).minWidth) || w0(c) : w0(c));
    const need = chips => parts.reduce((w, c) => w + width(c, chips), 0) + gap * (parts.length - 1);
    // the chips at none, off, give way first (fit, w127d2): the row moves under only when the others do not fit
    const room = head.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), whole = need(chipEls) <= room, lit = need(chipEls.filter(c => !c.disabled || c.matches('.is-busy, [aria-busy="true"]'))) <= room;
    chipRow.classList.toggle('fit', !whole && lit);
    head.classList.toggle('chips-below', !whole && !lit);
  }
  let headWidth = 0;
  new ResizeObserver(() => { if (head.clientWidth !== headWidth) { headWidth = head.clientWidth; placeChips(); } }).observe(head);
  const VIEW_KEY = 'ws.gridView';
  const gridView = () => (store.get(VIEW_KEY, 'map') === 'cards' || !CB.mapView ? 'cards' : 'map');
  const sheet = $('.ov-sheet', el), body = $('.ov-body', el), input = $('.ov-filter', el), chips = $('.ov-chips', el), byBtn = $('.ov-by', el), scopesEl = $('.ov-scopes', el);
  const BY = { groups: { label: 'Groups', name: 'My groups', sub: 'Drag workspaces into them' }, epic: { label: 'Epics', name: 'Epic', sub: 'From Jira, sub-tasks under their story' } };
  const by = () => (CB.ws && CB.ws.groupBy() === 'epic' ? 'epic' : 'groups');
  const scope = () => (CB.ws ? CB.ws.scope() : U.SCOPE_DEFAULT);

  // ---- data

  // ctx is what overviewutil.cards reads: the projects, the strip's tabs and what workspaces.js knows
  // of each workspace.
  function ctx() {
    const ws = CB.ws;
    const tabs = ws.list();
    const paths = new Set([...S.projects.map(p => p.path), ...tabs.map(t => t.path)]);
    const tasks = new Map(), asks = new Map(), counts = new Map();
    for (const p of paths) {
      if (ws.isTask(p)) tasks.set(p, ws.taskTitle(p));
      const a = ws.askSpace(p);
      if (a) asks.set(p, a);
      const n = ws.changed(p);
      if (n != null) counts.set(p, n);
    }
    return { projects: S.projects, tabs, dash: ws.dashData(), tasks, asks, counts, groups: ws.groups.list(), now: Date.now(), open: true };
  }

  const cards = () => (CB.ws ? U.cards(ctx()) : []);

  // gridCards are the workspaces the Map and the Cards list, count and chip (overviewutil.listedCards,
  // the Tree's list too): the inventory's, open in this browser or not; the open tabs' cards only
  // while there is no inventory.
  const gridCards = () => (CB.inventory ? U.listedCards(CB.inventory.all()) : CB.ws ? U.cards({ ...ctx(), open: false }) : []);

  // ---- rendering

  function render() {
    if (!open || !CB.ws) return;
    const all = gridCards(), at = scope(), { work, reviews } = U.byScope(all, at);
    counted = countNow();
    // a render right after the Grid shows, or the other view, is a first paint: nothing moves
    const asMap = gridView() === 'map', still = fresh || (asMap ? mapEl : body).classList.contains('hidden');
    // a switch between the Map and the Cards cross-fades the two views; what is in the new one is a first paint
    const view = asMap ? mapEl : body, other = asMap ? body : mapEl, switched = !fresh && M() && view.classList.contains('hidden') && !other.classList.contains('hidden');
    fresh = false;
    const scopesHTML = U.SCOPES.map(x => `<button class="ws-scope hit" role="tab" data-scope="${x.id}" aria-selected="${x.id === at}" title="${esc(x.tip)}">${esc(x.name)}<span class="ws-scount">${U.scopeCounts(all)[x.id]}</span></button>`).join('');
    if (scopesHTML !== lastScopes) { lastScopes = scopesHTML; swapRow(scopesEl, scopesHTML, n => n.dataset.scope, '.ws-scount', null, still); }
    byBtn.textContent = `${BY[by()].label} ▾`;
    byBtn.title = `Grouped by ${BY[by()].name.toLowerCase()}: pick how to group the workspaces`;
    for (const b of el.querySelectorAll('.ov-view')) b.setAttribute('aria-selected', String(b.dataset.view === gridView()));
    const chipsHTML = chipsOf([...work, ...reviews]);
    // the head is measured once all of it is drawn, and again whenever any of it changed; it eases
    // its height as the chip row moves to a line of its own or back, the chips fading in there
    const headNow = scopesHTML + chipsHTML + byBtn.textContent + gridView();
    if (headNow !== lastHead) {
      const drawChips = () => {
        lastHead = headNow;
        if (chipsHTML === lastChips) { placeChips(); return; }
        lastChips = chipsHTML;
        swapRow(chips, chipsHTML, n => n.dataset.filter, ':scope > span', placeChips, still);
      };
      const below = head.classList.contains('chips-below');
      if (still || !M()) { drawChips(); seen(head); } else M().resize(head, drawChips);
      if (!still && M() && below !== head.classList.contains('chips-below')) M().enter(chips, { grow: false, dy: 0 });
    }
    if (switched) M().dismiss(other, { dy: 0, drop: [] });
    body.classList.toggle('hidden', asMap);
    mapEl.classList.toggle('hidden', !asMap);
    if (switched) M().enter(view, { grow: false, dy: 0 });
    if (asMap) { renderMap(work, reviews, still); return; }
    const html = gridHTML(work, reviews, all.length);
    if (html === lastBody) return;
    const f = document.activeElement && body.contains(document.activeElement) && document.activeElement.closest('.ov-card');
    const focusPath = f ? f.dataset.path : null;
    const top = body.scrollTop;
    lastBody = html;
    // the cards move to their new places, come and go (CB.motion.list), a section with them
    if (still) { body.innerHTML = html; seen(body); } else morph(body, html, partKey, adoptPart);
    body.scrollTop = top;
    if (focusPath != null) { const c = body.querySelector(`.ov-card[data-path="${CSS.escape(focusPath)}"]`); if (c) c.focus({ preventScroll: true }); }
  }

  // The chips count by the one count of the workspaces by state (homeutil.placesOf), Home's,
  // read once a render (overviewutil.countedChips, countedPlace: each workspace under one chip, or
  // none where Home counts it nowhere), the same for the Cards and the map, so that both keep the
  // same workspaces; a review space under the Reviews tab by its own place (steputil.placeOf).
  let counted = null;
  const countNow = () => (typeof homeutil !== 'undefined' ? homeutil.placesOf(CB.inventory ? CB.inventory.all() : [], CB.asks ? CB.asks.list() : []) : null);
  const itemOf = c => (CB.inventory && CB.inventory.get(c.path)) || null;
  const placeOf = c => { const it = itemOf(c); return it ? steputil.placeOf(it) : 'idle'; };
  const keeps = c => U.match(c, text) && U.keepsMap(filter, U.countedPlace(counted, c, scope(), placeOf));
  function chipsOf(cs) {
    const { counts, loose } = U.countedChips(counted, cs.filter(c => U.match(c, text)), { scope: scope(), narrowed: !!text, placeOf });
    return U.treeChips(counts, filter, { withReviews: false, loose }).map(f =>
      `<button class="ov-chip${f.on ? ' on' : ''}" data-filter="${f.id}" title="${esc(f.tip)}${f.on ? ' (click again for every workspace)' : ''}" aria-pressed="${f.on}"${f.id === 'you' && f.n ? ' data-hot' : ''}${f.off ? ' disabled' : ''}>${esc(f.name)}<span>${f.n}</span></button>`).join('');
  }

  // renderMap draws the Mission Control map (mapview.js) of the inventory's items whose cards the
  // tab picked, the filter and the chips keep: a tile a card, so the tiles are what "All N" counts.
  function renderMap(work, reviews, still) {
    const keep = new Set([...work, ...reviews].filter(keeps).map(c => c.path));
    const items = CB.inventory ? CB.inventory.all().filter(i => keep.has(i.path)) : [];
    CB.mapView.render(mapEl, items, { current: CB.ws.current(), open: openPath, still });
  }

  const dot = st => (st ? `<span class="ws-dot ${st}"></span>` : '<span class="ws-dot none"></span>');
  const ASK_FROM = { session: 'The title of its Claude conversation', prompt: 'Its last prompt', ticket: 'Its ticket\'s title', task: 'Its task (TASK.md)', ask: 'What the space holds' };

  function cardHTML(c, here, sub = false) {
    const ask = c.ask ? `<div class="ov-ask${c.askFrom === 'prompt' ? ' prompt' : ''}" title="${esc(ASK_FROM[c.askFrom] || '')}">${esc(c.ask)}</div>` : '<div class="ov-ask none">Nothing asked yet</div>';
    const words = c.state === 'gone' ? 'No longer a project' : c.state === 'pending' && !c.sessions ? 'Being created' : c.words;
    const it = itemOf(c), step = it && c.state === 'open' ? wsjumputil.restStep(wsjumputil.stepOf(it), it) : null;
    const stepHTML = step ? wsjumputil.stepHTML(step) || '<span class="step-word" data-tone="idle">Idle</span>' : `<span class="ov-words" data-st="${c.status}">${esc(words)}</span>`;
    const status = `<div class="ov-status" title="${esc(words)}">${stepHTML}${c.detail ? `<span class="ov-detail">${esc(c.detail)}</span>` : ''}${c.laneName ? `<span class="ov-lane" data-lane="${esc(c.lane)}">${esc(c.laneName)}</span>` : ''}</div>`;
    const stageNow = it && it.stage && Array.isArray(it.stage.steps) ? (it.stage.steps.find(x => x.cur) || {}).label : '';
    const nextText = U.nextLine((step && step.next) || c.next, [step && step.word, words, c.laneName, stageNow, it && it.status]);
    const next = nextText ? `<div class="ov-next" title="${esc(nextText)}"><b>Next</b> ${esc(nextText)}</div>` : '';
    const prs = c.prs.n ? `<span class="ov-meta${c.prs.failing ? ' bad' : ''}" title="${plural(c.prs.n, 'pull request')}${c.prs.merged ? `, ${c.prs.merged} merged` : ''}${c.prs.failing ? `, ${c.prs.failing} failing CI` : ''}">${ICON_PR}${c.prs.n}</span>` : '';
    const changed = c.changed ? `<span class="ov-meta" title="${plural(c.changed, 'changed file')}">${ICON_FILE}${c.changed.toLocaleString()}</span>` : '';
    const group = c.group ? `<span class="ov-group" data-gc="${c.group.color}" title="Group ${esc(c.group.name)}"><i></i>${esc(c.group.name)}</span>` : '';
    return `<div class="ov-card${c.state !== 'open' ? ' pending' : ''}${here ? ' current' : ''}" data-path="${esc(c.path)}" data-st="${c.status}" tabindex="0" title="${esc(tilde(c.path))}">`
      + `<button class="ov-cclose" data-act="close" title="Close (middle-click): its sessions keep running" aria-label="Close ${esc(c.name)}">${ICON_CLOSE}</button>`
      + `<div class="ov-top">${it && typeof shellutil !== 'undefined' ? shellutil.dotHTML(it.state) : dot(c.status)}<span class="ov-key">${esc(c.name)}</span><span class="ov-kind" data-kind="${c.kind}">${esc(U.KINDS[c.kind])}</span>${here ? '<span class="ov-here" title="The workspace you are in">Current</span>' : ''}</div>`
      + (sub && c.parent ? `<div class="ov-parent" title="${esc(`${c.parent.type || 'Parent'} ${c.parent.key}${c.parent.summary ? `: ${c.parent.summary}` : ''}`)}">↳ <b>${esc(c.parent.key)}</b> ${esc(c.parent.summary || '')}</div>` : '')
      + ask + status + next
      + `<div class="ov-foot">${group}<span class="ov-spacer"></span>${prs}${changed}${c.activity ? `<span class="ov-ago" title="${esc('Last activity: ' + paneutil.whenTip(c.activity))}">${esc(paneutil.when(c.activity))}</span>` : ''}</div>`
      + '</div>';
  }

  // gridHTML is the cards of the tab picked (overviewutil.byScope) the filters keep: the work's, in
  // its sections or in one grid, then the review spaces' by author, under a Reviews line after work.
  // open is how many workspaces are listed, in any tab.
  function gridHTML(work, reviews, open) {
    if (!open) return emptyHTML('No workspaces yet', 'Start a ticket session, or open a folder, from the + in the rail.');
    if (!work.length && !reviews.length) {
      return scope() === 'reviews' ? emptyHTML('No review spaces', 'Start Review on a card of the Review board opens one.')
        : emptyHTML('No workspaces here', 'Pick All, or start one from the + in the rail.');
    }
    const shownWork = work.filter(keeps), shownReviews = reviews.filter(keeps);
    if (!shownWork.length && !shownReviews.length) return emptyHTML('No workspace matches', 'Clear the filter, or turn the chip off.');
    const here = CB.ws.current();
    const secs = shownWork.length ? sectionsOf(shownWork) : [];
    const workHTML = secs ? secs.map(s => sectionHTML(s, here)).join('') : `<div class="ov-grid" data-mo>${U.sort(shownWork, placeOf).map(c => cardHTML(c, c.path === here)).join('')}</div>`;
    const authors = U.authorSections(shownReviews, undefined, '', { placeOf });
    const reviewsHTML = authors.length ? (workHTML ? '<div class="ov-divider" role="presentation">Reviews</div>' : '') + authors.map(s => sectionHTML(s, here)).join('') : '';
    return workHTML + reviewsHTML;
  }

  // sectionHTML is a section of cards: its head (an epic's key, else its name; its title, how many,
  // who needs you, an epic's children done) and its grid.
  function sectionHTML(s, here) {
    const need = s.summary.find(x => x.tone === 'waiting');
    const e = s.epic;
    const gc = e ? ` style="--gc: ${esc(e.color)}"` : s.color ? ` data-gc="${esc(s.color)}"` : '';
    const head = `<div class="ov-shead">${gc ? '<i></i>' : ''}`
      + (e ? `<button class="ov-skey" data-act="epic" data-key="${esc(e.key)}" title="${esc(`Epic ${e.key}${e.status ? ` (${e.status})` : ''}: its details and children, over the board`)}">${esc(s.name)}</button>` : `<span class="ov-sname">${esc(s.name)}</span>`)
      + (s.title ? `<span class="ov-stitle">${esc(s.title)}</span>` : '')
      + `<span class="ov-scount">${plural(s.cards.length, 'workspace')}</span>`
      + (need ? `<span class="ov-sneed">${esc(need.text)}</span>` : '')
      + (e && e.progress ? `<span class="ov-sprog" title="${esc(e.progress.tip)}"><span style="width:${e.progress.pct}%"></span></span><span class="ov-scount">${esc(e.progress.text)} done</span>` : '')
      + '</div>';
    return `<section class="ov-sec${s.group || e || s.author ? '' : ' loose'}${String(s.id).startsWith('a:') ? ' author' : ''}" data-sec="${esc(s.id)}"${gc}>${head}<div class="ov-grid" data-mo>${s.items.map(i => cardHTML(i.card, i.card.path === here, i.depth > 0)).join('')}</div></section>`;
  }

  // sectionsOf are the Grid's sections of the cards shown, as the Tree has them: by epic
  // (overviewutil.epicSections, the story heads left out: a sub-task's card names its story), or by
  // the user's groups, those with a card shown, then Ungrouped; null for one grid, by groups while
  // there are none. Each: {name, title, epic, group, color, cards, items: [{card, depth}], summary}.
  function sectionsOf(cs) {
    if (by() === 'epic') return U.epicSections(cs, CB.ws.dashData(), new Set(), '', { rank: CB.ws.epicOrder(), placeOf }).map(s => ({ ...s, items: s.items.filter(i => i.card) }));
    const groups = CB.ws.groups.list();
    if (!groups.length) return null;
    return U.sections(cs, groups, undefined, '', { placeOf }).filter(s => s.cards.length).map(s => ({ ...s, title: '', epic: null, items: s.cards.map(card => ({ card, depth: 0 })) }));
  }

  // partKey keys the Cards' body: a section by its id, the one grid, the Reviews line, the empty note;
  // cardKey a card by its path
  const partKey = n => (n.dataset.sec != null ? 'sec:' + n.dataset.sec : n.classList.contains('ov-grid') ? 'grid' : n.classList.contains('ov-divider') ? 'divider' : n.classList.contains('ov-empty') ? 'empty' : '');
  const cardKey = n => n.dataset.path || '';
  // adoptPart keeps a section (or the one grid) drawn before: its head drawn anew where it changed,
  // its cards moved by morph
  function adoptPart(o, n) {
    const grid = x => (x.classList.contains('ov-grid') ? x : x.querySelector(':scope > .ov-grid'));
    const og = grid(o), ng = grid(n);
    if (!og || !ng || o.tagName !== n.tagName) return false;
    if (o !== og) {
      attrsFrom(o, n);
      const oh = o.querySelector(':scope > .ov-shead'), nh = n.querySelector(':scope > .ov-shead');
      if (oh && nh && !same(oh, nh)) {
        // its counts and who needs you cross-fade to their new words
        const counts = wordsOf(oh, '.ov-scount'), need = wordsOf(oh, '.ov-sneed');
        oh.replaceWith(nh);
        retell(counts, nh, '.ov-scount');
        retell(need, nh, '.ov-sneed');
      }
    }
    morph(og, ng.innerHTML, cardKey);
    return true;
  }

  const emptyHTML = (title, sub) => `<div class="ov-empty"><div>${esc(title)}</div><div class="ov-empty-sub">${esc(sub)}</div></div>`;

  // ---- acting

  // openPath opens a card's workspace as its tile does (CB.inventory.activate: a review asked of you
  // with no space yet starts its review); showing it hides the Grid (workspaces.js setShown).
  function openPath(path) {
    if (path && CB.inventory) CB.inventory.activate(path); else if (CB.ws && path) CB.ws.open(path);
    hide();
  }

  // closePath closes a workspace, as the rail's Close does: hidden from the rail, its tab closed, its
  // sessions running on. The Grid stays, the keyboard on the card that takes its place.
  function closePath(path) {
    if (!CB.ws || !path) return;
    const items = [...body.querySelectorAll('.ov-card')].map(c => c.dataset.path), i = items.indexOf(path);
    const next = items[i + 1] || items[i - 1] || null;
    const had = document.activeElement && document.activeElement.closest && document.activeElement.closest('.ov-card');
    const it = CB.inventory && CB.inventory.get(path);
    holding = true;
    try {
      if (it && it.kind !== 'project' && CB.inventory.hide) CB.inventory.hide(path, true);
      CB.ws.close(path);
    } finally { holding = false; }
    render();
    if (had) { const n = next && body.querySelector(`.ov-card[data-path="${CSS.escape(next)}"]`); (n || input).focus({ preventScroll: true }); }
  }

  // cardMenu is a workspace's right-click menu on its card.
  function cardMenu(node) {
    const path = node.dataset.path;
    showMenu(node, [{ html: '<span class="mcheck"></span><span>Open</span>', action: () => openPath(path) }, 'sep', ...CB.ws.groups.menuItems([path], node),
      'sep', { html: '<span class="mcheck"></span><span>Close</span><span class="mkey">Middle-click</span>', title: 'Its sessions keep running', action: () => closePath(path) }]);
  }

  // byMenu picks what the Grid, the Tabs and the Tree group the workspaces by (CB.ws.setGroupBy).
  function byMenu(anchor) {
    showMenu(anchor, Object.entries(BY).map(([id, b]) => ({
      html: `<span class="mcheck">${id === by() ? '✓' : ''}</span><span>${esc(b.name)}</span><span class="msub">${esc(b.sub)}</span>`,
      action: () => { CB.ws.setGroupBy(id); },
    })));
  }
  byBtn.addEventListener('click', () => byMenu(byBtn));
  scopesEl.addEventListener('click', e => {
    const b = e.target.closest('[data-scope]');
    if (b) CB.ws.setScope(b.dataset.scope);
  });

  el.addEventListener('mousedown', e => { if (e.target === el && e.button === 0) { e.preventDefault(); hide(); } }); // beside the sheet
  $('.ov-close', el).addEventListener('click', () => hide());
  chips.addEventListener('click', e => {
    const f = e.target.closest('[data-filter]');
    if (f) { filter = f.dataset.filter === filter ? 'all' : f.dataset.filter; render(); } // the one on, again: every workspace
  });

  input.addEventListener('input', () => { text = input.value; render(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.isComposing)) {
      const first = body.querySelector('.ov-card');
      if (!first) return;
      e.preventDefault();
      if (e.key === 'Enter') openPath(first.dataset.path); else first.focus();
    }
  });

  body.addEventListener('click', e => {
    const k = e.target.closest('[data-act="epic"]');
    if (k) { hide(); CB.ws.showDashboard(); if (CB.dash) CB.dash.details(k.dataset.key); return; }
    const c = e.target.closest('.ov-card');
    if (!c) return;
    if (e.target.closest('[data-act="close"]')) { e.stopPropagation(); closePath(c.dataset.path); return; }
    openPath(c.dataset.path);
  });
  body.addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest('.ov-card')) e.preventDefault(); }); // no autoscroll
  body.addEventListener('auxclick', e => {
    const c = e.button === 1 && e.target.closest('.ov-card');
    if (c) { e.preventDefault(); closePath(c.dataset.path); }
  });
  body.addEventListener('contextmenu', e => {
    const c = e.target.closest('.ov-card');
    if (c) { e.preventDefault(); cardMenu(c); }
  });

  // Esc hides the Grid, but first clears the filter, and leaves a menu or a dialog over it to close
  // first. This listener comes before app.js's, which would take the key for the editor below.
  addEventListener('keydown', e => {
    if (!open || e.key !== 'Escape' || e.isComposing) return;
    if (!$('#menu').classList.contains('hidden') || document.querySelector('.modal, .pal-back')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.target === input && input.value) { input.value = ''; text = ''; render(); return; }
    hide();
  }, true);

  // The keyboard: / to the filter; the arrows step through the cards as the grid lays them out, Up
  // from the first row going to the filter; Enter opens a card; Tab stays in the Grid.
  el.addEventListener('keydown', e => {
    if (document.querySelector('.modal')) return;
    if (e.key === 'Tab') {
      const stops = [...el.querySelectorAll('input, button, .ov-card')].filter(n => n.offsetParent);
      const i = stops.indexOf(document.activeElement), j = e.shiftKey ? i - 1 : i + 1;
      e.preventDefault();
      (stops[(j + stops.length) % stops.length] || input).focus();
      return;
    }
    if (e.key === '/' && e.target !== input) { e.preventDefault(); input.focus(); input.select(); return; }
    const at = e.target.closest && e.target.closest('.ov-card');
    if (!at || !body.contains(at)) return;
    if (e.key === 'Enter') { e.preventDefault(); openPath(at.dataset.path); return; }
    if (e.key === 'Delete') { e.preventDefault(); closePath(at.dataset.path); return; }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); cardMenu(at); return; }
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const items = [...body.querySelectorAll('.ov-card')], i = items.indexOf(at);
    const n = e.key === 'ArrowRight' ? items[i + 1] : e.key === 'ArrowLeft' ? items[i - 1] : below(items, at, e.key === 'ArrowDown');
    if (n) { n.focus(); n.scrollIntoView({ block: 'nearest' }); } else if (e.key === 'ArrowUp') input.focus();
  });

  // below is the card of the next row down (or up) nearest at across, through the sections too; null
  // at the last (or first) row.
  function below(items, at, down) {
    const r = at.getBoundingClientRect(), mid = r.left + r.width / 2;
    const rows = items.map(n => ({ n, q: n.getBoundingClientRect() })).filter(({ q }) => (down ? q.top > r.top + 4 : q.top < r.top - 4));
    if (!rows.length) return null;
    const top = down ? Math.min(...rows.map(x => x.q.top)) : Math.max(...rows.map(x => x.q.top));
    const row = rows.filter(x => Math.abs(x.q.top - top) < 4);
    row.sort((a, b) => Math.abs(a.q.left + a.q.width / 2 - mid) - Math.abs(b.q.left + b.q.width / 2 - mid));
    return row[0].n;
  }

  // ---- show, hide

  function tick() {
    clearTimeout(tickTimer);
    if (!open || document.hidden) return;
    tickTimer = setTimeout(() => { render(); tick(); }, TICK);
  }

  // setInert makes everything but the Grid inert while it shows, and gives back what each was.
  function setInert(on) {
    if (on) {
      for (const n of $('#app').children) if (n !== el && !inerted.has(n)) { inerted.set(n, n.inert); n.inert = true; }
      return;
    }
    for (const [n, before] of inerted) n.inert = before;
    inerted.clear();
  }

  function show() {
    if (open || !CB.ws || CB.ws.nav() !== 'grid') return;
    open = true;
    was = document.activeElement;
    lastBody = ''; lastChips = ''; lastHead = ''; fresh = true;
    el.classList.remove('hidden');
    $('#app').classList.add('ov-on');
    setInert(true);
    render(); tick();
    const here = CB.ws.current() && body.querySelector(`.ov-card[data-path="${CSS.escape(CB.ws.current())}"]`);
    if (here) here.scrollIntoView({ block: 'nearest' });
    input.focus({ preventScroll: true });
    emit('overview', { open: true });
  }

  function hide() {
    if (!open) return;
    open = false;
    clearTimeout(tickTimer);
    if (CB.motion) CB.motion.dismiss(el); // a still copy of the Map fades out; the Map hides now
    el.classList.add('hidden');
    $('#app').classList.remove('ov-on');
    setInert(false);
    if (el.contains(document.activeElement)) document.activeElement.blur();
    if (was && was.isConnected && typeof was.focus === 'function' && !was.inert) was.focus({ preventScroll: true });
    was = null;
    emit('overview', { open: false });
  }

  for (const ev of ['dashboard', 'projects', 'ws-groupby', 'ws-epics', 'ws-scope', 'askspaces', 'changes', 'inventory', 'ws-map']) CB.on(ev, () => { if (open) render(); });
  // a group changed: the inventory takes it in now (its own recompute would come 80ms later and move
  // the cards a second time), and its 'inventory' draws the Grid once
  CB.on('ws-groups', () => { if (!open) return; if (CB.inventory) CB.inventory.refresh(); else render(); });
  el.addEventListener('click', e => {
    const v = e.target.closest('.ov-view');
    if (!v) return;
    store.set(VIEW_KEY, v.dataset.view);
    lastBody = '';
    render();
  });
  document.addEventListener('visibilitychange', () => { if (open && !document.hidden) { render(); tick(); } });

  CB.overview = {
    layoutHead: () => placeChips(), // places the chip row again, as a resize would (the tests' counts)
    show,
    hide: () => { if (!holding) hide(); },
    toggle: () => (open ? hide() : show()),
    // view is 'grid' while the Grid shows, else null
    view: () => (open ? 'grid' : null),
    // cards are overviewutil's cards of every workspace, as the Grid shows them
    cards,
    // order is the paths of the cards in the Grid's order in the tab picked, unfiltered
    order() {
      const { work, reviews } = U.byScope(gridCards(), scope()), secs = CB.ws ? sectionsOf(work) : null;
      const first = secs ? secs.flatMap(s => s.items.map(i => i.card.path)) : U.sort(work, placeOf).map(c => c.path);
      return [...first, ...U.authorSections(reviews, undefined, '', { placeOf }).flatMap(s => s.cards.map(c => c.path))];
    },
  };
})();
