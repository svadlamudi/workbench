'use strict';
// wsgrouputil.js: pure helpers of the workspace groups, which the workspace strip (workspaces.js) and
// the overview's Tree (overview.js) share: a group is {id, name, color, collapsed, paths}, the paths
// of its workspaces in its order, and a workspace is in one group at most. They are kept as the
// strip's tabs are (localStorage ws.groups). Every change returns new groups; none changes its input.
// No DOM, so the node tests load it; the browser sees it as the global wsgrouputil.

const wsgrouputil = (() => {
  const COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan'];
  const MAX_NAME = 40;
  const ID = /^w\d{1,6}$/;

  const list = v => (Array.isArray(v) ? v : []);
  const isPath = p => typeof p === 'string' && p.startsWith('/');
  const cleanName = n => String(n == null ? '' : n).replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  const copy = g => ({ ...g, paths: [...g.paths] });
  const MAX_SHORT = 11;
  const cleanShort = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, MAX_SHORT).trim();

  // clean keeps the stored groups that make sense: a known id once, a name, a colour of COLORS, and
  // each path in the first group naming it.
  function clean(stored) {
    const ids = new Set(), seen = new Set(), out = [];
    for (const g of list(stored)) {
      if (!g || !ID.test(g.id) || ids.has(g.id)) continue;
      ids.add(g.id);
      const paths = list(g.paths).filter(p => isPath(p) && !seen.has(p) && !!seen.add(p));
      const group = { id: g.id, name: cleanName(g.name) || 'Group', color: COLORS.includes(g.color) ? g.color : COLORS[0], collapsed: !!g.collapsed, paths };
      const short = cleanShort(g.short);
      if (short) group.short = short;
      if (g.pinned === true) group.pinned = true;
      out.push(group);
    }
    return out;
  }

  const byId = (groups, id) => list(groups).find(g => g.id === id) || null;
  const groupOf = (groups, path) => list(groups).find(g => g.paths.includes(path)) || null;

  // nextId is an id no group has.
  function nextId(groups) {
    let n = 1;
    for (const g of list(groups)) n = Math.max(n, Number(g.id.slice(1)) + 1);
    return 'w' + n;
  }

  // nextColor is the first colour no group wears, after grey, which the strip's own tabs look like.
  function nextColor(groups) {
    const used = new Set(list(groups).map(g => g.color));
    return COLORS.slice(1).find(c => !used.has(c)) || COLORS[1 + (list(groups).length % (COLORS.length - 1))];
  }

  // nextName is the name a new group is offered: Group, then Group 2, 3...
  function nextName(groups) {
    const names = new Set(list(groups).map(g => g.name.toLowerCase()));
    if (!names.has('group')) return 'Group';
    for (let n = 2; ; n++) if (!names.has('group ' + n)) return 'Group ' + n;
  }

  const without = (groups, paths) => list(groups).map(g => ({ ...g, paths: g.paths.filter(p => !paths.includes(p)) }));

  // create adds a group with paths in it (taken from the groups they were in), last unless at says
  // where: {groups, id}.
  function create(groups, { name, color } = {}, paths = [], at = -1) {
    const ps = [...new Set(list(paths).filter(isPath))];
    const id = nextId(groups);
    const out = without(groups, ps);
    const g = { id, name: cleanName(name) || nextName(groups), color: COLORS.includes(color) ? color : nextColor(groups), collapsed: false, paths: ps };
    out.splice(at < 0 || at > out.length ? out.length : at, 0, g);
    return { groups: out, id };
  }

  // assign moves paths into group id, before the path before names, else last; an unknown id changes
  // nothing.
  function assign(groups, id, paths, before = null) {
    const ps = [...new Set(list(paths).filter(isPath))];
    if (!byId(groups, id) || !ps.length) return list(groups).map(copy);
    return without(groups, ps).map(g => {
      if (g.id !== id) return g;
      const i = before ? g.paths.indexOf(before) : -1;
      const next = [...g.paths];
      next.splice(i < 0 ? next.length : i, 0, ...ps);
      return { ...g, paths: next };
    });
  }

  // unassign takes paths out of their groups; the groups stay, empty ones too.
  const unassign = (groups, paths) => without(groups, list(paths));

  const update = (groups, id, change) => list(groups).map(g => (g.id === id ? { ...copy(g), ...change(g) } : copy(g)));
  const rename = (groups, id, name) => update(groups, id, g => ({ name: cleanName(name) || g.name }));
  const recolor = (groups, id, color) => update(groups, id, g => ({ color: COLORS.includes(color) ? color : g.color }));
  const setCollapsed = (groups, id, on) => update(groups, id, () => ({ collapsed: !!on }));
  const setShort = (groups, id, short) => update(groups, id, () => ({ short: cleanShort(short) })).map(g => { if (!g.short) delete g.short; return g; });
  const setPinned = (groups, id, on) => update(groups, id, () => ({ pinned: !!on })).map(g => { if (!g.pinned) delete g.pinned; return g; });
  const remove = (groups, id) => list(groups).filter(g => g.id !== id).map(copy);

  // move puts group id at index among the others.
  function move(groups, id, index) {
    const g = byId(groups, id);
    if (!g) return list(groups).map(copy);
    const rest = list(groups).filter(x => x.id !== id).map(copy);
    rest.splice(Math.max(0, Math.min(rest.length, index)), 0, copy(g));
    return rest;
  }

  // prune drops the paths keep refuses (the workspaces that went away); the groups stay.
  const prune = (groups, keep) => list(groups).map(g => ({ ...g, paths: g.paths.filter(p => keep(p)) }));

  // together orders the strip's tabs so that a group's tabs follow each other: where its first tab
  // is, in the group's own order. Ungrouped tabs keep their places.
  function together(tabs, groups, pathOf = t => t.path) {
    const out = [], done = new Set();
    const at = new Map();
    for (const t of list(tabs)) at.set(pathOf(t), t);
    for (const t of list(tabs)) {
      const p = pathOf(t);
      if (done.has(p)) continue;
      const g = groupOf(groups, p);
      if (!g) { out.push(t); done.add(p); continue; }
      for (const q of g.paths) if (at.has(q) && !done.has(q)) { out.push(at.get(q)); done.add(q); }
    }
    return out;
  }

  // order rewrites a group's paths so its tabs read in the order the strip shows them (a tab dragged
  // within its group), its workspaces without a tab keeping their places among them.
  function order(groups, tabPaths) {
    const pos = new Map(list(tabPaths).map((p, i) => [p, i]));
    return list(groups).map(g => {
      const tabbed = g.paths.filter(p => pos.has(p)).sort((a, b) => pos.get(a) - pos.get(b));
      let i = 0;
      return { ...g, paths: g.paths.map(p => (pos.has(p) ? tabbed[i++] : p)) };
    });
  }

  // layout is what the strip draws for its tabs (in together's order): a chip before each group's
  // tabs, {chip: group, paths}, and each tab, {path, group, hidden, last}: hidden while its group is
  // collapsed, unless it is the one shown.
  function layout(paths, groups, shown) {
    const out = [];
    let cur = null;
    for (const p of list(paths)) {
      const g = groupOf(groups, p);
      if (g && (!cur || cur.id !== g.id)) out.push({ chip: g, paths: list(paths).filter(q => g.paths.includes(q)) });
      cur = g;
      out.push({ path: p, group: g, hidden: !!g && g.collapsed && p !== shown, last: false });
    }
    for (let i = 0; i < out.length; i++) {
      const it = out[i];
      if (it.path && it.group) {
        const next = out[i + 1];
        it.last = !next || !next.path || !next.group || next.group.id !== it.group.id;
      }
    }
    return out;
  }

  // ---- the avatars' labels

  const SKIP_WORDS = new Set(['on', 'for', 'the', 'a', 'an', 'to', 'of', 'and', 'in', 'with']);
  const NUMBERED = /^(?:review-)?[A-Za-z][A-Za-z0-9]*-(\d+)(?:-stack)?$/;
  const TRAILING_NUMBER = /(?:^|[-#/])(\d+)$/;

  // numberOfKey is the number an avatar shows for a ticket (PROJ-1104), its stack, or a review space
  // named after a ticket or a PR (review-proj-13, api-309): up to its last 4 digits; '' for a
  // no-ticket item (nt-…) and a name that ends in no number.
  function numberOfKey(key) {
    const k = String(key == null ? '' : key);
    if (/^nt-/i.test(k)) return '';
    const m = k.match(NUMBERED) || k.match(TRAILING_NUMBER);
    return m ? m[1].slice(-4) : '';
  }

  // significantWords are a name's words that tell it apart: not the nt- prefix, not the small words
  // (on, for, the…), not bare numbers.
  const significantWords = key => String(key == null ? '' : key).replace(/^nt-/i, '').split(/[^A-Za-z0-9]+/).filter(w => w && !/^\d+$/.test(w) && !SKIP_WORDS.has(w.toLowerCase()));

  // letterChoices are the two-letter labels a worded item may take, the best first: the first
  // letters of its first two significant words, the first letter with each later word's, its first
  // word's first two letters, then the first letter with a digit of the name.
  function letterChoices(key) {
    const ws = significantWords(key), first = ws[0] || String(key || '?').replace(/[^A-Za-z0-9]/g, '') || '?';
    const out = [];
    for (const w of ws.slice(1)) out.push(first[0] + w[0]);
    out.push(first.slice(0, 2));
    for (const d of String(key || '').replace(/\D/g, '')) out.push(first[0] + d);
    for (const c of first.slice(2)) out.push(first[0] + c);
    for (let n = 2; n <= 9; n++) out.push(first[0] + n);
    return [...new Set(out.map(x => x.toUpperCase()))];
  }

  // avatarLabels gives each item ({path, key, name, short}) the label its avatar shows: the name you
  // gave it, else its ticket's or PR's number, else two letters that mean something (qa-on-staging
  // reads QS). Two worded items never share a label, and none ends in a made-up lowercase letter;
  // a ticket and its review space may share a number, as they are the same ticket's.
  function avatarLabels(items) {
    const out = new Map(), taken = new Set();
    const worded = [];
    for (const it of list(items)) {
      if (!it || !it.path) continue;
      const key = String(it.key || it.name || it.path.split('/').pop() || '');
      const own = String(it.short == null ? '' : it.short).trim().slice(0, 4);
      const num = own ? '' : numberOfKey(key);
      if (own || num) { out.set(it.path, own || num); taken.add((own || num).toUpperCase()); } else worded.push({ path: it.path, key });
    }
    for (const w of worded) {
      const choices = letterChoices(w.key);
      const label = choices.find(c => !taken.has(c)) || choices[0];
      taken.add(label);
      out.set(w.path, label);
    }
    return out;
  }

  // ---- an order of workspaces inside a section that is no group (Ungrouped, an epic, Reviews)

  // moved is paths with path taken out and put before the path before names, else last.
  function moved(paths, path, before = null) {
    const rest = list(paths).filter(p => p !== path);
    if (rest.length === list(paths).length) return rest;
    const i = before ? rest.indexOf(before) : -1;
    rest.splice(i < 0 ? rest.length : i, 0, path);
    return rest;
  }

  // beforeOf is the path to put path before so that it moves one place up (by -1) or down (by 1)
  // among paths: null means last, undefined that it cannot move that way.
  function beforeOf(paths, path, by) {
    const ps = list(paths), i = ps.indexOf(path), to = i + (by < 0 ? -1 : 1);
    if (i < 0 || to < 0 || to >= ps.length) return undefined;
    return by < 0 ? ps[to] : ps[to + 1] || null;
  }

  // steady is the paths of cards in an order no state or activity changes: by key or name, numbers
  // by value (PROJ-9 before PROJ-12), then by path. The rail lists a section that is no group in it,
  // under the places the user gave by hand (ranked), so an avatar never moves by itself.
  function steady(cards) {
    const name = c => String((c && (c.key || c.name)) || '');
    return list(cards).filter(c => c && c.path).sort((a, b) => name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: 'base' }) || String(a.path).localeCompare(String(b.path))).map(c => c.path);
  }

  // ranked is paths in the order the kept order gives them: the ones it names first, in its order,
  // then the others as they came.
  function ranked(paths, order) {
    const at = new Map(list(order).map((p, i) => [p, i]));
    const rank = p => (at.has(p) ? at.get(p) : Infinity);
    return list(paths).map((p, i) => ({ p, i })).sort((a, b) => (rank(a.p) === rank(b.p) ? a.i - b.i : rank(a.p) - rank(b.p))).map(x => x.p);
  }

  // placed is the kept order after a section's paths were put in the order section gives.
  const placed = (order, section) => [...list(order).filter(p => isPath(p) && !list(section).includes(p)), ...list(section).filter(isPath)];

  return { COLORS, MAX_NAME, MAX_SHORT, numberOfKey, significantWords, avatarLabels, clean, byId, groupOf, nextId, nextColor, nextName, create, assign, unassign, rename, recolor, setCollapsed, setShort, setPinned, remove, move, prune, together, order, layout, moved, beforeOf, steady, ranked, placed };
})();

if (typeof module !== 'undefined') module.exports = wsgrouputil;
