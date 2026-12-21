'use strict';
// seg.js: the keys of every "one of several" control (Z8-15). There are two patterns, one per job: a
// view switch is a tablist of tabs (aria-selected), a choice is a radiogroup of radios
// (aria-checked); a strip button that shows or hides its pane is a toggle (aria-pressed), and a
// settings page's nav marks its page (aria-current). test/a11yguard.test.js holds every file to that.
// The arrow keys, Home and End move along a tablist or a radiogroup and pick what they land on, in
// any group whose own code left the key alone (the keyboard still on the same control): the listener
// is on window, so a group's own keydown listener on the document or below (shell.js's top tabs) has
// always had the key first, whatever the load order. A tablist runs along its aria-orientation
// (horizontal unless it says so: ← → only); a radiogroup takes all four arrows. segutil is pure and
// tested in node.

const segutil = (() => {
  const STEP = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
  const ALONG = { horizontal: ['ArrowRight', 'ArrowLeft'], vertical: ['ArrowDown', 'ArrowUp'] };
  // to is the index a key moves to from at in a group of n, wrapping around; -1 for a key it ignores.
  // With an orientation, only the arrows along it move.
  function to(key, at, n, orientation) {
    if (!n) return -1;
    if (key === 'Home') return 0;
    if (key === 'End') return n - 1;
    if (orientation && ALONG[orientation] && !ALONG[orientation].includes(key)) return -1;
    const step = STEP[key];
    return step ? (at + step + n) % n : -1;
  }
  return { to };
})();

if (typeof module !== 'undefined') module.exports = segutil;

if (typeof document !== 'undefined') (() => {
  const GROUP = { tab: '[role="tablist"]', radio: '[role="radiogroup"]' };
  const live = el => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length > 0;
  addEventListener('keydown', e => {
    const t = e.target;
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !t || !t.getAttribute) return;
    const role = t.getAttribute('role'), sel = GROUP[role];
    if (!sel || document.activeElement !== t) return;
    const group = t.closest(sel);
    if (!group) return;
    const all = [...group.querySelectorAll(`[role="${role}"]`)].filter(x => x.closest(sel) === group && live(x));
    const along = role === 'tab' ? group.getAttribute('aria-orientation') || 'horizontal' : null;
    const i = segutil.to(e.key, all.indexOf(t), all.length, along), next = all[i];
    if (i < 0 || !next || next === t) return;
    e.preventDefault();
    next.focus({ preventScroll: false });
    next.click();
  });
})();
