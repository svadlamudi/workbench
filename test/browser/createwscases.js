'use strict';
// createwscases.js: the browser tests of Create Workspace as a job, run in createws.html (run.mjs).
// Create workspace on a conversation of no ticket posts its start and the dialog becomes the job's
// view (bg-work 3.1): its title with the key, the line with Stop, "It keeps going if you leave." and
// Run in background alone, focused; the conversation's card shows the spinner and the step while it
// runs, in this tab and in a tab opened meanwhile. Esc sends it to the background; Create workspace on
// the same conversation, a click on its card's line and the bell's Open bring the dialog back as it
// stands, nothing posted again. Ending while the dialog shows, the result takes the line's place,
// said in no toast, its record seen, Open workspace and Done, nothing opened by itself; O opens the
// workspace with the conversation's terminal, and the board is read again. A refusal (409) stays in
// the form. A failure shows the step that failed and its output with Close and Try again; the card
// keeps "Workspace not made" with Retry, which runs it again; Stop on the line asks the job to stop.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  class Stop extends Error {}
  async function until(fn, ms = 8000, label) {
    const t0 = performance.now();
    while (!fn()) {
      if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${typeof label === 'function' ? label() : label || String(fn).replace(/\s+/g, ' ').slice(0, 160)}`, 'timed out', 'true'); throw new Stop(); }
      await sleep(20);
    }
    return true;
  }
  async function part(name, fn) {
    try { await fn(); } catch (err) { if (!(err instanceof Stop)) check(`${name}: no error`, String(err && err.stack || err).slice(0, 300), ''); }
  }
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const dialog = () => document.querySelector('.modal.dash-cw');
  const jline = m => words(m.querySelector('.jb-line .ld-t'));
  const jend = m => words(m.querySelector('.jb-t'));
  const foot = m => [...m.querySelectorAll('.row-btns .btn')].map(words);
  const press = (key, el) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const card = (id, d = document) => d.querySelector(`.bcard[data-id="s:${id}"]`);
  const cardLine = (id, d = document) => { const c = card(id, d), row = c && c.querySelector('.bc-jobrow'); return row ? [...row.children].map(words).join(' · ') : ''; };
  const refresh = () => CB.activity.refresh();
  const S = JOBSRV;
  async function openCreate(id) {
    const item = CB.dash.cardMenu('s:' + id).find(i => /Create workspace/.test(i.html || ''));
    item.action();
    await until(() => dialog() && dialog().querySelector('.tk'), 8000, 'the Create workspace form');
    return dialog();
  }
  async function submit(m, key) {
    const tk = m.querySelector('.tk');
    tk.value = key;
    tk.dispatchEvent(new Event('input', { bubbles: true }));
    m.querySelector('.btn.ok').click();
  }

  try {
    await part('the board shows the conversation', async () => {
      CB.dash.show();
      CB.dash.setView('board');
      await until(() => card(SID) && card(SID2));
    });

    let m, job;
    await part('Create workspace starts its job: the dialog shows its line, Run in background alone, and the card the spinner', async () => {
      m = await openCreate(SID);
      await submit(m, 'PROJ-12');
      await until(() => m.dataset.job);
      job = m.dataset.job;
      const body = S.posts[0];
      check('it posts the conversation, the ticket, the repo picked and the terminal\'s size', [body.id, body.ticket, body.repos, body.cols, body.rows], [SID, 'PROJ-12', ['api'], 120, 32]);
      check('the dialog is the job\'s: its title with the key, its line, the keep hint, Stop on the line, Run in background alone and focused',
        [words(m.querySelector('h2')), jline(m), words(m.querySelector('.jb-keep')), !!m.querySelector('.jb-line .ld-cancel:not(:disabled)'), foot(m), document.activeElement === m.querySelector('.row-btns .btn.ok'), !!m.querySelector('.cw-body, .err')],
        ['Create workspace · PROJ-12', "Making PROJ-12's workspace", 'Usually a minute or so. It keeps going if you leave.', true, ['Run in background'], true, false]);
      await until(() => /Making its workspace/.test(cardLine(SID)));
      check('the conversation\'s card shows the job running', [cardLine(SID), !!card(SID).querySelector('.bc-jobrow .ld-spin')], ['Making its workspace…', true]);
    });

    await part('its step shows on the line and on the card; a tab opened meanwhile shows it too', async () => {
      S.step(job, 'a worktree per repo');
      refresh();
      await until(() => cardLine(SID) === 'Making its workspace · a worktree per repo' && /a worktree per repo/.test(jline(m)));
      check('the line says the step', jline(m), "Making PROJ-12's workspace · a worktree per repo");
      const c = card(SID), t = c.querySelector('.bc-job-t'), cut = el => el.scrollWidth > el.clientWidth + 1;
      c.style.width = '160px'; // a lane as narrow as the walk's
      check('in a narrow card the line is whole, wrapped under the spinner, not cut off', [cut(t), cut(c.querySelector('.bc-job')), t.getClientRects().length > 1 || t.offsetHeight > 20], [false, false, true]);
      c.style.width = '';
      const f = document.createElement('iframe');
      f.style.cssText = 'width:1400px;height:760px;border:0;position:absolute;left:0;top:800px';
      f.src = 'createws.html?tab';
      document.body.appendChild(f);
      await until(() => f.contentDocument && card(SID, f.contentDocument) && cardLine(SID, f.contentDocument), 10000, 'the other tab shows the card\'s line');
      check('a tab opened meanwhile (a reload) shows the same line on the card', cardLine(SID, f.contentDocument), 'Making its workspace · a worktree per repo');
      f.remove();
    });

    await part('Esc sends it to the background; Create workspace again, the card\'s line and the bell\'s Open bring the dialog back as it stands', async () => {
      press('Escape', m);
      check('Esc closes the dialog, the job running on', [!!dialog(), S.rec(job).state], [false, 'running']);
      const posts = S.posts.length;
      CB.dash.cardMenu('s:' + SID).find(i => /Create workspace/.test(i.html || '')).action();
      await until(() => dialog() && dialog().dataset.job === job);
      const primary = () => document.activeElement === dialog().querySelector('.row-btns .btn.ok');
      check('Create workspace on the same conversation brings its job\'s dialog back, Run in background focused, nothing posted', [jline(dialog()), foot(dialog()), primary(), S.posts.length - posts],
        ["Making PROJ-12's workspace · a worktree per repo", ['Run in background'], true, 0]);
      press('Escape', dialog());
      card(SID).querySelector('.bc-job').click();
      await until(() => dialog() && dialog().dataset.job === job);
      check('a click on the card\'s line brings it back, Run in background focused', [words(dialog().querySelector('h2')), foot(dialog()), primary()], ['Create workspace · PROJ-12', ['Run in background'], true]);
      press('Escape', dialog());
      // the keyboard on a control of the page, as a click there leaves it
      const away = [...document.querySelectorAll('button')].find(x => !x.closest('.modal') && x.getClientRects().length && !x.disabled);
      away.focus();
      const wasAway = document.activeElement === away;
      CB.activity.open(job);
      await until(() => dialog() && dialog().dataset.job === job);
      m = dialog();
      check('the bell\'s Open brings it back with the keyboard elsewhere on the page: Run in background focused', [wasAway, foot(m), primary()], [true, ['Run in background'], true]);
    });

    await part('ended while the dialog shows: the result in place, seen, no toast, nothing opened; O opens the workspace with its terminal', async () => {
      const reads = DASH_READS;
      DASHBOARD.sessions = DASHBOARD.sessions.filter(s => s.id !== SID);
      S.end(job, { text: "Made PROJ-12's workspace: 1 worktree", also: 'Moved the conversation into it',
        go: { label: 'Open workspace', view: 'workspace', args: { path: '/home/you/code/spaces/PROJ-12', terminal: 'scratch-1' } },
        result: { ok: true, key: 'PROJ-12', workspace: '/home/you/code/spaces/PROJ-12', repos: 1, steps: [] } });
      refresh();
      await until(() => m.dataset.state === 'done' && S.rec(job).seen);
      check('the result takes the line\'s place: what it made, the move, Open workspace and Done, Done focused, its record seen, no toast, nothing opened',
        [jend(m), words(m.querySelector('.jb-also')), foot(m), document.activeElement === m.querySelector('.row-btns .btn.ok') || String(document.activeElement && document.activeElement.outerHTML).slice(0, 120), S.rec(job).seen, [...TOASTS], [...OPENED]],
        ["Made PROJ-12's workspace: 1 worktree", 'Moved the conversation into it', ['Open workspace', 'Done'], true, true, [], []]);
      await until(() => DASH_READS > reads && !card(SID), 8000, 'the board read again');
      check('the board is read again once it ended, the conversation now on its ticket', [DASH_READS > reads, !!card(SID)], [true, false]);
      press('o', m);
      check('O opens the workspace with the conversation\'s terminal, and closes the dialog', [[...OPENED], !!dialog()],
        [[['workspace', '/home/you/code/spaces/PROJ-12'], ['terminal', 'scratch-1', '/home/you/code/spaces/PROJ-12']], false]);
    });

    await part('a refusal stays in the form', async () => {
      S.refuse = 'PROJ-30 is busy: cleaning up PROJ-30';
      m = await openCreate(SID2);
      await submit(m, 'PROJ-30');
      await until(() => words(m.querySelector('.err')));
      check('the refusal is said in the form, which stays as it was', [words(m.querySelector('.err')), !!m.dataset.job, m.querySelector('.tk').value, foot(m)],
        ['PROJ-30 is busy: cleaning up PROJ-30', false, 'PROJ-30', ['Cancel', 'Create workspace']]);
      S.refuse = null;
    });

    await part('a failure: the step and its output with Close and Try again; the card keeps "Workspace not made" with Retry, which runs it again', async () => {
      m.querySelector('.btn.ok').click();
      await until(() => m.dataset.job);
      job = m.dataset.job;
      S.end(job, { state: 'failed', text: 'Not made: ticket space PROJ-30 api failed: cannot add the worktrees',
        result: { ok: false, key: 'PROJ-30', error: 'cannot add the worktrees', steps: [{ cmd: 'ticket space PROJ-30 api', exitCode: 1, output: 'cannot add the worktrees' }] } });
      refresh();
      await until(() => m.dataset.state === 'failed');
      const acts = S.acts.length;
      press('Enter', m);
      check('failed: why, the step and its output, Close and Try again; Enter at once does not run it again', [jend(m), words(m.querySelector('.dc-cmd span')), foot(m), S.acts.slice(acts).filter(a => /retry/.test(a))],
        ['Not made: ticket space PROJ-30 api failed: cannot add the worktrees', '$ ticket space PROJ-30 api', ['Close', 'Try again'], []]);
      press('Escape', m);
      await until(() => cardLine(SID2) === 'Workspace not made · Retry', 8000, () => `card line ${JSON.stringify(cardLine(SID2))} rec ${JSON.stringify(S.rec(job) && S.rec(job).state)} mine ${JSON.stringify(CB.activity.of({ kind: 'job', name: 'space.create' }).map(r => [r.id, r.state, r.place]))} card ${!!card(SID2)}`);
      check('the card keeps the failure with Retry', [cardLine(SID2), !!card(SID2).querySelector('.bc-job.bad')], ['Workspace not made · Retry', true]);
      card(SID2).querySelector('[data-act="job-retry"]').click();
      await until(() => S.acts.includes(`POST /api/activity/${job}/retry`) && /Making its workspace/.test(cardLine(SID2)));
      check('Retry runs it again under the same record, the card showing it run', [S.rec(job).state, cardLine(SID2)], ['running', 'Making its workspace…']);
    });

    await part('Stop on the line asks the job to stop', async () => {
      card(SID2).querySelector('.bc-job').click();
      await until(() => dialog() && dialog().dataset.job === job && dialog().querySelector('.jb-line .ld-cancel:not(:disabled)'));
      dialog().querySelector('.jb-line .ld-cancel').click();
      await until(() => S.acts.includes(`POST /api/activity/${job}/stop`));
      S.end(job, { state: 'stopped', text: 'Stopped before anything was made' });
      refresh();
      await until(() => dialog().dataset.state === 'stopped');
      check('stopped: said in the dialog with Done; the card shows nothing more', [jend(dialog()), foot(dialog()), cardLine(SID2)], ['Stopped before anything was made', ['Done'], '']);
      press('Escape', dialog());
    });

    // ---- a create that put its item on the board before it failed or was stopped: Create workspace
    // makes that item's workspace, never a second item
    const NT = 'nt-fix-the-export', SID3 = 'c0ffee00-0000-4000-8000-000000000003';
    const fromMenu = id => CB.dash.cardMenu('s:' + id).find(i => /Create workspace/.test(i.html || '')).action();
    await part('failed once its item was made: Create workspace brings its dialog back with Try again, nothing posted', async () => {
      DASHBOARD.sessions.push(conversation(SID3, 'scratch-3', 'Fix the export'));
      CB.dash.refresh();
      await until(() => card(SID3));
      m = await openCreate(SID3);
      m.querySelector('[data-mode="local"]').click();
      m.querySelector('.btn.ok').click();
      await until(() => m.dataset.job);
      job = m.dataset.job;
      check('a new item\'s create posts its title', [S.posts[S.posts.length - 1].title, S.posts[S.posts.length - 1].ticket || ''], ['Fix the export', '']);
      press('Escape', m);
      S.end(job, { state: 'failed', key: NT, text: 'Not made: ticket space ' + NT + ' api failed: cannot add the worktrees', also: NT + ' is on the board',
        result: { ok: false, key: NT, error: 'cannot add the worktrees', steps: [{ cmd: 'ticket space ' + NT + ' api', exitCode: 1, output: 'cannot add the worktrees' }] } });
      refresh();
      await until(() => cardLine(SID3) === 'Workspace not made · Retry');
      const posts = S.posts.length;
      fromMenu(SID3);
      await until(() => dialog() && dialog().dataset.job === job && dialog().dataset.state === 'failed', 4000, () => `dialog ${!!dialog()} job ${dialog() && dialog().dataset.job} tk ${!!(dialog() && dialog().querySelector('.tk'))}`);
      check('its failure, why the item is there, Close and Try again; no form, nothing posted',
        [jend(dialog()), words(dialog().querySelector('.jb-also')), foot(dialog()), !!dialog().querySelector('.tk'), S.posts.length - posts],
        ['Not made: ticket space ' + NT + ' api failed: cannot add the worktrees', NT + ' is on the board', ['Close', 'Try again'], false, 0]);
      press('Escape', dialog());
    });

    await part('stopped once its item was made: the card says so with Retry; Create workspace is the form for that item', async () => {
      card(SID3).querySelector('[data-act="job-retry"]').click();
      await until(() => S.rec(job).state === 'running');
      S.end(job, { state: 'stopped', key: NT, text: 'Stopped: ' + NT + ' is on the board, its workspace not made',
        result: { ok: false, key: NT, stopped: true, steps: [{ cmd: 'ticket start ' + NT, exitCode: 0, output: '' }] } });
      refresh();
      await until(() => /is on the board/.test(cardLine(SID3)));
      check('the card: the item there, its workspace not made, Retry; not as a failure', [cardLine(SID3), !!card(SID3).querySelector('.bc-job.bad')],
        [NT + ' is on the board, its workspace not made · Retry', false]);
      const posts = S.posts.length;
      m = await openCreate(SID3);
      check('the form names the item already made, the Ticket part shown', [m.querySelector('.tk').value, m.querySelector('[data-mode="jira"]').getAttribute('aria-checked'), words(m.querySelector('.cw-made')), S.posts.length - posts],
        [NT, 'true', 'The last try put ' + NT + ' on the board and stopped: this makes its workspace', 0]);
      m.querySelector('.btn.ok').click();
      await until(() => m.dataset.job && S.posts.length > posts);
      check('Create workspace makes that item\'s workspace, no new item', [S.posts[S.posts.length - 1].ticket, S.posts[S.posts.length - 1].title || ''], [NT, '']);
      job = m.dataset.job;
    });

    await part('made for a conversation outside Workbench: the /cd to run there, with Copy', async () => {
      const cmd = '/cd /home/you/ws/' + NT;
      S.end(job, { key: NT, text: 'Made ' + NT + '\'s workspace: 1 worktree', also: 'Not moved: it runs outside Workbench\'s terminals, so run ' + cmd + ' in it yourself',
        go: { label: 'Open workspace', view: 'workspace', args: { path: '/home/you/ws/' + NT } },
        result: { ok: true, key: NT, workspace: '/home/you/ws/' + NT, repos: 1, steps: [], conflict: { error: 'external', command: cmd } } });
      refresh();
      await until(() => m.dataset.state === 'done');
      check('done: the /cd to run there, with Copy', [words(m.querySelector('.cw-cd code')), words(m.querySelector('.cw-cd .cw-copy'))], [cmd, 'Copy']);
      const toasts = TOASTS.length;
      m.querySelector('.cw-copy').click();
      await until(() => TOASTS.length > toasts);
      check('Copy copies it, saying where to run it', [COPIED, TOASTS.slice(toasts)], [[cmd], ['Copied: ' + cmd + '. Run it there to move the conversation into the workspace']]);
      press('Escape', m);
    });

    await part('a conversation with no name or title: the line under the title is its first prompt, never its id', async () => {
      const SID4 = 'c0ffee00-0000-4000-8000-000000000004';
      DASHBOARD.sessions.push({ ...DASHBOARD.sessions[0], id: SID4, tmux: { session: '' }, transcript: {} });
      CB.dash.refresh();
      await until(() => card(SID4), 8000, 'its card');
      m = await openCreate(SID4);
      check('the line under its title', words(m.querySelector('.wm-sub')), 'Fix the export');
      press('Escape', m);
      await until(() => !dialog());
      DASHBOARD.sessions = DASHBOARD.sessions.filter(x => x.id !== SID4);
    });

    await part('a long title under the dialog\'s title wraps, read whole, at the dialog\'s width and at 412\'s', async () => {
      const SID5 = 'c0ffee00-0000-4000-8000-000000000005', long = 'Make the CSV export stream rows instead of building the file in memory first';
      DASHBOARD.sessions.push({ ...DASHBOARD.sessions[0], id: SID5, tmux: { session: '' }, transcript: { title: long } });
      CB.dash.refresh();
      await until(() => card(SID5), 8000, 'its card');
      m = await openCreate(SID5);
      const sub = m.querySelector('.wm-sub'), whole = () => sub.scrollWidth <= sub.clientWidth + 1 && sub.getBoundingClientRect().height > 0;
      const wide = [words(sub).endsWith(long), whole()];
      m.style.width = '396px'; // the sheet at 412 (100vw less 16px)
      const narrow = [whole(), sub.getBoundingClientRect().height > 20];
      m.style.width = '';
      check('the subtitle is read whole: wide, and wrapped at 412', [wide, narrow], [[true, true], [true, true]]);
      press('Escape', m);
      await until(() => !dialog());
      DASHBOARD.sessions = DASHBOARD.sessions.filter(x => x.id !== SID5);
    });

    // ---- the form becomes the job's view where it stands: its top kept, its height eased from the
    // form's to the view's (MO: the dialog's own ease, CB.motion.resize), not centred anew
    await part('the form becomes the job\'s view where it stood: its top kept, its height eased from the form\'s', async () => {
      CB.motion.reduced(false);
      try {
        m = await openCreate(SID3);
        await sleep(50);
        document.getAnimations().forEach(a => a.finish());
        await sleep(50);
        const was = m.getBoundingClientRect();
        await submit(m, 'PROJ-40');
        await until(() => m.dataset.job);
        await sleep(30);
        const ease = m.getAnimations().find(a => a.effect.getKeyframes()[0].height);
        const from = ease ? Math.round(parseFloat(ease.effect.getKeyframes()[0].height)) : null, to = ease ? Math.round(parseFloat(ease.effect.getKeyframes().pop().height)) : null;
        document.getAnimations().forEach(a => a.finish());
        await sleep(30);
        const now = m.getBoundingClientRect();
        check('the dialog eases from the form\'s height to the view\'s, its top where it was', [from === Math.round(was.height), to === Math.round(now.height), now.height < was.height, Math.round(now.top) - Math.round(was.top)],
          [true, true, true, 0]);
      } finally { CB.motion.reduced(null); }
      press('Escape', m);
    });

    check('the page threw no error', ERRORS, []);
  } catch (e) {
    OUT.error = String(e && e.stack || e);
  }
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
