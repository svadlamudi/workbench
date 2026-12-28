'use strict';
// qagonestub.js: over planqastub.js's review of ACME-12's space (PQ_REVIEW), a comment on a capture
// its listing no longer has: acme-12_after_deleted.png, deleted from docs/qa after the comment was
// left, its annotated copy (a 4 x 3 PNG) the one thing left of it. The QA pane shows such a capture
// as gone, in its gallery's last section and in its viewer (artifacts.js goneOf).
(() => {
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAAEklEQVR4nGP4z8DwHxkzkAoAKVYOAWGHRxQAAAAASUVORK5CYII=';
  const at = new Date(Date.now() - 3600e3).toISOString();
  window.GONE = { name: 'acme-12_after_deleted.png', path: '/home/me/ws/ACME-12/docs/qa/acme-12_after_deleted.png' };
  const comment = { id: 'gm1', kind: 'media', media: { name: GONE.name, path: GONE.path, annotatedUrl: PNG, width: 4, height: 3 },
    start: 0, end: 0, anchor: '', body: 'The button is cut at 375.', status: 'submitted', round: 1, created: at, updated: at };
  const inner = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), r = await inner(url, opts);
    if (String(opts.method || 'GET').toUpperCase() !== 'GET' || u.pathname !== '/api/reviews' || !r.ok) return r;
    const st = await r.json();
    return new Response(JSON.stringify({ ...st, comments: [...(st.comments || []), comment] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
})();
