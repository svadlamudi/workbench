// Tests for web/reviewstageutil.js, the reviewer's stages: every stage from fixtures, the request
// items of the board's cards, and the request page's words. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/reviewstageutil.js');

const pr = (repo, number, extra = {}) => ({ url: `https://github.com/acme/${repo}/pull/${number}`, repo: `acme/${repo}`, number, title: `${repo} change`, ...extra });
const MARK = { kind: 'review', key: 'PROJ-12', prs: [pr('api', 308), pr('web', 44)] };
const draft = (id, extra = {}) => ({ id, status: 'draft', round: 0, body: id, ...extra });

const STAGES = {
  'a request with no space': [null, null, null, [], { cur: 'request', next: { actor: 'you', text: 'You: start review' }, status: 'Not started' }],
  'a space not started': [MARK, { comments: [] }, null, [], { cur: 'request', next: { actor: 'you', text: 'You: start review' }, status: 'Not started' }],
  'the first pass': [MARK, { comments: [draft('a')] }, { working: true }, [pr('api', 308, { ci: 'fail' })],
    { cur: 'first', next: { actor: 'agent', text: 'Agent: reviewing 2 PRs' }, status: 'First pass · 1 draft so far · api#308 CI failing' }],
  'your pass': [MARK, { comments: [draft('a'), draft('b'), draft('c', { status: 'resolved' })] }, { working: false }, [],
    { cur: 'yours', next: { actor: 'you', text: 'You: review 2 drafts, then submit' }, status: '2 drafts ready to walk' }],
  'a first pass with nothing found': [MARK, { comments: [] }, { working: false }, [], { cur: 'yours', next: { actor: 'you', text: 'You: walk the PRs' }, status: 'First pass done · no drafts' }],
  'published, waiting on the author': [MARK, { comments: [draft('a', { github: 'https://github.com/x', status: 'resolved' })] }, null, [pr('api', 308, { myReview: 'CHANGES_REQUESTED' })],
    { cur: 'publish', next: { actor: 'others', text: 'Waiting: author answers your review' }, status: 'Published 1 comment on 2 PRs' }],
  're-review after a push': [MARK, { comments: [draft('a', { github: 'g', status: 'resolved' })] }, null, [pr('api', 308, { myReview: 'COMMENTED', pushedSinceMyReview: true })],
    { cur: 'rereview', next: { actor: 'you', text: 'You: re-review api#308' }, status: '1 PR changed since your review' }],
  'approved one, watching both': [MARK, { comments: [draft('a', { github: 'g', status: 'resolved' })] }, null, [pr('api', 308, { myReview: 'APPROVED' })],
    { cur: 'approve', approved: false, next: { actor: 'others', text: 'Waiting: watching 2 PRs until they merge' }, status: 'Approved 1 of 2; awaiting further review: web#44; watching 2 PRs' }],
  'all merged': [MARK, { comments: [draft('a', { github: 'g', status: 'resolved' })] }, null, [pr('api', 308, { state: 'merged' }), pr('web', 44, { state: 'closed' })],
    { cur: 'approve', next: { actor: 'you', text: 'You: clean up' }, status: 'All 2 PRs merged or closed' }],

  'a left-out draft does not hold back approve': [MARK, { comments: [draft('a', { github: 'g', status: 'resolved' }), draft('b', { out: true })] }, null, [pr('api', 308, { myReview: 'APPROVED' }), pr('web', 44, { myReview: 'APPROVED' })],
    { cur: 'approve', approved: true, next: { actor: 'others', text: 'Waiting: watching 2 PRs until they merge' }, status: 'Approved 2 of 2; watching 2 PRs' }],
  'outdated drafts come first': [{ ...MARK, prs: [pr('api', 308, { dir: 'api-308', author: 'alex' }), pr('web', 44, { dir: 'web-44' })] },
    { comments: [draft('a'), draft('b', { status: 'outdated', file: 'api-308/x.go' }), draft('c', { status: 'outdated', file: 'api-308/y.go' })] }, { working: false }, [],
    { cur: 'yours', next: { actor: 'you', text: 'You: move 2 drafts to the new code' }, status: 'alex pushed api#308 while you drafted · 2 drafts outdated' }],
};

