// Tests for web/activityutil.js: the bell's sections, how often the list is read, what changed
// between reads, and the client: one tab polls for all, nobody polls while nothing runs or is held,
// a revision header reads the list once, a reload and a restart read it afresh.
const test = require('node:test');
const assert = require('node:assert');
const u = require('../web/activityutil.js');

const rec = (id, state, extra = {}) => ({ id, kind: 'result', state, key: '', text: id, at: 1, changed: 1, seen: false, can: {}, ...extra });

test('sections: pending, running, new and earlier, with what is not listed left out', () => {
  const records = [
    rec('held', 'held', { kind: 'hold', hold: { keep: true, hides: ['hidden'] } }),
    rec('sending', 'running', { kind: 'hold', hold: { keep: true } }),
    rec('job', 'running', { kind: 'job', job: { name: 'space.create' } }),
    rec('queued', 'queued', { kind: 'job', job: { name: 'x' } }),
    rec('waiting', 'waiting', { kind: 'job', job: { name: 'x' } }),
    rec('fresh-old', 'done', { ended: 10 }),
    rec('fresh-new', 'failed', { kind: 'fail', ended: 20 }),
    rec('seen-old-fail', 'failed', { kind: 'fail', seen: true, ended: 5 }),
    rec('seen-new', 'done', { seen: true, ended: 30 }),
    rec('tomb', 'undone', { kind: 'hold', hold: { keep: true } }),
    rec('asked', 'done', { ask: 'ask-1' }),
    rec('into', 'done', { kind: 'hold', hold: { keep: true, into: 'job' } }),
    rec('clear-all', 'done', { kind: 'hold', hold: { keep: false } }),
    rec('hidden', 'done', { ended: 40 }),
  ];
  const s = u.sections(records), names = list => list.map(r => r.id);
  assert.deepStrictEqual(names(s.pending), ['held']);
  assert.deepStrictEqual(names(s.running), ['sending', 'job', 'queued', 'waiting']);
  assert.deepStrictEqual(names(s.fresh), ['fresh-new', 'fresh-old']);
  assert.deepStrictEqual(names(s.earlier), ['seen-old-fail', 'seen-new']);
});

test('sections: a hold\'s hides stop counting once it is no longer held', () => {
  const s = u.sections([rec('clear', 'undone', { kind: 'hold', hold: { keep: false, hides: ['a'] } }), rec('a', 'done', { ended: 1 })]);
  assert.deepStrictEqual(s.fresh.map(r => r.id), ['a']);
});

test('pollEvery: 2 s for a minute of something busy, then 5 s; none while nothing is', () => {
  for (const [name, records, since, now, want] of [
    ['nothing', [rec('a', 'done')], 0, 1000, 0],
    ['a hold, just now', [rec('a', 'held')], 1000, 1000, 2000],
    ['a job, 59.999 s in', [rec('a', 'running')], 0, 59999, 2000],
    ['a job, a minute in', [rec('a', 'running')], 0, 60000, 5000],
    ['queued', [rec('a', 'queued')], 0, 0, 2000],
    ['waiting', [rec('a', 'waiting')], 0, 0, 2000],
  ]) assert.strictEqual(u.pollEvery(records, since, now), want, name);
});

test('diff: changed ids, and the records that just ended', () => {
  const before = [rec('a', 'held'), rec('b', 'done'), rec('gone', 'done'), rec('same', 'running')];
  const after = [rec('a', 'undone', { changed: 2 }), rec('b', 'done', { seen: true }), rec('new', 'failed'), rec('same', 'running')];
  const d = u.diff(before, after);
  assert.deepStrictEqual(d.changed.sort(), ['a', 'b', 'gone', 'new']);
  assert.deepStrictEqual(d.ended.map(r => r.id).sort(), ['a', 'new']);
});

