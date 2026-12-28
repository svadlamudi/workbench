'use strict';
// wsswitch.js: the workspace switcher (#wsswitch), which Alt+Tab (Option+Tab) shows as macOS's ⌘Tab
// shows its apps: a row of tiles, the Home tab and every workspace that is not parked, the one you
// are in first, then the most recently shown (or the ones that need you, Settings › Workspaces ›
// ⌥Tab order). A tile is the rail's avatar, the key, the title and the workspace's state chip
// (chiputil.js): its one action where it has one, its state word otherwise. Under the row a caption
// tells the tile picked, and the quick look (wspreview.js) always shows what waits there, what its
// agent did last, its changed files and its pull requests. O switches the row's order.
// Hold Alt: Tab steps forward, Shift+Tab or ` back, the arrows either way, 1 to 9 pick a tile;
// letting go of Alt opens the one picked as you left it, Enter does too, Esc cancels. A runs the
// picked tile's action from where you are, without going there (Resume, Continue, Send round and
// Pull only), and the row stays up; W closes the picked workspace's tab (its sessions keep running).
// A quick Alt+Tab switches to the tab shown before without drawing the row. The mouse picks too:
// hover, then click. The keys go through CB.chords, so they work in terminals and editors.
(() => {
  const CB = window.CB;
  const U = wsswitchutil;
  const DASH = '#dashboard';
  const SHOW_AFTER = 140; // ms a held Alt+Tab waits before drawing the row, as ⌘Tab does
  const ORDER = 'ui.switchOrder';
  const PEEK_AFTER = 160, PEEK_FRESH = 15000, DONE_FOR = 1400;
  const DOING = { resume: 'Resuming…', 'stop-pending': 'Continuing…', 'send-round': 'Sending…', pull: 'Pulling…' };
  const REFUSED = 'A runs only Resume, Continue, Send round and Pull without opening it';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tilde = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');
  const ICON_CLOSE = '<svg viewBox="0 0 16 16" width="9" height="9"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const kbd = (...keys) => `<span class="sw-keys">${keys.map(k => `<kbd>${k}</kbd>`).join('')}</span>`;
  const fk = (label, ...keys) => `<span class="sw-k">${kbd(...keys)}${esc(label)}</span>`;

  const el = document.createElement('div');
  el.id = 'wsswitch';
  el.className = 'hidden';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Switch workspace');
  el.innerHTML = '<div class="sw-sheet"><div class="sw-row" role="listbox" aria-label="Workspaces"></div><div class="sw-caption"></div><div class="sw-look"></div><div class="sw-foot"></div></div>';
  document.body.appendChild(el);
  const row = $('.sw-row', el), caption = $('.sw-caption', el), look = $('.sw-look', el), foot = $('.sw-foot', el);
  // said tells a screen reader the tile picked, as the keyboard stays behind the row (walkthrough #7):
  // a polite status kept on the page, outside the row, so it is listening before the row shows
  const said = document.createElement('div');
  said.className = 'sr-only sw-said';
  said.setAttribute('role', 'status');
  document.body.appendChild(said);

  // st is the switch under way, null without one: ids, the tiles in order, i the one picked, drawn
  // whether the row shows, held whether Alt is held (a press, not a click on the palette's command),
  // flip where a quick tap goes, runs the actions A started by path ({state: 'run' | 'ok', label}).
  let st = null;
  const peeks = new Map(); // by path: {at, activity}, the agent's activity read for the quick look
  let peekTimer = 0;

  const order = () => U.orderOf(CB.prefs ? CB.prefs.get(ORDER, U.ORDERS[0]) : U.ORDERS[0]);
  const tabs = () => (CB.ws && CB.ws.list ? CB.ws.list() : []);

  // rowIds is the row as it stands: U.scope over the inventory, a tab the inventory does not hold
  // yet (one being created) kept as a tab.
  function scopeArgs() {
    const all = CB.inventory ? CB.inventory.all() : [];
    const known = new Set(all.map(it => it.path));
    const paths = tabs().map(t => t.path);
    const items = [...all, ...paths.filter(p => !known.has(p)).map(path => ({ path }))];
    const recent = CB.ws.recentAll ? CB.ws.recentAll() : CB.ws.recent();
    return [recent, items, { current: CB.ws.shown(), dash: DASH, tabs: paths, order: order() }];
  }
  const rowIds = () => U.scope(...scopeArgs());

  // ---- items

  const stepWord = it => { const s = ((it.stage && it.stage.steps) || []).find(x => x.cur); return s ? String(s.label || '') : ''; };

  // homeSummary is Home's bar in numbers (homeutil.summary): the Home tile says what Home says.
  const homeSummary = () => homeutil.summary(CB.inventory ? CB.inventory.all() : [], CB.asks ? CB.asks.list() : []);

  // tile is what the row shows of id: the inventory's item with its chip; the Home tab with the
  // live summary of the workspaces by state (Home's bar) and no chip.
  function tile(id) {
    if (id === DASH) return { id, home: true, name: 'Home', title: homeSummary().line, tab: false };
    const it = CB.inventory ? CB.inventory.get(id) : null;
    const t = tabs().find(x => x.path === id) || null;
    if (!it) return { id, name: (t && (t.name || t.key)) || id.split('/').pop(), title: t && t.state === 'gone' ? 'No longer a project' : tilde(id), tab: !!t, pending: !!t && !!t.state && t.state !== 'open' };
    const chip = CB.crew && CB.crew.chip ? CB.crew.chip(id) : null;
    const primary = CB.shell && CB.shell.primary ? CB.shell.primary.current(id) : null;
    return { id, it, name: it.key || it.name, title: it.title, tab: !!t, pending: !!t && t.state && t.state !== 'open', chip, act: U.actOf(chip, primary), group: it.group };
  }

  // ---- drawing

  // ringItem draws a step that only watches with the idle ring, as the rail does.
  const ringItem = it => (it.state === 'wait' && it.step && it.step.tone === 'idle' ? { ...it, state: 'idle' } : it);
  const avatar = t => (t.home ? `<span class="av sw-home" data-st="idle" style="--av:44px">${CB.icon('home', 20)}</span>`
    : t.it ? shellutil.avatarHTML(ringItem(t.it), { size: 44 }).replace(/ title="[^"]*"/, '')
      : `<span class="av" data-st="idle" style="--av:44px"><span class="av-ini">${esc(String(t.name).slice(0, 2).toUpperCase())}</span></span>`);

  function chipHTML(t) {
    const run = st.runs.get(t.id);
    if (run && run.state === 'run') return `<span class="cseg q sw-run"><span class="ld-spin" data-size="s" aria-hidden="true"></span>${esc(run.label)}</span>`;
    return t.chip ? chiputil.html({ ...t.chip, count: null }, { icon: CB.icon, seg: 'tabindex="-1"', label: chiputil.verb }).replace(' tabindex="0"', '') : '';
  }

  function tileHTML(t, i) {
    const run = st.runs.get(t.id);
    const gc = t.group ? ` data-gc="${esc(t.group.color)}"` : '';
    return `<div class="sw-t${t.home ? ' sw-ht' : ''}${i === st.i ? ' on' : ''}${t.pending ? ' pending' : ''}${run && run.state === 'ok' ? ' ok' : ''}" data-i="${i}" data-id="${esc(t.id)}" role="option" aria-selected="${i === st.i}"${gc}>`
      + (i < 9 ? `<span class="sw-num">${i + 1}</span>` : '')
      // ✕ keeps its place on a workspace not open in a tab, off (w127b); Home has none
      + (t.tab ? `<button class="sw-close" data-close="${i}" title="Close its tab (W): its sessions keep running" aria-label="Close ${esc(t.name)}" tabindex="-1">${ICON_CLOSE}</button>`
        : t.home ? '' : `<button class="sw-close" data-close="${i}" disabled title="Not open in a tab" aria-label="Close ${esc(t.name)}: not open in a tab" tabindex="-1">${ICON_CLOSE}</button>`)
      + avatar(t)
      + `<span class="sw-kt">${esc(t.name)}</span>`
      + `<span class="sw-tt">${esc(t.title)}</span>`
      + `<span class="sw-a">${chipHTML(t)}</span>`
      + '</div>';
  }

  // listed tells the quick look lists the tile's asks itself, so the chip above it stays brief.
  const listed = t => !!t.it && wspreview.model(t.it, {}).listed;

  // captionHTML is the row under the tiles: the picked tile's chip with its action's full label
  // (the tile has room for the verb only), where it stands, and what ↵ and A do.
  function captionHTML(t) {
    if (!t) return '';
    const chip = t.chip ? chiputil.html({ ...t.chip, count: null }, { icon: CB.icon, brief: listed(t), seg: `tabindex="-1" data-sw="${t.act ? 'act' : 'open'}"` }).replace(' tabindex="0"', '') : '';
    const ctx = t.home ? 'Home · ' + (t.title || 'every workspace by state') : [t.it ? stepWord(t.it) : '', t.title || t.name].filter(Boolean).join(' · ');
    const acts = `<span class="sw-act" data-sw="open">${kbd('↵')}Open</span>`
      + (t.act ? `<span class="sw-act" data-sw="act" title="${esc(t.act.label)}, without going there">${kbd('A')}Run it</span>`
        : t.home ? '' : `<span class="sw-act" data-sw="act" aria-disabled="true" title="Nothing to run from here: open it">${kbd('A')}Run it</span>`);
    const note = st.note && st.note.id === t.id ? `<span class="sw-note">${esc(st.note.text)}</span>` : '';
    return `${chip}<span class="sw-ctx">${esc(ctx)}</span>${note}<span class="sw-acts">${acts}</span>`;
  }

  // ---- the quick look, always shown for the tile picked

  const activityOf = id => (CB.crew && CB.crew.activityOf && CB.crew.activityOf(id)) || (peeks.get(id) || {}).activity || null;

  function lookHTML(t) {
    if (!t) return '';
    if (t.home) {
      return wspreview.html(wspreview.model(null, { home: homeSummary() }), { icon: CB.icon });
    }
    const it = t.it || { path: t.id };
    const changes = CB.ws.current && CB.ws.current() === t.id && typeof S !== 'undefined' && S ? S.changes : null;
    const pr = it.ticket && typeof dashutil !== 'undefined' ? dashutil.prSummary(it.ticket) : null;
    return wspreview.html(wspreview.model(it, { chip: t.chip, activity: activityOf(t.id), changes, pr }), { icon: CB.icon });
  }

  // peek reads once what the picked workspace's agent did last, when the page does not hold it yet:
  // one read per tile rested on, never a poll.
  function peek() {
    clearTimeout(peekTimer);
    if (!st || !st.drawn) return;
    const id = st.ids[st.i];
    if (!id || id === DASH || !CB.crew || !CB.crew.activityQuery || (CB.crew.sessionActivities && CB.crew.sessionActivities(id))) return;
    const had = peeks.get(id);
    if (had && Date.now() - had.at < PEEK_FRESH) return;
    peekTimer = setTimeout(async () => {
      if (!CB.crew.activityQuery(id)) return;
      try {
        // every session of the workspace in one request (D40); the agent's own is its activity
        await CB.crew.loadSessions(id);
        peeks.set(id, { at: Date.now(), activity: CB.crew.activityOf(id) });
        if (st && st.drawn && st.ids[st.i] === id) drawPicked();
      } catch { /* the look shows without the agent's lines */ }
    }, PEEK_AFTER);
  }

  const ORDER_WORDS = { recent: 'Most recent', needs: steputil.bucketWord('you') };

  // footHTML names the keys, and shows the row's order as the setting it is: a two-way switch.
  function footHTML() {
    const how = order();
    return fk('next', '⇥') + fk('back', '⇧', '⇥') + fk('open', 'release ⌥') + fk('run its action', 'A') + fk('close', 'W') + fk('select', '1', '–', '9')
      + `<span class="sw-sp"></span><span class="sw-order" role="group" aria-label="Order of the row" title="The order of the row (O). Also in Settings › Workspaces">${kbd('O')}<span class="sw-ol">Order</span>`
      + U.ORDERS.map(o => `<button type="button" class="sw-ob" data-order="${o}" aria-pressed="${o === how}" tabindex="-1">${ORDER_WORDS[o]}</button>`).join('') + '</span>'
      + fk('cancel', 'Esc');
  }

  // setOrder keeps the order picked and reads the row anew in it, the pick staying on its tile.
  function setOrder(how) {
    if (!st || !CB.prefs || U.orderOf(how) === order()) return;
    CB.prefs.set(ORDER, U.orderOf(how));
    foot.innerHTML = footHTML();
    again();
  }

  function drawPicked() {
    const t = st.tiles[st.i];
    const c = captionHTML(t), l = lookHTML(t);
    if (caption.innerHTML !== c) caption.innerHTML = c;
    if (st.look !== l) { st.look = l; look.innerHTML = l; }
    // the words: its name, where it stands, its state as its chip says it (what you pick by), its place
    const sc = caption.querySelector('.sc'), state = sc ? sc.getAttribute('aria-label') || '' : '';
    const words = t ? `${[t.home ? '' : t.name, (caption.querySelector('.sw-ctx') || {}).textContent || '', state].filter((w, i, a) => w && a.indexOf(w) === i && !(i > 0 && a[0] && w.endsWith(a[0]))).join(', ')}, ${st.i + 1} of ${st.tiles.length}` : '';
    if (said.textContent !== words) said.textContent = words;
  }

  // redraw puts the row's tiles as they are now. While the row shows, the tiles that stay move to
  // their new places (the order changed), new ones come in and gone ones leave, and the Home tile's
  // counts and a tile's badge number cross-fade (MO-chrome-7); the row's first drawing only draws.
  function redraw(h) {
    const M = CB.motion, put = () => { row.innerHTML = h; };
    if (!M || !st.drawn) { put(); if (M) M.seen(row); return; }
    const words = t => { const tt = t.querySelector('.sw-tt'), b = t.querySelector('.av-badge'); return { tt: tt ? tt.textContent : '', n: b ? b.textContent : '' }; };
    const was = new Map([...row.querySelectorAll('.sw-t[data-id]')].map(t => [t.dataset.id, words(t)]));
    M.list(row, put, t => t.dataset.id || '');
    for (const t of row.querySelectorAll('.sw-t[data-id]')) {
      const w = was.get(t.dataset.id), tt = t.querySelector('.sw-tt'), b = t.querySelector('.av-badge');
      if (!w) continue;
      if (t.classList.contains('sw-ht') && tt && tt.textContent !== w.tt) M.text(tt, tt.textContent, { box: null, was: w.tt });
      if (b && w.n && b.textContent !== w.n) M.count(b, b.textContent, { was: w.n });
    }
  }

  function draw() {
    if (!st) return;
    st.tiles = st.ids.map(tile);
    const h = st.tiles.map(tileHTML).join('');
    if (st.html !== h) { st.html = h; redraw(h); }
    drawPicked();
    if (!st.drawn) foot.innerHTML = footHTML();
    const opening = !st.drawn;
    st.drawn = true;
    el.classList.remove('hidden');
    // the sheet fades in and settles 6px, its scrim fades, as ⌘J's (motion.js; none under reduced motion)
    if (opening && CB.motion) { CB.motion.enter(el, { grow: false, dy: 0 }); CB.motion.enter($('.sw-sheet', el), { grow: false, dy: -6 }); }
    const n = row.querySelector('.sw-t.on');
    if (n) n.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    peek();
  }

  // pick moves the pick to i, redrawing only what changed.
  function pick(i) {
    if (!st || i < 0 || i >= st.ids.length || i === st.i) return;
    st.i = i;
    st.note = null;
    if (!st.drawn) return;
    draw();
  }

  // ---- a switch

  // begin starts a switch going forward (dir 1) or back (-1) from the tab shown; held tells it was
  // pressed with Alt, which letting go of ends it. Answers whether one started.
  function begin(dir, held) {
    if (!CB.ws || typeof CB.ws.recent !== 'function') return false;
    const ids = rowIds();
    const i = U.start(ids.length, dir);
    if (i < 0) { if (typeof toast === 'function') toast('No other workspace to switch to'); return false; }
    st = { ids, i, dir, drawn: false, held, tiles: [], timer: 0, x: null, y: null, flip: U.flip(...scopeArgs()), runs: new Map(), note: null, html: '', look: null };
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
    clearTimeout(peekTimer);
    st = null;
    // a still copy fades out where the row was; the row itself goes now, so the switch never waits
    if (CB.motion) CB.motion.dismiss(el);
    el.classList.add('hidden');
    row.innerHTML = '';
    caption.innerHTML = '';
    look.innerHTML = '';
    said.textContent = '';
  }

  // commit opens the tile picked as it was left and ends the switch. A tap let go before the row
  // drew goes to the tab shown before, whatever the row's order.
  function commit() {
    if (!st) return;
    const id = !st.drawn && st.dir > 0 && st.flip ? st.flip : st.ids[st.i];
    end();
    if (!id || !CB.ws) return;
    if (id === DASH) CB.ws.showHome();
    else if (id !== CB.ws.shown()) CB.ws.open(id);
  }

  // again reads the row anew, keeping the pick on the same tile where it is still there.
  function again() {
    const id = st.ids[st.i];
    st.ids = rowIds();
    const at = st.ids.indexOf(id);
    st.i = at >= 0 ? at : Math.min(st.i, st.ids.length - 1);
    if (st.ids.length < 2) { end(); return; }
    if (st.drawn) draw();
  }

  // closePicked closes the picked tile's tab (or the one at i), its sessions running on, keeping
  // the switch going: the workspace stays in the row, which holds every one that is not parked.
  function closePicked(i = st && st.i) {
    if (!st || st.ids[i] == null || st.ids[i] === DASH || !CB.ws) return;
    const id = st.ids[i];
    if (!tabs().some(t => t.path === id)) return;
    CB.ws.close(id);
    again();
  }

  // act runs the picked tile's chip action from here, without going there, and keeps the row up:
  // letting go of Alt no longer opens the tile, Enter does and Esc leaves you where you were.
  async function act() {
    if (!st || !st.drawn) return;
    const me = st, t = st.tiles[st.i];
    if (!t || (me.runs.get(t.id) || {}).state === 'run') return;
    if (!t.act) { st.note = { id: t.id, text: REFUSED }; drawPicked(); return; }
    st.held = false;
    st.note = null;
    me.runs.set(t.id, { state: 'run', label: DOING[t.act.id] || 'Running…' });
    draw();
    const ok = await Promise.resolve(CB.crew.actInPlace(t.id, t.act.id)).catch(() => false);
    if (st !== me) return;
    if (ok) me.runs.set(t.id, { state: 'ok' }); else { me.runs.delete(t.id); me.note = { id: t.id, text: `Could not ${t.act.label.toLowerCase()}: open it` }; }
    draw();
    if (ok) setTimeout(() => { if (st === me) { me.runs.delete(t.id); draw(); } }, DONE_FOR);
  }

  // ---- keys: Alt+Tab starts a switch; while one is under way every key is its own

  const isAltTab = e => e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'Tab';

  function onKey(e) {
    if (!st) { begin(e.shiftKey ? -1 : 1, true); return; }
    // Esc cancels whatever else is true of the key: one that does not say Alt is down would else
    // read as Alt let go and open the pick
    if (e.code === 'Escape' || e.key === 'Escape') { end(); return; }
    if (st.held && !e.altKey && e.key !== 'Alt') { commit(); return; } // Alt went up where no keyup reached the page
    const d = U.digit(e.code, st.ids.length);
    if (d >= 0) { if (!st.drawn) { clearTimeout(st.timer); st.i = d; draw(); } else pick(d); return; }
    switch (e.code) {
      case 'Tab': step(e.shiftKey ? -1 : 1); break;
      case 'Backquote': step(-1); break;
      case 'ArrowRight': case 'ArrowDown': step(1); break;
      case 'ArrowLeft': case 'ArrowUp': step(-1); break;
      case 'Enter': case 'NumpadEnter': if (!st.drawn) draw(); commit(); break;
      case 'KeyW': if (!e.repeat) closePicked(); break;
      case 'KeyO': if (!e.repeat) { if (!st.drawn) { clearTimeout(st.timer); draw(); } setOrder(order() === 'needs' ? 'recent' : 'needs'); } break;
      case 'KeyA': if (!e.repeat) { if (!st.drawn) { clearTimeout(st.timer); draw(); } act(); } break;
      default: break;
    }
  }

  // The switch's chord comes before every other, so while it is under way no other takes a key.
  CB.chords.unshift({
    match: e => !!st || (isAltTab(e) && !document.querySelector('.modal')),
    run: onKey,
  });

  addEventListener('keyup', e => {
    if (!st || e.key !== 'Alt') return;
    e.preventDefault(); e.stopPropagation();
    if (st.held) commit();
  }, true);
  // The window losing the keyboard ends the switch where it started: no keyup will come.
  addEventListener('blur', e => { if (e.target === window) end(); }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) end(); });

  // The row is live while it shows: a state that changes under your eyes changes its tile.
  for (const ev of ['inventory', 'primary', 'crew-activity']) CB.on(ev, () => { if (st && st.drawn) draw(); });

  // ---- the mouse: hover picks, a click opens, a click beside the row cancels

  row.addEventListener('mousemove', e => {
    if (!st) return;
    // a row drawn under a still pointer moves no pick: only a moving one does
    if (st.x === null) { st.x = e.clientX; st.y = e.clientY; return; }
    if (Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y) < 3) return;
    const n = e.target.closest('.sw-t');
    if (n) pick(+n.dataset.i);
  });
  el.addEventListener('mousedown', e => {
    if (!st) return;
    e.preventDefault(); // the focus stays where it was
    const x = e.target.closest('.sw-close');
    if (x) { if (!x.disabled) closePicked(+x.dataset.close); return; }
    const sess = e.target.closest('.sw-look .ssr');
    if (sess) { const id = st.ids[st.i]; end(); if (id && id !== DASH && CB.crew) CB.crew.openSession(id, sess.dataset.sess); return; }
    const o = e.target.closest('[data-order]');
    if (o) { setOrder(o.dataset.order); return; }
    const b = e.target.closest('[data-sw]');
    if (b) { if (b.getAttribute('aria-disabled') === 'true') return; if (b.dataset.sw === 'act') act(); else { st.drawn = true; commit(); } return; }
    const n = e.target.closest('.sw-t');
    if (!n) { if (!e.target.closest('.sw-sheet')) end(); return; }
    st.i = +n.dataset.i;
    st.drawn = true;
    commit();
  });
  el.addEventListener('mousemove', e => { if (st && st.held && !e.altKey) commit(); });

  CB.help.push(['Alt+Tab / Alt+Shift+Tab', 'Switch workspace, as ⌘Tab does: hold Alt, Tab steps, 1 to 9 pick a tile, letting go opens it as you left it (Esc cancels, A runs the tile\'s Resume, Continue, Send round or Pull without opening it, W closes the picked one\'s tab, O changes the order)']);

  CB.wsSwitch = {
    // show starts a switch with the row drawn, as a held Alt+Tab does, but ended by a click, Enter or
    // Esc rather than by letting go of Alt; dir picks the tab shown before (1) or the least recent (-1).
    show: (dir = 1) => { if (!st) begin(dir < 0 ? -1 : 1, false); },
    hide: () => end(),
    // view tells the switch under way: {ids, pick, drawn, held}, null without one.
    view: () => (st ? { ids: [...st.ids], pick: st.i, drawn: st.drawn, held: st.held } : null),
  };
})();
