// bell.js: the bell at the navigation's foot and its list (CB.bell), one place for what Workbench
// runs and what it did: the activity records (CB.activity; design/activity/CONTRACT.md sections 5 to
// 7). design/bell is the reference; bellutil.js its pure parts.
//
// The bell is quiet (dim), turns a neutral ring while a job runs, shows a neutral number of the ends
// you did not watch and have not acted on, and a red square while a failure is listed; never orange.
// Its list (⌥N, or a click) is a popover 6px from the navigation, 400px wide and 560px tall at most,
// its foot over the status bar; under 640px a sheet across the window's foot. Sections Pending,
// Running, New, Earlier; a row is mark · key · what · when · one action, a failure its reason under
// it, and every ended row a ✕ (and Delete) that clears it. Clear all is a hold like any other (5 s,
// Undo in Pending, ⌘Z through CB.notify).
//
// Opening or closing the list changes nothing. A record is seen when you act on it (its row, Open,
// Retry; a job stopped ends seen, the server's) or arrive at its place by any route (the rail, the Tree, the Board, ⌥Tab, the palette: each
// ends in cb:workspace, or in cb:dash, cb:overview or cb:tab uncovering the workspace); one that ends
// where you are, in a visible tab, is seen as it ends. The passing alerts (the hold bar, the pills,
// their live regions and ⌘Z) are CB.notify's: while the list is open (cb:bell {open}) they step aside.
(() => {
  const CB = window.CB, U = bellutil;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const reduced = () => (CB.motion && CB.motion.reduced ? CB.motion.reduced() : !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches));
  const A = () => CB.activity || null;
  const records = () => (A() ? A().all() : []);
  const NONE = { pending: [], running: [], fresh: [], earlier: [] };
  const now = () => (A() && A().now ? A().now() : Date.now());
  const HOLD_MS = 5000;

  let open = false, filter = 'all', focusBack = null, focusSig = null;
  // sigOf names a control well enough to find it once its part of the page is drawn anew while the
  // list is open (the rail redraws as a space being made comes and goes): its host's id, its tag, its
  // data; backTo is that control, or the one drawn in its place
  const sigOf = el => { const host = el && el.parentElement && el.parentElement.closest('[id]'); return el ? { host: host ? host.id : '', tag: el.tagName, data: JSON.stringify({ ...el.dataset }) } : null; };
  function backTo(was, sig) {
    if (was && was.isConnected) return was;
    if (!sig || sig.data === '{}') return null;
    const root = (sig.host && document.getElementById(sig.host)) || document;
    return [...root.getElementsByTagName(sig.tag)].find(el => JSON.stringify({ ...el.dataset }) === sig.data) || null;
  }
  // Clear all's rows leave at once: hidden here until its hold (whose hold.hides names them) is read
  const clearing = new Set();
  // shown is the list's sections (CB.activity.sections(), contract section 6) less what Clear all took
  const shown = () => {
    const secs = A() && A().sections ? A().sections() : NONE, keep = rows => (rows || []).filter(r => !clearing.has(r.id));
    return { pending: keep(secs.pending), running: keep(secs.running), fresh: keep(secs.fresh), earlier: keep(secs.earlier) };
  };
  const byId = id => records().find(r => r.id === id) || null;

  // here is the workspace shown, or null while a top view covers it (Home, the Board, the Grid, a tab's view)
  const covered = () => ['dash', 'tabview', 'overview'].some(id => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden') && el.offsetWidth > 0; });
  const active = () => (CB.ws && typeof CB.ws.active === 'function' ? CB.ws.active() : null);
  const here = () => (covered() ? null : active());

  // ---- the bell

  const ICON = () => (CB.icon ? CB.icon('bell') : '');
  const tipOf = s => `${s.title} (⌥N)`;
  // Clear all clears through a hold (CB.notify.hold); without one it stays in sight, off, and says why
  const NO_UNDO = 'Clear all is off here: it clears with 5 seconds to undo, and this page cannot give them';
  // buttonHTML is a bell as it stands now, for a navigation that draws its foot (rail.js, wstree.js)
  function buttonHTML(cls = '') {
    const s = U.state(shown(), open);
    const on = [s.running && 'data-running', s.running && 'data-spins', s.unread && 'data-unread', s.failed && 'data-failed', (s.running || s.unread || s.failed) && 'data-on'].filter(Boolean).join(' ');
    return `<button class="ib bell ${cls}" type="button" data-bell aria-haspopup="dialog" aria-expanded="${open}" aria-controls="bellPop" aria-keyshortcuts="Alt+N" aria-label="${esc(s.label)}" data-tip="${esc(tipOf(s))}" ${on}>`
      + `${ICON()}${s.running ? RING : ''}<span class="bell-n" aria-hidden="true">${esc(s.n)}</span><span class="bell-fail-mark" aria-hidden="true"></span></button>`;
  }
  // RING is the loading spinner round the bell, in the bell only while a job runs. A spinner in a
  // button says it is at work (busy.js), so the bell says it spins (data-spins) exactly while it has
  // its ring, which the busy guard then lets it rest with; the ring leaving fades as a plain circle
  // (bell-ring-out, no spinner), so no spinner is ever in the bell without data-spins.
  const RING = '<span class="ld-spin bell-ring" aria-hidden="true"></span>';
  function ring(b, on) {
    const r = $('.bell-ring.ld-spin', b);
    b.toggleAttribute('data-spins', on);
    if (on && !r) {
      b.insertAdjacentHTML('beforeend', RING);
      // it comes in ink, never see-through (a spinner at rest must be drawn: the busy guard): its
      // leading edge eases from the track's faint colour to the ring's (CB.motion.tint)
      const n = $('.bell-ring.ld-spin', b);
      if (CB.motion && CB.motion.tint) CB.motion.tint(n, { borderTopColor: getComputedStyle(n).borderBottomColor });
    } else if (!on && r) {
      r.classList.replace('ld-spin', 'bell-ring-out');
      if (CB.motion && CB.motion.leave) CB.motion.leave(r, null, { dy: 0, grow: false }); else r.remove();
    }
  }
  // syncBells sets every bell in the page to the state now
  function syncBells() {
    const s = U.state(shown(), open);
    for (const b of $$('[data-bell]')) {
      b.toggleAttribute('data-running', s.running > 0);
      ring(b, s.running > 0);
      b.toggleAttribute('data-unread', s.unread > 0);
      b.toggleAttribute('data-failed', s.failed > 0);
      b.toggleAttribute('data-on', !!(s.running || s.unread || s.failed));
      b.setAttribute('aria-expanded', String(open));
      b.setAttribute('aria-label', s.label);
      b.dataset.tip = tipOf(s);
      const n = $('.bell-n', b);
      if (n && n.textContent !== s.n) n.textContent = s.n;
    }
  }
  const bellShown = () => $$('[data-bell]').find(b => b.getClientRects().length > 0 && !b.closest('.hidden, [hidden]')) || null;

  // ---- the list

  let pop = null, body = null, live = null;
  const paused = new Set();
  // resume lets every hold this list paused count on, but those still shown (kept)
  function resume(kept = null) {
    for (const id of [...paused]) {
      if (kept && kept.has(id)) continue;
      paused.delete(id);
      if (A()) A().pause(id, false);
    }
  }
  // holds says Clear all can be offered: it is a hold of CB.notify's
  const holds = () => !!(CB.notify && typeof CB.notify.hold === 'function');
  // clearable is what Clear all clears: the ended rows the list shows, New and Earlier, the filter's alone
  const clearable = () => U.named(shown(), filter === 'here' ? active() : null).filter(([n]) => n === 'New' || n === 'Earlier').flatMap(([, rows]) => rows);
  function build() {
    if (pop) return;
    pop = document.createElement('div');
    pop.id = 'bellPop';
    pop.className = 'bell-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Notifications');
    pop.setAttribute('data-own-keys', '');
    pop.tabIndex = -1;
    pop.hidden = true;
    pop.innerHTML = `<div class="bl-head"><b>Notifications</b><span class="bl-sp"></span>
        <span class="bl-filter" role="radiogroup" aria-label="Show"><button type="button" role="radio" data-f="all" aria-checked="true" tabindex="0">All</button><button type="button" role="radio" data-f="here" aria-checked="false" tabindex="-1"></button></span>
        <button type="button" class="bl-act bl-clear" data-a="clearall" title="Clears New and Earlier. Running and Pending stay. 5 seconds to undo.">Clear all</button></div>
      <div class="bl-body"></div>
      <div class="bl-foot"><span>Kept 7 days or 100 rows</span><span class="bl-sp"></span><span class="bl-keys"><kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd> <kbd>Del</kbd> <kbd>Esc</kbd></span></div>`;
    body = $('.bl-body', pop);
    if (window.wordclip) wordclip.watch(body); // a row's words cut where a word ends (wordclip.js)
    live = Object.assign(document.createElement('div'), { className: 'sr-only', id: 'bellSaid' });
    live.setAttribute('aria-live', 'polite');
    document.body.append(pop, live);
    pop.addEventListener('click', onClick);
    pop.addEventListener('keydown', onKey);
    // the pointer resting on a counting row pauses its hold (30 s at most, on the server's clock);
    // paused keeps which, so closing the list or the row going lets them count on (resume)
    const rest = on => e => {
      const r = e.target.closest && e.target.closest('.bl-row[data-state="held"]');
      if (!r || e.target !== r || !A()) return;
      if (on) paused.add(r.dataset.id); else paused.delete(r.dataset.id);
      A().pause(r.dataset.id, on);
    };
    pop.addEventListener('mouseenter', rest(true), true);
    pop.addEventListener('mouseleave', rest(false), true);
  }

  // hear says text once in the list's live region (the alerts' own are CB.notify's)
  function hear(text) {
    build();
    live.textContent = '';
    setTimeout(() => { live.textContent = text; }, 30);
  }

  // cdHTML is a hold's countdown: a ring that empties with its second in it, or under reduced motion
  // the number alone
  function cdHTML(r, t) {
    const sec = U.seconds(r, t), frac = Math.min(1, U.left(r, t) / HOLD_MS);
    if (reduced()) return `<span class="bl-cd bl-num">${sec} s</span>`;
    const R = 8, c = 2 * Math.PI * R;
    return `<span class="bl-cd"><svg viewBox="0 0 20 20" aria-hidden="true"><circle class="bl-tr" cx="10" cy="10" r="${R}"/><circle class="bl-fg" cx="10" cy="10" r="${R}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - frac)).toFixed(2)}"/></svg><span>${sec}</span></span>`;
  }
  function markHTML(r, t) {
    if (U.pending(r)) return cdHTML(r, t);
    if (U.running(r)) return '<span class="ld-spin" data-size="s"></span>';
    if (r.state === 'failed') return '<span class="bl-fail-mark"></span>';
    if (!r.seen) return '<span class="bl-u"></span>';
    return r.auto ? '<span class="bl-au">↻</span>' : '<span class="bl-ok">✓</span>';
  }
  function whenOf(r, t) {
    if (U.running(r)) return r.state === 'running' && r.at ? U.clock(t - r.at) : '';
    return U.ended(r) ? U.ago(U.at(r), t) : '';
  }
  const smallOf = r => (U.pending(r) ? (r.hold && r.hold.paused ? 'paused' : 'goes out at 0') : U.running(r) ? U.step(r) : r.auto && U.ended(r) ? 'by itself' : '');

  function rowHTML(r) {
    const t = now(), act = U.action(r, t), done = U.ended(r);
    const cls = (done && r.seen ? ' bl-read' : '') + (r.state === 'failed' ? ' bl-fail' : '');
    // a job that cannot stop now keeps Stop's place, off, "Can't stop" (w127b)
    const stuck = !act && U.running(r) && r.kind === 'job';
    const acts = act ? `<button type="button" class="bl-act${U.pending(r) || (done && !r.seen) ? ' bl-out' : ''}" data-a="${act.a}">${esc(act.label)}</button>`
      : stuck ? '<button type="button" class="bl-act" data-a="stop" disabled title="It can\'t be stopped now">Can\'t stop</button>' : '';
    const small = smallOf(r);
    const why = r.also ? `<span class="bl-why">${esc(r.also)}</span>` : '';
    // an ended row's ✕ takes its time's place on hover or focus
    // a row still going keeps the ✕'s place, off (w127b)
    const when = `<span class="bl-wt">${esc(whenOf(r, t))}</span>` + (done ? '<button type="button" class="bl-act bl-x" data-a="clear" aria-label="Clear this notification" title="Clear (Delete)">✕</button>'
      : '<button type="button" class="bl-act bl-x" data-a="clear" disabled aria-label="Clear this notification: still going" title="Still going: clear it once it ends">✕</button>');
    return `<div class="bl-row${cls}" role="listitem" tabindex="-1" data-id="${esc(r.id)}" data-state="${esc(r.state)}" title="${esc(r.text + (r.also ? ' · ' + r.also : ''))}" aria-label="${esc(U.say(r, t))}">`
      + `<span class="bl-mk" aria-hidden="true">${markHTML(r, t)}</span><span class="bl-k wclip">${esc(r.key)}</span><span class="bl-t wclip">${esc(r.text)}${small ? ` <small>· ${esc(small)}</small>` : ''}</span><span class="bl-w">${when}</span><span class="bl-acts">${acts}</span>${why}</div>`;
  }

  function listHTML() {
    const secs = U.named(shown(), filter === 'here' ? active() : null);
    if (!secs.length) return '<div class="bl-empty"><b>Nothing running, nothing new</b>Work you start and what it ends with show here.</div>';
    return secs.map(([name, rows]) => `<div class="bl-sec" role="group" aria-label="${name}"><div class="bl-sec-h" aria-hidden="true">${name}${rows.length > 3 ? ` <span>${rows.length}</span>` : ''}</div><div role="list">${rows.map(rowHTML).join('')}</div></div>`).join('');
  }

  // draw draws the list again where it changed, its rows sliding to their new places (CB.motion); the
  // focus stays on the row (or its button) it was on, or goes to the row that took its place
  let drawn = '';
  function draw() {
    syncBells();
    if (!open || !pop) return;
    const f = document.activeElement, row = f && f.closest ? f.closest('.bl-row') : null;
    const at = row ? $$('.bl-row', body).indexOf(row) : -1;
    const focusId = row && pop.contains(row) ? row.dataset.id : null, focusAct = focusId && f !== row && f.dataset ? f.dataset.a : null;
    const html = listHTML();
    if (html !== drawn) {
      const put = () => { body.innerHTML = html; };
      if (CB.motion && CB.motion.move) CB.motion.move(body, put, el => el.dataset.id, { selector: '.bl-row' }); else put();
      drawn = html;
      if (focusId) {
        const r = $(`.bl-row[data-id="${CSS.escape(focusId)}"]`, body), left = $$('.bl-row', body);
        const t = r ? (focusAct && $(`[data-a="${focusAct}"]`, r)) || r : left[Math.min(at, left.length - 1)] || pop;
        t.focus({ preventScroll: true });
      }
    }
    if (paused.size) resume(new Set($$('.bl-row[data-state="held"]', body).map(r => r.dataset.id)));
    const ws = active(), name = (ws && (ws.key || (ws.path || '').split('/').pop())) || 'This workspace';
    const hereBtn = $('[data-f="here"]', pop);
    if (hereBtn.textContent !== name) hereBtn.textContent = name;
    for (const b of $$('.bl-filter [role="radio"]', pop)) { const on = b.dataset.f === filter; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; }
    const clear = $('.bl-clear', pop), n = clearable().length;
    clear.disabled = !n || !holds();
    clear.title = !holds() ? NO_UNDO : n ? `Clears the ${n} notification${n === 1 ? '' : 's'} shown in New and Earlier. Running and Pending stay. 5 seconds to undo.` : 'Nothing shown in New or Earlier to clear';
    place();
  }

  // place puts the list beside the navigation, its foot 8px over the status bar, or under 640px across
  // the window's foot
  function place() {
    if (!pop) return;
    const bar = document.getElementById('statusbar'), r = bar && bar.offsetHeight ? bar.getBoundingClientRect() : null;
    const foot = r ? innerHeight - r.top + 8 : 8;
    const narrow = innerWidth < 640;
    pop.classList.toggle('bl-sheet', narrow);
    pop.style.bottom = foot + 'px';
    if (narrow) { pop.style.left = '8px'; pop.style.maxHeight = `min(72vh, ${innerHeight - foot - 8}px)`; return; }
    const b = bellShown(), nav = b && (b.closest('#wsnav') || b.closest('.rail'));
    pop.style.left = ((nav ? nav.getBoundingClientRect().right : b ? b.getBoundingClientRect().right : 0) + 6) + 'px';
    pop.style.maxHeight = `${Math.min(560, innerHeight - foot - 32)}px`;
  }

  // ---- opening and closing: neither changes anything

  // slide is how the list comes and goes: 6px toward the navigation, or a sheet 8px down
  const slide = () => (pop.classList.contains('bl-sheet') ? { dy: 8, grow: false } : { axis: 'x', dy: -6, grow: false });

  function setOpen(on, viaKey = false) {
    if (on === open) return;
    build();
    open = on;
    if (on) {
      focusBack = document.activeElement;
      focusSig = sigOf(focusBack);
      drawn = '';
      pop.hidden = false;
      draw();
      if (CB.motion && CB.motion.enter) CB.motion.enter(pop, slide());
      const n = U.state(shown()).unread;
      hear(`Notifications, ${n ? n + ' new' : 'nothing new'}`);
      if (viaKey) { const r = $('.bl-row', body); (r || pop).focus({ preventScroll: true }); }
    } else {
      // it leaves the way it came: a copy of it goes while the list itself is shut at once
      if (CB.motion && CB.motion.leave) {
        const ghost = pop.cloneNode(true);
        ghost.removeAttribute('id');
        ghost.removeAttribute('role');
        pop.after(ghost);
        CB.motion.leave(ghost, null, slide());
      }
      pop.hidden = true;
      resume();
      syncBells();
      const back = backTo(focusBack, focusSig);
      focusBack = null;
      focusSig = null;
      if (pop.contains(document.activeElement) || document.activeElement === document.body) {
        if (back && back.isConnected && back.getClientRects().length) back.focus({ preventScroll: true });
        else { const b = bellShown(); if (b) b.focus({ preventScroll: true }); }
      }
    }
    // the hold bar and the pills step aside while the list is open (CB.notify)
    CB.emit('bell', { open });
    tick();
  }

  // ---- what a row does

  const seen = ids => { const fresh = ids.filter(id => { const r = byId(id); return r && U.ended(r) && !r.seen; }); if (fresh.length && A()) A().seen(fresh); };
  // goTo opens where a record goes, and marks it seen: a job's dialog or place, any other record's go
  // (CB.activity.open)
  const goTo = r => A().open(r.id);

  function act(a, r) {
    if (!r || !A()) return;
    switch (a) {
      case 'undo': A().undo(r.id); break;
      case 'stop': A().stop(r.id); break;
      case 'retry': seen([r.id]); A().retry(r.id); break;
      case 'open': setOpen(false); goTo(r); return;
      case 'clear': A().forget([r.id]); break;
    }
    draw();
  }

  // a click on a row is its own action: a running job's dialog comes back, a failed job's dialog shows,
  // a done one opens where it went; any other ended row is seen
  function rowClick(r) {
    if (!r || U.pending(r)) return;
    if (U.running(r)) { if (r.kind === 'job') { setOpen(false); goTo(r); } return; }
    const a = U.action(r, now());
    if (r.state === 'done' && a && a.a === 'open') { act('open', r); return; }
    if (r.state === 'failed' && r.kind === 'job') { setOpen(false); goTo(r); return; }
    seen([r.id]);
    draw();
  }

  function onClick(e) {
    const f = e.target.closest('[data-f]');
    if (f) { filter = f.dataset.f; draw(); return; }
    const b = e.target.closest('[data-a]');
    if (b && b.disabled) return; // an off act's click does nothing, nor opens its row
    if (b && b.dataset.a === 'clearall') { clearAll(); return; }
    const row = e.target.closest('.bl-row');
    if (!row) return;
    const r = byId(row.dataset.id);
    if (b) act(b.dataset.a, r); else rowClick(r);
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); return; }
    if (e.target.closest('.bl-filter')) return; // the radiogroup's arrows are seg.js's
    const rows = $$('.bl-row', body), cur = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.bl-row') : null, i = rows.indexOf(cur);
    const to = e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : e.key === 'ArrowUp' ? Math.max(0, i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : -1;
    if (to >= 0 && rows[to]) { e.preventDefault(); e.stopPropagation(); rows[to].focus(); rows[to].scrollIntoView({ block: 'nearest' }); return; }
    if (e.key === 'Enter' && cur && document.activeElement === cur) { e.preventDefault(); rowClick(byId(cur.dataset.id)); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && cur && document.activeElement === cur) {
      const r = byId(cur.dataset.id);
      if (!r || !U.ended(r)) return;
      e.preventDefault();
      act('clear', r);
    }
  }

  // ---- Clear all: a hold like any other (contract section 6). It clears what the list shows (with a
  // workspace picked, that workspace's rows alone); its rows leave at once; its hold, in Pending with
  // Undo, hides them in every tab, and the server forgets them at 0. Without CB.notify.hold it is not
  // offered.

  async function clearAll() {
    const gone = clearable().map(r => r.id);
    if (!gone.length || !holds()) return null;
    for (const id of gone) clearing.add(id);
    draw();
    const n = gone.length, words = `${n} notification${n === 1 ? '' : 's'}`;
    const out = await Promise.resolve(CB.notify.hold({ key: '', text: `Clearing ${words}`, done: `Cleared ${words}`, hides: gone, keep: false, commit: { method: 'POST', url: '/api/activity/forget', body: { ids: gone } } }))
      .catch(() => ({ state: 'failed' }));
    for (const id of gone) clearing.delete(id);
    draw();
    return out;
  }

  // ---- time: countdowns and a running job's clock move by the server's clock (never read out)

  let ticker = 0;
  function tick() {
    const need = open && U.listed(shown()).length > 0;
    if (need && !ticker) ticker = setInterval(onTick, 250);
    if (!need && ticker) { clearInterval(ticker); ticker = 0; }
  }
  function onTick() {
    if (open && pop) {
      const t = now();
      for (const row of $$('.bl-row', body)) {
        const r = byId(row.dataset.id);
        if (!r) continue;
        if (U.pending(r)) { const mk = $('.bl-mk', row), html = markHTML(r, t); if (mk.innerHTML !== html) mk.innerHTML = html; }
        const w = U.ended(r) ? $('.bl-wt', row) : $('.bl-w', row), text = whenOf(r, t);
        if (w && w.textContent !== text) w.textContent = text;
      }
    }
    tick();
  }

  // ---- seen where you are: arriving at a place, or being there as a record ends

  // markHere marks what ended about the workspace shown: every record of its key (on the server, those
  // this tab has not read yet too), and what is about its place but has no key
  function markHere(ws) {
    if (!A()) return;
    if (ws.key) A().seen({ key: ws.key });
    const ids = shown().fresh.filter(r => r.key !== ws.key && U.about(r, ws)).map(r => r.id);
    if (ids.length) A().seen(ids);
  }
  let wasHere = '';
  function arrived() {
    const ws = here(), sig = ws ? ws.path : '';
    if (sig === wasHere) return;
    wasHere = sig;
    if (ws) markHere(ws);
  }
  // bornUnseen are the records CONTRACT 5 has born unseen and counted wherever you are: a fail note,
  // anything that ended failed (a job too, in the workspace shown: it counts until you act on it),
  // an auto record, and a job: a job is watched only while its dialog is open (jobs.js marks that
  // end seen), so one sent to the background lands on its pill and here, in its own workspace too.
  // Seen as it ends where you are is for any other end that went well.
  const bornUnseen = r => r.kind === 'fail' || r.state === 'failed' || !!r.auto || r.kind === 'job';
  function changed(d) {
    const ws = here();
    if (ws && A() && document.visibilityState === 'visible') {
      const ids = ((d && d.ended) || []).filter(r => U.ended(r) && !r.seen && !bornUnseen(r) && U.about(r, ws)).map(r => r.id);
      if (ids.length) A().seen(ids);
    }
    for (const id of [...clearing]) if (records().some(r => U.pending(r) && ((r.hold || {}).hides || []).includes(id))) clearing.delete(id);
    draw();
    tick();
  }

  // ---- keys and pointer

  CB.chords.push({
    match: e => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyN',
    run: () => setOpen(!open, true),
  });
  // Esc closes the list wherever the focus is (on the bell after a click, say)
  CB.chords.push({
    match: e => open && e.key === 'Escape' && !e.altKey && !e.ctrlKey && !e.metaKey && !document.querySelector('.modal') && !(pop && pop.contains(e.target)),
    run: () => setOpen(false),
  });
  CB.help.push(['Alt+N', 'Notifications: what runs, what ended, what waits to go out (again: close)']);

  // a click on any bell opens or closes the list (by keyboard, its focus goes in); a press outside closes it
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-bell]');
    if (b) { e.preventDefault(); setOpen(!open, e.detail === 0); }
  });
  document.addEventListener('mousedown', e => {
    if (open && !e.target.closest('#bellPop, [data-bell], .toast-item')) setOpen(false);
  }, true);

  CB.on('activity', changed);
  for (const ev of ['workspace', 'tab', 'dash', 'overview', 'ready']) CB.on(ev, () => { arrived(); if (open) draw(); });
  addEventListener('resize', () => { if (open) place(); });

  CB.bell = {
    buttonHTML, open: () => setOpen(true), close: () => setOpen(false), toggle: viaKey => setOpen(!open, !!viaKey),
    isOpen: () => open, draw, clearAll,
  };
  syncBells();
})();
