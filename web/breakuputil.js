'use strict';
// breakuputil.js: pure helpers of Break Up Changes (breakup.js), which splits a workspace's changes
// (GET /api/stacks/breakup) into pieces, each a group of its stack: the plan the dialog edits
// ({pieces: [{title, files, why}], left}, left the files in no piece), made from the changes or from
// a proposal (POST /api/stacks/breakup/propose); moving files, adding, removing and reordering
// pieces; what each piece will be (its group, branch and what each repo starts on, as the server works
// them out), what is in the way of making them, the words that say what will happen, the request
// (POST /api/stacks/breakup) and how that went. No DOM, so the node tests load it; the browser sees it
// as the global breakuputil.

const breakuputil = (() => {
  const MAX_PIECES = 20;  // the server's breakupMaxPieces
  const MAX_TITLE = 120;  // characters of a title, the server's breakupMaxTitle
  const MAX_SLUG = 40;    // the server's breakupMaxSlug
  const STACKED = 'stacked', SEPARATE = 'separate';
  const STATUS_WORDS = { A: 'added', M: 'modified', D: 'deleted', T: 'type changed' };

  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, one, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

  // filesOf are the changes' paths in their order.
  const filesOf = changes => list(changes && changes.files).map(f => f.path);

  // fresh is the plan before any piece: every file left.
  const fresh = changes => ({ pieces: [], left: filesOf(changes) });

  // fromProposal is the plan a proposal makes: its pieces, each file the changes have in its first
  // piece only, pieces left empty dropped, the files no piece took left.
  function fromProposal(changes, proposal) {
    const known = new Set(filesOf(changes)), seen = new Set(), pieces = [];
    for (const p of list(proposal && proposal.pieces).slice(0, MAX_PIECES)) {
      const files = list(p && p.files).filter(f => known.has(f) && !seen.has(f) && !!seen.add(f));
      if (files.length) pieces.push({ title: String((p && p.title) || '').slice(0, MAX_TITLE), files, why: String((p && p.why) || '') });
    }
    return { pieces, left: filesOf(changes).filter(f => !seen.has(f)) };
  }

  // ordered sorts paths as the changes list them.
  function ordered(changes, paths) {
    const at = new Map(filesOf(changes).map((f, i) => [f, i]));
    return [...paths].sort((a, b) => (at.get(a) ?? 1e9) - (at.get(b) ?? 1e9));
  }

  // move puts paths into piece to (-1 for none), out of wherever they were; a new plan.
  function move(changes, plan, paths, to) {
    const going = new Set(paths);
    const keep = files => files.filter(f => !going.has(f));
    const pieces = plan.pieces.map(p => ({ ...p, files: keep(p.files) }));
    let left = keep(plan.left);
    if (to >= 0 && to < pieces.length) pieces[to].files = ordered(changes, [...pieces[to].files, ...going]);
    else left = ordered(changes, [...left, ...going]);
    return { pieces, left };
  }

  // addPiece adds an empty piece at the end, with paths moved into it when given.
  function addPiece(changes, plan, title = '', paths = []) {
    if (plan.pieces.length >= MAX_PIECES) return plan;
    const next = { pieces: [...plan.pieces, { title, files: [], why: '' }], left: plan.left };
    return paths.length ? move(changes, next, paths, next.pieces.length - 1) : next;
  }

  // removePiece drops piece i, its files left.
  function removePiece(changes, plan, i) {
    const p = plan.pieces[i];
    if (!p) return plan;
    return { pieces: plan.pieces.filter((_, j) => j !== i), left: ordered(changes, [...plan.left, ...p.files]) };
  }

  // shiftPiece moves piece i one place earlier (dir -1) or later (1).
  function shiftPiece(plan, i, dir) {
    const j = i + dir;
    if (!plan.pieces[i] || j < 0 || j >= plan.pieces.length) return plan;
    const pieces = [...plan.pieces];
    [pieces[i], pieces[j]] = [pieces[j], pieces[i]];
    return { pieces, left: plan.left };
  }

  const retitle = (plan, i, title) => ({ pieces: plan.pieces.map((p, j) => (j === i ? { ...p, title } : p)), left: plan.left });

  // slugOf is a branch's part after the prefix, as the server makes it of a title (breakupSlug).
  function slugOf(title) {
    let slug = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (slug.length > MAX_SLUG) {
      slug = slug.slice(0, MAX_SLUG);
      const i = slug.lastIndexOf('-');
      if (i > MAX_SLUG / 2) slug = slug.slice(0, i);
      slug = slug.replace(/^-+|-+$/g, '');
    }
    return slug;
  }

  // groupIds are the ids n pieces get from the changes' next: G and the numbers on from it.
  function groupIds(changes, n) {
    const m = /^G(\d+)$/.exec(String((changes && changes.next) || 'G1')), start = m ? Number(m[1]) : 1, taken = new Set(list(changes && changes.groups));
    const out = [];
    for (let i = start; out.length < n; i++) if (!taken.has('G' + i)) out.push('G' + i);
    return out;
  }

  // repoOf is a path's repo, its first part.
  const repoOf = path => String(path).split('/')[0];

  // totals counts paths' lines added and deleted, as the changes have them.
  function totals(changes, paths) {
    const by = new Map(list(changes && changes.files).map(f => [f.path, f]));
    let add = 0, del = 0;
    for (const p of paths) { const f = by.get(p); if (f) { add += f.add || 0; del += f.del || 0; } }
    return { files: paths.length, add, del };
  }

  // preview is what each piece will be, as the server will make it: its group, title, branch (the
  // prefix and its title's slug, made unique as the server does) and per repo what it starts on, the
  // group of the last earlier piece in that repo when stacked, else the repo's base; and its totals.
  function preview(changes, plan, mode) {
    const ids = groupIds(changes, plan.pieces.length), taken = new Set(), last = new Map();
    const bases = new Map(list(changes && changes.repos).map(r => [r.repo, r.base || 'main']));
    return plan.pieces.map((p, i) => {
      const base = slugOf(p.title);
      let slug = base || `part-${i + 1}`;
      for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
      taken.add(slug);
      const repos = [...new Set(p.files.map(repoOf))].sort().map(repo => {
        const on = mode === STACKED && last.has(repo) ? last.get(repo) : '';
        return { repo, on, base: on || bases.get(repo) || 'main' };
      });
      for (const r of repos) last.set(r.repo, ids[i]);
      return { id: ids[i], title: p.title, branch: String((changes && changes.prefix) || '') + slug, repos, ...totals(changes, p.files) };
    });
  }

  // check says what stands in the way of making the plan's pieces, '' for nothing.
  function check(plan) {
    if (!plan.pieces.length) return 'Add a piece first';
    if (plan.pieces.length > MAX_PIECES) return `At most ${MAX_PIECES} pieces`;
    const i = plan.pieces.findIndex(p => !p.files.length);
    if (i >= 0) return `Piece ${i + 1} has no files: move some in or remove it`;
    const j = plan.pieces.findIndex(p => !String(p.title).trim());
    if (j >= 0) return `Piece ${j + 1} needs a title: it is the commit's subject`;
    const k = plan.pieces.findIndex(p => String(p.title).trim().length > MAX_TITLE);
    if (k >= 0) return `Piece ${k + 1}'s title is longer than ${MAX_TITLE} characters`;
    return '';
  }

  // planText says what making the pieces will do.
  function planText(changes, plan, mode) {
    const n = plan.pieces.length;
    if (!n) return 'Put the changed files into pieces, by hand or with Suggest Pieces.';
    const ids = groupIds(changes, n), root = String((changes && changes.root) || '').split('/').pop() || 'the stack';
    const span = n === 1 ? ids[0] : `${ids[0]}–${ids[n - 1]}`;
    const how = mode === STACKED ? 'each branched off the piece before it in its repo' : 'each branched off its repo\'s base on its own';
    const left = plan.left.length ? ` ${plural(plan.left.length, 'file')} in no piece ${plan.left.length === 1 ? 'stays' : 'stay'} in the workspace alone.` : '';
    return `Makes ${span} in ${root}, ${plural(n, 'piece')} ${how}, one commit each.${left} The workspace itself stays as it is.`;
  }

  // body is POST /api/stacks/breakup's request.
  const body = (ws, mode, plan) => ({ ws, mode, pieces: plan.pieces.map(p => ({ title: String(p.title).trim(), files: p.files })) });

  // outcome reads the answer of a route of the break-up ({ok, status, json, text}): ok, the error,
  // the groups made, notes and the branches in the way.
  function outcome(r) {
    const j = (r && r.json) || {};
    const ok = !!(r && r.ok) && !j.error;
    return { ok, status: (r && r.status) || 0, error: ok ? '' : String(j.error || (r && r.text) || 'no answer'), groups: list(j.groups), notes: list(j.notes).map(String),
      collisions: list(j.collisions).map(String), pieces: list(j.pieces), note: String(j.note || '') };
  }

  // summary is the changes' head line: files, repos, lines and the base.
  function summary(changes) {
    const files = list(changes && changes.files), repos = list(changes && changes.repos);
    const t = totals(changes, files.map(f => f.path)), bases = [...new Set(repos.map(r => r.base).filter(Boolean))];
    return `${plural(t.files, 'file')} in ${repos.map(r => r.repo).join(', ') || 'no repo'} · +${t.add.toLocaleString('en-US')} −${t.del.toLocaleString('en-US')}${bases.length ? ` · against ${bases.join(', ')}` : ''}`;
  }

  // rangeOf are the items of order from a to b, both in, either way round; [b] when a is not there.
  function rangeOf(order, a, b) {
    const i = order.indexOf(a), j = order.indexOf(b);
    if (i < 0 || j < 0) return j < 0 ? [] : [b];
    return order.slice(Math.min(i, j), Math.max(i, j) + 1);
  }

  // offered says whether Break Up Changes takes the workspace at path: a folder right in spaces (the
  // profile's spaces_dir, ~ for the home folder), not a stack's or a group's; with spaces unknown, any
  // workspace not a group.
  function offered(path, spaces, inGroup) {
    if (!path || inGroup) return false;
    const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~').replace(/\/+$/, '');
    const parent = tilde(path).split('/').slice(0, -1).join('/'), name = tilde(path).split('/').pop();
    if (!name || name.endsWith('-stack') || /-stack$/.test(parent)) return false;
    return !spaces || parent === tilde(spaces);
  }

  return { MAX_PIECES, MAX_TITLE, STACKED, SEPARATE, STATUS_WORDS, filesOf, fresh, fromProposal, move, addPiece, removePiece, shiftPiece, retitle, slugOf, groupIds,
    repoOf, totals, preview, check, planText, body, outcome, summary, rangeOf, offered };
})();

if (typeof module !== 'undefined') module.exports = breakuputil;
