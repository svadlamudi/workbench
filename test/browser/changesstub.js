'use strict';
// changesstub.js: the routes of the Changes pane's test over roundsstub.js's server and
// commentsstub.js's review (two open comments on api/store.go, a GitHub thread on web/app.js), for
// changes.html. GET /api/changes answers ACME-12's changes against origin/main: six files of two
// repos (modified, added, unversioned) and one deleted, seven changes in all; against HEAD, the one
// not committed; none while CHG.mode is 'empty'; and nothing until CHG.release() while CHG.hold is
// set. GET /api/workspace/main-status has the space CHG.behind commits behind origin/main, or answers
// CHG.pull while it is set. GET
// /api/reviews/rounds/changes fails while CHG.mode is 'rderr'. Anything else goes on to the stubs
// under it.
(() => {
  const { SPACE } = ROUNDS, inner = window.fetch;
  const mod = (id, start, end, gone = 0) => ({ kind: 'mod', start, end, id, old: Array.from({ length: gone }, () => '// old'), oldStart: start });
  const add = (id, n) => ({ kind: 'add', start: 0, end: n - 1, id });
  const file = (rel, status, changes, extra = {}) => ({ path: SPACE + '/' + rel, rel, status, repo: rel.split('/')[0], changes, ...extra });
  const repos = [{ path: 'api', base: 'origin/main', branch: 'me/ACME-12', dirty: true }, { path: 'web', base: 'origin/main', branch: 'me/ACME-12', dirty: false }];
  let waiting = [];
  window.CHG = {
    mode: 'ok', hold: false, behind: 3, pull: null,
    release() { CHG.hold = false; for (const go of waiting.splice(0)) go(); },
    all: { base: 'origin/main', repos, deleted: [{ repo: 'web', rel: 'web/src/old.ts', path: SPACE + '/web/src/old.ts' }], files: [
      file('api/README.md', 'M', [mod('r1', 3, 6)]),
      file('api/export.go', 'A', [add('e1', 96)]),
      file('api/store.go', 'M', [mod('s1', 0, 0, 1), mod('s2', 39, 40)]),
      file('web/app.js', 'M', [mod('a1', 4, 12, 1)]),
      file('web/src/invoices/ExportButton.tsx', 'A', [add('b1', 41)]),
      file('web/notes.txt', 'A', [add('n1', 2)], { untracked: true }),
    ] },
    local: { base: 'HEAD', repos, deleted: [], files: [file('api/store.go', 'M', [mod('s2', 39, 40)])] },
  };
  const ROUTES = {
    'GET /api/changes': q => (CHG.mode === 'empty' ? { base: q.get('base') === 'HEAD' ? 'HEAD' : 'origin/main', repos, deleted: [], files: [] } : q.get('base') === 'HEAD' ? CHG.local : CHG.all),
    'GET /api/workspace/main-status': q => (q.get('workspace') === SPACE ? CHG.pull || { repos: [{ name: 'api', branch: 'me/ACME-12', behind: CHG.behind, offers: [{ strategy: 'rebase' }], default: 'rebase' }] } : [400, { error: 'not a ticket space' }]),
    'GET /api/reviews/rounds/changes': () => (CHG.mode === 'rderr' ? [500, { error: 'git: bad object a1b2c3' }] : null),
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname, route = ROUTES[key];
    const r = route ? route(u.searchParams) : null;
    if (!r) return inner(url, opts);
    CALLS.push(key + u.search);
    if (key === 'GET /api/changes' && CHG.hold) await new Promise(go => waiting.push(go));
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
