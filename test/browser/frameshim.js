'use strict';
// frameshim.js (run.mjs loads it before every page's scripts; FRAMES=real leaves it out): frames as cheap as they are in a
// browser. Under --virtual-time-budget Chrome runs timers flat out between real frames, so one real
// frame costs a page 20–40s of its 120s: a wait on requestAnimationFrame, or on a ResizeObserver
// (which hears only at a frame), spent the budget and left pages pending. Here a frame is a 16ms
// timer, and a ResizeObserver also hears 16ms after anything that can change a size (an observe, a
// DOM change, a focus moved, the window's resize) as well as at Chrome's own frames, delivering each size once, in
// Chrome's order by depth, with its loop error where a callback changes a size it cannot tell that
// frame (w123a).
// Animations stay on Chrome's frame clock (W63-7), and Chrome draws frames only while virtual time
// stands still: the page loading, or a fetch on its way. So an animation that starts later stays
// pending, its end and its events (finish, transitionend, animationend) never come, unless a fetch is
// on its way meanwhile. animationsEnd() is how a test runs one to its end: it keeps a fetch to run.mjs's
// hold (window.__frameHold, answered after 50ms of real time) on its way, which holds virtual time
// still while Chrome's frames run them, as a browser would. Holding always instead changed what 25
// motion checks read, and ran a page that redraws often past run.mjs's cap (flake-pre3).
(() => {
  const HOLD = window.__frameHold, nativeFetch = window.fetch && window.fetch.bind(window);
  // animationsEnd runs the finite animations running in root (an element and its subtree, or the
  // document) to their ends: true once each has told its end (its finished promise settled, its event
  // sent in the same frame), false when one has not after max holds (paused, or one that cannot end).
  window.animationsEnd = async (root = document, max = 100) => {
    const all = root === document ? document.getAnimations() : root.getAnimations({ subtree: true });
    const mine = all.filter(a => a.playState === 'running' && a.timeline === document.timeline && a.effect && a.effect.getTiming().iterations !== Infinity);
    const told = new Set();
    for (const a of mine) { const t = () => told.add(a); a.finished.then(t, t); }
    for (let i = 0; HOLD && nativeFetch && i < max && told.size < mine.length && !mine.some(a => a.playState === 'paused'); i++) await nativeFetch(HOLD + '50', { cache: 'no-store' }).catch(() => {});
    await Promise.resolve();
    return told.size === mine.length;
  };
  // frameDrawn waits for Chrome to draw one real frame, holding virtual time still till it has: what a
  // media query's change event waits on, sent in that frame before its animations' time moves, and
  // that no timer gives. Chrome draws on real time, so a wait of so many virtual ms sees a frame or
  // not by how long the page's work in it takes on the machine (w128u3: a frame widened to 1000 heard
  // no change in 3s of virtual time; w129b: with no work between its polls none came in 150 polls,
  // with 2,000,000 loop steps of work in each one always came by the 18th). True once the frame clock
  // has moved, false after max holds.
  window.frameDrawn = async (max = 20) => {
    const t = document.timeline.currentTime;
    for (let i = 0; HOLD && nativeFetch && i < max && document.timeline.currentTime === t; i++) await nativeFetch(HOLD + '50', { cache: 'no-store' }).catch(() => {});
    return document.timeline.currentTime !== t;
  };
  window.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 16);
  window.cancelAnimationFrame = id => clearTimeout(id);

  const Native = window.ResizeObserver;
  if (!Native) return;
  const live = new Set();
  let soon = 0;
  // depthOf is an element's depth in the tree, as a ResizeObserver orders what it tells by; one taken out
  // of the page is told whenever it changed, and never left untold, as Chrome does (a list drawn again
  // in a callback, its old rows gone)
  const depthOf = el => { if (!el.isConnected) return Infinity; let d = 0; for (let n = el; n; n = n.parentNode || n.host) d++; return d; };
  // pass is a frame's telling, as Chrome's (w123a): every observer's sizes changed deeper than the
  // shallowest told so far are gathered, then told, again while a callback changes one deeper; a size
  // changed no deeper than that is left for the next frame and raises Chrome's loop error, as a page
  // whose ResizeObserver changes what it was just told does in a browser
  const LOOP = 'ResizeObserver loop completed with undelivered notifications.';
  const pass = () => {
    soon = 0;
    for (let depth = 0; ;) {
      const told = [...live].map(o => [o, o.gather(depth)]).filter(([, g]) => g.entries.length);
      if (!told.length) break;
      const shallowest = Math.min(...told.map(([, g]) => g.shallowest)); // Infinity: only ones out of the page told
      if (Number.isFinite(shallowest)) depth = shallowest;
      for (const [o, g] of told) o.cb(g.entries, o);
    }
    if ([...live].some(o => o.pending())) { dispatchEvent(new ErrorEvent('error', { message: LOOP })); schedule(); }
  };
  const schedule = () => { if (!soon) soon = setTimeout(pass, 16); };
  // sizeOf is an element's sizes as Chrome's ResizeObserver tells them: its box as laid out, to the
  // fraction (a 64th of a pixel), transforms aside; the used width and height, read with its
  // box-sizing (w123c: offsetWidth's whole pixels left a box narrowed by part of one untold, and a row
  // it held cut by CSS); offsetWidth only where there is none (a box not laid out)
  const sizeOf = el => {
    // a box not laid out (display: none, its own or an ancestor's; display: contents) is told 0×0 at 0,0,
    // as Chrome tells it: its computed width is the one set on it ("100px"), not 0 (w123c2)
    if (!(el instanceof SVGElement) && !el.getClientRects().length) return { box: [0, 0], content: [0, 0], pad: [0, 0, 0, 0] };
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    const pad = [cs.paddingLeft, cs.paddingRight, cs.paddingTop, cs.paddingBottom].map(parseFloat), bw = [cs.borderLeftWidth, cs.borderRightWidth, cs.borderTopWidth, cs.borderBottomWidth].map(parseFloat);
    const used = [parseFloat(cs.width), parseFloat(cs.height)], edges = [pad[0] + pad[1] + bw[0] + bw[1], pad[2] + pad[3] + bw[2] + bw[3]];
    const box = el instanceof SVGElement || cs.display === 'inline' ? [r.width, r.height]
      : used.every(Number.isFinite) ? (cs.boxSizing === 'border-box' ? used : [used[0] + edges[0], used[1] + edges[1]]) : [el.offsetWidth, el.offsetHeight];
    const content = [Math.max(0, box[0] - pad[0] - pad[1] - bw[0] - bw[1]), Math.max(0, box[1] - pad[2] - pad[3] - bw[2] - bw[3])];
    return { box, content, pad };
  };
  class ResizeObserver {
    // boxes holds the box each element is observed by (observe's {box}), the one whose size changing
    // tells it, as in Chrome: its content box unless 'border-box' was asked (w123c)
    constructor(cb) { this.cb = cb; this.els = new Map(); this.boxes = new Map(); this.native = new Native(() => schedule()); }
    observe(el, opts) {
      const box = opts && opts.box === 'border-box' ? 'border-box' : 'content-box';
      if (!this.els.has(el) || this.boxes.get(el) !== box) this.els.set(el, null);
      this.boxes.set(el, box);
      this.native.observe(el, opts); live.add(this); schedule();
    }
    unobserve(el) { this.els.delete(el); this.boxes.delete(el); this.native.unobserve(el); if (!this.els.size) live.delete(this); }
    disconnect() { this.els.clear(); this.boxes.clear(); this.native.disconnect(); live.delete(this); }
    keyOf(el) { const s = sizeOf(el), b = this.boxes.get(el) === 'border-box' ? s.box : s.content; return [s, `${b[0]}x${b[1]}`]; }
    // pending tells a size changed since this observer last told it
    pending() { for (const [el, was] of this.els) if (el.isConnected && was !== this.keyOf(el)[1]) return true; return false; }
    // gather takes the sizes changed deeper than depth as told: its entries and the shallowest of them
    gather(depth) {
      const entries = [];
      let shallowest = Infinity;
      for (const [el, was] of this.els) {
        const [s, key] = this.keyOf(el);
        if (was === key) continue;
        const d = depthOf(el);
        if (d <= depth) continue;
        shallowest = Math.min(shallowest, d);
        this.els.set(el, key);
        entries.push({ target: el, contentRect: new DOMRectReadOnly(s.pad[0], s.pad[2], s.content[0], s.content[1]),
          contentBoxSize: [{ inlineSize: s.content[0], blockSize: s.content[1] }], borderBoxSize: [{ inlineSize: s.box[0], blockSize: s.box[1] }],
          devicePixelContentBoxSize: [{ inlineSize: s.content[0] * devicePixelRatio, blockSize: s.content[1] * devicePixelRatio }] });
      }
      return { entries, shallowest };
    }
  }
  window.ResizeObserver = ResizeObserver;
  addEventListener('resize', schedule);
  // a focus moved changes sizes by style alone (:focus-within: a short-docked composer's pickers' row
  // shows on focus), as the next frame tells in a browser: no DOM change says it (w127l)
  for (const ev of ['focusin', 'focusout']) addEventListener(ev, () => { if (live.size) schedule(); }, true);
  new MutationObserver(() => { if (live.size) schedule(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
})();
