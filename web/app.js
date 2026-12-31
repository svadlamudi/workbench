'use strict';
// Workbench: an IntelliJ-flavoured code browser and editor backed by gopls.

const $ = (s, el = document) => el.querySelector(s);

// ---------------------------------------------------------------- utilities

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const basename = p => p.slice(p.lastIndexOf('/') + 1);
const dirname = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
const store = {
  get(k, d) { try { const v = localStorage.getItem('cb.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cb.' + k, JSON.stringify(v)); } catch { /* ignore */ } },
};

// api asks /api/<path> and answers its JSON. With opts.tagged, {tag}, the ETag of the answer the
// caller holds ('' for none), it names that answer (If-None-Match) and answers api.SAME when the
// server says nothing changed (304), else the new answer, leaving its ETag in tagged.tag.
async function api(path, params = {}, opts = {}) {
  const { tagged, ...init } = opts;
  if (tagged && tagged.tag) init.headers = { ...init.headers, 'If-None-Match': tagged.tag };
  const qs = new URLSearchParams(params).toString();
  const res = await fetch('/api/' + path + (qs ? '?' + qs : ''), init);
  if (res.status === 401) { location.href = wbutil.signInPath(location.hash); throw new Error('unauthorized'); }
  if (tagged && res.status === 304) return api.SAME;
  if (!res.ok) throw new Error((await res.text()).trim() || res.statusText);
  if (tagged) tagged.tag = res.headers.get('ETag') || '';
  return res.json();
}
api.SAME = Object.freeze({ same: true });

// scrollIntoView also scrolls overflow:hidden ancestors (the whole layout); only scroll the container.
function reveal(el, container, center) {
  if (!el || !container) return;
  const er = el.getBoundingClientRect(), cr = container.getBoundingClientRect();
  if (center) { if (er.top < cr.top || er.bottom > cr.bottom) container.scrollTop += er.top - cr.top - container.clientHeight / 2; return; }
  if (er.top < cr.top) container.scrollTop -= cr.top - er.top;
  else if (er.bottom > cr.bottom) container.scrollTop += er.bottom - cr.bottom;
}

// Passing alerts are notify.js's (CB.notify: hold, undo, result, fail and say; toast() is say).

// ---------------------------------------------------------------- workbench hooks
// The editor (editor.js, groups.js, review.js and the menus) and the workbench scripts
// (workspaces.js, changes.js, terminal.js, dashboard.js) load after app.js and talk to it through
// window.CB: document events named cb:<name> (see the emit calls), key chords that run before any
// other key handling, inside terminals too, bottom panel tab hooks, and extra rows for the
// shortcuts help.
window.CB = {
  emit(name, detail) { document.dispatchEvent(new CustomEvent('cb:' + name, { detail })); },
  on(name, fn) {
    const h = e => fn(e.detail);
    document.addEventListener('cb:' + name, h);
    return () => document.removeEventListener('cb:' + name, h);
  },
  chords: [],     // { match(e) → bool, run(e) }; compare e.code, which macOS's Option key leaves alone
  bottomTabs: {}, // tab (data-t) → { show(), hide() }, called as the bottom panel shows or leaves it
  rpTabs: {},     // the same for the right panel's tabs (data-rp: agent, terminal, walkthrough, ticket, prs, plan, artifacts, stacks), and offered(); CB.rp is its API
  help: [],       // [keys, description] rows appended to the keyboard shortcuts dialog
};
const emit = CB.emit;

// CB.draws is how a view draws after events (perf r33): its listeners mark it (surface.mark), and
// every view marked draws once, together, at the next animation frame, or FALLBACK_MS on where no
// frame comes (a hidden tab, a headless test). A view hidden then (its shown() false) is not drawn:
// it stays marked and draws at the first flush that finds it shown, which its box coming back into
// view asks for (its el, watched for size). Before the views draw, the before() hooks run (the
// inventory settles, a surface marked first), so a build in the flush does not mark again a view
// drawn in it. now() draws a marked view at once, for a step that reads its drawing at once.
CB.draws = (() => {
  const FALLBACK_MS = 50;
  const surfaces = new Map(), hooks = [], drawn = {};
  let frame = 0, timer = 0, flushing = false;
  const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (waiting()) schedule(); });
  const waiting = () => [...surfaces.values()].some(s => s.dirty);
  const safe = fn => { try { fn(); } catch (e) { console.error(e); } };
  function schedule() {
    if (frame || timer) return;
    frame = requestAnimationFrame(flush);
    timer = setTimeout(flush, FALLBACK_MS);
  }
  function draw(s) {
    s.dirty = false;
    drawn[s.id] = (drawn[s.id] || 0) + 1;
    safe(s.draw);
  }
  function flush() {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = timer = 0;
    if (flushing) return;
    flushing = true;
    try {
      const all = [...surfaces.values()], firsts = all.filter(s => s.first);
      for (const s of firsts) if (s.dirty && s.shown()) draw(s);
      if (waiting()) hooks.forEach(safe);
      for (const s of all) if (!s.first && s.dirty && s.shown()) draw(s);
    } finally { flushing = false; }
    if ([...surfaces.values()].some(s => s.dirty && s.shown())) schedule();
  }
  return {
    // surface(id, draw, {shown, el, first}) is a view's handle: mark() asks for a draw, now() draws
    // it at once if it is marked and shown. A first surface draws ahead of the views (the inventory's
    // build, which they read).
    surface(id, fn, { shown = () => true, el = null, first = false } = {}) {
      const s = { id, draw: fn, shown: () => { try { return !!shown(); } catch { return true; } }, dirty: false, el: null, first };
      surfaces.set(id, s);
      const watch = () => { const box = typeof el === 'function' ? el() : el; if (box && box !== s.el && sized) { s.el = box; sized.observe(box); } };
      watch();
      return {
        mark() { s.dirty = true; watch(); schedule(); },
        now() { if (s.dirty && s.shown()) draw(s); },
        dirty: () => s.dirty,
        // clean says it is drawn already, by a way of its own
        clean() { s.dirty = false; },
      };
    },
    before(fn) { hooks.push(fn); },
    flush,
    // drawn is how many times each view has drawn through here, by id
    drawn: () => ({ ...drawn }),
    pending: () => [...surfaces.values()].filter(s => s.dirty).map(s => s.id),
  };
})();
// boot.done turns true (and cb:booted fires) once the first project shows, or once the list of
// projects said there is none: before that "nothing chosen" is still loading (D-help-3).
CB.boot = { done: false };

// ownsKeys reports whether el sits in an element marked data-own-keys (a terminal, say), which gets
// every key itself: no app shortcut, Esc or double Shift fires there.
const ownsKeys = el => !!(el && el.closest && el.closest('[data-own-keys]'));
// inRightPanel reports whether el sits in the right panel, its strip or its splitter, which the
// dashboard leaves uncovered: there the keyboard is the panel's, beside the board too.
const inRightPanel = el => !!(el && el.closest && el.closest('#rpanel, #rstrip, #splitRight'));

// ---------------------------------------------------------------- theme

// CB.theme switches the colour theme (theme.js) at once: app.css's tokens follow <html data-theme>,
// and Monaco (editor.js), the terminals (terminal.js) and code coloured outside the editors follow
// cb:theme. The theme picked is kept for the next page.
CB.theme = {
  current: themes.current,
  set(id) {
    id = themes.pick(id);
    themes.store(() => localStorage, id);
    if (id === themes.current()) return;
    document.documentElement.dataset.theme = id;
    emit('theme', { id });
  },
};
// A theme picked in another tab is this one's too
addEventListener('storage', e => { if (e.key === 'cb.theme') CB.theme.set(themes.stored(() => localStorage)); });

// ---------------------------------------------------------------- icons

const ICON = {
  chev: '<svg viewBox="0 0 16 16" width="16" height="16"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  folder: '<svg class="ic" viewBox="0 0 16 16"><path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>',
  folderIgn: '<svg class="ic" viewBox="0 0 16 16"><path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>',
  module: '<svg class="ic" viewBox="0 0 16 16"><path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor"/></svg>',
  go: '<svg class="ic" viewBox="0 0 16 16"><path d="M3 1.5h7l3 3v10H3z" fill="none" stroke="currentColor" stroke-width="1"/><text x="8" y="12.2" text-anchor="middle" font-size="5.6" font-weight="700" fill="currentColor" font-family="Inter,sans-serif">GO</text></svg>',
  gotest: '<svg class="ic" viewBox="0 0 16 16"><path d="M3 1.5h7l3 3v10H3z" fill="none" stroke="currentColor" stroke-width="1"/><text x="8" y="12.2" text-anchor="middle" font-size="5.6" font-weight="700" fill="currentColor" font-family="Inter,sans-serif">GO</text><circle cx="12.5" cy="12.5" r="3" fill="currentColor"/></svg>',
  md: '<svg class="ic" viewBox="0 0 16 16"><text x="8" y="11.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor" font-family="Inter,sans-serif">M↓</text></svg>',
  file: '<svg class="ic" viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="currentColor" stroke-width="1"/></svg>',
  cfg: '<svg class="ic" viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="currentColor" stroke-width="1"/><path d="M5.5 8h5M5.5 10.5h5" stroke="currentColor" stroke-width="1.1"/></svg>',
  code: '<svg class="ic" viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="currentColor" stroke-width="1"/><path d="M6.5 7.5l-1.5 1.5 1.5 1.5M9.5 7.5l1.5 1.5-1.5 1.5" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>',
  lock: '<svg viewBox="0 0 16 16" width="12" height="12"><rect x="3.5" y="7" width="9" height="7" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.1"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>',
};

function fileIcon(name) {
  if (name.endsWith('_test.go')) return ICON.gotest;
  if (name.endsWith('.go')) return ICON.go;
  if (/\.(md|markdown)$/i.test(name)) return ICON.md;
  if (/^(go\.mod|go\.sum|go\.work|go\.work\.sum|Makefile|Dockerfile)$|\.(ya?ml|toml|json|ini|conf|cfg|env)$/i.test(name)) return ICON.cfg;
  if (/\.(ts|tsx|js|jsx|mjs|py|sh|bash|zsh|proto|sql|rs|c|h|cpp|java|css|html)$/i.test(name)) return ICON.code;
  return ICON.file;
}

function projectColor(name) {
  const colors = ['var(--badge-bg)'];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}
// gitBadge is a repo row's git state: its branch in brackets (none where the root row names the
// branch its repos share, show false; tip its tooltip, else the branch) and a dot for uncommitted
// changes. The branch is an identifier: it shows whole, or cut where a token ends ("me/…"), or, with
// no token end that fits, not at all, brackets and all (wordclip: wclip-id, wclip-gone), its "]"
// right after what it shows (wclip-snug); its tooltip names it whole.
const DIRTY_DOT = '<span class="tdirty" role="img" aria-label="Uncommitted changes" title="Uncommitted changes"></span>';
const branchTag = branch => `<span class="tbn wclip wclip-id wclip-gone wclip-snug">${esc(branch)}</span>`;
const gitBadge = (branch, dirty, { show = true, tip = '' } = {}) => (branch
  ? `${show ? `<span class="tbranch" title="${esc(tip || branch)}">${branchTag(branch)}</span>` : ''}${dirty ? DIRTY_DOT : ''}` : '');
// hoistTip is the root row's branch tooltip: how many of the repos are on it.
const hoistTip = (hoist, entries) => {
  const repos = (entries || []).filter(e => e.dir && e.branch).length, on = repos - hoist.except.length;
  return `${on === repos ? `All ${repos}` : `${on} of ${repos}`} repos are on ${hoist.branch}`;
};
const projectInitials = n => (n.replace(/[^A-Za-z0-9]/g, ' ').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2) || '?').toUpperCase();

// ---------------------------------------------------------------- state

const S = {
  projects: [],
  pid: null,
  recent: [],           // paths, most recent first
  tree: new Map(),      // rel dir -> entries
  expanded: new Set(),
  treeSel: null,        // rel path
  treeVersion: -1,
  leaving: null,        // the project a switch is leaving (workspaces.js), whose changes are read no more
  status: {},
  base: '',             // branch to compare with, '' for the default (main, master, ...)
  changes: null,        // /api/changes result: { base, files: [{ path, rel, status, changes }] }
  chgByPath: new Map(), // path -> changed file
  chgDirs: new Set(),   // rel dirs that contain changed files
  chgStops: [],         // every run of changed lines, in path and line order (see reviewutil.js)
  chgPending: new Set(),// rel dirs that contain changed files not fully reviewed
  reviewList: [],       // keys of the changes marked reviewed, most recent last
  reviewed: new Set(),  // the same, for lookups
  chgFilter: store.get('chgFilter', 'all') === 'pending' ? 'pending' : 'all', // which changes the arrows step through: 'all' or 'pending'
};
// The open file is the one the active editor group shows (groups.js), a review tab's file included
Object.defineProperty(S, 'active', { enumerable: true, get: () => (CB.groups ? CB.groups.activePath() : null) });
const MAX_REVIEWED = 20000;

const proj = () => S.projects.find(p => p.id === S.pid);
const relInProject = path => { const p = proj(); return p && path.startsWith(p.path + '/') ? path.slice(p.path.length + 1) : null; };

// ---- the editor: editor.js (files and their models), groups.js (tabs, groups), review.js (diff tabs)

// activeEditor is the editor of the active group's tab: a file tab's, or the side of a review tab's
// diff focused last; null while a file loads.
const activeEditor = () => (CB.groups ? CB.groups.activeEditor() : null);
// activeFile is the file state (CB.files) the active editor shows; a review tab's base side has none.
const activeFile = () => { const ed = activeEditor(); return (ed && CB.editor.fileOf(ed)) || null; };

// caret is the active editor's caret in its file (0-based), or null.
function caret() {
  const ed = activeEditor(), p = ed && CB.editor.fileOf(ed) ? ed.getPosition() : null;
  return p ? { line: p.lineNumber - 1, col: p.column - 1 } : null;
}

// activeReview is the review tab the active group shows (CB.review.mount's API), or null; also while
// its diff has no models (the next file loading), when its editor has no DOM node but its container.
function activeReview() {
  if (!CB.review || !CB.groups || CB.groups.activeKind() !== 'review') return null;
  const ed = activeEditor();
  return ed ? CB.review.of(ed.getContainerDomNode()) : null;
}

let switchGen = 0;     // counts switchProject calls; an older call stops at its next await
let switchingTo;       // the project the newest switchProject call is on its way to, until it ends
let restoring = false; // S holds the project only partly while switchProject runs: don't save it
const lettingGo = new Map(); // pid -> the CB.files.disposeProject a switch away from it waits on, until it answers

// saveSession keeps the project, its recent files and its open folders; groups.js keeps the editor
// layout and tabs (layout.<project>).
function saveSession() {
  if (!S.pid || restoring) return;
  store.set('project', S.pid);
  store.set('recent.' + S.pid, S.recent.slice(0, 50));
  store.set('expanded.' + S.pid, [...S.expanded]);
}

// ---------------------------------------------------------------- projects

async function loadProjects() {
  S.projects = await api('projects');
  emit('projects');
}

// projectGone tells whether a request failed because the server no longer knows the project (its
// directory was deleted), and then reloads the project list once, so the workspace tabs can tell.
// A project still listed after all gets its status polled again later.
let goneReload = null;
function projectGone(err) {
  if (!err || err.message !== 'unknown project') return false;
  if (!goneReload) goneReload = loadProjects().catch(() => {}).finally(() => {
    goneReload = null;
    if (proj()) { clearTimeout(statusTimer); statusTimer = setTimeout(pollStatus, 5000); }
  });
  return true;
}

// switchProject may be called again before it finishes (workspace tabs, Back): the newest call wins,
// and the older one stops at its next await without touching the state or the saved session. A
// project left with unsaved edits asks whether to discard them; edits kept stay in their models and
// show again with that project's tabs. A switch back to a project still being let go (its question
// open: a projects reload or a job's Open can ask for it behind the dialog) waits for the answer
// first, so the files it disposes are never the ones the switch shows again.
// boot marks the boot's own switch, in its cb:project: it loads the project under a view the user
// picked while the boot still waited (on Monaco), and leaves that view shown (workspaces.js)
async function switchProject(pid, { restore = true, skipActive = false, boot = false } = {}) {
  const gen = ++switchGen, prev = S.pid;
  switchingTo = pid;
  saveSession();
  restoring = true;
  try {
    const going = lettingGo.get(pid);
    if (going) {
      await going.catch(() => {});
      if (gen !== switchGen) return;
    }
    if (prev && prev !== pid) {
      CB.groups.persist();
      const name = (proj() || {}).name || prev;
      const letGo = Promise.resolve(CB.files.disposeProject(prev));
      lettingGo.set(prev, letGo);
      let kept;
      try { kept = await letGo; } finally { if (lettingGo.get(prev) === letGo) lettingGo.delete(prev); }
      if (!kept) toast(`Kept the unsaved changes in ${name}: they show again when you switch back`, 5000);
      if (gen !== switchGen) return;
    }
    CB.groups.reset();
    S.tree.clear(); S.treeSel = null; S.treeVersion = -1; S.status = {};
    S.pid = pid; S.leaving = null;
    swapTour(pid);
    const base = store.get('base.' + pid, '');
    S.base = typeof base === 'string' ? base : '';
    S.reviewList = store.get('reviewed.' + pid, []);
    S.reviewed = new Set(S.reviewList);
    // the changes are read at once, beside the tree and not after it (perf-r21 item 7), and out before
    // the kept list draws: what waits for them sees them coming (changes.js's tab count, the badge)
    if (proj()) loadChanges({ fresh: false });
    setChanges(changesKept.get(changesKey(pid, S.base)) || null);
    const p = proj();
    S.expanded = new Set(store.get('expanded.' + pid, []));
    S.recent = store.get('recent.' + pid, []);
    renderProjectWidgets();
    updateStatusBar(); updateCrumbs();
    // another workspace's editor is readable at its first paint: no fade (perf-r19 fix 7)
    waitSwitch(p ? pid : '');
    emit('project', { pid, prev, boot });
    if (gen !== switchGen) return;
    if (!p) $('#tree').innerHTML = '<div class="tree-msg">No project yet. Use the project menu above to add a folder.</div>';
    else {
      store.set('project', pid);
      await refreshTree(true);
      if (gen !== switchGen) return;
      pollStatus();
      if (restore) restoreTabs(pid, skipActive);
    }
  } finally {
    if (gen === switchGen) { restoring = false; S.leaving = null; switchingTo = undefined; }
  }
  emit('project-loaded', { pid });
}

// projectHeading is the project S is on its way to: the one a switch still letting the last one go
// will load, else the one loaded. A switch asked meanwhile compares with it, not with S.pid, or a
// switch back to the project still loaded would be no switch and the one on its way would win.
function projectHeading() { return switchingTo !== undefined ? switchingTo : S.pid; }
// enteringPid is the project of the workspace being entered, the one its review, comments and rounds
// are of: the one a switch is on its way to (projectHeading), and before that switch starts, the
// workspace shown's: workspaces.js tells cb:workspace, then switches the project, and S.pid lags
// behind it by the let-go of the last one (w125b: Rounds read the workspace left, hid itself and was
// kept hidden). Without a workspace shown, the project loaded.
function enteringPid() {
  if (switchingTo !== undefined) return switchingTo;
  const ws = CB.ws && typeof CB.ws.active === 'function' ? CB.ws.active() : null;
  return ws ? ws.pid : S.pid;
}

// restoreTabs brings back the project's editor groups and tabs (groups.js), each group showing the
// file it showed, unless skipActive (the caller opens a file itself). Focus stays in a terminal the
// user went on typing in meanwhile. The history entry of the project switched from stays for Back:
// the restored file gets an entry of its own.
function restoreTabs(pid, skipActive) {
  const push = !!(history.state && history.state.path && history.state.pid !== pid);
  CB.groups.restore(pid, { skipActive }).then(path => {
    if (push && path && S.pid === pid) { clearTimeout(histTimer); recordHistory(false); }
  }).catch(() => {});
}

// fitSideHead fits a view of the left slot's head row. Where the slot's own buttons, over its right
// end, leave the row no room for its title and its actions side by side (the slot at its least
// width), the actions take a second row under the title, so that no action lies under the slot's
// buttons (ph-two). The project's name then shows whole, or cut where a word ends (wordclip), or,
// with no whole word that fits, not at all (pb-gone), the caret left; the button's name and tooltip
// keep the whole of it.
function fitSideHead(view) {
  const head = view && view.querySelector(':scope > .panel-head'), acts = head && head.querySelector(':scope > .panel-actions');
  if (!acts || !head.getClientRects().length) return;
  const name = head.querySelector('#projBtnName'), clip = () => { if (name && window.wordclip) wordclip.fit(name); };
  head.classList.remove('ph-two');
  if (name) name.classList.remove('pb-gone');
  clip();
  const room = head.getBoundingClientRect().right - parseFloat(getComputedStyle(head).paddingRight);
  if (acts.getBoundingClientRect().right > room + 0.5) { head.classList.add('ph-two'); clip(); }
  if (name && name.dataset.wclip !== 'cut' && name.scrollWidth > name.clientWidth + 1) name.classList.add('pb-gone');
}

function renderProjectWidgets() {
  const p = proj();
  // Without a project, the workspace tab shown names it: a ticket workspace still to come, or gone
  const ws = !p && CB.ws ? CB.ws.active() : null;
  const name = p ? p.name : ws ? ws.key || basename(ws.path) : 'No project';
  $('#projBtnName').textContent = name;
  $('#projBtn').setAttribute('aria-label', `${name}: switch or add project`);
  $('#projBtn').title = `${name}: switch or add project`;
  fitSideHead($('#viewProject'));
  if (CB.shell && CB.shell.markPage) CB.shell.markPage(); // the title, the heading and the main region
}

// leaveList takes a project off the list (DELETE /api/projects) from its menu, a hold (CB.notify) as
// settings' Remove is, with no question: it leaves the menu's list at once and comes back on Undo or
// a refusal. Its tabs and editor groups are let go only once the hold is done, so Undo puts back
// everything; files on disk are not touched.
const leavingList = new Set();
async function leaveList(p) {
  if (leavingList.has(p.id)) return;
  leavingList.add(p.id);
  try {
    const o = await CB.notify.hold({ text: `${p.auto ? 'Hiding' : 'Removing'} the project “${p.name}”`, failed: p.auto ? 'Not hidden' : 'Not removed', done: `${p.auto ? 'Hid' : 'Removed'} the project “${p.name}”`, also: 'files on disk are not touched', undone: 'it stays on the list',
      commit: { method: 'DELETE', url: '/api/projects?project=' + encodeURIComponent(p.id) } });
    if (o.state !== 'done') return;
    store.set('tabs.' + p.id, []);
    CB.groups.forget(p.id);
    await loadProjects().catch(() => {});
    if (S.pid === p.id) switchProject(S.projects[0] ? S.projects[0].id : null);
  } finally {
    leavingList.delete(p.id);
  }
}

let projMenuSeq = 0; // a newer open or hideMenu cancels a menu still waiting for the project list

async function openProjectMenu(anchor, refresh = true) {
  const seq = ++projMenuSeq;
  if (refresh) await loadProjects().catch(() => {});
  if (seq !== projMenuSeq) return;
  const p = proj();
  if (S.pid && !p) { renderProjectWidgets(); toast(`“${S.pid}” is no longer in the project list`); }
  const collapsed = new Set(store.get('projCollapsed', []));
  const toggle = key => {
    if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
    store.set('projCollapsed', [...collapsed]);
    openProjectMenu(anchor, false);
    return true;
  };

  // Projects as a folder tree; the chevron folds a folder (or a project holding other projects)
  const items = [];
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      const open = !collapsed.has(n.key), pr = n.project;
      const tw = `<span class="tw${open ? ' open' : ''}">${n.children.length ? ICON.chev : ''}</span>`;
      const indent = `<span class="mindent" style="width:${depth * 16}px"></span>`;
      if (pr) items.push({
        html: `<span class="mcheck">${pr.id === S.pid || (p && p.stack && p.stack.parent === pr.path) ? '✓' : ''}</span>${indent}${tw}<span class="pbadge" style="background:${projectColor(pr.name)}">${esc(projectInitials(pr.name))}</span><span>${esc(pr.name)}</span>`,
        title: pr.path,
        action: e => { if (e.target.closest('.tw') && n.children.length) return toggle(n.key); if (pr.id !== S.pid) switchProject(pr.id); },
      });
      else items.push({ html: `<span class="mcheck"></span>${indent}${tw}${ICON.folder}<span class="mfolder">${esc(n.name)}</span>`, title: n.key, action: () => toggle(n.key) });
      if (open) walk(n.children, depth + 1);
    }
  };
  walk(projectTree(S.projects.filter(x => !leavingList.has(x.id))), 0);
  if (items.length) items.push('sep');
  items.push({ html: '<span class="mcheck">+</span><span>Add project…</span>', action: addProjectDialog });
  if (p) {
    items.push('sep');
    items.push({ html: `<span class="mcheck">${p.show_ignored ? '✓' : ''}</span><span>Show Ignored &amp; Generated Files</span>`, action: async () => {
      const r = await api('projects/settings', { project: p.id, show_ignored: p.show_ignored ? '0' : '1' }, { method: 'POST' });
      p.show_ignored = r.show_ignored; S.tree.clear(); refreshTree(true);
    } });
    items.push({ html: '<span class="mcheck">⟳</span><span>Reindex Project</span>', action: async () => { await api('projects/reindex', { project: p.id }, { method: 'POST' }); toast('Reindexing ' + p.name + '…'); setTimeout(() => refreshTree(true), 1500); } });
    if (!p.stack && !leavingList.has(p.id)) items.push({ html: `<span class="mcheck"></span><span>${p.auto ? 'Hide' : 'Remove'} “${esc(p.name)}” from list</span>`, action: () => leaveList(p) });
  }
  showMenu(anchor, items);
}

// showMenu shows items by anchor (an element or {getBoundingClientRect}) in #menu: CB.menu's one
// menu component (ctxmenu.js), its rows given as html or as rows; an action answering true keeps the
// menu (it drew it again). items.order names the list its rows are reordered in (reorder.js).
function showMenu(anchor, items) {
  if (window.CB && CB.menu) CB.menu.show(anchor, items);
}

// hideMenu closes #menu's menu at once; a still copy of it fades where it was (CB.motion.dismiss,
// without the menu class, so nothing that asks for an open menu finds it)
const hideMenu = () => {
  projMenuSeq++;
  const m = $('#menu');
  if (m && !m.classList.contains('hidden') && window.CB && CB.menu) CB.menu.close();
  else if (m) m.classList.add('hidden');
};

