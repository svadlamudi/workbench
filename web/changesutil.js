'use strict';
// changesutil.js: the pure parts of the Changes pane (changes.js) on the shared pane anatomy: a file
// row's model (its status letter, name, folder and change size), the rows of the list (a label per
// repo, its files under it), the filter chips (Every file, To review, Commented), the tabs' counts,
// the review progress in words and as the progress bar's segments, and the notice of a workspace
// behind its base. No DOM, so the node tests load it; the browser sees the global changesutil.

const changesutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const num = v => Math.max(0, +v || 0);
  const SEG_MAX = 48; // segments the progress bar draws a change each; past it, a file each
  const CHIPS = ['all', 'review', 'commented'];
  const FIELDS = [['tracked', 'f:', false], ['deleted', 'd:', true], ['untracked', 'f:', false]];
  const LETTER_WORDS = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', U: 'unversioned', T: 'type changed' };

  // letter is the one mark of a file's status, as git names it: A, M, D, R…, U for an unversioned file.
  function letter(f, deleted = false) {
    if (deleted) return 'D';
    if (f && f.untracked) return 'U';
    const s = String((f && f.status) || 'M').trim().charAt(0).toUpperCase();
    return /[A-Z]/.test(s) ? s : 'M';
  }

  // size is a file's change size: the lines added and removed, as the server counted them (a diff of
  // rounds: adds, dels) or from its runs of changed lines (changes: add, mod and del, 0-based and
  // inclusive, the removed lines in old and oldMore).
  function size(f) {
    if (!f) return { adds: 0, dels: 0 };
    if (f.adds != null || f.dels != null) return { adds: num(f.adds), dels: num(f.dels) };
    let adds = 0, dels = 0;
    for (const c of list(f.changes)) {
      const gone = list(c.old).length + num(c.oldMore);
      if (c.kind === 'del') dels += gone;
      else { adds += Math.max(0, num(c.end) - num(c.start) + 1); if (c.kind === 'mod') dels += gone; }
    }
    return { adds, dels };
  }

  // statText words a change size at the right of a row: "+96", "+9 −1", "−4", '' for none known.
  const statText = ({ adds = 0, dels = 0 } = {}) => [adds ? `+${adds.toLocaleString()}` : '', dels ? `−${dels.toLocaleString()}` : ''].filter(Boolean).join(' ');

  // fileModel is what a file's row shows: letter, name, its folder in the repo, its size and stat.
  function fileModel(f, repo = '', deleted = false) {
    const rel = String((f && f.rel) || ''), inRepo = repo && rel.startsWith(repo + '/') ? rel.slice(repo.length + 1) : rel, cut = inRepo.lastIndexOf('/');
    const sz = deleted && (!f || f.dels == null) ? { adds: 0, dels: 0 } : size(f), l = letter(f, deleted);
    return { letter: l, word: LETTER_WORDS[l] || 'changed', name: cut < 0 ? inRepo : inRepo.slice(cut + 1), dir: cut < 0 ? '' : inRepo.slice(0, cut), rel, ...sz, stat: statText(sz) };
  }

  // rows lists the pane's rows from wbutil.groupChanges' groups: a label per repo (key r:<repo>), and
  // unless it is folded (collapsed holds its key) its files: tracked, deleted, unversioned. A file's
  // key is f:<path>, a deleted one's d:<path>, as wbutil.filesUnder reads them.
  function rows(groups, collapsed = new Set()) {
    const out = [];
    for (const g of list(groups)) {
      const key = 'r:' + g.repo, open = !collapsed.has(key);
      out.push({ kind: 'repo', key, group: g, open });
      if (!open) continue;
      for (const [field, prefix, deleted] of FIELDS) for (const f of list(g[field])) out.push({ kind: 'file', key: prefix + f.path, file: f, repo: g.repo, parent: key, deleted });
    }
    return out;
  }

  // only keeps the files keep(file, deleted) holds, and the groups left with some.
  function only(groups, keep) {
    return list(groups).map(g => {
      const out = { ...g };
      for (const [field, , deleted] of FIELDS) out[field] = list(g[field]).filter(f => keep(f, deleted));
      out.count = out.tracked.length + out.deleted.length + out.untracked.length;
      return out;
    }).filter(g => g.count);
  }
  const countFiles = groups => list(groups).reduce((n, g) => n + list(g.tracked).length + list(g.deleted).length + list(g.untracked).length, 0);

  // fileCounts counts each file's changes and the reviewed ones: path → {total, done}.
  function fileCounts(stops, reviewed) {
    const by = new Map();
    for (const st of list(stops)) {
      const c = by.get(st.path) || { total: 0, done: 0 };
      c.total++;
      if (reviewed && reviewed.has(st.key)) c.done++;
      by.set(st.path, c);
    }
    return by;
  }
  // toReview reports a file with a change not reviewed yet; a deleted file has none to review.
  const toReview = (counts, f, deleted = false) => { const c = !deleted && counts.get(f.path); return !!c && c.done < c.total; };
  // fileState is a file row's glyph: ok once every change of it is reviewed, open before.
  const fileState = (counts, f) => { const c = counts.get(f.path); return c && c.total && c.done === c.total ? 'ok' : 'open'; };

  // filtered are the groups a chip shows: all of them, those with changes to review, those with comments.
  function filtered(groups, chip, { counts = new Map(), commented = () => false } = {}) {
    if (chip === 'review') return only(groups, (f, deleted) => toReview(counts, f, deleted));
    if (chip === 'commented') return only(groups, f => commented(f));
    return list(groups);
  }

  // chips are the toolbar's filter chips; a chip whose files are none is off unless it is the one on.
  function chips(groups, chip, opts = {}) {
    const on = CHIPS.includes(chip) ? chip : 'all', n = id => countFiles(filtered(groups, id, opts));
    const review = n('review'), commented = n('commented');
    return [{ id: 'all', label: 'Every file', count: '', on: on === 'all', tip: 'Every changed file' },
      { id: 'review', label: 'To review', count: review || '', on: on === 'review', tip: 'Files with a change not reviewed yet; the arrows step through those changes' },
      { id: 'commented', label: 'Commented', count: commented || '', on: on === 'commented', tip: 'Files with open comments' }];
  }

  // progress is the review's progress in FILES, the one unit of the pane (its head, chips, bar and
  // repo labels): a file is reviewed once every change of it is; a deleted file has nothing to review
  // and is left out of the total, counted apart. counts is fileCounts'. {done, total, deleted, text,
  // tip, byRepo: repo → {done, total, deleted}}.
  function progress(groups, counts) {
    const out = { done: 0, total: 0, deleted: 0, byRepo: new Map() };
    for (const g of list(groups)) {
      const r = { done: 0, total: 0, deleted: list(g.deleted).length };
      for (const f of [...list(g.tracked), ...list(g.untracked)]) { r.total++; if (fileState(counts, f) === 'ok') r.done++; }
      out.byRepo.set(g.repo, r);
      out.done += r.done; out.total += r.total; out.deleted += r.deleted;
    }
    const files = out.total + out.deleted;
    out.text = out.total ? `${out.done.toLocaleString()} of ${out.total.toLocaleString()} ${out.total === 1 ? 'file' : 'files'} reviewed` : files ? `${files.toLocaleString()} deleted, nothing to review` : '';
    out.tip = out.deleted && out.total ? `${out.text}; ${out.deleted.toLocaleString()} deleted ${out.deleted === 1 ? 'file has' : 'files have'} nothing to review` : out.text;
    return out;
  }

  // fileProgress is the review's progress in the pane's one unit, files (the tabs, the groups and the
  // rows count files too): a file is reviewed once every change of it is. {done, total, changes, text}:
  // total is files when the list's own count is known, else the files that hold a change; text
  // "2 of 38 files reviewed".
  function fileProgress(stops, reviewed, files = 0) {
    const by = fileCounts(list(stops), reviewed), done = [...by.values()].filter(c => c.total && c.done === c.total).length, total = Math.max(num(files), by.size);
    return { done, total, changes: list(stops).length, text: total ? `${done.toLocaleString()} of ${total.toLocaleString()} file${total === 1 ? '' : 's'} reviewed` : '' };
  }
  // repoFiles is a repo label's count in files: "1 of 4" reviewed where it has changes to review, else
  // its files.
  const repoFiles = (counts, paths) => { const cs = list(paths).map(p => counts && counts.get(p)).filter(c => c && c.total), done = cs.filter(c => c.done === c.total).length; return cs.length ? `${done} of ${list(paths).length}` : String(list(paths).length || ''); };

  // summaryLine is the pane's collapsed line (pa-scale, D43): "2 of 10 reviewed", '' with no change.
  const summaryLine = pg => (pg && num(pg.total) ? `${num(pg.done).toLocaleString()} of ${num(pg.total).toLocaleString()} reviewed` : '');

  // segs are the progress bar's segments (paneutil.seg): one per change while they are SEG_MAX at
  // most, else one per file, ok once all of its changes are reviewed.
  function segs(stops, reviewed, max = SEG_MAX) {
    const all = list(stops);
    if (all.length <= max) return all.map(st => ({ state: reviewed && reviewed.has(st.key) ? 'ok' : 'none', tip: st.rel || '' }));
    const by = fileCounts(all, reviewed), rels = new Map(all.map(st => [st.path, st.rel || '']));
    return [...by].slice(0, max * 4).map(([path, c]) => ({ state: c.done === c.total ? 'ok' : 'none', tip: `${rels.get(path)}: ${c.done} of ${c.total}` }));
  }

  // repoCount words a repo's label count in files, as its rows list them: "1 of 4" reviewed, with
  // "+1 deleted" for the rows that have nothing to review; its deleted files alone where it has no other.
  const repoCount = pr => (!pr ? '' : pr.total ? `${pr.done} of ${pr.total}${pr.deleted ? ` +${pr.deleted} deleted` : ''}` : pr.deleted ? `${pr.deleted} deleted` : '');

  // roundEmptyText is the list's one line for a diff of rounds ({from, to}; 0 the base, 0 now) that
  // touched no file: a past round needs no first-run tips.
  function roundEmptyText(sel) {
    const from = num(sel && sel.from), to = num(sel && sel.to);
    if (to && from) return `Round ${to} changed no files since round ${from}`;
    if (to) return `Round ${to} changed no files against the base`;
    return from ? `No files changed since round ${from}` : 'No files changed';
  }

  // tabs are the pane's views: All (against the base) and Not committed (against HEAD), each with its
  // files' count where it is known.
  function tabs(local, counts = {}) {
    const c = v => (v == null ? '' : v);
    return [{ id: 'all', label: 'All', count: c(counts.all), on: !local, tip: 'Changes against the base branch' },
      { id: 'local', label: 'Uncommitted', count: c(counts.local), on: !!local, tip: 'Changes not committed yet, against HEAD' }];
  }

  // pullLabel is the Changes head's Pull: "Pull" beside its count of commits behind; a pull this tab
  // has in flight (the dialog's fetch or its send) says "Pulling…", and one waiting for the agent says
  // so.
  const pullLabel = (queued = false, running = false) => (running ? 'Pulling…' : queued ? 'Pull queued' : 'Pull');

  // cutBranch is a branch as room (px, ink measuring a text) holds it, keeping its last part (the
  // ticket key: "devuser/KEY-1145") and cutting only where a word ends, before a "/", "-", "_", ".",
  // "+" or "@": whole when it fits; else the start's first words, "…" and the last part
  // ("me…/KEY-1145", "…/KEY-1145"); where that last part does not fit, "…" and its first words
  // ("…/KEY-1145…"), never ending inside a ticket key that starts it (W122d: "…/PROJ…" is no key);
  // with no "/", the first words and "…" ("main…"). '' where not even a first word fits, or not the
  // whole key: the head then shows the branch's icon alone (changes.js).
  const BRANCH_SEP = /[/_\-+@.]/, TICKET_AT = /^\/[A-Z][A-Z0-9]+-[0-9]+/;
  const wordEnds = text => { const at = []; for (let i = text.length - 1; i > 0; i--) if (BRANCH_SEP.test(text[i]) && !BRANCH_SEP.test(text[i - 1])) at.push(i); return at; };
  function cutBranch(branch, room, ink) {
    const b = String(branch == null ? '' : branch), E = '…';
    if (ink(b) <= room) return b;
    // words is text's longest run of first words that fits between before and after ('' for none)
    // words is text's longest run of first words, from(index) letters at least, that fits between
    // before and after ('' for none)
    const words = (text, before, after, from = 0) => { const at = wordEnds(text).find(i => i >= from && ink(before + text.slice(0, i) + after) <= room); return at ? text.slice(0, at) : ''; };
    const at = b.lastIndexOf('/');
    if (at < 0) { const w = words(b, '', E); return w && w + E; }
    const tail = b.slice(at);
    if (ink(E + tail) <= room) return words(b.slice(0, at), '', E + tail) + E + tail;
    const key = TICKET_AT.exec(tail);
    const w = words(tail, E, E, key ? key[0].length : 0);
    return w && E + w + E;
  }

  // cutBase is the base the branch is compared with as room holds it (W122c2), by whole words and
  // keeping its last part: whole when it fits; else its first parts, "/…" and its last part
  // ("origin/…/main"); else "…" and its last part ("…/release-2"); else "…", the last part's first
  // words and "…" ("…/release…"); with no "/", its first words and "…". '' where none of those fits:
  // the head then names the base but does not draw it (changes.js).
  function cutBase(base, room, ink) {
    const b = String(base == null ? '' : base), E = '…';
    if (ink(b) <= room) return b;
    const words = (text, before, after) => { const at = wordEnds(text).find(i => ink(before + text.slice(0, i) + after) <= room); return at ? text.slice(0, at) : ''; };
    const at = b.lastIndexOf('/');
    if (at < 0) { const w = words(b, '', E); return w && w + E; }
    const head = b.slice(0, at), tail = b.slice(at);
    if (ink(E + tail) <= room) {
      const parts = []; for (let i = head.length - 1; i > 0; i--) if (head[i] === '/') parts.push(head.slice(0, i));
      const lead = parts.find(h => ink(`${h}/${E}${tail}`) <= room);
      return lead ? `${lead}/${E}${tail}` : E + tail;
    }
    const w = words(tail, E, E);
    return w && E + w + E;
  }

  // most is the largest change size of the rows, the one scale of their change-size bars.
  const most = models => list(models).reduce((m, x) => Math.max(m, num(x.adds) + num(x.dels)), 0);

  // cutName cuts a name the column cannot hold in its middle: [head, middle, tail], the middle the
  // part left out (the page draws "…" there). The tail is the end that tells one long name from the
  // next, and starts at a boundary, never mid-word: after a path separator, after _ or -, at a dot,
  // or at a camelCase hump, whichever gives the longest tail within TAIL_SHARE of the room; with no
  // boundary that fits, as many last characters as TAIL_LOOSE of the room holds. The head is every
  // first character that still fits before the "…". measure(text) is its width in the room's unit.
  // A name the room holds is all head.
  const TAIL_SHARE = 0.6, TAIL_LOOSE = 0.4, ELLIPSIS = '…';
  function tailStarts(n) {
    const out = [];
    for (let i = 1; i < n.length; i++) {
      const prev = n[i - 1], c = n[i];
      if (prev === '/' || prev === '_' || prev === '-' || c === '.' || (/[a-z0-9]/.test(prev) && /[A-Z]/.test(c))) out.push(i);
    }
    return out;
  }
  function cutName(name, room, measure) {
    const n = String(name == null ? '' : name);
    if (!n || !(room > 0) || measure(n) <= room) return [n, '', ''];
    const budget = Math.max(0, room - measure(ELLIPSIS));
    let at = tailStarts(n).find(i => measure(n.slice(i)) <= budget * TAIL_SHARE);
    if (at == null) { at = n.length; while (at > 1 && measure(n.slice(at - 1)) <= budget * TAIL_LOOSE) at--; }
    const left = budget - measure(n.slice(at));
    let h = 0;
    while (h < at && measure(n.slice(0, h + 1)) <= left) h++;
    return [n.slice(0, h), n.slice(h, at), n.slice(at)];
  }

  // twins is the set of file names more than one of the paths ends in: those rows keep their folder
  // at every width, or two index.ts rows read as one file.
  function twins(paths) {
    const seen = new Map();
    for (const p of paths || []) { const n = String(p).split('/').pop(); seen.set(n, (seen.get(n) || 0) + 1); }
    return new Set([...seen].filter(([, c]) => c > 1).map(([n]) => n));
  }

  // shortFoot is a foot button's label without what it adds after its " · " ("Send round 3 · 12
  // comments…" is "Send round 3…"): the label when the whole does not fit the foot (Z7-25).
  function shortFoot(label) {
    const l = String(label || ''), at = l.indexOf(' · ');
    return at < 0 ? l : l.slice(0, at) + (/…$/.test(l) ? '…' : '');
  }

  return { shortFoot, twins, cutName, tailStarts, CHIPS, SEG_MAX, LETTER_WORDS, letter, size, statText, fileModel, rows, only, countFiles, fileCounts, toReview, fileState, filtered, chips, progress, fileProgress, repoFiles, summaryLine, segs, repoCount, roundEmptyText, tabs, cutBranch, cutBase, pullLabel, most };
})();

if (typeof module !== 'undefined') module.exports = changesutil;
