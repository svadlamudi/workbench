'use strict';
// overviewutil.js: pure helpers of the workspace overview (overview.js), the Grid and the Tree the
// strip's first two tabs show: a card per workspace (cards), telling what was asked of it and where
// it is at, their order (sort), the filter's words (match) and the Tree's sections, by the user's
// groups (sections) or by Jira epic (epicSections), and the review spaces' by their PRs' author
// (authorSections), which the tabs Work, Reviews and All (SCOPES, byScope) show apart or together.
// No DOM, so the node tests load it; the browser sees it as the global overviewutil.

const overviewutil = (() => {
  const W = typeof wbutil !== 'undefined' ? wbutil : require('./wbutil.js');
  const G = typeof wsgrouputil !== 'undefined' ? wsgrouputil : require('./wsgrouputil.js');
  const P = typeof wbprofile !== 'undefined' ? wbprofile : typeof require === 'function' ? require('./profile.js') : null;
  // dashutil loads after this file in the page, so it is looked up when the epics are asked for
  const D = () => (typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js'));
  // steputil loads after this file too: the chips' words are read from it when drawn
  const S = () => (typeof steputil !== 'undefined' ? steputil : require('./steputil.js'));

  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const oneLine = s => str(s).replace(/\s+/g, ' ').trim();
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
  const base = p => str(p).replace(/\/+$/, '').split('/').pop();
  const MAX_ASK = 280;

  // WORDS are a card's leading session state in words, as every other surface says them (a session
  // waiting on you "Asks you", dashutil.stateLabel); '' is a workspace with no session.
  const WORDS = { waiting: 'Asks you', turn: 'Your turn', working: 'Working', starting: 'Starting', exited: 'Exited', idle: 'Idle', '': 'No session' };

  const CHIP_ALIASES = { waiting: 'blocked' };
  // chipId is a chip's id as MAP_CHIPS names it ('waiting' is Blocked), 'all' for none
  const chipId = id => (MAP_CHIPS.some(x => x.id === id) ? id : CHIP_ALIASES[id] || 'all');

  // treeChips is the Tree's one filter row, the Map's chips (MAP_CHIPS, a chip a bucket, so they add
  // up to the workspaces listed): a chip per bucket, then Reviews. A chip with none stands at 0, off
  // (off: why), but the one picked (w127d2). No chip on shows every workspace, so there is no All chip
  // and no second count of them. counts: {you, agents, …}, by chip id.
  const REVIEWS_CHIP = 'reviews';
  // loose: the asks of no workspace, which You counts too, as Home's You does (homeutil.outsideOf).
  function treeChips(counts, chip, { reviews = 0, scope = 'all', withReviews = true, loose = 0 } = {}) {
    const at = chipId(chip), n = { ...(counts || {}) }, more = Math.max(0, +loose || 0);
    if (more) n.you = (+n.you || 0) + more;
    const tipOf = f => (f.id === 'you' && more ? `${f.tip}; ${more} of them ${more === 1 ? 'an ask' : 'asks'} of no workspace, in ⌘J` : f.tip);
    const offOf = f => (n[f.id] > 0 || f.id === at ? '' : f.id === 'you' ? 'No workspace waits on you right now' : `No workspace is ${f.name.toLowerCase()} right now`);
    const out = counts ? MAP_CHIPS.map(f => ({ id: f.id, name: f.name, tip: offOf(f) || tipOf(f), n: +n[f.id] || 0, on: f.id === at, off: offOf(f) })) : [];
    const noReviews = reviews > 0 || scope === 'reviews' ? '' : 'No review spaces';
    if (withReviews && counts) out.push({ id: REVIEWS_CHIP, name: 'Reviews', tip: noReviews || 'Only the review spaces, by their PRs\' author', n: +reviews || 0, on: scope === 'reviews', off: noReviews });
    return out;
  }

  // MAP_CHIPS are the who-acts chips of the Map, the Cards and the Tree: a chip a place
  // (steputil.placeOf), so each workspace is under one chip and the chips add up to all of them: a
  // stopped agent with an ask open is Stopped, not You as well; a finished one Done; Parked only the
  // ones you parked; Quiet the ones resting on their own. Each chip's word is steputil.bucketWord's
  // short word for its place. None on shows every workspace, so there is no All chip beside the All tab.
  const placeChip = (id, place, tip) => ({ id, bucket: place, tip, get name() { return S().bucketWord(place, true); } });
  const MAP_CHIPS = [
    placeChip('you', 'you', 'Waiting on you: an ask, your turn, or blocked on you'),
    placeChip('stopped', 'stopped', 'The agent stopped: nothing moves until you resume it'),
    placeChip('agents', 'working', 'An agent is working'),
    placeChip('blocked', 'waiting', 'Blocked on others: a teammate, CI, a queue'),
    placeChip('idle', 'idle', 'Nothing running and nothing asked'),
    placeChip('done', 'done', 'Merged or approved: nothing left but to clean up'),
    placeChip('parked', 'parked', 'Parked by you: nothing runs until you take it up again'),
    placeChip('quiet', 'quiet', 'Nothing of it moved for over a week, and it waits on no one'),
  ];
  // mapChipOf is the chip a workspace of place p is under; keepsMap whether chip (none: '' or 'all')
  // keeps it
  const mapChipOf = b => (MAP_CHIPS.find(c => c.bucket === b) || MAP_CHIPS.find(c => c.id === 'idle')).id;
  const keepsMap = (chip, b) => chipId(chip) === 'all' || (!!b && mapChipOf(b) === chipId(chip));
  // mapChips are the chips over the workspaces' places, each {id, name, tip, n, on, off}: a chip for
  // each place, as the Tree's row, the ones with none off but the one on
  const chipCounts = places => { const n = {}; for (const p of list(places)) { const id = mapChipOf(p); n[id] = (n[id] || 0) + 1; } return n; };
  const mapChips = (places, on) => treeChips(chipCounts(places), on, { withReviews: false });

  // countedPlace is the place card c counts under by the one count of the workspaces by state
  // (homeutil.placesOf: at), '' where it counts nowhere (the main folder, a review space nothing asks
  // of), so no chip keeps it; under the Reviews tab, where Home counts none, a review space's own
  // place (placeOf(c)).
  const countedPlace = (at, c, scope, placeOf) => (scopeOf(scope) === 'reviews' ? placeOf(c) : (at && at.of && at.of.get(c.path)) || '');
  // countedChips are a chip row's counts by chip id, {counts, loose}, from that one count, so the
  // Tree's and the Map's agree with Home's bar: under All with nothing narrowed, Home's own numbers
  // (at.n), the asks of no workspace apart (loose, which treeChips adds to You); else each card
  // listed under the place it counts under (countedPlace).
  function countedChips(at, cards, { scope = SCOPE_DEFAULT, narrowed = false, placeOf = () => 'idle' } = {}) {
    if (scopeOf(scope) === 'all' && !narrowed) {
      const counts = {};
      for (const [place, k] of Object.entries((at && at.n) || {})) { const id = mapChipOf(place); counts[id] = (counts[id] || 0) + k - (place === 'you' ? +at.loose || 0 : 0); }
      return { counts, loose: +(at && at.loose) || 0 };
    }
    return { counts: chipCounts(list(cards).map(c => countedPlace(at, c, scope, placeOf)).filter(Boolean)), loose: 0 };
  }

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
  // mark), counts (Map of path to changed files), groups, open}. With open, only the workspaces
  // with a tab: the open ones, those waiting on their ticket session, and those gone (state 'gone'),
  // which only closing takes away.
  function cards(ctx) {
    const c = ctx || {};
    const dash = c.dash || null;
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
      // the status is its agents' (D40): a plain shell, however busy, never counts for the state
      const ranked = uniq.filter(W.isAgent).map(s => ({ s, st: dotState(s) })).sort((a, b) => D().leadRank(a.st) - D().leadRank(b.st) || sessionTime(b.s) - sessionTime(a.s));
      const status = ranked.length ? ranked[0].st : uniq.length ? 'idle' : '';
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
        activity,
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
    return /^background[ :]/.test(String(s.detail || '')) ? 'working' : 'turn'; // a turn that left background work (dashutil.displayState)
  };

  // sort orders cards by place (placeOf, a card's steputil.placeOf: the chips' order, You first), then
  // the most recently active, then by name; with no placeOf by activity and name alone.
  const PLACE_RANK = c => { const i = MAP_CHIPS.findIndex(x => x.bucket === c); return i < 0 ? MAP_CHIPS.length : i; };
  const sort = (cs, placeOf) => [...list(cs)].sort((a, b) => (placeOf ? PLACE_RANK(placeOf(a)) - PLACE_RANK(placeOf(b)) : 0) || b.activity - a.activity || a.name.localeCompare(b.name));

  // match reports whether a card matches the filter's words (all of them, anywhere in its key, name,
  // ask, group, lane, path, its Jira parent's and epic's key or summary, or a review space's author)
  function match(card, text = '') {
    const up = card.parent || {}, epic = up.epic || {};
    const by = card.author || {};
    const hay = [card.key, card.name, card.ask, card.group && card.group.name, card.laneName, card.path, KINDS[card.kind], up.key, up.summary, epic.key, epic.summary, by.login, by.name].join('\n').toLowerCase();
    return oneLine(text).toLowerCase().split(' ').filter(Boolean).every(w => hay.includes(w));
  }

  // summary tells a set of cards' states in a few words, by their places (placeOf, as the chips count
  // them): [{tone, text}], who needs you first ("2 need you" is the You chip's number of them), then
  // how many an agent works in; none with no placeOf.
  function summary(cs, placeOf) {
    const n = place => (placeOf ? list(cs).filter(c => placeOf(c) === place).length : 0);
    const you = n('you'), busy = n('working');
    const out = [];
    if (you) out.push({ tone: 'waiting', text: `${you} need${you === 1 ? 's' : ''} you` });
    if (busy) out.push({ tone: 'working', text: `${busy} working` });
    return out;
  }

  // sections are the Tree's: each group in order, its cards in the group's order, then Ungrouped,
  // its cards sorted. shut is the Set of section ids folded ('' for Ungrouped); while text filters,
  // only matching cards stay, a section keeping all of its own when its name matches, and every
  // section with a match shows unfolded. A group without cards still shows, unless text filters.
  // UNGROUPED is the one name of the section of the workspaces in no group of yours, wherever a
  // surface lists it (the rail, the Tree, the Grid).
  const UNGROUPED = 'Ungrouped';

  function sections(cs, groups, shut = new Set(), text = '', { placeOf } = {}) {
    const words = oneLine(text).toLowerCase();
    const at = new Map(list(cs).map(c => [c.path, c]));
    const keep = (c, nameHit) => !words || nameHit || match(c, text);
    const out = [];
    for (const g of list(groups)) {
      const nameHit = !!words && words.split(' ').every(w => g.name.toLowerCase().includes(w));
      const mine = g.paths.map(p => at.get(p)).filter(Boolean);
      const shown = mine.filter(c => keep(c, nameHit));
      if (words && !shown.length && !nameHit) continue;
      out.push({ id: g.id, name: g.name, color: g.color, group: g, cards: shown, all: mine.length, shut: !words && shut.has(g.id), summary: summary(mine, placeOf) });
    }
    const loose = sort(list(cs).filter(c => !G.groupOf(groups, c.path)), placeOf);
    const shown = loose.filter(c => keep(c, false));
    if (shown.length || (!words && loose.length)) out.push({ id: '', name: UNGROUPED, color: '', group: null, cards: shown, all: loose.length, shut: !words && shut.has(''), summary: summary(loose, placeOf) });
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
  function epicSections(cs, dash, shut = new Set(), text = '', { keepOrder = false, rank = [], placeOf } = {}) {
    const du = D();
    const keys = du.epicKeys(dash), epics = new Map(list(dash && dash.epics).filter(e => e && e.key).map(e => [e.key, e]));
    const words = oneLine(text).toLowerCase().split(' ').filter(Boolean);
    const secs = new Map();
    const secOf = c => {
      if (c.kind !== 'ticket') return { id: OTHER };
      const e = du.epicOf(c, keys) || (du.isEpic({ key: c.key, type: c.type }, keys) ? { key: c.key, summary: c.ask } : null);
      return e ? { id: EPIC_SEC + e.key, key: e.key, summary: e.summary } : { id: NO_EPIC };
    };
    for (const c of keepOrder ? list(cs) : sort(cs, placeOf)) {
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
        all: s.mine.length, shut: !words.length && shut.has(s.id), summary: summary(s.mine, placeOf) });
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
  function authorSections(cs, shut = new Set(), text = '', { placeOf } = {}) {
    const words = oneLine(text).toLowerCase().split(' ').filter(Boolean);
    const secs = new Map();
    for (const c of sort(cs, placeOf)) {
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
        all: s.mine.length, shut: !words.length && shut.has(s.id), summary: summary(s.mine, placeOf) });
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

  // ---- one list for the Tree, the rail, the map and the Cards (the inventory's items)

  const isOverviewCard = (c, path) => !!c && c.path === path && typeof c.words === 'string';

  // cardOfItem is the overview card of an inventory item: its own, else one made from the item (a
  // review request, a source's item), so the sections take every item alike.
  function cardOfItem(item) {
    const it = item || {};
    if (isOverviewCard(it.card, it.path)) return it.card;
    const activity = when(it.since);
    return {
      path: str(it.path), pid: it.pid == null ? null : it.pid, key: str(it.key), name: str(it.name) || str(it.key) || base(it.path), state: 'open',
      kind: it.kind === 'review-request' || it.kind === 'review' ? 'review' : str(it.kind) || 'project',
      ask: str(it.title), askFrom: '', status: '', words: '', detail: '', sessions: 0, lane: '', laneName: '', next: '',
      prs: { n: 0, merged: 0, open: 0, failing: 0 }, changed: null, activity,
      group: it.group ? { id: it.group.id, name: it.group.name, color: it.group.color } : null, tab: !!it.open,
      type: '', parent: (it.ticket && it.ticket.parent) || null, author: it.author && it.author.login ? it.author : null,
    };
  }

  // navCards are the cards of the inventory's items every nav surface lists: not archived, each
  // once; hidden and parked ones stay in (the Tree folds them into sections of their own).
  const navCards = items => list(items).filter(i => i && i.path && !i.archived).map(cardOfItem);
  // listedCards are the workspaces the Map, the Cards and the Tree list and count, one list for the
  // three so "All N" is one number: every item of the inventory but the hidden and archived ones, an
  // item with no card of its own (a review asked of you, no space yet) by a card made from it.
  const listedCards = items => navCards(list(items).filter(i => i && !i.hidden));

  const REVIEWS_SEC = '~reviews';

  // railGroups are the rail's groups of cards, the Tree's sections in the Tree's order under All
  // with nothing filtered: the user's groups then Ungrouped, or each epic then No epic and Other;
  // then the review spaces as one group, in their authors' order. Each: {id, kind ('group', 'epic',
  // 'loose' or 'reviews'), name, title, key, color, epic, pinned, cards}. With no group of yours the
  // loose section is the only one of its kind and needs no name (lone: the rail leaves its label out).
  function railGroups(cs, { by = 'groups', groups = [], dash = null, rank = [], placeOf } = {}) {
    const { work, reviews } = byScope(cs, 'all');
    const secs = by === 'epic' ? epicSections(work, dash, new Set(), '', { rank, placeOf }) : sections(work, groups, undefined, '', { placeOf });
    const lone = by !== 'epic' && !secs.some(s => s.group && s.cards.length);
    const out = secs.filter(s => s.cards.length).map(s => ({
      id: s.id, kind: s.epic ? 'epic' : s.group ? 'group' : 'loose', lone: lone && !s.group, name: s.name, title: str(s.title), key: s.epic ? s.epic.key : '',
      color: s.epic ? '' : str(s.color), epic: s.epic || null, pinned: !!(s.group && s.group.pinned), short: s.group ? str(s.group.short) : '', cards: s.cards,
    }));
    const rs = authorSections(reviews, undefined, '', { placeOf }).flatMap(s => s.cards);
    if (rs.length) out.push({ id: REVIEWS_SEC, kind: 'reviews', name: 'Reviews', title: '', key: '', color: '', epic: null, pinned: false, short: '', cards: rs });
    return out;
  }

  // treeOrder is the paths of the Tree's rows under scope, every section unfolded, nothing filtered;
  // placeOf orders them as the Tree draws them (sort).
  function treeOrder(cs, { by = 'groups', groups = [], dash = null, rank = [], scope = 'all', placeOf } = {}) {
    const { work, reviews } = byScope(cs, scope);
    const secs = by === 'epic' ? epicSections(work, dash, new Set(), '', { rank, placeOf }) : sections(work, groups, undefined, '', { placeOf });
    return [...secs, ...authorSections(reviews, undefined, '', { placeOf })].flatMap(s => s.cards.map(c => c.path));
  }

  // ---- the rail's labels

  const numberOf = key => (str(key).match(/(\d+)\s*$/) || [])[1] || '';
  const isShout = w => /^[A-Z0-9]{2,3}$/.test(w);

  // shortTitle is an epic's or a group's name short enough for a label: what follows its last
  // colon, without the leading all-capital tags ("Q3 MVP Checkout" reads "Checkout"), in its own
  // case.
  function shortTitle(title) {
    const tail = oneLine(str(title).split(':').pop());
    const words = tail.split(' ').filter(Boolean);
    let i = 0;
    while (i < words.length - 1 && isShout(words[i])) i++;
    return words.slice(i).join(' ');
  }

  const LABEL_CHAR = 5.1, LABEL_SLOT = 40, LABEL_PAD = 4;
  const SHORT_WORDS = { 'No epic': 'No epic', Reviews: 'Reviews', Other: 'Other' };

  // fitWords is as many whole words of text as fit in n characters; a first word too long is cut.
  function fitWords(text, n) {
    const words = oneLine(text).split(' ').filter(Boolean);
    let out = '';
    for (const w of words) {
      const next = out ? `${out} ${w}` : w;
      if (next.length > n) break;
      out = next;
    }
    return out || (words[0] || '').slice(0, Math.max(0, n));
  }

  // railLabel is the label beside a rail group of count avatars, which grows with the group:
  // {num, name, word, tip}. An epic shows its number alone (no project prefix) while the group is
  // one or two avatars tall, then as much of its short name as fits; a group of yours as much of
  // its name (or the short name you gave it); No epic, Other and Reviews their word. Ungrouped is
  // never called anything else: where the word does not fit the label is left out, and a lone
  // section (no group of yours) has none.
  function railLabel(group, count) {
    const g = group || {}, n = Math.max(1, +count || 1);
    const room = Math.floor((n * LABEL_SLOT - LABEL_PAD) / LABEL_CHAR);
    if (g.kind === 'epic') {
      const num = numberOf(g.key) || str(g.key), name = shortTitle(g.title);
      const tip = [g.key, g.title].filter(Boolean).join(' · ');
      if (n <= 2 || !name) return { num, name: '', word: false, tip };
      return { num, name: fitWords(name, Math.max(0, room - num.length - 3)), word: false, tip };
    }
    if (g.kind === 'group') {
      const full = str(g.short).trim() || shortTitle(g.name) || str(g.name);
      return { num: '', name: fitWords(full, room), word: false, tip: str(g.name) };
    }
    if (g.lone) return { num: '', name: '', word: true, tip: '' };
    const full = str(g.name), short = full === UNGROUPED ? '' : SHORT_WORDS[full] || full;
    const tip = full === UNGROUPED ? `${UNGROUPED}: in no group of yours` : full === 'Other' ? 'Other: workspaces of no ticket' : full === 'No epic' ? 'Tickets in no epic' : full;
    return { num: '', name: full.length <= room ? full : short.length <= room ? short : fitWords(short, room), word: true, tip };
  }

  // twoLineLabel is the two-line label over a rail group (the "Two-line" setting): the epic's number
  // over its short name, at most 11 characters; a word for the rest.
  function twoLineLabel(group) {
    const g = group || {};
    if (g.kind === 'epic') return { num: numberOf(g.key) || str(g.key), name: fitWords(shortTitle(g.title), 11), word: false, tip: [g.key, g.title].filter(Boolean).join(' · ') };
    if (g.kind === 'group') return { num: '', name: fitWords(str(g.short).trim() || shortTitle(g.name) || str(g.name), 11), word: false, tip: str(g.name) };
    return { num: '', name: g.lone ? '' : SHORT_WORDS[g.name] || str(g.name), word: true, tip: railLabel(g, 9).tip };
  }

  // SPINES are the per-epic colours of the Tree's epic heads (the rail's section line is one neutral
  // for every section, nav.css): an epic's is a neutral grey, so it never reads as a state; a group's
  // is the colour its user picked for it (shell.css's --grp-*).
  const SPINES = ['var(--g-5a)', 'var(--g-66)', 'var(--g-6b)', 'var(--g-72)', 'var(--g-77)', 'var(--g-7a)', 'var(--g-7e)', 'var(--g-8a)'];
  const GROUP_SPINES = { grey: 'var(--grp-grey)', blue: 'var(--grp-blue)', red: 'var(--grp-red)', yellow: 'var(--grp-yellow)', green: 'var(--grp-green)', pink: 'var(--grp-pink)', purple: 'var(--grp-purple)', cyan: 'var(--grp-cyan)' };
  function spineColor(group) {
    const g = group || {};
    if (g.kind === 'group') return GROUP_SPINES[g.color] || SPINES[0];
    if (g.kind !== 'epic') return '';
    let h = 0;
    for (const ch of str(g.key)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return SPINES[h % SPINES.length];
  }

  // MAP is the map's geometry in px: a tile, the gap between tiles, an area's padding inside its
  // border, its borders (the left one is the group's colour bar) and the tiles a row of a new area.
  const MAP = Object.freeze({ tileW: 190, tileH: 108, gap: 20, padX: 20, padTop: 24, padBottom: 20, borderL: 3, borderR: 1, borderY: 1, perRow: 3 });
  const mapFrameW = MAP.borderL + MAP.borderR + 2 * MAP.padX;

  // mapPerRow is how many tiles a row of an area w px wide holds, as its wrapping tiles lay out.
  const mapPerRow = w => Math.max(1, Math.floor((w - mapFrameW + MAP.gap) / (MAP.tileW + MAP.gap)));

  // mapAreaSize is the outer size of an area holding n tiles: MAP.perRow a row, or as many as fit a
  // width w the user gave it, every row inside its border. perRow is the tiles a row then holds.
  function mapAreaSize(n, w = 0) {
    const per = w ? mapPerRow(w) : MAP.perRow, count = Math.max(0, +n || 0);
    const cols = Math.max(1, Math.min(count, per)), rows = Math.max(1, Math.ceil(count / per));
    const fit = mapFrameW + cols * MAP.tileW + (cols - 1) * MAP.gap;
    return { w: Math.max(fit, w ? Math.round(w) : 0), h: 2 * MAP.borderY + MAP.padTop + MAP.padBottom + rows * MAP.tileH + (rows - 1) * MAP.gap, perRow: per };
  }

  // mapLayout gives each area ({id, n}) its rect on the map: the one kept (kept: id → {x, y, w, h}),
  // grown to hold its tiles, else the next place of a flow of `columns` columns (two at least), each
  // area as wide as MAP.perRow tiles, but for the biggest of those laid out, which spreads over the
  // columns no other area takes, so a wide window shows wide rows rather than an empty right side.
  // Given the canvas's width, a column is as wide as its widest area, the columns after the biggest
  // area's go to the right edge and it takes the room between, in whole tiles: a busy Ungrouped
  // fills the window beside a one-tile Parked. Where those columns would run past the canvas's right
  // edge, the smaller areas take a tile fewer a row, down to one, so every area still shows beside
  // the biggest; if even that runs past, it lays out in one column fewer, the smaller areas then
  // under the biggest.
  function mapLayout(areas, { kept = {}, columns = 2, pad = 20, colGap = 30, width = 0 } = {}) {
    const over = rects => rects.some(r => !kept[r.id] && r.rect.x + r.rect.w > width - pad);
    let out = null;
    for (let cols = Math.max(2, Math.floor(columns) || 2); cols >= 1; cols--) {
      for (let cap = MAP.perRow; cap >= (cols > 1 ? 1 : MAP.perRow); cap--) {
        out = flowLayout(areas, { kept, cols, cap, pad, colGap, width });
        if (!width || !over(out)) return out;
      }
    }
    return out;
  }

  // flowLayout is mapLayout's flow in cols columns, the areas but the biggest cap tiles a row at most.
  function flowLayout(areas, { kept, cols, cap, pad, colGap, width }) {
    const colW = mapAreaSize(MAP.perRow).w;
    const flowing = list(areas).filter(a => !kept[a.id]);
    const spare = Math.max(0, cols - flowing.length);
    const big = spare || width ? flowing.reduce((b, a) => (a.n > (b ? b.n : MAP.perRow) ? a : b), null) : null;
    const height = Array(cols).fill(0);
    const placed = list(areas).map(a => {
      const n = Math.max(0, +a.n || 0), k = kept[a.id];
      if (k) {
        const fit = mapAreaSize(n, +k.w || 0);
        return { a, kept: { x: +k.x || 0, y: +k.y || 0, w: fit.w, h: Math.max(+k.h || 0, fit.h) } };
      }
      let span = 1;
      if (a === big) while (span <= spare && mapPerRow(span * (colW + colGap) - colGap) < n) span++;
      const per = Math.min(Math.max(n, 1), mapPerRow(span * (colW + colGap) - colGap));
      const fit = a === big ? MAP.perRow : Math.min(Math.max(n, 1), cap);
      const size = span > 1 ? mapAreaSize(n, mapFrameW + per * MAP.tileW + (per - 1) * MAP.gap) : fit < MAP.perRow ? mapAreaSize(n, mapFrameW + fit * MAP.tileW + (fit - 1) * MAP.gap) : mapAreaSize(n);
      let c = 0, best = Infinity;
      for (let i = 0; i + span <= cols; i++) { const top = Math.max(...height.slice(i, i + span)); if (top < best) { best = top; c = i; } }
      for (let i = c; i < c + span; i++) height[i] = best + size.h + colGap;
      return { a, n, c, span, y: best, size };
    });
    const at = Array.from({ length: cols }, (_, i) => pad + i * (colW + colGap));
    const b = width && big ? placed.find(p => p.a === big) : null;
    if (b) {
      const colWidth = Array(cols).fill(0);
      for (const p of placed) if (!p.kept && p !== b) colWidth[p.c] = Math.max(colWidth[p.c], p.size.w);
      for (let i = 0; i < b.c; i++) at[i + 1] = at[i] + (colWidth[i] ? colWidth[i] + colGap : 0);
      let right = Math.max(0, width - pad);
      for (let i = cols - 1; i >= b.c + b.span; i--) if (colWidth[i]) right -= colWidth[i] + colGap;
      const room = Math.max(b.size.w, right - at[b.c]), per = Math.min(Math.max(b.n, 1), mapPerRow(room));
      const was = b.size.h;
      b.size = mapAreaSize(b.n, mapFrameW + per * MAP.tileW + (per - 1) * MAP.gap);
      for (const p of placed) if (!p.kept && p.y > b.y && p.c >= b.c && p.c < b.c + b.span) p.y -= was - b.size.h; // what was under it moves up the rows it lost
      for (let i = b.c + 1; i < b.c + b.span; i++) at[i] = at[b.c];
      let x = at[b.c] + Math.max(b.size.w, ...colWidth.slice(b.c, b.c + b.span)) + colGap;
      for (let i = b.c + b.span; i < cols; i++) { at[i] = x; if (colWidth[i]) x += colWidth[i] + colGap; }
    }
    return placed.map(p => ({ id: p.a.id, rect: p.kept || { x: at[p.c], y: pad + p.y, w: p.size.w, h: p.size.h } }));
  }

  // mapTileCenter is where tile i of an area at rect sits (its centre), for the minimap's dots.
  function mapTileCenter(rect, i) {
    const per = mapPerRow(rect.w), col = i % per, row = Math.floor(i / per);
    return { x: rect.x + MAP.borderL + MAP.padX + col * (MAP.tileW + MAP.gap) + MAP.tileW / 2, y: rect.y + MAP.borderY + MAP.padTop + row * (MAP.tileH + MAP.gap) + MAP.tileH / 2 };
  }

  // mapFits says whether everything on the map (bounds b, world units) shows in a w × h canvas at
  // view {x, y, z}: then the minimap has nothing to add.
  const mapFits = (b, view, w, h) => !!b && b.x * view.z + view.x >= 0 && b.y * view.z + view.y >= 0
    && (b.x + b.w) * view.z + view.x <= w && (b.y + b.h) * view.z + view.y <= h;

  // stageBar is a ticket's stage as the map's tile draws it: a segment a step, done, cur or todo,
  // and the words for its tooltip; null without two steps or more to draw.
  function stageBar(stage) {
    const steps = list(stage && stage.steps);
    if (steps.length < 2) return null;
    const at = steps.findIndex(s => s && s.cur), done = steps.every(s => s && s.done);
    const cur = at >= 0 ? steps[at] : null;
    return {
      segs: steps.map(s => (s && s.cur ? 'cur' : s && s.done ? 'done' : 'todo')),
      tip: done ? `Done: all ${steps.length} steps` : cur ? `${str(cur.label)}: step ${at + 1} of ${steps.length}` : `${steps.length} steps`,
    };
  }

  // nextLine is a card's Next text when it adds to the words the card already shows (its state, its
  // step, its lane, its stage): '' for "Next Done" under Done or "Reply to the session" beside Reply.
  const plainWords = t => str(t).toLowerCase().replace(/^next:?\s*/, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  function nextLine(next, shown) {
    const n = plainWords(next);
    if (!n) return '';
    const said = list(shown).map(plainWords).filter(Boolean);
    return said.some(w => n === w || n.startsWith(w + ' ') || w.startsWith(n + ' ')) ? '' : str(next).trim();
  }

  return { MAP_CHIPS, mapChipOf, keepsMap, mapChips, WORDS, REVIEWS_CHIP, treeChips, chipCounts, countedPlace, countedChips, chipId, KINDS, cardOfItem, navCards, listedCards, railGroups, treeOrder, REVIEWS_SEC, UNGROUPED, numberOf, shortTitle, railLabel, twoLineLabel, spineColor, SPINES, SCOPES, SCOPE_DEFAULT, laneName, askOf, cards, sort, match, summary, sections, epicSections, rankAfterMove,
    scopeOf, byScope, scopeCounts, reviewAuthor, authorSections, NO_EPIC, OTHER, NO_AUTHOR, MAP, mapPerRow, mapAreaSize, mapLayout, mapTileCenter, mapFits, stageBar, nextLine };
})();

if (typeof module !== 'undefined') module.exports = overviewutil;
