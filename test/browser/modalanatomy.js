'use strict';
// modalanatomy.js: what the browser tests read of a dialog of the one modal system (web/modal.js), for
// the pages that open one: wmAnatomy(m) is its header's parts, its footer's buttons in order with
// their roles and the keys shown inside them, how many of them are coloured, its width and whether
// all of it is inside the window, and inside a 1280 × 800 one.
// paintOf is the colour a value computes to on the page: a token's, as a probe wears it
const paintOf = v => { const p = document.body.appendChild(document.createElement('i')); p.style.color = v; const c = getComputedStyle(p).color; p.remove(); return c; };
window.wmAnatomy = m => {
  const q = sel => m.querySelector(sel), shown = el => !!el && el.getClientRects().length > 0;
  const key = b => (b.disabled ? '' : getComputedStyle(b, '::before').content.replace(/^"|"$/g, '').replace(/^none$/, ''));
  const buttons = [...m.querySelectorAll('.wm-ft button')].filter(shown);
  const r = m.getBoundingClientRect();
  return {
    tile: shown(q('.wm-hd .wm-tile')), title: shown(q('.wm-hd h2')), x: shown(q('.wm-hd .wm-x')),
    red: getComputedStyle(q('.wm-tile')).color === paintOf('var(--fail-text)'),
    buttons: buttons.map(b => [b.textContent.trim(), b.dataset.wm, key(b)]),
    coloured: buttons.filter(b => ['action', 'danger'].includes(b.dataset.wm)).length,
    width: Math.round(r.width),
    inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.right <= 1280 && r.bottom <= 800 && m.scrollWidth <= m.clientWidth,
    centred: Math.abs((r.left + r.right) / 2 - innerWidth / 2) <= 1,
  };
};
