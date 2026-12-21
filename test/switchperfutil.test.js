// Tests for web/switchperfutil.js: the switch-timing recorder's record, its table and the terminals'
// byte counts.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/switchperfutil.js');

test('count and rate: bytes per second over the 2 s before a moment, older buckets forgotten', () => {
  for (const [name, arrivals, at, want] of [
    ['none', [], 5000, 0],
    ['1000 bytes a quarter second for 2 s', Array.from({ length: 8 }, (_, i) => [3000 + i * 250, 1000]), 5000, 4000],
    ['only the last second counted of 4 s', Array.from({ length: 16 }, (_, i) => [1000 + i * 250, 1000]), 5000, 4000],
    ['long ago', [[100, 9999]], 9000, 0],
    ['after the moment', [[3000, 500], [5100, 7000]], 5000, 250],
    ['the ring wrapped many times', Array.from({ length: 100 }, (_, i) => [i * 250, 10]), 25000, 40],
  ]) {
    const r = u.ring();
    for (const [t, n] of arrivals) u.count(r, t, n);
    assert.strictEqual(u.rate(r, at), want, name);
  }
});

test('apiPath and where: a request by its path, a script by its file and place', () => {
  for (const [url, want] of [['http://127.0.0.1:7878/api/changes?project=p&base=', '/api/changes'], ['/api/sessions#x', '/api/sessions'], ['http://h/app.js', 'http://h/app.js']]) assert.strictEqual(u.apiPath(url), want, url);
  for (const [url, pos, want] of [['http://h/web/terminal.js?v=1', 1200, 'terminal.js:1200'], ['http://h/app.js', -1, 'app.js'], ['', 3, '']]) assert.strictEqual(u.where(url, pos), want, url);
});

const SW = (over = {}) => ({ t0: 1000, via: 'click', from: '/ws/KEY-1', to: { path: '/ws/KEY-2', key: 'KEY-2', pid: 'p2' }, marks: {}, settle: 4000, count: 7, ...over });
const SEEN = {
  long: [{ start: 900, dur: 200, attr: 'self' }, { start: 1500, dur: 80, attr: '' }, { start: 3500, dur: 60, attr: '' }, { start: 4500, dur: 90, attr: '' }],
  frames: [{ start: 1050, dur: 120, blocking: 70, render: 12.4, scripts: [{ src: 'app.js:10', fn: 'switchProject', invoker: 'click', dur: 90, layout: 40 }] }],
  requests: [{ path: '/api/dashboard', start: 800, dur: 30, bytes: 10 }, { path: '/api/reviews', start: 700, dur: 5000, queued: 0, server: 4990, bytes: 50, parts: 'lock 4900, tickets 80' },
    { path: '/api/changes', start: 1100, dur: 1800, queued: 1500, server: 280, bytes: 4000 }, { path: '/api/sessions', start: 1200, dur: 20, bytes: 300 }],
};
const PAGE = { now: Date.UTC(2026, 11, 18, 12), age: 1800000, heap: 300 * 1048576, self: 0.42,
  terms: [{ path: '/ws/KEY-2', name: 'KEY-2-1', shown: true, live: true, rate: 9000 }, { path: '/ws/KEY-3', name: 'KEY-3-1', shown: false, live: true, rate: 120000 }, { path: '/ws/KEY-4', name: 'KEY-4-1', shown: false, live: false, rate: 0 }] };

