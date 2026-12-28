'use strict';
// reviewaddcases.js: the browser tests of Add PRs… as a job (reviewboard.js submitAdd and watchAdd on
// CB.jobs, web/jobs.js), run in reviewadd.html (run.mjs) against reviewaddstub.js's adds and activity
// store, every step held until a case answers it: both buttons on while the dialog's own read is
// still out, a paste with no PR link kept in the dialog, a refusal kept in the form; the dialog then
// the job's, its line and its cards, Run in background (Enter, Esc) closing it, focus back where it
// was; the card where it lands filling in a PR at a time; Add & start review's card starting by
// itself, its review space made and its reviewer run; ended while watched, the result in the dialog,
// seen, Done and Open; sent to the background, nothing moving you through the whole job and no toast,
// the record ended unseen for the bell, whose Open brings its dialog back; a reload (a tab opened in
// its stead) finding the cards and the job as they were, and one opened after a tab closed finding
// what the server did meanwhile; a failure on its card with Retry and Remove, in the dialog with Try
// again (deaf for its first 500ms), or, in the background, the record's Retry; Stop; a restart ending
// the job failed with Retry, which makes it anew; Remove holding 5s behind Undo; a PR an add holds, or
// one on the board, joining its card; Add PRs… a fresh form whose top line brings a running add's
// dialog back, as a click on its card does; one poll for every tab, none once nothing runs; a Slack
// link's card until its thread is read, then its tickets' cards keeping the link, and a thread with no
// PR no card. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // a wait that times out is a failure that ends its part (Stop), each part on its own, so that each
  // behaviour is red or green by itself
  class Stop extends Error {}
  async function until(fn, ms = 8000, label) {
    const t0 = performance.now();
    while (!fn()) {
      if (performance.now() - t0 > ms) { check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 160)}`, 'timed out', 'true'); throw new Stop(); }
      await sleep(20);
    }
    return true;
  }
  async function part(name, fn) {
    try { await fn(); } catch (err) { if (!(err instanceof Stop)) check(`${name}: no error`, String(err && err.stack || err).slice(0, 300), ''); }
    const left = document.querySelector('.modal.rb-paste');
    if (left) left.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    if (Object.getOwnPropertyDescriptor(document, 'visibilityState')) delete document.visibilityState;
    if (REAL_NOW) { performance.now = REAL_NOW; REAL_NOW = null; }
    ADDSRV.refuse = null;
    for (const f of document.querySelectorAll('iframe')) f.remove();
    if (Array.isArray(window.EXTRA_HELD)) { window.EXTRA_HELD.splice(0).forEach(ok => ok()); window.EXTRA_HELD = null; }
    if (Array.isArray(SLACK.held)) { SLACK.held.splice(0).forEach(ok => ok()); SLACK.held = null; }
  }
  let REAL_NOW = null;
  const S = ADDSRV;
  // answer answers a held step and has the page read the records at once, as the next /api answer's
  // revision header would; the poll's own pace is the poll's cases' (S.answer)
  const answer = (...a) => { const ok = S.answer(...a); if (ok) setTimeout(() => CB.activity.refresh(), 0); return ok; };
  // the add's job record in this tab, by the add's id or the dialog's
  const recOf = (id, w = window) => w.CB.activity.all().find(r => r.id === id) || null;
  const jobOfAdd = addId => { const a = S.adds.find(x => x.id === addId); return a ? a.record : ''; };
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // in is a tab's view: the top page's, or an iframe's
  const tabOf = w => {
    const d = w.document, q = s => d.querySelector(s), qa = s => [...d.querySelectorAll(s)];
    const cardBy = name => qa('.rb-card').find(c => words(c.querySelector('.bc-key')) === name || words(c.querySelector('.bc-title')) === name) || null;
    // how a card stands: its lane, its add state, its rows (repo#n, then … while barred, else its size), its foot's job line, why it stopped
    const seen = name => {
      const c = cardBy(name);
      if (!c) return null;
      return { lane: c.closest('.rb-lane').dataset.lane, add: c.dataset.add || '',
        rows: [...c.querySelectorAll('.rb-pr')].map(r => `${words(r.querySelector('.rb-ref'))} ${r.querySelector('.pa-skl') ? '…' : words(r.querySelector('.rb-size')) || words(r.querySelector('.rb-addnote'))}`),
        line: words(c.querySelector('.rb-adding')), why: words(c.querySelector('.rb-addwhy')), acts: [...c.querySelectorAll('.rb-addacts .tbtn')].map(words) };
    };
    return { w, d, q, qa, cardBy, seen };
  };
  const A = tabOf(window);
  const PR = n => `https://github.com/acme/web/pull/${n}`;
  const row = (n, title, add = 10, del = 2) => ({ url: PR(n), repo: 'acme/web', number: n, title, author: 'sam', created: new Date(Date.now() - 3600e3).toISOString(), updated: new Date().toISOString(),
    additions: add, deletions: del, files: 2, draft: false, ci: 'pass', key: '', ticket: null, team: { id: '', name: '' }, mine: false, section: 'other', merged: '', closed: '', reviews: [], labels: [] });
  const typeIn = (dlg, text) => { const box = dlg.querySelector('.rb-paste-text'); box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); };
  // the add's dialog: its job line, its cards, how it ended, its footer's buttons
  const jline = dlg => words(dlg.querySelector('.jb-line .ld-t'));
  const jparts = dlg => [...dlg.querySelectorAll('.jb-part')].map(p => `${words(p.querySelector('.jb-name'))} ${words(p.querySelector('.jb-words'))}`);
  const jend = dlg => words(dlg.querySelector('.jb-t'));
  const foot = dlg => [...dlg.querySelectorAll('.row-btns .btn')].map(words);
  const press = (key, el) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  // spot is a place on the page to be in before a dialog opens: the board's search box
  const spot = () => A.q('.rb-search input, input.rb-search');
  const posts = route => POSTS.filter(p => p.path === route).length;
  const lastPost = route => POSTS.filter(p => p.path === route).pop();
  const newTab = async () => {
    const f = document.createElement('iframe');
    f.style.cssText = 'width:1400px;height:760px;border:0;position:absolute;left:0;top:800px';
    f.src = 'reviewadd.html?tab';
    document.body.appendChild(f);
    await until(() => f.contentWindow && f.contentWindow.CB && f.contentWindow.CB.reviewBoard && f.contentDocument.querySelectorAll('.rb-card').length >= 4, 10000, 'a new tab shows the board');
    return { frame: f, ...tabOf(f.contentWindow) };
  };

  try {
    let dlg;
    await part('the board reads the adds as it loads', async () => {
      CB.dash.show();
      CB.dash.setView('board');
      CB.dash.setBoardMode('review');
      await until(() => A.qa('.rb-card').length >= 4);
      await until(() => ADD_READS > 0, 8000, 'the board reads the adds as it loads');
    });

    // ---- CB.activity.open: any record but a job goes where its go says, and is seen
    await part('CB.activity.open: a result goes to its workspace, a note to the board, each marked seen; a job with no record kept is no Open', async () => {
      const opened = OPENED.length, seens = () => S.ACTS.filter(a => a === 'POST /api/activity/seen').length, was = seens();
      CB.activity.put({ id: 'r-open', kind: 'result', state: 'done', key: 'PROJ-5', text: 'Made it', at: Date.now(), changed: Date.now(), ended: Date.now(), seen: false, can: {},
        go: { label: 'Open', view: 'workspace', args: { path: '/home/you/code/spaces/proj-5' } } });
      const went = CB.activity.open('r-open');
      CB.dash.setBoardMode('implementation');
      CB.activity.put({ id: 'n-open', kind: 'note', state: 'done', key: '', text: 'Noted', at: Date.now(), changed: Date.now(), ended: Date.now(), seen: false, can: {},
        go: { label: 'Show on Board', view: 'board', args: { mode: 'review' } } });
      const board = CB.activity.open('n-open');
      await until(() => seens() >= was + 2, 4000, 'both are marked seen');
      check('a result\'s Open opens its workspace, a note\'s shows the board in its mode, each marked seen', [went, OPENED.slice(opened), board, CB.dash.boardMode(), seens() - was],
        [true, ['/home/you/code/spaces/proj-5'], true, 'review', 2]);
      check('an id not in the list opens nothing', [CB.activity.open('nothing-here'), CB.jobs.open('nothing-here')], [false, false]);
    });

    // ---- a paste with nothing to add stays in the dialog, saying so
    await part('a paste with nothing to add stays in the dialog, saying so', async () => {
      CB.reviewBoard.addPRs('PROJ-1 is ready soon, no link yet');
      dlg = A.q('.modal.rb-paste');
      await sleep(400);
      check('a paste with no PR link and no Slack link stays in the dialog, both buttons off, the footer saying so',
        [!!A.q('.modal.rb-paste'), dlg.querySelector('.add').disabled, dlg.querySelector('.ok').disabled, words(dlg.querySelector('.wm-freason, .wm-fnote, [class*="reason"]'))], [true, true, true, 'No PR link in it']);
    });

    // ---- a refusal at submit stays in the form
    await part('a refusal at submit stays in the form, as it was, saying why', async () => {
      TOASTS.length = 0;
      S.refuse = { status: 400, error: 'that repo is not one you review' };
      const text = '[NEW-36]: Refused\n' + PR(66);
      CB.reviewBoard.addPRs(text);
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.add').click();
      await until(() => !!dlg.querySelector('[data-k="refused"]'));
      check('refused, the form stays as it was, saying why, its buttons on; nothing on the board, no toast',
        [!!A.q('.modal.rb-paste'), dlg.dataset.add || '', dlg.querySelector('.rb-paste-text').value, words(dlg.querySelector('[data-k="refused"]')), dlg.querySelector('.add').disabled, !!A.seen('NEW-36'), TOASTS],
        [true, '', text, 'Cannot add 1 PR: that repo is not one you review', false, false, []]);
    });

    // ---- Add only: the dialog becomes the add's; Run in background leaves you where you were
    await part('Add only: the dialog becomes the add\'s, its card filling in; Run in background leaves you where you were', async () => {
      EXTRA_HELD = [];
      spot().focus();
      const opener = A.d.activeElement;
      CB.reviewBoard.addPRs('[NEW-21]: Cache the totals\nWeb: ' + PR(21) + '\nWeb: ' + PR(22));
      dlg = A.q('.modal.rb-paste');
      await until(() => EXTRA_HELD.length === 1, 4000, 'the dialog reads the PRs');
      check('the dialog\'s own read is still out, and both buttons are on all the same', [dlg.dataset.read, dlg.querySelector('.add').disabled, dlg.querySelector('.ok').disabled], ['reading', false, false]);
      TOASTS.length = 0;
      dlg.querySelector('.add').click();
      check('Add only does not close the dialog', !!A.q('.modal.rb-paste'), true);
      EXTRA_HELD.splice(0).forEach(ok => ok());
      EXTRA_HELD = null;
      await until(() => !!lastPost('/api/reviews/adds') && S.waiting('pr', PR(21)) && !!dlg.dataset.add && !!A.seen('NEW-21'));
      const add1 = lastPost('/api/reviews/adds').body;
      check('it hands the server one add: the card of its ticket, its PRs, nothing to start', [add1.groups.map(g => [g.key, g.title, g.urls]), add1.start, add1.slack],
        [[['NEW-21', 'Cache the totals', [PR(21), PR(22)]]], false, '']);
      check('the dialog is the add\'s: titled by its ticket, its line, its card under it, how long it usually takes and that it keeps going; one button, Run in background, focused; no toast',
        [words(dlg.querySelector('h2')), jline(dlg), [...dlg.querySelector('.jb-job').children].map(c => c.className), words(dlg.querySelector('.jb-keep .wm-hint')), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok'), TOASTS],
        ['Add PRs to review · NEW-21', 'Adding 2 PRs · reading NEW-21 from GitHub', ['jb-line ld-job', 'jb-parts', 'jb-keep'], 'Usually a minute or so. It keeps going if you leave.', ['NEW-21 Reading 2 PRs…'], ['Run in background'], true, []]);
      const rec = recOf(dlg.dataset.job);
      check('the add is a job on the activity store, taken in at once from the 202: running, about its ticket, on the board, Stop on its line', rec && [rec.kind, rec.state, rec.key, rec.job.name, rec.can.stop, !!dlg.querySelector('.jb-line .ld-cancel')],
        ['job', 'running', 'NEW-21', 'review.add', true, true]);
      const spotLine = document.createElement('div');
      document.body.appendChild(spotLine);
      const bound = CB.jobs.line(spotLine, { key: 'NEW-21', name: 'review.add' });
      check('CB.jobs.line draws the job\'s line where its work lands while it runs', words(spotLine.querySelector('.ld-t')), 'Adding 2 PRs · reading NEW-21 from GitHub');
      check('its card is on the board at once, in To review where it lands, its rows barred while the add reads them',
        A.seen('NEW-21'), { lane: 'toreview', add: 'reading', rows: ['web#21 …', 'web#22 …'], line: 'Reading 2 PRs…', why: '', acts: [] });
      check('w127e: while the add holds it, the card keeps Run reviewer and Open, off, saying what holds them; a click runs nothing',
        await (async () => { const bs = [...A.cardBy('NEW-21').querySelectorAll('.bc-marks .tbtn')], runs = RUNS.length, opened = OPENED.length; bs.forEach(b => b.click()); await sleep(50);
          return [bs.map(b => [words(b), b.disabled, b.title]), RUNS.length - runs, OPENED.length - opened]; })(),
        [[['Run reviewer', true, 'Reading 2 PRs…'], ['Open review workspace', true, 'Reading 2 PRs…']], 0, 0]);
      answer('pr', PR(21), { row: row(21, 'Cache the totals', 40, 3) });
      await until(() => (A.seen('NEW-21') || {}).rows && A.seen('NEW-21').rows[0] === 'web#21 +40-3' && jparts(dlg)[0] === 'NEW-21 Reading 1 PR…');
      check('the first PR read fills in its row; the second is still barred; the dialog says so too', A.seen('NEW-21'), { lane: 'toreview', add: 'reading', rows: ['web#21 +40-3', 'web#22 …'], line: 'Reading 1 PR…', why: '', acts: [] });
      dlg.querySelector('.btn.ok').click();
      check('Run in background closes it, focus back where it was before it opened', [!!A.q('.modal.rb-paste'), A.d.activeElement === opener], [false, true]);
      answer('pr', PR(22), { row: row(22, 'Cache the totals, web', 5, 1) });
      await until(() => (A.seen('NEW-21') || {}).add === '' && spotLine.childElementCount === 0, 8000, 'the add ends, and its line goes');
      bound.stop();
      spotLine.remove();
      check('read, it is a card like any other: its rows, its actions, no job line; with the board in view, its end says nothing',
        [A.seen('NEW-21'), [...A.cardBy('NEW-21').querySelectorAll('.bc-marks .tbtn')].map(b => [words(b), b.disabled]), TOASTS],
        [{ lane: 'toreview', add: '', rows: ['web#21 +40-3', 'web#22 +5-1'], line: '', why: '', acts: [] }, [['Run reviewer', true], ['Open review workspace', false]], []]);
    });

    // ---- Add & start review, watched to its end: the result in the dialog, no toast
    await part('Add & start review watched to its end: the result in the dialog and no toast; a reload finds it as it was; O opens it', async () => {
      TOASTS.length = 0;
      TOAST_ACTS.length = 0;
      const opened = OPENED.length;
      CB.reviewBoard.addPRs('[NEW-22]: Export the audit log\nApi: ' + PR(31));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.rb-guide').value = 'mind the migration';
      dlg.querySelector('.ok').click();
      await until(() => S.waiting('pr', PR(31)) && !!dlg.dataset.add);
      const add2 = lastPost('/api/reviews/adds').body;
      check('it hands the server the add with start, run, the guidance and the review space the card asks for', [add2.start, add2.run, add2.guidance, add2.groups.map(g => g.request)],
        [true, true, 'mind the migration', [{ key: 'NEW-22', urls: [PR(31)] }]]);
      check('the dialog stays, the add\'s line saying what it is at', [!!A.q('.modal.rb-paste'), jline(dlg)], [true, 'Adding and starting 1 PR · reading NEW-22 from GitHub']);
      const job = dlg.dataset.job;
      const B = await newTab();
      await until(() => !!B.seen('NEW-22') && !!recOf(job, B.w));
      check('a tab opened meanwhile (a reload) shows the card as it stands: still reading', [B.seen('NEW-22'), A.seen('NEW-22')],
        [{ lane: 'toreview', add: 'reading', rows: ['web#31 …'], line: 'Reading 1 PR…', why: '', acts: [] }, { lane: 'toreview', add: 'reading', rows: ['web#31 …'], line: 'Reading 1 PR…', why: '', acts: [] }]);
      B.w.CB.activity.open(job);
      const bd = B.q('.modal.rb-paste');
      check('a reload mid-job: the bell\'s Open of its record brings its dialog back there as it stands, the line running, Run in background', bd && [bd.dataset.job, jline(bd), foot(bd)],
        [job, 'Adding and starting 1 PR · reading NEW-22 from GitHub', ['Run in background']]);
      press('Escape', bd);
      answer('pr', PR(31), { row: row(31, 'Export the audit log', 120, 14) });
      await until(() => S.waiting('open', 'NEW-22') && (B.seen('NEW-22') || {}).add === 'starting' && (A.seen('NEW-22') || {}).add === 'starting' && /starting/.test(jline(dlg)));
      check('read, its review starts by itself: both tabs and the dialog say so, its actions out of reach', [A.seen('NEW-22'), B.seen('NEW-22').line, jline(dlg), jparts(dlg), REVIEW_DIALOGS.length, STARTED.length],
        [{ lane: 'toreview', add: 'starting', rows: ['web#31 +120-14'], line: 'Starting the review…', why: '', acts: [] }, 'Starting the review…', "Adding and starting 1 PR · starting NEW-22's review", ['NEW-22 Starting the review…'], 0, 0]);
      B.frame.remove();
      const spaceReads = SPACE_READS;
      answer('open', 'NEW-22', { path: '/home/you/code/spaces/review-new-22' });
      await until(() => S.waiting('run', '/home/you/code/spaces/review-new-22'));
      MARKS.push({ kind: 'review', key: 'NEW-22', path: '/home/you/code/spaces/review-new-22', prs: [{ url: PR(31) }], trees: [] });
      CB.reviewBoard.refresh();
      await until(() => !!A.cardBy('NEW-22') && !!A.cardBy('NEW-22').querySelector('.bc-marks [data-rb="open"][aria-label="Open"]'), 8000, 'its review space read while the add still holds it');
      check('w127e: its space made while the add still holds it, Run reviewer and Open keep their place, off, saying what holds them; a click opens nothing',
        await (async () => { const bs = [...A.cardBy('NEW-22').querySelectorAll('.bc-marks .tbtn')], opened = OPENED.length; bs.forEach(b => b.click()); await sleep(50);
          return [bs.map(b => [b.getAttribute('aria-label'), b.disabled, b.title]), OPENED.length - opened]; })(),
        [[['Run reviewer', true, 'Starting the review…'], ['Open', true, 'Starting the review…']], 0]);
      answer('run', '/home/you/code/spaces/review-new-22', { name: 'review-new-22-1' });
      await until(() => dlg.dataset.state === 'done' && !!recOf(job) && recOf(job).seen);
      check('ended while you watch, the result takes the line\'s place, said here and in no toast, its record seen: Open review space and Done, Done focused; nothing opened by itself',
        [jend(dlg), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok'), TOASTS.filter(t => /NEW-22/.test(t)), OPENED.length - opened, recOf(job).seen],
        ["Started NEW-22's review, its reviewer running", [], ['Open review space', 'Done'], true, [], 0, true]);
      await until(() => (A.seen('NEW-22') || {}).lane === 'reviewing');
      check('started, the spaces are read, which put the card in Reviewing', SPACE_READS > spaceReads, true);
      press('o', dlg);
      check('O is Open: it closes, and shows the review space', [!!A.q('.modal.rb-paste'), OPENED.slice(opened)], [false, ['/home/you/code/spaces/review-new-22']]);
      await until(() => !CB.activity.polling());
      check('watched, it is said once: no toast once the dialog closed and the records were read again', TOASTS.filter(t => /NEW-22/.test(t)), []);
      // forced timing: the new tab's first read of the spaces answers only after its list; until it
      // does the cards wait, so the card under review never shows in To review first
      let open;
      window.SPACES_GATE = new Promise(r => { open = r; });
      try {
        const f = document.createElement('iframe');
        f.style.cssText = 'width:1400px;height:760px;border:0;position:absolute;left:0;top:800px';
        f.src = 'reviewadd.html?tab';
        document.body.appendChild(f);
        await until(() => f.contentWindow && f.contentWindow.CB && f.contentWindow.CB.reviewBoard && f.contentWindow.CB.reviewBoard.answer() && f.contentDocument.querySelector('.rb-wait, .rb-card'), 10000, 'a new tab has its list, its spaces held');
        const D = tabOf(f.contentWindow);
        check('its list read but its spaces not yet: the board waits, no card drawn in a lane it would leave', [D.qa('.rb-card').length, !!D.q('.rb-wait')], [0, true]);
        open();
        window.SPACES_GATE = null;
        await until(() => !!D.seen('NEW-22'));
        check('its spaces read, the card is drawn once, in Reviewing', D.seen('NEW-22').lane, 'reviewing');
        f.remove();
      } finally { if (window.SPACES_GATE) { open(); window.SPACES_GATE = null; } }
      const C = await newTab();
      await until(() => !!C.seen('NEW-22'));
      check('a tab opened after the first closed finds what the server did meanwhile: started, in Reviewing, and says nothing of it again',
        [C.seen('NEW-22').lane, C.seen('NEW-22').add, C.w.TOASTS.filter(t => /^Started/.test(t))], ['reviewing', '', []]);
      C.frame.remove();
    });

    // ---- sent to the background: nothing moves you; ready, its record ends unseen for the bell, whose Open brings the dialog back
    await part('sent to the background: nothing moves you through the whole job, its start too; no toast; the bell\'s Open brings its dialog back, whose Open goes there', async () => {
      TOASTS.length = 0;
      TOAST_ACTS.length = 0;
      spot().focus();
      const opener = A.d.activeElement;
      const where = () => [A.d.activeElement === opener, OPENED.length, FOLLOWED.length, window.DASH_SHOWN || 0, MARKED.length, CB.dash.view ? CB.dash.view() : ''];
      const before = where();
      CB.reviewBoard.addPRs('[NEW-33]: Tidy the jobs\n' + PR(33));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.ok').click();
      await until(() => !!dlg.dataset.add && S.waiting('pr', PR(33)));
      const job = dlg.dataset.job;
      press('Escape', dlg);
      check('Esc sends it to the background: closed, focus back where it was', [!!A.q('.modal.rb-paste'), A.d.activeElement === opener], [false, true]);
      answer('pr', PR(33), { row: row(33, 'Tidy the jobs') });
      await until(() => S.waiting('open', 'NEW-33'));
      const mid = where();
      answer('open', 'NEW-33', { path: '/home/you/code/spaces/review-new-33' });
      await until(() => S.waiting('run', '/home/you/code/spaces/review-new-33'));
      answer('run', '/home/you/code/spaces/review-new-33', { name: 'review-new-33-1' });
      await until(() => (recOf(job) || {}).state === 'done');
      check('through the whole job, its review\'s start too, nothing moved: focus where it was, no workspace opened, followed or marked, the view as it was', [mid, where()], [before, before]);
      const r = recOf(job);
      check('ready, no toast: its record ended unseen, for the bell, Open going to its space', [TOASTS.filter(t => /NEW-33/.test(t)), r.text, r.seen, r.go.label, r.go.args.path],
        [[], "Started NEW-33's review, its reviewer running", false, 'Open review space', '/home/you/code/spaces/review-new-33']);
      check('the bell\'s Open of it brings its dialog back as it ended', [CB.activity.open(job), jend(A.q('.modal.rb-paste')), foot(A.q('.modal.rb-paste'))],
        [true, "Started NEW-33's review, its reviewer running", ['Open review space', 'Done']]);
      await until(() => recOf(job).seen, 4000, 'Open marks it seen');
      press('o', A.q('.modal.rb-paste'));
      check('its Open goes there', [OPENED.slice(-1), !!A.q('.modal.rb-paste')], [['/home/you/code/spaces/review-new-33'], false]);
    });

    // ---- a failure: in the dialog with Try again, on its card with Retry and Remove, in the background its record's Retry
    await part('a failure: in the dialog with Try again, deaf for 500ms; on its card with Retry and Remove; in the background its record failed with Retry', async () => {
      TOASTS.length = 0;
      TOAST_ACTS.length = 0;
      CB.reviewBoard.addPRs('[NEW-23]: Fix the export\n' + PR(41) + '\n' + PR(42));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.ok').click();
      await until(() => S.waiting('pr', PR(41)) && !!dlg.dataset.add);
      const job = dlg.dataset.job, retries = () => S.ACTS.filter(a => a === `POST /api/activity/${job}/retry`).length;
      answer('pr', PR(41), { row: row(41, 'Fix the export') });
      await until(() => S.waiting('pr', PR(42)));
      // the page's clock held still from here, so that a click lands inside Try again's first 500ms for sure
      REAL_NOW = performance.now;
      let now = REAL_NOW.call(performance);
      performance.now = () => now;
      answer('pr', PR(42), { failure: 'GitHub answered 502' });
      await until(() => dlg.dataset.state === 'failed' && (A.seen('NEW-23') || {}).add === 'failed');
      check('a stop while you watch: why in the dialog (a lone card not listed again), Close and Try again, Try again focused; on its card too, with Retry and Remove; no toast',
        [jend(dlg), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok'), A.seen('NEW-23'), TOASTS.filter(t => /NEW-23/.test(t))],
        ['NEW-23: GitHub did not answer for web#42: GitHub answered 502', [], ['Close', 'Try again'], true,
          { lane: 'toreview', add: 'failed', rows: ['web#41 +10-2', 'web#42 GitHub did not answer'], line: '', why: 'GitHub did not answer for web#42: GitHub answered 502', acts: ['Retry', 'Remove'] }, []]);
      dlg.querySelector('.btn.ok').click();
      press('Enter', dlg);
      check('Try again takes no click or key in its first 500ms, so a stop under your finger does nothing', [retries(), !!A.q('.modal.rb-paste')], [0, true]);
      now += 500;
      press('Enter', dlg);
      performance.now = REAL_NOW;
      REAL_NOW = null;
      await until(() => S.waiting('pr', PR(42)) && dlg.dataset.state === 'running');
      check('then Enter is Try again, the record\'s Retry: it reads again the PR that stopped, and only it, the line back, the same record', [retries(), S.waiting('pr', PR(41)), jline(dlg), dlg.dataset.job],
        [1, false, 'Adding and starting 2 PRs · reading NEW-23 from GitHub', job]);
      dlg.querySelector('.btn.ok').click();
      answer('pr', PR(42), { row: row(42, 'Fix the export, web') });
      await until(() => S.waiting('open', 'NEW-23'));
      answer('open', 'NEW-23', { error: 'the origin of ~/code/web is no GitHub repo, so it has no web#42' });
      await until(() => (A.seen('NEW-23') || {}).add === 'failed' && (recOf(job) || {}).state === 'failed');
      const why = 'The review could not start: your clone ~/code/web does not point at GitHub, so its pull request cannot be fetched. Point its origin at the GitHub repo, then start again.';
      check('a stop in the background lands on the card in plain words, and on its record, unseen, with Retry, no toast', [A.seen('NEW-23').why, recOf(job).text, recOf(job).seen, recOf(job).can.retry, TOASTS.filter(t => /NEW-23/.test(t))],
        [why, `NEW-23: ${why}`, false, true, []]);
      await CB.activity.retry(job);
      await until(() => S.waiting('open', 'NEW-23') && (A.seen('NEW-23') || {}).add === 'starting');
      check('the record\'s Retry (the bell\'s) starts it again, the same record running', [(A.seen('NEW-23') || {}).add, A.seen('NEW-23').line, recOf(job).state], ['starting', 'Starting the review…', 'running']);
      answer('open', 'NEW-23', { path: '/home/you/code/spaces/review-new-23' });
      await until(() => answer('run', '/home/you/code/spaces/review-new-23', { name: 'review-new-23-1' }));
      await until(() => (recOf(job) || {}).state === 'done');
      check('and it starts, said on its record, no toast', [recOf(job).text, TOASTS.filter(t => /NEW-23/.test(t))], ["Started NEW-23's review, its reviewer running", []]);
    });

    // ---- Remove: off the board at once, back with Undo, gone for good after 5s
    await part('Remove: off the board at once, back with Undo, gone for good after 5s', async () => {
      CB.reviewBoard.addPRs('[NEW-24]: Drop the flag\n' + PR(51));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.add').click();
      await until(() => S.waiting('pr', PR(51)) && !!dlg.dataset.add);
      A.d.body.focus();
      press('Enter', dlg);
      check('Enter on the dialog is Run in background', !!A.q('.modal.rb-paste'), false);
      answer('pr', PR(51), { failure: 'GitHub answered 504' });
      await until(() => (A.seen('NEW-24') || {}).add === 'failed');
      TOAST_ACTS.length = 0;
      window.HOLD_MS = 5000; // the hold's own 5 s (notifyutil.LIFE.hold), here the stub's
      A.cardBy('NEW-24').querySelector('[data-rb="add-remove"]').click();
      check('Remove takes the card off at once, a hold with Undo', [!!A.cardBy('NEW-24'), TOAST_ACTS.map(a => a.label), NOTES.slice(-1).map(n => [n.kind, n.text, n.commit.url])], [false, ['Undo'], [['hold', 'Removing NEW-24 from the review board', '/api/reviews/adds/forget']]]);
      TOAST_ACTS[0].run();
      await until(() => !!A.cardBy('NEW-24'));
      check('Undo puts it back as it was, nothing forgotten', [A.seen('NEW-24').add, POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.card != null).length], ['failed', 0]);
      A.cardBy('NEW-24').querySelector('[data-rb="add-remove"]').click();
      await sleep(5200);
      check('let be, after 5s it is forgotten for good: the add\'s card, and the PR out of the pasted cards', [!!A.cardBy('NEW-24'), POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.card === 0).length,
        store.get('reviews.pasted').some(g => g.urls.includes(PR(51)))], [false, 1, false]);
      window.HOLD_MS = 0;
    });

    // ---- a read of the adds that was out while an add began is older than it: dropped, the add kept
    await part('a read of the adds out while an add began does not lose it, and none goes beside it', async () => {
      S.holdGets = true;
      CB.reviewBoard.addPRs('[NEW-31]: First\n' + PR(91));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(91)) && S.gets.length > 0 && !!A.q('.modal.rb-paste[data-add]'));
      press('Escape', A.q('.modal.rb-paste'));
      CB.reviewBoard.addPRs('[NEW-32]: Second\n' + PR(92));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(92)) && !!A.seen('NEW-32') && !!A.q('.modal.rb-paste[data-add]'));
      press('Escape', A.q('.modal.rb-paste'));
      check('one read of the adds at a time: none goes while one is out', S.gets.length, 1);
      S.holdGets = false;
      S.gets.splice(0).forEach(go => go());
      await sleep(200);
      check('the read that was out answers without NEW-32: its card stays, still read', [A.seen('NEW-32'), A.seen('NEW-31') && A.seen('NEW-31').add],
        [{ lane: 'toreview', add: 'reading', rows: ['web#92 …'], line: 'Reading 1 PR…', why: '', acts: [] }, 'reading']);
      answer('pr', PR(92), { row: row(92, 'Second') });
      await until(() => (A.seen('NEW-32') || {}).add === '', 4000, 'the board reads the adds on and fills NEW-32 in');
      answer('pr', PR(91), { row: row(91, 'First') });
      await until(() => (A.seen('NEW-31') || {}).add === '');
    });

    // ---- a PR GitHub has none at the link is added as a link: no failure; watched to its end, Enter is Done
    await part('a PR GitHub has none at the link is added as a link, no failure; watched to its end, Enter is Done', async () => {
      spot().focus();
      const opener = A.d.activeElement;
      CB.reviewBoard.addPRs('[NEW-29]: Private one\n' + PR(81));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.add').click();
      await until(() => S.waiting('pr', PR(81)) && !!dlg.dataset.add);
      answer('pr', PR(81), {});
      await until(() => dlg.dataset.state === 'done' && !!A.seen('NEW-29') && A.seen('NEW-29').add === '');
      check('Add only watched to its end: said in the dialog, Done alone with the board in view', [jend(dlg), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok')],
        ['Added 1 PR to the review board', [], ['Done'], true]);
      press('Enter', dlg);
      check('Enter is Done: closed, focus back where it was', [!!A.q('.modal.rb-paste'), A.d.activeElement === opener], [false, true]);
      check('a PR GitHub has none at the link stays on its card as a link, the card not stopped', A.seen('NEW-29'), { lane: 'toreview', add: '', rows: ['web#81 Not found on GitHub · added as a link'], line: '', why: '', acts: [] });
    });

    // ---- a PR of yours is never promised nor counted
    await part('a PR of yours: its tick off with why, Add off when every PR is yours, Open going to its workspace; beside a teammate\'s, left out of the add', async () => {
      const yours = n => ({ ...row(n, 'Mine to merge'), author: 'jo-example', mine: true, section: 'mine', key: 'PROJ-9' });
      EXTRA = [yours(95), row(96, 'Theirs to review')];
      window.INVENTORY = [{ key: 'PROJ-9', kind: 'review', path: '/ws/review-proj-9' }, { key: 'PROJ-9', kind: 'ticket', path: '/ws/PROJ-9' }];
      window.WENT = [];
      const found = d => ({ head: words(d.querySelector('[data-k="found"] .wm-lbl .wm-r')), rows: [...d.querySelectorAll('.rb-found')].map(r => [words(r.querySelector('.rb-f1 b')), words(r.querySelector('.rb-f2')), r.querySelector('input').checked, r.querySelector('input').disabled]),
        add: d.querySelector('.add').disabled, ok: d.querySelector('.ok').disabled, why: words(d.querySelector('.wm-freason, .wm-fnote, [class*="reason"]')), under: words(d.querySelector('.rb-yourswhy')) });
      // whole: a line whose words its box holds, none cut short, its box inside what shows it
      const whole = el => { if (!el) return 'none'; const r = el.getBoundingClientRect(), box = el.closest('.rb-paste-read').getBoundingClientRect(), cs = getComputedStyle(el);
        return el.scrollWidth <= el.clientWidth + 1 && cs.textOverflow !== 'ellipsis' && r.left >= box.left - 1 && r.right <= box.right + 1 || `${el.scrollWidth}/${el.clientWidth} ${cs.textOverflow} ${r.left}-${r.right} in ${box.left}-${box.right}`; };
      CB.reviewBoard.addPRs(PR(95));
      dlg = A.q('.modal.rb-paste');
      await until(() => !!dlg.querySelector('.rb-yours'), 4000, 'the read marks it yours');
      check('your PR alone: no card promised, its tick off and disabled, saying why with Open; Add off, saying why', found(dlg),
        { head: '1 pull request · 0 cards', rows: [['web#95', 'Yours · not for review · Open', false, true]], add: true, ok: true, why: '', under: 'Nothing to add: that PR is yours, not for review' });
      check('the reason reads whole under what was found: nothing cuts it', whole(dlg.querySelector('.rb-yourswhy')), true);
      const fill = b => getComputedStyle(b).backgroundColor, ok = dlg.querySelector('.ok');
      check('Add & start review, off, wears the plain button\'s fill, not the action\'s colour', [ok.disabled, fill(ok) === fill(dlg.querySelector('.add'))], [true, true]);
      dlg.querySelector('.rb-fopen').click();
      check('Open goes straight to its ticket\'s workspace, the dialog closed', [window.WENT, !!A.q('.modal.rb-paste')], [['/ws/PROJ-9'], false]);
      {
        // w127e: no workspace of its ticket here: Open keeps its place, off, saying why; a click goes nowhere
        const inv = window.INVENTORY;
        window.INVENTORY = [];
        CB.reviewBoard.addPRs(PR(95));
        dlg = A.q('.modal.rb-paste');
        await until(() => !!dlg.querySelector('.rb-yours'), 4000, 'the read marks it yours');
        const open = dlg.querySelector('.rb-fopen');
        open.click();
        check('w127e: your PR with no workspace for its ticket here: Open off, saying why; a click goes nowhere', [words(open), open.disabled, open.title, window.WENT, !!A.q('.modal.rb-paste')],
          ['Open', true, 'No workspace for this ticket here', ['/ws/PROJ-9'], true]);
        dlg.querySelector('.cancel').click();
        await until(() => !A.q('.modal.rb-paste'), 4000, 'the dialog closes');
        window.INVENTORY = inv;
      }

      const posts = POSTS.length;
      CB.reviewBoard.addPRs(`${PR(95)}\n${PR(96)}`);
      dlg = A.q('.modal.rb-paste');
      await until(() => !!dlg.querySelector('.rb-yours') && words(dlg.querySelector('[data-k="found"] .wm-lbl')).startsWith('Found'), 4000, 'both read');
      check('beside a teammate\'s: one card, theirs ticked, Add on', found(dlg),
        { head: '2 pull requests · 1 card', rows: [['web#95', 'Yours · not for review · Open', false, true], ['web#96', 'sam · open · +10 −2 · CI passing', true, false]], add: false, ok: false, why: '', under: '' });
      dlg.querySelector('.add').click();
      await until(() => POSTS.length > posts && S.waiting('pr', PR(96)), 4000, 'the add is handed over');
      check('the add holds theirs alone', POSTS.slice(posts).filter(x => x.path === '/api/reviews/adds').map(x => x.body.groups.map(g => g.urls)), [[[PR(96)]]]);
      answer('pr', PR(96), { row: row(96, 'Theirs to review') });
      await until(() => dlg.dataset.state === 'done', 4000, 'the add ends');
      check('its end counts theirs alone', jend(dlg), 'Added 1 PR to the review board');
      EXTRA = [];
    });

    // ---- duplicates join the card that has them
    await part('duplicates join the card that has them; one a running add holds brings its dialog', async () => {
      CB.reviewBoard.addPRs('[NEW-25]: Two at once\n' + PR(61));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(61)) && !!A.q('.modal.rb-paste[data-add]'));
      const first = A.q('.modal.rb-paste').dataset.add;
      press('Escape', A.q('.modal.rb-paste'));
      const before = posts('/api/reviews/adds');
      CB.reviewBoard.addPRs('[NEW-26]: Again\n' + PR(61) + '\n' + PR(62));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(62)) && !!A.seen('NEW-26') && !!A.q('.modal.rb-paste[data-add]'));
      check('a PR an add still reads joins it: the next add takes only the new one, and the board has one card holding web#61',
        [lastPost('/api/reviews/adds').body.groups.map(g => g.urls), A.qa('.rb-card').filter(c => [...c.querySelectorAll('.rb-ref')].some(r => words(r) === 'web#61')).length], [[[PR(62)]], 1]);
      press('Escape', A.q('.modal.rb-paste'));
      CB.reviewBoard.addPRs(PR(61));
      A.q('.modal.rb-paste .add').click();
      await until(() => !!A.q('.modal.rb-paste[data-add]'));
      check('Add of a PR only a running add holds adds nothing: the dialog becomes that add\'s', [posts('/api/reviews/adds') - before, A.q('.modal.rb-paste').dataset.add === first], [1, true]);
      press('Escape', A.q('.modal.rb-paste'));
      answer('pr', PR(61), { row: row(61, 'Two at once') });
      answer('pr', PR(62), { row: row(62, 'Again') }) || await until(() => answer('pr', PR(62), { row: row(62, 'Again') }));
      await until(() => (A.seen('NEW-26') || {}).add === '' && (A.seen('NEW-25') || {}).add === '');
      TOASTS.length = 0;
      const was = posts('/api/reviews/adds');
      CB.reviewBoard.addPRs(PR(61));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.add').click();
      await until(() => !!dlg.querySelector('[data-k="refused"]'));
      check('Add only of a PR on the board already adds nothing, and the form says where it is', [posts('/api/reviews/adds') - was, words(dlg.querySelector('[data-k="refused"]')), !!dlg.dataset.add, TOASTS,
        A.qa('.rb-card').filter(c => [...c.querySelectorAll('.rb-ref')].some(r => words(r) === 'web#61')).length], [0, 'That PR is on the review board already: NEW-25', false, [], 1]);
      dlg.querySelector('.ok').click();
      await until(() => S.waiting('pr', PR(61)) && !!dlg.dataset.add);
      check('Add & start review of it starts the card it is on: one add, of that card', [lastPost('/api/reviews/adds').body.groups.map(g => [g.key, g.urls, g.request]), posts('/api/reviews/adds') - was],
        [[['NEW-25', [PR(61)], { key: 'NEW-25', urls: [PR(61)] }]], 1]);
      answer('pr', PR(61), { row: row(61, 'Two at once') });
      await until(() => S.waiting('open', 'NEW-25'));
      answer('open', 'NEW-25', { path: '/home/you/code/spaces/review-new-25' });
      await until(() => answer('run', '/home/you/code/spaces/review-new-25', { name: 'r' }));
    });

    // ---- a running add's dialog comes back: Show on the fresh form's top line, or a click on its card
    await part('Add PRs… is a fresh form, its top line saying an add runs, whose Show brings that add\'s dialog back; a click on its card does too; Add other PRs opens the form', async () => {
      CB.reviewBoard.addPRs('[NEW-35]: Come back\n' + PR(65));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(65)) && !!A.q('.modal.rb-paste[data-add]') && !!A.seen('NEW-35'));
      const id = A.q('.modal.rb-paste').dataset.add;
      press('Escape', A.q('.modal.rb-paste'));
      CB.reviewBoard.addPRs();
      dlg = A.q('.modal.rb-paste');
      const top = dlg.querySelector('.rb-addrun');
      check('Add PRs… while an add runs is a fresh form, empty, the box focused, one line on top: what runs · Show',
        [!dlg.dataset.add, dlg.querySelector('.rb-paste-text').value, A.d.activeElement === dlg.querySelector('.rb-paste-text'), top.classList.contains('hidden'), words(top)],
        [true, '', true, false, 'Adding 1 PR… · Show']);
      top.querySelector('.rb-addrun-show').click();
      dlg = A.q('.modal.rb-paste');
      check('Show brings its dialog back as it stands, its button focused, the form gone', [A.qa('.modal.rb-paste').length, dlg && dlg.dataset.add === id, jline(dlg), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok')],
        [1, true, 'Adding 1 PR · reading NEW-35 from GitHub', ['NEW-35 Reading 1 PR…'], ['Run in background'], true]);
      dlg.querySelector('.jb-more').click();
      dlg = A.q('.modal.rb-paste');
      check('Add other PRs opens the form, empty, its top line saying the add runs', [!!dlg && !dlg.dataset.add, dlg && dlg.querySelector('.rb-paste-text').value, words(dlg.querySelector('.rb-addrun'))], [true, '', 'Adding 1 PR… · Show']);
      press('Escape', dlg);
      A.cardBy('NEW-35').querySelector('.bc-title').click();
      dlg = A.q('.modal.rb-paste');
      check('a click on its card brings it back too', [!!dlg && dlg.dataset.add === id, jparts(dlg)], [true, ['NEW-35 Reading 1 PR…']]);
      press('Escape', dlg);
      answer('pr', PR(65), { row: row(65, 'Come back') });
      await until(() => (A.seen('NEW-35') || {}).add === '' && (recOf(jobOfAdd(id)) || {}).state === 'done');
      CB.reviewBoard.addPRs();
      dlg = A.q('.modal.rb-paste');
      check('with none running, the form has no top line', dlg.querySelector('.rb-addrun').classList.contains('hidden'), true);
      press('Escape', dlg);
    });

    // ---- one poll for every tab: the leader's, every 2 s while a job runs, none once nothing does
    await part('one poll for every tab, the leader\'s, while an add runs; the other tab hears it; none once nothing runs', async () => {
      const B = await newTab();
      await until(() => !CB.activity.polling(), 8000, 'nothing runs before');
      CB.reviewBoard.addPRs('[NEW-37]: Poll\n' + PR(67));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(67)) && !!A.q('.modal.rb-paste[data-add]'));
      const job = A.q('.modal.rb-paste').dataset.job;
      press('Escape', A.q('.modal.rb-paste'));
      await until(() => (recOf(job, B.w) || {}).state === 'running', 4000, 'the other tab hears of the job');
      const a0 = ACT_READS, b0 = B.w.ACT_READS;
      await sleep(6100);
      check('while it runs, the tab that leads polls the records, the other none', [CB.activity.polling(), ACT_READS - a0 > 0, B.w.ACT_READS - b0], [true, true, 0]);
      S.answer('pr', PR(67), { row: row(67, 'Poll') });
      await until(() => (recOf(job) || {}).state === 'done' && (recOf(job, B.w) || {}).state === 'done' && (A.seen('NEW-37') || {}).add === '', 6000, 'the poll hears it end, in both tabs');
      const a1 = ACT_READS, b1 = B.w.ACT_READS, adds = ADD_READS;
      await sleep(6100);
      check('once nothing runs, nobody polls: no read of the records nor of the adds', [CB.activity.polling(), ACT_READS - a1, B.w.ACT_READS - b1, ADD_READS - adds], [false, 0, 0, 0]);
      await until(() => !!B.seen('NEW-37') && B.seen('NEW-37').add === '', 4000, 'the other tab shows the ended add\'s card');
      check('the other tab shows the ended add\'s card where this one does, from the pasted cards this tab kept', [B.seen('NEW-37').lane, B.seen('NEW-37').rows, A.seen('NEW-37').lane],
        ['toreview', ['web#67 +10-2'], 'toreview']);
      B.frame.remove();
    });

    // ---- forced order: the other tab reads the pasted cards as it hears a Slack add read its thread,
    // its read of the adds held; this tab then folds the thread into pasted cards; the other tab's read
    // comes back with the add folded, so until the record's next change only the cards this tab wrote
    // (the storage event) put the card there
    await part('a thread this tab folds after the other tab heard it read shows its card there when this tab writes it', async () => {
      const B = await newTab();
      const LINK = 'https://acme.slack.com/archives/C0123ABCD/p1700000000777777';
      let freeA = () => {}, freeB = () => {};
      try {
        CB.reviewBoard.addPRs(LINK);
        const dlg = A.q('.modal.rb-paste');
        dlg.querySelector('.ok').click();
        await until(() => S.waiting('slack', LINK) && !!dlg.dataset.add);
        const job = dlg.dataset.job;
        press('Escape', A.q('.modal.rb-paste'));
        await until(() => (recOf(job, B.w) || {}).state === 'running', 4000, 'the other tab hears of the job');
        window.HOLD_ADDS = new Promise(r => { freeA = r; });
        B.w.HOLD_ADDS = new Promise(r => { freeB = r; });
        const step0 = recOf(job, B.w).job.step, b0 = B.w.ADD_READS, folds = () => POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.folded).length, f0 = folds();
        answer('slack', LINK, { text: 'One up:\n[NEW-48]: Folded late\n• ' + PR(78) });
        await until(() => recOf(job, B.w).job.step !== step0 && B.w.ADD_READS > b0, 6000, 'the other tab hears the thread read and reads the adds');
        window.HOLD_ADDS = null;
        freeA();
        await until(() => !!A.seen('NEW-48') && folds() > f0, 4000, 'this tab folds the thread');
        const step1 = recOf(job, B.w).job.step;
        B.w.HOLD_ADDS = null;
        freeB();
        await until(() => !!B.seen('NEW-48'), 4000, 'the other tab shows the folded thread\'s card');
        check('before the record changes again, the other tab shows the card this tab folded the thread into', [B.seen('NEW-48').add, A.seen('NEW-48').add, recOf(job, B.w).job.step], ['reading', 'reading', step1]);
        answer('pr', PR(78), { row: row(78, 'Folded late') });
        await until(() => answer('open', 'NEW-48', { path: '/x/48' }));
        await until(() => answer('run', '/x/48', { name: 'r' }));
        await until(() => (recOf(job) || {}).state === 'done' && !CB.activity.polling());
      } finally {
        window.HOLD_ADDS = null;
        freeA();
        freeB();
        B.frame.remove();
      }
    });

    // ---- Stop: the job ends stopped, seen, what was not done failing on its card with Retry
    await part('Stop on the line stops the add: stopped, seen, said in the dialog; its card fails with Retry', async () => {
      CB.reviewBoard.addPRs('[NEW-38]: Stop it\n' + PR(68));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(68)) && !!A.q('.modal.rb-paste[data-add]'));
      dlg = A.q('.modal.rb-paste');
      const job = dlg.dataset.job;
      dlg.querySelector('.jb-line .ld-cancel').click();
      await until(() => dlg.dataset.state === 'stopped' && (A.seen('NEW-38') || {}).add === 'failed');
      check('stopped: said in the dialog with Done, its record stopped and seen; the card not read fails with Retry', [jend(dlg), foot(dlg), recOf(job).state, recOf(job).seen, A.seen('NEW-38').why, A.seen('NEW-38').acts, S.waiting('pr', PR(68))],
        ['Stopped: added 0 of 1 card', ['Done'], 'stopped', true, 'Stopped before its PRs were read', ['Retry', 'Remove'], false]);
      press('Enter', dlg);
      A.cardBy('NEW-38').querySelector('[data-rb="add-retry"]').click();
      await until(() => S.waiting('pr', PR(68)) && (recOf(job) || {}).state === 'running');
      check('the card\'s Retry runs the same record again', [recOf(job).state, recOf(job).seen], ['running', false]);
      answer('pr', PR(68), { row: row(68, 'Stop it') });
      await until(() => (recOf(job) || {}).state === 'done');
    });

    // ---- a restart: the job ends failed, unseen, with Retry, which makes the add anew
    await part('a server restart ends a running add failed, "Workbench restarted before it finished", with Retry, which makes it anew under the same record', async () => {
      CB.reviewBoard.addPRs('[NEW-39]: Restart\n' + PR(69));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(69)) && !!A.q('.modal.rb-paste[data-add]'));
      const job = A.q('.modal.rb-paste').dataset.job;
      press('Escape', A.q('.modal.rb-paste'));
      S.restart();
      await until(() => (recOf(job) || {}).state === 'failed', 6000, 'the poll reads the restart');
      const r = recOf(job);
      check('the record that ran ends failed, unseen, with Retry, and no Stop', [r.text, r.seen, r.can.retry, r.can.stop], [S.RESTARTED, false, true, false]);
      CB.activity.open(job);
      dlg = A.q('.modal.rb-paste');
      check('its Open (the bell\'s) brings its dialog back saying so, Close and Try again', [jend(dlg), foot(dlg)], [S.RESTARTED, ['Close', 'Try again']]);
      await sleep(600);
      press('Enter', dlg);
      await until(() => S.waiting('pr', PR(69)) && dlg.dataset.state === 'running', 6000, 'Try again makes the add anew');
      check('Try again makes the add anew from the request that started it, under the same record, its line back', [S.adds.filter(a => a.record === job).length, jline(dlg), dlg.dataset.job],
        [1, 'Adding 1 PR · reading NEW-39 from GitHub', job]);
      answer('pr', PR(69), { row: row(69, 'Restart') });
      await until(() => dlg.dataset.state === 'done' && (A.seen('NEW-39') || {}).add === '');
      check('and it ends, said there', jend(dlg), 'Added 1 PR to the review board');
      press('Enter', dlg);
    });

    // ---- a Slack link: its card until the thread is read, then its tickets' cards keeping the link
    await part('a Slack link: its card until the thread is read, then its tickets\' cards keeping the link', async () => {
      const SLINK = 'https://acme.slack.com/archives/C0123ABCD/p1700000000123456';
      const folded0 = POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.folded).length;
      SLACK.held = [];
      CB.reviewBoard.addPRs(SLINK);
      dlg = A.q('.modal.rb-paste');
      await until(() => SLACK.held.length === 1);
      check('a Slack link\'s buttons are on while the dialog still reads the thread', [dlg.dataset.read, dlg.querySelector('.ok').disabled], ['reading', false]);
      TOASTS.length = 0;
      TOAST_ACTS.length = 0;
      dlg.querySelector('.ok').click();
      SLACK.held.splice(0).forEach(ok => ok());
      SLACK.held = null;
      await until(() => S.waiting('slack', SLINK) && !!A.q('.rb-card.rb-addslack') && !!dlg.dataset.add);
      const slackAdd = lastPost('/api/reviews/adds').body;
      const slackCard = () => A.q('.rb-card.rb-addslack');
      check('it hands the server the link to read; the dialog says it reads the thread; a card for the thread is in To review, its rows barred, saying it reads it',
        [slackAdd.slack, slackAdd.groups, slackAdd.start, jline(dlg), !!slackCard() && slackCard().closest('.rb-lane').dataset.lane, words(slackCard() && slackCard().querySelector('.bc-title')),
          words(slackCard() && slackCard().querySelector('.rb-adding')), !!(slackCard() && slackCard().querySelector('.pa-sk, .pa-skl, .pa-sks'))],
        [SLINK, [], true, "Adding the Slack thread's PRs · reading the thread", 'toreview', 'Reading the Slack thread…', 'Reading the thread…', true]);
      const job = dlg.dataset.job;
      dlg.querySelector('.btn.ok').click();
      answer('slack', SLINK, { error: 'signed out', mcp: { server: 'plugin:acme-ctx:ctx', status: 'needs-auth' } });
      await until(() => !!slackCard() && slackCard().dataset.add === 'failed' && (recOf(job) || {}).state === 'failed');
      check('a read that failed stays on the thread\'s card in plain words, with Retry and Remove, and on its record with Retry, no toast',
        [words(slackCard().querySelector('.rb-addwhy')), [...slackCard().querySelectorAll('.rb-addacts .tbtn')].map(words), recOf(job).text, recOf(job).can.retry, TOASTS],
        ['Sign in to plugin:acme-ctx:ctx to read Slack. Run /mcp in a Claude Code terminal, sign in, then try again.', ['Retry', 'Remove'],
          'The Slack thread: Sign in to plugin:acme-ctx:ctx to read Slack. Run /mcp in a Claude Code terminal, sign in, then try again.', true, []]);
      slackCard().querySelector('[data-rb="add-retry"]').click();
      await until(() => S.waiting('slack', SLINK));
      answer('slack', SLINK, { text: 'Two up:\n[NEW-27]: Handle restores\n• ' + PR(71) + '\n*NEW-28* — Docs\n• ' + PR(72) });
      await until(() => !slackCard() && !!A.seen('NEW-27') && !!A.seen('NEW-28'));
      check('read, the thread\'s card gives way to a card per ticket it announces, each keeping the Slack link, taken onto the board once',
        [A.seen('NEW-27').add, A.seen('NEW-28').add, store.get('reviews.pasted').filter(g => g.slack === SLINK).map(g => g.key), POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.folded).length - folded0],
        ['reading', 'reading', ['NEW-27', 'NEW-28'], 1]);
      answer('pr', PR(71), { row: row(71, 'Restores') });
      await until(() => answer('open', 'NEW-27', { path: '/x/27' }));
      await until(() => answer('run', '/x/27', { name: 'r' }));
      await until(() => answer('pr', PR(72), { row: row(72, 'Docs') }));
      await until(() => answer('open', 'NEW-28', { path: '/x/28' }));
      await until(() => answer('run', '/x/28', { name: 'r' }));
      await until(() => (recOf(job) || {}).state === 'done' && !CB.activity.polling());
      check('both start by themselves, the add\'s end on its record, with Show on Board, no toast', [recOf(job).text, recOf(job).go.label, TOASTS.filter(t => /^Started/.test(t))],
        ['Started 2 reviews: NEW-27, NEW-28', 'Show on Board', []]);

      CB.reviewBoard.addPRs(SLINK.replace('123456', '654321'));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.add').click();
      await until(() => S.waiting('slack', SLINK.replace('123456', '654321')) && !!dlg.dataset.add);
      const empty = dlg.dataset.job;
      press('Escape', dlg);
      answer('slack', SLINK.replace('123456', '654321'), { empty: true });
      await until(() => (recOf(empty) || {}).state === 'failed');
      await until(() => !slackCard() && POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.card == null && !p.body.folded).length > 0);
      check('a thread with no PR says so on its record, and leaves no card, no toast', [recOf(empty).text, !!slackCard(), TOASTS], ['Not added: no PRs in that thread', false, []]);
    });
  } catch (err) {
    OUT.error = String(err && err.stack || err);
  }
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  if (ERRORS.length) OUT.error = (OUT.error ? OUT.error + '\n' : '') + ERRORS.join('\n');
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
