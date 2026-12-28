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
        // w128u3: a frame narrowed across a media query hears its change only in a frame Chrome draws,
        // which no timer gives. Left alone it is told only if one came, as its own (unshimmed)
        // requestAnimationFrame says: Chrome draws on real time, so whether one comes is not the
        // page's to say (w129b). frameDrawn() then holds virtual time still till Chrome draws one, and
        // the change is told by the time it returns, a frame come before it or not.
        const f = document.createElement('iframe');
        f.style.cssText = 'position:fixed;left:0;top:0;border:0;width:1000px;height:100px';
        document.body.appendChild(f);
        await sleep(100);
        const w = f.contentWindow, mq = w.matchMedia('(max-width: 899.98px)'), told = [];
        let frames = 0;
        mq.addEventListener('change', () => told.push(mq.matches));
        f.style.width = '820px';
        w.requestAnimationFrame(() => { frames++; });
        await sleep(2000);
        const alone = [w.innerWidth, mq.matches, !told.length || frames > 0];
        await frameDrawn();
        check('a frame narrowed across a media query is told its change only in a frame Chrome draws; frameDrawn() draws one, and it is told',
          [alone, told], [[820, true, true], [true]]);
        f.remove();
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
      { // w123c: a ResizeObserver hears a size to the fraction, as Chrome's contentRect has it (a 64th
        // of a pixel), not offsetWidth's whole one: a box narrowed by 0.25px within one whole pixel
        // (100.25 to 100, offsetWidth 100 both) is told, as a row a fit must cut anew is
        const el = box(''), told = [];
        el.style.cssText = 'width: 100.25px; height: 10px; padding: 0 3px; border: 1px solid; box-sizing: content-box';
        const ro = new ResizeObserver(es => { for (const e of es) told.push(e.contentRect.width); });
        ro.observe(el);
        await sleep(100);
        const first = told.length, wide = el.offsetWidth;
        el.style.width = '100px';
        await sleep(100);
        ro.disconnect();
        check('w123c: a ResizeObserver tells a box narrowed by 0.25px within one whole pixel, its content width to the fraction',
          [first, told.slice(first), wide === el.offsetWidth, told[0]], [1, [100], true, 100.25]);
      }
      { // w123c: each observer is told of the box it asked for, as in Chrome: its padding grown by 0.25px
        // (the border box 108 to 108.25, the content box 100 both) tells one observing the border box
        // (observe(el, {box: 'border-box'}), as wordclip does), not one observing the content box (the
        // default); its width narrowed tells both
        const el = box(''), byContent = [], byBorder = [];
        el.style.cssText = 'width: 100px; height: 10px; padding: 0 3px; border: 1px solid; box-sizing: content-box';
        const rc = new ResizeObserver(es => { for (const e of es) byContent.push(e.contentBoxSize[0].inlineSize); });
        const rb = new ResizeObserver(es => { for (const e of es) byBorder.push(e.borderBoxSize[0].inlineSize); });
        rc.observe(el);
        rb.observe(el, { box: 'border-box' });
        await sleep(100);
        const first = [[...byContent], [...byBorder]];
        el.style.paddingLeft = '3.25px';
        await sleep(100);
        const padded = [byContent.slice(1), byBorder.slice(1)];
        el.style.width = '99px';
        await sleep(100);
        rc.disconnect();
        rb.disconnect();
        check('w123c: a box\'s padding grown by 0.25px tells the observer of its border box, not the one of its content box',
          [first, padded], [[[100], [108]], [[], [108.25]]]);
        check('w123c: its width narrowed tells both, each its own box\'s width',
          [byContent.slice(1), byBorder.slice(2)], [[99], [107.25]]);
      }
      { // w123c2: a box no longer laid out is told 0×0 at 0,0, as Chrome tells it, though its computed width
        // is still the one set on it: one gone display: none, one moved into a wrapper that is
        const own = box(''), moved = box(''), told = [];
        own.style.cssText = 'width: 100px; height: 10px; padding: 0 3px; border: 1px solid';
        moved.style.cssText = 'width: 50.5px; height: 5px';
        const at = e => `${e.contentRect.x},${e.contentRect.y},${e.contentRect.width}x${e.contentRect.height}|${e.borderBoxSize[0].inlineSize}x${e.borderBoxSize[0].blockSize}`;
        const ro = new ResizeObserver(es => { for (const e of es) told.push(`${e.target === own ? 'own' : 'moved'} ${at(e)}`); });
        ro.observe(own);
        ro.observe(moved);
        await sleep(100);
        const first = told.splice(0);
        own.style.display = 'none';
        await sleep(100);
        const gone = told.splice(0);
        const wrap = document.createElement('div');
        wrap.style.display = 'none';
        moved.replaceWith(wrap);
        wrap.append(moved);
        await sleep(100);
        const inWrap = told.splice(0);
        ro.disconnect();
        check('w123c2: a box with a set width gone display: none is told 0×0 at 0,0',
          [first, gone, getComputedStyle(own).width], [['own 3,0,100x10|108x12', 'moved 0,0,50.5x5|50.5x5'], ['own 0,0,0x0|0x0'], '100px']);
        check('w123c2: a box moved into a display: none wrapper is told 0×0 at 0,0',
          [inWrap, getComputedStyle(moved).width], [['moved 0,0,0x0|0x0'], '50.5px']);
      }
      {
        // w127l: a focus moved changes a size by style alone (a short-docked composer's pickers' row
        // shows on :focus-within), with no DOM change and, past the load, no frame of Chrome's to tell it
        const wrap = document.createElement('div'), input = document.createElement('input'), grows = document.createElement('div');
        document.head.insertAdjacentHTML('beforeend', '<style>.w127l-grows { height: 10px; } .w127l:focus-within .w127l-grows { height: 30px; }</style>');
        wrap.className = 'w127l'; grows.className = 'w127l-grows';
        wrap.append(input, grows);
        document.body.append(wrap);
        const told = [], ro = new ResizeObserver(es => { for (const e of es) told.push(e.contentRect.height); });
        ro.observe(grows);
        await sleep(100);
        const first = told.splice(0);
        input.focus();
        await sleep(100);
        const focused = told.splice(0);
        input.blur();
        await sleep(100);
        const blurred = told.splice(0);
        ro.disconnect();
        wrap.remove();
        check('w127l: a focus moved in and out tells the observer of the sizes it changed by style alone', [first, focused, blurred], [[10], [30], [10]]);
      }
    } catch (e) {
      OUT.error = String(e && e.stack || e);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
