'use strict';
// breakupstub.js: the break-up routes over stackstub.js's server, for breakup.html: GET
// /api/stacks/breakup lists five changed files of ACME-12's space in api and web, the stack's next
// group G11; POST /api/stacks/breakup/propose starts a job (job-1, job-2…) whose events GET
// /api/stacks/breakup/events streams: its steps, Claude's text and done with two pieces and a note,
// at once; with BREAKUP.hold set, a stream the test writes to as the job goes on (BREAKUP.push(event),
// BREAKUP.end()). POST /api/stacks/breakup/cancel ends the stream it names. POST /api/stacks/breakup
// makes the groups it is sent. GET /api/profile is the fixture's with the spaces folder the space's.
// BREAKUP.calls keeps each POST's path and body; BREAKUP.reads counts the event streams opened.
(() => {
  const { SPACE, ROOT } = STACK, inner = window.fetch;
  const file = (path, status, add, del) => ({ path, repo: path.split('/')[0], status, add, del });
  const CHANGES = { ws: SPACE, key: 'ACME-12', root: ROOT, groups: ['G2', 'G10'], next: 'G11', prefix: 'me/ACME-12-', notes: [],
    repos: [{ repo: 'api', branch: 'me/ACME-12', base: 'origin/main', fork: 'abc1234', files: 3 }, { repo: 'web', branch: 'me/ACME-12', base: 'origin/main', fork: 'def5678', files: 2 }],
    files: [file('api/cache.go', 'A', 40, 0), file('api/cache_test.go', 'A', 25, 0), file('api/store.go', 'M', 12, 4), file('web/ui.js', 'M', 8, 2), file('web/old.js', 'D', 0, 30)] };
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
  window.BREAKUP = { calls: [], changes: CHANGES, steps: STEPS, proposal: PROPOSAL, hold: false, reads: 0, running: '',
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
    if (method === 'GET' && u.pathname === '/api/stacks/breakup') {
      CALLS.push('GET /api/stacks/breakup' + u.search);
      return u.searchParams.get('ws') === SPACE ? answer(CHANGES) : answer({ error: 'no workspace' }, 400);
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
      return answer({ key: 'ACME-12', root: ROOT, mode: body.mode, notes: [], groups: body.pieces.map((p, i) => ({ id: 'G' + (11 + i), path: `${ROOT}/G${11 + i}`, project: '', branch: '', repos: [], bases: {}, files: p.files.length })) });
    }
    return inner(url, opts);
  };
})();