test('record: every field of one switch, its moments from the click', () => {
  const rec = u.record(SW({ marks: { header: 1080, paint: 1090, ready: 2900, termDrawn: 1400, termQuiet: 3200 }, termKept: true, net: { inflight: 3, queued: 5, parked: 0, leader: true, tabs: 2 },
    counts: { dom: 5200, listeners: 900, observed: 40, terms: 3, renderers: 1, atlasPx: 4194304, atlasPages: 2, atlasRenewed: 1 }, termShow: { hiddenBytes: 2400000, backlog: 0 },
    termIdle: [{ task: 'resize while out of view', ms: 4254, name: 'KEY-3-1', path: '/ws/KEY-3', shown: false, size: '200x50', atlasPx: 262144, at: 1500 }] }), SEEN, { ...PAGE, netWait: 640.4, netHeld: 1890.6 });
  assert.deepStrictEqual(rec, {
    v: 1, at: '2026-12-18T12:00:00.000Z', from: '/ws/KEY-1', to: '/ws/KEY-2', key: 'KEY-2', via: 'click',
    phases: { header: 80, paint: 90, ready: 1900, termOpen: null, termDrawn: 400, termQuiet: 2200 }, total: 1900, settle: 3000, capped: false, cut: false, termKept: true,
    busyMs: 100 + 80, busySettleMs: 100 + 80 + 60,
    longTasks: [{ start: -100, dur: 200, attr: 'self' }, { start: 500, dur: 80, attr: '' }, { start: 2500, dur: 60, attr: '' }],
    frames: [{ start: 50, dur: 120, blocking: 70, render: 12, scripts: [{ src: 'app.js:10', fn: 'switchProject', invoker: 'click', dur: 90, layout: 40 }] }],
    gets: [{ path: '/api/changes', start: 100, dur: 1800, queued: 1500, server: 280, bytes: 4000 }, { path: '/api/sessions', start: 200, dur: 20, queued: 0, server: 0, bytes: 300 }],
    getsOpen: [{ path: '/api/reviews', start: -300, dur: 5000, queued: 0, server: 4990, bytes: 50, parts: 'lock 4900, tickets 80' }], queuedMaxMs: 1500,
    net: { inflight: 3, queued: 5, parked: 0, leader: true, tabs: 2, waitMaxMs: 640, heldMaxMs: 1891 },
    counts: { dom: 5200, listeners: 900, observed: 40, terms: 3, renderers: 1, atlasPx: 4194304, atlasPages: 2, atlasRenewed: 1 }, termShow: { hiddenBytes: 2400000, backlog: 0 },
    termIdle: [{ task: 'resize while out of view', ms: 4254, name: 'KEY-3-1', path: '/ws/KEY-3', shown: false, size: '200x50', atlasPx: 262144, at: 1500 }],
    terms: { hiddenLive: 1, hiddenBytesPerSec: 120000, shownLive: 1, list: [
      { ws: '/ws/KEY-2', name: 'KEY-2-1', shown: true, live: true, bytesPerSec: 9000 }, { ws: '/ws/KEY-3', name: 'KEY-3-1', shown: false, live: true, bytesPerSec: 120000 }, { ws: '/ws/KEY-4', name: 'KEY-4-1', shown: false, live: false, bytesPerSec: 0 }] },
    tabAgeMs: 1800000, switches: 7, heapMB: 300, selfMs: 0.42,
  });
});

test('record: a switch without a project, a terminal or a heap reading', () => {
  const rec = u.record(SW({ to: { path: '/ws/KEY-9', key: '', pid: '' }, marks: { header: 1060, paint: 1050 }, capped: true, settle: 11000 }), { long: [], frames: [], requests: [] }, { ...PAGE, heap: null, terms: [] });
  assert.deepStrictEqual([rec.total, rec.phases.ready, rec.termKept, rec.heapMB, rec.capped, rec.terms, rec.key], [60, null, null, null, true, { hiddenLive: 0, hiddenBytesPerSec: 0, shownLive: 0, list: [] }, '']);
  assert.deepStrictEqual([rec.gets, rec.getsOpen, rec.queuedMaxMs, rec.net, rec.counts, rec.termShow, rec.termIdle], [[], [], 0, null, null, null, null]);
});

test('settled: the header and paint, ready with a project, the terminal drawn and quiet when one shows', () => {
  for (const [name, s, want] of [
    ['nothing yet', SW(), false],
    ['header and paint, ready to come', SW({ marks: { header: 1, paint: 1 } }), false],
    ['ready', SW({ marks: { header: 1, paint: 1, ready: 2 } }), true],
    ['no project: no ready', SW({ to: { path: '/ws/x', pid: '' }, marks: { header: 1, paint: 1 } }), true],
    ['a terminal shows, not drawn', SW({ expectTerm: true, marks: { header: 1, paint: 1, ready: 2 } }), false],
    ['drawn, still busy', SW({ expectTerm: true, marks: { header: 1, paint: 1, ready: 2, termDrawn: 3 } }), false],
    ['drawn and quiet', SW({ expectTerm: true, marks: { header: 1, paint: 1, ready: 2, termDrawn: 3, termQuiet: 4 } }), true],
  ]) assert.strictEqual(u.settled(s), want, name);
});

test('rows: the newest first, at most 20, each with its longest step, queue and flags', () => {
  const rec = (key, phases, over = {}) => ({ key, to: '/ws/' + key, phases: { header: null, paint: null, ready: null, termOpen: null, termDrawn: null, termQuiet: null, ...phases }, total: 0, busyMs: 5, terms: { hiddenLive: 0 }, ...over });
  const list = [rec('KEY-1', { header: 80, paint: 90, ready: 1900 }, { total: 1900, busyMs: 120, queuedMaxMs: 1700 }), rec('', { paint: 50, termDrawn: 3800 }, { to: '/ws/nt-tidy', total: 3800, capped: true, terms: { hiddenLive: 3 } })];
  assert.deepStrictEqual(u.rows(list), [
    { to: 'nt-tidy', total: 3800, phase: 'termDrawn', phaseMs: 3750, busyMs: 5, queuedMs: 0, flags: 'capped, 3 hidden live' },
    { to: 'KEY-1', total: 1900, phase: 'ready', phaseMs: 1810, busyMs: 120, queuedMs: 1700, flags: '' },
  ]);
  assert.strictEqual(u.rows(Array.from({ length: 30 }, (_, i) => rec(`KEY-${i}`, { paint: i }))).length, 20);
  assert.strictEqual(u.rows(Array.from({ length: 30 }, (_, i) => rec(`KEY-${i}`, { paint: i })))[0].to, 'KEY-29');
});
