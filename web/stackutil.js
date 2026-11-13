'use strict';
// stackutil.js: pure helpers of a ticket's stack, the groups of worktrees a ticket session split it
// into beside its space (<spaces>/<KEY>-stack/<group>): their order, where a path sits in one, what a
// group is called and the dot its state shows as. The workspace strip (workspaces.js) switches a
// ticket's tab between its space and its groups with them; wbutil, dashutil and agentutil resolve a
// group to its ticket. No DOM, so the node tests load it; the browser sees it as the global stackutil.

const stackutil = (() => {
  const KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
  const NT_KEY = /^nt-[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const isKey = k => typeof k === 'string' && (KEY.test(k) || (k.length <= 57 && NT_KEY.test(k)));
  const SUFFIX = '-stack';
  const trim = p => String(p == null ? '' : p).replace(/(.)\/+$/, '$1');

  // naturalCompare orders names as people count: G2 before G10, digits by value, the rest
  // case-insensitively, ties by the plain text.
  function naturalCompare(a, b) {
    const x = String(a == null ? '' : a), y = String(b == null ? '' : b);
    const xs = x.match(/\d+|\D+/g) || [], ys = y.match(/\d+|\D+/g) || [];
    for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
      const p = xs[i], q = ys[i], pn = /^\d/.test(p), qn = /^\d/.test(q);
      if (pn && qn) {
        const d = Number(p) - Number(q) || p.length - q.length;
        if (d) return d;
      } else {
        const d = p.toLowerCase().localeCompare(q.toLowerCase());
        if (d) return d;
      }
    }
    return xs.length - ys.length || (x < y ? -1 : x > y ? 1 : 0);
  }

  // parseStackPath tells where a path sits in a stack, <spaces>/<KEY>-stack[/<group>[/rest]], by its
  // folder names: {spaces, key, parent (<spaces>/<KEY>, the ticket's space), root (the stack's
  // folder), group ('' for the root itself), path (the group's folder, else the root), rest (what
  // lies below the group)}; null for any other path. Given spaces, the stack has to sit right in it.
  // Called with one argument, it is the path.
  function parseStackPath(spaces, path) {
    if (path === undefined) { path = spaces; spaces = ''; }
    const p = trim(path), want = spaces ? trim(spaces) : null;
    if (!p.startsWith('/')) return null;
    const segs = p.split('/');
    for (let i = 1; i < segs.length; i++) {
      const s = segs[i];
      if (!s.endsWith(SUFFIX) || !isKey(s.slice(0, -SUFFIX.length))) continue;
      const dir = segs.slice(0, i).join('/') || '/';
      if (want !== null && dir !== want) continue;
      const key = s.slice(0, -SUFFIX.length), at = dir === '/' ? '' : dir;
      const root = `${at}/${s}`, group = segs[i + 1] || '';
      return { spaces: dir, key, parent: `${at}/${key}`, root, group, path: group ? `${root}/${group}` : root, rest: segs.slice(i + 2).join('/') };
    }
    return null;
  }

  // stackName is what a group is called: its id, then the name the server took from its branch
  // ("G4 widget-sync"), the id alone when that is all it has. It takes /api/stacks's group
  // ({id, name}) or a project's stack ({group}).
  function stackName(g) {
    if (!g) return '';
    const id = String(g.id || g.group || ''), name = String(g.name || '');
    return name && name !== id ? (id ? `${id} ${name}` : name) : id;
  }

  // sortGroups orders groups by their id (id or group) naturally.
  const sortGroups = groups => (Array.isArray(groups) ? groups : []).filter(Boolean)
    .slice().sort((a, b) => naturalCompare(a.id || a.group, b.id || b.group));

  // groupDot is the dot a group of /api/stacks shows in the stack menu: 'attention' while the group
  // its PRs chain on merged (they need a retarget), else by its pull requests 'merged' (all merged),
  // 'open', 'draft' (only drafts open), 'closed' (none open or merged), else 'local' for one with
  // local work (uncommitted, or commits ahead) and '' for none.
  function groupDot(g) {
    if (!g) return '';
    if (g.onMerged) return 'attention';
    const prs = (Array.isArray(g.prs) ? g.prs : []).filter(Boolean);
    if (prs.length) {
      const st = pr => String(pr.state || '').toUpperCase();
      if (prs.every(pr => st(pr) === 'MERGED')) return 'merged';
      const open = prs.filter(pr => st(pr) === 'OPEN');
      if (open.some(pr => !pr.draft)) return 'open';
      if (open.length) return 'draft';
      if (!prs.some(pr => st(pr) === 'MERGED')) return 'closed';
      return 'merged';
    }
    const repos = (Array.isArray(g.repos) ? g.repos : []).filter(Boolean);
    return g.dirty || repos.some(r => r.dirty || r.ahead > 0) ? 'local' : '';
  }

  // DOT_WORDS say a groupDot in words, for its title.
  const DOT_WORDS = { attention: 'needs a retarget: the group it chains on merged', merged: 'merged', open: 'in review', draft: 'draft', closed: 'closed', local: 'local work, no pull request', '': 'no pull request' };

  return { naturalCompare, parseStackPath, stackName, sortGroups, groupDot, DOT_WORDS };
})();

if (typeof module !== 'undefined') module.exports = stackutil;
