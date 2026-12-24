'use strict';
// subpxfitcases.js: the fits that read a cut by wbutil.overflows (W120, o-panes2's w120c), run in
// subpxfit.html. Each is given a box 0.4px short of what it holds (the least width wbutil.overflows
// reads whole, less 0.4): a fraction the whole pixels of scrollWidth and clientWidth round away, so
// each case also says the rounded test the fit used before reads it whole. A pane's row of tabs
// (pane.js fitTabs: a tab's label, and the row), a comment's tag chip (pane.js fitTags), the Review
// board's bar (reviewboard.js fitBar) and the workspace Tree's head row (wstree.js fitHead) each
// take their first step. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const settle = () => sleep(400);
  const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  // edge is the least width (to a thousandth of a pixel) set(w) gives el's box with nothing of it cut,
  // as wbutil.overflows reads it; hi is a width with room to spare
  const edge = (el, set, hi) => {
    let lo = 0;
    set(hi);
    if (wbutil.overflows(el)) return NaN;
    while (hi - lo > 0.001) { const mid = (lo + hi) / 2; set(mid); if (wbutil.overflows(el)) lo = mid; else hi = mid; }
    return hi;
  };
  // short sets el's box 0.4px short of its edge
  const short = (el, set, hi) => { const w = edge(el, set, hi); set(w - 0.4); return w; };
  const px = w => `${w.toFixed(3)}px`;
  // the tests each fit used before: whole pixels, a tab's and a row's with no slack, the rest with 1px
  const roundedTight = e => e.scrollWidth > e.clientWidth;
  const rounded = e => e.scrollWidth > e.clientWidth + 1;
  // a pane's row of tabs as paneutil draws one (each label its long and short words), in a box of its own
  const tabsHost = () => {
    const host = document.createElement('div');
    host.className = 'tp';
    host.style.cssText = 'position: fixed; left: 13.3px; top: 60px; width: 700px; height: 60px; z-index: 99999; background: #222;';
    host.innerHTML = '<div class="tp-tabs" role="tablist">'
      + '<button class="tp-tab" role="tab" aria-selected="true"><span data-s="Open">Open comments</span><span class="tp-c">12</span></button>'
      + '<button class="tp-tab" role="tab" aria-selected="false"><span data-s="Done">Done comments</span><span class="tp-c">4</span></button></div>';
    document.body.append(host);
    return host;
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
      await settle();
      await part(async () => {
        // a tab 0.4px short of its label: the row steps to its compact words (fit 1)
        const host = tabsHost(), row = host.querySelector('.tp-tabs'), tab = row.querySelector('.tp-tab');
        tab.style.flex = 'none';
        short(tab, w => { tab.style.width = px(w); }, 300);
        const before = [wbutil.overflows(tab), roundedTight(tab)];
        CB.pane.fitTabs(host);
        check('fitTabs: a tab 0.4px short of its label (cut, where whole pixels read it whole): the row takes its compact words',
          [before, row.dataset.fit || '', tab.firstElementChild.textContent], [[true, false], '1', 'Open']);
        host.remove();
      });
      await part(async () => {
        // a row of tabs, each whole, 0.4px short of them: the row steps to its compact words (fit 1)
        const host = tabsHost(), row = host.querySelector('.tp-tabs'), tabs = [...row.querySelectorAll('.tp-tab')];
        for (const t of tabs) t.style.flex = 'none';
        row.style.flex = 'none';
        short(row, w => { row.style.width = px(w); }, 600);
        const before = [wbutil.overflows(row), roundedTight(row), tabs.some(wbutil.overflows)];
        CB.pane.fitTabs(host);
        check('fitTabs: a row 0.4px short of its whole tabs (cut, where whole pixels read it whole): it takes its compact words',
          [before, row.dataset.fit || '', tabs[0].firstElementChild.textContent], [[true, false, false], '1', 'Open']);
        host.remove();
      });
      await part(async () => {
        // a comment's tag chip 0.4px short of its words: its kind's dot, not its words with "…"
        const host = document.createElement('div');
        host.style.cssText = 'position: fixed; left: 13.3px; top: 140px; width: 800px; display: flex; z-index: 99999; background: #222;';
        host.innerHTML = CB.pane.util.tagChip('Bug · the export drops the last rows');
        document.body.append(host);
        const tag = host.querySelector('.pa-tag');
        short(tag, w => { tag.style.width = px(w); }, 320);
        const before = [wbutil.overflows(tag), rounded(tag)];
        CB.pane.fitTags(host);
        check('fitTags: a tag chip 0.4px short of its words (cut, where whole pixels read it whole): its dot, its words in its tooltip',
          [before, tag.classList.contains('pa-tag-dot-only'), tag.title], [[true, false], true, 'Bug · the export drops the last rows']);
        host.remove();
      });
      await part(async () => {
        // the workspace Tree's head row, at the step it has, 0.4px short of its parts: it takes the next
        // (fit-1 Home's name goes, fit-2 the buttons take a row of their own)
        CB.ws.setNav('tree');
        await settle();
        if (CB.wsTree.folded()) { CB.wsTree.toggle(); await settle(); }
        await until(() => !!$1('#wsnav .wn-head') && $1('#wsnav .wn-head').getClientRects().length > 0, 5000, 'the Tree\'s head');
        const nav = $1('#wsnav'), head = $1('#wsnav .wn-head');
        const step = () => (head.classList.contains('fit-2') ? 2 : head.classList.contains('fit-1') ? 1 : 0);
        const was = step();
        short(head, w => { nav.style.width = px(w); }, nav.getBoundingClientRect().width + 40);
        const before = [wbutil.overflows(head), rounded(head), step()];
        await frames();
        await sleep(150);
        check(`the Tree's fitHead: its head row, at step ${was}, 0.4px short of its parts (cut, where whole pixels read it whole): it takes the next step`,
          [before, step()], [[true, false, was], was + 1]);
        nav.style.width = '';
        await settle();
      });
      await part(async () => {
        // the Review board's bar, at the step it has, 0.4px short of its parts: it takes another
        CB.dash.show();
        CB.dash.setView('board');
        await until(() => !!$1('#dash [data-act="board-mode"][data-mode="review"]'), 5000, 'the Board\'s mode switch');
        $1('#dash [data-act="board-mode"][data-mode="review"]').click();
        await until(() => $1('#dash .bd-head.reviewing .rb-bar') && $1('#dash .rb-lanes'), 8000, 'the Review board, its bar in the header');
        await settle();
        const bar = $1('#dash .bd-head.reviewing .rb-bar');
        const step = () => { let n = 0; for (let i = 1; i <= 10; i++) if (bar.classList.contains('fit-' + i)) n = i; return n; };
        const was = step();
        bar.style.flex = 'none';
        short(bar, w => { bar.style.width = px(w); }, bar.getBoundingClientRect().width + 40);
        const before = [wbutil.overflows(bar), rounded(bar), step()];
        await frames();
        await sleep(150);
        check(`fitBar: the bar, at step ${was}, 0.4px short of its parts (cut, where whole pixels read it whole): it takes another step`,
          [before, step() > was], [[true, false, was], true]);
        bar.style.flex = '';
        bar.style.width = '';
        await settle();
      });
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
