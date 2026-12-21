'use strict';
// wide.js: the check every pane's page runs a second time at 2560 x 1300 with the pane maximized
// (run.mjs loads a page that includes this file again in a window that wide; WIDE says so). The rule it holds: content
// takes the width, so no text is cut while there is room for it. cut(root) lists the text under
// root that is clipped (its box narrower than its words) while its own row has more than FREE
// pixels without ink, or while the pane has a band more than FREE wide that nothing is drawn in.
// A page's cases branch on WIDE: set the pane up, maximize it, then check(wideLabel(name),
// cut(root), []) per state worth holding (each tab, a row opened).
(() => {
  const FREE = 200;
  const ROW = '.pa-row, .pa-mr, .tp-cr, .pa-kv, tr, li, [role="row"], [role="option"], summary';
  const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  // ink is where text and pictures are drawn under el: [left, right] spans.
  function ink(el) {
    const spans = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.nodeValue.trim() || !n.parentElement || !shown(n.parentElement)) continue;
      const box = clipBox(n.parentElement);
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) { const a = Math.max(r.left, box.left), b = Math.min(r.right, box.right); if (b > a) spans.push([a, b]); }
    }
    for (const m of el.querySelectorAll('img, svg, video, canvas, input, textarea, button')) if (shown(m)) { const r = m.getBoundingClientRect(); if (r.width > 0) spans.push([r.left, r.right]); }
    return spans;
  }
  // clipBox is the box an element's text is cut to: its nearest ancestor that hides overflow.
  function clipBox(el) {
    for (let p = el; p && p !== document.body; p = p.parentElement) if (/hidden|clip|auto|scroll/.test(getComputedStyle(p).overflowX)) return p.getBoundingClientRect();
    return document.body.getBoundingClientRect();
  }
  // free is how much of [left, right] no span covers.
  function free(spans, left, right) {
    let at = left, open = 0;
    for (const [a, b] of spans.slice().sort((x, y) => x[0] - y[0])) { if (a > at) open += Math.min(a, right) - at; at = Math.max(at, b); if (at >= right) break; }
    return Math.max(0, open + Math.max(0, right - at));
  }
  function cut(root) {
    if (!root) return ['no pane'];
    const out = [], rr = root.getBoundingClientRect(), paneFree = free(ink(root), rr.left, rr.right);
    for (const el of root.querySelectorAll('*')) {
      if (!shown(el) || el.scrollWidth <= el.clientWidth + 1 || !el.textContent.trim()) continue;
      const cs = getComputedStyle(el);
      if (!/hidden|clip/.test(cs.overflowX) || (cs.textOverflow !== 'ellipsis' && cs.whiteSpace !== 'nowrap')) continue;
      if ([...el.children].some(c => c.scrollWidth > c.clientWidth + 1 && shown(c) && /hidden|clip/.test(getComputedStyle(c).overflowX))) continue;
      const row = el.closest(ROW) || el.parentElement, r = row.getBoundingClientRect(), rowFree = free(ink(row), r.left, r.right);
      const words = el.textContent.replace(/\s+/g, ' ').trim().slice(0, 40), name = String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || el.tagName).split(' ')[0];
      if (rowFree > FREE) out.push(`${name} "${words}" cut with ${Math.round(rowFree)}px free in its row`);
      else if (paneFree > FREE) out.push(`${name} "${words}" cut with ${Math.round(paneFree)}px of the pane empty`);
    }
    return [...new Set(out)].slice(0, 8);
  }
  window.WIDE = window.innerWidth >= 2400 || window.outerWidth >= 2400;
  window.wide = { FREE, cut, free, ink, label: name => `${name} at 2560 maximized: no text is cut beside free space` };
})();
