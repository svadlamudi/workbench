'use strict';
// ticketpaneutil.js: the pure half of the Ticket pane (D27, tabs): the ticket's acceptance criteria
// read from its brief or description, the state of each (verified, the agent on it, a question for
// you, open) from the hand-off's Acceptance table, the QA verdicts, the questions left for the user
// and what the agent is on, the progress the Overview shows, the item that needs you, and the tab
// remembered per workspace. UMD: a browser global and module.exports.
const ticketpaneutil = (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));

  // The pane's tabs and its ⋯ menu's own items, by stable id (ui.order.ticket.tabs / ticket.menu).
  const TABS = [['overview', 'Overview'], ['criteria', 'Criteria'], ['description', 'Description'], ['activity', 'Activity']];
  const MENU_IDS = { copyTicket: 'copy-ticket', copyKey: 'copy-key', copyLink: 'copy-link', openJira: 'open-jira', refresh: 'refresh' };
  const STATES = ['ok', 'run', 'you', 'open'];
  const STATE_WORD = { ok: 'verified', run: 'agent', you: 'question', open: 'open' };
  const STATE_TIP = { ok: 'Verified', run: 'The agent is on it', you: 'A question for you', open: 'Open' };

  const ID = '[A-Z][A-Z0-9]*-\\d{1,3}';
  const ITEM = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
  const LABELLED = new RegExp(`^[*_\`]*(${ID})[*_\`]*\\s*[:.—–-]?\\s*[*_]*\\s*(.*)$`);
  const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
  const CRITERIA_HEADING = /acceptance|criteria|requirements|definition of done/i;
  const SHORT_MAX = 96;

  // plain drops the inline Markdown of a line: emphasis, code ticks and links' addresses.
  const plain = s => str(s).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();

  // shortOf is a criterion's one line: its first clause, cut at a sentence end, a parenthesis or a
  // colon once that leaves enough to read, else at a word.
  function shortOf(text) {
    const s = plain(text);
    const cut = [/\.\s/, /\s\(/, /:\s/, /;\s/].map(re => { const m = re.exec(s); return m && m.index >= 16 ? m.index : s.length; }).reduce((a, b) => Math.min(a, b), s.length);
    const first = s.slice(0, cut).replace(/[.:;,]$/, '');
    if (first.length <= SHORT_MAX) return first;
    const at = first.lastIndexOf(' ', SHORT_MAX);
    return first.slice(0, at > 24 ? at : SHORT_MAX).replace(/[,;:]$/, '') + '…';
  }

  // itemsIn reads the top-level list items of lines, each with the lines that continue it.
  function itemsIn(lines) {
    const out = [];
    let indent = -1, fence = false;
    for (const line of lines) {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      const m = fence ? null : ITEM.exec(line);
      if (m && (indent < 0 || m[1].length <= indent)) { indent = m[1].length; out.push(m[2].trim()); }
      else if (out.length && line.trim()) out[out.length - 1] += (m ? ' ' + m[2].trim() : ' ' + line.trim());
      else if (out.length && !line.trim()) indent = Math.max(indent, 0);
    }
    return out;
  }

  // criteriaSection is the lines under the document's acceptance-criteria heading, up to the next
  // heading of its level or above; null without one.
  function criteriaSection(lines) {
    const at = lines.findIndex(l => { const m = HEADING.exec(l); return !!m && CRITERIA_HEADING.test(m[2]); });
    if (at < 0) return null;
    const level = HEADING.exec(lines[at])[1].length;
    const rest = lines.slice(at + 1), end = rest.findIndex(l => { const m = HEADING.exec(l); return !!m && m[1].length <= level; });
    return end < 0 ? rest : rest.slice(0, end);
  }

  // criteriaOf reads a ticket's acceptance criteria from its brief or description: the items under
  // its acceptance-criteria heading, each with its id ("R-01: …"; one without gets AC-n), else every
  // item of the text that leads with an id. [{id, text, short}], text the item's Markdown.
  function criteriaOf(markdown) {
    const lines = str(markdown).split('\n'), section = criteriaSection(lines);
    const items = itemsIn(section || lines).map(i => ({ m: LABELLED.exec(i), i }));
    const rows = section ? items.map((x, n) => (x.m && x.m[2] ? { id: x.m[1], text: x.m[2].trim() } : { id: `AC-${n + 1}`, text: x.i }))
      : items.filter(x => x.m && x.m[2]).map(x => ({ id: x.m[1], text: x.m[2].trim() }));
    const seen = new Set();
    return rows.filter(r => r.text && !seen.has(r.id) && !!seen.add(r.id)).map(r => ({ ...r, short: shortOf(r.text) }));
  }

  // mentions reports whether text names criterion id as a word ("R-06", not "R-061").
  const mentions = (text, id) => !!id && new RegExp(`(^|[^A-Za-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(str(text));

  // qaVerdicts is the newest QA verdict per criterion: runs are [{run, criteria: [{id, verdict, text,
  // title}]}]. title is the criterion's words as the newest run that has them says them.
  function qaVerdicts(runs) {
    const out = new Map();
    for (const r of [...list(runs)].sort((a, b) => (+a.run || 0) - (+b.run || 0))) {
      for (const c of list(r && r.criteria)) if (c && c.id) out.set(c.id, { run: +r.run || 0, verdict: str(c.verdict).toLowerCase(), text: str(c.text), title: str(c.title).trim() || (out.get(c.id) || {}).title || '' });
    }
    return out;
  }

  // questionFor is the question waiting on the user about criterion id: one the hand-off leaves for
  // the user, else an open ask naming it. {text, options: [label], ask} or null.
  function questionFor(id, questions, asks) {
    const ask = list(asks).find(a => a && (a.state == null || a.state === 'open') && (a.ref === id || mentions(a.title, id) || list(a.questions).some(q => mentions(q && q.text, id))));
    const q = list(questions).find(x => x && (x.ref === id || mentions(x.text, id)));
    if (!ask && !q) return null;
    const asked = ask ? list(ask.questions)[0] || { text: ask.title, options: ask.options } : null;
    const strip = t => { const q = plain(t).replace(new RegExp(`^${id}\\s*[:—–-]\\s*`), ''); return q.charAt(0).toUpperCase() + q.slice(1); };
    return {
      text: strip(asked && asked.text ? asked.text : q ? q.text : ask.title),
      options: asked ? list(asked.options).map(o => str(o && typeof o === 'object' ? o.label : o)).filter(Boolean) : [],
      ask: ask || null,
    };
  }

  // statesOf gives each criterion its state: you (a question waits on you), run (the agent names it
  // in what it is on, while it works), ok (the hand-off's Acceptance says pass, else the newest QA
  // verdict does), else open. Without criteria of the ticket's own, the hand-off's rows, else the QA
  // verdicts', are the list. Each row: {id, text, short, state, evidence, verdict, question}.
  //   criteria    criteriaOf(the brief or description)
  //   acceptance  the hand-off's table rows [{id, title, state, text, evidence}]
  //   qa          [{run, criteria: [{id, verdict, text}]}]
  //   questions   the hand-off's questions [{ref, text}]
  //   asks        the workspace's open asks
  //   working     what the agent is on, '' while it is not working
  //   named       [{id, text}]: the words of criteria the ticket does not list (the plan's), for a
  //               hand-off table that is only id | verdict | evidence
  // A row's words are the criterion's, never its verdict: the hand-off's title, else the plan's, else
  // the QA report's. One that nothing describes is bare (short ''), its verdict said as a verdict.
  // BARE is what stands where a bare row's words would be; BARE_WHY says it whole, opened.
  // wordsKey is a criterion's words for comparing: no Markdown marks, quotes or punctuation, one case,
  // no leading article ("The docs page" is "docs page").
  const wordsKey = t => plain(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(?:the|an|a) /, '');
  // named says the data itself maps the two: anything said of the other row (its words, verdict,
  // evidence, the plan's line for it: other.said) names the criterion's id, or the criterion's own
  // words name the other's. A row that names several of the criteria maps to none by this.
  const named = (crit, other) => mentions(other.said || other.text, crit.id) || mentions(crit.text, other.id);
  // sameAs says two rows are one requirement: the other row names the criterion's id, or their words
  // are the same once marks, quotes, punctuation and case are gone, or the shorter (four words or
  // more) is how the longer begins. Never by position alone.
  const sameAs = (crit, other) => named(crit, other) || sameWords(crit, other);
  function sameWords(crit, other) {
    const a = wordsKey(leadRef(crit.text).words), b = wordsKey(leadRef(other.text).words);
    if (!a || !b) return false;
    if (a === b) return true;
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return short.split(' ').length >= 4 && long.startsWith(short + ' ');
  }
  // sameLead says two rows are one requirement said two ways when both hold: their ids carry the same
  // number (AC-2, R-02) and their words begin alike for four words or more ("The button sends the
  // admin to Microsoft's v2…" / "…to https://login…"). Neither alone is enough.
  const ordinal = id => { const m = /-0*(\d+)$/.exec(str(id)); return m ? +m[1] : NaN; };
  function sameLead(crit, other) {
    if (!(ordinal(crit.id) === ordinal(other.id))) return false;
    const a = wordsKey(leadRef(crit.text).words).split(' '), b = wordsKey(leadRef(other.text).words).split(' ');
    let n = 0;
    while (n < a.length && n < b.length && a[n] && a[n] === b[n]) n++;
    return n >= 4;
  }
  // aliases pairs the ticket's criteria with the other rows that are the same requirement: a Map of
  // criterion id → the other row's id, each row used once, in the criteria's order.
  function aliases(criteria, others) {
    const out = new Map(), used = new Set();
    // what the data names comes first (a row naming exactly one criterion, or named by one), then
    // the words
    for (const x of list(others)) {
      const cs = list(criteria).filter(c => !out.has(c.id) && named(c, x));
      if (cs.length === 1) { out.set(cs[0].id, x.id); used.add(x.id); }
    }
    const unsure = new Set(list(others).filter(x => list(criteria).filter(c => named(c, x)).length > 1).map(x => x.id));
    for (const c of list(criteria)) {
      if (out.has(c.id)) continue;
      const o = list(others).find(x => !used.has(x.id) && (unsure.has(x.id) ? sameWords(c, x) : sameAs(c, x)));
      if (o) { out.set(c.id, o.id); used.add(o.id); }
    }
    // last, the same number with the same lead: what the words alone left apart
    for (const c of list(criteria)) {
      if (out.has(c.id)) continue;
      const o = list(others).find(x => !used.has(x.id) && sameLead(c, x));
      if (o) { out.set(c.id, o.id); used.add(o.id); }
    }
    return out;
  }
  // wordsFor is the words of criterion id as the rows say them ('' for none): what a question about
  // it names it by.
  // shownId is the id the list shows criterion id under: the ticket's own where a row folded into it.
  const shownId = (rows, id) => { const r = list(rows).find(x => x && x.also === id); return r ? r.id : str(id); };
  const wordsFor = (rows, id) => { const r = list(rows).find(x => x && (x.id === id || x.also === id)); return r && !r.bare ? r.short : ''; };
  const BARE = 'not described', BARE_WHY = 'The hand-off gives this id a verdict; the ticket, the plan and the QA report do not say what it is.';
  // DROPPED is a verdict that takes a criterion out of the count; artifactsutil.DROPPED is the same rule.
  const DROPPED = /^\s*(?:dropped|descoped|de-scoped|out of scope|removed|n\/a)\b/i;
  // leadRef takes off a reference that leads a criterion's words: "(AC-2): The button…", "(AC-2) The
  // button…" or "(AC-2)" alone always; "AC-2: The button…" or "AC-2 - The button…" only when AC-2 is
  // one of ids. {ref, words}; with none, ref '' and the text as it was.
  const REF_PAREN = /^\s*\(([A-Z][A-Z0-9]*-\d+)\)\s*(?:[:—–-]\s*)?/, REF_BARE = /^\s*([A-Z][A-Z0-9]*-\d+)\s*(?::|\s[-—–])\s*/;
  function leadRef(text, ids = []) {
    const t = str(text), p = REF_PAREN.exec(t);
    if (p) return { ref: p[1], words: t.slice(p[0].length).trim() };
    const b = REF_BARE.exec(t);
    return b && list(ids).includes(b[1]) ? { ref: b[1], words: t.slice(b[0].length).trim() } : { ref: '', words: t };
  }
  function statesOf({ criteria = [], acceptance = [], qa = [], questions = [], asks = [], working = '', named = [] } = {}) {
    const acc = new Map(list(acceptance).filter(r => r && r.id).map(r => [r.id, r])), verdicts = qaVerdicts(qa);
    // one list (the ticket's own criteria first); a row the hand-off accepted under an id the ticket
    // does not list follows them, so no verdict is shown anywhere else. A row's words never lead with
    // a reference (leadRef); what is said of it (said, below) keeps it, so the mapping still sees it.
    const ids = list(criteria).map(c => c.id), words = t => leadRef(str(t).trim(), ids).words.trim();
    const said = new Map(list(named).filter(n => n && n.id && str(n.text).trim()).map(n => [n.id, str(n.text).trim()]));
    const names = new Map([...said].map(([id, t]) => [id, words(t)]).filter(([, t]) => t));
    const wordsOf = r => words(r.title) || names.get(r.id) || words((verdicts.get(r.id) || {}).title) || '';
    const fromAcc = r => ({ id: r.id, text: wordsOf(r), short: shortOf(wordsOf(r)) }), mine = new Set(list(criteria).map(c => c.id));
    // a requirement the hand-off or QA lists under an id of its own (R-01) that is one of the ticket's
    // criteria (AC-1) is that criterion: one row under the ticket's id, with the other's verdict, so
    // each requirement shows and counts once (sameAs is the rule). also is the other id.
    const others = [...new Set([...acc.keys(), ...verdicts.keys()])].filter(id => !mine.has(id)).map(id => { const a = acc.get(id) || {}, v = verdicts.get(id) || {}; return { id, text: wordsOf(acc.get(id) || { id }), said: [a.title, a.text, a.evidence, said.get(id), v.title, v.text].map(str).join(' \n ') }; });
    const alias = aliases(list(criteria), others), taken = new Set(alias.values());
    const own = list(criteria).length ? [...list(criteria).map(c => (alias.has(c.id) ? { ...c, also: alias.get(c.id) } : c)), ...[...acc.values()].filter(r => !mine.has(r.id) && !taken.has(r.id)).map(fromAcc)]
      : acc.size ? [...acc.values()].map(fromAcc)
        : [...verdicts.keys()].map(id => fromAcc({ id }));
    return own.map(c => {
      const also = c.also || '', a = acc.get(c.id) || acc.get(also), v = verdicts.get(c.id) || verdicts.get(also), question = questionFor(c.id, questions, asks) || (also ? questionFor(also, questions, asks) : null);
      const passed = a ? a.state === 'pass' : !!v && v.verdict === 'pass';
      const state = question ? 'you' : mentions(working, c.id) || mentions(working, also) ? 'run' : passed ? 'ok' : 'open';
      const verdict = a && a.state !== 'open' ? str(a.text) : v ? str(v.text || v.verdict).toUpperCase() : '';
      // a criterion the hand-off or QA dropped is 'dropped': not open, and out of the count
      const dropped = !question && !passed && DROPPED.test(verdict);
      // a row nothing describes (the hand-off names an id the ticket, the plan and QA do not put in
      // words) is bare: its id and its verdict, said as a verdict; with neither it is left out
      const short = c.short || shortOf(c.text) || (question ? 'Question for you' : '');
      return { id: c.id, also, text: str(c.text).trim(), short, bare: !short, state, dropped, evidence: v && v.run ? `qa-${v.run}` : '', verdict, proof: a ? str(a.evidence) : '', question };
    }).filter(r => r.short || r.verdict);
  }

  // runSplit lays a QA run's rows against the Ticket's criteria (rows: statesOf's): a run row is the
  // criterion t whose id or also id it has, or whose id its title leads with (leadRef). criteria are
  // those, in the Ticket's order, each with shown (the id the Ticket shows it under); checks are the
  // run's other rows (gate items); missing the ids of criteria, not dropped, the run has no row for.
  // Without the Ticket's rows (known false) every run row is a criterion under its own id.
  function runSplit(ticketRows, runRows) {
    const ts = list(ticketRows), rs = list(runRows);
    if (!ts.length) return { known: false, criteria: rs.map(r => ({ ...r, shown: r.id })), checks: [], missing: [] };
    const ids = ts.map(t => t.id), of = new Map();
    for (const r of rs) {
      const ref = leadRef(r.title, ids).ref, t = ts.find(x => x.id === r.id || (x.also && x.also === r.id)) || (ref ? ts.find(x => x.id === ref) : null);
      if (t && ![...of.values()].includes(t)) of.set(r, t);
    }
    const criteria = ts.flatMap(t => rs.filter(r => of.get(r) === t).map(r => ({ ...r, shown: t.id, named: str(t.text) })));
    return { known: true, criteria, checks: rs.filter(r => !of.has(r)), missing: ts.filter(t => !t.dropped && ![...of.values()].includes(t)).map(t => t.id) };
  }

  // pointsLine is a repo's points as one line: a point that ends its own sentence is followed by a
  // space, the others by "; ", so no line reads ".;".
  const pointsLine = points => list(points).map(p => str(p && p.text).trim()).filter(Boolean).map((t, i, all) => (i === all.length - 1 ? t : /[.!?:;…]$/.test(t.replace(/[*_`)\]"'”’]+$/, '')) ? t + ' ' : t + '; ')).join('');

  // progressOf counts the states: {ok, run, you, open, total, text, tab}, text "7 verified · 1 agent ·
  // 1 question · 1 open" and tab "7/10".
  function progressOf(rows) {
    const n = { ok: 0, run: 0, you: 0, open: 0 };
    const counted = list(rows).filter(r => !r.dropped), dropped = list(rows).length - counted.length;
    for (const r of counted) n[STATES.includes(r.state) ? r.state : 'open']++;
    const total = counted.length;
    return { ...n, dropped, total, tab: total ? `${n.ok}/${total}` : '', text: [...STATES.filter(s => n[s]).map(s => `${n[s]} ${STATE_WORD[s]}`), ...(dropped ? [`${dropped} dropped`] : [])].join(' · '), verified: `${n.ok} of ${total} verified${dropped ? ` · ${dropped} dropped` : ''}` };
  }

  // needsYou is the first criterion with a question for you: {id, text} or null.
  function needsYou(rows) {
    const r = list(rows).find(x => x.state === 'you');
    return r ? { id: r.id, text: `Answer ${r.id}: ${r.question ? r.question.text : r.short}` } : null;
  }

  // nextRows are the Overview's Next, led by the one state the workspace header shows (D40): while
  // the agent works and the turn is not yours (turn: the workspace's step waits on you), the agent's
  // line leads and a question held for you follows as "Also waiting on you: …"; otherwise yours
  // leads. Each row: {who: 'you' | 'agent', text, id (the criterion to answer), also}.
  function nextRows({ need = null, working = '', turn = false } = {}) {
    const you = need ? { who: 'you', text: need.text, id: need.id, also: false } : null, agent = working ? { who: 'agent', text: str(working), id: '', also: false } : null;
    if (you && agent && !turn) return [agent, { ...you, also: true, text: `Also waiting on you: ${you.text.replace(/^Answer\s+/, '')}` }];
    return [you, agent].filter(Boolean);
  }

  // bodyOf is the ticket's Markdown as the Description tab shows it: without the title's heading and
  // the "Key: …" line under it, which the pane's head already says.
  function bodyOf(markdown, { title = '', key = '' } = {}) {
    const lines = str(markdown).split('\n');
    let at = lines.findIndex(l => l.trim());
    const h1 = at >= 0 ? /^#\s+(.*?)\s*#*\s*$/.exec(lines[at]) : null;
    if (h1 && (!title || plain(h1[1]) === plain(title) || plain(h1[1]) === key)) { lines.splice(0, at + 1); at = lines.findIndex(l => l.trim()); }
    if (at >= 0 && /^key:\s/i.test(plain(lines[at]))) lines.splice(0, at + 1);
    return lines.join('\n').replace(/^\s*\n/, '');
  }

  // sourceOf is the grey chip: Local for a no-ticket item, Jira for an issue.
  const sourceOf = noTicket => (noTicket ? 'Local' : 'Jira');

  // statusOf is the one word for where the ticket is: its stage as the workspace header says it
  // (steputil.stageWord), else the Jira status, else the ledger's label. tip keeps the Jira status
  // beside a stage word. Its dot is blue only while an agent works on it (working), green once done,
  // else grey: a stage under way is no work going on (Z6-14).
  function statusOf({ jira = '', category = '', ledger = '', stage = '' } = {}, { working = false } = {}) {
    const word = str(stage) || str(jira) || str(ledger) || 'Open';
    const tone = /done|closed|merged|complete|shipped/i.test(`${category} ${word}`) ? 'done' : working ? 'work' : 'idle';
    return { word, tone, tip: str(stage) && str(jira) ? `Stage · Jira: ${jira}` : str(stage) ? 'Stage' : 'Status' };
  }

  // tabOf is the tab to show: the one remembered for the workspace, else Overview. remember keeps
  // the last 200 workspaces' tabs.
  const tabOf = (saved, key) => { const t = saved && typeof saved === 'object' ? saved[key] : ''; return TABS.some(([id]) => id === t) ? t : TABS[0][0]; };
  function remember(saved, key, tab) {
    const all = Object.entries(saved && typeof saved === 'object' ? saved : {}).filter(([k]) => k !== key);
    return Object.fromEntries([...all.slice(-199), [key, tab]]);
  }

  // answerText words an answer button's message to the agent.
  const answerText = (id, label) => `${id}: ${label}`;

  // ciOf words where a PR stands: {text, tone}. held is what the server says keeps it from merging,
  // the Merge tab's own answer (prsutil.serverHeld of its row of GET /api/inbox): '' once it can
  // merge ("Ready"), the reason in words ("Changes requested"), null where the inbox does not list
  // the PR. Then the row has only its state and checks to go on (the board's ledger keeps no review
  // decision), and says its checks, else that it is open and GitHub was not read. approved (true
  // where the row's own details say so) makes a PR that can merge read "Approved", not "Ready".
  const HELD_BAD = /failing|\bred\b|conflict/i;
  // HELD_YOURS are the reasons that wait on the owner: a reviewer's words to answer (orange, not red)
  const HELD_YOURS = /unanswered|new comment|changes requested/i;
  const UNREAD = 'Open · not read from GitHub yet';
  // readRow is a board PR (GET /api/dashboard's repos[].pr) as the PR routes' row, for the Merge
  // tab's own rule (prsutil.shipRow, waitsOn): what GitHub last said of it, null where the board
  // carries none of it (read is false: the PR routes never read this PR).
  function readRow(pr) {
    const p = pr || {};
    if (!p.read) return null;
    return { url: str(p.url), title: str(p.title), state: str(p.state).toUpperCase(), draft: !!p.draft, reviewDecision: str(p.reviewDecision),
      reviewers: p.approved && !str(p.reviewDecision) ? [{ state: 'APPROVED' }] : [], checks: str(p.checks), mergeable: str(p.mergeable), mergeState: str(p.mergeState), fetchedAt: str(p.readAt) };
  }
  function ciOf(pr, held = null, { approved = false } = {}) {
    const p = pr || {}, ci = str(p.ci).toLowerCase(), state = str(p.state).toLowerCase();
    if (state === 'merged') return { text: 'Merged', tone: 'ok' };
    if (state === 'closed') return { text: 'Closed', tone: 'idle' };
    if (held === '') return { text: approved ? 'Approved' : 'Ready', tone: 'ok' };
    if (typeof held === 'string') return { text: held[0].toUpperCase() + held.slice(1), tone: HELD_YOURS.test(held) ? 'you' : HELD_BAD.test(held) ? 'fail' : 'idle' };
    if (/pass|success|green/.test(ci)) return { text: 'CI passed', tone: 'ok' };
    if (/fail|red|error/.test(ci)) return { text: 'CI failed', tone: 'fail' };
    if (/run|pending|progress/.test(ci)) return { text: 'CI running', tone: 'run' };
    return { text: state === 'open' ? UNREAD : '', tone: 'idle' };
  }

  // standWords is a PR's state as the PRs pane has it (prsutil.rowState's {st, text}) for the row's
  // dot: red failing, blue running, orange yours to answer, green approved or merged, else grey.
  const STAND_TONE = { fail: 'fail', run: 'run', you: 'you', ok: 'ok' };
  const standWords = rs => ({ text: str(rs && rs.text), tone: STAND_TONE[rs && rs.st] || 'idle' });

  // summaryLine is the pane collapsed to its strip icon (pa-scale): "2/3 criteria", led by what waits
  // on you ("1 question · 2/3 criteria"); '' for a ticket with no criteria.
  const summaryLine = p => (p && p.total ? `${p.you ? `${p.you} question${p.you === 1 ? '' : 's'} · ` : ''}${p.ok}/${p.total} criteria` : '');
  // criteriaRead says the ticket's criteria are known: its issue's description (or the brief) and
  // its docs are read, or nothing is being read any more. Before, the hand-off's rows alone would
  // show a count and ids (R-04, 8/9) that change once the description lands (AC-4, 8/10).
  const criteriaRead = ctx => !!ctx && (!ctx.loading || (!!ctx.docs && (ctx.noTicket ? !!ctx.brief : !!(ctx.issue && typeof ctx.issue.description === 'string'))));

  return {
    criteriaRead, readRow, DROPPED, leadRef, runSplit, UNREAD, TABS, MENU_IDS, STATES, STATE_TIP, BARE, BARE_WHY, summaryLine, standWords, pointsLine, shortOf, criteriaOf, mentions, qaVerdicts, questionFor, statesOf, shownId, progressOf, needsYou, nextRows, bodyOf, sourceOf, statusOf, tabOf, remember, answerText, ciOf, plain, sameAs, aliases, wordsFor };
})();

if (typeof module !== 'undefined') module.exports = ticketpaneutil;
