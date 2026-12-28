'use strict';
// unreadplanqacases.js: the browser test of w129c2, run in unreadplanqa.html (run.mjs). A ticket's
// plans and captures not read yet are not "none": while ACME-12's first GET /api/tickets/plans and GET
// /api/artifacts wait (unreadstub.js), its Plan and QA strip buttons are on, saying they read them,
// and a press shows the pane at once (the press that was lost: the buttons were off, "No plan for
// this ticket yet" and "No QA captures or report yet", until the answer came, and Chrome gives a
// disabled button no click). A read that fails keeps the button on, saying not listed, its pane saying
// why with Try again; Try again lists them. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = (s, root = document) => root.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const btn = id => q(`.vstrip [data-rtool="${id}"]`);
  const shownBtn = id => !!btn(id) && !btn(id).classList.contains('hidden') && !!btn(id).offsetParent;
  // state is a strip button as the user meets it: [off, its reason, its tooltip's first line]
  const state = id => { const b = btn(id); return b ? [b.disabled, b.dataset.why || '', (b.dataset.tip || '').split('\n')[0]] : null; };
  const right = () => (CB.rp.slots.visible('right') ? CB.panes.active('right') : '');
  const pane = id => q(`#rpanel > [data-rp-pane="${id}"]`);
  const drawn = id => right() === id && !!pane(id) && pane(id).checkVisibility();
  // a tooltip's shortcut as this platform words it ("(⌥3)" on a Mac, "(Alt+3)" elsewhere)
  const key = n => wbutil.keyTip(`(Alt+${n})`);
  const PLANS = '/api/tickets/plans', CAPTURES = '/api/artifacts';
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.rp.ticket() === 'ACME-12', 10000, 'ACME-12 shown with its ticket');
      await until(() => UNREAD.waiting(PLANS) > 0 && UNREAD.waiting(CAPTURES) > 0 && shownBtn('plan') && shownBtn('artifacts'), 8000, 'its plans and captures asked for, both buttons drawn');

      // ---- the first reads on their way: both buttons on, saying so
      check('while its plans are read the Plan button is on, never "No plan for this ticket yet"', state('plan'), [false, '', `Plan: reading… ${key(3)}`]);
      check('while its captures are read the QA button is on, never "No QA captures or report yet"', state('artifacts'), [false, '', `QA: reading… ${key(4)}`]);

      // ---- Plan: a press shows its pane, looking for the plans; a failed read says why; Try again
      btn('plan').click();
      await until(() => drawn('plan'), 3000, 'a press while the plans are read shows the Plan pane');
      check('one press while the plans are read: the right slot on Plan, its pane drawn, looking for them', [right(), drawn('plan'), /Looking for the plans/.test(words(pane('plan')))], ['plan', true, true]);
      UNREAD.answer(PLANS, 500);
      await until(() => /Cannot list ACME-12's plans/.test(words(pane('plan'))), 5000, 'a failed read of the plans: the pane says why');
      check('a failed read of the plans: the pane says why, with Try again', [/Cannot list ACME-12's plans/.test(words(pane('plan'))), !!q('[data-pl="retry"]', pane('plan'))], [true, true]);
      check('a failed read keeps the Plan button on, saying the plans are not listed', state('plan'), [false, '', `Plan: not listed ${key(3)}`]);
      q('[data-pl="retry"]', pane('plan')).click();
      await until(() => UNREAD.waiting(PLANS) > 0, 3000, 'Try again asks for the plans again');
      UNREAD.answer(PLANS);
      await until(() => /^Plan: ACME-12-/.test(state('plan')[2]), 8000, 'Try again lists the plans');
      check('Try again: the Plan button on, titled with the plan', [state('plan')[0], state('plan')[1], /^Plan: ACME-12-(consent-plan|research)\.md/.test(state('plan')[2])], [false, '', true]);

      // ---- QA, the same
      check('the QA button still on while its captures are read', state('artifacts'), [false, '', `QA: reading… ${key(4)}`]);
      btn('artifacts').click();
      await until(() => drawn('artifacts'), 3000, 'a press while the captures are read shows the QA pane');
      check('one press while the captures are read: the right slot on QA, its pane drawn', [right(), drawn('artifacts')], ['artifacts', true]);
      UNREAD.answer(CAPTURES, 500);
      await until(() => /Cannot list ACME-12's captures/.test(words(pane('artifacts'))), 5000, 'a failed read of the captures: the pane says why');
      check('a failed read of the captures: the pane says why, with Try again', [/Cannot list ACME-12's captures/.test(words(pane('artifacts'))), !!q('[data-af="refresh"]', pane('artifacts'))], [true, true]);
      check('a failed read keeps the QA button on, saying the captures are not listed', state('artifacts'), [false, '', `QA: not listed ${key(4)}`]);
      q('[data-af="refresh"]', pane('artifacts')).click();
      await until(() => UNREAD.waiting(CAPTURES) > 0, 3000, 'Try again asks for the captures again');
      UNREAD.answer(CAPTURES);
      await until(() => /captures/.test((btn('artifacts').dataset.tip || '').split('\n')[1] || ''), 8000, 'Try again lists the captures');
      check('Try again: the QA button on, counting the captures', [state('artifacts')[0], state('artifacts')[1], /^5 captures/.test((btn('artifacts').dataset.tip || '').split('\n')[1] || '')], [false, '', true]);
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    const failed = OUT.cases.filter(c => !c.ok).length;
    OUT.passed = `${OUT.cases.length - failed} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
