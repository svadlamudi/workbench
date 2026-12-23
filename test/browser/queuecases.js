'use strict';
// queuecases.js: the browser tests of the Queue view's parking (web/queue.js), run in queue.html
// (run.mjs): the Parked card apart from the line, each parked ticket's since when, Resume, Resume at
// the front and Remove; Park on a waiter, and P on its row, parking it at once (POST
// /api/devenv/queue/park); Park on the holder a hold (CB.notify) saying who gets the lock, and parking it
// with the revoke (to parked) only once the hold ends, its Undo sending nothing; Resume a hold before it resumes at the back,
// Shift+R resuming at the front at once; the message line saying how the notice went, with Copy the
// notice for a session it could not tell; CB.queue's park and resume, which off the Queue view toast how
// they went, a refusal too; and a parked ticket the ticket tool would not resume, its row saying why and
// its Resumes off. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 4000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(10); } return true; }
  // upon is until for what a change sets going: it answers in the microtask of the change (upon.js)
  const upon = (fn, ms = 4000, label) => window.upon(fn, ms).then(ok => { if (!ok && label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return ok; });
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const q = s => document.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const key = (el, k, o = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const posted = async n => { await until(() => POSTS.length >= n); await sleep(30); return POSTS.slice(n - 1); };
  // held is the hold the last action started (CB.notify, notifystub.js), undoLast its Undo
  const held = () => { const n = NOTES[NOTES.length - 1]; return n && n.kind === 'hold' ? n : null; };
  const undoLast = () => { const a = TOAST_ACTS.filter(x => x.label === 'Undo').pop(); if (a) a.run(); };

  // motion (CB.motion): the run asks for reduced motion and draws no frames; motionOn lifts both the
  // helper's reading and the sheets' reduced-motion rules for a case, settle ends what runs, and
  // motionOn(false) puts them back
  const REDUCE = [];
  function motionOn(on) {
    if (!on) { CB.motion.reduced(null); for (const [sheet, i, text] of REDUCE.reverse()) sheet.insertRule(text, i); REDUCE.length = 0; return; }
    CB.motion.reduced(false);
    for (const sheet of document.styleSheets) {
      for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
        const r = sheet.cssRules[i];
        if (r.media && /prefers-reduced-motion:\s*reduce/.test(r.media.mediaText)) { REDUCE.push([sheet, i, r.cssText]); sheet.deleteRule(i); }
      }
    }
  }
  const moving = () => document.getAnimations().filter(a => !['cb-pulse', 'ld-turn', 'st-pulse'].includes(a.animationName));
  const times = el => (el ? el.getAnimations().map(a => Math.round(a.effect.getTiming().duration)).sort((x, y) => x - y) : 'not on the page');
  const settle = async () => { for (const a of document.getAnimations()) if (a.effect.getTiming().iterations !== Infinity) a.finish(); await sleep(30); };
  const LINE = JSON.parse(JSON.stringify(BOARD.devEnv.queue)), LOCK = JSON.parse(JSON.stringify(BOARD.devEnv.lock));

  try {
    motionOn(true);
    CB.emit('dashboard');
    await upon(() => !!q('.q-parkedrow'));
    check('MO-board: the Queue\'s first paint, motion on, moves nothing', moving().map(a => a.animationName || a.effect.target.className), []);
    motionOn(false);
    check('the Parked card lists the parked apart from the line, with since when and its actions',
      [words(q('#qParkHead')), [...document.querySelectorAll('.q-parkedrow')].map(r => r.dataset.key), /parked \S/.test(words(q('.q-parkedrow .q-meta'))),
        [...document.querySelectorAll('.q-parkedrow button.tbtn')].map(words), q('.q-parkcard').classList.contains('hidden')],
      ['Parked', ['PROJ-1037'], true, ['Resume', 'Resume at the front', 'Remove'], false]);
    check('the line numbers the waiters alone, each with Park', [[...document.querySelectorAll('.q-waiter')].map(r => `${r.dataset.pos} ${r.dataset.key}`),
      [...document.querySelectorAll('.q-waiter [data-q="park"]')].map(b => b.dataset.key)], [['1 PROJ-1035', '2 PROJ-1036'], ['PROJ-1035', 'PROJ-1036']]);
    check('the holder has Park beside Release…', [...document.querySelectorAll('.q-holding .q-acts button')].map(words), ['Park', 'Release…']);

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

    window.HOLD_MS = 60000;
    q('[data-q="park-holder"][data-key="PROJ-1024"]').click();
    const parking = held();
    check('Park on the holder is a hold, asking nothing, saying who gets the lock, its row busy meanwhile',
      [parking && [parking.key, parking.text, parking.also, parking.undone], !!q('.cf-dialog'), q('.q-holding').getAttribute('aria-busy')],
      [['PROJ-1024', 'Taking the dev lock from PROJ-1024 and parking it', 'The lock goes to PROJ-1035, next in the queue, and PROJ-1024 is parked in the queue, apart from the line: its session is told to stop using dev and to keep waiting, and it gets no turn until you resume it.', 'PROJ-1024 keeps the dev lock'], false, 'true']);
    check('its failure would read Not parked', parking && parking.failed, 'Not parked');
    undoLast();
    await until(() => !q('.q-holding[aria-busy]'));
    await sleep(50);
    check('Undo on the hold parks nothing', POSTS.length, 2);
    window.HOLD_MS = 0;
    q('[data-q="park-holder"][data-key="PROJ-1024"]').click();
    check('once the hold ends, the revoke parks the holder', await posted(3), [{ path: '/api/devenv/revoke', body: { key: 'PROJ-1024', to: 'parked' } }]);

    await until(() => !q('.q-parkedrow[aria-busy]') && !q('.q-holding[aria-busy]'));
    q('[data-q="resume"][data-key="PROJ-1037"]').click();
    const resuming = held();
    check('Resume is a hold, asking nothing, then resumes at the back', [resuming && [resuming.text, resuming.also.startsWith('It rejoins the line at the back'), resuming.undone], !!q('.cf-dialog'), await posted(4)],
      [['Resuming PROJ-1037 at the back', true, 'PROJ-1037 stays parked'], false, [{ path: '/api/devenv/queue/resume', body: { key: 'PROJ-1037', to: 'back' } }]]);

    await until(() => !q('.q-parkedrow[aria-busy]'));
    const parked = q('.q-parkedrow[data-key="PROJ-1037"]');
    parked.focus();
    key(parked, 'R', { shiftKey: true });
    check('Shift+R on a parked row resumes it at the front, asking nothing', [await posted(5), !!q('.cf-dialog')],
      [[{ path: '/api/devenv/queue/resume', body: { key: 'PROJ-1037', to: 'front' } }], false]);

    await until(() => !q('.q-parkedrow[aria-busy]'));
    window.HOLD_MS = 60000;
    key(q('.q-parkedrow[data-key="PROJ-1037"]'), 'Delete');
    const removing = held();
    check('Del on a parked row is a hold, as Remove is, saying it loses its parked place', [removing && [removing.text, removing.also, removing.undone], !!q('.cf-dialog')],
      [['Taking PROJ-1037 out of the dev queue', 'It loses its parked place: its session\'s wait ends, saying PROJ-1037 is no longer in the queue, and it waits again only once told to.', 'it keeps its place'], false]);
    undoLast();
    await until(() => !q('.q-parkedrow[aria-busy]'));
    window.HOLD_MS = 0;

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
    check('Resume and R on it ask nothing and send nothing, the message line saying why', [!!q('.cf-dialog'), POSTS.length, words(q('.q-msgtext'))],
      [false, 7, `Cannot resume PROJ-1038 yet: ${why}`]);
    VIEW = 'board';
    TOASTS.length = 0;
    CB.queue.resume('PROJ-1038');
    await sleep(50);
    check('from a Board card, it says why in a toast', [POSTS.length, TOASTS.slice()], [7, [`Cannot resume PROJ-1038 yet: ${why}.`]]);
    // a holder with nobody in line: the two cards, as ever
    VIEW = 'queue';
    const shownCards = () => [...document.querySelectorAll('.q-card')].filter(c => c.getClientRects().length).length;
    const lock = BOARD.devEnv.lock;
    Object.assign(BOARD.devEnv, { queue: [] });
    for (const t of BOARD.tickets) { delete t.devEnvQueue; delete t.devEnvParked; }
    CB.emit('dashboard');
    await sleep(120);
    check('a holder with no line keeps two cards, and no free line', [!!lock, shownCards(), !!q('.q-free') && q('.q-free').classList.contains('hidden')], [true, 2, true]);
    // a free lock with no line: one line in words in place of the two cards, no command
    Object.assign(BOARD.devEnv, { lock: null, queue: [] });
    CB.emit('dashboard');
    await sleep(120);
    check('a free lock nobody waits for is one line, in words, no command', [shownCards(), words(q('.q-free')), !!q('.q-free code')],
      [0, "Nobody holds or waits for the dev lock. A ticket's agent joins the line when it needs dev.", false]);

    // ---- MO-board-5: the free line and the two cards trade places, the rows of the line move, come and go
    motionOn(true);
    const free = q('.q-free').getBoundingClientRect();
    Object.assign(BOARD.devEnv, { lock: LOCK, queue: LINE.filter(w => w.ticket === 'PROJ-1035') });
    CB.emit('dashboard');
    await upon(() => shownCards() === 2);
    const cards = [...document.querySelectorAll('.q-card')].filter(c => c.getClientRects().length);
    check('MO-board-5: the line\'s two cards are there at once in the free line\'s place, each fading 4px in over --motion-fast; the free line is gone at once',
      [q('.q-free').classList.contains('hidden'), cards[0].getBoundingClientRect().top <= free.bottom, cards.map(times)], [true, true, [[120], [120]]]);
    await settle();
    Object.assign(BOARD.devEnv, { queue: LINE.filter(w => !w.parked).map(w => ({ ...w })) });
    CB.emit('dashboard');
    await upon(() => document.querySelectorAll('.q-waiter').length === 2);
    check('MO-board-5: a waiter joins: its row is there at once and fades in over --motion-fast, and the count cross-fades over --motion-fade',
      [[...document.querySelectorAll('.q-waiter')].map(r => r.dataset.key), times(q('.q-waiter[data-key="PROJ-1036"]')), words(q('.q-count')), times(q('.q-count'))], [['PROJ-1035', 'PROJ-1036'], [120], '2', [100]]);
    await settle();
    Object.assign(BOARD.devEnv, { queue: LINE.filter(w => !w.parked).reverse().map((w, i) => ({ ...w, pos: i + 1 })) });
    CB.emit('dashboard');
    await upon(() => q('.q-waiter').dataset.key === 'PROJ-1036');
    check('MO-board-5: the line reordered: each row is in its new place at once and slides there from its old one over --motion-size',
      [...document.querySelectorAll('.q-waiter')].map(r => [r.dataset.key, times(r).join()]), [['PROJ-1036', '170'], ['PROJ-1035', '170']]);
    await settle();
    Object.assign(BOARD.devEnv, { queue: [] });
    CB.emit('dashboard');
    await upon(() => !document.querySelector('.q-waiter:not(.mo-ghost)'));
    check('MO-board-5: the line empties: its rows leave as ghosts, fading over --motion-fast', [...document.querySelectorAll('.q-waiter.mo-ghost')].map(times), [[120], [120]]);
    await settle();
    // reduced motion: back to a free lock and to the two cards, nothing moves
    motionOn(false);
    Object.assign(BOARD.devEnv, { lock: null, queue: [] });
    CB.emit('dashboard');
    await upon(() => shownCards() === 0);
    const still = moving().length;
    Object.assign(BOARD.devEnv, { lock: LOCK, queue: LINE.filter(w => !w.parked).map(w => ({ ...w })) });
    CB.emit('dashboard');
    await upon(() => document.querySelectorAll('.q-waiter').length === 2);
    check('MO-board-5: under reduced motion the free line and the cards trade places, and rows come, with nothing moving', [still, moving().length, !!q('.mo-ghost')], [0, 0, false]);

    // ---- the one answer state (G-02): before the board's first poll answers, the page draws nothing for
    // 300ms, then two skeleton rows, at 3s "Still loading…", never that nobody holds the lock; a failed
    // first poll says Can't load the queue. with Try again, which asks the board's poll again; an empty
    // answer is the free line, no skeleton
    const ANSWERED = BOARD, page = () => q('.q-page');
    const seen = () => ({ sk: page().querySelectorAll('.pa-sk').length, still: [...page().querySelectorAll('.pa-still')].map(e => e.textContent), cards: shownCards(),
      nobody: /Nobody/.test(page().innerText) });
    window.BOARD = null;
    CB.emit('dashboard');
    await sleep(50);
    check('G-02: the queue before the board\'s first answer, under 300ms: nothing drawn', seen(), { sk: 0, still: [], cards: 0, nobody: false });
    await sleep(350);
    check('G-02: at 400ms, two skeleton rows', seen(), { sk: 2, still: [], cards: 0, nobody: false });
    await sleep(2800);
    check('G-02: at 3.2s, "Still loading…" under them', seen(), { sk: 2, still: ['Still loading…'], cards: 0, nobody: false });
    FAILED = 'boom';
    CB.emit('dashboard-failed', { error: 'boom' });
    await until(() => page().querySelector('.pa-err'));
    const failed = page().querySelector('.pa-err'), polls = REFRESHES;
    check('G-02: the board\'s first poll failed: Can\'t load the queue., its words, Try again, no skeleton',
      [failed.querySelector('.l1 b').textContent, failed.querySelector('.why').textContent, !!failed.querySelector('[data-pa="retry"]'), seen().sk], ["Can't load the queue.", 'boom', true, 0]);
    failed.querySelector('[data-pa="retry"]').click();
    await sleep(50);
    check('G-02: Try again asks the board\'s poll once more, the page back to its wait', [REFRESHES - polls, !!page().querySelector('.pa-err')], [1, false]);
    window.BOARD = { tickets: [], devEnv: { deployed: null, lock: null, queue: [], notices: [] } };
    CB.emit('dashboard');
    await until(() => !q('.q-free').classList.contains('hidden'));
    check('G-02: an empty answer is the free line, no skeleton', [words(q('.q-free')), seen().sk, seen().still], ["Nobody holds or waits for the dev lock. A ticket's agent joins the line when it needs dev.", 0, []]);
    window.BOARD = ANSWERED;
    CB.emit('dashboard');
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
