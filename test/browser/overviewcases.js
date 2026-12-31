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
  // views draw once a frame (CB.draws, perf r33); a look right after an action comes after its frame
  const settleDraws = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // views draw once a frame (CB.draws, perf r33) and headless draws no frame: each look comes after
  // the frame's drawing, as in the browser
  const frame = () => { if (window.CB && CB.draws) CB.draws.flush(); };
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while ((frame(), !fn())) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } frame(); return true; }
  const $1 = s => document.querySelector(s);
  const $all = s => [...document.querySelectorAll(s)];
  const shown = el => !!el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none';
  const strip = () => $all('#wsbar .ws-tabs > *').map(c => (c.dataset.gchip ? `chip:${c.textContent}` : `${c.dataset.ws.split('/').pop()}${c.classList.contains('ws-hidden') ? ' (hidden)' : ''}${c.classList.contains('ws-ingroup') ? ' [g]' : ''}`));
  const cards = () => $all('#overview .ov-card').map(c => c.querySelector('.ov-key').textContent);
  const card = name => $all('#overview .ov-card').find(c => c.querySelector('.ov-key').textContent === name);
  const cardText = name => { const c = card(name); return c ? [c.querySelector('.ov-ask').textContent, c.querySelector('.ov-status').firstElementChild.textContent, (c.querySelector('.ov-lane') || {}).textContent || ''] : null; };
  const mouse = (el, type, extra = {}) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...extra }));
  const MI = '.cb-menu .mi, #menu:not(.hidden) .mi'; // the one menu, and the lists still drawn in place
  const menuRows = () => $all(MI).map(m => m.textContent);
  const tree = () => $all('#wsnav .wn-sec:not([data-sec="~hidden"])').map(s => [s.querySelector('.wn-sname').textContent, s.querySelector('.wn-shead').classList.contains('shut'), [...s.querySelectorAll('.wn-row .wn-name')].map(k => k.textContent)]);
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

  // closing: the overlay is gone at once and a still copy of it fades out over --motion-fast where
  // it was (motion.js dismiss), then goes; reduced motion is off for this one look
  async function closeFades(label, open, close, liveSel, copySel) {
    CB.motion.reduced(false);
    try {
      await open();
      close();
      const copies = [...document.querySelectorAll('.mo-copy')];
      const c = document.querySelector('.mo-copy' + copySel);
      check(label, [!!document.querySelector(liveSel), !!c, !!c && c.inert, !!document.querySelector('.modal, .modal-back:not(.hidden), .pal-back'), !!c && c.getAnimations().map(a => a.effect.getTiming().duration), copies.every(x => x.inert)],
        [false, true, true, false, [120], true]);
      for (const a of document.getAnimations()) a.finish();
      await sleep(30);
      check(label + ': then the copy goes', document.querySelectorAll('.mo-copy').length, 0);
    } finally { CB.motion.reduced(null); }
  }

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      localStorage.setItem('cb.ws.gridView', JSON.stringify('cards')); // the cases test the Grid's cards; the map is the default
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');

      // ---- the Tree by default, then Tabs
      check('the Tree by default: the side pane, no strip', [CB.ws.nav(), $1('#app').classList.contains('nav-tree'), shown($1('#wsnav')), shown($1('#wsbar')), localStorage.getItem('cb.ws.nav')],
        ['tree', true, true, false, null]);
      CB.ws.setNav('tabs');
      settleDraws();
      check('Tabs: the strip\'s tabs, no Workspaces button, no side pane', [CB.ws.nav(), $1('#app').classList.contains('nav-tabs'), shown($1('#wsbar .ws-grid')), shown($1('#wsnav')), strip()],
        ['tabs', true, false, false, ['ACME-12', 'web', 'nt-tidy-docs', 'ACME-14']]);
      check('the strip leads with the anvil (Home) and ends with the list of every tab and "None parked", each off with nothing to list (w127b), +, the search and the gear', [...$1('#wsbar').children].filter(shown).map(c => c.className.split(' ').filter(x => x.startsWith('ws-') && x !== 'ws-tab')[0]).filter(c => c !== 'ws-pal'),
        ['ws-dash', 'ws-tabs', 'ws-more', 'ws-parked', 'ws-add', 'ws-search', 'ws-gear']);

      const made = CB.ws.groups.edit(null, [P.a12, P.web]);
      await until(() => $1('.ws-gdialog'));
      check('New group offers a name and the first free colour', [$1('.ws-gdialog .ws-gin').value, $1('.ws-gdialog .ws-gcolor.on').dataset.gc], ['Group', 'blue']);
      $1('.ws-gdialog .ws-gin').value = 'Exports';
      $1('.ws-gdialog .ws-gcolor[data-gc="green"]').click();
      $1('.ws-gdialog .ok').click();
      const id = await made;
      check('the group is made and kept', [id, JSON.parse(localStorage.getItem('cb.ws.groups'))], ['w1', [{ id: 'w1', name: 'Exports', color: 'green', collapsed: false, paths: [P.a12, P.web] }]]);
      check('its chip comes before its tabs, which wear its colour, and says how many need you', strip(), ['chip:Exports · 2 needs you', 'ACME-12 [g]', 'web [g]', 'nt-tidy-docs', 'ACME-14']);
      mouse($1('#wsbar .ws-gchip'), 'mousedown');
      check('a click on the chip collapses the group, the tab shown staying, the chip counting', [strip(), CB.ws.groups.list()[0].collapsed], [['chip:Exports2 · 2 needs you', 'ACME-12 [g]', 'web (hidden) [g]', 'nt-tidy-docs', 'ACME-14'], true]);
      mouse($1('#wsbar .ws-gchip'), 'mousedown');
      $1('#wsbar .ws-gchip').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      check('the chip\'s menu', menuRows().map(t => t.replace('▸', '')), ['Rename…', 'Colour', 'Collapse', 'Close group\'s tabs', 'Ungroup', 'Group tabs by epic']);
      hideMenu();
      CB.ws.groups.unassign([P.web]);
      check('Remove from group takes a tab out', strip(), ['chip:Exports · 1 needs you', 'ACME-12 [g]', 'web', 'nt-tidy-docs', 'ACME-14']);

      // ---- the + ▾ is the New menu; Settings from the strip's gear
      $1('#wsbar .ws-add').click();
      const plusRows = [...document.querySelectorAll('.cb-menu .cb-mi')].map(m => [...m.querySelectorAll('.cb-mlabel, .cb-mdesc, .cb-mkbd')].map(e => e.textContent));
      check('the + menu is the New menu: a row\'s label, its words under it, its key', [plusRows[0], plusRows.slice(-1)[0]], [['New ticket workspace…', 'from a Jira ticket', wbutil.keyLabel('Ctrl+Alt+N', /Mac|iPhone|iPad/.test(navigator.platform || ''))], ['Add project folder…']]);
      CB.menu.close();
      $1('#wsbar .ws-gear').click();
      await until(() => $1('.st-dialog'));
      const navs = () => $all('.st-dialog .st-nav').map(b => `${b.dataset.nav}${b.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`);
      check('Settings offers Tree, Tabs, One tree and Grid, one picked, and the themes; the keyboard starts at its search box (o-a11y r5 #4)', [navs(), $all('.st-dialog .st-theme').length > 1, document.activeElement.classList.contains('set-search')], [['tree', 'tabs ✓', 'one', 'grid'], true, true]);
      $1('.st-dialog .st-nav[data-nav="grid"]').click();
      check('picking Grid takes effect at once and is kept, the dialog staying', [CB.ws.nav(), $1('#app').classList.contains('nav-grid'), localStorage.getItem('cb.ws.nav'), navs(), !!$1('.st-dialog')],
        ['grid', true, '"grid"', ['tree', 'tabs', 'one', 'grid ✓'], true]);
      esc($1('.st-dialog'));
      await until(() => !$1('.st-dialog'), 2000);
      check('Esc closes Settings', [!!$1('.st-dialog'), shown($1('#modalBack'))], [false, false]);

      // ---- the Grid
      await until(() => !$1('#wsbar .ws-gbadge').classList.contains('hidden'));
      const youPlaced = () => CB.inventory.all().filter(i => !i.hidden && !i.archived && steputil.placeOf(i) === 'you').length;
      settleDraws();
      check('the Grid\'s strip: the Workspaces button, counting who needs you as the You chip does (M3), and the current tab alone', [shown($1('#wsbar .ws-grid')), $1('#wsbar .ws-gbadge').textContent, String(youPlaced()), strip(), shown($1('#wsnav'))],
        [true, '3', '3', ['ACME-12'], false]);
      $1('#wsbar .ws-grid').click();
      await until(() => cards().length === 4);
      check('the button shows the Grid over the window, the rest inert, the filter focused', [CB.overview.view(), shown($1('#overview')), getComputedStyle($1('#overview')).position, $1('#wsbar').inert, $1('#statusbar').inert, document.activeElement === $1('#overview .ov-filter'), $1('#wsbar .ws-grid').classList.contains('active')],
        ['grid', true, 'fixed', true, true, true, true]);
      check('a card per workspace by place, You first (ACME-14 is asked a review hand-off), then Working (M3)', cards(), ['ACME-12', 'web', 'ACME-14', 'nt-tidy-docs']);
      { // M4: a card's age is the shared time format (paneutil.when), its tooltip the whole moment
        const act = p => CB.overview.cards().find(c => c.path === p).activity, ago = p => $1(`.ov-card[data-path="${CSS.escape(p)}"] .ov-ago`), mins = p => Math.floor((Date.now() - act(p)) / 60000);
        check('a card\'s foot says its last activity as every pane does: "3m ago", "1h ago", a day and a time past a day; its tooltip "Last activity: " and the whole moment (M4)',
          [ago(P.a12).textContent === `${mins(P.a12)}m ago`, ago(P.web).textContent === `${Math.floor(mins(P.web) / 60)}h ago`, /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d$/.test(ago(P.a14).textContent),
            [P.a12, P.web, P.a14, P.nt].every(p => ago(p).title === 'Last activity: ' + paneutil.whenTip(act(p)) && /^Last activity: [A-Z][a-z]{2} \d+( \d{4})?, \d\d:\d\d$/.test(ago(p).title))],
          [true, true, true, true]);
        check('a session waiting on you reads "Asks you" as everywhere else, never "Waiting for you", in the cards or their tooltips (M3)', [/Waiting for you/.test($1('#overview').innerHTML), $all('#overview .ov-card').some(c => /Asks you/.test(c.innerHTML))], [false, true]);
        check('no card\'s age is the old one-word form ("35m", "2d") (M4)', $all('#overview .ov-ago').filter(e => /^\d+[mhdw]$/.test(e.textContent)).length, 0);
      }
      check('a card tells the ask and where it is at', [cardText('ACME-12'), cardText('web'), cardText('ACME-14')], [
        ['Retry the export uploads', (st => `${st.word} ${st.count}`)(wsjumputil.stepOf(CB.inventory.get(P.a12))), 'In Progress'], ['Why the bundle grew', 'Your turn 1', ''], ['Rotate the signing keys', 'Review 1', $1('.ov-card[data-path$="ACME-14"] .ov-lane').textContent]]);
      const laneMarks = $all('#overview .ov-lane').map(l => [l.dataset.lane, getComputedStyle(l, '::before').backgroundColor]);
      const neutral = getComputedStyle(document.documentElement).getPropertyValue('--text-dimmer').trim();
      const probe = document.body.appendChild(Object.assign(document.createElement('i'), { style: `color: ${neutral}` })), dimmer = getComputedStyle(probe).color;
      probe.remove();
      check('Z7-20: a card\'s Jira status is neutral, its mark too, never the working blue', laneMarks.map(([lane, bg]) => [lane, bg === dimmer]), laneMarks.map(([lane]) => [lane, true]));
      check('the current workspace\'s card says so; a card tells its next step, PRs and group', [card('ACME-12').classList.contains('current'), card('web').classList.contains('current'), card('ACME-12').querySelector('.ov-next').textContent, !!card('ACME-12').querySelector('.ov-meta'), card('ACME-12').querySelector('.ov-group').textContent],
        [true, false, 'Next ' + (wsjumputil.stepOf(CB.inventory.get(P.a12)).next || CB.inventory.get(P.a12).next.text), true, 'Exports']);
      check('the status chips count, a chip a bucket, and add up to every workspace (N-U2): no All chip beside the All tab (N-U3)', [$all('#overview .ov-chip:not(:disabled)').map(c => c.textContent), $all('#overview .ov-chip > span').reduce((n, s) => n + +s.textContent, 0)],
        [['You3', 'Working1'], 4]);
      { const head = $1('#overview .ov-head'), tops = [...head.children].filter(shown).map(c => c.getBoundingClientRect()), mid = r => r.top + r.height / 2;
        { const f = $1('#overview .ov-filter'), was = f.style.width, cs = getComputedStyle(f); f.style.flex = 'none'; f.style.width = cs.minWidth;
          const c = document.createElement('canvas').getContext('2d'); c.font = `${cs.fontSize} ${cs.fontFamily}`;
          check('its placeholder fits the filter at its narrowest, as the Tree\'s does, the full name its label (N-T8)', [f.placeholder, c.measureText(f.placeholder).width <= f.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), !!f.getAttribute('aria-label')], ['Filter  /', true, true]);
          f.style.flex = ''; f.style.width = was; }
        check('at 1280 the head is one line, the filter giving way first', Math.max(...tops.map(mid)) - Math.min(...tops.map(mid)) < 4, true);
        const reaches = el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, pts = [...(r.height < 24 ? [[cx, r.top - 1], [cx, r.bottom + 1]] : []), ...(r.width < 24 ? [[r.left - 1, cy], [r.right + 1, cy]] : [])]; return pts.every(([x, y]) => { const h = document.elementFromPoint(x, y); return !!h && (h === el || el.contains(h)); }); };
        check('the Work, Reviews and All tabs, 22px high, take a click 1px above and below (lens)', $all('#overview .ov-scopes .ws-scope').map(reaches), [true, true, true]);
        check('the chips show whole while there is room', $1('#overview .ov-chips').scrollWidth <= $1('#overview .ov-chips').clientWidth + 1, true);
        const offs = $all('#overview .ov-chip:disabled'); offs.forEach(b => { b.disabled = false; }); // busy: the chips at none (w127d2) on for the probe
        const have = new Set($all('#overview .ov-chip').map(c => c.dataset.filter));
        for (const f of overviewutil.MAP_CHIPS.filter(x => !have.has(x.id))) { const b = document.createElement('button'); b.className = 'ov-chip'; b.dataset.filter = f.id; b.dataset.probe = ''; b.innerHTML = `${f.name}<span>0</span>`; $1('#overview .ov-chips').append(b); }
        const counts = $all('#overview .ov-chip > span, #overview .ov-scopes .ws-scount'), was = counts.map(c => c.textContent), line = () => { const t = [...head.children].filter(shown).map(c => mid(c.getBoundingClientRect())); return Math.max(...t) - Math.min(...t) < 4; };
        const busy = { all: '36', you: '2', stopped: '30', agents: '1', blocked: '1', idle: '2', done: '1', parked: '1', quiet: '12', work: '36', reviews: '0' };
        counts.forEach(c => { const b = c.closest('[data-filter], [data-scope]'), id = b && (b.dataset.filter || b.dataset.scope); c.textContent = busy[id] || '30'; });
        const row = $1('#overview .ov-chips'), title = $1('#overview .ov-title'), sheet = $1('#overview .ov-sheet');
        CB.overview.layoutHead();
        const hr = head.getBoundingClientRect(), whole = () => row.scrollWidth <= row.clientWidth + 1 && $all('#overview .ov-chip').every(c => { const r = c.getBoundingClientRect(); return r.width > 0 && r.left >= hr.left && r.right <= hr.right && r.right <= innerWidth; });
        const rest = () => { const t = [...head.children].filter(c => shown(c) && c !== row).map(c => mid(c.getBoundingClientRect())); return Math.max(...t) - Math.min(...t) < 4; };
        check('at 1280 with all eight busy (You 2, Stopped 30, Working 1, Blocked 1, Idle 2, Done 1, Parked 1, Quiet 12; Work 36) the whole chip row is a line of its own under the title and the tabs, every chip whole and in view, nothing to scroll',
          [head.classList.contains('chips-below'), whole(), row.getBoundingClientRect().top >= title.getBoundingClientRect().bottom, rest(), Math.round(row.getBoundingClientRect().width) === Math.round(hr.width - parseFloat(getComputedStyle(head).paddingLeft) - parseFloat(getComputedStyle(head).paddingRight))], [true, true, true, true, true]);
        { const t = sheet.style.transform; sheet.style.transform = 'scale(.5)';
          CB.overview.layoutHead();
          check('a sheet drawn scaled, as it is while it eases in, places the chips as it will be laid out', head.classList.contains('chips-below'), true);
          sheet.style.transform = t; CB.overview.layoutHead(); }
        const wasW = sheet.style.cssText; sheet.style.cssText += ';flex: none; width: 2486px; max-width: none';
        CB.overview.layoutHead();
        check('at 2560 the same chips are one row with the rest', [head.classList.contains('chips-below'), line(), row.scrollWidth <= row.clientWidth + 1], [false, true, true]);
        sheet.style.cssText = wasW;
        counts.forEach((c, i) => { c.textContent = was[i]; }); $all('#overview .ov-chip[data-probe]').forEach(b => b.remove()); offs.forEach(b => { b.disabled = true; });
        CB.overview.layoutHead();
        check('back to two chips: back beside the rest', [head.classList.contains('chips-below'), line()], [false, true]); }
      const input = $1('#overview .ov-filter');
      input.value = 'signing'; input.dispatchEvent(new Event('input'));
      check('the filter takes words from the ask', cards(), ['ACME-14']);
      esc(input);
      check('Esc clears the filter first, the Grid staying', [input.value, cards().length, CB.overview.view()], ['', 4, 'grid']);
      $1('#overview .ov-chip[data-filter="you"]').click();
      check('You keeps what waits on you, as the Tree\'s chip does', cards(), ['ACME-12', 'web', 'ACME-14']);
      $1('#overview .ov-chip[data-filter="you"]').click();
      check('the chip on, clicked again, goes off: every workspace', [cards().length, $all('#overview .ov-chip.on').length], [4, 0]);
      esc(input);
      frame();
      check('Esc then hides the Grid and gives back the window', [CB.overview.view(), shown($1('#overview')), $1('#wsbar').inert, $1('#statusbar').inert, $1('#wsbar .ws-grid').classList.contains('active')], [null, false, false, false, false]);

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
      check('a click on a card opens its workspace and hides the Grid, the strip showing its tab alone', [CB.ws.shown(), S.pid, CB.overview.view(), $1('#statusbar').inert, strip()],
        [P.a14, 'acme-14', null, false, ['ACME-14']]);
      key('BracketRight', { ctrlKey: true, altKey: true });
      await until(() => CB.ws.shown() === P.nt);
      check('Ctrl+Alt+] goes to the next card in the Grid\'s order', CB.ws.shown(), P.nt);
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
      check('closing from the Grid is the rail\'s Close: hidden from the rail, a plain folder only its tab closed', [P.a12, P.nt, P.a14, P.web].map(p => (CB.inventory.get(p) || {}).hidden), [true, true, true, false]);
      for (const p of [P.a12, P.nt, P.a14]) CB.inventory.hide(p, false);
      CB.overview.hide();
      $1('#wsbar .ws-add').click();
      $all(MI).find(m => m.textContent.startsWith('Open workspace')).click();
      check('Open workspace lists the closed ones beside its row, the menu still there', [$all('.cb-menu[data-depth="1"] .mi .cb-mlabel').map(m => m.textContent), $all('.cb-menu[data-depth="0"] .mi[aria-expanded="true"]').map(m => m.textContent.trim().split(' ').slice(0, 2).join(' '))], [['ACME-12', 'ACME-14', 'nt-tidy-docs'], ['Open workspace']]);
      CB.menu.close();
      CB.ws.open(P.a12, { activate: false }); CB.ws.open(P.nt, { activate: false }); CB.ws.open(P.a14, { activate: false });
      await until(() => CB.ws.list().length === 4);
      CB.ws.open(P.a12);
      await until(() => S.pid === 'acme-12');

      // ---- the Tree
      CB.ws.setNav('tree');
      await until(() => tree().length === 2);
      check('the Tree: the side pane in place of the strip, from the window\'s top (no top bar), the workspace header right of it', [shown($1('#wsnav')), shown($1('#wsbar')), $1('#wsbar').offsetHeight, $1('#wsnav').offsetWidth, $1('#wsnav').getBoundingClientRect().top, $1('#wsnav').getBoundingClientRect().left, $1('#wshead').getBoundingClientRect().left],
        [true, false, 0, 280, 0, 0, 280]);
      const drawn = el => !!el && el.getClientRects().length > 0;
      check('the anvil heads the Tree as its Home entry, the search beside it; no top bar', [drawn($1('#wsnav .wn-head .wn-dash[data-anvil-home] .anvil-mark')), $1('#wsnav .wn-head').firstElementChild === $1('#wsnav .wn-dash'), drawn($1('#wsnav .wn-head [data-search]')), drawn($1('#wsnav .wn-head [data-act="settings"]')), !!$1('#topbar')], [true, true, true, true, false]);
      check('it lists the groups, then Ungrouped; the current workspace\'s row lit', [tree(), row(P.a12).classList.contains('active'), $1('#wsnav .wn-dash').classList.contains('active')],
        [[['Exports', false, ['ACME-12']], ['Ungrouped', false, ['web', 'ACME-14', 'nt-tidy-docs']]], true, false]);
      check('no Tree row\'s tooltip says "Waiting for you" (M3)', $all('#wsnav .wn-row').filter(r => /Waiting for you/.test(r.title)).length, 0);
      check('a row\'s tooltip ends with its last activity in the shared format: "Last active 3m ago", a day and a time past a day (M4)',
        [/^Last active \d+m ago$/.test(row(P.a12).title.split('\n').pop()), /^Last active (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d$/.test(row(P.a14).title.split('\n').pop())], [true, true]);
      const stepA12 = wsjumputil.stepOf(CB.inventory.get(P.a12));
      const nextA12 = stepA12.next || CB.inventory.get(P.a12).next.text;
      settleDraws();
      check('a row tells its state and its step as one orange pill with the count, the sentence and its ask in its tooltip', [row(P.a12).dataset.state, row(P.a12).dataset.step, row(P.a12).querySelector('.wn-step .step-pill').textContent, stepA12.tone, !row(P.a12).querySelector('.wn-badge'), /Retry the export uploads/.test(row(P.a12).title), row(P.a12).title.includes(nextA12), !!row(P.a14).querySelector('.step-pill') === CB.inventory.get(P.a14).askCount > 0],
        ['you', stepA12.word, `${stepA12.word} ${stepA12.count}`, 'you', true, true, true, true]);
      const rights = sel => $all('#wsnav .wn-row').map(r => r.querySelector(sel)).filter(Boolean).map(e => Math.round(e.getBoundingClientRect().right));
      settleDraws();
      check('every row\'s step ends at one right edge; the age is in the tooltip, in words, and takes no column (G-28)', [new Set(rights('.wn-step')).size, $all('#wsnav .wn-ago').length, $all('#wsnav .wn-row').some(r => /Last active |Active just now/.test(r.title))], [1, 0, true]);
      // (a row named by words: a ticket's key is whole or not at all, W119d)
      check('W117b K5: a Tree row\'s name and a section\'s, too long for them, are cut where a word ends',
        [await WORDCUT.fill($1('#wsnav'), $1('#wsnav .wn-row .wn-name:not(.wclip-whole)'), 'Remind customers of overdue invoices by email before the statement closes for the month'), await WORDCUT.fill($1('#wsnav'), $1('#wsnav .wn-sname'), 'Remind customers of overdue invoices by email before the statement closes for the month')], [{ wclip: true, mid: [], cut: true }, { wclip: true, mid: [], cut: true }]);
      check('a group\'s head carries its count and no second badge', [!!$1('#wsnav .wn-shead[data-sec="w1"] .wn-sneed'), $1('#wsnav .wn-shead[data-sec="w1"] .wn-scount').textContent], [false, '1']);
      row(P.web).click();
      await until(() => S.pid === 'web');
      check('a click on a row opens its workspace', [CB.ws.shown(), row(P.web).classList.contains('active'), row(P.a12).classList.contains('active')], [P.web, true, false]);
      $1('#wsnav .wn-dash').click();
      await until(() => CB.ws.shown() === '#dashboard');
      const paneW = $1('#wsnav').offsetWidth;
      check('the Home row shows a top tab beside the pane, which stays', [$1('#wsnav .wn-dash').classList.contains('active'), shown($1('#dash')), row(P.web).classList.contains('here'), Math.round($1('#dash').getBoundingClientRect().left), paneW > 0],
        [true, true, true, paneW, true]);
      CB.ws.open(P.web);
      await until(() => !CB.dash.visible());

      $1('#wsnav .wn-shead[data-sec="w1"]').click();
      settleDraws();
      check('a click on a head folds it, kept for the next page', [tree()[0], JSON.parse(localStorage.getItem('cb.ws.treeShut'))], [['Exports', true, []], ['w1']]);
      $1('#wsnav .wn-shead[data-sec="w1"]').click();
      dragTo(row(P.nt), row(P.a12));
      settleDraws();
      check('dragging a workspace onto a group\'s row puts it there, before that row', tree(), [['Exports', false, ['nt-tidy-docs', 'ACME-12']], ['Ungrouped', false, ['web', 'ACME-14']]]);
      dragTo(row(P.nt), $1('#wsnav .wn-sec[data-sec=""] .wn-shead'));
      check('dragging it onto Ungrouped takes it out', tree().map(s => s[2]), [['ACME-12'], ['web', 'ACME-14', 'nt-tidy-docs']]);
      const filter = $1('#wsnav .wn-filter');
      filter.value = 'signing'; filter.dispatchEvent(new Event('input'));
      check('the filter keeps the sections with a match', tree(), [['Ungrouped', false, ['ACME-14']]]);
      filter.value = ''; filter.dispatchEvent(new Event('input'));

      // ---- the Tree by epic
      const byBtn = $1('#wsnav .wn-by'), newGroupShown = () => shown($1('#wsnav .wn-head [data-act="new-group"]'));
      check('the Group by switch says the Tree is by groups', [byBtn.textContent, newGroupShown()], ['Groups ▾', true]);
      byBtn.click();
      check('it offers your groups or Jira\'s epics', menuRows(), ['✓My groupsDrag workspaces into them', 'EpicFrom Jira, sub-tasks under their story']);
      $all(MI).find(m => m.textContent.startsWith('Epic')).click();
      check('by epic: a section per epic, then Other; kept for the next page; no New group', [tree(), byBtn.textContent, localStorage.getItem('cb.ws.groupBy'), newGroupShown()],
        [[['Data portability', false, ['ACME-12', 'ACME-14']], ['Other', false, ['web', 'nt-tidy-docs']]], 'Epics ▾', '"epic"', false]);
      const eh = $1('#wsnav .wn-shead[data-sec="e:ACME-1"]');
      check('an epic\'s head: its tint, name, number without the project, count, no badge of its own, its children done on hover', [!!eh.querySelector('.wn-swatch'), eh.querySelector('.wn-sname').textContent, eh.querySelector('.wn-skey').textContent, eh.querySelector('.wn-scount').textContent, !!eh.querySelector('.wn-sneed'), eh.querySelector('.wn-sprog').textContent, getComputedStyle(eh.querySelector('.wn-sprog')).display, /^var\(--g-/.test(eh.parentNode.style.getPropertyValue('--gc').trim())],
        [true, 'Data portability', '1', '2', false, '2/5', 'none', true]);
      const prow = $1('#wsnav .wn-prow');
      check('a sub-task sits indented under a head of its story, which has no workspace', [$all('#wsnav .wn-sec[data-sec="e:ACME-1"] .wn-rows > *').map(n => n.dataset.path ? n.dataset.path.split('/').pop() + (n.classList.contains('sub') ? ' (sub)' : '') : '^' + n.dataset.key), prow.textContent],
        [['ACME-12', '^ACME-13', 'ACME-14 (sub)'], 'ACME-13Key management']);
      check('by epic the rows do not drag', [row(P.a12).getAttribute('draggable')], ['false']);
      dragTo(row(P.nt), row(P.a12));
      check('a drag moves nothing', [tree().map(s => s[2]), CB.ws.groups.list()[0].paths], [[['ACME-12', 'ACME-14'], ['web', 'nt-tidy-docs']], [P.a12]]);
      check('Ctrl+Alt+[ ] follow the epics\' order', CB.wsTree.order(), [P.a12, P.a14, P.web, P.nt]);
      $1('#wsnav .wn-shead[data-sec="e:ACME-1"] .wn-smore').click();
      // a lone section keeps Move up and Move down off, why their second line (w127b)
      check('an epic\'s menu: Details, Open in Jira, Move up and down off, Close All', menuRows(), ['Details…', 'Open in Jira', 'Move upAlready first', 'Move downAlready last', 'Close all']);
      hideMenu();
      filter.value = 'portability'; filter.dispatchEvent(new Event('input'));
      check('the filter finds a workspace by its epic', tree(), [['Data portability', false, ['ACME-12', 'ACME-14']]]);
      filter.value = ''; filter.dispatchEvent(new Event('input'));
      $1('#wsnav .wn-shead[data-sec="e:ACME-1"]').click();
      settleDraws();
      check('an epic\'s section folds, kept beside the groups\' folds', [tree()[0], JSON.parse(localStorage.getItem('cb.ws.treeShut'))], [['Data portability', true, []], ['e:ACME-1']]);
      $1('#wsnav .wn-shead[data-sec="e:ACME-1"]').click();
      byBtn.click();
      $all(MI).find(m => m.textContent.startsWith('My groups')).click();
      check('back to My groups: the groups again, and New group', [tree().map(s => s[0]), newGroupShown(), localStorage.getItem('cb.ws.groupBy')], [['Exports', 'Ungrouped'], true, '"groups"']);

      const grip = $1('#wsnav .wn-resize'), x0 = grip.getBoundingClientRect().left + 3;
      mouse(grip, 'mousedown', { clientX: x0 });
      dispatchEvent(new MouseEvent('mousemove', { clientX: x0 + 100 }));
      dispatchEvent(new MouseEvent('mouseup', { clientX: x0 + 100 }));
      settleDraws();
      check('dragging its edge resizes it, kept for the next page', [$1('#wsnav').offsetWidth, JSON.parse(localStorage.getItem('cb.ws.navW'))], [380, 380]);
      grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      settleDraws();
      check('a double-click on the edge gives back its width', $1('#wsnav').offsetWidth, 280);
      $1('#wsnav .wn-head [data-act="fold"]').click();
      settleDraws();
      check('its fold button folds it to the rail (rail.js), kept for the next page', [$1('#wsnav').classList.contains('folded'), $1('#wsnav').offsetWidth, shown($1('#wsnav .wn-rail')), shown($1('#wsnav .wn-pane')), localStorage.getItem('cb.ws.navShut'), $1('#wsnav .wn-rail > .rail').firstElementChild.dataset.rail],
        [true, 76, true, false, 'true', 'home']); // r16: 40px tiles, the badge's half beside them
      check('folded, the rail has an avatar per workspace shown', $all('#wsnav .rail .av').length, CB.inventory.all().filter(i => !i.hidden && !i.parked).length);
      key('KeyW', { ctrlKey: true, altKey: true });
      settleDraws();
      check('Ctrl+Alt+W unfolds it, the filter focused', [$1('#wsnav').classList.contains('folded'), $1('#wsnav').offsetWidth, document.activeElement === filter], [false, 280, true]);

      row(P.web).click();
      await until(() => S.pid === 'web');
      key('BracketRight', { ctrlKey: true, altKey: true });
      await until(() => S.pid === 'acme-14' || S.pid === 'nt-tidy-docs');
      const stepped = [CB.ws.shown()];
      key('BracketRight', { ctrlKey: true, altKey: true });
      await until(() => S.pid === 'nt-tidy-docs');
      check('Ctrl+Alt+] steps through the Tree\'s rows', [...stepped, CB.ws.shown()], [P.a14, P.nt]);

      // ---- closing from the Tree
      row(P.web).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      settleDraws();
      check('a row has a ✕ for the pointer, over its right end; the open row shows none until then', [!!row(P.web).querySelector('.wn-close'), getComputedStyle(row(P.web).querySelector('.wn-close')).position, getComputedStyle(row(P.nt).querySelector('.wn-close')).display], [true, 'absolute', 'none']);
      row(P.web).querySelector('.wn-close').click();
      check('its ✕ closes the workspace, the row going', [tree().map(s => s[2]), CB.ws.list().some(t => t.path === P.web), CB.ws.shown()], [[['ACME-12'], ['ACME-14', 'nt-tidy-docs']], false, P.nt]);
      row(P.a14).dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
      settleDraws();
      check('a middle-click closes one too, hiding it from the rail', [tree().map(s => s[2]), CB.inventory.get(P.a14).hidden, !!$1('#wsnav .wn-sec[data-sec="~hidden"]')], [[['ACME-12'], ['nt-tidy-docs']], true, true]);
      row(P.a12).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const rowMenu = menuRows();
      row(P.a12).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      $1(`#wsnav .rail .av[data-path="${P.a12}"]`) && $1(`#wsnav .rail .av[data-path="${P.a12}"]`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const railMenu = $1(`#wsnav .rail .av[data-path="${P.a12}"]`) ? menuRows() : rowMenu;
      row(P.a12).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      check('a row\'s menu is the workspace\'s one menu, its avatar\'s: Open, Ticket details, Park, Close and the rest (Z4-09)',
        [rowMenu[0], ['Ticket details', 'Park', 'Close'].filter(l => !rowMenu.some(r => r.startsWith(l))), JSON.stringify(rowMenu) === JSON.stringify(railMenu)], ['Open', [], true]);
      $all(MI).find(m => m.textContent.startsWith('Close')).click();
      await until(() => !!$1('#wsnav .wn-sec[data-sec="w1"] .wn-erow'), 3000); // drawn on the next frame (CB.draws)
      check('Close closes it; its group says how many it closed', [tree().map(s => s[2]), $1('#wsnav .wn-sec[data-sec="w1"] .wn-erow').textContent], [[[], ['nt-tidy-docs']], '1 closed: ⋯ › Open All']);
      $1('#wsnav .wn-sec[data-sec="w1"] .wn-smore').click();
      check('the group\'s menu opens and closes all of it', menuRows(), ['Rename…', 'Colour', 'Move upAlready first', 'Move downAlready last', 'Open all', 'Close all', 'Delete group']);
      $all(MI).find(m => m.textContent === 'Open all').click();
      await until(() => S.pid === 'acme-12');
      check('Open All brings the group\'s workspaces back', tree().map(s => s[2]), [['ACME-12'], ['nt-tidy-docs']]);
      CB.ws.open(P.web, { activate: false }); CB.ws.open(P.a14, { activate: false });
      CB.inventory.hide(P.a14, false); // shown in the rail again: the Grid lists what the rail lists
      await until(() => tree()[1][2].length === 3);

      // ---- reordering the groups
      const made2 = CB.ws.groups.edit(null, [P.nt]);
      await until(() => $1('.ws-gdialog'));
      $1('.ws-gdialog .ws-gin').value = 'Docs';
      $1('.ws-gdialog .ok').click();
      const id2 = await made2;
      frame();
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
      frame();
      check('Alt+Up moves a group up, the keyboard staying on its head', [names(), document.activeElement === head(id2)], [['Docs', 'Exports', 'Ungrouped'], true]);
      key('ArrowUp', { altKey: true }, head(id2));
      frame();
      check('Alt+Up at the top moves nothing', names(), ['Docs', 'Exports', 'Ungrouped']);
      head(id2).querySelector('.wn-smore').click();
      check('the top group\'s menu offers Move Down; Move Up is off, "Already first" (w127b)', menuRows().filter(t => t.startsWith('Move')), ['Move upAlready first', 'Move down' + wbutil.keyLabel('Alt+Down', /Mac|iPhone|iPad/.test(navigator.platform || ''))]);
      $all(MI).find(m => m.textContent.startsWith('Move down')).click();
      frame();
      check('Move Down moves it down', names(), ['Exports', 'Docs', 'Ungrouped']);
      CB.ws.groups.remove(id2);
      await until(() => tree().length === 2);

      $1('#wsnav .wn-head [data-act="settings"]').click();
      await until(() => $1('.st-dialog'));
      $1('.st-dialog .st-nav[data-nav="tabs"]').click();
      CB.settings.close(); // Settings' one exit is Back / Esc (A1-44), which close() is
      settleDraws();
      check('Settings back to Tabs: the strip again, the pane gone, the workspaces open in the Tree have tabs', [CB.ws.nav(), shown($1('#wsnav')), shown($1('#wsbar')), strip(), !!$1('.st-dialog')],
        ['tabs', false, true, ['nt-tidy-docs', 'chip:Exports · 1 needs you', 'ACME-12 [g]', 'ACME-14', 'web'], false]);
      check('back to Tabs, the anvil heads the strip as its Home tab, the search and the gear at its end', [$1('#wsbar').firstElementChild === $1('#wsbar .ws-dash[data-anvil-home]'), drawn($1('#wsbar .ws-dash .anvil-mark')), drawn($1('#wsbar .ws-search[data-search]')), drawn($1('#wsbar .ws-gear'))], [true, true, true, true]);

      // ---- grouped by epic: Settings, the strip and the Grid
      $1('#wsbar .ws-gear').click();
      await until(() => $1('.st-dialog'));
      const bys = () => $all('.st-dialog .st-by').map(b => `${b.dataset.by}${b.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`);
      check('Settings offers grouping by your groups or by epic', bys(), ['groups ✓', 'epic']);
      $1('.st-dialog .st-by[data-by="epic"]').click();
      check('picking Epic groups the strip by epic at once, kept for the next page', [CB.ws.groupBy(), localStorage.getItem('cb.ws.groupBy'), bys(), strip()],
        ['epic', '"epic"', ['groups', 'epic ✓'], ['nt-tidy-docs', 'chip:ACME-1 · 2 needs you', 'ACME-12 [g]', 'ACME-14 [g]', 'web']]);
      CB.settings.close(); // Settings' one exit is Back / Esc (A1-44), which close() is
      const echip = () => $1('#wsbar .ws-gchip[data-gchip="e:ACME-1"]');
      check('an epic\'s chip wears its tint and tells its summary', [/^var\(--g-/.test(echip().style.getPropertyValue('--gc').trim()), echip().title.split('\n')[0]], [true, 'Epic ACME-1: Data portability: 2 tabs, sessions waiting, 2 of 5 children done']);
      echip().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      settleDraws();
      check('a click on it collapses its tabs, kept for the next page', [echip().classList.contains('shut'), localStorage.getItem('cb.ws.epicShut'), $all('#wsbar .ws-tab.ws-hidden').length > 0], [true, '["e:ACME-1"]', true]);
      echip().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      echip().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      check('its menu: Details, Open in Jira, Collapse, Close, and back to your groups', menuRows(), ['Details…', 'Open in Jira', 'Collapse', 'Close epic\'s tabs', 'Group tabs by my groups']);
      hideMenu();

      CB.ws.setNav('grid');
      CB.overview.show();
      await until(() => $all('#overview .ov-card').length === 4);
      const gsecs = () => $all('#overview .ov-sec').map(s => [s.querySelector('.ov-skey, .ov-sname').textContent, [...s.querySelectorAll('.ov-key')].map(k => k.textContent)]);
      check('the Grid by epic: a section per epic, then Other', [gsecs(), $1('#overview .ov-by').textContent], [[['ACME-1', ['ACME-12', 'ACME-14']], ['Other', ['web', 'nt-tidy-docs']]], 'Epics ▾']);
      check('an epic\'s head: its summary, who needs you, its children done; a sub-task\'s card names its story',
        [$1('#overview .ov-stitle').textContent, $1('#overview .ov-sneed').textContent, !!$1('#overview .ov-sprog'), card('ACME-14').querySelector('.ov-parent').textContent, !!card('ACME-12').querySelector('.ov-parent')],
        ['Data portability', '2 need you', true, '↳ ACME-13 Key management', false]);
      check('each section\'s "need you" is the You chip\'s count of its cards, as the strip\'s epic chip says (M3)',
        $all('#overview .ov-sec').map(sec => [+((sec.querySelector('.ov-sneed') || {}).textContent || '0').split(' ')[0], [...sec.querySelectorAll('.ov-card')].filter(c => steputil.placeOf(CB.inventory.get(c.dataset.path)) === 'you').length]),
        [[2, 2], [1, 1]]);
      check('Ctrl+Alt+[ ] follow the Grid\'s sections', CB.overview.order(), [P.a12, P.a14, P.web, P.nt]);
      card('ACME-12').focus();
      key('ArrowDown', {}, card('ACME-12'));
      check('Down goes to the next section\'s row', document.activeElement.dataset.path, P.web);
      key('ArrowUp', {}, document.activeElement);
      check('Up comes back', document.activeElement.dataset.path, P.a12);
      $1('#overview .ov-by').click();
      $all(MI).find(m => m.textContent.startsWith('My groups')).click();
      await until(() => gsecs()[0] && gsecs()[0][0] === 'Exports');
      check('by your groups the Grid has a section per group, then Ungrouped', [gsecs(), CB.ws.groupBy()], [[['Exports', ['ACME-12']], ['Ungrouped', ['web', 'ACME-14', 'nt-tidy-docs']]], 'groups']);
      { // M2: one list for the tabs, the chips, the tiles and the cards, a review asked of you with no space yet in it
        CB.ws.setScope('all');
        CB.inventory.addSource('m2', () => ({ items: [{ path: '/review/acme-app-12', kind: 'review-request', key: 'acme/app#12', name: 'acme/app#12', title: 'Fix the cache', state: 'you' }], asks: [] }));
        CB.inventory.refresh();
        const tab = () => +$1('#overview .ws-scope[data-scope="all"] .ws-scount').textContent, chipSum = () => $all('#overview .ov-chip > span').reduce((n, x) => n + +x.textContent, 0);
        await until(() => tab() === 5);
        const cardsN = $all('#overview .ov-card').length, rr = $1('#overview .ov-card[data-path="/review/acme-app-12"]');
        $1('#overview .ov-view[data-view="map"]').click();
        await until(() => $all('#overview .mv-tile').length === 5);
        check('All counts what is drawn: the All tab, the chips\' sum, the tiles and the cards are one number, a review with no space yet among them (M2)',
          [tab(), chipSum(), $all('#overview .mv-tile').length, cardsN, rr && rr.querySelector('.ov-key').textContent, rr && rr.querySelector('.ov-kind').textContent], [5, 5, 5, 5, 'acme/app#12', overviewutil.KINDS.review]);
        $1('#overview .ov-view[data-view="cards"]').click();
        CB.inventory.addSource('m2', () => ({ items: [], asks: [] }));
        CB.inventory.refresh();
        await until(() => tab() === 4);
      }
      { // Motion (MO-map-1 to 6): a live change moves what it changes at once in the DOM and eases from
        // the old look (CB.motion); a first paint and reduced motion only change. Changes go through the
        // page's own path: an inventory source, the filter, a section's head. Animations are finished, never waited on.
        const own = () => document.getAnimations().filter(a => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition) && a.playState !== 'finished');
        const durs = el => (el ? el.getAnimations().filter(a => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).map(a => a.effect.getTiming().duration).sort((a, b) => a - b) : null);
        const endAll = () => { for (const a of document.getAnimations()) a.finish(); };
        let mo = { items: [], asks: [] };
        CB.inventory.addSource('mo', () => mo);
        const RR = { path: '/review/acme-app-77', kind: 'review-request', key: 'acme/app#77', name: 'acme/app#77', title: 'Bump the cache', state: 'you' };
        const RR2 = { ...RR, path: '/review/acme-app-78', key: 'acme/app#78', name: 'acme/app#78' };
        const PARK = { path: '/home/me/ws/nt-mo-park', kind: 'nt', key: 'nt-mo-park', name: 'nt-mo-park', parked: true };
        const allN = () => $1('#overview .ws-scope[data-scope="all"] .ws-scount'), head = $1('#overview .ov-head'), chipRow = $1('#overview .ov-chips'), sheet = $1('#overview .ov-sheet');
        CB.overview.hide();
        CB.overview.show();
        check('MO: the Map shown draws at once, nothing moving on its first paint', own().length, 0);
        CB.motion.reduced(false);
        try {
          // the sheet just wide enough for the head on one line, so one more chip takes the chips to a line of their own
          const cs = getComputedStyle(head), gap = parseFloat(cs.columnGap) || 0, parts = [...head.children].filter(c => c.getClientRects().length && !c.classList.contains('ov-spacer'));
          const w = c => (c === chipRow ? [...c.children].reduce((n, x) => n + x.getBoundingClientRect().width, 0) + (parseFloat(getComputedStyle(c).columnGap) || 0) * (c.children.length - 1)
            : c.classList.contains('ov-filter') ? parseFloat(getComputedStyle(c).minWidth) : c.getBoundingClientRect().width);
          const need = parts.reduce((n, c) => n + w(c), 0) + gap * (parts.length - 1) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 2;
          Object.assign(sheet.style, { flex: 'none', width: Math.ceil(need + 20) + 'px' });
          CB.overview.layoutHead();
          const n0 = +allN().textContent, below0 = head.classList.contains('chips-below');
          mo = { items: [RR, PARK], asks: [] };
          CB.inventory.refresh();
          const youN = $1('#overview .ov-chip[data-filter="you"] > span'), park = $1('#overview .ov-chip[data-filter="parked"]'), rr = $1('#overview .ov-card[data-path="/review/acme-app-77"]');
          check('MO-map-1, 4: the All tab and the You chip cross-fade to their new numbers (--motion-fade), the Parked chip grows in by its width, the new card\'s section comes in (--motion-fast); the DOM is final at once',
            [allN().textContent, durs(allN()), durs(youN), durs(park), durs(rr.closest('.ov-sec'))], [String(n0 + 2), [100], [100], [120, 170], [120]]);
          check('MO-map-2: the chip row taking a line of its own eases the head\'s height (--motion-size) and fades the chips in there, no chip flying',
            [below0, head.classList.contains('chips-below'), durs(head), durs(chipRow)], [false, true, [170], [120]]);
          endAll();
          const ungrouped = () => $1('#overview .ov-sec[data-sec=""]'), need0 = ungrouped().querySelector('.ov-sneed').textContent;
          mo = { items: [RR, PARK], asks: [{ id: 'mo-n', kind: 'question', title: 'Keep the old docs?', workspace: P.nt, state: 'open' }] };
          CB.inventory.refresh();
          const needEl = ungrouped().querySelector('.ov-sneed');
          check('a section head\'s "need you" cross-fades to its new words (--motion-fade), the section kept; its words final at once',
            [need0, needEl.textContent, durs(needEl).includes(100)], ['2 need you', '3 need you', true]);
          endAll();
          mo = { items: [RR, PARK], asks: [] };
          CB.inventory.refresh();
          endAll();
          const filter = $1('#overview .ov-filter');
          filter.value = 'ACME';
          filter.dispatchEvent(new Event('input', { bubbles: true }));
          const real = $all('#overview .ov-card:not(.mo-ghost)'), ghosts = $all('#overview .ov-card.mo-ghost');
          check('MO-map-6: filtering, the cards it drops leave as ghosts no one can click (--motion-fast), those it keeps move up (--motion-size); the cards are the filtered ones at once',
            [real.map(c => c.querySelector('.ov-key').textContent), ghosts.length > 0 && ghosts.every(g => g.inert && durs(g).includes(120)), real.some(c => durs(c).includes(170))], [['ACME-12', 'ACME-14', 'acme/app#77'], true, true]);
          endAll();
          filter.value = '';
          filter.dispatchEvent(new Event('input', { bubbles: true }));
          endAll();
          $1('#overview .ov-view[data-view="map"]').click();
          { // the switch itself cross-fades the two views (W63); inside the new one nothing moves
            const mapV = $1('#overview .ov-map'), copy = $1('#overview .ov-body.mo-copy');
            check('MO-map-3: the switch to the Map cross-fades the views (--motion-fast): the Cards leave as a still copy no one can click, the Map fades in; inside it, a first paint: nothing moves',
              [durs(mapV), !!copy && copy.inert && copy.getAttribute('aria-hidden'), durs(copy), own().filter(a => a.effect.target !== mapV && a.effect.target !== copy).length], [[120], 'true', [120], 0]);
            endAll();
          }
          const area = () => $1('#overview .mv-tile[data-path="/review/acme-app-77"]').closest('.mv-area'), n1 = area().querySelector('.mv-n').textContent;
          mo = { items: [RR, RR2, PARK], asks: [] };
          CB.inventory.refresh();
          const t2 = $1('#overview .mv-tile[data-path="/review/acme-app-78"]');
          check('MO-map-3: a workspace coming into an area: its tile comes in (--motion-fast), the area\'s count cross-fades (--motion-fade); the tile is in its area at once',
            [!!t2 && t2.closest('.mv-area') === area(), durs(t2), area().querySelector('.mv-n').textContent, durs(area().querySelector('.mv-n'))], [true, [120], String(+n1 + 1), [100]]);
          endAll();
          $1('#overview .ov-view[data-view="cards"]').click();
          {
            const bodyV = $1('#overview .ov-body:not(.mo-copy)'), copy = $1('#overview .ov-map.mo-copy');
            check('MO-map-3: the switch back to the Cards cross-fades the same way, the cards inside a first paint',
              [durs(bodyV), !!copy && copy.inert, durs(copy), own().filter(a => a.effect.target !== bodyV && a.effect.target !== copy).length], [[120], true, [120], 0]);
            endAll();
          }
          sheet.style.flex = ''; sheet.style.width = '';
          CB.ws.setNav('tree');
          CB.overview.hide();
          await until(() => !!row(P.nt));
          endAll();
          const pill = () => row(P.nt).querySelector('.wn-step'), word0 = pill().textContent, ntRow = row(P.nt);
          const foldName = () => $1('#wsnav .wn-shead[data-sec="~parked"] .wn-sname'), fold0 = foldName().textContent;
          mo = { items: [RR, RR2, PARK, { ...PARK, path: '/home/me/ws/nt-mo-park2', key: 'nt-mo-park2', name: 'nt-mo-park2' }], asks: [{ id: 'mo-q', kind: 'question', title: 'Retry the upload?', workspace: P.nt, state: 'open' }] };
          CB.inventory.refresh();
          frame();
          check('the Parked fold\'s head cross-fades its count to the new words (--motion-fade), the head kept', [fold0, foldName().textContent, durs(foldName()).includes(100)], ['Parked 1', 'Parked 2', true]);
          check('MO-map-5: a row\'s step changing keeps the row, its pill easing its width (--motion-size) and its words fading in (--motion-fast); the new words at once',
            [row(P.nt) === ntRow, pill().textContent !== word0, durs(pill()), durs(pill().firstElementChild)], [true, true, [170], [120]]);
          endAll();
          const secOf = () => row(P.nt).closest('.wn-sec'), sec = secOf(), rows = sec.querySelector('.wn-rows'), n = rows.querySelectorAll('.wn-row').length;
          sec.querySelector('.wn-shead').click();
          settleDraws();
          check('MO-map-5: folding a section: its rows leave as ghosts while its rows\' box eases its height to none (--motion-size); no row of it is left at once',
            [rows.querySelectorAll('.wn-row:not(.mo-ghost)').length, rows.querySelectorAll('.wn-row.mo-ghost').length, durs(rows).includes(170)], [0, n, true]);
          endAll();
          sec.querySelector('.wn-shead').click();
          settleDraws();
          check('MO-map-5: unfolding it: its rows come back in as its box grows', [rows.querySelectorAll('.wn-row:not(.mo-ghost)').length, durs(rows).includes(170), durs(row(P.nt)).includes(120)], [n, true, true]);
          endAll();
          CB.motion.reduced(true);
          mo = { items: [], asks: [] };
          CB.inventory.refresh();
          sec.querySelector('.wn-shead').click();
          sec.querySelector('.wn-shead').click();
          settleDraws();
          check('MO: under reduced motion the same changes only change: no animation, the step and the rows final', [own().length, pill().textContent, rows.querySelectorAll('.wn-row:not(.mo-ghost)').length], [0, word0, n]);
        } finally { CB.motion.reduced(null); }
        CB.inventory.addSource('mo', () => ({ items: [], asks: [] }));
        CB.inventory.refresh();
        CB.ws.setNav('grid');
      }
      CB.overview.hide();
      await closeFades('closing the Map fades a still copy out; the Map hides at once', async () => { CB.overview.show(); await until(() => CB.overview.view() === 'grid' && !!$1('#overview:not(.hidden)')); }, () => CB.overview.hide(), '#overview:not(.hidden)', ':has(.ov-sheet)');
      CB.ws.setNav('tabs');
      check('w133c: every titled element shown at the end shows its tooltip in the app popover', await tipSweep(document), []);
      check('the page threw no error', ERRORS, []);
    } catch (err) { OUT.error = String((err && err.stack) || err); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
  });
})();
