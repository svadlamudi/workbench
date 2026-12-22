'use strict';
// busyfitcases.js: the browser test of the buttons at work (busy-fit), run in busyfit.html on the app as
// it ships. Add PRs' Add & start review, on a Slack link and on PR links, keeps its box while it starts
// the reviews (the owner's screenshot: it shrank, its words cut at its right edge and its spinner half
// out of it), its words and key inside it, and shows no spinner of its own: the dialog's line says what
// runs, one wait one mark; a button already showing its spinner gives it up when its dialog shows a
// wait of its own. Then busyguard.js puts every button of every dialog here (Add PRs, Pull in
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

  // starting runs Add & start review in m with its writes held: what the action and the dialog show
  // past the spinner's delay, and the action once they are answered
  async function starting(name, m) {
    const ok = $1('.row-btns .ok', m), ft = ok.closest('.row-btns'), fit = () => { const o = ok.getBoundingClientRect(), f = ft.getBoundingClientRect(); return [o.width, o.height, f.right - o.right].map(n => Math.round(n * 10) / 10); };
    const was = fit(), writes = WRITES.length;
    ok.click();
    await until(() => WRITES.slice(writes).includes('POST /api/askspaces'), 5000, `${name}: Add & start review asks for the review space`);
    await sleep(CB.busy.SHOW + 100);
    check(`${name}: Add & start review keeps its size and its place in the footer while it starts, busy, its words and key inside it, and shows no spinner: the dialog's line is the one mark`,
      [fit(), ok.getAttribute('aria-busy'), ok.scrollWidth <= ok.clientWidth, marks(m), G().rest(m)], [was, 'true', true, [1, 0], []]);
    for (const [, r] of HELD.splice(0)) r();
    await until(() => ok.getAttribute('aria-busy') !== 'true', 5000, `${name}: the start is over, the action no longer busy`);
    check(`${name}: once started it is no longer busy`, ok.getAttribute('aria-busy'), null);
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12' && CB.reviewBoard && CB.pullMain && CB.settings && CB.dash);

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
          CB.toast(LONG);
          await sleep(400);
          uncut('the Board, a toast over the bar');
          for (const x of $all('.toast-x')) x.click();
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
        const right1 = $all('#rstrip button[data-rtool]').find(b => !b.classList.contains('hidden') && b.getClientRects().length);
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
        CB.toast(LONG);
        await sleep(400);
        uncut('the workspace, a toast over the bottom pane');
        for (const x of $all('.toast-x')) x.click();
        await sleep(300);
        for (const tab of $all('#bpTabs [data-bp]')) {
          tab.click();
          await sleep(300);
          frame();
          uncut(`the bottom pane on ${tab.textContent.trim()}`);
        }
        // the bottom pane's head is narrower than its title and controls: it shows its menu alone,
        // which offers the folded Maximize and Minimize first
        const head = $1('#bpHead'), W = NARROW_WIN;
        const showing = () => $all(':scope > .pane-tabs, :scope > .rp-sub, :scope > .pane-act', head).filter(e => e.checkVisibility()).map(e => e.getAttribute('aria-label') || e.id || e.className);
        check(`the bottom pane's head in a ${W}px window folds its title and then Maximize and Minimize: it shows its menu alone`, showing(), ['Pane menu']);
        $1('[data-act="menu"]', head).click();
        if (await until(() => $1('#menu:not(.hidden) .cb-mi'), 3000, 'the bottom pane\'s menu opens')) {
          check(`the bottom pane's menu in a ${W}px window offers Maximize and Minimize first`, $all('#menu .cb-mi').slice(0, 2).map(r => r.textContent.trim()), ['Maximize', 'Minimize']);
          $1('#menu .cb-mi').click();
          await until(() => $1('#app.pane-max-bottom'), 3000, 'Maximize from the menu maximizes the bottom pane');
          await sleep(300);
          frame();
          check(`Maximize from the bottom pane's menu in a ${W}px window maximizes it, its head then wide enough for its controls`, [!!$1('#app.pane-max-bottom'), showing().includes('Minimize'), N().cut()], [true, true, []]);
          $1('[data-act="max"]', head).click();
          await until(() => !$1('#app.pane-max-bottom'), 3000, 'the bottom pane is restored');
          await sleep(300);
        }
        // a right pane opened beside the left one folds the left (both minimums cannot sit side by
        // side), its strip button brings it back, folding the right; nothing passes the window
        const fits = () => $all('#sidebar, #rpanel, #center, #rstrip, #statusbar').every(e => !e.checkVisibility() || e.getBoundingClientRect().right <= innerWidth + 0.5);
        const shownNow = () => ['#sidebar', '#rpanel'].map(sel => $1(sel).checkVisibility());
        const left = $all('#toolstrip .vs-btn.active')[0], right1 = $all('#rstrip button[data-rtool]').find(b => !b.classList.contains('hidden') && b.getClientRects().length);
        if (left && right1) {
          check(`in a ${W}px window the left pane shows, the right one closed`, [shownNow(), fits()], [[true, false], true]);
          right1.click();
          await until(() => $1('#rpanel:not(.hidden)'), 3000, 'the right pane opens');
          await sleep(300);
          check(`in a ${W}px window a right pane opened folds the left one, nothing past the window`, [shownNow(), $1('#app').classList.contains('fold-left'), fits()], [[false, true], true, true]);
          left.click();
          await sleep(300);
          check(`in a ${W}px window the folded left pane's strip button brings it back, folding the right one`, [shownNow(), $1('#app').classList.contains('fold-right'), fits(), left.classList.contains('active')], [[true, false], true, true, true]);
          right1.click();
          await sleep(300);
          check(`in a ${W}px window the folded right pane's strip button brings it back in turn`, [shownNow(), fits()], [[false, true], true]);
          right1.click();
          await until(() => $1('#rpanel.hidden'), 3000, 'the right pane closes');
          await sleep(300);
          check(`in a ${W}px window the right pane closed, the left one shows again, unfolded`, [shownNow(), $1('#app').classList.contains('fold-left'), fits()], [[true, false], false, true]);
        }
        for (const tool of $all('#rstrip button[data-rtool]').filter(b => !b.classList.contains('hidden') && b.getClientRects().length)) {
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

      OUT.error = (window.ERRORS || []).join('\n') || null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
