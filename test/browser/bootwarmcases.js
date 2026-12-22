'use strict';
// bootwarmcases.js: the browser test of a warm reload, run in bootwarm.html (run.mjs). Monaco is ready
// before groups.js runs, so the editor's first group starts at once: it draws with its loading bar
// there to use (CB.load), and the page throws nothing. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(async () => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  try {
    check('the reload is warm: Monaco was ready before groups.js ran', !!window.__readyAtGroups, true);
    await until(() => document.querySelector('.eg'), 20000, 'the first editor group');
    check('the first editor group is drawn', document.querySelectorAll('.eg').length, 1);
    check('CB.load was there for it', !!(window.CB && CB.load && typeof CB.load.bar === 'function'), true);
    check('the page threw nothing', ERRORS, []);
  } catch (e) {
    OUT.error = String(e && e.stack || e);
  }
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
