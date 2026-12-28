'use strict';
// hiddendhomefitcases.js: w127i, the Home merge ladder in a narrow window, run in hiddend-homefit.html
// (index.html on overviewstub.js and homestub.js) at its own width and, framed by run.mjs, at 412 and
// 380 (narrow.js). Since w127d2 every PR on the ladder carries Merge, off where it is not ready: the
// walk of W127 (offsweep at 412) found one drawn past the window. Each PR, its link and its Merge,
// stays inside the window and its rung, cut nowhere (NARROWGUARD.cut). It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'ok'); return false; } await sleep(30); } return true; }
  const one = s => document.querySelector(s);
  const all = s => [...document.querySelectorAll(s)];
  const home = s => one('#tabview section[data-tab="home"] ' + s);
  const homes = s => all('#tabview section[data-tab="home"] ' + s);
  const W = () => window.NARROW || innerWidth;
  // outside lists each Merge (and the PR it is on) lying past the window or its rung, by its PR's words
  const outside = () => homes('.hm-pr').flatMap(p => {
    const rung = p.closest('.hm-rung').getBoundingClientRect(), name = p.textContent.replace(/\s+/g, ' ').trim();
    return [p, p.querySelector('.hm-merge')].filter(Boolean).filter(el => el.getClientRects().length).map(el => [el, el.getBoundingClientRect()])
      .filter(([, r]) => r.left < -0.5 || r.right > innerWidth + 0.5 || r.left < rung.left - 0.5 || r.right > rung.right + 0.5)
      .map(([el, r]) => `${name}: ${el.classList.contains('hm-merge') ? 'Merge' : 'its PR'} at ${Math.round(r.left)}–${Math.round(r.right)}, rung ${Math.round(rung.left)}–${Math.round(rung.right)}`);
  });

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      CB.shell.tabs.show('home');
      await until(() => !!home('.hm-row') && !home('.hm[data-loading]'));
      await until(() => homes('.hm-pr .hm-merge').length >= 2, 8000, 'the ladder\'s PRs');
      await sleep(200);
      check(`at ${W()}: every PR on the ladder carries its Merge, on in Ready, off elsewhere`, [homes('.hm-pr').length > 0, homes('.hm-pr').every(p => !!p.querySelector('.hm-merge')),
        homes('.hm-merge:disabled').length > 0], [true, true, true]);
      check(`at ${W()}: w127i every PR and its Merge lie inside the window and their rung`, outside(), []);
      check(`at ${W()}: w127i nothing on the ladder is cut off by its room (NARROWGUARD.cut)`, NARROWGUARD.cut(home('.hm-ladder') || home('.hm-rungs')), []);
      check(`at ${W()}: w127i each Merge shows its word whole`, homes('.hm-merge').filter(b => b.getClientRects().length && b.scrollWidth > b.clientWidth + 0.5).map(b => b.title), []);
      check(`at ${W()}: w127i a PR whose words take more than its rung keeps its ref's start, its key giving way first, and says it whole in its tooltip`,
        homes('.hm-pr-open').filter(b => b.getClientRects().length).map(b => { const ref = b.querySelector(':scope > span'), key = b.querySelector(':scope > em');
          return [ref.getBoundingClientRect().width >= 40, !key || ref.scrollWidth <= ref.clientWidth + 0.5 || key.getBoundingClientRect().width < 2 || key.scrollWidth > key.clientWidth, b.title.includes('Click opens')]; })
          .every(([a, b, c]) => a && b && c), true);
      check('the page threw no error', (window.ERRORS || []).slice(), []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    one('#out').textContent = JSON.stringify(OUT);
  });
})();
