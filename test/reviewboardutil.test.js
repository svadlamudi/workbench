// Tests for web/reviewboardutil.js, the pure helpers of the Board's Review mode, on
// testdata/reviews/list.json, an answer of GET /api/prs/reviews, with merged PRs and the spaces of GET
// /api/askspaces made up beside it: the mode the store keeps, the lanes in their order and which a
// group lands in, what is on the board and what is not (your PRs, drafts, other teams, the dismissed),
// the bar's filters (the team chips and what they count, the search box, CI, Drafts, Show removed),
// the spaces that hold a PR, the merged lane, Keep on and Remove from review board, Restore, and what
// Open review workspace posts. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const u = require('../web/reviewboardutil.js');

const NOW = Date.parse('2026-10-20T15:00:00Z');
const GH = 'https://github.com/acme/';
const answer = (extra = {}) => ({ ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'testdata', 'reviews', 'list.json'), 'utf8')), ...extra });
const merged = (repo, n, key, at, more = {}) => ({
  url: `${GH}${repo}/pull/${n}`, repo: `acme/${repo}`, number: n, title: `${key}: merged`, author: 'alice', created: '2026-10-01T09:00:00Z', updated: at,
  additions: 3, deletions: 1, key, ticket: key ? { summary: `${key} summary` } : null, team: { id: 'team-red', name: 'Team Red' }, mine: false, section: 'merged', merged: at, ...more,
});
const reviewSpace = (key, urls) => ({ kind: 'review', key, path: `/home/you/code/spaces/review-${key.toLowerCase()}`, prs: urls.map(url => ({ url })) });
const prSpace = url => ({ kind: 'pr', url, path: `/home/you/code/spaces/pr-${url.split('/').pop()}` });
// lanes is the board as ids: each lane's cards by their names
const lanes = (a, opts = {}) => Object.fromEntries(u.boardOf(a, { now: NOW, ...opts }).map(l => [l.id, l.cards.map(c => c.name)]));
const card = (a, name, opts = {}) => u.boardOf(a, { now: NOW, ...opts }).flatMap(l => l.cards).find(c => c.name === name);

test('modeOf is Review only as the store kept it and with GitHub on, else Implementation', () => {
  assert.strictEqual(u.modeOf('review', true), 'review');
  assert.strictEqual(u.modeOf('review', false), 'implementation', 'the review board reads GitHub');
  assert.strictEqual(u.modeOf(null, true), 'implementation');
  assert.strictEqual(u.modeOf('kanban', true), 'implementation');
});

test('the lanes come in their order, each with a hint for when it is empty', () => {
  const b = u.boardOf({ prs: [] }, { now: NOW });
  assert.deepStrictEqual(b.map(l => l.id), ['toreview', 'reviewing', 'rereview', 'waiting', 'approved', 'merged']);
  assert.deepStrictEqual(b.map(l => l.name), ['To review', 'Reviewing', 'Re-review', 'Waiting on author', 'Approved', 'Merged']);
  assert.ok(b.every(l => l.hint && l.count === 0 && !l.folded));
});

test('a group lands in the first lane of rereview, reviewing, toreview, waiting, approved that a PR of it has', () => {
  assert.deepStrictEqual(lanes(answer()), {
    toreview: ['ABC-14', 'worker#7'], reviewing: [], rereview: ['ABC-12'], waiting: ['PROJ-123'], approved: [], merged: [],
  });
  const abc = card(answer(), 'ABC-12');
  assert.deepStrictEqual(abc.prs.map(p => [p.number, p.state]), [[9, 'approved'], [175, 'toreview'], [12, 'rereview']], 'each PR keeps its own state, oldest first');
  assert.deepStrictEqual([abc.summary, abc.authors, abc.created, abc.team.name], ['Page the export', ['alice'], '2026-10-15T09:00:00Z', 'Team Red']);
});

test('a PR re-requested of you after your review is Re-review, as one pushed to since is', () => {
  const a = answer();
  const pr = a.prs.find(p => p.number === 170);
  Object.assign(pr, { reRequested: true, requested: true, section: 'needs' });
  assert.deepStrictEqual(lanes(a).rereview, ['PROJ-123', 'ABC-12']);
});

test('your PRs, drafts not asking your review, other teams\' PRs and the dismissed stay off the board', () => {
  const a = answer();
  const all = u.boardOf(a, { now: NOW }).flatMap(l => l.cards.flatMap(c => c.prs.map(p => p.number)));
  assert.ok(!all.includes(181), 'your PR is implementation work');
  assert.ok(!all.includes(15), 'a draft of your team asks nothing of you');
  assert.ok(!all.includes(20) && !all.includes(11), 'other teams\' PRs, until tracked or held');
  const kept = { [`${GH}worker/pull/7`]: '2026-10-20T06:30:00Z' };
  assert.deepStrictEqual(lanes(a, { kept }).toreview, ['ABC-14'], 'dismissed, until it changes');
  a.prs.find(p => p.number === 7).updated = '2026-10-20T09:00:00Z';
  assert.deepStrictEqual(lanes(a, { kept }).toreview, ['ABC-14', 'worker#7'], 'back once it changed');
});

test('a PR of another team you reviewed stays on the board once pushed to, in Re-review', () => {
  const a = answer();
  Object.assign(a.prs.find(p => p.number === 20), { myReview: 'COMMENTED', myReviewAt: '2026-10-19T10:00:00Z', pushedSinceMyReview: true });
  assert.deepStrictEqual(lanes(a).rereview, ['ABC-12', 'PROJ-124'], 'oldest first');
});

test('a space holding a PR puts its group in Reviewing, and brings a PR of another team or a draft onto the board', () => {
  const marks = [reviewSpace('ABC-14', []), prSpace(`${GH}web/pull/20/`), { kind: 'main', path: '/home/you/code/spaces/main', trees: [] }, prSpace(`${GH}WEB/pull/15`)];
  assert.deepStrictEqual(lanes(answer(), { marks }), {
    toreview: ['worker#7'], reviewing: ['ABC-14', 'PROJ-124', 'ABC-16'], rereview: ['ABC-12'], waiting: ['PROJ-123'], approved: [], merged: [],
  });
  const c = card(answer(), 'ABC-14', { marks });
  assert.deepStrictEqual([c.space, c.review], [{ path: '/home/you/code/spaces/review-abc-14', kind: 'review' }, '/home/you/code/spaces/review-abc-14']);
  const p = card(answer(), 'PROJ-124', { marks });
  assert.deepStrictEqual([p.space.kind, p.review, p.prs[0].by], ['pr', '', 'space'], 'a PR space opens but runs no reviewer');
});

test('holderOf prefers the ticket\'s review space, then a review space holding a PR, then a PR space', () => {
  const pr = { url: `${GH}api/pull/175`, key: 'ABC-12' };
  const spaces = u.spacesOf([prSpace(pr.url), reviewSpace('ABC-99', [pr.url]), reviewSpace('abc-12', [])]);
  assert.strictEqual(u.holderOf({ key: 'ABC-12', prs: [pr] }, spaces).path, '/home/you/code/spaces/review-abc-12');
  assert.strictEqual(u.holderOf({ key: 'ABC-12', prs: [pr] }, spaces.slice(0, 2)).path, '/home/you/code/spaces/review-abc-99');
  assert.strictEqual(u.holderOf({ key: 'ABC-12', prs: [pr] }, spaces.slice(0, 1)).kind, 'pr');
  assert.strictEqual(u.holderOf({ key: '', prs: [{ url: `${GH}api/pull/1` }] }, spaces), null);
  assert.ok(u.heldBy({ url: `${GH}api/pull/1`, key: 'ABC-12' }, spaces), 'the review space of its ticket holds a PR it has no worktree of yet');
});

