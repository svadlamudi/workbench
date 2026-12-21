'use strict';
// railfoldutil.js (NAV): what a folded rail section shows, and which sections fold (rail.js). A
// folded section keeps a face: avatars chosen by need and recency (the open workspace always, then
// the ones that need you or failed, then the most recently used, then the ones at work or blocked,
// then the latest to move; three by default, Settings › Layout › Avatars in a folded section,
// ui.railFoldShow), drawn in the section's own order, so a face is a slice of the open section and
// switching between two it shows moves nothing; under them a tile for the ones it hides: a dot each in its
// state's colour, six at most (Settings › Layout › Folded sections, ui.railFold: dots, count, pill,
// or idle, where only the idle ones fold). Sections fold only when the rail lacks the room for all
// of them open (folds): the least relevant first, each counted at the height it really takes.
// Entries are {path, tone, since, asks}, tone the step's (wsjumputil.stepOf); used is the paths
// shown, the most recently used first (CB.ws.recentAll, Alt+Tab's order). No DOM, so the node
// tests load it; the browser sees it as the global railfoldutil.

const railfoldutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const MODES = ['dots', 'count', 'pill', 'idle'];
  const MAX_DOTS = 6;
  const SHOW = { min: 1, max: 5, def: 3 };
  // The rail's measures at the base text size, as nav.css draws them: an avatar (the tile of the
  // dots and count folds is one too), the gap between two in a section, the gap between two
  // sections, the pill fold's tile, the two-line label over a section.
  const AVATAR = 40, GAP = 10, SECTION_GAP = 18, PILL_TILE = 20, TWO_LINE_LABEL = 34;
  // PRIORITY orders the hidden ones when more hide than there are dots: what needs you first.
  const PRIORITY = ['you', 'fail', 'work', 'wait', 'done', 'idle'];
  const ACTIVE = new Set(['you', 'fail', 'work', 'wait']);
  const NEEDS = new Set(['you', 'fail']);

  const mode = v => (MODES.includes(v) ? v : 'dots');
  const toneOf = e => (PRIORITY.includes(e && e.tone) ? e.tone : 'idle');
  const rank = e => PRIORITY.indexOf(toneOf(e));
  const at = e => { const t = Date.parse((e && e.since) || ''); return Number.isFinite(t) ? t : 0; };

  // show is how many avatars a folded section keeps (ui.railFoldShow): 1 to 5, 3 unless set.
  const show = v => { const n = Math.round(+v); return Number.isFinite(n) && v !== '' && v != null ? Math.max(SHOW.min, Math.min(SHOW.max, n)) : SHOW.def; };

  // foldable: a section folds when it holds more workspaces than its fold shows, so a section of
  // one never folds: its fold would be no smaller than its avatars.
  const foldable = (entries, n = 1) => list(entries).length > Math.max(1, n);

  // pick is the n entries a folded section shows, chosen in this order: the selected one (the open
  // workspace), the ones that need you or failed, the most recently used (used), the ones at work or
  // blocked, the latest to move, then the section's order; and drawn in the section's order
  // (entries), never by that choice, so switching between two shown ones moves nothing.
  function pick(entries, n = SHOW.def, sel = '', used = []) {
    const all = list(entries), u = list(used), k = Math.max(0, n);
    const use = e => { const i = u.indexOf(e.path); return i < 0 ? Infinity : i; };
    const flag = test => e => (test(e) ? 0 : 1);
    const isSel = flag(e => !!sel && e.path === sel), needs = flag(e => NEEDS.has(toneOf(e))), busy = flag(e => ACTIVE.has(toneOf(e)));
    const picked = new Set(all.map((e, i) => ({ e, i, u: use(e) }))
      .sort((a, b) => isSel(a.e) - isSel(b.e) || needs(a.e) - needs(b.e) || (a.u === b.u ? 0 : a.u - b.u) || busy(a.e) - busy(b.e) || at(b.e) - at(a.e) || a.i - b.i)
      .slice(0, k).map(x => x.e));
    return all.filter(e => picked.has(e));
  }

  // lead is the entry a folded section would keep alone: the open one, else the first by pick's choice.
  const lead = (entries, sel = '', used = []) => pick(entries, 1, sel, used)[0] || null;

  // split is a folded section in two: the avatars it shows and the entries it hides. idle keeps
  // every one that needs you, works, failed or is blocked, and the selected one; the others keep
  // pick's n, in the section's order, none at 0 (a resting section folded to its tile alone). The
  // selected one is never hidden.
  function split(entries, how = 'dots', sel = '', n = 1, used = []) {
    const all = list(entries);
    if (!foldable(all, n)) return { shown: all, hidden: [] };
    const active = mode(how) === 'idle' ? all.filter(e => ACTIVE.has(toneOf(e)) || e.path === sel) : [];
    const keepSel = sel && all.some(e => e.path === sel) ? 1 : 0;
    const shown = active.length ? active : pick(all, Math.max(keepSel, n), sel, used);
    return { shown, hidden: all.filter(e => !shown.includes(e)) };
  }

  // dots are the tones the tile draws for the hidden entries: one each, MAX_DOTS at most, the ones
  // that matter most kept when there are more.
  const dots = (hidden, max = MAX_DOTS) => list(hidden).map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i).slice(0, Math.max(0, max)).map(x => toneOf(x.e));

  const asks = hidden => list(hidden).reduce((n, e) => n + (toneOf(e) === 'you' ? Math.max(1, +e.asks || 0) : 0), 0);

  // title counts the hidden ones; label names the tile (its aria-label and title), with the full
  // count the tile itself never spells out.
  const title = (hidden, name, how = 'dots') => `${list(hidden).length} ${mode(how) === 'idle' ? 'idle' : 'more'} in ${name}`;
  function label(hidden, name, how = 'dots') {
    const n = asks(hidden);
    return `${title(hidden, name, how)}${n ? `, ${n} need${n === 1 ? 's' : ''} you` : ''}. Click to unfold`;
  }
  // summary is what a section's label says of it (its aria-label and title): its name, how many
  // workspaces and how many of them need you ("No epic · 7 workspaces · 4 need you").
  function summary(entries, name) {
    const n = list(entries).length, you = list(entries).filter(e => toneOf(e) === 'you').length;
    return [name, `${n} workspace${n === 1 ? '' : 's'}`, you ? `${you} need${you === 1 ? 's' : ''} you` : ''].filter(Boolean).join(' · ');
  }


  // ---- which sections fold

  const stack = n => (n > 0 ? n * AVATAR + (n - 1) * GAP : 0);
  const tileHeight = how => (['dots', 'count'].includes(mode(how)) ? AVATAR : PILL_TILE);

  // height is what a section takes on the rail in px: open its avatars, folded the ones it keeps
  // and its tile. {how, sel, show, labels}: labels 'two' adds the label over it.
  function height(entries, folded, { how = 'dots', sel = '', show: n = SHOW.def, labels = 'spine' } = {}) {
    const all = list(entries), over = labels === 'two' ? TWO_LINE_LABEL : 0;
    if (!folded) return over + stack(all.length);
    const parts = split(all, how, sel, n);
    return over + stack(parts.shown.length) + (parts.hidden.length ? (parts.shown.length ? GAP : 0) + tileHeight(how) : 0);
  }

  // resting is a section of workspaces that rest (Parked, Quiet: opts rest) with none that needs
  // you: the one that folds to its tile alone before any that needs you hides one more.
  const resting = s => !!s.rest && !list(s.entries).some(e => toneOf(e) === 'you');

  // weight orders sections by what they hold: the one with a workspace that needs you outweighs
  // one that failed, works, is blocked, is done, is idle; then the one that moved last.
  const weight = entries => list(entries).reduce((w, e) => ({ rank: Math.min(w.rank, rank(e)), at: Math.max(w.at, at(e)) }), { rank: PRIORITY.length, at: 0 });

  // plan settles which sections fold in room px, and how many avatars each folded one keeps:
  // {folded, show, fits}, show the count by id, fits whether all is in the room then. sections:
  // {id, entries, keep, open, shut, shutAt}, top to bottom; open is its height as drawn and
  // shutAt(n) its height folded to n avatars, when the rail has measured them (shut: one height for
  // any n; else height's). keep 'shut' is one folded by hand or by default (it stays folded),
  // 'open' one opened by hand, pinned or holding the current workspace (it stays open). The others
  // stay open while all fit; when they do not, the least relevant fold first, the lowest on the
  // rail of two alike, each counted at its folded height, until the rest fit; then whatever of
  // them still fits open is opened again, the most relevant first. A fold that saves no room is
  // not made. When all that can fold are folded and the room is still short, the folded ones keep
  // one avatar fewer, down to one. The room left over then goes back to them an avatar at a time,
  // the most relevant first, so a fold hides only what does not fit: one folded for the room shows
  // all but one of its avatars if they fit, one folded by hand (or Parked and Quiet, by default) at
  // most its setting's count. A section folded by hand starts from one avatar, and a less relevant
  // section gets room back only once every more relevant one is whole or the room is out, so a tile
  // that needs you never stays folded while a quiet one keeps its place (r20fable-3). A resting
  // section (rest: Parked, Quiet, with none that needs you) starts from its tile alone (0) and gets
  // its avatars back last (r17b). show holds 0 for that; a section not in it is open.
  // opts.gap is the gap between two sections as the rail draws it (SECTION_GAP unless given).
  function plan(sections, room, opts = {}) {
    const max = show(opts.show), idleOnly = mode(opts.how) === 'idle', between = Number.isFinite(opts.gap) ? opts.gap : SECTION_GAP;
    const secs = list(sections).map((s, i) => ({ ...s, i, entries: list(s.entries), w: weight(s.entries) }));
    const tall = (s, n) => {
      const open = n == null, seen = open ? s.open : typeof s.shutAt === 'function' ? s.shutAt(n) : s.shut;
      return Number.isFinite(seen) ? seen : height(s.entries, !open, { ...opts, show: open ? max : n });
    };
    const total = at => secs.reduce((sum, s) => sum + tall(s, at.has(s.id) ? at.get(s.id) : null), 0) + Math.max(0, secs.length - 1) * between;
    const least = [...secs].sort((a, b) => b.w.rank - a.w.rank || a.w.at - b.w.at || b.i - a.i);
    const settle = n => {
      const can = s => foldable(s.entries, idleOnly ? 1 : n);
      const at = new Map(secs.filter(s => s.keep === 'shut' && can(s)).map(s => [s.id, idleOnly ? n : resting(s) ? 0 : 1]));
      const auto = least.filter(s => !s.keep && can(s));
      for (const s of auto) {
        if (total(at) <= room) break;
        if (tall(s, n) < tall(s, null)) at.set(s.id, n);
      }
      for (const s of [...auto].reverse()) {
        if (!at.delete(s.id)) continue;
        if (total(at) > room) at.set(s.id, n);
      }
      return at;
    };
    let n = max, at = settle(n);
    while (total(at) > room && n > 1) at = settle(--n);
    if (!idleOnly && total(at) <= room) {
      const most = [...least].reverse().filter(s => at.has(s.id));
      const cap = s => Math.max(1, s.keep === 'shut' ? Math.min(max, s.entries.length - 1) : s.entries.length - 1);
      // tier by tier, the most relevant first; an avatar at a time among the alike
      const tierOf = s => (resting(s) ? PRIORITY.length + 1 : s.w.rank);
      for (const rank of [...new Set(most.map(tierOf))].sort((a, b) => a - b)) {
        const tier = most.filter(s => tierOf(s) === rank);
        for (let grew = true; grew;) {
          grew = false;
          for (const s of tier) {
            const k = at.get(s.id);
            if (k >= cap(s)) continue;
            at.set(s.id, k + 1);
            if (total(at) <= room) grew = true; else at.set(s.id, k);
          }
        }
        if (tier.some(s => at.get(s.id) < cap(s))) break;
      }
    }
    return { folded: new Set(secs.filter(s => at.has(s.id)).map(s => s.id)), show: at, fits: total(at) <= room };
  }
  const folds = (sections, room, opts) => plan(sections, room, opts).folded;

  return { MODES, MAX_DOTS, PRIORITY, SHOW, SECTION_GAP, mode, show, foldable, pick, lead, split, dots, asks, title, label, summary, height, plan, folds };
})();

if (typeof module !== 'undefined') module.exports = railfoldutil;
