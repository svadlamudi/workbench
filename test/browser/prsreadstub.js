'use strict';
// prsreadstub.js: prsread.html's hold over prsbackstub.js's GET /api/prs/workspace (its list, not a
// GitHub search, find=1): while PRSR.held, a read waits until the case answers it, PRSR.answer(500)
// failing it as a server restarting would; PRSR.asked counts the reads.
(() => {
  const inner = window.fetch;
  window.PRSR = { held: true, asked: 0, waiting: [], answer(status = 200) { this.held = false; for (const go of this.waiting.splice(0)) go(status); } };
  window.fetch = (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    if (String(opts.method || 'GET').toUpperCase() !== 'GET' || u.pathname !== '/api/prs/workspace' || u.searchParams.get('find') === '1') return inner(url, opts);
    PRSR.asked++;
    const reply = status => (status === 200 ? inner(url, opts) : Promise.resolve(new Response(JSON.stringify({ error: 'workbench is restarting' }), { status, headers: { 'Content-Type': 'application/json' } })));
    return PRSR.held ? new Promise(go => PRSR.waiting.push(go)).then(reply) : reply(200);
  };
})();
