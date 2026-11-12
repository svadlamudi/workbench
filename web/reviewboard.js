'use strict';
// reviewboard.js: the Board's Review mode, in the board's host (#dashReviewBoard,
// CB.dash.reviewBoardHost()): the pull requests you review in lanes, To review, Reviewing, Re-review,
// Waiting on author, Approved and Merged (the last 14 days), a card per ticket (a PR of no ticket its
// own), as reviewboardutil.boardOf sorts them. It reads the list the Reviews view reads, one read
// serving both (CB.reviewsView: state(), sync(), watch(), cb:reviews-list), and the review and PR
// spaces of GET /api/askspaces, as it shows and with every read of the list, 30 s apart at most.
// Over the lanes a bar says when the list was fetched, with Refresh (?fresh=1). A card shows its key
// and summary, team, authors, the age of its oldest PR, and a row per PR (repo#n to GitHub, its size,
// CI, where your review stands, draft; a merged one when it merged); Open review workspace makes its
// ticket's review space as the Reviews list does (a lone PR its PR space), Open shows the space that
// holds it, Run reviewer starts the reviewer in a review space (CB.askSpace.runReviewer); its menu (⋯,
// the context menu, Shift+F10) opens each PR on GitHub, copies the links, and Remove from review
// board untracks it, or dismisses it as the Reviews list's Dismiss does where it shows by its section.
// The lanes fold as the implementation Board's do, kept in the store (reviewboard.folds). Its cards
// wear the Board's classes (.lane, .bcard); their ids (rb:…) are none the Board acts on, and their
// keys stay here. CB.reviewBoard is the API: refresh(), marks().

