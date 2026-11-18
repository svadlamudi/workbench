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
  assert.strictEqual(u.mergedText(p.merged, NOW), 'merged 1d ago');
  assert.deepStrictEqual(lanes(answer()).merged, [], 'an answer without merged has none');
});

test('folds fold the lanes they name, whatever they hold', () => {
  const b = u.boardOf(answer(), { now: NOW, folds: { rereview: true, merged: true } });
  assert.deepStrictEqual(b.filter(l => l.folded).map(l => l.id), ['rereview', 'merged']);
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