test('the merged lane: your reviewed PRs merged in the last 14 days, newest first, a ticket with an open PR keeping its merged ones', () => {
  const a = answer({ merged: [
    merged('api', 160, 'ABC-12', '2026-10-18T09:00:00Z'),
    merged('web', 30, 'PROJ-200', '2026-10-19T09:00:00Z'),
    merged('web', 31, 'PROJ-200', '2026-10-17T09:00:00Z'),
    merged('worker', 40, '', '2026-10-20T10:00:00Z'),
    merged('api', 41, 'PROJ-201', '2026-10-01T09:00:00Z'),
    merged('api', 42, 'PROJ-202', '2026-10-19T09:00:00Z', { mine: true }),
  ] });
  const l = lanes(a);
  assert.deepStrictEqual(l.merged, ['worker#40', 'PROJ-200'], 'not 20 days back, nor yours');
  const abc = card(a, 'ABC-12');
  assert.deepStrictEqual([abc.lane, abc.prs.map(p => p.state).pop(), abc.merged], ['rereview', 'merged', '2026-10-18T09:00:00Z']);
  const p = card(a, 'PROJ-200');
  assert.deepStrictEqual([p.prs.map(x => x.number), p.merged, p.summary], [[30, 31], '2026-10-19T09:00:00Z', 'PROJ-200 summary']);
  // a merge is a moment (paneutil.when): past a day its day and time, local, so a pattern
  assert.match(u.mergedText(p.merged, NOW), /^merged (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d:\d\d$/);
  assert.deepStrictEqual([u.mergedText(new Date(NOW - 3 * 36e5).toISOString(), NOW), u.mergedText('', NOW), u.mergedText(new Date(NOW + 6e5).toISOString(), NOW)], ['merged 3h ago', 'merged', 'merged now']);
  assert.deepStrictEqual(lanes(answer()).merged, [], 'an answer without merged has none');
});

test('folds fold the lanes they name, whatever they hold', () => {
  const b = u.boardOf(answer(), { now: NOW, folds: { rereview: true, merged: true } });
  assert.deepStrictEqual(b.filter(l => l.folded).map(l => [l.id, l.count > 0]), [['reviewing', false], ['rereview', true], ['approved', false], ['merged', false]], 'those named, and an empty lane beside those holding cards, as the Board\'s do');
  assert.deepStrictEqual(u.boardOf(answer(), { now: NOW, folds: { reviewing: false } }).filter(l => l.folded).map(l => l.id), ['approved', 'merged'], 'one opened by hand stays open, empty or not');
  assert.deepStrictEqual([u.laneFolded({}, 'x', 0, 0), u.laneFolded({}, 'x', 0, 3), u.laneFolded({}, 'x', 2, 3), u.laneFolded({ x: true }, 'x', 2, 3)], [false, true, false, true], 'an empty board folds nothing');
  assert.strictEqual(b.find(l => l.id === 'rereview').count, 1, 'a folded lane still counts its cards');
  assert.strictEqual(u.cardCount(b), 4, 'the review work in hand, Merged aside');
});

test('a team chip brings that team\'s PRs onto the board; Keep on review board keeps them once it is let go', () => {
  const a = answer(), web20 = a.prs.find(p => p.number === 20), blue = { teams: ['team-red', 'team-blue'] };
  assert.deepStrictEqual(lanes(a, { prefs: blue }).toreview, ['ABC-14', 'PROJ-124', 'worker#7']);
  const c = card(a, 'PROJ-124', { prefs: blue });
  assert.deepStrictEqual([c.prs[0].by, u.trackState(c, {})], ['team', 'team'], 'a card a chip alone brings offers Keep');
  assert.strictEqual(u.trackState(card(a, 'ABC-14'), {}), 'shown', 'your team\'s shows anyway');
  assert.strictEqual(u.trackState(card(a, 'PROJ-124', { marks: [prSpace(web20.url)] }), {}), 'shown', 'held by a space');
  const tracked = u.track({}, [web20]);
  assert.deepStrictEqual(tracked, { [web20.url]: true });
  assert.strictEqual(u.trackState(card(a, 'PROJ-124', { tracked }), { tracked }), 'tracked');
  assert.deepStrictEqual(lanes(a, { tracked }).toreview, ['ABC-14', 'PROJ-124', 'worker#7']);
  assert.strictEqual(card(a, 'PROJ-124', { tracked }).prs[0].by, 'tracked');
  assert.deepStrictEqual(u.untrack(tracked, [web20]), {});
  const draft = a.prs.find(p => p.number === 15);
  assert.deepStrictEqual(lanes(a, { tracked: u.track({}, [draft]) }).toreview, ['ABC-14', 'ABC-16', 'worker#7'], 'a draft you track shows');
  assert.deepStrictEqual(u.trackedOf({ a: true, b: false, '': true }), { a: true });
  assert.deepStrictEqual(u.trackedOf(['a']), {});
});

test('the team chips narrow the board: a team alone shows its PRs, yours to review only while your team is pressed', () => {
  const a = answer();
  assert.deepStrictEqual(lanes(a, { prefs: { teams: ['team-blue'] } }), { toreview: ['PROJ-124'], reviewing: [], rereview: [], waiting: ['PROJ-123'], approved: [], merged: [] });
  assert.deepStrictEqual(lanes(a, { prefs: { teams: [] } }), { toreview: [], reviewing: [], rereview: [], waiting: [], approved: [], merged: [] });
  assert.deepStrictEqual(lanes(a, { prefs: { teams: ['*'] } }).toreview, ['ABC-14', 'PROJ-124', 'worker#11', 'worker#7'], 'All: every team and none, your PRs aside');
  const theirs = { ...a, prs: a.prs.filter(p => p.section !== 'team') };
  assert.deepStrictEqual(lanes({ ...theirs, myTeam: null }, { prefs: {} }), lanes(theirs), 'with no team of yours, what concerns you');
  const held = [prSpace(`${GH}web/pull/20`)];
  assert.deepStrictEqual(lanes(a, { marks: held, prefs: { teams: [] } }).reviewing, [], 'a space\'s PR goes with your team let go');
  assert.deepStrictEqual(lanes(a, { marks: held }).reviewing, ['PROJ-124'], 'and shows with it pressed');
  assert.deepStrictEqual(u.chipCounts(a, {}), { '*': 8, 'team-red': 4, 'team-blue': 2, '': 2 }, 'the open PRs each team brings, drafts and yours aside');
  assert.deepStrictEqual(u.chipCounts(a, { prefs: { ci: 'fail' } }), { '*': 2, 'team-red': 1, 'team-blue': 1 }, 'through the other filters');
});

test('the search box and CI narrow the board, merged PRs by the search alone; Drafts shows every draft', () => {
  const a = answer({ merged: [merged('web', 30, 'PROJ-200', '2026-10-19T09:00:00Z'), merged('api', 160, 'ABC-12', '2026-10-18T09:00:00Z')] });
  assert.deepStrictEqual(lanes(a, { prefs: { ticket: 'abc-12' } }), { toreview: [], reviewing: [], rereview: ['ABC-12'], waiting: [], approved: [], merged: [] });
  assert.deepStrictEqual(lanes(a, { prefs: { ticket: 'PROJ-200' } }).merged, ['PROJ-200']);
  assert.deepStrictEqual(lanes(a, { prefs: { ticket: 'dave' } }).waiting, ['PROJ-123'], 'by author');
  assert.deepStrictEqual(card(a, 'ABC-12', { prefs: { ticket: 'abc-12' } }).prs.map(p => p.number), [9, 175, 12, 160], 'a key matches all its PRs, merged too');
  assert.deepStrictEqual(card(a, 'ABC-12', { prefs: { ticket: 'export' } }).prs.map(p => p.number), [9, 175, 12], 'a summary those it names');
  const fail = lanes(a, { prefs: { ci: 'fail' } });
  assert.deepStrictEqual([fail.toreview, fail.rereview, fail.waiting, fail.merged], [[], ['ABC-12'], ['PROJ-123'], ['PROJ-200']], 'CI leaves the merged lane be');
  assert.deepStrictEqual(card(a, 'ABC-12', { prefs: { ci: 'fail' } }).prs.map(p => p.number), [12, 160]);
  assert.deepStrictEqual(lanes(a, { prefs: { drafts: true } }).toreview, ['ABC-14', 'ABC-16', 'worker#7']);
  assert.deepStrictEqual([u.narrowed(null), u.narrowed({ ticket: ' ' }), u.narrowed({ ticket: 'x' }), u.narrowed({ ci: 'pass' }), u.narrowed({ teams: ['*'], drafts: true })],
    [false, false, true, true, false]);
  assert.strictEqual(u.allCards(u.boardOf(a, { now: NOW })), 5);
});

test('Show removed brings the dismissed PRs back, each card of them gone, and Restore undismisses them', () => {
  const a = answer({ merged: [merged('web', 30, 'PROJ-200', '2026-10-19T09:00:00Z')] });
  const kept = { [`${GH}worker/pull/7`]: '2026-10-20T06:30:00Z', [`${GH}web/pull/30`]: '2026-10-19T09:00:00Z', [`${GH}web/pull/20`]: '2026-10-20T06:30:00Z' };
  assert.deepStrictEqual([lanes(a, { kept }).toreview, lanes(a, { kept }).merged], [['ABC-14'], []]);
  assert.strictEqual(u.hiddenCount(a, { kept, now: NOW }), 2, 'another team\'s dismissed PR is not on the board anyway');
  assert.strictEqual(u.hiddenCount(a, { kept: {}, now: NOW }), 0);
  const back = lanes(a, { kept, showDismissed: true });
  assert.deepStrictEqual([back.toreview, back.merged], [['ABC-14', 'worker#7'], ['PROJ-200']]);
  const gone = card(a, 'worker#7', { kept, showDismissed: true });
  assert.deepStrictEqual([gone.gone, card(a, 'ABC-14', { kept, showDismissed: true }).gone], [true, false]);
  assert.deepStrictEqual(Object.keys(u.restore(gone, kept)).map(x => x.replace(GH, '')), ['web/pull/30', 'web/pull/20']);
});

test('Remove from review board untracks a tracked card, and dismisses one its section shows, merged ones too', () => {
  const a = answer({ merged: [merged('api', 160, 'ABC-12', '2026-10-18T09:00:00Z')] }), web20 = a.prs.find(p => p.number === 20);
  const tracked = u.track({}, [web20]);
  const off = u.removal(card(a, 'PROJ-124', { tracked }), tracked, {}, NOW);
  assert.deepStrictEqual(off, { tracked: {}, kept: {} });
  const gone = u.removal(card(a, 'ABC-12', { tracked }), tracked, {}, NOW);
  assert.deepStrictEqual(gone.tracked, tracked);
  assert.deepStrictEqual(Object.keys(gone.kept).map(x => x.replace(GH, '')).sort(), ['api/pull/160', 'api/pull/175', 'web/pull/12', 'worker/pull/9']);
  assert.ok(!lanes(a, { tracked, kept: gone.kept }).rereview.includes('ABC-12'), 'off the board until it changes');
});

test('pruneTracked drops the PRs a whole answer no longer lists, and keeps them all from a failed or partial one', () => {
  const t = { [`${GH}web/pull/20`]: true, [`${GH}api/pull/1`]: true, [`${GH}api/pull/160`]: true };
  const a = answer({ merged: [merged('api', 160, 'ABC-12', '2026-10-18T09:00:00Z')] });
  assert.deepStrictEqual(Object.keys(u.pruneTracked(t, a)), [`${GH}web/pull/20`, `${GH}api/pull/160`]);
  for (const bad of [{ error: 'boom' }, { more: 'https://github.com/search' }, { refreshing: true, prs: [] }]) assert.deepStrictEqual(u.pruneTracked(t, { ...a, ...bad }), t);
});

test('Open review workspace posts its ticket\'s review space with every PR of the ticket listed; a lone PR its PR space', () => {
  const a = answer();
  assert.deepStrictEqual(u.openRequest(card(a, 'ABC-12'), a), {
    kind: 'review', key: 'ABC-12', urls: [`${GH}api/pull/175`, `${GH}web/pull/12`, `${GH}worker/pull/9`],
  });
  assert.deepStrictEqual(u.openRequest(card(a, 'worker#7'), a), { kind: 'pr', url: `${GH}worker/pull/7` });
  assert.match(u.spaceTip(card(a, 'ABC-12'), a), /^Open ABC-12's review space/);
  const marks = [reviewSpace('ABC-12', [])];
  assert.strictEqual(u.spaceTip(card(a, 'ABC-12', { marks }), a), 'Show review-abc-12, the review space that holds ABC-12');
  assert.strictEqual(u.linksText(card(a, 'ABC-12')), [`${GH}worker/pull/9`, `${GH}api/pull/175`, `${GH}web/pull/12`].join('\n'));
});

// placed is the answer with tickets placed in Jira: ABC-14 a sub-task of the story ABC-12, which is in
// the epic ABC-1, PROJ-123 a story in the epic PROJ-1.
const placed = (extra = {}) => {
  const a = answer(extra), epic = (key, summary) => ({ key, summary, type: 'Epic', epic: true });
  for (const pr of [...a.prs, ...(a.merged || [])]) {
    if (pr.key === 'ABC-12') pr.ticket = { ...pr.ticket, type: 'Story', parent: epic('ABC-1', 'Exports'), epic: epic('ABC-1', 'Exports') };
    if (pr.key === 'ABC-14') pr.ticket = { ...pr.ticket, type: 'Sub-task', parent: { key: 'ABC-12', summary: 'Page the export', type: 'Story', epic: false }, epic: epic('ABC-1', 'Exports') };
    if (pr.key === 'PROJ-123') pr.ticket = { ...pr.ticket, type: 'Story', parent: epic('PROJ-1', 'Billing'), epic: epic('PROJ-1', 'Billing') };
  }
  return a;
};

test('Card Parent folds a sub-task\'s card into its parent\'s, merged PRs too, and opens the parent\'s review space', () => {
  const a = placed({ merged: [merged('api', 160, 'ABC-14', '2026-10-18T09:00:00Z')] }), parent = { card: 'parent' };
  assert.deepStrictEqual(lanes(a, { prefs: parent }), { toreview: ['worker#7'], reviewing: [], rereview: ['ABC-12'], waiting: ['PROJ-123'], approved: [], merged: [] });
  const c = card(a, 'ABC-12', { prefs: parent });
  assert.deepStrictEqual([c.summary, c.prs.map(p => [p.number, p.key]), c.epic.key], ['Page the export', [[180, 'ABC-14'], [9, 'ABC-12'], [175, 'ABC-12'], [12, 'ABC-12'], [160, 'ABC-14']], 'ABC-1']);
  assert.deepStrictEqual(u.openRequest(c, a, 'parent').urls.length, 5, 'its open PRs and those on the card');
  assert.match(u.spaceTip(c, a, 'parent'), /^Open ABC-12's review space: a worktree per PR at its head \(5 PRs\)/);
  assert.deepStrictEqual(lanes(a).toreview, ['ABC-14', 'worker#7'], 'a card per ticket by default');
});

test('Rows by epic: a row per epic, the oldest card\'s first, No epic last, each with its cards by lane; folds fold a row', () => {
  const b = u.boardOf(placed(), { now: NOW });
  const rows = u.rowsOf(b, { by: 'epic' });
  assert.deepStrictEqual(rows.map(r => [r.id, r.name, r.summary, r.count, r.folded]), [['ABC-1', 'ABC-1', 'Exports', 2, false], ['PROJ-1', 'PROJ-1', 'Billing', 1, false], ['', 'No epic', '', 1, false]]);
  const names = r => Object.fromEntries(Object.entries(r.lanes).filter(([, cs]) => cs.length).map(([l, cs]) => [l, cs.map(c => c.name)]));
  assert.deepStrictEqual(rows.map(names), [{ toreview: ['ABC-14'], rereview: ['ABC-12'] }, { waiting: ['PROJ-123'] }, { toreview: ['worker#7'] }]);
  assert.deepStrictEqual(u.rowsOf(b, { by: 'epic', folds: { 'epic:PROJ-1': true, 'team:PROJ-1': false } }).map(r => r.folded), [false, true, false]);
  assert.strictEqual(u.rowsOf(b, { by: 'none' }), null);
  assert.deepStrictEqual(u.rowsOf(u.boardOf(placed(), { now: NOW, prefs: { card: 'parent' } }), { by: 'epic' }).map(r => [r.id, r.count]), [['ABC-1', 1], ['PROJ-1', 1], ['', 1]]);
});

test('Rows by team: yours first, the others by name, No team last', () => {
  const a = placed(), b = u.boardOf(a, { now: NOW, prefs: { teams: ['*'] } });
  assert.deepStrictEqual(u.rowsOf(b, { by: 'team', answer: a }).map(r => [r.name, r.mine, r.count]), [['Team Red', true, 2], ['Team Blue', false, 2], ['No team', false, 2]]);
});

test('extra rows: a ticket\'s merged PR rides on its card, one a space holds that merged or closed stays on the board, the rest are left out', () => {
  const a = answer({ merged: [merged('api', 160, 'ABC-12', '2026-10-18T09:00:00Z')] });
  const held = { url: `${GH}web/pull/50`, repo: 'acme/web', number: 50, title: 'PROJ-300: dropped', key: 'PROJ-300', created: '2026-10-01T09:00:00Z', closed: '2026-10-19T09:00:00Z', merged: '', team: { id: 'team-blue', name: 'Team Blue' } };
  const extra = [
    merged('web', 61, 'ABC-12', '2026-10-19T09:00:00Z', { author: 'bob' }), // a sibling of an open card
    merged('web', 62, 'ZZZ-1', '2026-10-19T09:00:00Z'),                    // of no card
    { ...merged('web', 63, 'ABC-12', ''), merged: '', closed: '2026-10-19T09:00:00Z' }, // closed, no space: left out
    merged('api', 160, 'ABC-12', '2026-10-18T09:00:00Z'),                  // the answer has it already
    held,
  ];
  const marks = [prSpace(held.url)];
  const c = card(a, 'ABC-12', { extra, marks });
  assert.deepStrictEqual(c.prs.filter(p => p.state === 'merged').map(p => [p.number, p.by]), [[61, 'ticket'], [160, 'merged']]);
  const l = lanes(a, { extra, marks });
  assert.deepStrictEqual(l.merged, ['PROJ-300']);
  assert.deepStrictEqual(card(a, 'PROJ-300', { extra, marks }).prs.map(p => [p.number, p.by, p.closed]), [[50, 'space', '2026-10-19T09:00:00Z']]);
  assert.deepStrictEqual(lanes(a, { extra }).merged, [], 'without the space it holds nothing');
  assert.deepStrictEqual(lanes(a, { extra, marks, prefs: { ticket: 'nothing' } }).merged, [], 'the search box applies');
  const ext = u.extraOf(answer(), [{ ...merged('web', 64, 'ABC-14', '2026-10-19T09:00:00Z'), ticket: null }], [], {});
  assert.deepStrictEqual(ext.siblings[0].ticket, answer().prs.find(p => p.key === 'ABC-14').ticket, 'a ticket Jira named not taken from an open PR of its key');
});

test('extraAsk is every key of the cards and their PRs, and the spaces\' links the answer has not', () => {
  const a = answer(), b = u.boardOf(a, { now: NOW });
  const marks = [reviewSpace('ABC-14', [`${GH}api/pull/180`, `${GH}api/pull/999/`]), prSpace(`${GH}web/pull/50`), { kind: 'main', path: '/x', prs: [{ url: `${GH}web/pull/1` }] }];
  assert.deepStrictEqual(u.extraAsk(b, a, marks), { keys: ['ABC-12', 'ABC-14', 'PROJ-123'], urls: [`${GH}api/pull/999`, `${GH}web/pull/50`] });
  assert.deepStrictEqual(u.extraAsk([], a, []), { keys: [], urls: [] });
});

test('Unreviewed keeps the cards none of whose PRs anyone reviewed: you, or a reviewer who is no bot', () => {
  const a = answer();
  assert.deepStrictEqual(lanes(a, { prefs: { unreviewed: true } }), { toreview: ['ABC-14', 'worker#7'], reviewing: [], rereview: [], waiting: [], approved: [], merged: [] });
  const by = (login, bot) => ({ login, bot, state: 'COMMENTED', at: '2026-10-19T09:00:00Z' });
  const reviewedBy = r => answer({ prs: answer().prs.map(p => (p.number === 180 ? { ...p, reviews: [r] } : p)) });
  assert.deepStrictEqual(lanes(reviewedBy(by('copilot', true)), { prefs: { unreviewed: true } }).toreview, ['ABC-14', 'worker#7'], 'a bot\'s review is none');
  assert.deepStrictEqual(lanes(reviewedBy(by('bob', false)), { prefs: { unreviewed: true } }).toreview, ['worker#7']);
  assert.ok(u.reviewed({ decision: 'APPROVED' }) && !u.reviewed({ decision: 'REVIEW_REQUIRED' }), 'a row from before the reviews were read goes by GitHub\'s decision');
  assert.ok(!u.reviewed({ decision: 'APPROVED', reviews: [] }), 'with the reviews read, they decide');
  assert.ok(u.narrowed({ unreviewed: true }) && !u.narrowed({}));
});

test('pasteOf reads a message announcing PRs: its key, its title, its PRs each once', () => {
  assert.deepStrictEqual(u.pasteOf('[PROJ-123]: Speed up the export\nApi: https://github.com/acme/api/pull/12\nWeb: https://github.com/acme/web/pull/7/files\n'),
    { key: 'PROJ-123', title: 'Speed up the export', urls: ['https://github.com/acme/api/pull/12', 'https://github.com/acme/web/pull/7'] });
  assert.deepStrictEqual(u.pasteOf(':pr: PROJ-9 please <https://github.com/acme/api/pull/3|acme/api#3> and <https://github.com/acme/web/pull/4>'),
    { key: 'PROJ-9', title: '', urls: ['https://github.com/acme/api/pull/3', 'https://github.com/acme/web/pull/4'] }, 'Slack\'s links; a line with a link is no title');
  assert.deepStrictEqual(u.pasteOf('*PROJ-77* — Fix things\n• https://github.com/a/b/pull/1\n• https://github.com/a/b/pull/1#discussion_r1\n• https://github.com/A/B/pull/1'),
    { key: 'PROJ-77', title: 'Fix things', urls: ['https://github.com/a/b/pull/1'] }, 'a PR linked twice counts once');
  assert.deepStrictEqual(u.pasteOf('Review please\nhttps://github.com/acme/feature-ABC-12/pull/2'), { key: '', title: 'Review please', urls: ['https://github.com/acme/feature-ABC-12/pull/2'] },
    'a key inside a link is none');
  assert.deepStrictEqual(u.pasteOf('[PROJ-42] Store the widget\n• github.com/acme/api/pull/42\n• www.github.com/acme/feature-ABC-12/pull/2'),
    { key: 'PROJ-42', title: 'Store the widget', urls: ['https://github.com/acme/api/pull/42', 'https://github.com/acme/feature-ABC-12/pull/2'] },
    'links without https://, as Slack\'s tools answer them');
  assert.strictEqual(u.pasteOf('see notgithub.com/x/y/pull/1 and https://example.com/github.com/x/y/pull/2'), null);
  assert.strictEqual(u.pasteOf('PROJ-1 has no PR yet'), null);
  assert.strictEqual(u.pasteOf(null), null);
});

test('pastesOf reads a card per ticket a message announces, by the lines that start with a key', () => {
  const pr = n => `https://github.com/acme/api/pull/${n}`;
  assert.deepStrictEqual(u.pastesOf('Still need approvals on these:\n[PROJ-1]: Handle restores:\n• github.com/acme/api/pull/1\n• github.com/acme/api/pull/2\n*PROJ-2* — Update docs\n• github.com/acme/api/pull/3'),
    [{ key: 'PROJ-1', title: 'Handle restores', urls: [pr(1), pr(2)] }, { key: 'PROJ-2', title: 'Update docs', urls: [pr(3)] }],
    'an opening line with no PR is no card, nor any card\'s title');
  assert.deepStrictEqual(u.pastesOf(`Please look: ${pr(9)}\n:pr: PROJ-1 one\n• ${pr(1)}\nPROJ-2 two\n• ${pr(1)}\n• ${pr(2)}\nPROJ-1 again\n• ${pr(3)}`),
    [{ key: '', title: '', urls: [pr(9)] }, { key: 'PROJ-1', title: 'one', urls: [pr(1), pr(3)] }, { key: 'PROJ-2', title: 'two', urls: [pr(2)] }],
    'PRs before the first key are a card of their own; sections of one key join; a PR linked twice stays in the first');
  assert.deepStrictEqual(u.pastesOf(`[PROJ-5] Fix it, after PROJ-4\nNote: needs PROJ-3 first\n• ${pr(5)}`), [{ key: 'PROJ-5', title: 'Fix it, after PROJ-4', urls: [pr(5)] }],
    'a key inside a line starts no section');
  assert.deepStrictEqual(u.pastesOf(`Review please\n${pr(7)}`), [u.pasteOf(`Review please\n${pr(7)}`)]);
  assert.deepStrictEqual(u.pastesOf('PROJ-1 has no PR yet\nPROJ-2 neither'), []);
  assert.deepStrictEqual(u.pastesOf(null), []);
});

test('addPaste joins a message to the one of its key, moves a link pasted before, and unpaste and prunePasted drop links', () => {
  const at = '2026-10-20T15:00:00.000Z';
  let p = u.addPaste([], { key: 'new-1', title: 'New thing', urls: [`${GH}web/pull/20`, `${GH}lib/pull/5`] }, NOW);
  assert.deepStrictEqual(p, [{ key: 'NEW-1', title: 'New thing', urls: [`${GH}web/pull/20`, `${GH}lib/pull/5`], at }]);
  p = u.addPaste(p, { key: 'NEW-1', title: '', urls: [`${GH}lib/pull/6`] }, NOW);
  assert.deepStrictEqual(p[0].urls, [`${GH}web/pull/20`, `${GH}lib/pull/5`, `${GH}lib/pull/6`]);
  assert.strictEqual(p[0].title, 'New thing', 'a message without a title keeps the old one');
  p = u.addPaste(p, { key: '', title: 'Other', urls: [`${GH}LIB/pull/5`] }, NOW);
  assert.deepStrictEqual(p.map(g => [g.key, g.urls.length]), [['NEW-1', 2], ['', 1]], 'a link pasted again leaves its old message');
  assert.deepStrictEqual(u.unpaste(p, [{ url: `${GH}lib/pull/5` }]).map(g => g.key), ['NEW-1'], 'a message left with no link goes');
  assert.deepStrictEqual(u.pastedOf([null, { key: 'x', urls: [] }, { key: 'abc-1', urls: ['u'] }]), [{ key: 'ABC-1', title: '', urls: ['u'], at: '' }]);

  const old = '2026-09-01T09:00:00Z', recent = '2026-10-19T09:00:00Z';
  const rows = [merged('web', 20, 'PROJ-124', old), merged('lib', 5, '', old), { ...merged('lib', 6, '', ''), merged: '', closed: recent }];
  const two = [{ key: 'A-1', urls: [`${GH}web/pull/20`, `${GH}lib/pull/5`] }, { key: 'B-1', urls: [`${GH}lib/pull/6`] }, { key: 'C-1', urls: [`${GH}lib/pull/99`] }];
  assert.deepStrictEqual(u.prunePasted(two, { prs: [], merged: [] }, rows, NOW).map(g => g.key), ['B-1', 'C-1'], 'merged long ago goes; closed lately or unknown stays');
});

test('slackLinkOf reads a Slack message\'s link as the server does: https on a workspace\'s host, its channel and timestamp, a reply\'s thread', () => {
  const link = 'https://acme.slack.com/archives/C0123ABCD/p1700000000123456';
  assert.strictEqual(u.slackLinkOf(` ${link} `), link);
  assert.strictEqual(u.slackLinkOf('https://ACME.slack.com/archives/C0123ABCD/p1700000000123456?cid=C0123ABCD#x'), link, 'its case, other parameters and fragment dropped');
  assert.strictEqual(u.slackLinkOf(`${link}?thread_ts=1699999999.000100&cid=C0123ABCD`), `${link}?thread_ts=1699999999.000100&cid=C0123ABCD`);
  assert.strictEqual(u.slackLinkOf(`${link}?thread_ts=1700000000.123456`), link, 'a thread\'s own message is no reply');
  for (const bad of ['', null, 'PROJ-1', `http://acme.slack.com/archives/C0123ABCD/p1700000000123456`, 'https://slack.com.evil.example/archives/C1/p1700000000123456',
    'https://acme.slack.com/archives/C0123ABCD/1700000000123456', `${link}?thread_ts=now`, 'https://acme.slack.com:8443/archives/C0123ABCD/p1700000000123456',
    'https://github.com/acme/api/pull/12']) {
    assert.strictEqual(u.slackLinkOf(bad), '', String(bad));
  }
});

test('a message Add Slack PRs read keeps its link: in the store, joined to its key\'s, and on its card', () => {
  const at = '2026-10-20T15:00:00.000Z', link = 'https://acme.slack.com/archives/C0123ABCD/p1700000000123456';
  let p = u.addPaste([], { key: 'NEW-1', title: 'New thing', urls: [`${GH}web/pull/20`], slack: link }, NOW);
  assert.deepStrictEqual(p, [{ key: 'NEW-1', title: 'New thing', urls: [`${GH}web/pull/20`], at, slack: link }]);
  p = u.addPaste(p, { key: 'NEW-1', title: '', urls: [`${GH}worker/pull/11`] }, NOW);
  assert.strictEqual(p[0].slack, link, 'a paste joining it keeps the link');
  assert.deepStrictEqual(u.pastedOf([{ key: 'A-1', urls: ['u'], slack: 'https://evil.example/x' }]), [{ key: 'A-1', title: '', urls: ['u'], at: '' }], 'a link of no Slack message is dropped');
  const a = answer();
  assert.strictEqual(card(a, 'NEW-1', { pasted: p }).slack, link);
  assert.strictEqual(card(a, 'ABC-14', { pasted: p }).slack, '', 'a card of no Slack message has none');
});

test('a pasted message is a card of its PRs, kept on the board: the answer\'s, and those extra read, open or merged', () => {
  const a = answer();
  const lib = (n, more) => ({ url: `${GH}lib/pull/${n}`, repo: 'acme/lib', number: n, title: `lib ${n}`, author: 'carol', created: `2026-10-0${n}T09:00:00Z`, updated: '2026-10-19T09:00:00Z',
    key: '', section: 'other', team: { id: '', name: '' }, reviews: [], merged: '', closed: '', ...more });
  const extra = [lib(5), lib(6, { section: 'merged', merged: '2026-10-19T09:00:00Z' })];
  const pasted = [{ key: 'NEW-1', title: 'New thing', urls: [`${GH}web/pull/20`, `${GH}worker/pull/11`, `${GH}lib/pull/5`, `${GH}lib/pull/6`] }];
  const c = card(a, 'NEW-1', { pasted, extra });
  assert.strictEqual(c.summary, 'New thing');
  assert.strictEqual(c.lane, 'toreview');
  assert.deepStrictEqual(c.prs.map(p => [p.number, p.by, p.state]), [[5, 'tracked', 'toreview'], [20, 'tracked', 'toreview'], [11, 'tracked', 'toreview'], [6, 'pasted', 'merged']],
    'other teams\' PRs, and those the list has not, kept there');
  assert.strictEqual(card(a, 'PROJ-124', { pasted, extra }), undefined, 'its PRs leave their own cards');

  const keyless = card(a, 'web#20', { pasted: [{ key: '', title: '', urls: [`${GH}web/pull/20`, `${GH}worker/pull/11`] }] });
  assert.deepStrictEqual([keyless.key, keyless.summary, keyless.prs.map(p => p.number)], ['', 'PROJ-124: Theme the footer', [20, 11]], 'with no key, named by its oldest PR');
  assert.deepStrictEqual(card(a, 'ABC-14', { pasted: [{ key: 'ABC-14', urls: [`${GH}web/pull/20`] }] }).prs.map(p => p.number), [180, 20], 'a key joins its ticket\'s card');

  assert.deepStrictEqual(u.extraAsk(u.boardOf(a, { now: NOW, pasted }), a, [], pasted),
    { keys: ['ABC-12', 'ABC-14', 'NEW-1', 'PROJ-123', 'PROJ-124'], urls: [`${GH}lib/pull/5`, `${GH}lib/pull/6`] }, 'the links the answer has not are asked after');
  assert.deepStrictEqual(lanes(a, { pasted, extra, prefs: { unreviewed: true } }).toreview, ['NEW-1', 'ABC-14', 'worker#7'], 'the oldest card first');
});

test('a drop does what its lane means: Reviewing starts the review, Merged refuses, the others move the card by hand', () => {
  const a = answer(), w = card(a, 'worker#7');
  assert.deepStrictEqual(u.LANES.map(l => [l.id, u.dropRule(w, l.id)]), [
    ['toreview', null], ['reviewing', { act: 'start' }], ['rereview', { act: 'place' }], ['waiting', { act: 'place' }], ['approved', { act: 'place' }], ['merged', { refuse: u.MERGED_REFUSAL }]]);
  const held = card(a, 'ABC-14', { marks: [reviewSpace('ABC-14', [`${GH}api/pull/180`])] });
  assert.deepStrictEqual(u.dropRule({ ...held, lane: 'waiting' }, 'reviewing'), { act: 'place' }, 'a card a space holds only moves to Reviewing');
  assert.strictEqual(u.dropRule({ ...w, lane: 'merged' }, 'toreview'), null, 'a merged card stays');
  assert.strictEqual(u.dropRule({ ...w, gone: true }, 'waiting'), null, 'and a removed one');
  assert.strictEqual(u.dropRule(w, 'nowhere'), null);
});

test('a card moved by hand stays in its lane until a PR of it changes; moved back, or Return to, it is GitHub\'s again', () => {
  const a = answer(), w = card(a, 'worker#7');
  const placed = u.place({}, w, 'waiting');
  assert.deepStrictEqual(placed, { [w.id]: { lane: 'waiting', at: '2026-10-20T06:30:00Z' } }, 'kept with when its newest PR changed');
  const moved = card(a, 'worker#7', { placed });
  assert.deepStrictEqual([moved.lane, moved.auto, moved.placed], ['waiting', 'toreview', true]);
  assert.deepStrictEqual(lanes(a, { placed }).waiting, ['PROJ-123', 'worker#7']);
  const pushed = answer({ prs: a.prs.map(p => (p.number === 7 ? { ...p, updated: '2026-10-20T14:00:00Z' } : p)) });
  assert.deepStrictEqual([card(pushed, 'worker#7', { placed }).lane, card(pushed, 'worker#7', { placed }).placed], ['toreview', false], 'a PR that changed sends it back');
  assert.deepStrictEqual(u.place(placed, moved, 'toreview'), {}, 'moved to its own lane, it is no longer moved');
  assert.deepStrictEqual(u.unplace(placed, moved), {});
  assert.deepStrictEqual(u.placedOf({ a: { lane: 'merged' }, b: { lane: 'x' }, c: { lane: 'approved', at: 1 }, '': { lane: 'waiting' } }), { c: { lane: 'approved', at: '1' } });
  const kept = { ...placed, 'GONE-1': { lane: 'waiting', at: '' }, 'paste:https://github.com/acme/lib/pull/5': { lane: 'approved', at: '' } };
  assert.deepStrictEqual(Object.keys(u.prunePlaced(kept, a, [{ key: '', urls: [`${GH}lib/pull/5`] }])), [w.id, 'paste:https://github.com/acme/lib/pull/5'],
    'a card no PR of the answer nor a pasted message makes is let go');
  assert.deepStrictEqual(u.prunePlaced(kept, { ...a, partial: true, error: 'x' }), kept, 'a failed answer lets none go');
});

test('Start review fills Open review workspace: the ticket\'s review space, else one under a no-ticket key', () => {
  const a = answer();
  assert.deepStrictEqual(u.startRequest(card(a, 'ABC-14'), a), { key: 'ABC-14', urls: [`${GH}api/pull/180`] });
  assert.deepStrictEqual(u.startRequest(card(a, 'worker#7'), a), { key: 'nt-bump-the-queue-client', urls: [`${GH}worker/pull/7`] }, 'a lone PR of no ticket gets a review space too');
  const pasted = card(a, 'web#20', { pasted: [{ key: '', title: 'Theme it all!', urls: [`${GH}web/pull/20`, `${GH}worker/pull/11`] }] });
  assert.deepStrictEqual(u.openRequest(pasted, a), { kind: 'review', key: 'nt-theme-it-all', urls: [`${GH}web/pull/20`, `${GH}worker/pull/11`] },
    'a pasted card of no key opens one review space of all its PRs, not the first PR\'s space');
  assert.match(u.spaceTip(pasted, a), /^Open nt-theme-it-all's review space: a worktree per PR at its head \(2 PRs\)/);
  assert.deepStrictEqual([u.ntKeyOf({ summary: '123', prs: [{ repo: 'acme/web', number: 4 }] }), u.ntKeyOf({ summary: 'x'.repeat(60) }).length, u.ntKeyOf({})],
    ['nt-review-web-4', 43, 'nt-review-prs'], 'never nt- and digits alone, which reads as a Jira key; never long');
});

// Clean up offers the review and PR spaces whose PRs are all done: merged, closed, or approved by you
// with nothing pushed nor your review asked for again since; a space holding a PR not done, or one no
// row tells of yet, stays off it.
test('cleanupCandidates are the spaces whose PRs you all approved or that merged', () => {
  const open = (repo, n, more = {}) => ({ url: `${GH}${repo}/pull/${n}`, repo: `acme/${repo}`, number: n, title: `${repo} ${n}`, section: 'team', ...more });
  const a = {
    prs: [
      open('api', 1, { myReview: 'APPROVED', section: 'approved' }),
      open('api', 2, { myReview: 'APPROVED', pushedSinceMyReview: true }),
      open('api', 3, { myReview: 'COMMENTED' }),
      open('web', 4, { myReview: 'APPROVED', reRequested: true }),
      open('web', 5, { myReview: 'CHANGES_REQUESTED' }),
    ],
    merged: [merged('web', 6, 'ABC-6', '2026-10-19T10:00:00Z')],
  };
  const extra = [open('web', 7, { closed: '2026-10-18T10:00:00Z' })];
  const marks = [
    reviewSpace('ABC-1', [`${GH}api/pull/1`, `${GH}web/pull/6`]),
    reviewSpace('ABC-2', [`${GH}api/pull/2`]),
    reviewSpace('ABC-3', [`${GH}api/pull/1`, `${GH}api/pull/3`]),
    reviewSpace('ABC-4', [`${GH}web/pull/4`]),
    reviewSpace('ABC-9', [`${GH}web/pull/99`]),
    reviewSpace('ABC-0', []),
    { ...prSpace(`${GH}web/pull/6`), url: `${GH}WEB/pull/6/` }, // a link as typed: matched normalized
    prSpace(`${GH}web/pull/7`),
    prSpace(`${GH}web/pull/5`),
    { kind: 'main', path: '/home/you/code/spaces/main' },
  ];
  const got = u.cleanupCandidates(a, { marks, extra });
  assert.deepStrictEqual(got.map(c => [c.name, c.kind, c.key, c.prs.map(p => p.why).join(',')]), [
    ['pr-6', 'pr', '', 'merged'],
    ['pr-7', 'pr', '', 'closed'],
    ['review-abc-1', 'review', 'ABC-1', 'approved,merged'],
  ]);
  assert.deepStrictEqual(u.cleanupCandidates(null, { marks }), [], 'no list read yet');
  assert.strictEqual(u.cleanupWhy(got[2]), 'api#1 approved, web#6 merged');
  assert.strictEqual(u.cleanupWhy({ prs: [{ why: 'merged' }, { why: 'merged' }] }), 'all merged');
  assert.strictEqual(u.cleanupWhy(got[0]), 'merged');
});

test('Clean up words its button, its plans, its outcomes and its toast', () => {
  assert.deepStrictEqual(u.cleanupLabel(0).text, 'Clean up 0');
  assert.match(u.cleanupLabel(2).tip, /^Clean up the 2 review workspaces whose PRs you all approved or that merged/);
  const ready = { path: '/s/review-abc-1', ok: true, sessions: ['review-abc-1-sh'], trees: ['api', 'web'],
    belongings: [{ kind: 'terminals', what: '1 terminal', names: ['review-abc-1-sh'], goes: true }, { kind: 'review', what: 'a review of 2 comments (1 draft)', goes: true }] };
  assert.deepStrictEqual(u.cleanupPlan(ready), { ok: true, goes: 'kills review-abc-1-sh\nremoves the worktrees api, web and the folder\nends a review of 2 comments (1 draft)' });
  assert.deepStrictEqual(u.cleanupPlan({ path: '/s/pr-1', ok: true, sessions: [], trees: [], belongings: [] }), { ok: true, goes: 'removes the folder' });
  assert.deepStrictEqual(u.cleanupPlan({ ok: false, reason: 'api has uncommitted changes' }), { ok: false, goes: 'api has uncommitted changes' });
  assert.deepStrictEqual(u.cleanupPlan({ ok: false, forceable: true, reason: 'the folder also holds notes: Force removes them too' }),
    { ok: false, forceable: true, goes: 'the folder also holds notes: Force removes them too' });
  assert.deepStrictEqual(u.cleanupOutcome({ ...ready, killed: ['review-abc-1-sh'] }), { ok: true, text: 'Cleaned up; killed review-abc-1-sh; ended a review of 2 comments (1 draft)' });
  assert.deepStrictEqual(u.cleanupOutcome({ ok: false, reason: 'cannot remove', killed: ['x'] }), { ok: false, text: 'cannot remove; killed x' });
  assert.strictEqual(u.cleanupOutcome(null).ok, false);
  const nameOf = p => p.split('/').pop();
  assert.strictEqual(u.cleanupSummary([{ path: '/s/a', ok: true }, { path: '/s/b', ok: true }], nameOf), 'Cleaned up a and b');
  assert.strictEqual(u.cleanupSummary([{ path: '/s/a', ok: true }, { path: '/s/b', ok: true }, { path: '/s/c', ok: true }, { path: '/s/d', ok: false, reason: 'busy\nmore' }], nameOf),
    'Cleaned up 3 review workspaces; d not: busy');
  assert.strictEqual(u.cleanupSummary([], nameOf, 2), 'No answer for 2 spaces: the connection broke, and the server may still be cleaning them up');
  assert.strictEqual(u.cleanupSummary([]), 'Nothing was cleaned up');
});

test('startError says why a review could not start in plain words, with what to do next', () => {
  const u = require('../web/reviewboardutil.js');
  assert.match(u.startError('GitHub is off: put gh on the login PATH'), /^The review could not start: the GitHub CLI \(gh\) was not found\. Install it, or put it on your PATH, then start again\.$/);
  assert.strictEqual(u.startError('the origin of ~/code/api is no GitHub repo, so it has no api#308'),
    'The review could not start: your clone ~/code/api does not point at GitHub, so its pull request cannot be fetched. Point its origin at the GitHub repo, then start again.');
  assert.match(u.startError('gh: not signed in'), /needs a sign-in\. Run gh auth login/);
  assert.strictEqual(u.startError('disk full'), 'The review could not start: disk full');
  assert.strictEqual(u.startError(''), 'The review could not start: the server gave no reason');
});

test('the Filters button says in words which filters and layout are on', () => {
  const u = require('../web/reviewboardutil.js');
  assert.strictEqual(u.filtersText(null), 'Filters');
  assert.strictEqual(u.filtersText({ ticket: 'abc', teams: ['x'] }), 'Filters', 'the search and the team chips show beside it');
  assert.strictEqual(u.filtersText({ ci: 'fail', drafts: true }), 'Filters: CI failing, drafts');
  assert.strictEqual(u.filtersText({ ci: 'pass', unreviewed: true, card: 'parent', rows: 'team' }), 'Filters: CI passing, unreviewed, card per parent, rows by team');
});

test('w133n: without Jira, Card Parent and Rows Epic are off: not in effect, the button says only what is', () => {
  const u = require('../web/reviewboardutil.js'), off = { jira: false }, read = { jira: true };
  const p = { drafts: true, card: 'parent', rows: 'epic' };
  assert.strictEqual(u.filtersText(p, read), 'Filters: drafts, card per parent, rows by epic');
  assert.strictEqual(u.filtersText(p, off), 'Filters: drafts');
  assert.strictEqual(u.filtersText(p, null), 'Filters: drafts, card per parent, rows by epic', 'nothing read yet: as picked');
  assert.strictEqual(u.filtersText({ rows: 'team' }, off), 'Filters: rows by team', 'Rows Team reads no Jira');
  assert.deepStrictEqual([u.inEffect(p, off).card, u.inEffect(p, off).rows, u.inEffect(p, read).rows], ['ticket', 'none', 'epic']);
  assert.strictEqual(u.offPicks(p, off), 'Card: Parent and Rows: Epic are off until Jira is read');
  assert.strictEqual(u.offPicks({ rows: 'epic' }, off), 'Rows: Epic is off until Jira is read');
  assert.strictEqual(u.offPicks(p, read), '');
  assert.deepStrictEqual([u.jiraOff(off, 'card', 'parent'), u.jiraOff(off, 'rows', 'epic'), u.jiraOff(off, 'rows', 'team'), u.jiraOff(read, 'card', 'parent')], [true, true, false, false]);
});

test('slackFailure words a failed read', () => {
  for (const [r, want] of [
    [{ ok: false, status: 424, json: { error: 'x', mcp: { server: 'plugin:acme-ctx:ctx', status: 'needs-auth' } } },
      'Sign in to plugin:acme-ctx:ctx to read Slack. Run /mcp in a Claude Code terminal, sign in, then try again.'],
    [{ ok: false, status: 424, json: { error: 'x', mcp: { server: 'plugin:acme-ctx:ctx', status: 'failed' } } },
      'plugin:acme-ctx:ctx is not connected. Run /mcp in a Claude Code terminal, reconnect it, then try again.'],
    [{ ok: false, json: { error: 'the message could not be read: not_in_channel' } }, 'Cannot read the message: the message could not be read: not_in_channel'],
    [{ ok: false, status: 0, json: null, text: 'Failed to fetch' }, 'Cannot read the message: Failed to fetch'],
    [{ ok: true, json: { text: 'Lunch at noon?' } }, 'The message links no pull request on GitHub.'],
  ]) assert.strictEqual(u.slackFailure(r), want);
});

test('prFacts says a pull request as Add PRs lists it, from its row of GitHub', () => {
  const row = extra => ({ url: 'https://github.com/acme/api/pull/7', title: 'Retry the export', author: 'carol', additions: 120, deletions: 4, ci: 'pass', ...extra });
  const cases = [
    ['open, CI passing', row(), { title: 'Retry the export', author: 'carol', state: 'open', add: 120, del: 4, ci: 'CI passing', ciTone: 'ok' }],
    ['a draft, CI failing', row({ draft: true, ci: 'fail' }), { title: 'Retry the export', author: 'carol', state: 'draft', add: 120, del: 4, ci: 'CI failing', ciTone: 'bad' }],
    ['merged, CI running', row({ merged: '2026-12-01T10:00:00Z', ci: 'pending' }), { title: 'Retry the export', author: 'carol', state: 'merged', add: 120, del: 4, ci: 'CI running', ciTone: 'run' }],
    ['closed, no checks', row({ closed: '2026-12-01T10:00:00Z', ci: '' }), { title: 'Retry the export', author: 'carol', state: 'closed', add: 120, del: 4, ci: 'No CI', ciTone: '' }],
    ['merged wins over a draft', row({ merged: 'x', draft: true }), { title: 'Retry the export', author: 'carol', state: 'merged', add: 120, del: 4, ci: 'CI passing', ciTone: 'ok' }],
    ['no sizes read', row({ additions: undefined, deletions: null }), { title: 'Retry the export', author: 'carol', state: 'open', add: 0, del: 0, ci: 'CI passing', ciTone: 'ok' }],
    ['no row', null, null],
    ['a row with no link', { title: 'x' }, null],
  ];
  for (const [name, r, want] of cases) assert.deepStrictEqual(u.prFacts(r), want, name);
});

// ---- adds in the background (askspace's reviewadd.go): GET /api/reviews/adds as the board reads it

test('pastesOf and ntKeyOf read the messages of testdata/reviewpastes.json as reviewaddparse.go does', () => {
  const { cases } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'testdata', 'reviewpastes.json'), 'utf8'));
  const card = p => ({ key: p.key, name: p.key, summary: p.title, prs: p.urls.map(url => { const m = url.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/); return { url, repo: m[1], number: +m[2] }; }) });
  assert.ok(cases.length >= 10);
  for (const c of cases) {
    assert.deepStrictEqual(u.pastesOf(c.text), c.groups, c.text);
    assert.deepStrictEqual(u.pastesOf(c.text).map(p => u.ntKeyOf(card(p))), c.ntKeys, c.text);
  }
});

