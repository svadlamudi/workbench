'use strict';
// reviewaddstub.js: a stand-in for the review board's adds (askspace's reviewadd.go) in the browser
// tests: POST /api/reviews/adds, GET /api/reviews/adds, POST …/retry and …/forget, run as the server
// runs them (a Slack thread read, then each card's PRs one at a time, then, started, its review space
// and reviewer), every step held in ADDSRV.held until a case answers it (answer). Being the
// server's, the adds live on in the window that loads this (the test page's top), whatever its tabs
// (iframes) do: their fetch hands the routes to ADDSRV.handle. reviewboardutil gives it the paste
// parser, as reviewaddparse.go is that parser. A page that does not hold the steps sets ADDSRV.auto
// (kind, arg, info) to answer them as they come: its answer, or undefined to hold the step. An add
// says when it last changed (changed) and how often it was retried (tries), as the server's does;
// refuse ({status, error}) has the next POST /api/reviews/adds refused so.
window.ADDSRV = (() => {
  const u = reviewboardutil;
  const adds = [], held = [], calls = [];
  let seq = 0;
  const norm = x => String(x || '').trim().replace(/\/+$/, '').toLowerCase();
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
  const copy = v => JSON.parse(JSON.stringify(v));
  const live = c => c && ['reading', 'starting', 'failed'].includes(c.state);
  const hold = (kind, arg, info) => new Promise(ok => {
    calls.push([kind, arg]);
    const r = srv.auto ? srv.auto(kind, arg, info) : undefined;
    if (r !== undefined) ok(r); else held.push({ kind, arg, ok });
  });
  const name = url => { const m = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(url); return m ? `${m[1]}#${m[2]}` : url; };

  function place(a, groups) {
    const have = new Set(adds.flatMap(x => x.cards.filter(c => live(c) || (c.state === 'read' && x.start)).flatMap(c => c.prs.map(p => norm(p.url)))));
    for (const g of groups) {
      const c = { key: String(g.key || '').toUpperCase(), title: g.title || '', prs: [], state: 'reading', request: g.request || null };
      for (const url of g.urls) {
        if (have.has(norm(url))) { a.joined.push(url); continue; }
        have.add(norm(url));
        c.prs.push({ url, state: 'reading' });
      }
      if (c.prs.length) a.cards.push(c);
    }
  }

  const stamp = a => { a.changed = new Date().toISOString(); };
  async function work(a) {
    if (a.busy) return;
    a.busy = true;
    for (;;) {
      const step = a.stopped || a.dead ? null : next(a);
      if (!step) break;
      stamp(a);
      await step();
      stamp(a);
    }
    a.busy = false;
    stamp(a);
  }

  function next(a) {
    if (a.slack && a.slack.state === 'reading') return () => slackStep(a);
    for (const c of a.cards) {
      if (c.state === 'reading') return () => readStep(a, c);
      if (c.state === 'read' && a.start) { c.state = 'starting'; return () => startStep(a, c); }
    }
    return null;
  }

  async function slackStep(a) {
    const r = await hold('slack', a.slack.link);
    if (!a.slack || a.stopped || a.dead) return;
    if (r.empty) { Object.assign(a.slack, { state: 'empty', error: 'No PRs in that thread' }); return; }
    if (r.error) { Object.assign(a.slack, { state: 'failed', error: r.error, ...(r.mcp ? { mcp: r.mcp } : {}) }); return; }
    a.slack.state = 'read';
    place(a, u.pastesOf(r.text));
    if (r.react || a.react) hold('react', a.slack.link).then(x => { if (a.slack) a.slack.react = x && x.error ? x.error : 'added'; });
  }

  async function readStep(a, c) {
    for (const p of c.prs) {
      if (p.state !== 'reading') continue;
      const r = await hold('pr', p.url);
      if (c.state !== 'reading' || a.stopped || a.dead) return;
      if (r.failure) Object.assign(p, { state: 'failed', error: r.failure });
      else if (r.row) Object.assign(p, { state: 'read', row: r.row });
      else p.state = 'missing';
    }
    const failed = c.prs.filter(p => p.state === 'failed');
    if (failed.length) Object.assign(c, { state: 'failed', step: 'read', error: `GitHub did not answer for ${failed.map(p => name(p.url)).join(' and ')}: ${failed[0].error}` });
    else c.state = 'read';
  }

  async function startStep(a, c) {
    const key = (c.request && c.request.key) || c.key || u.ntKeyOf({ key: c.key, name: c.key, summary: c.title, prs: c.prs.map(p => ({ url: p.url, repo: (/github\.com\/([^/]+\/[^/]+)/.exec(p.url) || [])[1] })) });
    if (!c.path) {
      const r = await hold('open', key, { urls: (c.request && c.request.urls) || c.prs.map(p => p.url), guidance: a.guidance });
      if (c.state !== 'starting' || a.stopped || a.dead) return;
      if (r.error) { Object.assign(c, { state: 'failed', step: 'start', error: r.error }); return; }
      c.path = r.path;
    }
    if (a.run) {
      const r = await hold('run', c.path);
      if (c.state !== 'starting' || a.stopped || a.dead) return;
      if (r.error) { Object.assign(c, { state: 'failed', step: 'run', error: `Cannot run the reviewer: ${r.error}` }); return; }
      c.terminal = r.name;
    }
    c.state = 'started';
  }

  // shown is an add as GET answers it
  const shown = a => { const { request, ...rest } = a; return copy({ ...rest, cards: a.cards.map(({ request: _, ...c }) => c) }); };

  async function handle(path, opts = {}) {
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (!opts.method || opts.method === 'GET') {
      // with holdGets, a read answers what the adds were when it came, once a case lets it go (gets)
      const now = adds.map(shown);
      return srv.holdGets ? new Promise(ok => srv.gets.push(() => ok(json({ adds: now })))) : json({ adds: now });
    }
    const find = () => adds.find(a => a.id === body.id);
    if (path.endsWith('/retry')) {
      const a = find();
      if (!a) return json({ error: 'no such add' }, 404);
      a.stopped = false;
      if (body.card == null) { if (a.slack) Object.assign(a.slack, { state: 'reading', error: '' }); }
      else {
        const c = a.cards[body.card];
        if (!c || c.state !== 'failed') return json({ error: 'it did not fail' }, 409);
        if (c.step === 'read') { c.state = 'reading'; for (const p of c.prs) if (p.state !== 'read') Object.assign(p, { state: 'reading', error: '' }); } else c.state = 'read';
        c.step = '';
        c.error = '';
      }
      a.tries++;
      stamp(a);
      work(a);
      return json(shown(a));
    }
    if (path.endsWith('/forget')) {
      const a = find();
      if (!a) return json({ ok: true });
      if (body.folded) a.folded = true;
      else if (body.card == null) adds.splice(adds.indexOf(a), 1);
      else if (a.cards[body.card]) Object.assign(a.cards[body.card], { state: 'gone', prs: [] });
      stamp(a);
      return json({ ok: true });
    }
    const slack = String(body.slack || '').trim(), groups = body.groups || [];
    if (!slack && !groups.length) return json({ error: 'nothing to add' }, 400);
    if (srv.refuse) { const r = srv.refuse; srv.refuse = null; return json({ error: r.error }, r.status || 400); }
    const a = { id: `add${++seq}`, at: new Date().toISOString(), changed: new Date().toISOString(), tries: 0, start: !!body.start, run: !!(body.start && body.run), cards: [], joined: [], busy: false, folded: false,
      react: !!body.react, guidance: body.guidance || '', ...(slack ? { slack: { link: slack, state: groups.length ? 'read' : 'reading' } } : {}) };
    if (a.slack && groups.length) a.folded = true;
    place(a, groups);
    if (!a.slack && !a.cards.length) return json(shown(a));
    adds.push(a);
    if (a.slack && a.slack.state === 'read' && a.react) hold('react', slack).then(x => { a.slack.react = x && x.error ? x.error : 'added'; });
    let job;
    if (opts.record) { a.record = opts.record; job = null; } else job = begin(a, body);
    work(a);
    return job ? json({ ...shown(a), job }, 202) : json(shown(a));
  }

  // waiting is the step held of kind and arg, if any; answer answers it (r: a read's {row} or
  // {failure} or {} for a PR GitHub has not; a Slack read's {text} or {empty} or {error, mcp}; an open's
  // {path} or {error}; a run's {name} or {error}) and reports whether one was held.
  const find = (kind, arg) => held.findIndex(x => x.kind === kind && (arg == null || x.arg === arg));
  const waiting = (kind, arg) => find(kind, arg) >= 0;
  function answer(kind, arg, r = {}) {
    const i = find(kind, arg);
    if (i < 0) return false;
    const [x] = held.splice(i, 1);
    x.ok(r);
    return true;
  }
  // ---- the activity store (internal/activity with jobs.go and reviewaddjob.go): each add runs as a
  // job whose record says what reviewaddjob.go says, in the words the board's own util ports; GET
  // /api/activity (304 at the same rev), seen, forget, {id}/retry and {id}/stop. restart() is
  // Workbench stopping and starting again: the adds it ran are gone, their records failed with Retry,
  // which makes the add anew from the request that started it. ACTS keeps each activity request.
  const RESTARTED = 'Workbench restarted before it finished';
  const recs = new Map(), kept = new Map(), ACTS = [];
  let rev = 1, recSeq = 0;
  const ms = iso => Date.parse(iso) || Date.now();
  const cardsLive = a => a.cards.filter(c => c.state !== 'gone');
  const keyOfAdd = a => (cardsLive(a).find(c => c.key) || {}).key || '';
  function result(a, stopped) {
    const end = u.addEnd(a), cards = cardsLive(a), board = { label: 'Show on Board', view: 'board', args: { mode: 'review' } };
    const also = a.slack && a.slack.react && a.slack.react !== 'added' ? `The cards are on the board, but ${a.slack.react}` : '';
    if (stopped) return { state: 'stopped', text: `Stopped: added ${cards.filter(c => c.state === 'started' || (!a.start && c.state === 'read')).length} of ${cards.length} card${cards.length === 1 ? '' : 's'}`, go: board, also };
    if (end.kind === 'empty') return { state: 'failed', text: 'Not added: no PRs in that thread', go: board, also };
    const one = end.start && end.kind === 'done' && end.started.length === 1 ? end.started[0] : null;
    return { state: end.kind === 'failed' ? 'failed' : 'done', text: end.text, also, go: one ? { label: 'Open review space', view: 'workspace', args: { path: one.path } } : board };
  }
  // derive brings every add's record up to date, a new rev when any changed
  function derive() {
    let moved = false;
    for (const a of adds) {
      const r = a.record && recs.get(a.record);
      if (!r || r.restarted) continue;
      if (!cardsLive(a).length && !a.slack) { recs.delete(r.id); moved = true; continue; }
      const runs = u.addRuns(a) && !a.stopped, parts = u.addParts(a).map(p => ({ key: p.name, text: p.words, state: p.state }));
      const line = u.addLine(a), was = JSON.stringify(r.view);
      let view;
      if (runs) view = { state: 'running', text: line.what, also: '', go: r.go0, job: { step: line.step, n: line.of ? line.n : 0, of: line.of || 0, parts } };
      else { const e = result(a, a.stopped && a.stopLeft); view = { state: e.state, text: e.text, also: e.also, go: e.go, job: { step: '', n: line.of ? parts.length : 0, of: line.of || 0, parts } }; }
      if (JSON.stringify(view) === was) continue;
      const ended = r.view && r.view.state === 'running' && view.state !== 'running', again = r.view && r.view.state !== 'running' && view.state === 'running';
      if (ended) { r.ended = Date.now(); r.seen = view.state === 'stopped'; }
      if (again) { r.ended = 0; r.seen = false; }
      r.view = view;
      r.changed = Date.now();
      moved = true;
    }
    if (moved) rev++;
    return rev;
  }
  function recordOut(r) {
    const v = r.view, runs = v.state === 'running';
    return copy({ id: r.id, kind: 'job', state: v.state, key: r.key, place: { view: 'board', ref: 'review' }, text: v.text, also: v.also, at: r.at, changed: r.changed, ended: r.ended,
      until: 0, auto: false, go: v.go, seen: r.seen, can: { undo: false, stop: runs, retry: v.state === 'failed' && kept.has(r.id) },
      job: { name: 'review.add', step: v.job.step, n: v.job.n, of: v.job.of, usually: 60000, parts: v.job.parts } });
  }
  // begin gives a new add its record, a new rev, as Start does
  function begin(a, body) {
    const id = `j${++recSeq}`, line = u.addLine(a);
    a.record = id;
    recs.set(id, { id, key: keyOfAdd(a), at: ms(a.at), changed: Date.now(), ended: 0, seen: false, go0: { label: 'Show on Board', view: 'board', args: { mode: 'review' } },
      view: { state: 'running', text: line.what, also: '', go: { label: 'Show on Board', view: 'board', args: { mode: 'review' } }, job: { step: line.step, n: 0, of: 0, parts: [] } } });
    kept.set(id, body);
    rev++;
    derive();
    return recordOut(recs.get(id));
  }
  // retryAll runs every failed step of an add again, as resetFailedLocked does
  function retryAll(a) {
    a.stopped = false;
    if (a.slack && a.slack.state === 'failed') Object.assign(a.slack, { state: 'reading', error: '' });
    for (const c of a.cards) {
      if (c.state !== 'failed') continue;
      if (c.step === 'read') { c.state = 'reading'; for (const p of c.prs) if (p.state !== 'read') Object.assign(p, { state: 'reading', error: '' }); } else c.state = 'read';
      c.step = ''; c.error = '';
    }
    a.tries++;
    stamp(a);
    work(a);
  }
  // stopAdd ends what an add had left, as stopLocked does, letting go of its held steps
  function stopAdd(a) {
    a.stopped = true;
    a.stopLeft = false; // stopped only where Stop left something undone, as stopLocked reports
    if (a.slack && a.slack.state === 'reading') { Object.assign(a.slack, { state: 'failed', error: 'Stopped before the thread was read' }); a.stopLeft = true; }
    for (const c of a.cards) {
      if (c.state === 'reading') { Object.assign(c, { state: 'failed', step: 'read', error: 'Stopped before its PRs were read' }); for (const p of c.prs) if (p.state === 'reading') p.state = 'unread'; a.stopLeft = true; }
      else if (c.state === 'starting' || (c.state === 'read' && a.start)) { Object.assign(c, { state: 'failed', step: 'start', error: 'Stopped before its review started' }); a.stopLeft = true; }
    }
    const mine = new Set([a.slack && a.slack.link, ...a.cards.flatMap(c => [c.key, c.path, ...c.prs.map(p => p.url)])].filter(Boolean));
    for (let i = held.length - 1; i >= 0; i--) if (mine.has(held[i].arg)) held.splice(i, 1)[0].ok({});
    stamp(a);
  }
  async function activity(path, opts = {}) {
    const body = opts.body ? JSON.parse(opts.body) : {}, method = opts.method || 'GET';
    ACTS.push(`${method} ${path}`);
    const url = new URL(path, 'http://x'), route = url.pathname.replace(/^\/api\/activity/, '');
    derive();
    const list = () => [...recs.values()].map(recordOut).sort((x, y) => y.at - x.at);
    if (method === 'GET') {
      if (url.searchParams.get('rev') === String(rev)) return new Response(null, { status: 304 });
      return json({ rev, now: Date.now(), records: list() });
    }
    if (route === '/seen') {
      const ids = body.ids || [...recs.values()].filter(r => r.key === body.key && r.view.state !== 'running').map(r => r.id);
      const marked = ids.filter(id => recs.has(id) && !recs.get(id).seen && recs.get(id).view.state !== 'running');
      marked.forEach(id => { recs.get(id).seen = true; });
      if (marked.length) rev++;
      return json({ seen: marked });
    }
    if (route === '/forget') { const gone = (body.ids || []).filter(id => recs.delete(id)); if (gone.length) rev++; return json({ forgot: gone }); }
    const m = /^\/([^/]+)\/(retry|stop)$/.exec(route), r = m && recs.get(decodeURIComponent(m[1]));
    if (!r) return json({ error: 'no such record' }, 404);
    if (m[2] === 'stop') {
      const a = adds.find(x => x.record === r.id);
      if (!a || r.view.state !== 'running') return json({ error: 'it is not running' }, 409);
      stopAdd(a);
      return json({ job: recordOut(recs.get(r.id)) }, 202);
    }
    if (!['failed', 'stopped'].includes(r.view.state)) return json({ error: 'it did not fail and was not stopped' }, 409);
    let a = adds.find(x => x.record === r.id);
    if (a) retryAll(a);
    else {
      // made anew from its kept request, under the same record
      r.restarted = false;
      const res = await handle('/api/reviews/adds', { method: 'POST', body: JSON.stringify(kept.get(r.id)), record: r.id });
      if (!res.ok) return res;
    }
    derive();
    return json({ job: recordOut(recs.get(r.id)) }, 202);
  }
  function restart() {
    for (const a of adds.splice(0)) {
      a.dead = true;
      const r = a.record && recs.get(a.record);
      if (r && r.view.state === 'running') {
        Object.assign(r, { restarted: true, seen: false, ended: Date.now(), changed: Date.now() });
        r.view = { ...r.view, state: 'failed', text: RESTARTED, job: { ...r.view.job, step: '' } };
      }
    }
    held.splice(0);
    rev += 1000;
  }

  const srv = { handle, waiting, answer, held, calls, adds, auto: null, holdGets: false, gets: [], refuse: null, activity, restart, derive, recs, ACTS, rev: () => rev, RESTARTED };
  return srv;
})();
