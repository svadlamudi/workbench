// Tests for web/needsutil.js: an ask's decisions, the batched message and the server's asks mapped.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/needsutil.js');

const ask = (id, workspace, over = {}) => ({ id, workspace, key: workspace.split('/').pop(), kind: 'question', title: 'Ask ' + id, state: 'open', ...over });

test('decisionsOf reads questions or the ask itself, recommended picked', () => {
  const two = ask('p', '/s/A', { questions: [{ id: 'q1', text: 'Ceiling?', options: [{ label: 'Per account', recommended: true }, { label: 'Global' }] }, { text: 'Back-off?', options: [{ label: 'Own' }, { label: 'Retry-After', recommended: true }] }] });
  assert.deepStrictEqual(u.decisionsOf(two).map(d => [d.id, d.text, d.pick]), [['q1', 'Ceiling?', 0], ['2', 'Back-off?', 1]]);
  assert.deepStrictEqual(u.decisionsOf(ask('o', '/s/A', { title: 'Tag?', options: [{ label: 'Yes' }] })).map(d => [d.text, d.options.length]), [['Tag?', 1]]);
});

test('message batches answers as one, as the server words it', () => {
  const two = ask('p', '/s/A', { questions: [{ text: 'Ceiling?', options: [{ label: 'Per account' }, { label: 'Global' }] }, { text: 'Back-off?', options: [{ label: 'Retry-After' }, { label: 'Own' }] }] });
  const one = ask('o', '/s/A', { title: 'Where?', options: [{ label: 'Per account' }, { label: 'Global' }] });
  assert.strictEqual(u.message([two], [0, 1]), 'Decisions: 1) Ceiling?: Per account 2) Back-off?: Own');
  assert.strictEqual(u.message([one], [1]), 'Answer to “Where?”: Global');
  assert.strictEqual(u.message([one, two], [0, 1, 0]), 'Decisions: 1) Where?: Per account 2) Ceiling?: Global 3) Back-off?: Retry-After');
  assert.strictEqual(u.message([one], [], ' Per account, capped '), 'Re: Where?\nPer account, capped');
  assert.strictEqual(u.message([ask('n', '/s/A')], [0]), '');
});

test('fromServer maps workspaces and a transcript ask onto its session id', () => {
  const paths = ['/ws/PROJ-12', '/src/api', '/src/api/web'];
  assert.deepStrictEqual(['/ws/PROJ-12/api', '/src/api/web/x', '/src/api', '/elsewhere', ''].map(p => u.workspaceOf(p, paths)), ['/ws/PROJ-12', '/src/api/web', '/src/api', '/elsewhere', '']);
  const [a, b] = u.fromServer([{ id: 'transcript:sid-1:tu1', workspace: '/ws/PROJ-12/api', session: 'proj-12' }, { id: 's-1', workspace: '/src/api', session: '' }], paths);
  assert.deepStrictEqual([a.workspace, a.session, a.tmux, b.session, b.source], ['/ws/PROJ-12', 'sid-1', 'proj-12', '', 'asks']);
});

