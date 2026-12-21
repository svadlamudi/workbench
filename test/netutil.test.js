// Tests for web/netutil.js, the pure part of net.js: which answers it holds, the key held requests
// share, what a sign-in came to, and the signed-out dialog's words. Run with: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/netutil.js');

const o = 'http://127.0.0.1:7979';

test('isApi: the page\'s own /api/, never /api/session, another path or another origin', () => {
  const cases = [['/api/asks', true], ['/api/dashboard?x=1', true], [o + '/api/asks', true], ['/api/session', false], ['/login', false], ['/index.html', false], ['https://other.example/api/x', false], ['::bad', false]];
  for (const [url, want] of cases) assert.strictEqual(u.isApi(url, o), want, url);
});

test('heldKey: identical requests share one; a body that cannot be sent twice is never held', () => {
  assert.strictEqual(u.heldKey('GET', '/api/a?b=1'), u.heldKey('GET', '/api/a?b=1'));
  assert.strictEqual(u.heldKey('get', '/api/a'), u.heldKey('GET', '/api/a'));
  assert.notStrictEqual(u.heldKey('POST', '/api/a', '{"x":1}'), u.heldKey('POST', '/api/a', '{"x":2}'));
  assert.notStrictEqual(u.heldKey('GET', '/api/a'), u.heldKey('POST', '/api/a'));
  assert.strictEqual(u.heldKey('POST', '/api/a', new URLSearchParams('a=1')), u.heldKey('POST', '/api/a', 'a=1'));
  assert.strictEqual(u.heldKey('POST', '/api/a', { getReader() {} }), null);
});

test('outcome: signed in is ok, signed out is a wrong password, no answer is out of reach', () => {
  const cases = [[{ session: { signedIn: true } }, 'ok'], [{ session: { signedIn: false } }, 'wrong'], [{ session: null }, 'wrong'], [{ thrown: new TypeError('Failed to fetch') }, 'unreached']];
  for (const [r, want] of cases) assert.strictEqual(u.outcome(r), want, JSON.stringify(r));
});

test('the dialog\'s words (D-help-10)', () => {
  assert.deepStrictEqual(u.WORDS, {
    title: 'Signed out',
    sub: 'Your session ended. Sign in to carry on: nothing here is lost.',
    label: 'Password',
    hint: 'Run `workbench -print-password` in a terminal to see it.',
    go: 'Sign in',
    going: 'Signing in…',
    wrong: 'Wrong password. Try again.',
    unreached: "Can't reach Workbench. Try again.",
    done: 'Signed in',
  });
  assert.deepStrictEqual([u.MAX_ROUNDS, u.RECHECK], [3, 5000]);
});