const ADD_ROW = n => ({ url: `${GH}web/pull/${n}`, repo: 'acme/web', number: n, title: `Web ${n}`, author: 'sam', additions: 1, deletions: 1 });
const adds = (...a) => ({ adds: a });
const addJob = (id, cards, more = {}) => ({ id, at: '2026-10-20T14:00:00Z', start: false, cards, ...more });
const addCard = (key, state, prs, more = {}) => ({ key, title: '', state, prs: prs.map(([n, s, row]) => ({ url: `${GH}web/pull/${n}`, state: s, ...(row ? { row: ADD_ROW(n) } : {}) })), ...more });

test('addRows and addStubs: a live add\'s PRs show at once, barred until read; a PR GitHub has none at stays as a link while its add is kept', () => {
  const a = adds(addJob('a1', [addCard('NEW-1', 'reading', [[1, 'read', true], [2, 'reading'], [3, 'missing']])]),
    addJob('a2', [addCard('NEW-2', 'read', [[4, 'read', true], [5, 'missing']]), addCard('NEW-3', 'gone', [])]));
  assert.deepStrictEqual(u.addRows(a).map(r => r.number), [1, 4]);
  const have = new Set(u.addRows(a).map(r => u.normURL(r.url)));
  assert.deepStrictEqual(u.addStubs(a, have).map(r => [r.number, r.key, r.adding, r.repo, r.title]),
    [[2, 'NEW-1', 'reading', 'acme/web', ''], [3, 'NEW-1', 'missing', 'acme/web', ''], [5, 'NEW-2', 'missing', 'acme/web', '']]);
  assert.deepStrictEqual(u.addStubs(adds(addJob('a3', [addCard('NEW-4', 'started', [[6, 'read', true]])])), new Set()), [], 'a card done has no stand-ins for PRs read');
});

