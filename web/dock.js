'use strict';
// dock.js: docking. Any pane can live in the left, right or bottom slot: drag its strip icon or its
// pane-head tab onto another slot or strip, or pick "Move to" in the pane head's menu. The layout
// A drag that stays over the icon's own strip group or the tab's own row puts it in another place
// there instead (reorder.js). The layout (dockutil.js) is one for every workspace, kept in localStorage (dock.layout); a workspace may keep
// one of its own. A stage never moves a pane: only the user does. Under a top-tab view every pane is
// at home (only the bottom slot opens there). CB.dock is the API; app.js's slot engine asks it where
// each pane is docked (CB.dock.slotOf) and has it put the panes there as a place comes (apply).
(() => {
  const { CB } = window;
  const $1 = sel => document.querySelector(sel);
  const HOSTS = { left: '#sidebar', right: '#rpanel', bottom: '#bpanel' };
  const SLOT_ICONS = { left: 'panel-left-open', right: 'panel-right-open', bottom: 'panel-bottom-open' };
  // NATIVE are the sidebar's own panes, which have no [data-rp-pane] body of their own: away from
  // the left each sits in a wrapper of its own that is one. VIEWS are those of them the sidebar
  // switches between at home (CB.views); away, each shows whenever its slot shows it.
  const NATIVE = { project: '#viewProject', changes: '#viewChanges', find: '#bottom' };
  const VIEWS = ['project', 'changes'];

  const STRIP_LISTS = ['strip.left', 'strip.leftfoot', 'strip.right', 'strip.rightfoot'];

  let state = dockutil.clean(store.get('dock.layout', null));
  const eng = () => CB.rp.slots;
  const homeOf = id => eng().homeOf(id);
  const specOf = id => (CB.panes && CB.panes.get(id)) || { id, title: id, order: 0 };
  const paneIds = () => (CB.panes ? CB.panes.list() : []);
  const stripPane = b => b.dataset.rtool || b.dataset.view || b.dataset.lpane || b.dataset.bpane || '';
  const save = () => store.set('dock.layout', state);
  const here = () => ({ place: CB.rp.place(), key: eng().key() });

  function slotOf(id, place, key) {
    const home = homeOf(id);
    return place === 'board' ? home : dockutil.slotOf(dockutil.layoutFor(state, key), id, home);
  }

  // placeNative puts a sidebar pane in its slot: home, back in the sidebar's order (Project, Changes,
  // the Find group), a view hidden unless the sidebar shows it; away, in its wrapper, shown.
  function placeNative(name, slot) {
    const el = $1(NATIVE[name]), side = $1('#sidebar');
    if (!el) return;
    let wrap = $1(`.dock-wrap[data-rp-pane="${name}"]`);
    if (slot === 'left') {
      if (!wrap) return;
      const pv = $1('#viewProject');
      if (name === 'project') $1('#lpHead').after(el);
      else if (name === 'changes') (pv && pv.parentElement === side ? pv : $1('#lpHead')).after(el);
      else side.append(el);
      if (VIEWS.includes(name)) el.classList.toggle('hidden', !CB.views || CB.views.current() !== name);
      wrap.remove();
      return;
    }
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'rp-body dock-wrap hidden';
      wrap.dataset.rpPane = name;
      wrap.tabIndex = -1;
    }
    const host = $1(HOSTS[slot]);
    if (wrap.parentElement !== host) host.append(wrap);
    wrap.append(el);
    if (VIEWS.includes(name)) el.classList.remove('hidden');
  }

  // placePane moves a pane's body, and what it keeps in a pane head, into the slot's host.
  function placePane(id, slot) {
    const host = $1(HOSTS[slot]), head = host.querySelector(':scope > .pane-head'), sel = `[data-rp-pane="${CSS.escape(id)}"]`;
    for (const from of Object.values(HOSTS)) {
      if (HOSTS[slot] === from) continue;
      for (const el of document.querySelectorAll(`${from} > ${sel}, ${from} > .pane-head > ${sel}`)) {
        if (el.classList.contains('rp-sub')) head.insertBefore(el, head.querySelector('.spacer')); else host.append(el);
      }
    }
  }

  // arrange puts each pane's strip button on the strip of its slot: the left strip's top for the
  // left slot and its foot for the bottom slot, the right strip for the right slot; the panes at
  // home first, each group in its own order.
  function arrange(place, key) {
    const ls = $1('#toolstrip'), rs = $1('#rstrip');
    if (!ls || !rs) return;
    const before = { left: ls.querySelector('.vs-fill'), right: rs.querySelector('.vs-fill'), bottom: null };
    const strip = { left: ls, right: rs, bottom: ls };
    const buttons = [...document.querySelectorAll('.vstrip .vs-btn')].map(b => ({ b, id: stripPane(b) })).filter(x => x.id);
    for (const slot of dockutil.SLOTS) {
      const rank = x => (homeOf(x.id) === slot ? 0 : 1000) + (specOf(x.id).order || 0);
      const mine = buttons.filter(x => slotOf(x.id, place, key) === slot).sort((a, b) => rank(a) - rank(b));
      for (const x of mine) strip[slot].insertBefore(x.b, before[slot]);
    }
    if (CB.reorder) for (const name of STRIP_LISTS) CB.reorder.apply(name);
  }

  // apply puts every pane where the place's layout docks it.
  function apply(place, key) {
    for (const id of new Set([...paneIds(), ...Object.keys(NATIVE)])) {
      const slot = slotOf(id, place, key);
      if (NATIVE[id]) placeNative(id, slot); else placePane(id, slot);
    }
    arrange(place, key);
  }

  // change takes a new layout: the panes shown that move leave their slot, go where the layout says
  // and show there, so the user sees where each went; the slot each left shows its next pane.
  const prior = new Map(); // slot → {by, shown, tab}: what the slot showed before pane by was moved into it
  function change(next, show = '') {
    const { place, key } = here();
    if (place !== 'editor') return;
    const ids = [...new Set([...paneIds(), 'project', 'changes', 'find'])], was = state;
    const slots = () => Object.fromEntries(ids.map(id => [id, slotOf(id, place, key)]));
    const before = slots();
    state = next;
    const after = slots();
    state = was;
    const moving = ids.filter(id => after[id] !== before[id] && eng().visible(before[id]) && eng().active(before[id]) === id);
    // what each slot showed before a pane came into it, so that its leaving gives that back
    const had = Object.fromEntries(dockutil.SLOTS.map(slot => [slot, { shown: eng().visible(slot), tab: eng().active(slot) }]));
    for (const id of moving) eng().hide(before[id]);
    state = next;
    save();
    apply(place, key);
    eng().relayout();
    const came = new Set([...moving, show].filter(Boolean));
    for (const id of came) { if (after[id] !== before[id]) prior.set(after[id], { by: id, ...had[after[id]] }); eng().show(after[id], id, 'dock'); }
    // a slot a pane left shows again what it showed before that pane came, else stays shut: a move
    // never opens a pane nobody asked for (Z6-10)
    for (const id of moving) {
      const slot = before[id], was = prior.get(slot);
      if (!was || was.by !== id) continue;
      prior.delete(slot);
      if (was.shown && was.tab && was.tab !== id && slotOf(was.tab, place, key) === slot && !eng().visible(slot)) eng().show(slot, was.tab, 'dock');
    }
    CB.emit('dock', { layout: { ...dockutil.layoutFor(state, key) } });
  }

  function move(id, slot) {
    const { place, key } = here();
    if (place !== 'editor' || !dockutil.SLOTS.includes(slot) || slotOf(id, place, key) === slot) return;
    change(dockutil.move(state, key, id, slot, homeOf), id);
  }
  const reset = () => { change(dockutil.reset(state, here().key)); prior.clear(); };
  const setOwn = on => change(dockutil.setOwn(state, here().key, on));

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // menu is a pane head's menu: where the pane can move, the layout's scope and its resets.
  // menuItems are a pane head's layout items: where the pane can move, the layout's scope and resets,
  // each {label, icon, checked}: the menu puts the icons and the check in its own columns, so every
  // row's words, a pane's own items' with them, start at one left edge (T2-B)
  function menuItems(id) {
    const { place, key } = here(), items = [];
    if (place === 'editor' && id) {
      const { title } = specOf(id);
      for (const t of dockutil.targets(slotOf(id, place, key))) {
        items.push({ label: `Move to ${t.label.toLowerCase()}`, icon: SLOT_ICONS[t.slot], title: `Docks ${title} in the ${t.slot} slot; its strip icon moves with it`, action: () => move(id, t.slot) });
      }
      items.push('sep');
      if (key.startsWith('ws:')) {
        const own = dockutil.hasOwn(state, key);
        items.push({ label: 'Layout for this workspace only', checked: own, title: own ? 'This workspace keeps its own layout. Click to use the one every workspace shares' : 'Moves made here stay in this workspace; the others keep the shared layout', action: () => setOwn(!own) });
      }
      if (dockutil.moved(state, key)) items.push({ label: 'Reset layout', icon: 'refresh', title: 'Every pane goes back to its own slot', action: reset });
    }
    items.push({ label: 'Reset pane sizes', title: 'Left, right and bottom go back to their default sizes', action: resetSizes });
    return items;
  }

  // headMenus are the panes that put their own actions in their slot's head menu, above the layout
  // items, so a pane with a menu of its own has one ⋯ and not two stacked (the Ticket pane).
  const headMenus = new Map();

  // first are the head's own controls folded into it while it is too narrow for them (app.js
  // foldedActs): {icon, text, title, action}, above the layout items. Each item's id is its words
  // as a slug, the id a menu the user orders keeps it by (dashboard.js paneItemId: menu.ticket).
  const idOf = label => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  function menu(anchor, id, first = []) {
    const own = headMenus.get(id);
    const items = [...first.map(f => ({ label: f.text, icon: f.icon, title: f.title, action: f.action })), ...(first.length ? ['sep'] : []), ...menuItems(id)]
      .map(it => (it === 'sep' ? it : { id: idOf(it.label), ...it }));
    if (own && own(anchor, items) !== false) return;
    showMenu(anchor, items);
  }

  // ---- dragging a strip icon or a pane tab to another slot

  let drag = null; // {id, x0, y0, on, from, shown, zones, slot, ghost, layer}

  const shownSize = (sel, dim) => (eng().maximized(sel === '#sidebar' ? 'left' : sel === '#rpanel' ? 'right' : 'bottom') ? 0 : $1(sel)[dim]);
  function dropZones() {
    const ls = $1('#toolstrip').getBoundingClientRect(), rs = $1('#rstrip').getBoundingClientRect(), fill = $1('#toolstrip .vs-fill').getBoundingClientRect();
    const mid = fill.top + fill.height / 2, box = { left: ls.right, top: ls.top, right: rs.left, bottom: ls.bottom };
    return [
      { slot: 'left', left: ls.left, top: ls.top, right: ls.right, bottom: mid, strip: true },
      { slot: 'bottom', left: ls.left, top: mid, right: ls.right, bottom: ls.bottom, strip: true },
      { slot: 'right', left: rs.left, top: rs.top, right: rs.right, bottom: rs.bottom, strip: true },
      ...dockutil.zonesOf(box, { left: shownSize('#sidebar', 'offsetWidth'), right: shownSize('#rpanel', 'offsetWidth'), bottom: shownSize('#bpanel', 'offsetHeight') }),
    ];
  }

  function begin() {
    const { place, key } = here(), from = slotOf(drag.id, place, key);
    drag.on = true;
    drag.from = from;
    drag.shown = eng().visible(from) && eng().active(from) === drag.id; // a hidden pane dropped on its own slot shows there
    drag.zones = dropZones();
    drag.layer = document.createElement('div');
    drag.layer.id = 'dockZones';
    drag.layer.innerHTML = drag.zones.filter(z => !z.strip).map(z =>
      `<div class="dock-zone${z.slot === from && drag.shown ? ' here' : ''}" data-slot="${z.slot}" style="left:${z.left}px;top:${z.top}px;width:${z.right - z.left}px;height:${z.bottom - z.top}px">` +
      `<span class="dock-zone-label">${CB.icon(SLOT_ICONS[z.slot], 16)}${z.slot === from && drag.shown ? 'Here now' : dockutil.SLOT_NAMES[z.slot]}</span></div>`).join('');
    drag.ghost = document.createElement('div');
    drag.ghost.className = 'dock-ghost';
    drag.ghost.innerHTML = CB.icon(specOf(drag.id).icon || 'more', 16) + `<span>${esc(specOf(drag.id).title)}</span>`;
    document.body.append(drag.layer, drag.ghost);
    document.body.classList.add('docking');
    if (CB.shell && CB.shell.pop) CB.shell.pop.hide();
  }

  function over(x, y) {
    // over its own list the drag only changes the item's place there (reorder.js)
    const own = !!CB.reorder && CB.reorder.inside(), slot = own ? '' : dockutil.dropSlot(drag.zones, x, y);
    drag.slot = slot && (slot !== drag.from || !drag.shown) ? slot : '';
    drag.ghost.hidden = own;
    drag.layer.hidden = own;
    drag.ghost.style.transform = `translate(${x + 12}px, ${y + 14}px)`;
    for (const z of drag.layer.children) z.classList.toggle('on', z.dataset.slot === drag.slot);
    $1('#toolstrip').dataset.dock = drag.slot === 'left' || drag.slot === 'bottom' ? drag.slot : '';
    $1('#rstrip').dataset.dock = drag.slot === 'right' ? 'right' : '';
  }

  function end(drop) {
    const d = drag;
    drag = null;
    removeEventListener('mousemove', moved, true);
    removeEventListener('mouseup', released, true);
    removeEventListener('keydown', cancelled, true);
    if (!d || !d.on) return;
    d.layer.remove();
    d.ghost.remove();
    document.body.classList.remove('docking');
    delete $1('#toolstrip').dataset.dock;
    delete $1('#rstrip').dataset.dock;
    // the click that ends a drag is not a click on the icon
    const swallow = e => { e.stopPropagation(); e.preventDefault(); };
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, true), 0);
    if (drop && d.slot === d.from) eng().show(d.slot, d.id, 'dock'); else if (drop && d.slot) move(d.id, d.slot);
  }

  function moved(e) {
    if (!drag) return;
    if (!drag.on && dockutil.dragging(drag.x0, drag.y0, e.clientX, e.clientY)) begin();
    if (drag.on) { e.preventDefault(); over(e.clientX, e.clientY); }
  }
  const released = () => end(true);
  function cancelled(e) { if (e.key === 'Escape' && drag && drag.on) { e.preventDefault(); e.stopPropagation(); end(false); } }

  document.addEventListener('mousedown', e => {
    if (e.button !== 0 || drag || !(e.target instanceof Element)) return;
    const src = e.target.closest('.vstrip .vs-btn, .pane-head .pane-tabs [data-tab]'), id = src ? src.dataset.tab || stripPane(src) : '';
    if (!id || !CB.rp || CB.rp.place() !== 'editor') return;
    drag = { id, x0: e.clientX, y0: e.clientY, on: false, slot: '' };
    addEventListener('mousemove', moved, true);
    addEventListener('mouseup', released, true);
    addEventListener('keydown', cancelled, true);
  });

  CB.dock = {
    slotOf, apply, move, reset, menu, menuItems,
    // headMenu lets pane id put its own actions in its slot's head menu: open(anchor, layoutItems)
    // shows the one menu, or answers false to leave the layout menu alone
    headMenu: (id, open) => { headMenus.set(id, open); },
    // arrange puts the strips' icons back in their slots' own order, then the user's (reorder.js)
    arrange: () => { const { place, key } = here(); arrange(place, key); },
    own: setOwn,
    layout: () => { const { key } = here(); return { ...dockutil.layoutFor(state, key) }; },
    isOwn: () => dockutil.hasOwn(state, here().key),
  };

  CB.help.push(['Drag a strip icon or a pane tab', 'Dock the pane in the left, right or bottom slot (also "Move to" in the pane head\'s menu, with Reset layout)']);
  // layoutMoved says whether the layout docks any pane away from its own slot: Reset pane layout has
  // something to do.
  const layoutMoved = () => { const { key } = here(); return JSON.stringify(dockutil.layoutFor(state, key)) !== JSON.stringify(dockutil.layoutFor(dockutil.reset(state, key), key)); };
  const said = (text, undo) => CB.notify.undo({ text, undo });

  // resetSizes gives the slots their default sizes, saying so with an Undo that puts back the ones
  // they had (the pane menu's Reset pane sizes and the palette's Reset pane sizes).
  function resetSizes() {
    const was = eng().sizes ? eng().sizes() : null;
    eng().resetSizes();
    if (was) said('Pane sizes reset', () => eng().setSizes(was));
    else toast('Pane sizes reset');
  }

  // moveChoices are Move pane…'s choices: every pane, where it is docked now, and in each the slots
  // it can go to (dockutil.targets), never the one it is in.
  function moveChoices() {
    const { place, key } = here();
    return paneIds().map(id => {
      const at = slotOf(id, place, key), name = specOf(id).title;
      return {
        id: 'dock.move:' + id, kind: 'action', title: name, subtitle: `In the ${at} slot`, crumb: `Move ${name}`,
        choices: () => dockutil.targets(at).map(t => ({ id: `dock.move:${id}:${t.slot}`, kind: 'action', title: `Move to the ${t.slot}`, subtitle: `Docks ${name} in the ${t.slot} slot`, run: () => move(id, t.slot) })),
      };
    });
  }

  addEventListener('DOMContentLoaded', () => {
    if (!CB.palette || !CB.palette.register) return;
    CB.palette.register({
      id: 'dock.reset', title: 'Reset pane layout', icon: 'panel', subtitle: 'Every pane back in its own slot', keywords: 'dock move panes layout default', recent: false,
      when: () => here().place === 'editor' && layoutMoved(),
      run: () => { const was = state; reset(); said('Pane layout reset', () => change(was)); },
    });
    CB.palette.register({
      id: 'dock.sizes', title: 'Reset pane sizes', icon: 'panel', subtitle: 'Left, right and bottom back to their default sizes', keywords: 'width height splitter', recent: false,
      run: resetSizes,
    });
    CB.palette.register({
      id: 'dock.move', title: 'Move pane…', icon: 'panel', subtitle: 'Dock any pane in the left, right or bottom slot', keywords: 'dock pane slot left right bottom terminals agent',
      when: () => here().place === 'editor', choices: moveChoices,
    });
  });
})();