function addProjectDialog() {
  const back = $('#modalBack');
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="form"><h2>Add project</h2>
    <label>Folder</label><input class="path" aria-label="Folder" spellcheck="false" placeholder="${esc(wbprofile.get().dirs.clones || '~')}/..." autocomplete="off">
    <div class="sugg hidden"></div>
    <label>Name</label><input class="name" aria-label="Name" spellcheck="false" placeholder="defaults to folder name">
    <div class="err"></div>
    <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Add &amp; index</button></div></div>`;
  document.body.appendChild(m); back.classList.remove('hidden');
  const pathIn = $('.path', m), nameIn = $('.name', m), sugg = $('.sugg', m), err = $('.err', m);
  let suggestions = [], si = -1;
  const close = () => { m.remove(); back.classList.add('hidden'); back.onclick = null; };
  back.onclick = close;
  const renderSugg = () => {
    sugg.classList.toggle('hidden', !suggestions.length);
    sugg.innerHTML = suggestions.map((s, i) => `<div class="${i === si ? 'sel' : ''}">${esc(s)}</div>`).join('');
    [...sugg.children].forEach((d, i) => d.onclick = () => { pathIn.value = suggestions[i]; pathIn.focus(); complete(); });
  };
  let ct;
  const complete = () => { clearTimeout(ct); ct = setTimeout(async () => { try { suggestions = await api('complete', { path: pathIn.value }); si = -1; renderSugg(); } catch { /* ignore */ } }, 80); };
  pathIn.addEventListener('input', complete);
  pathIn.addEventListener('focus', complete);
  pathIn.addEventListener('keydown', e => {
    if (e.key === 'Tab' && suggestions.length) { e.preventDefault(); pathIn.value = suggestions[Math.max(si, 0)]; complete(); }
    else if (e.key === 'ArrowDown' && suggestions.length) { e.preventDefault(); si = (si + 1) % suggestions.length; renderSugg(); }
    else if (e.key === 'ArrowUp' && suggestions.length) { e.preventDefault(); si = (si - 1 + suggestions.length) % suggestions.length; renderSugg(); }
    else if (e.key === 'Enter' && si >= 0) { e.preventDefault(); pathIn.value = suggestions[si]; si = -1; complete(); }
    else if (e.key === 'Enter') { e.preventDefault(); submit(); }
  });
  nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  $('.cancel', m).onclick = close;
  $('.ok', m).onclick = submit;
  async function submit() {
    err.textContent = '';
    try {
      const pc = await api('projects', {}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: pathIn.value.replace(/\/+$/, '') || pathIn.value, name: nameIn.value }) });
      close();
      await loadProjects();
      switchProject(pc.id);
      toast('Indexing ' + pc.name + ' in the background…');
    } catch (e) { err.textContent = e.message; }
  }
  pathIn.value = '~/';
  pathIn.focus();
}

// ---------------------------------------------------------------- tree

async function fetchDir(rel) {
  const pid = S.pid;
  const ents = await api('tree', { project: pid, dir: rel });
  if (pid === S.pid) S.tree.set(rel, ents); // not into the tree of a project switched to meanwhile
  return ents;
}

async function refreshTree(force) {
  if (!S.pid) return;
  const pid = S.pid, gen = switchGen;
  // the tree of another project gives way to skeleton rows at once; the same one's stays till it is read again
  if (force) { const fresh = treeDrawn !== (proj() || {}).path; S.tree.clear(); if (fresh) renderTree(); }
  const dirs = ['', ...[...S.expanded].sort()];
  await Promise.all(dirs.map(d => fetchDir(d).catch(err => { if (pid === S.pid && !projectGone(err)) S.expanded.delete(d); })));
  if (pid === S.pid && gen === switchGen) renderTree();
}

function renderTree() {
  const p = proj();
  const el = $('#tree');
  if (!p) return;
  if (window.wordclip) wordclip.watch(el); // its branch tags whole, cut where a token ends, or gone (gitBadge)
  const out = [];
  const rootOpen = !S.expanded.has('!root'), top = S.tree.get('') || [], hoist = apputil.sharedBranch(top, S.status.branch);
  const rootBadge = hoist.branch ? gitBadge(hoist.branch, false, { tip: hoistTip(hoist, top) }) : gitBadge(S.status.branch, S.status.dirty);
  // a row's tooltip names its branch too: a tag that gives way (gitBadge) can no longer be hovered
  const rootTip = hoist.branch ? hoistTip(hoist, top) : S.status.branch ? `On ${S.status.branch}` : '';
  out.push(`<div class="trow root ${rootOpen ? 'open' : ''} ${S.treeSel === '' ? 'sel' : ''}" data-p="" data-d="1" style="padding-left:6px"${rootTip ? ` title="${esc(rootTip)}"` : ''}><span class="tw">${ICON.chev}</span>${ICON.folder}<span class="tn">${esc(p.name)}</span>${rootBadge}<span class="tpath-room"><span class="tpath" title="${esc(p.path)}">\u200E${esc(p.path.replace(/^\/(home|Users)\/[^/]+/, '~'))}\u200E</span></span></div>`);
  // a folder asked for and not answered yet shows skeleton rows under it at once (G-02)
  const walk = (dir, depth) => {
    const ents = S.tree.get(dir);
    if (!ents) { out.push(treeSkeleton(6 + depth * 18)); return; }
    for (const e of ents) {
      const rel = dir ? dir + '/' + e.name : e.name;
      const pad = 6 + depth * 18;
      const cls = ['trow'];
      if (e.ignored) cls.push('ign');
      if (S.treeSel === rel) cls.push('sel');
      if (e.dir) {
        const open = S.expanded.has(rel);
        if (open) cls.push('open');
        if (S.chgPending.has(rel)) cls.push('chg-M');
        const show = !!dir || !hoist.branch || hoist.except.includes(e.name);
        const tip = [e.reason || (S.chgPending.has(rel) ? 'Holds changes not reviewed yet' : ''), show && e.branch ? `On ${e.branch}` : ''].filter(Boolean).join('\n');
        out.push(`<div class="${cls.join(' ')}" data-p="${esc(rel)}" data-d="1" style="padding-left:${pad}px" title="${esc(tip)}"><span class="tw">${ICON.chev}</span>${e.ignored ? ICON.folderIgn : ICON.folder}<span class="tn">${esc(e.name)}</span>${gitBadge(e.branch, e.dirty, { show })}${S.chgPending.has(rel) ? '<span class="tmk" aria-hidden="true">•</span>' : ''}</div>`);
        if (open) walk(rel, depth + 1);
      } else {
        const chg = changeClass(p.path + '/' + rel), mark = apputil.changeMark(chg);
        if (chg) cls.push(chg);
        // a changed file says so by its status letter, as a Changes row does: no tint, no coloured name (Z6-20)
        out.push(`<div class="${cls.join(' ')}" data-p="${esc(rel)}" style="padding-left:${pad}px" title="${esc(e.reason || apputil.changeTitle(chg))}"><span class="tw"></span>${fileIcon(e.name)}<span class="tn">${esc(e.name)}</span>${mark ? `<span class="tmk" aria-hidden="true">${mark}</span>` : ''}</div>`);
      }
    }
  };
  if (rootOpen) walk('', 1);
  const badges = treeDrawn === p.path ? treeBadges(el) : null;
  el.innerHTML = out.join('');
  treeDrawn = p.path;
  if (badges) moveBadges(el, badges);
}

let treeDrawn = ''; // the project the tree was last drawn for
const treeSkeleton = pad => (typeof paneutil === 'undefined' ? '' : `<div class="tree-sk" style="padding-left:${pad}px">${paneutil.skeleton(3)}</div>`);
// treeBadges and moveBadges move a folder row's git badges when the tree draws again for the same
// project (MO-flows-10): a branch named anew cross-fades its words while the badge eases to its new
// width; the uncommitted dot comes in, or leaves, beside the name or branch.
function treeBadges(el) {
  const out = new Map();
  for (const r of el.querySelectorAll('.trow[data-d]')) {
    const b = r.querySelector(':scope > .tbranch');
    out.set(r.dataset.p, { branch: b ? b.textContent : null, star: r.querySelector(':scope > .tdirty:not(.mo-ghost)') });
  }
  return out;
}
function moveBadges(el, was) {
  const M = window.CB && CB.motion;
  if (!M || M.reduced()) return;
  for (const r of el.querySelectorAll('.trow[data-d]')) {
    const old = was.get(r.dataset.p), b = r.querySelector(':scope > .tbranch'), star = r.querySelector(':scope > .tdirty');
    if (!old) continue;
    if (b && old.branch != null && old.branch !== b.textContent) { const to = b.textContent; b.innerHTML = branchTag(old.branch); b.setAttribute('data-mo', ''); M.text(b, branchTag(to), { html: true }); }
    if (star && !old.star) M.enter(star, { axis: 'x', dy: 0 });
    if (!star && old.star) { (b || r.querySelector(':scope > .tn')).after(old.star); M.leave(old.star, null, { axis: 'x', dy: 0 }); }
  }
}

async function toggleDir(rel, open) {
  if (rel === '') {
    if (open === undefined) open = S.expanded.has('!root');
    if (open) S.expanded.delete('!root'); else S.expanded.add('!root');
    renderTree(); saveSession(); return;
  }
  if (open === undefined) open = !S.expanded.has(rel);
  if (open) {
    S.expanded.add(rel);
    if (!S.tree.has(rel)) { renderTree(); await fetchDir(rel).catch(err => { S.expanded.delete(rel); renderTree(); throw err; }); }
    // IntelliJ-style compaction: auto-expand single-child directory chains.
    let cur = rel;
    for (let i = 0; i < 10; i++) {
      const ents = S.tree.get(cur);
      if (!ents || ents.length !== 1 || !ents[0].dir) break;
      cur = cur + '/' + ents[0].name;
      S.expanded.add(cur);
      if (!S.tree.has(cur)) await fetchDir(cur);
    }
  } else S.expanded.delete(rel);
  renderTree(); saveSession();
}

function treeRows() { return [...$('#tree').querySelectorAll('.trow')]; }

function selectTreeRow(rel, scroll) {
  S.treeSel = rel;
  for (const r of treeRows()) r.classList.toggle('sel', r.dataset.p === rel);
  if (scroll) { const r = treeRows().find(r => r.dataset.p === rel); reveal(r, $('#tree'), scroll === 'center'); }
}

function collapseTree() { S.expanded.clear(); renderTree(); saveSession(); }

async function locateInTree({ focus = true } = {}) {
  const path = S.active;
  if (!path) return;
  const rel = relInProject(path);
  if (rel == null) { toast('File is outside the project'); return; }
  S.expanded.delete('!root');
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) {
    const d = parts.slice(0, i).join('/');
    S.expanded.add(d);
    if (!S.tree.has(d)) await fetchDir(d).catch(() => {});
  }
  renderTree();
  selectTreeRow(rel, 'center');
  if (focus) $('#tree').focus();
  saveSession();
}

// treeMenu are a tree row's actions: Open (a folder opens or closes), Open diff for a changed file,
// and Copy path and Copy relative path.
function treeMenu(p, rel, dir) {
  const path = rel ? p.path + '/' + rel : p.path, item = (label, action) => ({ html: `<span class="mcheck"></span><span>${label}</span>`, action });
  const copy = (text, what) => navigator.clipboard.writeText(text).then(() => toast(`Copied ${what}`, 2000), err => CB.notify.fail({ text: `Could not copy ${what}`, also: String(err && err.message || err) }));
  const items = [dir ? item(S.expanded.has(rel) ? 'Close' : 'Open', () => toggleDir(rel)) : item('Open', () => openFile(path, { preview: false }).catch(() => {}))];
  if (!dir) items.push(S.chgByPath.has(path) ? item('Open diff', () => CB.groups.open(path, { kind: 'review', preview: true, focus: true, push: true }).catch(() => {})) : offRow('Open diff', NO_FILE_CHANGES));
  items.push('sep', item('Copy path', () => copy(path, 'the path')));
  if (rel) items.push(item('Copy relative path', () => copy(rel, 'the relative path')));
  return items;
}

function initTree() {
  const el = $('#tree');
  el.addEventListener('click', e => {
    const row = e.target.closest('.trow'); if (!row) return;
    const rel = row.dataset.p, p = proj();
    selectTreeRow(rel);
    if (row.dataset.d) toggleDir(rel);
    else if (p) openFile(p.path + '/' + rel, { focus: false, preview: true }).catch(() => {}); // D44: one preview tab, as in Find and Changes
  });
  // a right click is the row's menu, as a Changes row's (Z6-20)
  el.addEventListener('contextmenu', e => {
    const row = e.target.closest('.trow'), p = proj();
    if (!row || !p || !CB.menu) return;
    e.preventDefault();
    const rel = row.dataset.p;
    selectTreeRow(rel);
    CB.menu.open(e.clientX, e.clientY, treeMenu(p, rel, !!row.dataset.d));
  });
  // a double click keeps the tab open and takes the keyboard there
  el.addEventListener('dblclick', e => {
    const row = e.target.closest('.trow'), p = proj(); if (!row || row.dataset.d || !p) return;
    openFile(p.path + '/' + row.dataset.p, { preview: true }).then(() => { CB.groups.keepActive(); focusEditor(); }).catch(() => {});
  });
  el.addEventListener('keydown', e => {
    const rows = treeRows();
    let i = rows.findIndex(r => r.dataset.p === S.treeSel);
    const row = rows[i];
    const go = j => { j = Math.max(0, Math.min(rows.length - 1, j)); selectTreeRow(rows[j].dataset.p, true); };
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); go(i + 1); break;
      case 'ArrowUp': e.preventDefault(); go(i < 0 ? 0 : i - 1); break;
      case 'Home': e.preventDefault(); go(0); break;
      case 'End': e.preventDefault(); go(rows.length - 1); break;
      case 'PageDown': e.preventDefault(); go(i + 20); break;
      case 'PageUp': e.preventDefault(); go(i - 20); break;
      case 'ArrowRight':
        e.preventDefault();
        if (row && row.dataset.d) { if (!row.classList.contains('open')) toggleDir(row.dataset.p, true); else go(i + 1); }
        break;
      case 'ArrowLeft': {
        e.preventDefault();
        if (!row) break;
        if (row.dataset.d && row.classList.contains('open')) { toggleDir(row.dataset.p, false); break; }
        const parent = row.dataset.p.includes('/') ? dirname(row.dataset.p) : '';
        selectTreeRow(parent, true);
        break;
      }
      case 'Enter':
        e.preventDefault();
        if (!row) break;
        if (row.dataset.d) toggleDir(row.dataset.p);
        else if (proj()) openFile(proj().path + '/' + row.dataset.p).catch(() => {});
        break;
    }
  });
  $('#btnLocate').addEventListener('click', () => locateInTree());
  $('#btnCollapse').addEventListener('click', collapseTree);
  // Docked away from the sidebar, Files has no title row (app.css): its three actions are in the slot
  // head's ⋯, above the layout's
  if (CB.dock && CB.dock.headMenu) CB.dock.headMenu('project', (at, layout) => {
    const row = (label, hint, action) => ({ html: `<span class="mcheck"></span><span>${label}</span>${hint ? `<span class="mhint">${hint}</span>` : ''}`, action });
    showMenu(at, [row('Select opened file', '⌥F1', () => locateInTree()), row('Collapse all', '', collapseTree), row('Switch project…', '', () => openProjectMenu(at)), 'sep', ...layout]);
    return true;
  });
}

// ---------------------------------------------------------------- changes against the base branch
// The base is main by default: gutter bars (editor.js), tree and tab colors, next/previous change,
// review marks.

// changesKept holds the last /api/changes answer of each workspace and base (perf-r19 fix 1): a
// revisit shows it at once while loadChanges asks again behind it. The newest CHANGES_KEPT stay.
const changesKept = new Map(), CHANGES_KEPT = 16;
const changesKey = (pid, base) => pid + '\n' + (base || '');
function keepChanges(key, res) {
  changesKept.delete(key);
  changesKept.set(key, res);
  while (changesKept.size > CHANGES_KEPT) changesKept.delete(changesKept.keys().next().value);
}

// loadChanges asks GET /api/changes for the project and base shown, and draws the answer if they are
// still the ones shown. A call while the same ask is out joins it (perf-r19 fix 2); with fresh (the
// default: a save, a commit, a refresh) it also asks once more after it lands, since the ask out may
// have started before what made the caller ask. A caller that only wants the list there (a switch,
// the Changes pane shown) passes fresh false. The project a switch is leaving reads nothing: its
// workspace's tab shows before the switch sets S.pid (perf-r21 item 6).
const changesFlights = new Map();
function loadChanges({ fresh = true } = {}) {
  if (!S.pid || S.pid === S.leaving) return Promise.resolve();
  const pid = S.pid, base = S.base, key = changesKey(pid, base), out = changesFlights.get(key);
  if (out) { if (fresh) out.again = true; return out.done; }
  const flight = { again: false };
  changesFlights.set(key, flight);
  const shown = () => pid === S.pid && base === S.base;
  flight.done = (async () => {
    let res;
    try { res = await api('changes', { project: pid, base }); } catch (err) {
      changesFlights.delete(key);
      if (!projectGone(err) && shown()) switchFailed(err);
      return;
    }
    changesFlights.delete(key);
    if (res && !res.indexing) keepChanges(key, res);
    if (shown()) setChanges(res);
    if (flight.again && shown()) await loadChanges();
  })();
  return flight.done;
}
// changesOut says an ask for the changes shown is out
const changesOut = () => !!S.pid && changesFlights.has(changesKey(S.pid, S.base));

// The switch's wait (perf-r19, "ready"): from the switch to the first changes of the project it
// opened, on the one wait clock (CB.pane.waiting 'switch:<pid>': nothing under LOADING_AFTER, then
// its stages). A revisit with kept changes is ready at once. cb:switch-wait tells the header's hint
// and the editor's file count; cb:workspace-ready {pid, ms} says the changes are there. A failed
// read clears the wait and says so with Try again, which a later answer takes away.
let switchWait = null, switchAt = null, switchFail = null;
function waitSwitch(pid) {
  if (switchWait) CB.pane.answered('switch:' + switchWait.pid);
  if (switchFail) { switchFail.close(); switchFail = null; }
  switchWait = pid && !S.changes ? { pid } : null;
  switchAt = pid ? { pid, t0: performance.now() } : null;
  if (switchWait) CB.pane.waiting('switch:' + pid, () => emit('switch-wait', { pid }));
  else if (pid) queueMicrotask(switchReady);
  emit('switch-wait', { pid });
}
function switchReady() {
  if (switchFail) { switchFail.close(); switchFail = null; }
  if (switchAt && switchAt.pid === S.pid) { emit('workspace-ready', { pid: S.pid, ms: Math.round(performance.now() - switchAt.t0) }); switchAt = null; }
  if (!switchWait || switchWait.pid !== S.pid) return;
  CB.pane.answered('switch:' + switchWait.pid);
  switchWait = null;
  emit('switch-wait', { pid: S.pid });
}
function switchFailed(err) {
  const pid = S.pid, waited = !!switchWait && switchWait.pid === pid;
  if (waited) { CB.pane.answered('switch:' + pid); switchWait = null; emit('switch-wait', { pid }); }
  if (!waited || S.changes) return;
  const name = (proj() || {}).name || pid;
  switchFail = CB.notify.fail({ id: 'switch-changes', text: `Could not read the changes of ${name}`, also: String(err && err.message || err), retry: () => { if (S.pid === pid) { waitSwitch(pid); loadChanges(); } } });
}
// CB.switchWait is the wait shown: {pid, waited} while a switch waits for its changes, else null
CB.switchWait = () => (switchWait && switchWait.pid === S.pid ? { pid: switchWait.pid, waited: CB.pane.waiting('switch:' + switchWait.pid).waited() } : null);

function setChanges(res) {
  if (res) switchReady();
  S.changes = res;
  S.chgByPath = new Map();
  for (const c of res ? res.files : []) S.chgByPath.set(c.path, c);
  S.chgStops = changeStops(res ? res.files : []);
  renderReview();
}

// renderReview redraws everything that shows changes or their review marks; the editors' change
// bars, the review tabs and the tab strips follow cb:changes.
function renderReview() {
  S.chgDirs = new Set();
  S.chgPending = new Set();
  for (const c of S.changes ? S.changes.files : []) {
    const pending = fileReview(S.chgStops, c.path, S.reviewed) !== 'all';
    for (let d = c.rel.lastIndexOf('/'); d > 0; d = c.rel.lastIndexOf('/', d - 1)) {
      S.chgDirs.add(c.rel.slice(0, d));
      if (pending) S.chgPending.add(c.rel.slice(0, d));
    }
  }
  renderTree(); renderChangesWidget();
  emit('changes');
}

// navStops are the changes the arrows step through: all of them, or the ones not reviewed yet.
function navStops() {
  return S.chgFilter === 'pending' ? S.chgStops.filter(st => !S.reviewed.has(st.key)) : S.chgStops;
}

// changeClass is the tree/tab class of a changed file: its status, or "done" once fully reviewed.
function changeClass(path) {
  const c = S.chgByPath.get(path);
  if (!c) return '';
  return fileReview(S.chgStops, path, S.reviewed) === 'all' ? 'chg-done' : 'chg-' + c.status;
}

function setReviewed(keys, on) {
  S.reviewList = markKeys(S.reviewList, keys, on, MAX_REVIEWED);
  S.reviewed = new Set(S.reviewList);
  store.set('reviewed.' + S.pid, S.reviewList);
  renderReview();
}

// toggleReviewed checks off the change at the caret and moves on to the next unreviewed one, or
// clears the mark if it was checked. A review tab does it in its diff.
function toggleReviewed() {
  const rv = activeReview();
  if (rv) { rv.toggleReviewed(); return; }
  const f = activeFile(), c = caret();
  const i = f && c ? stopIndexAt(S.chgStops, f.path, c.line) : -1;
  if (i < 0) { toast('No change at the caret'); return; }
  const key = S.chgStops[i].key, on = !S.reviewed.has(key);
  setReviewed([key], on);
  if (on) goNextUnreviewed();
  else toast('Change marked as not reviewed', 1200);
}

// toggleFileReviewed checks off every change in the open file, or clears them if all are checked.
function toggleFileReviewed() {
  const rv = activeReview();
  if (rv) { rv.toggleFileReviewed(); return; }
  const path = S.active;
  const state = path ? fileReview(S.chgStops, path, S.reviewed) : null;
  if (!state) { toast('No changes in this file'); return; }
  setReviewed(S.chgStops.filter(st => st.path === path).map(st => st.key), state !== 'all');
  if (state !== 'all') goNextUnreviewed();
  else toast('File marked as not reviewed', 1200);
}

// goNextUnreviewed jumps to the next change not reviewed yet, whatever the filter.
function goNextUnreviewed() {
  const pending = S.chgStops.filter(st => !S.reviewed.has(st.key));
  if (!pending.length) { toast('No more changes'); return; }
  goChange(1, pending);
}

function setChangeFilter(mode) {
  S.chgFilter = mode;
  store.set('chgFilter', mode);
  renderChangesWidget();
  toast(mode === 'pending' ? 'Stepping through unreviewed changes' : 'Stepping through all changes', 1500);
}

function openReviewMenu(anchor) {
  const check = on => `<span class="mcheck">${on ? '✓' : ''}</span>`;
  const item = (on, label, key, action) => ({ html: `${check(on)}<span>${esc(label)}</span>${key ? `<span class="mkey">${esc(key)}</span>` : ''}`, action });
  const rv = activeReview(), f = activeFile(), c = caret(), path = S.active;
  const atChange = rv ? rv.state().current >= 0 : !!(f && c && stopIndexAt(S.chgStops, f.path, c.line) >= 0);
  const fileState = path ? fileReview(S.chgStops, path, S.reviewed) : null;
  const items = [
    item(S.chgFilter === 'all', 'All changes', 'U', () => setChangeFilter('all')),
    item(S.chgFilter === 'pending', 'Unreviewed changes', 'U', () => setChangeFilter('pending')),
    'sep',
  ];
  // each mark keeps its row, off with why its second line (w127b: never left out by state)
  items.push(atChange ? item(false, 'Toggle reviewed: change at caret', 'X', toggleReviewed) : offRow('Toggle reviewed: change at caret', 'Put the caret in a change'));
  items.push(fileState ? item(false, fileState === 'all' ? 'Mark file as not reviewed' : 'Mark file as reviewed', 'Shift+X', toggleFileReviewed) : offRow('Mark file as reviewed', path ? NO_FILE_CHANGES : 'No file open'));
  const mine = new Set(S.chgStops.map(st => st.key));
  items.push(S.reviewList.some(k => mine.has(k)) ? item(false, 'Clear all review marks', '', () => setReviewed([...mine], false)) : offRow('Clear all review marks', 'No review marks'));
  showMenu(anchor, items);
}

// goFileChange cycles through the changes of the open file only; a review tab through its
// differences.
function goFileChange(dir) {
  const rv = activeReview();
  if (rv) { if (dir > 0) rv.next(); else rv.prev(); return; }
  const ed = activeEditor(), f = activeFile(), c = caret();
  const st = f && c ? nextInFile(navStops(), f.path, c.line, dir) : null;
  if (!st) { toast(S.chgFilter === 'pending' && f && S.chgByPath.has(f.path) ? 'All changes in this file are reviewed' : 'No changes in this file'); return; }
  ed.setPosition({ lineNumber: st.line + 1, column: 1 });
  mdReveal(f.path);
  CB.editor.revealThird(ed, st.line);
  recordHistory(false);
}

async function goChange(dir, stops = navStops()) {
  const rv = activeReview();
  if (rv) { if (dir > 0) rv.next(); else rv.prev(); return; }
  if (!stops.length) {
    if (S.chgStops.length) toast('All changes are reviewed');
    else toast(S.changes ? `No changes against ${S.changes.base}` : 'No changes');
    return;
  }
  const c = caret(), rel = (S.active && relInProject(S.active)) || '';
  const { stop: st, wrapped } = nextStop(stops, rel, c ? c.line : -1, dir);
  if (wrapped) toast(dir > 0 ? 'Wrapped to the first change' : 'Wrapped to the last change', 1500);
  const nf = await openFile(st.path, { line: st.line, col: 0 }).catch(() => null);
  if (!nf) return;
  // The start of the change lands about a third from the top, so what follows it is visible
  mdReveal(st.path);
  const ed = CB.groups.editorFor(st.path);
  if (ed) CB.editor.revealThird(ed, st.line);
  recordHistory(true);
  locateInTree({ focus: false }); // expand the tree down to the file, select and reveal it
}

function renderChangesWidget() {
  const w = $('#tbChanges');
  if (!w) return;
  const c = S.changes;
  w.classList.toggle('hidden', !c || !c.base);
  if (!c || !c.base) return;
  // Deleted files count as changed, though they have no changes to step through or review
  const files = c.files.length, n = files + (Array.isArray(c.deleted) ? c.deleted.length : 0), total = S.chgStops.length;
  const done = S.chgStops.filter(st => S.reviewed.has(st.key)).length;
  $('#tbBaseName').textContent = c.base;
  $('#chgCount').textContent = n ? `${n.toLocaleString()} file${n === 1 ? '' : 's'} changed` : 'No changes';
  $('#chgReviewed').textContent = files ? `, ${done}/${total} changes reviewed` : '';
  $('#chgReviewed').classList.toggle('all', files > 0 && done === total);
  const pending = S.chgFilter === 'pending';
  $('#chgFilterName').textContent = pending ? 'Unreviewed' : 'All';
  $('#chgFilter').classList.toggle('on', pending);
  $('#chgFilter').classList.toggle('hidden', !files);
  $('#chgPrev').disabled = $('#chgNext').disabled = !navStops().length;
  updateChangePos();
}

const NO_FILE_CHANGES = 'This file has no changes';
// offRow is a menu row that cannot run now: disabled, why its second line and its tooltip (w127b)
const offRow = (label, why) => ({ html: `<span class="mcheck"></span><span>${esc(label)}</span><span class="msub">${esc(why)}</span>`, title: why, disabled: true });

// updateChangePos shows "change n of m" between the arrows (its unit said: the pane counts files),
// n being the change the caret is in ("-" if none), and "n/m" for the open file's. A tight pane
// drops the count rather than show a bare "n/m" (changespane.css).
function updateChangePos() {
  const el = $('#chgPos');
  if (!el) return;
  const stops = navStops(), path = S.active, c = caret(), line = c ? c.line : -1;
  const i = path ? stopIndexAt(stops, path, line) : -1;
  el.innerHTML = S.chgStops.length ? `<span class="chg-u">change </span>${i < 0 ? '-' : i + 1}<span class="chg-of"> of </span>${stops.length}` : '';
  el.title = S.chgStops.length ? `${i < 0 ? 'No change at the caret' : `Change ${i + 1}`} of ${stops.length} ${stops.length === 1 ? 'change' : 'changes'}${S.chgFilter === 'pending' ? ' not reviewed yet' : ''}, over every file` : '';
  const mine = path ? stops.filter(st => st.path === path) : [];
  const j = path ? stopIndexAt(mine, path, line) : -1;
  const changed = !!path && S.chgByPath.has(path);
  // the file's arrows and Mark keep their place, off where the file has no changes (w127b)
  const why = changed ? '' : path ? NO_FILE_CHANGES : 'No file open';
  $('#chgFilePos').textContent = changed ? `${j < 0 ? '-' : j + 1}/${mine.length}` : '-';
  $('#chgFilePos').title = why || 'Change at the caret / changes in this file';
  $('#chgFileUp').disabled = $('#chgFileDown').disabled = !mine.length;
  $('#chgFileUp').title = why || 'Previous Change in This File (Ctrl+Alt+Shift+Up)';
  $('#chgFileDown').title = why || 'Next Change in This File (Ctrl+Alt+Shift+Down)';
  // The checkbox shows and toggles the change at the caret
  const k = changed ? stopIndexAt(S.chgStops, path, line) : -1;
  const mark = $('#chgMark');
  mark.disabled = k < 0;
  mark.classList.toggle('on', k >= 0 && S.reviewed.has(S.chgStops[k].key));
  mark.title = why || (k < 0 ? 'Put the caret in a change to mark it as reviewed' : S.reviewed.has(S.chgStops[k].key) ? 'Reviewed; click to clear (X)' : 'Mark change as reviewed and go to the next (X)');
}

async function openBaseMenu(anchor) {
  let branches = [];
  try { branches = await api('branches', { project: S.pid }); } catch { /* the default still works */ }
  const pick = b => { S.base = b; store.set('base.' + S.pid, b); loadChanges(); };
  const item = (label, b, sub) => ({ html: `<span class="mcheck">${S.base === b ? '✓' : ''}</span><span>${esc(label)}</span>${sub ? `<span class="msub">${esc(sub)}</span>` : ''}`, action: () => pick(b) });
  const p = proj(), pr = p && CB.ws && typeof askspaceutil === 'object' ? askspaceutil.defaultNote(CB.ws.askSpace(p.path)) : '';
  const items = [item('Default', '', pr || 'latest fork from origin/main, origin/master, main or master')];
  if (branches.length) items.push('sep');
  for (const b of branches) items.push(item(b, b));
  if (S.base && !branches.includes(S.base)) items.push(item(S.base, S.base, 'not found, using the default'));
  showMenu(anchor, items);
}

// ---------------------------------------------------------------- opening files

// openFile opens path in a tab (groups.js: in the active editor group, or in the group showing it
// already) and resolves to the file's state (editor.js's CB.files); it rejects once a toast said
// why. Options: line and col (0-based), center, target (a range to flash), push (a history entry,
// by default), and focus: true focuses the editor, false leaves focus alone, and 'soft' focuses it
// unless the user is typing in an element that owns its keys (a terminal) by then.
function openFile(path, opts = {}) {
  return CB.groups.open(path, { push: true, ...opts });
}

// focusEditor gives the keyboard to the active group's tab: its editor or diff, or the preview of a
// Markdown file shown in Preview mode (CB.groups.focus).
function focusEditor() {
  if (CB.groups) CB.groups.focus();
}

// toggleOldCode shows or hides the old code of the change at the caret (editor.js); a review tab
// shows the old code already.
function toggleOldCode() {
  if (activeReview()) { toast('The review tab shows the old code already'); return; }
  const ed = activeEditor();
  if (ed) CB.decor.oldCode(ed);
}

// editorAction runs an editor action (editoractions.js) on the active editor.
function editorAction(id) {
  if (CB.actions) CB.actions.run(id, activeEditor() || undefined);
}

// ---------------------------------------------------------------- navigation history

let histTimer;
function currentState() {
  const path = S.active;
  if (!path) return null;
  const ed = activeEditor(), c = caret(), g = CB.groups.active(), f = CB.files.peek(path), v = mdShown();
  return {
    pid: S.pid, path, kind: CB.groups.activeKind(), g: g ? g.id : null, line: c ? c.line : null, col: c ? c.col : 0, top: ed ? ed.getScrollTop() : null,
    ptop: v ? v.pv.scrollTop : null, marks: f && f.marks ? f.marks : null, tour: S.tour ? S.tour.raw : null, step: S.tour ? S.tour.step : null,
  };
}
function stateHash(st) {
  // l= marks lines; a plain caret goes in c= so a reload restores it without highlighting it
  const q = { p: st.pid, f: st.path };
  if (st.marks && st.marks.length) q.l = formatRanges(st.marks); else q.c = String((st.line || 0) + 1);
  if (st.tour) { q.tour = st.tour; q.step = st.step + 1; }
  return '#' + new URLSearchParams(q).toString();
}

// ---- deep links: #p=<project>&f=<path>&l=<lines>, lines like "42", "10-20" or "10-20,31,40-45";
// c=<line> instead of l= places the caret without marking the line

function parseRanges(spec) {
  const out = [];
  for (const part of String(spec || '').split(',')) {
    const m = /^\s*L?(\d+)(?:\s*-\s*L?(\d+))?\s*$/i.exec(part);
    if (!m) continue;
    const a = +m[1], b = m[2] ? +m[2] : a;
    out.push([Math.min(a, b) - 1, Math.max(a, b) - 1]);
  }
  return out; // author order: the first range is where a link or walkthrough step lands
}
const formatRanges = rs => rs.map(([a, b]) => a === b ? `${a + 1}` : `${a + 1}-${b + 1}`).join(',');

// resolveLink accepts an absolute path, or a path relative to the project (p may then be omitted
// when the path is absolute: the project containing it is picked).
function resolveLink(hp) {
  let pid = hp.get('p'), path = hp.get('f');
  const tour = hp.get('tour'), step = Math.max(0, (+hp.get('step') || 1) - 1);
  if (!path) return tour ? { tour, step } : (pid && S.projects.some(p => p.id === pid) ? { pid } : null);
  if (!pid || !S.projects.some(p => p.id === pid)) {
    const owner = S.projects.filter(p => path.startsWith(p.path + '/')).sort((a, b) => b.path.length - a.path.length)[0];
    pid = owner ? owner.id : (S.pid || (S.projects[0] && S.projects[0].id));
  }
  const pr = S.projects.find(p => p.id === pid);
  if (pr && !path.startsWith('/')) path = pr.path + '/' + path.replace(/^\.?\//, '');
  const caret = Math.max(0, (+hp.get('c') || 1) - 1);
  return { pid, path, ranges: parseRanges(hp.get('l')), caret, tour, step };
}

async function openDeepLink(link) {
  if (!link) return;
  if (!link.path && !link.tour) { if (link.pid !== S.pid) await switchProject(link.pid); return; }
  if (link.tour) {
    const ok = await loadTour(link.tour, link.step, !link.path);
    if (!link.path || !ok) return;
  }
  if (link.pid !== S.pid) {
    await switchProject(link.pid, { restore: true, skipActive: true }); // keeps the saved tabs
    if (link.pid !== S.pid) return; // another switch won meanwhile
  }
  const first = link.ranges[0];
  const f = await openFile(link.path, { line: first ? first[0] : link.caret, col: 0, push: false, center: true }).catch(() => null);
  if (!f) return;
  setMarks(f, link.ranges.length && (link.ranges.length > 1 || link.ranges[0][0] !== link.ranges[0][1]) ? link.ranges : (first ? [first] : null));
  if (first) revealRange(f, first[0], first[1]);
  recordHistory(true);
}

// revealRange scrolls so the whole range is visible (centered), or its start near the top if it is too tall.
function revealRange(f, a, b) {
  mdReveal(f.path);
  const ed = CB.groups.editorFor(f.path);
  if (ed) CB.editor.revealLines(ed, a, b);
}

// setMarks highlights line ranges of a file (0-based, inclusive) in every editor showing it; null
// clears them.
function setMarks(f, ranges) {
  CB.decor.marks(f, ranges && ranges.length ? ranges : null);
  updateLinkButton();
}

async function copyLink() {
  const ed = activeEditor(), f = activeFile();
  if (!f) return;
  const c = caret(), ranges = apputil.linkRanges(ed.getSelection(), f.marks, c ? c.line : 0);
  if (!f.marks || formatRanges(ranges) !== formatRanges(f.marks)) setMarks(f, ranges);
  recordHistory(true);
  const url = location.origin + location.pathname + stateHash(currentState());
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch {
    // Clipboard API needs a secure context; plain http on an IP falls back to execCommand.
    const ta = document.createElement('textarea');
    ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    ed.focus();
  }
  toast(ok ? `Copied link to ${basename(f.path)}:${formatRanges(ranges)}` : url, ok ? 2600 : 8000);
}

function updateLinkButton() {
  const f = activeFile();
  const b = $('#sbLink');
  if (!b) return;
  b.disabled = !f; // off, in its place, with no file open (w127b)
  b.title = !f ? 'Open a file to copy a link to its lines' : wbutil.keyTip(f.marks ? `Copy link to lines ${formatRanges(f.marks)} (Alt+Shift+C)` : 'Copy link to this line or selection (Alt+Shift+C)');
}

function recordHistory(replace) {
  const st = currentState();
  if (!st) return;
  if (replace) history.replaceState(st, '', stateHash(st));
  else history.pushState(st, '', stateHash(st));
}
function scheduleHistoryUpdate() { clearTimeout(histTimer); histTimer = setTimeout(() => recordHistory(true), 400); }

// A link pasted into the address bar of an open tab only changes the hash.
window.addEventListener('hashchange', () => {
  if (history.state && history.state.path) return; // our own history entry, handled by popstate
  openDeepLink(resolveLink(new URLSearchParams(location.hash.slice(1))));
});

// Back and Forward show the place again in the group it was in (another one if that is gone), a
// review tab's place in a review tab.
window.addEventListener('popstate', async e => {
  const st = e.state;
  if (!st || !st.path) return;
  if (st.pid !== S.pid) {
    await switchProject(st.pid, { restore: true, skipActive: true });
    if (st.pid !== S.pid) return;
  }
  clearTimeout(histTimer);
  const review = st.kind === 'review', line = st.line != null ? st.line : undefined;
  const f = await CB.groups.open(st.path, review ? { kind: 'review', preview: true, line, col: st.col } : { line, col: st.col, center: true, group: st.g }).catch(() => null);
  if (f && !review) setMarks(f, st.marks || null);
  if (S.tour && st.tour === S.tour.raw && st.step != null) { S.tour.step = st.step; renderTour(); }
  const ed = review ? null : CB.groups.editorFor(st.path);
  if (ed && st.top != null) ed.setScrollTop(st.top);
  const v = mdShown();
  if (v && st.ptop != null) v.pv.scrollTop = st.ptop;
});

// ---------------------------------------------------------------- usages and other locations

let bItems = [], bSel = -1, bSeq = 0, bSnippets = null; // bSnippets: the code of the list, for colouring it again

// showLocations lists locations (usages, declarations) in the bottom panel's Usages tab, by file. A
// file with unsaved edits shows the editor's lines, which the locations describe; the code is
// coloured once Monaco has.
function showLocations(title, locs) {
  const groups = new Map();
  for (const l of locs) { if (!groups.has(l.path)) groups.set(l.path, []); groups.get(l.path).push(l); }
  const rows = [], snippets = [];
  bItems = [];
  const limit = 3000;
  for (const [path, ls] of groups) {
    const rel = ls[0].rel || path;
    rows.push(`<div class="urow file">${fileIcon(basename(path))}<span>${esc(basename(path))}</span><span class="fp">${esc(dirname(rel))}</span><span class="cnt">${ls.length} usage${ls.length > 1 ? 's' : ''}</span></div>`);
    const f = CB.files.peek(path), model = f && f.dirty() ? f.model : null;
    for (const l of ls) {
      if (bItems.length >= limit) break;
      const t = model && l.line < model.getLineCount() ? model.getLineContent(l.line + 1) : l.text || '';
      const lead = t.length - t.trimStart().length;
      const s = Math.max(0, l.char - lead), e = Math.max(s, (l.endChar || l.char) - lead);
      const tt = t.slice(lead).slice(0, Math.max(300, e));
      rows.push(`<div class="urow item" data-i="${bItems.length}"><span class="ln">${l.line + 1}</span><span class="usnip">${esc(tt.slice(0, s))}<mark>${esc(tt.slice(s, e))}</mark>${esc(tt.slice(e))}</span></div>`);
      snippets.push({ path, text: tt, s, e });
      bItems.push(l);
    }
  }
  const count = `${locs.length} result${locs.length > 1 ? 's' : ''} in ${groups.size} file${groups.size > 1 ? 's' : ''}`;
  openBottom(title, rows.join(''), count);
  bSel = -1;
  selectUsage(0, false);
  $('#bList').focus();
  colorUsages(snippets);
}

// colorUsages colours the code of the usages list, a file at a time, unless another list replaced it.
function colorUsages(snippets) {
  bSnippets = snippets;
  const seq = ++bSeq, els = [...$('#bList').querySelectorAll('.urow.item .usnip')], byPath = new Map();
  snippets.forEach((sn, i) => { if (!byPath.has(sn.path)) byPath.set(sn.path, []); byPath.get(sn.path).push({ ...sn, el: els[i] }); });
  for (const [path, list] of byPath) {
    CB.colorizeLines(list.map(sn => sn.text).join('\n'), path).then(lines => {
      if (seq !== bSeq) return;
      list.forEach((sn, j) => {
        const html = lines[j] != null ? apputil.codeHTML(lines[j], sn.text) : null;
        if (html != null && sn.el) sn.el.innerHTML = apputil.markHTML(html, sn.s, sn.e);
      });
    }).catch(() => {});
  }
}

// The Find group (#bottom) has a tab per .btab[data-t]: Usages, and Find, Annotate and History
// (findinfiles.js, gitpanel.js). It lives in the left slot, in place of the sidebar's Project and
// Changes views, its ids and hooks (CB.bottomTabs, S.bottomTab) as they were. Elements with
// data-pane show only while their tab is the active one. Whether the place left it showing Find
// comes back with the place (restoreBottom).
const usagesHead = { title: '', count: '' };
let bottomPrev = null; // the tab shown before the current one, for dismissUsages
let bottomWant = { bot: false, botTab: null };
const findShown = () => !$('#bottom').classList.contains('hidden');

// restoreBottom shows Find again if the place left it showing: its last query searched again. The
// other tabs' contents came from a search or a selection the page no longer has.
function restoreBottom() {
  const last = store.get('find.last', null), history = store.get('find.history', []);
  if (!bottomWant.bot || !apputil.BOTTOM_KEPT.includes(bottomWant.botTab) || !S.pid || !CB.find) return;
  if (findShown() && S.bottomTab === bottomWant.botTab) return;
  const query = typeof last === 'string' ? last : Array.isArray(history) && typeof history[0] === 'string' ? history[0] : undefined;
  CB.find.open({ query, focus: false });
}

function openBottom(title, html, count) {
  usagesHead.title = title; usagesHead.count = count;
  $('#bList').innerHTML = html;
  $('#bTabUsages').classList.remove('hidden');
  showBottom('usages');
}

// setFind shows the Find group in the sidebar in place of its views, or takes it away.
function setFind(on) {
  $('#bottom').classList.toggle('hidden', !on);
  if (slotOf('find') !== 'left') { if (!quiet) followFind(on); return; }
  if (!on) return;
  if (drawer.on && !quiet && !framing) queueMicrotask(() => openDrawer());
  dropLeftDock();
  $('#sidebar').classList.remove('hidden');
  $('#splitSide').classList.remove('hidden');
  // f22plan/changes: Find takes the sidebar's place only from the views that are in it; a view docked
  // in another slot keeps showing there.
  for (const v of ['project', 'changes']) if (slotOf(v) === 'left') $(v === 'project' ? '#viewProject' : '#viewChanges').classList.add('hidden');
}

function showBottom(tab) {
  if (tab === 'tour') { showSlot('right', 'walkthrough'); return; }
  if (tab === 'terminal') { showSlot('bottom', 'terminal'); return; }
  const open = findShown();
  if (!open) bottomPrev = null;
  else if (S.bottomTab !== tab) { bottomHook(S.bottomTab, 'hide'); bottomPrev = S.bottomTab; }
  S.bottomTab = tab;
  bottomWant = { bot: true, botTab: tab };
  setFind(true);
  for (const b of document.querySelectorAll('#bottom .btab')) b.classList.toggle('active', b.dataset.t === tab);
  for (const el of document.querySelectorAll('#bottom [data-pane]')) el.classList.toggle('hidden', el.dataset.pane !== tab);
  if (tab === 'usages') { $('#bTitle').innerHTML = usagesHead.title; $('#bCount').textContent = usagesHead.count; }
  else { $('#bTitle').textContent = ''; $('#bCount').textContent = ''; }
  bottomHook(tab, 'show');
  renderSlots();
  emit('bottom', { tab });
  if (!open) emitPane(slotOf('find'), 'find', 'api');
}

// dismissUsages backs out of a usages search that showed nothing worth listing: back to the tab it
// replaced, else closed.
function dismissUsages() {
  if (S.bottomTab !== 'usages' || !findShown()) return;
  if (bottomPrev && bottomPrev !== 'usages') showBottom(bottomPrev); else closeBottom();
}

// closeBottom takes the Find group away: the sidebar's view comes back, or the sidebar hides with
// none. The view coming back is no ask for it (reshowing): a sidebar folded behind the right stays
// folded.
let reshowing = false;
function closeBottom() {
  bottomWant = { bot: false, botTab: S.bottomTab || null };
  if (!findShown()) return;
  bottomHook(S.bottomTab, 'hide');
  setFind(false);
  const home = slotOf('find') === 'left';
  if (home) leftMax = false;
  if (home && CB.views) {
    reshowing = true;
    try { CB.views.show(CB.views.current()); } finally { reshowing = false; }
  }
  renderSlots();
  emit('bottom', null);
  emitPane(slotOf('find'), home ? leftTab() : '', 'api');
}

// bottomHook runs a workbench script's show or hide hook for a tab (CB.bottomTabs); its errors stay
// out of app.js.
function bottomHook(tab, name) {
  const h = CB.bottomTabs[tab];
  if (!h || !h[name]) return;
  try { h[name](); } catch (err) { console.error(err); }
}
function selectUsage(i, open) {
  if (!bItems.length) return;
  bSel = Math.max(0, Math.min(bItems.length - 1, i));
  const list = $('#bList');
  list.querySelectorAll('.urow.sel').forEach(r => r.classList.remove('sel'));
  const row = list.querySelector(`.urow.item[data-i="${bSel}"]`);
  if (row) { row.classList.add('sel'); reveal(row, list); }
  if (open) { const l = bItems[bSel]; openFile(l.path, { line: l.line, col: l.char, center: true, target: l, focus: open === 'focus' }).catch(() => {}); }
}

function initBottom() {
  const list = $('#bList');
  list.addEventListener('click', e => { const r = e.target.closest('.urow.item'); if (r) selectUsage(+r.dataset.i, true); });
  list.addEventListener('dblclick', e => { const r = e.target.closest('.urow.item'); if (r) { selectUsage(+r.dataset.i, 'focus'); } });
  list.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); selectUsage(bSel + 1, true); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); selectUsage(bSel - 1, true); }
    else if (e.key === 'Enter') { e.preventDefault(); selectUsage(bSel, 'focus'); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeBottom(); focusEditor(); }
  });
  list.addEventListener('focus', () => { list.dataset.focus = '1'; });
  $('#bClose').addEventListener('click', () => { closeBottom(); focusEditor(); });
  $('#bottom .btabs').addEventListener('click', e => { const b = e.target.closest('.btab[data-t]'); if (b) showBottom(b.dataset.t); });
  initTour();
}

// ---------------------------------------------------------------- pane slots
// The panes sit in three slots around the editor: left (the sidebar's Project and Changes views and
// the Find group), right (#rpanel: the workspace's tools, each offered by its script) and bottom
// (#bpanel: the Agent and the Terminals, one at a time). Beside a top-tab view (the board place) only
// the bottom slot opens, under the view. Each place keeps its slots: the board, and each workspace,
// whose left slot comes back with it too; a workspace not seen yet starts from apputil.SLOTS.
// localStorage keeps them as rp.places (rp.v 3), so a reload or a crash finds each place as it was
// left. A terminal shown under the board stays in view when the board goes.
// The strips' buttons open the slots. CB.rp routes a tab to its slot; cb:rpanel {tab, via, slot}
// tells which tab a slot shows, null when one hides, and cb:pane {slot, id, via} the same for every
// slot; CB.rpTabs[tab] = {show(), hide(), offered()} hooks into a right or bottom tab.

const RP_PLACES = apputil.RP_PLACES;
const BOT_H = 280, BOT_MIN = 80;
const RP_KEPT = 60; // places rp.places keeps, those left last
const SLOT_IDS = ['left', 'right', 'bottom'];
// autoHid holds, by slot, the pane a pane's own hook hid (CB.rp.hide(tab, {auto: true}): Rounds once
// its workspace's review has nothing to show) rather than the user: the place keeps it as shown, the
// user's choice, so it shows again where the place offers it (w125b). Any show, a hide by the user
// and a place entered end it.
const autoHid = {};
const right = { place: 'editor', key: 'editor', tab: 'comments', shown: false, max: false };
const bot = { tab: 'terminal', shown: false, h: BOT_H, max: false };
// leftDock is a pane docked on the left that is not the sidebar's own (its views and the Find
// group keep their state where they always did: CB.views and #bottom)
const leftDock = { tab: '', shown: false };
// want is the width asked of each side slot (right: 0 until dragged, the default then); what shows
// is fitted to the window (layoutSizes)
const want = { left: apputil.SLOTS.left.w, right: 0 };
let leftMax = false;
let lastLeft = 'project'; // the left tab shown last, for the strip's fold button
const places = apputil.cleanPlaces(store.get('rp.places', {}), +store.get('rp.v', 1) >= 2 ? null : legacyFrame(), { docked: true });
narrowDefaultForgotten(places);
let framing = false; // applyNative is laying a place's left slot out: keepPlace waits for it to finish
let placed = false;  // initRight laid the first place out: before, what shows is no place's

// legacyFrame is the frame and width every place had before each kept its own (rp.v 1).
function legacyFrame() {
  const b = store.get('bottom', null), open = !!(b && typeof b === 'object' && b.open);
  return { side: store.get('leftTool', 'project'), sideW: +store.get('sideW', 0), bot: open, botTab: open ? b.tab : null, botH: +store.get('bottomH', 0), w: +store.get('rpW', 0) };
}

// narrowDefaultForgotten drops the 380 px every place stored while that was the right slot's fixed
// default, once: those places take the default of now (apputil.rightDefault).
function narrowDefaultForgotten(all) {
  if (store.get('rp.w380', false)) return;
  for (const st of Object.values(all)) if (st.right && st.right.w === 380) st.right.w = 0;
  store.set('rp.w380', true);
}

const walkShown = () => right.shown && right.tab === 'walkthrough';
const covering = () => !$('#dash').classList.contains('hidden') || !$('#tabview').classList.contains('hidden');
// rightPlace is where the slots are: under a top-tab view ('board'), else beside the editor.
const rightPlace = () => (covering() ? 'board' : 'editor');
const rightTabs = () => apputil.placeTabs(right.place, { ticket: rightTicket() !== '' });
const rightTools = () => (right.place === 'board' ? rightTabs() : apputil.placeTabs('editor', { ticket: !!rightTicket() }));
const setRightWidth = w => $('#rpanel').style.setProperty('--rp-w', w + 'px');
const rightWanted = () => want.right || apputil.rightDefault(innerWidth);
// gridRoom is the width the two side slots and the editor share with both strips in their columns:
// the window less the workspace bar and the strips. sideRoom is the same with the left strip stacked
// over the right one, as it is while the sidebar is a drawer (fitDrawer).
const gridRoom = () => innerWidth - $('#wsnav').offsetWidth - $('#toolstrip').offsetWidth - $('#rstrip').offsetWidth;
const sideRoom = () => gridRoom() + (drawer.on ? $('#toolstrip').offsetWidth : 0);
// mainRows is the height the editor and the bottom slot share.
const mainRows = () => $(drawer.on ? '#rstrip' : '#toolstrip').offsetHeight || $('#center').offsetHeight + ($('#bpanel').classList.contains('hidden') ? 0 : $('#bpanel').offsetHeight);
const botClamp = h => { const rows = mainRows(); return rows > 0 ? apputil.fitBottom(h, rows) : Math.round(Math.max(BOT_MIN, h)); };
// leftWanted is the width the left slot asks for: the one it was given, whatever pane it shows (Find
// cuts its lines around the match rather than widening the slot).
const leftWanted = () => (leftTab() && !drawer.on ? want.left : 0);
// kept is the side slot dragged or opened last: while the window is tight it keeps its width and
// the other one gives. It is the place's own (keepPlace, enterPlace): a workspace comes back with
// the side it kept, so its fold comes back as it was left (w125a).
let kept = '';
const SIDES = ['left', 'right'];
// The Agent at the bottom, under the editor beside the left slot, needs AGENT_ROOM px for its
// composer's foot on one line: where the left slot leaves it less, the Agent takes the room and the
// left slot folds (layoutSizes), as a right pane does in a window too narrow for both side slots,
// unless the left slot is kept (its strip button, or a place that left it kept: sideHeld).
const AGENT_ROOM = 368;
let sideHeld = false;
const fitted = (keep = kept) => apputil.fitWidths({ room: sideRoom(), left: leftWanted(), right: right.shown ? rightWanted() : 0, keep });

// The workspace Tree gives before the panes do: when a pane opening or the window narrowing would
// take the side slots more than a fifth of the width asked (apputil.squeezed), the Tree folds to
// its rail, and it comes back once there is room for it again. A Tree the user unfolds while it is
// tight stays (kept): their choice holds until they fold it, there is room again, or the window gets
// narrower than it was when they chose. The fold is transient: the Tree's stored state stays the
// user's, so a reload finds it as they left it and fits it again. The left slot asked for (leftAsked:
// its strip button, a pane opened in it) where its minimum has no room beside the Tree folds the Tree
// whatever was kept: the newest ask wins, and the slot is not pushed past the window.
const tree = { open: null, auto: false, kept: false, keptAt: 0, w: 0, rail: 0, busy: false };
function fitTree(leftAsked = false) {
  const nav = $('#wsnav'), api = CB.wsTree;
  if (tree.busy || !api || typeof api.toggle !== 'function' || nav.classList.contains('hidden') || nav.classList.contains('one')) return;
  if (!placed || right.place !== 'editor' || SLOT_IDS.some(slotMax) || nav.getAnimations().length) return;
  const open = !nav.classList.contains('folded'), ask = { left: leftWanted(), right: right.shown ? rightWanted() : 0 };
  const tight = open && (drawer.on || apputil.squeezed({ room: sideRoom(), ...ask }));
  if (tree.open === null) tree.open = open; // as the page found it: no choice made yet
  if (open !== tree.open) Object.assign(tree, { open, auto: false, kept: tight, keptAt: innerWidth }); // the user folded or unfolded it
  else if (open && (!tight || innerWidth < tree.keptAt)) tree.kept = false;
  // the left slot asked for with no room for its minimum beside the Tree: in the grid, or as the drawer
  // over the editor, which leaves the window's last DRAWER_GAP to show what it lies over (app.css)
  const crowded = leftAsked && open && (drawer.on ? drawer.open && sideRoom() - DRAWER_GAP < apputil.SIDE_MIN : leftWanted() > 0 && sideRoom() < apputil.SIDE_MIN);
  if (crowded) tree.kept = false;
  const fold = (tight && !tree.kept) || crowded;
  const unfold = !open && tree.auto && !apputil.leftDrawer(gridRoom() + nav.offsetWidth - tree.w) && !apputil.squeezed({ room: sideRoom() + nav.offsetWidth - tree.w, ...ask });
  if (!fold && !unfold) return;
  if (fold) tree.w = nav.offsetWidth;
  Object.assign(tree, { open: unfold, auto: fold });
  const focused = document.activeElement;
  tree.busy = true;
  try { api.toggle({ transient: true }); } finally { tree.busy = false; }
  if (focused && focused !== document.activeElement && typeof focused.focus === 'function') focused.focus({ preventScroll: true });
}

const folding = { left: 0, right: 0 }; // a side slot's fold under way: its timer (foldEase)
// foldEase eases out a side slot that is to be folded while the other side opens (app.css .pane-fold:
// the push's time and curve), so that the editor between them changes size in one move; it is folded
// (#app.fold-<slot>, and no-editor if the editor is left no room) once it has eased out. While it
// leaves what it holds is inert (leaving), the keyboard in it going to the pane that opens. False
// when there is nothing to ease: the slot not shown, the other side not opening, or reduced motion.
function foldEase(slot) {
  const host = sideOf(slot), other = sideOf(slot === 'left' ? 'right' : 'left'), M = window.CB && CB.motion;
  if (host.classList.contains('hidden') || !host.offsetWidth || !other.classList.contains('pane-in') || !M || M.reduced()) return false;
  if (host.contains(document.activeElement)) focusSlot(slot === 'left' ? 'right' : 'left');
  leaving(host, true);
  for (const el of [host, splitOf(slot)]) el.classList.add('pane-fold');
  folding[slot] = setTimeout(() => {
    folding[slot] = 0;
    leaving(host, false);
    for (const el of [host, splitOf(slot)]) el.classList.remove('pane-fold');
    $('#app').classList.add(`fold-${slot}`);
    layoutSizes();
  }, PANE_ANIM);
  return true;
}
// unfoldEase stops a slot's fold before it ended (the other side closed again, or the window grew),
// giving the width it had reached, from which it eases back (.pane-fit)
function unfoldEase(slot) {
  const host = sideOf(slot), at = host.offsetWidth;
  clearTimeout(folding[slot]);
  folding[slot] = 0;
  leaving(host, false);
  for (const el of [host, splitOf(slot)]) el.classList.remove('pane-fold');
  return at;
}
// unfoldIn grows a folded side slot back in from its strip while the other side closes (the push's
// .pane-in), as the room comes free, rather than showing it whole at once
function unfoldIn(slot) {
  const host = sideOf(slot), other = sideOf(slot === 'left' ? 'right' : 'left'), M = window.CB && CB.motion;
  if (host.classList.contains('hidden') || !other.classList.contains('pane-out') || !M || M.reduced()) return;
  host.classList.remove('pane-in');
  void host.offsetWidth;
  host.classList.add('pane-in');
  clearTimeout(host._pushed);
  host._pushed = setTimeout(() => host.classList.remove('pane-in'), PANE_ANIM);
}
// leaving makes what a slot holds inert while it eases out to its fold, and gives it back: its
// children, not the slot, whose inert the Grid saves and gives back as it opens and closes (overview.js
// setInert), and only those it made inert
function leaving(host, on) {
  if (on) {
    host._leaving = [...host.children].filter(c => !c.inert);
    for (const c of host._leaving) c.inert = true;
    return;
  }
  for (const c of host._leaving || []) c.inert = false;
  host._leaving = null;
}
function sideOf(slot) { return $(slot === 'left' ? '#sidebar' : '#rpanel'); }
function splitOf(slot) { return $(slot === 'left' ? '#splitSide' : '#splitRight'); }

// The sidebar as a drawer (w134f): in a window too narrow for it beside a usable editor
// (apputil.leftDrawer) it leaves the grid, and the left strip stacks over the right one (app.css
// #app.left-drawer), so the editor and the bottom slot have the window's width. The left slot keeps its
// state (the user's choice for wide windows): the drawer only shows it, over the editor, from an ask
// for a left pane (its strip button, panes.show, a view's key, the palette) until Esc, a press or the
// keyboard outside it, its strip button again, or an ask for another slot. It takes the keyboard as it
// opens and gives it back to what opened it as it closes. A wide window again puts the sidebar back in
// the grid as the user left it: what the drawer showed is the drawer's alone (w134g). The left slot as
// the wide window has it (closedLeft, and the view under Find: closedView) is what a place keeps while
// the drawer is open, and comes back as it closes, by any way but a switch to another place (which
// brings its own).
const drawer = { on: false, open: false, opener: null, closedLeft: '', closedView: '', key: '', esc: null }, DRAWER_GAP = 40;
// asWide records the left slot as it is now as the wide window's
const asWide = () => { drawer.closedLeft = leftTab(); drawer.closedView = viewNow() || ''; };
function fitDrawer() {
  const app = $('#app');
  if (app.classList.contains('tabview-on')) return; // the strips are not drawn: nothing to measure
  const on = !app.classList.contains('nav-one') && apputil.leftDrawer(gridRoom() + navGives());
  if (on !== drawer.on) {
    closeDrawer({ refocus: false, unmax: false });
    drawer.on = on;
    asWide();
    app.classList.toggle('left-drawer', on);
    drawerStrip();
  } else if (on && drawer.key !== right.key) {
    closeDrawer({ refocus: false });
    drawer.closedLeft = leftTab();
  }
  drawer.key = right.key;
  if (on) app.style.setProperty('--lstrip-h', $('#toolstrip').offsetHeight + 'px');
  else app.style.removeProperty('--lstrip-h');
  // the left slot maximized where the sidebar is a drawer is the drawer, open over the editor and the
  // right slot (app.css): never maximized out of sight
  if (on && slotMax('left') && !drawer.open) showDrawer();
}
// navGives is the width the workspace Tree gives as it folds to its rail where the window is tight
// (fitTree, which leaves it be while a slot is maximized): an unfolded Tree the user has not kept open,
// once its rail's width has been seen
function navGives() {
  const nav = $('#wsnav');
  if (nav.classList.contains('hidden') || nav.classList.contains('one') || !nav.offsetWidth) return 0;
  if (nav.classList.contains('folded')) { tree.rail = nav.offsetWidth; return 0; }
  return tree.rail && !tree.kept ? Math.max(0, nav.offsetWidth - tree.rail) : 0;
}
// pressedIn says whether a strip button's pane is drawn: a left one while the drawer is open
const pressedIn = (slot, id) => nowIn(slot) === id && !(slot === 'left' && drawer.on && !drawer.open);
function drawerStrip() {
  for (const b of document.querySelectorAll('#toolstrip .vs-btn')) {
    const id = stripPane(b);
    if (!id || slotOf(id) !== 'left') continue;
    const on = pressedIn('left', id);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
}
// drawerOut says whether a press or the keyboard landed outside the drawer: not in it, a menu or a
// dialog over it, or a left strip button (which opens and closes it itself)
const drawerOut = t => {
  if (!(t instanceof Element) || t.closest('#sidebar, #menu, #pop, .modal, #modalBack, [role="dialog"]')) return false;
  const b = t.closest('#toolstrip .vs-btn'), id = b && stripPane(b);
  return !(id && slotOf(id) === 'left');
};
function showDrawer(opener) {
  if (drawer.open) return;
  const side = $('#sidebar'), at = document.activeElement;
  drawer.open = true;
  drawer.esc = null;
  drawer.opener = opener || (at && at !== document.body && !side.contains(at) ? at : null);
  $('#app').classList.add('drawer-open');
  drawerStrip();
}
function openDrawer(opener) {
  if (!drawer.on || !leftTab()) return;
  showDrawer(opener);
  fitTree(true);
  const side = $('#sidebar');
  if (side.contains(document.activeElement)) return;
  const tree = $('#tree');
  (leftTab() === 'project' && tree.offsetParent !== null ? tree : side).focus({ preventScroll: true });
}
function closeDrawer({ refocus = true, unmax = true } = {}) {
  if (!drawer.open) return;
  const side = $('#sidebar'), at = document.activeElement, had = side.contains(at) || at === document.body;
  drawer.open = false;
  $('#app').classList.remove('drawer-open');
  if (unmax && leftMax) { leftMax = false; renderSlots(); }
  // (another place brings its own: the one the drawer opened in kept it, keepPlace)
  if (drawer.key === right.key) leftAsWide();
  asWide();
  drawerStrip();
  const back = drawer.opener;
  drawer.opener = null;
  if (!refocus || !had) return;
  if (back && back.isConnected && back.offsetParent !== null) back.focus({ preventScroll: true }); else focusMain();
}

// leftAsWide puts the left slot back as the wide window has it (asWide): hidden, or its view, Find
// over its view, or a pane docked there, quietly (no drawer opened by it, no keyboard taken)
function leftAsWide() {
  const tab = drawer.closedLeft, view = drawer.closedView;
  if (leftTab() === tab && (viewNow() || '') === view) return;
  if (!tab) { const last = lastLeft; hideSlot('left'); lastLeft = last; return; }
  if (CB.views && view && slotOf(view) === 'left' && viewNow() !== view) quietly(() => CB.views.show(view));
  applyNative({ left: { tab, shown: true, w: want.left, max: false }, right: { tab: right.tab, shown: right.shown }, bottom: { tab: bot.tab, shown: bot.shown } });
  renderSlots();
}

// layoutSizes gives the slots their sizes: the widths asked, fitted so that the editor keeps its
// minimum and nothing is pushed past the window (keep: the slot that gives last), and the bottom
// slot's height, which leaves the editor its rows. A side slot hidden keeps the width it showed, so
// that it closes from there (app.css .pane-out); while the other side opens or closes, the one that
// stays eases to its new width over the same time and curve (.pane-fit), so the editor between them
// changes size in one continuous move. A slot folded while the other side opens eases out with it
// (foldEase) and is folded once it has.
function layoutSizes(keep = '') {
  if (keep) kept = keep;
  fitDrawer();
  fitTree(keep === 'left');
  const maxB = bot.shown && bot.max, asked = { left: Math.max(apputil.SIDE_MIN, want.left), right: rightWanted() };
  // Behind a maximized slot the others keep the widths asked: they are fitted as it is restored; in a
  // window too narrow for both side slots' minimums side by side (a 412px window), where those would
  // push the strips out of it, they are fitted (folded) behind it too
  const maxed = SLOT_IDS.find(slotMax), room = sideRoom();
  const askedIn = (leftTab() ? asked.left : 0) + (right.shown ? asked.right : 0);
  const narrow = room < apputil.SIDE_MIN + apputil.RIGHT_MIN && askedIn > room;
  const w = maxed && !narrow ? asked : maxed ? fitted(maxed === 'bottom' ? kept : maxed) : fitted();
  // beside the drawer a right pane that would leave the editor under its narrow width takes the room
  if (drawer.on && w.right && room - w.right < apputil.NARROW_CENTER) w.right = Math.max(0, Math.floor(room));
  const agentTight = !maxed && !w.fold && w.left > 0 && !w.right && nowIn('bottom') === 'agent' && room - w.left < AGENT_ROOM;
  sideHeld = agentTight && kept === 'left';
  if (agentTight && !sideHeld) { w.left = 0; w.fold = 'left'; }
  // a window too narrow for both side slots' minimums side by side hides the one not kept, and one
  // whose side slots leave the editor no room hides the editor and the bottom slot under it (app.css)
  const side = $('#sidebar'), rp = $('#rpanel'), cut = {};
  for (const slot of ['left', 'right']) {
    if (w.fold !== slot && folding[slot]) cut[slot] = unfoldEase(slot);
    if (w.fold === slot && !folding[slot] && !$('#app').classList.contains(`fold-${slot}`) && (maxed || !foldEase(slot))) $('#app').classList.add(`fold-${slot}`);
    if (w.fold !== slot && $('#app').classList.contains(`fold-${slot}`)) {
      $('#app').classList.remove(`fold-${slot}`);
      if (!maxed) unfoldIn(slot);
    }
  }
  $('#app').classList.toggle('no-editor', !maxed && room - w.left - w.right < 1 && !folding.left && !folding.right);
  const was = { left: side.offsetWidth, right: rp.offsetWidth, ...cut };
  // a slot easing out to its fold keeps the width it showed, from which it eases
  if (!folding.left && (w.left || !side.classList.contains('hidden'))) side.style.width = (w.left || asked.left) + 'px';
  if (!folding.right && (w.right || !rp.classList.contains('hidden'))) setRightWidth(w.right || asked.right);
  $('#bpanel').style.height = maxB ? '' : botClamp(bot.h) + 'px';
  const pushing = el => el.classList.contains('pane-in') || el.classList.contains('pane-out');
  for (const [el, other, k] of [[side, rp, 'left'], [rp, side, 'right']]) {
    if (!was[k] || el.classList.contains('hidden') || pushing(el) || folding[k] || !pushing(other)) continue;
    const now = el.offsetWidth;
    if (Math.abs(now - was[k]) < 1) continue;
    el.classList.remove('pane-fit');
    el.style.setProperty('--fit-from', was[k] + 'px');
    void el.offsetWidth;
    el.classList.add('pane-fit');
    clearTimeout(el._fit);
    el._fit = setTimeout(() => el.classList.remove('pane-fit'), PANE_ANIM);
  }
}

// homeOf is the slot a pane lives in until the user docks it elsewhere, slotAt where a place's
// layout docks it (CB.dock), slotOf where it is docked now. kindOf tells the sidebar's own panes,
// which keep their state where they always did (a 'view' at home: CB.views; 'find': the Find group),
// from every other pane, which a slot shows by its body ([data-rp-pane]): Project or Changes docked
// away from the left is one of those, in its own wrapper (dock.js), apart from the other view.
const homeOf = tab => ((paneSpec(tab) || {}).slot || apputil.slotOf(tab));
const slotAt = (tab, place, key) => (CB.dock ? CB.dock.slotOf(tab, place, key) : homeOf(tab));
const slotOf = tab => slotAt(tab, right.place, right.key);
const SIDE_VIEWS = ['project', 'changes'];
const kindOf = tab => (tab === 'find' ? 'find' : SIDE_VIEWS.includes(tab) && slotOf(tab) === 'left' ? 'view' : 'pane');
const bodyOf = tab => tab;
const slotState = slot => (slot === 'left' ? leftDock : slot === 'bottom' ? bot : right);
const hostOf = slot => $(slot === 'left' ? '#sidebar' : slot === 'bottom' ? '#bpanel' : '#rpanel');
const viewNow = () => (CB.views ? CB.views.current() : store.get('leftTool', 'project'));
const paneIds = () => (CB.panes && typeof CB.panes.list === 'function' ? CB.panes.list() : [...apputil.LEFT_TABS, ...RP_PLACES.editor, ...apputil.BOTTOM_TABS]);
// leftTab is the left slot's pane shown: a pane docked there, 'find', a sidebar view, or '' with the
// slot hidden.
function leftTab() {
  if (leftDock.shown) return leftDock.tab;
  if (findShown() && slotOf('find') === 'left') return 'find';
  const v = viewNow();
  return v && slotOf(v) === 'left' ? v : '';
}
// nowIn is the pane a slot shows, '' for a hidden one.
const nowIn = slot => (slot === 'left' ? leftTab() : slot === 'bottom' ? (bot.shown ? bot.tab : '') : right.shown ? right.tab : '');
// availHere says whether the place offers a pane: a right tool beside the editor (the Ticket tab
// with a ticket), the sidebar's own beside the editor, the Agent and the Terminals everywhere.
const availHere = tab => { const home = homeOf(tab); return home === 'right' ? rightTabs().includes(tab) : home === 'bottom' || right.place === 'editor'; };
const offeredHere = tab => availHere(tab) && (homeOf(tab) === 'left' || rightOffered(tab)); // a bottom pane may come and go too (Beside)

// The engine changing the sidebar's view or the Find group itself is quiet: their events need no
// following (followView, followFind).
let quiet = false;
function quietly(fn) { const was = quiet; quiet = true; try { fn(); } finally { quiet = was; } }

function placeKey(place) {
  if (place === 'board') return 'board';
  const ws = CB.ws && CB.ws.active();
  return ws ? 'ws:' + (ws.stack ? ws.stack.parent : ws.path) : 'editor';
}

// applyNative lays out what a place's slots hold of the sidebar's own: the view and the Find group
// the slots docking them show (Find coming back once the project loaded: restoreBottom), a pane
// docked on the left, and the left slot's width.
function applyNative(st) {
  framing = true;
  try {
    want.left = st.left.w;
    const tabIn = slot => (st[slot].shown && slotOf(st[slot].tab) === slot ? st[slot].tab : '');
    const findSlot = slotOf('find'), lt = tabIn('left');
    const view = kindOf(lt) === 'view' ? lt : '', find = tabIn(findSlot) === 'find';
    Object.assign(leftDock, { tab: lt && kindOf(lt) === 'pane' ? lt : '', shown: !!lt && kindOf(lt) === 'pane' });
    quietly(() => {
      if (!find && findShown()) closeBottom();
      // Find shows over the sidebar's view, which stays
      const under = find && findSlot === 'left' && SIDE_VIEWS.some(v => slotOf(v) === 'left');
      if (CB.views && CB.views.current() !== view && !under) CB.views.show(view);
      bottomWant = { bot: find, botTab: find ? 'find' : null };
      leftMax = !!st.left.max && !!lt;
      if (find) restoreBottom();
    });
  } finally {
    framing = false;
  }
}

// foldKept is the side slot kept while the other is folded (or folding) in a narrow window, or the
// left slot kept over the Agent below (sideHeld), '' with no fold: a place left folded comes back
// folded the same way; one left with both drawn has no side of its own, its right pane or the Agent
// taking the room as it comes (enterPlace).
const foldKept = () => {
  const folded = slot => !!folding[slot] || $('#app').classList.contains(`fold-${slot}`);
  return folded('right') ? 'left' : folded('left') ? 'right' : sideHeld ? 'left' : '';
};

// keepPlace records the slots as their place has them now, and keeps the places in localStorage.
function keepPlace() {
  if (framing || !placed) return;
  const lt = drawer.open ? drawer.closedLeft : leftTab();
  if (lt) lastLeft = lt;
  places[right.key] = {
    left: { tab: lt || lastLeft, shown: !!lt, w: want.left, max: leftMax && !!lt },
    right: { tab: right.tab, shown: right.shown || autoHid.right === right.tab, w: want.right, max: right.max },
    bottom: { tab: bot.tab, shown: bot.shown || autoHid.bottom === bot.tab, h: bot.h, max: bot.max },
    ...(foldKept() ? { kept: foldKept() } : {}),
    at: Date.now(),
  };
  for (const k of Object.keys(places).sort((a, b) => places[b].at - places[a].at).slice(RP_KEPT)) delete places[k];
  store.set('rp.places', places);
}

const placeState = key => apputil.placeState(places, key);

// TASK_LAYOUT is how a task space (CB.ws.isTask) and an ask space (CB.ws.isAsk) show the first time:
// the Agent at the bottom, maximized. After that the place keeps its slots as every workspace does.
const TASK_LAYOUT = { bottom: { tab: 'agent', shown: true, max: true } };

function entryOf(key) {
  const path = key.startsWith('ws:') ? key.slice(3) : '';
  // a review space opens on its stage's layout (reviewflow.js), never on an empty Agent chat
  const review = !!path && !!CB.reviewFlow && typeof CB.reviewFlow.isSpace === 'function' && CB.reviewFlow.isSpace(path);
  const agentFirst = !!path && !review && !places[key] && !!CB.ws && [CB.ws.isTask, CB.ws.isAsk].some(is => typeof is === 'function' && is(path));
  const st = placeState(key);
  return agentFirst ? { ...st, bottom: { ...st.bottom, ...TASK_LAYOUT.bottom } } : st;
}

function rightOffered(tab) {
  const h = CB.rpTabs[tab];
  if (!h || typeof h.offered !== 'function') return true;
  try { return !!h.offered(); } catch (err) { console.error(err); return false; }
}

const paneSpec = id => (CB.panes && typeof CB.panes.get === 'function' ? CB.panes.get(id) : null);
const paneTitle = id => (paneSpec(id) || {}).title || id;

// headTabs is a pane head's tabs: the panes of the shown one's group docked in the slot (the bottom
// slot lists every pane docked there: Agent | Terminals), else its title alone. Each can be dragged
// to another slot (dock.js).
function headTabs(slot, tab) {
  const spec = paneSpec(tab), group = spec && spec.group, here = id => slotOf(id) === slot && offeredHere(id);
  let ids = slot === 'bottom' ? paneIds().filter(here) : group ? paneIds().filter(id => (paneSpec(id) || {}).group === group && here(id)) : [];
  if (!ids.includes(tab)) ids = slot === 'bottom' ? [...ids, tab] : [tab];
  ids = dockutil.tabOrder(ids, slot, homeOf);
  if (CB.reorder) ids = CB.reorder.order('tabs.' + slot, ids);
  // a pane alone in its slot has a plain title, the bottom's too: a lone tab would read as a box (Z7-21)
  if (ids.length < 2) return `<span class="pane-title" role="heading" aria-level="2" data-tab="${esc(tab)}"${slot === 'bottom' ? ` data-bp="${esc(tab)}"` : ''}>${esc(paneTitle(tab))}</span>`;
  return ids.map(id => `<button role="tab" data-tab="${esc(id)}"${slot === 'bottom' ? ` data-bp="${esc(id)}"` : ''}${(id === 'terminal' || id === 'agent') && window.CB && CB.rail && CB.rail.outTip ? ` title="${esc(CB.rail.outTip())}"` : ''} aria-selected="${id === tab}">${esc(paneTitle(id))}</button>`).join('');
}

const HEAD_ACTS = { max: ['max', 'Maximize · double-click head'], restore: ['min', 'Restore · double-click head or Esc'], min: ['minus', 'Minimize'], menu: ['more', 'Pane actions: its own, move it, reset the layout'] };

// headsPut is the markup renderHeads last put in a head's tabs or button, and that markup as the
// page wrote it back: a head whose markup is the same, and that no one changed since, keeps its
// elements, so a switch that keeps the heads redraws none of them and forces no layout (perf r19)
const headsPut = new WeakMap();
const headSame = (el, s) => { const was = headsPut.get(el); return !!was && was.s === s && was.dom === el.innerHTML; };
const headPut = (el, s) => { el.innerHTML = s; headsPut.set(el, { s, dom: el.innerHTML }); };

// headKeys are the tabs a head's markup draws, by data-tab, in order
const headKeys = html => [...html.matchAll(/data-tab="([^"]*)"/g)].map(m => m[1]).join('\n');
// headsFor is the workspace the heads were last drawn for
let headsFor = null;

// renderHeads draws each slot's head. Its tabs move to their new places when one docks there,
// leaves or is reordered, the new one coming in (MO-chrome-11); the first drawing only draws. A
// workspace switch draws them at once, being another place and no change of this one, and so does
// a head whose tabs stay the same ones (the one selected changed): neither is measured (perf r23).
function renderHeads() {
  const lt = leftTab(), shown = { left: lt || (slotOf(lastLeft) === 'left' ? lastLeft : 'project'), right: right.tab, bottom: bot.tab };
  const ws = window.CB.ws && CB.ws.current ? CB.ws.current() || '' : '', switched = headsFor !== null && ws !== headsFor;
  headsFor = ws;
  for (const slot of SLOT_IDS) {
    const head = document.querySelector(`.pane-head[data-slot="${slot}"]`), max = slotMax(slot);
    const tabs = $('.pane-tabs', head), drawn = headTabs(slot, shown[slot]), put = () => headPut(tabs, drawn);
    if (!headSame(tabs, drawn)) {
      // a head of two panes or more is a tablist; one of a single pane is its title, a heading
      if (/role="tab"/.test(drawn)) tabs.setAttribute('role', 'tablist'); else tabs.removeAttribute('role');
      const M = window.CB.motion, was = [...tabs.children], moves = !switched && headKeys(drawn) !== was.map(t => esc(t.dataset.tab || '')).join('\n');
      if (M && moves) M.list(tabs, put, t => t.dataset.tab || '');
      else {
        put();
        // the same tabs drawn anew carry on what they had running (a tab still fading in)
        if (M && !switched) { const old = new Map(was.map(t => [t.dataset.tab, t])); for (const t of tabs.children) M.carry(old.get(t.dataset.tab), t); }
      }
    }
    // a head of tabs names the pane it shows in a heading of its own, beside the tablist (Z8-16): the
    // pane is a section a screen reader jumps to by heading, as a lone pane's title is
    const tabbed = tabs.getAttribute('role') === 'tablist';
    let h2 = $(':scope > h2.pane-h', head);
    if (!h2 && tabbed) { h2 = document.createElement('h2'); h2.className = 'sr-only pane-h'; head.insertBefore(h2, tabs); }
    if (h2) { const said = tabbed ? paneTitle(shown[slot]) : ''; if (h2.textContent !== said) h2.textContent = said; h2.hidden = !tabbed; }
    const b = $('[data-act="max"]', head), [name, tip] = HEAD_ACTS[max ? 'restore' : 'max'];
    if (b.title !== tip) b.title = tip;
    b.classList.toggle('pane-restore', max);
    if (window.CB.icon) { const icon = CB.icon(name, 16); if (!headSame(b, icon)) headPut(b, icon); }
  }
}

// The push: a slot opening grows from its strip and one closing shrinks into it (app.css .pane-in,
// .pane-out, 120 ms; none with reduced motion). A place coming back lays out at once.
const PANE_ANIM = 200; // ms: the class is dropped once the animation ended
const wasOpen = { left: null, right: null, bottom: null };
function pushed(slot, open) {
  const host = hostOf(slot), was = wasOpen[slot];
  wasOpen[slot] = open;
  if (was === null || was === open || placing || framing || !placed || covering() && slot !== 'bottom') return false;
  host.classList.remove('pane-in', 'pane-out');
  void host.offsetWidth;
  host.classList.add(open ? 'pane-in' : 'pane-out');
  clearTimeout(host._pushed);
  host._pushed = setTimeout(() => host.classList.remove('pane-in', 'pane-out'), PANE_ANIM);
  return open;
}

// renderSlots shows each slot as its state says: the panes, the strips' buttons, the heads, the
// sizes, and a maximized slot over the others (app.css #app.pane-max-<slot>).
// maxedShown is the maximized slot renderSlots drew last ('' for none): 'pane-max' tells of a change.
let maxedShown = '';
// swapped fades in the pane a shown slot swapped to (PRs for the Ticket, say: W58-10), over
// --motion-fast; a slot opening, closing or coming back with its place is the push's, not this.
const bodyWas = { left: '', right: '', bottom: '' };
function swapped(slot, id) {
  const host = hostOf(slot), now = host.classList.contains('hidden') ? '' : id, was = bodyWas[slot];
  bodyWas[slot] = now;
  if (!was || !now || was === now || !placed || placing || framing || !(window.CB && window.CB.motion)) return;
  const el = host.querySelector(`:scope > [data-rp-pane="${CSS.escape(now)}"]`);
  if (el) window.CB.motion.enter(el, { grow: false, dy: 0 });
}

// The left slot's own views (Files, Changes, Find) swap their bodies as the right and bottom slots'
// panes do (swapped): the one coming in enters over --motion-fast with no slide (Z8-06). They are
// shown and hidden from several places (CB.views, setFind), so their classes are watched.
const LEFT_VIEWS = ['#viewProject', '#viewChanges', '#bottom'];
let leftShown = '';
function leftSwapped() {
  const side = $('#sidebar'), now = side && !side.classList.contains('hidden') && !leftDock.shown ? LEFT_VIEWS.find(sel => { const el = $(sel); return !!el && el.parentElement === side && !el.classList.contains('hidden'); }) || '' : '';
  const was = leftShown;
  leftShown = now;
  if (!was || !now || was === now || !placed || placing || framing || !(window.CB && window.CB.motion)) return;
  window.CB.motion.enter($(now), { grow: false, dy: 0 });
}
{
  const seen = new MutationObserver(leftSwapped);
  for (const sel of ['#sidebar', ...LEFT_VIEWS]) { const el = document.querySelector(sel); if (el) seen.observe(el, { attributes: true, attributeFilter: ['class'] }); }
}

let stripsDrawn = false;
function renderSlots() {
  const tools = rightTools(), ticket = rightTicket(), app = $('#app');
  if (leftDock.shown && slotOf(leftDock.tab) !== 'left') leftDock.shown = false;
  let lt = leftTab();
  if (!lt) leftMax = false;
  // the slot hidden from the drawer closes it, the slot coming back as the wide window has it; hidden
  // with the drawer shut, it is the wide window's
  if (drawer.on && !lt && drawer.open) { closeDrawer(); lt = leftTab(); } else if (drawer.on && !lt) drawer.closedLeft = '';
  const maxR = right.shown && right.max, maxB = bot.shown && bot.max, maxL = !!lt && leftMax && right.place === 'editor';
  $('#sidebar').classList.toggle('hidden', !lt);
  $('#sidebar').classList.toggle('left-docked', leftDock.shown);
  $('#splitSide').classList.toggle('hidden', !lt);
  $('#rpanel').classList.toggle('hidden', !right.shown);
  $('#bpanel').classList.toggle('hidden', !bot.shown);
  $('#app').classList.toggle('b-shown', !!bot.shown); // the toast sits over it (app.css)
  $('#splitRight').classList.toggle('hidden', !right.shown || maxR);
  app.classList.toggle('pane-max-right', maxR);
  app.classList.toggle('pane-max-bottom', maxB);
  app.classList.toggle('pane-max-left', maxL);
  app.classList.toggle('rp-max', maxR || maxB);
  const body = { left: leftDock.shown ? bodyOf(leftDock.tab) : '', right: bodyOf(right.tab), bottom: bodyOf(bot.tab) };
  for (const slot of SLOT_IDS) {
    const skip = slot === 'right' ? ':not([data-override])' : '';
    for (const el of hostOf(slot).querySelectorAll(`:scope > [data-rp-pane]${skip}, :scope > .pane-head [data-rp-pane]`)) el.classList.toggle('hidden', el.dataset.rpPane !== body[slot]);
    swapped(slot, body[slot]);
  }
  const maxed = SLOT_IDS.find(slotMax) || '';
  if (maxed !== maxedShown) { maxedShown = maxed; queueMicrotask(() => emit('pane-max', { slot: maxed })); }
  for (const b of document.querySelectorAll('#rstrip .vs-btn, #toolstrip .vs-btn')) {
    const id = stripPane(b);
    if (!id) continue;
    // a tool a workspace starts to offer comes into its strip, its neighbours making room (MO-chrome-11)
    const off = b.classList.contains('hidden');
    if (b.dataset.rtool) stripTool(b, id, tools.includes(id), ticket);
    if (stripsDrawn && off && !b.classList.contains('hidden') && window.CB.motion) window.CB.motion.enter(b);
    const slot = slotOf(id), on = pressedIn(slot, id);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on)); // a toggle: its pane shows or not (Z8-15)
    b.classList.toggle('covered', on && !!maxed && maxed !== slot);
  }
  const tb = document.querySelector('.vstrip [data-rtool="ticket"]');
  if (tb) tb.dataset.tip = wbutil.keyTip(`Ticket${ticket ? ': ' + ticket : ''} (${TICKET_SHORTCUT})`);
  stripsDrawn = true;
  renderHeads();
  const opened = SLOT_IDS.filter(slot => pushed(slot, !!nowIn(slot)));
  // the sidebar fitted narrower beside a pane pushed open eases there with the push, as it eased
  // wider on the pane's – (minSlot, W65)
  const side = $('#sidebar'), sideWas = opened.length && !opened.includes('left') && lt && window.CB.motion ? side.getBoundingClientRect() : null;
  layoutSizes(opened.includes('right') ? 'right' : opened.includes('left') ? 'left' : '');
  if (sideWas && sideWas.width) window.CB.motion.resize(side, null, { from: { w: sideWas.width, h: sideWas.height } });
  keepPlace();
}
const renderRight = renderSlots;

// STRIP_WHY says why a right tool that a workspace has nothing in yet is off: its strip button keeps
// its place, disabled, the reason under its name in the tooltip (w127b: never hidden by state). A tool
// the place does not have (the board's, the Ticket of a workspace with no ticket), and Plan, QA and
// Stacks beside a workspace that is no ticket's, which they never apply to, stay out.
const STRIP_WHY = { prs: 'No pull requests in this workspace', plan: 'No plan for this ticket yet', artifacts: 'No QA captures or report yet', rounds: 'No review rounds yet', stacks: 'No stack for this ticket' };
const TICKET_TOOLS = ['plan', 'artifacts', 'stacks'];
function stripTool(b, id, placed, ticket) {
  const on = placed && rightOffered(id), ws = !!(CB.ws && CB.ws.active());
  const why = !on && placed && ws && STRIP_WHY[id] && (!TICKET_TOOLS.includes(id) || !!ticket) ? STRIP_WHY[id] : '';
  b.classList.toggle('hidden', !on && !why);
  if (b.disabled !== !!why) b.disabled = !!why;
  // the tool's own tip (its name, what it holds, which a tool may write again) and the reason under it
  const was = b.dataset.why ? `\n${b.dataset.why}` : '', tip = b.dataset.tip || '';
  const own = was && tip.endsWith(was) ? tip.slice(0, -was.length) : tip, next = own && why ? `${own}\n${why}` : own;
  if (why) { if (b.dataset.why !== why) b.dataset.why = why; } else if (b.dataset.why) delete b.dataset.why;
  if (next && next !== tip) b.dataset.tip = next;
}
const stripPane = b => b.dataset.rtool || b.dataset.view || b.dataset.lpane || b.dataset.bpane || '';

// shownTabs is the pane each slot shows by its body, null for none: a pane docked on the left, and
// what the right and the bottom slots show.
const shownTabs = () => ({ left: leftDock.shown ? leftDock.tab : null, right: right.shown ? right.tab : null, bottom: bot.shown ? bot.tab : null });

function emitPane(slot, id, via) { emit('pane', { slot, id: id || '', via: via || 'api' }); }

// told tells what changed in the slots between was and now.
function told(was, now, via = 'api') {
  for (const slot of SLOT_IDS) {
    if (was[slot] === now[slot]) continue;
    emit('rpanel', now[slot] ? { tab: now[slot], via, slot } : null);
    emitPane(slot, now[slot], via);
  }
}

// dockedEntry is what the slots show as a place comes, given how it left them (st): a slot whose
// pane the place does not offer, or which the layout docks elsewhere now, stays hidden on the first
// pane it does hold; the board shows no right slot.
function dockedEntry(st) {
  const out = {};
  for (const slot of SLOT_IDS) {
    const s = st[slot], ok = id => slotOf(id) === slot && availHere(id);
    out[slot] = ok(s.tab) ? { ...s } : { ...s, tab: paneIds().find(ok) || s.tab, shown: false, max: false };
  }
  return out;
}

// enterPlace gives the slots the state the place named key left them in (entryOf), each pane where
// the place's layout docks it; beside the editor its left slot comes back with it. The caller ran
// the leaving tabs' hide hooks. It answers the tabs shown now.
function enterPlace(key, next) {
  right.key = key;
  for (const slot of SLOT_IDS) delete autoHid[slot];
  kept = SIDES.includes(next.kept) ? next.kept : ''; // the side a place left folded kept folds the other again; none (left unfolded), the right takes the room
  if (CB.dock) CB.dock.apply(right.place, key);
  const st = dockedEntry(next);
  Object.assign(right, { tab: st.right.tab, shown: st.right.shown, max: st.right.shown && st.right.max });
  Object.assign(bot, { tab: st.bottom.tab, shown: st.bottom.shown, h: st.bottom.h, max: st.bottom.shown && st.bottom.max && !right.max });
  want.right = st.right.w > 0 ? st.right.w : 0;
  if (right.place === 'editor') applyNative(st); else leftDock.shown = false;
  renderSlots();
  const now = shownTabs();
  for (const t of Object.values(now)) if (t) rightHook(t, 'show');
  return now;
}

// followPlace moves the slots to where they are now, once a top-tab view showed or hid: the tabs
// shown leave, and how the place left the slots comes back, a terminal under the board staying in
// view beside the editor (in the slot that docks it there).
let placing = false;
function followPlace() {
  const place = rightPlace();
  if (placing || place === right.place) return;
  placing = true;
  const was = shownTabs();
  let now = was;
  try {
    for (const t of Object.values(was)) if (t) rightHook(t, 'hide');
    keepPlace();
    const key = placeKey(place);
    let next = entryOf(key);
    if (place === 'editor' && was.bottom === 'terminal') {
      const slot = slotAt('terminal', place, key);
      next = { ...next, [slot]: { ...next[slot], tab: 'terminal', shown: true, max: false } };
      const board = placeState('board');
      places.board = { ...board, bottom: { ...board.bottom, tab: 'agent', shown: false } };
    }
    right.place = place;
    now = enterPlace(key, next);
  } finally {
    placing = false;
  }
  told(was, now);
}

function followWorkspace() {
  followPlace();
  const key = placeKey(right.place);
  if (right.place !== 'editor' || key === right.key) return;
  const was = shownTabs();
  placing = true;
  let now = was;
  try {
    for (const t of Object.values(was)) if (t) rightHook(t, 'hide');
    keepPlace();
    now = enterPlace(key, entryOf(key));
  } finally {
    placing = false;
  }
  told(was, now);
}

function rightHook(tab, name) {
  const h = CB.rpTabs[tab];
  if (!h || !h[name]) return;
  try { h[name](); } catch (err) { console.error(err); }
}

// unmaxOthers restores a slot maximized over the one about to show.
function unmaxOthers(slot) {
  if (slot !== 'left') leftMax = false;
  if (slot !== 'right') right.max = false;
  if (slot !== 'bottom') bot.max = false;
}

// paneLeave takes the pane a slot shows out of use, before another takes the slot or it hides.
function paneLeave(tab) {
  const kind = kindOf(tab);
  if (kind === 'view') quietly(() => { if (CB.views && CB.views.current() === tab) CB.views.show(''); });
  else if (kind === 'find') quietly(() => { if (findShown()) closeBottom(); });
  else rightHook(tab, 'hide');
}

// dropLeftDock hides a pane docked on the left as the sidebar's own view or the Find group shows.
function dropLeftDock() {
  if (!leftDock.shown) return;
  rightHook(leftDock.tab, 'hide');
  leftDock.shown = false;
}

// clearLeft makes room on the left for a pane docked there: the one shown leaves, or the sidebar's
// own view and the Find group do.
function clearLeft() {
  if (leftDock.shown) { rightHook(leftDock.tab, 'hide'); return; }
  quietly(() => {
    if (findShown() && slotOf('find') === 'left') closeBottom();
    const v = viewNow();
    if (CB.views && v && slotOf(v) === 'left') CB.views.show('');
  });
}

// followView keeps the left slot in step with the sidebar's view shown by its own script
// (changes.js): a pane docked on the left gives way to it. (A view docked away is shown by its slot:
// CB.views routes it there.)
function followView(v) {
  if (v && slotOf(v) === 'left') dropLeftDock();
}

// followFind does the same for the Find group docked away from the left.
function followFind(on) {
  const slot = slotOf('find'), st = slotState(slot);
  if (on && !(st.shown && st.tab === 'find')) {
    unmaxOthers(slot);
    if (st.shown) paneLeave(st.tab);
    Object.assign(st, { tab: 'find', shown: true });
  } else if (!on && st.shown && st.tab === 'find') Object.assign(st, { shown: false, max: false });
}

// takeRoom gives a side slot asked to show a pane the room, in a window too narrow for both side slots
// (layoutSizes folds the one not kept): the other side folds. A pane asked for is drawn, not left
// behind its slot's fold with the slot saying it shows (w124a: at 412 the right slot folded behind the
// left, its pane changed by panes.show or its strip button, kept #rpanel display: none). The Agent
// asked for at the bottom takes it from the left slot kept beside it, with no right pane shown.
function takeRoom(slot) {
  if (drawer.on) { if (slot === 'left') openDrawer(); else closeDrawer({ refocus: false }); return; }
  if (slot === 'bottom' && kept === 'left' && !right.shown && nowIn('bottom') === 'agent') {
    kept = '';
    layoutSizes();
  } else if (slot !== 'bottom' && $('#app').classList.contains(`fold-${slot}`)) layoutSizes(slot);
}

// showSlot shows a pane in the slot that docks it (asked names the slot the caller thought of: the
// pane's home), its side slot taking the room where both cannot show (takeRoom). Showing what shows
// already changes nothing and tells nothing; via says what asked (strip, tab, dock or api). A right
// tool asked for under the board shows once the editor is back.
function showSlot(asked, tab, via = 'api') {
  followPlace();
  const slot = slotOf(tab), kind = kindOf(tab);
  delete autoHid[slot];
  if (slot === 'left' && kind !== 'pane') {
    dropLeftDock();
    if (right.max || bot.max) { unmaxOthers('left'); renderSlots(); }
    if (kind === 'find') {
      if (!findShown()) showBottom('find');
      if (drawer.on) openDrawer();
      const q = via === 'api' ? null : $('.cb-find-q');
      if (q) { q.focus(); q.select(); }
      return;
    }
    if (CB.views && (findShown() || CB.views.current() !== tab)) CB.views.show(tab);
    takeRoom('left');
    return;
  }
  if (!availHere(tab)) {
    if (right.place === 'board' && RP_PLACES.editor.includes(tab)) {
      const key = placeKey('editor'), st = placeState(key), to = slotAt(tab, 'editor', key);
      places[key] = { ...st, [to]: { ...st[to], tab, shown: true }, at: Date.now() };
      keepPlace();
    }
    return;
  }
  const st = slotState(slot);
  // shown already, but folded in a narrow window: it takes the room, the other side folding (as its
  // strip button does)
  if (st.shown && st.tab === tab) { takeRoom(slot); return; }
  unmaxOthers(slot);
  if (slot === 'left') clearLeft();
  else if (st.shown) paneLeave(st.tab);
  Object.assign(st, { tab, shown: true });
  quietly(() => { if (kind === 'find' && !findShown()) showBottom('find'); });
  renderSlots();
  // a slot shown already, folded, changing its pane: renderSlots keeps the side it kept (nothing
  // opened), so the pane asked for takes the room here
  takeRoom(slot);
  if (kind === 'pane') rightHook(tab, 'show');
  if (kind === 'find' && via !== 'api') { const q = $('.cb-find-q'); if (q) { q.focus(); q.select(); } }
  emit('rpanel', { tab, via, slot });
  emitPane(slot, tab, via);
}

// hideSlot hides a slot, un-maximized for next time; a keyboard focus inside goes beside it.
function hideSlot(slot, { auto = false } = {}) {
  followPlace();
  if (!auto) delete autoHid[slot];
  if (slot === 'left' && !leftDock.shown) {
    const folded = leftTab();
    leftMax = false;
    if (findShown() && slotOf('find') === 'left') closeBottom();
    const v = viewNow();
    if (CB.views && v && slotOf(v) === 'left') CB.views.show('');
    if (folded) lastLeft = folded; // Find folded comes back as Find, not as the view under it
    return;
  }
  const st = slotState(slot), host = hostOf(slot);
  if (!st.shown) return;
  const had = host.contains(document.activeElement);
  paneLeave(st.tab);
  if (auto) autoHid[slot] = st.tab;
  st.shown = false;
  st.max = false;
  if (slot === 'left') leftMax = false;
  renderSlots();
  if (had) focusMain();
  emit('rpanel', null);
  emitPane(slot, '', 'api');
}

// toggleSlot is a strip button: it shows its pane, or hides it; while another slot is maximized
// over the pane, or the pane is folded in a window too narrow for both side slots (layoutSizes), it
// brings it back in view instead (nothing changes behind a maximized pane; the other side folds).
function toggleSlot(asked, tab, via = 'api') {
  followPlace();
  const slot = slotOf(tab), on = nowIn(slot) === tab;
  const covered = SLOT_IDS.some(x => x !== slot && slotMax(x));
  if (on && covered) { unmaxOthers(slot); renderSlots(); } else if (on && $('#app').classList.contains(`fold-${slot}`)) layoutSizes(slot); else if (on) hideSlot(slot); else showSlot(slot, tab, via);
}

// reopen shows a hidden slot again (dock.js, after a pane moved there): the pane it showed last, else
// the first one docked there.
function reopen(slot) {
  const last = slot === 'left' ? lastLeft : slotState(slot).tab, ok = id => slotOf(id) === slot && offeredHere(id);
  const tab = ok(last) ? last : paneIds().find(ok);
  if (tab) showSlot(slot, tab, 'strip');
}

// relayout follows a pane docked elsewhere (dock.js moved it): a slot left on a pane it no longer
// holds stays hidden on the first one it does.
function relayout() {
  for (const slot of SLOT_IDS) {
    const st = slotState(slot), ok = id => slotOf(id) === slot && availHere(id);
    if (slot === 'left') { if (st.shown && !ok(st.tab)) st.shown = false; continue; }
    if (!ok(st.tab)) Object.assign(st, { tab: paneIds().find(ok) || st.tab, shown: false, max: false });
  }
  if (!ok2(lastLeft)) lastLeft = paneIds().find(ok2) || 'project';
  renderSlots();
}
const ok2 = id => slotOf(id) === 'left';

const slotShown = slot => !!nowIn(slot);
const slotMax = slot => slotShown(slot) && (slot === 'left' ? leftMax : slot === 'bottom' ? bot.max : right.max);

// focusSlot gives the keyboard to the pane a slot shows: its terminal, else its body or the slot.
function focusSlot(slot) {
  const host = hostOf(slot), seen = el => el.offsetParent !== null;
  const term = [...host.querySelectorAll('.term-view:not(.hidden) .xterm-helper-textarea')].find(seen);
  const body = [...host.querySelectorAll(':scope > .rp-body, :scope > .sview, :scope > #bottom')].find(seen);
  const to = term || (body && body.hasAttribute('tabindex') ? body : host);
  to.focus({ preventScroll: true });
}

// setMax maximizes a shown slot over the region between the strips (one at a time), or restores it.
// The keyboard goes into the maximized pane, off the editor it covers, and back as it is restored.
let focusKept = null;
function setMax(slot, on = true) {
  followPlace();
  if (!slotShown(slot) || slotMax(slot) === !!on) return;
  const host = hostOf(slot), from = host.getBoundingClientRect(), M = window.CB && window.CB.motion;
  const under = () => [$('#center'), ...SLOT_IDS.filter(s => s !== slot && slotShown(s)).map(hostOf)].filter(Boolean);
  leftMax = slot === 'left' && !!on;
  right.max = slot === 'right' && !!on;
  bot.max = slot === 'bottom' && !!on;
  renderSlots();
  // W58-10: maximized, the pane grows out of its slot; restored, its box closes back onto its slot
  // (W63-7) and what it covered fades in again
  if (M) M.reveal(host, from);
  if (M && !on) for (const el of under()) M.enter(el, { grow: false, dy: 0 });
  const at = document.activeElement;
  if (on && !host.contains(at)) { focusKept = at; focusSlot(slot); }
  if (!on && focusKept) {
    const back = focusKept;
    focusKept = null;
    if ((host.contains(at) || at === document.body) && back.isConnected && back.offsetParent !== null) back.focus({ preventScroll: true });
  }
}
const toggleMax = (slot = 'right') => setMax(slot, !slotMax(slot));
const showRight = (tab = right.tab, via = 'api') => showSlot(slotOf(tab), tab, via);
const hideRight = () => hideSlot('right');
const toggleRight = (tab = right.tab, via = 'api') => toggleSlot(slotOf(tab), tab, via);

// escRestores is Esc in a maximized pane: it restores it, unless the pane takes Esc itself (a
// terminal, an input) or something lies over it.
function escRestores(e) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const slot = SLOT_IDS.find(slotMax), t = e.target;
  if (!slot || !(t instanceof Element) || document.querySelector('.modal, #menu:not(.hidden), #modalBack:not(.hidden)')) return;
  if (t.closest('[data-own-keys], input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor')) return;
  if (t !== document.body && !hostOf(slot).contains(t)) return;
  e.preventDefault();
  setMax(slot, false);
}

function focusMain() {
  if (covering()) {
    const v = !$('#tabview').classList.contains('hidden') ? $('#tabview') : $('#dash');
    v.focus({ preventScroll: true });
  } else focusEditor();
}

// revealEditor brings the editor out from under the dashboard and a maximized slot, for a
// walkthrough step to show in.
function revealEditor() {
  for (const slot of SLOT_IDS) if (slotMax(slot)) setMax(slot, false);
  if (!covering()) return;
  const ws = CB.ws && CB.ws.active();
  if (ws) CB.ws.open(ws.path, { activate: true }); else if (CB.dash) CB.dash.hide();
}

// syncWalk fills the Walkthrough pane (walkthrough.js draws it): the walkthrough loaded, else the saved ones.
function syncWalk() {
  if (CB.walk && CB.walk.draw) CB.walk.draw(true);
  tourButton();
}

// The Ticket tab shows the ticket of the workspace shown (rightTicket), its details docked from the
// board's drawer (CB.dash.mountDetails), so that they stay open beside the code. The right strip has
// its button, titled with the key and TICKET_SHORTCUT, while the workspace has one, and the tab
// follows the ticket as the board, the workspace or the ask spaces change (syncTicket).
const TICKET_SHORTCUT = 'Alt+2';
// (paneutil loads after app.js: the skeleton is asked for when it shows)
const ticketWait = () => `<div class="dd-loading">${paneutil.skeleton(4, { late: true })}</div>`;

// rightTicket is the ticket of the workspace shown (dashutil.workspaceTicket), '' for none, null
// until the board's first poll tells, and for a workspace the board gives none, until the ask
// spaces are known too (CB.ws.askKnown): it may be a PR space, which has its PR's ticket. A stack
// group shown has its ticket's space's.
function rightTicket() {
  const ws = CB.ws && CB.ws.active(), data = CB.dash && CB.dash.data();
  if (!ws) return '';
  if (!data) return null;
  const path = ws.stack ? ws.stack.parent : ws.path;
  const ask = typeof CB.ws.askSpace === 'function' ? CB.ws.askSpace(path) : null, key = dashutil.workspaceTicket(data, path, ask);
  const unsure = !key && !ask && typeof CB.ws.askKnown === 'function' && !CB.ws.askKnown();
  return unsure ? null : key;
}

// showTicket fills the Ticket tab with the details of the workspace's ticket, or says it waits for
// the board and the ask spaces to tell which that is.
function showTicket() {
  const pane = $('#rpTicket'), key = rightTicket();
  if (key && CB.dash) CB.dash.mountDetails(pane, key);
  else pane.innerHTML = ticketWait();
}

// syncTicket follows the ticket of the workspace shown once the board, the workspace or the ask
// spaces changed: the strip's Ticket button and its title, and the Ticket tab, which shows the new
// ticket's details, or hides when the workspace turns out to have none.
let ticketFollowed; // the ticket syncTicket followed last
function syncTicket() {
  followPlace();
  const key = rightTicket();
  if (key === ticketFollowed) return;
  ticketFollowed = key;
  const shown = right.place === 'editor' && right.shown && right.tab === apputil.TICKET_TAB;
  if (shown && key === '') { hideRight(); return; }
  if (shown) showTicket();
  renderRight();
}

// toggleTicket shows or hides the Ticket tab from the keyboard (TICKET_SHORTCUT), as Alt+F12 does
// the terminal: one shown takes the keyboard first.
function toggleTicket() {
  followPlace();
  const pane = $('#rpTicket'), shown = () => right.shown && right.tab === apputil.TICKET_TAB;
  if (shown() && !pane.contains(document.activeElement)) { pane.focus({ preventScroll: true }); return; }
  toggleRight(apputil.TICKET_TAB);
  if (shown()) pane.focus({ preventScroll: true });
}

// syncDash follows a top-tab view showing, whoever showed it. A change dashboard.js did not tell
// with cb:dash {visible}, which it does as it shows or from a mutation observer of its own, is told
// here once those had their turn.
let dashOn = false;
function syncDash(told) {
  const on = !$('#dash').classList.contains('hidden');
  $('#app').classList.toggle('dash-on', on);
  $('#app').classList.toggle('tabview-on', covering());
  followPlace();
  updateStatusBar();
  if (told) { dashOn = on; return; }
  queueMicrotask(() => { if (on !== dashOn) { dashOn = on; emit('dash', { visible: on }); } });
}

// stripClick runs both strips' buttons: a pane's button toggles it in the slot that docks it (the lit
// one hides its slot, any other shows it there; G-42: no fold buttons beside them). A sidebar view at
// home, with nothing over it, is left to changes.js, which toggles the views itself.
function stripClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.disabled) { e.stopPropagation(); return; } // an off tool's click, on its icon too, does nothing
  const id = stripPane(b);
  if (b.id === 'lsWorkspaces') { e.stopPropagation(); if (CB.overview && CB.overview.show) CB.overview.show(); return; }
  if (!id) return;
  // beside the drawer the left strip's button of the pane the left slot shows opens or closes the
  // drawer, the slot as it is; another of its panes opens in it (takeRoom)
  if (drawer.on && slotOf(id) === 'left') {
    if (nowIn('left') === id) { e.stopPropagation(); if (drawer.open) closeDrawer(); else openDrawer(b); return; }
    showDrawer(b); // drawn before the view asked for takes the keyboard (changes.js focuses it as it shows)
  }
  // a pane folded in a narrow window (layoutSizes) comes back in view, the other side folding
  if (slotOf(id) !== 'bottom' && $('#app').classList.contains(`fold-${slotOf(id)}`) && nowIn(slotOf(id)) === id) { e.stopPropagation(); layoutSizes(slotOf(id)); return; }
  const plain = !!b.dataset.view && slotOf(id) === 'left' && !findShown() && !leftDock.shown && !SLOT_IDS.some(slotMax);
  if (plain) return;
  e.stopPropagation();
  const slot = slotOf(id);
  toggleSlot(slot, id, 'strip');
  // a pane opened from the keyboard (a click with no pointer: Enter or Space) takes the keyboard, its
  // first control, once it is drawn: its body comes before the strip in the tab order (walkthrough #2)
  if (e.detail === 0 && shownTabs()[slot] === id) focusPane(slot, id, b);
}

// focusPane puts the keyboard on the first control shown in the body of pane id in slot once it is
// drawn (within a second), else on the body itself; unless the keyboard went somewhere other than the
// strip's button (from) or the page meanwhile.
function focusPane(slot, id, from, until = performance.now() + 1000) {
  setTimeout(() => {
    const a = document.activeElement;
    if ((a !== from && a !== document.body && a) || shownTabs()[slot] !== id) return;
    const host = hostOf(slot), body = host && host.querySelector(`:scope > [data-rp-pane="${CSS.escape(id)}"]`);
    if (!body || !body.getClientRects().length) { if (performance.now() < until) focusPane(slot, id, from, until); return; }
    const to = [...body.querySelectorAll('button:not([disabled]), [href], input:not([disabled]):not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])')]
      .find(el => el.getClientRects().length && !el.closest('[hidden], .hidden'));
    if (to) { to.focus(); return; }
    if (!body.hasAttribute('tabindex')) body.tabIndex = -1;
    body.focus();
  }, 16);
}

// minSlot is a pane head's –: the pane goes and what it gave room to opens into its place from where
// it was (CB.motion.reveal over --motion-size), as a maximize grows the pane (MO-panes-12). A pane
// beside it that the room lets take its own size again (the sidebar, fitted narrower beside the right
// pane at 1280 and 1440) eases to it on the same step (CB.motion.resize), so the editor's edge beside
// it travels with it rather than jumping (W65). Only the button eases; a pane hidden any other way,
// or a splitter dragged, moves at once.
function minSlot(slot) {
  const M = window.CB && window.CB.motion;
  const room = M ? [$('#center'), ...SLOT_IDS.filter(s => s !== slot && slotShown(s)).map(hostOf)].filter(Boolean) : [];
  const was = room.map(el => el.getBoundingClientRect());
  hideSlot(slot);
  const sized = room.map((el, i) => i > 0 && M.resize(el, null, { from: { w: was[i].width, h: was[i].height } }).length > 0);
  room.forEach((el, i) => { if (!sized[i]) M.reveal(el, was[i]); });
  if (slot === 'left') focusMain();
}

// headAct runs a pane head's maximize, minimize and menu buttons and its tabs.
// foldedActs are the head's controls folded into its menu while the head is too narrow for them
// (app.css, pane-head): Maximize or Restore, and Minimize, each a click on its own button.
const foldedActs = head => [...head.querySelectorAll('.pane-act:not([data-act="menu"])')].filter(b => !b.checkVisibility()).map(b => {
  const [icon, tip] = HEAD_ACTS[b.dataset.act === 'max' && b.classList.contains('pane-restore') ? 'restore' : b.dataset.act] || ['', b.title];
  return { icon, text: tip.split(' · ')[0], title: tip, action: () => b.click() };
});

function headAct(e) {
  const head = e.target.closest('.pane-head[data-slot]');
  if (!head) return;
  const slot = head.dataset.slot === 'right' && !right.shown && bot.shown ? 'bottom' : head.dataset.slot, act = e.target.closest('[data-act]'), tab = e.target.closest('.pane-tabs button[data-tab]');
  if (act && act.dataset.act === 'max') toggleMax(slot);
  else if (act && act.dataset.act === 'min') minSlot(slot);
  else if (act && act.dataset.act === 'menu') { e.stopPropagation(); if (CB.dock) CB.dock.menu(act, nowIn(slot), foldedActs(head)); }
  else if (tab) showSlot(slot, tab.dataset.tab, 'tab');
}

function headDouble(e) {
  const head = e.target.closest('.pane-head[data-slot]');
  if (head && !e.target.closest('button, input, .rp-sub')) toggleMax(head.dataset.slot);
}

// resetSizes gives every slot its default size back; slotSizes and setSlotSizes read and put back
// the sizes asked for (Reset pane sizes' Undo).
function resetSizes() {
  setSlotSizes({ left: apputil.SLOTS.left.w, right: 0, bottom: BOT_H });
}
const slotSizes = () => ({ left: want.left, right: want.right, bottom: bot.h });
function setSlotSizes(s) {
  want.left = s.left;
  want.right = s.right;
  bot.h = s.bottom;
  renderSlots();
}

// renderWorkspacesItem shows the left strip's "Workspaces N" while no rail or Tree lists them (the
// Tab groups and Mission Control modes): it opens the map.
function renderWorkspacesItem() {
  const b = $('#lsWorkspaces'), nav = CB.ws && CB.ws.nav ? CB.ws.nav() : 'tree';
  const n = CB.inventory ? CB.inventory.all().filter(i => !i.hidden).length : 0;
  b.classList.toggle('hidden', nav === 'tree' || nav === 'one');
  $('.vs-ws-n', b).textContent = n;
  b.setAttribute('aria-label', `Workspace map: ${n} workspaces`);
  b.title = wbutil.keyTip(nav === 'grid' ? 'Workspace map (Ctrl+Alt+W)' : 'Workspace map');
}

// sideShown shows the sidebar while the left slot has a pane, whichever it is.
function sideShown() {
  const on = !!leftTab();
  $('#sidebar').classList.toggle('hidden', !on);
  $('#splitSide').classList.toggle('hidden', !on);
}

function initRight() {
  const panel = $('#rpanel'), split = $('#splitRight'), side = $('#sidebar'), bp = $('#bpanel');
  for (const head of document.querySelectorAll('.pane-head[data-slot]')) {
    if (!$('[data-act="menu"]', head)) $('[data-act="max"]', head).insertAdjacentHTML('beforebegin', '<button class="pane-act" data-act="menu" aria-label="Pane menu" aria-haspopup="menu" aria-expanded="false"></button>');
    for (const b of head.querySelectorAll('.pane-act')) { b.classList.add('ib'); if (HEAD_ACTS[b.dataset.act] && b.dataset.act !== 'max') { b.title = HEAD_ACTS[b.dataset.act][1]; if (CB.icon) b.innerHTML = CB.icon(HEAD_ACTS[b.dataset.act][0], 16); } }
    head.addEventListener('click', headAct);
    head.addEventListener('dblclick', headDouble);
  }
  for (const b of document.querySelectorAll('.vstrip .vs-btn')) b.classList.add('ib');
  for (const host of [side, panel, bp]) if (!host.hasAttribute('tabindex')) host.tabIndex = -1;
  const st = placeState(right.key);
  if (CB.dock) CB.dock.apply(right.place, right.key);
  const first = dockedEntry(st);
  Object.assign(bot, { tab: first.bottom.tab, shown: first.bottom.shown, h: first.bottom.h, max: first.bottom.shown && first.bottom.max });
  Object.assign(right, { tab: first.right.tab });
  want.right = first.right.w > 0 ? first.right.w : 0;
  applyNative({ ...first, right: { ...first.right, shown: false } });
  placed = true;
  store.set('rp.places', places);
  store.set('rp.v', apputil.PLACES_V);
  drag(split, (dx, start) => { kept = 'right'; want.right = start - dx; want.right = fitted().right || want.right; renderSlots(); }, () => panel.offsetWidth, 'x');
  split.addEventListener('dblclick', () => { want.right = 0; renderSlots(); });
  drag($('#splitSide'), (dx, start) => { kept = 'left'; want.left = start + dx; want.left = fitted().left || want.left; renderSlots(); }, () => side.offsetWidth, 'x');
  $('#splitSide').addEventListener('dblclick', () => { want.left = apputil.SLOTS.left.w; renderSlots(); });
  drag($('#splitBot'), (dy, start) => { bot.h = botClamp(start - dy); bp.style.height = bot.h + 'px'; keepPlace(); }, () => bp.offsetHeight, 'y');
  $('#splitBot').addEventListener('dblclick', () => { bot.h = BOT_H; renderSlots(); });
  for (const s of document.querySelectorAll('#splitSide, #splitRight, #splitBot')) s.title = 'Drag to resize, double-click to reset';
  side.addEventListener('dblclick', e => {
    if (e.target.closest('#sidebar > .sview > .panel-head, #sidebar > #bottom > .bhead') && !e.target.closest('button, input, select, .rp-sub')) toggleMax('left');
  });
  $('#toolstrip').addEventListener('click', stripClick, true);
  $('#rstrip').addEventListener('click', stripClick, true);
  addEventListener('resize', () => layoutSizes());
  // the Tree's width changed (a drag, a fold, an unfold): the slots fit in the next frame, as laying
  // them out inside the observer's call can fold a slot and so change boxes it has already delivered
  // to other observers this frame (an observer loop)
  let navFrame = 0;
  new ResizeObserver(() => { if (!navFrame) navFrame = requestAnimationFrame(() => { navFrame = 0; layoutSizes(); }); }).observe($('#wsnav'));
  $('#wsnav').addEventListener('transitionend', e => { if (e.target === e.currentTarget) layoutSizes(); });
  // each view of the left slot is observed, not its head: the fit changes the head's height
  const sideHeadW = new WeakMap();
  const sideViews = new ResizeObserver(entries => { for (const { target } of entries) { const w = target.clientWidth; if (w !== sideHeadW.get(target)) { sideHeadW.set(target, w); fitSideHead(target); } } });
  for (const view of document.querySelectorAll('#sidebar > .sview')) sideViews.observe(view);
  addEventListener('keydown', escRestores);
  // Esc in the drawer closes it, once what has the keyboard had its own (a list, a menu, a maximized
  // slot: escRestores)
  const drawerEsc = e => drawer.open && e.key === 'Escape' && !e.isComposing && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey
    && !document.querySelector('.modal, #menu:not(.hidden), #modalBack:not(.hidden)');
  const fieldOf = t => (t instanceof Element && t.matches('input, textarea') && t.closest('#sidebar') ? t : null);
  addEventListener('keydown', e => {
    if (!drawerEsc(e) || fieldOf(e.target)) return;
    const t = e.target;
    if (t instanceof Element && t !== document.body && !t.closest('#sidebar, #toolstrip')) return;
    e.preventDefault();
    closeDrawer();
  });
  // from a field too (w134g: Find's, which its strip button gives the keyboard), before the field's own
  // Esc, which leaves the drawer open where it has no editor to go back to: a field with an Esc of its
  // own now (words to clear, its list open) has it first, and the next Esc, the field as it was, closes
  // the drawer
  addEventListener('keydown', e => {
    const field = drawerEsc(e) && fieldOf(e.target);
    if (!field) return;
    const own = field.value || field.getAttribute('aria-expanded') === 'true' ? `${field.value}|${field.getAttribute('aria-expanded')}` : '';
    if (own && !(drawer.esc && drawer.esc.el === field && drawer.esc.own === own)) { drawer.esc = { el: field, own }; return; }
    e.preventDefault();
    e.stopPropagation();
    closeDrawer();
  }, true);
  document.addEventListener('pointerdown', e => { if (drawer.open && drawerOut(e.target)) closeDrawer({ refocus: false }); }, true);
  document.addEventListener('focusin', e => { if (drawer.open && drawerOut(e.target)) closeDrawer({ refocus: false }); });
  const observe = el => new MutationObserver(() => syncDash(false)).observe(el, { attributes: true, attributeFilter: ['class'] });
  observe($('#dash'));
  observe($('#tabview'));
  CB.on('dash', () => syncDash(true));
  CB.on('project', () => { if (walkShown()) syncWalk(); });
  CB.on('workspace', () => { followWorkspace(); syncTicket(); });
  CB.on('sideview', d => {
    const v = (d && d.view) || '', here = !v || slotOf(v) === 'left';
    if (findShown() && slotOf('find') === 'left' && here && d && d.view !== 'find') {
      bottomHook(S.bottomTab, 'hide');
      bottomWant = { bot: false, botTab: S.bottomTab || null };
      setFind(false);
      emit('bottom', null);
    }
    if (!quiet) followView(v);
    renderSlots();
    queueMicrotask(sideShown); // changes.js shows or hides the sidebar after telling: the slot says
    // a view asked for in a sidebar folded behind the right takes the room once changes.js has shown
    // it, the view it shows already too (takeRoom; w124a, w125a: the palette's Show Changes, Alt+0, a
    // job's or a notice's Open, as the strip's button); a place's layout coming back (quiet, framing)
    // and Find closing over the view (reshowing) are no asks
    if (v && here && !quiet && !framing && !reshowing) queueMicrotask(() => takeRoom('left'));
    if (!framing) emitPane(here ? 'left' : slotOf(v || 'project'), here ? leftTab() : v, 'api');
  });
  CB.on('project-loaded', restoreBottom);
  for (const name of ['dashboard', 'askspaces']) CB.on(name, syncTicket);
  for (const name of ['ws-nav', 'inventory']) CB.on(name, renderWorkspacesItem);
  CB.on('workspace-closed', d => {
    if (d && right.key === 'ws:' + d.path) right.key = placeKey(right.place);
  });
  syncDash();
  renderSlots();
}

CB.rpTabs.walkthrough = { show: syncWalk };
CB.rpTabs.ticket = { show: showTicket, hide: () => { if (CB.dash) CB.dash.unmountDetails($('#rpTicket')); } };
CB.chords.push({
  match: e => e.code === 'Digit2' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') && rightPlace() === 'editor' && !!rightTicket(),
  run: toggleTicket,
});
CB.help.push(['Double-click a pane header', 'Maximize / restore the pane (double-click the right pane\'s edge: reset its width)'],
  [TICKET_SHORTCUT, 'Show / hide the Ticket tab, the details of the workspace\'s ticket (focuses a shown one first)']);

// askedSlot is the slot a CB.rp question is about. Before the other slots, every tool lived in the
// one right panel: the Terminals' and the Agent's own scripts still ask CB.rp about their pane,
// wherever it is docked, the others about the right slot.
const OWN_CALLERS = [[/\/terminal\.js/, 'terminal'], [/\/(agent|agentfeed)\.js/, 'agent']];
function askedSlot() {
  const caller = callerFile();
  const own = OWN_CALLERS.find(([re]) => re.test(caller));
  return own ? slotOf(own[1]) : 'right';
}
// callerFile is the file of the nearest script outside app.js on the stack. It reads V8's call sites
// (Error.prepareStackTrace) for their file names alone: the stack as text formats every frame, which
// cost a switch 13 to 90 ms over the many CB.rp questions asked in it.
const isCaller = f => /\.js\b/.test(f) && !/\/app\.js\b/.test(f);
function callerFile() {
  const was = Error.prepareStackTrace;
  let sites = null;
  try {
    Error.prepareStackTrace = (_, s) => s;
    sites = new Error().stack;
  } finally { Error.prepareStackTrace = was; }
  if (Array.isArray(sites)) {
    for (const site of sites) { const f = String((site && site.getFileName && site.getFileName()) || ''); if (isCaller(f)) return f; }
    return '';
  }
  return String(sites || '').split('\n').slice(1).find(isCaller) || '';
}
// maxSlot is the slot CB.rp.maximize acts on: the asked one, or the bottom one while only it shows
// (a task space's agent, maximized as it starts).
const maxSlot = () => (askedSlot() === 'right' && !right.shown && bot.shown ? 'bottom' : askedSlot());
const slotTab = slot => (slot === 'left' ? leftTab() || lastLeft : slotState(slot).tab);

CB.rp = {
  show: (tab, via) => showRight(tab, via),
  toggle: (tab, via) => toggleRight(tab, via),
  hide: (tab, opts) => { followPlace(); const slot = tab ? slotOf(tab) : askedSlot(); if (!tab || nowIn(slot) === tab) hideSlot(slot, opts); },
  active: () => { followPlace(); return slotTab(askedSlot()); },
  visible: () => { followPlace(); return slotShown(askedSlot()); },
  place: () => { followPlace(); return right.place; }, // 'board' under a top-tab view, else 'editor'
  maximize: (on = true) => setMax(maxSlot(), on),
  maximized: () => { followPlace(); return slotMax(askedSlot()); },
  width: () => { const slot = askedSlot(), host = hostOf(slot); return host.offsetWidth || (slot === 'bottom' ? $('#center').offsetWidth : slot === 'right' ? fitted('right').right || rightWanted() : want.left); },
  ticket: () => rightTicket() || '',
  ticketKnown: () => rightTicket() !== null,
  refresh: () => { followPlace(); renderSlots(); },
  // slots: the three slots, for CB.panes (shell.js) and CB.dock (dock.js)
  slots: {
    show: showSlot, hide: hideSlot, toggle: toggleSlot, reopen, maximize: setMax, slotOf, homeOf, relayout, resetSizes, sizes: slotSizes, setSizes: setSlotSizes,
    active: slot => { followPlace(); return slotTab(slot); },
    visible: slot => { followPlace(); return slotShown(slot); },
    maximized: slot => { followPlace(); return slotMax(slot); },
    key: () => { followPlace(); return right.key; },
  },
};

// ---------------------------------------------------------------- coloured code
// Code in Markdown (the preview, walkthrough notes and answers, the dashboard's documents) is
// coloured by Monaco's tokenizer (CB.colorizeLines), which answers asynchronously: highlightFence
// gives the HTML coloured already, else the escaped code, and colorFences colours the rest in place
// once it is in the page.

const FENCE_CACHE = 400;
const fenceHTML = new Map(); // lang + '\n' + code → coloured HTML, the newest last

function highlightFence(code, lang) {
  const html = fenceHTML.get(lang + '\n' + code);
  return html != null ? html : esc(code);
}

function colorFences(root) {
  if (!root || !CB.colorizeLines) return;
  for (const pre of root.querySelectorAll('pre[data-lang]')) {
    if (pre.querySelector('[class^="mtk"]')) continue;
    const code = pre.textContent, lang = pre.dataset.lang, key = lang + '\n' + code;
    CB.colorizeLines(code, lang).then(lines => {
      const src = code.split('\n');
      if (lines.length !== src.length) return;
      const html = lines.map((h, j) => { const x = apputil.codeHTML(h, src[j]); return x == null ? esc(src[j]) : x; }).join('\n');
      fenceHTML.delete(key);
      fenceHTML.set(key, html);
      if (fenceHTML.size > FENCE_CACHE) fenceHTML.delete(fenceHTML.keys().next().value);
      if (pre.textContent === code) pre.innerHTML = html;
    }).catch(() => {});
  }
}

// A theme gives Monaco's colour classes other colours: the code coloured before is coloured again.
CB.on('theme', () => {
  fenceHTML.clear();
  for (const pre of document.querySelectorAll('pre[data-lang]')) if (pre.querySelector('[class^="mtk"]')) pre.textContent = pre.textContent;
  colorFences(document.body);
  if (bSnippets) colorUsages(bSnippets);
});

// renderMarkdown renders a walkthrough step's note: paragraphs, lists, headings and code fences
// (Go when they name no language).
function renderMarkdown(md) {
  const parts = md.split(/```(\w*)\n([\s\S]*?)```/);
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 3 === 0) {
      const text = parts[i].replace(/^\s*---\s*$/gm, '').trim();
      if (!text) continue;
      out += '<div class="doc">' + mdBlocks(text) + '</div>';
    } else if (i % 3 === 2) {
      const code = parts[i].replace(/\n$/, ''), lang = parts[i - 1] || 'go';
      out += `<pre data-lang="${esc(lang)}">${highlightFence(code, lang)}</pre>`;
    }
  }
  return out;
}

// mdBlocks renders paragraphs, "-"/"*" and "1." lists and "#" headings.
function mdBlocks(text) {
  const out = [];
  let list = null, para = [];
  const flushPara = () => { if (para.length) out.push('<p>' + inlineMd(para.join('\n')) + '</p>'); para = []; };
  const flushList = () => { if (list) out.push(`<${list.tag}>` + list.items.map(i => '<li>' + inlineMd(i) + '</li>').join('') + `</${list.tag}>`); list = null; };
  for (const line of text.split('\n')) {
    const ul = /^\s*[-*]\s+(.*)$/.exec(line), ol = /^\s*\d+[.)]\s+(.*)$/.exec(line), h = /^#{1,6}\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const tag = ul ? 'ul' : 'ol';
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push((ul || ol)[1]);
    } else if (h) { flushPara(); flushList(); out.push('<p><b>' + inlineMd(h[1]) + '</b></p>'); }
    else if (!line.trim()) { flushPara(); flushList(); }
    else if (list && /^\s{2,}\S/.test(line)) list.items[list.items.length - 1] += ' ' + line.trim();
    else { flushList(); para.push(line); }
  }
  flushPara(); flushList();
  return out.join('');
}

function inlineMd(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    // Code links: [text](L42), [text](L42-L50) or [text](path/to/file.go:42) open in the editor.
    .replace(/\[([^\]]+)\]\(((?:[\w./-]+:)?L?\d+(?:-L?\d+)?)\)/g, (m, label, target) => `<a class="goto" data-goto="${target}">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\n/g, ' ');
}

