// Tests for web/reviewsutil.js, the pure helpers of the pull requests to review that the Board's Review
// mode shows, on testdata/reviews/list.json, an answer of GET /api/prs/reviews in the shape its route
// answers: the filters as the store keeps them, the team chips and pressing them, the team filter, the
// search box, CI, the dismissals that last until a PR changes, grouping by ticket, the words of a PR and
// the notes, the Review mode's count and what Open review workspace posts. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/reviewsutil.js');

const answer = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'testdata', 'reviews', 'list.json'), 'utf8'));
const NOW = Date.parse('2026-10-20T15:00:00Z');
const prefs = (o = {}) => ({ ...u.prefsOf(null), ...o });

test('prefsOf keeps what is valid and defaults the rest: no search, every CI, no drafts, reviewed or not, your team, a card per ticket, no rows', () => {
  assert.deepStrictEqual(u.prefsOf(null), { teams: null, ticket: '', ci: 'all', drafts: false, unreviewed: false, card: 'ticket', rows: 'none' });
  assert.deepStrictEqual(u.prefsOf({ teams: ['a', 'a', ''], ticket: 'ABC', ci: 'fail', drafts: true, unreviewed: true, card: 'parent', rows: 'epic' }),
    { teams: ['a', ''], ticket: 'ABC', ci: 'fail', drafts: true, unreviewed: true, card: 'parent', rows: 'epic' });
  assert.strictEqual(u.prefsOf({ unreviewed: 'yes' }).unreviewed, false, 'only true turns Unreviewed on');
  assert.deepStrictEqual(u.prefsOf({ ci: 'pending', teams: 'x', card: 'epic', rows: 'repo' }), u.prefsOf(null), 'unknown values are dropped');
  assert.deepStrictEqual(u.prefsOf({ group: 'team', sort: 'size', reverse: true }), u.prefsOf(null), 'what the Reviews tab kept is left behind');
  assert.deepStrictEqual(u.prefsOf({ teams: ['a', u.ALL] }).teams, [u.ALL], 'All stands alone');
});

test('the team chips: All, your team first, the others, No team last; pressing them', () => {
  const a = answer();
  const chips = u.teamChips(a, prefs());
  assert.deepStrictEqual(chips.map(c => [c.id, c.name, c.count, c.mine, c.on]), [
    [u.ALL, 'All', 10, false, false], ['team-red', 'Team Red', 6, true, true], ['team-blue', 'Team Blue', 2, false, false], ['', 'No team', 2, false, false],
  ]);
  assert.deepStrictEqual(u.teamChips(a, prefs(), { [u.ALL]: 5, 'team-red': 4, '': 1 }).map(c => c.count), [5, 4, 0, 1], 'counts given replace the answer\'s');
  assert.deepStrictEqual(u.toggleTeam(prefs(), a, 'team-blue'), ['team-red', 'team-blue']);
  assert.deepStrictEqual(u.toggleTeam(prefs(), a, 'team-red'), [u.ALL], 'letting go of the last team pressed is All, never none (Z5-02)');
  assert.deepStrictEqual(u.toggleTeam(prefs({ teams: ['team-red', 'team-blue'] }), a, 'team-red'), ['team-blue']);
  assert.deepStrictEqual(u.toggleTeam(prefs(), a, u.ALL), [u.ALL]);
  assert.deepStrictEqual(u.toggleTeam(prefs({ teams: [u.ALL] }), a, u.ALL), ['team-red'], 'All let go is your team again');
  assert.deepStrictEqual(u.toggleTeam(prefs({ teams: [u.ALL] }), a, ''), [''], 'a team pressed while All is lets All go');
  assert.deepStrictEqual(u.teamChips(a, prefs({ teams: [u.ALL] })).filter(c => c.on).map(c => c.id), [u.ALL]);
  assert.deepStrictEqual(u.teamChips({ ...a, teams: [] }, prefs()).map(c => c.count), [10, 6, 2, 2], 'counted from the PRs when the answer has no teams');
});

