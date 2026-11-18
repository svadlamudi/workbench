'use strict';
// reviewboardutil.js: pure helpers of the Board's Review mode (reviewboard.js), the pull requests you
// review in lanes, as GET /api/prs/reviews answers them and GET /api/askspaces lists the spaces that
// hold them: the Board's mode as the store keeps it (modeOf), the review and PR spaces and which of
// them holds a PR or a group (spacesOf, heldBy, holderOf), the lane a PR stands in (prLane) and
// whether it is on the board at all through the bar's filters (shownBy, onBoard), the cards in their
// lanes (boardOf) with the merged PRs of their tickets and the PRs gone from the list that a space
// holds (extraAsk, what GET /api/prs/reviews/extra is asked after), a ticket's or a parent's, and in rows by epic or team (rowsOf), what the team chips count (chipCounts) and the bar says of what the filters hide
// (narrowed, hiddenCount), what Keep on review board, Remove from review board and Restore keep
// (track, untrack, removal, restore, pruneTracked, trackState), and the words of a card (mergedText,
// spaceTip, linksText). No DOM or reviewboard.js state, so the node tests load
// it; the browser sees it as the global reviewboardutil.

const reviewboardutil = (() => {
  const ru = typeof reviewsutil !== 'undefined' ? reviewsutil : require('./reviewsutil.js');
  // The Board's two modes: the implementation board of your tickets, and the review board.
  const IMPLEMENTATION = 'implementation', REVIEW = 'review';
  const MODES = [IMPLEMENTATION, REVIEW];
  const MERGED_DAYS = 14; // the merged lane shows the PRs merged this recently, as the server reads them
  // LANES are the review board's lanes, left to right, each with what it says while it holds no card.
  const LANES = [
    { id: 'toreview', name: 'To review', hint: 'Nothing waits for a first look.' },
    { id: 'reviewing', name: 'Reviewing', hint: 'No review workspace holds a PR. Open review workspace on a card starts one.' },
    { id: 'rereview', name: 'Re-review', hint: 'Nothing changed since your reviews.' },
    { id: 'waiting', name: 'Waiting on author', hint: 'No author owes you an answer.' },
    { id: 'approved', name: 'Approved', hint: 'Nothing you approved is still open.' },
    { id: 'merged', name: 'Merged', hint: `Nothing you reviewed merged in the last ${MERGED_DAYS} days.` },
  ];
  // PRECEDENCE is the order in which a group's open PRs pick its lane: the first lane any of them is in.
  const PRECEDENCE = ['rereview', 'reviewing', 'toreview', 'waiting', 'approved'];
  // SECTIONS are the server's sections (reviewlist.go) whose PRs the board shows as they are: those
  // that ask your review, your team's, and those you reviewed. Your PRs are implementation work, and
  // the other teams' show as their team chip is pressed.
  const SECTIONS = ['needs', 'team', 'waiting', 'approved'];
  const SPACE_KINDS = ['review', 'pr'];

  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const at = t => { const n = Date.parse(t); return Number.isNaN(n) ? 0 : n; };
  const normURL = u => str(u).trim().replace(/\/+$/, '').toLowerCase();
  const upper = k => str(k).trim().toUpperCase();
  const mergedAt = pr => str(pr.merged) || str(pr.closed) || str(pr.updated);

  // modeOf is the Board's mode as the store kept it (board.mode): Review only with GitHub on, which
  // the review board reads, else Implementation.
  const modeOf = (stored, github) => (github && stored === REVIEW ? REVIEW : IMPLEMENTATION);

  // spacesOf are the review and PR spaces of GET /api/askspaces: {path, kind, key, urls}, urls the
  // pull requests each holds, normalized; the main space holds none and is left out.
  function spacesOf(marks) {
    return list(marks).filter(m => m && SPACE_KINDS.includes(m.kind) && m.path).map(m => ({
      path: str(m.path), kind: m.kind, key: m.kind === 'review' ? upper(m.key) : '',
      urls: new Set((m.kind === 'pr' ? [m.url] : list(m.prs).map(p => p && p.url)).map(normURL).filter(Boolean)),
    }));
  }

  // heldBy reports whether a space holds a PR: one holding its URL, or the review space of its ticket.
  const heldBy = (pr, spaces) => list(spaces).some(s => s.urls.has(normURL(pr.url)) || (s.kind === 'review' && !!pr.key && s.key === upper(pr.key)));

  // holderOf is the space a group's Open shows: its ticket's review space, else a review space
  // holding one of its PRs, else a PR space holding one; null for none.
  function holderOf(group, spaces) {
    const ss = list(spaces), urls = list(group.prs).map(p => normURL(p.url)), key = upper(group.key);
    const holds = s => urls.some(u => s.urls.has(u));
    return ss.find(s => s.kind === 'review' && key && s.key === key) || ss.find(s => s.kind === 'review' && holds(s)) || ss.find(s => s.kind === 'pr' && holds(s)) || null;
  }

  // prLane is the lane of an open PR: Re-review once you reviewed it and it was pushed to or your
  // review asked for again since; else Waiting on author or Approved as its section says; else
  // Reviewing while a space holds it; else To review.
  function prLane(pr, held) {
    if (pr.myReview && (pr.pushedSinceMyReview || pr.reRequested)) return 'rereview';
    if (pr.section === 'waiting') return 'waiting';
    if (pr.section === 'approved') return 'approved';
    return held ? 'reviewing' : 'toreview';
  }

  // shownBy says why an open PR is on the board, '' when it is not: its section (or your review of
  // it, which a push moves out of Waiting on author into another team's section), a space holding it,
  // your keeping it there, or its team's chip pressed ('team'). The bar's filters (prefs, as
  // reviewsutil.prefsOf keeps them) decide first: the teams the chips pick, those of yours (the
  // sections asking or reviewed by you, held or kept) passing while your team's chip is; the search
  // box; CI; and drafts, which show only with Drafts on, or asking your review, held or kept. Your own
  // PRs never are, nor one you dismissed until it changes, but with showDismissed.
  function shownBy(pr, { spaces = [], tracked = {}, kept = {}, prefs = null, answer = null, showDismissed = false } = {}) {
    if (!pr || pr.mine || pr.section === 'mine' || (!showDismissed && ru.dismissed(pr, kept))) return '';
    const p = ru.prefsOf(prefs), held = heldBy(pr, spaces), mine = !!tracked && Object.hasOwn(tracked, pr.url);
    if (pr.draft && !p.drafts && !pr.requested && !held && !mine) return '';
    if (!ru.ticketPasses(pr, p.ticket) || !ru.ciPasses(pr, p.ci)) return '';
    const why = SECTIONS.includes(pr.section) || pr.myReview ? 'section' : held ? 'space' : mine ? 'tracked' : 'team';
    const personal = why !== 'team' && (pr.section !== 'team' || !!pr.myReview || held || mine);
    return ru.teamPasses(pr, ru.picked(p, answer), ru.myTeamId(answer), personal) ? why : '';
  }

  // onBoard reports whether an open PR is on the board (shownBy).
  const onBoard = (pr, ctx) => !!shownBy(pr, ctx);

  // mergedShown are the answer's merged PRs on the board: merged within MERGED_DAYS of now, not yours,
  // matching the search box, of the teams the chips pick (yours to review, as you reviewed them), and
  // not dismissed but with showDismissed. CI and Drafts leave them be.
  function mergedShown(answer, { kept = {}, prefs = null, showDismissed = false, now = Date.now() } = {}) {
    const since = now - MERGED_DAYS * 864e5, p = ru.prefsOf(prefs), teams = ru.picked(p, answer), myTeam = ru.myTeamId(answer);
    return list(answer && answer.merged).filter(pr => pr && pr.url && !pr.mine && at(mergedAt(pr)) >= since && (showDismissed || !ru.dismissed(pr, kept)) &&
      ru.ticketPasses(pr, p.ticket) && ru.teamPasses(pr, teams, myTeam, true));
  }

  // cardOf is a card from a group (reviewsutil.groupsOf): its open PRs each with its lane and why it
  // shows, its merged PRs after them, newest first; its lane, the first of PRECEDENCE its open PRs
  // have, Merged without any; the space its Open shows and the review space Run reviewer runs in.
  function cardOf(g, merged, spaces, ctx) {
    const gone = pr => ru.dismissed(pr, ctx.kept);
    const open = g.prs.map(pr => { const held = heldBy(pr, spaces); return { ...pr, state: prLane(pr, held), by: shownBy(pr, ctx), gone: gone(pr) }; });
    const done = merged.map(pr => ({ ...pr, state: 'merged', by: pr.by || 'merged', gone: gone(pr) })).sort((x, y) => at(mergedAt(y)) - at(mergedAt(x)));
    const prs = [...open, ...done];
    const lane = PRECEDENCE.find(l => open.some(p => p.state === l)) || 'merged';
    const space = holderOf({ key: g.key, prs }, spaces);
    const created = prs.map(p => p.created).filter(at).sort((x, y) => at(x) - at(y))[0] || '';
    return {
      id: g.id, key: g.key, name: g.name, summary: g.summary, team: g.team, authors: [...new Set(prs.map(p => str(p.author)).filter(Boolean))],
      epic: g.epic || done.map(ru.epicOf).find(Boolean) || null,
      created, prs, lane, merged: done.length ? mergedAt(done[0]) : '', gone: prs.every(p => p.gone),
      space: space ? { path: space.path, kind: space.kind } : null,
      review: space && space.kind === 'review' ? space.path : '',
    };
  }

  // boardOf is the review board: its lanes in their order, each {id, name, hint, folded, count,
  // cards}, the cards of the open lanes oldest first, those of Merged by when they merged, newest
  // first. A group of a ticket is a card whatever lane its PRs stand in, the merged PRs of a ticket
  // with an open one on its card, as the Reviews list groups them; a PR of no ticket its own card.
  // folds ({lane: true}) folds lanes; a lane folds to a strip whatever it holds. prefs are the bar's
  // filters (shownBy) and its Card (a ticket's PRs, or a parent's with its sub-tasks': cardKey);
  // showDismissed brings back the PRs dismissed, each card of them gone. extra are the rows of GET
  // /api/prs/reviews/extra: of those the answer has not, a merged or closed PR a space holds is on the
  // board as a merged one is (by 'space'), and another merged PR rides on its ticket's card if there
  // is one (by 'ticket'), a card it never makes.
  function boardOf(answer, { marks = [], tracked = {}, kept = {}, folds = {}, prefs = null, showDismissed = false, extra = [], now = Date.now() } = {}) {
    const spaces = spacesOf(marks), ctx = { spaces, tracked, kept, prefs, answer, showDismissed };
    const open = list(answer && answer.prs).filter(pr => onBoard(pr, ctx));
    const card = ru.prefsOf(prefs).card;
    const groups = ru.groupsOf(open, { card });
    const { held, siblings } = extraOf(answer, extra, spaces, ctx);
    const done = [...mergedShown(answer, { kept, prefs, showDismissed, now }), ...held];
    const byKey = new Map(groups.map(g => [g.id, []]));
    const alone = [];
    for (const pr of done) {
      const id = ru.cardKey(pr, card) || pr.url;
      if (byKey.has(id)) byKey.get(id).push(pr); else alone.push(pr);
    }
    const aloneGroups = ru.groupsOf(alone, { card });
    const mergedOf = new Map(aloneGroups.map(g => [g.id, g.prs]));
    for (const pr of siblings) {
      const id = ru.cardKey(pr, card);
      (byKey.get(id) || mergedOf.get(id) || []).push(pr);
    }
    const cards = [...groups.map(g => cardOf(g, byKey.get(g.id), spaces, ctx)),
      ...aloneGroups.map(g => cardOf({ ...g, prs: [] }, mergedOf.get(g.id), spaces, ctx))];
    return LANES.map(l => {
      const mine = cards.filter(c => c.lane === l.id);
      if (l.id === 'merged') mine.sort((x, y) => at(y.merged) - at(x.merged) || x.id.localeCompare(y.id));
      return { ...l, folded: !!(folds && folds[l.id]), count: mine.length, cards: mine };
    });
  }

  // rowsOf splits the lanes into rows (the bar's Rows), each with the cards of every lane that are its:
  // by 'epic' a row per epic, the oldest card's first, No epic last; by 'team' a row per team, yours
  // first, the others by name, No team last. Each row {id, name, summary, mine, count, folded, lanes:
  // {lane id: cards}}, folded as folds ({'<rows>:<row id>': true}) says. null with no rows.
  function rowsOf(lanes, { by = 'none', answer = null, folds = {} } = {}) {
    if (by !== 'epic' && by !== 'team') return null;
    const mine = ru.myTeamId(answer);
    const rowOf = c => (by === 'epic'
      ? (c.epic ? { id: c.epic.key, name: c.epic.key, summary: str(c.epic.summary) } : { id: '', name: 'No epic', summary: '' })
      : (c.team && c.team.id ? { id: c.team.id, name: str(c.team.name) || c.team.id, summary: '', mine: c.team.id === mine } : { id: '', name: ru.NO_TEAM, summary: '' }));
    const rows = new Map();
    for (const l of list(lanes)) {
      for (const c of l.cards) {
        const r = rowOf(c);
        if (!rows.has(r.id)) rows.set(r.id, { mine: false, ...r, created: '', count: 0, lanes: Object.fromEntries(list(lanes).map(x => [x.id, []])) });
        const row = rows.get(r.id);
        row.lanes[l.id].push(c);
        row.count++;
        if (at(c.created) && (!at(row.created) || at(c.created) < at(row.created))) row.created = c.created;
      }
    }
    const last = r => (r.id === '' ? 1 : 0);
    const order = by === 'epic' ? (x, y) => last(x) - last(y) || (at(x.created) || Infinity) - (at(y.created) || Infinity) || x.id.localeCompare(y.id)
      : (x, y) => last(x) - last(y) || Number(y.mine) - Number(x.mine) || x.name.localeCompare(y.name);
    return [...rows.values()].sort(order).map(({ created, ...r }) => ({ ...r, folded: !!(folds && folds[`${by}:${r.id}`]) }));
  }

  // extraOf sorts the extra rows the answer has not, merged or closed: held, those a space holds that
  // the filters let through as a PR of yours to review (not yours, not dismissed but with
  // showDismissed, matching the search box, of your team's chip or theirs), by 'space'; siblings, the
  // others, merged, by 'ticket'. A row Jira named no ticket of takes that of an open PR of its key.
  function extraOf(answer, extra, spaces, { kept = {}, prefs = null, showDismissed = false } = {}) {
    const a = answer || {}, open = list(a.prs), p = ru.prefsOf(prefs), teams = ru.picked(p, answer), myTeam = ru.myTeamId(answer);
    const known = new Set([...open, ...list(a.merged)].map(pr => pr && pr.url));
    const withTicket = pr => {
      if (pr.ticket || !pr.key) return pr;
      const twin = open.find(o => o.key === pr.key && o.ticket);
      return twin ? { ...pr, ticket: twin.ticket, team: pr.team && pr.team.id ? pr.team : twin.team } : pr;
    };
    const gone = list(extra).filter(pr => pr && pr.url && !known.has(pr.url) && (pr.merged || pr.closed)).map(withTicket);
    const held = gone.filter(pr => heldBy(pr, spaces) && !pr.mine && (showDismissed || !ru.dismissed(pr, kept)) && ru.ticketPasses(pr, p.ticket) &&
      ru.teamPasses(pr, teams, myTeam, true)).map(pr => ({ ...pr, by: 'space' }));
    const siblings = gone.filter(pr => pr.merged && pr.key && !heldBy(pr, spaces)).map(pr => ({ ...pr, by: 'ticket' }));
    return { held, siblings };
  }

  // extraAsk is what the board asks GET /api/prs/reviews/extra after: the keys of its cards' PRs and
  // of the cards themselves, and the links its spaces hold that the answer has not, each once, sorted.
  function extraAsk(lanes, answer, marks) {
    const keys = new Set();
    for (const l of list(lanes)) {
      for (const c of l.cards) {
        if (c.key) keys.add(c.key);
        for (const pr of c.prs) if (pr.key) keys.add(pr.key);
      }
    }
    const known = new Set([...list(answer && answer.prs), ...list(answer && answer.merged)].map(pr => normURL(pr && pr.url)));
    const urls = new Set();
    for (const m of list(marks)) {
      if (!m || !SPACE_KINDS.includes(m.kind)) continue;
      for (const u of m.kind === 'pr' ? [m.url] : list(m.prs).map(x => x && x.url)) {
        const url = str(u).trim().replace(/\/+$/, '');
        if (url && !known.has(normURL(url))) urls.add(url);
      }
    }
    return { keys: [...keys].sort(), urls: [...urls].sort() };
  }

  // cardCount is how many cards the board shows, Merged's aside: the review work in hand.
  const cardCount = lanes => list(lanes).filter(l => l.id !== 'merged').reduce((n, l) => n + l.count, 0);
  // allCards is how many cards the lanes hold, Merged's too.
  const allCards = lanes => list(lanes).reduce((n, l) => n + l.count, 0);

  // narrowed reports whether the search box or CI narrows the board, which the bar counts and an
  // empty lane says.
  const narrowed = prefs => { const p = ru.prefsOf(prefs); return !!p.ticket.trim() || p.ci !== 'all'; };

  // chipCounts are what the team chips count: the open PRs on the board with All pressed, by their
  // team ('*' for all of them), through every other filter.
  function chipCounts(answer, { marks = [], tracked = {}, kept = {}, prefs = null } = {}) {
    const ctx = { spaces: spacesOf(marks), tracked, kept, prefs: { ...ru.prefsOf(prefs), teams: [ru.ALL] }, answer };
    const counts = { [ru.ALL]: 0 };
    for (const pr of list(answer && answer.prs)) {
      if (!onBoard(pr, ctx)) continue;
      counts[ru.ALL]++;
      counts[ru.teamId(pr)] = (counts[ru.teamId(pr)] || 0) + 1;
    }
    return counts;
  }

  // hiddenCount is how many PRs, open or merged, the board would show but for their dismissal.
  function hiddenCount(answer, { marks = [], tracked = {}, kept = {}, prefs = null, now = Date.now() } = {}) {
    if (!kept || !Object.keys(kept).length) return 0;
    const ctx = { spaces: spacesOf(marks), tracked, kept, prefs, answer, showDismissed: true };
    const open = list(answer && answer.prs).filter(pr => ru.dismissed(pr, kept) && onBoard(pr, ctx)).length;
    return open + mergedShown(answer, { kept, prefs, showDismissed: true, now }).filter(pr => ru.dismissed(pr, kept)).length;
  }

  // trackedOf is the tracked PRs as the store kept them (reviews.tracked, url → true).
  function trackedOf(stored) {
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter(([u, on]) => u && on === true));
  }

  // track is the tracked PRs with prs' added; untrack without them.
  const track = (tracked, prs) => ({ ...trackedOf(tracked), ...Object.fromEntries(list(prs).map(p => [p.url, true])) });
  const untrack = (tracked, prs) => { const drop = new Set(list(prs).map(p => p.url)); return Object.fromEntries(Object.entries(trackedOf(tracked)).filter(([u]) => !drop.has(u))); };

  // trackState is what a card's menu offers: 'tracked' while you keep every open PR of it on the board
  // (Remove from review board untracks them), 'team' while a team chip alone shows one of its open PRs
  // (Keep on review board, so that it stays once the chip is let go), else 'shown'.
  function trackState(card, { tracked = {} } = {}) {
    const open = list(card && card.prs).filter(p => p.state !== 'merged'), t = trackedOf(tracked);
    if (open.length && open.every(p => Object.hasOwn(t, p.url))) return 'tracked';
    return open.some(p => p.by === 'team') ? 'team' : 'shown';
  }

  // removal is what Remove from review board keeps for a card: its PRs no longer tracked, and those
  // the board would show anyway (by their section, a space, a team chip or as merged) dismissed until
  // they change; {tracked, kept}.
  function removal(card, tracked, kept, now = Date.now()) {
    let k = { ...(kept || {}) };
    for (const pr of list(card && card.prs)) if (pr.by && pr.by !== 'tracked') k = ru.dismiss(k, pr, now);
    return { tracked: untrack(tracked, list(card && card.prs)), kept: k };
  }

  // restore is the dismissals without a card's PRs', as Restore to review board keeps them.
  const restore = (card, kept) => list(card && card.prs).reduce(ru.undismiss, { ...(kept || {}) });

  // pruneTracked drops the tracked PRs a whole answer no longer lists, open or merged: closed, or
  // merged out of sight. An answer that failed, is still being fetched or left PRs out keeps them all.
  function pruneTracked(tracked, answer) {
    const t = trackedOf(tracked), a = answer || {};
    if (a.error || a.more || a.refreshing || !list(a.prs).length) return t;
    const known = new Set([...list(a.prs), ...list(a.merged)].map(p => p && p.url));
    return Object.fromEntries(Object.entries(t).filter(([u]) => known.has(u)));
  }

  // mergedText says when a PR merged: merged 3d ago.
  const mergedText = (t, now = Date.now()) => (at(t) ? `merged ${ru.ageText(t, now)} ago` : 'merged');

  // openRequest is what Open review workspace posts for a card (reviewsutil.spaceRequest): its
  // ticket's (or parent's) review space with every PR of the card's key the answer lists, a lone PR
  // its PR space.
  const openRequest = (card, answer, by = 'ticket') => ru.spaceRequest({ key: card.key, name: card.name, prs: card.prs }, answer, by);

  // spaceTip says what a card's Open or Open review workspace does.
  function spaceTip(card, answer, by = 'ticket') {
    if (!card.space) return ru.spaceTip({ key: card.key, name: card.name, prs: card.prs }, answer, by);
    const name = card.space.path.slice(card.space.path.lastIndexOf('/') + 1);
    return `Show ${name}, the ${card.space.kind === 'review' ? 'review' : 'PR'} space that holds ${card.key || card.name}`;
  }

  // linksText is a card's PRs' links, a line each, as Copy links copies them.
  const linksText = card => list(card && card.prs).map(p => p.url).join('\n');

  return {
    IMPLEMENTATION, REVIEW, MODES, MERGED_DAYS, LANES, PRECEDENCE, SECTIONS,
    modeOf, normURL, spacesOf, heldBy, holderOf, prLane, shownBy, onBoard, mergedShown, extraOf, extraAsk, boardOf, rowsOf, cardCount, allCards, narrowed, chipCounts, hiddenCount,
    trackedOf, track, untrack, trackState, removal, restore, pruneTracked, mergedText, openRequest, spaceTip, linksText,
  };
})();

if (typeof module !== 'undefined') module.exports = reviewboardutil;
