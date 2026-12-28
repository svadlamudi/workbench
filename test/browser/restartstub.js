'use strict';
// restartstub.js: what the restart pages add to overviewstub.js's server (and homestub.js's): the
// dashboard's `restart` (PLAN 2.1, every field) from a named world, the tickets, spaces and stopped
// sessions of that world behind it, POST /api/restart/answer (2.4: not-now only, else 400) and POST
// /api/restart/resume (2.2 and o-chrome's note under it, as internal/tickets/restartjob.go answers:
// its statuses in the route's order, one job joined by every POST while it runs, a part per id sent
// keyed by conversation id with the row's key as text). The job is a record of the activity store's
// stand-in (notifyfake.js's FAKE), and runs only as a case steps it (RS.step): a part at a time,
// queued, then running "Starting…", then how RS.outcome says it ends (done "Resumed in <key>-2",
// or failed with the job's words for its error), each settled row resumed in the record as the
// tracker has it; the job ends done "Resumed N sessions" or failed "K of N resumed" with the first
// failure in its also and its result {boot, results}. Every call is kept in RS.calls as {key, body};
// RS.holdAnswer keeps the answer's reply until RS.release(). The world is the page's ?world=
// (typical by default):
//   typical  5: two cut off mid-turn, two waiting on you, one idle
//   long     14: four cut, six waiting, four idle
//   cant     typical and 3 that cannot resume (two with no conversation, one whose directory is gone)
//   answered typical, answered "not-now" in another tab
//   oneLeft  typical with four resumed already
//   other    typical's first four and a session of no ticket (home false), which Home has no row for
//   none     no restart
//   shared   PROJ-12 and the rows of SHARED (three of one ticket, two of one review space, each
//            labelled), ALIKE (three whose titles read alike cut), STALE (a turn stopped 5 days before)
//            and LONG (two workspaces of long names, one that can't resume)
// A frame of restarttabs.html shares the world with its sibling: the top page's RSHARED holds RS and
// the activity store's stand-in, the first frame's, so both frames are tabs of one Workbench.
// Times are stamps (the payload's way), relative to when the page loaded: the Mac restarted 38
// minutes and 20 seconds before, so the ages read 38 for the 40 seconds a case may take.
(() => {
  const { SPACES } = OV;
  const T0 = Date.now(), MIN = 60000;
  const at = mins => new Date(T0 - mins * MIN - 20000).toISOString();
  const WORLD = new URLSearchParams(location.search).get('world') || 'typical';
  const BOOT = Math.floor((T0 - 38 * MIN - 20000) / 1000);
  const CARRY = 'This Mac restarted and ended your session in the middle of a turn. Carry on from where you stopped. The tool call that was running may not have finished: check what it left behind before you run it again.';
  const uuid = (hex8, n) => `${hex8}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  // STAGE is the status that puts a ticket at the stage of the mockup's index (shellutil.stageOf)
  const STAGE = [{ status: 'research' }, { status: 'research', next: 'gate: the plan' }, { status: 'implementing' }, { status: 'verifying' }, { status: 'awaiting-review' }, { status: 'pr-open' }];

  // row is a payload row (PLAN 2.1) from the mockup's made-up session: s.ago, s.youAgo and s.into in minutes
  function row(s, n) {
    const id = uuid(s.id, n), dir = s.other ? `/home/me/scratch/${s.repo}` : `${SPACES}/${s.key}/${s.repo}`, cut = s.kind === 'cut';
    return {
      id, name: s.name || (s.other ? 'claude-scratch' : `${s.key}-1`), label: s.label || '', ticket: s.other ? '' : s.key, key: s.key, title: s.title, role: s.other ? '' : 'ticket',
      workspace: s.other ? '/home/me/scratch' : `${SPACES}/${s.key}`, home: !s.other,
      state: 'stopped', resumedAs: '', kind: s.kind, doing: s.doing || '', lastActive: at(s.ago),
      prompt: s.you || '', promptAt: s.you ? at(s.youAgo) : '', reply: cut ? '' : s.agent || '', replyAt: cut || !s.agent ? '' : at(s.ago),
      cutAt: at(s.ago), stoppedAt: s.stoppedAt ? at(s.stoppedAt) : '', dir, dirShown: s.other ? `~/scratch/${s.repo}` : `~/ws/${s.key}/${s.repo}`, resume: `claude --resume ${id}`,
      cant: s.cant || '', cantWhy: s.cant === 'no-directory' ? `the conversation's directory, ${dir}, is gone, and claude --resume only continues it from there`
        : s.cant ? 'claude never wrote that conversation: it exited before the first prompt' : '',
      canStart: !!s.start,
    };
  }
  const S = (key, title, stage, kind, doing, youAgo, you, ago, agent, repo, id, more = {}) => ({ key, title, stage, kind, doing, youAgo, you, ago, agent, repo, id, ...more });
  const ALL = [
    S('PROJ-12', 'Export invoices as CSV', 2, 'cut', 'running Bash', 52, 'Run the full suite again and fix whatever the new paging test trips over, then show me the diff', 38, '', 'billing-api', '3f2a9c1e'),
    S('PROJ-18', 'Rate-limit the public search endpoint', 3, 'cut', 'writing its reply', 40, 'Yes, go with the token bucket. Keep the old header for one more release', 38, '', 'gateway', '9b41d07a'),
    S('PROJ-27', 'Move the report job to the worker queue', 2, 'cut', 'running Edit', 69, 'Looks right. Carry on with the migration and the worker wiring', 38, '', 'worker', '5c0e77b2'),
    S('PROJ-31', 'Show usage per seat on the plan page', 4, 'cut', '2 helpers running', 46, 'Send the review round: fix the three comments on the totals query', 38, '', 'web-app', 'a81f3d64'),
    S('PROJ-15', 'Cursor paging for the audit log', 1, 'wait', 'asked a question', 180, 'Plan it, and keep the page size configurable', 170, 'Which cursor should a page use: the created time, or the row id with the time as a tie-break?', 'audit', '1d9e42aa'),
    S('PROJ-9', 'Retry webhooks with backoff', 4, 'wait', 'turn ended', 360, 'Hand it off when QA is green', 300, 'The hand-off is ready: 2 PRs open, CI green on both, and the evidence is in the QA tab for your review', 'notifier', '7e3b10c9'),
    S('PROJ-22', 'Archive closed accounts after 90 days', 1, 'wait', 'plan waits for approval', 480, 'Research it and come back with a plan', 420, 'Approve the plan?', 'accounts', 'c2a6f581'),
    S('PROJ-24', 'Fix the timezone on exported reports', 3, 'wait', 'turn ended', 600, 'Check it on the QA env with a user in another timezone', 540, 'QA passed on all four cases. One thing to decide: should old exports be regenerated?', 'reports', '0b77e913'),
    S('PROJ-29', 'Warn before deleting a shared folder', 2, 'wait', 'asked a question', 1260, 'Start on the dialog', 1200, 'Should the warning list every member of the folder, or only how many there are?', 'web-app', 'e4d0a2b7'),
    S('nt-flaky-login-test', 'Find why the login test flakes', 0, 'wait', 'turn ended', 1440, 'Run it fifty times and tell me what differs when it fails', 1440, 'It fails 3 runs in 50, each time when the session cookie is read before the redirect lands', 'web-app', '6a12cc80'),
    S('nt-tidy-fixtures', 'Tidy the invoice fixtures', 0, 'idle', 'turn ended', 8640, 'Just the research for now', 8640, 'Research is written up in docs/research.md. Nothing else is needed from me until you pick a direction', 'billing-api', 'f0318e5d'),
    S('PROJ-7', 'Bulk invite from a CSV file', 5, 'idle', 'turn ended', 4320, 'Thanks, I will merge it after the freeze', 4320, 'Understood. Both PRs are approved and up to date with main', 'accounts', '2c94b6e1'),
    S('PROJ-20', 'Keyboard shortcuts for the inbox', 4, 'idle', 'turn ended', 2880, 'Leave it there until the reviewers answer', 2880, 'Leaving it as it is. I will pick the review comments up when you send a round', 'web-app', '8d5fa340'),
    S('nt-docs-paging', 'Document the paging contract', 1, 'idle', 'turn ended', 12960, 'Park this one for now', 12960, 'Parked. The outline is saved in docs/plan.md', 'docs', 'b7e21f09'),
  ];
  const CANT = [
    S('PROJ-33', 'Dark mode for the invoice PDF', 0, 'cant', '', 0, '', 45, '', 'billing-api', '4e8c1b22', { cant: 'no-conversation', start: true }),
    S('nt-spike-cache', 'Try a read-through cache', 0, 'cant', '', 0, '', 2880, '', 'gateway', 'd91a07f3', { cant: 'no-conversation', start: true }),
    S('PROJ-21', 'Remove the old export endpoint', 5, 'cant', '', 0, '', 5760, '', 'gateway', '33c5e8ab', { cant: 'no-directory', start: false }),
  ];
  // OTHER is a session of no ticket: a claude run in a scratch directory, its key the directory's name
  const OTHER = S('scratch', 'Sketch a faster CSV parser', 0, 'idle', 'turn ended', 200, 'Try a streaming parser and time it on the big fixture', 190, 'The streaming one is 4x faster on the big fixture; the numbers are in bench.txt', 'csv', '5a5a0c0d', { other: true });
  // SHARED are rows that share a key, each with the label the server tells it apart by (w129a): three
  // sessions of one ticket by their conversations' titles, two of a review space by their tmux names
  const PAGING = 'Cursor paging for the exports API';
  const SHARED = [
    S('PROJ-25', PAGING, 2, 'cut', 'running Bash', 50, 'Fix the paging test that fails on the last page', 38, '', 'exports', '25a10001', { name: 'PROJ-25-1', label: 'Fix the failing last-page paging test' }),
    S('PROJ-25', PAGING, 2, 'wait', 'asked a question', 130, 'Write up the new cursor for the API guide', 120, 'Should the guide show the cursor as opaque, or say what is in it?', 'exports', '25a10002', { name: 'PROJ-25-2', label: 'Document the cursor in the API guide' }),
    S('PROJ-25', PAGING, 2, 'idle', 'turn ended', 2000, 'Answer the review round on the totals', 1990, 'All three comments are answered and pushed', 'exports', '25a10003', { name: 'PROJ-25-3', label: 'Answer the review round on the totals' }),
    S('review-proj-30', 'Review the cache warmup change', 0, 'wait', 'turn ended', 300, 'Review it for the warmup order', 290, 'Two findings are drafted for you to read', 'cache', '30b20001', { name: 'review-proj-30-1', label: 'review-proj-30-1' }),
    S('review-proj-30', 'Review the cache warmup change', 0, 'idle', 'turn ended', 3000, 'Review it for the warmup order', 2990, 'Nothing more to add', 'cache', '30b20002', { name: 'review-proj-30-2', label: 'review-proj-30-2' }),
  ];
  // ALIKE are three sessions of one ticket whose conversations' titles share their first words: cut
  // to a narrow row's room they read alike, and the row's number shows beside the key (w129b2)
  const ALIKE = ['invoices', 'credit notes', 'refunds'].map((what, i) => S('PROJ-40', 'Paging for every export', 2, i === 1 ? 'idle' : 'wait', i === 1 ? 'turn ended' : 'asked a question', 200 + i, `Fix the paging test for the ${what} export`, 190 + i,
    `Done for the ${what}: the test pages to the end now`, 'exports', `40d4000${i + 1}`, { name: `PROJ-40-${i + 1}`, label: `Fix the paging test for the export of ${what}` }));
  // STALE is a session whose last turn stopped without a reply 5 days before the restart (w129a's
  // stoppedAt): the server reads it as idle, and nothing carries it on
  const STALE = S('PROJ-46', 'Retry the nightly ledger sync', 3, 'idle', 'last turn stopped without a reply', 7210, 'Rerun the sync and tell me what failed', 38, '', 'ledger', '46c0ffee', { stoppedAt: 7200 });
  // LONG are two sessions of workspaces whose names run long (w130b): cut in a narrow row, their whole
  // words in its tooltip, and whole in the preview's head; the second can't resume
  const LONG = [
    S('scratch-invoices-export-cursor-paging-migration', 'Page the invoices export by cursor', 2, 'wait', 'asked a question', 90, 'Which column should the cursor page on?', 80,
      'created_at alone repeats, so I propose paging on (created_at, id)', 'billing-api', '5ca1ab1e'),
    S('scratch-ledger-nightly-sync-retry-backoff-rework', 'Back off the nightly sync retries', 0, 'cant', '', 0, '', 4320, '', 'ledger', '1ed6e7b0', { cant: 'no-directory', start: false }),
  ];
  const pick = keys => keys.map(k => ALL.find(s => s.key === k));
  const TYPICAL = pick(['PROJ-12', 'PROJ-18', 'PROJ-15', 'PROJ-9', 'nt-tidy-fixtures']);
  const MADE = { typical: TYPICAL, long: ALL, cant: [...TYPICAL, ...CANT], answered: TYPICAL, oneLeft: TYPICAL, shared: [TYPICAL[0], ...SHARED, ...ALIKE, STALE, ...LONG], other: [...TYPICAL.slice(0, 4), OTHER], none: [] }[WORLD] || TYPICAL;

  const made = () => {
    const rec = {
      boot: BOOT, at: new Date(BOOT * 1000).toISOString(), answered: '', answer: '', job: '', ended: MADE.length, carryPrompt: CARRY,
      sessions: MADE.map(row),
    };
    if (WORLD === 'answered') Object.assign(rec, { answered: at(30), answer: 'not-now' });
    if (WORLD === 'oneLeft') rec.sessions.forEach((r, i) => { if (i < 4) Object.assign(r, { state: 'resumed', resumedAs: `${r.key}-2` }); });
    return rec;
  };

  // RS is the world as a case reads and moves it: the record (null for none), the calls, the job and
  // how each part of it ends (outcome, by conversation id or by key: {error, text} fails it, anything
