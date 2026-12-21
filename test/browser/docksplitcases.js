'use strict';
// docksplitcases.js: the browser test of the sidebar's two views, Files (project) and Changes, each
// docked on its own (dock.js, dockutil.js), run in docksplit.html on the app as it ships: either one
// moved to the right or the bottom leaves the other where it was, each in its own wrapper with its
// own strip icon, head and title; both show at once apart, or in one slot side by side; each keeps its
// keyboard (Alt+1 / Alt+0, the tree's and the list's arrows) and its focus wherever it sits; home
// again, the sidebar switches between them as before. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = s => document.querySelector(s);
  const VIEW = { project: '#viewProject', changes: '#viewChanges' };
  // where a view is: its slot's host, the wrapper it sits in away from the sidebar, its strip icon's strip
  const hostOf = id => { const h = $1(VIEW[id]).closest('#sidebar, #rpanel, #bpanel'); return h ? h.id : ''; };
  const wrapOf = id => { const p = $1(VIEW[id]).parentElement; return p.classList.contains('dock-wrap') ? p.dataset.rpPane : ''; };
  const stripOf = id => { const b = $1(`.vstrip [data-view="${id}"]`); return b ? b.closest('.vstrip').id : ''; };
  const where = id => [hostOf(id), wrapOf(id), stripOf(id)];
  // shown says a view is on screen: nothing over it hidden, and it has a box
  const shown = id => { const el = $1(VIEW[id]); return !el.closest('.hidden') && el.getClientRects().length > 0 && el.getBoundingClientRect().height > 0; };
  const head = slot => [...document.querySelectorAll(`.pane-head[data-slot="${slot}"] .pane-tabs [data-tab]`)].map(t => t.dataset.tab);
  const inView = id => !!document.activeElement && !!document.activeElement.closest(VIEW[id]);
  const key = (k, o = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const alt = digit => key(String(digit), { code: 'Digit' + digit, altKey: true });
  const treeRows = () => [...document.querySelectorAll('#tree .trow')];
  const listRows = () => [...document.querySelectorAll('#cvList .pa-row > .tp-cr')];
  const stored = () => JSON.parse(localStorage.getItem('cb.dock.layout') || 'null');
  // part runs one group of cases: a throw in it (on code that cannot do it) fails it alone
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.dock && CB.panes);
      CB.panes.show('project');
      await until(() => treeRows().length >= 5, 20000, 'the Files tree draws its rows');

      // ---- Changes moved right: Files stays on the left
      await part(async () => {
        CB.panes.show('changes');
        CB.dock.move('changes', 'right');
        await until(() => shown('changes') && listRows().length === 3, 20000, 'Changes shows in the right slot with its rows');
        check('Changes moved right: in a wrapper of its own in the right slot, its icon on the right strip; Files stays in the sidebar, its icon on the left strip',
          [where('changes'), where('project'), CB.dock.layout(), stored().all], [['rpanel', 'changes', 'rstrip'], ['sidebar', '', 'toolstrip'], { changes: 'right' }, { changes: 'right' }]);
        CB.panes.show('project');
        await until(() => shown('project'), 5000, 'Files shows in the sidebar');
        check('both show at once, Files on the left and Changes on the right, each its own head and title',
          [shown('project'), shown('changes'), head('left'), head('right'), $1('.pane-head[data-slot="right"] .pane-tabs').textContent.trim()], [true, true, ['project'], ['changes'], 'Changes']);
        const rp = $1('#rpanel').getBoundingClientRect(), cv = $1('#viewChanges').getBoundingClientRect();
        check('docked right, Changes fills the slot\'s width, its list has room', [Math.abs(cv.width - rp.width) <= 2, $1('#cvList').clientHeight > 100], [true, true]);
        $1('.pane-head[data-slot="right"] [data-act="menu"]').click();
        const items = [...document.querySelectorAll('#menu .mi')], words = items.map(m => m.textContent.replace(/\s+/g, ' ').trim());
        const moveTo = items.filter(m => /^Move to/.test(m.textContent.trim())).map(m => m.title);
        hideMenu();
        check('its head\'s ⋯: its own actions, then Move to for Changes alone', [words.slice(0, 3), moveTo],
          [['Refresh', 'Expand All', 'Collapse All'], ['Docks Changes in the left slot; its strip icon moves with it', 'Docks Changes in the bottom slot; its strip icon moves with it']]);
      });

      // ---- the keyboard, Changes on the right: Alt+0 takes the keyboard there, the arrows move, Alt+0 again hides it
      await part(async () => {
        CB.panes.hide('right');
        $1('#tree').focus();
        alt(0);
        await until(() => inView('changes') && shown('changes'), 5000, 'Alt+0 shows Changes on the right and gives it the keyboard');
        const first = document.activeElement;
        key('ArrowDown');
        const second = document.activeElement;
        check('Alt+0: Changes shows in the right slot with the keyboard on its first file; ↓ moves to the next; Files stays shown on the left',
          [CB.panes.active('right'), listRows().indexOf(first), listRows().indexOf(second), shown('project')], ['changes', 0, 1, true]);
        alt(0);
        await until(() => !shown('changes'), 5000, 'Alt+0 again hides it');
        check('Alt+0 again, the keyboard in it: the right slot hides, the keyboard leaves it, Files still on the left', [shown('changes'), inView('changes'), shown('project'), where('project')], [false, false, true, ['sidebar', '', 'toolstrip']]);
      });

      // ---- the other way round: Files moved right, Changes stays on the left
      await part(async () => {
        CB.dock.reset();
        CB.panes.show('project');
        CB.dock.move('project', 'right');
        await until(() => shown('project'), 5000, 'Files shows on the right');
        check('Files moved right: its own wrapper on the right, its icon on the right strip; Changes stays in the sidebar',
          [where('project'), where('changes'), CB.dock.layout()], [['rpanel', 'project', 'rstrip'], ['sidebar', '', 'toolstrip'], { project: 'right' }]);
        alt(1);
        await until(() => inView('project'), 5000, 'Alt+1 gives Files on the right the keyboard');
        const tree = document.activeElement, at = () => treeRows().findIndex(r => r.dataset.p === S.treeSel);
        key('ArrowDown');
        const a = at();
        key('ArrowDown');
        const b = at();
        check('Alt+1 puts the keyboard on the tree in the right slot; ↓ walks its rows there, row by row', [tree.id, CB.panes.active('right'), a >= 0, b - a, document.activeElement === tree], ['tree', 'project', true, 1, true]);
        alt(0);
        await until(() => shown('changes') && inView('changes'), 5000, 'Alt+0 shows Changes in the sidebar');
        check('Alt+0 shows Changes in the sidebar, beside Files still on the right', [shown('changes'), shown('project'), hostOf('changes'), hostOf('project')], [true, true, 'sidebar', 'rpanel']);
      });

      // ---- apart: Files at the bottom, Changes on the right; then both in one slot; then home
      await part(async () => {
        CB.dock.move('project', 'bottom');
        CB.dock.move('changes', 'right');
        CB.panes.show('project');
        CB.panes.show('changes');
        await until(() => shown('project') && shown('changes'), 5000, 'both show, apart');
        check('apart: Files at the bottom, Changes on the right, both shown, each with its own icon', [where('project'), where('changes'), CB.dock.layout(), stored().all],
          [['bpanel', 'project', 'toolstrip'], ['rpanel', 'changes', 'rstrip'], { project: 'bottom', changes: 'right' }, { project: 'bottom', changes: 'right' }]);
        CB.dock.move('project', 'right');
        CB.panes.show('project');
        await until(() => shown('project'), 5000, 'Files shows on the right');
        check('both in the right slot: two wrappers, Files | Changes as its tabs, one shown at a time', [where('project'), where('changes'), head('right').filter(t => t === 'project' || t === 'changes'), shown('project'), shown('changes')],
          [['rpanel', 'project', 'rstrip'], ['rpanel', 'changes', 'rstrip'], ['project', 'changes'], true, false]);
        CB.dock.reset();
        CB.panes.show('project');
        await until(() => shown('project'), 5000, 'Files shows home');
        const homeWas = [where('project'), where('changes'), document.querySelectorAll('.dock-wrap').length];
        CB.views.show('changes');
        const swap1 = [shown('project'), shown('changes')];
        CB.views.show('project');
        const swap2 = [shown('project'), shown('changes')];
        check('home again, no wrapper is left and the sidebar switches between them as before', [homeWas, swap1, swap2],
          [[['sidebar', '', 'toolstrip'], ['sidebar', '', 'toolstrip'], 0], [false, true], [true, false]]);
      });

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
