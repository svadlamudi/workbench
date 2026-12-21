'use strict';
// frameshim.js (run.mjs loads it before every page's scripts; FRAMES=real leaves it out): frames as cheap as they are in a
// browser. Under --virtual-time-budget Chrome runs timers flat out between real frames, so one real
// frame costs a page 20–40s of its 120s: a wait on requestAnimationFrame, or on a ResizeObserver
// (which hears only at a frame), spent the budget and left pages pending. Here a frame is a 16ms
// timer, and a ResizeObserver also hears 16ms after anything that can change a size (an observe, a
// DOM change, the window's resize) as well as at Chrome's own frames, delivering each size once.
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
  window.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 16);
  window.cancelAnimationFrame = id => clearTimeout(id);

  const Native = window.ResizeObserver;
  if (!Native) return;
  const live = new Set();
  let soon = 0;
  const schedule = () => { if (!soon) soon = setTimeout(() => { soon = 0; for (const o of live) o.check(); }, 16); };
  const sizeOf = el => {
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    const pad = [cs.paddingLeft, cs.paddingRight, cs.paddingTop, cs.paddingBottom].map(parseFloat), bw = [cs.borderLeftWidth, cs.borderRightWidth, cs.borderTopWidth, cs.borderBottomWidth].map(parseFloat);
    const box = el instanceof SVGElement || cs.display === 'inline' ? [r.width, r.height] : [el.offsetWidth, el.offsetHeight];
    const content = [Math.max(0, box[0] - pad[0] - pad[1] - bw[0] - bw[1]), Math.max(0, box[1] - pad[2] - pad[3] - bw[2] - bw[3])];
    return { box, content, pad };
  };
  class ResizeObserver {
    constructor(cb) { this.cb = cb; this.els = new Map(); this.native = new Native(() => this.check()); }
    observe(el, opts) { if (!this.els.has(el)) this.els.set(el, null); this.native.observe(el, opts); live.add(this); schedule(); }
    unobserve(el) { this.els.delete(el); this.native.unobserve(el); if (!this.els.size) live.delete(this); }
    disconnect() { this.els.clear(); this.native.disconnect(); live.delete(this); }
    check() {
      const entries = [];
      for (const [el, was] of this.els) {
        const s = sizeOf(el), key = `${s.content[0]}x${s.content[1]}|${s.box[0]}x${s.box[1]}`;
        if (was === key) continue;
        this.els.set(el, key);
        entries.push({ target: el, contentRect: new DOMRectReadOnly(s.pad[0], s.pad[2], s.content[0], s.content[1]),
          contentBoxSize: [{ inlineSize: s.content[0], blockSize: s.content[1] }], borderBoxSize: [{ inlineSize: s.box[0], blockSize: s.box[1] }],
          devicePixelContentBoxSize: [{ inlineSize: s.content[0] * devicePixelRatio, blockSize: s.content[1] * devicePixelRatio }] });
      }
      if (entries.length) this.cb(entries, this);
    }
  }
  window.ResizeObserver = ResizeObserver;
  addEventListener('resize', schedule);
  new MutationObserver(() => { if (live.size) schedule(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
})();
