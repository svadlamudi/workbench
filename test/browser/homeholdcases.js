'use strict';
// homeholdcases.js: the browser test of Home's first paint when the server holds every GET 4s
// (homeholdstub.js): Home, shown from the start of the boot, waits until the reads that change its
// counts and rows have answered (the ask spaces, the review flow, the asks, the PR inbox), however
// long the scheduler kept them queued, and then shows once: what it shows first is what it shows
// once every read is in. The Home tab's badge and the anvil's wait on the same reads and say their
// number once; with HOLD_AWAY (homeholdaway.html) a workspace shows, and the anvil alone is checked. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const home = s => document.querySelector('#tabview section[data-tab="home"] ' + s);
  const homes = s => [...document.querySelectorAll('#tabview section[data-tab="home"] ' + s)];

  // shows is what Home says, '' while it waits: its counts, its rows, its Fleet's workspaces and what
  // its bar leaves out of the Fleet (a review space, a project folder)
  const shows = () => {
    const hm = home('.hm');
    if (!hm || hm.hasAttribute('data-loading')) return '';
    return JSON.stringify([homes('.hm-off').map(n => n.textContent.trim()), homes('.hm-seg-n, [data-count]').map(n => n.textContent.trim()), homes('.hm-row').map(r => r.dataset.key || ''),
      homes('.hm-chip, .hm-line').map(c => [c.dataset.path, c.dataset.tone, c.dataset.state, (c.querySelector('.hm-chip-n') || {}).textContent || ''].join(':'))]);
  };
  const sources = () => [CB.ws.askKnown(), CB.reviewFlow.settled(), CB.asks.known(), CB.today.inboxKnown()];
  // badges are the numbers the Home tab and the anvil (the rail's, or the Tree's Home row) say, '' for none, each time the page changes
  const badgeText = sel => { const b = document.querySelector(sel); return b ? b.textContent.trim() : ''; };
  const badges = () => [badgeText('#homeTabs [data-tab="home"] .tab-badge'), badgeText('#wsnav .rail-home .av-badge, #wsnav .ws-badge:not(.hidden)')];
  const said = [[], []];
  new MutationObserver(() => badges().forEach((n, i) => { if (n && said[i][said[i].length - 1] !== n) said[i].push(n); }))
    .observe(document.documentElement, { subtree: true, childList: true, characterData: true });

  addEventListener('DOMContentLoaded', async () => {
    try {
      const seen = [];
      let firstAt = 0, readAtFirst = null, sampling = true;
      (async () => {
        while (sampling) {
          const s = shows();
          if (s && !firstAt) { firstAt = Math.round(performance.now()); readAtFirst = sources(); }
          if (s && seen[seen.length - 1] !== s) seen.push(s);
          await sleep(50);
        }
      })();
      const allRead = await until(() => READY && sources().every(Boolean), 90000);
      await sleep(3 * HOLD_MS);
      sampling = false;
      await sleep(60);
      const review = CB.inventory.all().find(it => it.path === RV), final = String(CB.inventory.needing().n);
      const away = !!window.HOLD_AWAY;
      check(`r15fable-4 held${away ? ', a workspace shown' : ''}: the ${away ? 'anvil' : 'Home tab and the anvil'} say the badge once, the final number, never one on the way`,
        away ? said[1] : said, away ? [final] : [[final], [final]]);
      if (!away) check('W67-4 held: every GET held 4s, the ask spaces sent late: Home shows once every read is in, and what it shows first it keeps',
        [allRead, !!firstAt, readAtFirst, seen.length, review && review.kind], [true, true, [true, true, true, true], 1, 'review']);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.errors = ERRORS;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
