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
      const step = next(a);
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
    if (!a.slack) return;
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
      if (c.state !== 'reading') return;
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
      if (c.state !== 'starting') return;
      if (r.error) { Object.assign(c, { state: 'failed', step: 'start', error: r.error }); return; }
      c.path = r.path;
    }
    if (a.run) {
      const r = await hold('run', c.path);
      if (c.state !== 'starting') return;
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
    work(a);
    return json(shown(a));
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
  const srv = { handle, waiting, answer, held, calls, adds, auto: null, holdGets: false, gets: [], refuse: null };
  return srv;
})();
