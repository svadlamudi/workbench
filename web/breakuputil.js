'use strict';
// breakuputil.js: pure helpers of Break Up Changes (breakup.js), which splits a workspace's changes
// (GET /api/stacks/breakup) into pieces, each a group of its stack: the plan the dialog edits
// ({pieces: [{title, files, why}], left}, left the files in no piece), made from the changes or from
// a proposal (POST /api/stacks/breakup/propose); moving files, adding, removing and reordering
// pieces. A piece's files, and left, are units: a file that moves whole is its path, and a file that
// can be split (its changes listed as hunks) is one unit per change, path#id. Nothing else knows the
// difference: a row shows a file whole when its group holds every unit of it, "2 of 5 changes"
// otherwise, and the request names it under files or under hunks the same way; what each piece will be (its group, branch and what each repo starts on, as the server works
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

  // ---- units

  // A change that only adds or only removes lines, two or more of them, can be cut by lines: the
  // server says into how many (hunk.lines). A file moves change by change, or line by line, when it
  // is splittable: two changes or more, or one that can be cut (a new file is one added block).
  // After a making that stopped (GET …?after=<it>), what is left: a file a made group holds part of
  // says so (made: those groups' ids), and never moves whole, so even one change of it moves as a
  // change; a change some of whose lines were made lists the lines still free (free: [[from, to]],
  // its own numbering, 1 to lines), and only those are units.
  const cuttable = x => !!x && Number(x.lines) >= 2;
  const madeOf = f => list(f && f.made).map(String);
  const splittable = f => !!f && (list(f.hunks).length >= 2 || (list(f.hunks).length === 1 && (cuttable(f.hunks[0]) || madeOf(f).length > 0)));
  const freeLine = (x, k) => !Array.isArray(x.free) || x.free.some(r => Array.isArray(r) && k >= Number(r[0]) && k <= Number(r[1]));
  const unitOf = (path, id, k) => (k ? `${path}#${id}:${k}` : `${path}#${id}`);
  // index reads the changes once: their units in order; each unit's {path, file, hunk (null for a
  // file whole), line (its place in a change that can be cut, from 1; 0 otherwise), at, made (a line
  // a made group holds: no unit)}; each path's file, units and its changes' units by id, every line
  // of a change that can be cut, made ones too, so a line's place is its number; each change
  // (path#id) and its units. A path is also a key of byUnit, so a whole file's lines count by its
  // path whether or not it can be split. at counts made lines too, so units keep the files' order.
  const indexes = new WeakMap();
  function index(changes) {
    const key = changes && typeof changes === 'object' ? changes : null;
    if (key && indexes.has(key)) return indexes.get(key);
    const units = [], byUnit = new Map(), byPath = new Map(), byChange = new Map();
    let at = 0;
    for (const f of list(changes && changes.files)) {
      const of = [], ids = new Map();
      byPath.set(f.path, { file: f, units: of, ids });
      byUnit.set(f.path, { path: f.path, file: f, hunk: null, line: 0, at });
      if (splittable(f)) {
        for (const x of list(f.hunks)) {
          const cut = cuttable(x), ch = cut ? Array.from({ length: Number(x.lines) }, (_, k) => unitOf(f.path, x.id, k + 1)) : [unitOf(f.path, x.id)];
          ids.set(String(x.id), ch);
          byChange.set(unitOf(f.path, x.id), { path: f.path, file: f, hunk: x, units: ch });
          const free = ch.filter((u, k) => !cut || freeLine(x, k + 1));
          ch.forEach((u, k) => byUnit.set(u, { path: f.path, file: f, hunk: x, line: cut ? k + 1 : 0, at: at + k, made: cut && !freeLine(x, k + 1) }));
          at += ch.length;
          of.push(...free);
        }
      } else { of.push(f.path); at++; }
      units.push(...of);
    }
    const isUnit = u => byUnit.has(u) && !byUnit.get(u).made && (byUnit.get(u).hunk !== null || !splittable(byUnit.get(u).file));
    const out = { units, byUnit, byPath, byChange, isUnit };
    if (key) indexes.set(key, out);
    return out;
  }
  // unitsOf are the changes' units in their order; pathOf is a unit's file, hunkOf its change (null
  // for a file whole), lineOf its line in a change that can be cut (0 otherwise).
  const unitsOf = changes => index(changes).units;
  const pathOf = (changes, u) => { const e = index(changes).byUnit.get(u); return e ? e.path : String(u).replace(/#.*$/, ''); };
  const hunkOf = (changes, u) => { const e = index(changes).byUnit.get(u); return e ? e.hunk : null; };
  const lineOf = (changes, u) => { const e = index(changes).byUnit.get(u); return e ? e.line : 0; };
  const unitsOfPath = (changes, path) => { const e = index(changes).byPath.get(path); return e ? e.units : []; };
  // unitsOfRef are the units a request's or a warning's name of a change stands for: "id" the whole
  // change, "id:from-to" those of its lines (clipped to the ones it has; the whole change when it
  // cannot be cut); [] for an id the file does not have.
  function unitsOfRef(changes, path, ref) {
    const [id, range] = String(ref).split(':'), e = index(changes).byChange.get(unitOf(path, id));
    if (!e) return [];
    const m = /^(\d+)-(\d+)$/.exec(range || '');
    if (!m || !cuttable(e.hunk)) return e.units.filter(index(changes).isUnit);
    return e.units.slice(Math.max(1, Number(m[1])) - 1, Math.max(0, Number(m[2]))).filter(index(changes).isUnit);
  }

  // fileLine is the line of the workspace's file (of the fork's, for lines removed) that line k of a
  // change that can be cut is.
  const fileLine = (x, k) => (x.add > 0 ? x.new[0] : x.old[0]) + k - 1;

  // fresh is the plan before any piece: every file left.
  const fresh = changes => ({ pieces: [], left: unitsOf(changes) });

  // fromProposal is the plan a proposal makes: its pieces, each unit the changes have in its first
  // piece only (a file named whole takes what is left of it; hunks name changes by id, and lines of
  // one that can be cut as id:from-to; a file that cannot be split named there is taken whole),
  // pieces left empty dropped. Lines of a cut change no piece took join the last piece that holds
  // part of it; the units no piece took are left.
  function fromProposal(changes, proposal) {
    const ix = index(changes), seen = new Set(), pieces = [];
    for (const p of list(proposal && proposal.pieces).slice(0, MAX_PIECES)) {
      const files = [], take = u => { if (ix.isUnit(u) && !seen.has(u)) { seen.add(u); files.push(u); } };
      for (const f of list(p && p.files)) for (const u of unitsOfPath(changes, f)) take(u);
      const hunks = p && p.hunks && typeof p.hunks === 'object' && !Array.isArray(p.hunks) ? p.hunks : {};
      for (const [path, refs] of Object.entries(hunks)) {
        const e = ix.byPath.get(path);
        if (!e) continue;
        if (!splittable(e.file)) { take(path); continue; }
        for (const ref of list(refs)) for (const u of unitsOfRef(changes, path, ref)) take(u);
      }
      if (files.length) pieces.push({ title: String((p && p.title) || '').slice(0, MAX_TITLE), files, why: String((p && p.why) || '') });
    }
    for (const e of ix.byChange.values()) {
      if (!cuttable(e.hunk) || !e.units.some(u => seen.has(u))) continue;
      const last = [...pieces].reverse().find(p => p.files.some(u => e.units.includes(u)));
      for (const u of e.units) if (!seen.has(u) && ix.isUnit(u)) { seen.add(u); last.files.push(u); }
    }
    for (const p of pieces) p.files = ordered(changes, p.files);
    return { pieces, left: unitsOf(changes).filter(u => !seen.has(u)) };
  }

  // ordered sorts units as the changes list them.
  function ordered(changes, units) {
    const ix = index(changes), at = u => (ix.byUnit.has(u) ? ix.byUnit.get(u).at : 1e9);
    return [...units].sort((a, b) => at(a) - at(b));
  }

  // placeOf says where each unit of a plan is: a piece's index, -1 for none.
  const places = new WeakMap();
  function placeOf(plan) {
    if (places.has(plan)) return places.get(plan);
    const at = new Map();
    for (const u of list(plan && plan.left)) at.set(u, -1);
    list(plan && plan.pieces).forEach((p, i) => { for (const u of p.files) at.set(u, i); });
    places.set(plan, at);
    return at;
  }
  const letter = i => (i < 26 ? String.fromCharCode(97 + i) : `z${i - 25}`);

  // partsOf are a change's parts across a plan, in line order: {from, to, at (its place), letter}.
  // Lines of one change that touch and sit in one place are one part; a change whole in one place is
  // one part with no letter, which is the change. Lines made already are no part, and part none.
  function partsOf(changes, plan, path, id) {
    const e = index(changes).byChange.get(unitOf(path, id));
    if (!e) return [];
    if (!cuttable(e.hunk)) return [{ from: 0, to: 0, at: placeOf(plan).get(e.units[0]), letter: '' }];
    const at = placeOf(plan), runs = [];
    const ix = index(changes);
    let joins = false;
    e.units.forEach((u, k) => {
      if (!ix.isUnit(u)) { joins = false; return; }
      const p = at.has(u) ? at.get(u) : null, last = runs[runs.length - 1];
      if (joins && last.at === p) last.to = k + 1; else runs.push({ from: k + 1, to: k + 1, at: p, letter: '' });
      joins = true;
    });
    if (runs.length > 1) runs.forEach((r, i) => { r.letter = letter(i); });
    return runs;
  }

  // cellsOf are a file's changes and parts across a plan, in order, each {ref, at}: the strip.
  const cellsOf = (changes, plan, path) => {
    const e = index(changes).byPath.get(path);
    if (!e || !splittable(e.file)) return [];
    return list(e.file.hunks).flatMap(x => partsOf(changes, plan, path, x.id).map(r => ({ ref: r.letter ? `${x.id}:${r.from}-${r.to}` : String(x.id), at: r.at })));
  };

  // rows are what a list of units shows, one per file in the changes' order: {path, file, whole (every
  // unit of it is there), units (those there), of (how many changes and parts it has across plan; 0
  // when it cannot be split), held (its changes and parts there, in order)}. An item of held is
  // {hunk, ref (its name in a request: id, or id:from-to for a part), part, from, to, letter, n
  // ("3", "3a"), units, add, del, complete (it is a whole part of plan, not some of one's lines)}.
  function rows(changes, units, plan = null) {
    const ix = index(changes), by = new Map();
    for (const u of ordered(changes, units)) {
      const e = ix.byUnit.get(u) || { path: String(u), file: { path: String(u), status: '?', add: 0, del: 0 }, hunk: null };
      if (!by.has(e.path)) by.set(e.path, { path: e.path, file: e.file, held: [], of: 0, whole: true, units: [] });
      by.get(e.path).units.push(u);
    }
    for (const r of by.values()) {
      const e = ix.byPath.get(r.path);
      r.whole = !e || (r.units.length >= e.units.length && !madeOf(r.file).length);
      if (!e || !splittable(r.file)) continue;
      const mine = new Set(r.units);
      for (const x of list(r.file.hunks)) {
        const ch = e.ids.get(String(x.id)), global = plan ? partsOf(changes, plan, r.path, x.id) : null;
        r.of += global ? global.length : 1;
        if (!cuttable(x)) {
          if (mine.has(ch[0])) r.held.push({ hunk: x, ref: String(x.id), part: false, from: 0, to: 0, letter: '', n: String(x.n), units: ch, add: x.add || 0, del: x.del || 0, complete: true });
          continue;
        }
        let run = null;
        const flush = () => {
          if (!run) return;
          const part = !(run.from === 1 && run.to === ch.length), count = run.to - run.from + 1;
          const g = global && global.find(p => p.from <= run.from && run.from <= p.to);
          const complete = !global || (!!g && g.from === run.from && g.to === run.to);
          const lt = g && complete ? g.letter : '';
          r.held.push({ hunk: x, ref: part ? `${x.id}:${run.from}-${run.to}` : String(x.id), part, from: run.from, to: run.to, letter: lt, n: `${x.n}${lt}`,
            units: ch.slice(run.from - 1, run.to), add: part ? (x.add > 0 ? count : 0) : x.add || 0, del: part ? (x.add > 0 ? 0 : count) : x.del || 0, complete });
          run = null;
        };
        ch.forEach((u, k) => { if (mine.has(u)) { if (run) run.to = k + 1; else run = { from: k + 1, to: k + 1 }; } else flush(); });
        flush();
      }
    }
    return [...by.values()];
  }

  // whereElse says where the rest of a file split across groups is: the groups (ids, as preview names
  // them) holding part of it other than piece i, then 'Not in a group' when some of it is in none.
  function whereElse(changes, plan, path, i) {
    const ids = groupIds(changes, plan.pieces.length), mine = new Set(unitsOfPath(changes, path)), out = [];
    plan.pieces.forEach((p, j) => { if (j !== i && p.files.some(u => mine.has(u))) out.push({ at: j, id: ids[j] }); });
    if (i !== -1 && plan.left.some(u => mine.has(u))) out.push({ at: -1, id: 'Not in a group' });
    return out;
  }

  // linesOf says where a change, or lines from to to of one, are in the workspace's file: "lines
  // 42–50", "line 13", or for lines removed, where they were: "removes lines 40–42".
  function linesOf(hunk, from = 0, to = 0) {
    const [s, c] = list(hunk && hunk.new), [os, oc] = list(hunk && hunk.old);
    const span = (a, n, pre) => (n === 1 ? `${pre}line ${a}` : `${pre}lines ${a}–${a + n - 1}`);
    if (from) return hunk.add > 0 ? span(s + from - 1, to - from + 1, '') : span(os + from - 1, to - from + 1, 'removes ');
    if (c > 0) return span(s, c, '');
    if (oc > 0) return span(os, oc, 'removes ');
    return '';
  }

  // unitWords counts units in words: a file whose every unit is among them as a file, a change or a
  // part of plan whole as a change, the rest as lines: "2 files and 3 changes"; lines of one change in
  // one run alone are named, "Lines 87–92 of change 3".
  function unitWords(changes, units, plan = null) {
    let files = 0, chg = 0, lines = 0;
    const loose = [];
    for (const r of rows(changes, units, plan)) {
      if (r.whole) { files++; continue; }
      for (const it of r.held) { if (it.complete) chg++; else { lines += it.units.length; loose.push(it); } }
    }
    if (!files && !chg && loose.length === 1) {
      const it = loose[0], a = fileLine(it.hunk, it.from), b = fileLine(it.hunk, it.to);
      return `${a === b ? `Line ${a}` : `Lines ${a}–${b}`} of change ${it.hunk.n}`;
    }
    const parts = [files && plural(files, 'file'), chg && plural(chg, 'change'), lines && plural(lines, 'line')].filter(Boolean);
    return parts.length ? parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : 'nothing';
  }

  // itemLabel is a change's or a part's name for assistive tech: "Change 2 of 5 in cache.go, lines
  // 42 to 50, in G11"; unitLabel a unit's: a change's the same, a line's "Line 87 of change 3 in
  // cache.go, in G12".
  function itemLabel(path, it, of, where) {
    const at = linesOf(it.hunk, it.part ? it.from : 0, it.part ? it.to : 0).replace('–', ' to ');
    return `Change ${it.n} of ${of} in ${path.split('/').pop()}${at ? `, ${at}` : ''}, in ${where}`;
  }
  function unitLabel(changes, u, where) {
    const e = index(changes).byUnit.get(u);
    if (!e || !e.hunk) return '';
    if (e.line) return `Line ${fileLine(e.hunk, e.line)} of change ${e.hunk.n} in ${e.path.split('/').pop()}, in ${where}`;
    return itemLabel(e.path, { hunk: e.hunk, n: String(e.hunk.n), part: false }, list(e.file.hunks).length, where);
  }

  // rebase keeps a plan over changes read again (a file changed while the dialog was open): units it
  // still knows stay where they were, a file whole in a piece that can now be split stays whole there,
  // as does a change that can now be cut, and lines of a change that no longer can be go with the
  // change to where its first line was; units gone are dropped and new ones are left. added are the
  // new units left.
  function rebase(changes, plan) {
    const ix = index(changes), placed = new Set(), at = placeOf(plan), first = new Map();
    // a change whose lines were dealt out and that can no longer be cut goes where its first line was
    const lineOfOld = u => { const m = /^(.*#[^:#]+):(\d+)$/.exec(u); return m && !ix.isUnit(u) && ix.byChange.has(m[1]) ? { change: m[1], k: Number(m[2]) } : null; };
    for (const [u, i] of at) { const l = lineOfOld(u); if (l && (!first.has(l.change) || l.k < first.get(l.change).k)) first.set(l.change, { k: l.k, i }); }
    const keep = (units, i) => {
      const out = [];
      for (const u of units) {
        let now = [];
        const l = lineOfOld(u);
        if (ix.isUnit(u)) now = [u];
        else if (ix.byPath.has(u)) now = ix.byPath.get(u).units;
        else if (ix.byChange.has(u)) now = ix.byChange.get(u).units;
        else if (l && first.get(l.change).i === i) now = ix.byChange.get(l.change).units;
        for (const x of now) if (!placed.has(x)) { placed.add(x); out.push(x); }
      }
      return out;
    };
    const pieces = plan.pieces.map((p, i) => ({ ...p, files: ordered(changes, keep(p.files, i)) }));
    const had = new Set(keep(plan.left, -1));
    const added = unitsOf(changes).filter(u => !placed.has(u));
    return { plan: { pieces, left: ordered(changes, [...had, ...added]) }, added };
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

  // totals counts units' files and lines added and deleted, as the changes have them: a line of a
  // cut change itself, a change its own lines, a file whole all of its (a path counts as the file).
  function totals(changes, units) {
    const ix = index(changes), files = new Set();
    let add = 0, del = 0;
    for (const u of units) {
      const e = ix.byUnit.get(u);
      if (!e) continue;
      files.add(e.path);
      if (e.line) { if (e.hunk.add > 0) add++; else del++; continue; }
      const of = e.hunk || e.file;
      add += of.add || 0;
      del += of.del || 0;
    }
    return { files: files.size, add, del };
  }

  // preview is what each piece will be, as the server will make it: its group, title, branch (the
  // prefix and its title's slug, made unique as the server does; '' until it has a title, so the
  // dialog never shows a name the branch will not get) and per repo what it starts on, the
  // group of the last earlier piece in that repo when stacked (after a making, of the groups it made
  // too, by the repos each holds), else the repo's base; and its totals.
  function preview(changes, plan, mode) {
    const ids = groupIds(changes, plan.pieces.length), taken = new Set(), last = new Map();
    if (mode === STACKED) for (const g of list(changes && changes.after && changes.after.made)) for (const repo of list(g && g.repos)) last.set(String(repo), String(g.id));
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
    const many = rows(changes, plan.left, plan).reduce((n, r) => n + (r.whole ? 1 : r.held.length), 0) > 1;
    const left = plan.left.length ? ` ${unitWords(changes, plan.left, plan)} in no group ${many ? 'stay' : 'stays'} in the workspace alone.` : '';
    return `Creates ${plural(n, 'group')} (${span}), ${how}, one commit each.${left} The workspace itself stays as it is.`;
  }

  // body is POST /api/stacks/breakup's request: each piece's files held whole under files, and those it
  // holds in part under hunks, by path, their changes' ids in order, a part as id:from-to (lines of one
  // change that touch are one part, all of them the change, so no request carries a cut that is not
  // one); dry asks what would be made.
  function body(ws, mode, plan, changes, dry = false) {
    const pieces = plan.pieces.map(p => {
      const files = [], hunks = {};
      for (const r of rows(changes, p.files)) { if (r.whole) files.push(r.path); else hunks[r.path] = r.held.map(x => x.ref); }
      return { title: String(p.title).trim(), files, ...(Object.keys(hunks).length ? { hunks } : {}) };
    });
    // what is left after a making (changes.after): the request says so, and names new pieces only
    const after = changes && changes.after && changes.after.job ? { after: String(changes.after.job) } : {};
    return { ws, mode, ...(dry ? { dry: true } : {}), ...after, pieces };
  }

  // splits says whether a plan holds a file in part anywhere: the plans a dry run is asked about.
  const splits = (changes, plan) => [plan.left, ...plan.pieces.map(p => p.files)].some(units => rows(changes, units).some(r => !r.whole));

  // outcome reads the answer of a route of the break-up ({ok, status, json, text}): ok, the error,
  // the groups made, notes and the branches in the way.
  function outcome(r) {
    const j = (r && r.json) || {};
    const ok = !!(r && r.ok) && !j.error;
    return { ok, status: (r && r.status) || 0, error: ok ? '' : String(j.error || (r && r.text) || 'no answer'), groups: list(j.groups), notes: list(j.notes).map(String),
      collisions: list(j.collisions).map(String), pieces: list(j.pieces), note: String(j.note || ''),
      warnings: list(j.warnings).filter(w => w && typeof w === 'object'), stale: list(j.stale).map(String) };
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
    repoOf, totals, preview, check, blocker, planText, body, outcome, summary, rangeOf, offered, whyNot, forming,
    cuttable, splittable, madeOf, unitsOf, unitsOfPath, unitsOfRef, pathOf, hunkOf, lineOf, fileLine, partsOf, cellsOf, rows, whereElse, unitWords, linesOf, itemLabel, unitLabel, rebase, splits };
})();

if (typeof module !== 'undefined') module.exports = breakuputil;