// else resumes it)
  const SH = window.parent !== window && window.parent.RSHARED ? window.parent.RSHARED : null;
  window.RS = (SH && SH.RS) || {
    WORLD, rec: MADE.length ? made() : null, more: [], calls: [], job: null, tmuxDown: false, holdAnswer: false, held: [], outcome: {},
    madeOf: key => MADE.find(s => s.key === key) || null,
  };
  if (SH) SH.RS = RS;
  RS.SHARED = [...SHARED, ...ALIKE, STALE, ...LONG];
  const view = () => (RS.rec && RS.rec.sessions.some(r => r.state === 'stopped') ? JSON.parse(JSON.stringify(RS.rec)) : null);

  // the dashboard behind the dialog: each session's ticket with its space, at its stage, and its
  // session stopped (an agent session whose process is gone, as Home's Stopped rows have it)
  function behind(d) {
    for (const s of [...MADE, ...RS.more].filter(x => !x.other)) {
      const noTicket = s.key.startsWith('nt-'), path = `${SPACES}/${s.key}`, st = STAGE[s.stage] || STAGE[0];
      if (!d.tickets.some(t => t.key === s.key)) {
        d.tickets.push({ key: s.key, title: s.title, ...(noTicket ? { noTicket: true } : { type: 'Story' }), status: st.status, column: 'in-progress', ...(st.next ? { next: st.next } : {}),
          lastActivity: at(s.ago), space: { path, exists: s.cant !== 'no-directory' || !!s.start }, repos: [{ name: s.repo }] });
      }
      if (!d.spaces.some(x => x.key === s.key)) d.spaces.push({ key: s.key, path, projectId: s.key.toLowerCase() });
    }
    d.restart = view();
    return d;
  }

  let firstDash = '';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  // answer stamps the restart answered once: the first answer stays (the tracker's write-once)
  function answer(boot, how) {
    if (!RS.rec || boot !== RS.rec.boot) return false;
    if (!RS.rec.answered) Object.assign(RS.rec, { answered: new Date().toISOString(), answer: how });
    return true;
  }
  const rowOf = id => (RS.rec ? RS.rec.sessions.find(r => r.id === id) : null) || null;
  const settled = r => r.state === 'resumed';
  const resumable = r => !!r && r.state === 'stopped' && r.kind !== 'cant';
  const running = () => !!RS.job && RS.job.state === 'running';
  const F = () => window.FAKE;
  const put = () => { const f = F(), i = f.records.findIndex(r => r.id === RS.job.id); if (i >= 0) f.records[i] = RS.job; else f.records.unshift(RS.job); f.changed(); };

  // resume answers POST /api/restart/resume as the route does, in its order: 400, 409 stale, 409
  // nothing, 503, then the job, joined while one runs (its own ids ignored)
  function resume(b) {
    const ids = Array.isArray(b.ids) ? b.ids : [];
    if (!ids.length) return json({ error: 'name the conversations to resume in ids' }, 400);
    if (ids.some(id => !UUID.test(String(id)))) return json({ error: `not a claude session id: "${ids.find(id => !UUID.test(String(id)))}"` }, 400);
    if (!RS.rec || b.boot !== RS.rec.boot) return json({ error: 'stale' }, 409);
    if (!ids.some(id => resumable(rowOf(id)))) return json({ error: 'nothing' }, 409);
    if (RS.tmuxDown) return json({ error: 'tmux is not ready' }, 503);
    answer(b.boot, 'resume');
    if (running()) { RS.rec.job = RS.job.id; return json({ job: RS.job }, 202); }
    const n = ids.length, t = Date.now(), key = id => (rowOf(id) || {}).key || id;
    RS.job = {
      id: `job-restart-${RS.calls.length}`, kind: 'job', state: 'running', key: '', text: n === 1 ? `Resuming ${key(ids[0])}` : `Resuming ${n} sessions`,
      at: t, changed: t, until: 0, seen: false, can: { undo: false, stop: false, retry: false },
      job: { name: 'sessions.resume', of: n, usually: n * 3000, parts: ids.map(id => ({ key: id, text: key(id), state: 'queued' })) },
      place: { view: 'home', ref: 'restart' }, go: { label: 'Open', view: 'home' },
    };
    RS.rec.job = RS.job.id;
    RS.carry = !!b.carry;
    RS.carried = new Set();
    put();
    return json({ job: RS.job }, 202);
  }

  // RS.step moves the job on by one: the next part not settled goes running ("Starting…"), or the
  // running one ends as RS.outcome has it; with every part settled the job ends. It answers whether
  // anything moved.
  RS.step = () => {
    if (!running()) return false;
    const j = RS.job, parts = j.job.parts, t = Date.now(), now = parts.find(p => p.state === 'running');
    if (now) {
      const r = rowOf(now.key), o = RS.outcome[now.key] || RS.outcome[r ? r.key : now.key] || {};
      if (!r) Object.assign(now, { state: 'failed', error: 'error', text: "Not one of this restart's sessions" });
      else if (settled(r)) Object.assign(now, { state: 'done', text: 'Already resumed' });
      else if (o.error) Object.assign(now, { state: 'failed', error: o.error, text: o.text || (o.error === 'no-directory' ? `Its directory is gone: ${r.dir}` : o.error === 'no-conversation' ? 'No conversation to resume' : 'it did not start') });
      else {
        const carried = RS.carry && r.kind === 'cut';
        if (carried) RS.carried.add(now.key);
        Object.assign(now, { state: 'done', text: `Resumed in ${r.key}-2${carried ? ', told to carry on' : ''}` });
        Object.assign(r, { state: 'resumed', resumedAs: `${r.key}-2` });
      }
      j.job.n = parts.filter(p => p.state === 'done').length;
    } else {
      const next = parts.find(p => p.state === 'queued');
      if (next) { Object.assign(next, { state: 'running', text: 'Starting…' }); j.job.step = `Resuming ${(rowOf(next.key) || {}).key || next.key}`; } else end();
    }
    j.changed = t;
    put();
    return true;
  };
  // end is the job's end as restartEnd has it
  function end() {
    const j = RS.job, parts = j.job.parts, t = Date.now(), failed = parts.filter(p => p.state !== 'done'), done = parts.length - failed.length;
    const carried = RS.carried.size, key = p => (rowOf(p.key) || {}).key || p.key;
    j.job.result = { boot: RS.rec.boot, results: parts.map(p => ({ id: p.key, key: key(p), state: p.state, name: p.state === 'done' ? `${key(p)}-2` : '', error: p.error || '', carried: RS.carried.has(p.key) })) };
    delete j.job.step;
    Object.assign(j, { ended: t, changed: t });
    if (!failed.length) Object.assign(j, { state: 'done', text: `Resumed ${done} session${done === 1 ? '' : 's'}`, also: carried ? `${carried} told to carry on` : '' });
    else {
      const refused = failed.every(p => p.error === 'no-conversation' || p.error === 'no-directory');
      const also = `${key(failed[0])}: ${failed[0].text}${failed.length > 1 ? ` and ${failed.length - 1} more` : ''}${refused ? '; nothing left that a retry can resume' : ''}`;
      Object.assign(j, { state: 'failed', text: `${done} of ${parts.length} resumed`, also, can: { undo: false, stop: false, retry: !refused } });
    }
  }
  // RS.play steps the job to its end
  RS.play = () => { while (RS.step()) { /* a part at a time */ } };
  RS.release = () => { for (const go of RS.held.splice(0)) go(); };
  // RS.fresh is another restart: the world's record afresh, shift seconds later, with no job, and the
