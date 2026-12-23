'use strict';
// focusback.js: the keyboard comes back with the workspace (walkthrough #1). While a workspace shows,
// the control last focused in it is kept (a WeakRef per workspace path). When a workspace shows again
// (cb:workspace-ready after a switch, or cb:tab back to the workspace from a top view or Settings),
// once the frame after it has painted, a keyboard left on nothing (the body, or a control no longer
// shown) goes back to that control, else to the first control of the workspace's header, for as long
// as the workspace is still settling (a second: the header drawn ahead then again, the Board's cover
// lifted after it leaves). Focus the user or the page has put somewhere shown (a terminal, an editor,
// a field) stays where it is, and nothing runs in the switch's own frame. The first workspace-ready
// of the page is its boot, not a return: it is left alone.
(() => {
  const CB = window.CB;
  // AWAY are where a focus is not the workspace's own: a dialog, a menu, a card or tip, a top view
  const AWAY = '.modal, .cb-menu, #menu, .hovcard, #pop, #bellPop, #tabview, #dash, #homebar, #wsswitch';
  const HEAD = '#wshead';
  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const kept = new Map(); // workspace path -> {ref: WeakRef of its last focused control, sig}
  let booted = false;

  const pathNow = () => (CB.ws && typeof CB.ws.current === 'function' ? CB.ws.current() || '' : '');
  const onView = () => !!(CB.shell && CB.shell.tabs && CB.shell.tabs.current());
  const shown = el => !!el && el.isConnected && el.getClientRects().length > 0 && !el.closest('[hidden], .hidden, [inert]');
  const lost = () => { const a = document.activeElement; return !a || a === document.body || a === document.documentElement || !shown(a); };
  // sig names a control well enough to find it again once its part of the page is drawn anew (the
  // header and the strips redraw on a switch): the nearest id above it, its tag, data and name
  const sig = el => {
    const host = el.parentElement && el.parentElement.closest('[id]');
    return { host: host ? host.id : '', tag: el.tagName, data: JSON.stringify({ ...el.dataset }), name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 60) };
  };
  const same = (a, b) => a.tag === b.tag && a.data === b.data && a.name === b.name;
  const refind = s => {
    const host = s.host && document.getElementById(s.host);
    return host ? [...host.querySelectorAll(FOCUSABLE)].find(el => shown(el) && same(sig(el), s)) : null;
  };

  document.addEventListener('focusin', e => {
    const t = e.target, p = pathNow();
    if (!p || onView() || !t || !t.closest || t.closest(AWAY)) return;
    kept.set(p, { ref: new WeakRef(t), sig: sig(t) });
  });

  function restore() {
    if (onView() || document.querySelector('.modal') || !lost()) return;
    const k = kept.get(pathNow()), was = k && k.ref.deref();
    const to = (shown(was) && was) || (k && refind(k.sig)) || [...document.querySelectorAll(`${HEAD} :is(${FOCUSABLE})`)].find(shown);
    if (to) to.focus({ preventScroll: true });
  }
  // after: from the frame after the one that showed the workspace has painted (or TICK ms, when no
  // frame comes: a page not drawing), and while it settles (SETTLE ms), the keyboard left on nothing
  // is given back; a new return starts the watch again
  const SETTLE = 1000, TICK = 50;
  let watch = 0;
  // byKey is whether the last input was a key: only a return the keyboard made is watched, and a
  // pointer pressed anywhere ends the watch, so a click on empty space leaves the focus on the page
  let byKey = true;
  document.addEventListener('keydown', () => { byKey = true; }, true);
  document.addEventListener('pointerdown', () => { byKey = false; watch++; }, true);
  const after = () => {
    if (!byKey) return;
    const mine = ++watch, until = performance.now() + SETTLE;
    let started = false;
    const tick = () => { if (mine !== watch) return; restore(); if (performance.now() < until) setTimeout(tick, TICK); };
    const start = () => { if (!started) { started = true; tick(); } };
    requestAnimationFrame(() => setTimeout(start, 0));
    setTimeout(start, TICK);
  };

  CB.on('workspace-ready', () => { if (booted) after(); booted = true; });
  CB.on('tab', d => { if (d && d.id === '') after(); });
  CB.focusBack = { restore };
})();