for (const [name, [mark, review, session, prs, want]] of Object.entries(STAGES)) {
  test(`stage: ${name}`, () => assert.deepStrictEqual(u.reviewStageOf(mark, review, session, prs), want));
}

test('stage: approved with the watcher paused says so', () => {
  const st = u.reviewStageOf(MARK, { comments: [draft('a', { github: 'g', status: 'resolved' })] }, null, [pr('api', 308, { myReview: 'APPROVED' })], { paused: true });
  assert.deepStrictEqual(st, { cur: 'approve', approved: false, next: { actor: 'you', text: 'You: resume watching' }, status: 'Approved 1 of 2; awaiting further review: web#44; watching paused' });
});

const CARD = { id: 'PROJ-12', key: 'PROJ-12', summary: 'Full mailboxes fail apart', authors: ['alex'], lane: 'toreview', space: null, slack: 'https://acme.slack.com/x', created: '2026-12-01T00:00:00Z',
  prs: [pr('api', 308, { requested: true, state: 'toreview' }), pr('web', 44, { requested: true, state: 'toreview' })] };

test('request cards: asked of you, in To review, no space yet', () => {
  const lanes = [{ id: 'toreview', cards: [CARD, { ...CARD, id: 'held', space: { path: '/s' } }, { ...CARD, id: 'none', prs: [pr('api', 1)] }] }, { id: 'reviewing', cards: [{ ...CARD, id: 'r', lane: 'reviewing' }] }];
  assert.deepStrictEqual(u.requestCards(lanes).map(c => c.id), ['PROJ-12']);
  const item = u.requestItem(CARD);
  assert.deepStrictEqual([item.path, item.kind, item.key, item.title, item.author, item.state, item.next], ['review-request:PROJ-12', 'review-request', 'PROJ-12', 'Full mailboxes fail apart', 'alex', 'you', { actor: 'you', text: 'You: start review' }]);
});

test('the request page names its consequence', () => {
  assert.strictEqual(u.requestHead(CARD, 'alex'), 'alex asked for your review · 2 PRs');
  assert.strictEqual(u.requestFrom(CARD), 'PROJ-12 · from GitHub and Slack');
  assert.strictEqual(u.startConsequence(CARD), 'Start creates review-proj-12 with a worktree per PR (api-308, web-44) and a review agent.');
});

test('a space whose drafts are not read yet says so instead of guessing Not started', () => {
  const st = u.reviewStageOf(MARK, null, null, []);
  assert.deepStrictEqual([st.cur, st.next, st.status, st.loading], ['request', { actor: 'none', text: 'Reading the review…' }, 'Reading the review…', true]);
  assert.strictEqual(u.reviewStageOf(MARK, null, { working: true }, []).cur, 'first', 'a reviewer at work is the first pass whatever is read');
});

test('Review myself, no agent: your pass with no first pass step', () => {
  const st = u.reviewStageOf(MARK, { comments: [] }, { working: false, self: true }, []);
  assert.deepStrictEqual([st.cur, st.next.text, st.status], ['yours', 'You: walk the PRs', 'Your pass · no agent']);
  const steps = [{ id: 'request' }, { id: 'first' }, { id: 'yours', cur: true }];
  assert.deepStrictEqual(u.selfSteps({ cur: 'yours', steps }).steps.map(s => s.id), ['request', 'yours']);
});

test('the author pushing while you draft is said, with Update to latest, and never moves the stage', () => {
  const pushed = [pr('api', 308, { author: 'jo', pushedSinceMyReview: true })];
  const st = u.reviewStageOf(MARK, { comments: [draft('a')] }, { working: false }, pushed);
  assert.deepStrictEqual([st.cur, st.status], ['yours', '1 draft ready to walk · jo pushed api#308: update to latest']);
  assert.strictEqual(u.pushedText('jo', [{ url: MARK.prs[0].url, head: '2315fff6aa', now: '9a41c07bb1' }]), 'jo pushed api#308 (2315fff → 9a41c07) while you draft');
  assert.strictEqual(u.pushedText('jo', []), '');
});

test('drafts left out of a publish are counted as not published, not as pending', () => {
  const comments = [draft('a', { github: 'g', status: 'resolved' }), draft('b', { out: true }), draft('c', { out: true })];
  const st = u.reviewStageOf(MARK, { comments }, null, [pr('api', 308, { myReview: 'COMMENTED' })]);
  assert.deepStrictEqual([st.cur, st.status], ['publish', 'Published 1 comment on 2 PRs · 2 not published']);
  assert.strictEqual(u.notPublished(comments).length, 2);
  assert.strictEqual(u.notPublished([draft('b', { out: true })]).length, 0, 'nothing is "not published" before a publish');
});

