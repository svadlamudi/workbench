'use strict';
// reviewboardcases.js: the browser tests of the Board's Review mode (web/reviewboard.js), run in
// reviewboard.html (run.mjs): the mode switch drawing the review board in its host, one read of the
// list for it and the spaces read beside it, the lanes in their order with their counts and each
// group in its lane (a review space's in Reviewing, a merged one in Merged), an empty lane's hint, a
// card's words and rows, Open review workspace posting the review space and following it, Open and
// Run reviewer on the card a review space holds, a lane folding to a strip and back, the card's menu
// with Copy Link and Remove from review board (dismissed in the Reviews list's store too), and
// Refresh asking for ?fresh=1. It writes {cases: [{label, ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 6000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(10); } return true; }
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const lanes = () => qa('.rb-lane').map(l => [l.dataset.lane, words(l.querySelector('.lane-name')), words(l.querySelector('.lane-count')), [...l.querySelectorAll('.rb-card .bc-key')].map(words)]);
  const card = id => q(`.rb-card[data-id="rb:${id}"]`);
  const buttons = c => [...c.querySelectorAll('.bc-marks .tbtn')].map(words);

  try {
    CB.dash.show();
    CB.dash.setView('board');
    CB.dash.setBoardMode('review');
    await until(() => qa('.rb-card').length >= 5);
    check('Review reads the list once and the spaces beside it', [READS, SPACE_READS], [1, 1]);
    check('the lanes in their order, each group in the first lane of its PRs, a review space\'s in Reviewing', lanes(), [
      ['toreview', 'To review', '1', ['worker#7']],
      ['reviewing', 'Reviewing', '1', ['ABC-14']],
      ['rereview', 'Re-review', '1', ['ABC-12']],
      ['waiting', 'Waiting on author', '1', ['PROJ-123']],
      ['approved', 'Approved', '0', []],
      ['merged', 'Merged', '1', ['PROJ-200']],
    ]);
    check('an empty lane says why', words(q('.rb-lane[data-lane="approved"] .lane-empty')), 'Nothing you approved is still open.');
    const abc = card('ABC-12');
    check('a card: its summary, team and authors, a row per PR, its key and Open review workspace', [
      words(abc.querySelector('.bc-title')), words(abc.querySelector('.bc-meta')), [...abc.querySelectorAll('.rb-ref')].map(words),
      [...abc.querySelectorAll('.rb-pr .dash-chip')].map(words), buttons(abc)], [
      'Page the export', 'Team Red · alice', ['worker#9', 'api#175', 'web#12'], ['approved', 'requested', 'pushed since'], ['Open review workspace']]);
    check('a merged card says when it merged', [words(card('PROJ-200').querySelector('.rb-age')), words(card('PROJ-200').querySelector('.rb-merged'))], ['merged 1d ago', 'merged 1d ago']);
    check('the card a review space holds offers Run reviewer and Open', buttons(card('ABC-14')), ['Run reviewer', 'Open']);

    card('ABC-12').querySelector('[data-rb="open"]').click();
    await until(() => FOLLOWED.length === 1);
    check('Open review workspace posts the ticket\'s review space with its PRs, then follows it', [POSTS[0], FOLLOWED[0]], [{ path: '/api/askspaces', body: {
      kind: 'review', key: 'ABC-12', urls: ['https://github.com/acme/api/pull/175', 'https://github.com/acme/web/pull/12', 'https://github.com/acme/worker/pull/9'] } },
    '/home/you/code/spaces/review-abc-12']);
    await until(() => SPACE_READS === 2);
    check('and reads the spaces again at once', SPACE_READS, 2);

    card('ABC-14').querySelector('[data-rb="open"]').click();
    check('Open shows the space that holds it, marked an ask space first', [OPENED, MARKED], [[REVIEW_SPACE], [[REVIEW_SPACE, 'review']]]);
    card('ABC-14').querySelector('[data-rb="run"]').click();
    await until(() => RUNS.length === 1);
    check('Run reviewer starts the reviewer in that review space', RUNS, [REVIEW_SPACE]);

    q('.rb-lane[data-lane="toreview"] .lane-fold').click();
    check('Collapse folds a lane to a strip, which the store keeps', [q('.rb-lane[data-lane="toreview"]').classList.contains('folded'), qa('.rb-lane[data-lane="toreview"] .rb-card').length, store.get('reviewboard.folds')],
      [true, 0, { toreview: true }]);
    q('.rb-lane[data-lane="toreview"] .lane-strip').click();
    check('the strip unfolds it', [q('.rb-lane[data-lane="toreview"]').classList.contains('folded'), store.get('reviewboard.folds')], [false, {}]);

    card('https://github.com/acme/worker/pull/7').querySelector('[data-rb="menu"]').click();
    const items = MENUS.pop();
    check('a card\'s menu: its space, each PR on GitHub, Copy Link, Remove from review board',
      items.map(i => (typeof i === 'string' ? i : i.hidden ? `(${i.label})` : i.label)),
      ['Open Review Workspace', '(Run Reviewer)', '-', 'Open worker#7 on GitHub', 'Copy Link', '-', 'Remove from Review Board']);
    items.find(i => i.label === 'Copy Link').action();
    check('Copy Link copies its link', COPIES, [['https://github.com/acme/worker/pull/7', 'the PR\'s link']]);
    items.find(i => i.label === 'Remove from Review Board').action();
    check('Remove from review board takes it off, dismissed in the Reviews list too until it changes',
      [qa('.rb-lane[data-lane="toreview"] .rb-card').length, Object.keys(store.get('reviews.dismissed', {})), TOASTS.pop()],
      [0, ['https://github.com/acme/worker/pull/7'], 'Removed worker#7 from the review board until it changes']);

    q('[data-rb="refresh"]').click();
    await until(() => FRESH === 1);
    check('Refresh asks for the list fetched anew', [FRESH, READS], [1, 2]);

    CB.dash.setBoardMode('implementation');
    check('Implementation hides the review board', q('#dashReviewBoard').classList.contains('hidden'), true);
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(x => x.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
