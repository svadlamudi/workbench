'use strict';
// busyfitstub.js: what busyfit.html adds over overviewstub.js's, setupstub.js's, audflowsstub.js's
// and segradiosstub.js's server: Add PRs' reads, a Slack message (SLINK) with one pull request and
// GitHub's row for it, and the writes of Add & start review (the looking reaction, the review space)
// held in HELD, [route, answer] each, until a case answers them; WRITES logs those routes, and the add
// Add PRs hands the server (POST /api/reviews/adds), answered as begun: 202 with its job's record.
(() => {
  const inner = window.fetch;
  window.HELD = [];
  window.WRITES = [];
  window.SLINK = 'https://acme.slack.com/archives/C0123ABCD/p1700000000123456';
  const PR = 'https://github.com/acme/lib/pull/5', PR2 = 'https://github.com/acme/lib/pull/6';
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
  const row = (url, n) => ({ url, repo: 'acme/lib', number: n, title: `Widget lib ${n}`, author: 'carol', created: new Date().toISOString(), updated: new Date().toISOString(), state: 'OPEN', additions: 1, deletions: 1 });
  const HOLD = new Set(['POST /api/reviews/slack/react', 'POST /api/askspaces']);
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase(), key = method + ' ' + u.pathname;
    if (key === 'POST /api/reviews/slack') return json({ link: SLINK, channel: 'C0123ABCD', ts: '1700000000.123456', text: '[NEW-9]: From chat\nLib: ' + PR, prs: [PR], react: true });
    if (key === 'GET /api/prs/reviews/extra') return json({ prs: [row(PR, 5), row(PR2, 6)], error: '' });
    if (key === 'GET /api/prs/reviews') return json({ prs: [], error: '' });
    if (key === 'GET /api/askspaces') return json([]);
    if (key === 'GET /api/reviews/adds') return json({ adds: [] });
    if (key === 'POST /api/reviews/adds') {
      WRITES.push(key);
      const id = 'add' + WRITES.length, record = 'j' + WRITES.length;
      const job = { id: record, kind: 'job', state: 'running', key: 'NEW-9', text: 'Adding and starting 1 PR', at: Date.now(), changed: Date.now(), ended: 0, seen: false, can: { stop: true },
        job: { name: 'review.add', step: 'reading NEW-9 from GitHub', n: 0, of: 0, usually: 60000, parts: [] } };
      return json({ id, record, at: new Date().toISOString(), start: true, run: true, cards: [], joined: [], job }, 202);
    }
    if (HOLD.has(key)) {
      WRITES.push(key);
      await new Promise(r => HELD.push([key, r]));
      return json({ ok: true, kind: 'review', key: 'NEW-9', path: '/home/me/ws/review-new-9', new: true, prs: [{ url: PR }], results: [] });
    }
    return inner(url, opts);
  };
})();
