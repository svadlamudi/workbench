// notifystub.js: CB.notify (notify.js) for the browser test pages that stand in for the app's
// passing alerts, loaded after the page's own window.CB. Every call is kept in NOTES ({ kind, ...the
// call }; a failure's also has retry(), dismiss(), close(), forget() (forgot set true) and gone) and its words in TOASTS, as toast() keeps them; an Undo (of a hold or an undo) is in
// TOAST_ACTS as { text, label: 'Undo', run }, a go as { text, label, run }. A hold goes out once
// HOLD_MS (0 unless the page sets it) has passed, with its commit sent by the page's fetch, unless its
// Undo ran first; it answers as CB.notify.hold does.
(() => {
  window.TOASTS = window.TOASTS || [];
  window.TOAST_ACTS = window.TOAST_ACTS || [];
  window.NOTES = window.NOTES || [];
  if (!('HOLD_MS' in window)) window.HOLD_MS = 0;
  const keep = (kind, o) => { NOTES.push({ kind, ...o }); TOASTS.push(o.text); };
  const act = (o, label, run) => TOAST_ACTS.push({ text: o.text, label, run });
  const go = o => { if (o.go && o.go.label) act(o, o.go.label, () => (o.go.run ? o.go.run() : null)); };
  const send = async q => {
    const res = await fetch(q.url, { method: q.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: q.body === undefined ? undefined : JSON.stringify(q.body) });
    let body = null;
    try { body = await res.json(); } catch { /* none */ }
    return { ok: res.ok, status: res.status, body };
  };
  window.CB.notify = {
    say: text => keep('say', { text }),
    result: o => { keep('result', o); go(o); },
    fail: o => {
      keep('fail', o);
      go(o);
      let went;
      const gone = new Promise(r => { went = r; });
      const retry = () => { went('retry'); return typeof o.retry === 'function' ? o.retry() : send(o.retry); };
      if (o.retry) act(o, o.action || 'Try again', retry);
      // the note keeps its pill's ways out: Try again, ✕ (dismiss) and a close from the page
      const note = NOTES[NOTES.length - 1];
      return Object.assign(note, { retry: o.retry ? retry : null, close: () => went('close'), forget: () => { note.forgot = true; went('close'); }, dismiss: () => went('dismiss'), gone });
    },
    undo: o => new Promise(resolve => {
      keep('undo', o);
      go(o);
      act(o, 'Undo', async () => {
        if (typeof o.undo === 'function') o.undo(); else await send(o.undo);
        resolve({ state: 'undone' });
      });
    }),
    hold: o => {
      let undone = false, timer = 0, end = null;
      const out = new Promise(resolve => {
        end = resolve;
        keep('hold', o);
        timer = setTimeout(async () => {
          if (undone) return;
          try {
            const r = await send(o.commit);
            resolve({ state: r.ok ? 'done' : 'failed', answer: { status: r.status, body: r.body } });
          } catch (err) { resolve({ state: 'failed', answer: { status: 0, body: { error: String(err && err.message || err) } } }); }
        }, window.HOLD_MS);
      });
      out.cancel = () => { if (undone) return; undone = true; clearTimeout(timer); end({ state: 'undone', answer: null }); };
      act(o, 'Undo', out.cancel);
      return out;
    },
  };
})();
