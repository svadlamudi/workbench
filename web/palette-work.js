'use strict';
// palette-work.js: the ⌘K palette's work (CB.palette; palette.js documents the API). The Board's
// tickets, its To Do lane's issues and its epics' children, and the Jira issues found by key or by
// words (GET /api/jira/search, as the Board's search box asks it), each with its actions: the Board's
// own card menus (CB.dash.cardMenu, moveMenu, issueMenu, their writes tagged where the Board builds
// them) and the palette's (its PRs, Pull in latest main…, Submit Review…, Copy key, and the agent's
// asks); the Board's commands (Refresh, Clean Up, New Ticket Session, its chips, Ask a question, the
// dev env's lock); a workspace's PR commands (Send to agent, Ready for review); and asking the agent:
// "Ask the agent: …" in the scope the palette opened in, "Ask a question about the code: …", a new
// chat. What the app writes to Jira or GitHub only through the agent's cards (a transition,
// a comment, an issue) goes as a message (handoff) to the Agent tab where the palette opened: the
// Board's or Today's over the Dashboard, the workspace's beside a workspace whose agent proposes cards
// (a project, not a task space) but for a pull request of another ticket, whose repo that agent's
// cards may not write to, else the Board's; its answer is a card that writes only once its Apply is
// pressed. Every other action calls what its button calls.

