'use strict';
// commentsstub.js: the routes of the Comments chip's test over roundsstub.js's server, for
// comments.html: GET /api/changes answers four changed files of ACME-12's space, api/store.go with
// two open comments (a draft on line 7, a sent one on line 40), api/backoff.go whose only comment
// is resolved, api/util.go with none and web/app.js, which only a GitHub thread is on; GET
// /api/reviews answers that review, with no rounds; GET /api/file and /api/file/base the files;
// GET /api/prs/workspace the space's PR and GET /api/prs/feedback its thread on web/app.js and a
// resolved one on api/util.go. Anything else goes to roundsstub.js's server.
(() => {
  const { SPACE } = ROUNDS, inner = window.fetch, now = Date.now(), iso = t => new Date(t).toISOString();
  const lines = n => Array.from({ length: n }, (_, i) => `// line ${i + 1}`).join('\n') + '\n';
  const FILES = { 'api/store.go': lines(50), 'api/backoff.go': lines(5), 'api/util.go': lines(5), 'web/app.js': lines(12) };
  const file = rel => ({ path: SPACE + '/' + rel, rel, status: 'M', repo: rel.split('/')[0], changes: [{ kind: 'mod', start: 0, end: 0, id: rel, old: ['// old'], oldStart: 0 }] });
  const comment = (id, rel, start, extra) => ({ id, file: rel, side: 'new', start, end: start, anchor: `// line ${start}`, body: `comment ${id}`, status: 'submitted', round: 1,
    created: iso(now - 3600e3), updated: iso(now - 3600e3), ...extra });
  window.REVIEW = {
    workspace: SPACE, key: 'ACME-12', round: 2, edited: [], committed: [], rounds: [],
    comments: [
      comment('s40', 'api/store.go', 40, { body: 'This loop never backs off.' }),
      comment('s7', 'api/store.go', 7, { status: 'draft', round: 0, body: 'Name this better.' }),
      comment('b1', 'api/backoff.go', 2, { status: 'resolved', body: 'Done already.' }),
      { id: 'd1', kind: 'doc', doc: { key: 'ACME-12', name: 'ACME-12-plan.md', role: 'plan', heading: 'Approach' }, file: '', side: '', start: 5, end: 6, anchor: '', body: 'Say why.', status: 'draft', round: 0, created: iso(now), updated: iso(now) },
    ],
  };
  const PR = 'https://github.com/acme/web/pull/7';
  const thread = (id, rel, line, extra) => ({ id, kind: 'thread', url: `${PR}#discussion_${id}`, author: 'dana', at: iso(now - 7200e3), body: `thread ${id}`, resolved: false, outdated: false, side: 'new',
    pr: PR, path: rel.split('/').slice(1).join('/'), rel, file: SPACE + '/' + rel, line, hunk: '', ...extra });
  window.COMMENTS = {
    SPACE, PR,
    feedback: { workspace: SPACE, prs: [{ url: PR, repo: 'acme/web', number: 7, title: 'ACME-12: Retry the uploads', state: 'OPEN', draft: false, checkout: SPACE + '/web', fetchedAt: iso(now),
      items: [thread('PRRT_app', 'web/app.js', 9, { body: 'Use the shared client here.' }), thread('PRRT_util', 'api/util.go', 2, { resolved: true })] }] },
  };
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
    'GET /api/prs/workspace': () => ({ workspace: SPACE, kind: 'ticket', key: 'ACME-12', session: '', prs: [PR] }),
    'GET /api/prs/feedback': () => COMMENTS.feedback,
    'GET /api/prs': () => [],
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname, route = ROUTES[key];
    if (!route) return inner(url, opts);
    CALLS.push(key + u.search);
    const r = route(u.searchParams);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
