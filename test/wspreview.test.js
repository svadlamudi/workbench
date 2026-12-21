// Tests for web/wspreview.js, the quick look at a workspace the ⌥Tab switcher shows under its row.
const test = require('node:test');
const assert = require('node:assert');
const p = require('../web/wspreview.js');

test('nextOf: the first open ask, then the others; else the step\'s next, else the chip', () => {
  const asks = [{ title: 'Scope' }, { title: 'Naming' }, { title: 'Old', state: 'done' }, { title: 'Retry' }, { title: 'Budget' }];
  assert.deepStrictEqual(p.nextOf({ asks }, null), { you: true, title: 'Scope', more: ['Naming', 'Retry'], rest: 1 });
  assert.deepStrictEqual(p.nextOf({ step: { actor: 'you', next: 'You: review the hand-off' } }, null), { you: true, title: 'You: review the hand-off', more: [], rest: 0 });
  assert.deepStrictEqual(p.nextOf({ step: { actor: 'agent' } }, { word: 'Working', detail: 'writing retry.go' }), { you: false, title: 'Working: writing retry.go', more: [], rest: 0 });
});

test('linesOf: what the agent did last, the newest last', () => {
  const cases = [
    { name: 'nothing read', activity: null, want: [] },
    { name: 'working', activity: { writing: 'internal/upload/retry.go', lastLine: 'go test ./internal/upload/...', subagents: { done: 1, total: 3 } },
      want: [{ text: '1 of 3 subagents done', tone: '' }, { text: 'Edit internal/upload/retry.go', tone: 'cmd' }, { text: 'go test ./internal/upload/...', tone: '' }] },
    { name: 'stopped', activity: { lastLine: 'go build ./...', dead: true, exitCode: 1, exitReason: 'API Error: connection reset' },
      want: [{ text: 'go build ./...', tone: '' }, { text: 'API Error: connection reset', tone: 'fail' }, { text: 'the agent exited 1', tone: 'fail' }] },
  ];
  for (const c of cases) assert.deepStrictEqual(p.linesOf({}, c.activity), c.want, c.name);
});

test('filesOf: names for the workspace whose Changes the page holds, a count for another', () => {
  const files = ['a.go', 'b.go', 'c.go', 'd.go'].map(rel => ({ rel, status: 'modified' }));
  assert.deepStrictEqual(p.filesOf({ changed: 9 }, { files }), { n: 4, list: [{ name: 'a.go', status: 'M' }, { name: 'b.go', status: 'M' }, { name: 'c.go', status: 'M' }], more: 1, named: true });
  assert.deepStrictEqual(p.filesOf({ changed: 5 }, null), { n: 5, list: [], more: 5, named: false });
  assert.deepStrictEqual(p.filesOf({}, null), { n: 0, list: [], more: 0, named: false });
});

test('html: the agent\'s lines at the left; the files and the PRs at the right, only when there are any', () => {
  const m = p.model({ asks: [{ title: 'Pick <one>' }], changed: 2 }, { activity: { lastLine: 'ok' }, pr: { prs: [{ repo: 'api', number: 12, state: 'open', ci: 'red' }] } });
  const h = p.html(m);
  for (const want of ['Agent · last activity', '<div class="wp-l">ok</div>', 'Changed files · 2', '2 files changed', 'Pull requests · 1', 'api#12', 'data-ci="red"', 'checks failing']) assert.ok(h.includes(want), want);
  assert.ok(!h.includes('Needs you') && !h.includes('Pick &lt;one&gt;'), 'one ask is the chip\'s to say: the look does not repeat it');
  assert.strictEqual(m.listed, false);
  const none = p.html(p.model({}, {}));
  assert.ok(none.includes('wp wp-one') && !none.includes('Changed files') && !none.includes('Pull requests'), 'nothing to add: no right column');
});

