'use strict';
// envstub.js: the routes of the Env tab's test over roundsstub.js's server, for env.html: GET
// /api/dashboard answers ACME-12 with its own sandbox in the ledger and the dev env's lock held for
// it; GET /api/envs answers the envs a skill set for its space (ENVS.set: the sandbox, laid over the
// ledger's, with a name, three hosts, a command and three SSH commands, and a local stack with a link, a field, two commands and a note); POST /api/envs/remove and POST /api/envs/set (Undo)
// removes one; GET /api/envs/creds answers the sandbox's two logins (ENVS.logins). Anything else goes to
// roundsstub.js's server.
(() => {
  const { SPACE } = ROUNDS, inner = window.fetch, now = Date.now(), iso = t => new Date(t).toISOString(), hour = 3600e3;
  window.ENVS = {
    SPACE,
    set: [
      { name: 'sandbox', kind: 'sandbox', title: 'Sandbox e1', status: 'ready', url: 'https://e1-web.example.test', expires: iso(now + 30 * hour), author: 'ticket',
        credsFile: '/home/me/.cache/tool/ACME-12-e1.json', links: [{ label: 'Mail', url: 'https://e1-mail.example.test' }],
        fields: [{ label: 'Name', value: 'ACME-12' }, ...['api', 'web', 'worker'].map(a => ({ label: `${a} host`, value: `e1-${a}.example.test` }))],
        commands: [{ label: 'Status', cmd: 'tool sandbox ACME-12' }, ...['api', 'web', 'worker'].map(a => ({ label: `SSH ${a}`, cmd: `tool sandbox ACME-12 ssh ${a}` }))],
        deployed: [{ app: 'api', commit: 'abc1234', ref: 'main', at: iso(now - hour) }], created: iso(now - 5 * hour), updated: iso(now - hour) },
      { name: 'local', kind: 'local', status: 'running', author: 'dev-up', links: [{ label: 'Grafana', url: 'http://localhost:3000' }, { label: 'Bad', url: 'javascript:alert(1)' }],
        fields: [{ label: 'Port', value: '8080' }], commands: [{ label: 'Logs', cmd: 'docker compose logs -f api' }, { label: 'Down', cmd: 'docker compose down' }],
        note: 'Seeded with **demo** data.', created: iso(now - 2 * hour), updated: iso(now - 2 * hour) },
    ],
    removed: [],
    restored: [],
    logins: [{ label: 'partner', user: 'p@example.test', password: 'pw-partner-1', url: 'https://e1-web.example.test/login' },
      { label: 'admin', user: 'a@example.test', password: 'pw-admin-2' }],
  };
  const ROUTES = {
    'GET /api/dashboard': () => ({ generatedAt: iso(now), sessions: [], epics: [], spaces: [{ key: 'ACME-12', path: SPACE, projectId: 'acme-12' }], sessionBoard: {}, refreshEvery: 1800, refresh: { running: false, trigger: 'auto' },
      tickets: [{ key: 'ACME-12', title: 'Retry the export uploads', status: 'implementing', space: { path: SPACE, exists: true }, repos: [],
        sandbox: { id: 'e0', state: 'creating', expires: iso(now + 40 * hour), url: 'https://e0.example.test', deployed: [] },
        deploy: { apps: ['api'], at: iso(now - 3 * hour), onDevEnv: true }, devEnvLock: 'active' }],
      devEnv: { lock: { ticket: 'ACME-12', reason: 'qa', since: iso(now - hour), expires: iso(now + 2 * hour), state: 'active' }, queue: [] } }),
    'GET /api/envs': q => (q.get('workspace') === SPACE ? { workspace: SPACE, key: 'ACME-12', envs: ENVS.set } : { workspace: q.get('workspace'), envs: [] }),
    'GET /api/envs/creds': q => (q.get('name') === 'sandbox' ? { file: '~/.cache/tool/ACME-12-e1.json', logins: ENVS.logins } : [404, { error: 'no logins file' }]),
    'POST /api/envs/remove': (q, body) => {
      ENVS.removed.push(body.name);
      ENVS.set = ENVS.set.filter(e => e.name !== body.name);
      return { ok: true, workspace: SPACE, key: 'ACME-12', removed: [body.name], envs: ENVS.set };
    },
    'POST /api/envs/set': (q, body) => {
      const { name, replace, ...fields } = body.env;
      ENVS.restored.push([name, replace === true]);
      ENVS.set = [...ENVS.set.filter(e => e.name !== name), { name, ...fields, created: iso(now), updated: iso(now) }];
      return { ok: true, workspace: SPACE, key: 'ACME-12', env: ENVS.set.at(-1), envs: ENVS.set };
    },
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname, route = ROUTES[key];
    if (!route) return inner(url, opts);
    CALLS.push(key + u.search);
    if (ENVS.down) throw new TypeError('Failed to fetch');
    const r = route(u.searchParams, opts.body ? JSON.parse(opts.body) : null);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
