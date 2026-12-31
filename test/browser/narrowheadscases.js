'use strict';
// narrowheadscases.js: two heads in a narrow window (o-home's W117 walk at 412), run in
// narrowheads.html, at the page's width and again in 412px and 380px frames (narrow.js).
// The Board in Review mode: every control of its header lies inside the header and the window, none
// under another thing (the one at its centre is itself), and the lanes start below the header; the
// bar, when the header's row cannot hold it, takes a row of its own there and the header grows.
// A workspace in Tree mode, the Tree unfolded: the Tree's head keeps inside the Tree, the workspace
// header's controls (Back to Board first) lie under nothing and inside the window, as do the side
// slots and the strips; asking for the left slot there folds the Tree and opens the slot's drawer at
// its minimum. It writes {cases: [{label, ok, got, want}], error} into #out.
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
        // w133c2: Card, Rows and CI keep their words beside the title as data-rb-tip, not data-tip, which tips.js
        // takes for a tip of the page's own and leaves to the browser
        const fbtn = head.querySelector('.rb-fbtn');
        if (!window.NARROW) {
          fbtn.click();
          await until(() => [...head.querySelectorAll('.rb-opt')].some(o => o.checkVisibility()), 5000, 'the Filters popover open');
          const opts = [...head.querySelectorAll('.rb-opt')].filter(o => o.checkVisibility());
          const rests = [];
          for (const o of opts) rests.push(`${o.dataset.rb}:${o.dataset.v} ${await tipRest(o)}`);
          fbtn.click();
          await until(() => fbtn.getAttribute('aria-expanded') === 'false', 5000, 'the Filters popover shut');
          check(`at ${W}: the Review board's Card, Rows and CI choices show their tips in the app's popover`,
            [opts.length > 0, rests.filter(r => !r.endsWith(' popover'))], [true, []]);
        }
        check(`at ${W}: Search, Add PRs, Clean up and Refresh are there to press`, ['.rb-search-in', '.rb-addprs', '.rb-cleanup', '.rb-refresh'].map(s => !!head.querySelector(s) && head.querySelector(s).checkVisibility()), [true, true, true, true]);
        if (window.NARROWGUARD) check(`at ${W}: no button of the header cut off`, NARROWGUARD.cut(head), []);
        // w133p: the Filters popover lies inside the window, and each of its choices, scrolled to inside
        // it (and nothing around it scrolled: the header clips), lies there too under nothing, at every
        // width: none out of reach
        const pop = head.querySelector('.rb-fpop');
        const openFilters = async open => {
          if ((fbtn.getAttribute('aria-expanded') === 'true') !== open) fbtn.click();
          await until(() => fbtn.getAttribute('aria-expanded') === String(open), 5000, `the Filters popover ${open ? 'open' : 'shut'}`);
          await settle();
        };
        // reach: [the popover inside the window (left, top, right, bottom), nothing around it scrolled,
        // the choices out of reach]
        const reach = () => {
          const pr = boxOf(pop);
          const around = () => { const at = []; for (let p = pop.parentElement; p; p = p.parentElement) at.push([p, p.scrollLeft, p.scrollTop]); return at; }, still = around();
          const moved = () => around().filter(([p, l, t], i) => l !== still[i][1] || t !== still[i][2]).map(([p, l, t]) => `${p.tagName.toLowerCase()}.${String(p.className).split(' ')[0]} scrolled ${l},${t}`);
          const choices = [...pop.querySelectorAll('.rb-opt, .rb-check, .rb-chip')].filter(o => o.checkVisibility());
          const unreached = choices.flatMap(o => {
            o.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            const r = boxOf(o), name = o.dataset.rb ? `${o.dataset.rb}:${o.dataset.v}` : nameOf(o);
            if (r.left < pr.left - 0.5 || r.right > pr.right + 0.5 || r.top < pr.top - 0.5 || r.bottom > pr.bottom + 0.5) return [`${name}: outside the popover`];
            if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) return [`${name}: past the window`];
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return top && o.contains(top) ? [] : [`${name}: under ${top ? nameOf(top) : 'nothing'}`];
          });
          const scrolled = moved();
          for (const [p, l, t] of still) { p.scrollLeft = l; p.scrollTop = t; }
          return [choices.length > 6, [pr.left >= -0.5, pr.top >= -0.5, pr.right <= innerWidth + 0.5, pr.bottom <= innerHeight + 0.5], scrolled, unreached];
        };
        const REACHED = [true, [true, true, true, true], [], []];
        if (fbtn.checkVisibility()) {
          await openFilters(true);
          check(`at ${W}: the Filters popover inside the window, and every choice in it there to press`, reach(), REACHED);
          await openFilters(false);
        }
        // w133q: in a narrow window (its frame, which the page sizes): narrowed with the popover open, it
        // moves back inside once the bar has fitted itself again; made 240 tall, the popover stops above
        // the window's foot, its choices scrolling inside it, so every one is still there to press,
        // whether it opened before the window shrank or after
        const frame = window.NARROW && window.frameElement;
        if (frame && fbtn.checkVisibility()) {
          const size = (w, h) => { frame.style.width = `${w}px`; frame.style.height = `${h}px`; };
          await openFilters(true);
          // the resize reaches the frame's page on a frame of its own: the case waits for the popover's
          // place to follow it, or for 20s
          const placed = (w, h) => until(() => { const r = boxOf(pop); return innerWidth === w && innerHeight === h && r.right <= innerWidth - 7.5 && r.bottom <= innerHeight - 7.5; }, 20000, false);
          size(W - 48, 900);
          await placed(W - 48, 900);
          check(`at ${W}: the window narrowed to ${W - 48} with the Filters popover open, it moves back inside`, reach(), REACHED);
          size(W - 48, 240);
          await placed(W - 48, 240);
          check(`at ${W}: the window then made 240 tall, the popover stops above its foot and every choice scrolls into reach inside it`, [reach(), pop.scrollHeight > pop.clientHeight], [REACHED, true]);
          await openFilters(false);
          await openFilters(true);
          check(`at ${W - 48} x 240: the Filters popover opened there, every choice scrolls into reach inside it`, [reach(), pop.scrollHeight > pop.clientHeight], [REACHED, true]);
          await openFilters(false);
          size(W, 900);
          await settle();
        }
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
        if (window.NARROW) check(`at ${W}: in Tree mode the Tree folded to its rail, the editor's room`, [CB.wsTree.folded(), $1('#app').classList.contains('left-drawer')], [true, true]);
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
          // the left slot asked for where its minimum has no room beside the Tree: the Tree folds, the
          // slot's drawer (w134f) open over the editor at its minimum at the least
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await settle();
          await settle();
          check(`at ${W}: the left slot asked for beside the Tree folds the Tree, the slot's drawer open at its minimum, nothing past the window`,
            [CB.wsTree.folded(), $1('#app').classList.contains('drawer-open'), Math.round(boxOf($1('#sidebar')).width) >= 160, pastRight(['#wshead', '#sidebar', '#center', '#rpanel', '#rstrip'])], [true, true, true, []]);
          (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await settle();
          await settle();
          check(`at ${W}: the drawer shut, the Tree stays folded (no room for it to come back)`, [$1('#app').classList.contains('drawer-open'), CB.wsTree.folded()], [false, true]);
        }
      });
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
