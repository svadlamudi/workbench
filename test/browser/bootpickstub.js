'use strict';
// bootpickstub.js: bootstub.js's server and state (loaded before it) as a first visit to a Workbench
// of one project, PROJ-1's space: no tab stored (ws.active, ws.open), GET /api/projects lists it, and
// what its workspace reads answers empty. holdMonaco, run right after the AMD loader, holds the
// require of Monaco's main module until RELEASE_MONACO(), so the boot waits on CB.monaco as on a slow
// first load. PICKED notes the views the cases picked; PROJECT_EVENTS the cb:project events.
(() => {
  const SPACE = window.SPACE = '/code/spaces/PROJ-1';
  localStorage.removeItem('cb.ws.active');
  localStorage.removeItem('cb.ws.open');
  localStorage.removeItem('cb.project');
  window.PROJECT_EVENTS = [];
  document.addEventListener('cb:project', e => PROJECT_EVENTS.push({ pid: e.detail && e.detail.pid }));
  window.PROJECTS_IN = false;
  document.addEventListener('cb:projects', () => { PROJECTS_IN = true; });

  const ROUTES = {
    'GET /api/projects': () => [{ id: 'proj-1', name: 'PROJ-1', path: SPACE, auto: true }],
    'GET /api/tree': () => [],
    'GET /api/status': () => ({ version: 1, index: 'ready', gopls: 'stopped', branch: 'main', dirty: false }),
    'GET /api/changes': () => ({ files: [], deleted: [] }),
    'GET /api/sessions': () => [],
  };
  const served = window.fetch;
  window.fetch = async (url, opts = {}) => {
    const u = new URL(String(url), 'http://workbench.test'), key = String(opts.method || 'GET').toUpperCase() + ' ' + u.pathname;
    if (!ROUTES[key]) return served(url, opts);
    CALLS.push(key + u.search);
    return new Response(JSON.stringify(ROUTES[key](u.searchParams)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const held = [];
  window.MONACO_HELD = () => held.length;
  window.RELEASE_MONACO = () => { window.MONACO_OPEN = true; held.splice(0).forEach(go => go()); };
  window.holdMonaco = () => {
    const amd = window.require;
    const hold = function (deps, ...rest) {
      if (!window.MONACO_OPEN && Array.isArray(deps) && deps.includes('vs/editor/editor.main')) { held.push(() => amd(deps, ...rest)); return undefined; }
      return amd.apply(this, [deps, ...rest]);
    };
    Object.assign(hold, amd);
    hold.config = (...a) => amd.config(...a);
    window.require = hold;
  };
})();
