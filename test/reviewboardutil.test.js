// Tests for web/reviewboardutil.js, the pure helpers of the Board's Review mode, on
// testdata/reviews/list.json, an answer of GET /api/prs/reviews, with merged PRs and the spaces of GET
// /api/askspaces made up beside it: the mode the store keeps, the lanes in their order and which a
// group lands in, what is on the board and what is not (your PRs, drafts, other teams, the dismissed),
// the spaces that hold a PR, the merged lane, Track and Untrack, Remove from review board and what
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
  assert.deepStrictEqual(lanes(a, { kept }).toreview, ['ABC-14'], 'dismissed in the Reviews list, until it changes');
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

test('Track brings a group onto the board, To review; Untrack takes it off; trackState says which the list offers', () => {
  const a = answer(), web20 = a.prs.find(p => p.number === 20), abc14 = a.prs.find(p => p.number === 180);
  assert.strictEqual(u.trackState({ prs: [web20] }, {}), 'off');
  assert.strictEqual(u.trackState({ prs: [abc14] }, {}), 'shown', 'your team\'s shows anyway');
  assert.strictEqual(u.trackState({ prs: [web20] }, { marks: [prSpace(web20.url)] }), 'shown', 'held by a space');
  const tracked = u.track({}, [web20]);
  assert.deepStrictEqual(tracked, { [web20.url]: true });
  assert.strictEqual(u.trackState({ prs: [web20] }, { tracked }), 'tracked');
  assert.deepStrictEqual(lanes(a, { tracked }).toreview, ['ABC-14', 'PROJ-124', 'worker#7']);
  assert.strictEqual(card(a, 'PROJ-124', { tracked }).prs[0].by, 'tracked');
  assert.deepStrictEqual(u.untrack(tracked, [web20]), {});
  const draft = a.prs.find(p => p.number === 15);
  assert.deepStrictEqual(lanes(a, { tracked: u.track({}, [draft]) }).toreview, ['ABC-14', 'ABC-16', 'worker#7'], 'a draft you track shows');
  assert.deepStrictEqual(u.trackedOf({ a: true, b: false, '': true }), { a: true });
  assert.deepStrictEqual(u.trackedOf(['a']), {});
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
