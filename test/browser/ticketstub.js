'use strict';
// ticketstub.js: the stand-in server of ticket.html: nt-export-retries, a local item whose brief
// lists ten criteria, handed off (test/fixtures/ticketpane) with a question left on R-06, an ask of
// its agent on R-06 with two options, its agent at work on R-08, two PRs with checks and a plan; and
// ACME-12, a Jira ticket with a description and a comment.
(() => {
  try { localStorage.clear(); } catch { /* none */ }
  const SPACES = '/home/me/ws';
  const P = { nt: SPACES + '/nt-export-retries', a12: SPACES + '/ACME-12' };
  const NT = 'nt-export-retries', IDNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  window.TICKET = { P, NT };
  window.PROJECTS = [{ id: 'nt', name: NT, path: P.nt, auto: true }, { id: 'acme-12', name: 'ACME-12', path: P.a12, auto: true }];
  localStorage.setItem('cb.ws.open', JSON.stringify([{ path: P.nt }, { path: P.a12 }]));
  localStorage.setItem('cb.ws.active', JSON.stringify(P.nt));
  localStorage.setItem('cb.project', JSON.stringify('nt'));
  document.documentElement.dataset.profile = 'fixture';

  window.ERRORS = [];
  addEventListener('error', e => ERRORS.push(String((e.error && e.error.stack) || e.message)));
  addEventListener('unhandledrejection', e => ERRORS.push(String((e.reason && e.reason.stack) || e.reason)));
  window.READY = false;
  document.addEventListener('cb:ready', () => { READY = true; });

  const iso = t => new Date(t).toISOString();
  const ago = mins => iso(Date.now() - mins * 60000);
  const readNow = rel => { const x = new XMLHttpRequest(); x.open('GET', new URL(rel, document.baseURI).href, false); x.send(); return x.responseText; };
  const fixture = name => readNow('../test/fixtures/ticketpane/' + name);
  const doc = (name, markdown, mins) => ({ name, path: `${P.nt}/docs/${name}`, markdown, modified: ago(mins) });
  const DOCS = {
    [NT]: { handoff: doc(`${NT}-review.md`, fixture('handoff.md'), 20), brief: doc(`${NT}-brief.md`, fixture('brief.md'), 600), feedback: [],
      qa: [doc(`${NT}-qa-3.md`, fixture('qa-3.md'), 40), doc(`${NT}-qa-2.md`, fixture('qa-2.md'), 90)], plans: [doc(`${NT}-plan-v2.md`, '# Plan v2\n', 300)], research: [] },
    'ACME-12': { handoff: null, brief: null, feedback: [], qa: [], plans: [], research: [] },
  };
  // PR_READ is what GitHub last said of a PR, by repo: the board adds it to the PR's row once the PR
  // routes read it (read, reviewDecision, approved, draft, checks, mergeable, mergeState).
  window.PR_READ = {};
  const pr = (repo, number, ci, title) => ({ name: repo, branch: 'me/' + NT, pr: { url: `https://github.com/acme/${repo}/pull/${number}`, number, state: 'OPEN', ci, title, ...(PR_READ[repo] || {}) } });
  window.ASKS = [{ id: 's-r06', workspace: P.nt, key: NT, kind: 'question', title: 'R-06: retry a 503 with Retry-After too?', ref: 'R-06', since: ago(4), state: 'open', delivery: 'message',
    options: [{ label: 'Retry 503 too' }, { label: 'Only 429' }] }];
  window.ANSWERS = [];
  window.POSTS = [];
  const ROUTES = {
    'GET /api/projects': () => PROJECTS,
    'GET /api/dashboard': () => ({
      generatedAt: iso(Date.now()),
      tickets: [
        { key: NT, noTicket: true, title: 'Export retries: fixes from the full-repo review', status: 'implementing', column: 'in-progress', lastActivity: ago(1), started: ago(900),
          space: { path: P.nt, exists: true }, repos: [pr('api', 412, 'green', 'Retry policy for every exporter'), pr('web', 198, 'running', 'Export form: no column ticked')] },
        { key: 'ACME-12', title: 'Retry the export uploads', type: 'Story', status: 'implementing', column: 'in-progress', lastActivity: ago(30), jira: { status: 'In Progress', category: 'indeterminate' },
          jiraUrl: 'https://acme.example/browse/ACME-12', space: { path: P.a12, exists: true }, repos: [] },
      ],
      sessions: [{ id: IDNT, agent: 'claude', ticket: NT, state: 'working', lastActive: ago(0), tmux: { session: NT, kind: 'claude', role: 'ticket', ticket: NT, claudeSession: IDNT } }],
      held: [], epics: [], sessionBoard: {}, refreshEvery: 1800, refresh: { running: false, trigger: 'auto' },
      spaces: [{ key: NT, path: P.nt, projectId: 'nt' }, { key: 'ACME-12', path: P.a12, projectId: 'acme-12' }],
    }),
    'GET /api/tree': () => [],
    'GET /api/status': () => ({ version: 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false }),
    'GET /api/changes': () => ({ files: [], deleted: [] }),
    'GET /api/sessions': () => [],
    'GET /api/sessions/activity': () => ({ writing: P.nt + '/api/quota/deny.go', subagents: { done: 0, total: 0 }, exitReason: '', lastLine: 'On R-08: the quota deny reply', dead: false }),
    'GET /api/sessions/transcript': q => ({ id: q.get('id'), size: 1, modified: 'x', prs: [], messages: [
      { role: 'assistant', at: ago(3), text: 'Wiring the quota deny reply.' }, { role: 'user', at: ago(9), text: 'Keep the generic deny for the other rules.' },
      { role: 'assistant', at: ago(12), tools: [{ name: 'Bash', detail: 'go test ./api/quota/...' }] }] }),
    'GET /api/tickets/docs': q => DOCS[q.get('key')] || { handoff: null, brief: null, feedback: [], qa: [], plans: [], research: [] },
    'GET /api/jira/issue': q => ({ key: q.get('key'), summary: 'Retry the export uploads', type: 'Story', status: 'In Progress', category: 'indeterminate', assignee: 'alex', mine: true,
      parent: { key: 'ACME-3', summary: 'Export reliability', type: 'Epic' }, url: 'https://acme.example/browse/ACME-12',
      description: '# Retry the export uploads\n\nUploads fail when the store throttles.\n\n## Acceptance criteria\n\n1. Throttled uploads back off and finish.\n2. A cancelled export removes its parts.\n',
      comments: [{ author: 'alex', created: ago(50), body: 'The **429** path matters most.' }], labels: [], links: [] }),
    'GET /api/asks': () => ({ asks: ASKS.filter(a => a.state === 'open') }),
    'POST /api/asks/answer': b => { ANSWERS.push(b); for (const a of ASKS) if ((b.ids || []).includes(a.id)) a.state = 'answered'; return { status: 'delivered' }; },
    'POST /api/sessions/paste': () => ({ ok: true }),
    'GET /api/taskspaces/repos': () => ({ repos: ['api', 'web'] }),
  };
  const answer = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  window.CALLS = [];
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    CALLS.push(key + u.search);
    if (key === 'GET /api/profile') return answer(readNow('../test/fixtures/profile.json'));
    let body = {};
    if (method === 'POST') { try { body = JSON.parse(opts.body || '{}'); } catch { body = {}; } POSTS.push({ path: u.pathname, body }); }
    const route = ROUTES[key];
    if (!route) return new Response('404 page not found', { status: 404 });
    const r = route(method === 'POST' ? body : u.searchParams);
    if (TAGGED_ROUTES.includes(key)) return tagged(key, r, opts);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };

  // GET /api/tickets/docs and GET /api/jira/issue answer under an ETag naming the answer, and a read
  // naming that tag with 304 and no body, as the server does; TAGGED lists [route, status, tag named]
  const TAGGED_ROUTES = ['GET /api/tickets/docs', 'GET /api/jira/issue'];
  window.TAGGED = [];
  function tagged(key, r, opts) {
    const text = JSON.stringify(r);
    let sum = 0;
    for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) >>> 0;
    const tag = `"${sum.toString(16)}"`, named = new Headers(opts.headers || {}).get('If-None-Match') || '';
    TAGGED.push([key, named === tag ? 304 : 200, named]);
    return named === tag ? new Response(null, { status: 304, headers: { ETag: tag } }) : new Response(text, { status: 200, headers: { 'Content-Type': 'application/json', ETag: tag } });
  }
})();