// rows of more after the world's ({key, title, stage, kind, doing, youAgo, you, ago, agent, repo, id, more}
// as the made-up sessions above, or the sessions themselves, RS.SHARED's)
  RS.fresh = (shift = 60, more = []) => {
    const r = made();
    RS.more = more.map(m => ({ ...S(m.key, m.title, m.stage, m.kind, m.doing, m.youAgo, m.you, m.ago, m.agent, m.repo, m.id, m.more), ...m }));
    r.sessions.push(...RS.more.map((m, i) => row(m, r.sessions.length + i)));
    Object.assign(r, { boot: r.boot + shift, at: new Date((r.boot + shift) * 1000).toISOString(), ended: r.sessions.length });
    RS.rec = r; RS.job = null; return r;
  };
  // RS.row is the record's row of a key
  RS.row = key => (RS.rec ? RS.rec.sessions.find(r => r.key === key) : null) || null;

  const served = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname;
    // the dashboard behind it as first read: the stubs under it stamp their times from each read's
    // now, where the server's stay put, so every payload would change Home and the inventory and
    // hide whether the restart's own change draws them
    if (key === 'GET /api/dashboard') { const d = await (await served(url, opts)).json(); firstDash = firstDash || JSON.stringify(d); return json(behind(JSON.parse(firstDash))); }
    if (key === 'POST /api/restart/answer' || key === 'POST /api/restart/resume') {
      const body = JSON.parse(opts.body || '{}');
      RS.calls.push({ key, body });
      if (key === 'POST /api/restart/resume') return resume(body);
      if (body.answer !== 'not-now') return json({ error: `answer is not-now, not "${body.answer}"` }, 400);
      if (RS.holdAnswer) await new Promise(go => RS.held.push(go));
      return answer(body.boot, body.answer) ? json({ ok: true }) : json({ error: 'stale' }, 409);
    }
    return served(url, opts);
  };
})();
