'use strict';
// reviewswitchcases.js: the browser test of w131c, run in reviewswitch.html (run.mjs). ACME-14's
// comments are read a moment before the switch (as the Reviews view reads a review space's at boot),
// then a switch to it is made with no click or key, its changes held: its comments are read once, with
// the switch, before its changes land, and not again once they land (a switch's first changes are no
// change of its files); a later change of its files reads them again. Back to ACME-12 and to ACME-14
// again, its changes kept from that visit drawn as the switch starts are none either: one read, with
// the switch, its fresh changes still held. Counts and order, read from the
// stub's log of the reads that reached the server, never wall time. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const settled = () => { const s = CB.net.stats(); return s.inflight === 0 && s.queued === 0 && s.parked === 0; };
  let from = 0;
  const when = r => (r.landed > from ? 'after its changes landed' : 'before its changes landed');
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { OTHER, reads } = RVSW;
      await until(() => READY && S.pid === 'acme-12' && settled(), 8000, 'ACME-12 shown, nothing in flight');
      await CB.reviews.load(OTHER);
      check('ACME-14\'s comments read a moment before the switch, as another view reads them', reads.length, 1);
      await sleep(1600); // past the page's last input (INPUT_MS): the switch is no click's or key's
      let release;
      RVSW.hold = new Promise(r => { release = r; });
      const before = reads.length;
      CB.ws.open(OTHER);
      await until(() => S.pid === 'acme-14' && RVSW.held > 0, 8000, 'ACME-14 entered, its changes asked and held');
      await until(() => reads.length > before, 3000, false);
      check('the switch reads ACME-14\'s comments as it happens: once, before its changes land', reads.slice(before).map(when), ['before its changes landed']);
      RVSW.hold = null;
      release();
      await until(() => RVSW.landed > 0 && !!S.changes, 8000, 'ACME-14\'s changes landed');
      await sleep(600); // past review.js's 250ms wait after a change: a read it asked would be out
      check('its first changes landing ask no read of its comments again', reads.slice(before).map(when), ['before its changes landed']);
      const n = reads.length;
      S.changes = { ...S.changes };
      CB.emit('changes');
      await until(() => reads.length > n, 3000, 'a read once its files changed');
      check('a later change of its files reads its comments again', reads.length - n, 1);
      CB.ws.open(ROUNDS.SPACE);
      await until(() => S.pid === 'acme-12' && settled(), 8000, 'back on ACME-12');
      await sleep(1600);
      RVSW.hold = new Promise(r => { release = r; });
      const again = reads.length;
      from = RVSW.landed;
      // what the app asks, as it asks it (outside netsched.js), and when the switch's project is loaded
      const asked = [], inner = window.fetch;
      window.fetch = (url, opts) => { const u = new URL(String(url), 'http://workbench.test'); if (u.pathname === '/api/reviews' && u.searchParams.get('workspace') === OTHER) asked.push('read'); return inner(url, opts); };
      const off = CB.on('project-loaded', () => asked.push('loaded'));
      CB.ws.open(OTHER);
      await until(() => S.pid === 'acme-14' && RVSW.held > 0 && asked.includes('loaded'), 8000, 'ACME-14 entered again, its project loaded, its fresh changes held');
      await sleep(600); // past review.js's 250ms wait after its kept changes were drawn
      off(); window.fetch = inner;
      check('entered again: one read of its comments, asked with the switch before its project loaded; its kept changes drawn as the switch starts ask none',
        [asked, reads.slice(again).map(when)], [['read', 'loaded'], ['before its changes landed']]);
      RVSW.hold = null;
      release();
      await until(() => RVSW.landed > from && settled(), 8000, 'ACME-14\'s changes landed again');
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    const failed = OUT.cases.filter(c => !c.ok).length;
    OUT.passed = `${OUT.cases.length - failed} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
