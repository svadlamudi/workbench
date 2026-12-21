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
  // prefix and its title's slug, made unique as the server does; '' until it has a title, so the
  // dialog never shows a name the branch will not get) and per repo what it starts on, the
  // group of the last earlier piece in that repo when stacked, else the repo's base; and its totals.
  function preview(changes, plan, mode) {
    const ids = groupIds(changes, plan.pieces.length), taken = new Set(), last = new Map();
    const bases = new Map(list(changes && changes.repos).map(r => [r.repo, r.base || 'main']));
    return plan.pieces.map((p, i) => {
      const base = slugOf(p.title);
      let slug = base;
      for (let n = 2; slug && taken.has(slug); n++) slug = `${base}-${n}`;
      if (slug) taken.add(slug);
      const repos = [...new Set(p.files.map(repoOf))].sort().map(repo => {
        const on = mode === STACKED && last.has(repo) ? last.get(repo) : '';
        return { repo, on, base: on || bases.get(repo) || 'main' };
      });
      for (const r of repos) last.set(r.repo, ids[i]);
      return { id: ids[i], title: p.title, branch: slug ? String((changes && changes.prefix) || '') + slug : '', repos, ...totals(changes, p.files) };
    });
  }

  // check says what stands in the way of making the plan's pieces, '' for nothing.
  // blocker is what stands in the way, and where: {why, at (the piece's index, -1 for none), field
  // ('title' when its title is what to fix, 'files' when its files are, '' otherwise)}.
  function blocker(plan) {
    if (!plan.pieces.length) return { why: 'Add a group first', at: -1, field: '' };
    if (plan.pieces.length > MAX_PIECES) return { why: `At most ${MAX_PIECES} groups`, at: -1, field: '' };
    const i = plan.pieces.findIndex(p => !p.files.length);
    if (i >= 0) return { why: `Group ${i + 1} has no files: move some in or remove it`, at: i, field: 'files' };
    const j = plan.pieces.findIndex(p => !String(p.title).trim());
    if (j >= 0) return { why: `Group ${j + 1} needs a title: it is the commit's subject`, at: j, field: 'title' };
    const k = plan.pieces.findIndex(p => String(p.title).trim().length > MAX_TITLE);
    if (k >= 0) return { why: `Group ${k + 1}'s title is longer than ${MAX_TITLE} characters`, at: k, field: 'title' };
    return { why: '', at: -1, field: '' };
  }
  const check = plan => blocker(plan).why;

  // planText says what making the pieces will do.
  function planText(changes, plan, mode) {
    const n = plan.pieces.length;
    if (!n) return 'Put the changed files into groups, by hand or with Suggest groups.';
    const ids = groupIds(changes, n), span = n === 1 ? ids[0] : `${ids[0]}–${ids[n - 1]}`;
    const how = mode === STACKED ? (n === 1 ? 'on a branch of its own' : 'each on a branch off the group before it') : (n === 1 ? 'on a branch of its own' : 'each on its own branch off the base');
    const left = plan.left.length ? ` ${plural(plan.left.length, 'file')} in no group ${plan.left.length === 1 ? 'stays' : 'stay'} in the workspace alone.` : '';
    return `Creates ${plural(n, 'group')} (${span}), ${how}, one commit each.${left} The workspace itself stays as it is.`;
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
  function offered(path, spaces, inGroup, prs = 0, key = '') { return !whyNot(path, spaces, inGroup, prs, key); }

  // whyNot says why Break Up Changes does not take the workspace at path, '' when it does. A spaces
  // folder written with ~ matches whatever the home folder is (the page does not know it): the
  // workspace's folder has to end with what follows the ~. One written whole has to be the folder.
  // A ticket with PRs (prs, its key) is past it: a change is broken up before its first PR (A2-L38).
  function whyNot(path, spaces, inGroup, prs = 0, key = '') {
    const why = placeWhyNot(path, spaces, inGroup);
    if (why || !(prs > 0)) return why;
    return `${key || 'This ticket'} already has PRs: a change is broken up before its first PR`;
  }
  function placeWhyNot(path, spaces, inGroup) {
    if (!path) return 'Open a workspace first';
    const clean = p => String(p || '').replace(/\/+$/, '');
    const parent = clean(path).split('/').slice(0, -1).join('/'), name = clean(path).split('/').pop();
    if (inGroup || !name || name.endsWith('-stack') || /-stack$/.test(parent)) return 'A group is already split: break up the ticket\'s own space';
    const want = clean(spaces);
    if (!want) return '';
    const inSpaces = want === '~' || want.startsWith('~/') ? parent.endsWith(want.slice(1)) && parent.length > want.length - 1 : parent === want;
    return inSpaces ? '' : 'Only a ticket\'s workspace (a folder of your spaces folder) can be broken up';
  }

  // ---- the answer as it streams in

  // partial reads JSON cut short anywhere, s from i: {v, i, done}, done false when s ended inside it.
  // A string cut short is what it holds so far, an array or object what it has so far, a cut number
  // or literal undefined; closed holds the arrays and objects that ended. Anything that is no JSON
  // throws.
  function partial(s, i, closed) {
    const ws = () => { while (i < s.length && ' \t\r\n'.includes(s[i])) i++; };
    ws();
    if (i >= s.length) return { v: undefined, i, done: false };
    const c = s[i];
    if (c === '"') {
      let out = '';
      for (i++; i < s.length; i++) {
        const ch = s[i];
        if (ch === '"') return { v: out, i: i + 1, done: true };
        if (ch !== '\\') { out += ch; continue; }
        if (i + 1 >= s.length) break;
        const e = s[++i];
        if (e === 'u') {
          if (i + 4 >= s.length) break;
          out += String.fromCharCode(parseInt(s.slice(i + 1, i + 5), 16));
          i += 4;
        } else out += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[e] || e;
      }
      return { v: out, i: s.length, done: false };
    }
    if (c === '[' || c === '{') {
      const arr = c === '[', v = arr ? [] : {};
      for (i++; ;) {
        ws();
        if (i >= s.length) return { v, i, done: false };
        if (s[i] === (arr ? ']' : '}')) { closed.add(v); return { v, i: i + 1, done: true }; }
        let key = '';
        if (!arr) {
          const k = partial(s, i, closed);
          if (typeof k.v !== 'string') throw new Error('a key must be a string');
          if (!k.done) return { v, i: k.i, done: false };
          key = k.v;
          i = k.i;
          ws();
          if (i >= s.length) return { v, i, done: false };
          if (s[i++] !== ':') throw new Error('a key needs a colon');
        }
        const x = partial(s, i, closed);
        if (x.v !== undefined) { if (arr) v.push(x.v); else v[key] = x.v; }
        if (!x.done) return { v, i: x.i, done: false };
        i = x.i;
        ws();
        if (i >= s.length) return { v, i, done: false };
        if (s[i] === ',') i++;
        else if (s[i] !== (arr ? ']' : '}')) throw new Error('a list needs commas');
      }
    }
    const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)/.exec(s.slice(i));
    if (!m) throw new Error('no JSON value');
    if (i + m[0].length >= s.length) return { v: undefined, i: s.length, done: false };
    return { v: JSON.parse(m[0]), i: i + m[0].length, done: true };
  }

  // forming reads the groups out of the answer Claude is writing, cut short anywhere: {groups: [{id,
  // title, files, forming}], note}, ids as the groups will get them, files null until the group's list
  // of them has started, the last one forming while its object is open; null while no answer object has started, or when what follows its start is no
  // JSON (the page shows the raw text then).
  function forming(changes, text) {
    const at = String(text || '').search(/\{\s*"(?:pieces|note)"/);
    if (at < 0) return null;
    const closed = new Set();
    let r;
    try { r = partial(text, at, closed); } catch { return null; }
    const o = r.v && typeof r.v === 'object' && !Array.isArray(r.v) ? r.v : {};
    const pieces = list(o.pieces).filter(x => x && typeof x === 'object' && !Array.isArray(x)), ids = groupIds(changes, pieces.length);
    return {
      groups: pieces.map((x, i) => ({ id: ids[i], title: typeof x.title === 'string' ? x.title.replace(/\s+/g, ' ').trim() : '', files: Array.isArray(x.files) ? x.files.filter(f => typeof f === 'string').length : null, forming: !closed.has(x) })),
      note: typeof o.note === 'string' ? o.note.replace(/\s+/g, ' ').trim() : '',
    };
  }

  return { MAX_PIECES, MAX_TITLE, STACKED, SEPARATE, STATUS_WORDS, filesOf, fresh, fromProposal, move, addPiece, removePiece, shiftPiece, retitle, slugOf, groupIds,
    repoOf, totals, preview, check, blocker, planText, body, outcome, summary, rangeOf, offered, whyNot, forming };
})();

if (typeof module !== 'undefined') module.exports = breakuputil;
