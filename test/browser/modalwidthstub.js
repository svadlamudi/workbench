'use strict';
// modalwidthstub.js: what modalwidth.html adds over overviewstub.js's and setupstub.js's server: the
// long cases of the list dialogs (modal-width §6.5). GitHub's rows for any pull request Add PRs asks
// about (GET /api/prs/reviews/extra, a row per link); ACME-12 six repos behind origin/main (GET
// /api/workspace/main-status); eight clones (GET /api/askspaces/repos, GET /api/taskspaces/repos);
// the Board with ten finished tickets that keep a workspace beside overviewstub.js's (GET
// /api/dashboard), each previewed as clean (the dry run of POST /api/tickets/cleanup, a line of JSON
// per ticket). And the long case of the six dialogs held short on their own pages (mw-long): eight
// review spaces whose PRs all merged (GET /api/askspaces while MW.CLEAN, GitHub's rows of them, the
// dry run of POST /api/askspaces/cleanup); a conversation of no ticket (MW.SID, GET
// /api/sessions/workspace naming the eight clones); eight terminal sessions in ACME-12 while MW.TERM
// (GET /api/sessions?workspace=), xterm.js never answering (MW.XTERM counts its loads); and eight
// drafts an agent left in MW.REWORD (GET /api/reviews, no comments in any other workspace).
(() => {
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
  const ago = min => new Date(Date.now() - min * 60000).toISOString();
  window.MW = {
    REPOS: ['api', 'web', 'lib', 'docs', 'infra', 'mobile', 'billing', 'search'],
    PULL: ['api', 'web', 'lib', 'docs', 'infra', 'mobile'],
    DONE: Array.from({ length: 10 }, (_, i) => `ACME-${30 + i}`),
    pr: n => `https://github.com/acme/lib/pull/${n}`,
    CLEAN: false,
    TERM: false,
    XTERM: 0,
    MERGED: Array.from({ length: 8 }, (_, i) => 100 + i),
    SID: '0c6f8a52-4d3e-4b8a-9f61-2a7c5e1d3b90',
    TERMS: Array.from({ length: 8 }, (_, i) => `acme-12-sh${i + 1}`),
    REWORD: `${OV.SPACES}/review-acme-40`,
  };
  const space = n => ({ kind: 'pr', url: MW.pr(n), path: `${OV.SPACES}/pr-lib-${n}`, trees: [] });
  const draft = i => ({ id: `d${i + 1}`, file: `lib/export/part${i + 1}.go`, side: 'new', start: 10 + i, end: 10 + i, anchor: 'x', body: `Draft ${i + 1}: this could retry fewer times.`,
    status: 'draft', round: 0, author: 'reviewer', created: ago(30), updated: ago(30) });
  const term = (name, i) => ({ name, kind: 'shell', state: 'idle', workspace: OV.P.a12, created: ago(60 - i) });
  const row = url => { const n = +url.split('/').pop(), merged = MW.MERGED.includes(n);
    return { url, repo: 'acme/lib', number: n, title: `Widget lib change ${n}`, author: 'carol', created: ago(60), updated: ago(5), state: merged ? 'MERGED' : 'OPEN', ...(merged ? { merged: ago(30) } : {}), additions: n, deletions: 1 }; };
  const behind = (name, i) => ({ name, worktree: `${OV.P.a12}/${name}`, branch: 'me/ACME-12', ahead: 1, behind: i + 2, granular: false, uncommitted: [],
    pushed: true, offers: [{ strategy: 'rebase', push: 'force' }, { strategy: 'merge', push: 'push' }, { strategy: 'skip' }], default: 'rebase' });
  const finished = key => ({ key, title: `Finished work ${key}`, status: 'done', column: 'done', completed: ago(60 * 24).slice(0, 10), lastActivity: ago(60), updated: ago(60),
    jira: { status: 'Done', category: 'done', checked: ago(5) }, flags: ['cleanup'], repos: [], sessions: [],
    space: { path: `${OV.SPACES}/${key}`, exists: true, repos: ['web'] }, local: { space: true, worktrees: [`${OV.SPACES}/${key}/web`], branches: [] } });
  const lines = objs => new Response(objs.map(o => JSON.stringify(o)).join('\n') + '\n', { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
  const inner = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    // xterm.js and its add-ons, which the terminal loads with its first session: never answered, so no
    // terminal starts (as in terminal.html) and none 404s; XTERM counts the loads asked for
    if (method === 'GET' && /\/vendor\/xterm[^/]*\.js$/.test(u.pathname)) { MW.XTERM++; return new Promise(() => {}); }
    if (key === 'GET /api/prs/reviews/extra') return json({ prs: (u.searchParams.get('urls') || '').split(',').filter(Boolean).map(row), error: '' });
    if (key === 'GET /api/prs/reviews') return json({ prs: [], error: '' });
    if (key === 'GET /api/reviews/adds') return json({ adds: [] });
    if (key === 'GET /api/askspaces') return json(MW.CLEAN ? MW.MERGED.map(space) : []);
    if (key === 'POST /api/askspaces/cleanup') return lines(JSON.parse(opts.body || '{}').paths.map(path => ({ path, ok: true, sessions: [], trees: ['lib'], belongings: [] })));
    if (key === 'GET /api/sessions/workspace') return json({ cwd: '/home/me/src/api', repo: 'api', branch: 'main', repos: MW.REPOS, prompt: 'Trace the slow export' });
    if (key === 'GET /api/sessions' && MW.TERM && u.searchParams.get('workspace') === OV.P.a12) return json(MW.TERMS.map(term));
    if (key === 'GET /api/reviews') {
      const ws = u.searchParams.get('workspace');
      return json({ workspace: ws, key: '', round: 0, rounds: [], edited: [], comments: ws === MW.REWORD ? Array.from({ length: 8 }, (_, i) => draft(i)) : [] });
    }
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
    data.sessions = [...data.sessions, { id: MW.SID, agent: 'claude', cwd: '/home/me/src/api', state: 'idle', lastActive: ago(30), transcript: { title: 'Trace the slow export' } }];
    return json(data);
  };
})();
