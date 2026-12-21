'use strict';
// netutil.js: the pure part of net.js, the one place a lost session is handled (G-33): which
// answers it holds (a 401 of the page's own /api/, never of /api/session), the key a held request
// is shared by, what a sign-in's answer means, and the signed-out dialog's words. No DOM, so the
// node tests load it; the browser sees the global netutil.

const netutil = (() => {
  const WORDS = {
    title: 'Signed out',
    sub: 'Your session ended. Sign in to carry on: nothing here is lost.',
    label: 'Password',
    hint: 'Run `workbench -print-password` in a terminal to see it.',
    go: 'Sign in',
    going: 'Signing in…',
    wrong: 'Wrong password. Try again.',
    unreached: "Can't reach Workbench. Try again.",
    done: 'Signed in',
  };
  // MAX_ROUNDS is how often a held request is sent again after a sign-in and answered 401 once more
  // before its caller gets the 401 (and the old way, the sign-in page); RECHECK how often the open
  // dialog asks whether another tab signed in.
  const MAX_ROUNDS = 3, RECHECK = 5000;

  // isApi reports whether url is the page's own /api/, other than /api/session (which answers
  // without a session).
  function isApi(url, origin) {
    let u;
    try { u = new URL(String(url), origin); } catch { return false; }
    return u.origin === new URL(origin).origin && u.pathname.startsWith('/api/') && u.pathname !== '/api/session';
  }

  // heldKey is what identical requests share while held: method, URL and a string body; null for a
  // body that cannot be sent twice (a stream, a form, a blob), which is never held.
  function heldKey(method, url, body) {
    if (body != null && typeof body !== 'string' && !(typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams)) return null;
    return `${String(method || 'GET').toUpperCase()} ${String(url)}\n${body == null ? '' : String(body)}`;
  }

  // outcome is what a sign-in came to: 'ok' when GET /api/session then says signed in, 'unreached'
  // when no answer came, else 'wrong'.
  function outcome({ thrown = null, session = null } = {}) {
    if (thrown) return 'unreached';
    return session && session.signedIn === true ? 'ok' : 'wrong';
  }

  return { WORDS, MAX_ROUNDS, RECHECK, isApi, heldKey, outcome };
})();

if (typeof module !== 'undefined') module.exports = netutil;
