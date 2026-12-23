'use strict';
// corecases.js: the browser test of the shell contract (shell.js, inventory.js, rail.js,
// wsheader.js, icons.js) on today's layout, run in core.html on overviewstub.js's workspaces. It
// writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // views draw once a frame (CB.draws, perf r33) and headless draws no frame: each look comes after
  // the frame's drawing, as in the browser
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  const $1 = s => document.querySelector(s);
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const shown = s => !!$1(s) && !$1(s).classList.contains('hidden');

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await until(() => CB.inventory.all().length >= 4);

      check('the sprite holds every icon', document.querySelectorAll('#icSprite symbol').length, iconutil.names().length);
      check('CB.icon renders a use of the sprite', /href="#ic-home"/.test(CB.icon('home')), true);

      const paths = CB.inventory.all().map(i => i.path).sort();
      check('the inventory lists every workspace', paths, [P.a12, P.a14, P.nt, P.web].sort());
      const a12 = CB.inventory.get(P.a12);
      check('a waiting session is an ask for its workspace', [a12.state, a12.askCount > 0, a12.initials], ['you', true, '12']);
      settleDraws();
      check('askCount is the asks listed', CB.inventory.askCount(), CB.inventory.asks().length);
      settleDraws();
      check('the header shows the workspace', [shown('#wshead'), $1('#wsheadLine1 .wh-key').textContent], [true, 'ACME-12']);
      check('a waiting agent gets the header\'s one answer button', document.querySelectorAll('#wshead [data-wh="primary"]').length, 1);

      CB.shell.primary.register({ id: 'test-go', order: 1, applies: it => it.key === 'ACME-12', label: () => 'Go', consequence: () => 'Goes', run: () => { window.WENT = true; } });
      await until(() => document.querySelectorAll('#wshead [data-wh="primary"]').length === 1 && $1('#wshead [data-wh="primary"]').textContent.includes('Go'));
      check('an ask and a primary together: the primary wins the chip', [CB.crew.chip(CB.ws.current()).target.kind, CB.crew.chip(CB.ws.current()).action.own, CB.inventory.get(CB.ws.current()).asks.length > 0], ['primary', true, true]);
      $1('#wshead [data-wh="primary"]').click();
      check('its click runs the primary and sends nobody to the terminal composer', [!!window.WENT, !!document.querySelector('.land-compose')], [true, false]);
      check('a registered primary shows once, as the chip\'s orange segment, and runs', [document.querySelectorAll('.bp, .cseg.go').length, !!window.WENT], [1, true]);

      // r18i: a primary's confirm is asked first, wherever it runs from, the keyboard on Cancel
      const asked = () => document.querySelector('.cf-dialog:not(.mo-copy)'), POSTED = [];
      const answer = async ok => { await until(() => !!asked()); asked().querySelector(ok ? '.cf-ok' : '.cf-cancel').click(); await until(() => !asked()); };
      CB.shell.primary.register({ id: 'test-post', order: 0, applies: it => it.key === 'ACME-12', label: () => 'Post', consequence: () => 'Posts on GitHub',
        confirm: it => ({ title: `Post ${it.key} on GitHub?`, text: 'Its author is notified.', ok: 'Post' }), run: it => { POSTED.push(it.key); return true; } });
      await until(() => $1('#wshead [data-wh="primary"]') && $1('#wshead [data-wh="primary"]').textContent.includes('Post'));
      $1('#wshead [data-wh="primary"]').click();
      await until(() => !!asked());
      check('the header\'s primary asks its confirm first, the keyboard on Cancel, nothing run yet',
        [asked() && words(asked().querySelector('.cf-title')), asked() && words(asked().querySelector('.cf-text')), asked() && words(asked().querySelector('.cf-ok')), !!asked() && document.activeElement === asked().querySelector('.cf-cancel'), POSTED],
        ['Post ACME-12 on GitHub?', 'Its author is notified.', 'Post', true, []]);
      await answer(false);
      check('Cancel runs nothing', POSTED, []);
      const viaPlace = CB.crew.actInPlace(P.a12, 'test-post');
      await answer(true);
      check('a primary run in place asks too, and runs on yes', [await viaPlace, POSTED], [true, ['ACME-12']]);
      const viaCurrent = CB.shell.primary.current(P.a12).run();
      await answer(false);
      check('and from anywhere else that runs it', [await viaCurrent, POSTED], [false, ['ACME-12']]);
      CB.shell.primary.unregister('test-post');

      CB.shell.tabs.show('needs');
      await until(() => CB.shell.tabs.current() === 'home');
      check('Needs you is Home, which mounts in #tabview over the dashboard', [CB.shell.tabs.current(), shown('#tabview'), shown('#tabview section[data-tab="home"]'), CB.dash.visible()], ['home', true, true, true]);
      check('the header hides on a top tab', shown('#wshead'), false);
      CB.shell.tabs.show('board');
      await until(() => CB.dash.view() === 'board');
      check('Board is the legacy board view', [CB.shell.tabs.current(), shown('#tabview')], ['board', false]);
      const accentOf = s => getComputedStyle(document.querySelector(s)).getPropertyValue('--accent').trim().toUpperCase();
      check('the Board\'s focus, flash, pressed chips and drop targets are white, not orange', [accentOf('#dash .bd-secs'), accentOf('#dash .bd-head')], ['#EDEDED', '#EDEDED']);
      CB.ws.open(P.web);
      await until(() => S.pid === 'web');
      check('a workspace clears the tab', [CB.shell.tabs.current(), CB.dash.visible()], ['', false]);
      CB.ws.showDashboard();
      await until(() => CB.dash.visible());
      check('showDashboard shows the tab of the dashboard view', CB.shell.tabs.current(), 'board');
      CB.ws.open(P.web);
      await until(() => S.pid === 'web' && !CB.dash.visible());
      document.querySelector('#wsbar .ws-dash').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      await until(() => CB.shell.tabs.current() === 'board');
      check('the Home tab of the tab bar brings back the top tab used last, the board', CB.shell.tabs.current(), 'board');
      CB.ws.open(P.web);
      await until(() => S.pid === 'web' && !CB.dash.visible());
      CB.ws.showHome();
      await until(() => CB.shell.tabs.current() === 'home');
      check('showHome shows the Home tab', CB.shell.tabs.current(), 'home');
      CB.ws.open(P.a12);
      await until(() => S.pid === 'acme-12' && !CB.dash.visible());

      const body = document.createElement('div');
      body.textContent = 'own body';
      CB.panes.register({ id: 'probe', slot: 'right', title: 'Probe', icon: 'eye', el: body, count: () => ({ n: 3, you: true, tip: '3 probes' }) });
      check('a registered pane gets a strip button with its count', [!!$1('#rstrip [data-rtool="probe"]'), ($1('#rstrip [data-rtool="probe"] .vs-count') || {}).textContent], [true, '3']);
      CB.panes.show('probe');
      await until(() => CB.rp.active() === 'probe' && CB.rp.visible());
      check('the pane shows its body', body.offsetParent !== null, true);
      CB.panes.override('probe', it => (it.key === 'ACME-12' ? { mount: h => { h.textContent = 'override'; }, unmount() {} } : null));
      const host = $1('#rpanel [data-override][data-rp-pane="probe"]');
      check('override hides the body and mounts its renderer', [body.classList.contains('pane-overridden'), getComputedStyle(body).display, host && host.textContent, host && host.offsetParent !== null], [true, 'none', 'override', true]);
      const takeBack = CB.panes.override('probe', it => (it.key === 'ACME-12' ? { mount: h => { h.textContent = 'second'; }, unmount() {} } : null));
      check('a second provider for the pane waits behind the first', host.textContent, 'override');
      CB.panes.override('probe', null);
      check('dropping every provider shows the own body again', [body.classList.contains('pane-overridden'), host.classList.contains('hidden')], [false, true]);
      CB.panes.override('probe', () => null);
      const second = CB.panes.override('probe', it => (it.key === 'ACME-12' ? { mount: h => { h.textContent = 'second'; }, unmount() {} } : null));
      check('a provider answering null passes the pane to the next one', host.textContent, 'second');
      second();
      check('taking a provider back unmounts its renderer', [host.textContent, body.classList.contains('pane-overridden')], ['', false]);
      takeBack();
      CB.panes.maximize('probe');
      check('maximize goes through the right panel', CB.panes.maximized('right'), true);
      CB.panes.maximize('right', false);
      CB.panes.hide('probe');
      check('hide hides it', CB.rp.visible(), false);

      const items = CB.shell.menus.items('workspace', P.a12);
      check('the workspace menu has the tab menu items and Close', [items.length > 2, items.some(i => i && i.label === 'Close')], [true, true]);
      CB.shell.menus.extend('agent', () => [{ label: 'Extra' }]);
      check('menus extend', CB.shell.menus.items('agent').filter(i => i !== 'sep').map(i => i.label).slice(-1), ['Extra']);

      CB.inventory.hide(P.nt, true);
      check('hide marks the item hidden', CB.inventory.get(P.nt).hidden, true);
      CB.inventory.hide(P.nt, false);

      // Close says what it did, with Undo (A1-60)
      CB.shell.menus.items('workspace', P.nt).find(i => i && i.label === 'Close').run();
      const closeToast = $1('#toast'), closePill = $1('#toast > .nb[data-kind="undo"]'), closeUndo = closePill && closePill.querySelector('.nb-undo');
      check('Close hides the workspace from the rail and says so with Undo', [CB.inventory.get(P.nt).hidden, !!closePill && /^Closed /.test(closePill.querySelector('.nb-t').textContent), closeUndo && closeUndo.firstChild.textContent.trim(), closeToast.classList.contains('hidden')], [true, true, 'Undo', false]);
      closeUndo.click();
      check('Undo lists it in the rail again', [!!CB.inventory.get(P.nt).hidden, !!$1('#toast > .nb[data-kind="undo"]:not(.mo-ghost)')], [false, false]);

      CB.prefs.set('ui.density', 'compact');
      CB.prefs.set('ui.density', 'comfortable', { workspace: P.a12 });
      check('prefs keep a per-workspace override', [CB.prefs.get('ui.density'), CB.prefs.get('ui.density', null, { workspace: P.a12 })], ['compact', 'comfortable']);

      // ---- the passing alerts (CB.notify): one stack at the bottom centre, over the status bar; a
      // failure stays with Copy and a close, read at once (G-27)
      const toastBox = () => $1('#toast'), pillsNow = () => [...toastBox().querySelectorAll(':scope > .nb:not(.mo-ghost)')];
      const toastTexts = () => pillsNow().map(e => e.querySelector('.nb-t').textContent);
      // floorOf is what the stack stands 8px over: the pane under the editor while one shows (G-27), else the status bar
      const floorOf = () => { const bp = document.getElementById('bpanel'); return (bp && !bp.classList.contains('hidden') && bp.offsetHeight ? bp : document.getElementById('statusbar')).getBoundingClientRect(); };
      let copied = null;
      const realWrite = navigator.clipboard && navigator.clipboard.writeText;
      if (navigator.clipboard) navigator.clipboard.writeText = async t => { copied = t; };
      CB.notify.fail({ text: 'Cannot open x: path must be absolute', also: 'open x: ENOENT' });
      await sleep(600);
      const fail = toastBox().querySelector(':scope > .nb[data-kind="fail"]'), bar = floorOf(), work = $1('#center').getBoundingClientRect(), tb = toastBox().getBoundingClientRect();
      check('a failure stays, 8px over the status bar (or the pane under the editor) at the centre of the editor column, with Copy and a close, read at once',
        [!!fail && fail.isConnected, !!fail && !!fail.querySelector('.mk.fail'), !!fail && !!fail.querySelector('[data-nb="copy"]'), !!fail && !!fail.querySelector('[aria-label="Dismiss"]'), Math.abs((tb.left + tb.right) / 2 - (work.left + work.right) / 2) <= 1 && Math.round(bar.top - tb.bottom) === 8, $1('#notifyAssertive').getAttribute('aria-live')],
        [true, true, true, true, true, 'assertive']);
      fail.querySelector('[data-nb="copy"]').click();
      await sleep(30);
      check('Copy copies its words and the raw failure, and says Copied', [copied, fail.querySelector('[data-nb="copy"]').textContent], ['Cannot open x: path must be absolute\nopen x: ENOENT', 'Copied']);
      toast('Pane sizes reset');
      check('a passing word is no failure: a pill with no mark and no button', [toastBox().querySelector(':scope > .nb[data-kind="say"] .mk'), toastBox().querySelectorAll(':scope > .nb[data-kind="say"] button').length], [null, 0]);
      await sleep(2800);
      check('a passing word leaves, the failure stays', toastTexts(), ['Cannot open x: path must be absolute']);
      for (const t of ['one', 'two', 'three']) CB.notify.result({ text: t });
      await sleep(0);
      check('three at most, newest lowest; the rest "1 more", above them', [toastTexts(), (toastBox().querySelector(':scope > .nb-more') || {}).textContent, toastBox().firstElementChild.classList.contains('nb-more')], [['one', 'two', 'three'], '1 more', true]);
      for (const x of pillsNow().map(e => e.querySelector('[aria-label="Dismiss"]'))) x.click();
      check('its close dismisses it', toastTexts(), ['Cannot open x: path must be absolute']);
      toastBox().querySelector('[aria-label="Dismiss"]').click();
      if (navigator.clipboard) navigator.clipboard.writeText = realWrite;

      // ---- one toast for every page (r12): one host, centred over the status bar at every width, 8px
      // over it, the newest lowest, none wider than 560; no other toast's rule or box left
      const settle = async () => { await sleep(0); for (const a of document.getAnimations()) if (a.effect && a.effect.getTiming().iterations !== Infinity) a.finish(); await sleep(0); };
      const clearToasts = async () => { for (const x of [...toastBox().querySelectorAll(':scope > .nb:not(.mo-ghost) [aria-label="Dismiss"]')]) x.click(); await settle(); };
      await clearToasts();
      const appEl = $1('#app'), appWidth = appEl.style.width, placed = [];
      for (const w of [1280, 1440, 2560]) {
        appEl.style.width = w + 'px';
        CB.notify.result({ text: 'Pane sizes reset' });
        CB.notify.fail({ text: 'Could not reach the server, '.repeat(12) });
        await settle();
        const bar = $1('#statusbar').getBoundingClientRect(), work = $1('#center').getBoundingClientRect(), tb = toastBox().getBoundingClientRect(), items = pillsNow();
        placed.push([w, Math.round(bar.width), Math.abs((tb.left + tb.right) / 2 - (work.left + work.right) / 2) <= 1, Math.round(floorOf().top - tb.bottom), Math.max(...items.map(e => e.getBoundingClientRect().width)) <= Math.min(560, work.width - 32) + 0.5,
          items.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(e => e.querySelector('.nb-t').textContent.slice(0, 16))]);
        await clearToasts();
      }
      appEl.style.width = appWidth;
      check('one toast host at 1280, 1440 and 2560: 8px over the status bar (or the pane under the editor), centred on the editor column while a workspace shows, none wider than 560 or its room less 16px a side, the newest lowest',
        placed, [1280, 1440, 2560].map(w => [w, w, true, 8, true, ['Pane sizes reset', 'Could not reach ']]));
      {
        // a docked pane's foot is never under the stack: it keeps to the editor column as the pane
        // docks and resizes, no new toast needed; over a top view it is centred on the whole bar
        const shownWas = CB.rp.visible() ? CB.rp.active() : '';
        CB.panes.show('probe');
        await until(() => CB.rp.active() === 'probe' && CB.rp.visible());
        const pane = $1('#rpanel'), paneWas = pane.style.width, docked = !pane.classList.contains('hidden') && pane.offsetWidth > 0;
        CB.notify.fail({ text: 'Could not reach the server, '.repeat(12) });
        await settle();
        const keeps = [];
        for (const pw of [420, 547, 600]) {
          pane.style.width = pw + 'px';
          await sleep(0);
          const tb = toastBox().getBoundingClientRect(), work = $1('#center').getBoundingClientRect(), pr = pane.getBoundingClientRect();
          keeps.push([pw, Math.abs((tb.left + tb.right) / 2 - (work.left + work.right) / 2) <= 1, tb.right <= pr.left + 0.5]);
        }
        pane.style.width = paneWas;
        // maximized, the pane covers the editor column: the stack goes on the whole bar, as over a
        // top view, and back on the column as the pane is restored; the same toast, moved
        const one = toastBox().querySelector(':scope > .nb');
        CB.panes.maximize('probe');
        await until(() => /pane-max-right/.test($1('#app').className));
        await sleep(0);
        const centredOn = el => { const tb = toastBox().getBoundingClientRect(), r = el.getBoundingClientRect(); return Math.abs((tb.left + tb.right) / 2 - (r.left + r.right) / 2) <= 1; };
        const maxed = [toastBox().classList.contains('on-bar'), centredOn($1('#statusbar')), toastBox().querySelector(':scope > .nb') === one];
        CB.panes.maximize('right', false);
        await until(() => !/pane-max-/.test($1('#app').className));
        await sleep(0);
        const back = [toastBox().classList.contains('on-bar'), centredOn($1('#center')), toastBox().querySelector(':scope > .nb') === one];
        check('with the pane maximized over the editor column the stack is centred on the whole bar, the same toast; restored, it is back on the column',
          [maxed, back], [[true, true, true], [false, true, true]]);
        if (shownWas) CB.panes.show(shownWas); else CB.panes.hide('right');
        const wsWas = CB.ws.current();
        CB.shell.tabs.show('board', 'test');
        await until(() => CB.shell.tabs.current() === 'board');
        await settle();
        const tb = toastBox().getBoundingClientRect(), bar = $1('#statusbar').getBoundingClientRect();
        const onBar = [toastBox().classList.contains('on-bar'), Math.abs((tb.left + tb.right) / 2 - (bar.left + bar.right) / 2) <= 1];
        CB.ws.open(wsWas);
        await until(() => CB.ws.current() === wsWas && !CB.shell.tabs.current());
        await settle();
        check('with the right pane docked at 420, 547 and 600 the stack stays centred on the editor column, clear of the pane, with no new toast; over the Board it is centred on the whole bar, and back on the column with the workspace',
          [docked, keeps, onBar, toastBox().classList.contains('on-bar')], [true, [420, 547, 600].map(pw => [pw, true, true]), [true, true], false]);
        await clearToasts();
      }
      const rules = [], walk = list => { for (const r of list) { if (r.selectorText) rules.push(r); if (r.cssRules) walk(r.cssRules); } };
      let readable = 0;
      for (const sh of document.styleSheets) { try { walk(sh.cssRules); readable++; } catch { /* a sheet of another origin */ } }
      const hostRule = rules.find(r => r.selectorText === '.toast');
      check('one toast system: one host, no .td-toast, .ask-undo or .px-fail rule or box, and the host set from the centre, not the right',
        [document.querySelectorAll('#toast, .toast').length, readable > 0, rules.filter(r => /\.(td-toast|ask-undo|px-fail)\b/.test(r.selectorText)).map(r => r.selectorText), !!hostRule && hostRule.style.right, !!hostRule && hostRule.style.left, !!$1('.td-toast, .ask-undo, .px-fail')],
        [1, true, [], '', '50%', false]);
      let opened = 0;
      CB.notify.result({ text: 'Saved the layout', go: { label: 'Open', run: () => { opened++; } } });
      const one = toastBox().querySelector(':scope > .nb[data-kind="result"]');
      check('every pill has the one anatomy: its mark, its words, then its actions and ✕ (an icon, no words) as one group; neutral, no band',
        [[...one.children].map(e => e.className), [...one.querySelector('.nb-acts').children].map(e => e.className), one.querySelector('.nb-x').textContent, !!one.querySelector('.nb-x svg'), getComputedStyle(one).boxShadow.includes('inset')],
        [['mk done', 'nb-w', 'nb-acts'], ['nb-act', 'nb-x'], '', true, false]);
      one.querySelector('[data-nb="go"]').click();
      check('its action runs and it leaves', [opened, !one.isConnected || one.classList.contains('mo-ghost')], [1, true]);
      await clearToasts();
      CB.motion.reduced(false);
      CB.notify.result({ text: 'It moves in' });
      const moving = toastBox().querySelector(':scope > .nb[data-kind="result"]:not(.mo-ghost)');
      const enters = moving.getAnimations().length > 0;
      moving.querySelector('[aria-label="Dismiss"]').click();
      const leaves = moving.isConnected && moving.getAnimations().length > 0;
      CB.motion.reduced(null);
      await settle();
      CB.notify.result({ text: 'It lands at once' });
      const still = toastBox().querySelector(':scope > .nb[data-kind="result"]:not(.mo-ghost)'), stillAnims = still.getAnimations().length;
      still.querySelector('[aria-label="Dismiss"]').click();
      check('a pill comes and goes by CB.motion where motion is allowed, and at once under reduced motion', [enters, leaves, stillAnims, still.isConnected], [true, true, 0, false]);
      await clearToasts();

      // ---- a button at work (CB.busy, r12): it takes no second click, then shows a spinner where its
      // icon was or before its words, disabled, its width kept; as it was after, a failure toasted
      const tray = document.body.appendChild(document.createElement('div'));
      tray.style.cssText = 'position: fixed; left: 40px; top: 120px; z-index: 99; display: flex; gap: 8px';
      tray.innerHTML = `<button type="button" class="tbtn" id="bzWords">Send to agent</button><button type="button" class="ib" id="bzIcon" aria-label="Pause">${CB.icon('x', 14)}</button>`;
      const bw = $1('#bzWords'), bi = $1('#bzIcon'), widths = [bw.getBoundingClientRect().width, bi.getBoundingClientRect().width];
      let runs = 0, letGo = null;
      bw.onclick = () => { runs++; CB.busy(bw, new Promise(r => { letGo = r; })); };
      bw.focus();
      bw.click();
      bw.click();
      const early = [runs, bw.getAttribute('aria-busy'), bw.disabled, !!bw.querySelector('.ld-spin')];
      await sleep(CB.busy.SHOW + 50);
      bw.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const spinEl = bw.querySelector('.ld-spin');
      const during = [runs, bw.getAttribute('aria-busy'), bw.disabled, Math.abs(bw.getBoundingClientRect().width - widths[0]) < 0.5, !!spinEl && spinEl === bw.firstElementChild, bw.textContent.trim()];
      const spinStill = !!spinEl && getComputedStyle(spinEl).animationName;
      letGo('sent');
      // the spinner stays BUSY_MIN once shown (the loading standard); then the button is as it was
      await until(() => !CB.busy.is(bw));
      const after = [bw.getAttribute('aria-busy'), bw.disabled, !!bw.querySelector('.ld-spin'), Math.abs(bw.getBoundingClientRect().width - widths[0]) < 0.5, document.activeElement === bw];
      check('a busy button: at once aria-busy and deaf to a second click; past a beat disabled, a spinner before its words, its width kept; then as it was, the focus still on it',
        [early, during, after], [[1, 'true', false, false], [1, 'true', true, true, true, 'Send to agent'], [null, false, false, true, true]]);
      check('under reduced motion its spinner stands still', spinStill, 'none');
      let failed;
      const iconWork = CB.busy(bi, new Promise((_, no) => { failed = no; }), { failed: 'Could not pause' });
      await sleep(CB.busy.SHOW + 50);
      const iconDuring = [!!bi.querySelector('svg.busy-hid'), !!bi.querySelector('.ld-spin'), Math.abs(bi.getBoundingClientRect().width - widths[1]) < 0.5, bi.disabled];
      failed(new Error('the server went away'));
      const answered = await iconWork;
      await until(() => !CB.busy.is(bi));
      check('an icon button: the spinner takes its icon\'s place, its width kept; a failure is toasted with why, and the button is as it was',
        [iconDuring, answered, toastTexts().includes('Could not pause: the server went away'), !!bi.querySelector('.busy-hid, .ld-spin'), bi.disabled],
        [[true, true, true, true], undefined, true, false, false]);
      await clearToasts();
      // the one rule: a button whose click sends a change is busy until the answer, with no code of its own
      const save = tray.appendChild(Object.assign(document.createElement('button'), { type: 'button', className: 'tbtn', textContent: 'Save' }));
      const look = tray.appendChild(Object.assign(document.createElement('button'), { type: 'button', className: 'tbtn', textContent: 'Look' }));
      let sends = 0, sent = null;
      save.onclick = () => { sends++; sent = fetch('/api/nothing', { method: 'POST', body: '{}' }); };
      look.onclick = () => { sent = fetch('/api/nothing'); };
      save.click();
      save.click();
      const saving = [sends, save.getAttribute('aria-busy')];
      await sent;
      const saved = save.getAttribute('aria-busy');
      look.click();
      const looking = look.getAttribute('aria-busy');
      await sent;
      check('a button whose click sends a change is busy until the answer comes and takes no second click; one that only reads is not busy',
        [saving, saved, looking], [[1, 'true'], null, null]);
      // a click that only sets off bookkeeping (the activity marked seen, as arriving in a workspace does)
      // leaves its button free, a second click going through; a write sent apart is no button's either
      const go = tray.appendChild(Object.assign(document.createElement('button'), { type: 'button', className: 'tbtn', textContent: 'Go' }));
      let goes = 0, marked = null;
      go.onclick = () => { goes++; marked = goes === 1 ? CB.activity.seen(['bz-seen']) : CB.busy.apart(() => fetch('/api/nothing', { method: 'POST', body: '{}' })); };
      go.click();
      const marking = go.getAttribute('aria-busy');
      go.click();
      const apartBusy = go.getAttribute('aria-busy');
      await Promise.resolve(marked).catch(() => {});
      check('a click that only marks records seen leaves its button free, a second click going through; a write sent apart (CB.busy.apart) is no button\'s',
        [marking, goes, apartBusy], [null, 2, null]);
      tray.remove();

      // ---- a dialog's page repaints its footer, turning off the control the keyboard is on, then calls
      // refresh(): the keyboard goes to the next control, not the body (modal.js keep(missed))
      const dlg = document.createElement('div');
      dlg.className = 'modal kmx';
      dlg.innerHTML = '<div class="form"><h2>Keep the keys</h2><p>The body</p><div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn again">Check again</button><button type="button" class="btn primary ok">Go</button></div></div>';
      document.body.appendChild(dlg);
      const held = CB.modal.adopt(dlg, { size: 's' });
      await settle();
      const again = dlg.querySelector('.again');
      again.focus();
      const focusedFirst = document.activeElement === again;
      again.disabled = true;
      again.textContent = 'Checking…';
      held.refresh();
      await sleep(50);
      check('a dialog\'s footer repainted with the focused control off, then refresh(): the keyboard is on the next control, not the body',
        [focusedFirst, (document.activeElement && document.activeElement.textContent) || '', document.activeElement === document.body], [true, 'Go', false]);
      held.release();
      dlg.remove();
      await settle();

      const railHost = document.createElement('div');
      document.body.appendChild(railHost);
      CB.rail.render(railHost);
      const avs = [...railHost.querySelectorAll('.av[data-path]')];
      const asking = railHost.querySelector(`.av[data-path="${P.a12}"]`);
      check('the rail lists every shown item; the asking one, selected, keeps its badge (r16 4b) and says its ask in words',
        [avs.length, !!asking.querySelector('.av-badge'), /\d+ asks?$/.test(asking.getAttribute('aria-label'))], [CB.inventory.all().filter(i => !i.hidden && !i.parked).length, true, true]);
      check('the rail outlines the active workspace', railHost.querySelector('.av[aria-current="page"]').dataset.path, P.a12);
      railHost.remove();

      // ---- CB.rp answers the Terminals' own script about the slot they are docked in, any other
      // script about the right slot (askedSlot, read from V8's call sites, r16d), and leaves
      // Error.prepareStackTrace as it found it
      await new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = '../test/browser/asker/terminal.js'; s.onload = resolve; s.onerror = reject; document.head.appendChild(s); });
      CB.dock.move('terminal', 'bottom');
      CB.panes.show('terminal');
      await settle();
      const prep = Error.prepareStackTrace;
      check('CB.rp asked by the Terminals\' script is about their bottom slot; asked by another, about the right one; the stack hook is left as it was',
        [askAsTerminal(), CB.rp.active() === 'terminal', Error.prepareStackTrace === prep], [{ visible: true, active: 'terminal' }, false, true]);

      // ---- with a pane in the bottom slot under the editor the stack stands 8px over that pane, never
      // over its composer or prompt; the host is a polite live region, a failure an assertive alert (G-27)
      {
        await clearToasts();
        CB.notify.result({ text: 'Pane sizes reset' });
        CB.notify.fail({ text: 'Could not reach the server' });
        await settle();
        const bp = $1('#bpanel').getBoundingClientRect(), tb = toastBox().getBoundingClientRect();
        const polite = $1('#notifyPolite'), assertive = $1('#notifyAssertive');
        check('a pane under the editor: the pills stand 8px over it, centred on the editor column; the words read by a polite status, a failure by an assertive alert (G-27)',
          [!$1('#bpanel').classList.contains('hidden'), Math.round(bp.top - tb.bottom), Math.abs((tb.left + tb.right) / 2 - ($1('#center').getBoundingClientRect().left + $1('#center').getBoundingClientRect().right) / 2) <= 1,
            polite.getAttribute('role'), polite.getAttribute('aria-live'), assertive.getAttribute('role'), assertive.getAttribute('aria-live')],
          [true, 8, true, 'status', 'polite', 'alert', 'assertive']);
        await clearToasts();
      }

      if (ERRORS.length) OUT.error = ERRORS.join('\n');
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
