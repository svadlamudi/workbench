// Tests for the pure helpers of the GitHub writes of reviewing: Submit to GitHub… of a review space
// (reviewutil's github*: the drafts by PR, the choices, what each PR's review carries or why it does
// not go, what is posted and how it went, the review bar's button) and the PRs tab's Reply, Resolve
// and Unresolve of a review thread (prsutil's thread*). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { reviewutil: R } = require('../web/reviewutil.js');
const U = require('../web/prsutil.js');

const SVC = 'https://github.com/acme/svc/pull/175', SVC2 = 'https://github.com/acme/svc/pull/178', WEB = 'https://github.com/acme/web/pull/9';
const PRS = [
  { url: SVC, repo: 'acme/svc', number: 175, title: 'Serve the export', dir: 'svc-175' },
  { url: SVC2, repo: 'acme/svc', number: 178, title: 'Link the export', dir: 'svc-178' },
  { url: WEB, repo: 'acme/web', number: 9, title: 'Show the export', dir: 'web-9' },
];
const draft = (id, file, start, more = {}) => ({ id, file, side: 'new', start, end: start, body: `About ${id}.`, status: 'draft', round: 0, ...more });
const COMMENTS = [
  draft('d2', 'svc-175/pkg/x.go', 30),
  draft('d1', 'svc-175/pkg/x.go', 12),
  draft('d0', 'svc-175/pkg/x.go', 12, { side: 'old' }),
  draft('d6', 'svc-178/a.go', 2),
  draft('posted', 'svc-175/pkg/x.go', 3, { status: 'resolved', github: SVC + '#pullrequestreview-1' }),
  draft('sent', 'svc-175/pkg/x.go', 4, { status: 'submitted', round: 1 }),
  draft('stale', 'svc-175/pkg/x.go', 5, { status: 'outdated' }),
  draft('root', 'notes.md', 1),
  draft('svc-1750', 'svc-1750/x.go', 1),
  { id: 'doc', kind: 'doc', file: '', status: 'draft', round: 0, body: 'On the plan.' },
];

test('githubGroups groups the drafts on code by the PR whose folder holds their file, in the marker\'s order', () => {
  const { groups, other } = R.githubGroups(COMMENTS, PRS);
  assert.deepStrictEqual(groups.map(g => [g.url, g.ref, g.dir, g.drafts.map(c => c.id)]), [
    [SVC, 'acme/svc#175', 'svc-175', ['d1', 'd2', 'd0']],
    [SVC2, 'acme/svc#178', 'svc-178', ['d6']],
    [WEB, 'acme/web#9', 'web-9', []],
  ]);
  assert.deepStrictEqual(other.map(c => c.id), ['root', 'svc-1750', 'doc']);
  assert.deepStrictEqual(R.githubGroups(null, null), { groups: [], other: [] });
});

test('githubStart ticks every draft, and starts each PR on a comment with no words', () => {
  const { groups } = R.githubGroups(COMMENTS, PRS), ch = R.githubStart(groups);
  assert.deepStrictEqual([...ch.picked].sort(), ['d0', 'd1', 'd2', 'd6']);
  assert.deepStrictEqual([...ch.events], [[SVC, 'comment'], [SVC2, 'comment'], [WEB, 'comment']]);
  assert.deepStrictEqual([...ch.bodies.values()], ['', '', '']);
});

test('githubStart leaves a draft left out in the Comments pane unticked', () => {
  const { groups } = R.githubGroups([draft('in', 'svc-175/a.go', 1), draft('out', 'svc-175/a.go', 2, { out: true })], PRS);
  assert.deepStrictEqual([...R.githubStart(groups).picked], ['in']);
});

test('githubEvents turns approving and requesting changes off on your own PR, as GitHub refuses them', () => {
  assert.deepStrictEqual(R.githubEvents(false).map(e => [e.value, e.disabled]), [['comment', false], ['approve', false], ['request_changes', false]]);
  const own = R.githubEvents(true);
  assert.deepStrictEqual(own.map(e => [e.value, e.disabled]), [['comment', false], ['approve', true], ['request_changes', true]]);
  assert.strictEqual(own[1].title, 'GitHub does not let you approve your own pull request');
  assert.strictEqual(own[2].title, 'GitHub does not let you request changes on your own pull request');
});

