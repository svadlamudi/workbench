'use strict';
// motioncases.js: the browser test of the motion helper (motion.js), run in motion.html. The run
// forces reduced motion, so each case turns the helper's own reading off (CB.motion.reduced(false))
// for what it measures, and checks the same call makes no animation with it on. It writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 5000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const $1 = s => document.querySelector(s);
  const M = () => CB.motion;
  const timing = a => Math.round(a.effect.getTiming().duration);
  const props = a => Object.keys(a.effect.getKeyframes()[0]).filter(k => !['offset', 'easing', 'composite', 'computedOffset', 'boxSizing', 'overflow'].includes(k)).sort();
  // settle ends every running animation, as its time running out would: the run's virtual clock
  // draws no frames, so a document timeline does not move on its own
  const settle = () => { for (const a of document.getAnimations()) a.finish(); return sleep(30); };
  const rowsOf = (el, keys) => { el.innerHTML = keys.map(k => `<div data-k="${k}">${k}</div>`).join(''); };
  const keyOf = c => c.dataset.k || '';

  addEventListener('DOMContentLoaded', async () => {
    try {
      check('the run asks for reduced motion, and the tokens read 0ms under it; the helper keeps the tokens\' own speeds to fall back on',
        [matchMedia('(prefers-reduced-motion: reduce)').matches, getComputedStyle(document.documentElement).getPropertyValue('--motion-size').trim(), M().reduced(), M().speed('size'), M().speed('fast'), M().speed('fade'), M().speed('page')],
        [true, '0ms', true, 170, 120, 100, 220]);

      // ---- resize
      const chip = $1('#chip');
      M().reduced(false);
      const first = M().resize(chip, () => { chip.textContent = 'a little longer'; });
      check('resize on a box\'s first paint only changes it', [first.length, chip.textContent, chip.getAnimations().length, chip.hasAttribute('data-mo')], [0, 'a little longer', 0, true]);
      const w0 = chip.getBoundingClientRect().width;
      const grow = M().resize(chip, () => { chip.textContent = 'a good deal longer than it was before'; });
      const w1 = grow.length ? grow[0].effect.getKeyframes()[1].width : '';
      check('resize after it: the words are there at once, one animation eases the width only, from the old to the new, over --motion-size',
        [chip.textContent, grow.length, grow.map(props), grow.map(timing), grow.length && Math.abs(parseFloat(grow[0].effect.getKeyframes()[0].width) - w0) < 0.5, w1 === chip.getBoundingClientRect().width + 'px' || grow[0].playState === 'running'],
        ['a good deal longer than it was before', 1, [['width']], [170], true, true]);
      const again = M().resize(chip, () => { chip.textContent = 'short'; });
      check('a new call cancels the running one and starts from where the box is', [grow[0].playState, again.length, chip.getAnimations().length], ['idle', 1, 1]);
      await settle();
      check('when it ends nothing is left on the box: no animation, no inline size', [chip.getAnimations().length, chip.style.width, chip.style.height], [0, '', '']);
      const also = M().resize(chip, () => { chip.textContent = 'shorter or longer'; chip.style.marginLeft = '30px'; }, { also: ['marginLeft'] });
      check('opts.also eases more numbers with the size (the header chip\'s lead)', also.map(props), [['marginLeft', 'width']]);
      await settle();
      chip.style.marginLeft = '';
      const fresh = document.createElement('span');
      fresh.className = 'chip';
      fresh.textContent = 'drawn anew';
      chip.after(fresh);
      const from = M().resize(fresh, null, { from: { w: 40, h: chip.getBoundingClientRect().height } });
      check('opts.from eases a box drawn anew from the old one\'s look', [from.length, from.length && from[0].effect.getKeyframes()[0].width], [1, '40px']);
      await settle();
      fresh.remove();

      // ---- text and count
      const box = $1('#box'), words = $1('#words');
      M().text(words, 'two', { box });
      check('text on its first paint only sets the words', [words.textContent, box.getAnimations().length + words.getAnimations().length], ['two', 0]);
      const t = M().text(words, 'three words now', { box });
      check('text: the words are set at once, the box eases its width over --motion-size and the words fade in from 0.35 over --motion-fade',
        [words.textContent, box.getAnimations().map(timing), words.getAnimations().map(timing), words.getAnimations()[0] && words.getAnimations()[0].effect.getKeyframes()[0].opacity, t.length],
        ['three words now', [170], [100], '0.35', 2]);
      check('text with the same words does nothing', M().text(words, 'three words now', { box }).length, 0);
      await settle();
      const num = $1('#num');
      M().count(num, 8);
      const c = M().count(num, 9);
      check('count: tabular figures, the number at once, a fade and no resize', [num.textContent, num.classList.contains('mo-n'), getComputedStyle(num).fontVariantNumeric, c.map(props), c.map(timing)], ['9', true, 'tabular-nums', [['opacity']], [100]]);
      await settle();

      // ---- enter and leave
      const host = $1('#host');
      const el = document.createElement('div');
      el.textContent = 'a row that comes';
      host.append(el);
      const e = M().enter(el);
      check('enter: fades and moves 4px in over --motion-fast (on translate, which adds to a box\'s own transform) while its height grows over --motion-size; it is in the page at once',
        [el.isConnected, e.map(timing), e[0].effect.getKeyframes()[0].translate, e.map(props)], [true, [120, 170], '0px -4px', [['opacity', 'translate'], ['height']]]);
      check('enter for a toast: 6px from below, no height', M().enter(el, { dy: 6, grow: false }).map(a => a.effect.getKeyframes()[0].translate), ['0px 6px']);
      await settle();
      let left = 0;
      const l = M().leave(el, () => { left++; });
      check('leave: it stays as a ghost no one can click or read while it fades and closes', [el.isConnected, el.inert, el.getAttribute('aria-hidden'), l.map(timing), left], [true, true, 'true', [120, 170], 0]);
      await settle();
      check('then it goes and done runs once', [el.isConnected, left], [false, 1]);
      // no frame to finish it (a hidden tab draws none, nor does this runner's virtual time): the ghost
      // stands its time, then goes all the same; its animations held, so no frame can end them first
      const unseen = document.createElement('div');
      unseen.textContent = 'a row that goes unseen';
      host.append(unseen);
      let lateDone = 0;
      M().leave(unseen, () => { lateDone++; }).forEach(a => a.pause());
      await sleep(120);
      const stood = [unseen.isConnected, lateDone];
      await sleep(150);
      check('leave with no frame to finish it: the ghost stands its time (--motion-size), then goes and done runs once',
        [stood, unseen.isConnected, lateDone], [[true, 0], false, 1]);

      // ---- dismiss: an overlay the app looks up goes at once; a still copy of it fades where it was
      const dlg = document.createElement('div');
      dlg.className = 'modal mo-test-dlg';
      dlg.id = 'moDlg';
      dlg.innerHTML = '<input id="moDlgIn" value="typed"><div class="mo-test-row">a row</div>';
      Object.assign(dlg.style, { position: 'fixed', left: '50%', top: '40px', transform: 'translateX(-50%)', width: '300px', height: '120px', background: 'rgb(37, 37, 37)', zIndex: '46' });
      document.body.append(dlg);
      const at = dlg.getBoundingClientRect();
      const d = M().dismiss(dlg);
      dlg.remove();
      const copy = document.querySelector('.mo-copy');
      const cr = copy && copy.getBoundingClientRect();
      check('dismiss: a copy stays where the overlay was, the same size and paint, inert and hidden from readers, fading and rising 6px over --motion-fast',
        [!!copy, cr && [Math.round(cr.left - at.left), Math.round(cr.top - at.top), Math.round(cr.width), Math.round(cr.height)], copy && getComputedStyle(copy).backgroundColor, copy && copy.inert, copy && copy.getAttribute('aria-hidden'), d.map(timing), d.map(props), d[0] && d[0].effect.getKeyframes()[1].translate],
        [true, [0, 0, 300, 120], 'rgb(37, 37, 37)', true, 'true', [120], [['opacity', 'translate']], '0px -6px']);
      check('the app finds no dialog open and no id twice while the copy fades: it has no modal class and no ids',
        [!!document.querySelector('.modal'), !!document.getElementById('moDlg'), !!document.getElementById('moDlgIn'), copy && copy.querySelector('input').value], [false, false, false, 'typed']);
      await settle();
      check('then the copy goes', !!document.querySelector('.mo-copy'), false);
      const unseenDlg = document.createElement('div');
      unseenDlg.className = 'modal mo-test-dlg';
      Object.assign(unseenDlg.style, { position: 'fixed', left: '40px', top: '40px', width: '200px', height: '80px', background: 'rgb(37, 37, 37)', zIndex: '46' });
      document.body.append(unseenDlg);
      M().dismiss(unseenDlg).forEach(a => a.pause());
      unseenDlg.remove();
      await sleep(100);
      const copyStood = !!document.querySelector('.mo-copy');
      await sleep(100);
      check('a copy with no frame to finish it stands its time (--motion-fast), then goes all the same', [copyStood, !!document.querySelector('.mo-copy')], [true, false]);
      const hiddenOne = document.createElement('div');
      hiddenOne.className = 'modal hidden';
      hiddenOne.style.display = 'none';
      document.body.append(hiddenOne);
      check('dismiss of an overlay not shown makes nothing', [M().dismiss(hiddenOne).length, !!document.querySelector('.mo-copy')], [0, false]);
      hiddenOne.remove();

      // ---- list
      const rows = $1('#rows');
      M().list(rows, () => rowsOf(rows, ['a', 'b', 'c', 'd']), keyOf);
      check('list on its first paint only draws', [rows.textContent, document.getAnimations().length], ['abcd', 0]);
      const li = M().list(rows, () => rowsOf(rows, ['c', 'a', 'b', 'e']), keyOf);
      const ghost = rows.querySelector('.mo-ghost');
      check('list: the new order is drawn at once; kept rows move from their old places, the new one comes in, the gone one leaves as a ghost',
        [[...rows.children].filter(r => !r.classList.contains('mo-ghost')).map(keyOf).join(''), rows.querySelector('[data-k="c"]').getAnimations().map(a => a.effect.getKeyframes()[0].transform), rows.querySelector('[data-k="e"]').getAnimations().length, !!ghost && ghost.inert, !!ghost && ghost.textContent, li.length > 0],
        ['cabe', ['translate(0px, 40px)'], 1, true, 'd', true]);
      await settle();
      check('the ghost goes, and the container is as it was', [!!rows.querySelector('.mo-ghost'), rows.style.position], [false, '']);
      const many = $1('#many');
      M().list(many, () => rowsOf(many, Array.from({ length: 61 }, (_, i) => 'k' + i)), keyOf);
      const big = M().list(many, () => rowsOf(many, Array.from({ length: 61 }, (_, i) => 'k' + (60 - i))), keyOf);
      check('a list of more than 60 children changes at once', [big.length, many.firstElementChild.dataset.k], [0, 'k60']);

      // ---- move: boxes keyed across containers slide from their old screen place to their new one
      const lanes = $1('#lanes'), lane = i => lanes.children[i], card = k => lanes.querySelector(`[data-k="${k}"]`);
      const deal = (l0, l1) => { lane(0).innerHTML = l0.map(k => `<div class="card" data-k="${k}">${k}</div>`).join(''); lane(1).innerHTML = l1.map(k => `<div class="card" data-k="${k}">${k}</div>`).join(''); };
      M().move(lanes, () => deal(['a', 'b', 'c'], ['d']), keyOf, { selector: '.card' });
      check('move on its first paint only draws', [lanes.textContent, document.getAnimations().length], ['abcd', 0]);
      const mv = M().move(lanes, () => deal(['a', 'c'], ['b', 'd']), keyOf, { selector: '.card' });
      const tr = k => card(k).getAnimations().map(x => x.effect.getKeyframes()[0].translate);
      check('move: the card drawn anew in another lane slides from its old place (translate, over --motion-size); the one under it closes up; the unmoved stay still',
        [card('b').parentElement === lane(1), tr('b'), tr('c'), tr('a'), mv.map(timing)],
        [true, ['-120px 20px'], ['0px 20px'], [], [170, 170, 170]]); // the lanes are 100px wide, 20px apart; a card is 20px tall
      await settle();
      const kept = card('a');
      M().move(lanes, () => lane(1).prepend(kept), keyOf, { selector: '.card' });
      check('move follows the same node reparented, and its new neighbours make room', [kept.parentElement === lane(1), kept.getAnimations().length, card('b').getAnimations().length, card('d').getAnimations().length], [true, 1, 1, 1]);
      await settle();
      M().move(lanes, () => deal(['c'], ['a', 'b']), keyOf, { selector: '.card' });
      check('a gone card leaves as a ghost in the lane it was in', [!!lane(1).querySelector('.mo-ghost[data-k="d"]'), !lanes.querySelector('[data-k="d"]:not(.mo-ghost)')], [true, true]);
      await settle();
      check('the ghost goes', !!lanes.querySelector('.mo-ghost'), false);

      // ---- a whole redraw mid-way (a page that draws by markup, twice for one click): the entry goes
      // on, on the box drawn anew, and the leaving ghost moves to its lane drawn anew
      const redeal = (l0, l1) => { lanes.innerHTML = [l0, l1].map((l, i) => `<div class="lane" data-i="${i}" style="width: 100px">${l.map(k => `<div class="card" data-k="${k}">${k}</div>`).join('')}</div>`).join(''); };
      const place = old => lanes.querySelector(`.lane[data-i="${old.dataset.i}"]`);
      redeal(['a', 'b'], ['c']);
      M().move(lanes, () => redeal(['a'], ['c', 'e']), keyOf, { selector: '.card', place });
      const entering = card('e').getAnimations()[0];
      M().move(lanes, () => redeal(['a'], ['c', 'e']), keyOf, { selector: '.card', place });
      check('a redraw of the same drawing mid-way: the card coming in carries its entry on, the gone one\'s ghost moves to its lane drawn anew',
        [!!entering && card('e').getAnimations().includes(entering), entering && entering.playState, !!lanes.querySelector('.lane[data-i="0"] > .mo-ghost[data-k="b"]')], [true, 'running', true]);
      await settle();

      const rowsC = $1('#rows');
      M().list(rowsC, () => rowsOf(rowsC, ['p']), keyOf);
      M().list(rowsC, () => rowsOf(rowsC, ['p', 'q']), keyOf);
      const qIn = rowsC.querySelector('[data-k="q"]').getAnimations()[0];
      M().list(rowsC, () => rowsOf(rowsC, ['p', 'q']), keyOf);
      const qNow = rowsC.querySelector('[data-k="q"]');
      check('list: a row drawn anew in the middle of its entry carries the entry on, and its entry\'s own offset is no move', [!!qIn && qNow.getAnimations().includes(qIn), qNow.getAnimations().length], [true, 1]);
      await settle();

      // ---- tint, a pop's scale, a number drawn anew, markup
      const ring = document.createElement('span');
      ring.style.cssText = 'display: inline-block; width: 10px; height: 10px; border: 2px solid rgb(255, 0, 0)';
      host.append(ring);
      const unchanged = M().tint(ring, { borderColor: 'rgb(255, 0, 0)' });
      const tinted = M().tint(ring, { borderColor: 'rgb(0, 0, 255)' });
      check('tint eases a colour from the one a box had to its own over --motion-fast; nothing when it is the same',
        [unchanged.length, tinted.map(timing), tinted[0] && tinted[0].effect.getKeyframes()[0].borderColor], [0, [120], 'rgb(0, 0, 255)']);
      const jobLine = document.createElement('div');
      jobLine.textContent = 'Merging 1 of 1';
      host.append(jobLine);
      const spots = M().spot(jobLine);
      check('spot, the arrival cue, holds the selection fill a moment and eases back to the box\'s own over seven page beats',
        [spots.map(timing), spots.map(a => a.id), spots[0] && spots[0].effect.getKeyframes().map(k => [k.computedOffset, k.backgroundColor])],
        [[1540], ['mo-spot'], [[0, 'rgb(64, 64, 64)'], [0.35, 'rgb(64, 64, 64)'], [1, 'rgba(0, 0, 0, 0)']]]);
      const lineAnew = document.createElement('div');
      jobLine.replaceWith(lineAnew);
      M().carry(jobLine, lineAnew);
      check('the line drawn anew in its place takes the cue on', [lineAnew.getAnimations().includes(spots[0]), jobLine.getAnimations().length], [true, 0]);
      const pop = document.createElement('b');
      host.append(pop);
      const popped = M().enter(pop, { grow: false, dy: 0, scale: 0.6 });
      check('enter with a scale pops in from it', popped.map(a => [String(a.effect.getKeyframes()[0].scale), String(a.effect.getKeyframes()[1].scale)]), [['0.6', '1']]);
      const drawnAnew = document.createElement('b');
      drawnAnew.textContent = '3';
      host.append(drawnAnew);
      const counted = M().count(drawnAnew, '3', { was: '2' }), sameN = M().count(drawnAnew, '3', { was: '3' });
      check('count with was: a number drawn anew changes from the one it had (no first paint); the same number is no change', [counted.map(timing), sameN.length, drawnAnew.textContent], [[100], 0, '3']);
      const marks = document.createElement('span');
      host.append(marks);
      M().text(marks, '<i>a</i> b', { box: null, html: true });
      const sameHTML = M().text(marks, '<i>a</i> b', { box: null, html: true }), newHTML = M().text(marks, '<i>a</i> c', { box: null, html: true });
      check('text with html sets markup and cross-fades it; the same markup again is no change', [sameHTML.length, newHTML.map(timing), marks.innerHTML], [0, [100], '<i>a</i> c']);
      M().reduced(true);
      check('under reduced motion tint makes nothing', M().tint(ring, { borderColor: 'rgb(0, 255, 0)' }).length, 0);
      check('under reduced motion spot makes nothing', M().spot(lineAnew).length, 0);
      M().reduced(false);
      await settle();
      for (const el of [ring, lineAnew, pop, drawnAnew, marks]) el.remove();

      // ---- a box changed under reduced motion is seen: turned on later, its next change animates
      const late = document.createElement('span');
      late.className = 'chip';
      late.textContent = 'first';
      host.append(late);
      M().reduced(true);
      M().text(late, 'changed while reduced');
      M().reduced(false);
      const lateA = M().text(late, 'and now motion is on');
      check('a box changed under reduced motion is marked seen, so its next change with motion on is no first paint', [late.hasAttribute('data-mo'), lateA.length > 0], [true, true]);
      await settle();
      late.remove();

      // ---- reduced motion: no Web Animation at all
      await settle();
      M().reduced(null);
      const none = [
        M().resize(chip, () => { chip.textContent = 'reduced'; }),
        M().text(words, 'still set', { box }),
        M().count(num, 10),
        M().list(rows, () => rowsOf(rows, ['e', 'b']), keyOf),
      ];
      const el2 = document.createElement('div');
      host.append(el2);
      none.push(M().enter(el2));
      let gone2 = 0;
      none.push(M().leave(el2, () => { gone2++; }));
      const dlg2 = document.createElement('div');
      dlg2.className = 'modal';
      dlg2.textContent = 'a dialog';
      document.body.append(dlg2);
      none.push(M().dismiss(dlg2));
      dlg2.remove();
      check('under reduced motion every call only changes the DOM: no animation is made, a leaving box goes at once, a closing overlay leaves no copy',
        [none.map(a => a.length), document.getAnimations().length, chip.textContent, words.textContent, num.textContent, rows.textContent, el2.isConnected, gone2, !!document.querySelector('.mo-copy')],
        [[0, 0, 0, 0, 0, 0, 0], 0, 'reduced', 'still set', '10', 'eb', false, 1, false]);

      // ---- the tokens are read once for the page's look (perf r19)
      {
        const root = document.documentElement, gcs = window.getComputedStyle;
        let reads = 0;
        window.getComputedStyle = function (el, ...rest) { if (el === root) reads++; return gcs.call(this, el, ...rest); };
        const readsOf = fn => { const n = reads; fn(); return reads - n; };
        try {
          M().speed('size');
          const again = readsOf(() => { for (const k of ['size', 'fast', 'fade', 'page', 'size']) M().speed(k); });
          const styled = readsOf(() => root.style.setProperty('--motion-size', '300ms')) + readsOf(() => M().speed('size')), sized = M().speed('size');
          const themed = readsOf(() => { root.dataset.theme = 'motion-test'; M().speed('size'); M().speed('fast'); });
          const classed = readsOf(() => { root.classList.add('motion-test'); M().speed('size'); });
          root.style.removeProperty('--motion-size');
          const back = M().speed('size');
          check('the --motion-* tokens are read once while <html> keeps its look: five speeds read its style no more; a change of its style (the text size\'s, a token set on it), its theme or its classes reads them again, once, and the new value counts (perf r19)',
            [again, styled, sized, themed, classed, back], [0, 1, 300, 1, 1, 170]);
        } finally {
          window.getComputedStyle = gcs;
          delete root.dataset.theme;
          root.classList.remove('motion-test');
          root.style.removeProperty('--motion-size');
        }
      }
      check('no errors', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
