'use strict';
// cleanupcases.js: the browser tests of the Board's Clean up, run in cleanup.html (run.mjs). The
// Board's header has Clean up beside Refresh, counting the three finished tickets that keep a
// workspace. It opens a dialog of a row per ticket in the Board's order, each checked and previewed at
// once (one dry run of POST /api/tickets/cleanup for them all): what goes and whether it is marked
// done, on a line of its own, or for the ticket whose dry run is blocked its reason, unchecked and off;
// Clean up N counts the rows checked. Cancel runs nothing. Clean up N sends the checked keys, in order,
// and each row shows its outcome as its line lands, the header's button spinning meanwhile; then a
// toast says what it did, and the keyboard stays in the dialog as the cleaned-up tickets' workspace
// tabs close. Closing the dialog while it runs stops nothing. An answer that breaks off leaves the rows
// it gave no answer for unknown, and the header's button waits while the board says the run goes on.
// With no ticket left to clean up the button is off and says why, and without a ticket tool it is
// gone. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(20); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  const button = () => $('.bd-cleanup');
  const dialog = () => $('.modal.dash-cleanup');
  const text = e => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
  const rows = () => [...dialog().querySelectorAll('.cu-row')];
  const rowOf = key => $(`.cu-row[data-key="${key}"]`, dialog());
  const states = () => rows().map(r => [r.dataset.key, r.dataset.state, $('.cu-pick', r).checked, $('.cu-pick', r).disabled]);
  const plans = () => rows().map(r => text($('.cu-plan', r)));
  const ok = () => $('.btn.ok', dialog());
  const sent = () => POSTS.filter(p => p.path === 'tickets/cleanup').map(p => p.body);

  async function board() {
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.refresh();
    await until(() => button());
    const b = button();
    check('the Board\'s header has Clean up beside Refresh, counting the finished tickets that keep a workspace',
      [b.getAttribute('aria-label'), b.disabled, b.nextElementSibling.classList.contains('bd-when') || b.nextElementSibling.classList.contains('bd-refresh')],
      ['Clean up 3', false, true]);
    check('its tooltip says what it does', b.title, 'Clean up the 3 finished tickets that keep a workspace, as the refresh closes one out: ' +
      'idle terminals killed, tix clean, and a merged one marked done; it shows what goes and asks first');
  }

  // open opens the dialog and waits for every row's dry run
  async function open() {
    POSTS.length = 0;
    button().click();
    await until(() => dialog());
    await until(() => rows().every(r => r.dataset.state !== 'checking') && !ok().disabled);
  }

  // ---- the dialog: its rows, previewed, then Cancel
  async function previewThenCancel() {
    POSTS.length = 0;
    button().click();
    await until(() => dialog());
    check('it opens on the candidates in the Board\'s order, each checked, checking at first', [text($('h2', dialog())), states(), ok().disabled],
      ['Clean up finished tickets', [['PROJ-12', 'checking', true, false], ['PROJ-11', 'checking', true, false], ['PROJ-13', 'checking', true, false]], true]);
    check('its line says what a cleanup removes, in the profile\'s words', text($('.cu-what', dialog())),
      'Each cleanup kills the ticket\'s idle terminals, then tix clean removes its space, the docs and captures in its ticket-docs with it, its worktrees, ' +
      'and its branches once merged; what else the ticket left goes with it, as each row lists: its Agent tab conversations, its review (set aside first), ' +
      'its editor drafts, a queued pull, its hold on the dev env. Nothing is forced: a ticket it would refuse, or with work running, is left as it is.');
    check('each row names its lane', rows().map(r => text($('.cu-lane', r))), ['Released', 'Done', 'Done']);
    await until(() => rows().every(r => r.dataset.state !== 'checking') && !ok().disabled);
    check('one dry run previews them all', sent(), [{ keys: ['PROJ-12', 'PROJ-11', 'PROJ-13'], dryRun: true }]);
    check('a ticket that cannot be cleaned up now is unchecked and off, the others checked', states(),
      [['PROJ-12', 'ready', true, false], ['PROJ-11', 'ready', true, false], ['PROJ-13', 'blocked', false, true]]);
    check('each row says what goes, and whether it is marked done, or why not', plans(), [
      'web: remove /ws/PROJ-12/web (wtg delete) web: delete merged branch me/PROJ-12 marks it done',
      'web: remove /ws/PROJ-11/web (wtg delete) web: delete merged branch me/PROJ-11 kills PROJ-11-sh-1',
      'web: uncommitted changes in ~/ws/PROJ-13/web',
    ]);
    const plan = $('.cu-plan', rowOf('PROJ-12')), then = $('.cu-then', plan), lines = document.createRange();
    lines.selectNodeContents(plan.firstChild);
    const last = Math.max(...[...lines.getClientRects()].map(r => r.bottom)), at = then.getBoundingClientRect();
    check('what follows the plan has a line of its own, under the dry run\'s last', [text(then), Math.round(at.left - plan.getBoundingClientRect().left), at.top >= last - 1],
      ['marks it done', 0, true]);
    check('Clean up N counts the rows checked', [ok().textContent, ok().disabled], ['Clean up 2', false]);
    $('.cu-pick', rowOf('PROJ-11')).click();
    check('unchecking a row takes it off the count', ok().textContent, 'Clean up 1');
    $('.cu-pick', rowOf('PROJ-11')).click();
    $('.btn.cancel', dialog()).click();
    await sleep(100);
    check('Cancel closes it and runs nothing', [!!dialog(), sent().filter(b => !b.dryRun)], [false, []]);
  }

  // ---- Clean up N: the checked keys, each row's outcome as it lands
  async function run() {
    await open();
    TOASTS.length = 0;
    ok().click();
    await until(() => sent().length === 2 && rowOf('PROJ-12').dataset.state === 'cleaned');
    check('Clean up 2 sends the checked keys, in order, and no dry run flag', sent()[1], { keys: ['PROJ-12', 'PROJ-11'] });
    check('the first row shows its outcome as it lands, the next one being cleaned up', [states(), plans().slice(0, 2)],
      [[['PROJ-12', 'cleaned', true, true], ['PROJ-11', 'running', true, true], ['PROJ-13', 'blocked', false, true]], ['Cleaned up and marked done', 'Cleaning up…']]);
    check('meanwhile the buttons are Close alone, and the header\'s Clean up spins', [[...dialog().querySelectorAll('.row-btns .btn')].filter(b => !b.classList.contains('hidden')).map(b => b.textContent),
      button().disabled, text(button())], [['Close'], true, 'Cleaning up1/2']);
    await until(() => RUN.held.length);
    RUN.go();
    await until(() => rowOf('PROJ-11').dataset.state === 'cleaned');
    await until(() => TOASTS.length);
    check('then the next row shows its own', plans(), ['Cleaned up and marked done', 'Cleaned up', 'web: uncommitted changes in ~/ws/PROJ-13/web']);
    check('a toast says what it did', TOASTS, ['Cleaned up PROJ-12 and PROJ-11']);
    await until(() => button() && !button().disabled);
    check('the header\'s Clean up is back once it ended', button().getAttribute('aria-label'), 'Clean up 3');
    check('closing the workspace tabs of the tickets cleaned up leaves the keyboard in the dialog, on Close',
      [CLOSED.slice(), document.activeElement === $('.btn.cancel', dialog())], [['/ws/PROJ-12', '/ws/PROJ-11'], true]);
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('so Escape closes it', !!dialog(), false);
  }

  // ---- an answer that breaks off: the server goes on, so the rows it gave no answer for say it may
  // still be cleaning them up, and the header's Clean up waits while the board says the run has
  // tickets yet to finish
  async function brokenAnswer() {
    await open();
    TOASTS.length = 0;
    RUN.broken = true;
    DASHBOARD.cleaningUp = ['PROJ-11'];
    ok().click();
    await until(() => TOASTS.length);
    check('the row answered shows its outcome, the one left without an answer that the server may still be cleaning it up',
      [states().slice(0, 2), plans().slice(0, 2)], [[['PROJ-12', 'cleaned', true, true], ['PROJ-11', 'unknown', true, true]], ['Cleaned up and marked done', dashutil.CLEANUP_LOST]]);
    check('the toast says so too', TOASTS.slice(), ['Cleaned up PROJ-12; no answer for 1 ticket: the connection broke, and the server may still be cleaning it up']);
    await until(() => button() && button().title === 'Cleaning up PROJ-11…');
    check('the header\'s Clean up waits while the board says the run has a ticket yet to finish', [button().disabled, button().title, text(button())],
      [true, 'Cleaning up PROJ-11…', 'Cleaning up1']);
    RUN.broken = false;
    DASHBOARD.cleaningUp = [];
    CB.dash.refresh();
    await until(() => button() && !button().disabled);
    check('and is back once the board says the run finished', button().getAttribute('aria-label'), 'Clean up 3');
    $('.btn.cancel', dialog()).click();
  }

  // ---- closing the dialog while it runs stops nothing
  async function closedWhileRunning() {
    await open();
    TOASTS.length = 0;
    ok().click();
    await until(() => rowOf('PROJ-12').dataset.state === 'cleaned');
    $('.btn.cancel', dialog()).click();
    check('Close while it runs closes the dialog, the header\'s button still spinning', [!!dialog(), button().disabled], [false, true]);
    await until(() => RUN.held.length);
    RUN.go();
    await until(() => TOASTS.length);
    check('the run goes on to its end and toasts', TOASTS, ['Cleaned up PROJ-12 and PROJ-11']);
  }

  // ---- with nothing left to clean up the button is off and says why; without a ticket tool it is gone
  async function nothingLeft() {
    for (const t of DASHBOARD.tickets) t.flags = [];
    CB.dash.refresh();
    await until(() => button() && button().disabled);
    check('with no ticket to clean up it is off, its tooltip saying why', [button().getAttribute('aria-label'), button().disabled, button().title],
      ['Clean up 0', true, 'No finished ticket has a workspace left']);
    const on = wbprofile.get(), off = JSON.parse(read('../fixtures/profile-off.json'));
    wbprofile.set({ ...on, features: off.features, tool: off.tool });
    CB.dash.show();
    CB.dash.refresh();
    await sleep(200);
    check('without a ticket tool there is no Clean up', !!button(), false);
    wbprofile.set(on);
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [board, previewThenCancel, run, closedWhileRunning, brokenAnswer, nothingLeft]) {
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
