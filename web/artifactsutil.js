'use strict';
// artifactsutil.js: the pure helpers of the Artifacts tool (artifacts.js), a ticket's QA captures and
// reports: a capture's name read as its phase, state and variant (parseName), the QA rounds its
// captures fall in (roundsOf), the gallery they make, filtered (galleryOf), the captures a Markdown
// text cites and the notes beside them (refsIn, notesOf), criteria tables and their verdicts
// (criteriaOf, verdictOf, summaryOf), a QA report's parts (parseQAReport), where a report cites each
// capture (citesOf), the order of a hand-off's sections (sectionOrder), a spot drawn on a capture
// (regionOf), the pins of a capture's comments (pinsOf), the diagrams the Report draws (plainDiagram),
// a video's length (videoLength), the strip's button (toolOf), the folders a listing read and how they
// are named (savedIn, sharedFolders, shortPath, goneFrom), why it left a name out (skippedTip), a
// GIF's frames (gifDelays, frameAt), and the keys of the tab and of the lightbox (paneKey, lbKey). No
// DOM, so the node tests load it; the browser sees it as the global artifactsutil.

const artifactsutil = (() => {
  const SHORTCUT = 'Alt+4';
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ---- a capture's name

  // A capture's kind by its extension, as the listing tells them (artifacts.go's artifactTypes).
  const KINDS = { png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'animation', mp4: 'video', webm: 'video' };
  const EXTS = Object.keys(KINDS);
  const PHASES = ['before', 'after'];
  const OTHER = 'other';
  const TAG = /^(r\d{1,3}|rerun|live)$/i;   // what may come between a phase and its state
  const VARIANTS = ['dark', 'light'];       // a theme, the last part of a state
  // A Jira key of a project of letters only, whose older captures dropped its hyphen: proj1014_.
  const LETTERS_KEY = /^[A-Z]+-[0-9]+$/;

  // prefixesOf are what the names of key's captures start with, in lower case: its key and _, and for
  // a Jira key of a project of letters only its key without the hyphen and _ too (AB1-2's would be
  // ab12_, which is AB-12's).
  function prefixesOf(key) {
    const k = String(key || '').toLowerCase();
    return LETTERS_KEY.test(String(key || '')) ? [k + '_', k.replace(/-/g, '') + '_'] : [k + '_'];
  }

  // parseName reads a capture's name, <prefix>_<phase>_[tags_]<state>[_<variant>].<ext>: {kind, ext,
  // phase (before, after or other), lead (other's first word), tags (r3, rerun, live), state, label
  // (the state in words), variant (dark or light), pair (what a before and its after share)}.
  function parseName(name, key) {
    const n = String(name || ''), dot = n.lastIndexOf('.');
    const ext = dot > 0 ? n.slice(dot + 1).toLowerCase() : '', base = dot > 0 ? n.slice(0, dot) : n;
    const prefix = prefixesOf(key).find(p => base.toLowerCase().startsWith(p)) || '';
    const tokens = base.slice(prefix.length).split('_').filter(Boolean);
    const first = (tokens[0] || '').toLowerCase(), phase = PHASES.includes(first) ? first : OTHER, tags = [];
    if (phase !== OTHER) {
      tokens.shift();
      while (tokens.length > 1 && TAG.test(tokens[0])) tags.push(tokens.shift().toLowerCase());
    }
    let state = tokens.join('_'), variant = '';
    const parts = state.split(/[-_]/), last = (parts[parts.length - 1] || '').toLowerCase();
    if (parts.length > 1 && VARIANTS.includes(last)) {
      variant = last;
      state = state.slice(0, state.length - last.length - 1);
    }
    const label = state.replace(/[-_]+/g, ' ').trim();
    return { kind: KINDS[ext] || '', ext, phase, lead: phase === OTHER ? first : '', tags, state, label, variant, pair: phase === OTHER ? '' : `${label}|${variant}` };
  }

  // TYPES names a capture's type as people read it, by its extension.
  const TYPES = { png: 'PNG', jpg: 'JPEG', jpeg: 'JPEG', gif: 'GIF', webp: 'WebP', mp4: 'MP4', webm: 'WebM' };
  const typeLabel = ext => TYPES[String(ext || '').toLowerCase()] || String(ext || '').toUpperCase();

  // ---- times

  const ISO = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/;

  // stamp is a time of the listing (RFC 3339 in UTC, to the nanosecond, as Go writes them) as a
  // string that sorts as the times do, to the nanosecond: equal times tie. '' for none.
  function stamp(iso) {
    const m = ISO.exec(String(iso || ''));
    if (m) return `${m[1]}.${(m[2] || '').padEnd(9, '0')}`;
    const t = Date.parse(iso || '');
    return Number.isNaN(t) ? '' : stamp(new Date(t).toISOString());
  }

  // ---- what Markdown cites

  const NAME_CHARS = 'A-Za-z0-9._-';                // a capture's name, which a glob's * is a run of
  const TOKEN = /[A-Za-z0-9][A-Za-z0-9._*-]*/g;     // a name, a glob, or a word of text
  const BARE_AFTER = /[\s`(,;:]/;                   // what a bare name may follow
  const PATH_STOP = /[\s`'"()<>|]/;                 // what ends a path, going back from a name
  const SHORTHAND = /\b(?:before|after)_[a-z0-9_-]+\b/g;
  const ALNUM = /[A-Za-z0-9]/;

  // nameIn is the listed name a token of text is, or starts with where a name may end: a sentence's
  // full stop may follow it, a longer name's extension (….png.bak) may not.
  function nameIn(tok, known) {
    if (known.has(tok)) return tok;
    for (let i = tok.indexOf('.'); i > 0; i = tok.indexOf('.', i + 1)) {
      if (!ALNUM.test(tok[i + 1] || '') && known.has(tok.slice(0, i))) return tok.slice(0, i);
    }
    return '';
  }

  // globbed lists the listed names a glob of the key's names matches (its * any run of a name's
  // characters), in listing order.
  function globbed(tok, names, prefixes) {
    const g = tok.replace(/\.+$/, '');
    if (!prefixes.some(p => g.toLowerCase().startsWith(p))) return [];
    const re = new RegExp(`^${g.split('*').map(reEsc).join(`[${NAME_CHARS}]*`)}$`);
    return names.filter(n => re.test(n));
  }

  // inPath reports whether the text before at ends a path, (~|/)…/, which a name then ends.
  function inPath(s, at) {
    if (s[at - 1] !== '/') return false;
    let i = at - 2;
    while (i >= 0 && !PATH_STOP.test(s[i])) {
      if (s[i] === '/' || s[i] === '~') return true;
      i--;
    }
    return false;
  }

  // refsIn lists the captures of names (the listing's) a text mentions, in the order it mentions them,
  // once each: a path ending in one (/tmp/<name>, ~/captures/<name>, /Users/…/<name>), a bare name
  // after the start, a blank or `,(;: and a glob of the key's names (proj-123_after_r3_*.png). With
  // shorthand, a criteria table's evidence, before_<state> and after_<state> name
  // <prefix><shorthand>.<ext> too.
  function refsIn(text, names, key = '', { shorthand = false } = {}) {
    const s = String(text || ''), all = list(names), known = new Set(all), prefixes = prefixesOf(key), found = [];
    for (const m of s.matchAll(TOKEN)) {
      const at = m.index, tok = m[0];
      if (at > 0 && !BARE_AFTER.test(s[at - 1]) && !inPath(s, at)) continue;
      if (tok.includes('*')) {
        for (const n of globbed(tok, all, prefixes)) found.push([at, n]);
        continue;
      }
      const n = nameIn(tok, known);
      if (n) found.push([at, n]);
    }
    if (shorthand) {
      for (const m of s.matchAll(SHORTHAND)) {
        for (const p of prefixes) for (const ext of EXTS) if (known.has(`${p}${m[0]}.${ext}`)) found.push([m.index, `${p}${m[0]}.${ext}`]);
      }
    }
    found.sort((x, y) => x[0] - y[0]);
    return [...new Set(found.map(f => f[1]))];
  }

  const NOTE_MAX = 160;
  const ITEM = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+(.*)$/;

  // unwrapped is text without the parentheses around all of it, if they are.
  function unwrapped(text) {
    if (!text.startsWith('(') || !text.endsWith(')')) return text;
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
      if (depth === 0 && i < text.length - 1) return text;
    }
    return text.slice(1, -1).trim();
  }

  // noteOf is what a list item says of the one capture it names: its Markdown without the path and
  // the code span or link around it, trimmed of blanks, of a leading : or —, and of the parentheses
  // around it, NOTE_MAX characters at most.
  function noteOf(item, name) {
    const without = re => item.replace(re, m => (m.includes(name) ? '' : m));
    let text = without(/`[^`]*`/g);
    if (text === item) text = without(/\[[^\]]*\]\([^)]*\)/g);
    if (text === item) text = item.replace(new RegExp(`(?:~|/)?[^\\s\`'"()<>|]*${reEsc(name)}`), '');
    text = unwrapped(text.trim().replace(/^(?:[:—–]|-(?=\s))\s*/, '').trim());
    return text.length > NOTE_MAX ? text.slice(0, NOTE_MAX - 1).trimEnd() + '…' : text;
  }

  // notesOf reads the notes a Markdown text's lists give the captures, as a hand-off's Evidence and a
  // QA report's Artifacts list them: a list item naming exactly one capture notes it (noteOf); one
  // naming several notes none. Map name → note, the first given.
  function notesOf(markdown, names, key = '') {
    const out = new Map();
    for (const line of String(markdown || '').split('\n')) {
      const m = ITEM.exec(line);
      const refs = m ? refsIn(m[2], names, key) : [];
      if (refs.length !== 1 || out.has(refs[0])) continue;
      const note = noteOf(m[2], refs[0]);
      if (note && !/^[^:]*:\s*$/.test(note)) out.set(refs[0], note);
    }
    return out;
  }

  // ---- tables, criteria and verdicts

  const FENCE = /^ {0,3}(`{3,}|~{3,})/;
  const TABLE_DELIM = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

  // splitRow splits a table row into its cells, as markdown.js does.
  function splitRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
  }

  // tablesOf finds the tables of a Markdown text, outside its code blocks, as markdown.js reads them:
  // [{head, rows, from, to}], from and to the lines they span (0-based, inclusive).
  function tablesOf(markdown) {
    const lines = String(markdown || '').split('\n'), out = [];
    let fence = '';
    for (let i = 0; i < lines.length; i++) {
      const f = FENCE.exec(lines[i]);
      if (f && (!fence || f[1][0] === fence)) { fence = fence ? '' : f[1][0]; continue; }
      if (fence || !lines[i].includes('|') || i + 1 >= lines.length || !TABLE_DELIM.test(lines[i + 1]) || !lines[i + 1].includes('-')) continue;
      const head = splitRow(lines[i]);
      if (head.length !== splitRow(lines[i + 1]).length) continue;
      const rows = [];
      let j = i + 2;
      for (; j < lines.length && lines[j].trim() && lines[j].includes('|'); j++) rows.push(splitRow(lines[j]));
      out.push({ head, rows, from: i, to: j - 1 });
      i = j - 1;
    }
    return out;
  }

  // plainCell is a cell's text without the emphasis and code marks around it: **ID** is ID.
  const plainCell = c => String(c || '').trim().replace(/^[*_`]+|[*_`]+$/g, '').trim();

  // A criteria table's columns by the names their headers may have; id and verdict make one.
  const CRITERIA_COLUMNS = { id: ['id'], verdict: ['verdict', 'result', 'status'], criterion: ['criterion', 'requirement', 'what'],
    evidence: ['evidence', 'notes', 'proof'], artifacts: ['artifacts', 'captures'] };
  // The columns of a table of findings, which has an ID and a status too but is no criteria table: a
  // QA report's `| ID | Severity | Finding | Criterion | Status | Artifacts |`.
  const FINDING_COLUMNS_ONLY = ['severity', 'finding', 'findings'];

  // criteriaColumns is where a table's head puts each criteria column ({id, verdict, criterion,
  // evidence, artifacts}, -1 for one it lacks), null for a table that is no criteria table, a table of
  // findings among them.
  function criteriaColumns(head) {
    const h = list(head).map(c => plainCell(c).toLowerCase());
    if (h.some(x => FINDING_COLUMNS_ONLY.includes(x))) return null;
    const cols = Object.fromEntries(Object.entries(CRITERIA_COLUMNS).map(([k, names]) => [k, h.findIndex(x => names.includes(x))]));
    return cols.id >= 0 && cols.verdict >= 0 ? cols : null;
  }

  const VERDICT = /^\s*\**(PASS|FAIL|UNVERIFIED)\**\b\s*(.*)$/i;

  // verdictOf reads a verdict cell: pass, fail or unverified with the qualifier after it, unwrapped
  // from its parentheses ("PASS (live)", "PASS after the review fix"), else other, its text kept.
  // {verdict, qualifier, text}.
  function verdictOf(cell) {
    const s = String(cell || '').trim(), m = VERDICT.exec(s);
    if (!m) return { verdict: OTHER, qualifier: '', text: plainCell(s) };
    return { verdict: m[1].toLowerCase(), qualifier: unwrapped(m[2].replace(/^[*_\s]+/, '').trim()), text: m[1].toUpperCase() };
  }

  const CRITERION_ID = /^([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*(?: to [A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*)?)/;

  // criterionOf reads a row of a criteria table (cells, cols as criteriaColumns has them): its ID, the
  // title (its criterion, else what its ID cell says after the ID), its verdict, its evidence, and the
  // captures its Artifacts column names (captures) and its evidence names (cited, shorthand too).
  // null for a row without an ID.
  function criterionOf(cells, cols, names, key) {
    const cell = k => (cols[k] >= 0 ? String(cells[cols[k]] || '') : '');
    const idCell = cell('id').trim().replace(/^[*_`]+/, ''), m = CRITERION_ID.exec(idCell);
    if (!m) return null;
    const rest = idCell.slice(m[1].length).replace(/^[*_`]+/, '').trim().replace(/^[:—–]\s*/, '').trim();
    const v = verdictOf(cell('verdict')), evidence = cell('evidence').trim();
    const captures = refsIn(cell('artifacts'), names, key), cited = refsIn(evidence, names, key, { shorthand: true });
    return { id: m[1], title: cols.criterion >= 0 ? cell('criterion').trim() : rest, ...v, evidence, captures, cited, all: [...new Set([...captures, ...cited])] };
  }

  // criteriaOf reads the criteria tables of a Markdown text: a row per criterion of each (criterionOf),
  // with its table's index.
  function criteriaOf(markdown, names = [], key = '') {
    const out = [];
    tablesOf(markdown).forEach((t, table) => {
      const cols = criteriaColumns(t.head);
      if (!cols) return;
      for (const cells of t.rows) {
        const c = criterionOf(cells, cols, names, key);
        if (c) out.push({ ...c, table });
      }
    });
    return out;
  }

  // summaryOf counts the verdicts of criteria rows: {pass, fail, unverified, other, total}.
  function summaryOf(criteria) {
    const out = { pass: 0, fail: 0, unverified: 0, other: 0, total: 0 };
    for (const c of list(criteria)) { out[c.verdict in out ? c.verdict : OTHER]++; out.total++; }
    return out;
  }

  // ---- a QA report

  const QA_TITLE = /^# (\S+) QA (\d+)\s*$/;
  const QA_HEAD = /^(run|verdict|started|finished|worker):\s*(.*?)\s*$/i;
  const RUN = /^(\d+)\s*(?:\((.*)\))?/;
  const BUILD_COLUMNS = { repo: 'repo', branch: 'branch', commit: 'commit', built: 'built with', deployed: 'deployed to', at: 'at (utc)' };
  const FINDING_COLUMNS = ['id', 'severity', 'finding', 'criterion', 'status', 'artifacts'];

  // sectionsOf splits a Markdown text at its ## headings: [{title, name (lower case), lines, from}].
  function sectionsOf(markdown) {
    const out = [];
    let cur = null, fence = '';
    String(markdown || '').split('\n').forEach((line, i) => {
      const f = FENCE.exec(line);
      if (f && (!fence || f[1][0] === fence)) fence = fence ? '' : f[1][0];
      const h = !fence && /^## +(.*?)[ #]*$/.exec(line);
      if (h) { cur = { title: h[1].trim(), name: h[1].trim().toLowerCase(), lines: [], from: i }; out.push(cur); } else if (cur) cur.lines.push(line);
    });
    return out;
  }

  // rowsBy reads a table's rows as objects by the columns named in its head (columns: field → header).
  function rowsBy(table, columns) {
    const h = table.head.map(c => plainCell(c).toLowerCase());
    return table.rows.map(cells => Object.fromEntries(Object.entries(columns).map(([k, name]) => [k, h.includes(name) ? String(cells[h.indexOf(name)] || '').trim() : ''])));
  }

  // parseQAReport reads a QA report, <KEY>-qa-<N>.md as a ticket session writes it: its title, head
  // lines (Run, Verdict, Started, Finished, Worker), Build and deploy, Criteria (criteriaOf), Testing
  // notes, Findings and Artifacts (refsIn, notesOf), and the captures it names in its criteria's
  // Artifacts column or its Artifacts list (named). ok is false for one without its title or its
  // verdict, which shows as written.
  // said is what a report's first "<name>:" line says, wherever it stands and however it is marked
  // ("**Verdict:** PASS", "- Verdict: PASS", "> Verdict: **PASS**", "## Verdict: PASS"); '' for none.
  function said(lines, name) {
    const re = new RegExp(`^\\s*(?:[-*>]\\s+|#{1,6}\\s+)?[*_]{0,2}${name}[*_]{0,2}\\s*:[*_]{0,2}\\s*(.*?)\\s*$`, 'i');
    for (const l of lines) { const m = re.exec(l); if (m && m[1].replace(/[*_`]/g, '').trim()) return m[1].replace(/^[*_]+|[*_]+$/g, '').trim(); }
    return '';
  }
  function parseQAReport(markdown, names = [], key = '') {
    const md = String(markdown || ''), lines = md.split('\n');
    const titleAt = lines.findIndex(l => /^# /.test(l)), title = QA_TITLE.exec(titleAt >= 0 ? lines[titleAt].trim() : '');
    const head = {};
    for (let i = titleAt + 1; titleAt >= 0 && i < lines.length && !/^## /.test(lines[i]); i++) {
      const m = QA_HEAD.exec(lines[i].trim());
      if (m && !(m[1].toLowerCase() in head)) head[m[1].toLowerCase()] = m[2];
    }
    const sections = sectionsOf(md), text = name => { const s = sections.find(x => x.name === name); return s ? s.lines.join('\n') : null; };
    const build = text('build and deploy'), findings = text('findings'), artifacts = text('artifacts');
    const lineOf = (src, name) => { const m = new RegExp(`^${name}:\\s*(.*?)\\s*$`, 'im').exec(src || ''); return m ? m[1] : ''; };
    const buildTable = tablesOf(build || '')[0], findingTable = tablesOf(findings || '')[0];
    const criteria = criteriaOf(text('criteria') || '', names, key), listed = refsIn(artifacts || '', names, key);
    const run = RUN.exec(head.run || '');
    // a report of another shape (its title or its head not as a ticket session writes them) still
    // says how it ended: its first "Verdict:" line wherever it stands, bold or in a list (A2-36)
    const anywhere = said(lines, 'verdict'), verdict = head.verdict || anywhere;
    return {
      ok: !!title && !!head.verdict, said: !!verdict, ended: !!(head.finished || said(lines, 'finished')), key: title ? title[1] : '', n: title ? +title[2] : 0,
      run: { n: run ? +run[1] : 0, why: run && run[2] ? run[2].trim() : '' }, verdict: verdictOf(verdict || ''),
      started: head.started || '', finished: head.finished || '', worker: head.worker || '',
      build: buildTable ? rowsBy(buildTable, BUILD_COLUMNS) : [], environment: lineOf(build, 'Environment'), beforeEvidence: lineOf(build, 'Before evidence'),
      sections: sections.map(s => s.title), criteria,
      findings: findings === null ? null : { none: /^\s*None\.?\s*$/i.test(findings), rows: findingTable ? rowsBy(findingTable, Object.fromEntries(FINDING_COLUMNS.map(c => [c, c]))) : [] },
      artifacts: listed, notes: notesOf(artifacts || '', names, key), named: new Set([...criteria.flatMap(c => c.captures), ...listed]),
    };
  }

  // ---- where a report cites a capture

  const LABEL_MAX = 40; // the length of a label of the captures under it: "After", "Flyout"
  const LABEL_ITEM = new RegExp(`^\\**([^*:\`]{1,${LABEL_MAX}}?)\\**:\\s*\\**$`); // a list item that only labels those under it: "After:"

  // rowLabel is a table row's first cell when it labels the row ("Flyout"): short, without code, citing
  // no capture; a comment quoted there labels nothing.
  const rowLabel = (cell, names, key) => { const s = plainCell(cell); return s.length <= LABEL_MAX && !s.includes('`') && !refsIn(s, names, key).length ? s : ''; };

  // citesOf lists where a report or hand-off cites each capture: by the criteria table rows naming it
  // (their IDs), and by place, its ## and ### headings with the list item ("After:") or the table
  // row ("Flyout") it sits under: Map name → {criteria: [id], places: [text]}.
  function citesOf(markdown, names, key = '') {
    const out = new Map(), lines = String(markdown || '').split('\n'), tables = tablesOf(markdown);
    const cite = (name, field, what) => {
      if (!out.has(name)) out.set(name, { criteria: [], places: [] });
      const arr = out.get(name)[field];
      if (what && !arr.includes(what)) arr.push(what);
    };
    const heads = [], items = [];
    const place = extra => [...heads, ...items.map(x => x.label).filter(Boolean), ...(extra ? [extra] : [])].join(' › ');
    let fence = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i], f = FENCE.exec(line);
      if (f && (!fence || f[1][0] === fence)) { fence = fence ? '' : f[1][0]; continue; }
      if (fence) continue;
      const h = /^(#{2,3}) +(.*?)[ #]*$/.exec(line);
      if (h) { heads.length = h[1].length - 2; heads.push(h[2].trim()); items.length = 0; continue; }
      const t = tables.find(x => x.from === i);
      if (t) {
        const cols = criteriaColumns(t.head);
        for (const cells of t.rows) {
          const c = cols && criterionOf(cells, cols, names, key);
          const refs = [...new Set([...refsIn(cells.join(' | '), names, key), ...(c ? c.all : [])])];
          const label = rowLabel(cells[0], names, key);
          for (const n of refs) c ? cite(n, 'criteria', c.id) : cite(n, 'places', place(label));
        }
        i = t.to;
        continue;
      }
      const m = ITEM.exec(line);
      if (m) {
        const depth = m[1].replace(/\t/g, '    ').length;
        while (items.length && items[items.length - 1].depth >= depth) items.pop();
        const lab = LABEL_ITEM.exec(m[2].trim());
        for (const n of refsIn(m[2], names, key)) cite(n, 'places', place());
        items.push({ depth, label: lab ? lab[1].trim() : '' });
        continue;
      }
      if (line.trim() && !/^\s/.test(line)) items.length = 0;
      for (const n of refsIn(line, names, key)) cite(n, 'places', place());
    }
    for (const n of names || []) if (out.has(n)) { const c = out.get(n); c.places = c.places.filter(p => p); }
    return out;
  }

  // The sections of a hand-off the Report puts first, in this order: the QA's own.
  const QA_SECTIONS = [/acceptance criteria|^qa\b/i, /\bevidence\b/i, /how to see|\bsteps\b/i, /^tests?\b/i, /code review/i, /review round \d+/i];

  // sectionOrder is the order the Report shows a hand-off's ## sections in, by index: the QA sections
  // first (QA_SECTIONS' order), then the others, each as the document has them.
  function sectionOrder(titles) {
    const rank = t => { const i = QA_SECTIONS.findIndex(re => re.test(String(t || '').trim())); return i < 0 ? QA_SECTIONS.length : i; };
    return list(titles).map((t, i) => [rank(t), i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[1]);
  }

  // ---- rounds

  const SINCE = 'since';
  const INITIAL = 'r0';

  // roundsOf places a listing's captures in QA rounds, newest first: {rounds: [{id, n, label, sub, at,
  // source}], of: Map name → id}. With QA reports, a round per report, a capture in the newest that
  // names it, else the oldest saved at or after it, else in a round since the newest report; without
  // them, the review rounds of the feedback files, a capture in the last whose feedback was written
  // before it (or with it), else Initial QA. Rounds without captures are left out.
  function roundsOf(listing) {
    const l = listing || {}, arts = list(l.artifacts), names = arts.map(a => a.name), of = new Map();
    const reports = list(l.reports).filter(r => r && +r.round > 0).sort((a, b) => b.round - a.round);
    let all, parsed = [];
    if (reports.length) {
      parsed = reports.map(r => ({ r, q: parseQAReport(r.markdown, names, l.key), at: stamp(r.modified) }));
      for (const a of arts) {
        const t = stamp(a.modified), named = parsed.find(p => p.q.named.has(a.name)), after = [...parsed].reverse().find(p => p.at >= t);
        of.set(a.name, named ? `qa-${named.r.round}` : after ? `qa-${after.r.round}` : SINCE);
      }
      all = [{ id: SINCE, n: Infinity, label: `Since QA ${reports[0].round}`, sub: 'not in a QA report yet', at: '', source: '' },
        ...parsed.map(p => ({ id: `qa-${p.r.round}`, n: +p.r.round, label: `QA ${p.r.round}`, sub: p.q.run.why, at: p.r.modified, source: p.r.name }))];
    } else {
      const fb = list(l.feedback).filter(f => f && +f.round > 0).sort((a, b) => b.round - a.round).map(f => ({ f, at: stamp(f.modified) }));
      for (const a of arts) {
        const t = stamp(a.modified), last = fb.find(x => x.at && x.at <= t);
        of.set(a.name, last ? `r${last.f.round}` : INITIAL);
      }
      all = [...fb.map(x => ({ id: `r${x.f.round}`, n: +x.f.round, label: `Review round ${x.f.round}`, sub: `captured after round ${x.f.round}'s feedback`, at: x.f.modified, source: x.f.name })),
        { id: INITIAL, n: 0, label: 'Initial QA', sub: 'before the first review round', at: '', source: '' }];
    }
    // cited: what each run shows, the captures placed in it and, for a QA run, every one its report
    // names: a capture two reports name is in both runs (runCounts), under the newer in Every run
    const cited = new Map();
    const put = (id, name) => { if (!cited.has(id)) cited.set(id, new Set()); cited.get(id).add(name); };
    for (const [name, id] of of) put(id, name);
    for (const p of parsed) for (const a of arts) if (p.q.named.has(a.name)) put(`qa-${p.r.round}`, a.name);
    return { rounds: all.filter(r => cited.has(r.id)), of, cited };
  }
  // runCounts is the run picker's numbers: {total, runs: Map id → n}: a run's count is the captures
  // it shows (a capture two runs cite counts in both), total the distinct captures of every run.
  function runCounts(rounds) {
    const c = (rounds && rounds.cited) || new Map(), all = new Set();
    for (const names of c.values()) for (const n of names) all.add(n);
    return { total: all.size, runs: new Map([...c].map(([id, names]) => [id, names.size])) };
  }

  // ---- the gallery

  const PAIRS = 'pairs';
  const PHASE_FILTERS = ['all', 'before', 'after', OTHER, PAIRS];
  const DEFAULT_FILTERS = { round: '', phase: 'all', comments: false, text: '' };

  // cleanFilters is the gallery's filters as kept for a ticket, those it cannot have back to their
  // defaults; with rounds, the ids of the rounds there are now, a round no longer there too (the first
  // QA report renumbers them, the next takes Since QA N's captures).
  function cleanFilters(f, rounds = null) {
    const v = f && typeof f === 'object' ? f : {};
    const round = typeof v.round === 'string' && (!rounds || list(rounds).includes(v.round)) ? v.round : '';
    return { round, phase: PHASE_FILTERS.includes(v.phase) ? v.phase : 'all', comments: v.comments === true, text: typeof v.text === 'string' ? v.text : '' };
  }

  const filtered = f => !!(f.round || f.phase !== 'all' || f.comments || f.text.trim());

  // GONE is the gallery's last section: the captures the review's comments are on that the folders no
  // longer hold (deleted or renamed), whose comments only it reaches, as they go with every round,
  // outdated, until resolved.
  const GONE = 'gone';
  const GONE_ROUND = { id: GONE, n: -1, label: 'No longer listed', sub: 'captures with comments, gone from the folders since', at: '', source: '' };

  // galleryOf lays out a listing's captures as the gallery shows them, filtered: a section per round,
  // newest first, each with its own captures' count and its groups, those of the phase filtered, or
  // with all of them: before and after (pairs: a row per after whose state has a before, the newest
  // of any round beside it), after only, before only (no after in any round) and the other captures,
  // a group per lead word two of them share; inside a round, in the order they were captured. rounds
  // is roundsOf's, counts a capture's open comments (Map name → {open, drafts}), cites the newest QA
  // report's criteria naming a capture (Map name → [{id, verdict}]), gone the captures commented on
  // that the listing no longer has, as artifacts.js makes them of their comments (a.gone), shown in a
  // section of their own, GONE, with all rounds. It answers {sections, order (the names in the order
  // the tiles show), shown, phases (each phase's count), commented, rounds (each round's own
  // captures), pairs (the afters shown beside a before), why (nothing matches)}. The phase PAIRS
  // shows only those pairs, before beside after.
  function galleryOf(listing, { rounds = roundsOf(listing), filters = DEFAULT_FILTERS, counts = new Map(), cites = new Map(), gone = [] } = {}) {
    const l = listing || {}, f = cleanFilters(filters), q = f.text.trim().toLowerCase();
    const items = list(l.artifacts).map(a => ({ a, name: a.name, p: parseName(a.name, l.key), round: rounds.of.get(a.name) || '', t: stamp(a.modified) }));
    const roundOf = new Map(rounds.rounds.map(r => [r.id, r]));
    const open = it => ((counts.get(it.name) || {}).open || 0) > 0;
    const shows = (id, it) => it.round === id || (f.round === id && !!rounds.cited && !!rounds.cited.get(id) && rounds.cited.get(id).has(it.name));
    const inRound = it => !f.round || shows(f.round, it);
    const named = it => !q || it.p.label.toLowerCase().includes(q) || it.name.toLowerCase().includes(q);
    const matches = it => named(it) && (!f.comments || open(it));
    // a capture gone has comments, whichever their state: it shows with all rounds, its name matching
    const lost = f.round ? [] : list(gone).map(a => ({ a, name: a.name, p: parseName(a.name, l.key), round: GONE, t: stamp(a.modified) })).filter(named)
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    const kept = [...items.filter(it => inRound(it) && matches(it)), ...lost];
    const phases = { all: kept.length, before: 0, after: 0, other: 0 };
    for (const it of kept) phases[it.p.phase]++;
    const byTime = (a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.name < b.name ? -1 : 1);
    const befores = new Map(), hasAfter = new Set();
    for (const it of items) {
      if (it.p.phase === 'before' && (!befores.has(it.p.pair) || byTime(it, befores.get(it.p.pair)) > 0)) befores.set(it.p.pair, it);
      if (it.p.phase === 'after') hasAfter.add(it.p.pair);
    }
    const paired = it => it.p.phase === 'after' && befores.has(it.p.pair) && (matches(it) || matches(befores.get(it.p.pair)));
    const pairs = items.filter(it => inRound(it) && paired(it)).length;
    const counted = new Map();
    for (const it of items) counted.set(it.round, (counted.get(it.round) || 0) + 1);
    const tile = (it, section) => ({ ...it, other: it.round !== section, roundLabel: (roundOf.get(it.round) || {}).label || '' });
    const sections = [], order = [];
    const seen = name => { if (!order.includes(name)) order.push(name); };
    for (const r of rounds.rounds) {
      if (f.round && r.id !== f.round) continue;
      const mine = items.filter(it => shows(r.id, it)).sort(byTime), groups = [];
      const grid = (kind, label, its, note = '') => { if (its.length) groups.push({ kind, label, note, items: its.map(it => tile(it, r.id)) }); };
      const pairRows = () => mine.filter(paired)
        .map(it => { const b = befores.get(it.p.pair); return { state: it.p.label, variant: it.p.variant, after: tile(it, r.id), before: tile(b, r.id), cites: citesFor(cites, [it.name, b.name]) }; });
      if (f.phase === PAIRS) {
        const rows = pairRows();
        if (rows.length) groups.push({ kind: 'pairs', label: 'Before and after', note: '', rows });
      } else if (f.phase === 'all') {
        const rows = pairRows();
        if (rows.length) groups.push({ kind: 'pairs', label: 'Before and after', note: '', rows });
        grid('after', 'After only', mine.filter(it => it.p.phase === 'after' && !befores.has(it.p.pair) && matches(it)));
        grid('before', 'Before only', mine.filter(it => it.p.phase === 'before' && !hasAfter.has(it.p.pair) && matches(it)), 'No after captured');
        otherGroups(mine.filter(it => it.p.phase === OTHER && matches(it)), grid);
      } else if (f.phase === OTHER) otherGroups(mine.filter(it => it.p.phase === OTHER && matches(it)), grid);
      else grid(f.phase, f.phase === 'before' ? 'Before' : 'After', mine.filter(it => it.p.phase === f.phase && matches(it)));
      if (!groups.length) continue;
      for (const g of groups) for (const x of g.rows || g.items) { if (g.rows) { seen(x.before.name); seen(x.after.name); } else seen(x.name); }
      sections.push({ round: r, n: counted.get(r.id) || 0, groups });
    }
    const lostShown = f.phase === PAIRS ? [] : lost.filter(it => f.phase === 'all' || it.p.phase === f.phase);
    if (lostShown.length) {
      sections.push({ round: GONE_ROUND, n: lostShown.length, groups: [{ kind: GONE, label: 'Gone from the folders', note: 'Their comments go with every round, outdated, until resolved',
        items: lostShown.map(it => ({ ...it, other: false, roundLabel: GONE_ROUND.label })) }] });
      for (const it of lostShown) seen(it.name);
    }
    const commented = items.filter(it => inRound(it) && named(it) && open(it)).length + lost.length;
    return { sections, order, shown: order.length, phases, pairs, commented, rounds: counted, why: order.length || !items.length ? '' : whyNone(f, roundOf.get(f.round), items) };
  }

  // otherGroups groups the captures of no phase by their lead word, a group per word two of them share
  // and one, Other, for the rest; a group's labels leave its word out.
  function otherGroups(its, grid) {
    const by = new Map();
    for (const it of its) by.set(it.p.lead, [...(by.get(it.p.lead) || []), it]);
    const rest = [];
    for (const [lead, group] of by) {
      if (lead && group.length > 1) grid(OTHER, lead, group.map(it => ({ ...it, p: { ...it.p, label: it.p.label.slice(lead.length).trim() || it.p.label } })));
      else rest.push(...group);
    }
    grid(OTHER, 'Other', rest);
  }

  // citesFor is the criteria naming any of names, once each, in the order cites has them.
  function citesFor(cites, names) {
    const out = [];
    for (const n of names) for (const c of cites.get(n) || []) if (!out.some(x => x.id === c.id)) out.push(c);
    return out;
  }

  // whyNone says why the filters leave no capture, when it can tell.
  function whyNone(f, round, items) {
    if (f.phase === PAIRS && !f.text.trim() && !f.comments) return `no state has both a before and an after${round ? ` in ${round.label}` : ''}`;
    const phase = { before: 'before', after: 'after', other: 'other' }[f.phase];
    if (round && phase && !f.text.trim() && !f.comments && !items.some(it => it.round === round.id && it.p.phase === f.phase)) return `${round.label} took no ${phase} captures`;
    if (f.comments && !f.text.trim()) return 'no capture has open comments';
    if (f.text.trim()) return `no capture's state or name holds "${f.text.trim()}"`;
    return '';
  }

  // ---- the spot of a comment

  const POINT_DRAG = 6; // px on screen a drag must cover to draw a box rather than drop a point
  const SHARE_DIGITS = 5;
  const roundShare = v => Math.round(v * 10 ** SHARE_DIGITS) / 10 ** SHARE_DIGITS;

  // regionOf is the spot a drag on a capture marks: from and to where it went on screen, view where
  // the image's top left lies there and its scale (screen px per image px), size the image's pixels.
  // The point tool, or a drag under POINT_DRAG px, drops a point where it started; else a box, kept to
  // the image. Shares of the width and height from the top left, rounded to 5 decimals, as the server
  // keeps them: {shape, x, y, w, h}; null for a box off the image, or a point pressed beside it.
  function regionOf({ from, to, view, size, tool = 'box' }) {
    const share = (p, k) => (k === 'x' ? (p.x - view.x) / view.scale / size.w : (p.y - view.y) / view.scale / size.h);
    const sx = p => clamp(share(p, 'x'), 0, 1), sy = p => clamp(share(p, 'y'), 0, 1);
    const onImage = p => [share(p, 'x'), share(p, 'y')].every(v => v >= 0 && v <= 1);
    if (tool === 'point' || Math.hypot(to.x - from.x, to.y - from.y) < POINT_DRAG) return onImage(from) ? { shape: 'point', x: roundShare(sx(from)), y: roundShare(sy(from)), w: 0, h: 0 } : null;
    const x = roundShare(Math.min(sx(from), sx(to))), y = roundShare(Math.min(sy(from), sy(to)));
    const w = roundShare(Math.max(sx(from), sx(to)) - x), h = roundShare(Math.max(sy(from), sy(to)) - y);
    return x < 1 && y < 1 && w > 0 && h > 0 ? { shape: 'box', x, y, w, h } : null;
  }

  // movedRegion is a box moved by dx, dy shares, or one of its corners (corner: nw, ne, sw or se)
  // dragged by them, kept to the image and rounded as regionOf rounds.
  function movedRegion(m, dx, dy, corner = '') {
    let x0 = m.x, y0 = m.y, x1 = m.x + m.w, y1 = m.y + m.h;
    if (!corner) {
      const mx = clamp(dx, -x0, 1 - x1), my = clamp(dy, -y0, 1 - y1);
      x0 += mx; x1 += mx; y0 += my; y1 += my;
    } else {
      if (corner.includes('w')) x0 = clamp(x0 + dx, 0, 1); else x1 = clamp(x1 + dx, 0, 1);
      if (corner.includes('n')) y0 = clamp(y0 + dy, 0, 1); else y1 = clamp(y1 + dy, 0, 1);
    }
    const x = roundShare(Math.min(x0, x1)), y = roundShare(Math.min(y0, y1));
    return { shape: 'box', x, y, w: roundShare(Math.max(x0, x1) - x), h: roundShare(Math.max(y0, y1) - y) };
  }

  // pinsOf numbers the comments on a capture (name) in the order they were made: those open, drafts
  // and outdated ones, and with resolved the resolved ones too. [{n, c, st}], st the pin's look: draft,
  // open, outdated or resolved.
  function pinsOf(comments, name, { resolved = false } = {}) {
    const mine = list(comments).filter(c => c && c.kind === 'media' && c.media && c.media.name === name && (resolved || c.status !== 'resolved'));
    mine.sort((a, b) => (String(a.created || '') < String(b.created || '') ? -1 : String(a.created || '') > String(b.created || '') ? 1 : String(a.id) < String(b.id) ? -1 : 1));
    return mine.map((c, i) => ({ n: i + 1, c, st: c.status === 'submitted' ? 'open' : c.status }));
  }

  // ---- the Report's diagrams

  // What may make a Mermaid diagram load something, which the Report never does: a tag, or an entity of
  // its <, in HTML's or Mermaid's form; an escape; an @ (an image shape, a font, an import); a web
  // address; or CSS's and Markdown's ways to an image.
  const UNPLAIN_DIAGRAM = /<[A-Za-z!/?]|&(?:lt|#)|#(?:lt|0*60);|[\\@]|\/\/|url\s*\(|image-set|!\[/i;

  // plainDiagram reports whether the Report draws a Mermaid diagram of this source, holding nothing
  // that could load anything; it shows any other as its source.
  const plainDiagram = src => !UNPLAIN_DIAGRAM.test(String(src || ''));

  // ---- a video

  // videoLength is how long a video lasts, in s, 0 while that is not known: its duration, else the end
  // of the range it seeks in, as a recording MediaRecorder made says its duration is Infinity until it
  // played through. v is a <video>, or what it has of {duration, seekable}.
  function videoLength(v) {
    if (Number.isFinite(v.duration) && v.duration > 0) return v.duration;
    const s = v.seekable, end = s && s.length ? s.end(s.length - 1) : 0;
    return Number.isFinite(end) && end > 0 ? end : 0;
  }

  // ---- the strip's button

  // toolOf says whether the strip offers the tool for a ticket's last listing (on: it has a capture, a
  // QA report or a hand-off) and titles its button: "QA (Alt+4)" over "9 captures, QA 2", with the
  // open comments on its captures, QA reports and hand-off (comments): "… QA 2 · 3 comments".
  // unreadTitle is the strip button's title while a ticket's captures are not listed yet: their first
  // read on its way, or failed. Not "no captures": the tab is offered then and says which (w129c2).
  const unreadTitle = failed => `QA: ${failed ? 'not listed' : 'reading…'} (${SHORTCUT})`;
  function toolOf(listing, comments = 0) {
    if (!listing) return { on: false, n: 0, title: `QA (${SHORTCUT})` };
    const n = list(listing.artifacts).length, reports = list(listing.reports).map(r => +r.round || 0);
    const on = n > 0 || reports.length > 0 || !!listing.handoff;
    const from = reports.length ? `QA ${Math.max(...reports)}` : listing.handoff ? 'from the hand-off' : '';
    const what = [plural(n, 'capture') + (listing.more ? '+' : ''), from].filter(Boolean).join(', ') + (comments > 0 ? ` · ${plural(comments, 'comment')}` : '');
    return { on, n, title: on ? `QA (${SHORTCUT})\n${what}` : `QA (${SHORTCUT})` };
  }

  // ---- the folders

  // savedIn is where a listing says the ticket session saves its captures: its space's docs folder's
  // qa (spaceFolder) for a ticket with a space, else the first of the folders read, artifact_dirs';
  // /tmp, their default, without either.
  function savedIn(listing) {
    const l = listing || {};
    return String(l.spaceFolder || list(l.folders)[0] || '/tmp');
  }

  // sharedFolders are the folders a listing read but its space's: artifact_dirs, which every ticket's
  // listing reads.
  function sharedFolders(listing) {
    const l = listing || {};
    return list(l.folders).filter(f => f && f !== l.spaceFolder);
  }

  // shortPath names a path as the tab shows it: in the home folder from ~, and in macOS's /private/tmp,
  // the folder /tmp resolves to, from /tmp.
  function shortPath(path) {
    return String(path || '').replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, '~').replace(/^\/private\/tmp(?=\/|$)/, '/tmp');
  }

  // goneFrom says where a capture gone from the folders was: "Gone from /tmp".
  const goneFrom = path => `Gone from ${path ? shortPath(path.slice(0, path.lastIndexOf('/'))) : 'its folder'}`;

  // SKIPPED_WHY words why a listing leaves out a name of the key's, by its skipped's why.
  const SKIPPED_WHY = { type: 'a type Workbench does not show', content: 'its bytes are not of its type', link: 'a symbolic link', 'not-file': 'not a file',
    large: 'larger than Workbench shows', name: 'characters no capture\'s name has', shadowed: 'an earlier folder has a capture of that name',
    owner: 'another user\'s file' };

  // skippedTip lists the names of the key's a listing leaves out, a line each, with why and, when it
  // read more than one folder, where: "proj-123_after_x.png (another user's file, in /tmp)".
  function skippedTip(listing) {
    const l = listing || {}, where = list(l.folders).length > 1;
    return list(l.skipped).map(s => `${s.name} (${SKIPPED_WHY[s.why] || s.why}${where ? `, in ${shortPath(s.folder)}` : ''})`).join('\n');
  }

  // ---- a GIF's frames

  const GIF_SHORTEST = 10;  // ms: a frame shown this briefly or less shows for GIF_DEFAULT, as browsers have it
  const GIF_DEFAULT = 100;

  // gifDelays reads how long each frame of a GIF shows, in ms, from its bytes (the delays of its
  // graphic control extensions), as browsers play it; [] for bytes that are no GIF.
  function gifDelays(b) {
    const bytes = b || [], out = [];
    if (bytes.length < 13 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) return out;
    const table = packed => (packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0);
    let i = 13 + table(bytes[10]), delay = 0;
    const skipBlocks = () => { while (i < bytes.length && bytes[i] !== 0) i += bytes[i] + 1; i++; };
    while (i < bytes.length) {
      const block = bytes[i++];
      if (block === 0x21) {
        if (bytes[i] === 0xF9 && bytes[i + 1] >= 4) delay = (bytes[i + 3] | (bytes[i + 4] << 8)) * 10;
        i++;
        skipBlocks();
      } else if (block === 0x2C) {
        i += 9 + table(bytes[i + 8]) + 1;
        skipBlocks();
        out.push(delay <= GIF_SHORTEST ? GIF_DEFAULT : delay);
        delay = 0;
      } else break;
    }
    return out;
  }

  // frameAt is the frame of a GIF showing ms into it, given its frames' delays, round from its end.
  function frameAt(delays, ms) {
    const total = list(delays).reduce((s, d) => s + d, 0);
    if (!total) return 0;
    let t = ((ms % total) + total) % total;
    for (let i = 0; i < delays.length; i++) { if (t < delays[i]) return i; t -= delays[i]; }
    return delays.length - 1;
  }

  // frameStart is when a GIF's frame starts showing, in ms, given its frames' delays.
  const frameStart = (delays, frame) => list(delays).slice(0, Math.max(0, frame)).reduce((s, d) => s + d, 0);

  // The thumbnails the server makes, by their longest edge.
  const THUMB_EDGES = [240, 480, 960];

  // thumbEdge is the smallest thumbnail covering px device pixels, the largest past them all.
  const thumbEdge = px => THUMB_EDGES.find(e => e >= px) || THUMB_EDGES[THUMB_EDGES.length - 1];

  // ---- keys

  // paneKey is the tab's action for a keydown outside its fields (field: the focus types), '' for a
  // key it leaves alone: G and R the views; Enter and Space open the lightbox; in the gallery the
  // arrows, Home, End, Page Up and Page Down move the selection, [ and ] go by round, C compares and /
  // filters, Esc clears the filters; in the Report C comments (on a figure focused, it compares).
  function paneKey(e, { view = 'gallery', field = false } = {}) {
    if (e.ctrlKey || e.metaKey || e.altKey) return '';
    if (e.key === 'Escape') return view === 'gallery' ? 'clear' : '';
    if (field) return '';
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'g' || k === 'r') return k === 'g' ? 'gallery' : 'report';
    if (k === 'Enter' || k === ' ') return 'open';
    if (view !== 'gallery') return k === 'c' ? 'comment' : '';
    return { ArrowLeft: 'prev', ArrowRight: 'next', ArrowUp: 'up', ArrowDown: 'down', Home: 'first', End: 'last', PageUp: 'pageUp', PageDown: 'pageDown',
      '[': 'prevRound', ']': 'nextRound', c: 'compare', '/': 'filter' }[k] || '';
  }

  // lbKey is the lightbox's action for a keydown, '' for a key it leaves alone. mode: compare and swipe
  // (the compare view and its swipe), drawing (a drag on the capture going on: a box drawn, a draft
  // moved, a pan), composer (the focus in a comment's box, where only Esc is the lightbox's), button (the
  // focus on a button, which Space and Enter press), motion and paused (a GIF or a video shows, paused),
  // pin (a draft's pin is picked). Esc cancels the drag, else closes the comment's box, else leaves
  // compare, else closes. Space is 'space': held it pans, released without a drag it plays.
  function lbKey(e, m = {}) {
    if (e.key === 'Escape') return m.drawing ? 'cancelDraw' : m.composer ? 'closeComposer' : m.compare ? 'leaveCompare' : 'close';
    if (m.composer || e.ctrlKey || e.metaKey || e.altKey) return '';
    if (m.button && (e.key === ' ' || e.key === 'Enter')) return '';
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const keys = {
      ArrowLeft: 'prev', ArrowRight: 'next', Home: 'first', End: 'last', '+': 'zoomIn', '=': 'zoomIn', '-': 'zoomOut', '−': 'zoomOut', 0: 'fit', 1: 'actual',
      v: 'pan', b: 'box', p: 'point', c: 'compare', n: e.shiftKey ? 'prevComment' : 'nextComment', ' ': 'space',
    };
    if (keys[k]) return keys[k];
    if (m.compare && (k === 's' || k === 'l')) return k === 's' ? 'swipe' : 'lock';
    if (m.swipe && (k === '[' || k === ']')) return k === '[' ? 'dividerLeft' : 'dividerRight';
    if (m.pin && k === 'Enter') return 'editComment';
    if (m.pin && (k === 'Delete' || k === 'Backspace')) return 'deleteComment';
    if (m.motion && m.paused && (k === ',' || k === '.')) return k === ',' ? 'stepBack' : 'stepForward';
    return '';
  }

  // ---- the QA stage (FB05 live, FB06 evidence)

  // acceptanceStateOf reads a criteria row's verdict cell as the stage shows it: pass, partial, fail,
  // unverified, running (being checked), waits (for an env or a sign-in), open (no verdict yet) or
  // other: a verdict in a word of the report's own (BLOCKED, SKIPPED), which shows as itself (word)
  // and is a verdict given, not one awaited.
  function acceptanceStateOf(cell) {
    const s = plainCell(cell), l = s.toLowerCase();
    if (!s) return { state: 'open', text: 'not yet' };
    for (const v of ['pass', 'partial', 'fail', 'unverified']) if (l.startsWith(v)) return { state: v, text: s.replace(/\*\*/g, '') };
    if (/\bwait/.test(l)) return { state: 'waits', text: s };
    if (/running|checking|in progress|testing/.test(l)) return { state: 'running', text: s };
    if (/^(tbd|todo|pending|not yet|n\/a|-+|—|\?)(\s|$)/.test(l)) return { state: 'open', text: s };
    return { state: 'other', text: s, word: (/^[a-z][a-z-]*(?: [a-z-]+)?/.exec(l.replace(/\*/g, '')) || [l])[0].slice(0, 16) };
  }

  // runStateOf is a QA run's state for the pane's head (A2-36): the report's own Verdict line decides
  // once it gives one, wherever the report says it (a report with a verdict is finished, whatever
  // words its rows use and whatever its shape; "running" is not one), else a report that says when
  // it finished is finished, else the run is live while the listing says so, else its rows decide,
  // and a report with neither rows nor a verdict is "Finished". {live, status, tone, tally}: tally
  // is the line beside the bar, "11 of 12 pass · 1 blocked", naming only what is not a pass.
  // A dropped row (a verdict of the report's own words that the Ticket's rule reads as dropped:
  // ticketpaneutil.DROPPED, the same rule) is out of the total. With split (ticketpaneutil.runSplit,
  // known) the tally counts the Ticket's criteria and names the rest: "12 of 12 pass · 1 dropped ·
  // 3 not in this run · 6 of 6 checks pass" (tallyTip the ids not in the run); the status still reads
  // every row, so a failing check fails the run.
  const WAITING = { running: 'checking', waits: 'waits for env', open: 'not yet', unverified: 'unverified', partial: 'partial', fail: 'fail' };
  const DROPPED = /^\s*(?:dropped|descoped|de-scoped|out of scope|removed|n\/a)\b/i;
  const dropped = r => !!r && r.state === 'other' && DROPPED.test(str(r.text));
  const UNFINISHED = /^\s*$|running|in progress|checking|testing|pending|\bwait|tbd|not yet/i; // a Verdict line that is not one yet
  function tallyOf(rows) {
    const rs = list(rows).filter(r => !dropped(r)), pass = rs.filter(r => r.state === 'pass').length, rest = new Map();
    for (const r of rs) if (r.state !== 'pass') { const w = r.state === 'other' ? r.word || 'other' : WAITING[r.state] || r.state; rest.set(w, (rest.get(w) || 0) + 1); }
    return { n: rs.length, pass, dropped: list(rows).length - rs.length, rest: [...rest].map(([w, k]) => `${k} ${w}`) };
  }
  function runStateOf({ rows = [], live = null, q = null, split = null } = {}) {
    const all = list(rows), rs = all.filter(r => !dropped(r)), n = rs.length, count = st => rs.filter(r => r.state === st).length, pass = count('pass'), fails = count('fail') + count('partial');
    // a report whose every row has a verdict Workbench knows is written: the head, the bar and the tally then read
    // the report's rows, and a live counter left from before it ("20 of 21" over 31 rows) is dropped
    const settled = n > 0 && rs.every(r => ['pass', 'partial', 'fail', 'unverified'].includes(r.state));
    const told = !!q && (q.said !== undefined ? q.said : q.ok) && !(q.verdict && q.verdict.verdict === OTHER && UNFINISHED.test(q.verdict.text || ''));
    const done = settled || told || !!(q && q.ended), on = !done && live ? live : null;
    let tally = '', tallyTip = '';
    if (split && split.known) {
      const c = tallyOf(split.criteria), k = tallyOf(split.checks), m = list(split.missing);
      tally = [c.n ? `${c.pass} of ${c.n} pass` : '', ...c.rest, c.dropped ? `${c.dropped} dropped` : '', m.length ? `${m.length} not in this run` : '', k.n ? `${k.pass} of ${k.n} checks pass` : ''].filter(Boolean).join(' · ');
      tallyTip = m.length ? `Not in this run: ${m.join(', ')}` : '';
    } else {
      const t = tallyOf(all);
      tally = t.n || t.dropped ? [`${t.pass} of ${t.n} pass`, ...t.rest, t.dropped ? `${t.dropped} dropped` : ''].filter(Boolean).join(' · ') : '';
    }
    const tip = tallyTip ? { tallyTip } : {};
    if (on) return { live: on, status: `Running · ${on.checked} of ${on.total}`, tone: 'prog', tally, ...tip };
    const v = told ? q.verdict : null, word = v ? (v.verdict === 'other' ? v.text : v.verdict) : q && (q.ended || !n) ? 'finished' : !n ? '' : fails ? 'fail' : pass === n ? 'pass' : 'unverified';
    return { live: null, status: word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : '', tone: /^fail/i.test(word) ? 'fail' : /^pass/i.test(word) ? 'done' : '', tally, ...tip };
  }

  // cropSource is what a comment's crop in the rail shows: a still capture as it was commented on,
  // plain (its spot marked by the pane's own pin: the annotated copy's ring is for the agent, Z6-25),
  // else the annotated copy, the one thing left of what it was left on. {url, plain}; url '' for none.
  function cropSource(media, capture, status) {
    const plain = !!capture && !capture.gone && capture.kind === 'image' && status !== 'outdated' && !!capture.url;
    return { url: plain ? capture.url : String((media && media.annotatedUrl) || ''), plain };
  }

  // critTitle is the words a criterion's row shows: the first of candidates that says something (the
  // report's own words, the ticket's words for it, its QA note), a note cut to its first sentence;
  // '' when none does, for the row to say so rather than stand blank (Z6-04).
  function critTitle(candidates) {
    for (const c of list(candidates)) {
      const t = str(c).replace(/\s+/g, ' ').trim();
      if (t) return (/^(.+?[.!?])(?:\s|$)/.exec(t) || [t, t])[1];
    }
    return '';
  }

  // inlineCode is a line of a report with its `code` spans as <code>, the rest escaped by esc.
  const inlineCode = (text, esc) => str(text).split(/(`[^`\n]+`)/).map(p => (/^`[^`]+`$/.test(p) ? `<code>${esc(p.slice(1, -1))}</code>` : esc(p))).join('');
  // uncitedOf are the captures of the run shown that no criterion cites, in the list's order: a
  // capture of an older run is that run's (the run picker lists it), not something this run left out.
  // of is roundsOf's capture → run id; run is the run shown ('' while there is no report: every
  // capture then is the hand-off's).
  // idWidth is the criteria list's id column in characters: its longest id ("R-01", or a word such
  // as "Keep-green"), no less than ID_MIN and no more than ID_MAX, past which an id is cut.
  const ID_MIN = 4, ID_MAX = 16;
  const idWidth = ids => Math.min(ID_MAX, Math.max(ID_MIN, ...list(ids).map(id => String(id == null ? '' : id).length)));
  const uncitedOf = (order, cited, of, run) => list(order).filter(n => !cited.has(n) && (!run || !of || !of.has(n) || of.get(n) === run || of.get(n) === SINCE));

  // acceptanceOf is the rows of a report's criteria tables as the stage's acceptance table shows them:
  // [{id, title, state, text, evidence}].
  function acceptanceOf(markdown, names = [], key = '') {
    const out = [];
    for (const t of tablesOf(markdown)) {
      const cols = criteriaColumns(t.head);
      if (!cols) continue;
      for (const cells of t.rows) {
        const c = criterionOf(cells, cols, names, key);
        if (c) out.push({ id: c.id, title: c.title, ...acceptanceStateOf(cells[cols.verdict]), evidence: c.evidence, captures: list(c.captures) });
      }
    }
    return out;
  }

  // runOf is what the listing says of QA run n beyond its report: {run, env, live: {checked, total}|null}.
  function runOf(listing, n) {
    const r = list(listing && listing.runs).find(x => x && +x.run === +n);
    return { run: +n, env: r ? str(r.env) : '', live: r && r.live ? { checked: +r.live.checked || 0, total: +r.live.total || 0 } : null };
  }

  const str = v => (v == null ? '' : String(v));

  // staleOf says a QA run is older than the code (a3-31): a round asking for changes reached the
  // agent, or was answered by it, after the run's report was written (modified). It answers the
  // newest such round, {round, at}, or null while the run is as new as the code Workbench knows of.
  function staleOf(modified, rounds) {
    const ran = Date.parse(str(modified)) || 0;
    if (!ran) return null;
    const when = r => Math.max(Date.parse(str(r.outcome && r.outcome.at)) || 0, Date.parse(str(r.deliveredAt)) || 0);
    const later = list(rounds).filter(r => r && r.verdict !== 'approved' && when(r) > ran);
    return later.length ? { round: later[later.length - 1].n, at: when(later[later.length - 1]) } : null;
  }
  // RERUN_QA is what Run QA again puts in the message box for the user to send.
  const rerunText = key => `Run QA again on the current code of ${key}: the last run is older than the changes since.`;

  // qaStageOf is the head of the QA stage: the newest run, its env and whether it is live, the title
  // and the line beside it, and the chips that filter the gallery by run.
  function qaStageOf(listing) {
    const l = listing || {}, arts = list(l.artifacts), reports = list(l.reports).filter(r => r && +r.round > 0).sort((a, b) => b.round - a.round);
    const videos = arts.filter(a => a.kind === 'video').length;
    if (!reports.length) return { run: 0, env: '', live: null, title: 'QA evidence', sub: `${plural(arts.length, 'capture')} · no QA report yet`, chips: [] };
    const n = +reports[0].round, run = runOf(l, n), prev = reports[1] ? runOf(l, reports[1].round) : null;
    const on = run.env ? ` · on ${run.env}` : '';
    const chips = [{ round: `qa-${n}`, label: `QA run ${n}` }];
    if (prev) chips.push({ round: `qa-${prev.run}`, label: `QA run ${prev.run}${prev.env && prev.env !== run.env ? ` · ${prev.env}` : ''}` });
    chips.push({ round: '', label: 'All' });
    if (run.live) {
      return { run: n, env: run.env, live: run.live, title: `QA run ${n}${on}`, chips,
        sub: `QA agent running · ${run.live.checked} of ${run.live.total} criteria checked` };
    }
    const lo = +reports[reports.length - 1].round;
    const parts = [`QA run${lo === n ? '' : 's'} ${lo === n ? n : `${lo}–${n}`}`, plural(arts.length, 'capture')];
    if (videos) parts.push(plural(videos, 'video'));
    parts.push(plural(reports.length, 'report'));
    return { run: n, env: run.env, live: null, title: 'QA evidence', sub: parts.join(' · '), chips };
  }

  // ---- the evidence side of the maximized QA pane (FB06): the capture picked and the newest report

  // clock is a time in a video as the pins show it: "0:42", "1:02:05".
  function clock(s) {
    const t = Math.max(0, Math.floor(+s || 0)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }

  // evidencePick is the capture the evidence side shows: the one selected while the gallery shows it,
  // else the first video it shows, else its first capture; '' for none. kinds maps a name to its kind.
  function evidencePick(order, sel, kinds) {
    const names = list(order);
    if (sel && names.includes(sel)) return sel;
    return names.find(n => kinds.get(n) === 'video') || names[0] || '';
  }

  // videoMarks places the pins of a video's comments on its timeline: [{n, st, time, at (0..1, null
  // while the length is not known), clock, text}], in time order; a comment with no time is at 0.
  function videoMarks(pins, length = 0) {
    return list(pins).map(p => {
      const time = Math.max(0, +(p.c && p.c.media && p.c.media.time) || 0);
      return { n: p.n, st: p.st, time, at: length > 0 ? Math.min(1, time / length) : null, clock: clock(time), text: str(p.c && p.c.body).trim() };
    }).sort((a, b) => a.time - b.time || a.n - b.n);
  }

  // reportTitle names the report beside the evidence: "Report · QA run 10", or "Report · hand-off".
  const reportTitle = run => (+run > 0 ? `Report · QA run ${+run}` : 'Report · hand-off');

  // signInRows are the criteria of a live run that wait for a real sign-in or an env.
  const signInRows = rows => list(rows).filter(r => r.state === 'waits');

  // ---- the QA pane's Report as fold lines, its head chip and the viewer's tool row (D39)

  // independentOf says whether a QA report was written by a worker that wrote none of the code: one
  // with a Worker line, unless that line names the builder; a live run's report not yet written is
  // the QA worker's too (live). A hand-off never is.
  const BUILDER = /\b(builder|implementer|implementor|author of the (?:code|change)|same (?:session|agent|worker))\b/i;
  const independentOf = (q, { live = false } = {}) => (q && q.ok !== false && str(q.worker).trim() ? !BUILDER.test(q.worker) : !!live);

  // tookMs is the time between two of a report's stamps ("2026-10-20 22:05 UTC") in milliseconds,
  // which the pane words as every pane does (paneutil.took: "took 29m"); -1 when either does not
  // read or they run backwards.
  function tookMs(started, finished) {
    const at = s => Date.parse(str(s).trim().replace(/\s*UTC$/i, 'Z').replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T'));
    const ms = at(finished) - at(started);
    return Number.isFinite(ms) && ms >= 0 ? ms : -1;
  }

  // foldKey is a report section's key, by which its fold is found and remembered: its title in
  // lower case, anything but letters and digits a dash.
  const foldKey = title => str(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';

  // foldMeta is the dim line of a report section's fold: its criteria by verdict ("4 · all pass",
  // "4 · 1 fail"), else the count of its rows or items, else its first words; a section saying None
  // counts 0, one that is only captures counts them. f: {criteria: [state…], rows, items, captures, text}.
  const FOLD_WORDS = 64;
  function foldMeta(f = {}) {
    const crit = list(f.criteria);
    if (crit.length) {
      const fails = crit.filter(s => s === 'fail' || s === 'partial').length, pass = crit.filter(s => s === 'pass').length;
      return `${crit.length} · ${fails ? `${fails} fail` : pass === crit.length ? 'all pass' : `${pass} pass`}`;
    }
    const text = str(f.text).replace(/\s+/g, ' ').trim();
    if (/^none\.?$/i.test(text)) return '0';
    if (+f.rows > 0) return String(+f.rows);
    if (!text && +f.captures > 0) return String(+f.captures);
    if (+f.items > 0 && !(+f.items === 1 && text.length <= FOLD_WORDS)) return String(+f.items);
    return text.length > FOLD_WORDS ? text.slice(0, FOLD_WORDS).replace(/\s+\S*$/, '') + '…' : text;
  }

  // foldsOpen are the sections of a report open as it first shows: the first that says something,
  // and every one with a failed criterion or a finding. sections: [{key, empty, fails, findings}].
  function foldsOpen(sections) {
    const all = list(sections), first = all.find(s => !s.empty);
    return all.filter(s => s === first || +s.fails > 0 || +s.findings > 0).map(s => s.key);
  }

  // toolSplit says which tools of a row leave it for its ⋯ when the row is room px wide: none while
  // they all fit; else the last of order go first (order: ids from the first to give way to the
  // last), until the rest fit beside the ⋯ (always there). items: [{id, w}], gap between them.
  function toolSplit(items, room, { gap = 0, order = [] } = {}) {
    const all = list(items), total = xs => xs.reduce((s, x) => s + (+x.w || 0), 0) + Math.max(0, xs.length - 1) * gap;
    const out = [];
    let kept = all.slice();
    for (const id of order) {
      if (total(kept) <= room + 0.5) break;
      if (!kept.some(x => x.id === id)) continue;
      kept = kept.filter(x => x.id !== id);
      out.push(id);
    }
    return out;
  }


  // summaryLine is the pane's collapsed line (pa-scale, D43): the run, how many of its criteria pass
  // and the verdict word, "QA 2 · 4/4 pass" (running while live, the report's own verdict once it
  // has one, else fail with a failure, else open); the
  // run alone without criteria, '' without a run. At most 24 chars.
  function summaryLine({ run = '', pass = 0, fail = 0, total = 0, live = false, verdict = '' } = {}) {
    if (!run) return '';
    if (!total) return String(run).slice(0, 24);
    const word = live ? 'running' : verdict ? String(verdict).toLowerCase() : fail ? 'fail' : pass === total ? 'pass' : 'open';
    const line = `${run} · ${pass}/${total} ${word}`;
    return line.length > 24 ? line.slice(0, 23) + '…' : line;
  }

  return {
    critTitle, cropSource, independentOf, tookMs, foldKey, foldMeta, foldsOpen, toolSplit,
    acceptanceStateOf, acceptanceOf, runOf, qaStageOf, staleOf, rerunText, signInRows, PAIRS, clock, evidencePick, videoMarks, reportTitle,
    SHORTCUT, KINDS, OTHER, SINCE, INITIAL, GONE, POINT_DRAG, THUMB_EDGES, DEFAULT_FILTERS, prefixesOf, parseName, typeLabel, stamp, refsIn, notesOf, tablesOf,
    criteriaColumns, verdictOf, criterionOf, criteriaOf, summaryOf, parseQAReport, sectionsOf, citesOf, sectionOrder, roundsOf, runCounts, cleanFilters, filtered,
    galleryOf, regionOf, movedRegion, pinsOf, plainDiagram, videoLength, toolOf, unreadTitle, savedIn, sharedFolders, shortPath, goneFrom, SKIPPED_WHY, skippedTip,
    gifDelays, frameAt, frameStart, thumbEdge, paneKey, lbKey, summaryLine, runStateOf, DROPPED, uncitedOf, idWidth, inlineCode };
})();

if (typeof module !== 'undefined') module.exports = artifactsutil;