test('matches and routeOf', () => {
  const r = rec('a', 'running', { kind: 'job', key: 'PROJ-1', job: { name: 'cleanup' }, place: { view: 'board', ref: 'PROJ-1' } });
  for (const [q, want] of [
    [{ key: 'PROJ-1' }, true], [{ key: 'PROJ-2' }, false], [{ kind: 'job', name: 'cleanup' }, true], [{ name: 'other' }, false],
    [{ place: { view: 'board' } }, true], [{ place: { view: 'board', ref: 'PROJ-2' } }, false],
  ]) assert.strictEqual(u.matches(r, q), want, JSON.stringify(q));
  assert.deepStrictEqual(u.routeOf('undo', 'a1', 'hold'), { method: 'DELETE', url: '/api/activity/holds/a1' });
  assert.deepStrictEqual(u.routeOf('undo', 'a1', 'undo'), { method: 'POST', url: '/api/activity/a1/undo' });
  assert.deepStrictEqual(u.routeOf('pause', 'a1'), { method: 'POST', url: '/api/activity/holds/a1/pause' });
});

// world is a server and the tabs of one browser: a fake clock with timers, a channel between the
// tabs, the leader's flag, and the server's list, its rev and the reads each tab made.
function world() {
  let now = 1000, seq = 0;
  const timers = [], tabs = [];
  const server = { rev: 1, now: 5000, records: [], reads: [] };
  const w = {
    server, tabs,
    clock: () => now,
    change(records) { server.records = records; server.rev++; },
    tab(name, { leader = false, shown = true } = {}) {
      const tab = { name, leader, shown, events: [] };
      tab.c = u.client({
        fetch: async (url, init) => {
          server.reads.push(name);
          if (init.sched !== false) throw new Error(`${url} went through the request scheduler`);
          const rev = new URL(url, 'http://wb.test').searchParams.get('rev');
          if (rev === String(server.rev)) return { status: 304, json: async () => null };
          return { status: 200, json: async () => ({ rev: server.rev, now: server.now + (now - 1000), records: server.records }) };
        },
        set: (fn, ms) => { const t = { at: now + ms, fn, id: ++seq }; timers.push(t); return t.id; },
        clear: id => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
        post: msg => tabs.filter(t => t !== tab).forEach(t => t.c.receive(structuredClone(msg))),
        leader: () => tab.leader,
        shown: () => tab.shown,
        now: () => now,
        emit: d => tab.events.push(d),
      });
      tabs.push(tab);
      return tab;
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift();
        now = t.at;
        t.fn();
        await settle();
      }
      now = end;
      await settle();
    },
    reads: name => server.reads.filter(n => n === name).length,
  };
  return w;
}

// settle lets the promise chains of reads in flight run to their ends (no time passes).
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

test('client: two tabs, one poll, and both see every change', async () => {
  const w = world();
  w.change([rec('h', 'held', { kind: 'hold', hold: { keep: true } })]);
  const a = w.tab('a', { leader: true }), b = w.tab('b');
  a.c.refresh(); b.c.refresh();
  await settle();
  w.server.reads.length = 0;
  await w.advance(10000);
  assert.strictEqual(w.reads('a'), 5, 'the leader reads every 2 s');
  assert.strictEqual(w.reads('b'), 0, 'the other tab never reads');
  w.change([rec('h', 'done', { kind: 'hold', changed: 2, hold: { keep: true } })]);
  await w.advance(2000);
  for (const tab of [a, b]) {
    assert.strictEqual(tab.c.all()[0].state, 'done', tab.name);
    assert.deepStrictEqual(tab.events.at(-1).ended.map(r => r.id), ['h'], tab.name);
  }
});

test('client: the poll slows after a minute and stops when nothing is busy', async () => {
  const w = world();
  w.change([rec('j', 'running', { kind: 'job' })]);
  const a = w.tab('a', { leader: true });
  a.c.refresh();
  await settle();
  w.server.reads.length = 0;
  await w.advance(60000);
  assert.strictEqual(w.reads('a'), 30, 'every 2 s for the first minute');
  w.server.reads.length = 0;
  await w.advance(20000);
  assert.strictEqual(w.reads('a'), 4, 'then every 5 s');
  w.change([rec('j', 'done', { kind: 'job', changed: 2 })]);
  await w.advance(5000);
  assert.strictEqual(a.c.polling(), false);
  w.server.reads.length = 0;
  await w.advance(600000);
  assert.strictEqual(w.reads('a'), 0, 'nothing busy: no reads');
});

