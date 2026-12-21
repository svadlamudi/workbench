'use strict';
// envsstub.js: the routes of the Environments tab's test over envstub.js and roundsstub.js, for
// envs.html: GET /api/envs/all answers ACME-12's sandbox (set over the ledger's) and local stack, a
// project's staging env that ran out and a ticket's sandbox whose space is gone; GET /api/dashboard
// the dev env queue, ACME-12 holding the lock, ACME-20 waiting and ACME-21 parked; the queue's POSTs
// are logged in ENVSALL.posts and answered as the server does. Anything else goes to envstub.js.
(() => {
  const { SPACE } = ROUNDS, inner = window.fetch, now = Date.now(), iso = t => new Date(t).toISOString(), hour = 3600e3;
  // ENVSALL.held, while an array, holds each GET /api/envs/all in it until a case answers it with 'ok'
  // or 'boom' (500 boom); ENVSALL.reads counts the reads
  window.ENVSALL = { posts: [], held: null, reads: 0 };
  // ENVSALL.none answers a new user's: no workspace has an environment; ENVSALL.deployed, the builds of
  // ACME-9's sandbox in place of its one; ENVSALL.noStaging leaves the project's staging env out
  // (the times from when it is read, as a case may wait before it answers); ENVSALL.long, live's long
  // words: the staging env a long name and a 40-character URL, ACME-9's sandbox a long id and three builds
  // ENVSALL.sandboxesOnly answers the tickets' sandboxes alone, every row of one kind
  const all = () => (ENVSALL.none ? { workspaces: [], sandboxes: [] } : ENVSALL.sandboxesOnly ? { ...read(Date.now()), workspaces: [] } : read(Date.now()));
  const read = now => ({
    workspaces: [
      { workspace: SPACE, key: 'ACME-12', envs: ENVS.set },
      ...(ENVSALL.noStaging ? [] : [{ workspace: '/home/me/src/web', envs: [ENVSALL.long
        ? { name: 'staging', title: 'Staging for the export retry', kind: 'staging', status: 'ready', url: 'https://review-acme-12-export-retry.example.test', expires: iso(now - 2 * hour) }
        : { name: 'staging', kind: 'staging', status: 'ready', url: 'https://staging.example.test', expires: iso(now - 2 * hour) }] }]),
    ],
    sandboxes: [
      { key: 'ACME-12', title: 'Retry the export uploads', workspace: SPACE, sandbox: { id: 'e0', state: 'created', expires: iso(now + 40 * hour), url: 'https://e0.example.test', deployed: [] } },
      { key: 'ACME-9', title: 'Old export', workspace: '', sandbox: { id: ENVSALL.long ? 'sv-vn9r1xk' : 'e9', state: 'created', expires: iso(now + 3 * hour), deployed: ENVSALL.deployed || (ENVSALL.long
        ? ['scheduler', 'exporter', 'notifier'].map((app, i) => ({ app, commit: `${i}abcdef12${i ? '' : ' + uncommitted'}`, at: iso(now - (i + 1) * 26 * hour) }))
        : [{ app: 'web', commit: '9999999aaaa', at: iso(now - hour) }]) } },
    ],
  });
  const dashboard = () => ({ generatedAt: iso(now), sessions: [], epics: [], spaces: [{ key: 'ACME-12', path: SPACE, projectId: 'acme-12' }], sessionBoard: {}, refreshEvery: 1800,
    refresh: { running: false, trigger: 'auto' },
    tickets: [
      { key: 'ACME-12', title: 'Retry the export uploads', status: 'implementing', space: { path: SPACE, exists: true }, repos: [], devEnvLock: 'active' },
      { key: 'ACME-20', title: 'Rename the button', status: 'implementing', space: { path: '/home/me/ws/ACME-20', exists: false }, repos: [], devEnvQueue: 1 },
      { key: 'ACME-21', title: 'Widget scoping', status: 'implementing', space: { path: '/home/me/ws/ACME-21', exists: false }, repos: [], devEnvParked: iso(now - hour / 6) },
    ],
    devEnv: { lock: { ticket: 'ACME-12', reason: 'qa', since: iso(now - hour), expires: iso(now + 2 * hour), state: 'active', session: { state: 'working', since: iso(now - 60e3) } },
      queue: [
        { ticket: 'ACME-20', reason: 'baseline', since: iso(now - hour / 2), seen: iso(now), parked: '', alive: true, polling: true, pos: 1 },
        { ticket: 'ACME-21', reason: 'deploy', since: iso(now - hour), seen: iso(now), parked: iso(now - hour / 6), alive: true, polling: true, pos: null },
      ], notices: [] } });
  const notice = key => ({ state: 'none', outside: false, detail: `${key} has no live Claude session in Workbench's terminals to tell`, text: `The notice to ${key}`, sessions: [] });
  const ROUTES = {
    'GET /api/envs/all': all,
    'GET /api/dashboard': dashboard,
    'POST /api/devenv/queue/park': b => ({ ok: true, output: `dev queue: ${b.key} parked, apart from the line`, notice: notice(b.key) }),
    'POST /api/devenv/queue/resume': b => ({ ok: true, output: `dev queue: ${b.key} resumed (${b.to})`, notice: notice(b.key) }),
    'POST /api/devenv/queue/remove': b => ({ ok: true, output: `dev queue: ${b.key} removed; 0 waiting` }),
  };
  const answer = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname, route = ROUTES[key];
    if (!route) return inner(url, opts);
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (key.startsWith('POST')) ENVSALL.posts.push({ path: u.pathname, body });
    CALLS.push(key + u.search);
    if (key === 'GET /api/envs/all') {
      ENVSALL.reads++;
      if (ENVSALL.held && await new Promise(r => ENVSALL.held.push(r)) === 'boom') return new Response('boom', { status: 500 });
    }
    return answer(route(body));
  };
})();
