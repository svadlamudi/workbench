'use strict';
// anvilcard.js (NAV): the anvil's card (CB.anvilCard). The anvil is the Home entry of every nav mode
// (the rail's head, the Tree's Home row, the tab strip's left end); resting on it shows the top
// views beside it on the hover-card layer (hovercards.js): Home, Board, Environments,
// Stats, then Settings, a row each in CB.menu's look: its icon, its name and on the right its glance
// (anvilutil.rows' meta: a count badge, state dots, plain numbers), the row in words its tooltip and
// aria-label. A click on a row
// switches to that view; the view shown is marked. The card redraws while it shows. A click on the
// anvil itself hides the card until the pointer has left the anvil and come back. While a top view's
// tab row shows (Home, Board, Environments, Stats) resting on the anvil shows no card: the tabs beside
// it are those views already; the keyboard's way in (show) still opens it. To a screen reader the card
// is what it is, a navigation of the views, the one shown its current page, not a menu. The keyboard's
// way in puts the focus on the view shown; ↑ ↓ Home End move along the rows, Enter goes, and Esc
// closes the card and gives the focus back to the anvil.
(() => {
  const CB = window.CB;
  const A = anvilutil;
  const KEY = 'anvil', CLS = 'pop-anvil', MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safe = (fn, fallback) => { try { return fn(); } catch (_) { return fallback; } };
  const list = v => (Array.isArray(v) ? v : []);
  let card = null;

  // tabRowShown tells the top views' tab row is on screen beside the anvil: there the tabs are the one
  // place for those views, and resting on the anvil shows its tooltip alone
  const tabRowShown = () => { const bar = document.getElementById('homebar'); return !!(CB.shell && CB.shell.tabs.current() && bar && bar.offsetHeight); };
  const dashData = () => (CB.dash && CB.dash.data ? CB.dash.data() : null);
  const items = () => (CB.inventory ? CB.inventory.all().filter(i => !i.hidden && !i.archived) : []);
  const asks = () => homeutil.dedupe(CB.asks ? CB.asks.list() : CB.inventory ? CB.inventory.asks() : [], items());
  const isReview = i => i.kind === 'review' || i.kind === 'review-request';

  function boardNow() {
    const data = dashData();
    const reviews = items().filter(isReview);
    return { tickets: list(data && data.tickets).length, reviews: reviews.length, requests: reviews.filter(i => i.kind === 'review-request').length };
  }

  // The card reads the environments itself (GET /api/envs/all, as Home and the Environments tab do),
  // when it opens and at most every ENVS_EVERY, so its line is true before that tab was ever opened.
  const ENVS_EVERY = 60000;
  const envs = { all: null, at: 0, busy: false };
  async function readEnvs() {
    if (envs.busy || Date.now() - envs.at < ENVS_EVERY) return;
    envs.busy = true;
    try {
      const res = await fetch('/api/envs/all');
      if (res.ok) { envs.all = await res.json(); envs.at = Date.now(); }
    } catch (_) { /* the line keeps what it last read */ }
    envs.busy = false;
    redraw();
  }

  function envsNow() {
    const rows = envs.all && typeof envsutil !== 'undefined' ? safe(() => envsutil.rows(envs.all, { tickets: list((dashData() || {}).tickets) }), []) : [];
    const queue = safe(() => dashutil.queueView(dashData()), null) || {};
    return {
      known: !!envs.all, count: rows.length, bad: rows.filter(r => r.tone === 'bad').length,
      name: safe(() => wbprofile.get().devEnv.name, ''), holder: queue.holder ? queue.holder.key : '', waiting: list(queue.waiters).length,
    };
  }

  function statsNow() {
    const tile = safe(() => todayutil.statTiles({ today: null, data: dashData() }).find(t => t.id === 'progress'), null);
    return tile && tile.value != null && tile.value !== '' ? `${tile.value} in progress` : '';
  }

  // rows are the card's rows as they stand now.
  const rows = () => A.rows({
    tabs: CB.shell.tabs.list(), current: CB.shell.tabs.current(),
    order: CB.reorder ? CB.reorder.order('views', A.rows({ tabs: CB.shell.tabs.list() }).map(r => r.id).filter(id => id !== 'settings')) : null,
    counts: homeutil.counts(items(), asks()),
    asks: asks(),
    needing: CB.inventory && CB.inventory.needing ? CB.inventory.needing() : null,
    board: boardNow(), envs: envsNow(), stats: statsNow(),
    keys: CB.settings && CB.settings.KEY ? { settings: CB.settings.KEY } : {},
  });

  // markHTML draws a mark of a row's glance: the count badge, a dot with its number, a number, an age, a key.
  const markHTML = m => {
    switch (m.kind) {
      case 'badge': return `<span class="anv-badge"${m.tone ? ` data-tone="${esc(m.tone)}"` : ''}>${esc(m.n)}</span>`;
      case 'dot': return `<span class="anv-dot" data-tone="${esc(m.tone)}">${esc(m.n)}</span>`;
      case 'count': return `<span class="anv-n">${esc(m.n)}</span>`;
      case 'age': return `<span class="anv-age">${esc(m.text)}</span>`;
    }
    return '';
  };
  const rowHTML = r => {
    // a key hint is aria-hidden with the marks: the row says its key as aria-keyshortcuts
    const words = r.line ? `${r.label}: ${r.line}` : r.label, marks = r.meta.map(markHTML).join('') + (r.kbd ? `<kbd class="anv-kbd">${esc(wbutil.keyLabel(r.kbd, MAC))}</kbd>` : '');
    const said = r.kbd ? wbutil.ariaKeys(r.kbd, MAC) : '';
    return `<button type="button" class="anv-row" data-anvil="${esc(r.id)}"${r.current ? ' aria-current="page"' : ''} title="${esc(words)}" aria-label="${esc(words)}"${said ? ` aria-keyshortcuts="${esc(said)}"` : ''}>`
      + `${CB.icon(r.icon)}<span class="anv-name">${esc(r.label)}</span>${marks ? `<span class="anv-meta" aria-hidden="true">${marks}</span>` : ''}</button>`;
  };

  const html = () => rows().map(r => (r.id === 'settings' ? '<span class="anv-sep" aria-hidden="true"></span>' : '') + rowHTML(r)).join('');

  function go(id) {
    CB.hoverCards.closeAll();
    if (id === 'settings') { if (CB.settings && CB.settings.open) CB.settings.open(); return; }
    CB.shell.tabs.show(id, 'anvil');
  }

  function build() {
    card = document.createElement('div');
    card.className = 'anv-card';
    card.setAttribute('role', 'navigation');
    card.setAttribute('aria-label', 'Views');
    card.innerHTML = html();
    readEnvs();
    card.addEventListener('click', e => { const b = e.target.closest('[data-anvil]'); if (b) go(b.dataset.anvil); });
    card.addEventListener('keydown', e => {
      const all = [...card.querySelectorAll('.anv-row')], i = all.indexOf(document.activeElement);
      const to = e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || i < 0 ? -1
        : e.key === 'ArrowDown' ? (i + 1) % all.length : e.key === 'ArrowUp' ? (i - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
      if (to < 0) return;
      e.preventDefault();
      e.stopPropagation();
      all[to].focus();
    });
    return card;
  }

  // the anvil the keyboard opened the card from, given the focus back when Esc closes it (on window's
  // capture, before hovercards.js's own Esc on the document's)
  let from = null;
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !from || !card || !card.contains(document.activeElement)) return;
    const back = from;
    from = null;
    queueMicrotask(() => { if (back.isConnected) back.focus(); });
  }, true);

  const shown = () => !!CB.hoverCards && CB.hoverCards.shown(CLS) === KEY;

  // A click on the anvil goes to Home, so its card gets out of the way and stays away until the
  // pointer has left the anvil and come back.
  let clicked = false;
  const onAnvil = t => !!(t && t.closest && t.closest('[data-anvil-home]'));
  document.addEventListener('click', e => { if (!onAnvil(e.target)) return; clicked = true; if (shown()) CB.hoverCards.closeAll(); else CB.hoverCards.cancel(); }, true);
  document.addEventListener('mousemove', e => { if (clicked && !onAnvil(e.target)) clicked = false; }, true);

  function redraw() {
    if (!shown() || !card || !card.isConnected) return;
    const next = html();
    if (card.innerHTML === next) return;
    const on = card.contains(document.activeElement) ? document.activeElement.dataset.anvil : '';
    card.innerHTML = next;
    CB.hoverCards.sync();
    if (on) { const b = card.querySelector(`[data-anvil="${CSS.escape(on)}"]`); if (b) b.focus(); }
  }

  CB.anvilCard = {
    // attach shows the card for the anvil under selector inside container, on side of it.
    attach(container, selector, { side = 'right' } = {}) {
      if (!container || !CB.hoverCards) return;
      CB.hoverCards.attach(container, selector, { key: () => KEY, build, side, cls: CLS, enabled: () => !clicked && !tabRowShown() });
    },
    // show opens the card beside anchor now, kept until Esc or a press outside (the keyboard's way in).
    show(anchor, side = 'right') {
      const opened = CB.hoverCards.open(anchor, build(), { key: KEY, side, cls: CLS, pinned: true });
      if (opened) { from = anchor; (card.querySelector('.anv-row[aria-current="page"]') || card.querySelector('.anv-row')).focus(); }
      return opened;
    },
    rows, shown,
  };
  for (const ev of ['inventory', 'asks', 'tab', 'dashboard', 'dash', 'workspace', 'order']) CB.on(ev, redraw);

  // The rail's anvil shows the card beside it; the Tree's head and the tab strip under theirs.
  for (const [host, selector, side] of [['#wsnav', '.wn-rail [data-anvil-home]', 'right'], ['#wsnav', '.wn-pane [data-anvil-home]', 'bottom'], ['#wsbar', '[data-anvil-home]', 'bottom']]) {
    CB.anvilCard.attach(document.querySelector(host), selector, { side });
  }
})();
