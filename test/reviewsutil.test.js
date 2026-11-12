// Tests for web/reviewsutil.js, the pure helpers of the Dashboard's Reviews view, on
// testdata/reviews/list.json, an answer of GET /api/prs/reviews in the shape its route answers: the
// sections in their order, grouping by ticket and by team, both sorts both ways, the team chips and
// their filter, the ticket box, CI, drafts, the dismissals that last until a PR changes, the words of
// a line and the notes, the tab's count and what Open review workspace posts. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/reviewsutil.js');

const answer = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'testdata', 'reviews', 'list.json'), 'utf8'));
const NOW = Date.parse('2026-10-20T15:00:00Z');
const prefs = (o = {}) => ({ ...u.prefsOf(null), ...o });
const ids = secs => secs.map(s => s.id);
const urlsOf = s => s.groups.flatMap(g => g.prs.map(p => p.url.replace('https://github.com/acme/', '')));
const section = (secs, id) => secs.find(s => s.id === id);

test('prefsOf keeps what is valid and defaults the rest: by ticket, oldest first, every CI, no drafts, your team', () => {
  assert.deepStrictEqual(u.prefsOf(null), { group: 'ticket', sort: 'age', reverse: false, teams: null, ticket: '', ci: 'all', drafts: false });
  assert.deepStrictEqual(u.prefsOf({ group: 'team', sort: 'size', reverse: true, teams: ['a', 'a', ''], ticket: 'ABC', ci: 'fail', drafts: true }),
    { group: 'team', sort: 'size', reverse: true, teams: ['a', ''], ticket: 'ABC', ci: 'fail', drafts: true });
  assert.deepStrictEqual(u.prefsOf({ group: 'repo', sort: 'name', ci: 'pending', teams: 'x' }), u.prefsOf(null), 'unknown values are dropped');
  assert.deepStrictEqual(u.prefsOf({ teams: ['a', u.ALL] }).teams, [u.ALL], 'All stands alone');
});

test('the sections come in their order; drafts, dismissed PRs and other teams stay out by default; Your PRs starts folded', () => {
  const secs = u.sectionsOf(answer(), prefs());
  assert.deepStrictEqual(ids(secs), ['needs', 'team', 'waiting', 'approved', 'mine']);
  assert.deepStrictEqual(secs.map(s => s.name), ['Needs your review', 'Your team', 'Waiting on author', 'Approved', 'Your PRs']);
  assert.deepStrictEqual(secs.map(s => s.count), [3, 1, 1, 1, 1]);
  assert.deepStrictEqual(urlsOf(section(secs, 'team')), ['api/pull/180'], 'the draft web#15 is hidden');
  assert.deepStrictEqual(secs.map(s => s.folded), [false, false, false, false, true]);
  assert.strictEqual(section(u.sectionsOf(answer(), prefs(), { folds: { mine: false, needs: true } }), 'mine').folded, false, 'a fold kept wins');
  assert.strictEqual(section(u.sectionsOf(answer(), prefs(), { folds: { needs: true } }), 'needs').folded, true);
  assert.deepStrictEqual(urlsOf(section(secs, 'waiting')), ['api/pull/170'], 'a PR of another team that you reviewed stays with your team picked');
});

test('Needs your review is there when empty, the others only with a PR', () => {
  const a = answer();
  a.prs = a.prs.filter(p => p.section === 'mine');
  assert.deepStrictEqual(ids(u.sectionsOf(a, prefs())), ['needs', 'mine']);
  assert.strictEqual(u.sectionsOf(a, prefs())[0].count, 0);
});

test('Show drafts lists the drafts in their sections', () => {
  const secs = u.sectionsOf(answer(), prefs({ drafts: true }));
  assert.deepStrictEqual(urlsOf(section(secs, 'team')), ['api/pull/180', 'web/pull/15']);
});

