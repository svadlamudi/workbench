'use strict';
// queue.js: the Dashboard's Queue view of the dev env's lock, in the board's host (#dashQueue,
// CB.dash.queueHost()), named as the profile names the dev env: who holds the lock, why, since when
// and until when, whether its build is what runs on the dev env, how its session stands and since
// when (waiting on you, at its turn, working, idle, or gone, when Release is the way on), and for a
// lock handed over while its waiter's wait wasn't running, what became of the nudge that told its
// session; with Release…, whose confirm says what happens before POST /api/devenv/revoke takes the lock
// (it goes to the first waiter not passed over, the holder queues again where the confirm picks, and
// its session is told to stop using the dev env and to wait again, or, its session gone, the holder
// leaves the queue), and Park, a hold (CB.notify) saying the same before the revoke parks the holder; then
// the tickets waiting for the lock in turn, those whose wait isn't running or that were passed over
// said so, ↑/↓ (Alt+↑/↓ on a row, or a drag) moving one (POST /api/devenv/queue/move; one passed over
// is back in line), Park (P) holding it apart from the line (POST /api/devenv/queue/park) and Remove
// taking it out (POST /api/devenv/queue/remove, a hold), its wait ending, and after them those whose wait
// stopped polling; the Parked, apart from the line, each since when, with Resume (R), a hold
// before it rejoins the line at the back, Resume at the front (Shift+R; POST /api/devenv/queue/resume),
// both off, saying why, for one whose wait isn't running and whose ticket has no live Claude session,
// which the ticket tool keeps parked, and Remove; and the notices of the last minutes. A park, a resume
// and a revoke tell the ticket's sessions, and the message line says how that went, with the notice to
// copy for a session Workbench could not tell. It draws from the board's poll (cb:dashboard) and has the
// board poll again after each change; what a change did, or why it did nothing, shows in its message
// line, and in a toast for a change asked for while the view is not on screen. The board's flows run
// through their data-act names (a ticket's details, attaching a session), its own controls through
// data-q. Pure helpers live in dashutil.js. CB.queue is the API: Today's Release… runs this view's, and
// a Board card's Park in Queue and Resume in Queue this view's Park and Resume.

