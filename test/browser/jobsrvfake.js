'use strict';
// jobsrvfake.js: the jobs of jobsrvstub.js beside the activity fake's holds, undos and notes
// (notifyfake.js, activityfake.js), for a page that has both (publish.html: a post is a job, its
// failures CB.notify's), loaded after activityfake.js. The list is both stores' records, newest first,
// at the sum of their revisions (each only grows, so the sum does); an action on a job (retry, stop)
// goes to JOBSRV (the page's JOBS_ACTIVITY where it has one), seen and forget to both, everything
// else to the fake.
(() => {
  const inner = window.fetch;
  // jobs is the page's own way to JOBSRV where it has one (JOBS_ACTIVITY: a Retry that runs again)
  const jobs = (path, opts) => (window.JOBS_ACTIVITY || JOBSRV.activity)(path, opts);
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || String(input);
    if (!/\/api\/activity(?:[/?]|$)/.test(url)) return inner(input, init);
    const u = new URL(url, location.href), method = String(init.method || 'GET').toUpperCase();
    if (method === 'GET' && u.pathname === '/api/activity') {
      const f = FAKE.list(), j = await (await jobs('/api/activity')).json(), rev = f.rev + j.rev;
      if (u.searchParams.get('rev') === String(rev)) return new Response(null, { status: 304 });
      return json(200, { rev, now: f.now, records: [...f.records, ...j.records].sort((a, b) => b.at - a.at) });
    }
    const m = /^\/api\/activity\/([^/]+)\/(retry|stop)$/.exec(u.pathname);
    if (m && JOBSRV.rec(decodeURIComponent(m[1]))) return jobs(u.pathname, init);
    if (method === 'POST' && ['/api/activity/seen', '/api/activity/forget'].includes(u.pathname)) await jobs(u.pathname, init);
    return inner(input, init);
  };
})();
