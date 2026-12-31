'use strict';
// panenarrowcases.js: the side slots in a narrow window (o-home's W116 walk: at 412 a right pane
// shown beside the Project sidebar was 0 wide, its strip button lit), run in panenarrow.html. In a
// window with room for the sidebar beside the editor but not for both side slots (a 570px frame of
// the page's own: NARROWGUARD.inFrame) the right pane opened takes the room and the sidebar folds:
// on a boot that finds both shown, when CB.panes.show asks for a pane folded by the
// sidebar's strip button, and when a workspace that left both shown comes back. The sidebar's view,
// asked for by CB.panes.show while folded, takes the room back in turn. In the 412 and 380 frames the
// sidebar is a drawer over the pane (w134f): the pane keeps the room. At the page's width both show
// side by side. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const wide = el => (el.checkVisibility() ? Math.round(el.getBoundingClientRect().width) : 0);
  // seen is what the window shows of the two side slots: which is folded, and whether each is drawn
  // wide enough to read (the walk's measure: under 120px is a sliver), the Ticket's strip button lit
  const seen = () => ({ folded: ['left', 'right'].filter(s => $1('#app').classList.contains('fold-' + s)), sidebar: wide($1('#sidebar')) >= 120, pane: wide($1('#rpanel')) >= 120, lit: !!$1('#rstrip [data-rtool="ticket"].active') });
  // inWindow: nothing of the slots and strips past the window's right edge
  const inWindow = () => ['#sidebar', '#rpanel', '#center', '#rstrip'].every(s => !$1(s).checkVisibility() || $1(s).getBoundingClientRect().right <= innerWidth + 0.5);
  const settle = () => sleep(450); // the panes' push (--pane-dur) over

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
      await until(() => CB.panes.active('right') === 'ticket', 5000, 'the Ticket pane restored');
      await settle();
      const W = window.NARROW;
      // fold: where the window has room for the sidebar beside the editor but not for both side slots'
      // minimums (a 570px window), a right pane opened takes the room and the sidebar folds, and back
      const fold = async F => {
        await part(async () => {
          check(`at ${F}: a boot that finds the sidebar and the Ticket pane shown gives the pane the room, the sidebar folded`, [seen(), inWindow()], [{ folded: ['left'], sidebar: false, pane: true, lit: true }, true]);
        });
        await part(async () => {
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await settle();
          check(`at ${F}: the sidebar's strip button brings it back, folding the pane`, seen(), { folded: ['right'], sidebar: true, pane: false, lit: true });
          CB.panes.show('ticket', 'api');
          await settle();
          check(`at ${F}: CB.panes.show on the pane folded there gives it the room again, the sidebar folded`, [seen(), inWindow()], [{ folded: ['left'], sidebar: false, pane: true, lit: true }, true]);
          CB.panes.show('project', 'api');
          await settle();
          check(`at ${F}: CB.panes.show on the sidebar's view while it is folded gives it the room in turn`, seen(), { folded: ['right'], sidebar: true, pane: false, lit: true });
        });
        await part(async () => {
          // the sidebar kept (as above), then away to ACME-14 and back: ACME-12 comes back as it left
          // its slots, folded as it was, the sidebar drawn and its pane folded (w125a: the side a place
          // kept is its own; it came back with the pane taking the room)
          await CB.ws.open(OV.P.a14);
          await until(() => S.pid === 'acme-14', 5000, 'ACME-14 open');
          await settle();
          await CB.ws.open(OV.P.a12);
          await until(() => S.pid === 'acme-12' && CB.panes.active('right') === 'ticket', 5000, 'back on ACME-12');
          await settle();
          check(`at ${F}: back on a workspace left with the sidebar drawn and its pane folded: folded as it was left`, [seen(), inWindow()], [{ folded: ['right'], sidebar: true, pane: false, lit: true }, true]);
          check(`at ${F}: nothing cut off in the pane or the strips`, NARROWGUARD.cut($1('#app')), []);
        });
      };
      if (NARROWGUARD.AS) await fold(NARROWGUARD.AS);
      else if (!W) {
        await part(async () => {
          check('at the page\'s width the sidebar and the Ticket pane, both restored, show side by side', [seen(), inWindow()], [{ folded: [], sidebar: true, pane: true, lit: true }, true]);
        });
        OUT.cases.push(...await NARROWGUARD.inFrame(570));
      } else {
        // w134f: too narrow for the sidebar beside the editor, it is a drawer over the editor and the
        // right pane, shut until asked for: the pane keeps the room under it
        const drawer = () => ({ ...seen(), open: $1('#app').classList.contains('drawer-open') });
        await part(async () => {
          check(`at ${W}: a boot that finds the sidebar and the Ticket pane shown gives the pane the room, the sidebar's drawer shut`, [drawer(), inWindow()], [{ folded: [], sidebar: false, pane: true, lit: true, open: false }, true]);
        });
        await part(async () => {
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await settle();
          check(`at ${W}: the sidebar's strip button opens its drawer over the pane, the pane kept under it`, [drawer(), inWindow()], [{ folded: [], sidebar: true, pane: true, lit: true, open: true }, true]);
          CB.panes.show('ticket', 'api');
          await settle();
          check(`at ${W}: CB.panes.show on the pane shuts the drawer over it`, [drawer(), inWindow()], [{ folded: [], sidebar: false, pane: true, lit: true, open: false }, true]);
          CB.panes.show('project', 'api');
          await settle();
          check(`at ${W}: CB.panes.show on the sidebar's view opens the drawer in turn`, drawer(), { folded: [], sidebar: true, pane: true, lit: true, open: true });
        });
        await part(async () => {
          // away to ACME-14 and back: the drawer is a moment's, shut as a workspace comes back
          await CB.ws.open(OV.P.a14);
          await until(() => S.pid === 'acme-14', 5000, 'ACME-14 open');
          await settle();
          await CB.ws.open(OV.P.a12);
          await until(() => S.pid === 'acme-12' && CB.panes.active('right') === 'ticket', 5000, 'back on ACME-12');
          await settle();
          check(`at ${W}: back on a workspace left with the drawer open: the pane drawn, the drawer shut`, [drawer(), inWindow()], [{ folded: [], sidebar: false, pane: true, lit: true, open: false }, true]);
          check(`at ${W}: nothing cut off in the pane or the strips`, NARROWGUARD.cut($1('#app')), []);
        });
      }
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
