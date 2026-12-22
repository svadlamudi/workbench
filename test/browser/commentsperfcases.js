'use strict';
// commentsperfcases.js: the browser test of the Comments pane's cost with 500 comments (perf #7),
// run in commentsperf.html (run.mjs). The pane draws nothing while hidden however many inventory
// builds and review reads come; shown, it draws, and its DOM holds a bounded part of round 40's 300
// rows; shown and idle, inventory builds that change nothing draw nothing; scrolled to the foot, the
// last row is there; J walks round 40's rows in order past the rows first drawn, End reaches the
// last, Home the first; an older round scrolled to and opened shows its rows. The draws are counted as the pane's
// models built (commentsutil.tabsModel). Its "info:" case carries the counts, always ok. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const info = (label, got) => OUT.cases.push({ label: 'info: ' + label, ok: true, got, want: got });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // frames waits about n frames: a timer, as rAF stalls under the runner's virtual time
  const frames = n => sleep(20 * n);
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const pane = () => q('.cm-pane');
  const shown = () => !!pane() && pane().getClientRects().length > 0;
  const body = () => q('.cm-pane .cm-body');
  const domRows = () => qa('.cm-pane .cm-body .pa-cr').map(r => r.dataset.id);
  const picked = () => { const r = document.activeElement && document.activeElement.closest('.pa-cr'); return r ? r.dataset.id : ''; };
  const key = k => (pane().contains(document.activeElement) ? document.activeElement : pane()).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  // models counts the pane's draws: each builds its model once
  let models = 0;
  const real = commentsutil.tabsModel;
  commentsutil.tabsModel = (...a) => { models++; return real(...a); };
  // idle is 8 inventory builds that change nothing, the clock held for them: the pane draws again when
  // the minute turns (its rows' "5m ago", readSig), and on a loaded machine the builds can span one
  const idle = async () => {
    const real = Date.now, at = real();
    Date.now = () => at;
    try { for (let i = 0; i < 8; i++) { CB.inventory.refresh(); await frames(2); } } finally { Date.now = real; }
  };
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE) && !!CB.inventory);
      CB.panes.show('agent', 'test');
      await until(() => !shown(), 5000);
      await frames(3);
      models = 0;
      await idle();
      REVIEW.comments.push({ ...REVIEW.comments[REVIEW.comments.length - 1], id: 'd9', body: 'One more draft' });
      await CB.reviews.load(SPACE);
      await frames(3);
      check('hidden: 8 inventory builds and a changed review draw nothing', [shown(), models], [false, 0]);

      CB.panes.show('comments', 'test');
      await until(() => domRows().length > 0);
      CB.commentsPane.tab('open');
      await until(() => domRows().includes(LONG_IDS[0]));
      const all = qa('.cm-pane *').length;
      check('shown: round 40\'s 300 rows open, at most 120 rows and 2500 elements in the pane', [domRows().length <= 120, all <= 2500], [true, true]);
      info('rows and elements in the pane', [domRows().length, all]);

      models = 0;
      await idle();
      check('shown and idle: 8 inventory builds that change nothing draw nothing', models, 0);


      // a scroll event comes with a frame, which the runner's virtual time may hold back: said here as well
      body().scrollTop = body().scrollHeight;
      body().dispatchEvent(new Event('scroll'));
      await frames(4);
      await until(() => domRows().includes(LONG_IDS[LONG_IDS.length - 1]), 3000);
      check('scrolled to the foot: the last row of round 40 is drawn, the rows still bounded', [domRows().includes(LONG_IDS[LONG_IDS.length - 1]), domRows().length <= 120], [true, true]);

      body().scrollTop = 0;
      body().dispatchEvent(new Event('scroll'));
      await frames(4);
      await until(() => domRows().includes(LONG_IDS[0]), 3000);
      q(`.cm-pane .pa-cr[data-id="${LONG_IDS[0]}"] > .tp-cr`).focus();
      const walked = [picked()];
      for (let i = 0; i < 160; i++) { key('j'); walked.push(picked()); }
      check('J walks round 40\'s rows in order, 160 steps past the rows first drawn', walked, LONG_IDS.slice(0, 161));
      key('End');
      await frames(2);
      const atEnd = document.activeElement === q('.cm-pane .pa-rf[data-fold="r1"] > summary');
      for (let i = 0; i < 39; i++) key('k');
      check('End reaches the list\'s end (round 1\'s line); 39 K back from there is round 40\'s last row', [atEnd, picked()], [true, LONG_IDS[LONG_IDS.length - 1]]);
      key('Home');
      await frames(2);
      check('Home reaches the first line of the list', [document.activeElement === qa('.cm-pane .cm-body .pa-rf > summary')[0]], [true]);

      const older = () => q('.cm-pane .pa-rf[data-fold="r39"]');
      older().scrollIntoView({ block: 'start' });
      body().dispatchEvent(new Event('scroll'));
      await frames(4);
      older().querySelector('summary').click();
      await frames(4);
      await until(() => domRows().includes('r39c3'), 3000);
      check('an older round scrolled to and opened shows its rows', ['r39c3', 'r39c4'].map(id => domRows().includes(id)), [true, true]);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); } finally {
      OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
      document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
    }
  });
})();
