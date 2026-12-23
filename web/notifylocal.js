'use strict';
// notifylocal.js: the in-tab stand-in for the activity store's holds, undos and notes
// (design/activity/CONTRACT.md sections 3 and 4), which notify.js uses while CB.activity is not there.
// For building and testing only: a hold goes out from this tab, so a reload or a closed tab inside
// its 5 s loses it, and nothing reaches a second tab or the bell. It goes once the server has the
// routes (F3). The same records and the same words as the server's.
// notifyLocal keeps the records in this tab while the server has no activity store: a hold goes out
// from here at its until, an undo's way back runs from here. Same records, same words.
const notifyLocal = (() => {
  const U = notifyutil;
  const notifySend = async (method, url, body) => {
    const res = await fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch { /* no body */ }
    return { status: res.status, ok: res.ok, json };
  };
  const records = [], timers = new Map(), kept = new Map();
  let n = 0;
  const now = () => Date.now();
  const emit = (changed, ended = []) => { if (window.CB && CB.emit) CB.emit('activity', { changed, ended, local: true }); };
  const find = id => records.find(r => r.id === id);
  const forgetSoon = r => setTimeout(() => { const i = records.indexOf(r); if (i >= 0) records.splice(i, 1); }, 10000);
  async function goOut(r) {
    const k = kept.get(r.id);
    r.state = 'running';
    emit([r.id]);
    let res = null;
    try { res = await notifySend(k.commit.method || 'POST', k.commit.url, k.commit.body); } catch (err) { res = { ok: false, status: 0, json: { error: String(err && err.message || err) } }; }
    r.ended = r.changed = now();
    r.hold.answer = { status: res.status, body: res.json };
    if (res.ok) { r.state = 'done'; r.text = k.done || r.text; if (res.json && res.json.job) r.hold.into = res.json.job.id; if (res.json && res.json.ask) r.ask = res.json.ask; }
    else { r.state = 'failed'; r.text = 'Not sent: ' + ((res.json && res.json.error) || 'Workbench did not take it'); r.can = { retry: true }; }
    emit([r.id], [r]);
  }
  const arm = r => { clearTimeout(timers.get(r.id)); timers.set(r.id, setTimeout(() => goOut(r), Math.max(0, r.until - now()))); };
  function make(what, body) {
    const t = now(), id = 'l' + t.toString(36) + (++n);
    const base = { id, key: body.key || '', place: body.place || null, text: body.text || '', also: body.also || '', at: t, changed: t, ended: 0, auto: !!body.auto, go: body.go || null, seen: !!body.seen, can: {} };
    let r;
    if (what === 'holds') {
      r = { ...base, kind: 'hold', state: 'held', until: t + U.LIFE.hold, can: { undo: true }, hold: { left: U.LIFE.hold, paused: false, hides: body.hides || [], keep: body.keep !== false, answer: null, used: 0 } };
      kept.set(id, { commit: body.commit, done: body.done });
      records.push(r);
      arm(r);
    } else if (what === 'undos') {
      r = { ...base, kind: 'undo', state: 'done', until: t + U.LIFE.undo, can: { undo: true } };
      kept.set(id, { undo: body.undo });
      records.push(r);
      setTimeout(() => { r.can = {}; kept.delete(id); emit([id]); }, U.LIFE.undo);
    } else {
      r = { ...base, kind: body.kind === 'fail' ? 'fail' : 'result', state: body.kind === 'fail' ? 'failed' : 'done', ended: t, can: body.retry ? { retry: true } : {} };
      if (body.retry) kept.set(id, { retry: body.retry });
      records.push(r);
    }
    emit([id]);
    return Promise.resolve(r);
  }
  async function takeBack(rec) {
    const r = find(rec.id);
    if (!r) return { ok: false, record: rec };
    if (r.kind === 'hold') {
      if (r.state !== 'held') return { ok: false, record: r };
      clearTimeout(timers.get(r.id));
      r.state = 'undone'; r.changed = r.ended = now();
      emit([r.id], [r]);
      forgetSoon(r);
      return { ok: true, record: r };
    }
    const k = kept.get(r.id);
    if (!k || r.until <= now()) return { ok: false, record: r };
    const res = await notifySend(k.undo.method || 'POST', k.undo.url, k.undo.body).catch(() => ({ ok: false }));
    if (!res.ok) return { ok: false, record: r };
    r.state = 'undone'; r.can = {}; r.changed = r.ended = now();
    emit([r.id], [r]);
    forgetSoon(r);
    return { ok: true, record: r };
  }
  function pause(id, on) {
    const r = find(id);
    if (!r || r.kind !== 'hold' || r.state !== 'held' || !!r.hold.paused === !!on) return;
    if (on) {
      if (U.pauseLeft(r.hold.used) <= 0) return;
      clearTimeout(timers.get(id));
      r.hold.left = Math.max(0, r.until - now()); r.hold.paused = true; r.hold.since = now(); r.until = 0;
      r.hold.cap = setTimeout(() => pause(id, false), U.pauseLeft(r.hold.used));
    } else {
      clearTimeout(r.hold.cap);
      r.hold.used = (r.hold.used || 0) + (now() - r.hold.since);
      r.hold.paused = false; r.until = now() + r.hold.left;
      arm(r);
    }
    emit([id]);
  }
  function seen(ids) { for (const id of [].concat(ids || [])) { const r = find(id); if (r) r.seen = true; } }
  // forget drops ended records (a held one stays, as the server's does)
  function forget(ids) {
    const gone = [];
    for (const id of [].concat(ids || [])) { const r = find(id), i = records.indexOf(r); if (r && r.state !== 'held' && i >= 0) { records.splice(i, 1); gone.push(id); } }
    if (gone.length) emit(gone);
  }
  // retry answers as the store's route does: a hold held again {status: 200, record}; a failure's
  // way to try again done {status: 200, record: null}, the failure gone, or refused {status: 502,
  // record, error}, the failure kept, seen, its also saying why this time
  async function retry(id) {
    const r = find(id), k = r && kept.get(id);
    if (!r) return { status: 404, error: 'no such record' };
    if (r.kind === 'hold' && r.state === 'failed' && k) return { status: 200, record: await make('holds', { key: r.key, place: r.place, text: k.done ? r.text.replace(/^Not sent: .*/, k.done) : r.text, done: k.done, go: r.go, commit: k.commit }) };
    if (!(k && k.retry)) return { status: 409, error: 'it offers no Try again' };
    const res = await notifySend(k.retry.method || 'POST', k.retry.url, k.retry.body).catch(err => ({ ok: false, status: 0, json: { error: String(err && err.message || err) } }));
    if (res.ok) { records.splice(records.indexOf(r), 1); kept.delete(id); emit([id]); return { status: 200, record: null }; }
    const why = (res.json && res.json.error) || (res.status ? `HTTP ${res.status}` : "Workbench didn't answer");
    Object.assign(r, { also: why, seen: true });
    emit([id]);
    return { status: 502, record: r, error: why };
  }
  return { local: true, all: () => records.slice().reverse(), now, make, takeBack, pause, seen, retry, forget };
})();

if (typeof window !== 'undefined') window.notifyLocal = notifyLocal;
