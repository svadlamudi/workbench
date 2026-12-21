// Tests for the switch's loading bar timing (web/paneutil.js barAt, drawn by web/wsheader.js): never
// for a wait that ends before LOADING_AFTER and its grace, at least BAR.min on screen once shown,
// then a BAR.fade fade.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../web/paneutil.js');

test('barAt: a wait ending at 290, 320, 420 and 900 ms', () => {
  const at = (ready, ts) => ts.map(t => P.barAt(t, ready));
  const T = [0, 300, 379, 380, 419, 421, 679, 680, 799, 800, 899, 901, 1019, 1020];
  for (const [ready, want] of [
    [290, ['hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden']],
    [320, ['hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden']],
    [420, ['hidden', 'hidden', 'hidden', 'shown', 'shown', 'shown', 'shown', 'fading', 'fading', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden']],
    [900, ['hidden', 'hidden', 'hidden', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'fading', 'fading', 'hidden']],
    [null, ['hidden', 'hidden', 'hidden', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown', 'shown']],
  ]) assert.deepStrictEqual(at(ready, T), want, `ready at ${ready}`);
  assert.deepStrictEqual([P.BAR.after, P.BAR.min, P.BAR.fade], [380, 300, 120]);
});