test('groups by ticket: a group per key with its summary, repos and authors; a PR of no ticket alone, named repo#n', () => {
  const needs = section(u.sectionsOf(answer(), prefs()), 'needs');
  assert.deepStrictEqual(needs.groups.map(g => g.name), ['ABC-12', 'worker#7']);
  const [abc, bot] = needs.groups;
  assert.deepStrictEqual(u.groupHead(abc), { name: 'ABC-12', summary: 'Page the export', repos: 'api, web', authors: 'alice' });
  assert.deepStrictEqual(abc.prs.map(p => p.number), [175, 12], 'oldest first inside a group');
  assert.strictEqual(abc.created, '2026-10-16T09:00:00Z', 'a group is as old as its oldest PR');
  assert.strictEqual(abc.size, 174);
  assert.deepStrictEqual(u.groupHead(bot), { name: 'worker#7', summary: 'Bump the queue client', repos: 'worker', authors: 'dependabot' });
  assert.strictEqual(bot.key, '');
});

test('groups by team: your team first, the others by name, No team last, the ticket groups inside', () => {
  const p = prefs({ group: 'team', teams: [u.ALL] });
  const secs = u.sectionsOf(answer(), p);
  const needs = section(secs, 'needs');
  assert.deepStrictEqual(needs.teams.map(t => [t.name, t.mine, t.groups.map(g => g.name)]), [['Team Red', true, ['ABC-12']], ['No team', false, ['worker#7']]]);
  const other = section(secs, 'other');
  assert.deepStrictEqual(other.teams.map(t => t.name), ['Team Blue', 'No team']);
  assert.strictEqual(section(u.sectionsOf(answer(), prefs()), 'needs').teams, null, 'by ticket there are no team groups');
});

test('sorts by age, oldest first, or newest first reversed', () => {
  const a = answer();
  const all = { teams: [u.ALL], drafts: true };
  const flat = p => u.groupsOf(u.shownPRs(a, prefs(p)), prefs(p)).map(g => g.name);
  assert.deepStrictEqual(flat({ ...all }), ['ABC-14', 'PROJ-123', 'ABC-12', 'PROJ-124', 'ABC-16', 'ABC-20', 'worker#11', 'worker#7']);
  assert.deepStrictEqual(flat({ ...all, reverse: true }), ['worker#7', 'worker#11', 'ABC-20', 'ABC-16', 'PROJ-124', 'ABC-12', 'PROJ-123', 'ABC-14']);
  const abc = u.groupsOf(u.shownPRs(a, prefs(all)), prefs({ ...all, reverse: true })).find(g => g.key === 'ABC-12');
  assert.deepStrictEqual(abc.prs.map(p => p.number), [12, 175, 9], 'the PRs inside turn round too');
});

test('sorts by size, largest first by total lines, or smallest first reversed', () => {
  const a = answer();
  const all = { teams: [u.ALL], sort: 'size' };
  const flat = p => u.groupsOf(u.shownPRs(a, prefs(p)), prefs(p)).map(g => `${g.name}:${g.size}`);
  assert.deepStrictEqual(flat(all), ['ABC-14:420', 'ABC-12:194', 'PROJ-123:60', 'ABC-20:48', 'PROJ-124:28', 'worker#7:4', 'worker#11:2']);
  assert.deepStrictEqual(flat({ ...all, reverse: true }), ['worker#11:2', 'worker#7:4', 'PROJ-124:28', 'ABC-20:48', 'PROJ-123:60', 'ABC-12:194', 'ABC-14:420']);
  const abc = u.groupsOf(u.shownPRs(a, prefs(all)), prefs(all)).find(g => g.key === 'ABC-12');
  assert.deepStrictEqual(abc.prs.map(p => p.number), [175, 12, 9], 'the largest PR first inside a group');
});

