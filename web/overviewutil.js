'use strict';
// overviewutil.js: pure helpers of the workspace overview (overview.js), the Grid and the Tree the
// strip's first two tabs show: a card per workspace (cards), telling what was asked of it and where
// it is at, their order (sort), the filters (match, FILTERS) and the Tree's sections (sections). No
// DOM, so the node tests load it; the browser sees it as the global overviewutil.

const overviewutil = (() => {
  const W = typeof wbutil !== 'undefined' ? wbutil : require('./wbutil.js');
  const G = typeof wsgrouputil !== 'undefined' ? wsgrouputil : require('./wsgrouputil.js');
  const P = typeof wbprofile !== 'undefined' ? wbprofile : typeof require === 'function' ? require('./profile.js') : null;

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
      });
    };
    for (const p of projects) add(p.path, { pid: p.id, name: p.name, key: (tabs.get(p.path) || {}).key || '' });
    for (const t of tabs.values()) if (t.state === 'pending' || (c.open && t.state === 'gone')) add(t.path, { name: t.key || t.name, key: t.key || '', state: t.state });
    return out;
  }

  const isClaude = s => s.agent === 'claude' || (!s.agent && !!s.tmux && s.tmux.kind === 'claude');
  const dotState = s => (s.state === 'idle' && isClaude(s) && s.detail !== 'interrupted' ? 'turn' : s.state || '');

  // sort puts the cards waiting on you first, then the busiest, each most recently active first.
  const sort = cs => [...list(cs)].sort((a, b) => RANK[a.status] - RANK[b.status] || b.activity - a.activity || a.name.localeCompare(b.name));

  // match reports whether a card matches the filter's words (all of them, anywhere in its key, name,
  // ask, group, lane or path) and its status filter.
  function match(card, text = '', filter = 'all') {
    const f = FILTERS.find(x => x.id === filter) || FILTERS[0];
    if (!f.keeps(card.status)) return false;
    const hay = [card.key, card.name, card.ask, card.group && card.group.name, card.laneName, card.path, KINDS[card.kind]].join('\n').toLowerCase();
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

  return { RANK, WORDS, FILTERS, KINDS, ago, laneName, askOf, cards, sort, match, tally, summary, sections };
})();

if (typeof module !== 'undefined') module.exports = overviewutil;
