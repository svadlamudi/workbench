'use strict';
// stackstub.js: the server stacks.html's app talks to (window.fetch) and the browser state it starts
// from: the tab of ACME-12's space shown last (ws.open, ws.active) and its project open. The space's
// stack has the groups G2 and G10, projects of their own whose stack field names the space (G10
// listed first, as discovery may); GET /api/stacks names them, G2 with an open pull request. PROJECTS
// is what GET /api/projects answers, which a case may change. A page that sets RELOAD_ON first
// starts from a reload of a page left on that group of the stack instead, its project open, the
// group listed in ws.open (as an older page stored it) and shown. GET /api/profile answers with
// test/fixtures/profile.json, read from disk; GET /api/workspace/main-status has the space 2 commits
// behind origin/main; an unknown route 404s. CALLS logs the requests,
// WORKSPACES each cb:workspace.
(() => {
  try { localStorage.clear(); } catch { /* none */ }
  const SPACES = '/home/me/ws', SPACE = SPACES + '/ACME-12', ROOT = SPACES + '/ACME-12-stack';
  const group = g => ({ id: 'acme-12-stack-' + g.toLowerCase(), name: 'ACME-12-stack/' + g, path: `${ROOT}/${g}`, auto: true, stack: { key: 'ACME-12', parent: SPACE, group: g } });
  window.STACK = { SPACES, SPACE, ROOT };
  window.PROJECTS = [{ id: 'acme-12', name: 'ACME-12', path: SPACE, auto: true }, group('G10'), group('G2'), { id: 'web', name: 'web', path: '/home/me/src/web' }];
  const on = window.RELOAD_ON;
  localStorage.setItem('cb.ws.open', JSON.stringify(on ? [{ path: '/home/me/src/web' }, { path: `${ROOT}/${on}` }, { path: SPACE }] : [{ path: SPACE }, { path: '/home/me/src/web' }]));
  localStorage.setItem('cb.ws.active', JSON.stringify(on ? `${ROOT}/${on}` : SPACE));
  localStorage.setItem('cb.project', JSON.stringify(on ? 'acme-12-stack-' + on.toLowerCase() : 'acme-12'));
  document.documentElement.dataset.profile = 'fixture';

  window.ERRORS = [];
  addEventListener('error', e => ERRORS.push(String((e.error && e.error.stack) || e.message)));
  addEventListener('unhandledrejection', e => ERRORS.push(String((e.reason && e.reason.stack) || e.reason)));
  window.READY = false;
  document.addEventListener('cb:ready', () => { READY = true; });
  window.WORKSPACES = [];
  document.addEventListener('cb:workspace', e => WORKSPACES.push(e.detail));

  const iso = t => new Date(t).toISOString();
  const groupInfo = (id, name, branch, prs) => ({ id, path: `${ROOT}/${id}`, project: 'acme-12-stack-' + id.toLowerCase(), branch, name, keyHint: '', dirty: false, repos: [], prs, on: '', onMerged: false });
  const ROUTES = {
    'GET /api/projects': () => PROJECTS,
    'GET /api/dashboard': () => ({ generatedAt: iso(Date.now()), tickets: [{ key: 'ACME-12', title: 'Retry the export uploads', status: 'implementing', space: { path: SPACE, exists: true }, repos: [] }],
      sessions: [], epics: [], spaces: [{ key: 'ACME-12', path: SPACE, projectId: 'acme-12' }], sessionBoard: {}, refreshEvery: 1800, refresh: { running: false, trigger: 'auto' } }),
    'GET /api/tree': () => [],
    'GET /api/status': () => ({ version: 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false }),
    'GET /api/changes': () => ({ files: [], deleted: [] }),
    // the ticket's space is 2 commits behind origin/main, which its Pull in latest main button says
    'GET /api/workspace/main-status': q => (q.get('workspace') === SPACE ? { repos: [{ name: 'api', branch: 'me/ACME-12-x', behind: 2, offers: [{ strategy: 'rebase' }], default: 'rebase' }] } : [400, { error: 'not a ticket space' }]),
    'GET /api/stacks': q => (q.get('ws') === SPACE ? { key: 'ACME-12', parent: SPACE, parentProject: 'acme-12', root: ROOT, github: true, error: '', groups: [
      groupInfo('G2', 'token-cache', 'me/ACME-12-token-cache', [{ url: 'https://github.com/acme/api/pull/251', repo: 'api', number: 251, title: 'Cache tokens', state: 'OPEN', draft: false, base: 'main', head: 'me/ACME-12-token-cache' }]),
      groupInfo('G10', 'widget-sync', 'me/ACME-12-widget-sync', []),
    ] } : [404, { error: 'no stack' }]),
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
