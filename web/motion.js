'use strict';
// motion.js: the one way a box changes size, its text changes, or its children come, go and move
// (CB.motion). Every call makes its change in the DOM at once and only then animates from the old
// look to the new, so nothing waits on an animation and a click lands on the final target. Nothing
// animates under reduced motion (no Web Animation is made), on a box's first paint, or on a box that
// was not in the page. A new call on a box cancels its running animation and starts from where it is.
// Speeds are the --motion-* tokens in app.css; motionutil.js is the pure half.

(() => {
  const U = motionutil;
  const running = new WeakMap();
  let forced = null;

  // reduced tells the system asks for reduced motion; reduced(true / false) holds that answer for the
  // tests, reduced(null) lets the system answer again
  function reduced(v) {
    if (v !== undefined) forced = v === null ? null : !!v;
    if (forced !== null) return forced;
    return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // tokens are the --motion-* values the sheet gives <html>, read once for its look: a read makes the
  // page work its style out (15–22 ms a switch, perf r19). Its look is its theme, its text size (its
  // style), its classes and the system's reduced motion as the sheet sees it; a change of any reads
  // them again. A sheet not loaded yet (no --motion-size) is read again on the next call.
  const TOKENS = ['fade', 'fast', 'size', 'page', 'ease'];
  const sheetReduced = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  let tokens = null, tokensFor = '';
  function css(name) {
    const root = document.documentElement;
    const look = [root.dataset.theme, root.getAttribute('style'), root.className, !!(sheetReduced && sheetReduced.matches)].join('\n');
    if (tokens && look === tokensFor) return tokens[name];
    const cs = getComputedStyle(root), read = Object.fromEntries(TOKENS.map(k => [k, cs.getPropertyValue('--motion-' + k).trim()]));
    tokens = read.size ? read : null;
    tokensFor = look;
    return read[name];
  }

  // speed is a token's time in ms, its own value when the sheet reads 0 for reduced motion that a
  // test turned off; ease is the one curve
  const speed = name => U.ms(css(name)) || U.SPEEDS[name];
  const ease = () => css('ease') || U.EASE;

  // sized is when an ease of a box's height or width last started (performance.now()), for sizedSince
  const sized = new WeakMap();
  const sizing = a => { const k = a.effect && a.effect.getKeyframes()[0]; return !!k && ('height' in k || 'width' in k); };
  function track(el, anims) {
    const live = anims.filter(Boolean);
    if (!live.length) return live;
    if (live.some(sizing)) sized.set(el, performance.now());
    running.set(el, (running.get(el) || []).concat(live));
    for (const a of live) a.finished.then(() => forget(el, a), () => forget(el, a));
    return live;
  }
  function forget(el, a) { const list = (running.get(el) || []).filter(x => x !== a); if (list.length) running.set(el, list); else running.delete(el); }
  function cancel(el) { for (const a of running.get(el) || []) a.cancel(); running.delete(el); }
  // slides are the animations move makes, sizes the ones resize makes: a new one restarts its kind
  // from where the box is, while whatever else the box has running (its entry, a pop) goes on
  const slides = new WeakSet(), sizes = new WeakSet();
  function cancelOf(el, kind) { for (const a of running.get(el) || []) if (kind.has(a)) { a.cancel(); forget(el, a); } }
  const cancelSlides = el => cancelOf(el, slides);

  // carry hands what a box had running to the box drawn anew in its place (a page that redraws by
  // markup in the middle of an entry, a pop or a tint): they go on, on the new one, from where they are
  function carry(from, to) {
    if (!from || !to || from === to) return [];
    const list = running.get(from) || [];
    running.delete(from);
    for (const a of list) a.effect.target = to;
    return track(to, list);
  }

  // first tells this call is the box's first paint (not in the page, or never seen by the helper),
  // and marks it seen; callers ask it before reduced(), so a box changed under reduced motion is seen
  // once motion is on again
  function first(el) {
    const seen = el.isConnected && el.hasAttribute('data-mo');
    if (el.isConnected && !seen) el.setAttribute('data-mo', '');
    return !seen;
  }

  // seen marks boxes in the page as painted: a box drawn by markup whose part a later answer fills
  // (a hover card's activity lines, once read) animates that change, its first paint being past
  function seen(...els) { for (const el of els) if (el) first(el); }

  // box is el's layout box, its border box as a width or height keyframe sets it, an ease of either
  // running counted: a transform on it or its parents (a dialog's entrance scale) does not change
  // it. An inline box, or one not laid out, is read from the screen.
  function box(el, also = []) {
    const cs = getComputedStyle(el), px = v => (/px$/.test(v) ? parseFloat(v) : NaN), sum = keys => keys.reduce((n, k) => n + (parseFloat(cs[k]) || 0), 0);
    let w = px(cs.width), h = px(cs.height);
    if (cs.boxSizing !== 'border-box') {
      w += sum(['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth']);
      h += sum(['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth']);
    }
    if (cs.display === 'inline' || !Number.isFinite(w) || !Number.isFinite(h)) { const r = el.getBoundingClientRect(); w = r.width; h = r.height; }
    return { w, h, also: Object.fromEntries(also.map(k => [k, parseFloat(cs[k]) || 0])) };
  }

  // resize runs mutate and eases el from its old width and height to its new ones over
  // --motion-size; opts.also names more numeric properties to ease with it ('marginLeft'), and
  // opts.from gives the old look of a box drawn anew ({w, h, also}); opts.clip clips its content to
  // it as it eases (a panel whose rows leave as ghosts), and opts.hold styles it keeps for the ease's
  // length ({flexShrink: '0'}: a flex item not squeezed below its eased size). A box its layout
  // centres grows from its centre, since both its edges ease. Answers the animations made.
  function resize(el, mutate, opts = {}) {
    if (!el) { if (mutate) mutate(); return []; }
    const also = opts.also || [], fresh = opts.from ? !el.isConnected : first(el), quiet = reduced() || fresh;
    const before = quiet ? null : opts.from || box(el, also);
    cancelOf(el, sizes);
    if (mutate) mutate();
    if (quiet || !el.isConnected) return [];
    const p = U.plan(before, box(el, also), also), keys = Object.keys(p);
    if (!keys.length) return [];
    const frame = i => Object.assign({ boxSizing: 'border-box' }, opts.clip ? { overflow: 'clip' } : {}, opts.hold || {}, ...keys.map(k => ({ [k]: p[k][i] + 'px' })));
    const size = el.animate([frame(0), frame(1)], { duration: speed('size'), easing: ease() });
    sizes.add(size);
    return track(el, [size]);
  }

  // text sets el's words and cross-fades them in from 0.35 over --motion-fade, while opts.box (el
  // itself unless given; null for none) eases to its new size. Nothing when the words are the same.
  // opts.html sets markup instead (crumbs with their icon), the same when it is what this last set
  // and no one has changed since: the page's own serialization of it is not news. opts.was gives
  // the words of a box drawn anew (a page that redraws by markup) as it had them in the last drawing:
  // it is no first paint, and it changes from those.
  const marked = new WeakMap();
  function same(el, s, html) {
    if (!html) return el.textContent === s;
    const was = marked.get(el);
    return was ? was.s === s && was.dom === el.innerHTML : el.innerHTML === s;
  }
  function text(el, str, opts = {}) {
    const s = String(str == null ? '' : str), html = !!opts.html;
    if (el && opts.was != null && el.isConnected && !html) { el.textContent = String(opts.was); el.setAttribute('data-mo', ''); }
    if (!el || same(el, s, html)) return [];
    const set = html ? () => { el.innerHTML = s; marked.set(el, { s, dom: el.innerHTML }); } : () => { el.textContent = s; };
    const sized = 'box' in opts ? opts.box : el, fresh = first(el), quiet = reduced() || fresh;
    if (quiet) { if (sized) first(sized); set(); return []; }
    if (sized !== el) cancel(el);
    const anims = sized ? resize(sized, set, opts) : (set(), []);
    if (!el.isConnected) return anims;
    return anims.concat(track(el, [el.animate([{ opacity: U.FADE_FROM }, { opacity: 1 }], { duration: speed('fade'), easing: ease() })]));
  }

  // count sets a number in tabular figures and cross-fades it; its box never resizes. opts.was as
  // for text: the number a box drawn anew had.
  function count(el, n, opts = {}) {
    if (!el) return [];
    el.classList.add('mo-n');
    return text(el, n, { box: null, was: opts.was });
  }

  // tint eases el's colours from was (computed values it had, {borderColor: …}, as a box drawn anew
  // had them in the last drawing) to the ones it has now over --motion-fast. Nothing that did not change.
  function tint(el, was) {
    if (!el || !was || !el.isConnected || reduced()) return [];
    const cs = getComputedStyle(el), keys = Object.keys(was).filter(k => was[k] && was[k] !== cs[k]);
    if (!keys.length) return [];
    const from = Object.fromEntries(keys.map(k => [k, was[k]])), to = Object.fromEntries(keys.map(k => [k, cs[k]]));
    return track(el, [el.animate([from, to], { duration: speed('fast'), easing: ease() })]);
  }

  // spot is the arrival cue: a box you were just taken to (a job's Open, landed on the line its tab
  // draws it in) holds the selection's fill a moment and eases back to its own over seven page
  // beats, as a review comment jumped to flashes, so the eye finds it. A box drawn anew in its place
  // takes it on through carry.
  function spot(el) {
    if (!el || !el.isConnected || reduced()) return [];
    const cs = getComputedStyle(el), fill = cs.getPropertyValue('--sel').trim();
    if (!fill) return [];
    cancel(el);
    const a = el.animate([{ backgroundColor: fill }, { backgroundColor: fill, offset: 0.35 }, { backgroundColor: cs.backgroundColor }], { duration: speed('page') * 7, easing: ease() });
    a.id = 'mo-spot';
    return track(el, [a]);
  }

  // enter brings a box just put in the page in: opacity 0 and opts.dy px (-4 by default: from above;
  // 6 for a toast from below) to its place over --motion-fast, and its height from 0 over
  // --motion-size so its neighbours slide (opts.grow false for one laid over the page: a sheet, a
  // dialog). opts.axis 'x' grows its width instead, for a chip in a row. opts.scale starts it that
  // much smaller (a badge: 0.6), on the 'scale' property so its own transform stays.
  // shift is a slide of d px on the 'translate' property, which adds to a box's own transform (a
  // dialog's translateX(-50%) centring) where 'transform' would replace it
  const shift = (d, x) => (x ? `${d}px 0` : `0 ${d}px`);

  function enter(el, opts = {}) {
    if (!el || !el.isConnected || reduced()) return [];
    cancel(el);
    el.setAttribute('data-mo', '');
    const dy = opts.dy == null ? -4 : opts.dy, x = opts.axis === 'x', sc = opts.scale ? [{ scale: String(opts.scale) }, { scale: '1' }] : [{}, {}];
    const anims = [el.animate([{ opacity: 0, translate: shift(dy, x), ...sc[0] }, { opacity: 1, translate: '0 0', ...sc[1] }], { duration: speed('fast'), easing: ease() })];
    if (opts.grow !== false) {
      const r = el.getBoundingClientRect(), k = x ? 'width' : 'height', n = x ? r.width : r.height;
      if (n > 0) anims.push(el.animate([{ [k]: '0px', overflow: 'clip', boxSizing: 'border-box' }, { [k]: n + 'px', overflow: 'clip', boxSizing: 'border-box' }], { duration: speed('size'), easing: ease() }));
    }
    return track(el, anims);
  }

  // gone runs fn once the last of anims has finished or been cancelled, or once their time is up
  // should no frame come to finish them: a hidden tab draws none, so a ghost waiting on its finish
  // alone stood at its first frame, whole, until the tab showed again (and every redraw meanwhile left
  // one more); the page's timers still run there.
  const LATE = 50;
  function gone(anims, fn) {
    let done = false, timer = 0;
    const once = () => { if (!done) { done = true; clearTimeout(timer); fn(); } };
    timer = setTimeout(once, Math.max(0, ...anims.map(a => a.effect.getComputedTiming().endTime)) + LATE);
    anims[anims.length - 1].finished.then(once, once);
  }

  // leave takes a box out: it stays where it is as a ghost no one can click or read (inert,
  // aria-hidden) while it fades and its height (opts.axis 'x': width) closes so its neighbours
  // slide, then it goes and done runs. opts.scale shrinks it to that as it fades (a badge: 0.6).
  // opts.back plays its enter backwards, the same curve run in reverse: a box that came in fast and
  // settled holds a moment and then goes, where the forward curve would take most of it in the first
  // frame and read as a cut (a hover card, W65-6). Under reduced motion it goes at once.
  function leave(el, done, opts = {}) {
    const end = () => { if (el) el.remove(); if (done) done(); };
    if (!el || !el.isConnected || reduced()) { end(); return []; }
    cancel(el);
    el.inert = true;
    el.setAttribute('aria-hidden', 'true');
    el.classList.add('mo-ghost');
    const x = opts.axis === 'x', r = el.getBoundingClientRect(), dy = opts.dy == null ? -4 : opts.dy;
    const sc = opts.scale ? [{ scale: '1' }, { scale: String(opts.scale) }] : [{}, {}];
    const out = [{ opacity: 1, translate: '0 0', ...sc[0] }, { opacity: 0, translate: shift(dy, x), ...sc[1] }];
    const fade = el.animate(opts.back ? [...out].reverse() : out, { duration: speed('fast'), easing: ease(), fill: 'forwards', direction: opts.back ? 'reverse' : 'normal' });
    const anims = [fade];
    if (opts.grow !== false) {
      const k = x ? 'width' : 'height', n = x ? r.width : r.height, s = x ? ['Left', 'Right'] : ['Top', 'Bottom'];
      const shut = Object.fromEntries([[k, '0px'], ...s.flatMap(e => [['margin' + e, '0px'], ['padding' + e, '0px'], ['border' + e + 'Width', '0px']])]);
      anims.push(el.animate([{ [k]: n + 'px', overflow: 'clip', boxSizing: 'border-box' }, { ...shut, overflow: 'clip', boxSizing: 'border-box' }], { duration: speed('size'), easing: ease(), fill: 'forwards' }));
    }
    gone(anims, end);
    return track(el, anims);
  }

  // dismiss is leave for an overlay the app looks up while it is open (a dialog, a sheet, the ⌘J
  // or ⌘K box, the Map, their scrims): call it just before the overlay is removed or hidden as ever.
  // It leaves a frozen copy where the overlay is (its look set inline, inert, aria-hidden, without
  // its ids or the classes opts.drop, default modal, modal-back and pal-back, by which the app asks whether a
  // dialog is open) that fades and slides opts.dy px (-6) over --motion-fast, then goes. The overlay
  // itself goes at once, so a key, an Esc or a reopen right after finds none open. opts.back has the
  // copy leave as leave's opts.back does, its enter backwards. Under reduced motion, or for an overlay
  // not shown, it does nothing. Returns the copy's animations.
  const DROP = ['modal', 'modal-back', 'pal-back'];
  function dismiss(el, opts = {}) {
    if (!el || !el.isConnected || reduced()) return [];
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.display === 'none' || cs.visibility === 'hidden') return [];
    const copy = el.cloneNode(true);
    for (const p of cs) copy.style.setProperty(p, cs.getPropertyValue(p));
    for (const [k, v] of [['inset', 'auto'], ['position', 'fixed'], ['left', r.left + 'px'], ['top', r.top + 'px'], ['width', r.width + 'px'], ['height', r.height + 'px'],
      ['margin', '0'], ['transform', 'none'], ['translate', 'none'], ['max-height', 'none'], ['max-width', 'none'], ['min-height', '0'], ['min-width', '0']]) copy.style.setProperty(k, v);
    for (const n of [copy, ...copy.querySelectorAll('[id]')]) n.removeAttribute('id');
    copy.classList.remove(...(opts.drop || DROP));
    copy.classList.add('mo-ghost', 'mo-copy');
    copy.inert = true;
    copy.setAttribute('aria-hidden', 'true');
    el.after(copy);
    const dy = opts.dy == null ? -6 : opts.dy;
    if (opts.back) return leave(copy, null, { grow: false, dy, back: true });
    const fade = copy.animate([{ opacity: +cs.opacity || 1, translate: '0 0' }, { opacity: 0, translate: shift(dy, false) }], { duration: speed('fast'), easing: ease(), fill: 'forwards' });
    gone([fade], () => copy.remove());
    return track(copy, [fade]);
  }

  // glide moves a box laid over the page (a hover card gone to the next avatar) from the box it had
  // (from: a DOMRect-like) to where it is now, its place on the 'translate' property and its size
  // with its content clipped to it, over --motion-size; its content, the next one's, comes in from
  // FADE_FROM over --motion-fade, as text does. Nothing under reduced motion or for a box not shown.
  function glide(el, from) {
    if (!el || !from || !el.isConnected || reduced()) return [];
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return [];
    const dx = from.left - r.left, dy = from.top - r.top, p = U.plan({ w: from.width, h: from.height, also: {} }, box(el), []);
    cancel(el);
    el.setAttribute('data-mo', '');
    const at = i => (i ? '0 0' : `${dx}px ${dy}px`);
    const frame = i => Object.assign({ translate: at(i), overflow: 'clip', boxSizing: 'border-box' }, ...Object.keys(p).map(k => ({ [k]: p[k][i] + 'px' })));
    const anims = [el.animate([frame(0), frame(1)], { duration: speed('size'), easing: ease() })];
    sizes.add(anims[0]);
    for (const c of el.children) anims.push(...track(c, [c.animate([{ opacity: U.FADE_FROM }, { opacity: 1 }], { duration: speed('fade'), easing: ease() })]));
    return track(el, anims.slice(0, 1)).concat(anims.slice(1));
  }

  // reveal shows a box that just took another place (a pane maximized over the others, or restored)
  // moving from the place it had (from, the old box, a DOMRect-like) over --motion-size. Grown, its
  // clip opens from the old box to its whole box; shrunk, a shutter in its colour closes from the
  // old box onto it over what it uncovers. Its content is laid out at its new size at once and
  // never stretched.
  function reveal(el, from) {
    if (!el || !from || !el.isConnected || reduced()) return [];
    const r = el.getBoundingClientRect();
    const inset = [from.top - r.top, r.right - from.right, r.bottom - from.bottom, from.left - r.left].map(n => Math.max(0, n));
    if (inset.every(n => n < 1)) return shutter(el, from, r);
    cancel(el);
    el.setAttribute('data-mo', '');
    return track(el, [el.animate([{ clipPath: `inset(${inset.map(n => n + 'px').join(' ')})` }, { clipPath: 'inset(0px)' }], { duration: speed('size'), easing: ease() })]);
  }

  // shutter is reveal's way back: a box with el's fill over from (the place el left), with a hole
  // where el now is, whose outer edge closes onto the hole; it is no one's to click or read, and goes
  // when it ends or el's motion is cancelled.
  function shutter(el, from, r) {
    const ring = (x0, y0, x1, y1) => `${x0}px ${y0}px, ${x1}px ${y0}px, ${x1}px ${y1}px, ${x0}px ${y1}px, ${x0}px ${y0}px`;
    const w = from.width, h = from.height, hole = [r.left - from.left, r.top - from.top, r.right - from.left, r.bottom - from.top];
    if (hole[0] < 1 && hole[1] < 1 && w - hole[2] < 1 && h - hole[3] < 1) return [];
    const z = parseInt(getComputedStyle(el).zIndex, 10), box = document.createElement('div');
    box.className = 'mo-shutter';
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, { position: 'fixed', left: from.left + 'px', top: from.top + 'px', width: w + 'px', height: h + 'px', pointerEvents: 'none', zIndex: String(Number.isNaN(z) ? 12 : z), background: fillOf(el) });
    document.body.appendChild(box);
    const clip = o => `polygon(evenodd, ${ring(...o)}, ${ring(...hole)})`;
    const a = box.animate([{ clipPath: clip([0, 0, w, h]) }, { clipPath: clip(hole) }], { duration: speed('size'), easing: ease() });
    gone([a], () => box.remove());
    cancel(el);
    return track(el, [a]);
  }
  // fillOf is the colour a box shows: its own background, else its nearest painted ancestor's
  function fillOf(el) {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      if (c && c !== 'transparent' && !/,\s*0\)$/.test(c)) return c;
    }
    return 'var(--bg)';
  }

  // list runs mutate on a container and moves its kept children (keyOf(child): a key, or '' for one
  // that is not in the list) from their old places to their new over --motion-size, brings new ones
  // in and lets gone ones leave as ghosts at their old place. A child drawn anew carries on what its
  // old self had running. opts.box eases a box's size with it
  // (the container, say). More than 60 children, or the container's first paint: mutate only.
  function list(container, mutate, keyOf, opts = {}) {
    if (!container) { if (mutate) mutate(); return []; }
    const fresh = first(container), quiet = reduced() || fresh;
    const places = () => {
      const base = container.getBoundingClientRect(), out = {}, nodes = {};
      for (const c of container.children) {
        if (c.classList.contains('mo-ghost')) continue;
        const k = keyOf(c);
        if (!k) continue;
        const r = c.getBoundingClientRect();
        out[k] = { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
        nodes[k] = c;
      }
      return { out, nodes };
    };
    const was = quiet ? null : places();
    const big = !!was && !U.listable(Object.keys(was.out).length);
    if (quiet || big) {
      if (opts.box && opts.box !== container) first(opts.box);
      mutate();
      return [];
    }
    for (const c of container.children) cancelSlides(c);
    const anims = opts.box ? resize(opts.box, mutate, opts) : (mutate(), []);
    if (!container.isConnected) return anims;
    // what a child drawn anew carries on is part of where it shows: measured again with it
    let now = places();
    if (Object.keys(now.nodes).filter(k => was.nodes[k] && was.nodes[k] !== now.nodes[k] && carry(was.nodes[k], now.nodes[k]).length).length) now = places();
    if (!U.listable(Object.keys(now.out).length)) return anims;
    const m = U.moves(was.out, now.out), dur = speed('size'), curve = ease();
    for (const { key, dx, dy } of m.kept) {
      const slide = now.nodes[key].animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: dur, easing: curve });
      slides.add(slide);
      anims.push(...track(now.nodes[key], [slide]));
    }
    for (const key of m.added) anims.push(...enter(now.nodes[key], { grow: false }));
    for (const key of m.gone) if (!was.nodes[key].isConnected) anims.push(...ghostOut(container, was.nodes[key], was.out[key]));
    return anims;
  }

  // ghostOut leaves a copy of node, gone from container, at its old place there (at: its box against
  // the container's) and lets it leave as a ghost
  function ghostOut(container, node, at) {
    const held = container.style.position, ghost = node.cloneNode(true);
    ghost.removeAttribute('id');
    Object.assign(ghost.style, { position: 'absolute', left: at.x - container.clientLeft + container.scrollLeft + 'px', top: at.y - container.clientTop + container.scrollTop + 'px', width: at.w + 'px', height: at.h + 'px', margin: '0' });
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.appendChild(ghost);
    return leave(ghost, () => { if (!container.querySelector(':scope > .mo-ghost')) container.style.position = held; }, { grow: false });
  }

  // move is list across containers: the boxes under scope that match opts.selector, keyed by keyOf,
  // move from their old place on the screen to their new whatever parent they are in after mutate (a
  // Board card that changed lane slides from its old lane to its new one, and the cards of both lanes
  // close up and make room), on the 'translate' property so a box's own transform stays. Boxes
  // drawn anew are matched by key. New ones come in; gone ones leave as ghosts in the parent they
  // had, while it is in the page, or else in opts.place(that parent): its successor in a drawing
  // made anew (a rail section's list). A box drawn anew carries on what its old self had running,
  // and a ghost still leaving from a last move goes to opts.place(its parent) too. Only boxes on
  // screen before or after count: more than LIST_MAX of them, the scope's first paint or reduced
  // motion, mutate only.
  function move(scope, mutate, keyOf, opts = {}) {
    if (!scope || !opts.selector) { if (mutate) mutate(); return []; }
    const fresh = first(scope), quiet = reduced() || fresh;
    const onScreen = r => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    const places = () => {
      const out = {}, nodes = {}, parents = {};
      for (const el of scope.querySelectorAll(opts.selector)) {
        if (el.closest('.mo-ghost')) continue;
        const k = keyOf(el);
        if (!k) continue;
        const r = el.getBoundingClientRect();
        out[k] = { x: r.left, y: r.top, w: r.width, h: r.height, seen: onScreen(r) };
        nodes[k] = el;
        parents[k] = el.parentElement;
      }
      return { out, nodes, parents };
    };
    const was = quiet ? null : places();
    if (quiet || !U.listable(Object.values(was.out).filter(b => b.seen).length)) { mutate(); return []; }
    for (const el of Object.values(was.nodes)) cancelSlides(el);
    const leaving = opts.place ? [...scope.querySelectorAll('.mo-ghost:not(.mo-copy)')].map(g => [g, g.parentElement]) : [];
    mutate();
    if (!scope.isConnected) return [];
    for (const [g, p] of leaving) {
      const to = !g.isConnected && p && !p.isConnected ? opts.place(p) : null;
      if (!to) continue;
      if (getComputedStyle(to).position === 'static') to.style.position = 'relative';
      to.appendChild(g);
    }
    let now = places();
    if (Object.keys(now.nodes).filter(k => was.nodes[k] && was.nodes[k] !== now.nodes[k] && carry(was.nodes[k], now.nodes[k]).length).length) now = places();
    const shown = k => (was.out[k] && was.out[k].seen) || (now.out[k] && now.out[k].seen);
    if (!U.listable(Object.keys({ ...was.out, ...now.out }).filter(shown).length)) return [];
    const m = U.moves(was.out, now.out), dur = speed('size'), curve = ease(), anims = [];
    for (const { key, dx, dy } of m.kept) {
      if (!shown(key) || (!dx && !dy)) continue;
      const el = now.nodes[key], slide = el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: dur, easing: curve });
      cancelSlides(el);
      slides.add(slide);
      anims.push(...track(el, [slide]));
    }
    if (opts.enter !== false) for (const key of m.added) if (shown(key)) anims.push(...enter(now.nodes[key], { grow: false }));
    for (const key of m.gone) {
      const node = was.nodes[key], had = was.parents[key];
      const parent = had && !had.isConnected && opts.place ? opts.place(had) : had;
      if (node.isConnected || !parent || !parent.isConnected || !was.out[key].seen) continue;
      const base = parent.getBoundingClientRect(), at = was.out[key];
      anims.push(...ghostOut(parent, node, { x: at.x - base.left, y: at.y - base.top, w: at.w, h: at.h }));
    }
    return anims;
  }

  window.CB = window.CB || {};
  // sizedSince says whether an ease of el's height or width started at or after t (performance.now()):
  // a dialog whose content grew or shrank by itself adds no ease of its own (modal.js)
  const sizedSince = (el, t) => !!el && (sized.get(el) ?? -Infinity) >= t;
  // tracks runs mutate and eases the columns of the grids els from their old widths to their new over
  // --motion-size, every grid in step: a board whose rows share their columns (its header and each of
  // its lanes) folding or resizing one, so that no row moves on its own. A grid's tracks are read as
  // the px they come to, fr and minmax laid out; a grid whose count of columns changed just changes.
  function tracks(els, mutate) {
    const cols = e => getComputedStyle(e).gridTemplateColumns;
    const before = reduced() ? [] : [...els].filter(e => e && e.isConnected).map(e => [e, cols(e)]);
    for (const [e] of before) cancelOf(e, sizes);
    if (mutate) mutate();
    const anims = [];
    for (const [e, was] of before) {
      const now = e.isConnected ? cols(e) : '';
      if (!now || now === was || now.split(' ').length !== was.split(' ').length) continue;
      const a = e.animate([{ gridTemplateColumns: was }, { gridTemplateColumns: now }], { duration: speed('size'), easing: ease() });
      sizes.add(a);
      anims.push(...track(e, [a]));
    }
    return anims;
  }

  CB.motion = { resize, tracks, text, count, tint, spot, carry, enter, leave, dismiss, list, move, reveal, glide, seen, reduced, speed, sizedSince, box: el => { const b = box(el); return { w: b.w, h: b.h }; } };
})();
