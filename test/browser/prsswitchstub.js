'use strict';
// prsswitchstub.js: what prsswitch.html adds to roundsstub.js's and prsbackstub.js's server: a
// second ticket's space, ACME-14, to switch to, and a count of the GET /api/prs/workspace reads that
// reach the server, by workspace (PRSW.sent), under netsched.js, which sends them.
(() => {
  const OTHER = '/home/me/ws/ACME-14';
  PROJECTS.push({ id: 'acme-14', name: 'ACME-14', path: OTHER, auto: true });
  localStorage.setItem('cb.ws.open', JSON.stringify([{ path: ROUNDS.SPACE }, { path: OTHER }]));
  window.PRSW = { OTHER, sent: {} };
  const inner = window.fetch;
  window.fetch = (url, opts) => {
    const u = new URL(String(url), 'http://workbench.test');
    if (u.pathname === '/api/prs/workspace') { const ws = u.searchParams.get('ws'); PRSW.sent[ws] = (PRSW.sent[ws] || 0) + 1; }
    return inner(url, opts);
  };
})();
