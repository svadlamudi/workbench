'use strict';
// audflowsstub.js: what audflows.html adds to overviewstub.js's and setupstub.js's server: GET
// /api/agents/codex (Codex found), POST /api/projects/settings (show ignored files), GET
// /api/workspace/main-status for ACME-12 (two repos behind origin/main, each with two strategies),
// answered at once (the status bar's fetch=0 read after 200ms) or, while MAIN.hold is a promise, once
// it settles; and POST /api/tickets/message,
// which starts a session; GET /api/taskspaces/repos, the clones, after 300ms. Every POST body is kept
// in POSTS by route.
(() => {
  const repo = (name, behind) => ({ name, worktree: `${OV.P.a12}/${name}`, branch: 'me/ACME-12', ahead: 1, behind, granular: false, uncommitted: [],
    pushed: true, offers: [{ strategy: 'rebase', push: 'force' }, { strategy: 'merge', push: 'push' }, { strategy: 'skip' }], default: 'rebase' });
  window.MAIN = { hold: null, asked: 0 };
  const ROUTES = {
    'GET /api/agents/codex': () => ({ found: true, path: '/home/alex/bin/codex', version: 'codex 1.2.0', cmd: [], model: '', install: 'npm install -g @openai/codex' }),
    'POST /api/projects/settings': u => ({ show_ignored: u.searchParams.get('show_ignored') === '1' }),
    'GET /api/workspace/main-status': async u => {
      MAIN.asked++;
      if (u.searchParams.get('workspace') !== OV.P.a12) return [400, { error: 'not a ticket space' }];
      if (MAIN.hold) await MAIN.hold;
      // the status bar's own read (fetch=0) answers 200ms after it is asked: the window in which a
      // read is asked and not yet answered stays open on every run, not only on a slow one
      else if (u.searchParams.get('fetch') === '0') await new Promise(r => setTimeout(r, 200));
      return { repos: [repo('api', 3), repo('web', 2)], title: 'Retry the export uploads', session: '' };
    },
    'POST /api/tickets/message': () => ({ ok: true, name: 'ACME-14-1', mode: 'started', working: false }),
    // the clones New ticket workspace lists as its Repos chips, a moment after it opens
    'GET /api/taskspaces/repos': async () => { await new Promise(r => setTimeout(r, 300)); return { repos: ['api', 'web'] }; },
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const served = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    const route = ROUTES[key];
    if (!route) return served(url, opts);
    CALLS.push(key + u.search);
    let body = null;
    if (method === 'POST') { try { body = JSON.parse(opts.body || 'null'); } catch { body = opts.body; } (POSTS[key] = POSTS[key] || []).push(body || Object.fromEntries(u.searchParams)); }
    const r = await route(u, body);
    return Array.isArray(r) ? answer(r[1], r[0]) : answer(r);
  };
})();
