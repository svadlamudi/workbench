'use strict';
// walkpanestub.js: what walkpane.html adds to overviewstub.js's stand-in server for the Walkthrough
// pane: the saved walkthroughs (GET and DELETE /api/tours), the workspace's generated one (GET
// /api/walkthrough/current: none), and a generation (POST /api/walkthrough/generate and its events)
// that runs until WSRV.end() and then fails with WSRV.why. WALK is the walkthrough the cases load.
(() => {
  window.WALK = { title: 'How Export CSV reaches the invoices', steps: [
    { title: 'The button', file: 'web/src/invoices/ExportButton.tsx', lines: '7', note: '**Export CSV** links to the export of the invoices the filters show.' },
    { title: 'The URL', file: 'web/src/api.ts', lines: '23', note: '**exportUrl** builds the address from the filters that were applied, not the ones being picked.\n\nIt reuses `listQuery`, so the export can never ask for rows the list would not show ([line 24](L24)).' },
    { title: 'The route', file: 'api/main.go', lines: '12', note: 'The route of the export.' },
    { title: 'The export', file: 'api/export.go', lines: '16', note: 'A row per invoice, seven columns.' }] };
  window.WSRV = { tours: [], why: 'claude ended without an answer', gens: 0, end: () => {}, deleted: [] };
  const answer = (v, status = 200) => new Response(typeof v === 'string' ? v : JSON.stringify(v), { status, headers: { 'Content-Type': typeof v === 'string' ? 'text/plain' : 'application/json' } });
  const sse = events => new TextEncoder().encode(events.map((ev, i) => `id: ${i + 1}\ndata: ${JSON.stringify(ev)}\n\n`).join(''));
  const base = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), method = String(opts.method || 'GET').toUpperCase(), path = u.pathname.replace(/^\/api\//, '');
    if (path === 'tours' && method === 'GET') return answer(WSRV.tours);
    if (path === 'tours' && method === 'DELETE') { const id = u.searchParams.get('id'); WSRV.deleted.push(id); WSRV.tours = WSRV.tours.filter(t => t.id !== id); return answer({}); }
    if (path === 'walkthrough/current') return new Response(null, { status: 204 });
    if (path === 'agent/models') return answer({});
    if (path === 'walkthrough/generate') { WSRV.gens++; WSRV.asked = JSON.parse(opts.body); return answer({ job: 'g' + WSRV.gens }, 202); }
    if (path === 'walkthrough/events') {
      return new Response(new ReadableStream({ start(c) {
        c.enqueue(sse([{ type: 'status', text: 'Collecting the changes' }]));
        WSRV.end = () => { c.enqueue(sse([{ type: 'status', text: 'Collecting the changes' }, { type: 'done', ok: false, error: WSRV.why }]).slice(0)); c.close(); };
      } }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    return base(url, opts);
  };
})();
