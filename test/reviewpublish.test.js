// Tests for the publish, outdated-draft, re-review and approve helpers of web/reviewstageutil.js
// (FR04-FR06, FX02). Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/reviewstageutil.js');

const API = 'https://github.com/acme/api/pull/308', WEB = 'https://github.com/acme/web/pull/44';
const draft = (id, extra = {}) => ({ id, status: 'draft', round: 0, file: 'api-308/pkg/x.go', side: 'new', start: 12, end: 12, body: id, ...extra });
const thread = (id, pr, extra = {}) => ({ id, pr, body: id, replies: [], resolved: false, myCheck: false, ...extra });

test('kinds come from severity, else the words', () => {
  const ds = [draft('a', { severity: 'blocking' }), draft('b', { body: 'Q: why?' }), draft('c', { body: 'nit: name' }), draft('d', { body: 'Use a map.' }), draft('e', { body: 'Also this.' })];
  assert.deepStrictEqual(ds.map(u.kindOf), ['blocking', 'question', 'nit', 'point', 'point']);
  assert.strictEqual(u.kindText(ds), '1 blocking · 2 points · 1 question · 1 nit');
  assert.strictEqual(u.kindText([]), 'no comments');
});

test('the publish primary names what posts and where', () => {
  assert.strictEqual(u.publishLabel(10, 5), 'Publish 10 comments on 5 PRs · posts to GitHub');
  assert.strictEqual(u.publishLabel(1, 1), 'Publish 1 comment on 1 PR · posts to GitHub');
  assert.strictEqual(u.publishSub('alex', 3, 2), 'as alex · 3 comments on 2 PRs');
});

test('the preview is exactly what posts: inline comments and the folded body', () => {
  const ds = [draft('a', { body: 'Why new()?' }), draft('b', { file: 'api-308/README.md', start: 1, end: 2, body: 'Not in the diff.\nTwo lines.' }), draft('c', { side: 'old', start: 4, end: 4, body: 'Was fine.' })];
  const pv = u.previewOf(ds, ['b', 'c'], 'request_changes', 'Please look.');
  assert.deepStrictEqual(pv.inline, [{ id: 'a', file: 'pkg/x.go:12', body: 'Why new()?' }]);
  assert.strictEqual(pv.folded, 2);
  assert.strictEqual(pv.body, "Please look.\n\n**On lines outside this pull request's diff:**\n\n- `README.md:1-2`\n\n  > Not in the diff.\n  > Two lines.\n\n- `pkg/x.go:4` (before the change)\n\n  > Was fine.");
  assert.strictEqual(u.previewOf(ds.slice(0, 1), [], 'comment', '').body, '');
});

test('outdated drafts still in hold publish back until moved or dropped', () => {
  const cs = [draft('a', { status: 'outdated' }), draft('b', { status: 'outdated', out: true }), draft('c'), draft('d', { status: 'outdated', round: 2 })];
  assert.deepStrictEqual(u.outdatedPicked(cs).map(c => c.id), ['a']);
  assert.strictEqual(u.moveLabel(2), 'Move 2 drafts');
  assert.match(u.moveConsequence(1), /nothing posts/);
  assert.strictEqual(u.outdatedNote(42, '4c1e2d0abc'), 'your draft was on the old line 42 · force-push 4c1e2d0');
});

test('thread states tell the author, the agent and you apart', () => {
  assert.deepStrictEqual(u.threadState(thread('a', API, { resolved: true, myCheck: true })), { text: 'resolved · you checked', tone: 'ok' });
  assert.deepStrictEqual(u.threadState(thread('a', API, { agentCheck: 'fixed' })), { text: 'agent: fixed', tone: 'agent' });
  assert.deepStrictEqual(u.threadState(thread('a', API, { resolved: true })), { text: 'resolved by author', tone: '' });
  assert.deepStrictEqual(u.threadState(thread('a', API, { replies: [{ body: 'Yes' }] })), { text: 'answered', tone: '' });
  assert.deepStrictEqual(u.threadState(thread('a', API)), { text: 'open', tone: 'you' });
});

test('approve names the PRs whose comments are all resolved or checked', () => {
  const view = {
    prs: [{ url: API, state: 'open' }, { url: WEB, state: 'open' }, { url: 'https://github.com/acme/ops/pull/9', state: 'open', approved: true }],
    threads: [thread('a', API, { resolved: true }), thread('b', API, { myCheck: true }), thread('c', WEB, { replies: [{ body: 'later' }] })],
  };
  assert.deepStrictEqual(u.approveTargets(view).map(p => p.url), [API]);
  view.threads[2].myCheck = true;
  const ts = u.approveTargets(view);
  assert.strictEqual(u.approveLabel(ts), 'Approve api + web on GitHub · posts an approval');
  assert.match(u.approveConsequence(ts), /api#308, web#44/);
  view.threads[0].agentCheck = 'not-fixed';
  assert.deepStrictEqual(u.approveTargets(view).map(p => p.url), [WEB]);
});

test('the approved page says what waits and how it cleans up', () => {
  const mark = { prs: [{ url: API, repo: 'acme/api', number: 308 }, { url: WEB, repo: 'acme/web', number: 44 }] };
  const rows = u.approvedRows(mark, [{ url: API, myReview: 'APPROVED', ci: 'pass' }, { url: WEB, myReview: 'COMMENTED', ci: 'fail' }]);
  assert.deepStrictEqual(rows.map(r => [r.ref, r.review, r.ci]), [['api#308', 'Approved', 'pass'], ['web#44', 'Commented', 'fail']]);
  assert.strictEqual(u.watchText(rows, 'alex'), 'web#44 (CI red). Workbench watches both until they merge.');
  assert.strictEqual(u.cleanText(2), 'When both merge, Workbench removes the 2 worktrees and the review agent; your comments stay on GitHub.');
});

test('approving on GitHub asks first: the PRs and that their authors are notified', () => {
  const cases = [
    ['one PR, titled', [{ url: API, title: 'Add retries' }],
      { title: 'Approve 1 PR on GitHub?', text: '1. api #308, Add retries\n\nPosts an approval as you; its author is notified.', ok: 'Approve 1' }],
    ['two PRs, one untitled', [{ url: API, title: 'Add retries' }, { url: WEB }],
      { title: 'Approve 2 PRs on GitHub?', text: '1. api #308, Add retries\n2. web #44\n\nPosts an approval as you; their authors are notified.', ok: 'Approve 2' }],
  ];
  for (const [name, prs, want] of cases) assert.deepStrictEqual(u.approveConfirm(prs), want, name);
});
