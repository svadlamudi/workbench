'use strict';
// shellreloadcases.js: the browser test of a reload of a page left on a top view (shellreload.html):
// the way back to the workspace shown last is there as it is after leaving that workspace: its
// avatar's quiet ring on the rail (r10), the tab row offering none. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const back = () => $1('#wsnav .rail .av[data-from="true"]');
  const pill = () => $1('#homeTabs [data-back], #homebar [data-back]');

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && !!CB.shell.tabs.current() && !!CB.inventory.get(P.a12) && !!back());
      const onLoad = [CB.shell.tabs.current(), !!back() && back().dataset.path === P.a12, !!pill()];
      $1('#homeTabs [data-tab="board"]').click();
      await until(() => CB.shell.tabs.current() === 'board');
      await until(() => !!back());
      const b = back();
      check('a page that loads on a top view offers the way back to the workspace shown last on its avatar\'s ring, on every top view, the tab row none',
        [onLoad, CB.shell.tabs.current(), !!b, b && b.dataset.path === P.a12, !!pill()],
        [['home', true, false], 'board', true, true, false]);
      b.click();
      await until(() => CB.ws.current() === P.a12 && !CB.shell.tabs.current());
      check('taking it opens that workspace, whose way back is then the Board', [CB.ws.current() === P.a12, CB.shell.tabs.current(), CB.shell.tabs.backView()], [true, '', 'board']);
      check('no errors', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
