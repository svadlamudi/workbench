'use strict';
// segradiosstub.js: what segradios.html adds to audflowsstub.js's server: POST
// /api/workspace/pull-main, which types the pull into ACME-12's session while it works (the sent
// state the owner saw), its body kept in POSTS.
(() => {
  const served = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    if (String(opts.method || 'GET').toUpperCase() !== 'POST' || u.pathname !== '/api/workspace/pull-main') return served(url, opts);
    const key = 'POST /api/workspace/pull-main';
    (POSTS[key] = POSTS[key] || []).push(JSON.parse(opts.body || 'null'));
    return new Response(JSON.stringify({ ok: true, session: 'ACME-12-1', delivered: 'typed', working: true, prompt: '/ticket:pull-main ACME-12' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
})();
