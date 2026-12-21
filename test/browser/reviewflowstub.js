'use strict';
// reviewflowstub.js: the routes of the reviewer flow's test over roundsstub.js's server, for
// reviewflow.html: GET /api/prs/reviews answers two PRs of PROJ-12 by alex asking your review (api
// failing CI), GET /api/askspaces no space yet. Anything else goes to roundsstub.js.
(() => {
  const inner = window.fetch;
  const pr = (repo, number, extra) => ({ url: `https://github.com/acme/${repo}/pull/${number}`, repo: `acme/${repo}`, number, title: `PROJ-12: ${repo} change`, author: 'alex', authorBot: false,
    created: '2026-12-10T09:00:00Z', updated: '2026-12-16T12:00:00Z', additions: 58, deletions: 8, files: 3, draft: false, ci: 'pass', decision: 'REVIEW_REQUIRED', key: 'PROJ-12',
    ticket: { summary: 'Full mailboxes fail apart', status: 'In Review' }, team: { id: 'team-red', name: 'Team Red' }, requested: true, mine: false, myReview: '', myReviewAt: '',
    pushedSinceMyReview: false, participating: false, section: 'needs', ...extra });
  window.FLOW = {
    answer: { me: 'me', myTeam: { id: 'team-red', name: 'Team Red' }, teams: [{ id: 'team-red', name: 'Team Red' }], fetched: '2026-12-17T08:00:00Z', stale: false, error: '', jira: true,
      prs: [pr('api', 308, { ci: 'fail' }), pr('web', 44, { additions: 10, deletions: 2 })], merged: [] },
    answers: [],
  };
  const ROUTES = {
    'GET /api/prs/reviews': () => FLOW.answer,
    'GET /api/askspaces': () => [],
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname, route = ROUTES[key];
    if (!route) return inner(url, opts);
    CALLS.push(key + u.search);
    if (key === 'GET /api/prs/reviews') {
      // under an ETag naming the answer, 304 with no body to a read naming that tag, as the server
      // answers; FLOW.answers lists the statuses
      const text = JSON.stringify(route(u.searchParams));
      let sum = 0;
      for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) >>> 0;
      const tag = `"${sum.toString(16)}"`, named = new Headers(opts.headers || {}).get('If-None-Match') === tag;
      FLOW.answers.push(named ? 304 : 200);
      return named ? new Response(null, { status: 304, headers: { ETag: tag } }) : new Response(text, { status: 200, headers: { 'Content-Type': 'application/json', ETag: tag } });
    }
    return answer(route(u.searchParams));
  };
})();