test('addOf is how a card stands in its live add; addHolding the links live adds hold', () => {
  const a = adds(addJob('a1', [addCard('NEW-1', 'read', [[1, 'read', true]]), addCard('NEW-2', 'failed', [[2, 'failed']], { step: 'read', error: 'GitHub did not answer for web#2: 502' })]),
    addJob('a2', [addCard('NEW-3', 'starting', [[3, 'read', true]])], { start: true }));
  assert.strictEqual(u.addOf(a, [`${GH}web/pull/1`]), null, 'a card read, with no start, is the board\'s');
  assert.deepStrictEqual(u.addOf(a, [`${GH.toUpperCase()}WEB/PULL/2/`]), { id: 'a1', index: 1, state: 'failed', step: 'read', error: 'GitHub did not answer for web#2: 502', key: 'NEW-2', title: '', path: '',
    start: false, prs: { [`${GH}web/pull/2`]: 'failed' } });
  assert.deepStrictEqual([...u.addHolding(a)], [`${GH}web/pull/2`, `${GH}web/pull/3`]);
});

test('addSlacks are the threads still read or whose read failed; addFolds a thread read, once', () => {
  const link = 'https://example-team.slack.com/archives/C0EXAMPLE1/p1797877508410399';
  const a = adds(addJob('s1', [], { slack: { link, state: 'reading' } }), addJob('s2', [], { slack: { link, state: 'failed', error: 'signed out', mcp: { server: 'x', status: 'needs-auth' } } }),
    addJob('s3', [addCard('NEW-5', 'reading', [[5, 'reading']]), addCard('NEW-6', 'gone', [])], { slack: { link, state: 'read' } }),
    addJob('s4', [addCard('NEW-7', 'reading', [[7, 'reading']])], { slack: { link, state: 'read' }, folded: true }));
  assert.deepStrictEqual(u.addSlacks(a).map(x => [x.id, x.state, x.error, !!x.mcp]), [['s1', 'reading', '', false], ['s2', 'failed', 'signed out', true]]);
  assert.deepStrictEqual(u.addFolds(a), [{ id: 's3', groups: [{ key: 'NEW-5', title: '', urls: [`${GH}web/pull/5`], slack: link }] }]);
});

