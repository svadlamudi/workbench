'use strict';
// activitystub.js: a stand-in for the activity client (design/activity/CONTRACT.md section 7) of the
// shape the bell reads, in place of the page's own (activity.js) so a case sets the records: CB.activity.all(),
// of(query) (activityutil's filter: key, kind, a job's name, place), sections() (section 6's rules),
// now(), open(id), seen(ids | {key}), forget(ids), stop(id) (it ends seen), retry(id), undo(id),
// pause(id, on), and refresh(), rev(), polling() that read nothing, with cb:activity {changed,
// ended} as records change;
// CB.notify.hold(...), a 5 s hold
// kept by the server's rules (section 3: its clock, 30 s of pause in all, Undo racing the send).
// ACT.add puts a record in, ACT.end ends one as the server's next read would tell it, ACT.calls is
// every call the bell made, ACT.latency the time a hold takes to be made (a server's round trip),
// ACT.refuse(id, answer) has the server refuse that record's next retry with answer ({status, error}),
// as activityutil's client answers; a retry taken answers {status: 202}. ACT.change(id, extra) changes
// a record as a later read would tell it, ending nothing.
(() => {
  const CB = window.CB;
  const recs = [];
  const calls = [];
  const refusals = new Map();
  let n = 0;
  const find = id => recs.find(r => r.id === id) || null;
  const ENDED = ['done', 'failed', 'stopped'];
  const tell = (changed, ended = []) => CB.emit('activity', { changed, ended: ended.map(r => ({ ...r })) });
  const timers = new Map();

  function goOut(id) {
    const r = find(id);
    if (!r || r.state !== 'held') return;
    clearTimeout(timers.get(id));
    const c = r.commit || {};
    if (c.url === '/api/activity/forget') forget(c.body.ids, true);
    Object.assign(r, { state: 'done', text: r.done || r.text, ended: Date.now(), until: 0, seen: true });
    const resolve = r.resolve;
    delete r.resolve;
    if (r.hold.keep === false) recs.splice(recs.indexOf(r), 1);
    tell([id], [r]);
    if (resolve) resolve({ state: 'done', answer: { status: 200, body: { ok: true } } });
  }
  function arm(r) {
    clearTimeout(timers.get(r.id));
    if (r.state === 'held' && !r.hold.paused) timers.set(r.id, setTimeout(() => goOut(r.id), Math.max(0, r.until - Date.now())));
  }
  function forget(ids, quiet = false) {
    const gone = [];
    for (const id of ids) { const r = find(id); if (r && ENDED.includes(r.state)) { recs.splice(recs.indexOf(r), 1); gone.push(id); } }
    if (!quiet) tell(gone);
  }

  // sections are section 6's: what is listed, in which section and order
  const RUNS = ['queued', 'running', 'waiting'];
  function sections() {
    const all = CB.activity.all(), h = r => r.hold || {};
    const hidden = new Set(all.filter(r => r.state === 'held').flatMap(r => h(r).hides || []));
    const l = all.filter(r => r.state !== 'undone' && !r.ask && !h(r).into && !(h(r).keep === false && ENDED.includes(r.state)) && !hidden.has(r.id));
    const at = r => r.ended || r.changed || r.at || 0, newest = (a, b) => at(b) - at(a), started = (a, b) => (b.at || 0) - (a.at || 0);
    const ended = l.filter(r => ENDED.includes(r.state));
    return {
      pending: l.filter(r => r.state === 'held').sort(started),
      running: l.filter(r => (r.kind === 'job' && RUNS.includes(r.state)) || (r.kind === 'hold' && r.state === 'running')).sort(started),
      fresh: ended.filter(r => !r.seen).sort(newest),
      earlier: ended.filter(r => r.seen).sort((a, b) => ((b.state === 'failed') - (a.state === 'failed')) || newest(a, b)),
    };
  }

  const matches = (r, { key, kind, name, place } = {}) => (key === undefined || r.key === key) && (kind === undefined || r.kind === kind)
    && (name === undefined || (!!r.job && r.job.name === name))
    && (!place || (!!r.place && r.place.view === place.view && (place.ref === undefined || r.place.ref === place.ref)));
  CB.activity = {
    sections,
    of: q => CB.activity.all().filter(r => r.state !== 'undone' && matches(r, q)),
    refresh() {},
    rev: () => n,
    polling: () => false,
    all: () => recs.map(r => { const { resolve, commit, done, ...rest } = r; return { ...rest, hold: r.hold && { ...r.hold }, can: r.can && { ...r.can } }; }),
    now: () => Date.now(),
    seen(what) {
      calls.push(['seen', Array.isArray(what) ? what.slice() : { ...what }]);
      const hit = recs.filter(r => ENDED.includes(r.state) && !r.seen && (Array.isArray(what) ? what.includes(r.id) : r.key === what.key));
      for (const r of hit) r.seen = true;
      tell(hit.map(r => r.id));
    },
    forget(ids) { calls.push(['forget', ids.slice()]); forget(ids); },
    // open: the record's go (a job's dialog or place, any other record's view); it marks the record seen
    open(id) {
      calls.push(['open', id]);
      const r = find(id), go = r && r.go;
      if (r && ENDED.includes(r.state) && !r.seen) { r.seen = true; tell([id]); }
      if (go && go.view === 'workspace') CB.ws.open(go.args.path);
    },
    stop(id) { calls.push(['stop', id]); const r = find(id); if (r) { Object.assign(r, { state: 'stopped', text: 'Stopped: ' + r.text, ended: Date.now(), seen: true }); tell([id], [r]); } },
    retry(id) {
      calls.push(['retry', id]);
      const no = refusals.get(id);
      if (no) { refusals.delete(id); return Promise.resolve({ ...no }); }
      const r = find(id);
      if (r) { Object.assign(r, { state: 'running', also: '', ended: 0, at: Date.now(), changed: Date.now() }); tell([id]); }
      return Promise.resolve({ status: 202 });
    },
    undo(id) {
      calls.push(['undo', id]);
      const r = find(id);
      if (!r || r.state !== 'held') return Promise.resolve(false);
      clearTimeout(timers.get(id));
      recs.splice(recs.indexOf(r), 1);
      tell([id]);
      if (r.resolve) r.resolve({ state: 'undone' });
      return Promise.resolve(true);
    },
    pause(id, on) {
      calls.push(['pause', id, on]);
      const r = find(id), t = Date.now();
      if (!r || r.state !== 'held' || !!r.hold.paused === on) return;
      if (on) {
        const most = Math.max(0, 30000 - r.pausedFor);
        Object.assign(r.hold, { paused: true, left: r.until - t });
        r.pausedAt = t;
        r.until = 0;
        clearTimeout(timers.get(id));
        timers.set(id, setTimeout(() => CB.activity.pause(id, false), most));
      } else {
        r.pausedFor += t - r.pausedAt;
        r.until = t + r.hold.left;
        Object.assign(r.hold, { paused: false, left: 0 });
        arm(r);
      }
      tell([id]);
    },
  };
  CB.notify = Object.assign(CB.notify || {}, {
    hold({ key = '', place = null, text, done = '', go = null, commit, hides = [], keep = true }) {
      calls.push(['hold', { text, hides: hides.slice(), keep, commit }]);
      return new Promise(resolve => setTimeout(() => {
        const t = Date.now(), r = { id: 'a' + (++n), kind: 'hold', state: 'held', key, place, text, done, go, at: t, changed: t, ended: 0, until: t + 5000, seen: false, can: { undo: true }, hold: { left: 0, paused: false, hides, keep }, commit, resolve, pausedFor: 0, pausedAt: 0 };
        recs.unshift(r);
        arm(r);
        tell([r.id]);
      }, window.ACT.latency));
    },
  });

  window.ACT = {
    calls,
    latency: 0,             // ms the server takes to make a hold
    find: id => { const r = find(id); return r && { ...r }; },
    add(r) {
      const t = Date.now();
      const rec = { kind: 'job', state: 'running', key: '', text: '', at: t, changed: t, ended: 0, until: 0, seen: false, can: {}, ...r };
      if (rec.kind === 'job') rec.job = { name: 'space.create', step: '', ...(r.job || {}) };
      recs.unshift(rec);
      tell([rec.id], ENDED.includes(rec.state) ? [rec] : []);
      return rec.id;
    },
    end(id, state, extra = {}) {
      const r = find(id);
      Object.assign(r, { state, ended: Date.now(), changed: Date.now(), ...extra });
      tell([id], [r]);
    },
    refuse(id, answer) { refusals.set(id, answer); },
    // change changes a record as a later read tells it, nothing ending (its seen arriving, say)
    change(id, extra) { Object.assign(find(id), extra); tell([id]); },
    reset() { for (const r of recs) clearTimeout(timers.get(r.id)); recs.length = 0; calls.length = 0; refusals.clear(); tell([]); },
    writes: () => calls.filter(c => c[0] !== 'pause' && c[0] !== 'open'),
  };
})();
