'use strict';
// headframes.js: the guard of pkflash's ruling, a pane's head and tabs are fitted (CB.pane.tabsFit)
// before the frame that draws them is painted, never a frame later. HEADFRAMES.sweep(host, opts) sets
// a width at a time, from opts.from to opts.to by opts.step (opts.size(w) sets it, else host's own
// width), and reads each as it was painted: at the start of the frame after its paint, in a
// requestAnimationFrame callback, which runs before that frame's own ResizeObserver (J1).
// Its bad are the widths painted with a word cut a fit takes away, "300: Staging copy e1 | Ready":
// each part a head's key, chip or state word, or a tab, whose words passed its content box by any part
// of a pixel as painted, and do not once the pane is fitted there and then (CB.pane.fitTabs). Its
// whole are the widths whose head, once fitted, still shows a part cut (w118b: down to 160px every
// part of a head is whole or gone). What no fit can make whole of a row of tabs (Plan's three, under
// about 190px) is the tabs' own limit, not a frame painted before its fit.
(() => {
  const HEAD = '.tp-head .pa-keyt, .tp-head .tp-key, .tp-head .tp-chip, .tp-head .tp-status', PARTS = `${HEAD}, .tp-tab`;
  const shown = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  function cut(host, parts = PARTS) {
    const range = document.createRange();
    return [...host.querySelectorAll(parts)].filter(shown).filter(e => {
      const b = e.getBoundingClientRect(), st = getComputedStyle(e);
      range.selectNodeContents(e);
      return range.getBoundingClientRect().right > b.right - parseFloat(st.borderRightWidth) - parseFloat(st.paddingRight) + 0.01;
    }).map(e => e.textContent.trim());
  }
  // Each width is judged in the frame that painted it. Chrome renders a frame of a busy page only every
  // other requestAnimationFrame now and then (a loop that only sets a width a frame is told of 30 of
  // 60): a frame it did not render was never painted, and its ResizeObservers are not told of the
  // width (a rendering of a box whose size changed always tells them, before its paint). So a
  // ResizeObserver of the sweep's own, on host, says which width was painted: the sweep waits on a
  // width, a frame at a time, until it is told of host's box as laid out, then judges it. A width
  // whose box is the one it was told of last (under host's least width) was painted as it stands. A
  // width not painted in 3 frames is skipped, and counted, so a skip is bounded, never a hiding place.
  // It resolves to { bad, whole, widths, waits, skipped }: the widths judged, the frames waited for a
  // paint.
  function sweep(host, { from, to, step, size = w => { host.style.width = `${w}px`; } }) {
    const bad = [], whole = [];
    let w = from, drawn = null, told = null, widths = 0, waits = 0, skipped = 0, waited = 0;
    const sentinel = new ResizeObserver(es => { told = es[es.length - 1].borderBoxSize[0].inlineSize; });
    sentinel.observe(host);
    return new Promise(done => {
      const frame = () => {
        if (drawn != null) {
          const painted = told != null && Math.abs(host.getBoundingClientRect().width - told) < 0.01;
          if (!painted && waited < 3) { waited += 1; waits += 1; requestAnimationFrame(frame); return; }
          if (painted) {
            widths += 1;
            const shown = cut(host);
            CB.pane.fitTabs(host);
            const fitted = cut(host), lag = shown.filter(t => !fitted.includes(t)), stay = cut(host, HEAD);
            if (stay.length) whole.push(`${drawn.toFixed(1)}: ${stay.join(' | ')}`);
            if (lag.length) bad.push(`${drawn.toFixed(1)}: ${lag.join(' | ')}`);
          } else { skipped += 1; CB.pane.fitTabs(host); }
        }
        waited = 0;
        if (step > 0 ? w > to + 1e-9 : w < to - 1e-9) { sentinel.disconnect(); done({ bad, whole, widths, waits, skipped }); return; }
        size(w);
        drawn = w;
        w += step;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  }
  // cost checks that a pane's body costs no fit (pkflash: only its heads and rows of tabs are watched):
  // every word of its body changed in place and every row of it drawn again, at once, runs none; a
  // head's words changed in place run one. Each change is put back as it is made, so what the pane
  // shows is as it was; the fits are counted as the observers' microtask ends (await), before any
  // task or frame could draw the pane again.
  async function cost(check, host, label) {
    const HEADS = '.tp-head, .tp-tabs', texts = [];
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.data.trim()) texts.push(n);
    const body = texts.filter(n => !n.parentElement.closest(HEADS)), head = texts.filter(n => n.parentElement.closest(HEADS));
    const tick = ns => { for (const n of ns) { const was = n.data; n.data = `${was} 1`; n.data = was; } };
    const fits = () => (CB.pane.fits ? CB.pane.fits() : NaN);
    let f = fits();
    tick(body);
    for (const e of new Set(body.map(n => n.parentElement))) e.append(document.createElement('i')), e.lastChild.remove();
    await null;
    const bodyFits = fits() - f;
    f = fits();
    tick(head.slice(0, 1));
    await null;
    check(`${label}: its body's words and rows changed (${body.length > 0 ? 'some' : 'none'}) run no fit; a head's words changed in place run one`,
      [body.length > 0, bodyFits, fits() - f], [true, 0, 1]);
    // the fit's own marks (data-gone, data-bare: w118b's observer watches them) never run a fit: idle
    // frames at a width where the head gave way run none; a redraw that takes the marks off (a head
    // patched in place) runs one, which puts them back, and idle frames after it none again
    const was = host.style.cssText, r = host.getBoundingClientRect();
    const frames = n => new Promise(res => { const go = () => (--n > 0 ? requestAnimationFrame(go) : res()); requestAnimationFrame(go); });
    const marks = () => [...host.querySelectorAll('.tp-head [data-gone], .tp-head [data-bare]')];
    const headed = [...host.querySelectorAll('.tp-head')].some(h => h.getClientRects().length);
    let at = 0;
    for (const w of [180, 160]) {
      at = w;
      host.style.cssText = `${was};position:fixed;left:0;top:${r.top}px;z-index:5;width:${w}px;height:${r.height}px`;
      await frames(4);
      if (marks().length) break;
    }
    const gone = marks().length;
    f = fits();
    await frames(10);
    const idle = fits() - f;
    f = fits();
    for (const e of marks()) e.removeAttribute(e.hasAttribute('data-gone') ? 'data-gone' : 'data-bare');
    await null;
    const taken = fits() - f, back = marks().length;
    f = fits();
    await frames(10);
    const after = fits() - f;
    host.style.cssText = was;
    await frames(2);
    // a pane with no head of its own (Comments: its tabs only) has no marks: its idle frames run none
    if (!headed) check(`${label}: no head of its own, so no fit's marks: 10 idle frames at ${at}px run no fit`, [gone, idle, after], [0, 0, 0]);
    else check(`${label}: its fit's own marks run no fit: at ${at}px, ${gone} parts given way, 10 idle frames run none; the marks taken off by a redraw run one, which puts them back; 10 idle frames after, none`,
      [gone > 0, idle, taken, back, after], [true, 0, 1, gone, 0]);
  }
  // run sweeps host, a pane, down from 420 to 160px and back up a whole pixel a frame (a window or a
  // splitter moves a pane by whole pixels; Chrome's ResizeObserver does not tell every change of a
  // fraction of one), fixed where it is laid out so that its width is the one set, and checks that no
  // frame showed a cut word in its head or tabs a fit takes away; host is then put back, two frames drawn
  async function run(check, host, label, { from = 420, to = 160, step = 1 } = {}) {
    await cost(check, host, label);
    const was = host.style.cssText, r = host.getBoundingClientRect();
    const size = w => { host.style.cssText = `${was};position:fixed;left:0;top:${r.top}px;z-index:5;width:${w}px;height:${r.height}px`; };
    const down = await sweep(host, { from, to, step: -step, size }), up = await sweep(host, { from: to, to: from, step, size });
    const bad = [...down.bad, ...up.bad], whole = [...down.whole, ...up.whole], widths = down.widths + up.widths, waits = down.waits + up.waits, skipped = down.skipped + up.skipped;
    // put back as it was, with no window resize (a page's layout pass would put its kept widths back)
    host.style.cssText = was;
    await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
    // the label is the run's log of its widths judged, frames waited and widths skipped; a skip of
    // more than 1% of the widths fails
    const all = widths + skipped;
    check(`${label}: from ${from} to ${to}px and back in ${step}px steps, every width judged as painted with its head and tabs fitted (no word cut); ${widths} of ${all} widths judged, ${skipped} skipped, ${waits} frames waited for a paint`,
      [bad.length ? [bad.length, bad.slice(0, 3)] : [], skipped * 100 > all ? `${skipped} of ${all} widths skipped, over 1%` : 'at most 1% skipped'], [[], 'at most 1% skipped']);
    check(`${label}: from ${from} to ${to}px and back, once fitted every part of its head whole or gone, at every width (w118b)`,
      whole.length ? [whole.length, whole.slice(0, 3)] : [], []);
  }
  window.HEADFRAMES = { HEAD, sweep, cut, cost, run };
})();
