'use strict';
// stacksbootcases.js: the browser test of a reload of a page left on a group of a ticket's stack, run
// in stacksboot.html (run.mjs). The group's own tab, as an older page stored it, folds into its
// space's tab, which takes the space's place in the strip and shows the group, its project kept open.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const tabs = () => [...document.querySelectorAll('#wsbar .ws-tabs .ws-tab')].map(t => [t.dataset.ws, t.classList.contains('active')]);
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, ROOT } = STACK, G10 = ROOT + '/G10';
      await until(() => READY && S.pid != null && document.querySelector('#wsbar .ws-stack.on'));
      await sleep(300);
      check('the group\'s tab folded into its space\'s, in the group\'s place, shown', tabs(), [['/home/me/src/web', false], [SPACE, true]]);
      check('the group\'s project stays open, the space\'s tab showing it', [S.pid, CB.ws.active()],
        ['acme-12-stack-g10', { path: G10, pid: 'acme-12-stack-g10', key: 'ACME-12', stack: { key: 'ACME-12', parent: SPACE, parentPid: 'acme-12', group: 'G10' } }]);
      check('the dashboard does not cover it', document.querySelector('#dash').classList.contains('hidden'), true);
      check('the strip is stored folded', [JSON.parse(localStorage.getItem('cb.ws.open')), JSON.parse(localStorage.getItem('cb.ws.active'))], [[{ path: '/home/me/src/web' }, { path: SPACE, stack: 'G10' }], SPACE]);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