// ---------------------------------------------------------------- markdown preview
// Markdown files get a preview next to the source, like GoLand: Editor, Editor and Preview, or
// Preview, switched with the buttons at the right end of the file's tab row. A review tab of a Markdown file
// gets them too, its diff where a file tab has the editor: Diff, Diff and Preview, or Preview, which
// render the file as the diff's current version shows it (a deleted file's base version) and mark
// its changes and comments. The preview is a pane beside the tab's editor or diff in its group
// (CB.groups.aside), one per group showing the file; the mode is the file's in each kind of tab, and
// the last picked in a kind is the default for the files it shows later (apputil.mdModeOf).
// Ctrl+Scroll (or a pinch) over a preview zooms it, not the page; the level is global and
// remembered, Ctrl+0 resets it.

const MERMAID_SRC = 'vendor/mermaid-11.17.2.min.js';
const MD_ICONS = {
  source: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  split: '<svg viewBox="0 0 16 16" width="14" height="14"><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8 3v10" stroke="currentColor" stroke-width="1.2"/></svg>',
  preview: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M1.5 8S3.9 3.5 8 3.5 14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
};
const MD_ZOOM_MIN = 0.5, MD_ZOOM_MAX = 3;
const mdModes = new Map();       // path → the mode picked for the file in its file tabs
const mdReviewModes = new Map(); // path → the mode picked for the file in its review tabs
const mdViews = new Map();       // group id, kind of tab and path (mdKey) → the file's preview pane there (mdOpen, reviewView)
const mdBars = new WeakMap();    // editor → the file it shows in Editor or Diff mode (mdBar)
let mdZoom = 1;

