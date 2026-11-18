'use strict';
// wsswitch.js: the workspace switcher (#wsswitch), which Alt+Tab (Option+Tab) shows as macOS's ⌘Tab
// shows its apps: the Dashboard and every workspace tab in a row, the most recently shown first
// (CB.ws.recent), whichever way Settings has the workspaces navigated.
// Hold Alt: Tab steps forward, Shift+Tab or ` back, the arrows either way; letting go of Alt shows
// the one picked, Enter does too, Esc cancels and W closes the picked workspace's tab (its sessions
// keep running). A quick Alt+Tab switches to the tab shown before without drawing the row. The mouse
// picks too: hover, then click. The keys go through CB.chords, so they work in terminals and editors.
(() => {
  const CB = window.CB;
  const U = wsswitchutil;
  const DASH = '#dashboard';
  const SHOW_AFTER = 140; // ms a held Alt+Tab waits before drawing the row, as ⌘Tab does

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tilde = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');
  const svg = body => `<svg viewBox="0 0 16 16" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ICONS = {
    dash: svg('<path d="M2.5 7.2L8 2.8l5.5 4.4M4 6.2v7.3h3V10h2v3.5h3V6.2"/>'),
    ticket: svg('<path d="M2.5 4.5h11v2a1.5 1.5 0 000 3v2h-11v-2a1.5 1.5 0 000-3z"/><path d="M10 4.5v7" stroke-dasharray="1.2 1.3"/>'),
    nt: svg('<path d="M3.5 2.5h6l3 3v8h-9z"/><path d="M9.5 2.5v3h3M5.5 8.5h5M5.5 11h3.5"/>'),
    task: svg('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5 8.2l2 2 4-4.4"/>'),
    pr: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5M9 3l-1.5 1.5L9 6"/>'),
    review: svg('<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>'),
    main: svg('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v4.3M8 10.2v4.3"/>'),
    project: svg('<path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z"/>'),
  };
  const ICON_CLOSE = '<svg viewBox="0 0 16 16" width="9" height="9"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  const el = document.createElement('div');
  el.id = 'wsswitch';
  el.className = 'hidden';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Switch workspace');
  el.innerHTML = '<div class="sw-sheet"><div class="sw-row" role="listbox"></div><div class="sw-caption"></div></div>';
  document.body.appendChild(el);
  const row = $('.sw-row', el), caption = $('.sw-caption', el);

  // st is the switch under way, null without one: ids, the tabs in order, i the one picked, drawn
  // whether the row shows, held whether Alt is held (a press, not a click on the palette's command).
  let st = null;

  // ---- items

  // items are what the row shows of each id: the Grid's cards (overviewutil), the Dashboard its own.
  function items(ids) {
    const cards = CB.overview && typeof CB.overview.cards === 'function' ? CB.overview.cards() : [];
    const byPath = new Map(cards.map(c => [c.path, c]));
    const tabs = new Map((CB.ws ? CB.ws.list() : []).map(t => [t.path, t]));
    return ids.map(id => {
      if (id === DASH) return { id, name: 'Dashboard', kind: 'dash', kindName: 'Board and Today', status: null, ask: '', words: '', group: null };
      const c = byPath.get(id), t = tabs.get(id) || {};
      if (!c) return { id, name: t.name || t.key || id.split('/').pop(), kind: 'project', kindName: '', status: '', ask: '', words: '', group: null, state: t.state || 'open' };
      const words = c.state === 'gone' ? 'No longer a project' : c.state === 'pending' && !c.sessions ? 'Being created' : c.words;
      return { id, name: c.name, kind: ICONS[c.kind] ? c.kind : 'project', kindName: overviewutil.KINDS[c.kind] || '', status: c.status, ask: c.ask, words, group: c.group, state: c.state, lane: c.laneName };
    });
  }

  // ---- drawing

  const dot = s => (s == null ? '' : `<span class="ws-dot ${s || 'none'}"></span>`);

  function itemHTML(it, i) {
    const gc = it.group ? ` data-gc="${esc(it.group.color)}"` : '';
    return `<div class="sw-item${i === st.i ? ' on' : ''}${it.state && it.state !== 'open' ? ' pending' : ''}" data-i="${i}" role="option" aria-selected="${i === st.i}"${gc}>`
      + `<button class="sw-close" data-close="${i}" title="Close (W): its sessions keep running" aria-label="Close ${esc(it.name)}" tabindex="-1"${it.id === DASH ? ' hidden' : ''}>${ICON_CLOSE}</button>`
      + `<div class="sw-icon" data-kind="${it.kind}">${ICONS[it.kind]}${dot(it.status)}</div>`
      + `<div class="sw-name">${esc(it.name)}</div>`
      + `<div class="sw-sub">${esc(it.id === DASH ? 'Board and Today' : it.ask)}</div>`
      + '</div>';
  }

  function captionHTML(it) {
    if (!it) return '';
    const where = it.id === DASH ? 'Board and Today' : tilde(it.id);
    const status = it.words ? `<span class="ov-words" data-st="${it.status}">${esc(it.words)}</span>` : '';
    const lane = it.lane ? `<span class="sw-lane">${esc(it.lane)}</span>` : '';
    const ask = it.ask ? `<div class="sw-ask">${esc(it.ask)}</div>` : '';
    return `<div class="sw-title"><b>${esc(it.name)}</b>${it.kindName && it.id !== DASH ? `<span class="ov-kind">${esc(it.kindName)}</span>` : ''}${status}${lane}</div>${ask}<div class="sw-path">${esc(where)}</div>`;
  }

  function draw() {
    if (!st) return;
    st.items = items(st.ids);
    row.innerHTML = st.items.map(itemHTML).join('');
    caption.innerHTML = captionHTML(st.items[st.i]);
    st.drawn = true;
    el.classList.remove('hidden');
  }

  // pick moves the pick to i, redrawing only what changed.
  function pick(i) {
    if (!st || i < 0 || i >= st.ids.length || i === st.i) return;
    st.i = i;
    if (!st.drawn) return;
    for (const n of row.querySelectorAll('.sw-item')) {
      const on = +n.dataset.i === i;
      n.classList.toggle('on', on);
      n.setAttribute('aria-selected', String(on));
    }
    caption.innerHTML = captionHTML(st.items[i]);
    const n = row.querySelector('.sw-item.on');
    if (n) n.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // ---- a switch

  // begin starts a switch going forward (dir 1) or back (-1) from the tab shown; held tells it was
  // pressed with Alt, which letting go of ends it. Answers whether one started.
  function begin(dir, held) {
    if (!CB.ws || typeof CB.ws.recent !== 'function') return false;
    const ids = CB.ws.recent();
    const i = U.start(ids.length, dir);
    if (i < 0) { if (typeof toast === 'function') toast('No other workspace to switch to'); return false; }
    st = { ids, i, drawn: false, held, items: [], timer: 0, x: null, y: null };
    if (held) st.timer = setTimeout(draw, SHOW_AFTER); else draw();
    return true;
  }

  function step(dir) {
    if (!st) return;
    if (!st.drawn) { clearTimeout(st.timer); st.i = U.step(st.i, st.ids.length, dir); draw(); return; } // a second press shows the row at once
    pick(U.step(st.i, st.ids.length, dir));
  }

  function end() {
    if (!st) return;
    clearTimeout(st.timer);
    st = null;
    el.classList.add('hidden');
    row.innerHTML = '';
    caption.innerHTML = '';
  }

  // commit shows the tab picked and ends the switch.
  function commit() {
    if (!st) return;
    const id = st.ids[st.i];
    end();
    if (!id || !CB.ws) return;
    if (id === DASH) CB.ws.showDashboard();
    else if (id !== CB.ws.shown()) CB.ws.open(id);
  }

  // closePicked closes the tab picked (or at i), its sessions running on, keeping the switch going.
  function closePicked(i = st && st.i) {
    if (!st || st.ids[i] == null || st.ids[i] === DASH || !CB.ws) return;
    const id = st.ids[i];
    CB.ws.close(id);
    st.ids = st.ids.filter(x => x !== id);
    if (st.ids.length < 2) { end(); return; }
    if (st.i > i || st.i >= st.ids.length) st.i = Math.max(0, st.i - 1);
    if (st.drawn) draw();
  }

  // ---- keys: Alt+Tab starts a switch; while one is under way every key is its own

  const isAltTab = e => e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'Tab';

  function onKey(e) {
    if (!st) { begin(e.shiftKey ? -1 : 1, true); return; }
    if (st.held && !e.altKey && e.key !== 'Alt') { commit(); return; } // Alt went up where no keyup reached the page
    switch (e.code) {
      case 'Tab': step(e.shiftKey ? -1 : 1); break;
      case 'Backquote': step(-1); break;
      case 'ArrowRight': case 'ArrowDown': step(1); break;
      case 'ArrowLeft': case 'ArrowUp': step(-1); break;
      case 'Enter': case 'NumpadEnter': case 'Space': commit(); break;
      case 'Escape': end(); break;
      case 'KeyW': if (!e.repeat) closePicked(); break;
      default: break;
    }
  }

  // The switch's chord comes before every other, so while it is under way no other takes a key.
  CB.chords.unshift({
    match: e => !!st || (isAltTab(e) && !document.querySelector('.modal')),
    run: onKey,
  });

  addEventListener('keyup', e => {
    if (!st || !st.held || e.key !== 'Alt') return;
    e.preventDefault(); e.stopPropagation();
    commit();
  }, true);
  // The window losing the keyboard ends the switch where it started: no keyup will come.
  addEventListener('blur', e => { if (e.target === window) end(); }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) end(); });

  // ---- the mouse: hover picks, a click shows, a click beside the row cancels

  row.addEventListener('mousemove', e => {
    if (!st) return;
    // a row drawn under a still pointer moves no pick: only a moving one does
    if (st.x === null) { st.x = e.clientX; st.y = e.clientY; return; }
    if (Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y) < 3) return;
    const n = e.target.closest('.sw-item');
    if (n) pick(+n.dataset.i);
  });
  el.addEventListener('mousedown', e => {
    if (!st) return;
    e.preventDefault(); // the focus stays where it was
    const x = e.target.closest('.sw-close');
    if (x) { closePicked(+x.dataset.close); return; }
    const n = e.target.closest('.sw-item');
    if (!n) { end(); return; }
    st.i = +n.dataset.i;
    commit();
  });
  el.addEventListener('mousemove', e => { if (st && st.held && !e.altKey) commit(); });

  CB.help.push(['Alt+Tab / Alt+Shift+Tab', 'Switch workspace, the most recently shown first, as ⌘Tab does: hold Alt, Tab steps, letting go shows it (Esc cancels, W closes the picked one)']);

  CB.wsSwitch = {
    // show starts a switch with the row drawn, as a held Alt+Tab does, but ended by a click, Enter or
    // Esc rather than by letting go of Alt; dir picks the tab shown before (1) or the least recent (-1).
    show: (dir = 1) => { if (!st) begin(dir < 0 ? -1 : 1, false); },
    hide: () => end(),
    // view tells the switch under way: {ids, pick, drawn}, null without one.
    view: () => (st ? { ids: [...st.ids], pick: st.i, drawn: st.drawn } : null),
  };
})();
