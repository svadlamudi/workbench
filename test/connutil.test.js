// Tests for web/connutil.js: whether the server can be reached, and the words that say it cannot.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/connutil.js');

test('reach: one miss is a blip, two in a row is down, one answer is up', () => {
  const steps = [[false, { fails: 1, down: false }], [false, { fails: 2, down: true }], [false, { fails: 3, down: true }], [true, { fails: 0, down: false }]];
  let net = null;
  for (const [ok, want] of steps) { net = u.reach(net, ok); assert.deepStrictEqual(net, { ...want, slow: false }); }
  assert.strictEqual(u.DOWN_AFTER, 2);
});

test('answered: any status the server chose is an answer; a 5xx or none is a miss', () => {
  const cases = [[200, true], [401, true], [404, true], [500, false], [502, false], [0, false], [undefined, false]];
  for (const [status, want] of cases) assert.strictEqual(u.answered(status), want, String(status));
});

test('the band says one sentence, with Try again', () => {
  assert.strictEqual(u.line(), "Can't reach Workbench. This is what it last showed.");
  assert.strictEqual(u.line({ down: true }), "Can't reach Workbench. This is what it last showed.");
  const pane = require('../web/paneutil.js').unreachable({ stale: true });
  for (const words of [u.WORDS.title, u.WORDS.detail, u.WORDS.retry]) assert.ok(pane.includes(words.replace(/'/g, '&#39;')) || pane.includes(words), `the panes say "${words}" too`);
  assert.deepStrictEqual([u.WORDS.retry, u.PROBE_PATH, u.PROBE_EVERY], ['Try again', '/api/asks', 15000]);
});

test('reach: a probe left unanswered is slow, not a miss; down wins over slow', () => {
  const cases = [
    [{ fails: 0 }, false, { timedOut: true }, { fails: 0, down: false, slow: true }],
    [{ fails: 1 }, false, { timedOut: true }, { fails: 1, down: false, slow: true }],
    [{ fails: 1 }, false, {}, { fails: 2, down: true, slow: false }],
    [{ fails: 2, down: true }, false, { timedOut: true }, { fails: 2, down: true, slow: false }],
    [{ fails: 2, down: true }, true, {}, { fails: 0, down: false, slow: false }],
    [{ fails: 0, slow: true }, true, {}, { fails: 0, down: false, slow: false }],
  ];
  for (const [prev, ok, opts, want] of cases) assert.deepStrictEqual(u.reach(prev, ok, opts), want, JSON.stringify([prev, ok, opts]));
  assert.strictEqual(u.PROBE_TIMEOUT, 8000);
});

test('the slow band says the server is still at it; down says the old words', () => {
  assert.strictEqual(u.line({ slow: true }), 'Workbench is slow to answer. Still waiting.');
  assert.strictEqual(u.line({ slow: true, down: true }), "Can't reach Workbench. This is what it last showed.");
  assert.deepStrictEqual(u.SLOW, { title: 'Workbench is slow to answer.', detail: 'Still waiting.' });
});

test('a narrow status bar says a short form, whole, in the sentence\'s place', () => {
  assert.deepStrictEqual([u.short({ down: true }), u.short({ slow: true }), u.short({ slow: true, down: true }), u.short(null)], ['Offline', 'Slow to answer', 'Offline', 'Offline']);
});
