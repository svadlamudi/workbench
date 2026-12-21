'use strict';
// doccommentsutil.js: the pure helpers of the comments on a ticket's documents in the Plan tab and the
// Report (doccomments.js): a document's lines and the headings each sits under (docHeading, as the
// server's reviewdocs.go has them), a passage found again in a document as the server finds it
// (docLocate: exact, trimmed, blind to list numbers, task boxes and white space, then to how its lines
// are wrapped, under its own heading first), the line math of a point of the rendered document
// (lineIn, trusts), the words a selection quotes (quoteText), where a document's comments go and
// which are outdated (placed), the strip's rows (stripRows), the outline's counts (outlineCounts),
// stepping through comments (step), the lines a comment may name (commentable) and what holds a
// re-render (holds). No DOM, so the node tests load it; the browser sees it as the global
// doccommentsutil.

const doccommentsutil = (() => {
  const REACH = 40;           // lines around its place a passage is looked for first, as reviews.go's reviewReach
  const QUOTE_MAX = 200;      // characters of the words selected a comment keeps
  const HEADING_MAX = 1 << 10; // bytes of UTF-8 of the headings a passage sits under, as reviewMaxHeading
  const HEADING_SEP = ' › ';
  const MID_LINE_WORDS = 3;   // words an anchor needs to start or end inside a line re-wrapped, as reviewdocs.go's midLineWords

  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const blank = l => !str(l).trim();

  // linesOf is a document's lines as the renderer and the server read them: split at \n, a \r
  // before it dropped.
  const linesOf = markdown => str(markdown).split('\n').map(l => l.replace(/\r$/, ''));

  // anchorLines are the lines of a comment's anchor; a line end at its end ends its last line.
  const anchorLines = anchor => linesOf(str(anchor).replace(/\r\n/g, '\n').replace(/\n$/, ''));

  // normLine is a line without what a revision changes around its words: its indent, quote marks,
  // list marker and task box taken off its start, its white space collapsed.
  const NORM_LEAD = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+)?(?:\[[ xX]\]\s+)?/;
  const normLine = l => str(l).replace(NORM_LEAD, '').replace(/\s+/g, ' ').trim();

  // ---- headings

  const FENCE = /^ {0,3}(`{3,}|~{3,})/;
  const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
  const TABLE_DELIM = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
  const ROW_ID = /^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*/;

  // splitRow is a table row's cells, as reviewdocs.go splits them: its outer pipes dropped, split at
  // the pipes no backslash escapes, each trimmed.
  function splitRow(line) {
    let s = str(line).trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let k = 0; k < s.length; k++) {
      if (s[k] === '|' && (k === 0 || s[k - 1] !== '\\')) { cells.push(cur.trim()); cur = ''; continue; }
      cur += s[k];
    }
    cells.push(cur.trim());
    return cells;
  }

  const plainCell = c => str(c).trim().replace(/^[*_`]+|[*_`]+$/g, '').trim();

  // rowID is the ID of the table row line start (1-based) is, from its table's ID column (a head
  // cell reading ID, its marks stripped, any case); '' for a line no body row of a table with one.
  function rowID(lines, start) {
    const i = start - 1;
    if (i < 0 || i >= lines.length || !lines[i].includes('|')) return '';
    for (let d = i - 1; d >= 1; d--) {
      if (blank(lines[d]) || !lines[d].includes('|')) return '';
      if (TABLE_DELIM.test(lines[d]) && lines[d].includes('-')) {
        const head = splitRow(lines[d - 1]), row = splitRow(lines[i]);
        const k = head.findIndex(h => plainCell(h).toLowerCase() === 'id');
        if (k < 0 || k >= row.length) return '';
        const m = ROW_ID.exec(row[k].replace(/^[*_`]+/, ''));
        return m ? m[0] : '';
      }
    }
    return '';
  }

  // cutBytes is s cut to at most max bytes of UTF-8, on a character.
  function cutBytes(s, max) {
    let n = 0, out = '';
    for (const ch of s) {
      const cp = ch.codePointAt(0), b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
      if (n + b > max) break;
      n += b;
      out += ch;
    }
    return out;
  }

  // headingsAt is the headings each line of a document sits under (0-based, the line itself
  // included): the ATX headings above it outside fenced code, each popping the deeper or equal ones
  // before it, level 1 left out, joined by ' › '; then, for a body row of a table with an ID column,
  // the row's ID. Cut at HEADING_MAX bytes on a character. Setext headings are not named.
  function headingsAt(lines) {
    const L = list(lines).map(str), out = [], stack = [];
    let fence = '';
    L.forEach((l, i) => {
      const f = FENCE.exec(l);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length && !l.slice(f[0].length).trim()) fence = '';
      } else if (!fence) {
        const m = ATX.exec(l);
        if (m) {
          const level = m[1].length;
          while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
          stack.push({ level, text: str(m[2]).split(/\s+/).filter(Boolean).join(' ') });
        }
      }
      const path = stack.filter(h => h.level > 1 && h.text).map(h => h.text);
      const id = fence ? '' : rowID(L, i + 1);
      if (id) path.push(id);
      out.push(cutBytes(path.join(HEADING_SEP), HEADING_MAX));
    });
    return out;
  }

  // docHeading is the headings line start (1-based) of a document sits under (headingsAt).
  const docHeading = (lines, start) => headingsAt(list(lines).slice(0, Math.max(0, start)))[start - 1] || '';

  // ---- finding a passage again

  // normWords are the words of a line normLine gave: split at its spaces, none for an empty one.
  const normWords = n => (n ? n.split(' ') : []);

  // seen keeps what docLocate works out once per document read: its lines' headings, their text
  // trimmed and normalized, and their words.
  const seen = new WeakMap();
  function prepared(lines) {
    let p = seen.get(lines);
    if (!p) {
      const L = lines.map(str), normed = L.map(normLine);
      p = { L, heads: headingsAt(L), trimmed: L.map(l => l.trim()), normed, words: normed.map(normWords) };
      seen.set(lines, p);
    }
    return p;
  }

  // docLocate finds a passage of a document (anchor: its k lines; start: its first line when last
  // found, 1-based; heading: the headings it sat under then) in lines, as the server's docLocate does,
  // by four passes in turn, the first that decides deciding: exact; trimmed (the white space around
  // each line aside); normalized (normLine); re-wrapped (the anchor's normalized words in a row in a
  // run of lines whose normalized words are not empty, from a word to a word however the lines wrap
  // them, the lines its first and last words are on; fewer than MID_LINE_WORDS words, from a line's
  // first word to a line's last). Of the places a pass matches it takes the nearest within REACH of
  // start under heading (below before above), else the only one under heading, else the nearest within
  // REACH, else the only one; several, all beyond REACH, none alone under heading, decide nothing. An
  // empty heading prefers nothing. {at, end, text}, 1-based, the text there; null when it is nowhere.
  function docLocate(lines, start, anchor, heading = '') {
    if (!Array.isArray(lines)) return null;
    const { L, heads, trimmed, normed, words } = prepared(lines), want = anchorLines(anchor), k = want.length;
    const wantTrim = want.map(w => w.trim()), wantNorm = want.map(normLine), wantWords = wantNorm.flatMap(normWords);
    const whole = wantWords.length < MID_LINE_WORDS; // the anchor's words re-wrapped are whole lines
    const rows = (s, same) => (s + k - 1 <= L.length && want.every((_, i) => same(s - 1 + i, i)) ? s + k - 1 : 0);
    // from is the line the anchor's words end on when they are in a row from word j of line s on, as
    // its last word when whole, 0 when they are not
    const from = (s, j) => {
      let n = 0;
      for (let t = s, ws = words[s - 1].slice(j); ; ws = words[t], t++) {
        for (let i = 0; i < ws.length; i++) {
          if (ws[i] !== wantWords[n]) return 0;
          if (++n === wantWords.length) return whole && i < ws.length - 1 ? 0 : t;
        }
        if (t === L.length || !words[t].length) return 0;
      }
    };
    const rewrap = s => {
      if (!wantWords.length) return 0;
      for (let j = 0; j < words[s - 1].length && !(j > 0 && whole); j++) { const e = from(s, j); if (e) return e; }
      return 0;
    };
    const passes = [s => rows(s, (j, i) => L[j] === want[i]), s => rows(s, (j, i) => trimmed[j] === wantTrim[i]), s => rows(s, (j, i) => normed[j] === wantNorm[i]), rewrap];
    const near = set => set.filter(c => Math.abs(c.s - start) <= REACH).sort((a, b) => Math.abs(a.s - start) - Math.abs(b.s - start) || b.s - a.s)[0] || null;
    for (const pass of passes) {
      const found = [];
      for (let s = 1; s <= L.length; s++) { const e = pass(s); if (e) found.push({ s, e }); }
      if (!found.length) continue;
      const under = heading ? found.filter(c => heads[c.s - 1] === heading) : [];
      const pick = near(under) || (under.length === 1 ? under[0] : null) || near(found) || (found.length === 1 ? found[0] : null);
      if (pick) return { at: pick.s, end: pick.e, text: L.slice(pick.s - 1, pick.e).join('\n') };
    }
    return null;
  }

  // trimEnd is a 0-based range of lines without its trailing blank lines, never above its first.
  function trimEnd(lines, a, e) {
    while (e > a && blank(lines[e])) e--;
    return [a, e];
  }

  // ---- a point of the rendered document

  // lineIn is the source line (0-based) of a point of the rendered document in its owner (the element
  // whose data-line and data-end it reads, a..e, trailing blank lines trimmed): a one-place owner
  // (whole: a table row, a rule, a raw HTML block's marker, a diagram, a span the Report stamped) is
  // [a, e]; a heading is its first line; otherwise a plus the line breaks before the point in the
  // owner (breaks), plus one in fenced code (its fence line), less one in a list, a table or a quote
  // (the line break after their open tag), clamped to the owner. {line, from, to}: the point's line,
  // and the lines a passage starting or ending there takes.
  function lineIn({ tag = '', a = 0, e = a, fenced = false, breaks = 0, whole = false } = {}) {
    if (whole) return { line: a, from: a, to: e };
    if (/^H[1-6]$/.test(tag)) return { line: a, from: a, to: a };
    const n = breaks + (fenced ? 1 : 0) - (/^(UL|OL|TABLE|BLOCKQUOTE)$/.test(tag) ? 1 : 0);
    const line = Math.max(a, Math.min(e, a + Math.max(0, n)));
    return { line, from: line, to: line };
  }

  // trusts reports whether an element's lines (inner, {a, e}) can be its own: in order, and within
  // those of the nearest element with lines holding it (outer; null for none), so that raw HTML in a
  // block never points elsewhere.
  const trusts = (outer, inner) => !!inner && inner.a <= inner.e && (!outer || (outer.a <= inner.a && inner.e <= outer.e));

  // plainText is text a comment keeps of its passage (the words selected, the headings) as the server
  // takes it: no control character, which it refuses and a person never reads, its white space
  // collapsed.
  const plainText = s => str(s).replace(/[\x00-\x08\x0e-\x1f\x7f-\x9f]/g, '').replace(/\s+/g, ' ').trim();

  // quoteText is the words a selection quotes (plainText), cut at QUOTE_MAX characters on a word with
  // "…".
  function quoteText(s) {
    const t = plainText(s);
    if (t.length <= QUOTE_MAX) return t;
    const cut = t.slice(0, QUOTE_MAX), sp = cut.lastIndexOf(' ');
    return (sp > QUOTE_MAX / 2 ? cut.slice(0, sp) : cut) + '…';
  }

  // ---- a document's comments

  const isDocOf = (c, key, name) => !!c && c.kind === 'doc' && !!c.doc && c.doc.key === key && c.doc.name === name;
  const byStart = (x, y) => x.start - y.start || x.end - y.end || (str(x.c.created) < str(y.c.created) ? -1 : str(x.c.created) > str(y.c.created) ? 1 : 0) || (x.c.id < y.c.id ? -1 : 1);

  // placed is where the comments on a document (key, name) go in the text it shows (lines), each
  // found again by docLocate from its lines and heading, as GET /api/reviews may not have anchored
  // it again yet: {placed: [{c, start, end}] in line order, outdated: [c]}, outdated holding those
  // the server marked so and those not found. Resolved ones only with resolved.
  function placed(comments, key, name, lines, { resolved = false } = {}) {
    const out = { placed: [], outdated: [] };
    for (const c of list(comments)) {
      if (!isDocOf(c, key, name) || (c.status === 'resolved' && !resolved)) continue;
      const f = c.status === 'outdated' ? null : docLocate(list(lines), c.start, c.anchor, c.doc.heading || '');
      if (f) out.placed.push({ c, start: f.at, end: f.end }); else out.outdated.push(c);
    }
    out.placed.sort(byStart);
    out.outdated.sort((x, y) => byStart({ c: x, start: x.start, end: x.end }, { c: y, start: y.start, end: y.end }));
    return out;
  }

  const lineLabel = (start, end) => (end > start ? `L${start}–${end}` : `L${start}`);
  // firstLine is a comment's one line as its row in every pane reads it (paneutil.leadLine).
  const P = typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js');
  const firstLine = c => P.leadLine(c.body).text;
  const open = c => c.status === 'draft' || c.status === 'submitted';

  // stripRows are the rows of a document's strip, in order: the outdated comments of the document
  // shown (outdated: placed's), {kind: 'outdated'}; the open and outdated ones of the view's other
  // documents (docs: [{name, role, run, label}], in the picker's order), 'other'; those on documents
  // of the view (roles) no longer listed, 'gone'; and the boxes put aside on documents no longer
  // listed (boxes: [{key, name, text}]), 'box'. Resolved comments only with resolved. Each row is
  // {kind, c (box for a box), name (its document's), label}.
  function stripRows(comments, doc, docs, { outdated = [], resolved = false, roles = [], boxes = [] } = {}) {
    const d = doc || {}, listed = list(docs), names = new Set(listed.map(x => x.name)), rows = [];
    const latest = Math.max(0, ...listed.filter(x => x.role === 'qa').map(x => +x.run || 0));
    const shows = c => open(c) || c.status === 'outdated' || (resolved && c.status === 'resolved');
    // where is a comment's place in its row: its lines, "was" them when they are gone (was: the page
    // does not find them, whatever the server says yet), or the QA run that superseded it.
    const where = (c, was = c.status === 'outdated') => {
      const h = str(c.doc && c.doc.heading), lines = lineLabel(c.start, c.end);
      const since = c.status === 'outdated' && c.doc.gone === 'superseded' ? `${latest ? `QA ${latest}` : 'A later QA run'} ran since · ${lines}` : was ? `was ${lines}` : lines;
      return [since, h, firstLine(c)].filter(Boolean).join(' · ');
    };
    const mine = list(comments).filter(c => c && c.kind === 'doc' && c.doc && c.doc.key === d.key && shows(c));
    const sorted = cs => cs.slice().sort((x, y) => x.start - y.start || x.end - y.end || (str(x.created) < str(y.created) ? -1 : 1));
    for (const c of list(outdated)) if (shows(c)) rows.push({ kind: 'outdated', c, name: c.doc.name, label: where(c, true) });
    for (const x of listed) {
      if (x.name === d.name) continue;
      for (const c of sorted(mine.filter(c => c.doc.name === x.name))) rows.push({ kind: 'other', c, name: x.name, label: `On ${x.label || x.name} · ${where(c)}` });
    }
    const gone = mine.filter(c => c.doc.name !== d.name && !names.has(c.doc.name) && list(roles).includes(c.doc.role));
    for (const c of gone.sort((x, y) => (x.doc.name < y.doc.name ? -1 : x.doc.name > y.doc.name ? 1 : x.start - y.start))) {
      rows.push({ kind: 'gone', c, name: c.doc.name, label: `On ${c.doc.name}, no longer there · ${where(c, false)}` });
    }
    for (const b of list(boxes)) {
      if (b && b.key === d.key && b.name !== d.name && !names.has(b.name)) rows.push({ kind: 'box', box: b, name: b.name, label: `A comment you were writing on ${b.name}, which is no longer there` });
    }
    return rows;
  }

  // outlineCounts counts the open comments (placed's) under each entry of a document's outline
  // (entries: [{line}], each heading's 0-based line, in order): a comment counts under the last entry
  // at or above its passage's first line, none above the first. [{open, drafts}] by entry.
  function outlineCounts(entries, placedOnes) {
    const es = list(entries), out = es.map(() => ({ open: 0, drafts: 0 }));
    for (const p of list(placedOnes)) {
      if (!p || !p.c || !open(p.c)) continue;
      let at = -1;
      es.forEach((e, k) => { if (e.line <= p.start - 1) at = k; });
      if (at < 0) continue;
      out[at].open++;
      if (p.c.status === 'draft') out[at].drafts++;
    }
    return out;
  }

  // step is the id after cur (dir 1) or before it (dir -1) in ids, wrapping; the first or the last
  // with none picked; null for no ids.
  function step(ids, cur, dir = 1) {
    const l = list(ids);
    if (!l.length) return null;
    const at = l.indexOf(cur);
    if (at < 0) return dir < 0 ? l[l.length - 1] : l[0];
    return l[(at + (dir < 0 ? -1 : 1) + l.length) % l.length];
  }

  // commentable is the last line (0-based) of a document a comment may name: a document the route cut
  // short (truncated) leaves out its last line, which may be partial; -1 for none.
  const commentable = ({ truncated = false, lines = [] } = {}) => Math.max(-1, list(lines).length - 1 - (truncated ? 1 : 0));

  // holds reports whether a re-render of the view waits: a selection is in the document (selecting),
  // or one of its boxes ([{focused, text}]) has the focus or typed text.
  const holds = ({ selecting = false, boxes = [] } = {}) => !!selecting || list(boxes).some(b => !!b && (!!b.focused || !!str(b.text).trim()));

  return { REACH, QUOTE_MAX, HEADING_MAX, HEADING_SEP, linesOf, normLine, headingsAt, docHeading, docLocate, trimEnd, lineIn, trusts, plainText, quoteText, placed, stripRows, outlineCounts, step, commentable, holds };
})();

if (typeof module !== 'undefined') module.exports = doccommentsutil;
