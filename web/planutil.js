'use strict';
// planutil.js: pure helpers of the Plan tab (plan.js), the plan of a workspace's ticket in the right
// panel: the plans GET /api/tickets/plans lists, in the picker's order, the one to show and whether
// it changed on disk since it was read, whether the tab is offered and its strip button's title, the
// outline of a plan's headings, the entry a heading is under and the one a scroll position or a jump
// marks, the counterpart of a control once the plan is drawn again, where a link or an image of a
// plan leads, and a size in words. No DOM or plan.js state, so the node tests load it; the browser
// sees it as the global planutil.

const planutil = (() => {
  const SHORTCUT = 'Alt+3';  // shows and hides the Plan tab (plan.js's chord)
  const READ_MAX = 2 << 20;  // bytes of a plan the tab reads whole, as jira.go's maxPlanDoc
  const OUTLINE_LEVELS = 3;  // the deepest level of heading the outline lists
  const HEADING_SLACK = 12;  // px under a pane's top a heading counts as reached, as a jump leaves it there
  const JUMP_SLACK = 1;      // px a pane or a heading may move and still be where a jump left it
  const KB = 1024, MB = 1024 * 1024;

  const str = v => (v == null ? '' : String(v));
  const list = v => (Array.isArray(v) ? v : []);
  const time = p => Date.parse(p.modified) || 0;
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

  // plansOf is the plans of GET /api/tickets/plans' answer as the picker lists them, newest first,
  // then by name: [{name, path, modified, size, brief}], brief for a no-ticket item's brief; [] for
  // an answer without them.
  function plansOf(answer) {
    return list(answer && answer.plans).filter(p => p && typeof p.name === 'string' && p.name)
      .map(p => ({ name: p.name, path: str(p.path), modified: str(p.modified), size: Math.max(0, +p.size || 0), brief: !!p.brief, ...(p.research ? { research: true } : {}) }))
      .sort((a, b) => time(b) - time(a) || byName(a, b));
  }

  // pick is the plan of plans to show: the one picked (by name) while it is there, else the newest;
  // null for none.
  const pick = (plans, name = '') => list(plans).find(p => p.name === name) || list(plans)[0] || null;

  // sig is what a plan's version on disk is known by, its time and size, as the listing gives them
  // and as its read answered them; '' for none.
  const sig = p => (p ? `${str(p.modified)}|${+p.size || 0}` : '');

  // stale reports whether the pane must read a plan (p, of the listing) again: it shows another
  // (shown: {name, sig} of what it shows, null for nothing), or that one changed on disk since.
  const stale = (shown, p) => !!p && (!shown || shown.name !== p.name || shown.sig !== sig(p));

  // offered reports whether the right strip offers the Plan tab beside a workspace: while its ticket
  // has a plan or a brief (plans, null before they were listed), and while the tab shows (open), so
  // that one whose plans went keeps its button.
  const offered = (plans, open = false) => open || list(plans).length > 0;
  // unreadTitle is the strip button's title while a ticket's plans are not listed yet: their first read
  // on its way, or failed. Not "no plan": the tab is offered then and says which (w129c2).
  const unreadTitle = failed => `Plan: ${failed ? 'not listed' : 'reading…'} (${SHORTCUT})`;

  // title is the strip button's: "Plan: <file name> (Alt+3)", the plan shown or else the newest, with
  // the open comments on the ticket's plans and brief (n): "Plan: <file name> · 2 comments (Alt+3)".
  function title(plans, name = '', n = 0) {
    const p = pick(plans, name), count = n > 0 ? ` · ${n.toLocaleString()} comment${n === 1 ? '' : 's'}` : '';
    return p ? `Plan: ${p.name}${count} (${SHORTCUT})` : `Plan (${SHORTCUT})`;
  }

  // outlineOf is the outline of a plan's headings ([{level, text}], in the document's order): those
  // of OUTLINE_LEVELS and above, but for a first heading that is the only one of level 1, the
  // plan's title, which its top shows. Each is {i (its index among headings), depth (0 for the
  // shallowest listed), text}.
  function outlineOf(headings, levels = OUTLINE_LEVELS) {
    const hs = list(headings).map((h, i) => ({ i, level: +(h && h.level) || 1, text: str(h && h.text).replace(/\s+/g, ' ').trim() }));
    const titled = hs.length > 1 && hs[0].level === 1 && !hs.slice(1).some(h => h.level === 1);
    const listed = hs.filter((h, k) => h.text && h.level <= levels && !(titled && k === 0));
    const top = Math.min(...listed.map(h => h.level));
    return listed.map(h => ({ i: h.i, depth: h.level - top, text: h.text }));
  }

  // entryOf is the entry of an outline that heading i (its index among headings) is under: its own,
  // or for one the outline leaves out, the entry of the section it is in; -1 above the first listed.
  function entryOf(outline, i) {
    let at = -1;
    list(outline).forEach((e, k) => { if (e.i <= i) at = k; });
    return at;
  }

  // currentOf is the entry of an outline a pane scrolled to y shows: the one jumped to while the pane
  // and its heading stay where the jump left them (jumped: {k, text, y, top}, the entry and its text,
  // the pane's scroll position and the heading's top then), as a heading near the end cannot reach
  // the pane's top; else the last whose heading's top (tops, by heading index, px from the document's
  // top; Infinity for one folded away) it has reached; -1 above the first.
  function currentOf(outline, tops, y, jumped = null) {
    const o = list(outline), t = list(tops), j = jumped && o[jumped.k];
    if (j && j.text === jumped.text && Math.abs(y - jumped.y) <= JUMP_SLACK && Math.abs(t[j.i] - jumped.top) <= JUMP_SLACK) return jumped.k;
    let at = -1;
    o.forEach((e, k) => { if (t[e.i] <= y + HEADING_SLACK) at = k; });
    return at;
  }

  // counterpart is the index, among texts (those of a plan's links, folds or outline entries drawn
  // again), of the one standing for the one at index at whose text was text before: the one there
  // while it has that text, else the first with it; -1 for none.
  function counterpart(texts, at, text) {
    const t = list(texts);
    return t[at] === text ? at : t.indexOf(text);
  }

  const decode = s => { try { return decodeURIComponent(s); } catch { return s; } };
  const dirOf = path => path.slice(0, path.lastIndexOf('/')) || '/';

  // resolve is where a relative link of a file in folder dir goes, '..' and '.' taken out; one that
  // starts with "/" is absolute.
  function resolve(dir, rel) {
    const out = [];
    for (const seg of (rel.startsWith('/') ? rel : `${dir}/${rel}`).split('/')) {
      if (seg === '..') out.pop();
      else if (seg && seg !== '.') out.push(seg);
    }
    return '/' + out.join('/');
  }

  // linkOf is where a link of a plan in folder dir leads, by its href: {kind, to}, kind 'anchor' a
  // heading of the plan (to: its anchor), 'web' a page or a mail (http, https, mailto: a new tab),
  // 'doc' a Markdown file right in dir, another plan or the hand-off, which opens in the editor as
  // the plan does (to: its path); else 'none', which shows as text (to: where it points, if
  // anywhere): another scheme, or a relative link elsewhere, which nothing serves.
  function linkOf(href, dir) {
    const h = str(href).trim();
    if (h.startsWith('#')) return { kind: 'anchor', to: decode(h.slice(1)) };
    if (/^(https?:|mailto:)/i.test(h)) return { kind: 'web', to: h };
    if (!h || /^([a-z][\w+.-]*:|\/\/)/i.test(h) || !dir) return { kind: 'none', to: '' };
    const path = resolve(dir, decode(h.split(/[?#]/)[0]));
    return { kind: dirOf(path) === dir && /\.md$/i.test(path) ? 'doc' : 'none', to: path };
  }

  // imageOf is where an image of a plan in folder dir loads from, by its src: {kind, to}, 'web' an
  // address on the web, which loads as the drawer's do, else 'file' a file it names (to: its path),
  // which shows only from the attachments folder of pasted images; 'none' for another scheme.
  function imageOf(src, dir) {
    const s = str(src).trim();
    if (/^https?:/i.test(s)) return { kind: 'web', to: s };
    if (!s || /^([a-z][\w+.-]*:|\/\/)/i.test(s) || (!dir && !s.startsWith('/'))) return { kind: 'none', to: '' };
    return { kind: 'file', to: resolve(dir || '/', decode(s.split(/[?#]/)[0])) };
  }

  // sizeText words a size in bytes: "812 B", "61 KB", "3.4 MB".
  function sizeText(n) {
    const b = Math.max(0, +n || 0);
    if (b < KB) return `${b} B`;
    if (b < MB) return `${Math.round(b / KB)} KB`;
    return `${(b / MB).toFixed(1).replace(/\.0$/, '')} MB`;
  }

  // ---- the plan as a stage page: its decisions, its meta line, a research doc

  const DECISION_HEAD = /^###\s+D(\d+)\b[\s.:·—-]*(.*)$/;
  const OPTION = /^\s*[-*+]\s+(?:\[([ xX])\]\s*)?((?:\((?:recommended|chosen|your pick|picked)\)\s*)*)(.*)$/i;
  const ANSWER = /^\s*(?:\*\*)?(?:answer|answered|decided|chosen)(?:\s*\([^)\n]*\))?(?:\*\*)?\s*:(?:\*\*)?\s*(.+)$/i; // "Answer (the owner, in their words): …" and "**Answer:** …" too

  // decisionsOf reads a plan's `## Decisions` block: `### D1 <question>`, each option a list item
  // `- (recommended) <label> — <detail>`, an option marked (chosen) or [x], or an `Answer:` line,
  // answering it. [{n, id: 'D1', text, options: [{label, detail, recommended, chosen}], answer, line}].
  function decisionsOf(markdown) {
    const lines = str(markdown).split('\n'), out = [];
    let inBlock = false, cur = null, fence = '';
    lines.forEach((line, i) => {
      const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (f && (!fence || f[1][0] === fence)) { fence = fence ? '' : f[1][0]; return; }
      if (fence) return;
      if (/^##\s/.test(line)) { inBlock = /^##\s+decisions\b/i.test(line); cur = null; return; }
      if (!inBlock) return;
      const h = DECISION_HEAD.exec(line);
      if (h) { cur = { n: +h[1], id: `D${+h[1]}`, text: h[2].trim(), options: [], answer: '', line: i + 1 }; out.push(cur); return; }
      if (!cur) return;
      const a = ANSWER.exec(line);
      if (a) { cur.answer = a[1].trim(); return; }
      const o = OPTION.exec(line);
      if (!o || !o[3].trim()) return;
      const tags = o[2].toLowerCase(), body = o[3].trim(), cut = /\s+[—–]\s+|\s+-\s+|:\s+/.exec(body);
      const opt = { label: (cut ? body.slice(0, cut.index) : body).replace(/\*\*/g, '').trim(), detail: cut ? body.slice(cut.index + cut[0].length).trim() : '',
        recommended: tags.includes('recommended'), chosen: /chosen|your pick|picked/.test(tags) || /x/i.test(o[1] || '') };
      cur.options.push(opt);
      if (opt.chosen && !cur.answer) cur.answer = opt.label;
    });
    return out;
  }

  // askId is the id of decision n of key's plan, as GET /api/asks names it (plandecisions.go).
  const askId = (key, n) => `plan:${key}:D${n}`;

  // pickOf is what is picked for decision d: the user's pick (picks: id → {option, text}) else the
  // plan's answer; null for none. {option (index or -1), text, mine}.
  function pickOf(d, picks = {}) {
    const p = picks && picks[d.id];
    if (p && (p.text || p.option >= 0)) return { option: p.option >= 0 ? p.option : -1, text: p.text || (d.options[p.option] || {}).label || '', mine: true };
    if (d.answer) return { option: d.options.findIndex(o => o.label === d.answer), text: d.answer, mine: false };
    return null;
  }

  // answeredOf counts the decisions answered, by the plan or picked: {answered, total, open: [ids], mine: [ids]}.
  function answeredOf(decisions, picks = {}) {
    const ds = list(decisions), open = [], mine = [];
    for (const d of ds) {
      const p = pickOf(d, picks);
      if (!p) open.push(d.id);
      else if (p.mine) mine.push(d.id);
    }
    return { answered: ds.length - open.length, total: ds.length, open, mine };
  }

  // titleOf is a doc's title, its first # heading; lede the paragraph under it.
  function titleOf(markdown) {
    const lines = str(markdown).split('\n'), at = lines.findIndex(l => /^#\s+\S/.test(l));
    if (at < 0) return { title: '', lede: '' };
    const para = [];
    for (let i = at + 1; i < lines.length; i++) {
      const l = lines[i].trim();
      if (!l && para.length) break;
      if (!l) continue;
      if (/^(#|```|~~~)/.test(l)) break;
      if (/^([-*+]\s|\||>|\d+[.)]\s)/.test(l) || /^[A-Z][\w-]{0,20}:\s/.test(l)) { if (para.length) break; continue; }
      para.push(l);
    }
    return { title: lines[at].replace(/^#\s+/, '').trim(), lede: para.join(' ') };
  }

  const lineOf = (markdown, name) => { const m = new RegExp(`^\\s*(?:[-*]\\s*)?\\**${name}\\**\\s*:\\s*(.+?)\\s*$`, 'im').exec(str(markdown)); return m ? m[1].replace(/\*\*/g, '') : ''; };

  // isResearch reports whether a doc of a ticket is its research (<KEY>-research*.md).
  const isResearch = (name, key = '') => (key ? str(name).startsWith(`${key}-research`) : /-research[^/]*\.md$/i.test(str(name))) && /\.md$/i.test(str(name));

  const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

  // metaOf is the stage page's meta line, "Plan v1 · Approach A · 4 decisions for you · asked Dec 10 ·
  // 3 of 4 answered · decision 2 open"; a research doc's "Research · being written live" (live while
  // it changed in the last LIVE_MS and the agent works), with its `Agents: 3 of 4 done` line.
  const LIVE_MS = 5 * 60 * 1000;
  function metaOf(doc, markdown, { picks = {}, now = Date.now(), key = '', working = true } = {}) {
    const md = str(markdown), parts = [];
    if (isResearch(doc && doc.name, key)) {
      const agents = lineOf(md, 'Agents'), live = working && now - (Date.parse(doc && doc.modified) || 0) < LIVE_MS;
      parts.push('Research', live ? 'being written live' : `written ${DAY.format(new Date(Date.parse(doc && doc.modified) || now))}`);
      if (agents) parts.push(/agent/i.test(agents) ? agents : agents.replace(/^(\d+\s+of\s+\d+)(?:\s+done)?$/i, '$1 agents done'));
      return parts.join(' · ');
    }
    const ds = decisionsOf(md), a = answeredOf(ds, picks);
    parts.push(`Plan ${versionOf(md)}`);
    const approach = lineOf(md, 'Approach');
    if (approach) parts.push(`Approach ${approach.split(/[\s:—–-]/)[0]}`);
    if (ds.length) {
      parts.push(`${ds.length} decision${ds.length === 1 ? '' : 's'} for you`);
      const t = Date.parse(doc && doc.modified);
      if (t) parts.push(`asked ${DAY.format(new Date(t))}`);
      parts.push(`${a.answered} of ${a.total} answered`);
      if (a.open.length) parts.push(`decision ${a.open.map(id => id.slice(1)).join(', ')} open`);
    }
    return parts.join(' · ');
  }

  // versionOf is a plan's version: its `Version:` line, else v1 plus one per item of its Revisions.
  function versionOf(markdown) {
    const md = str(markdown), revs = (/^##\s+revisions\b[\s\S]*?(?=^##\s|(?![\s\S]))/im.exec(md) || [''])[0];
    const version = lineOf(md, 'Version') || `v${1 + (revs.match(/^\s*[-*]\s+/gm) || []).length}`;
    return /^v/i.test(version) ? version : 'v' + version;
  }

  // ---- the pane on the shared anatomy (D39): its head, its tabs, the outline's rows and the rows of
  // the plan's own comments

  const TABS = ['document', 'outline', 'comments'];
  const tabOf = v => (TABS.includes(v) ? v : 'document');

  // headOf is the pane head of a plan: its file name and one grey chip, "brief" or "research" for
  // those, else the plan's Status line, else its version.
  function headOf(p, markdown = '') {
    if (!p) return { name: '', chip: '' };
    const status = lineOf(markdown, 'Status').toLowerCase();
    return { name: str(p.name), chip: p.brief ? 'brief' : p.research ? 'research' : status || (markdown ? versionOf(markdown) : '') };
  }

  // threadRow is the shared comment row of a comment on the plan: its glyph, its one line and tag
  // (paneutil.leadLine, as every pane's comment rows) and, at its right, only what the glyph does not
  // say: the round it went with ("R4"), or "outdated" for one whose passage went. A draft and a
  // resolved one are their glyphs.
  const lead = body => (typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js')).leadLine(body);
  function threadRow(c) {
    const x = c || {}, round = +x.round || 0, { text, tag } = lead(x.body), r = round ? `R${round}` : '';
    if (x.status === 'resolved') return { st: 'ok', word: r, text, tag };
    if (x.status === 'outdated') return { st: 'old', word: 'outdated', text, tag };
    if (x.status === 'draft' && !round) return { st: 'draft', word: '', text, tag };
    return { st: 'open', word: r || 'sent', text, tag };
  }
  const THREAD_ORDER = { draft: 0, open: 1, old: 2, ok: 3 };
  // threadsOf are a plan's own comments as rows, in the order the pane lists them: drafts, those
  // sent, the outdated, then the resolved (left out unless resolved), each kind by its lines.
  function threadsOf(comments, key, name, { resolved = true } = {}) {
    return list(comments).filter(c => c && c.doc && c.doc.key === key && c.doc.name === name && (resolved || c.status !== 'resolved'))
      .map(c => ({ id: str(c.id), c, ...threadRow(c) }))
      .sort((a, b) => THREAD_ORDER[a.st] - THREAD_ORDER[b.st] || (+a.c.start || 0) - (+b.c.start || 0) || str(a.c.created).localeCompare(str(b.c.created)));
  }
  const openThreads = rows => list(rows).filter(r => r.st !== 'ok').length;
  // threadCounts splits a plan's comments: open (the outdated among them), outdated, resolved;
  // threadsTip says it on the Comments tab: "5 comments on this plan · 2 of them outdated" (Z6-30: the
  // outdated are among the five, never more).
  const threadCounts = rows => ({ open: openThreads(rows), outdated: list(rows).filter(r => r.st === 'old').length, resolved: list(rows).filter(r => r.st === 'ok').length });
  function threadsTip(rows) {
    const n = threadCounts(rows);
    if (!n.open) return 'No open comments on this plan';
    return `${n.open} comment${n.open === 1 ? '' : 's'} on this plan${n.outdated ? ` · ${n.outdated} of them outdated` : ''}`;
  }
  // threadSplit is the one count of a plan's comments with its split: those still open (drafts, sent,
  // outdated) and the resolved, which the pane folds away under their own line.
  const threadSplit = rows => { const open = list(rows).filter(r => r.st !== 'ok'), resolved = list(rows).filter(r => r.st === 'ok'); return { open, resolved }; };
  // colsOf is how many columns the pane lays out at a tier and width: 1 (narrow, medium: the tab's
  // one), 2 (docked bottom under 1100: outline or comments | document) or 3 (maximized, or docked
  // bottom from 1100: outline | document | comments).
  const colsOf = (tier, width, ctx = 1100) => (tier !== 'short' && tier !== 'wide' ? 1 : tier === 'short' && !(+width >= ctx) ? 2 : 3);
  // shortName is a plan's file name inside its own ticket's pane: without the ticket's key, which the
  // workspace already names, and without its extension ("PROJ-12-export-plan.md" → "export-plan").
  const shortName = (name, key) => { const n = str(name).replace(/\.md$/i, ''), k = str(key); return k && n.toLowerCase().startsWith(k.toLowerCase() + '-') && n.length > k.length + 1 ? n.slice(k.length + 1) : n; };
  // summaryLine is the pane's collapsed line (pa-scale, D43): "Plan · 4 comments", the questions that
  // wait on you first ("Plan · 1 question"), "Plan · no comments" with none; '' with no plan.
  function summaryLine({ plan = false, comments = 0, questions = 0 } = {}) {
    if (!plan) return '';
    const q = +questions || 0, n = +comments || 0;
    return `Plan · ${q ? `${q} question${q === 1 ? '' : 's'}` : n ? `${n} comment${n === 1 ? '' : 's'}` : 'no comments'}`;
  }

  // outlineRows are the outline's rows: each entry with the open comments of its section (counts:
  // [{open, drafts}] by entry) and, on the entry of the decisions (ask: its index, questions: how
  // many wait on you), the question glyph and "n questions".
  function outlineRows(outline, counts = [], { ask = -1, questions = 0 } = {}) {
    return list(outline).map((o, k) => {
      const n = (counts[k] && +counts[k].open) || 0, q = k === ask && questions > 0 ? questions : 0;
      return { k, text: o.text, depth: o.depth, comments: n, questions: q, st: q ? 'you' : 'none', word: q ? `${q} question${q === 1 ? '' : 's'}` : '' };
    });
  }
  // outlineGroups folds a run of headings that start alike into one line: three or more in a row, at
  // one depth, sharing a start of at least GROUP_MIN characters ("Code review decisions (2026-12-03,
  // pass 12)" thirty times over) become {group: 'Code review decisions', n, rows}, each row with the
  // tail that tells it apart (tail: "2026-12-03, pass 12"). The other rows pass through as {row}.
  const GROUP_MIN = 10, GROUP_RUN = 3;
  const lcp = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return a.slice(0, i); };
  const wordStart = p => { const m = /^(.*[\s(\[:·,-])[^\s(\[:·,-]*$/.exec(p); return m ? m[1] : p; };
  function outlineGroups(rows) {
    const rs = list(rows), out = [];
    for (let i = 0; i < rs.length;) {
      let j = i + 1, pre = str(rs[i].text);
      while (j < rs.length && rs[j].depth === rs[i].depth) {
        const t = str(rs[j].text), c = lcp(pre, t), next = c.length === pre.length && c.length === t.length ? c : wordStart(c);
        if (next.replace(/[\s(\[:·,-]+$/, '').length < GROUP_MIN) break;
        pre = next;
        j++;
      }
      if (j - i < GROUP_RUN) { out.push({ row: rs[i] }); i++; continue; }
      const cut = Math.max(pre.lastIndexOf('('), pre.lastIndexOf('['));
      if (cut >= GROUP_MIN && !/[)\]]/.test(pre.slice(cut))) pre = pre.slice(0, cut + 1); // a start that ends inside a bracket ends at it
      const label = pre.replace(/[\s(\[:·,-]+$/, '');
      out.push({ group: label, k: rs[i].k, depth: rs[i].depth, n: j - i, comments: rs.slice(i, j).reduce((n, r) => n + (+r.comments || 0), 0),
        rows: rs.slice(i, j).map((r, at) => ({ ...r, tail: str(r.text).slice(pre.length).replace(/^[\s(\[:·,-]+|[\s)\]]+$/g, '') || `${at + 1}` })) });
      i = j;
    }
    return out;
  }
  // answeredLine is the decisions' block folded to one line: "30 of 30 answered".
  const answeredLine = (answered, total) => `${+answered || 0} of ${+total || 0} answered`;
  // askEntry is the outline's entry of the plan's decisions: the first heading that starts with
  // "Decisions"; -1 for none.
  const askEntry = outline => list(outline).findIndex(o => /^decisions\b/i.test(str(o.text)));
  // sectionOf is the entry of the outline a line (1-based) is under (lines: each entry's 0-based
  // line); -1 above the first.
  function sectionOf(lines, line) {
    let at = -1;
    list(lines).forEach((l, k) => { if (l <= line - 1) at = k; });
    return at;
  }
  // otherRows are the ticket's other plans as rows: the name and a word, brief, research or parked.
  const otherRows = (plans, name) => list(plans).filter(p => p.name !== name).map(p => ({ name: p.name, word: p.brief ? 'brief' : p.research ? 'research' : 'parked', path: str(p.path), modified: str(p.modified), size: +p.size || 0 }));

  return { TABS, tabOf, headOf, threadRow, threadsOf, openThreads, threadCounts, threadsTip, threadSplit, colsOf, shortName, summaryLine, outlineRows, outlineGroups, answeredLine, askEntry, sectionOf, otherRows, SHORTCUT, unreadTitle, versionOf, decisionsOf, askId, pickOf, answeredOf, titleOf, isResearch, metaOf, READ_MAX, OUTLINE_LEVELS, plansOf, pick, sig, stale, offered, title, outlineOf, entryOf, currentOf, counterpart, resolve, linkOf, imageOf, sizeText };
})();

if (typeof module !== 'undefined') module.exports = planutil;
