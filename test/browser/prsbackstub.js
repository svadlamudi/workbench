'use strict';
// prsbackstub.js: the routes of prs-back's test over roundsstub.js's server, for prsback.html:
// ACME-12's space, a ticket's, with no PRs listed at first (PRSB.prs) and none found on GitHub
// (PRSB.found, which a search, find=1, lists); GET /api/prs answers PRSB.status's rows of the PRs
// named; GET /api/prs/feedback api#41's feedback (a thread open on api/store.go that round 1 sent,
// one resolved, one open that no round sent, a review summary, one of yours and a bot's report);
// POST /api/github/pr/thread/reply and /resolve write to it as GitHub would; POST
// /api/reviews/pr-feedback queues round 2 with the ids sent. REVIEW is the review: one comment of
// ours in round 1 and a draft. POSTS logs the bodies; anything else goes to roundsstub.js.
(() => {
  const { SPACE } = ROUNDS, inner = window.fetch, now = Date.now(), iso = t => new Date(t).toISOString();
  const lines = n => Array.from({ length: n }, (_, i) => `// line ${i + 1}`).join('\n') + '\n';
  const FILES = { 'api/store.go': lines(50), 'web/app.js': lines(12) };
  const file = rel => ({ path: SPACE + '/' + rel, rel, status: 'M', repo: rel.split('/')[0], changes: [{ kind: 'mod', start: 0, end: 0, id: rel, old: ['// old'], oldStart: 0 }] });
  const ours = (id, rel, start, extra) => ({ id, file: rel, side: 'new', start, end: start, anchor: `// line ${start}`, body: `comment ${id}`, status: 'submitted', round: 1,
    created: iso(now - 3600e3), updated: iso(now - 3600e3), ...extra });
  const API = 'https://github.com/acme/api/pull/41', WEB = 'https://github.com/acme/web/pull/58';
  window.REVIEW = {
    workspace: SPACE, key: 'ACME-12', round: 2, edited: [], committed: [],
    rounds: [{ n: 1, verdict: 'changes', submitted: iso(now - 600e3), delivered: 'typed', deliveredAt: iso(now - 590e3), comments: ['o1'], prFeedback: ['T1'], feedback: '' }],
    comments: [ours('o1', 'api/store.go', 30, { body: 'Name the retry budget' }), ours('d1', 'web/app.js', 3, { status: 'draft', round: 0, body: 'Wrap the error' })],
  };
  const thread = (id, rel, line, extra) => ({ id, kind: 'thread', url: `${API}#discussion_${id}`, author: 'dana', at: iso(now - 7200e3), body: `thread ${id}`, resolved: false, outdated: false, side: 'new',
    path: rel.split('/').slice(1).join('/'), rel, file: SPACE + '/' + rel, line, hunk: '', replies: [], ...extra });
  const row = (url, extra) => ({ url, repo: url.includes('/api/') ? 'acme/api' : 'acme/web', number: +url.split('/').pop(), title: 'ACME-12: Retry the uploads', state: 'OPEN', draft: false, author: 'jo',
    reviewDecision: 'REVIEW_REQUIRED', reviewers: [], reviewRequested: [], checks: 'green', failing: [], mergeable: 'MERGEABLE', mergeState: 'CLEAN', threads: { unresolved: 0, total: 0 },
    additions: 10, deletions: 2, updatedAt: iso(now - 600e3), fetchedAt: iso(now), ...extra });
  window.PRSB = {
    SPACE, API, WEB, prs: [], found: [],
    status: { [API]: row(API, { checks: 'red', failing: [{ name: 'test', url: 'https://github.com/acme/api/actions/runs/1' }] }), [WEB]: row(WEB, { reviewDecision: 'CHANGES_REQUESTED' }) },
    items: [
      thread('T1', 'api/store.go', 12, { body: 'Close the file before you return', replies: [{ author: 'jo', mine: true, at: iso(now - 3600e3), body: 'Will do', url: `${API}#discussion_T1r` }] }),
      thread('T2', 'api/store.go', 20, { author: 'sam', body: 'Name it rows', resolved: true }),
      thread('T3', 'api/store.go', 40, { body: 'Stream the export, do not buffer it' }),
      { id: 'R1', kind: 'review', url: `${API}#pullrequestreview-1`, author: 'dana', at: iso(now - 7000e3), body: 'A few things before this goes in', state: 'CHANGES_REQUESTED', resolved: false },
      thread('M1', 'api/store.go', 5, { author: 'jo', mine: true, body: 'mine' }),
      { id: 'B1', kind: 'comment', url: `${API}#issuecomment-9`, author: 'ci-bot', bot: true, at: iso(now - 6000e3), body: 'Coverage 80%', resolved: false },
    ],
  };
  const feedback = () => ({ workspace: SPACE, kind: 'ticket', key: 'ACME-12', fetchedAt: iso(Date.now()), rate: { cost: 1, remaining: 4990, resetAt: iso(now + 3600e3), low: false },
    prs: PRSB.prs.map(url => ({ url, repo: url.includes('/api/') ? 'acme/api' : 'acme/web', number: +url.split('/').pop(), title: 'ACME-12: Retry the uploads', state: 'OPEN', draft: false,
      checkout: SPACE + (url.includes('/api/') ? '/api' : '/web'), fetchedAt: iso(Date.now()), items: url === API ? PRSB.items : [] })) });
  window.POSTS = [];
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
    'GET /api/prs/workspace': q => {
      if (q.get('find') === '1') PRSB.prs = [...new Set([...PRSB.prs, ...PRSB.found])];
      return { workspace: SPACE, kind: 'ticket', key: 'ACME-12', title: 'Retry the uploads', session: '', prs: PRSB.prs, heads: {}, recorded: [] };
    },
    'GET /api/prs': q => q.getAll('url').map(u => PRSB.status[u]).filter(Boolean),
    'GET /api/prs/feedback': () => feedback(),
    'POST /api/github/pr/thread/reply': b => {
      const it = PRSB.items.find(x => x.id === b.thread);
      if (!it) return [404, { error: 'no such thread' }];
      it.replies = [...(it.replies || []), { author: 'jo', mine: true, at: iso(Date.now()), body: b.body, url: `${API}#discussion_${it.id}r2` }];
      return { ok: true };
    },
    'POST /api/github/pr/thread/resolve': b => {
      const it = PRSB.items.find(x => x.id === b.thread);
      if (!it) return [404, { error: 'no such thread' }];
      it.resolved = !!b.resolved;
      return { ok: true };
    },
    'POST /api/reviews/pr-feedback': b => {
      const ids = b.ids || PRSB.items.filter(x => !x.resolved && !x.mine && !x.bot).map(x => x.id);
      REVIEW.rounds.push({ n: 2, verdict: 'changes', submitted: iso(Date.now()), delivered: 'typed', deliveredAt: iso(Date.now()), comments: [], prFeedback: ids, feedback: '' });
      REVIEW.round = 3;
      return { ok: true, round: 2, delivered: 'typed', session: 'ACME-12-claude', prompt: 'Address round 2', items: ids.length, skipped: [] };
    },
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname, route = ROUTES[key];
    if (!route) return inner(url, opts);
    CALLS.push(key + u.search);
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (body) POSTS.push([key, body]);
    const r = route(body || u.searchParams);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
