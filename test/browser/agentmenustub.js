'use strict';
// agentmenustub.js: on top of crewstub.js, the routes of the Message agent ▾ menu and of Settings ›
// Agents' Codex block: whether codex is found (AM.codex), what a session launched with (LAUNCH) and its
// relaunch with a model or permission mode, and the settings the page reads and writes.
(() => {
  window.LAUNCH = {};
  const AM = window.AM = { codex: { found: false, cmd: [], model: '', install: 'npm install -g @openai/codex' }, config: {} };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const settings = () => ({ file: '/home/alex/.config/workbench/config.json', settings: [] });
  const ROUTES = {
    'GET /api/agents/codex': () => ({ ...AM.codex, cmd: AM.config.codex_cmd || AM.codex.cmd, model: AM.config.codex_model || AM.codex.model }),
    'GET /api/sessions/launch': q => LAUNCH[q.get('name')] || [404, 'no such session'],
    'POST /api/sessions/relaunch': b => ({ name: b.name, model: b.model, permissionMode: b.permissionMode }),
    'GET /api/settings': settings,
    'POST /api/settings': b => { Object.assign(AM.config, b); return settings(); },
  };
  const base = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const method = String(opts.method || 'GET').toUpperCase(), route = ROUTES[method + ' ' + u.pathname];
    if (!route) return base(url, opts);
    let body = {};
    if (method === 'POST') { try { body = JSON.parse(opts.body || '{}'); } catch { body = {}; } POSTS.push({ path: u.pathname, body }); }
    const r = route(method === 'POST' ? body : u.searchParams);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
