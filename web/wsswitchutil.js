'use strict';
// wsswitchutil.js: pure helpers of the workspace switcher (wsswitch.js), which Alt+Tab shows as
// macOS's ⌘Tab shows its apps: the tabs most recently shown first (remember, order) and where a
// press starts and steps (start, step). No DOM, so the node tests load it; the browser sees it as the
// global wsswitchutil.

const wsswitchutil = (() => {
  const MAX = 50; // how many recently shown tabs are kept

  // clean keeps the strings of a stored list, each once, at most MAX.
  function clean(v) {
    const out = [];
    for (const x of Array.isArray(v) ? v : []) if (typeof x === 'string' && x && !out.includes(x)) out.push(x);
    return out.slice(0, MAX);
  }

  // remember puts id first in recent, the tabs shown, most recent first.
  const remember = (recent, id) => (typeof id === 'string' && id ? clean([id, ...clean(recent).filter(x => x !== id)]) : clean(recent));

  // order is ids (the tabs there are, in the strip's order) with the recently shown first, most
  // recent first; the rest keep the strip's order after them.
  function order(recent, ids) {
    const there = clean(ids);
    const seen = clean(recent).filter(x => there.includes(x));
    return [...seen, ...there.filter(x => !seen.includes(x))];
  }

  // start is where a first press picks among n tabs: forward the one shown before (1), backward the
  // least recent (n - 1); -1 when there is none to switch to.
  const start = (n, dir) => (n < 2 ? -1 : dir < 0 ? n - 1 : 1);

  // step moves the pick i by dir among n tabs, wrapping around.
  const step = (i, n, dir) => (n < 1 ? -1 : (((i + (dir < 0 ? -1 : 1)) % n) + n) % n);

  return { MAX, clean, remember, order, start, step };
})();

if (typeof module !== 'undefined') module.exports = wsswitchutil;
