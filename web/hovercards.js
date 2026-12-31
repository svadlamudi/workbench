'use strict';
// hovercards.js (NAV): the hover card (CB.hoverCards) of the workspace preview (railpreview.js) and
// the anvil's list (anvilcard.js), a regular hover. A card opens once the pointer rests on its anchor
// (hoverutil.OPEN_DELAY), sits beside it and follows it when the page scrolls or redraws. It closes
// as soon as the pointer is off the anchor and the card, unless it is on its straight way into the
// card (hoverutil.toCard). Onto another anchor it shows that one's card at once, also just after a
// card closed (hoverutil.WARM). Esc, a press outside the card and a drag close it; a card the
// keyboard opened (pinned) or one holding a focused text field stays until then. A press on an
// anchor (a click to switch to it) drops its card, shown or about to be, and that anchor opens none
// until the pointer has left it and come back (Z8-03).
(() => {
  const CB = window.CB;
  const H = hoverutil;
  let point = null, cur = null, want = null, timer = 0, closedAt = 0, pressed = '';

  const rectOf = n => n.getBoundingClientRect();
  const M = () => (CB.motion && !CB.motion.reduced() ? CB.motion : null);

  function cardEl() {
    let el = document.getElementById('hov1');
    if (!el) {
      el = document.createElement('div');
      el.id = 'hov1';
      el.className = 'hovcard hidden';
      document.body.appendChild(el);
      if (window.wordclip) wordclip.watch(el); // its names and titles cut where a word ends (wordclip.js)
    }
    return el;
  }

  // anchor is the shown card's anchor, the same element again after a redraw; null once it is gone.
  function anchor() {
    if (!cur.anchor.isConnected && cur.refind) cur.anchor = cur.refind() || cur.anchor;
    return cur.anchor.isConnected ? cur.anchor : null;
  }

  // mark marks an anchor whose card shows; one that says aria-expanded (the anvil) says it opened,
  // and which element its card is, to a screen reader too
  function mark(a, on) {
    a.toggleAttribute('data-hov-open', on);
    if (!a.hasAttribute('aria-expanded')) return;
    a.setAttribute('aria-expanded', String(on));
    if (on) a.setAttribute('aria-controls', cardEl().id); else a.removeAttribute('aria-controls');
  }

  // position puts the card beside its anchor; false when the anchor is gone, or when the window has
  // no room for the card anywhere off its anchor (W134c: it would cover what it was opened from, its
  // tooltips and buttons), unless the keyboard asked for it (pinned)
  function position() {
    const a = anchor();
    if (!a) return false;
    mark(a, true);
    const at = H.place(rectOf(a), { w: cur.el.offsetWidth, h: cur.el.offsetHeight }, { w: innerWidth, h: innerHeight }, cur.side);
    if (!at.side && !cur.pinned) return false;
    cur.el.style.left = at.x + 'px';
    cur.el.style.top = at.y + 'px';
    return true;
  }

  // close closes the card: it leaves as it came, its enter played backwards (CB.motion.dismiss with
  // back: a copy through CB.motion.leave, W65-6), the element itself empty at once. warm: the pointer
  // went on, so the next anchor it rests on opens at once.
  function close(warm = false) {
    clearTimeout(timer);
    if (!cur) return;
    if (M()) M().dismiss(cur.el, { dy: -4, drop: ['hovcard'], back: true });
    cur.el.classList.add('hidden');
    cur.el.textContent = '';
    mark(cur.anchor, false);
    cur = null;
    closedAt = warm ? Date.now() : 0;
  }
  const dismiss = () => { want = null; close(); };

  // open shows content beside anchor now: {key, side, cls, refind, pinned}. A card opens fading and
  // settling into place; one that replaces the card shown (the pointer gone on to the next anchor)
  // glides from where that one was, its height easing, and its content comes in (W65).
  function open(at, content, { key = '', side = 'right', cls = '', refind = null, pinned = false } = {}) {
    if (!at || !content) return false;
    const el = cardEl(), from = cur && M() && el.className === 'hovcard ' + cls ? rectOf(el) : null;
    if (from) { clearTimeout(timer); mark(cur.anchor, false); } else close();
    el.className = 'hovcard ' + cls;
    el.textContent = '';
    el.appendChild(content);
    cur = { el, anchor: at, key: String(key), side, refind, pinned };
    if (!position()) { close(); return false; }
    if (M()) { if (from) M().glide(el, from); else M().enter(el, { grow: false }); }
    if (CB.shell && CB.shell.pop) CB.shell.pop.hide();
    return true;
  }

  function show(w) {
    const t = w.trigger.isConnected ? w.trigger : w.refind();
    const content = t && w.spec.build(t);
    if (!content) { want = null; return; }
    open(w.spec.anchorOf(t), content, { key: w.key, side: w.spec.side, cls: w.spec.cls, refind: () => { const x = w.refind(); return x ? w.spec.anchorOf(x) : null; } });
  }

  const typing = () => { const a = document.activeElement; return !!a && cur.el.contains(a) && a.matches('input, textarea'); };
  const heading = a => !!a && H.toCard(point, rectOf(a), rectOf(cur.el));
  const held = () => { const a = anchor(); return cur.pinned || typing() || H.inRect(point, rectOf(cur.el), H.PAD) || (!!a && H.inRect(point, rectOf(a))) || heading(a); };

  // decide follows the pointer: on another anchor, that one's card at once unless the pointer is on
  // its way into the card shown; off the anchor and the card, closed.
  function decide() {
    if (!cur) return;
    const on = want && want.key !== cur.key && want.trigger.isConnected && H.inRect(point, rectOf(want.trigger));
    if (on && !heading(anchor())) show(want);
    else if (!held()) close(true);
  }

  // attach opens a card for the element under selector inside container when the pointer rests on
  // it: key(el) names the card, build(el) is its content, anchorOf(el) what it sits beside.
  function attach(container, selector, { key, build, anchorOf = a => a, side = 'right', cls = '', enabled = () => true } = {}) {
    const spec = { build, anchorOf, side, cls };
    const find = e => { const t = e.target.closest && e.target.closest(selector); return t && container.contains(t) ? t : null; };
    // the same element after a redraw: the one of that key, of the same kind when several have it
    const refind = (k, was) => () => { const all = [...container.querySelectorAll(selector)].filter(t => key(t) === k); return all.find(t => t.className === was.className) || all[0] || null; };
    container.addEventListener('mousedown', e => {
      const t = find(e), k = t ? key(t) : '';
      if (!k) return;
      pressed = k;
      clearTimeout(timer);
      want = null;
      if (cur && cur.key === k) close();
    }, true);
    container.addEventListener('mouseover', e => {
      const t = find(e), k = t && enabled(t) ? key(t) : '';
      if (!k || k === pressed) return;
      if (want && want.key === k) { want.trigger = t; return; }
      want = { key: k, trigger: t, spec, refind: refind(k, t) };
      clearTimeout(timer);
      if (cur) { if (cur.key !== k && !heading(anchor())) show(want); }
      else if (Date.now() - closedAt < H.WARM) show(want);
      else timer = setTimeout(w => { if (want === w && !cur) show(w); }, H.OPEN_DELAY, want);
    });
    container.addEventListener('mouseout', e => {
      const t = find(e);
      if (t && pressed === key(t) && !t.contains(e.relatedTarget)) pressed = '';
      if (!t || !want || want.trigger !== t || t.contains(e.relatedTarget)) return;
      want = null;
      clearTimeout(timer);
      decide();
    });
  }

  document.addEventListener('mousemove', e => { point = { x: e.clientX, y: e.clientY }; decide(); }, true);
  document.documentElement.addEventListener('mouseleave', () => { point = null; want = null; decide(); });
  document.addEventListener('mousedown', e => { if (cur && !cur.el.contains(e.target)) dismiss(); }, true);
  document.addEventListener('dragstart', dismiss, true);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !cur) return;
    e.preventDefault();
    e.stopPropagation();
    dismiss();
  }, true);
  const sync = () => { if (cur && !position()) close(); };
  document.addEventListener('scroll', sync, true);
  addEventListener('resize', sync);

  const flat = t => String(t || '').replace(/\s+/g, ' ').trim();

  CB.hoverCards = {
    attach, open, sync, closeAll: dismiss,
    // cancel drops a card about to open
    cancel: () => { clearTimeout(timer); want = null; },
    // shown is the key of the card shown, '' when none; cls narrows it to a kind of card
    shown: (cls = '') => (cur && (!cls || cur.el.classList.contains(cls)) ? cur.key : ''),
    // says: a card is open and its words hold text, as whole words (W134e): a tooltip that would only
    // repeat it gives way to it (tips.js), one with words of its own still shows
    says(text) {
      const words = flat(text);
      if (!cur || !words) return false;
      // the card's words, its text nodes apart (its blocks' words do not run together, as in textContent)
      const all = [], walk = document.createTreeWalker(cur.el, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) all.push(walk.currentNode.nodeValue);
      return new RegExp(`(^|[^\\p{L}\\p{N}])${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(flat(all.join(' ')));
    },
  };
})();
