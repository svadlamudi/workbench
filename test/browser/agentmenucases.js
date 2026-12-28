'use strict';
// agentmenucases.js: the browser test of the Message agent ▾ menu (its short list, the consequence
// under each item, Model and Permissions with the current choice and a restart, Side chat, Send
// selection disabled with no selection, why its second line, w127c), of Codex set-up (Set up Codex… → Settings › Agents: found or not,
// Install in a terminal, binary and model) and of Open beside's close (✕, Esc, ⌘W: the bottom slot
// back as it was). It runs in agentmenu.html on crewstub.js + agentmenustub.js and writes
// {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const shown = s => { const el = typeof s === 'string' ? $1(s) : s; return !!el && !el.classList.contains('hidden') && el.getClientRects().length > 0; };
  const posted = path => POSTS.filter(p => p.path === path).map(p => p.body);
  const level = () => $all('.cb-menu').pop() || document.createElement('div');
  const rows = () => [...level().querySelectorAll('.mi')].map(d => ({ label: (d.querySelector('.cb-mlabel') || d).textContent.trim(), desc: (d.querySelector('.cb-mdesc') || {}).textContent || '', hint: (d.querySelector('.cb-mhint, .cb-mkbd') || {}).textContent || '', checked: (d.querySelector('.cb-mcheck') || {}).textContent === '✓', more: !!d.querySelector('.cb-marrow'), el: d }));
  const row = label => rows().find(r => r.label === label);
  const openMenu = async () => { $1('#wshead [data-wh="agent"]').click(); await until(() => shown('.cb-menu')); };
  const closeMenu = () => CB.menu.close();
  const ids = items => items.filter(i => i !== 'sep').map(i => i.id);
  const key = (el, k, over = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: over.code || k, bubbles: true, cancelable: true, ...over }));
  const layout = () => ({ visible: CB.panes.visible('bottom'), pane: CB.panes.active('bottom'), max: CB.panes.maximized('bottom'), right: CB.panes.active('right'), bottomH: Math.round(($1('#bpanel') || document.body).getBoundingClientRect().height) });

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = CREW;
      await waitFor(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await waitFor(() => CB.inventory.get(P.a12) && shown('#wshead') && CB.codex.status());
      LAUNCH['ACME-12'] = { name: 'ACME-12', model: 'opus', permissionMode: 'auto', fixed: false };
      $1('#wshead [data-wh="agent"]').dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
      // the header's menu shows a row's hint beside its label (aside): the model asked for has come
      await waitFor(() => CB.shell.menus.items('agent', P.a12).some(i => i.id === 'agent.model' && i.aside === 'Opus'));

      // ---- the menu
      await openMenu();
      check('the menu is short: nine rows while the agent works, Codex not installed, Send selection drawn with no selection (w127c)',
        rows().map(r => r.label), ['Message agent…', 'Send selection', 'Attach file or capture…', 'Open its terminal', 'Stop now', 'Model', 'Permissions', 'Side chat', 'Set up Codex…']);
      check('every row names its consequence in its tooltip, and only a disabled one carries a sentence under its label, why it cannot act', [rows().filter(r => !r.el.title).map(r => r.label), rows().filter(r => r.desc).map(r => [r.label, r.desc, r.el.classList.contains('disabled')])], [[], [['Send selection', 'Select lines in the editor first', true]]]);
      check('one name for the action: the button\'s tooltip leads with the first row\'s', $1('#wshead [data-wh="agent"]').title.split(':')[0] + '…', rows()[0].label);
      const dot = row('Open its terminal').el.querySelector('.mi2-dot');
      check('the session\'s state is a dot on Open its terminal, not loose text', [!!dot && dot.dataset.tone, !!dot && dot.getAttribute('aria-label'), row('Open its terminal').hint], ['work', 'working', '']);
      check('no row says "claude"', rows().filter(r => /\bclaude\b/.test(r.el.textContent + ' ' + r.el.title)).map(r => r.label), []);
      check('a menu with no checks and no icons reserves no gutter: the text starts at the row\'s padding', [$1('.cb-menu').classList.contains('nogutter'), $all('.cb-menu .mi .cb-mcheck').filter(shown).length,
        Math.round(row('Model').el.querySelector('.cb-mlabel').getBoundingClientRect().left - row('Model').el.getBoundingClientRect().left) <= 12], [true, 0, true]);
      check('every row that opens a submenu has the one marker at its right edge', rows().filter(r => r.more).map(r => [r.label, Math.round(r.el.getBoundingClientRect().right - r.el.querySelector('.cb-marrow').getBoundingClientRect().right) <= 12]), [['Model', true], ['Permissions', true], ['Side chat', true]]);
      check('the current model and permissions show on their rows', [row('Model').hint, row('Permissions').hint, row('Model').more, row('Side chat').more], ['Opus', 'Auto', true, true]);
      check('every item has a stable id', ids(CB.shell.menus.items('agent', P.a12)),
        ['agent.message', 'agent.selection', 'agent.attach', 'agent.terminal', 'agent.stop', 'agent.model', 'agent.permissions', 'agent.sidechat', 'agent.codex']);
      const two = row('Model').el.getBoundingClientRect(), menu = $1('.cb-menu').getBoundingClientRect();
      check('a row is one line, the menu no wider than 320px and inside the window', [two.height <= 30, menu.width <= 320, menu.bottom <= innerHeight, menu.right <= innerWidth], [true, true, true, true]);

      const top = $1('.cb-menu'), opener = $1('#wshead [data-wh="agent"]');
      row('Model').el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      await waitFor(() => $all('.cb-menu').length === 2);
      const subRect = level().getBoundingClientRect(), topRect = top.getBoundingClientRect();
      check('hovering a submenu row opens its submenu beside the row, the menu still there', [shown(top), !!row('Applies on restart'), subRect.left >= topRect.right - 8 || subRect.right <= topRect.left + 8], [true, true, true]);
      key(window, 'Escape');
      check('Esc closes one level', [$all('.cb-menu').length, !!row('Model')], [1, true]);
      key(window, 'Home');
      const sel = () => (level().querySelector('.mi.sel .cb-mlabel') || {}).textContent || '';
      const at0 = sel();
      key(window, 'ArrowDown');
      const at1 = sel();
      key(window, 'ArrowUp');
      check('the arrow keys move along the rows', [at0, at1, sel()], ['Message agent…', 'Attach file or capture…', 'Message agent…']);
      while (sel() !== 'Model') key(window, 'ArrowDown');
      key(window, 'ArrowRight');
      check('Right opens the submenu with its first choice picked', [$all('.cb-menu').length, sel()], [2, 'Default']);
      key(window, 'ArrowLeft');
      check('Left closes it, the row still picked', [$all('.cb-menu').length, sel()], [1, 'Model']);
      opener.blur();
      key(window, 'Escape');
      check('Esc at the top closes the menu and the keyboard is back on its button', [$all('.cb-menu').length, document.activeElement === opener], [0, true]);
      {
        // the header is drawn again while a menu from its button is open (live: the chip's words as
        // the agent works; here its tools reordered): Esc still gives the keyboard back to the button,
        // and the button the keyboard is on keeps it through the next redraw
        const order = CB.prefs.get('ui.order.header.right', []);
        await openMenu();
        CB.prefs.set('ui.order.header.right', ['more', 'agent']);
        const kept = $1('#wshead [data-wh="agent"]') === opener;
        key(window, 'Escape');
        const back = document.activeElement === opener;
        CB.prefs.set('ui.order.header.right', ['agent', 'more']);
        check('a redraw of the header keeps its buttons: Esc gives the keyboard back to the one the menu came from, which keeps it through the next redraw',
          [kept, back, document.activeElement === $1('#wshead [data-wh="agent"]'), $all('#wshead [data-wh="agent"]').length], [true, true, true, 1]);
        CB.prefs.set('ui.order.header.right', order);
      }
      await openMenu();
      row('Model').el.click();
      await waitFor(() => !!row('Applies on restart'));
      check('Model lists the real choices, the current one marked', rows().map(r => [r.label, r.checked]),
        [['Applies on restart', false], ['Default', false], ['Fable', false], ['Opus', true], ['Sonnet', false], ['Haiku', false], ['Opusplan', false]]);
      check('a choice says it restarts in its tooltip, and a list of choices keeps its tick column', [row('Sonnet').el.title, level().classList.contains('nogutter')], ['Restart ACME-12 with the Sonnet model', false]);
      const relaunching = () => FAKE.records.find(r => r.kind === 'hold' && r.state === 'held' && /^Restarting ACME-12 with /.test(r.text));
      row('Sonnet').el.click();
      await waitFor(() => !!relaunching());
      check('picking one asks nothing: a hold says what the restart ends, nothing sent yet',
        [relaunching().text, relaunching().also, !!$1('.cf-dialog'), posted('/api/sessions/relaunch').length],
        ['Restarting ACME-12 with the Sonnet model', 'This ends the running claude, mid-step, and resumes the same conversation in the same terminal.', false, 0]);
      await CB.activity.undo(relaunching().id);
      await sleep(50);
      check('its Undo restarts nothing', posted('/api/sessions/relaunch').length, 0);
      await openMenu();
      row('Model').el.click();
      await waitFor(() => !!row('Sonnet'));
      row('Sonnet').el.click();
      await waitFor(() => !!relaunching());
      LAUNCH['ACME-12'] = { name: 'ACME-12', model: 'sonnet', permissionMode: 'auto', fixed: false };
      await FAKE.goOutNow(relaunching().id);
      await waitFor(() => posted('/api/sessions/relaunch').length === 1);
      check('Restart relaunches the session with the model, naming no mode: the server keeps the session\'s own pick, else Settings\'', posted('/api/sessions/relaunch'), [{ name: 'ACME-12', model: 'sonnet', permissionMode: '' }]);
      await waitFor(() => CB.shell.menus.items('agent', P.a12).some(i => i.id === 'agent.model' && i.aside === 'Sonnet'));

      await openMenu();
      row('Permissions').el.click();
      await waitFor(() => !!row('Plan only'));
      check('Permissions lists the modes, the current one marked', rows().map(r => [r.label, r.checked]),
        [['Applies on restart', false], ['Default', false], ['Accept edits', false], ['Plan only', false], ['Auto', true], ['Bypass', false]]);
      key(window, 'ArrowLeft');
      await waitFor(() => !!row('Side chat'));
      check('Left leads back from a submenu', [!!row('Model'), $all('.cb-menu').length], [true, 1]);
      row('Side chat').el.click();
      await waitFor(() => !!row('Ask a question'));
      check('Side chat holds the side-chat items', rows().map(r => r.label), ['Ask a question', 'New conversation']);
      closeMenu();

      // Default is a pick by name: a restart that names no mode takes Settings' (auto while unset)
      await openMenu();
      row('Permissions').el.click();
      await waitFor(() => !!row('Plan only'));
      row('Default').el.click();
      await waitFor(() => !!relaunching());
      await FAKE.goOutNow(relaunching().id);
      await waitFor(() => posted('/api/sessions/relaunch').length === 2);
      check('Permissions › Default restarts with default by name, never "" (Settings\' mode)', posted('/api/sessions/relaunch')[1], { name: 'ACME-12', model: 'sonnet', permissionMode: 'default' });

      // ---- the ⋯ workspace menu: grouped by what it acts on, one submenu marker, no empty gutter
      $1('#wshead [data-wh="more"]').click();
      await waitFor(() => shown('.cb-menu') && !!row('Close'));
      const plain = d => (d.querySelector('.cb-mlabel') || d).textContent.trim();
      const ws = $all('.cb-menu .mi').map(d => ({ label: plain(d), more: d.querySelectorAll('.cb-marrow').length, arrows: /[▸▶►]/.test(d.textContent), el: d }));
      check('the ⋯ menu has no "More" row, and its first row is named for the ticket', [ws.some(r => /^More\b/.test(r.label)), ws[0].label, ws[0].el.textContent.includes('ACME-12')], [false, 'Ticket details', true]);
      check('its submenu rows each have the one chevron at the right edge and no arrow of their own', ws.filter(r => r.more || r.arrows).map(r => [r.more, r.arrows, Math.round(r.el.getBoundingClientRect().right - r.el.querySelector('.cb-marrow').getBoundingClientRect().right) <= 12]).filter(x => x.join() !== '1,false,true'), []);
      check('and with no check and fewer than two icons it reserves no gutter', [$1('.cb-menu').classList.contains('nogutter'), $all('.cb-menu .mi .cb-mcheck').filter(shown).length], [true, 0]);
      closeMenu();

      // ---- Send selection acts only with a selection (w127c: drawn, disabled, without)
      const realEd = CB.groups.activeEditor, realInfo = CB.actions.selectionInfo;
      CB.groups.activeEditor = () => ({});
      CB.actions.selectionInfo = () => ({ path: P.a12 + '/api/export.go', a: 4, b: 6, empty: false });
      await openMenu();
      check('Send selection shows with an editor selection, saying how much it sends', [rows()[1].label, rows()[1].desc, rows()[1].hint], ['Send selection', '', wbutil.keyLabel('Mod+Alt+K', /Mac|iPhone|iPad/.test(navigator.platform || ''))]);
      check('and its tooltip says how much goes', rows()[1].el.title, "Pastes the 3 selected lines into the agent's prompt, with the file and line numbers");
      closeMenu();
      CB.actions.selectionInfo = () => ({ path: P.a12 + '/api/export.go', a: 4, b: 4, empty: true });
      await openMenu();
      check('and with a bare caret it is drawn disabled, why its second line', row('Send selection') && [row('Send selection').el.classList.contains('disabled'), row('Send selection').desc], [true, 'Select lines in the editor first']);
      closeMenu();
      CB.groups.activeEditor = realEd; CB.actions.selectionInfo = realInfo;

      // ---- a session that cannot change them leaves Model and Permissions out
      LAUNCH['ACME-12'] = { name: 'ACME-12', model: '', permissionMode: '', fixed: true };
      $1('#wshead [data-wh="agent"]').dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
      await waitFor(() => !ids(CB.shell.menus.items('agent', P.a12)).includes('agent.model'));
      check('a session whose launch is fixed has no Model or Permissions', ids(CB.shell.menus.items('agent', P.a12)).filter(i => /model|permissions/.test(i)), []);

      // ---- a3-14: the agent waits at its own prompt: one row, Reply in terminal, which shows its
      // terminal with the keyboard at its prompt and docks no box over it
      const getWas = CB.inventory.get, showWas = CB.term.show, promptWas = CB.term.toPrompt, termWent = [];
      const waiting = { id: 'turn-1', kind: 'turn', state: 'open', key: 'ACME-12', workspace: P.a12, title: 'Which retry cap?', detail: 'Which retry cap should the uploads use?' };
      CB.inventory.get = path => { const it = getWas(path); return it && path === P.a12 ? { ...it, agentWorking: false, state: 'you', asks: [waiting, ...(it.asks || [])] } : it; };
      CB.term.show = (name, o) => { termWent.push(name); return Promise.resolve(true); };
      CB.term.toPrompt = () => true;
      CB.emit('primary', {});
      await waitFor(() => /^Reply in terminal/.test($1('#wshead [data-wh="agent"]').title), 3000);
      $1('#wshead [data-wh="agent"]').dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
      await openMenu();
      const waitRows = rows().map(r => r.label);
      check('the agent waits at its prompt: one row, Reply in terminal, which shows its terminal and docks no box',
        [waitRows[0], waitRows.includes('Open its terminal'), $1('#wshead [data-wh="agent"]').title],
        ['Reply in terminal', false, 'Reply in terminal, attach a file, or change its model or permissions']);
      rows()[0].el.click();
      await waitFor(() => termWent.length > 0, 3000);
      await sleep(100);
      check('…and the click shows the agent\'s terminal, no composer docked', [!!$1('.land-compose'), termWent[0]], [false, 'ACME-12']);
      closeMenu();
      CB.inventory.get = getWas; CB.term.show = showWas; CB.term.toPrompt = promptWas;
      CB.emit('primary', {});
      $1('#wshead [data-wh="agent"]').dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));

      // ---- Open beside: another workspace's live agent terminal in the right slot; ✕, Esc and ⌘W
      // put the right slot back as it was and leave the bottom slot alone
      const guests = [], realGuest = CB.term.guest, realGet = CB.inventory.get;
      CB.term.guest = (el, name) => { const g = { name, shut: false, focus() {}, attached: () => true, close() { g.shut = true; } }; guests.push(g); return g; };
      const liveRow = { key: 'k14', name: 'ACME-14-1', label: 'ACME-14-1', short: 'Session 1', state: 'work', tone: 'work', glyph: 'dot', text: 'working', age: '', asks: [] };
      CB.inventory.get = path => { const it = realGet(path); return it && path === P.a14 ? { ...it, ...(live => ({ agents: live, sessions: live }))([{ id: 'k14', agent: 'claude', state: 'working', tmux: { session: 'ACME-14-1', kind: 'claude', role: 'adhoc' } }]), sess: { ...(it.sess || {}), rows: [liveRow] } } : it; };
      const closes = {
        '✕': () => $1('.rp-beside [data-beside="close"]').click(),
        Esc: () => key(document.activeElement, 'Escape'),
        '⌘W': () => key(document.activeElement, 'w', { code: 'KeyW', metaKey: true }),
      };
      // a menu still open takes Esc first (one Esc closes the menu, the next the pane): start with none
      if (shown('#menu')) { key(document.body, 'Escape'); await until(() => !shown('#menu')); }
      check('Esc closes an open menu at once', shown('#menu'), false);
      const rightNow = () => [CB.panes.visible('right'), CB.panes.active('right'), CB.panes.maximized('right')];
      for (const start of ['hidden', 'agent']) {
        if (start === 'hidden') CB.panes.hide('bottom'); else CB.panes.show('agent');
        await waitFor(() => CB.panes.visible('bottom') === (start !== 'hidden'));
        for (const [how, close] of Object.entries(closes)) {
          const before = layout(), rightBefore = rightNow();
          check('Open beside is offered for a workspace with a live agent terminal that is not the one shown, and opens', [CB.railPreview.canBeside(P.a14), CB.railPreview.canBeside(P.a12), CB.railPreview.openBeside(P.a14)], [true, false, true]);
          await waitFor(() => shown('.rp-beside'));
          const g = guests[guests.length - 1], bottomKept = layout();
          const head = [shown('.rp-beside [data-beside="close"]'), $1('.rp-beside .rpb-name').textContent, $1('.rp-beside').contains(document.activeElement), S.pid, CB.panes.active('right'), g.name];
          close();
          await waitFor(() => !shown('.rp-beside'));
          check(`Open beside over ${start === 'hidden' ? 'no bottom pane' : 'the Agent pane'}: in the right slot, a visible ✕, the keyboard inside, the bottom slot untouched, and ${how} puts the layout back`,
            [head, [bottomKept.visible, bottomKept.pane, bottomKept.max], layout(), rightNow(), CB.railPreview.beside(), g.shut, CB.panes.list('right').includes('beside')],
            [[true, 'ACME-14 · Session 1', true, 'acme-12', 'beside', 'ACME-14-1'], [before.visible, before.pane, before.max], before, rightBefore, '', true, true]);
        }
      }
      CB.panes.show('agent'); CB.panes.maximize('bottom', true);
      const maxed = layout();
      CB.railPreview.openBeside(P.a14);
      await waitFor(() => CB.railPreview.beside() === P.a14);
      CB.railPreview.closeBeside();
      check('a maximized bottom pane is maximized again once Open beside closes', layout(), maxed);
      CB.panes.maximize('bottom', false); CB.panes.hide('bottom');
      CB.term.guest = realGuest; CB.inventory.get = realGet;
      const idle = layout();
      key(document.body, 'w', { code: 'KeyW', metaKey: true });
      check('⌘W with no beside pane does nothing here', layout(), idle);

      // ---- the hover card's clean-up icon (D29)
      const cardOf = path => { CB.railPreview.show($1('#wshead'), path, { pinned: true }); return $1('.hovcard .rpv'); };
      const view = () => [S.pid, CB.shell.tabs.current()];
      const card = cardOf(P.a14), was = view();
      const broom = card.querySelector('.rpv-acts [data-rpv="clean"]');
      const acts = card.querySelector('.rpv-acts').getBoundingClientRect(), at = broom.getBoundingClientRect();
      check('the card of a ticket workspace has a clean-up icon at the right of its actions, Open on the left (unless its chip carries the action), and Open beside in its place, off, with no live agent terminal to show (w127b)',
        [broom.title, broom.getAttribute('aria-label'), !!broom.querySelector('svg'), Math.round(acts.right - at.right) <= 1, [...card.querySelectorAll('.rpv-acts > *')].map(e => e.dataset.rpv || e.className),
          (b => b && [b.disabled, b.title])(card.querySelector('.rpv-acts [data-rpv="beside"]'))],
        ['Clean up…', 'Clean up…', true, true, [...(card.querySelector('.sc .cseg.go') ? [] : ['open']), 'beside', 'rpv-when', 'clean'], [true, 'No live agent terminal to show beside']]);
      broom.click();
      await waitFor(() => !!$1('.modal.dash-clean'));
      check('it opens Clean up for that workspace over the view, and the card closes', [/ACME-14/.test($1('.modal.dash-clean').textContent), /ACME-12/.test($1('.modal.dash-clean h2, .modal.dash-clean .form').textContent.slice(0, 40)), view(), !!$1('.hovcard .rpv')], [true, false, was, false]);
      ($1('.modal.dash-clean .cancel') || $1('.modal.dash-clean .btn')).click();
      await waitFor(() => !$1('.modal.dash-clean'));
      check('a workspace that offers no clean-up has no icon', !!cardOf(P.web).querySelector('[data-rpv="clean"]'), false);
      CB.railPreview.hide();

      // ---- Codex: not installed → Set up Codex… → Settings › Agents
      await openMenu();
      check('Codex not installed: the item sets it up', [row('Set up Codex…').el.title, !!row('Review this diff with Codex')], ['Not installed: opens Settings › Agents to install and configure it', false]);
      row('Set up Codex…').el.click();
      await waitFor(() => !!$1('.set-page .set-codex[data-codex="missing"]'));
      const block = () => $1('.set-page .set-codex');
      check('it opens Settings › Agents on the Codex block', [CB.shell.tabs.current(), $1('.set-page [data-sec="agents"]').contains(block()), block().querySelector('.set-codex-status .set-name').textContent.trim(), block().querySelector('.set-codex-detail').textContent],
        ['settings', true, 'Codex is not installed', 'no codex on your login PATH · optional second agent']);
      check('Install says what it types, and nothing ran yet', [block().querySelector('[data-act="codex-install"]').textContent.trim(), /npm install -g @openai\/codex/.test(block().textContent), posted('/api/sessions/paste').length], ['Install in a terminal…', true, 0]);

      const bin = block().querySelector('.set-codex-bin');
      bin.value = '/opt/tools/codex';
      bin.dispatchEvent(new Event('change', { bubbles: true }));
      await waitFor(() => posted('/api/settings').length === 1);
      const model = $1('.set-page .set-codex-model');
      model.value = 'gpt-5';
      model.dispatchEvent(new Event('change', { bubbles: true }));
      await waitFor(() => posted('/api/settings').length === 2);
      check('the binary and the default model save to config', posted('/api/settings'), [{ codex_cmd: ['/opt/tools/codex'] }, { codex_model: 'gpt-5' }]);
      await waitFor(() => $1('.set-page .set-codex-bin') && $1('.set-page .set-codex-bin').value === '/opt/tools/codex' && /nothing runs at/.test(block().textContent));
      check('a binary that is not there says so', block().querySelector('.set-codex-detail').textContent, 'nothing runs at /opt/tools/codex');

      const started = [];
      const realNew = CB.term.newSession;
      CB.term.newSession = async kind => { started.push([kind, S.pid]); return 'acme-12-sh-1'; };
      const pastes = posted('/api/sessions/paste').length;
      block().querySelector('[data-act="codex-install"]').click();
      await waitFor(() => posted('/api/sessions/paste').length === pastes + 1);
      check('Install goes back to the workspace, starts a shell there and types the command without running it',
        [started, posted('/api/sessions/paste').slice(-1)[0], !!$1('.set-page')], [[['shell', 'acme-12']], { name: 'acme-12-sh-1', text: 'npm install -g @openai/codex' }, false]);
      CB.term.newSession = realNew;

      // ---- Codex found: the block says where, the menu item works
      AM.codex = { found: true, path: '/opt/tools/codex', version: 'codex-cli 1.2.3', cmd: [], model: '', install: 'npm install -g @openai/codex' };
      CB.settings.open('agents');
      await waitFor(() => !!$1('.set-page .set-codex[data-codex="found"]'));
      const inst = () => block().querySelector('[data-act="codex-install"]');
      check('found: its version and path, Install in its place saying "Installed", off (w127b)', [block().querySelector('.set-codex-status .set-name').textContent.trim(), block().querySelector('.set-codex-detail').textContent, !!inst() && [inst().disabled, inst().textContent.trim(), inst().title]],
        ['Codex found · codex-cli 1.2.3', '/opt/tools/codex', [true, 'Installed', 'Codex is installed']]);
      CB.settings.close(); // Settings' one exit is Back / Esc (A1-44), which close() is
      await waitFor(() => !$1('.set-page') && shown('#wshead'));
      const chats = [];
      const realChat = CB.agent.newChat;
      CB.agent.newChat = o => { chats.push(o); };
      await openMenu();
      check('found: the Codex item reviews the diff', [!!row('Set up Codex…'), row('Review this diff with Codex').el.title], [false, "Starts a Codex chat that reviews this workspace's changes"]);
      row('Review this diff with Codex').el.click();
      check('and starts a Codex chat on this workspace', chats, [{ scope: P.a12, agent: 'codex', ask: 'Review the diff of this workspace' }]);
      CB.agent.newChat = realChat;

      check('no errors', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
