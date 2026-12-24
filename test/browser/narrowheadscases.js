'use strict';
// narrowheadscases.js: two heads in a narrow window (o-home's W117 walk at 412), run in
// narrowheads.html, at the page's width and again in 412px and 380px frames (narrow.js).
// The Board in Review mode: every control of its header lies inside the header and the window, none
// under another thing (the one at its centre is itself), and the lanes start below the header; the
// bar, when the header's row cannot hold it, takes a row of its own there and the header grows.
// A workspace in Tree mode, the Tree unfolded: the Tree's head keeps inside the Tree, the workspace
// header's controls (Back to Board first) lie under nothing and inside the window, as do the side
// slots and the strips; asking for the left slot there folds the Tree and shows the slot at its
// minimum. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const settle = () => sleep(500); // the panes' push and the Tree's fold (--motion-size) over
  const boxOf = el => el.getBoundingClientRect();
  const nameOf = e => String(e.getAttribute('aria-label') || e.title || e.placeholder || e.textContent || e.className).trim().replace(/\s+/g, ' ').slice(0, 30);
  const controls = root => [...root.querySelectorAll('button, input, [role="button"], [role="radio"], [role="tab"]')].filter(e => e.getClientRects().length && boxOf(e).width > 4 && boxOf(e).height > 4);
  // under: root's controls whose centre shows something else, or that lie past the window's edges
  const under = root => controls(root).flatMap(e => {
    const r = boxOf(e);
    if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) return [`${nameOf(e)}: past the window`];
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const mine = top && (e.contains(top) || (e.tagName === 'INPUT' && top.closest('label') && top.closest('label').contains(e)));
    return mine ? [] : [`${nameOf(e)}: under ${top ? (top.id ? '#' + top.id : String(top.className && top.className.baseVal != null ? top.className.baseVal : top.className).split(' ')[0] || top.tagName) : 'nothing'}`];
  });
  // outside: root's controls not wholly inside box
  const outside = (root, box) => { const b = boxOf(box); return controls(root).filter(e => { const r = boxOf(e); return r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5; }).map(nameOf); };
  const pastRight = sels => sels.filter(s => $1(s) && $1(s).checkVisibility() && boxOf($1(s)).right > innerWidth + 0.5);

  addEventListener('DOMContentLoaded', async () => {
    try {
      const W = window.NARROW || innerWidth;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
      await settle();
      await part(async () => {
        CB.dash.show();
        CB.dash.setView('board');
        await until(() => !!$1('#dash [data-act="board-mode"][data-mode="review"]'), 5000, 'the Board\'s mode switch');
        $1('#dash [data-act="board-mode"][data-mode="review"]').click();
        await until(() => $1('#dash .bd-head.reviewing .rb-bar') && $1('#dash .rb-lanes'), 8000, 'the Review board, its bar in the header');
        await settle();
        const head = $1('#dash .bd-head.reviewing');
        check(`at ${W}: Review mode, every control of the header inside it, the window, and under nothing`,
          [controls(head).length > 5, outside(head, head), under(head)], [true, [], []]);
        check(`at ${W}: the lanes start below the header`, boxOf($1('#dash .rb-lanes')).top >= boxOf(head).bottom - 0.5, true);
        check(`at ${W}: Search, Add PRs, Clean up and Refresh are there to press`, ['.rb-search-in', '.rb-addprs', '.rb-cleanup', '.rb-refresh'].map(s => !!head.querySelector(s) && head.querySelector(s).checkVisibility()), [true, true, true, true]);
        if (window.NARROWGUARD) check(`at ${W}: no button of the header cut off`, NARROWGUARD.cut(head), []);
        if (!window.NARROW) {
          // the Board narrowed with no resize of the window (its pane's width, as a split's drag sets it):
          // the bar's own observer fits it, its row of its own taken in one go, with no observer loop
          const board = $1('#dash .board'), errs = (window.ERRORS || []).length;
          board.style.width = '300px';
          await settle();
          check('the Board narrowed to 300 with no resize of the window: the bar on a row of its own, every control inside the header and under nothing, the lanes below it, no observer loop',
            [head.classList.contains('rb-fit-10'), outside(head, head), under(head), boxOf($1('#dash .rb-lanes')).top >= boxOf(head).bottom - 0.5, (window.ERRORS || []).slice(errs)], [true, [], [], true, []]);
          board.style.width = '';
          await settle();
          check('the Board back at its width: the bar back in the header\'s row', [head.classList.contains('rb-fit-10'), (window.ERRORS || []).slice(errs)], [false, []]);
          // the room lost while a button of the bar is busy: the fit does not wait for the work, the busy
          // box at the width it keeps; nothing covered meanwhile, and once the work ends the bar is as a
          // fit with no busy button leaves it
          let free;
          const refresh = head.querySelector('.rb-refresh'), boxes = () => controls(head).map(e => [nameOf(e), ...['left', 'top', 'width'].map(k => Math.round(boxOf(e)[k]))]);
          CB.busy(refresh, new Promise(r => { free = r; }), { quiet: true, delay: 0 }).catch(() => {});
          await sleep(CB.busy.SHOW + 50);
          board.style.width = '300px';
          await settle();
          check('the Board narrowed to 300 while Refresh is busy: every control inside the header and under nothing, the lanes below it',
            [outside(head, head), under(head), boxOf($1('#dash .rb-lanes')).top >= boxOf(head).bottom - 0.5], [[], [], true]);
          free();
          await sleep(CB.busy.MIN + 200);
          await settle();
          const after = boxes();
          board.style.width = '';
          await settle();
          board.style.width = '300px';
          await settle();
          check('the work over: the bar as a fit with no busy button leaves it at 300', after, boxes());
          board.style.width = '';
          await settle();
        }
      });
      await part(async () => {
        CB.ws.setNav('tree');
        await CB.ws.open(OV.P.a12);
        await until(() => S.pid === 'acme-12' && !$1('#wsnav').classList.contains('hidden'), 5000, 'ACME-12 in Tree mode');
        await settle();
        if (CB.wsTree.folded()) { CB.wsTree.toggle(); await settle(); }
        await settle();
        const nav = $1('#wsnav'), whead = $1('#wshead');
        check(`at ${W}: the Tree unfolded, its head's controls inside it`, [CB.wsTree.folded(), outside($1('#wsnav .wn-head'), nav)], [false, []]);
        check(`at ${W}: the workspace header's controls, Back to Board among them, under nothing and inside the window`,
          [!!whead.querySelector('.tab-back, [aria-label="Back to Board"]'), under(whead), under($1('#wsnav .wn-head'))], [true, [], []]);
        check(`at ${W}: nothing of the header, the side slots or the strips past the window`, pastRight(['#wshead', '#sidebar', '#center', '#rpanel', '#rstrip']), []);
        if (window.NARROWGUARD) check(`at ${W}: no button of the Tree's head cut off`, NARROWGUARD.cut($1('#wsnav .wn-head')), []);
        if (!window.NARROW) {
          // the Tree dragged to its least (its width set as the split's drag sets it): its head takes
          // two rows, with no observer loop; dragged back, one row with Home's name
          const wh = $1('#wsnav .wn-head'), errs = (window.ERRORS || []).length, was = nav.style.width;
          check('the Tree at its default width: one row, Home named', [wh.className, !!$1('#wsnav .wn-head .wn-dash-name').getClientRects().length], ['wn-head', true]);
          nav.style.width = '200px';
          await settle();
          check('the Tree dragged to 200: its head on two rows, every control inside the Tree and under nothing, no observer loop',
            [wh.classList.contains('fit-2'), outside(wh, nav), under(wh), (window.ERRORS || []).slice(errs)], [true, [], [], []]);
          nav.style.width = was;
          await settle();
          check('the Tree dragged back: one row, Home named', [wh.className, (window.ERRORS || []).slice(errs)], ['wn-head', []]);
          // the Tree narrowed while a button of its head is busy: its head still inside the Tree, nothing
          // covered; once the work ends, as a fit with no busy button leaves it
          let free;
          const bell = [...wh.querySelectorAll('.ib')].filter(b => b.getClientRects().length).pop(), hboxes = () => controls(wh).map(e => [nameOf(e), ...['left', 'top', 'width'].map(k => Math.round(boxOf(e)[k]))]);
          CB.busy(bell, new Promise(r => { free = r; }), { quiet: true, delay: 0 }).catch(() => {});
          await sleep(CB.busy.SHOW + 50);
          nav.style.width = '200px';
          await settle();
          check('the Tree dragged to 200 while a head button is busy: every control inside the Tree and under nothing', [outside(wh, nav), under(wh)], [[], []]);
          free();
          await sleep(CB.busy.MIN + 200);
          await settle();
          const hafter = hboxes();
          nav.style.width = was;
          await settle();
          nav.style.width = '200px';
          await settle();
          check('the work over: the head as a fit with no busy button leaves it at 200', hafter, hboxes());
          nav.style.width = was;
          await settle();
        }
        if (window.NARROW) {
          // the left slot asked for where its minimum has no room beside the Tree: the Tree folds
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await settle();
          await settle();
          check(`at ${W}: the left slot asked for beside the Tree folds the Tree, the slot at its minimum, nothing past the window`,
            [CB.wsTree.folded(), $1('#app').classList.contains('fold-left'), Math.round(boxOf($1('#sidebar')).width) >= 160, pastRight(['#wshead', '#sidebar', '#center', '#rpanel', '#rstrip'])], [true, false, true, []]);
        }
      });
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
