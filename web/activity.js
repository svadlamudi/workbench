'use strict';
// activity.js: CB.activity, the one list of jobs, holds, undos, results and failures, the same in
// every tab (design/activity/CONTRACT.md 7; activityutil.client is the engine). It reads the list
// once at load; then the tab that leads netsched's polls (CB.net) reads GET /api/activity?rev= while
// anything is held, queued, running or waiting, every 2 s for a minute and every 5 s after, and posts
// what it read to the other tabs, which never poll it. With nothing in those states nobody polls: an
// /api answer's X-WB-Activity header with a new revision reads the list once. A change made here
// (put, an action) reads it at once and tells the others. A tab in sight reads it once just after a
// hold's until, for how it went. Marking records seen is bookkeeping, sent apart from the click that
// set it off (CB.busy.apart), so no button waits on it. Each change fires cb:activity on document
// with { changed: [ids], ended: [records that just reached done, failed, stopped or undone] }.
(() => {
  const U = activityutil, raw = window.fetch.bind(window);
  const chan = typeof BroadcastChannel === 'function' ? new BroadcastChannel('workbench-activity') : null;
  const c = U.client({
    fetch: (url, init) => raw(url, init),
    set: (fn, ms) => setTimeout(fn, ms),
    clear: t => clearTimeout(t),
    post: msg => { if (chan) chan.postMessage(msg); },
    leader: () => !window.CB || !CB.net || CB.net.stats().leader,
    shown: () => !document.hidden,
    now: () => Date.now(),
    emit: detail => document.dispatchEvent(new CustomEvent('cb:activity', { detail })),
  });
  if (chan) chan.onmessage = e => c.receive(e.data);

  // every /api answer this tab gets says the list's revision; one it has not read reads the list
  window.fetch = async (input, init) => {
    const res = await raw(input, init);
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || '';
      const path = new URL(url, location.href).pathname;
      if (path.startsWith('/api/') && path !== '/api/activity') c.sawRev(res.headers.get('X-WB-Activity'));
    } catch { /* not ours to read */ }
    return res;
  };

  window.CB = window.CB || {};
  CB.activity = {
    all: c.all, of: c.of, sections: c.sections, now: c.now, rev: c.rev,
    seen: which => (window.CB.busy && CB.busy.apart ? CB.busy.apart(() => c.seen(which)) : c.seen(which)), forget: c.forget, stop: c.stop, retry: c.retry, undo: c.undo, pause: c.pause,
    put: c.put, refresh: c.refresh, polling: c.polling,
  };
  c.refresh();
})();
