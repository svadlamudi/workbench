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
      if (note) out.set(refs[0], note);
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
    return {
      ok: !!title && !!head.verdict, key: title ? title[1] : '', n: title ? +title[2] : 0,
      run: { n: run ? +run[1] : 0, why: run && run[2] ? run[2].trim() : '' }, verdict: verdictOf(head.verdict || ''),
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
    let all;
    if (reports.length) {
      const parsed = reports.map(r => ({ r, q: parseQAReport(r.markdown, names, l.key), at: stamp(r.modified) }));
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
    const used = new Set(of.values());
    return { rounds: all.filter(r => used.has(r.id)), of };
  }

  // ---- the gallery

  const PHASE_FILTERS = ['all', 'before', 'after', OTHER];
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
  // captures), why (nothing matches)}.
  function galleryOf(listing, { rounds = roundsOf(listing), filters = DEFAULT_FILTERS, counts = new Map(), cites = new Map(), gone = [] } = {}) {
    const l = listing || {}, f = cleanFilters(filters), q = f.text.trim().toLowerCase();
    const items = list(l.artifacts).map(a => ({ a, name: a.name, p: parseName(a.name, l.key), round: rounds.of.get(a.name) || '', t: stamp(a.modified) }));
    const roundOf = new Map(rounds.rounds.map(r => [r.id, r]));
    const open = it => ((counts.get(it.name) || {}).open || 0) > 0;
    const inRound = it => !f.round || it.round === f.round;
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
    const counted = new Map();
    for (const it of items) counted.set(it.round, (counted.get(it.round) || 0) + 1);
    const tile = (it, section) => ({ ...it, other: it.round !== section, roundLabel: (roundOf.get(it.round) || {}).label || '' });
    const sections = [], order = [];
    const seen = name => { if (!order.includes(name)) order.push(name); };
    for (const r of rounds.rounds) {
      if (f.round && r.id !== f.round) continue;
      const mine = items.filter(it => it.round === r.id).sort(byTime), groups = [];
      const grid = (kind, label, its, note = '') => { if (its.length) groups.push({ kind, label, note, items: its.map(it => tile(it, r.id)) }); };
      if (f.phase === 'all') {
        const rows = mine.filter(it => it.p.phase === 'after' && befores.has(it.p.pair) && (matches(it) || matches(befores.get(it.p.pair))))
          .map(it => { const b = befores.get(it.p.pair); return { state: it.p.label, variant: it.p.variant, after: tile(it, r.id), before: tile(b, r.id), cites: citesFor(cites, [it.name, b.name]) }; });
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
    const lostShown = lost.filter(it => f.phase === 'all' || it.p.phase === f.phase);
    if (lostShown.length) {
      sections.push({ round: GONE_ROUND, n: lostShown.length, groups: [{ kind: GONE, label: 'Gone from the folders', note: 'Their comments go with every round, outdated, until resolved',
        items: lostShown.map(it => ({ ...it, other: false, roundLabel: GONE_ROUND.label })) }] });
      for (const it of lostShown) seen(it.name);
    }
    const commented = items.filter(it => inRound(it) && named(it) && open(it)).length + lost.length;
    return { sections, order, shown: order.length, phases, commented, rounds: counted, why: order.length || !items.length ? '' : whyNone(f, roundOf.get(f.round), items) };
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
  // QA report or a hand-off) and titles its button: "Artifacts: 9 captures, QA 2 (Alt+4)", with the
  // open comments on its captures, QA reports and hand-off (comments): "… QA 2 · 3 comments (Alt+4)".
  function toolOf(listing, comments = 0) {
    if (!listing) return { on: false, n: 0, title: `Artifacts (${SHORTCUT})` };
    const n = list(listing.artifacts).length, reports = list(listing.reports).map(r => +r.round || 0);
    const on = n > 0 || reports.length > 0 || !!listing.handoff;
    const from = reports.length ? `QA ${Math.max(...reports)}` : listing.handoff ? 'from the hand-off' : '';
    const what = [plural(n, 'capture') + (listing.more ? '+' : ''), from].filter(Boolean).join(', ') + (comments > 0 ? ` · ${plural(comments, 'comment')}` : '');
    return { on, n, title: on ? `Artifacts: ${what} (${SHORTCUT})` : `Artifacts (${SHORTCUT})` };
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

  return {
    SHORTCUT, KINDS, OTHER, SINCE, INITIAL, GONE, POINT_DRAG, THUMB_EDGES, DEFAULT_FILTERS, prefixesOf, parseName, typeLabel, stamp, refsIn, notesOf, tablesOf,
    criteriaColumns, verdictOf, criterionOf, criteriaOf, summaryOf, parseQAReport, sectionsOf, citesOf, sectionOrder, roundsOf, cleanFilters, filtered,
    galleryOf, regionOf, movedRegion, pinsOf, plainDiagram, videoLength, toolOf, savedIn, sharedFolders, shortPath, goneFrom, SKIPPED_WHY, skippedTip,
    gifDelays, frameAt, frameStart, thumbEdge, paneKey, lbKey,
  };
})();

if (typeof module !== 'undefined') module.exports = artifactsutil;
