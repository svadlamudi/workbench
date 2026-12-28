'use strict';
// cleanupcases.js: the browser tests of the Board's Clean up, run in cleanup.html (run.mjs). The
// Board's header has Clean up beside Refresh, counting the three finished tickets that keep a
// workspace. It opens a dialog of a row per ticket in the Board's order, each checked and previewed at
// once (one dry run of POST /api/tickets/cleanup for them all): what goes and whether it is marked
// done, on a line of its own, or for the ticket whose dry run is blocked its reason, unchecked and off;
// Clean up N counts the rows checked. Cancel runs nothing. Clean up N is the confirm: it sends the
// checked keys, in order, as a job (cleanupjob.go), and the dialog becomes the job's view (bg-work
// 3.1): the line with Stop, Run in background, a row per ticket showing its outcome as it lands, the
// header's button counting the run and bringing it back; the keyboard stays in the dialog as the
// cleaned-up tickets' workspace tabs close, and it ends in place, in no toast. In the background the
// header's button, Clean up again and a card's line bring the dialog back; a ticket left alone keeps
// "Not cleaned: why" with Retry on its card, which cleans it up alone. Stop asks the job to stop; a
// refusal stays in the dialog; a run the job does not know of still holds the header's button. Two
// cleanups at once count together on it. With no ticket left to clean up the button is off and says why, and without a ticket tool it is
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
    {
      // a long title at 412 (the sheet 396px wide) wraps under its key, read whole, rather than cut
      const t = $('.cu-title', rows()[0]), was = t.textContent;
      t.textContent = 'Make the CSV export stream rows instead of building the file';
      dialog().style.width = '396px';
      check('at 412 a row\'s long title wraps, read whole', [t.scrollWidth <= t.clientWidth + 1, t.getBoundingClientRect().height > 20], [true, true]);
      t.textContent = was;
      dialog().style.width = '';
    }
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
    lines.setStartBefore(plan.firstChild);
    lines.setEndBefore(then);
    const last = Math.max(...[...lines.getClientRects()].map(r => r.bottom)), at = then.getBoundingClientRect();
    check('what follows the plan has a line of its own, under the dry run\'s last', [text(then), Math.round(at.left - plan.getBoundingClientRect().left), at.top >= last - 1],
      ['marks it done', 0, true]);
    {
      // the dry run's lines are the tool's, set as code; the rest of a row is words in the dialog's font
      const font = el => getComputedStyle(el).fontFamily, code = getComputedStyle(document.documentElement).getPropertyValue('--code-font').trim();
      const p11 = $('.cu-plan', rowOf('PROJ-11')), p13 = $('.cu-plan', rowOf('PROJ-13'));
      check('the tool\'s lines are code, the words are not', [[...p11.querySelectorAll('.cu-tool')].map(text), [...p11.querySelectorAll('.cu-tool')].every(e => font(e) === code), font(p11) === font(dialog()), font(p13) === font(dialog()), !!p13.querySelector('.cu-tool')],
        [['web: remove /ws/PROJ-11/web (wtg delete)', 'web: delete merged branch me/PROJ-11'], true, true, true, false]);
    }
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

  // ---- Clean up N: the confirm; the run is a job, the dialog its view
  const jline = () => text($('.jb-line .ld-t', dialog()));
  const jend = () => text($('.jb-t', dialog()));
  const foot = () => [...dialog().querySelectorAll('.row-btns .btn')].map(text);
  const primaryFocused = () => document.activeElement === $('.row-btns .btn.ok', dialog());
  const runRows = () => rows().map(r => [r.dataset.key, r.dataset.state]);
  const press = (key, el) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const card = key => $(`.bcard[data-id="t:${key}"]`);
  const cardLine = key => { const row = card(key) && $('.bc-jobrow', card(key)); return row ? [...row.children].map(text).join(' · ') : ''; };
  const refresh = () => CB.activity.refresh();
  const failedLine = (key, reason) => ({ key, ok: false, reason, markDone: false, steps: [], sessions: [], killed: [] });

  async function run() {
    await open();
    TOASTS.length = 0;
    CLOSED.length = 0;
    ok().click();
    if (!await until(() => dialog() && dialog().dataset.job, 8000, 'the run\'s job')) return;
    const job = dialog().dataset.job;
    check('Clean up 2 sends the checked keys, in order, as a job, with no dry run flag', sent()[1], { keys: ['PROJ-12', 'PROJ-11'], job: true });
    check('the dialog becomes the job\'s view: its title, the line with Stop, Run in background alone and focused, a row per ticket waiting, the checkboxes and the What goes fold gone',
      [text($('h2', dialog())), jline(), !!$('.jb-line .ld-cancel:not(:disabled)', dialog()), foot(), primaryFocused(), runRows(), plans(), dialog().querySelectorAll('.cu-pick').length, !!$('.cu-goes', dialog())],
      ['Clean up finished tickets', 'Cleaning up 2 tickets', true, ['Run in background'], true, [['PROJ-12', 'ready'], ['PROJ-11', 'ready']], ['Waiting', 'Waiting'], 0, false]);
    await until(() => button() && button().dataset.act === 'job-open');
    check('the header\'s Clean up counts the run, and is a way back to it', [button().getAttribute('aria-label'), button().disabled, text(button())], ['Cleaning up 1 of 2', false, 'Cleaning up0/2']);
    JOBSRV.parts(job, [{ key: 'PROJ-12', state: 'done', text: 'Cleaned up and marked done' }, { key: 'PROJ-11', state: 'running', text: 'Cleaning up…' }], 1);
    JOBSRV.step(job, 'PROJ-11');
    refresh();
    await until(() => rowOf('PROJ-12') && rowOf('PROJ-12').dataset.state === 'cleaned');
    await until(() => text(button()) === 'Cleaning up1/2');
    check('a row shows its outcome as its ticket ends, the next one being cleaned up; the header counts on', [runRows(), plans(), button().getAttribute('aria-label')],
      [[['PROJ-12', 'cleaned'], ['PROJ-11', 'running']], ['Cleaned up and marked done', 'Cleaning up…'], 'Cleaning up 2 of 2']);
    check('the ticket being cleaned up says so on its card', cardLine('PROJ-11'), 'Cleaning up…');
    check('the workspace tab of the ticket cleaned up closes, the keyboard staying in the dialog', [CLOSED.slice(), primaryFocused()], [['/ws/PROJ-12'], true]);
    JOBSRV.parts(job, [{ key: 'PROJ-12', state: 'done', text: 'Cleaned up and marked done' }, { key: 'PROJ-11', state: 'done', text: 'Cleaned up' }], 2);
    JOBSRV.end(job, { text: 'Cleaned up PROJ-12 and PROJ-11', result: [ran('PROJ-12'), ran('PROJ-11')] });
    refresh();
    await until(() => dialog().dataset.state === 'done' && JOBSRV.rec(job).seen);
    check('ended while it shows: how, the rows in the run\'s words, Done focused, its record seen, no toast',
      [jend(), plans(), foot(), primaryFocused(), [...TOASTS], CLOSED.slice()],
      ['Cleaned up PROJ-12 and PROJ-11', ['Cleaned up and marked done', 'Cleaned up'], ['Done'], true, [], ['/ws/PROJ-12', '/ws/PROJ-11']]);
    await until(() => button() && button().dataset.act === 'cleanup');
    check('the header\'s Clean up is back once it ended', button().getAttribute('aria-label'), 'Clean up 3');
    press('Escape', document.activeElement);
    check('Escape closes it', !!dialog(), false);
  }

  // ---- in the background: the header's button, a card's line and the bell bring it back; a ticket
  // left alone keeps why on its card, with Retry, which cleans it up alone
  async function background() {
    await open();
    TOASTS.length = 0;
    ok().click();
    if (!await until(() => dialog() && dialog().dataset.job, 8000, 'the run\'s job')) return;
    const job = dialog().dataset.job;
    press('Escape', dialog());
    check('Escape sends it to the background, the header\'s button counting it', [!!dialog(), JOBSRV.rec(job).state], [false, 'running']);
    await until(() => button() && button().dataset.act === 'job-open');
    button().click();
    await until(() => dialog() && dialog().dataset.job === job);
    check('the header\'s button brings the dialog back as it stands, Run in background focused', [text($('h2', dialog())), runRows(), foot(), primaryFocused()],
      ['Clean up finished tickets', [['PROJ-12', 'ready'], ['PROJ-11', 'ready']], ['Run in background'], true]);
    press('Escape', dialog());
    const before = sent().length;
    CB.dash.cleanup();
    await until(() => dialog() && dialog().dataset.job === job);
    check('Clean up again while it runs brings its dialog back, posting nothing', [sent().length - before, foot()], [0, ['Run in background']]);
    press('Escape', dialog());
    // the bell's Open with the keyboard on a control of the page, as a click there leaves it
    const away = [...document.querySelectorAll('button')].find(x => !x.closest('.modal') && x.getClientRects().length && !x.disabled);
    away.focus();
    const wasAway = document.activeElement === away;
    CB.activity.open(job);
    await until(() => dialog() && dialog().dataset.job === job);
    check('the bell\'s Open with the keyboard elsewhere on the page brings it back, Run in background focused', [wasAway, foot(), primaryFocused()], [true, ['Run in background'], true]);
    press('Escape', dialog());
    const why = 'PROJ-11-sh-1 is running sleep';
    JOBSRV.parts(job, [{ key: 'PROJ-12', state: 'done', text: 'Cleaned up and marked done' }, { key: 'PROJ-11', state: 'failed', text: 'Not cleaned: ' + why, error: why }], 2);
    JOBSRV.end(job, { state: 'failed', text: 'Cleaned up 1 of 2: PROJ-11 left alone', also: why, result: [ran('PROJ-12'), failedLine('PROJ-11', why)] });
    refresh();
    await until(() => /^Not cleaned/.test(cardLine('PROJ-11')), 8000, () => `the card's line: ${cardLine('PROJ-11')}`);
    check('ended in the background: the ticket left alone says why on its card, with Retry; no dialog, no toast', [cardLine('PROJ-11'), !!dialog(), [...TOASTS]],
      ['Not cleaned: ' + why + ' · Retry', false, []]);
    $('.bc-job', card('PROJ-11')).click();
    await until(() => dialog() && dialog().dataset.state === 'failed');
    check('its line brings back how the run ended: Close and Try again', [jend(), foot(), plans()], ['Cleaned up 1 of 2: PROJ-11 left alone', ['Close', 'Try again'], ['Cleaned up and marked done', why]]);
    press('Escape', dialog());
    const posted = sent().length;
    CB.dash.cleanup();
    await until(() => dialog() && dialog().dataset.job === job, 4000, () => `the header's Clean up: dialog ${!!dialog()} job ${dialog() && dialog().dataset.job}`);
    check('Clean up while a ticket the run left alone is still to clean up brings that run back with Try again, posting nothing',
      [dialog() && dialog().dataset.state, foot(), sent().length - posted], ['failed', ['Close', 'Try again'], 0]);
    press('Escape', dialog());
    $('[data-act="cleanup-retry"]', card('PROJ-11')).click();
    await until(() => sent().length && sent()[sent().length - 1].keys.length === 1);
    check('Retry on the card cleans the ticket up alone, as a job', sent()[sent().length - 1], { keys: ['PROJ-11'], job: true });
    await until(() => cardLine('PROJ-11') === 'Waiting to be cleaned up');
    check('the card shows it run', [cardLine('PROJ-11'), !!dialog()], ['Waiting to be cleaned up', false]);
    const again = cleanupJobOf('PROJ-11');
    JOBSRV.parts(again, [{ key: 'PROJ-11', state: 'done', text: 'Cleaned up' }], 1);
    JOBSRV.end(again, { text: 'Cleaned up PROJ-11', result: [ran('PROJ-11')] });
    refresh();
    await until(() => !cardLine('PROJ-11'));
    check('once cleaned up its card shows nothing more', cardLine('PROJ-11'), '');

    // a cleanup that left the ticket alone, cleared from the list: its card's line goes with it
    await fetch('/api/tickets/cleanup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys: ['PROJ-11'], job: true }) });
    refresh();
    await until(() => cardLine('PROJ-11') === 'Waiting to be cleaned up');
    const third = cleanupJobOf('PROJ-11');
    JOBSRV.parts(third, [{ key: 'PROJ-11', state: 'failed', text: 'Not cleaned: ' + why, error: why }], 1);
    JOBSRV.end(third, { state: 'failed', text: 'Not cleaned: PROJ-11 left alone', result: [failedLine('PROJ-11', why)] });
    refresh();
    await until(() => /^Not cleaned/.test(cardLine('PROJ-11')));
    await fetch('/api/activity/forget', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [third] }) });
    refresh();
    await until(() => !cardLine('PROJ-11'), 4000, 'the card\'s line once its record was cleared');
    check('cleared from the list, the ticket\'s line leaves its card', cardLine('PROJ-11'), '');

    // polish2 M2: with motion on, the card's line grows in as its run starts and folds away once it
    // ends (CB.motion.enter and leave: its height and opacity), so the card and those under it ease
    const M = CB.motion;
    const props = el => (el ? el.getAnimations().map(a => Object.keys(a.effect.getKeyframes()[0]).filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort().join(' ')) : []);
    const finish = () => document.getAnimations().forEach(a => { if (a.effect && a.effect.getTiming().iterations !== Infinity) a.finish(); });
    M.reduced(false);
    try {
      await fetch('/api/tickets/cleanup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys: ['PROJ-11'], job: true }) });
      refresh();
      await until(() => cardLine('PROJ-11') === 'Waiting to be cleaned up');
      const row = $('.bc-jobrow', card('PROJ-11'));
      check('polish2 M2: the card\'s line comes in growing and fading in', [props(row).some(k => k.includes('opacity')), props(row).some(k => k.includes('height'))], [true, true]);
      finish();
      const fourth = cleanupJobOf('PROJ-11');
      JOBSRV.parts(fourth, [{ key: 'PROJ-11', state: 'done', text: 'Cleaned up' }], 1);
      JOBSRV.end(fourth, { text: 'Cleaned up PROJ-11', result: [ran('PROJ-11')] });
      refresh();
      await until(() => !$('.bc-jobrow:not(.mo-ghost)', card('PROJ-11')), 4000, 'the line gone');
      const ghost = $('.bc-jobrow.mo-ghost', card('PROJ-11'));
      check('polish2 M2: once its run ended the line folds away in the card, out of reach', [!!ghost, !!ghost && ghost.inert, props(ghost).some(k => k.includes('opacity')), props(ghost).some(k => k.includes('height'))], [true, true, true, true]);
    } finally { finish(); M.reduced(null); }
  }
  const cleanupJobOf = key => [...CB.activity.of({ kind: 'job', name: 'cleanup' })].filter(r => (r.job.parts || []).some(p => p.key === key)).sort((a, b) => b.at - a.at)[0].id;

  // ---- Stop on the line asks the job to stop; a refusal stays in the dialog; a run the job does not
  // know of (the board's cleaningUp) still holds the header's button
  async function stopAndRefuse() {
    await open();
    ok().click();
    if (!await until(() => dialog() && dialog().dataset.job, 8000, 'the run\'s job')) return;
    const job = dialog().dataset.job;
    $('.jb-line .ld-cancel', dialog()).click();
    await until(() => JOBSRV.acts.includes(`POST /api/activity/${job}/stop`));
    JOBSRV.parts(job, [{ key: 'PROJ-12', state: 'done', text: 'Cleaned up and marked done' }, { key: 'PROJ-11', state: 'skipped', text: 'Not reached: the cleanup was stopped' }], 1);
    JOBSRV.end(job, { state: 'stopped', text: 'Stopped: cleaned up 1 of 2', result: [ran('PROJ-12')] });
    refresh();
    await until(() => dialog().dataset.state === 'stopped');
    check('stopped: said in the dialog with Done, the ticket not reached said so', [jend(), foot(), plans()], ['Stopped: cleaned up 1 of 2', ['Done'], ['Cleaned up and marked done', 'Not reached: the cleanup was stopped']]);
    press('Escape', dialog());

    await open();
    JOBSRV.refuse = 'PROJ-12 is busy: making PROJ-12\'s workspace';
    ok().click();
    await until(() => text($('.err', dialog())));
    check('a refusal stays in the dialog, which can run again', [text($('.err', dialog())), !!dialog().dataset.job, ok().disabled, ok().textContent],
      ['Clean up failed: PROJ-12 is busy: making PROJ-12\'s workspace', false, false, 'Clean up 2']);
    JOBSRV.refuse = null;
    $('.btn.cancel', dialog()).click();

    DASHBOARD.cleaningUp = ['PROJ-11'];
    CB.dash.refresh();
    await until(() => button() && button().title === 'Cleaning up PROJ-11…');
    check('the header\'s Clean up waits while the board says another run has a ticket yet to finish', [button().disabled, text(button())], [true, 'Cleaning up1']);
    DASHBOARD.cleaningUp = [];
    CB.dash.refresh();
    await until(() => button() && !button().disabled);
  }

  // ---- two cleanups of different tickets at once: the header's button counts them together and
  // brings back the first started
  async function twoAtOnce() {
    const start = async key => {
      await fetch('/api/tickets/cleanup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys: [key], job: true }) });
      refresh();
      await until(() => CB.activity.of({ kind: 'job', name: 'cleanup' }).some(r => r.state === 'running' && r.job.parts.some(p => p.key === key)));
      return cleanupJobOf(key);
    };
    const first = await start('PROJ-12'), at = JOBSRV.rec(first).at;
    await until(() => Date.now() > at); // the second starts later
    const second = await start('PROJ-11');
    await until(() => button() && button().getAttribute('aria-label') === 'Cleaning up 1 of 2', 4000, 'the header\'s button counting both');
    check('two cleanups at once: the header\'s button counts both', [button().getAttribute('aria-label'), text(button())], ['Cleaning up 1 of 2', 'Cleaning up0/2']);
    JOBSRV.parts(first, [{ key: 'PROJ-12', state: 'done', text: 'Cleaned up' }], 1);
    refresh();
    await until(() => button().getAttribute('aria-label') === 'Cleaning up 2 of 2', 4000, 'the header\'s button counting on');
    check('one of them cleaning its ticket up counts on', text(button()), 'Cleaning up1/2');
    button().click();
    await until(() => dialog() && dialog().dataset.job);
    check('the button brings back the first started', dialog().dataset.job, first);
    press('Escape', dialog());
    JOBSRV.end(first, { text: 'Cleaned up PROJ-12', result: [ran('PROJ-12')] });
    refresh();
    await until(() => button().getAttribute('aria-label') === 'Cleaning up 1 of 1', 4000, 'the header\'s button counting the other');
    check('the first ended, the button counts the other', [text(button()), button().dataset.job], ['Cleaning up0/1', second]);
    JOBSRV.parts(second, [{ key: 'PROJ-11', state: 'done', text: 'Cleaned up' }], 1);
    JOBSRV.end(second, { text: 'Cleaned up PROJ-11', result: [ran('PROJ-11')] });
    refresh();
    await until(() => button() && button().dataset.act === 'cleanup');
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
    for (const phase of [board, previewThenCancel, motion, run, background, stopAndRefuse, twoAtOnce, nothingLeft]) {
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
