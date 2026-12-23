'use strict';
// shellstub.js: overviewstub.js for shell.html (the shell's layout and pane slots): the server its app talks to (window.fetch) and the browser state it
// starts from: a page left on ACME-12's tab with a tab for each of the four workspaces,
// ACME-12's project open, the workspaces navigated by tabs (no ws.nav kept). The projects: the ticket spaces ACME-12 and ACME-14, the
// no-ticket space nt-tidy-docs and the plain project web. The dashboard: ACME-12's session waits on
// you, nt-tidy-docs's works, a Claude session in web had its turn end; ACME-14 has none. In Jira
// ACME-12 is a story of the epic ACME-1, ACME-14 a sub-task of its story ACME-13, which has no space.
// GET /api/profile answers with test/fixtures/profile.json, read from disk; an unknown route 404s.
(() => {
  try { localStorage.clear(); } catch { /* none */ }
  const SPACES = '/home/me/ws';
  const P = { a12: SPACES + '/ACME-12', a14: SPACES + '/ACME-14', nt: SPACES + '/nt-tidy-docs', web: '/home/me/src/web' };
  window.OV = { SPACES, P };
  window.PROJECTS = [
    { id: 'acme-12', name: 'ACME-12', path: P.a12, auto: true },
    { id: 'acme-14', name: 'ACME-14', path: P.a14, auto: true },
    { id: 'nt-tidy-docs', name: 'nt-tidy-docs', path: P.nt, auto: true },
    { id: 'web', name: 'web', path: P.web },
  ];
  localStorage.setItem('cb.ws.open', JSON.stringify([{ path: P.a12 }, { path: P.web }, { path: P.nt }, { path: P.a14 }]));
  localStorage.setItem('cb.ws.active', JSON.stringify(P.a12));
  localStorage.setItem('cb.project', JSON.stringify('acme-12'));
  localStorage.setItem('cb.ws.navShut', 'true'); // the rail, the default
  document.documentElement.dataset.profile = 'fixture';

  window.ERRORS = [];
  addEventListener('error', e => ERRORS.push(String((e.error && e.error.stack) || e.message)));
  addEventListener('unhandledrejection', e => ERRORS.push(String((e.reason && e.reason.stack) || e.reason)));
  window.READY = false;
  document.addEventListener('cb:ready', () => { READY = true; });

  const iso = t => new Date(t).toISOString();
  const ago = mins => iso(Date.now() - mins * 60000);
  const ROUTES = {
    'GET /api/projects': () => PROJECTS,
    'GET /api/dashboard': () => ({
      generatedAt: iso(Date.now()),
      tickets: [
        { key: 'ACME-12', title: 'Retry the export uploads', type: 'Story', parent: { key: 'ACME-1', summary: 'Data portability', type: 'Epic' }, status: 'implementing', column: 'in-progress', next: 'QA on the sandbox', lastActivity: ago(3), space: { path: P.a12, exists: true },
          repos: [{ name: 'api', pr: { url: 'https://github.com/acme/api/pull/251', number: 251, state: 'OPEN' } }] },
        { key: 'ACME-14', title: 'Rotate the signing keys', type: 'Sub-task', parent: { key: 'ACME-13', summary: 'Key management', type: 'Story', epic: { key: 'ACME-1', summary: 'Data portability' } }, status: 'awaiting-review', column: 'awaiting-review', lastActivity: ago(60 * 26), space: { path: P.a14, exists: true }, repos: [] },
        { key: 'nt-tidy-docs', title: 'Tidy the onboarding docs', noTicket: true, status: 'implementing', column: 'in-progress', lastActivity: ago(40), space: { path: P.nt, exists: true }, repos: [] },
      ],
      sessions: [
        { id: 's12', agent: 'claude', ticket: 'ACME-12', state: 'waiting', detail: 'Plan approval', lastActive: ago(3) },
        { id: 'snt', agent: 'claude', ticket: 'nt-tidy-docs', state: 'working', lastActive: ago(1) },
        { id: 'sweb', agent: 'claude', cwd: P.web, state: 'idle', lastActive: ago(90), transcript: { title: 'Why the bundle grew' } },
      ],
      epics: [{ key: 'ACME-1', summary: 'Data portability', status: 'In Progress', url: 'https://jira.example/browse/ACME-1', total: 5, done: 2, fetched: iso(Date.now()), children: [] }], sessionBoard: {}, refreshEvery: 1800, refresh: { running: false, trigger: 'auto' },
      spaces: [{ key: 'ACME-12', path: P.a12, projectId: 'acme-12' }, { key: 'ACME-14', path: P.a14, projectId: 'acme-14' }, { key: 'nt-tidy-docs', path: P.nt, projectId: 'nt-tidy-docs' }],
    }),
    'GET /api/tree': () => [],
    // Remote Control: off (404, as with terminals off) unless a case sets window.REMOTE
    'GET /api/remote-control': () => (window.REMOTE ? window.REMOTE : [404, { error: 'not found' }]),
    'POST /api/remote-control/restart': () => ({ ...window.REMOTE, restarted: true }),
    'GET /api/status': () => ({ version: 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false, files: 1204 }),
    'GET /api/changes': () => ({ files: [], deleted: [] }),
  };
  const readFile = rel => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', new URL(rel, document.baseURI).href);
    x.onload = () => resolve(x.responseText);
    x.onerror = () => reject(new Error('cannot read ' + rel));
    x.send();
  });
  const answer = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  window.CALLS = [];
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    CALLS.push(key + u.search);
    if (key === 'GET /api/profile') return answer(await readFile('../test/fixtures/profile.json'));
    const route = ROUTES[key];
    if (!route) return new Response('404 page not found', { status: 404 });
    const r = route(u.searchParams);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
