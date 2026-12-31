'use strict';
// hoverutil.js: the geometry of a hover card beside what it was opened from (hovercards.js): where
// the card goes (place), and whether the pointer, off the anchor, is on its straight way into the
// card (toCard: inside the convex hull of the two rectangles, the "safe triangle", and past the
// anchor's edge that faces the card), which keeps the card open.
const hoverutil = (() => {
  // OPEN_DELAY is the rest on an anchor before its card opens; WARM how soon after a card closed the
  // next anchor's card opens at once, the pointer gone on along the anchors.
  const OPEN_DELAY = 150, WARM = 400, GAP = 8, EDGE = 4, PAD = 6;

  const rect = r => ({ left: +r.left || 0, top: +r.top || 0, right: +r.right || 0, bottom: +r.bottom || 0 });
  const grown = (r, pad) => ({ left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad });
  const inRect = (p, r, pad = 0) => !!p && !!r && p.x >= r.left - pad && p.x <= r.right + pad && p.y >= r.top - pad && p.y <= r.bottom + pad;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // place is the card's top-left corner: beside the anchor on side ('right', 'left', 'bottom' or
  // 'top'), level with it, on the other side when it does not fit there, and inside the viewport. A
  // card clamped in from its side stays there while it keeps clear of its anchor; one that would
  // cover it goes below or above it (left or right of a card asked below or above), as in a narrow
  // window (W134c). side is where it went; null when every way covers the anchor, the corner then the
  // asked side's, clamped over it (a card the keyboard asked for shows there all the same).
  const OTHER = { right: 'left', left: 'right', bottom: 'top', top: 'bottom' };
  const CROSS = { right: ['bottom', 'top'], left: ['bottom', 'top'], bottom: ['right', 'left'], top: ['right', 'left'] };
  function place(anchor, size, view, side = 'right', gap = GAP) {
    const a = rect(anchor), w = +size.w || 0, h = +size.h || 0;
    const fits = { right: a.right + gap + w <= view.w - EDGE, left: a.left - gap - w >= EDGE, bottom: a.bottom + gap + h <= view.h - EDGE, top: a.top - gap - h >= EDGE };
    const corner = on => {
      const x = on === 'right' ? a.right + gap : on === 'left' ? a.left - gap - w : a.left;
      const y = on === 'bottom' ? a.bottom + gap : on === 'top' ? a.top - gap - h : a.top;
      return { x: clamp(x, EDGE, Math.max(EDGE, view.w - w - EDGE)), y: clamp(y, EDGE, Math.max(EDGE, view.h - h - EDGE)) };
    };
    const clear = on => { const c = corner(on); return c.x >= a.right || c.x + w <= a.left || c.y >= a.bottom || c.y + h <= a.top; };
    const at = [side, OTHER[side]].find(s => fits[s]) || [side, OTHER[side], ...CROSS[side]].find(clear) || null;
    return { ...corner(at || side), side: at };
  }


  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const corners = r => [{ x: r.left, y: r.top }, { x: r.right, y: r.top }, { x: r.right, y: r.bottom }, { x: r.left, y: r.bottom }];

  // hull is the convex hull of points, counter-clockwise.
  function hull(points) {
    const ps = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
    const half = list => {
      const out = [];
      for (const p of list) {
        while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
        out.push(p);
      }
      out.pop();
      return out;
    };
    return [...half(ps), ...half(ps.reverse())];
  }

  // inZone tells whether point p is on the anchor, on the card, or between them.
  function inZone(p, anchor, card, pad = PAD) {
    if (!p || !anchor || !card) return false;
    const a = grown(rect(anchor), pad), c = grown(rect(card), pad);
    if (inRect(p, a) || inRect(p, c)) return true;
    const h = hull([...corners(a), ...corners(c)]);
    return h.length > 2 && h.every((q, i) => cross(q, h[(i + 1) % h.length], p) >= 0);
  }

  // toCard tells whether p, off the anchor, is on its way into the card: in their zone and past the
  // anchor's edge that faces the card. Off the anchor's other edges (to a neighbour, a gap) it is not.
  function toCard(p, anchor, card) {
    if (!inZone(p, anchor, card, 0)) return false;
    const a = rect(anchor), c = rect(card);
    return c.left >= a.right ? p.x > a.right : c.right <= a.left ? p.x < a.left : c.top >= a.bottom ? p.y > a.bottom : p.y < a.top;
  }

  return { OPEN_DELAY, WARM, GAP, PAD, place, hull, inRect, inZone, toCard };
})();

if (typeof module !== 'undefined') module.exports = hoverutil;
