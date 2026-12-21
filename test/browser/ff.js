'use strict';
// ff.js is run.mjs's FF=1 mode: the page on a machine so slow that every gap between two tasks
// outlasts any animation. Before each timer or frame callback, every running finite animation is
// finished, so a check that reads an animation a task after the change that started it reads none,
// while one that reads it at the change (upon.js) still sees it. A paused animation, or one a case
// holds at a rate of 0 to step it itself, is left be.
(() => {
  const finish = () => { for (const a of document.getAnimations()) if (a.playState === 'running' && a.playbackRate !== 0 && a.effect && a.effect.getTiming().iterations !== Infinity) a.finish(); };
  const first = f => (typeof f === 'function' ? (...x) => { finish(); return f(...x); } : f);
  const timeout = window.setTimeout.bind(window), interval = window.setInterval.bind(window), frame = window.requestAnimationFrame.bind(window);
  window.setTimeout = (f, ms, ...a) => timeout(first(f), ms, ...a);
  window.setInterval = (f, ms, ...a) => interval(first(f), ms, ...a);
  window.requestAnimationFrame = f => frame(first(f));
})();
