'use strict';
// hiddendstackscases.js: w127d, the hidden-buttons sweep, for Break Up Changes (breakup.js) and the
// Stacks tab (stacks.js), run in hiddend-stacks.html on stackstub.js's ACME-12 (a stack of G2, with a
// PR, and G10) and breakupstub.js's break-up routes over it. Each case is a row of the survey
// (qa/o-chrome/w127-hidden-survey.md, section 4): the button or menu row stands in the state that used
// to hide it, off, with why as its tooltip, its second line or its status as its label, and a click on
// it does nothing and sends nothing. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  const words = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const off = el => (el ? [words(el), !!el.disabled, el.getAttribute('title') || ''] : ['not drawn']);
  // sent counts the requests that are no read, as stackstub.js logs them
  const sent = () => CALLS.filter(c => !c.startsWith('GET ')).length;
  const quiet = async el => { if (!el) return 'not drawn'; const n = sent(), b = BREAKUP.calls.length; el.click(); await sleep(200); return sent() === n && BREAKUP.calls.length === b; };
  const dlg = () => document.querySelector('.modal.bk-dialog');
  const bq = s => dlg() && dlg().querySelector(s);
  const bqa = s => (dlg() ? [...dlg().querySelectorAll(s)] : []);
  // menuRows reads the open menu's rows as [label, off, its second line]
  const menuRows = () => [...document.querySelectorAll('.cb-menu .cb-mi')].map(m => [words(m.querySelector('.cb-mlabel')), m.classList.contains('disabled'), words(m.querySelector('.cb-mdesc')) || '']);

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, ROOT } = STACK;
      await until(() => READY && S.pid === 'acme-12' && wbprofile.isLoaded() && (wbprofile.get().dirs || {}).spaces === '/home/me/ws');

      // ---- Break Up Changes
      CB.breakup.open();
      await until(() => !!bq('.bk-buckets'));
      const clear = () => bq('[data-act="clearsel"]');
      check('breakup.js:367/260 nothing selected: Clear selection stands, off, saying so', off(clear()), ['Clear selection', true, 'Nothing selected']);
      check('breakup.js:367 a click on it changes nothing and sends nothing', [await quiet(clear()), words(bq('.bk-selwords'))], [true, words(bq('.bk-selwords'))]);
      bq('.bk-file[data-path="api/store.go"]').click();
      await until(() => !clear().disabled, 3000, 'a file selected');
      check('breakup.js:367 a file selected: Clear selection on', off(clear()).slice(0, 2), ['Clear selection', false]);
      clear().click();
      await until(() => clear().disabled, 3000, 'the selection cleared');

      bq('.bk-propose').click();
      await until(() => bqa('.bk-bucket').length === 3 && !!bq('.bk-prog') && bq('.bk-prog').dataset.state === 'done');
      const stop = bq('.bk-prog-stop');
      check('breakup.js:638/253 Claude done: Stop stands as "Not running", off, saying so', [off(stop), stop.classList.contains('hidden')], [['Not running', true, 'Claude is not suggesting groups now'], false]);
      check('breakup.js:638 a click on "Not running" stops nothing and sends nothing', [await quiet(stop), bq('.bk-prog').dataset.state], [true, 'done']);
      const left = () => bq('.bk-bucket[data-to="-1"] [data-act="selbucket"]');
      check('breakup.js:344 files left in no group: its Select all on', off(left()).slice(0, 2), ['Select all', false]);
      left().click();
      await until(() => !clear().disabled, 3000);
      bq('.bk-moveto').click();
      await until(() => document.querySelectorAll('#menu:not(.hidden) .mi').length > 0, 3000, 'Move to\'s menu');
      document.querySelectorAll('#menu .mi')[0].click();
      await until(() => !bqa('.bk-bucket[data-to="-1"] .bk-file').length, 5000, 'every file in a group');
      check('breakup.js:344 every file in a group: Not in a group\'s Select all stands, off, saying so', off(left()), ['Select all', true, 'Every file is in a group']);
      check('breakup.js:344 a click on it selects nothing', [await quiet(left()), clear().disabled], [true, true]);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      if (dlg()) { const x = bq('.wm-x') || bq('.cancel'); if (x) x.click(); }
      await until(() => !dlg(), 5000, 'the dialog closed');
      if (document.querySelector('.modal.confirm, .modal .ok')) { const yes = document.querySelector('.modal .ok'); if (yes) yes.click(); }

      // ---- the Stacks tab
      const pane = document.getElementById('rpStacks'), q = s => pane.querySelector(s), qa = s => [...pane.querySelectorAll(s)];
      const rowOf = id => q(`.pa-row[data-id="${id}"]`), crOf = id => rowOf(id).querySelector('.tp-cr');
      const det = () => [q('.pa-view'), q('.pa-detail'), q('.pa-row[data-open] .tp-crx')].find(el => el && el.querySelector('.tp-btns')) || null;
      CB.rp.show('stacks');
      await until(() => !!rowOf('G2') && !!rowOf('G10') && !q('.pa[data-busy]'));
      crOf('G10').click();
      await until(() => S.pid === 'acme-12-stack-g10' && !!det() && det().querySelector('[data-pa="split"]'), 20000, 'G10 shown with its detail');
      const btn = act => det().querySelector(`.tp-btns [data-pa="${act}"]`);
      check('stacks.js:454 the group shown: Show stands as "Here", off, saying so', off(btn('switch')), ['Here', true, 'Already shown']);
      check('stacks.js:454 a group with no PR: Open PRs stands, off, saying so', off(btn('prs')), ['Open PRs', true, 'No PRs for this group yet']);
      check('stacks.js:454 a click on that Open PRs opens nothing and sends nothing', [await quiet(btn('prs')), S.pid], [true, 'acme-12-stack-g10']);

      const ctx = async id => { CB.menu && CB.menu.close && CB.menu.close(); crOf(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 200 })); await until(() => !!document.querySelector('.cb-menu')); return menuRows(); };
      check('stacks.js rowMenu: the group shown, no PR, no check: Show, Open PRs and its check drawn off, why as their second line',
        await ctx('G10'), [['Show', true, 'Already shown'], ['Open PRs', true, 'No PRs for this group yet'], ['Copy branch', false, ''], ['Check it builds again', true, 'It has no build check'], ['Split off…', false, '']]);
      const dead = [...document.querySelectorAll('.cb-menu .cb-mi')].find(m => /Open PRs/.test(m.textContent));
      if (dead) dead.click();
      await sleep(200);
      check('stacks.js rowMenu: a click on the off Open PRs does nothing', [S.pid, CB.rp.active()], ['acme-12-stack-g10', 'stacks']);
      check('stacks.js rowMenu: another group, with a PR: Show and Open PRs on', (await ctx('G2')).slice(0, 2), [['Show', false, ''], ['Open PRs', false, '']]);
      if (CB.menu && CB.menu.close) CB.menu.close();

      // stacks.js:452-453, 513: a group whose check passed: Move a change, Open output and Re-run stand off;
      // the strip's Stop reads "Not running"
      const pass = { state: 'pass', at: new Date().toISOString(), stale: false, repos: [{ repo: 'web', state: 'pass', cmd: 'go build ./...', code: 0, ms: 9000, head: 'abc1234' }] };
      const answer = await (await fetch('/api/stacks?ws=' + encodeURIComponent(SPACE))).json();
      window.STACK_ANSWER = { ...answer, groups: answer.groups.map(g => (g.id === 'G10' ? { ...g, check: pass } : g)) };
      CB.stacks.refresh();
      await until(() => !!q('.sk-check') && !!det() && !!det().querySelector('.sk-check-btns'), 20000, 'the check kept');
      check('stacks.js:452-453 a group that builds: Move a change, Open output and Re-run stand off, Re-run reading "Builds"',
        [...det().querySelectorAll('.sk-check-btns .tp-btn')].map(off), [['Move a change…', true, 'The group builds'], ['Open output', true, 'No check output yet'], ['Builds', true, 'It builds']]);
      check('stacks.js:453 a click on "Builds" checks nothing and sends nothing', await quiet(det().querySelector('.sk-check-btns [data-pa="check-rerun"]')), true);
      const stopBtn = q('.sk-check [data-pa="check-stop"]');
      check('stacks.js:513 no check running: the strip\'s Stop stands as "Not running", off, saying so', off(stopBtn), ['Not running', true, 'No build check running']);
      check('stacks.js:513 a click on it cancels nothing', await quiet(stopBtn), true);

      // stacks.js:416 the ticket's space row: Show reads "Here" on it; Break up changes stands off where
      // Break Up does not take the space
      if (q('.pa-crumb [data-pa="back"]')) q('.pa-crumb [data-pa="back"]').click();
      crOf('@space').click();
      await until(() => S.pid === 'acme-12', 20000, 'the space shown');
      await until(() => !!det() && !!det().querySelector('.tp-btns [data-pa="breakup"]'), 8000, 'the space row\'s detail');
      check('stacks.js:416 the space shown: its Show stands as "Here", off, saying so; Break up changes on', [off(btn('switch')), off(btn('breakup'))],
        [['Here', true, 'Already shown'], ['Break up changes…', false, '']]);
      {
        const was = wbprofile.get;
        wbprofile.get = () => ({ ...was(), dirs: { ...(was().dirs || {}), spaces: '/home/me/elsewhere' } });
        CB.rpTabs.stacks.hide(); pane.innerHTML = ''; CB.rpTabs.stacks.show();
        await until(() => !!det() && !!btn('breakup') && btn('breakup').disabled, 8000, 'the space row\'s Break up off');
        check('stacks.js:416 Break Up does not take the space: its Break up changes stands, off, saying why', off(btn('breakup')),
          ['Break up changes…', true, 'Only a ticket\'s workspace (a folder of your spaces folder) can be broken up']);
        check('stacks.js:416 a click on it opens no dialog and sends nothing', [await quiet(btn('breakup')), !!dlg()], [true, false]);
        wbprofile.get = was;
      }

      // stacks.js:369 no stack yet (the web workspace): Break up changes stands off where Break Up does
      // not take the space, and is on where it does (the spaces folder unknown takes any)
      window.STACK_ANSWER = null;
      await CB.inventory.activate('/home/me/src/web');
      await until(() => (CB.ws.active() || {}).path === '/home/me/src/web', 8000, 'the web workspace');
      const redraw = async () => { await until(() => { CB.rpTabs.stacks.hide(); pane.innerHTML = ''; CB.rpTabs.stacks.show(); return !!q('.pa-empty'); }, 8000, 'the empty state'); };
      const empty = () => q('.pa-empty [data-pa="breakup"]');
      const profile = wbprofile.get;
      wbprofile.get = () => ({ ...profile(), dirs: { ...(profile().dirs || {}), spaces: '' } });
      await redraw();
      check('stacks.js:369 Break Up takes the space: Break up changes on', off(empty()), ['Break up changes…', false, '']);
      wbprofile.get = profile;
      await redraw();
      check('stacks.js:369 Break Up does not take it: Break up changes stands, off, saying why', off(empty()), ['Break up changes…', true, 'Only a ticket\'s workspace (a folder of your spaces folder) can be broken up']);
      check('stacks.js:369 a click on it opens no dialog and sends nothing', [await quiet(empty()), !!dlg()], [true, false]);
      window.STACK_ANSWER = null;
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
