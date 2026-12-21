'use strict';
// ordercases.js: the browser test of the lists the user reorders (reorder.js), run in order.html
// (run.mjs) on overviewstub.js's workspaces. An item drags to another place in its list after 4px of
// travel and a press without it is still a click; Alt+Up/Down steps the focused one; Esc lets go;
// a strip icon dropped on another strip still docks its pane; the Home tab row and the anvil's card
// share one order; a menu's rows trade places inside their group; the order is there after a reload
// (the page reloads itself once: the first load leaves its findings in sessionStorage) and Reset
// order forgets it. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const KEPT = 'order.cases';
  const before = JSON.parse(sessionStorage.getItem(KEPT) || 'null');
  const OUT = { cases: before || [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(50); } return true; }
  const $1 = s => document.querySelector(s);
  const seen = el => el.getClientRects().length > 0;
  const mid = el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const idOf = b => b.dataset.rtool || b.dataset.view || b.dataset.lpane || b.dataset.bpane || b.dataset.tab || b.dataset.rail || b.dataset.anvil || b.dataset.mid || b.id;
  const ids = sel => [...document.querySelectorAll(sel)].filter(seen).map(idOf);
  const fill = b => b.parentElement.querySelector(':scope > .vs-fill');
  const above = b => !!(fill(b).compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING);
  const strip = (sel, top) => [...document.querySelectorAll(sel + ' > .vs-btn')].filter(b => seen(b) && !b.classList.contains('vs-ws') && above(b) === top).map(idOf);
  const mouse = (type, target, x, y) => target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }));
  const key = (k, opts = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
  // press holds the button down on an element and travels to a point in steps, as a hand does
  function press(el, to, steps = 6) {
    const from = mid(el);
    mouse('mousedown', el, from.x, from.y);
    for (let i = 1; i <= steps; i++) mouse('mousemove', document.body, from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps);
    return () => { mouse('mouseup', document.body, to.x, to.y); el.click(); };
  }
  // dragTo drops an element just before (or after) another one of its row or column
  function dragTo(el, other, { after = false, axis = 'y' } = {}) {
    const r = other.getBoundingClientRect(), near = after ? 0.9 : 0.1;
    press(el, axis === 'y' ? { x: r.left + r.width / 2, y: r.top + r.height * near } : { x: r.left + r.width * near, y: r.top + r.height / 2 })();
  }
  const kept = name => JSON.parse(localStorage.getItem('cb.ui.order.' + name) || 'null');
  const rt = id => $1(`#rstrip [data-rtool="${id}"]`);

  async function first() {
    const { P } = OV;
    check('the lists that reorder', CB.reorder.lists(), ['strip.left', 'strip.leftfoot', 'strip.right', 'strip.rightfoot', 'tabs.left', 'tabs.right', 'tabs.bottom', 'rail.foot', 'views.tabs', 'views.card', 'header.right', 'header.tools', 'menu', 'ticket.tabs']);
    const right0 = strip('#rstrip', true);
    check('the right strip starts with at least three icons', right0.length >= 3, true);
    const [a, b, c] = right0;

    // a press that does not travel is a click
    const shownBefore = CB.panes.active('right');
    const el = rt(b), at = mid(el);
    mouse('mousedown', el, at.x, at.y);
    mouse('mousemove', document.body, at.x + 2, at.y + 2);
    check('3px of travel is not a drag yet', [CB.reorder.dragging(), document.querySelectorAll('.ro-ghost').length], [false, 0]);
    mouse('mouseup', document.body, at.x + 2, at.y + 2);
    el.click();
    await until(() => CB.panes.active('right') === b, 3000);
    check('a press without travel still clicks: the pane opens', [CB.panes.active('right'), strip('#rstrip', true)], [b, right0]);
    CB.rp.hide(b);

    // drag in the right strip: the third icon to the top
    const drop = press(rt(c), { x: mid(rt(a)).x, y: rt(a).getBoundingClientRect().top + 2 });
    check('a drag shows the ghost and the line, and dock.js stands back', [CB.reorder.dragging(), CB.reorder.inside(), !!$1('.ro-ghost'), !!$1('.ro-line') && !$1('.ro-line').hidden, !!$1('#dockZones') && $1('#dockZones').hidden], [true, true, true, true, true]);
    drop();
    const right1 = [c, a, b, ...right0.slice(3)];
    check('dropped: the icon is first, the order is kept under ui.order.strip.right, no pane opened or moved', [strip('#rstrip', true), kept('strip.right').filter(id => right0.includes(id)), CB.panes.visible('right'), CB.dock.layout(), document.querySelectorAll('.ro-ghost, .ro-line, #dockZones').length], [right1, right1, false, {}, 0]);

    // Esc lets go
    press(rt(a), { x: mid(rt(c)).x, y: rt(c).getBoundingClientRect().top + 2 });
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    check('Esc lets go of the drag: nothing moved', [CB.reorder.dragging(), strip('#rstrip', true), document.querySelectorAll('.ro-ghost, .ro-line').length], [false, right1, 0]);
    mouse('mouseup', document.body, 0, 0);

    // the keyboard
    rt(b).focus();
    key('ArrowUp', { altKey: true });
    check('Alt+Up moves the focused icon one place up and keeps the focus', [strip('#rstrip', true), document.activeElement === rt(b)], [[c, b, a, ...right0.slice(3)], true]);
    key('ArrowDown', { altKey: true });
    key('ArrowUp');
    check('Alt+Down moves it back; a plain arrow moves nothing', strip('#rstrip', true), right1);
    rt(c).dispatchEvent(new MouseEvent('contextmenu', { clientX: mid(rt(c)).x, clientY: mid(rt(c)).y, bubbles: true, cancelable: true }));
    await until(() => CB.menu.isOpen(), 2000);
    const rows = [...document.querySelectorAll('.cb-menu .cb-mi')];
    check('a right-click on an icon: Move up (off for the first) and Move down', rows.map(r => [r.querySelector('.cb-mlabel').textContent, r.classList.contains('disabled')]), [['Move up', true], ['Move down', false]]);
    check('and each shows its key, written the one way', rows.map(r => r.querySelector('.cb-mkbd').textContent), ['Alt+Up', 'Alt+Down'].map(k => wbutil.keyLabel(k, /Mac|iPhone|iPad/.test(navigator.platform || ''))));
    CB.menu.close();
    CB.reorder.move('strip.right', c, 1);
    const right2 = strip('#rstrip', true);
    check('Move down moves it', right2.slice(0, 3), [a, c, b]);

    // the left strip and its foot
    const left0 = strip('#toolstrip', true), foot0 = strip('#toolstrip', false);
    const lb = id => [...document.querySelectorAll('#toolstrip > .vs-btn')].find(x => idOf(x) === id);
    dragTo(lb(left0[left0.length - 1]), lb(left0[0]));
    const left1 = [left0[left0.length - 1], ...left0.slice(0, -1)];
    check('the left strip: the last icon dragged first', [strip('#toolstrip', true), strip('#toolstrip', false)], [left1, foot0]);
    const lastFoot = foot0[foot0.length - 1];
    dragTo(lb(lastFoot), lb(foot0[0]));
    const foot1 = [lastFoot, ...foot0.filter(id => id !== lastFoot)];
    check('the left strip\'s foot: its last bottom pane dragged above the first', [strip('#toolstrip', false), strip('#toolstrip', true), kept('strip.leftfoot')], [foot1, left1, foot1]);

    // cross-strip docking still docks
    const stripOf = id => document.querySelector(`.vstrip [data-rtool="${id}"], .vstrip [data-bpane="${id}"]`).closest('.vstrip').id;
    const moving = right2[0], target = lb(left1[1]);
    press(rt(moving), mid(target))();
    await sleep(100);
    check('an icon dropped on the other strip docks its pane there', [stripOf(moving), CB.dock.layout(), strip('#rstrip', true).includes(moving)], ['toolstrip', { [moving]: 'left' }, false]);
    CB.dock.reset();
    check('Reset layout sends it home, at the place the order keeps for it', [stripOf(moving), strip('#rstrip', true)], ['rstrip', right2]);

    // pane-head tabs
    CB.panes.show('terminal');
    await until(() => CB.panes.visible('bottom'), 3000);
    const TABS = '.pane-head[data-slot="bottom"] .pane-tabs > button[data-tab]';
    const tabs0 = ids(TABS), tb = id => $1(`${TABS}[data-tab="${id}"]`);
    check('every pane tab takes clicks over 24px (L-17)', [(els => els.map(e => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [[0, -11], [0, 11], [-11, 0], [11, 0]].every(([dx, dy]) => { const at = document.elementFromPoint(x + dx, y + dy); return !!at && (at === e || e.contains(at)); }); }))([...document.querySelectorAll(TABS)]).every(Boolean), tabs0.length > 1], [true, true]);
    dragTo(tb(tabs0[tabs0.length - 1]), tb(tabs0[0]), { axis: 'x' });
    const tabs1 = [tabs0[tabs0.length - 1], ...tabs0.slice(0, -1)];
    check('the bottom pane head: the last tab dragged first, the panes where they were', [ids(TABS), kept('tabs.bottom'), CB.dock.layout()], [tabs1, tabs1, {}]);
    tb(tabs1[0]).focus();
    key('ArrowRight', { altKey: true });
    check('Alt+Right steps a tab along its row', ids(TABS).slice(0, 2), [tabs1[1], tabs1[0]]);
    {
      // MO-chrome-11: a pane docked in the bottom slot comes into its head as a tab, the others in place
      const docked = right2[0], opacityFrom = el => el.getAnimations().map(a => String(a.effect.getKeyframes()[0].opacity));
      CB.motion.reduced(false);
      CB.dock.move(docked, 'bottom');
      await until(() => !!tb(docked), 3000);
      check('a pane docked in a slot comes into its head as a tab, fading in; the tabs there stay drawn (MO-chrome-11)', [opacityFrom(tb(docked)), ids(TABS).includes(docked)], [['0'], true]);
      document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); });
      await sleep(0);
      CB.motion.reduced(null);
      CB.dock.reset();
      await until(() => !tb(docked), 3000);
      // a tool the workspace starts to offer comes into its strip, its height growing so its
      // neighbours make room; one that goes stops being offered at once
      const tool = $1('#rstrip .vs-btn[data-rtool]:not(.hidden)'), hooks = tool && CB.rpTabs[tool.dataset.rtool];
      if (hooks) {
        const realOffered = hooks.offered;
        CB.motion.reduced(false);
        const slotsAgain = () => $1('#splitBot').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        hooks.offered = () => false;
        slotsAgain();
        const gone = tool.classList.contains('hidden');
        hooks.offered = realOffered || (() => true);
        slotsAgain();
        const props = tool.getAnimations().map(a => Object.keys(a.effect.getKeyframes()[0]).filter(k => ['opacity', 'height'].includes(k)).join(' ')).sort();
        check('a tool a workspace starts to offer comes into its strip, fading in as its place opens (MO-chrome-11)', [gone, tool.classList.contains('hidden'), props], [true, false, ['height', 'opacity']]);
        document.getAnimations().forEach(a => { if (a.effect.getTiming().iterations !== Infinity) a.finish(); });
        await sleep(0);
        CB.motion.reduced(null);
        if (!realOffered) delete hooks.offered;
      } else check('a right strip tool with hooks is there to offer', false, true);
      check('under reduced motion its tab goes with no animation', [!!tb(docked), $1('.pane-head[data-slot="bottom"] .pane-tabs').getAnimations({ subtree: true }).length], [false, 0]);
    }

    // the workspace menu: rows trade places inside their group only
    CB.shell.menus.open('workspace', $1('#rstrip > .vs-btn'), P.a12);
    const MI = '.cb-menu > .mi[data-mid]', groupOf = d => { let n = 0; for (let p = d.previousElementSibling; p; p = p.previousElementSibling) if (p.classList.contains('msep')) n++; return n; };
    const groups = () => { const g = {}; for (const d of document.querySelectorAll(MI)) (g[groupOf(d)] = g[groupOf(d)] || []).push(d.dataset.mid); return Object.values(g); };
    const g0 = groups(), big = g0.findIndex(g => g.length > 1), mi = id => [...document.querySelectorAll(MI)].find(d => d.dataset.mid === id);
    check('the workspace menu is a list of its own, with a group of two rows or more', [($1('.cb-menu') || { dataset: {} }).dataset.order, big >= 0], ['menu.workspace', true]);
    const grp = g0[big], lastRow = grp[grp.length - 1];
    dragTo(mi(lastRow), mi(grp[0]));
    const g1 = groups();
    check('a row dragged to the top of its group: the menu stays open, the other groups as they were', [CB.menu.isOpen(), g1[big], g1.filter((_, i) => i !== big)], [true, [lastRow, ...grp.slice(0, -1)], g0.filter((_, i) => i !== big)]);
    const other = g0.findIndex((g, i) => i !== big && g.length);
    if (other >= 0) {
      const r = mi(g0[other][0]).getBoundingClientRect();
      press(mi(g1[big][0]), { x: r.left + r.width / 2, y: r.top + r.height / 2 })();
      check('a row does not leave its group: dropped over another group, it stays among its own', groups().map(g => [...g].sort()), g1.map(g => [...g].sort()));
    }
    const now = groups()[big];
    dragTo(mi(now[now.length - 1]), mi(now[0]));
    const g2 = groups();
    hideMenu();
    CB.shell.menus.open('workspace', $1('#rstrip > .vs-btn'), P.a12);
    check('the menu opens in the kept order', [groups(), JSON.stringify(g2) !== JSON.stringify(g0)], [g2, true]);
    hideMenu();

    // the workspace header: the right group after the primary, and the second line's tools
    const RIGHT = '#wsheadLine1 .wh-right > button[data-wh]', rb = id => $1(`${RIGHT}[data-wh="${id}"]`);
    const rightNow = () => [...document.querySelectorAll(RIGHT)].filter(seen).map(x => x.dataset.wh);
    const r0 = rightNow(), tools0 = r0.filter(id => id !== 'primary');
    check('the header\'s right group ends with Message agent and the workspace menu', tools0.slice(-2), ['agent', 'more']);
    dragTo(rb('more'), rb('agent'), { axis: 'x' });
    const r1 = [...r0.filter(id => id !== 'agent' && id !== 'more'), 'more', 'agent'];
    check('the workspace menu dragged before Message agent: kept by the tools\' ids, no menu opened', [rightNow(), kept('header.right'), !CB.menu.isOpen()], [r1, ['more', 'agent'], true]);
    if (rb('primary')) {
      const pr = rb('primary').getBoundingClientRect(), to = rb('agent').getBoundingClientRect();
      mouse('mousedown', rb('primary'), pr.left + 5, pr.top + 5);
      mouse('mousemove', document.body, to.right - 2, to.top + 5);
      check('the primary is the anchor: it does not drag', [CB.reorder.dragging(), rightNow()], [false, r1]);
      mouse('mouseup', document.body, to.right - 2, to.top + 5);
    }
    rb('agent').focus();
    key('ArrowLeft', { altKey: true });
    check('Alt+Left on Message agent moves it back before the menu', [rightNow().slice(-2), kept('header.right')], [['agent', 'more'], ['agent', 'more']]);
    key('ArrowRight', { altKey: true });
    const TOOLS = '#sbGit > #tbBranch, #sbGit > #tbBase, #sbGit > #tbPull';
    const toolsNow = () => [...document.querySelectorAll(TOOLS)].filter(seen).sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left).map(x => x.id);
    // the stand-in workspace has no base to compare with: its tools are shown by hand
    const showTools = () => { for (const id of ['tbChanges', 'tbPull']) $1('#' + id).classList.remove('hidden'); $1('#tbBranch').classList.remove('hidden'); for (const id of ['sbGit', 'cvNav']) $1('#' + id).removeAttribute('data-nobase'); };
    showTools();
    const t0 = toolsNow(), lastTool = t0[t0.length - 1], firstTool = t0[0];
    check('the git tools sit in the status bar with their ids; the change nav is one tool in the Changes pane', [t0, $1('#statusbar').contains($1('#sbGit')), $1('#cvNav').contains($1('#tbNav')) && $1('#cvNav').contains($1('#chgFilter')), $1('#tbNav').contains($1('#chgPrev')) && $1('#tbNav').contains($1('#chgNext'))], [['tbBranch', 'tbBase', 'tbPull'], true, true, true]);
    dragTo($1('#' + lastTool), $1('#' + firstTool), { axis: 'x' });
    const t1 = [lastTool, ...t0.slice(0, -1)];
    check('the last tool dragged first: placed by its id, the markup untouched', [toolsNow(), kept('header.tools').filter(id => t0.includes(id)), $1('#sbGit').hasAttribute('data-ordered'), [...$1('#sbGit').children].map(c => c.id)], [t1, t1, true, ['tbBranch', 'tbBase', 'tbPull']]);
    $1('#chgNext').click();
    check('a click on a tool inside the nav is still a click, not a drag', [CB.reorder.dragging(), toolsNow()], [false, t1]);

    // the rail's foot
    const nav = $1('#wsnav');
    if (!nav.classList.contains('folded')) CB.wsTree.toggle();
    await until(() => !!nav.querySelector('.rail-foot'), 3000);
    const rail = nav.querySelector('.wn-rail');
    const FOOT = '.rail-foot > button[data-rail]', fb = id => rail.querySelector(`${FOOT}[data-rail="${id}"]`);
    check('the rail\'s foot: gear, fold (r16: the + is a tile at the rail\'s head)', ids(FOOT), ['settings', 'unfold']);
    dragTo(fb('unfold'), fb('settings'));
    check('the fold dragged above the gear', [ids(FOOT), kept('rail.foot')], [['unfold', 'settings'], ['unfold', 'settings']]);
    CB.rail.refresh();
    check('and the rail draws it so again', ids(FOOT), ['unfold', 'settings']);

    // the Home tab row and the anvil's card share one order
    CB.shell.tabs.show('home');
    await until(() => ids('#homeTabs > .tab').length > 2, 5000);
    const HT = '#homeTabs > .tab[data-tab]', ht = id => $1(`${HT}[data-tab="${id}"]`), views0 = ids(HT);
    const lastView = views0[views0.length - 1];
    dragTo(ht(lastView), ht(views0[1]), { axis: 'x' });
    const views1 = [views0[0], lastView, ...views0.slice(1, -1)];
    check('the Home tab row: the last tab dragged second; the view shown did not change', [ids(HT), kept('views'), CB.shell.tabs.current()], [views1, views1, 'home']);
    check('the anvil\'s card lists the views in the same order, Settings last', CB.anvilCard.rows().map(r => r.id), [...views1, 'settings']);
    await sleep(20);
    ht(views1[2]).click();
    await until(() => CB.shell.tabs.current() === views1[2], 3000);
    check('a click on a tab still switches', CB.shell.tabs.current(), views1[2]);
    CB.shell.tabs.show('home');
    const anchor = document.createElement('button');
    Object.assign(anchor.style, { position: 'fixed', left: '10px', top: '10px', width: '30px', height: '30px' });
    document.body.append(anchor);
    CB.anvilCard.show(anchor);
    await until(() => !!$1('.anv-card'), 3000);
    const AR = '.anv-card > .anv-row', ar = id => $1(`${AR}[data-anvil="${id}"]`);
    check('the card shows that order', ids(AR), [...views1, 'settings']);
    dragTo(ar(views1[0]), ar(views1[2]), { after: true });
    const views2 = [views1[1], views1[2], views1[0], ...views1.slice(3)];
    check('a row dragged down in the card: the card and the Home tab row follow, Settings stays last', [ids(AR), ids(HT)], [[...views2, 'settings'], views2]);
    ar(views2[1]).focus();
    key('ArrowUp', { altKey: true });
    const views3 = [views2[1], views2[0], ...views2.slice(2)];
    check('Alt+Up on a card row moves it in both', [ids(AR), ids(HT), kept('views')], [[...views3, 'settings'], views3, views3]);
    check('Settings is not part of the order', [CB.reorder.move('views.card', 'settings', -1), ids(AR).pop()], [false, 'settings']);
    CB.hoverCards.closeAll();
    anchor.remove();

    check('no errors on the page', ERRORS, []);
    // the stand-in server starts each load from a clean localStorage: order.html hands the kept orders over the reload
    sessionStorage.setItem('order.kept', JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('cb.ui.order.')).map(k => [k, localStorage.getItem(k)]))));
    sessionStorage.setItem('order.want', JSON.stringify({ hright: r1, htools: t1, right: right2, left: left1, foot: foot1, views: views3, menu: g1[big], path: P.a12 }));
  }

  async function second() {
    const want = JSON.parse(sessionStorage.getItem('order.want'));
    const got = () => ({ right: strip('#rstrip', true), left: strip('#toolstrip', true), foot: strip('#toolstrip', false) });
    check('after a reload the strips come back in the kept order', got(), { right: want.right, left: want.left, foot: want.foot });
    CB.shell.tabs.show('home');
    await until(() => ids('#homeTabs > .tab').length > 2, 5000);
    check('and the Home tab row and the anvil\'s card', [ids('#homeTabs > .tab'), CB.anvilCard.rows().map(r => r.id)], [want.views, [...want.views, 'settings']]);
    check('a view the order has not met goes last, one that is gone is left out', CB.reorder.order('views', ['brand-new', ...want.views.slice(1)]), [...want.views.slice(1), 'brand-new']);
    CB.ws.open(want.path);
    await until(() => S.pid === 'acme-12' && !CB.shell.tabs.current(), 5000);
    await sleep(200);
    const RIGHT = '#wsheadLine1 .wh-right > button[data-wh]';
    const TOOLS = '#sbGit > #tbBranch, #sbGit > #tbBase, #sbGit > #tbPull';
    const toolsNow = () => [...document.querySelectorAll(TOOLS)].filter(seen).sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left).map(x => x.id);
    const rightNow = () => [...document.querySelectorAll(RIGHT)].filter(seen).map(x => x.dataset.wh);
    for (const id of ['tbChanges', 'tbPull']) $1('#' + id).classList.remove('hidden');
    $1('#tbBranch').classList.remove('hidden');
    $1('#sbGit').removeAttribute('data-nobase');
    check('after a reload the header keeps both orders', [rightNow(), toolsNow()], [want.hright, want.htools]);
    const snap = CB.reorder.snapshot();
    const n = CB.reorder.reset();
    check('Reset order puts the header back: Message agent then the menu, no tool placed by order', [rightNow().slice(-2), $1('#sbGit').hasAttribute('data-ordered'), $1('#tbBase').style.order], [['agent', 'more'], false, '']);
    check('Reset order forgets every ui.order key', [n >= 7, Object.keys(localStorage).filter(k => k.startsWith('cb.ui.order.'))], [true, []]);
    // a3-42: Reset order can be undone: the orders kept until then come back, on screen too
    CB.reorder.putBack(snap);
    check('Undo puts every kept order back, the header drawn in it again', [Object.keys(snap).length >= 7, Object.keys(localStorage).filter(k => k.startsWith('cb.ui.order.')).length, rightNow(), toolsNow()], [true, Object.keys(snap).length, want.hright, want.htools]);
    CB.reorder.reset();
    check('and a second Reset order clears them again', [Object.keys(localStorage).filter(k => k.startsWith('cb.ui.order.')), Object.keys(CB.reorder.snapshot())], [[], []]);
    const home = got();
    check('and the strips are in their own order again: Project first, the bottom panes at the foot and no fold toggles (G-42)', [home.left[0], home.foot, home.right.join() !== want.right.join()], ['project', ['agent', 'terminal'], true]);
    const row = settingsutil.ROWS.find(r => r.act === 'reset-order');
    check('Settings › Layout has Reset order, on the List order row', row && [row.section, row.label, row.action, row.kind], ['layout', 'List order', 'Reset order', 'action']);
    check('no errors on the page after the reload', ERRORS, []);
  }

  addEventListener('DOMContentLoaded', async () => {
    let reloading = false;
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12');
      await sleep(200);
      if (!before) {
        await first();
        sessionStorage.setItem(KEPT, JSON.stringify(OUT.cases));
        reloading = true;
        location.reload();
        return;
      }
      await second();
    } catch (err) {
      OUT.error = String((err && err.stack) || err);
    }
    if (reloading) return;
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  });
})();