test('addEnd: an add ends once no step runs, in one notice; its key renewed by a retry, so each end is told once', () => {
  const failing = addJob('a1', [addCard('NEW-1', 'failed', [[1, 'failed']], { step: 'start', error: 'the origin of ~/code/web is no GitHub repo' }),
    addCard('', 'started', [[2, 'read', true]], { title: 'Fix it', path: '/ws/review-x', terminal: 'r' })], { start: true });
  assert.deepStrictEqual(u.addEnd(failing), { key: 'a1:end:0', id: 'a1', kind: 'failed', start: true,
    text: 'NEW-1: The review could not start: your clone ~/code/web does not point at GitHub, so its pull request cannot be fetched. Point its origin at the GitHub repo, then start again.',
    started: [{ index: 1, name: 'Fix it', path: '/ws/review-x', run: true }],
    failed: [{ index: 0, name: 'NEW-1', text: 'The review could not start: your clone ~/code/web does not point at GitHub, so its pull request cannot be fetched. Point its origin at the GitHub repo, then start again.' }] });
  assert.strictEqual(u.addEnd({ ...failing, tries: 2 }).key, 'a1:end:2', 'a retry renews the key');
  assert.strictEqual(u.addEnd({ ...failing, busy: true }), null, 'its worker still runs');
  assert.strictEqual(u.addEnd(addJob('a2', [addCard('NEW-2', 'started', [[3, 'read', true]]), addCard('NEW-3', 'starting', [[4, 'read', true]])], { start: true })), null, 'a card still starts');
  const two = addJob('a3', [addCard('NEW-2', 'started', [[3, 'read', true]], { path: '/ws/2' }), addCard('NEW-3', 'started', [[4, 'read', true]], { path: '/ws/3', terminal: 't' }), addCard('NEW-4', 'gone', [])], { start: true });
  assert.deepStrictEqual([u.addEnd(two).kind, u.addEnd(two).text], ['done', 'Started 2 reviews: NEW-2, NEW-3']);
  assert.strictEqual(u.addEnd(addJob('a4', [addCard('NEW-5', 'started', [[5, 'read', true]], { path: '/ws/5', terminal: 't' })], { start: true })).text, "Started NEW-5's review, its reviewer running");
  assert.strictEqual(u.addEnd(addJob('a5', [addCard('NEW-6', 'read', [[6, 'read', true], [7, 'missing']])])).text, 'Added 2 PRs to the review board');
  assert.deepStrictEqual(u.addEnd(addJob('s1', [], { slack: { link: 'https://x.slack.com/archives/C1/p1', state: 'empty' } })), { key: 's1:end:0', id: 's1', kind: 'empty', text: 'No PRs in that thread', started: [], failed: [] });
  const slackFailed = u.addEnd(addJob('s2', [], { slack: { link: 'https://x.slack.com/archives/C1/p2', state: 'failed', error: 'signed out', mcp: { server: 'plugin:acme-ctx:ctx', status: 'needs-auth' } } }));
  assert.deepStrictEqual([slackFailed.kind, slackFailed.failed.map(f => [f.index, f.name])], ['failed', [[null, 'The Slack thread']]]);
});

