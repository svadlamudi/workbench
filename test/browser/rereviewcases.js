'use strict';
// rereviewcases.js: the browser test of the re-review (FR05), a review space's Rounds pane (r15: its
// reviews as rounds, on rounds.js), and its re-check, run in rereview.html (run.mjs): each comment row
// of a review's detail says the reviewer's comment in its words
// (never the bare "sAI:" line its findings start with); Ask the agent to re-check works while it is
// asked, then a toast offers Watch, the page says the agent re-checks until its session ends, and the
// header's chip and the rail read Working meanwhile; a refresh of the space waits for the run (and for
// a refresh already at it), said as a wait, never as a failure; docked narrow, the rows scroll to the
// last one's Verify and the ask takes a click. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const { SPACE } = PUBLISH;
  // foot is the ask for a re-check shown: the newest review's, in the list or, pushed over it, its detail
  const foot = () => qa('.pa.rd [data-rd="recheck"]').find(b => b.offsetParent !== null) || null;
  const live = () => q('.pa.rd .rd-live[role="status"]');
  // toasts are the toasts shown, newest first, each [words, a failure]
  const toasts = () => qa('#toast > *').map(t => [words(t.querySelector('.toast-w') || t).replace(/\s*Watch$/, ''), t.classList.contains('error') || t.getAttribute('role') === 'alert']);
  const posts = path => POSTS.filter(x => x[0] === path).length;
  const step = () => { const it = CB.inventory.get(SPACE); return it && it.step ? [it.step.word, it.step.actor, it.step.tone] : null; };
  const chip = () => (q('#wsheadLine1 .sc') || {}).dataset || {};
  // action is the header chip's action segment: [its words, an ask (orange)], or null
  const action = () => { const b = q('#wsheadLine1 .sc .cseg'); return b ? [words(b), b.classList.contains('go')] : null; };
  // rail is the rail's avatar of the space: its state and what its label says of it (the badge, when
  // it is not the one shown, is that ask count or that state's dot)
  const rail = () => { const av = qa('.rail .av[data-path]').find(a => a.dataset.path === SPACE); return av ? [av.dataset.st, av.getAttribute('aria-label').replace(/^[^,]*,?\s*/, '')] : 'not on the rail'; };
  const railIs = (st, said) => JSON.stringify(rail()) === JSON.stringify([st, said]);
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY);
      const was = CB.ws.askSpace;
      CB.ws.askSpace = p => (p === SPACE ? MARK : was(p));
      const shown = [];
      CB.term = CB.term || {};
      CB.term.show = async (name, o) => { shown.push([name, o && o.workspace]); };
      await CB.reviews.load(SPACE);
      CB.inventory.refresh();
      CB.panes.show('rounds');
      await until(() => !!q('.rd-rb'));
      {
        // the pane opened again past RR_OPEN reads again, on the PRs' heads the server keeps
        const realNow = Date.now, at = CALLS.length;
        Date.now = () => realNow() + 11000;
        try { await CB.rereview.open(SPACE); } finally { Date.now = realNow; }
        const opening = CALLS.slice(at).filter(c => c.startsWith('GET /api/reviews/rereview?'));
        check('opening the pane again reads the re-review on the PRs\' heads the server keeps (fresh only after a write)', [opening.length, opening.some(c => /fresh=1/.test(c))], [1, false]);
      }
      check('the space\'s review is a round of the Rounds pane, its comments\' outcome bar and the ask for a re-check on it',
        [qa('.rd-rb').length, words(q('.rd-rb .rd-rh > b')), !!q('.rd-rb .pa-stack'), words(q('.rd-rb [data-rd="recheck"]'))], [1, 'Review 1', true, 'Ask the agent to re-check']);
      q('.rd-rb').click();
      await until(() => qa('.rd-ans').length === 9);

      // ---- the reviewer's comment in its words: the agent's findings start "sAI:" on a line of their own
      check('each row says the reviewer\'s comment in its words, past its "sAI:" line and section heads; a nit and a question without their prefix; a lone suggestion as the change',
        qa('.rd-ans .tp-tx').map(words), ['Believe the retry drops the reason it was given.', 'Think the counter resets on every read.', 'Believe the cache keeps a closed mailbox open.',
          'Name it fullAt, as the other fields are.', 'Think the export skips the last page.', 'Who can unblock a held mailbox?', 'Believe the limit is read before it is set.',
          'Think a full mailbox never says why.', 'Suggested change: return nil']);
      check('and beside it the author\'s answer, whole', words(q('.rd-ans .rd-said')), 'alex: Fixed in the last push, case 1: the reason is kept on retry now, and the counter is read once per call, as you asked in the first review.');

      // ---- the re-check: the button works while it is asked
      await CB.reviewFlow.read({ force: true });
      CB.inventory.refresh();
      await until(() => (step() || [])[0] === 'Review', 5000);
      await until(() => railIs('you', '1 ask'), 5000);
      check('before: the step is yours to re-review, the chip and the rail an ask', [step(), chip().chip, action(), rail()], [['Review', 'you', 'you'], 'turn', ['Re-review · 9 threads to check', true], ['you', '1 ask']]);
      RUN.held = [];
      foot().click();
      await until(() => RUN.held.length === 1);
      check('Ask the agent to re-check: while the run is asked for, the button says so, off and busy (CB.busy\'s spinner); it asks for a re-check',
        [words(foot()), foot().disabled, foot().getAttribute('aria-busy'), !!foot().querySelector('.ld-spin'), POSTS.filter(x => x[0] === '/api/askspaces/review/run').pop()[1].mode], ['Starting the re-check…', true, 'true', true, 'recheck']);
      RUN.held.shift()();
      RUN.held = null;
      await until(() => !!live());
      check('then a toast says it started, with Watch; no failure said', [toasts(), qa('#toast .toast-act').map(words)], [[['Re-check started', false]], ['Watch']]);
      check('and the review reads busy until the run ends: the agent re-checks 9 answers, with Watch; the button off',
        [words(live().children[1]), live().getAttribute('role'), words(live().querySelector('[data-rd="watch"]')), q('.rd-rb').dataset.st, words(foot()), foot().disabled],
        ['The agent is re-checking 9 answers…', 'status', 'Watch', 'run', 'Re-checking…', true]);
      q('#toast .toast-act').click();
      await until(() => shown.length === 1);
      check('Watch in the toast shows the re-check\'s terminal in its space', shown, [['review-proj-12-2', SPACE]]);
      live().querySelector('[data-rd="watch"]').click();
      await until(() => shown.length === 2);
      check('and so does Watch on the review', shown[1], ['review-proj-12-2', SPACE]);

      // ---- the chip and the rail read Working while it runs
      CB.inventory.refresh();
      await until(() => (step() || [])[0] === 'Working' && railIs('work', 'Working'), 5000);
      check('while it runs the step is the agent\'s, Working, and the header\'s chip and the rail read working, with no ask beside it', [step(), CB.inventory.get(SPACE).next.text, chip().chip, action(), rail()], [['Working', 'agent', 'work'], 'Agent: re-checking alex\'s answers', 'work', null, ['work', 'Working']]);
      SESSIONS.push({ name: RUN.name, state: 'working', tmux: { session: RUN.name }, cwd: SPACE });
      await CB.dash.refresh();
      await sleep(21000);
      CB.inventory.refresh();
      check('past its first seconds, its session at work keeps it Working', [step(), !!live()], [['Working', 'agent', 'work'], true]);

      // ---- a refresh of the space waits for the run, said as a wait
      const asked = posts('/api/askspaces');
      await CB.reviewFlow.updateToLatest(SPACE);
      check('Update to latest while the agent re-checks: nothing is asked of the space, a wait is said, no failure',
        [posts('/api/askspaces') - asked, toasts()[0]], [0, ['The agent is re-checking the answers: the space is brought up to date once it is done', false]]);

      // ---- the run ends: its session stops working
      SESSIONS[0].state = 'idle';
      const reads = CALLS.filter(c => c.startsWith('GET /api/reviews/rereview?')).length;
      await CB.dash.refresh();
      CB.inventory.refresh();
      // the read may wait its turn in the page's request scheduler (netsched.js) a moment
      await until(() => !live() && CALLS.filter(c => c.startsWith('GET /api/reviews/rereview?')).length > reads);
      check('its session done, the pane reads the agent\'s verdicts, the busy line goes and the button is back',
        [CALLS.filter(c => c.startsWith('GET /api/reviews/rereview?')).length > reads, !!live(), words(foot()), foot().disabled], [true, false, 'Ask the agent to re-check', false]);
      await until(() => railIs('you', '1 ask'), 5000);
      check('and the step is yours again, the chip and the rail an ask', [step(), chip().chip, action(), rail()], [['Review', 'you', 'you'], 'turn', ['Re-review · 9 threads to check', true], ['you', '1 ask']]);
      await until(() => posts('/api/askspaces') > asked, 15000);
      check('then the space is brought up to date, as asked', posts('/api/askspaces') - asked, 1);

      // ---- a refresh already at the space (409): a wait, then it goes
      BUSY = true;
      const busyAt = posts('/api/askspaces');
      await CB.reviewFlow.updateToLatest(SPACE);
      check('a space busy with a refresh (409): said as a wait, never "Cannot bring the space up to date"',
        [toasts()[0], toasts().some(([w]) => /^Cannot/.test(w))], [['The space is busy: it is brought up to date once it is free', false], false]);
      BUSY = false;
      await until(() => posts('/api/askspaces') > busyAt + 1, 15000);
      check('once it is free, the space is brought up to date', posts('/api/askspaces') - busyAt, 2);

      // ---- docked narrow, the rows scroll to the last one and the ask takes a click
      CB.panes.maximize('right', false);
      // reach scrolls the rows to their end as the wheel would and tells the rows stack past their
      // box, all nine are there, the last one's Verify is inside the pane and takes a click, and so
      // does the ask for a re-check
      const hit = b => { const r = b.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at === b || b.contains(at); };
      const reach = () => {
        const rows = qa('.rd-ans').filter(r => r.offsetParent !== null), last = rows[rows.length - 1], sc = last.closest('.pa-drill-scroll'), pane = q('#rpanel').getBoundingClientRect();
        sc.scrollTop = sc.scrollHeight;
        const v = last.querySelector('[data-rd="verify"]'), r = v.getBoundingClientRect(), s2 = sc.getBoundingClientRect();
        const box = { top: Math.max(s2.top, pane.top), bottom: Math.min(s2.bottom, pane.bottom) };
        return [sc.scrollHeight > sc.clientHeight, rows.length, r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5, hit(v), hit(foot())];
      };
      const got = [];
      for (const w of [420, 547, 600]) {
        q('#rpanel').style.width = w + 'px';
        await sleep(300);
        if (!qa('.rd-ans').some(r => r.offsetParent !== null)) { q('.rd-rb').click(); await until(() => qa('.rd-ans').some(r => r.offsetParent !== null), 3000); }
        got.push([w, Math.round(q('#rpanel').getBoundingClientRect().width), ...reach()]);
        if (w === 420) check('a review space draws the one Rounds anatomy (ROUNDS_ANATOMY, a ticket\'s too), pushed: its list, the detail\'s chips and band, and its change bar',
          [CB.rounds.drill().mode(), roundsAnatomy(), !!q('.rd-band > .rd-dbar')], ['push', ROUNDS_ANATOMY, true]);
      }
      check('docked at 420, 547 and 600 wide the rows stack past their box, none missing, the last one\'s Verify scrolls into the pane and takes a click, and so does the ask',
        got, [[420, 420, true, 9, true, true, true], [547, 547, true, 9, true, true, true], [600, 600, true, 9, true, true, true]]);
      q('#rpanel').style.width = '';
      CB.panes.maximize('rounds');
      // the pane grows over frames: wait until it, the rows' box and the last row draw where they did
      // a frame before, with any animation finished, not a fixed wait that load can outrun
      const geometry = () => { const rows = qa('.rd-ans').filter(r => r.offsetParent !== null), last = rows[rows.length - 1], sc = last && last.closest('.pa-drill-scroll');
        return JSON.stringify([q('#rpanel').getBoundingClientRect(), sc && sc.getBoundingClientRect(), sc && sc.scrollHeight, last && last.getBoundingClientRect().height]); };
      for (let prev = '', i = 0; i < 200; i++) {
        for (const a of document.getAnimations()) if (a.effect.getTiming().iterations !== Infinity) a.finish();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const now = geometry();
        if (now === prev) break;
        prev = now;
      }
      check('maximized, all the rows there, the last one\'s Verify and the ask reachable too', reach().slice(1), [9, true, true, true]);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    q('#out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
