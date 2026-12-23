// Tests for web/pendingspaceutil.js: the rail's and the Tree's entry for a space being made, from its
// job's record (design/bg-work/SPEC.md 4).
const test = require('node:test');
const assert = require('node:assert');
const P = require('../web/pendingspaceutil.js');

const NOW = 1000000;
const job = (name, state, extra = {}) => ({ id: 'j-' + name + '-' + state, kind: 'job', state, key: '', text: '', also: '', at: NOW - 5000, changed: NOW - 1000, ended: 0, can: {}, go: null, job: { name }, ...extra });
const ws = (path, key = '') => ({ path, key, name: key || path.split('/').pop() });

test('rows: which records give an entry, in what state and words', () => {
  const cases = [
    { name: 'a create running', r: job('space.create', 'running', { key: 'KEY-1', text: "Making KEY-1's workspace" }), want: [['KEY-1', 'running', 'Being made', false]] },
    { name: 'an open queued', r: job('space.open', 'queued', { key: 'ask-docs', text: 'Making ask-docs' }), want: [['ask-docs', 'running', 'Being made', false]] },
    { name: 'a task start waiting, named by its title', r: job('task.start', 'waiting', { text: 'Making the task space for Compare CSV libraries' }), want: [['Compare CSV libraries', 'running', 'Being made', false]] },
    { name: 'a code task start', r: job('task.start', 'running', { text: 'Making a no-ticket item for Fix the build' }), want: [['Fix the build', 'running', 'Being made', false]] },
    { name: 'failed with retry', r: job('space.create', 'failed', { key: 'KEY-1', text: 'Not made: the ticket CLI failed', can: { retry: true } }), want: [['KEY-1', 'failed', 'Not made', true]] },
    { name: 'failed without retry', r: job('space.open', 'failed', { key: 'ask-docs', text: 'Not made: no such repo' }), want: [['ask-docs', 'failed', 'Not made', false]] },
    { name: 'stopped', r: job('task.start', 'stopped', { text: 'Making the task space for Tidy up' }), want: [['Tidy up', 'stopped', 'Stopped', false]] },
    { name: 'done, the row not there yet', r: job('space.open', 'done', { key: 'ask-docs', ended: NOW - 2000 }), want: [['ask-docs', 'running', 'Being made', false]] },
    { name: 'done long ago, the row never came', r: job('space.open', 'done', { key: 'ask-docs', ended: NOW - P.HOLD_MS }), want: [] },
    { name: 'another job kind', r: job('review.add', 'running', { key: 'KEY-1' }), want: [] },
    { name: 'not a job', r: { id: 'h', kind: 'hold', state: 'running', key: 'KEY-1', job: { name: 'space.create' } }, want: [] },
  ];
  for (const c of cases) assert.deepStrictEqual(P.rows([c.r], [], NOW).map(x => [x.name, x.state, x.words, x.retry]), c.want, c.name);
});

test('rows: no entry once the inventory holds the space, by path, key or folder', () => {
  const cases = [
    { name: 'a create, its ticket key', r: job('space.create', 'running', { key: 'KEY-1' }), items: [ws('/w/spaces/KEY-1', 'KEY-1')], want: 0 },
    { name: 'an open that updates a space there already', r: job('space.open', 'running', { key: 'ask-docs' }), items: [ws('/w/spaces/ask-docs')], want: 0 },
    { name: 'a task start done, by its Open\'s path', r: job('task.start', 'done', { ended: NOW, go: { view: 'workspace', args: { path: '/w/spaces/task-tidy' } } }), items: [ws('/w/spaces/task-tidy')], want: 0 },
    { name: 'by its result\'s path', r: job('task.start', 'done', { ended: NOW, job: { name: 'task.start', result: { path: '/w/spaces/task-tidy' } } }), items: [ws('/w/spaces/task-tidy')], want: 0 },
    { name: 'a failed retry that made it', r: job('space.create', 'failed', { key: 'KEY-1' }), items: [ws('/w/spaces/KEY-1', 'KEY-1')], want: 0 },
    { name: 'another space only', r: job('space.create', 'running', { key: 'KEY-1' }), items: [ws('/w/spaces/KEY-2', 'KEY-2')], want: 1 },
  ];
  for (const c of cases) assert.strictEqual(P.rows([c.r], c.items, NOW).length, c.want, c.name);
});

test('rows: a task start keeps its title once its words say how it ended; one never seen running is a task space', () => {
  const names = new Map();
  const running = job('task.start', 'running', { id: 't1', text: 'Making the task space for Tidy up' });
  assert.deepStrictEqual(P.rows([running], [], NOW, names).map(x => x.name), ['Tidy up']);
  const failed = { ...running, state: 'failed', text: 'Not started: the day is gone' };
  assert.deepStrictEqual(P.rows([failed], [], NOW, names).map(x => x.name), ['Tidy up']);
  const unseen = job('task.start', 'stopped', { id: 't2', text: 'Stopped' });
  assert.deepStrictEqual(P.rows([unseen], [], NOW, names).map(x => x.name), ['Task space']);
  const create = job('space.create', 'failed', { id: 'c', text: 'Not made: no session' });
  assert.deepStrictEqual(P.rows([create], [], NOW, names).map(x => x.name), ['New workspace']);
});

test('rows: newest first, with the record\'s words as the tip', () => {
  const older = job('space.create', 'running', { id: 'a', key: 'KEY-1', at: 10, text: "Making KEY-1's workspace" });
  const newer = job('space.open', 'failed', { id: 'b', key: 'ask-docs', at: 20, text: 'Not made: no such repo', also: 'api: not cloned' });
  const got = P.rows([older, newer], [], NOW);
  assert.deepStrictEqual(got.map(x => [x.id, x.tip]), [['b', 'Not made: no such repo\napi: not cloned'], ['a', "Making KEY-1's workspace"]]);
});
