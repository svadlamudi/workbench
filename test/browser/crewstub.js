'use strict';
// crewstub.js: the server crew.html's app talks to (window.fetch) and the state it starts from: a
// page on ACME-12's workspace. ACME-12 (implementing) has its ticket session at work, writing
// api/export.go with 3 of 4 subagents done; ACME-14 (implementing) has its ticket session's pane
// dead, claude exited 1 on an expired sign-in; ACME-20 is a pending tab whose session never started. CREW.working flips ACME-12's session idle; CREW.gone ends it mid-work (the ledger keeps it as exited), and CREW.noConversation makes POST /api/tickets/resume refuse. POSTS records every POST.
(() => {
  try { localStorage.clear(); } catch { /* none */ }
  const SPACES = '/home/me/ws';
  const P = { a12: SPACES + '/ACME-12', a14: SPACES + '/ACME-14', a20: SPACES + '/ACME-20', web: '/home/me/src/web' };
  const ID12 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ID14 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  window.CREW = { P, SPACES, working: true, held: new Set() };
  window.PROJECTS = [
    { id: 'acme-12', name: 'ACME-12', path: P.a12, auto: true },
    { id: 'acme-14', name: 'ACME-14', path: P.a14, auto: true },
    { id: 'web', name: 'web', path: P.web },
  ];
  localStorage.setItem('cb.ws.open', JSON.stringify([{ path: P.a12 }, { path: P.a14 }, { path: P.web }, { path: P.a20, key: 'ACME-20' }]));
  localStorage.setItem('cb.ws.active', JSON.stringify(P.a12));
  localStorage.setItem('cb.project', JSON.stringify('acme-12'));
  document.documentElement.dataset.profile = 'fixture';

  window.ERRORS = [];
  addEventListener('error', e => ERRORS.push(String((e.error && e.error.stack) || e.message)));
  addEventListener('unhandledrejection', e => ERRORS.push(String((e.reason && e.reason.stack) || e.reason)));
  window.READY = false;
  document.addEventListener('cb:ready', () => { READY = true; });

  const iso = t => new Date(t).toISOString();
  const ago = mins => iso(Date.now() - mins * 60000);
  const tmux = (session, over = {}) => ({ session, kind: 'claude', role: 'ticket', ticket: session, ...over });
  const ACTIVITY = {
    [ID12]: () => ({ writing: P.a12 + '/api/export.go', subagents: { done: 3, total: 4 }, exitReason: '', lastLine: 'Edit api/export.go', dead: false }),
    [ID14]: () => ({ writing: '', subagents: { done: 0, total: 0 }, exitReason: 'sign-in expired', lastLine: 'Bash go test ./...', dead: true, exitCode: 1 }),
  };
  const TRANSCRIPT = {
    [ID12]: [{ role: 'assistant', text: 'Retrying the uploads.', tools: [{ name: 'Write', detail: 'api/export.go' }, { name: 'Bash', detail: 'go test ./...' }] }],
    [ID14]: [{ role: 'assistant', tools: [{ name: 'Bash', detail: 'go test ./...' }] }],
  };
  CREW.transcript = TRANSCRIPT; CREW.ID12 = ID12;
  window.POSTS = [];
  const ROUTES = {
    'GET /api/projects': () => PROJECTS,
    'GET /api/dashboard': () => ({
      generatedAt: iso(Date.now()),
      tickets: [
        { key: 'ACME-12', title: 'Retry the export uploads', type: 'Story', status: 'implementing', column: 'in-progress', lastActivity: ago(1), space: { path: P.a12, exists: true }, repos: [],
          ...(CREW.gone ? { sessions: [{ id: ID12, agent: 'claude', ticket: 'ACME-12', state: 'exited', lastActive: ago(2) }] } : {}) },
        { key: 'ACME-20', title: 'Add the export audit log', type: 'Story', status: 'todo', column: 'todo', lastActivity: ago(5), repos: [] },
        { key: 'ACME-14', title: 'Rotate the signing keys', type: 'Story', status: 'implementing', column: 'in-progress', lastActivity: ago(30), space: { path: P.a14, exists: true }, repos: [] },
      ],
      sessions: [
        ...(CREW.gone ? [] : [{ id: ID12, agent: 'claude', ticket: 'ACME-12', state: CREW.working ? 'working' : 'idle', lastActive: ago(0), tmux: tmux('ACME-12', { claudeSession: ID12, launch: ['claude', '--model', 'opus'] }) }]),
        { id: ID14, agent: 'claude', ticket: 'ACME-14', state: 'exited', lastActive: ago(30), tmux: tmux('ACME-14', { claudeSession: ID14, dead: true, deadStatus: 1 }) },
      ],
      held: [...CREW.held].sort(), epics: [], sessionBoard: {}, refreshEvery: 1800, refresh: { running: false, trigger: 'auto' },
      spaces: [{ key: 'ACME-12', path: P.a12, projectId: 'acme-12' }, { key: 'ACME-14', path: P.a14, projectId: 'acme-14' }],
    }),
    'GET /api/tree': () => [],
    'GET /api/status': () => ({ version: 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false }),
    'GET /api/changes': () => ({ files: [], deleted: [] }),
    'GET /api/sessions': () => [],
    'GET /api/sessions/activity': q => (ACTIVITY[q.get('id')] ? ACTIVITY[q.get('id')]() : [404, 'no such session']),
    'GET /api/sessions/transcript': q => ({ id: q.get('id'), messages: TRANSCRIPT[q.get('id')] || [], size: 1, modified: 'x', prs: [] }),
    'POST /api/sessions/interrupt': b => ({ name: b.name, twice: !!b.twice }),
    'POST /api/tickets/pause': b => (CREW.held[b.on !== false ? 'add' : 'delete'](b.key), { key: b.key, held: b.on !== false }),
    'POST /api/sessions/paste': () => ({ ok: true }),
    'POST /api/sessions/resume': b => ({ name: b.name }),
    'POST /api/tickets/resume': b => (CREW.noConversation ? [409, { error: 'no-session', detail: `no conversation of ${b.key} to resume` }] : { name: b.key, mode: 'resumed' }),
    'GET /api/taskspaces/repos': () => ({ repos: ['api', 'web'] }),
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
    let body = {};
    if (method === 'POST') { try { body = JSON.parse(opts.body || '{}'); } catch { body = {}; } POSTS.push({ path: u.pathname, body }); }
    const route = ROUTES[key];
    if (!route) return new Response('404 page not found', { status: 404 });
    const r = route(method === 'POST' ? body : u.searchParams);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
