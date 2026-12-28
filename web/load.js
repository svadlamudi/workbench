// load.js: the loading standard's two marks that keep time (design/loading; their look is app.css's).
// CB.load.bar(host, on) is the bar: a region that keeps what it shows while the new is fetched (a
// pane re-read, the switch, the editor opening a file). It shows once the wait passes BAR.after
// (paneutil), stays BAR.min at least and fades over BAR.fade, as data-ld-bar on host; a host drawn
// anew while it waits (a pane's markup) is told by its stable key, opts.key, and takes the bar as
// it is. opts.since is when the wait began, if before the call; opts.now ends it at once (a group
// parked); opts.told(on) hears it come on screen and go. CB.load.job(el, opts) is a long job's line: the
// spinner, what it is doing, from JOB.clockAfter the time so far and what is usual, Cancel when it
// can be cancelled, and the meter when it counts.
(() => {
  const U = paneutil;
  const bars = new WeakMap();

  function paint(s) {
    const h = s.host;
    if (!h) return;
    const was = h.getAttribute('data-ld-bar') === 'on';
    if (s.phase === 'hidden') h.removeAttribute('data-ld-bar');
    else h.setAttribute('data-ld-bar', s.phase === 'fading' ? 'out' : 'on');
    if (s.told && was !== (s.phase === 'shown')) s.told(s.phase === 'shown');
  }

  function bar(host, on, opts = {}) {
    if (!host) return;
    const key = opts.key || host, B = U.BAR;
    let s = bars.get(key);
    if (!s) { s = { phase: 'hidden', since: 0, shown: 0, timer: 0, host }; bars.set(key, s); }
    if (s.host !== host) { if (s.host) s.host.removeAttribute('data-ld-bar'); s.host = host; }
    if (opts.told) s.told = opts.told;
    clearTimeout(s.timer);
    const now = performance.now();
    if (on) {
      if (!s.since) s.since = opts.since == null ? now : opts.since;
      if (s.phase === 'fading') s.phase = 'shown';
      if (s.phase === 'hidden') {
        // (timers drop a fraction of a millisecond: each wait is rounded up, so none ends early)
        const left = s.since + B.after - now;
        if (left > 0) s.timer = setTimeout(() => { s.phase = 'shown'; s.shown = performance.now(); paint(s); }, Math.ceil(left));
        else { s.phase = 'shown'; s.shown = now; }
      }
    } else {
      s.since = 0;
      if (opts.now) s.phase = 'hidden';
      else if (s.phase === 'shown') {
        const fade = () => { s.phase = 'fading'; paint(s); s.timer = setTimeout(() => { s.phase = 'hidden'; paint(s); }, B.fade); };
        const left = s.shown + B.min - now;
        if (left > 0) s.timer = setTimeout(fade, Math.ceil(left)); else fade();
        return;
      }
    }
    paint(s);
  }
  // shown answers whether host's bar is on screen (its fade counts)
  const shown = host => !!host && host.hasAttribute('data-ld-bar');

  // job draws a long job's line into el and keeps its clock: opts.what (its bold words), opts.step
  // (what it is at), opts.usually ("a minute or two", said under it from JOB.clockAfter), opts.cancel
  // ({ label, run }, or { label, off: why } for a stop that cannot go now: off, in its place),
  // opts.t0 (when it began, on performance.now's clock), opts.n and opts.of (a count:
  // the meter joins the line). It answers { set(opts), end() }: set changes any of what, step, n, of;
  // end stops the clock (el is the caller's to hide or redraw).
  function job(el, opts = {}) {
    const o = { what: '', step: '', usually: '', n: null, of: null, ...opts }, t0 = o.t0 == null ? performance.now() : o.t0;
    el.classList.add('ld-job');
    el.setAttribute('role', 'status');
    el.innerHTML = '<span class="ld-spin" aria-hidden="true"></span><span class="ld-t"></span><span class="ld-el"></span>'
      + (o.cancel ? `<button type="button" class="tbtn ld-cancel"${o.cancel.off ? ` disabled title="${U.esc(o.cancel.off)}"` : ''}>${U.esc(o.cancel.label || 'Cancel')}</button>` : '');
    const [t, clock] = [el.querySelector('.ld-t'), el.querySelector('.ld-el')];
    if (o.cancel && !o.cancel.off) el.querySelector('.ld-cancel').onclick = () => o.cancel.run();
    let timer = 0, note = null;
    const draw = () => {
      const words = `<b>${U.esc(o.what)}</b>${o.step ? ` · ${U.esc(o.step)}` : ''}`;
      if (t.innerHTML !== words) t.innerHTML = words;
      const c = U.jobClock(performance.now() - t0);
      if (clock.textContent !== c) clock.textContent = c;
      if (o.usually && c && !note) {
        note = document.createElement('div');
        note.className = 'ld-note';
        note.textContent = `Usually ${o.usually}.`;
        el.after(note);
      }
      let m = el.querySelector('.ld-meter');
      if (o.of && !m) { m = document.createElement('span'); m.className = 'ld-meter'; m.innerHTML = '<span></span>'; clock.after(m); }
      if (m) m.firstElementChild.style.width = `${Math.round((+o.n || 0) / Math.max(1, +o.of || 1) * 100)}%`;
    };
    const tick = () => { if (!el.isConnected) { end(); return; } draw(); timer = setTimeout(tick, Math.ceil(1000 - ((performance.now() - t0) % 1000))); };
    function end() { clearTimeout(timer); timer = 0; if (note) { note.remove(); note = null; } }
    tick();
    return { set(more) { Object.assign(o, more); draw(); }, end };
  }

  window.CB.load = { bar, shown, job };
})();
