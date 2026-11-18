'use strict';
// overviewcases.js: the browser test of the workspace overview and the workspace groups, run in
// overview.html (run.mjs). A page left on the Grid comes back to it; the strip's Grid and Tree tabs
// come before the Dashboard's and switch the cover; the Grid's cards say what each workspace was
// asked and where it is at, waiting-on-you first, and filter; a card opens its workspace; a group
// made in its dialog gets a chip before its tabs, which collapses them; the Tree lists the groups and
// Ungrouped, folds them and takes a dragged workspace. It writes {cases: [{label, ok, got, want}],
// error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const shown = el => !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
  const barOrder = () => [...document.getElementById('wsbar').children].map(c => c.dataset.ws || c.className.split(' ')[0]);
  const strip = () => $all('#wsbar .ws-tabs > *').map(c => (c.dataset.gchip ? `chip:${c.textContent}` : `${c.dataset.ws.split('/').pop()}${c.classList.contains('ws-hidden') ? ' (hidden)' : ''}${c.classList.contains('ws-ingroup') ? ' [g]' : ''}`));
  const cards = () => $all('#overview .ov-card').map(c => c.querySelector('.ov-key').textContent);
  const card = name => $all('#overview .ov-card').find(c => c.querySelector('.ov-key').textContent === name);
  const cardText = name => { const c = card(name); return c ? [c.querySelector('.ov-ask').textContent, c.querySelector('.ov-words').textContent, (c.querySelector('.ov-lane') || {}).textContent || ''] : null; };
  const mouse = (el, type, extra = {}) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...extra }));
  const menuRows = () => $all('#menu:not(.hidden) .mi').map(m => m.textContent);
  const tree = () => $all('#overview .ov-sec').map(s => [s.querySelector('.ov-sname').textContent, s.querySelector('.ov-shead').classList.contains('shut'), [...s.querySelectorAll('.ov-row .ov-key')].map(k => k.textContent)]);
  const key = (code, extra = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, ...extra }));

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && cards().length === 4);
      check('a page left on the Grid comes back to it, the Dashboard hidden, the editor inert', [CB.ws.shown(), CB.overview.view(), shown($1('#overview')), shown($1('#dash')), $1('#topbar').inert],
        ['#grid', 'grid', true, false, true]);
      check('the Grid and Tree tabs come before the Dashboard\'s, the Grid\'s highlighted', [barOrder().slice(0, 3), $1('#wsbar .ws-view[data-ws="#grid"]').classList.contains('active')], [['#grid', '#tree', '#dashboard'], true]);
      check('a card per workspace, who waits on you first, then the busy', cards(), ['ACME-12', 'web', 'nt-tidy-docs', 'ACME-14']);
      check('a card tells the ask and where it is at', [cardText('ACME-12'), cardText('web'), cardText('ACME-14')], [
        ['Retry the export uploads', 'Waiting for you', 'In Progress'], ['Why the bundle grew', 'Your turn', ''], ['Rotate the signing keys', 'No session', $1('.ov-card[data-path$="ACME-14"] .ov-lane').textContent]]);
      check('a card tells its next step, its PRs and its tab', [card('ACME-12').querySelector('.ov-next').textContent, !!card('ACME-12').querySelector('.ov-meta'), !!card('ACME-12').querySelector('.ov-tab'), !!card('ACME-14').querySelector('.ov-tab')],
        ['Next QA on the sandbox', true, true, false]);
      check('the status chips count', $all('#overview .ov-chip').map(c => c.textContent), ['All4', 'Needs you2', 'Working1', 'Idle1']);

      const input = $1('#overview .ov-filter');
      input.value = 'signing'; input.dispatchEvent(new Event('input'));
      check('the filter takes words from the ask', cards(), ['ACME-14']);
      input.value = ''; input.dispatchEvent(new Event('input'));
      $1('#overview .ov-chip[data-filter="you"]').click();
      check('Needs you keeps who waits on you', cards(), ['ACME-12', 'web']);
      $1('#overview .ov-chip[data-filter="all"]').click();

      card('ACME-14').click();
      await until(() => S.pid === 'acme-14');
      check('a click on a card opens its workspace in a tab and hides the overview', [CB.ws.shown(), S.pid, shown($1('#overview')), $1('#topbar').inert, strip()],
        [P.a14, 'acme-14', false, false, ['ACME-12', 'ACME-14', 'web']]);

      // ---- groups
      const made = CB.ws.groups.edit(null, [P.a12, P.a14]);
      await until(() => $1('.ws-gdialog'));
      check('New Group offers a name and the first free colour', [$1('.ws-gdialog .ws-gin').value, $1('.ws-gdialog .ws-gcolor.on').dataset.gc], ['Group', 'blue']);
      $1('.ws-gdialog .ws-gin').value = 'Exports';
      $1('.ws-gdialog .ws-gcolor[data-gc="green"]').click();
      $1('.ws-gdialog .ok').click();
      const id = await made;
      check('the group is made and kept', [id, JSON.parse(localStorage.getItem('cb.ws.groups'))], ['w1', [{ id: 'w1', name: 'Exports', color: 'green', collapsed: false, paths: [P.a12, P.a14] }]]);
      check('its chip comes before its tabs, which wear its colour', strip(), ['chip:Exports', 'ACME-12 [g]', 'ACME-14 [g]', 'web']);

      mouse($1('#wsbar .ws-gchip'), 'mousedown');
      check('a click on the chip collapses the group, the tab shown staying, the chip counting', [strip(), CB.ws.groups.list()[0].collapsed], [['chip:Exports2', 'ACME-12 (hidden) [g]', 'ACME-14 [g]', 'web'], true]);
      mouse($1('#wsbar .ws-gchip'), 'mousedown');
      check('another click expands it', strip(), ['chip:Exports', 'ACME-12 [g]', 'ACME-14 [g]', 'web']);

      $1(`#wsbar .ws-tab[data-ws="${P.web}"]`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      check('a tab\'s menu offers Add to Group', menuRows().some(t => t.startsWith('Add to Group')), true);
      $all('#menu .mi').find(m => m.textContent.startsWith('Add to Group')).click();
      check('Add to Group lists New Group… and the groups', menuRows(), ['New Group…', 'Exports']);
      $all('#menu .mi').find(m => m.textContent === 'Exports').click();
      check('picking a group moves the tab into it', strip(), ['chip:Exports', 'ACME-12 [g]', 'ACME-14 [g]', 'web [g]']);
      CB.ws.groups.unassign([P.web]);
      check('Remove from Group takes it out', strip(), ['chip:Exports', 'ACME-12 [g]', 'ACME-14 [g]', 'web']);

      $1('#wsbar .ws-gchip').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      check('the chip\'s menu', menuRows().map(t => t.replace('▸', '')), ['Rename…', 'Colour', 'Collapse', 'Show in Tree', 'Close Group\'s Tabs', 'Ungroup']);
      hideMenu();

      // ---- the Tree
      mouse($1('#wsbar .ws-view[data-ws="#tree"]'), 'mousedown');
      await until(() => CB.overview.view() === 'tree');
      check('the Tree tab shows the groups, then Ungrouped', tree(), [['Exports', false, ['ACME-12', 'ACME-14']], ['Ungrouped', false, ['web', 'nt-tidy-docs']]]);
      check('a group\'s head sums up who needs you', $1('#overview .ov-sec[data-sec="w1"] .ov-sum').textContent, '1 needs you');
      $1('#overview .ov-shead[data-sec="w1"]').click();
      check('a click on a head folds it, kept for the next page', [tree()[0], JSON.parse(localStorage.getItem('cb.ws.treeShut'))], [['Exports', true, []], ['w1']]);
      $1('#overview .ov-shead[data-sec="w1"]').click();

      const dt = new DataTransfer();
      const row = $1(`#overview .ov-row[data-path="${P.nt}"]`), target = $1(`#overview .ov-row[data-path="${P.a14}"]`);
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      check('dragging a workspace onto a group\'s row puts it there, before that row', tree(), [['Exports', false, ['ACME-12', 'nt-tidy-docs', 'ACME-14']], ['Ungrouped', false, ['web']]]);
      check('the strip follows: a tabless workspace gets no tab', strip(), ['chip:Exports', 'ACME-12 [g]', 'ACME-14 [g]', 'web']);

      const dt2 = new DataTransfer();
      const r2 = $1(`#overview .ov-row[data-path="${P.nt}"]`), loose = $1('#overview .ov-sec[data-sec=""] .ov-shead');
      r2.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      loose.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      loose.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      r2.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt2 }));
      check('dragging it onto Ungrouped takes it out', tree().map(s => s[2]), [['ACME-12', 'ACME-14'], ['web', 'nt-tidy-docs']]);

      input.value = 'web'; input.dispatchEvent(new Event('input'));
      check('the filter keeps the sections with a match', tree(), [['Ungrouped', false, ['web']]]);
      input.value = ''; input.dispatchEvent(new Event('input'));

      $1('#overview [data-v="grid"]').click();
      await until(() => CB.overview.view() === 'grid');
      check('the switch in the overview\'s head goes to the Grid, its card naming the group', [CB.ws.shown(), card('ACME-12').querySelector('.ov-group').textContent], ['#grid', 'Exports']);

      key('BracketRight', { ctrlKey: true, altKey: true });
      await until(() => CB.ws.shown() === '#tree');
      key('BracketRight', { ctrlKey: true, altKey: true });
      await until(() => CB.ws.shown() === '#dashboard');
      check('Ctrl+Alt+] goes from the Grid to the Tree to the Dashboard', [CB.ws.shown(), shown($1('#overview')), shown($1('#dash')), $1('#app').classList.contains('ov-on')], ['#dashboard', false, true, false]);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