const isMarkdown = path => /\.(md|markdown)$/i.test(path);
const mdPicked = kind => (kind === 'review' ? mdReviewModes : mdModes);
const mdMode = (path, kind = 'file', shown = '', width = 0) => apputil.mdModeOf(kind, mdPicked(kind).get(path), store.get(apputil.mdModeKey(kind), null), shown, width);
const mdKey = (gid, path, kind = 'file') => gid + '\n' + kind + '\n' + path;
const mdSplit = () => Math.max(15, Math.min(85, +store.get('mdSplit', 50) || 50)); // the source's share, in %
const modesHTML = (mode, kind) => apputil.mdModeList(kind).map(m => `<button data-m="${m.id}" role="radio" aria-checked="${m.id === mode}" tabindex="${m.id === mode ? 0 : -1}" title="${m.title}"${m.id === mode ? ' class="on"' : ''}>${MD_ICONS[m.id]}</button>`).join('');

// mdShown is the preview of the active group's visible tab, if it has one.
function mdShown() {
  const g = CB.groups && CB.groups.active();
  if (!g || !g.active) return null;
  if (g.activeKind !== 'review') return mdViews.get(mdKey(g.id, g.active)) || null;
  const rv = activeReview(), v = rv && reviewView(rv, g.id);
  return v && v.path === rv.path ? v : null;
}