(() => {
  const CB = window.CB;
  if (!CB || !CB.palette || typeof dashutil === 'undefined' || typeof paletteutil === 'undefined') { console.error('palette-work.js: load it after dashutil.js and palette.js'); return; }
  const { register, provide } = CB.palette;
  const D = dashutil, U = paletteutil, P = wbprofile;
  // WAITS are the ms the search of Jira waits for the typing to stop, as the Board's search box waits
  // for a key too (one twg run per pause): none for an issue's link, pasted whole; 400 in the # scope;
  // 600 in the All scope, where it searches only a key, or words of 3 characters or more that no card
  // of the Board matches.
  const WAITS = { link: 0, scope: 400, all: 600 };
  const ALL_MIN = 3;

  const has = (o, k) => !!(o && typeof o[k] === 'function');
  const list = v => (Array.isArray(v) ? v : []);
  const isURL = u => /^https?:\/\//i.test(u || '');
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~');
  const base = p => String(p || '').replace(/\/+$/, '').split('/').pop();
  const say = (text, ms) => { if (typeof toast === 'function') toast(text, ms); };
  const board = () => (has(CB.dash, 'data') ? CB.dash.data() : null);
  const jiraOn = () => P.feature('jira');
  const github = () => P.feature('github');
  const laneName = id => (D.lanes().find(l => l.id === id) || { name: P.statusLabel(id) }).name;
  const ticketOf = key => list(board() && board().tickets).find(t => t && t.key === key) || null;
  const todoOf = key => list(board() && board().todo && board().todo.issues).find(i => i && i.key === key) || null;
  // childOf is an open child of an epic that the board has no ticket of, as its epics list it, with
  // its epic's key.
  function childOf(key) {
    for (const e of list(board() && board().epics)) {
      const c = list(e && e.children).find(x => x && x.key === key && !x.onBoard);
      if (c && !ticketOf(key)) return { ...c, epic: e.key };
    }
    return null;
  }
  const openURL = url => { if (isURL(url)) window.open(url, '_blank', 'noopener'); };
  const prName = url => { const r = D.prRef(url); return r && r.number ? `${r.owner}/${r.repo}#${r.number}` : String(url || ''); };

  // copyText copies as the editor's menus do (CB.actions.copyText), its toast naming what.
  function copyText(text, what) {
    if (has(CB.actions, 'copyText')) return CB.actions.copyText(text, what);
    if (navigator.clipboard) return navigator.clipboard.writeText(text).then(() => say('Copied ' + what), () => say(text, 8000));
    say(text, 8000);
    return null;
  }

  // showBoard shows the Dashboard on its Board, which the Board's drawer, its cards' flows and its
  // agent need shown.
  function showBoard() {
    if (has(CB.ws, 'showDashboard')) CB.ws.showDashboard();
    else if (has(CB.dash, 'show')) CB.dash.show();
    if (has(CB.dash, 'setView')) CB.dash.setView('board');
  }
  // details shows an issue's details on the Board, its drawer.
  const details = key => { showBoard(); CB.dash.details(key); };

  // openWork shows a ticket's workspace as its card's Open Workspace does (dashutil.openAction): its
  // space, or a tab waiting for the one its live session creates; else its details. Never a start.
  function openWork(t) {
    const path = t.space && t.space.path, act = D.openAction(t);
    if (act === 'open' && has(CB.ws, 'open')) CB.ws.open(path, { activate: true });
    else if (act === 'wait' && has(CB.ws, 'openTicket')) CB.ws.openTicket(t.key, path);
    else details(t.key);
  }

  // ---- the agent: asks, and hand-offs to the agent where the palette opened

  // scopeOf is where an ask from the palette's context goes: the Dashboard's view over the Dashboard
  // ('today', else 'board'), else the workspace's directory; its words for the rows.
  function scopeOf(ctx) {
    if (ctx.dashboard) return ctx.view === 'today' ? { scope: 'today', words: 'Home' } : { scope: 'board', words: 'the Board' };
    const ws = ctx.workspace;
    if (!ws) return { scope: '', words: 'the agent beside you' };
    return { scope: ws.path, words: ctx.ticket ? `${ctx.ticket}'s workspace` : base(ws.path) };
  }

  // askHere asks the agent in the chat the Agent tab shows where the palette opened (CB.agent.ask);
  // inNew asks in a new chat of that scope.
  function askHere(text) {
    if (!has(CB.agent, 'ask')) { say('The Agent tab is not available here'); return null; }
    return CB.agent.ask(text);
  }
  function inNew(ctx, text) {
    if (!has(CB.agent, 'newChat')) { say('The Agent tab is not available here'); return null; }
    const { scope } = scopeOf(ctx);
    return CB.agent.newChat(scope ? { scope, ask: text } : { ask: text });
  }
  // askIn asks in the Board's or Today's chat, the Dashboard shown on that view first, as its agent
  // asks only there.
  function askIn(view, text) {
    if (view === 'board') showBoard();
    else {
      if (has(CB.ws, 'showDashboard')) CB.ws.showDashboard();
      if (has(CB.dash, 'setView')) CB.dash.setView(view);
    }
    return askHere(text);
  }

  // HANDOFF are the messages the palette hands to an agent that proposes cards, for what the app writes
  // to Jira or GitHub only through the agent's cards.
  const HANDOFF = {
    transition: (key, status) => `In Jira, move ${key} to “${status}”.`,
    comment: (key, text) => `Comment on ${key} in Jira:\n\n${text}`,
    create: text => `Create a Jira issue: ${text}`,
    prComment: (ref, text) => `Comment on ${ref}:\n\n${text}`,
    about: (what, text) => `About ${what}: ${text}`,
  };

  // handoffScope is where the palette's hand-offs go from its context: the Board's agent or Today's
  // over the Dashboard, the workspace's beside a workspace whose agent proposes cards (a project, not
  // a task space), else the Board's; with its words for the rows. A hand-off about a pull request the
  // workspace's own cards may not write to (own false: a PR of another ticket than the workspace's,
  // as a workspace's GitHub cards write to its repos alone) goes to the Board's agent from beside a
  // workspace too.
  function handoffScope(ctx, own = true) {
    const ws = own && ctx && !ctx.dashboard ? ctx.workspace : null;
    if (ws && ws.pid && !(has(CB.ws, 'isTask') && CB.ws.isTask(ws.path))) return scopeOf(ctx);
    return ctx && ctx.dashboard && ctx.view === 'today' ? scopeOf(ctx) : { scope: 'board', words: 'the Board' };
  }

  // askAgent asks the agent of the hand-off scope of ctx (handoffScope; own as it takes it) a question
  // whose answer may be a card: in the Board's or Today's chat, the Dashboard shown on that view first,
  // as its agent asks only there; in the workspace's, which the palette opened beside; never in a
  // question's chat, which proposes nothing (CB.agent.ask's cards).
  function askAgent(ctx, text, own = true) {
    const { scope } = handoffScope(ctx, own);
    if (scope === 'board') showBoard();
    else if (scope === 'today') {
      if (has(CB.ws, 'showDashboard')) CB.ws.showDashboard();
      if (has(CB.dash, 'setView')) CB.dash.setView('today');
    }
    if (!has(CB.agent, 'ask')) { say('The Agent tab is not available here'); return null; }
    return CB.agent.ask(text, { cards: true });
  }

  // handoff hands a message to the agent of the hand-off scope of ctx (own as handoffScope takes it):
  // it answers with a card saying what it would write, which writes only once applied.
  async function handoff(ctx, message, where = 'Jira', own = true) {
    const took = await askAgent(ctx, message, own);
    if (took !== false && took != null) say(`Asked the agent: its card writes to ${where} once you press Apply`, 5000);
    return took;
  }

  // handoffRow is an action that hands its argument to the agent of the hand-off scope of ctx (own as
  // handoffScope takes it).
  function handoffRow(id, title, prompt, make, where, ctx, own = true) {
    return {
      id, kind: 'action', icon: 'agent', title, subtitle: 'via the agent', verb: 'Continue',
      arg: { prompt, verb: 'Hand to the agent', says: `Enter hands it to the agent beside ${handoffScope(ctx, own).words}: it drafts it as a card, which writes to ${where} only when you press its Apply.` },
      run: (c, text) => handoff(c, make(text), where, own),
    };
  }

  // asksAbout are an item's asks, of the agent of the hand-off scope of ctx: Ask the agent about it,
  // and for a Jira issue Comment in Jira… and Transition in Jira ›, the workflow's statuses to pick
  // from and any other typed.
  function asksAbout(key, ctx) {
    const words = handoffScope(ctx).words;
    const rows = [{
      id: `ask:${key}`, kind: 'action', icon: 'ask', title: `Ask the agent about ${key}…`, same: 'ask', subtitle: `The agent beside ${words}, which reads Jira, the ledger and GitHub`, verb: 'Continue',
      arg: { prompt: `What to ask about ${key}`, verb: 'Ask', says: `Enter asks the agent beside ${words}: it answers, and proposes what to change as cards you apply.` },
      run: (c, text) => askAgent(c, HANDOFF.about(key, text)),
    }];
    if (!jiraOn() || D.isNoTicketKey(key) || !has(CB.agent, 'ask')) return rows;
    rows.push(handoffRow(`comment:${key}`, 'Comment in Jira…', `The comment on ${key}`, text => HANDOFF.comment(key, text), 'Jira', ctx));
    const wf = D.jiraWorkflow(), statuses = [...new Set([...list(wf.path), ...list(wf.pastMerged)].filter(Boolean))];
    const other = handoffRow(`move:${key}:other`, 'Another status…', `The status to move ${key} to in Jira`, text => HANDOFF.transition(key, text), 'Jira', ctx);
    // the issue's status as the Board last read it, ticked and refused: a move there moves nothing
    const t = ticketOf(key), now = String((t && t.jira && t.jira.status) || (todoOf(key) || childOf(key) || {}).status || '').toLowerCase();
    rows.push({
      id: `move:${key}`, kind: 'action', icon: 'agent', title: 'Transition in Jira', subtitle: 'via the agent', crumb: 'Transition',
      choices: () => [...statuses.map(s => (s.toLowerCase() === now ? { id: `move:${key}:${s}`, kind: 'action', icon: 'agent', title: s, checked: true, off: 'It is there now' }
        : { id: `move:${key}:${s}`, kind: 'action', icon: 'agent', title: s, subtitle: 'via the agent', verb: 'Hand to the agent', run: c => handoff(c, HANDOFF.transition(key, s)) })), other],
    });
    return rows;
  }

  // ---- the Board's menus as rows

  // fix makes a Board menu's row the palette's: a lane ticked in Move to is where the ticket is, which
  // a move to does nothing, so it is refused; its choices are fixed alike.
  function fix(r) {
    const row = r.checked && !r.off && r.run ? { ...r, off: 'It is there now' } : { ...r };
    if (row.off) { delete row.run; delete row.writes; row.effect = 'read'; }
    if (row.choices && ['▸', '…'].includes(row.subtitle)) row.subtitle = '';
    if (typeof row.choices === 'function') { const inner = row.choices; row.choices = c => list(inner(c)).map(fix); }
    return row;
  }
  const menu = (items, prefix) => U.menuRows(items, prefix).map(fix);

  // ---- PRs

  // prSpace is the open workspace tab of a PR's space, '' for none.
  function prSpace(url) {
    if (!has(CB.ws, 'list') || !has(CB.ws, 'askSpace')) return '';
    const tab = CB.ws.list().find(t => { const a = CB.ws.askSpace(t.path); return a && a.url === url; });
    return tab ? tab.path : '';
  }

  // prRow is a ticket's PR (dashutil.prChips: {repo, url, number, state, ci}): Enter its PR space when
  // one is open, else Open on GitHub; ⌘Enter Open PR workspace…; Tab its actions.
  function prRow(p, t, ctx) {
    const ref = prName(p.url), space = prSpace(p.url);
    const state = p.state === 'open' && t && t.status === 'pr-open' ? 'draft' : p.state;
    const row = {
      id: 'pr:' + p.url, kind: 'pr', icon: 'pr', title: ref, crumb: ref, keywords: [p.repo + '#' + p.number],
      subtitle: [state, p.ci && 'CI ' + p.ci, space && 'its space is open'].filter(Boolean).join(' · '),
      verb: space ? 'Show its space' : 'Open on GitHub',
      run: space ? () => CB.ws.open(space, { activate: true }) : () => openURL(p.url),
      actions: c => prActions(p.url, ref, inSpace(c, t, space), c),
    };
    if (github() && has(CB.askSpace, 'openPR')) row.alt = { title: 'Open PR workspace…', run: () => CB.askSpace.openPR(p.url) };
    return row;
  }

  // inSpace reports whether the palette opened beside a ticket's workspace, or a PR's space, whose
  // PRs tab lists the PR.
  const inSpace = (ctx, t, space) => !!ctx && !ctx.dashboard && !!ctx.workspace && (ctx.workspace.path === ((t && t.space && t.space.path) || '') || ctx.workspace.path === space);

  // prActions are a PR's actions: Open PR workspace…, Open on GitHub, Copy link, the asks of the agent
  // of the hand-off scope of ctx, and in its workspace the PRs tab's Get PR feedback, Ready for
  // Review… and Send to Agent…. Its asks go to the agent of a workspace only in its own (here), whose
  // cards write to its repos; from another workspace, to the Board's.
  function prActions(url, ref, here, ctx) {
    const rows = [];
    if (github() && has(CB.askSpace, 'openPR')) rows.push({ id: `pra:space:${url}`, kind: 'action', icon: 'pr', title: 'Open PR workspace…', effect: 'dialog', subtitle: 'Its head in a worktree, beside an agent to ask about it', run: () => CB.askSpace.openPR(url) });
    rows.push({ id: `pra:gh:${url}`, kind: 'action', icon: 'pr', title: 'Open on GitHub', subtitle: url, run: () => openURL(url) });
    rows.push({ id: `pra:copy:${url}`, kind: 'action', icon: 'pr', title: 'Copy link', subtitle: url, run: () => copyText(url, `the link to ${ref}`) });
    if (here && has(CB.prs, 'feedback')) {
      rows.push({ id: `pra:fb:${url}`, kind: 'action', icon: 'pr', title: 'Get PR feedback', subtitle: 'What its reviewers said, this PR alone, in the PRs tab and the editors', run: () => { showPRs(); CB.prs.feedback(url); } });
      const known = has(CB.prs, 'list') ? CB.prs.list().find(x => x.url === url) : null;
      if (github() && known && known.draft !== false && has(CB.prs, 'ready')) rows.push(readyRow(known));
      if (has(CB.prs, 'send')) rows.push({ id: `pra:send:${url}`, kind: 'action', icon: 'agent', title: 'Send PR feedback to the agent…', effect: 'dialog', subtitle: 'To the ticket\'s Claude session, as a review round (asks first)', run: () => CB.prs.send() });
    }
    const words = handoffScope(ctx, here).words;
    rows.push({
      id: `pra:ask:${url}`, kind: 'action', icon: 'ask', title: `Ask the agent about ${ref}…`, subtitle: `The agent beside ${words}`, verb: 'Continue',
      arg: { prompt: `What to ask about ${ref}`, verb: 'Ask', says: `Enter asks the agent beside ${words}: it answers, and proposes what to change as cards you apply.` },
      run: (c, text) => askAgent(c, HANDOFF.about(ref, text), here),
    });
    if (github() && has(CB.agent, 'ask')) rows.push(handoffRow(`pra:comment:${url}`, 'Comment on the PR…', `The comment on ${ref}`, text => HANDOFF.prComment(ref, text), 'GitHub', ctx, here));
    return rows;
  }

  // showPRs shows the PRs tab, where its flows say how they went.
  const showPRs = () => { if (has(CB.rp, 'show')) CB.rp.show('prs', 'api'); };
  // readyRow is Ready for review… of a PR of the workspace shown ({url, ref, draft}), its confirm the
  // PRs tab's.
  const readyRow = pr => ({
    id: `pra:ready:${pr.url}`, kind: 'action', icon: 'pr', title: 'Ready for review', effect: 'write', writes: ['GitHub'],
    subtitle: `Mark ${pr.ref} ready${pr.draft ? '' : ', if it is a draft'}: its reviewers are notified (5 s to undo)`, run: () => { showPRs(); CB.prs.ready(pr.url); },
  });

  // ---- tickets: the Board's, its To Do lane's, its epics' children

  // ticketActions are a ticket's actions: its card's menu, then its PRs ›, Pull in latest main…,
  // Submit Review…, Copy key and the agent's asks.
  function ticketActions(key, ctx) {
    const t = ticketOf(key);
    if (!t) return [];
    const rows = has(CB.dash, 'cardMenu') ? menu(CB.dash.cardMenu('t:' + key), 't:' + key) : [];
    const path = (t.space && t.space.path) || '', spaced = D.openAction(t) === 'open', prs = D.prChips(t);
    if (prs.length) rows.push({ id: `ta:${key}:prs`, kind: 'action', icon: 'pr', title: 'PRs', crumb: `${key}'s PRs`, subtitle: prs.map(p => prName(p.url)).join(', '), choices: c => prs.map(p => prRow(p, t, c)) });
    if (spaced && has(CB.pullMain, 'applies') && CB.pullMain.applies(path)) rows.push({ id: `ta:${key}:pull`, kind: 'action', icon: 'changes', title: 'Pull in latest main…', effect: 'dialog', subtitle: 'Merge or rebase origin/main into its branches, by its session (asks first)', run: () => CB.pullMain.open(path) });
    if (spaced && has(CB.reviewMode, 'submit') && has(CB.reviews, 'available') && CB.reviews.available()) rows.push({ id: `ta:${key}:submit`, kind: 'action', icon: 'changes', title: 'Send round…', effect: 'dialog', subtitle: 'Send the review\'s comments to its session as a round (asks first)', run: () => CB.reviewMode.submit(path) });
    if (!rows.some(r => r.title === 'Copy key')) rows.push({ id: `ta:${key}:key`, kind: 'action', icon: 'ticket', title: 'Copy key', subtitle: key, run: () => copyText(key, `the key ${key}`) });
    return [...rows, ...asksAbout(key, ctx)];
  }

  // issueActions are a To Do issue's or an epic child's actions (its card's menu), or those of an
  // issue a search of Jira found (CB.dash.issueMenu), then the asks of the agent of the hand-off scope
  // of ctx.
  function issueActions(key, hit, ctx) {
    const card = todoOf(key) || childOf(key);
    const rows = card && has(CB.dash, 'cardMenu') ? menu(CB.dash.cardMenu('j:' + key), 'j:' + key)
      : has(CB.dash, 'issueMenu') ? menu(CB.dash.issueMenu(hit || { key }), 'hit:' + key) : [];
    if (!rows.some(r => r.title === 'Copy key')) rows.push({ id: `ia:${key}:key`, kind: 'action', icon: 'ticket', title: 'Copy key', subtitle: key, run: () => copyText(key, `the key ${key}`) });
    return [...rows, ...asksAbout(key, ctx)];
  }

  // LIVE lifts a ticket by its liveliest session, so that of tickets matching alike the one waiting
  // for you comes first, then one at work, then the rest.
  const LIVE = { waiting: 60, turn: 60, working: 30 };

  // ticketRow is a ticket of the Board: Enter its workspace (or its details), ⌘Enter its details (or,
  // with no workspace to show, its issue in Jira), Tab its actions. In its own workspace it is where
  // the palette opened, lifted by context.
  function ticketRow(t, ctx) {
    const key = t.key, act = D.openAction(t), state = D.bestDisplayState(D.cardStates(t)), prs = D.prChips(t);
    const names = list(t.sessions).map(s => s && s.tmux && s.tmux.session).filter(Boolean);
    const lane = laneName(D.ticketLane(t)), spaced = act === 'open' || act === 'wait';
    const row = {
      id: 't:' + key, kind: 'ticket', icon: 'ticket', key, crumb: key, title: `${key}  ${t.title || ''}`.trim(), same: spaced ? 'ticket:' + key : '',
      subtitle: [lane, state && D.stateLabel(state), act === 'open' ? 'workspace' : act === 'wait' ? 'workspace on its way' : ''].filter(Boolean).join(' · '),
      keywords: [...names, ...prs.map(p => `${p.repo}#${p.number}`), (t.jira && t.jira.status) || ''].filter(Boolean),
      context: ctx && ctx.ticket === key ? 150 : LIVE[state] || 0, here: !!ctx && !ctx.dashboard && ctx.ticket === key,
      verb: spaced ? 'Open workspace' : 'Details',
      run: () => { const now = ticketOf(key) || t; openWork(now); },
      actions: c => ticketActions(key, c),
      recent: { kind: 'ticket', ref: key },
    };
    if (spaced) row.alt = { title: 'Details', run: () => details(key) };
    else if (isURL(t.jiraUrl)) row.alt = { title: 'Open in Jira', run: () => openURL(t.jiraUrl) };
    return row;
  }

  // issueRow is a Jira issue the Board shows a card of but does not track (a To Do issue, an epic's
  // child), or one a search of Jira found (hit): Enter its details, ⌘Enter Open in Jira, Tab its
  // actions.
  function issueRow(i, { epic = '', todo = false } = {}) {
    const key = i.key, who = i.mine === true ? 'yours' : i.assignee || '';
    const where = todo ? laneName(D.TODO) : epic ? `child of ${epic}` : '';
    const row = {
      id: 'j:' + key, kind: 'issue', icon: 'ticket', key, crumb: key, title: `${key}  ${i.summary || ''}`.trim(),
      subtitle: [where, i.status !== where && i.status, who, i.type].filter(Boolean).join(' · '), keywords: [i.status || '', i.type || ''].filter(Boolean),
      verb: 'Details', run: () => details(key), actions: c => issueActions(key, i, c),
      recent: { kind: 'issue', ref: key },
    };
    if (isURL(i.url)) row.alt = { title: 'Open in Jira', run: () => openURL(i.url) };
    return row;
  }

  // boardRows are the Board's tickets, To Do issues and epics' children as rows, the same for as long
  // as its data and the palette's context are.
  let memo = { data: undefined, ctx: undefined, rows: [] };
  function boardRows(ctx) {
    const data = board();
    if (memo.data === data && memo.ctx === ctx) return memo.rows;
    const rows = [], seen = new Set();
    const add = r => { if (!seen.has(r.key)) { seen.add(r.key); rows.push(r); } };
    for (const t of list(data && data.tickets)) if (t && t.key) add(ticketRow(t, ctx || {}));
    for (const i of list(data && data.todo && data.todo.issues)) if (i && i.key && !ticketOf(i.key)) add(issueRow(i, { todo: true }));
    for (const e of list(data && data.epics)) for (const c of list(e && e.children)) if (c && c.key && !c.onBoard && !ticketOf(c.key)) add(issueRow(c, { epic: e.key }));
    memo = { data, ctx, rows };
    return rows;
  }
  // boardRow is the Board's row of an issue it shows a card of, null for one it does not.
  const boardRow = (key, ctx) => boardRows(ctx).find(r => r.key === key) || null;

  // ---- the search of Jira

  // delay waits ms, unless signal aborts first.
  const delay = (ms, signal) => new Promise((resolve, reject) => {
    if (!ms) { resolve(); return; }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('superseded', 'AbortError')); }, { once: true });
  });

  // search asks GET /api/jira/search for q, as the Board's search box does (dashutil.searchOutcome):
  // its issues; a failure asking again may help rejects, retry set; one it cannot (a query refused,
  // Jira off: 400, 503) answers its row.
  async function search(q, signal) {
    let r;
    try {
      const res = await fetch('/api/jira/search?' + new URLSearchParams({ q }), { signal });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return []; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      r = { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      if (signal.aborted) throw err;
      r = { ok: false, status: 0, json: null, text: err.message };
    }
    const out = D.searchOutcome(r);
    if (!out.error) return out.issues;
    const title = r.status === 503 ? 'Jira is off here' : `Cannot search Jira: ${out.error}`;
    if (out.retry) throw Object.assign(new Error(out.error), { title, retry: true });
    return [{ id: 'error:work.jira', kind: 'error', icon: 'error', title }];
  }

  // commandTyped reports whether a command that applies matches what was typed at the start of its
  // title or of one of its words, as a command typed for does.
  function commandTyped(text, ctx) {
    return CB.palette.commands().some(c => {
      try {
        if (c.when && !c.when(ctx)) return false;
        const m = U.match(text, typeof c.title === 'function' ? c.title(ctx) : c.title);
        return !!m && m.score >= 800;
      } catch { return false; }
    });
  }

  // jiraRows are what the search of Jira lists for what was typed, once the typing stopped (WAITS; an
  // issue's link at once): a key the Board has no card of, or words; in the All scope only words of
  // ALL_MIN characters that no command is typed for and no card matches (with a row to search them
  // anyway when one does), never a path or a link of another shape. Each issue found is its Board row
  // when the Board shows it, else its own.
  function jiraRows(text, ctx, signal, parsed) {
    if (!jiraOn()) return [];
    const q = D.jiraQuery(text);
    if (!q) return [];
    const key = (parsed && parsed.shape === 'key' && parsed.key) || '', all = !(parsed && parsed.scope);
    if (key && boardRow(key, ctx)) return [];
    if (all && !key) {
      if (parsed && parsed.shape) return [];
      if ([...q].length < ALL_MIN || commandTyped(text, ctx)) return [];
      if (boardRows(ctx).some(r => U.matchRow(text, r))) {
        return [{ id: 'jira:search', kind: 'more', icon: 'search', title: `Search Jira for “${q}”`, subtitle: 'The # scope, which searches Jira too', scope: '#', verb: 'Search Jira' }];
      }
    }
    const wait = key && isURL(String(text).trim()) ? WAITS.link : all ? WAITS.all : WAITS.scope;
    return delay(wait, signal).then(() => search(q, signal))
      .then(found => found.map(i => (i.kind === 'error' ? i : boardRow(i.key, ctx) || issueRow(i))));
  }

  // ---- the providers

  // the Board's tickets; while its first poll is on its way a row saying so, drawn again once it came
  let loaded = !!board();
  CB.on('dashboard', () => { if (!loaded && board()) { loaded = true; if (CB.palette.isOpen()) CB.palette.refresh('work.tickets'); } });
  provide({
    id: 'work.tickets', section: 'Tickets', scope: '#', min: 0,
    weight: parsed => (parsed && parsed.shape === 'key' ? 1.2 : 1),
    rows: (text, ctx) => (board() ? boardRows(ctx) : has(CB.dash, 'data') ? [{ id: 'loading:work.tickets', kind: 'loading', title: 'The Board is loading…' }] : []),
    kinds: ['ticket', 'issue'],
    // recall: a ticket while the Board has it, an issue as the Board shows it or as it was picked;
    // nothing known before the Board's first poll
    recall: (e, ctx) => {
      if (!board()) return undefined;
      const row = boardRow(e.ref, ctx);
      if (row) return row;
      if (e.kind === 'ticket') return null;
      return { ...issueRow({ key: e.ref, summary: String(e.title || '').replace(e.ref, '').trim() }), subtitle: e.subtitle || 'Jira' };
    },
    empty: ctx => [thisTicket(ctx), needsYou()].filter(Boolean),
  });

  provide({ id: 'work.jira', section: 'Jira', scope: '#', min: 2, ranked: true, loading: 'Searching Jira…', weight: parsed => (parsed && parsed.shape === 'key' ? 1.2 : 1), waits: WAITS, rows: jiraRows });

  // the ask: one row, of the agent where the palette opened (about its ticket in a ticket's
  // workspace); every other place to ask, the code's read-only question among them, is its actions.
  // With no agent to ask, the question about the code is the row.
  provide({
    id: 'work.ask', section: 'Ask', scope: '?', fallback: true, ranked: true,
    rows: (text, ctx) => {
      const q = String(text || '').trim();
      if (!q) return [];
      const here = scopeOf(ctx), about = ctx && !ctx.dashboard && ctx.ticket ? ` about ${ctx.ticket}` : '';
      if (has(CB.agent, 'ask')) {
        return [{
          id: 'ask:agent', kind: 'ask', icon: 'ask', title: `Ask the agent${about}: “${q}”`, subtitle: `here: ${here.words}`, verb: 'Ask',
          run: () => askHere(q), alt: { title: 'In a new chat', run: c => inNew(c, q) }, actions: c => askActions(c, q),
        }];
      }
      const rows = [];
      if (has(CB.askSpace, 'ask')) {
        rows.push({ id: 'ask:code', kind: 'ask', icon: 'ask', title: `Ask about the code: “${q}”…`, effect: 'dialog', subtitle: 'An agent reads the code and answers, changing nothing', verb: 'Ask…', run: () => CB.askSpace.ask({ question: q }) });
      }
      return rows;
    },
  });

  // askActions are where Ask the agent: … can ask: the chat shown here, a new one, the Board's,
  // Today's, this workspace's, or Ask a question about the code.
  function askActions(ctx, q) {
    const rows = [
      { id: 'askin:here', kind: 'action', icon: 'agent', title: `Ask in the chat shown: ${scopeOf(ctx).words}`, run: () => askHere(q) },
      { id: 'askin:new', kind: 'action', icon: 'agent', title: 'Ask in a new chat', subtitle: scopeOf(ctx).words, run: c => inNew(c, q) },
    ];
    if (!(ctx.dashboard && ctx.view !== 'today')) rows.push({ id: 'askin:board', kind: 'action', icon: 'board', title: 'Ask in the Board', subtitle: 'The agent beside the Board, which proposes cards to apply', run: () => askIn('board', q) });
    if (!(ctx.dashboard && ctx.view === 'today')) rows.push({ id: 'askin:today', kind: 'action', icon: 'today', title: 'Ask in Home', subtitle: 'The agent of your day, beside Home', run: () => askIn('today', q) });
    if (ctx.dashboard && ctx.workspace && has(CB.agent, 'newChat')) rows.push({ id: 'askin:ws', kind: 'action', icon: 'agent', title: 'Ask in this workspace', subtitle: tilde(ctx.workspace.path), run: () => CB.agent.newChat({ scope: ctx.workspace.path, ask: q }) });
    if (has(CB.askSpace, 'ask')) rows.push({ id: 'askin:code', kind: 'action', icon: 'ask', title: 'Ask about the code…', subtitle: 'An agent reads the code and answers, changing nothing', effect: 'dialog', run: () => CB.askSpace.ask({ question: q }) });
    return rows;
  }

  // ---- the empty state: this ticket, and the sessions waiting for you

  // cmdRow is a registered command as its row, when it applies.
  function cmdRow(id, ctx) {
    const cmd = CB.palette.commands().find(c => c.id === id);
    return cmd && (!cmd.when || cmd.when(ctx)) ? CB.palette.row(id, ctx) : null;
  }

  // thisTicket is the empty state's section of the workspace's ticket: its details and plan, Move to…
  // ›, its PRs › and Ask the agent about it.
  // stageWordOf is the ticket's stage as the header says it (steputil.stageWord), '' before the
  // files it reads have loaded.
  function stageWordOf(t, ctx) {
    if (typeof steputil === 'undefined' || typeof shellutil === 'undefined') return '';
    const item = ctx.workspace && has(CB.inventory, 'get') ? CB.inventory.get(ctx.workspace.path) : null;
    return steputil.stageWord(item || { stage: shellutil.stageOf(t) });
  }

  function thisTicket(ctx) {
    const t = !ctx.dashboard && ctx.ticket ? ticketOf(ctx.ticket) : null;
    if (!t) return null;
    const key = t.key, acts = ticketActions(key, ctx), pick = title => acts.find(r => r.title === title);
    const rows = [cmdRow('tool.ticket', ctx), cmdRow('tool.plan', ctx)].filter(Boolean);
    const move = pick('Move to'), prs = pick('PRs'), ask = acts.find(r => r.id === `ask:${key}`);
    if (move) rows.push({ ...move, id: `this:${key}:move`, icon: 'board', title: 'Move to…', subtitle: key, crumb: key });
    if (prs) rows.push({ ...prs, id: `this:${key}:prs`, title: `${key}'s PRs` });
    if (ask) rows.push({ ...ask, id: `this:${key}:ask` });
    return { name: 'This ticket', title: `This ticket · ${key} · ${stageWordOf(t, ctx) || laneName(D.ticketLane(t))}`, rows };
  }

  // needsYou is the empty state's Needs you: the asks of the Needs you tab (CB.asks.list(), in its
  // order), the current workspace's among them, each named for its workspace and saying what is
  // asked, with the action the tab gives it (Reply…, Decide…). Enter goes straight to where the ask
  // is answered (CB.direct), as the tab does.
  function needsYou() {
    if (!has(CB.asks, 'list')) return null;
    const H = typeof homeutil !== 'undefined' ? homeutil : null, S = typeof steputil !== 'undefined' ? steputil : null;
    const asks = H && H.rank ? H.rank(CB.asks.list()) : CB.asks.list();
    const itemOf = path => (path && has(CB.inventory, 'get') && CB.inventory.get(path)) || null;
    const rows = list(asks).filter(a => a && (a.state == null || a.state === 'open')).map(a => {
      const it = itemOf(a.workspace), name = a.key || (it && it.name) || (a.workspace ? a.workspace.split('/').pop() : '');
      const what = (H && H.askTitle ? H.askTitle(a, it) : '') || a.title || '', label = S ? S.askLabel(a) : 'Open workspace';
      return {
        id: 'need:' + a.id, kind: 'ask', icon: 'you', key: a.key || '', crumb: name, title: [name, what].filter(Boolean).join('  '),
        subtitle: [label, H && H.ageWords && a.since ? H.ageWords(a.since) : ''].filter(Boolean).join(' · '), verb: label,
        run: () => (a.workspace && has(CB.direct, 'toAsk') ? CB.direct.toAsk(a) : a.act && typeof a.act.run === 'function' ? a.act.run() : a.key ? details(a.key) : null),
        ...(a.key ? { alt: { title: 'Details', run: () => details(a.key) } } : {}),
      };
    });
    const cap = (U.EMPTY_CAPS && U.EMPTY_CAPS['Needs you']) || 6;
    if (rows.length > cap && has(CB.shell && CB.shell.tabs, 'show')) rows.splice(cap - 1, rows.length, { id: 'need:all', kind: 'action', icon: 'you', title: `All ${rows.length} in Needs you`, verb: 'Show', run: () => CB.shell.tabs.show('needs', 'palette') });
    return { name: 'Needs you', title: 'Needs you', rows };
  }

  // ---- the Board's commands

  const dashOn = () => has(CB.dash, 'data');
  register({
    id: 'board.refresh', title: 'Refresh the Board', subtitle: () => (has(CB.dash, 'refreshTip') ? CB.dash.refreshTip() : 'Pull Jira and the ledger again'),
    icon: 'refresh', keywords: ['jira', 'sync', 'pull', 'ledger', 'prs', 'reload'], effect: 'write', writes: ['ledger', 'Jira'],
    when: () => has(CB.dash, 'refreshNow'), origins: ['board'], suggest: { board: 78 },
    run: () => CB.dash.refreshNow(),
  });
  register({
    id: 'board.cleanup', title: 'Clean up finished tickets…', subtitle: 'Every finished ticket that keeps a workspace: what Clean up removes, shown first',
    icon: 'board', keywords: ['clean', 'remove', 'worktrees', 'done', 'merged', 'broom'], effect: 'dialog',
    when: () => has(CB.dash, 'cleanup') && !!P.get().tool, origins: ['board'], suggest: { board: 74 },
    run: () => CB.dash.cleanup(),
  });
  register({
    id: 'board.new', title: 'New ticket workspace…', subtitle: () => (P.feature('ticketTool') ? 'A ticket\'s session, or an item of no ticket' : 'A ticket\'s session'),
    icon: 'ticket', keywords: ['start', 'session', 'ticket', 'local', 'no ticket', 'item', 'create'], effect: 'dialog',
    when: () => has(CB.dash, 'newTicketSession'), origins: ['board'], suggest: { board: 70, today: 72 },
    run: () => CB.dash.newTicketSession(''),
  });
  register({
    id: 'board.ask', title: 'Ask a question…', subtitle: 'An agent reads the code and answers with links to it, changing nothing',
    icon: 'ask', keys: 'A', keywords: ['question', 'code', 'how', 'explain', 'learn'], effect: 'dialog',
    when: () => has(CB.askSpace, 'ask'), origins: ['board', 'today'], suggest: { board: 72, today: 71 },
    run: () => CB.askSpace.ask(),
  });

  // the chips: a state's, or a stage's of the profile's (read as the palette asks, as the profile
  // loads after the scripts), each pressed or let go as a click on it does, the Board shown; checked
  // while pressed; and Show every card while a chip or the search narrows the Board
  // CHIPS name each state chip as the Board's chip does (dashutil.chipLabel: the one word table's,
  // steputil.BUCKETS), with the words its subtitle says of a card's session
  const CHIPS = { waiting: ['Need you', 'waiting for you'], stopped: ['Stopped', 'stopped'], turn: ['At your turn', 'at your turn'], working: ['Working', 'working'] };
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1);
  const chipName = st => (D.chipLabel && D.chipLabel(st, 2) !== st ? cap(D.chipLabel(st, 2)) : (CHIPS[st] || [st])[0]);
  const pressed = () => (has(CB.dash, 'filters') ? CB.dash.filters() : { states: [], stage: '', query: '' });
  function chipRows(ctx) {
    const on = pressed(), lift = ctx && ctx.origin === 'board' ? 150 : 0, rows = [];
    const chip = (id, title, subtitle, checked, run, keywords) => ({ id, kind: 'command', icon: 'board', title, subtitle, checked, context: lift, keywords: ['chip', 'filter', 'board', ...keywords], run: () => { showBoard(); run(); } });
    for (const st of D.FILTER_STATES) {
      const name = chipName(st), words = (CHIPS[st] || [st, st])[1], now = on.states.includes(st);
      rows.push(chip('chip:' + st, `Filter the Board: ${name}`, now ? 'On now: again lets the chip go' : `Only the cards with a session ${words}, as its chip shows them`, now, () => CB.dash.filter(st), ['sessions', st]));
    }
    if (has(CB.dash, 'stage')) {
      for (const sg of D.stages()) {
        const now = on.stage === sg.id;
        rows.push(chip('chip:stage:' + sg.id, `Filter the Board: ${sg.name}`, now ? 'On now: again shows every stage' : `Only the cards in ${list(sg.lanes).map(id => P.statusLabel(id)).join(', ')}, as its stage chip shows them`, now, () => CB.dash.stage(sg.id), ['stage', sg.short || '']));
      }
    }
    if (has(CB.dash, 'showAll') && (on.states.length || on.stage || String(on.query || '').trim())) rows.push(chip('chip:all', 'Show every card', 'Clears the Board\'s search and its chips', false, () => CB.dash.showAll(), ['clear', 'search', 'all']));
    return rows;
  }
  provide({ id: 'work.chips', section: 'Commands', scope: '>', min: 0, rows: (text, ctx) => (has(CB.dash, 'filter') && board() ? chipRows(ctx) : []) });
  register({
    id: 'board.jiraIssue', title: 'Create a Jira Issue…', subtitle: ctx => `via the agent beside ${handoffScope(ctx).words}, as a card you apply`, icon: 'agent',
    keywords: ['new', 'issue', 'jira', 'story', 'bug', 'task'],
    // says names the agent of the palette open, whose context the row was drawn in
    arg: { prompt: 'The issue: its summary, and what it is about', verb: 'Hand to the agent',
      get says() { return `Enter hands it to the agent beside ${handoffScope(CB.palette.context() || {}).words}: it drafts the issue as a card, which writes to Jira only when you press its Apply.`; } },
    when: () => jiraOn() && has(CB.agent, 'ask') && dashOn(),
    run: (ctx, text) => handoff(ctx, HANDOFF.create(text)),
  });
  // the dev env's lock, as the Queue's Release… takes it from its holder
  const lockHolder = () => { const d = board(), l = d && d.devEnv && d.devEnv.lock; return l && l.ticket ? l.ticket : ''; };
  register({
    id: 'devenv.release', title: () => `Release the ${(P.get().devEnv || {}).name || 'dev env'} lock…`, subtitle: () => `${lockHolder()} holds it: who waits gets it (asks first)`,
    icon: 'queue', keywords: ['lock', 'dev env', 'queue', 'revoke', 'free'], effect: 'dialog',
    when: () => P.feature('devEnv') && has(CB.queue, 'release') && !!lockHolder(), origins: ['queue'], suggest: { queue: 70 },
    run: () => CB.queue.release(lockHolder()),
  });

  // ---- the agent's commands

  register({
    id: 'agent.ask', title: 'Ask the agent…', same: 'ask', subtitle: ctx => `In the chat the Agent tab shows beside ${scopeOf(ctx).words === 'the agent beside you' ? 'you' : scopeOf(ctx).words}`,
    icon: 'ask', keywords: ['agent', 'claude', 'codex', 'question', 'chat'],
    arg: { prompt: 'A question for the agent', verb: 'Ask', says: 'Enter asks the agent beside where you are, in the chat it shows: it reads and proposes, and writes nothing until you apply a card.' },
    when: () => has(CB.agent, 'ask'), suggest: { terminal: 75, panel: 75, workspace: 85 },
    run: (ctx, text) => askHere(text),
  });
  register({
    id: 'agent.newChat', title: 'New chat', subtitle: ctx => `The Agent tab's new chat, beside ${scopeOf(ctx).words === 'the agent beside you' ? 'you' : scopeOf(ctx).words}`,
    icon: 'agent', keywords: ['agent', 'claude', 'codex', 'conversation', 'chat'],
    when: () => has(CB.agent, 'newChat'), origins: ['panel'],
    run: () => CB.agent.newChat(),
  });
  register({
    id: 'agent.overseer', title: 'Ask about your day…', subtitle: 'Opens Home with the agent\'s answer beside it', icon: 'today', keywords: ['agent', 'day', 'question', 'overseer'],
    arg: { prompt: 'A question about your day', verb: 'Ask', says: 'Enter opens Today and asks the agent there.' },
    when: () => has(CB.agent, 'ask') && dashOn(), origins: ['today'], suggest: { today: 65 },
    run: (ctx, text) => askIn('today', text),
  });

  // ---- the PRs of the workspace shown

  const prsHere = ctx => !ctx.dashboard && !!ctx.workspace && has(CB.prs, 'list') && CB.prs.list().length > 0;
  register({
    id: 'prs.send', title: 'Send PR feedback to the agent…', subtitle: 'The reviewers\' comments, to the ticket\'s Claude session as a review round (asks first)', icon: 'pr',
    keywords: ['pr', 'review', 'comments', 'github', 'feedback', 'send to agent'], effect: 'dialog',
    when: ctx => prsHere(ctx) && has(CB.prs, 'send'), origins: ['panel', 'editor'],
    run: () => CB.prs.send(),
  });
  register({
    id: 'prs.ready', title: 'Ready for review', subtitle: 'Mark a draft PR of this workspace ready: its reviewers are notified (5 s to undo)', icon: 'pr',
    keywords: ['pr', 'draft', 'github', 'reviewers', 'publish'], effect: 'write', writes: ['GitHub'],
    when: ctx => github() && prsHere(ctx) && has(CB.prs, 'ready') && CB.prs.list().some(p => p.draft !== false), origins: ['panel', 'editor'],
    choices: () => CB.prs.list().filter(p => p.draft !== false).map(pr => ({
      id: `ready:${pr.url}`, kind: 'action', icon: 'pr', title: pr.ref, effect: 'write', writes: ['GitHub'], subtitle: pr.draft ? 'A draft' : 'Not read from GitHub yet: marked only if it is a draft',
      run: () => { showPRs(); CB.prs.ready(pr.url); },
    })),
  });

  // the palette's own words, for the tests
  CB.palette.work = { HANDOFF, WAITS, handoffScope };
})();
