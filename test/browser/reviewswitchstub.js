'use strict';
// reviewswitchstub.js: what reviewswitch.html adds to roundsstub.js's and prsbackstub.js's server: a
// second space, ACME-14, to switch to; its GET /api/reviews answered (an empty review) and logged
// (RVSW.reads: for each, how many of ACME-14's changes answers had landed as it reached the server,
// under netsched.js, which sends it); its GET /api/changes held while RVSW.hold is (RVSW.held counts
// the reads waiting on it).
(() => {
  const OTHER = '/home/me/ws/ACME-14';
  PROJECTS.push({ id: 'acme-14', name: 'ACME-14', path: OTHER, auto: true });
  localStorage.setItem('cb.ws.open', JSON.stringify([{ path: ROUNDS.SPACE }, { path: OTHER }]));
  window.RVSW = { OTHER, reads: [], hold: null, held: 0, landed: 0 };
  const inner = window.fetch;
  window.fetch = async (url, opts) => {
    const u = new URL(String(url), 'http://workbench.test');
    if (u.pathname === '/api/reviews' && u.searchParams.get('workspace') === OTHER) {
      RVSW.reads.push({ landed: RVSW.landed });
      return new Response(JSON.stringify({ workspace: OTHER, key: 'ACME-14', round: 1, comments: [], rounds: [], edited: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.pathname === '/api/changes' && u.searchParams.get('project') === 'acme-14') {
      if (RVSW.hold) { RVSW.held++; await RVSW.hold; RVSW.held--; }
      const res = await inner(url, opts);
      RVSW.landed++;
      return res;
    }
    return inner(url, opts);
  };
})();