// mdFocused is the preview that has the keyboard, if any.
const mdFocused = () => [...mdViews.values()].find(v => v.pv.contains(document.activeElement)) || null;

// wireMarkdown follows what the groups' editors and review tabs show: a Markdown file gets its
// preview, or in Editor or Diff mode the mode buttons; the marks of a review's preview follow its
// changes and comments.
function wireMarkdown(monaco) {
  const wire = ed => { ed.onDidChangeModel(() => mdSync(ed)); mdSync(ed); };
  for (const ed of CB.editor.list()) wire(ed);
  monaco.editor.onDidCreateEditor(wire);
  // a review tab moved to another group takes its preview along: it is the new group's from now on
  CB.on('active', d => {
    const rv = d.kind === 'review' ? activeReview() : null;
    if (rv) mdSyncReview(rv);
    // a tab in front that is no Markdown file's (an image, a page) takes the mode buttons away
    const g = d.group && CB.groups.groupOf(d.group);
    if (g && !(isMarkdown(g.active || '') && (g.activeKind === 'file' || g.activeKind === 'review'))) mdTools(g, null);
  });
  // a review tab's file, diff or review marks changed (its next file loaded, or failed to)
  CB.on('review-marks', d => { mdSyncReview(d.tab); const v = reviewView(d.tab); if (v) markChanges(v); });
  // it wants its diff in view (a comment to show, the text to edit) where its preview covers it:
  // Diff and Preview, as a click on a comment's dot shows it
  CB.on('review-diff', d => { if (reviewMode(d.tab) === 'preview') mdSetMode(d.tab.path, 'split', false, 'review'); });
  for (const name of ['reviews', 'changes']) CB.on(name, () => { for (const v of mdViews.values()) if (v.kind === 'review') markComments(v); });
}