test('a PR of yours is never promised nor counted: Add PRs… finds it no card and adds nothing of it; the add\'s end leaves it out', () => {
  const url = n => `${GH}web/pull/${n}`, rows = rs => new Map(rs.map(r => [r.url.toLowerCase(), r]));
  const mine = n => ({ url: url(n), mine: true, section: 'mine', key: 'PROJ-9' }), theirs = n => ({ url: url(n), mine: false, section: 'requested', key: 'PROJ-21' });
  const found = [
    { name: 'your one PR', groups: [{ key: '', urls: [url(39)] }], rows: [mine(39)], want: { n: 1, cards: 0, yours: [url(39)] }, why: 'Nothing to add: that PR is yours, not for review' },
    { name: 'yours beside a teammate\'s, one card each', groups: [{ key: 'PROJ-9', urls: [url(39)] }, { key: 'PROJ-21', urls: [url(43)] }], rows: [mine(39), theirs(43)], want: { n: 2, cards: 1, yours: [url(39)] }, why: '' },
    { name: 'yours on a card beside a teammate\'s: the card stays', groups: [{ key: 'PROJ-9', urls: [url(39), url(43)] }], rows: [mine(39), theirs(43)], want: { n: 2, cards: 1, yours: [url(39)] }, why: '' },
    { name: 'two of yours', groups: [{ key: '', urls: [url(39), url(41)] }], rows: [mine(39), { ...mine(41), mine: false }], want: { n: 2, cards: 0, yours: [url(39), url(41)] }, why: 'Nothing to add: those PRs are yours, not for review' },
    { name: 'not read yet: promised as asked', groups: [{ key: '', urls: [url(39)] }], rows: [], want: { n: 1, cards: 1, yours: [] }, why: '' },
  ];
  for (const c of found) {
    assert.deepStrictEqual(u.foundCounts(c.groups, rows(c.rows)), c.want, c.name);
    assert.strictEqual(u.yoursWhy(c.groups, rows(c.rows)), c.why, c.name);
  }
  const items = [{ key: 'PROJ-9', kind: 'review', path: '/ws/review-proj-9' }, { key: 'PROJ-9', kind: 'ticket', path: '/ws/PROJ-9' }, { key: 'PROJ-13', kind: 'ticket', path: '/ws/PROJ-13' }];
  const paths = [
    { name: 'its ticket\'s workspace, not its review space', key: 'proj-9', want: '/ws/PROJ-9' },
    { name: 'no workspace of the key', key: 'PROJ-21', want: '' },
    { name: 'no key', key: '', want: '' },
  ];
  for (const c of paths) assert.strictEqual(u.workspaceOf(items, c.key), c.want, c.name);
  const ends = [
    { name: 'Add only, yours alone', a: addJob('y1', [addCard('PROJ-9', 'yours', [[39, 'yours', true]])]), want: ['done', 'Nothing added: that PR is yours, not for review'] },
    { name: 'Add only, yours beside a teammate\'s', a: addJob('y2', [addCard('PROJ-9', 'read', [[39, 'yours', true], [43, 'read', true]])]), want: ['done', 'Added 1 PR to the review board · 1 of yours left out'] },
    { name: 'a review started, two of yours left out', a: addJob('y3', [addCard('PROJ-2', 'started', [[39, 'yours', true], [43, 'read', true]], { path: '/ws/2' }), addCard('PROJ-3', 'yours', [[41, 'yours', true]])], { start: true }),
      want: ['done', "Started PROJ-2's review · 2 of yours left out"] },
    { name: 'started, every PR yours', a: addJob('y4', [addCard('PROJ-4', 'yours', [[39, 'yours', true], [41, 'yours', true]])], { start: true }), want: ['done', 'Nothing added: those PRs are yours, not for review'] },
  ];
  for (const c of ends) assert.deepStrictEqual([u.addEnd(c.a).kind, u.addEnd(c.a).text], c.want, c.name);
  const parts = addJob('y5', [addCard('PROJ-9', 'yours', [[39, 'yours', true]]), addCard('PROJ-21', 'reading', [[43, 'reading'], [39, 'yours', true]])]);
  assert.deepStrictEqual(u.addParts(parts).map(p => [p.name, p.words]), [['PROJ-9', 'Yours · not for review'], ['PROJ-21', 'Reading 1 PR…']]);
  assert.strictEqual(u.addLine(parts).what, 'Adding 1 PR', 'the job line counts the PRs that will show');
});

