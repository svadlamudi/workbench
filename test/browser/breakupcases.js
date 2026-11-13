'use strict';
// breakupcases.js: the browser test of Break Up Changes, run in breakup.html (run.mjs). In the ticket's
// space it is offered (the palette, the Changes view's More menu, the stack chip's menu, the Stacks
// tab's head), in a group of its stack not; its dialog lists the changed files in no piece, Suggest
// Pieces sends the mode, the number and the words and draws the pieces proposed with their groups,
// branches and bases; files move by selection and the mode changes the bases; Create sends the pieces
// and closes. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const dlg = () => document.querySelector('.modal.bk-dialog');
  const q = s => dlg() && dlg().querySelector(s);
  const qa = s => (dlg() ? [...dlg().querySelectorAll(s)] : []);
  const buckets = () => qa('.bk-bucket').map(b => [b.dataset.to, [...b.querySelectorAll('.bk-file')].map(f => f.dataset.path)]);
  const menuRows = () => [...document.querySelectorAll('#menu:not(.hidden) .mi')].map(m => m.textContent);
  addEventListener('DOMContentLoaded', async () => {
    try {
      const { SPACE, ROOT } = STACK;
      await until(() => READY && S.pid === 'acme-12' && wbprofile.isLoaded() && (wbprofile.get().dirs || {}).spaces === '/home/me/ws');
      check('offered in the ticket\'s space', [CB.breakup.offered(), CB.breakup.takes(SPACE), CB.breakup.takes(ROOT + '/G2')], [true, true, false]);
      document.querySelector(`#wsbar .ws-tab[data-ws="${SPACE}"] .ws-stack`).click();
      check('the stack chip\'s menu offers it', menuRows().includes('Break Up Changes…'), true);
      hideMenu();
      await CB.ws.setStack('G2');
      check('not offered while a group shows', CB.breakup.offered(), false);
      await CB.ws.setStack('');

      CB.breakup.open();
      await until(() => q('.bk-buckets'));
      check('the dialog asked for the space\'s changes', CALLS.filter(c => c.startsWith('GET /api/stacks/breakup')), ['GET /api/stacks/breakup?ws=' + encodeURIComponent(SPACE)]);
      check('its head sums the changes up', [q('.bk-key').textContent, q('.bk-sum').textContent], ['ACME-12', '5 files in api, web · +85 −36 · against origin/main']);
      check('every file starts in no piece; Create waits for a piece', [buckets(), q('.ok').disabled], [[['-1', BREAKUP.changes.files.map(f => f.path)]], true]);
      check('Stacked is picked first', q('.dn-mode [aria-checked="true"]').dataset.mode, 'stacked');

      q('.bk-words').value = 'cache first';
      q('.bk-words').dispatchEvent(new Event('input', { bubbles: true }));
      q('.bk-count').value = '2';
      q('.bk-count').dispatchEvent(new Event('change', { bubbles: true }));
      q('.bk-propose').click();
      await until(() => qa('.bk-bucket').length === 3);
      check('Suggest Pieces sends the space, the mode, the number and the words', BREAKUP.calls[0], ['/api/stacks/breakup/propose', { ws: SPACE, mode: 'stacked', count: 2, instructions: 'cache first' }]);
      check('the pieces proposed show, store.go left out', buckets(), [['-1', ['api/store.go']], ['0', ['api/cache.go', 'api/cache_test.go']], ['1', ['web/ui.js', 'web/old.js']]]);
      check('each with its group, branch, bases and why', qa('.bk-bucket[data-to="0"], .bk-bucket[data-to="1"]').map(b => [b.querySelector('.bk-id').textContent, b.querySelector('.bk-branch').textContent,
        [...b.querySelectorAll('.bk-on')].map(x => x.textContent), b.querySelector('.bk-why').textContent]),
        [['G11', 'me/ACME-12-add-the-token-cache', ['api ← origin/main'], 'The cache and its tests.'], ['G12', 'me/ACME-12-use-the-cache-in-the-ui', ['web ← origin/main'], 'The UI.']]);
      check('the note shows', q('.bk-note').textContent, 'Cache first, then the UI.');

      q('.bk-file[data-path="api/store.go"]').click();
      check('a click selects a file', [q('.bk-selcount').textContent, q('.bk-file[data-path="api/store.go"]').classList.contains('sel')], ['1 selected', true]);
      const to = q('.bk-moveto');
      to.value = '1';
      to.dispatchEvent(new Event('change', { bubbles: true }));
      check('Move to puts it in the piece', buckets()[2], ['1', ['api/store.go', 'web/ui.js', 'web/old.js']]);
      check('stacked: the second piece\'s api starts on the first', [...qa('.bk-bucket[data-to="1"] .bk-on')].map(x => x.textContent), ['api ← G11', 'web ← origin/main']);
      q('.dn-mode [data-mode="separate"]').click();
      check('separate: every repo starts on its base', [...qa('.bk-bucket[data-to="1"] .bk-on')].map(x => x.textContent), ['api ← origin/main', 'web ← origin/main']);
      const title = q('.bk-bucket[data-to="1"] .bk-title');
      title.value = 'Wire the UI';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      check('a title typed renames its branch', q('.bk-bucket[data-to="1"] .bk-branch').textContent, 'me/ACME-12-wire-the-ui');
      check('the footer says what will happen', [q('.bk-plan').textContent, q('.ok').textContent, q('.ok').disabled],
        ['Makes G11–G12 in ACME-12-stack, 2 pieces each branched off its repo\'s base on its own, one commit each. The workspace itself stays as it is.', 'Create 2 Pieces', false]);

      q('.ok').click();
      await until(() => !dlg());
      check('Create sends the pieces and closes', BREAKUP.calls[1], ['/api/stacks/breakup', { ws: SPACE, mode: 'separate', pieces: [
        { title: 'Add the token cache', files: ['api/cache.go', 'api/cache_test.go'] }, { title: 'Wire the UI', files: ['api/store.go', 'web/ui.js', 'web/old.js'] }] }]);

      const cmd = CB.palette.commands().find(c => c.id === 'stack.breakup');
      check('the palette offers it beside the editor, not on the Board', [!!cmd && cmd.when({ place: 'editor' }), !!cmd && cmd.when({ place: 'board' })], [true, false]);
      document.querySelector('#viewChanges [data-act="more"]').click();
      check('the Changes view\'s More menu offers it', menuRows().some(t => t.includes('Break Up Changes…')), true);
      hideMenu();
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
