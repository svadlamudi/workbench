// notifyframe.js: what a tab of notify.html runs before notifyutil.js and notify.js. A frame marked
// data-server is a tab of the Workbench whose activity store is notifyfake.js (top.FAKE): its
// CB.activity reads the fake's records and its /api/activity requests go there. Any other request
// (a hold's commit in the in-tab stand-in, an undo's way back) is kept in top.REQS and answered
// 200, or 500 when its body says fail.
(() => {
  const top = window.parent, server = !!(window.frameElement && window.frameElement.dataset.server);
  window.CB = {
    emit(name, detail) { document.dispatchEvent(new CustomEvent('cb:' + name, { detail })); },
    on(name, fn) { const h = e => fn(e.detail); document.addEventListener('cb:' + name, h); return () => document.removeEventListener('cb:' + name, h); },
    prefs: { get: (k, d) => d },
  };
  const answer = (status, json) => new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase(), body = init.body ? JSON.parse(init.body) : undefined;
    if (server && /\/api\/activity/.test(url)) { const r = top.FAKE.route(method, String(url), body); return answer(r.status, r.json); }
    top.REQS.push({ tab: window.frameElement.id, method, url: String(url), body });
    return body && body.fail ? answer(500, { error: body.fail }) : answer(200, { ok: true });
  };
  if (server) {
    const F = top.FAKE;
    CB.activity = {
      all: () => F.records.slice().reverse().map(F.clone),
      now: () => F.now(),
      pause: (id, on) => F.pause(id, on),
      seen: ids => F.seen(ids),
      retry: id => F.retry(id),
    };
    F.tabs.add(window);
  }
  CB.bell = { opened: 0, open() { this.opened++; } };
})();