test('the team filter: a PR of a team pressed, or one that concerns you while your team is', () => {
  const a = answer(), mine = u.myTeamId(a), pr = n => a.prs.find(p => p.number === n);
  assert.strictEqual(mine, 'team-red');
  const passes = (n, teams, personal) => u.teamPasses(pr(n), teams, mine, personal);
  assert.deepStrictEqual([passes(180, ['team-red']), passes(20, ['team-red']), passes(20, ['team-blue']), passes(20, [u.ALL])], [true, false, true, true]);
  assert.strictEqual(passes(170, ['team-red']), true, 'Team Blue\'s PR you reviewed stays with your team pressed');
  assert.strictEqual(passes(170, ['']), false, 'and goes with it let go');
  assert.strictEqual(passes(11, ['team-red'], true), true, 'a PR the caller says concerns you');
  assert.strictEqual(u.teamPasses(pr(170), [], '', undefined), true, 'with no team of yours, the PRs that concern you');
});

test('the search box matches a key, a summary, a title, repo#n or an author, case aside', () => {
  const a = answer();
  const shown = q => a.prs.filter(p => u.ticketPasses(p, q)).map(p => p.number);
  assert.deepStrictEqual(shown('abc-12'), [175, 12, 9]);
  assert.deepStrictEqual(shown('RETRY'), [180]);
  assert.deepStrictEqual(shown('queue client'), [7]);
  assert.deepStrictEqual(shown('worker#11'), [11]);
  assert.deepStrictEqual(shown('DAVE'), [170]);
  assert.deepStrictEqual(shown('  '), a.prs.map(p => p.number));
});

test('the CI filter: every PR, those passing, those failing', () => {
  const a = answer();
  const shown = ci => a.prs.filter(p => u.ciPasses(p, ci)).map(p => p.number);
  assert.deepStrictEqual(shown('all'), [175, 12, 7, 180, 15, 170, 9, 181, 20, 11]);
  assert.deepStrictEqual(shown('pass'), [175, 180, 15, 9, 181, 20]);
  assert.deepStrictEqual(shown('fail'), [12, 170]);
});

test('a dismissed PR stays hidden until it changes', () => {
  const a = answer();
  const pr = a.prs.find(p => p.number === 175);
  let kept = u.dismiss({}, pr, NOW);
  assert.deepStrictEqual(kept, { [pr.url]: '2026-10-19T12:00:00Z' });
  assert.strictEqual(u.dismissed(pr, kept), true);
  assert.strictEqual(u.dismissed({ ...pr, updated: '2026-10-20T10:00:00Z' }, kept), false, 'updated since: back');
  assert.strictEqual(u.dismissed({ ...pr, updated: '' }, u.dismiss({}, { ...pr, updated: '' }, NOW)), true, 'no updated time: dismissed as of now');
  assert.deepStrictEqual(u.undismiss(kept, pr), {});
  kept = { ...kept, 'https://github.com/acme/api/pull/1': '2026-10-01T00:00:00Z', [a.prs[1].url]: '2026-10-01T00:00:00Z' };
  assert.deepStrictEqual(u.pruneDismissed(kept, a.prs), { [pr.url]: '2026-10-19T12:00:00Z' }, 'gone and changed ones are dropped');
});

test('groups by ticket: a group per key with its summary, repos and authors, oldest first; a PR of no ticket alone, named repo#n', () => {
  const groups = u.groupsOf(answer().prs.filter(p => p.section === 'needs'));
  assert.deepStrictEqual(groups.map(g => g.name), ['ABC-12', 'worker#7']);
  const [abc, bot] = groups;
  assert.deepStrictEqual([abc.summary, abc.repos, abc.authors, abc.prs.map(p => p.number), abc.created], ['Page the export', ['api', 'web'], ['alice'], [175, 12], '2026-10-16T09:00:00Z']);
  assert.deepStrictEqual([bot.key, bot.summary, bot.repos], ['', 'Bump the queue client', ['worker']]);
  assert.deepStrictEqual(u.groupsOf(answer().prs).map(g => g.name), ['ABC-14', 'PROJ-123', 'ABC-12', 'PROJ-124', 'ABC-16', 'ABC-20', 'worker#11', 'worker#7'], 'groups by their oldest PR');
});

