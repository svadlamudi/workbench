'use strict';
// roundscases.js: the browser test of the review's rounds, run in rounds.html (run.mjs). The Rounds
// tab: the strip offers it once the review loads, titled with its rounds; shown, it lists the drafts,
// then the rounds newest first, the newest unfolded with how it went, its comments as they stand and
// the changes after it, read as it shows; a comment opens where it was written; an older round
// unfolds, saying it has no snapshot, with what came of it, which folds; the Changes view's round text
// opens the tab; Alt+6 hides it. The
// Changes view's round picker: it offers the rounds with snapshots; a round picked lists its files;
// one opens in the review tab as the two rounds hold it, read-only, the round's comment in place;
// Working changes goes back; a file of the Rounds tab shows its round in the Changes view. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const strip = () => q('#rstrip [data-rtool="rounds"]');
  const pane = () => q('#rpRounds');
  const heads = () => qa('#rpRounds .rd-card-head').map(h => [words(h.querySelector('.rd-n')), words(h.querySelector('.rd-verdict')), words(h.querySelector('.rd-meta'))]);
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE));
      await until(() => !strip().classList.contains('hidden'));
      check('the strip offers the tab, titled with the rounds', [strip().classList.contains('hidden'), strip().title], [false, 'Rounds: 2 (Alt+6)']);

      CB.rp.show('rounds');
      await until(() => words(q('#rpRounds .rd-sum2')).length > 0);
      check('the head sums the review up', words(q('#rpRounds .rd-sumtext')), '2 rounds · 1 open · 1 draft');
      check('the drafts, then the rounds newest first', heads(), [['Round 3', 'Drafting', '1 draft'], ['Round 2', 'Changes requested', '2 comments'], ['Round 1', 'Changes requested', '1 comment']]);
      const two = qa('#rpRounds .rd-card')[1];
      check('the newest round is unfolded: queued, by the reviewer, its last try', [two.classList.contains('on'), words(two.querySelector('.rd-state')), words(two.querySelector('.rd-by')), words(two.querySelector('.rd-err'))],
        [true, 'Queued', 'reviewer · agent', 'Last try: claude is busy']);
      check('its comments as they stand now', [...two.querySelectorAll('.rd-cm')].map(c => [words(c.querySelector('.rd-st')), words(c.querySelector('.rd-where')), words(c.querySelector('.rd-cm-body'))]),
        [['Open', 'api/store.go:L40', 'This loop never backs off.'], ['Outdated', 'the plan · L5–6 · Approach', 'Say why not a queue.']]);
      check('the changes after it were read up to now', [words(two.querySelector('.rd-sum2')), CALLS.filter(c => c.startsWith('GET /api/reviews/rounds/changes?') && c.includes('from=2&to=now')).length > 0],
        ['2 files · +3 −1, up to now', true]);
      check('its files, by name, with their counts', [...two.querySelectorAll('.rd-file')].map(f => [words(f.querySelector('.rd-fs')), words(f.querySelector('.rd-fname')), words(f.querySelector('.rd-fstat'))]),
        [['M', 'store.go', '+2 −1'], ['A', 'backoff.go', '+1 −0']]);

      const opened = [];
      const open = CB.reviews.open;
      CB.reviews.open = (path, id) => { opened.push([path, id]); return Promise.resolve(true); };
      q('#rpRounds .rd-cm[data-id="c2"]').click();
      CB.reviews.open = open;
      check('a comment opens where it was written', opened, [[SPACE + '/api/store.go', 'c2']]);

      q('#rpRounds .rd-card-head[data-k="r1"]').click();
      await until(() => qa('#rpRounds .rd-card')[2].classList.contains('on'));
      const one = qa('#rpRounds .rd-card')[2];
      check('an older round unfolds: sent, its summary, its resolved comment, no snapshot',
        [words(one.querySelector('.rd-state')).replace(/ · .*/, ''), words(one.querySelector('.rd-md')), words(one.querySelector('.rd-cm .rd-st')), words(one.querySelector('.rd-sec:last-child .rd-dim'))],
        ['Typed into the session', 'First pass: mostly fine.', 'Resolved', 'No snapshot: the round went out before Workbench kept one']);

      const outcome = () => qa('#rpRounds .rd-card')[2].querySelector('.rd-outcome');
      check('it shows what came of it, unfolded, and says when it was recorded',
        [outcome().classList.contains('on'), words(outcome().querySelector('.rd-md')), !!outcome().querySelector('.rd-md strong'), qa('#rpRounds .rd-card')[2].querySelector('.rd-facts').textContent.includes('outcome')],
        [true, 'api/store.go:4: retried with a loop.', true, true]);
      check('a round with no outcome has no Outcome section', !!qa('#rpRounds .rd-card')[1].querySelector('.rd-outcome'), false);
      outcome().querySelector('.rd-sec-head').click();
      await until(() => !outcome().classList.contains('on'));
      check('the Outcome folds', [outcome().classList.contains('on'), !!outcome().querySelector('.rd-md')], [false, false]);

      CB.rp.hide();
      CB.emit('reviews', { workspace: SPACE });
      const text = q('.cv-rv-text');
      await until(() => text.classList.contains('rd-opens'));
      check('the Changes view\'s round text says it opens the tab', [text.classList.contains('rd-opens'), text.title.split('\n').pop()], [true, 'Click to see every round, its comments and what changed after it']);
      text.click();
      check('a click on it opens the tab', [CB.rp.visible(), CB.rp.active()], [true, 'rounds']);
      // the Changes view's round picker
      const rd = () => q('.cv-rd'), pick = () => qa('.cv-rd .cv-rd-btn').map(words);
      const fileRows = () => qa('#cvList .cv-file .tn').map(words);
      check('the Changes view offers the rounds with snapshots, showing the working changes', [rd().classList.contains('hidden'), pick()], [false, ['Working changes']]);
      CB.roundView.set(SPACE, { from: 0, to: 2 });
      await until(() => fileRows().length === 2);
      check('round 2 picked lists its files against the base', [pick(), fileRows(), words(q('.cv-sum'))], [['Round 2', 'Base'], ['backoff.go', 'store.go'], '2 files · +3 −1']);
      check('the pick is kept for a reload', JSON.parse(localStorage.getItem('cb.roundView.' + SPACE)), { from: 0, to: 2 });
      const store = () => q('#cvList .cv-file[data-path$="/store.go"]');
      check('a file with the rounds\' comments has a twisty and their count', [!!store().querySelector('.tw svg'), words(store().querySelector('.cv-cmt'))], [true, '1']);
      store().querySelector('.tw').click();
      await until(() => qa('#cvList .cv-cm').length > 0);
      check('unfolded, it lists them under it, each naming its round', qa('#cvList .cv-cm').map(r => [r.dataset.cid, words(r.querySelector('.cv-cm-where')), words(r.querySelector('.tn'))]),
        [['c2', 'R2', 'This loop never backs off.']]);
      q('#cvList .cv-file[data-path$="/store.go"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const head = cls => words(q(`.cb-review .cb-rv-head-${cls}`));
      await until(() => head('cur').startsWith('Round 2') && !!q('.cb-review .cb-rv-thread .cb-cm'), 30000);
      check('a file opens in the review tab as the base and round 2 hold it, read-only', [head('base'), head('cur'), words(q('.cb-review .cb-rv-count'))],
        ['Base · api/store.go', 'Round 2 (read-only)', 'Round 2 vs the base']);
      const sideText = scheme => { const m = monaco.editor.getModels().find(x => x.uri.scheme === scheme && x.uri.path.endsWith('/store.go') && !x.isDisposed()); return m ? m.getValue() : null; };
      check('the sides are the two versions', [sideText('cb-base'), sideText('cb-round')], [FILES.base, FILES[2]]);
      check('round 2\'s comment shows on its side, under the line its anchor is on', qa('.cb-review .cb-rv-thread .cb-cm').map(c => c.dataset.id), ['c2']);
      q('#cvList .cv-cm[data-cid="c2"]').click();
      await sleep(300);
      check('a comment of the list opens its thread in the round\'s diff', [head('cur'), document.activeElement && document.activeElement.closest('.cb-review') ? 'review' : 'elsewhere'], ['Round 2 (read-only)', 'review']);
      check('the review tab says it is read-only', q('.cb-review [data-a="mode"]').title, 'Reviewing (A review round\'s snapshot is read-only: pick Working changes in the Changes view to edit)');
      const selected = () => words(q('#cvList .trow.sel .tn'));
      q('.cb-review [data-a="prevFile"]').click();
      await until(() => selected() === 'backoff.go');
      check('the tab\'s file arrows move the list\'s selection with them', selected(), 'backoff.go');
      q('.cb-review [data-a="nextFile"]').click();
      await until(() => selected() === 'store.go');
      check('and back', selected(), 'store.go');
      q('.cv-rd .cv-rd-back').click();
      await until(() => !CB.roundView.get(SPACE) && head('cur').startsWith('Current version'), 30000);
      check('Working changes goes back, the tab showing the working file', [CB.roundView.get(SPACE), pick(), head('cur')], [null, ['Working changes'], 'Current version']);
      CB.rp.show('rounds');
      await until(() => !!q('#rpRounds .rd-file'));
      q('#rpRounds .rd-file').click();
      check('a file of the Rounds tab shows the changes after its round in the Changes view', CB.roundView.get(SPACE), { from: 2, to: 0 });
      await until(() => head('base').startsWith('Round 2'), 30000);
      check('and opens in the review tab: round 2 against now', [head('base'), head('cur')], ['Round 2 · api/store.go', 'Current version']);
      CB.roundView.set(SPACE, null);

      const alt6 = () => document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit6', key: '6', altKey: true, bubbles: true, cancelable: true }));
      CB.rp.hide();
      alt6();
      await sleep(50);
      check('Alt+6 shows the tab', [CB.rp.visible(), CB.rp.active()], [true, 'rounds']);
      alt6();
      await sleep(50);
      check('Alt+6 again hides it', CB.rp.visible() && CB.rp.active() === 'rounds', false);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
