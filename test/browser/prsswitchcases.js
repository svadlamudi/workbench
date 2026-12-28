'use strict';
// prsswitchcases.js: the browser test of w130c, run in prsswitch.html (run.mjs). A switch made with
// no click or key just before (a job's Open landing, a flow's CB.ws.open) to a workspace whose PRs
// were never read: its first GET /api/prs/workspace, which the PRs button and pane wait on, asks
// netsched for visible and is not held back by the switch's quiet (SWITCH_QUIET_MS), which held it
// two seconds as a poll. CB.net.heldMax over the ask's own moment is how long the quiet held it (0:
// not at all), whatever the slots. The board that follows a switch asks nothing more: a switch is no
// PR opened or recorded. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const settled = () => { const s = CB.net.stats(); return s.inflight === 0 && s.queued === 0 && s.parked === 0; };
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS, { OTHER } = PRSW;
      let board = null;
      CB.on('dashboard', d => { board = d; });
      await until(() => READY && S.pid === 'acme-12' && PRSW.sent[SPACE] > 0 && board && settled(), 8000, 'ACME-12 shown, its PRs read, the board read, nothing in flight');
      check('before the switch ACME-14\'s PRs were never asked for', PRSW.sent[OTHER] || 0, 0);
      await sleep(1600); // past the page's last input (INPUT_MS): what is asked now is no click's or key's
      const asks = [];
      const inner = window.fetch;
      window.fetch = (url, opts) => {
        const u = new URL(String(url), location.href);
        if (u.pathname.endsWith('/api/prs/workspace') && u.searchParams.get('ws') === OTHER && u.searchParams.get('find') !== '1') {
          const t0 = performance.now(), p = inner(url, opts), t1 = performance.now() + 0.001;
          const a = { sched: (opts && opts.sched) || '', t0, t1, answered: false };
          asks.push(a);
          p.then(() => { a.answered = true; }, () => { a.answered = true; });
          return p;
        }
        return inner(url, opts);
      };
      const switched = performance.now();
      CB.ws.open(OTHER);
      await until(() => asks.length > 0 && (PRSW.sent[OTHER] || 0) > 0 && S.pid === 'acme-14', 8000, 'ACME-14 shown, its PRs asked for and sent');
      const a = asks[0];
      check('a switch with no input: ACME-14\'s first PRs read asks netsched for visible', a.sched, 'visible');
      check('the switch\'s quiet held it back not at all (CB.net.heldMax over its ask, ms)', CB.net.heldMax(a.t0, a.t1), 0);
      await until(() => a.answered && !CB.net.waits('/api/prs/workspace'), 8000, 'ACME-14\'s PRs read answered');
      await sleep(0);
      // the board read next: within the switch's quiet no poll of it goes (SWITCH_HELD), so this is
      // the first board ACME-14 sees; a switch is no PR opened or recorded, so it asks nothing more
      check('ACME-14\'s PRs read answered within the switch\'s quiet, before any board read could', performance.now() - switched < 2000, true);
      CB.emit('dashboard', board);
      await sleep(0);
      await until(() => !CB.net.waits('/api/prs/workspace') && asks.every(x => x.answered), 8000, 'the PRs reads a board asks answered');
      check('one read of ACME-14\'s PRs, not two: the board that follows a switch reads nothing again', [asks.length, PRSW.sent[OTHER]], [1, 1]);
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    const failed = OUT.cases.filter(c => !c.ok).length;
    OUT.passed = `${OUT.cases.length - failed} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
