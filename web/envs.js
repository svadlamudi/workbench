'use strict';
// envs.js: the Environments top tab and the per-workspace "Waiting for <env>" page.
// The tab is one table of every workspace's envs (GET /api/envs/all, envsutil.rows: workspace, name,
// kind, status, expires, URL, builds), a side sheet beside it, which moves nothing down the page, with the
// Env pane's card of the row picked (CB.env:
// logins to reveal and copy, Open login, commands typed into a new terminal, builds, notes, Remove), and
// the dev env queue (queue.js's page with every control) below. Its badge is the queue's waiting count.
// The wait page replaces the Sandbox pane's body for a ticket waiting in the dev env queue
// (CB.panes.override('env')), maximized like a stage page; "Sign in & go" is the header's primary
// once the lock is handed to the ticket.

(() => {
  const U = envsutil, D = dashutil, PU = paneutil;
  const POLL = 30000;
  const h = v => esc(String(v == null ? '' : v));
  const icon = (n, s = 12) => (CB.icon ? CB.icon(n, s) : '');
  const data = () => (CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null);
  const profile = () => (typeof wbprofile !== 'undefined' ? wbprofile.get() : {});
  const envName = () => (profile().devEnv || {}).name || '';
  const graceMinutes = () => +(profile().devEnv || {}).grantIdleMinutes || 15;

  // ---- the Environments tab

  // err is the last read's error (an Error), null for none; seq drops a read a newer one superseded
  const st = { host: null, all: null, err: null, loading: false, sel: '', timer: 0, rows: [], seq: 0, shown: null, folds: null, foldAt: 0, wsHead: 0 };

  async function load() {
    const mine = ++st.seq;
    st.loading = true;
    paint();
    try {
      const res = await fetch('/api/envs/all');
      if (!res.ok) throw new Error((await res.text()).trim() || res.statusText);
      const all = await res.json();
      if (mine !== st.seq) return;
      st.all = all;
      st.err = null;
    } catch (err) {
      if (mine !== st.seq) return;
      st.err = err;
    }
    st.loading = false;
    CB.pane.answered('envs');
    paint();
  }

  // retry reads again now, the table back to its wait until the answer when it has none yet.
  function retry() {
    st.err = null;
    load();
  }

  // errHTML is a failed read (the one answer state, paneutil): out of reach in the one sentence every
  // view says it in, else Can't load the environments. and the server's words; both with Try again.
  // A table read before stays under it.
  const errHTML = () => (!st.err ? '' : PU.unreached(st.err) ? PU.unreachable({ stale: !!st.all })
    : PU.err({ title: "Can't load the environments.", why: st.err.message, actions: PU.btn('Try again', { act: 'retry', tip: 'Asks the server again now' }) }));

  // firstWait is the table before the first read answered: nothing for 300ms, then three rows, at 3s
  // Still loading…, at 8s with Try again (paneutil.loading); never "Nothing runs yet." before it knows.
  // The rows are the table's own: a cell under each column (COLS), in the columns the last rows took
  // (widths), so the first rows find the columns where the wait put them.
  const COLS = ['ws', 'name', 'kind', 'status', 'exp', 'url', 'builds'];
  const skRow = () => `<tr class="pa-sk envs-sk" aria-hidden="true">${COLS.map(c => `<td class="envs-c-${c}"><i></i></td>`).join('')}</tr>`;
  function firstWait() {
    const waited = CB.pane.waiting('envs', paint).waited();
    if (PU.waitOf(waited) === 'quiet') return '';
    const still = PU.loading({ rows: 0, waited }).slice(PU.skeleton(0).length);
    return skRow().repeat(3) + (still ? `<tr class="envs-empty"><td colspan="${COLS.length}">${still}</td></tr>` : '');
  }

  // The table lays its columns out by its heads alone (envs.css: a fixed table), so no row's words move
  // a column: each head but the workspace's is as wide as its column's widest cell (widths, from a
  // hidden copy of the table laid out by its words), Name and URL at most CAP and cut beyond; the
  // workspace takes what is left. The widths are kept for the next opening, whose wait then stands
  // where its rows will; a change of them eases the heads (eased).
  const CAP = { name: 260, url: 320 };
  // sane answers w when every column has more than a head's padding (24px), else null: a table measured
  // while the page had no size (mounted under a hidden view) has its padding alone, and widths
  // saved so are dropped, never reused
  const PAD = 24;
  const sane = w => (w && COLS.slice(1).every(c => w[c] > PAD) ? w : null);
  let widths = sane(store.get('envs.cols', null));

  function setWidths(table) {
    for (const [c, w] of Object.entries(widths || {})) table.style.setProperty('--envs-w-' + c, w + 'px');
  }

  // natural answers each column's width (but the workspace's) as the rows' words lay it out
  function natural(table) {
    const copy = table.cloneNode(true);
    copy.classList.add('envs-measure');
    copy.classList.remove('envs-fold');
    copy.querySelectorAll('.mo-ghost').forEach(g => g.remove());
    st.host.appendChild(copy);
    const out = Object.fromEntries([...copy.tHead.rows[0].cells].slice(1).map((th, i) => [COLS[i + 1], Math.min(Math.ceil(th.getBoundingClientRect().width), CAP[COLS[i + 1]] || Infinity)]));
    copy.remove();
    return out;
  }

  // fit measures the columns once the table has a size: mounted under a hidden view, it waits for its
  // first box (fitShown)
  function fit(table) {
    if (!table.getClientRects().length) { fitShown(table); return; }
    const w = sane(natural(table));
    if (!w) return;
    if (widths && COLS.slice(1).every(c => widths[c] === w[c])) return;
    widths = w;
    store.set('envs.cols', w);
    eased(table, () => setWidths(table));
  }

  // fold lays the page out for its width, as the table's box changes size (watchFolds): a table with
  // no box (its tab hidden) is left folded or not. A page narrower than UNDER has no room for the
  // sheet beside the table (envs.css .envs-under): it opens under it. The table folds its rows
  // (.envs-fold) when its shown columns, each at its width, and the workspace's longest key with its
  // head do not fit its box: a narrow window, or the sheet beside it, reads each row in lines, nothing
  // cut and nothing to scroll sideways. A column's width is its measured one (widths), as a head may
  // be easing to it; before any, the head's own. The workspace's head is measured while it shows (a
  // folded table has none) and kept (st.wsHead).
  const UNDER = 760;
  function fold(table) {
    const wrap = table.parentElement, page = table.closest('.envs-page'), heads = [...table.tHead.rows[0].cells];
    page.classList.toggle('envs-under', page.clientWidth < UNDER);
    if (!wrap.clientWidth) return;
    const label = document.createRange();
    label.selectNodeContents(heads[0]);
    st.wsHead = Math.max(st.wsHead, Math.ceil(label.getBoundingClientRect().width));
    const keys = Math.max(st.wsHead, ...[...table.querySelectorAll('.envs-ws')].map(b => b.scrollWidth));
    const need = heads.slice(1).reduce((n, th, i) => {
      const cs = getComputedStyle(th);
      return cs.display === 'none' ? n : n + ((widths && widths[COLS[i + 1]]) || parseFloat(cs.width) || 0);
    }, keys + PAD);
    table.classList.toggle('envs-fold', need > wrap.clientWidth);
  }

  // watchFolds runs fold as the table's box changes size (the page's width, the sheet beside it), in
  // the next frame: folding changes the box's height, which in the observer's own callback would be a
  // loop
  function watchFolds(table) {
    st.folds = new ResizeObserver(() => {
      cancelAnimationFrame(st.foldAt);
      st.foldAt = requestAnimationFrame(() => fold(table));
    });
    st.folds.observe(table.parentElement);
  }

  function fitShown(table) {
    if (st.shown) return;
    st.shown = new ResizeObserver(() => {
      if (!table.getClientRects().length) return;
      st.shown.disconnect();
      st.shown = null;
      if (st.host && table.isConnected) fit(table);
    });
    st.shown.observe(table);
  }

  // eased runs change and eases each head but the workspace's from the width it had to its new one, a
  // head just shown from nothing: a column narrows and widens with the table, and the workspace, which
  // takes what is left, never pushes the table past its box
  function eased(table, change) {
    const heads = [...table.tHead.rows[0].cells].slice(1), was = heads.map(th => th.getBoundingClientRect().width);
    change();
    heads.forEach((th, i) => {
      const h = th.getBoundingClientRect().height;
      if (h) CB.motion.resize(th, null, { from: { w: was[i], h } });
    });
  }

  const statusCell = r => `<span class="envs-status" data-tone="${h(r.tone)}"><span class="envs-dot"></span>${h(r.status)}</span>`;
  const urlCell = r => (r.url ? `<a class="envs-url hit" href="${h(r.url)}" target="_blank" rel="noopener noreferrer" title="Open ${h(r.url)}">${urlWords(r.urlText)}${icon('external')}</a>` : '<span class="envs-dim">–</span>');
  // urlWords is a URL's words, a folded row's line breaking only after a dot, slash or hyphen
  const urlWords = text => h(text).replace(/([./-])(?=.)/g, '$1<wbr>');
  const wsCell = r => `<button class="envs-ws hit" data-open="${h(r.workspace)}"${r.gone ? ' disabled title="Its workspace is gone"' : ` title="Open ${h(r.wsName)}${r.title ? ': ' + h(r.title) : ''}"`}>${h(r.wsName)}</button>` +
    (r.title ? `<span class="envs-wstitle" title="${h(r.title)}">${h(r.title)}</span>` : '');

  // buildChip is a build in the table: its app and when it was deployed, the moment the Env pane says
  // too (paneutil.when, W65-3), + for uncommitted
  // changes after the app, dimmed once it is old, the commit in its tooltip, a link to the commit
  // where its repo is known.
  const buildChip = b => {
    const inner = `<span class="envs-app">${h(b.app)}</span>${b.dirty ? '<span class="envs-dirty" title="With uncommitted changes" aria-label="with uncommitted changes">+</span>' : ''}${b.when ? ` <span class="envs-age">${h(b.when)}</span>` : ''}`;
    const cls = `envs-build${b.stale ? ' stale' : ''}`;
    return b.url ? `<a class="${cls} hit" href="${h(b.url)}" target="_blank" rel="noopener noreferrer" title="${h(b.tip)}">${inner}</a>` : `<span class="${cls}" title="${h(b.tip)}">${inner}</span>`;
  };
  // buildsCell is a row's Builds cell: its first builds, the rest in a chip "+N" (U.buildCell).
  const buildsCell = list => {
    const c = U.buildCell(list);
    return c.shown.map(buildChip).join('') + (c.more ? `<span class="envs-build envs-more" title="${h(c.more.tip)}">${h(c.more.text)}</span>` : '');
  };
  const expCell = r => `<span class="envs-left" data-tone="${h(r.expires.tone)}"><i style="width:${r.expires.pct}%"></i></span>${h(r.expires.text)}`;

  // rowHTML is a row of the table; its Builds cell is drawn as seen by CB.motion (data-mo), so its
  // chips move from the first change on
  function rowHTML(r) {
    return `<tr class="envs-row" data-id="${h(r.id)}" aria-selected="${r.id === st.sel}" tabindex="0" title="Show ${h(r.envTitle)}: its logins, hosts and builds">` +
      `<td class="envs-c-ws">${wsCell(r)}</td><td class="envs-c-name" title="${h(r.envTitle)}">${h(r.envTitle)}</td><td class="envs-c-kind" title="${h(U.kindTip(r.kind))}">${h(r.kind)}</td>` +
      `<td class="envs-c-status" title="${h(U.statusTip(r))}">${statusCell(r)}</td><td class="envs-c-exp" data-tone="${h(r.expires.tone)}" title="${h(r.expires.tip)}">${r.expires.pct || r.expires.tone === 'bad' ? expCell(r) : h(r.expires.text)}</td>` +
      `<td class="envs-c-url">${urlCell(r)}</td><td class="envs-c-builds" data-mo>${r.buildList.length ? buildsCell(r.buildList) : '<span class="envs-dim" title="Nothing deployed there yet">–</span>'}</td></tr>`;
  }

  function drawerHTML(r) {
    if (!r || !CB.env || !CB.env.cardHTML) return '';
    return `<div class="envs-dhead"><span class="envs-dtitle">${h(r.wsName)} · ${h(r.envTitle)}</span><span class="envs-dacts">` +
      // Open workspace stands; a ticket whose space is gone has it off, saying so (w127d)
      (r.workspace ? `<button class="btn-ghost" data-act="open-ws" title="Open ${h(r.wsName)} with its Sandbox pane">${icon('external')}Open workspace</button>`
        : `<button class="btn-ghost" data-act="open-ws" disabled title="Its workspace is gone">${icon('external')}Workspace gone</button>`) +
      `<button class="btn-ghost envs-close" data-act="close" title="Close the drawer">${icon('x', 16)}</button></span></div>` +
      `<div class="envs-dbody">${CB.env.cardHTML(r.card, 0, r.workspace)}</div>`;
  }

  function paint() {
    const host = st.host;
    if (!host) return;
    const d = data();
    st.rows = st.all ? U.rows(st.all, { tickets: (d && d.tickets) || [] }) : [];
    const sel = st.rows.find(r => r.id === st.sel) || null;
    if (!sel) st.sel = '';
    // the summary's words cross-fade; its box does not ease, as a box narrower than its new words wraps them
    CB.motion.text(host.querySelector('.envs-sum'), st.all ? U.summary(st.rows) : '', { box: null });
    // the head's spinner is a read of a table already shown; the first read is the table's wait
    host.querySelector('.envs-spin').classList.toggle('hidden', !st.loading || !st.all);
    const errEl = host.querySelector('.envs-err'), eh = errHTML();
    errEl.classList.toggle('hidden', !eh);
    if (errEl._html !== eh) { errEl.innerHTML = eh; errEl._html = eh; }
    const wait = !st.all && !st.err ? firstWait() : '';
    const body = st.rows.length ? st.rows.map(rowHTML).join('') : wait;
    host.querySelector('.envs-table').toggleAttribute('aria-busy', !!wait);
    // nothing yet: what the page is for, in place of a table of nothing; a first read that failed, its
    // error alone
    const blank = !!st.all && !st.rows.length && !st.err;
    host.querySelector('.envs-page').classList.toggle('envs-onekind', st.rows.length > 0 && !U.kindsDiffer(st.rows));
    host.querySelector('.envs-main').classList.toggle('hidden', blank || (!st.all && !!st.err));
    host.querySelector('.envs-blank').classList.toggle('hidden', !blank);
    const table = host.querySelector('.envs-table'), tbody = table.tBodies[0];
    // rows move (CB.motion.list); the spinner is no paint of the table, so the first rows in are its first
    if (tbody._html !== body) {
      tbody._html = body;
      if (st.rows.length || tbody.querySelector('.envs-row')) CB.motion.list(tbody, () => patchRows(tbody, body), r => r.dataset.id || '');
      else patchRows(tbody, body);
      if (st.rows.length) fit(table);
    }
    // the drawer slides in from 8px to the right and fades, and leaves the same way as a ghost
    const drawer = host.querySelector('.envs-drawer'), was = !drawer.classList.contains('hidden');
    const ghost = was && !sel ? drawerGhost(drawer) : null;
    // the table and the queue under it give the drawer its room, and take it back, easing their width;
    // the drawer shows with its column, as a drawer shown in the page's one column would take a gap
    // and a sliver of its own from them before the ease measures them. The columns the drawer hides
    // (envs.css) come back from nothing as the table widens (eased), so it never outgrows its box.
    const page = host.querySelector('.envs-page');
    const place = () => { drawer.classList.toggle('hidden', !sel); page.classList.toggle('with-drawer', !!sel); };
    if (page.classList.contains('with-drawer') !== !!sel) {
      const [main, queue] = ['.envs-main', '.envs-queue'].map(s => host.querySelector(s));
      CB.motion.resize(main, () => CB.motion.resize(queue, () => eased(table, place)));
    } else place();
    const dh = drawerHTML(sel);
    if (drawer._html !== dh) { drawer.innerHTML = dh; drawer._html = dh; }
    if (sel && !was) CB.motion.enter(drawer, { axis: 'x', dy: 8, grow: false });
    if (ghost) { const page = ghost.parentElement; CB.motion.leave(ghost, () => { page.style.position = ''; }, { axis: 'x', dy: 8, grow: false }); }
  }

  // patchRows makes the table's rows those of html, keeping each row's element and changing in it only
  // what changed (morph), so a row keeps the keyboard and its expiry bar eases (envs.css); a row's
  // builds come and go by their app (CB.motion.list).
  function patchRows(tbody, html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    const old = new Map([...tbody.children].filter(c => c.dataset.id && !c.classList.contains('mo-ghost')).map(c => [c.dataset.id, c]));
    const placed = new Set();
    let prev = null;
    for (const fresh of [...t.content.children]) {
      const was = fresh.dataset.id && old.get(fresh.dataset.id);
      const node = was || fresh;
      if (was) morphRow(was, fresh);
      const at = prev ? prev.nextElementSibling : tbody.firstElementChild;
      if (node !== at) tbody.insertBefore(node, at);
      placed.add(node);
      prev = node;
    }
    for (const c of [...tbody.children]) if (!placed.has(c) && !c.classList.contains('mo-ghost')) c.remove();
  }

  const buildKey = c => (c.classList.contains('envs-more') ? '~more' : c.querySelector('.envs-app') ? c.querySelector('.envs-app').textContent : '');

  function morphRow(row, fresh) {
    syncAttrs(row, fresh);
    const cells = [...fresh.children];
    [...row.children].forEach((td, i) => {
      const next = cells[i];
      if (!next || td.isEqualNode(next)) return;
      if (!td.classList.contains('envs-c-builds')) { morph(td, next); return; }
      syncAttrs(td, next);
      CB.motion.list(td, () => td.replaceChildren(...next.childNodes), buildKey);
    });
  }

  // morph makes node a's markup b's, keeping a's elements where the two have the same shape: an
  // attribute or a text that changed is set in place, so a transition on it runs
  function morph(a, b) {
    if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName || a.childNodes.length !== b.childNodes.length) { a.replaceWith(b); return; }
    if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
    syncAttrs(a, b);
    const bs = [...b.childNodes];
    [...a.childNodes].forEach((c, i) => morph(c, bs[i]));
  }

  function syncAttrs(a, b) {
    for (const { name } of [...a.attributes]) if (!b.hasAttribute(name) && name !== 'data-mo') a.removeAttribute(name);
    for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  }

  // drawerGhost is the drawer as it is, laid over its place in the page, to leave as a ghost while the
  // table takes the page's width
  function drawerGhost(drawer) {
    const page = drawer.parentElement, r = drawer.getBoundingClientRect(), p = page.getBoundingClientRect();
    if (!r.width) return null;
    const g = drawer.cloneNode(true);
    Object.assign(g.style, { position: 'absolute', gridColumn: 'auto', gridRow: 'auto', margin: '0', left: r.left - p.left - page.clientLeft + page.scrollLeft + 'px',
      top: r.top - p.top - page.clientTop + page.scrollTop + 'px', width: r.width + 'px', height: r.height + 'px' });
    if (getComputedStyle(page).position === 'static') page.style.position = 'relative';
    page.appendChild(g);
    return g;
  }

  function pick(id) {
    if (st.sel && st.sel !== id) { const was = st.rows.find(r => r.id === st.sel); if (was && CB.env && CB.env.forget) CB.env.forget(was.workspace); }
    st.sel = st.sel === id ? '' : id;
    paint();
  }

  function openWorkspace(path, pane = '') {
    if (!path || !CB.inventory) return;
    CB.inventory.activate(path);
    if (pane && CB.panes) setTimeout(() => CB.panes.show(pane, 'envs'), 0);
  }

  function onClick(e) {
    const t = e.target;
    const open = t.closest('[data-open]');
    if (open) { openWorkspace(open.dataset.open); return; }
    if (t.closest('a')) return;
    const act = t.closest('.envs-drawer [data-act]');
    if (act && act.disabled) return;
    if (act) {
      const r = st.rows.find(x => x.id === st.sel);
      if (act.dataset.act === 'close') pick(st.sel);
      else if (act.dataset.act === 'open-ws') { if (r) openWorkspace(r.workspace, 'env'); }
      else if (r && CB.env && CB.env.act) CB.env.act(act, [r.card], r.workspace, () => { const d = st.host.querySelector('.envs-drawer'); d._html = ''; paint(); });
      return;
    }
    if (t.closest('[data-q-act="refresh"]')) { load(); return; }
    if (t.closest('.envs-err [data-pa="retry"]')) { retry(); return; }
    const row = t.closest('.envs-row');
    if (row) pick(row.dataset.id);
  }

  // onKey: Enter or Space on a row opens its sheet; Up and Down (Home, End) move between the rows
  const STEP = { ArrowDown: 1, ArrowUp: -1 };
  function onKey(e) {
    const row = e.target.closest && e.target.closest('.envs-row');
    if (!row || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(row.dataset.id); return; }
    if (!(e.key in STEP) && e.key !== 'Home' && e.key !== 'End') return;
    const all = [...st.host.querySelectorAll('.envs-row:not(.mo-ghost)')], at = all.indexOf(row);
    const next = all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : Math.max(0, Math.min(all.length - 1, at + STEP[e.key]))];
    e.preventDefault();
    if (next) next.focus();
  }

  // onEsc shuts the side sheet on Esc wherever the focus is (a click on a row leaves it on the page),
  // before the shell's Esc, which would leave the tab; a dialog, a menu or a field keeps its own Esc.
  function onEsc(e) {
    if (e.key !== 'Escape' || !st.sel || !st.host || !st.host.isConnected || !st.host.getClientRects().length) return;
    if (document.querySelector('.modal:not(.hidden), #menu:not(.hidden)') || (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]'))) return;
    e.preventDefault();
    e.stopPropagation();
    const id = st.sel;
    pick(id);
    const row = [...st.host.querySelectorAll('.envs-row')].find(r => r.dataset.id === id);
    if (row) row.focus({ preventScroll: true });
  }

  function mount(host) {
    st.host = host;
    const name = envName();
    host.innerHTML = '<div class="envs-page">' +
      `<div class="envs-head"><h2>Environments</h2><span class="envs-sum"></span><span class="ld-spin envs-spin hidden"></span><span class="spacer"></span>` +
      `<button class="btn-ghost" data-q-act="refresh" title="Read every workspace's environments again">${icon('refresh')}Refresh</button></div>` +
      '<div class="envs-err hidden"></div>' +
      '<div class="envs-main"><div class="envs-tablewrap"><table class="envs-table"><thead><tr>' +
      U.COLUMNS.map(([c, tip], i) => `<th class="envs-h-${COLS[i]}" title="${h(tip)}">${c}</th>`).join('') +
      '</tr></thead><tbody></tbody></table></div></div>' +
      '<div class="envs-blank hidden"><div>Environments lists where your tickets run: each ticket\'s sandbox and the environments its skills set up.</div>' +
      '<div class="envs-dim">Nothing runs yet. A ticket\'s sandbox shows here by itself once it has one.</div></div>' +
      (name ? `<section class="envs-queue"><div class="envs-qhead"><span class="envs-sec">${h(name)} queue</span><span class="envs-dim">the shared dev env, one ticket at a time</span></div><div class="envs-qhost"></div></section>` : '') +
      '<aside class="envs-drawer hidden" aria-label="Environment"></aside></div>';
    setWidths(host.querySelector('.envs-table'));
    watchFolds(host.querySelector('.envs-table'));
    host.onclick = onClick;
    host.onkeydown = onKey;
    document.addEventListener('keydown', onEsc, true);
    const q = host.querySelector('.envs-qhost');
    if (q && CB.queue && CB.queue.mountIn) CB.queue.mountIn(q);
    // seen by the helper now, so the drawer's first opening eases them too
    for (const s of ['.envs-main', '.envs-queue']) CB.motion.resize(host.querySelector(s));
    paint();
    load();
    clearInterval(st.timer);
    st.timer = setInterval(() => { if (!document.hidden) load(); }, POLL);
  }

  function unmount() {
    clearInterval(st.timer);
    if (st.shown) { st.shown.disconnect(); st.shown = null; }
    if (st.folds) { st.folds.disconnect(); st.folds = null; cancelAnimationFrame(st.foldAt); }
    document.removeEventListener('keydown', onEsc, true);
    const r = st.rows.find(x => x.id === st.sel);
    if (r && CB.env && CB.env.forget) CB.env.forget(r.workspace);
    if (CB.queue && CB.queue.unmount) CB.queue.unmount();
    st.host = null;
  }

  CB.shell.tabs.register({
    id: 'envs', label: 'Environments', short: 'Envs', order: 40, icon: 'server', key: 'Q',
    badge: () => U.badge(data(), envName()),
    mount, unmount,
  });

  // Q on the board (the legacy Queue view) shows this tab.
  CB.on('dash-view', d => { if (d && d.view === 'queue' && !st.host) CB.shell.tabs.show('envs', 'key'); });
  CB.on('dashboard', () => { if (st.host) paint(); });
  CB.on('env-creds', () => { if (st.host && st.sel) { st.host.querySelector('.envs-drawer')._html = ''; paint(); } });
  CB.on('env-removed', () => { if (st.host) load(); });

  // ---- the Waiting for <env> page (FX03)

  const ticketOf = key => ((data() || {}).tickets || []).find(t => t && t.key === key) || null;
  const waitingOf = item => (item && item.key ? U.waiting(data(), item.key) : null);

  function meanwhileHTML(key) {
    const t = ticketOf(key), sb = t && t.sandbox;
    const lines = [];
    if (sb && sb.id) {
      const m = D.sandboxMark(t);
      lines.push(`<span class="envs-live"></span>Sandbox ${h(sb.id)} · ${h(m ? m.text : sb.state)}${(sb.deployed || []).length ? ' · ' + h(U.buildsText(sb.deployed)) : ''}`);
    }
    if (!lines.length) lines.push('<span class="envs-dim">Nothing else of this ticket runs: the agent waits for its turn.</span>');
    return lines.map(l => `<div class="envs-mline">${l}</div>`).join('');
  }

  function waitHTML(item) {
    const d = data(), key = item.key, w = U.waiting(d, key), name = envName();
    // Leave the queue and Park stand once the wait is over, off, saying why (w127d)
    if (!w) {
      const why = `${key} is not waiting for ${name}`;
      return `<div class="envs-wait"><div class="envs-whead"><b>${h(key)} no longer waits for ${h(name)}</b></div>` +
        `<div class="envs-wacts"><button class="btn" data-w="leave" disabled title="${h(why)}">Not in the queue</button>` +
        `<button class="btn" data-w="park" disabled title="${h(why)}">Park workspace</button></div></div>`;
    }
    const rows = U.scopedQueue(d, key).map(r => `<div class="envs-qrow${r.me ? ' me' : ''}${r.holder ? ' holder' : ''}"${r.me ? '' : ` data-w="open" data-key="${h(r.key)}" title="Open ${h(r.key)}'s workspace"`}>` +
      `<b class="envs-qpos">${r.pos}</b><span class="envs-qwho">${h(r.who)}</span><span class="envs-qwhat">${h(r.what)}</span><span class="envs-dim">${h(r.when)}</span>` +
      (r.holder && !r.me ? `<button class="btn" data-w="message" data-key="${h(r.key)}" title="Type a message to ${h(r.who)}, for example to finish or release ${h(name)}">Message ${h(r.who)}</button>` : '') + `</div>`).join('');
    const turn = U.turnText(name, graceMinutes());
    return `<div class="envs-wait">` +
      `<div class="envs-whead"><b>Waiting for ${h(name)}</b><span class="envs-dim">${h(w.reason ? w.reason + '; ' : '')}${h(name)} is shared by your workspaces' agents; it runs one at a time</span></div>` +
      `<div class="envs-compose"></div>` +
      `<div class="envs-banner"><span class="st" data-st="wait"></span>${h(U.banner(w, name))}</div>` +
      `<div class="envs-qtable">${rows}</div>` +
      `<div class="envs-wacts"><button class="btn" data-w="leave" title="Take ${h(key)} out of the ${h(name)} queue: its wait ends">Leave the queue</button>` +
      `<button class="btn" data-w="park" title="Park ${h(key)} apart from the line: no turn until you resume it">Park workspace</button></div>` +
      `<div class="envs-card"><div class="envs-sec">When it’s your turn</div>Next turns to <span class="envs-you">${h(turn.lead)}</span>${h(turn.rest)}</div>` +
      `<div class="envs-card"><div class="envs-sec">Still going meanwhile</div>${meanwhileHTML(key)}</div>` +
      `</div>`;
  }

  function openWorkspaceOf(key) {
    const t = ticketOf(key), path = t && t.space && t.space.path;
    if (path && CB.inventory) CB.inventory.activate(path);
    else toast(`${key} has no workspace open here`);
  }

  // messageAgent types a message to the agent holding the dev env, as the ticket's message path does.
  function messageAgent(host, key) {
    const box = host.querySelector('.envs-compose');
    if (!box || !CB.reviews || !CB.reviews.composer) return;
    const who = U.scopedQueue(data(), '').find(r => r.key === key);
    box.replaceChildren(CB.reviews.composer({
      title: `Message ${who ? who.who : key}`, placeholder: `For example: finish what you run on ${envName()} and release it`, draft: false,
      saveLabel: `Send to ${who ? who.who : key}`,
      onSave: async text => {
        const r = await fetch('/api/tickets/message', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, text }) }).catch(() => null);
        box.replaceChildren();
        if (r && r.ok) toast(`Sent to ${key}'s agent`); else CB.notify.fail({ key, text: `Could not reach ${key}'s agent: open its terminal` });
      },
      onCancel: () => box.replaceChildren(),
    }));
  }

  function waitRenderer(item) {
    let host = null, off = null;
    let last = '';
    const draw = () => {
      if (!host) return;
      const html = waitHTML(item);
      if (html === last) return;
      const open = host.querySelector('.envs-compose');
      const kept = open && open.firstChild ? open : null;
      host.innerHTML = last = html;
      if (kept) host.querySelector('.envs-compose').replaceWith(kept);
    };
    return {
      mount(el) {
        host = el;
        last = '';
        host.classList.add('envs-waitpane');
        host.onclick = e => {
          const b = e.target.closest('[data-w]');
          if (!b || b.disabled) return;
          if (b.dataset.w === 'message') { e.stopPropagation(); messageAgent(host, b.dataset.key); return; }
          if (b.dataset.w === 'open') { openWorkspaceOf(b.dataset.key); return; }
          if (!CB.queue) return;
          if (b.dataset.w === 'leave') CB.queue.remove(item.key);
          if (b.dataset.w === 'park') CB.queue.park(item.key);
        };
        draw();
        off = CB.on('dashboard', draw);
      },
      unmount() { if (off) off(); off = null; host = null; },
    };
  }

  if (CB.panes && CB.panes.override) CB.panes.override('env', item => (waitingOf(item) ? waitRenderer(item) : null));

  // showWait opens the wait page: the Sandbox pane, maximized as a stage page.
  function showWait() {
    if (!CB.panes) return;
    CB.panes.show('env', 'envs');
    CB.panes.maximize('env', true);
  }

  if (CB.shell.menus) {
    CB.shell.menus.extend('workspace', item => {
      const it = typeof item === 'string' ? CB.inventory && CB.inventory.get(item) : item;
      return waitingOf(it) ? [{ label: `Waiting for ${envName()}…`, title: 'Show the queue this workspace waits in', run: showWait }] : [];
    });
  }

  if (CB.shell.primary) {
    CB.shell.primary.register({
      id: 'devenv-turn', order: 15,
      applies: item => !!item && !!item.key && U.granted(data(), item.key),
      label: () => 'Sign in & go',
      consequence: () => `Opens the agent's terminal to sign in on ${envName()}; the agent goes on once you're in`,
      run: item => {
        const ask = CB.inventory && CB.inventory.asks().find(a => a.workspace === item.path && /devenv/.test(a.kind || '') && a.act && a.act.run);
        if (ask) ask.act.run(); else if (CB.panes) CB.panes.show('terminal', 'primary');
      },
    });
  }

  CB.envs = { reload: load, rows: () => st.rows.slice(), pick, showWait, waitHTML };
})();