test('the agent box is one line, worded one way, when it has no lines; a waiting session\'s question shows there', () => {
  for (const activity of [null, {}]) {
    const h = p.html(p.model({}, { activity }));
    assert.ok(h.includes(`<div class="wp-quiet">${p.NO_LINES}</div>`) && !h.includes('wp-term'), 'no empty frame');
  }
  const waits = p.html(p.model({ asks: [{ kind: 'waiting', title: 'Answer its question', detail: 'Ship behind a flag?' }] }, { activity: {} }));
  assert.ok(waits.includes('<div class="wp-quiet" data-you>Ship behind a flag?</div>') && !waits.includes('Answer its question'), 'the title is the chip\'s to say');
  assert.strictEqual(p.questionOf({ asks: [{ kind: 'turn', title: 'Reply' }] }), 'Waiting for your answer at its prompt');
  assert.strictEqual(p.questionOf({ asks: [{ kind: 'drafts', title: '7 drafts' }] }), '', 'a drafts ask is not a session\'s question');
});

test('the asks are listed once: by their sessions, most urgent first, else by the open asks; never in two columns', () => {
  const rows = [{ name: 's2', label: 'session 2', state: 'need', tone: 'you', glyph: 'dot', text: 'Answer its gate questions', age: '4m', tip: '' }, { name: 's1', label: 'session 1', state: 'need', tone: 'you', glyph: 'dot', text: 'Pick the cursor', age: '5m', tip: '' }];
  const it = { asks: [{ kind: 'gate', title: 'Answer its gate questions', session: 's2' }, { kind: 'waiting', title: 'Pick the cursor', session: 's1' }], sess: { rows } };
  const m = p.model(it, { activity: null }), h = p.html(m);
  assert.deepStrictEqual([m.listed, m.sessions.map(r => r.name), m.asks], [true, ['s2', 's1'], []]);
  const times = (hay, needle) => hay.split(needle).length - 1;
  assert.deepStrictEqual([times(h, 'Answer its gate questions'), times(h, 'Pick the cursor'), h.includes('Sessions · 2'), h.includes('Needs you'), h.includes('wp-n')], [1, 1, true, false, false]);
  const loose = p.model({ asks: [{ kind: 'drafts', title: '7 drafts' }, { kind: 'handoff', title: 'Review hand-off' }] }, {});
  assert.deepStrictEqual([loose.listed, loose.asks, loose.sessions], [true, ['7 drafts', 'Review hand-off'], []]);
  assert.ok(p.html(loose).includes('Asks · 2'));
});

test('the session rows are sessutil\'s own: the ones at rest fold into one line, as on the hover card', () => {
  const sessutil = require('../web/sessutil.js');
  const row = (name, state, tone, text) => ({ name, label: name, short: name, state, tone, glyph: 'dot', text, age: '2m', tip: '' });
  const rows = [row('s1', 'need', 'you', 'Pick the cursor'), row('s2', 'idle', 'idle', 'nothing running'), row('s3', 'idle', 'idle', 'turn ended')];
  const h = p.html(p.model({ asks: [{ kind: 'waiting', title: 'Pick the cursor', session: 's1' }], sess: { rows } }, {}));
  assert.ok(h.includes(sessutil.html(rows)), 'drawn by sessutil.html, not formatted here');
  assert.deepStrictEqual([h.split('class="ssr"').length - 1, h.includes('+2 idle')], [1, true]);
});

test('Home\'s look is Home\'s bar: its numbers, words and order (homeutil.summary)', () => {
  const homeutil = require('../web/homeutil.js');
  const its = [{ path: '/a', kind: 'ticket', asks: [], step: { actor: 'you', tone: 'you' } }, { path: '/b', kind: 'ticket', asks: [], step: { actor: 'none', tone: 'fail' } }, { path: '/c', kind: 'ticket', asks: [], step: { actor: 'agent', tone: 'work' } }];
  const m = p.model(null, { home: homeutil.summary(its, []) }), h = p.html(m);
  assert.deepStrictEqual(m.stats.map(x => [x.name, x.n]), [['Stopped', 1], ['You', 1], ['Working', 1]]);
  assert.deepStrictEqual([m.line, h.includes('data-tone="fail"><b>1</b><span>Stopped</span>'), h.includes('Changed files'), h.includes('wp-off')], ['1 needs you · 1 stopped · 1 working', true, false, false]);
  const withReview = p.html(p.model(null, { home: homeutil.summary([...its, { path: '/r', kind: 'review', asks: [] }], []) }));
  assert.ok(withReview.includes('<div class="wp-off">+ 1 review space</div>'), 'what the bar leaves out, in words');
  assert.deepStrictEqual(p.model(null, { home: homeutil.summary([], []) }).stats.map(x => [x.id, x.n]), [['you', 0]], 'no workspace: You alone');
});