function mdSync(ed) {
  // a side of a review tab's diff: the preview follows once both sides have their models, or have
  // none (an editor without a model has no DOM node, but its container)
  const rv = CB.review && CB.review.of(ed.getContainerDomNode());
  if (rv) { Promise.resolve().then(() => mdSyncReview(rv)); return; }
  const g = CB.groups.groupOf(ed);
  if (!g || g.editor !== ed) return;
  const f = CB.editor.fileOf(ed), src = f && isMarkdown(f.path) && !f.binary ? fileSource(g, f) : null;
  if (src) mdShow(g, src, mdViews.get(mdKey(g.id, src.path)) || null);
  else { mdBar(ed, null); mdTools(g, null); }
}

// mdSyncReview follows what a review tab's diff shows: a Markdown file gets its preview in its mode,
// or in Diff mode the mode buttons over the diff; other files neither. While its next Markdown file
// loads, the tab keeps the preview of the file before, which the next one's replaces: the empty
// diff does not show between the two.
function mdSyncReview(rv) {
  const de = rv.diffEditor(), g = de && CB.groups.groupOf(de.getContainerDomNode());
  if (!g) return;
  const src = reviewSource(rv), v = reviewView(rv, g.id);
  if (src) { mdShow(g, src, v); return; }
  mdBar(de.getModifiedEditor(), null);
  mdTools(g, null);
  if (!(isMarkdown(rv.path) && rv.kind === 'loading' && mdMode(rv.path, 'review') !== 'source')) CB.groups.aside(g.id, rv.path, null, { kind: 'review' });
}

// mdShow brings the tab of src in group g to the mode it shows its file in (apputil.mdModeOf,
// apputil.mdStep): its preview v closes, takes the mode, or opens, anew when v renders other text;
// the mode buttons sit over the editor or diff in Editor or Diff mode.
function mdShow(g, src, v) {
  const mode = mdMode(src.path, src.kind, mdShows(src, v), g.el ? g.el.clientWidth : 0), step = apputil.mdStep(mode, v ? v.mode : '', !!v && (v.model !== src.model || v.ed !== src.ed));
  // whatever the tab's aside is goes in Editor or Diff mode: its preview, one it took along from
  // another group, or the one of the file the review tab showed before
  if (mode === 'source') CB.groups.aside(g.id, src.path, null, { kind: src.kind });
  else if (step === 'set') mdRemode(g.id, src.path, v, mode);
  else if (step === 'open') mdOpen(g.id, src, mode);
  mdBar(src.bar, mode === 'source' ? src : null);
  mdTools(g, src, mode);
  if (src.kind === 'file') mdFollowWidth(g);
}

// mdFollowWidth keeps the file tabs of group g that show no picked mode in the one their width
// gives (apputil.mdModeOf): Split widens to Preview as the group narrows, and back. A tab first laid
// out unseen or behind another page has the wrong width to choose by; this puts it right once shown.
const mdWidthWatched = new WeakSet();
function mdFollowWidth(g) {
  if (!g.el || mdWidthWatched.has(g.el) || typeof ResizeObserver === 'undefined') return;
  mdWidthWatched.add(g.el);
  new ResizeObserver(() => {
    const width = g.el.clientWidth;
    if (!width) return;
    for (const v of mdViews.values()) {
      if (v.gid !== g.id || v.kind !== 'file' || (v.mode !== 'split' && v.mode !== 'preview')) continue;
      const mode = mdMode(v.path, 'file', '', width);
      if (mode !== v.mode && (mode === 'split' || mode === 'preview')) mdRemode(g.id, v.path, v, mode);
    }
  }).observe(g.el);
}

// mdShows is the mode src's tab shows its file in already: its preview v's, Editor or Diff while the
// buttons sit over its editor or diff, '' before the tab shows the file.
function mdShows(src, v) {
  if (v && v.path === src.path) return v.mode;
  const b = mdBars.get(src.bar);
  return b && b.on && b.path === src.path && b.kind === src.kind ? 'source' : '';
}

// reviewMode is the mode review tab rv shows its file in, or is about to.
function reviewMode(rv) {
  const src = reviewSource(rv);
  return mdMode(rv.path, 'review', src ? mdShows(src, reviewView(rv)) : '');
}

// A preview's source is what it renders and follows: {kind, path, model, pid, ed (the editor it
// scrolls with), bar (the editor its buttons go over in Editor or Diff mode), rv (a review tab's)}.
// fileSource is a file tab's: its file in the group's editor.
const fileSource = (g, f) => ({ kind: 'file', path: f.path, model: f.model, pid: f.pid, ed: g.editor, bar: g.editor, rv: null });

// reviewSource is a review tab's: the file as its diff's current version shows it, live, or a
// deleted file's base version, scrolling with that side; null but for the diff of a Markdown file.
function reviewSource(rv) {
  const de = rv && rv.diffEditor(), dm = de && de.getModel();
  if (!dm || !isMarkdown(rv.path)) return null;
  const old = rv.kind === 'deleted', f = CB.files.peek(rv.path);
  return { kind: 'review', path: rv.path, model: old ? dm.original : dm.modified, pid: f ? f.pid : S.pid,
    ed: old ? de.getOriginalEditor() : de.getModifiedEditor(), bar: de.getModifiedEditor(), rv };
}

// mdSource is the source of the preview of path in group g's tab of a kind, while that tab shows.
function mdSource(g, path, kind) {
  if (g.activeKind !== kind || g.active !== path) return null;
  if (kind === 'review') return reviewSource(reviewIn(g.id, path));
  const f = CB.files.peek(path);
  return f ? fileSource(g, f) : null;
}

// reviewIn is the review tab of path in group gid (CB.review.mount's API), or null.
const reviewIn = (gid, path) => (CB.review ? CB.review.list().find(rv => rv.path === path && rv.diffEditor() && (CB.groups.groupOf(rv.diffEditor().getContainerDomNode()) || {}).id === gid) : null) || null;

// reviewView is the preview of review tab rv, found through the tab, wherever and under whatever key
// it was made: groups.js moves its aside along with the tab to another group, in whose name (gid) it
// is kept from then on, and while the tab's next file loads it renders the file before.
function reviewView(rv, gid) {
  const v = rv ? [...mdViews.values()].find(x => x.kind === 'review' && x.rv === rv) || null : null;
  if (v && gid && v.gid !== gid) {
    mdViews.delete(v.key);
    Object.assign(v, { gid, key: mdKey(gid, v.path, 'review') });
    mdViews.set(v.key, v);
  }
  return v;
}

const mdAside = v => ({ kind: v.kind, mode: apputil.mdAsideMode(v.mode), split: 1 - mdSplit() / 100, onSplit: s => store.set('mdSplit', (1 - s) * 100), onDispose: () => mdClose(v) });

// mdOpen makes the preview pane of a Markdown file in a mode in a group: rendered again as the file
// changes, and scrolling with the editor or diff beside it, or following the caret of the diff it
// covers (apputil.mdScrolls). Shown alone, it takes the keyboard the tab had.
function mdOpen(gid, src, mode) {
  const el = document.createElement('div');
  el.className = 'md-pane' + (src.kind === 'review' ? ' md-review' : '');
  el.innerHTML = '<div class="md-preview" tabindex="0"><div class="md-body"></div></div>';
  const v = { key: mdKey(gid, src.path, src.kind), gid, kind: src.kind, path: src.path, model: src.model, pid: src.pid, ed: src.ed, rv: src.rv, mode, el,
    pv: $('.md-preview', el), body: $('.md-body', el), timer: 0, syncIgnore: null, syncTimer: 0, frame: 0, ownCaret: false, subs: [] };
  v.pv.addEventListener('click', e => previewClick(v, e));
  v.pv.addEventListener('dblclick', e => previewDouble(v, e));
  v.pv.addEventListener('scroll', () => previewScrolled(v), { passive: true });
  v.pv.addEventListener('wheel', e => mdWheel(v, e), { passive: false });
  v.subs.push(v.model.onDidChangeContent(() => { clearTimeout(v.timer); v.timer = setTimeout(() => renderMarkdownPreview(v), 150); }));
  v.subs.push(v.ed.onDidScrollChange(e => { if (e.scrollTopChanged && v.ed.getModel() === v.model) syncScroll(v, 'source'); }));
  if (v.rv) v.subs.push(v.ed.onDidChangeCursorPosition(() => followCaret(v)));
  mdViews.set(v.key, v);
  const g = CB.groups.groupOf(gid), had = document.activeElement;
  const tabHad = !!g && (g.el.contains(had) || ((!had || had === document.body) && (CB.groups.active() || {}).id === gid));
  if (!CB.groups.aside(gid, v.path, el, mdAside(v))) { mdClose(v); return; }
  renderMarkdownPreview(v);
  if (mode === 'preview' && tabHad) v.pv.focus({ preventScroll: true });
}

function mdClose(v) {
  clearTimeout(v.timer);
  clearTimeout(v.syncTimer);
  cancelAnimationFrame(v.frame);
  for (const s of v.subs) s.dispose();
  v.subs = [];
  if (mdViews.get(v.key) === v) mdViews.delete(v.key);
}

// mdRemode lays preview v out in another mode by its tab, path's in group gid.
function mdRemode(gid, path, v, mode) {
  v.mode = mode;
  CB.groups.aside(gid, path, v.el, mdAside(v));
  const g = CB.groups.groupOf(gid);
  if (g && g.active === path && g.activeKind === v.kind) mdTools(g, v, mode);
}

// mdSetMode switches a Markdown file to a mode in every group showing it in a kind of tab ('file' or
// 'review'), whatever mode each shows it in now; remember makes the mode that kind's default. A
// preview coming into view takes its scroll position from what showed before (apputil.mdAlign).
function mdSetMode(path, mode, remember, kind = 'file') {
  mdPicked(kind).set(path, mode);
  if (remember) store.set(apputil.mdModeKey(kind), mode);
  for (const g of CB.groups.list()) {
    if (!g.tabs.some(t => t.kind === kind && t.path === path)) continue;
    const view = () => { const v = kind === 'review' ? reviewView(reviewIn(g.id, path), g.id) : mdViews.get(mdKey(g.id, path)); return v && v.path === path ? v : null; };
    const src = mdSource(g, path, kind), v = view(), was = v ? v.mode : 'source';
    if (src) mdShow(g, src, v);
    else if (v) {
      // a tab another tab hides: its preview is ready for when it shows
      const step = apputil.mdStep(mode, v.mode);
      if (step === 'close') CB.groups.aside(g.id, path, null, { kind });
      else if (step === 'set') mdRemode(g.id, path, v, mode);
    }
    const nv = view(), from = nv ? apputil.mdAlign(kind, was, mode) : '';
    if (from) alignScroll(nv, from);
  }
  if (remember) focusEditor();
}

