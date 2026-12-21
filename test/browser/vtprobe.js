'use strict';
// vtprobe.js (run.mjs, VT=1 only): the virtual time at which the page wrote its findings into #out,
// as <html data-vt>, to measure what a page costs of the virtual time budget. It wraps textContent's
// setter, so it adds no timer, observer or frame of its own.
(() => {
  const desc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(Node.prototype, 'textContent', {
    ...desc,
    set(v) {
      desc.set.call(this, v);
      if (this.id === 'out' && /^\s*\{/.test(String(v)) && !document.documentElement.dataset.vt) document.documentElement.dataset.vt = String(Math.round(performance.now()));
    },
  });
})();
