'use strict';
// focuscomposercases.js: the browser test of the header's composer (wsheader.js) when the answer it
// sends is not delivered, run in focuscomposer.html (run.mjs) on a plan decision, which the box under
// the header answers: Send turns itself off while it works, and when the answer did not go the box
// takes the keyboard back, its words kept, so Esc and ⌘↵ work again. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const $1 = s => document.querySelector(s);

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = CREW;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await until(() => CB.inventory.get(P.a12) && !!$1('#wshead'));
      const answerWas = CB.asks.answer;
      CB.asks.answer = async () => { await sleep(80); return { status: 'failed' }; };
      const ask = { id: 'd-keep', kind: 'decision', title: 'Retry 503 as well?', key: 'ACME-12', workspace: P.a12, state: 'open', options: [{ label: 'Yes, 503 too' }, { label: 'Only 502' }] };
      CB.crew.message(P.a12, ask);
      await until(() => !!$1('#wshead .ask-composer textarea'));
      const box = $1('#wshead .ask-composer textarea'), send = $1('#wshead .ask-composer [data-cc="send"]');
      box.value = 'Only 502';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      send.focus();
      send.click();
      await sleep(20);
      check('while it sends, Send is off', send.disabled, true);
      await until(() => !send.disabled, 3000);
      await sleep(40);
      check('not delivered: the composer stays, its words kept, and the box has the keyboard again', [!!$1('#wshead .ask-composer'), box.value, document.activeElement === box], [true, 'Only 502', true]);
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      settleDraws();
      check('Esc, pressed where the keyboard is, closes it', !!$1('#wshead .ask-composer'), false);
      CB.asks.answer = answerWas;
      check('the page threw no error', window.ERRORS || [], []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
