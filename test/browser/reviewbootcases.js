'use strict';
// reviewbootcases.js: the browser tests of the Board's Review mode kept in the store across a boot
// with GitHub off, run in reviewboot.html (run.mjs): the Board boots in Implementation with no mode
// switch and no read of the review list; GitHub turned on after boot brings the Review mode picked
// before back, its lanes drawn from one read, the switch showing it pressed; GitHub turned off again
// takes the Board back to Implementation. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 6000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(10); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const shows = el => !!el && el.getClientRects().length > 0;
  const github = on => { const p = wbprofile.get(); wbprofile.set({ ...p, features: { ...p.features, github: on } }); CB.emit('profile'); };
  // look is what the Board shows: its mode, which board, the review lanes, the switch's stops shown and pressed
  const look = () => ({ mode: CB.dash.boardMode(), implementation: shows(q('#dash .bd-secs')), review: shows(q('#dashReviewBoard')),
    lanes: qa('#dashReviewBoard .rb-lane').length > 0, switch: qa('.bd-mode-opt').filter(shows).map(b => [b.dataset.mode, b.getAttribute('aria-checked')]) });

  try {
    CB.dash.show();
    CB.dash.setView('board');
    await until(() => CB.dash.data());
    check('a boot with GitHub off and Review kept in the store: the Board is in Implementation, no switch, no read of the review list',
      [look(), READS], [{ mode: 'implementation', implementation: true, review: false, lanes: false, switch: [] }, 0]);

    github(true);
    await until(() => qa('#dashReviewBoard .rb-lane').length > 0);
    check('GitHub on after boot: the Review mode picked before comes back, its lanes drawn from one read, the switch showing it pressed',
      [look(), READS], [{ mode: 'review', implementation: false, review: true, lanes: true, switch: [['implementation', 'false'], ['review', 'true']] }, 1]);

    github(false);
    await until(() => !shows(q('#dashReviewBoard')));
    check('GitHub off again: the Board goes back to Implementation, no switch', look(), { mode: 'implementation', implementation: true, review: false, lanes: true, switch: [] });
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
