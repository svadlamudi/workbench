'use strict';
// queuecases.js: the browser tests of the Queue view's parking (web/queue.js), run in queue.html
// (run.mjs): the Parked card apart from the line, each parked ticket's since when, Resume…, Resume at
// the front and Remove; Park on a waiter, and P on its row, parking it at once (POST
// /api/devenv/queue/park); Park… on the holder asking first, saying who gets the lock, and parking it
// with the revoke (to parked) only once answered yes; Resume… asking before it resumes at the back,
// Shift+R resuming at the front at once; the message line saying how the notice went, with Copy the
// notice for a session it could not tell; CB.queue's park and resume, which off the Queue view toast how
// they went, a refusal too; and a parked ticket the ticket tool would not resume, its row saying why and
// its Resumes off. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 4000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(10); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const q = s => document.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const key = (el, k, o = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const posted = async n => { await until(() => POSTS.length >= n); await sleep(30); return POSTS.slice(n - 1); };
  const answer = async ok => { await until(() => !!q('.cf-dialog')); const d = q('.cf-dialog'), said = [words(q('.cf-title', d)), words(q('.cf-text', d))]; q(ok ? '.cf-dialog .cf-ok' : '.cf-dialog .cf-cancel').click(); await until(() => !q('.cf-dialog')); return said; };

  try {
    CB.emit('dashboard');
    await until(() => !!q('.q-parkedrow'));
    check('the Parked card lists the parked apart from the line, with since when and its actions',
      [words(q('#qParkHead')), [...document.querySelectorAll('.q-parkedrow')].map(r => r.dataset.key), /parked \S/.test(words(q('.q-parkedrow .q-meta'))),
        [...document.querySelectorAll('.q-parkedrow button.tbtn')].map(words), q('.q-parkcard').classList.contains('hidden')],
      ['Parked', ['PROJ-1037'], true, ['Resume…', 'Resume at the front', 'Remove'], false]);
    check('the line numbers the waiters alone, each with Park', [[...document.querySelectorAll('.q-waiter')].map(r => `${r.dataset.pos} ${r.dataset.key}`),
      [...document.querySelectorAll('.q-waiter [data-q="park"]')].map(b => b.dataset.key)], [['1 PROJ-1035', '2 PROJ-1036'], ['PROJ-1035', 'PROJ-1036']]);
    check('the holder has Park… beside Release…', [...document.querySelectorAll('.q-holding .q-acts button')].map(words), ['Park…', 'Release…']);

    q('[data-q="park"][data-key="PROJ-1035"]').click();
    check('Park on a waiter parks it at once', await posted(1), [{ path: '/api/devenv/queue/park', body: { key: 'PROJ-1035' } }]);
    await until(() => !q('.q-msg').classList.contains('hidden'));
    check('the message line says what the tool did and how the notice went, with Copy the notice',
      [[...document.querySelectorAll('.q-msgtext > div')].map(words), !!q('[data-q="copy"]')],
      [['PROJ-1035 parked, apart from the line', "Could not tell PROJ-1035's session: PROJ-1035 has no live Claude session in Workbench's terminals to tell"], true]);

    const row = q('.q-waiter[data-key="PROJ-1036"]');
    row.focus();
    key(row, 'p');
    check('P on a waiter\'s row parks it', await posted(2), [{ path: '/api/devenv/queue/park', body: { key: 'PROJ-1036' } }]);

    q('[data-q="park-holder"][data-key="PROJ-1024"]').click();
    const said = await answer(false);
    await sleep(50);
    check('Park… on the holder asks first, saying who gets the lock; Cancel parks nothing', [said, POSTS.length],
      [['Park PROJ-1024 in the dev queue?', 'The lock goes to PROJ-1035, next in the queue, and PROJ-1024 is parked in the queue, apart from the line: its session is told to stop using dev and to keep waiting, and it gets no turn until you resume it.'], 2]);
    q('[data-q="park-holder"][data-key="PROJ-1024"]').click();
    await answer(true);
    check('answered Park, the revoke parks the holder', await posted(3), [{ path: '/api/devenv/revoke', body: { key: 'PROJ-1024', to: 'parked' } }]);

    await until(() => !q('.q-parkedrow[aria-busy]'));
    q('[data-q="resume"][data-key="PROJ-1037"]').click();
    const asked = await answer(true);
    check('Resume… asks, then resumes at the back', [asked[0], await posted(4)],
      ['Resume PROJ-1037 in the dev queue?', [{ path: '/api/devenv/queue/resume', body: { key: 'PROJ-1037', to: 'back' } }]]);

    await until(() => !q('.q-parkedrow[aria-busy]'));
    const parked = q('.q-parkedrow[data-key="PROJ-1037"]');
    parked.focus();
    key(parked, 'R', { shiftKey: true });
    check('Shift+R on a parked row resumes it at the front, asking nothing', [await posted(5), !!q('.cf-dialog')],
      [[{ path: '/api/devenv/queue/resume', body: { key: 'PROJ-1037', to: 'front' } }], false]);

    await until(() => !q('.q-parkedrow[aria-busy]'));
    key(q('.q-parkedrow[data-key="PROJ-1037"]'), 'Delete');
    const removing = await answer(false);
    check('Del on a parked row asks, as Remove does, that it loses its parked place', removing,
      ['Take PROJ-1037 out of the dev queue?', 'It loses its parked place: its session\'s wait ends, saying PROJ-1037 is no longer in the queue, and it waits again only once told to.']);

    CB.queue.park('PROJ-1099');
    CB.queue.resume('PROJ-1035');
    await sleep(50);
    check('CB.queue parks and resumes only what the queue has', [POSTS.length, TOASTS.slice(-2)],
      [5, ['PROJ-1099 neither holds the dev lock nor waits for it', 'PROJ-1035 is not parked in the dev queue']]);
    check('every change has the board poll again', REFRESHES >= 5, true);

    // Off the Queue view, as from a Board card's menu or the palette, a change says how it went in a toast.
    VIEW = 'board';
    TOASTS.length = 0;
    CB.queue.park('PROJ-1035');
    await posted(6);
    await until(() => TOASTS.length > 0);
    check('Park from off the Queue view toasts what the tool did and how the notice went, and where to copy the notice', TOASTS.slice(),
      ["PROJ-1035 parked, apart from the line. Could not tell PROJ-1035's session: PROJ-1035 has no live Claude session in Workbench's terminals to tell. Copy the notice from the Queue view."]);
    await until(() => !q('.q-waiter[aria-busy]'));
    REFUSE['PROJ-1037'] = "tix: PROJ-1037 stays parked: its wait isn't running and its ticket has no live Claude session, so the line would drop it as dead";
    TOASTS.length = 0;
    CB.queue.resume('PROJ-1037', true);
    await posted(7);
    await until(() => TOASTS.length > 0);
    check('a resume the tool refuses, from off the Queue view, toasts why', TOASTS.slice(),
      ["Cannot resume PROJ-1037: PROJ-1037 stays parked: its wait isn't running and its ticket has no live Claude session, so the line would drop it as dead."]);
    delete REFUSE['PROJ-1037'];

    // A parked ticket whose wait isn't running and whose ticket has no live Claude session, which the tool
    // keeps parked: its row says why, its Resumes are off, and resuming it asks and sends nothing.
    VIEW = 'queue';
    BOARD.tickets.push({ key: 'PROJ-1038', title: 'Purge the drafts', devEnvParked: at(-50) });
    BOARD.devEnv.queue.push({ ticket: 'PROJ-1038', reason: 'deploy + test', since: at(-60), seen: at(-50), ended: at(-50), parked: at(-50), session: false,
      polling: false, lives: false, alive: true, pos: null });
    CB.emit('dashboard');
    await until(() => !!q('.q-parkedrow[data-key="PROJ-1038"]'));
    const stuck = q('.q-parkedrow[data-key="PROJ-1038"]'), why = 'its wait isn\'t running and its ticket has no live Claude session: it can be resumed once its session waits again';
    check('the stuck parked row says why, its Resumes off with the reason, Remove on',
      [words(stuck.querySelector('.q-note')), ['resume', 'resume-front', 'remove'].map(a => { const b = stuck.querySelector(`[data-q="${a}"]`); return [b.getAttribute('aria-disabled'), b.title]; })],
      [why, [['true', `It can't be resumed now: ${why}`], ['true', `It can't be resumed now: ${why}`], [null, 'Take it out of the queue: its wait ends (Del)']]]);
    stuck.querySelector('[data-q="resume"]').click();
    stuck.focus();
    key(stuck, 'r');
    await sleep(50);
    check('Resume… and R on it ask nothing and send nothing, the message line saying why', [!!q('.cf-dialog'), POSTS.length, words(q('.q-msgtext'))],
      [false, 7, `Cannot resume PROJ-1038 yet: ${why}`]);
    VIEW = 'board';
    TOASTS.length = 0;
    CB.queue.resume('PROJ-1038');
    await sleep(50);
    check('from a Board card, it says why in a toast', [POSTS.length, TOASTS.slice()], [7, [`Cannot resume PROJ-1038 yet: ${why}.`]]);
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
