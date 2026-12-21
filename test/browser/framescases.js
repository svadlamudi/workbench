'use strict';
// framescases.js: the browser test of the harness's frames, run in frames.html (run.mjs). Chrome draws
// frames under the virtual time budget only while virtual time stands still, so an animation started
// after the page loaded stays pending; frameshim.js's animationsEnd() holds virtual time still while
// Chrome's frames run it to its end and send its events, as a browser does, and answers false for one
// that cannot end. It writes {cases: [{label, ok, got, want}]} into #out.
(() => {
  // the page reads no profile: it loads no part of the app
  document.documentElement.dataset.profile = 'fixture';
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const box = cls => { const el = document.createElement('div'); el.className = cls; el.style.height = '10px'; document.body.append(el); return el; };
  const fade = el => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120 });
  addEventListener('DOMContentLoaded', async () => {
    try {
      // a moment past every load: Chrome draws no frame of its own after it
      await sleep(8000);
      {
        const a = fade(box(''));
        await sleep(2000);
        check('an animation started after the page loaded, left alone, stays pending: no frame comes to run it',
          [a.playState, a.pending, Math.round(a.currentTime)], ['running', true, 0]);
        a.cancel();
      }
      {
        const told = [], a = fade(box('')), t0 = performance.now();
        a.onfinish = () => told.push('finish');
        const ended = await animationsEnd();
        check('animationsEnd() runs one to its end, its finish event sent, before its 120ms of virtual time pass',
          [ended, a.playState, told, performance.now() - t0 < 120], [true, 'finished', ['finish'], true]);
      }
      {
        const el = box('tr'), told = [];
        for (const e of ['transitionrun', 'transitionend']) el.addEventListener(e, () => told.push(e));
        getComputedStyle(el).width;
        el.classList.add('on');
        const ended = await animationsEnd(el);
        check('animationsEnd(el) runs a CSS transition to its end: transitionrun and transitionend sent, its width landed',
          [ended, told, el.getBoundingClientRect().width], [true, ['transitionrun', 'transitionend'], 100]);
      }
      {
        const el = box(''), told = [];
        el.addEventListener('animationend', () => told.push('animationend'));
        el.className = 'an';
        check('animationsEnd(el) runs a CSS animation to its end: animationend sent', [await animationsEnd(el), told], [true, ['animationend']]);
      }
      {
        const spin = box('spin'), paused = fade(box(''));
        const pausing = animationsEnd(paused.effect.target, 5);
        paused.pause();
        check('an endless animation is not waited on, and a paused one never tells its end: false, not a hang',
          [await animationsEnd(spin), await pausing, paused.playState], [true, false, 'paused']);
      }
    } catch (e) {
      OUT.error = String(e && e.stack || e);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
