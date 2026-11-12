// Tests for the pure helpers of Reword…, a draft's words rewritten by Claude (reviewutil's reword*:
// which comments it is offered on, what is sent for a preset and the words typed, a proposal still
// fitting its draft, the counts Reword Reviewer Drafts… shows, and the runs a few at a time). Run
// with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { reviewutil: R } = require('../web/reviewutil.js');

const draft = (id, more = {}) => ({ id, file: 'svc-175/pkg/x.go', side: 'new', start: 12, end: 12, body: `About ${id}.`, status: 'draft', round: 0, ...more });

test('rewordable is a draft on lines never sent nor posted; agentDrafts those an agent wrote', () => {
  const cs = [
    draft('mine'),
    draft('bot', { author: 'reviewer' }),
    draft('sent', { author: 'reviewer', status: 'submitted', round: 1 }),
    draft('posted', { author: 'reviewer', status: 'resolved', github: 'https://github.com/acme/svc/pull/175#pullrequestreview-77' }),
    draft('media', { author: 'reviewer', kind: 'media', file: '' }),
    draft('doc', { author: 'reviewer', kind: 'doc', file: '' }),
    draft('bad-name', { author: 'Not An Agent' }),
  ];
  assert.deepStrictEqual(cs.filter(R.rewordable).map(c => c.id), ['mine', 'bot', 'bad-name']);
  assert.deepStrictEqual(R.agentDrafts(cs).map(c => c.id), ['bot']);
  assert.deepStrictEqual(R.agentDrafts(null), []);
});

test('rewordAsk sends a preset\'s instruction, the words typed on a line of their own, and labels them', () => {
  const shorter = R.REWORD_PRESETS.find(p => p.id === 'shorter');
  assert.deepStrictEqual(R.rewordAsk('shorter', ''), { instruction: shorter.instruction, label: 'Shorter' });
  assert.deepStrictEqual(R.rewordAsk('', '  name the retry cap '), { instruction: 'name the retry cap', label: '“name the retry cap”' });
  assert.deepStrictEqual(R.rewordAsk('shorter', 'name the cap'), { instruction: shorter.instruction + '\nname the cap', label: 'Shorter, “name the cap”' });
  assert.strictEqual(R.rewordAsk('', 'x'.repeat(60)).label, `“${'x'.repeat(39)}…”`);
  assert.deepStrictEqual(R.rewordAsk('nope', ' '), { error: 'Pick a way to reword it, or say how' });
  assert.ok(R.rewordAsk('', 'é'.repeat(513)).error.includes('1,026 bytes'));
  assert.ok(!R.rewordAsk('', 'x'.repeat(R.REWORD_MAX)).error);
  assert.deepStrictEqual(R.REWORD_PRESETS.map(p => p.label), ['Shorter', 'Softer', 'More direct', 'As a question', 'In my voice (plain, no AI tone)']);
  for (const p of R.REWORD_PRESETS) assert.ok(new TextEncoder().encode(p.instruction).length < R.REWORD_MAX / 2, p.id);
});

test('stagedFresh holds while the draft has the words reworded; stageSig changes as the rewording does', () => {
  const c = draft('d1'), s = { state: 'ready', label: 'Shorter', from: c.body, text: 'Short.' };
  assert.strictEqual(R.stagedFresh(s, c), true);
  assert.strictEqual(R.stagedFresh(s, { ...c, body: 'Edited meanwhile.' }), false);
  assert.strictEqual(R.stagedFresh(null, c), false);
  assert.strictEqual(R.stageSig(null), '');
  assert.notStrictEqual(R.stageSig({ state: 'running', label: 'Shorter' }), R.stageSig(s));
  assert.notStrictEqual(R.stageSig({ state: 'failed', label: 'Shorter', error: 'claude failed' }), R.stageSig({ state: 'failed', label: 'Shorter', error: 'other' }));
});

test('rewordCounts and rewordText say how a workspace\'s rewordings stand', () => {
  const n = R.rewordCounts([{ state: 'ready' }, { state: 'ready' }, { state: 'running' }, { state: 'failed' }, null]);
  assert.deepStrictEqual(n, { running: 1, ready: 2, failed: 1 });
  assert.strictEqual(R.rewordText(n), '2 ready · 1 rewording · 1 failed');
  assert.strictEqual(R.rewordText(R.rewordCounts([])), '');
});

test('eachLimited runs a few at once, in order, and keeps going past one that throws', async () => {
  let running = 0, most = 0;
  const started = [];
  const out = await R.eachLimited([1, 2, 3, 4, 5], 2, async n => {
    started.push(n);
    running++;
    most = Math.max(most, running);
    await new Promise(r => setImmediate(r));
    running--;
    if (n === 3) throw new Error('no');
    return n * 10;
  });
  assert.deepStrictEqual(out, [10, 20, null, 40, 50]);
  assert.deepStrictEqual(started, [1, 2, 3, 4, 5]);
  assert.strictEqual(most, 2);
  assert.deepStrictEqual(await R.eachLimited([], 3, async () => 1), []);
});
