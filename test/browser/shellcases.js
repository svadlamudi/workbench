'use strict';
// shellcases.js: the browser test of the shell (shell.html, run.mjs) on shellstub.js's workspaces:
// the top tabs and their white underline, the status bar with ? last on every view, the rail, the
// keys that open each slot's panes, a maximized pane between the strips, each slot's ⤢ and – and a
// double-click on its head, the slots each workspace keeps, one primary at most, and the gear, the
// search box and ? opening Settings, the palette and Help. It writes {cases: [{label, ok, got, want}],
// error} into #out.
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
  const $$ = s => [...document.querySelectorAll(s)];
  const seen = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const box = s => { const r = $1(s).getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) }; };
  const key = (code, mods = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { code, key: code.replace(/^Digit/, ''), bubbles: true, cancelable: true, ...mods }));
  const slots = () => Object.fromEntries(['left', 'right', 'bottom'].map(s => [s, CB.panes.visible(s) ? CB.panes.active(s) : null]));
  const maxed = () => ['left', 'right', 'bottom'].find(s => CB.panes.maximized(s)) || null;
  const head = slot => $1(`.pane-head[data-slot="${slot}"]`);
  const sel = () => $$('#homeTabs .tab[aria-selected="true"]').map(b => b.dataset.tab);
  // the way back: first in the Home area's tab row on a view, first in the header's first line in a workspace
  const back = () => $1('#homeTabs [data-back], #wsheadLine1 [data-back]');
  const colourOf = css => { const e = document.createElement('i'); e.style.background = css; document.body.append(e); const c = getComputedStyle(e).backgroundColor; e.remove(); return c; };
  // spy swaps obj[name] for a recorder and answers what it recorded
  const spy = (obj, name) => { const calls = []; obj[name] = (...a) => { calls.push(a); }; return calls; };

  addEventListener('DOMContentLoaded', async () => {
    try {
      const { P } = OV;
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');

      CB.shell.tabs.show('home');
      await until(() => CB.dash.visible());
      check('Home is the selected top tab, a fill with a white hairline', [sel(), getComputedStyle($1('#homeTabs .tab[aria-selected="true"]')).boxShadow.replace(/color\(srgb 1 1 1 \/ ([\d.]+)\)/g, 'rgba(255, 255, 255, $1)').includes('rgba(255, 255, 255, 0.17)')], [['home'], true]);
      $1('#homeTabs [data-tab="board"]').click();
      await until(() => CB.dash.view() === 'board');
      check('the Board tab shows the board', [sel(), CB.dash.view()], [['board'], 'board']);
      $1('#homeTabs [data-tab="envs"]').click();
      await until(() => CB.shell.tabs.current() === 'envs');
      check('Environments is selected', sel(), ['envs']);
      const letter = k => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); return CB.shell.tabs.current(); };
      check('T, Q and B typed on a top-tab view move the tabs', ['t', 'q', 'b', 'q'].map(letter), ['home', 'envs', 'board', 'envs']);
      $1('#homeTabs [data-tab="home"]').click();
      await until(() => CB.shell.tabs.current() === 'home');
      {
        // the top tabs are a tablist: one tab stop, the arrows, Home and End move the focus along them,
        // round at the ends, the view staying; Enter opens the one focused (Z4-15)
        const tabEls = () => [...document.querySelectorAll('#homeTabs [data-tab]')];
        const at = () => (document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.tab : '');
        const press = k => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
        const row = tabEls().map(t => t.dataset.tab);
        $1('#homeTabs [data-tab="home"]').focus();
        const stops = tabEls().filter(t => t.tabIndex === 0).map(t => t.dataset.tab);
        const walk = [];
        for (const k of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'End', 'ArrowRight', 'Home', 'ArrowLeft']) { press(k); walk.push(at()); }
        const stayed = CB.shell.tabs.current();
        press('Home'); press('ArrowRight');
        const to = at();
        document.activeElement.click();
        await until(() => CB.shell.tabs.current() === to);
        check('the top tabs: one tab stop, the selected; ← → Home End move the focus along them, round at the ends, the view staying; a press then opens the one focused (Z4-15)',
          [stops, walk, stayed, CB.shell.tabs.current()], [['home'], [row[1], row[2], row[1], row.at(-1), row[0], row[0], row.at(-1)], 'home', row[1]]);
        $1('#homeTabs [data-tab="home"]').click();
        await until(() => CB.shell.tabs.current() === 'home');
      }
      {
        // flake-c: the top tabs drawn again while one has the keyboard (a badge's count, the order)
        // keep it there with the tab stop: the same markup is not drawn again, new markup gives the
        // focus back to the same tab
        const tabEls = () => [...document.querySelectorAll('#homeTabs [data-tab]')];
        const at = () => (document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.tab || '' : '');
        const stops = () => tabEls().filter(t => t.tabIndex === 0).map(t => t.dataset.tab);
        const press = k => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
        const row = tabEls().map(t => t.dataset.tab), orderWas = CB.prefs.get('ui.order.views', null);
        $1('#homeTabs [data-tab="home"]').focus();
        press('ArrowRight'); press('ArrowRight');
        const on = at(), el = document.activeElement;
        CB.shell.tabs.refresh();
        const same = [at(), document.activeElement === el, stops()];
        CB.prefs.set('ui.order.views', [...row].reverse());
        const moved = [tabEls().map(t => t.dataset.tab).join(), at(), stops()];
        if (orderWas == null) CB.prefs.reset('ui.order.views'); else CB.prefs.set('ui.order.views', orderWas);
        check('flake-c: the top tabs drawn again while one has the keyboard keep it on that tab with the tab stop, the same markup or new',
          [same, moved], [[row[2], true, [row[2]]], [[...row].reverse().join(), row[2], [row[2]]]]);
        $1('#homeTabs [data-tab="home"]').click();
        await until(() => CB.shell.tabs.current() === 'home');
      }
      {
        // o-a11y r3: seg.js (every other tablist's keys) leaves the top tabs to shell.js: ↓ ↑ and
        // ⇧→ do nothing on a row that runs left to right, and → moves one tab, not two
        const at = () => (document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.tab : '');
        const press = (k, shiftKey = false) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, shiftKey, bubbles: true, cancelable: true }));
        const row = [...document.querySelectorAll('#homeTabs [data-tab]')].map(t => t.dataset.tab);
        $1('#homeTabs [data-tab="home"]').focus();
        const got = [];
        for (const [k, sh] of [['ArrowDown'], ['ArrowUp'], ['ArrowRight', true], ['ArrowRight']]) { press(k, sh); await sleep(30); got.push([at(), CB.shell.tabs.current()]); }
        check('the top tabs: ↓ ↑ ⇧→ leave the focus and the view; → moves the focus one tab and opens nothing (seg.js keeps off shell.js\'s row)',
          got, [['home', 'home'], ['home', 'home'], ['home', 'home'], [row[1], 'home']]);
        $1('#homeTabs [data-tab="home"]').click();
        await until(() => CB.shell.tabs.current() === 'home');
      }

      check('under reduced motion the crumbs empty for Home with no animation (MO-chrome-12)', [$1('#sbCrumbs').textContent, $1('#sbCrumbs').getAnimations().length], ['', 0]);
      $1('#sbRemote').classList.remove('hidden');
      const right = $$('#statusbar .sb-right > *').filter(seen);
      check('the status bar shows on Home with ? last and nothing for crumbs', [seen($1('#statusbar')), right[right.length - 1].id, $1('#sbCrumbs').textContent, seen($1('#sbCrumbs'))], [true, 'sbHelp', '', false]);
      check('on Home the bar keeps only ⌘K and Help (and the connection while it is down); Remote is the workspace\'s (W59-5)',
        right.map(e => e.id).filter(id => id !== 'sbConn'), ['sbSearch', 'sbHelp']);
      const hidden = ['sbCrumbs', 'sbPos', 'sbEol', 'sbEnc', 'sbIndent', 'sbState', 'sbGopls', 'sbLink', 'sbGit', 'sbRemote'];
      const displayed = () => hidden.filter(id => $1('#' + id) && getComputedStyle($1('#' + id)).display !== 'none');
      check('Remote, when on, waits for a workspace: Home has no room for it (W59-5)', displayed(), []);
      $1('#sbRemote').classList.add('hidden');
      check('on Home too the page is exactly the window', $1('#app').scrollHeight - $1('#app').clientHeight, 0);
      check('the hidden workspace\'s file, index and git cells take no room on Home', [displayed(), $1('#statusbar').classList.contains('sb-cover'), Math.round(box('#statusbar').b - box('#statusbar').t), Math.min(...right.map(e => e.getBoundingClientRect().left)) >= innerWidth - 200, box('#sbHelp').r >= innerWidth - 12], [[], true, 22, true, true]);
      const bar = box('#homebar'), sb = box('#statusbar'), dash = box('#dash');
      check('there is no top bar: the view tabs are the Home area\'s first row, at the window\'s top, right of the rail',
        [!!$1('#topbar'), bar.t, bar.l, bar.r, box('#wsnav').t, $$('#homeTabs .tab').map(b => b.dataset.tab)], [false, 0, box('#wsnav').r, innerWidth, 0, ['home', 'board', 'envs', 'stats']]);
      check('a top-tab view spans from the rail to the right edge, between its tab row and the status bar, no strips or header',
        [dash.t, dash.b, dash.l, dash.r, seen($1('#wsnav .rail')), seen($1('#toolstrip')), seen($1('#rstrip')), seen($1('#wshead'))], [bar.b, sb.t, box('#wsnav').r, innerWidth, true, false, false, false]);
      check('at most one primary on Home', $$('.bp, .cseg.go').filter(seen).length <= 1, true);
      const hit = s => { const r = $1(s).getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && !!at.closest(s); };
      check('a mouse on Home reaches its tabs, the rail\'s search and gear, and the status bar\'s ⌘K hint before ?',
        [hit('#homeTabs [data-tab="board"]'), hit('#wsnav .rail [data-rail="search"]'), hit('#wsnav .rail-foot [data-rail="settings"]'), hit('#sbSearch'), right[right.length - 2].id, $1('#sbSearch').textContent], [true, true, true, true, 'sbSearch', '⌘K']);
      const railOrder = [...$1('#wsnav .rail').children].map(c => c.dataset.rail || c.className.split(' ')[0]);
      check('the rail leads with the anvil (Home, the neutral logo), the search under it, then the + tile (r16) over the first workspace; its foot holds the bell, the gear and the fold',
        [railOrder.slice(0, 5), seen($1('#wsnav .rail-home .anvil-mark')), getComputedStyle($1('#wsnav .rail-home .anvil-mark')).backgroundColor === colourOf('var(--logo-bg)'), [...$1('#wsnav .rail-foot').children].map(b => b.dataset.rail || (b.matches('[data-bell]') ? 'bell' : ''))],
        [['home', 'search', 'new', 'rail-div', 'rail-scroll'], true, true, ['bell', 'settings', 'unfold']]);

      // ---- the workspace bar on every view (D1 revised)
      const homeEntry = () => $1('#wsnav .rail-home');
      const viewBox = () => box(CB.shell.tabs.list().find(t => t.id === CB.shell.tabs.current()).legacy ? '#dash' : '#tabview');
      const onTabs = [];
      for (const id of ['home', 'board', 'envs', 'stats']) {
        CB.shell.tabs.show(id);
        await until(() => CB.shell.tabs.current() === id && seen(homeEntry()));
        onTabs.push([id, seen($1('#wsnav .rail')), viewBox().l === box('#wsnav').r, String(homeEntry().getAttribute('aria-current') === 'page'), sel()]);
      }
      check('every top tab keeps the rail on its left, the view right of it, the Home entry selected',
        onTabs, ['home', 'board', 'envs', 'stats'].map(id => [id, true, true, 'true', [id]]));
      const needsBadge = () => ($1('#homeTabs [data-tab="home"] .tab-badge') || {}).textContent || '';
      const homeBadge = () => (homeEntry().querySelector('.av-badge') || {}).textContent || '';
      await until(() => needsBadge() !== '' && homeBadge() !== '');
      check('the Home entry carries the Needs you count as an orange badge',
        [homeBadge(), homeBadge() === needsBadge(), getComputedStyle(homeEntry().querySelector('.av-badge')).backgroundColor === colourOf('var(--you)')],
        [String(CB.shell.home.badge().n), true, true]);
      check('the Home entry is a fill and a hairline when selected, never orange', [getComputedStyle(homeEntry()).boxShadow !== 'none', /255, 152, 0/.test(getComputedStyle(homeEntry()).boxShadow + getComputedStyle(homeEntry()).backgroundColor)], [true, false]);

      // ---- the anvil's card: the views one hover and one click away (D21)
      const pressOn = el => { for (const type of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 })); };
      const restOn = el => { const r = el.getBoundingClientRect(), at = { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; document.dispatchEvent(new MouseEvent('mousemove', at)); el.dispatchEvent(new MouseEvent('mouseover', at)); };
      const cardRows = () => $$('#hov1 .anv-row').map(r => r.dataset.anvil);
      CB.shell.tabs.show('home');
      await until(() => CB.shell.tabs.current() === 'home');
      restOn(homeEntry());
      await sleep(900);
      check('on a top view the anvil opens no card: the tabs beside it are the way to those views', CB.hoverCards.shown(), '');
      CB.ws.open(P.web);
      await until(() => !CB.dash.visible() && seen($1('#wshead')));
      restOn(homeEntry());
      await until(() => CB.hoverCards.shown() === 'anvil');
      check('in a workspace resting on the anvil lists the views, Settings last, none marked, each with its icon',
        [cardRows(), $$('#hov1 .anv-row[aria-current="page"]').map(r => r.dataset.anvil), $$('#hov1 .anv-row').every(r => !!r.querySelector('svg')), box('#hov1').l >= box('#wsnav .rail-home').r],
        [['home', 'board', 'envs', 'stats', 'settings'], [], true, true]);
      // the card reads at a look: a row a line, a CB.menu row's height; on its right only marks (a
      // number, an age), no words; the row in words is its tooltip and aria-label
      const said = Object.fromEntries(CB.anvilCard.rows().map(r => [r.id, r.line ? `${r.label}: ${r.line}` : r.label]));
      const rowH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--h-btn')) || 28;
      check('each row of the card is one line, as tall as a menu row, the card under 300px', [$$('#hov1 .anv-row').every(r => Math.abs(r.getBoundingClientRect().height - rowH) < 1), box('#hov1').r - box('#hov1').l <= 300], [true, true]);
      const marks = r => [...r.querySelectorAll('.anv-meta > :not(.anv-kbd)')].map(m => m.innerText.trim()).join(' ').split(/\s+/).filter(Boolean);
      check('no row says a sentence: right of its name are numbers and an age alone, and Settings\' key', $$('#hov1 .anv-row').flatMap(marks).filter(t => !/^\d+[mhd]?$/.test(t)), []);
      const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
      check('the Settings row shows its shortcut, ⌘, on the Mac, as a kbd at its right end, the only row with one',
        [$$('#hov1 .anv-kbd').map(k => [k.tagName, k.closest('.anv-row').dataset.anvil, k.textContent]), !!$1('#hov1 [data-anvil="settings"] .anv-meta > .anv-kbd:last-child')],
        [[['KBD', 'settings', MAC ? '⌘,' : 'Ctrl+,']], true]);
      check('a row with a key hint says its key to a screen reader as aria-keyshortcuts, the hint itself aria-hidden; a row without one has none',
        $$('#hov1 .anv-row').map(r => [r.dataset.anvil, r.getAttribute('aria-keyshortcuts'), !r.querySelector('.anv-kbd') || !!r.querySelector('[aria-hidden="true"] .anv-kbd')]),
        cardRows().map(id => [id, id === 'settings' ? (MAC ? 'Meta+,' : 'Control+,') : null, true]));
      check('each row carries the whole of it in words, as its tooltip and its aria-label', $$('#hov1 .anv-row').map(r => [r.dataset.anvil, r.title, r.getAttribute('aria-label')]),
        cardRows().map(id => [id, said[id], said[id]]));
      check('Home\'s words are a sentence there, and its glance the asks as the orange count badge, the colour the token\'s',
        [said.home.split(' ').length > 3, $$('#hov1 [data-anvil="home"] .anv-badge[data-tone="you"]').map(b => [b.textContent, getComputedStyle(b).backgroundColor === colourOf('var(--you)')])],
        [true, [[String(CB.shell.home.badge().n), true]]]);
      check('a state dot is the state\'s token', $$('#hov1 .anv-dot').every(d => getComputedStyle(d, '::before').backgroundColor === colourOf(`var(--${d.dataset.tone})`)), true);
      pressOn($1('#hov1 [data-anvil="board"]'));
      await until(() => CB.shell.tabs.current() === 'board');
      check('a press on a row switches to its view and closes the card', [CB.shell.tabs.current(), sel(), (CB.hoverCards.shown() ? 1 : 0)], ['board', ['board'], 0]);
      CB.ws.open(P.web);
      await until(() => !CB.dash.visible() && seen($1('#wshead')));
      restOn(homeEntry());
      await until(() => CB.hoverCards.shown() === 'anvil');
      const openSettings = CB.settings.open, fromCard = spy(CB.settings, 'open');
      const marked = $$('#hov1 .anv-row[aria-current="page"]').map(r => r.dataset.anvil);
      pressOn($1('#hov1 [data-anvil="settings"]'));
      CB.settings.open = openSettings;
      check('the card marks no view while a workspace shows, and its Settings row opens Settings', [marked, fromCard.length, (CB.hoverCards.shown() ? 1 : 0)], [[], 1, 0]);

      CB.shell.tabs.show('stats');
      await until(() => CB.shell.tabs.current() === 'stats');
      $1(`#wsnav .rail .av[data-path="${CSS.escape(P.web)}"]`).click();
      await until(() => S.pid === 'web' && !CB.dash.visible());
      check('one click on a workspace in the rail leaves the top tab for it', [S.pid, CB.shell.tabs.current(), CB.dash.visible()], ['web', '', false]);
      check('with a workspace active its header is the window\'s first line: no tab row, the Home entry unselected, the badge still on, search and gear on the rail',
        [seen($1('#homebar')), $$('#homeTabs .tab').length, $1('#homeTools').childElementCount, box('#wshead').t, String(homeEntry().getAttribute('aria-current') === 'page'), homeBadge() === String(CB.shell.home.badge().n), seen($1('#wsnav .rail [data-rail="search"]')), seen($1('#wsnav .rail [data-rail="settings"]'))],
        [false, 0, 0, 0, 'false', true, true, true]);
      homeEntry().click();
      await until(() => CB.shell.tabs.current() === 'stats');
      check('the Home entry brings back the top tab used last', [CB.shell.tabs.current(), sel(), localStorage.getItem('cb.shell.lastTab')], ['stats', ['stats'], '"stats"']);
      const letterKey = k => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); return [CB.shell.tabs.current(), String(homeEntry().getAttribute('aria-current') === 'page')]; };
      check('B on a top tab jumps to the Board, the Home entry kept selected', letterKey('b'), ['board', 'true']);

      // ---- a press on a workspace's avatar switches at once, before the click (r16d): the rail keeps
      // its drawing while the button is down, the click that follows switches no second time, and a
      // press that becomes a drag goes back to where it left
      {
        CB.ws.open(P.a12);
        await until(() => CB.ws.current() === P.a12 && !CB.shell.tabs.current());
        await sleep(100);
        const avOf = p => $1(`#wsnav .rail .av[data-path="${CSS.escape(p)}"]`);
        const down = (el, type) => { const b = el.getBoundingClientRect(); el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: b.left + 4, clientY: b.top + 4, button: 0, buttons: type === 'pointerdown' ? 1 : 0, pointerType: 'mouse', isPrimary: true })); };
        const switched = [];
        CB.on('workspace', ws => switched.push(ws && ws.path));
        const web = avOf(P.web);
        // r18: the press's handler only marks the avatar; the header names the workspace in the next
        // frame, and the switch comes after that frame is painted (cb:switch-ahead, just before it)
        let nextFrame = null;
        const offAhead = CB.on('switch-ahead', d => { nextFrame = [d.path, CB.ws.current(), $1('#wsheadLine1 .wh-key') ? $1('#wsheadLine1 .wh-key').textContent : '']; });
        down(web, 'pointerdown');
        const inHandler = [CB.ws.current(), web.getAttribute('aria-current'), web.dataset.cur];
        const now = CB.ws.current() === P.web || await until(() => CB.ws.current() === P.web, 3000);
        await sleep(100);
        const kept = avOf(P.web) === web && web.getAttribute('aria-current') === 'page';
        if (typeof offAhead === 'function') offAhead();
        check('a press marks its avatar at once and switches nothing in its handler; the next frame\'s header names the workspace, before the switch (r18)',
          [inHandler, nextFrame], [[P.a12, 'page', 'true'], [P.web, P.a12, CB.inventory.get(P.web).key || CB.inventory.get(P.web).name]]);
        down(web, 'pointerup');
        web.click();
        await until(() => avOf(P.web) && avOf(P.web).getAttribute('aria-current') === 'page', 3000);
        check('a press on an avatar switches before any click, the rail keeping its drawing (the avatar pressed marked) while the button is down; the click after it switches no second time',
          [now, kept, switched.filter(p => p === P.web).length, avOf(P.web).getAttribute('aria-current')], [true, true, 1, 'page']);
        const a12 = avOf(P.a12);
        down(a12, 'pointerdown');
        await until(() => CB.ws.current() === P.a12, 3000);
        a12.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
        a12.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
        down(a12, 'pointercancel');
        check('a press that becomes a drag goes back to the workspace it left', await until(() => CB.ws.current() === P.web, 3000), true);
        CB.shell.tabs.show('board');
        await until(() => CB.shell.tabs.current() === 'board');
        await sleep(300);
      }

      CB.motion.reduced(false);
      CB.ws.open(P.a12);
      await until(() => !CB.dash.visible() && seen($1('#wshead')));
      const keysOf = a => Object.keys(a.effect.getKeyframes()[0]).filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k));
      const sbFades = id => $1(id).getAnimations().map(a => [Math.round(a.effect.getTiming().duration), keysOf(a)]);
      check('the bar\'s crumbs cross-fade in over --motion-fade as the workspace comes back, and never ease a size (MO-chrome-12)', sbFades('#sbCrumbs'), [[100, ['opacity']]]);
      CB.motion.reduced(null);
      const reach = el => { const r = el.getBoundingClientRect(), x = r.left + r.width / 2, bar = box('#statusbar'), at = y => { const t = document.elementFromPoint(x, y); return !!t && (t === el || el.contains(t)); }; return `${at(bar.t - 1.5)},${at(bar.b - 1)}`; };
      const keys = () => [...$$('#sbGit > button'), $1('#sbSearch'), $1('#sbHelp')].filter(seen);
      check('nothing hangs below the 22px bar, so the window never scrolls, while its keys still take 24px of clicks up to its bottom row',
        [$1('#app').scrollHeight - $1('#app').clientHeight, $1('#app').scrollTop, keys().map(reach)], [0, 0, keys().map(() => 'true,true')]);
      {
        // a hit lens at text size 12, where the rows are 20 to 22px: every small control still takes a
        // 24px column of clicks through its middle (G-34, Z4-23): the lane's segments, the status
        // bar's git widgets, the review's Side by side / Unified and a comment section's Open
        const sizeWas = CB.prefs.get('ui.textSize');
        CB.prefs.set('ui.textSize', 12);
        await sleep(100);
        const probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;left:400px;top:300px;z-index:9999;display:flex;gap:40px;align-items:center;background:var(--bg)';
        probe.innerHTML = '<div class="cb-rv-seg"><button>Side by side</button><button>Unified</button></div><span><button class="cm-sec-open">Open</button></span>';
        document.body.appendChild(probe);
        const takes = el => { const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, at = dy => { const t = document.elementFromPoint(x, y + dy); return !!t && (t === el || el.contains(t)); }; return at(-11.5) && at(11.5) && at(0); };
        const targets = [...document.querySelectorAll('#wshead .wh-segs .step[data-step], #sbGit > .tb-widget'), ...probe.querySelectorAll('button')].filter(el => el.getClientRects().length && el.getBoundingClientRect().top >= 0);
        const small = targets.filter(el => el.getBoundingClientRect().height < 24).length;
        const misses = targets.filter(el => !takes(el)).map(el => (el.id || el.className || el.textContent).slice(0, 30));
        probe.remove();
        CB.prefs.set('ui.textSize', sizeWas == null ? 13 : sizeWas);
        await sleep(50);
        check('at text size 12 every small control takes a 24px column of clicks: the lane\'s segments, Side by side, Unified and Open (G-34, Z4-23)',
          [['.step', 'button'].map(k => targets.some(el => el.matches(k))), small >= 3, misses], [[true, true], true, []]);
      }
      const corner = [...document.querySelectorAll('button')].filter(b => { const r = b.getBoundingClientRect(); const bar = box('#statusbar').t; return r.width && r.height && b.offsetParent !== null && r.left < 80 && r.bottom > bar - 80 && r.top < bar && /^panel-/.test((b.querySelector('[data-ic]') || { dataset: {} }).dataset.ic || ''); });
      check('no fold toggles on the strips: the rail\'s fold is the one panel-shaped icon in the bottom-left corner above the bar (G-42)', [$$('.vstrip .vs-fold').length, ['lsFold', 'rsFold', 'bsFold'].filter(id => document.getElementById(id)), corner.map(b => b.className.split(' ')[0])], [0, [], ['rail-unfold']]);
      check('in a workspace the bar has its crumbs again, and no index count (the bar holds facts about the file and trouble)', [$1('#statusbar').classList.contains('sb-cover'), seen($1('#sbCrumbs')), $1('#sbIndex'), /files indexed/.test($1('#statusbar').textContent)], [false, true, null, false]);
      {
        // r20fable-4: short of room the crumbs' names give way, never the file icon or the › between them
        const crumbs = $1('#sbCrumbs'), was = crumbs.innerHTML, maxWas = crumbs.style.maxWidth;
        const parts = ['provision', 'service', 'service_app_copy.go'];
        crumbs.innerHTML = parts.map((x, i) => (i === parts.length - 1 ? fileIcon(x) : '') + `<span>${x}</span>`).join('<span class="sep">›</span>');
        crumbs.style.maxWidth = '150px';
        const w = el => Math.round(el.getBoundingClientRect().width * 10) / 10, names = [...crumbs.querySelectorAll(':scope > span:not(.sep)')];
        const got = [w(crumbs.querySelector('.ic')), [...crumbs.querySelectorAll('.sep')].every(sep => sep.scrollWidth <= sep.clientWidth + 0.5 && w(sep) >= 4),
          names.some(n => n.scrollWidth > n.clientWidth + 1), w(names[names.length - 1]) >= w(names[0]), crumbs.scrollWidth <= crumbs.clientWidth + 1];
        crumbs.style.maxWidth = '70px';
        const least = names.slice(0, -1).map(n => w(n) >= w(crumbs.querySelector('.sep')));
        crumbs.innerHTML = was;
        crumbs.style.maxWidth = maxWas;
        check('in 150px the crumbs keep the file icon 14px and every › whole; the names are cut with …, the folders before the file name, and nothing spills; in 70px each folder keeps its … (no bare › ›)',
          [...got, least], [14, true, true, true, true, [true, true]]);
      }
      const shown = CB.inventory.all().filter(i => !i.hidden);
      const asking = shown.filter(i => i.askCount > 0);
      settleDraws();
      check('the rail lists every inventory item', $$('#wsnav .rail .av').length, shown.length);
      check('a badge on the asking one, a white outline on the active one',
        [$$('#wsnav .rail .av .av-badge').length, $$('#wsnav .rail .av[aria-current="page"]').length], [asking.length, 1]);
      check('no tab is selected while a workspace shows', sel(), []);
      const line = $1('#wsheadLine1');
      check('the header is one 32px line that keeps its tools on screen', [$1('#wshead').offsetHeight, line.scrollWidth <= line.clientWidth + 1, $$('#wshead .wh-right > *').filter(seen).every(e => e.getBoundingClientRect().right <= innerWidth)], [32, true, true]);
      check('the status bar holds the git tools without overflowing', [$1('#statusbar').contains($1('#sbGit')), $1('#statusbar').scrollWidth <= $1('#statusbar').clientWidth + 1], [true, true]);
      check('a workspace not seen yet: Project left, nothing right, the Terminals at the bottom', slots(), { left: 'project', right: null, bottom: 'terminal' });

      CB.panes.minimize('bottom');
      key('F12', { altKey: true });
      await until(() => CB.panes.visible('bottom'));
      check('Alt+F12 opens the terminal in the bottom slot', slots().bottom, 'terminal');
      key('Digit0', { altKey: true });
      await until(() => CB.panes.active('left') === 'changes');
      check('Alt+0 shows Changes on the left', slots().left, 'changes');
      await until(() => CB.rp.ticket() === 'ACME-12');
      key('Digit2', { altKey: true });
      await until(() => CB.panes.visible('right'));
      check('Alt+2 shows the Ticket on the right, the bottom unchanged', slots(), { left: 'changes', right: 'ticket', bottom: 'terminal' });
      CB.find.open({ query: 'retry', focus: false });
      await until(() => CB.panes.active('left') === 'find');
      check('Find opens in the left slot, its list inside the sidebar', [slots().left, !!$1('#sidebar #bottom #bList'), seen($1('#bottom'))], ['find', true, true]);

      CB.panes.maximize('right');
      await sleep(50);
      const rp = box('#rpanel'), ls = box('#toolstrip'), rs = box('#rstrip'), wh = box('#wshead');
      check('a maximized right pane fits between the strips under the header', [rp.l, rp.r, rp.t, rp.b], [ls.r, rs.l, wh.b, box('#statusbar').t]);
      check('the rail, both strips, the header and the status bar stay', ['#wsnav', '#toolstrip', '#rstrip', '#wshead', '#statusbar'].map(s => seen($1(s))), [true, true, true, true, true]);
      check('only one slot shows maximized', [maxed(), $1('#app').className.match(/pane-max-\w+/g)], ['right', ['pane-max-right']]);

      for (const slot of ['left', 'right', 'bottom']) {
        CB.panes.maximize(slot, false);
        head(slot).querySelector('[data-act="max"]').click();
        const on = maxed();
        head(slot).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        const off = maxed();
        head(slot).querySelector('[data-act="min"]').click();
        check(`the ${slot} slot: ⤢ maximizes, a double-click restores, – minimizes`, [on, off, CB.panes.visible(slot)], [slot, null, false]);
      }
      CB.panes.show('terminal');
      CB.panes.show('walkthrough');
      CB.views.show('project');
      const a12 = slots();
      CB.ws.open(P.web);
      await until(() => S.pid === 'web');
      await sleep(150);
      check('another workspace starts from the defaults', slots(), { left: 'project', right: null, bottom: 'terminal' });
      CB.ws.open(P.a12);
      await until(() => S.pid === 'acme-12');
      await sleep(150);
      check('back on ACME-12 its slots come back', slots(), a12);
      const kept = JSON.parse(localStorage.getItem('cb.rp.places'))['ws:' + P.a12];
      check('localStorage keeps them as v3 slots', [JSON.parse(localStorage.getItem('cb.rp.v')), kept.right.tab, kept.right.shown, kept.bottom.tab], [3, 'walkthrough', true, 'terminal']);
      check('at most one primary in the workspace', $$('.bp, .cseg.go').filter(seen).length <= 1, true);

      // ---- the way back from a top view to the workspace left for it
      const here = CB.ws.current();
      // the way back: the header's button in a workspace, the rail's ring on a top view (r10: no pill in the tab row)
      const fromAv = () => $1('#wsnav .rail .av[data-from="true"]');
      const wayBack = () => (CB.shell.tabs.current() ? fromAv() : back());
      const backState = () => [CB.shell.tabs.current(), CB.shell.tabs.backTarget() === here, !!wayBack(), CB.ws.current() === here];
      const tabsAt = () => $$('#homeTabs .tab').map(t => Math.round(t.getBoundingClientRect().left));
      CB.shell.tabs.show('board', 'api');
      await until(() => !!fromAv());
      check('leaving a workspace for a top view offers the way back on the rail, the tab row none (r10)', [...backState(), $$('#homeTabs [data-back], #homebar [data-back]').length, fromAv().dataset.path === here],
        ['board', true, true, true, 0, true]);
      const withBack = tabsAt();
      await until(() => !$1('#wsnav .av[aria-current="page"]'));
      check('on a top view the rail selects no workspace, the one left keeps its quiet ring: the anvil is what is selected', [$$('#wsnav .av[aria-current="page"]').length, $$('#wsnav .av[data-from="true"]').length, $$('#wsnav .av-sel').length, String(($1('#wsnav .rail-home') || { getAttribute: () => 'page' }).getAttribute('aria-current') === 'page')], [0, 1, 0, 'true']);
      const curTab = $1('#homeTabs .tab[aria-selected="true"]'), railHome = $1('#wsnav .rail-home');
      const ringOf = el => { el.focus(); const o = [el.matches(':focus-visible'), getComputedStyle(el).outlineStyle]; el.blur(); return o; };
      check('keyboard focus shows on what is already selected: the current tab and the rail\'s Home', [ringOf(curTab), railHome ? ringOf(railHome) : [true, 'solid']], [[true, 'solid'], [true, 'solid']]);
      fromAv().click();
      settleDraws();
      check('its avatar returns to the workspace, which offers the way back to the view', [...backState(), back().getAttribute('aria-label'), $1('#wsheadLine1').firstElementChild === back()], ['', false, true, true, 'Back to Board', true]);
      await until(() => !!$1('#wsnav .av[aria-current="page"]'));
      check('back in the workspace its avatar is the selected one again', $1(`#wsnav .av[data-path="${CSS.escape(here)}"]`).getAttribute('aria-current'), 'page');
      check('the rail says where you are with aria-current on one of its buttons, never aria-selected (a button is not selected)',
        [$$('#wsnav .rail [aria-selected]').length, $$('#wsnav .rail [aria-current="page"]').map(e => e.dataset.path || e.dataset.rail), $$('#wsnav .rail [data-cur]').length], [0, [here], 1]);
      CB.shell.tabs.show('stats', 'api');
      await until(() => !!fromAv());
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      check('Esc on a view goes back to the workspace left (r10)', backState(), ['', false, true, true]);
      CB.shell.tabs.show('board', 'api');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true }));
      check('⌘[ goes back', backState(), ['', false, true, true]);

      // ---- the browser's Back and Forward retrace a toggle the Back button made
      const pop = async (dir, done) => { history[dir](); await until(done); };
      CB.shell.tabs.show('board', 'api');
      await until(() => !!fromAv());
      fromAv().click();
      check('after Back to the workspace by its avatar', backState(), ['', false, true, true]);
      await pop('back', () => CB.shell.tabs.current() === 'board');
      check('the browser\'s Back takes the toggle back: the view, offering the workspace', backState(), ['board', true, true, true]);
      await pop('forward', () => CB.shell.tabs.current() === '');
      check('Forward takes it again: the workspace, offering the view', [...backState(), back().getAttribute('aria-label')], ['', false, true, true, 'Back to Board']);
      back().click();
      await until(() => CB.shell.tabs.current() === 'board');
      await sleep(80);
      check('Back to the view by its button stays on the view', backState(), ['board', true, true, true]);
      await pop('back', () => CB.shell.tabs.current() === '');
      check('and the browser\'s Back from it is the workspace again', backState().slice(0, 1).concat(CB.ws.current() === here), ['', true]);

      // ---- and from a workspace back to the view it was opened from
      const bracket = () => new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', metaKey: true, bubbles: true, cancelable: true });
      const again = bracket();
      document.body.dispatchEvent(again);
      check('⌘[ again returns to the view: the two toggle, and the tabs stand where they stood', [again.defaultPrevented, CB.shell.tabs.current(), CB.shell.tabs.backTarget() === here, tabsAt()], [true, 'board', true, withBack]);
      const viewState = () => [CB.shell.tabs.current(), CB.shell.tabs.backView(), (back() || {}).textContent || '', CB.ws.current() === P.web];
      CB.shell.tabs.show('board', 'api');
      await until(() => CB.dash.visible() && !!wayBack());
      CB.ws.open(P.web);
      await until(() => S.pid === 'web' && !CB.dash.visible() && !!back());
      check('a workspace opened from the Board offers Back to Board, first in its header\'s first line', [...viewState(), $1('#wsheadLine1').firstElementChild === back(), seen($1('#homebar'))], ['', 'board', 'Board', true, true, false]);
      const taken = bracket();
      document.body.dispatchEvent(taken);
      check('⌘[ returns to the Board, which now offers the workspace just left', [taken.defaultPrevented, CB.shell.tabs.current(), CB.shell.tabs.backView(), CB.shell.tabs.backTarget() === P.web], [true, 'board', '', true]);
      await until(() => CB.dash.visible());
      CB.ws.open(P.web);
      await until(() => !CB.dash.visible() && !!back());
      back().click();
      await until(() => CB.dash.visible());
      check('and so does the Back to Board button', [CB.shell.tabs.current(), CB.shell.tabs.backTarget() === P.web], ['board', true]);
      await until(() => !!fromAv());
      fromAv().click();
      await until(() => S.pid === 'web' && !CB.dash.visible());
      check('returning to the workspace just left still offers the view', [CB.shell.tabs.current(), CB.shell.tabs.backView(), !!back()], ['', 'board', true]);
      CB.ws.open(here);
      await until(() => S.pid === 'acme-12' && !CB.dash.visible());

      const settings = spy(CB.settings, 'open'), help = spy(CB.helpOverlay, 'open');
      $1('#wsnav .rail [data-rail="settings"]').click();
      $1('#sbHelp').click();
      check('the gear opens Settings and ? opens Help', [settings.length, help.length], [1, 1]);
      const MAC_KEYS = /Mac|iPhone|iPad/.test(navigator.platform || '');
      const comma = (el, mods = {}) => {
        const init = { key: ',', code: 'Comma', bubbles: true, cancelable: true, ...(MAC_KEYS ? { metaKey: true } : { ctrlKey: true }), ...mods };
        const passed = el.dispatchEvent(new KeyboardEvent('keydown', init));
        el.dispatchEvent(new KeyboardEvent('keyup', init));
        return passed;
      };
      // a terminal's and an editor's text fields, as xterm.js and Monaco make them
      const field = cls => { const host = document.createElement('div'); host.className = cls; host.innerHTML = '<textarea></textarea>'; document.body.append(host); return host.firstChild; };
      const term = field('xterm'), ed = field('monaco-editor');
      const free = [comma(document.body), comma(term), comma(ed)];
      comma(document.body, { shiftKey: true }); comma(document.body, { altKey: true });
      check('⌘, (Ctrl+, off the Mac) opens Settings from the page, a terminal and an editor, and takes the key; with Shift or Alt it is not Settings\' key',
        [settings.length, free], [4, [false, false, false]]);
      term.parentNode.remove(); ed.parentNode.remove();
      $1('#wsnav .rail [data-rail="search"]').click();
      await until(() => CB.palette.isOpen());
      check('the rail\'s search icon opens the palette', CB.palette.isOpen(), true);
      CB.palette.close();
      $1('#sbSearch').click();
      await until(() => CB.palette.isOpen());
      check('and so does the status bar\'s ⌘K', CB.palette.isOpen(), true);
      CB.palette.close();
      const ids = CB.palette.commands().map(c => c.id);
      check('the palette has each top tab once as a place, each pane once by its head\'s name, Maximize/Minimize pane and Help',
        ['dash.show', 'place.tab.board', 'place.tab.envs', 'tool.plan', 'tool.terminal', 'pane.find', 'panel.maximize', 'panel.hide', 'help.overlay'].map(id => ids.includes(id)), Array(9).fill(true));
      check('no "Go to" or "Pane:" twin of a tab or a pane that has its own command', ids.filter(id => /^tab\.|^pane\.(plan|terminal|agent|ticket|artifacts|project|changes)$/.test(id)), []);
      check('the panes are named as their heads name them', [CB.palette.row('tool.artifacts', {}).title, CB.palette.row('tool.terminal', {}).title], ['QA', 'Terminals']);
      for (const scope of ['', '>']) {
        CB.palette.open({ scope, query: 'board' });
        await until(() => CB.palette.state().rows.length);
        await sleep(100);
        const boards = [...document.querySelectorAll('.modal.pal [role="option"]')].map(r => (r.querySelector('.pal-t') || r).textContent.trim()).filter(t => /^(go to )?board$/i.test(t));
        check(`"${scope}board" lists one Board`, boards, ['Board']);
        CB.palette.close();
      }
      // D-29, D-36: one row a place; the twins' words found on the place's own row
      const titlesFor = async query => {
        CB.palette.open({ scope: '>', query });
        await until(() => CB.palette.state().rows.length);
        await sleep(100);
        const t = [...document.querySelectorAll('.modal.pal [role="option"]')].map(r => (r.querySelector('.pal-t') || r).textContent.trim());
        CB.palette.close();
        return t;
      };
      const found = {};
      for (const q of ['help', 'keyboard', 'draft', 'evidence', 'hand-off']) found[q] = await titlesFor(q);
      check('">help" and ">keyboard" list Help alone', [found.help.filter(t => /help|shortcut/i.test(t)), found.keyboard.filter(t => /help|shortcut/i.test(t))], [['Help'], ['Help']]);
      check('">draft", ">evidence" and ">hand-off" list no "Show the" or "Show Draft" twin',
        ['draft', 'evidence', 'hand-off'].map(q => found[q].filter(t => /^Show (the|Draft) /.test(t))), [[], [], []]);

      const strip = $1('#rstrip [data-rtool="walkthrough"]');
      strip.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      await until(() => !$1('#pop').classList.contains('hidden'));
      check('a strip button\'s tooltip shows in the popover, no native title', [$1('#pop').textContent, strip.hasAttribute('title')], ['Walkthrough · F8', false]);
      strip.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      check('the popover hides once the mouse leaves, the tip stays in data-tip', [$1('#pop').classList.contains('hidden'), strip.hasAttribute('title'), strip.dataset.tip], [true, false, 'Walkthrough']);
      strip.title = 'Walkthrough: 2 saved';
      strip.setAttribute('title', 'Walkthrough: 3 saved');
      await until(() => !strip.hasAttribute('title'));
      check('a script\'s live title goes to data-tip, never the native title', [strip.hasAttribute('title'), strip.dataset.tip, strip.title], [false, 'Walkthrough: 3 saved', 'Walkthrough: 3 saved']);
      check('no strip button keeps a native title', document.querySelectorAll('#rstrip .vs-btn[title], #toolstrip .vs-btn[title]').length, 0);
      {
        // w133n: a strip button's tooltip names its key once, as this machine writes it (wbutil.keyLabel):
        // Find's said its key twice, "(⌃⇧F) · Ctrl+Shift+F", its title naming a key its pane already has
        const MACK = /Mac|iPhone|iPad/.test(navigator.platform || ''), FIND = wbutil.keyLabel('Mod+Shift+F', MACK);
        const KEYS = /[⌃⌥⇧⌘]+[^\s·()]+|(?:(?:Ctrl|Alt|Shift|Meta)\+)+[^\s·()]+|\bF\d+\b/g;
        const tipText = async b => {
          CB.shell.pop.hide();
          b.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
          await until(() => !$1('#pop').classList.contains('hidden'), 3000, false);
          const t = $1('#pop').classList.contains('hidden') ? null : $1('#pop').textContent;
          b.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
          return t;
        };
        // each tooltip as it reads with no pane summing itself up in a line (CB.pane.summaryOf), its name and key alone
        const summaryOf = CB.pane.summaryOf;
        CB.pane.summaryOf = () => '';
        const twice = [];
        for (const b of [...document.querySelectorAll('#rstrip .vs-btn, #toolstrip .vs-btn')].filter(x => x.getClientRects().length)) {
          const t = await tipText(b);
          if (t && (t.match(KEYS) || []).length > 1) twice.push(t);
        }
        const find = $1('#toolstrip [data-lpane="find"]');
        const findTip = await tipText(find);
        find.setAttribute('title', 'Find: usages, history, blame (Ctrl+Shift+F)'); // a script's title naming its key
        await until(() => !find.hasAttribute('title'));
        const scripted = await tipText(find);
        find.setAttribute('title', 'Find: usages, history, blame');
        await until(() => !find.hasAttribute('title'));
        CB.pane.summaryOf = summaryOf;
        check('w133n: every strip button\'s tooltip names its key once; Find\'s is its pane\'s, as this machine writes it',
          [twice, findTip, (scripted.match(KEYS) || []).length], [[], `Find: usages, history, blame · ${FIND}`, 1]);
        const foot = $1('.wn-foot [data-strip*="find"]');
        check('w133n: the Tree foot\'s Find names the key Find in Files takes (Mod+Shift+F)', foot && (foot.getAttribute('title') || foot.dataset.tip || foot.title), `Find: usages, history, blame (${FIND})`);
      }
      CB.panes.show('project');
      const visible = s => !!$1(s) && $1(s).getClientRects().length > 0 && getComputedStyle($1(s)).display !== 'none';
      await until(() => visible('#viewProject'));
      const row = $1('#viewProject > .panel-head').getBoundingClientRect(), max = $1('#lpHead [data-act="max"]').getBoundingClientRect();
      check('FE03: one left head row, the view\'s own, with ⤢ and – at its right end', [visible('#lpTabs'), max.top >= row.top && max.bottom <= row.bottom + 1, max.left > $1('#btnCollapse').getBoundingClientRect().right - 1], [false, true, true]);
      $1('#viewProject > .panel-head').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await until(() => CB.panes.maximized('left') || document.getElementById('app').classList.contains('pane-max-left'));
      check('double-clicking that row maximizes the left slot', document.getElementById('app').classList.contains('pane-max-left'), true);
      $1('#viewProject > .panel-head').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await until(() => !document.getElementById('app').classList.contains('pane-max-left'));
      // W58-10: a menu opens and closes over --motion-fast (app.js's #menu and CB.menu's), and its
      // closing copy is no menu to anything that asks; nothing under reduced motion
      {
        const anchor = $1('#sbSearch'), finishAll = () => { for (const an of document.getAnimations()) an.finish(); };
        const slide = el => el.getAnimations().map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[0].translate]);
        CB.motion.reduced(false);
        showMenu(anchor, [{ html: '<span>One</span>', action: () => {} }, { html: '<span>Two</span>', action: () => {} }]);
        const opened = slide($1('#menu'));
        hideMenu();
        const copy = document.querySelector('.mo-copy');
        const closed = [$1('#menu').classList.contains('hidden'), !!copy, !!copy && copy.classList.contains('menu'), !!copy && copy.getAnimations().length];
        finishAll();
        await sleep(30);
        const ctx = CB.menu.open(0, 0, [{ label: 'One', action: () => {} }], { anchor });
        const ctxOpened = slide(ctx.el);
        CB.menu.close();
        const ctxCopy = document.querySelector('.mo-copy');
        const ctxClosed = [!!document.querySelector('.cb-menu'), !!ctxCopy, !!ctxCopy && ctxCopy.getAnimations().length];
        finishAll();
        await sleep(30);
        CB.motion.reduced(null);
        showMenu(anchor, [{ html: '<span>One</span>', action: () => {} }]);
        const still = $1('#menu').getAnimations().length;
        hideMenu();
        check('a menu opens dropping 4px in over --motion-fast and closes at once, a copy of it fading (no menu class); CB.menu\'s the same; nothing under reduced motion',
          [opened, closed, ctxOpened, ctxClosed, still, !!document.querySelector('.mo-copy')],
          [[[120, '0px -4px']], [true, true, false, 1], [[120, '0px -4px']], [false, true, 1], 0, false]);
      }
      // r16: one menu look. Every menu is CB.menu's (#menu for showMenu's), its rows one layout: the
      // icon, the label and its words on a dim second line, a hint and the key at the right end in
      // the key hint's style, a chevron for a submenu; at 1280 a long label or description wraps
      // inside the menu and the menu inside the window, from the left edge and from the right.
      {
        const LONG = 'Move every workspace of this epic into the group named after its longest running ticket key';
        const DESC = 'a description that runs on and on, as long as a sentence about what the row does to the workspace and why';
        const rowsOf = el => [...el.querySelectorAll(':scope > .mi')];
        const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5;
        const partsFit = row => { const rr = row.getBoundingClientRect(); return [...row.querySelectorAll('.cb-mlabel, .cb-mdesc, .cb-mhint, .cb-mkbd, .cb-marrow, .cb-mic')].every(p => inside(p.getBoundingClientRect(), rr) && p.scrollWidth <= p.clientWidth + 1); };
        const fits = el => { const m = el.getBoundingClientRect(); return el.scrollWidth <= el.clientWidth + 1 && m.left >= 0 && m.right <= innerWidth && m.bottom <= innerHeight && rowsOf(el).every(row => inside(row.getBoundingClientRect(), m) && partsFit(row)); };
        const items = [{ label: LONG, desc: DESC, icon: 'layers', kbd: 'Ctrl+Alt+Shift+G', action: () => {} }, { label: 'Colour', icon: 'grid', items: [{ label: 'Blue', checked: true }] }, '-',
          { html: `<span class="mcheck">✓</span><span>${LONG}</span><span class="msub">${DESC}</span><span class="mkey">Middle-click</span>`, action: () => {} }];
        check('r16: the window is a laptop\'s, 1280 wide', innerWidth, 1280);
        const at = [];
        for (const x of [4, 640, 1270]) {
          const fake = { getBoundingClientRect: () => ({ left: x, right: x + 8, top: 40, bottom: 48, width: 8, height: 8 }) };
          showMenu(fake, items);
          at.push(['showMenu', x, fits($1('#menu'))]);
          hideMenu();
          const lv = CB.menu.open(x, 60, items);
          at.push(['CB.menu', x, fits(lv.el)]);
          CB.menu.close();
        }
        check('r16: a long label and description wrap inside the menu, and the menu stays inside the window, wherever it opens', at.filter(a => !a[2]), []);
        showMenu($1('#sbSearch'), items);
        const first = rowsOf($1('#menu'))[0], last = rowsOf($1('#menu')).pop(), sub = rowsOf($1('#menu'))[1];
        const parts = row => [...row.children].map(c => c.className.replace(/^cb-/, ''));
        check('r16: a row is the gutter, the icon, the label over its description, the key; an html row is read into the same parts',
          [parts(first), first.querySelector('.cb-mtext').children.length, parts(last), last.querySelector('.cb-mdesc').textContent, last.querySelector('.cb-mkbd').textContent],
          [['mcheck', 'mic', 'mtext', 'mkbd'], 2, ['mcheck', 'mic', 'mtext', 'mkbd'], DESC, 'Middle-click']);
        const kbd = first.querySelector('.cb-mkbd');
        check('r16: the key is a kbd in the key hint\'s style at the row\'s right end, a submenu has the chevron and no key',
          [kbd.tagName, Math.round(first.getBoundingClientRect().right - kbd.getBoundingClientRect().right) <= 10,
            getComputedStyle(kbd).fontSize === getComputedStyle(document.documentElement).getPropertyValue('--fs-xs').trim(), !!sub.querySelector('.cb-marrow svg'), !!sub.querySelector('.cb-mkbd')],
          ['KBD', true, true, true, false]);
        const tall = el => Math.round(el.getBoundingClientRect().height), btn = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--h-btn'));
        check('r16: a row with one line is a button tall, one with its description taller', [tall(sub) === btn, tall(first) > btn], [true, true]);
        hideMenu();
        // every menu the shell registers draws the same rows, and none of them runs past its edge
        const shellMenus = [];
        for (const id of ['new', 'workspace', 'item', 'agent']) {
          CB.shell.menus.open(id, $1('#sbSearch'), CB.ws.active());
          const lv = $$('.cb-menu').pop();
          shellMenus.push([id, !!lv && rowsOf(lv).every(row => row.classList.contains('cb-mi') && !!row.querySelector(':scope > .cb-mtext > .cb-mlabel')), !!lv && fits(lv)]);
          CB.menu.close();
        }
        check('r16: the shell\'s menus (New, a workspace\'s, an item\'s, the agent\'s) are the one component, none past its edge', shellMenus.filter(m => !m[1] || !m[2]), []);
      }
      // W58-10: a switch to a view fades it in over --motion-fast; showing the view already shown does not
      {
        const tabWas = CB.shell.tabs.current(), wsWas = CB.ws.active() && CB.ws.active().path;
        const fades = el => (el ? el.getAnimations().map(an => [Math.round(an.effect.getTiming().duration), an.effect.getKeyframes()[0].opacity]) : null);
        const finishAll = () => { for (const an of document.getAnimations()) an.finish(); };
        CB.shell.tabs.show('board');
        await sleep(50);
        finishAll();
        CB.motion.reduced(false);
        CB.shell.tabs.show('home');
        const home = fades(document.querySelector('#tabview > section.tabview[data-tab="home"]'));
        finishAll();
        CB.shell.tabs.show('board');
        const board = fades($1('#dash'));
        finishAll();
        CB.shell.tabs.show('board');
        const again = fades($1('#dash'));
        CB.motion.reduced(null);
        CB.shell.tabs.show('home');
        const still = document.querySelector('#tabview > section.tabview[data-tab="home"]').getAnimations().length;
        check('a switch to Home or the Board fades it in over --motion-fast; the view already shown, or reduced motion, none',
          [home, board, again, still], [[[120, '0']], [[120, '0']], [], 0]);
        // W63-7: a view left for the workspace fades the workspace in, as one view over another;
        // Settings closed by Esc too; under reduced motion it is there at once
        {
          const ws = wsWas || (CB.inventory.all()[0] || {}).path;
          finishAll();
          CB.motion.reduced(false);
          CB.shell.tabs.show('board');
          await sleep(50);
          finishAll();
          // each fade is read as it starts (upon.js), not after a sleep a loaded run stretches past its
          // 120ms (flake sweep: the Esc read found it over)
          const fadeIn = () => upon(() => !CB.shell.tabs.current() && $1('#center').getAnimations().length > 0, 3000);
          const shown = fadeIn();
          await CB.ws.open(ws);
          await shown;
          const back = fades($1('#center'));
          finishAll();
          CB.shell.tabs.show('settings');
          await sleep(50);
          finishAll();
          const page = document.querySelector('#tabview > section.tabview[data-tab="settings"]');
          const at = page.contains(document.activeElement) ? document.activeElement : page.querySelector('[tabindex], input, button') || page.firstElementChild;
          const left = fadeIn();
          at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
          await left;
          const esc = [fades($1('#center')), CB.shell.tabs.current()];
          finishAll();
          CB.motion.reduced(null);
          CB.shell.tabs.show('board');
          await sleep(50);
          await CB.ws.open(ws);
          await sleep(0);
          check('W63-7: a view left for the workspace fades it in over --motion-fast, Settings closed by Esc too; reduced motion, at once',
            [!!ws, back, esc, $1('#center').getAnimations().length], [true, [[120, '0']], [[[120, '0']], ''], 0]);
        }
        if (wsWas) { await CB.ws.open(wsWas); } else if (tabWas) CB.shell.tabs.show(tabWas);
        await sleep(50);
      }
      // Remote Control's Restart ends the sessions running through it: a hold, asking nothing, that
      // goes out only once it ends, its Undo sending nothing
      {
        window.REMOTE = { enabled: true, running: true, session: 'remote', sessions: 2, url: '' };
        const restarts = () => CALLS.filter(c => c === 'POST /api/remote-control/restart').length;
        const restartOf = async () => {
          $1('#sbRemote').click();
          await until(() => [...document.querySelectorAll('.cb-menu [role="menuitem"]')].some(m => m.textContent.trim() === 'Restart'), 3000);
          [...document.querySelectorAll('.cb-menu [role="menuitem"]')].find(m => m.textContent.trim() === 'Restart').click();
          await until(() => FAKE.records.some(r => r.kind === 'hold' && r.state === 'held' && r.text === 'Restarting Remote Control'), 3000);
          return FAKE.records.find(r => r.kind === 'hold' && r.state === 'held' && r.text === 'Restarting Remote Control');
        };
        const first = await restartOf();
        check('Restart Remote Control is a hold saying the sessions it ends, with no question and nothing sent yet',
          [first.also, !!document.querySelector('.cf-dialog'), restarts()], ['It ends the 2 sessions running through it, here and on claude.ai/code.', false, 0]);
        await CB.activity.undo(first.id);
        await sleep(50);
        check('its Undo restarts nothing', restarts(), 0);
        const second = await restartOf();
        await FAKE.goOutNow(second.id);
        await until(() => restarts() === 1, 3000);
        check('once the hold ends, it restarts Remote Control', restarts(), 1);
        window.REMOTE = null;
      }
      check('no errors on the page', ERRORS, []);
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
