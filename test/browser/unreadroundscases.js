'use strict';
// unreadroundscases.js: the browser test of w129c2, run in unreadrounds.html (run.mjs). A review
// space's review not read yet is not "no rounds": while review-proj-12's first GET /api/reviews waits
// (unreadstub.js), its Rounds strip button is on, saying it reads it, and a press shows the pane at
// once (the press that was lost: the button was off, "No review rounds yet", until the review came,
// and Chrome gives a disabled button no click). A read that fails, or cannot reach Workbench, keeps the
// button on, saying the review is not read, its pane saying why with Try again; Try again draws its
// reviews.
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const q = (s, root = document) => root.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const btn = () => q('.vstrip [data-rtool="rounds"]');
  const shownBtn = () => !!btn() && !btn().classList.contains('hidden') && !!btn().offsetParent;
  // state is the button as the user meets it: [off, its reason, its tooltip's first line]
  const state = () => { const b = btn(); return b ? [b.disabled, b.dataset.why || '', (b.dataset.tip || '').split('\n')[0]] : null; };
  const right = () => (CB.rp.slots.visible('right') ? CB.panes.active('right') : '');
  const pane = () => q('#rpanel > [data-rp-pane="rounds"]');
  const drawn = () => right() === 'rounds' && !!pane() && pane().checkVisibility();
  const key = n => wbutil.keyTip(`(Alt+${n})`);
  const REVIEWS = '/api/reviews';
  const { SPACE } = PUBLISH;
  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY, 10000, 'the app ready');
      // the space is a review space that published its review (its mark, as rereviewcases.js sets it)
      const was = CB.ws.askSpace;
      CB.ws.askSpace = p => (p === SPACE ? MARK : was(p));
      CB.emit('askspaces');
      CB.inventory.refresh();
      await until(() => UNREAD.waiting(REVIEWS) > 0 && shownBtn(), 8000, 'its review asked for, the Rounds button drawn');

      // ---- the first read on its way: the button on, saying so; a press shows the pane
      check('the right slot is not on Rounds before the press', right() === 'rounds', false);
      check('while its review is read the Rounds button is on, never "No review rounds yet"', state(), [false, '', `Rounds: reading… ${key(6)}`]);
      btn().click();
      await until(drawn, 3000, 'a press while the review is read shows the Rounds pane');
      check('one press while the review is read: the right slot on Rounds, its pane drawn, no review row yet', [right(), drawn(), !!q('.rd-rb', pane())], ['rounds', true, false]);

      // ---- the read fails: the button stays on, saying the review is not read; the pane says why
      UNREAD.answer(REVIEWS, 500);
      await until(() => /Cannot read the review/.test(words(pane())), 5000, 'a failed read: the pane says why');
      check('a failed read: the pane says why, with Try again', [/Cannot read the review/.test(words(pane())), /restarting/.test(words(pane())), !!q('[data-pa="retry"]', pane())], [true, true, true]);
      check('a failed read keeps the Rounds button on, saying the review is not read', state(), [false, '', `Rounds: not read ${key(6)}`]);

      // ---- Try again, and the read cannot reach Workbench: the same, said as unreachable
      q('[data-pa="retry"]', pane()).click();
      await until(() => UNREAD.waiting(REVIEWS) > 0, 3000, 'Try again asks for the review again');
      UNREAD.answer(REVIEWS, 0);
      await until(() => !/Cannot read the review/.test(words(pane())) && !!q('[data-pa="retry"]', pane()), 5000, 'an unreached read: the pane says so, with Try again');
      check('an unreached read: the pane says Workbench is not reached, with Try again', [/Cannot read the review/.test(words(pane())), !!q('[data-pa="retry"]', pane())], [false, true]);
      check('an unreached read keeps the Rounds button on, saying the review is not read', state(), [false, '', `Rounds: not read ${key(6)}`]);

      // ---- Try again answers: its reviews drawn, the button titled as ever
      q('[data-pa="retry"]', pane()).click();
      await until(() => UNREAD.waiting(REVIEWS) > 0, 3000, 'Try again asks for the review again');
      UNREAD.answer(REVIEWS);
      await until(() => !!q('.rd-rb', pane()), 8000, 'Try again draws the reviews');
      check('Try again: its reviews drawn, the button on and titled as ever', [!!q('.rd-rb', pane()), state()[0], state()[1], /reading|not read/.test(state()[2])], [true, false, '', false]);
      // ---- off with its reason, titled again by Rounds: the reason stays under the title
      for (const c of REVIEW.comments) delete c.github;
      await CB.reviews.load(SPACE);
      await until(() => !!btn() && btn().disabled, 5000, 'a review with nothing published: the Rounds button off');
      btn().title = 'Rounds (Alt+6)'; // as rounds.js's follow titles it on each read of the review
      check('off, Rounds titling it again keeps the reason in its tooltip', [btn().disabled, btn().dataset.why || '', btn().dataset.tip || ''], [true, 'No review rounds yet', `Rounds ${key(6)}\nNo review rounds yet`]);
      check('the page threw no error', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    const failed = OUT.cases.filter(c => !c.ok).length;
    OUT.passed = `${OUT.cases.length - failed} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
