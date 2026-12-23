'use strict';
// jobsrvstub.js: a stand-in of the server's activity store and its job runner for the pages that
// start jobs (createws.html, spaceopen.html), the top page's for every tab (iframe) when the top page
// has one (run.mjs's narrow frame has none: there the page keeps its own). JOBSRV.start
// answers a kind's start route as activity.Jobs.Start does: 202 {job}, or {job, joined} while a job of
// the same name and join runs, or 409 {error} while refuse is set; step and end move a job on as its
// run does; activity(path, opts) is /api/activity: the list (304 for the revision held), retry (a run
// of its own, its at the Retry's), stop, seen and forget. posts keeps each start's body, acts each /api/activity request.
window.JOBSRV = window.top !== window && window.top.JOBSRV ? window.top.JOBSRV : (() => {
  let rev = 1, n = 0;
  const recs = new Map(), posts = [], acts = [];
  const now = () => Date.now();
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
  const out = r => { const { join, stops, ...rest } = r; return JSON.parse(JSON.stringify(rest)); };
  const touch = r => { r.changed = now(); rev++; };
  const srv = {
    posts, acts, refuse: null,
    rec: id => recs.get(id),
    // start is a kind's start: name, key, text, place {view, ref}, join, whether it can stop, and its
    // parts at first
    start(body, { name, key = '', text, place, join = '', stop = false, parts = null, go = null }) {
      posts.push(body);
      if (srv.refuse) return json({ error: srv.refuse }, 409);
      const live = join && [...recs.values()].find(r => r.job.name === name && r.join === join && ['running', 'queued'].includes(r.state));
      if (live) return json({ job: out(live), joined: true });
      const id = 'j' + (++n);
      const r = { id, kind: 'job', state: 'running', key, place, text, go, at: now(), changed: now(), ended: 0, seen: false, can: { stop }, join, stops: stop,
        job: { name, step: '', n: 0, of: parts ? parts.length : 0, usually: 60000, ...(parts ? { parts } : {}) } };
      recs.set(id, r);
      rev++;
      return json({ job: out(r) }, 202);
    },
    step(id, step) { const r = recs.get(id); r.job.step = step; touch(r); },
    // parts sets a job's parts ({key, state, text, error}), and its count n of the parts
    parts(id, parts, n) { const r = recs.get(id); r.job.parts = JSON.parse(JSON.stringify(parts)); r.job.n = n; r.job.of = parts.length; touch(r); },
    // end ends a job as its run returned; key, when given, is what it put on the board (About); go,
    // when given, is its result's Open, else the start's stays
    end(id, { state = 'done', text, also = '', go, result = null, key }) {
      const r = recs.get(id);
      Object.assign(r, { state, text, also, go: go === undefined ? r.go || null : go, ended: now(), seen: state === 'stopped' });
      if (key !== undefined) r.key = key;
      r.job.step = '';
      r.job.result = result;
      r.can = { stop: false, retry: state === 'failed' || state === 'stopped' };
      touch(r);
    },
    async activity(path, opts = {}) {
      const method = opts.method || 'GET', url = new URL(path, 'http://x');
      acts.push(`${method} ${url.pathname}`);
      if (method === 'GET') {
        if (url.searchParams.get('rev') === String(rev)) return new Response(null, { status: 304 });
        return json({ rev, now: now(), records: [...recs.values()].map(out) });
      }
      const body = opts.body ? JSON.parse(opts.body) : {};
      const m = /^\/api\/activity\/([^/]+)\/(retry|stop)$/.exec(url.pathname);
      if (m) {
        const r = recs.get(decodeURIComponent(m[1]));
        if (!r) return json({ error: 'gone' }, 404);
        if (m[2] === 'retry') {
          Object.assign(r, { state: 'running', also: '', at: now(), ended: 0, seen: false, can: { stop: r.stops } });
          r.job.result = null;
          touch(r);
          return json({ job: out(r) }, 202);
        }
        r.job.step = 'Stopping after this step…';
        touch(r);
        return json({ job: out(r) }, 202);
      }
      if (url.pathname === '/api/activity/seen') { for (const id of body.ids || []) { const r = recs.get(id); if (r) { r.seen = true; rev++; } } return json({ rev }); }
      if (url.pathname === '/api/activity/forget') { for (const id of body.ids || [body.id]) recs.delete(id); rev++; return json({ rev }); }
      return json({ error: 'no route' }, 404);
    },
  };
  return srv;
})();
// jobsshim.js reads the store as ADDSRV
window.ADDSRV = { activity: (p, o) => JOBSRV.activity(p, o) };
