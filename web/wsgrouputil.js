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

  // clean keeps the stored groups that make sense: a known id once, a name, a colour of COLORS, and
  // each path in the first group naming it.
  function clean(stored) {
    const ids = new Set(), seen = new Set(), out = [];
    for (const g of list(stored)) {
      if (!g || !ID.test(g.id) || ids.has(g.id)) continue;
      ids.add(g.id);
      const paths = list(g.paths).filter(p => isPath(p) && !seen.has(p) && !!seen.add(p));
      out.push({ id: g.id, name: cleanName(g.name) || 'Group', color: COLORS.includes(g.color) ? g.color : COLORS[0], collapsed: !!g.collapsed, paths });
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

  return { COLORS, MAX_NAME, clean, byId, groupOf, nextId, nextColor, nextName, create, assign, unassign, rename, recolor, setCollapsed, remove, move, prune, together, order, layout };
})();

if (typeof module !== 'undefined') module.exports = wsgrouputil;
