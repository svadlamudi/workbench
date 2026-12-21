'use strict';
// net.js: the one place a lost session is handled (G-33, D-help-9). It wraps window.fetch once, at
// load: a 401 of the page's own /api/ is not handed to its caller. The request is held, a dialog asks
// for the password over the page (nothing navigates, nothing typed is lost), and once signed in every
// held request is sent again in the order it was held, its answer the one its caller gets. While the
// dialog shows, a new /api/ request is held without being sent, and an identical one shares the held
// one (a poll cannot pile up). The dialog has no way out but signing in (D-help-11); it asks every
// RECHECK and on focus whether another tab signed in. A request whose body cannot be sent twice, or
// one asked with {hold: false} (the reach probe), is never held. Without CB.modal (a 401 before
// modal.js ran) the page goes to the sign-in page, as it did before. CB.signin = {open, isOpen};
// cb:signedin fires after a sign-in.
(() => {
  const N = netutil, W = N.WORDS, raw = window.fetch.bind(window);
  const held = new Map(); // key -> {input, init, rounds, waiters: [{resolve, reject}]}
  let dlg = null, signedIn = null;

  const urlOf = input => (typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url) || '';
  const methodOf = (input, init) => (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';

  // keyOf is the request's held key, or null when it is not ours to hold
  function keyOf(input, init) {
    if (init && init.hold === false) return null;
    if (!N.isApi(urlOf(input), location.origin)) return null;
    const body = init && init.body;
    if (input && typeof input === 'object' && !(input instanceof URL) && input.body) return null;
    return N.heldKey(methodOf(input, init), urlOf(input), body);
  }

  function hold(key, input, init, rounds) {
    return new Promise((resolve, reject) => {
      const h = held.get(key);
      if (h) { h.waiters.push({ resolve, reject }); return; }
      held.set(key, { input, init, rounds, waiters: [{ resolve, reject }] });
      open();
    });
  }

  async function wrapped(input, init) {
    const key = keyOf(input, init);
    if (key != null && dlg) return hold(key, input, init, 1);
    const res = await raw(input, init);
    if (res.status !== 401 || key == null || !canAsk()) return res;
    return hold(key, input, init, 1);
  }

  const canAsk = () => !!(window.CB && CB.modal && CB.modal.adopt);

  // replay sends every held request again, in the order held; one answered 401 again is held for
  // another round, up to MAX_ROUNDS, then handed back as it is
  async function replay() {
    const all = [...held.entries()];
    held.clear();
    for (const [key, h] of all) {
      let res;
      try { res = await raw(h.input, h.init); } catch (err) { h.waiters.forEach(w => w.reject(err)); continue; }
      if (res.status === 401 && h.rounds < N.MAX_ROUNDS) {
        const again = held.get(key);
        if (again) again.waiters.push(...h.waiters);
        else held.set(key, { ...h, rounds: h.rounds + 1 });
        continue;
      }
      const copies = h.waiters.slice(1).map(() => res.clone());
      h.waiters[0].resolve(res);
      h.waiters.slice(1).forEach((w, i) => w.resolve(copies[i]));
    }
    if (held.size) open();
  }

  // ---- the dialog

  function open() {
    if (dlg) return signedIn;
    if (!canAsk()) { location.href = wbutil.signInPath(location.hash); return Promise.resolve(false); }
    const opener = document.activeElement;
    const back = document.createElement('div');
    back.className = 'sn-back';
    const m = document.createElement('div');
    m.className = 'modal sn-dialog';
    m.setAttribute('data-own-keys', '');
    m.innerHTML = `<form class="form" autocomplete="on"><h2>${esc(W.title)}</h2>
      <label for="snPassword">${esc(W.label)}</label><input id="snPassword" class="sn-pw" type="password" name="password" autocomplete="current-password" required>
      <p class="wm-ct sn-hint">${esc(W.hint).replace(/`([^`]+)`/g, '<code>$1</code>')}</p>
      <div class="err sn-err" role="alert"></div>
      <div class="row-btns"><button type="submit" class="btn primary sn-go">${esc(W.go)}</button></div></form>`;
    const inert = [...document.body.children].filter(el => !el.inert && el.id !== 'toast');
    inert.forEach(el => { el.inert = true; });
    document.body.append(back, m);
    const dressed = CB.modal.adopt(m, { size: 'm', icon: 'lock', sub: W.sub, action: '.sn-go', locked: true });
    const form = m.querySelector('form'), pw = m.querySelector('.sn-pw'), go = m.querySelector('.sn-go'), err = m.querySelector('.sn-err');
    let done, busy = false;
    signedIn = new Promise(r => { done = r; });

    const swallowEsc = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); } };
    const onFocus = () => { check(); };
    window.addEventListener('keydown', swallowEsc, true);
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => check(), N.RECHECK);

    async function session() {
      try { const r = await raw('/api/session', { cache: 'no-store' }); return { session: await r.json() }; } catch (thrown) { return { thrown }; }
    }
    async function check() {
      if (busy || !dlg) return;
      const s = await session();
      if (N.outcome(s) === 'ok') finish();
    }
    function finish() {
      if (!dlg) return;
      clearInterval(timer);
      window.removeEventListener('keydown', swallowEsc, true);
      window.removeEventListener('focus', onFocus);
      dressed.release();
      m.remove(); back.remove();
      inert.forEach(el => { el.inert = false; });
      dlg = null;
      if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
      if (typeof toast === 'function') toast(W.done, 2000);
      done(true);
      replay().then(() => { if (window.CB && CB.emit) CB.emit('signedin'); });
    }
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      go.disabled = true; go.textContent = W.going; err.textContent = '';
      let s;
      try {
        await raw('/login', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=' + encodeURIComponent(pw.value) });
        s = await session();
      } catch (thrown) { s = { thrown }; }
      busy = false;
      const what = N.outcome(s);
      if (what === 'ok') { finish(); return; }
      go.disabled = false; go.textContent = W.go;
      err.textContent = what === 'unreached' ? W.unreached : W.wrong;
      pw.focus(); pw.select();
    });
    dlg = m;
    pw.focus();
    return signedIn;
  }

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  window.fetch = wrapped;
  // app.js makes window.CB after this runs: the API goes on it once the page is parsed
  const install = () => { if (window.CB) CB.signin = { open: () => open() || Promise.resolve(true), isOpen: () => !!dlg }; };
  install();
  document.addEventListener('DOMContentLoaded', install);
})();
