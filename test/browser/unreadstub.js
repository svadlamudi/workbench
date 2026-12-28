'use strict';
// unreadstub.js: w129c2's hold over the stubs loaded before it: a GET of a path in UNREAD_HOLD (set
// before this script) waits from the page's start until the case answers it: UNREAD.answer(path)
// lets the ones waiting and every later one through as the stubs answer; UNREAD.answer(path, 500)
// fails the ones waiting as a server restarting would, and 0 as an unreachable one would (the fetch
// itself fails), still holding the later ones: no read the app makes on its own meanwhile answers
// before the case says. UNREAD.asked counts the GETs per path.
(() => {
  const inner = window.fetch, paths = new Set(window.UNREAD_HOLD || []), held = new Set(paths), waiting = new Map();
  window.UNREAD = {
    asked: {},
    waiting: path => (waiting.get(path) || []).length,
    answer(path, status = 200) { if (status === 200) held.delete(path); for (const go of waiting.get(path) || []) go(status); waiting.delete(path); },
  };
  const failed = status => (status === 0 ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response(JSON.stringify({ error: 'workbench is restarting' }), { status, headers: { 'Content-Type': 'application/json' } })));
  window.fetch = (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), path = u.pathname;
    if (String(opts.method || 'GET').toUpperCase() !== 'GET' || !paths.has(path)) return inner(url, opts);
    UNREAD.asked[path] = (UNREAD.asked[path] || 0) + 1;
    if (!held.has(path)) return inner(url, opts);
    return new Promise(go => { if (!waiting.has(path)) waiting.set(path, []); waiting.get(path).push(go); }).then(status => (status === 200 ? inner(url, opts) : failed(status)));
  };
})();