test('the team chips: All, your team first, the others, No team last; pressing them', () => {
  const a = answer();
  const chips = u.teamChips(a, prefs());
  assert.deepStrictEqual(chips.map(c => [c.id, c.name, c.count, c.mine, c.on]), [
    [u.ALL, 'All', 10, false, false], ['team-red', 'Team Red', 6, true, true], ['team-blue', 'Team Blue', 2, false, false], ['', 'No team', 2, false, false],
  ]);
  assert.deepStrictEqual(u.toggleTeam(prefs(), a, 'team-blue'), ['team-red', 'team-blue']);
  assert.deepStrictEqual(u.toggleTeam(prefs(), a, 'team-red'), [], 'letting go of your team leaves none');
  assert.deepStrictEqual(u.toggleTeam(prefs(), a, u.ALL), [u.ALL]);
  assert.deepStrictEqual(u.toggleTeam(prefs({ teams: [u.ALL] }), a, u.ALL), ['team-red'], 'All let go is your team again');
  assert.deepStrictEqual(u.toggleTeam(prefs({ teams: [u.ALL] }), a, ''), [''], 'a team pressed while All is lets All go');
  const all = u.teamChips(a, prefs({ teams: [u.ALL] }));
  assert.deepStrictEqual(all.filter(c => c.on).map(c => c.id), [u.ALL]);
  const counted = { ...a, teams: [] };
  assert.deepStrictEqual(u.teamChips(counted, prefs()).map(c => c.count), [10, 6, 2, 2], 'counted from the PRs when the answer has no teams');
});

test('the team filter: a team beyond yours brings Other teams; without your team only the PRs of the teams pressed', () => {
  const a = answer();
  const blue = u.sectionsOf(a, prefs({ teams: ['team-red', 'team-blue'] }));
  assert.deepStrictEqual(ids(blue), ['needs', 'team', 'waiting', 'approved', 'mine', 'other']);
  assert.deepStrictEqual(urlsOf(section(blue, 'other')), ['web/pull/20']);
  const onlyNone = u.sectionsOf(a, prefs({ teams: [''] }));
  assert.deepStrictEqual(onlyNone.map(s => [s.id, urlsOf(s)]), [['needs', ['worker/pull/7']], ['other', ['worker/pull/11']]]);
  const nothing = u.sectionsOf(a, prefs({ teams: [] }));
  assert.deepStrictEqual(nothing.map(s => s.count), [0]);
  const all = u.sectionsOf(a, prefs({ teams: [u.ALL] }));
  assert.deepStrictEqual(all.map(s => s.count), [3, 1, 1, 1, 1, 2]);
  const noTeam = { ...a, myTeam: null };
  assert.deepStrictEqual(ids(u.sectionsOf(noTeam, prefs())), ['needs', 'waiting', 'approved', 'mine'], 'with no team of yours, the PRs that concern you');
});

test('the ticket box matches a key, a summary, a title or repo#n, case aside', () => {
  const a = answer();
  const shown = q => u.shownPRs(a, prefs({ ticket: q, teams: [u.ALL] })).map(p => p.number);
  assert.deepStrictEqual(shown('abc-12'), [175, 12, 9]);
  assert.deepStrictEqual(shown('RETRY'), [180]);
  assert.deepStrictEqual(shown('queue client'), [7]);
  assert.deepStrictEqual(shown('worker#11'), [11]);
  assert.deepStrictEqual(shown('  '), [175, 12, 7, 180, 170, 9, 181, 20, 11]);
});

test('the CI filter: every PR, those passing, those failing', () => {
  const a = answer();
  const shown = ci => u.shownPRs(a, prefs({ ci, teams: [u.ALL] })).map(p => p.number);
  assert.deepStrictEqual(shown('all'), [175, 12, 7, 180, 170, 9, 181, 20, 11]);
  assert.deepStrictEqual(shown('pass'), [175, 180, 9, 181, 20]);
  assert.deepStrictEqual(shown('fail'), [12, 170]);
});

test('a dismissed PR stays hidden until it changes', () => {
  const a = answer();
  const pr = a.prs.find(p => p.number === 175);
  let kept = u.dismiss({}, pr, NOW);
  assert.deepStrictEqual(kept, { [pr.url]: '2026-10-19T12:00:00Z' });
  assert.strictEqual(u.dismissed(pr, kept), true);
  assert.deepStrictEqual(urlsOf(section(u.sectionsOf(a, prefs(), { kept }), 'needs')), ['web/pull/12', 'worker/pull/7']);
  assert.strictEqual(u.dismissedCount(a, prefs(), kept), 1);
  assert.deepStrictEqual(urlsOf(section(u.sectionsOf(a, prefs(), { kept, showDismissed: true }), 'needs')), ['api/pull/175', 'web/pull/12', 'worker/pull/7'], 'Show dismissed lists it');
  const changed = { ...pr, updated: '2026-10-20T10:00:00Z' };
  assert.strictEqual(u.dismissed(changed, kept), false, 'updated since: back');
  assert.strictEqual(u.dismissed({ ...pr, updated: '' }, u.dismiss({}, { ...pr, updated: '' }, NOW)), true, 'no updated time: dismissed as of now');
  assert.deepStrictEqual(u.undismiss(kept, pr), {});
  kept = { ...kept, 'https://github.com/acme/api/pull/1': '2026-10-01T00:00:00Z', [a.prs[1].url]: '2026-10-01T00:00:00Z' };
  assert.deepStrictEqual(u.pruneDismissed(kept, a.prs), { [pr.url]: '2026-10-19T12:00:00Z' }, 'gone and changed ones are dropped');
});

