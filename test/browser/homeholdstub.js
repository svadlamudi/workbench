'use strict';
// homeholdstub.js: homestub.js's world on a server that answers every GET /api/ HOLD_MS late (W67-4 on
// a slow server): the scheduler (netsched.js, which wraps this fetch) keeps the reads past its limits
// queued while the first ones are held. One more workspace, review-api-41, a review space of acme/api
// #41 (GET /api/askspaces), its PR asking for your review on the board's answer (GET /api/prs/reviews,
// nothing more to read in /extra), its watcher idle (GET /api/askspaces/watch). An aborted call
// rejects at once, as a real fetch's does. The page was left on Home, or with HOLD_AWAY on ACME-12.
(() => {
  const HOLD_MS = window.HOLD_MS = 4000;
  const RV = OV.SPACES + '/review-api-41', PR = 'https://github.com/acme/api/pull/41';
  window.RV = RV;
  PROJECTS.push({ id: 'review-api-41', name: 'review-api-41', path: RV, auto: true });
  localStorage.setItem('cb.ws.open', JSON.stringify([...JSON.parse(localStorage.getItem('cb.ws.open')), { path: RV }]));
  // a reload of a page left on Home: Home shows from the start of the boot (HOLD_AWAY: on ACME-12's tab)
  if (!window.HOLD_AWAY) {
    localStorage.setItem('cb.ws.active', JSON.stringify('#dashboard'));
    localStorage.setItem('cb.shell.lastTab', JSON.stringify('home'));
  }

  const iso = t => new Date(t).toISOString();
  const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const ROUTES = {
    'GET /api/askspaces': () => [{ kind: 'review', key: '', title: 'Rate limit the export', path: RV, project: 'review-api-41',
      prs: [{ url: PR, repo: 'acme/api', number: 41, title: 'Rate limit the export', dir: 'api-41', head: 'c'.repeat(40), author: 'rev-b' }] }],
    'GET /api/askspaces/watch': () => ({ spaces: {}, autoCleanup: false }),
    'GET /api/prs/reviews': () => ({ me: 'me', myTeam: '', teams: [], fetched: iso(Date.now()), stale: false, error: '', jira: '', prs: [
      { url: PR, repo: 'acme/api', number: 41, title: 'Rate limit the export', author: 'rev-b', authorBot: false, created: iso(Date.now() - 864e5), updated: iso(Date.now() - 36e5),
        draft: false, head: 'rev-b/rate-limit', base: 'main', ci: 'pass', decision: 'REVIEW_REQUIRED', labels: [], key: '', requested: true, mine: false, myReview: '' }] }),
    'GET /api/prs/reviews/extra': () => ({ prs: [] }),
  };

  const served = window.fetch;
  const late = signal => new Promise((resolve, reject) => {
    const t = setTimeout(resolve, HOLD_MS);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('The operation was aborted.', 'AbortError')); });
  });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname;
    if (key.startsWith('GET /api/')) await late(opts.signal);
    return ROUTES[key] ? json(ROUTES[key]()) : served(url, opts);
  };
})();
