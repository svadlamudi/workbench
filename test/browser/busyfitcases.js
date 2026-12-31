'use strict';
// busyfitcases.js: the browser test of the buttons at work (busy-fit), run in busyfit.html on the app as
// it ships. Add PRs' Add & start review, on a Slack link and on PR links, closes its dialog at once and
// hands the work to the server (add-bg: no button left busy, so none to shrink as the owner's screenshot
// had it); a button already showing its spinner gives it up when its dialog shows a wait of its own. Then busyguard.js puts every button of every dialog here (Add PRs, Pull in
// latest main, Workspace settings, New ticket workspace, Clean up finished tickets), of each Settings
// section, of the Board in both its modes and of the window's panes through the busy state, at their
// width and at their narrowest (a dialog 380px wide, as a 412px window draws all three sizes; the
// panes at their least widths), and none lies outside its footer or dialog at rest. Run again in a
// 412px and a 380px window (narrow.js), the dialogs are as narrow as the window makes them, and
// narrow.js's guard holds every view here, each pane tab, each right pane and each Settings section to
// no button cut off by its room and no toast squeezed. It writes {cases, error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } frame(); return true; }
  const $1 = (s, r = document) => r.querySelector(s);
  const $all = (s, r = document) => [...r.querySelectorAll(s)];
  // textEdges are the left edges, to the pixel, where the words of an open menu's rows start (T2-B,
  // Z6-16: one, the folded controls' and layout items' icons in the menu's column and not in their words)
  const textEdges = () => [...new Set($all('#menu .cb-mi .cb-mlabel').map(l => {
    const t = document.createTreeWalker(l, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }).nextNode(), r = document.createRange();
    r.selectNodeContents(t);
    return Math.round(r.getClientRects()[0].left);
  }))];
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String(err), ''); } };
  const G = () => window.BUSYGUARD;
  const NARROW = 380, NARROW_WIN = window.NARROW;
  const N = () => window.NARROWGUARD;
  // uncut checks that no button under root is cut off and no toast squeezed, in a narrow window
  const uncut = (name, root = document) => { if (NARROW_WIN) check(`${name}: no button cut off by its room, no toast squeezed, in a ${NARROW_WIN}px window`, [N().cut(root), N().toasts()], [[], []]); };
  const LONG = 'Pulled the latest main into the branch, and the agent was told what changed in it';
  // marks are the dialog's waits shown: its spinners outside its buttons, and those inside them
  const marks = m => { const on = $all('.ld-spin', m).filter(e => e.getClientRects().length && !e.closest('.mo-ghost')); return [on.filter(e => !e.closest('button')).length, on.filter(e => e.closest('button')).length]; };

  // guarded checks root through the busy state and at rest, at its width and with narrow() applied
  async function guarded(name, root, narrow) {
    const wide = await G().check(root), restWide = G().rest(root);
    check(`${name}: every button (${wide.buttons.length}) keeps its box busy, its spinner and words inside it and itself inside its footer and dialog; at rest none lies outside them`, [wide.buttons.length > 0, wide.out, restWide], [true, [], []]);
    if (!narrow) return;
    const undo = await narrow();
    const thin = await G().check(root), restThin = G().rest(root);
    check(`${name}, at its narrowest: the same`, [thin.out, restThin], [[], []]);
    await undo();
  }
  // unfold opens a dialog's folds (Options, Details), so that the buttons in them are seen too
  const unfold = async m => { for (const d of $all('details:not([open])', m)) d.open = true; await sleep(100); frame(); };
  const narrowDialog = m => NARROW_WIN ? null : async () => { m.style.width = NARROW + 'px'; await sleep(50); frame(); return async () => { m.style.width = ''; await sleep(50); }; };

  // starting runs Add & start review in m: the dialog stays, the add's from the server's answer on,
  // nothing in it left busy; Esc then sends the add to the background
  async function starting(name, m) {
    const ok = $1('.row-btns .ok', m), writes = WRITES.length;
    ok.click();
    await until(() => WRITES.slice(writes).includes('POST /api/reviews/adds') && !!m.dataset.add, 5000, `${name}: Add & start review hands the server the add`);
    const now = $1('.row-btns .ok', m);
    check(`${name}: Add & start review keeps the dialog, the add's now: no button left busy`, [!!$1('.modal.rb-paste:not(.mo-ghost)'), !!$1('.jb-job', m), now && now.getAttribute('aria-busy')], [true, true, null]);
    m.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }

  // ---- the side slots' folds (M7, m7c), where the sidebar has room beside the editor but the two
  // side slots' minimums have none side by side: a 570px frame of the page's own (NARROWGUARD.inFrame);
  // under 552 the sidebar is a drawer and nothing folds (all, in the 412 and 380 frames)
  const foldCases = W => part(async () => {
    CB.panes.show('project', 'api');
    if (CB.panes.visible('right')) CB.rp.hide();
    await until(() => $1('#rpanel.hidden') && !$1('#rpanel.pane-out') && $1('#sidebar').checkVisibility(), 3000, 'the left pane shown alone');
    await sleep(500);
    frame();
    const fits = () => $all('#sidebar, #rpanel, #center, #rstrip, #statusbar').every(e => !e.checkVisibility() || e.getBoundingClientRect().right <= innerWidth + 0.5);
    const shownNow = () => ['#sidebar', '#rpanel'].map(sel => $1(sel).checkVisibility());
    const left = $all('#toolstrip .vs-btn.active')[0], right1 = $all('#rstrip button[data-rtool]').find(b => !b.classList.contains('hidden') && !b.disabled && b.getClientRects().length);
    if (left && right1) {
      check(`in a ${W}px window the left pane shows, the right one closed`, [shownNow(), fits()], [[true, false], true]);
      // M7: the left pane eases out with the right one's push and is folded once it has, the editor
      // between them in one move (motion as the system allows it; the sheet runs no animation here)
      // the control: under reduced motion the left pane is folded at once, nothing eased
      CB.motion.reduced(true);
      right1.click();
      const atOnce = [$1('#app').classList.contains('fold-left'), $1('#sidebar').classList.contains('pane-fold')];
      right1.click();
      await until(() => $1('#rpanel.hidden') && !$1('#app.fold-left'), 3000, 'the right pane closes');
      await sleep(300);
      CB.motion.reduced(null);
      check(`M7: in a ${W}px window under reduced motion a right pane opening folds the left one at once`, atOnce, [true, false]);
      CB.motion.reduced(false);
      right1.click();
      const started = $1('#sidebar').classList.contains('pane-fold');
      right1.click();
      await until(() => $1('#rpanel.hidden') && !$1('#rpanel.pane-out'), 3000, 'the right pane closes again');
      await sleep(300);
      check(`M7: in a ${W}px window a right pane closed again before the left one eased out stops its fold: the left shows, unfolded`,
        [started, $1('#app').classList.contains('fold-left'), $1('#sidebar').classList.contains('pane-fold'), $1('#splitSide').classList.contains('pane-fold'), shownNow(), fits()], [true, false, false, false, [true, false], true]);
      const inSide = $all('#sidebar button, #sidebar [tabindex]').find(e => e.checkVisibility());
      if (inSide) inSide.focus();
      const edge = () => Math.round($1('#center').getBoundingClientRect().left), edges = [edge()];
      right1.click();
      const during = [$1('#rpanel').classList.contains('pane-in'), $1('#app').classList.contains('fold-left'), $1('#sidebar').classList.contains('pane-fold'), $1('#splitSide').classList.contains('pane-fold'), $1('#sidebar').checkVisibility(),
        $all('#sidebar > *').every(c => c.inert), !inSide || $1('#rpanel').contains(document.activeElement)];
      // the editor's left edge each frame through the push: the sheet runs no animation here, so it
      // holds where it was until the fold, then moves once (no width put on the leaving pane first)
      while (!$1('#app.fold-left') && edges.length < 600) { await new Promise(r => requestAnimationFrame(r)); edges.push(edge()); }
      edges.push(edge());
      const after = [$1('#app').classList.contains('fold-left'), $1('#sidebar').classList.contains('pane-fold'), $1('#splitSide').classList.contains('pane-fold'), $1('#sidebar').inert || $all('#sidebar > *').some(c => c.inert)];
      CB.motion.reduced(null);
      check(`M7: in a ${W}px window a right pane opening eases the left one out with it (shown, .pane-fold, its splitter hidden, what it holds inert, the keyboard in it moved to the new pane), folding it only then`,
        [during, after], [[true, false, true, true, true, true, true], [true, false, false, false]]);
      const moves = edges.filter((e, i) => i && e !== edges[i - 1]);
      check(`M7: in a ${W}px window the editor's left edge holds still through the push, then moves once as the left pane folds`, [!!inSide, edges.length > 2, moves.length, edges[edges.length - 1] < edges[0]], [true, true, 1, true]);
      await until(() => $1('#rpanel:not(.hidden)'), 3000, 'the right pane opens');
      await sleep(300);
      check(`in a ${W}px window a right pane opened folds the left one, nothing past the window`, [shownNow(), $1('#app').classList.contains('fold-left'), fits()], [[false, true], true, true]);
      left.click();
      await sleep(300);
      check(`in a ${W}px window the folded left pane's strip button brings it back, folding the right one`, [shownNow(), $1('#app').classList.contains('fold-right'), fits(), left.classList.contains('active')], [[true, false], true, true, true]);
      right1.click();
      await sleep(300);
      check(`in a ${W}px window the folded right pane's strip button brings it back in turn`, [shownNow(), fits()], [[false, true], true]);
      CB.motion.reduced(false);
      right1.click();
      const back = [$1('#rpanel').classList.contains('pane-out'), $1('#app').classList.contains('fold-left'), $1('#sidebar').classList.contains('pane-in')];
      CB.motion.reduced(null);
      check(`M7: in a ${W}px window the right pane closing grows the folded left one back in with it (.pane-in), not whole at once`, back, [true, false, true]);
      await until(() => $1('#rpanel.hidden'), 3000, 'the right pane closes');
      await sleep(300);
      check(`in a ${W}px window the right pane closed, the left one shows again, unfolded`, [shownNow(), $1('#app').classList.contains('fold-left'), fits()], [[true, false], false, true]);
      // m7c: a slot maximized when the window narrows past room for both: the other is folded behind it
      // at once (no push to ease with); the window faked wider first, as panescases does
      const folds = () => ['left', 'right'].filter(s => $1('#app').classList.contains(`fold-${s}`));
      const realW = Object.getOwnPropertyDescriptor(window, 'innerWidth'), resized = w => { if (w) Object.defineProperty(window, 'innerWidth', { get: () => w, configurable: true }); else Object.defineProperty(window, 'innerWidth', realW); dispatchEvent(new Event('resize')); };
      resized(2400);
      right1.click();
      await until(() => $1('#rpanel:not(.hidden)') && !$1('#rpanel.pane-in'), 3000, 'the right pane opens beside the left in a wide window');
      CB.panes.maximize('left');
      const wideNow = [['left', 'right', 'bottom'].filter(s => CB.panes.maximized(s)), folds()];
      resized();
      const narrowNow = [['left', 'right', 'bottom'].filter(s => CB.panes.maximized(s)), folds()];
      check(`m7c: in a ${W}px window a maximized left pane keeps the right one folded behind it at once`, [wideNow, narrowNow], [[['left'], []], [['left'], ['right']]]);
      CB.panes.maximize('left', false);
      await sleep(300);
      right1.click();
      await until(() => !$1('#app.fold-right') || $1('#rpanel.hidden'), 3000, 'the right pane comes back or closes');
      await sleep(300);
      if (!$1('#rpanel.hidden')) { right1.click(); await until(() => $1('#rpanel.hidden'), 3000, 'the right pane closes'); }
      await sleep(300);
      check(`m7c: in a ${W}px window after the maximized check, the left pane shows alone, nothing folded`, [shownNow(), folds()], [[true, false], []]);
      // m7c: the Grid opened while the right pane eases out to its fold saves each of #app's children's
      // inert and gives it back on close (overview.js setInert): the fold must not leave #rpanel inert
      left.click();
      await until(() => $1('#sidebar.hidden') && !$1('#sidebar.pane-out'), 3000, 'the left pane closes');
      right1.click();
      await until(() => $1('#rpanel:not(.hidden)') && !$1('#rpanel.pane-in'), 3000, 'the right pane opens alone');
      await sleep(300);
      CB.motion.reduced(false);
      left.click();
      const easing = $1('#rpanel').classList.contains('pane-fold');
      const grid = new Map([...$1('#app').children].map(n => [n, n.inert]));
      for (const n of grid.keys()) n.inert = true;
      await until(() => $1('#app.fold-right'), 3000, 'the right pane is folded once it eased out');
      for (const [n, was] of grid) n.inert = was;
      CB.motion.reduced(null);
      check(`m7c: in a ${W}px window the Grid opened and closed while the right pane eases out leaves it reachable (not inert, nor what it holds)`,
        [easing, $1('#app').classList.contains('fold-right'), $1('#rpanel').inert, $all('#rpanel > *').filter(c => c.inert).map(c => c.id || c.className)], [true, true, false, []]);
      right1.click();
      await sleep(300);
      if (!$1('#rpanel.hidden')) { right1.click(); await until(() => $1('#rpanel.hidden'), 3000, 'the right pane closes'); }
      await sleep(300);
      check(`m7c: in a ${W}px window after the Grid check, the left pane shows alone, nothing folded`, [shownNow(), folds()], [[true, false], []]);
    } else check(`in a ${W}px window the left pane's strip button and a right pane's`, [!!left, !!right1], [true, true]);
  });

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.reviewBoard && CB.pullMain && CB.settings && CB.dash);
      if (N().AS) await foldCases(N().AS);
      else await all();
      OUT.error = (window.ERRORS || []).join('\n') || null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });

  // all is the page's run at its own width and in run.mjs's frames; at its own width it ends with the
  // folds in a 570px frame of its own
  async function all() {
    // ---- Add PRs: Add & start review on a Slack link (the owner's screenshot), then on PR links
    await part(async () => {
      CB.reviewBoard.addPRs(SLINK);
      await until(() => $1('.modal.rb-paste') && $1('.modal.rb-paste').dataset.read === 'read' && !$1('.modal.rb-paste .ok').disabled, 10000, 'Add PRs reads the Slack message');
      const m = $1('.modal.rb-paste');
      await unfold(m);
      await guarded('Add PRs on a Slack link', m, narrowDialog(m));
      // a wait the dialog shows after the button's spinner did takes the spinner's place (one mark)
      const add = $1('.row-btns .add', m), ft = add.closest('.row-btns');
      const place = () => { const a = add.getBoundingClientRect(), f = ft.getBoundingClientRect(); return [a.width, a.height, f.right - a.right, f.bottom - a.bottom]; };
      const was = place();
      let free;
      CB.busy(add, new Promise(r => { free = r; }), { quiet: true, delay: 0 }).catch(() => {});
      const spun = !!add.querySelector('.ld-spin');
      const line = document.createElement('div');
      line.className = 'wm-st';
      line.innerHTML = '<span class="ld-spin" aria-hidden="true"></span><span>Adding the cards…</span>';
      $1('.rb-paste-read', m).append(line);
      await sleep(50);
      check('Add PRs: a busy button whose dialog then shows a wait of its own drops its spinner, still busy and off, its size and its place in the footer kept: one wait, one mark',
        [spun, !!add.querySelector('.ld-spin'), add.getAttribute('aria-busy'), add.disabled, place().every((n, i) => Math.abs(n - was[i]) < 1 / 64)], [true, false, 'true', true, true]);
      line.remove();
      free();
      await until(() => add.getAttribute('aria-busy') === null && !add.disabled, 3000, 'Add only is as it was');
      await starting('Add PRs on a Slack link', m);
      if (m.isConnected) { $1('.row-btns .cancel', m).click(); await until(() => !$1('.modal.rb-paste:not(.mo-ghost)'), 5000, 'Add PRs closes'); }
    });
    await part(async () => {
      CB.reviewBoard.addPRs('[NEW-10]: Two of them\nLib: https://github.com/acme/lib/pull/6');
      await until(() => $1('.modal.rb-paste') && $1('.modal.rb-paste').dataset.read === 'read' && !$1('.modal.rb-paste .ok').disabled, 10000, 'Add PRs reads the PR link');
      const m = $1('.modal.rb-paste');
      if (!NARROW_WIN) await narrowDialog(m)();
      await starting(`Add PRs on PR links, ${NARROW_WIN ? `in a ${NARROW_WIN}px window` : '380px wide'}`, m);
      if (m.isConnected) { $1('.row-btns .cancel', m).click(); await until(() => !$1('.modal.rb-paste:not(.mo-ghost)'), 5000, 'Add PRs closes'); }
    });

    // ---- every other dialog here
    for (const [name, open, sel] of [
      ['Pull in latest main', () => CB.pullMain.open(OV.P.a12), '.modal.pm-dialog'],
      ['Workspace settings', () => CB.settings.openWorkspace(OV.P.a12), '.modal.wm'],
      ['New ticket workspace', () => CB.dash.newTicketSession(), '.modal.dash-new'],
    ]) {
      await part(async () => {
        open();
        if (!await until(() => $1(sel) && $all('.row-btns button', $1(sel)).some(b => !b.disabled), 8000, `${name} opens`)) return;
        await sleep(100);
        const m = $1(sel);
        await unfold(m);
        await guarded(name, m, narrowDialog(m));
        uncut(name, m);
        ($1('.row-btns .cancel', m) || $1('.wm-x', m)).click();
        await until(() => !$1(`${sel}:not(.mo-ghost)`), 5000, `${name} closes`);
      });
    }

    // ---- the Board, Implementation and Review
    await part(async () => {
      CB.dash.show();
      CB.dash.setBoardMode('implementation');
      await until(() => $1('#dash:not(.hidden):not([inert])') && $all('#dash button').some(b => b.getClientRects().length), 8000, 'the Board shows, nothing over it');
      await sleep(100);
      await guarded('the Board, Implementation', $1('#dash'));
      uncut('the Board, Implementation');
      if (NARROW_WIN) {
        CB.notify.result({ text: LONG });
        await sleep(400);
        uncut('the Board, a toast over the bar');
        for (const x of $all('#toast .nb-x')) x.click();
        await sleep(300);
      }
      CB.dash.setBoardMode('review');
      await until(() => $1('#dash [data-rb="add"], #dash .rb-addprs'), 8000, 'the Board shows Review');
      await sleep(100);
      await guarded('the Board, Review', $1('#dash'));
      uncut('the Board, Review');
      CB.dash.setBoardMode('implementation');
      CB.dash.hide();
    });
    // ---- every Settings section
    await part(async () => {
      const seen = [];
      for (const sec of ['look', 'workspaces', 'layout', 'agents', 'connections', 'projects', 'advanced']) {
        CB.settings.open(sec);
        await until(() => $1('.set-page .set-body'), 5000, `Settings opens on ${sec}`);
        await sleep(50);
        const g = await G().check($1('.set-page'));
        if (g.out.length) seen.push([sec, g.out]);
        if (NARROW_WIN && N().cut().length) seen.push([sec, N().cut()]);
      }
      CB.settings.close();
      await until(() => !$1('.set-page') && !$1('#dash[inert], #main[inert]'), 5000, 'Settings closes');
      check(`every Settings section: every button keeps its box busy, its spinner and words inside it${NARROW_WIN ? ', and none is cut off by its room' : ''}`, seen, []);
    });

    // ---- the window's panes, at their widths and their least
    await part(async () => {
      await sleep(100);
      const app = $1('#app'), side = $1('#sidebar'), rp = $1('#rpanel');
      await guarded('the window\'s panes', app, NARROW_WIN ? null : async () => {
        const was = [side.style.width, app.style.getPropertyValue('--rp-w')];
        side.style.width = getComputedStyle(side).minWidth;
        app.style.setProperty('--rp-w', getComputedStyle(rp).minWidth);
        await sleep(100);
        frame();
        return async () => { side.style.width = was[0]; if (was[1]) app.style.setProperty('--rp-w', was[1]); else app.style.removeProperty('--rp-w'); await sleep(50); };
      });
    });

    // ---- a pane head at every width down to its menu alone: each control whole and inside it,
    // the menu always there (the bottom pane's head, on each of its tabs, and the right pane's)
    await part(async () => {
      const right1 = $all('#rstrip button[data-rtool]').find(b => !b.classList.contains('hidden') && !b.disabled && b.getClientRects().length);
      const opened = right1 && $1('#rpanel.hidden') ? (right1.click(), true) : false;
      await sleep(300);
      frame();
      const seen = [];
      const sweep = async (head, label) => {
        const full = head.getBoundingClientRect().width;
        for (const w of [520, 420, 330, 319, 300, 280, 269, 240, 200, 160, 149, 130, 112, 109, 90, 70, 50]) {
          if (w > full) continue;
          head.style.width = w + 'px';
          await sleep(30);
          const box = head.getBoundingClientRect();
          const out = $all('button', head).filter(b => b.checkVisibility() && b.getBoundingClientRect().width).filter(b => { const r = b.getBoundingClientRect(); return r.left < box.left - 0.5 || r.right > box.right + 0.5; }).map(b => b.getAttribute('aria-label') || b.textContent.trim());
          const menu = $1('[data-act="menu"]', head);
          if (out.length || !menu.checkVisibility()) seen.push([label, w, out, menu.checkVisibility()]);
        }
        head.style.width = '';
      };
      for (const tab of $all('#bpTabs [data-bp]')) { tab.click(); await sleep(200); frame(); await sweep($1('#bpHead'), `bottom on ${tab.textContent.trim()}`); }
      if ($1('#rpanel:not(.hidden)') && $1('#rpHead').checkVisibility()) await sweep($1('#rpHead'), 'right');
      if (opened) { right1.click(); await until(() => $1('#rpanel.hidden'), 3000, 'the right pane closes'); }
      check('a pane head at every width from its own down to 50px keeps each control whole and inside it, its menu always there', seen, []);
    });

    // ---- in a narrow window: each bottom pane tab, each right pane, and a toast over the editor
    if (NARROW_WIN) await part(async () => {
      uncut('the workspace as it opens');
      CB.notify.result({ text: LONG });
      await sleep(400);
      uncut('the workspace, a toast over the bottom pane');
      for (const x of $all('#toast .nb-x')) x.click();
      await sleep(300);
      for (const tab of $all('#bpTabs [data-bp]')) {
        tab.click();
        await sleep(300);
        frame();
        uncut(`the bottom pane on ${tab.textContent.trim()}`);
      }
      // w134f: the sidebar a drawer over the editor, the bottom pane's head has the window's room for
      // its tabs and controls; narrower than its title and controls (100px, as beside a wide side
      // slot) it shows its menu alone, which offers the folded Maximize and Minimize first
      const head = $1('#bpHead'), W = NARROW_WIN, bp = $1('#bpanel');
      const showing = () => $all(':scope > .pane-tabs, :scope > .rp-sub, :scope > .pane-act', head).filter(e => e.checkVisibility()).map(e => e.getAttribute('aria-label') || e.id || e.className);
      check(`the bottom pane's head in a ${W}px window, beside the shut drawer: its tabs, its menu, Maximize and Minimize, nothing cut`, [showing(), N().cut(head)], [['bpTabs', 'Pane menu', 'Maximize · double-click head', 'Minimize'], []]);
      bp.style.width = '100px';
      bp.style.minWidth = '0';
      await sleep(100);
      frame();
      check(`the bottom pane's head 100px wide in a ${W}px window folds its title and then Maximize and Minimize: it shows its menu alone`, showing(), ['Pane menu']);
      $1('[data-act="menu"]', head).click();
      if (await until(() => $1('#menu:not(.hidden) .cb-mi'), 3000, 'the bottom pane\'s menu opens')) {
        check(`the bottom pane's menu in a ${W}px window offers Maximize and Minimize first`, $all('#menu .cb-mi').slice(0, 2).map(r => r.textContent.trim()), ['Maximize', 'Minimize']);
        check(`T2-B: the bottom pane's menu in a ${W}px window starts every row's words at one left edge, the folded controls' with the rest`, [textEdges().length, $all('#menu .cb-mi .cb-mic svg').length >= 2], [1, true]);
        $1('#menu .cb-mi').click();
        bp.style.width = bp.style.minWidth = '';
        await until(() => $1('#app.pane-max-bottom'), 3000, 'Maximize from the menu maximizes the bottom pane');
        await sleep(300);
        frame();
        check(`Maximize from the bottom pane's menu in a ${W}px window maximizes it, its head then wide enough for its controls`, [!!$1('#app.pane-max-bottom'), showing().includes('Minimize'), N().cut()], [true, true, []]);
        $1('[data-act="max"]', head).click();
        await until(() => !$1('#app.pane-max-bottom'), 3000, 'the bottom pane is restored');
        await sleep(300);
      }
      bp.style.width = bp.style.minWidth = '';
      // w134f: the sidebar a drawer over the editor: a right pane opened takes the room under it,
      // nothing folded, nothing past the window; the drawer opens over it and shuts
      {
        const fitsIn = () => $all('#sidebar, #rpanel, #center, #rstrip, #toolstrip, #statusbar').every(e => !e.checkVisibility() || e.getBoundingClientRect().right <= innerWidth + 0.5);
        const right1 = $all('#rstrip button[data-rtool]').find(b => !b.classList.contains('hidden') && !b.disabled && b.getClientRects().length), app = $1('#app');
        const st = () => [['#sidebar', '#rpanel'].map(sel => $1(sel).checkVisibility()), app.classList.contains('drawer-open'), ['left', 'right'].filter(x => app.classList.contains('fold-' + x)), fitsIn()];
        if (right1) {
          right1.click();
          await until(() => $1('#rpanel:not(.hidden)') && !$1('#rpanel.pane-in'), 3000, 'the right pane opens beside the shut drawer');
          check(`in a ${W}px window a right pane opened beside the shut drawer takes the room, nothing folded, nothing past the window`, st(), [[false, true], false, [], true]);
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await sleep(300);
          check(`in a ${W}px window the drawer opens over the right pane, nothing folded`, st(), [[true, true], true, [], true]);
          right1.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
          right1.click();
          await until(() => $1('#rpanel.hidden') && !$1('#rpanel.pane-out'), 3000, 'the right pane closes');
          await sleep(300);
          check(`in a ${W}px window a press on the right pane's strip button shuts the drawer and closes the pane, nothing folded`, st(), [[false, false], false, [], true]);
        }
      }
      for (const tool of $all('#rstrip button[data-rtool]').filter(b => !b.classList.contains('hidden') && !b.disabled && b.getClientRects().length)) {
        const title = tool.title.split('\n')[0];
        tool.click();
        await until(() => $1('#rpanel:not(.hidden)'), 3000, `${title} opens on the right`);
        await sleep(300);
        frame();
        uncut(`the right pane on ${title}`);
        if (!$1('#rpanel.hidden')) tool.click();
        await until(() => $1('#rpanel.hidden'), 3000, `${title} closes`);
      }
    });

    if (!NARROW_WIN) OUT.cases.push(...await N().inFrame(570));
  }
})();