(() => {
  const u = reviewboardutil, ru = reviewsutil;
  const FOLDS = 'reviewboard.folds';
  const SPACES_EVERY = 30000; // ms between reads of GET /api/askspaces, but for one asked for at once
  const svg = (body, size = 12) => `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    refresh: svg('<path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v3h-3"/>', 14),
    fold: svg('<path d="M9.5 4L5.5 8l4 4M13 4v8"/>'),
    more: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.5" cy="8" r="1.2" fill="currentColor"/></svg>',
    space: svg('<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M6 3v10"/>'),
    run: svg('<path d="M5 3.5v9l7-4.5z"/>'),
  };
  const h = v => esc(String(v ?? ''));
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;

  const st = {
    host: null, page: null, parts: null,
    marks: [],           // the ask spaces as GET /api/askspaces listed them last
    marksAt: 0, marksBusy: null,
    folds: store.get(FOLDS, {}) || {},
    lanes: [],           // the lanes drawn last
    busy: new Map(),     // card id → what of it is on its way: 'open' or 'run'
    unwatch: null,
  };

  const hostEl = () => (CB.dash && typeof CB.dash.reviewBoardHost === 'function' ? CB.dash.reviewBoardHost() : null);
  const reviewing = () => !!(CB.dash && typeof CB.dash.view === 'function' && CB.dash.view() === 'board' && typeof CB.dash.boardMode === 'function' && CB.dash.boardMode() === u.REVIEW);
  const dashShown = () => !!(CB.dash && CB.dash.visible && CB.dash.visible());
  const shown = () => !!st.host && st.host.isConnected && st.host.contains(st.page) && reviewing() && dashShown();
  const source = () => (CB.reviewsView && typeof CB.reviewsView.state === 'function' ? CB.reviewsView : null);
  const listState = () => (source() ? source().state() : { answer: null, error: 'the Reviews view is not loaded', loading: false, tracked: {}, kept: {} });

  // request sends a change as JSON: {ok, status, json, text}, json null for a plain message.
  async function request(path, body) {
    try {
      const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 401) { location.href = '/login.html' + location.hash; return { ok: false, status: 401, json: null, text: 'unauthorized' }; }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a plain message */ }
      return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
    } catch (err) {
      return { ok: false, status: 0, json: null, text: err.message };
    }
  }

  // ---- the spaces

  // readSpaces reads the ask spaces (GET /api/askspaces) when the last read is SPACES_EVERY old, or
  // at once with now, one read at a time; the board draws again once they changed. Without the
  // terminals the route is not there, and no space holds anything.
  function readSpaces(now = false) {
    if (st.marksBusy || (!now && Date.now() - st.marksAt < SPACES_EVERY)) return st.marksBusy;
    st.marksBusy = (async () => {
      try {
        const res = await fetch('/api/askspaces');
        const next = res.ok ? await res.json() : [];
        const marks = Array.isArray(next) ? next : [];
        if (JSON.stringify(marks) !== JSON.stringify(st.marks)) { st.marks = marks; render(); }
      } catch { /* the next read tries again */ }
      st.marksAt = Date.now();
      st.marksBusy = null;
    })();
    return st.marksBusy;
  }

  const markOf = path => st.marks.find(m => m && m.path === path) || null;

  // ---- mounting

  // build makes the page once: the bar (the notes, when the list was fetched, Refresh) over the lanes.
  function build() {
    const page = document.createElement('div');
    page.className = 'rb-page';
    page.innerHTML = '<div class="rb-bar"><span class="rb-notes"></span><span class="spacer"></span><span class="rb-when"></span>' +
      '<button type="button" class="tbtn rb-refresh" data-rb="refresh" title="Fetch the pull requests from GitHub again, the merged ones you reviewed too"></button></div>' +
      '<div class="rb-lanes" role="list" aria-label="Review board"></div>';
    st.parts = Object.fromEntries(['bar', 'notes', 'when', 'refresh', 'lanes'].map(n => [n, page.querySelector('.rb-' + n)]));
    page.addEventListener('click', onClick);
    page.addEventListener('contextmenu', onContextMenu);
    page.addEventListener('keydown', onKey);
    return page;
  }

  // mount puts the page into the board's host, again when the board made a new one.
  function mount() {
    const el = hostEl();
    if (!el) return false;
    if (!st.page) st.page = build();
    if (el !== st.host) { st.host = el; el.replaceChildren(st.page); } else if (!el.contains(st.page)) el.replaceChildren(st.page);
    return true;
  }

  // sync draws the board as it shows, the list kept current while it does (CB.reviewsView.watch)
  // and read when it is a minute old, the spaces read again.
  function sync() {
    if (!mount() || !shown()) return;
    const src = source();
    if (src && !st.unwatch) st.unwatch = src.watch(shown);
    render();
    if (src) src.sync();
    readSpaces();
  }

  // ---- rendering

  function render() {
    if (!st.page || !shown()) return;
    const s = listState(), a = s.answer;
    renderBar(s);
    const box = st.parts.lanes;
    if (!a) {
      patch(box, s.error ? `<div class="rb-empty">Cannot load the reviews: ${h(s.error)} <button type="button" class="tbtn" data-rb="retry">Try again</button></div>`
        : '<div class="rb-empty"><span class="spin"></span>Fetching the pull requests you review…</div>');
      return;
    }
    if (ru.fetching(a)) { patch(box, '<div class="rb-empty"><span class="spin"></span>Fetching the pull requests from GitHub…</div>'); return; }
    st.lanes = u.boardOf(a, { marks: st.marks, tracked: s.tracked, kept: s.kept, folds: st.folds });
    const spot = focusSpot(box), now = Date.now();
    box.style.gridTemplateColumns = st.lanes.map(l => (l.folded ? 'var(--strip-w)' : 'minmax(var(--lane-min), 1fr)')).join(' ');
    patch(box, st.lanes.map(l => laneHTML(l, a, now)).join(''));
    if (spot) refocus(box, spot);
  }

  function renderBar(s) {
    const a = s.answer, notes = [];
    if (s.error && a) notes.push({ tone: 'bad', text: `Cannot update the reviews: ${s.error}` });
    if (a && a.error) notes.push({ tone: 'bad', text: `The last fetch failed: ${a.error}` });
    if (a && a.more) notes.push({ tone: 'warn', text: 'The orgs have more open pull requests than were fetched; the oldest are left out.' });
    patch(st.parts.notes, notes.map(n => `<span class="rb-note" data-tone="${n.tone}" title="${h(n.text)}">${h(n.text)}</span>`).join(''));
    st.parts.when.textContent = a ? ru.fetchedText(a.fetched) : '';
    st.parts.when.title = a && a.fetched ? new Date(a.fetched).toLocaleString() : '';
    const busy = (s.loading && s.fresh) || !!(a && a.refreshing);
    st.parts.refresh.disabled = busy;
    const html = busy ? '<span class="spin"></span><span class="bd-label">Fetching…</span>' : `${ICON.refresh}<span class="bd-label">Refresh</span>`;
    if (st.parts.refresh._html !== html) { st.parts.refresh._html = html; st.parts.refresh.innerHTML = html; }
  }

  // patch sets an element's markup when it changed.
  function patch(el, html) {
    if (el._html === html) return;
    el._html = html;
    el.innerHTML = html;
  }

  // focusSpot records the control that has the keyboard in the lanes, as a selector its successor
  // matches once they are drawn anew: the same control of the same card, else the card.
  function focusSpot(box) {
    const n = document.activeElement;
    if (!n || !box.contains(n)) return null;
    const card = n.closest('.rb-card');
    const own = ['rb', 'lane', 'url'].filter(k => n.dataset[k]).map(k => `[data-${k}="${CSS.escape(n.dataset[k])}"]`).join('');
    return { card: card ? `.rb-card[data-id="${CSS.escape(card.dataset.id)}"]` : '', own: n === card ? '' : own };
  }

  function refocus(box, spot) {
    if (box.contains(document.activeElement)) return;
    const card = spot.card ? box.querySelector(spot.card) : null;
    const n = (spot.own && (card || box).querySelector(spot.own)) || card;
    if (n) n.focus({ preventScroll: true });
  }

  // laneHTML is a lane: as the Board's, a strip while folded (its mark, name and count, a button
  // that unfolds it), else its head (mark, name, count, Collapse) over its cards or its hint.
  function laneHTML(l, a, now) {
    const body = l.cards.length ? l.cards.map(c => cardHTML(c, a, now)).join('') : `<div class="lane-empty">${h(l.hint)}</div>`;
    return `<section class="lane rb-lane${l.folded ? ' folded' : ''}" data-lane="${l.id}" role="listitem" aria-label="${h(`${l.name}, ${plural(l.count, 'card')}`)}">` +
      `<button type="button" class="lane-strip" data-rb="unfold" data-lane="${l.id}" title="Show ${h(l.name)}"><span class="ls-pin"><span class="lane-mark"></span>` +
      `<span class="ls-name">${h(l.name)}</span><span class="ls-count">${l.count}</span></span></button>` +
      `<div class="lane-head"><span class="lane-mark"></span><span class="lane-name">${h(l.name)}</span><span class="lane-count">${l.count}</span><span class="spacer"></span>` +
      `<button type="button" class="lane-fold" data-rb="fold" data-lane="${l.id}" title="Collapse ${h(l.name)}" aria-label="Collapse ${h(l.name)}">${ICON.fold}</button></div>` +
      `<div class="lane-body">${l.folded ? '' : body}</div></section>`;
  }

  // cardHTML is a card: its summary (a lone PR's title), its team and authors, a row per PR, then its
  // key (repo#n) with its oldest PR's age, or when it merged, and its actions.
  function cardHTML(c, a, now) {
    const title = c.summary || c.name, busy = st.busy.get(c.id) || '';
    const meta = [c.team && (c.team.name || c.team.id), c.authors.join(', ')].filter(Boolean).join(' · ');
    const when = c.lane === 'merged' ? `<span class="rb-age" title="${h(new Date(c.merged).toLocaleString())}">${h(u.mergedText(c.merged, now))}</span>`
      : `<span class="rb-age" data-tone="${ru.ageTone(c.created, now)}" title="${h(`Its oldest PR opened ${new Date(c.created).toLocaleString()}`)}">${h(ru.ageText(c.created, now))}</span>`;
    const open = c.space
      ? `<button type="button" class="tbtn sm rb-act" data-rb="open" title="${h(u.spaceTip(c, a))}">${ICON.space}<span class="bd-label">Open</span></button>`
      : `<button type="button" class="tbtn sm rb-act" data-rb="open" title="${h(u.spaceTip(c, a))}"${busy === 'open' ? ' disabled' : ''}>` +
        `${busy === 'open' ? '<span class="spin"></span><span class="bd-label">Opening…</span>' : `${ICON.space}<span class="bd-label">Open review workspace</span>`}</button>`;
    const run = c.review ? `<button type="button" class="tbtn sm rb-act" data-rb="run" title="${h(`Claude reviews the PRs in a terminal at the space's root (${wbprofile.opLabel('reviewPrs')})`)}"${busy === 'run' ? ' disabled' : ''}>` +
      `${busy === 'run' ? '<span class="spin"></span>' : ICON.run}<span class="bd-label">Run reviewer</span></button>` : '';
    return `<article class="bcard rb-card" data-id="rb:${h(c.id)}" data-lane="${c.lane}" tabindex="0" aria-label="${h(`${c.name}: ${title}`)}">` +
      `<button type="button" class="bc-more" data-rb="menu" title="Open on GitHub, copy the links, remove from the review board" aria-label="${h(`${c.name}'s menu`)}">${ICON.more}</button>` +
      `<div class="bc-title" title="${h(title)}">${h(title)}</div>${meta ? `<div class="bc-meta" title="${h(meta)}">${h(meta)}</div>` : ''}` +
      `<ul class="rb-prs">${c.prs.map(pr => prHTML(pr, now)).join('')}</ul>` +
      `<div class="bc-foot"><span class="bc-id"><span class="bc-key" title="${h(c.key ? `${c.key}: ${c.summary}` : c.name)}">${h(c.name)}</span>${when}</span>` +
      `<span class="bc-marks">${run}${open}</span></div></article>`;
  }

  // prHTML is a PR's row: repo#n to GitHub, draft, its size, its checks, where your review stands, or
  // when it merged.
  function prHTML(pr, now) {
    const ci = ru.ciOf(pr), chip = pr.state === 'merged' ? null : ru.reviewChip(pr, now), ref = `${ru.shortRepo(pr.repo)}#${pr.number}`;
    return `<li class="rb-pr" data-state="${pr.state}"><a class="rb-ref" href="${h(pr.url)}" target="_blank" rel="noopener" data-url="${h(pr.url)}" title="${h(`${pr.repo}#${pr.number}: ${pr.title}`)}">${h(ref)}</a>` +
      (pr.draft ? '<span class="rv-label rv-draftmark">draft</span>' : '') +
      `<span class="rb-size" title="${h(`${pr.files || 0} files, ${pr.additions || 0} lines added, ${pr.deletions || 0} deleted`)}"><span class="rv-add">+${+pr.additions || 0}</span><span class="rv-del">-${+pr.deletions || 0}</span></span>` +
      (pr.state === 'merged' ? `<span class="rb-merged" title="${h(new Date(pr.merged || pr.updated).toLocaleString())}">${h(u.mergedText(pr.merged || pr.updated, now))}</span>`
        : `<span class="rv-ci" data-tone="${ci.tone}" title="${h(ci.text)}" role="img" aria-label="${h(ci.text)}"></span>` +
          (chip ? `<span class="dash-chip${chip.tone ? ' ' + chip.tone : ''}" title="${h(chip.tip)}">${h(chip.text)}</span>` : '')) + '</li>';
  }

  // ---- actions

  const cardOf = node => {
    const n = node && node.closest('.rb-card'), id = n ? n.dataset.id.slice(3) : '';
    for (const l of st.lanes) { const c = l.cards.find(x => x.id === id); if (c) return c; }
    return null;
  };

  // foldLane folds a lane to a strip or unfolds it, as the store keeps it.
  function foldLane(id, folded) {
    st.folds = { ...st.folds };
    if (folded) st.folds[id] = true; else delete st.folds[id];
    store.set(FOLDS, st.folds);
    render();
    const n = st.parts.lanes.querySelector(folded ? `.lane-strip[data-lane="${id}"]` : `.lane-fold[data-lane="${id}"]`);
    if (n) n.focus({ preventScroll: true });
  }

  const ACTIONS = {
    refresh: () => refresh(),
    retry: () => { if (source()) source().read(); },
    fold: b => foldLane(b.dataset.lane, true),
    unfold: b => foldLane(b.dataset.lane, false),
    open: b => { const c = cardOf(b); if (c) openCard(c); },
    run: b => { const c = cardOf(b); if (c) runReviewer(c); },
    menu: b => { const c = cardOf(b); if (c) cardMenu(c, b); },
  };

  // onClick runs a control's action. A click elsewhere on a card does nothing: the Board's own
  // handler sees its rb: id and leaves it be.
  function onClick(e) {
    const b = e.target.closest('[data-rb]');
    if (!b || !st.page.contains(b) || b.disabled) return;
    const act = ACTIONS[b.dataset.rb];
    if (act) { e.preventDefault(); act(b); }
  }

  // onContextMenu opens a card's menu at the pointer, in place of the Board's card menu.
  function onContextMenu(e) {
    const c = cardOf(e.target);
    if (!c || e.target.closest('a')) return;
    e.preventDefault();
    e.stopPropagation();
    cardMenu(c, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 });
  }

  // onKey: Enter on a card opens its space (Open, else Open review workspace), the context menu key
  // and Shift+F10 its menu; the Board's handler, which would act on its own cards, never sees them.
  function onKey(e) {
    const card = e.target.classList && e.target.classList.contains('rb-card') ? e.target : null;
    if (!card || e.altKey || e.ctrlKey || e.metaKey) return;
    const c = cardOf(card);
    if (!c) return;
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); openCard(c); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); e.stopPropagation(); cardMenu(c, card.querySelector('.bc-more')); }
  }

  // cardMenu is a card's menu: its space's Open or Open review workspace and Run reviewer, each PR on
  // GitHub, Copy links, and Remove from review board.
  function cardMenu(c, anchor) {
    if (!CB.menu || typeof CB.menu.openAt !== 'function') return;
    const gh = pr => () => { window.open(pr.url, '_blank', 'noopener'); };
    const ref = pr => `${ru.shortRepo(pr.repo)}#${pr.number}`;
    CB.menu.openAt(anchor, [
      { label: c.space ? 'Open' : 'Open Review Workspace', action: () => openCard(c) },
      { label: 'Run Reviewer', hidden: !c.review, action: () => runReviewer(c) },
      '-',
      c.prs.length === 1 ? { label: `Open ${ref(c.prs[0])} on GitHub`, action: gh(c.prs[0]) }
        : { label: 'Open on GitHub', items: c.prs.map(pr => ({ label: ref(pr), action: gh(pr) })) },
      { label: c.prs.length === 1 ? 'Copy Link' : 'Copy Links', action: () => copyLinks(c) },
      '-',
      { label: 'Remove from Review Board', action: () => remove(c) },
    ], { select: anchor instanceof Element ? 'first' : undefined });
  }

  // copyLinks copies a card's PRs' links, a line each.
  function copyLinks(c) {
    const text = u.linksText(c), what = c.prs.length === 1 ? 'the PR\'s link' : `the links of ${c.prs.length} PRs`;
    if (CB.actions && typeof CB.actions.copyText === 'function') { CB.actions.copyText(text, what); return; }
    navigator.clipboard.writeText(text).then(() => toast('Copied ' + what), () => toast(text, 8000));
  }

  // remove takes a card off the board: its PRs untracked, and those its lanes would show anyway
  // dismissed until they change (reviewboardutil.removal), which the Reviews list keeps and hides too.
  function remove(c) {
    const src = source();
    if (!src) return;
    const s = src.state();
    src.keep(u.removal(c, s.tracked, s.kept));
    render();
    toast(`Removed ${c.name} from the review board${c.prs.some(p => p.by !== 'tracked') ? ' until it changes' : ''}`);
  }

  // openCard shows the space holding a card's PRs, or makes it: Open review workspace posts its
  // ticket's review space with every PR of the ticket the list has (a lone PR its PR space), as the
  // Reviews list does, and shows it as Ask's start does (CB.askSpace.follow).
  async function openCard(c) {
    if (c.space) { showSpace(c.space.path); return; }
    if (st.busy.has(c.id)) return;
    if (!CB.askSpace || typeof CB.askSpace.follow !== 'function') { toast('Review spaces need the terminals, which are off here'); return; }
    st.busy.set(c.id, 'open');
    render();
    const r = await request('askspaces', u.openRequest(c, listState().answer));
    st.busy.delete(c.id);
    render();
    if (!r.ok || !r.json) {
      const why = r.status === 404 && !r.json ? 'review spaces need the terminals, which are off here' : (r.json && r.json.error) || r.text || 'no answer';
      toast(`Cannot open ${c.name}'s review space: ${why}`, 8000);
      return;
    }
    await CB.askSpace.follow(r.json);
    readSpaces(true);
  }

  // showSpace shows a space's tab, marked an ask space first when the workspace strip has not heard
  // of it yet, so that it opens in the agent layout.
  function showSpace(path) {
    const w = CB.ws;
    if (!w || typeof w.open !== 'function') { toast('Workspaces are not available here'); return; }
    const mark = markOf(path);
    if (mark && typeof w.markAsk === 'function' && !(typeof w.isAsk === 'function' && w.isAsk(path))) w.markAsk(path, mark);
    w.open(path);
  }

  // runReviewer starts the reviewer of the review space holding a card's PRs (CB.askSpace.runReviewer).
  async function runReviewer(c) {
    if (!c.review || st.busy.has(c.id)) return;
    if (!CB.askSpace || typeof CB.askSpace.runReviewer !== 'function') { toast('The reviewer needs the terminals, which are off here'); return; }
    const w = CB.ws, mark = markOf(c.review);
    if (w && mark && typeof w.markAsk === 'function' && !(typeof w.askSpace === 'function' && w.askSpace(c.review))) w.markAsk(c.review, mark);
    st.busy.set(c.id, 'run');
    render();
    try { await CB.askSpace.runReviewer(c.review); } finally { st.busy.delete(c.id); render(); }
  }

  // refresh fetches the list from GitHub anew (?fresh=1) and reads the spaces again.
  function refresh() {
    readSpaces(true);
    return source() ? source().read({ fresh: true }) : null;
  }

  CB.on('dash-view', () => sync());
  CB.on('dash', () => sync());
  // every read of the list draws the board, and reads the spaces again unless they are fresh
  CB.on('reviews-list', s => { render(); if (shown() && s && !s.loading) readSpaces(); });
  // a space made or removed elsewhere (askspace.js, the workspace strip)
  CB.on('askspaces', () => { if (shown()) readSpaces(true); });

  // refresh() fetches the list anew and reads the spaces; marks() is the ask spaces read last
  window.CB.reviewBoard = { refresh, marks: () => st.marks };
})();
