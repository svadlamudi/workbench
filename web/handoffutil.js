'use strict';
// handoffutil.js: pure helpers of the hand-off page (handoff.js): a hand-off file, <KEY>-review.md, read
// into what the page shows: what ships, the changes per repo in merge order, the acceptance table, the
// passes and what came of them as chips, and the questions left for the user, the first of which the
// page asks first. Parsing goes through artifactsutil (sectionsOf, tablesOf, acceptanceOf). No DOM, so
// node tests load it; the browser sees the global handoffutil.

const handoffutil = (() => {
  const A = typeof artifactsutil !== 'undefined' ? artifactsutil : require('./artifactsutil.js');
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const plain = s => str(s).replace(/\*\*|__/g, '').replace(/^[*_`\s]+|[*_`\s]+$/g, '').trim();
  const ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;
  const CRITERION = /\b([A-Z][A-Z0-9]*-\d{1,3})\b/;

  const sectionLike = (sections, re) => list(sections).find(s => re.test(s.name)) || null;
  const itemsOf = s => (s ? s.lines.map(l => ITEM.exec(l)).filter(Boolean).map(m => m[1].trim()) : []);
  const textOf = s => (s ? s.lines.join('\n').trim() : '');

  function firstParagraph(text) {
    const out = [];
    for (const l of str(text).split('\n')) {
      const t = l.trim();
      if (!t) { if (out.length) break; continue; }
      if (/^(#|\||```|~~~)/.test(t)) { if (out.length) break; continue; }
      out.push(t.replace(ITEM, '$1'));
    }
    return out.join(' ');
  }

  // itemTree reads a list as its top-level items, each with the items nested under it in order (depth
  // 0 for those right under it) and its wrapped lines joined: [{text, points: [{text, depth}]}].
  // Fenced code is skipped.
  function itemTree(lines) {
    const out = [];
    let top = -1, cur = null, last = null, fence = false, indents = [];
    for (const raw of list(lines)) {
      if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
      if (fence) continue;
      const line = raw.replace(/\t/g, '    '), m = ITEM.exec(line), indent = line.search(/\S/);
      if (!m) {
        if (indent > 0 && last && line.trim()) last.text = `${last.text} ${line.trim()}`.trim();
        else if (indent <= 0) last = null;
        continue;
      }
      if (top < 0 || indent <= top || !cur) {
        top = top < 0 ? indent : Math.min(top, indent);
        cur = last = { text: m[1].trim(), points: [] };
        indents = [];
        out.push(cur);
      } else {
        indents = indents.filter(i => i < indent).concat(indent);
        last = { text: m[1].trim(), depth: indents.length - 1 };
        cur.points.push(last);
      }
    }
    return out;
  }

  // filesOf splits a repo's bracketed note "(abc123 + uncommitted; 8 files, 1 new)" into the part that
  // sizes the change and the rest.
  function filesOf(note) {
    const parts = str(note).split(';').map(x => x.trim()).filter(Boolean), sized = x => /\bfiles?\b|\blines?\b|\d\s*[+-]/i.test(x);
    return { files: parts.filter(sized).join('; '), note: parts.filter(x => !sized(x)).join('; ') };
  }

  // repoHead reads "**repo** (N files): what", "**repo (note):** what", "`repo` — what" or "repo: what".
  // A bare hyphen is no separator, so "`on-call/x.md` gets…" names no repo. {repo, files, note, what,
  // marked (bold or code), separated} or null.
  const BOLD_HEAD = /^\*\*`?([\w.-]+)`?\s*(?:\(([^)]*)\))?(:?)\*\*\s*(?:\(([^)]*)\))?\s*([:—–]?)\s*(.*)$/;
  const PLAIN_HEAD = /^(`?)([\w.-]+)\1\s*(?:\(([^)]*)\))?\s*([:—–])\s*(.*)$/;
  function repoHead(text) {
    const b = BOLD_HEAD.exec(str(text).trim());
    if (b) return { repo: b[1], ...filesOf([b[2], b[4]].filter(Boolean).join('; ')), what: b[6].trim(), marked: true, separated: !!(b[3] || b[5]) };
    const p = PLAIN_HEAD.exec(str(text).trim());
    return p ? { repo: p[2], ...filesOf(p[3]), what: p[5].trim(), marked: !!p[1], separated: true } : null;
  }

  const repoRow = (head, points) => ({ repo: head.repo, files: head.files, what: head.what || (points.length ? '' : head.note), points });
  const flat = items => items.flatMap(i => [{ text: i.text, depth: 0 }, ...i.points.map(p => ({ text: p.text, depth: p.depth + 1 }))]);

  // groupsOf reads repos that head a block of their own: "### repo (N files)" or a line of only
  // "**repo** (N files)", each followed by its list or paragraph.
  function groupsOf(lines) {
    const out = [];
    let cur = null;
    for (const l of lines) {
      const h = /^#{3,4}\s+(.*?)\s*#*$/.exec(l), bare = !h && /^\*\*/.test(l) ? repoHead(l) : null;
      const head = h ? repoHead(`**${h[1].replace(/^\*\*|\*\*$/g, '').replace(/^`([\w.-]+)`/, '$1')}**`) : bare && !bare.what ? bare : null;
      if (head) { cur = { head, lines: [] }; out.push(cur); } else if (cur) cur.lines.push(l);
    }
    return out.map(g => {
      const points = flat(itemTree(g.lines));
      if (points.length === 1) return repoRow({ ...g.head, what: points[0].text }, []);
      return repoRow(points.length ? g.head : { ...g.head, what: firstParagraph(g.lines.join('\n')) }, points);
    });
  }

  // A section of one repo's changes, "## Changes (api)" or "## Changes: api (3 files)": its list is
  // the repo's points, a lone item or paragraph what changed.
  const REPO_SECTION = /^changes\s*(?:in\s+`?|:\s*`?|\(|`)([\w.-]+)[)`]?\s*(?:\(([^)]*)\))?$/i;
  function sectionRepo(m, section) {
    const head = { repo: m[1], ...filesOf(m[2]), what: '' }, points = flat(itemTree(section.lines));
    if (points.length === 1) return repoRow({ ...head, what: points[0].text }, []);
    return repoRow(points.length ? head : { ...head, what: firstParagraph(textOf(section)) }, points);
  }

  // reposOf reads the changes per repo: a table with a Repo column (files, and what changed), else
  // repos that head their own block (groupsOf), else top-level list items "**repo** (N files): what" or
  // "repo: what" with the items nested under each as its points. [{repo, files, what, points}].
  function reposOf(section, markdown) {
    if (!section) return [];
    const text = textOf(section), table = A.tablesOf(text).find(t => t.head.some(h => /^repo/i.test(plain(h))));
    if (table) {
      const h = table.head.map(x => plain(x).toLowerCase()), col = re => h.findIndex(x => re.test(x));
      const r = col(/^repo/), f = col(/files|size|diff/), w = col(/what|change|summary|why/);
      return table.rows.map(c => ({ repo: plain(c[r]), files: f >= 0 ? plain(c[f]) : '', what: w >= 0 ? str(c[w]).trim() : '', points: [] })).filter(x => x.repo);
    }
    const groups = groupsOf(section.lines);
    if (groups.length) return groups;
    const heads = itemTree(section.lines).map(i => ({ head: repoHead(i.text), points: i.points }))
      .filter(x => x.head && (x.head.separated || (x.head.marked && !x.head.what && x.points.length)));
    const marked = heads.some(x => x.head.marked);
    return heads.filter(x => !marked || x.head.marked).map(x => repoRow(x.head, x.points));
  }

  // ordered puts repos in merge order (rank: repo → its place; prsutil.mergeRank in the page), those of
  // one rank by name.
  function ordered(repos, rank = () => 0) {
    return list(repos).slice().sort((a, b) => rank(a.repo) - rank(b.repo) || (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0));
  }

  const num = (text, re) => { let best = 0; for (const m of str(text).matchAll(re)) best = Math.max(best, +m[1] || 0); return best; };
  const countOf = (text, re) => { const m = re.exec(str(text)); return m ? +m[1] : -1; };

  // passesOf reads the Passes section: the passes run, the findings fixed and re-tested (and in which
  // QA run), those declined, and the max passes when it is named.
  function passesOf(section) {
    const text = textOf(section), items = itemsOf(section);
    const passes = num(text, /\bpass(?:es)?\s*(\d+)\b/gi);
    let fixed = countOf(text, /(\d+)\s+(?:findings?\s+)?fixed\b/i);
    if (fixed < 0) fixed = countOf(text, /\bfixed\s*:\s*(\d+)/i);
    if (fixed < 0) fixed = items.filter(i => /\bfixed\b/i.test(i)).length;
    let declined = countOf(text, /(\d+)\s+(?:findings?\s+)?declined\b/i);
    if (declined < 0) declined = countOf(text, /\bdeclined\s*:\s*(\d+)/i);
    if (declined < 0) declined = items.filter(i => /\bdeclined\b/i.test(i)).length;
    const qaRun = num(text, /\bQA run\s*(\d+)/gi) || num(text, /-qa-(\d+)\.md/gi);
    const max = countOf(text, /\bmax(?:imum)?(?:\s+passes)?\s*[:=]?\s*(\d+)/i);
    return { passes, fixed, declined, qaRun, max: max > 0 ? max : 0, declinedAs: /follow[- ]?ups?/i.test(text) ? 'as follow-ups' : '' };
  }

  // questionsOf lists what is left for the user: each item with the criterion it is about, if any.
  function questionsOf(section) {
    return itemsOf(section).filter(i => !/^none\.?$/i.test(i)).map(i => { const m = CRITERION.exec(i); return { ref: m ? m[1] : '', text: plain(i) }; });
  }

  // parseHandoff reads a hand-off file: {title, ships, repos, acceptance, passes, questions, sections}.
  function parseHandoff(markdown) {
    const md = str(markdown), sections = A.sectionsOf(md), title = (/^#\s+(.+)$/m.exec(md) || [])[1] || '';
    const ships = sectionLike(sections, /what ships|^summary|^what changed$|^overview/);
    const lede = firstParagraph(md.replace(/^#\s+.*$/m, '').split(/^##\s/m)[0]);
    const repoSec = sectionLike(sections, /per repo|^changes|^repos|what changed per/);
    const named = sections.map(x => ({ x, m: REPO_SECTION.exec(x.title) })).filter(y => y.m);
    const acceptance = A.acceptanceOf(md);
    const passes = passesOf(sectionLike(sections, /^passes|review passes/));
    const questions = questionsOf(sectionLike(sections, /left for (the )?user|open questions?|^questions|for you/));
    return { title: plain(title), ships: ships ? firstParagraph(textOf(ships)) : lede, repos: named.length ? named.map(y => sectionRepo(y.m, y.x)) : reposOf(repoSec, md), acceptance, passes, questions, sections: sections.map(s => s.title) };
  }

  // openQuestion is the question the page asks first: the first left for the user, else a criterion
  // the acceptance leaves partial or unverified. {ref, text} or null.
  // wordsOf(id) gives the criterion's words where the table has none (the Ticket pane's rows), so the
  // question names what it is about: "R-04: The export streams is partial (QA 9)"; with no words
  // anywhere it still reads as a question: "R-04 is partial (QA 9): accept it or send it back?".
  // shownOf(id) gives the id the Ticket pane lists the criterion under (AC-4 where the hand-off's R-04
  // folded into it): the question names that one (shown), the hand-off's own beside it.
  function openQuestion(h, wordsOf = null, shownOf = null) {
    const shownId = id => (id && shownOf ? shownOf(id) || id : id);
    const q = list(h && h.questions)[0];
    if (q) return { ...q, shown: shownId(q.ref) };
    const c = list(h && h.acceptance).find(r => r.state === 'partial' || r.state === 'unverified' || r.state === 'fail');
    if (!c) return null;
    const lower = t => String(t).replace(/^[A-Z][A-Z-]+\b/, w => w.toLowerCase());
    const words = String(c.title || (wordsOf ? wordsOf(c.id) || '' : '')).trim();
    const shown = shownId(c.id), name = shown === c.id ? c.id : `${shown} (${c.id})`;
    return { ref: c.id, shown, text: words ? `${name}: ${words} is ${lower(c.text)}` : `${name} is ${lower(c.text)}: accept it or send it back?` };
  }

  // chipsOf is the line of chips under the tables: "9 passes · 5 fixed, re-tested in QA run 10 ·
  // 3 declined as follow-ups · 1 question: R-04". [{text, tone}], tone done, idle or you.
  function chipsOf(h) {
    const p = (h && h.passes) || {}, out = [], q = openQuestion(h), n = list(h && h.questions).length || (q ? 1 : 0);
    if (p.passes) out.push({ text: `${p.passes} pass${p.passes === 1 ? '' : 'es'}`, tone: 'done' });
    if (p.fixed > 0) out.push({ text: `${p.fixed} fixed${p.qaRun ? `, re-tested in QA run ${p.qaRun}` : ''}`, tone: 'done' });
    if (p.declined > 0) out.push({ text: `${p.declined} declined${p.declinedAs ? ' ' + p.declinedAs : ''}`, tone: 'idle' });
    if (n) out.push({ text: `${n} question${n === 1 ? '' : 's'}${q && q.ref ? `: ${q.ref}` : ''}`, tone: 'you' });
    return out;
  }

  // writtenOf is the head's "written Dec 16 03:35 · after 9 automatic passes (the max, set in Settings ›
  // Agents)", maxPasses the setting's value.
  function writtenOf(h, modified, maxPasses = 0) {
    const t = Date.parse(modified), parts = [];
    if (t) {
      const d = new Date(t);
      parts.push(`written ${d.toLocaleString('en-US', { month: 'short', day: 'numeric' })} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
    }
    const n = h && h.passes ? h.passes.passes : 0, max = maxPasses || (h && h.passes ? h.passes.max : 0);
    if (n) parts.push(`after ${n} automatic pass${n === 1 ? '' : 'es'}${max && n >= max ? ' (the max, set in Settings › Agents)' : ''}`);
    return parts.join(' · ');
  }

  // stepNotes are the stepper's notes for the current step that the plan, the QA runs and the review
  // rounds give: {plan: 'v1 ready'}, {qa: 'QA run 4'} while it runs, {qa: 'QA run 10 done'},
  // {review: 'round 2'} once a round went to the agent, else {review: 'ready for you'} with a hand-off.
  function stepNotes(cur, { planVersion = '', qa = null, round = 0, handoff = false } = {}) {
    if (cur === 'plan' && planVersion) return { plan: `${planVersion} ready` };
    if (cur === 'qa' && qa && +qa.run > 0) return { qa: `QA run ${+qa.run}${qa.live ? '' : ' done'}` };
    if (cur === 'review' && +round > 0) return { review: `round ${+round}` };
    if (cur === 'review' && handoff) return { review: 'ready for you' };
    return {};
  }

  // inlineHTML renders a line of the hand-off's Markdown as safe HTML: `code`, **bold**, *italic* and
  // [text](https://…) links (web addresses only; they open in a new tab). Everything else is escaped.
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escHTML = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ESC[c]);
  function inlineHTML(text) {
    const codes = [];
    let s = String(text || '').replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
    s = escHTML(s)
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<i>$2</i>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => {
      const f = fileRef(codes[+i]);
      return f ? `<a class="ho-file" data-ho-file="${escHTML(f.path)}"${f.line ? ` data-line="${f.line}"` : ''} title="${escHTML(f.path)}"><code>${escHTML(f.name + (f.line ? `:${f.line}` : ''))}</code></a>` : `<code>${escHTML(codes[+i])}</code>`;
    });
  }
  // fileRef reads a code span that is one absolute path (/… or ~/…, a :line after it or not) as
  // {path, name, line}: the page shows the name as a link and keeps the path for its tooltip. null
  // for anything else (a command, a relative path, a path with spaces).
  function fileRef(code) {
    const m = /^((?:~|)\/[^\s:]+?)(?::(\d+))?$/.exec(String(code || '').trim());
    if (!m || m[1].endsWith('/') || m[1].split('/').filter(Boolean).length < 2) return null;
    return { path: m[1], name: m[1].split('/').pop(), line: +m[2] || 0 };
  }

  return { parseHandoff, reposOf, itemTree, ordered, passesOf, questionsOf, openQuestion, chipsOf, writtenOf, stepNotes, inlineHTML, fileRef };
})();

if (typeof module !== 'undefined') module.exports = handoffutil;
