'use strict';
// dockutil.js: where each pane is docked (pure; dock.js applies it to the page). A pane has a home
// slot (left, right or bottom) and the user may move it to another. The layout is the panes moved
// away from home, {paneId: slot}: one for every workspace (all), and one of its own for a
// workspace that asked for it (own[key]). Every pane moves alone, the sidebar's two views (Project
// and Changes) too.

const dockutil = (() => {
  const SLOTS = ['left', 'right', 'bottom'];
  const SLOT_NAMES = { left: 'Left', right: 'Right', bottom: 'Bottom' };
  const PANE_ID = /^[a-z][a-z0-9-]{0,31}$/;
  const OWN_KEPT = 80;
  // FILES_UNIT is what a layout once called the sidebar's two views docked as one: they were one
  // pane, files; a layout kept from then docks each of them in its slot, so neither jumps
  const FILES_UNIT = { files: ['project', 'changes'] };

  function cleanLayout(v) {
    const out = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    for (const [id, slot] of Object.entries(v)) {
      if (!PANE_ID.test(id) || !SLOTS.includes(slot)) continue;
      if (FILES_UNIT[id]) { for (const view of FILES_UNIT[id]) if (!SLOTS.includes(v[view])) out[view] = slot; } else out[id] = slot;
    }
    return out;
  }

  // clean keeps what makes sense of a stored state: {all, own}.
  function clean(stored) {
    const s = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    const own = {};
    if (s.own && typeof s.own === 'object' && !Array.isArray(s.own)) {
      for (const [key, layout] of Object.entries(s.own).slice(-OWN_KEPT)) if (typeof key === 'string' && key) own[key] = cleanLayout(layout);
    }
    return { all: cleanLayout(s.all), own };
  }

  const hasOwn = (state, key) => !!key && Object.prototype.hasOwnProperty.call(state.own, key);
  // layoutFor is the layout a workspace (key) uses: its own, else the one for all.
  const layoutFor = (state, key) => (hasOwn(state, key) ? state.own[key] : state.all);
  // slotOf is the slot a pane is docked in, home being its slot until moved.
  const slotOf = (layout, id, home) => (layout && SLOTS.includes(layout[id]) ? layout[id] : home);
  // tabOrder is the order of a slot's tabs (ids, as listed): the panes at home there first, then the
  // panes moved in, each in its order.
  const tabOrder = (ids, slot, homeOf) => [...ids.filter(id => homeOf(id) === slot), ...ids.filter(id => homeOf(id) !== slot)];

  // move docks a pane, alone, in a slot, in the layout the workspace uses. homeOf(id) is the pane's
  // home slot: a pane back home is no longer listed.
  function move(state, key, id, slot, homeOf) {
    if (!SLOTS.includes(slot)) return state;
    const layout = { ...layoutFor(state, key) };
    if (homeOf(id) === slot) delete layout[id]; else layout[id] = slot;
    return hasOwn(state, key) ? { all: state.all, own: { ...state.own, [key]: layout } } : { all: layout, own: state.own };
  }

  // setOwn gives a workspace a layout of its own, starting as the one for all, or takes it back.
  function setOwn(state, key, on) {
    if (!key || hasOwn(state, key) === !!on) return state;
    const own = { ...state.own };
    if (on) own[key] = { ...state.all }; else delete own[key];
    return { all: state.all, own };
  }

  // reset sends every pane home in the layout the workspace uses.
  const reset = (state, key) => (hasOwn(state, key) ? { all: state.all, own: { ...state.own, [key]: {} } } : { all: {}, own: state.own });

  const moved = (state, key) => Object.keys(layoutFor(state, key)).length > 0;

  // targets are the slots a pane can move to from where it is.
  const targets = current => SLOTS.filter(s => s !== current).map(slot => ({ slot, label: SLOT_NAMES[slot] }));

  // dropSlot is the slot of the zone under a point, '' for none. zones: [{slot, left, top, right,
  // bottom}], the first one that holds the point winning.
  function dropSlot(zones, x, y) {
    const z = zones.find(r => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
    return z ? z.slot : '';
  }

  // zonesOf are the drop zones over the region the panes share (box: {left, top, right, bottom}):
  // a column at each side and a row along the bottom between them. A slot that is open (open:
  // {left: width, right: width, bottom: height}) gives its zone its own size, so the zone covers
  // the slot the pane would land in; a closed one gets a share of the region.
  function zonesOf(box, open = {}) {
    const w = box.right - box.left, h = box.bottom - box.top, side = Math.round(Math.min(360, w * 0.28)), low = Math.round(Math.min(320, h * 0.36));
    const size = (asked, fallback, most) => Math.round(Math.min(most, asked > 0 ? asked : fallback));
    const l = size(open.left, side, w * 0.4), r = size(open.right, side, w * 0.4), b = size(open.bottom, low, h * 0.6);
    return [
      { slot: 'left', left: box.left, top: box.top, right: box.left + l, bottom: box.bottom },
      { slot: 'right', left: box.right - r, top: box.top, right: box.right, bottom: box.bottom },
      { slot: 'bottom', left: box.left + l, top: box.bottom - b, right: box.right - r, bottom: box.bottom },
    ];
  }

  // dragging says whether a pressed pointer moved far enough to be a drag and not a click.
  const DRAG_START = 6;
  const dragging = (x0, y0, x, y) => Math.hypot(x - x0, y - y0) >= DRAG_START;

  return { tabOrder, SLOTS, SLOT_NAMES, clean, cleanLayout, hasOwn, layoutFor, slotOf, move, setOwn, reset, moved, targets, dropSlot, zonesOf, dragging, DRAG_START };
})();

if (typeof module !== 'undefined') module.exports = dockutil;