test('a request with no space is an ask named by what to do', () => {
  const card = { id: 'PROJ-13', key: 'PROJ-13', authors: ['jo'], created: '2026-01-05T10:00:00Z', prs: [pr('api', 309), pr('web', 45, { state: 'merged' })] };
  const ask = u.requestAsk(card);
  assert.deepStrictEqual([ask.id, ask.workspace, ask.kind, ask.title, ask.state], ['review-request:PROJ-13', 'review-request:PROJ-13', 'review', 'Start the review of PROJ-13', 'open']);
  assert.strictEqual(ask.detail, 'jo asked for your review of 1 PR: api#309');
});

test('a clean up that did not go names what blocks it, and never offers Force for a terminal at work', () => {
  const waiting = u.cleanupBlock('review-proj-12-1 is waiting for you: a question', { forceable: false, atWork: true });
  assert.deepStrictEqual([waiting.session, waiting.force], ['review-proj-12-1', false]);
  assert.match(waiting.text, /^review-proj-12-1 is waiting for you: a question\. Answer or stop it in its terminal/);
  assert.match(waiting.forceNote, /Force does not end a terminal at work/);
  assert.strictEqual(u.cleanupBlock('claude in review-proj-12-1 is busy').session, 'review-proj-12-1');
  assert.strictEqual(u.cleanupBlock('review-proj-14-sh-1 is running sleep', { atWork: true }).session, 'review-proj-14-sh-1', 'a shell running a command is named, so it can be opened');
  assert.strictEqual(u.cleanupBlock('review-proj-12-1 is running a background job').session, 'review-proj-12-1');
  const dirty = u.cleanupBlock('api-308 has uncommitted changes', { forceable: true });
  assert.deepStrictEqual([dirty.session, dirty.force, dirty.forceNote], ['', true, '']);
  assert.strictEqual(u.cleanupBlock(''), null);
});

