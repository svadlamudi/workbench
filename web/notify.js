// notify.js: CB.notify, the one way the page tells you something passing (design/activity/CONTRACT.md
// sections 5, 7 and 9). Five kinds, and the kind decides the words' lifetime and place, never the
// call site:
//   hold({ key, place, text, done, undone, also, go, commit: { method, url, body }, hides, keep })
//        nothing has left yet: it goes out at 0, on the server's clock → Promise<{ state, answer }>
//   undo({ key, place, text, undone, go, auto, undo: { method, url, body } | fn })   done already, 5 s of Undo
//   result({ key, place, text, also, go, auto })      what an action ended with
//   fail({ key, place, text, also, retry: { method, url, body } })   it did not work; stays until dismissed
//   say(text)                                         a passing word, this tab only
// Holds, undos, results and failures are records of the activity store, read through CB.activity and
// cb:activity; CB.notify keeps no list of its own. Until the server has that store (F1, F3) an in-tab
// stand-in (notifylocal.js) keeps them in this tab, for building and testing only: no reload, second
// tab or restart then.
//
// The bar (surface A): bottom centre over the status bar, where toasts were (#toast, app.css). A
// ring with its second, the ticket key, the words, Undo; three at most, newest lowest, then "N more",
// which opens the bell. The pointer resting on a hold, or the focus in it, pauses it (30 s at most,
// the server's cap). It steps aside while the bell's list is open (cb:bell): its Pending rows are the
// Undo there. ⌘Z takes back the newest hold or Undo, but not from an editor, a field or a terminal.
// Two live regions made at boot read each pill once: polite, and assertive for a failure. The bar
// never takes the focus. toast() is kept as say for the call sites not converted yet.
(() => {
  const U = notifyutil;
  const MAC = /Mac|iP(hone|ad)/.test(navigator.platform || '');
  const UNDO_KEY = MAC ? 'Command Z' : 'Control Z', UNDO_KBD = MAC ? '⌘Z' : 'Ctrl+Z';
  const X = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const RING = '<span class="rg" aria-hidden="true"><svg viewBox="0 0 20 20"><circle class="t" cx="10" cy="10" r="8"/><circle class="p" cx="10" cy="10" r="8" pathLength="1" transform="rotate(-90 10 10)"/></svg><b class="dg"></b></span>';
  const MARK = { done: '<span class="mk done" aria-hidden="true">✓</span>', fail: '<span class="mk fail" aria-hidden="true"><i>✕</i></span>', undone: '<span class="mk undone" aria-hidden="true">↶</span>' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const visible = () => document.visibilityState !== 'hidden';
  const reduced = () => !!(window.CB && CB.motion && CB.motion.reduced && CB.motion.reduced());

  // ---------------------------------------------------------------- the store: the server's, or this tab's

  async function send(method, url, body) {
    const res = await fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch { /* no body */ }
    return { status: res.status, ok: res.ok, json };
  }

  // serverStore is CB.activity (o-board) with the routes of holds, undos and notes (b8deep)
  const serverStore = A => ({
    all: () => A.all(),
    now: () => A.now(),
    async make(what, body) { const r = await send('POST', '/api/activity/' + what, body); if (!r.ok || !r.json) throw new Error((r.json && r.json.error) || 'Workbench did not take it'); return r.json.record; },
    async takeBack(rec) {
      const r = rec.kind === 'hold' ? await send('DELETE', '/api/activity/holds/' + encodeURIComponent(rec.id)) : await send('POST', `/api/activity/${encodeURIComponent(rec.id)}/undo`);
      return { ok: r.ok, record: r.json && r.json.record };
    },
    pause: (id, on) => A.pause(id, on),
    seen: ids => A.seen(ids),
    retry: id => A.retry(id),
  });

  // store is the one seam: the server's activity store when CB.activity is there, else the in-tab
  // stand-in (notifylocal.js), which goes once the server has holds, undos and notes. No call site
  // knows which it has.
  const NONE = { local: true, all: () => [], now: () => Date.now(), make: () => Promise.reject(new Error('Workbench has no activity store here')), takeBack: async () => ({ ok: false }), pause() {}, seen() {}, retry() {} };
  const store = () => (window.CB && CB.activity && typeof CB.activity.all === 'function' ? serverStore(CB.activity) : window.notifyLocal || NONE);

  // ---------------------------------------------------------------- what this tab shows

  const pills = [];          // this tab's own: say, an Undo of a view setting, results, failures, ends
  const mine = new Map();    // record id → { resolve, undone, done } of the holds and undos this tab made
  const onBar = new Set();   // ids of records drawn on this tab's bar, for "it ended on its own bar"
  const raised = [];         // { kind, key, text, at } of the results and failures this tab raised
  let bellOpen = false;
  let pillN = 0;
  const raisedHere = r => raised.some(x => x.kind === r.kind && x.key === (r.key || '') && x.text === r.text && Date.now() - x.at < 60000);

  const pill = p => {
    const at = Date.now(), id = p.id || 'p' + at.toString(36) + (++pillN);
    // the same thing said again renews its pill; a passing word takes the place of the one before
    const was = pills.findIndex(x => x.id === id || (p.kind === 'say' && x.kind === 'say'));
    if (was >= 0) pills.splice(was, 1);
    const it = { ...p, id, at, until: U.LIFE[p.kind] ? at + U.LIFE[p.kind] : 0 };
    pills.push(it);
    announce(it);
    draw();
    return it;
  };
  const unpill = id => { const i = pills.findIndex(p => p.id === id); if (i >= 0) { pills.splice(i, 1); draw(); } };

  // ---- the live regions: made at boot, each pill read once
  let polite = null, assertive = null;
  function regions() {
    if (polite && polite.isConnected) return;
    const make = (id, live) => { const el = document.getElementById(id) || Object.assign(document.createElement('div'), { id }); el.className = 'sr-only'; el.setAttribute('aria-live', live); el.setAttribute('role', live === 'assertive' ? 'alert' : 'status'); if (!el.isConnected) document.body.appendChild(el); return el; };
    polite = make('notifyPolite', 'polite');
    assertive = make('notifyAssertive', 'assertive');
  }
  function speak(words, urgent) {
    if (!document.body) return;
    regions();
    const el = urgent ? assertive : polite;
    el.textContent = '';
    setTimeout(() => { el.textContent = words; }, 30); // emptied first, so the same words are read again
  }
  function announce(x) {
    const r = x.record || {};
    const kind = x.kind === 'end' ? 'result' : x.kind === 'toast' ? (x.tone === 'error' ? 'fail' : 'result') : x.kind;
    const secs = (kind === 'hold' || kind === 'undo') && x.record ? U.ring(r, store().now()).secs : 0;
    speak(U.spoken({ kind, key: x.key || r.key || '', text: x.text || r.text || '', secs, undoKey: UNDO_KEY }), kind === 'fail');
  }

  // ---- desktop: a failure while the tab is hidden (an ask's is setup.js's)
  function desktop(text, key) {
    if (visible() || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (window.CB && CB.prefs && CB.prefs.get('notify.desktop', true) === false) return;
    try { const n = new Notification((key ? key + ': ' : '') + text, { tag: 'workbench-fail' }); n.onclick = () => window.focus(); } catch { /* not allowed here */ }
  }

  // ---------------------------------------------------------------- the calls

  // stored is what a record keeps of a call's go or retry: a view and its args, or a request; a
  // function (run) stays with the pill of the tab that made it
  const goOf = go => (go && (go.view || go.label) ? { label: go.label || '', view: go.view || '', args: go.args || null } : null);
  const reqOf = q => (q && typeof q === 'object' && q.url ? { method: q.method || 'POST', url: q.url, body: q.body } : null);

  // hold answers once it ends: { state: 'done' | 'undone' | 'failed', answer: { status, body } }; its
  // cancel() takes it back, as its Undo does (for a surface that offers its own Undo in place)
  function hold(o = {}) {
    const S = store();
    let id = '', early = false;
    const out = new Promise(resolve => {
      S.make('holds', { key: o.key || '', place: o.place || null, text: o.text, also: o.also || '', done: o.done || o.text, go: goOf(o.go), commit: reqOf(o.commit), hides: o.hides || [], keep: o.keep !== false })
        .then(r => {
          id = r.id;
          mine.set(r.id, { resolve, undone: o.undone || '', done: o.done || '', go: o.go || null });
          announce({ kind: 'hold', record: r });
          draw();
          if (early) out.cancel();
        })
        .catch(err => { fail({ key: o.key, text: 'Not sent: ' + (err && err.message || err) }); resolve({ state: 'failed', answer: null }); });
    });
    out.cancel = () => {
      if (!id) { early = true; return; }
      const r = store().all().find(x => x.id === id);
      if (r && U.counting(r, store().now())) takeBack({ record: r });
    };
    return out;
  }

  // undo answers { state: 'undone' } once its Undo ran, or { state: 'done' } once its time is up; a
  // function (a view setting) makes no record: a pill with Undo in this tab only
  function undo(o = {}) {
    return new Promise(resolve => {
      const expire = () => setTimeout(() => resolve({ state: 'done' }), U.LIFE.undo + 50);
      if (typeof o.undo === 'function') {
        const it = pill({ kind: 'undo', key: o.key || '', text: o.text, undone: o.undone || '', undo: () => { o.undo(); resolve({ state: 'undone' }); }, go: o.go || null });
        setTimeout(() => unpill(it.id), U.LIFE.undo);
        expire();
        return;
      }
      store().make('undos', { key: o.key || '', place: o.place || null, text: o.text, undone: o.undone || '', go: goOf(o.go), auto: !!o.auto, undo: reqOf(o.undo) })
        .then(r => { mine.set(r.id, { resolve, undone: o.undone || '', go: o.go || null }); if (!o.auto) announce({ kind: 'undo', record: r }); draw(); expire(); })
        .catch(() => resolve({ state: 'done' }));
    });
  }

  function result(o = {}) {
    const seen = visible() && !o.auto;
    raised.push({ kind: 'result', key: o.key || '', text: o.text, at: Date.now() });
    store().make('notes', { kind: 'result', key: o.key || '', place: o.place || null, text: o.text, also: o.also || '', go: goOf(o.go), auto: !!o.auto, seen }).catch(() => {});
    if (!o.auto) pill({ kind: 'result', key: o.key || '', text: o.text, also: o.also || '', go: o.go || null });
  }

  // fail stays until acted on; retry is a request (kept with its record) or a function (this tab's
  // pill only). It answers { close(), gone }: gone resolves how the pill went ('retry', 'go',
  // 'dismiss' or 'close'), for a failure whose ✕ means more than the pill
  function fail(o = {}) {
    raised.push({ kind: 'fail', key: o.key || '', text: o.text, at: Date.now() });
    let went;
    const gone = new Promise(r => { went = r; });
    const it = pill({ kind: 'fail', key: o.key || '', text: o.text, also: o.also || '', retry: o.retry || null, go: o.go || null, failNote: o, went, id: o.id ? 'fail-' + o.id : undefined });
    store().make('notes', { kind: 'fail', key: o.key || '', place: o.place || null, text: o.text, also: o.also || '', go: goOf(o.go), retry: reqOf(o.retry), seen: false })
      .then(r => { it.record = r; }).catch(() => {});
    desktop(o.text, o.key);
    return { close: () => { if (pills.includes(it)) { unpill(it.id); went('close'); } }, gone };
  }

  function say(text) {
    const it = pill({ kind: 'say', text: String(text == null ? '' : text) });
    setTimeout(() => unpill(it.id), U.LIFE.say);
    return it;
  }

  // ---------------------------------------------------------------- ends: the store's records moving on

  const over = new Map(); // id → the end this tab has drawn already, so one told twice is drawn once
  function ended(records) {
    for (const r of records || []) {
      if (over.get(r.id) === r.state) continue;
      over.set(r.id, r.state);
      if (over.size > 500) over.delete(over.keys().next().value);
      const m = mine.get(r.id), drawn = onBar.has(r.id);
      onBar.delete(r.id);
      if (m && (r.state === 'done' || r.state === 'failed' || r.state === 'undone')) {
        mine.delete(r.id);
        m.resolve({ state: r.state, answer: r.hold ? r.hold.answer : null });
      }
      if (r.state === 'undone') {
        if (m && m.saidUndone) pill({ kind: 'said', mark: 'undone', key: r.key, text: m.saidUndone, id: 'said-' + r.id });
        continue; // a tombstone: every other tab drops its bar and says nothing
      }
      // a hold or an undo that ends on this tab's bar, watched, is seen; a failure is not (it counts
      // in the bell until you act on it, a restart's "Not sent" too)
      if (drawn && visible() && (r.kind === 'hold' || r.kind === 'undo') && r.state !== 'failed') {
        store().seen([r.id]);
        if (r.state === 'done' && r.kind === 'hold') { const it = pill({ kind: 'said', mark: 'done', key: r.key, text: r.text, id: 'said-' + r.id }); setTimeout(() => unpill(it.id), U.LIFE.said); }
        continue;
      }
      if (drawn && r.state === 'failed') { const p = U.pillFor({ ...r, seen: false, auto: false }); if (p) { pill(p); desktop(r.text, r.key); } continue; }
      if ((r.kind === 'result' || r.kind === 'fail') && raisedHere(r)) continue; // this tab raised it, and said it
      const p = U.pillFor(r);
      if (!p) continue;
      pill(p);
      if (p.kind === 'end') setTimeout(() => unpill(p.id), U.LIFE.end);
      if (p.kind === 'fail') desktop(r.text, r.key);
    }
    draw();
  }

  // ---------------------------------------------------------------- taking back

  async function takeBack(x) {
    if (!x) return false;
    if (x.pill) { // an Undo of a view setting: this tab only
      unpill(x.pill.id);
      try { x.pill.undo(); } catch { /* its own */ }
      if (x.pill.undone) { const it = pill({ kind: 'said', mark: 'undone', key: x.pill.key, text: x.pill.undone }); setTimeout(() => unpill(it.id), U.LIFE.said); }
      return true;
    }
    const r = x.record, m = mine.get(r.id);
    if (m) m.saidUndone = r.kind === 'hold' ? (m.undone ? 'Not sent · ' + m.undone : 'Not sent') : (m.undone || 'Undone');
    const res = await store().takeBack(r);
    if (!res.ok && m) m.saidUndone = '';
    if (res.ok && !m) { const it = pill({ kind: 'said', mark: 'undone', key: r.key, text: r.kind === 'hold' ? 'Not sent' : 'Undone' }); setTimeout(() => unpill(it.id), U.LIFE.said); }
    // Undo and going out race on one lock: the loser hears 409 with the record as it now is
    if (!res.ok && res.record && res.record.state !== 'held' && res.record.state !== 'undone') say(r.kind === 'hold' ? 'Too late to undo: it went out' : 'Too late to undo');
    if (res.record && res.record.state !== 'held' && store().local !== true) ended([res.record]);
    draw();
    return res.ok;
  }

  // ---------------------------------------------------------------- the bar

  let host = null, ticker = 0;
  function box() {
    if (host && host.isConnected) return host;
    host = document.getElementById('toast');
    if (!host) { host = document.createElement('div'); host.id = 'toast'; document.body.appendChild(host); }
    host.className = 'toast nb-stack hidden';
    host.removeAttribute('role'); host.removeAttribute('aria-live'); // the live regions speak; the bar is seen
    host.addEventListener('click', onClick);
    host.addEventListener('pointerenter', onRest, true);
    host.addEventListener('pointerleave', onLeave, true);
    host.addEventListener('focusin', onRest);
    host.addEventListener('focusout', onLeave);
    return host;
  }

  // place puts the stack 8px over the status bar, centred on the work area (app.css anchors it; this
  // is the same for a browser without anchors)
  const ANCHORED = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('anchor-name: --a');
  const onTop = () => /(^|\s)pane-max-/.test((document.getElementById('app') || {}).className || '')
    || ['dash', 'tabview', 'overview'].some(id => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden') && el.offsetWidth > 0; });
  function place(b) {
    const centre = document.getElementById('center'), work = !!centre && centre.offsetWidth > 0 && !onTop();
    b.classList.toggle('on-bar', !work);
    if (ANCHORED) return;
    const bar = document.getElementById('statusbar'), r = bar && bar.offsetHeight ? bar.getBoundingClientRect() : null, c = work ? centre.getBoundingClientRect() : null;
    const pane = work && document.getElementById('bpanel'), under = pane && !pane.classList.contains('hidden') && pane.offsetHeight ? pane.getBoundingClientRect() : null;
    const left = c ? c.left : r ? r.left : 0, width = c ? c.width : r ? r.width : innerWidth;
    b.style.bottom = `${(under ? innerHeight - under.top : r ? innerHeight - r.top : 0) + 8}px`;
    b.style.left = `${left + width / 2}px`;
    b.style.maxWidth = `${Math.max(240, Math.min(560, width - 32))}px`;
  }

  const keyTyping = () => U.typing(document.activeElement);

  function actsOf(x, newest) {
    const r = x.record, p = x.pill;
    const kbd = newest && !keyTyping() ? ` <kbd>${UNDO_KBD}</kbd>` : '';
    const goBtn = go => (go && go.label ? `<button type="button" class="nb-act" data-nb="go">${esc(go.label)}</button>` : '');
    const undoBtn = `<button type="button" class="nb-undo" data-nb="undo" aria-keyshortcuts="${MAC ? 'Meta+Z' : 'Control+Z'}">Undo${kbd}</button>`;
    if (r && U.counting(r, store().now())) { const m = mine.get(r.id); return goBtn((m && m.go) || r.go) + undoBtn; }
    if (!p) return '';
    if (p.kind === 'undo') return goBtn(p.go) + undoBtn;
    const x2 = `<button type="button" class="nb-x" data-nb="x" aria-label="Dismiss" title="Dismiss">${window.CB && CB.icon ? CB.icon('x', 12) : X}</button>`;
    if (p.kind === 'toast') return p.actions.map((a, i) => `<button type="button" class="nb-act" data-nb="ta" data-i="${i}"${a.keys ? ` aria-keyshortcuts="${esc(a.keys)}"` : ''}${a.title ? ` title="${esc(a.title)}"` : ''}>${esc(a.label)}</button>`).join('')
      + (p.tone === 'error' ? '<button type="button" class="nb-act plain" data-nb="copy">Copy</button>' : '') + x2;
    if (p.kind === 'fail') return `${goBtn(p.go)}${p.retry || (p.record && p.record.can && p.record.can.retry) || p.action ? `<button type="button" class="nb-act" data-nb="retry">${esc(p.action || 'Try again')}</button>` : ''}<button type="button" class="nb-act plain" data-nb="copy">Copy</button>${x2}`;
    if (p.kind === 'result' || p.kind === 'end') return `${(p.go && p.go.label) || p.action ? `<button type="button" class="nb-act" data-nb="go">${esc((p.go && p.go.label) || p.action)}</button>` : ''}${x2}`;
    return '';
  }

  function leadOf(x) {
    const r = x.record, p = x.pill;
    if (p && p.kind === 'toast') return p.tone === 'error' ? MARK.fail : p.tone === 'success' ? MARK.done : '';
    if (r && U.counting(r, store().now())) return RING;
    if (!p) return '';
    if (p.kind === 'undo') return RING;
    if (p.kind === 'fail') return MARK.fail;
    if (p.kind === 'said') return MARK[p.mark] || '';
    if (p.kind === 'result' || p.kind === 'end') return MARK.done;
    return '';
  }

  function html(x, newest) {
    const src = x.pill || x.record, key = src.key || (x.record && x.record.key) || '';
    const also = src.also || (x.record && x.record.also) || '';
    const text = x.pill && x.pill.text != null ? x.pill.text : x.record.text;
    return `${leadOf(x)}${key ? `<b class="nk">${esc(key)}</b>` : ''}<span class="nb-w"><span class="nb-t">${esc(text)}</span>${also ? `<small>${esc(also)}</small>` : ''}</span>${actsOf(x, newest)}`;
  }

  function draw() {
    if (!document.body) return;
    const b = box(), S = store(), now = S.now();
    const { shown, more } = U.bar({ records: S.all(), pills: pills.filter(p => !p.until || p.until > Date.now() || p.kind === 'fail'), now, bellOpen });
    const newest = U.newestUndoable({ records: S.all(), pills, now });
    const keep = new Set(shown.map(x => x.id));
    for (const el of [...b.querySelectorAll(':scope > .nb')]) if (!keep.has(el.dataset.id)) {
      const M = window.CB && CB.motion;
      el.classList.add('nb-gone');
      if (M && M.leave && !reduced()) M.leave(el, null); else el.remove();
    }
    let before = null;
    for (const x of shown) {
      if (x.record) onBar.add(x.id);
      let el = b.querySelector(`:scope > .nb[data-id="${CSS.escape(x.id)}"]:not(.nb-gone)`);
      const inner = html(x, newest && newest.id === x.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'nb';
        el.dataset.id = x.id;
        el.innerHTML = inner;
        b.insertBefore(el, before ? before.nextSibling : b.firstChild);
        const M = window.CB && CB.motion;
        if (M && M.enter && !reduced()) M.enter(el, { dy: 6 });
      } else if (el.dataset.html !== inner) el.innerHTML = inner;
      el.dataset.html = inner;
      el.dataset.kind = x.pill ? x.pill.kind : x.record.kind;
      el.classList.toggle('paused', !!(x.record && x.record.hold && x.record.hold.paused));
      el.toggleAttribute('data-own-keys', !!(x.pill && x.pill.ownKeys));
      if (x.pill && x.pill.title) el.title = x.pill.title;
      before = el;
    }
    let m = b.querySelector(':scope > .nb-more');
    if (more) {
      if (!m) { m = Object.assign(document.createElement('button'), { type: 'button', className: 'nb-more', title: 'Opens the notifications' }); m.dataset.nb = 'more'; }
      m.textContent = `${more} more`;
      if (b.firstChild !== m) b.prepend(m); // above the pills: the oldest are the ones folded
    } else if (m) m.remove();
    b.classList.toggle('hidden', !shown.length);
    if (shown.length) place(b);
    tick();
    clearInterval(ticker);
    if (shown.some(x => (x.record && U.counting(x.record, now)) || (x.pill && x.pill.until))) ticker = setInterval(tick, 100);
  }

  // tick draws each countdown from until - now on the server's clock: the ring drains (not under
  // reduced motion: the second steps as text) and a pill whose time is up leaves
  function tick() {
    const b = host, S = store(), now = S.now(), still = reduced();
    if (!b) return;
    let gone = false;
    for (const el of b.querySelectorAll(':scope > .nb:not(.nb-gone)')) {
      const id = el.dataset.id, r = S.all().find(x => x.id === id), p = pills.find(x => x.id === id);
      const timed = r && U.counting(r, now) ? r : p && p.kind === 'undo' ? { kind: 'undo', until: p.until } : null;
      if (timed) {
        const g = U.ring(timed, now), dg = el.querySelector('.dg');
        el.style.setProperty('--nb-left', still ? '1' : String(g.left));
        if (dg && dg.textContent !== String(g.secs)) dg.textContent = String(g.secs);
        if (!g.secs && !g.paused) gone = true;
      } else if (p && p.until && p.until <= Date.now() && p.kind !== 'fail' && !el.matches(':hover')) gone = true;
      else if (r && !p && !U.counting(r, now)) gone = true;
    }
    if (gone) { const n = Date.now(); for (let i = pills.length - 1; i >= 0; i--) if (pills[i].until && pills[i].until <= n && pills[i].kind !== 'fail') pills.splice(i, 1); draw(); }
  }

  const itemOf = el => {
    const id = el && el.closest('.nb') && el.closest('.nb').dataset.id;
    if (!id) return null;
    const S = store(), r = S.all().find(x => x.id === id), p = pills.find(x => x.id === id);
    return { id, record: r && U.counting(r, S.now()) ? r : (p && p.record) || r || null, pill: p || null };
  };

  function onClick(e) {
    const t = e.target.closest('[data-nb]');
    if (!t) return;
    if (t.dataset.nb === 'more') { if (window.CB && CB.bell && CB.bell.open) CB.bell.open(); return; }
    const x = itemOf(t);
    if (!x) return;
    const act = t.dataset.nb, S = store();
    if (act === 'undo') takeBack(x.pill && x.pill.kind === 'undo' ? { pill: x.pill } : { record: x.record });
    else if (act === 'x') { unpill(x.id); if (x.pill && x.pill.went) x.pill.went('dismiss'); }
    else if (act === 'ta') { const p = x.pill, a = p.actions[+t.dataset.i]; unpill(x.id); p.went('action'); if (a && a.run) a.run(); }
    else if (act === 'copy') { const p = x.pill; navigator.clipboard && navigator.clipboard.writeText([(p.key ? p.key + ': ' : '') + p.text, p.also || p.title].filter(Boolean).join('\n')).catch(() => {}); t.textContent = 'Copied'; }
    else if (act === 'retry') {
      const p = x.pill;
      unpill(x.id);
      if (p.went) p.went('retry');
      if (p.record) S.seen([p.record.id]);
      if (typeof p.retry === 'function') p.retry();
      else if (p.record && (p.record.kind === 'hold' || !p.retry)) S.retry(p.record.id);
      else if (p.retry) send(p.retry.method || 'POST', p.retry.url, p.retry.body).then(r => { if (!r.ok) fail({ key: p.key, text: p.text, also: p.also, retry: p.retry }); });
    } else if (act === 'go') {
      const p = x.pill || {}, m = x.record && mine.get(x.record.id), go = p.go || (m && m.go) || (x.record && x.record.go) || (p.record && p.record.go);
      if (x.pill) unpill(x.id);
      if (p.went) p.went('go');
      if (p.record || (x.record && !x.pill)) S.seen([(p.record || x.record).id]);
      if (go && typeof go.run === 'function') go.run();
      else if (go && go.view && window.CB && CB.views && CB.views.show) CB.views.show(go.view, go.args);
    }
  }

  // the pointer resting on a hold, or the focus in it, pauses it; a passing pill stays meanwhile
  function onRest(e) { const x = itemOf(e.target); if (x && x.record && x.record.kind === 'hold' && x.record.state === 'held') store().pause(x.record.id, true); }
  function onLeave(e) {
    const x = itemOf(e.target);
    if (!x || !x.record || x.record.kind !== 'hold') return;
    const into = e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.nb');
    if (into && into.dataset.id === x.id) return;
    store().pause(x.record.id, false);
  }

  // ⌘Z takes back the newest hold or Undo, from any view but an editor, a field or a terminal
  function onKey(e) {
    if (e.key !== 'z' && e.key !== 'Z') return;
    if (!(MAC ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey || (MAC && e.ctrlKey)) return;
    if (U.typing(e.target) || U.typing(document.activeElement)) return;
    const S = store(), x = U.newestUndoable({ records: S.all(), pills, now: S.now() });
    if (!x) return;
    e.preventDefault();
    e.stopPropagation();
    takeBack(x);
  }

  function boot() {
    regions();
    box();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('cb:activity', e => { const d = e.detail || {}; if (d.ended && d.ended.length) ended(d.ended); else draw(); });
    document.addEventListener('cb:bell', e => { bellOpen = !!(e.detail && e.detail.open); draw(); });
    document.addEventListener('focusin', () => { if (host && !host.classList.contains('hidden')) draw(); });
    addEventListener('resize', () => { if (host && !host.classList.contains('hidden')) place(host); });
    for (const ev of ['cb:tab', 'cb:dash', 'cb:workspace', 'cb:pane', 'cb:pane-max']) document.addEventListener(ev, () => { if (host && !host.classList.contains('hidden')) place(host); });
    if (window.CB && Array.isArray(CB.help)) CB.help.push([UNDO_KBD, 'Take back the newest hold or Undo, but not in an editor, a field or a terminal']);
    draw();
  }

  // ---- the old primitives, until each call site says what it means with a kind (notify-core part 2):
  // CB.toast(msg, {tone, ms, title, tag, actions, ownKeys}) answers {el, closed, close()}, closed
  // resolving how it went ('action', 'timeout', 'dismiss' or 'replaced'); toastAction(msg, label, run,
  // ms) is one with an action. Each is a pill: a failure (tone error, or failure words with no action)
  // has the red mark and Copy and stays until dismissed; the same tag (its words by default) renews it;
  // the pointer resting on one keeps it
  function toastPill(msg, o = {}) {
    const text = String(msg == null ? '' : msg), actions = (o.actions || []).filter(a => a && a.label);
    const tone = o.tone === 'error' || (!actions.length && U.failed(text)) ? 'error' : o.tone === 'success' ? 'success' : '';
    const tag = o.tag || text;
    for (const was of pills.filter(x => x.kind === 'toast' && x.tag === tag)) { unpill(was.id); was.went('replaced'); }
    let settle, over = false;
    const closed = new Promise(r => { settle = r; });
    const went = how => { if (!over) { over = true; settle(how); } };
    const it = pill({ kind: 'toast', tone, tag, text, title: o.title || '', actions, ownKeys: !!o.ownKeys, went });
    const el = host && host.querySelector(`:scope > .nb[data-id="${CSS.escape(it.id)}"]`);
    const ms = o.ms == null ? (actions.length ? 6000 : 2600) : o.ms;
    const expire = () => {
      if (!pills.includes(it)) return;
      const now = host && host.querySelector(`:scope > .nb[data-id="${CSS.escape(it.id)}"]`);
      if (now && now.matches(':hover')) { setTimeout(expire, 250); return; }
      unpill(it.id);
      went('timeout');
    };
    if (tone !== 'error') setTimeout(expire, ms);
    return { el, closed, close: () => { if (pills.includes(it)) unpill(it.id); went('dismiss'); } };
  }
  window.toastAction = (msg, label, run, ms = 6000) => toastPill(msg, { actions: [{ label, run }], ms });

  const api = { hold, undo, result, fail, say, _store: store };
  const install = () => { if (window.CB) { window.CB.notify = api; window.CB.toast = toastPill; } };
  install();
  document.addEventListener('DOMContentLoaded', () => { install(); boot(); });
  if (document.readyState !== 'loading') boot();
  // toast() is the old name of say; a failure (failure words, or tone error) is a fail, as it was a
  // failure toast before
  window.toast = (text, ms, opts) => (U.failed(text) || (opts && opts.tone === 'error') ? fail({ text: String(text), also: (opts && opts.title) || '' }) : say(text));
})();
