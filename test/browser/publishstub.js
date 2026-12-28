'use strict';
// publishstub.js: the server publish.html's app talks to (window.fetch): the review space
// review-proj-12 of PROJ-12 (PRs api#308 and web#44 by alex) open and shown. REVIEW is its review:
// two drafts on api, one on web, one outdated on api. GET /api/reviews/github plans api's second draft
// as folded (a page's GH_PLAN(), when it sets one, answers instead); GET /api/reviews/outdated suggests line 5 for the outdated one; POST
// /api/reviews/comments/move moves it; POST /api/reviews/github posts and answers ok (held while
// GH_HOLD is a promise, refused for a PR in GH_FAIL), the drafts posted marked resolved on GitHub; GET
// /api/reviews/rereview answers RE. GET /api/profile answers test/fixtures/profile.json; an unknown
// route 404s. CALLS logs the requests, POSTS their bodies.
(() => {
  try { localStorage.clear(); } catch { /* none */ }
  const SPACE = '/home/me/ws/review-proj-12';
  const API = 'https://github.com/acme/api/pull/308', WEB = 'https://github.com/acme/web/pull/44';
  window.PUBLISH = { SPACE, API, WEB };
  window.PROJECTS = [{ id: 'review-proj-12', name: 'review-proj-12', path: SPACE, auto: true }];
  localStorage.setItem('cb.ws.open', JSON.stringify([{ path: SPACE }]));
  localStorage.setItem('cb.ws.active', JSON.stringify(SPACE));
  localStorage.setItem('cb.project', JSON.stringify('review-proj-12'));
  document.documentElement.dataset.profile = 'fixture';
  for (const k of ['pushState', 'replaceState']) {
    const real = history[k].bind(history);
    history[k] = (...a) => { try { real(...a); } catch (err) { if (err.name !== 'SecurityError') throw err; } };
  }
  window.ERRORS = [];
  addEventListener('error', e => ERRORS.push(String((e.error && e.error.stack) || e.message)));
  addEventListener('unhandledrejection', e => ERRORS.push(String((e.reason && e.reason.stack) || e.reason)));
  window.READY = false;
  document.addEventListener('cb:ready', () => { READY = true; });

  const iso = t => new Date(t).toISOString(), now = Date.now();
  const draft = (id, file, start, body, extra) => ({ id, file, side: 'new', start, end: start, anchor: 'x', body, status: 'draft', round: 0, created: iso(now), updated: iso(now), ...extra });
  window.MARK = { kind: 'review', key: 'PROJ-12', title: 'Full mailboxes', prs: [
    { url: API, repo: 'acme/api', number: 308, title: 'Report full mailboxes', dir: 'api-308', head: 'a'.repeat(40), author: 'alex' },
    { url: WEB, repo: 'acme/web', number: 44, title: 'Show full mailboxes', dir: 'web-44', head: 'b'.repeat(40), author: 'alex' }] };
  window.REVIEW = { workspace: SPACE, key: 'PROJ-12', round: 1, edited: [], committed: [], rounds: [], verdicts: { [WEB]: { event: 'comment', body: 'Copy reads well.', by: 'reviewer' } }, comments: [
    draft('d1', 'api-308/pkg/x.go', 12, 'Disagreeing reasons merge to unknown', { severity: 'blocking' }),
    draft('d2', 'api-308/README.md', 1, 'Say what full means.'),
    draft('d3', 'web-44/app.ts', 3, 'Q: who can unblock?'),
    draft('o1', 'api-308/pkg/x.go', 42, ['Held until the `reason` is set.', '', '#### Problem', 'A retry drops `reason` when the account is full.', '', '#### Why', 'The gate reads it after the retry.', '', '#### How', 'Keep it on the request.', '', '#### Suggestion', 'Copy it in `retry()`.'].join('\n'), { status: 'outdated' }),
  ] };
  window.RE = { workspace: SPACE, prs: [{ url: API, event: 'request_changes', head: 'a'.repeat(40), now: 'c'.repeat(40), state: 'open', pushed: true }, { url: WEB, event: 'comment', state: 'open' }],
    threads: [
      { id: 'd1', pr: API, body: 'Disagreeing reasons merge to unknown', severity: 'blocking', thread: 'T1', resolved: true, replies: [{ author: 'alex', body: 'merge keeps the account-side reason' }], myCheck: false },
      { id: 'd3', pr: WEB, body: 'Q: who can unblock?', thread: 'T3', resolved: false, replies: [{ author: 'alex', body: 'Yes, holding' }], myCheck: false },
    ] };
  window.POSTS = [];
  window.GONE = [];
  window.WATCHED = { spaces: {} };
  const ROUTES = {
    'GET /api/projects': () => PROJECTS,
    'GET /api/dashboard': () => ({ generatedAt: iso(now), tickets: [], sessions: [], epics: [], spaces: [], sessionBoard: {}, refreshEvery: 1800, refresh: { running: false, trigger: 'auto' } }),
    'GET /api/tree': () => [],
    'GET /api/status': () => ({ version: 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false }),
    'GET /api/changes': () => ({ files: [], deleted: [] }),
    'GET /api/askspaces': () => [{ ...MARK, path: SPACE, project: 'review-proj-12' }],
    'GET /api/askspaces/watch': () => WATCHED,
    'POST /api/askspaces/remove': () => window.REMOVE_PLAN || { path: SPACE, killed: [], sessions: [] },
    'POST /api/askspaces': b => ({ ...MARK, path: SPACE, new: false, results: b.urls.map(u => ({ name: u.split('/')[4] + '-' + u.split('/').pop(), outcome: 'updated' })) }),
    'GET /api/reviews': () => REVIEW,
    'GET /api/reviews/github': () => (window.GH_PLAN ? window.GH_PLAN() : { workspace: SPACE, key: 'PROJ-12', prs: [
      { url: API, repo: 'acme/api', number: 308, head: 'a'.repeat(40), own: false, inline: ['d1'], folded: ['d2'] },
      { url: WEB, repo: 'acme/web', number: 44, head: 'b'.repeat(40), own: false, inline: ['d3'], folded: [] }] }),
    'GET /api/reviews/outdated': () => ({ workspace: SPACE, moves: [{ id: 'o1', file: 'api-308/pkg/x.go', was: 42, line: 5, text: 'if r.Reason {' }] }),
    // a draft deleted is kept aside, so the Undo that writes it again (POST /api/reviews/comments, at
    // the same place with the same words) brings it back as it was
    'POST /api/reviews/comments/delete': b => { const i = REVIEW.comments.findIndex(x => x.id === b.id); if (i >= 0) GONE.push(REVIEW.comments.splice(i, 1)[0]); return { ok: true }; },
    'POST /api/reviews/comments': b => {
      const i = GONE.findIndex(c => c.file === b.file && c.start === b.start && c.body === b.body), c = i >= 0 ? GONE.splice(i, 1)[0] : draft('n' + (REVIEW.comments.length + 1), b.file, b.start, b.body);
      REVIEW.comments.push(c);
      return c;
    },
    'POST /api/reviews/comments/move': b => { const c = REVIEW.comments.find(x => x.id === b.id); c.status = 'draft'; c.start = c.end = b.line; c.updated = iso(Date.now()); return c; },
    // with job (round 4), a job on JOBSRV that ends as the server's does once GH_HOLD lets it go
    // (ghJob); GH_HOLD (a promise) holds the answer back; a PR in GH_FAIL is refused
    'POST /api/reviews/github': async b => {
      if (b.job) {
        const approve = !b.ids.length && b.reviews.every(r => r.event === 'approve' && !r.body);
        const res = JOBSRV.start(b, { name: 'review.post', key: 'PROJ-12', text: approve ? 'Approving on GitHub' : 'Posting reviews to GitHub', place: { view: 'workspace', ref: SPACE } });
        const { job } = await res.clone().json();
        ghJob(job.id, b);
        return res;
      }
      if (window.GH_HOLD) await window.GH_HOLD;
      const prOf = c => (c.file.startsWith('web') ? WEB : API);
      for (const c of REVIEW.comments) if (b.ids.includes(c.id) && !window.GH_FAIL.has(prOf(c))) { c.status = 'resolved'; c.github = prOf(c); }
      return { workspace: SPACE, results: b.reviews.map(r => (window.GH_FAIL.has(r.url) ? { url: r.url, ok: false, event: r.event, error: 'the pull request is locked' } : { url: r.url, ok: true, event: r.event, posted: 1, folded: 0, review_url: r.url + '#pullrequestreview-1' })) };
    },
    'GET /api/reviews/rereview': () => RE,
    // what the PRs changed since review 1: api#308 pushed (a… → c…), web#44 not
    'GET /api/reviews/rereview/changes': q => ({ from: +q.get('review'), to: 0, repos: [
      { repo: 'api-308', from: 'a'.repeat(40), to: 'c'.repeat(40), files: [{ path: 'pkg/x.go', rel: 'api-308/pkg/x.go', status: 'M', adds: 3, dels: 1 }], commits: [{ sha: 'c'.repeat(40), short: 'ccccccc', subject: 'Keep the reason on retry', at: iso(now) }] },
      { repo: 'web-44', from: 'b'.repeat(40), to: 'b'.repeat(40), files: [], commits: [] }] }),
    'POST /api/reviews/comments/update': b => { const c = REVIEW.comments.find(x => x.id === b.id); if ('out' in b) c.out = b.out; c.updated = iso(Date.now()); return c; },
    'POST /api/reviews/comments/checked': b => { const t = RE.threads.find(x => x.id === b.id); t.myCheck = b.checked; return { workspace: SPACE, checks: {} }; },
  };
  // ghJob runs a post's job as the server does: once GH_HOLD lets it go, each PR posted (a PR in
  // GH_FAIL refused), the drafts of those that went resolved, then its end in the server's words, with
  // Open PRs on an approval that went whole. GH_JOBS keeps each job's post, for Retry, which posts
  // again the PRs that did not go.
  window.GH_JOBS = new Map();
  const ref = url => url.split('/')[4] + '#' + url.split('/').pop();
  async function ghJob(id, b) {
    GH_JOBS.set(id, b);
    if (window.GH_HOLD) await window.GH_HOLD;
    const approve = !b.ids.length && b.reviews.every(r => r.event === 'approve' && !r.body);
    const prOf = c => (c.file.startsWith('web') ? WEB : API);
    for (const c of REVIEW.comments) if (b.ids.includes(c.id) && !GH_FAIL.has(prOf(c))) { c.status = 'resolved'; c.github = prOf(c); }
    const urls = [...new Set([...REVIEW.comments.filter(c => b.ids.includes(c.id)).map(prOf), ...b.reviews.map(r => r.url)])].sort((x, y) => (x === API ? -1 : y === API ? 1 : 0));
    const results = urls.map(u => { const ev = (b.reviews.find(r => r.url === u) || { event: 'comment' }).event; return GH_FAIL.has(u) ? { url: u, ok: false, event: ev, error: 'the pull request is locked' } : { url: u, ok: true, event: ev, posted: 1, folded: 0, review_url: u + '#pullrequestreview-1' }; });
    const went = results.filter(r => r.ok), bad = results.filter(r => !r.ok), w = approve ? ['Approved ', 'approved'] : ['Posted reviews on ', 'posted'];
    const result = { workspace: SPACE, results };
    const word = { approve: 'approved', request_changes: 'changes requested' };
    JOBSRV.rec(id).job.parts = results.map(r => ({ key: ref(r.url), state: r.ok ? 'done' : 'failed', text: r.ok ? word[r.event] || 'commented' : '', error: r.ok ? '' : r.error }));
    if (!bad.length) { JOBSRV.end(id, { text: w[0] + went.map(r => ref(r.url)).join(', '), result, go: approve ? { label: 'Open PRs', view: 'workspace', args: { path: SPACE, pane: 'prs' } } : null }); return; }
    const why = bad.map(r => `${ref(r.url)}: ${r.error}`), lead = `Not ${went.length ? 'all ' : ''}${w[1]}`;
    JOBSRV.end(id, { state: 'failed', text: results.length > 1 ? `${lead}: ${went.length} of ${results.length} ${w[1]} · ${why[0]}` : `${lead}: ${why[0]}`, also: why.slice(1).join('; '), result });
  }

  const readFile = rel => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', new URL(rel, document.baseURI).href);
    x.onload = () => resolve(x.responseText);
    x.onerror = () => reject(new Error('cannot read ' + rel));
    x.send();
  });
  const answer = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.CALLS = [];
  window.GH_FAIL = new Set();
  window.GH_HOLD = null;
  // JOBS_ACTIVITY is the jobs' /api/activity (JOBSRV), a post's Retry posting again the PRs that did
  // not go; jobsrvfake.js sends the jobs' requests here, beside the activity fake's
  window.JOBS_ACTIVITY = async (path, opts = {}) => {
    const u = new URL(path, 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase();
    if (method === 'POST') POSTS.push([u.pathname, opts.body ? JSON.parse(opts.body) : null]);
    const m = /^\/api\/activity\/([^/]+)\/retry$/.exec(u.pathname), was = m && JOBSRV.rec(m[1]), last = was && was.job.result;
    const res = await JOBSRV.activity(path, opts);
    // Retry of a post: the PRs that did not go, again
    if (m && res.status === 202 && GH_JOBS.has(m[1])) {
      const b = GH_JOBS.get(m[1]);
      const failed = new Set((last || { results: b.reviews.map(r => ({ url: r.url })) }).results.filter(r => !r.ok).map(r => r.url));
      const prOf = c => (c.file.startsWith('web') ? WEB : API);
      ghJob(m[1], { ...b, ids: b.ids.filter(id => failed.has(prOf(REVIEW.comments.find(c => c.id === id)))), reviews: b.reviews.filter(r => failed.has(r.url)) });
    }
    return res;
  };
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    CALLS.push(key + u.search);
    if (key === 'GET /api/profile') return answer(await readFile('../test/fixtures/profile.json'));
    if (u.pathname.startsWith('/api/activity')) return JOBS_ACTIVITY(u.pathname + u.search, opts);
    const route = ROUTES[key];
    if (!route) return new Response('404 page not found', { status: 404 });
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (method === 'POST') POSTS.push([u.pathname, body]);
    const v = await route(method === 'POST' ? body : u.searchParams);
    return v instanceof Response ? v : answer(v);
  };
})();
