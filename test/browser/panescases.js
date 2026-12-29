'use strict';
// panescases.js: the browser test of the pane slots each workspace keeps (app.js's places), run in
// panes.html (run.mjs) on overviewstub.js's workspaces. A workspace not seen yet starts from the
// defaults; one left with its left slot resized or on Find, its right slot maximized, its bottom slot
// resized or minimized comes back so; another workspace never takes them; a tab closed and opened
// again keeps them, and localStorage keeps them (rp.v 3) for the next page. It writes {cases: [{label, ok,
// got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  // framesOf counts, for each read, the 60fps frames over which it changes while el's animations and
  // transitions run, stepping them by hand (the runner's virtual time draws no frame by frame), then
  // finishes them: 0 for a change made in one go
  const FRAME = 1000 / 60;
  const framesOf = (el, ...reads) => {
    const as = el.getAnimations().filter(a => a.effect.getComputedTiming().endTime > 0);
    if (!as.length) return reads.map(() => 0);
    const end = Math.max(...as.map(a => a.effect.getComputedTiming().endTime));
    for (const a of as) { a.pause(); a.currentTime = 0; }
    const n = reads.map(() => 0);
    let last = reads.map(r => r());
    for (let t = FRAME; t < end + FRAME; t += FRAME) {
      for (const a of as) a.currentTime = Math.min(t, a.effect.getComputedTiming().endTime);
      const now = reads.map(r => r());
      now.forEach((v, i) => { if (v !== last[i]) n[i]++; });
      last = now;
    }
    for (const a of as) a.finish();
    return n;
  };
  const $1 = s => document.querySelector(s);
  const shown = s => !$1(s).classList.contains('hidden');
  // drag pulls a splitter by dx, dy px as a mouse does
  const drag = (sel, dx, dy) => {
    const r = $1(sel).getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    $1(sel).dispatchEvent(new MouseEvent('mousedown', { clientX: x, clientY: y, bubbles: true, cancelable: true }));
    dispatchEvent(new MouseEvent('mousemove', { clientX: x + dx, clientY: y + dy }));
    dispatchEvent(new MouseEvent('mouseup', { clientX: x + dx, clientY: y + dy }));
  };
  // panes is what each slot shows: the left pane and width, the right pane and width, the bottom
  // pane and height, and the slot maximized
  const panes = () => ({
    left: CB.panes.active('left') || null, sideW: $1('#sidebar').offsetWidth || Math.round(parseFloat($1('#sidebar').style.width)),
    right: CB.panes.active('right') || null, rpW: CB.panes.visible('right') ? parseFloat($1('#rpanel').style.getPropertyValue('--rp-w')) : null,
    bottom: CB.panes.active('bottom') || null, bottomH: CB.panes.visible('bottom') ? $1('#bpanel').offsetHeight : null,
    max: ['left', 'right', 'bottom'].find(s => CB.panes.maximized(s)) || null,
  });
  const DEFAULTS = { left: 'project', sideW: 340, right: null, rpW: null, bottom: 'terminal', bottomH: 280, max: null };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      const go = async (path, pid) => { CB.ws.open(path); await until(() => S.pid === pid); await sleep(150); };

      check('a workspace not seen yet: the defaults', panes(), DEFAULTS);

      drag('#splitSide', 100, 0);
      CB.panes.show('walkthrough');
      CB.panes.maximize('right');
      CB.find.open({ query: 'retry', focus: false });
      await until(() => shown('#bottom'));
      drag('#splitBot', 0, -60);
      const a12 = panes();
      check('ACME-12 resized, Find on the left, the right pane maximized', [a12.sideW, a12.left, a12.right, a12.max, a12.bottomH], [440, 'find', 'walkthrough', 'right', 340]);

      await go(P.web, 'web');
      check('another workspace not seen yet: the defaults, nothing of ACME-12', panes(), DEFAULTS);
      CB.views.show('changes');
      CB.panes.minimize('bottom');
      drag('#splitSide', -60, 0);
      const web = panes();
      check('web: the Changes view, narrower, the bottom minimized', [web.left, web.sideW, web.bottom], ['changes', 280, null]);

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
      const of = path => { const p = kept['ws:' + path]; return p && [p.left.tab, p.left.w, p.right.tab, p.right.shown, p.right.max, p.bottom.shown, p.bottom.h]; };
      check('localStorage keeps each slot for the next page', [of(P.a12), of(P.web), JSON.parse(localStorage.getItem('cb.rp.v'))],
        [['find', 440, 'walkthrough', true, true, true, 340], ['changes', 280, 'comments', false, false, false, 280], 3]);

      await go(P.nt, 'nt-tidy-docs');
      check('a third, not seen yet: the defaults again', panes(), DEFAULTS);
      CB.panes.maximize('left');
      const box = sel => $1(sel).getBoundingClientRect();
      check('the left pane maximized covers the editor from the left strip to the right one', [Math.round(box('#sidebar').left) === Math.round(box('#toolstrip').right), Math.round(box('#sidebar').right) === Math.round(box('#rstrip').left), box('#sidebar').width > 600], [true, true, true]);
      CB.panes.maximize('left', false);
      check('restored, it is as wide as before', $1('#sidebar').offsetWidth, 340);
      drag('#splitSide', 2000, 0);
      CB.panes.show('walkthrough');
      await sleep(250);
      drag('#splitRight', -2000, 0);
      const fits = () => [document.documentElement.scrollWidth <= innerWidth, $1('#rstrip').getBoundingClientRect().right <= innerWidth, $1('#center').offsetWidth >= 240];
      check('both side panes dragged wide: nothing passes the window and the editor keeps its width', fits(), [true, true, true]);
      $1('#splitRight').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      $1('#splitSide').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      check('a double-click on a splitter gives its slot the default width back, fitted beside a readable editor', [$1('#sidebar').offsetWidth >= 240, $1('#rpanel').offsetWidth >= 280, $1('#center').offsetWidth >= 480, ...fits()], [true, true, true, true, true, true]);
      CB.rp.hide('walkthrough');
      check('with the right pane away the left one is as wide as asked', $1('#sidebar').offsetWidth, 340);
      drag('#splitSide', 100, 0);
      drag('#splitBot', 0, -60);
      const dragged = [panes().sideW, panes().bottomH];
      CB.palette.commands().find(c => c.id === 'dock.sizes').run({});
      check('Reset pane sizes gives the defaults back and says so, with Undo', [panes().sideW, panes().bottomH, $1('#toast > .nb:not(.mo-ghost) .nb-t').textContent, $1('#toast .nb-undo').firstChild.textContent.trim()], [340, 280, 'Pane sizes reset', 'Undo']);
      $1('#toast .nb-undo').click();
      check('Undo puts back the sizes it had', [panes().sideW, panes().bottomH], dragged);
      CB.rp.slots.resetSizes();
      CB.panes.show('walkthrough');
      // docking: a pane moves to another slot with its strip icon, and Reset layout sends it home
      const hostOf = id => { const el = document.querySelector(`.rp-body[data-rp-pane="${id}"]:not([data-override])`); return el && el.parentElement.id; };
      const stripOf = id => document.querySelector(`.vstrip [data-rtool="${id}"], .vstrip [data-bpane="${id}"]`).closest('.vstrip').id;
      CB.dock.move('agent', 'right');
      check('the Agent moved to the right: its body, its strip icon, and it shows there', [hostOf('agent'), stripOf('agent'), CB.panes.active('right'), CB.dock.layout()], ['rpanel', 'rstrip', 'agent', { agent: 'right' }]);
      CB.dock.move('terminal', 'left');
      check('the Terminals moved to the left show in the sidebar', [hostOf('terminal'), stripOf('terminal'), CB.panes.active('left'), ...fits()], ['sidebar', 'toolstrip', 'terminal', true, true, true]);
      CB.panes.show('walkthrough');
      check('another right pane takes the slot from the Agent docked there', [CB.panes.active('right'), hostOf('walkthrough')], ['walkthrough', 'rpanel']);
      $1('.pane-head[data-slot="right"] [data-act="menu"]').click();
      const menuItems = [...document.querySelectorAll('#menu .mi')].map(m => m.textContent.trim());
      check('the pane head\'s menu moves the pane and resets the layout', ['Move to left', 'Move to bottom', 'Reset layout'].map(t => menuItems.includes(t)), [true, true, true]);
      [...document.querySelectorAll('#menu .mi')].find(m => m.textContent.trim() === 'Reset layout').click();
      // T2-B: Layout for this workspace only, on, is checked in the menu's check column, its words
      // at the one left edge every row's start at (not a check icon inside its words)
      {
        const rowOf = t => [...document.querySelectorAll('#menu .mi')].find(m => (m.querySelector('.cb-mlabel') || m).textContent.trim() === t);
        const edges = () => [...new Set([...document.querySelectorAll('#menu .cb-mi .cb-mlabel')].map(l => {
          const t = document.createTreeWalker(l, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode(), r = document.createRange();
          r.selectNodeContents(t);
          return Math.round(r.getClientRects()[0].left);
        }))];
        const own = () => { $1('.pane-head[data-slot="right"] [data-act="menu"]').click(); const r = rowOf('Layout for this workspace only'); const c = r && r.querySelector('.cb-mcheck'); return [!r ? 'no row' : c ? c.textContent : 'no check column', r ? r.querySelectorAll('.cb-mlabel svg').length : -1, edges().length]; };
        const off = own();
        rowOf('Layout for this workspace only').click();
        const on = own();
        rowOf('Layout for this workspace only').click();
        check('T2-B: Layout for this workspace only shows on as a ✓ in the menu\'s check column, every row\'s words at one left edge, off or on', [off, on], [['no check column', 0, 1], ['✓', 0, 1]]);
      }
      check('Reset layout: every pane back in its own slot', [hostOf('agent'), hostOf('terminal'), stripOf('agent'), stripOf('terminal'), CB.dock.layout()], ['bpanel', 'bpanel', 'toolstrip', 'toolstrip', {}]);
      const open = slot => !$1({ left: '#sidebar', right: '#rpanel', bottom: '#bpanel' }[slot]).classList.contains('hidden');
      CB.panes.show('agent');
      CB.dock.move('agent', 'right');
      check('the active tab leaving the bottom slot: the slot it left shuts, opening no other pane there (Z6-10)', [open('bottom'), CB.panes.active('bottom'), CB.panes.active('right')], [false, '', 'agent']);
      CB.panes.show('project');
      CB.dock.move('walkthrough', 'left');
      {
        // Z8-15/16: a head of several panes is a tablist of tabs, its shown one selected; a head of one
        // is that pane's title, a heading; a strip button says whether its pane shows (a toggle). Agent
        // goes back to the bottom for it: the bottom slot shut when Agent left it (Z6-10)
        CB.dock.move('agent', 'bottom');
        CB.panes.show('agent');
        const bottom = $1('.pane-head[data-slot="bottom"] .pane-tabs'), tabs = [...bottom.querySelectorAll('[data-tab]')];
        const single = [...document.querySelectorAll('.pane-head .pane-title')].filter(t => t.offsetParent);
        const strip = [...document.querySelectorAll('#rstrip .vs-btn:not(.hidden), #toolstrip .vs-btn:not(.hidden)')];
        check('Z8-15: a pane head of several panes is a tablist, each a tab, one selected; one of a single pane is a heading; a strip button is pressed while its pane shows',
          [bottom.getAttribute('role'), tabs.every(b => b.getAttribute('role') === 'tab'), tabs.filter(b => b.getAttribute('aria-selected') === 'true').length, single.length > 0 && single.every(t => t.getAttribute('role') === 'heading' && t.getAttribute('aria-level') === '2'),
            strip.length > 0 && strip.every(b => b.getAttribute('aria-pressed') === String(b.classList.contains('active')))],
          ['tablist', true, 1, true, true]);
      }
      CB.dock.reset();
      check('Reset layout leaves no slot closed that showed a pane', [open('left'), CB.panes.active('left'), open('bottom'), hostOf('walkthrough'), CB.dock.layout()], [true, 'project', true, 'rpanel', {}]);
      {
        // Z6-10: with one pane open, moving it round the slots opens nothing else; each slot it left
        // shows what it showed before it came, the bottom its Terminals again
        CB.panes.hide('right'); CB.panes.show('terminal'); CB.panes.show('changes');
        await sleep(30);
        const at = () => ['left', 'right', 'bottom'].map(sl => (open(sl) ? CB.panes.active(sl) : ''));
        const start = at(), sideW = () => Math.round($1('#sidebar').getBoundingClientRect().width), w0 = sideW();
        CB.dock.move('changes', 'right'); const r = at();
        CB.dock.move('changes', 'bottom'); const b = at();
        CB.dock.move('changes', 'left'); const l = at();
        await sleep(300);
        check('moving a pane right, to the bottom and home again opens no other pane; the bottom shows its Terminals again, the left its width (Z6-10)',
          [start, r, b, l, sideW() === w0], [['changes', '', 'terminal'], ['', 'changes', 'terminal'], ['', '', 'changes'], ['changes', '', 'terminal'], true]);
        CB.dock.reset();
      }
      {
        // Z8-06: the left slot's own views swap their bodies as the right and bottom panes do
        CB.panes.show('project');
        await sleep(200);
        for (const a of document.getAnimations()) a.finish();
        CB.motion.reduced(false);
        const fades = sel => document.querySelector(sel).getAnimations().map(a => Math.round(a.effect.getTiming().duration));
        CB.panes.show('changes');
        await sleep(0);
        const toChanges = fades('#viewChanges');
        for (const a of document.getAnimations()) a.finish();
        CB.panes.show('find');
        await sleep(0);
        const toFind = fades('#bottom');
        for (const a of document.getAnimations()) a.finish();
        CB.panes.show('project');
        await sleep(0);
        const toFiles = fades('#viewProject');
        CB.motion.reduced(null);
        for (const a of document.getAnimations()) a.finish();
        check('the left slot\'s Files, Changes and Find come in by the same body swap as the right and bottom panes (Z8-06)',
          [toChanges.length > 0, toFind.length > 0, toFiles.length > 0], [true, true, true]);
      }
      localStorage.removeItem('cb.dock.layout');

      // FA7: Files and Changes docked to the bottom (each moves alone, dock-split): their tabs side by
      // side after the bottom's own, no title row, Files' actions in the slot head's ⋯; home again,
      // the title row is back
      CB.panes.show('project');
      CB.dock.move('project', 'bottom');
      CB.dock.move('changes', 'bottom');
      CB.panes.show('project');
      await sleep(60);
      const btabs = [...document.querySelectorAll('.pane-head[data-slot="bottom"] .pane-tabs [data-tab]')].map(b => b.dataset.tab);
      const ownHome = btabs.filter(id => id !== 'project' && id !== 'changes');
      const shownHead = () => { const h = $1('#viewProject > .panel-head'); return !!h && h.offsetParent !== null && getComputedStyle(h).display !== 'none'; };
      $1('.pane-head[data-slot="bottom"] [data-act="menu"]').click();
      const filesMenu = [...document.querySelectorAll('#menu .mi')].map(m => m.textContent.replace(/\s+/g, ' ').trim());
      hideMenu();
      check('owner FA7: Files and Changes docked to the bottom: Project and Changes side by side after the bottom\'s own tabs, no title row, the root row shown, its actions in the head\'s ⋯',
        [btabs.slice(-2), btabs.slice(0, ownHome.length).join(), shownHead(), !!$1('#tree .trow.root') && $1('#tree .trow.root').offsetParent !== null, filesMenu.slice(0, 3)],
        [['project', 'changes'], ownHome.join(), false, true, ['Select opened file⌥F1', 'Collapse all', 'Switch project…']]);
      CB.dock.reset();
      CB.panes.show('project');
      await sleep(60);
      check('Files back home in the sidebar has its title row again', shownHead(), true);
      localStorage.removeItem('cb.dock.layout');

      // Walkthrough in the bottom slot: its strip button left #rstrip, and marking it must not throw
      CB.dock.move('walkthrough', 'bottom');
      CB.panes.show('walkthrough');
      let threw = '';
      try { tourButton(); endTour(); } catch (e) { threw = String(e); }
      check('Walkthrough moved to the bottom slot: its strip button is marked there, nothing throws',
        [threw, hostOf('walkthrough'), !!$1('#rstrip [data-rtool="walkthrough"]'), !!$1('[data-rtool="walkthrough"]'), typeof $1('[data-rtool="walkthrough"]').title], ['', 'bpanel', false, true, 'string']);
      CB.dock.reset();
      localStorage.removeItem('cb.dock.layout');

      // Env in the bottom slot, the right slot on another pane: it asks its own slot whether it shows, and draws
      if (CB.rpTabs.env && $1('#rpEnv')) {
        CB.panes.show('comments');
        CB.dock.move('env', 'bottom');
        CB.panes.show('env');
        await sleep(60);
        check('Env moved to the bottom slot draws there, the right slot on another pane', [hostOf('env'), CB.panes.active('right') !== 'env', !!$1('#bpanel #rpEnv .pa')], ['bpanel', true, true]);
        CB.dock.reset();
        localStorage.removeItem('cb.dock.layout');
      }
      CB.panes.show('terminal');

      // a maximized pane: the icon of a pane behind it brings that pane back, Esc restores
      CB.panes.show('project');
      CB.panes.show('walkthrough');
      CB.panes.maximize('right');
      check('the keyboard is in the maximized pane, not in what it covers', $1('#rpanel').contains(document.activeElement), true);
      $1('#toolstrip [data-view="project"]').click();
      check('the strip icon of a pane behind a maximized one brings it back in view', [CB.panes.maximized('right'), CB.panes.active('left'), CB.panes.active('right')], [false, 'project', 'walkthrough']);
      CB.panes.maximize('right');
      $1('#rpanel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('Esc restores a maximized pane', [CB.panes.maximized('right'), CB.panes.visible('right')], [false, true]);
      CB.find.open({ query: 'retry', focus: false });
      await until(() => shown('#bottom'));
      const lit = () => [...document.querySelectorAll('#toolstrip > .vs-btn')].find(b => (b.dataset.view || b.dataset.lpane) === 'find');
      lit().click();
      const folded = CB.panes.active('left');
      lit().click();
      await until(() => shown('#bottom'), 3000);
      check('the left pane folded on Find unfolds on Find', [folded, CB.panes.active('left')], ['', 'find']);
      // the workspace Tree (a stand-in here) gives before the panes do, and that fold is not the user's
      const nav = $1('#wsnav'), folds = [], real = Object.getOwnPropertyDescriptor(window, 'innerWidth');
      const treeFolded = () => nav.classList.contains('folded');
      const sizeTree = () => { nav.style.width = treeFolded() ? '58px' : '280px'; };
      const resized = w => { if (w) Object.defineProperty(window, 'innerWidth', { get: () => w, configurable: true }); dispatchEvent(new Event('resize')); };
      CB.wsTree = { toggle(opts) { folds.push(opts || null); nav.classList.toggle('folded'); sizeTree(); } };
      CB.panes.show('project');
      CB.panes.show('walkthrough');
      const wide = 2400, narrow = innerWidth;
      nav.classList.remove('hidden', 'folded');
      sizeTree();
      resized(wide);
      check('a Tree with room beside the panes stays', [treeFolded(), folds.slice()], [false, []]);
      resized(narrow);
      check('the window narrowing until it squeezes the panes folds it to its rail, a fold the Tree does not store', [treeFolded(), folds.slice()], [true, [{ transient: true }]]);
      nav.classList.remove('folded');
      sizeTree();
      resized();
      check('unfolded by hand while it is tight, it stays', [treeFolded(), folds.length], [false, 1]);
      resized(narrow - 80);
      check('until the window gets narrower: it folds again', [treeFolded(), folds.slice()], [true, [{ transient: true }, { transient: true }]]);
      resized(wide);
      check('and it comes back by itself once there is room', [treeFolded(), folds.length, folds.every(f => f && f.transient)], [false, 3, true]);
      Object.defineProperty(window, 'innerWidth', real);
      nav.classList.add('hidden');
      nav.style.width = '';
      delete CB.wsTree;
      resized();
      check('every strip, fold and pane-head control is an icon button', [...document.querySelectorAll('.vstrip .vs-btn, .pane-head .pane-act')].filter(b => !b.classList.contains('ib')).map(b => b.id || b.dataset.act), []);
      // the server out of reach while a workspace shows: the status bar says so in Home's words
      {
        const conn = document.querySelector('#sbConn'), fetchWas = window.fetch, homeEl = document.querySelector('.hm');
        const homeWas = homeEl ? homeEl.style.display : '';
        if (homeEl) homeEl.style.display = 'none';
        window.fetch = async (url, opts) => { if (String(url).includes(connutil.PROBE_PATH)) throw new TypeError('Failed to fetch'); return fetchWas(url, opts); };
        await CB.reach.probe();
        check('the server out of reach: the status bar says it in the words Home uses, with Try again', [conn.classList.contains('hidden'), conn.querySelector('.sb-full').textContent, conn.querySelector('button').textContent, CB.reach.down()], [false, connutil.line(), connutil.WORDS.retry, true]);
        window.fetch = fetchWas;
        conn.querySelector('button').click();
        await until(() => conn.classList.contains('hidden'), 3000);
        check('Try again, the server answering: the band goes', [conn.classList.contains('hidden'), CB.reach.down()], [true, false]);
        if (homeEl) homeEl.style.display = homeWas;
      }
      // the one clock of a first load: one record per key, a repaint at 300 ms, 3 s and 8 s, none after the answer
      {
        let runs = 0;
        const w1 = CB.pane.waiting('t', () => { runs++; }), w2 = CB.pane.waiting('t', () => { runs++; });
        const sameSince = w1.since === w2.since && w1 === w2;
        await sleep(8100);
        const by8 = runs;
        CB.pane.answered('t');
        const w3 = CB.pane.waiting('t2', () => { runs++; });
        CB.pane.answered('t2');
        await sleep(3100);
        check('CB.pane.waiting: one record per key, three repaints by 8.1 s, none once answered', [sameSince, by8, runs, w1.waited() >= 8100, typeof w3.since], [true, 3, 3, true, 'number']);
      }
      // a stage's timer that fires with the wall clock a little behind it (Chrome's 300 ms timer can
      // read Date.now 299 ms on) still paints that stage: waited never reads less than it
      {
        const realNow = Date.now, after = CB.pane.util.LOADING_AFTER;
        let read = -1;
        const w = CB.pane.waiting('t-behind', () => { if (read < 0) read = w.waited(); });
        Date.now = () => realNow() - 30;
        try { await sleep(after + 120); } finally { Date.now = realNow; }
        CB.pane.answered('t-behind');
        check('CB.pane.waiting: the skeleton stage\'s repaint reads at least its time, the clock a little behind the timer', [read >= after, CB.pane.util.waitOf(read)], [true, 'skeleton']);
      }
      // W58-10: a pane coming into view is marked to grow its bars before its first paint, not a frame after
      {
        const mm = window.matchMedia;
        window.matchMedia = q => (/prefers-reduced-motion/.test(q) ? { matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm.call(window, q));
        const id = CB.panes.list().find(p => { const s = CB.panes.get(p); return s && s.slot === 'right' && s.el && (s.el.matches('.pa') || !!s.el.querySelector('.pa')); });
        CB.panes.hide('right');
        await sleep(50);
        let painted = null;
        if (id) {
          CB.panes.show(id, 'api');
          await Promise.resolve();
          await Promise.resolve();
          const body = CB.panes.get(id).el.closest('.rp-body') || CB.panes.get(id).el;
          painted = body.hasAttribute('data-pa-grow');
        }
        window.matchMedia = mm;
        check('a pane with bars coming into view has its grow mark before the next frame (no frame of whole bars first)', [!!id, painted], [true, true]);
      }
      // W58-10: maximize grows the pane out of its slot (its clip, on --motion-size; laid out whole at
      // once); restore puts it back at once and what it covered fades in; nothing under reduced motion
      {
        CB.panes.show('walkthrough', 'api');
        await sleep(50);
        const host = $1('#rpanel'), docked = host.getBoundingClientRect(), finishAll = () => { for (const an of document.getAnimations()) an.finish(); };
        CB.motion.reduced(false);
        CB.panes.maximize('right');
        const grow = host.getAnimations().map(an => [Math.round(an.effect.getTiming().duration), String(an.effect.getKeyframes()[0].clipPath).startsWith('inset('), an.effect.getKeyframes()[1].clipPath]);
        const whole = host.getBoundingClientRect().width > docked.width;
        finishAll();
        CB.panes.maximize('right', false);
        const back = [$1('#center').getAnimations().map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[0].opacity]), Math.round(host.getBoundingClientRect().width) === Math.round(docked.width)];
        // W63-7: restored, its box closes back onto its slot: a shutter in the pane's colour over the
        // place it left, a hole where it now is, inert, gone when it ends
        const shutters = [...document.querySelectorAll('.mo-shutter')], sh = shutters[0];
        const shut = sh ? [shutters.length, sh.getAnimations().map(an => [Math.round(an.effect.getTiming().duration), /^polygon\(evenodd/.test(an.effect.getKeyframes()[0].clipPath)]),
          getComputedStyle(sh).backgroundColor === getComputedStyle(host).backgroundColor || getComputedStyle(host).backgroundColor === 'rgba(0, 0, 0, 0)', sh.getAttribute('aria-hidden'), getComputedStyle(sh).pointerEvents,
          Math.round(sh.getBoundingClientRect().width) > Math.round(docked.width)] : null;
        finishAll();
        await sleep(0);
        const shutGone = document.querySelectorAll('.mo-shutter').length;
        CB.motion.reduced(null);
        CB.panes.maximize('right');
        const still = host.getAnimations().length;
        CB.panes.maximize('right', false);
        check('maximize: the pane takes its whole place at once and its clip opens from the slot over --motion-size; restore: back in the slot at once, the editor fading in; none under reduced motion',
          [grow, whole, back, still, $1('#center').getAnimations().length], [[[170, true, 'inset(0px)']], true, [[[120, '0']], true], 0, 0]);
        check('restore (W63-7): one shutter in the pane\'s colour, as wide as the maximized pane, closes onto the slot over --motion-size, inert, and goes when done; none under reduced motion',
          [shut, shutGone, document.querySelectorAll('.mo-shutter').length], [[1, [[170, true]], true, 'true', 'none', true], 0, 0]);
      }
      // MO-panes-12: the head's buttons ease the pane: ⤢ grows it out of its slot as maximize does, and
      // – opens the editor into the room it gave from where it was; CB.panes.hide moves at once
      {
        CB.panes.show('walkthrough', 'api');
        await sleep(50);
        const host = $1('#rpanel'), head = $1('.pane-head[data-slot="right"]'), finishAll = () => { for (const an of document.getAnimations()) if (an.effect.getTiming().iterations !== Infinity) an.finish(); };
        const clips = el => el.getAnimations().filter(an => 'clipPath' in an.effect.getKeyframes()[0]).map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[1].clipPath]);
        CB.motion.reduced(false);
        head.querySelector('[data-act="max"]').click();
        const grew = clips(host);
        finishAll();
        head.querySelector('[data-act="max"]').click();
        finishAll();
        const wide = $1('#center').getBoundingClientRect().right, sideWas = $1('#sidebar').getBoundingClientRect(), leftWas = $1('#center').getBoundingClientRect().left;
        head.querySelector('[data-act="min"]').click();
        const sideAnims = $1('#sidebar').getAnimations().map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[0].width, an.effect.getKeyframes()[1].width]), leftAt0 = $1('#center').getBoundingClientRect().left;
        const sideFrames = framesOf($1('#sidebar'), () => Math.round($1('#sidebar').getBoundingClientRect().width), () => Math.round($1('#center').getBoundingClientRect().left));
        const opened = [clips($1('#center')), String(($1('#center').getAnimations()[0] || { effect: { getKeyframes: () => [{}] } }).effect.getKeyframes()[0].clipPath).replace(/^inset\(0px (\d+)px 0px 0px\)$/, (m, n) => +n > 0 ? 'right' : m)];
        finishAll();
        $1('#rstrip .vs-btn[data-rtool="walkthrough"]').click();
        const sideBack = $1('#sidebar').getAnimations().filter(an => !(an instanceof CSSAnimation)).map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[0].width, an.effect.getKeyframes()[1].width]);
        const backFrames = framesOf($1('#sidebar'), () => Math.round($1('#sidebar').getBoundingClientRect().width));
        finishAll();
        await sleep(50);
        CB.panes.hide('right');
        const api = $1('#center').getAnimations().length;
        CB.panes.show('walkthrough', 'api');
        await sleep(50);
        CB.motion.reduced(null);
        $1('.pane-head[data-slot="right"] [data-act="min"]').click();
        const still = $1('#center').getAnimations().length;
        check('W65-6 r26 frames: at 1280 the sidebar widens on – over several frames, the editor\'s left edge with it, and narrows again over several when the pane is pushed open (one frame each before r23)',
          [sideFrames.map(n => n >= 6), backFrames.map(n => n >= 6)], [[true, true], [true]]);
        check('W65: at 1280 the sidebar, fitted narrower beside the right pane, eases to its own width on – (--motion-size), so the editor\'s left edge starts where it was rather than jumping; the pane pushed open again, it eases back',
          [Math.round(sideWas.width) < 340, sideAnims, Math.round(leftAt0 - leftWas), sideBack], [true, [[170, `${Math.round(sideWas.width)}px`, '340px']], 0, [[170, '340px', `${Math.round(sideWas.width)}px`]]]);
        check('MO-panes-12: ⤢ grows the pane from its slot over --motion-size; – opens the editor into the pane\'s room from where it ended, over --motion-size; a hide by the API and reduced motion move at once',
          [grew, opened, wide < $1('#center').getBoundingClientRect().right, api, still], [[[170, 'inset(0px)']], [[[170, 'inset(0px)']], 'right'], true, 0, 0]);
      }
      // W65-6 (r20fable): at 1280 the right pane's – is one continuous change of the editor's width:
      // the pane closes from the width it showed (not the wider one asked, which took 64px off the
      // editor for a frame), and the sidebar, fitted narrower beside it, eases out from its own width
      // on the same step (.pane-fit), so neither edge of the editor jumps
      {
        const finishAll = () => { for (const an of document.getAnimations()) if (an.effect.getTiming().iterations !== Infinity) an.finish(); };
        CB.panes.show('walkthrough', 'api');
        await sleep(50);
        finishAll();
        const side = $1('#sidebar'), rp = $1('#rpanel'), side0 = side.offsetWidth, rp0 = rp.offsetWidth;
        $1('.pane-head[data-slot="right"] [data-act="min"]').click();
        const first = [side0 < 340, Math.round(parseFloat(rp.style.getPropertyValue('--rp-w'))) === rp0, rp.classList.contains('pane-out'), side.classList.contains('pane-fit'), side.style.getPropertyValue('--fit-from')];
        finishAll();
        await sleep(250);
        check('W65-6: at 1280 the pane minimized closes from the width it showed, and the sidebar eases from its fitted width to its own on the same step; once done, no mark is left',
          [...first, side.classList.contains('pane-fit'), side.offsetWidth], [true, true, true, true, `${side0}px`, false, 340]);
      }
      // W58-10: a shown slot swapping its pane fades the new one in over --motion-fast
      {
        const ids = CB.panes.list().filter(p => { const sp = CB.panes.get(p); return sp && sp.slot === 'right' && (!CB.rpTabs[p] || !CB.rpTabs[p].offered || CB.rpTabs[p].offered()); });
        CB.panes.show(ids[0], 'api');
        await sleep(50);
        CB.motion.reduced(false);
        CB.panes.show(ids[1], 'api');
        const body = $1(`#rpanel > [data-rp-pane="${ids[1]}"]`), fade = body ? body.getAnimations().map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[0].opacity]) : null;
        for (const an of document.getAnimations()) an.finish();
        CB.motion.reduced(null);
        CB.panes.show(ids[0], 'api');
        const still = $1(`#rpanel > [data-rp-pane="${ids[0]}"]`).getAnimations().length;
        check('a pane swap in a shown slot fades the new pane in over --motion-fast; none under reduced motion', [ids.length >= 2, fade, still], [true, [[120, '0']], 0]);
      }
      {
        // o-a11y r5 walkthrough #2: a right pane opened from its strip button by the keyboard (Enter or
        // Space: a click with no pointer, detail 0) takes the keyboard, its first control; a pointer's
        // click leaves it on the button
        const offered = id => { const sp = CB.panes.get(id); return sp && sp.slot === 'right' && (!CB.rpTabs[id] || !CB.rpTabs[id].offered || CB.rpTabs[id].offered()); };
        const btns = [...document.querySelectorAll('#rstrip .vs-btn[data-rtool]:not(.hidden)')].filter(b => offered(b.dataset.rtool));
        const [kb, mouse] = btns, finishAll = () => { for (const an of document.getAnimations()) if (an.effect.getTiming().iterations !== Infinity) an.finish(); };
        const shut = () => { const h = $1('.pane-head[data-slot="right"] [data-act="min"]'); if (CB.panes.active('right') && h && !$1('#rpanel').classList.contains('hidden')) h.click(); };
        shut(); finishAll(); await sleep(100);
        kb.focus();
        kb.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
        const body = () => $1(`#rpanel > [data-rp-pane="${kb.dataset.rtool}"]`);
        await until(() => !!body() && body().contains(document.activeElement), 1500);
        const inPane = !!body() && body().contains(document.activeElement);
        shut(); finishAll(); await sleep(100);
        mouse.focus();
        mouse.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        const mbody = () => $1(`#rpanel > [data-rp-pane="${mouse.dataset.rtool}"]`);
        await until(() => !!mbody() && mbody().getClientRects().length > 0, 1500);
        await sleep(0); await sleep(0);
        check('r5 #2: a pane opened from its strip by the keyboard takes the keyboard (its first control); a pointer\'s click leaves it on the button',
          [btns.length >= 2, CB.panes.active('right'), inPane, document.activeElement === mouse], [true, mouse && mouse.dataset.rtool, true, true]);
      }
      {
        // Z8-16: each pane shown is a section a screen reader can jump to: its head holds one level-2
        // heading in the accessibility tree, naming the pane it shows, whether the head is the pane's
        // lone title or a tablist of the slot's panes (then the heading names the selected one)
        const exposed = el => el.getClientRects().length > 0 && !el.closest('[hidden], [aria-hidden="true"], .hidden');
        const heads = [...document.querySelectorAll('.pane-head[data-slot]')].filter(exposed).map(head => {
          const hs = [...head.querySelectorAll('h2, [role="heading"]')].filter(h => exposed(h) && (h.tagName === 'H2' || h.getAttribute('aria-level') === '2'));
          const on = head.querySelector('[role="tab"][aria-selected="true"]') || head.querySelector('.pane-title');
          return [head.dataset.slot, hs.map(h => h.textContent.trim()), on ? on.textContent.trim() : ''];
        });
        const tabbed = [...document.querySelectorAll('.pane-head [role="tablist"]')].filter(exposed).length;
        check('Z8-16: each pane head shown has one level-2 heading naming its shown pane, a tablist\'s head too',
          [heads.length >= 2, tabbed >= 1, heads.filter(([, hs, title]) => hs.length !== 1 || hs[0] !== title)], [true, true, []]);
      }
      check('no errors on the page', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
