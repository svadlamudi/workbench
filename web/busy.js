// busy.js: a button shows it is working (CB.busy). While the work runs the button is aria-busy and
// takes no second click (a click on it, by pointer or key, goes nowhere); past BUSY_SHOW ms (a quick
// answer changes nothing to see) it is disabled too, and the spinner (ld-spin, app.css) takes its
// icon's place, or its key's (a dialog's ⌘↵) and goes before its words, or, where those leave it too
// little room, the words' place. The button keeps its box: its size is read from its layout (not its
// drawn box, which a dialog's entrance still scales), and the spinner and every word stay inside it.
// One wait shows one mark (the loading standard): a button whose dialog shows a wait of its own (a
// spinner beside its words, a skeleton, a meter or a bar), then or later, shows no spinner, only
// keeping its box. Once shown the spinner stays BUSY_MIN ms at least, so it never flickers. It is as it
// was once the work settles (and that least is over), the focus back on it if the disabling dropped
// it, and a failure is told as one (CB.notify.fail) unless the caller tells it.
//
// Every button that sends a change and waits is covered by one rule (auto): a request that is not a
// GET or a HEAD, made while a click on a button runs, or the first one made within AUTO_AFTER ms of
// it before any other input (a click that asks or reads first), keeps that button busy until the
// answer comes, AUTO_MAX ms at most. A button the page shows working itself (disabled or aria-busy
// already) is left to it, and its caller tells how it went, as it did before. A write sent apart
// (CB.busy.apart: the page's own bookkeeping a click sets off, as arriving in a workspace marks its
// records seen) is no button's work, and the rule leaves it.
(() => {
  const BUSY_SHOW = 150, BUSY_MIN = 300, AUTO_AFTER = 1500, AUTO_MAX = 20000;
  const state = new WeakMap();
  const BTN = 'button, [role="button"]';

  // MARKS are a wait's marks (the loading standard): marked says btn's dialog shows one of its own,
  // outside any button, so the button shows none
  const MARKS = '.ld-spin, .ld-meter, .pa-sk, .pa-sks, [data-ld-bar]';
  const hostOf = btn => btn.closest('.modal, [role="dialog"]');
  const marked = btn => {
    const host = hostOf(btn);
    return !!host && [...host.querySelectorAll(MARKS)].some(el => !el.closest(BTN) && !el.closest('.mo-ghost') && el.getClientRects().length > 0);
  };
  const px = v => parseFloat(v) || 0;
  const KEPT = ['width', 'minWidth', 'height', 'boxSizing', 'paddingLeft', 'paddingRight', 'position'];

  // spin shows btn working: disabled, and the spinner put in unless its dialog shows a wait itself,
  // then or later (marked)
  function spin(btn, s) {
    s.shown = performance.now();
    s.hadFocus = document.activeElement === btn;
    s.wasDisabled = 'disabled' in btn ? btn.disabled : null;
    if (s.wasDisabled === false) btn.disabled = true;
    const host = hostOf(btn);
    if (host) {
      s.watch = new MutationObserver(() => { if (s.spin && marked(btn)) undress(btn, s); });
      s.watch.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    }
    if (!marked(btn)) dress(btn, s);
  }

  // dress puts the spinner in, btn keeping its box (its layout size, pinned): in an icon's place (the
  // button's svg shown, or a chip's mark, .ci, hidden meanwhile) where it fits there; else before its words, in its key's room (.is-busy hides the key)
  // and, while that is too little, its side padding's down to 4px; else in its words' place, centred
  // over them (.busy-over: the words kept, unseen, so that nothing moves; the spinner in the button's ink)
  function dress(btn, s) {
    const cs = getComputedStyle(btn);
    const w = cs.width === 'auto' ? btn.offsetWidth : px(cs.width) + (cs.boxSizing === 'border-box' ? 0 : px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth));
    const h = cs.height === 'auto' ? btn.offsetHeight : px(cs.height) + (cs.boxSizing === 'border-box' ? 0 : px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth));
    s.style = Object.fromEntries(KEPT.map(k => [k, btn.style[k]]));
    // (layout sizes are whole 1/64ths of a pixel, which a computed size gives to three decimals: taken
    // back to the nearest 1/64, the box keeps its size exactly, not a 64th less or more)
    const up = n => Math.round(n * 64) / 64 + 'px';
    Object.assign(btn.style, { boxSizing: 'border-box', width: up(w), minWidth: up(w), height: up(h) });
    btn.classList.add('is-busy');
    const icon = [...btn.querySelectorAll(':scope > svg, :scope > .ic, :scope > .ci')].find(x => x.getClientRects().length > 0) || null;
    const el = document.createElement('span');
    el.className = 'ld-spin';
    el.setAttribute('aria-hidden', 'true');
    s.spin = el;
    s.icon = icon;
    if (icon) {
      const ir = icon.getBoundingClientRect(), n = Math.floor(Math.max(8, Math.min(ir.width, ir.height) || 10));
      el.style.width = el.style.height = n + 'px';
      el.style.margin = '0';
      icon.classList.add('busy-hid');
      icon.before(el);
      if (fits(btn, el)) return;
      icon.classList.remove('busy-hid');
      s.icon = null;
      el.removeAttribute('style');
    }
    el.dataset.size = 's';
    if (/flex|grid/.test(cs.display) && px(cs.columnGap) > 0) el.style.margin = '0';
    if (el.parentElement) el.remove();
    btn.prepend(el);
    if (fits(btn, el)) return;
    const pl = px(cs.paddingLeft), pr = px(cs.paddingRight);
    btn.style.paddingLeft = Math.min(pl, 4) + 'px';
    btn.style.paddingRight = Math.min(pr, 4) + 'px';
    if (fits(btn, el)) return;
    btn.style.paddingLeft = s.style.paddingLeft;
    btn.style.paddingRight = s.style.paddingRight;
    if (cs.position === 'static') btn.style.position = 'relative';
    el.style.setProperty('color', cs.color, 'important');
    btn.classList.add('busy-over');
  }
  // fits says btn holds all it shows: nothing scrolls, and the spinner and its words lie inside its box
  function fits(btn, el) {
    if (btn.scrollWidth > btn.clientWidth || btn.scrollHeight > btn.clientHeight) return false;
    const r = btn.getBoundingClientRect(), range = document.createRange();
    range.selectNodeContents(btn);
    return [el.getBoundingClientRect(), range.getBoundingClientRect()].every(x => x.left >= r.left - 0.5 && x.right <= r.right + 0.5);
  }
  // undress takes the spinner out, btn as it was but disabled
  function undress(btn, s) {
    if (!s.spin) return;
    s.spin.remove();
    s.spin = null;
    if (s.icon) s.icon.classList.remove('busy-hid');
    Object.assign(btn.style, s.style);
    btn.classList.remove('is-busy', 'busy-over');
  }

  function rest(btn, s) {
    clearTimeout(s.timer);
    clearTimeout(s.cap);
    if (s.watch) s.watch.disconnect();
    btn.removeAttribute('aria-busy');
    if (!s.shown) return;
    undress(btn, s);
    if (s.wasDisabled === false && btn.disabled) btn.disabled = false;
    const at = document.activeElement;
    if (s.hadFocus && btn.isConnected && !btn.disabled && (!at || at === document.body)) btn.focus({ preventScroll: true });
  }

  // busy keeps btn busy while work runs (a promise, or a function answering one). It answers what the
  // work answers; on a failure it says why in a toast (opts.failed, words put before the reason) and
  // answers undefined, or with opts.quiet says nothing and rejects as the work did. The same button
  // busy twice stays busy to the last end. opts.delay is how long before the spinner shows (BUSY_SHOW):
  // 0 for a button drawn anew while its work runs, which was showing it already.
  function busy(btn, work, opts = {}) {
    // a promise is followed as it is, so that the button is free again before its caller goes on
    let p;
    try { p = Promise.resolve(typeof work === 'function' ? work() : work); } catch (e) { p = Promise.reject(e); }
    if (!btn || btn.nodeType !== 1) return p;
    let s = state.get(btn);
    if (!s) {
      s = { n: 0, timer: 0, cap: 0, spin: null, shown: 0, watch: null };
      state.set(btn, s);
      btn.setAttribute('aria-busy', 'true');
      const delay = opts.delay == null ? BUSY_SHOW : opts.delay;
      if (delay <= 0 && btn.isConnected) spin(btn, s);
      else s.timer = setTimeout(() => { if (state.get(btn) === s && btn.isConnected) spin(btn, s); }, delay);
      if (opts.max) s.cap = setTimeout(() => { if (state.get(btn) === s) { s.n = 0; state.delete(btn); rest(btn, s); } }, opts.max);
    }
    s.n++;
    // the end: at once for a spinner not shown yet, else once it has been on BUSY_MIN
    const end = () => {
      if (state.get(btn) !== s || --s.n > 0) return;
      const left = s.spin ? s.shown + BUSY_MIN - performance.now() : 0;
      const done = () => { if (state.get(btn) === s && s.n <= 0) { state.delete(btn); rest(btn, s); } };
      // (a timer runs on whole milliseconds and drops a fraction: rounded up, the least is kept whole)
      if (left > 0) { clearTimeout(s.timer); s.timer = setTimeout(done, Math.ceil(left)); } else done();
    };
    return p.then(v => { end(); return v; }, e => {
      end();
      if (opts.quiet) throw e;
      const why = (e && e.message) || String(e || 'it did not go through');
      const words = opts.failed ? `${opts.failed}: ${why}` : why;
      if (window.CB && CB.notify) CB.notify.fail({ text: words });
      return undefined;
    });
  }
  const isBusy = btn => !!btn && state.has(btn);
  // apart runs fn, the writes it sends no button's
  let apartN = 0;
  function apart(fn) { apartN++; try { return fn(); } finally { apartN--; } }

  // a click on a busy button goes nowhere; a click on another one makes it the one the next write is for
  let clicked = null, clickedAt = 0, inTask = false;
  document.addEventListener('click', e => {
    const b = e.target && e.target.closest ? e.target.closest(BTN) : null;
    if (b && state.has(b)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    clicked = b;
    clickedAt = performance.now();
    inTask = !!b;
    if (b) setTimeout(() => { inTask = false; }, 0);
  }, true);
  // any other input ends the wait for the click's first write
  for (const ev of ['keydown', 'pointerdown']) document.addEventListener(ev, e => { if (!(clicked && clicked.contains(e.target))) clicked = null; }, true);

  const send = window.fetch;
  if (typeof send === 'function') {
    window.fetch = function fetchBusy(input, init) {
      const p = send.apply(this, arguments);
      const method = String((init && init.method) || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
      const b = clicked;
      if (!b || apartN || method === 'GET' || method === 'HEAD') return p;
      if (!inTask) clicked = null;
      if (!b.isConnected || (!inTask && performance.now() - clickedAt > AUTO_AFTER)) return p;
      if (!state.has(b) && (b.disabled || b.getAttribute('aria-busy') === 'true')) return p;
      busy(b, p, { quiet: true, max: AUTO_MAX }).catch(() => {});
      return p;
    };
  }

  const install = () => { if (window.CB) { window.CB.busy = busy; window.CB.busy.is = isBusy; window.CB.busy.apart = apart; window.CB.busy.SHOW = BUSY_SHOW; window.CB.busy.MIN = BUSY_MIN; } };
  install();
  document.addEventListener('DOMContentLoaded', install);
})();
