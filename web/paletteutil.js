'use strict';
// paletteutil.js: the pure helpers of the ⌘K palette (palette.js): what a query asks (parse), how a
// row matches it (match, matchRow, with the ranges to bold), the order of the rows (rank, sections,
// topHit), the row Enter runs (pick, deliberate), the recents and their frecency (remember,
// frecency, recentOrder), the Board's menu items as rows (menuRows), the ⌘K chord, the Monaco chords
// it carries over and the scopes the keys that search open it on (chordKey, secondKey, MONACO_CMDK,
// termChord, scopeKey), and the words of a write (markText, writesText). No DOM or app.js state, so
// the node tests load it; the browser sees it as the global paletteutil.

const paletteutil = (() => {
  // The scopes a prefix typed first narrows the palette to; none searches everything.
  const SCOPES = [
    { prefix: '>', id: 'commands', name: 'Commands', hint: 'commands', placeholder: 'Run a command…' },
    { prefix: '#', id: 'tickets', name: 'Tickets', hint: 'tickets', placeholder: 'A ticket key, a Jira link or words…' },
    { prefix: '/', id: 'files', name: 'Files', hint: 'files', placeholder: 'A file name or path, path:line…' },
    { prefix: '%', id: 'text', name: 'Text', hint: 'text', placeholder: 'Words to find in the files…' },
    { prefix: '@', id: 'symbols', name: 'Symbols', hint: 'symbols', placeholder: 'A symbol of the file or the workspace…' },
    { prefix: ':', id: 'line', name: 'Line', hint: 'line', placeholder: 'A line, or line:column…' },
    { prefix: '~', id: 'places', name: 'Places', hint: 'places', placeholder: 'A workspace, view, tool or terminal…' },
    { prefix: '?', id: 'ask', name: 'Ask', hint: 'ask', placeholder: 'A question for the agent…' },
  ];
  const scopeOf = prefix => SCOPES.find(s => s.prefix === prefix) || null;

  // The sections, always in this order (the top hit above them); a section no provider names in this
  // list goes before Ask. Editor (the > scope's actions of the editor in front), Recent Files and Text
  // (the / and % scopes'), Structure and Symbols (the @ scope's: the file's outline, the workspace's)
  // list in their scopes only. CAPS are their rows in the All scope; SCOPE_CAPS a scope's rows in all,
  // the > scope's every command and every action of the editor, as F1 listed them; WHOLE the sections
  // a scope lists whole, its cap counting none of their rows: the file's outline, every symbol, as
  // File Structure listed it, and the lines of the % scope, which its provider bounds (the first 50,
  // then Find in Files on every one).
  const SECTION_ORDER = ['Commands', 'Places', 'Editor', 'Tickets', 'Recent Files', 'Files', 'Text', 'Structure', 'Symbols', 'Jira', 'Ask'];
  const CAPS = { Commands: 6, Places: 6, Tickets: 6, Files: 6, Jira: 6, Ask: 3 };
  const CAP = 6, SCOPE_CAP = 50;
  const SCOPE_CAPS = { '>': 500 };
  const WHOLE = ['Structure', 'Text'];
  // The sections of the empty state, in this order, each with its cap; 16 rows at most in all.
  const EMPTY_ORDER = ['Recent', 'This ticket', 'Needs you', 'Suggested'];
  const EMPTY_CAPS = { Recent: 5, 'This ticket': 6, 'Needs you': 6, Suggested: 4 };
  const EMPTY_MAX = 16;
  // ROOMY is what a large screen lists (palette.js's ctx.roomy): each section of the All scope but Ask
  // up to 10 rows, and the empty state up to 24 in all, 8 of them recent.
  const ROOMY = { cap: 10, emptyMax: 24, recent: 8 };

  const RECENT_MAX = 50;
  const HALF_LIFE = 3 * 24 * 3600 * 1000; // a pick counts half after three days
  const TERM_CHORD_MS = 600;               // Ctrl+K Ctrl+K within this, off the Mac, is a terminal's own Ctrl+K
  const TOP_RATIO = 1.25;                  // the best row is the top hit at this many times the next section's best

  const str = v => (v == null ? '' : String(v));

  // ---- the query

  const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
  const ISSUE_LINK = /^https?:\/\/\S+?(?:\/browse\/|[?&]selectedIssue=)([A-Za-z][A-Za-z0-9_]*-\d+)\b/i;
  const PR_LINK = /^https?:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)(?:[/?#]\S*)?$/i;
  const PATH_LINE = /^(.*?\S):(\d+)(?::(\d+))?$/;
  const LINE = /^(\d+)(?::(\d+))?$/;
  const looksPath = s => !/\s/.test(s) && (/^(?:~|\.{1,2})?\//.test(s) || /^[\w.-]+\/[\w./-]*$/.test(s) || /^[\w-][\w.-]*\.[A-Za-z0-9]{1,8}$/.test(s));

  // parse reads what was typed: the scope its first character names ('' for none), the text after
  // it, and the shape the text has: a ticket's key (also from an issue link), a pull request's link,
  // a path with or without :line[:col], a line in the line scope ('' for words).
  function parse(raw) {
    const lead = str(raw).replace(/^\s+/, '');
    const sc = SCOPES.find(s => lead.startsWith(s.prefix));
    const text = (sc ? lead.slice(1) : lead).trim();
    const out = { scope: sc ? sc.prefix : '', text, shape: '', key: '', pr: null, path: '', line: 0, col: 0 };
    if (!text) return out;
    if (out.scope === ':') {
      const m = LINE.exec(text);
      if (m) Object.assign(out, { shape: 'line', line: +m[1], col: +(m[2] || 0) });
      return out;
    }
    if (KEY.test(text)) return Object.assign(out, { shape: 'key', key: text.toUpperCase() });
    const issue = ISSUE_LINK.exec(text);
    if (issue) return Object.assign(out, { shape: 'key', key: issue[1].toUpperCase() });
    const pr = PR_LINK.exec(text);
    if (pr) return Object.assign(out, { shape: 'pr', pr: { repo: `${pr[1]}/${pr[2]}`, number: +pr[3], url: `https://github.com/${pr[1]}/${pr[2]}/pull/${pr[3]}` } });
    if (/^https?:\/\//i.test(text)) return out;
    const pl = PATH_LINE.exec(text);
    if (pl && looksPath(pl[1])) return Object.assign(out, { shape: 'path', path: pl[1], line: +pl[2], col: +(pl[3] || 0) });
    if (looksPath(text)) return Object.assign(out, { shape: 'path', path: text });
    return out;
  }

  // ---- matching

  // fold lowercases a text and takes the accents off, one character for one, so that positions in
  // it are positions in the text.
  function fold(s) {
    s = str(s);
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c < '\u0080') { out += c.toLowerCase(); continue; }
      const base = c.normalize('NFD')[0].toLowerCase();
      out += base.length === 1 ? base : c;
    }
    return out;
  }

  const WORD = /[\p{L}\p{N}]/u;
  // starts are the positions where a word of the text starts: after a space or a separator (- _ / .
  // and the like), and at a camelCase hump.
  function starts(s) {
    const out = [];
    for (let i = 0; i < s.length; i++) {
      const c = s[i], p = s[i - 1];
      if (!WORD.test(c)) continue;
      if (i === 0 || !WORD.test(p) || (/[a-z0-9]/.test(p) && /[A-Z]/.test(c))) out.push(i);
    }
    return out;
  }

  // ranges merges sorted positions into [start, end) ranges.
  function ranges(pos) {
    const out = [];
    for (const p of pos) {
      const last = out[out.length - 1];
      if (last && last[1] === p) last[1] = p + 1; else out.push([p, p + 1]);
    }
    return out;
  }

  // subsequence finds the query's characters in order, from each place its first character occurs,
  // and keeps the tightest: the positions, or null.
  function subsequence(t, q) {
    let best = null;
    for (let from = t.indexOf(q[0]); from >= 0; from = t.indexOf(q[0], from + 1)) {
      const pos = [from];
      let at = from + 1;
      for (let i = 1; i < q.length; i++) {
        const j = t.indexOf(q[i], at);
        if (j < 0) return best;
        pos.push(j);
        at = j + 1;
      }
      if (!best || pos[pos.length - 1] - pos[0] < best[best.length - 1] - best[0]) best = pos;
    }
    return best;
  }

  // match scores how a text matches a query (0–1000) and the ranges of the text it matched, or null:
  // the whole text 1000; its start 900; the start of a word 800, more for longer queries; every word
  // of the query the start of a word, in order, 760; the initials of its words 700; anywhere 500;
  // its characters in order 100–400 by how spread they are (scattered). Case and accents are ignored. Not loose,
  // a match is of words or of the text itself (500 and up, the initials left out).
  function match(query, text, { loose = true } = {}) {
    const q = fold(query).trim(), t0 = str(text), t = fold(t0);
    if (!q) return { score: 0, hits: [] };
    if (!t) return null;
    if (t === q) return { score: 1000, hits: [[0, t.length]] };
    if (t.startsWith(q)) return { score: 900, hits: [[0, q.length]] };
    const ws = starts(t0);
    for (const w of ws) if (t.startsWith(q, w)) return { score: 800 + Math.min(80, 10 * (q.length - 1)), hits: [[w, w + q.length]] };
    const words = q.split(/\s+/);
    if (words.length > 1) {
      const hits = [];
      let at = 0;
      for (const word of words) {
        const w = ws.find(i => i >= at && t.startsWith(word, i));
        if (w === undefined) { hits.length = 0; break; }
        hits.push([w, w + word.length]);
        at = w + word.length;
      }
      if (hits.length) return { score: 760, hits };
    }
    const flat = q.replace(/\s+/g, '');
    if (loose && flat.length > 1 && ws.length >= flat.length) {
      const initials = ws.map(i => t[i]).join('');
      const at = initials.indexOf(flat);
      if (at >= 0) return { score: 700, hits: ranges(ws.slice(at, at + flat.length)) };
    }
    const sub = t.indexOf(q);
    if (sub >= 0) return { score: 500, hits: [[sub, sub + q.length]] };
    if (!loose) return null;
    const pos = subsequence(t, flat);
    if (!pos) return null;
    const span = pos[pos.length - 1] - pos[0] + 1;
    return { score: Math.max(100, Math.round(100 + 300 * flat.length / span)), hits: ranges(pos), scattered: true };
  }

  const list = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

  // wholeWords says whether the hits of a match on text start and end at word edges: "board" in
  // "Board's" does, in "clipboard" not; "proj-12" in "PROJ-12-qa-1.md" does, "proj-1" not.
  function wholeWords(text, hits) {
    const t0 = str(text), ws = starts(t0);
    return list(hits).length > 0 && hits.every(([a, b]) => (a === 0 || ws.includes(a)) && (b >= t0.length || !WORD.test(t0[b]) || ws.includes(b)));
  }

  // matchRow is the best match of a query on a row: its key exactly (1000, bolded where the title
  // shows it), its title, else its keywords or its subtitle at 0.8, which bold nothing; null when
  // nothing matches. exact tells a match of the whole title or key; other one of the keywords or the
  // subtitle, which match only by words or the text itself, as a long subtitle holds the letters of
  // almost any query in order; partial such a match that starts or ends inside a word, which tidy
  // drops beside better hits.
  function matchRow(query, row) {
    const q = fold(query).trim();
    if (!q) return { score: 0, hits: [], exact: false };
    if (row.key && fold(row.key) === q) {
      const at = fold(row.title).indexOf(q);
      return { score: 1000, hits: at >= 0 ? [[at, at + q.length]] : [], exact: true };
    }
    const m = match(q, row.title);
    if (m && m.score >= 800) return { ...m, exact: m.score === 1000 };
    let best = m ? { ...m, exact: m.score === 1000 } : null;
    for (const other of [...list(row.keywords), row.subtitle]) {
      if (!other) continue;
      const o = match(q, other, { loose: false });
      if (o && (!best || o.score * 0.8 > best.score)) best = { score: Math.round(o.score * 0.8), hits: [], exact: false, other: true, ...(wholeWords(other, o.hits) ? {} : { partial: true }) };
    }
    return best;
  }

  // ---- ranking

  // recallable is whether a row may be kept among the recents and lifted by them: not a write, nor a
  // row that says it is never kept (recent: null, as a layout reset's), so that neither becomes the
  // row Enter runs on an empty palette.
  const recallable = row => !!row && row.effect !== 'write' && row.recent !== null;

  // decayed is a recent's picks, each counting half less every three days, at now.
  const decayed = (rec, now) => (rec && rec.s > 0 ? rec.s * 0.5 ** (Math.max(0, now - (rec.at || 0)) / HALF_LIFE) : 0);
  // frecency is what a row's picks add to its score: 250 × min(1, Σ 0.5^(age / 3 days) / 4).
  const frecency = (rec, now) => Math.round(250 * Math.min(1, decayed(rec, now) / 4));

  // rank scores the candidates ({row, weight, order, ranked, fallback}) for a query: match × weight
  // + frecency (recents by row id) + context (row.context, 0–150), a write's its match alone, so that
  // where it was opened never makes a write the likely row. A query drops the rows that do not
  // match, but those a provider ranked itself (files, as the server orders them) and fallbacks (Ask
  // the agent: …), which show by being there and score nothing for the query their titles repeat,
  // so that every row that matches comes first. Sorted best first; ties go to the shorter title
  // (with nothing typed, as an alphabetical list, none), then the title, then the provider's order,
  // then the order given, so that a row keeps its place while characters are added.
  function rank(cands, query, { recents = {}, now = 0 } = {}) {
    const q = str(query).trim();
    const out = [];
    cands.forEach((c, i) => {
      const row = c.row;
      const m = row.kind === 'loading' || row.kind === 'error' ? { score: 0, hits: [], exact: false } : matchRow(q, row);
      if (q && !m && !c.ranked && !c.fallback) return;
      const w = typeof c.weight === 'number' ? c.weight : 1;
      const write = row.effect === 'write';
      const fr = recallable(row) ? frecency(recents[row.id], now) : 0;
      const ctx = write ? 0 : Math.max(0, Math.min(150, +row.context || 0));
      const matched = m && !c.fallback ? Math.round(m.score * w) : 0;
      out.push({ ...c, i, hits: m ? m.hits : [], exact: !!(m && m.exact), other: !!(m && m.other), partial: !!(m && m.partial) && !c.fallback, scattered: !!(m && m.scattered) && !c.fallback, match: m && !c.fallback ? m.score : 0, score: matched + fr + ctx });
    });
    return out.sort((a, b) => b.score - a.score || (q ? str(a.row.title).length - str(b.row.title).length : 0)
      || str(a.row.title).localeCompare(str(b.row.title)) || (a.order || 0) - (b.order || 0) || a.i - b.i);
  }

  // tidy is what of the ranked rows is listed. A row matched only by the query's letters scattered
  // through its title ("clean" in "Call them customers in the API, not clients") goes whenever a row
  // matched a word or the text itself, so it shows only when nothing better does; so does one matched
  // only inside a word of its keywords or subtitle ("board" in "to the clipboard", "proj-1" in
  // "PROJ-12-qa-1.md") whenever a row matched its title or whole words; rows a provider ranked itself
  // and fallbacks stay. And an item two providers offer (a ticket and its workspace:
  // the same row.same) shows once, as the better ranked of the two.
  function tidy(ranked) {
    const solid = ranked.some(r => r.match >= 500 || (r.match > 0 && !r.scattered));
    const whole = ranked.some(r => r.match > 0 && !r.scattered && !r.partial && !r.fallback);
    const seen = new Set();
    return ranked.filter(r => {
      if (solid && r.scattered && !r.ranked && !r.fallback) return false;
      if (whole && r.partial && !r.ranked && !r.fallback) return false;
      const same = r.row && r.row.same;
      if (!same) return true;
      if (seen.has(same)) return false;
      seen.add(same);
      return true;
    });
  }

  // placesOrder is the ~ scope's list with nothing typed: the workspaces first, those that need you
  // (row.you: true, or where Home lists it, 0 first) before the rest but the one the palette opened
  // in (row.here: you are there already), by that place, then in the order their provider gave (the
  // tab strip's, then the projects without a tab), then every other place as ranked.
  function placesOrder(ranked) {
    const ws = r => r.row && r.row.kind === 'workspace';
    const lead = r => (r.row.here || (r.row.you !== true && typeof r.row.you !== 'number') ? Infinity : r.row.you === true ? 0 : r.row.you);
    const first = list(ranked).filter(ws).sort((a, b) => (lead(a) === lead(b) ? 0 : lead(a) < lead(b) ? -1 : 1) || a.i - b.i);
    return [...first, ...list(ranked).filter(r => !ws(r))];
  }

  const sectionAt = s => { const i = SECTION_ORDER.indexOf(s); return i < 0 ? SECTION_ORDER.length - 1.5 : i; };

  // topHit is the id of the row to lift above the sections: the best row that is no fallback,
  // loading, error or refused one, when it matches exactly or scores at least 1.25 times the best
  // of every other section, and its title or key matched or its keywords or subtitle matched at 500
  // or more; '' for none.
  function topHit(ranked) {
    const ok = r => !r.fallback && !r.row.off && !r.row.stale && !['loading', 'error', 'more', 'message'].includes(r.row.kind);
    const best = ranked.find(r => ok(r) && r.match > 0);
    if (!best || (best.other && best.match < 500)) return '';
    if (best.exact) return best.row.id;
    const other = ranked.find(r => ok(r) && r.row.section !== best.row.section && r.match > 0);
    return !other || best.score >= TOP_RATIO * other.score ? best.row.id : '';
  }

  // sections groups ranked rows into sections in the fixed order, the top hit (top, an id) first and
  // not again in its own section. A section's rows keep the rank's order, or the order given for a
  // provider that ranked its own (ranked). In the All scope each section is capped (ROOMY's cap on a
  // large screen, roomy), its last row then a More… row that switches to the section's scope
  // (prefixes: section → prefix); in a
  // prefixed scope there is no top hit and 50 rows at most (the > scope's 500) but those of a section
  // it lists whole (WHOLE). Sections with no row are left out.
  function sections(ranked, { top = '', scope = '', prefixes = {}, roomy = false } = {}) {
    const by = new Map();
    let topRow = null;
    for (const r of ranked) {
      if (!scope && top && r.row.id === top && !topRow) { topRow = r; continue; }
      const name = r.row.section || 'Commands';
      if (!by.has(name)) by.set(name, []);
      by.get(name).push(r);
    }
    for (const rows of by.values()) if (rows.some(r => r.ranked)) rows.sort((a, b) => (a.ranked && b.ranked ? a.i - b.i : 0));
    const names = [...by.keys()].sort((a, b) => sectionAt(a) - sectionAt(b));
    const out = topRow ? [{ name: 'Top hit', rows: [topRow] }] : [];
    let left = SCOPE_CAPS[scope] || SCOPE_CAP;
    for (const name of names) {
      let rows = by.get(name);
      if (!scope) {
        const cap = roomy && name !== 'Ask' ? ROOMY.cap : CAPS[name] || CAP, prefix = prefixes[name];
        if (rows.length > cap) {
          rows = rows.slice(0, prefix ? cap - 1 : cap);
          if (prefix) rows.push({ row: { id: 'more:' + name, kind: 'more', section: name, title: `More ${name.toLowerCase()}…`, scope: prefix, keys: prefix }, hits: [], score: 0 });
        }
      } else if (!WHOLE.includes(name)) {
        rows = rows.slice(0, left);
        left -= rows.length;
      }
      if (rows.length) out.push({ name, rows });
    }
    return out;
  }

  // emptySections orders the empty state's sections ({name, title, rows}) and caps them: Recent,
  // This ticket, Needs you, Suggested, any other before Suggested, 16 rows at most (ROOMY's on a
  // large screen).
  function emptySections(secs, { roomy = false } = {}) {
    const at = s => { const i = EMPTY_ORDER.indexOf(s.name); return i < 0 ? EMPTY_ORDER.length - 1.5 : i; };
    let left = roomy ? ROOMY.emptyMax : EMPTY_MAX;
    const out = [];
    for (const s of [...secs].sort((a, b) => at(a) - at(b))) {
      const cap = roomy && s.name === 'Recent' ? ROOMY.recent : EMPTY_CAPS[s.name] || CAP;
      const rows = s.rows.slice(0, Math.min(left, cap));
      left -= rows.length;
      if (rows.length) out.push({ ...s, rows });
    }
    return out;
  }

  // ---- the active row

  const WORD_SPLIT = /[\s\-_/.:#›>()]+/;
  // deliberate reports whether a query picks a write on purpose: the write's title, or three
  // characters or more starting its title or one of its title's words.
  function deliberate(query, title) {
    const q = fold(query).trim(), t = fold(title).trim();
    if (!q) return false;
    if (q === t) return true;
    if (q.length < 3) return false;
    return t.startsWith(q) || t.split(WORD_SPLIT).some(w => w && w.startsWith(q));
  }

  const selectable = r => !!r && !r.stale && !['message', 'loading'].includes(r.kind);

  // pick is the index of the row to make active in rows (in the order shown): the one with the id
  // kept, while it is still there; else, of the rows that can run and are no write or a write the
  // query picks deliberately, the best (with best, as after a keystroke: a row its provider prefers
  // among those the query matched, File Structure's pick of the outline, else a row the query matched
  // by its score, else a fallback, Ask the agent: …, before a server's row that matched nothing) or
  // the first; -1 when every row is a write the query does not pick. A list of choices (choices) made of
  // writes and dialogs only, Move to's lanes, has no active row until one is moved to or typed for.
  function pick(rows, { keep = '', query = '', best = false, choices = false } = {}) {
    if (keep) {
      const i = rows.findIndex(r => r && r.id === keep);
      if (i >= 0 && selectable(rows[i])) return i;
    }
    const runs = r => selectable(r) && !r.off && r.kind !== 'error';
    const waits = choices && rows.filter(runs).every(r => r.effect === 'write' || r.effect === 'dialog');
    const ok = r => runs(r) && ((r.effect !== 'write' && !waits) || deliberate(query, r.title));
    if (!best) return rows.findIndex(ok);
    const tier = r => (r.fallback ? 1 : r.match === 0 ? 0 : r.prefer ? 3 : 2);
    let at = -1;
    rows.forEach((r, i) => {
      if (!ok(r)) return;
      const d = at < 0 ? 1 : tier(r) - tier(rows[at]) || (r.score || 0) - (rows[at].score || 0);
      if (d > 0) at = i;
    });
    return at;
  }

  // step moves the active row by d among the rows that can be active, wrapping at the ends unless
  // clamp (Page Up / Page Down), from -1 to the first or the last.
  function step(rows, at, d, clamp = false) {
    const ok = rows.map((r, i) => (selectable(r) ? i : -1)).filter(i => i >= 0);
    if (!ok.length) return -1;
    if (at < 0 || !ok.includes(at)) return d > 0 ? ok[0] : ok[ok.length - 1];
    let k = ok.indexOf(at) + d;
    if (clamp) k = Math.max(0, Math.min(ok.length - 1, k));
    else k = ((k % ok.length) + ok.length) % ok.length;
    return ok[k];
  }

  // ---- recents

  // remember adds a pick to the recents (newest first, 50 at most): what the row's recent names,
  // {id, kind, ref, title, subtitle}, its picks counted (n) and decayed (s at at). A write is never
  // kept: a write row's recent, when it has one, names the item it acted on.
  function remember(recents, row, now) {
    const r = row && row.recent;
    if (!r || !r.kind || r.ref == null || (row.effect === 'write' && !r.id)) return Array.isArray(recents) ? recents : [];
    const id = r.id || row.id;
    const old = (Array.isArray(recents) ? recents : []).find(e => e && e.id === id);
    const entry = { id, kind: r.kind, ref: r.ref, title: str(r.title || row.title), subtitle: str(r.subtitle != null ? r.subtitle : row.subtitle || ''), at: now, n: (old ? old.n || 0 : 0) + 1, s: decayed(old, now) + 1 };
    return [entry, ...(Array.isArray(recents) ? recents : []).filter(e => e && e.id !== id)].slice(0, RECENT_MAX);
  }

  // recentsById maps the recents by id, for rank's frecency.
  const recentsById = recents => Object.fromEntries((Array.isArray(recents) ? recents : []).filter(e => e && e.id).map(e => [e.id, e]));

  // recentOrder is the recents to show, newest first, but those of the place the palette was opened
  // in (here: ids).
  const recentOrder = (recents, here = []) => (Array.isArray(recents) ? recents : []).filter(e => e && e.id && !here.includes(e.id)).sort((a, b) => (b.at || 0) - (a.at || 0));

  // ---- writes

  const WRITE_WORDS = { ledger: 'the ledger', Jira: 'Jira', GitHub: 'GitHub', terminal: 'the terminal' };
  // markText is a write's mark, as its row shows it: "ledger · Jira".
  const markText = writes => list(writes).join(' · ');
  // writesText says what a write writes, for its row's label: "writes the ledger and Jira".
  function writesText(writes) {
    const w = list(writes).map(x => WRITE_WORDS[x] || x);
    if (!w.length) return '';
    return 'writes ' + (w.length === 1 ? w[0] : w.slice(0, -1).join(', ') + ' and ' + w[w.length - 1]);
  }

  // ---- the Board's menus

  const unescape = s => str(s).replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim();
  const spanOf = (html, cls) => { const m = new RegExp(`<span class="${cls}">([\\s\\S]*?)</span>`).exec(html); return m ? unescape(m[1]) : ''; };

  // menuRows turns menu items as the Board builds them ({html, title, action, items, write}, its
  // mi(icon, label, sub): a .mcheck, the label's span, maybe a .msub; a refused one's label .bm-off)
  // into rows: the label as title, the .msub or the tooltip as subtitle, checked by a ✓, refused
  // (off, the tooltip saying why), and the effect: the item's write ([what it writes]), else a
  // dialog for a label ending in "…", else a read. 'sep' goes. An item with items drills into them
  // (choices) and its action is never called; a refused one runs nothing.
  function menuRows(items, idPrefix = 'm') {
    const out = [];
    list(items).forEach((it, i) => {
      if (!it || it === 'sep' || typeof it !== 'object') return;
      const html = str(it.html);
      const off = /<span class="bm-off">/.test(html);
      const label = off ? spanOf(html, 'bm-off') : unescape((/<span>([\s\S]*?)<\/span>/.exec(html.replace(/<span class="mcheck">[\s\S]*?<\/span>/, '')) || [])[1]);
      const sub = spanOf(html, 'msub');
      const writes = Array.isArray(it.write) ? it.write.slice() : null;
      const row = {
        id: `${idPrefix}:${i}:${label}`, kind: 'action', title: label, subtitle: sub || str(it.title), checked: /^\s*✓/.test(spanOf(html, 'mcheck')),
        effect: writes ? 'write' : /…$/.test(label) ? 'dialog' : 'read', off: off ? str(it.title) || 'Not now' : '',
      };
      if (writes) row.writes = writes;
      if (it.items) row.choices = () => menuRows(typeof it.items === 'function' ? it.items() : it.items, row.id);
      else if (!off && typeof it.action === 'function') row.run = () => it.action();
      out.push(row);
    });
    return out;
  }

  // ---- keys

  // MONACO_CMDK maps the second key of Monaco's ⌘K chords (Ctrl+K off the Mac) to the command it
  // runs, as the vendored bundle binds them (KeyChord(2089, …)), but ⌘K ⌘K: ⌘K closes the palette.
  // Keys are Mod+ (⌘ on the Mac, Ctrl elsewhere), Shift+ and the event's code.
  const MONACO_CMDK = {
    'Mod+KeyC': 'editor.action.addCommentLine', 'Mod+KeyU': 'editor.action.removeCommentLine',
    'Mod+KeyF': 'editor.action.formatSelection', 'Mod+KeyX': 'editor.action.trimTrailingWhitespace',
    'Mod+KeyD': 'editor.action.moveSelectionToNextFindMatch', 'Mod+KeyI': 'editor.action.showHover',
    'Mod+Digit0': 'editor.foldAll', 'Mod+KeyJ': 'editor.unfoldAll',
    'Mod+BracketLeft': 'editor.foldRecursively', 'Mod+BracketRight': 'editor.unfoldRecursively',
    'Mod+KeyL': 'editor.toggleFold', 'Mod+Shift+KeyL': 'editor.toggleFoldRecursively',
    'Mod+Digit1': 'editor.foldLevel1', 'Mod+Digit2': 'editor.foldLevel2', 'Mod+Digit3': 'editor.foldLevel3', 'Mod+Digit4': 'editor.foldLevel4',
    'Mod+Digit5': 'editor.foldLevel5', 'Mod+Digit6': 'editor.foldLevel6', 'Mod+Digit7': 'editor.foldLevel7',
    'Mod+Slash': 'editor.foldAllBlockComments', 'Mod+Digit8': 'editor.foldAllMarkerRegions', 'Mod+Digit9': 'editor.unfoldAllMarkerRegions',
    'Mod+Minus': 'editor.foldAllExcept', 'Mod+Equal': 'editor.unfoldAllExcept',
    'Mod+Comma': 'editor.createFoldingRangeFromSelection', 'Mod+Period': 'editor.removeManualFoldingRanges',
    'Mod+KeyB': 'editor.action.setSelectionAnchor',
    F12: 'editor.action.revealDefinitionAside', 'Mod+F12': 'editor.action.revealDefinitionAside', F2: 'togglePeekWidgetFocus',
  };

  // modOf reports whether a key event holds the platform's command key alone among ⌘ and Ctrl: ⌘ on
  // the Mac, Ctrl elsewhere.
  const modOf = (e, mac) => (mac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey);

  // chordKey tells the palette's chord a key event is: 'open' for ⌘K (Ctrl+K off the Mac), 'commands'
  // for ⌘⇧P (Ctrl+Shift+P), '' for any other key; never while an IME composes.
  function chordKey(e, mac) {
    if (!e || e.isComposing || e.keyCode === 229 || e.altKey || !modOf(e, mac)) return '';
    if (e.code === 'KeyK' && !e.shiftKey) return 'open';
    if (e.code === 'KeyP' && e.shiftKey) return 'commands';
    return '';
  }

  // secondKey is the MONACO_CMDK key a key event is, '' for none.
  function secondKey(e, mac) {
    if (!e || e.isComposing || e.altKey || (mac ? e.ctrlKey : e.metaKey)) return '';
    const k = (modOf(e, mac) ? 'Mod+' : '') + (e.shiftKey ? 'Shift+' : '') + e.code;
    return Object.prototype.hasOwnProperty.call(MONACO_CMDK, k) ? k : '';
  }

  // termChord reports whether a second Ctrl+K, at now, came soon enough after the palette opened from
  // a terminal on the first (at opened) to be that terminal's own Ctrl+K, off the Mac.
  const termChord = (opened, now) => now - opened >= 0 && now - opened <= TERM_CHORD_MS;

  // scopeKey is the scope a key that searches opens the palette on, null for any other key: Go to
  // File (Mod+P) and Recent Files (Mod+E) the files, whose list with nothing typed is the recent ones;
  // Go to Symbol (Mod+Shift+N) and File Structure (Mod+F12) the symbols, the file's first. Mod
  // is ⌘ on the Mac and Ctrl elsewhere, as in the palette's input, where the Mac's Ctrl+P and Ctrl+E
  // move the caret; app.js's window handler takes Ctrl and ⌘ alike outside it (apputil.appKey).
  function scopeKey(e, mac) {
    if (!e || e.isComposing || e.altKey || !modOf(e, mac)) return null;
    if (e.key === 'F12') return e.shiftKey ? null : '@';
    const k = String(e.key || '').toLowerCase();
    if (!e.shiftKey && (k === 'p' || k === 'e')) return '/';
    if (e.shiftKey && k === 'n') return '@';
    return null;
  }

  // goplsMissing words a symbol search that failed because gopls is not installed (the server's
  // fork/exec or "executable file not found" error): one plain line with the fix; '' for any other error.
  function goplsMissing(message) {
    const m = String(message || '');
    if (!/gopls/i.test(m) || !/(no such file or directory|executable file not found|not found in \$?PATH|not installed)/i.test(m)) return '';
    return 'Workspace symbols need gopls, which is not installed: run go install golang.org/x/tools/gopls@latest';
  }

  return {
    goplsMissing,
    SCOPES, scopeOf, SECTION_ORDER, CAPS, SCOPE_CAPS, EMPTY_ORDER, EMPTY_CAPS, EMPTY_MAX, ROOMY, RECENT_MAX, HALF_LIFE, TERM_CHORD_MS, TOP_RATIO,
    EMPTY_CAPS, parse, fold, starts, match, matchRow, frecency, rank, tidy, topHit, sections, emptySections, deliberate, pick, step,
    remember, recentsById, recentOrder, placesOrder, recallable, wholeWords, markText, writesText, menuRows, MONACO_CMDK, chordKey, secondKey, termChord, scopeKey,
  };
})();

if (typeof module !== 'undefined') module.exports = paletteutil;
