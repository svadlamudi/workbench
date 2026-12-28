'use strict';
// ticketpane.js: the Ticket pane (D27, option B): a compact head (key, a grey source chip, the status
// as a plain word, one ⋯ menu), the title once, then four tabs. Overview says where the ticket
// stands: what waits on you and what the agent is on, the criteria's progress, the PRs with their
// checks and the plan, and the hand-off with the changes per repo; wide (maximized) it is three
// columns, the criteria listed in the first and the workspace's activity in the third. Criteria lists the
// acceptance criteria as one-line rows with a state each, opening in place; one with a question for
// you opens itself, with neutral answer buttons that reach the agent (CB.asks, the header's
// composer). Description is the ticket's Markdown; Activity the workspace's recent events. The tab
// picked is remembered per workspace. The board's dock (dashboard.js drawDrawer) calls draw with what
// it knows of the ticket (paneCtx); ticketpaneutil parses.
(() => {
  const U = ticketpaneutil, P = paneutil;
  const TAB_KEY = 'ticket.tabs';   // where the store keeps {workspace key → tab}
  const TRANSCRIPT_LINES = 40, EVENTS = 30, POLL = 20000;
  const PATHS = {
    check: '<path d="M20 6 9 17l-5-5"/>', circle: '<circle cx="12" cy="12" r="9"/>',
    help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    right: '<path d="m9 18 6-6-6-6"/>', arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    pr: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M6 9v12"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  };
  const ic = (name, size = 12) => `<svg class="tp-ic" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`;
  const GLYPH = { ok: ic('check', 14), run: '<i></i>', you: ic('help', 14), open: ic('circle', 12) };
  const glyph = st => `<span class="tp-g" data-st="${st}" title="${U.STATE_TIP[st]}">${GLYPH[st]}</span>`;
  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const list = v => (Array.isArray(v) ? v : []);
  const inline = text => (typeof handoffutil !== 'undefined' ? handoffutil.inlineHTML(text) : h(text));

  // painted keeps each ticket's criteria as the pane last drew them, so QA keeps its split while the
  // pane is out of sight (another pane in its slot, QA maximized)
  const painted = new Map();
  const views = new WeakMap();      // box → {ctx, tab, open: Set of criterion ids, shut: Set, model, sig}
  const transcripts = new Map();    // claude session id → {at, messages}
  const saved = () => store.get(TAB_KEY, {});
  let pendingTab = '';              // the tab the next draw shows: Overview, as a hand-off is opened to review

  // ---- what the pane reads beside the ticket

  const itemOf = ctx => (ctx.path && CB.inventory ? CB.inventory.get(ctx.path) : null);
  const sessionId = it => { const s = it && CB.crew && CB.crew.session ? CB.crew.session(it.path) : null; return (s && ((s.tmux && s.tmux.claudeSession) || s.id)) || ''; };

  // workingOn is what the agent is on while it works: its status, its last line and the file it writes.
  function workingOn(it) {
    if (!it || !(it.state === 'work' || list(it.sessions).some(s => s && (s.state === 'working' || s.state === 'starting')))) return '';
    const a = CB.crew && CB.crew.activity ? CB.crew.activity(it.path) : null;
    return [it.status, a && a.lastLine, a && a.writing ? `editing ${a.writing}` : ''].filter(Boolean).join(' · ');
  }

  function qaRuns(docs) {
    if (typeof artifactsutil === 'undefined' || typeof dashutil === 'undefined') return [];
    return dashutil.qaOf(docs).map(d => { const r = artifactsutil.parseQAReport(d.markdown); return { run: r.run.n || r.n || +d.round || 0, criteria: r.criteria }; });
  }

  // modelOf is everything the tabs show, from the ticket's docs and its workspace.
  function modelOf(ctx) {
    const docs = ctx.docs || {}, it = itemOf(ctx);
    const handoff = docs.handoff && docs.handoff.markdown && typeof handoffutil !== 'undefined' ? handoffutil.parseHandoff(docs.handoff.markdown) : null;
    const source = ctx.noTicket ? (ctx.brief ? ctx.brief.markdown : '') : (ctx.issue && ctx.issue.description) || '';
    const working = workingOn(it);
    const plans = typeof dashutil !== 'undefined' ? dashutil.plansOf(docs, ctx.key) : [];
    // the plan's own requirement items put words to the ids a hand-off table only gives verdicts for
    const named = plans.flatMap(p => (p && p.markdown ? U.criteriaOf(p.markdown) : []));
    const rows = U.statesOf({ criteria: U.criteriaOf(source), acceptance: handoff ? handoff.acceptance : [], qa: qaRuns(docs), questions: handoff ? handoff.questions : [], asks: it ? it.asks : [], working, named });
    // until the criteria are read the pane says none of them: no count, no ids, nothing that asks
    const read = U.criteriaRead(ctx), shown = read ? rows : [];
    return { it, handoff, handoffDoc: docs.handoff || null, source, working, read, rows: shown, progress: U.progressOf(shown), need: U.needsYou(shown), plans };
  }

  // ---- the head

  function headHTML(ctx, m) {
    const st = U.statusOf(ctx.status, { working: !!(m && m.working) }), key = h(ctx.key);
    // the key's words in their own span, so that a head short of room gives them way (pane.js fitHead)
    const keyEl = ctx.url ? `<a class="tp-key" href="${h(ctx.url)}" target="_blank" rel="noopener noreferrer" title="Open ${key} in Jira"><span class="pa-keyt">${key}</span>${ic('ext', 11)}</a>` : `<span class="tp-key"><span class="pa-keyt">${key}</span></span>`;
    return `${keyEl}<span class="tp-chip" title="${ctx.noTicket ? 'A local item: its brief stands in for a Jira issue' : 'A Jira issue'}">${U.sourceOf(ctx.noTicket)}</span>` +
      `<span class="tp-status" data-tone="${st.tone}" title="${h(st.tip)}">${h(st.word)}</span>` +
      `<h2 class="tp-title" title="${h(ctx.title)}">${h(ctx.title)}</h2><span class="tp-sp"></span>${ctx.loading ? '<span class="ld-spin" title="Loading"></span>' : ''}` +
      `<button class="tp-ib" data-act="tp-menu" data-key="${key}" data-menu aria-haspopup="menu" aria-expanded="false" aria-label="Ticket actions" title="Copy, refresh and what else the ticket offers">${ic('more', 16)}</button>`;
  }

  function metaHTML(ctx) {
    const i = ctx.issue, p = i && i.parent && i.parent.key ? i.parent : null;
    const parts = i ? [i.assignee, p ? `${/epic/i.test(p.type || '') ? 'Epic ' : ''}${p.key} ${p.summary || ''}`.trim() : ''].filter(Boolean) : [];
    return parts.length ? `<span class="tp-dim">${parts.map(h).join(' · ')}</span>` : '';
  }

  function tabsHTML(v) {
    const p = v.model.progress, counts = { criteria: p.tab, activity: '' };
    const tabs = CB.reorder && typeof CB.reorder.sort === 'function' ? CB.reorder.sort('ticket.tabs', U.TABS, t => t[0]) : U.TABS;
    return tabs.map(([id, name]) => `<button class="tp-tab" role="tab" data-tp="tab" data-tab="${id}" aria-selected="${id === v.tab}" tabindex="${id === v.tab ? 0 : -1}">${name}` +
      `${counts[id] ? `<span class="tp-c">${counts[id]}</span>` : ''}${id === 'criteria' && p.you ? `<span class="tp-dot" data-st="you" title="${p.you} question${p.you === 1 ? '' : 's'} for you"></span>` : ''}</button>`).join('');
  }

  // ---- Overview

  const sec = (title, body, cls = '') => (body ? `<section class="tp-sec${cls ? ' ' + cls : ''}"><div class="tp-h">${title}</div>${body}</section>` : '');

  // nextHTML is what is next, in whole sentences (they wrap, never cut), in the order of the
  // workspace header's one state (ticketpaneutil.nextRows).
  function nextHTML(m) {
    const turn = !!(m.it && m.it.step && m.it.step.actor === 'you');
    const rows = U.nextRows({ need: m.need, working: m.working, turn }).map(r => (r.who === 'you'
      ? `<div class="tp-row tp-next"><span class="tp-who" data-who="you">You</span><span class="tp-t">${h(r.text)}</span>` +
        `<button class="tp-btn hit" data-tp="jump" data-id="${h(r.id)}" title="Opens ${h(r.id)} on the Criteria tab, ready to answer">Answer ${ic('arrow', 11)}</button></div>`
      : `<div class="tp-row tp-next"><span class="tp-who">Agent</span><span class="tp-t">${inline(r.text)}</span><span class="tp-r"><span class="tp-dot" data-st="run"></span></span></div>`));
    return sec('Next', rows.join(''));
  }

  function criteriaBarHTML(v, m, ctx) {
    const p = m.progress;
    if (!m.read) return sec('Criteria', P.loading({ rows: 2, waited: ctx ? ctx.waited : 0 }));
    if (!p.total) return sec('Criteria', '<div class="tp-none">No acceptance criteria found in the ticket.</div>');
    const segs = m.rows.filter(r => !r.dropped).map(r => `<i class="tp-segi" data-st="${r.state}" data-tp="jump" data-id="${h(r.id)}" title="${h(`${r.id} · ${U.STATE_TIP[r.state]}`)}"></i>`).join('');
    const rest = ['run', 'you', 'open'].filter(s => p[s]).map(s => `${p[s]} ${{ run: 'agent', you: 'question', open: 'open' }[s]}`).join(' · ');
    // the whole line goes to the Criteria tab; beside the columns (wide) the criteria are listed here too
    return sec('Criteria', `<div class="tp-seg">${segs}</div><button class="tp-row tp-go" data-tp="tab" data-tab="criteria" title="Show the criteria"><span class="tp-t tp-sum">${h(p.verified)}${rest ? ' · ' + h(rest) : ''}</span>` +
      `<span class="tp-r">${ic('arrow', 11)}</span></button><div class="tp-crits tp-ovw">${m.rows.map(r => rowHTML(v, r)).join('')}</div>`);
  }

  // inboxOf is a PR's row of GET /api/inbox (the server's reasons), null where the inbox does not
  // list it.
  function inboxOf(url) {
    const ib = CB.today && CB.today.inbox ? CB.today.inbox() : null;
    return (ib && Array.isArray(ib.mine) ? ib.mine : []).find(r => r && r.url === url) || null;
  }

  // standOf is where a PR stands, for its row, as the PRs pane words it (prsutil.rowState, one
  // ranking: failing checks and conflicts first, then CI running, a draft, a review): from what
  // GitHub last said of it, the PRs pane's row, else the board's (U.readRow), else the inbox's; the
  // server's reasons where the inbox lists it. Else its checks, or that it was not read.
  function standOf(p, pr) {
    const P2 = typeof prsutil !== 'undefined' && prsutil.rowState ? prsutil : null, ib = inboxOf(p.url);
    const row = (CB.prs && CB.prs.row && CB.prs.row(p.url)) || U.readRow(pr) || ib;
    if (!P2 || !row || String(p.state || '').toLowerCase() === 'merged') return U.ciOf(p, P2 && P2.serverHeld ? P2.serverHeld(ib, typeof todayutil !== 'undefined' && todayutil.reasonChips ? todayutil.reasonChips : null) : null);
    const words = typeof todayutil !== 'undefined' && todayutil.reasonChips ? todayutil.reasonChips : null;
    const at = ((CB.today && CB.today.inbox ? CB.today.inbox() : null) || {}).fetchedAt || '';
    return U.standWords(P2.rowState(P2.prFacts(row), P2.shipRow(p.url, row, { inbox: ib, inboxAt: at, words })));
  }

  function prsHTML(ctx, m) {
    // in merge order, as the PRs pane lists them (Rule 0.7)
    const rank = repo => (typeof prsutil !== 'undefined' && prsutil.mergeRank ? prsutil.mergeRank(repo) : 0);
    const prs = (ctx.ticket && typeof dashutil !== 'undefined' ? dashutil.prChips(ctx.ticket) : []).map((p, at) => ({ p, at })).sort((a, b) => rank(a.p.repo) - rank(b.p.repo) || a.at - b.at).map(x => x.p);
    const rows = prs.map(p => {
      const repo = list(ctx.ticket.repos).find(r => r && r.name === p.repo), ci = standOf(p, repo && repo.pr), title = repo && repo.pr && repo.pr.title ? ` · ${repo.pr.title}` : '';
      const text = `${p.repo} #${p.number || '?'}${title}`;
      return `<a class="tp-row tp-pr" href="${h(p.url)}" target="_blank" rel="noopener noreferrer" title="${h(p.url)}">${ic('pr', 13)}<span class="tp-t">${h(text)}</span>` +
        `<span class="tp-r">${ci.text ? `<span class="tp-dot" data-st="${ci.tone}"></span>${h(ci.text)}` : ''}</span></a>`;
    });
    // the plan's row stands with none yet, off, saying so (w127d)
    const plan = m.plans[0];
    rows.push(plan ? `<button class="tp-row tp-plan" data-tp="plan" title="Opens the Plan pane">${ic('file', 13)}<span class="tp-t">${h(dashutil.docLabel(plan.name, ctx.key) || 'Plan')}</span><span class="tp-r">${ic('arrow', 11)}</span></button>`
      : `<button class="tp-row tp-plan" data-tp="plan" disabled title="No plan yet: the ticket session writes it as it plans the work">${ic('file', 13)}<span class="tp-t">No plan yet</span></button>`);
    // beside the columns the plan shows its content, not only a link (A2-L15): its top headings, each a
    // click to the Plan at that heading, once the Plan pane has read it
    const secs = plan && CB.plan && CB.plan.sections ? CB.plan.sections() : [];
    for (const o of secs) rows.push(`<button class="tp-row tp-plan tp-plansec" data-tp="plansec" data-k="${o.k}" title="Show this section in the Plan"><span class="tp-t">${h(o.text)}</span></button>`);
    return sec(prs.length ? 'PRs and plan' : 'Plan', rows.join(''));
  }

  // handoffHTML is the agent's hand-off as a section of the Overview, at every tier: when it was
  // written, the changes per repo in merge order (what ships, where the hand-off names no repo), the
  // passes as chips, and Walk the change. Its acceptance rows are the Criteria's verdicts, and its
  // open question shows under the head (handoff.js): neither is repeated here.
  function handoffHTML(ctx, m) {
    const hd = m.handoff;
    if (!hd && ctx.docsError && unreached(ctx.docsError)) return ''; // said once, over the pane
    // Walk the change stands with no hand-off yet, off, saying why (w127d)
    const noWalk = `<button class="tp-btn tp-quiet hit" data-ho="walk" disabled title="${ctx.docsError ? `Cannot read the docs: ${h(ctx.docsError)}` : 'No hand-off yet: the agent writes it once its work is reviewed'}">Walk the change</button>`;
    if (!hd) return sec('Hand-off', `<div class="tp-none">${ctx.docsError ? `Cannot read the docs: ${h(ctx.docsError)}` : 'No hand-off yet. The agent writes it once its work is reviewed and verified.'}</div><div class="tp-hfoot"><span class="tp-sp"></span>${noWalk}</div>`, 'tp-ho');
    const at = m.handoffDoc.modified, when = at ? `<span class="tp-hwhen" title="${h(P.whenTip(at))}">${h(P.when(at))}</span>` : '';
    const rank = repo => (typeof prsutil !== 'undefined' && prsutil.mergeRank ? prsutil.mergeRank(repo) : 0);
    const repos = handoffutil.ordered(hd.repos, rank);
    const first = repos.length > 1 && rank(repos[0].repo) < rank(repos[repos.length - 1].repo) ? `<div class="tp-dim tp-hfirst">Merge ${h(repos[0].repo)} first</div>` : '';
    const table = repos.length ? `<table class="tp-repos"><tbody>${repos.map(r => `<tr><td>${h(r.repo)}</td><td>${h(r.files)}</td><td>${inline(r.what || U.pointsLine(r.points))}</td></tr>`).join('')}</tbody></table>` : '';
    const chips = handoffutil.chipsOf(hd).filter(c => c.tone !== 'you').map(c => `<span class="tp-chip">${h(c.text)}</span>`).join('');
    const walk = '<button class="tp-btn tp-quiet hit" data-ho="walk" title="The walkthrough of the change, written by the agent if there is none">Walk the change</button>';
    return sec(`Hand-off${when}`, `${table ? first + table : hd.ships ? `<p class="tp-ships">${inline(hd.ships)}</p>` : ''}<div class="tp-hfoot">${chips}<span class="tp-sp"></span>${walk}</div>`, 'tp-ho');
  }

  const foldHTML = (name, title, html) => (html ? `<details class="tp-fold" data-fold="${name}"><summary>${ic('right', 13)}${title}</summary><div class="tp-folded">${html}</div></details>` : '');

  // overviewHTML is the Overview: one column while narrow; wide, three: Next and the Criteria | the
  // PRs, the plan and the hand-off | the workspace's activity (its own tab while narrow).
  function overviewHTML(v, ctx, m) {
    return `<div class="tp-ov"><div class="tp-col">${nextHTML(m)}${criteriaBarHTML(v, m, ctx)}</div><div class="tp-col">${prsHTML(ctx, m)}${handoffHTML(ctx, m)}${ctx.childrenHTML ? sec('Children', ctx.childrenHTML) : ''}</div>` +
      `<div class="tp-col tp-ovw">${sec('Activity', eventsHTML(ctx, m))}</div></div>${foldHTML('local', 'On this machine', ctx.localHTML ? `<section class="dd-sec dd-local">${ctx.localHTML}</section>` : '')}`;
  }

  // ---- Criteria

  const isOpen = (v, r) => (r.state === 'you' ? !v.shut.has(r.id) : v.open.has(r.id));

  function askHTML(r) {
    const q = r.question, opts = q.options.map((o, n) => ({ label: o, data: { tp: 'answer', id: r.id, n }, tip: `Sends “${o}” to the agent; 10 s to undo` }));
    return P.ask({ html: inline(q.text), options: opts,
      more: `<button class="tp-btn hit${opts.length ? ' tp-quiet' : ''}" data-tp="compose" data-id="${h(r.id)}" title="Answer in your words: opens the message box in the header, addressed to the agent">Answer…</button>`
        + `${opts.length ? '<span class="tp-hint">sent to the agent · 10 s undo</span>' : ''}` });
  }

  function rowHTML(v, r) {
    const open = isOpen(v, r), ev = r.state === 'you' ? '<span class="tp-ev" data-st="you">Answer</span>' : r.state === 'run' ? '<span class="tp-ev" data-st="run">Working</span>' : r.dropped ? '<span class="tp-ev">dropped</span>' : r.evidence ? `<span class="tp-ev">${h(r.evidence)}</span>` : '';
    const proof = r.verdict || r.proof ? `<div class="tp-evl">${r.state === 'ok' ? ic('check', 11) : ''}<span>${h([r.verdict, r.evidence && r.state === 'ok' ? `verified by ${r.evidence}` : ''].filter(Boolean).join(' · '))}</span>${r.proof ? `<span class="tp-proof">${inline(r.proof)}</span>` : ''}</div>` : '';
    return `<div class="tp-crit${r.dropped ? ' tp-dropped' : ''}" data-id="${h(r.id)}" data-st="${r.state}"${open ? ' data-open' : ''}>` +
      `<button class="tp-cr" data-tp="row" data-id="${h(r.id)}" aria-expanded="${open}" title="${h(`${r.id}${r.also ? ` (${r.also} in the hand-off)` : ''} · ${U.STATE_TIP[r.state]}`)}">${glyph(r.state)}<span class="tp-id">${h(r.id)}</span>${r.bare ? `<span class="tp-tx tp-bare">${h(U.BARE)}</span><span class="tp-ev tp-vd">${h(r.verdict)}</span>` : `<span class="tp-tx">${h(r.short)}</span>`}${ev}</button>` +
      (open ? `<div class="tp-crx">${r.bare ? `<span class="tp-bare">${h(U.BARE_WHY)}</span>` : inline(r.text)}${proof}</div>${r.question ? askHTML(r) : ''}` : '') + '</div>';
  }

  const criteriaHTML = (v, m) => (m.rows.length ? `<div class="tp-crits">${m.rows.map(r => rowHTML(v, r)).join('')}</div>`
    : '<div class="tp-none tp-pad">No acceptance criteria found in the ticket. They are read from the items under its "Acceptance criteria" heading.</div>');

  // ---- Description and Activity

  function descriptionHTML(ctx, m) {
    const what = ctx.noTicket ? 'the brief' : 'the Jira issue';
    const body = m.source.trim() ? '<div class="md-body dd-md tp-md" data-tp-md="description"></div>'
      : ctx.loading ? P.loading({ rows: 3, waited: ctx.waited }) : ctx.issueError && unreached(ctx.issueError) ? ''
      : `<div class="tp-none">${ctx.jiraOff ? 'Jira is off here: the pane shows what the ledger and the docs keep.' : ctx.issueError ? `Cannot load ${what}: ${h(ctx.issueError)}` : ctx.noTicket ? 'No brief.' : 'No description.'}</div>`;
    return `<div class="tp-pad">${body}${foldHTML('jira', 'Jira fields and links', ctx.jiraHTML)}</div>`;
  }

  function eventsOf(ctx, m) {
    const t = m.it ? transcripts.get(sessionId(m.it)) : null;
    return m.it && typeof wsjumputil !== 'undefined' ? wsjumputil.recentActivity(m.it, t ? t.messages : [], { max: EVENTS, at: true }) : [];
  }

  const eventsHTML = (ctx, m) => eventsOf(ctx, m).map(e => `<div class="tp-evt"><span class="tp-ago"${e.at ? ` title="${h(P.whenTip(e.at))}"` : ''}>${h(e.at ? P.when(e.at) : e.ago)}</span><span class="tp-et">${h(e.text)}</span></div>`).join('')
    || `<div class="tp-none">${m.it ? 'Nothing recorded yet.' : 'No workspace yet: its events show once a session starts.'}</div>`;

  function activityHTML(ctx, m) {
    const comments = ctx.issue ? list(ctx.issue.comments) : [], rows = eventsHTML(ctx, m);
    const talk = comments.length ? sec(`Comments · ${comments.length}`, comments.map((c, n) => `<div class="tp-comment"><div class="tp-chead"><b>${h(c.author || 'Someone')}</b>${c.created ? `<span class="tp-ago" title="${h(P.whenTip(c.created))}">${h(P.when(c.created))}</span>` : ''}</div><div class="md-body dd-md tp-md" data-tp-md="comment" data-n="${n}"></div></div>`).join('')) : '';
    return `<div class="tp-pad">${sec('Workspace', rows)}${talk}</div>`;
  }

  async function loadTranscript(box) {
    const v = views.get(box), id = v ? sessionId(v.model.it) : '';
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id)) return;
    const had = transcripts.get(id);
    if (had && Date.now() - had.at < POLL) return;
    transcripts.set(id, { at: Date.now(), messages: had ? had.messages : [] });
    try {
      const r = await fetch('/api/sessions/transcript?' + new URLSearchParams({ id, limit: String(TRANSCRIPT_LINES) }));
      if (!r.ok) return;
      transcripts.set(id, { at: Date.now(), messages: (await r.json()).messages || [] });
    } catch { return; }
    if (views.get(box) === v && box.isConnected) paint(box);
  }

  // ---- drawing

  const unreached = why => P.unreached({ message: why });
  const downOf = ctx => [ctx.issueError, ctx.docsError].some(e => !!e && unreached(e));
  const BODIES = { overview: (v, ctx, m) => overviewHTML(v, ctx, m), criteria: (v, ctx, m) => (m.read ? criteriaHTML(v, m) : `<div class="tp-pad">${P.loading({ rows: 3, waited: ctx.waited })}</div>`), description: (v, ctx, m) => descriptionHTML(ctx, m), activity: (v, ctx, m) => activityHTML(ctx, m) };

  function skeleton(box) {
    box.innerHTML = '<div class="tp"><div class="tp-head"></div><div class="tp-meta"></div><div class="tp-main"><div class="tp-tabs" role="tablist" aria-label="Ticket" data-order="ticket.tabs"></div><div class="tp-body" role="tabpanel" tabindex="-1"></div></div></div>';
    box.classList.add('tp-on');
    box.addEventListener('click', e => onClick(box, e));
    box.addEventListener('keydown', e => onKey(box, e));
    box.addEventListener('focusin', e => { if (e.target.matches && e.target.matches(LISTS.map(l => l[1]).join(', '))) rove(box, e.target); });
    box.addEventListener('toggle', e => { const d = e.target; const v = views.get(box); if (v && d.matches && d.matches('.tp-fold')) { v.folds[d.dataset.fold] = d.open; } }, true);
  }

  const setHTML = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; return true; } return false; };

  function fillMarkdown(box, v) {
    for (const node of box.querySelectorAll('[data-tp-md]')) {
      const src = node.dataset.tpMd === 'description' ? U.bodyOf(v.model.source, { title: v.ctx.title, key: v.ctx.key }) : (list(v.ctx.issue && v.ctx.issue.comments)[+node.dataset.n] || {}).body;
      v.ctx.mdInto(node, src);
    }
  }

  function paint(box) {
    const v = views.get(box);
    if (!v) return;
    const ctx = v.ctx, m = v.model = modelOf(ctx), tp = box.firstElementChild;
    tp.dataset.tab = v.tab;
    tp.dataset.key = ctx.key;
    setHTML(tp.querySelector('.tp-head'), headHTML(ctx, m));
    setHTML(tp.querySelector('.tp-meta'), metaHTML(ctx));
    setHTML(tp.querySelector('.tp-tabs'), tabsHTML(v));
    const body = tp.querySelector('.tp-body'), top = body.dataset.of === `${ctx.key}|${v.tab}` ? body.scrollTop : 0;
    body.dataset.of = `${ctx.key}|${v.tab}`;
    body.setAttribute('aria-label', (U.TABS.find(([id]) => id === v.tab) || [])[1] || '');
    // the one answer state (paneutil.answerOf): a server out of reach is said once over what the pane
    // last read, never as its cause or as an empty tab; a first read is on the one loading contract
    // (paneutil.loading: nothing, skeleton rows, "Still loading…", Try again): waited is how long
    const lk = `ticket ${ctx.key}`;
    if (ctx.loading) ctx.waited = CB.pane.waiting(lk, () => { if (views.get(box) === v && v.ctx.loading) paint(box); }).waited();
    else { CB.pane.answered(lk); ctx.waited = 0; }
    const down = downOf(ctx) ? P.unreachable({ stale: !!(ctx.issue || ctx.docs || ctx.brief) }) : '';
    if (setHTML(body, down + BODIES[v.tab](v, ctx, m))) {
      for (const d of body.querySelectorAll('.tp-fold')) d.open = !!v.folds[d.dataset.fold];
      body.scrollTop = top;
    }
    rove(box);
    fillMarkdown(box, v);
    if (v.tab === 'activity' || v.tab === 'overview') loadTranscript(box);
    // the QA pane lays its run against these rows (CB.ticketPane.rows): it hears when they change
    const sig = `${ctx.key}:${m.rows.map(r => `${r.id}|${r.also || ''}|${r.dropped ? 1 : 0}`).join(',')}`;
    if (!m.read) return;
    painted.set(ctx.key, m.rows);
    if (sig !== v.criteriaSig) { v.criteriaSig = sig; if (CB.emit) CB.emit('criteria', { key: ctx.key }); }
  }

  // ---- one Tab stop a list (G-25): the criteria, the PRs and the plan's rows are each a list. Tab
  // lands on the row last on (else the first), the arrows, Home and End move within it, Enter opens.
  const LISTS = [['.tp-crits', '.tp-cr'], ['.tp-sec', '.tp-pr'], ['.tp-sec', '.tp-plan']];
  const listOf = el => { for (const [host, row] of LISTS) if (el.matches(row)) return [...el.closest(host).querySelectorAll(row)].filter(r => r.closest(host) === el.closest(host)); return null; };
  function rove(box, on) {
    const seen = new Set();
    for (const [, row] of LISTS) for (const el of box.querySelectorAll(row)) {
      if (seen.has(el)) continue;
      const all = listOf(el), keep = on && all.includes(on) ? on : all.find(r => r.tabIndex === 0 && r.hasAttribute('tabindex')) || all.find(r => r === document.activeElement) || all[0];
      for (const r of all) { seen.add(r); r.tabIndex = r === keep ? 0 : -1; }
    }
  }
  function roveKey(box, e) {
    const t = e.target, all = t.matches && t.matches(LISTS.map(l => l[1]).join(', ')) ? listOf(t) : null;
    if (!all || e.altKey || e.ctrlKey || e.metaKey) return false;
    const at = all.indexOf(t), to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to == null) return false;
    e.preventDefault();
    const el = all[Math.max(0, Math.min(all.length - 1, to))];
    rove(box, el);
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
    return true;
  }

  // draw shows ctx's ticket in box, the board's dock: as it was left when it is the same ticket's.
  function draw(box, ctx) {
    if (!box.firstElementChild || !box.firstElementChild.classList.contains('tp')) skeleton(box);
    let v = views.get(box);
    if (!v || v.ctx.key !== ctx.key) { v = { ctx, tab: U.tabOf(saved(), ctx.key), open: new Set(), shut: new Set(), folds: {}, model: null }; views.set(box, v); }
    v.ctx = ctx;
    if (pendingTab) { v.tab = pendingTab; pendingTab = ''; store.set(TAB_KEY, U.remember(saved(), ctx.key, v.tab)); }
    paint(box);
  }

  function showTab(box, tab, { focus = false } = {}) {
    const v = views.get(box);
    if (!v || !U.TABS.some(([id]) => id === tab)) return;
    v.tab = tab;
    store.set(TAB_KEY, U.remember(saved(), v.ctx.key, tab));
    paint(box);
    if (focus) { const b = box.querySelector(`.tp-tab[data-tab="${tab}"]`); if (b) b.focus({ preventScroll: true }); }
  }

  // jump shows the Criteria tab at criterion id, open, with the keyboard on its first answer.
  function jump(box, asked) {
    const v = views.get(box);
    if (!v) return;
    // an id the hand-off uses for one of the ticket's criteria goes to that criterion's row
    const held = v.model && v.model.rows.find(r => r.also === asked), id = held ? held.id : asked;
    v.open.add(id);
    v.shut.delete(id);
    showTab(box, 'criteria');
    const row = box.querySelector(`.tp-crit[data-id="${CSS.escape(id)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    row.classList.add('tp-lit');
    setTimeout(() => row.classList.remove('tp-lit'), 1600);
    (row.querySelector('.tp-ask .tp-btn') || row.querySelector('.tp-cr')).focus({ preventScroll: true });
  }

  // askOf is the ask an answer goes to: the workspace's own, else the hand-off's question, as the
  // hand-off page sends it.
  function askOf(v, r) {
    const q = r.question;
    return q.ask || { id: `handoff:${v.ctx.key}:${r.id}`, key: v.ctx.key, ref: r.id, title: q.text, workspace: v.ctx.path, kind: 'question', state: 'open' };
  }

  async function answer(box, id, n) {
    const v = views.get(box), r = v && v.model.rows.find(x => x.id === id);
    if (!r || !r.question || !CB.asks) return;
    const ask = askOf(v, r), label = r.question.options[n];
    const out = (await (r.question.ask ? CB.asks.answer(ask, { choices: [n] }) : CB.asks.answer(ask, { text: U.answerText(id, label) }))) || { status: 'failed' };
    if (out.status === 'failed') toast("The answer did not reach the agent: open the agent's terminal and answer there", 5000);
    else if (out.status !== 'undone') toast(out.status === 'queued' ? 'Answer queued for the agent' : 'Answer sent to the agent');
  }

  function compose(box, id) {
    const v = views.get(box), r = v && v.model.rows.find(x => x.id === id);
    if (!r || !r.question || !v.ctx.path || !CB.crew) return;
    CB.crew.message(v.ctx.path, askOf(v, r));
  }

  const ACTS = {
    tab: (box, b) => showTab(box, b.dataset.tab, { focus: b.classList.contains('tp-tab') }),
    jump: (box, b) => jump(box, b.dataset.id),
    row: (box, b) => {
      const v = views.get(box), id = b.dataset.id, r = v.model.rows.find(x => x.id === id);
      if (!r) return;
      if (r.state === 'you') { if (v.shut.has(id)) v.shut.delete(id); else v.shut.add(id); }
      else if (v.open.has(id)) v.open.delete(id); else v.open.add(id);
      paint(box);
      const again = box.querySelector(`.tp-cr[data-id="${CSS.escape(id)}"]`);
      if (again) again.focus({ preventScroll: true });
    },
    answer: (box, b) => answer(box, b.dataset.id, +b.dataset.n),
    compose: (box, b) => compose(box, b.dataset.id),
    plan: () => { if (CB.panes) CB.panes.show('plan', 'ticket'); },
    plansec: (box, b) => { if (CB.plan && CB.plan.go) CB.plan.go(+b.dataset.k); },
  };

  function onClick(box, e) {
    if (e.target.closest && e.target.closest('.pa-down [data-pa="retry"], .pa-still [data-pa="retry"]')) { const v = views.get(box); if (v && v.ctx.retry) v.ctx.retry(); else if (CB.dash && CB.dash.refresh) CB.dash.refresh(); return; }
    const b = e.target.closest && e.target.closest('[data-tp]');
    if (b && !b.disabled && box.contains(b) && ACTS[b.dataset.tp]) ACTS[b.dataset.tp](box, b);
  }

  function onKey(box, e) {
    if (roveKey(box, e)) return;
    const t = e.target;
    if (!t.classList || !t.classList.contains('tp-tab')) return;
    const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown', back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
    if (!fwd && !back) return;
    e.preventDefault();
    const ids = [...box.querySelectorAll('.tp-tab')].map(b => b.dataset.tab), at = ids.indexOf(t.dataset.tab) + (fwd ? 1 : -1);
    showTab(box, ids[(at + ids.length) % ids.length], { focus: true });
  }

  const boxOf = () => document.querySelector('#rpTicket .dd-pane.tp-on');
  const repaint = () => { const box = boxOf(); if (box && box.isConnected && views.get(box)) paint(box); };
  if (CB.on) for (const ev of ['asks', 'inventory']) CB.on(ev, () => queueMicrotask(repaint));
  // Review hand-off (CB.direct) shows the pane beside the change: on the Overview, where the hand-off is.
  if (CB.on) CB.on('pane', d => {
    if (!d || d.id !== 'ticket' || d.via !== 'handoff') return;
    const box = boxOf();
    if (box && views.get(box)) showTab(box, 'overview'); else pendingTab = 'overview';
  });
  if (CB.reorder && typeof CB.reorder.register === 'function') {
    try { CB.reorder.register({ name: 'ticket.tabs', selector: '.tp-tabs > button[data-tab]', idOf: b => b.dataset.tab, axis: 'x', restore: repaint }); } catch { /* the tabs keep their order */ }
  }

  // the collapsed line (pa-scale): "2/3 criteria", and the question that waits on you first
  if (CB.pane && CB.pane.tabsFit) CB.pane.tabsFit(document.querySelector('#rpTicket'));
  if (CB.pane && CB.pane.summary) CB.pane.summary('ticket', () => { const v = views.get(boxOf() || {}); return v && v.model ? U.summaryLine(v.model.progress) : ''; });

  CB.ticketPane = {
    draw,
    // show brings a tab up in the docked pane, and with id the criterion there, open
    show: (tab, id = '') => { const box = boxOf(); if (!box) return false; if (id) jump(box, id); else showTab(box, tab); return true; },
    tab: () => { const v = views.get(boxOf() || {}); return v ? v.tab : ''; },
    // asks says whether the pane already puts the question on criterion id to the user (its Next row)
    // asks says the pane asks criterion id itself (its Next row); while it has not read the criteria it
    // answers yes, so nothing else names a question by an id it is about to change (N-U7)
    asks: id => { const v = views.get(boxOf() || {}); return !!v && !!v.model && (!v.model.read || v.model.rows.some(r => (r.id === id || r.also === id) && r.state === 'you')); },
    // words is criterion id in the words its row shows ('' for none): what a question names it by
    words: id => { const v = views.get(boxOf() || {}); return v && v.model ? U.wordsFor(v.model.rows, id) : ''; },
    // shown is the id the list shows criterion id under (AC-4 for a hand-off's R-04 folded into it)
    shown: id => { const v = views.get(boxOf() || {}); return v && v.model ? U.shownId(v.model.rows, id) : id; },
    // rows are the criteria the docked pane lists for ticket key, or last drew for it while another
    // shows; null for a ticket it has not drawn
    rows: key => { const v = views.get(boxOf() || {}); return v && v.model && v.model.read && v.ctx && v.ctx.key === key ? v.model.rows : painted.get(key) || null; },
    // ready says the pane has read ticket key's criteria: what names one (a question's band) waits for it
    ready: key => { const v = views.get(boxOf() || {}); return (!!v && !!v.model && v.model.read && !!v.ctx && v.ctx.key === key) || painted.has(key); },
  };
})();