test('githubPRPlan counts the drafts ticked inline and folded, and says why a review cannot go', () => {
  const { groups } = R.githubGroups(COMMENTS, PRS), [svc, svc2, web] = groups;
  const ch = R.githubStart(groups);
  // before GitHub was read: the drafts ticked, nothing counted yet
  let p = R.githubPRPlan(svc, ch, null);
  assert.deepStrictEqual([p.going, p.ticked, p.inline, p.folded, p.why], [true, ['d1', 'd2', 'd0'], null, null, '']);
  assert.strictEqual(R.githubCountText(p), '3 drafts: reading the diff on GitHub…');
  // read: one folded
  const plan = { url: SVC, head: 'aaaa1750000', inline: ['d1', 'd0'], folded: ['d2'], own: false };
  p = R.githubPRPlan(svc, ch, plan);
  assert.deepStrictEqual([p.inline, p.folded], [2, 1]);
  assert.strictEqual(R.githubCountText(p), '2 inline · 1 outside the diff, folded into the body');
  ch.picked.delete('d2');
  assert.strictEqual(R.githubCountText(R.githubPRPlan(svc, ch, plan)), '2 inline');
  // a head moved, a PR GitHub could not read
  p = R.githubPRPlan(svc, ch, { ...plan, moved: 'bbbb1750000' });
  assert.match(p.why, /head moved since this space took it \(aaaa175, now bbbb175\): bring it up to date first/);
  assert.strictEqual(R.githubPRPlan(svc, ch, { ...plan, error: 'acme/svc#175 is closed' }).why, 'acme/svc#175 is closed');
  // your own: a comment goes, an approval does not
  const own = { url: SVC2, head: 'h', inline: ['d6'], folded: [], own: true };
  assert.strictEqual(R.githubPRPlan(svc2, ch, own).why, '');
  ch.events.set(SVC2, 'approve');
  assert.strictEqual(R.githubPRPlan(svc2, ch, own).why, 'GitHub does not let you approve your own pull request');
  // a PR without drafts: left out on a bare comment, an approval alone goes, a request for changes needs words
  p = R.githubPRPlan(web, ch, { url: WEB, inline: [], folded: [] });
  assert.deepStrictEqual([p.going, p.why], [false, '']);
  assert.match(R.githubCountText(p), /^Left out/);
  ch.events.set(WEB, 'approve');
  p = R.githubPRPlan(web, ch, null);
  assert.deepStrictEqual([p.going, p.why, R.githubCountText(p)], [true, '', 'No drafts: the review alone']);
  ch.events.set(WEB, 'request_changes');
  assert.match(R.githubPRPlan(web, ch, null).why, /needs words or comments/);
  ch.bodies.set(WEB, '  Please split it.  ');
  p = R.githubPRPlan(web, ch, null);
  assert.deepStrictEqual([p.why, p.body], ['', 'Please split it.']);
  // nothing ticked of a PR with drafts, a bare comment: left out
  ch.picked.clear();
  assert.strictEqual(R.githubPRPlan(svc, ch, plan).going, false);
});

// w127a: an empty summary is no body; GitHub takes a request for changes only with the reviewer's words
test('githubPRPlan: a request for changes with drafts needs a summary; a comment or an approval does not', () => {
  const { groups } = R.githubGroups(COMMENTS, PRS), [svc] = groups;
  const plan = { url: SVC, head: 'aaaa1750000', inline: ['d1', 'd0'], folded: ['d2'], own: false };
  const cases = [
    ['comment', '', ''],
    ['approve', '', ''],
    ['comment', '   ', ''],
    ['request_changes', '', 'Request changes needs a summary on GitHub'],
    ['request_changes', ' \n ', 'Request changes needs a summary on GitHub'],
    ['request_changes', 'Please split it.', ''],
  ];
  for (const [event, body, why] of cases) {
    const ch = R.githubStart(groups);
    ch.events.set(SVC, event);
    ch.bodies.set(SVC, body);
    const p = R.githubPRPlan(svc, ch, plan);
    assert.deepStrictEqual([p.going, p.why, p.body], [true, why, body.trim()], `${event} ${JSON.stringify(body)}`);
    const sent = R.githubBody(groups, ch, new Map([[SVC, plan]])).reviews.find(r => r.url === SVC);
    assert.deepStrictEqual(sent, why ? undefined : { url: SVC, event, body: body.trim() }, `${event} ${JSON.stringify(body)} posts`);
  }
});

