'use strict';
// netsched.js: the request scheduler. It wraps window.fetch first (net.js and busy.js wrap it after),
// so every /api request of the page goes through it (netschedutil says what each is):
//   - at most MAX in flight, SPARE of them held for interactive work, background polls at most BG_MAX;
//     the rest wait here, the most urgent first, instead of in Chrome's 6-per-host queue that every
//     Workbench tab on the host shares;
//   - identical reads in flight are one request, each caller getting its own copy of the answer;
//   - a workspace switch stops the reads for the workspace left (tagged by their query's workspace or
//     project) and parks them, freeing their connections: they go again at once if that workspace
//     shows again, else after PARK_MS, so every caller still gets its answer;
//   - across tabs (BroadcastChannel), one shown tab leads (a lease in localStorage: navigator.locks
//     needs a secure context, and Workbench is served over plain http): its answers to polls go to
//     the other tabs, whose own polls take them instead of asking the server, or wait for the
//     leader's next one. A shown tab takes the lead from a hidden one. A hidden tab never polls while
//     another leads: its reads wait for the leader's answer or for the tab to show; with every tab
//     hidden one of them leads and polls, so the desktop notifications still come. A tab alone
//     leads, and broadcasts nothing.
// Streams (/api/agent/stream, text/event-stream), keepalive requests, the reach probe ({hold: false})
// and Request objects pass straight through. CB.net = {stats(), waitMax(t0, t1), heldMax(t0, t1), waits(path)}; each
// request this tab sends tells cb:net-sent ({path}) as it goes.
(() => {
  const U = netschedutil, raw = window.fetch.bind(window);
  const me = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const LEASE_KEY = 'cb.net.leader', SHARE_MAX = 2 << 20;
  const counts = { interactive: 0, visible: 0, background: 0 };
  let switchedAt = -Infinity, quietTimer = 0; // a switch holds background reads back SWITCH_QUIET_MS (pump)
  const askedSince = new Set(); // the poll paths read for the workspace shown since its switch (firstRead)
  const queue = [], parked = [], flights = new Map();
  const answers = new Map();   // url -> another tab's answer {status, type, body, at}
  const waiting = new Map();   // url -> [fn(answer)]: reads waiting for another tab's answer
  const holds = new Set();     // fn(): reads of a hidden tab waiting for it to show
  const peers = new Map();     // tab id -> when it was last heard
  const recent = [];           // [{t, sent}]: when each request was asked and sent, for the recorder
  const own = new Map();       // url -> when this tab waited for another's answer in vain
  const shownPeers = new Map(); // tab id -> when it last beat shown
  let lastInput = -Infinity, leader = false, other = false, shown = null, parkTimer = 0;

  const hidden = () => document.visibilityState === 'hidden';
  const now = () => performance.now();
  // the page loading, a click or key, and the tab coming back are all the user's: the reads that
  // follow them are interactive for INPUT_MS
  const touched = () => { lastInput = now(); };
  touched();
  for (const type of ['pointerdown', 'keydown', 'click', 'focus']) addEventListener(type, touched, { capture: true, passive: true });
  document.addEventListener('DOMContentLoaded', touched);

  const urlOf = input => (typeof input === 'string' ? input : input instanceof URL ? input.href : '');
  const headerOf = (h, name) => (!h ? '' : typeof h.get === 'function' ? h.get(name) || '' : Object.entries(h).find(([k]) => k.toLowerCase() === name)?.[1] || '');
  function bypass(input, init, path) {
    if (!path || (input && typeof input === 'object' && !(input instanceof URL))) return true;
    if (init && (init.keepalive || init.hold === false || init.sched === false)) return true;
    return U.STREAMS.includes(path) || /text\/event-stream/.test(headerOf(init && init.headers, 'accept'));
  }

  function scheduled(input, init) {
    const url = urlOf(input), path = U.apiPath(url, location.origin);
    if (bypass(input, init, path)) return raw(input, init);
    const abs = new URL(url, location.origin).href;
    const method = String((init && init.method) || 'GET').toUpperCase();
    const key = U.joinKey(method, abs, !!(init && init.body != null));
    const t = now(), sched = init && init.sched, quiet = t - switchedAt < U.SWITCH_QUIET_MS;
    let cls = U.classify({ method, path, now: t, lastInput, hidden: hidden(), sched });
    if (quiet && method === 'GET' && U.POLLS.includes(path) && U.forShown(abs, location.origin, shown)) {
      cls = U.firstRead({ cls, sched, hidden: hidden(), quiet, path, url: abs, origin: location.origin, ws: shown, asked: askedSince });
      askedSince.add(path);
    }
    const signal = init && init.signal;
    if (signal && signal.aborted) return Promise.reject(signal.reason || new DOMException('aborted', 'AbortError'));
    const go = () => enqueue({ input, init, abs, path, key, cls, signal });
    if (cls !== 'background' || method !== 'GET' || !key || !U.POLLS.includes(path)) return go();
    return shared(abs, signal, go);
  }

  // ---- in this tab: the queue, joins and parking

  function enqueue(r) {
    return new Promise((resolve, reject) => {
      const w = { resolve, reject };
      const out = r.key && flights.get(r.key);
      if (out && !U.joins(r.cls, now() - out.rec.t)) flights.delete(r.key); // a new read; the old one carries on unjoined
      if (out && flights.get(r.key) === out) {
        out.waiters.push(w);
        if (out.state === 'parked') unpark(out, r.cls);
        else if (out.state === 'queued') out.cls = U.more(out.cls, r.cls);
      } else {
        const e = { ...r, tag: U.tagOf(r.abs, location.origin), waiters: [w], state: 'queued', gen: 0, rec: { t: now(), sent: 0 } };
        delete e.signal;
        if (e.key) flights.set(e.key, e);
        remember(e.rec);
        queue.push(e);
        w.e = e;
      }
      if (!w.e) w.e = out;
      if (r.signal) r.signal.addEventListener('abort', () => leave(w, r.signal.reason), { once: true });
      pump();
    });
  }

  const flying = new Set();
  // pump sends what may go now, most urgent first. A hidden tab sends only its writes and the shared
  // polls (as the leader): its panes' own reads wait, joined by URL, until it shows, so tabs out of
  // sight keep none of Chrome's six connections to the host from the tab in use.
  function pump() {
    const t = now(), hid = hidden(), quiet = t - switchedAt < U.SWITCH_QUIET_MS;
    const held = e => quiet && (e.cls === 'background' || (e.cls !== 'interactive' && U.SWITCH_HELD.includes(e.path)));
    const at = () => ({ ...counts, stuck: [...flying].filter(e => t - e.flewAt >= U.STUCK_MS).length });
    for (;;) {
      let open = hid ? queue.filter(e => e.cls === 'interactive' || U.POLLS.includes(e.path)) : queue;
      if (quiet && open.some(held)) {
        for (const e of open.filter(held)) e.rec.held = true;
        open = open.filter(e => !held(e));
        // a timer can fire a little before performance.now says its time is up: pump again when it is
        armQuiet(switchedAt + U.SWITCH_QUIET_MS - t);
      }
      const i = U.pick(open, at());
      if (i < 0) return;
      const e = open[i];
      queue.splice(queue.indexOf(e), 1);
      send(e);
    }
  }

  // armQuiet pumps once the switch's quiet is over, wait ms from now (at least 1)
  function armQuiet(wait) {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(pump, Math.max(1, Math.ceil(wait)));
  }

  function send(e) {
    const gen = ++e.gen, ctrl = new AbortController();
    e.state = 'flying'; e.ctrl = ctrl; e.sentCls = e.cls; e.flewAt = now();
    counts[e.cls]++;
    flying.add(e);
    setTimeout(() => { if (e.gen === gen && e.state === 'flying' && queue.length) pump(); }, U.STUCK_MS);
    if (!e.rec.sent) e.rec.sent = now();
    document.dispatchEvent(new CustomEvent('cb:net-sent', { detail: { path: e.path } }));
    raw(e.input, { ...e.init, signal: ctrl.signal }).then(res => landed(e, gen, res, null), err => landed(e, gen, null, err));
  }

  // landed hands the answer, or the error, to every caller of e: the first the answer itself, the
  // others copies made before anyone reads it.
  function landed(e, gen, res, err) {
    if (e.gen !== gen || e.state !== 'flying') return; // parked or dropped meanwhile
    counts[e.sentCls]--; flying.delete(e);
    e.state = 'done';
    if (e.key && flights.get(e.key) === e) flights.delete(e.key);
    const ws = e.waiters;
    e.waiters = [];
    if (err) ws.forEach(w => w.reject(err));
    else {
      const copies = ws.slice(1).map(() => res.clone());
      if (res.ok && e.init?.method !== 'HEAD' && U.POLLS.includes(e.path)) share(e.abs, res);
      ws[0].resolve(res);
      ws.slice(1).forEach((w, i) => w.resolve(copies[i]));
    }
    pump();
  }

  // leave takes a caller whose own signal aborted off its request, which stops once no caller is left.
  function leave(w, reason) {
    const e = w.e;
    if (!e || !e.waiters.includes(w)) return;
    e.waiters = e.waiters.filter(x => x !== w);
    w.reject(reason || new DOMException('aborted', 'AbortError'));
    if (e.waiters.length) return;
    drop(e);
    if (e.state === 'flying') { e.ctrl.abort(); counts[e.sentCls]--; flying.delete(e); }
    e.state = 'done';
    pump();
  }
  function drop(e) {
    if (e.key && flights.get(e.key) === e) flights.delete(e.key);
    const qi = queue.indexOf(e);
    if (qi >= 0) queue.splice(qi, 1);
    const pi = parked.indexOf(e);
    if (pi >= 0) parked.splice(pi, 1);
    e.gen++;
  }

  // park stops the reads for the workspace left that the one shown does not read too.
  function park(from, to) {
    for (const e of [...queue, ...flights.values()]) {
      if (e.state === 'parked' || e.state === 'done' || !U.stale(e.tag, from, to) || (e.init?.method && e.init.method !== 'GET' && e.init.method !== 'HEAD')) continue;
      if (e.state === 'flying') { e.gen++; e.ctrl.abort(); counts[e.sentCls]--; flying.delete(e); }
      const qi = queue.indexOf(e);
      if (qi >= 0) queue.splice(qi, 1);
      e.state = 'parked';
      e.parkedAt = now();
      if (!parked.includes(e)) parked.push(e);
    }
    for (const e of parked.filter(x => U.isFor(x.tag, to))) unpark(e, 'interactive');
    armPark();
    pump();
  }
  function unpark(e, cls) {
    const pi = parked.indexOf(e);
    if (pi >= 0) parked.splice(pi, 1);
    e.state = 'queued';
    e.cls = cls;
    queue.push(e);
  }
  function armPark() {
    clearTimeout(parkTimer);
    if (!parked.length) return;
    const due = Math.min(...parked.map(e => e.parkedAt)) + U.PARK_MS - now();
    parkTimer = setTimeout(() => {
      for (const e of parked.filter(x => now() - x.parkedAt >= U.PARK_MS)) unpark(e, 'background');
      armPark();
      pump();
    }, Math.max(0, due));
  }
  document.addEventListener('cb:workspace', ev => {
    const ws = ev.detail;
    if (!ws || !ws.path) return;
    const was = shown;
    shown = { path: ws.path, pid: ws.pid || '', key: ws.key || '' };
    if (!was || was.path === shown.path) return;
    switchedAt = now();
    askedSince.clear();
    armQuiet(U.SWITCH_QUIET_MS);
    park(was, shown);
  });

  // ---- across tabs

  const chan = typeof BroadcastChannel === 'function' ? new BroadcastChannel('workbench-net') : null;
  const peerCount = () => { const t = Date.now(); return [...peers.values()].filter(at => t - at < U.PEER_MS).length; };
  const answerOf = a => new Response(a.body, { status: a.status, headers: { 'Content-Type': a.type } });

  // shared serves a background poll (a POLLS read; the others are this tab's alone) from another tab's
  // answer, waits for the leader's next one, or holds it while the tab is hidden; go sends it here.
  function shared(url, signal, go) {
    const how = U.follow({ leader, hidden: hidden(), answer: answers.get(url), now: Date.now(), other, ownAt: own.get(url) || 0 });
    if (how === 'fresh') return Promise.resolve(answerOf(answers.get(url)));
    if (how === 'send') return go();
    return new Promise((resolve, reject) => {
      let timer = 0;
      const finish = fn => { clearTimeout(timer); off(); fn(); };
      const got = a => finish(() => resolve(answerOf(a)));
      const again = () => { if (!hidden() || leader) finish(() => resolve(shared(url, signal, go))); };
      const aborted = () => finish(() => reject(signal.reason || new DOMException('aborted', 'AbortError')));
      const list = waiting.get(url) || [];
      waiting.set(url, [...list, got]);
      if (how === 'hold') holds.add(again);
      // the leader's answer not come in FOLLOW_MS, the tab asks for itself; one hidden meanwhile holds
      // instead, as a hidden tab's poll does, until it shows or leads
      else timer = setTimeout(() => {
        if (hidden() && !leader) { holds.add(again); return; }
        finish(() => { own.set(url, Date.now()); resolve(go()); });
      }, U.FOLLOW_MS);
      if (signal) signal.addEventListener('abort', aborted, { once: true });
      function off() {
        waiting.set(url, (waiting.get(url) || []).filter(f => f !== got));
        holds.delete(again);
        if (signal) signal.removeEventListener('abort', aborted);
      }
    });
  }

  // share sends this tab's answer to a poll to the other tabs, when there are any
  function share(url, res) {
    if (!chan || !peerCount()) return;
    const type = res.headers.get('Content-Type') || 'application/json', status = res.status;
    res.clone().text().then(body => { if (body.length <= SHARE_MAX) chan.postMessage({ t: 'answer', id: me, url, status, type, body, at: Date.now() }); }, () => {});
  }

  if (chan) chan.onmessage = ev => {
    const m = ev.data || {};
    if (!m.id || m.id === me) return;
    if (m.t === 'bye') { peers.delete(m.id); shownPeers.delete(m.id); return; }
    peers.set(m.id, Date.now());
    if (m.t === 'beat') { if (m.hidden) shownPeers.delete(m.id); else shownPeers.set(m.id, Date.now()); }
    // a leader hiding hands over at once to a shown tab, and a tab that led hears it no longer does
    if (m.t === 'beat' && m.leader && (leader || (m.hidden && !hidden()))) beat(true);
    if (m.t !== 'answer') return;
    const a = { status: m.status, type: m.type, body: m.body, at: m.at };
    answers.delete(m.url);
    answers.set(m.url, a);
    if (answers.size > 200) answers.delete(answers.keys().next().value);
    for (const fn of waiting.get(m.url) || []) fn(a);
    waiting.delete(m.url);
  };

  // beat renews or lets go of the leader's lease, and tells the other tabs this one is here (a hidden
  // one too: the leader's answers keep it up to date). One in answer to another tab's beat (react)
  // speaks only when it has just taken the lead: tabs are other processes, whose localStorage can lag
  // behind, and two tabs each reading its own lease must not answer each other's beats for ever.
  function beat(react = false) {
    let cur = null;
    const was = leader;
    try { cur = JSON.parse(localStorage.getItem(LEASE_KEY) || 'null'); } catch { /* none */ }
    const t = Date.now(), next = U.lease(cur, me, !hidden(), t, [...shownPeers.values()].some(at => t - at < 3 * U.BEAT_MS));
    try {
      if (next !== cur) { if (next) localStorage.setItem(LEASE_KEY, JSON.stringify(next)); else localStorage.removeItem(LEASE_KEY); }
      const held = JSON.parse(localStorage.getItem(LEASE_KEY) || 'null');
      leader = !!held && held.id === me;
      if (leader && !was) [...holds].forEach(fn => fn());
      other = !!held && held.id !== me && held.until > Date.now();
    } catch { leader = true; other = false; } // no storage: every tab polls for itself
    if (chan && (!react || (leader && !was))) chan.postMessage({ t: 'beat', id: me, leader, hidden: hidden() });
  }
  setInterval(() => beat(), U.BEAT_MS);
  beat();
  document.addEventListener('visibilitychange', () => { beat(); if (!hidden()) { touched(); [...holds].forEach(fn => fn()); pump(); } });
  addEventListener('pagehide', () => {
    if (chan) chan.postMessage({ t: 'bye', id: me });
    try { const cur = JSON.parse(localStorage.getItem(LEASE_KEY) || 'null'); if (cur && cur.id === me) localStorage.removeItem(LEASE_KEY); } catch { /* none */ }
  });

  // ---- what the switch recorder reads

  function remember(rec) {
    recent.push(rec);
    if (recent.length > 200) recent.splice(0, recent.length - 200);
  }
  const stats = () => ({ inflight: counts.interactive + counts.visible + counts.background, queued: queue.length, parked: parked.length,
    waiting: [...waiting.values()].reduce((n, l) => n + l.length, 0), leader, tabs: peerCount() + 1 });
  // waitMax is the longest any request asked between t0 and t1 waited here before it went, heldMax the
  // same of those a switch's quiet held back on purpose (SWITCH_QUIET_MS), which waitMax leaves out
  const waitOf = (t0, t1, held) => Math.round(Math.max(0, ...recent.filter(r => r.t >= t0 && r.t < t1 && !r.held === !held).map(r => (r.sent || t1) - r.t)));
  const waitMax = (t0, t1) => waitOf(t0, t1, false), heldMax = (t0, t1) => waitOf(t0, t1, true);

  // waits is whether a request for the /api/ path waits here, unsent: queued, parked, or for another tab's answer
  const waits = path => [...queue, ...parked].some(e => e.path === path)
    || [...waiting].some(([url, list]) => list.length && U.apiPath(url, location.origin) === path);

  window.fetch = scheduled;
  const install = () => { if (window.CB) CB.net = { stats, waitMax, heldMax, waits }; };
  install();
  document.addEventListener('DOMContentLoaded', install);
})();
