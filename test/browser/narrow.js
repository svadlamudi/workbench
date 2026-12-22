'use strict';
// narrow.js: the check a page runs again in a narrow window (run.mjs loads a page that includes this
// file again in a frame 412 x 900 and one 380 x 900; NARROW is the window's width there, 0 otherwise). The
// rule it holds: nothing is cut off by the room it is given. NARROWGUARD.cut(root) lists the buttons
// under root that lie, wholly or in part, outside a box that clips them (overflow hidden or clip),
// outside the region of the window they belong to (a pane, a strip, the header, the status bar, a
// dialog: drawn past it, over its neighbour or under it) or outside the window; one scrolled out of
// view inside a box that scrolls is not drawn, and is left.
// NARROWGUARD.toasts() lists the toasts squeezed under a sane width (TOAST: 240px, or the window less
// 24px when that is less, unless their words take less), or reaching past the window's edges.
(() => {
  window.NARROW = window.innerWidth <= 440 ? window.innerWidth : 0;
  // the findings' block stays out of the page's layout: under the app it made the body taller than
  // the window, and a scrollIntoView then scrolled the whole app up out of it (no app has it)
  document.head.insertAdjacentHTML('beforeend', '<style>#out { display: none !important; }</style>');
  // framed by run.mjs (headless Chrome draws no window that narrow): the findings go to the frame's
  // page as the cases write them, with the page's profile mark
  if (window.parent !== window) addEventListener('DOMContentLoaded', () => {
    const out = document.getElementById('out');
    if (!out) return;
    new MutationObserver(() => window.parent.postMessage({ narrowOut: out.textContent, profile: document.documentElement.dataset.profile || '' }, '*'))
      .observe(out, { childList: true, characterData: true, subtree: true });
  });
  const BTN = 'button, [role="button"]';
  const TOAST = () => Math.min(240, window.innerWidth - 24);
  const boxOf = el => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const inside = (a, c) => a.l >= c.l - 0.5 && a.r <= c.r + 0.5 && a.t >= c.t - 0.5 && a.b <= c.b + 0.5;
  const named = b => String(b.getAttribute('aria-label') || b.textContent || b.title || b.className || b.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  const shown = el => el.getClientRects().length > 0 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const clips = cs => /hidden|clip/.test(cs.overflowX + cs.overflowY);
  const scrolls = cs => /auto|scroll/.test(cs.overflowX + cs.overflowY);
  const REGIONS = '#wsnav, #toolstrip, #sidebar, #center, #bpanel, #rpanel, #rstrip, #wshead, #homebar, #statusbar, #dash, #tabview, .modal';
  const where = el => (el.id ? '#' + el.id : el.tagName.toLowerCase()) + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  // away: b lies outside the view of a box that scrolls it, so is not drawn, by design
  const away = b => {
    for (let p = b.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(getComputedStyle(p)) && !inside(boxOf(b), boxOf(p))) return true;
    return false;
  };
  function cut(root = document) {
    const out = [], win = { l: 0, t: 0, r: window.innerWidth, b: window.innerHeight };
    for (const b of root.querySelectorAll(BTN)) {
      if (!shown(b) || b.closest('.mo-ghost, [inert]') || !boxOf(b).w || away(b)) continue;
      const r = boxOf(b);
      if (!inside(r, win)) { out.push(`${named(b)}: outside the window`); continue; }
      const region = b.closest(REGIONS);
      if (region && !inside(r, boxOf(region))) { out.push(`${named(b)}: outside ${where(region)}`); continue; }
      for (let p = b.parentElement; p && p !== document.body; p = p.parentElement) {
        if (!clips(getComputedStyle(p)) || inside(r, boxOf(p))) continue;
        out.push(`${named(b)}: cut off by ${where(p)}`);
        break;
      }
    }
    return out;
  }
  // toasts: each shown toast at least TOAST wide, or as wide as its words with room to spare, and
  // inside the window
  function toasts() {
    const out = [];
    for (const t of document.querySelectorAll('#toast > .nb:not(.mo-ghost)')) {
      if (!shown(t)) continue;
      const r = boxOf(t), stack = t.parentElement, was = stack.style.maxWidth;
      stack.style.maxWidth = 'none';
      const words = boxOf(t).w;
      stack.style.maxWidth = was;
      const floor = Math.min(TOAST(), words);
      const name = named(t.querySelector('.nb-t') || t);
      if (r.w < floor - 0.5) out.push(`${name}: ${r.w.toFixed(1)}px wide, under ${floor.toFixed(1)}`);
      if (r.l < -0.5 || r.r > window.innerWidth + 0.5) out.push(`${name}: past the window (${r.l.toFixed(1)} to ${r.r.toFixed(1)} of ${window.innerWidth})`);
    }
    return out;
  }
  window.NARROWGUARD = { cut, toasts, TOAST };
})();
