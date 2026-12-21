'use strict';
// rereviewstub.js: over publishstub.js's server, for rereview.html: the review space review-proj-12
// published, nine threads on GitHub (the reviewer's findings as the agent words them, "sAI:" on a
// line of their own over their sections; a nit and a question in one line) each with the author's
// answer; the board's read says alex pushed api#308 since your review. GET /api/dashboard answers SESSIONS as its sessions; POST /api/askspaces/review/run answers
// RUN.name, held in RUN.held (an array) until a case answers it; POST /api/askspaces answers 409 "is
// being made, refreshed or removed" while BUSY is set. Every other route is publishstub.js's.
(() => {
  const { SPACE, API, WEB } = PUBLISH, iso = t => new Date(t).toISOString(), now = Date.now();
  const finding = (problem, extra = '') => `sAI:${extra}\n\n#### Perceived Problem\n${problem}\n\n#### Why\nA caller sees the wrong state.\n\n#### How\nTwo writes race.\n\n#### Suggestion\nShould we lock it?`;
  const BODIES = [
    finding('Believe the retry drops the reason it was given.'),
    finding('Think the counter resets on every read.', ' Blocking'),
    finding('Believe the cache keeps a closed mailbox open.'),
    'sAI nit: name it fullAt, as the other fields are.',
    finding('Think the export skips the last page.'),
    'sAI Q: who can unblock a held mailbox?',
    finding('Believe the limit is read before it is set.'),
    finding('Think a full mailbox never says why.'),
    '```suggestion\nreturn nil\n```',
  ];
  const ids = BODIES.map((_, i) => 'p' + (i + 1));
  window.REREVIEW = { ids, BODIES };
  REVIEW.comments = BODIES.map((body, i) => ({ id: ids[i], file: (i % 2 ? 'web-44/app.ts' : 'api-308/pkg/x.go'), side: 'new', start: 10 + i, end: 10 + i, anchor: 'x', body,
    status: 'resolved', round: 0, created: iso(now), updated: iso(now), github: { url: (i % 2 ? WEB : API) + '#c' + i } }));
  RE.threads = BODIES.map((body, i) => ({ id: ids[i], pr: i % 2 ? WEB : API, body, severity: i === 1 ? 'blocking' : '', thread: 'T' + i, resolved: false,
    replies: [{ author: 'alex', body: `Fixed in the last push, case ${i + 1}: the reason is kept on retry now, and the counter is read once per call, as you asked in the first review.` }], myCheck: false }));
  window.SESSIONS = [];
  window.RUN = { name: 'review-proj-12-2', held: null };
  window.BUSY = false;
  const inner = window.fetch;
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname;
    if (key === 'GET /api/dashboard') {
      const r = await inner(url, opts), d = await r.json();
      return answer({ ...d, sessions: SESSIONS });
    }
    // the board's read: alex pushed api#308 since your review asked for changes
    if (key === 'GET /api/prs/reviews') return answer({ fetched: iso(Date.now()), prs: [
      { url: API, repo: 'acme/api', number: 308, title: 'Report full mailboxes', author: 'alex', state: 'open', myReview: 'CHANGES_REQUESTED', pushedSinceMyReview: true },
      { url: WEB, repo: 'acme/web', number: 44, title: 'Show full mailboxes', author: 'alex', state: 'open', myReview: 'COMMENTED' }], merged: [] });
    if (key === 'POST /api/askspaces/review/run') {
      POSTS.push([u.pathname, JSON.parse(opts.body)]);
      if (RUN.held) await new Promise(r => RUN.held.push(r));
      return answer({ name: RUN.name });
    }
    if (key === 'POST /api/askspaces' && BUSY) {
      POSTS.push([u.pathname, JSON.parse(opts.body)]);
      return answer({ error: 'review-proj-12 is being made, refreshed or removed' }, 409);
    }
    return inner(url, opts);
  };
})();
