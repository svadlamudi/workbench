'use strict';
// railpreview.js (NAV): the workspace hover card the rail, the Tab groups tabs and ⌘J share
// (CB.railPreview). It is the compact capsule card: who it is (key, title) with its lane on the key's
// line (segments and the step's word); the state chip the header shows (chiputil.js) as one row, a
// click on it going straight to where you are needed; then Open (dropped while the chip's button
// says where to go), Open beside and the broom. A click on the identity opens the workspace where
// you are needed. Settings › Hover card (ui.hoverCard) Detailed adds the last three things that
// happened (asks, the session's transcript, the ledger's dates) and its branch, PR and CI chips.
// Nothing in it wraps. Open beside shows that workspace's live agent terminal in the right slot,
// beside the editor, without switching ("<KEY> · Session 1", its chip, Switch to it, close); it is
// offered only where such a terminal runs and never for the workspace shown. attach() wires hover (rail.hover
// 'preview') through the hover cards' layer (hovercards.js: beside its anchor, kept while the
// pointer travels to it), or the Tree as a transient overlay (rail.hover 'peek'), and Space on a
// focused avatar.
(() => {
  const CB = window.CB;
  const U = shellutil;
  const J = wsjumputil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LEAVE_GRACE = 300; // ms the Tree's peek stays after the pointer left it
  const CARD = 'ui.hoverCard';
  const TRANSCRIPT_LINES = 12;

  const cardMode = () => (CB.prefs && CB.prefs.get(CARD, 'compact') === 'detailed' ? 'detailed' : 'compact');
  const icon = (name, old, size = 12) => CB.icon(CB.icons.names().includes(name) ? name : old || name, size);

  function waited(since, now = Date.now()) {
    const t = Date.parse(since || '');
    if (!Number.isFinite(t)) return '';
    const m = Math.max(0, Math.round((now - t) / 60000));
    return m < 60 ? `${m} min` : m < 60 * 48 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  }

  // ---- what the card reads beside the inventory item

  const transcripts = new Map(); // by claude session id: the last messages GET /api/sessions/transcript gave
  const sessionOf = it => (CB.crew && CB.crew.session ? CB.crew.session(it.path) : null);
  const sessionId = s => (s && ((s.tmux && s.tmux.claudeSession) || s.id)) || '';
  const isSessionId = id => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id);

  // chipOf is the item's epic ("656 Post-Launch"), else the group of yours it is in.
  function chipOf(it) {
    const card = overviewutil.cardOfItem(it), dash = CB.ws ? CB.ws.dashData() : null;
    const e = card.kind === 'ticket' && typeof dashutil !== 'undefined' ? dashutil.epicOf(card, dashutil.epicKeys(dash)) : null;
    if (e) return [overviewutil.numberOf(e.key), overviewutil.shortTitle(e.summary)].filter(Boolean).join(' ');
    return it.group ? it.group.name : '';
  }

  function extraOf(it) {
    const s = sessionOf(it), a = CB.crew && CB.crew.activity ? CB.crew.activity(it.path) : null;
    return {
      messages: transcripts.get(sessionId(s)) || [],
      writing: (a && a.writing) || (CB.crew && CB.crew.writing ? CB.crew.writing(it.path) : '') || '',
      agent: s ? s.agent || 'claude' : '',
      pr: it.ticket && typeof dashutil !== 'undefined' ? dashutil.prSummary(it.ticket) : null,
      chip: chipOf(it),
    };
  }

  // loadActivity reads the session's last messages once per card shown, then redraws its lines.
  async function loadActivity(it, card) {
    const id = sessionId(sessionOf(it));
    if (!isSessionId(id) || cardMode() === 'compact') return;
    try {
      const r = await fetch('/api/sessions/transcript?' + new URLSearchParams({ id, limit: String(TRANSCRIPT_LINES) }));
      if (!r.ok) return;
      transcripts.set(id, (await r.json()).messages || []);
    } catch { return; }
    const box = card.isConnected && card.querySelector('.rpv-acty');
    if (box) relist(card, box, activityHTML(J.previewOf(it, extraOf(it)).activity), row => row.textContent);
  }

  // relist draws a live part of an open card (its activity lines, its session rows) as it is now:
  // rows that stay move, new ones come in, gone ones leave, and the card eases to its new height
  // (MO-chrome-5). The card was painted before its answer came.
  function relist(card, box, inner, keyOf) {
    const put = () => { box.innerHTML = inner; };
    if (!CB.motion) { put(); return; }
    CB.motion.seen(card, box);
    CB.motion.list(box, put, keyOf, { box: card });
  }
  const sessionKey = row => (row.matches('.ssq') ? 'quiet' : row.matches('.ssm') ? 'more' : row.dataset.sess || '');

  const activityHTML = lines => lines.map(l => `<div class="rpv-ev"><span class="rpv-ago">${esc(l.ago)}</span><span class="rpv-evt">${esc(l.text)}</span></div>`).join('')
    || '<div class="rpv-ev"><span class="rpv-ago"></span><span class="rpv-evt none">Nothing recorded yet</span></div>';

  // BROOM is the Clean Up… icon the header and the workspace menus wear.
  const BROOM = '<svg class="ic" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.2 2.3L8.9 7.6"/><path d="M5.6 6.6l4.6 3.3-1.6 3.8c-2 .2-4.4-1.1-6.1-3.2z"/><path d="M5 12.2l1.4-1.6M7.2 13.4l.9-1.9"/></svg>';

  // cleanOf is what opens a workspace's own Clean up dialog, over whatever shows: a ticket's Clean
  // Up… or a review or ask space's Clean Up Space…, as its menu offers it; null where it offers none.
  function cleanOf(path) {
    if (!path || !CB.ws || typeof CB.ws.menuItems !== 'function') return null;
    let items = [];
    try { items = CB.ws.menuItems(path) || []; } catch { return null; }
    const text = m => String((m && (m.label || m.html)) || '').replace(/<[^>]+>/g, '').trim();
    const m = items.find(x => x && x !== 'sep' && /^Clean up( Space)?…$/i.test(text(x)));
    return m ? () => (m.action || m.run)() : null;
  }

  // chipFor is the workspace's state chip, the one its header shows (CB.crew.chip, chiputil.js), as
  // a card may act on it from afar: what would answer or send for you goes to its spot instead.
  function chipFor(it) {
    const c = CB.crew && CB.crew.chip ? CB.crew.chip(it.path) : null;
    return chiputil.afar(c || chiputil.chipOf(it, { primary: CB.shell.primary.current(it.path), canClean: !!cleanOf(it.path) }), it);
  }

  // sessionsHTML are the workspace's agent sessions under the chip (D40), a row each, the most
  // urgent first: shown from the second session on, since the chip already tells of a lone one.
  // While the rows show they are the list of what is asked, so the chip over them is brief.
  const sessionRows = it => (it.sess && it.sess.rows.length > 1 ? it.sess.rows : []);
  const sessionsHTML = it => sessutil.html(sessionRows(it), { icon: CB.icon });

  // html is the compact capsule card (D30, D33): who it is with its lane on the key's line (none for
  // a parked one: it is at no step), the
  // state chip as one full-width row that goes straight to where you are needed, then Open (dropped
  // while the chip's own button says where to go), Open beside (only where there is a live agent
  // terminal to put beside) and the broom. Nothing is said twice, and the card of the workspace
  // that already shows offers neither Open nor Open beside.
  // The Detailed card (ui.hoverCard) adds the last things that happened and the branch, PR and CI.
  // chipHTML is the card's chip row: verb names a your-turn chip's action as the page under the card does
  const chipHTML = (it, chip, verb) => chiputil.html(chip, { full: true, brief: sessionRows(it).length > 0, icon: CB.icon, label: verb && chip.tone === 'you' ? () => verb : chiputil.verb });
  function html(item, { actions = true, verb = '' } = {}) {
    const it = item || {}, p = J.previewOf(it, extraOf(it)), mode = cardMode(), chip = chipFor(it);
    const name = it.key || it.name, detailed = mode === 'detailed';
    const segs = p.stage.segs.map(s => `<i${s.done ? ' data-done' : ''}${s.cur ? ' data-cur' : ''}></i>`).join('');
    const lane = p.stage.segs.length && it.kind !== 'project' && !it.parked ? `<span class="rpv-lane" title="${esc(p.stage.segs.map(s => s.label).join(' › '))}"><span class="rpv-segs">${segs}</span><b class="rpv-step">${esc(p.stage.label === 'Done' && it.kind !== 'review' ? 'Shipped' : p.stage.label)}</b></span>` : '';
    const goes = chip.action && chip.action.kind === 'primary', here = isShown(it.path);
    // Open and Open beside keep their places, off with why, on the card of the workspace on screen or
    // of one with no live agent terminal (w127b); a chip that goes there itself says Open already
    const open = goes ? '' : here ? '<button class="rpv-btn" data-rpv="open" disabled title="It is the workspace on screen">Showing</button>'
      : `<button class="rpv-btn" data-rpv="open" title="Switch to ${esc(name)}">Open</button>`;
    const besideWhy = besideOff(it);
    const beside = besideWhy === null ? '' : `<button class="rpv-btn" data-rpv="beside"${besideWhy ? ` disabled title="${esc(besideWhy)}"` : ' title="Shows its agent\'s terminal beside the editor, staying where you are"'}>${icon('panel-right-open', 'columns')}Open beside</button>`;
    const when = detailed && p.when ? icon('clock') + esc(p.when) : '', clean = cleanOf(it.path);
    return `<div class="rpv" data-path="${esc(it.path)}" data-card="${mode}">`
      + `<div class="rpv-head" data-rpv="go" role="button" tabindex="0" title="Opens ${esc(name)} where you are needed"><div class="rpv-names">`
      + `<div class="rpv-l1"><b class="rpv-key">${esc(p.key)}</b>${detailed && p.chip ? `<span class="rpv-chip">${esc(p.chip)}</span>` : ''}<span class="rpv-sp"></span>${lane}</div>`
      + `<span class="rpv-sub wclip">${esc(p.title)}</span></div></div>`
      + chipHTML(it, chip, verb)
      + sessionsHTML(it)
      + (detailed ? `<div class="rpv-acty">${activityHTML(p.activity)}</div>`
        + `<div class="rpv-meta"><span class="rpv-m${p.meta.branch ? '' : ' none'}" title="${esc(p.meta.branch || (p.meta.review ? 'No PRs' : 'No branch yet'))}">${icon(p.meta.review ? 'pr' : 'branch')}<span>${esc(p.meta.branch || (p.meta.review ? 'No PRs' : 'No branch'))}</span></span>`
        + `<span class="rpv-m${p.meta.pr.none ? ' none' : ''}">${p.meta.review ? '' : icon('pr')}<span>${esc(p.meta.pr.text)}</span></span>`
        + `<span class="rpv-m rpv-ci" data-ci="${p.meta.ci.tone}"><span>${esc(p.meta.ci.text)}</span></span></div>` : '')
      + (actions && (open || beside || when || clean) ? `<div class="rpv-acts">${open}${beside}<span class="rpv-when">${when}</span>`
        + (clean ? `<button class="rpv-ico" data-rpv="clean" aria-label="Clean up…" title="Clean up…">${BROOM}</button>` : '') + '</div>' : '')
      + '</div>';
  }

  // go opens the workspace: from its chip, where the user is needed (the chip's own target,
  // CB.crew.goChip); else exactly as it was left (CB.direct.toWorkspace).
  function go(item, viaChip) {
    hide();
    if (viaChip && CB.crew && CB.crew.goChip) return CB.crew.goChip(item.path);
    return CB.direct ? CB.direct.toWorkspace(item.path) : CB.inventory.activate(item.path);
  }

  function wire(card, item) {
    card.addEventListener('click', e => {
      const sc = e.target.closest('.sc'), b = e.target.closest('[data-rpv]'), row = e.target.closest('.ssr');
      if (!sc && !b && !row) return;
      e.stopPropagation();
      if (b && b.disabled) return;
      if (row) { hide(); CB.crew.openSession(item.path, row.dataset.sess); return; }
      if (sc) { go(item, true); return; }
      if (b.dataset.rpv === 'open' || b.dataset.rpv === 'go') { go(item, false); return; }
      if (b.dataset.rpv === 'beside') { hide(); openBeside(item.path); return; }
      if (b.dataset.rpv === 'clean') { const clean = cleanOf(item.path); hide(); if (clean) clean(); }
    });
    card.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const sc = e.target.classList.contains('sc'), id = e.target.dataset && e.target.dataset.rpv === 'go', row = e.target.classList.contains('ssr');
      if (!sc && !id && !row) return;
      e.preventDefault(); e.stopPropagation();
      if (row) { hide(); CB.crew.openSession(item.path, e.target.dataset.sess); return; }
      go(item, sc);
    });
  }

  // loadSessionRows reads once what each session of the card's workspace does (CB.crew.loadSessions:
  // one request, none while fresh), then redraws the rows in place.
  function loadSessionRows(item, card) {
    if (!CB.crew || !CB.crew.loadSessions || !sessionRows(item).length) return;
    CB.crew.loadSessions(item.path).then(changed => {
      const now = changed && CB.inventory.get(item.path), box = card.isConnected && card.querySelector('.ssl');
      if (!now || !box) return;
      const next = document.createElement('div');
      next.innerHTML = sessionsHTML(now);
      const ssl = next.firstElementChild;
      if (ssl) relist(card, box, ssl.innerHTML, sessionKey);
      else box.remove();
    });
  }

  // loadHandoff reads the hand-off of the card's ticket (CB.handoff.load: one request, none while
  // fresh): the question it left open is the chip's primary, as the header has it once that workspace
  // shows (Z4-22). When it changes the chip and the actions under it are drawn again in place, Open
  // dropped where the chip now says where to go.
  const HANDOFFS = new Set(['ticket', 'nt']);
  function loadHandoff(item, card, opts) {
    if (!CB.handoff || !CB.handoff.load || !item.key || !HANDOFFS.has(item.kind)) return;
    CB.handoff.load(item.key).then(changed => {
      const now = changed && card.isConnected && CB.inventory.get(item.path);
      if (!now) return;
      const box = document.createElement('div');
      box.innerHTML = html(now, opts);
      const fresh = box.firstElementChild;
      for (const sel of [':scope > .sc', ':scope > .rpv-acts']) {
        const was = card.querySelector(sel), next = fresh.querySelector(sel);
        if (was && next) was.replaceWith(next);
        else if (was) was.remove();
        else if (next) card.appendChild(next);
      }
      if (CB.hoverCards && CB.hoverCards.sync) CB.hoverCards.sync();
    });
  }

  function element(item, opts) {
    const box = document.createElement('div');
    box.innerHTML = html(item, opts);
    const card = box.firstElementChild;
    wire(card, item);
    loadSessionRows(item, card);
    loadHandoff(item, card, opts);
    return card;
  }

  const KIND = 'pop-rpv';
  let leaveTimer = 0, peekEl = null;

  // show puts the card of the workspace at path beside anchor now, pinned until Esc or a press
  // elsewhere when the keyboard asked for it.
  function show(anchor, path, { side = 'right', pinned = false } = {}) {
    const item = CB.inventory.get(path);
    if (!item || !anchor) return;
    const card = element(item);
    if (CB.hoverCards.open(anchor, card, { key: path, side, cls: KIND, pinned })) loadActivity(item, card);
  }

  function hide() {
    if (shown()) CB.hoverCards.closeAll();
    unpeek();
  }

  const shown = () => CB.hoverCards.shown(KIND);

  // peek shows the unfolded Tree as an overlay beside the rail until the pointer leaves it.
  function peek(anchor) {
    const nav = document.getElementById('wsnav');
    if (!nav || !CB.wsTree || !CB.wsTree.folded()) return;
    if (peekEl) return;
    peekEl = nav;
    nav.classList.add('peek');
    CB.wsTree.toggle();
    nav.addEventListener('mouseleave', unpeekSoon);
    if (anchor) anchor.blur();
  }
  function unpeekSoon() { clearTimeout(leaveTimer); leaveTimer = setTimeout(unpeek, LEAVE_GRACE); }
  function unpeek() {
    clearTimeout(leaveTimer);
    if (!peekEl) return;
    const nav = peekEl;
    peekEl = null;
    nav.removeEventListener('mouseleave', unpeekSoon);
    nav.classList.remove('peek');
    if (CB.wsTree && !CB.wsTree.folded()) CB.wsTree.toggle();
  }
  const peeking = () => !!peekEl;

  const mode = () => (CB.prefs ? CB.prefs.get('rail.hover', 'preview') : 'preview');

  // attach shows the preview of the item under selector inside container when the pointer rests on
  // it (the card sits beside it and stays while the pointer goes to it and is on it), and on Space
  // when focused.
  // verb(path), where given, names the chip's action as the page under the card does (Home's row:
  // Answer, Review…), so the card and its row say one thing (Z5-20).
  function attach(container, selector, { side = 'right', verb = null } = {}) {
    if (!container || container.dataset.rpvAttached) return;
    container.dataset.rpvAttached = '1';
    const peeks = () => mode() === 'peek' && !!container.closest('#wsnav');
    CB.hoverCards.attach(container, selector, {
      side, cls: KIND,
      key: a => a.dataset.path || '',
      enabled: () => !peeks(),
      build(a) {
        const item = CB.inventory.get(a.dataset.path);
        if (!item) return null;
        const card = element(item, { verb: verb ? verb(item.path) || '' : '' });
        loadActivity(item, card);
        return card;
      },
    });
    container.addEventListener('mouseover', e => {
      const a = e.target.closest(selector);
      if (a && container.contains(a) && a.dataset.path && peeks()) peek(a);
    });
    container.addEventListener('keydown', e => {
      const a = e.target.closest(selector);
      if (!a || !a.dataset.path || e.key !== ' ') return;
      e.preventDefault();
      if (shown() === a.dataset.path) CB.hoverCards.closeAll(); else show(a, a.dataset.path, { side, pinned: true });
    });
  }

  // ---- Open beside: another workspace's live agent terminal in the right slot, beside the editor

  const SLOT = 'right';
  let besideEl = null, besidePath = '', besideWas = null, besideTerm = null, besideHead = '';

  // isShown says the workspace at path is the one on screen: open, with no top view over it.
  const isShown = path => !!path && !!CB.ws && CB.ws.current() === path && !(CB.shell.tabs && CB.shell.tabs.current());

  // besideOf is the session Open beside would show: the workspace's most urgent agent session that
  // still runs in one of Workbench's terminals. null for the workspace that already shows, for one
  // with no such session and while a top view shows (no editor to be beside): Open beside is then
  // not offered at all.
  function besideOf(it) {
    if (!it || isShown(it.path) || !CB.term || !CB.term.guest || (CB.shell.tabs && CB.shell.tabs.current())) return null;
    const live = new Set((it.agents || it.sessions || []).filter(s => s && s.tmux && s.tmux.session && !sessutil.isDead(s)).map(s => s.tmux.session));
    return ((it.sess && it.sess.rows) || []).find(r => live.has(r.name)) || null;
  }
  const canBeside = path => !!besideOf(CB.inventory.get(path));
  // besideOff is why Open beside cannot show a workspace's agent terminal now: '' when it can; null
  // where it never could (no guest terminal, a view shown in the place of the editor)
  function besideOff(it) {
    if (!it || !CB.term || !CB.term.guest || (CB.shell.tabs && CB.shell.tabs.current())) return null;
    if (isShown(it.path)) return 'It is the workspace on screen';
    return besideOf(it) ? '' : 'No live agent terminal to show beside';
  }

  // layoutNow is what the right slot shows before Open beside takes it: its pane, whether it is
  // maximized, and where the keyboard is. closeBeside puts exactly that back.
  function layoutNow() {
    const visible = CB.panes.visible(SLOT);
    return { visible, pane: visible ? CB.panes.active(SLOT) : '', maximized: visible && CB.panes.maximized(SLOT), bottomMax: CB.panes.visible('bottom') && CB.panes.maximized('bottom'), focus: document.activeElement };
  }

  // closeBeside closes the beside pane (its ✕, Esc outside the terminal, or ⌘W) and returns the
  // right slot to what it showed before: the pane that was there, maximized as it was, or nothing.
  // The terminal detaches; its session keeps running.
  function closeBeside() {
    if (!besidePath) return;
    const was = besideWas || { visible: false, pane: '', maximized: false, focus: null };
    besidePath = ''; besideWas = null; besideHead = '';
    if (besideTerm) besideTerm.close();
    besideTerm = null;
    if (CB.panes.maximized(SLOT) && !was.maximized) CB.panes.maximize(SLOT, false);
    if (was.visible && was.pane && was.pane !== 'beside') {
      CB.panes.show(was.pane, 'beside');
      if (was.maximized) CB.panes.maximize(SLOT, true);
    } else CB.panes.hide(SLOT);
    // a maximized bottom pane gave way to show the pane beside it: it takes the window back
    if (was.bottomMax && CB.panes.visible('bottom') && !CB.panes.maximized('bottom')) CB.panes.maximize('bottom', true);
    if (CB.rp) CB.rp.refresh();
    if (was.focus && was.focus.isConnected && was.focus !== document.body) was.focus.focus({ preventScroll: true });
  }

  // Esc closes the pane unless the terminal has the keyboard (there Esc is the agent's); ⌘W closes
  // it from anywhere inside.
  const closeKey = e => (e.key === 'Escape' && !e.target.closest('.rpb-term')) || ((e.metaKey || e.ctrlKey || e.altKey) && !e.shiftKey && e.code === 'KeyW');

  function besideBody() {
    if (besideEl) return besideEl;
    besideEl = document.createElement('div');
    besideEl.className = 'rp-beside';
    besideEl.tabIndex = -1;
    besideEl.setAttribute('role', 'region');
    besideEl.dataset.ownKeys = '';
    besideEl.innerHTML = '<div class="rpb-head"></div><div class="rpb-term" data-own-keys></div>';
    if (window.wordclip) wordclip.watch(besideEl.firstElementChild); // its names and titles cut where a word ends (wordclip.js)
    besideEl.addEventListener('click', e => {
      const b = e.target.closest('[data-beside]'), sc = e.target.closest('.sc'), path = besidePath;
      if (!path || (!b && !sc)) return;
      if (b && b.dataset.beside === 'close') { closeBeside(); return; }
      closeBeside();
      if (sc && CB.crew && CB.crew.goChip) CB.crew.goChip(path); else CB.inventory.activate(path);
    });
    // The capture phase, so that the editor's own Close Tab (⌥W) never takes the key from the pane.
    document.addEventListener('keydown', e => {
      if (!besidePath || !besideEl.contains(document.activeElement) || !closeKey(e)) return;
      e.preventDefault(); e.stopPropagation();
      closeBeside();
    }, true);
    CB.panes.register({ id: 'beside', slot: SLOT, title: 'Beside', icon: 'columns', order: 95, el: besideEl, offered: () => !!besidePath });
    return besideEl;
  }

  // renderBeside draws the pane's head: whose terminal it is, that workspace's chip (a click goes
  // to where it needs you), Switch to it and the close. Only the head redraws; the terminal stays.
  function renderBeside() {
    const item = besidePath && CB.inventory.get(besidePath), el = besideBody(), head = el.querySelector('.rpb-head');
    if (!item) return;
    const row = (item.sess ? item.sess.rows : []).find(r => besideTerm && r.name === besideTerm.name);
    const name = item.key || item.name, title = `${sessutil.midClip(name, 28)} · ${sessutil.midClip(row ? row.short || row.label : 'Session')}`;
    el.setAttribute('aria-label', `${name} beside`);
    const next = `<b class="rpb-name wclip" title="${esc(name)}">${esc(title)}</b>${chiputil.html(chipFor(item), { brief: true, icon: CB.icon })}<span class="spacer"></span>`
      + `<button class="btn-ghost" data-beside="switch">Switch to it</button>`
      + `<button class="rpb-close" data-beside="close" aria-label="Close beside" title="Close (Esc, ⌘W)">${CB.icon('x', 14)}</button>`;
    if (next !== besideHead) head.innerHTML = besideHead = next;
  }

  // openBeside shows the live agent terminal of the workspace at path in the right slot, beside
  // the editor, without switching to it. It answers false where there is nothing to show.
  function openBeside(path) {
    const row = besideOf(CB.inventory.get(path));
    if (!row) return false;
    const el = besideBody();
    if (!besidePath || CB.panes.active(SLOT) !== 'beside') besideWas = layoutNow();
    if (besideTerm && besideTerm.name !== row.name) { besideTerm.close(); besideTerm = null; }
    besidePath = path;
    CB.panes.show('beside', 'beside');
    if (CB.panes.maximized(SLOT)) CB.panes.maximize(SLOT, false); // beside the editor, never over it
    if (!besideTerm) besideTerm = CB.term.guest(el.querySelector('.rpb-term'), row.name);
    renderBeside();
    el.focus({ preventScroll: true });
    return true;
  }

  CB.on('inventory', () => { if (besidePath && besideEl && besideEl.isConnected) { if (CB.inventory.get(besidePath)) renderBeside(); else closeBeside(); } });
  // The workspace beside becomes the one shown: its terminal is in its own pane now.
  CB.on('workspace', () => { if (besidePath && isShown(besidePath)) closeBeside(); });

  CB.railPreview = { html, element, cleanOf, BROOM, show, hide, shown, attach, openBeside, closeBeside, canBeside, besideOff: path => besideOff(CB.inventory.get(path)), beside: () => besidePath, peek, unpeek, peeking, waited, mode: cardMode };
})();