test('githubBody posts the drafts ticked of the PRs going with no why, and a review of each', () => {
  const { groups } = R.githubGroups(COMMENTS, PRS), ch = R.githubStart(groups);
  ch.events.set(SVC, 'request_changes');
  ch.bodies.set(SVC, 'Please look.');
  ch.events.set(SVC2, 'approve');
  const plans = new Map([[SVC2, { url: SVC2, own: true, inline: ['d6'], folded: [] }]]);
  assert.deepStrictEqual(R.githubBody(groups, ch, plans), {
    ids: ['d1', 'd2', 'd0'],
    reviews: [{ url: SVC, event: 'request_changes', body: 'Please look.' }],
  });
  ch.events.set(SVC2, 'comment');
  ch.picked.delete('d2');
  assert.deepStrictEqual(R.githubBody(groups, ch, plans), {
    ids: ['d1', 'd0', 'd6'],
    reviews: [{ url: SVC, event: 'request_changes', body: 'Please look.' }, { url: SVC2, event: 'comment', body: '' }],
  });
  assert.deepStrictEqual(R.githubBody([], ch), { ids: [], reviews: [] });
});

test('githubOutcomes toasts each PR\'s review, or why it did not go, or the refusal of the whole', () => {
  const refs = new Map([[SVC, 'acme/svc#175'], [SVC2, 'acme/svc#178'], [WEB, 'acme/web#9']]);
  const j = { workspace: '/ws/review-abc-12', results: [
    { url: SVC, ok: true, review_url: SVC + '#pullrequestreview-77', event: 'request_changes', posted: 3, folded: 2 },
    { url: SVC2, ok: true, review_url: SVC2 + '#pullrequestreview-78', event: 'approve', posted: 0, folded: 0 },
    { url: WEB, ok: false, event: 'comment', posted: 0, folded: 0, error: 'gh: Unprocessable Entity (HTTP 422)' },
  ] };
  assert.deepStrictEqual(R.githubOutcomes(j, 200, { refs }), [
    { ok: true, url: SVC, reviewURL: SVC + '#pullrequestreview-77', text: 'Requested changes on acme/svc#175: 3 comments inline, 2 in its body' },
    { ok: true, url: SVC2, reviewURL: SVC2 + '#pullrequestreview-78', text: 'Approved acme/svc#178' },
    { ok: false, url: WEB, text: 'acme/web#9: gh: Unprocessable Entity (HTTP 422)' },
  ]);
  assert.deepStrictEqual(R.githubOutcomes({ results: [{ url: SVC, ok: true, event: 'comment', posted: 1, folded: 0 }] }, 200), [
    { ok: true, url: SVC, reviewURL: SVC, text: `Reviewed ${SVC}: 1 comment inline` },
  ]);
  assert.deepStrictEqual(R.githubOutcomes({ error: 'pick the drafts to post, or a review to submit' }, 400, { error: 'x' }),
    [{ ok: false, url: '', text: 'pick the drafts to post, or a review to submit' }]);
  const lost = R.githubOutcomes(null, 0, { error: 'Failed to fetch' });
  assert.strictEqual(lost.length, 1);
  assert.strictEqual(lost[0].unknown, true);
  assert.match(lost[0].text, /^Workbench did not answer \(Failed to fetch\): the reviews may have been posted all the same/);
});