test('the Review mode counts what asks your review, drafts and dismissed aside', () => {
  const a = answer();
  assert.strictEqual(u.badgeCount(a, {}), 3);
  assert.strictEqual(u.badgeCount(a, u.dismiss({}, a.prs[0], NOW)), 2);
  a.prs[2].draft = true;
  assert.strictEqual(u.badgeCount(a, {}), 2);
});

test('the words of a PR: age, its tone, CI and where your review stands', () => {
  assert.strictEqual(u.ageText('2026-10-20T14:48:00Z', NOW), '12m');
  assert.strictEqual(u.ageText('2026-10-20T10:00:00Z', NOW), '5h');
  assert.strictEqual(u.ageText('2026-10-17T15:00:00Z', NOW), '3d');
  assert.strictEqual(u.ageText('2026-09-20T15:00:00Z', NOW), '4w');
  assert.strictEqual(u.ageText('', NOW), '');
  assert.deepStrictEqual(['2026-10-20T10:00:00Z', '2026-10-17T15:00:00Z', '2026-10-10T15:00:00Z', ''].map(t => u.ageTone(t, NOW)), ['', 'warn', 'bad', '']);
  assert.deepStrictEqual(['pass', 'fail', 'pending', ''].map(ci => u.ciOf({ ci }).tone), ['ok', 'bad', 'warn', '']);
  const a = answer(), chip = n => u.reviewChip(a.prs.find(p => p.number === n), NOW);
  assert.deepStrictEqual(chip(175), { text: 'requested', tone: 'warn', tip: 'Your review is requested, of you or a team of yours' });
  // your review is a moment (paneutil.when): past a day its day and time, local, so a pattern
  assert.deepStrictEqual([chip(12).text, chip(12).tone], ['pushed since', 'info']);
  assert.match(chip(12).tip, /^New commits since your review (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/);
  assert.deepStrictEqual([chip(170).text, chip(170).tone], ['changes asked', 'warn']);
  assert.match(chip(170).tip, /^You requested changes (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/);
  assert.strictEqual(chip(9).text, 'approved');
  assert.match(u.reviewChip({ ...a.prs[1], reRequested: true }, NOW).tip, /^Your review is asked for again since your review (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/);
  assert.strictEqual(chip(181), null, 'none on your own PR');
  assert.strictEqual(chip(180), null, 'none when not asked nor reviewed');
});

test('the notes and the fetch time', () => {
  assert.deepStrictEqual(u.notesOf(answer()), []);
  assert.deepStrictEqual(u.notesOf({ ...answer(), error: 'rate limited' }).map(n => n.tone), ['bad']);
  assert.match(u.notesOf({ ...answer(), error: 'rate limited' })[0].text, /^The last fetch failed: rate limited\. These are the PRs from before; it is fetched again shortly\.$/);
  const partial = u.notesOf({ ...answer(), error: 'GitHub failed on page 3 of the open PRs (HTTP 502)', partial: true })[0];
  assert.deepStrictEqual(partial, { tone: 'warn', text: 'Part of the last fetch failed: GitHub failed on page 3 of the open PRs (HTTP 502). It is fetched again shortly.' });
  const teamless = { ...answer(), jira: false, myTeam: null, prs: answer().prs.map(p => ({ ...p, team: { id: '', name: '' }, teamBy: '' })) };
  assert.match(u.notesOf(teamless)[0].text, /^Teams are unknown/);
  assert.strictEqual(u.notesOf(teamless).length, 1);
  assert.strictEqual(u.notesOf(teamless)[0].kind, 'teams', 'the board shows it with its filters, not as a banner');
  assert.match(u.notesOf({ ...answer(), jira: false, myTeam: null })[0].text, /^Your team is not set/, 'review_teams gave teams without Jira');
  assert.deepStrictEqual(u.notesOf({ ...answer(), jira: false }), [], 'review_teams gave your team without Jira');
  assert.match(u.notesOf({ ...answer(), myTeam: null })[0].text, /^Your team is not set/);
  // the one clock (paneutil.when): past a day, the day and the time, local, so a pattern
  assert.strictEqual(u.fetchedText('2026-10-20T14:59:50Z', NOW), 'fetched now');
  assert.strictEqual(u.fetchedText('2026-10-20T14:45:00Z', NOW), 'fetched 15m ago');
  assert.strictEqual(u.fetchedText('2026-10-20T12:00:00Z', NOW), 'fetched 3h ago');
  assert.match(u.fetchedText('2026-10-17T15:00:00Z', NOW), /^fetched (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/);
  assert.strictEqual(u.fetchedText(new Date(NOW + 120000).toISOString(), NOW), 'fetched now', 'a clock ahead is now');
  assert.strictEqual(u.fetchedText('', NOW), 'not fetched yet');
  assert.strictEqual(u.fetching({ prs: [], refreshing: true }), true);
  assert.strictEqual(u.fetching({ ...answer(), refreshing: true }), false, 'with rows to show it shows them while it refetches');
  const more = u.notesOf({ ...answer(), jiraError: 'JQL refused', more: 'https://github.com/search?q=is%3Apr' });
  assert.deepStrictEqual(more.map(n => [n.tone, n.text.slice(0, 30), n.link && n.link.href]), [
    ['warn', "Jira could not name every tick", undefined], ['warn', 'The orgs have more open pull r', 'https://github.com/search?q=is%3Apr']]);
  assert.strictEqual(u.notesOf({ ...answer(), jira: false, jiraError: 'x' }).length, 1, 'no Jira, no Jira error');
});

test('Open review workspace posts the ticket\'s review space with all its PRs, or a lone PR\'s own space', () => {
  const a = answer();
  const [abc, bot] = u.groupsOf(a.prs.filter(p => p.section === 'needs'));
  assert.deepStrictEqual(u.spaceRequest(abc, a), {
    kind: 'review', key: 'ABC-12',
    urls: ['https://github.com/acme/api/pull/175', 'https://github.com/acme/web/pull/12', 'https://github.com/acme/worker/pull/9'],
  }, 'its approved worker#9 too');
  assert.deepStrictEqual(u.spaceRequest(bot, a), { kind: 'pr', url: 'https://github.com/acme/worker/pull/7' });
  assert.match(u.spaceTip(abc, a), /ABC-12's review space: a worktree per PR at its head \(3 PRs\)/);
  const many = { prs: Array.from({ length: 45 }, (_, i) => ({ url: `https://github.com/acme/api/pull/${i + 1}`, key: 'ABC-1' })) };
  assert.strictEqual(u.spaceRequest({ key: 'ABC-1', prs: many.prs.slice(0, 1) }, many).urls.length, u.MAX_URLS);
});

// placed is the answer with tickets placed in Jira: ABC-14 a sub-task of the story ABC-12, which is in
// the epic ABC-1, PROJ-123 a story in the epic PROJ-1.
const placed = () => {
  const a = answer(), epic = (key, summary) => ({ key, summary, type: 'Epic', epic: true });
  for (const pr of a.prs) {
    if (pr.key === 'ABC-12') pr.ticket = { ...pr.ticket, type: 'Story', parent: epic('ABC-1', 'Exports'), epic: epic('ABC-1', 'Exports') };
    if (pr.key === 'ABC-14') pr.ticket = { ...pr.ticket, type: 'Sub-task', parent: { key: 'ABC-12', summary: 'Page the export', type: 'Story', epic: false }, epic: epic('ABC-1', 'Exports') };
    if (pr.key === 'PROJ-123') pr.ticket = { ...pr.ticket, type: 'Story', parent: epic('PROJ-1', 'Billing'), epic: epic('PROJ-1', 'Billing') };
  }
  return a;
};

test('Card Parent puts a sub-task\'s PRs on its parent\'s card; an epic is never a card', () => {
  const a = placed(), pr = n => a.prs.find(p => p.number === n);
  assert.deepStrictEqual([u.cardKey(pr(180)), u.cardKey(pr(180), 'parent'), u.cardKey(pr(175), 'parent'), u.cardKey(pr(7), 'parent')], ['ABC-14', 'ABC-12', 'ABC-12', '']);
  assert.deepStrictEqual([u.parentOf(pr(180)).key, u.parentOf(pr(175)), u.epicOf(pr(180)).key, u.epicOf(pr(7))], ['ABC-12', null, 'ABC-1', null]);
  const groups = u.groupsOf(a.prs.filter(p => p.key && p.key.startsWith('ABC-1')), { card: 'parent' });
  const abc = groups.find(g => g.key === 'ABC-12');
  assert.deepStrictEqual([abc.name, abc.summary, abc.prs.map(p => p.number), abc.epic.key], ['ABC-12', 'Page the export', [180, 9, 175, 12], 'ABC-1']);
  assert.deepStrictEqual(u.groupsOf(a.prs, {}).map(g => g.name).slice(0, 3), ['ABC-14', 'PROJ-123', 'ABC-12'], 'a card per ticket by default');
  assert.deepStrictEqual(u.spaceRequest(abc, a, 'parent').urls.map(x => x.replace('https://github.com/acme/', '')),
    ['api/pull/175', 'web/pull/12', 'api/pull/180', 'worker/pull/9'], 'the parent\'s review space holds its sub-tasks\' PRs');
  assert.deepStrictEqual(u.spaceRequest(abc, a).urls.length, 4, 'by ticket, its own PRs and those on the card');
});

test('the search box matches a ticket\'s parent and epic too', () => {
  const a = placed(), shown = q => a.prs.filter(p => u.ticketPasses(p, q)).map(p => p.number);
  assert.deepStrictEqual(shown('abc-1 '.trim()), [175, 12, 180, 15, 9]);
  assert.deepStrictEqual(shown('exports'), [175, 12, 180, 9]);
  assert.deepStrictEqual(shown('billing'), [170]);
});

test('reviewersOf: who else approved, asked for changes or commented, GitHub\'s decision standing in for none', () => {
  const r = u.reviewersOf({ decision: 'REVIEW_REQUIRED', reviews: [{ login: 'carol', state: 'APPROVED' }, { login: 'dave', state: 'CHANGES_REQUESTED' }, { login: 'erin', state: 'APPROVED' }, { login: 'lint[bot]', state: 'COMMENTED' }] });
  assert.deepStrictEqual([r.approved, r.changes, r.commented, r.none], [['carol', 'erin'], ['dave'], ['lint[bot]'], false]);
  assert.strictEqual(r.tip, 'Approved by carol, erin · Changes requested by dave · Commented on by lint[bot]');
  assert.deepStrictEqual([u.reviewersOf({ decision: 'APPROVED' }).tip, u.reviewersOf({ decision: 'APPROVED' }).standIn, u.reviewersOf({}).tip, u.reviewersOf({}).none],
    ['Approved on GitHub', 'APPROVED', 'No one else reviewed it yet', true], 'a row from before the reviews were listed');
  assert.strictEqual(u.reviewersOf({ decision: 'APPROVED', reviews: [] }).standIn, '', 'reviews listed, none of others: the approval is yours');
  assert.strictEqual(u.reviewersOf({ decision: 'APPROVED', myReview: 'APPROVED' }).standIn, '', 'your own approval explains it');
});
