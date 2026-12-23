'use strict';
// placesstub.js: what places.html adds to stackstub.js's stand-in server (ACME-12's space and its
// stack) for the places a server job's Open lands on (design/bg-work/SPEC.md round 6): GET
// /api/activity lists PL.records (304 at PL.rev) and POST /api/activity/seen marks them, PL.acts
// keeping each POST; ACME-12's PRs (GET /api/prs/workspace) and its merge run waiting on api#251's CI
// (GET /api/tickets/merge, PL.run); a build check running (PL.check, its events held open after a
// plan and a step, PL.feed[job] sending more); a walkthrough generation of ACME-12 that GET
// /api/walkthrough/current says runs (PL.walk), its events held open after a status; no saved
// walkthroughs.
(() => {
  const { SPACE } = STACK, PR = 'https://github.com/acme/api/pull/251', enc = new TextEncoder();
  // held answers events and holds the stream open, PL.feed[job](ev) sending it one more
  const held = (job, events) => new Response(new ReadableStream({ start(c) {
    let n = 0;
    const send = ev => c.enqueue(enc.encode(`id: ${++n}\ndata: ${JSON.stringify(ev)}\n\n`));
    events.forEach(send);
    PL.feed[job] = send;
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
  const at = Date.now() - 40000;
  window.PL = {
    rev: 1, records: [], acts: [], PR,
    run: { key: 'ACME-12', method: 'squash', order: [PR], current: 0, started: new Date(at).toISOString(), updated: new Date().toISOString(), running: true,
      steps: [{ url: PR, state: 'waiting-ci', detail: 'CI running' }] },
    check: 'chk1', walk: 'wk1', feed: {},
  };
  window.EXTRA_ROUTES = window.EXTRA_ROUTES || {};
  Object.assign(EXTRA_ROUTES, {
    'GET /api/activity': q => (q.get('rev') === String(PL.rev) ? new Response(null, { status: 304 }) : { rev: PL.rev, now: Date.now(), records: PL.records }),
    'POST /api/activity/seen': (q, opts) => {
      const body = JSON.parse(opts.body || '{}');
      PL.acts.push(['seen', body]);
      const seen = PL.records.filter(r => (body.ids || []).includes(r.id) && !r.seen).map(r => { r.seen = true; return r.id; });
      if (seen.length) PL.rev++;
      return { rev: PL.rev, seen };
    },
    'GET /api/prs/workspace': q => (q.get('ws') === SPACE ? { workspace: SPACE, kind: 'ticket', key: 'ACME-12', title: 'Cache tokens', session: '', recorded: [{ repo: 'api', url: PR }], prs: [PR] } : [404, { error: 'not a ticket space' }]),
    'GET /api/tickets/merge': q => (q.get('key') === 'ACME-12' && PL.run ? PL.run : [404, { error: 'no merge run' }]),
    'GET /api/stacks/check/events': q => (q.get('job') === PL.check ? held(PL.check, [
      { type: 'plan', data: { mode: 'stacked', units: [{ group: 'G2', repo: 'api', cmd: 'go build ./...' }, { group: 'G10', repo: 'api', cmd: 'go build ./...' }] } },
      { type: 'step', data: { group: 'G2', repo: 'api', state: 'run', cmd: 'go build ./...' } }]) : [404, { error: 'unknown job' }]),
    'GET /api/walkthrough/current': () => [404, { error: 'none', running: { job: PL.walk, kind: 'generate' } }],
    'GET /api/walkthrough/events': q => (q.get('job') === PL.walk ? held(PL.walk, [{ type: 'status', text: 'Reading the workspace' }]) : [404, { error: 'unknown job' }]),
    'GET /api/tours': () => [],
  });
})();
