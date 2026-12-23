'use strict';
// focusdialogcases.js: the browser test of a dialog keeping the keyboard (modal.js), run in
// focusdialog.html (run.mjs) on the whole app. Submit Review… is a dialog of the modal system whose
// Submit turns itself off while it works: the keyboard on it moves to the next control that is on,
// so while the answer is awaited, and once it came back refused, the keyboard is still in the dialog,
// and Esc, which the dialog hears on itself, still closes it. So it is when a dialog draws its footer
// again with the keyboard on it (its first control takes it) and when every control turns off at once
// (the dialog itself holds it). It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const dlg = () => document.querySelector('.modal.rv-submit');
  const at = () => { const e = document.activeElement; return { inDialog: !!dlg() && dlg().contains(e), on: !!e && !e.disabled }; };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE } = ROUNDS;
      await until(() => READY && S.pid === 'acme-12' && !!CB.reviews.state(SPACE));
      CB.reviewMode.submit(SPACE);
      await until(() => !!document.querySelector('.modal.rv-submit .ok'));
      const ok = dlg().querySelector('.ok');
      check('Submit Review… is a dialog of the modal system, its Submit on', [dlg().classList.contains('wm'), ok.disabled], [true, false]);
      const spans = m => { const form = m.querySelector(':scope > .form') || m, fw = form.getBoundingClientRect().width, ft = m.querySelector('.wm-ft').getBoundingClientRect().width; return Math.abs(ft - fw) < 1 ? true : `${Math.round(ft)} of ${Math.round(fw)}`; };
      check('its footer spans the dialog', spans(dlg()), true);
      window.REFUSE = true;
      ok.focus();
      ok.click();
      await sleep(40);
      check('while Submit works it is off, and the keyboard is on the next control of the dialog', [ok.disabled, at()], [true, { inDialog: true, on: true }]);
      await until(() => !ok.disabled, 3000);
      await sleep(40);
      check('refused, the dialog stays open with the keyboard in it', [!!dlg(), /refused/i.test(dlg().textContent), at()], [true, true, { inDialog: true, on: true }]);
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await until(() => !dlg(), 3000);
      check('Esc, pressed where the keyboard is, closes it', !!dlg(), false);
      window.REFUSE = false;

      // a dialog of the old way, adopted as it lands, that hears Esc on itself as the page's do
      const open = () => {
        const d = document.createElement('div');
        d.className = 'modal kf-test';
        d.innerHTML = '<div class="form"><h2>Keep the keyboard</h2><input class="kf-in" aria-label="Words"><div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Go</button></div></div>';
        document.body.appendChild(d);
        d.closed = false;
        d.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); d.closed = true; d.remove(); } });
        return d;
      };
      const esc = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      let d = open();
      await until(() => d.classList.contains('wm'), 2000);
      d.querySelector('.ok').focus();
      d.querySelector('.row-btns').innerHTML = '<button class="btn cancel">Close</button><button class="btn primary ok">Try again</button>';
      await sleep(40);
      check('a footer drawn again while the keyboard is on it: the dialog\'s first control takes the keyboard', [d.contains(document.activeElement), document.activeElement === d.querySelector('.kf-in')], [true, true]);
      esc();
      check('and Esc there closes it', d.closed, true);

      d = open();
      await until(() => d.classList.contains('wm'), 2000);
      d.querySelector('.ok').focus();
      for (const c of d.querySelectorAll('input, button')) c.disabled = true;
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      await sleep(40);
      const on = document.activeElement === d ? 'dialog' : d.contains(document.activeElement) ? 'a control' : 'the page';
      check('every control off at once: the dialog itself holds the keyboard, with no ring', [on, d.getAttribute('tabindex'), getComputedStyle(d).outlineStyle], ['dialog', '-1', 'none']);
      esc();
      check('and Esc there closes it', d.closed, true);
      check('the page threw no error', window.ERRORS || [], []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
