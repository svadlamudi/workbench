'use strict';
// switchperf.js: the switch-timing recorder (CB.switchPerf), always on. Every workspace switch is
// timed from the click or key that made it to the moments switchperfutil.PHASES names: the header
// naming the target, the centre's first paint, cb:workspace-ready, and the shown terminal's socket
// open, first frame and catching up (terminal.js tells them as cb:term-perf). It keeps the long tasks
// (PerformanceObserver 'longtask', with Chrome's attribution), the long animation frames (their
// slowest scripts), the /api/ requests, and, from terminal.js, how busy the terminals of the other
// workspaces were before the click; the tab's age and the JS heap where Chrome tells it. Once the
// switch settles (switchperfutil.settled, at most CAP_MS) its line goes to POST /api/perf/switch by
// navigator.sendBeacon, off the switch's own work, and the last KEEP stay here for "Show switch
// timings" (palette), a read-only table of the last LISTED. The recorder adds no work to the switch
// itself: listeners, one frame callback, and a 100 ms check while a shown terminal catches up.
(() => {
  const U = switchperfutil;
  const CB = window.CB;
  const seen = { long: [], frames: [], requests: [] };
  const kept = [];
  let self = 0;      // ms the recorder spent on the main thread since the last record
  let input = null;  // the last click or key: {t, via}
  let last = (CB.ws && CB.ws.active && (CB.ws.active() || {}).path) || ''; // the workspace shown last
  let cur = null;    // the switch being timed
  let count = 0;     // switches since the page loaded

  // tally counts what a long-lived tab could pile up unseen: event listeners (net of those taken off;
  // those added before this script loaded and once-listeners that went are not told) and the elements
  // the page's observers watch (a disconnect takes its observer's off)
  const tally = { listeners: 0, observed: 0 };
  (() => {
    const E = EventTarget.prototype, add = E.addEventListener, del = E.removeEventListener;
    E.addEventListener = function (...a) { tally.listeners++; return add.apply(this, a); };
    E.removeEventListener = function (...a) { tally.listeners--; return del.apply(this, a); };
    const watching = new WeakMap();
    for (const O of [window.ResizeObserver, window.IntersectionObserver, window.MutationObserver]) {
      if (!O) continue;
      const P = O.prototype, ob = P.observe, un = P.unobserve, dis = P.disconnect;
      P.observe = function (...a) { watching.set(this, (watching.get(this) || 0) + 1); tally.observed++; return ob.apply(this, a); };
      if (un) P.unobserve = function (...a) { const n = watching.get(this) || 0; if (n) { watching.set(this, n - 1); tally.observed--; } return un.apply(this, a); };
      P.disconnect = function (...a) { tally.observed -= watching.get(this) || 0; watching.set(this, 0); return dis.apply(this, a); };
    }
  })();
  // counts is the page at a switch's click: its elements, listeners and observed elements, and the
  // terminals' own (terminal.js: terminals, renderers, the glyph atlas)
  const counts = t => ({ dom: document.getElementsByTagName('*').length, listeners: tally.listeners, observed: tally.observed, ...(t && t.counts ? t.counts() : {}) });

  // timed runs fn and counts its time as the recorder's own.
  const timed = fn => function (...a) { const t = performance.now(); try { return fn.apply(this, a); } finally { self += performance.now() - t; } };

  function observe(type, fn) {
    try { new PerformanceObserver(timed(l => { for (const e of l.getEntries()) fn(e); })).observe({ type, buffered: true }); } catch { /* not in this browser */ }
  }
  const attrOf = e => (e.attribution || []).map(a => [a.name, a.containerType, a.containerSrc || a.containerName].filter(x => x && x !== 'unknown').join(' ')).filter(Boolean).join('; ');
  observe('longtask', e => U.push(seen.long, { start: e.startTime, dur: e.duration, attr: attrOf(e) }));
  // a long frame: its scripts, longest first, each with the style and layout it forced (a script
  // that reads a size after a change waits for them), and the frame's own rendering (from renderStart)
  observe('long-animation-frame', e => U.push(seen.frames, {
    start: e.startTime, dur: e.duration, blocking: e.blockingDuration || 0, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0,
    scripts: [...(e.scripts || [])].sort((a, b) => b.duration - a.duration).slice(0, e.duration >= U.BIG_MS ? U.BIG_SCRIPTS : 3)
      .map(s => ({ src: U.where(s.sourceURL, s.sourceCharPosition), fn: s.sourceFunctionName || '', invoker: s.invoker || '', dur: Math.round(s.duration), layout: Math.round(s.forcedStyleAndLayoutDuration || 0) })),
  }));
  observe('resource', e => {
    if (!e.name.includes('/api/')) return;
    const sent = e.requestStart || 0; // 0 when the request never went out
    U.push(seen.requests, { path: U.apiPath(e.name), start: e.startTime, dur: e.duration, queued: sent ? sent - e.startTime : 0,
      server: sent && e.responseStart ? e.responseStart - sent : 0, bytes: e.transferSize || e.encodedBodySize || 0,
      parts: e.serverTiming && e.serverTiming.length ? e.serverTiming.map(t => `${t.name} ${Math.round(t.duration)}`).join(', ') : undefined });
  });

  for (const type of ['pointerdown', 'keydown']) addEventListener(type, e => { input = { t: e.timeStamp, via: type === 'keydown' ? 'key' : 'click' }; }, { capture: true, passive: true });

  const term = () => (CB.term && CB.term.perf) || null;
  const mark = (phase, t = performance.now()) => { if (cur && cur.marks[phase] == null) { cur.marks[phase] = t; check(); } };
  // afterPaint runs fn once the frame after now has been painted, or PAINT_MS on where no frame comes
  // (a hidden tab, a headless run)
  const PAINT_MS = 100;
  const afterPaint = fn => {
    let ran = false;
    const go = timed(() => { if (!ran) { ran = true; fn(); } });
    const late = setTimeout(go, PAINT_MS);
    requestAnimationFrame(() => setTimeout(() => { clearTimeout(late); go(); }, 0));
  };

  // headerSays tells whether the header names the workspace the switch went to.
  function headerSays(to) {
    const it = CB.inventory && CB.inventory.get(to.path), name = (it && (it.key || it.name)) || to.key;
    const line = document.getElementById('wsheadLine1');
    if (!name || !line) return true;
    const key = line.querySelector('.wh-key'), only = line.querySelector('.wh-name');
    return !!(key && key.textContent === name) || !!(only && (only.getAttribute('title') || '').endsWith(`(${name})`));
  }
  function watchHeader(s, frames = 120) {
    if (cur !== s) return;
    if (headerSays(s.to)) { mark('header'); return; }
    if (frames > 0) afterPaint(() => watchHeader(s, frames - 1));
  }

  // ahead is the paint at which the header named a pressed workspace, a frame before its switch
  // began (rail.js, CB.wsHeader.ahead): that switch's header moment is that paint.
  let ahead = null;
  CB.on('switch-ahead', d => { ahead = d && d.path ? d : null; });

  function start(ws, from) {
    const now = performance.now(), recent = input && now - input.t < U.INPUT_MS;
    count++;
    const t = term();
    cur = { t0: recent ? input.t : now, via: recent ? input.via : 'api', from, to: { path: ws.path, key: ws.key || '', pid: ws.pid || '' },
      marks: {}, settle: 0, count, expectTerm: false, termKept: null, terms: t ? t.traffic(recent ? input.t : now, [from, ws.path]) : [], quietTimer: 0,
      net: CB.net ? CB.net.stats() : null, counts: counts(t), termShow: null };
    if (recent && ahead && ahead.path === ws.path && ahead.at >= input.t) cur.marks.header = ahead.at;
    input = null;
    ahead = null;
    const s = cur;
    s.capTimer = setTimeout(timed(() => { if (cur === s) { s.capped = true; finish(); } }), U.CAP_MS);
    afterPaint(() => {
      if (cur !== s) return;
      mark('paint');
      s.expectTerm = !!(t && t.expects());
      watchHeader(s);
      check();
    });
  }

  // terminal moments, for the workspace switched to
  function termSaid(d) {
    const s = cur;
    if (s && d && d.type === 'idle') { (s.termIdle = s.termIdle || []).push(d.idle); return; } // any terminal's: a hidden one's blocks as much
    if (!s || !d || d.path !== s.to.path) return;
    if (d.type === 'shown') { s.expectTerm = true; if (s.termKept == null) s.termKept = !!d.kept; s.term = d.name; if (!s.termShow && d.show) s.termShow = d.show; }
    else if (d.type === 'none') { if (s.marks.termDrawn == null) { s.expectTerm = false; check(); } }
    else if (d.type === 'open') mark('termOpen', d.at);
    else if (d.type === 'drawn') { mark('termDrawn', d.at); waitQuiet(s); }
  }
  // waitQuiet marks when the shown terminal's output went quiet: the last byte before QUIET_MS without one.
  function waitQuiet(s) {
    clearTimeout(s.quietTimer);
    const t = term();
    if (cur !== s || !t) return;
    const lastRx = Math.max(t.lastRx(s.to.path, s.term), s.marks.termDrawn || 0);
    if (performance.now() - lastRx >= U.QUIET_MS) { mark('termQuiet', lastRx); return; }
    s.quietTimer = setTimeout(timed(() => waitQuiet(s)), 100);
  }

  function check() {
    if (cur && cur.marks.paint != null && U.settled(cur)) finish();
  }

  // finish ends the switch being timed (cut: another one started first) and sends its line.
  function finish(cut = false, leaving = false) {
    const s = cur;
    if (!s) return;
    cur = null;
    clearTimeout(s.capTimer);
    clearTimeout(s.quietTimer);
    s.cut = cut;
    s.settle = performance.now();
    const rec = U.record(s, seen, { now: Date.now(), age: performance.now(), heap: performance.memory ? performance.memory.usedJSHeapSize : null, terms: s.terms, self,
      netWait: CB.net ? CB.net.waitMax(s.t0, s.settle) : 0, netHeld: CB.net && CB.net.heldMax ? CB.net.heldMax(s.t0, s.settle) : 0 });
    self = 0;
    kept.push(rec);
    if (kept.length > U.KEEP) kept.splice(0, kept.length - U.KEEP);
    const send = () => { try { navigator.sendBeacon('/api/perf/switch', new Blob([JSON.stringify(rec)], { type: 'application/json' })); } catch { /* the line is still kept here */ } };
    if (leaving) send(); else if (window.requestIdleCallback) requestIdleCallback(send, { timeout: 2000 }); else setTimeout(send, 0);
    CB.emit('switch-perf', rec);
  }

  CB.on('workspace', timed(ws => {
    if (!ws || !ws.path) return;
    const was = last;
    last = ws.path;
    if (!was || was === ws.path) return; // the page's first workspace, or the same one's project changing
    if (cur) finish(true);
    start(ws, was);
  }));
  CB.on('workspace-ready', timed(d => { if (cur && d && d.pid === cur.to.pid) mark('ready'); }));
  CB.on('term-perf', timed(termSaid));
  // a tab going away sends the switch it was timing as it stands
  addEventListener('pagehide', () => { if (cur) finish(true, true); });

  // ---- Show switch timings

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ms = n => (n == null ? '–' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);

  function show() {
    document.querySelector('body > .modal.sp-dialog')?.remove();
    const back = document.getElementById('modalBack'), opener = document.activeElement;
    const list = U.rows(kept);
    const m = document.createElement('div');
    m.className = 'modal sp-dialog';
    m.setAttribute('data-own-keys', '');
    m.innerHTML = `<div class="form"><h2>Switch timings</h2>
      <p class="wm-ct">The last ${U.LISTED} workspace switches of this tab, newest first, from the click or key to the workspace shown whole. Each is also in perf/switches.jsonl in Workbench's data folder.</p>
      ${list.length ? `<table class="sp-table"><thead><tr><th>Workspace</th><th>Total</th><th>Longest step</th><th>Long tasks</th><th>Queued</th><th></th></tr></thead><tbody>${list.map(r =>
        `<tr><td>${esc(r.to)}</td><td class="sp-n">${ms(r.total)}</td><td>${esc(r.phase)} <span class="sp-dim">${ms(r.phaseMs)}</span></td><td class="sp-n">${ms(r.busyMs)}</td><td class="sp-n">${ms(r.queuedMs)}</td><td class="sp-dim">${esc(r.flags)}</td></tr>`).join('')}</tbody></table>`
        : '<p class="sp-none">No switch yet in this tab.</p>'}
      <div class="row-btns"><button type="button" class="btn cancel sp-close">Close</button></div></div>`;
    let dressed = null;
    const done = () => {
      if (!m.isConnected) return;
      if (dressed) dressed.release();
      m.remove();
      if (back && !document.querySelector('body > .modal')) { back.classList.add('hidden'); back.onclick = null; }
      if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
    };
    m.querySelector('.sp-close').onclick = done;
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } else e.stopPropagation(); });
    document.body.appendChild(m);
    if (back) { back.classList.remove('hidden'); back.onclick = done; }
    if (CB.modal) dressed = CB.modal.adopt(m, { size: 'xl', icon: 'clock', sub: 'Read only', done: true, cancel: '.sp-close', close: done });
    m.querySelector('.sp-close').focus();
    return m;
  }

  if (CB.palette) CB.palette.register({ id: 'perf.switches', title: 'Show switch timings', subtitle: 'How long the last workspace switches of this tab took, and where the time went', icon: 'clock', keywords: 'performance slow switch timing perf', run: show });

  CB.switchPerf = { list: () => kept.slice(), show, timing: () => !!cur };
})();
