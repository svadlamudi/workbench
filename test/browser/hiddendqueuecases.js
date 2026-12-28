'use strict';
// hiddendqueuecases.js: w127d, the hidden-buttons sweep, for the Queue view (queue.js), run in
// hiddend-queue.html on BOARD (PROJ-1024 holds the dev lock, PROJ-1035 and PROJ-1036 wait). Each case is
// a row of the survey (qa/o-chrome/w127-hidden-survey.md, section 4): the holder's Park and Release
// stand whatever the lock's state, off (aria-disabled, as the row's other actions are) with why as their
// tooltip, Release reading "Not held" with nobody holding it, and a click on them does nothing and
// sends nothing. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  async function until(fn, ms = 4000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // acts reads the holder's row's buttons as [words, off, tooltip]
  const acts = () => qa('.q-holding .q-acts button').map(b => [words(b), b.getAttribute('aria-disabled') === 'true', b.getAttribute('title') || '']);
  // still clicks b and says whether nothing was sent, held or asked in the 200ms after
  const still = async b => { if (!b) return 'not drawn'; const posts = POSTS.length, notes = NOTES.length; b.click(); await sleep(200); return [POSTS.length === posts, NOTES.length === notes, !!q('.modal:not(.hidden)')]; };
  const LOCK = JSON.parse(JSON.stringify(BOARD.devEnv.lock));
  const draw = async ok => { CB.emit('dashboard'); await until(ok, 4000); };

  try {
    await draw(() => qa('.q-holding .q-acts button').length === 2);
    check('queue.js:267 a holder whose session is alive: Park and Release… on', acts().map(a => a.slice(0, 2)), [['Park', false], ['Release…', false]]);

    BOARD.devEnv.lock = { ...JSON.parse(JSON.stringify(LOCK)), session: { state: 'gone', detail: 'no session', since: LOCK.since } };
    await draw(() => !!q('.q-holding .q-release.q-obvious'));
    check('queue.js:267 a holder whose session is gone: Park stands, off, saying Release instead; Release… on',
      acts(), [['Park', true, 'Its session is gone: Release instead'], ['Release…', false, acts()[1] && acts()[1][2]]]);
    check('queue.js:267 a click on that Park parks nothing: no POST, no hold, no dialog', await still(q('.q-holding [data-q="park-holder"]')), [true, true, false]);

    BOARD.devEnv.lock = null;
    await draw(() => !!q('.q-holding.q-unheld'));
    check('queue.js:255/269 nobody holds the lock: the holder\'s row stands, its Park off and Release reading "Not held", off, saying why',
      [words(q('.q-holding .q-line')), acts()], ['Nobody holds the dev lock.', [['Park', true, 'Nobody holds the dev lock'], ['Not held', true, 'Nobody holds the dev lock']]]);
    check('queue.js:255 a click on "Not held" releases nothing: no POST, no hold, no dialog', await still(q('.q-holding [data-q="release"]')), [true, true, false]);
    check('queue.js:255 a click on Park with nobody holding parks nothing', await still(q('.q-holding [data-q="park-holder"]')), [true, true, false]);
    check('queue.js:255 the line is still drawn under it', qa('.q-waiter').map(r => r.dataset.key), ['PROJ-1035', 'PROJ-1036']);
    BOARD.devEnv.lock = LOCK;
    await draw(() => qa('.q-holding .q-acts button').length === 2 && !q('.q-holding.q-unheld'));
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
