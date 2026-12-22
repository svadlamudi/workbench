'use strict';
// reviewaddcases.js: the browser tests of Add PRs… in the background (reviewboard.js submitAdd and
// watchAdd), run in reviewadd.html (run.mjs) against reviewaddstub.js's adds, every step held until a
// case answers it: both buttons on while the dialog's own read is still out, a paste with no PR link
// kept in the dialog, a refusal kept in the form; the dialog then the add's, its line and its cards,
// Run in background (Enter, Esc) closing it, focus back where it was; the card where it lands filling
// in a PR at a time; Add & start review's card starting by itself, its review space made and its
// reviewer run; ended while watched, the result in the dialog and no toast, Done and Open; sent to the
// background, nothing moving you through the whole job and one toast with Open; a reload (a tab opened
// in its stead) finding the cards as they were, and one opened after a tab closed finding what the
// server did meanwhile; a failure on its card with Retry and Remove, in the dialog with Try again
// (deaf for its first 500ms) or once in a toast with Retry; Remove holding 5s behind Undo; a PR an add
// holds, or one on the board, joining its card; Add PRs… or a card bringing a running add's dialog
// back; the poll, one read at a time, slower while nothing changes, none while hidden or once every
// add ended; a Slack link's card until its thread is read, then its tickets' cards keeping the link,
// and a thread with no PR a toast and no card. It writes {cases: [{label, ok, got, want}], error} into #out.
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
  const jline = dlg => words(dlg.querySelector('.rb-jline .ld-t'));
  const jparts = dlg => [...dlg.querySelectorAll('.rb-jpart')].map(p => `${words(p.querySelector('.rb-jname'))} ${words(p.querySelector('.rb-jwords'))}`);
  const jend = dlg => words(dlg.querySelector('.rb-jt'));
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
      check('the dialog is the add\'s: titled by its ticket, its line, that it keeps going, its card; one button, Run in background, focused; no toast',
        [words(dlg.querySelector('h2')), jline(dlg), words(dlg.querySelector('.rb-jkeep .wm-hint')), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok'), TOASTS],
        ['Add PRs to review · NEW-21', 'Adding 2 PRs · reading NEW-21 from GitHub', 'It keeps going if you leave.', ['NEW-21 Reading 2 PRs…'], ['Run in background'], true, []]);
      check('its card is on the board at once, in To review where it lands, its rows barred while the add reads them',
        A.seen('NEW-21'), { lane: 'toreview', add: 'reading', rows: ['web#21 …', 'web#22 …'], line: 'Reading 2 PRs…', why: '', acts: [] });
      S.answer('pr', PR(21), { row: row(21, 'Cache the totals', 40, 3) });
      await until(() => (A.seen('NEW-21') || {}).rows && A.seen('NEW-21').rows[0] === 'web#21 +40-3' && jparts(dlg)[0] === 'NEW-21 Reading 1 PR…');
      check('the first PR read fills in its row; the second is still barred; the dialog says so too', A.seen('NEW-21'), { lane: 'toreview', add: 'reading', rows: ['web#21 +40-3', 'web#22 …'], line: 'Reading 1 PR…', why: '', acts: [] });
      dlg.querySelector('.btn.ok').click();
      check('Run in background closes it, focus back where it was before it opened', [!!A.q('.modal.rb-paste'), A.d.activeElement === opener], [false, true]);
      S.answer('pr', PR(22), { row: row(22, 'Cache the totals, web', 5, 1) });
      await until(() => (A.seen('NEW-21') || {}).add === '');
      check('read, it is a card like any other: its rows, its actions, no job line; with the board in view, its end says nothing',
        [A.seen('NEW-21'), [...A.cardBy('NEW-21').querySelectorAll('.bc-marks .tbtn')].map(words), TOASTS],
        [{ lane: 'toreview', add: '', rows: ['web#21 +40-3', 'web#22 +5-1'], line: '', why: '', acts: [] }, ['Open review workspace'], []]);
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
      const B = await newTab();
      await until(() => !!B.seen('NEW-22'));
      check('a tab opened meanwhile (a reload) shows the card as it stands: still reading', [B.seen('NEW-22'), A.seen('NEW-22')],
        [{ lane: 'toreview', add: 'reading', rows: ['web#31 …'], line: 'Reading 1 PR…', why: '', acts: [] }, { lane: 'toreview', add: 'reading', rows: ['web#31 …'], line: 'Reading 1 PR…', why: '', acts: [] }]);
      S.answer('pr', PR(31), { row: row(31, 'Export the audit log', 120, 14) });
      await until(() => S.waiting('open', 'NEW-22') && (B.seen('NEW-22') || {}).add === 'starting' && (A.seen('NEW-22') || {}).add === 'starting' && /starting/.test(jline(dlg)));
      check('read, its review starts by itself: both tabs and the dialog say so, its actions out of reach', [A.seen('NEW-22'), B.seen('NEW-22').line, jline(dlg), jparts(dlg), REVIEW_DIALOGS.length, STARTED.length],
        [{ lane: 'toreview', add: 'starting', rows: ['web#31 +120-14'], line: 'Starting the review…', why: '', acts: [] }, 'Starting the review…', "Adding and starting 1 PR · starting NEW-22's review", ['NEW-22 Starting the review…'], 0, 0]);
      B.frame.remove();
      const spaceReads = SPACE_READS;
      S.answer('open', 'NEW-22', { path: '/home/you/code/spaces/review-new-22' });
      await until(() => S.waiting('run', '/home/you/code/spaces/review-new-22'));
      MARKS.push({ kind: 'review', key: 'NEW-22', path: '/home/you/code/spaces/review-new-22', prs: [{ url: PR(31) }], trees: [] });
      S.answer('run', '/home/you/code/spaces/review-new-22', { name: 'review-new-22-1' });
      await until(() => dlg.dataset.state === 'done');
      check('ended while you watch, the result takes the line\'s place, said here and in no toast: Open review space and Done, Done focused; nothing opened by itself',
        [jend(dlg), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok'), TOASTS.filter(t => /NEW-22/.test(t)), OPENED.length - opened],
        ["Started NEW-22's review, its reviewer running", [], ['Open review space', 'Done'], true, [], 0]);
      await until(() => (A.seen('NEW-22') || {}).lane === 'reviewing');
      check('started, the spaces are read, which put the card in Reviewing', SPACE_READS > spaceReads, true);
      press('o', dlg);
      check('O is Open: it closes, and shows the review space', [!!A.q('.modal.rb-paste'), OPENED.slice(opened)], [false, ['/home/you/code/spaces/review-new-22']]);
      await until(() => !CB.reviewBoard.addsPoll().on);
      check('watched, it is said once: no toast once the dialog closed and the adds were read again', TOASTS.filter(t => /NEW-22/.test(t)), []);
      const C = await newTab();
      await until(() => !!C.seen('NEW-22'));
      check('a tab opened after the first closed finds what the server did meanwhile: started, in Reviewing, and says nothing of it again',
        [C.seen('NEW-22').lane, C.seen('NEW-22').add, C.w.TOASTS.filter(t => /^Started/.test(t))], ['reviewing', '', []]);
      C.frame.remove();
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
    });

    // ---- sent to the background: nothing moves you; one toast with Open when it is ready
    await part('sent to the background: nothing moves you through the whole job, its start too; one toast when ready, whose Open goes there', async () => {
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
      press('Escape', dlg);
      check('Esc sends it to the background: closed, focus back where it was', [!!A.q('.modal.rb-paste'), A.d.activeElement === opener], [false, true]);
      S.answer('pr', PR(33), { row: row(33, 'Tidy the jobs') });
      await until(() => S.waiting('open', 'NEW-33'));
      const mid = where();
      S.answer('open', 'NEW-33', { path: '/home/you/code/spaces/review-new-33' });
      await until(() => S.waiting('run', '/home/you/code/spaces/review-new-33'));
      S.answer('run', '/home/you/code/spaces/review-new-33', { name: 'review-new-33-1' });
      await until(() => TOASTS.some(t => /^Started NEW-33/.test(t)));
      check('through the whole job, its review\'s start too, nothing moved: focus where it was, no workspace opened, followed or marked, the view as it was', [mid, where()], [before, before]);
      check('ready, one toast says so, with Open', [TOASTS.filter(t => /NEW-33/.test(t)), TOAST_ACTS.map(a => a.label)], [["Started NEW-33's review, its reviewer running"], ['Open']]);
      TOAST_ACTS.slice(-1)[0].run();
      check('its Open goes there', OPENED.slice(-1), ['/home/you/code/spaces/review-new-33']);
    });

    // ---- a failure: in the dialog with Try again, on its card with Retry and Remove, in a toast with Retry once in the background
    await part('a failure: in the dialog with Try again, deaf for 500ms; on its card with Retry and Remove; in the background once in a toast with Retry', async () => {
      TOASTS.length = 0;
      TOAST_ACTS.length = 0;
      CB.reviewBoard.addPRs('[NEW-23]: Fix the export\n' + PR(41) + '\n' + PR(42));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.ok').click();
      await until(() => S.waiting('pr', PR(41)) && !!dlg.dataset.add);
      S.answer('pr', PR(41), { row: row(41, 'Fix the export') });
      await until(() => S.waiting('pr', PR(42)));
      // the page's clock held still from here, so that a click lands inside Try again's first 500ms for sure
      REAL_NOW = performance.now;
      let now = REAL_NOW.call(performance);
      performance.now = () => now;
      S.answer('pr', PR(42), { failure: 'GitHub answered 502' });
      await until(() => dlg.dataset.state === 'failed' && (A.seen('NEW-23') || {}).add === 'failed');
      check('a stop while you watch: why in the dialog (a lone card not listed again), Close and Try again, Try again focused; on its card too, with Retry and Remove; no toast',
        [jend(dlg), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok'), A.seen('NEW-23'), TOASTS.filter(t => /NEW-23/.test(t))],
        ['NEW-23: GitHub did not answer for web#42: GitHub answered 502', [], ['Close', 'Try again'], true,
          { lane: 'toreview', add: 'failed', rows: ['web#41 +10-2', 'web#42 GitHub did not answer'], line: '', why: 'GitHub did not answer for web#42: GitHub answered 502', acts: ['Retry', 'Remove'] }, []]);
      const retries = posts('/api/reviews/adds/retry');
      dlg.querySelector('.btn.ok').click();
      press('Enter', dlg);
      check('Try again takes no click or key in its first 500ms, so a stop under your finger does nothing', [posts('/api/reviews/adds/retry') - retries, !!A.q('.modal.rb-paste')], [0, true]);
      now += 500;
      press('Enter', dlg);
      performance.now = REAL_NOW;
      REAL_NOW = null;
      await until(() => S.waiting('pr', PR(42)) && dlg.dataset.state === 'running');
      check('then Enter is Try again: it reads again the PR that stopped, and only it, the line back', [lastPost('/api/reviews/adds/retry').body, S.waiting('pr', PR(41)), jline(dlg)],
        [{ id: dlg.dataset.add, card: 0 }, false, 'Adding and starting 2 PRs · reading NEW-23 from GitHub']);
      dlg.querySelector('.btn.ok').click();
      S.answer('pr', PR(42), { row: row(42, 'Fix the export, web') });
      await until(() => S.waiting('open', 'NEW-23'));
      S.answer('open', 'NEW-23', { error: 'the origin of ~/code/web is no GitHub repo, so it has no web#42' });
      await until(() => (A.seen('NEW-23') || {}).add === 'failed' && TOASTS.filter(t => /NEW-23/.test(t)).length === 1);
      const why = 'The review could not start: your clone ~/code/web does not point at GitHub, so its pull request cannot be fetched. Point its origin at the GitHub repo, then start again.';
      check('a stop in the background lands on the card in plain words, and once in a toast with Retry', [A.seen('NEW-23').why, TOASTS.filter(t => /NEW-23/.test(t)), TOAST_ACTS.map(a => a.label)],
        [why, [`NEW-23: ${why}`], ['Retry']]);
      await until(() => !CB.reviewBoard.addsPoll().on);
      check('it says so once: the adds read again toast nothing more', TOASTS.filter(t => /NEW-23/.test(t)).length, 1);
      TOAST_ACTS.slice(-1)[0].run();
      await until(() => S.waiting('open', 'NEW-23') && (A.seen('NEW-23') || {}).add === 'starting');
      check('the toast\'s Retry starts it again', [(A.seen('NEW-23') || {}).add, A.seen('NEW-23').line], ['starting', 'Starting the review…']);
      S.answer('open', 'NEW-23', { path: '/home/you/code/spaces/review-new-23' });
      await until(() => S.answer('run', '/home/you/code/spaces/review-new-23', { name: 'review-new-23-1' }));
      await until(() => TOASTS.some(t => /^Started NEW-23/.test(t)));
      check('and it starts, said once', TOASTS.filter(t => /^Started NEW-23/.test(t)).length, 1);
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
      S.answer('pr', PR(51), { failure: 'GitHub answered 504' });
      await until(() => (A.seen('NEW-24') || {}).add === 'failed');
      TOAST_ACTS.length = 0;
      A.cardBy('NEW-24').querySelector('[data-rb="add-remove"]').click();
      check('Remove takes the card off at once, with Undo', [!!A.cardBy('NEW-24'), TOAST_ACTS.map(a => a.label)], [false, ['Undo']]);
      TOAST_ACTS[0].run();
      await until(() => !!A.cardBy('NEW-24'));
      check('Undo puts it back as it was, nothing forgotten', [A.seen('NEW-24').add, POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.card != null).length], ['failed', 0]);
      A.cardBy('NEW-24').querySelector('[data-rb="add-remove"]').click();
      await sleep(5200);
      check('let be, after 5s it is forgotten for good: the add\'s card, and the PR out of the pasted cards', [!!A.cardBy('NEW-24'), POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.card === 0).length,
        store.get('reviews.pasted').some(g => g.urls.includes(PR(51)))], [false, 1, false]);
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
      S.answer('pr', PR(92), { row: row(92, 'Second') });
      await until(() => (A.seen('NEW-32') || {}).add === '', 4000, 'the board reads the adds on and fills NEW-32 in');
      S.answer('pr', PR(91), { row: row(91, 'First') });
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
      S.answer('pr', PR(81), {});
      await until(() => dlg.dataset.state === 'done' && !!A.seen('NEW-29') && A.seen('NEW-29').add === '');
      check('Add only watched to its end: said in the dialog, Done alone with the board in view', [jend(dlg), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok')],
        ['Added 1 PR to the review board', [], ['Done'], true]);
      press('Enter', dlg);
      check('Enter is Done: closed, focus back where it was', [!!A.q('.modal.rb-paste'), A.d.activeElement === opener], [false, true]);
      check('a PR GitHub has none at the link stays on its card as a link, the card not stopped', A.seen('NEW-29'), { lane: 'toreview', add: '', rows: ['web#81 Not found on GitHub · added as a link'], line: '', why: '', acts: [] });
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
      S.answer('pr', PR(61), { row: row(61, 'Two at once') });
      S.answer('pr', PR(62), { row: row(62, 'Again') }) || await until(() => S.answer('pr', PR(62), { row: row(62, 'Again') }));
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
      S.answer('pr', PR(61), { row: row(61, 'Two at once') });
      await until(() => S.waiting('open', 'NEW-25'));
      S.answer('open', 'NEW-25', { path: '/home/you/code/spaces/review-new-25' });
      await until(() => S.answer('run', '/home/you/code/spaces/review-new-25', { name: 'r' }));
    });

    // ---- a running add's dialog comes back: Add PRs… again, or a click on its card
    await part('a running add\'s dialog comes back: Add PRs… again, or a click on its card; Add other PRs opens the form', async () => {
      CB.reviewBoard.addPRs('[NEW-35]: Come back\n' + PR(65));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(65)) && !!A.q('.modal.rb-paste[data-add]') && !!A.seen('NEW-35'));
      const id = A.q('.modal.rb-paste').dataset.add;
      press('Escape', A.q('.modal.rb-paste'));
      CB.reviewBoard.addPRs();
      dlg = A.q('.modal.rb-paste');
      check('Add PRs… while an add runs brings its dialog back as it stands, its button focused', [dlg && dlg.dataset.add === id, jline(dlg), jparts(dlg), foot(dlg), A.d.activeElement === dlg.querySelector('.btn.ok')],
        [true, 'Adding 1 PR · reading NEW-35 from GitHub', ['NEW-35 Reading 1 PR…'], ['Run in background'], true]);
      dlg.querySelector('.rb-jmore').click();
      dlg = A.q('.modal.rb-paste');
      check('Add other PRs opens the form, empty', [!!dlg && !dlg.dataset.add, dlg && dlg.querySelector('.rb-paste-text').value], [true, '']);
      press('Escape', dlg);
      A.cardBy('NEW-35').querySelector('.bc-title').click();
      dlg = A.q('.modal.rb-paste');
      check('a click on its card brings it back too', [!!dlg && dlg.dataset.add === id, jparts(dlg)], [true, ['NEW-35 Reading 1 PR…']]);
      press('Escape', dlg);
      S.answer('pr', PR(65), { row: row(65, 'Come back') });
      await until(() => (A.seen('NEW-35') || {}).add === '');
    });

    // ---- the poll: one read at a time while an add runs, slower while nothing changes, none while hidden, none once all ended
    await part('the adds\' poll: slower while nothing changes, none while the page is hidden, at once when it shows, none once every add ended', async () => {
      CB.reviewBoard.addPRs('[NEW-37]: Poll\n' + PR(67));
      A.q('.modal.rb-paste .add').click();
      await until(() => S.waiting('pr', PR(67)) && !!A.q('.modal.rb-paste[data-add]'));
      press('Escape', A.q('.modal.rb-paste'));
      await until(() => CB.reviewBoard.addsPoll().wait > 1000, 6000, 'a read that changed nothing slows the poll');
      check('nothing changing, the adds are read less often, never more than 5s apart', CB.reviewBoard.addsPoll().wait <= 5000, true);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      await until(() => !CB.reviewBoard.addsPoll().on, 8000, 'the read due goes, and none after it while hidden');
      const reads = ADD_READS;
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
      check('shown again, the page reads them at once', [ADD_READS - reads, CB.reviewBoard.addsPoll().on], [1, true]);
      S.answer('pr', PR(67), { row: row(67, 'Poll') });
      await until(() => (A.seen('NEW-37') || {}).add === '' && !CB.reviewBoard.addsPoll().on);
      const after = ADD_READS;
      await sleep(1500);
      check('every add ended, the poll stops: no read goes', [CB.reviewBoard.addsPoll().on, ADD_READS - after], [false, 0]);
    });

    // ---- a Slack link: its card until the thread is read, then its tickets' cards keeping the link
    await part('a Slack link: its card until the thread is read, then its tickets\' cards keeping the link', async () => {
      const SLINK = 'https://acme.slack.com/archives/C0123ABCD/p1700000000123456';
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
      dlg.querySelector('.btn.ok').click();
      S.answer('slack', SLINK, { error: 'signed out', mcp: { server: 'plugin:acme-ctx:ctx', status: 'needs-auth' } });
      await until(() => !!slackCard() && slackCard().dataset.add === 'failed' && TOASTS.length > 0);
      check('a read that failed stays on the thread\'s card in plain words, with Retry and Remove, and in a toast with Retry',
        [words(slackCard().querySelector('.rb-addwhy')), [...slackCard().querySelectorAll('.rb-addacts .tbtn')].map(words), TOASTS.slice(-1), TOAST_ACTS.map(a => a.label)],
        ['Sign in to plugin:acme-ctx:ctx to read Slack. Run /mcp in a Claude Code terminal, sign in, then try again.', ['Retry', 'Remove'],
          ['The Slack thread: Sign in to plugin:acme-ctx:ctx to read Slack. Run /mcp in a Claude Code terminal, sign in, then try again.'], ['Retry']]);
      slackCard().querySelector('[data-rb="add-retry"]').click();
      await until(() => S.waiting('slack', SLINK));
      S.answer('slack', SLINK, { text: 'Two up:\n[NEW-27]: Handle restores\n• ' + PR(71) + '\n*NEW-28* — Docs\n• ' + PR(72) });
      await until(() => !slackCard() && !!A.seen('NEW-27') && !!A.seen('NEW-28'));
      check('read, the thread\'s card gives way to a card per ticket it announces, each keeping the Slack link, taken onto the board once',
        [A.seen('NEW-27').add, A.seen('NEW-28').add, store.get('reviews.pasted').filter(g => g.slack === SLINK).map(g => g.key), POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.folded).length],
        ['reading', 'reading', ['NEW-27', 'NEW-28'], 1]);
      S.answer('pr', PR(71), { row: row(71, 'Restores') });
      await until(() => S.answer('open', 'NEW-27', { path: '/x/27' }));
      await until(() => S.answer('run', '/x/27', { name: 'r' }));
      await until(() => S.answer('pr', PR(72), { row: row(72, 'Docs') }));
      await until(() => S.answer('open', 'NEW-28', { path: '/x/28' }));
      await until(() => S.answer('run', '/x/28', { name: 'r' }));
      await until(() => TOASTS.some(t => /^Started/.test(t)) && !CB.reviewBoard.addsPoll().on);
      check('both start by themselves, the add\'s end said once, in one toast, with Show on Board', [TOASTS.filter(t => /^Started/.test(t)), TOAST_ACTS.map(a => a.label).slice(-1)],
        [['Started 2 reviews: NEW-27, NEW-28'], ['Show on Board']]);

      CB.reviewBoard.addPRs(SLINK.replace('123456', '654321'));
      dlg = A.q('.modal.rb-paste');
      dlg.querySelector('.add').click();
      await until(() => S.waiting('slack', SLINK.replace('123456', '654321')) && !!dlg.dataset.add);
      press('Escape', dlg);
      S.answer('slack', SLINK.replace('123456', '654321'), { empty: true });
      await until(() => TOASTS.includes('No PRs in that thread'));
      await until(() => !slackCard() && POSTS.filter(p => p.path === '/api/reviews/adds/forget' && p.body.card == null && !p.body.folded).length > 0);
      check('a thread with no PR says so in a toast, and leaves no card', !!slackCard(), false);
    });
  } catch (err) {
    OUT.error = String(err && err.stack || err);
  }
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  if (ERRORS.length) OUT.error = (OUT.error ? OUT.error + '\n' : '') + ERRORS.join('\n');
  document.getElementById('out').textContent = JSON.stringify(OUT);
})();