// mdReveal shows the source of a Markdown file whose preview covers it, for lines to show in.
function mdReveal(path) {
  const v = mdShown();
  if ((v && v.kind === 'file' && v.path === path ? v.mode : mdMode(path)) === 'preview') mdSetMode(path, 'split', false);
}

// mdBar keeps which file editor ed shows in Editor mode (a group's editor), or in Diff mode (the
// current version of a review tab's diff, src.bar), for mdShows; src null: none.
function mdBar(ed, src) {
  let b = mdBars.get(ed);
  if (!src) { if (b) b.on = false; return; }
  if (!b) { b = { on: false, path: '', kind: 'file' }; mdBars.set(ed, b); }
  Object.assign(b, { on: true, path: src.path, kind: src.kind });
}

// mdTools puts the mode buttons of group g's tab in front at the right end of its tab row: the mode
// that tab shows src in, or none while it shows no Markdown file. A click keeps the keyboard where it is.
function mdTools(g, src, mode) {
  const host = g && (g.tools || (g.el && g.el.querySelector('.eg-tools')));
  if (!host) return;
  if (!host.dataset.wired) {
    host.dataset.wired = '1';
    host.addEventListener('mousedown', e => { if (e.target.closest('button[data-m]')) e.preventDefault(); });
    host.addEventListener('click', e => { const b = e.target.closest('button[data-m]'); if (b && host.dataset.path) mdSetMode(host.dataset.path, b.dataset.m, true, host.dataset.kind); });
  }
  if (!src) { host.replaceChildren(); delete host.dataset.path; return; }
  host.dataset.path = src.path;
  host.dataset.kind = src.kind;
  host.innerHTML = `<div class="md-modes" role="radiogroup" aria-label="Markdown view">${modesHTML(mode, src.kind)}</div>`;
}

function renderMarkdownPreview(v) {
  if (v.model.isDisposed()) return;
  const body = v.body;
  const frag = dropForeignClasses(sanitizeMarkdownHTML(renderMarkdownDoc(v.model.getValue())));
  for (const pre of frag.querySelectorAll('pre[data-lang]')) pre.innerHTML = highlightFence(pre.textContent, pre.dataset.lang);
  body.replaceChildren(frag);
  for (const img of body.querySelectorAll('img[src]')) {
    const src = img.getAttribute('src');
    img.loading = 'lazy';
    if (!/^([a-z][\w+.-]*:|\/\/)/i.test(src)) img.src = '/api/raw?' + new URLSearchParams({ project: v.pid, path: mdResolve(v.path, src.split(/[?#]/)[0]) });
  }
  for (const a of body.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href');
    if (/^([a-z][\w+.-]*:|\/\/)/i.test(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; continue; }
    if (href.startsWith('#')) continue;
    // Relative links open in Workbench; the href is a deep link so middle-click and Copy link work
    const [p, frag = ''] = href.split('#');
    const path = mdResolve(v.path, p);
    const lm = /^L(\d+)(?:-L?(\d+))?$/.exec(frag);
    a.dataset.path = path;
    a.dataset.frag = frag;
    a.href = '#' + new URLSearchParams({ p: v.pid, f: path, ...(lm ? { l: lm[2] ? `${lm[1]}-${lm[2]}` : lm[1] } : {}) });
  }
  markComments(v);
  markChanges(v);
  renderMermaid(body);
  colorFences(body);
}

// reviewed tells whether preview v is a review tab's, rendering the file the tab shows (not the one
// before, kept while the next one loads).
const reviewed = v => v.kind === 'review' && v.rv.path === v.path;

// markBlock puts a mark in the gutter of a preview by block b's first line: inside a paragraph or a
// heading, else just before the block.
function markBlock(b, mark) {
  mark.classList.add('md-mark');
  if (/^(P|H[1-6])$/.test(b.tagName)) b.prepend(mark); else b.before(mark);
}

// markComments dots the gutter of a review tab's preview by the blocks whose lines have open
// comments, as the editors' gutters mark them (reviewutil.commentMarks): the comments stay on the
// diff, which a click on a dot shows them in.
function markComments(v) {
  for (const d of v.body.querySelectorAll('.md-cm-dot')) d.remove();
  const st = reviewed(v) && v.rv.kind !== 'deleted' && CB.reviews ? CB.reviews.state() : null;
  if (!st || !st.comments.length) return;
  const chg = S.chgByPath.get(v.path), blocks = [...v.body.querySelectorAll('[data-line]')], at = new Map();
  for (const m of reviewutil.commentMarks(st.comments, chg ? chg.rel : relInProject(v.path), chg ? chg.changes : [])) {
    const b = blocks.filter(x => +x.dataset.line <= m.line).pop();
    if (b) at.set(b, [...(at.get(b) || []), ...m.comments]);
  }
  for (const [b, cs] of at) {
    const dot = document.createElement('span'), n = cs.length;
    dot.className = 'md-cm-dot' + (cs.some(reviewutil.isDraft) ? ' draft' : '');
    dot.dataset.id = cs[0].id;
    dot.title = `${n === 1 ? 'A comment' : `${n} comments`} on these lines: click to show ${n === 1 ? 'it' : 'them'} in the diff`;
    markBlock(b, dot);
  }
}

// changeBlocks places the changes of a review's diff on its preview's blocks, on the side the
// preview renders, their blank lines left out (apputil.mdTrim, apputil.mdBlocksOf): {blocks, diffs,
// at, whole (the change at i is all the file has)}.
function changeBlocks(v) {
  const blocks = [...v.body.querySelectorAll('[data-line]')], diffs = reviewed(v) ? v.rv.differences() : [], old = v.rv && v.rv.kind === 'deleted';
  const n = diffs.length ? v.model.getLineCount() : 0, blank = line => line < n && !v.model.getLineContent(line + 1).trim();
  const ranges = diffs.map(d => apputil.mdTrim(old ? [d.o0, d.o1] : [d.m0, d.m1], blank)), all = apputil.mdTrim([0, n], blank);
  return { blocks, diffs, at: apputil.mdBlocksOf(blocks.map(b => +b.dataset.line), ranges), whole: i => ranges[i][0] <= all[0] && ranges[i][1] >= all[1] };
}

// markChanges marks a review's preview as the diff's gutter does its changes: the blocks of each one
// tinted by kind (not where one change is the whole file, new or deleted), a gap where lines went,
// and a checkbox by its first block with its review state, a ring on the one at the caret. A click
// on a checkbox toggles it, as the diff's does.
function markChanges(v) {
  for (const n of v.body.querySelectorAll('.md-chg-box')) n.remove();
  for (const n of v.body.querySelectorAll('.md-chg, .md-chg-gap')) n.classList.remove('md-chg', 'md-chg-add', 'md-chg-ok', 'md-chg-gap');
  const { blocks, diffs, at, whole } = changeBlocks(v);
  diffs.forEach((d, i) => {
    const { first, own } = at[i];
    if (first < 0) return;
    if (d.kind === 'del' && !own.length) blocks[first].classList.add('md-chg-gap');
    else if (!whole(i)) for (const k of own) blocks[k].classList.add('md-chg', ...(d.kind === 'add' ? ['md-chg-add'] : []), ...(d.state === 'all' ? ['md-chg-ok'] : []));
    if (d.state == null) return;
    const box = document.createElement('span');
    box.className = 'md-chg-box' + (d.state === 'all' ? ' on' : d.state === 'some' ? ' some' : '') + (d.current ? ' cur' : '');
    box.dataset.i = i;
    box.title = `${d.state === 'all' ? 'Reviewed' : d.state === 'some' ? 'Reviewed in part' : 'Not reviewed'}: a click ${d.state === 'all' ? 'clears the mark' : 'marks it reviewed'} (X at the caret)`;
    markBlock(blocks[first], box);
  });
}

// mdResolve resolves a link in a Markdown file like GitHub: relative to the file, or to the project
// root when it starts with "/".
function mdResolve(file, href) {
  const root = proj() ? proj().path : '';
  let path = decodeURIComponent(href);
  path = path.startsWith('/') && root && !path.startsWith(root + '/') ? root + path : (path.startsWith('/') ? path : dirname(file) + '/' + path);
  const out = [];
  for (const seg of path.split('/')) {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return '/' + out.join('/');
}

function previewClick(v, e) {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || markClick(v, e)) return;
  const a = e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (a.target === '_blank') return;
  e.preventDefault();
  if (!a.dataset.path) { if (href.length > 1) scrollToAnchor(v, decodeURIComponent(href.slice(1))); return; }
  const frag = a.dataset.frag, lm = /^L(\d+)(?:-L?(\d+))?$/.exec(frag);
  if (lm) {
    const s = +lm[1] - 1, t = lm[2] ? +lm[2] - 1 : s;
    openFile(a.dataset.path, { line: s, col: 0, center: true }).then(nf => { setMarks(nf, [[s, t]]); revealRange(nf, s, t); recordHistory(true); }).catch(() => {});
  } else {
    openFile(a.dataset.path).then(() => { const nv = mdShown(); if (frag && nv) scrollToAnchor(nv, frag); }).catch(() => {});
  }
}

// markClick takes a click on a mark of a review's preview: a checkbox toggles its change reviewed, a
// comment's dot shows the comment in the diff (Diff and Preview: cb:review-diff).
function markClick(v, e) {
  const box = e.target.closest('.md-chg-box'), dot = !box && e.target.closest('.md-cm-dot');
  if ((!box && !dot) || !reviewed(v)) return false;
  if (box) v.rv.toggleChange(+box.dataset.i);
  else { v.rv.revealComment(dot.dataset.id); v.rv.focus(); }
  return true;
}

// previewDouble shows a block's line in the diff from a review's preview shown alone, as a
// double-click in VS Code's Markdown preview shows it in the editor: Diff and Preview, the caret on
// the block's first line. A single click stays the preview's (the keyboard, a text selection), and
// the double-click ends here: nothing reaches the diff that comes in under the pointer.
function previewDouble(v, e) {
  const block = reviewed(v) && v.mode === 'preview' && e.button === 0 && !e.target.closest('a[href], summary, .md-mark') ? e.target.closest('[data-line]') : null;
  if (!block) return;
  e.preventDefault();
  getSelection().removeAllRanges(); // the word the double-click selected
  mdSetMode(v.path, 'split', false, 'review');
  const line = +block.dataset.line + 1;
  v.ed.setPosition({ lineNumber: line, column: 1 });
  v.ed.revealLineInCenter(line, window.monaco.editor.ScrollType.Immediate);
  v.ed.focus();
}

function scrollToAnchor(v, name) {
  const el = v.body.querySelector(`[data-anchor="${CSS.escape(name)}"]`) || v.body.querySelector(`[data-anchor="${CSS.escape(name.toLowerCase())}"]`);
  if (!el) return;
  v.pv.scrollTop += el.getBoundingClientRect().top - v.pv.getBoundingClientRect().top - 12;
}

// previewScrolled follows the user scrolling a preview (not the preview following its editor or
// diff: ignoreScroll): side by side, the editor or diff follows it (syncScroll); shown alone over a
// review's diff, the diff's caret goes to the changes on screen (caretToView), once a frame.
function previewScrolled(v) {
  syncScroll(v, 'preview');
  if (apputil.mdScrolls(v.kind, v.mode) !== 'caret' || v.syncIgnore === 'preview' || v.frame) return;
  v.frame = requestAnimationFrame(() => { v.frame = 0; caretToView(v); });
}

// ignoreScroll lets the scroll events of side from ('source' or 'preview') of a preview pass for a
// moment: they come of scrolling that side to follow the other one.
function ignoreScroll(v, from) {
  v.syncIgnore = from;
  clearTimeout(v.syncTimer);
  v.syncTimer = setTimeout(() => { v.syncIgnore = null; }, 100);
}

// syncScroll keeps a preview and the editor or diff beside it aligned as either one scrolls, from
// 'source' or 'preview' (side by side: apputil.mdScrolls).
function syncScroll(v, from) {
  if (apputil.mdScrolls(v.kind, v.mode) === 'both' && v.syncIgnore !== from) alignScroll(v, from);
}

// previewPoints are the points [source line, preview px] of a preview's rendered blocks (data-line),
// from its top to its end, which apputil.scrollMap interpolates between.
function previewPoints(v) {
  const pv = v.pv, base = pv.getBoundingClientRect().top - pv.scrollTop, pts = [[0, 0]];
  for (const el of pv.querySelectorAll('[data-line]')) {
    const y = el.getBoundingClientRect().top - base, last = pts[pts.length - 1];
    if (+el.dataset.line > last[0] && y >= last[1]) pts.push([+el.dataset.line, y]);
  }
  pts.push([Math.max(v.model.getLineCount(), pts[pts.length - 1][0] + 1), pv.scrollHeight]);
  return pts;
}

// alignScroll scrolls the other side of a preview to the place side from ('source': the editor or
// diff, 'preview') shows at its top.
function alignScroll(v, from) {
  const ed = v.ed, pv = v.pv;
  if (ed.getModel() !== v.model) return;
  const lh = ed.getOption(window.monaco.editor.EditorOption.lineHeight), pts = previewPoints(v);
  let out;
  if (from === 'source') {
    const r = ed.getVisibleRanges()[0], first = r ? r.startLineNumber : 1;
    out = apputil.scrollMap(pts, apputil.scrollLine(first, ed.getScrollTop(), ed.getTopForLineNumber(first), lh), true);
  } else out = apputil.scrollMap(pts, pv.scrollTop, false);
  ignoreScroll(v, from === 'source' ? 'preview' : 'source');
  if (from === 'source') pv.scrollTop = out;
  else { const n = Math.max(0, Math.floor(out)); ed.setScrollTop(ed.getTopForLineNumber(n + 1) + (out - n) * lh); }
}

// followCaret puts the block of the diff's caret line a third of the way down a review's preview
// shown alone, as change navigation puts a change in the diff (CB.editor.revealThird): a step to a
// change shows the change, however the hidden diff scrolled. A caret the preview put on the changes
// it shows (caretToView) leaves it where it is.
function followCaret(v) {
  const p = v.ed.getPosition();
  if (apputil.mdScrolls(v.kind, v.mode) !== 'caret' || v.ownCaret || !p || v.ed.getModel() !== v.model) return;
  ignoreScroll(v, 'preview');
  v.pv.scrollTop = Math.max(0, apputil.scrollMap(previewPoints(v), p.lineNumber - 1, true) - v.pv.clientHeight / 3);
}

// caretToView puts the caret of a review's diff, hidden under its preview, on the first change the
// preview shows once the one at the caret is out of sight: X and F7 go from what is on screen.
function caretToView(v) {
  if (apputil.mdScrolls(v.kind, v.mode) !== 'caret') return;
  const { blocks, diffs, at } = changeBlocks(v), r = v.pv.getBoundingClientRect();
  const seen = i => (at[i].own.length ? at[i].own : [at[i].first]).some(k => { const b = blocks[k] && blocks[k].getBoundingClientRect(); return !!b && b.bottom > r.top && b.top < r.bottom; });
  const cur = diffs.findIndex(d => d.current), next = cur >= 0 && seen(cur) ? -1 : diffs.findIndex((_, i) => seen(i));
  if (next < 0 || next === cur) return;
  v.ownCaret = true;
  try { v.rv.goTo(next); } finally { v.ownCaret = false; }
}

function initMdZoom() {
  mdZoom = Math.min(MD_ZOOM_MAX, Math.max(MD_ZOOM_MIN, +store.get('mdZoom', 1) || 1));
  document.documentElement.style.setProperty('--mdzoom', String(mdZoom));
}

function mdWheel(v, e) {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  const dy = Math.max(-100, Math.min(100, e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY));
  setMdZoom(v, mdZoom * Math.exp(-dy * 0.0015), e.clientY);
}

// setMdZoom zooms the Markdown previews, keeping the content under clientY in place.
function setMdZoom(v, z, clientY) {
  z = Math.min(MD_ZOOM_MAX, Math.max(MD_ZOOM_MIN, Math.round(z * 100) / 100));
  if (z === mdZoom) return;
  const pv = v.pv, y = clientY != null ? clientY - pv.getBoundingClientRect().top : 0;
  const ratio = z / mdZoom;
  mdZoom = z;
  store.set('mdZoom', z);
  document.documentElement.style.setProperty('--mdzoom', String(z));
  pv.scrollTop = (pv.scrollTop + y) * ratio - y;
  toast(`Preview zoom ${Math.round(z * 100)}% (Ctrl+0 resets)`, 1200);
}

// Mermaid is ~3.5 MB, so it is only loaded once a diagram is shown, through CB.loadScript (Monaco's
// AMD loader would take the bundle for a module). Renders are serialized because mermaid.render is
// not reentrant. A diagram renders once; each copy shown gets ids of its own (apputil.mermaidCopy),
// as copies may show at once: a ticket's plan in the Board's drawer and in a workspace's Ticket tab.
const MERMAID_ID = 'cb-mermaid-'; // numbered by mermaidSeq: the renders' ids and the copies'
let mermaidLoad = null, mermaidQueue = Promise.resolve(), mermaidSeq = 0;
const mermaidCache = new Map(); // diagram source -> {id, svg}: its render

function loadMermaid() {
  if (!mermaidLoad) {
    mermaidLoad = CB.loadScript(MERMAID_SRC).then(() => {
      window.mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict', fontFamily: 'Inter, sans-serif' });
      return window.mermaid;
    });
    mermaidLoad.catch(() => { mermaidLoad = null; });
  }
  return mermaidLoad;
}

function renderMermaid(root) {
  const blocks = [...root.querySelectorAll('.mermaid-block')];
  if (!blocks.length) return;
  mermaidQueue = mermaidQueue.then(async () => {
    let m;
    try { m = await loadMermaid(); }
    catch (err) { for (const b of blocks) mermaidError(b, err.message); return; }
    for (const b of blocks) {
      if (!b.isConnected) continue;
      const src = b.querySelector('.mermaid-src').textContent;
      try {
        let r = mermaidCache.get(src);
        if (!r) {
          const id = MERMAID_ID + (++mermaidSeq);
          r = { id, svg: (await m.render(id, src)).svg };
          mermaidCache.set(src, r);
        }
        const d = document.createElement('div');
        d.className = 'mermaid-svg';
        d.innerHTML = apputil.mermaidCopy(r.svg, r.id, MERMAID_ID + (++mermaidSeq));
        // Shrink wide diagrams to fit, but not below 60%; past that the block scrolls instead
        const vb = d.firstElementChild && d.firstElementChild.viewBox && d.firstElementChild.viewBox.baseVal;
        if (vb && vb.width) d.firstElementChild.style.minWidth = Math.round(vb.width * 0.6) + 'px';
        b.prepend(d);
        b.classList.add('done');
      } catch (err) {
        mermaidError(b, 'Mermaid: ' + (err && err.message ? err.message : err));
        document.getElementById('d' + MERMAID_ID + mermaidSeq)?.remove();
      }
    }
  });
}

function mermaidError(b, msg) {
  const d = document.createElement('div');
  d.className = 'mermaid-err';
  d.textContent = msg;
  b.prepend(d);
  b.classList.add('done', 'error');
}

// ---------------------------------------------------------------- walkthroughs
// A walkthrough ("tour") is JSON carried in the URL hash as tour=<value>, where value is either the
// JSON itself or base64url(deflate-raw(JSON)) as printed by `workbench tour`:
//   { "title": "...", "project": "<id|name|path>", "steps": [
//       { "title": "...", "file": "rel/or/abs/path.go", "lines": "637-700,712", "note": "markdown" } ] }

async function decodeTour(raw) {
  const v = raw.trim();
  if (v.startsWith('{')) return JSON.parse(v);
  const b64 = v.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((v.length + 3) % 4);
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return JSON.parse(await new Response(stream).text());
}

function tourProject(t) {
  if (t.project) {
    const want = String(t.project);
    const p = S.projects.find(p => p.id === want || p.name === want || p.path === want.replace(/\/+$/, ''));
    if (p) return p;
  }
  for (const st of t.steps) {
    if (st.file && st.file.startsWith('/')) {
      const p = S.projects.filter(p => st.file.startsWith(p.path + '/')).sort((a, b) => b.path.length - a.path.length)[0];
      if (p) return p;
    }
  }
  return proj();
}

// loadTour shows the walkthrough. With navigate it also opens the given step; otherwise the editor
// stays where the rest of the link points (the user wandered off and reloaded). Without show the
// right panel stays as its place left it, as when a reload brings back its walkthrough.
async function loadTour(raw, step, navigate, { show = true } = {}) {
  if (S.tour && S.tour.raw === raw) { if (navigate) goStep(step, { push: false }); return true; }
  let t;
  try { t = await decodeTour(raw); } catch (e) { toast('Invalid walkthrough link: ' + e.message, 6000); return false; }
  if (!t || !Array.isArray(t.steps) || !t.steps.length) { toast('Walkthrough has no steps'); return false; }
  const p = tourProject(t);
  if (p && p.id !== S.pid) {
    await switchProject(p.id, { restore: true, skipActive: true });
    if (p.id !== S.pid) return false; // another switch won meanwhile
    if (S.tour && S.tour.raw === raw) { if (navigate) await goStep(step, { push: false }); return true; } // parked there
  }
  const root = p ? p.path : '';
  S.tour = {
    raw, pid: S.pid, title: t.title || 'Walkthrough', step: Math.min(step, t.steps.length - 1), visited: new Set(),
    steps: t.steps.map(st => ({
      title: st.title || '', note: st.note || '', lines: String(st.lines || st.line || ''),
      ranges: parseRanges(st.lines || st.line), rel: st.file || '',
      path: !st.file ? null : st.file.startsWith('/') ? st.file : root + '/' + st.file.replace(/^\.?\//, ''),
    })),
  };
  renderTour();
  if (show) showRight('walkthrough');
  if (navigate) await goStep(S.tour.step, { push: false });
  return true;
}

async function goStep(i, { push = true } = {}) {
  const t = S.tour;
  if (!t) return;
  i = Math.max(0, Math.min(t.steps.length - 1, i));
  if (push) recordHistory(true); // snapshot the current position and step before moving on
  t.step = i;
  t.visited.add(i);
  const st = t.steps[i];
  renderTour();
  showRight('walkthrough');
  if (!st.path) { recordHistory(true); return; }
  const first = st.ranges[0];
  const f = await openFile(st.path, { line: first ? first[0] : 0, col: 0, center: true, push: false, focus: false, preview: true }).catch(() => null); // f22plan D44: a step's file is a preview tab
  if (!f || S.tour !== t || t.step !== i) return;
  setMarks(f, st.ranges.length ? st.ranges : null);
  if (first) revealRange(f, first[0], Math.max(...st.ranges.filter(r => r[0] - first[0] < 60).map(r => r[1])));
  walkNote();
  recordHistory(!push);
}

// f22plan/walk D44: the shown step's note is read in the editor, under the step's line
// (walkthrough.js places it); it goes when the step changes or the walkthrough closes.
function walkNote() {
  if (CB.walk && CB.walk.note) CB.walk.note();
}
// end f22plan/walk D44

// tourBadges shows the walkthrough's step numbers in the gutters of the editors (editor.js).
function tourBadges() {
  if (CB.decor) CB.decor.tour(null, S.tour ? S.tour.steps : null, S.tour ? S.tour.step : -1);
}

// A walkthrough belongs to its project: a project switch parks the shown one and brings back the
// one parked for the new project, at its step, so its files never open in another workspace.
const parkedTours = new Map(); // pid → walkthrough
function swapTour(pid) {
  const was = S.tour;
  if (was) parkedTours.set(was.pid, was);
  S.tour = parkedTours.get(pid) || null;
  parkedTours.delete(pid);
  if (!was && !S.tour) return;
  if (S.tour) renderTour(); else tourBadges();
  if (walkShown()) syncWalk(); else tourButton();
  walkNote();
}

// endTour closes the current walkthrough and shows the list of saved ones.
function endTour() {
  S.tour = null;
  tourBadges();
  for (const f of CB.files.all()) if (f.marks) setMarks(f, null);
  if (walkShown()) syncWalk(); else tourButton();
  walkNote();
  recordHistory(true);
}

// timeAgo words when d was in the one clock, paneutil.when (rounds.js reads it too).
const timeAgo = d => paneutil.when(d);

// renderTour has the Walkthrough pane (walkthrough.js) draw the walkthrough and its step again, and
// marks the strip button and the editors' gutters.
function renderTour() {
  if (!S.tour) return;
  if (CB.walk && CB.walk.draw) CB.walk.draw();
  tourButton();
  tourBadges();
}

// tourButton marks the right strip's Walkthrough button while a walkthrough is loaded, and titles it
// with the walkthrough and the step shown (apputil.walkTitle).
function tourButton() {
  // the button follows its pane to whichever strip the layout puts it on (dock.js)
  const b = document.querySelector('[data-rtool="walkthrough"]');
  if (!b) return;
  b.classList.toggle('touring', !!S.tour);
  b.title = apputil.walkTitle(S.tour);
}

// gotoTarget resolves a note link: "L42", "L42-L50" (in the step's file) or "path:42".
function gotoTarget(target) {
  const t = S.tour;
  const st = t && t.steps[t.step];
  const m = /^(?:(.+):)?L?(\d+)(?:-L?(\d+))?$/.exec(target);
  if (!m) return;
  let path = st && st.path;
  if (m[1]) {
    const root = (tourProject({ steps: [] }) || {}).path || '';
    path = m[1].startsWith('/') ? m[1] : root + '/' + m[1];
    if (st && st.path && !m[1].includes('/')) path = dirname(st.path) + '/' + m[1];
  }
  if (!path) return;
  const a = +m[2] - 1, b = m[3] ? +m[3] - 1 : a;
  openFile(path, { line: a, col: 0, center: true }).then(f => { setMarks(f, [[a, b]]); revealRange(f, a, b); recordHistory(true); }).catch(() => {});
}

// The Walkthrough pane's own gestures are walkthrough.js's (its rows, on CB.pane.rows).
function initTour() {}

// ---------------------------------------------------------------- the palette's keys, the shortcuts

// openPalette opens the ⌘K palette (palette.js) on a scope, for the keys that search: Go to file and
// Recent Files on the files ('/'), Go to symbol and File Structure on the symbols ('@'), double Shift
// (Search Everywhere) on everything (''); over the keyboard shortcuts it closes them first.
function openPalette(scope = '') {
  closeHelp();
  if (CB.palette) CB.palette.open({ scope });
}

// closeHelp closes the keyboard shortcuts dialog, and the backdrop once no dialog is left.
function closeHelp() {
  document.querySelectorAll('.modal.helpm').forEach(m => m.remove());
  if (!document.querySelector('.modal')) { $('#modalBack').classList.add('hidden'); $('#modalBack').onclick = null; }
}

function openHelp() {
  closeHelp();
  // Keys Monaco binds to Cmd on macOS and Ctrl elsewhere show as the menus show them
  const k = spec => (typeof actionutil !== 'undefined' ? actionutil.kbdLabel(spec, !!(CB.actions && CB.actions.isMac)) : spec.replace(/Mod/g, 'Ctrl'));
  const m = document.createElement('div');
  m.className = 'modal helpm';
  const rows = [
    [k('Mod+Click'), 'Go to declaration (on a declaration: show usages)'], [`${k('Mod+B')} / F12`, 'Go to declaration at caret'],
    [k('Mod+Alt+B'), 'Go to implementation(s)'], ['Alt+← / Alt+→', 'Navigate back / forward (also the mouse buttons, and Ctrl+Alt+← / → outside editors)'],
    ['Double Shift', 'Search everywhere: the palette on everything, as ' + k('Mod+K')],
    ['Ctrl+P', 'Go to file: the palette on the files (/; name:line or :line goes to a line)'], [k('Mod+Shift+N'), 'Go to symbol: the palette on the symbols (@), the file\'s outline, then the workspace\'s'],
    ['Ctrl+E', 'Recent files: the palette on the files, which lists the recent ones before anything is typed'], [k('Mod+F12'), 'File structure: the palette on the symbols of the file (@)'], ['Alt+F1', 'Select opened file in project tree'],
    ['Click / Shift+Click line number', 'Highlight a line / range (Ctrl+Click adds a range); the URL becomes a deep link'],
    ['Alt+Shift+C', 'Copy deep link to the selection, highlighted lines or caret line'], ['F8 / Shift+F8', 'Next / previous walkthrough step'],
    ['Alt+1', 'Project view: the file tree (again: hide the sidebar)'], ['Esc', 'Close popup / usages pane, clear the highlighted lines, back to the editor'],
    [k('Mod+S'), 'Save the file (a Go file is formatted and its imports organized first)'], [`${k('Mod+F')} / ${k('Mod+Alt+F')}`, 'Find / replace in the file'],
    [`${k('Mod+Z')} / ${k('Mod+Shift+Z')}`, 'Undo / redo'], ['F1', 'In an editor: the palette on the commands (>), the editor\'s actions first'],
    ['Alt+W / middle-click a tab', 'Close the tab (Cmd+W is the browser’s)'], [k('Alt+Shift+T'), 'Reopen the last closed tab (in an editor)'],
    [`${k('Ctrl+Backslash')} / ${k('Ctrl+Shift+Backslash')}`, 'Split the editor right / down (in an editor; the tab menu also moves the tab)'],
    [`${k('Ctrl+Alt+.')} / ${k('Ctrl+Alt+,')}`, 'Next / previous editor group (in an editor)'],
    ['Double-click / drag a tab', 'Keep a preview tab open / reorder tabs, or move one to another group'], ['Double-click a divider', 'Share a split evenly'],
    ['Hover', 'Quick documentation'], ['Ctrl+Scroll', `Zoom the editor font or the Markdown preview (${k('Mod+0')} resets)`],
    ['Top right of a Markdown file', 'Editor, Editor and Preview, or Preview; in a review tab Diff, Diff and Preview, or Preview, where the review keys keep working and a double-click shows a line in the diff'],
    ['Alt+↓ / Alt+↑', 'Next / previous change against the base branch, across files (also F7 / Shift+F7)'], ['Ctrl+Alt+Shift+↓ / ↑', 'Next / previous change in this file'],
    ['X or Y / Shift+X or Shift+Y', 'Outside editors and in read-only ones: mark the change at the caret / the whole file as reviewed and go to the next unreviewed change (again to clear)'],
    ['U', 'Step through all changes or only unreviewed ones'], ['D', 'Show / hide the old code of the change at the caret (or hover its gutter marker)'],
  ];
  m.innerHTML = `<div class="help"><h2>Keyboard shortcuts</h2>${rows.concat(CB.help).map(r => `<kbd>${esc(r[0])}</kbd><span>${esc(r[1])}</span>`).join('')}</div>`;
  document.body.appendChild(m);
  $('#modalBack').classList.remove('hidden');
  $('#modalBack').onclick = closeHelp;
}

// ---------------------------------------------------------------- status

let statusTimer;
async function pollStatus() {
  clearTimeout(statusTimer);
  if (!S.pid || !proj()) return; // no project, or one the server dropped
  const pid = S.pid;
  let st;
  try { st = await api('status', { project: pid }); } catch (err) { if (!projectGone(err)) statusTimer = setTimeout(pollStatus, 5000); return; }
  if (pid !== S.pid) return;
  const prev = S.status, was = S.treeVersion;
  S.status = st;
  if (prev.branch !== st.branch || prev.dirty !== st.dirty) renderTree();
  if (st.version !== S.treeVersion) {
    const first = S.treeVersion === -1;
    S.treeVersion = st.version;
    if (!first || st.index === 'ready') refreshTree(false);
    // a commit or checkout changes the diff without touching any file; the switch itself asked
    // already, and the first index finishing (one bump, nothing else moved) leaves its answer standing
    // (perf-r21 item 9)
    if (!first && !apputil.indexedOnly(prev, st, was, S.changes)) loadChanges();
  }
  updateStatusBar();
  emit('status', { pid, status: st });
  const busy = st.index !== 'ready' || (st.gopls !== 'ready' && st.gopls !== 'stopped');
  statusTimer = setTimeout(pollStatus, busy ? 1500 : 8000);
}

// updateStatusBar shows the caret, the file's path, line separator, encoding and indentation, and
// whether it has unsaved edits or cannot be saved (and why).
CB.on('gopls-failed', () => updateStatusBar());
// sbText sets a bar item's words, cross-faded where they change (MO-chrome-12); never its size, so
// its neighbours take their places at once. The caret's place is set plainly: it changes as you type.
// sbSay is a status bar sentence with its short form, which the bar swaps in, whole, when it is short
// of room (fitStatusBar's last step, app.css #statusbar[data-drop~="short"]); never cut with …
function sbSay(full, short) {
  return short && short !== full ? `<span class="sb-full">${esc(full)}</span><span class="sb-short">${esc(short)}</span>` : esc(full);
}
function sbText(el, s, html = false) {
  if (window.CB && window.CB.motion) return window.CB.motion.text(el, s, { box: null, html });
  if (html) el.innerHTML = s; else el.textContent = s;
}
function updateStatusBar() {
  const path = S.active, file = path ? CB.files.peek(path) : null, c = caret();
  $('#sbPos').textContent = c ? `Ln ${c.line + 1}, Col ${c.col + 1}` : '';
  updateChangePos();
  updateLinkButton();
  const text = !!file && !file.binary && !file.model.isDisposed();
  const eol = $('#sbEol');
  sbText(eol, text ? apputil.eolLabel(file.model.getEOL()) : '');
  eol.title = text && file.eol === 'mixed' ? `The file mixes line endings; saving writes ${apputil.eolLabel(file.model.getEOL())} throughout` : 'Line separator';
  sbText($('#sbEnc'), text ? (file.bom ? 'UTF-8 BOM' : 'UTF-8') : '');
  sbText($('#sbIndent'), text ? apputil.indentLabel(file.model.getOptions()) : '');
  const state = $('#sbState'), ro = !!file && !file.writable, dirty = !!file && file.dirty();
  state.innerHTML = ro ? `${ICON.lock}<span>Read-only</span>` : dirty ? 'Modified' : '';
  state.title = ro ? `Read-only: ${file.binary ? 'a binary or very large file' : file.readOnlyReason || 'outside the project'}` : dirty ? 'Unsaved changes' : '';
  state.classList.toggle('hidden', !ro && !dirty);
  $('#tbBranchName').textContent = file && file.branch ? file.branch : '';
  $('#tbBranch').classList.toggle('hidden', !(file && file.branch));
  const p = proj();
  // a top view over the workspace leaves the bar to what holds everywhere: the connection, Remote,
  // ⌘K and Help (app.css .sb-cover); the hidden workspace's file, index and git facts wait for it
  const crumbs = $('#sbCrumbs'), cover = covering();
  $('#statusbar').classList.toggle('sb-cover', cover);
  if (cover) sbText(crumbs, '', true);
  else if (path && p) {
    const rel = relInProject(path);
    const parts = rel != null ? [p.name, ...rel.split('/')] : ((file && file.rel) || path).split('/').filter(Boolean);
    sbText(crumbs, parts.map((x, i) => (i === parts.length - 1 ? fileIcon(x) : '') + `<span>${esc(x)}</span>`).join('<span class="sep">›</span>'), true);
  } else sbText(crumbs, p ? esc(p.name) : '', true);
  const st = S.status || {};
  const g = $('#sbGopls');
  let gtext = '', cls = '';
  if (st.index && st.index !== 'ready') { gtext = 'Indexing…'; cls = 'busy'; }
  else if (st.gopls === 'ready' && CB.goplsFailed) { gtext = 'gopls failing'; cls = 'warn'; }
  else if (st.gopls && st.gopls.startsWith('error')) { gtext = st.gopls; cls = 'err'; }
  // idle (stopped) or ready, gopls has nothing to say: the cell shows only starting, at work, failing or missing
  else if (st.gopls && st.gopls !== 'stopped' && st.gopls !== 'ready') { gtext = 'gopls: ' + st.gopls; cls = 'busy'; }
  // a gopls that is not installed is no idle one: say so, with what installs it (palette-ide-nav.js sets it)
  if (CB.goplsMissing && cls !== 'ok' && cls !== 'busy') { gtext = 'gopls missing'; cls = 'missing'; }
  const gshort = cls === 'err' ? 'gopls error' : cls === 'busy' && gtext.startsWith('gopls') ? 'gopls…' : '';
  sbText(g, sbSay(gtext, gshort), true); g.title = cls === 'missing' ? CB.goplsMissing : cls === 'warn' ? `gopls requests fail: ${CB.goplsFailed.text}` : gtext; g.className = 'sb-gopls ' + (cls === 'missing' ? 'warn' : cls) + (gtext ? '' : ' hidden');
  fitStatusBar();
}

// fitStatusBar drops what the bar can spare, in SB_DROPS' order, while a name in its path is cut or
// the bar spills: the indent, then Copy link, then the branch, then the path, which shortens to the
// file's name (app.css #statusbar[data-drop]); short of room still (the connection lost, Remote
// Control on, in a phone's width), the line separator and encoding, then the caret, and last each
// sentence shown (the connection's, gopls') says its short form (sbSay), whole: never cut with … It measures from nothing dropped each time, so a wider
// window or shorter words give them back. Under a top view the crumbs are gone and nothing is dropped.
const SB_DROPS = [['indent', '#sbIndent'], ['link', '#sbLink'], ['branch', '#sbGit'], ['path', ''], ['facts', '#sbEol, #sbEnc'], ['caret', '#sbPos'], ['short', '']];
function fitStatusBar() {
  const bar = $('#statusbar'), crumbs = $('#sbCrumbs');
  if (!bar || !crumbs) return;
  // a dropped cell is .sb-drop as well, so the cells' separators (app.css .sb-right) pass over it
  const drop = (sel, on) => { if (sel) for (const el of document.querySelectorAll(sel)) el.classList.toggle('sb-drop', on); };
  // cut: the row or the crumbs run past their room, or a crumb is drawn with its ellipsis, by any part
  // of a pixel (wbutil.overflows: a rounded scrollWidth misses a fraction)
  const cut = () => wbutil.overflows(bar) || wbutil.overflows(crumbs) || [...crumbs.querySelectorAll(':scope > span:not(.sep)')].some(wbutil.overflows);
  const drops = [];
  bar.removeAttribute('data-drop');
  for (const [, sel] of SB_DROPS) drop(sel, false);
  if (bar.classList.contains('sb-cover') || !crumbs.getClientRects().length) return;
  const hasShort = () => [...bar.querySelectorAll('.sb-right .sb-short')].some(s => s.parentElement.closest('.sb-right > *').getClientRects().length);
  for (const [d, sel] of SB_DROPS) {
    if (!cut()) break;
    if (d === 'short' && !hasShort()) break;
    drops.push(d);
    drop(sel, true);
    bar.setAttribute('data-drop', drops.join(' '));
  }
}
// the bar's width, and its right side's as a cell there comes or goes (the connection, Remote Control).
// The fit runs on the next frame, not in the observer's callback: it resizes the right side it observes,
// which there would be a ResizeObserver loop (an error event, undelivered notifications).
if (typeof ResizeObserver === 'function' && document.getElementById('statusbar')) {
  let queued = 0;
  const ro = new ResizeObserver(() => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; fitStatusBar(); }); });
  ro.observe(document.getElementById('statusbar'));
  ro.observe(document.querySelector('#statusbar .sb-right'));
}

// updateCrumbs shows the symbols around the caret under the editor, from the outline the editor
// keeps of the file (editor.js).
function updateCrumbs() {
  const el = $('#crumbs'), f = activeFile(), c = caret(), shown = CB.groups ? CB.groups.activePath() : null;
  if (!f && !shown) { el.innerHTML = ''; return; }
  // a tab whose file is not in its editor yet (a review tab loading the next file) names the tab's
  // file, never the one the editor still holds
  if (!f || (shown && f.path !== shown)) { el.innerHTML = `<span class="c" style="color:var(--text-dimmer)">${esc(basename(shown || f.path))}</span>`; return; }
  const syms = apputil.enclosing(f.symbols ? f.symbols.list : [], c ? c.line : 0);
  if (!syms.length) { el.innerHTML = `<span class="c" style="color:var(--text-dimmer)">${esc(basename(f.path))}</span>`; return; }
  el.innerHTML = syms.map(s => `<span class="c" data-l="${s.line}" data-ch="${s.char}">${esc(apputil.crumbLabel(s))}</span>`).join('<span class="sep">›</span>');
}

// ---------------------------------------------------------------- global keys & layout

// runChord runs the first workbench chord (CB.chords) matching the key. Chords work everywhere,
// terminals included; stopping the event here keeps the key from reaching the terminal as well.
function runChord(e) {
  const chord = CB.chords.find(c => { try { return c.match(e); } catch (err) { console.error(err); return false; } });
  if (!chord) return false;
  e.preventDefault(); e.stopPropagation();
  try { chord.run(e); } catch (err) { console.error(err); }
  return true;
}

// dashShown reports whether the dashboard covers the workspace: keys typed then are not the hidden
// editor's, wherever the focus went (a click on the tab strip, a redrawn board).
// The workspace overview (overview.js) covers the workspace as the dashboard does: its keys are its own
const dashShown = () => !$('#dash').classList.contains('hidden') || !!(CB.overview && CB.overview.view());

// escapeKey closes what Esc closes outside the editors, the innermost first: a menu, a dialog, the
// bottom panel, the highlighted lines; then the editor has the keyboard again.
function escapeKey() {
  if (!$('#menu').classList.contains('hidden')) { hideMenu(); return; }
  if (document.querySelector('.modal')) { closeHelp(); return; }
  if (!$('#bottom').classList.contains('hidden')) { closeBottom(); focusEditor(); return; }
  const f = activeFile();
  if (f && f.marks) { setMarks(f, null); recordHistory(true); }
  focusEditor();
}

// KEYS runs the actions of the window key handler (apputil.appKey).
const KEYS = {
  files: () => openPalette('/'),
  recent: () => openPalette('/'),
  symbols: () => openPalette('@'),
  usages: () => editorAction('cb.findUsages'),
  declaration: () => editorAction('cb.gotoDeclaration'),
  typeDefinition: () => editorAction('cb.gotoTypeDefinition'),
  implementation: () => editorAction('cb.gotoImplementation'),
  structure: () => openPalette('@'),
  save: () => { const f = S.active && CB.files.peek(S.active); if (f) f.save(); },
  nextStep: () => goStep(S.tour.step + 1),
  prevStep: () => goStep(S.tour.step - 1),
  copyLink: () => copyLink(),
  nextChange: () => goChange(1),
  prevChange: () => goChange(-1),
  nextFileChange: () => goFileChange(1),
  prevFileChange: () => goFileChange(-1),
  toggleReviewed: () => toggleReviewed(),
  toggleFileReviewed: () => toggleFileReviewed(),
  filter: () => setChangeFilter(S.chgFilter === 'pending' ? 'all' : 'pending'),
  oldCode: () => toggleOldCode(),
  locate: () => locateInTree(),
  zoomReset: () => { const v = mdFocused(); if (v) setMdZoom(v, 1); },
  tree: () => $('#tree').focus(),
  back: () => history.back(),
  forward: () => history.forward(),
  escape: () => escapeKey(),
};

let lastShift = 0, shiftClean = false;
function initKeys() {
  window.addEventListener('keydown', e => {
    if (runChord(e)) return;
    if (ownsKeys(e.target) || dashShown()) {
      shiftClean = false;
      if (e.key === 'Escape' && !$('#menu').classList.contains('hidden') && !(e.target.closest && e.target.closest('.xterm, .monaco-editor'))) hideMenu();
      return;
    }
    if (e.key === 'Shift' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!e.repeat) {
        const now = Date.now();
        // Search Everywhere: the palette on everything, not over a dialog but the shortcuts, which it closes
        if (shiftClean && now - lastShift < 400 && !document.querySelector('.modal:not(.helpm)')) { e.preventDefault(); lastShift = 0; openPalette(''); return; }
        lastShift = now; shiftClean = true;
      }
      return;
    }
    shiftClean = false;
    // Inside an editor (its widgets and menus too) the keys are Monaco's and the editor actions',
    // but for the palette's (Go to file, Go to symbol, Recent Files), and the review letters where
    // nothing types (keyboard policy)
    const scope = CB.editor ? CB.editor.keyScope(e.target) : '';
    const input = !scope && !!(e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]'));
    const doc = !!(e.target.closest && e.target.closest('.pl-doc, .af-report, .cm-pane')); // the Plan tab's and the Report's documents (doccomments.js), and the Comments pane, whose X resolves
    const action = apputil.appKey(e, { scope, input, modal: !!document.querySelector('.modal'), tour: !!S.tour, preview: !!mdFocused(), doc });
    if (!action) return;
    if (action !== 'escape') e.preventDefault();
    if (scope) e.stopPropagation(); // Monaco must not act on it as well
    KEYS[action]();
  }, true);
  // Esc in an editor reaches this listener only when no Monaco widget took it (find, peek, hover,
  // suggest, the old code): it closes a menu or the bottom panel, else clears the highlighted lines.
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || !CB.editor || !CB.editor.keyScope(e.target) || ownsKeys(e.target)) return;
    if (!$('#menu').classList.contains('hidden')) { hideMenu(); return; }
    if (!$('#bottom').classList.contains('hidden')) { closeBottom(); return; }
    const f = activeFile();
    if (f && f.marks) { setMarks(f, null); recordHistory(true); }
  });
  window.addEventListener('focus', () => pollStatus());
  document.addEventListener('mousedown', e => {
    // A menu's own anchor (data-menu marks the workbench ones) re-renders the menu on click instead
    if (!e.target.closest('#menu, #projBtn, #tbProject, #tbBase, #chgFilter, [data-menu]')) hideMenu();
  });
  $('#crumbs').addEventListener('click', e => {
    const c = e.target.closest('.c[data-l]'), f = activeFile();
    if (c && f) openFile(f.path, { line: +c.dataset.l, col: +c.dataset.ch, center: true }).catch(() => {});
  });
}

