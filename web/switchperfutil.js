'use strict';
// switchperfutil.js: the pure half of the switch-timing recorder (switchperf.js, CB.switchPerf). A
// switch is timed from the click or key that made it (t0): the moments it reached (PHASES, ms after
// t0), the long tasks and long frames between t0 and its settling, the requests it waited on, and the
// terminals that were busy before it. record makes the line POST /api/perf/switch appends; rows the
// lines "Show switch timings" lists; ring, count and rate the byte counts terminal.js keeps per
// session. No DOM, so the node tests load it; the browser sees the global switchperfutil.

const switchperfutil = (() => {
  const KEEP = 50;         // switches kept in the page
  const LISTED = 20;       // switches the table lists
  const CAP_MS = 10000;    // a switch that has not settled by then is sent as it is (capped)
  const QUIET_MS = 300;    // the shown terminal has caught up once no byte came for this long
  const INPUT_MS = 1500;   // a click or key this recent started the switch; else the switch's own moment
  const BEFORE_MS = 2000;  // the terminals' traffic is measured over this long before t0
  const BIG_MS = 1000;     // a frame this long keeps up to BIG_SCRIPTS of its scripts (else 3), so it names itself
  const BIG_SCRIPTS = 10;
  const BUCKET_MS = 250, BUCKETS = 16;
  const RING = 300;        // long tasks, frames and requests kept for the next records
  // The moments of a switch: the header names the target, the centre's first paint, the workspace
  // ready (cb:workspace-ready: its changes are there), the shown terminal's socket open (a terminal
  // still connected from before has none), its first frame drawn, and its output gone quiet.
  const PHASES = ['header', 'paint', 'ready', 'termOpen', 'termDrawn', 'termQuiet'];
  // The ones the user waits on to see the workspace whole: total is the last of them.
  const SEEN = ['header', 'paint', 'ready', 'termDrawn'];

  // ring is a terminal's byte counts per BUCKET_MS, the last BUCKETS of them.
  const ring = () => ({ at: -1, n: new Array(BUCKETS).fill(0) });
  // count adds bytes that arrived at t (ms, performance.now()) to r.
  function count(r, t, bytes) {
    const b = Math.floor(t / BUCKET_MS);
    if (r.at < 0 || b - r.at >= BUCKETS) r.n.fill(0);
    else for (let k = r.at + 1; k <= b; k++) r.n[k % BUCKETS] = 0;
    if (b > r.at) r.at = b;
    if (r.at - b < BUCKETS) r.n[((b % BUCKETS) + BUCKETS) % BUCKETS] += bytes;
  }
  // rate is r's bytes per second over the ms before t.
  function rate(r, t, ms = BEFORE_MS) {
    if (!r || r.at < 0) return 0;
    const last = Math.ceil(t / BUCKET_MS) - 1, first = last - Math.ceil(ms / BUCKET_MS) + 1; // the buckets of [t - ms, t)
    let sum = 0;
    for (let b = Math.max(first, r.at - BUCKETS + 1); b <= Math.min(last, r.at); b++) sum += r.n[((b % BUCKETS) + BUCKETS) % BUCKETS];
    return Math.round(sum * 1000 / ms);
  }

  // apiPath is a request's path from /api/ on, its query left out (ids and paths are the owner's own,
  // but the line stays short).
  function apiPath(url) {
    const s = String(url || ''), at = s.indexOf('/api/');
    return at < 0 ? s : s.slice(at).split(/[?#]/)[0];
  }
  // where is a script's place for a long frame's attribution: its file and character position.
  function where(url, pos) {
    const file = String(url || '').split(/[?#]/)[0].split('/').pop();
    return file ? (pos >= 0 ? `${file}:${pos}` : file) : '';
  }
  // push keeps the last RING entries of a list.
  function push(list, e) {
    list.push(e);
    if (list.length > RING) list.splice(0, list.length - RING);
  }
  // overlap is how much of [a, a + d] lies in [from, to].
  const overlap = (a, d, from, to) => Math.max(0, Math.min(a + d, to) - Math.max(a, from));
  const round = n => Math.round(n);

  // record makes one switch's line. s: {t0, via, from, to: {path, key, pid}, marks: {phase: t},
  // settle, capped, cut, expectTerm, termKept, count, net (the request scheduler at the click:
  // {inflight, queued, parked, leader, tabs}, or null)}; seen: {long: [{start, dur, attr}], frames:
  // [{start, dur, blocking, scripts}], requests: [{path, start, dur, bytes, queued, server}]}; page: {now (Date.now()),
  // age (ms the tab has been open), heap (bytes or null), terms: [{path, name, shown, live, rate}],
  // self (ms the recorder spent on the main thread since the last record), netWait (the longest a
  // request asked during the switch waited in the scheduler), netHeld (the same of those the switch's
  // quiet held back on purpose, which netWait leaves out)}.
  function record(s, seen, page) {
    const rel = t => (t == null ? null : round(t - s.t0));
    const phases = Object.fromEntries(PHASES.map(p => [p, rel(s.marks[p])]));
    const seenAt = SEEN.map(p => phases[p]).filter(n => n != null);
    const total = seenAt.length ? Math.max(...seenAt) : null;
    const end = s.settle, totalAt = total == null ? end : s.t0 + total;
    const inSpan = (e, to) => e.start + e.dur > s.t0 && e.start < to;
    const busy = to => round(seen.long.reduce((sum, e) => sum + overlap(e.start, e.dur, s.t0, to), 0));
    const longTasks = seen.long.filter(e => inSpan(e, end)).map(e => ({ start: rel(e.start), dur: round(e.dur), attr: e.attr || '' }));
    const frames = seen.frames.filter(e => inSpan(e, end)).sort((a, b) => b.dur - a.dur).slice(0, 5)
      .map(e => ({ start: rel(e.start), dur: round(e.dur), blocking: round(e.blocking || 0), render: round(e.render || 0), scripts: e.scripts || [] }));
    // parts: the server's own timing of its answer (Server-Timing: GET /api/dashboard's build), where it said any
    const get = r => ({ path: r.path, start: rel(r.start), dur: round(r.dur), queued: round(r.queued || 0), server: round(r.server || 0), bytes: r.bytes || 0, ...(r.parts ? { parts: r.parts } : {}) });
    const gets = seen.requests.filter(r => r.start >= s.t0 && r.start < end).map(get);
    const getsOpen = seen.requests.filter(r => r.start < s.t0 && r.start + r.dur > s.t0).map(get);
    const hidden = page.terms.filter(t => !t.shown && t.live);
    return {
      v: 1, at: new Date(page.now).toISOString(), from: s.from || '', to: s.to.path, key: s.to.key || '', via: s.via,
      phases, total, settle: rel(end), capped: !!s.capped, cut: !!s.cut, termKept: s.termKept == null ? null : !!s.termKept,
      busyMs: busy(totalAt), busySettleMs: busy(end), longTasks, frames, gets, getsOpen, queuedMaxMs: Math.max(0, ...gets.map(g => g.queued)),
      net: s.net ? { ...s.net, waitMaxMs: Math.round(page.netWait || 0), heldMaxMs: Math.round(page.netHeld || 0) } : null,
      counts: s.counts || null, termShow: s.termShow || null, termIdle: s.termIdle && s.termIdle.length ? s.termIdle : null,
      terms: { hiddenLive: hidden.length, hiddenBytesPerSec: hidden.reduce((n, t) => n + t.rate, 0), shownLive: page.terms.filter(t => t.shown && t.live).length,
        list: page.terms.map(t => ({ ws: t.path, name: t.name, shown: !!t.shown, live: !!t.live, bytesPerSec: t.rate })) },
      tabAgeMs: round(page.age), switches: s.count, heapMB: page.heap == null ? null : Math.round(page.heap / 1048576), selfMs: Math.round(page.self * 100) / 100,
    };
  }

  // settled says whether a switch has every moment it waits for: the header and the first paint, the
  // ready one when it has a project, and the shown terminal's frame and quiet when one shows.
  function settled(s) {
    const m = s.marks;
    if (m.header == null || m.paint == null) return false;
    if (s.to.pid && m.ready == null) return false;
    if (s.expectTerm && (m.termDrawn == null || m.termQuiet == null)) return false;
    return true;
  }

  // biggest is the longest step of a switch: its moments in time order, each step from the one
  // before (the first from the click), named by where it ends.
  function biggest(rec) {
    const at = PHASES.filter(p => rec.phases[p] != null).map(p => [p, rec.phases[p]]).sort((a, b) => a[1] - b[1]);
    let best = null, prev = 0;
    for (const [p, t] of at) { if (!best || t - prev > best.ms) best = { phase: p, ms: t - prev }; prev = t; }
    return best;
  }
  // rows are the table's lines, the newest first: {to, total, phase, phaseMs, busyMs, queuedMs, flags}.
  function rows(list, n = LISTED) {
    return list.slice(-n).reverse().map(r => {
      const b = biggest(r);
      const name = r.key || String(r.to || '').split('/').filter(Boolean).pop() || '';
      return { to: name, total: r.total, phase: b ? b.phase : '', phaseMs: b ? b.ms : null, busyMs: r.busyMs, queuedMs: r.queuedMaxMs || 0,
        flags: [r.capped && 'capped', r.cut && 'cut', r.terms && r.terms.hiddenLive ? `${r.terms.hiddenLive} hidden live` : ''].filter(Boolean).join(', ') };
    });
  }

  return { KEEP, LISTED, BIG_MS, BIG_SCRIPTS, CAP_MS, QUIET_MS, INPUT_MS, BEFORE_MS, BUCKET_MS, BUCKETS, RING, PHASES, SEEN, ring, count, rate, apiPath, where, push, record, settled, biggest, rows };
})();

if (typeof module !== 'undefined') module.exports = switchperfutil;
