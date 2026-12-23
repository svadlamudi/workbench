// activityfake.js: the activity store's server for a page that runs the whole app on a stub server
// (its stub's window.fetch): loaded after notifyfake.js and the page's own stubs, before the app's
// head. Its /api/activity requests go to the fake (window.FAKE), which tells this tab of every change
// as an answer's new revision would; a hold's commit and an undo's way back go out as Workbench sends
// them, through the page's fetch, so the stub server answers them and its call log has them.
(() => {
  const F = window.FAKE;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const ours = url => /\/api\/activity(?:[/?]|$)/.test(url);
  F.state.send = async q => {
    const res = await window.fetch(q.url, { method: q.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: q.body === undefined ? undefined : JSON.stringify(q.body) });
    const text = await res.text();
    let body = text;
    try { body = JSON.parse(text); } catch { /* words, not JSON */ }
    return { status: res.status, body };
  };
  const page = window.fetch;
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || String(input);
    if (!ours(url)) return page(input, init);
    const method = String(init.method || 'GET').toUpperCase();
    let body;
    try { body = init.body ? JSON.parse(init.body) : undefined; } catch { body = undefined; }
    const r = await F.route(method, url, body);
    return json(r.status, r.json);
  };
  F.tabs.add(window);
})();
