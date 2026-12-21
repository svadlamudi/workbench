'use strict';
// boottabcases.js: the browser test of a reload on a top view (boottab.html, run.mjs): the boot shows
// the view the page was left on (shell.lastTab), Environments and Stats too, which the Dashboard's own
// view does not name; on a new day with Start each day on Home on, Home. Each load of BOOT_TABS keeps
// [its name, the view shown] in sessionStorage and reloads for the next; the last writes the findings,
// {cases: [{label, ok, got, want}], error}, into #out.
(() => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 10000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const SEEN = 'boottab.seen';
  // the top view each load of BOOT_TABS opens on, by its name (the check's want, below)
  const OPENS = { 'left on Stats the same day': 'stats', 'left on Environments the same day': 'envs', 'left on the Board the same day': 'board',
    'left on Stats yesterday, a new day opening on Home': 'home', 'left on Environments yesterday, Start each day on Home off': 'envs' };
  const selected = () => { const t = document.querySelector('#homeTabs .tab[aria-selected="true"]'); return t ? t.dataset.tab : ''; };
  addEventListener('DOMContentLoaded', async () => {
    const seen = JSON.parse(sessionStorage.getItem(SEEN) || '[]');
    let shown = 'not booted';
    try {
      // the boot shows its view as the Dashboard first shows (shell.js restoreLast): wait for the view this
      // load opens on, then say what shows, so that another view still fails, after the wait
      const opens = OPENS[BOOT_TABS[BOOT_TAB_AT][0]];
      const booted = () => CB.boot && CB.boot.done && CB.dash.visible();
      await until(() => booted() && CB.shell.tabs.current() === opens && selected() === opens);
      shown = booted() ? [CB.shell.tabs.current(), selected(), ERRORS.length] : 'not booted';
    } catch (err) { shown = String((err && err.stack) || err); }
    seen.push([BOOT_TABS[BOOT_TAB_AT][0], shown]);
    if (BOOT_TAB_AT + 1 < BOOT_TABS.length) {
      sessionStorage.setItem(SEEN, JSON.stringify(seen));
      sessionStorage.setItem('boottab.at', JSON.stringify(BOOT_TAB_AT + 1));
      location.reload();
      return;
    }
    sessionStorage.removeItem(SEEN);
    sessionStorage.removeItem('boottab.at');
    const want = Object.fromEntries(Object.values(OPENS).map(v => [v, [v, v, 0]]));
    const OUT = { cases: [] };
    const check = (label, got, w) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(w), got, want: w });
    check('a reload shows the top view the page was left on, Environments and Stats too; a new day with Start each day on Home on opens Home: [the view, the tab selected, errors]',
      seen, [['left on Stats the same day', want.stats], ['left on Environments the same day', want.envs], ['left on the Board the same day', want.board],
        ['left on Stats yesterday, a new day opening on Home', want.home], ['left on Environments yesterday, Start each day on Home off', want.envs]]);
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
