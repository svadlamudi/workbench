'use strict';
// breakupstub.js: the break-up routes over stackstub.js's server, for breakup.html: GET
// /api/stacks/breakup lists five changed files of ACME-12's space in api and web, the stack's next
// group G11; POST /api/stacks/breakup/propose starts a job (job-1, job-2…) whose events GET
// /api/stacks/breakup/events streams: its steps, Claude's text and done with two pieces and a note,
// at once; with BREAKUP.hold set, a stream the test writes to as the job goes on (BREAKUP.push(event),
// BREAKUP.end()). POST /api/stacks/breakup/cancel ends the stream it names. POST /api/stacks/breakup
// makes the groups it is sent. GET /api/profile is the fixture's with the spaces folder the space's.
// BREAKUP.calls keeps each POST's path and body; BREAKUP.reads counts the event streams opened.
// Splitting inside a file: api/store.go (3 changes) and web/ui.js (2) list their hunks, and the new
// file api/cache.go its one added block of 40 lines, which can be cut (lines: 40); the other new file
// and the deleted one say why they move whole; GET /api/stacks/breakup/patch answers a file's changes with
// their code (BREAKUP.patches counts the reads by path); POST /api/stacks/breakup with dry answers
// the groups it would make and BREAKUP.warn(body)'s warnings, making nothing; a body naming a change
// its file no longer has (BREAKUP.changes changed under the dialog) is refused 409 with those files,
// dry or not, as the server refuses it; then one BREAKUP.refuse(body) answers ({error, collisions}:
// a branch there already) is refused 409 with that.
(() => {
  const { SPACE, ROOT } = STACK, inner = window.fetch;
  const file = (path, status, add, del, more = {}) => ({ path, repo: path.split('/')[0], status, add, del, ...more });
  const hunk = (id, n, old, nw, add, del, head) => ({ id, n, old, new: nw, add, del, head, cut: !del || !add });
  // STORE are api/store.go's changes, and the code GET …/patch answers for each
  const STORE = [hunk('h1a2b3c4d5e', 1, [3, 0], [4, 2], 2, 0, 'import ('), hunk('h2b3c4d5e6f', 2, [20, 3], [23, 6], 6, 3, 'func (s *Store) Get(key string) (Token, bool)'),
    hunk('h3c4d5e6f70', 3, [50, 1], [56, 4], 4, 1, 'func (s *Store) Drop(key string)')];
  const UI = [hunk('h4d5e6f7081', 1, [10, 2], [10, 5], 5, 2, 'function render(hits)'), hunk('h5e6f708192', 2, [40, 0], [44, 3], 3, 0, 'function hitsLabel(n)')];
  // CACHE is api/cache.go, a new file: one added block of 40 lines, which can be cut
  const CACHE_CODE = ['package api', '', 'import "sync"', '', '// Cache keeps tokens by key.', 'type Cache struct {', '\tmu    sync.Mutex', '\titems map[string]Token', '}', '',
    'func NewCache() *Cache {', '\treturn &Cache{items: map[string]Token{}}', '}', '', 'func (c *Cache) Get(key string) (Token, bool) {', '\tc.mu.Lock()', '\tdefer c.mu.Unlock()',
    '\tt, ok := c.items[key]', '\treturn t, ok', '}', '', 'func (c *Cache) Put(key string, t Token) {', '\tc.mu.Lock()', '\tdefer c.mu.Unlock()', '\tc.items[key] = t', '}', '',
    'func (c *Cache) Drop(key string) {', '\tc.mu.Lock()', '\tdefer c.mu.Unlock()', '\tdelete(c.items, key)', '}', '', 'func (c *Cache) Len() int {', '\tc.mu.Lock()',
    '\tdefer c.mu.Unlock()', '\treturn len(c.items)', '}', '', '// Cache is safe for use by several goroutines.'];
  const CACHE = [{ ...hunk('h9c0ffee123', 1, [0, 0], [1, 40], 40, 0, 'package api'), lines: 40 }];
  const lines = (pre, n) => Array.from({ length: n }, (_, i) => `${pre} ${i + 1}`);
  const CODE = {
    'api/cache.go': [{ id: 'h9c0ffee123', n: 1, before: [], del: [], add: CACHE_CODE, after: [], more: 0 }],
    'api/store.go': [
      { id: 'h1a2b3c4d5e', n: 1, before: ['\t"context"'], del: [], add: ['\t"sync"', '\t"time"'], after: [')'], more: 0 },
      { id: 'h2b3c4d5e6f', n: 2, before: ['func (s *Store) Get(key string) (Token, bool) {'], del: ['\tt, ok := s.items[key]', '\treturn t, ok', '}'], add: ['\ts.mu.Lock()', '\tdefer s.mu.Unlock()', '\tt, ok := s.items[key]', '\tif !ok || t.Expired(s.now()) {', '\t\treturn Token{}, false', '\t}'], after: ['\treturn t, true', '}', ''], more: 0 },
      { id: 'h3c4d5e6f70', n: 3, before: ['func (s *Store) Drop(key string) {'], del: ['\tdelete(s.items, key)'], add: lines('\t// drop', 4), after: ['}'], more: 0 },
    ],
    'web/ui.js': [
      { id: 'h4d5e6f7081', n: 1, before: ['function render(hits) {'], del: lines('  old', 2), add: lines('  new', 5), after: ['}'], more: 0 },
      { id: 'h5e6f708192', n: 2, before: [''], del: [], add: lines('  label', 3), after: [''], more: 0 },
    ],
  };
  const CHANGES = { ws: SPACE, key: 'ACME-12', root: ROOT, groups: ['G2', 'G10'], next: 'G11', prefix: 'me/ACME-12-', notes: [],
    repos: [{ repo: 'api', branch: 'me/ACME-12', base: 'origin/main', fork: 'abc1234', files: 3 }, { repo: 'web', branch: 'me/ACME-12', base: 'origin/main', fork: 'def5678', files: 2 }],
    files: [file('api/cache.go', 'A', 40, 0, { hunks: CACHE }), file('api/cache_test.go', 'A', 25, 0, { whole: 'new file' }), file('api/store.go', 'M', 12, 4, { hunks: STORE }),
      file('web/ui.js', 'M', 8, 2, { hunks: UI }), file('web/old.js', 'D', 0, 30, { whole: 'deleted' })] };
  const PROPOSAL = { note: 'Cache first, then the UI.', pieces: [
    { title: 'Add the token cache', files: ['api/cache.go', 'api/cache_test.go'], why: 'The cache and its tests.' },
    { title: 'Use the cache in the UI', files: ['web/ui.js', 'web/old.js'], why: 'The UI.' },
  ] };
  const STEPS = [
    { type: 'step', name: 'read', text: 'Reading the changes' },
    { type: 'step', name: 'read', text: 'Reading the changes: 5 files, +85 −36, in 2 repos' },
    { type: 'step', name: 'fit', text: 'What Claude gets: the diffs of all 5 files' },
    { type: 'step', name: 'ask', text: 'Asking Claude' },
    { type: 'status', text: 'Waiting for its answer' },
    { type: 'text', delta: 'Here is the split:\n```json\n' + JSON.stringify(PROPOSAL).slice(0, 60) },
    { type: 'text', delta: JSON.stringify(PROPOSAL).slice(60) + '\n```' },
    { type: 'step', name: 'check', text: 'Checking the answer: 2 groups proposed; 1 file left out went into Remaining changes' },
    { type: 'done', ok: true, data: PROPOSAL },
  ];
  // a stream of a job's events, sent as the server sends them: numbered, a blank line after each
  const enc = new TextEncoder();
  let n = 0, jobs = 0, live = null;
  const sse = (ctrl, ev) => ctrl.enqueue(enc.encode(`id: ${++n}\ndata: ${JSON.stringify(ev)}\n\n`));
  window.BREAKUP = { calls: [], changes: CHANGES, steps: STEPS, proposal: PROPOSAL, hold: false, reads: 0, running: '', code: CODE, patches: {}, warn: () => [], refuse: () => null, patchHold: null,
    push: ev => { if (live) sse(live, ev); },
    end: () => { if (live) { try { live.close(); } catch { /* closed */ } live = null; } BREAKUP.running = ''; },
  };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase();
    if (method === 'GET' && u.pathname === '/api/profile') {
      const p = await (await inner(url, opts)).json();
      p.dirs = { ...(p.dirs || {}), spaces: '/home/me/ws' };
      return answer(p);
    }
    if (method === 'GET' && u.pathname === '/api/stacks/breakup/events') {
      BREAKUP.reads++;
      if (u.searchParams.get('job') !== BREAKUP.running) return answer({ error: 'unknown job' }, 404);
      n = 0;
      const body = new ReadableStream({ start(ctrl) {
        if (BREAKUP.hold) { live = ctrl; return; }
        for (const ev of STEPS) sse(ctrl, ev);
        ctrl.close();
        BREAKUP.running = '';
      } });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (method === 'GET' && u.pathname === '/api/stacks/breakup/patch') {
      const path = u.searchParams.get('path');
      BREAKUP.patches[path] = (BREAKUP.patches[path] || 0) + 1;
      if (BREAKUP.patchHold) await BREAKUP.patchHold;
      return BREAKUP.code[path] ? answer({ path, hunks: BREAKUP.code[path] }) : answer({ error: 'not a file of the changes' }, 404);
    }
    if (method === 'GET' && u.pathname === '/api/stacks/breakup') {
      CALLS.push('GET /api/stacks/breakup' + u.search);
      return u.searchParams.get('ws') === SPACE ? answer(BREAKUP.changes) : answer({ error: 'no workspace' }, 400);
    }
    if (method === 'POST' && u.pathname.startsWith('/api/stacks/breakup')) {
      const body = JSON.parse(opts.body || '{}');
      BREAKUP.calls.push([u.pathname, body]);
      if (u.pathname === '/api/stacks/breakup/propose') {
        if (BREAKUP.running) return answer({ error: 'pieces are being proposed for this workspace already', job: BREAKUP.running }, 409);
        BREAKUP.running = `job-${++jobs}`;
        return answer({ job: BREAKUP.running }, 202);
      }
      if (u.pathname === '/api/stacks/breakup/cancel') {
        if (body.job === BREAKUP.running) { BREAKUP.push({ type: 'done', ok: false, error: 'cancelled' }); BREAKUP.end(); }
        return answer({ ok: true });
      }
      const has = new Map(BREAKUP.changes.files.map(f => [f.path, new Set((f.hunks || []).map(x => x.id))]));
      const stale = [...new Set(body.pieces.flatMap(p => Object.entries(p.hunks || {}).filter(([path, ids]) => !has.has(path) || ids.some(id => !has.get(path).has(String(id).split(':')[0]))).map(([path]) => path)))];
      if (stale.length) return answer({ error: 'files changed while this was open', stale }, 409);
      const refusal = BREAKUP.refuse(body);
      if (refusal) return answer(refusal, 409);
      return answer({ key: 'ACME-12', root: ROOT, mode: body.mode, notes: [], warnings: body.dry ? BREAKUP.warn(body) : [], dry: !!body.dry,
        groups: body.pieces.map((p, i) => ({ id: 'G' + (11 + i), path: `${ROOT}/G${11 + i}`, project: '', branch: '', repos: [], bases: {}, files: p.files.length + Object.keys(p.hunks || {}).length })) });
    }
    return inner(url, opts);
  };
})();