test('the approved page follows the current state', () => {
  const rows = [{ ref: 'api#308', review: 'Approved', ci: 'fail', gone: false }, { ref: 'web#44', review: 'Approved', ci: 'pass', gone: false }];
  assert.match(u.watchText(rows, 'jo'), /^api#308: CI is red, so it cannot merge yet/);
  assert.match(u.watchText(rows.map(r => ({ ...r, gone: true })), 'jo'), /^Nothing: both PRs are merged or closed/);
  assert.match(u.cleanedText(2, 1), /Both PRs are merged or closed\. Clean up removes the 2 worktrees.*1 draft you did not publish goes with the space/);
});

test('only the reviewer session counts as the first pass, and never after comments are posted', () => {
  const mark = { ...MARK, reviewer: 'review-proj-12-1' };
  const sessions = (...pairs) => pairs.map(([session, state]) => ({ tmux: { session }, state }));
  assert.strictEqual(u.reviewerWorking(mark, sessions(['review-proj-12-sh-1', 'working'], ['review-proj-12-1', 'idle'])), false, 'a shell at work');
  assert.strictEqual(u.reviewerWorking(mark, sessions(['review-proj-12-1', 'working'])), true);
  assert.strictEqual(u.reviewerWorking(mark, [{ name: 'review-proj-12-1', state: 'starting' }]), true);
  assert.strictEqual(u.reviewerWorking(MARK, sessions(['review-proj-12-1', 'working'])), false, 'no reviewer ever ran');
  const posted = { comments: [draft('a', { github: { id: 1 }, status: 'published', round: 1 })] };
  const approvedPRs = MARK.prs.map(p => ({ ...p, myReview: 'APPROVED' }));
  assert.strictEqual(u.reviewStageOf(mark, posted, { working: true }, approvedPRs).cur, 'approve', 'Approved stays Approved');
  assert.strictEqual(u.reviewStageOf(mark, posted, { working: true }, []).cur, 'publish', 'Published stays Published');
});

test('a push the space does not hold is known from the watcher or the re-review, and stops an approval', () => {
  const url = MARK.prs[0].url, mark = { ...MARK, prs: [{ ...MARK.prs[0], head: '52c2709aa' }, { ...MARK.prs[1], head: 'aaa111' }] };
  assert.deepStrictEqual(u.pushesOf(mark, {}, { prs: [{ url, now: '0d7189b' }, { url: MARK.prs[1].url, now: 'AAA111' }] }), [{ url, head: '52c2709aa', now: '0d7189b' }]);
  assert.deepStrictEqual(u.pushesOf(mark, { pushed: { [url.toUpperCase()]: '0d7189b' } }, null).map(p => p.now), ['0d7189b']);
  assert.deepStrictEqual(u.pushesOf(mark, {}, { prs: [{ url, now: '52c2709' }] }), [], 'a short head of the same commit');
  assert.deepStrictEqual(u.pushesOf(MARK, {}, { prs: [{ url, now: '0d7189b' }] }), [], 'a space that never recorded its head is not guessed');
  assert.strictEqual(u.behindText([{ url }]), 'api#308 moved since this space read it: update to the latest and look before you approve');
});

test("the board's answer is reused only while fresh", () => {
  const now = Date.parse('2026-01-05T10:10:00Z');
  assert.strictEqual(u.freshAnswer({ fetched: '2026-01-05T10:09:30Z', prs: [] }, now, 60000), true);
  assert.strictEqual(u.freshAnswer({ fetched: '2026-01-05T10:00:00Z', prs: [] }, now, 60000), false);
  assert.strictEqual(u.freshAnswer({ prs: [] }, now, 60000), false);
  assert.strictEqual(u.freshAnswer(null, now, 60000), false);
});

// Marks made before the reviewer field: keys kind,title,key,prs,trees,created,path,project; their PRs
// keep the state gh wrote when the space was made ("OPEN"), and the board says the rest.
const oldMark = (key, prs) => ({ kind: 'review', title: `Review ${key}`, key, prs, trees: prs.map(p => `${p.repo.split('/')[1]}-${p.number}`), created: '2026-12-07T10:00:00Z',
  path: `/code/spaces/review-${key.toLowerCase()}`, project: `review-${key.toLowerCase()}` });
const boardMerged = (repo, number, extra = {}) => pr(repo, number, { section: 'merged', merged: '2026-12-09T15:04:05Z', closed: '', myReview: 'APPROVED', myReviewAt: '2026-12-07T11:00:00Z', ...extra });
const CLEAN_UP = { actor: 'you', text: 'You: clean up' };

test('merged PRs approved outside Workbench never read as a review to start', () => {
  const mark = oldMark('PROJ-809', [pr('api', 1, { state: 'OPEN' }), pr('web', 2, { state: 'OPEN' })]);
  const st = u.reviewStageOf(mark, { comments: [] }, null, [boardMerged('api', 1), boardMerged('web', 2)]);
  assert.deepStrictEqual(st, { cur: 'approve', next: CLEAN_UP, status: 'All 2 PRs merged or closed' });
  assert.deepStrictEqual(u.reviewStageOf(mark, null, null, [boardMerged('api', 1), boardMerged('web', 2)]).next, CLEAN_UP, 'known before the drafts are read');
});

test('drafts left in a space whose PR merged are said, never asked to be published', () => {
  const mark = oldMark('PROJ-1060', [pr('ops', 1937, { state: 'OPEN' })]);
  const five = { comments: ['a', 'b', 'c', 'd', 'e'].map(id => draft(id)) };
  const st = u.reviewStageOf(mark, five, null, [pr('ops', 1937, { merged: '2026-11-20T09:00:00Z', section: '' })]);
  assert.deepStrictEqual(st, { cur: 'approve', next: CLEAN_UP, status: 'All 1 PR merged or closed · 5 drafts never published' });
});

test('a mark of its own saying MERGED counts, and one PR still open keeps the space watching', () => {
  const mark = oldMark('PROJ-884', [pr('api', 5, { state: 'MERGED' }), pr('web', 6, { state: 'MERGED' }), pr('docs', 7, { state: 'OPEN' })]);
  assert.strictEqual(u.reviewStageOf(mark, { comments: [] }, null, [pr('docs', 7, { closed: '2026-12-10T00:00:00Z' })]).next.text, 'You: clean up');
  const open = u.reviewStageOf(mark, { comments: [] }, null, [pr('docs', 7, { myReview: 'APPROVED', section: 'approved', merged: '', closed: '' })]);
  assert.deepStrictEqual([open.cur, open.next.actor, open.status], ['approve', 'others', 'Approved 1 of 3; watching 1 PR']);
});

test('a review given on GitHub with no Workbench comment is a published review', () => {
  const mark = oldMark('PROJ-1123', [pr('api', 8, { state: 'OPEN' }), pr('web', 9, { state: 'OPEN' })]);
  const approved = [pr('api', 8, { myReview: 'APPROVED', merged: '' }), pr('web', 9, { myReview: 'APPROVED', merged: '' })];
  assert.deepStrictEqual(u.reviewStageOf(mark, { comments: [] }, null, approved).status, 'Approved 2 of 2; watching 2 PRs');
  const commented = u.reviewStageOf(mark, { comments: [] }, null, [pr('api', 8, { myReview: 'COMMENTED' })]);
  assert.deepStrictEqual([commented.cur, commented.next.text, commented.status], ['publish', 'Waiting: author answers your review', 'Reviewed 1 PR on GitHub']);
  assert.strictEqual(u.reviewStageOf(mark, { comments: [draft('a')] }, null, approved).cur, 'rereview', 'drafts after a review are a re-review');
  assert.strictEqual(u.reviewStageOf(mark, { comments: [] }, { working: true }, approved).cur, 'approve', 'a reviewer at work does not undo an approval');
});

test('a mark naming no reviewer began once comments were left, and finds its reviewer by the folder name', () => {
  const mark = oldMark('PROJ-12', [pr('api', 308, { state: 'OPEN' })]);
  assert.strictEqual(u.reviewStageOf(mark, { comments: [] }, null, []).status, 'Not started');
  const walked = u.reviewStageOf(mark, { comments: [draft('a', { status: 'resolved' })] }, null, []);
  assert.deepStrictEqual([walked.cur, walked.status], ['yours', 'First pass done · no drafts']);
  const sessions = (...pairs) => pairs.map(([session, state]) => ({ tmux: { session }, state }));
  assert.strictEqual(u.reviewerWorking(mark, sessions(['review-proj-12-1', 'working'])), true);
  assert.strictEqual(u.reviewerWorking(mark, sessions(['review-proj-12-sh-1', 'working'], ['review-proj-123-1', 'working'])), false, 'a shell, or another space');
});

test('isGone accepts every shape a merge arrives in', () => {
  for (const p of [{ state: 'merged' }, { state: 'MERGED' }, { state: 'CLOSED' }, { merged: true }, { merged: '2026-12-09T15:04:05Z' }, { closed: '2026-12-09T15:04:05Z' }, { section: 'merged', state: 'OPEN' }]) assert.strictEqual(u.isGone(p), true, JSON.stringify(p));
  for (const p of [{ state: 'OPEN' }, { state: 'open', merged: '', closed: '' }, { merged: false }, {}, null]) assert.strictEqual(u.isGone(p), false, JSON.stringify(p));
});

test('the PRs to ask after are those the list lacks and the mark does not know as gone', () => {
  const marks = [oldMark('PROJ-1', [pr('api', 1, { state: 'OPEN' }), pr('web', 2, { state: 'MERGED' }), pr('ops', 3, { state: 'OPEN' })]), { kind: 'pr', prs: [pr('docs', 4)] }];
  assert.deepStrictEqual(u.unreadPRs(marks, [pr('api', 1)]), ['https://github.com/acme/ops/pull/3']);
  assert.deepStrictEqual(u.unreadPRs([], []), []);
});

test('a push is worded by when it came: while you draft, or since your review', () => {
  const pushes = [{ url: MARK.prs[0].url, head: '7ea7a92aaaa', now: '2b119dcbbbb' }];
  assert.strictEqual(u.pushedText('sam', pushes), 'sam pushed api#308 (7ea7a92 → 2b119dc) while you draft');
  assert.strictEqual(u.pushedText('sam', pushes, 'since your review'), 'sam pushed api#308 (7ea7a92 → 2b119dc) since your review');
  assert.strictEqual(u.pushedText('sam', []), '');
});

test('a review space first opens on the layout of its stage, never the Agent chat', () => {
  assert.deepStrictEqual(['request', 'first', 'yours', 'publish', 'rereview', 'approve'].map(u.firstLayout), ['request', 'first', 'walk', 'page', 'walk', 'page']);
});

test('the approved page promises a clean up only when the watcher runs one', () => {
  assert.match(u.cleanText(2), /^When both merge, Workbench removes the 2 worktrees/);
  assert.match(u.cleanText(1, false), /^When it merges, Clean up shows in the header: it removes the 1 worktree and the review agent/);
});

test('your approval of every PR still open is the end state, until a push or a new request (D38)', () => {
  const posted = { comments: [draft('a', { github: 'g', status: 'resolved' })] };
  const ok = (repo, n, extra) => pr(repo, n, { myReview: 'APPROVED', myReviewAt: '2026-12-10T10:08:00Z', ...extra });
  const stage = prs => { const st = u.reviewStageOf(MARK, posted, null, prs); return [st.cur, !!st.approved]; };
  assert.deepStrictEqual(stage([ok('api', 308), ok('web', 44)]), ['approve', true]);
  assert.deepStrictEqual(stage([ok('api', 308), pr('web', 44, { state: 'merged' })]), ['approve', true], 'the merged ones need no approval');
  assert.deepStrictEqual(stage([ok('api', 308), pr('web', 44, { myReview: 'COMMENTED' })]), ['approve', false], 'approved in part stays open on the rest');
  assert.deepStrictEqual(stage([ok('api', 308)]), ['approve', false], 'a PR never reviewed is still open');
  assert.deepStrictEqual(stage([ok('api', 308), ok('web', 44, { pushedSinceMyReview: true })]), ['rereview', false], 'a push after the approval reopens');
  assert.deepStrictEqual(stage([ok('api', 308), ok('web', 44, { reRequested: true })]), ['rereview', false], 'so does a new request for your review');
  assert.deepStrictEqual(stage([pr('api', 308, { state: 'merged' }), pr('web', 44, { state: 'merged' })]), ['approve', false], 'all merged is its own state');
});

test('a head the watcher read is a push since your review only when the review was not of it', () => {
  const held = 'a'.repeat(40), now = 'b'.repeat(40), later = 'c'.repeat(40);
  const mine = extra => ({ myReview: 'APPROVED', myReviewAt: '2026-12-10T10:08:00Z', ...extra });
  const cases = [
    ['no push read', mine(), '', '2026-12-10T10:03:00Z', false],
    ['the head the space holds', mine(), held, '2026-12-10T10:03:00Z', false],
    ['the commit you approved, on GitHub, the space behind it', mine({ myReviewHead: now }), now, '2026-12-10T10:13:00Z', false],
    ['a commit past the one you approved', mine({ myReviewHead: now }), later, '2026-12-10T10:13:00Z', true],
    ['no reviewed commit known, the head read before the review', mine(), now, '2026-12-10T10:03:00Z', false],
    ['no reviewed commit known, the head read after the review', mine(), now, '2026-12-10T10:13:00Z', true],
    ['no reviewed commit nor times known', { myReview: 'APPROVED' }, now, '', true],
    ['a PR not reviewed yet is behind by any other head', {}, now, '2026-12-10T10:03:00Z', true],
  ];
  for (const [name, row, push, checked, want] of cases) assert.strictEqual(u.pushedSince(row, push, held, checked), want, name);
});

test('the approved page says Clean up is in the header once all is approved', () => {
  assert.strictEqual(u.approvedCleanText(1, false), 'You approved it: Clean up is in the header now. It removes the 1 worktree and the review agent; your comments stay on GitHub. A push or a new request for your review reopens it.');
  assert.match(u.approvedCleanText(2, true), /^You approved every PR still open: .* reopens it; left alone, Workbench cleans up after the merge\.$/);
});

test('a draft written after an approval is a re-review to publish; one left out is only counted', () => {
  const approved = [pr('api', 308, { myReview: 'APPROVED' }), pr('web', 44, { myReview: 'APPROVED' })], posted = draft('a', { github: 'g', status: 'resolved' });
  const fresh = u.reviewStageOf(MARK, { comments: [posted, draft('b')] }, null, approved);
  assert.deepStrictEqual([fresh.cur, !!fresh.approved, fresh.next], ['rereview', false, { actor: 'you', text: 'You: review 1 draft, then submit' }]);
  const kept = u.reviewStageOf(MARK, { comments: [posted, draft('b', { out: true })] }, null, [pr('api', 308, { myReview: 'COMMENTED' }), pr('web', 44, { myReview: 'COMMENTED' })]);
  assert.deepStrictEqual([kept.cur, kept.status], ['publish', 'Published 1 comment on 2 PRs · 1 not published']);
  assert.deepStrictEqual([u.keptLabel(3), u.keptConsequence(1)], ['Submit 3 left out…', 'Puts the 1 draft you left out back in and opens Submit to GitHub; nothing posts until you click Submit to GitHub']);
});

test('a re-check runs while its session works, and its first seconds whatever the dashboard says', () => {
  const run = { name: 'review-proj-12-2', at: 1000 };
  const at = (state, now) => u.recheckOf(run, state ? [{ tmux: { session: 'review-proj-12-2' }, state }] : [], now);
  const cases = [
    ['not listed yet, just asked', '', 1000 + 5000, { running: true, ended: false }],
    ['idle while claude starts', 'idle', 1000 + 5000, { running: true, ended: false }],
    ['at work past the grace', 'working', 1000 + u.RECHECK_GRACE + 1, { running: true, ended: false }],
    ['starting past the grace', 'starting', 1000 + u.RECHECK_GRACE + 1, { running: true, ended: false }],
    ['idle past the grace: done', 'idle', 1000 + u.RECHECK_GRACE + 1, { running: false, ended: true }],
    ['never listed past the grace: done', '', 1000 + u.RECHECK_GRACE + 1, { running: false, ended: true }],
  ];
  for (const [name, state, now, want] of cases) assert.deepStrictEqual(at(state, now), want, name);
  assert.deepStrictEqual(u.recheckOf(null, [], 0), { running: false, ended: false }, 'none started');
  assert.deepStrictEqual(u.recheckOf(run, [{ tmux: { session: 'review-proj-12-sh-1' }, state: 'working' }], 1000 + u.RECHECK_GRACE + 1), { running: false, ended: true }, 'a shell at work is not the re-check');
});

test('the re-check is the agent\'s turn, in words that count the answers', () => {
  assert.deepStrictEqual(u.recheckNext('alex'), { actor: 'agent', text: "Agent: re-checking alex's answers" });
  assert.deepStrictEqual(u.recheckNext(''), { actor: 'agent', text: 'Agent: re-checking the answers' });
  assert.strictEqual(u.recheckLine(9), 'The agent is re-checking 9 answers…');
  assert.strictEqual(u.recheckLine(1), 'The agent is re-checking 1 answer…');
  assert.strictEqual(u.recheckLine(0), 'The agent is re-checking the answers…');
});

// w127a: Covers, the Submit dialog's right pane, lists a PR's drafts by file as GitHub orders a
// review's comments, each with its first words, a kind's prefix left out as its kind stands beside them
test('Covers lists the drafts by file, the new side first, each by its first words', () => {
  const c = (id, file, start, body, side = 'new') => ({ id, file, start, side, body });
  const files = u.coverFiles([c('b', 'edge-412/internal/lease.go', 240, 'x'), c('a', 'edge-412/internal/lease.go', 212, 'x', 'old'), c('r', 'edge-412/README.md', 3, 'x'), c('z', 'edge-412/internal/lease.go', 9, 'x')]);
  assert.deepStrictEqual(files.map(f => [f.path, f.dir, f.name, f.drafts.map(x => x.id)]),
    [['README.md', '', 'README.md', ['r']], ['internal/lease.go', 'internal', 'lease.go', ['z', 'b', 'a']]]);
  const words = [
    ['Blocking: the retry loop never backs off.\nMore.', 'The retry loop never backs off.'],
    ['nit: a table-driven test.', 'A table-driven test.'],
    ['Q: who can unblock?', 'Who can unblock?'],
    ['  point:  return the error', 'Return the error'],
    ['Log the job id.', 'Log the job id.'],
    ['', ''],
  ];
  for (const [body, want] of words) assert.strictEqual(u.coverWords({ body }), want, body);
  assert.strictEqual(u.coversCount(7, 7, 5), '7 comments in 5 files');
  assert.strictEqual(u.coversCount(1, 1, 1), '1 comment in 1 file');
  assert.strictEqual(u.coversCount(4, 8, 3), '4 of 8 drafts go · 3 files');
});
