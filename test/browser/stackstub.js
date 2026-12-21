'use strict';
// stackstub.js: the server stacks.html's app talks to (window.fetch) and the browser state it starts
// from: the tab of ACME-12's space shown last (ws.open, ws.active) and its project open. The space's
// stack has the groups G2 and G10, projects of their own whose stack field names the space (G10
// listed first, as discovery may); GET /api/stacks names them, G2 with an open pull request whose details GET /api/prs answers (its CI running), G10 built on G2 with no pull request; STACK_ANSWER, while set, is what GET /api/stacks answers instead. PROJECTS
// is what GET /api/projects answers, which a case may change. A page that sets RELOAD_ON first
// starts from a reload of a page left on that group of the stack instead, its project open, the
// group listed in ws.open (as an older page stored it) and shown. GET /api/profile answers with
// test/fixtures/profile.json, read from disk; GET /api/workspace/main-status has the space 2 commits
// behind origin/main; an unknown route 404s. CALLS logs the requests, BODIES the bodies posted ({key,
// body}), WORKSPACES each cb:workspace. A page adds routes of its own to EXTRA_ROUTES, which answer
// before these: a function of the query and the request's options, whose Response, when it returns
// one, is the answer as it is (a stream held open, say).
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
  const groupInfo = (id, name, branch, prs, extra = {}) => ({ id, path: `${ROOT}/${id}`, project: 'acme-12-stack-' + id.toLowerCase(), branch, name, keyHint: '', dirty: false, repos: [], prs, on: '', onMerged: false, ...extra });
  const PR251 = 'https://github.com/acme/api/pull/251';
  const ROUTES = {
    'GET /api/projects': () => PROJECTS,
    'GET /api/dashboard': () => ({ generatedAt: iso(Date.now()), tickets: [{ key: 'ACME-12', title: 'Retry the export uploads', status: 'implementing', space: { path: SPACE, exists: true }, repos: [] }],
      sessions: [], epics: [], spaces: [{ key: 'ACME-12', path: SPACE, projectId: 'acme-12' }], sessionBoard: {}, refreshEvery: 1800, refresh: { running: false, trigger: 'auto' } }),
    'GET /api/tree': () => [],
    'GET /api/status': () => ({ version: 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false }),
    'GET /api/changes': () => ({ files: [], deleted: [] }),
    // the ticket's space is 2 commits behind origin/main, which its Pull in latest main button says
    'GET /api/workspace/main-status': q => (q.get('workspace') === SPACE ? { repos: [{ name: 'api', branch: 'me/ACME-12-x', behind: 2, offers: [{ strategy: 'rebase' }], default: 'rebase' }] } : [400, { error: 'not a ticket space' }]),
    // the Stacks pane's own cases answer in its place while STACK_ANSWER is set (a value, or a promise of one)
    'GET /api/prs': q => (q.getAll('url').includes(PR251) ? [{ url: PR251, repo: 'acme/api', number: 251, title: 'Cache tokens', state: 'OPEN', draft: true, checks: 'running', reviewDecision: 'REVIEW_REQUIRED', additions: 41, deletions: 2, failing: [] }] : []),
    'GET /api/stacks': async q => (await window.STACK_ANSWER) || (q.get('ws') === SPACE ? { key: 'ACME-12', parent: SPACE, parentProject: 'acme-12', root: ROOT, github: true, error: '', groups: [
      groupInfo('G2', 'token-cache', 'me/ACME-12-token-cache', [{ url: 'https://github.com/acme/api/pull/251', repo: 'api', number: 251, title: 'Cache tokens', state: 'OPEN', draft: false, base: 'main', head: 'me/ACME-12-token-cache' }], { dirty: true, repos: [{ repo: 'api', dirty: true, ahead: 1, behind: 0, upstream: true }] }),
      groupInfo('G10', 'widget-sync', 'me/ACME-12-widget-sync', [], { on: 'G2', repos: [{ repo: 'web', dirty: false, ahead: 0, behind: 3, upstream: false }] }),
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
  window.BODIES = [];
  window.EXTRA_ROUTES = window.EXTRA_ROUTES || {};
  // INFLIGHT counts the requests not answered yet and the answers' bodies being read, so a case can
  // wait for the app's reads to be over rather than for a while: the app starts reading a body in the
  // same microtasks the answer comes in, so no timer sees the count drop between the two. STUB_DELAY
  // (ms, 0 unless a case sets it) holds every answer back, as a slow server or a loaded machine does.
  window.INFLIGHT = 0;
  window.STUB_DELAY = 0;
  const counted = res => {
    for (const read of ['json', 'text']) {
      const own = res[read].bind(res);
      res[read] = () => { INFLIGHT++; return own().finally(() => { INFLIGHT--; }); };
    }
    return res;
  };
  const route = async (url, opts) => {
    const u = new URL(String(url), 'http://workbench.test');
    const method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    CALLS.push(key + u.search);
    if (opts.body != null) { let body = opts.body; try { body = JSON.parse(body); } catch { /* not JSON */ } BODIES.push({ key, body }); }
    if (STUB_DELAY) await new Promise(r => setTimeout(r, STUB_DELAY));
    if (key === 'GET /api/profile') return answer(await readFile('../test/fixtures/profile.json'));
    const fn = EXTRA_ROUTES[key] || ROUTES[key];
    if (!fn) return new Response('404 page not found', { status: 404 });
    const r = await fn(u.searchParams, opts);
    if (r instanceof Response) return r;
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
  window.fetch = async (url, opts = {}) => {
    INFLIGHT++;
    try { return counted(await route(url, opts)); } finally { INFLIGHT--; }
  };
})();
