'use strict';
// switchstub.js: what switch.html adds to overviewstub.js and navstub.js: GET /api/changes answering
// two changed files for ACME-12 and one for ACME-14 against the base (origin/main, asked as none), one
// against HEAD. Each read is counted in SW.reads ({project, base, at}); while SW.hold is set an answer waits for SW.release(),
// and SW.fail makes the next answers fail with a 500. SW.treeDelay holds GET /api/tree's answers that
// many ms, SW.trees noting when each landed; SW.status(project), when set, answers GET /api/status.
// SW.asked lists every request ({path, query, at}).
(() => {
  const { P } = window.OV;
  const file = (root, rel, status) => ({ path: root + '/' + rel, rel, status, changes: [] });
  const CHANGES = {
    'acme-12': { base: 'origin/main', files: [file(P.a12, 'api/export.go', 'M'), file(P.a12, 'api/retry.go', 'A')], deleted: [] },
    'acme-14': { base: 'origin/main', files: [file(P.a14, 'keys/rotate.go', 'M')], deleted: [] },
  };
  let held = [];
  window.SW = {
    hold: false, fail: false, reads: [], treeDelay: 0, trees: [], status: null, asked: [],
    release() { SW.hold = false; for (const go of held.splice(0)) go(); },
    out: () => held.length,
  };
  const base = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test');
    SW.asked.push({ path: u.pathname, query: u.search, at: performance.now() });
    if (u.pathname === '/api/tree' && SW.treeDelay) {
      await new Promise(go => setTimeout(go, SW.treeDelay));
      SW.trees.push(performance.now());
      return base(url, opts);
    }
    if (u.pathname === '/api/status' && SW.status) return new Response(JSON.stringify(SW.status(u.searchParams.get('project'))), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.pathname !== '/api/changes') return base(url, opts);
    const project = u.searchParams.get('project'), b = u.searchParams.get('base') || 'origin/main';
    SW.reads.push({ project, base: b, at: performance.now() });
    if (SW.hold) await new Promise(go => held.push(go));
    if (SW.fail) return new Response('the disk is busy', { status: 500 });
    const c = CHANGES[project] || { files: [], deleted: [] };
    const body = b === 'HEAD' ? { ...c, base: 'HEAD', files: c.files.slice(0, 1) } : c;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
})();
