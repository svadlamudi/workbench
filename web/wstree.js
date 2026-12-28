'use strict';
// wstree.js: the Tree (#wsnav), the side pane at the window's left that takes the strip's place while
// Settings has the workspaces navigated by the Tree (CB.ws.nav() 'tree'). Its head holds New group,
// the + menu, Settings and the fold button; then the Dashboard, the tabs Work, Reviews and All
// (CB.ws.scope, which the Grid shares), a filter with its Group by switch, and the open workspaces
// (the tabs the strip would show) in sections that fold open and shut. The work: by the user's
// groups (CB.ws.groups, wsgrouputil), then the ungrouped ones, or by Jira epic
// (overviewutil.epicSections), a sub-task under its story, as CB.ws.groupBy has the Tabs, the Tree
// and the Grid group them. The review spaces: by their PRs' author (overviewutil.authorSections),
// after the work under All. A row each: its state's dot, its
// name, its stack's chip, and what it was asked. A click opens a workspace; its ✕ (or a middle-click, or Delete) closes it, its
// sessions running on, as closing a tab does; the + menu's Open Workspace brings it back. Dragging
// a row moves it to a group; by epic Jira places them, and their author the review spaces, so those
// rows don't drag. Dragging a group's or an
// epic's head puts it before or after another (Alt+Up and Alt+Down, and its menu's Move Up and Move
// Down, step it), Ungrouped, No epic and Other staying last; the epics' order is CB.ws.epicOrder. The pane folds to a
// rail (ws.navShut; its button, Ctrl+Alt+W) and its right edge resizes it (ws.navW; a double-click
// resets it). overviewutil computes the sections from the inventory's items (overviewutil.navCards),
// the set the rail lists too. One tree (ws.nav 'one') keeps one head row, Workspaces · Work · Reviews ·
// All, the filter and the chips behind its filter button, and the open workspace's row whatever they hide.
(() => {
  const CB = window.CB;
  const U = overviewutil;
  const el = $('#wsnav');
  if (window.wordclip) wordclip.watch(el); // its names and titles cut where a word ends (wordclip.js)
  const STORE_SHUT = 'ws.treeShut', STORE_FOLD = 'ws.navShut', STORE_W = 'ws.navW';
  const WIDTH = 280, MIN_W = 200, MAX_W = 560;
  const TICK = 30000; // the "4m"s go stale this fast

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tilde = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');
  const J = wsjumputil;
  // icon is one of the shared set (icons.js), by its new name where the set has it, else its old one
  const icon = (name, old, size = 16) => CB.icon(CB.icons.names().includes(name) ? name : old || name, size);
  const ICON_PLUS = icon('plus'), ICON_GROUP = icon('layers'), ICON_GEAR = icon('settings');
  const ICON_FOLD = icon('panel-left-close', 'closel'), ICON_UNFOLD = icon('panel-left-open', 'expand'), ICON_FILTER = icon('filter');
  const ICON_MORE = icon('more', 'more', 12), ICON_CLOSE = icon('x', 'x', 12), ICON_CARET = icon('chevron-right', 'chevron-right', 12);

  let text = '';
  let shut = new Set(store.get(STORE_SHUT, []).filter(x => typeof x === 'string')); // the folded sections, '' for Ungrouped
  let folded = store.get(STORE_FOLD, true) === true; // the pane folded to its rail
  let by = CB.ws ? CB.ws.groupBy() : 'groups'; // what the sections are
  let lastBody = '', lastMaking = '', lastBadge = '', lastScopes = '', lastChips = '', dragging = null, tickTimer = 0;
  let stale = true; // the rows were not drawn on screen since they last changed (the pane hidden or folded): the next draw is a first paint
  let filtersOn = false; // One tree keeps the filter and the chips behind the head's filter button

  const on = () => !!CB.ws && (CB.ws.nav() === 'tree' || CB.ws.nav() === 'one');
  const one = () => !!CB.ws && CB.ws.nav() === 'one';
  const isFolded = () => folded && !one();
  const PARKED = '~parked', QUIET = '~quiet', HIDDEN = '~hidden';
  let chip = 'all'; // the Tree's status chip (overviewutil.MAP_CHIPS), 'all' none
  const widthOf = w => Math.round(Math.max(MIN_W, Math.min(MAX_W, innerWidth * 0.5, +w || WIDTH)));

  el.setAttribute('data-own-keys', ''); // app shortcuts would act on the editor
  el.setAttribute('aria-label', 'Workspaces');
  // The anvil, the app's mark, heads the Tree as its Home entry (CB.shell.home; resting on it lists
  // the top views, anvilcard.js); the search (⌘K) and the gear sit in the head, the gear in One
  // tree's foot.
  const ANVIL = anvilutil.markHTML();
  // BELL is the bell (bell.js) beside each of the Tree's gears: the head's, One tree's foot's, the folded rail's
  const BELL = cls => (CB.bell ? CB.bell.buttonHTML(cls) : '');
  el.innerHTML = `<div class="wn-pane">
      <div class="wn-head">
        <div class="wn-dash" data-act="dash" data-anvil-home tabindex="0" role="button" aria-expanded="false" aria-label="Home">${ANVIL}<span class="wn-dash-name">Home</span><span class="ws-badge hidden"></span></div>
        <div class="wn-scopes wn-scopes-head ws-scopes" role="tablist" aria-label="Which workspaces"></div><span class="spacer"></span>
        <button class="ib" data-act="search" data-search title="${wbutil.keyTip('Search and run anything (⌘K)')}" aria-label="Search and run commands">${icon('search')}</button>
        <button class="ib wn-chiptoggle" data-act="chips" aria-pressed="false" title="Filter by who acts">${ICON_FILTER}</button>
        <button class="ib" data-act="new-group" title="New group: drag workspaces into it">${ICON_GROUP}</button>
        <button class="ib" data-act="add" data-menu title="New: ticket, scratch space, review…">${ICON_PLUS}</button>
        ${BELL('wn-bell')}<button class="ib" data-act="settings" title="Settings: how to navigate the workspaces">${ICON_GEAR}</button>
        <button class="ib" data-act="fold" title="${wbutil.keyTip('Collapse to rail (Ctrl+Alt+W)')}">${ICON_FOLD}</button>
      </div>
      <div class="wn-ctl">
        <div class="wn-chips" role="toolbar" aria-label="Show only"></div>
        <div class="wn-search"><input class="wn-filter" type="search" spellcheck="false" autocomplete="off" placeholder="Filter  /" aria-label="Filter workspaces by name"><button class="wn-by" data-act="by" data-menu></button></div>
      </div>
      <div class="wn-making hidden" role="group" aria-label="Being made"></div>
      <div class="wn-body" role="tree" aria-label="Workspaces"></div>
      <div class="wn-foot" role="toolbar" aria-label="Panes">
        <button class="ib" data-act="strip" data-strip="[data-lpane=&quot;find&quot;]" title="${wbutil.keyTip('Find: usages, history, blame (Ctrl+Shift+F)')}">${icon('search')}</button>
        <span class="spacer"></span>
        <button class="ib" data-act="strip" data-strip="[data-bpane=&quot;agent&quot;]" title="Agent">${icon('bot')}</button>
        <button class="ib" data-act="strip" data-strip="[data-bpane=&quot;terminal&quot;]" title="${wbutil.keyTip('Terminals (Alt+F12)')}">${icon('terminal')}</button>
        ${BELL('wn-bell')}<button class="ib" data-act="settings" title="Settings">${ICON_GEAR}</button>
      </div>
    </div>
    <div class="wn-rail">
      <button class="ib wn-rdash" data-act="dash" title="Home">${ANVIL}<span class="ws-badge hidden"></span></button>
      <button class="ib" data-act="fold" title="${wbutil.keyTip('Expand to Tree (Ctrl+Alt+W)')}">${ICON_UNFOLD}</button>
      <span class="wn-rneeds hidden" data-act="fold"></span>
      <span class="spacer"></span>
      <button class="ib" data-act="add" data-menu title="New: ticket, scratch space, review…">${ICON_PLUS}</button>
      ${BELL('wn-bell')}<button class="ib" data-act="settings" title="Settings">${ICON_GEAR}</button>
    </div>
    <div class="wn-resize" title="Drag to resize, double-click to reset"></div>`;
  const chipsEl = $('.wn-chips', el);
  const making = $('.wn-making', el);
  const body = $('.wn-body', el), input = $('.wn-filter', el), dashRow = $('.wn-dash', el), needs = $('.wn-rneeds', el), scopeEls = [...el.querySelectorAll('.wn-scopes')];
  const chipToggle = $('.wn-chiptoggle', el);
  const byBtn = $('.wn-by', el), newGroupBtn = $('.wn-head [data-act="new-group"]', el);
  const BY = { groups: { label: 'Groups', name: 'My groups', sub: 'Drag workspaces into them' }, epic: { label: 'Epics', name: 'Epic', sub: 'From Jira, sub-tasks under their story' } };

  // ---- rendering

  function render() {
    if (!on()) { stale = true; return; }
    renderBadges();
    if (isFolded()) { stale = true; renderRail(); return; }
    fitHead();
    if (dragging) return; // a redraw would drop what is dragged; dragend draws
    dashRow.classList.toggle('active', CB.shell.home.active());
    byBtn.textContent = `${BY[by].label} ▾`;
    byBtn.title = `Grouped by ${BY[by].name.toLowerCase()}: pick how to group the workspaces`;
    newGroupBtn.classList.toggle('hidden', by !== 'groups' || scope() === 'reviews');
    fitHead();
    const listed = rowCards(), every = U.listedCards(CB.inventory ? CB.inventory.all() : []);
    counted = countNow();
    // the tabs count every workspace the Tree lists, its Parked and Quiet folds too, as the Map's do
    const tabs = scopesHTML(U.scopeCounts(every), scope());
    const MM = CB.mapMotion, still = stale || !MM;
    if (tabs !== lastScopes) { lastScopes = tabs; for (const s of scopeEls) if (MM) MM.swapRow(s, tabs, n => n.dataset.scope, '.ws-scount', null, still); else s.innerHTML = tabs; }
    // the chips are the Map's, over every workspace listed, the folds' too, so they add up to All
    const chipsHTML = chipsOf(every);
    if (chipsHTML !== lastChips) { lastChips = chipsHTML; if (MM) MM.swapRow(chipsEl, chipsHTML, n => n.dataset.chip, ':scope > span', null, still); else chipsEl.innerHTML = chipsHTML; }
    chipToggle.setAttribute('aria-pressed', String(filtersOn));
    chipToggle.classList.toggle('narrowed', chip !== 'all' || !!text);
    el.classList.toggle('filters-on', filtersOn);
    renderMaking();
    const html = bodyHTML(listed.filter(c => keeps(chip, c)));
    if (html === lastBody) { placeOne(); return; }
    const f = document.activeElement && body.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    const top = body.scrollTop;
    if (CB.oneTree) CB.oneTree.park();
    lastBody = html;
    // rows move to their new places, come and go, a section folding or unfolding by its height, a
    // step pill's words cross-fading as it eases its width (CB.motion, through CB.mapMotion.morph)
    if (still) { body.innerHTML = html; if (MM) MM.seen(body); } else MM.morph(body, html, partKey, adoptPart);
    stale = false;
    body.scrollTop = top;
    placeOne();
    fitRows();
    if (f) { const n = body.querySelector(f); if (n) n.focus({ preventScroll: true }); }
  }

  // partKey keys the Tree's body: a section (a fold, the pinned row) by its id, the Reviews line, the
  // empty note; rowKey a row by its path
  const partKey = n => (n.dataset.sec != null ? 'sec:' + n.dataset.sec : n.classList.contains('wn-divider') ? 'divider' : n.classList.contains('wn-empty') ? 'empty' : '');
  const rowKey = n => n.dataset.path || '';
  // adoptPart keeps a section drawn before: its head takes the new one's words and state (its caret
  // turning), its rows move, come and go while the rows' box eases its height
  function adoptPart(o, n) {
    const MM = CB.mapMotion, oh = o.querySelector(':scope > .wn-shead'), nh = n.querySelector(':scope > .wn-shead');
    const or = o.querySelector(':scope > .wn-rows'), nr = n.querySelector(':scope > .wn-rows');
    if (!or || !nr || !!oh !== !!nh) return false;
    MM.attrsFrom(o, n);
    if (oh && oh.outerHTML !== nh.outerHTML) {
      const caret = oh.querySelector(':scope > .wn-caret'), counts = MM.wordsOf(oh, '.wn-scount'), names = MM.wordsOf(oh, '.wn-sname');
      MM.attrsFrom(oh, nh);
      oh.replaceChildren(...[...nh.childNodes].map(c => (caret && c.classList && c.classList.contains('wn-caret') ? caret : c)));
      // its count (a fold's "Parked 2" too) cross-fades to its new words
      MM.retell(counts, oh, '.wn-scount');
      MM.retell(names, oh, '.wn-sname');
    }
    MM.morph(or, nr.innerHTML, rowKey, adoptRow, { box: or });
    return true;
  }
  // adoptRow keeps a row whose step changed: the rest drawn anew, the pill eased to its width from
  // its right edge and its words faded in
  function adoptRow(o, n) {
    const os = o.querySelector(':scope > .wn-step'), ns = n.querySelector(':scope > .wn-step');
    if (!os || !ns) return false;
    CB.mapMotion.attrsFrom(o, n);
    o.replaceChildren(...[...n.childNodes].map(c => (c === ns ? os : c)));
    if (os.innerHTML !== ns.innerHTML) {
      CB.motion.resize(os, () => { os.innerHTML = ns.innerHTML; });
      if (os.firstElementChild) CB.motion.enter(os.firstElementChild, { grow: false, dy: 0 });
    }
    return true;
  }

  const placeOne = () => { if (CB.oneTree) CB.oneTree.place(one() ? body : null); };

  const invItem = path => (CB.inventory ? CB.inventory.get(path) : null);
  // treeCards are the cards of every workspace of the inventory, the set the rail shows too
  const treeCards = () => (CB.inventory ? U.navCards(CB.inventory.all()) : []);
  // rests says a workspace sits in the Parked or the Quiet fold rather than among the rows
  const rests = path => { const it = invItem(path); return !!it && !it.hidden && (steputil.isParked(it) || steputil.isQuiet(it)); };
  const isHidden = path => { const it = invItem(path); return !!it && it.hidden; };

  // counted is the one count of the workspaces by state (homeutil.placesOf), Home's, read once a
  // render: the chips count by it and keep what it counts under them, so they say Home's numbers.
  let counted = null;
  const countNow = () => (typeof homeutil !== 'undefined' ? homeutil.placesOf(CB.inventory ? CB.inventory.all() : [], CB.asks ? CB.asks.list() : []) : null);
  // placeOf is a review space's own place under the Reviews tab (steputil.placeOf); keeps says chip
  // id keeps card c, by the place it counts under (overviewutil.countedPlace).
  const placeOf = c => { const it = invItem(c.path); return it ? steputil.placeOf(it) : 'idle'; };
  const keeps = (id, c) => U.keepsMap(id, U.countedPlace(counted, c, scope(), placeOf));

  // chipsOf is the one filter row (overviewutil.treeChips): a chip a bucket, as the Map's, each
  // counting what Home's bar counts under it (overviewutil.countedChips), You with the asks of no
  // workspace, and Reviews; One tree has its tabs in the head instead.
  function chipsOf(all) {
    const at = scope(), { work, reviews } = U.byScope(all, at);
    const { counts, loose } = U.countedChips(counted, [...work, ...reviews], { scope: at, placeOf });
    return U.treeChips(counts, chip, { reviews: U.scopeCounts(all).reviews, scope: at, withReviews: !one(), loose }).map(f =>
      `<button class="wn-chip${f.on ? ' on' : ''}" data-act="chip" data-chip="${f.id}" aria-pressed="${f.on}" title="${esc(f.tip)}"${f.off ? ' disabled' : ''}>${esc(f.name)}<span>${f.n}</span></button>`).join('');
  }

  // foldHTML is a folded section of its own after the rest: Parked (parked by you), Quiet (resting
  // on their own, idle over the days shellutil.PARK_DAYS: steputil.restOf) or Hidden (closed from
  // the rail, D7; under All only): its count and keys; unfolded, a row each, a hidden one's ⋯ menu
  // having Show in the rail.
  const FOLDS = {
    [PARKED]: { label: 'Parked', keeps: i => !i.hidden && steputil.isParked(i), tip: 'Parked by you: nothing runs until you take it up again' },
    [QUIET]: { label: 'Quiet', keeps: i => !i.hidden && steputil.isQuiet(i), tip: `Nothing of them moved for over ${shellutil.PARK_DAYS} days, and they wait on no one` },
    [HIDDEN]: { label: 'Hidden', keeps: i => i.hidden, tip: 'Closed from the rail; their sessions keep running. Right-click one: Show in the rail' },
  };
  const FOLD_CHIP = { [PARKED]: 'parked', [QUIET]: 'quiet', [HIDDEN]: 'all' };
  function foldHTML(id, here, shownPath, opened = false) {
    const hidden = id === HIDDEN, fold = FOLDS[id];
    const items = CB.inventory ? CB.inventory.all().filter(i => fold.keeps(i) && !i.archived && (!text || U.match(i.card || { key: i.key, name: i.name }, text))) : [];
    if (!items.length) return '';
    const open = opened || shut.has(id + ':open'), label = fold.label, tip = fold.tip;
    const head = `<div class="wn-shead${open ? '' : ' shut'}" data-sec="${id}" tabindex="-1" role="treeitem" aria-expanded="${open}" title="${esc(tip)}">`
      + `<span class="wn-caret">${ICON_CARET}</span><span class="wn-swatch parked"></span><span class="wn-sname wclip">${label} ${items.length}</span>`
      + `<span class="wn-stitle">${esc(items.map(i => i.key || i.name).join(' · '))}</span></div>`;
    const rows = open ? items.map(i => rowHTML(U.cardOfItem(i), here, shownPath)).join('') : '';
    return `<div class="wn-sec loose parked${hidden ? ' hidden-sec' : ''}" data-sec="${id}">${head}<div class="wn-rows" role="group" data-mo>${rows}</div></div>`;
  }

  // fitHead keeps the head's row inside the pane, whose width the user sets (down to MIN_W, or half a
  // narrow window): while it runs past the pane's edge, Home's name goes (fit-1); while it still does,
  // the buttons take a row of their own under Home, its name back (fit-2). Each render and each change
  // of the pane's width measures again from none.
  const head = $('.wn-head', el);
  let headW = -1, headHeld = false;
  const busyIn = () => !!head.querySelector('[aria-busy="true"], .is-busy');
  function fitHead() {
    if (!head.getClientRects().length) return;
    // over: the row's parts past the pane by any part of a pixel (wbutil.overflows), not a whole one
    const over = () => wbutil.overflows(head);
    // a busy button keeps its box (CB.busy), not its words': while one is busy the fit only folds, from
    // the step it has, and only while the row runs past the pane (a real loss of room); nothing is
    // given back. Once the work ends the whole fit runs (headHeld), so that a busy state alone never
    // changes a step and nothing moves for it.
    if (busyIn()) {
      headHeld = true;
      if (over() && !head.classList.contains('fit-2')) head.classList.add('fit-1');
      if (over()) head.classList.replace('fit-1', 'fit-2');
      return;
    }
    headHeld = false;
    head.classList.remove('fit-1', 'fit-2');
    if (!over()) return;
    head.classList.add('fit-1');
    if (over()) head.classList.replace('fit-1', 'fit-2');
  }
  // a row's name that changes its width with no change of the pane's (a step that grows in place as
  // adoptRow eases its pill, a row's Close taking its room on hover or focus) measures again: in the
  // next frame, as a fold changes the names this observes
  let nameFrame = 0;
  const namesSeen = new Set();
  const nameRO = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (!nameFrame) nameFrame = requestAnimationFrame(() => { nameFrame = 0; fitRows(); }); }) : null;
  // fitRows makes room for a row's name, which is what says which workspace it is: where the name has
  // not the room for the whole of it, the row's Stack chip folds to its caret (stack-fold), then its
  // step to its mark (step-fold: a count stays, in its colour; a step with none goes, the row's dot
  // already saying it), their words kept in the row's tooltip and read by a screen reader. Still short,
  // a ticket's key shows whole or not at all (wclip-whole: "ACME-…" names nothing), a name of words is
  // cut where one ends (wordclip). Each render and each change of the pane's width measures again
  // from none, every row read at once, then folded at once.
  function fitRows() {
    const rows = [...el.querySelectorAll('.wn-row:not(.wn-mrow)')];
    for (const r of rows) r.classList.remove('stack-fold', 'step-fold');
    // whole as wordclip reads it (its fractional box, not clientWidth's rounded one): a name a fraction
    // of a pixel too wide is one wordclip gives way
    const whole = n => {
      const t = document.createRange(), cs = getComputedStyle(n), px = k => parseFloat(cs[k]) || 0;
      t.selectNodeContents(n);
      return t.getBoundingClientRect().width <= n.getBoundingClientRect().width - px('paddingLeft') - px('paddingRight') - px('borderLeftWidth') - px('borderRightWidth') + 0.01;
    };
    const short = list => list.filter(r => { const n = r.querySelector(':scope > .wn-name'); return n && n.getClientRects().length && !whole(n); });
    const chipped = short(rows.filter(r => r.querySelector(':scope > .wn-stack')));
    for (const r of chipped) r.classList.add('stack-fold');
    const stepped = short(rows.filter(r => r.querySelector(':scope > .wn-step > *')));
    for (const r of stepped) r.classList.add('step-fold');
    if (!nameRO) return;
    for (const st of namesSeen) if (!st.isConnected) { nameRO.unobserve(st); namesSeen.delete(st); }
    for (const r of rows) { const n = r.querySelector(':scope > .wn-name'); if (n && !namesSeen.has(n)) { namesSeen.add(n); nameRO.observe(n); } }
  }
  // a change of the pane's width measures again. The pane is observed, not the head: a fit changes the
  // head's height, and a change to an observed box inside its own observer's call is an observer loop
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { const w = head.clientWidth; if (w !== headW) { headW = w; fitHead(); fitRows(); } }).observe(el);
  if (typeof MutationObserver === 'function') new MutationObserver(() => { if (headHeld && !busyIn()) fitHead(); }).observe(head, { subtree: true, attributes: true, attributeFilter: ['aria-busy', 'class'] });

  // renderBadges puts the Needs you count on the Home row (CB.shell.home) and, on the rail, the
  // workspaces that need you.
  function renderBadges() {
    const asks = CB.shell.home.badge(), n = asks ? asks.n : 0, title = CB.shell.home.title();
    const you = 0;
    const sig = `${n}|${title}|${you}`;
    if (sig === lastBadge) return;
    lastBadge = sig;
    for (const h of el.querySelectorAll('[data-act="dash"]')) h.title = title;
    for (const b of el.querySelectorAll('.ws-badge')) { b.textContent = n || ''; b.dataset.you = ''; b.title = title; b.classList.toggle('hidden', !n); }
    needs.textContent = you || '';
    needs.title = you ? `${you} workspace${you === 1 ? ' needs' : 's need'} you: unfold the pane` : '';
    needs.classList.toggle('hidden', !you);
    fitHead();
  }

  const focusKey = n => {
    const x = n.closest('[data-path], [data-sec]');
    if (!x) return null;
    const cls = x.classList.contains('wn-row') ? '.wn-row' : '.wn-shead';
    return x.dataset.path != null ? `${cls}[data-path="${CSS.escape(x.dataset.path)}"]` : `${cls}[data-sec="${CSS.escape(x.dataset.sec)}"]`;
  };

  // The Tree shows the review spaces alone or everything: Work is the map's tab (and One tree's), and
  // the Tree reads it as All, so it hides nothing without a word.
  const scope = () => { const at = CB.ws ? CB.ws.scope() : U.SCOPE_DEFAULT; return at === 'work' && !one() ? 'all' : at; };

  // scopesHTML is the row of tabs, Work, Reviews and All, each counting its open workspaces.
  const scopesHTML = (n, at) => U.SCOPES.map(x => `<button class="ws-scope" role="tab" data-act="scope" data-scope="${x.id}" aria-selected="${x.id === at}" title="${esc(x.tip)}">`
    + `${esc(x.name)}<span class="ws-scount">${n[x.id]}</span></button>`).join('');

  // bodyHTML is what the tab picked shows (overviewutil.byScope): the work in its sections, then the
  // review spaces by author.
  function bodyHTML(cards) {
    const at = scope(), { work, reviews } = U.byScope(cards, at);
    const html = (at === 'reviews' ? '' : by === 'epic' ? epicTreeHTML(work) : treeHTML(work)) + authorTreeHTML(reviews, at === 'all');
    // a fold shows while no chip is on, or its own chip is (Parked, Quiet: then it is open); Hidden
    // has no chip and shows under All with none on
    const fold = id => (chip === 'all' || chip === FOLD_CHIP[id] ? foldHTML(id, CB.ws.current(), CB.ws.shown(), chip !== 'all') : '');
    const parked = (at === 'reviews' ? '' : fold(PARKED) + fold(QUIET)) + (at === 'all' ? fold(HIDDEN) : '');
    const pinned = pinnedHTML(html + parked);
    if (html || parked || pinned) return pinned + html + parked;
    if (text) return emptyHTML('No workspace matches');
    return emptyHTML(at === 'reviews' ? NO_REVIEWS : NO_OPEN);
  }

  // pinnedHTML is the open workspace's row on top while One tree shows and the tab, the chips or the
  // filter leave it out of rows, so its Project | Changes tabs stay in the tree.
  function pinnedHTML(rows) {
    const cur = one() && CB.ws.current(), it = cur && invItem(cur);
    if (!it || rows.includes(`data-path="${esc(cur)}"`)) return '';
    return `<div class="wn-sec loose pinned" data-sec="~open"><div class="wn-rows" role="group" data-mo>${rowHTML(U.cardOfItem(it), cur, CB.ws.shown())}</div></div>`;
  }

  const dot = st => (st ? `<span class="ws-dot ${st}"></span>` : '<span class="ws-dot none"></span>');

  // rowHTML is a workspace's row (the Step pill): its state's dot, its name, its stack's chip, then
  // in two columns every row shares its step (an orange pill with the count where you act, else a
  // grey word, nothing while idle) and its age, which the ✕ replaces under the pointer.
  // activeLine is a row's last activity for its tooltip, in the shared time format (paneutil.when).
  const activeLine = t => { const w = t ? paneutil.when(t) : ''; return !w ? '' : w === 'now' ? 'Active now' : `Last active ${w}`; };

  const KEY = /^[A-Z][A-Z0-9]*-\d+(-|$)/;
  function rowHTML(c, here, shownPath, depth = 0) {
    const words = c.state === 'gone' ? 'No longer a project' : c.state === 'pending' && !c.sessions ? 'Being created' : c.words;
    // a stack's chip shows with or without a tab: its click opens the tab and the menu (w127b)
    const stack = c.state === 'open' ? CB.ws.stackState(c.path) : null;
    const it = invItem(c.path), st = J.stepOf(it || { state: 'idle' });
    const tip = [tilde(c.path), c.ask, J.stepTip(st), words && words + (c.detail ? `: ${c.detail}` : ''), c.laneName, activeLine(c.activity)].filter(Boolean).join('\n');
    const cls = ['wn-row'];
    if (c.state !== 'open') cls.push('pending');
    if (c.path === shownPath) cls.push('active'); else if (c.path === here) cls.push('here');
    if (depth) cls.push('sub');
    if (it && it.state === 'fail') cls.push('fail');
    return `<div class="${cls.join(' ')}" data-path="${esc(c.path)}"${c.path === fromPath() ? ' data-from="true"' : ''} data-state="${esc(it ? it.state : '')}" data-step="${esc(st.word)}" draggable="${by === 'groups' && c.kind !== 'review'}" tabindex="-1" role="treeitem" title="${esc(tip)}">`
      + (it ? shellutil.dotHTML(it.state === 'wait' && st.tone === 'idle' ? 'idle' : it.state) : dot(c.status))
      + `<span class="wn-name wclip ${KEY.test(c.name) ? 'wclip-whole' : 'wclip-gone'}">${esc(c.name)}</span>`
      + (stack ? `<span class="wn-stack${stack.name ? ' on' : ''}" data-act="stack" title="${esc(stack.name ? `${stack.name}: switch` : 'Switch')} to the ticket's space or a group of its stack"><span class="wn-stack-w">${esc(stack.name || 'Stack')} </span>▾</span>` : '')
      + `<span class="wn-step" data-mo>${J.stepHTML(J.restStep(st, it))}</span>`
      + `<button class="wn-close" data-act="close" title="Close (middle-click): its sessions keep running" aria-label="Close ${esc(c.name)}">${ICON_CLOSE}</button>`
      + '</div>';
  }

  // The spaces being made (pendingspaceutil, from their jobs' records): a row each above the
  // workspaces, its spinner turning until the inventory has the space's own row. A failed one stays,
  // "Not made", with Retry where its record offers it, and a stopped one, until its ✕ (or the bell's)
  // forgets it. A click brings its dialog back (CB.jobs.open). The filter narrows them as the rows.
  const makingRows = () => {
    const A = CB.activity;
    if (!A || typeof pendingspaceutil === 'undefined') return [];
    return pendingspaceutil.rows(A.of ? A.of({ kind: 'job' }) : A.all(), CB.inventory ? CB.inventory.all() : []);
  };
  function makingHTML(m) {
    const ended = m.state !== 'running', said = `${m.name}: ${m.words}`;
    const mark = ended ? shellutil.dotHTML(m.state === 'failed' ? 'fail' : 'idle') : '<span class="ld-spin" aria-hidden="true"></span>';
    return `<div class="wn-row wn-mrow" data-act="job-open" data-job="${esc(m.id)}" data-state="${m.state}" role="button" tabindex="0"${ended ? '' : ' data-spins'} aria-label="${esc(said)}" title="${esc(m.tip || said)}">`
      + mark + `<span class="wn-name wclip">${esc(m.name)}</span><span class="wn-step">${esc(m.words)}</span>`
      + (m.retry ? '<button class="wn-mretry" data-act="job-retry" title="Try again">Retry</button>' : '')
      // ✕ keeps its place while it is being made, off (w127b)
      + `<button class="wn-close" data-act="job-forget"${ended ? ' title="Forget it: it leaves the bell too"' : ' disabled title="Still being made: forget it once it ends"'} aria-label="Forget ${esc(m.name)}">${ICON_CLOSE}</button>`
      + '</div>';
  }
  function renderMaking() {
    const q = text.toLowerCase();
    const html = makingRows().filter(m => !q || m.name.toLowerCase().includes(q)).map(makingHTML).join('');
    if (html === lastMaking) return;
    const f = document.activeElement && making.contains(document.activeElement) ? document.activeElement.closest('[data-job]') : null;
    lastMaking = html;
    making.innerHTML = html;
    making.classList.toggle('hidden', !html);
    if (f) { const n = making.querySelector(`[data-job="${CSS.escape(f.dataset.job)}"]`); if (n) n.focus({ preventScroll: true }); }
  }
  making.addEventListener('keydown', e => {
    const row = e.target.closest && e.target.closest('.wn-mrow');
    if (!row || e.target !== row) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (CB.jobs) CB.jobs.open(row.dataset.job); }
    else if (e.key === 'Delete' && row.dataset.state !== 'running') { e.preventDefault(); if (CB.activity) CB.activity.forget([row.dataset.job]); }
  });

  // countHTML is a head's count of rows, of how many while a filter hides some.
  const countHTML = s => `<span class="wn-scount" title="${s.all} workspace${s.all === 1 ? '' : 's'}">${s.cards.length === s.all ? s.all : `${s.cards.length}/${s.all}`}</span>`;

  function treeHTML(cards) {
    const groups = CB.ws.groups.list();
    const secs = U.sections(cards, groups, shut, text, { placeOf });
    if (!secs.length) return '';
    const here = CB.ws.current(), shownPath = CB.ws.shown();
    return secs.map(s => {
      const g = !!s.group;
      const headHTML = `<div class="wn-shead${s.shut ? ' shut' : ''}" data-sec="${esc(s.id)}" tabindex="-1" role="treeitem" aria-expanded="${!s.shut}"${g ? ` draggable="true" data-gc="${s.color}" title="${esc(MOVE_TIP)}"` : ' title="In no group of yours: New group above makes one, then drag workspaces in"'}>`
        + `<span class="wn-caret">${ICON_CARET}</span>${g ? '<span class="wn-swatch"></span>' : ''}<span class="wn-sname wclip">${esc(s.name)}</span>`
        + '<span class="spacer"></span>'
        + (g ? `<button class="wn-smore" data-act="group-menu" title="Rename, recolour, delete">${ICON_MORE}</button>` : '')
        + countHTML(s)
        + '</div>';
      const closed = g && !text ? s.group.paths.filter(p => (CB.ws.askSpace(p) || {}).kind !== 'review').length - s.all : 0; // its review spaces show by author
      const empty = !g ? 'Every open workspace is in a group' : closed ? `${closed} closed: ⋯ › Open All` : 'Drag workspaces here';
      const rows = s.shut ? '' : s.cards.length ? s.cards.map(c => rowHTML(c, here, shownPath)).join('') : `<div class="wn-erow">${empty}</div>`;
      return `<div class="wn-sec${g ? '' : ' loose'}" data-sec="${esc(s.id)}"${g ? ` data-gc="${s.color}"` : ''}>${headHTML}<div class="wn-rows" role="group" data-mo>${rows}</div></div>`;
    }).join('');
  }

  // epicTreeHTML is the Tree by Jira epic: a section per epic, its head the epic's key and summary,
  // its tint, how many of its children are done; then No epic and Other. A sub-task's row is indented
  // under its story's, or under a head naming the story when the story has no open workspace.
  // headSum sums a head's section up, as the rail's labels do (railfoldutil.summary): its name, its
  // workspaces and how many need you.
  const headSum = (s, name) => railfoldutil.summary(s.items.filter(i => i.card).map(i => invItem(i.card.path)).filter(Boolean).map(i => ({ tone: wsjumputil.stepOf(i).tone })), name);

  function epicTreeHTML(cards) {
    const secs = epicSecs(cards, shut, text);
    if (!secs.length) return '';
    const here = CB.ws.current(), shownPath = CB.ws.shown();
    return secs.map(s => {
      const e = s.epic;
      const tip = [headSum(s, e ? `Epic ${e.key}${e.summary ? `: ${e.summary}` : ''}` : s.name), ...(e ? [e.status, e.progress && e.progress.tip, MOVE_TIP]
        : [s.id === U.NO_EPIC ? 'Tickets in no epic' : 'Workspaces of no Jira ticket: no-ticket items, tasks, ask spaces, folders'])].filter(Boolean).join('\n');
      const headHTML = `<div class="wn-shead${s.shut ? ' shut' : ''}" data-sec="${esc(s.id)}" tabindex="-1" role="treeitem" aria-expanded="${!s.shut}"${e ? ' draggable="true"' : ''} aria-label="${esc(tip)}" title="${esc(tip)}">`
        + `<span class="wn-caret">${ICON_CARET}</span>${e ? '<span class="wn-swatch"></span>' : ''}`
        + (e && s.title ? `<span class="wn-sname wclip">${esc(s.title)}</span><span class="wn-skey">${esc(U.numberOf(e.key) || e.key)}</span>` : `<span class="wn-sname wclip">${esc(s.name)}</span>`)
        + '<span class="spacer"></span>'
        + (e && e.progress ? `<span class="wn-sprog" title="${esc(e.progress.tip)}"><i><b style="width:${e.progress.pct}%"></b></i>${esc(e.progress.text)}</span>` : '')
        + countHTML(s)
        + (e ? `<button class="wn-smore" data-act="epic-menu" title="Details, Open in Jira">${ICON_MORE}</button>` : '')
        + '</div>';
      const rows = s.shut ? '' : s.items.map(i => (i.card ? rowHTML(i.card, here, shownPath, i.depth) : parentHTML(i.parent))).join('');
      return `<div class="wn-sec${e ? ' epic' : ' loose'}" data-sec="${esc(s.id)}"${e ? ` style="--gc: ${esc(U.spineColor({ kind: 'epic', key: e.key }))}"` : ''}>${headHTML}<div class="wn-rows" role="group" data-mo>${rows}</div></div>`;
    }).join('');
  }

  // authorTreeHTML is the review spaces' sections, by the author of their PRs, under a Reviews line
  // when they follow the work (lead): an author's head names them, their login beside a name, and
  // counts their spaces and who needs you.
  function authorTreeHTML(cards, lead) {
    const secs = U.authorSections(cards, shut, text, { placeOf });
    if (!secs.length) return '';
    const here = CB.ws.current(), shownPath = CB.ws.shown();
    return (lead ? '<div class="wn-divider" role="presentation">Reviews</div>' : '') + secs.map(s => {
      const tip = s.author ? `Review spaces of ${s.author.name}${s.title ? ` (${s.title})` : ''}: the author of most of each one's PRs` : 'Review spaces whose PRs name no author';
      const headHTML = `<div class="wn-shead${s.shut ? ' shut' : ''}" data-sec="${esc(s.id)}" tabindex="-1" role="treeitem" aria-expanded="${!s.shut}" title="${esc(tip)}">`
        + `<span class="wn-caret">${ICON_CARET}</span><span class="wn-sname wclip">${esc(s.name)}</span>`
        + (s.title ? `<span class="wn-skey">${esc(s.title)}</span>` : '')
        + '<span class="spacer"></span>'
        + `<button class="wn-smore" data-act="author-menu" title="Close all">${ICON_MORE}</button>`
        + countHTML(s)
        + '</div>';
      const rows = s.shut ? '' : s.cards.map(c => rowHTML(c, here, shownPath)).join('');
      return `<div class="wn-sec author" data-sec="${esc(s.id)}">${headHTML}<div class="wn-rows" role="group" data-mo>${rows}</div></div>`;
    }).join('');
  }

  // parentHTML is the head of the sub-tasks of a story with no open workspace; a click shows its details.
  const parentHTML = p => `<div class="wn-prow" data-key="${esc(p.key)}" title="${esc(`${p.type || 'Parent'} ${p.key}${p.summary ? `: ${p.summary}` : ''}\nClick for its details`)}">`
    + `<span class="wn-pkey">${esc(p.key)}</span><span class="wn-psum">${esc(p.summary)}</span></div>`;

  const MAC_KEYS = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const MOVE_TIP = wbutil.keyTip('Drag to reorder (Alt+Up, Alt+Down)');
  const NO_OPEN = 'No open workspaces: the + above opens one, or starts a ticket session';
  const NO_REVIEWS = 'No open review spaces: Start Review on a card of the Review board opens one';
  const emptyHTML = t => `<div class="wn-empty">${esc(t)}</div>`;

  // rowCards are the cards of the rows outside the folds, in the order the keys walk
  const rowCards = () => treeCards().filter(c => !rests(c.path) && !isHidden(c.path));

  // epicSecs are the Tree's sections by epic, in the order the user put the epics in.
  const epicSecs = (cards, shutNow, textNow) => U.epicSections(cards, CB.ws.dashData(), shutNow, textNow, { rank: CB.ws.epicOrder(), placeOf });

  // ---- acting

  const saveShut = () => store.set(STORE_SHUT, [...shut]);
  function fold(id, close) {
    if (id === PARKED || id === QUIET || id === HIDDEN) { if (close) shut.delete(id + ':open'); else shut.add(id + ':open'); saveShut(); render(); return; }
    if (close) shut.add(id); else shut.delete(id);
    saveShut(); render();
  }

  // fromPath is the workspace a top view was opened over (the way back, CB.shell.tabs.backTarget):
  // its row keeps a quiet neutral ring (data-from), as its rail avatar does, and opening it goes back
  // as Esc and ⌘[ do.
  const fromPath = () => { const t = CB.shell && CB.shell.tabs; return t && t.current() && !t.backView() ? t.backTarget() || '' : ''; };
  const openPath = path => {
    if (!path) return;
    if (path === fromPath()) { CB.shell.tabs.back(); return; }
    if (CB.inventory) CB.inventory.activate(path); else if (CB.ws) CB.ws.open(path);
  };

  // showGroup lists a group's hidden workspaces again, before Open All opens them.
  function showGroup(id) {
    const g = CB.ws.groups.list().find(x => x.id === id);
    if (g && CB.inventory) for (const p of g.paths) if (isHidden(p)) CB.inventory.hide(p, false);
  }

  // closePath closes a workspace, as closing its tab does: its sessions keep running. The keyboard
  // goes to the row that takes its place.
  function closePath(path) {
    if (!CB.ws || !path) return;
    const items = [...body.querySelectorAll('.wn-row')].map(r => r.dataset.path), i = items.indexOf(path);
    const next = items[i + 1] || items[i - 1] || null;
    const had = document.activeElement && body.contains(document.activeElement);
    const it = invItem(path);
    if (it && it.kind !== 'project' && CB.inventory.hide) CB.inventory.hide(path, true);
    CB.ws.close(path);
    render();
    if (had) { const n = next && body.querySelector(`.wn-row[data-path="${CSS.escape(next)}"]`); (n || input).focus({ preventScroll: true }); }
  }

  // rowMenu is a workspace's right-click menu: the one its rail avatar and its header's ⋯ have (Z4-09).
  const rowMenu = node => CB.shell.menus.open('item', node, node.dataset.path);


  // deleteGroup deletes group g, its workspaces left ungrouped; the toast's Undo puts it back as it was (Z4-12).
  function deleteGroup(g) {
    const was = CB.ws.groups.list();
    CB.ws.groups.remove(g.id);
    CB.notify.undo({ text: `Deleted group ${g.name}`, undone: `Group ${g.name} is back`, undo: () => CB.ws.groups.restore(was) });
  }

  // groupMenu is a group's menu, from its ⋯, a right-click on its head or on its rail label.
  function groupMenu(id, anchor) {
    const g = CB.ws.groups.list().find(x => x.id === id);
    if (!g) return;
    showMenu(anchor, [
      { html: '<span class="mcheck"></span><span>Rename…</span>', action: () => { CB.ws.groups.edit(id); } },
      { html: '<span class="mcheck"></span><span>Colour</span><span class="mkey mmore">▸</span>', action: () => { CB.ws.groups.colourMenu(id, anchor); return true; } },
      ...moveItems(id),
      'sep',
      { html: '<span class="mcheck"></span><span>Open all</span>', title: 'Open every workspace of the group, those closed too', action: () => { showGroup(id); CB.ws.groups.openAll(id); } },
      { html: '<span class="mcheck"></span><span>Close all</span>', title: 'Close the group\'s workspaces; their sessions keep running, the group stays', action: () => { CB.ws.groups.closeTabs(id); } },
      'sep',
      { html: '<span class="mcheck"></span><span>Delete group</span>', title: 'Its workspaces stay, ungrouped', action: () => deleteGroup(g) },
    ]);
  }

  // epicKey is the Jira key of an epic section's id, '' for No epic, Other and the groups.
  const epicKey = id => (by === 'epic' && id && id.startsWith('e:') && id !== U.NO_EPIC && id !== U.OTHER ? id.slice(2) : '');

  const showDetails = key => { if (!key || !CB.dash) return; CB.ws.showDashboard(); CB.dash.details(key); };

  // epicMenu is an epic section's menu, from its ⋯ or a right-click on its head.
  function epicMenu(id, anchor) {
    const key = epicKey(id), e = key && (epicSecs(rowCards()).find(s => s.id === id) || {}).epic;
    if (!e) return;
    const paths = [...body.querySelectorAll(`.wn-sec[data-sec="${CSS.escape(id)}"] .wn-row`)].map(r => r.dataset.path);
    showMenu(anchor, [
      { html: '<span class="mcheck"></span><span>Details…</span>', title: `The epic's details and children, over the board`, action: () => showDetails(key) },
      ...(e.url ? [{ html: '<span class="mcheck"></span><span>Open in Jira</span>', action: () => { window.open(e.url, '_blank', 'noopener'); } }] : []),
      ...moveItems(id),
      'sep', paths.length ? { html: '<span class="mcheck"></span><span>Close all</span>', title: 'Close the epic\'s workspaces; their sessions keep running', action: () => { for (const p of paths) CB.ws.close(p); render(); } } : offRow('Close all', 'None of its workspaces is open'),
    ]);
  }

  const isAuthorSec = id => typeof id === 'string' && id.startsWith('a:');

  // authorMenu is an author section's menu, from its ⋯ or a right-click on its head.
  function authorMenu(id, anchor) {
    const paths = [...body.querySelectorAll(`.wn-sec[data-sec="${CSS.escape(id)}"] .wn-row`)].map(r => r.dataset.path);
    if (!paths.length) return;
    showMenu(anchor, [{ html: '<span class="mcheck"></span><span>Close all</span>', title: 'Close the author\'s review spaces; their sessions keep running', action: () => { for (const p of paths) CB.ws.close(p); render(); } }]);
  }

  // ---- reordering the sections: the groups by groups, the epics by epic

  // movable are the ids of the sections that can be put in order, as they show: the groups, or the
  // epics with an open workspace; Ungrouped, No epic and Other stay last.
  const movable = () => (by === 'epic' ? epicSecs(rowCards()).filter(s => s.epic).map(s => s.id) : CB.ws.groups.list().map(g => g.id));

  // moveSection puts section id at index among the other movable ones.
  function moveSection(id, index) {
    if (by === 'epic') CB.ws.moveEpic(id, index, movable());
    else CB.ws.groups.move(id, index);
  }

  // stepSection moves section id one place up (d -1) or down (d 1), keeping the keyboard on its head.
  function stepSection(id, d) {
    const ids = movable(), i = ids.indexOf(id), j = i + d;
    if (i < 0 || j < 0 || j >= ids.length) return;
    moveSection(id, j);
  }

  // moveItems are a section's Move Up and Move Down, those that can move it.
  const offRow = (label, why) => ({ html: `<span class="mcheck"></span><span>${esc(label)}</span><span class="msub">${esc(why)}</span>`, title: why, disabled: true });
  function moveItems(id) {
    const ids = movable(), i = ids.indexOf(id), out = [];
    // a section that moves keeps both rows, the one at its end off, why its second line (w127b)
    if (i < 0) return [];
    out.push(i > 0 ? { html: '<span class="mcheck"></span><span>Move up</span><span class="mkey">' + wbutil.keyLabel('Alt+Up', MAC_KEYS) + '</span>', action: () => stepSection(id, -1) } : offRow('Move up', 'Already first'));
    out.push(i < ids.length - 1 ? { html: '<span class="mcheck"></span><span>Move down</span><span class="mkey">' + wbutil.keyLabel('Alt+Down', MAC_KEYS) + '</span>', action: () => stepSection(id, 1) } : offRow('Move down', 'Already last'));
    return ['sep', ...out];
  }

  const sectionMenu = (id, anchor) => (isAuthorSec(id) ? authorMenu(id, anchor) : by === 'epic' ? epicMenu(id, anchor) : groupMenu(id, anchor));

  // byMenu picks what the sections are, the user's groups or Jira's epics, for the Tabs and the Grid
  // too (CB.ws.setGroupBy).
  function byMenu(anchor) {
    showMenu(anchor, Object.entries(BY).map(([id, b]) => ({
      html: `<span class="mcheck">${id === by ? '✓' : ''}</span><span>${esc(b.name)}</span><span class="msub">${esc(b.sub)}</span>`,
      action: () => { setBy(id); },
    })));
  }

  const setBy = v => { if (CB.ws) CB.ws.setGroupBy(v); };

  function newGroup() {
    CB.ws.groups.edit(null, []).then(id => { if (id) { shut.delete(id); saveShut(); render(); } });
  }

  // renderRail draws the folded pane's rail with CB.rail (rail.js) once it loaded; until then the
  // rail keeps its own buttons.
  function renderRail() {
    const host = $('.wn-rail', el);
    if (!host || !CB.rail || typeof CB.rail.render !== 'function') return;
    // drawn there already: once more with the other views this frame (CB.draws), not now as well
    if (CB.rail.drawn && CB.rail.drawn(host)) CB.rail.mark();
    else CB.rail.render(host);
  }

  // setFolded folds the pane to its rail, or unfolds it, kept for the next page unless transient
  // (the panes folding it for room, which is not the user's choice).
  function setFolded(v, transient = false) {
    folded = !!v;
    if (!transient) store.set(STORE_FOLD, folded);
    layout();
    if (!folded) { lastBody = ''; render(); }
  }

  // layout shows the pane while the Tree is picked, at its width or folded.
  function layout() {
    const show = on();
    el.classList.toggle('hidden', !show);
    el.classList.toggle('folded', show && isFolded());
    el.classList.toggle('one', show && one());
    el.style.width = show && !isFolded() ? widthOf(store.get(STORE_W, WIDTH)) + 'px' : '';
    lastBadge = ''; lastBody = '';
    if (!show || isFolded()) stale = true;
    if (show) render(); else if (CB.oneTree) CB.oneTree.park();
  }

  el.addEventListener('click', e => {
    const a = e.target.closest('[data-act]');
    if (!a || !el.contains(a) || a.disabled) return;
    switch (a.dataset.act) {
      case 'new-group': newGroup(); break;
      case 'add': CB.ws.addMenu(a); break;
      case 'settings': if (CB.settings) CB.settings.open(); break;
      case 'fold': setFolded(!folded); break;
      case 'dash': CB.shell.home.show('tree'); break;
      case 'group-menu': groupMenu(a.closest('[data-sec]').dataset.sec, a); break;
      case 'epic-menu': epicMenu(a.closest('[data-sec]').dataset.sec, a); break;
      case 'author-menu': authorMenu(a.closest('[data-sec]').dataset.sec, a); break;
      case 'scope': CB.ws.setScope(a.dataset.scope); break;
      case 'chip':
        if (a.dataset.chip === U.REVIEWS_CHIP) { CB.ws.setScope(scope() === 'reviews' ? 'all' : 'reviews'); break; }
        chip = chip === a.dataset.chip ? 'all' : U.chipId(a.dataset.chip);
        lastBody = '';
        render();
        break;
      case 'chips': filtersOn = !filtersOn; render(); if (filtersOn) input.focus({ preventScroll: true }); break;
      case 'strip': { const b = document.querySelector('#toolstrip ' + a.dataset.strip); if (b) b.click(); break; }
      case 'by': byMenu(a); break;
      case 'close': { const row = a.closest('.wn-row'); if (row) closePath(row.dataset.path); break; }
      case 'job-open': if (CB.jobs) CB.jobs.open(a.dataset.job); break;
      case 'job-retry': if (CB.activity) CB.activity.retry(a.closest('[data-job]').dataset.job); break;
      case 'job-forget': if (CB.activity) CB.activity.forget([a.closest('[data-job]').dataset.job]); break;
      case 'stack': {
        // the menu of the row's workspace, below its chip where it stood: the workspace switches
        // only when a row of the menu is picked (Z4-05), and the Tree drawing again meanwhile takes
        // no anchor away
        const row = a.closest('.wn-row');
        if (!row) break;
        const at = a.getBoundingClientRect();
        if (!CB.ws.isOpen(row.dataset.path)) openPath(row.dataset.path);
        CB.ws.stackMenu(row.dataset.path, at);
        break;
      }
    }
  });
  dashRow.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); CB.shell.home.show('tree'); } });

  body.addEventListener('click', e => {
    if (e.target.closest('[data-act]')) return;
    const sh = e.target.closest('.wn-shead');
    if (sh) { fold(sh.dataset.sec, !sh.classList.contains('shut')); return; }
    const pr = e.target.closest('.wn-prow');
    if (pr) { showDetails(pr.dataset.key); return; }
    const r = e.target.closest('.wn-row');
    if (r) openPath(r.dataset.path);
  });
  body.addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest('.wn-row')) e.preventDefault(); }); // no autoscroll
  body.addEventListener('auxclick', e => {
    const r = e.button === 1 && e.target.closest('.wn-row');
    if (r) { e.preventDefault(); closePath(r.dataset.path); }
  });
  body.addEventListener('dblclick', e => {
    const name = e.target.closest('.wn-sname'), sh = name && name.closest('.wn-shead');
    if (sh && sh.dataset.sec && by === 'groups' && !isAuthorSec(sh.dataset.sec)) { e.preventDefault(); CB.ws.groups.edit(sh.dataset.sec); }
  });
  body.addEventListener('contextmenu', e => {
    const r = e.target.closest('.wn-row');
    if (r) { e.preventDefault(); rowMenu(r); return; }
    const sh = e.target.closest('.wn-shead');
    if (sh && sh.dataset.sec) { e.preventDefault(); sectionMenu(sh.dataset.sec, sh); }
  });

  input.addEventListener('input', () => { text = input.value; render(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape' && input.value) { e.preventDefault(); e.stopPropagation(); input.value = ''; text = ''; render(); }
    else if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.isComposing)) {
      const first = body.querySelector('.wn-row, .wn-shead');
      if (!first) return;
      e.preventDefault();
      if (e.key === 'Enter' && first.dataset.path) openPath(first.dataset.path); else first.focus();
    }
  });

  // The keyboard: / to the filter; Up and Down step through the heads and rows, Left folds (or goes
  // to the head), Right unfolds, Enter opens or folds.
  el.addEventListener('keydown', e => {
    if (document.querySelector('.modal')) return;
    if (e.key === '/' && e.target !== input) { e.preventDefault(); if (one() && !filtersOn) { filtersOn = true; render(); } input.focus(); input.select(); return; }
    const at = e.target.closest && e.target.closest('.wn-row, .wn-shead');
    if (!at || !body.contains(at)) return;
    const items = [...body.querySelectorAll('.wn-row, .wn-shead')];
    const i = items.indexOf(at);
    const go = j => { const n = items[Math.max(0, Math.min(items.length - 1, j))]; if (n) { n.focus(); n.scrollIntoView({ block: 'nearest' }); } };
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      if (at.classList.contains('wn-shead')) stepSection(at.dataset.sec, e.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); if (at.dataset.path) openPath(at.dataset.path); else fold(at.dataset.sec, !at.classList.contains('shut')); return; }
    if (e.key === 'Delete' && at.dataset.path) { e.preventDefault(); closePath(at.dataset.path); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (i === 0) input.focus(); else go(i - 1); }
    else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (at.classList.contains('wn-shead')) { if (!at.classList.contains('shut')) fold(at.dataset.sec, true); }
      else { const h = at.closest('.wn-sec').querySelector('.wn-shead'); if (h) h.focus(); }
    } else if (e.key === 'ArrowRight' && at.classList.contains('wn-shead') && at.classList.contains('shut')) { e.preventDefault(); fold(at.dataset.sec, false); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); if (at.dataset.path) rowMenu(at); else if (at.dataset.sec) sectionMenu(at.dataset.sec, at); }
  });

  // ---- dragging: a workspace onto a group (its head or a row, which it goes before) or Ungrouped; a
  // group's or an epic's head before or after another's (sectionSpot).

  const clearDrop = () => { for (const n of body.querySelectorAll('.drop, .drop-before, .drop-after')) n.classList.remove('drop', 'drop-before', 'drop-after'); };
  const secEl = id => body.querySelector(`.wn-sec[data-sec="${CSS.escape(id)}"]`);

  // sectionSpot is where a dragged section lands over section node sec at the pointer's y: before
  // it over the top half of its head, else after it; over Ungrouped, No epic or Other, after the
  // last one that moves. {index} among the others, {mark}: the node and the side its line shows on,
  // null when it lands where it is.
  function sectionSpot(sec, y) {
    const id = dragging.sec, ids = movable(), from = ids.indexOf(id), others = ids.filter(x => x !== id);
    if (from < 0) return null;
    const i = others.indexOf(sec.dataset.sec), head = sec.querySelector('.wn-shead');
    let index = others.length;
    if (sec.dataset.sec === id) index = from;
    else if (i >= 0) { const r = head.getBoundingClientRect(); index = i + (y < r.top + r.height / 2 ? 0 : 1); }
    if (index === from) return { index, mark: null };
    const at = index < others.length ? secEl(others[index]) : secEl(others[others.length - 1]);
    return { index, mark: at && { node: at, cls: index < others.length ? 'drop-before' : 'drop-after' } };
  }

  body.addEventListener('dragstart', e => {
    const row = e.target.closest('.wn-row[draggable="true"]'), sh = e.target.closest('.wn-shead[draggable="true"]');
    if (row) dragging = { path: row.dataset.path };
    else if (sh) dragging = { sec: sh.dataset.sec };
    else { e.preventDefault(); return; }
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragging.path || dragging.sec);
    (row || sh).classList.add('dragging');
  });
  body.addEventListener('dragover', e => {
    if (!dragging) return;
    const sec = e.target.closest('.wn-sec');
    if (!sec || sec.classList.contains('parked') || (dragging.path && sec.classList.contains('author'))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearDrop();
    if (dragging.sec) {
      const spot = sectionSpot(sec, e.clientY);
      if (spot && spot.mark) spot.mark.node.classList.add(spot.mark.cls);
      return;
    }
    const row = e.target.closest('.wn-row');
    if (row && row.dataset.path !== dragging.path && sec.dataset.sec) row.classList.add('drop-before');
    else sec.classList.add('drop');
  });
  body.addEventListener('dragleave', e => { if (!body.contains(e.relatedTarget)) clearDrop(); });
  body.addEventListener('drop', e => {
    const d = dragging, sec = e.target.closest('.wn-sec');
    if (!d || !sec || sec.classList.contains('parked') || (d.path && sec.classList.contains('author'))) { clearDrop(); return; }
    e.preventDefault();
    const id = sec.dataset.sec;
    if (d.sec) {
      const spot = sectionSpot(sec, e.clientY);
      clearDrop();
      if (spot && spot.mark) moveSection(d.sec, spot.index);
      return;
    }
    clearDrop();
    if (!id) CB.ws.groups.unassign([d.path]);
    else {
      const row = e.target.closest('.wn-row');
      CB.ws.groups.assign(id, [d.path], row && row.dataset.path !== d.path ? row.dataset.path : null);
      if (shut.has(id)) fold(id, false);
    }
  });
  body.addEventListener('dragend', () => { dragging = null; clearDrop(); lastBody = ''; render(); });

  // ---- resizing: the right edge; a double-click gives back the width it starts with

  drag($('.wn-resize', el), (dx, start) => {
    const w = widthOf(start + dx);
    el.style.width = w + 'px';
    store.set(STORE_W, w);
  }, () => el.offsetWidth, 'x');
  $('.wn-resize', el).addEventListener('dblclick', () => { store.set(STORE_W, WIDTH); layout(); });
  addEventListener('resize', () => { if (on() && !isFolded()) el.style.width = widthOf(store.get(STORE_W, WIDTH)) + 'px'; });

  // ---- following the app

  function tick() {
    clearTimeout(tickTimer);
    if (!on() || document.hidden) return;
    tickTimer = setTimeout(() => { render(); tick(); }, TICK);
  }

  // events mark the Tree, drawn once a frame (CB.draws, perf r33)
  const view = CB.draws ? CB.draws.surface('wstree', () => render()) : { mark: () => render() };
  for (const ev of ['dashboard', 'projects', 'ws-groups', 'askspaces', 'changes', 'workspace', 'dash', 'inventory', 'asks', 'tab']) CB.on(ev, view.mark);
  document.addEventListener('cb:activity', view.mark); // a space being made comes, ends or goes (the rail with it: render marks it)
  CB.on('ws-nav', () => { layout(); tick(); });
  CB.on('ws-groupby', d => { by = d && d.by === 'epic' ? 'epic' : 'groups'; lastBody = ''; render(); });
  CB.on('ws-epics', () => render());
  CB.on('ws-scope', () => { lastBody = ''; render(); });
  document.addEventListener('visibilitychange', () => { if (on() && !document.hidden) { render(); tick(); } });
  addEventListener('storage', e => { if (e.key === 'cb.' + STORE_FOLD && on()) { folded = store.get(STORE_FOLD, true) === true; layout(); } });

  layout(); tick();

  CB.wsTree = {
    // groupMenu shows group id's menu below anchor: Rename, Colour, Move, Open All, Close All, Delete
    groupMenu: (id, anchor) => groupMenu(id, anchor),
    // order is the paths of the Tree's rows in the tab picked, every section unfolded, unfiltered
    order() {
      return U.treeOrder(rowCards(), { by, groups: CB.ws.groups.list(), dash: CB.ws.dashData(), rank: CB.ws.epicOrder(), scope: scope(), placeOf });
    },
    // chip is the who-acts chip picked; setChip picks another (overviewutil.MAP_CHIPS)
    chip: () => chip,
    setChip(id) { chip = U.chipId(id); lastBody = ''; render(); },
    // folded reports whether the pane is folded to its rail; toggle folds or unfolds it, focusing the
    // filter once unfolded
    folded: () => isFolded(),
    toggle({ transient = false } = {}) {
      if (!on() || one()) return;
      setFolded(!folded, transient);
      if (!folded && !transient) input.focus({ preventScroll: true });
    },
  };
})();
