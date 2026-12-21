'use strict';
// signincases.js: the browser test of a lost session in signin.html (net.js). A 401 opens one dialog
// over the page and nothing navigates; Esc and the scrim do nothing; a wrong password says so; the
// right one sends the held request again and its caller gets that answer; identical polls share one
// held request; typed text and its focus survive; another tab's sign-in closes it; the reach probe is
// never held. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const dialog = () => $1('.sn-dialog');
  const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const signIn = async (pw, ok) => { SIGNIN.session = ok; $1('.sn-pw').value = pw; $1('.sn-go').click(); };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY);
      const path = location.pathname + location.hash, navs = performance.getEntriesByType('navigation').length;

      // ---- a 401 opens the dialog; the page stays
      SIGNIN.out = true;
      const first = api('signin-case');
      await until(() => !!dialog());
      const sub = $1('.sn-dialog .wm-sub');
      check('a 401 opens one dialog over the page, the page stays where it was', [location.pathname + location.hash === path, document.querySelectorAll('.sn-dialog').length, $1('.sn-dialog h2').textContent, sub && sub.textContent, document.activeElement === $1('.sn-pw')],
        [true, 1, 'Signed out', 'Your session ended. Sign in to carry on: nothing here is lost.', true]);
      check('it has no way out but signing in: no ✕, no Cancel; the page behind is inert', [dialog().querySelectorAll('.sw-x, .wm-x, .cancel').length, $1('#app').inert, $1('.sn-pw').autocomplete, $1('.sn-pw').type],
        [0, true, 'current-password', 'password']);
      check('it sits above every other dialog and the scrim', [+getComputedStyle(dialog()).zIndex > 3001, +getComputedStyle($1('.sn-back')).zIndex > 3000], [true, true]);

      // ---- Esc and the scrim do nothing
      key($1('.sn-pw'), 'Escape');
      key(document.body, 'Escape');
      $1('.sn-back').click();
      // the dialog's handlers run inside each dispatch (net.js swallows Esc), so it is looked at once they return
      check('Esc and a click on the scrim do nothing', !!dialog(), true);

      // ---- a wrong password
      await signIn('nope', false);
      await until(() => $1('.sn-err').textContent);
      check('a wrong password says so, the field keeps the focus, the dialog stays', [$1('.sn-err').textContent, $1('.sn-err').getAttribute('role'), document.activeElement === $1('.sn-pw'), !!dialog(), SIGNIN.logins.pop()],
        ['Wrong password. Try again.', 'alert', true, true, 'password=nope']);

      // ---- the right one carries on
      SIGNIN.out = false;
      await signIn('right', true);
      const got = await first;
      check('the right password carries on: the held call answers its caller, the dialog goes, a toast says so', [got, !!dialog(), $1('#toast').textContent.includes('Signed in'), SIGNIN.seen, $1('#app').inert], [[1], false, true, 2, false]);

      // ---- a poll does not pile up
      SIGNIN.out = true; SIGNIN.seen = 0;
      const calls = [api('signin-case')];
      await until(() => !!dialog());
      for (let i = 0; i < 5; i++) calls.push(api('signin-case'));
      await sleep(50);
      const whileOpen = SIGNIN.seen;
      SIGNIN.out = false;
      await signIn('right', true);
      const all = await Promise.all(calls);
      check('identical calls while signed out share one held request; after sign-in each gets the answer', [whileOpen, SIGNIN.seen, all], [1, 2, [[1], [1], [1], [1], [1], [1]]]);

      // ---- typed text survives, with its focus
      const ta = document.createElement('textarea');
      document.body.appendChild(ta);
      ta.value = 'half a comment';
      ta.focus();
      SIGNIN.out = true;
      const third = api('signin-case');
      await until(() => !!dialog());
      SIGNIN.out = false;
      await signIn('right', true);
      await third;
      check('typed text survives the sign-in, and has the focus back', [ta.value, document.activeElement === ta, performance.getEntriesByType('navigation').length === navs], ['half a comment', true, true]);
      ta.remove();

      // ---- another tab signed in
      SIGNIN.out = true; SIGNIN.session = false;
      const fourth = api('signin-case');
      await until(() => !!dialog());
      SIGNIN.out = false; SIGNIN.session = true;
      dispatchEvent(new Event('focus'));
      await until(() => !dialog(), 3000);
      check('another tab signed in: the dialog closes itself on focus, nothing typed', [!!dialog(), await fourth], [false, [1]]);

      // ---- the reach probe is never held
      SIGNIN.out = true;
      const probed = await fetch(connutil.PROBE_PATH, { cache: 'no-store', hold: false });
      check('the reach probe gets its 401 as it is, no dialog', [probed.status, !!dialog()], [401, false]);
      SIGNIN.out = false;
      check('no errors on the page', window.ERRORS || [], []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
