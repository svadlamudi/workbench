'use strict';
// mapview.js (NAV): the Mission Control map (CB.mapView), the Grid's (overview.js, ws.nav 'grid')
// default body. A pan / zoom canvas of areas, one per group of yours with its coloured left bar, then
// Ungrouped and Parked; a tile per inventory item the Grid's scope, filter and chips keep: state dot,
// key, ask badge, its title, its step and a bar of its stage. A click (or Enter) on a tile opens it, and
// resting on one shows the workspace's hover card; drag a tile into another area to move it to that
// group; drag on empty canvas to draw an area, which makes a group; drag an area's head to move it;
// the wheel pans, ⌃ scroll (Ctrl+scroll) or a pinch zooms. How is said once, then kept behind the "?" in the corner. A
// minimap, only while part of the map is off screen, shows a dot per workspace by state; a click
// there pans to it. Area rects and the view are kept in cb.ws.map.
(() => {
  const CB = window.CB;
  const U = shellutil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const O = overviewutil;
  const STORE = 'ws.map', HINT_SEEN = 'ws.mapHint';
  const PAD = 20, COL_GAP = 30, MIN_DRAW = 40, COL_W = O.mapAreaSize(O.MAP.perRow).w;
  // HINT says how the map works, its zoom key as the other hints write keys: the Mac's glyph there
  const onMac = () => (CB.actions && typeof CB.actions.isMac === 'boolean' ? CB.actions.isMac : /Mac/.test(navigator.platform || ''));
  const HINT = () => `Click a tile to open it · drag it to another area to move it · draw on empty space to make a group · ${onMac() ? '⌃ scroll or pinch' : 'Ctrl+scroll'} zooms`;
  const UNGROUPED = '~ungrouped', PARKED = '~parked', QUIET = '~quiet';

  let host = null, world = null, mini = null, hint = null, items = [], areas = [], view = { x: 0, y: 0, z: 1 }, drag = null, onOpen = null, renaming = '', lastRender = null;
  let held = false, pannedAt = 0; // a mouse move of an area or a drawing is under way; when the wheel last panned

  const saved = () => { const m = store.get(STORE, {}); return m && typeof m === 'object' ? m : {}; };
  const rects = () => (saved().areas && typeof saved().areas === 'object' ? saved().areas : {});
  function save(change) {
    const m = saved();
    store.set(STORE, { areas: { ...rects(), ...(change.areas || {}) }, view: change.view || m.view || view });
  }

  // layoutAreas gives each area its rect (overviewutil.mapLayout): the one kept, else its place in a
  // flow of as many columns as the canvas is wide, the biggest area widening into the room left, the
  // smaller areas' columns at the right edge.
  function layoutAreas(list) {
    const columns = host && host.clientWidth ? Math.floor((host.clientWidth / view.z - PAD) / (COL_W + COL_GAP)) : 2;
    const width = host && host.clientWidth ? host.clientWidth / view.z : 0;
    const at = new Map(O.mapLayout(list.map(a => ({ id: a.id, n: a.items.length })), { kept: rects(), columns, pad: PAD, colGap: COL_GAP, width }).map(r => [r.id, r.rect]));
    return list.map(a => ({ ...a, rect: at.get(a.id) }));
  }

  function areasOf(list) {
    const groups = CB.ws ? CB.ws.groups.list() : [];
    // parked by you, and resting on their own (steputil.isParked, isQuiet), each an area of its own;
    // every other workspace, an old one included, stays in its group's area as its chip counts it
    const parked = list.filter(i => steputil.isParked(i)), quiet = list.filter(i => steputil.isQuiet(i));
    const rest = new Set([...parked, ...quiet]), at = new Map(list.filter(i => !rest.has(i)).map(i => [i.path, i]));
    const out = groups.map(g => ({ id: g.id, name: g.name, color: g.color, group: true, items: g.paths.map(p => at.get(p)).filter(Boolean) }));
    const inGroup = new Set(groups.flatMap(g => g.paths));
    out.push({ id: UNGROUPED, name: overviewutil.UNGROUPED, color: '', group: false, items: [...at.values()].filter(i => !inGroup.has(i.path)) });
    out.push({ id: PARKED, name: 'Parked', color: '', group: false, items: parked });
    out.push({ id: QUIET, name: 'Quiet', color: '', group: false, items: quiet });
    return out.filter(a => a.group || a.items.length);
  }

  // stageHTML is a ticket's stage as a bar of a segment a step, the step it is at in its tone.
  function stageHTML(it, tone) {
    const bar = O.stageBar(it.stage);
    return bar ? `<span class="mv-stage" title="${esc(bar.tip)}" aria-label="${esc(bar.tip)}">${bar.segs.map(s => `<i data-seg="${s}"${s === 'cur' ? ` data-tone="${esc(tone)}"` : ''}></i>`).join('')}</span>` : '';
  }

  // tileHTML is a workspace as a tile: state dot, key and asks; its title; its step and stage.
  function tileHTML(it, sel) {
    const st = wsjumputil.restStep(wsjumputil.stepOf(it), it), key = it.key || it.name, title = it.title && it.title !== key ? it.title : '';
    return `<div class="mv-tile${it.path === sel ? ' current' : ''}" data-path="${esc(it.path)}" data-state="${esc(it.state)}" draggable="true" tabindex="0" role="button" aria-label="${esc([key, title, wsjumputil.stepTip(st)].filter(Boolean).join(': '))}">`
      + `<div class="mv-top">${U.dotHTML(it.state)}<b class="mv-key">${esc(key)}</b>${U.badgeHTML(it.askCount).replace('av-badge', 'av-badge mv-badge')}</div>`
      + (title ? `<div class="mv-title">${esc(title)}</div>` : '')
      + `<div class="mv-foot">${wsjumputil.stepPill(st)}${stageHTML(it, st.tone)}</div></div>`;
  }

  function areaHTML(a, sel) {
    const r = a.rect;
    return `<section class="mv-area${a.group ? '' : ' auto'}" data-area="${esc(a.id)}" data-mo${a.color ? ` data-gc="${esc(a.color)}"` : ''} style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px">`
      + `<header class="mv-head" title="${a.group ? 'Drag to move the area; double-click renames the group; right-click for more' : esc(a.name)}"><i class="mv-sq"></i>${esc(a.name)}<span class="mv-n">${a.items.length}</span></header>`
      + `<div class="mv-tiles" data-mo>${a.items.map(i => tileHTML(i, sel)).join('')}</div></section>`;
  }

  function bounds() {
    if (!areas.length) return { x: 0, y: 0, w: 1, h: 1 };
    const xs = areas.map(a => a.rect.x), ys = areas.map(a => a.rect.y);
    const x2 = Math.max(...areas.map(a => a.rect.x + a.rect.w)), y2 = Math.max(...areas.map(a => a.rect.y + a.rect.h));
    return { x: Math.min(...xs), y: Math.min(...ys), w: x2 - Math.min(...xs), h: y2 - Math.min(...ys) };
  }

  function miniHTML() {
    const b = bounds(), W = 160, H = 70, k = Math.min(W / b.w, H / b.h);
    const dots = areas.flatMap(a => a.items.map((it, i) => {
      const { x, y } = O.mapTileCenter(a.rect, i);
      return `<span class="mv-dot" data-path="${esc(it.path)}" data-wx="${x}" data-wy="${y}" style="left:${((x - b.x) * k).toFixed(1)}px;top:${((y - b.y) * k).toFixed(1)}px">${U.dotHTML(it.state)}</span>`;
    })).join('');
    return `<div class="mv-mini-box" style="width:${W}px;height:${H}px">${dots}</div>`;
  }

  // syncMini shows the minimap only while part of the map is off screen.
  function syncMini() {
    if (!mini || !host) return;
    const fits = !areas.length || !host.clientWidth || O.mapFits(bounds(), view, host.clientWidth, host.clientHeight);
    mini.classList.toggle('hidden', fits);
  }

  const applyView = () => { if (world) world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`; syncMini(); };

  // areaKey keys the world's children: an area by its id, the empty note; tileKey a tile by its path
  const areaKey = n => (n.dataset.area != null ? 'area:' + n.dataset.area : n.classList.contains('mv-empty') ? 'empty' : '');
  const tileKey = n => n.dataset.path || '';
  // adoptArea keeps an area drawn before: it eases to its new size (its move is the world's list),
  // its count cross-fades and its tiles move to their new places (CB.mapMotion.morph)
  function adoptArea(o, n) {
    const mm = CB.mapMotion, ot = o.querySelector(':scope > .mv-tiles'), nt = n.querySelector(':scope > .mv-tiles');
    if (!ot || !nt) return false;
    CB.motion.resize(o, () => mm.attrsFrom(o, n));
    const oh = o.querySelector(':scope > .mv-head'), nh = n.querySelector(':scope > .mv-head');
    if (oh && nh && oh.outerHTML !== nh.outerHTML) { const was = (oh.querySelector('.mv-n') || {}).textContent; oh.replaceWith(nh); mm.recount(nh.querySelector('.mv-n'), was); }
    mm.morph(ot, nt.innerHTML, tileKey);
    return true;
  }

  // render draws the map of list. Once drawn, tiles move to their new places and areas ease to theirs
  // (CB.motion), but on a first paint (opts.still: the Map just shown), while an area is moved or
  // drawn, a tile dragged or the wheel pans, and at a zoom other than 1 (the helper measures on screen).
  function render(el, list, { current = '', open, still = false } = {}) {
    if (open) onOpen = open;
    if (renaming && world && host === el && world.querySelector('.mv-rename')) { items = list; return; }
    lastRender = () => render(el, items, { current });
    if (host !== el) { mount(el); still = true; }
    items = list;
    areas = layoutAreas(areasOf(list));
    const html = areas.map(a => areaHTML(a, current)).join('') || '<div class="mv-empty">No workspace here</div>';
    const moves = !still && !!CB.mapMotion && !!CB.motion && view.z === 1 && !held && !drag && Date.now() - pannedAt > 250 && world.hasAttribute('data-mo');
    if (moves) CB.mapMotion.morph(world, html, areaKey, adoptArea);
    else { world.innerHTML = html; world.setAttribute('data-mo', ''); }
    mini.innerHTML = miniHTML();
    applyView();
    if (renaming && renaming !== 'pending') renameArea(renaming);
  }

  // renameArea turns the head of group id's area into a field: Enter or leaving it renames the
  // group, Esc leaves the name as it was. A drawn area starts in it, so its group is named at once.
  function renameArea(id) {
    const head = world && world.querySelector(`.mv-area[data-area="${CSS.escape(id)}"] .mv-head`);
    const g = CB.ws && CB.ws.groups.list().find(x => x.id === id);
    if (!head || !g) { renaming = ''; return; }
    renaming = id;
    head.innerHTML = `<i class="mv-sq"></i><input class="mv-rename" spellcheck="false" autocomplete="off" aria-label="Name of the group" value="${esc(g.name)}">`;
    const input = head.querySelector('input');
    let done = false;
    const finish = save => {
      if (done) return;
      done = true;
      renaming = '';
      const name = input.value.trim();
      if (save && name && name !== g.name) CB.ws.groups.rename(id, name);
      else if (lastRender) lastRender();
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    for (const type of ['mousedown', 'dblclick', 'click']) input.addEventListener(type, e => e.stopPropagation());
    input.focus();
    input.select();
  }

  // areaMenu is what a right-click on a group's area offers.
  function areaMenu(id, anchor) {
    const g = CB.ws && CB.ws.groups.list().find(x => x.id === id);
    if (!g) return [];
    return [
      { label: 'Rename', run: () => renameArea(id) },
      { label: 'Colour…', run: () => CB.ws.groups.colourMenu(id, anchor) },
      'sep',
      { label: 'Delete group', title: 'The group goes; its workspaces stay', run: () => CB.ws.groups.remove(id) },
    ];
  }

  function toWorld(e) {
    const r = host.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.x) / view.z, y: (e.clientY - r.top - view.y) / view.z };
  }

  function mount(el) {
    host = el;
    const m = saved();
    if (m.view && Number.isFinite(m.view.x)) view = { x: +m.view.x || 0, y: +m.view.y || 0, z: Math.min(2, Math.max(0.3, +m.view.z || 1)) };
    const first = !store.get(HINT_SEEN, false);
    el.innerHTML = `<div class="mv-world"></div><div class="mv-minimap hidden" title="One dot per workspace, coloured by its state: a click goes there"></div>`
      + `<div class="mv-hint${first ? ' first' : ''}"><button type="button" class="mv-help" aria-label="How the map works" title="${esc(HINT())}">${CB.icon ? CB.icon('help', 16) : '?'}</button><span class="mv-hint-text">${esc(HINT())}</span></div>`;
    if (first) store.set(HINT_SEEN, true);
    world = el.querySelector('.mv-world');
    mini = el.querySelector('.mv-minimap');
    hint = el.querySelector('.mv-hint');

    el.addEventListener('click', e => {
      if (e.button !== 0 || e.target.closest('.mv-rename')) return;
      if (e.target.closest('.mv-help')) { hint.classList.toggle('first'); return; }
      const t = e.target.closest('.mv-tile');
      if (t) openTile(t.dataset.path);
    });
    el.addEventListener('dblclick', e => {
      const h = e.target.closest('.mv-head'), a = h && h.closest('.mv-area');
      if (a && !a.classList.contains('auto') && CB.ws) renameArea(a.dataset.area);
    });
    if (CB.railPreview && CB.railPreview.attach) CB.railPreview.attach(el, '.mv-tile[data-path]', { side: 'right' });
    if (typeof ResizeObserver === 'function') new ResizeObserver(syncMini).observe(el);
    el.addEventListener('keydown', e => {
      const t = e.target.closest('.mv-tile');
      if (t && e.key === 'Enter') { e.preventDefault(); openTile(t.dataset.path); }
    });
    el.addEventListener('contextmenu', e => {
      const t = e.target.closest('.mv-tile'), a = !t && e.target.closest('.mv-area:not(.auto)');
      if (!t && !a) return;
      e.preventDefault();
      if (t) CB.shell.menus.open('item', t, t.dataset.path);
      else CB.shell.menus.open('map-area', a.querySelector('.mv-head'), a.dataset.area);
    });
    CB.shell.menus.set('map-area', (id, anchor) => areaMenu(id, anchor));
    mini.addEventListener('click', e => {
      const d = e.target.closest('.mv-dot');
      if (d) panTo(+d.dataset.wx, +d.dataset.wy);
    });
    el.addEventListener('wheel', e => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = host.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
        const z = Math.min(2, Math.max(0.3, view.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
        view = { x: px - (px - view.x) * (z / view.z), y: py - (py - view.y) * (z / view.z), z };
      } else view = { ...view, x: view.x - e.deltaX, y: view.y - e.deltaY };
      pannedAt = Date.now();
      applyView();
      save({ view });
    }, { passive: false });

    el.addEventListener('dragstart', e => {
      const t = e.target.closest('.mv-tile');
      if (!t) return;
      drag = { tile: t.dataset.path };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', t.dataset.path);
      t.classList.add('dragging');
    });
    el.addEventListener('dragover', e => {
      const a = drag && drag.tile && e.target.closest('.mv-area');
      if (!a || (a.dataset.area === PARKED || a.dataset.area === QUIET)) return;
      e.preventDefault();
      for (const n of el.querySelectorAll('.mv-area.drop')) n.classList.remove('drop');
      a.classList.add('drop');
    });
    el.addEventListener('drop', e => {
      const a = drag && drag.tile && e.target.closest('.mv-area');
      const path = drag && drag.tile;
      drag = null;
      if (!a || (a.dataset.area === PARKED || a.dataset.area === QUIET)) return;
      e.preventDefault();
      moveTo(path, a.dataset.area);
    });
    el.addEventListener('dragend', () => { drag = null; for (const n of el.querySelectorAll('.drop, .dragging')) n.classList.remove('drop', 'dragging'); });

    el.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('.mv-tile, .mv-minimap, .mv-hint')) return;
      const h = e.target.closest('.mv-head'), a = h && h.closest('.mv-area');
      if (a) { startMove(e, a); return; }
      if (e.target.closest('.mv-area')) return;
      startDraw(e);
    });
  }

  function openTile(path) {
    if (CB.hoverCards) CB.hoverCards.closeAll();
    if (onOpen) onOpen(path); else CB.inventory.activate(path);
  }

  function moveTo(path, areaId) {
    if (!CB.ws || !path) return;
    if (areaId === UNGROUPED) CB.ws.groups.unassign([path]);
    else CB.ws.groups.assign(areaId, [path]);
  }

  function panTo(wx, wy) {
    view = { ...view, x: host.clientWidth / 2 - wx * view.z, y: host.clientHeight / 2 - wy * view.z };
    applyView();
    save({ view });
  }

  function track(e, onMove, onUp) {
    held = true;
    const move = ev => onMove(ev);
    const up = ev => { held = false; removeEventListener('mousemove', move); removeEventListener('mouseup', up); onUp(ev); };
    addEventListener('mousemove', move);
    addEventListener('mouseup', up);
    e.preventDefault();
  }

  function startMove(e, a) {
    const id = a.dataset.area, area = areas.find(x => x.id === id);
    if (!area) return;
    const from = toWorld(e), r0 = { ...area.rect };
    track(e, ev => {
      const p = toWorld(ev);
      a.style.left = `${r0.x + p.x - from.x}px`;
      a.style.top = `${r0.y + p.y - from.y}px`;
    }, ev => {
      const p = toWorld(ev);
      if (Math.abs(p.x - from.x) + Math.abs(p.y - from.y) < 3) return;
      save({ areas: { [id]: { x: Math.round(r0.x + p.x - from.x), y: Math.round(r0.y + p.y - from.y), w: r0.w, h: r0.h } } });
      if (CB.overview && CB.overview.view()) CB.emit('ws-map', {});
    });
  }

  function startDraw(e) {
    const from = toWorld(e), box = document.createElement('div');
    box.className = 'mv-draw';
    world.appendChild(box);
    const rectOf = p => ({ x: Math.min(from.x, p.x), y: Math.min(from.y, p.y), w: Math.abs(p.x - from.x), h: Math.abs(p.y - from.y) });
    track(e, ev => {
      const r = rectOf(toWorld(ev));
      Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    }, ev => {
      box.remove();
      const r = rectOf(toWorld(ev));
      if (r.w < MIN_DRAW || r.h < MIN_DRAW) return;
      draw(r);
    });
  }

  // draw makes a group for an area drawn at rect r (world units), keeping the rect.
  function draw(r) {
    if (!CB.ws) return '';
    const rect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.max(COL_W, Math.round(r.w)), h: Math.round(r.h) };
    renaming = 'pending';
    const id = CB.ws.groups.create({}, []);
    save({ areas: { [id]: rect } });
    renaming = id;
    if (lastRender) lastRender();
    return id;
  }

  CB.mapView = {
    render,
    draw,
    renameArea,
    areaMenu,
    moveTo,
    panTo,
    view: () => ({ ...view }),
    areas: () => areas.map(a => ({ id: a.id, name: a.name, rect: { ...a.rect }, paths: a.items.map(i => i.path) })),
    UNGROUPED, PARKED, QUIET,
  };
})();
