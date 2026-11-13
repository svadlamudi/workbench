'use strict';
// breakupstub.js: the break-up routes over stackstub.js's server, for breakup.html: GET
// /api/stacks/breakup lists five changed files of ACME-12's space in api and web, the stack's next
// group G11; POST /api/stacks/breakup/propose answers two pieces and a note; POST /api/stacks/breakup
// makes the groups it is sent. GET /api/profile is the fixture's with the spaces folder the space's.
// BREAKUP.calls keeps each POST's path and body.
(() => {
  const { SPACE, ROOT } = STACK, inner = window.fetch;
  const file = (path, status, add, del) => ({ path, repo: path.split('/')[0], status, add, del });
  const CHANGES = { ws: SPACE, key: 'ACME-12', root: ROOT, groups: ['G2', 'G10'], next: 'G11', prefix: 'me/ACME-12-', notes: [],
    repos: [{ repo: 'api', branch: 'me/ACME-12', base: 'origin/main', fork: 'abc1234', files: 3 }, { repo: 'web', branch: 'me/ACME-12', base: 'origin/main', fork: 'def5678', files: 2 }],
    files: [file('api/cache.go', 'A', 40, 0), file('api/cache_test.go', 'A', 25, 0), file('api/store.go', 'M', 12, 4), file('web/ui.js', 'M', 8, 2), file('web/old.js', 'D', 0, 30)] };
  window.BREAKUP = { calls: [], changes: CHANGES };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase();
    if (method === 'GET' && u.pathname === '/api/profile') {
      const p = await (await inner(url, opts)).json();
      p.dirs = { ...(p.dirs || {}), spaces: '/home/me/ws' };
      return answer(p);
    }
    if (method === 'GET' && u.pathname === '/api/stacks/breakup') {
      CALLS.push('GET /api/stacks/breakup' + u.search);
      return u.searchParams.get('ws') === SPACE ? answer(CHANGES) : answer({ error: 'no workspace' }, 400);
    }
    if (method === 'POST' && u.pathname.startsWith('/api/stacks/breakup')) {
      const body = JSON.parse(opts.body || '{}');
      BREAKUP.calls.push([u.pathname, body]);
      if (u.pathname === '/api/stacks/breakup/propose') {
        return answer({ note: 'Cache first, then the UI.', pieces: [
          { title: 'Add the token cache', files: ['api/cache.go', 'api/cache_test.go'], why: 'The cache and its tests.' },
          { title: 'Use the cache in the UI', files: ['web/ui.js', 'web/old.js'], why: 'The UI.' },
        ] });
      }
      return answer({ key: 'ACME-12', root: ROOT, mode: body.mode, notes: [], groups: body.pieces.map((p, i) => ({ id: 'G' + (11 + i), path: `${ROOT}/G${11 + i}`, project: '', branch: '', repos: [], bases: {}, files: p.files.length })) });
    }
    return inner(url, opts);
  };
})();
