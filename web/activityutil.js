'use strict';
// activityutil.js: the pure part of activity.js, the one list of jobs, holds, undos, results and
// failures every surface reads (design/activity/CONTRACT.md, sections 6 and 7). The bell's sections,
// how often to read the list, what changed between two reads, and the client itself with its fetch,
// timers, tab channel and leadership handed in, so the node tests run two tabs side by side. No DOM;
// the browser sees the global activityutil.

const activityutil = (() => {
  // Reading (contract 3): while anything is held, queued, running or waiting, the leading tab reads
  // the list every FAST_MS for SLOW_AFTER_MS, then every SLOW_MS; with nothing in those states nobody
  // reads it until a revision header says it changed.
  const FAST_MS = 2000, SLOW_MS = 5000, SLOW_AFTER_MS = 60000;
  // A tab showing a hold reads the list once, OUTCOME_MS after its until, for how it went (contract 3).
  const OUTCOME_MS = 300;
  // The server's clock: an answer's now is stamped before it travels, so the time it spent on its way
  // (a loaded machine's event loop holds it hundreds of ms) only ever makes the server look behind.
  // The largest offset heard in the last CLOCK_MS is the closest, and every tab counts a hold's
  // seconds alike. A server clock set back (a restart after a clock change) reads ahead until then.
  const CLOCK_MS = 60000;
  const ENDED = ['done', 'failed', 'stopped', 'undone'];
  const BUSY = ['held', 'queued', 'running', 'waiting'];

  const ended = r => ENDED.includes(r.state);
  const busy = records => records.some(r => BUSY.includes(r.state));

  // pollEvery is how long until the next read: 0 for none, while nothing is busy.
  function pollEvery(records, busySince, now) {
    if (!busy(records)) return 0;
    return now - busySince < SLOW_AFTER_MS ? FAST_MS : SLOW_MS;
  }

  // listed is whether the bell's list shows a record (section 6, "Not listed").
  function listed(r, hidden) {
    if (r.state === 'undone' || r.ask || hidden.has(r.id)) return false;
    if (r.hold && (r.hold.into || (r.hold.keep === false && ended(r)))) return false;
    return true;
  }

  const endedAt = r => r.ended || r.changed || r.at || 0;

  // sections are the bell's: Pending, Running, New (fresh) and Earlier, from the records alone.
  function sections(records) {
    const hidden = new Set(records.filter(r => r.state === 'held').flatMap(r => (r.hold && r.hold.hides) || []));
    const shown = records.filter(r => listed(r, hidden));
    const newest = (a, b) => endedAt(b) - endedAt(a);
    return {
      pending: shown.filter(r => r.state === 'held'),
      running: shown.filter(r => (r.kind === 'job' && ['queued', 'running', 'waiting'].includes(r.state)) || (r.kind === 'hold' && r.state === 'running')),
      fresh: shown.filter(r => ended(r) && !r.seen).sort(newest),
      earlier: shown.filter(r => ended(r) && r.seen).sort((a, b) => (b.state === 'failed') - (a.state === 'failed') || newest(a, b)),
    };
  }

  // diff is what changed from one read to the next: every id added, changed or gone, and the records
  // that reached an end (done, failed, stopped, undone) since.
  function diff(before, after) {
    const was = new Map(before.map(r => [r.id, r])), now = new Map(after.map(r => [r.id, r]));
    const changed = [], endedNow = [];
    for (const r of after) {
      const old = was.get(r.id);
      if (!old || old.changed !== r.changed || old.state !== r.state || old.seen !== r.seen) changed.push(r.id);
      if (ended(r) && (!old || !ended(old))) endedNow.push(r);
    }
    for (const id of was.keys()) if (!now.has(id)) changed.push(id);
    return { changed, ended: endedNow };
  }

  // matches is of()'s filter: every field given must match; name is a job's, place a {view, ref}.
  function matches(r, { key, kind, name, place } = {}) {
    if (key !== undefined && r.key !== key) return false;
    if (kind !== undefined && r.kind !== kind) return false;
    if (name !== undefined && !(r.job && r.job.name === name)) return false;
    if (place && !(r.place && r.place.view === place.view && (place.ref === undefined || r.place.ref === place.ref))) return false;
    return true;
  }

  // routeOf is the request each action sends: an undo goes to the hold's DELETE or the undo's own route.
  function routeOf(action, id, kind) {
    const e = encodeURIComponent(id);
    switch (action) {
      case 'undo': return kind === 'hold' ? { method: 'DELETE', url: `/api/activity/holds/${e}` } : { method: 'POST', url: `/api/activity/${e}/undo` };
      case 'pause': return { method: 'POST', url: `/api/activity/holds/${e}/pause` };
      case 'stop': return { method: 'POST', url: `/api/activity/${e}/stop` };
      case 'retry': return { method: 'POST', url: `/api/activity/${e}/retry` };
    }
    return null;
  }

  // client is CB.activity's engine. deps: fetch(url, init) → Promise<Response>; set(fn, ms) / clear(t)
  // timers; post(msg) to the other tabs; leader() whether this tab reads for all; now() the local clock;
  // emit(detail) for cb:activity; shown() whether the tab is in sight (a hidden one reads no outcome
  // of its own). A tab that reads the list (the leader's poll, a refresh, a header's
  // new rev) posts what it read, and the others take it without reading.
  function client(deps) {
    let records = [], rev = null, offset = 0, busySince = 0, timer = 0, inFlight = null, again = false, first = true, wanted = null;
    let heard = [];
    function hear(serverNow) {
      const t = deps.now();
      heard = heard.filter(h => t - h.at < CLOCK_MS);
      heard.push({ at: t, offset: serverNow - t });
      offset = Math.max(...heard.map(h => h.offset));
    }
    let outcome = 0;
    const asked = new Set(), shown = deps.shown || (() => true);

    function apply(answer) {
      if (!answer || !Array.isArray(answer.records)) return;
      if (answer.now) hear(answer.now);
      // revs only rise (a restart starts above every earlier one): an older list, a slower read
      // another tab posted, would roll this tab back and tell its ends a second time
      if (rev !== null && !first && answer.rev <= rev) { schedule(); return; }
      const d = diff(records, answer.records);
      records = answer.records;
      rev = answer.rev;
      const wasFirst = first;
      first = false;
      if (d.changed.length) deps.emit({ changed: d.changed, ended: wasFirst ? [] : d.ended });
      schedule();
    }

    // read fetches the list (304 when nothing changed) and tells the other tabs what it read. One
    // asked while a read is out goes after it: a change made meanwhile is not in that read's answer.
    // It skips the request scheduler (sched: false): netsched holds a hidden tab's reads until it
    // shows, and the tab that leads the poll is often hidden.
    function read() {
      if (inFlight) { again = true; return inFlight; }
      const url = '/api/activity' + (rev === null ? '' : `?rev=${encodeURIComponent(rev)}`);
      inFlight = Promise.resolve(deps.fetch(url, { headers: { Accept: 'application/json' }, sched: false }))
        .then(res => (res.status === 200 ? res.json() : null))
        .then(answer => {
          if (answer) { apply(answer); deps.post({ t: 'list', answer }); } else schedule();
        })
        .catch(() => schedule())
        .finally(() => {
          inFlight = null;
          const behind = wanted !== null && String(wanted) !== String(rev);
          wanted = null;
          if (again || behind) { again = false; read(); }
        });
      return inFlight;
    }

    function schedule() {
      if (timer) deps.clear(timer);
      timer = 0;
      awaitOutcome();
      const t = deps.now();
      if (!busy(records)) { busySince = 0; return; }
      if (!busySince) busySince = t;
      timer = deps.set(tick, pollEvery(records, busySince, t));
    }

    // awaitOutcome sets one read just after the soonest until of a hold still counting down, once per
    // hold and until (a pause moves its until, and that is read again after).
    function awaitOutcome() {
      if (outcome) deps.clear(outcome);
      outcome = 0;
      const next = records.filter(r => r.state === 'held' && r.until && !(r.hold && r.hold.paused) && !asked.has(`${r.id}@${r.until}`))
        .sort((a, b) => a.until - b.until)[0];
      if (!next) return;
      outcome = deps.set(() => {
        outcome = 0;
        asked.add(`${next.id}@${next.until}`);
        if (shown()) read(); else awaitOutcome();
      }, Math.max(0, next.until - (deps.now() + offset)) + OUTCOME_MS);
    }

    // tick is the poll: only the leader reads; the others keep time, to read if they come to lead.
    function tick() {
      timer = 0;
      if (deps.leader()) read(); else schedule();
    }

    function receive(msg) {
      if (msg && msg.t === 'list') apply(msg.answer);
    }

    // sawRev is a revision header on any /api answer: a new one reads the list once.
    function sawRev(value) {
      if (value === null || value === undefined || value === '' || String(value) === String(rev) || (rev !== null && Number(value) < rev)) return;
      if (inFlight) { wanted = value; return; }
      read();
    }

    // put takes a record in at once (a start route's 202, a hold just made), unless the list holds a
    // newer copy already: a job's end read before its start's answer is put stays, as the revision
    // it came with answers every later read 304. The clock is in ms, so a run that ends at once can
    // share its start's changed: then the ended copy is the newer. Kept out or not, the list is read
    // (a 304 when nothing moved): a Retry in its end's ms is the server's word, not the copy here.
    function put(record, serverNow) {
      if (!record || !record.id) return;
      if (serverNow) hear(serverNow);
      const have = records.find(r => r.id === record.id), a = (have && have.changed) || 0, b = record.changed || 0;
      if (have && (a > b || (a === b && ended(have) && !ended(record)))) { read(); return; }
      const before = records;
      records = [record, ...records.filter(r => r.id !== record.id)].sort((a, b) => (b.at || 0) - (a.at || 0));
      const d = diff(before, records);
      if (d.changed.length) deps.emit(d);
      schedule();
      read();
    }

    // send runs an action and reads the list after it, unless its answer says it changed nothing
    // (unchanged(json)): the answer is its JSON with its status.
    async function send(method, url, body, unchanged = () => false) {
      const init = { method, headers: { 'Content-Type': 'application/json' } };
      if (body !== undefined) init.body = JSON.stringify(body);
      let out = { status: 0 };
      try {
        const res = await deps.fetch(url, init);
        let json = {};
        try { json = await res.json(); } catch { /* an empty answer */ }
        out = { ...json, status: res.status };
      } catch (e) {
        out = { status: 0, error: String((e && e.message) || e) };
      }
      if (!(out.status === 200 && unchanged(out))) read();
      return out;
    }

    // seen marks ids or a key's ended records seen. Arriving in a workspace asks it on every switch,
    // so a key whose records this tab holds, read and current, none ended unseen, sends nothing; an
    // answer that marked nothing reads nothing after.
    function seen(which) {
      const body = Array.isArray(which) ? { ids: which } : which;
      const current = rev !== null && !inFlight && wanted === null;
      if (body && body.key !== undefined && !body.ids && current && !records.some(r => r.key === body.key && ended(r) && !r.seen)) {
        return Promise.resolve({ status: 200, seen: [], skipped: true });
      }
      return send('POST', '/api/activity/seen', body, a => Array.isArray(a.seen) && !a.seen.length);
    }

    const kindOf = id => (records.find(r => r.id === id) || {}).kind;
    const act = (action, id, body) => {
      const route = routeOf(action, id, kindOf(id));
      return send(route.method, route.url, body);
    };

    return {
      all: () => records.filter(r => r.state !== 'undone'),
      of: q => records.filter(r => r.state !== 'undone' && matches(r, q)),
      sections: () => sections(records),
      now: () => deps.now() + offset,
      rev: () => rev,
      seen,
      forget: ids => send('POST', '/api/activity/forget', { ids }, a => Array.isArray(a.forgot) && !a.forgot.length),
      stop: id => act('stop', id),
      retry: id => act('retry', id),
      undo: id => act('undo', id),
      pause: (id, on) => act('pause', id, { on: !!on }),
      put,
      refresh: read,
      receive,
      sawRev,
      polling: () => !!timer,
    };
  }

  return { FAST_MS, SLOW_MS, SLOW_AFTER_MS, OUTCOME_MS, CLOCK_MS, ENDED, BUSY, busy, pollEvery, listed, sections, diff, matches, routeOf, client };
})();

if (typeof module !== 'undefined') module.exports = activityutil;
