'use strict';
// busyguard.js: the guard of a button at work (busy-fit). BUSYGUARD.check(root) takes every button
// under root that CB.busy can reach (shown and on: a click on it can start a write, which auto-busy
// covers) and puts them through the busy state twice: busy at once (CB.busy with no delay, a button
// drawn anew while its work runs), and busy while its page turns it off as the work starts, the
// spinner showing past CB.busy.SHOW (Add PRs' Add & start review, the owner's screenshot). Busy, each
// must keep its box (left, top, width, height), hold its spinner inside it and in ink, let nothing of its words or
// its key overflow (scrollWidth past clientWidth, or its contents past its edges) and stay inside its
// dialog's footer, its dialog and the nearest box that clips it, where it was inside them at rest; once
// the work is over it must be as it was. At rest no button holds a spinner but one that says it
// spins (data-spins, the helper button's, bg-hold-approve), whose spinners are drawn in ink and are
// as many once the work is over. One its page draws anew meanwhile is left. It answers what
// fell short, a line each, and the buttons' names; BUSYGUARD.rest(root) answers the buttons that
// already lie outside their footer, dialog or the box that clips them, of those in view.
(() => {
  const BTN = 'button, [role="button"]';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const boxOf = el => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  // a box is kept when it is the same to within a 64th of a pixel, layout's unit
  const near = (a, b) => Math.abs(a - b) < 1 / 64;
  const within = (a, c) => a.l >= c.l - 0.5 && a.r <= c.r + 0.5 && a.t >= c.t - 0.5 && a.b <= c.b + 0.5;
  const fmt = x => `${x.w.toFixed(3)}x${x.h.toFixed(3)} at ${x.l.toFixed(3)},${x.t.toFixed(3)}`;
  const named = b => String(b.getAttribute('aria-label') || b.textContent || b.title || b.className || b.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
  // shown: drawn, not in a closed fold (whose body keeps its boxes, unseen) nor hidden
  const shown = el => el.getClientRects().length > 0 && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true }));

  // holders are the boxes b must stay inside: its footer, its dialog, the nearest ancestor that clips
  // (overflow hidden or clip: one that scrolls shows what lies past its edge by scrolling)
  function holders(b) {
    const out = [];
    const ft = b.closest('.row-btns'), m = b.closest('.modal');
    if (ft) out.push(['footer', ft]);
    if (m) out.push(['dialog', m]);
    for (let p = b.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/hidden|clip/.test(cs.overflowX + cs.overflowY)) { if (!out.some(([, e]) => e === p)) out.push(['clipping box', p]); break; }
      if (/auto|scroll/.test(cs.overflowX + cs.overflowY)) break;
    }
    return out;
  }
  const candidates = root => [...root.querySelectorAll(BTN)].filter(b => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.closest('.mo-ghost, [inert]')
    && shown(b) && b.getBoundingClientRect().width > 0 && !(window.CB.busy.is && CB.busy.is(b)));
  // spill is how far b's contents (its words, the spinner) reach past its edges, or scroll in it
  function spill(b) {
    const r = boxOf(b), range = document.createRange();
    range.selectNodeContents(b);
    const c = range.getBoundingClientRect();
    return { scroll: b.scrollWidth > b.clientWidth ? `${b.scrollWidth} > ${b.clientWidth}` : '', left: c.width && c.left < r.l - 0.5 ? r.l - c.left : 0, right: c.width && c.right > r.r + 0.5 ? c.right - r.r : 0 };
  }
  const atRest = b => ({ box: boxOf(b), spill: spill(b), inside: holders(b).filter(([, h]) => within(boxOf(b), boxOf(h))), spins: b.querySelectorAll('.ld-spin').length });
  // inInk says a spinner is drawn: shown, not see-through (its own opacity or a box it lies in), and
  // its colour not transparent
  const inInk = sp => sp.getClientRects().length > 0 && sp.getBoundingClientRect().width > 0
    && (!sp.checkVisibility || sp.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
    && !/rgba\(.*,\s*0\)$|transparent/.test(getComputedStyle(sp).color);
  // idle is what a button shows at rest that it must not: a spinner it does not say it spins with
  // (data-spins), or one of a button that says so not drawn in ink
  function idle(b, was, out) {
    const name = `at rest: ${named(b)}`;
    if (!b.hasAttribute('data-spins')) { if (was.spins) out.push(`${name}: a spinner at rest`); return; }
    if (!was.spins) out.push(`${name}: it says it spins (data-spins), but holds no spinner`);
    if ([...b.querySelectorAll('.ld-spin')].some(sp => !inInk(sp))) out.push(`${name}: its resting spinner is drawn in no ink (hidden, see-through or transparent)`);
  }

  function busyNow(b, was, how, out) {
    const now = boxOf(b), name = `${how}: ${named(b)}`;
    if (!['l', 't', 'w', 'h'].every(k => near(now[k], was.box[k]))) out.push(`${name}: its box went from ${fmt(was.box)} to ${fmt(now)}`);
    const sp = b.querySelector('.ld-spin');
    if (sp && !within(boxOf(sp), now)) out.push(`${name}: its spinner lies outside it (${fmt(boxOf(sp))} in ${fmt(now)})`);
    if (sp && /rgba\(.*,\s*0\)$|transparent/.test(getComputedStyle(sp).color)) out.push(`${name}: its spinner is drawn in no ink`);
    const s = spill(b);
    if (s.scroll && !was.spill.scroll) out.push(`${name}: its words or key overflow it (scrollWidth ${s.scroll})`);
    if (s.left > was.spill.left + 0.5 || s.right > was.spill.right + 0.5) out.push(`${name}: what it shows reaches past its edges (${s.left.toFixed(1)}px left, ${s.right.toFixed(1)}px right)`);
    for (const [kind, h] of was.inside) if (!within(now, boxOf(h))) out.push(`${name}: it leaves its ${kind}`);
  }
  function restNow(b, was, how, out) {
    const now = boxOf(b), name = `${how}, then over: ${named(b)}`;
    if (!['l', 't', 'w', 'h'].every(k => near(now[k], was.box[k]))) out.push(`${name}: its box is ${fmt(now)}, not ${fmt(was.box)} as before`);
    if (b.querySelectorAll('.ld-spin').length !== was.spins || b.classList.contains('is-busy') || b.getAttribute('aria-busy') || b.disabled) out.push(`${name}: it is not as it was (spinner, is-busy, aria-busy or off left)`);
  }

  async function check(root) {
    const out = [], bs = candidates(root), was = new Map(bs.map(b => [b, atRest(b)]));
    for (const b of bs) idle(b, was.get(b), out);
    for (const how of ['busy at once', 'busy and turned off by its page']) {
      const free = [], off = [];
      for (const b of bs) {
        CB.busy(b, new Promise(r => free.push(r)), how === 'busy at once' ? { quiet: true, delay: 0 } : { quiet: true }).catch(() => {});
        if (how !== 'busy at once' && !b.disabled) { b.disabled = true; off.push(b); }
      }
      if (how !== 'busy at once') await sleep(CB.busy.SHOW + 50);
      for (const b of bs) if (b.isConnected) busyNow(b, was.get(b), how, out);
      free.forEach(r => r());
      await sleep(CB.busy.MIN + 80);
      for (const b of off) b.disabled = false;
      for (const b of bs) if (b.isConnected) restNow(b, was.get(b), how, out);
    }
    return { buttons: bs.map(named), out };
  }
  // rest is the buttons under root that lie outside their footer, their dialog or the box that clips
  // them, as they are, not busy; one scrolled out of view (inside a box that scrolls, such as a
  // dialog's body up or down, or the Board's lanes across) is not drawn, and is left, but never one of a
  // dialog's footer, which stays in view, nor one past a dialog's side (no dialog scrolls across)
  const scrolledAway = b => {
    if (b.closest('.row-btns')) return false;
    const across = !b.closest('.modal');
    for (let p = b.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (!/auto|scroll/.test(cs.overflowX + cs.overflowY)) continue;
      const r = boxOf(b), x = boxOf(p);
      return r.t < x.t - 0.5 || r.b > x.b + 0.5 || (across && (r.l < x.l - 0.5 || r.r > x.r + 0.5));
    }
    return false;
  };
  const rest = root => [...root.querySelectorAll(BTN)].filter(b => shown(b) && !b.closest('.mo-ghost') && !scrolledAway(b))
    .flatMap(b => holders(b).filter(([, h]) => !within(boxOf(b), boxOf(h))).map(([kind]) => `${named(b)}: outside its ${kind}`));
  window.BUSYGUARD = { check, rest };
})();