test('the tab counts what needs your review, whatever the box and CI filter hold, drafts and dismissed aside', () => {
  const a = answer();
  assert.strictEqual(u.badgeCount(a, prefs({ ticket: 'nothing', ci: 'fail' }), {}), 3);
  assert.strictEqual(u.badgeCount(a, prefs(), u.dismiss({}, a.prs[0], NOW)), 2);
  a.prs[2].draft = true;
  assert.strictEqual(u.badgeCount(a, prefs({ drafts: true }), {}), 2);
});

test('the words of a line: age, its tone, size, CI and where your review stands', () => {
  assert.strictEqual(u.ageText('2026-10-20T14:48:00Z', NOW), '12m');
  assert.strictEqual(u.ageText('2026-10-20T10:00:00Z', NOW), '5h');
  assert.strictEqual(u.ageText('2026-10-17T15:00:00Z', NOW), '3d');
  assert.strictEqual(u.ageText('2026-09-20T15:00:00Z', NOW), '4w');
  assert.strictEqual(u.ageText('', NOW), '');
  assert.deepStrictEqual(['2026-10-20T10:00:00Z', '2026-10-17T15:00:00Z', '2026-10-10T15:00:00Z', ''].map(t => u.ageTone(t, NOW)), ['', 'warn', 'bad', '']);
  assert.strictEqual(u.sizeText({ additions: 120, deletions: 4 }), '+120/-4');
  assert.strictEqual(u.sizeText({}), '+0/-0');
  assert.deepStrictEqual(['pass', 'fail', 'pending', ''].map(ci => u.ciOf({ ci }).tone), ['ok', 'bad', 'warn', '']);
  const a = answer(), chip = n => u.reviewChip(a.prs.find(p => p.number === n), NOW);
  assert.deepStrictEqual(chip(175), { text: 'requested', tone: 'warn', tip: 'Your review is requested, of you or a team of yours' });
  assert.deepStrictEqual(chip(12), { text: 'pushed since', tone: 'info', tip: 'New commits since your review 2d ago' });
  assert.deepStrictEqual(chip(170), { text: 'changes asked', tone: 'warn', tip: 'You requested changes 2d ago' });
  assert.strictEqual(chip(9).text, 'approved');
  assert.deepStrictEqual(u.reviewChip({ ...a.prs[1], reRequested: true }, NOW), { text: 're-requested', tone: 'warn', tip: 'Your review is asked for again since your review 2d ago' });
  assert.strictEqual(chip(181), null, 'none on your own PR');
  assert.strictEqual(chip(180), null, 'none when not asked nor reviewed');
  assert.strictEqual(u.decisionText('CHANGES_REQUESTED'), 'Changes requested');
});

