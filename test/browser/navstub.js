'use strict';
// navstub.js: what nav.html and wsjump.html add to overviewstub.js's server and state: the rail
// folded (the default with no ws.nav kept), ACME-14 parked when NAV_PARK is set, GET
// /api/findinfiles answering two files for "export", and every other route as overviewstub.js has it.
(() => {
  localStorage.setItem('cb.ws.navShut', 'true');
  localStorage.setItem('cb.ws.nav', JSON.stringify('tree'));
  const base = window.fetch;
  const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  window.FINDS = [];
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    if (u.pathname === '/api/findinfiles') {
      FINDS.push(u.searchParams.get('q'));
      return json({ matches: /export/i.test(u.searchParams.get('q') || '') ? [{ path: 'api/export.go', line: 3 }, { path: 'api/export.go', line: 9 }, { path: 'web/upload.ts', line: 1 }] : [] });
    }
    const res = await base(url, opts);
    if (!window.NAV_PARK || u.pathname !== '/api/dashboard') return res;
    const d = await res.json();
    for (const t of d.tickets) if (t.key === 'ACME-14') t.status = t.column = 'parked'; // the column is the status's lane (board.BoardColumn)
    return json(d);
  };
})();
