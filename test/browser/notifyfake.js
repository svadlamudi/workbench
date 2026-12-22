// notifyfake.js: a stand-in for the activity store's server side (design/activity/CONTRACT.md section
// 3) for notify.html, kept in the top page so its frames are tabs of one Workbench: the records, the
// hold clock (5 s, 30 s of pause in all), going out (the commits it sends are kept in SENT), undos'
// ways back, notes, seen, retry, and a restart that turns every held record into "Not sent". Each
// frame's CB.activity and its /api/activity requests come here (notifyframe.js).
window.FAKE = (() => {
  const records = [], kept = new Map(), timers = new Map(), tabs = new Set();
  const SENT = [], UNDONE = [];
  let n = 0, rev = 1;
  const state = { quiet: false }; // quiet: the tabs are not told (a change on its way, as a race has it)
  const now = () => Date.now();
  const clone = r => JSON.parse(JSON.stringify(r));
  const find = id => records.find(r => r.id === id);
  // tell every tab, as netsched's refetch would
  function changed(ids, ended = []) {
    rev++;
    if (state.quiet) return;
    for (const w of [...tabs]) {
      if (!w || w.closed || !w.CB) { tabs.delete(w); continue; }
      try { w.CB.emit('activity', { changed: ids, ended: ended.map(clone) }); } catch { tabs.delete(w); }
    }
  }
  function arm(r) { clearTimeout(timers.get(r.id)); timers.set(r.id, setTimeout(() => goOut(r), Math.max(0, r.until - now()))); }
  function goOut(r) {
    if (r.state !== 'held') return;
    const k = kept.get(r.id);
    SENT.push({ id: r.id, ...k.commit });
    const ok = !k.commit.fails;
    r.state = ok ? 'done' : 'failed';
    r.text = ok ? k.done || r.text : 'Not sent: ' + k.commit.fails;
    r.ended = r.changed = now();
    r.can = ok ? {} : { retry: true };
    r.hold.answer = { status: ok ? 200 : 500, body: ok ? { ok: true } : { error: k.commit.fails } };
    changed([r.id], [r]);
  }
  function make(what, b) {
    const t = now(), id = 'a' + String(++n).padStart(4, '0');
    const base = { id, key: b.key || '', place: b.place || null, text: b.text || '', also: b.also || '', at: t, changed: t, ended: 0, auto: !!b.auto, go: b.go || null, seen: !!b.seen, can: {} };
    let r;
    if (what === 'holds') {
      r = { ...base, kind: 'hold', state: 'held', until: t + 5000, can: { undo: true }, hold: { left: 5000, paused: false, hides: b.hides || [], keep: b.keep !== false, answer: null } };
      kept.set(id, { commit: b.commit, done: b.done, used: 0 });
      records.push(r);
      arm(r);
    } else if (what === 'undos') {
      r = { ...base, kind: 'undo', state: 'done', until: t + 5000, can: { undo: true } };
      kept.set(id, { undo: b.undo });
      records.push(r);
      setTimeout(() => { if (r.state === 'done') { r.can = {}; changed([id]); } }, 5000);
    } else {
      r = { ...base, kind: b.kind, state: b.kind === 'fail' ? 'failed' : 'done', ended: t, can: b.retry ? { retry: true } : {} };
      if (b.retry) kept.set(id, { retry: b.retry });
      records.push(r);
    }
    changed([id], what === 'notes' ? [r] : []);
    return r;
  }
  function pause(id, on) {
    const r = find(id), k = r && kept.get(id);
    if (!r || r.kind !== 'hold' || r.state !== 'held' || !!r.hold.paused === !!on) return;
    if (on) {
      if (k.used >= 30000) return;
      clearTimeout(timers.get(id));
      r.hold.left = Math.max(0, r.until - now()); r.hold.paused = true; r.until = 0; k.since = now();
      k.cap = setTimeout(() => pause(id, false), 30000 - k.used);
    } else {
      clearTimeout(k.cap);
      k.used += now() - k.since;
      r.hold.paused = false; r.until = now() + r.hold.left;
      arm(r);
    }
    changed([id]);
  }
  // route answers a frame's /api/activity request: { status, json }
  function route(method, url, body) {
    const path = url.replace(/^.*\/api\/activity/, '');
    let m;
    if (method === 'POST' && (m = /^\/(holds|undos|notes)$/.exec(path))) return { status: 201, json: { record: clone(make(m[1], body || {})), now: now() } };
    if (method === 'DELETE' && (m = /^\/holds\/([^/]+)$/.exec(path))) {
      const r = find(decodeURIComponent(m[1]));
      if (!r || r.state !== 'held') return { status: 409, json: { record: r && clone(r) } };
      clearTimeout(timers.get(r.id));
      r.state = 'undone'; r.changed = r.ended = now();
      changed([r.id], [r]);
      return { status: 200, json: { record: clone(r) } };
    }
    if (method === 'POST' && (m = /^\/holds\/([^/]+)\/pause$/.exec(path))) { pause(decodeURIComponent(m[1]), !!(body && body.on)); return { status: 200, json: {} }; }
    if (method === 'POST' && (m = /^\/([^/]+)\/undo$/.exec(path))) {
      const r = find(decodeURIComponent(m[1]));
      if (!r || !(r.can && r.can.undo) || r.until <= now()) return { status: 409, json: { record: r && clone(r) } };
      UNDONE.push({ id: r.id, ...kept.get(r.id).undo });
      r.state = 'undone'; r.can = {}; r.changed = r.ended = now();
      changed([r.id], [r]);
      return { status: 200, json: { record: clone(r) } };
    }
    if (method === 'POST' && path === '/seen') { for (const id of (body && body.ids) || []) { const r = find(id); if (r) r.seen = true; } return { status: 200, json: {} }; }
    if (method === 'POST' && (m = /^\/([^/]+)\/retry$/.exec(path))) {
      const r = find(decodeURIComponent(m[1])), k = r && kept.get(r.id);
      if (r && r.kind === 'hold' && k) { const again = make('holds', { key: r.key, text: k.done ? 'Sending again' : r.text, done: k.done, commit: { ...k.commit, fails: '' } }); return { status: 201, json: { record: clone(again) } }; }
      return { status: 200, json: {} };
    }
    return { status: 404, json: { error: 'no route ' + method + ' ' + path } };
  }
  // restart: Workbench stops and starts again: every hold held is cancelled and said
  function restart() {
    for (const r of records) if (r.kind === 'hold' && r.state === 'held') {
      clearTimeout(timers.get(r.id));
      r.state = 'failed'; r.text = 'Not sent: Workbench restarted'; r.can = { retry: true }; r.seen = false; r.until = 0; r.changed = r.ended = now();
    }
    changed(records.map(r => r.id), records.filter(r => r.text === 'Not sent: Workbench restarted').map(r => r));
  }
  return { records, SENT, UNDONE, tabs, now, route, pause, restart, find, clone, state, rev: () => rev,
    goOutNow: id => { const r = find(id); clearTimeout(timers.get(id)); goOut(r); },
    seen: ids => route('POST', '/api/activity/seen', { ids }), retry: id => route('POST', `/api/activity/${id}/retry`) };
})();
