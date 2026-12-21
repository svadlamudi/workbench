'use strict';
// grouputil.js: pure helpers for editor groups: the split layout tree, the tab lists, the saved
// layout and the Copy Path formats. No DOM, no Monaco; groups.js draws what these compute, and
// test/grouputil.test.js covers them.

(() => {
  // A layout node is a group leaf { g: id } or a split { d: 'h' | 'v', s: [weights], k: [nodes] }:
  // 'h' lays its children side by side (Split Right), 'v' stacks them (Split Down). The weights of a
  // split sum to 1.
  const MAX_GROUPS = 8, MAX_DEPTH = 6, MIN_WEIGHT = 0.05, MAX_TABS = 20;
  const GROUP_ID = /^g\d{1,4}$/;

  const leaf = g => ({ g });
  const isLeaf = n => !!n && typeof n.g === 'string';
  const clone = n => isLeaf(n) ? { g: n.g } : { d: n.d, s: [...n.s], k: n.k.map(clone) };

  function leaves(n, out = []) {
    if (isLeaf(n)) out.push(n.g); else for (const k of n.k) leaves(k, out);
    return out;
  }

  // pathTo is the child indices from the root to group g's leaf, null when g is not in the tree.
  function pathTo(n, g, path = []) {
    if (isLeaf(n)) return n.g === g ? path : null;
    for (let i = 0; i < n.k.length; i++) { const p = pathTo(n.k[i], g, [...path, i]); if (p) return p; }
    return null;
  }

  const nodeAt = (n, path) => path.reduce((m, i) => m.k[i], n);

  // normalize drops splits with one child, merges a split into a parent of the same direction and
  // rescales weights to sum 1.
  function normalize(n) {
    if (isLeaf(n)) return n;
    const k = [], s = [];
    n.k.forEach((c, i) => {
      c = normalize(c);
      if (!isLeaf(c) && c.d === n.d) c.k.forEach((cc, j) => { k.push(cc); s.push(n.s[i] * c.s[j]); });
      else { k.push(c); s.push(n.s[i]); }
    });
    if (k.length === 1) return k[0];
    const sum = s.reduce((a, b) => a + b, 0) || 1;
    return { d: n.d, s: s.map(w => w / sum), k };
  }

  // split puts new group ng next to g, after it (right of it or below it) unless before. Inside a
  // split of the same direction ng becomes g's sibling; g's share is halved between the two. A split
  // it refuses (too many groups, too deep) returns the tree unchanged: compare leaves to tell.
  function split(root, g, d, ng, before = false) {
    const r = clone(root), path = pathTo(r, g);
    if (!path || leaves(r).length >= MAX_GROUPS || leaves(r).includes(ng)) return r;
    const pair = before ? [leaf(ng), leaf(g)] : [leaf(g), leaf(ng)];
    if (!path.length) return { d, s: [0.5, 0.5], k: pair };
    const parent = nodeAt(r, path.slice(0, -1)), i = path[path.length - 1];
    if (parent.d === d) {
      const half = parent.s[i] / 2;
      parent.s.splice(i, 1, half, half);
      parent.k.splice(before ? i : i + 1, 0, leaf(ng));
    } else {
      if (path.length >= MAX_DEPTH) return r;
      parent.k[i] = { d, s: [0.5, 0.5], k: pair };
    }
    return r;
  }

  // remove takes group g out; the sibling before it (else after it) gets its space. The last group
  // stays.
  function remove(root, g) {
    const r = clone(root), path = pathTo(r, g);
    if (!path || !path.length) return r;
    const parent = nodeAt(r, path.slice(0, -1)), i = path[path.length - 1];
    const w = parent.s[i];
    parent.k.splice(i, 1); parent.s.splice(i, 1);
    parent.s[Math.max(0, i - 1)] += w;
    return normalize(r);
  }

  // resize sets the weights of the split at path (as groups.js reports a sash drag), keeping every
  // child at MIN_WEIGHT or more.
  function resize(root, path, weights) {
    const r = clone(root), n = nodeAt(r, path);
    if (isLeaf(n) || weights.length !== n.k.length || weights.some(w => !(w > 0))) return r;
    const sum = weights.reduce((a, b) => a + b, 0);
    n.s = weights.map(w => Math.max(MIN_WEIGHT, w / sum));
    const s2 = n.s.reduce((a, b) => a + b, 0);
    n.s = n.s.map(w => w / s2);
    return r;
  }

  // sashMove is the children's sizes after dragging the sash before child i by delta pixels: the two
  // children it separates trade size, neither going under min. Too small for that, nothing moves.
  function sashMove(px, i, delta, min) {
    const out = [...px], lo = min - px[i - 1], hi = px[i] - min;
    if (!(i > 0 && i < px.length) || lo > hi) return out;
    const d = Math.max(lo, Math.min(hi, delta));
    out[i - 1] += d; out[i] -= d;
    return out;
  }

  // rects lays the tree out in the unit square: group id → {x, y, w, h}.
  function rects(n, box = { x: 0, y: 0, w: 1, h: 1 }, out = new Map()) {
    if (isLeaf(n)) { out.set(n.g, box); return out; }
    let at = 0;
    n.k.forEach((c, i) => {
      const part = n.d === 'h' ? { x: box.x + at * box.w, y: box.y, w: n.s[i] * box.w, h: box.h }
        : { x: box.x, y: box.y + at * box.h, w: box.w, h: n.s[i] * box.h };
      at += n.s[i];
      rects(c, part, out);
    });
    return out;
  }

  // neighbour is the group next to g in a direction ('left', 'right', 'up', 'down'): the nearest
  // one on that side, overlapping g the most. null at the edge.
  function neighbour(root, g, dir) {
    const all = rects(root), me = all.get(g), eps = 1e-6;
    if (!me) return null;
    let best = null, bestKey = null;
    for (const [id, r] of all) {
      if (id === g) continue;
      let gap, overlap;
      if (dir === 'right' || dir === 'left') {
        gap = dir === 'right' ? r.x - (me.x + me.w) : me.x - (r.x + r.w);
        overlap = Math.min(me.y + me.h, r.y + r.h) - Math.max(me.y, r.y);
      } else {
        gap = dir === 'down' ? r.y - (me.y + me.h) : me.y - (r.y + r.h);
        overlap = Math.min(me.x + me.w, r.x + r.w) - Math.max(me.x, r.x);
      }
      if (gap < -eps || overlap <= eps) continue;
      const key = [Math.round(gap * 1e6), -overlap];
      if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) { best = id; bestKey = key; }
    }
    return best;
  }

  // validTree checks a stored layout tree: leaves with unique string ids, splits of two or more
  // children with positive weights, not too deep. Returns the normalized tree or null.
  function validTree(n) {
    const seen = new Set();
    const ok = (m, depth) => {
      if (isLeaf(m)) { if (seen.has(m.g) || !m.g) return false; seen.add(m.g); return true; }
      return !!m && (m.d === 'h' || m.d === 'v') && Array.isArray(m.k) && Array.isArray(m.s) && m.k.length >= 2 &&
        m.k.length === m.s.length && depth < MAX_DEPTH && m.s.every(w => typeof w === 'number' && w > 0 && isFinite(w)) &&
        m.k.every(c => ok(c, depth + 1));
    };
    try { return ok(n, 0) && seen.size <= MAX_GROUPS ? normalize(clone(n)) : null; } catch { return null; }
  }

  // ---- tabs

  // A tab is a file's editor or its review (diff) view; a group holds each at most once. Its key is
  // the path for a file tab and "review:" + path for a review tab (paths are absolute).
  const REVIEW = 'review:';
  const tabKey = (path, kind) => (kind === 'review' ? REVIEW + path : path);
  const keyPath = key => (key.startsWith(REVIEW) ? key.slice(REVIEW.length) : key);
  const keyKind = key => (key.startsWith(REVIEW) ? 'review' : 'file');

  // insertTab puts key after the tab after (at the end without one); an open tab stays put.
  function insertTab(tabs, key, after) {
    if (tabs.includes(key)) return tabs;
    const i = tabs.indexOf(after);
    return i < 0 ? [...tabs, key] : [...tabs.slice(0, i + 1), key, ...tabs.slice(i + 1)];
  }

  // replaceTab puts key where old is (a preview tab reused); if key is open already, old just goes.
  function replaceTab(tabs, old, key) {
    if (old === key) return [...tabs];
    if (tabs.includes(key)) return tabs.filter(k => k !== old);
    return tabs.map(k => (k === old ? key : k));
  }

  // moveTab moves key to index, an insertion point counted in tabs before the move (a drop
  // between two tabs reports the index of the one after it).
  function moveTab(tabs, key, index) {
    const from = tabs.indexOf(key);
    if (from < 0) return [...tabs];
    const rest = tabs.filter(k => k !== key), at = Math.max(0, Math.min(rest.length, index > from ? index - 1 : index));
    return [...rest.slice(0, at), key, ...rest.slice(at)];
  }

  // dropIndex is the insertion point for a drop at x over tabs whose horizontal centres are mids.
  const dropIndex = (mids, x) => mids.filter(m => m < x).length;

  // pinnedFirst keeps pinned tabs at the left, each part in its order.
  const pinnedFirst = (tabs, pinned) => [...tabs.filter(p => pinned.has(p)), ...tabs.filter(p => !pinned.has(p))];

  // closeSet lists the tabs a tab menu action closes, for the tab at: 'others', 'left', 'right',
  // 'unmodified' and 'allButPinned' keep pinned tabs, 'all' closes them too. modified(key) is true
  // for tabs 'unmodified' keeps (unsaved edits).
  function closeSet(kind, tabs, at, { pinned = new Set(), modified = () => false } = {}) {
    const i = tabs.indexOf(at), free = p => !pinned.has(p);
    switch (kind) {
      case 'others': return tabs.filter(p => p !== at && free(p));
      case 'left': return i < 0 ? [] : tabs.slice(0, i).filter(free);
      case 'right': return i < 0 ? [] : tabs.slice(i + 1).filter(free);
      case 'unmodified': return tabs.filter(p => free(p) && !modified(p));
      case 'allButPinned': return tabs.filter(free);
      case 'all': return [...tabs];
      default: return [];
    }
  }

  // nextActive is the tab shown once the tabs in closing are closed: the current one if it stays,
  // else the nearest remaining tab to its right, else to its left (Workbench's choice so far).
  function nextActive(tabs, closing, current) {
    const gone = new Set(closing);
    if (current && !gone.has(current) && tabs.includes(current)) return current;
    const i = Math.max(0, tabs.indexOf(current));
    for (let j = i; j < tabs.length; j++) if (!gone.has(tabs[j])) return tabs[j];
    for (let j = i - 1; j >= 0; j--) if (!gone.has(tabs[j])) return tabs[j];
    return null;
  }

  // evict lists the tabs to close so that at most max stay: least recently used first (mru holds
  // keys, most recent first), never pinned, modified or kept ones.
  function evict(tabs, max, { mru = [], pinned = new Set(), modified = () => false, keep = null } = {}) {
    const over = tabs.length - max;
    if (over <= 0) return [];
    const rank = p => { const i = mru.indexOf(p); return i < 0 ? Infinity : i; };
    return tabs.filter(p => p !== keep && !pinned.has(p) && !modified(p)).sort((a, b) => rank(b) - rank(a)).slice(0, over);
  }

  // labels names each tab by its file name, adding as many parent directories as it takes to tell
  // apart files of the same name: path → {name, hint}.
  function labels(paths) {
    const out = new Map(), parts = p => p.split('/').filter(Boolean);
    const byName = new Map();
    for (const p of new Set(paths)) { const n = parts(p).pop() || p; if (!byName.has(n)) byName.set(n, []); byName.get(n).push(p); }
    for (const [name, ps] of byName) {
      if (ps.length === 1) { out.set(ps[0], { name, hint: '' }); continue; }
      let depth = 1;
      const hint = (p, d) => parts(p).slice(0, -1).slice(-d).join('/');
      while (depth < 8 && new Set(ps.map(p => hint(p, depth))).size < ps.length) depth++;
      for (const p of ps) out.set(p, { name, hint: hint(p, depth) });
    }
    return out;
  }

  // pickGroup is where a navigation to key opens: the group showing that tab already (the active
  // group first), else the active group. groups are [{id, shown: key of its visible tab}].
  function pickGroup(groups, activeId, key) {
    const showing = groups.filter(g => g.shown === key).map(g => g.id);
    return showing.includes(activeId) ? activeId : showing[0] || activeId;
  }

  // ---- the saved layout (store key layout.<pid>)
  //
  // {v: 1, active: <group id>, root: <tree>}, where a group leaf is
  // {g: id, a: <visible tab's path>, ak?: 'review', tabs: [{p: path, k?: 'review', pin?: 1, pv?: 1,
  // v?: <Monaco view state>, c?: [line, col], m?: <Markdown mode>}]} (c: 0-based caret, for when v
  // can't be restored, and where a review tab lands; m: the preview mode picked for the file in that
  // kind of tab).

  const round = w => Math.round(w * 1000) / 1000;
  const plainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const goodPath = p => typeof p === 'string' && p.length > 1 && p.length < 4096 && p.startsWith('/') && !p.includes('\0');
  const goodCaret = c => Array.isArray(c) && c.length === 2 && c.every(n => Number.isInteger(n) && n >= 0 && n < 1e7);
  const goodView = v => { try { return plainObject(v) && JSON.stringify(v).length <= 20000; } catch { return false; } };
  const MD_MODES = ['source', 'split', 'preview'];
  const goodMd = m => MD_MODES.includes(m);

  // layoutOf builds what is saved from the tree and the groups: id → {active: key, tabs: [{key,
  // pinned, preview, view, caret, md}]}.
  function layoutOf(root, groups, active) {
    const ser = n => {
      if (!isLeaf(n)) return { d: n.d, s: n.s.map(round), k: n.k.map(ser) };
      const g = groups.get(n.g) || { tabs: [] };
      const out = { g: n.g, tabs: g.tabs.map(t => {
        const e = { p: keyPath(t.key) };
        if (keyKind(t.key) === 'review') e.k = 'review';
        if (t.pinned) e.pin = 1;
        if (t.preview) e.pv = 1;
        if (t.view && goodView(t.view)) e.v = t.view;
        if (t.caret && goodCaret(t.caret)) e.c = t.caret;
        if (goodMd(t.md)) e.m = t.md;
        return e;
      }) };
      if (g.active) { out.a = keyPath(g.active); if (keyKind(g.active) === 'review') out.ak = 'review'; }
      return out;
    };
    return { v: 1, active, root: ser(root) };
  }

  // validLayout checks a saved layout, every tab included, and returns {root, active, groups: Map(id
  // → {active: key|null, tabs: [{key, path, kind, pinned, preview, view, caret, md}]})} or null. Bad
  // tab entries are dropped, duplicates too, and bad fields of good ones; a group keeps at most
  // MAX_TABS (pinned ones first).
  function validLayout(saved, maxTabs = MAX_TABS) {
    try {
      if (!plainObject(saved) || saved.v !== 1 || !plainObject(saved.root)) return null;
      const strip = n => (plainObject(n) ? (typeof n.g === 'string' ? { g: n.g } : { d: n.d, s: n.s, k: Array.isArray(n.k) ? n.k.map(strip) : n.k }) : n);
      const root = validTree(strip(saved.root));
      if (!root || !leaves(root).every(id => GROUP_ID.test(id))) return null;
      const byId = new Map();
      const walk = n => { if (typeof n.g === 'string') byId.set(n.g, n); else n.k.forEach(walk); };
      walk(saved.root);
      const groups = new Map();
      for (const id of leaves(root)) {
        const src = byId.get(id), seen = new Set(), tabs = [];
        for (const e of Array.isArray(src.tabs) ? src.tabs : []) {
          if (!plainObject(e) || !goodPath(e.p) || (e.k != null && e.k !== 'file' && e.k !== 'review')) continue;
          const kind = e.k === 'review' ? 'review' : 'file', key = tabKey(e.p, kind);
          if (seen.has(key)) continue;
          seen.add(key);
          tabs.push({ key, path: e.p, kind, pinned: !!e.pin, preview: !!e.pv && !e.pin, view: goodView(e.v) ? e.v : null, caret: goodCaret(e.c) ? e.c : null,
            md: goodMd(e.m) ? e.m : null });
        }
        const kept = [...tabs.filter(t => t.pinned), ...tabs.filter(t => !t.pinned)].slice(0, maxTabs);
        const want = goodPath(src.a) ? tabKey(src.a, src.ak === 'review' ? 'review' : 'file') : null;
        const previews = kept.filter(t => t.preview);
        for (const t of previews.slice(0, -1)) t.preview = false; // one preview tab per group
        groups.set(id, { active: kept.some(t => t.key === want) ? want : kept.length ? kept[0].key : null, tabs: kept });
      }
      const active = leaves(root).includes(saved.active) ? saved.active : leaves(root)[0];
      return { root, active, groups };
    } catch {
      return null;
    }
  }

  // savedSpot is where a saved layout leaves the editor: its active group's visible tab, {path, kind,
  // line} (the caret's line, 0-based, null when unknown); null without one.
  function savedSpot(saved) {
    const s = validLayout(saved), g = s && s.groups.get(s.active), t = g && g.tabs.find(x => x.key === g.active);
    return t ? { path: t.path, kind: t.kind, line: t.caret ? t.caret[0] : null } : null;
  }

  // migrate turns the single tab strip saved before groups (tabs.<pid>: [{path, line, col}],
  // active.<pid>: path) into a saved layout of one group, or null when there is nothing to keep.
  function migrate(tabs, active) {
    if (!Array.isArray(tabs)) return null;
    const out = [], seen = new Set();
    for (const t of tabs) {
      if (!plainObject(t) || !goodPath(t.path) || seen.has(t.path)) continue;
      seen.add(t.path);
      const c = [Number.isInteger(t.line) && t.line >= 0 ? t.line : 0, Number.isInteger(t.col) && t.col >= 0 ? t.col : 0];
      out.push({ p: t.path, c });
    }
    if (!out.length) return null;
    const a = out.some(t => t.p === active) ? active : out[0].p;
    return { v: 1, active: 'g1', root: { g: 'g1', a, tabs: out.slice(-MAX_TABS) } };
  }

  // ---- Copy Path/Reference formats

  // lineSpan is the 1-based lines a selection covers: {startLine, endLine, endColumn}. A selection
  // ending at column 1 of a later line leaves that line out, as in IntelliJ.
  function lineSpan(sel) {
    const a = sel.startLine;
    let b = sel.endLine;
    if (b > a && sel.endColumn === 1) b--;
    return [a, b];
  }
  const spanText = (a, b) => (a === b ? `${a}` : `${a}-${b}`);

  // relTo is path relative to root, or path itself when it lies elsewhere.
  const relTo = (path, root) => (root && path.startsWith(root.replace(/\/$/, '') + '/') ? path.slice(root.replace(/\/$/, '').length + 1) : path);

  // openFailText is what a file that would not open says: the path inside its project (the bare
  // name outside one) and the reason in plain words, never the system call or the path on disk.
  function openFailText(path, root, err) {
    const inside = relTo(path, root), rel = inside === path ? path.slice(path.lastIndexOf('/') + 1) : inside;
    const said = String((err && err.message) || err || '').trim();
    if (/no such file or directory|\bnot found\b/i.test(said)) return `${rel} isn't in this worktree any more`;
    const why = said.replace(/^[a-z]+ \/\S*: /, '').split(path).join(rel);
    return why ? `Cannot open ${rel}: ${why}` : `Cannot open ${rel}`;
  }

  // deepLink is a Workbench link to lines a..b (1-based) of path in project pid: l= marks lines, c=
  // only places the caret (app.js stateHash's scheme).
  function deepLink(base, pid, path, a, b, mark) {
    const q = new URLSearchParams({ p: pid, f: path });
    if (mark) q.set('l', spanText(a, b)); else q.set('c', String(a));
    return base + '#' + q.toString();
  }

  // githubLink adds line anchors to a GitHub blob URL (GET /api/git/remote's blob); Markdown needs
  // ?plain=1 for anchors to work.
  function githubLink(blob, path, a, b) {
    const plain = /\.(md|markdown|mdx)$/i.test(path) ? '?plain=1' : '';
    const lines = a ? `#L${a}${b && b !== a ? `-L${b}` : ''}` : '';
    return blob + plain + lines;
  }

  // viewCursor reads the primary cursor of a saved Monaco view state: {startLine, endLine,
  // endColumn, line, column, empty} (1-based; empty: no text selected), or null.
  function viewCursor(view) {
    const c = view && Array.isArray(view.cursorState) ? view.cursorState[0] : null;
    const pos = c && c.position, start = c && (c.selectionStart || c.position);
    if (!pos || !Number.isInteger(pos.lineNumber) || !start || !Number.isInteger(start.lineNumber)) return null;
    const startFirst = start.lineNumber < pos.lineNumber || (start.lineNumber === pos.lineNumber && start.column <= pos.column);
    const [s, e] = startFirst ? [start, pos] : [pos, start];
    const empty = s.lineNumber === e.lineNumber && s.column === e.column;
    return { startLine: s.lineNumber, endLine: e.lineNumber, endColumn: e.column, line: pos.lineNumber, column: pos.column, empty };
  }

  const grouputil = {
    MAX_GROUPS, MAX_TABS, leaf, isLeaf, leaves, pathTo, split, remove, resize, sashMove, rects, neighbour, normalize, validTree,
    tabKey, keyPath, keyKind, insertTab, replaceTab, moveTab, dropIndex, pinnedFirst, closeSet, nextActive, evict, labels, pickGroup,
    layoutOf, validLayout, savedSpot, migrate, lineSpan, spanText, relTo, openFailText, deepLink, githubLink, viewCursor,
  };
  if (typeof module !== 'undefined') module.exports = grouputil;
  else window.grouputil = grouputil;
})();
