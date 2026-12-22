'use strict';
// terminalcases.js: the browser tests of the Terminal tab's Close dialog, run in terminal.html
// (run.mjs). A tab's × asks whether to end the session too (an idle shell's ends it at once), which it does as the dialog opens, a
// destructive action: Close in the danger style and the keyboard on Cancel, as every question before
// one starts, a shell's and a claude session's alike; unchecked, Close Tab Only is its primary action,
// and checked again Close is the danger style's again; Esc closes it, nothing ended; Close ends the
// session (DELETE /api/sessions) and Close Tab Only closes its tab alone. It writes {cases: [{label,
// ok, got, want}], error} into #out.
(async () => {
  const OUT = { cases: [] };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'true'); return false; } await sleep(20); } return true; }
  // waitFor: until for a wait the steps after it rely on (until fails loudly on a timeout)
  const waitFor = until;
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });

  const dialog = () => $('.modal.term-close');
  const tabs = () => [...document.querySelectorAll('#bTermTabs .term-tab:not(.opening)')].map(t => t.dataset.name); // the sessions' tabs, not one on its way (Z7-16)
  // ask clicks the × of a session's tab, which opens the Close dialog
  async function ask(name) {
    $(`#bTermTabs .term-tab[data-name="${name}"] .term-tab-x`).click();
    await waitFor(() => dialog());
    return dialog();
  }
  // looks is the dialog's action as it shows, its style, and the button the keyboard is on
  const looks = m => {
    const ok = $('.ok', m), a = document.activeElement;
    return { ok: ok.textContent, style: ['danger', 'primary'].filter(c => ok.classList.contains(c)), keyboard: a && a.matches('.modal.term-close button') ? a.textContent : a && a.tagName };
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

  // ---- the dialog as it opens, its checkbox, Esc
  async function opens() {
    const m = await ask('api-sh'), end = $('.end', m);
    check('a tab\'s × asks while something may run, End what runs in it checked: End in the danger style, the keyboard on Cancel', [end.checked, looks(m)],
      [true, { ok: 'End', style: ['danger'], keyboard: 'Cancel' }]);
    check('the dialog names the terminal by what it is, not by its id', $('h2', m).textContent, 'End sh?');
    end.click();
    check('unchecked, Close tab only is its primary action', [end.checked, looks(m).ok, looks(m).style], [false, 'Close tab only', ['primary']]);
    end.click();
    check('checked again, End in the danger style', [end.checked, looks(m).ok, looks(m).style], [true, 'End', ['danger']]);
    $('.cancel', m).focus();
    key('Escape');
    check('Esc closes it, nothing ended', [!!dialog(), ENDED, tabs()], [false, [], ['PROJ-5-1', 'api-sh']]);
    const c = await ask('PROJ-5-1');
    check('a claude session\'s too, its conversation to resume later', [$('.tc-note', c).textContent, looks(c)],
      ['Its conversation can be resumed later.', { ok: 'End', style: ['danger'], keyboard: 'Cancel' }]);
    $('.cancel', c).click();
    check('Cancel closes it, nothing ended', [!!dialog(), ENDED], [false, []]);
  }

  // ---- the + makes a shell at once; the other kinds are under its arrow; an idle shell ends with no question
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
    check('each tab\'s × says what it does: an idle shell ends at once, an agent asks first (Z7-15)',
      [xTip('api-sh-4'), xTip('PROJ-5-1')], ['End the shell and close the tab (nothing runs in it)', 'Close the tab (asks whether to end what runs in it)']);
    $('#bTermTabs .term-tab[data-name="api-sh-4"] .term-tab-x').click();
    await waitFor(() => tabs().length === 2);
    check('an idle shell ends at once and says so: no question', [tabs(), ENDED, !!dialog(), TOASTS.slice(-1)], [['PROJ-5-1', 'api-sh'], ['api-sh-4'], false, ['Ended sh 4']]);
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
      check('MO-flows-3: an ended tab leaves as a ghost no one can click (--motion-fast)', await gone, [true, [120]]);
      check('MO-flows-3: the terminal surface is never animated', surface().length, 0);
      check('MO-flows-3: the tab that was renamed twice is still that one button', before === t, true);
      endAll();
      await waitFor(() => !tab(name));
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

  // ---- End ends the session; Close tab only closes the tab alone
  async function closes() {
    let m = await ask('PROJ-5-1');
    const asked = $('h2', m).textContent, toasts = TOASTS.length;
    $('.ok', m).click();
    await waitFor(() => !dialog());
    check('Close ends the session and its tab goes', [ENDED, tabs()], [['PROJ-5-1'], ['api-sh']]);
    check('Z7-15: an End the dialog asked for says so as an idle shell\'s does: Ended and the name it asked about', [asked, TOASTS.slice(toasts)], ['End Agent?', ['Ended Agent']]);
    m = await ask('api-sh');
    $('.end', m).click();
    $('.ok', m).click();
    await waitFor(() => !dialog());
    check('Close Tab Only closes the tab, the session left running, and says nothing ended', [ENDED, tabs(), TOASTS.slice(toasts + 1)], [['PROJ-5-1'], [], []]);
  }

  // ---- End several… says what it ended, as an idle shell's End does (Z7-15): the one by its name, more by
  // their number; nothing when it ended nothing
  async function endsSeveral() {
    const several = async () => {
      const t = $('#bTermTabs .term-tab:not(.opening)');
      t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const it = (MENU_ITEMS.at(-1) || []).find(i => /End several/.test(String(i.html)));
      if (it) it.action();
      await waitFor(() => $('.modal.term-end'), 3000);
      return $('.modal.term-end');
    };
    for (let n = tabs().length; n < 3; n++) { const had = tabs().length; $('#bTermTabs .term-add[data-new]').click(); await waitFor(() => tabs().length > had); }
    let m = await several();
    const picked = [...m.querySelectorAll('input[data-name]')].filter(b => b.checked).map(b => b.dataset.name);
    ENDED.length = 0;
    TOASTS.length = 0;
    $('.ok', m).click();
    await waitFor(() => !$('.modal.term-end'), 3000);
    check('Z7-15: End several… ends those checked and says how many', [picked.length > 1, [...ENDED], [...TOASTS]], [true, picked, [`Ended ${picked.length} terminals`]]);
    for (let n = tabs().length; n < 2; n++) { const had = tabs().length; $('#bTermTabs .term-add[data-new]').click(); await waitFor(() => tabs().length > had); }
    m = await several();
    $('.none', m).click();
    const one = [...m.querySelectorAll('input[data-name]')].find(b => /^api-sh-\d+$/.test(b.dataset.name));
    one.click();
    ENDED.length = 0;
    TOASTS.length = 0;
    $('.ok', m).click();
    await waitFor(() => !$('.modal.term-end'), 3000);
    check('Z7-15: End several… with one checked says its name, as its tab reads', [[...ENDED], [...TOASTS]], [[one.dataset.name], [`Ended sh ${one.dataset.name.split('-').pop()}`]]);
    for (let n = tabs().length; n < 2; n++) { const had = tabs().length; $('#bTermTabs .term-add[data-new]').click(); await waitFor(() => tabs().length > had); }
    m = await several();
    $('.cancel', m).click();
    check('Z7-15: Cancel ends nothing and says nothing', [!!$('.modal.term-end'), TOASTS.length], [false, 1]);
  }

  const write = () => { document.getElementById('out').textContent = JSON.stringify({ ...OUT, passed: `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}` }, null, 1); };
  try {
    for (const phase of [start, opens, plus, moves, closes, stopped, newClaude, endsSeveral]) {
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