test('client: a new revision on any answer reads once; the same one reads nothing', async () => {
  const w = world();
  const a = w.tab('a', { leader: true }), b = w.tab('b');
  a.c.refresh(); b.c.refresh();
  await settle();
  w.server.reads.length = 0;
  a.c.sawRev(String(w.server.rev));
  await settle();
  assert.strictEqual(w.reads('a'), 0);
  w.change([rec('r', 'done', { kind: 'result' })]);
  b.c.sawRev(String(w.server.rev));
  b.c.sawRev(String(w.server.rev));
  await settle();
  assert.strictEqual(w.reads('b'), 1, 'one read for the header, its twin joins it');
  assert.strictEqual(w.reads('a'), 0, 'the other tab takes what b read');
  assert.deepStrictEqual(a.c.all().map(r => r.id), ['r']);
});

test('client: a hold just made shows at once, and its clock is the server\'s', async () => {
  const w = world();
  const a = w.tab('a', { leader: true });
  a.c.refresh();
  await settle();
  const held = rec('h1', 'held', { kind: 'hold', at: 2, hold: { keep: true } });
  a.c.put(held, 9000);
  assert.deepStrictEqual(a.c.sections().pending.map(r => r.id), ['h1']);
  assert.strictEqual(a.c.now(), 9000);
  assert.strictEqual(a.c.polling(), true);
});

test('client: an answer held up on its way does not set the clock back; a minute on, the newest answers alone count', async () => {
  const w = world();
  const a = w.tab('a', { leader: true });
  a.c.refresh();
  await settle();
  assert.strictEqual(a.c.now(), 5000);
  // a 201 stamped at the server's 5000 that reached this tab 600 ms on (a loaded event loop)
  await w.advance(600);
  a.c.put(rec('h1', 'held', { kind: 'hold', at: 2, hold: { keep: true } }), 5000);
  assert.strictEqual(a.c.now(), 5600);
  await w.advance(u.CLOCK_MS);
  a.c.put(rec('h2', 'held', { kind: 'hold', at: 3, hold: { keep: true } }), 64000);
  assert.strictEqual(a.c.now(), 64000);
});

// A start route's 202 can be put after the list already read the job's end (a run that fails at
// once, a tab slow to put it): the older copy must not stand in for the end, which a 304 would then
// never bring back (bg-work round 8, found by the reword sweep).
test('client: put keeps the newer of a record, so a start answered after its end was read keeps the end', async () => {
  const w = world();
  const a = w.tab('a', { leader: true });
  const started = rec('j1', 'running', { kind: 'job', at: 2, changed: 10 });
  w.change([rec('j1', 'failed', { kind: 'job', at: 2, changed: 20, ended: 20 })]);
  a.c.refresh();
  await settle();
  a.c.put(started);
  await settle();
  assert.deepStrictEqual(a.c.all().map(r => [r.id, r.state]), [['j1', 'failed']]);
  a.c.put(rec('j1', 'running', { kind: 'job', at: 2, changed: 30 }));
  assert.deepStrictEqual(a.c.all().map(r => [r.id, r.state]), [['j1', 'running']], 'a newer copy still goes in at once');

  // the clock is in ms: an end in its start's ms is still the newer
  const b = w.tab('b');
  w.change([rec('j2', 'failed', { kind: 'job', at: 3, changed: 40, ended: 40 })]);
  b.c.refresh();
  await settle();
  b.c.put(rec('j2', 'running', { kind: 'job', at: 3, changed: 40 }));
  assert.deepStrictEqual(b.c.all().map(r => [r.id, r.state]), [['j2', 'failed']]);

  // a Retry in its end's ms: the copy kept out, the list read at once has it running (fable-loading)
  const c = w.tab('c');
  w.change([rec('j3', 'failed', { kind: 'job', at: 4, changed: 50, ended: 50 })]);
  c.c.refresh();
  await settle();
  w.change([rec('j3', 'running', { kind: 'job', at: 4, changed: 50 })]);
  const readsWere = w.reads('c');
  c.c.put(rec('j3', 'running', { kind: 'job', at: 4, changed: 50 }));
  await settle();
  assert.deepStrictEqual([w.reads('c') - readsWere, c.c.all().map(r => [r.id, r.state])], [1, [['j3', 'running']]], 'a put kept out reads the list');
});

