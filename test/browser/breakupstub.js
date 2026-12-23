'use strict';
// breakupstub.js: the break-up routes over stackstub.js's server, for breakup.html: GET
// /api/stacks/breakup lists five changed files of ACME-12's space in api and web, the stack's next
// group G11; POST /api/stacks/breakup/propose starts a job of the activity store's stand-in
// (jobsrvstub.js: breakup.propose, 202 {job}, a second start of the space's joining it) whose events
// GET /api/stacks/breakup/events?job=<its id> streams: its steps, Claude's text and done with two
// pieces and a note, at once; with BREAKUP.hold set, a stream the test writes to as the job goes on
// (BREAKUP.push(event), BREAKUP.end()). The stream's end ends the job as the server does: done with
// the pieces and what was asked as its result, failed "No groups suggested: <why>", or stopped. Stop
// is the job's (POST /api/activity/{id}/stop); /cancel is gone. POST /api/stacks/breakup makes the
// groups it is sent as a job, breakup.create, a part per group, its Open the stack's from the start,
// done at once with the old answer as its result (BREAKUP.makeHold: once BREAKUP.made(state) says;
// a failure undoes the groups made before it, BREAKUP.made('failed', why, undid)), and a Retry makes
// them again the same way; a suggestion running refuses it 409, and a making running too, naming it
// ({error, job: its id}: another tab's Create came first).
// GET /api/profile is the fixture's with the spaces folder the space's.
// BREAKUP.calls keeps each POST's path and body; BREAKUP.reads counts the event streams opened.
// Splitting inside a file: api/store.go (3 changes) and web/ui.js (2) list their hunks, and the new
// file api/cache.go its one added block of 40 lines, which can be cut (lines: 40); the other new file
// and the deleted one say why they move whole; GET /api/stacks/breakup/patch answers a file's changes with
// their code (BREAKUP.patches counts the reads by path); POST /api/stacks/breakup with dry answers
// the groups it would make and BREAKUP.warn(body)'s warnings, making nothing; a body naming a change
// its file no longer has (BREAKUP.changes changed under the dialog) is refused 409 with those files,
// dry or not, as the server refuses it; then one BREAKUP.refuse(body) answers ({error, collisions}:
// a branch there already) is refused 409 with that.
// What is left after a making: one stopped with groups made has rest in its result; GET
// …?after=<it> answers BREAKUP.left[it] (BREAKUP.leftOf(it): G11 made api/cache_test.go whole, lines
// 1–20 of api/cache.go's block and api/store.go's first two changes; the next group G12), or a
// refusal ({status, body}), 404 for a making not there; a suggestion and a making sent after keep it
// (the suggestion's ask, its join, its Open), and the groups a making after makes go on from next.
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
  // leftOf is what G11, made by the making job, left of CHANGES
  const leftOf = job => ({ ...CHANGES, groups: ['G2', 'G10', 'G11'], next: 'G12',
    repos: [{ ...CHANGES.repos[0], files: 2 }, CHANGES.repos[1]],
    files: [file('api/cache.go', 'A', 40, 0, { hunks: [{ ...CACHE[0], free: [[21, 40]] }], made: ['G11'] }), file('api/store.go', 'M', 4, 1, { hunks: [STORE[2]], made: ['G11'] }),
      file('web/ui.js', 'M', 8, 2, { hunks: UI }), file('web/old.js', 'D', 0, 30, { whole: 'deleted' })],
    after: { job, mode: 'stacked', made: [{ id: 'G11', title: 'Add the token cache', repos: ['api'] }], next: 'G12' } });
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
  let n = 0, live = null, last = null;
  const sse = (ctrl, ev) => ctrl.enqueue(enc.encode(`id: ${++n}\ndata: ${JSON.stringify(ev)}\n\n`));
  // finish ends the suggestion's job as its last event says, and has the page read it
  const reread = () => { if (window.CB && CB.activity) CB.activity.refresh(); };
  function finish(id, ev) {
    const r = id && JOBSRV.rec(id);
    if (!r || !['running', 'queued'].includes(r.state)) return;
    const after = BREAKUP.asked[id] && BREAKUP.asked[id].after ? { after: BREAKUP.asked[id].after } : {};
    if (ev && ev.ok) JOBSRV.end(id, { text: `Suggested ${ev.data.pieces.length} groups`, result: { ...ev.data, ask: BREAKUP.asked[id] }, go: { label: 'Open', view: 'workspace', args: { path: SPACE, breakup: id, ...after } } });
    else if (!ev || ev.error === 'cancelled') JOBSRV.end(id, { state: 'stopped', text: 'Stopped: no groups suggested' });
    else JOBSRV.end(id, { state: 'failed', text: 'No groups suggested: ' + ev.error });
    reread();
  }
  // JOBS_ACTIVITY is the jobs' /api/activity (JOBSRV): a Stop ends the suggestion's stream or the
  // making as the server does. jobsrvfake.js sends the jobs' requests here, beside the activity fake's
  window.JOBS_ACTIVITY = async (path, opts = {}) => {
    const u = new URL(path, location.href), res = await JOBSRV.activity(path, opts), m = /^\/api\/activity\/([^/]+)\/stop$/.exec(u.pathname);
    if (m && res.ok) {
      BREAKUP.calls.push([u.pathname, null]);
      if (m[1] === BREAKUP.running) { BREAKUP.push({ type: 'done', ok: false, error: 'cancelled' }); BREAKUP.end(); }
      if (m[1] === BREAKUP.making) makeEnd(m[1], 'stopped');
    }
    const again = /^\/api\/activity\/([^/]+)\/retry$/.exec(u.pathname), r = again && res.status === 202 && JOBSRV.rec(again[1]);
    if (r && r.job.name === 'breakup.create') making(r.id);
    return res;
  };
  window.BREAKUP = { left: {}, leftOf, calls: [], changes: CHANGES, steps: STEPS, proposal: PROPOSAL, hold: false, reads: 0, running: '', making: '', makeHold: false, asked: {}, code: CODE, patches: {}, warn: () => [], refuse: () => null, patchHold: null,
    push: ev => { if (ev && ev.type === 'done') last = ev; if (live) sse(live, ev); },
    end: () => { if (live) { try { live.close(); } catch { /* closed */ } live = null; } finish(BREAKUP.running, last); last = null; BREAKUP.running = ''; },
    // made ends the making held (BREAKUP.makeHold): done, failed with why (undoing the first undid
    // groups, made before it failed), or stopped after the first group
    made: (state = 'done', why = '', undid = 0) => makeEnd(BREAKUP.making, state, why, undid),
  };
  // making runs the making r as the server does: its parts, the first at work and the rest queued, done
  // at once unless held
  function making(id) {
    const r = JOBSRV.rec(id);
    r.job.of = BREAKUP.makeBody.pieces.length;
    r.job.parts = BREAKUP.makeBody.pieces.map((p, i) => ({ key: 'G' + (11 + i), text: p.title, state: i ? 'queued' : 'running' }));
    BREAKUP.making = id;
    if (!BREAKUP.makeHold) setTimeout(() => makeEnd(id, 'done'), 0);
  }
  function makeEnd(id, state, why, undid = 0) {
    const r = id && JOBSRV.rec(id);
    if (!r || r.state !== 'running') return;
    const body = BREAKUP.makeBody, from = firstOf(body), groups = body.pieces.map((p, i) => ({ id: 'G' + (from + i), path: `${ROOT}/G${from + i}`, project: '', branch: '', repos: [], bases: {}, files: p.files.length + Object.keys(p.hunks || {}).length }));
    const made = state === 'done' ? groups.length : state === 'stopped' ? 1 : 0;
    if (state === 'failed' && undid) {
      r.job.parts = groups.map((g, i) => (i < undid ? { key: g.id, text: body.pieces[i].title + ' (undone)', state: 'undone' } : i === undid ? { key: g.id, text: body.pieces[i].title, state: 'failed', error: why } : { key: g.id, text: body.pieces[i].title, state: 'queued' }));
      JOBSRV.end(id, { state: 'failed', text: 'Not made: ' + why, also: 'Undid ' + groups.slice(0, undid).map(g => g.id).join(', '), result: { key: 'ACME-12', root: ROOT, mode: body.mode, notes: [], warnings: [], groups: [], error: why } });
      BREAKUP.making = '';
      reread();
      return;
    }
    r.job.parts = groups.map((g, i) => ({ key: g.id, text: body.pieces[i].title, state: i < made ? 'done' : state === 'failed' && i === made ? 'failed' : 'queued' }));
    r.job.n = made;
    const result = { key: 'ACME-12', root: ROOT, mode: body.mode, notes: [], warnings: [], groups: groups.slice(0, made), ...(body.after ? { after: body.after } : {}), ...(state !== 'done' && made > 0 ? { rest: true } : {}) };
    if (state === 'done') JOBSRV.end(id, { text: `Made ${made} groups`, result, go: { label: 'Open stack', view: 'workspace', args: { path: SPACE, pane: 'stacks' } } });
    else if (state === 'stopped') {
      // a making that made groups offers no Retry, its why in also (r2d): break up what is left anew
      JOBSRV.end(id, { state: 'stopped', text: `Stopped: made ${made} of ${groups.length} groups`, also: `${groups.slice(0, made).map(g => g.id).join(', ')} is made already: break up what is left anew`, result });
      r.can.retry = false;
    }
    else JOBSRV.end(id, { state: 'failed', text: 'Not made: ' + why, also: 'Undid nothing: no group was made', result });
    BREAKUP.making = '';
    reread();
  }
  // firstOf is the number of the first group a making makes: G11, or after a making the next it left
  const firstOf = body => (body.after && BREAKUP.left[body.after] && BREAKUP.left[body.after].next ? Number(String(BREAKUP.left[body.after].next).slice(1)) : 11);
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
      const id = u.searchParams.get('job');
      if (id !== BREAKUP.running) return answer({ error: 'unknown job' }, 404);
      n = 0;
      const body = new ReadableStream({ start(ctrl) {
        if (BREAKUP.hold) { live = ctrl; return; }
        for (const ev of STEPS) sse(ctrl, ev);
        ctrl.close();
        BREAKUP.running = '';
        finish(id, STEPS[STEPS.length - 1]);
      } });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (u.pathname.startsWith('/api/activity')) return JOBS_ACTIVITY(u.pathname + u.search, opts);
    if (method === 'GET' && u.pathname === '/api/stacks/breakup/patch') {
      const path = u.searchParams.get('path');
      BREAKUP.patches[path] = (BREAKUP.patches[path] || 0) + 1;
      if (BREAKUP.patchHold) await BREAKUP.patchHold;
      return BREAKUP.code[path] ? answer({ path, hunks: BREAKUP.code[path] }) : answer({ error: 'not a file of the changes' }, 404);
    }
    if (method === 'GET' && u.pathname === '/api/stacks/breakup') {
      CALLS.push('GET /api/stacks/breakup' + u.search);
      if (u.searchParams.get('ws') !== SPACE) return answer({ error: 'no workspace' }, 400);
      const after = u.searchParams.get('after');
      if (!after) return answer(BREAKUP.changes);
      const l = BREAKUP.left[after];
      return !l ? answer({ error: `${after} is no making Workbench knows` }, 404) : l.status ? answer(l.body, l.status) : answer(l);
    }
    if (method === 'POST' && u.pathname.startsWith('/api/stacks/breakup')) {
      const body = JSON.parse(opts.body || '{}');
      BREAKUP.calls.push([u.pathname, body]);
      if (u.pathname === '/api/stacks/breakup/propose') {
        if (BREAKUP.making) return answer({ error: `${body.ws} is busy: making 2 groups` }, 409);
        const res = JOBSRV.start(body, { name: 'breakup.propose', key: 'ACME-12', text: 'Suggesting groups', place: { view: 'changes', ref: body.ws }, join: body.ws + (body.after ? ' after ' + body.after : ''), stop: true });
        const d = await res.clone().json();
        if (res.status === 202) { BREAKUP.running = d.job.id; BREAKUP.asked[d.job.id] = { mode: body.mode, count: body.count, instructions: body.instructions, ...(body.after ? { after: body.after } : {}) }; last = null; }
        return res;
      }
      if (u.pathname === '/api/stacks/breakup/cancel') return answer({ error: 'no such route' }, 405);
      const has = new Map(BREAKUP.changes.files.map(f => [f.path, new Set((f.hunks || []).map(x => x.id))]));
      const stale = [...new Set(body.pieces.flatMap(p => Object.entries(p.hunks || {}).filter(([path, ids]) => !has.has(path) || ids.some(id => !has.get(path).has(String(id).split(':')[0]))).map(([path]) => path)))];
      if (stale.length) return answer({ error: 'files changed while this was open', stale }, 409);
      // after a making, naming what its groups made is refused, in the server's words
      const left = body.after && BREAKUP.left[body.after];
      if (left && !left.status) {
        const byPath = new Map(left.files.map(f => [f.path, f]));
        for (const [i, p] of body.pieces.entries()) {
          for (const path of p.files || []) {
            const f = byPath.get(path);
            if (!f) return answer({ error: `${path} is in G11 (made already) and piece ${i + 1}` }, 400);
            if ((f.made || []).length) return answer({ error: `${path} is whole in piece ${i + 1} and in part in ${f.made[0]} (made already)` }, 400);
          }
          for (const [path, refs] of Object.entries(p.hunks || {})) {
            const f = byPath.get(path);
            for (const ref of refs) {
              const [id, range] = String(ref).split(':'), x = f && (f.hunks || []).find(h => h.id === id);
              const [a, b] = range ? range.split('-').map(Number) : [1, Number((x && x.lines) || 1)];
              const free = x && Array.isArray(x.free) ? x.free : null;
              if (!x || (free && !free.some(([fa, fb]) => a >= fa && b <= fb))) return answer({ error: `lines of change ${x ? x.n : '?'} of ${path} are named twice` }, 400);
            }
          }
        }
      }
      const refusal = BREAKUP.refuse(body);
      if (refusal) return answer(refusal, 409);
      const from = firstOf(body), groups = body.pieces.map((p, i) => ({ id: 'G' + (from + i), path: `${ROOT}/G${from + i}`, project: '', branch: '', repos: [], bases: {}, files: p.files.length + Object.keys(p.hunks || {}).length }));
      if (body.dry) return answer({ key: 'ACME-12', root: ROOT, mode: body.mode, notes: [], warnings: BREAKUP.warn(body), dry: true, groups });
      // the workspace is claimed: a making names itself (another tab's Create came first), a suggestion does not
      if (BREAKUP.making) return answer({ error: 'this workspace is being broken up already', job: BREAKUP.making }, 409);
      if (BREAKUP.running) return answer({ error: `${body.ws} is busy: suggesting groups` }, 409);
      const res = JOBSRV.start(body, { name: 'breakup.create', key: 'ACME-12', text: `Making ${groups.length} groups`, place: { view: 'stack', ref: ROOT }, stop: true,
        go: { label: 'Open stack', view: 'workspace', args: { path: body.ws, pane: 'stacks' } } });
      const d = await res.clone().json();
      BREAKUP.makeBody = body;
      making(d.job.id);
      return answer({ job: JSON.parse(JSON.stringify({ ...JOBSRV.rec(d.job.id), join: undefined, stops: undefined })) }, 202);
    }
    return inner(url, opts);
  };
})();
