'use strict';
// prsreadcases.js: the browser test of w129c, run in prsread.html (run.mjs). A workspace's PRs not
// read yet are not "none": while ACME-12's first GET /api/prs/workspace waits (prsreadstub.js), its
// PRs button is on, saying it reads them, and a press shows the PRs pane at once (the press a narrow
// window's walk lost: the button was off, "No pull requests in this workspace", until the answer
// came, and Chrome gives a disabled button no click). A read that fails keeps the button on, saying
// the PRs are not listed, the pane saying why with Try again; Try again lists them. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = (s, root = document) => root.querySelector(s);
  const qa = (s, root = document) => [...root.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const btn = () => q('.vstrip [data-rtool="prs"]');
  const btnShown = () => !!btn() && !btn().classList.contains('hidden') && !!btn().offsetParent;
  const tip = () => (btn() ? btn().dataset.tip || '' : '');
  const why = () => (btn() ? btn().dataset.why || '' : '');
  const pp = () => q('#rpPRs');
  const right = () => (CB.rp.slots.visible('right') ? CB.panes.active('right') : '');
  const ppShown = () => right() === 'prs' && !!pp() && pp().checkVisibility();
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { API } = PRSB;
      PRSB.prs = [API];
      await until(() => READY && S.pid === 'acme-12' && PRSR.asked > 0 && btnShown(), 8000, 'ACME-12 shown, its PRs asked for, the PRs button drawn');

      // ---- the first read on its way: the button is on, saying so; a press shows the pane
      check('the read on its way: one ask, nothing answered', [PRSR.asked, PRSR.waiting.length], [1, 1]);
      check('the right slot is not on PRs before the press', right() === 'prs', false);
      check('while the PRs are read the button is on, never "No pull requests"', [btn().disabled, why(), tip()], [false, '', 'PRs: reading…']);
      btn().click();
      await until(ppShown, 3000, 'a press while the PRs are read shows the PRs pane');
      check('one press while the PRs are read: the right slot on PRs, its pane drawn', [right(), ppShown()], ['prs', true]);
      check('the pane lists nothing and says no "No PRs yet" before the answer', [qa('.pp-pr', pp()).length, !!q('.pa-empty', pp())], [0, false]);
      check('the press asked nothing more while the read is on its way', PRSR.asked, 1);

      // ---- the read fails: the button stays on, saying they are not listed; the pane says why
      PRSR.held = true;
      PRSR.answer(500);
      await until(() => /Cannot list/.test(words(pp())), 5000, 'a failed read: the pane says why');
      check('a failed read: the pane says why, with Try again', [/Cannot list this workspace's pull requests/.test(words(pp())), qa('[data-pp="refresh"]', pp()).map(words)], [true, ['Try again']]);
      check('a failed read keeps the button on and the pane shown, saying the PRs are not listed', [btn().disabled, why(), tip(), right()], [false, '', 'PRs: not listed', 'prs']);

      // ---- Try again lists them; the button counts them
      PRSR.held = false;
      q('[data-pp="refresh"]', pp()).click();
      await until(() => qa('.pp-pr', pp()).length === 1, 8000, 'Try again lists the PR');
      check('Try again: the pane lists the PR, the button on and counting it', [qa('.pp-pr', pp()).length, btn().disabled, why(), /^PRs: 1\b/.test(tip())], [1, false, '', true]);
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    const failed = OUT.cases.filter(c => !c.ok).length;
    OUT.passed = `${OUT.cases.length - failed} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
