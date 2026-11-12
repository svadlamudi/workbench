'use strict';
// bootcases.js: the browser test of the boot, run in boot.html (run.mjs). A reload of a page left on
// the Dashboard brings it back as soon as the profile is in, never before: its first view comes with
// the profile, its tabs are the profile's (the Queue with a dev env), Today reads the PR inbox with
// GitHub on, says nothing of GitHub being off, and the morning's briefing waits for the inbox. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => LOG.some(e => e.what === 'cb:ready') && BRIEFS.length > 0);
      const first = LOG.find(e => e.what === 'cb:dash-view');
      check('the Dashboard a reload brings back shows its first view with the profile in', first ? { view: first.view, profileLoaded: first.profileLoaded } : 'no view shown',
        { view: 'today', profileLoaded: true });
      check('its tabs are the profile\'s, the Queue and the Reviews among them', [...document.querySelectorAll('#dash .bd-tab')].map(e => e.dataset.view), ['today', 'board', 'queue', 'reviews']);
      check('Today read the PR inbox', CALLS.some(c => c.startsWith('GET /api/inbox')), true);
      const chip = document.querySelector('#dashToday .tq-gh');
      check('Today\'s GitHub chip is not "off here"', chip ? chip.dataset.state !== 'off' && !/GitHub off here/.test(chip.textContent) : 'no chip', true);
      check('Today does not say GitHub needs terminals that are off', /GitHub needs the terminals, which are off here/.test(document.querySelector('#dashToday').textContent), false);
      check('the morning\'s briefing went out once, after the inbox was read', LOG.filter(e => e.what === 'briefing posted').map(e => e.inboxRead), [true]);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
