'use strict';
// orderutil.js: the order the user gives a list (pure; reorder.js applies it to the page). Every
// list that can be reordered (a strip's icons, a strip's or the rail's foot, a pane head's tabs, the
// top views, a menu's rows) keeps the ids in the order the user left them under its own pref,
// ui.order.<list>. An id the list gained since goes last; one it lost is left out.

const orderutil = (() => {
  const PREFIX = 'ui.order.';
  const DRAG_START = 4;
  const KEPT = 200;

  const keyOf = list => PREFIX + list;
  const isKey = key => typeof key === 'string' && key.startsWith(PREFIX) && key.length > PREFIX.length;

  // clean keeps what makes sense of a stored order: each id once, as a string.
  function clean(v) {
    const out = [], seen = new Set();
    for (const id of Array.isArray(v) ? v : []) {
      if (typeof id !== 'string' || !id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  // merge is the order a list shows: the kept ids it still has, in the kept order, then the ids it
  // gained, in the list's own order.
  function merge(saved, ids) {
    const have = clean(ids), has = new Set(have), kept = clean(saved).filter(id => has.has(id)), seen = new Set(kept);
    return [...kept, ...have.filter(id => !seen.has(id))];
  }

  // moved puts id before another id of the list (null, or one it does not hold: last).
  function moved(ids, id, before) {
    const rest = clean(ids).filter(x => x !== id);
    if (!clean(ids).includes(id) || before === id) return clean(ids);
    const at = before == null ? -1 : rest.indexOf(before);
    rest.splice(at < 0 ? rest.length : at, 0, id);
    return rest;
  }

  // canStep says whether id has a neighbour on that side (by: -1 up, 1 down).
  function canStep(ids, id, by) {
    const list = clean(ids), i = list.indexOf(id);
    return i >= 0 && i + by >= 0 && i + by < list.length;
  }

  // stepped moves id one place up (-1) or down (1); at the end it stays.
  function stepped(ids, id, by) {
    const list = clean(ids), i = list.indexOf(id);
    if (!canStep(list, id, by)) return list;
    [list[i], list[i + by]] = [list[i + by], list[i]];
    return list;
  }

  // resave is the order to keep after the list was put in the order next: the ids the list does not
  // show now (a pane docked elsewhere, a row the menu leaves out here) keep their places among the
  // others, so they come back where they were.
  function resave(saved, next) {
    const shown = clean(next), has = new Set(shown), out = [];
    let i = 0;
    for (const id of clean(saved)) out.push(has.has(id) ? shown[i++] : id);
    out.push(...shown.slice(i));
    return clean(out).slice(0, KEPT);
  }

  // arranged puts a list's entries in the kept order, each group on its own: a separator
  // (isSep(entry)) stays where it is and the entries between two of them trade places only with
  // each other. idOf(entry) is the entry's id; one without an id stays put.
  function arranged(entries, saved, idOf, isSep = () => false) {
    const out = [...entries];
    let run = [];
    const flush = () => {
      const slots = run.filter(i => idOf(out[i])), order = merge(saved, slots.map(i => idOf(out[i])));
      const sorted = slots.map(i => out[i]).sort((a, b) => order.indexOf(idOf(a)) - order.indexOf(idOf(b)));
      slots.forEach((slot, n) => { out[slot] = sorted[n]; });
      run = [];
    };
    entries.forEach((entry, i) => { if (isSep(entry)) flush(); else run.push(i); });
    flush();
    return out;
  }

  // started says whether a pressed pointer moved far enough to drag and not click.
  const started = (x0, y0, x, y) => Math.hypot(x - x0, y - y0) >= DRAG_START;

  // insertAt is the place a pointer at (x, y) would drop among the boxes of a list laid out along
  // an axis ('x' a row, 'y' a column): 0 before the first, boxes.length after the last.
  function insertAt(boxes, x, y, axis) {
    const at = axis === 'x' ? x : y;
    const i = boxes.findIndex(b => at < (axis === 'x' ? (b.left + b.right) / 2 : (b.top + b.bottom) / 2));
    return i < 0 ? boxes.length : i;
  }

  // within says whether the pointer is over the list: inside the box around its items, grown by
  // along px on the list's axis and across px on the other.
  function within(boxes, x, y, axis, along = 12, across = 8) {
    if (!boxes.length) return false;
    const l = Math.min(...boxes.map(b => b.left)), r = Math.max(...boxes.map(b => b.right)), t = Math.min(...boxes.map(b => b.top)), b = Math.max(...boxes.map(v => v.bottom));
    const gx = axis === 'x' ? along : across, gy = axis === 'x' ? across : along;
    return x >= l - gx && x < r + gx && y >= t - gy && y < b + gy;
  }

  // lineAt is the drop line for place index among the boxes: {left, top, width, height}, 2px thick,
  // midway between the two neighbours (or just outside the first or last).
  function lineAt(boxes, index, axis, thick = 2) {
    if (!boxes.length) return null;
    const prev = boxes[index - 1], next = boxes[index];
    const edge = axis === 'x'
      ? (prev && next ? (prev.right + next.left) / 2 : next ? next.left - 2 : prev.right + 2)
      : (prev && next ? (prev.bottom + next.top) / 2 : next ? next.top - 2 : prev.bottom + 2);
    const ref = next || prev;
    return axis === 'x'
      ? { left: Math.round(edge - thick / 2), top: Math.round(ref.top), width: thick, height: Math.round(ref.bottom - ref.top) }
      : { left: Math.round(ref.left), top: Math.round(edge - thick / 2), width: Math.round(ref.right - ref.left), height: thick };
  }

  // keyStep reads Alt+Up/Left (-1) and Alt+Down/Right (1) off a key event, 0 for any other key.
  function keyStep(e) {
    if (!e || !e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return 0;
    return e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
  }

  return { PREFIX, DRAG_START, keyOf, isKey, clean, merge, moved, canStep, stepped, resave, arranged, started, insertAt, within, lineAt, keyStep };
})();

if (typeof module !== 'undefined') module.exports = orderutil;
