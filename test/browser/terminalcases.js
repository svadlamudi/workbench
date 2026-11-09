'use strict';
// terminalcases.js: the browser tests of the Terminal tab's Close dialog, run in terminal.html
// (run.mjs). A tab's × asks whether to end the session too, which it does as the dialog opens, a
// destructive action: Close in the danger style and the keyboard on Cancel, as every question before
// one starts, a shell's and a claude session's alike; unchecked, Close Tab Only is its primary action,
// and checked again Close is the danger style's again; Esc closes it, nothing ended; Close ends the
// session (DELETE /api/sessions) and Close Tab Only closes its tab alone. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  const dialog = () => $('.modal.term-close');
  const tabs = () => [...document.querySelectorAll('#bTermTabs .term-tab')].map(t => t.dataset.name);
  // ask clicks the × of a session's tab, which opens the Close dialog
  async function ask(name) {
    $(`#bTermTabs .term-tab[data-name="${name}"] .term-tab-x`).click();
    await until(() => dialog());
    return dialog();
  }
  // looks is the dialog's action as it shows, its style, and the button the keyboard is on
  const looks = m => {
    const ok = $('.ok', m), a = document.activeElement;
    return { ok: ok.textContent, style: ['danger', 'primary'].filter(c => ok.classList.contains(c)), keyboard: a && a.matches('.modal.term-close button') ? a.textContent : a && a.tagName };
  };
  const key = k => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  // ---- the workspace's sessions, a tab each
  async function start() {
    CB.emit('ready');
    await until(() => tabs().length === 2);
    check('the workspace\'s sessions have a tab each', tabs(), ['api-sh', 'PROJ-5-1']);
  }

  // ---- the dialog as it opens, its checkbox, Esc
  async function opens() {
    const m = await ask('api-sh'), end = $('.end', m);
    check('a tab\'s × asks, Also end the session checked: Close in the danger style, the keyboard on Cancel', [end.checked, looks(m)],
      [true, { ok: 'Close', style: ['danger'], keyboard: 'Cancel' }]);
    end.click();
    check('unchecked, Close Tab Only is its primary action', [end.checked, looks(m).ok, looks(m).style], [false, 'Close Tab Only', ['primary']]);
    end.click();
    check('checked again, Close in the danger style', [end.checked, looks(m).ok, looks(m).style], [true, 'Close', ['danger']]);
    $('.cancel', m).focus();
    key('Escape');
    check('Esc closes it, nothing ended', [!!dialog(), ENDED, tabs()], [false, [], ['api-sh', 'PROJ-5-1']]);
    const c = await ask('PROJ-5-1');
    check('a claude session\'s too, its conversation to resume later', [$('.tc-note', c).textContent, looks(c)],
      ['Its conversation can be resumed later.', { ok: 'Close', style: ['danger'], keyboard: 'Cancel' }]);
    $('.cancel', c).click();
    check('Cancel closes it, nothing ended', [!!dialog(), ENDED], [false, []]);
  }

  // ---- Close ends the session; Close Tab Only closes the tab alone
  async function closes() {
    let m = await ask('PROJ-5-1');
    $('.ok', m).click();
    await until(() => !dialog());
    check('Close ends the session and its tab goes', [ENDED, tabs()], [['PROJ-5-1'], ['api-sh']]);
    m = await ask('api-sh');
    $('.end', m).click();
    $('.ok', m).click();
    await until(() => !dialog());
    check('Close Tab Only closes the tab, the session left running', [ENDED, tabs()], [['PROJ-5-1'], []]);
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [start, opens, closes]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
