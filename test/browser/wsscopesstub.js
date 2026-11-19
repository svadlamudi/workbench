'use strict';
// wsscopesstub.js: what wsscopes.html adds to overviewstub.js's server and state: three review spaces
// with a tab each after the four workspaces, and GET /api/askspaces listing them. review-proj-7's
// PRs are two of ana-dev's (Ana Lee) and one of bo-dev's, so it goes under Ana Lee; review-proj-9's
// one is bo-dev's, who has no name on GitHub; review-abc-3's PR names no author (a space made before
// Workbench kept them).
(() => {
  const { SPACES } = OV;
  const R = { p7: SPACES + '/review-proj-7', p9: SPACES + '/review-proj-9', a3: SPACES + '/review-abc-3' };
  OV.R = R;
  const pr = (repo, number, author, authorName) => ({ url: `https://github.com/acme/${repo}/pull/${number}`, repo: 'acme/' + repo, number, title: `Change ${number}`, state: 'OPEN',
    base: 'origin/main', dir: `${repo}-${number}`, head: 'a'.repeat(40), ...(author ? { author } : {}), ...(authorName ? { authorName } : {}) });
  const MARKS = [
    { path: R.p7, project: 'review-proj-7', kind: 'review', key: 'PROJ-7', title: 'Sync fixes', prs: [pr('api', 71, 'ana-dev', 'Ana Lee'), pr('web', 72, 'bo-dev'), pr('api', 73, 'ana-dev', 'Ana Lee')], trees: [], created: '2026-11-18T10:00:00Z' },
    { path: R.p9, project: 'review-proj-9', kind: 'review', key: 'PROJ-9', title: 'Retry the uploads', prs: [pr('api', 91, 'bo-dev')], trees: [], created: '2026-11-18T10:00:00Z' },
    { path: R.a3, project: 'review-abc-3', kind: 'review', key: 'ABC-3', title: 'Older review', prs: [pr('web', 31)], trees: [], created: '2026-11-01T10:00:00Z' },
  ];
  for (const m of MARKS) PROJECTS.push({ id: m.project, name: m.project, path: m.path, auto: true });
  const open = JSON.parse(localStorage.getItem('cb.ws.open'));
  localStorage.setItem('cb.ws.open', JSON.stringify([...open, ...MARKS.map(m => ({ path: m.path }))]));
  localStorage.setItem('cb.ws.nav', JSON.stringify('tree'));

  const served = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    if (String(opts.method || 'GET').toUpperCase() === 'GET' && u.pathname === '/api/askspaces') {
      CALLS.push('GET /api/askspaces');
      return new Response(JSON.stringify(MARKS), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return served(url, opts);
  };
})();
