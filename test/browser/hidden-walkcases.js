'use strict';
// hidden-walkcases.js: the hidden-buttons sweep (w127e) on the Walkthrough pane, run in
// hidden-walk.html (run.mjs). Under the saved walkthroughs Generate… keeps its place: on while it
// can run, off saying why while the workspace's walkthrough cannot be looked for, or its last run
// failed (the notice above offers Try again), and a click on it then opens no dialog. Two
// walkthroughs are saved before the pane loads. It writes {cases: [{label, ok, got, want}], error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label: `w127e: ${label}`, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const $1 = s => document.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const off = el => (el ? [words(el), el.disabled === true, el.title] : null);
  const gen = () => $1('#rpWalk .wk-more .tp-btn');
  const dlg = () => $1('.modal.wk-gen');
  const encoded = t => JSON.stringify({ title: t, steps: [{ title: 'A', file: 'api/export.go', lines: '1', note: 'x' }] });
  WSRV.tours = [{ id: 't1', title: 'How the export pages', encoded: encoded('How the export pages'), steps: 1, project: 'acme-12', created: new Date().toISOString() },
    { id: 't2', title: 'How the dialog closes', encoded: encoded('How the dialog closes'), steps: 1, project: 'acme-12', created: new Date().toISOString() }];
  // DOWN, while set, answers GET /api/walkthrough/current 500 with it
  let DOWN = 'the server is restarting';
  const real = window.fetch;
  window.fetch = async (url, opts) => (DOWN && /\/api\/walkthrough\/current/.test(String(url))
    ? new Response(JSON.stringify({ error: DOWN }), { status: 500, headers: { 'Content-Type': 'application/json' } }) : real(url, opts));

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => window.READY && CB.ws.dashData() && S.pid === 'acme-12', 30000, 'the app is ready');
      CB.panes.show('walkthrough');

      // ---- the workspace's walkthrough cannot be looked for (the server down from the first)
      await until(() => !!gen() && gen().disabled, 10000, 'Generate… off as the look fails');
      check('the look for its walkthrough failed: Generate… keeps its place, off, saying why', off(gen()), ['Generate…', true, 'Cannot look for a walkthrough: Try again above']);
      gen().click();
      await sleep(150);
      check('a click on it opens no dialog', !!dlg(), false);
      DOWN = '';
      [...document.querySelectorAll('#wtStatus .tp-btn')].find(b => words(b) === 'Try again').click();
      await until(() => !!gen() && !gen().disabled, 10000, 'Generate… on again');
      check('looked for again: under the saved walkthroughs, Generate… on', [words(gen()), gen().disabled], ['Generate…', false]);

      // ---- the last run failed
      gen().click();
      await until(() => !!dlg(), 5000, 'the Generate dialog');
      $1('.modal.wk-gen .ok').click();
      await until(() => WSRV.gens === 1, 5000, 'the run asked');
      await sleep(100);
      WSRV.end();
      await until(() => !!$1('#wtStatus .pa-err') && !!gen(), 10000, 'the run fails, Generate… under the saved ones');
      check('the last run failed: Generate… keeps its place, off, saying why; the notice above offers Try again', [off(gen()), [...document.querySelectorAll('#wtStatus .pa-err .tp-btn')].map(words)],
        [['Generate…', true, 'The last run failed: Try again above'], ['Try again', 'What the run did', 'Dismiss']]);
      gen().click();
      await sleep(150);
      check('a click on it opens no dialog and starts no run', [!!dlg(), WSRV.gens], [false, 1]);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    if (!OUT.error) OUT.error = (window.ERRORS || []).join('\n') || null;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
