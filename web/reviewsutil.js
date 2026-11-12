'use strict';
// reviewsutil.js: pure helpers of the Dashboard's Reviews view (reviews.js), the open pull requests of
// others to review, as GET /api/prs/reviews answers them: the view's choices as the store keeps them
// (prefsOf), the team chips and what pressing one does (teamChips, toggleTeam), the filters (a PR's
// team, the ticket box, CI, drafts, the PRs dismissed until they change), the sections in their order
// with the PRs grouped by ticket or by team and sorted by age or size (sectionsOf), the words of a
// line (ageText, sizeText, ciOf, reviewChip, groupHead), the notes over the list (notesOf), the Reviews
// tab's count (badgeCount) and what Open review workspace asks for (spaceRequest). No DOM or
// reviews.js state, so the node tests load it; the browser sees it as the global reviewsutil.

const reviewsutil = (() => {
  // SECTIONS are the view's sections in their order: the server's section of each PR (reviews.go), its
  // heading, and whether it starts folded. Other teams lists only what a team chip beyond yours shows.
  const SECTIONS = [
    { id: 'needs', name: 'Needs your review', folded: false },
    { id: 'team', name: 'Your team', folded: false },
    { id: 'waiting', name: 'Waiting on author', folded: false },
    { id: 'approved', name: 'Approved', folded: false },
    { id: 'mine', name: 'Your PRs', folded: true },
    { id: 'other', name: 'Other teams', folded: false },
  ];
  // PERSONAL are the sections of the PRs that concern you whoever's team they are: asking your review,
  // reviewed by you, or yours. They show while your team's chip is pressed.
  const PERSONAL = ['needs', 'waiting', 'approved', 'mine'];
  const GROUPS = ['ticket', 'team'];
  const SORTS = ['age', 'size'];
  const CIS = ['all', 'pass', 'fail'];
  const ALL = '*';          // the All chip's id: every team
  const NO_TEAM = 'No team';
  const MAX_URLS = 40;      // the PRs a review space takes at once (askspace.go)
  const DEFAULTS = { group: 'ticket', sort: 'age', reverse: false, teams: null, ticket: '', ci: 'all', drafts: false };

  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const at = t => { const n = Date.parse(t); return Number.isNaN(n) ? 0 : n; };
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const uniq = xs => [...new Set(xs.filter(Boolean))];
  const shortRepo = repo => str(repo).slice(str(repo).lastIndexOf('/') + 1);
  const teamId = pr => str(pr && pr.team && pr.team.id);
  const myTeamId = a => str(a && a.myTeam && a.myTeam.id);
  const sizeOf = pr => (+pr.additions || 0) + (+pr.deletions || 0);

  // prefsOf is the view's choices as the store kept them (reviews.prefs), each one checked, the
  // defaults for what is missing or unknown: grouped by ticket, by age oldest first, every CI, no
  // drafts. teams null is the default chips, your team's.
  function prefsOf(stored) {
    const s = stored && typeof stored === 'object' ? stored : {};
    return {
      group: GROUPS.includes(s.group) ? s.group : DEFAULTS.group,
      sort: SORTS.includes(s.sort) ? s.sort : DEFAULTS.sort,
      reverse: s.reverse === true,
      teams: !Array.isArray(s.teams) ? null : s.teams.includes(ALL) ? [ALL] : [...new Set(s.teams.map(str))],
      ticket: str(s.ticket),
      ci: CIS.includes(s.ci) ? s.ci : DEFAULTS.ci,
      drafts: s.drafts === true,
    };
  }

  // picked is the teams the chips show: those pressed, else your team's (none without one).
  function picked(prefs, answer) {
    if (prefs && Array.isArray(prefs.teams)) return prefs.teams;
    const mine = myTeamId(answer);
    return mine ? [mine] : [];
  }

  // teamChips are the chips over the list: All, then every team the answer saw with its count, yours
  // first and No team last, each pressed or not.
  function teamChips(answer, prefs) {
    const on = new Set(picked(prefs, answer)), all = on.has(ALL), mine = myTeamId(answer);
    const seen = new Map(list(answer && answer.teams).map(t => [str(t.id), { id: str(t.id), name: str(t.name) || (t.id ? str(t.id) : NO_TEAM), count: +t.count || 0 }]));
    for (const pr of list(answer && answer.prs)) {
      const id = teamId(pr);
      if (!seen.has(id)) seen.set(id, { id, name: id ? str(pr.team.name) || id : NO_TEAM, count: 0 });
    }
    if (!list(answer && answer.teams).length) for (const pr of list(answer && answer.prs)) seen.get(teamId(pr)).count++;
    const rank = t => (t.id === mine && mine ? 0 : t.id === '' ? 2 : 1);
    const teams = [...seen.values()].filter(t => t.id === '' ? t.count > 0 : true)
      .sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name))
      .map(t => ({ ...t, mine: !!mine && t.id === mine, on: !all && on.has(t.id) }));
    return [{ id: ALL, name: 'All', count: list(answer && answer.prs).length, mine: false, on: all }, ...teams];
  }

  // toggleTeam is the teams pressed once chip id is pressed or let go: All alone or back to your team,
  // a team added to or taken from those pressed (All let go first).
  function toggleTeam(prefs, answer, id) {
    const now = picked(prefs, answer);
    if (id === ALL) return now.includes(ALL) ? picked({ teams: null }, answer) : [ALL];
    const base = now.filter(t => t !== ALL);
    return base.includes(id) ? base.filter(t => t !== id) : [...base, id];
  }

  // teamPasses reports whether a PR's team is shown: All, its team pressed, or one of yours (PERSONAL)
  // while your team's chip is, or always when you have no team.
  function teamPasses(pr, teams, mine) {
    if (teams.includes(ALL) || teams.includes(teamId(pr))) return true;
    return PERSONAL.includes(pr.section) && (!mine || teams.includes(mine));
  }

  // ticketPasses reports whether a PR matches the ticket box: its key, its ticket's summary or its
  // title holds what is typed, case aside.
  function ticketPasses(pr, q) {
    const words = str(q).trim().toLowerCase();
    if (!words) return true;
    return [pr.key, pr.ticket && pr.ticket.summary, pr.title, `${shortRepo(pr.repo)}#${pr.number}`].some(s => str(s).toLowerCase().includes(words));
  }

  // ciPasses reports whether a PR's checks pass the CI filter: every PR, or those passing, or failing.
  const ciPasses = (pr, ci) => ci === 'pass' ? pr.ci === 'pass' : ci === 'fail' ? pr.ci === 'fail' : true;

  // dismissed reports whether a PR was dismissed and has not changed since: its updated time no newer
  // than the one kept as it was dismissed (reviews.dismissed, url → time).
  function dismissed(pr, kept) {
    const t = kept && Object.hasOwn(kept, pr.url) ? kept[pr.url] : '';
    return !!t && at(pr.updated) <= at(t);
  }

  // dismiss is the dismissals with pr's added, kept with its updated time (now's without one).
  const dismiss = (kept, pr, now = Date.now()) => ({ ...(kept || {}), [pr.url]: str(pr.updated) || new Date(now).toISOString() });
  // undismiss is the dismissals without pr's.
  const undismiss = (kept, pr) => Object.fromEntries(Object.entries(kept || {}).filter(([u]) => u !== pr.url));
  // pruneDismissed drops the dismissals of the PRs an answer no longer lists (merged or closed), or
  // those that changed since, which show again anyway.
  function pruneDismissed(kept, prs) {
    const by = new Map(list(prs).map(p => [p.url, p]));
    return Object.fromEntries(Object.entries(kept || {}).filter(([u]) => by.has(u) && dismissed(by.get(u), kept)));
  }

  // shownPRs are the answer's PRs the filters let through: the teams picked, the ticket box, CI and
  // drafts; the dismissed ones too with showDismissed, else not.
  function shownPRs(answer, prefs, { kept = {}, showDismissed = false } = {}) {
    const teams = picked(prefs, answer), mine = myTeamId(answer);
    return list(answer && answer.prs).filter(pr => teamPasses(pr, teams, mine) && ticketPasses(pr, prefs.ticket) && ciPasses(pr, prefs.ci) &&
      (prefs.drafts || !pr.draft) && (showDismissed || !dismissed(pr, kept)));
  }

  // dismissedCount is how many PRs the filters would show but for their dismissal.
  const dismissedCount = (answer, prefs, kept) => shownPRs(answer, prefs, { kept, showDismissed: true }).filter(pr => dismissed(pr, kept)).length;

  // cmpPR orders PRs by the sort: the oldest first by age, the largest first by size, the URL breaking
  // ties; reverse turns it round.
  function cmpPR(sort, reverse) {
    const sign = reverse ? -1 : 1;
    return (x, y) => sign * (sort === 'size' ? sizeOf(y) - sizeOf(x) : at(x.created) - at(y.created)) || str(x.url).localeCompare(str(y.url));
  }

  // groupsOf groups PRs by ticket, a PR of no ticket its own group, each sorted as the PRs are and the
  // groups by their oldest PR's age or their total size: {id, key, name, summary, repos, authors, prs,
  // created (the oldest), size, team}.
  function groupsOf(prs, { sort = 'age', reverse = false } = {}) {
    const by = new Map();
    for (const pr of list(prs)) {
      const id = pr.key || pr.url;
      if (!by.has(id)) by.set(id, []);
      by.get(id).push(pr);
    }
    const cmp = cmpPR(sort, reverse);
    const groups = [...by.entries()].map(([id, ps]) => {
      ps.sort(cmp);
      const first = ps[0];
      const created = ps.map(p => p.created).filter(at).sort((x, y) => at(x) - at(y))[0] || '';
      return {
        id, key: str(first.key), name: first.key || `${shortRepo(first.repo)}#${first.number}`,
        summary: first.key ? str(first.ticket && first.ticket.summary) : str(first.title),
        repos: uniq(ps.map(p => shortRepo(p.repo))), authors: uniq(ps.map(p => str(p.author))), prs: ps,
        created, size: ps.reduce((n, p) => n + sizeOf(p), 0), team: first.team || { id: '', name: '' },
      };
    });
    // a group compares as a PR would: its oldest PR's created, its total size
    return groups.sort((x, y) => cmp({ created: x.created, additions: x.size, url: x.id }, { created: y.created, additions: y.size, url: y.id }));
  }

  // teamsOf splits ticket groups by team: yours first, the others by name, No team last.
  function teamsOf(groups, mine) {
    const by = new Map();
    for (const g of groups) {
      const id = str(g.team && g.team.id);
      if (!by.has(id)) by.set(id, { id, name: id ? str(g.team.name) || id : NO_TEAM, mine: !!mine && id === mine, groups: [] });
      by.get(id).groups.push(g);
    }
    const rank = t => (t.mine ? 0 : t.id === '' ? 2 : 1);
    return [...by.values()].sort((x, y) => rank(x) - rank(y) || x.name.localeCompare(y.name));
  }

  // sectionsOf is what the view lists: the sections in their order, each with its PRs' count, its
  // ticket groups and, grouped by team, its teams holding them; folded as folds says, else as it
  // starts. Needs your review is there even when empty (its empty line says so); the others only
  // with a PR.
  function sectionsOf(answer, prefs, { kept = {}, showDismissed = false, folds = {} } = {}) {
    const prs = shownPRs(answer, prefs, { kept, showDismissed }), mine = myTeamId(answer);
    return SECTIONS.map(s => {
      const ps = prs.filter(p => p.section === s.id);
      const groups = groupsOf(ps, prefs);
      return {
        id: s.id, name: s.name, count: ps.length, folded: folds && Object.hasOwn(folds, s.id) ? !!folds[s.id] : s.folded,
        groups, teams: prefs.group === 'team' ? teamsOf(groups, mine) : null,
      };
    }).filter(s => s.count || s.id === 'needs');
  }

  // badgeCount is the Reviews tab's count: the PRs needing your review the view shows, drafts and
  // dismissed ones aside, whatever the ticket box and CI filter hold.
  function badgeCount(answer, prefs, kept) {
    const p = { ...prefs, ticket: '', ci: 'all', drafts: false };
    return shownPRs(answer, p, { kept }).filter(pr => pr.section === 'needs').length;
  }

  // ageText is how long ago t was, in its largest unit: 12m, 5h, 3d, 6w; '' for no time.
  function ageText(t, now = Date.now()) {
    const ms = at(t);
    if (!ms) return '';
    const m = Math.max(0, Math.floor((now - ms) / 60000));
    if (m < 60) return `${m}m`;
    if (m < 60 * 24) return `${Math.floor(m / 60)}h`;
    const d = Math.floor(m / (60 * 24));
    return d < 14 ? `${d}d` : `${Math.floor(d / 7)}w`;
  }

  // ageTone colours an age: waiting on a review over two days warns, over a week is bad.
  function ageTone(t, now = Date.now()) {
    const d = (now - at(t)) / 86400000;
    return !at(t) ? '' : d > 7 ? 'bad' : d > 2 ? 'warn' : '';
  }

  // sizeText is a PR's lines added and deleted, +120/-4.
  const sizeText = pr => `+${+pr.additions || 0}/-${+pr.deletions || 0}`;

  // ciOf is a PR's checks as its dot says them: {tone, text}; none for a PR with no checks.
  function ciOf(pr) {
    return { pass: { tone: 'ok', text: 'Checks pass' }, fail: { tone: 'bad', text: 'Checks fail' }, pending: { tone: 'warn', text: 'Checks running' } }[pr.ci] ||
      { tone: '', text: 'No checks' };
  }

  // reviewChip is where your review of a PR stands: {text, tone, tip}, null when there is nothing to
  // say (never reviewed, not asked).
  function reviewChip(pr, now = Date.now()) {
    const since = pr.myReviewAt ? ` ${ageText(pr.myReviewAt, now)} ago` : '';
    if (pr.mine) return null;
    if (pr.requested && pr.reRequested) return { text: 're-requested', tone: 'warn', tip: `Your review is asked for again since your review${since}` };
    if (pr.myReview && pr.pushedSinceMyReview) return { text: 'pushed since', tone: 'info', tip: `New commits since your review${since}` };
    if (pr.myReview === 'APPROVED') return { text: 'approved', tone: 'ok', tip: `You approved it${since}` };
    if (pr.myReview === 'CHANGES_REQUESTED') return { text: 'changes asked', tone: 'warn', tip: `You requested changes${since}` };
    if (pr.myReview === 'COMMENTED') return { text: 'commented', tone: '', tip: `You commented${since}` };
    if (pr.requested) return { text: 'requested', tone: 'warn', tip: 'Your review is requested, of you or a team of yours' };
    return null;
  }

  // decisionText is GitHub's review decision in words, '' for none.
  const decisionText = d => ({ APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', REVIEW_REQUIRED: 'Review required' })[d] || '';

  // authorTip is what a PR's author says on hover: who, a bot or not, and their PR's team and where it
  // came from: review_teams' team of the author, or the ticket's Jira team.
  function authorTip(pr) {
    const who = pr.authorBot ? `${str(pr.author)}, a bot` : str(pr.author);
    const team = str(pr.team && pr.team.name) || str(pr.team && pr.team.id);
    if (!team) return `${who} · no team: review_teams leaves the author out and the ticket has none`;
    return `${who} · ${team}, ${pr.teamBy === 'author' ? 'the author\'s team in review_teams' : 'the ticket\'s team in Jira'}`;
  }

  // groupHead is a group's head as words: the key or repo#n, then its ticket's summary (a lone PR's
  // title), its repos and its authors; {name, summary, repos, authors}.
  const groupHead = g => ({ name: g.name, summary: g.summary, repos: g.repos.join(', '), authors: g.authors.join(', ') });

  // fetchedText says when the answer was fetched: just now, N min ago, N h ago, N d ago.
  function fetchedText(fetched, now = Date.now()) {
    const ms = at(fetched);
    if (!ms) return 'not fetched yet';
    const m = Math.max(0, Math.round((now - ms) / 60000));
    return m < 1 ? 'fetched just now' : m < 60 ? `fetched ${m} min ago` : m < 48 * 60 ? `fetched ${Math.floor(m / 60)} h ago` : `fetched ${Math.floor(m / 1440)} d ago`;
  }

  // notesOf are the notes over the list: the last fetch's failure (the rows are older), teams unknown
  // without Jira, Jira's failure to name some tickets' teams, your team unset or unknown, and more open
  // PRs in the orgs than were fetched (with GitHub's search of them); each {tone, text, link?}.
  function notesOf(answer) {
    const a = answer || {}, notes = [];
    if (a.error) notes.push({ tone: 'bad', text: `The last fetch failed: ${a.error}${list(a.prs).length ? '. These are the PRs from before.' : ''}` });
    if (a.jira === false && !a.myTeam && !list(a.prs).some(teamId)) {
      notes.push({ tone: 'warn', text: 'Teams are unknown: Jira is off or no team field is set (jira_fields.team), and review_teams lists no authors, so every PR is No team.' });
    } else {
      if (a.jiraError) notes.push({ tone: 'warn', text: `Jira could not name every ticket's team (${a.jiraError}), so some PRs show as No team.` });
      if (!a.myTeam) notes.push({ tone: 'warn', text: 'Your team is not set or not known (jira_team, or a review_teams team that lists you), so Your team lists nothing: pick teams with the chips.' });
    }
    if (a.more) notes.push({ tone: 'warn', text: 'The orgs have more open pull requests than were fetched; the oldest are left out.', link: { href: str(a.more), text: 'See them all on GitHub' } });
    return notes;
  }

  // fetching reports whether the server is fetching the list and has none to show yet.
  const fetching = answer => !!(answer && answer.refreshing) && !list(answer.prs).length;

  // emptyText says why a section lists nothing: what hides its PRs, else that nothing is there.
  function emptyText(answer, prefs, kept) {
    if (fetching(answer)) return 'Fetching the open pull requests from GitHub…';
    if (!list(answer && answer.prs).length) return 'No open pull requests to review.';
    const hidden = dismissedCount(answer, prefs, kept);
    const filtered = !!str(prefs.ticket).trim() || prefs.ci !== 'all';
    return filtered ? 'Nothing matches the filters.' : hidden ? `Nothing needs your review but ${plural(hidden, 'dismissed PR')}.` : 'Nothing needs your review.';
  }

  // spaceRequest is what Open review workspace posts for a group (POST /api/askspaces): the review
  // space of its ticket with every open PR of that ticket the answer lists (up to MAX_URLS), or for a
  // PR of no ticket that PR's own space.
  function spaceRequest(group, answer) {
    if (!group.key) return { kind: 'pr', url: group.prs[0].url };
    const urls = uniq(list(answer && answer.prs).filter(p => p.key === group.key).map(p => p.url).concat(group.prs.map(p => p.url)));
    return { kind: 'review', key: group.key, urls: urls.slice(0, MAX_URLS) };
  }

  // spaceTip says what Open review workspace does for a group.
  function spaceTip(group, answer) {
    const r = spaceRequest(group, answer);
    return r.kind === 'pr' ? `Open ${group.name}'s PR space at its head, beside a read-only agent`
      : `Open ${r.key}'s review space: a worktree per PR at its head (${plural(r.urls.length, 'PR')}), beside a read-only agent`;
  }

  return {
    SECTIONS, PERSONAL, GROUPS, SORTS, CIS, ALL, NO_TEAM, MAX_URLS, DEFAULTS,
    prefsOf, picked, teamChips, toggleTeam, teamPasses, ticketPasses, ciPasses, dismissed, dismiss, undismiss, pruneDismissed, shownPRs, dismissedCount,
    groupsOf, teamsOf, sectionsOf, badgeCount, fetching, ageText, ageTone, sizeText, ciOf, reviewChip, decisionText, authorTip, groupHead, fetchedText, notesOf, emptyText,
    spaceRequest, spaceTip, shortRepo,
  };
})();

if (typeof module !== 'undefined') module.exports = reviewsutil;
