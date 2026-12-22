'use strict';
// modalwidthstub.js: what modalwidth.html adds over overviewstub.js's and setupstub.js's server: the
// long cases of the list dialogs (modal-width §6.5). GitHub's rows for any pull request Add PRs asks
// about (GET /api/prs/reviews/extra, a row per link); ACME-12 six repos behind origin/main (GET
// /api/workspace/main-status); eight clones (GET /api/askspaces/repos, GET /api/taskspaces/repos);
// the Board with ten finished tickets that keep a workspace beside overviewstub.js's (GET
// /api/dashboard), each previewed as clean (the dry run of POST /api/tickets/cleanup, a line of JSON
// per ticket).
(() => {
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
  const ago = min => new Date(Date.now() - min * 60000).toISOString();
  window.MW = {
    REPOS: ['api', 'web', 'lib', 'docs', 'infra', 'mobile', 'billing', 'search'],
    PULL: ['api', 'web', 'lib', 'docs', 'infra', 'mobile'],
    DONE: Array.from({ length: 10 }, (_, i) => `ACME-${30 + i}`),
    pr: n => `https://github.com/acme/lib/pull/${n}`,
  };
  const row = url => { const n = +url.split('/').pop(); return { url, repo: 'acme/lib', number: n, title: `Widget lib change ${n}`, author: 'carol', created: ago(60), updated: ago(5), state: 'OPEN', additions: n, deletions: 1 }; };
  const behind = (name, i) => ({ name, worktree: `${OV.P.a12}/${name}`, branch: 'me/ACME-12', ahead: 1, behind: i + 2, granular: false, uncommitted: [],
    pushed: true, offers: [{ strategy: 'rebase', push: 'force' }, { strategy: 'merge', push: 'push' }, { strategy: 'skip' }], default: 'rebase' });
  const finished = key => ({ key, title: `Finished work ${key}`, status: 'done', column: 'done', completed: ago(60 * 24).slice(0, 10), lastActivity: ago(60), updated: ago(60),
    jira: { status: 'Done', category: 'done', checked: ago(5) }, flags: ['cleanup'], repos: [], sessions: [],
    space: { path: `${OV.SPACES}/${key}`, exists: true, repos: ['web'] }, local: { space: true, worktrees: [`${OV.SPACES}/${key}/web`], branches: [] } });
  const lines = objs => new Response(objs.map(o => JSON.stringify(o)).join('\n') + '\n', { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
  const inner = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    if (key === 'GET /api/prs/reviews/extra') return json({ prs: (u.searchParams.get('urls') || '').split(',').filter(Boolean).map(row), error: '' });
    if (key === 'GET /api/prs/reviews') return json({ prs: [], error: '' });
    if (key === 'GET /api/reviews/adds') return json({ adds: [] });
    if (key === 'GET /api/askspaces') return json([]);
    if (key === 'GET /api/askspaces/repos') return json({ repos: MW.REPOS });
    if (key === 'GET /api/taskspaces/repos') return json({ repos: MW.REPOS });
    if (key === 'GET /api/workspace/main-status') return json({ repos: MW.PULL.map(behind), title: 'Retry the export uploads', session: '' });
    if (key === 'POST /api/tickets/cleanup') {
      const body = JSON.parse(opts.body || '{}');
      return lines((body.keys || []).map(k => ({ key: k, ok: true, reason: '', markDone: false, steps: [{ cmd: `tix clean ${k} --dry-run`, exitCode: 0, output: `${k} clean would:\n  web: remove the worktree` }], sessions: [], killed: [] })));
    }
    const res = await inner(url, opts);
    if (key !== 'GET /api/dashboard' || !res.ok) return res;
    const data = await res.json();
    data.tickets = [...data.tickets, ...MW.DONE.map(finished)];
    return json(data);
  };
})();
