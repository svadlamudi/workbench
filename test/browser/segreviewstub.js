'use strict';
// segreviewstub.js: what segradiosreview.html adds over commentspanestub.js's server: ACME-12's two
// repos each one commit ahead of origin/main and dirty, the agent's commits in both, so that Send
// round, on Approve, asks how each repo's commits take the changes (its update modes, a segmented
// control); and one more of the reviewer's drafts reworded, so Reword reviewer drafts… has two.
(() => {
  const inner = window.fetch;
  REVIEW.committed = ['api', 'web'];
  const c = REVIEW.comments.find(x => x.id === 'd');
  Object.assign(c, { author: 'reviewer', original: 'Name it' });
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    if (String(opts.method || 'GET').toUpperCase() !== 'GET' || u.pathname !== '/api/changes') return inner(url, opts);
    const j = await (await inner(url, opts)).json();
    j.repos = (j.repos || []).map(r => ({ ...r, ahead: 1, dirty: true }));
    return new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
})();
