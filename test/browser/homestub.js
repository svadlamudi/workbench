'use strict';
// homestub.js: what home.html adds to overviewstub.js's server: the asks of GET
// /api/asks (a QA decision on ACME-14 asked 30 h ago, before its hand-off, with three options and an explainer, a plan of two
// decisions on nt-tidy-docs asked 3 h ago, an ask on ACME-14 no longer needed, and a 300-character question on web), POST
// /api/asks/answer, which answers delivered and records each body in ANSWERS, and POST
// /api/asks/dismiss. ACME-12's waiting session is the third ask, derived from the dashboard, and
// ACME-15's gate (DASH_TWEAKS) the fourth: a ticket with no workspace and no session. GET /api/inbox
// answers INBOX: five open PRs of yours, one on each rung of the merge ladder (a draft on Drafts), the
// ready one ACME-14's. GET /api/envs/all answers one staging environment, GET /api/today/history
// two tickets shipped today, and GET /api/activity the records a case puts in ACT.
(() => {
  const { P } = OV;
  const ago = mins => new Date(Date.now() - mins * 60000).toISOString();
  const opt = (label, detail, recommended = false) => ({ label, detail, ...(recommended ? { recommended } : {}) });
  window.ASKS = [
    { id: 's-gap', workspace: P.a14, key: 'ACME-14', kind: 'decision', title: 'Non-admin path untested: QA it, or ship with the gap noted?', ref: 'R-04', askedBy: 'QA agent',
      context: 'R-04 · QA agent · QA run 10 PARTIAL', since: ago(30 * 60), state: 'open', delivery: 'message', explainer: '## What was verified\n\nAn admin account only.',
      options: [opt('Accept the gap', 'ship; the PR says R-04 is untested', true), opt('QA a non-admin', 'sandbox window, ~20 min'), opt('Ask the agent', 'why not tested?')] },
    { id: 's-plan', workspace: P.nt, key: 'nt-tidy-docs', kind: 'decision', title: 'Plan v2: 2 decisions', askedBy: 'planner agent', since: ago(180), state: 'open', delivery: 'message',
      questions: [
        { id: '1', text: 'Where does the retry ceiling live?', options: [opt('Per account', 'One noisy account cannot starve the others.', true), opt('Global', 'Simpler, but one slow account slows everyone.')] },
        { id: '2', text: 'How long to back off after a 429?', options: [opt('Honour Retry-After', 'Wait as long as the API asks.', true), opt('Our own schedule', '1, 2, 4, 8 s.')] },
      ] },
    { id: 's-long', workspace: P.web, key: 'web', kind: 'question', askedBy: 'agent', since: ago(20), state: 'open', delivery: 'message',
      title: 'The exporter now streams rows in batches of five hundred. ' + 'It keeps the old column order so that the finance sheet does not break when it is read back. '.repeat(3) + 'Should the new index go in with this change or in its own?' },
    { id: 's-v1', workspace: P.a14, key: 'ACME-14', kind: 'question', title: 'Use the v1 client?', since: ago(400), state: 'obsolete', obsoleteWhy: 'plan v2 settled it' },
  ];
  const pr = (repo, n, ticket, over = {}) => ({ url: `https://github.com/acme/${repo}/pull/${n}`, repo: `acme/${repo}`, number: n, title: `${ticket}: change ${n}`, ticket, state: 'OPEN',
    reviewDecision: 'REVIEW_REQUIRED', checks: 'green', mergeState: 'BLOCKED', reasons: [], since: ago(120), ...over });
  window.INBOX = { fetchedAt: ago(1), requested: [], replied: [], quiet: [], mine: [
    pr('api', 41, 'ACME-14', { reviewDecision: 'APPROVED', approved: true, mergeState: 'CLEAN', reasons: [{ code: 'ready-to-merge' }] }),
    pr('web', 88, 'ACME-12', { reviewDecision: 'APPROVED', approved: true, reasons: [{ code: 'unanswered', n: 2, who: ['rev-b'] }] }),
    pr('api', 52, 'ACME-90', { checks: 'red', mergeState: 'DIRTY', reasons: [{ code: 'ci-failed' }, { code: 'conflict' }] }),
    pr('lib', 7, 'ACME-91', { reasons: [{ code: 'waiting-review' }] }),
    pr('lib', 9, 'ACME-92', { draft: true }),
  ] };
  window.ANSWERS = [];
  // DASH_TWEAKS change the dashboard each poll serves: ACME-15, researched with no space or session,
  // waits at its gate (asked 10 min ago); a case may push more.
  window.DASH_TWEAKS = [d => {
    d.tickets.push({ key: 'ACME-15', title: 'Paginate the payments list', status: 'research', column: 'in-progress', next: 'gate: the plan, the cursor and the page size',
      lastActivity: ago(GATE_AGO), space: { path: '', exists: false }, repos: [] });
    // ACME-12's session has a transcript to read (GET /api/sessions/transcript below)
    const s12 = d.sessions.find(s => s.id === 's12');
    if (s12) s12.tmux = { ...(s12.tmux || {}), claudeSession: '0a1b2c3d-1111-4222-8333-444455556666' };
  }];
  window.GATE_AGO = 10;
  // ACT is GET /api/activity's list, which a case may fill ({rev, records}); ACT.acts keeps the
  // actions posted on its records
  window.ACT = { rev: 1, records: [], acts: [] };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const served = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    const key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname;
    if (key === 'GET /api/inbox') return json(INBOX);
    if (key === 'GET /api/activity') return u.searchParams.get('rev') === String(ACT.rev) ? new Response(null, { status: 304 }) : json({ rev: ACT.rev, now: Date.now(), records: ACT.records });
    if (key.startsWith('POST /api/activity/')) { ACT.acts.push(key); return json({ rev: ACT.rev }); }
    // Today's list: one task done, one open with a deadline, so its checkboxes and deadline chip are drawn
    if (key === 'GET /api/today/tasks') {
      const day = u.searchParams.get('day') || new Date().toISOString().slice(0, 10), t = (id, text, more) => ({ id, text, ref: { ticket: '', pr: '' }, source: 'typed', suggestion: '', done: false, doneAt: '', created: ago(60), carriedFrom: '', carried: 0, resources: [], ...more });
      return json({ day, items: [t('t1', 'Draft the exporter plan', { done: true, doneAt: ago(30) }), t('t2', 'Reply to ops about the retry budget', { due: day })], hidden: [], carriedFrom: '', updated: ago(5), readOnly: false, duplicate: '' });
    }
    if (key === 'GET /api/envs/all') return json({ workspaces: [{ workspace: P.a14, key: 'ACME-14', envs: [{ name: 'staging', kind: 'staging', status: 'ready', url: 'https://staging.example.test' }] }], sandboxes: [] });
    if (key === 'GET /api/today/history') { const day = new Date().toISOString().slice(0, 10); return json({ day, days: [{ day, shipped: 2 }] }); }
    if (key === 'GET /api/sessions/transcript') return json({ id: new URL(url, location.href).searchParams.get('id'), size: 1, modified: 'x', prs: [], messages: [{ role: 'assistant', at: ago(3), text: 'Ran the migration dry run.' }] });
    if (key === 'GET /api/asks') return json({ asks: ASKS.filter(a => a.state !== 'answered') });
    if (key === 'GET /api/dashboard') return json(DASH_TWEAKS.reduce((d, fn) => fn(d) || d, await (await served(url, opts)).json()));
    if (key === 'POST /api/asks/answer') {
      const body = JSON.parse(opts.body);
      ANSWERS.push(body);
      for (const a of ASKS) if (body.ids.includes(a.id)) a.state = 'answered';
      return json({ status: 'delivered', name: 'acme', mode: 'message' });
    }
    if (key === 'POST /api/asks/dismiss') {
      const { id } = JSON.parse(opts.body);
      const at = ASKS.findIndex(a => a.id === id);
      if (at < 0) return json({ error: 'no ask' }, 404);
      ASKS.splice(at, 1);
      return json({ removed: true });
    }
    return served(url, opts);
  };
})();