test('addParts and addLine: the add\'s dialog lists its cards, each landing as it ends, under its job line', () => {
  const a = addJob('a1', [addCard('NEW-1', 'started', [[1, 'read', true]], { terminal: 'r' }), addCard('NEW-2', 'reading', [[2, 'read', true], [3, 'reading'], [4, 'reading']]),
    addCard('NEW-3', 'gone', []), addCard('', 'failed', [[5, 'failed']], { step: 'read', error: 'GitHub did not answer for web#5: 502' })], { start: true });
  assert.deepStrictEqual(u.addParts(a).map(p => [p.index, p.name, p.state, p.words]), [[0, 'NEW-1', 'started', 'Review started, its reviewer running'], [1, 'NEW-2', 'reading', 'Reading 2 PRs…'],
    [3, 'web#5', 'failed', 'GitHub did not answer for web#5: 502']]);
  assert.deepStrictEqual(u.addLine(a), { what: 'Adding and starting 5 PRs', step: 'reading NEW-2 from GitHub', n: 2, of: 3 });
  assert.deepStrictEqual(u.addLine(addJob('a2', [addCard('NEW-4', 'starting', [[6, 'read', true]])], { start: true })), { what: 'Adding and starting 1 PR', step: "starting NEW-4's review", n: null, of: null });
  assert.deepStrictEqual(u.addLine(addJob('s', [], { slack: { link: 'https://x.slack.com/archives/C1/p1', state: 'reading' } })), { what: "Adding the Slack thread's PRs", step: 'reading the thread', n: null, of: null });
});