(() => {
  const VIEW = 'queue';
  const FLASH = 6000; // ms a row a reveal brought stays lit
  const svg = body => `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ICON = {
    up: svg('<path d="M8 12.5v-9M4 7.5l4-4 4 4"/>'),
    down: svg('<path d="M8 3.5v9M4 8.5l4 4 4-4"/>'),
    lock: svg('<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2"/>'),
    grip: svg('<path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" stroke-width="2.2"/>'),
    x: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
    pause: svg('<path d="M6 4.5v7M10 4.5v7" stroke-width="1.8"/>'),
  };
  const HOLDS = { active: 'active', pending: 'handed over, not taken up yet', expired: 'ran out' };
  const HOLDS_IDLE = 'handed over while its wait isn\'t running';
  const h = v => esc(String(v ?? ''));
  const list = v => (Array.isArray(v) ? v : []);
  const u = dashutil;
  const P = wbprofile;
  const PU = paneutil;
  // envName is the dev env's name, which every word of its lock says.
  const envName = () => (P.get().devEnv || {}).name || '';

  const st = {
    host: null, page: null, parts: null,
    busy: new Set(),   // the keys whose move, remove, park, resume or revoke is on its way
    asking: new Set(), // the keys whose Remove, Park or Resume is held (CB.notify), its row busy meanwhile
    msg: null,         // what the last change did: {tone, lines, copy}
    lit: null,         // the row a reveal lights up: {key, until}
    drag: null,        // the waiter being dragged: {key, pos}
    pointerDown: false, stale: false,
  };

  const dashData = () => (CB.dash && typeof CB.dash.data === 'function' ? CB.dash.data() : null);
  // ext is a host another view lends the page (the Environments tab), which it takes over from the board's.
  let ext = null;
  const hostEl = () => (ext && ext.isConnected ? ext : CB.dash && typeof CB.dash.queueHost === 'function' ? CB.dash.queueHost() : null);
  const viewIsQueue = () => !!(CB.dash && typeof CB.dash.view === 'function' && CB.dash.view() === VIEW);
  const shown = () => !!st.host && st.host.isConnected && st.host.contains(st.page) &&
    (st.host === ext ? !ext.closest('.hidden') : viewIsQueue() && !!(CB.dash && CB.dash.visible && CB.dash.visible()));

  // time is an age that keeps itself current, as the board's: updateTimes fills it in, wherever the page
  // is (the Environments tab hosts it outside the board), at each draw and each poll that changed nothing.
  const time = (t, fmt = 'rel', tip = '') => (t && !Number.isNaN(Date.parse(t)) ? `<span class="dash-time" data-t="${h(t)}" data-fmt="${fmt}"${tip ? ` data-time-tip="${h(tip)}"` : ''}></span>` : '');

  // request sends a change as JSON: {ok, status, json, text}, json null for a plain message.
  async function request(path, body) {
    const res = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a plain message */ }
    return { ok: res.ok, status: res.status, json, text: text.trim() || res.statusText };
  }
  const failed = err => ({ ok: false, status: 0, json: null, text: err.message });

  // updateTimes moves the page's ages along, by the board's own rule.
  const updateTimes = () => { if (st.page && CB.dash && typeof CB.dash.updateTimes === 'function') CB.dash.updateTimes(st.page); };

  // ---- mounting

  const div = (cls, html = '') => { const n = document.createElement('div'); n.className = cls; if (html) n.innerHTML = html; return n; };

  // build makes the page once: the message line, the line of a free lock nobody waits for, the
  // holder's card, the waiters' card, the parked ones' card and the notices' card, whose insides
  // render patches.
  function build() {
    const page = div('q-page');
    page.innerHTML = '<div class="q-wait hidden"></div><div class="q-msg hidden" role="status"></div><div class="q-free hidden" role="status"></div>' +
      `<section class="q-card" aria-labelledby="qHolderHead"><div class="q-head"><h2 id="qHolderHead">Holds the ${h(envName())} lock</h2></div><div class="q-holder"></div></section>` +
      '<section class="q-card" aria-labelledby="qWaitHead"><div class="q-head"><h2 id="qWaitHead">Waiting, in turn</h2><span class="q-count"></span><span class="spacer"></span>' +
      '<span class="q-hint">↑ ↓, Alt+↑/↓ or drag to reorder</span></div><ol class="q-list" aria-labelledby="qWaitHead"></ol><div class="q-stale"></div></section>' +
      '<section class="q-card q-parkcard hidden" aria-labelledby="qParkHead"><div class="q-head"><h2 id="qParkHead">Parked</h2><span class="q-count q-parkcount"></span><span class="spacer"></span>' +
      '<span class="q-hint">Apart from the line: no turn until resumed</span></div><ul class="q-parked" aria-labelledby="qParkHead"></ul></section>' +
      '<section class="q-card q-told hidden" aria-labelledby="qToldHead"><div class="q-head"><h2 id="qToldHead">Told the sessions</h2></div><ul class="q-notices"></ul></section>';
    st.parts = Object.fromEntries(['wait', 'msg', 'free', 'holder', 'count', 'hint', 'list', 'stale', 'parkcard', 'parkcount', 'parked', 'told', 'notices'].map(n => [n, page.querySelector('.q-' + n)]));
    page.addEventListener('click', onClick);
    page.addEventListener('keydown', onKey);
    page.addEventListener('dragstart', onDragStart);
    page.addEventListener('dragover', onDragOver);
    page.addEventListener('dragleave', e => { if (!page.contains(e.relatedTarget)) clearDrop(); });
    page.addEventListener('drop', onDrop);
    page.addEventListener('dragend', () => { st.drag = null; st.pointerDown = false; clearDrop(); render(); }); // with no mouseup after it
    page.addEventListener('mousedown', () => { st.pointerDown = true; });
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

  function sync() {
    if (mount() && shown()) render();
  }

  // ---- rendering

  // patchList makes a container's children the items ({id, html}, each root carrying data-id) in
  // order, keeping the elements whose markup is unchanged but for its times, so a poll never takes the
  // keyboard from a row's button. Once the rows are in their places, the keyboard goes back to the
  // control that had it, in the same row wherever that row went (a row redrawn, or moved, which
  // takes the keyboard from it), and a row gone gives it to the row now in its place.
  function patchList(box, items) {
    const rows = () => [...box.children].filter(c => !c.classList.contains('mo-ghost'));
    const old = new Map(rows().map(c => [c.dataset.id, c]));
    const had = rows().findIndex(c => c.contains(document.activeElement));
    const held = had >= 0 ? { id: rows()[had].dataset.id, sel: focusSel(document.activeElement) } : null;
    let prev = null;
    for (const { id, html } of items) {
      let node = old.get(id);
      old.delete(id);
      const { shape, times } = u.splitTimes(html);
      if (!node || node._shape !== shape) {
        const tpl = document.createElement('template');
        tpl.innerHTML = html;
        const fresh = tpl.content.firstElementChild;
        fresh._shape = shape;
        if (node) node.replaceWith(fresh);
        node = fresh;
      } else node.querySelectorAll('[data-t]').forEach((n, i) => { if (times[i] !== undefined && n.dataset.t !== times[i]) n.dataset.t = times[i]; });
      const at = prev ? prev.nextElementSibling : box.firstElementChild;
      if (node !== at) box.insertBefore(node, at);
      prev = node;
    }
    for (const n of old.values()) n.remove();
    if (!held) return;
    const row = rows().find(c => c.dataset.id === held.id);
    let to = row && (held.sel === ':scope' ? row : row.querySelector(held.sel));
    if (!to) {
      const next = row || rows()[Math.min(had, rows().length - 1)];
      to = next && (next.tabIndex >= 0 ? next : next.querySelector('button:not([aria-disabled="true"])') || next);
    }
    if (to && to !== document.activeElement) to.focus({ preventScroll: true });
  }

  // focusSel is a selector for the control that has the keyboard in its row, which a redraw gives it
  // back to: by its data-q, or the row itself.
  const focusSel = a => (a.dataset && a.dataset.q ? `[data-q="${CSS.escape(a.dataset.q)}"]` : a.dataset && a.dataset.act ? `[data-act="${CSS.escape(a.dataset.act)}"]` : ':scope');

  const patchHTML = (node, html) => { if (node._html !== html) { node.innerHTML = html; node._html = html; } };

  // moveList is patchList with motion (CB.motion.list): a row that moved slides to its place, a new one
  // comes in and a gone one leaves
  const moveList = (box, items) => CB.motion.list(box, () => patchList(box, items), c => c.dataset.id || '');

  // partOf names a part of the page shown (a card by its heading, a line by its class) for the page's
  // own motion: a card shown comes in, the others slide to their places (the free line in the two
  // cards' place, and back)
  const partOf = c => (c.classList.contains('hidden') ? '' : c.getAttribute('aria-labelledby') || c.classList[0]);

  // render draws the view from the board's last poll: the holder, the waiters, the stale, the parked
  // and the notices. It waits while a button is pressed or a row is dragged, so a poll never swallows a
  // click.
  function render() {
    if (!st.page) return;
    if (st.pointerDown || st.drag) { st.stale = true; return; }
    st.stale = false;
    const data = dashData(), p = st.parts;
    if (!data) { waitIn(p); return; }
    CB.pane.answered('queue');
    patchHTML(p.wait, '');
    p.wait.classList.add('hidden');
    const v = u.queueView(data);
    if (st.lit && st.lit.until < Date.now()) st.lit = null;
    const free = !v.holder && !v.waiters.length && !v.stale.length && !v.parked.length && !v.notices.length;
    CB.motion.list(st.page, () => {
      patchHTML(p.msg, msgHTML());
      p.msg.classList.toggle('hidden', !st.msg);
      patchHTML(p.free, free ? freeText(envName()) : '');
      p.free.classList.toggle('hidden', !free);
      for (const card of [p.holder, p.list].map(n => n.closest('.q-card'))) card.classList.toggle('hidden', free);
      moveList(p.holder, [holderItem(v, data)]);
      countIn(p.count, v.waiters.length);
      p.hint.classList.toggle('hidden', v.waiters.length < 2);
      moveList(p.list, v.waiters.length ? v.waiters.map(w => waiterItem(w, v.waiters.length)) : [{ id: '~none', html: `<li class="q-empty" data-id="~none">${emptyText(v)}</li>` }]);
      moveList(p.stale, v.stale.map(staleItem));
      p.parkcard.classList.toggle('hidden', !v.parked.length);
      countIn(p.parkcount, v.parked.length);
      moveList(p.parked, v.parked.map(parkedItem));
      p.told.classList.toggle('hidden', !v.notices.length);
      moveList(p.notices, v.notices.map(n => { const l = u.noticeLine(n); return { id: `n:${n.session}:${n.at}`, html: `<li class="q-notice" data-id="${h(`n:${n.session}:${n.at}`)}" data-tone="${h(l.tone)}">${h(l.text)}</li>` }; }));
      updateTimes(); // its ages written in the draw, so the rows have their height when CB.motion.list measures them
    }, partOf);
  }

  // waitIn is the page before the board's first poll answered (the one answer state, paneutil): its wait
  // (paneutil.loading, two rows), or why the poll failed with Try again, in place of every card, never
  // that nobody holds the lock before anyone knows.
  function waitIn(p) {
    const failed = CB.dash.failed();
    const html = !failed ? PU.loading({ rows: 2, waited: CB.pane.waiting('queue', render).waited() })
      : PU.unreached(failed) ? PU.unreachable() : PU.err({ title: "Can't load the queue.", why: failed, actions: PU.btn('Try again', { act: 'retry', tip: 'Asks the server again now' }) });
    if (failed) CB.pane.answered('queue');
    patchHTML(p.wait, html);
    p.wait.classList.toggle('hidden', !html);
    for (const n of [p.msg, p.free, ...st.page.querySelectorAll(':scope > .q-card')]) n.classList.add('hidden');
  }

  // retry asks the board's poll again, the page back to its wait until it answers.
  function retry() {
    CB.dash.retry();
    render();
  }

  // countIn sets a card head's count, cross-fading a number that changed (CB.motion.count); none at 0
  const countIn = (el, n) => (n ? CB.motion.count(el, n) : (el.textContent = ''));

  // freeText is the one line of a free lock nobody waits for, is parked from, went stale in or was told
  // of (env, the dev env's name), in place of the holder's and the waiters' cards: in words, no command.
  const freeText = env => `<span class="q-free-s">Nobody holds or waits for the ${h(env)} lock.</span> <span class="q-free-s q-dim">A ticket's agent joins the line when it needs ${h(env)}.</span>`;

  // emptyText says that nobody waits, those parked getting no turn, and how the line fills: in words,
  // never the command an agent runs. That nobody holds the lock is the card above's to say, once.
  const emptyText = v => (v.parked.length ? 'Nobody waits in line for the lock: the parked get no turn until you resume them.'
    : v.holder ? 'Nobody waits for the lock.' : 'Nobody is waiting.') +
    ` <span class="q-dim">A ticket's agent joins the line when it needs ${h(envName())}, and gets it in turn.</span>`;

  // keyButton is a ticket's key, which opens its details, then its title.
  const keyButton = (key, title) => `<button class="q-key" data-act="details" data-key="${h(key)}" title="${h(`${key}${title ? ': ' + title : ''}\nIts details`)}">${h(key)}</button>` +
    (title ? `<span class="q-title" title="${h(title)}">${h(title)}</span>` : '');

  // holderItem is the holder's row and what it says of the lock: its reason, since when, until when it
  // holds it, handed over and not taken up yet, or that it ran out, and its build on the dev env; how its
  // session stands and since when (sessionLine), and for a lock handed over while its wait wasn't
  // running, the nudge (nudgeLines); else that nobody holds it, Park and Release standing off, Release
  // reading "Not held" (w127d). Its session gone, Release stands out, and takes it out of the queue
  // rather than queue it again, and Park is off, as no session is left to keep a wait running.
  function holderItem(v, data) {
    const x = v.holder;
    if (!x) {
      const why = h(`Nobody holds the ${envName()} lock`);
      return { id: 'holder', html: `<div class="q-row q-holding q-unheld" data-id="holder"><div class="q-main"><div class="q-line q-dim">Nobody holds the ${h(envName())} lock.</div></div>` +
        `<span class="q-acts"><button class="tbtn" data-q="park-holder" aria-disabled="true" title="${why}">Park</button>` +
        `<button class="tbtn q-release" data-q="release" aria-disabled="true" title="${why}">Not held</button></span></div>` };
    }
    const busy = st.busy.has(x.key) || st.asking.has(x.key), lit = st.lit && st.lit.key === x.key, gone = goneHolder(x);
    const until = x.hold === 'expired' ? `ran out ${time(x.expires, 'ago', 'Ran out')}` : x.hold === 'pending' ? `passes on ${time(x.expires, 'ago', 'Passes on')} unless its session takes it up`
      : `runs out ${time(x.expires, 'ago', 'Runs out')} unless its session extends it`;
    const name = h(envName());
    const deploy = x.onDevEnv ? `its build runs on ${name}${list(v.deployed.apps).length ? ' (' + h(v.deployed.apps.join(', ')) + ')' : ''}` : v.deployed ? `${name} runs ${h(v.deployed.ticket)}'s build` : '';
    const meta = [x.reason && `<span class="q-reason">${h(x.reason)}</span>`, x.since && `since ${time(x.since, 'ago', 'Since')}`, until, deploy].filter(Boolean).join('<span class="q-sep">·</span>');
    return { id: 'holder', html: `<div class="q-row q-holding${lit ? ' lit' : ''}" data-id="holder" data-key="${h(x.key)}" data-hold="${h(x.hold)}"${x.session ? ` data-session="${h(x.session.state)}"` : ''}${busy ? ' aria-busy="true"' : ''}>` +
      `<span class="q-lock" data-hold="${h(x.hold)}" title="${h(u.devEnvMark({ key: x.key, devEnvLock: x.hold }, data && data.devEnv).tip)}">${ICON.lock}</span>` +
      `<div class="q-main"><div class="q-line">${keyButton(x.key, x.title)}<span class="q-state" data-hold="${h(x.hold)}">${h(x.idle ? HOLDS_IDLE : HOLDS[x.hold] || x.hold)}</span></div>` +
      `<div class="q-meta">${meta}</div>${sessionLine(x)}${nudgeLines(x)}</div>` +
      `<span class="q-acts">${busy ? '<span class="ld-spin"></span>' : ''}` +
      `<button class="tbtn" data-q="park-holder" data-key="${h(x.key)}"${busy || gone ? ' aria-disabled="true"' : ''} ` +
        `title="${h(gone ? 'Its session is gone: Release instead' : `Take the lock from ${x.key} and park it: the lock goes to the first waiter, and ${x.key} waits apart from the line, with no turn until you resume it (5 s to undo)`)}">Park</button>` +
      `<button class="tbtn q-release${gone ? ' q-obvious' : ''}" data-q="release" data-key="${h(x.key)}"${busy ? ' aria-disabled="true"' : ''} ` +
      `title="${h(gone ? `Take the lock from ${x.key}: it goes to the first waiter, and ${x.key}, whose session is gone, leaves the queue`
        : `Take the lock from ${x.key}: it goes to the first waiter, and ${x.key}'s session is told to stop using ${envName()} and to wait again`)}">Release…</button></span></div>` };
  }

  // goneHolder reports a holder whose ticket has no live Claude session left.
  const goneHolder = x => !!x && !!x.session && x.session.state === 'gone';

  // sessionLine says how the holder's session stands (dashutil.holderSession): its dot as the board
  // draws its state, its name, which attaches it in Workbench's terminals and shows it elsewhere, what
  // it waits for or does and since when; or that the ticket has no live Claude session left, flagged,
  // since its last one ended, nothing but Release or the lock running out letting the others on.
  function sessionLine(x) {
    const s = x.session;
    if (!s) return '';
    const dot = `<span class="cb-dot" data-state="${h(s.state === 'gone' ? 'exited' : s.state)}" aria-hidden="true"></span>`;
    if (s.state === 'gone') {
      return `<div class="q-session" data-state="gone">${dot}<span class="q-flag">session gone</span>` +
        `${s.since ? `<span class="q-dim">since ${time(s.since, 'ago', 'Its last Claude session ended')}</span>` : ''}` +
        `<span>${h(`${x.key} has no live Claude session to use the lock or let it go: Release hands it on`)}</span></div>`;
    }
    const label = s.name || 'its session', cls = s.name ? 'q-sess' : 'q-sess q-anon';
    const name = s.tmux ? `<button class="${cls}" data-act="attach" data-name="${h(s.tmux)}" title="${h(`Attach ${s.tmux}`)}">${h(label)}</button>`
      : s.id ? `<button class="${cls}" data-act="sdetails" data-sid="${h(s.id)}" title="${h(`Show ${label}`)}">${h(label)}</button>`
        : `<span class="${cls}">${h(label)}</span>`;
    return `<div class="q-session" data-state="${h(s.state)}" data-tone="${h(s.tone)}">${dot}${name}<span class="q-said">${h(s.text)}</span>` +
      `${s.since ? `<span class="q-dim">since ${time(s.since, 'ago', `${s.text.charAt(0).toUpperCase()}${s.text.slice(1)} since`)}</span>` : ''}</div>`;
  }

  // nudgeLines say what became of the nudge telling the session of a lock handed over while its wait
  // wasn't running that the lock is its own (dashutil.nudgeOf), with Copy the nudge for a session
  // Workbench could not tell; until the dispatcher's next look, that it is about to.
  function nudgeLines(x) {
    if (!x.idle) return '';
    if (!x.nudge) return `<div class="q-nudge q-dim">Workbench is about to tell ${h(x.key)}'s session that the lock is its own</div>`;
    return x.nudge.lines.map(l => `<div class="q-nudge" data-tone="${h(l.tone)}">${h(l.text)}</div>`).join('') +
      (x.nudge.copy ? '<div class="q-nudge"><button class="tbtn" data-q="copy-nudge" title="Copy the nudge, to give the session yourself">Copy the nudge</button></div>' : '');
  }

  // waiterItem is a waiter's row: its place, ticket, reason and how long it has waited, and why it
  // keeps its place though its wait isn't running (kept after a revoke, its session's, passed over),
  // then ↑, ↓, Park and Remove, off while a change of it is on its way (aria-disabled, so that it keeps
  // the keyboard).
  function waiterItem(w, n) {
    const busy = st.busy.has(w.key) || st.asking.has(w.key), lit = st.lit && st.lit.key === w.key, off = c => (busy || c ? ' aria-disabled="true"' : '');
    const label = `#${w.pos} ${w.key}${w.title ? ', ' + w.title : ''}${w.reason ? ', ' + w.reason : ''}${w.kept ? ', its place kept for its session' : w.note ? ', ' + w.note : ''}`;
    const kept = w.kept ? `<span class="q-kept">the lock was taken from it: its place is kept for its session to wait again, for ${time(w.kept, 'rel', 'Kept until')}</span>`
      : w.note && `<span class="q-note"${w.passed ? ' data-passed' : ''}>${h(w.note)}</span>`;
    return { id: 'w:' + w.key, html: `<li class="q-row q-waiter${lit ? ' lit' : ''}" data-id="${h('w:' + w.key)}" data-key="${h(w.key)}" data-pos="${w.pos}" draggable="${busy ? 'false' : 'true'}" ` +
      `tabindex="0" aria-label="${h(label)}"${busy ? ' aria-busy="true"' : ''}><span class="q-grip" aria-hidden="true">${ICON.grip}</span><span class="q-pos">#${w.pos}</span>` +
      `<div class="q-main"><div class="q-line">${keyButton(w.key, w.title)}</div>` +
      `<div class="q-meta">${[w.reason && `<span class="q-reason">${h(w.reason)}</span>`, w.since && `joined ${time(w.since, 'ago', 'Joined')}`, kept].filter(Boolean).join('<span class="q-sep">·</span>')}</div></div>` +
      `<span class="q-acts">${busy ? '<span class="ld-spin"></span>' : ''}` +
      `<button class="icon-btn" data-q="up" data-key="${h(w.key)}"${off(w.pos === 1)} title="${wbutil.keyTip('Move up (Alt+↑)')}" aria-label="${h(`Move ${w.key} up`)}">${ICON.up}</button>` +
      `<button class="icon-btn" data-q="down" data-key="${h(w.key)}"${off(w.pos === n)} title="${wbutil.keyTip('Move down (Alt+↓)')}" aria-label="${h(`Move ${w.key} down`)}">${ICON.down}</button>` +
      `<button class="tbtn" data-q="park" data-key="${h(w.key)}"${off(false)} title="Hold it apart from the line: it gets no turn until you resume it, and its session keeps its wait running (P)">Park</button>` +
      `<button class="tbtn" data-q="remove" data-key="${h(w.key)}"${off(false)} title="Take it out of the queue: its wait ends (Del)">Remove</button></span></li>` };
  }

  // parkedItem is a ticket the user parked, apart from the line: its ticket, reason, since when it is
  // parked and since when it waits, and why the ticket tool would not resume it now (stuck), then
  // Resume, Resume at the front and Remove, off while a change of it is on its way, and the Resumes off
  // too, saying why, while it is stuck.
  function parkedItem(w) {
    const busy = st.busy.has(w.key) || st.asking.has(w.key), lit = st.lit && st.lit.key === w.key, off = busy ? ' aria-disabled="true"' : '', stuck = w.stuck ? ' aria-disabled="true"' : off;
    const label = `${w.key}${w.title ? ', ' + w.title : ''}, parked${w.reason ? ', ' + w.reason : ''}${w.note ? ', ' + w.note : ''}`;
    const resumeTip = tip => (w.stuck ? `It can't be resumed now: ${w.note}` : tip);
    return { id: 'p:' + w.key, html: `<li class="q-row q-parkedrow${lit ? ' lit' : ''}" data-id="${h('p:' + w.key)}" data-key="${h(w.key)}" tabindex="0" aria-label="${h(label)}"` +
      `${busy ? ' aria-busy="true"' : ''}><span class="q-pause" aria-hidden="true">${ICON.pause}</span>` +
      `<div class="q-main"><div class="q-line">${keyButton(w.key, w.title)}</div>` +
      `<div class="q-meta">${[w.reason && `<span class="q-reason">${h(w.reason)}</span>`, `parked ${time(w.parked, 'ago', 'Parked')}`, w.since && `joined ${time(w.since, 'ago', 'Joined')}`,
        w.note && `<span class="q-note" data-stuck>${h(w.note)}</span>`].filter(Boolean).join('<span class="q-sep">·</span>')}</div></div>` +
      `<span class="q-acts">${busy ? '<span class="ld-spin"></span>' : ''}` +
      `<button class="tbtn" data-q="resume" data-key="${h(w.key)}"${stuck} title="${h(resumeTip('Put it back in line at the back, after those who waited meanwhile; its session is told (R, 5 s to undo)'))}">Resume</button>` +
      `<button class="tbtn" data-q="resume-front" data-key="${h(w.key)}"${stuck} title="${h(resumeTip('Put it back in line next; its session is told (Shift+R)'))}">Resume at the front</button>` +
      `<button class="tbtn" data-q="remove" data-key="${h(w.key)}"${off} title="Take it out of the queue: its wait ends (Del)">Remove</button></span></li>` };
  }

  // staleItem is a waiter whose wait stopped polling, its ticket with no live Claude session to keep
  // its place: no place, when it was last seen, and Remove, which the next command of the ticket tool
  // would do anyway.
  function staleItem(w) {
    const busy = st.busy.has(w.key) || st.asking.has(w.key);
    return { id: 's:' + w.key, html: `<div class="q-row q-gone" data-id="${h('s:' + w.key)}" data-key="${h(w.key)}"${busy ? ' aria-busy="true"' : ''}>` +
      `<span class="q-pos" title="No place: its wait stopped">–</span><div class="q-main"><div class="q-line">${keyButton(w.key, w.title)}</div>` +
      `<div class="q-meta">stale: its wait stopped polling, last seen ${time(w.seen, 'ago', 'Last seen')}, and its ticket has no live Claude session; it gets no turn, and the next queue command drops it</div></div>` +
      `<span class="q-acts">${busy ? '<span class="ld-spin"></span>' : ''}<button class="tbtn" data-q="remove" data-key="${h(w.key)}" data-stale${busy ? ' aria-disabled="true"' : ''}>Remove</button></span></div>` };
  }

  // msgHTML is what the last change did, or why it did nothing, a line each, with the notice to copy
  // when a session could not be told, and ✕.
  function msgHTML() {
    const m = st.msg;
    if (!m) return '';
    return `<div class="q-msgbox" data-tone="${h(m.tone)}"><div class="q-msgtext">${m.lines.map(l => `<div data-tone="${h(l.tone || m.tone)}">${h(l.text)}</div>`).join('')}</div>` +
      (m.copy ? '<button class="tbtn" data-q="copy" title="Copy the notice, to give the session yourself">Copy the notice</button>' : '') +
      `<button class="icon-btn" data-q="dismiss" title="Dismiss" aria-label="Dismiss">${ICON.x}</button></div>`;
  }

  // say shows what a change did in the message line, which a screen reader reads out (role=status); asked
  // for while the view is not on screen (a Board card's menu, the palette, Today), a toast says it too
  // (toastText).
  function say(msg) {
    st.msg = msg;
    render();
    if (msg && !shown()) toast(toastText(msg), 8000);
  }

  // toastText is a message of the message line as a toast says it: its lines, a sentence each, and where
  // to copy the notice for a session Workbench could not tell.
  const toastText = m => [...m.lines.map(l => (/[.!?]$/.test(l.text) ? l.text : l.text + '.')), m.copy ? 'Copy the notice from the Queue view.' : ''].filter(Boolean).join(' ');

  // ---- the changes

  const waiters = () => u.queueView(dashData()).waiters;

  // change runs a change of key's place (POST to path with body), its row's controls off while it is
  // on its way, then has the board poll again, and says how it went: for a park or a resume, how its
  // notice reached the ticket's sessions too, with the notice to copy for one it could not reach.
  async function change(key, path, body, verb) {
    if (st.busy.has(key)) return;
    st.busy.add(key);
    render();
    const r = await request(path, body).catch(failed);
    st.busy.delete(key);
    said(key, verb, r);
  }

  // said says in the message line how a change of key went (r as request answers it), and has the
  // board poll again
  function said(key, verb, r) {
    if (verb === 'park' || verb === 'resume') {
      const out = u.parkOutcome(verb, key, r), n = out.notice;
      say(!out.ok ? { tone: 'bad', lines: [{ text: out.text }] } : n ? { tone: n.tone, lines: [{ text: out.text, tone: 'ok' }, { text: n.text, tone: n.tone }], copy: n.copy }
        : { tone: 'ok', lines: [{ text: out.text }] });
    } else {
      const out = u.queueOutcome(verb, key, r);
      say({ tone: out.ok ? 'ok' : 'bad', lines: [{ text: out.text }, ...(out.note ? [{ text: out.note, tone: 'warn' }] : [])] });
    }
    if (CB.dash && CB.dash.refresh) CB.dash.refresh();
  }

  // move moves a waiter to place to (1 next).
  function move(key, to) {
    if (to >= 1) change(key, 'devenv/queue/move', { key, pos: to }, 'move');
  }

  // step moves a waiter up (-1) or down (+1) one place.
  function step(key, delta) {
    const ws = waiters(), w = ws.find(x => x.key === key);
    if (w) move(key, u.stepPlace(w.pos, delta, ws.length));
  }

  // remove takes a ticket out of the queue: a live waiter's wait ends, so it is a hold (held) whose
  // second line says what follows (dashutil.removeText); one whose wait stopped goes at once.
  function remove(key, stale) {
    if (stale) { if (!st.asking.has(key)) change(key, 'devenv/queue/remove', { key }, 'remove'); return; }
    held(key, { doing: `Taking ${key} out of the ${envName()} queue`, done: `Took ${key} out of the ${envName()} queue`, failed: 'Not removed', also: u.removeText(dashData(), key).text, undone: 'it keeps its place' },
      'devenv/queue/remove', { key }, 'remove');
  }

  // held runs a change of key as a hold (CB.notify), with no question: its row is busy at once, it
  // goes out at 0 and its Undo sends nothing; no other change of it goes meanwhile. The message line
  // says how it went, as change does.
  async function held(key, words, path, body, verb) {
    if (st.busy.has(key) || st.asking.has(key)) return;
    st.asking.add(key);
    render();
    const o = await CB.notify.hold({ key, text: words.doing, done: words.done, failed: words.failed, also: words.also, undone: words.undone, commit: { method: 'POST', url: '/api/' + path, body } });
    st.asking.delete(key);
    if (o.state === 'undone') { render(); return; }
    const a = o.answer || {}, json = a.body && typeof a.body === 'object' ? a.body : null;
    said(key, verb, { ok: o.state === 'done', status: a.status || 0, json, text: typeof a.body === 'string' ? a.body : (json && json.error) || '' });
    render();
  }

  // park parks key: a waiter at once (POST /api/devenv/queue/park); the holder as a hold (held), as the lock
  // goes to the next waiter (the revoke to parked); a ticket neither does is said so.
  function park(key) {
    const data = dashData(), v = u.queueView(data);
    if (v.holder && v.holder.key === key) {
      if (goneHolder(v.holder)) { toast(`${key}'s session is gone: Release… hands its lock on`); return; }
      held(key, { doing: `Taking the ${envName()} lock from ${key} and parking it`, done: `Took the ${envName()} lock from ${key} and parked it`, failed: 'Not parked', also: u.parkText(data, key).text, undone: `${key} keeps the ${envName()} lock` }, 'devenv/revoke', { key, to: 'parked' }, 'park');
    } else if (v.waiters.some(w => w.key === key)) change(key, 'devenv/queue/park', { key }, 'park');
    else toast(v.parked.some(w => w.key === key) ? `${key} is parked already` : `${key} neither holds the ${envName()} lock nor waits for it`);
  }

  // resume puts the parked key back in line: at the front at once, at the back as a hold (Resume); one
  // the ticket tool would not resume (stuck) is said so, with nothing asked or sent.
  function resume(key, front = false) {
    const data = dashData(), w = u.queueView(data).parked.find(x => x.key === key);
    if (!w) { toast(`${key} is not parked in the ${envName()} queue`); return; }
    if (w.stuck) { say({ tone: 'bad', lines: [{ text: `Cannot resume ${key} yet: ${w.note}` }] }); return; }
    if (front) change(key, 'devenv/queue/resume', { key, to: 'front' }, 'resume');
    else held(key, { doing: `Resuming ${key} at the back`, done: `Resumed ${key} at the back`, failed: 'Not resumed', also: u.resumeText(data, key).text, undone: `${key} stays parked` }, 'devenv/queue/resume', { key, to: 'back' }, 'resume');
  }

  // ---- Release: the confirm, then POST /api/devenv/revoke

  // releaseDialog asks before taking the lock from key, saying what happens and letting the place it
  // queues again be picked: at the back (the default), at the front, next after the waiter the lock
  // goes to, or at a place; with nobody else waiting it only says the lock goes free. A holder whose
  // session is gone leaves the queue instead, with no place to pick and nobody to tell.
  function releaseDialog(key, opener) {
    const data = dashData(), v = u.queueView(data);
    if (!v.holder || v.holder.key !== key) { toast(`${key} no longer holds the ${envName()} lock`); return; }
    document.querySelector('.modal.q-release-dialog')?.remove();
    const gone = goneHolder(v.holder), back = $('#modalBack'), plan0 = u.revokePlan(data, key, gone ? 'none' : 'back'), choose = !gone && !!plan0.next && plan0.of > 1;
    const m = document.createElement('div');
    m.className = 'modal q-release-dialog';
    m.tabIndex = -1;
    m.setAttribute('data-own-keys', ''); // keys typed here are the dialog's alone
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'qReleaseHead');
    m.setAttribute('aria-describedby', 'qReleasePlan');
    const pending = v.holder.hold === 'pending' ? ` It was handed the lock, its turn in the queue, and its session has not taken it up yet.` : '';
    m.innerHTML = `<div class="form"><h2 id="qReleaseHead">Release ${h(key)}'s ${h(envName())} lock?</h2>${v.holder.title ? `<div class="dc-title">${h(v.holder.title)}</div>` : ''}` +
      `<p class="q-plan" id="qReleasePlan"></p>${pending ? `<p class="q-dim">${h(pending.trim())}</p>` : ''}` +
      (choose ? `<fieldset class="q-places"><legend>${h(key)} queues again</legend>` +
        `<label class="q-place"><input type="radio" name="qReleaseTo" value="back" checked><span>At the back</span></label>` +
        `<label class="q-place"><input type="radio" name="qReleaseTo" value="front"><span>At the front, next after ${h(plan0.next)}</span></label>` +
        `<label class="q-place"><input type="radio" name="qReleaseTo" value="place"><span>At place</span><input class="q-place-n" type="number" min="1" max="${plan0.of}" value="1" aria-label="Its place in the queue"></label></fieldset>` : '') +
      '<div class="err" role="alert"></div><div class="row-btns"><button type="button" class="btn cancel">Cancel</button><button type="button" class="btn danger ok">Release</button></div></div>';
    document.body.appendChild(m);
    back.classList.remove('hidden');
    const [planEl, err, ok, cancel, n] = ['.q-plan', '.err', '.btn.ok', '.btn.cancel', '.q-place-n'].map(s => $(s, m));
    const picked = () => { const r = m.querySelector('input[name="qReleaseTo"]:checked'); return r ? r.value : gone ? 'none' : 'back'; };
    const plan = () => u.revokePlan(dashData(), key, picked(), n ? n.value : 0);
    const show = () => { planEl.textContent = plan().text; };
    let running = false;
    const keepIn = e => { if (!m.contains(e.target) && !(e.target.closest && e.target.closest('.cf-dialog'))) cancel.focus(); };
    // close gives the keyboard back to Release… once the dialog goes: the button that opened it, or
    // the one drawn in its place while the release ran, else the ticket's row.
    const close = () => {
      document.removeEventListener('focusin', keepIn);
      m.remove();
      if (!document.querySelector('.modal')) { back.classList.add('hidden'); back.onclick = null; }
      const keyed = sel => st.page && st.page.querySelector(`${sel}[data-key="${CSS.escape(key)}"]`);
      const to = opener && opener.isConnected ? opener : keyed('[data-q="release"]') || keyed('.q-waiter') || keyed('.q-key');
      if (to) to.focus({ preventScroll: true });
    };
    async function run() {
      if (running) return;
      const to = plan().to;
      running = true;
      ok.disabled = true;
      ok.textContent = 'Releasing…';
      err.textContent = '';
      st.busy.add(key);
      render();
      const r = await request('devenv/revoke', { key, to }).catch(failed);
      st.busy.delete(key);
      const out = u.revokeOutcome(key, r);
      running = false;
      if (!out.ok) {
        render();
        ok.disabled = false;
        ok.textContent = 'Release';
        err.textContent = out.text;
        return;
      }
      close();
      say(out.notice ? { tone: out.notice.tone, lines: [{ text: out.text, tone: 'ok' }, { text: out.notice.text, tone: out.notice.tone }], copy: out.notice.copy }
        : { tone: 'ok', lines: [{ text: out.text }] });
      if (CB.dash && CB.dash.refresh) CB.dash.refresh();
    }
    m.addEventListener('change', show);
    m.addEventListener('input', e => {
      if (e.target !== n) return;
      const place = m.querySelector('input[value="place"]');
      if (place) place.checked = true;
      show();
    });
    ok.onclick = run;
    cancel.onclick = close;
    back.onclick = close;
    m.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && e.target === n) { e.preventDefault(); run(); }
      else if (e.key === 'Tab') {
        const controls = [...m.querySelectorAll('input, button')].filter(c => !c.disabled && c.getClientRects().length);
        const at = controls.indexOf(document.activeElement), last = controls.length - 1;
        const to = at < 0 ? (e.shiftKey ? last : 0) : e.shiftKey && at === 0 ? last : !e.shiftKey && at === last ? 0 : -1;
        if (to >= 0) { e.preventDefault(); controls[to].focus(); }
      }
    });
    document.addEventListener('focusin', keepIn);
    show();
    cancel.focus();
  }

  // ---- the keyboard, the mouse and drags

  function onClick(e) {
    if (e.target.closest('[data-pa="retry"]')) { retry(); return; }
    const b = e.target.closest('[data-q]');
    if (!b || !st.page.contains(b) || b.getAttribute('aria-disabled') === 'true') return;
    const key = b.dataset.key;
    switch (b.dataset.q) {
      case 'release': releaseDialog(key, b); break;
      case 'up': step(key, -1); break;
      case 'down': step(key, 1); break;
      case 'remove': remove(key, b.hasAttribute('data-stale')); break;
      case 'park': case 'park-holder': park(key); break;
      case 'resume': resume(key); break;
      case 'resume-front': resume(key, true); break;
      case 'copy': copyText(st.msg && st.msg.copy, 'Copied the notice'); break;
      case 'copy-nudge': { const x = u.queueView(dashData()).holder; copyText(x && x.nudge && x.nudge.copy, 'Copied the nudge'); break; }
      case 'dismiss': st.msg = null; render(); break;
    }
  }

  // copyText puts a notice on the clipboard, the last revoke's or the holder's nudge, for a session
  // that could not be told; without a clipboard it shows in a toast.
  function copyText(text, done) {
    if (!text) return;
    if (!navigator.clipboard) { toast(text, 8000); return; }
    navigator.clipboard.writeText(text).then(() => toast(done), () => toast(text, 8000));
  }

  // onKey takes a waiter's keys, on its row or a control in it: Alt+↑/↓ moves it, P parks it, Del
  // removes it and Enter on the row opens its details; a parked one's: R resumes it (asking), Shift+R
  // at the front, Del removes it and Enter opens its details; ↑/↓ on a row go to the row above or below
  // in its list.
  function onKey(e) {
    const row = e.target.closest && e.target.closest('.q-waiter, .q-parkedrow');
    if (!row || e.ctrlKey || e.metaKey) return;
    const key = row.dataset.key, onRow = e.target === row, parked = row.classList.contains('q-parkedrow');
    const take = fn => { e.preventDefault(); fn(); };
    if (e.altKey && !parked && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { take(() => step(key, e.key === 'ArrowUp' ? -1 : 1)); return; }
    if (e.altKey) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { take(() => remove(key, false)); return; }
    if (!parked && (e.key === 'p' || e.key === 'P') && !e.shiftKey) { take(() => park(key)); return; }
    if (parked && (e.key === 'r' || e.key === 'R')) { take(() => resume(key, e.shiftKey)); return; }
    if (!onRow) return;
    if (e.key === 'Enter') { e.preventDefault(); if (CB.dash && CB.dash.details) CB.dash.details(key); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const to = e.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
      if (to && to.classList.contains(parked ? 'q-parkedrow' : 'q-waiter')) { e.preventDefault(); to.focus(); }
    }
  }

  function onDragStart(e) {
    const row = e.target.closest && e.target.closest('.q-waiter');
    if (!row || row.getAttribute('aria-busy') === 'true') { e.preventDefault(); return; }
    st.drag = { key: row.dataset.key, pos: +row.dataset.pos };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', st.drag.key);
    row.classList.add('dragging');
  }

  // dropAt is where a drag over a row would land: before it, or behind it over its lower half.
  function dropAt(e) {
    const row = e.target.closest && e.target.closest('.q-waiter');
    if (!row || !st.drag) return null;
    const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
    return { row, after, to: u.dropPlace(st.drag.pos, +row.dataset.pos, after) };
  }

  function clearDrop() {
    for (const n of st.page.querySelectorAll('.drop-before, .drop-after, .dragging')) n.classList.remove('drop-before', 'drop-after', 'dragging');
  }

  function onDragOver(e) {
    const at = dropAt(e);
    if (!at) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = at.to ? 'move' : 'none';
    for (const n of st.page.querySelectorAll('.drop-before, .drop-after')) n.classList.remove('drop-before', 'drop-after');
    if (at.to) at.row.classList.add(at.after ? 'drop-after' : 'drop-before');
  }

  function onDrop(e) {
    const at = dropAt(e), drag = st.drag;
    e.preventDefault();
    st.drag = null;
    st.pointerDown = false;
    clearDrop();
    if (at && at.to && drag) move(drag.key, at.to);
    else render();
  }

  // reveal lights up a ticket's row, the holder's or a waiter's, brings it into view and gives it the
  // keyboard, for a flow that shows the queue at it (a card's lock chip).
  function reveal(key) {
    sync();
    st.lit = { key, until: Date.now() + FLASH };
    render();
    setTimeout(render, FLASH + 50);
    const row = st.page && [...st.page.querySelectorAll('.q-row')].find(r => r.dataset.key === key);
    if (!row) { toast(`${key} neither holds the ${envName()} lock nor waits for it`); return; }
    row.scrollIntoView({ block: 'nearest' });
    (row.classList.contains('q-waiter') || row.classList.contains('q-parkedrow') ? row : row.querySelector('.q-key') || row).focus({ preventScroll: true });
  }

  CB.on('dash-view', () => sync());
  CB.on('dash', () => sync());
  CB.on('dashboard', () => sync());
  CB.on('dashboard-same', () => { if (shown()) updateTimes(); });
  CB.on('dashboard-failed', () => sync());
  addEventListener('mouseup', () => {
    if (!st.pointerDown) return;
    st.pointerDown = false;
    if (st.stale) setTimeout(render, 0);
  });

  // reveal(key) shows the queue at a ticket's row; release(key, opener) asks before taking the lock
  // from key, as Release… does here (Today's lock popover and lock row run it), the keyboard going back
  // to opener after; park(key) parks a waiter, or the holder as a hold, as Park does here;
  // resume(key, front) puts a parked ticket back in line, at the front at once, else at the back as a hold,
  // as Resume at the front and Resume do here (a Board card's menu runs them)
  // mountIn(el) moves the page into el until unmount(), when it goes back to the board's host; remove(key)
  // takes key out of the queue, a hold for a live waiter, as Remove does here.
  const mountIn = el => { ext = el; sync(); };
  const unmount = () => { ext = null; st.host = null; sync(); };
  window.CB.queue = { reveal, release: releaseDialog, park, resume, remove: key => remove(key, false), mountIn, unmount };
})();
