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
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  // upon is until for what a change sets going: it answers in the microtask of the change (upon.js)
  const upon = (fn, ms = 8000, label) => window.upon(fn, ms).then(ok => { if (!ok && label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return ok; });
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
      'idle terminals killed, its workspace removed, and a merged one marked done; it shows what goes and asks first');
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
    const fold = $('details.wm-disc', dialog());
    check('Z5-15: its line says what a cleanup removes in one line; the rest is a closed What goes fold under the rows, an icon a line, in the profile\'s words',
      [text($('.cu-what', dialog())), Math.round($('.cu-what', dialog()).getBoundingClientRect().height) <= 20, !!fold && !fold.open, !!fold && text($('summary', fold)).startsWith('What goes'),
        !!fold && !!($('.cu-rows', dialog()).compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING), fold ? [...fold.querySelectorAll('.cu-goes li')].filter(li => li.querySelector('svg')).map(text) : []],
      ['Removes each workspace and its merged branches; nothing is forced.', true, true, true, true, ['Its idle terminals', 'Its space, with the docs and captures in its ticket-docs',
        'Its worktrees, and its branches once merged', 'Its Agent tab conversations', 'Its review, set aside first', 'Its editor drafts', 'A queued pull', 'Its hold on the dev env']]);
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

  // ---- MO-chrome-10: the dialog fades in over its scrim, eases to its new height as its dry run
  // lands, and closes as a still copy fading where it was, the dialog itself gone at once
  async function motion() {
    const M = CB.motion, kinds = el => (el ? el.getAnimations().map(a => [Math.round(a.effect.getTiming().duration), Object.keys(a.effect.getKeyframes()[0]).filter(k => !['offset', 'easing', 'composite', 'computedOffset', 'boxSizing'].includes(k)).sort().join(' ')]) : null);
    M.reduced(false);
    POSTS.length = 0;
    button().click();
    await upon(() => dialog());
    check('the dialog fades in and settles 6px over --motion-fast, its scrim fading in under it (MO-chrome-10)', [kinds(dialog()), kinds($('#modalBack'))], [[[120, 'opacity translate']], [[120, 'opacity translate']]]);
    const h0 = dialog().getBoundingClientRect().height;
    // the fade is held where it is, so it still goes on when the dry run lands however long that takes
    for (const a of dialog().getAnimations()) a.pause();
    const landed = () => rows().every(r => r.dataset.state !== 'checking') && !ok().disabled;
    await upon(() => dialog().getAnimations().some(a => 'height' in (a.effect.getKeyframes()[0] || {})) || landed());
    const sized = kinds(dialog()).filter(k => k[1] === 'height');
    const goesTo = dialog().getAnimations().filter(a => 'height' in (a.effect.getKeyframes()[0] || {})).map(a => parseFloat(a.effect.getKeyframes().pop().height));
    check('as its dry run lands it eases to its new height over --motion-size, and its fade goes on', [sized.length > 0 && sized.every(k => k[0] === 170), kinds(dialog()).some(k => k[1] === 'opacity translate'), goesTo.length > 0 && goesTo.every(h => Math.round(h) !== Math.round(h0))], [true, true, true]);
    await until(landed);
    {
      // content that grows by itself (CB.motion.enter, by its height) carries the dialog with it: the
      // dialog adds no ease of its own, so with every ease finished before the dialog hears of the
      // change (a test's settle, a tab put away and back), nothing is left pinning it short
      const finishAll = () => document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); });
      finishAll();
      await sleep(0);
      const note = document.createElement('p');
      note.textContent = 'Two of these have work that is not pushed yet.';
      dialog().querySelector('.form, .body, .rows') ? dialog().querySelector('.form, .body, .rows').appendChild(note) : dialog().appendChild(note);
      M.enter(note);
      const grew = kinds(note).some(k => k[1].split(' ').includes('height'));
      finishAll();
      await sleep(0);
      const pinned = dialog().getAnimations().filter(a => a.playState === 'running').map(a => Object.keys(a.effect.getKeyframes()[0]).filter(k => k === 'height' || k === 'width').join());
      const natural = dialog().style.height === '' && dialog().style.width === '';
      check('content that grows by itself carries the dialog: once every ease is finished, the dialog runs no ease of its size and has its own height, nothing pinned',
        [grew, pinned, natural], [true, [], true]);
      note.remove();
      finishAll();
      await sleep(0);
    }
    {
      // a transform on the dialog (its entrance's scale; the runner's reduced motion drops the CSS one,
      // so the case puts one on) is no part of its box: each growth eases from the layout height it
      // has to the one it takes, never the scaled ones, so its first frame is the frame before it
      const finishAll = () => document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); });
      const d = dialog(), body = d.querySelector('.form') || d, near = (a, b) => Math.abs(a - b) <= 1;
      const ease = () => d.getAnimations().filter(a => 'height' in (a.effect.getKeyframes()[0] || {})).pop();
      const grow = async () => {
        const p = document.createElement('p');
        p.className = 'cu-scale-note';
        p.textContent = 'One more line that grows the dialog.';
        const eased = upon(() => !!ease());
        body.insertBefore(p, body.querySelector('.row-btns'));
        await eased;
        const a = ease(), k = a ? a.effect.getKeyframes().map(f => parseFloat(f.height)) : [NaN, NaN];
        finishAll();
        await sleep(0);
        return k;
      };
      finishAll();
      await sleep(0);
      finishAll();
      await sleep(0);
      const h0 = d.offsetHeight;
      d.style.scale = '0.5';
      const k1 = await grow(), h1 = d.offsetHeight, k2 = await grow(), h2 = d.offsetHeight;
      // a line more halfway through an ease: the next ease starts at the frame shown, not where the
      // first was going
      const line = () => { const p = document.createElement('p'); p.className = 'cu-scale-note'; p.textContent = 'One more line that grows the dialog.'; body.insertBefore(p, body.querySelector('.row-btns')); };
      const began = upon(() => !!ease());
      line();
      await began;
      const first = ease();
      if (first) first.currentTime = first.effect.getTiming().duration / 2;
      const shown = parseFloat(getComputedStyle(d).height);
      const followed = upon(() => !!ease() && ease() !== first);
      line();
      await followed;
      const next = ease(), k3 = next && next !== first ? next.effect.getKeyframes().map(f => parseFloat(f.height)) : [NaN, NaN];
      finishAll();
      await sleep(0);
      const h3 = d.offsetHeight;
      d.style.scale = '';
      for (const n of d.querySelectorAll('.cu-scale-note')) n.remove();
      await sleep(0);
      finishAll();
      await sleep(0);
      check('scaled (as by its entrance), the dialog grows from the layout height it has to the one it takes, twice over, never from or to the scaled box; a line more halfway through an ease starts the next from the frame shown',
        [h1 > h0, near(k1[0], h0), near(k1[1], h1), near(k2[0], h1), near(k2[1], h2), shown > h2 + 1, near(k3[0], shown), near(k3[1], h3)], [true, true, true, true, true, true, true, true]);
    }
    $('.btn.cancel', dialog()).click();
    const copies = [...document.querySelectorAll('.mo-copy')];
    check('Cancel: the dialog and its scrim go at once, each a still inert copy fading out where it was', [!!dialog(), $('#modalBack').classList.contains('hidden'), copies.length, copies.every(c => c.inert && !c.id && !c.classList.contains('modal')), copies.map(c => kinds(c)[0][0])], [false, true, 2, true, [120, 120]]);
    document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); });
    await sleep(0);
    M.reduced(true);
    button().click();
    await until(() => dialog());
    await until(() => rows().every(r => r.dataset.state !== 'checking') && !ok().disabled);
    check('under reduced motion it opens, grows and closes with no animation and no copy', [kinds(dialog()), kinds($('#modalBack'))], [[], []]);
    $('.btn.cancel', dialog()).click();
    check('nor leaves a copy', [!!dialog(), document.querySelectorAll('.mo-copy').length], [false, 0]);
    M.reduced(null);
    await sleep(100);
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
    for (const phase of [board, previewThenCancel, motion, run, closedWhileRunning, brokenAnswer, nothingLeft]) {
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