test('client: a reload reads the list and says nothing has ended; a restart\'s new list is read whole', async () => {
  const w = world();
  w.change([rec('old', 'done'), rec('f', 'failed', { kind: 'fail' })]);
  const a = w.tab('a', { leader: true });
  a.c.refresh();
  await settle();
  assert.deepStrictEqual(a.events, [{ changed: ['old', 'f'], ended: [] }]);
  w.server.rev = 1800000000000; // a restart: the rev starts at the server's clock
  w.server.records = [rec('h', 'failed', { kind: 'hold', text: 'Not sent: Workbench restarted', hold: { keep: true } })];
  a.c.sawRev(String(w.server.rev));
  await settle();
  assert.deepStrictEqual(a.c.all().map(r => r.text), ['Not sent: Workbench restarted']);
  assert.deepStrictEqual(a.events.at(-1).ended.map(r => r.id), ['h']);
});

test('client: an action sends its route and reads the list after', async () => {
  const w = world();
  const sent = [];
  w.change([rec('h', 'held', { kind: 'hold', hold: { keep: true } }), rec('u', 'done', { kind: 'undo' }), rec('p', 'done', { key: 'PROJ-1' })]);
  const a = u.client({
    fetch: async (url, init = {}) => {
      if (url.startsWith('/api/activity?') || url === '/api/activity') return { status: 200, json: async () => ({ rev: w.server.rev, now: 1, records: w.server.records }) };
      sent.push(`${init.method} ${url} ${init.body || ''}`);
      return { status: 409, json: async () => ({ record: { id: 'h' } }) };
    },
    set: () => 1, clear: () => {}, post: () => {}, leader: () => true, now: () => 0, emit: () => {},
  });
  a.refresh();
  await settle();
  const out = await a.undo('h');
  await a.undo('u');
  await a.pause('h', true);
  await a.seen({ key: 'PROJ-1' });
  await a.forget(['u']);
  assert.strictEqual(out.status, 409);
  assert.deepStrictEqual(sent, [
    'DELETE /api/activity/holds/h ', 'POST /api/activity/u/undo ', 'POST /api/activity/holds/h/pause {"on":true}',
    'POST /api/activity/seen {"key":"PROJ-1"}', 'POST /api/activity/forget {"ids":["u"]}',
  ]);
});

test('client: a tab in sight reads once just after a hold\'s until; a hidden one does not', async () => {
  for (const [name, shown, want] of [['in sight', true, 1], ['hidden', false, 0]]) {
    const w = world();
    // the server's clock runs 4000 ms ahead of the tabs'; the hold's until is 3 s from the server's now
    w.change([rec('h', 'held', { kind: 'hold', until: 5000 + 3000, hold: { keep: true } })]);
    const b = w.tab('b', { shown });
    b.c.refresh();
    await settle();
    w.server.reads.length = 0;
    await w.advance(3000 + u.OUTCOME_MS - 1);
    assert.strictEqual(w.reads('b'), 0, `${name}: not before until`);
    await w.advance(1);
    assert.strictEqual(w.reads('b'), want, `${name}: just after until`);
    await w.advance(60000);
    assert.strictEqual(w.reads('b'), want, `${name}: once, though the hold is still held`);
  }
});

