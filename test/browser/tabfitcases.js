'use strict';
// tabfitcases.js: the top tabs in the room they have (W134e), run in tabfit.html, at the page's width
// and again in 412px and 380px frames (narrow.js). At 380 and 360 wide the row of tabs (Home, Board,
// Environments, Stats) took 397px and Stats was cut to "Sta" or "S" by #app's overflow. It holds:
// every tab whole, inside the row and the window, under nothing, in the window as it is and, in a
// narrow frame, with the app 360 and 330 wide (tighter tabs, then Envs for Environments, whose full
// name stays its accessible name); a wide window keeps the tabs as they were; and with the app too
// narrow even for that (260), the row scrolls, and whichever tab is selected is whole in view. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(25); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const row = () => $1('#homeTabs');
  const tabsOf = () => [...row().querySelectorAll('[data-tab]')];
  // cut: the tabs not whole inside the row and the window, or whose middle shows something else
  const cut = () => {
    const h = row().getBoundingClientRect();
    return tabsOf().flatMap(t => {
      const r = t.getBoundingClientRect(), name = t.dataset.tab;
      if (r.left < h.left - 0.5 || r.right > h.right + 0.5 || r.left < -0.5 || r.right > innerWidth + 0.5) return [`${name}: cut (${Math.round(r.left)}..${Math.round(r.right)} in ${Math.round(h.left)}..${Math.round(h.right)})`];
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return top && t.contains(top) ? [] : [`${name}: under ${top ? top.id || top.className || top.tagName : 'nothing'}`];
    });
  };
  // names: each tab's name as a screen reader has it (its text but what is aria-hidden), its count left out
  const names = () => tabsOf().map(t => [...t.childNodes].filter(n => !(n.nodeType === 1 && (n.getAttribute('aria-hidden') === 'true' || n.classList.contains('tab-badge') || getComputedStyle(n).display === 'none'))).map(n => n.textContent).join('').trim());
  const seen = () => tabsOf().map(t => [...t.children].filter(n => !n.classList.contains('tab-badge') && n.getClientRects().length && n.getBoundingClientRect().width > 1).map(n => n.textContent).join(''));
  const narrowTo = async w => { $1('#app').style.width = w ? w + 'px' : ''; await frames(); await sleep(150); await frames(); };

  // a ResizeObserver loop (an observer whose callback changes the size of a box it observes) the
  // browser reports as an error event: none from the row's fit
  const loops = [];
  addEventListener('error', e => { if (/ResizeObserver/.test(String(e.message))) loops.push(String(e.message)); });
  addEventListener('DOMContentLoaded', async () => {
    try {
      const W = window.NARROW || innerWidth;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
      await sleep(500);
      CB.dash.show();
      CB.shell.tabs.show('home');
      await until(() => tabsOf().length >= 4 && !$1('#homebar').classList.contains('hidden'), 8000, 'the top tabs');
      await sleep(400);
      await part(async () => {
        check(`at ${W}: every top tab whole, inside the row and the window, under nothing${W > 700 ? ', drawn as before (not tightened, full labels)' : ''}`,
          [cut(), W > 700 ? [row().classList.contains('tabs-tight'), seen()] : []], [[], W > 700 ? [false, ['Home', 'Board', 'Environments', 'Stats']] : []]);
      });
      // the app narrower still, as a window of that width (only where the window is narrow: in a wide one
      // the app keeps its wide grid, panes and all)
      if (window.NARROW) {
        await part(async () => {
          await narrowTo(360);
          check(`at ${W}, the app 360 wide: every top tab whole, inside the row and the window, under nothing, by their full names`,
            [cut(), names()], [[], ['Home', 'Board', 'Environments', 'Stats']]);
          // a redraw that needs a new fit has it at once, not a frame later (a tab more: a page under a view)
          CB.shell.tabs.register({ id: 'w134e', label: 'Extra view', order: 60 });
          const now = [row().classList.contains('tabs-short')];
          CB.shell.tabs.register({ id: 'w134e', label: 'Extra view', order: 60, hidden: true });
          now.push(row().classList.contains('tabs-short'));
          check(`at ${W}, the app 360 wide: a tab more needs short labels, and has them as the row is drawn, none once it goes`, now, [true, false]);
          await narrowTo(330);
          check(`at ${W}, the app 330 wide: every top tab whole, Environments drawn as Envs, its full name still its name`,
            [cut(), seen(), names()], [[], ['Home', 'Board', 'Envs', 'Stats'], ['Home', 'Board', 'Environments', 'Stats']]);
        });
        await part(async () => {
          await narrowTo(260);
          const got = [];
          for (const id of ['stats', 'home', 'envs', 'board']) {
            CB.shell.tabs.show(id);
            await frames();
            await sleep(200);
            const sel = row().querySelector('[aria-selected="true"]'), h = row().getBoundingClientRect(), r = sel ? sel.getBoundingClientRect() : null;
            got.push([id, sel ? sel.dataset.tab : '', !!r && r.left >= h.left - 0.5 && r.right <= h.right + 0.5]);
          }
          check(`at ${W}, the app 260 wide: the row scrolls, and the tab selected is whole in view, each in turn`,
            [getComputedStyle(row()).overflowX, row().scrollWidth > row().clientWidth, got],
            ['auto', true, [['stats', 'stats', true], ['home', 'home', true], ['envs', 'envs', true], ['board', 'board', true]]]);
          // scrolled to its end (Stats), then wider: every tab whole short of the last step, not the first
          // one left scrolled away (a row as wide as its tabs kept its scroll while they fitted, and once
          // a fit widened them it read the scrolled row as fitting: at 348, Home cut by 37px)
          const left = [];
          let ends = 0;
          for (let w = 300; w <= 380; w += 2) {
            await narrowTo(260);
            CB.shell.tabs.show('stats');
            await frames();
            if (row().scrollLeft > 0) ends++;
            await narrowTo(w);
            if (cut().length && !row().classList.contains('tabs-short')) left.push(`${w}: ${cut().join('; ')} (${row().className})`);
          }
          check(`at ${W}, the app 260 wide, the row scrolled to Stats, then 300 to 380 wide: every tab whole short of the last step`, [ends, left], [41, []]);
          CB.shell.tabs.show('home');
          await narrowTo(0);
        });
        // the bar's room taken by something beside the row (the view's own tools), the bar's width the
        // same: fitted again
        await part(async () => {
          await narrowTo(360);
          const before = [cut(), row().classList.contains('tabs-tight')];
          const tools = $1('#homeTools'), was = tools.innerHTML;
          tools.innerHTML = '<button style="width:56px;flex:none">Tools</button>';
          await frames(); await sleep(150); await frames();
          const taken = [cut().length === 0 || row().classList.contains('tabs-short'), row().classList.contains('tabs-short')];
          tools.innerHTML = was;
          await narrowTo(0);
          check(`at ${W}, the app 360 wide: the view's tools taking 56px more of the bar, the row is fitted again, every tab whole`, [before, taken], [[[], true], [true, true]]);
        });
        // a fit that finds the row scrolled reads it from its start: at 330 (short labels fit, tight ones
        // do not) the row drawn with full labels and scrolled 40px, the fit run at once, before any
        // frame; read from the scroll, each step's layout clamping it to that step's overflow, the row
        // read as fitting with tight tabs, Home scrolled away (w134e2: deterministic, where the widening
        // sweep above met it only when a frame ran the fit before the browser clamped an old scroll)
        await part(async () => {
          await narrowTo(330);
          row().classList.remove('tabs-tight', 'tabs-short');
          row().scrollLeft = 40;
          const s0 = row().scrollLeft;
          CB.shell.tabs.fit();
          const got = [s0, cut(), seen()];
          await narrowTo(0);
          check(`at ${W}, the app 330 wide, the row scrolled 40px when the fit runs: fitted from its start, every tab whole by their short labels`, got, [40, [], ['Home', 'Board', 'Envs', 'Stats']]);
        });
        // the page's fonts come in, its tabs' words wider, the row's room the same: fitted again at once
        await part(async () => {
          await narrowTo(360);
          const before = [cut(), row().classList.contains('tabs-short')];
          row().style.setProperty('--fs-base', '16px');
          document.fonts.dispatchEvent(new Event('loadingdone'));
          const grown = [cut(), row().classList.contains('tabs-short')];
          row().style.removeProperty('--fs-base');
          await narrowTo(0);
          check(`at ${W}, the app 360 wide: the page's fonts come in with wider words, and the row is fitted again as they do, every tab whole`,
            [before, grown], [[[], false], [[], true]]);
        });
        // the app a half pixel at a time from 360 to 290: once fitted, no tab cut by any part of a pixel,
        // unless the row is at its last step (short labels), where it scrolls
        await part(async () => {
          const bad = [];
          for (let w = 360; w >= 290; w -= 0.5) {
            $1('#app').style.width = w + 'px';
            await frames();
            if (wbutil.overflows(row()) && !row().classList.contains('tabs-short')) bad.push(`${w}: cut ${row().className}`);
          }
          await narrowTo(0);
          check(`at ${W}, the app 360 to 290 wide a half pixel at a time: no tab cut by any part of a pixel short of the last step`, bad, []);
        });
      }
      check(`at ${W}: no ResizeObserver loop as the row is fitted`, loops, []);
      if (window.ERRORS && ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
