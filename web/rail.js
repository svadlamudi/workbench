'use strict';
// rail.js: the rail, the folded Tree (ws.nav 'tree' with ws.navShut), on every view. The anvil on top
// (the app's mark is the Home entry, CB.shell.home, with Home's badge; resting on it lists the
// top views, anvilcard.js), the search icon under it (⌘K), the + tile (the New menu, beside it),
// then the Tree's sections in the Tree's order (overviewutil.railGroups over the same inventory
// items: your groups then Ungrouped, or each epic then No epic and Other; then Reviews), then
// Parked, a section like the others with its avatars dimmed, and a foot that stays put: the gear
// (Settings) and the button that expands to the Tree. Every tile (the anvil, the + and the
// avatars) is one size, --rail-tile in nav.css, which grows with the text size.
// A group is a spine by default: a rotated label beside its avatars with a 1px line exactly as tall
// as its tiles, the fold tile included, one neutral on every section; the label grows with the group
// (an epic's number alone for one or two avatars, then its short name). Settings › Rail labels
// (ui.railLabels) puts a two-line label over each group instead. A label sums its group up in a plain
// title and its aria-label (railfoldutil.summary: its name, workspaces, how many need you); a click
// on it, Enter or Space folds the group or opens it again, and the rail keeps either choice
// (ui.railShut, ui.railOpen). An avatar shows its ticket's or PR's number, or two letters that mean
// something (wsgrouputil.avatarLabels), its state's ring, one orange badge and a green ✓, a
// badge on the tile's top-right corner point, off its label.
// Sections fold only when the rail lacks the room for all of them open (railfoldutil.folds over the
// scroller's real height): the least relevant first, until the rest fit; the group you are in, the
// ones you opened and pinned groups stay open, the ones you folded stay folded, and Parked is
// folded until you open it. A folded group keeps a face (railfoldutil.js): avatars chosen by need
// and recency (the open workspace always, then the ones that need you, then the most recently used,
// CB.ws.recentAll, then the ones at work; three, or Settings › Layout › Avatars in a folded section,
// ui.railFoldShow) and drawn in the section's own order, so switching between two of them moves
// nothing, each with
// its own badge, and under them a tile with a dot for each workspace it hides, in its state's colour
// (Settings › Layout › Folded sections, ui.railFold: Dots, Count, Pill, or Idle only, where the ones
// that need you, work, failed or are blocked stay out). The selected avatar's border is the
// selection's one mark. The tile's aria-label counts the hidden ones, and resting on it shows them
// in a card (foldcard.js); a click on it or on the label unfolds.
// A section draws in ticket order (wsgrouputil.steady), a group of yours in its own order. With
// Settings › Layout › Arrange avatars by hand (ui.railByHand, off by default) an avatar drags to
// another place in its open section (a line shows where; a group keeps the order itself, another
// section in ui.railOrder, which is kept while the setting is off) and the item menu has Move up and
// Move down, never in a folded section. Avatars drag into another group either way; a right-click
// gives the item menu; hover (or Space on a focused avatar) shows the
// preview (railpreview.js); Enter opens. The buttons' names show in the popover; a label says its
// summary in a plain title.
(() => {
  const CB = window.CB;
  const U = shellutil;
  const O = overviewutil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SLOT = 50, CHROME = 232, AVATAR = 40, SCROLL_PAD = 16, TIP_DELAY = 350, MEASURED_MAX = 600;
  const LABELS = 'ui.railLabels', SHUT = 'ui.railShut', OPEN = 'ui.railOpen', ORDER = 'ui.railOrder', FOLD = 'ui.railFold', SHOW = 'ui.railFoldShow', BY_HAND = 'ui.railByHand';
  const byHand = () => !!(CB.prefs && CB.prefs.get(BY_HAND, false) === true);
  const PARKED = 'parked';
  // rests says a workspace is in the last section, parked by you or resting on its own (steputil.isParked,
  // isQuiet), as the Tree's folds and the Map's areas hold it
  const rests = i => steputil.isParked(i) || steputil.isQuiet(i);
  const G = wsgrouputil, F = railfoldutil;
  const hiddenOf = new Map(); // a folded section's id -> the workspaces its tile stands for (its card, foldcard.js)
  let host = null, lastHTML = '', dragPath = '', fitOverride = 0, tipTimer = 0, lastGroups = [], lastSections = [], lastFolded = new Set();
  const stored = key => { const v = CB.prefs ? CB.prefs.get(key, []) : []; return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; };
  const keep = (key, list) => { if (CB.prefs) CB.prefs.set(key, list); };

  const icon = (name, old) => CB.icon(CB.icons.names().includes(name) ? name : old || name);
  const foldMode = () => F.mode(CB.prefs ? CB.prefs.get(FOLD, 'dots') : 'dots');
  const foldShow = () => F.show(CB.prefs ? CB.prefs.get(SHOW, F.SHOW.def) : F.SHOW.def);
  // showOf is how many avatars each folded section keeps in this drawing: foldShow, or fewer when
  // even with every section folded the rail lacks the room.
  let showOf = new Map();
  const canFold = g => F.foldable(g.items, foldMode() === 'idle' ? 1 : foldShow());
  const labelMode = () => (CB.prefs && CB.prefs.get(LABELS, 'spine') === 'two' ? 'two' : 'spine');

  // Every surface reads an item's avatar label from item.initials: the inventory gets the labels
  // the rail's rules give (a number, or two meaningful letters; never a made-up suffix).
  const labelsOf = new WeakMap();
  CB.inventory.addEnricher('nav-avatar-labels', (it, ctx) => {
    if (!labelsOf.has(ctx)) labelsOf.set(ctx, wsgrouputil.avatarLabels((ctx.cards || []).filter(c => c.kind !== 'project' || c.tab)));
    const labels = labelsOf.get(ctx);
    if (!labels.has(it.path)) {
      const taken = new Set(labels.values());
      const mine = wsgrouputil.avatarLabels([...[...taken].map((l, i) => ({ path: '~' + i, short: l })), it]).get(it.path);
      labels.set(it.path, mine);
    }
    it.initials = labels.get(it.path) || it.initials;
  });

  // groupsOf are the rail's groups of inventory items: the Tree's sections under All, unfiltered.
  function groupsOf(items) {
    const at = new Map(items.map(i => [i.path, i]));
    const ws = CB.ws;
    const groups = O.railGroups(O.navCards(items), { by: ws ? ws.groupBy() : 'groups', groups: ws ? ws.groups.list() : [], dash: ws ? ws.dashData() : null, rank: ws && ws.epicOrder ? ws.epicOrder() : [] });
    const order = byHand() ? stored(ORDER) : [];
    // a group of yours keeps its own order; any other section the places given by hand (only while
    // that setting is on), then a steady order: an avatar's state shows on its badge and ring, never
    // by its place
    const inOrder = g => (g.kind === 'group' ? g.cards.map(c => c.path) : G.ranked(G.steady(g.cards), order));
    return groups.map(g => ({ ...g, group: g.kind === 'group', items: inOrder(g).map(p => at.get(p)).filter(Boolean) })).filter(g => g.items.length);
  }

  // room is the height the sections have, in px: the scroller's own, less its padding.
  // sectionGap is the gap the scroller draws between two sections (nav.css), for the plan's sums
  function sectionGap() {
    const sc = host && host.querySelector('.rail-scroll'), g = sc ? parseFloat(getComputedStyle(sc).rowGap) : NaN;
    return Number.isFinite(g) ? g : F.SECTION_GAP;
  }
  function room() {
    if (fitOverride) return fitOverride * SLOT;
    const sc = host && host.querySelector('.rail-scroll');
    if (sc && sc.clientHeight) return sc.clientHeight - SCROLL_PAD;
    const box = host && host.closest('#wsnav');
    return box && box.clientHeight > CHROME ? box.clientHeight - CHROME : Infinity;
  }

  // keeps is the choice a section holds whatever the room: 'shut' folded by hand (Parked until it
  // is opened), 'open' opened by hand, pinned or holding the current workspace, '' neither.
  function keeps(g, sel, shut, open) {
    if (g.kind === PARKED) return open.has(g.id) ? 'open' : 'shut';
    if (shut.has(g.id)) return 'shut';
    return g.pinned || open.has(g.id) || g.items.some(i => i.path === sel || (lastPath && i.path === lastPath)) ? 'open' : '';
  }

  let sized = null;
  // heightOf reads the height a section's drawing takes on the rail, once per drawing: what
  // folds is settled on the heights as drawn. A rail that does not
  // show measures nothing, and what was measured is forgotten when the window or the type changes.
  // A drawing is kept by what sets its height (heightKey): which avatar is selected and what the
  // tooltips say draw it no taller, so a switch measures nothing new. It is measured in one box kept
  // in the rail (.rail-measure, contain: strict): a drawing put in it lays out that box alone, not
  // the page around it.
  const heights = new Map();
  const heightKey = drawing => drawing.replace(/ (?:aria-current="page"|data-cur="true"|data-from="true")/g, '').replace(/ aria-description="[^"]*"/g, '').replace(/ (?:title|data-tip)="[^"]*"/g, '');
  let measure = null;
  function heightOf(drawing) {
    const rail = host && host.querySelector('.rail');
    if (!rail || !rail.offsetHeight) return undefined;
    const key = heightKey(drawing);
    if (heights.has(key)) return heights.get(key);
    if (heights.size > MEASURED_MAX) heights.clear();
    if (!measure || measure.parentNode !== rail) {
      measure = document.createElement('div');
      measure.className = 'rail-scroll rail-measure';
      measure.setAttribute('aria-hidden', 'true');
      rail.appendChild(measure);
    }
    measure.innerHTML = key;
    const tall = measure.firstElementChild ? measure.firstElementChild.offsetHeight : 0;
    measure.textContent = '';
    if (tall) heights.set(key, tall);
    return tall || undefined;
  }

  // plan settles the sections that fold and the avatars each keeps (railfoldutil.plan): the ones
  // you folded from their label, Parked unless you opened it, and, only when not all fit open, the
  // least relevant of the others.
  function plan(sections, sel, mode) {
    const shut = new Set(stored(SHUT)), open = new Set(stored(OPEN));
    return F.plan(sections.map(g => ({
      id: g.id, entries: g.items.map(entryOf), keep: keeps(g, sel, shut, open),
      rest: g.kind === PARKED, open: heightOf(sectionHTML(g, null, sel, mode)), shutAt: n => heightOf(sectionHTML(g, n, sel, mode)),
    })), room(), { how: foldMode(), sel: sel || lastPath, show: foldShow(), labels: mode, gap: sectionGap() });
  }

  // toggle folds section id, or opens it again; either way the choice is kept.
  function toggle(id) {
    const g = lastSections.find(x => x.id === id);
    const folded = lastFolded.has(id);
    if (g && !folded && !canFold(g)) return;
    keep(SHUT, [...stored(SHUT).filter(x => x !== id), ...(folded || id === PARKED ? [] : [id])]);
    keep(OPEN, [...stored(OPEN).filter(x => x !== id), ...(folded ? [id] : [])]);
    if (CB.hoverCards) CB.hoverCards.closeAll();
    lastHTML = '';
    refresh();
  }

  // lastPath is the workspace a top view was opened over, the one the way back leads to
  // (CB.shell.tabs.backTarget): its section stays open and its avatar keeps a quiet neutral ring
  // (data-from, never the selection's: the anvil or the gear is what is selected then); one click on
  // it goes back as Esc and ⌘[ do.
  let lastPath = '';
  const fromMark = p => (p && p === lastPath ? ' data-from="true" aria-description="Where you came from: Esc goes back"' : '');
  // ringItem draws an item whose step is only watching (tone idle) with the idle ring: the yellow
  // dashed ring is for a step that is blocked.
  const ringItem = i => (i.state === 'wait' && wsjumputil.stepOf(i).tone === 'idle' ? { ...i, state: 'idle' } : i);
  // labelClass is an avatar label's class by its length: four characters sit tighter, longer ones shrink
  const labelClass = n => (n > 4 ? ' av-long' : n === 4 ? ' av-4' : '');
  // railBadge is an avatar's one mark on the rail (the owner's ruling), the selected one's too (r16:
  // its ring is inside the tile, under the badge): by urgency, its asks' orange count, a stopped
  // one's red "!", a working one's blue dot (pulsing slowly), a finished one's tick, and a turn of
  // yours with no ask an orange dot; an idle or blocked one, and the quiet and parked, none.
  function railBadge(i) {
    if (rests(i)) return '';
    const n = +i.askCount || 0, st = ringItem(i).state;
    if (n) return U.badgeHTML(n);
    if (st === 'fail') return '<span class="av-badge av-stop" aria-hidden="true">!</span>';
    if (st === 'work') return '<span class="av-dot" data-dot="work" aria-hidden="true"></span>';
    if (st === 'done') return '<span class="av-done" aria-hidden="true">✓</span>';
    if (st === 'you') return '<span class="av-dot" data-dot="you" aria-hidden="true"></span>';
    return '';
  }
  // stateWords says in words what the badge shows, for the selected avatar too
  const stateWords = i => (+i.askCount > 0 ? `${+i.askCount} ${+i.askCount === 1 ? 'ask' : 'asks'}` : wsjumputil.stepOf(i).word || '');
  // hereMark marks the rail's place you are at: aria-current for a screen reader (a button is not selected),
  // data-cur the styling hook, as the avatars' (shellutil.avatarHTML)
  const hereMark = on => (on ? ' aria-current="page" data-cur="true"' : '');
  const avatar = (i, sel) => U.avatarHTML(ringItem(i), { sel: i.path === sel, size: AVATAR, badge: 0 })
    .replace(/ title="[^"]*"/, '').replace(/ style="--av:[^"]*"/, '')
    .replace('<span class="av-done">✓</span>', '')
    .replace(/<\/span>$/, railBadge(i) + '</span>')
    .replace('<span class="av"', `<span class="av${labelClass(String(i.initials || '').length)}" tabindex="0" role="button"${i.path === sel ? ' aria-current="page"' : ''}${fromMark(i.path)} draggable="true" aria-label="${esc([[i.key || i.name, i.title].filter(Boolean).join(': '), stateWords(i)].filter(Boolean).join(', '))}"`);

  const entryOf = i => ({ path: i.path, tone: wsjumputil.stepOf(i).tone, since: i.since, asks: +i.askCount || 0 });

  // tileHTML is the tile under a folded group's avatars, standing for the workspaces it hides (never
  // the open one: railfoldutil.split shows it). The full count is in its label and in the peek's
  // head, never spelled on the dots.
  function tileHTML(g, hidden, how) {
    const asks = F.asks(hidden), n = hidden.length;
    const head = `data-rail="grp" data-grp="${esc(g.id)}" data-fold="${how}" aria-label="${esc(F.label(hidden, g.name, how))}"`;
    if (how === 'dots') return `<button class="rail-fold" ${head}>${F.dots(hidden).map(t => `<i data-tone="${t}"></i>`).join('')}</button>`;
    if (how === 'count') return `<button class="rail-fold" ${head}>+${n}${asks ? `<b class="rail-fold-asks">${asks > 99 ? '99+' : asks}</b>` : ''}</button>`;
    return `<button class="rail-fold rail-chip" ${head}>+${n}${U.badgeHTML(asks)}</button>`;
  }
  // used is the workspaces shown, the most recently used first (Alt+Tab's order, kept over reloads)
  const used = () => (CB.ws && CB.ws.recentAll ? CB.ws.recentAll() : []);

  // foldedHTML is a folded group's body: the n avatars it keeps, then the tile of the rest.
  function foldedHTML(g, sel, how, n) {
    const at = new Map(g.items.map(i => [i.path, i]));
    const parts = F.split(g.items.map(entryOf), how, sel || lastPath, n, used());
    hiddenOf.set(g.id, parts.hidden.map(e => at.get(e.path)));
    return { n: parts.shown.length + (parts.hidden.length ? 1 : 0), html: parts.shown.map(e => avatar(at.get(e.path), sel)).join('') + (parts.hidden.length ? tileHTML(g, parts.hidden, how) : '') };
  }

  function homeHTML() {
    const home = CB.shell.home, b = home.badge();
    return `<button class="rail-home ib" data-rail="home" data-anvil-home aria-expanded="false" aria-label="${esc(home.title())}"${hereMark(home.active())}>${anvilutil.markHTML()}${U.badgeHTML(b ? b.n : 0)}</button>`
      + `<button class="rail-search ib" data-rail="search" data-search data-tip="${wbutil.keyTip('Search and run anything (⌘K)')}" aria-label="Search and run commands">${CB.icon('search')}</button>`
      + `<button class="rail-new" data-rail="new" data-tip="New: ticket, scratch space, review…" aria-label="New" aria-haspopup="menu" aria-expanded="false">${CB.icon('plus')}</button>`;
  }

  // jobsHTML are the tiles of the spaces being made (pendingspaceutil, as the Tree's rows), under New:
  // dashed as New is, the space's label, the spinner while its job runs, the failure mark ("!") once
  // it failed, nothing once stopped; the words in its tooltip. A click brings its dialog back
  // (CB.jobs.open), where a failed one offers Try again; the bell's ✕ or the Tree's forgets it.
  function jobsHTML() {
    const A = CB.activity;
    if (!A || typeof pendingspaceutil === 'undefined') return '';
    const rows = pendingspaceutil.rows(A.of ? A.of({ kind: 'job' }) : A.all(), CB.inventory ? CB.inventory.all() : []);
    if (!rows.length) return '';
    const labels = wsgrouputil.avatarLabels(rows.map(m => ({ path: 'job:' + m.id, key: m.name })));
    return '<span class="rail-jobs">' + rows.map(m => {
      const ended = m.state !== 'running', said = `${m.name}: ${m.words}`;
      const mark = ended ? (m.state === 'failed' ? '<span class="av-badge av-stop" aria-hidden="true">!</span>' : '') : '<span class="ld-spin rj-spin" aria-hidden="true"></span>';
      return `<button class="rail-job" data-rail="job" data-job="${esc(m.id)}" data-state="${m.state}"${ended ? '' : ' data-spins'} aria-label="${esc(said)}" data-tip="${esc(m.tip ? `${said}\n${m.tip}` : said)}">`
        + `<span class="av-ini">${esc(labels.get('job:' + m.id) || '')}</span>${mark}</button>`;
    }).join('') + '</span>';
  }

  // labelHTML is a group's label: rotated beside the avatars (spine) or two lines over them. The
  // lone section of a rail with no groups has no words: only its line, in the room that keeps the
  // avatars in line.
  function labelHTML(g, shown, mode, folded) {
    if (g.lone && !folded) return '<span class="rail-lab bare" aria-hidden="true"></span>';
    const l = mode === 'two' ? O.twoLineLabel(g) : O.railLabel(g, shown);
    const num = l.num ? `<span class="num">${esc(l.num)}</span>` : '';
    const name = l.name ? `<span class="nm">${esc(l.name)}</span>` : '';
    const text = mode === 'two' ? num + name : num + (l.num && l.name ? '<span class="sep"> · </span>' : '') + name;
    const sum = F.summary(g.items.map(entryOf), l.tip || g.name);
    return `<span class="rail-lab${l.word ? ' word' : ''}" data-rail-label="${esc(g.id)}" tabindex="0" role="button" aria-expanded="${!folded}" aria-label="${esc(`${sum}. ${folded ? 'Open' : 'Fold'} this section`)}" data-tip="${esc(sum)}">${text}</span>`;
  }

  // sectionHTML draws a section: open (folded null), or folded to its first folded avatars (0: its
  // tile alone, a resting section short of room).
  function sectionHTML(g, folded, sel, mode) {
    const isFolded = folded != null;
    const fold = isFolded ? foldedHTML(g, sel, foldMode(), folded) : null;
    const body = fold ? fold.html : g.items.map(i => avatar(i, sel)).join('');
    return `<div class="rail-sec ${mode}${isFolded ? ' folded' : ''}" data-grp="${esc(g.id)}" data-kind="${g.kind}"${g.group ? ' data-group' : ''}>`
      + labelHTML(g, fold ? fold.n : g.items.length, mode, isFolded)
      + `<div class="rail-avs">${body}</div></div>`;
  }

  let nowSel = '';
  function html() {
    const all = CB.inventory.all().filter(i => !i.hidden && !i.archived);
    const shown = all.filter(i => !rests(i)), parked = all.filter(rests);
    const cur = CB.shell && CB.shell.tabs ? CB.shell.tabs.current() : '';
    const here = CB.ws && CB.ws.current ? CB.ws.current() || '' : '';
    const sel = cur ? '' : here;
    lastPath = cur && CB.shell.tabs.backTarget ? CB.shell.tabs.backTarget() : '';
    nowSel = sel;
    const groups = groupsOf(shown), mode = labelMode();
    const sections = parked.length ? [...groups, { id: PARKED, kind: PARKED, name: steputil.restName(parked), title: '', key: '', color: '', epic: null, pinned: false, short: '', group: false, items: parked }] : groups;
    const fit = plan(sections, sel, mode);
    lastGroups = groups;
    lastSections = sections;
    lastFolded = fit.folded;
    showOf = fit.show;
    hiddenOf.clear();
    let out = '';
    for (const g of sections) out += sectionHTML(g, showOf.has(g.id) ? showOf.get(g.id) : null, sel, mode);
    return `<div class="rail" data-labels="${mode}">${homeHTML()}${jobsHTML()}<span class="rail-div"></span><div class="rail-scroll">${out}</div>`
      + `<span class="rail-div"></span><span class="rail-foot">${footHTML()}</span></div>`;
  }

  // The foot's buttons, in the order the user gave them (ui.order.rail.foot, reorder.js): the bell
  // (bell.js) above Settings.
  function footHTML() {
    const foot = [
      ...(CB.bell ? [{ id: 'bell', html: CB.bell.buttonHTML('rail-bell') }] : []),
      { id: 'settings', html: `<button class="rail-gear ib" data-rail="settings" data-tip="Settings" aria-label="Settings"${hereMark(CB.shell.tabs.current() === 'settings')}>${CB.icon('settings')}</button>` },
      { id: 'unfold', html: `<button class="rail-unfold ib" data-rail="unfold" data-tip="${wbutil.keyTip('Expand to Tree (Ctrl+Alt+W)')}" aria-label="Expand to Tree">${icon('panel-left-open', 'expand')}</button>` },
    ];
    return (CB.reorder ? CB.reorder.sort('rail.foot', foot) : foot).map(b => b.html).join('');
  }

  const toWorkspace = path => (CB.direct ? CB.direct.toWorkspace(path) : CB.inventory.activate(path));
  // go opens an avatar's workspace: the one a top view was opened over by the way back (as Esc and
  // ⌘[), any other by a plain switch
  const goesBack = path => {
    const t = CB.shell && CB.shell.tabs;
    return !!t && !!t.current() && !t.backView() && !!path && t.backTarget() === path;
  };
  const go = path => (goesBack(path) ? Promise.resolve(CB.shell.tabs.back()) : toWorkspace(path));

  // A plain left press on an avatar switches at once, as a tab strip's does: the click comes only
  // with the mouse-up, about 100 ms later. While the button is down the rail keeps its drawing (the
  // avatar pressed stays the one a drag takes); it draws again as the button comes up. The click
  // that follows the press switches no second time, and a press that becomes a drag (reordering)
  // goes back to the workspace or view it left.
  //
  // The press's own handler only marks the avatar and starts the switch: the header names the
  // workspace in the next frame (CB.wsHeader.ahead), and the switch's work (panes, terminals, the
  // project) runs once that frame is painted, so the press is answered at once (r18: live presses
  // took 86–201 ms in this handler, the header 100–300 ms).
  let pressed = null, presses = 0;
  function onPointerDown(e) {
    if (e.button !== 0 || e.pointerType === 'touch' || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest('.av[data-path]');
    if (!a || !host || !host.contains(a)) return;
    pressed = { path: a.dataset.path, from: CB.ws && CB.ws.current ? CB.ws.current() || '' : '', view: CB.shell && CB.shell.tabs ? CB.shell.tabs.current() || '' : '' };
    markPressed(a);
    pressed.going = switchSoon(pressed.path);
  }
  // markPressed shows the avatar pressed as the one you are at, before the rail draws again
  function markPressed(a) {
    for (const el of host.querySelectorAll('.av[data-cur]')) { el.removeAttribute('data-cur'); el.removeAttribute('aria-current'); }
    a.dataset.cur = 'true';
    a.setAttribute('aria-current', 'page');
  }
  // nextFrame runs fn at the next frame, or after FRAME_LATE_MS where no frame comes (a page not
  // drawn): the switch is never held on a frame.
  const FRAME_LATE_MS = 50;
  function nextFrame(fn) {
    let ran = false;
    const once = () => { if (!ran) { ran = true; fn(); } };
    requestAnimationFrame(once);
    setTimeout(once, FRAME_LATE_MS);
  }
  // switchSoon switches to path in two frames: the header alone first, then, once it is painted,
  // the hover card goes and the switch runs. A later press drops an earlier one's switch not yet
  // begun. It answers what go does.
  function switchSoon(path) {
    const n = ++presses;
    return new Promise(done => nextFrame(() => {
      if (n !== presses) { done(false); return; }
      const named = !!(CB.wsHeader && CB.wsHeader.ahead && CB.wsHeader.ahead(path));
      setTimeout(() => {
        if (n !== presses) { done(false); return; }
        if (named) CB.emit('switch-ahead', { path, at: performance.now() });
        hideCards();
        done(go(path));
      }, 0);
    }));
  }
  function onPressEnd() {
    const p = pressed;
    if (!p || p.ending) return;
    p.ending = true;
    // after the click this press makes; a press begun meanwhile is its own
    setTimeout(() => { if (pressed !== p) return; pressed = null; refresh(); });
  }
  function unpress() {
    const p = pressed;
    pressed = null;
    if (!p) return;
    // once the switch the press began is through, or it would land after the way back
    Promise.resolve(p.going).catch(() => {}).then(() => {
      if (p.view) CB.shell.tabs.show(p.view, 'rail');
      else if (p.from && p.from !== p.path) toWorkspace(p.from);
    });
  }

  function onClick(e) {
    const b = e.target.closest('[data-rail], [data-rail-label], .av[data-path]');
    if (!b || !host || !host.contains(b)) return;
    e.stopPropagation();
    hideCards();
    if (b.dataset.path) { if (!(pressed && pressed.path === b.dataset.path)) { presses++; go(b.dataset.path); } return; }
    if (b.dataset.railLabel != null) { toggle(b.dataset.railLabel); return; }
    switch (b.dataset.rail) {
      case 'home': CB.shell.home.show('rail'); break;
      case 'grp': toggle(b.dataset.grp); break;
      case 'new': CB.shell.menus.open('new', b); break;
      case 'job': if (CB.jobs) CB.jobs.open(b.dataset.job); break;
      case 'settings': if (CB.settings && CB.settings.open) CB.settings.open(); break;
      case 'unfold': if (CB.wsTree) CB.wsTree.toggle(); break;
    }
  }

  function onMenu(e) {
    const lab = e.target.closest('.rail-sec[data-group] > [data-rail-label]');
    if (lab && host && host.contains(lab) && CB.wsTree && CB.wsTree.groupMenu) {
      e.preventDefault();
      hideCards();
      CB.wsTree.groupMenu(lab.dataset.railLabel, lab);
      return;
    }
    const a = e.target.closest('.av[data-path]');
    if (!a || !host || !host.contains(a)) return;
    e.preventDefault();
    e.stopPropagation();
    hideCards();
    CB.shell.menus.open('item', a, a.dataset.path);
  }

  // The rail is one stop for Tab: the control the keyboard was last on, else the shown workspace,
  // else the first. Up and Down move along its controls.
  const STOPS = '.rail button, .rail .av[data-path], .rail [data-rail-label]';
  const stopId = el => el.dataset.path || el.dataset.railLabel || `${el.dataset.rail || el.className}:${el.dataset.grp || el.dataset.job || ''}`;
  const stops = () => (host ? [...host.querySelectorAll(STOPS)].filter(el => el.getClientRects().length && !el.disabled) : []);
  let stopAt = '';
  function rove() {
    const all = stops(), on = all.find(el => stopId(el) === stopAt) || all.find(el => el.dataset.path && el.dataset.path === nowSel) || all[0];
    for (const el of all) el.tabIndex = el === on ? 0 : -1;
    return on || null;
  }
  function onFocusIn(e) {
    const el = e.target.closest(STOPS);
    if (el && stopId(el) !== stopAt) { stopAt = stopId(el); rove(); }
    kbFocus();
  }
  // kbFocus marks the rail (.rail-kb on its host) while the keyboard's ring is on one of its avatars:
  // the selected one then shows its thin line, so the ring is the strongest mark (r22). A class kept
  // by focus, keys and presses, not a :has() the page would check again on every change (perf r24).
  // It is the one place that works it out: ctxmenu.js calls it (CB.rail.syncKbFocus) as it sets or
  // lifts an avatar's quiet focus (Z4-20), which changes no focus.
  function kbFocus() {
    if (!host) return;
    const at = document.activeElement, a = at && at.closest ? at.closest('.av[data-path]') : null;
    host.classList.toggle('rail-kb', !!a && host.contains(a) && a.matches(':focus-visible') && !a.hasAttribute('data-quiet-focus'));
  }
  // focusRail puts the keyboard on the rail's stop: the way out of a terminal or an editor.
  function focusRail() {
    const on = showing() ? rove() : null;
    if (on) on.focus();
    return !!on;
  }

  function onKey(e) {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey && !e.ctrlKey && !e.metaKey && e.target.closest(STOPS)) {
      const all = stops(), to = all[all.indexOf(e.target.closest(STOPS)) + (e.key === 'ArrowDown' ? 1 : -1)];
      e.preventDefault();
      if (to) to.focus();
      return;
    }
    if (e.key === ' ' && e.target.closest('[data-anvil-home]') && CB.anvilCard) { e.preventDefault(); CB.anvilCard.show(e.target.closest('[data-anvil-home]')); return; }
    const a = e.target.closest('.av[data-path]'), lab = e.target.closest('[data-rail-label]');
    if (e.key !== 'Enter' && !(e.key === ' ' && lab)) return;
    if (!a && !lab) return;
    e.preventDefault();
    if (a) { if (goesBack(a.dataset.path)) CB.shell.tabs.back(); else CB.inventory.activate(a.dataset.path); } else toggle(lab.dataset.railLabel);
  }

  const hideCards = () => { clearTimeout(tipTimer); if (CB.hoverCards) CB.hoverCards.closeAll(); CB.shell.pop.hide(); };

  // The rail's buttons name themselves in the popover (data-tip), never in a native tooltip. The
  // name takes the place of a card that is open: one card or name beside the rail at a time.
  function onTipOver(e) {
    const b = e.target.closest('[data-tip]');
    if (!b || !host.contains(b) || b.contains(e.relatedTarget)) return;
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      if (!b.isConnected) return;
      if (CB.hoverCards) CB.hoverCards.closeAll();
      CB.shell.pop.show(b, esc(b.dataset.tip), { side: 'right' });
    }, TIP_DELAY);
  }
  function onTipOut(e) {
    const b = e.target.closest('[data-tip]');
    if (b && !b.contains(e.relatedTarget)) { clearTimeout(tipTimer); CB.shell.pop.hide(); }
  }

  // ---- an avatar's place in its section: a group of yours keeps its own order, the other sections
  // (Ungrouped, an epic's, Reviews) the order kept in ui.railOrder

  const sectionOf = path => lastGroups.find(g => g.items.some(i => i.path === path)) || null;

  function place(path, before) {
    const g = sectionOf(path);
    if (!g) return;
    if (g.group) CB.ws.groups.assign(g.id, [path], before);
    else keep(ORDER, G.placed(stored(ORDER), G.moved(g.items.map(i => i.path), path, before)));
    lastHTML = '';
    refresh();
  }

  function moveItems(path) {
    const g = sectionOf(path);
    if (!byHand() || !g || g.items.length < 2 || lastFolded.has(g.id)) return [];
    const paths = g.items.map(i => i.path), up = G.beforeOf(paths, path, -1), down = G.beforeOf(paths, path, 1);
    return [
      { label: 'Move up', disabled: up === undefined ? 'Already first in its section' : false, run: () => place(path, up) },
      { label: 'Move down', disabled: down === undefined ? 'Already last in its section' : false, run: () => place(path, down) },
    ];
  }
  CB.shell.menus.extend('item', (x, anchor) => (anchor && anchor.closest && anchor.closest('.rail') ? moveItems(typeof x === 'string' ? x : (x && x.path) || '') : []));

  // ---- dragging an avatar into a group, before another avatar, or out of the groups

  const clearDrop = () => { for (const n of host.querySelectorAll('.drop, .drop-before, .drop-after')) n.classList.remove('drop', 'drop-before', 'drop-after'); };

  // dropTarget is where the dragged avatar would land: {sec, id, own, over, after, before}. own: in
  // its own section, where it only changes place; else in another group of yours, or out of them.
  function dropTarget(e) {
    const sec = e.target.closest('.rail-sec');
    if (!sec || sec.dataset.grp === PARKED) return null;
    const from = sectionOf(dragPath), hand = byHand(), mine = !!from && from.id === sec.dataset.grp;
    if (mine && (!hand || sec.classList.contains('folded'))) return null;
    const own = mine;
    if (!own && (sec.dataset.kind === 'reviews' || !from || from.kind === 'reviews' || (CB.ws && CB.ws.groupBy() === 'epic'))) return null; // Jira places a ticket in its epic
    if (!hand) return { sec, id: sec.hasAttribute('data-group') ? sec.dataset.grp : '', own: false, over: null, after: false, before: null };
    const avs = [...sec.querySelectorAll('.av[data-path]')];
    const over = e.target.closest('.av[data-path]') || (own ? avs.find(a => e.clientY < a.getBoundingClientRect().bottom) || avs[avs.length - 1] : null);
    if (!over) return { sec, id: sec.hasAttribute('data-group') ? sec.dataset.grp : '', own, over: null, after: false, before: null };
    const r = over.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
    const next = after ? avs[avs.indexOf(over) + 1] : over;
    return { sec, id: sec.hasAttribute('data-group') ? sec.dataset.grp : '', own, over, after, before: next ? next.dataset.path : null };
  }

  function onDragStart(e) {
    const a = e.target.closest('.av[data-path]');
    if (!a) return;
    unpress();
    dragPath = a.dataset.path;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragPath);
    a.classList.add('dragging');
    hideCards();
  }
  function onDragOver(e) {
    if (!dragPath) return;
    const t = dropTarget(e);
    if (!t) return;
    e.preventDefault();
    clearDrop();
    e.dataTransfer.dropEffect = 'move';
    if (t.over && t.over.dataset.path !== dragPath) t.over.classList.add(t.after ? 'drop-after' : 'drop-before');
    else if (!t.own) t.sec.classList.add('drop');
  }
  function onDrop(e) {
    const t = dragPath && dropTarget(e), path = dragPath;
    dragPath = '';
    if (!t) return;
    e.preventDefault();
    clearDrop();
    if (t.before === path) return;
    if (t.own) place(path, t.before);
    else if (t.id) CB.ws.groups.assign(t.id, [path], t.before);
    else CB.ws.groups.unassign([path]);
  }
  const RAIL_FADE = 26;
  function onDragEnd() { dragPath = ''; if (host) clearDrop(); lastHTML = ''; refresh(); }

  // markMore tells the scroller it holds more below, so its end fades instead of cutting an avatar.
  // The fade is no taller than what is left below, so it never lies over the last avatar once that
  // is in view.
  function markMore() {
    const sc = host && host.querySelector('.rail-scroll');
    if (!sc) return;
    const below = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
    sc.classList.toggle('more', below > 4);
    sc.style.setProperty('--rail-fade', `${Math.round(Math.min(RAIL_FADE, Math.max(0, below)))}px`);
  }

  // A redraw of a rail on screen moves what stayed (avatars, fold tiles, labels, Home) from where it
  // was, a workspace that changed section too, while new ones come in and gone ones leave in their
  // section (MO-chrome-4), a space being made's tile too, under New; a badge pops in or out from 0.6
  // (one of another kind takes its place so), its number cross-fades, and the selection's border fades
  // to its new avatar (MO-chrome-3). The first drawing and reduced motion only draw.
  const KEYED = '.av[data-path], .rail-fold[data-grp], [data-rail-label], .rail-home, .rail-job[data-job]';
  const BADGE = ':scope > :is(.av-badge, .rail-fold-asks, .av-dot, .av-done):not(.mo-ghost)';
  const kindOf = b => (b ? `${b.className} ${b.dataset.dot || ''}` : '');
  const keyOf = n => n.dataset.path || (n.matches('.rail-fold') ? 'fold ' + n.dataset.grp : n.dataset.railLabel != null ? 'lab ' + n.dataset.railLabel : n.matches('.rail-home') ? 'home' : n.matches('.rail-job') ? 'job ' + n.dataset.job : '');
  function looks(el) {
    const out = new Map();
    for (const n of el.querySelectorAll(KEYED)) {
      const b = n.querySelector(BADGE);
      out.set(keyOf(n), { badge: b, kind: kindOf(b), n: b ? b.textContent : '', ring: n.matches('.av') ? getComputedStyle(n).boxShadow : '' });
    }
    return out;
  }
  function settle(el, was) {
    const M = CB.motion;
    for (const n of el.querySelectorAll(KEYED)) {
      const w = was.get(keyOf(n)), b = n.querySelector(BADGE);
      if (!w) continue;
      if (b && w.badge && kindOf(b) === w.kind) {
        if (w.n !== b.textContent) M.count(b, b.textContent, { was: w.n });
        else M.carry(w.badge, b);
      } else {
        if (b) M.enter(b, { grow: false, dy: 0, scale: 0.6 });
        if (w.badge) { const ghost = w.badge.cloneNode(true); n.appendChild(ghost); M.leave(ghost, null, { grow: false, dy: 0, scale: 0.6 }); }
      }
      // the selection's ring goes to a new avatar with a fade, not a jump
      if (w.ring) M.tint(n, { boxShadow: w.ring });
    }
  }
  // placeIn is the box in the new drawing that stands where old stood: the same avatar (a badge's
  // ghost), else the same section's list (an avatar's), else the rail itself (a job tile's: its
  // .rail-jobs has no box of its own, and goes with its last tile)
  function placeIn(el, old) {
    if (old.matches(KEYED)) return [...el.querySelectorAll(KEYED)].find(n => !n.classList.contains('mo-ghost') && keyOf(n) === keyOf(old)) || null;
    if (old.matches('.rail-jobs')) return el.querySelector(':scope > .rail');
    const s = old.closest('.rail-sec');
    return s ? el.querySelector(`.rail-sec[data-grp="${CSS.escape(s.dataset.grp)}"] .rail-avs`) : null;
  }

  function render(el) {
    if (!el) return;
    if (host !== el) {
      host = el;
      lastHTML = '';
      el.addEventListener('click', onClick);
      el.addEventListener('pointerdown', onPointerDown);
      el.addEventListener('contextmenu', onMenu);
      el.addEventListener('keydown', onKey);
      el.addEventListener('focusin', onFocusIn);
      el.addEventListener('focusout', kbFocus);
      el.addEventListener('keydown', kbFocus);
      el.addEventListener('pointerdown', () => el.classList.remove('rail-kb'));
      el.addEventListener('dragstart', onDragStart);
      el.addEventListener('dragover', onDragOver);
      el.addEventListener('drop', onDrop);
      el.addEventListener('dragend', onDragEnd);
      el.addEventListener('scroll', markMore, true);
      el.addEventListener('mouseover', onTipOver);
      el.addEventListener('mouseout', onTipOut);
      if (sized) sized.disconnect();
      sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { heights.clear(); refresh(); });
      if (sized) sized.observe(el);
    }
    if (CB.railPreview) CB.railPreview.attach(el, '.av[data-path]', { side: 'right' });
    if (CB.foldCard) CB.foldCard.attach(el, id => { const g = lastSections.find(x => x.id === id); return g ? { name: g.name, items: hiddenOf.get(id) || [], how: foldMode() } : null; });
    if (dragPath || (pressed && !pressed.ending)) return;
    // The first drawing has no scroller to measure, so what folds is settled by a second one.
    for (const pass of [1, 2]) {
      const next = html();
      if (next === lastHTML) return;
      const sc = el.querySelector('.rail-scroll'), top = sc ? sc.scrollTop : 0;
      const held = el.contains(document.activeElement) && document.activeElement.closest(STOPS);
      const was = sc && CB.motion ? looks(el) : null;
      const draw = () => { el.innerHTML = lastHTML = next; const now = el.querySelector('.rail-scroll'); if (now) now.scrollTop = top; };
      if (was) CB.motion.move(el, draw, keyOf, { selector: KEYED, place: old => placeIn(el, old) });
      else draw();
      if (was) settle(el, was);
      const back = rove(); // the keyboard stays on the rail through a redraw
      if (held && back && stopId(back) === stopAt) back.focus({ preventScroll: true });
      const now = el.querySelector('.rail-scroll');
      if (now) now.scrollTop = top;
      markMore();
      if (CB.hoverCards) CB.hoverCards.sync();
      if (sc || pass === 2) return;
    }
  }

  const showing = () => !!host && host.isConnected && !!host.offsetParent;
  const refresh = () => { if (showing()) render(host); };
  // events mark the rail, drawn once a frame while it shows (CB.draws, perf r33)
  const view = CB.draws ? CB.draws.surface('rail', refresh, { shown: showing, el: () => host }) : { mark: refresh };

  // Ctrl+Alt+Up leaves whatever holds the keys (a terminal takes Tab itself) for the rail.
  const OUT_KEY = 'Ctrl+Alt+Up';
  window.addEventListener('keydown', e => {
    if (e.key !== 'ArrowUp' || !e.ctrlKey || !e.altKey || e.metaKey || e.shiftKey) return;
    if (focusRail()) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  addEventListener('DOMContentLoaded', () => { if (CB.help) CB.help.push([OUT_KEY, 'Move the keyboard out of a terminal or editor to the rail; Tab goes on to the header']); });
  // outTip is the tooltip of a pane that keeps Tab to itself (app.js's pane tabs show it).
  const outTip = () => `${wbutil.keyLabel(OUT_KEY, /Mac|iPhone|iPad/.test(navigator.platform || ''))} moves the keyboard from here to the rail`;

  CB.rail = {
    render, refresh, tileHTML, focus: focusRail, outTip, syncKbFocus: kbFocus,
    // drawn says whether el is the box the rail draws in now; mark asks for its next drawing there,
    // with the views' (CB.draws)
    drawn: el => !!el && el === host, mark: () => view.mark(),
    // badgeOf is the one badge item's avatar carries on the rail, selected or not
    badgeOf: railBadge,
    // open unfolds section id, giving up the others opened by hand; parked opens or folds Parked
    open: id => { keep(OPEN, id ? [String(id)] : []); keep(SHUT, stored(SHUT).filter(x => x !== String(id))); lastHTML = ''; refresh(); },
    // toggle folds group id or opens it again; move puts path one place up (-1) or down
    toggle, move: (path, by) => { const g = sectionOf(path), before = g ? G.beforeOf(g.items.map(i => i.path), path, by) : undefined; if (before !== undefined) place(path, before); },
    parked: on => { keep(OPEN, [...stored(OPEN).filter(x => x !== PARKED), ...(on ? [PARKED] : [])]); lastHTML = ''; refresh(); },
    // fit sets the room the sections have, in avatars (0: the rail's own height)
    fit: n => { fitOverride = Math.max(0, +n || 0); lastHTML = ''; refresh(); },
    // groups are the rail's groups as drawn, a drawing due first: {id, kind, name, paths}
    groups: () => (view.now && view.now(), lastGroups).map(g => ({ id: g.id, kind: g.kind, name: g.name, paths: g.items.map(i => i.path) })),
    // paths are the workspaces the rail lists, parked ones last: the set the Tree lists under All
    paths() {
      const all = CB.inventory.all().filter(i => !i.hidden && !i.archived);
      return [...groupsOf(all.filter(i => !rests(i))).flatMap(g => g.items.map(i => i.path)), ...all.filter(rests).map(i => i.path)];
    },
  };
  for (const ev of ['inventory', 'asks', 'tab', 'workspace', 'dash', 'ws-groups', 'ws-groupby', 'ws-epics']) CB.on(ev, view.mark);
  if (CB.prefs) for (const key of [LABELS, SHUT, OPEN, ORDER, FOLD, SHOW, BY_HAND, 'ui.order.rail.foot']) CB.prefs.on(key, () => { lastHTML = ''; refresh(); });
  const remeasure = () => { heights.clear(); lastHTML = ''; refresh(); };
  if (CB.prefs) for (const key of ['ui.density', 'ui.textSize']) CB.prefs.on(key, remeasure);
  if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', remeasure);
  addEventListener('resize', () => { heights.clear(); refresh(); });
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, onPressEnd, true);
  const folded = document.querySelector('#wsnav.folded .wn-rail');
  if (folded) render(folded);
})();
