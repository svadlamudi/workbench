'use strict';
// b3editorstub.js: the routes of the editor flows' test over roundsstub.js's server, for
// b3editor.html: GET /api/changes answers api/long.go, a new file of 120 lines, and api/store.go,
// modified, with two outdated comments (one answered by the agent, its text Markdown); GET /api/tree
// answers three repo folders with long names on one long branch, and api's two files; GET /api/file
// and /api/file/base the files; two pictures and a binary are answered as no text, a picture's
// bytes coming from a data URL in place of GET /api/raw; ten more Go files fill a tab strip. Anything else goes to roundsstub.js's server.
(() => {
  const { SPACE } = ROUNDS, inner = window.fetch, now = Date.now(), iso = t => new Date(t).toISOString();
  const lines = n => Array.from({ length: n }, (_, i) => `// line ${i + 1}`).join('\n') + '\n';
  const FILES = { 'api/long.go': lines(120), 'api/store.go': lines(40), ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`api/handler_number_${i + 1}.go`, lines(3)])) };
  // the files that are no text, as GET /api/file answers them, and a 40x24 picture GET /api/raw would serve
  const BINARY = { 'api/shot.png': 79316, 'api/shot2.png': 1200, 'api/data.bin': 2048 };
  const PNG = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="24"><rect width="40" height="24" fill="#888"/></svg>');
  addEventListener('DOMContentLoaded', () => { editorutil.rawURL = () => PNG; });
  const BRANCH = 'someone/ACME-12-retry-the-export-uploads';
  localStorage.setItem('cb.leftTool', JSON.stringify('files'));
  window.B3 = { SPACE, BRANCH, repos: ['shared-libraries', 'billing-frontend', 'orders-gateway'] };
  const comment = (id, start, extra) => ({ id, file: 'api/store.go', side: 'new', start, end: start, anchor: 'gone', body: `comment ${id}`, status: 'outdated', round: 1,
    created: iso(now - 3600e3), updated: iso(now - 3600e3), ...extra });
  window.REVIEW = {
    workspace: SPACE, key: 'ACME-12', round: 2, edited: [], committed: [],
    rounds: [{ n: 1, verdict: 'changes', submitted: iso(now - 3000e3), summary: '', comments: ['o1', 'o2'], delivered: 'typed', deliveredAt: iso(now - 3000e3) }],
    comments: [
      comment('o1', 9, { body: '**Disagreement · support**\nThe `retry` loop never backs off.\n\nSecond paragraph.', resolution: { did: 'Added a **backoff** between tries.' } }),
      comment('o2', 12, { body: 'Name this better.' }),
    ],
  };
  // DRAFTS are the editor's drafts the server keeps (editor.js): one of a file no tab shows, left from
  // last time, which the editor layout's restore offers to open or discard
  window.SAVES = [];
  window.B3FILES = FILES;
  window.DRAFTS = [{ path: SPACE + '/api/notes.md', base: 'b1', client: 'other', updated: iso(now - 600e3), size: 12, live: false }];
  const ROUTES = {
    'GET /api/drafts': () => DRAFTS,
    'PUT /api/drafts': () => ({}),
    'DELETE /api/drafts': q => { const gone = q.getAll('path'); window.DRAFTS = DRAFTS.filter(d => !gone.includes(d.path)); return {}; },
    'GET /api/changes': () => ({ base: 'origin/main', deleted: [], files: [
      { path: SPACE + '/api/long.go', rel: 'api/long.go', status: 'A', repo: 'api', changes: [{ kind: 'add', start: 0, end: 119, id: 'long' }] },
      { path: SPACE + '/api/store.go', rel: 'api/store.go', status: 'M', repo: 'api', changes: [{ kind: 'mod', start: 0, end: 0, id: 'store', old: ['// old'], oldStart: 0 }] },
    ], repos: [{ path: 'api', base: 'origin/main', branch: BRANCH, dirty: false }] }),
    'GET /api/tree': q => (q.get('dir') === '' ? [...B3.repos, 'api'].map(name => ({ name, dir: true, branch: BRANCH, dirty: name === 'api' }))
      : q.get('dir') === 'api' ? [{ name: 'long.go' }, { name: 'store.go' }, { name: 'shot.png' }, { name: 'shot2.png' }, { name: 'data.bin' }] : []),
    'GET /api/file': q => {
      const rel = q.get('path').slice(SPACE.length + 1), content = FILES[rel];
      if (BINARY[rel]) return { path: q.get('path'), binary: true, content: `Binary file (${BINARY[rel]} bytes)`, size: BINARY[rel], mtime: iso(now) };
      return content === undefined ? [404, { error: 'no such file' }] : { path: q.get('path'), content, writable: true, size: content.length, mtime: iso(now) };
    },
    // a save writes FILES, as the file on disk (SAVES keeping each path saved)
    'PUT /api/file': (q, body) => {
      const rel = q.get('path').slice(SPACE.length + 1);
      FILES[rel] = String(body);
      SAVES.push(rel);
      return { hash: 'h' + SAVES.length, stamp: 's' + SAVES.length, mtime: iso(Date.now()), size: FILES[rel].length };
    },
    'GET /api/file/base': q => {
      const rel = q.get('path').slice(SPACE.length + 1), isNew = rel === 'api/long.go', content = isNew ? '' : FILES[rel].replace('// line 1\n', '// old\n');
      return { path: q.get('path'), rel, repo: 'api', exists: !isNew, content, commit: 'b'.repeat(40), short: 'b'.repeat(8), label: 'origin/main', size: content.length };
    },
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname, route = ROUTES[key];
    if (!route) return inner(url, opts);
    CALLS.push(key + u.search);
    const r = route(u.searchParams, opts.body);
    return Array.isArray(r) && typeof r[0] === 'number' ? answer(r[1], r[0]) : answer(r);
  };
})();
