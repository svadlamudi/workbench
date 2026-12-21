'use strict';
// switchcases.js: the browser test of switching workspaces (app.js switchProject, loadChanges; the
// header's wait bar in wsheader.js; changes.js's tab counts) on switch.html (overviewstub.js,
// navstub.js and switchstub.js: GET /api/changes counted, held at will). A switch reads the changes
// once; a revisit draws the kept list at once and reads it again behind it; reads asked while one is
// out join it, and a fresh ask reads once more after it; the other tab's count waits for the list's
// read; the editor and the header's name come in without a fade; the header's bar shows only once a
// switch has waited LOADING_AFTER, and goes when the changes land or the read fails (Try again).
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const $1 = s => document.querySelector(s);
  const { P } = window.OV;
  const reads = (project, base = 'origin/main') => SW.reads.filter(r => r.project === project && (base == null || r.base === base)).length;
  // the switch's wait bar (load.js on #wshead): on screen while it is on or fading
  const bar = () => $1('#wshead').hasAttribute('data-ld-bar');
  const files = () => (S.changes && Array.isArray(S.changes.files) ? S.changes.files.map(f => f.rel) : null);
  // switchTo switches to the workspace at path and resolves once its cb:project has fired, with what
  // the page held right then: the project, its changes, and the animations on the editor and the name
  function switchTo(path) {
    return new Promise(resolve => {
      const off = CB.on('project', () => {
        off();
        const names = [...document.querySelectorAll('#wshead .wh-key, #wshead .wh-title')];
        resolve({ pid: S.pid, files: files(), anims: [$1('#center'), ...names].filter(Boolean).reduce((n, el) => n + el.getAnimations().length, 0) });
      });
      CB.inventory.activate(path);
    });
  }
  const settle = pid => until(() => S.pid === pid && !!S.changes && !SW.out() && !changesOut() && !CB.switchWait());
  function done() {
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  }

  window.addEventListener('load', async () => {
    try {
      const ready = [], beacons = [];
      // the switch-timing recorder's lines, as navigator.sendBeacon would post them
      Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: (url, blob) => { beacons.push(blob.text().then(text => ({ url, type: blob.type, rec: JSON.parse(text) }))); return true; } });
      CB.on('workspace-ready', d => ready.push(d));
      await until(() => READY);
      await settle('acme-12');
      await sleep(100);

      // a first visit: one read of its changes, not a second from the first status (perf-r19 fix 2)
      let at = SW.reads.length;
      const first = await switchTo(P.a14);
      await settle('acme-14');
      await sleep(300);
      check('a first visit reads its changes once, and draws nothing until they land', [first.pid, first.files, SW.reads.slice(at).filter(r => r.base === 'origin/main').map(r => r.project), files()],
        ['acme-14', null, ['acme-14'], ['keys/rotate.go']]);

      // a revisit: the kept list at the switch's first paint, read again behind it (fix 1)
      SW.hold = true;
      at = SW.reads.length;
      const back = await switchTo(P.a12);
      check('a revisit draws the kept list at once and reads it again behind it', [back.pid, back.files, await until(() => SW.out() === 1, 2000)],
        ['acme-12', ['api/export.go', 'api/retry.go'], true]);
      await sleep(400);
      check('and shows no wait bar however long that read takes', [bar(), CB.switchWait(), !!$1('#wshead[aria-busy]')], [false, null, false]);
      SW.release();
      await settle('acme-12');

      // joining (fix 2): asks while a read is out join it; a fresh one reads once more after it
      SW.hold = true;
      at = SW.reads.length;
      const asks = [loadChanges({ fresh: false }), loadChanges({ fresh: false })];
      await sleep(50);
      const joined = SW.reads.length - at;
      SW.release();
      await Promise.all(asks);
      const quiet = SW.reads.length - at;
      SW.hold = true;
      at = SW.reads.length;
      const asks2 = [loadChanges({ fresh: false }), loadChanges()];
      await sleep(50);
      SW.release();
      await Promise.all(asks2);
      await until(() => !SW.out() && !changesOut());
      check('asks while a read is out join it; a fresh ask reads once more after it lands', [joined, quiet, SW.reads.length - at], [1, 1, 2]);

      // the other tab's count (fix 6): read after the list's own read, never beside it; a revisit to a
      // kept list draws it (and so asks for the count) while that read is out
      SW.hold = true;
      at = SW.reads.length;
      const kept = await switchTo(P.a14);
      CB.views.show('changes');
      await sleep(400);
      const beside = SW.reads.slice(at).map(r => r.base);
      check('a held revisit reads only its list, the other tab\'s count waiting for it', [kept.pid, kept.files, beside], ['acme-14', ['keys/rotate.go'], ['origin/main']]);
      SW.release();
      await settle('acme-14');
      await until(() => SW.reads.slice(at).length >= 2, 2000);
      await sleep(50);
      check('and once the list is drawn the other tab\'s count is read', SW.reads.slice(at).map(r => r.base), ['origin/main', 'HEAD']);
      check('(the Changes view was shown)', CB.views.current(), 'changes');
      CB.views.show('');

      // the wait bar: hidden under LOADING_AFTER and its grace, shown past it, gone after its minimum
      // time on screen and its fade once the answer lands
      SW.hold = true;
      CB.views.show('');
      const shown = [];
      const web = switchTo(P.web);
      await web;
      shown.push(bar());
      await sleep(200);
      shown.push(bar());
      await sleep(200);
      shown.push(bar(), !!$1('#wshead[aria-busy]'), ($1('#wshead .wh-said') || {}).textContent);
      SW.release();
      await settle('web');
      shown.push(bar(), !!$1('#wshead[aria-busy]'));
      await sleep(700);
      shown.push(bar());
      check('the wait bar: none at 0 and 200ms, there at 400ms, kept its minimum time once the changes land (no longer busy), then gone', shown, [false, false, true, true, 'Loading the workspace…', true, false, false]);

      // a fast switch never shows it; nor does a switch to a kept workspace
      const seen = [];
      const stop = CB.on('switch-wait', () => seen.push(bar()));
      await switchTo(P.nt);
      await settle('nt-tidy-docs');
      await switchTo(P.web);
      await settle('web');
      stop();
      check('a fast switch or a revisit never draws the bar', [seen.includes(true), bar()], [false, false]);

      // a failed read: the bar goes, a failure says so with Try again, which reads again
      CB.motion.reduced(false);
      try {
        // the switch's words are there at the first paint: no fade on the editor or the name (fix 7)
        SW.hold = true;
        SW.fail = true;
        const a = await switchTo(P.a12);
        check('another workspace\'s editor and name come in without a fade', a.anims, 0);
        SW.reads.length = 0;
        SW.release();
      } finally { CB.motion.reduced(true); }
      await settle('acme-12');
      // acme-12 is kept: a failed revisit keeps the list and says nothing
      check('a failed read behind a kept list keeps the list and raises nothing', [files(), /Could not read/.test(($1('#toast') || {}).textContent || '')], [['api/export.go', 'api/retry.go'], false]);

      // a first visit that fails: forget the kept answers by a fresh page's view of a new project
      PROJECTS.push({ id: 'spare', name: 'spare', path: '/home/me/ws/spare', auto: true });
      SW.hold = true;
      await loadProjects();
      const spare = new Promise(resolve => { const off = CB.on('project', () => { off(); resolve(); }); switchProject('spare'); });
      await spare;
      await sleep(400);
      const before = bar();
      SW.release();
      await until(() => !CB.switchWait(), 2000);
      await sleep(500); // past the bar's minimum time and its fade
      const toast = $1('#toast');
      const tryBtn = toast ? [...toast.querySelectorAll('button')].find(b => b.textContent.trim() === 'Try again') : null;
      check('a failed first read: the bar goes and a failure offers Try again', [before, bar(), !!toast && /Could not read the changes of spare/.test(toast.textContent), !!tryBtn], [true, false, true, true]);
      // Try again while the read still fails: read again, said again
      const n = reads('spare');
      if (tryBtn) tryBtn.click();
      await until(() => reads('spare') > n && !changesOut(), 2000);
      await sleep(50);
      const said = () => /Could not read the changes of spare/.test(($1('#toast') || {}).textContent || '');
      check('Try again reads the changes again', [reads('spare') - n, !!S.changes, said()], [1, false, true]);
      // a later read that lands (the status poll, a save) takes the failure away
      SW.fail = false;
      await loadChanges();
      await sleep(500);
      check('and an answer takes the failure away', [S.pid, !!S.changes, bar(), said()], ['spare', true, false, false]);
      // cb:workspace-ready: once a switch, when its changes are there; at once for a kept list
      const r = pid => ready.filter(d => d.pid === pid);
      check('cb:workspace-ready: once a switch, after a held read, at once on a revisit', [r('web').length, r('web')[0].ms >= 400, r('nt-tidy-docs')[0].ms < 300, r('acme-14').length, r('acme-14')[1].ms < 50],
        [2, true, true, 2, true]);

      // the switch-timing recorder (switchperf.js): one line per switch to POST /api/perf/switch as it
      // settles, every field there, the same as the page keeps for Show switch timings
      await until(() => !CB.switchPerf.timing());
      await sleep(2500);
      const sent = await Promise.all(beacons), recs = CB.switchPerf.list();
      // the recorder's own time: under 1 ms a switch (the median), and under 10 ms for any. Under the
      // virtual clock only the first switch's reads real time (0.1-0.2 ms here, 28.7 ms for a recorder
      // made to cost), and a loaded machine had stretched it past 1 ms (2 of 20 at load 30+)
      const median = v => v.slice().sort((x, y) => x - y)[v.length >> 1];
      const FIELDS = ['v', 'at', 'from', 'to', 'key', 'via', 'phases', 'total', 'settle', 'capped', 'cut', 'termKept', 'busyMs', 'busySettleMs', 'longTasks', 'frames', 'gets', 'getsOpen', 'queuedMaxMs', 'net', 'counts', 'termShow', 'termIdle', 'terms', 'tabAgeMs', 'switches', 'heapMB', 'selfMs'];
      const PHASES = ['header', 'paint', 'ready', 'termOpen', 'termDrawn', 'termQuiet'], TERMS = ['hiddenLive', 'hiddenBytesPerSec', 'shownLive', 'list'];
      check('the recorder posts one line per switch to /api/perf/switch, as JSON, with every field, the same as it keeps; each switch numbered, from and to a workspace, each one not cut short by the next timed to its header and paint and settled before the cap, the recorder under 1 ms a switch (the median) and under 10 ms for any',
        [recs.length >= 8, sent.length === recs.length, sent.every(b => b.url === '/api/perf/switch' && b.type === 'application/json'), JSON.stringify(sent.map(b => b.rec)) === JSON.stringify(recs),
          recs.every(r => JSON.stringify(Object.keys(r)) === JSON.stringify(FIELDS) && JSON.stringify(Object.keys(r.phases)) === JSON.stringify(PHASES) && JSON.stringify(Object.keys(r.terms)) === JSON.stringify(TERMS)),
          recs.every((r, i) => r.switches === i + 1 && !!r.from && !!r.to && r.from !== r.to), recs.filter(r => !r.cut).every(r => r.phases.header != null && r.phases.paint != null && r.total >= r.phases.paint && !r.capped),
          recs.every(r => Array.isArray(r.gets) && Array.isArray(r.getsOpen) && r.queuedMaxMs >= 0 && Array.isArray(r.longTasks) && Array.isArray(r.frames) && r.tabAgeMs > 0), median(recs.map(r => r.selfMs)) < 1 && Math.max(...recs.map(r => r.selfMs)) < 10],
        [true, true, true, true, true, true, true, true, true]);
      const opened = CB.switchPerf.show(), rows = [...opened.querySelectorAll('.sp-table tbody tr')].map(tr => tr.cells[0].textContent);
      const last = recs[recs.length - 1];
      check('Show switch timings lists the last switches, newest first, read only', [rows.length, rows[0], opened.querySelectorAll('input, textarea, [contenteditable]').length],
        [Math.min(recs.length, 20), last.key || last.to.split('/').pop(), 0]);
      opened.querySelector('.sp-close').click();

      // r18: a press names the workspace in the header a frame before its switch (rail.js, cb:switch-ahead):
      // that switch's header moment is that paint; an early header for another workspace counts for nothing.
      // Each moment is read off the clock as it happens (the press's own timeStamp, the switch-ahead's at,
      // the open), not assumed from the sleeps between them: a loaded run stretches a sleep(30) past 60ms
      // (flake sweep)
      {
        const pressAhead = async (to, named) => {
          const press = new PointerEvent('pointerdown', { bubbles: true });
          document.body.dispatchEvent(press);
          await sleep(30);
          const at = performance.now();
          CB.emit('switch-ahead', { path: named, at });
          await sleep(60);
          const opened = performance.now();
          CB.ws.open(to);
          await until(() => CB.switchPerf.list().slice(-1)[0].to === to && !CB.switchPerf.timing(), 5000);
          const r = CB.switchPerf.list().slice(-1)[0];
          return r.to === to ? { via: r.via, ...r.phases, ahead: at - press.timeStamp, opened: opened - press.timeStamp } : null;
        };
        await until(() => !CB.switchPerf.timing());
        const back = CB.ws.current(), pidBack = S.pid;
        const [one, two] = back === P.a14 ? [P.a12, P.a14] : [P.a14, P.a12];
        const ahead = await pressAhead(one, one);
        const other = await pressAhead(two, one);
        // the workspace shown before, again, for the cases after this one
        if (CB.ws.current() !== back) CB.ws.open(back);
        await until(() => CB.ws.current() === back && S.pid === pidBack && !CB.switchPerf.timing());
        check('a header named ahead of its switch is that switch\'s header moment, before the switch began and before its paint; one named for another workspace is not (r18)',
          [!!ahead && ahead.via, !!ahead && Math.abs(ahead.header - ahead.ahead) <= 1 && ahead.header < ahead.opened, !!ahead && ahead.paint >= ahead.opened - 1,
            !!other && other.via, !!other && other.header >= other.opened - 1],
          ['click', true, true, 'click', true]);
      }

      // r19: the slots drawn again with the same heads keep the heads' elements: no head is redrawn or
      // measured (a switch's renderHeads forced a layout per head, motion.list's FLIP)
      {
        const heads = () => [...document.querySelectorAll('.pane-head .pane-tabs > *, .pane-head [data-act="max"] > *')];
        const was = heads();
        CB.rp.refresh();
        const now = heads();
        check('the slots drawn again with their heads the same keep every head\'s tabs and buttons the elements they were (r19)',
          [was.length > 0, now.length === was.length && now.every((el, i) => el === was[i])], [true, true]);
      }

      // perf-r21 item 6: a workspace that kept the Changes view shows it as its tab shows, before the
      // switch sets S.pid: the project left reads nothing then
      await switchTo(P.a12);
      await settle('acme-12');
      CB.views.show('changes');
      await settle('acme-12');
      await switchTo(P.a14);
      await settle('acme-14');
      at = SW.reads.length;
      await switchTo(P.a12);
      await settle('acme-12');
      check('a switch reads nothing of the project it leaves', [CB.views.current(), SW.reads.slice(at).map(r => r.project).filter(p => p !== 'acme-12')], ['changes', []]);

      // r23: the heads are drawn at once when their tabs stay the same ones (the one selected changed)
      // and on a switch (another place, no change of this one): no head tab is measured or moving
      {
        const measured = [], gbcr = Element.prototype.getBoundingClientRect;
        const leftTabs = () => $1('.pane-head[data-slot="left"] .pane-tabs');
        const keys = () => [...leftTabs().children].map(t => t.dataset.tab).join();
        const selected = () => (leftTabs().querySelector('[aria-selected="true"]') || {}).dataset.tab;
        const pick = id => leftTabs().querySelector(`[data-tab="${id}"]`).click();
        const moving = () => [...document.querySelectorAll('.pane-head .pane-tabs > *')].filter(t => t.getAnimations().length).length;
        Element.prototype.getBoundingClientRect = function () { if (this.closest && this.closest('.pane-head .pane-tabs')) measured.push(this); return gbcr.call(this); };
        CB.motion.reduced(false);
        try {
          await switchTo(P.a14);
          await settle('acme-14');
          const keysWas = keys(), selWas = selected(), other = keysWas.split(',').find(k => k !== selWas);
          measured.length = 0;
          pick(other);
          await sleep(50);
          const onSelect = [keys() === keysWas, selected() === other, measured.length, moving()];
          const before = leftTabs().innerHTML;
          measured.length = 0;
          await switchTo(P.a12);
          await settle('acme-12');
          const onSwitch = [leftTabs().innerHTML !== before, measured.length, moving()];
          check('r23: a new tab selected among the same ones, and a switch that changes a head, draw the head at once: no head tab measured or moving',
            [onSelect, onSwitch], [[true, true, 0, 0], [true, 0, 0]]);
          // a14 as it was, for the cases after this one
          await switchTo(P.a14);
          await settle('acme-14');
          pick(selWas);
        } finally {
          Element.prototype.getBoundingClientRect = gbcr;
          CB.motion.reduced(null);
          for (const a of document.getAnimations()) a.finish();
        }
        await switchTo(P.a12);
        await settle('acme-12');
      }

      // items 7 and 8: a revisit's list is read beside the tree, not after it, and the other tab's
      // count (due again: its TAB_COUNT_EVERY passed) once the list's read landed
      await switchTo(P.a14);
      await settle('acme-14');
      const realNow = Date.now;
      Date.now = () => realNow() + 31000;
      SW.treeDelay = 300;
      SW.hold = true;
      at = SW.reads.length;
      const trees = SW.trees.length;
      try {
        await switchTo(P.a12);
        await sleep(200);
        const early = [SW.trees.length - trees, SW.reads.slice(at).map(r => `${r.project} ${r.base}`)];
        SW.release();
        await settle('acme-12');
        await until(() => SW.reads.slice(at).length >= 2, 2000);
        check('a revisit reads its list before the tree lands, the other tab\'s count once it landed', [early, SW.reads.slice(at).map(r => `${r.project} ${r.base}`)],
          [[0, ['acme-12 origin/main']], ['acme-12 origin/main', 'acme-12 HEAD']]);
      } finally { Date.now = realNow; }
      SW.treeDelay = 0;
      CB.views.show('');
      await sleep(100);

      // item 9: the first index finishing bumps the version once; the switch's read stands
      let polls = 0;
      SW.status = p => (p === 'acme-14' && polls++ === 0 ? { version: 1, index: 'indexing', gopls: 'stopped', branch: 'main', dirty: false }
        : { version: p === 'acme-14' ? 2 : 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false });
      at = SW.reads.length;
      await switchTo(P.a14);
      await settle('acme-14');
      await until(() => polls >= 2, 4000);
      await sleep(300);
      check('the first index finishing reads the changes no second time', [polls >= 2, SW.reads.slice(at).filter(r => r.base === 'origin/main').length], [true, 1]);
      SW.status = null;

      // item 3: the badge's GET /api/workspace/main-status (due again: a minute passed) waits for the
      // switch's changes to land, not beside them
      {
        const realNow = Date.now;
        Date.now = () => realNow() + 120000;
        try {
          SW.hold = true;
          const mark = SW.asked.length, lag = () => SW.asked.slice(mark).filter(a => a.path === '/api/workspace/main-status').length;
          await switchTo(P.a12);
          await sleep(300);
          const early = lag();
          SW.release();
          await settle('acme-12');
          await until(() => lag() > 0, 3000);
          check('a switch reads the behind badge once its changes landed, not beside them', [early, lag()], [0, 1]);
        } finally { Date.now = realNow; }
      }

      // the bar's timing, on the real header with a wait of a set length (CB.switchWait stands in for
      // app.js's): ready at 290 or 320 ms never shows it (the grace), at 420 ms it stays 300 ms at
      // least, at 900 ms until the answer, each then fading out over 120 ms
      const realWait = CB.switchWait;
      const timeBar = async readyAt => {
        let t0 = performance.now(), on = true;
        CB.switchWait = () => (on ? { pid: 'x', waited: performance.now() - t0 } : null);
        CB.emit('switch-wait', { pid: 'x' });
        const seen = [];
        while (performance.now() - t0 < readyAt + 800) {
          const t = performance.now() - t0;
          if (on && t >= readyAt) { on = false; CB.emit('switch-wait', { pid: 'x' }); }
          if (bar()) seen.push(Math.round(t));
          await sleep(10);
        }
        return seen.length ? [seen[0], seen[seen.length - 1]] : null;
      };
      const spans = [];
      for (const at of [290, 320, 420, 900]) spans.push(await timeBar(at));
      CB.switchWait = realWait;
      const [s420, s900] = [spans[2], spans[3]];
      check('the bar, ready at 290 / 320 / 420 / 900 ms: never, never, from 380 ms for 300 ms at least then a 120 ms fade, from 380 ms until the answer then the fade',
        [spans[0], spans[1], s420 && s420[0] >= 380 && s420[0] < 400, s420 && s420[1] - s420[0] >= 300 + 100, s420 && s420[1] < 380 + 300 + 120 + 30,
          s900 && s900[0] >= 380 && s900[0] < 400, s900 && s900[1] >= 900 + 100, s900 && s900[1] < 900 + 120 + 30],
        [null, null, true, true, true, true, true, true]);

      {
        // o-a11y r5 walkthrough #1 (focusback.js): the keyboard comes back with the workspace. Left on
        // nothing by a switch, it lands on the header's first control (or the control last focused in
        // that workspace); back from a top view it goes back to the control it left; focus put
        // somewhere shown stays there; nothing moves in the switch's own frame
        await settle(S.pid);
        const shownEl = el => !!el && el.getClientRects().length > 0;
        const heads = () => [...document.querySelectorAll('#wshead button, #wshead [tabindex="0"]')].filter(shownEl);
        const head = () => heads().at(-1); // the header's last control: not the fallback, its first
        const settled = () => document.activeElement && document.activeElement !== document.body;
        // a switch the keyboard made (the ⌘K pick's Enter, an Alt+Tab): a key comes first (Shift: one no handler takes)
        const keyed = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftLeft', bubbles: true }));
        const back = async (path, pid) => { keyed(); await switchTo(path); const sync = document.activeElement; await settle(pid); await until(settled, 1500); await sleep(50); return sync; };
        document.activeElement && document.activeElement.blur();
        const other = S.pid === 'acme-12' ? [P.a14, 'acme-14'] : [P.a12, 'acme-12'], home = S.pid === 'acme-12' ? [P.a12, 'acme-12'] : [P.a14, 'acme-14'];
        const inFrame = await back(...other);
        const landed = document.activeElement, toHead = !!landed && !!landed.closest('#wshead') && shownEl(landed);
        // the control last focused in a workspace is the one it comes back to
        const mine = head(), nameOf = el => (el && (el.getAttribute('aria-label') || el.textContent || '').trim()) || '';
        const isMine = () => !!mine && !!document.activeElement.closest('#wshead') && nameOf(document.activeElement) === nameOf(mine);
        if (mine) mine.focus();
        await back(...home);
        document.activeElement.blur();
        await back(...other);
        const kept = isMine();
        // a top view and back (⌘[): the control left gets the keyboard again
        const again = head(); if (again) again.focus();
        CB.shell.tabs.show('board', 'test');
        await sleep(300);
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, ctrlKey: !/Mac/.test(navigator.platform), bubbles: true, cancelable: true }));
        await until(() => !CB.shell.tabs.current(), 3000);
        await until(isMine, 1500);
        const backTo = isMine();
        // r6: a click on empty space (focus to the page) is the user's: no watch moves the keyboard
        // after it, whether it came during a keyboard switch's watch or made the switch itself
        keyed();
        await switchTo(home[0]);
        await sleep(20);
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        document.activeElement.blur();
        await settle(home[1]);
        await sleep(1200);
        const clickKept = document.activeElement === document.body;
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        document.activeElement.blur();
        await switchTo(other[0]);
        await settle(other[1]);
        await sleep(1200);
        const pointerSwitch = document.activeElement === document.body;
        // focus somewhere shown (the status bar's search, shared by every workspace) stays
        const strip = document.getElementById('sbSearch');
        if (strip) strip.focus();
        await back(...home);
        OUT.r5one = { heads: heads().map(nameOf) };
        check('r5 #1: a switch that leaves the keyboard on nothing gives it to the header after paint (not in the switch frame); a workspace gets back its last focused control, and so does a way back from a top view; focus put somewhere shown stays',
          [inFrame === document.body || !inFrame || !inFrame.closest('#wshead'), toHead, !!mine && kept, !!mine && backTo, !!strip && document.activeElement === strip, clickKept, pointerSwitch], [true, true, true, true, true, true, true]);
      }

      {
        // tips.js under a workspace switch (o-a11y r2): the pointer sweeping titled controls every frame
        // through four switches. The tooltip layer's one listener takes no title and shows no tip while
        // the switch recorder times a switch, costs well under a millisecond in all, and no long frame
        // the recorder kept names it
        await settle(S.pid);
        await until(() => !CB.switchPerf.timing(), 5000);
        const stats = () => (CB.tips.stats ? CB.tips.stats() : { events: 0, taken: 0, shown: 0, ms: Infinity });
        const before = stats(), nRec = CB.switchPerf.list().length;
        let sweeping = true, during = 0, tookDuring = 0, i = 0;
        const sweep = () => {
          if (!sweeping) return;
          const all = [...document.querySelectorAll('#wshead [title], #statusbar [title], .pane-head [title], #rstrip [title]')].filter(b => b.getClientRects().length);
          const el = all[i++ % Math.max(1, all.length)];
          if (el && CB.switchPerf.timing()) {
            el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
            during++;
            if (CB.tips.current() === el) tookDuring++;
          }
          setTimeout(sweep, 4);
        };
        sweep();
        for (const [path, pid] of [[P.a14, 'acme-14'], [P.a12, 'acme-12'], [P.a14, 'acme-14'], [P.a12, 'acme-12']]) { await switchTo(path); await settle(pid); }
        await until(() => !CB.switchPerf.timing(), 5000);
        sweeping = false;
        const after = stats(), recs = CB.switchPerf.list().slice(nRec);
        const named = recs.flatMap(r => (r.frames || []).flatMap(f => (f.scripts || []).map(x => x.src))).filter(src => /tips\.js/.test(src || ''));
        // and off a switch: 400 sweeps over the same controls, each taking its title and giving the last back
        const idle = stats(), ctl = [...document.querySelectorAll('#wshead [title], #statusbar [title], .pane-head [title], #rstrip [title]')].filter(b => b.getClientRects().length);
        let held = 0;
        const t0 = performance.now();
        for (let k = 0; k < 400 && ctl.length; k++) { ctl[k % ctl.length].dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })); if (CB.tips.current()) held++; }
        CB.tips.restore();
        const idleAfter = stats(), wall = performance.now() - t0; // every mouseover listener, tips.js's among them
        OUT.tipsIdle = { controls: ctl.length, events: idleAfter.events - idle.events, taken: idleAfter.taken - idle.taken, wallMs: +wall.toFixed(2), ms: +(idleAfter.ms - idle.ms).toFixed(3) };
        check('off a switch, 400 sweeps over titled controls cost under 20ms in all (under 0.05ms each)', [ctl.length > 1, held > 0, idleAfter.ms - idle.ms < 20], [true, true, true]);
        OUT.tipsUnderSwitch = { sweeps: during, events: after.events - before.events, ms: +(after.ms - before.ms).toFixed(3), switches: recs.length, selfMs: recs.map(r => r.selfMs) };
        check('tips.js under four switches with the pointer sweeping titled controls each frame: nothing taken or shown while a switch is timed, under 1ms in all, no kept long frame names it',
          [during > 0, recs.length, tookDuring, after.shown - before.shown, after.ms - before.ms < 1, named], [true, 4, 0, 0, true, []]);
      }

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    done();
  });
})();