test('client: a paused hold awaits no outcome until it resumes with a new until', async () => {
  const w = world();
  w.change([rec('h', 'held', { kind: 'hold', until: 5000 + 1000, hold: { keep: true, paused: true } })]);
  const b = w.tab('b');
  b.c.refresh();
  await settle();
  w.server.reads.length = 0;
  await w.advance(30000);
  assert.strictEqual(w.reads('b'), 0, 'paused');
  w.change([rec('h', 'held', { kind: 'hold', changed: 2, until: 5000 + 30000 + 2000, hold: { keep: true } })]);
  b.c.sawRev(String(w.server.rev));
  await settle();
  w.server.reads.length = 0;
  await w.advance(2000 + u.OUTCOME_MS);
  assert.strictEqual(w.reads('b'), 1, 'resumed: read after its new until');
});

test('client: an older list another tab posted is dropped, so an end is told once', async () => {
  const w = world();
  const held = { rev: 5, now: 5000, records: [rec('h', 'held', { kind: 'hold', hold: { keep: true } })] };
  const done = { rev: 6, now: 5000, records: [rec('h', 'done', { kind: 'hold', changed: 2, hold: { keep: true } })] };
  w.server.rev = 6;
  w.server.records = done.records;
  const a = w.tab('a', { leader: true });
  a.c.receive({ t: 'list', answer: held });
  a.c.receive({ t: 'list', answer: done });
  a.c.receive({ t: 'list', answer: held });
  a.c.receive({ t: 'list', answer: done });
  a.c.sawRev('5');
  await settle();
  assert.deepStrictEqual(a.events.flatMap(e => e.ended.map(r => r.id)), ['h'], 'the end is told once');
  assert.deepStrictEqual([a.c.rev(), a.c.all()[0].state], [6, 'done']);
  assert.strictEqual(w.reads('a'), 0, 'an older rev on an answer reads nothing');
});

test('client: seen by key sends nothing when the list has nothing unseen there, and reads only after it marked something', async () => {
  for (const [name, records, answer, want] of [
    ['nothing ended unseen for the key', [rec('p', 'done', { key: 'PROJ-1', seen: true }), rec('q', 'done', { key: 'PROJ-2' }), rec('r', 'running', { key: 'PROJ-1' })], null, []],
    ['one ended unseen, marked', [rec('p', 'done', { key: 'PROJ-1' })], { seen: ['p'] }, ['POST /api/activity/seen', 'GET /api/activity']],
    ['one ended unseen, another tab marked it first', [rec('p', 'done', { key: 'PROJ-1' })], { seen: [] }, ['POST /api/activity/seen']],
  ]) {
    const sent = [];
    const c = u.client({
      fetch: async (url, init = {}) => {
        if (url.startsWith('/api/activity') && (init.method || 'GET') === 'GET') {
          sent.push('GET /api/activity');
          return { status: 200, json: async () => ({ rev: 1, now: 1, records }) };
        }
        sent.push(`${init.method} ${url}`);
        return { status: 200, json: async () => ({ rev: 2, now: 1, ...answer }) };
      },
      set: () => 1, clear: () => {}, post: () => {}, leader: () => true, now: () => 0, emit: () => {},
    });
    await c.refresh();
    await settle();
    sent.length = 0;
    await c.seen({ key: 'PROJ-1' });
    await settle();
    assert.deepStrictEqual(sent, want, name);
  }
});

test('client: a forget that forgot nothing reads nothing after', async () => {
  const sent = [];
  const c = u.client({
    fetch: async (url, init = {}) => {
      sent.push(`${init.method || 'GET'} ${url.split('?')[0]}`);
      if ((init.method || 'GET') === 'GET') return { status: 200, json: async () => ({ rev: 1, now: 1, records: [] }) };
      return { status: 200, json: async () => ({ rev: 1, now: 1, forgot: [], kept: ['x'] }) };
    },
    set: () => 1, clear: () => {}, post: () => {}, leader: () => true, now: () => 0, emit: () => {},
  });
  await c.refresh();
  await settle();
  sent.length = 0;
  await c.forget(['x']);
  await settle();
  assert.deepStrictEqual(sent, ['POST /api/activity/forget']);
});
