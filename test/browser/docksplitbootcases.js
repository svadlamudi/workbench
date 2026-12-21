'use strict';
// docksplitbootcases.js: the browser test of a reload with a dock layout stored, run in
// docksplitboot.html. The shared layout is one an older Workbench kept, Files and Changes as one pane
// (files) docked right: both views come back on the right, nobody's layout jumping. web keeps a
// layout of its own with the two apart, Files at the bottom and Changes on the right: they come back
// apart. A move then stores each view on its own, the old files entry gone. It writes {cases, error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = s => document.querySelector(s);
  const { P } = window.OV;
  const VIEW = { project: '#viewProject', changes: '#viewChanges' };
  const hostOf = id => { const h = $1(VIEW[id]).closest('#sidebar, #rpanel, #bpanel'); return h ? h.id : ''; };
  const wrapOf = id => { const p = $1(VIEW[id]).parentElement; return p.classList.contains('dock-wrap') ? p.dataset.rpPane : ''; };
  const stripOf = id => { const b = $1(`.vstrip [data-view="${id}"]`); return b ? b.closest('.vstrip').id : ''; };
  const where = id => [hostOf(id), wrapOf(id), stripOf(id)];
  const shown = id => { const el = $1(VIEW[id]); return !el.closest('.hidden') && el.getClientRects().length > 0 && el.getBoundingClientRect().height > 0; };
  const stored = () => JSON.parse(localStorage.getItem('cb.dock.layout') || 'null');
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.dock && CB.panes);

      await part(async () => {
        check('ACME-12, on the shared layout an older Workbench kept as files: right: Files and Changes both come back on the right, each in its own wrapper',
          [where('project'), where('changes'), CB.dock.layout(), CB.dock.isOwn()], [['rpanel', 'project', 'rstrip'], ['rpanel', 'changes', 'rstrip'], { project: 'right', changes: 'right' }, false]);
        CB.panes.show('changes');
        await until(() => shown('changes'), 5000, 'Changes shows on the right');
        CB.panes.show('project');
        await until(() => shown('project'), 5000, 'Files shows on the right');
        check('they show there one at a time, as before', [shown('project'), shown('changes')], [true, false]);
      });

      await part(async () => {
        CB.ws.open(P.web);
        await until(() => S.pid === 'web', 20000, 'web is shown');
        check('web, on its own layout stored apart: Files at the bottom, Changes on the right',
          [where('project'), where('changes'), CB.dock.layout(), CB.dock.isOwn()], [['bpanel', 'project', 'toolstrip'], ['rpanel', 'changes', 'rstrip'], { project: 'bottom', changes: 'right' }, true]);
        CB.panes.show('project');
        CB.panes.show('changes');
        await until(() => shown('project') && shown('changes'), 5000, 'both show, apart');
        check('both show at once there', [shown('project'), shown('changes')], [true, true]);
        CB.dock.move('changes', 'left');
        check('Changes home in web: Files stays at the bottom; web\'s own layout keeps only Files', [where('changes'), where('project'), stored().own['ws:' + P.web]],
          [['sidebar', '', 'toolstrip'], ['bpanel', 'project', 'toolstrip'], { project: 'bottom' }]);
      });

      await part(async () => {
        CB.ws.open(P.a12);
        await until(() => S.pid === 'acme-12', 20000, 'ACME-12 is shown again');
        CB.dock.move('project', 'left');
        check('in ACME-12 Files goes home alone; the shared layout is stored view by view, files gone', [where('project'), where('changes'), stored().all],
          [['sidebar', '', 'toolstrip'], ['rpanel', 'changes', 'rstrip'], { changes: 'right' }]);
      });

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
