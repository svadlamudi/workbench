'use strict';
// planqastub.js: the routes plan.html's and qa.html's app reads beyond overviewstub.js's, answered
// over its fetch: ACME-12's research doc, being written, and its plan with a flow and three
// decisions (test/fixtures/plan-proj-12.md under ACME-12's key); ACME-12's captures and QA reports,
// run 4 live on its sandbox, run 3 done on the dev env; ACME-14's hand-off
// (test/fixtures/handoff-proj-12.md). PQ.asked keeps each CB.asks.answer call the cases make; PQ.fail
// makes it answer failed.
(() => {
  const sync = rel => { const x = new XMLHttpRequest(); x.open('GET', new URL(rel, document.baseURI).href, false); x.send(); return x.responseText; };
  const iso = mins => new Date(Date.now() - mins * 60000).toISOString();
  const DOCS = '/home/me/ws/ACME-12/docs';
  const plan = sync('../test/fixtures/plan-proj-12.md').replace(/PROJ-12/g, 'ACME-12');
  const research = '# Why a non-admin customer gets stuck today\n\nSign-in asks for delegated scopes only an admin can grant.\n\nAgents: 3 of 4 done\n\n' +
    plan.slice(plan.indexOf('```flow'), plan.indexOf('```', plan.indexOf('```flow') + 7) + 3) + '\n\n## What sign-in asks for today\n\nThe delegated scopes.\n\n## Where it stops\n\nAt the consent screen.\n';
  const handoff = sync('../test/fixtures/handoff-proj-12.md').replace(/PROJ-12/g, 'ACME-14');
  const PLANS = {
    'ACME-12-consent-plan.md': { markdown: plan, modified: iso(2) },
    'ACME-12-research.md': { markdown: research, modified: iso(1), research: true },
  };
  const qa4 = `# ACME-12 QA 4\nRun: 4\nVerdict: running\n\n## Build and deploy\nEnvironment: sandbox sv-acme1\n\n## Criteria\n| ID | Criterion | Verdict | Evidence | Artifacts |\n|---|---|---|---|---|\n` +
    '| R-01 | Requirements note + Approve as admin | PASS | QA run 4 capture | acme-12_after_requirements.png |\n| R-02 | Button goes to the org consent | PASS | QA run 4 redirect | acme-12_after_approved.png |\n' +
    '| R-03 | State validated; Approved screen | running | QA run 4 | |\n| R-04 | Non-admin goes to the client list | waits for env | needs a real sign-in | |\n';
  const qa3 = '# ACME-12 QA 3\nRun: 3\nVerdict: PASS\n\n## Build and deploy\nEnvironment: dev\n\n## Criteria\n| ID | Criterion | Verdict | Artifacts |\n|---|---|---|---|\n| R-01 | Requirements note | PASS | acme-12_after_old_flow.png |\n';
  const art = (name, kind, type, mins) => ({ name, path: `${DOCS}/qa/${name}`, url: `/api/artifacts/file?key=ACME-12&name=${name}`, thumbs: false, type, kind, size: 1000, modified: iso(mins) });
  const LISTING = {
    key: 'ACME-12', folders: [`${DOCS}/qa`], spaceFolder: `${DOCS}/qa`, unreadable: [], more: false, skipped: [], feedback: [], handoff: null,
    artifacts: [art('acme-12_after_approved.png', 'image', 'image/png', 5), art('acme-12_after_requirements.png', 'image', 'image/png', 6),
      art('acme-12_after_flow.webm', 'video', 'video/webm', 7), art('acme-12_before_requirements.png', 'image', 'image/png', 90), art('acme-12_after_old_flow.png', 'image', 'image/png', 85)],
    reports: [{ name: 'ACME-12-qa-4.md', path: `${DOCS}/ACME-12-qa-4.md`, markdown: qa4, modified: iso(4), round: 4 }, { name: 'ACME-12-qa-3.md', path: `${DOCS}/ACME-12-qa-3.md`, markdown: qa3, modified: iso(80), round: 3 }],
    runs: [{ run: 4, name: 'ACME-12-qa-4.md', env: 'sandbox sv-acme1', live: { run: 4, checked: 2, total: 4 } }, { run: 3, name: 'ACME-12-qa-3.md', env: 'dev' }],
  };
  window.PQ_LISTING = LISTING; // qacases.js changes what the server lists (another report, no captures)
  const answer = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const plans = () => Object.entries(PLANS).map(([name, p]) => ({ name, path: `${DOCS}/${name}`, modified: p.modified, size: p.markdown.length, ...(p.research ? { research: true } : {}) }));
  const ROUTES = {
    'GET /api/tickets/plans': q => {
      if (q.get('key') !== 'ACME-12') return { plans: [] };
      const name = q.get('name'), p = name && PLANS[name];
      return p ? { plans: plans(), plan: { name, path: `${DOCS}/${name}`, modified: p.modified, size: p.markdown.length, markdown: p.markdown } } : { plans: plans() };
    },
    'GET /api/tickets/docs': q => ({ handoff: q.get('key') === 'ACME-14' ? { name: 'ACME-14-review.md', path: '/home/me/ws/ACME-14/docs/ACME-14-review.md', markdown: handoff, modified: iso(30) } : null,
      brief: null, feedback: [], qa: [], plans: [], research: [] }),
    'GET /api/artifacts': q => (q.get('key') === 'ACME-12' ? LISTING : { ...LISTING, key: q.get('key'), artifacts: [], reports: [], runs: [] }),
  };
  // f22plan/plan: a page that sets window.PQ_REVIEW before this stub (plan.html) gets the review of
  // ACME-12's space, with comments on its plan (a draft and one sent under headings, a resolved one, an
  // outdated one) and one on its research doc; PQ.plans = 'none' lists no plan, 'fail' fails the read
  // of a plan's text, and PQ.touch() makes the plan changed on disk.
  const SPACE = '/home/me/ws/ACME-12';
  const planLines = plan.split('\n'), lineOf = text => planLines.findIndex(l => l === text) + 1;
  const cm = (id, name, text, status, round, body) => { const at = name === 'ACME-12-consent-plan.md' ? lineOf(text) : 1;
    return { id, kind: 'doc', doc: { key: 'ACME-12', name, role: 'plan', heading: '' }, file: '', side: '', start: at, end: at, anchor: text, body, status, round, created: iso(30), updated: iso(30) }; };
  const REVIEW = { workspace: SPACE, key: 'ACME-12', round: 2, edited: [], committed: [], rounds: [], comments: [
    cm('p3', 'ACME-12-consent-plan.md', '1. Build it.', 'resolved', 1, 'Name the files it touches.'),
    cm('p2', 'ACME-12-consent-plan.md', '### D1 Approval age', 'submitted', 1, 'Is seven days enough for a large customer?'),
    cm('p1', 'ACME-12-consent-plan.md', '## Approach', 'draft', 0, 'Say why not per-user consent.\n\n#### Why\n- it caps the `http.MaxBytesReader` body'),
    { ...cm('p4', 'ACME-12-consent-plan.md', 'A line that is gone.', 'outdated', 1, 'This line went.'), start: 4, end: 4, resolution: { did: 'Folded it into the step above.' } },
    cm('r1', 'ACME-12-research.md', '# Why a non-admin customer gets stuck today', 'draft', 0, 'A comment on the research.'),
  ] };
  if (window.PQ_REVIEW) ROUTES['GET /api/reviews'] = () => REVIEW;
  const listPlans = ROUTES['GET /api/tickets/plans'];
  const overview = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname;
    if (key === 'GET /api/tickets/plans' && window.PQ && PQ.plans === 'slow') await new Promise(r => { PQ.release = r; }); // held until PQ.release()
    if (key === 'GET /api/tickets/plans' && window.PQ && PQ.plans === 'none') return answer({ plans: [] });
    if (key === 'GET /api/tickets/plans' && window.PQ && PQ.plans === 'fail' && u.searchParams.get('name')) return new Response(JSON.stringify({ error: 'the disk did not answer' }), { status: 500 });
    if (ROUTES[key]) { CALLS.push(key + u.search); return answer(ROUTES[key](u.searchParams)); }
    return overview(url, opts);
  };
  // PQ.longAsk(on) gives the plan's decisions answers that are sentences (140 characters and more), or
  // its own back.
  const LONG = [['Accept any age', 'Report success with a Warn, keep the undeleted old files on the post, charge the hit to the next run and say in the summary which files stayed behind'],
    ['Max 7 days', 'Keep it a failure so the model retries; fix only the mention count and leave the old files where they are until the owner decides what to do with them'],
    ['Same hint there too', 'Show the same hint on the single-client screen too, worded as on the list, so a customer who lands there first reads one message and one way out'],
    ['No hint', 'Show no hint there: the single-client screen stays as quiet as it is today, and the list is the one place that explains why an admin has to approve']];
  const longAsk = (on = true) => { const p = PLANS['ACME-12-consent-plan.md']; for (const [a, b] of LONG) p.markdown = on ? p.markdown.replace(`) ${a} —`, `) ${b} —`).replace(`- ${a} —`, `- ${b} —`) : p.markdown.replace(b, a); p.modified = new Date().toISOString(); };
  window.PQ = { listing: LISTING, asked: [], plans: '', touch: () => { PLANS['ACME-12-consent-plan.md'].modified = new Date().toISOString(); PLANS['ACME-12-consent-plan.md'].markdown += '\nA line added.\n'; }, longAsk, listPlans };
  PQ.review = REVIEW; PQ.space = SPACE; PQ.cm = cm; // plancases.js adds and takes comments (MO-panes-6)
  document.addEventListener('cb:ready', () => {
    CB.asks.answer = async a => { PQ.asked.push(JSON.parse(JSON.stringify(a))); return { status: PQ.fail ? 'failed' : 'delivered' }; };
  });
})();
