// notifyfake.js: a stand-in for the activity store's server side (design/activity/CONTRACT.md section
// 3), answering as internal/activity does: the list (GET /api/activity: {rev, now, records}, newest
// first), the hold clock (5 s, 30 s of pause in all), going out, undos' ways back, notes, seen,
// forget, retry (a failed hold held again as the same record) and a restart that turns every held
// record into "Not sent: Workbench restarted". Every answer is JSON; a 201, a DELETE, a pause, an
// undo and a retry answer {record, now}.
//
// notify.html keeps it in the top page, so its frames are tabs of one Workbench (notifyframe.js);
// a full-app page has it beside its own stub server (activityfake.js). Each tab registered in tabs
// reads the list again on every change, as an /api answer's new X-WB-Activity revision has it do.
// A hold's commit and an undo's way back go to state.send(request) → {status, body} once a page sets
// it (activityfake.js: the page's own stub server); without it they are kept in SENT and UNDONE and
// answered 200, or 500 with the commit's `fails` words. A record the server would refuse (its
// checkCommit: a commit, way back or retry that is no write under /api/, a hold of a hold, a body
// over 256 KiB; a hold, undo or note with no words) is answered as the server does, 400 or 413, and
// marks the page refused (REFUSED), which run.mjs fails.
window.FAKE = (() => {
  const records = [], kept = new Map(), timers = new Map(), tabs = new Set();
  // ACTS is every action posted on a record (POST /api/activity/<id>/retry, stop, undo...), as sent
  const SENT = [], UNDONE = [], ACTS = [];
  // REFUSED are the records the page asked for that the server would refuse (refused): each marks the
  // page's <html data-refused>, which run.mjs fails the page on; takeRefused hands a case that sends
  // one on purpose the list, and clears the mark
  const REFUSED = [];
  const markRefused = () => {
    const el = document.documentElement;
    if (!REFUSED.length) { delete el.dataset.refused; return; }
    el.dataset.refused = REFUSED.map(x => `${x.what} ${x.status}: ${x.why}`).join(' | ');
  };
  const takeRefused = () => { const out = REFUSED.splice(0); markRefused(); return out; };
  let n = 0, rev = 1;
  // quiet: the tabs are not told (a change on its way, as a race has it); down: Workbench does not
  // answer at all, every request failing as a fetch to a server gone does
  const state = { quiet: false, send: null, down: false };
  const now = () => Date.now();
  // holdFor is a hold's time: the server's 5 s, or the page's own notifyutil.LIFE.hold where a case
  // set it, so a case that shortens or lengthens the hold has it so here too
  const holdFor = () => (typeof notifyutil !== 'undefined' && notifyutil.LIFE && +notifyutil.LIFE.hold) || 5000;
  const undoFor = () => (typeof notifyutil !== 'undefined' && notifyutil.LIFE && +notifyutil.LIFE.undo) || 5000; // an undo's window, the same way
  const clone = r => JSON.parse(JSON.stringify(r));
  const find = id => records.find(r => r.id === id);
  // wire is a record as the store sends it: can's three always, until always, the rest left out empty
  const wire = r => {
    const w = clone(r), c = w.can || {};
    w.can = { undo: !!c.undo, stop: !!c.stop, retry: !!c.retry };
    w.until = w.until || 0;
    for (const k of ['also', 'place', 'go', 'ended', 'auto']) if (!w[k]) delete w[k];
    if (w.hold) { if (!w.hold.answer) delete w.hold.answer; if (!(w.hold.hides || []).length) delete w.hold.hides; }
    return w;
  };
  const ok = (status, json) => ({ status, json: { ...json, now: now() } });
  // tell every tab: each reads the list again, as netsched's refetch on a new revision does
  function changed() {
    rev++;
    if (state.quiet) return;
    for (const w of [...tabs]) {
      if (!w || w.closed || !w.CB) { tabs.delete(w); continue; }
      try { if (w.CB.activity && typeof w.CB.activity.refresh === 'function') w.CB.activity.refresh(); } catch { tabs.delete(w); }
    }
  }
  const list = () => ({ rev, now: now(), records: records.slice().sort((a, b) => b.at - a.at || (b.id < a.id ? -1 : 1)).map(wire) });
  // sent runs a request the server makes (a commit, a way back): {status, body}
  async function sent(q) {
    if (typeof state.send === 'function') {
      try { return await state.send(q); } catch (e) { return { status: 0, body: { error: String((e && e.message) || e) } }; }
    }
    return q.fails ? { status: 500, body: { error: q.fails } } : { status: 200, body: { ok: true } };
  }
  const why = a => (a.status === 401 ? 'you were signed out' : (a.body && (a.body.error || a.body.output)) || (typeof a.body === 'string' && a.body) || (a.status ? `HTTP ${a.status}` : 'Workbench could not reach it'));
  function arm(r) { clearTimeout(timers.get(r.id)); timers.set(r.id, setTimeout(() => goOut(r), Math.max(0, r.until - now()))); }
  async function goOut(r) {
    if (!r || r.state !== 'held') return;
    const k = kept.get(r.id);
    r.state = 'running'; r.until = 0; r.can = {};
    SENT.push({ id: r.id, ...k.commit });
    const a = await sent(k.commit), good = a.status >= 200 && a.status < 300;
    r.state = good ? 'done' : 'failed';
    r.text = good ? k.done || k.text : `${k.failed || 'Not sent'}: ${why(a)}`;
    r.ended = r.changed = now();
    r.can = good ? {} : { retry: true };
    r.hold.answer = { status: a.status, body: a.body };
    changed();
  }
  // COMMIT_MAX is the most a kept request's body holds, as internal/activity's CommitMax
  const COMMIT_MAX = 256 << 10;
  // checkCommit refuses a kept request (a hold's commit, an undo's way back, a failure's retry) as
  // internal/activity's checkCommit does: why, or '' when it is fine. big says a body over COMMIT_MAX,
  // which the server answers 413, the rest 400.
  function checkCommit(c) {
    if (!c || typeof c !== 'object') return { why: 'say what to send' };
    const method = String(c.method || '').toUpperCase();
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return { why: `"${c.method}" is not a write` };
    const url = String(c.url || '');
    if (!url.startsWith('/') || url.startsWith('//') || /[#]/.test(url)) return { why: `"${url}" is not a path of Workbench's` };
    const p = url.replace(/\?.*$/, '');
    const clean = '/' + p.split('/').filter(Boolean).reduce((out, s) => (s === '..' ? out.slice(0, -1) : s === '.' ? out : [...out, s]), []).join('/');
    if (!p.startsWith('/api/') || clean !== p) return { why: `"${url}" is not under /api/` };
    if (p === '/api/activity/holds' || p.startsWith('/api/activity/holds/')) return { why: 'a hold cannot hold a hold' };
    let raw = '';
    if (c.body !== undefined && c.body !== null) {
      try { raw = JSON.stringify(c.body); } catch { return { why: 'the request body is not JSON' }; }
      if (typeof raw !== 'string') return { why: 'the request body is not JSON' };
    }
    if (new TextEncoder().encode(raw).length > COMMIT_MAX) return { why: 'the request body is over 256 KiB', big: true };
    return { why: '' };
  }
  // refused is what make answers for a body the server would refuse: {status, why}, or null
  function refused(what, b) {
    const text = s => String(s || '').trim();
    let c = null;
    if (what === 'holds') { if (!text(b.text)) return { status: 400, why: 'a hold says what it holds' }; c = checkCommit(b.commit); }
    else if (what === 'undos') { if (!b.text) return { status: 400, why: 'an undo says what was done' }; c = checkCommit(b.undo); }
    else {
      if (!b.text) return { status: 400, why: 'a note says what happened' };
      if (b.kind !== 'fail' && b.kind !== 'result') return { status: 400, why: 'a note is a result or a fail' };
      if (b.kind !== 'fail' && b.retry) return { status: 400, why: 'only a failure is tried again' };
      if (b.retry) c = checkCommit(b.retry);
    }
    return c && c.why ? { status: c.big ? 413 : 400, why: c.why } : null;
  }
  function make(what, b) {
    const t = now(), id = 'a' + String(++n).padStart(4, '0');
    const base = { id, key: b.key || '', place: b.place || null, text: b.text || '', also: b.also || '', at: t, changed: t, ended: 0, auto: !!b.auto, go: b.go || null, seen: !!b.seen, can: {} };
    let r;
    if (what === 'holds') {
      r = { ...base, kind: 'hold', state: 'held', until: t + holdFor(), can: { undo: true }, hold: { left: holdFor(), paused: false, hides: b.hides || [], keep: b.keep !== false, answer: null } };
      kept.set(id, { commit: b.commit, done: b.done, failed: b.failed || '', text: r.text, used: 0 });
      records.push(r);
      arm(r);
    } else if (what === 'undos') {
      r = { ...base, kind: 'undo', state: 'done', ended: t, until: t + undoFor(), can: { undo: true } };
      kept.set(id, { undo: b.undo });
      records.push(r);
      setTimeout(() => { if (r.state === 'done') { r.can = {}; r.until = 0; changed(); } }, r.until - t);
    } else {
      r = { ...base, kind: b.kind, state: b.kind === 'fail' ? 'failed' : 'done', ended: t, can: b.retry ? { retry: true } : {} };
      if (b.retry) kept.set(id, { retry: b.retry });
      records.push(r);
    }
    changed();
    return r;
  }
  // pause answers whether the hold is still held
  function pause(id, on) {
    const r = find(id), k = r && kept.get(id);
    if (!r || r.kind !== 'hold' || r.state !== 'held') return false;
    if (!!r.hold.paused === !!on) return true;
    if (on) {
      if (k.used >= 30000) return true;
      clearTimeout(timers.get(id));
      r.hold.left = Math.max(0, r.until - now()); r.hold.paused = true; r.until = 0; k.since = now();
      k.cap = setTimeout(() => pause(id, false), 30000 - k.used);
    } else {
      clearTimeout(k.cap);
      k.used += now() - k.since;
      r.hold.paused = false; r.until = now() + r.hold.left;
      arm(r);
    }
    r.changed = now();
    changed();
    return true;
  }
  // route answers an /api/activity request: { status, json }; async, as a way back runs first
  async function route(method, url, body) {
    if (state.down) throw new TypeError('Failed to fetch');
    const path = String(url).replace(/^.*\/api\/activity/, '').replace(/\?.*$/, '');
    let m;
    if (method === 'POST' && /^\/[^/]+\/[a-z]+$/.test(path) && !/^\/holds\//.test(path)) ACTS.push('POST /api/activity' + path);
    if (method === 'GET' && path === '') return { status: 200, json: list() };
    if (method === 'POST' && (m = /^\/(holds|undos|notes)$/.exec(path))) {
      const no = refused(m[1], body || {});
      if (no) { REFUSED.push({ what: m[1], status: no.status, why: no.why }); markRefused(); return { status: no.status, json: { error: no.why } }; }
      return ok(201, { record: wire(make(m[1], body || {})) });
    }
    if (method === 'DELETE' && (m = /^\/holds\/([^/]+)$/.exec(path))) {
      const r = find(decodeURIComponent(m[1]));
      if (!r) return { status: 404, json: { error: 'no such record' } };
      if (r.state !== 'held') return ok(409, { record: wire(r) });
      clearTimeout(timers.get(r.id));
      r.state = 'undone'; r.can = {}; r.until = 0; r.changed = r.ended = now();
      changed();
      return ok(200, { record: wire(r) });
    }
    if (method === 'POST' && (m = /^\/holds\/([^/]+)\/pause$/.exec(path))) {
      const r = find(decodeURIComponent(m[1]));
      if (!r) return { status: 404, json: { error: 'no such record' } };
      return ok(pause(r.id, !!(body && body.on)) ? 200 : 409, { record: wire(r) });
    }
    if (method === 'POST' && (m = /^\/([^/]+)\/undo$/.exec(path))) {
      const r = find(decodeURIComponent(m[1]));
      if (!r) return { status: 404, json: { error: 'no such record' } };
      if (!(r.can && r.can.undo) || r.until <= now()) return ok(409, { record: wire(r) });
      const back = kept.get(r.id).undo;
      UNDONE.push({ id: r.id, ...back });
      const a = await sent(back);
      r.changed = r.ended = now(); r.can = {}; r.until = 0;
      if (!(a.status >= 200 && a.status < 300)) {
        r.state = 'failed'; r.also = `Not undone: ${why(a)}`;
        changed();
        return ok(502, { record: wire(r), answer: { status: a.status, body: a.body }, error: why(a) });
      }
      r.state = 'undone';
      changed();
      return ok(200, { record: wire(r), answer: { status: a.status, body: a.body } });
    }
    if (method === 'POST' && path === '/forget') {
      const forgot = [], keptIds = [];
      for (const id of (body && body.ids) || []) {
        const r = find(id);
        if (r && r.state !== 'held' && r.state !== 'running') { records.splice(records.indexOf(r), 1); forgot.push(id); } else if (r) keptIds.push(id);
      }
      if (forgot.length) changed();
      return ok(200, { rev, forgot, kept: keptIds });
    }
    if (method === 'POST' && path === '/seen') {
      const ids = (body && body.ids) || records.filter(r => body && body.key !== undefined && r.key === body.key && r.ended).map(r => r.id), marked = [];
      for (const id of ids) { const r = find(id); if (r && !r.seen) { r.seen = true; marked.push(id); } }
      if (marked.length) changed();
      return ok(200, { rev, seen: marked });
    }
    if (method === 'POST' && (m = /^\/([^/]+)\/retry$/.exec(path))) {
      const r = find(decodeURIComponent(m[1])), k = r && kept.get(r.id);
      if (!r) return { status: 404, json: { error: 'no such record' } };
      if (r.kind === 'hold' && k && r.state === 'failed') {
        // the same record, held again for 5 s
        Object.assign(r, { state: 'held', text: k.text, also: '', until: now() + holdFor(), ended: 0, changed: now(), seen: false, can: { undo: true } });
        r.hold = { ...r.hold, left: holdFor(), paused: false, answer: null };
        k.used = 0;
        k.commit = { ...k.commit, fails: '' };
        arm(r);
        changed();
        return ok(200, { record: wire(r) });
      }
      if (k && k.retry) {
        // a fail note's way to try again, sent as it is, as the store answers: done, the failure goes
        // (record null); failed again, it stays, seen, saying why it failed this time (502)
        SENT.push({ id: r.id, ...k.retry });
        const a = await sent(k.retry), answer = { status: a.status, body: a.body };
        if (a.status >= 200 && a.status < 300) { records.splice(records.indexOf(r), 1); kept.delete(r.id); changed(); return ok(200, { record: null, answer }); }
        Object.assign(r, { also: why(a), seen: true, ended: now(), changed: now() });
        changed();
        return ok(502, { record: wire(r), answer, error: r.also });
      }
      return ok(200, { record: wire(r) });
    }
    return { status: 404, json: { error: 'no route ' + method + ' ' + path } };
  }
  // restart: Workbench stops and starts again: every hold held is cancelled and said
  function restart() {
    for (const r of records) if (r.kind === 'hold' && r.state === 'held') {
      clearTimeout(timers.get(r.id));
      const k = kept.get(r.id);
      r.state = 'failed'; r.text = `${(k && k.failed) || 'Not sent'}: Workbench restarted`; r.can = { retry: true }; r.seen = false; r.until = 0; r.changed = r.ended = now();
    }
    changed();
  }
  return { records, SENT, UNDONE, ACTS, REFUSED, takeRefused, checkCommit, tabs, now, route, list, pause, restart, find, clone, state, changed, rev: () => rev,
    goOutNow: id => { const r = find(id); clearTimeout(timers.get(id)); return goOut(r); } };
})();
