'use strict';
// signinstub.js: what signin.html adds to overviewstub.js's and setupstub.js's server, installed
// before net.js wraps window.fetch: a route of its own, GET /api/signin-case, answered 401 while
// SIGNIN.out and [1] after; POST /login; GET /api/session answering SIGNIN.session. SIGNIN.seen
// counts what reached GET /api/signin-case.
(() => {
  window.SIGNIN = { out: false, session: false, seen: 0, logins: [] };
  const served = window.fetch;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase();
    if (u.pathname === '/api/signin-case') { SIGNIN.seen++; return SIGNIN.out ? new Response('unauthorized', { status: 401 }) : json([1]); }
    if (u.pathname === '/api/session') return json({ signedIn: SIGNIN.session });
    if (method === 'POST' && u.pathname === '/login') { SIGNIN.logins.push(String(opts.body)); return new Response('', { status: 200 }); }
    if (SIGNIN.out && u.pathname === connutil.PROBE_PATH) return new Response('unauthorized', { status: 401 });
    return served(url, opts);
  };
})();