// watchReach runs the one probe of the page (connutil): every PROBE_EVERY while the page shows, and
// at once when a view has waited for its first answer (CB.reach.check). A probe unanswered for
// PROBE_TIMEOUT is a slow server, two misses in a row an unreachable one. The status bar says so
// while Home does not show; Home says it in its own band (cb:reach). Reached again, the panes that
// said so ask again.
function watchReach() {
  const el = $('#sbConn');
  if (!el || typeof connutil === 'undefined') return;
  let net = { fails: 0, down: false, slow: false }, inflight = null, answeredAt = 0;
  const homeShows = () => { const h = document.querySelector('.hm'); return !!h && h.getClientRects().length > 0; };
  const paint = () => {
    const show = (net.down || net.slow) && !homeShows(), words = connutil.line(net);
    el.classList.toggle('hidden', !show);
    if (!show) return;
    if (el.dataset.words === words) return;
    el.dataset.words = words;
    el.innerHTML = `<span title="${esc(words)}">${sbSay(words, connutil.short(net))}</span><button class="sb-conn-retry" title="${esc(connutil.WORDS.retryTip)}">${esc(connutil.WORDS.retry)}</button>`;
  };
  // ask is one probe, given up as slow after PROBE_TIMEOUT whether or not the fetch honours its signal
  async function ask() {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = 0;
    const late = new Promise(r => { timer = setTimeout(() => { if (ctl) ctl.abort(); r('late'); }, connutil.PROBE_TIMEOUT); });
    try {
      const res = await Promise.race([fetch(connutil.PROBE_PATH, { cache: 'no-store', hold: false, ...(ctl ? { signal: ctl.signal } : {}) }), late]);
      return res === 'late' ? { ok: false, timedOut: true } : { ok: connutil.answered(res.status), timedOut: false };
    } catch (e) {
      return { ok: false, timedOut: !!(ctl && ctl.signal.aborted) };
    } finally { clearTimeout(timer); }
  }
  function probe(force) {
    if (inflight) return inflight;
    inflight = (async () => {
      const { ok, timedOut } = await ask();
      if (ok) answeredAt = Date.now();
      const was = net;
      net = force && !ok && !timedOut ? { fails: connutil.DOWN_AFTER, down: true, slow: false } : connutil.reach(net, ok, { timedOut });
      paint();
      if (was.down !== net.down || was.slow !== net.slow) emit('reach', { down: net.down, slow: net.slow });
      if (was.down && !net.down) for (const b of document.querySelectorAll('.pa-down [data-pa="retry"]')) b.click();
      return ok;
    })().finally(() => { inflight = null; });
    return inflight;
  }
  // check probes now unless one is out or one answered in the last 5 s
  const check = () => (inflight || Date.now() - answeredAt < 5000 ? inflight || Promise.resolve(true) : probe(false));
  el.addEventListener('click', e => {
    if (!e.target.closest('.sb-conn-retry')) return;
    probe(true);
    for (const b of document.querySelectorAll('[data-pa="retry"]')) if (b.getClientRects().length) b.click();
  });
  setInterval(() => { if (!document.hidden) probe(false); else paint(); }, connutil.PROBE_EVERY);
  CB.on('dash-view', paint);
  window.CB = window.CB || {};
  CB.reach = { probe: (force = true) => probe(force), check, down: () => net.down, slow: () => net.slow, state: () => ({ ...net }) };
}

// initChrome fills the strips and the status bar with their icons and wires the status bar's ?
// (Help); palette.js wires what opens the search ([data-search]: the rail's icon, the status bar's ⌘K).
function initChrome() {
  const ic = (sel, name, size = 16) => { for (const el of document.querySelectorAll(sel)) el.insertAdjacentHTML('afterbegin', CB.icon(name, size)); };
  ic('#sbHelp', 'help');
  ic('#sbLink', 'link', 12);
  for (const el of document.querySelectorAll('[title]')) { const tip = wbutil.keyTip(el.title); if (tip !== el.title) el.title = tip; } // the page's own tooltips name their keys the one way
  for (const [sel, name, label] of [['[data-view="project"]', 'folder', 'Project'], ['[data-view="changes"]', 'diff', 'Changes'], ['[data-lpane="find"]', 'search', 'Find'], ['[data-bpane="agent"]', 'bot', 'Agent'], ['[data-bpane="terminal"]', 'terminal', 'Terminals']]) {
    ic('.vstrip ' + sel, name);
    $('.vstrip ' + sel).insertAdjacentHTML('beforeend', `<span class="vs-label">${label}</span>`);
  }
  ic('#lsWorkspaces', 'grid');
  renderWorkspacesItem();
  $('#sbHelp').addEventListener('click', () => (CB.helpOverlay ? CB.helpOverlay.open() : openHelp()));
  renderHeads();
}

// The splitters are wired in initRight, with the slots they resize.
function initSplitters() {}

function drag(handle, onMove, getStart, axis) {
  handle.addEventListener('mousedown', e => {
    e.preventDefault();
    const s0 = axis === 'x' ? e.clientX : e.clientY, start = getStart();
    const mv = ev => onMove((axis === 'x' ? ev.clientX : ev.clientY) - s0, start);
    const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); document.body.style.cursor = ''; handle.classList.remove('dragging'); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
    handle.classList.add('dragging');
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
  });
}

// initEditor follows the editor: the tab shown and its caret (status bar, breadcrumbs, tree,
// recent files, the address bar), lines marked from a gutter, the outline, files edited and saved,
// and the groups' editors and review tabs for the Markdown previews.
function initEditor() {
  CB.on('active', ({ path, kind }) => {
    updateStatusBar(); updateCrumbs();
    if (!path) return;
    if (kind === 'file') {
      S.recent = [path, ...S.recent.filter(p => p !== path)].slice(0, 50);
      saveSession();
    }
    const rel = relInProject(path);
    if (rel != null && treeRows().some(r => r.dataset.p === rel)) selectTreeRow(rel, true);
  });
  CB.on('caret', () => { updateStatusBar(); updateCrumbs(); scheduleHistoryUpdate(); });
  CB.on('marks', d => { updateLinkButton(); if (d.source === 'gutter') recordHistory(true); });
  CB.on('symbols', d => { if (d.path === S.active) updateCrumbs(); });
  for (const name of ['file-dirty', 'file-saved', 'file-reloaded', 'file-conflict']) CB.on(name, d => { if (d.path === S.active) updateStatusBar(); });
  CB.monaco.then(wireMarkdown, () => { /* boot reports it */ });
}

// ---------------------------------------------------------------- boot

// bootRetry re-asks what boot waits on (the "Try again" of its "Still loading…"), so a first answer
// that never comes can be asked for again; the first answer of either wins.
let bootRetry = null;
function askAgain(ask) {
  return new Promise((resolve, reject) => {
    let out = 0, settled = false;
    const settle = (fn, v) => { if (settled) return; settled = true; bootRetry = null; fn(v); };
    const go = () => { out++; Promise.resolve().then(ask).then(v => settle(resolve, v), e => { if (--out === 0 || e.unauthorized) settle(reject, e); }); };
    bootRetry = go;
    go();
  });
}

// paintBoot is the project tree's first paint while boot waits on the server: the one answer
// state's stages (paneutil.loading), never "No project" before the projects answered.
function paintBoot() {
  if (CB.boot.done || !CB.pane) return;
  const tree = $('#tree');
  if (tree) tree.innerHTML = paneutil.loading({ rows: 6, waited: CB.pane.waiting('boot', paintBoot).waited() });
}

function booted() {
  if (CB.boot.done) return;
  if (CB.pane) CB.pane.answered('boot');
  CB.boot.done = true;
  emit('booted');
  if (CB.reach) CB.reach.check();
}

async function boot() {
  watchReach();
  paintBoot();
  $('#tree').addEventListener('click', e => { if (!CB.boot.done && e.target.closest('[data-pa="retry"]') && bootRetry) { bootRetry(); if (CB.reach) CB.reach.probe(); } });
  await askAgain(() => wbprofile.load());
  emit('profile'); // what waits for the profile shows now: the Dashboard a reload brings back
  initMdZoom();
  initTree(); initBottom(); initRight(); initKeys(); initSplitters(); initEditor();
  $('#projBtn').addEventListener('click', e => openProjectMenu(e.currentTarget));
  $('#tbBase').addEventListener('click', e => openBaseMenu(e.currentTarget));
  $('#chgPrev').addEventListener('click', () => goChange(-1));
  $('#chgNext').addEventListener('click', () => goChange(1));
  // a click on an off button's icon still reaches it, so each one checks it is on (w127b)
  const whenOn = run => e => { if (!e.currentTarget.disabled) run(e); };
  $('#chgFileUp').addEventListener('click', whenOn(() => goFileChange(-1)));
  $('#chgFileDown').addEventListener('click', whenOn(() => goFileChange(1)));
  $('#chgMark').addEventListener('click', whenOn(toggleReviewed));
  $('#chgFilter').addEventListener('click', e => openReviewMenu(e.currentTarget));
  initChrome();
  $('#sbLink').addEventListener('click', whenOn(copyLink));
  await document.fonts.ready.catch(() => {});
  await askAgain(loadProjects);
  if (CB.pane) CB.pane.answered('boot'); // the tree is the projects' now: switchProject paints it
  // Files open in Monaco, so nothing opens before it loaded; without it the tree still works
  await CB.monaco.catch(err => CB.notify.fail({ text: 'Cannot load the editor: ' + err.message }));
  // A reload's walkthrough comes back at its step, the right panel staying as its place left it
  const nav = performance.getEntriesByType('navigation')[0];
  const { link, tour } = apputil.reloadLink(resolveLink(new URLSearchParams(location.hash.slice(1))), nav && nav.type);
  let pid = link && link.pid ? link.pid : store.get('project', null);
  if (!S.projects.some(p => p.id === pid)) pid = S.projects[0] ? S.projects[0].id : null;
  // A reload's own address: the layout puts the caret, selection and scroll back where they were
  const own = apputil.ownLink(link, pid && CB.groups ? CB.groups.savedSpot(pid) : null);
  await switchProject(pid, { restore: true, skipActive: !own && !!(link && (link.path || link.tour)), boot: true });
  booted();
  if (tour && S.pid === pid) await loadTour(tour.raw, tour.step, false, { show: false });
  if (link && !own && S.pid === pid) await openDeepLink(link); // unless a workspace tab was picked meanwhile
  if (!S.projects.length) { if (!(window.CB && CB.setup && CB.setup.pending)) addProjectDialog(); }
  else restoreBottom();
  emit('ready');
}

// bootFailed shows why Workbench could not start in place of the app, which drew nothing, with a
// Reload button: the profile could not be read, so no view would show the user's own.
function bootFailed(err) {
  $('#app').classList.add('hidden');
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = '<div class="form"><h2>Workbench</h2><div class="err"></div><div class="row-btns"><button class="btn primary">Reload</button></div></div>';
  $('.err', m).textContent = 'Cannot start Workbench: ' + err.message;
  $('button', m).addEventListener('click', () => location.reload());
  document.body.appendChild(m);
}

// Boot waits for DOMContentLoaded, so the editor and workbench scripts after app.js register their
// hooks first. It reads the profile before anything else: without it, it stops and says why.
addEventListener('DOMContentLoaded', () => boot().catch(err => {
  console.error(err);
  if (err.unauthorized) return;
  if (!wbprofile.isLoaded()) bootFailed(err);
  else CB.notify.fail({ text: 'Cannot start Workbench: ' + err.message });
}));
