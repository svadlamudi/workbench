'use strict';
// upon.js: a helper the browser test pages share (window.upon). upon(fn) is until for a look at what
// a change sets going: it answers true in the microtask after the DOM mutation that makes fn() true,
// before any timer or frame, so an animation the change started (a 100 ms fade) has not run out yet
// however slow the machine is; a polling until can wake past its end under load and read none
// (o-board r27's, from envscases.js). After ms with fn() still false it answers false.
window.upon = function upon(fn, ms = 20000) {
  if (fn()) return Promise.resolve(true);
  return new Promise(done => {
    const mo = new MutationObserver(() => { if (fn()) { mo.disconnect(); clearTimeout(t); done(true); } });
    const t = setTimeout(() => { mo.disconnect(); done(fn()); }, ms);
    mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  });
};
