'use strict';
// motionutil.js: the pure half of the motion helper (motion.js): the speeds, the reading of a CSS
// time, which sizes changed, where kept boxes moved from, and the source rule the node guard holds
// every sheet to. No DOM, so the node tests load it; the browser sees it as the global motionutil.

const motionutil = (() => {
  // SPEEDS are the tokens' values (app.css :root), used when a token reads 0 because the system asks
  // for reduced motion and a test turned the helper's own reading off
  const SPEEDS = { fade: 100, fast: 120, size: 170, page: 220 };
  const EASE = 'cubic-bezier(.2, 0, 0, 1)';
  // LIST_MAX is how many children a list moves; above it the change lands at once
  const LIST_MAX = 60;
  // FADE_FROM is the opacity new text starts its cross-fade at
  const FADE_FROM = 0.35;

  // ms reads a CSS time ("170ms", ".17s", "0s") as milliseconds; anything else is 0.
  function ms(v) {
    const m = /^\s*(-?\d*\.?\d+)(ms|s)\s*$/.exec(String(v == null ? '' : v));
    return m ? +(parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1)).toFixed(3) : 0;
  }

  // plan answers what a box's change of size eases: each of width, height and the extra numbers in
  // `also` that moved by half a pixel or more, as [from, to]. {} when nothing moved.
  function plan(before, after, also = []) {
    const out = {};
    if (!before || !after) return out;
    const pairs = [['width', before.w, after.w], ['height', before.h, after.h], ...also.map(k => [k, (before.also || {})[k], (after.also || {})[k]])];
    for (const [k, a, b] of pairs) if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) >= 0.5) out[k] = [a, b];
    return out;
  }

  // moves answers, for a list's children keyed before and after a change ({key: {x, y}}), how far each
  // kept one travelled (dx, dy from its new place back to its old, for the invert step), which keys
  // are new and which are gone. A kept box that moved under a pixel is still.
  function moves(before, after) {
    const kept = [], added = [], gone = [];
    for (const [key, b] of Object.entries(after || {})) {
      const a = (before || {})[key];
      if (!a) { added.push(key); continue; }
      const dx = a.x - b.x, dy = a.y - b.y;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) kept.push({ key, dx, dy });
    }
    for (const key of Object.keys(before || {})) if (!(after || {})[key]) gone.push(key);
    return { kept, added, gone };
  }

  // listable tells a list of n children is small enough to move
  const listable = n => n <= LIST_MAX;

  // durationLiterals lists the lines of a stylesheet that give a transition or an animation a
  // duration of its own (1ms or more) instead of a --motion-* token. A delay is not a speed and may
  // stay (a hover's wait); a line marked /* pulse */ keeps its own: the working pulse, spinners and
  // the loading shimmer loop at their own pace.
  function durationLiterals(css) {
    const bad = [];
    // the first time in each comma part is its duration; a var() there is a token
    const own = part => { const t = part.split(/\s+/).find(w => w === 'VAR' || /^\d*\.?\d+m?s$/.test(w)); return !!t && t !== 'VAR' && ms(t) >= 1; };
    String(css).split('\n').forEach((line, i) => {
      if (line.includes('/* pulse */')) return;
      for (const m of line.matchAll(/(?:^|[;{\s])(transition|animation)(-duration)?\s*:([^;}]*)/g)) {
        let value = m[3].replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, ' VAR ');
        while (/[\w-]+\([^()]*\)/.test(value)) value = value.replace(/[\w-]+\([^()]*\)/g, ' ');
        if (value.split(',').some(part => (m[2] ? part.trim().split(/\s+/).some(w => own(w)) : own(part.trim())))) { bad.push(i + 1); return; }
      }
    });
    return bad;
  }

  // easeless lists the lines (1-based) of css whose transition or animation times a part by a
  // --motion-* token and gives it no easing, so the browser's default ease runs in place of
  // --motion-ease (Z4-24).
  function easeless(css) {
    const bad = [];
    String(css).split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/(?:^|[;{\s])(transition|animation)\s*:([^;}]*)/g)) {
        const parts = []; let depth = 0, cur = '';
        for (const ch of m[2]) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { parts.push(cur); cur = ''; } else cur += ch; }
        parts.push(cur);
        if (parts.some(p => /var\(--motion-(?!ease)[\w-]+\)/.test(p) && !/ease|cubic-bezier|linear|steps\(/.test(p))) { bad.push(i + 1); return; }
      }
    });
    return bad;
  }

  return { SPEEDS, EASE, LIST_MAX, FADE_FROM, ms, plan, moves, listable, durationLiterals, easeless };
})();

if (typeof module !== 'undefined') module.exports = motionutil;
