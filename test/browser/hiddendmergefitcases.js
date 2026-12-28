'use strict';
// hiddendmergefitcases.js: w127i, the Merge tab's head in a narrow pane, run in hiddend-mergefit.html
// (ship.html's world: PROJ-12's three PRs, the merge run played at once). Since w127d its five buttons
// stand in every state (Ready for review, Merge N in order, Pause / Resume / Not running, Try again,
// Send to the agent), off with why where they do not apply: the W127 walk (offsweep at 412) found the
// off ones drawn past the window. At each width the pane is given (the host: a 412 and a 380 wide
// window's, narrower, and maximized), no button lies past the pane; where the five do not fit on one
// line the off ones give way (prs.js fitMergeActs), Merge N in order and every one that is on staying.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const $ = (s, r = document) => r.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const pane = $('#rpPRs');
  const host = $('#host');
  const tab = () => ($('.pp', pane) || { dataset: {} }).dataset.tab;
  const buttons = () => [...pane.querySelectorAll('.ps-head .ps-acts button')];
  const drawn = () => buttons().filter(b => b.getClientRects().length).map(words);
  const on = () => buttons().filter(b => !b.disabled).map(words);
  // past lists the head's buttons drawn past the pane (the host) or the window, by their words
  const past = () => {
    const h = host.getBoundingClientRect();
    return buttons().filter(b => b.getClientRects().length).filter(b => { const r = b.getBoundingClientRect(); return r.left < h.left - 0.5 || r.right > h.right + 0.5 || r.right > innerWidth + 0.5; })
      .map(b => `${words(b)} at ${Math.round(b.getBoundingClientRect().left)}–${Math.round(b.getBoundingClientRect().right)}, pane ${Math.round(h.left)}–${Math.round(h.right)}`);
  };
  const asked = () => document.querySelector('.cf-dialog:not(.mo-copy)');
  const yes = async () => { await until(() => !!asked()); asked().querySelector('.cf-ok').click(); await until(() => !asked()); };
  // widthAt gives the pane w px, as the window's width would, and has its observers told
  async function widthAt(w) {
    host.style.width = `${w}px`;
    dispatchEvent(new Event('resize'));
    if (window.resized) resized();
    await sleep(150);
  }
  // PANES are the pane's widths: maximized in a 1280 window, the window's less its rail at 412 and 380, and a narrow pane of a wide one
  const PANES = [[1200, 'maximized at 1280'], [372, 'at 412'], [340, 'at 380'], [280, 'a narrow pane']];

  try {
    ACTIVE = 'prs';
    pane.classList.remove('hidden');
    CB.rpTabs.prs.show();
    await until(() => !!tab(), 8000, 'the PRs pane drawn');
    CB.prs.tab('merge');
    await until(() => tab() === 'merge' && buttons().length === 5, 8000, 'the Merge tab and its five buttons');

    // nothing run yet: Merge 3 in order on, the other four off
    check('w127i the Merge tab stands its five buttons, Merge 3 in order on', [buttons().map(words), on()],
      [['Ready for review', 'Merge 3 in order', 'Not running', 'Try again', 'Send to the agent'], ['Merge 3 in order']]);
    for (const [w, where] of PANES) {
      await widthAt(w);
      check(`w127i ${where} (pane ${w}px), nothing run: no button past the pane`, past(), []);
      check(`w127i ${where} (pane ${w}px), nothing run: ${w >= 1000 ? 'all five drawn on one line' : 'the off ones give way, Merge 3 in order stays'}`,
        drawn(), w >= 1000 ? ['Ready for review', 'Merge 3 in order', 'Not running', 'Try again', 'Send to the agent'] : ['Merge 3 in order']);
    }

    // stopped on a CI failure: Try again and Send to the agent on, Merge in order off but staying
    await widthAt(640);
    $('[data-ps="merge-start"]', pane).click();
    await until(() => !!asked());
    ROWS[URLS.api] = { checks: 'red', failing: [{ name: 'test' }] };
    await yes();
    await until(() => !!$('.ps-note.ps-bad', pane), 8000, 'the run stopped');
    check('w127i stopped: Try again and Send to the agent are on', on(), ['Try again', 'Send to the agent']);
    for (const [w, where] of PANES) {
      await widthAt(w);
      check(`w127i ${where} (pane ${w}px), stopped: no button past the pane`, past(), []);
      check(`w127i ${where} (pane ${w}px), stopped: ${w >= 1000 ? 'all five drawn' : 'the off ones give way but Merge in order, Try again and Send to the agent stay'}`,
        drawn().filter(x => !/^Merge/.test(x)).concat(drawn().some(x => /^Merge/.test(x)) ? ['Merge…'] : []),
        w >= 1000 ? ['Ready for review', 'Not running', 'Try again', 'Send to the agent', 'Merge…'] : ['Try again', 'Send to the agent', 'Merge…']);
    }
    // a busy one keeps its box (CB.busy): an off one, made busy where the fit drops it, stays drawn
    await widthAt(340);
    { const b = buttons().find(x => words(x) === 'Not running');
      b.classList.add('is-busy');
      check('w127i a busy button keeps its box where the fit would drop it', drawn().includes('Not running'), true);
      b.classList.remove('is-busy'); }
    check('the page threw no error', ERRORS, []);
  } catch (err) {
    OUT.error = String((err && err.stack) || err);
  } finally {
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $('#out').textContent = JSON.stringify(OUT);
  }
})();
