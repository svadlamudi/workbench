'use strict';
// agentroomcases.js: the Agent in the bottom slot, under the editor beside the left slot, in a narrow
// window (w125c3), run in agentroom.html at the page's width, in a 570px frame of its own
// (NARROWGUARD.inFrame) and in 412px and 380px frames (narrow.js).
// At 570, where the left slot leaves the Agent under 368px (its composer's foot on one line), the Agent
// takes the room and the left slot folds, as a right pane does: on a boot that finds both shown; the
// sidebar's strip button brings it back (kept), CB.panes.show on the Agent takes the room again, and
// a workspace comes back as it was left, folded or kept. At 412 and 380 the sidebar is a drawer over
// the editor (w134f): the Agent has the window less the rail and one strip, the drawer opening over it
// and shutting, the Agent's width kept. The Agent's bar (#rpAgentBar: the chats' menu
// and New chat) stays in the slot's head beside its controls at the widths the slot gets there, and
// goes where the two no longer fit. At the page's width both show side by side, the bar whole.
// The Agent's session head (w126a: at 380 "Open terminal" was 11px past its switch, scrolled under a
// hidden scrollbar), its session waiting and working (Stop): at 412 and 380, and swept across pane
// widths 160–400 at the page's width, it keeps within its box and scrolls nothing, each control whole,
// cut at a word or down to its icon, its whole name its accessible name and tooltip while cut.
// 100px wide at 412 and 68 at 380 (as beside a wide sidebar) the controls the head drops for room are each an
// item of the slot head's ⋯, named whole, disabled as the control is, and doing what it does (w126b);
// there, docked short, a press at the middle of the chat's composer, a question written, gives its
// text the focus and sends nothing (w126c: at 68px it landed on Send); focused there, the composer
// stays in the pane, Send whole in it (w127l: its pickers a line each pushed Send past the pane).
// It writes {cases: [{label, ok, got, want}], error} into #out.
(() => {
  const OUT = { cases: [] };
  const check = (label, got, want) => OUT.cases.push({ label, ok: JSON.stringify(got) === JSON.stringify(want), got, want });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function until(fn, ms = 20000, label) { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) { if (label !== false) check(`a wait timed out after ${ms}ms: ${label || String(fn).replace(/\s+/g, ' ').slice(0, 140)}`, 'timed out', 'done'); return false; } await sleep(30); } return true; }
  const part = async fn => { try { await fn(); } catch (err) { check(`no error: ${String(err).slice(0, 160)}`, String((err && err.stack) || err).slice(0, 600), ''); } };
  const $1 = s => document.querySelector(s);
  const settle = () => sleep(450); // the panes' push (--pane-dur) over
  const shown = el => !!el && el.checkVisibility();
  const wide = el => (shown(el) ? Math.round(el.getBoundingClientRect().width) : 0);
  const room = () => innerWidth - ['#wsnav', '#toolstrip', '#rstrip'].reduce((n, s) => n + $1(s).offsetWidth, 0);
  // seen is what the window shows: the side slot folded, the sidebar drawn wide enough to read (the
  // walk's measure: under 120px is a sliver), and the Agent's width
  const seen = () => ({ folded: ['left', 'right'].filter(s => $1('#app').classList.contains('fold-' + s)), sidebar: wide($1('#sidebar')) >= 120, agent: wide($1('#bpanel')) });
  const inWindow = () => ['#sidebar', '#center', '#bpanel', '#rstrip'].every(s => !shown($1(s)) || $1(s).getBoundingClientRect().right <= innerWidth + 0.5);
  const keptOf = key => (JSON.parse(localStorage.getItem('cb.rp.places') || '{}')[key] || {}).kept || '';
  // bar is the Agent's bar in the slot's head: its chats' menu and New chat drawn, each whole inside
  // the head and left of the head's first control, the Chat label and the head's title gone or not
  const bar = (headEl = $1('#bpHead')) => {
    const head = headEl.getBoundingClientRect(), acts = [...headEl.querySelectorAll(':scope > .pane-act')].filter(shown);
    const stop = Math.min(head.right, ...acts.map(a => a.getBoundingClientRect().left));
    const whole = el => { const r = el.getBoundingClientRect(); return headEl.contains(el) && shown(el) && r.width > 4 && r.left >= head.left - 0.5 && r.right <= stop + 0.5; };
    return { chats: whole($1('#rpAgentBar .ag-conv')), new: whole($1('#rpAgentBar .ag-new')), label: shown($1('#rpAgentBar .ag-chat-st')), title: shown(headEl.querySelector(':scope > .pane-tabs')) };
  };
  // spans are whole numbers in runs, as "200–400"
  const spans = ns => ns.reduce((rs, n) => { const r = rs[rs.length - 1]; if (r && r[1] === n - 1) r[1] = n; else rs.push([n, n]); return rs; }, []).map(([a, b]) => `${a}–${b}`);
  // slotSweep sets a slot to each width from..to (its head spans it) and reads its head there: the
  // widths where the Agent's bar shows whole in it, where its title (its tabs) shows, where its
  // sub-tabs (the terminals') show, where Maximize and Minimize show beside its ⋯, the widths where the
  // head is not the slot's width, and anything in the head cut off
  const slotSweep = async (slotSel, from, to) => {
    const slot = $1(slotSel), head = slot.querySelector(':scope > .pane-head'), barAt = [], titleAt = [], subAt = [], actsAt = [], off = [], cut = [];
    for (let w = from; w <= to; w++) {
      slot.style.width = w + 'px';
      slot.style.minWidth = '0';
      await told(head);
      const b = bar(head), hw = head.getBoundingClientRect().width;
      if (b.chats && b.new) barAt.push(w);
      if (b.title) titleAt.push(w);
      if ([...head.querySelectorAll(':scope > .rp-sub:not(#rpAgentBar)')].some(shown)) subAt.push(w);
      if (['max', 'min'].every(a => shown(head.querySelector(`:scope > .pane-act[data-act="${a}"]`)))) actsAt.push(w);
      if (Math.abs(hw - w) > 0.5) off.push(`${w}: ${hw}`);
      for (const c of NARROWGUARD.cut(head)) cut.push(`${w}: ${c}`);
    }
    slot.style.width = slot.style.minWidth = '';
    await told(head);
    return { bar: spans(barAt), title: spans(titleAt), sub: spans(subAt), acts: spans(actsAt), off: off.slice(0, 3), cut: cut.length > 4 ? [...cut.slice(0, 4), `and ${cut.length - 4} more`] : cut };
  };
  // told waits on the frame that tells el's new size: an observer made after the head's own is told
  // after it (agentfeed.js fitHead), in the same frame; it answers in the next task, not in the
  // frame's telling, where a size changed by the caller would be left untold (Chrome's loop error)
  const told = el => new Promise(resolve => { const ro = new ResizeObserver(() => { ro.disconnect(); setTimeout(resolve); }); ro.observe(el); });
  const afHead = () => $1('#rpAgent .af-head');
  // youFit is how the feed's prompts of yours are drawn: each word that breaks across lines though it
  // is no wider than its line's room (only a word wider than that may), anything past the feed, and
  // whether each prompt's text starts beside its "You"
  const youFit = async () => {
    await until(() => CB.agentFeed.lines().filter(l => l.startsWith('You')).length === 2, 8000, 'the feed\'s two prompts of yours drawn');
    const bad = [], beside = [], scroll = $1('#rpAgent .af-scroll');
    for (const line of document.querySelectorAll('#rpAgent .af-line[data-k="you"]')) {
      const text = line.querySelector('.af-text'), node = text.firstChild, ls = getComputedStyle(line);
      const room = line.getBoundingClientRect().width - parseFloat(ls.paddingLeft) - parseFloat(ls.paddingRight);
      let at = 0;
      for (const word of node.data.split(' ')) {
        const r = document.createRange();
        r.setStart(node, at);
        r.setEnd(node, at + word.length);
        at += word.length + 1;
        const rects = [...r.getClientRects()], lines = new Set(rects.map(x => Math.round(x.top))).size, w = rects.reduce((n, x) => n + x.width, 0);
        if (lines > 1 && w <= room) bad.push(`"${word}" (${w.toFixed(2)}px) broken over ${lines} lines in ${room.toFixed(2)}px`);
      }
      beside.push(Math.abs(line.querySelector('.af-who').getBoundingClientRect().top - text.getBoundingClientRect().top) < 2);
    }
    if (scroll.scrollWidth > scroll.clientWidth) bad.push(`the feed scrolls sideways (${scroll.scrollWidth} in ${scroll.clientWidth})`);
    return { bad, beside };
  };
  // headFit is what is wrong with the session head as drawn: anything past its box, a switch that
  // scrolls (or could, its scrollbar hidden), and each control not whole, not cut at a word (or down
  // to its icon), without its whole name as its accessible name and tooltip while cut, or outside
  // the head or its switch
  const headFit = () => {
    const head = afHead(), sw = head.querySelector('.af-switch'), hs = getComputedStyle(head), bad = [];
    const box = head.getBoundingClientRect(), right = box.right - parseFloat(hs.paddingRight), swr = sw.getBoundingClientRect().right;
    if (wbutil.overflows(head)) bad.push('the head overflows');
    if (sw.scrollWidth > sw.clientWidth || sw.scrollLeft) bad.push(`the switch scrolls (${sw.scrollWidth} in ${sw.clientWidth})`);
    if (/auto|scroll/.test(getComputedStyle(sw).overflowX) && getComputedStyle(sw).scrollbarWidth === 'none') bad.push('the switch scrolls under a hidden scrollbar');
    for (const b of head.querySelectorAll('.af-tab, .af-stop:not(.mo-ghost)')) {
      const l = b.querySelector('.af-tab-l'), whole = l ? l.dataset.whole : b.textContent.trim(), words = whole.split(' ');
      const text = l ? (shown(l) ? l.textContent : '') : b.textContent.trim();
      const cuts = [whole, ...words.slice(1).map((_, i) => `${words.slice(0, words.length - 1 - i).join(' ')}…`), ''];
      const r = b.getBoundingClientRect();
      if (!cuts.includes(text)) bad.push(`${whole}: "${text}"`);
      if (!text && !shown(b.querySelector('svg'))) bad.push(`${whole}: neither words nor icon`);
      if (text !== whole && (b.getAttribute('aria-label') !== whole || !b.title.startsWith(whole))) bad.push(`${whole}: its name or tooltip not whole while cut`);
      if (!shown(b) || r.left < box.left - 0.5 || r.right > right + 0.5 || (b.matches('.af-tab') && r.right > swr + 0.5)) bad.push(`${whole}: outside the head`);
    }
    return bad;
  };
  // cutsOf is how the head is cut: its classes past af-head, and each control's words
  const cutsOf = () => [[...afHead().classList].filter(c => c !== 'af-head'), [...afHead().querySelectorAll('.af-tab, .af-stop:not(.mo-ghost)')].map(b => (shown(b.querySelector('.af-tab-l')) ? b.querySelector('.af-tab-l').textContent : '◇'))];
  const working = async on => {
    window.AR_WORKING = on;
    await CB.dash.refresh();
    await until(() => !!afHead().querySelector('.af-stop:not(:disabled)') === on, 5000, `the session ${on ? 'working' : 'waiting'}`);
    for (const an of document.getAnimations()) if (an.effect.getComputedTiming().endTime !== Infinity) an.finish();
  };
  // sweep sets the Agent's pane to each width from 160 to 400 and lists what headFit finds there
  const sweep = async () => {
    const pane = $1('#rpAgent'), bad = [];
    for (let w = 160; w <= 400; w++) {
      pane.style.width = w + 'px';
      await told(afHead());
      const b = headFit();
      if (b.length) bad.push(`${w}: ${b.join('; ')}`);
    }
    pane.style.width = '';
    await told(afHead());
    return bad.length > 4 ? [...bad.slice(0, 4), `and ${bad.length - 4} more widths`] : bad;
  };
  // overflow opens the slot head's ⋯ once for each control the session head does not draw and clicks
  // its item: what the item says (its name, whether disabled) and what the click did (the feed's
  // mode, or the call it made to CB.crew), CB.crew's openTerminal and stop stood in for
  const overflow = async () => {
    const calls = [], was = { openTerminal: CB.crew.openTerminal, stop: CB.crew.stop };
    CB.crew.openTerminal = p => calls.push(`terminal ${p}`);
    CB.crew.stop = p => calls.push(`stop ${p}`);
    const out = [];
    try {
      const dropped = [...afHead().querySelectorAll('.af-tab, .af-stop:not(.mo-ghost)')].filter(b => !shown(b));
      for (const b of dropped) {
        const name = b.querySelector('.af-tab-l').dataset.whole, more = $1('#bpHead .pane-act[data-act="menu"]');
        if (!shown(more)) { out.push(`${name}: no ⋯ drawn`); continue; }
        more.click();
        await until(() => shown($1('#menu')), 3000, 'the slot head\'s menu open');
        const row = [...document.querySelectorAll('#menu .cb-mi')].find(r => r.querySelector('.cb-mlabel').textContent.trim() === name);
        if (!row) { out.push(`${name}: not in the ⋯`); CB.menu.close(); continue; }
        const disabled = row.getAttribute('aria-disabled') === 'true';
        calls.length = 0;
        row.click();
        // a disabled row takes no click: the menu stays until closed
        const kept = disabled && shown($1('#menu'));
        if (kept) CB.menu.close();
        await until(() => !shown($1('#menu')), 3000, 'the menu closed');
        const did = [b.dataset.af === 'feed' || b.dataset.af === 'chats' ? `mode ${CB.agentFeed.mode()}` : calls.join(', '), kept ? 'the menu kept' : ''].filter(Boolean).join(', ');
        out.push(`${name}: ${disabled ? `disabled (${(row.querySelector('.cb-mdesc') || {}).textContent})` : 'enabled'} ${disabled === b.disabled ? 'as' : 'unlike'} the control${did ? `, ${did}` : ''}`);
      }
    } finally { Object.assign(CB.crew, was); }
    return out;
  };
  const away = async () => {
    await CB.ws.open(OV.P.a14);
    await until(() => S.pid === 'acme-14', 5000, 'ACME-14 open');
    await settle();
    await CB.ws.open(OV.P.a12);
    await until(() => S.pid === 'acme-12' && CB.panes.active('bottom') === 'agent', 5000, 'back on ACME-12');
    await settle();
  };

  addEventListener('DOMContentLoaded', async () => {
    try {
      await until(() => READY && CB.ws.dashData() && S.pid === 'acme-12', 20000, 'the app ready on ACME-12');
      await until(() => CB.panes.active('bottom') === 'agent' && $1('#rpAgentBar .ag-conv'), 5000, 'the Agent restored, its bar drawn');
      await settle();
      const W = window.NARROW;
      if (!W && !NARROWGUARD.AS) {
        await part(async () => {
          check('at the page\'s width the sidebar and the Agent, both restored, show side by side', [seen().folded, seen().sidebar, seen().agent >= 368], [[], true, true]);
          check('at the page\'s width the Agent\'s bar shows whole, its Chat label and the head\'s tabs beside it', bar(), { chats: true, new: true, label: true, title: true });
          check('at the page\'s width the feed\'s prompts of yours start beside their "You", no word broken', await youFit(), { bad: [], beside: [true, true] });
        });
        await part(async () => {
          check('at the page\'s width the session head shows whole, nothing cut', cutsOf(), [[], ['Feed', 'Chats', 'Open terminal', 'Not running']]);
          check('the session head (waiting) across pane widths 160–400: within its box, nothing scrolled, each control whole or cut at a word down to its icon, named whole', await sweep(), []);
          await working(true);
          check('the session head (working, Stop) across pane widths 160–400: within its box, nothing scrolled, each control whole or cut at a word down to its icon, named whole', await sweep(), []);
          await working(false);
        });
        await part(async () => {
          // w126d: a pane head's widths are its slot's: the head's own padding (14px) is not taken off
          // them (the bar went under a 214px slot, at 352–365px windows; in the right slot under 284)
          check('the bottom slot with the Agent, at widths 100–400: its bar shows from 200px, its title under 200 down to 150 and from 320, Maximize and Minimize from 110, nothing cut',
            await slotSweep('#bpanel', 100, 400), { bar: ['200–400'], title: ['150–199', '320–400'], sub: [], acts: ['110–400'], off: [], cut: [] });
          CB.panes.show('terminal', 'api');
          await until(() => CB.panes.active('bottom') === 'terminal', 3000, 'the Terminals shown');
          await settle();
          check('the bottom slot with the Terminals, at widths 100–400: its title from 150, the terminals\' tabs from 320, Maximize and Minimize from 110, nothing cut',
            await slotSweep('#bpanel', 100, 400), { bar: [], title: ['150–400'], sub: ['320–400'], acts: ['110–400'], off: [], cut: [] });
          CB.dock.move('agent', 'right');
          CB.panes.show('agent', 'api');
          await until(() => CB.panes.active('right') === 'agent' && $1('#rpHead #rpAgentBar'), 3000, 'the Agent in the right slot');
          await settle();
          check('the right slot with the Agent, at widths 240–400: its bar shows from 270px, its title throughout, nothing cut',
            await slotSweep('#rpanel', 240, 400), { bar: ['270–400'], title: ['240–400'], sub: [], acts: ['240–400'], off: [], cut: [] });
          CB.dock.move('agent', 'left');
          CB.panes.show('agent', 'api');
          await until(() => CB.panes.active('left') === 'agent' && $1('#lpHead #rpAgentBar') && $1('#sidebar.left-docked'), 3000, 'the Agent in the left slot');
          await settle();
          check('the left slot with the Agent, at widths 100–400: its bar shows from 200px, its title under 200 down to 150 and from 320, nothing cut',
            await slotSweep('#sidebar', 100, 400), { bar: ['200–400'], title: ['150–199', '320–400'], sub: [], acts: ['110–400'], off: [], cut: [] });
          CB.dock.reset();
          CB.panes.show('agent', 'api');
          await until(() => CB.panes.active('bottom') === 'agent' && $1('#bpHead #rpAgentBar'), 3000, 'the Agent back in the bottom slot');
          await settle();
        });
        OUT.cases.push(...await NARROWGUARD.inFrame(570));
      } else if (NARROWGUARD.AS) {
        // the Agent's room (w125c3), where the sidebar has room beside the editor: a 570px frame
        const F = NARROWGUARD.AS, R = room();
        await part(async () => {
          check(`at ${F}: a boot that finds the sidebar and the Agent shown gives the Agent the room, the sidebar folded`, [seen(), inWindow()], [{ folded: ['left'], sidebar: false, agent: R }, true]);
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await settle();
          check(`at ${F}: the sidebar's strip button brings it back, kept beside the Agent`, [seen(), inWindow()], [{ folded: [], sidebar: true, agent: R - $1('#sidebar').offsetWidth }, true]);
          await away();
          check(`at ${F}: back on a workspace left with the sidebar kept beside the Agent: kept as it was left`, [seen().folded, seen().sidebar, keptOf('ws:/home/me/ws/ACME-12')], [[], true, 'left']);
        });
        await part(async () => {
          CB.panes.show('agent', 'api');
          await settle();
          check(`at ${F}: CB.panes.show on the Agent beside the kept sidebar gives it the room again, the sidebar folded`, [seen(), inWindow()], [{ folded: ['left'], sidebar: false, agent: R }, true]);
          await away();
          check(`at ${F}: back on a workspace left with the sidebar folded for the Agent: folded as it was left`, [seen(), keptOf('ws:/home/me/ws/ACME-12')], [{ folded: ['left'], sidebar: false, agent: R }, 'right']);
        });
        await part(async () => {
          $1('#bpHide').click();
          await settle();
          check(`at ${F}: the Agent minimized gives the sidebar back`, [seen().folded, seen().sidebar, seen().agent], [[], true, 0]);
          CB.panes.show('agent', 'api');
          await settle();
          check(`at ${F}: the Agent shown again takes the room, the sidebar folded`, seen(), { folded: ['left'], sidebar: false, agent: R });
        });
      } else {
        // w134f: the sidebar a drawer over the editor, the Agent has the window less the rail and one
        // strip; the drawer opens over it and shuts, the Agent's width kept
        const R = innerWidth - ['#wsnav', '#rstrip'].reduce((n, s) => n + $1(s).offsetWidth, 0);
        const open = () => $1('#app').classList.contains('drawer-open');
        const esc = () => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await part(async () => {
          check(`at ${W}: a boot that finds the sidebar and the Agent shown gives the Agent the room, the sidebar's drawer shut`, [seen(), open(), inWindow()], [{ folded: [], sidebar: false, agent: R }, false, true]);
          check(`at ${W}: the Agent's bar stays in the head beside its controls, its chats' menu and New chat whole, the Chat label and the head's title gone`, bar(), { chats: true, new: true, label: false, title: false });
          check(`at ${W}: nothing cut off in the bottom slot`, NARROWGUARD.cut($1('#bpanel')), []);
          check(`at ${W}: the chats' menu keeps the chat's whole title`, $1('#rpAgentBar .ag-conv').title.split('\n')[0], 'New chat');
          $1('#rpAgentBar .ag-conv').click();
          await until(() => shown($1('#menu')), 3000, 'the chats\' menu open');
          const m = $1('#menu').getBoundingClientRect();
          check(`at ${W}: the chats' menu opens inside the window`, m.left >= -0.5 && m.right <= innerWidth + 0.5, true);
          CB.menu.close();
          await until(() => !shown($1('#menu')), 3000, 'the chats\' menu closed');
        });
        await part(async () => {
          check(`at ${W}: the session head (waiting) keeps within the Agent's ${R}px, nothing scrolled, each control whole or cut at a word down to its icon, named whole`, headFit(), []);
          await working(true);
          check(`at ${W}: the session head (working, Stop) keeps within the Agent's ${R}px, nothing scrolled, each control whole or cut at a word down to its icon, named whole`, headFit(), []);
          check(`w133c at ${W}: the session head\'s tabs, Stop and title show their tooltips in the app popover`, await tipEach('.af-head .af-tab, .af-head .af-stop:not(.mo-ghost), .af-head .af-title'), [true, []]);
          check(`at ${W}: the head gives its gaps and its title's words, its controls whole`, cutsOf(), [['snug', 'no-state', 'no-word'], ['Feed', 'Chats', 'Open terminal', 'Stop']]);
          await working(false);
        });
        await part(async () => {
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await settle();
          check(`at ${W}: the sidebar's strip button opens its drawer over the Agent, the Agent's width kept`, [seen(), open(), inWindow()], [{ folded: [], sidebar: true, agent: R }, true, true]);
          esc();
          await settle();
          check(`at ${W}: Esc shuts it, the Agent as it was`, [seen(), open()], [{ folded: [], sidebar: false, agent: R }, false]);
          // the Agent narrow (100px at 412, 68 at 380, as beside a wide sidebar in a wider window: its
          // width set on the slot): its bar goes, the head drops for room only what the ⋯ offers
          const at = OV.P.a12, kept = W === 412 ? 100 : 68, bp = $1('#bpanel');
          bp.style.width = kept + 'px';
          bp.style.minWidth = '0';
          await settle();
          check(`at ${W}: with the Agent under 200px its bar goes, the head's controls whole`, [bar().chats, bar().new, NARROWGUARD.cut($1('#bpanel'))], [false, false, []]);
          check(`at ${W}: ${kept}px wide (as beside a wide sidebar) the session head (waiting) drops for room only what its slot head's ⋯ offers, each item doing what the control does`,
            await overflow(), W === 412 ? [`Open terminal: enabled as the control, terminal ${at}`] : [`Open terminal: enabled as the control, terminal ${at}`, 'Not running: disabled (The agent isn\'t working: nothing to stop) as the control, the menu kept']);
          check(`at ${W}: ${kept}px wide (as beside a wide sidebar) the feed's prompts of yours wrap at words, a word broken only when wider than its line`, (await youFit()).bad, []);
          if (W === 380) {
            // a control disabled as it drops (its tabs are, with no session): its item is disabled, with its reason
            const term = afHead().querySelector('.af-tab[data-af="terminal"]'), why = 'No agent session in this workspace';
            term.disabled = true;
            term.dataset.afTip = why;
            $1('#bpHead .pane-act[data-act="menu"]').click();
            await until(() => shown($1('#menu')), 3000, 'the slot head\'s menu open');
            const row = [...document.querySelectorAll('#menu .cb-mi')].find(r => r.querySelector('.cb-mlabel').textContent.trim() === 'Open terminal');
            check(`at ${W}: a control disabled as it drops is a disabled item of the ⋯, its reason beside its whole name`,
              row && [row.getAttribute('aria-disabled'), (row.querySelector('.cb-mdesc') || {}).textContent, row.title], ['true', why, `Open terminal: ${why}`]);
            CB.menu.close();
            await until(() => !shown($1('#menu')), 3000, 'the menu closed');
            term.disabled = false;
            delete term.dataset.afTip;
          }
          await working(true);
          check(`at ${W}: ${kept}px wide (as beside a wide sidebar) the session head (working) drops for room only what its slot head's ⋯ offers, each item doing what the control does`,
            await overflow(), W === 412 ? [`Open terminal: enabled as the control, terminal ${at}`] : [`Open terminal: enabled as the control, terminal ${at}`, `Stop: enabled as the control, stop ${at}`]);
          await working(false);
          CB.agentFeed.setMode('chats');
          await until(() => shown($1('#rpAgent .ag-input')), 3000, 'the chat\'s composer drawn');
          const ta = $1('#rpAgent .ag-input'), asked = CALLS.length, pressed = [];
          for (const draft of ['', 'Hi']) {
            ta.value = draft;
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            ta.blur();
            await until(() => $1('#rpAgent').classList.contains('ag-short') && !$1('#rpAgent .ag-box').matches(':focus-within'), 3000, 'the composer docked short, unfocused');
            for (const of of ['box', 'text']) for (const s of COMPOSER.pressMiddle($1('#rpAgent'), of)) pressed.push(`${JSON.stringify(draft)} ${of}: ${s}`);
          }
          check(`at ${W}: docked short ${kept}px wide (as beside a wide sidebar), a press at the middle of the chat's composer or of its text, empty or a word written, gives the text the focus, never Send`, pressed, []);
          check(`at ${W}: the word is still in the composer, nothing sent`, [ta.value, CALLS.slice(asked).filter(c => /^POST /.test(c))], ['Hi', []]);
          // w127l: focused there, the pickers' row (a line each at 100px) made the composer taller than
          // the pane under its session head, Send past the pane's foot (o-home's walk at 412: past the
          // window): the composer, Send whole in it, stays in the pane, focused and not
          const inside = (r, b) => r.left >= b.left - 0.5 && r.right <= b.right + 0.5 && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5;
          // three times over at the one size: the fit follows the focus itself, not only a size change
          const foot = [];
          for (const focused of [true, false, true, false, true, false]) {
            if (focused) ta.focus(); else ta.blur();
            await settle();
            const p = $1('#rpAgent'), pr = p.getBoundingClientRect(), box = p.querySelector('.ag-box').getBoundingClientRect(), send = p.querySelector('.ag-send');
            const win = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, sr = send.getBoundingClientRect();
            foot.push([focused, send.checkVisibility() && sr.width > 0, inside(sr, box), inside(box, pr), inside(sr, win)]);
          }
          check(`at ${W}: docked short ${kept}px wide (as beside a wide sidebar), focused and not (three times), the composer lies in the pane and Send whole in it, inside the window`, foot, [true, false, true, false, true, false].map(f => [f, true, true, true, true]));
          // w127l: as o-home's walk had it on review-proj-21: a file open in the editor, its line over the
          // text (21px more), focused. The composer reached 920px of #app (overflow hidden) in its 900, Send to
          // 909, cut: the composer stays in the pane, Send whole inside the window, #app no taller
          ta.value = '';
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          const README = OV.P.a12 + '/api/README.md', served = window.fetch;
          window.fetch = (url, opts) => { const u = new URL(String(url), location.href); return u.pathname === '/api/file' && u.searchParams.get('path') === README
            ? Promise.resolve(new Response(JSON.stringify({ path: README, content: '# api\n\nThe uploads.\n', writable: true, size: 22, mtime: new Date().toISOString() }), { headers: { 'Content-Type': 'application/json' } })) : served(url, opts); };
          // the page is a file: URL under <base>, whose history refuses the app's #p= link of an open file
          // (a SecurityError a served page never sees): dropped while the file is open, as roundsstub.js does
          const hist = ['pushState', 'replaceState'].map(k => [k, history[k]]);
          for (const [k, real] of hist) history[k] = (...a) => { try { real.apply(history, a); } catch (err) { if (err.name !== 'SecurityError') throw err; } };
          await CB.groups.open(README, { focus: false });
          await until(() => shown($1('#rpAgent .ag-ctx')), 3000, 'the file the editor shows over the text');
          check('w133c: the file over the text shows its tooltip in the app popover', await tipEach('#rpAgent .ag-ctx'), [true, []]);
          ta.focus();
          await settle();
          {
            const p = $1('#rpAgent'), pr = p.getBoundingClientRect(), box = p.querySelector('.ag-box').getBoundingClientRect(), sr = p.querySelector('.ag-send').getBoundingClientRect(), app = $1('#app');
            check(`at ${W}: ${kept}px wide (as beside a wide sidebar), the editor's file over the text, focused: the composer in the pane, Send whole inside the window, #app no taller than the window`,
              [wide($1('#bpanel')) === kept, inside(box, pr), inside(sr, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }), app.scrollHeight <= app.clientHeight], [true, true, true, true]);
          }
          ta.blur();
          window.fetch = served;
          for (const [k, real] of hist) history[k] = real;
          CB.agentFeed.setMode('feed');
          bp.style.width = bp.style.minWidth = '';
          await settle();
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await settle();
          await away();
          check(`at ${W}: back on a workspace left with the drawer open: the Agent as it was left, the drawer shut, no side kept`, [seen(), open(), keptOf('ws:/home/me/ws/ACME-12')], [{ folded: [], sidebar: false, agent: R }, false, '']);
        });
        await part(async () => {
          $1('#toolstrip .vs-btn[data-view="project"]').click();
          await settle();
          CB.panes.show('agent', 'api');
          await settle();
          check(`at ${W}: CB.panes.show on the Agent with the drawer open over it shuts the drawer`, [seen(), open(), inWindow()], [{ folded: [], sidebar: false, agent: R }, false, true]);
        });
        await part(async () => {
          $1('#bpHide').click();
          await settle();
          check(`at ${W}: the Agent minimized gives the editor its room, the drawer shut`, [seen(), open()], [{ folded: [], sidebar: false, agent: 0 }, false]);
          CB.panes.show('agent', 'api');
          await settle();
          check(`at ${W}: the Agent shown again has the room`, seen(), { folded: [], sidebar: false, agent: R });
        });
        await part(async () => {
          // w126d: the session head drawn again on arriving from a workspace with no session, the
          // Agent shown in both: its first fit (snug, its padding 10 → 6px) left its observed size
          // changed in its own telling (Chrome's loop error, 1–3 a walk at 412)
          const loops = () => (window.ERRORS || []).filter(e => /ResizeObserver loop/.test(e)).length, was = loops(), heads = [];
          for (let i = 0; i < 3; i++) {
            await CB.ws.open(OV.P.a14);
            await until(() => S.pid === 'acme-14', 5000, 'ACME-14 open');
            CB.panes.show('agent', 'api');
            await until(() => CB.panes.active('bottom') === 'agent' && afHead().querySelector('.af-tab[data-af="feed"]').disabled, 5000, 'ACME-14\'s Agent shown, its session head with no session');
            await settle();
            await CB.ws.open(OV.P.a12);
            await until(() => S.pid === 'acme-12' && shown(afHead()) && !afHead().querySelector('.af-tab[data-af="feed"]').disabled, 5000, 'back on ACME-12, its session head drawn');
            await settle();
            heads.push(cutsOf()[0].join(' '));
          }
          check(`at ${W}: a session head drawn again on arriving from a workspace with no session (three times) fits with no ResizeObserver loop`, [loops() - was, heads], [0, Array(3).fill('snug no-state no-word')]);
        });
      }
      check('no uncaught errors', window.ERRORS || [], []);
    } catch (e) { OUT.error = String(e && e.stack || e); }
    OUT.passed = `${OUT.cases.filter(c => c.ok).length} of ${OUT.cases.length}`;
    document.getElementById('out').textContent = JSON.stringify(OUT);
  });
})();