test('githubButton badges the drafts on the space\'s PRs, and says where they go', () => {
  const b = R.githubButton({ comments: COMMENTS }, PRS);
  assert.deepStrictEqual([b.label, b.badge, b.primary], ['Submit to GitHub…', 4, true]);
  assert.match(b.title, /^Post your 4 draft comments to GitHub as a review of each of 2 pull requests/);
  assert.match(R.githubButton({ comments: [draft('d6', 'svc-178/a.go', 2)] }, PRS).title, /as a review of acme\/svc#178 /);
  const none = R.githubButton({ comments: [] }, PRS);
  assert.deepStrictEqual([none.badge, none.primary], [0, false]);
  assert.match(none.title, /^Submit to GitHub…: review the space's pull requests on GitHub/);
});

test('threadActs offers Reply and Resolve on a thread, Reply and Unresolve on a resolved one, none elsewhere', () => {
  const thread = { id: 'PRRT_1', kind: 'thread', resolved: false };
  assert.deepStrictEqual(U.threadActs(thread).map(a => [a.c, a.label]), [['reply', 'Reply'], ['resolve', 'Resolve']]);
  assert.deepStrictEqual(U.threadActs({ ...thread, resolved: true }).map(a => a.c), ['reply', 'unresolve']);
  assert.deepStrictEqual(U.threadActs({ id: 'PRR_1', kind: 'review' }), []);
  assert.deepStrictEqual(U.threadActs({ id: 'IC_1', kind: 'comment' }), []);
  assert.deepStrictEqual(U.threadActs(thread, { github: false }), []);
  assert.deepStrictEqual(U.threadActs(thread, { busy: true }), []);
  assert.deepStrictEqual(U.threadActs(null), []);
});

test('threadBody and threadRoute are what a thread\'s write sends, and where', () => {
  const it = { id: 'PRRT_1', kind: 'thread' };
  assert.deepStrictEqual(U.threadBody('/ws/review-abc-12', SVC, it, 'reply', 'Fixed.'), { ws: '/ws/review-abc-12', url: SVC, thread: 'PRRT_1', body: 'Fixed.' });
  assert.deepStrictEqual(U.threadBody('/ws/T-9', SVC, it, 'resolve'), { ws: '/ws/T-9', url: SVC, thread: 'PRRT_1', resolved: true });
  assert.deepStrictEqual(U.threadBody('/ws/T-9', SVC, it, 'unresolve'), { ws: '/ws/T-9', url: SVC, thread: 'PRRT_1', resolved: false });
  assert.strictEqual(U.threadRoute('reply'), 'github/pr/thread/reply');
  assert.strictEqual(U.threadRoute('resolve'), 'github/pr/thread/resolve');
  assert.strictEqual(U.threadRoute('unresolve'), 'github/pr/thread/resolve');
});

test('threadOutcome says how a thread\'s write went, in gh\'s words when it failed', () => {
  const j = { url: SVC, repo: 'acme/svc', number: 175, thread: 'PRRT_1' };
  assert.deepStrictEqual(U.threadOutcome(j, 200, { act: 'reply', url: SVC }), { ok: true, text: 'Replied on acme/svc#175' });
  assert.deepStrictEqual(U.threadOutcome(j, 200, { act: 'resolve', url: SVC }), { ok: true, text: 'Resolved a thread of acme/svc#175' });
  assert.deepStrictEqual(U.threadOutcome(j, 200, { act: 'unresolve', url: SVC }), { ok: true, text: 'Unresolved a thread of acme/svc#175' });
  assert.deepStrictEqual(U.threadOutcome({ error: 'gh: Unprocessable Entity (HTTP 422)' }, 502, { act: 'reply', url: SVC }), { ok: false, text: 'gh: Unprocessable Entity (HTTP 422)' });
  assert.deepStrictEqual(U.threadOutcome(null, 503, { url: SVC, error: 'GitHub is off' }), { ok: false, text: 'GitHub is off' });
  const lost = U.threadOutcome(null, 0, { act: 'resolve', url: SVC, error: 'Failed to fetch' });
  assert.deepStrictEqual([lost.ok, lost.unknown], [false, true]);
  assert.match(lost.text, /may have reached GitHub all the same; get acme\/svc#175's feedback again/);
});

test('sendKey sends a reply on ⌘+Enter or Ctrl+Enter alone', () => {
  assert.strictEqual(U.sendKey({ key: 'Enter', metaKey: true }), true);
  assert.strictEqual(U.sendKey({ key: 'Enter', ctrlKey: true }), true);
  assert.strictEqual(U.sendKey({ key: 'Enter' }), false);
  assert.strictEqual(U.sendKey({ key: 'Enter', metaKey: true, shiftKey: true }), false);
  assert.strictEqual(U.sendKey({ key: 'Enter', ctrlKey: true, altKey: true }), false);
  assert.strictEqual(U.sendKey({ key: 'a', metaKey: true }), false);
  assert.strictEqual(U.sendKey(null), false);
});
