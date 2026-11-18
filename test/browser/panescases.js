'use strict';
// panescases.js: the browser test of the panes each workspace keeps (app.js's places), run in
// panes.html (run.mjs) on overviewstub.js's workspaces. A workspace not seen yet starts from the
// defaults; one left with its sidebar resized or hidden, its right panel maximized or hidden, its
// bottom panel on Find comes back so; another workspace never takes them; a tab closed and opened
// again keeps them, and localStorage keeps them for the next page. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const shown = s => !$1(s).classList.contains('hidden');
  // drag pulls a splitter by dx, dy px as a mouse does
  const drag = (sel, dx, dy) => {
    const r = $1(sel).getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    $1(sel).dispatchEvent(new MouseEvent('mousedown', { clientX: x, clientY: y, bubbles: true, cancelable: true }));
    dispatchEvent(new MouseEvent('mousemove', { clientX: x + dx, clientY: y + dy }));
    dispatchEvent(new MouseEvent('mouseup', { clientX: x + dx, clientY: y + dy }));
  };
  // panes is what shows around the editor; rpW the panel's own width, which app.css caps to the window
  const panes = () => ({
    side: CB.views.current(), sideW: $1('#sidebar').offsetWidth || Math.round(parseFloat($1('#sidebar').style.width)),
    rp: CB.rp.visible() ? CB.rp.active() : null, rpW: CB.rp.visible() ? parseFloat($1('#rpanel').style.getPropertyValue('--rp-w')) : null, max: CB.rp.maximized(),
    bottom: shown('#bottom') ? S.bottomTab : null, bottomH: shown('#bottom') ? $1('#bottom').offsetHeight : null,
  });
  const DEFAULTS = { side: 'project', sideW: 340, rp: 'terminal', rpW: 640, max: false, bottom: null, bottomH: null };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      const go = async (path, pid) => { CB.ws.open(path); await until(() => S.pid === pid); await sleep(150); };

      check('a workspace not seen yet: the defaults', panes(), DEFAULTS);

      drag('#splitSide', 100, 0);
      CB.rp.maximize(true);
      CB.find.open({ query: 'retry', focus: false });
      await until(() => shown('#bottom'));
      drag('#splitBottom', 0, -60);
      const a12 = panes();
      check('ACME-12 resized and maximized', [a12.sideW, a12.max, a12.bottom, a12.bottomH], [440, true, 'find', 340]);

      await go(P.web, 'web');
      check('another workspace not seen yet: the defaults, nothing of ACME-12', panes(), DEFAULTS);
      CB.views.show('changes');
      CB.rp.hide();
      drag('#splitSide', -60, 0);
      const web = panes();
      check('web: the Changes view, narrower, the panel hidden', [web.side, web.sideW, web.rp], ['changes', 280, null]);

      await go(P.a12, 'acme-12');
      await until(() => shown('#bottom'));
      check('back on ACME-12: as it was left, Find searched again', panes(), a12);

      await go(P.web, 'web');
      check('back on web: as it was left', panes(), web);

      CB.ws.close(P.web);
      await until(() => S.pid !== 'web');
      await go(P.web, 'web');
      check('web closed and opened again keeps its panes', panes(), web);

      const kept = JSON.parse(localStorage.getItem('cb.rp.places'));
      const of = path => { const p = kept['ws:' + path]; return p && [p.side, p.sideW, p.shown, p.max, p.bot, p.botTab, p.botH]; };
      check('localStorage keeps each for the next page', [of(P.a12), of(P.web), JSON.parse(localStorage.getItem('cb.rp.v'))],
        [['project', 440, true, true, true, 'find', 340], ['changes', 280, false, false, false, null, 280], 2]);

      await go(P.nt, 'nt-tidy-docs');
      check('a third, not seen yet: the defaults again', panes(), DEFAULTS);
      check('no errors on the page', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
