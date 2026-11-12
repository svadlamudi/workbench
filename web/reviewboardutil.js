'use strict';
// reviewboardutil.js: pure helpers of the Board's Review mode (reviewboard.js), the pull requests you
// review in lanes, as GET /api/prs/reviews answers them and GET /api/askspaces lists the spaces that
// hold them: the Board's mode as the store keeps it (modeOf), the review and PR spaces and which of
// them holds a PR or a group (spacesOf, heldBy, holderOf), the lane a PR stands in (prLane) and
// whether it is on the board at all (onBoard), the cards in their lanes (boardOf), what Track, Untrack
// and Remove from review board keep (track, untrack, removal, pruneTracked, trackState), and the words
// of a card (mergedText, spaceTip, linksText). No DOM or reviewboard.js state, so the node tests load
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
  // SECTIONS are the Reviews list's sections whose PRs the board shows as they are: those that ask
  // your review, your team's, and those you reviewed. Your PRs are implementation work.
  const SECTIONS = ['needs', 'team', 'waiting', 'approved'];
  const SPACE_KINDS = ['review', 'pr'];

  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const at = t => { const n = Date.parse(t); return Number.isNaN(n) ? 0 : n; };
  const normURL = u => str(u).trim().replace(/\/+$/, '').toLowerCase();
  const upper = k => str(k).trim().toUpperCase();
  const mergedAt = pr => str(pr.merged) || str(pr.updated);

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
  // or your tracking it. Your own PRs never are, nor one you dismissed in the Reviews list until it
  // changes, nor a draft but one asking your review, held or tracked.
  function shownBy(pr, { spaces = [], tracked = {}, kept = {} } = {}) {
    if (!pr || pr.mine || pr.section === 'mine' || ru.dismissed(pr, kept)) return '';
    const held = heldBy(pr, spaces), mine = !!tracked && Object.hasOwn(tracked, pr.url);
    if (pr.draft && !pr.requested && !held && !mine) return '';
    return SECTIONS.includes(pr.section) || pr.myReview ? 'section' : held ? 'space' : mine ? 'tracked' : '';
  }

  // onBoard reports whether an open PR is on the board (shownBy).
  const onBoard = (pr, ctx) => !!shownBy(pr, ctx);

  // mergedShown are the answer's merged PRs on the board: merged within MERGED_DAYS of now, not
  // yours and not dismissed.
  function mergedShown(answer, { kept = {}, now = Date.now() } = {}) {
    const since = now - MERGED_DAYS * 864e5;
    return list(answer && answer.merged).filter(pr => pr && pr.url && !pr.mine && at(mergedAt(pr)) >= since && !ru.dismissed(pr, kept));
  }

  // cardOf is a card from a group (reviewsutil.groupsOf): its open PRs each with its lane and why it
  // shows, its merged PRs after them, newest first; its lane, the first of PRECEDENCE its open PRs
  // have, Merged without any; the space its Open shows and the review space Run reviewer runs in.
  function cardOf(g, merged, spaces, ctx) {
    const open = g.prs.map(pr => { const held = heldBy(pr, spaces); return { ...pr, state: prLane(pr, held), by: shownBy(pr, ctx) }; });
    const done = merged.map(pr => ({ ...pr, state: 'merged', by: 'merged' })).sort((x, y) => at(mergedAt(y)) - at(mergedAt(x)));
    const prs = [...open, ...done];
    const lane = PRECEDENCE.find(l => open.some(p => p.state === l)) || 'merged';
    const space = holderOf({ key: g.key, prs }, spaces);
    const created = prs.map(p => p.created).filter(at).sort((x, y) => at(x) - at(y))[0] || '';
    return {
      id: g.id, key: g.key, name: g.name, summary: g.summary, team: g.team, authors: [...new Set(prs.map(p => str(p.author)).filter(Boolean))],
      created, prs, lane, merged: done.length ? mergedAt(done[0]) : '',
      space: space ? { path: space.path, kind: space.kind } : null,
      review: space && space.kind === 'review' ? space.path : '',
    };
  }

  // boardOf is the review board: its lanes in their order, each {id, name, hint, folded, count,
  // cards}, the cards of the open lanes oldest first, those of Merged by when they merged, newest
  // first. A group of a ticket is a card whatever lane its PRs stand in, the merged PRs of a ticket
  // with an open one on its card, as the Reviews list groups them; a PR of no ticket its own card.
  // folds ({lane: true}) folds lanes; a lane folds to a strip whatever it holds. The team chips do not
  // narrow it: it is your own review work.
  function boardOf(answer, { marks = [], tracked = {}, kept = {}, folds = {}, now = Date.now() } = {}) {
    const spaces = spacesOf(marks), ctx = { spaces, tracked, kept };
    const open = list(answer && answer.prs).filter(pr => onBoard(pr, ctx));
    const groups = ru.groupsOf(open, { sort: 'age' });
    const done = mergedShown(answer, { kept, now });
    const byKey = new Map(groups.map(g => [g.id, []]));
    const alone = [];
    for (const pr of done) {
      const id = pr.key || pr.url;
      if (byKey.has(id)) byKey.get(id).push(pr); else alone.push(pr);
    }
    const cards = [...groups.map(g => cardOf(g, byKey.get(g.id), spaces, ctx)),
      ...ru.groupsOf(alone).map(g => cardOf({ ...g, prs: [] }, g.prs, spaces, ctx))];
    return LANES.map(l => {
      const mine = cards.filter(c => c.lane === l.id);
      if (l.id === 'merged') mine.sort((x, y) => at(y.merged) - at(x.merged) || x.id.localeCompare(y.id));
      return { ...l, folded: !!(folds && folds[l.id]), count: mine.length, cards: mine };
    });
  }

  // cardCount is how many cards the board shows, Merged's aside: the review work in hand.
  const cardCount = lanes => list(lanes).filter(l => l.id !== 'merged').reduce((n, l) => n + l.count, 0);

  // trackedOf is the tracked PRs as the store kept them (reviews.tracked, url → true).
  function trackedOf(stored) {
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter(([u, on]) => u && on === true));
  }

  // track is the tracked PRs with prs' added; untrack without them.
  const track = (tracked, prs) => ({ ...trackedOf(tracked), ...Object.fromEntries(list(prs).map(p => [p.url, true])) });
  const untrack = (tracked, prs) => { const drop = new Set(list(prs).map(p => p.url)); return Object.fromEntries(Object.entries(trackedOf(tracked)).filter(([u]) => !drop.has(u))); };

  // trackState is what the Reviews list's Track offers a group: 'tracked' while you track every PR
  // of it (Untrack), 'shown' while the board shows it anyway (its section, your review of it or a
  // space; nothing to offer), else 'off' (Add to review board).
  function trackState(group, { marks = [], tracked = {}, kept = {} } = {}) {
    const prs = list(group && group.prs), t = trackedOf(tracked);
    if (prs.length && prs.every(p => Object.hasOwn(t, p.url))) return 'tracked';
    const ctx = { spaces: spacesOf(marks), tracked: {}, kept };
    return prs.some(p => onBoard(p, ctx)) ? 'shown' : 'off';
  }

  // removal is what Remove from review board keeps for a card: its PRs no longer tracked, and those
  // the board would show anyway (by their section, a space or as merged) dismissed as the Reviews
  // list's Dismiss does, until they change; {tracked, kept}.
  function removal(card, tracked, kept, now = Date.now()) {
    let k = { ...(kept || {}) };
    for (const pr of list(card && card.prs)) if (pr.by && pr.by !== 'tracked') k = ru.dismiss(k, pr, now);
    return { tracked: untrack(tracked, list(card && card.prs)), kept: k };
  }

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
  // ticket's review space with every PR of the ticket the answer lists, a lone PR its PR space.
  const openRequest = (card, answer) => ru.spaceRequest({ key: card.key, name: card.name, prs: card.prs }, answer);

  // spaceTip says what a card's Open or Open review workspace does.
  function spaceTip(card, answer) {
    if (!card.space) return ru.spaceTip({ key: card.key, name: card.name, prs: card.prs }, answer);
    const name = card.space.path.slice(card.space.path.lastIndexOf('/') + 1);
    return `Show ${name}, the ${card.space.kind === 'review' ? 'review' : 'PR'} space that holds ${card.key || card.name}`;
  }

  // linksText is a card's PRs' links, a line each, as Copy links copies them.
  const linksText = card => list(card && card.prs).map(p => p.url).join('\n');

  return {
    IMPLEMENTATION, REVIEW, MODES, MERGED_DAYS, LANES, PRECEDENCE, SECTIONS,
    modeOf, normURL, spacesOf, heldBy, holderOf, prLane, shownBy, onBoard, mergedShown, boardOf, cardCount,
    trackedOf, track, untrack, trackState, removal, pruneTracked, mergedText, openRequest, spaceTip, linksText,
  };
})();

if (typeof module !== 'undefined') module.exports = reviewboardutil;
