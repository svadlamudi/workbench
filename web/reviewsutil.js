'use strict';
// reviewsutil.js: pure helpers of the pull requests of others to review, as GET /api/prs/reviews
// answers them, which the Board's Review mode (reviewboard.js, reviewboardutil.js) shows: the filters
// over it as the store keeps them (prefsOf), the team chips and what pressing one does (teamChips,
// toggleTeam), the filters themselves (a PR's team, the search box, CI, the PRs dismissed until they
// change), the PRs grouped by ticket or by a sub-task's parent (cardKey, groupsOf), the words of a PR
// (ageText, ciOf, reviewChip, reviewersOf), the notes over the board (notesOf), the Review mode's count (badgeCount) and what Open review workspace
// asks for (spaceRequest). No DOM or reviewboard.js state, so the node tests load it; the browser sees
// it as the global reviewsutil.

const reviewsutil = (() => {
  // PERSONAL are the server's sections (reviewlist.go) of the PRs that concern you whoever's team they
  // are: asking your review, reviewed by you, or yours. They show while your team's chip is pressed.
  const PERSONAL = ['needs', 'waiting', 'approved', 'mine'];
  const CIS = ['all', 'pass', 'fail'];
  // CARDS are what a card of the board holds: a ticket's PRs, or a parent's, a sub-task's PRs on its
  // parent's card. ROWS split the board into rows of lanes: none, an epic's, or a team's.
  const CARDS = ['ticket', 'parent'];
  const ROWS = ['none', 'epic', 'team'];
  const ALL = '*';          // the All chip's id: every team
  const NO_TEAM = 'No team';
  const MAX_URLS = 40;      // the PRs a review space takes at once (askspace.go)
  const DEFAULTS = { teams: null, ticket: '', ci: 'all', drafts: false, unreviewed: false, card: 'ticket', rows: 'none' };

  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const at = t => { const n = Date.parse(t); return Number.isNaN(n) ? 0 : n; };
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const uniq = xs => [...new Set(xs.filter(Boolean))];
  const shortRepo = repo => str(repo).slice(str(repo).lastIndexOf('/') + 1);
  const teamId = pr => str(pr && pr.team && pr.team.id);
  const myTeamId = a => str(a && a.myTeam && a.myTeam.id);

  // prefsOf is the filters as the store kept them (reviews.prefs), each one checked, the defaults for
  // what is missing or unknown: no search, every CI, no drafts, a card per ticket, no rows. teams null
  // is the default chips, your team's.
  function prefsOf(stored) {
    const s = stored && typeof stored === 'object' ? stored : {};
    return {
      teams: !Array.isArray(s.teams) ? null : s.teams.includes(ALL) ? [ALL] : [...new Set(s.teams.map(str))],
      ticket: str(s.ticket),
      ci: CIS.includes(s.ci) ? s.ci : DEFAULTS.ci,
      drafts: s.drafts === true,
      unreviewed: s.unreviewed === true,
      card: CARDS.includes(s.card) ? s.card : DEFAULTS.card,
      rows: ROWS.includes(s.rows) ? s.rows : DEFAULTS.rows,
    };
  }

  // picked is the teams the chips show: those pressed, else your team's (none without one).
  function picked(prefs, answer) {
    if (prefs && Array.isArray(prefs.teams)) return prefs.teams;
    const mine = myTeamId(answer);
    return mine ? [mine] : [];
  }

  // teamChips are the team chips: All, then every team the answer saw with its count, yours first and
  // No team last, each pressed or not. counts ({team id: n}, '*' for All) replaces the answer's counts.
  function teamChips(answer, prefs, counts = null) {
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
      .map(t => ({ ...t, count: counts ? +counts[t.id] || 0 : t.count, mine: !!mine && t.id === mine, on: !all && on.has(t.id) }));
    return [{ id: ALL, name: 'All', count: counts ? +counts[ALL] || 0 : list(answer && answer.prs).length, mine: false, on: all }, ...teams];
  }

  // toggleTeam is the teams pressed once chip id is pressed or let go: All alone or back to your team,
  // a team added to or taken from those pressed (All let go first); the last one let go is All, never
  // none, which would empty every lane.
  function toggleTeam(prefs, answer, id) {
    const now = picked(prefs, answer);
    if (id === ALL) return now.includes(ALL) ? picked({ teams: null }, answer) : [ALL];
    const base = now.filter(t => t !== ALL);
    const next = base.includes(id) ? base.filter(t => t !== id) : [...base, id];
    return next.length ? next : [ALL];
  }

  // teamPasses reports whether a PR's team is shown: All, its team pressed, or one that concerns you
  // (personal: PERSONAL by default) while your team's chip is, or always when you have no team.
  function teamPasses(pr, teams, mine, personal = PERSONAL.includes(pr.section)) {
    if (teams.includes(ALL) || teams.includes(teamId(pr))) return true;
    return personal && (!mine || teams.includes(mine));
  }

  // ticketPasses reports whether a PR matches the search box: its key, its ticket's summary, its
  // parent's or epic's key or summary, its title, repo#n or its author holds what is typed, case aside.
  function ticketPasses(pr, q) {
    const words = str(q).trim().toLowerCase();
    if (!words) return true;
    const t = pr.ticket || {}, up = [t.parent, t.epic].filter(Boolean).flatMap(r => [r.key, r.summary]);
    return [pr.key, t.summary, ...up, pr.title, `${shortRepo(pr.repo)}#${pr.number}`, pr.author].some(s => str(s).toLowerCase().includes(words));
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

  // byAge orders PRs, or groups by their oldest PR, oldest first, the URL (a group's id) breaking ties.
  const byAge = (x, y) => at(x.created) - at(y.created) || str(x.url || x.id).localeCompare(str(y.url || y.id));

  // parentOf is the ticket above a PR's when that is no epic (a sub-task's story), else null.
  const parentOf = pr => { const p = pr && pr.ticket && pr.ticket.parent; return p && p.key && !p.epic ? p : null; };
  // epicOf is a PR's ticket's epic, else null.
  const epicOf = pr => (pr && pr.ticket && pr.ticket.epic && pr.ticket.epic.key ? pr.ticket.epic : null);

  // cardKey is the key of the card a PR is on: its ticket's, or with card 'parent' its parent's when
  // its ticket has one that is no epic; '' for a PR of no ticket.
  // groupId is the group a PR goes in: the one a pasted message put it in (reviewboardutil.pasteMark),
  // else its cardKey; '' for one of its own.
  const groupId = (pr, card = 'ticket') => str(pr.group) || cardKey(pr, card);

  const cardKey = (pr, card = 'ticket') => str((card === 'parent' && parentOf(pr) ? parentOf(pr).key : pr.key) || '');

  // groupsOf groups PRs by ticket (cardKey: by parent with card 'parent'), a PR of no ticket its own
  // group, the PRs of each and the groups oldest first: {id, key, name, summary, repos, authors, prs,
  // created (the oldest), team, epic}; a parent's group is named and summed up as its parent. PRs a
  // pasted message grouped (groupId) go together, named by its key and summed up by its title.
  function groupsOf(prs, { card = 'ticket' } = {}) {
    const by = new Map();
    for (const pr of list(prs)) {
      const id = groupId(pr, card) || pr.url;
      if (!by.has(id)) by.set(id, []);
      by.get(id).push(pr);
    }
    const groups = [...by.entries()].map(([id, ps]) => {
      ps.sort(byAge);
      const first = ps[0], pasted = ps.find(p => p.group);
      const key = pasted ? str(pasted.groupKey) : cardKey(first, card), up = !pasted && key && key !== first.key ? parentOf(first) : null;
      const created = ps.map(p => p.created).filter(at).sort((x, y) => at(x) - at(y))[0] || '';
      const named = key ? ps.find(p => p.ticket && p.key === key) : null;
      const summary = pasted ? str(pasted.groupTitle) || str(named && named.ticket.summary) || str(first.title)
        : up ? str(up.summary) : key ? str(first.ticket && first.ticket.summary) : str(first.title);
      return {
        id, key, name: key || `${shortRepo(first.repo)}#${first.number}`,
        summary,
        repos: uniq(ps.map(p => shortRepo(p.repo))), authors: uniq(ps.map(p => str(p.author))), prs: ps,
        created, team: first.team || { id: '', name: '' }, epic: ps.map(epicOf).find(Boolean) || null,
      };
    });
    return groups.sort(byAge);
  }

  // badgeCount is the Review mode's count: the PRs that ask your review, drafts and dismissed ones
  // aside, whatever the filters hold.
  const badgeCount = (answer, kept) => list(answer && answer.prs).filter(pr => pr.section === 'needs' && !pr.draft && !dismissed(pr, kept)).length;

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

  // ciOf is a PR's checks as its dot says them: {tone, text}; none for a PR with no checks.
  function ciOf(pr) {
    return { pass: { tone: 'ok', text: 'Checks pass' }, fail: { tone: 'bad', text: 'Checks fail' }, pending: { tone: 'warn', text: 'Checks running' } }[pr.ci] ||
      { tone: '', text: 'No checks' };
  }

  // reviewChip is where your review of a PR stands: {text, tone, tip}, null when there is nothing to
  // say (never reviewed, not asked).
  function reviewChip(pr, now = Date.now()) {
    // your review is a moment: the one clock, paneutil.when ("since your review Wed 14:19")
    const since = pr.myReviewAt ? ` ${clock().when(Math.min(at(pr.myReviewAt) || now, now), now)}` : '';
    if (pr.mine) return null;
    if (pr.requested && pr.reRequested) return { text: 're-requested', tone: 'warn', tip: `Your review is asked for again since your review${since}` };
    if (pr.myReview && pr.pushedSinceMyReview) return { text: 'pushed since', tone: 'info', tip: `New commits since your review${since}` };
    if (pr.myReview === 'APPROVED') return { text: 'approved', tone: 'ok', tip: `You approved it${since}` };
    if (pr.myReview === 'CHANGES_REQUESTED') return { text: 'changes asked', tone: 'warn', tip: `You requested changes${since}` };
    if (pr.myReview === 'COMMENTED') return { text: 'commented', tone: '', tip: `You commented${since}` };
    if (pr.requested) return { text: 'requested', tone: 'warn', tip: 'Your review is requested, of you or a team of yours' };
    return null;
  }

  // reviewersOf is who else reviewed a PR, by each one's latest review (the server leaves you and its
  // author out): {approved, changes, commented}, logins oldest first, none (no review listed), the
  // words a tooltip says of them, and standIn, GitHub's decision ('APPROVED', 'CHANGES_REQUESTED'),
  // for a row of an answer from before the reviews were listed, unless your own review explains it.
  function reviewersOf(pr) {
    const by = state => list(pr && pr.reviews).filter(r => r && r.state === state).map(r => str(r.login));
    const out = { approved: by('APPROVED'), changes: by('CHANGES_REQUESTED'), commented: by('COMMENTED') };
    const parts = [['Approved by', out.approved], ['Changes requested by', out.changes], ['Commented on by', out.commented]].filter(([, ls]) => ls.length).map(([w, ls]) => `${w} ${ls.join(', ')}`);
    const d = str(pr && pr.decision), words = { APPROVED: 'Approved on GitHub', CHANGES_REQUESTED: 'Changes requested on GitHub' }[d] || '';
    const standIn = !parts.length && words && !Array.isArray(pr && pr.reviews) && pr.myReview !== d ? d : '';
    return { ...out, none: !parts.length, standIn, tip: parts.length ? parts.join(' · ') : standIn ? words : 'No one else reviewed it yet' };
  }

  // fetchedText says when the answer was fetched, in the one clock (paneutil.when): fetched now,
  // fetched 5m ago, fetched Thu 23:20; a clock ahead is now.
  const clock = () => (typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js'));
  function fetchedText(fetched, now = Date.now()) {
    const ms = at(fetched);
    if (!ms) return 'not fetched yet';
    return `fetched ${clock().when(Math.min(ms, now), now)}`;
  }

  // notesOf are the notes over the board: the last fetch's failure (the rows are older), teams unknown
  // without Jira, Jira's failure to name some tickets' teams, your team unset or unknown, and more open
  // PRs in the orgs than were fetched (with GitHub's search of them); each {tone, text, link?}.
  function notesOf(answer) {
    const a = answer || {}, notes = [];
    if (a.error && a.partial) notes.push({ tone: 'warn', text: `Part of the last fetch failed: ${a.error}. It is fetched again shortly.` });
    else if (a.error) notes.push({ tone: 'bad', text: `The last fetch failed: ${a.error}${list(a.prs).length ? '. These are the PRs from before; it is fetched again shortly.' : ''}` });
    if (a.jira === false && !a.myTeam && !list(a.prs).some(teamId)) {
      notes.push({ tone: 'warn', kind: 'teams', text: 'Teams are unknown: Jira is off or no team field is set (jira_fields.team), and review_teams lists no authors, so every PR is No team.' });
    } else {
      if (a.jiraError) notes.push({ tone: 'warn', text: `Jira could not name every ticket's team (${a.jiraError}), so some PRs show as No team.` });
      if (!a.myTeam) notes.push({ tone: 'warn', text: 'Your team is not set or not known (jira_team, or a review_teams team that lists you), so Your team lists nothing: pick teams with the chips.' });
    }
    if (a.more) notes.push({ tone: 'warn', text: 'The orgs have more open pull requests than were fetched; the oldest are left out.', link: { href: str(a.more), text: 'See them all on GitHub' } });
    return notes;
  }

  // fetching reports whether the server is fetching the list and has none to show yet.
  const fetching = answer => !!(answer && answer.refreshing) && !list(answer.prs).length;

  // spaceRequest is what Open review workspace posts for a group (POST /api/askspaces): the review
  // space of its ticket with every open PR of that ticket the answer lists (with card 'parent', every
  // open PR on the parent's card: its own and its sub-tasks'), up to MAX_URLS, or for a PR of no
  // ticket that PR's own space.
  function spaceRequest(group, answer, card = 'ticket') {
    if (!group.key) return { kind: 'pr', url: group.prs[0].url };
    const urls = uniq(list(answer && answer.prs).filter(p => cardKey(p, card) === group.key).map(p => p.url).concat(group.prs.map(p => p.url)));
    return { kind: 'review', key: group.key, urls: urls.slice(0, MAX_URLS) };
  }

  // spaceTip says what Open review workspace does for a group.
  function spaceTip(group, answer, card = 'ticket') {
    const r = spaceRequest(group, answer, card);
    return r.kind === 'pr' ? `Open ${group.name}'s PR space at its head, beside a read-only agent`
      : `Open ${r.key}'s review space: a worktree per PR at its head (${plural(r.urls.length, 'PR')}), beside a read-only agent`;
  }

  return {
    PERSONAL, CIS, CARDS, ROWS, ALL, NO_TEAM, MAX_URLS, DEFAULTS,
    prefsOf, picked, teamChips, toggleTeam, teamId, myTeamId, teamPasses, ticketPasses, ciPasses, dismissed, dismiss, undismiss, pruneDismissed,
    parentOf, epicOf, cardKey, groupId, groupsOf, badgeCount, fetching, ageText, ageTone, ciOf, reviewChip, reviewersOf, fetchedText, notesOf, spaceRequest, spaceTip, shortRepo,
  };
})();

if (typeof module !== 'undefined') module.exports = reviewsutil;
