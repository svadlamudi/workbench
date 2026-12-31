'use strict';
// reviewboardutil.js: pure helpers of the Board's Review mode (reviewboard.js), the pull requests you
// review in lanes, as GET /api/prs/reviews answers them and GET /api/askspaces lists the spaces that
// hold them: the Board's mode as the store keeps it (modeOf), the review and PR spaces and which of
// them holds a PR or a group (spacesOf, heldBy, holderOf), the lane a PR stands in (prLane) and
// whether it is on the board at all through the bar's filters (shownBy, onBoard), the cards in their
// lanes (boardOf) with the merged PRs of their tickets and the PRs gone from the list that a space
// holds (extraAsk, what GET /api/prs/reviews/extra is asked after), a ticket's or a parent's, and in rows by epic or team (rowsOf), what the team chips count (chipCounts) and the bar says of what the filters hide
// (narrowed, hiddenCount), what Keep on review board, Remove from review board and Restore keep
// (track, untrack, removal, restore, pruneTracked, trackState), the groups pasted messages start
// (pasteOf, pastesOf, addPaste, unpaste, prunePasted, pasteMark) and the Slack links Add Slack PRs takes
// (slackLinkOf) and the words of a read that failed (slackFailure), whether anyone reviewed a PR (reviewed, the
// bar's Unreviewed), the cards moved by hand (dropRule, place, unplace, placedOf, prunePlaced), what
// Start review asks for (startRequest, startError, ntKeyOf), the words of a card (mergedText, spaceTip,
// linksText), and Clean up's spaces whose PRs you all approved or that merged, with its words
// (doneWhy, cleanupCandidates, cleanupLabel, cleanupWhy, cleanupPlan, cleanupOutcome, cleanupSummary). No DOM or reviewboard.js state, so the node tests load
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
  // your keeping it there (Keep on review board, or a pasted message), or its team's chip pressed ('team'). The bar's filters (prefs, as
  // reviewsutil.prefsOf keeps them) decide first: the teams the chips pick, those of yours (the
  // sections asking or reviewed by you, held or kept) passing while your team's chip is; the search
  // box; CI; and drafts, which show only with Drafts on, or asking your review, held or kept. Your own
  // PRs never are, nor one you dismissed until it changes, but with showDismissed.
  function shownBy(pr, { spaces = [], tracked = {}, kept = {}, prefs = null, answer = null, showDismissed = false } = {}) {
    if (!pr || pr.mine || pr.section === 'mine' || (!showDismissed && ru.dismissed(pr, kept))) return '';
    const p = ru.prefsOf(prefs), held = heldBy(pr, spaces), mine = !!pr.pasted || (!!tracked && Object.hasOwn(tracked, pr.url));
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
  // have, Merged without any (auto), unless you moved it (placed: placedLane); the space its Open shows
  // and the review space Run reviewer runs in; the Slack message its PRs came from (slack), '' for none.
  function cardOf(g, merged, spaces, ctx) {
    const gone = pr => ru.dismissed(pr, ctx.kept);
    const open = g.prs.map(pr => { const held = heldBy(pr, spaces); return { ...pr, state: prLane(pr, held), by: shownBy(pr, ctx), gone: gone(pr) }; });
    const done = merged.map(pr => ({ ...pr, state: 'merged', by: pr.by || 'merged', gone: gone(pr) })).sort((x, y) => at(mergedAt(y)) - at(mergedAt(x)));
    const prs = [...open, ...done];
    const auto = PRECEDENCE.find(l => open.some(p => p.state === l)) || 'merged';
    const moved = placedLane(ctx.placed, g.id, open);
    const lane = moved || auto;
    const space = holderOf({ key: g.key, prs }, spaces);
    const created = prs.map(p => p.created).filter(at).sort((x, y) => at(x) - at(y))[0] || '';
    return {
      id: g.id, key: g.key, name: g.name, summary: g.summary, team: g.team, authors: [...new Set(prs.map(p => str(p.author)).filter(Boolean))],
      epic: g.epic || done.map(ru.epicOf).find(Boolean) || null,
      created, prs, lane, auto, placed: !!moved, merged: done.length ? mergedAt(done[0]) : '', gone: prs.every(p => p.gone),
      space: space ? { path: space.path, kind: space.kind } : null,
      review: space && space.kind === 'review' ? space.path : '',
      slack: str(prs.map(p => p.groupSlack).find(Boolean)),
    };
  }

  // boardOf is the review board: its lanes in their order, each {id, name, hint, folded, count,
  // cards}, the cards of the open lanes oldest first, those of Merged by when they merged, newest
  // first. A group of a ticket is a card whatever lane its PRs stand in, the merged PRs of a ticket
  // with an open one on its card, as the Reviews list groups them; a PR of no ticket its own card; the
  // PRs of a pasted message (pasted, as the store keeps them) one card, kept on the board, those the
  // answer has not as extra read them. With the bar's Unreviewed, only the cards none of whose PRs
  // anyone reviewed (reviewed). placed ({card id: {lane, at}}) are the cards moved by hand.
  // folds ({lane: true | false}) are the lanes folded and opened by hand: a lane folds to a strip
  // whatever it holds, and one opened stays open. A lane neither names folds while it is empty and
  // another lane holds a card (laneFolded), as the Board's empty lanes do. prefs are the bar's
  // filters (shownBy) and its Card (a ticket's PRs, or a parent's with its sub-tasks': cardKey);
  // showDismissed brings back the PRs dismissed, each card of them gone. extra are the rows of GET
  // /api/prs/reviews/extra: of those the answer has not, a merged or closed PR a space holds is on the
  // board as a merged one is (by 'space'), and another merged PR rides on its ticket's card if there
  // is one (by 'ticket'), a card it never makes.
  function boardOf(answer, { marks = [], tracked = {}, kept = {}, folds = {}, prefs = null, showDismissed = false, extra = [], pasted = [], placed = {}, now = Date.now() } = {}) {
    const spaces = spacesOf(marks), ctx = { spaces, tracked, kept, prefs, answer, showDismissed, placed };
    const mark = pasteMark(pasted);
    const more = extraOf(answer, extra, spaces, { ...ctx, pasted });
    const open = [...list(answer && answer.prs), ...more.open].map(mark).filter(pr => onBoard(pr, ctx));
    const p = ru.prefsOf(prefs), card = p.card;
    const groups = ru.groupsOf(open, { card });
    const done = [...mergedShown(answer, { kept, prefs, showDismissed, now }), ...more.held, ...more.pasted].map(mark);
    const byKey = new Map(groups.map(g => [g.id, []]));
    const alone = [];
    for (const pr of done) {
      const id = ru.groupId(pr, card) || pr.url;
      if (byKey.has(id)) byKey.get(id).push(pr); else alone.push(pr);
    }
    const aloneGroups = ru.groupsOf(alone, { card });
    const mergedOf = new Map(aloneGroups.map(g => [g.id, g.prs]));
    for (const pr of more.siblings) {
      const id = ru.cardKey(pr, card);
      (byKey.get(id) || mergedOf.get(id) || []).push(pr);
    }
    let cards = [...groups.map(g => cardOf(g, byKey.get(g.id), spaces, ctx)),
      ...aloneGroups.map(g => cardOf({ ...g, prs: [] }, mergedOf.get(g.id), spaces, ctx))];
    if (p.unreviewed) cards = cards.filter(c => !c.prs.some(reviewed));
    return LANES.map(l => {
      const mine = cards.filter(c => c.lane === l.id);
      if (l.id === 'merged') mine.sort((x, y) => at(y.merged) - at(x.merged) || x.id.localeCompare(y.id));
      return { ...l, folded: laneFolded(folds, l.id, mine.length, cards.length), count: mine.length, cards: mine };
    });
  }

  // laneFolded says whether a lane of count cards shows as a strip: as folds has it by hand, else
  // while it is empty and the board (total cards) is not.
  const laneFolded = (folds, id, count, total) => (folds && typeof folds[id] === 'boolean' ? folds[id] : !count && total > 0);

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

  // extraOf sorts the extra rows the answer has not: held, those merged or closed a space holds that
  // the filters let through as a PR of yours to review (not yours, not dismissed but with
  // showDismissed, matching the search box, of your team's chip or theirs), by 'space'; siblings, the
  // others merged, by 'ticket'; of a pasted message's links, open, those still open (the board's
  // filters decide on them as on the answer's), and pasted, the merged or closed, by 'pasted'. A row
  // Jira named no ticket of takes that of an open PR of its key.
  function extraOf(answer, extra, spaces, { kept = {}, prefs = null, showDismissed = false, pasted = [] } = {}) {
    const a = answer || {}, open = list(a.prs), p = ru.prefsOf(prefs), teams = ru.picked(p, answer), myTeam = ru.myTeamId(answer);
    const known = new Set([...open, ...list(a.merged)].map(pr => pr && pr.url));
    const withTicket = pr => {
      if (pr.ticket || !pr.key) return pr;
      const twin = open.find(o => o.key === pr.key && o.ticket);
      return twin ? { ...pr, ticket: twin.ticket, team: pr.team && pr.team.id ? pr.team : twin.team } : pr;
    };
    const links = pastedLinks(pasted), isPasted = pr => links.has(normURL(pr.url));
    const fresh = list(extra).filter(pr => pr && pr.url && !known.has(pr.url));
    const gone = fresh.filter(pr => pr.merged || pr.closed).map(withTicket);
    const held = gone.filter(pr => heldBy(pr, spaces) && !pr.mine && (showDismissed || !ru.dismissed(pr, kept)) && ru.ticketPasses(pr, p.ticket) &&
      ru.teamPasses(pr, teams, myTeam, true)).map(pr => ({ ...pr, by: 'space' }));
    const siblings = gone.filter(pr => pr.merged && pr.key && !heldBy(pr, spaces) && !isPasted(pr)).map(pr => ({ ...pr, by: 'ticket' }));
    const pastedDone = gone.filter(pr => isPasted(pr) && !heldBy(pr, spaces) && !pr.mine && (showDismissed || !ru.dismissed(pr, kept)) && ru.ticketPasses(pr, p.ticket))
      .map(pr => ({ ...pr, by: 'pasted' }));
    const stillOpen = fresh.filter(pr => !pr.merged && !pr.closed && isPasted(pr)).map(withTicket);
    return { held, siblings, open: stillOpen, pasted: pastedDone };
  }

  // extraAsk is what the board asks GET /api/prs/reviews/extra after: the keys of its cards' PRs, of
  // the cards themselves and of the pasted messages, and the links its spaces hold and the messages
  // name that the answer has not, each once, sorted.
  function extraAsk(lanes, answer, marks, pasted = []) {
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
    for (const g of pastedOf(pasted)) {
      if (g.key) keys.add(g.key);
      for (const url of g.urls) if (!known.has(normURL(url))) urls.add(url);
    }
    return { keys: [...keys].sort(), urls: [...urls].sort() };
  }

  // cardCount is how many cards the board shows, Merged's aside: the review work in hand.
  const cardCount = lanes => list(lanes).filter(l => l.id !== 'merged').reduce((n, l) => n + l.count, 0);
  // allCards is how many cards the lanes hold, Merged's too.
  const allCards = lanes => list(lanes).reduce((n, l) => n + l.count, 0);

  // narrowed reports whether the search box or CI narrows the board, which the bar counts and an
  // empty lane says.
  // JIRA_PICKS are the layout picks that read Jira, a ticket's parent and its epic: with Jira unread
  // (answer.jira false) they are off, and the board lays out as their defaults do (w133n).
  const JIRA_PICKS = [['card', 'parent', 'Card: Parent'], ['rows', 'epic', 'Rows: Epic']];
  const jiraOff = (answer, name, value) => !!answer && answer.jira === false && JIRA_PICKS.some(([n, v]) => n === name && v === value);
  // inEffect is the prefs the board lays out by: a pick that is off (jiraOff) as its default.
  function inEffect(prefs, answer = null) {
    const p = ru.prefsOf(prefs), d = ru.prefsOf(null);
    for (const [name] of JIRA_PICKS) if (jiraOff(answer, name, p[name])) p[name] = d[name];
    return p;
  }
  // offPicks names the picks kept that are off, for the Filters button's tooltip: 'Card: Parent and
  // Rows: Epic are off until Jira is read', '' with none.
  function offPicks(prefs, answer = null) {
    const p = ru.prefsOf(prefs), off = JIRA_PICKS.filter(([n, v]) => p[n] === v && jiraOff(answer, n, v)).map(x => x[2]);
    return off.length ? `${off.join(' and ')} ${off.length > 1 ? 'are' : 'is'} off until Jira is read` : '';
  }

  // filtersText says the filters and the layout in effect that are not as they start, in words, for
  // the button that holds them on a narrow header: 'Filters' with none, else 'Filters: CI failing,
  // drafts'. A pick that is off is not in effect (inEffect).
  function filtersText(prefs, answer = null) {
    const p = inEffect(prefs, answer), d = ru.prefsOf(null);
    const on = [p.ci !== d.ci && { pass: 'CI passing', fail: 'CI failing' }[p.ci], p.drafts && 'drafts', p.unreviewed && 'unreviewed',
      p.card !== d.card && `card per ${p.card}`, p.rows !== d.rows && `rows by ${p.rows}`].filter(Boolean);
    return on.length ? `Filters: ${on.join(', ')}` : 'Filters';
  }

  const narrowed = prefs => { const p = ru.prefsOf(prefs); return !!p.ticket.trim() || p.ci !== 'all' || p.unreviewed; };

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
  // reviewed reports whether anyone reviewed a PR: you, or a reviewer who is no bot; of a row from
  // before the reviews were read, GitHub's decision says.
  const reviewed = pr => !!(pr && pr.myReview) || (Array.isArray(pr && pr.reviews) ? pr.reviews.some(r => r && !r.bot)
    : ['APPROVED', 'CHANGES_REQUESTED'].includes(str(pr && pr.decision)));

  // ---- pasted messages

  // PR_LINK finds the links of pull requests on GitHub, with or without https:// (Slack's tools may
  // answer github.com/<owner>/<repo>/pull/<n>), Slack's <link|words> and a link to a PR's files or a
  // comment too, never another host's path that ends in github.com; KEY a Jira key.
  const PR_LINK = /(?<![\w./-])(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)/gi;
  const LINK = /<?(?:https?:\/\/|(?<![\w./-])(?:www\.)?github\.com\/)[^\s>|]+>?/gi;
  const KEY = /\b[A-Z][A-Z0-9]+-\d+\b/;

  // pasteOf reads a message announcing PRs, as pr_announce copies one ('[KEY]: title', then a line
  // per PR) or any text with their links: {key, title, urls}, the links each once in their order, the
  // key the first one outside the links, the title the first line without a link, the key, brackets,
  // emoji codes and list marks left out. null when it links no PR.
  function pasteOf(text) {
    const s = str(text), urls = [];
    for (const m of s.matchAll(PR_LINK)) {
      const url = `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`;
      if (!urls.some(x => normURL(x) === normURL(url))) urls.push(url);
    }
    if (!urls.length) return null;
    const bare = s.replace(/<[^<>|]*\|([^<>]*)>/g, ' $1 ').replace(LINK, ' ');
    const key = (bare.match(KEY) || [''])[0];
    const head = s.split(/\r?\n/).find(l => l.trim() && !l.match(LINK)) || '';
    const title = head.replace(key, ' ').replace(/:[a-z0-9_+-]+:/gi, ' ').replace(/[*_~`]/g, '')
      .replace(/^[\s[\]():•·\-–—>|]+/, '').replace(/[\s[\]:|]+$/, '').replace(/\s+/g, ' ').trim();
    return { key, title, urls };
  }

  // LEAD is what may come before a section's key at the start of its line: spaces, list marks,
  // brackets, emphasis and emoji codes.
  const LEAD = /^(?::[a-z0-9_+-]+:|[\s[\]():•·*_~`>|\-–—])*/i, HEAD_KEY = /^[A-Z][A-Z0-9]+-\d+\b/;
  const headKey = line => (str(line).replace(LEAD, '').match(HEAD_KEY) || [''])[0];

  // pastesOf reads a message announcing the PRs of one ticket or several: a line that starts with a
  // key ('[KEY]: title', '*KEY* — title', ':pr: KEY …') starts that key's section, the PRs after it
  // its own, each section read as pasteOf reads a message; the text before the first such line, a
  // section of its own when it links PRs. Sections of one key are joined, a PR linked twice stays in
  // the first; [] when the message links no PR.
  function pastesOf(text) {
    const parts = [[]];
    for (const line of str(text).split(/\r?\n/)) {
      if (headKey(line) && parts.at(-1).some(l => l.trim())) parts.push([]);
      parts.at(-1).push(line);
    }
    const out = [], seen = new Set();
    for (const p of parts.map(lines => pasteOf(lines.join('\n'))).filter(Boolean)) {
      const urls = p.urls.filter(x => !seen.has(normURL(x)));
      urls.forEach(x => seen.add(normURL(x)));
      if (!urls.length) continue;
      const same = p.key && out.find(g => g.key === p.key);
      if (same) { same.urls.push(...urls); same.title ||= p.title; } else out.push({ ...p, urls });
    }
    return out;
  }

  // pastedOf is the pasted messages as the store keeps them (reviews.pasted): [{key, title, urls, at,
  // slack?}], slack the link of the Slack message Add Slack PRs read it from; those linking no PR left
  // out.
  const pastedOf = stored => list(stored).filter(g => g && list(g.urls).some(str)).map(g => {
    const slack = slackLinkOf(g.slack);
    return { key: upper(g.key), title: str(g.title), urls: list(g.urls).map(str).filter(Boolean), at: str(g.at), ...(slack ? { slack } : {}) };
  });
  const pasteId = g => g.key || normURL(g.urls[0]);
  // pastedLinks are the links of the pasted messages, normalized.
  const pastedLinks = pasted => new Set(pastedOf(pasted).flatMap(g => g.urls.map(normURL)));

  // addPaste is the pasted messages with p's added: joined to the one of its key (its title p's when
  // it has one, and its Slack link), else one of its own; a link pasted before leaves its old message,
  // one left with none goes.
  function addPaste(pasted, p, now = Date.now()) {
    const all = pastedOf(pasted), id = pasteId(p), mine = new Set(p.urls.map(normURL));
    const old = all.find(g => pasteId(g) === id);
    const rest = all.filter(g => g !== old).map(g => ({ ...g, urls: g.urls.filter(x => !mine.has(normURL(x))) })).filter(g => g.urls.length);
    const urls = [...(old ? old.urls.filter(x => !mine.has(normURL(x))) : []), ...p.urls];
    const slack = slackLinkOf(p.slack) || (old && old.slack) || '';
    return [...rest, { key: upper(p.key), title: str(p.title) || (old ? old.title : ''), urls, at: new Date(now).toISOString(), ...(slack ? { slack } : {}) }];
  }

  // unpaste is the pasted messages without the links of prs, one left with none gone.
  function unpaste(pasted, prs) {
    const drop = new Set(list(prs).map(p => normURL(p && p.url)));
    return pastedOf(pasted).map(g => ({ ...g, urls: g.urls.filter(x => !drop.has(normURL(x))) })).filter(g => g.urls.length);
  }

  // prunePasted drops the pasted messages whose PRs the answer and extra all know as merged or closed
  // over MERGED_DAYS ago.
  function prunePasted(pasted, answer, extra, now = Date.now()) {
    const rows = new Map([...list(answer && answer.prs), ...list(answer && answer.merged), ...list(extra)].filter(pr => pr && pr.url).map(pr => [normURL(pr.url), pr]));
    const since = now - MERGED_DAYS * 864e5;
    return pastedOf(pasted).filter(g => !g.urls.every(x => { const pr = rows.get(normURL(x)); return pr && (pr.merged || pr.closed) && at(mergedAt(pr)) < since; }));
  }

  // pasteMark marks a PR a pasted message links (pasted), and puts it in that message's group: its
  // key's, else one of the message's own; groupSlack is the message's Slack link, when it has one.
  function pasteMark(pasted) {
    const by = new Map();
    for (const g of pastedOf(pasted)) for (const x of g.urls) by.set(normURL(x), g);
    return pr => {
      const g = pr && by.get(normURL(pr.url));
      return g ? { ...pr, pasted: true, group: g.key || 'paste:' + pasteId(g), groupKey: g.key, groupTitle: g.title, ...(g.slack ? { groupSlack: g.slack } : {}) } : pr;
    };
  }

  // SLACK_PATH is the path of a Slack message's permalink: its channel, then p and its timestamp's
  // digits, the dot left out; THREAD_TS a reply's thread's timestamp.
  const SLACK_PATH = /^\/archives\/([A-Z0-9]{2,30})\/p([0-9]{7,20})\/?$/, THREAD_TS = /^[0-9]{1,14}\.[0-9]{1,6}$/;

  // slackLinkOf is a Slack message's link as Workbench spells it, as the server reads one
  // (reviewslack.go's slackLinkOf): https on a workspace's host, the message's path, and a reply's
  // thread_ts with its channel; '' for any other text.
  function slackLinkOf(text) {
    let u;
    try { u = new URL(str(text).trim()); } catch { return ''; }
    const m = u.pathname.match(SLACK_PATH), host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.username || u.password || u.port || !/^([a-z0-9][a-z0-9-]*\.)+slack\.com$/.test(host) || !m) return '';
    const link = `https://${host}/archives/${m[1]}/p${m[2]}`, ts = `${m[2].slice(0, -6)}.${m[2].slice(-6)}`;
    const thread = u.searchParams.get('thread_ts') || '';
    if (!thread || thread === ts) return link;
    return THREAD_TS.test(thread) ? `${link}?thread_ts=${thread}&cid=${m[1]}` : '';
  }

  // ---- cards moved by hand

  // DROPS are what a card dropped on a lane does, as the Implementation board's drops do: Reviewing
  // starts its review (a card a space holds is only moved there), Merged follows GitHub alone, the
  // others take it there by hand.
  const MERGED_REFUSAL = 'Merged follows GitHub: a card goes there once its PRs merge';

  // dropRule is what dropping card on lane does: {act: 'start'} its review, {act: 'place'} there,
  // {refuse} why not; null when it is there already, or the card cannot move (merged, or removed).
  function dropRule(card, lane) {
    if (!card || card.gone || card.lane === 'merged' || !LANES.some(l => l.id === lane) || lane === card.lane) return null;
    if (lane === 'merged') return { refuse: MERGED_REFUSAL };
    if (lane === 'reviewing' && !card.space) return { act: 'start' };
    return { act: 'place' };
  }

  // newest is when the latest of a card's open PRs changed.
  const newest = prs => list(prs).filter(p => p.state !== 'merged').map(p => str(p.updated)).filter(at).sort((x, y) => at(y) - at(x))[0] || '';

  // placedOf is the cards moved by hand as the store keeps them (reviewboard.placed): {card id:
  // {lane, at}}, at the time its newest open PR had changed then.
  function placedOf(stored) {
    const s = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    return Object.fromEntries(Object.entries(s).filter(([id, v]) => id && v && LANES.some(l => l.id === v.lane && l.id !== 'merged')).map(([id, v]) => [id, { lane: v.lane, at: str(v.at) }]));
  }

  // place is placed with card moved to lane by hand; to the lane GitHub puts it in, no longer moved.
  function place(placed, card, lane) {
    const out = { ...placedOf(placed) };
    delete out[card.id];
    if (lane !== card.auto) out[card.id] = { lane, at: newest(card.prs) };
    return out;
  }

  // unplace is placed without card: back where GitHub puts it.
  const unplace = (placed, card) => { const out = { ...placedOf(placed) }; delete out[card.id]; return out; };

  // placedLane is the lane a card was moved to by hand, '' when it was not or a PR of it changed since.
  function placedLane(placed, id, open) {
    const p = placed && Object.hasOwn(placed, id) ? placed[id] : null;
    if (!p || !list(open).length || !LANES.some(l => l.id === p.lane && l.id !== 'merged')) return '';
    return list(open).some(pr => at(pr.updated) > at(p.at)) ? '' : p.lane;
  }

  // prunePlaced drops the moves of cards no PR of a whole answer makes, by ticket, parent or link, nor
  // a pasted message; an answer that failed, partly or whole, drops none.
  function prunePlaced(placed, answer, pasted = []) {
    const p = placedOf(placed), a = answer || {};
    if (a.error || a.partial || a.refreshing && !list(a.prs).length) return p;
    const ids = new Set(list(a.prs).flatMap(pr => [ru.cardKey(pr, 'ticket'), ru.cardKey(pr, 'parent'), pr.url]).filter(Boolean));
    const mark = pasteMark(pasted);
    for (const pr of list(a.prs)) { const m = mark(pr); if (m.group) ids.add(m.group); }
    for (const g of pastedOf(pasted)) { ids.add(g.key || 'paste:' + pasteId(g)); }
    return Object.fromEntries(Object.entries(p).filter(([id]) => ids.has(id)));
  }

  // a merge is a moment: said in the one clock, paneutil.when ("merged Wed 14:19", "merged 3h ago")
  const mergedText = (t, now = Date.now()) => (at(t) ? `merged ${(typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js')).when(Math.min(at(t), now), now)}` : 'merged');

  // openRequest is what Open review workspace posts for a card (reviewsutil.spaceRequest): its
  // ticket's (or parent's) review space with every PR of the card's key the answer lists, a lone PR
  // its PR space; a card of no key with more PRs (a pasted message's) the review space of ntKeyOf.
  function openRequest(card, answer, by = 'ticket') {
    if (!card.key && list(card.prs).length > 1) return { kind: 'review', key: ntKeyOf(card), urls: list(card.prs).map(p => p.url).slice(0, 40) };
    return ru.spaceRequest({ key: card.key, name: card.name, prs: card.prs }, answer, by);
  }

  // startError words why a review could not start (POST /api/askspaces' error) plainly, with what to
  // do next; an error it does not know is said as it came.
  function startError(text) {
    const t = String(text || '').trim();
    const clone = /the origin of (\S+) is no GitHub repo/i.exec(t);
    if (/GitHub is off|\bgh\b.*(PATH|not found|not installed)/i.test(t)) return 'The review could not start: the GitHub CLI (gh) was not found. Install it, or put it on your PATH, then start again.';
    if (clone) return `The review could not start: your clone ${clone[1]} does not point at GitHub, so its pull request cannot be fetched. Point its origin at the GitHub repo, then start again.`;
    if (/not signed in|gh auth login|authentication/i.test(t)) return 'The review could not start: GitHub needs a sign-in. Run gh auth login in a terminal, then start again.';
    return `The review could not start: ${t || 'the server gave no reason'}`;
  }

  // slackFailure words a read of a Slack message that brought no PR (POST /api/reviews/slack's answer
  // {ok, json, text}): an MCP server signed out or not connected names itself and /mcp; a message
  // read with no PR says so; anything else is said as it came.
  function slackFailure(r) {
    const mcp = r && r.json && r.json.mcp;
    if (mcp && mcp.server) {
      return mcp.status === 'failed'
        ? `${mcp.server} is not connected. Run /mcp in a Claude Code terminal, reconnect it, then try again.`
        : `Sign in to ${mcp.server} to read Slack. Run /mcp in a Claude Code terminal, sign in, then try again.`;
    }
    if (r && r.ok) return 'The message links no pull request on GitHub.';
    return `Cannot read the message: ${(r && r.json && r.json.error) || (r && r.text)}`;
  }

  // prFacts are a pull request's facts as Add PRs… lists it, from its row of GET
  // /api/prs/reviews/extra: its title and author, its state (open, draft, merged or closed), its size
  // (lines added and deleted) and its CI in words with a tone (ok, bad, run, or '' for none); null
  // for a link GitHub gave no row for.
  function prFacts(row) {
    if (!row || !row.url) return null;
    const state = row.merged ? 'merged' : row.closed ? 'closed' : row.draft ? 'draft' : 'open';
    const [ci, ciTone] = { pass: ['CI passing', 'ok'], fail: ['CI failing', 'bad'], pending: ['CI running', 'run'] }[row.ci] || ['No CI', ''];
    return { title: str(row.title), author: str(row.author), state, add: Math.max(0, +row.additions || 0), del: Math.max(0, +row.deletions || 0), ci, ciTone };
  }

  // startRequest is what Start review fills Open review workspace with (askspace.js openReview): the
  // review space openRequest names, a lone PR of no ticket's too, under ntKeyOf.
  function startRequest(card, answer, by = 'ticket') {
    const r = openRequest(card, answer, by);
    return r.kind === 'review' ? { key: r.key, urls: r.urls } : { key: ntKeyOf(card), urls: [r.url] };
  }

  // ntKeyOf is a no-ticket key for a card of no ticket: nt- and its summary's words (its name's
  // without one), else its first PR's repo and number; never nt- and digits alone, which the server
  // takes for a Jira key.
  function ntKeyOf(card) {
    const slug = v => str(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const cut = v => v.slice(0, 40).replace(/-+$/, '');
    const pr = list(card && card.prs)[0] || {};
    const words = cut(slug(card && (card.summary || card.name)));
    if (words && !/^[0-9-]+$/.test(words)) return `nt-${words}`;
    return `nt-review-${cut(slug(`${str(pr.repo).split('/').pop()}-${pr.number || ''}`)) || 'prs'}`;
  }

  // spaceTip says what a card's Open or Open review workspace does.
  function spaceTip(card, answer, by = 'ticket') {
    if (!card.space && !card.key && list(card.prs).length > 1) return `Open ${ntKeyOf(card)}'s review space: a worktree per PR at its head (${list(card.prs).length} PRs), beside a read-only agent`;
    if (!card.space) return ru.spaceTip({ key: card.key, name: card.name, prs: card.prs }, answer, by);
    const name = card.space.path.slice(card.space.path.lastIndexOf('/') + 1);
    return `Show ${name}, the ${card.space.kind === 'review' ? 'review' : 'PR'} space that holds ${card.key || card.name}`;
  }

  // linksText is a card's PRs' links, a line each, as Copy links copies them.
  const linksText = card => list(card && card.prs).map(p => p.url).join('\n');

  // ---- Clean up: the review and PR spaces whose pull requests need nothing more of you

  // doneWhy says why a PR needs no more review of yours: 'merged', 'closed', or 'approved' (your latest
  // review approved it, and nothing was pushed to it nor your review asked for again since); '' for
  // a PR that may.
  function doneWhy(pr) {
    if (!pr) return '';
    if (str(pr.merged)) return 'merged';
    if (str(pr.closed)) return 'closed';
    return pr.myReview === 'APPROVED' && !pr.pushedSinceMyReview && !pr.reRequested ? 'approved' : '';
  }

  // cleanupCandidates are the review and PR spaces Clean up offers, by name: each holding PRs (as GET
  // /api/askspaces lists them, marks) that the list, its merged PRs or extra all have a row of, every
  // one done (doneWhy). A space holding a PR none of them has yet is left out, as its state is not
  // known. Each {path, kind, name, key, prs: [{url, repo, number, title, why}]}.
  function cleanupCandidates(answer, { marks = [], extra = [] } = {}) {
    if (!answer) return [];
    const rows = new Map();
    for (const pr of [...list(extra), ...list(answer.merged), ...list(answer.prs)]) if (pr && pr.url) rows.set(normURL(pr.url), pr);
    const out = [];
    for (const m of list(marks)) {
      if (!m || !SPACE_KINDS.includes(m.kind) || !m.path) continue;
      const urls = [...new Set((m.kind === 'pr' ? [m.url] : list(m.prs).map(p => p && p.url)).filter(Boolean))];
      const prs = urls.map(url => { const r = rows.get(normURL(url)); return r ? { url: r.url, repo: str(r.repo), number: r.number, title: str(r.title), why: doneWhy(r) } : null; });
      if (!prs.length || prs.some(p => !p || !p.why)) continue;
      out.push({ path: str(m.path), kind: m.kind, name: str(m.path).split('/').filter(Boolean).pop() || str(m.path), key: m.kind === 'review' ? str(m.key) : '', prs });
    }
    return out.sort((x, y) => x.name.localeCompare(y.name));
  }

  // cleanupLabel is the bar's Clean up {text, tip} for n candidates.
  function cleanupLabel(n) {
    if (!n) return { text: 'Clean up 0', tip: 'No review workspace holds only PRs you approved or that merged' };
    const which = n === 1 ? 'the review workspace' : `the ${n} review workspaces`;
    return { text: `Clean up ${n}`, tip: `Clean up ${which} whose PRs you all approved or that merged: idle terminals killed, the worktrees and folder removed; it shows what goes and asks first` };
  }

  // CLEANUP_WHAT is the dialog's one line on what a cleanup removes; CLEANUP_GOES is all it
  // removes, [icon, words] each, and CLEANUP_KEEPS what it leaves, for the dialog's What goes fold.
  const CLEANUP_WHAT = 'Removes each review space\'s worktrees and folder; nothing is forced.';
  const CLEANUP_GOES = [['terminal', 'Its idle terminals'], ['branch', 'Its worktrees (git worktree remove) and the PR head refs Workbench fetched; the clones and their branches stay'],
    ['folder', 'Its folder'], ['bot', 'Its Agent tab conversations'], ['comment', 'Its review comments, set aside first'], ['diff', 'Its editor drafts']];
  const CLEANUP_KEEPS = 'A space with work running is left as it is, and so is one with uncommitted changes, commits no branch holds or other files in its folder, unless you tick its Force.';

  // cleanupWhy words a candidate's PRs: "approved" or "merged" for all of them alike, else each, as
  // repo#n merged.
  function cleanupWhy(c) {
    const prs = list(c && c.prs), whys = [...new Set(prs.map(p => p.why))];
    if (whys.length === 1) return prs.length === 1 ? whys[0] : `all ${whys[0]}`;
    return prs.map(p => `${p.repo.split('/').pop()}#${p.number} ${p.why}`).join(', ');
  }

  const endLinesOf = items => (typeof dashutil !== 'undefined' ? dashutil : require('./dashutil.js')).endLines(items);

  // cleanupPlan is a row's plan from its dry run's line ({ok, reason, forceable, sessions, trees,
  // belongings}): {ok, goes}, the terminals killed, the worktrees removed and what else of the space
  // ends, or stays and why, a line each; for a space that cannot be cleaned up now, ok false and goes
  // its reason, with forceable true when Force would clean it up.
  function cleanupPlan(line) {
    if (!line || !line.ok) return { ok: false, goes: (line && line.reason) || 'it cannot be cleaned up now', ...(line && line.forceable ? { forceable: true } : {}) };
    const kills = list(line.sessions), trees = list(line.trees);
    const ends = endLinesOf(line.belongings).filter(l => l.kind !== 'terminals').map(l => (l.goes ? `ends ${l.text}` : `keeps ${l.text}${l.why ? ` (${l.why})` : ''}`));
    const removes = `removes ${trees.length ? `the worktree${trees.length === 1 ? '' : 's'} ${trees.join(', ')} and ` : ''}the folder`;
    return { ok: true, goes: [...(kills.length ? [`kills ${kills.join(', ')}`] : []), removes, ...ends].join('\n') };
  }

  // cleanupOutcome is a row's outcome from its line of the run: {ok, text}, cleaned up with what else
  // ended, or why not and the terminals killed before it failed.
  function cleanupOutcome(line) {
    if (!line) return { ok: false, text: 'Not cleaned up: the cleanup gave no answer for it' };
    const killed = list(line.killed), kills = killed.length ? `killed ${killed.join(', ')}` : '';
    if (!line.ok) return { ok: false, text: [str(line.reason).trim() || 'Not cleaned up', kills].filter(Boolean).join('; ') };
    const went = endLinesOf(line.belongings).filter(l => l.goes && l.kind !== 'terminals').map(l => l.text.split(': ')[0]);
    return { ok: true, text: ['Cleaned up', kills, went.length ? `ended ${went.join(', ')}` : ''].filter(Boolean).join('; ') };
  }

  // CLEANUP_LOST is the outcome of a row the run gave no answer for as its answer broke off: the server
  // goes on with a run whose client left.
  const CLEANUP_LOST = 'No answer: the connection broke, and the server may still be cleaning it up';

  // cleanupSummary is the toast of a run's lines ({path, ok, reason}) by the spaces' names (nameOf):
  // those cleaned up, by name when one or two, those not, the one's reason when one, then how many it
  // got no answer for (lost).
  function cleanupSummary(lines, nameOf = p => p, lost = 0) {
    const ok = list(lines).filter(l => l && l.ok).map(l => nameOf(l.path)), not = list(lines).filter(l => l && !l.ok);
    const parts = [];
    if (ok.length) parts.push(`Cleaned up ${ok.length <= 2 ? ok.join(' and ') : `${ok.length} review workspaces`}`);
    if (not.length === 1) parts.push(`${nameOf(not[0].path)} not: ${str(not[0].reason).split('\n')[0]}`);
    else if (not.length) parts.push(`${not.length} not cleaned up`);
    if (lost) parts.push(`no answer for ${lost === 1 ? '1 space' : `${lost} spaces`}: the connection broke, and the server may still be cleaning ${lost === 1 ? 'it' : 'them'} up`);
    const text = parts.join('; ');
    return text ? text[0].toUpperCase() + text.slice(1) : 'Nothing was cleaned up';
  }

  // ---- adds in the background (GET /api/reviews/adds)

  // An add is what Add PRs… hands the server (askspace's reviewadd.go): its Slack read, then each
  // card's pull requests read from GitHub, then, started, its review space and reviewer. The board
  // draws its cards from it while it runs, where they will land.
  const ADD_LIVE = ['reading', 'starting', 'failed'];
  const addsOf = answer => list(answer && answer.adds).filter(a => a && a.id);
  const liveCards = a => list(a.cards).map((c, i) => ({ c, i })).filter(({ c }) => c && ADD_LIVE.includes(c.state));

  // addRows are the rows the adds read of their PRs, as GET /api/prs/reviews/extra answers them: the
  // board takes them in beside its own, so a card fills in as each PR is read.
  function addRows(answer) {
    const out = new Map();
    for (const a of addsOf(answer)) for (const c of list(a.cards)) for (const p of list(c.prs)) if (p && p.row && p.row.url) out.set(normURL(p.row.url), p.row);
    return [...out.values()];
  }

  // addStubs are rows for the PRs a live add holds that nothing read yet (rows, the board's rows by
  // link, normalized): the link's repo and number and when the add began, adding saying how it stands,
  // so that the card shows where it will land, its rows' details to come; and, while its add is kept,
  // for a PR GitHub has none at the link (missing), which is added as a link.
  function addStubs(answer, rows) {
    const out = [], seen = new Set(rows);
    for (const a of addsOf(answer)) {
      const live = new Set(liveCards(a).map(x => x.c));
      for (const c of list(a.cards)) {
        if (!c || c.state === 'gone') continue;
        for (const p of list(c.prs)) {
          const n = normURL(p && p.url), m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i.exec(str(p && p.url));
          if (!m || seen.has(n) || (!live.has(c) && p.state !== 'missing')) continue;
          seen.add(n);
          out.push({ url: p.url, repo: m[1], number: +m[2], title: '', author: '', created: str(a.at), updated: str(a.at), additions: 0, deletions: 0, files: 0,
            draft: false, ci: '', labels: [], key: upper(c.key), reviews: [], adding: str(p.state) || 'reading' });
        }
      }
    }
    return out;
  }

  // addOf is how a card of the board stands in a live add, by its PRs' links: {id, index, state, step,
  // error, key, title, path, prs: link → state}, the first live card holding one of them; null for none.
  function addOf(answer, urls) {
    const mine = new Set(list(urls).map(normURL));
    for (const a of addsOf(answer)) {
      for (const { c, i } of liveCards(a)) {
        if (!list(c.prs).some(p => mine.has(normURL(p && p.url)))) continue;
        return { id: a.id, index: i, state: c.state, step: str(c.step), error: str(c.error), key: str(c.key), title: str(c.title), path: str(c.path),
          start: !!a.start, prs: Object.fromEntries(list(c.prs).map(p => [normURL(p.url), str(p.state)])) };
      }
    }
    return null;
  }

  // addSlacks are the adds whose Slack thread is still to be read, or whose read failed: a card each
  // until its thread is read, {id, link, state, error, mcp, at}.
  const addSlacks = answer => addsOf(answer).filter(a => a.slack && (a.slack.state === 'reading' || a.slack.state === 'failed'))
    .map(a => ({ id: a.id, link: str(a.slack.link), state: a.slack.state, error: str(a.slack.error), mcp: a.slack.mcp || null, at: str(a.at), start: !!a.start }));

  // addFolds are the adds whose Slack thread was read and that no page took onto the board yet: their
  // cards, as the pasted messages keep them, the Slack link with each.
  const addFolds = answer => addsOf(answer).filter(a => a.slack && a.slack.state === 'read' && !a.folded)
    .map(a => ({ id: a.id, groups: list(a.cards).filter(c => c && list(c.prs).length).map(c => ({ key: upper(c.key), title: str(c.title), urls: list(c.prs).map(p => p.url), slack: str(a.slack.link) })) }));

  // addHolding are the links the live adds hold, normalized: a page adds none of them again.
  const addHolding = answer => new Set(addsOf(answer).flatMap(a => liveCards(a).flatMap(({ c }) => list(c.prs).map(p => normURL(p && p.url)))));

  // addRuns reports whether an add still has a step to run: its worker, its Slack read, a card read
  // or started.
  const addRuns = a => !!a && (!!a.busy || (!!a.slack && a.slack.state === 'reading') || list(a.cards).some(c => c && (c.state === 'reading' || c.state === 'starting')));

  const plural = (n, word) => `${n} ${n === 1 ? word : word + 's'}`;
  const cardName = c => upper(c.key) || str(c.title) || prNameOf(list(c.prs)[0] && c.prs[0].url);
  const cardsOf = a => list(a && a.cards).map((c, index) => ({ c, index })).filter(({ c }) => c && c.state !== 'gone');
  // prsOf counts an add's PRs, those of yours left out (yours, as the board leaves them off);
  // yoursOf counts those.
  const isYours = p => !!p && p.state === 'yours';
  const countOf = (a, pick) => new Set(cardsOf(a).flatMap(({ c }) => list(c.prs).filter(pick).map(p => normURL(p && p.url)))).size;
  const prsOf = a => countOf(a, p => !isYours(p)), yoursOf = a => countOf(a, isYours);

  // addParts are an add's cards as its dialog lists them, each landing as it ends: {index, name,
  // title, state (reading, starting, read, started, failed, yours: a card of only your PRs), words}.
  function addParts(a) {
    return cardsOf(a).map(({ c, index }) => {
      const reading = list(c.prs).filter(p => p && p.state === 'reading').length;
      const words = c.state === 'reading' ? `Reading ${plural(reading || list(c.prs).length, 'PR')}…` : c.state === 'starting' ? 'Starting the review…'
        : c.state === 'started' ? (c.terminal ? 'Review started, its reviewer running' : 'Review started') : c.state === 'failed' ? addError(c) : c.state === 'yours' ? YOURS : 'On the review board';
      return { index, name: cardName(c), title: str(c.title), state: str(c.state), words };
    });
  }

  // addLine is an add's job line while it runs (CB.load.job): what (its bold words), step (what it is
  // at), and n of of its cards ended, the meter counting only for two cards or more.
  function addLine(a) {
    const parts = addParts(a), prs = prsOf(a);
    const what = a.slack && a.slack.state === 'reading' ? 'Adding the Slack thread\'s PRs' : `${a.start ? 'Adding and starting' : 'Adding'} ${plural(prs, 'PR')}`;
    const starting = parts.find(p => p.state === 'starting'), reading = parts.filter(p => p.state === 'reading');
    const step = a.slack && a.slack.state === 'reading' ? 'reading the thread' : starting ? `starting ${starting.name}'s review`
      : reading.length ? `reading ${reading.length === 1 ? reading[0].name : plural(reading.length, 'card')} from GitHub` : '';
    const of = parts.length > 1 ? parts.length : null;
    return { what, step, n: of ? parts.filter(p => !['reading', 'starting'].includes(p.state)).length : null, of };
  }

  // YOURS is what Add PRs… says of a PR of yours: the board leaves it off, as shownBy does.
  const YOURS = 'Yours · not for review';

  // isYoursRow says a row GitHub answered is a PR of yours.
  const isYoursRow = row => !!row && (!!row.mine || row.section === 'mine');

  // foundCounts are what Add PRs… found in a message (groups), by the rows GitHub answered (rows,
  // by link in lower case): its pull requests (n), the cards that will show (a card of only yours
  // none), and the links of yours.
  function foundCounts(groups, rows) {
    const mine = url => isYoursRow(rows.get(String(url).toLowerCase()));
    const urls = [...new Set(list(groups).flatMap(g => list(g.urls)))];
    return { n: urls.length, cards: list(groups).filter(g => list(g.urls).some(url => !mine(url))).length, yours: urls.filter(mine) };
  }

  // yoursWhy is why Add PRs… adds nothing when every PR it found is yours, '' otherwise: the dialog
  // says it whole under what it found, as addEnd says an add of only those ended.
  function yoursWhy(groups, rows) {
    const f = foundCounts(groups, rows);
    return !f.n || f.yours.length < f.n ? '' : `Nothing to add: ${f.n === 1 ? 'that PR is' : 'those PRs are'} yours, not for review`;
  }

  // workspaceOf is the path of the workspace of a ticket's key among items (CB.inventory's), its
  // review spaces left out, as Home's merge ladder finds it; '' for none.
  function workspaceOf(items, key) {
    const k = upper(key), it = k && list(items).find(i => i && upper(i.key) === k && i.kind !== 'review' && i.kind !== 'review-request' && i.path);
    return it ? it.path : '';
  }

  // addEnd is how an add ended, null while a step runs: kind done, failed (a card, or its Slack read,
  // stopped), or empty (its thread named no PR); the words that say it (a PR of yours left out, as
  // the board leaves it off), the reviews it started
  // ({index, name, path, run}), what stopped ({index (null for the Slack read), name, text}), and its
  // key, which a retry (tries) renews, so that each end it comes to is told once, in any tab.
  function addEnd(a) {
    if (!a || !a.id || addRuns(a)) return null;
    const key = `${a.id}:end:${+a.tries || 0}`, parts = cardsOf(a), sl = a.slack;
    if (sl && sl.state === 'empty') return { key, id: a.id, kind: 'empty', text: str(sl.error) || 'No PRs in that thread', started: [], failed: [] };
    const failed = sl && sl.state === 'failed'
      ? [{ index: null, name: 'The Slack thread', text: slackFailure({ ok: false, json: { error: sl.error, mcp: sl.mcp }, text: sl.error }) }]
      : parts.filter(({ c }) => c.state === 'failed').map(({ c, index }) => ({ index, name: cardName(c), text: addError(c) }));
    const started = parts.filter(({ c }) => c.state === 'started').map(({ c, index }) => ({ index, name: cardName(c), path: str(c.path), run: !!c.terminal }));
    const own = yoursOf(a), left = own ? ` · ${own} of yours left out` : '';
    let text;
    if (failed.length) text = `${failed.length === 1 ? '' : `${failed.length} of ${parts.length} cards stopped. `}${failed[0].name}: ${failed[0].text}`;
    else if (own && !prsOf(a)) text = `Nothing added: ${own === 1 ? 'that PR is' : 'those PRs are'} yours, not for review`;
    else if (!a.start) text = `Added ${plural(prsOf(a), 'PR')} to the review board${left}`;
    else if (started.length === 1) text = `Started ${started[0].name}'s review${started[0].run ? ', its reviewer running' : ''}${left}`;
    else text = `Started ${plural(started.length, 'review')}: ${started.map(s => s.name).join(', ')}${left}`;
    return { key, id: a.id, kind: failed.length ? 'failed' : 'done', text, start: !!a.start, started, failed };
  }

  // addError words why an add's card stopped, plainly: a start's failure as startError says it.
  function addError(c) {
    const e = str(c && c.error);
    return c && c.step === 'start' ? startError(e) : e || 'It stopped with no reason given.';
  }

  // prNameOf is a PR's short name, repo#n, of its link.
  const prNameOf = url => { const m = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/i.exec(str(url)); return m ? `${m[1]}#${m[2]}` : str(url); };

  // addAsk is what a page asks POST /api/reviews/adds for, of the groups picked from a message
  // (pastesOf), the board as it stands (onBoard, the links its cards hold now: link → card) and the
  // links a live add holds (holding): the groups of links new to the board, each with the review space
  // startRequest asks for (request(group)), and the cards a link already on the board is on, which the
  // add joins: started, their review starts with the add's; only added, they stay as they are.
  function addAsk(groups, { onBoard = new Map(), holding = new Set(), start = false, request = () => null } = {}) {
    const fresh = [], joined = new Map(), held = [];
    for (const g of list(groups)) {
      const urls = [];
      for (const url of list(g.urls)) {
        const n = normURL(url), c = onBoard.get(n);
        if (holding.has(n)) held.push(url);
        else if (c) joined.set(c.id, c);
        else urls.push(url);
      }
      if (urls.length) fresh.push({ key: upper(g.key), title: str(g.title), urls, request: start ? request({ ...g, urls }) : null });
    }
    const join = [...joined.values()];
    const startCards = start ? join.filter(c => !c.space) : [];
    return { fresh, join, held, groups: [...fresh, ...startCards.map(c => ({ key: upper(c.key), title: str(c.summary), urls: c.prs.map(p => p.url), request: request(c, true) }))] };
  }

  return { filtersText, inEffect, offPicks, jiraOff, laneFolded,
    IMPLEMENTATION, REVIEW, MODES, MERGED_DAYS, LANES, PRECEDENCE, SECTIONS,
    modeOf, normURL, spacesOf, heldBy, holderOf, prLane, shownBy, onBoard, mergedShown, extraOf, extraAsk, boardOf, rowsOf, cardCount, allCards, narrowed, chipCounts, hiddenCount,
    trackedOf, track, untrack, trackState, removal, restore, pruneTracked, mergedText, openRequest, spaceTip, linksText,
    reviewed, pasteOf, pastesOf, pastedOf, addPaste, unpaste, prunePasted, pasteMark, slackLinkOf,
    MERGED_REFUSAL, dropRule, place, unplace, placedOf, placedLane, prunePlaced, startRequest, startError, slackFailure, prFacts, ntKeyOf,
    addRows, addStubs, addOf, addSlacks, addFolds, addHolding, addRuns, addParts, addLine, addEnd, addError, addAsk, prNameOf,
    YOURS, isYoursRow, foundCounts, yoursWhy, workspaceOf,
    doneWhy, cleanupCandidates, cleanupLabel, CLEANUP_WHAT, CLEANUP_GOES, CLEANUP_KEEPS, cleanupWhy, cleanupPlan, cleanupOutcome, CLEANUP_LOST, cleanupSummary,
  };
})();

if (typeof module !== 'undefined') module.exports = reviewboardutil;
