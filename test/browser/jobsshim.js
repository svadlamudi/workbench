'use strict';
// jobsshim.js: what CB.activity (web/activity.js) needs in the review pages, loaded after a page's own
// fetch stub and before activity.js: /api/activity goes to the top page's store (ADDSRV.activity,
// reviewaddstub.js), each tab's reads counted in ACT_READS; a tab leads the poll while LEADS (the top
// page at first), as netsched's lead does (CB.net.stats().leader); and BroadcastChannel is a bus kept
// in the top page, so that tabs (iframes) hear each other in order, as Chrome's channel has them.
(() => {
  const top = window.top;
  window.LEADS = top === window;
  window.ACT_READS = 0;
  CB.net = { stats: () => ({ leader: !!window.LEADS }) };

  const bus = top.JOBS_BUS || (top.JOBS_BUS = new Map());
  window.BroadcastChannel = class {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      if (!bus.has(name)) bus.set(name, new Set());
      bus.get(name).add(this);
      this.win = window;
    }
    postMessage(data) {
      const text = JSON.stringify(data);
      for (const other of bus.get(this.name)) {
        if (other === this) continue;
        if (!other.win.document || !other.win.frameElement && other.win !== top) { bus.get(this.name).delete(other); continue; }
        setTimeout(() => { if (other.onmessage) other.onmessage({ data: JSON.parse(text) }); }, 0);
      }
    }
    close() { bus.get(this.name).delete(this); }
  };

  const before = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const path = String(url);
    if (!path.startsWith('/api/activity')) return before(url, opts);
    while (!top.ADDSRV) await new Promise(ok => setTimeout(ok, 5));
    if (!opts.method || opts.method === 'GET') window.ACT_READS++;
    return top.ADDSRV.activity(path, opts);
  };
})();
