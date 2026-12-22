'use strict';
// segradiosreviewcases.js: the browser test of the review dialogs' segmented controls (seg-radios), run
// in segradiosreview.html. Send round's verdict and scope, its update modes once Approve asks how each
// repo's commits take the changes, and Reword reviewer drafts…'s presets are segmented controls whose
// inputs are .seg-in, and segguard.js finds none of them painted in any state: checked, unchecked,
// focused, disabled, disabled and checked; and disabled, each control looks settled (seg-settled): the
// chosen option as it was, the others in the dialogs' disabled text and taking no pointer; before the
// work is handed off, Approve alone is off and keeps the pointer, its tooltip saying why. It writes
// {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };
  const G = () => window.SEGGUARD;
  const { SPACE } = ROUNDS;

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE) && Array.isArray(S.changes && S.changes.repos) && S.changes.repos.length === 2, 20000, 'ACME-12 shows with its review and its two repos');

      // ---- Send round: verdict and scope, then Approve's update modes
      await part(async () => {
        CB.reviewMode.submit(SPACE);
        await until(() => $1('.modal.rv-submit .rs-v input'), 5000, 'Send round opens');
        const m = $1('.modal.rv-submit');
        const s = G().scan(m);
        check('Send round: its verdict and scope inputs are .seg-in, and none is painted in any state', [$all('.rs-v input', m).length, $all('.rs-s input', m).length > 0, s.unmarked, s.shown], [2, true, [], []]);
        check('Send round: disabled, its verdict and scope settle: chosen as they were, the others in the disabled text and taking no pointer', s.unsettled, []);
        $1('.rs-v input[value="approve"]', m).click();
        await until(() => $all('.rs-useg input', m).length === 4, 5000, 'Approve asks how each repo\'s commits take the changes');
        const t = G().scan(m);
        check('on Approve, its update modes (two repos, two modes each) are .seg-in too, and none is painted in any state', [$all('.rs-useg input', m).length, t.unmarked, t.shown], [4, [], []]);
        check('disabled, its update modes settle the same way', t.unsettled, []);
        $1('.row-btns .cancel', m).click();
        await until(() => !$1('.modal.rv-submit:not(.mo-ghost)'), 5000, 'Send round closes');
      });

      // ---- Reword reviewer drafts…: its presets
      await part(async () => {
        CB.reviews.rewordDrafts();
        await until(() => $1('.modal.rv-reword .rs-s input'), 5000, 'Reword reviewer drafts… opens');
        const m = $1('.modal.rv-reword'), s = G().scan(m);
        check('Reword reviewer drafts…: its presets are .seg-in, and none is painted in any state', [$all('.rs-s input', m).length > 1, s.unmarked, s.shown], [true, [], []]);
        check('Reword reviewer drafts…: disabled, its presets settle the same way', s.unsettled, []);
        $1('.row-btns .cancel', m).click();
        await until(() => !$1('.modal.rv-reword:not(.mo-ghost)'), 5000, 'Reword closes');
      });

      // ---- Send round before the work is handed off: Approve is off on its own, and its tooltip says why
      await part(async () => {
        REVIEW.beforeHandoff = true;
        CB.reviews.state(SPACE).beforeHandoff = true;
        CB.reviewMode.submit(SPACE);
        await until(() => $1('.modal.rv-submit .rs-v.off input[value="approve"]'), 5000, 'Send round opens with Approve waiting on the hand-off');
        const m = $1('.modal.rv-submit'), approve = $1('.rs-v input[value="approve"]', m), label = approve.closest('label');
        const r = label.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        check('Approve is marked off on its own, Request changes live: it keeps the pointer, so its tooltip says why, and shows no pointer cursor',
          [approve.disabled, $1('.rs-v input[value="changes"]', m).disabled, label.title !== '', getComputedStyle(label).pointerEvents !== 'none', !!hit && label.contains(hit), getComputedStyle(label).cursor, G().unsettledNow(m)],
          [true, false, true, true, true, 'default', []]);
        $1('.row-btns .cancel', m).click();
        await until(() => !$1('.modal.rv-submit:not(.mo-ghost)'), 5000, 'Send round closes');
        delete REVIEW.beforeHandoff;
        delete CB.reviews.state(SPACE).beforeHandoff;
      });

      OUT.error = (window.ERRORS || []).join('\n') || null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
