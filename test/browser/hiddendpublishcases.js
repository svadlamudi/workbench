'use strict';
// hiddendpublishcases.js: w127d, the hidden-buttons sweep, for a review space's clean-up dialog
// (askspace.js), run in hiddend-publish.html on publishstub.js's review space. The row of the survey
// (qa/o-chrome/w127-hidden-survey.md, section 4): the Force tick stands whatever the dry run found,
// off with "Force: not needed" and why as its tooltip where it would change nothing, and a click on
// it ticks nothing and lets Clean up remove nothing. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const q = s => document.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const box = () => q('#asCleanHead') && q('#asCleanHead').closest('.modal, dialog, .as-clean');
  // force reads the Force row as [its words, the tick off, the tick ticked, its tooltip, hidden]
  const force = () => { const row = box().querySelector('.as-force-row'), tick = row.querySelector('.as-force'); return [words(row.querySelector('.as-force-text')), tick.disabled, tick.checked, row.title, row.classList.contains('hidden')]; };
  const removes = () => POSTS.filter(x => x[0] === '/api/askspaces/remove' && !(x[1] && x[1].dryRun)).length;
  const open = async (plan, ready) => {
    window.REMOVE_PLAN = plan;
    CB.askSpace.cleanUp(SPACE);
    await until(() => !!box() && ready(), 20000, 'the clean-up dialog checked');
  };
  const shut = async () => { box().querySelector('.cancel').click(); await until(() => !q('#asCleanHead'), 8000, 'the dialog closed'); };
  let SPACE;

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY);
      SPACE = PUBLISH.SPACE;

      await open(null, () => !box().querySelector('.ok').disabled);
      check('askspace.js:640 nothing at work: Force stands as "Force: not needed", off, saying why', force(),
        ['Force: not needed', true, false, 'Nothing at work and nothing to lose: no force needed', false]);
      const was = removes();
      box().querySelector('.as-force-row').click();
      box().querySelector('.as-force').click();
      await sleep(200);
      check('askspace.js:640 a click on it ticks nothing and removes nothing', [force()[2], removes()], [false, was]);
      await shut();

      await open({ path: SPACE, sessions: ['review-proj-12-1'], refused: 'an editor holds review-proj-12', trees: [], belongings: [] }, () => /Cannot be cleaned up/.test(words(box().querySelector('.as-plan'))));
      check('askspace.js:640 refused: Force stands off, saying it does not get past this, and Clean up is off', [...force(), box().querySelector('.ok').disabled],
        ['Force: not needed', true, false, 'Force does not get past this: close that terminal first', false, true]);
      await shut();

      await open({ path: SPACE, sessions: ['review-proj-12-1'], atWork: 'claude in review-proj-12-1 is busy', trees: [], belongings: [] }, () => /At work/.test(words(box().querySelector('.as-plan'))));
      check('askspace.js:640 a session at work: Force on, naming what it gets past, its tooltip none', force(),
        ['Force: end review-proj-12-1 at work', false, false, '', false]);
      await shut();
      window.REMOVE_PLAN = null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    q('#out').textContent = JSON.stringify(OUT);
  });
})();