test('addAsk: a link a live add holds is left out, one on a pasted card joins it, whose review a start starts; the rest are fresh', () => {
  const onCard = { id: 'NEW-9', key: 'NEW-9', summary: 'Nine', prs: [{ url: `${GH}web/pull/9` }, { url: `${GH}web/pull/10` }], space: null };
  const onBoard = new Map([[`${GH}web/pull/9`, onCard]]), holding = new Set([`${GH}web/pull/8`]);
  const request = (g, isCard) => ({ key: g.key, urls: isCard ? g.prs.map(p => p.url) : g.urls });
  const groups = [{ key: 'new-1', title: 'One', urls: [`${GH}web/pull/7`, `${GH}web/pull/8`] }, { key: 'NEW-2', title: 'Two', urls: [`${GH}web/pull/9`] }];
  assert.deepStrictEqual(u.addAsk(groups, { onBoard, holding, request }), { fresh: [{ key: 'NEW-1', title: 'One', urls: [`${GH}web/pull/7`], request: null }], join: [onCard], held: [`${GH}web/pull/8`],
    groups: [{ key: 'NEW-1', title: 'One', urls: [`${GH}web/pull/7`], request: null }] });
  assert.deepStrictEqual(u.addAsk(groups, { onBoard, holding, request, start: true }).groups, [
    { key: 'NEW-1', title: 'One', urls: [`${GH}web/pull/7`], request: { key: 'new-1', urls: [`${GH}web/pull/7`] } },
    { key: 'NEW-9', title: 'Nine', urls: [`${GH}web/pull/9`, `${GH}web/pull/10`], request: { key: 'NEW-9', urls: [`${GH}web/pull/9`, `${GH}web/pull/10`] } }]);
  assert.deepStrictEqual(u.addAsk(groups.slice(1), { onBoard: new Map([[`${GH}web/pull/9`, { ...onCard, space: { path: '/ws/r' } }]]), request, start: true }).groups, [], 'a card whose review is open already is not started again');
});
