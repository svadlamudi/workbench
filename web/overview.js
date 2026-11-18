'use strict';
// overview.js: the workspace overview (#overview), which the strip's first two tabs show over the
// workspace, as the Dashboard's does (workspaces.js calls CB.overview.show/hide):
// - Grid: a card per workspace, those waiting on you first: what it was asked (its ticket's title,
//   its task's, else its Claude session's), where it is at (its sessions, its lane, Next), its
//   group, PRs, changed files and last activity. A filter and the status chips narrow it.
// - Tree: the workspace groups (CB.ws.groups, the strip's), each folding open and shut, then the
//   ungrouped workspaces. Dragging a workspace moves it to a group, dragging a group reorders them.
// A click opens a workspace in its tab. overviewutil computes the cards and the sections.
(() => {
  const CB = window.CB;
  const U = overviewutil;
  const el = $('#overview');
  const STORE_SHUT = 'ws.treeShut';
  const TICK = 30000; // the "4m ago"s go stale this fast

  const store = {
    get(k, d) { try { const v = localStorage.getItem('cb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('cb.' + k, JSON.stringify(v)); } catch { /* private mode or full */ } },
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tilde = p => String(p).replace(/^\/(Users|home)\/[^/]+/, '~');
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  const ICON_GRID = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>';
  const ICON_TREE = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="4" height="3" rx=".8"/><rect x="9" y="6.5" width="5" height="3" rx=".8"/><rect x="9" y="11" width="5" height="3" rx=".8"/><path d="M4 5v7.5h5M4 8h5"/></svg>';
  const ICON_PLUS = '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  const ICON_MORE = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></svg>';
  const ICON_CARET = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_PR = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 00-2-2H7.5"/></svg>';
  const ICON_FILE = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 2v3.3h3.3"/></svg>';

  let view = null;     // 'grid' or 'tree' while shown, else null
  let text = '';       // the filter's words
  let filter = 'all';  // the Grid's status filter (overviewutil.FILTERS)
  let shut = new Set(store.get(STORE_SHUT, []).filter(x => typeof x === 'string')); // the Tree's folded sections
  let lastBody = '', lastHead = '', dragging = null, tickTimer = 0;

  el.tabIndex = -1;
  el.setAttribute('data-own-keys', ''); // app shortcuts would act on the hidden editor
  el.innerHTML = `<div class="ov-head">
      <div class="ov-switch" role="tablist"><button data-v="grid" role="tab" title="Grid: a card per workspace">${ICON_GRID}<span>Grid</span></button><button data-v="tree" role="tab" title="Tree: the workspaces in their groups">${ICON_TREE}<span>Tree</span></button></div>
      <input class="ov-filter" type="search" spellcheck="false" autocomplete="off" placeholder="Filter workspaces  /">
      <div class="ov-tools"></div>
    </div>
    <div class="ov-body"></div>`;
  const head = $('.ov-head', el), body = $('.ov-body', el), input = $('.ov-filter', el), tools = $('.ov-tools', el);

  // ---- data

  // ctx is what overviewutil.cards reads: the projects, the strip's tabs and what workspaces.js knows
  // of each workspace.
  function ctx() {
    const ws = CB.ws;
    const tabs = ws.list();
    const paths = new Set([...S.projects.map(p => p.path), ...tabs.map(t => t.path)]);
    const tasks = new Map(), asks = new Map(), counts = new Map();
    for (const p of paths) {
      if (ws.isTask(p)) tasks.set(p, ws.taskTitle(p));
      const a = ws.askSpace(p);
      if (a) asks.set(p, a);
      const n = ws.changed(p);
      if (n != null) counts.set(p, n);
    }
    return { projects: S.projects, tabs, dash: ws.dashData(), tasks, asks, counts, groups: ws.groups.list(), now: Date.now() };
  }

  // ---- rendering

  function render() {
    if (!view || !CB.ws) return;
    if (dragging) return; // a redraw would drop what is dragged; dragend draws
    const cards = U.cards(ctx());
    renderHead(cards);
    const html = view === 'grid' ? gridHTML(cards) : treeHTML(cards);
    if (html === lastBody) return;
    const focus = document.activeElement && body.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    const top = body.scrollTop;
    body.innerHTML = lastBody = html;
    body.scrollTop = top;
    if (focus) { const f = body.querySelector(focus); if (f) f.focus({ preventScroll: true }); }
  }

  const focusKey = n => {
    const x = n.closest('[data-path], [data-sec]');
    if (!x) return null;
    const cls = x.classList.contains('ov-card') ? '.ov-card' : x.classList.contains('ov-row') ? '.ov-row' : '.ov-shead';
    return x.dataset.path != null ? `${cls}[data-path="${CSS.escape(x.dataset.path)}"]` : `${cls}[data-sec="${CSS.escape(x.dataset.sec)}"]`;
  };

  function renderHead(cards) {
    for (const b of head.querySelectorAll('[data-v]')) { const on = b.dataset.v === view; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
    let html;
    if (view === 'grid') {
      const n = U.tally(cards, text);
      html = '<div class="ov-chips">' + U.FILTERS.map(f => `<button class="ov-chip${f.id === filter ? ' on' : ''}" data-filter="${f.id}"${f.id === 'you' && n.you ? ' data-hot' : ''}>${esc(f.name)}<span>${n[f.id]}</span></button>`).join('') + '</div>';
    } else {
      html = `<button class="ov-tool" data-act="new-group" title="A new, empty group; drag workspaces into it">${ICON_PLUS}<span>New Group</span></button>`
        + '<button class="ov-tool" data-act="expand" title="Unfold every group">Expand All</button>'
        + '<button class="ov-tool" data-act="collapse" title="Fold every group">Collapse All</button>';
    }
    if (html !== lastHead) tools.innerHTML = lastHead = html;
  }

  const dot = st => (st ? `<span class="ws-dot ${st}"></span>` : '<span class="ws-dot none"></span>');
  const ASK_FROM = { session: 'The title of its Claude conversation', prompt: 'Its last prompt', ticket: 'Its ticket\'s title', task: 'Its task (TASK.md)', ask: 'What the space holds' };

  function cardHTML(c) {
    const ask = c.ask ? `<div class="ov-ask${c.askFrom === 'prompt' ? ' prompt' : ''}" title="${esc(ASK_FROM[c.askFrom] || '')}">${esc(c.ask)}</div>` : '<div class="ov-ask none">Nothing asked yet</div>';
    const words = c.state === 'pending' && !c.sessions ? 'Being created' : c.words;
    const status = `<div class="ov-status"><span class="ov-words" data-st="${c.status}">${esc(words)}</span>${c.detail ? `<span class="ov-detail">${esc(c.detail)}</span>` : ''}${c.laneName ? `<span class="ov-lane" data-lane="${esc(c.lane)}">${esc(c.laneName)}</span>` : ''}</div>`;
    const next = c.next ? `<div class="ov-next" title="${esc(c.next)}"><b>Next</b> ${esc(c.next)}</div>` : '';
    const prs = c.prs.n ? `<span class="ov-meta${c.prs.failing ? ' bad' : ''}" title="${plural(c.prs.n, 'pull request')}${c.prs.merged ? `, ${c.prs.merged} merged` : ''}${c.prs.failing ? `, ${c.prs.failing} failing CI` : ''}">${ICON_PR}${c.prs.n}</span>` : '';
    const changed = c.changed ? `<span class="ov-meta" title="${plural(c.changed, 'changed file')}">${ICON_FILE}${c.changed.toLocaleString()}</span>` : '';
    const group = c.group ? `<span class="ov-group" data-gc="${c.group.color}" title="Group ${esc(c.group.name)}"><i></i>${esc(c.group.name)}</span>` : '';
    return `<div class="ov-card${c.state === 'pending' ? ' pending' : ''}" data-path="${esc(c.path)}" data-st="${c.status}" tabindex="0" title="${esc(tilde(c.path))}">`
      + `<div class="ov-top">${dot(c.status)}<span class="ov-key">${esc(c.name)}</span><span class="ov-kind" data-kind="${c.kind}">${esc(U.KINDS[c.kind])}</span>${c.tab ? '<span class="ov-tab" title="Open in a tab">tab</span>' : ''}</div>`
      + ask + status + next
      + `<div class="ov-foot">${group}<span class="ov-spacer"></span>${prs}${changed}${c.ago ? `<span class="ov-ago" title="Last activity">${esc(c.ago)}</span>` : ''}</div>`
      + '</div>';
  }

  function gridHTML(cards) {
    if (!cards.length) return emptyHTML('No workspaces yet', 'Open one, or start a ticket session, from the + at the end of the strip.');
    const shown = U.sort(cards).filter(c => U.match(c, text, filter));
    if (!shown.length) return emptyHTML('No workspace matches', 'Clear the filter, or pick All.');
    return `<div class="ov-grid">${shown.map(cardHTML).join('')}</div>`;
  }

  function rowHTML(c) {
    const words = c.state === 'pending' && !c.sessions ? 'Being created' : c.words;
    return `<div class="ov-row${c.state === 'pending' ? ' pending' : ''}" data-path="${esc(c.path)}" draggable="true" tabindex="-1" role="treeitem" title="${esc(tilde(c.path))}">`
      + `${dot(c.status)}<span class="ov-key">${esc(c.name)}</span>`
      + `<span class="ov-ask${c.ask ? '' : ' none'}">${esc(c.ask || 'Nothing asked yet')}</span>`
      + (c.laneName ? `<span class="ov-lane" data-lane="${esc(c.lane)}">${esc(c.laneName)}</span>` : '<span></span>')
      + `<span class="ov-words" data-st="${c.status}">${esc(words)}</span>`
      + `<span class="ov-ago">${esc(c.ago)}</span>`
      + (c.tab ? '<span class="ov-tab" title="Open in a tab">tab</span>' : '<span></span>')
      + '</div>';
  }

  function treeHTML(cards) {
    const groups = CB.ws.groups.list();
    const secs = U.sections(cards, groups, shut, text);
    if (!secs.length) return text ? emptyHTML('No workspace matches', 'Clear the filter.') : emptyHTML('No workspaces yet', 'Open one, or start a ticket session, from the + at the end of the strip.');
    const intro = !groups.length && !text ? '<div class="ov-hint">Group workspaces to fold them away together, here and in the strip: <b>New Group</b>, then drag workspaces onto it, or right-click a tab or card → Add to Group.</div>' : '';
    return intro + '<div class="ov-tree" role="tree">' + secs.map(s => {
      const g = !!s.group;
      const sum = s.summary.map(x => `<span class="ov-sum" data-st="${x.tone}">${esc(x.text)}</span>`).join('');
      const headHTML = `<div class="ov-shead${s.shut ? ' shut' : ''}" data-sec="${esc(s.id)}" tabindex="-1" role="treeitem" aria-expanded="${!s.shut}"${g ? ` draggable="true" data-gc="${s.color}"` : ''}>`
        + `<span class="ov-caret">${ICON_CARET}</span>${g ? '<span class="ov-swatch"></span>' : ''}<span class="ov-sname">${esc(s.name)}</span>`
        + `<span class="ov-scount">${s.cards.length === s.all ? s.all : `${s.cards.length} of ${s.all}`}</span>${sum}<span class="ov-spacer"></span>`
        + (g ? `<button class="ov-smore" data-act="group-menu" title="Rename, recolour, open or close its tabs, delete">${ICON_MORE}</button>` : '')
        + '</div>';
      const rows = s.shut ? '' : s.cards.length ? s.cards.map(rowHTML).join('') : `<div class="ov-erow">${g ? 'Drag workspaces here' : 'Every workspace is in a group'}</div>`;
      return `<div class="ov-sec${g ? '' : ' loose'}" data-sec="${esc(s.id)}"${g ? ` data-gc="${s.color}"` : ''}>${headHTML}<div class="ov-rows" role="group">${rows}</div></div>`;
    }).join('') + '</div>';
  }

  const emptyHTML = (title, sub) => `<div class="ov-empty"><div>${esc(title)}</div><div class="ov-empty-sub">${esc(sub)}</div></div>`;

  // ---- acting

  const saveShut = () => store.set(STORE_SHUT, [...shut]);
  function fold(id, on) {
    if (on) shut.add(id); else shut.delete(id);
    saveShut(); render();
  }

  function openPath(path) {
    if (CB.ws && path) CB.ws.open(path);
  }

  // cardMenu is a workspace's right-click menu, on its card or row.
  function cardMenu(node) {
    const path = node.dataset.path, card = U.cards(ctx()).find(c => c.path === path);
    if (!card) return;
    const items = [{ html: '<span class="mcheck"></span><span>Open</span>', title: card.tab ? 'Show its tab' : 'Open it in a tab', action: () => openPath(path) }, 'sep'];
    items.push(...CB.ws.groups.menuItems([path], node));
    if (card.tab) items.push('sep', { html: '<span class="mcheck"></span><span>Close Tab</span>', title: 'Its sessions keep running', action: () => CB.ws.close(path) });
    showMenu(node, items);
  }

  // groupMenu is a group's menu, from its ⋯ or a right-click on its head.
  function groupMenu(id, anchor) {
    const g = CB.ws.groups.list().find(x => x.id === id);
    if (!g) return;
    showMenu(anchor, [
      { html: '<span class="mcheck"></span><span>Rename…</span>', action: () => { CB.ws.groups.edit(id); } },
      { html: `<span class="mcheck"></span><span>Colour</span><span class="msub">▸</span>`, action: () => { CB.ws.groups.colourMenu(id, anchor); return true; } },
      'sep',
      { html: '<span class="mcheck"></span><span>Open All as Tabs</span>', action: () => CB.ws.groups.openAll(id) },
      { html: '<span class="mcheck"></span><span>Close Group\'s Tabs</span>', title: 'Their sessions keep running', action: () => CB.ws.groups.closeTabs(id) },
      'sep',
      { html: '<span class="mcheck"></span><span>Delete Group</span>', title: 'Its workspaces stay, ungrouped', action: () => CB.ws.groups.remove(id) },
    ]);
  }

  head.addEventListener('click', e => {
    const v = e.target.closest('[data-v]');
    if (v) { if (v.dataset.v !== view) CB.ws.showOverview(v.dataset.v); return; }
    const f = e.target.closest('[data-filter]');
    if (f) { filter = f.dataset.filter; render(); return; }
    const a = e.target.closest('[data-act]');
    if (!a) return;
    if (a.dataset.act === 'new-group') CB.ws.groups.edit(null, []).then(id => { if (id) { shut.delete(id); saveShut(); render(); } });
    else if (a.dataset.act === 'expand') { shut.clear(); saveShut(); render(); }
    else if (a.dataset.act === 'collapse') { shut = new Set(['', ...CB.ws.groups.list().map(g => g.id)]); saveShut(); render(); }
  });

  input.addEventListener('input', () => { text = input.value; render(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape' && input.value) { e.preventDefault(); e.stopPropagation(); input.value = ''; text = ''; render(); }
    else if (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.isComposing)) {
      const first = body.querySelector('.ov-card, .ov-row, .ov-shead');
      if (!first) return;
      e.preventDefault();
      if (e.key === 'Enter' && first.dataset.path) openPath(first.dataset.path); else first.focus();
    }
  });

  body.addEventListener('click', e => {
    const more = e.target.closest('[data-act="group-menu"]');
    if (more) { groupMenu(more.closest('[data-sec]').dataset.sec, more); return; }
    const sh = e.target.closest('.ov-shead');
    if (sh) { fold(sh.dataset.sec, !sh.classList.contains('shut')); return; }
    const c = e.target.closest('.ov-card, .ov-row');
    if (c) openPath(c.dataset.path);
  });
  body.addEventListener('dblclick', e => {
    const name = e.target.closest('.ov-sname'), sh = name && name.closest('.ov-shead');
    if (sh && sh.dataset.sec) { e.preventDefault(); CB.ws.groups.edit(sh.dataset.sec); }
  });
  body.addEventListener('contextmenu', e => {
    const c = e.target.closest('.ov-card, .ov-row');
    if (c) { e.preventDefault(); cardMenu(c); return; }
    const sh = e.target.closest('.ov-shead');
    if (sh && sh.dataset.sec) { e.preventDefault(); groupMenu(sh.dataset.sec, sh); }
  });

  // The keyboard: / to the filter; in the Tree, Up and Down step through the heads and rows, Left
  // folds (or goes to the head), Right unfolds, Enter opens or folds; in the Grid, the arrows step
  // through the cards and Enter opens one.
  el.addEventListener('keydown', e => {
    if (document.querySelector('.modal')) return;
    if (e.key === '/' && e.target !== input) { e.preventDefault(); input.focus(); input.select(); return; }
    const at = e.target.closest && e.target.closest('.ov-card, .ov-row, .ov-shead');
    if (!at || !body.contains(at)) return;
    const items = [...body.querySelectorAll('.ov-card, .ov-row, .ov-shead')];
    const i = items.indexOf(at);
    const go = j => { const n = items[Math.max(0, Math.min(items.length - 1, j))]; if (n) { n.focus(); n.scrollIntoView({ block: 'nearest' }); } };
    if (e.key === 'Enter') { e.preventDefault(); if (at.dataset.path) openPath(at.dataset.path); else fold(at.dataset.sec, !at.classList.contains('shut')); return; }
    if (at.classList.contains('ov-card')) {
      const cols = Math.max(1, getComputedStyle(at.parentElement).gridTemplateColumns.split(' ').length);
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
      if (step) { e.preventDefault(); if (e.key === 'ArrowUp' && i - cols < 0) input.focus(); else go(i + step); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (i === 0) input.focus(); else go(i - 1); }
    else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (at.classList.contains('ov-shead')) { if (!at.classList.contains('shut')) fold(at.dataset.sec, true); }
      else { const h = at.closest('.ov-sec').querySelector('.ov-shead'); if (h) h.focus(); }
    } else if (e.key === 'ArrowRight' && at.classList.contains('ov-shead') && at.classList.contains('shut')) { e.preventDefault(); fold(at.dataset.sec, false); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); if (at.dataset.path) cardMenu(at); else if (at.dataset.sec) groupMenu(at.dataset.sec, at); }
  });

  // ---- dragging in the Tree: a workspace onto a group (its head or a row, which it goes before) or
  // Ungrouped; a group's head onto another's, which it goes before.

  const clearDrop = () => { for (const n of body.querySelectorAll('.drop, .drop-before')) n.classList.remove('drop', 'drop-before'); };

  body.addEventListener('dragstart', e => {
    const row = e.target.closest('.ov-row'), sh = e.target.closest('.ov-shead[draggable]');
    if (row) dragging = { path: row.dataset.path };
    else if (sh) dragging = { group: sh.dataset.sec };
    else return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragging.path || dragging.group);
    (row || sh).classList.add('dragging');
  });
  body.addEventListener('dragover', e => {
    if (!dragging) return;
    const sec = e.target.closest('.ov-sec');
    if (!sec) return;
    if (dragging.group && !sec.dataset.sec) return; // groups go before groups; Ungrouped stays last
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearDrop();
    const row = dragging.path && e.target.closest('.ov-row');
    if (row && row.dataset.path !== dragging.path && sec.dataset.sec) row.classList.add('drop-before');
    else sec.classList.add('drop');
  });
  body.addEventListener('dragleave', e => { if (!body.contains(e.relatedTarget)) clearDrop(); });
  body.addEventListener('drop', e => {
    const d = dragging, sec = e.target.closest('.ov-sec');
    clearDrop();
    if (!d || !sec) return;
    e.preventDefault();
    const id = sec.dataset.sec;
    if (d.group) {
      const ids = CB.ws.groups.list().map(g => g.id).filter(x => x !== d.group);
      const at = ids.indexOf(id);
      if (id !== d.group) CB.ws.groups.move(d.group, at < 0 ? ids.length : at);
    } else if (!id) CB.ws.groups.unassign([d.path]);
    else {
      const row = e.target.closest('.ov-row');
      CB.ws.groups.assign(id, [d.path], row && row.dataset.path !== d.path ? row.dataset.path : null);
      if (shut.has(id)) fold(id, false);
    }
  });
  body.addEventListener('dragend', () => { dragging = null; clearDrop(); lastBody = ''; render(); });

  // ---- show, hide

  function tick() {
    clearTimeout(tickTimer);
    if (!view || document.hidden) return;
    tickTimer = setTimeout(() => { render(); tick(); }, TICK);
  }

  function show(v) {
    const was = view;
    view = v === 'tree' ? 'tree' : 'grid';
    el.classList.remove('hidden');
    $('#app').classList.add('ov-on');
    for (const n of [$('#topbar'), $('#main')]) if (n) n.inert = true;
    if (was !== view) { lastBody = ''; lastHead = ''; body.scrollTop = 0; }
    render(); tick();
    if (!el.contains(document.activeElement) && !document.querySelector('.modal')) el.focus({ preventScroll: true });
  }

  function hide() {
    if (!view) return;
    view = null;
    clearTimeout(tickTimer);
    el.classList.add('hidden');
    $('#app').classList.remove('ov-on');
    for (const n of [$('#topbar'), $('#main')]) if (n) n.inert = false;
    if (el.contains(document.activeElement)) document.activeElement.blur();
  }

  for (const ev of ['dashboard', 'projects', 'ws-groups', 'askspaces', 'changes']) CB.on(ev, () => { if (view) render(); });
  document.addEventListener('visibilitychange', () => { if (view && !document.hidden) { render(); tick(); } });

  CB.overview = {
    show, hide,
    // view is the overview shown: 'grid', 'tree', or null while hidden
    view: () => view,
  };
})();
