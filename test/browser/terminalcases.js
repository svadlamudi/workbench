'use strict';
// terminalcases.js: the browser tests of the Terminal tab's closing and ending, run in terminal.html
// (run.mjs). A tab's × and middle-click hide its tab, the session running on, no hold (W122a): the pane
// head's "N hidden" reopens it in a click (one hidden at once, more from its menu), as the + menu's
// Reopen list does; an exited pane's × closes it. The tab menu's End session ends it with no question
// (CONTRACT section 9): an exited pane at once, anything else as a hold, an idle shell too ("Ending sh",
// what stops, Undo keeping it running, "Not ended" on a failure, one request, POST /api/sessions/end),
// its tab gone at once and back as it was on Undo or a failure. It writes {cases: [{label, ok, got,
// want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  const tabs = () => [...document.querySelectorAll('#bTermTabs .term-tab:not(.opening)')].map(t => t.dataset.name); // the sessions' tabs, not one on its way (Z7-16)
  const x = name => $(`#bTermTabs .term-tab[data-name="${name}"] .term-tab-x`).click();
  // endOf is a tab's menu's End session (W122a: the × only hides)
  const endOf = name => menu(name).item('End session').action();
  const hiddenBtn = () => $('#bTermTabs .term-hidden');
  // hiddenSays is the pane head's count of hidden terminals while one is ('' while none: the button
  // reads "None hidden", disabled, w127c)
  const hiddenSays = () => (hiddenBtn() && !hiddenBtn().hidden && !hiddenBtn().disabled ? hiddenBtn().textContent : '');
  const holds = () => NOTES.filter(n => n.kind === 'hold');
  const words = o => o && { text: o.text, also: o.also, undone: o.undone, failed: o.failed, commit: o.commit };
  const undoOf = text => TOAST_ACTS.filter(a => a.text === text && a.label === 'Undo').at(-1);
  // menu opens a tab's menu and answers its rows, and the item of a row by its words
  const menu = name => {
    $(`#bTermTabs .term-tab[data-name="${name}"]`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const items = MENU_ITEMS.at(-1) || [];
    return { rows: MENUS.at(-1) || [], item: w => items.find(i => String(i.html || '').replace(/<[^>]+>/g, '') === w) };
  };
  const key = k => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  // ---- the workspace's sessions, a tab each
  async function start() {
    CB.emit('ready');
    await waitFor(() => tabs().length === 2);
    check('the workspace\'s sessions have a tab each', tabs(), ['PROJ-5-1', 'api-sh']);
    const host = document.getElementById('bTerm'), slot = document.getElementById('bpanel');
    check('the terminal and its tabs live in the bottom slot', [!!slot && slot.contains(host), !!slot && slot.contains(document.getElementById('bTermTabs'))], [true, true]);
    // a3-16: one boxed tab in the row (the pane's); the session shown is its white text alone
    $('#bTermTabs .term-tab[data-name="api-sh"]').click();
    await waitFor(() => $('#bTermTabs .term-tab.active') && $('#bTermTabs .term-tab.active').dataset.name === 'api-sh');
    document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: 0, clientY: 0, bubbles: true }));
    const cs = el => getComputedStyle(el), on = $('#bTermTabs .term-tab.active'), off = $('#bTermTabs .term-tab:not(.active)');
    const strong = cs(document.documentElement).getPropertyValue('--text-strong').trim(), probe = document.createElement('span');
    probe.style.color = strong; document.body.appendChild(probe);
    const strongRGB = cs(probe).color; probe.remove();
    const boxed = [...document.querySelectorAll('#bpanel .pane-head button, #bpanel .pane-head .term-tab')].filter(el => cs(el).boxShadow !== 'none' || cs(el).backgroundColor !== 'rgba(0, 0, 0, 0)');
    check('in the bar only the pane tab is boxed; the session shown is white text',
      [[cs(on).boxShadow, cs(on).backgroundColor], cs(on).color === strongRGB, cs(on).color !== cs(off).color, cs(on).fontWeight === cs(off).fontWeight, cs($('#bpanel .pane-tabs button[aria-selected="true"]')).backgroundColor !== 'rgba(0, 0, 0, 0)', boxed.map(el => el.textContent)],
      [['none', 'rgba(0, 0, 0, 0)'], true, true, true, true, ['Terminals']]);
  }

  // ---- a running session's End session is a hold, no question: its tab goes at once, back on Undo or a failure
  async function opens() {
    window.HOLD_MS = 60000;
    let had = holds().length;
    endOf('api-sh');
    check('a running session\'s End session asks nothing: its tab goes at once, nothing ended yet, one hold of one request',
      [!!$('.modal'), tabs(), [...ENDED], holds().length - had, words(holds().at(-1))],
      [false, ['PROJ-5-1'], [], 1, { text: 'Ending sh', also: 'its programs stop', undone: 'sh keeps running', failed: 'Not ended', commit: { method: 'POST', url: '/api/sessions/end', body: { names: ['api-sh'] } } }]);
    check('its hold is about the workspace: its terminals', holds().at(-1).place, { view: 'terminal', ref: WS });
    undoOf('Ending sh').run();
    await waitFor(() => tabs().includes('api-sh'), 3000);
    check('Undo: the tab is back where it was, nothing ended', [tabs(), [...ENDED]], [['PROJ-5-1', 'api-sh'], []]);

    had = holds().length;
    endOf('PROJ-5-1');
    const agent = holds().at(-1);
    check('the agent\'s End session is the same hold, the agent by its tab\'s name', [holds().length - had, agent.text, agent.undone, tabs()], [1, 'Ending Agent', 'Agent keeps running', ['api-sh']]);
    undoOf('Ending Agent').run();
    await waitFor(() => tabs().includes('PROJ-5-1'), 3000);

    window.HOLD_MS = 0;
    REFUSE_END.add('api-sh');
    endOf('api-sh');
    await waitFor(() => tabs().includes('api-sh') && holds().at(-1).text === 'Ending sh', 3000, 'the tab back after the refusal');
    REFUSE_END.delete('api-sh');
    check('a refused end: the hold fails ("Not ended", its pill says why) and the tab comes back', [tabs(), [...ENDED]], [['PROJ-5-1', 'api-sh'], []]);

    const m = menu('api-sh');
    check('W122a: the tab\'s menu: End session, no Close tab only (its × hides), no End… and no dialog', [m.rows.filter(r => /^(Close tab only|End|End session|End…)$/.test(r)), !!$('.modal')], [['End session'], false]);
    MENUS.length = 0; // the menus shown from here on, for the + case
    MENU_ITEMS.length = 0;
  }

  // ---- the + makes a shell at once; the other kinds are under its arrow; an idle shell's × is a hold
  // too (it may have background jobs; idle is the last poll's word), an exited pane's closes at once
  async function plus() {
    const labels = () => [...document.querySelectorAll('#bTermTabs .term-tab .term-tab-label')].map(l => l.textContent);
    check('the tabs read what each is, never a session id', labels(), ['Agent', 'sh']);
    $('#bTermTabs .term-add[data-new]').click();
    await waitFor(() => tabs().length === 3);
    check('+ makes a shell at once: no menu, no dialog', [tabs(), MENUS.length, !!$('.modal')], [['PROJ-5-1', 'api-sh', 'api-sh-4'], 0, false]);
    $('#bTermTabs .term-add[data-menu]').click();
    const rows = MENUS.at(-1) || [];
    check('its arrow holds the other kinds, and nothing that ends a terminal', [rows.some(r => /New Claude/i.test(r)), rows.some(r => /Kill|End/.test(r))], [true, false]);
    const xTip = n => $(`#bTermTabs .term-tab[data-name="${n}"] .term-tab-x`).title;
    check('W122a: each tab\'s × says what it does: it hides the tab, the session running on (Z7-15)',
      [xTip('api-sh-4'), xTip('PROJ-5-1')], ['Hide the tab: it keeps running (its menu has End session)', 'Hide the tab: it keeps running (its menu has End session)']);
    window.HOLD_MS = 60000;
    ENDED.length = 0;
    const had = holds().length;
    endOf('api-sh-4');
    await waitFor(() => tabs().length === 2);
    check('an idle shell\'s End session is a hold, its words short: the tab gone at once, nothing sent while it holds',
      [tabs(), [...ENDED], !!$('.modal'), holds().length - had, words(holds().at(-1))],
      [['PROJ-5-1', 'api-sh'], [], false, 1, { text: 'Ending sh 4', also: '', undone: 'sh 4 keeps running', failed: 'Not ended', commit: { method: 'POST', url: '/api/sessions/end', body: { names: ['api-sh-4'] } } }]);
    const back = undoOf('Ending sh 4');
    if (back) back.run();
    await waitFor(() => tabs().includes('api-sh-4'), 3000, 'the idle shell\'s tab back on Undo');
    check('Undo keeps the idle shell: its tab back, nothing ended', [tabs(), [...ENDED]], [['PROJ-5-1', 'api-sh', 'api-sh-4'], []]);
    window.HOLD_MS = 0;
    endOf('api-sh-4');
    await waitFor(() => ENDED.includes('api-sh-4'), 3000, 'the idle shell ended once its hold went out');
    check('once its hold goes out the idle shell is ended, its tab gone', [tabs(), [...ENDED]], [['PROJ-5-1', 'api-sh'], ['api-sh-4']]);
    ENDED.length = 0;
    SESSIONS.push({ name: 'api-sh-9', kind: 'shell', workspace: WS, created: 1761000300, title: '', dead: true });
    await CB.term.show('api-sh-9');
    await waitFor(() => tabs().includes('api-sh-9'), 3000, 'the exited pane\'s tab');
    const held = holds().length;
    check('an exited pane\'s × says it closes the tab', xTip('api-sh-9'), 'Close the tab');
    x('api-sh-9');
    await waitFor(() => !tabs().includes('api-sh-9'), 3000, 'the exited pane\'s tab gone');
    check('an exited pane closes at once: no hold, ended and said', [holds().length - held, [...ENDED], TOASTS.slice(-1)], [0, ['api-sh-9'], ['Ended sh 9']]);
    ENDED.length = 0;
    const tab = $('#bTermTabs .term-tab[data-name="api-sh"]');
    tab.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const box = $('#bTermTabs .term-tab-rename');
    box.value = 'logs';
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    check('double-click renames a tab', labels(), ['Agent', 'logs']);
    $('#bTermTabs .term-tab[data-name="api-sh"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const again = $('#bTermTabs .term-tab-rename');
    again.value = '';
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    check('an empty name takes the given one back', labels(), ['Agent', 'sh']);
  }

  // ---- W122d (o-home's walk): a shell exits under 5s after the session list was read, and the board's
  // one read that says so is the last for a while (an unchanged one answers 304 and is not emitted). Its
  // tab's × says Close the tab at once, with motion and without, and ends it: no hold, nothing hidden.
  // The list is read again on that exit, so the tab learns how it exited.
  async function exits() {
    const xTip = n => $(`#bTermTabs .term-tab[data-name="${n}"] .term-tab-x`).title;
    const live = n => $(`#bTermTabs .term-tab[data-name="${n}"]:not(.mo-ghost)`);
    const inner = window.api;
    let reads = 0;
    window.api = (path, params, opts) => { if (path === 'sessions' && !(opts && opts.method)) reads++; return inner(path, params, opts); };
    try {
      for (const reduced of [true, false]) {
        CB.motion.reduced(reduced);
        const name = `api-sh-${reduced ? 70 : 71}`, says = reduced ? 'reduced motion' : 'motion';
        SESSIONS.push({ name, kind: 'shell', workspace: WS, created: 1761000400, title: '' });
        await CB.term.show(name);
        await waitFor(() => !!live(name), 3000, `${name}'s tab`);
        for (const x of document.getAnimations()) x.finish();
        const held = holds().length;
        // the shell exits: the server's list would say so (a list of its own, as each read is), and the board's read says so
        window.SESSIONS = SESSIONS.map(x => (x.name === name ? { ...x, dead: true, deadStatus: 0 } : x));
        CB.emit('dashboard', { data: { sessions: [{ state: 'exited', tmux: { session: name, dead: true } }] } });
        const tip = xTip(name), said = live(name).title.split('\n').includes('exited');
        x(name);
        await waitFor(() => ENDED.includes(name), 3000, `${name} ended on its ×`);
        for (const x of document.getAnimations()) x.finish();
        await waitFor(() => !live(name) && !$('#bTermTabs .mo-ghost'), 3000, `${name}'s tab gone, its ghost too`);
        check(`W122d (${says}): a shell that exited, the list read under 5s before and the board's read the only word of it, has its tab say exited and its × Close the tab, and the × ends it: no hold, nothing hidden`,
          [said, tip, holds().length - held, hiddenSays(), [...ENDED], TOASTS.slice(-1)], [true, 'Close the tab', 0, '', [name], [`Ended sh ${reduced ? 70 : 71}`]]);
        ENDED.length = 0;
        if (!reduced) continue;
        // the list read again on the exit: the tab says how it exited, without its ×
        const again = 'api-sh-72';
        SESSIONS.push({ name: again, kind: 'shell', workspace: WS, created: 1761000500, title: '' });
        await CB.term.show(again);
        await waitFor(() => !!live(again), 3000, `${again}'s tab`);
        const before = reads;
        window.SESSIONS = SESSIONS.map(x => (x.name === again ? { ...x, dead: true, deadStatus: 1 } : x));
        CB.emit('dashboard', { data: { sessions: [{ state: 'exited', tmux: { session: again, dead: true } }] } });
        await until(() => reads > before && /exited with status 1/.test(live(again).title), 2000, false);
        check('W122d: the board telling of an exit has the session list read again at once, under 5s after the last read: the tab says how it exited',
          [reads - before, live(again).title.split('\n').includes('exited with status 1'), xTip(again)], [1, true, 'Close the tab']);
        window.HOLD_MS = 0;
        x(again);
        await waitFor(() => ENDED.includes(again), 3000, `${again} ended`);
        ENDED.length = 0;
      }
    } finally {
      window.api = inner;
      CB.motion.reduced(null);
      CB.emit('dashboard', { data: {} });
    }
    check('W122d: the exited shells gone, the tabs are as they were', tabs(), ['PROJ-5-1', 'api-sh']);
    TOASTS.length = 0;
  }

  // ---- MO-flows-3 (b8deep): the tabs move in place: a new one comes in, a renamed one cross-fades
  // its label as it eases to its width, an ended one leaves as a ghost; the terminal under them never
  // moves. Motion on for this look; each change is caught as it is drawn, then finished.
  async function moves() {
    const durs = el => (el ? el.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).map(x => x.effect.getTiming().duration).sort((x, y) => x - y) : null);
    const strip = $('#bTermTabs .term-tabs'), tab = n => $(`#bTermTabs .term-tab[data-name="${n}"]:not(.mo-ghost)`), endAll = () => { for (const x of document.getAnimations()) x.finish(); };
    const surface = () => [...document.querySelectorAll('#bTerm, #bTerm *')].flatMap(e => e.getAnimations().filter(x => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)));
    const drawn = test => new Promise(resolve => {
      const mo = new MutationObserver(() => { const v = test(); if (v) { mo.disconnect(); resolve(v); } });
      mo.observe(strip, { childList: true, subtree: true, characterData: true });
      setTimeout(() => { mo.disconnect(); resolve(null); }, 8000);
    });
    const was = tabs(), kept = was.map(tab);
    CB.motion.reduced(false);
    try {
      const added = drawn(() => { const n = tabs().find(x => !was.includes(x)); return n && [n, durs(tab(n)), was.map(tab).every((el, i) => el === kept[i]), kept.map(el => durs(el).length)]; });
      $('#bTermTabs .term-add[data-new]').click();
      const got = await added;
      check('MO-flows-3: a new tab comes in (--motion-fast); the tabs already there are the same buttons, not moving', got && got.slice(1), [[120], true, was.map(() => 0)]);
      endAll();
      const name = got && got[0];
      tab(name).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const box = $('#bTermTabs .term-tab-rename');
      box.value = 'a much longer name';
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const t = tab(name), label = t.querySelector('.term-tab-label');
      check('MO-flows-3: a renamed tab is the same button; it eases to its new width (--motion-size)', [label && label.textContent, durs(t).includes(170)], ['a much longer name', true]);
      endAll();
      const before = t, again = () => { tab(name).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); const b = $('#bTermTabs .term-tab-rename'); b.value = 'short'; b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); };
      again();
      endAll();
      const gone = drawn(() => { const g = $(`#bTermTabs .term-tab.mo-ghost[data-name="${name}"]`); return g && [g.inert, durs(g)]; });
      tab(name).querySelector('.term-tab-x').click();
      check('MO-flows-3: a hidden tab leaves as a ghost no one can click (--motion-fast)', await gone, [true, [120]]);
      check('MO-flows-3: the terminal surface is never animated', surface().length, 0);
      check('MO-flows-3: the tab that was renamed twice is still that one button', before === t, true);
      endAll();
      await waitFor(() => !tab(name), 8000, 'the ghost gone');
      window.HOLD_MS = 0;
      await CB.term.kill(name); // the hidden one ended, for the cases after
      await waitFor(() => ENDED.includes(name) && !hiddenSays(), 8000, 'the hidden one ended');
    } finally { CB.motion.reduced(null); }
    ENDED.length = 0;
    TOASTS.length = 0;
  }

  // ---- a stopped agent: the pane offers Resume first, a fresh start second, never the first-run state
  async function stopped() {
    const ACTS = [];
    CB.inventory = { get: path => ({ path, key: 'PROJ-5', step: { tone: 'fail', primary: 'resume' } }) };
    CB.crew = { actInPlace: (path, act) => ACTS.push([path, act]) };
    CB.dash = { start: key => ACTS.push(['start', key]) };
    CB.emit('workspace', { path: WS });
    await waitFor(() => !!$('#bTerm .term-empty:not(.hidden) [data-agent]'));
    const btns = [...document.querySelectorAll('#bTerm .term-empty [data-agent], #bTerm .term-empty [data-kind]')].map(b => [b.textContent, b.classList.contains('primary')]);
    check('a stopped agent: the pane says so, Resume first and primary, a fresh start second', [/stopped/.test($('#bTerm .term-empty').textContent), btns], [true, [['Resume', true], ['Start session…', false], ['New shell', false]]]);
    $('#bTerm .term-empty [data-agent="resume"]').click();
    $('#bTerm .term-empty [data-agent="fresh"]').click();
    check('Resume is the header\'s own; Start session… the dialog', ACTS, [[WS, 'resume'], ['start', 'PROJ-5']]);
    const inSight = CB.term.starting(WS, 'Starting the agent…');
    check('while an agent is on its way the pane says Starting the agent…, not the empty state', $('#bTerm .term-empty').textContent, 'Starting the agent…');
    check('Z7-22: starting tells the note is in sight, and not for a workspace not shown', [inSight, CB.term.starting('/elsewhere', 'Sending round 1…'), CB.term.starting('/elsewhere', '')], [true, false, false]);
    // a3-13: a board read (which rewords the empty state) while the agent is on its way keeps the note
    CB.emit('dashboard', { data: {} });
    check('a3-13: a board read while the agent is on its way leaves Starting the agent…, no flash of the first-run state', [$('#bTerm .term-empty').textContent, !!$('#bTerm .term-empty [data-agent], #bTerm .term-empty [data-kind]')], ['Starting the agent…', false]);
    // a3-13: a round held for its Undo window says so from the click, with an Undo of its own
    let undone = 0;
    CB.term.starting(WS, 'Sending round 2…', { undo: () => { undone++; } });
    CB.emit('dashboard', { data: {} });
    const note = $('#bTerm .term-empty .term-starting');
    check('a3-13: a held round: the pane says Sending round 2… with Undo, through a board read', [note && note.firstChild && [...note.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim(), note && note.querySelector('[data-start-undo]') && note.querySelector('[data-start-undo]').textContent], ['Sending round 2…', 'Undo']);
    $('#bTerm [data-start-undo]').click();
    check('a3-13: the pane\'s Undo runs the send\'s Undo', undone, 1);
    CB.term.starting(WS, '');
  }

  // ---- w134d: the empty state's buttons keep their labels on one line inside their borders in a
  // pane as narrow as the workspace's at a 412, 380 and 360 window (100, 68 and 48px), wrapping onto
  // rows of their own instead; one too wide for the pane starts at its left and the pane scrolls to
  // the rest, never painting over what is beside it. A wide pane keeps them on one row.
  async function narrowEmpty() {
    const hostEl = document.getElementById('host'), pane = () => $('#bTerm .term-empty:not(.hidden)');
    const was = { inv: CB.inventory, width: hostEl.style.width, height: hostEl.style.height };
    const fits = (whole = false) => {
      const p = pane(), pr = p.getBoundingClientRect(), bad = [];
      if (p.firstElementChild.getBoundingClientRect().top < pr.top - 0.5) bad.push('its words start above the pane, out of reach');
      for (const b of p.querySelectorAll('button')) {
        const br = b.getBoundingClientRect(), cs = getComputedStyle(b), rg = document.createRange();
        rg.selectNodeContents(b);
        const rs = [...rg.getClientRects()].filter(q => q.width > 0), t = rg.getBoundingClientRect();
        const content = b.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
        const name = b.textContent.trim();
        if (new Set(rs.map(q => Math.round(q.top))).size > 1) bad.push(`${name}: its label runs to two lines`);
        if (t.height > content + 0.5) bad.push(`${name}: its label is ${Math.round(t.height)}px tall in a ${content}px content box`);
        if (t.left < br.left - 0.5 || t.right > br.right + 0.5 || t.top < br.top - 0.5 || t.bottom > br.bottom + 0.5) bad.push(`${name}: its label is outside its button`);
        if (br.left < pr.left - 0.5) bad.push(`${name}: starts left of the pane, out of reach`);
        if (br.top < pr.top - 0.5) bad.push(`${name}: starts above the pane, out of reach`);
        if (whole && br.width <= p.clientWidth && br.right > pr.left + p.clientLeft + p.clientWidth + 0.5) bad.push(`${name} (${Math.round(br.width)}px): past the pane's right edge though it fits its ${p.clientWidth}px`);
        if (br.right > pr.right + 0.5 && !(p.scrollWidth > p.clientWidth && /auto|scroll/.test(getComputedStyle(p).overflowX))) bad.push(`${name}: past the pane's right edge with no scroll to it`);
        if (br.bottom > pr.bottom + 0.5 && !(p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY))) bad.push(`${name}: below the pane with no scroll to it`);
      }
      return bad;
    };
    const rows = () => new Set([...pane().querySelector('.term-empty-btns').querySelectorAll('button')].map(b => Math.round(b.getBoundingClientRect().top))).size;
    try {
      for (const [state, set] of [['stopped', () => { CB.inventory = was.inv; }], ['fresh', () => { CB.inventory = { get: () => null }; }]]) {
        set();
        CB.emit('workspace', { path: WS });
        await waitFor(() => !!pane() && !!pane().querySelector('.term-empty-btns button'));
        for (const [w, win] of [['100px', 412], ['68px', 380], ['48px', 360]]) {
          hostEl.style.width = w;
          check(`w134d: ${state}, a ${w} pane (the ${win} window's): every label on one line inside its button, none out of reach${w === '100px' ? ', each that fits inside the pane' : ''}`, fits(w === '100px'), []);
        }
        Object.assign(hostEl.style, { width: '100px', height: '110px' });
        check(`w134d: ${state}, a 100px pane 110px tall: the words and buttons start below its top, the pane scrolling to the rest`, fits(true), []);
        hostEl.style.width = was.width; hostEl.style.height = was.height;
        check(`w134d: ${state}, a wide pane: the buttons on one row, inside the pane`, [rows(), fits()], [1, []]);
      }
    } finally { hostEl.style.width = was.width; hostEl.style.height = was.height; CB.inventory = was.inv; CB.emit('workspace', { path: WS }); }
  }

  // ---- Z7-16: New Claude shows its tab at once, starting; its dot never reads idle before it starts
  async function newClaude() {
    let release;
    window.HOLD_POST = new Promise(r => { release = r; });
    const made = CB.term.newSession('claude');
    await sleep(40);
    const op = $('#bTermTabs .term-tab.opening');
    check('Z7-16: New Claude puts its tab up at once, busy, its dot starting, before the server answers',
      [!!op, op && op.disabled, op && op.getAttribute('aria-busy'), op && op.querySelector('.cb-dot').dataset.state, op && op.querySelector('.term-tab-label').textContent],
      [true, true, 'true', 'starting', 'Claude']);
    release();
    window.HOLD_POST = null;
    const name = await made;
    await waitFor(() => !$('#bTermTabs .term-tab.opening') && !!$(`#bTermTabs .term-tab[data-name="${name}"]`));
    const tab = $(`#bTermTabs .term-tab[data-name="${name}"]`);
    {
      // Z7-13: the active tab's ✕, drawn 16px, takes clicks 24px across
      const reach = el => { const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, on = (px, py) => { const h = document.elementFromPoint(px, py); return !!h && (h === el || el.contains(h)); };
        return [Math.round(Math.min(r.width, r.height)) < 24, on(x, y - 11.5), on(x, y + 11.5), on(x - Math.max(11.5, r.width / 2 - 0.5), y)]; };
      check('Z7-13: the terminal tab\'s ✕, drawn under 24px, takes clicks 11.5px above and below and beside its middle', reach($(`#bTermTabs .term-tab[data-name="${name}"] .term-tab-x`)), [true, true, true, true]);
    }
    check('Z7-16: once made, its own tab takes the place, its dot still starting while the board knows no better',
      [!!tab, tab && tab.querySelector('.cb-dot').dataset.state, document.querySelectorAll('#bTermTabs .term-tab.opening').length], [true, 'starting', 0]);
  }

  // ---- the menu's End session ends the session once its hold goes out; the × hides the tab alone (W122a):
  // the session runs on, no hold, and the pane head's "N hidden" reopens it in a click
  async function closes() {
    window.HOLD_MS = 0;
    endOf('PROJ-5-1');
    await waitFor(() => ENDED.includes('PROJ-5-1'), 3000);
    check('the menu\'s End session is the same hold: gone out, the session ended and its tab gone', [holds().at(-1).text, [...ENDED], tabs()], ['Ending Agent', ['PROJ-5-1'], ['api-sh']]);
    check('w127c: with nothing hidden the pane head\'s count stays, "None hidden", disabled, why its tooltip; a click does nothing',
      (() => { const b = hiddenBtn(), was = MENUS.length; b.click(); return [b.textContent, b.disabled, b.title, b.checkVisibility(), MENUS.length - was]; })(), ['None hidden', true, 'No hidden terminals', true, 0]);
    let had = holds().length;
    x('api-sh');
    await sleep(300); // past a hold of 0 ms going out, had there been one
    $('#bTermTabs .term-add[data-menu]').click();
    check('W122a: × hides the tab: the session runs on, not ended and no hold; the pane head says "1 hidden" and the + menu lists it',
      [[...ENDED], tabs(), holds().length - had, hiddenSays(), (MENUS.at(-1) || []).includes('Reopen sh')], [['PROJ-5-1'], [], 0, '1 hidden', true]);
    hiddenBtn().click();
    await waitFor(() => tabs().includes('api-sh'), 3000, 'the hidden one back');
    check('W122a: a click on "1 hidden" reopens it, its tab back and shown, nothing hidden', [tabs(), ($('#bTermTabs .term-tab.active') || {}).dataset?.name, hiddenSays()], [['api-sh'], 'api-sh', '']);
    // two hidden: its click is a menu of them, a click each
    $('#bTermTabs .term-add[data-new]').click();
    await waitFor(() => tabs().length === 2);
    const other = tabs().find(n => n !== 'api-sh');
    had = holds().length;
    $(`#bTermTabs .term-tab[data-name="${other}"]`).dispatchEvent(new MouseEvent('mousedown', { button: 1, bubbles: true, cancelable: true }));
    x('api-sh');
    await sleep(300);
    const menus = MENUS.length;
    hiddenBtn().click();
    const rows = MENUS.length > menus ? MENUS.at(-1) : [];
    check('W122a: a middle-click hides too; two hidden: "2 hidden", whose click lists both to reopen, nothing ended',
      [tabs(), hiddenSays(), rows.filter(r => /^Reopen /.test(r)).length, [...ENDED], holds().length - had], [[], '2 hidden', 2, ['PROJ-5-1'], 0]);
    const item = (MENU_ITEMS.at(-1) || []).find(i => /Reopen sh</.test(String(i.html)) || String(i.html).replace(/<[^>]+>/g, '') === 'Reopen sh');
    if (item) item.action();
    await waitFor(() => tabs().includes('api-sh'), 3000, 'sh back from the menu');
    check('W122a: its row reopens that one; the other stays hidden, "1 hidden"', [tabs(), hiddenSays()], [['api-sh'], '1 hidden']);
    hiddenBtn().click();
    await waitFor(() => tabs().includes(other), 3000, 'the other back');
    check('W122a: and its click reopens the last one at once', [tabs().slice().sort(), hiddenSays()], [['api-sh', other].sort(), '']);
    // both hidden again, as the cases after it start: a workspace with no terminal shown
    x('api-sh');
    x(other);
    await waitFor(() => !tabs().length, 3000, 'both hidden');
  }

  // ---- End several… is one hold of one request, POST /api/sessions/end (CONTRACT section 9): the picker
  // closes at the click, the hold says what ends by its label or how many, and once it is done each
  // session the answer ended is gone from the tabs, one refused kept; Undo ends nothing, Cancel says nothing
  async function endsSeveral() {
    const several = async () => {
      const t = $('#bTermTabs .term-tab:not(.opening)');
      t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const it = (MENU_ITEMS.at(-1) || []).find(i => /End several/.test(String(i.html)));
      if (it) it.action();
      await waitFor(() => $('.modal.term-end'), 3000);
      return $('.modal.term-end');
    };
    const more = async n => { for (let k = tabs().length; k < n; k++) { const had = tabs().length; $('#bTermTabs .term-add[data-new]').click(); await waitFor(() => tabs().length > had); } };
    const holds = () => NOTES.filter(x => x.kind === 'hold');
    const last = () => holds().at(-1) || {}; // the latest hold, {} for none
    await more(3);
    let m = await several();
    const picked = [...m.querySelectorAll('input[data-name]')].filter(b => b.checked).map(b => b.dataset.name);
    ENDED.length = 0;
    let had = holds().length;
    const toasts = TOASTS.length;
    window.AFTER_END = async () => { window.dispatchEvent(new Event('focus')); await sleep(100); };
    $('.ok', m).click();
    check('End several… closes its picker at the click and holds one request for all it picked, about the workspace', [!!$('.modal.term-end'), picked.length > 1, holds().length - had, last().text, last().failed, last().commit, last().place],
      [false, true, 1, `Ending ${picked.length} terminals`, 'Not all ended', { method: 'POST', url: '/api/sessions/end', body: { names: picked } }, { view: 'terminal', ref: WS }]);
    await waitFor(() => picked.every(n => !tabs().includes(n)), 3000);
    window.AFTER_END = null;
    check('gone out, it ended each, one request, and their tabs are gone', [[...ENDED], picked.filter(n => tabs().includes(n))], [picked, []]);
    check('a refresh while its answer comes back says nothing ended by itself: the hold says it', TOASTS.slice(toasts).filter(t => / ended$/.test(t)), []);

    await more(2);
    m = await several();
    $('.none', m).click();
    const one = [...m.querySelectorAll('input[data-name]')].find(b => /^api-sh-\d+$/.test(b.dataset.name));
    one.click();
    ENDED.length = 0;
    $('.ok', m).click();
    check('End several… with one checked names it, as its tab reads', [last().text, last().done, last().failed], [`Ending sh ${one.dataset.name.split('-').pop()}`, `Ended sh ${one.dataset.name.split('-').pop()}`, 'Not ended']);
    await waitFor(() => !tabs().includes(one.dataset.name), 3000);
    check('one checked, it ended that one only', [...ENDED], [one.dataset.name]);

    await more(3);
    m = await several();
    $('.all', m).click();
    const all = [...m.querySelectorAll('input[data-name]')].map(b => b.dataset.name), kept = all.find(n => /^api-sh-\d+$/.test(n));
    REFUSE_END.add(kept);
    ENDED.length = 0;
    $('.ok', m).click();
    await waitFor(() => all.filter(n => n !== kept).every(n => !tabs().includes(n)), 3000);
    check('one refused: the others ended and their tabs gone, the refused one\'s tab kept', [[...ENDED], tabs().includes(kept)], [all.filter(n => n !== kept), true]);
    REFUSE_END.clear();

    await more(2);
    window.HOLD_MS = 60000;
    m = await several();
    const before = tabs();
    ENDED.length = 0;
    $('.ok', m).click();
    TOAST_ACTS.filter(a => a.label === 'Undo').at(-1).run();
    await new Promise(r => setTimeout(r, 50));
    window.HOLD_MS = 0;
    check('Undo on its hold ends nothing and keeps every tab', [[...ENDED], tabs()], [[], before]);

    m = await several();
    had = holds().length;
    $('.cancel', m).click();
    check('Cancel ends nothing and holds nothing', [!!$('.modal.term-end'), holds().length - had], [false, 0]);
  }

  // ---- Kill (the palette's, a Board card's End session): a hold, its tab gone at once, the session
  // ended only once the hold ends; Undo brings the tab back with nothing ended
  async function kills() {
    for (let n = tabs().length; n < 2; n++) { const had = tabs().length; $('#bTermTabs .term-add[data-new]').click(); await waitFor(() => tabs().length > had); }
    const name = tabs()[tabs().length - 1];
    ENDED.length = 0;
    window.HOLD_MS = 60000;
    const ending = CB.term.kill(name);
    const hold = NOTES[NOTES.length - 1];
    check('Kill asks nothing: a hold, saying what stops, its tab gone at once, nothing ended yet',
      [hold.kind, hold.text.startsWith('Ending '), hold.also, hold.failed, !!$('.cf-dialog'), tabs().includes(name), ENDED], ['hold', true, 'The programs running in it stop.', 'Not ended', false, false, []]);
    check('a second Kill meanwhile does nothing', [await CB.term.kill(name), NOTES.filter(n => n.kind === 'hold').length], [false, NOTES.filter(n => n.kind === 'hold').length]);
    TOAST_ACTS.filter(a => a.label === 'Undo').pop().run();
    check('Undo ends nothing and brings its tab back', [await ending, ENDED, tabs().includes(name)], [false, [], true]);
    window.HOLD_MS = 0;
    const toasts = TOASTS.length;
    window.AFTER_END = async () => { window.dispatchEvent(new Event('focus')); await sleep(100); };
    check('once the hold ends, the session is ended and its tab stays gone', [await CB.term.kill(name), ENDED, tabs().includes(name), NOTES.at(-1).place], [true, [name], false, { view: 'terminal', ref: WS }]);
    window.AFTER_END = null;
    check('a refresh while its answer comes back says nothing ended by itself: the hold says it', TOASTS.slice(toasts).filter(t => / ended$/.test(t)), []);
  }

  // ---- Resume of a claude that exited before a conversation began: nothing to lose, so it restarts in
  // a new conversation at once, asking nothing, and says so
  async function resumesNone() {
    const was = tabs().slice();
    ENDED.length = 0;
    const name = 'old-claude';
    SESSIONS.push({ name, kind: 'claude', workspace: WS, created: 1761000200, title: '', dead: true });
    await CB.term.show(name);
    await waitFor(() => tabs().includes(name));
    const notes = NOTES.length;
    // a question would leave it waiting on an answer: the check reads what it did within 3 s
    await Promise.race([CB.term.resume(name), sleep(3000)]);
    const said = NOTES.slice(notes).find(n => n.kind === 'result');
    check('Resume with no conversation restarts claude in a new one at once, asking nothing, and says so',
      [!!$('.cf-dialog'), ENDED, tabs().includes(name), tabs().length, said && said.text.startsWith('Restarted claude in '), said && said.also],
      [false, [name], false, was.length + 1, true, 'It exited before a conversation began, so there was nothing to resume.']);
  }

  // ---- a start that fails, its caller told why (claude.js's start and send) rather than a failure
  // of its own; with no caller to tell, a failure says it
  async function startFails() {
    const notes = NOTES.length, was = tabs().slice();
    window.START_FAILS = 'the server is down';
    let why = null;
    const name = await CB.term.newSession('claude', { failed: w => { why = w; } });
    const told = NOTES.slice(notes).map(n => [n.kind, n.text]);
    const alone = await CB.term.newSession('claude');
    delete window.START_FAILS;
    check('a start that fails tells its caller why and says nothing itself; with no caller, a failure says it',
      [name, why, told, alone, NOTES.slice(notes).map(n => [n.kind, n.text]), tabs()], [null, 'the server is down', [], null, [['fail', 'Cannot start claude: the server is down']], was]);
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [start, opens, plus, exits, moves, closes, stopped, narrowEmpty, newClaude, endsSeveral, kills, resumesNone, startFails]) {
      OUT.phase = phase.name;
      await phase();
      write();
    }
    delete OUT.phase;
  } catch (err) { OUT.error = String(err && err.stack || err); }
  check('the page threw no error', ERRORS, []);
  OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
  document.getElementById('out').textContent = JSON.stringify(OUT, null, 1);
})();
