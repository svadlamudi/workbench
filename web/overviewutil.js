'use strict';
// overviewutil.js: pure helpers of the workspace overview (overview.js), the Grid and the Tree the
// strip's first two tabs show: a card per workspace (cards), telling what was asked of it and where
// it is at, their order (sort), the filters (match, FILTERS) and the Tree's sections, by the user's
// groups (sections) or by Jira epic (epicSections), and the review spaces' by their PRs' author
// (authorSections), which the tabs Work, Reviews and All (SCOPES, byScope) show apart or together.
// No DOM, so the node tests load it; the browser sees it as the global overviewutil.

const overviewutil = (() => {
  const W = typeof wbutil !== 'undefined' ? wbutil : require('./wbutil.js');
  const G = typeof wsgrouputil !== 'undefined' ? wsgrouputil : require('./wsgrouputil.js');
  const P = typeof wbprofile !== 'undefined' ? wbprofile : typeof require === 'function' ? require('./profile.js') : null;
  // dashutil loads after this file in the page, so it is looked up when the epics are asked for
  const D = () => (typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js'));

  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const oneLine = s => str(s).replace(/\s+/g, ' ').trim();
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
  const base = p => str(p).replace(/\/+$/, '').split('/').pop();
  const MAX_ASK = 280;

  // RANK orders the session states, the ones waiting on you first; '' is a workspace with no session.
  const RANK = { waiting: 0, turn: 1, working: 2, starting: 3, exited: 4, idle: 5, '': 6 };
  const WORDS = { waiting: 'Waiting for you', turn: 'Your turn', working: 'Working', starting: 'Starting', exited: 'Exited', idle: 'Idle', '': 'No session' };

  // FILTERS are the Grid's status filters: which session states each keeps.
  const FILTERS = [
    { id: 'all', name: 'All', keeps: () => true },
    { id: 'you', name: 'Needs you', keeps: s => s === 'waiting' || s === 'turn' },
    { id: 'working', name: 'Working', keeps: s => s === 'working' || s === 'starting' },
    { id: 'idle', name: 'Idle', keeps: s => s === 'idle' || s === 'exited' || s === '' },
  ];

  const LANES = { todo: 'To Do', 'in-progress': 'In Progress', 'awaiting-review': 'Awaiting Review', 'in-review': 'In Review', parked: 'Parked', staging: 'Staging', done: 'Done' };
  function laneName(col) {
    if (!col) return '';
    // the workflow's name for the lane, else the status's own label (statusLabel answers an unknown
    // one, a column such as in-progress, as it is)
    try { const s = P && P.statusLabel(col), n = P && (P.laneName(col) || (s !== col ? s : '')); if (n) return n; } catch { /* no profile yet */ }
    return LANES[col] || col;
  }

  const KINDS = { ticket: 'Ticket', nt: 'No ticket', task: 'Task', pr: 'PR', review: 'Review', main: 'Main', project: 'Folder' };

  // SCOPES are the tabs heading the Tree and the Grid: the work (every workspace but the review
  // spaces), the review spaces, or both.
  const SCOPES = [
    { id: 'work', name: 'Work', tip: 'Every workspace but the review spaces' },
    { id: 'reviews', name: 'Reviews', tip: 'The review spaces, by their PRs\' author' },
    { id: 'all', name: 'All', tip: 'The work, then the review spaces by author' },
  ];
  const SCOPE_DEFAULT = 'all';
  const scopeOf = v => (SCOPES.some(x => x.id === v) ? v : SCOPE_DEFAULT);

  // byScope splits cards into the work's and the review spaces' that tab scope shows: {work, reviews},
  // each in the order given, empty for the part the tab leaves out.
  function byScope(cs, scope) {
    const at = scopeOf(scope), all = list(cs);
    return {
      work: at === 'reviews' ? [] : all.filter(c => c.kind !== 'review'),
      reviews: at === 'work' ? [] : all.filter(c => c.kind === 'review'),
    };
  }

  // scopeCounts is how many of cards each tab shows: {work, reviews, all}.
  function scopeCounts(cs) {
    const reviews = list(cs).filter(c => c.kind === 'review').length;
    return { work: list(cs).length - reviews, reviews, all: list(cs).length };
  }

  // reviewAuthor is the author a review space goes under, from its PRs ({author, authorName}): the
  // one of most of them, a tie going to whoever's PR comes first; null when none names one.
  // {login, name}, name the display name a PR of theirs gave, else the login.
  function reviewAuthor(prs) {
    const by = new Map();
    for (const pr of list(prs)) {
      const login = oneLine(pr && pr.author);
      if (!login) continue;
      const k = login.toLowerCase(), a = by.get(k) || { login, name: '', n: 0 };
      a.n++;
      a.name = a.name || oneLine(pr.authorName);
      by.set(k, a);
    }
    let top = null;
    for (const a of by.values()) if (!top || a.n > top.n) top = a;
    return top && { login: top.login, name: top.name || top.login };
  }

  const when = v => {
    if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
    const t = Date.parse(str(v));
    return Number.isNaN(t) ? 0 : t;
  };

  // ago is how long ago a time was, in a word: now, 5m, 3h, 2d, 4w; '' for no time.
  function ago(ms, now) {
    if (!ms) return '';
    const s = Math.max(0, (now - ms) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h';
    if (s < 86400 * 14) return Math.floor(s / 86400) + 'd';
    return Math.floor(s / (86400 * 7)) + 'w';
  }

  // sessionTime is when a session last did something.
  const sessionTime = s => Math.max(when(s.lastActive), when(s.since), when(s.transcript && s.transcript.mtime), when(s.tmux && s.tmux.activity));

  // askOf is what was asked of a workspace, and where that came from: its ticket's title, its task's,
  // its ask space's, else the title of the conversation of its most telling Claude session, else
  // that session's last prompt.
  function askOf({ ticket, task, mark, sessions }) {
    if (ticket && oneLine(ticket.title)) return { text: oneLine(ticket.title), from: 'ticket' };
    if (oneLine(task)) return { text: oneLine(task), from: 'task' };
    if (mark) {
      if (oneLine(mark.title)) return { text: oneLine(mark.title), from: 'ask' };
      const repos = list(mark.repos).concat(list(mark.trees).map(t => t && t.name)).filter(Boolean);
      if (mark.kind === 'main') return { text: repos.length ? `The latest main of ${repos.join(', ')}` : 'The latest main', from: 'ask' };
    }
    for (const field of ['title', 'lastPrompt']) {
      for (const s of sessions) {
        const v = oneLine(s.transcript && s.transcript[field]);
        if (v) return { text: clip(v, MAX_ASK), from: field === 'title' ? 'session' : 'prompt' };
      }
    }
    return { text: '', from: '' };
  }

  // prsOf counts a ticket's pull requests: {n, merged, open, failing}.
  function prsOf(ticket) {
    const prs = list(ticket && ticket.repos).map(r => r && r.pr).filter(Boolean);
    return { n: prs.length, merged: prs.filter(p => p.state === 'MERGED' || p.mergedAt).length, open: prs.filter(p => !p.state || p.state === 'OPEN').length, failing: prs.filter(p => /fail|error/i.test(str(p.ci))).length };
  }

  function kindOf(key, task, mark) {
    if (mark) return ['pr', 'review', 'main'].includes(mark.kind) ? mark.kind : 'pr';
    if (task != null) return 'task';
    if (key) return W.isNoTicketKey(key) ? 'nt' : 'ticket';
    return 'project';
  }

  // cards is a card per workspace: each project (a ticket's stack groups fold into its space) and
  // each tab still waiting on its ticket session. ctx: {projects, tabs (CB.ws.list()), dash (the
  // dashboard's data), tasks and asks (Maps of path to the task's title and to the ask space's
  // mark), counts (Map of path to changed files), groups, now, open}. With open, only the workspaces
  // with a tab: the open ones, those waiting on their ticket session, and those gone (state 'gone'),
  // which only closing takes away.
  function cards(ctx) {
    const c = ctx || {};
    const dash = c.dash || null, now = c.now || Date.now();
    const tasks = c.tasks || new Map(), asks = c.asks || new Map(), counts = c.counts || new Map();
    const tabs = new Map(list(c.tabs).filter(t => t && t.path).map(t => [t.path, t]));
    const projects = list(c.projects).filter(p => p && typeof p.path === 'string' && p.path.startsWith('/') && !(p.stack && p.stack.parent) && (!c.open || tabs.has(p.path)));
    const tickets = new Map(list(dash && dash.tickets).filter(t => t && t.key).map(t => [t.key, t]));
    const spaceKeys = new Map(list(dash && dash.spaces).filter(s => s && s.path && s.key).map(s => [s.path, s.key]));
    const seen = new Set(), out = [];
    const add = (path, { pid = null, name = '', key = '', state = 'open' }) => {
      if (seen.has(path)) return;
      seen.add(path);
      const mark = asks.get(path) || null, task = tasks.has(path) ? tasks.get(path) : null;
      key = key || (mark && mark.kind === 'review' ? str(mark.key) : '') || spaceKeys.get(path) || W.spaceKey(path) || '';
      const ticket = key ? tickets.get(key) || null : null;
      const paths = [path, ...W.stackGroups(c.projects, path).map(p => p.path)];
      const sessions = paths.flatMap(p => W.sessionsOf(dash, { path: p, key }));
      const uniq = [...new Map(sessions.map((s, i) => [s.id || (s.tmux && s.tmux.session) || 'n' + i, s])).values()];
      const ranked = uniq.map(s => ({ s, st: dotState(s) })).sort((a, b) => RANK[a.st] - RANK[b.st] || sessionTime(b.s) - sessionTime(a.s));
      const status = ranked.length ? ranked[0].st : '';
      const top = ranked.length ? ranked[0].s : null;
      const ask = askOf({ ticket, task, mark, sessions: ranked.map(r => r.s).filter(isClaude) });
      const activity = Math.max(when(ticket && ticket.lastActivity), ...uniq.map(sessionTime), 0);
      const group = G.groupOf(c.groups, path);
      out.push({
        path, pid, key, name: name || key || base(path), state, kind: kindOf(key, task, mark),
        ask: ask.text, askFrom: ask.from,
        status, words: WORDS[status], detail: status === 'waiting' && top ? oneLine(top.detail || top.waitingFor) : '',
        sessions: uniq.length,
        lane: ticket ? str(ticket.column) : '', laneName: ticket ? laneName(ticket.column) : '',
        next: ticket ? oneLine(ticket.next) : '',
        prs: prsOf(ticket),
        changed: counts.has(path) ? counts.get(path) : null,
        activity, ago: ago(activity, now),
        group: group ? { id: group.id, name: group.name, color: group.color } : null,
        tab: tabs.has(path),
        type: ticket ? str(ticket.type) : '', parent: ticket && ticket.parent && ticket.parent.key ? ticket.parent : null,
        author: mark && mark.kind === 'review' ? reviewAuthor(mark.prs) : null,
      });
    };
    for (const p of projects) add(p.path, { pid: p.id, name: p.name, key: (tabs.get(p.path) || {}).key || '' });
    for (const t of tabs.values()) if (t.state === 'pending' || (c.open && t.state === 'gone')) add(t.path, { name: t.key || t.name, key: t.key || '', state: t.state });
    return out;
  }

  const isClaude = s => s.agent === 'claude' || (!s.agent && !!s.tmux && s.tmux.kind === 'claude');
  const dotState = s => {
    if (s.state !== 'idle' || !isClaude(s) || s.detail === 'interrupted') return s.state || '';
    return s.detail === 'background shell' ? 'working' : 'turn';
  };

  // sort puts the cards waiting on you first, then the busiest, each most recently active first.
  const sort = cs => [...list(cs)].sort((a, b) => RANK[a.status] - RANK[b.status] || b.activity - a.activity || a.name.localeCompare(b.name));

  // match reports whether a card matches the filter's words (all of them, anywhere in its key, name,
  // ask, group, lane, path, its Jira parent's and epic's key or summary, or a review space's author)
  // and its status filter.
  function match(card, text = '', filter = 'all') {
    const f = FILTERS.find(x => x.id === filter) || FILTERS[0];
    if (!f.keeps(card.status)) return false;
    const up = card.parent || {}, epic = up.epic || {};
    const by = card.author || {};
    const hay = [card.key, card.name, card.ask, card.group && card.group.name, card.laneName, card.path, KINDS[card.kind], up.key, up.summary, epic.key, epic.summary, by.login, by.name].join('\n').toLowerCase();
    return oneLine(text).toLowerCase().split(' ').filter(Boolean).every(w => hay.includes(w));
  }

  // counts is how many cards each status filter keeps, of those matching text.
  const tally = (cs, text = '') => Object.fromEntries(FILTERS.map(f => [f.id, list(cs).filter(c => match(c, text, f.id)).length]));

  // summary tells a set of cards' states in a few words: [{tone, text}], those needing you first.
  function summary(cs) {
    const n = keep => list(cs).filter(c => keep(c.status)).length;
    const you = n(s => s === 'waiting' || s === 'turn'), busy = n(s => s === 'working' || s === 'starting');
    const out = [];
    if (you) out.push({ tone: 'waiting', text: `${you} need${you === 1 ? 's' : ''} you` });
    if (busy) out.push({ tone: 'working', text: `${busy} working` });
    return out;
  }

  // sections are the Tree's: each group in order, its cards in the group's order, then Ungrouped,
  // its cards sorted. shut is the Set of section ids folded ('' for Ungrouped); while text filters,
  // only matching cards stay, a section keeping all of its own when its name matches, and every
  // section with a match shows unfolded. A group without cards still shows, unless text filters.
  function sections(cs, groups, shut = new Set(), text = '') {
    const words = oneLine(text).toLowerCase();
    const at = new Map(list(cs).map(c => [c.path, c]));
    const keep = (c, nameHit) => !words || nameHit || match(c, text);
    const out = [];
    for (const g of list(groups)) {
      const nameHit = !!words && words.split(' ').every(w => g.name.toLowerCase().includes(w));
      const mine = g.paths.map(p => at.get(p)).filter(Boolean);
      const shown = mine.filter(c => keep(c, nameHit));
      if (words && !shown.length && !nameHit) continue;
      out.push({ id: g.id, name: g.name, color: g.color, group: g, cards: shown, all: mine.length, shut: !words && shut.has(g.id), summary: summary(mine) });
    }
    const loose = sort(list(cs).filter(c => !G.groupOf(groups, c.path)));
    const shown = loose.filter(c => keep(c, false));
    if (shown.length || (!words && loose.length)) out.push({ id: '', name: 'Ungrouped', color: '', group: null, cards: shown, all: loose.length, shut: !words && shut.has(''), summary: summary(loose) });
    return out;
  }

  // The ids of the epic sections, kept among the folded ones beside the groups' ids: 'e:' and the
  // epic's key, NO_EPIC for the tickets of no epic, OTHER for the workspaces of no Jira ticket.
  const EPIC_SEC = 'e:', NO_EPIC = 'e:~none', OTHER = 'e:~other';
  const compareKeys = (a, b) => a.localeCompare(b, 'en', { numeric: true });

  // epicSections are the Tree's sections by Jira epic, from the dashboard's data (dash: each ticket's
  // parent and type, and the epics): a section per epic with an open workspace, by key, then No
  // epic, the tickets of none, then Other, the workspaces of no Jira ticket (no-ticket items, tasks,
  // ask spaces, folders). A ticket goes in its epic's section, its parent's or a sub-task's story's,
  // and an epic's own workspace in its section. In a section the cards are sorted, a sub-task's
  // right after its parent's card, indented (depth 1), else under its parent's head ({parent}, with
  // no card), placed where its first sub-task would be. Each section: {id, name, title (the epic's
  // summary), epic ({key, summary, status, url, color, progress}, null for No epic and Other),
  // cards (in the order shown), items ([{card, depth} | {parent, depth: 0}]), all, shut, summary}.
  // shut and text work as sections' do, an epic's key or summary matching keeping all its cards.
  // keepOrder keeps the cards in the order given, as the strip's tabs are, in place of sorting them.
  // rank is the epics' order the user dragged them into (section ids): those in it come first, in
  // its order, the others after by key.
  function epicSections(cs, dash, shut = new Set(), text = '', { keepOrder = false, rank = [] } = {}) {
    const du = D();
    const keys = du.epicKeys(dash), epics = new Map(list(dash && dash.epics).filter(e => e && e.key).map(e => [e.key, e]));
    const words = oneLine(text).toLowerCase().split(' ').filter(Boolean);
    const secs = new Map();
    const secOf = c => {
      if (c.kind !== 'ticket') return { id: OTHER };
      const e = du.epicOf(c, keys) || (du.isEpic({ key: c.key, type: c.type }, keys) ? { key: c.key, summary: c.ask } : null);
      return e ? { id: EPIC_SEC + e.key, key: e.key, summary: e.summary } : { id: NO_EPIC };
    };
    for (const c of keepOrder ? list(cs) : sort(cs)) {
      const at = secOf(c);
      if (!secs.has(at.id)) {
        const e = at.key ? epics.get(at.key) || {} : null;
        secs.set(at.id, {
          id: at.id, name: at.key || (at.id === NO_EPIC ? 'No epic' : 'Other'), title: e ? oneLine(e.summary || at.summary) : '',
          epic: e ? { key: at.key, summary: oneLine(e.summary || at.summary), status: str(e.status), url: str(e.url), color: du.tint(at.key), progress: du.epicProgress(e) } : null,
          mine: [],
        });
      }
      secs.get(at.id).mine.push(c);
    }
    const at = new Map(list(rank).map((id, i) => [id, i])), ranked = id => (at.has(id) ? at.get(id) : at.size);
    const order = (a, b) => (a.epic ? 0 : a.id === NO_EPIC ? 1 : 2) - (b.epic ? 0 : b.id === NO_EPIC ? 1 : 2) || ranked(a.id) - ranked(b.id) || compareKeys(a.name, b.name);
    const out = [];
    for (const s of [...secs.values()].sort(order)) {
      const nameHit = !!words.length && !!s.epic && words.every(w => `${s.epic.key}\n${s.epic.summary}`.toLowerCase().includes(w));
      const shown = s.mine.filter(c => !words.length || nameHit || match(c, text));
      if (words.length && !shown.length) continue;
      const items = nest(shown, keys);
      out.push({ id: s.id, name: s.name, title: s.title, epic: s.epic, cards: items.filter(i => i.card).map(i => i.card), items,
        all: s.mine.length, shut: !words.length && shut.has(s.id), summary: summary(s.mine) });
    }
    return out;
  }

  // The ids of the author sections, kept among the folded ones beside the groups' and the epics':
  // 'a:' and the login in lower case, NO_AUTHOR for the review spaces whose PRs name none.
  const AUTHOR_SEC = 'a:', NO_AUTHOR = 'a:~none';

  // authorSections are the review spaces' sections, by the author of their PRs (each card's author,
  // reviewAuthor): a section per author, by name, then Unknown author. Each: {id, name, title (the
  // login, beside a name that is not it), author ({login, name}, null for Unknown author), cards
  // (sorted), items ([{card, depth: 0}]), all, shut, summary}. shut and text work as sections' do,
  // an author's login or name matching keeping all of their cards.
  function authorSections(cs, shut = new Set(), text = '') {
    const words = oneLine(text).toLowerCase().split(' ').filter(Boolean);
    const secs = new Map();
    for (const c of sort(cs)) {
      const a = c.author && c.author.login ? c.author : null, id = a ? AUTHOR_SEC + a.login.toLowerCase() : NO_AUTHOR;
      if (!secs.has(id)) secs.set(id, { id, name: a ? a.name || a.login : 'Unknown author', title: a && a.name && a.name !== a.login ? a.login : '', author: a, mine: [] });
      secs.get(id).mine.push(c);
    }
    const order = (x, y) => (x.author ? 0 : 1) - (y.author ? 0 : 1) || x.name.localeCompare(y.name, 'en', { sensitivity: 'base' }) || x.id.localeCompare(y.id);
    const out = [];
    for (const s of [...secs.values()].sort(order)) {
      const nameHit = !!words.length && !!s.author && words.every(w => `${s.author.login}\n${s.author.name}`.toLowerCase().includes(w));
      const shown = s.mine.filter(c => !words.length || nameHit || match(c, text));
      if (words.length && !shown.length) continue;
      out.push({ id: s.id, name: s.name, title: s.title, author: s.author, cards: shown, items: shown.map(card => ({ card, depth: 0 })),
        all: s.mine.length, shut: !words.length && shut.has(s.id), summary: summary(s.mine) });
    }
    return out;
  }

  // rankAfterMove is the epics' order (rank) once epic section id moves to index among the others
  // shown (shown: their ids in the order they show): the ones shown in their new order, then those
  // the rank held that are not shown now (no open workspace), so they keep a place to come back to.
  function rankAfterMove(rank, shown, id, index) {
    const rest = list(shown).filter(x => x !== id);
    rest.splice(Math.max(0, Math.min(rest.length, index)), 0, id);
    return [...rest, ...list(rank).filter(x => typeof x === 'string' && !rest.includes(x))].slice(0, 200);
  }

  // nest orders a section's sorted cards as the Tree shows them: a sub-task (a card whose parent is
  // no epic) after its parent's card, else under a head of its parent, at its first sub-task's place.
  function nest(cs, keys) {
    const du = D(), byKey = new Map(cs.map(c => [c.key, c]));
    const under = new Map(), top = [];
    for (const c of cs) {
      const p = c.parent;
      const sub = p && p.key && p.key !== c.key && !du.isEpic(p, keys);
      if (!sub) { top.push(c); continue; }
      if (!under.has(p.key)) {
        under.set(p.key, []);
        if (!byKey.has(p.key)) top.push({ head: p });
      }
      under.get(p.key).push(c);
    }
    const out = [];
    for (const t of top) {
      const k = t.head ? t.head.key : t.key;
      out.push(t.head ? { parent: { key: k, summary: oneLine(t.head.summary), type: str(t.head.type) }, depth: 0 } : { card: t, depth: 0 });
      for (const c of under.get(k) || []) out.push({ card: c, depth: 1 });
    }
    return out;
  }

  return { RANK, WORDS, FILTERS, KINDS, SCOPES, SCOPE_DEFAULT, ago, laneName, askOf, cards, sort, match, tally, summary, sections, epicSections, rankAfterMove,
    scopeOf, byScope, scopeCounts, reviewAuthor, authorSections, NO_EPIC, OTHER, NO_AUTHOR };
})();

if (typeof module !== 'undefined') module.exports = overviewutil;
