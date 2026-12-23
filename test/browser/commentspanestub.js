'use strict';
// commentspanestub.js: the routes of the Comments pane's test over roundsstub.js's server, for
// commentspane.html: ACME-12's space with five drafts (two that need you, two straightforward, one
// FYI nit left out, one edited by you) and round 1 queued; the update, submit and unqueue routes
// change REVIEW as the server would. POSTS logs the bodies. Anything else goes to roundsstub.js.
(() => {
  const { SPACE } = ROUNDS, inner = window.fetch, now = Date.now(), iso = t => new Date(t).toISOString();
  const lines = n => Array.from({ length: n }, (_, i) => `// line ${i + 1}`).join('\n') + '\n';
  const FILES = { 'api/store.go': lines(50), 'api/backoff.go': lines(30), 'web/app.js': lines(12) };
  const file = rel => ({ path: SPACE + '/' + rel, rel, status: 'M', repo: rel.split('/')[0], changes: [{ kind: 'mod', start: 0, end: 0, id: rel, old: ['// old'], oldStart: 0 }] });
  const draft = (id, rel, start, extra) => ({ id, file: rel, side: 'new', start, end: start, anchor: `// line ${start}`, body: `comment ${id}`, status: 'draft', round: 0,
    created: iso(now - 3600e3), updated: iso(now - 3600e3), ...extra });
  window.REVIEW = {
    workspace: SPACE, key: 'ACME-12', round: 2, edited: [], committed: [],
    rounds: [{ n: 1, verdict: 'changes', submitted: iso(now - 600e3), queuedAt: iso(now - 600e3), comments: ['q1', 's1'], feedback: '' }],
    comments: [
      draft('a', 'api/store.go', 7, { triage: 'you', severity: 'blocking', body: 'Refused sign-in reads failed, not cancelled' }),
      draft('b', 'api/backoff.go', 20, { author: 'reviewer', body: 'bot Q: why not a ticker?' }),
      draft('c', 'web/app.js', 3, { triage: 'agent', severity: 'point', body: 'Wrap the error with the account ID kept', original: 'Wrap the error', author: 'reviewer' }),
      draft('d', 'api/store.go', 12, { triage: 'agent', body: 'Name the retry budget' }),
      draft('e', 'api/backoff.go', 2, { author: 'reviewer', severity: 'nit', triage: 'fyi', out: true, body: 'bot nit: pre-existing focus bug' }),
      draft('q1', 'api/store.go', 30, { status: 'submitted', round: 1, body: 'Queued one' }),
      draft('s1', 'api/store.go', 44, { status: 'submitted', round: 1, body: 'Why a budget per account?', resolution: { did: 'It is per account so one account cannot use it all. Keep it?' } }),
    ],
  };
  window.POSTS = [];
  const byId = id => REVIEW.comments.find(c => c.id === id);
  const ROUTES = {
    'GET /api/changes': () => ({ base: 'origin/main', files: Object.keys(FILES).map(file), deleted: [],
      repos: [{ path: 'api', base: 'origin/main', branch: 'me/ACME-12', dirty: false }, { path: 'web', base: 'origin/main', branch: 'me/ACME-12', dirty: false }] }),
    'GET /api/file': q => {
      const rel = q.get('path').slice(SPACE.length + 1), content = FILES[rel];
      return content === undefined ? [404, { error: 'no such file' }] : { path: q.get('path'), content, writable: true, size: content.length, mtime: iso(now) };
    },
    'GET /api/file/base': q => {
      const rel = q.get('path').slice(SPACE.length + 1), content = FILES[rel] === undefined ? '' : FILES[rel].replace('// line 1\n', '// old\n');
      return { path: q.get('path'), rel, repo: rel.split('/')[0], exists: true, content, commit: 'b'.repeat(40), short: 'b'.repeat(8), label: 'origin/main', size: content.length };
    },
    'GET /api/prs/workspace': () => ({ workspace: SPACE, kind: 'ticket', key: 'ACME-12', session: '', prs: [] }),
    'GET /api/prs': () => [],
    'POST /api/reviews/comments/update': b => {
      const c = byId(b.id);
      if (!c) return [404, { error: 'unknown comment' }];
      for (const k of ['out', 'triage', 'seen']) if (k in b) c[k] = b[k];
      if (b.restore && c.original) { c.body = c.original; delete c.original; }
      if (b.status === 'open') c.status = 'draft';
      if (b.status === 'resolved') c.status = 'resolved';
      c.updated = iso(Date.now());
      return c;
    },
    'POST /api/reviews/comments': b => {
      const c = draft('n' + (REVIEW.comments.length + 1), b.file, b.start, { body: b.body, anchor: b.anchor, ...(b.replyTo ? { replyTo: b.replyTo } : {}) });
      REVIEW.comments.push(c);
      return c;
    },
    'POST /api/reviews/comments/delete': b => { REVIEW.comments = REVIEW.comments.filter(c => c.id !== b.id); return { ok: true }; },
    'POST /api/reviews/submit': () => ({ ok: true, round: 2, delivered: 'typed', session: 'ACME-12-claude', prompt: 'Address round 2' }),
    'POST /api/reviews/rounds/unqueue': b => {
      REVIEW.rounds = REVIEW.rounds.filter(r => r.n !== b.round);
      for (const c of REVIEW.comments) if (c.round === b.round) Object.assign(c, { round: 0, status: 'draft' });
      return { n: b.round };
    },
    'POST /api/reviews/rounds/cancel': () => ({ ok: true }),
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname, route = ROUTES[key];
    if (!route) return inner(url, opts);
    CALLS.push(key + u.search);
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (body) POSTS.push([key, body]);
    const r = route(body || u.searchParams);
    // SUBMIT_HOLD (a promise) holds the submit's answer back, as a slow server would
    if (key === 'POST /api/reviews/submit' && window.SUBMIT_HOLD) await window.SUBMIT_HOLD;
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