test('the notes and the fetch time', () => {
  assert.deepStrictEqual(u.notesOf(answer()), []);
  assert.deepStrictEqual(u.notesOf({ ...answer(), error: 'rate limited' }).map(n => n.tone), ['bad']);
  assert.match(u.notesOf({ ...answer(), error: 'rate limited' })[0].text, /^The last fetch failed: rate limited\. These are the PRs from before\.$/);
  const teamless = { ...answer(), jira: false, myTeam: null, prs: answer().prs.map(p => ({ ...p, team: { id: '', name: '' }, teamBy: '' })) };
  assert.match(u.notesOf(teamless)[0].text, /^Teams are unknown/);
  assert.strictEqual(u.notesOf(teamless).length, 1);
  assert.match(u.notesOf({ ...answer(), jira: false, myTeam: null })[0].text, /^Your team is not set/, 'review_teams gave teams without Jira');
  assert.deepStrictEqual(u.notesOf({ ...answer(), jira: false }), [], 'review_teams gave your team without Jira');
  assert.match(u.notesOf({ ...answer(), myTeam: null })[0].text, /^Your team is not set/);
  assert.strictEqual(u.fetchedText('2026-10-20T14:59:50Z', NOW), 'fetched just now');
  assert.strictEqual(u.fetchedText('2026-10-20T14:45:00Z', NOW), 'fetched 15 min ago');
  assert.strictEqual(u.fetchedText('2026-10-20T12:00:00Z', NOW), 'fetched 3 h ago');
  assert.strictEqual(u.fetchedText('2026-10-17T15:00:00Z', NOW), 'fetched 3 d ago');
  assert.strictEqual(u.fetchedText('', NOW), 'not fetched yet');
  assert.strictEqual(u.emptyText({ prs: [] }, prefs(), {}), 'No open pull requests to review.');
  assert.strictEqual(u.emptyText({ prs: [], refreshing: true }, prefs(), {}), 'Fetching the open pull requests from GitHub…');
  assert.strictEqual(u.fetching({ prs: [], refreshing: true }), true);
  assert.strictEqual(u.fetching({ ...answer(), refreshing: true }), false, 'with rows to show it shows them while it refetches');
  const more = u.notesOf({ ...answer(), jiraError: 'JQL refused', more: 'https://github.com/search?q=is%3Apr' });
  assert.deepStrictEqual(more.map(n => [n.tone, n.text.slice(0, 30), n.link && n.link.href]), [
    ['warn', "Jira could not name every tick", undefined], ['warn', 'The orgs have more open pull r', 'https://github.com/search?q=is%3Apr']]);
  assert.strictEqual(u.notesOf({ ...answer(), jira: false, jiraError: 'x' }).length, 1, 'no Jira, no Jira error');
  assert.strictEqual(u.emptyText(answer(), prefs({ ci: 'fail' }), {}), 'Nothing matches the filters.');
  assert.strictEqual(u.emptyText(answer(), prefs(), u.dismiss({}, answer().prs[0], NOW)), 'Nothing needs your review but 1 dismissed PR.');
});

test('Open review workspace posts the ticket\'s review space with all its PRs, or a lone PR\'s own space', () => {
  const a = answer();
  const needs = section(u.sectionsOf(a, prefs()), 'needs');
  assert.deepStrictEqual(u.spaceRequest(needs.groups[0], a), {
    kind: 'review', key: 'ABC-12',
    urls: ['https://github.com/acme/api/pull/175', 'https://github.com/acme/web/pull/12', 'https://github.com/acme/worker/pull/9'],
  }, 'its approved worker#9 too');
  assert.deepStrictEqual(u.spaceRequest(needs.groups[1], a), { kind: 'pr', url: 'https://github.com/acme/worker/pull/7' });
  assert.match(u.spaceTip(needs.groups[0], a), /ABC-12's review space: a worktree per PR at its head \(3 PRs\)/);
  const many = { prs: Array.from({ length: 45 }, (_, i) => ({ url: `https://github.com/acme/api/pull/${i + 1}`, key: 'ABC-1' })) };
  assert.strictEqual(u.spaceRequest({ key: 'ABC-1', prs: many.prs.slice(0, 1) }, many).urls.length, u.MAX_URLS);
});

test('the author says where the team came from', () => {
  const pr = { author: 'carol', authorBot: false, team: { id: 't1', name: 'Platform' }, teamBy: 'author' };
  assert.strictEqual(u.authorTip(pr), "carol · Platform, the author's team in review_teams");
  assert.strictEqual(u.authorTip({ ...pr, teamBy: 'ticket' }), "carol · Platform, the ticket's team in Jira");
  assert.strictEqual(u.authorTip({ ...pr, author: 'dependabot', authorBot: true, team: { id: '', name: '' }, teamBy: '' }),
    'dependabot, a bot · no team: review_teams leaves the author out and the ticket has none');
});
