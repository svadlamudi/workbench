'use strict';
// roundsstub.js: the server rounds.html's app talks to (window.fetch) and the browser state it starts
// from: the tab of ACME-12's space shown, its project open, the Changes view in the sidebar. GET /api/reviews answers its review: round
// 1, sent before snapshots, whose comment is resolved since; round 2, by the reviewer agent, with
// snapshots, queued after a failed try, its comments open and outdated; a draft. GET
// /api/reviews/rounds/changes answers two files of api changed (store.go and backoff.go) for any
// rounds (a batch, rounds=, one such answer per round), the commits between them once a case sets ROUNDS.commits (none recorded before), and the base that came in between once it sets ROUNDS.merged; GET /api/reviews/rounds/file api/store.go as round 2 and the base hold it (FILES); GET
// /api/file the working file. GET /api/profile answers with test/fixtures/profile.json, read from
// disk; an unknown route 404s. CALLS logs the requests.
(() => {
  try { localStorage.clear(); } catch { /* none */ }
  const SPACE = '/home/me/ws/ACME-12';
  window.ROUNDS = { SPACE };
  window.PROJECTS = [{ id: 'acme-12', name: 'ACME-12', path: SPACE, auto: true }];
  localStorage.setItem('cb.ws.open', JSON.stringify([{ path: SPACE }]));
  localStorage.setItem('cb.ws.active', JSON.stringify(SPACE));
  localStorage.setItem('cb.project', JSON.stringify('acme-12'));
  localStorage.setItem('cb.leftTool', JSON.stringify('changes'));
  // stored before each workspace kept its own frame: the space keeps the sidebar it had, the Changes view
  localStorage.setItem('cb.rp.places', JSON.stringify({ ['ws:' + SPACE]: { tab: 'terminal', shown: false, w: 640, at: 1 } }));
  document.documentElement.dataset.profile = 'fixture';

  // the page is a file: URL under <base>, whose history refuses the app's #p= links (a SecurityError
  // a served page never sees): the stub drops those
  for (const k of ['pushState', 'replaceState']) {
    const real = history[k].bind(history);
    history[k] = (...a) => { try { real(...a); } catch (err) { if (err.name !== 'SecurityError') throw err; } };
  }
  window.ERRORS = [];
  addEventListener('error', e => ERRORS.push(String((e.error && e.error.stack) || e.message)));
  addEventListener('unhandledrejection', e => ERRORS.push(String((e.reason && e.reason.stack) || e.reason)));
  window.READY = false;
  document.addEventListener('cb:ready', () => { READY = true; });

  const iso = t => new Date(t).toISOString(), hour = 3600e3, now = Date.now();
  const line = (id, extra) => ({ id, file: 'api/store.go', side: 'new', start: 12, end: 14, anchor: 'x', body: `comment ${id}`, status: 'submitted', round: 1,
    created: iso(now - 30 * hour), updated: iso(now - 30 * hour), ...extra });
  window.REVIEW = {
    workspace: SPACE, key: 'ACME-12', round: 3, edited: [], committed: [],
    comments: [
      line('c1', { status: 'resolved', body: 'Retry on 503 too.' }),
      line('c2', { round: 2, start: 40, end: 40, anchor: '\t\tsend()', author: 'reviewer', body: 'This loop never backs off.' }),
      { id: 'c3', kind: 'doc', doc: { key: 'ACME-12', name: 'ACME-12-plan.md', role: 'plan', heading: 'Approach' }, file: '', side: '', start: 5, end: 6, anchor: '', body: 'Say why not a queue.', status: 'outdated', round: 2, created: iso(now - 3 * hour), updated: iso(now - 3 * hour) },
      line('c4', { status: 'draft', round: 0, start: 7, end: 7, body: 'Name this better.' }),
    ],
    rounds: [
      { n: 1, verdict: 'changes', submitted: iso(now - 26 * hour), summary: 'First pass: **mostly fine**.', comments: ['c1'], feedback: SPACE + '/ticket-docs/ACME-12-feedback-1.md', delivered: 'typed', deliveredAt: iso(now - 26 * hour),
        outcome: { text: '- `api/store.go:4`: **retried** with a loop.', at: iso(now - 25 * hour) } },
      { n: 2, verdict: 'changes', author: 'reviewer', submitted: iso(now - 2 * hour), summary: '', comments: ['c2', 'c3'], feedback: SPACE + '/ticket-docs/ACME-12-feedback-2.md',
        queuedAt: iso(now - 2 * hour), attempts: 1, lastError: 'claude is busy', snapshots: { api: 'a'.repeat(40) } },
    ],
  };
  const STORE = SPACE + '/api/store.go';
  // roundChange is the changes from round from to round to ('base', 'now' or a number, as asked); a
  // batch (rounds=) answers one each, up to the next round with a snapshot
  const roundChange = (from, to) => ({ from: from === 'base' ? 0 : +from, to: to === 'now' ? 0 : +to, repos: [{ repo: 'api', from: 'a'.repeat(40), to: '', ...(ROUNDS.commits ? { commits: ROUNDS.commits } : {}), ...(ROUNDS.merged ? { merged: ROUNDS.merged } : {}), files: ROUNDS.none === `${from}-${to}` ? [] : [
    { path: 'store.go', rel: 'api/store.go', status: 'M', adds: 2, dels: 1 },
    { path: 'backoff.go', rel: 'api/backoff.go', status: 'A', adds: 1, dels: 0 },
  ] }] });
  window.FILES = {
    base: 'package api\n\nfunc retry() {\n\tsend()\n}\n',
    2: 'package api\n\nfunc retry() {\n\tfor {\n\t\tsend()\n\t}\n}\n',
    now: 'package api\n\nfunc retry() {\n\tfor {\n\t\tsend()\n\t\tbackoff()\n\t}\n}\n',
  };
  const ROUTES = {
    'GET /api/projects': () => PROJECTS,
    'GET /api/dashboard': () => ({ generatedAt: iso(now), tickets: [{ key: 'ACME-12', title: 'Retry the export uploads', status: 'implementing', space: { path: SPACE, exists: true }, repos: [] }],
      sessions: [], epics: [], spaces: [{ key: 'ACME-12', path: SPACE, projectId: 'acme-12' }], sessionBoard: {}, refreshEvery: 1800, refresh: { running: false, trigger: 'auto' } }),
    'GET /api/tree': () => [],
    'GET /api/status': () => ({ version: 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false }),
    'GET /api/changes': () => ({ files: [], deleted: [] }),
    'GET /api/reviews': q => (q.get('workspace') === SPACE ? REVIEW : [400, { error: 'no such workspace' }]),
    'GET /api/reviews/rounds/changes': q => (q.get('rounds') ? { changes: q.get('rounds').split(',').map(n => {
      const next = REVIEW.rounds.filter(r => r.n > +n && r.snapshots && Object.keys(r.snapshots).length).map(r => r.n).sort((a, b) => a - b)[0];
      return roundChange(n, next ? String(next) : 'now');
    }) } : roundChange(q.get('from'), q.get('to'))),
    'GET /api/reviews/rounds/file': q => {
      const r = q.get('round'), content = q.get('path') === STORE ? FILES[r] : undefined;
      return { path: q.get('path'), rel: q.get('path').slice(SPACE.length + 1), repo: 'api', exists: content !== undefined, content: content || '', commit: (r === 'base' ? 'b' : 'c').repeat(40),
        short: (r === 'base' ? 'b' : 'c').repeat(8), label: r === 'base' ? 'Base' : `Round ${r}`, size: (content || '').length, working: true };
    },
    'GET /api/file': q => (q.get('path') === STORE ? { path: STORE, content: FILES.now, writable: true, size: FILES.now.length, mtime: iso(now) } : [404, { error: 'no such file' }]),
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
    if (key === 'GET /api/reviews' && !Array.isArray(r)) {
      // under an ETag naming the answer, and 304 with no body to a read naming that tag, as the server
      // answers; REVIEW_ANSWERS lists the statuses
      const text = JSON.stringify(r);
      let sum = 0;
      for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) >>> 0;
      const tag = `"${sum.toString(16)}"`, named = new Headers(opts.headers || {}).get('If-None-Match') === tag;
      REVIEW_ANSWERS.push(named ? 304 : 200);
      return named ? new Response(null, { status: 304, headers: { ETag: tag } }) : new Response(text, { status: 200, headers: { 'Content-Type': 'application/json', ETag: tag } });
    }
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
  window.REVIEW_ANSWERS = [];
})();
