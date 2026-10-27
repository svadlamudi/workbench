// Tests for web/dashutil.js's helpers of the session panel and the pull request rows. Run with:
// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const {
  MAX_PRS, isPRURL, prRef, prURLsOf, mentionedPRs, prState, reviewSummary, commentSummary, threadSummary, checksText, diffStat,
  hasConversation, outsideTerminals, hostLabel, focusLabel, resumeCommandOf, toolName, messageKeys, transcriptParams,
} = require('../web/dashutil.js');
const wbprofile = require('../web/profile.js');
// The profile the helpers read: the example's, everything on.
wbprofile.set(require('./fixtures/profile.json'));
test.after(() => wbprofile.reset());

const ID = '11111111-1111-4111-8111-111111111111';
const pr = (n, repo = 'web') => `https://github.com/example/${repo}/pull/${n}`;

test('takes pull request links apart, and nothing else', () => {
  assert.deepStrictEqual(prRef(pr(12)), { owner: 'example', repo: 'web', number: 12 });
  assert.deepStrictEqual(prRef('https://ghe.example.com:8443/team/app.web/pull/3'), { owner: 'team', repo: 'app.web', number: 3 });
  for (const u of ['', null, 'http://github.com/o/r/pull/1', 'https://github.com/o/r/issues/1', 'https://github.com/o/r/pull/1/files',
    'https://github.com/o/r/pull/1?x=1', 'https://github.com/o/r/pull/', 'javascript:alert(1)//github.com/o/r/pull/1']) {
    assert.ok(!isPRURL(u), String(u));
    assert.deepStrictEqual(prRef(u), { owner: '', repo: '', number: 0 }, String(u));
  }
});

test('lists a ticket\'s pull requests once each, skipping links that are none', () => {
  const t = { repos: [{ name: 'web', pr: { url: pr(12) } }, { name: 'api', pr: { url: pr(7, 'api') } }, { name: 'docs' },
    { name: 'dup', pr: { url: pr(12) } }, { name: 'bad', pr: { url: 'https://evil.example/x' } }, null] };
  assert.deepStrictEqual(prURLsOf(t), [pr(12), pr(7, 'api')]);
  assert.deepStrictEqual(prURLsOf({}), []);
  assert.deepStrictEqual(prURLsOf(null), []);
});

test('merges the pull requests a session mentions, the latest first, at most twenty', () => {
  assert.deepStrictEqual(mentionedPRs([pr(2), pr(1)], [pr(1), pr(3)], undefined), [pr(2), pr(1), pr(3)]);
  assert.deepStrictEqual(mentionedPRs(null, ['not a link', pr(4)]), [pr(4)]);
  const many = Array.from({ length: 30 }, (_, i) => pr(i + 1));
  assert.strictEqual(mentionedPRs(many).length, MAX_PRS);
});

test('names a pull request\'s state, a draft apart', () => {
  assert.deepStrictEqual(prState({ state: 'OPEN', draft: false }), { key: 'open', label: 'Open' });
  assert.deepStrictEqual(prState({ state: 'OPEN', draft: true }), { key: 'draft', label: 'Draft' });
  assert.deepStrictEqual(prState({ state: 'MERGED' }), { key: 'merged', label: 'Merged' });
  assert.deepStrictEqual(prState({ state: 'CLOSED' }), { key: 'closed', label: 'Closed' });
  assert.deepStrictEqual(prState({}), { key: '', label: '' });
  assert.deepStrictEqual(prState(null), { key: '', label: '' });
});

test('sums up where a review stands', () => {
  const r = (reviewDecision, approvedBy = [], changesRequestedBy = [], reviewRequested = []) => reviewSummary({ reviewDecision, approvedBy, changesRequestedBy, reviewRequested });
  assert.deepStrictEqual(r('APPROVED', ['alice', 'bob']), { text: 'Approved by alice, bob', tone: 'ok' });
  assert.deepStrictEqual(r('APPROVED', ['alice'], [], ['carol']), { text: 'Approved by alice, waiting for carol', tone: 'ok' });
  assert.deepStrictEqual(r('CHANGES_REQUESTED', ['alice'], ['bob']), { text: 'Changes requested by bob, approved by alice', tone: 'bad' });
  assert.deepStrictEqual(r('REVIEW_REQUIRED', [], [], ['dave', '@example/web']), { text: 'Review required from dave, @example/web', tone: 'warn' });
  assert.deepStrictEqual(r('REVIEW_REQUIRED'), { text: 'Review required', tone: 'warn' });
  // a repo that requires no review has no decision
  assert.deepStrictEqual(r('', ['alice']), { text: 'Approved by alice', tone: 'ok' });
  assert.deepStrictEqual(r('', [], ['bob']), { text: 'Changes requested by bob', tone: 'bad' });
  assert.deepStrictEqual(r('', [], [], ['carol']), { text: 'Review requested from carol', tone: '' });
  assert.deepStrictEqual(r(''), { text: '', tone: '' });
  assert.deepStrictEqual(reviewSummary(null), { text: '', tone: '' });
});

