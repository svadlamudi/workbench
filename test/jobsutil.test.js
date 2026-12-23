// Tests for web/jobsutil.js: a job's dialog after submit in words (design/bg-work/SPEC.md 3.1): its
// line while it runs, how it ended, the footer each state offers, and where Open goes.
const test = require('node:test');
const assert = require('node:assert');
const J = require('../web/jobsutil.js');

const job = (state, extra = {}) => ({ id: 'j1', kind: 'job', state, key: 'PROJ-7', text: 'Adding 3 PRs', at: 1000, ended: 0, seen: false, can: {}, go: null,
  job: { name: 'review.add', step: 'reading PROJ-7 from GitHub', n: 1, of: 3, usually: 60000, parts: [] }, ...extra });

test('runs: a job queued, running or waiting runs; one ended, or any other kind, does not', () => {
  const got = ['queued', 'running', 'waiting', 'done', 'failed', 'stopped'].map(s => J.runs(job(s)));
  assert.deepStrictEqual(got, [true, true, true, false, false, false]);
  assert.strictEqual(J.runs({ kind: 'hold', state: 'running' }), false);
  assert.strictEqual(J.runs(null), false);
});

test('line: what it does and what it is at, the meter counting only for two or more', () => {
  const cases = [
    { name: 'three cards', r: job('running'), want: { what: 'Adding 3 PRs', step: 'reading PROJ-7 from GitHub', n: 1, of: 3 } },
    { name: 'one card', r: job('running', { job: { step: 'reading PROJ-7 from GitHub', n: 0, of: 1 } }), want: { what: 'Adding 3 PRs', step: 'reading PROJ-7 from GitHub', n: null, of: null } },
    { name: 'no job fields', r: { text: 'Making it' }, want: { what: 'Making it', step: '', n: null, of: null } },
  ];
  for (const c of cases) assert.deepStrictEqual(J.line(c.r), c.want, c.name);
});

test('usually: how long a job takes in words', () => {
  const cases = [[0, ''], [15000, 'a few seconds'], [60000, 'a minute or so'], [240000, 'a few minutes'], [600000, 'about 10 minutes']];
  for (const [ms, want] of cases) assert.strictEqual(J.usually(ms), want, String(ms));
});

test('ended and footer: each state\'s words and buttons, the primary last', () => {
  const board = { label: 'Show on Board', view: 'board', args: { mode: 'review' } };
  const cases = [
    { name: 'running', r: job('running'), ended: null, footer: [['background', 'Run in background', true]] },
    { name: 'done, with where it goes', r: job('done', { text: 'Added 3 PRs to the review board', go: board }),
      ended: { kind: 'done', text: 'Added 3 PRs to the review board', also: '', open: 'Show on Board', retry: false }, footer: [['open', 'Show on Board', false], ['done', 'Done', true]] },
    { name: 'done, nowhere to go', r: job('done', { text: 'Done' }), ended: { kind: 'done', text: 'Done', also: '', open: '', retry: false }, footer: [['done', 'Done', true]] },
    { name: 'failed, can run again', r: job('failed', { text: 'PROJ-7: no clone', also: 'but the reaction did not go', can: { retry: true }, go: board }),
      ended: { kind: 'failed', text: 'PROJ-7: no clone', also: 'but the reaction did not go', open: '', retry: true }, footer: [['close', 'Close', false], ['retry', 'Try again', true]] },
    { name: 'failed, cannot run again', r: job('failed', { text: 'It broke' }), ended: { kind: 'failed', text: 'It broke', also: '', open: '', retry: false }, footer: [['done', 'Done', true]] },
    { name: 'stopped midway, with where it goes: Open, as the bell\'s row has it', r: job('stopped', { text: 'Stopped: added 1 of 2 cards', go: board }),
      ended: { kind: 'stopped', text: 'Stopped: added 1 of 2 cards', also: '', open: 'Show on Board', retry: false }, footer: [['open', 'Show on Board', false], ['done', 'Done', true]] },
    { name: 'stopped, nowhere to go', r: job('stopped', { text: 'Stopped' }), ended: { kind: 'stopped', text: 'Stopped', also: '', open: '', retry: false }, footer: [['done', 'Done', true]] },
    { name: 'no longer kept', r: null, ended: { kind: 'gone', text: 'It is no longer kept: it ended long ago, or it was cleared.', also: '', open: '', retry: false }, footer: [['done', 'Done', true]] },
  ];
  for (const c of cases) {
    assert.deepStrictEqual(J.ended(c.r), c.ended, c.name);
    assert.deepStrictEqual(J.footer(c.r).map(b => [b.act, b.label, !!b.primary]), c.footer, c.name);
  }
  assert.strictEqual(J.footer(job('failed', { can: { retry: true } }))[1].guard, true, 'Try again is guarded');
});

test('took and title', () => {
  assert.strictEqual(J.took(job('done', { at: 1000, ended: 61000 })), 60000);
  assert.strictEqual(J.took(job('running')), 0);
  assert.strictEqual(J.title('Add PRs to review', job('running')), 'Add PRs to review · PROJ-7');
  assert.strictEqual(J.title('Add PRs to review', job('running', { key: '' })), 'Add PRs to review');
});

test('route: where a record\'s Open goes', () => {
  const cases = [
    { go: { view: 'board', args: { mode: 'review' } }, want: { to: 'board', mode: 'review' } },
    { go: { view: 'workspace', args: { path: '/ws/review-proj-7' } }, want: { to: 'workspace', path: '/ws/review-proj-7' } },
    { go: { view: 'workspace', args: {} }, want: null },
    { go: { view: 'settings', args: { tab: 'env' } }, want: { to: 'view', view: 'settings', args: { tab: 'env' } } },
    { go: null, want: null },
  ];
  for (const c of cases) assert.deepStrictEqual(J.route(c.go), c.want, JSON.stringify(c.go));
});

test('newEnd: an end seen while it was watched, not one read already ended', () => {
  assert.strictEqual(J.newEnd(job('running'), job('done')), true);
  assert.strictEqual(J.newEnd(job('done'), job('done')), false);
  assert.strictEqual(J.newEnd(null, job('done')), false);
  assert.strictEqual(J.newEnd(job('running'), job('waiting')), false);
});
