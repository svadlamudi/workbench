// busy.js: a button shows it is working (CB.busy). While the work runs the button is aria-busy and
// takes no second click (a click on it, by pointer or key, goes nowhere); past BUSY_SHOW ms (a quick
// answer changes nothing to see) it is disabled too, and the spinner (ld-spin, app.css) takes its
// icon's place, or goes before its words, the button keeping its width. Once shown the spinner stays
// BUSY_MIN ms at least, so it never flickers. It is as it was once the work settles (and that
// least is over), the focus back on it if the disabling dropped it, and a failure is told in a toast
// (CB.toast) unless the caller tells it.
//
// Every button that sends a change and waits is covered by one rule (auto): a request that is not a
// GET or a HEAD, made while a click on a button runs, or the first one made within AUTO_AFTER ms of
// it before any other input (a click that asks or reads first), keeps that button busy until the
// answer comes, AUTO_MAX ms at most. A button the page shows working itself (disabled or aria-busy
// already) is left to it, and its caller tells how it went, as it did before.
(() => {
  const BUSY_SHOW = 150, BUSY_MIN = 300, AUTO_AFTER = 1500, AUTO_MAX = 20000;
  const state = new WeakMap();
  const BTN = 'button, [role="button"]';

  // spin puts the spinner in: in an icon's place (the button's svg, hidden meanwhile), else before
  // its words, its side padding giving the spinner's room so that its width does not change
  function spin(btn, s) {
    const r = btn.getBoundingClientRect(), cs = getComputedStyle(btn);
    s.style = { width: btn.style.width, paddingLeft: btn.style.paddingLeft, paddingRight: btn.style.paddingRight, overflow: btn.style.overflow, textOverflow: btn.style.textOverflow, whiteSpace: btn.style.whiteSpace };
    btn.style.width = r.width + 'px';
    const icon = btn.querySelector(':scope > svg, :scope > .ic');
    const el = document.createElement('span');
    el.className = 'ld-spin';
    el.setAttribute('aria-hidden', 'true');
    if (icon) {
      const ir = icon.getBoundingClientRect(), n = Math.round(Math.max(8, Math.min(ir.width, ir.height) || 10));
      el.style.width = el.style.height = n + 'px';
      el.style.margin = '0';
      icon.classList.add('busy-hid');
      icon.before(el);
    } else {
      const pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0, need = 16;
      const take = Math.min(need / 2, Math.max(0, pl - 4)), take2 = Math.min(need - take, Math.max(0, pr - 4));
      btn.style.paddingLeft = (pl - take) + 'px';
      btn.style.paddingRight = (pr - take2) + 'px';
      btn.style.overflow = 'hidden';
      btn.style.textOverflow = 'ellipsis';
      btn.style.whiteSpace = 'nowrap';
      el.dataset.size = 's';
      btn.prepend(el);
    }
    s.spin = el;
    s.shown = performance.now();
    s.icon = icon;
    s.hadFocus = document.activeElement === btn;
    s.wasDisabled = 'disabled' in btn ? btn.disabled : null;
    if (s.wasDisabled === false) btn.disabled = true;
    btn.classList.add('is-busy');
  }

  function rest(btn, s) {
    clearTimeout(s.timer);
    clearTimeout(s.cap);
    btn.removeAttribute('aria-busy');
    if (!s.spin) return;
    s.spin.remove();
    if (s.icon) s.icon.classList.remove('busy-hid');
    Object.assign(btn.style, s.style);
    btn.classList.remove('is-busy');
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
      s = { n: 0, timer: 0, cap: 0, spin: null };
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
      if (window.CB && CB.toast) CB.toast(words, { tone: 'error' });
      else if (typeof toast === 'function') toast(words, 0, { tone: 'error' });
      return undefined;
    });
  }
  const isBusy = btn => !!btn && state.has(btn);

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
      if (!b || method === 'GET' || method === 'HEAD') return p;
      if (!inTask) clicked = null;
      if (!b.isConnected || (!inTask && performance.now() - clickedAt > AUTO_AFTER)) return p;
      if (!state.has(b) && (b.disabled || b.getAttribute('aria-busy') === 'true')) return p;
      busy(b, p, { quiet: true, max: AUTO_MAX }).catch(() => {});
      return p;
    };
  }

  const install = () => { if (window.CB) { window.CB.busy = busy; window.CB.busy.is = isBusy; window.CB.busy.SHOW = BUSY_SHOW; window.CB.busy.MIN = BUSY_MIN; } };
  install();
  document.addEventListener('DOMContentLoaded', install);
})();
