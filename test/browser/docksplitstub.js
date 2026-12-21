'use strict';
// docksplitstub.js: over overviewstub.js, ACME-12's project with something in each sidebar view: a
// tree of three folders and two files (GET /api/tree), and three changed files in its repo api (GET
// /api/changes), so the Files tree and the Changes list each have rows to move along with the keyboard
// wherever they are docked. Every other route is overviewstub's.
(() => {
  const { P } = window.OV;
  const TREE = { '': [{ name: 'api', dir: true }, { name: 'docs', dir: true }, { name: 'web', dir: true }, { name: 'go.mod' }, { name: 'README.md' }] };
  const file = (rel, status) => ({ path: P.a12 + '/' + rel, rel, status, repo: 'api', changes: [{ kind: 'mod', start: 0, end: 0, id: rel, old: ['// old'], oldStart: 0 }] });
  const CHANGES = { base: 'origin/main', deleted: [], repos: [{ path: 'api', base: 'origin/main', branch: 'ACME-12', dirty: false }],
    files: [file('api/export.go', 'M'), file('api/retry.go', 'M'), file('api/store.go', 'A')] };
  const answer = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const inner = window.fetch;
  window.fetch = (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), get = String(opts.method || 'GET').toUpperCase() === 'GET';
    if (get && u.pathname === '/api/tree') return Promise.resolve(answer(TREE[u.searchParams.get('dir') || ''] || []));
    if (get && u.pathname === '/api/changes') return Promise.resolve(answer(CHANGES));
    return inner(url, opts);
  };
})();
