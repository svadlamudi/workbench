'use strict';
// wsjumpstub.js: what wsjump.html adds to overviewstub.js and navstub.js: GET /api/changes answering
// two changed files for ACME-12 and a changed and a deleted one for ACME-14, and the jump.view pref
// the cases kept over their reload (overviewstub.js clears the storage on every load).
(() => {
  const kept = sessionStorage.getItem('wsjump.view');
  if (kept) localStorage.setItem('cb.jump.view', kept);
  const { P } = window.OV;
  const CHANGES = {
    'acme-12': { files: [{ path: P.a12 + '/api/export.go', rel: 'api/export.go', status: 'M', changes: [] }, { path: P.a12 + '/api/retry.go', rel: 'api/retry.go', status: 'A', changes: [] }], deleted: [] },
    'acme-14': { files: [{ path: P.a14 + '/keys/rotate.go', rel: 'keys/rotate.go', status: 'M', changes: [] }], deleted: [{ path: P.a14 + '/keys/old.go', rel: 'keys/old.go' }] },
  };
  window.CHANGES_READ = [];
  const base = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const c = u.pathname === '/api/changes' && CHANGES[u.searchParams.get('project')];
    if (c) CHANGES_READ.push(u.searchParams.get('project'));
    return c ? new Response(JSON.stringify(c), { status: 200, headers: { 'Content-Type': 'application/json' } }) : base(url, opts);
  };
})();
