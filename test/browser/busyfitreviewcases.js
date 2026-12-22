'use strict';
// busyfitreviewcases.js: the browser test of the review dialogs' buttons at work (busy-fit), run in
// busyfitreview.html. busyguard.js puts every button of Send round (on Request changes, and on Approve
// with its update modes) and of Reword reviewer drafts… through the busy state, at their width and
// 380px wide (as a 412px window draws them), and none lies outside its footer or dialog at rest. Run
// again in a 412px and a 380px window (narrow.js), the dialogs are as narrow as the window makes them,
// and no button of theirs, nor of the window, is cut off by its room. It writes {cases, error} into
// #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };
  const G = () => window.BUSYGUARD;
  const { SPACE } = ROUNDS;
  async function guarded(name, m) {
    for (const d of $all('details:not([open])', m)) d.open = true;
    await sleep(100);
    frame();
    const wide = await G().check(m);
    check(`${name}: every button (${wide.buttons.length}) keeps its box busy, its spinner and words inside it and itself inside its footer and dialog; at rest none lies outside them`, [wide.buttons.length > 0, wide.out, G().rest(m)], [true, [], []]);
    if (window.NARROW) {
      check(`${name}: no button cut off by its room, in a ${window.NARROW}px window`, NARROWGUARD.cut(), []);
      return;
    }
    m.style.width = '380px';
    await sleep(50);
    frame();
    const thin = await G().check(m);
    check(`${name}, 380px wide: the same`, [thin.out, G().rest(m)], [[], []]);
    m.style.width = '';
    await sleep(50);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE) && Array.isArray(S.changes && S.changes.repos) && S.changes.repos.length === 2, 20000, 'ACME-12 shows with its review and its two repos');
      await part(async () => {
        CB.reviewMode.submit(SPACE);
        await until(() => $1('.modal.rv-submit .rs-v input') && $all('.modal.rv-submit .row-btns button').some(b => !b.disabled), 5000, 'Send round opens');
        const m = $1('.modal.rv-submit');
        $1('.rs-v input[value="changes"]', m).click();
        await sleep(50);
        await guarded('Send round, Request changes', m);
        $1('.rs-v input[value="approve"]', m).click();
        await until(() => $all('.rs-useg input', m).length === 4, 5000, 'Approve asks how each repo\'s commits take the changes');
        await guarded('Send round, Approve', m);
        $1('.row-btns .cancel', m).click();
        await until(() => !$1('.modal.rv-submit:not(.mo-ghost)'), 5000, 'Send round closes');
      });
      await part(async () => {
        CB.reviews.rewordDrafts();
        await until(() => $1('.modal.rv-reword .rs-s input'), 5000, 'Reword reviewer drafts… opens');
        const m = $1('.modal.rv-reword');
        await guarded('Reword reviewer drafts…', m);
        $1('.row-btns .cancel', m).click();
        await until(() => !$1('.modal.rv-reword:not(.mo-ghost)'), 5000, 'Reword closes');
      });
      OUT.error = (window.ERRORS || []).join('\n') || null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
