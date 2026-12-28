'use strict';
// restarttabscases.js: the restart dialog (restart.js) in two tabs of one Workbench (PLAN 4.8), run in
// restarttabs.html: frames A and B of restart.html?tab= on one shared world (RSHARED), C loaded later.
//   both open it by itself; Not now in A closes B on its next payload, with no second answer posted;
//   C, loaded after the answer, does not open it and shows Home's "Resume stopped…"
//   another restart: B and C open it again; Resume in B starts the one job, C closes on its next
//   payload, and C's own POST joins that job rather than making a second
// It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const SH = window.RSHARED;

  // tab loads a frame of restart.html as a tab named name, and answers its window once the app is up
  async function tab(name) {
    const f = document.createElement('iframe');
    f.src = `restart.html?world=typical&tab=${name}`;
    document.body.appendChild(f);
    await until(() => f.contentWindow && f.contentWindow.READY && f.contentWindow.CB && f.contentWindow.CB.restart && f.contentWindow.CB.dash.data(), 30000, `tab ${name} is up`);
    return f.contentWindow;
  }
  const dialog = w => w.document.querySelector('.modal.rs:not(.mo-ghost)');
  const opened = w => !!dialog(w) && !!dialog(w).querySelector('.rs-prev h3');
  const posted = what => SH.RS.calls.filter(c => c.key === `POST /api/restart/${what}`);
  const payload = async w => { await w.CB.dash.refresh(); };
  const jobs = () => SH.FAKE.records.filter(r => r.kind === 'job' && r.job && r.job.name === 'sessions.resume');

  async function run() {
    const A = await tab('A'), B = await tab('B');
    await until(() => opened(A) && opened(B), 20000, 'both tabs open it by itself');
    check('Several tabs: both tabs open it by itself on the first payload', [opened(A), opened(B)], [true, true]);
    dialog(A).querySelector('.wm-ft .btn.cancel').click();
    await until(() => posted('answer').length === 1, 5000, "A's answer lands");
    check('Several tabs: Not now in A closes A and answers once', [!!dialog(A), posted('answer').map(c => c.body.answer)], [false, ['not-now']]);
    const wasB = dialog(B);
    await payload(B);
    check("Several tabs: B's next payload closes it silently, no second answer posted", [!!dialog(B), wasB.isConnected, posted('answer').length, posted('resume').length], [false, false, 1, 0]);
    const C = await tab('C');
    await payload(C);
    await sleep(200);
    C.CB.shell.tabs.show('home');
    await until(() => C.document.querySelector('.hm-again'), 10000, 'C shows Resume stopped…');
    check('Several tabs: C, loaded after the answer, does not open it, and Home shows Resume stopped…', [!!dialog(C), !!C.document.querySelector('.hm-again')], [false, true]);

    // another restart: B and C both open it; Resume in B is the one job
    SH.RS.fresh(60);
    await payload(B);
    await payload(C);
    await until(() => opened(B) && opened(C), 10000, 'B and C open it for the new restart');
    check('Several tabs: another restart opens it again in B and in C', [opened(B), opened(C), !!dialog(A)], [true, true, false]);
    const go = dialog(B).querySelector('.wm-ft .btn.ok');
    await until(() => !go.hasAttribute('data-guarded'), 3000, "B's guard ends");
    go.click();
    await until(() => posted('resume').length === 1 && go.textContent === 'Resuming…', 5000, 'B resumes');
    const wasC = dialog(C);
    await payload(C);
    check("Several tabs: Resume in B runs the job there; C's next payload closes C silently", [go.textContent, !!dialog(C), wasC.isConnected, posted('answer').length], ['Resuming…', false, false, 1]);
    const res = await C.fetch('/api/restart/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ boot: SH.RS.rec.boot, ids: [SH.RS.rec.sessions[2].id], carry: false, cols: 80, rows: 24 }) });
    const body = await res.json();
    check("Several tabs: C's own POST while it runs joins B's job: one job", [res.status, body.job && body.job.id === SH.RS.job.id, jobs().length, jobs().map(r => r.state)], [202, true, 1, ['running']]);
    for (const w of [A, B, C]) if (w.ERRORS && w.ERRORS.length) OUT.error = [OUT.error, ...w.ERRORS].filter(Boolean).join('\n');
  }

  addEventListener('DOMContentLoaded', async () => {
    try { await run(); } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
