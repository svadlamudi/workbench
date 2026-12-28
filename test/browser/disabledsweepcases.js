'use strict';
// disabledsweepcases.js: the controls of the Agent pane and the Terminals that a state once hid (w127c),
// run in disabledsweep.html: each drawn in that state, in its place, disabled, why its tooltip (a menu
// row's second line), and a click on it, at its words or its icon, does nothing. ACME-14 has no agent
// session: the session head's Feed, Open terminal and Stop ("Not running"); the workspace header's
// agent menu's rows. ACME-12's session waits: Stop "Not running", then "Stop" once it works; its chats'
// menu's Rename chat… for a new chat; its terminals' tab menu (its agent's Claude, running, the only
// one) and the count of hidden terminals, "None hidden". ACME-15 is no project yet: the composer's
// pickers and the Agent's bar, the terminals' ▾ New rows. An image uploading: its thumbnail. With no
// workspace open: the terminals' + and ▾. It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 8000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'done'); return false; } await sleep(30); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const shown = el => !!el && el.checkVisibility();
  const afHead = () => $1('#rpAgent .af-head');
  // ctl is a control as drawn: shown, its words, disabled, its tooltip
  const ctl = el => (el ? [shown(el), el.textContent.trim(), el.disabled, el.title] : null);
  // posts are the requests that change something, as the stand-in server heard them
  const posts = () => CALLS.filter(c => !c.startsWith('GET ')).length;
  // tapIn clicks at a control's words or icon, a child of it: where a click on a disabled button
  // still reaches a handler on its parent
  const tapIn = el => { const at = (el && el.querySelector('span, svg, img')) || el; if (at) at.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); };
  const menuOpen = () => shown($1('#menu')) && !!$1('#menu .cb-mi');
  // rows are the menu's rows: its label, its second line, disabled
  const rows = () => [...document.querySelectorAll('#menu .cb-mi')].map(r => [r.querySelector('.cb-mlabel').textContent.trim(), (r.querySelector('.cb-mdesc') || {}).textContent || '', r.classList.contains('disabled')]);
  const shut = async () => { if (typeof hideMenu === 'function') hideMenu(); await until(() => !menuOpen(), 3000, 'the menu closed'); };
  // agentRows are the workspace header's agent menu's rows for a workspace (wsheader.js agentMenu):
  // each label, its second line, disabled, and for a disabled one whether its run does nothing
  const agentRows = path => {
    const it = CB.inventory.get(path), was = posts(), out = [];
    for (const m of CB.shell.menus.items('agent', it).filter(m => m !== 'sep')) {
      out.push([m.label, m.desc || '', !!m.disabled]);
      if (m.disabled) { m.run(); if (m.action) m.action(); }
    }
    return { rows: out, posted: posts() - was, menu: menuOpen() };
  };
  const spans = ns => ns.reduce((rs, n) => { const r = rs[rs.length - 1]; if (r && r[1] === n - 1) r[1] = n; else rs.push([n, n]); return rs; }, []).map(([a, b]) => `${a}–${b}`);
  // told waits on the frame that tells el's new size, the app's observers told first
  const told = el => new Promise(resolve => { const ro = new ResizeObserver(() => { ro.disconnect(); setTimeout(resolve); }); ro.observe(el); });
  // looksOff is how a disabled control is drawn: in the disabled text colour, with no hover
  // background, the arrow cursor
  let offColour = '';
  const looksOff = el => {
    if (!offColour) { const p = document.createElement('span'); p.style.color = 'var(--text-disabled)'; document.body.append(p); offColour = getComputedStyle(p).color; p.remove(); }
    if (!el) return null;
    const cs = getComputedStyle(el);
    return [cs.color === offColour, cs.cursor];
  };
  const NO_SESSION = 'No agent session in this workspace', IDLE = "The agent isn't working: nothing to stop";
  const NO_PROJECT = 'This workspace is no project yet: the agent can read it once its ticket session created it.';

  async function openWs(path, pid) {
    await CB.ws.open(path);
    return until(() => CB.ws.active() && CB.ws.active().path === path && (!pid || S.pid === pid), 8000, `${path} open`);
  }

  async function run() {
    await until(() => window.READY, 20000, 'the app ready');
    // the terminals' xterm.js never loads: their tabs and menus draw, no terminal starts
    const load = CB.loadScript;
    CB.loadScript = src => (/xterm/.test(src) ? new Promise(() => {}) : load(src));

    // ACME-14, no agent session
    await part(async () => {
      await openWs(OV.P.a14, 'acme-14');
      await until(() => CB.panes.active('bottom') === 'agent' && (!shown(afHead()) || !!afHead().querySelector('.af-tab[data-af="feed"]:disabled')), 8000, 'ACME-14\'s session head drawn, with no session');
      const head = afHead(), tab = id => head && head.querySelector(`.af-tab[data-af="${id}"]`), stop = () => head && head.querySelector('.af-stop');
      check('no session: the session head stays, Feed and Open terminal disabled with why, Chats shown, Stop "Not running", disabled, why its tooltip',
        [shown(head), ctl(tab('feed')), [ctl(tab('chats')), tab('chats') && tab('chats').getAttribute('aria-selected')], ctl(tab('terminal')), ctl(stop())],
        [true, [true, 'Feed', true, NO_SESSION], [[true, 'Chats', false, ''], 'true'], [true, 'Open terminal', true, NO_SESSION], [true, 'Not running', true, NO_SESSION]]);
      check('no session: "Not running" looks disabled: dimmed, the arrow cursor', looksOff(stop()), [true, 'default']);
      const was = posts();
      for (const b of [tab('feed'), tab('terminal'), stop()]) tapIn(b);
      await sleep(100);
      check('no session: a click on Feed, Open terminal or Stop does nothing: Chats stays shown, the Agent below, nothing sent',
        [tab('chats') && tab('chats').getAttribute('aria-selected'), CB.panes.active('bottom'), posts() - was], ['true', 'agent', 0]);
      check('no session: the agent menu draws each row, disabled with why as its second line; a disabled row does nothing',
        agentRows(OV.P.a14), { rows: [['Message agent…', 'No agent runs here', true], ['Send selection', 'Select lines in the editor first', true], ['Attach file or capture…', '', false],
          ['Open its terminal', NO_SESSION, true], ['Stop now', 'Not running', true], ['Model', 'No agent session to restart', true], ['Permissions', 'No agent session to restart', true],
          ['Side chat', '', false], ['Review this diff with Codex', '', false]], posted: 0, menu: false });
    });

    // ACME-12, its session waiting, then working
    await part(async () => {
      await openWs(OV.P.a12, 'acme-12');
      await until(() => shown(afHead()) && !!afHead().querySelector('.af-tab[data-af="feed"]:not(:disabled)') && !!afHead().querySelector('.af-stop'), 8000, 'ACME-12\'s session head drawn');
      const stop = () => afHead().querySelector('.af-stop');
      check('a waiting session: Stop stays, "Not running", disabled, why its tooltip', ctl(stop()), [true, 'Not running', true, IDLE]);
      const was = posts();
      tapIn(stop());
      await sleep(100);
      check('a waiting session: a click on "Not running" sends nothing', posts() - was, 0);
      check('a waiting session: the agent menu\'s Stop now is drawn, disabled, "Not running" its second line',
        agentRows(OV.P.a12).rows.filter(r => r[0] === 'Stop now'), [['Stop now', 'Not running', true]]);
      window.AR_WORKING = true;
      await CB.dash.refresh();
      await until(() => stop() && !stop().disabled, 8000, 'Stop enabled once the session works');
      check('a working session: the same place reads Stop, enabled', ctl(stop()), [true, 'Stop', false, 'Interrupts the agent at once (Esc Esc)']);
      window.AR_WORKING = false;
      await CB.dash.refresh();
      await until(() => stop() && stop().disabled, 8000, 'Stop disabled once the session waits again');
    });

    // ACME-12's chats' menu: a new chat has nothing to rename
    await part(async () => {
      await until(() => shown($1('#rpAgentBar .ag-conv')) && !$1('#rpAgentBar .ag-conv').disabled, 8000, 'ACME-12\'s chats\' menu');
      $1('#rpAgentBar .ag-conv').click();
      await until(menuOpen, 3000, 'the chats\' menu open');
      check('a new chat: the chats\' menu draws Rename chat…, disabled, why its second line',
        rows().filter(r => r[0] === 'Rename chat…'), [['Rename chat…', 'A new chat has nothing to rename yet', true]]);
      const row = [...document.querySelectorAll('#menu .cb-mi')].find(r => /Rename chat/.test(r.textContent));
      if (row) row.click();
      await sleep(100);
      check('a new chat: a click on Rename chat… starts no rename', !!$1('#rpAgentBar input, #rpAgentBar [contenteditable="true"]'), false);
      await shut();
    });

    // ACME-12's terminals: its agent's Claude, running, the only one
    await part(async () => {
      CB.panes.show('terminal');
      await until(() => CB.panes.active('bottom') === 'terminal' && !!$1('#bTermTabs .term-tab[data-name="ACME-12-1"]'), 8000, 'ACME-12\'s terminal tab');
      const count = $1('#bTermTabs .term-hidden');
      check('nothing hidden: the count stays, "None hidden", disabled, why its tooltip', ctl(count), [true, 'None hidden', true, 'No hidden terminals']);
      const was = posts();
      tapIn(count);
      await sleep(100);
      check('nothing hidden: a click on "None hidden" opens nothing', [menuOpen(), posts() - was], [false, 0]);
      // short of room the count is its icon alone, then a row of the slot head's ⋯, never cut, never
      // squeezing a tab out of sight
      const slot = $1('#bpanel'), head = slot.querySelector(':scope > .pane-head'), words = [], bare = [], gone = [], cut = [], tabCut = [];
      for (let w = 300; w <= 600; w += 2) {
        slot.style.width = w + 'px';
        slot.style.minWidth = '0';
        await told(head);
        if (!shown($1('#bTermTabs'))) continue;
        (count.classList.contains('gone') ? gone : count.classList.contains('bare') ? bare : words).push(w);
        if (wbutil.overflows($1('#bTermTabs'))) cut.push(w);
        if (!count.classList.contains('gone') && wbutil.overflows($1('#bTermTabs .term-tabs'))) tabCut.push(w);
      }
      check('short of room the count is its words, then its icon alone (its words its accessible name), then gone, never squeezing the tab; nothing cut',
        { words: [words[0], words.at(-1)], bare: [bare[0], bare.at(-1)], gone: [gone[0], gone.at(-1)], cut, tabCut, name: count.getAttribute('aria-label') },
        { words: [482, 600], bare: [424, 480], gone: [320, 422], cut: [], tabCut: [], name: 'None hidden' });
      slot.style.width = gone.length ? gone[0] + 'px' : '';
      await told(head);
      head.querySelector(':scope > .pane-act[data-act="menu"]').click();
      await until(menuOpen, 3000, 'the slot head\'s ⋯ open');
      check('gone for room, the count is the first row of the slot head\'s ⋯, disabled, why its second line', rows()[0], ['None hidden', 'No hidden terminals', true]);
      await shut();
      slot.style.width = slot.style.minWidth = '';
      await told(head);
      const tab = $1('#bTermTabs .term-tab[data-name="ACME-12-1"]');
      tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window }));
      await until(menuOpen, 3000, 'the tab\'s menu open');
      check('a running Claude, the only terminal: its menu draws Resume Claude and End several…, disabled, why their second line',
        rows().filter(r => /^(Resume|Restart) Claude$|^End several…$/.test(r[0])), [['Resume Claude', 'Claude is still running', true], ['End several…', 'Only one terminal here', true]]);
      const p0 = posts();
      for (const r of [...document.querySelectorAll('#menu .cb-mi.disabled')]) r.click();
      await sleep(100);
      check('a running Claude: a click on a disabled row sends nothing', posts() - p0, 0);
      await shut();
      CB.panes.show('agent');
      await until(() => CB.panes.active('bottom') === 'agent', 5000, 'the Agent below again');
    });

    // w127g: a pending ticket tab shows its own state, nothing of the workspace shown before it, from
    // the frame after the switch (agentfeed draws once a frame, CB.draws)
    await part(async () => {
      const feedText = () => (shown($1('#rpAgent .af-scroll')) ? $1('#rpAgent .af-scroll').textContent : '');
      CB.agentFeed.setMode('feed');
      await until(() => /Streamed the ACME-12 exports/.test(feedText()), 8000, 'ACME-12\'s feed drawn');
      await openWs(OV.P.a15);
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const head = afHead(), word = head.querySelector('.af-state'), feed = head.querySelector('.af-tab[data-af="feed"]'), stop = head.querySelector('.af-stop');
      check('from a workspace with a session to a pending one, a frame on: the head and feed name nothing of the first: no "waiting", Feed and Stop disabled with no session, Chats shown, no feed',
        [word ? word.textContent : '', ctl(feed), head.querySelector('.af-tab[data-af="chats"]').getAttribute('aria-selected'), stop && stop.title, $1('#rpAgent').classList.contains('af-mode-feed'), /ACME-12/.test($1('#rpAgent').innerText)],
        [word && word.textContent !== 'waiting' ? word.textContent : 'not waiting', [true, 'Feed', true, NO_SESSION], 'true', NO_SESSION, false, false]);
    });

    // ACME-15, no project yet
    await part(async () => {
      await openWs(OV.P.a15);
      // the chat shown, not the feed, in a pane tall enough for the composer's foot: a short one shows
      // only Send there while the composer has not the focus, and with no project it takes none
      CB.agentFeed.setMode('chats');
      await until(() => shown($1('#rpAgent textarea')) && !$1('#rpAgent').classList.contains('ag-short'), 5000, 'ACME-15\'s composer, the pane not short');
      await until(() => shown($1('#rpAgentBar .ag-conv')) && $1('#rpAgentBar .ag-conv').disabled, 8000, 'ACME-15\'s Agent bar drawn, disabled');
      check('no project: the chats\' menu and New chat stay in the bar, disabled, why their tooltip',
        [ctl($1('#rpAgentBar .ag-conv')), ctl($1('#rpAgentBar .ag-new'))], [[true, 'New chat', true, NO_PROJECT], [true, '', true, NO_PROJECT]]);
      const picks = ['.ag-model', '.ag-effort', '.ag-access'].map(s => $1('#rpAgent ' + s));
      check('no project: the composer\'s Model, Effort and Access stay in their row, disabled, why their tooltip',
        picks.map(ctl), [[true, 'Model', true, NO_PROJECT], [true, 'Effort', true, NO_PROJECT], [true, 'Access', true, NO_PROJECT]]);
      check('no project: the chats\' menu, New chat and the pickers look disabled: dimmed, the arrow cursor',
        [$1('#rpAgentBar .ag-conv'), $1('#rpAgentBar .ag-new'), ...picks].map(looksOff), Array(5).fill([true, 'default']));
      const was = posts();
      for (const b of [$1('#rpAgentBar .ag-conv'), $1('#rpAgentBar .ag-new'), ...picks]) tapIn(b);
      await sleep(100);
      check('no project: a click on any of them opens nothing and sends nothing', [menuOpen(), posts() - was], [false, 0]);
      $1('#bTermTabs .term-more').click();
      await until(menuOpen, 3000, 'the terminals\' ▾ menu open');
      const why = 'ACME-15 doesn\'t exist yet: the ticket session creates it';
      check('no project: the terminals\' ▾ draws New shell, Claude and Codex, disabled, why their second line; the ticket workspace offered',
        rows(), [['New shell', why, true], ['New Claude', why, true], ['New Codex', why, true], ['New ticket workspace…', '', false]]);
      const p0 = posts();
      for (const r of [...document.querySelectorAll('#menu .cb-mi.disabled')]) r.click();
      await sleep(100);
      check('no project: a click on a disabled New row starts nothing', posts() - p0, 0);
      await shut();
    });

    // an image uploading: its thumbnail stays a button, disabled
    await part(async () => {
      const box = document.createElement('div'), el = document.createElement('div');
      box.className = 'ag-box';
      box.style.cssText = 'width: 400px;';
      box.append(el);
      document.body.append(box);
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
      CB.attach.tray(el).add([new File([png], 'shot.png', { type: 'image/png' })]);
      await until(() => !!el.querySelector('.attach-chip .ld-spin'), 5000, 'the image uploading');
      const open = el.querySelector('.attach-chip .attach-open'), opened = window.open;
      let wins = 0;
      window.open = () => { wins++; return null; };
      check('uploading: the thumbnail stays a button, disabled, "Uploading…" its tooltip, the arrow cursor', open && [open.disabled, open.title, getComputedStyle(open).cursor], [true, 'Uploading…', 'default']);
      tapIn(open);
      await sleep(100);
      check('uploading: a click on the thumbnail shows nothing', [wins, !!$1('.lightbox, .attach-lightbox, .cb-lightbox')], [0, false]);
      window.open = opened;
      box.remove();
    });

    // no workspace open: the terminals' + and ▾
    await part(async () => {
      for (const t of CB.ws.list()) CB.ws.close(t.path);
      await until(() => !CB.ws.list().length && $1('#bTermTabs .term-add[data-new]').disabled, 8000, 'every workspace closed');
      const why = 'Open a workspace to use the terminal';
      check('no workspace: the terminals\' +, ▾ and count stay, disabled, why their tooltip',
        [...document.querySelectorAll('#bTermTabs > button')].map(b => [b.textContent.trim(), b.disabled, b.title]), [['+', true, why], ['', true, why], ['None hidden', true, why]]);
      check('no workspace: the terminals\' +, ▾ and count look disabled: dimmed, the arrow cursor', [...document.querySelectorAll('#bTermTabs > button')].map(looksOff), Array(3).fill([true, 'default']));
    });
  }

  (async () => {
    try { await run(); } catch (err) { OUT.error = String((err && err.stack) || err); }
    check('the page threw no error', ERRORS, []);
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    $1('#out').textContent = JSON.stringify(OUT);
  })();
})();
