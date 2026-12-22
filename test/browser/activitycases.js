'use strict';
// activitycases.js: the browser tests of CB.activity (web/activity.js), run in activity.html (run.mjs):
// the list read once at load; a revision header on another answer reading it once, the same one not;
// the leader alone polling while something is held, every 2 s, and nobody once nothing is; another
// tab's read taken from the channel; an action's route; and the server's clock. It writes {cases:
// [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 4000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(10); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const reads = () => SENT.filter(s => s.startsWith('GET /api/activity'));
  const rec = (id, state, extra = {}) => ({ id, kind: 'hold', state, key: '', text: id, at: 10, changed: 10, until: 0, seen: false, can: { undo: state === 'held', stop: false, retry: false }, hold: { left: 5000, paused: false, keep: true }, ...extra });
  try {
    await until(() => CB.activity.all().length === 2, 4000, 'the first read');
    check('one read at load', reads(), ['GET /api/activity']);
    check('the records, newest first', CB.activity.all().map(r => r.id), ['a2', 'a1']);
    check('cb:activity at load: the ids, nothing ended', EVENTS, [{ changed: ['a2', 'a1'], ended: [] }]);
    check('the bell\'s sections', Object.fromEntries(Object.entries(CB.activity.sections()).map(([k, v]) => [k, v.map(r => r.id)])), { pending: [], running: [], fresh: ['a2'], earlier: ['a1'] });
    check('the server\'s clock', Math.abs(CB.activity.now() - SERVER.now) < 2000, true);

    await fetch('/api/tickets/plans');
    await sleep(50);
    check('the same rev on another answer reads nothing', reads().length, 1);

    SERVER.records = [rec('h1', 'held'), ...SERVER.records];
    SERVER.rev = 8;
    await fetch('/api/activity/holds', { method: 'POST', body: '{}' });
    await until(() => CB.activity.sections().pending.length === 1, 4000, 'the header\'s read');
    check('a new rev on another answer reads once', reads(), ['GET /api/activity', 'GET /api/activity?rev=7']);
    check('a hold is polled', CB.activity.polling(), true);

    const before = reads().length;
    await sleep(4100);
    check('the leader reads every 2 s while something is held', reads().length - before, 2);

    LEADER = false;
    const asFollower = reads().length;
    await sleep(6100);
    check('a tab that does not lead never reads', reads().length - asFollower, 0);

    const other = new BroadcastChannel('workbench-activity');
    other.postMessage({ t: 'list', answer: { rev: 9, now: SERVER.now, records: [rec('h1', 'done', { changed: 11, ended: 11, can: { undo: false, stop: false, retry: false } }), ...SERVER.records.slice(1)] } });
    check('the other tab\'s read arrives', await heard(() => CB.activity.all()[0].state === 'done'), true);
    check('another tab\'s read is taken, and the end said', EVENTS.at(-1).ended.map(r => r.id), ['h1']);
    check('nothing held: no poll', CB.activity.polling(), false);
    LEADER = true;
    SERVER.rev = 9;
    SERVER.records = [rec('h1', 'done', { changed: 11, ended: 11 }), ...SERVER.records.slice(1)];
    const idle = reads().length;
    await sleep(12000);
    check('nothing busy: nobody reads', reads().length - idle, 0);

    SENT.length = 0;
    await CB.activity.undo('h1');
    check('undo of a hold is its DELETE, then a read', SENT.slice(0, 2), ['DELETE /api/activity/holds/h1', 'GET /api/activity?rev=9']);
    check('no uncaught errors', ERRORS, []);
  } catch (e) {
    OUT.error = String(e && e.stack || e);
  }
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
