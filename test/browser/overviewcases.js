'use strict';
// overviewcases.js: the browser test of the ways to navigate the workspaces and the workspace groups,
// run in overview.html (run.mjs). The Tree is the default; then Tabs: no Workspaces button nor side pane; a
// group made in its dialog gets a chip before its tabs, which collapses them. Settings (from the +
// menu) picks one way at a time. The Grid: the strip holds the Workspaces button and the current
// tab alone; the button shows the cards over the window, the rest inert, waiting-on-you first,
// filtered; Esc, ✕ and a click beside them hide them, a card opens its workspace. The Tree: the side
// pane in place of the strip, its Dashboard row, its groups that fold, take a dragged workspace and
// drag into order,
// its sections by Jira epic, a sub-task under its story, its fold button and its resizable edge.
// Ctrl+Alt+[ ] step through what each shows. It writes {cases: [{label, ok, got, want}], error}
// into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const shown = el => !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
  const strip = () => $all('#wsbar .ws-tabs > *').map(c => (c.dataset.gchip ? `chip:${c.textContent}` : `${c.dataset.ws.split('/').pop()}${c.classList.contains('ws-hidden') ? ' (hidden)' : ''}${c.classList.contains('ws-ingroup') ? ' [g]' : ''}`));
  const cards = () => $all('#overview .ov-card').map(c => c.querySelector('.ov-key').textContent);
  const card = name => $all('#overview .ov-card').find(c => c.querySelector('.ov-key').textContent === name);
  const cardText = name => { const c = card(name); return c ? [c.querySelector('.ov-ask').textContent, c.querySelector('.ov-words').textContent, (c.querySelector('.ov-lane') || {}).textContent || ''] : null; };
  const mouse = (el, type, extra = {}) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...extra }));
  const menuRows = () => $all('#menu:not(.hidden) .mi').map(m => m.textContent);
  const tree = () => $all('#wsnav .wn-sec').map(s => [s.querySelector('.wn-sname').textContent, s.querySelector('.wn-shead').classList.contains('shut'), [...s.querySelectorAll('.wn-row .wn-name')].map(k => k.textContent)]);
  const row = path => $1(`#wsnav .wn-row[data-path="${path}"]`);
  const key = (code, extra = {}, target = document) => target.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, ...extra }));
  const esc = (target = document.activeElement || document) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  const dragTo = (from, to, at = {}) => {
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }));
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');

      // ---- the Tree by default, then Tabs
      check('the Tree by default: the side pane, no strip', [CB.ws.nav(), $1('#app').classList.contains('nav-tree'), shown($1('#wsnav')), shown($1('#wsbar')), localStorage.getItem('cb.ws.nav')],
        ['tree', true, true, false, null]);
      CB.ws.setNav('tabs');
      check('Tabs: the strip\'s tabs, no Workspaces button, no side pane', [CB.ws.nav(), $1('#app').classList.contains('nav-tabs'), shown($1('#wsbar .ws-grid')), shown($1('#wsnav')), strip()],
        ['tabs', true, false, false, ['ACME-12', 'web', 'nt-tidy-docs', 'ACME-14']]);
      check('the strip leads with the Dashboard and ends with Settings', [...$1('#wsbar').children].filter(shown).map(c => c.className.split(' ').filter(x => x.startsWith('ws-') && x !== 'ws-tab')[0]).filter(c => c !== 'ws-pal'),
        ['ws-dash', 'ws-tabs', 'ws-add', 'ws-gear']);

      const made = CB.ws.groups.edit(null, [P.a12, P.web]);
      await until(() => $1('.ws-gdialog'));
      check('New Group offers a name and the first free colour', [$1('.ws-gdialog .ws-gin').value, $1('.ws-gdialog .ws-gcolor.on').dataset.gc], ['Group', 'blue']);
      $1('.ws-gdialog .ws-gin').value = 'Exports';
      $1('.ws-gdialog .ws-gcolor[data-gc="green"]').click();
      $1('.ws-gdialog .ok').click();
      const id = await made;
      check('the group is made and kept', [id, JSON.parse(localStorage.getItem('cb.ws.groups'))], ['w1', [{ id: 'w1', name: 'Exports', color: 'green', collapsed: false, paths: [P.a12, P.web] }]]);
      check('its chip comes before its tabs, which wear its colour', strip(), ['chip:Exports', 'ACME-12 [g]', 'web [g]', 'nt-tidy-docs', 'ACME-14']);
      mouse($1('#wsbar .ws-gchip'), 'mousedown');
      check('a click on the chip collapses the group, the tab shown staying, the chip counting', [strip(), CB.ws.groups.list()[0].collapsed], [['chip:Exports2', 'ACME-12 [g]', 'web (hidden) [g]', 'nt-tidy-docs', 'ACME-14'], true]);
      mouse($1('#wsbar .ws-gchip'), 'mousedown');
      $1('#wsbar .ws-gchip').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      check('the chip\'s menu', menuRows().map(t => t.replace('▸', '')), ['Rename…', 'Colour', 'Collapse', 'Close Group\'s Tabs', 'Ungroup', 'Group Tabs by Epic']);
      hideMenu();
      CB.ws.groups.unassign([P.web]);
      check('Remove from Group takes a tab out', strip(), ['chip:Exports', 'ACME-12 [g]', 'web', 'nt-tidy-docs', 'ACME-14']);

      // ---- Settings, from the + menu
      $1('#wsbar .ws-add').click();
      check('the + menu ends with Settings…', menuRows().slice(-1), ['Settings…']);
      $all('#menu .mi').find(m => m.textContent === 'Settings…').click();
      await until(() => $1('.st-dialog'));
      const navs = () => $all('.st-dialog .st-nav').map(b => `${b.dataset.nav}${b.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`);
      check('Settings offers Tabs, Tree and Grid, one picked, and the themes', [navs(), $all('.st-dialog .st-theme').length > 1, document.activeElement.dataset.nav], [['tree', 'tabs ✓', 'grid'], true, 'tabs']);
      $1('.st-dialog .st-nav[data-nav="grid"]').click();
      check('picking Grid takes effect at once and is kept, the dialog staying', [CB.ws.nav(), $1('#app').classList.contains('nav-grid'), localStorage.getItem('cb.ws.nav'), navs(), !!$1('.st-dialog')],
        ['grid', true, '"grid"', ['tree', 'tabs', 'grid ✓'], true]);
      esc($1('.st-dialog'));
      check('Esc closes Settings', [!!$1('.st-dialog'), shown($1('#modalBack'))], [false, false]);

      // ---- the Grid
      await until(() => !$1('#wsbar .ws-gbadge').classList.contains('hidden'));
      check('the Grid\'s strip: the Workspaces button, counting who needs you, and the current tab alone', [shown($1('#wsbar .ws-grid')), $1('#wsbar .ws-gbadge').textContent, strip(), shown($1('#wsnav'))],
        [true, '2', ['ACME-12'], false]);
      $1('#wsbar .ws-grid').click();
      await until(() => cards().length === 4);
      check('the button shows the Grid over the window, the rest inert, the filter focused', [CB.overview.view(), shown($1('#overview')), getComputedStyle($1('#overview')).position, $1('#wsbar').inert, $1('#topbar').inert, document.activeElement === $1('#overview .ov-filter'), $1('#wsbar .ws-grid').classList.contains('active')],
        ['grid', true, 'fixed', true, true, true, true]);
      check('a card per workspace, who waits on you first, then the busy', cards(), ['ACME-12', 'web', 'nt-tidy-docs', 'ACME-14']);
      check('a card tells the ask and where it is at', [cardText('ACME-12'), cardText('web'), cardText('ACME-14')], [
        ['Retry the export uploads', 'Waiting for you', 'In Progress'], ['Why the bundle grew', 'Your turn', ''], ['Rotate the signing keys', 'No session', $1('.ov-card[data-path$="ACME-14"] .ov-lane').textContent]]);
      check('the current workspace\'s card says so; a card tells its next step, PRs and group', [card('ACME-12').classList.contains('current'), card('web').classList.contains('current'), card('ACME-12').querySelector('.ov-next').textContent, !!card('ACME-12').querySelector('.ov-meta'), card('ACME-12').querySelector('.ov-group').textContent],
        [true, false, 'Next QA on the sandbox', true, 'Exports']);
      check('the status chips count', $all('#overview .ov-chip').map(c => c.textContent), ['All4', 'Needs you2', 'Working1', 'Idle1']);
      const input = $1('#overview .ov-filter');
      input.value = 'signing'; input.dispatchEvent(new Event('input'));
      check('the filter takes words from the ask', cards(), ['ACME-14']);
      esc(input);
      check('Esc clears the filter first, the Grid staying', [input.value, cards().length, CB.overview.view()], ['', 4, 'grid']);
      $1('#overview .ov-chip[data-filter="you"]').click();
      check('Needs you keeps who waits on you', cards(), ['ACME-12', 'web']);
      $1('#overview .ov-chip[data-filter="all"]').click();
      esc(input);
      check('Esc then hides the Grid and gives back the window', [CB.overview.view(), shown($1('#overview')), $1('#wsbar').inert, $1('#topbar').inert, $1('#wsbar .ws-grid').classList.contains('active')], [null, false, false, false, false]);

      key('KeyW', { ctrlKey: true, altKey: true });
      check('Ctrl+Alt+W shows it again', CB.overview.view(), 'grid');
      $1('#overview .ov-close').click();
      check('✕ hides it', CB.overview.view(), null);
      CB.overview.show();
      mouse($1('#overview'), 'mousedown');
      check('a click beside the sheet hides it', CB.overview.view(), null);
      CB.overview.show();
      await until(() => cards().length === 4);
      card('ACME-14').click();
      await until(() => S.pid === 'acme-14');
      check('a click on a card opens its workspace and hides the Grid, the strip showing its tab alone', [CB.ws.shown(), S.pid, CB.overview.view(), $1('#topbar').inert, strip()],
        [P.a14, 'acme-14', null, false, ['ACME-14']]);
      key('BracketRight', { ctrlKey: true, altKey: true });
      await until(() => CB.ws.shown() === '#dashboard');
      key('BracketRight', { ctrlKey: true, altKey: true });
      await until(() => S.pid === 'acme-12');
      check('Ctrl+Alt+] steps through the Dashboard, then the cards in the Grid\'s order', [CB.ws.shown(), strip()], [P.a12, ['ACME-12']]);

      // ---- closing from the Grid: ✕, middle-click, Delete; the sessions run on, + › Open Workspace brings it back
      const tabsNow = () => CB.ws.list().map(t => t.path.split('/').pop());
      CB.overview.show();
      await until(() => cards().length === 4);
      check('a card has a ✕ that closes it', [!!card('ACME-14').querySelector('.ov-cclose'), card('ACME-14').querySelector('.ov-cclose').title], [true, 'Close (middle-click): its sessions keep running']);
      card('ACME-14').querySelector('.ov-cclose').click();
      check('its ✕ closes the workspace, as its tab would, the Grid staying', [cards(), tabsNow(), CB.overview.view(), CB.ws.shown()], [['ACME-12', 'web', 'nt-tidy-docs'], ['ACME-12', 'web', 'nt-tidy-docs'], 'grid', P.a12]);
      card('nt-tidy-docs').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
      check('a middle-click closes one too', cards(), ['ACME-12', 'web']);
      card('ACME-12').focus();
      key('Delete', { key: 'Delete' }, card('ACME-12'));
      await until(() => S.pid === 'web');
      check('Delete closes the focused card, the current one too: its neighbour shows below the Grid, which stays, the keyboard on the next card', [cards(), CB.overview.view(), CB.ws.shown(), document.activeElement === card('web')],
        [['web'], 'grid', P.web, true]);
      CB.overview.hide();
      $1('#wsbar .ws-add').click();
      $all('#menu .mi').find(m => m.textContent.startsWith('Open Workspace')).click();
      check('Open Workspace lists the closed ones', $all('#menu:not(.hidden) .mi .pbadge').map(b => b.nextElementSibling.textContent), ['ACME-12', 'ACME-14', 'nt-tidy-docs']);
      hideMenu();
      CB.ws.open(P.a12, { activate: false }); CB.ws.open(P.nt, { activate: false }); CB.ws.open(P.a14, { activate: false });
      await until(() => CB.ws.list().length === 4);
      CB.ws.open(P.a12);
      await until(() => S.pid === 'acme-12');

      // ---- the Tree
      CB.ws.setNav('tree');
      await until(() => tree().length === 2);
      check('the Tree: the side pane in place of the strip', [shown($1('#wsnav')), shown($1('#wsbar')), $1('#wsbar').offsetHeight, $1('#wsnav').offsetWidth, $1('#wsnav').getBoundingClientRect().top, $1('#topbar').getBoundingClientRect().left === $1('#wsnav').getBoundingClientRect().right],
        [true, false, 0, 280, 0, true]);
      const drawn = el => !!el && el.getClientRects().length > 0;
      const logos = () => [drawn($1('#topbar .logo')), drawn($1('#wsnav .wn-head .logo')), drawn($1('#wsnav .wn-rail .logo'))];
      check('the logo moves from the top bar to the Tree\'s head', logos(), [false, true, false]);
      check('it lists the groups, then Ungrouped; the current workspace\'s row lit', [tree(), row(P.a12).classList.contains('active'), $1('#wsnav .wn-dash').classList.contains('active')],
        [[['Exports', false, ['ACME-12']], ['Ungrouped', false, ['web', 'nt-tidy-docs', 'ACME-14']]], true, false]);
      check('a row tells its state and its ask', [row(P.a12).querySelector('.wn-you').textContent, row(P.a12).querySelector('.wn-ask').textContent, !!row(P.a14).querySelector('.wn-you')], ['Needs you', 'Retry the export uploads', false]);
      check('a group\'s head counts who needs you', $1('#wsnav .wn-shead[data-sec="w1"] .wn-sneed').textContent, '1');
      row(P.web).click();
      await until(() => S.pid === 'web');
      check('a click on a row opens its workspace', [CB.ws.shown(), row(P.web).classList.contains('active'), row(P.a12).classList.contains('active')], [P.web, true, false]);
      $1('#wsnav .wn-dash').click();
      await until(() => CB.ws.shown() === '#dashboard');
      check('the Dashboard row shows the Dashboard beside the pane', [$1('#wsnav .wn-dash').classList.contains('active'), shown($1('#dash')), row(P.web).classList.contains('here'), Math.round($1('#dash').getBoundingClientRect().left) === $1('#wsnav').offsetWidth],
        [true, true, true, true]);

      $1('#wsnav .wn-shead[data-sec="w1"]').click();
      check('a click on a head folds it, kept for the next page', [tree()[0], JSON.parse(localStorage.getItem('cb.ws.treeShut'))], [['Exports', true, []], ['w1']]);
      $1('#wsnav .wn-shead[data-sec="w1"]').click();
      dragTo(row(P.nt), row(P.a12));
      check('dragging a workspace onto a group\'s row puts it there, before that row', tree(), [['Exports', false, ['nt-tidy-docs', 'ACME-12']], ['Ungrouped', false, ['web', 'ACME-14']]]);
      dragTo(row(P.nt), $1('#wsnav .wn-sec[data-sec=""] .wn-shead'));
      check('dragging it onto Ungrouped takes it out', tree().map(s => s[2]), [['ACME-12'], ['web', 'nt-tidy-docs', 'ACME-14']]);
      const filter = $1('#wsnav .wn-filter');
      filter.value = 'signing'; filter.dispatchEvent(new Event('input'));
      check('the filter keeps the sections with a match', tree(), [['Ungrouped', false, ['ACME-14']]]);
      filter.value = ''; filter.dispatchEvent(new Event('input'));

      // ---- the Tree by epic
      const byBtn = $1('#wsnav .wn-by'), newGroupShown = () => shown($1('#wsnav .wn-head [data-act="new-group"]'));
      check('the Group by switch says the Tree is by groups', [byBtn.textContent, newGroupShown()], ['Groups ▾', true]);
      byBtn.click();
      check('it offers your groups or Jira\'s epics', menuRows(), ['✓My groupsDrag workspaces into them', 'EpicFrom Jira, sub-tasks under their story']);
      $all('#menu .mi').find(m => m.textContent.startsWith('Epic')).click();
      check('by epic: a section per epic, then Other; kept for the next page; no New Group', [tree(), byBtn.textContent, localStorage.getItem('cb.ws.groupBy'), newGroupShown()],
        [[['ACME-1', false, ['ACME-12', 'ACME-14']], ['Other', false, ['web', 'nt-tidy-docs']]], 'Epics ▾', '"epic"', false]);
      const eh = $1('#wsnav .wn-shead[data-sec="e:ACME-1"]');
      check('an epic\'s head: its tint, key, summary, count, who needs you and its children done', [!!eh.querySelector('.wn-swatch'), eh.querySelector('.wn-stitle').textContent, eh.querySelector('.wn-scount').textContent, eh.querySelector('.wn-sneed').textContent, eh.querySelector('.wn-sprog').textContent, /^#/.test(eh.parentNode.style.getPropertyValue('--gc').trim())],
        [true, 'Data portability', '2', '1', '2/5', true]);
      const prow = $1('#wsnav .wn-prow');
      check('a sub-task sits indented under a head of its story, which has no workspace', [$all('#wsnav .wn-sec[data-sec="e:ACME-1"] .wn-rows > *').map(n => n.dataset.path ? n.dataset.path.split('/').pop() + (n.classList.contains('sub') ? ' (sub)' : '') : '^' + n.dataset.key), prow.textContent],
        [['ACME-12', '^ACME-13', 'ACME-14 (sub)'], 'ACME-13Key management']);
      check('by epic the rows do not drag', [row(P.a12).getAttribute('draggable')], ['false']);
      dragTo(row(P.nt), row(P.a12));
      check('a drag moves nothing', [tree().map(s => s[2]), CB.ws.groups.list()[0].paths], [[['ACME-12', 'ACME-14'], ['web', 'nt-tidy-docs']], [P.a12]]);
      check('Ctrl+Alt+[ ] follow the epics\' order', CB.wsTree.order(), [P.a12, P.a14, P.web, P.nt]);
      $1('#wsnav .wn-shead[data-sec="e:ACME-1"] .wn-smore').click();
      check('an epic\'s menu: Details, Open in Jira, Close All', menuRows(), ['Details…', 'Open in Jira', 'Close All']);
      hideMenu();
      filter.value = 'portability'; filter.dispatchEvent(new Event('input'));
      check('the filter finds a workspace by its epic', tree(), [['ACME-1', false, ['ACME-12', 'ACME-14']]]);
      filter.value = ''; filter.dispatchEvent(new Event('input'));
      $1('#wsnav .wn-shead[data-sec="e:ACME-1"]').click();
      check('an epic\'s section folds, kept beside the groups\' folds', [tree()[0], JSON.parse(localStorage.getItem('cb.ws.treeShut'))], [['ACME-1', true, []], ['e:ACME-1']]);
      $1('#wsnav .wn-shead[data-sec="e:ACME-1"]').click();
      byBtn.click();
      $all('#menu .mi').find(m => m.textContent.startsWith('My groups')).click();
      check('back to My groups: the groups again, and New Group', [tree().map(s => s[0]), newGroupShown(), localStorage.getItem('cb.ws.groupBy')], [['Exports', 'Ungrouped'], true, '"groups"']);

      const grip = $1('#wsnav .wn-resize'), x0 = grip.getBoundingClientRect().left + 3;
      mouse(grip, 'mousedown', { clientX: x0 });
      dispatchEvent(new MouseEvent('mousemove', { clientX: x0 + 100 }));
      dispatchEvent(new MouseEvent('mouseup', { clientX: x0 + 100 }));
      check('dragging its edge resizes it, kept for the next page', [$1('#wsnav').offsetWidth, JSON.parse(localStorage.getItem('cb.ws.navW'))], [380, 380]);
      grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      check('a double-click on the edge gives back its width', $1('#wsnav').offsetWidth, 280);
      $1('#wsnav .wn-head [data-act="fold"]').click();
      check('its fold button folds it to a rail, kept for the next page', [$1('#wsnav').classList.contains('folded'), $1('#wsnav').offsetWidth, shown($1('#wsnav .wn-rail')), shown($1('#wsnav .wn-pane')), localStorage.getItem('cb.ws.navShut'), $1('#wsnav .wn-rneeds').textContent],
        [true, 40, true, false, 'true', '2']);
      check('folded, the logo heads the rail', [logos(), $1('#wsnav .wn-rail').firstElementChild.classList.contains('logo')], [[false, false, true], true]);
      key('KeyW', { ctrlKey: true, altKey: true });
      check('Ctrl+Alt+W unfolds it, the filter focused', [$1('#wsnav').classList.contains('folded'), $1('#wsnav').offsetWidth, document.activeElement === filter], [false, 280, true]);

      row(P.web).click();
      await until(() => S.pid === 'web');
      key('BracketRight', { ctrlKey: true, altKey: true });
      await until(() => S.pid === 'acme-14' || S.pid === 'nt-tidy-docs');
      check('Ctrl+Alt+] steps through the Tree\'s rows', CB.ws.shown(), P.nt);

      // ---- closing from the Tree
      row(P.web).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      check('a row has a ✕ in place of its age', [!!row(P.web).querySelector('.wn-close'), getComputedStyle(row(P.nt).querySelector('.wn-close')).display, getComputedStyle(row(P.nt).querySelector('.wn-ago')).visibility], [true, 'grid', 'hidden']);
      row(P.web).querySelector('.wn-close').click();
      check('its ✕ closes the workspace, the row going', [tree().map(s => s[2]), CB.ws.list().some(t => t.path === P.web), CB.ws.shown()], [[['ACME-12'], ['nt-tidy-docs', 'ACME-14']], false, P.nt]);
      row(P.a14).dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
      check('a middle-click closes one too', tree().map(s => s[2]), [['ACME-12'], ['nt-tidy-docs']]);
      row(P.a12).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      check('a row\'s menu ends with Close', menuRows().slice(-1), ['CloseMiddle-click']);
      $all('#menu .mi').find(m => m.textContent.startsWith('Close')).click();
      check('Close closes it; its group says how many it closed', [tree().map(s => s[2]), $1('#wsnav .wn-sec[data-sec="w1"] .wn-erow').textContent], [[[], ['nt-tidy-docs']], '1 closed: ⋯ › Open All']);
      $1('#wsnav .wn-sec[data-sec="w1"] .wn-smore').click();
      check('the group\'s menu opens and closes all of it', menuRows(), ['Rename…', 'Colour▸', 'Open All', 'Close All', 'Delete Group']);
      $all('#menu .mi').find(m => m.textContent === 'Open All').click();
      await until(() => S.pid === 'acme-12');
      check('Open All brings the group\'s workspaces back', tree().map(s => s[2]), [['ACME-12'], ['nt-tidy-docs']]);
      CB.ws.open(P.web, { activate: false }); CB.ws.open(P.a14, { activate: false });
      await until(() => tree()[1][2].length === 3);

      // ---- reordering the groups
      const made2 = CB.ws.groups.edit(null, [P.nt]);
      await until(() => $1('.ws-gdialog'));
      $1('.ws-gdialog .ws-gin').value = 'Docs';
      $1('.ws-gdialog .ok').click();
      const id2 = await made2;
      const head = gid => $1(`#wsnav .wn-shead[data-sec="${gid}"]`), names = () => tree().map(s => s[0]);
      check('a new group goes after the others, before Ungrouped', names(), ['Exports', 'Docs', 'Ungrouped']);
      check('a group\'s head drags, Ungrouped\'s does not', [head(id2).getAttribute('draggable'), head('').getAttribute('draggable')], ['true', null]);
      dragTo(head(id2), head('w1'));
      check('dropping a group\'s head on the top half of another\'s puts it before, kept', [names(), CB.ws.groups.list().map(g => g.id)], [['Docs', 'Exports', 'Ungrouped'], [id2, 'w1']]);
      dragTo(head(id2), head(''));
      check('dropping it on Ungrouped puts it last of the groups', names(), ['Exports', 'Docs', 'Ungrouped']);
      const r2 = head(id2).getBoundingClientRect();
      dragTo(head('w1'), head(id2), { clientY: r2.bottom - 2 });
      check('dropping on the bottom half of a head puts it after', names(), ['Docs', 'Exports', 'Ungrouped']);
      const w1row = $1('#wsnav .wn-sec[data-sec="w1"] .wn-row'), rr = w1row.getBoundingClientRect();
      dragTo(head(id2), w1row, { clientY: rr.top + rr.height / 2 });
      check('dropping on a group\'s rows puts it after the group; no row moves', [names(), tree()[0][2], tree()[1][2]], [['Exports', 'Docs', 'Ungrouped'], ['ACME-12'], ['nt-tidy-docs']]);
      head(id2).focus();
      key('ArrowUp', { altKey: true }, head(id2));
      check('Alt+Up moves a group up, the keyboard staying on its head', [names(), document.activeElement === head(id2)], [['Docs', 'Exports', 'Ungrouped'], true]);
      key('ArrowUp', { altKey: true }, head(id2));
      check('Alt+Up at the top moves nothing', names(), ['Docs', 'Exports', 'Ungrouped']);
      head(id2).querySelector('.wn-smore').click();
      check('the top group\'s menu offers Move Down, not Move Up', menuRows().filter(t => t.startsWith('Move')), ['Move DownAlt+↓']);
      $all('#menu .mi').find(m => m.textContent.startsWith('Move Down')).click();
      check('Move Down moves it down', names(), ['Exports', 'Docs', 'Ungrouped']);
      CB.ws.groups.remove(id2);
      await until(() => tree().length === 2);

      $1('#wsnav .wn-head [data-act="settings"]').click();
      await until(() => $1('.st-dialog'));
      $1('.st-dialog .st-nav[data-nav="tabs"]').click();
      $1('.st-dialog .st-done').click();
      check('Settings back to Tabs: the strip again, the pane gone, the workspaces open in the Tree have tabs', [CB.ws.nav(), shown($1('#wsnav')), shown($1('#wsbar')), strip(), !!$1('.st-dialog')],
        ['tabs', false, true, ['nt-tidy-docs', 'chip:Exports', 'ACME-12 [g]', 'ACME-14', 'web'], false]);
      check('back to Tabs, the logo is the top bar\'s again', logos(), [true, false, false]);

      // ---- grouped by epic: Settings, the strip and the Grid
      $1('#wsbar .ws-gear').click();
      await until(() => $1('.st-dialog'));
      const bys = () => $all('.st-dialog .st-by').map(b => `${b.dataset.by}${b.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`);
      check('Settings offers grouping by your groups or by epic', bys(), ['groups ✓', 'epic']);
      $1('.st-dialog .st-by[data-by="epic"]').click();
      check('picking Epic groups the strip by epic at once, kept for the next page', [CB.ws.groupBy(), localStorage.getItem('cb.ws.groupBy'), bys(), strip()],
        ['epic', '"epic"', ['groups', 'epic ✓'], ['nt-tidy-docs', 'chip:ACME-1', 'ACME-12 [g]', 'ACME-14 [g]', 'web']]);
      $1('.st-dialog .st-done').click();
      const echip = () => $1('#wsbar .ws-gchip[data-gchip="e:ACME-1"]');
      check('an epic\'s chip wears its tint and tells its summary', [/^#/.test(echip().style.getPropertyValue('--gc').trim()), echip().title.split('\n')[0]], [true, 'Epic ACME-1: Data portability: 2 tabs, sessions waiting, 2 of 5 children done']);
      echip().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      check('a click on it collapses its tabs, kept for the next page', [echip().classList.contains('shut'), localStorage.getItem('cb.ws.epicShut'), $all('#wsbar .ws-tab.ws-hidden').length > 0], [true, '["e:ACME-1"]', true]);
      echip().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      echip().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      check('its menu: Details, Open in Jira, Collapse, Close, and back to your groups', menuRows(), ['Details…', 'Open in Jira', 'Collapse', 'Close Epic\'s Tabs', 'Group Tabs by My Groups']);
      hideMenu();

      CB.ws.setNav('grid');
      CB.overview.show();
      await until(() => $all('#overview .ov-card').length === 4);
      const gsecs = () => $all('#overview .ov-sec').map(s => [s.querySelector('.ov-skey, .ov-sname').textContent, [...s.querySelectorAll('.ov-key')].map(k => k.textContent)]);
      check('the Grid by epic: a section per epic, then Other', [gsecs(), $1('#overview .ov-by').textContent], [[['ACME-1', ['ACME-12', 'ACME-14']], ['Other', ['web', 'nt-tidy-docs']]], 'Epics ▾']);
      check('an epic\'s head: its summary, who needs you, its children done; a sub-task\'s card names its story',
        [$1('#overview .ov-stitle').textContent, $1('#overview .ov-sneed').textContent, !!$1('#overview .ov-sprog'), card('ACME-14').querySelector('.ov-parent').textContent, !!card('ACME-12').querySelector('.ov-parent')],
        ['Data portability', '1 needs you', true, '↳ ACME-13 Key management', false]);
      check('Ctrl+Alt+[ ] follow the Grid\'s sections', CB.overview.order(), [P.a12, P.a14, P.web, P.nt]);
      card('ACME-12').focus();
      key('ArrowDown', {}, card('ACME-12'));
      check('Down goes to the next section\'s row', document.activeElement.dataset.path, P.web);
      key('ArrowUp', {}, document.activeElement);
      check('Up comes back', document.activeElement.dataset.path, P.a12);
      $1('#overview .ov-by').click();
      $all('#menu .mi').find(m => m.textContent.startsWith('My groups')).click();
      await until(() => gsecs()[0] && gsecs()[0][0] === 'Exports');
      check('by your groups the Grid has a section per group, then Ungrouped', [gsecs(), CB.ws.groupBy()], [[['Exports', ['ACME-12']], ['Ungrouped', ['web', 'nt-tidy-docs', 'ACME-14']]], 'groups']);
      CB.overview.hide();
      CB.ws.setNav('tabs');
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
