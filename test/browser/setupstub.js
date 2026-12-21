'use strict';
// setupstub.js: what settings.html, setup.html and help.html add to overviewstub.js's server: GET /api/setup
// (done or not, per window.SETUP_DONE; the probe's tools found), POST /api/setup/finish, /jira and
// /sample, GET / POST /api/settings over a small config, and POST /api/projects. Every POST body is
// kept in POSTS by route.
(() => {
  window.POSTS = {};
  window.SETTINGS = [
    { key: 'refresh_every', section: 'Advanced', label: 'Refresh the Board every', value: '30m', default: '30m', source: 'config', file: '/home/alex/.config/workbench/config.json', editable: true, restart: true },
    { key: 'auto_close_out', section: 'Advanced', label: 'Close out merged tickets automatically', value: true, default: true, source: 'default', editable: true },
    { key: 'fresh_rounds', section: 'Advanced', label: 'Each round starts a fresh conversation', value: false, default: false, source: 'default', editable: true },
    { key: 'agent_model', section: 'Agents', label: 'Agent pane model', value: 'opus', source: 'profile', file: '/home/alex/.config/workbench/profile/profile.json', editable: false },
    { key: 'clones_dir', section: 'Workspaces', label: 'Clones dir', value: '/home/alex/code', source: 'plugin', editable: false },
    { key: 'ticket_defaults', section: 'Agents', label: 'Ticket defaults', value: { plan: 'high', max_passes: 9 }, source: 'config', file: '/home/alex/.config/workbench/config.json', editable: true },
    { key: 'day_start', section: 'Today', label: 'Day starts at', value: '08:00', default: '08:00', source: 'default', editable: true },
    { key: 'jira_todo_jql', section: 'Connections', label: 'Board to-do JQL', value: 'project = KEY AND assignee = currentUser() AND statusCategory != Done AND sprint in openSprints() ORDER BY priority DESC, rank', default: '', source: 'config', file: '/home/alex/.config/workbench/config.json', editable: true },
  ];
  const STATE = {
    done: false, qaEnvs: ['sandbox', 'dev'], ticketPlugin: false, ticketDefaults: {}, maxPasses: 9, devEnv: 'dev',
    clones: { path: '/home/alex/code', repos: 14 }, spaces: { path: '/home/alex/code/spaces' }, jira: { connected: false },
  };
  const PROBE = { git: { found: true, detail: '2.47.0' }, gh: { found: true, detail: 'alex' }, claude: { found: true, detail: 'signed in' }, codex: { found: false }, twg: { found: false }, ticket: { found: true, detail: 'ticket' } };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const ROUTES = {
    'GET /api/setup': u => ({ ...STATE, done: !!window.SETUP_DONE, ...(u.searchParams.get('probe') === '0' ? {} : { probe: PROBE }) }),
    'POST /api/setup/finish': () => { window.SETUP_DONE = true; return { done: true }; },
    'POST /api/setup/jira': body => (body.token === 'tok' ? { site: body.site, name: 'Alex' } : [400, 'Jira refused the email and token']),
    'POST /api/setup/sample': () => ({ path: '/home/alex/code/spaces/PROJ-12-sample', key: 'PROJ-12' }),
    'POST /api/projects': body => { PROJECTS.push({ id: 'proj-12-sample', name: body.name, path: body.path }); return PROJECTS[PROJECTS.length - 1]; },
    'GET /api/settings': () => ({ file: '/home/alex/.config/workbench/config.json', settings: SETTINGS }),
    'POST /api/settings': body => {
      for (const [k, v] of Object.entries(body)) { const r = SETTINGS.find(s => s.key === k); if (r) { r.value = v; r.source = 'config'; } }
      return { file: '/home/alex/.config/workbench/config.json', settings: SETTINGS };
    },
  };
  const served = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    const route = ROUTES[key];
    if (!route) return served(url, opts);
    CALLS.push(key + u.search);
    let body = null;
    if (method === 'POST') { try { body = JSON.parse(opts.body || 'null'); } catch { body = opts.body; } (POSTS[key] = POSTS[key] || []).push(body); }
    const r = route(method === 'POST' ? body || {} : u);
    return Array.isArray(r) ? new Response(r[1], { status: r[0] }) : answer(r);
  };
})();
