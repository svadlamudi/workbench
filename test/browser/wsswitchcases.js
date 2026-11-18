'use strict';
// wsswitchcases.js: the browser test of the Alt+Tab workspace switcher (wsswitch.js), run in
// wsswitch.html (run.mjs) on overviewstub.js's four workspaces. The tabs shown are remembered, most
// recent first, the Dashboard among them; a quick Alt+Tab switches to the one shown before without
// drawing the row; a held one draws it, Tab and Shift+Tab and the arrows step, letting go of Alt shows
// the pick; Alt+Shift+Tab starts at the least recent; Esc, a blur and a click beside the row cancel;
// W closes the pick's tab; a click on an item shows it; a dialog keeps Alt+Tab from starting. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const base = id => (id === '#dashboard' ? 'Dashboard' : id.split('/').pop());
  const drawn = () => !$1('#wsswitch').classList.contains('hidden');
  const names = () => $all('#wsswitch .sw-item .sw-name').map(n => n.textContent);
  const picked = () => { const n = $1('#wsswitch .sw-item.on .sw-name'); return n ? n.textContent : null; };
  const down = (code, extra = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, altKey: true, ...extra }));
  const altTab = (extra = {}) => down('Tab', { key: 'Tab', ...extra });
  const altUp = () => document.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltLeft', key: 'Alt', bubbles: true, cancelable: true }));

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      const shown = () => base(CB.ws.shown());

      check('the tab shown at the start comes first, the rest in strip order', CB.ws.recent().map(base), ['ACME-12', 'Dashboard', 'web', 'nt-tidy-docs', 'ACME-14']);
      CB.ws.open(P.web);
      await until(() => S.pid === 'web');
      CB.ws.open(P.nt);
      await until(() => S.pid === 'nt-tidy-docs');
      check('each tab shown goes first, and is kept', [CB.ws.recent().map(base), JSON.parse(localStorage.getItem('cb.ws.recent')).map(base)],
        [['nt-tidy-docs', 'web', 'ACME-12', 'Dashboard', 'ACME-14'], ['nt-tidy-docs', 'web', 'ACME-12']]);

      // ---- a quick Alt+Tab
      altTab();
      check('Alt+Tab starts a switch on the tab shown before, the row not drawn yet', [CB.wsSwitch.view() && base(CB.wsSwitch.view().ids[CB.wsSwitch.view().pick]), drawn()], ['web', false]);
      altUp();
      await until(() => S.pid === 'web');
      check('letting go at once shows the tab shown before, never drawing the row', [shown(), drawn(), CB.wsSwitch.view()], ['web', false, null]);
      altTab(); altUp();
      await until(() => S.pid === 'nt-tidy-docs');
      check('a second quick Alt+Tab goes back again', shown(), 'nt-tidy-docs');

      // ---- a held Alt+Tab
      altTab();
      await sleep(400);
      check('held, it draws every tab, the most recent first, the one before picked', [drawn(), names(), picked()], [true, ['nt-tidy-docs', 'web', 'ACME-12', 'Dashboard', 'ACME-14'], 'web']);
      check('the caption tells the pick\'s workspace', [$1('#wsswitch .sw-title b').textContent, $1('#wsswitch .sw-path').textContent], ['web', '~/src/web']);
      altTab();
      check('Tab steps forward', picked(), 'ACME-12');
      check('the caption follows: the ticket\'s title and what its session waits on', [$1('#wsswitch .sw-ask').textContent, $1('#wsswitch .ov-words').textContent], ['Retry the export uploads', 'Waiting for you']);
      altTab({ shiftKey: true });
      check('Shift+Tab steps back', picked(), 'web');
      down('ArrowRight'); down('ArrowRight');
      check('the arrows step too', picked(), 'Dashboard');
      down('ArrowRight'); down('ArrowRight');
      check('stepping wraps around', picked(), 'nt-tidy-docs');
      down('ArrowLeft'); down('ArrowLeft');
      altUp();
      await until(() => CB.ws.shown() === '#dashboard');
      check('letting go of Alt shows the pick: the Dashboard', [CB.ws.shown(), drawn(), !$1('#dash').classList.contains('hidden')], ['#dashboard', false, true]);
      check('the Dashboard goes first in turn', CB.ws.recent().map(base).slice(0, 2), ['Dashboard', 'nt-tidy-docs']);

      // ---- Alt+Shift+Tab, cancelling
      altTab({ shiftKey: true });
      await sleep(400);
      check('Alt+Shift+Tab starts at the least recent', picked(), 'ACME-14');
      down('Escape');
      altUp();
      await sleep(200);
      check('Esc cancels: nothing switches, the row goes', [CB.ws.shown(), drawn(), CB.wsSwitch.view()], ['#dashboard', false, null]);

      altTab(); await sleep(400);
      dispatchEvent(new FocusEvent('blur'));
      check('the window losing the keyboard cancels', [CB.ws.shown(), drawn()], ['#dashboard', false]);

      altTab(); await sleep(400);
      $1('#wsswitch').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      check('a click beside the row cancels', [CB.ws.shown(), drawn()], ['#dashboard', false]);

      // ---- other keys belong to the switch while it shows
      altTab(); await sleep(400);
      down('KeyB', { key: 'b', ctrlKey: true, altKey: true });
      check('other keys do nothing while it shows', [CB.ws.shown(), drawn(), picked()], ['#dashboard', true, 'nt-tidy-docs']);

      // ---- W closes the pick's tab
      altTab(); altTab();
      check('the pick before closing', picked(), 'ACME-12');
      down('KeyW', { key: 'w' });
      check('W closes the pick\'s tab, the switch going on, the next taking its place', [CB.ws.list().map(t => base(t.path)), names(), picked(), drawn()],
        [['web', 'nt-tidy-docs', 'ACME-14'], ['Dashboard', 'nt-tidy-docs', 'web', 'ACME-14'], 'ACME-14', true]);
      down('Escape'); altUp();

      // ---- the mouse
      CB.wsSwitch.show();
      check('show draws it at once, the one before picked', [drawn(), picked()], [true, 'nt-tidy-docs']);
      altUp();
      check('letting go of Alt leaves a switch shown by command', drawn(), true);
      const item = $all('#wsswitch .sw-item').find(n => n.querySelector('.sw-name').textContent === 'ACME-14');
      item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      await until(() => S.pid === 'acme-14');
      check('a click on an item shows it', [shown(), drawn()], ['ACME-14', false]);

      // ---- a dialog keeps it from starting
      const m = document.createElement('div');
      m.className = 'modal';
      document.body.appendChild(m);
      altTab();
      check('Alt+Tab does nothing over a dialog', CB.wsSwitch.view(), null);
      m.remove();

      check('the help lists Alt+Tab', CB.help.some(([k]) => k.startsWith('Alt+Tab')), true);
      check('no errors on the page', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
