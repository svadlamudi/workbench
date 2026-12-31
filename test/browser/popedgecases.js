'use strict';
// popedgecases.js: W133b, the popover (CB.shell.pop) near the window's edges, run in popedge.html
// (index.html on overviewstub.js). At its own width (1280) it reads each tooltip's own width, #pop put at
// the window's corner by this page, then frames itself at 412 and 360 (FRAMES) and takes their findings. On
// live-w132 a tooltip was measured where the last one had been put, and only then moved inside the window:
// after a tooltip at the right edge, the next one had the few pixels left of the window there, one word a
// line (Pull in's "Every repo is already up to date: nothing to pull in", 300px of its own, was 67px wide
// at the right edge), and at 360 a tooltip at its full 360px ran 4px past the window. Each frame holds, for
// a tooltip resting on a control at the right edge, the left edge, the foot's corners and middle and
// mid-window, each right after a short tooltip at the right edge: its width is its own (the window's less
// 8px where that is less) and it lies inside the window, 4px clear of each side, clear of its control; and
// the same for the rail's, the strips', the status bar's and a pane head's popovers (CB.shell.pop.show with
// a side), by a control at each edge. W133e: on live-w132 with W133b, a popover beside its control with no
// room on its side was pushed back over the control (the rail's at the right edge, the right strip's at the
// left, a long one beside a control mid-window at 360); now it goes to the other side, else above or below
// it. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'ok'); return false; } await sleep(30); } return true; }
  const q = new URLSearchParams(location.search), framed = window.parent !== window;
  const FRAMES = [[412, 900], [360, 800]];
  // TIPS are the tooltips looked at: Pull in's when every repo is up to date (one line, under 352px
  // wide) and one that wraps at the popover's most (360px)
  const TIPS = {
    short: 'Every repo is already up to date: nothing to pull in',
    long: 'Pull in latest main for every repo of the workspace: each one is fetched first, then rebased or merged as its card says, and a repo with uncommitted files is left as it is',
  };
  const PRIME = 'Pull in';
  const pop = () => document.getElementById('pop');
  const shown = () => !pop().classList.contains('hidden');
  const box = el => el.getBoundingClientRect();
  const r1 = n => Math.round(n * 10) / 10;

  // own is each tooltip's own width: #pop put at the window's corner by this page, with the whole
  // window's room, its words as the popover shows them
  function own() {
    const p = pop(), was = { html: p.innerHTML, cls: p.className, left: p.style.left, top: p.style.top };
    p.className = '';
    p.style.left = p.style.top = '0px';
    const w = {};
    for (const [k, t] of Object.entries(TIPS)) { p.innerHTML = tiputil.tipHTML(t); w[k] = box(p).width; }
    p.innerHTML = was.html; p.className = was.cls; p.style.left = was.left; p.style.top = was.top;
    return w;
  }

  // ANCHORS are the controls a tooltip rests on: [name, its place]
  const ANCHORS = [
    ['the right edge', 'right:2px;top:300px'],
    ['the left edge', 'left:2px;top:300px'],
    ["the foot's right corner", 'right:2px;bottom:2px'],
    ["the foot's left corner", 'left:2px;bottom:2px'],
    ["the foot's middle", 'left:calc(50% - 20px);bottom:2px'],
    ['mid-window', 'left:calc(50% - 20px);top:calc(50% - 12px)'],
  ];
  const PLACES = Object.fromEntries([...ANCHORS, ['the top edge', 'left:calc(50% - 20px);top:2px']]);
  // BESIDE are where a popover beside its control (side right or left) is looked at; ROW where one above
  // or below it is
  const BESIDE = ['the left edge', 'the right edge', 'mid-window', "the foot's left corner", "the foot's right corner"];
  const ROW = ['the top edge', "the foot's middle"];
  const button = (place, title) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'x';
    b.title = title;
    b.style.cssText = `position:fixed;z-index:4000;width:40px;height:24px;${place}`;
    document.body.append(b);
    return b;
  };

  // rest puts the pointer on el, as a hover does, and waits for its tooltip in the popover
  async function rest(el, text) {
    CB.tips.restore();
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
    return until(() => shown() && CB.tips.current() === el && pop().innerText === text, 5000, `the tooltip of ${text.slice(0, 24)}… shows`);
  }
  // looks is where the popover is against its control a and the window, and its width against want:
  // clear, when no part of the popover lies over the control
  function looks(a, want) {
    const p = box(pop()), r = box(a);
    const clear = p.right <= r.left || p.left >= r.right || p.bottom <= r.top || p.top >= r.bottom ? true : `${r1(p.left)}..${r1(p.right)} × ${r1(p.top)}..${r1(p.bottom)} over ${r1(r.left)}..${r1(r.right)} × ${r1(r.top)}..${r1(r.bottom)}`;
    return {
      width: Math.abs(p.width - want) <= 0.5 ? r1(want) : r1(p.width),
      inside: p.left >= 4 - 0.5 && p.right <= innerWidth - 4 + 0.5 && p.top >= 4 - 0.5 && p.bottom <= innerHeight - 4 + 0.5 ? true : `${r1(p.left)}..${r1(p.right)} × ${r1(p.top)}..${r1(p.bottom)} in ${innerWidth} × ${innerHeight}`,
      clear,
    };
  }

  async function edgeChecks(widths) {
    await until(() => READY && window.CB && CB.shell && CB.shell.pop && CB.tips && pop(), 20000, 'the app booted');
    const tag = `at ${innerWidth} × ${innerHeight}`;
    const prime = button('right:2px;top:120px', PRIME);
    for (const [name, place] of ANCHORS) {
      for (const [k, text] of Object.entries(TIPS)) {
        const a = button(place, text), want = Math.min(widths[k], innerWidth - 8);
        if (await rest(prime, PRIME) && await rest(a, text)) {
          check(`${tag}: W133b the ${k} tooltip on a control at ${name}, after a tooltip at the right edge: its own width, inside the window, clear of its control`,
            looks(a, want), { width: r1(want), inside: true, clear: true });
        }
        CB.tips.restore();
        a.remove();
      }
    }
    // the rail's and the left strip's popover (side right), the right strip's (side left), the status
    // bar's (side top) and a pane head's (side bottom) take the same placement, right after a popover at
    // the right edge; W133e: one with no room on its side goes to the other, else above or below (beside,
    // for top and bottom), never pushed back over its control
    for (const [side, names] of [['right', BESIDE], ['left', BESIDE], ['top', ROW], ['bottom', ROW]]) {
      for (const name of names) {
        for (const [k, text] of Object.entries(TIPS)) {
          const a = button(PLACES[name], ''), want = Math.min(widths[k], innerWidth - 8);
          CB.shell.pop.show(prime, PRIME, { side: 'bottom' });
          CB.shell.pop.show(a, tiputil.tipHTML(text), { side });
          check(`${tag}: W133b/W133e the ${k} popover by a control at ${name} (side ${side}), after one at the right edge: its own width, inside the window, clear of its control`,
            looks(a, want), { width: r1(want), inside: true, clear: true });
          CB.shell.pop.hide();
          a.remove();
        }
      }
    }
    prime.remove();
  }

  // frame runs this page at a size in a frame, with the tooltips' own widths read here, and takes its findings
  const frame = ([w, h], widths) => new Promise(resolve => {
    const f = document.createElement('iframe'), got = [];
    f.src = `${location.pathname}?short=${widths.short}&long=${widths.long}`;
    f.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:${h}px;border:0;visibility:hidden`;
    const t = setTimeout(() => { f.remove(); resolve([...got, { label: `the ${w} frame wrote its findings in 60 s`, ok: false, got: 'no', want: 'yes' }]); }, 60000);
    addEventListener('message', function took(e) {
      if (e.source !== f.contentWindow || !e.data || !e.data.w133b) return;
      got.push(...e.data.cases);
      if (e.data.error) got.push({ label: `the ${w} frame ran`, ok: false, got: e.data.error, want: '' });
      clearTimeout(t);
      removeEventListener('message', took);
      f.remove();
      resolve(got);
    });
    document.body.append(f);
  });

  addEventListener('DOMContentLoaded', async () => {
    try {
      if (framed) await edgeChecks({ short: +q.get('short'), long: +q.get('long') });
      else {
        await until(() => READY && pop(), 20000, 'the app booted');
        const widths = own();
        // the words wrap at the popover's most only for the long one: a tooltip squeezed by its room is
        // narrower than its own width, so the short one must be wider than half of 412 for the frames to see it
        check('W133b the tooltips\' own widths: the short one on one line, wider than 206px and under 352px; the long one at the popover\'s most, 360px',
          [widths.short > 206 && widths.short < 352, r1(widths.long)], [true, 360]);
        await edgeChecks(widths);
        for (const f of FRAMES) OUT.cases.push(...await frame(f, widths));
      }
    } catch (e) { OUT.error = String((e && e.stack) || e); }
    if (framed) { window.parent.postMessage({ w133b: true, cases: OUT.cases, error: OUT.error }, '*'); return; }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