test('counts comments and unresolved threads, naming who wrote them and marking bots', () => {
  const p = {
    comments: { count: 5, authors: [{ login: 'github-actions', bot: true }, { login: 'alice' }] },
    threads: { unresolved: 1, total: 4, authors: [{ login: 'bob' }] },
  };
  assert.strictEqual(commentSummary(p), '5 comments: github-actions (bot), alice');
  assert.strictEqual(commentSummary({ comments: { count: 1, authors: [] } }), '1 comment');
  assert.strictEqual(commentSummary({ comments: { count: 0, authors: [] } }), '');
  assert.strictEqual(commentSummary({}), '');
  assert.strictEqual(threadSummary(p), '1 unresolved thread: bob');
  assert.strictEqual(threadSummary({ threads: { unresolved: 3, total: 3, authors: [] } }), '3 unresolved threads');
  assert.strictEqual(threadSummary({ threads: { unresolved: 0, total: 4 } }), '', 'all resolved');
});

test('words checks and size', () => {
  assert.deepStrictEqual(['green', 'red', 'running', 'none', '', 'bogus'].map(checksText), ['CI passing', 'CI failing', 'CI running', 'No CI', '', '']);
  assert.strictEqual(diffStat({ additions: 120, deletions: 34 }), '+120 −34');
  assert.strictEqual(diffStat({ additions: 0, deletions: 0 }), '+0 −0');
  assert.strictEqual(diffStat({ url: pr(1) }), '', 'not fetched');
});

test('tells sessions with a conversation, and those no terminal of Workbench\'s runs', () => {
  assert.ok(hasConversation({ id: ID, agent: 'claude' }));
  assert.ok(!hasConversation({ id: 'tmux:demo-sh-1', agent: 'shell' }));
  assert.ok(!hasConversation({ id: ID, agent: 'codex' }));
  assert.ok(!hasConversation(null));
  assert.ok(outsideTerminals({ id: ID, agent: 'claude', state: 'working' }));
  assert.ok(outsideTerminals({ id: ID, agent: 'claude', state: 'exited', resume: 'claude --resume ' + ID }));
  assert.ok(!outsideTerminals({ id: ID, agent: 'claude', tmux: { session: 'DEMO-1-claude' } }));
});

test('labels where a session runs and what Show in does there', () => {
  assert.strictEqual(hostLabel({ app: 'GoLand', tty: 'ttys026' }), 'GoLand · ttys026');
  assert.strictEqual(hostLabel({ app: 'tmux' }), 'tmux');
  assert.strictEqual(hostLabel(null), '');
  assert.strictEqual(focusLabel({ app: 'GoLand', focus: 'app' }), 'Show in GoLand');
  assert.strictEqual(focusLabel({ app: 'iTerm2', focus: 'exact' }), 'Show in iTerm2');
  assert.strictEqual(focusLabel({ app: 'tmux', focus: 'none' }), '');
  assert.strictEqual(focusLabel({ app: '', focus: 'app' }), '');
  assert.strictEqual(focusLabel(undefined), '');
});

test('makes the command resuming a session from any terminal', () => {
  assert.strictEqual(resumeCommandOf({ id: ID, agent: 'claude', state: 'working' }, '/src/web'), `cd /src/web && claude --resume ${ID}`);
  assert.strictEqual(resumeCommandOf({ id: ID, agent: 'claude', resume: `claude --resume ${ID}` }, '/Users/me/My Repo'), `cd '/Users/me/My Repo' && claude --resume ${ID}`);
  assert.strictEqual(resumeCommandOf({ id: ID, agent: 'claude' }, ''), `claude --resume ${ID}`);
  assert.strictEqual(resumeCommandOf({ id: 'tmux:x', agent: 'shell' }, '/src'), '');
});

test('names tool calls, an MCP tool by its own name', () => {
  assert.strictEqual(toolName('Bash'), 'Bash');
  assert.strictEqual(toolName('mcp__claude-in-chrome__navigate'), 'navigate');
  assert.strictEqual(toolName('mcp__plugin_acme-context_context__jira-issue'), 'jira-issue');
  assert.strictEqual(toolName(undefined), '');
});

test('keys messages so a list patch keeps them while they stay, and redraws them once they change', () => {
  const user = { role: 'user', text: 'Fix it', at: '2026-10-15T10:00:00Z' };
  const reply = { role: 'assistant', text: 'On it', at: '2026-10-15T10:00:05Z', tools: [{ name: 'Read', detail: '/a' }] };
  const [k1, k2] = messageKeys([user, reply]);
  assert.notStrictEqual(k1, k2);
  assert.deepStrictEqual(messageKeys([{ ...user }, { ...reply }]), [k1, k2], 'the same messages read again');
  const [, grown] = messageKeys([user, { ...reply, tools: [...reply.tools, { name: 'Edit', detail: '/a' }] }]);
  assert.notStrictEqual(grown, k2, 'a reply that called another tool');
  const twice = messageKeys([user, user]);
  assert.strictEqual(new Set(twice).size, 2, 'the same message twice');
  assert.deepStrictEqual(messageKeys(undefined), []);
});

test('asks for what changed since the conversation was read, unless asked to read it whole', () => {
  const conv = { size: 1234, modified: '2026-10-15T10:00:00.123Z' };
  assert.deepStrictEqual(transcriptParams(ID, null, 40), { id: ID, limit: 40 });
  assert.deepStrictEqual(transcriptParams(ID, conv, 40), { id: ID, limit: 40, size: 1234, modified: '2026-10-15T10:00:00.123Z' });
  assert.deepStrictEqual(transcriptParams(ID, conv, 40, true), { id: ID, limit: 40 });
});
