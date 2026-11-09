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

async function api(path, params = {}, opts = {}) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch('/api/' + path + (qs ? '?' + qs : ''), opts);
  if (res.status === 401) { location.href = '/login.html' + location.hash; throw new Error('unauthorized'); }
  if (!res.ok) throw new Error((await res.text()).trim() || res.statusText);
  return res.json();
}

// scrollIntoView also scrolls overflow:hidden ancestors (the whole layout); only scroll the container.
function reveal(el, container, center) {
  if (!el || !container) return;
  const er = el.getBoundingClientRect(), cr = container.getBoundingClientRect();
  if (center) { if (er.top < cr.top || er.bottom > cr.bottom) container.scrollTop += er.top - cr.top - container.clientHeight / 2; return; }
  if (er.top < cr.top) container.scrollTop -= cr.top - er.top;
  else if (er.bottom > cr.bottom) container.scrollTop += er.bottom - cr.bottom;
}

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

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
  rpTabs: {},     // the same for the right panel's tabs (data-rp: agent, terminal, walkthrough, ticket, prs, plan, artifacts), and offered(); CB.rp is its API
  help: [],       // [keys, description] rows appended to the keyboard shortcuts dialog
};
const emit = CB.emit;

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
  folder: '<svg class="ic" viewBox="0 0 16 16"><path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z" fill="none" stroke="#AFB1B3" stroke-width="1.1" stroke-linejoin="round"/></svg>',
  folderIgn: '<svg class="ic" viewBox="0 0 16 16"><path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z" fill="none" stroke="#C9A26D" stroke-width="1.1" stroke-linejoin="round"/></svg>',
  module: '<svg class="ic" viewBox="0 0 16 16"><path d="M1.5 3.5h4.3l1.5 1.5h7.2v8.5h-13z" fill="none" stroke="#AFB1B3" stroke-width="1.1" stroke-linejoin="round"/><rect x="9" y="9" width="6" height="6" rx="1" fill="#3592C4"/></svg>',
  go: '<svg class="ic" viewBox="0 0 16 16"><path d="M3 1.5h7l3 3v10H3z" fill="#2A3B52" stroke="#4C9CE0" stroke-width="1"/><text x="8" y="12.2" text-anchor="middle" font-size="5.6" font-weight="700" fill="#7EC3FF" font-family="Inter,sans-serif">GO</text></svg>',
  gotest: '<svg class="ic" viewBox="0 0 16 16"><path d="M3 1.5h7l3 3v10H3z" fill="#2A3B52" stroke="#4C9CE0" stroke-width="1"/><text x="8" y="12.2" text-anchor="middle" font-size="5.6" font-weight="700" fill="#7EC3FF" font-family="Inter,sans-serif">GO</text><circle cx="12.5" cy="12.5" r="3" fill="#5FB865"/></svg>',
  md: '<svg class="ic" viewBox="0 0 16 16"><text x="8" y="11.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="#548AF7" font-family="Inter,sans-serif">M↓</text></svg>',
  file: '<svg class="ic" viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#AFB1B3" stroke-width="1"/></svg>',
  cfg: '<svg class="ic" viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#AFB1B3" stroke-width="1"/><path d="M5.5 8h5M5.5 10.5h5" stroke="#E5C07B" stroke-width="1.1"/></svg>',
  code: '<svg class="ic" viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#AFB1B3" stroke-width="1"/><path d="M6.5 7.5l-1.5 1.5 1.5 1.5M9.5 7.5l1.5 1.5-1.5 1.5" fill="none" stroke="#C77DBB" stroke-width="1.1"/></svg>',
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
  const colors = ['#C27D3E', '#3D8BCD', '#7A57D1', '#3D9A6A', '#C24E6A', '#A0862E', '#2E8C9A'];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}
const gitBadge = (branch, dirty) => branch ? `<span class="tbranch">${esc(branch)}</span>${dirty ? '<span class="tdirty" title="Uncommitted changes">★</span>' : ''}` : '';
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
let restoring = false; // S holds the project only partly while switchProject runs: don't save it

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
// show again with that project's tabs.
async function switchProject(pid, { restore = true, skipActive = false } = {}) {
  const gen = ++switchGen, prev = S.pid;
  saveSession();
  restoring = true;
  try {
    if (prev && prev !== pid) {
      CB.groups.persist();
      const name = (proj() || {}).name || prev;
      if (!(await CB.files.disposeProject(prev))) toast(`Kept the unsaved changes in ${name}: they show again when you switch back`, 5000);
      if (gen !== switchGen) return;
    }
    CB.groups.reset();
    S.tree.clear(); S.treeSel = null; S.treeVersion = -1; S.status = {};
    S.pid = pid;
    swapTour(pid);
    const base = store.get('base.' + pid, '');
    S.base = typeof base === 'string' ? base : '';
    S.reviewList = store.get('reviewed.' + pid, []);
    S.reviewed = new Set(S.reviewList);
    setChanges(null);
    const p = proj();
    S.expanded = new Set(store.get('expanded.' + pid, []));
    S.recent = store.get('recent.' + pid, []);
    renderProjectWidgets();
    updateStatusBar(); updateCrumbs();
    emit('project', { pid, prev });
    if (gen !== switchGen) return;
    if (!p) $('#tree').innerHTML = '<div class="tree-msg">No project yet. Use the project menu above to add a folder.</div>';
    else {
      store.set('project', pid);
      await refreshTree(true);
      if (gen !== switchGen) return;
      pollStatus();
      loadChanges();
      if (restore) restoreTabs(pid, skipActive);
    }
  } finally {
    if (gen === switchGen) restoring = false;
  }
  emit('project-loaded', { pid });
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

function renderProjectWidgets() {
  const p = proj();
  // Without a project, the workspace tab shown names it: a ticket workspace still to come, or gone
  const ws = !p && CB.ws ? CB.ws.active() : null;
  const name = p ? p.name : ws ? ws.key || basename(ws.path) : 'No project';
  $('#projBtnName').textContent = name;
  $('#tbProjName').textContent = name;
  const badge = $('#tbProjBadge');
  badge.textContent = p || ws ? projectInitials(name) : '?';
  badge.style.background = p ? projectColor(p.name) : '#555';
  document.title = p || ws ? `${name} – Workbench` : 'Workbench';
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
        html: `<span class="mcheck">${pr.id === S.pid ? '✓' : ''}</span>${indent}${tw}<span class="pbadge" style="background:${projectColor(pr.name)}">${esc(projectInitials(pr.name))}</span><span>${esc(pr.name)}</span>`,
        title: pr.path,
        action: e => { if (e.target.closest('.tw') && n.children.length) return toggle(n.key); if (pr.id !== S.pid) switchProject(pr.id); },
      });
      else items.push({ html: `<span class="mcheck"></span>${indent}${tw}${ICON.folder}<span class="mfolder">${esc(n.name)}</span>`, title: n.key, action: () => toggle(n.key) });
      if (open) walk(n.children, depth + 1);
    }
  };
  walk(projectTree(S.projects), 0);
  if (items.length) items.push('sep');
  items.push({ html: '<span class="mcheck">+</span><span>Add Project…</span>', action: addProjectDialog });
  if (p) {
    items.push('sep');
    items.push({ html: `<span class="mcheck">${p.show_ignored ? '✓' : ''}</span><span>Show Ignored &amp; Generated Files</span>`, action: async () => {
      const r = await api('projects/settings', { project: p.id, show_ignored: p.show_ignored ? '0' : '1' }, { method: 'POST' });
      p.show_ignored = r.show_ignored; S.tree.clear(); refreshTree(true);
    } });
    items.push({ html: '<span class="mcheck">⟳</span><span>Reindex Project</span>', action: async () => { await api('projects/reindex', { project: p.id }, { method: 'POST' }); toast('Reindexing ' + p.name + '…'); setTimeout(() => refreshTree(true), 1500); } });
    items.push({ html: `<span class="mcheck"></span><span>${p.auto ? 'Hide' : 'Remove'} “${esc(p.name)}” from List</span>`, action: async () => {
      const verb = p.auto ? 'Hide' : 'Remove';
      if (!(await CB.confirm({ title: `${verb} project "${p.name}" from the list?`, text: 'Files on disk are not touched.', ok: verb }))) return;
      await api('projects', { project: p.id }, { method: 'DELETE' });
      store.set('tabs.' + p.id, []);
      CB.groups.forget(p.id);
      await loadProjects();
      switchProject(S.projects[0] ? S.projects[0].id : null);
    } });
  }
  showMenu(anchor, items);
}

function showMenu(anchor, items) {
  const m = $('#menu');
  m.innerHTML = '';
  for (const it of items) {
    if (it === 'sep') { m.insertAdjacentHTML('beforeend', '<div class="msep"></div>'); continue; }
    const d = document.createElement('div');
    d.className = 'mi'; d.innerHTML = it.html;
    if (it.title) d.title = it.title;
    // An action returning true keeps the menu open (it re-rendered it, so the click target is gone)
    d.addEventListener('click', e => { if (it.action(e) === true) e.stopPropagation(); else hideMenu(); });
    m.appendChild(d);
  }
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - 540)) + 'px';
  m.classList.remove('hidden');
  // Below the anchor, or above it when only that fits (anchors in the bottom panel or status bar)
  const h = m.offsetHeight;
  m.style.top = (r.bottom + 4 + h > innerHeight - 8 && r.top - 4 - h >= 8 ? r.top - 4 - h : r.bottom + 4) + 'px';
}
const hideMenu = () => { projMenuSeq++; $('#menu').classList.add('hidden'); };

function addProjectDialog() {
  const back = $('#modalBack');
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="form"><h2>Add Project</h2>
    <label>Folder</label><input class="path" spellcheck="false" placeholder="${esc(wbprofile.get().dirs.clones || '~')}/..." autocomplete="off">
    <div class="sugg hidden"></div>
    <label>Name</label><input class="name" spellcheck="false" placeholder="defaults to folder name">
    <div class="err"></div>
    <div class="row-btns"><button class="btn cancel">Cancel</button><button class="btn primary ok">Add &amp; Index</button></div></div>`;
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
  if (force) S.tree.clear();
  const dirs = ['', ...[...S.expanded].sort()];
  await Promise.all(dirs.map(d => fetchDir(d).catch(err => { if (pid === S.pid && !projectGone(err)) S.expanded.delete(d); })));
  if (pid === S.pid && gen === switchGen) renderTree();
}

function renderTree() {
  const p = proj();
  const el = $('#tree');
  if (!p) return;
  const out = [];
  const rootOpen = !S.expanded.has('!root');
  out.push(`<div class="trow root ${rootOpen ? 'open' : ''} ${S.treeSel === '' ? 'sel' : ''}" data-p="" data-d="1" style="padding-left:6px"><span class="tw">${ICON.chev}</span>${ICON.folder}<span class="tn">${esc(p.name)}</span>${gitBadge(S.status.branch, S.status.dirty)}<span class="tpath">${esc(p.path.replace(/^\/(home|Users)\/[^/]+/, '~'))}</span></div>`);
  const walk = (dir, depth) => {
    const ents = S.tree.get(dir);
    if (!ents) return;
    for (const e of ents) {
      const rel = dir ? dir + '/' + e.name : e.name;
      const pad = 6 + depth * 18;
      const cls = ['trow'];
      if (e.ignored) cls.push('ign');
      if (S.treeSel === rel) cls.push('sel');
      if (e.dir) {
        const open = S.expanded.has(rel) && S.tree.has(rel);
        if (open) cls.push('open');
        if (S.chgPending.has(rel)) cls.push('chg-M');
        out.push(`<div class="${cls.join(' ')}" data-p="${esc(rel)}" data-d="1" style="padding-left:${pad}px" title="${e.reason ? esc(e.reason) : ''}"><span class="tw">${ICON.chev}</span>${e.ignored ? ICON.folderIgn : ICON.folder}<span class="tn">${esc(e.name)}</span>${gitBadge(e.branch, e.dirty)}</div>`);
        if (open) walk(rel, depth + 1);
      } else {
        if (e.name.endsWith('_test.go')) cls.push('test');
        const chg = changeClass(p.path + '/' + rel);
        if (chg) cls.push(chg);
        out.push(`<div class="${cls.join(' ')}" data-p="${esc(rel)}" style="padding-left:${pad}px" title="${e.reason ? esc(e.reason) : ''}"><span class="tw"></span>${fileIcon(e.name)}<span class="tn">${esc(e.name)}</span></div>`);
      }
    }
  };
  if (rootOpen) walk('', 1);
  el.innerHTML = out.join('');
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
    if (!S.tree.has(rel)) await fetchDir(rel);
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

function initTree() {
  const el = $('#tree');
  el.addEventListener('click', e => {
    const row = e.target.closest('.trow'); if (!row) return;
    const rel = row.dataset.p, p = proj();
    selectTreeRow(rel);
    if (row.dataset.d) toggleDir(rel);
    else if (p) openFile(p.path + '/' + rel, { focus: false }).catch(() => {});
  });
  el.addEventListener('dblclick', e => {
    const row = e.target.closest('.trow'); if (!row || row.dataset.d) return;
    focusEditor();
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
  $('#btnCollapse').addEventListener('click', () => { S.expanded.clear(); renderTree(); saveSession(); });
}

// ---------------------------------------------------------------- changes against the base branch
// The base is main by default: gutter bars (editor.js), tree and tab colors, next/previous change,
// review marks.

let changesSeq = 0;

async function loadChanges() {
  if (!S.pid) return;
  const pid = S.pid, seq = ++changesSeq;
  let res;
  try { res = await api('changes', { project: pid, base: S.base }); } catch (err) { projectGone(err); return; }
  if (pid === S.pid && seq === changesSeq) setChanges(res);
}

function setChanges(res) {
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
  const item = (on, label, key, action) => ({ html: `${check(on)}<span>${esc(label)}</span>${key ? `<span class="msub">${esc(key)}</span>` : ''}`, action });
  const rv = activeReview(), f = activeFile(), c = caret(), path = S.active;
  const atChange = rv ? rv.state().current >= 0 : !!(f && c && stopIndexAt(S.chgStops, f.path, c.line) >= 0);
  const fileState = path ? fileReview(S.chgStops, path, S.reviewed) : null;
  const items = [
    item(S.chgFilter === 'all', 'All changes', 'U', () => setChangeFilter('all')),
    item(S.chgFilter === 'pending', 'Unreviewed changes', 'U', () => setChangeFilter('pending')),
    'sep',
  ];
  if (atChange) items.push(item(false, 'Toggle reviewed: change at caret', 'X', toggleReviewed));
  if (fileState) items.push(item(false, fileState === 'all' ? 'Mark file as not reviewed' : 'Mark file as reviewed', 'Shift+X', toggleFileReviewed));
  const mine = new Set(S.chgStops.map(st => st.key));
  if (S.reviewList.some(k => mine.has(k))) items.push(item(false, 'Clear all review marks', '', () => setReviewed([...mine], false)));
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

// updateChangePos shows "n/m" between the arrows, n being the change the caret is in ("-" if none),
// for all changes and for the open file's.
function updateChangePos() {
  const el = $('#chgPos');
  if (!el) return;
  const stops = navStops(), path = S.active, c = caret(), line = c ? c.line : -1;
  const i = path ? stopIndexAt(stops, path, line) : -1;
  el.textContent = S.chgStops.length ? `${i < 0 ? '-' : i + 1}/${stops.length}` : '';
  const mine = path ? stops.filter(st => st.path === path) : [];
  const j = path ? stopIndexAt(mine, path, line) : -1;
  const changed = !!path && S.chgByPath.has(path);
  $('#chgFile').classList.toggle('hidden', !changed);
  $('#chgFilePos').textContent = `${j < 0 ? '-' : j + 1}/${mine.length}`;
  $('#chgFileUp').disabled = $('#chgFileDown').disabled = !mine.length;
  // The checkbox shows and toggles the change at the caret
  const k = changed ? stopIndexAt(S.chgStops, path, line) : -1;
  const mark = $('#chgMark');
  mark.disabled = k < 0;
  mark.classList.toggle('on', k >= 0 && S.reviewed.has(S.chgStops[k].key));
  mark.title = k < 0 ? 'Put the caret in a change to mark it as reviewed' : S.reviewed.has(S.chgStops[k].key) ? 'Reviewed; click to clear (X)' : 'Mark change as reviewed and go to the next (X)';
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
  b.classList.toggle('hidden', !f);
  b.title = f && f.marks ? `Copy link to lines ${formatRanges(f.marks)} (Alt+Shift+C)` : 'Copy link to this line or selection (Alt+Shift+C)';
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

// The bottom tool window has a tab per .btab[data-t]: Usages, and Find, Annotate and History
// (findinfiles.js, gitpanel.js). Elements with data-pane, panes and head widgets alike, show only
// while their tab is the active one. The walkthrough and the terminal live in the right panel:
// their old tabs ('tour', 'terminal') show there. Its height (bottomH) and tab, and whether it
// shows (bottom), are kept for the next page.
const usagesHead = { title: '', count: '' };
let bottomPrev = null; // the tab shown before the current one, for dismissUsages

// bottomHeight is the stored height of the panel, kept within what the window leaves.
function bottomHeight() {
  const h = +store.get('bottomH', 280);
  return Number.isFinite(h) && h >= 80 ? Math.round(Math.min(h, Math.max(80, innerHeight * 0.75))) : 280;
}

// restoreBottom shows the panel again if the page before left it showing Find: its last query
// searched again. The other tabs' contents came from a search or a selection the page no longer has.
function restoreBottom() {
  const b = store.get('bottom', null), last = store.get('find.last', null), history = store.get('find.history', []);
  if (!b || typeof b !== 'object' || !b.open || b.tab !== 'find' || !S.pid || !CB.find) return;
  const query = typeof last === 'string' ? last : Array.isArray(history) && typeof history[0] === 'string' ? history[0] : undefined;
  CB.find.open({ query, focus: false });
}

function openBottom(title, html, count) {
  usagesHead.title = title; usagesHead.count = count;
  $('#bList').innerHTML = html;
  $('#bTabUsages').classList.remove('hidden');
  showBottom('usages');
}

function showBottom(tab) {
  if (tab === 'tour' || tab === 'terminal') { showRight(tab === 'tour' ? 'walkthrough' : tab); return; }
  const open = !$('#bottom').classList.contains('hidden');
  if (!open) bottomPrev = null;
  else if (S.bottomTab !== tab) { bottomHook(S.bottomTab, 'hide'); bottomPrev = S.bottomTab; }
  S.bottomTab = tab;
  store.set('bottom', { tab, open: true });
  $('#bottom').classList.remove('hidden');
  $('#splitBottom').classList.remove('hidden');
  $('#bottom').style.height = bottomHeight() + 'px';
  for (const b of document.querySelectorAll('#bottom .btab')) b.classList.toggle('active', b.dataset.t === tab);
  for (const el of document.querySelectorAll('#bottom [data-pane]')) el.classList.toggle('hidden', el.dataset.pane !== tab);
  if (tab === 'usages') { $('#bTitle').innerHTML = usagesHead.title; $('#bCount').textContent = usagesHead.count; }
  else { $('#bTitle').textContent = ''; $('#bCount').textContent = ''; }
  bottomHook(tab, 'show');
  emit('bottom', { tab });
}

// dismissUsages backs out of a usages search that showed nothing worth listing: back to the tab it
// replaced, else closed.
function dismissUsages() {
  if (S.bottomTab !== 'usages' || $('#bottom').classList.contains('hidden')) return;
  if (bottomPrev && bottomPrev !== 'usages') showBottom(bottomPrev); else closeBottom();
}

function closeBottom() {
  if (!$('#bottom').classList.contains('hidden')) bottomHook(S.bottomTab, 'hide');
  store.set('bottom', { tab: S.bottomTab || null, open: false });
  $('#bottom').classList.add('hidden');
  $('#splitBottom').classList.add('hidden');
  emit('bottom', null);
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

// ---------------------------------------------------------------- right panel
// The right tool window sits beside the editor and beside the dashboard, which leaves it uncovered.
// Beside the editor it has the workspace's tools, a Terminal, a Walkthrough and an Agent tab (agent.js,
// about the workspace), a Ticket tab while the workspace has a ticket (its details as the board's
// drawer shows them), a PRs tab for a workspace with pull requests (prs.js), a Plan tab for one
// whose ticket has a plan (plan.js, Alt+3) and an Artifacts tab for a ticket's workspace with QA
// captures or reports (artifacts.js, Alt+4); beside the board an Agent tab about the board, and the
// Terminal once a session showed there (the board's Attach, Alt+F12), so a session can be watched
// next to the board.
// Each place keeps its own tab, whether the panel shows and its width: the board, and each workspace
// (a workspace not seen yet takes them from the workspace left last, the Terminal in place of a PRs,
// Plan or Artifacts tab, which may not apply there). localStorage keeps them as rp.places, so a
// reload or a crash finds each place as it was left. A terminal shown beside the board stays in view
// when the board goes.
// The right strip's buttons open it. CB.rp is its API; cb:rpanel {tab, via} tells which tab it shows,
// null when it hides; CB.rpTabs[tab] = {show(), hide()} hooks into a tab showing and leaving, and
// offered() into whether its strip button shows.

const RP_PLACES = apputil.RP_PLACES; // the tabs each place may show
const RP_WIDTH = 640, RP_MIN = 280, RP_EDITOR = 360; // px: default width, narrowest, editor width kept beside it
const RP_KEPT = 60; // places rp.places keeps, those left last
// place is where the panel is now, key its name in places (placeKey); termBeside that the terminal
// showed beside the board since it showed.
const right = { place: 'editor', key: 'editor', tab: 'terminal', shown: false, max: false, termBeside: false };
// places holds how each place left the panel, {tab, shown, w, at}, by placeKey.
const places = apputil.cleanPlaces(store.get('rp.places', {}));

const walkShown = () => right.shown && right.tab === 'walkthrough';
// rightPlace is where the panel is: beside the board while the dashboard shows, else the editor.
const rightPlace = () => ($('#dash').classList.contains('hidden') ? 'editor' : 'board');
// rightTabs are the tabs the panel offers where it is (apputil.placeTabs), rightTools the right
// strip's buttons there: the Ticket tab is offered until the board and the ask spaces tell that the
// workspace shown has no ticket (rightTicket), its button once they tell which it has.
const rightTabs = () => apputil.placeTabs(right.place, { beside: right.termBeside, ticket: rightTicket() !== '' });
const rightTools = () => (right.place === 'board' ? rightTabs() : apputil.placeTabs('editor', { ticket: !!rightTicket() }));
// rightRoom is the width the panel leaves the rest: the right strip, the tool strip, the sidebar and
// RP_EDITOR of editor. As --rp-room it caps the panel in app.css, which follows the window's width.
const rightRoom = () => $('#rstrip').offsetWidth + $('#toolstrip').offsetWidth + $('#sidebar').offsetWidth + RP_EDITOR;
const rightClamp = w => Math.round(Math.max(RP_MIN, Math.min(innerWidth - rightRoom(), w)));
// The width goes in --rp-w, which a maximized panel leaves aside (app.css)
const setRightWidth = w => $('#rpanel').style.setProperty('--rp-w', w + 'px');
const rightWidth = () => parseFloat($('#rpanel').style.getPropertyValue('--rp-w')) || RP_WIDTH;
// placeWidth is a place's width, or the one set last anywhere (rpW) for a place that has none.
const placeWidth = st => Math.max(RP_MIN, (st && st.w) || +store.get('rpW', RP_WIDTH) || RP_WIDTH);

// placeKey names a place: the board, the workspace shown (by its directory), or the editor of no
// workspace.
function placeKey(place) {
  if (place === 'board') return 'board';
  const ws = CB.ws && CB.ws.active();
  return ws ? 'ws:' + ws.path : 'editor';
}

// keepPlace records the panel as its place has it now, and keeps the places in localStorage.
function keepPlace() {
  places[right.key] = { tab: right.tab, shown: right.shown, w: rightWidth(), at: Date.now() };
  for (const k of Object.keys(places).sort((a, b) => places[b].at - places[a].at).slice(RP_KEPT)) delete places[k];
  store.set('rp.places', places);
}

// placeState is how the place named key left the panel (apputil.placeState).
const placeState = key => apputil.placeState(places, key);

// TASK_LAYOUT is how a task space (a workspace whose root holds TASK.md, CB.ws.isTask) and an ask
// space (a PR or main workspace, CB.ws.isAsk) show the panel the first time they show: its Agent
// tab, maximized. After that the place keeps the panel as it was left, as every workspace does.
const TASK_LAYOUT = { tab: 'agent', shown: true, w: 0, max: true };

// entryOf is how the place named key shows the panel as it comes: as the place left it, but a task
// or ask space never shown before in the agent layout.
function entryOf(key) {
  const path = key.startsWith('ws:') ? key.slice(3) : '';
  const agentFirst = !!path && !places[key] && !!CB.ws && [CB.ws.isTask, CB.ws.isAsk].some(is => typeof is === 'function' && is(path));
  return agentFirst ? { ...TASK_LAYOUT } : placeState(key);
}

// rightOffered reports whether a tool's script offers its strip button where the panel is
// (CB.rpTabs[tab].offered: the PRs tool beside a workspace with pull requests, the Plan tab beside
// one whose ticket has a plan, the Artifacts tool beside a ticket's workspace with captures or
// reports); a tool without the hook always has its button.
function rightOffered(tab) {
  const h = CB.rpTabs[tab];
  if (!h || typeof h.offered !== 'function') return true;
  try { return !!h.offered(); } catch (err) { console.error(err); return false; }
}

function renderRight() {
  const on = right.shown, tools = rightTools(), ticket = rightTicket();
  $('#rpanel').classList.toggle('hidden', !on);
  $('#splitRight').classList.toggle('hidden', !on || right.max);
  $('#app').classList.toggle('rp-max', on && right.max);
  $('#rpMax').title = right.max ? 'Restore (double-click the header)' : 'Maximize (double-click the header)';
  for (const el of document.querySelectorAll('#rpanel [data-rp-pane]')) el.classList.toggle('hidden', el.dataset.rpPane !== right.tab);
  for (const b of document.querySelectorAll('#rstrip [data-rtool]')) {
    b.classList.toggle('hidden', !tools.includes(b.dataset.rtool) || !rightOffered(b.dataset.rtool));
    b.classList.toggle('active', on && b.dataset.rtool === right.tab);
  }
  $('#rstrip [data-rtool="agent"]').title = right.place === 'board' ? 'Agent: ask about the board' : 'Agent: ask about this workspace';
  $('#rstrip [data-rtool="ticket"]').title = `Ticket${ticket ? ': ' + ticket : ''} (${TICKET_SHORTCUT})`;
  keepPlace();
}

// enterPlace gives the panel next, the state the place named key left it in (entryOf), maximized
// only when next says so, and runs the show hook of the tab that comes; a tab the place does not
// offer leaves the panel hidden, and a board left showing its terminal shows it again
// (apputil.placeEntry). The caller ran the leaving tab's hide hook. It answers the tab shown now.
function enterPlace(key, next) {
  right.key = key;
  const st = apputil.placeEntry(right.place, next, right.termBeside, rightTicket() !== '');
  Object.assign(right, { tab: st.tab, shown: st.shown, termBeside: st.beside, max: !!next.max && st.shown });
  setRightWidth(placeWidth(next));
  renderRight();
  const now = right.shown ? right.tab : null;
  if (now) rightHook(now, 'show');
  return now;
}

// followPlace moves the panel to where it is now, once the dashboard showed or hid: the tab shown
// leaves, and how the place left the panel comes back, a terminal beside the board staying in view
// beside the editor. The panel's functions look first, so that a dashboard hidden a moment ago, whose
// cb:dash is still to come, never finds the panel in the wrong place. The hooks of the tab leaving
// see the panel as it was, those of the tab coming as it is now.
let placing = false;
function followPlace() {
  const place = rightPlace();
  if (placing || place === right.place) return;
  placing = true;
  const was = right.shown ? right.tab : null;
  let now = null;
  try {
    if (was) rightHook(was, 'hide');
    keepPlace();
    const key = placeKey(place);
    let next = entryOf(key);
    if (place === 'editor' && was === 'terminal') {
      next = { ...next, tab: 'terminal', shown: true, max: false };
      places.board = { ...placeState('board'), tab: 'agent', shown: false };
    }
    Object.assign(right, { place, termBeside: false });
    now = enterPlace(key, next);
  } finally {
    placing = false;
  }
  if (now !== was) emit('rpanel', now ? { tab: now, via: 'api' } : null);
}

// followWorkspace gives the panel the state the workspace shown now left it in, once another
// workspace shows beside it.
function followWorkspace() {
  followPlace();
  const key = placeKey(right.place);
  if (right.place !== 'editor' || key === right.key) return;
  const was = right.shown ? right.tab : null;
  if (was) rightHook(was, 'hide');
  keepPlace();
  const now = enterPlace(key, entryOf(key));
  if (now !== was) emit('rpanel', now ? { tab: now, via: 'api' } : null);
}

// rightHook runs a script's show or hide hook for a right panel tab (CB.rpTabs); its errors stay out
// of app.js.
function rightHook(tab, name) {
  const h = CB.rpTabs[tab];
  if (!h || !h[name]) return;
  try { h[name](); } catch (err) { console.error(err); }
}

// showRight shows the panel with a tab. Showing what shows already changes nothing and tells
// nothing; via says what asked (strip, tab or api) for cb:rpanel. The terminal asked for
// beside the board joins its tabs there; a tab only the other place has shows once the panel is
// there (a walkthrough opened while the board shows comes up beside the editor).
function showRight(tab = right.tab, via = 'api') {
  followPlace();
  if (right.place === 'board' && tab === 'terminal' && !right.termBeside) {
    right.termBeside = true;
    renderRight();
  }
  if (!rightTabs().includes(tab)) {
    const other = right.place === 'board' ? 'editor' : 'board';
    if (RP_PLACES[other].includes(tab)) {
      places[placeKey(other)] = { ...placeState(placeKey(other)), tab, shown: true, at: Date.now() };
      keepPlace();
    }
    return;
  }
  if (right.shown && right.tab === tab) return;
  if (right.shown) rightHook(right.tab, 'hide');
  right.tab = tab;
  right.shown = true;
  renderRight();
  rightHook(tab, 'show');
  emit('rpanel', { tab, via });
}

// hideRight hides the panel, un-maximized for next time; a keyboard focus inside goes beside it.
function hideRight() {
  followPlace();
  if (!right.shown) return;
  const had = $('#rpanel').contains(document.activeElement);
  rightHook(right.tab, 'hide');
  right.shown = false;
  right.max = false;
  renderRight();
  if (had) focusMain();
  emit('rpanel', null);
}

function toggleRight(tab = right.tab, via = 'api') {
  followPlace();
  if (right.shown && right.tab === tab) hideRight(); else showRight(tab, via);
}

const toggleMax = () => { right.max = !right.max; renderRight(); };

// focusMain gives the keyboard to what shows beside the right panel: the dashboard, else the editor.
function focusMain() {
  const d = $('#dash');
  if (!d.classList.contains('hidden')) d.focus({ preventScroll: true }); else focusEditor();
}

// revealEditor brings the editor out from under the dashboard and a maximized right panel, for a
// walkthrough step to show in.
function revealEditor() {
  if (right.max) toggleMax();
  if ($('#dash').classList.contains('hidden')) return;
  const ws = CB.ws && CB.ws.active();
  if (ws) CB.ws.open(ws.path, { activate: true }); else if (CB.dash) CB.dash.hide();
}

// syncWalk fills the Walkthrough tab: the walkthrough loaded, else the saved ones.
function syncWalk() {
  for (const id of ['#tCtl', '#tSteps', '#tNote']) $(id).classList.toggle('hidden', !S.tour);
  $('#tList').classList.toggle('hidden', !!S.tour);
  if (S.tour) renderTourHead(); else renderTourList();
  tourButton();
}

// The Ticket tab shows the ticket of the workspace shown (rightTicket), its details docked from the
// board's drawer (CB.dash.mountDetails), so that they stay open beside the code. The right strip has
// its button, titled with the key and TICKET_SHORTCUT, while the workspace has one, and the tab
// follows the ticket as the board, the workspace or the ask spaces change (syncTicket).
const TICKET_SHORTCUT = 'Alt+2';
const TICKET_WAIT = '<div class="dd-loading"><span class="spin"></span>Finding the workspace\'s ticket…</div>';

// rightTicket is the ticket of the workspace shown (dashutil.workspaceTicket), '' for none, null
// until the board's first poll tells, and for a workspace the board gives none, until the ask
// spaces are known too (CB.ws.askKnown): it may be a PR space, which has its PR's ticket.
function rightTicket() {
  const ws = CB.ws && CB.ws.active(), data = CB.dash && CB.dash.data();
  if (!ws) return '';
  if (!data) return null;
  const ask = typeof CB.ws.askSpace === 'function' ? CB.ws.askSpace(ws.path) : null, key = dashutil.workspaceTicket(data, ws.path, ask);
  const unsure = !key && !ask && typeof CB.ws.askKnown === 'function' && !CB.ws.askKnown();
  return unsure ? null : key;
}

// showTicket fills the Ticket tab with the details of the workspace's ticket, or says it waits for
// the board and the ask spaces to tell which that is.
function showTicket() {
  const pane = $('#rpTicket'), key = rightTicket();
  if (key && CB.dash) CB.dash.mountDetails(pane, key);
  else pane.innerHTML = TICKET_WAIT;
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

// syncDash follows the dashboard showing (the status bar goes, app.css), whoever showed it. A change
// dashboard.js did not tell with cb:dash {visible}, which it does as it shows or from a mutation
// observer of its own, is told here once those had their turn.
let dashOn = false;
function syncDash(told) {
  const on = !$('#dash').classList.contains('hidden');
  $('#app').classList.toggle('dash-on', on);
  followPlace();
  if (told) { dashOn = on; return; }
  queueMicrotask(() => { if (on !== dashOn) { dashOn = on; emit('dash', { visible: on }); } });
}

function initRight() {
  const panel = $('#rpanel'), split = $('#splitRight');
  const room = () => panel.style.setProperty('--rp-room', rightRoom() + 'px');
  room();
  new ResizeObserver(room).observe($('#sidebar'));
  setRightWidth(placeWidth(places[right.key]));
  drag(split, (dx, start) => { const w = rightClamp(start - dx); setRightWidth(w); store.set('rpW', w); keepPlace(); }, () => panel.offsetWidth, 'x');
  split.addEventListener('dblclick', () => { store.set('rpW', RP_WIDTH); setRightWidth(RP_WIDTH); keepPlace(); });
  $('#rpMax').addEventListener('click', toggleMax);
  $('#rpHide').addEventListener('click', hideRight);
  $('.rp-head', panel).addEventListener('dblclick', e => { if (!e.target.closest('button, .rp-sub')) toggleMax(); });
  $('#rstrip').addEventListener('click', e => { const b = e.target.closest('[data-rtool]'); if (b) toggleRight(b.dataset.rtool, 'strip'); });
  new MutationObserver(() => syncDash(false)).observe($('#dash'), { attributes: true, attributeFilter: ['class'] });
  CB.on('dash', () => syncDash(true));
  CB.on('project', () => { if (walkShown()) syncWalk(); }); // the walkthrough may have changed with it
  CB.on('workspace', () => { followWorkspace(); syncTicket(); });
  for (const name of ['dashboard', 'askspaces']) CB.on(name, syncTicket); // which ticket the workspace has
  CB.on('workspace-closed', d => {
    if (!d) return;
    if (right.key === 'ws:' + d.path) right.key = placeKey(right.place);
    delete places['ws:' + d.path];
    store.set('rp.places', places);
  });
  syncDash();
  renderRight();
}

CB.rpTabs.walkthrough = { show: syncWalk };
CB.rpTabs.ticket = { show: showTicket, hide: () => { if (CB.dash) CB.dash.unmountDetails($('#rpTicket')); } };
CB.chords.push({
  match: e => e.code === 'Digit2' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !document.querySelector('.modal') && rightPlace() === 'editor' && !!rightTicket(),
  run: toggleTicket,
});
CB.help.push(['Double-click right panel header', 'Maximize / restore the right panel (double-click its edge: reset its width)'],
  [TICKET_SHORTCUT, 'Show / hide the Ticket tab, the details of the workspace\'s ticket (focuses a shown one first)']);
CB.rp = {
  show: (tab, via) => showRight(tab, via),
  toggle: (tab, via) => toggleRight(tab, via),
  hide: hideRight,
  active: () => { followPlace(); return right.tab; },  // the tab shown, or shown next
  visible: () => { followPlace(); return right.shown; },
  place: () => { followPlace(); return right.place; }, // 'board' beside the dashboard, else 'editor'
  // maximize maximizes the panel while it shows (on, the default) or restores it; maximized tells
  maximize: (on = true) => { followPlace(); if (right.shown && right.max !== !!on) toggleMax(); },
  maximized: () => { followPlace(); return right.shown && right.max; },
  // width is the panel's width, or what it takes once shown
  width: () => (right.shown ? $('#rpanel').offsetWidth : rightClamp(rightWidth())),
  // ticket is the ticket of the workspace shown, whose details the Ticket tab shows, '' for none;
  // ticketKnown tells whether the board and the ask spaces told which it is yet
  ticket: () => rightTicket() || '',
  ticketKnown: () => rightTicket() !== null,
  // refresh draws the strip's buttons again, as a tool's script offers its button or no longer does
  refresh: () => { followPlace(); renderRight(); },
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
// Preview, switched with the buttons at the top right of the file. A review tab of a Markdown file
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
const mdBars = new WeakMap();    // editor → the mode buttons it shows over a file in Editor or Diff mode
let mdZoom = 1;

const isMarkdown = path => /\.(md|markdown)$/i.test(path);
const mdPicked = kind => (kind === 'review' ? mdReviewModes : mdModes);
const mdMode = (path, kind = 'file', shown = '') => apputil.mdModeOf(kind, mdPicked(kind).get(path), store.get(apputil.mdModeKey(kind), null), shown);
const mdKey = (gid, path, kind = 'file') => gid + '\n' + kind + '\n' + path;
const mdSplit = () => Math.max(15, Math.min(85, +store.get('mdSplit', 50) || 50)); // the source's share, in %
const modesHTML = (mode, kind) => apputil.mdModeList(kind).map(m => `<button data-m="${m.id}" title="${m.title}"${m.id === mode ? ' class="on"' : ''}>${MD_ICONS[m.id]}</button>`).join('');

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
  CB.on('active', d => { const rv = d.kind === 'review' ? activeReview() : null; if (rv) mdSyncReview(rv); });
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
  else mdBar(ed, null);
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
  if (!(isMarkdown(rv.path) && rv.kind === 'loading' && mdMode(rv.path, 'review') !== 'source')) CB.groups.aside(g.id, rv.path, null, { kind: 'review' });
}

// mdShow brings the tab of src in group g to the mode it shows its file in (apputil.mdModeOf,
// apputil.mdStep): its preview v closes, takes the mode, or opens, anew when v renders other text;
// the mode buttons sit over the editor or diff in Editor or Diff mode.
function mdShow(g, src, v) {
  const mode = mdMode(src.path, src.kind, mdShows(src, v)), step = apputil.mdStep(mode, v ? v.mode : '', !!v && (v.model !== src.model || v.ed !== src.ed));
  // whatever the tab's aside is goes in Editor or Diff mode: its preview, one it took along from
  // another group, or the one of the file the review tab showed before
  if (mode === 'source') CB.groups.aside(g.id, src.path, null, { kind: src.kind });
  else if (step === 'set') mdRemode(g.id, src.path, v, mode);
  else if (step === 'open') mdOpen(g.id, src, mode);
  mdBar(src.bar, mode === 'source' ? src : null);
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
  el.innerHTML = `<div class="md-preview" tabindex="0"><div class="md-body"></div></div><div class="md-modes">${modesHTML(mode, src.kind)}</div>`;
  const v = { key: mdKey(gid, src.path, src.kind), gid, kind: src.kind, path: src.path, model: src.model, pid: src.pid, ed: src.ed, rv: src.rv, mode, el,
    pv: $('.md-preview', el), body: $('.md-body', el), timer: 0, syncIgnore: null, syncTimer: 0, frame: 0, ownCaret: false, subs: [] };
  $('.md-modes', el).addEventListener('click', e => { const b = e.target.closest('button[data-m]'); if (b) mdSetMode(v.path, b.dataset.m, true, v.kind); });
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
  $('.md-modes', v.el).innerHTML = modesHTML(mode, v.kind);
  CB.groups.aside(gid, path, v.el, mdAside(v));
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

// mdBar shows the mode buttons of src over editor ed: a group's editor showing a Markdown file in
// Editor mode, or the current version of a review tab's diff in Diff mode (src.bar). src null takes
// them away: the other modes have them on the preview.
function mdBar(ed, src) {
  let b = mdBars.get(ed);
  if (!src) { if (b && b.on) { ed.removeOverlayWidget(b.widget); b.on = false; } return; }
  if (!b) {
    const node = document.createElement('div');
    node.className = 'md-modes md-modes-ov';
    b = { node, on: false, path: '', kind: 'file', widget: { getId: () => 'cb.mdModes', getDomNode: () => node, getPosition: () => ({ preference: window.monaco.editor.OverlayWidgetPositionPreference.TOP_RIGHT_CORNER }) } };
    node.addEventListener('mousedown', e => e.preventDefault()); // the editor keeps the focus
    node.addEventListener('click', e => { const btn = e.target.closest('button[data-m]'); if (btn && b.path) mdSetMode(b.path, btn.dataset.m, true, b.kind); });
    mdBars.set(ed, b);
  }
  b.path = src.path;
  b.kind = src.kind;
  b.node.innerHTML = modesHTML('source', src.kind);
  if (!b.on) { ed.addOverlayWidget(b.widget); b.on = true; }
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
    // Relative links open in Workbench; the href is a deep link so middle-click and Copy Link work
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
  const f = await openFile(st.path, { line: first ? first[0] : 0, col: 0, center: true, push: false, focus: false }).catch(() => null);
  if (!f || S.tour !== t || t.step !== i) return;
  setMarks(f, st.ranges.length ? st.ranges : null);
  if (first) revealRange(f, first[0], Math.max(...st.ranges.filter(r => r[0] - first[0] < 60).map(r => r[1])));
  recordHistory(!push);
}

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
}

// endTour closes the current walkthrough and shows the list of saved ones.
function endTour() {
  S.tour = null;
  tourBadges();
  for (const f of CB.files.all()) if (f.marks) setMarks(f, null);
  if (walkShown()) syncWalk(); else tourButton();
  recordHistory(true);
}

const timeAgo = d => {
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return Math.floor(s / 86400) + ' d ago';
};
let tourItems = [], tourSel = 0;

async function renderTourList() {
  const el = $('#tList');
  $('#tTitle').textContent = 'Walkthroughs';
  let tours = [];
  try { tours = await api('tours'); } catch { /* ignore */ }
  if (S.tour) return;
  const here = tours.filter(t => t.project === S.pid), other = tours.filter(t => t.project !== S.pid);
  tourItems = [...here, ...other];
  tourSel = Math.min(tourSel, Math.max(0, tourItems.length - 1));
  const icon = '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="3.5" cy="12.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="12.5" cy="3.5" r="1.8" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M5.2 12.5h4.3a2.5 2.5 0 000-5h-3a2.5 2.5 0 010-5h4.3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  const row = (t, i) => {
    const pn = (S.projects.find(p => p.id === t.project) || {}).name || t.project;
    return `<div class="titem ${i === tourSel ? 'sel' : ''}" data-i="${i}"><span class="tic">${icon}</span><div class="tmain"><div class="ttitle">${esc(t.title)}</div><div class="tmeta">${t.steps} step${t.steps === 1 ? '' : 's'} · ${esc(pn)} · ${timeAgo(t.created)}</div></div><button class="icon-btn tdel" title="Delete walkthrough"><svg viewBox="0 0 16 16" width="13" height="13"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></button></div>`;
  };
  let html = '';
  if (here.length) html += `<div class="tgroup">This project</div>` + here.map((t, i) => row(t, i)).join('');
  if (other.length) html += `<div class="tgroup">Other projects</div>` + other.map((t, i) => row(t, here.length + i)).join('');
  html += `<div class="tempty">${tours.length ? '' : '<b>No walkthroughs yet.</b><br>'}A walkthrough is a guided tour through the code: each step highlights lines in a file and explains them. Ask your coding agent to <b>“make a Workbench walkthrough of …”</b>; it writes the steps as JSON and runs <code>workbench tour &lt; tour.json</code>, which validates them and adds the tour here. Opening a <code>#tour=</code> link works too.</div>`;
  el.innerHTML = html;
}

async function openSavedTour(i) {
  const t = tourItems[i];
  if (!t) return;
  await loadTour(t.encoded, 0, true);
}

const stepLoc = st => st.rel ? `${basename(st.rel)}${st.lines ? ':' + st.lines : ''}` : '';

function renderTour() {
  const t = S.tour;
  if (!t) return;
  $('#tSteps').classList.remove('hidden');
  $('#tNote').classList.remove('hidden');
  $('#tList').classList.add('hidden');
  $('#tCtl').classList.remove('hidden');
  $('#tSteps').innerHTML = t.steps.map((st, i) => `<div class="tstep ${i === t.step ? 'active' : ''} ${t.visited.has(i) ? 'visited' : ''}" data-i="${i}">
    <span class="tnum">${i + 1}</span><div class="tbody"><div class="ttl">${esc(st.title || stepLoc(st) || 'Step ' + (i + 1))}</div><div class="tloc" title="${esc(st.rel)}">${esc(st.rel ? dirname(st.rel) + (dirname(st.rel) ? '/' : '') + stepLoc(st) : '')}</div></div></div>`).join('');
  const st = t.steps[t.step];
  $('#tNote').innerHTML = `<h3>${esc(st.title || 'Step ' + (t.step + 1))}${st.rel ? `<span class="tloc">${esc(st.rel)}${st.lines ? ':' + esc(st.lines) : ''}</span>` : ''}</h3>` +
    (st.note ? renderMarkdown(st.note) : '<div class="empty-note">No notes for this step.</div>');
  colorFences($('#tNote'));
  $('#tNote').scrollTop = 0;
  reveal($('#tSteps .tstep.active'), $('#tSteps'));
  renderTourHead();
  tourButton();
  tourBadges();
}

function renderTourHead() {
  const t = S.tour;
  if (!t) return;
  $('#tTitle').textContent = t.title;
  $('#tPos').textContent = `${t.step + 1} / ${t.steps.length}`;
  $('#tPrev').disabled = t.step === 0;
  $('#tNext').disabled = t.step === t.steps.length - 1;
}

// tourButton marks the right strip's Walkthrough button while a walkthrough is loaded, and titles it
// with the walkthrough and the step shown (apputil.walkTitle).
function tourButton() {
  const b = $('#rstrip [data-rtool="walkthrough"]');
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

function initTour() {
  // The steps the walkthrough tab asks for show in the editor, also when the dashboard or the
  // maximized panel covered it
  const stepTo = i => { revealEditor(); goStep(i); };
  $('#tSteps').addEventListener('click', e => { const r = e.target.closest('.tstep'); if (r) stepTo(+r.dataset.i); });
  $('#tSteps').addEventListener('keydown', e => {
    if (!S.tour) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); stepTo(S.tour.step + 1); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); stepTo(S.tour.step - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); revealEditor(); focusEditor(); }
  });
  $('#tPrev').addEventListener('click', () => S.tour && stepTo(S.tour.step - 1));
  $('#tNext').addEventListener('click', () => S.tour && stepTo(S.tour.step + 1));
  $('#tEnd').addEventListener('click', endTour);
  const list = $('#tList');
  list.addEventListener('click', async e => {
    const it = e.target.closest('.titem');
    if (!it) return;
    const i = +it.dataset.i;
    if (e.target.closest('.tdel')) {
      const t = tourItems[i];
      if (!(await CB.confirm({ title: `Delete walkthrough "${t.title}"?`, ok: 'Delete', danger: true }))) return;
      await api('tours', { id: t.id }, { method: 'DELETE' }).catch(err => toast(err.message));
      renderTourList();
      return;
    }
    revealEditor();
    openSavedTour(i);
  });
  list.addEventListener('keydown', e => {
    const move = d => { tourSel = Math.max(0, Math.min(tourItems.length - 1, tourSel + d)); list.querySelectorAll('.titem').forEach(r => r.classList.toggle('sel', +r.dataset.i === tourSel)); reveal(list.querySelector('.titem.sel'), list); };
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); revealEditor(); openSavedTour(tourSel); }
  });
  $('#tNote').addEventListener('click', e => { const a = e.target.closest('a.goto'); if (a) { e.preventDefault(); revealEditor(); gotoTarget(a.dataset.goto); } });
}

// ---------------------------------------------------------------- finder (search everywhere)

const SYM_KIND = { 5: ['c', '#E5C07B'], 6: ['m', '#F07178'], 7: ['f', '#C77DBB'], 8: ['f', '#C77DBB'], 10: ['e', '#E5C07B'], 11: ['I', '#5FB865'], 12: ['f', '#56A8F5'], 13: ['v', '#C77DBB'], 14: ['c', '#C77DBB'], 23: ['s', '#E5C07B'], 26: ['T', '#16BAAC'] };

function openFinder(mode = 'files') {
  closeFinder();
  const back = $('#modalBack');
  const m = document.createElement('div');
  m.className = 'modal finder';
  m.innerHTML = `<div class="modal-tabs"><span class="mt" data-m="files">Files</span><span class="mt" data-m="symbols">Symbols</span><span class="mt" data-m="structure">Structure</span><span class="hint-r">Tab to switch · name:line · :line</span></div><input class="q" spellcheck="false" autocomplete="off"><div class="fres"></div>`;
  document.body.appendChild(m);
  back.classList.remove('hidden');
  back.onclick = closeFinder;
  const q = $('.q', m), res = $('.fres', m);
  let items = [], sel = 0, seq = 0, timer;
  const setMode = md => {
    mode = md;
    m.querySelectorAll('.mt').forEach(t => t.classList.toggle('active', t.dataset.m === mode));
    q.placeholder = { files: 'Type file name…', symbols: 'Type symbol name (functions, types, methods)…', structure: 'Filter symbols in this file…' }[mode];
    run();
  };
  m.querySelectorAll('.mt').forEach(t => t.onclick = () => { setMode(t.dataset.m); q.focus(); });
  const render = (msg) => {
    if (msg) { res.innerHTML = `<div class="fmsg">${msg}</div>`; return; }
    res.innerHTML = items.map((it, i) => `<div class="fr ${i === sel ? 'sel' : ''}" data-i="${i}">${it.icon}<span class="fn-name">${it.name}</span><span class="fn-path">${esc(it.sub || '')}</span></div>`).join('') || '<div class="fmsg">Nothing found</div>';
    reveal(res.querySelector('.fr.sel'), res);
  };
  const hiName = (name, query) => {
    const ql = query.toLowerCase(); let qi = 0, out = '';
    for (const ch of name) { if (qi < ql.length && ch.toLowerCase() === ql[qi]) { out += '<b>' + esc(ch) + '</b>'; qi++; } else out += esc(ch); }
    return out;
  };
  async function run() {
    const my = ++seq;
    let raw = q.value.trim();
    const lm = /^(.*?):(\d+)$/.exec(raw);
    const lineNo = lm ? +lm[2] - 1 : null;
    if (lm) raw = lm[1];
    const p = proj();
    if (!p) { render('No project'); return; }
    const active = S.active;
    if (mode === 'files') {
      if (lm && !raw) {
        items = active ? [{ icon: fileIcon(basename(active)), name: `Go to line ${lineNo + 1}`, sub: basename(active), path: active, line: lineNo }] : [];
        sel = 0; render(); return;
      }
      if (!raw) {
        items = S.recent.filter(r => r !== active).slice(0, 30).concat(active ? [active] : []).map(path => ({ icon: fileIcon(basename(path)), name: esc(basename(path)), sub: relInProject(path) != null ? dirname(relInProject(path)) : path, path }));
        sel = 0; render(items.length ? null : 'Type to search files'); return;
      }
      const r = await api('find', { project: p.id, q: raw }).catch(() => []);
      if (my !== seq) return;
      items = r.map(x => ({ icon: fileIcon(basename(x.rel)), name: hiName(basename(x.rel), raw.includes('/') ? '' : raw), sub: dirname(x.rel), path: p.path + '/' + x.rel, line: lineNo }));
      sel = 0; render();
    } else if (mode === 'symbols') {
      if (!raw) { items = []; render('Type to search symbols across the workspace (needs gopls)'); return; }
      clearTimeout(timer);
      timer = setTimeout(async () => {
        render('<span class="spin"></span>Searching…');
        const r = await api('wsymbols', { project: p.id, q: raw }).catch(e => { if (my === seq) render(esc(e.message)); return null; });
        if (!r || my !== seq) return;
        const local = r.filter(x => x.path.startsWith(p.path + '/')), ext = r.filter(x => !x.path.startsWith(p.path + '/'));
        items = local.concat(ext).map(x => { const k = SYM_KIND[x.kind] || ['•', '#868A91']; return { icon: `<span class="sk" style="background:${k[1]}">${k[0]}</span>`, name: hiName(x.name, raw), sub: (x.container ? x.container + ' · ' : '') + x.rel, path: x.path, line: x.line, col: x.char }; });
        sel = 0; render();
      }, 150);
    } else {
      // The outline the editor keeps of the text as it is (editor.js), else gopls's of it now
      const f = active ? CB.files.peek(active) || await CB.files.get(active).catch(() => null) : null;
      if (my !== seq) return;
      if (!f) { items = []; render('No file open'); return; }
      const kept = f.symbols && f.symbols.version === f.model.getVersionId() ? f.symbols.list : null;
      let syms = kept && kept.length ? kept : null;
      if (!syms && f.language === 'go' && CB.actions) syms = await CB.actions.gopls(f, 'symbols', {}).catch(() => null);
      if (my !== seq) return;
      syms = syms || kept || [];
      const ql = raw.toLowerCase(), shown = syms.filter(s => !ql || fuzzy(s.name.toLowerCase(), ql));
      items = shown.map(s => { const k = SYM_KIND[s.kind] || ['•', '#868A91']; return { icon: `<span class="sk" style="background:${k[1]};margin-left:${s.depth * 14}px">${k[0]}</span>`, name: hiName(s.name, raw), sub: (s.detail || '').slice(0, 120), path: f.path, line: s.line, col: s.char }; });
      sel = apputil.structureBest(shown.map(s => s.name), raw); render(syms.length ? null : 'No symbols (gopls may still be loading)');
    }
  }
  const choose = (it) => {
    if (!it) return;
    closeFinder();
    openFile(it.path, it.line != null ? { line: it.line, col: it.col || 0, center: true } : {}).catch(() => {});
  };
  q.addEventListener('input', run);
  q.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
    else if (e.key === 'PageDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 10); render(); }
    else if (e.key === 'PageUp') { e.preventDefault(); sel = Math.max(0, sel - 10); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(items[sel]); }
    else if (e.key === 'Tab') { e.preventDefault(); const ms = ['files', 'symbols', 'structure']; setMode(ms[(ms.indexOf(mode) + (e.shiftKey ? 2 : 1)) % 3]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFinder(); focusEditor(); }
  });
  res.addEventListener('click', e => { const r = e.target.closest('.fr'); if (r) choose(items[+r.dataset.i]); });
  setMode(mode);
  q.focus();
}

function fuzzy(t, q) { let i = 0; for (const c of t) if (c === q[i]) i++; return i === q.length; }

function closeFinder() {
  document.querySelectorAll('.modal.finder, .modal.helpm').forEach(m => m.remove());
  if (!document.querySelector('.modal')) { $('#modalBack').classList.add('hidden'); $('#modalBack').onclick = null; }
}

function openHelp() {
  closeFinder();
  // Keys Monaco binds to Cmd on macOS and Ctrl elsewhere show as the menus show them
  const k = spec => (typeof actionutil !== 'undefined' ? actionutil.kbdLabel(spec, !!(CB.actions && CB.actions.isMac)) : spec.replace(/Mod/g, 'Ctrl'));
  const m = document.createElement('div');
  m.className = 'modal helpm';
  const rows = [
    [k('Mod+Click'), 'Go to declaration (on a declaration: show usages)'], [`${k('Mod+B')} / F12`, 'Go to declaration at caret'],
    [k('Mod+Alt+B'), 'Go to implementation(s)'], ['Alt+← / Alt+→', 'Navigate back / forward (also the mouse buttons, and Ctrl+Alt+← / → outside editors)'],
    ['Double Shift / Ctrl+P', 'Search files (Tab: symbols, structure; name:line or :line goes to a line)'],
    ['Ctrl+E', 'Recent files'], [k('Mod+F12'), 'File structure'], ['Alt+F1', 'Select opened file in project tree'],
    ['Click / Shift+Click line number', 'Highlight a line / range (Ctrl+Click adds a range); the URL becomes a deep link'],
    ['Alt+Shift+C', 'Copy deep link to the selection, highlighted lines or caret line'], ['F8 / Shift+F8', 'Next / previous walkthrough step'],
    ['Alt+1', 'Project view: the file tree (again: hide the sidebar)'], ['Esc', 'Close popup / usages pane, clear the highlighted lines, back to the editor'],
    [k('Mod+S'), 'Save the file (a Go file is formatted and its imports organized first)'], [`${k('Mod+F')} / ${k('Mod+Alt+F')}`, 'Find / replace in the file'],
    [`${k('Mod+Z')} / ${k('Mod+Shift+Z')}`, 'Undo / redo'], ['F1', 'Command palette (in an editor)'],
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
  $('#modalBack').onclick = closeFinder;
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
  const prev = S.status;
  S.status = st;
  if (prev.branch !== st.branch || prev.dirty !== st.dirty) renderTree();
  if (st.version !== S.treeVersion) {
    const first = S.treeVersion === -1;
    S.treeVersion = st.version;
    if (!first || st.index === 'ready') refreshTree(false);
    loadChanges(); // a commit or checkout changes the diff without touching any file
  }
  updateStatusBar();
  emit('status', { pid, status: st });
  const busy = st.index !== 'ready' || (st.gopls !== 'ready' && st.gopls !== 'stopped');
  statusTimer = setTimeout(pollStatus, busy ? 1500 : 8000);
}

// updateStatusBar shows the caret, the file's path, line separator, encoding and indentation, and
// whether it has unsaved edits or cannot be saved (and why).
function updateStatusBar() {
  const path = S.active, file = path ? CB.files.peek(path) : null, c = caret();
  $('#sbPos').textContent = c ? `${c.line + 1}:${c.col + 1}` : '';
  updateChangePos();
  updateLinkButton();
  const text = !!file && !file.binary && !file.model.isDisposed();
  const eol = $('#sbEol');
  eol.textContent = text ? apputil.eolLabel(file.model.getEOL()) : '';
  eol.title = text && file.eol === 'mixed' ? `The file mixes line endings; saving writes ${apputil.eolLabel(file.model.getEOL())} throughout` : 'Line separator';
  $('#sbEnc').textContent = text ? (file.bom ? 'UTF-8 BOM' : 'UTF-8') : '';
  $('#sbIndent').textContent = text ? apputil.indentLabel(file.model.getOptions()) : '';
  const state = $('#sbState'), ro = !!file && !file.writable, dirty = !!file && file.dirty();
  state.innerHTML = ro ? `${ICON.lock}<span>Read-only</span>` : dirty ? 'Modified' : '';
  state.title = ro ? `Read-only: ${file.binary ? 'a binary or very large file' : file.readOnlyReason || 'outside the project'}` : dirty ? 'Unsaved changes' : '';
  state.classList.toggle('hidden', !ro && !dirty);
  $('#tbBranchName').textContent = file && file.branch ? file.branch : '';
  $('#tbBranch').style.visibility = file && file.branch ? '' : 'hidden';
  const p = proj();
  const crumbs = $('#sbCrumbs');
  if (path && p) {
    const rel = relInProject(path);
    const parts = rel != null ? [p.name, ...rel.split('/')] : ((file && file.rel) || path).split('/').filter(Boolean);
    crumbs.innerHTML = parts.map((x, i) => (i === parts.length - 1 ? fileIcon(x) : '') + `<span>${esc(x)}</span>`).join('<span class="sep">›</span>');
  } else crumbs.innerHTML = p ? esc(p.name) : '';
  const st = S.status || {};
  const g = $('#sbGopls');
  let gtext = '', cls = '';
  if (st.index && st.index !== 'ready') { gtext = 'Indexing…'; cls = 'busy'; }
  else if (st.gopls === 'ready') { gtext = 'gopls'; cls = 'ok'; }
  else if (st.gopls && st.gopls.startsWith('error')) { gtext = st.gopls; cls = 'err'; }
  else if (st.gopls && st.gopls !== 'stopped') { gtext = 'gopls: ' + st.gopls; cls = 'busy'; }
  else if (st.gopls === 'stopped') { gtext = 'gopls idle'; }
  g.textContent = gtext; g.title = gtext; g.className = 'sb-gopls ' + cls;
  $('#tbStatus').textContent = st.files != null ? `${st.files.toLocaleString()} files indexed` : '';
}

// updateCrumbs shows the symbols around the caret under the editor, from the outline the editor
// keeps of the file (editor.js).
function updateCrumbs() {
  const el = $('#crumbs'), f = activeFile(), c = caret();
  if (!f) { el.innerHTML = ''; return; }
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
const dashShown = () => !$('#dash').classList.contains('hidden');

// escapeKey closes what Esc closes outside the editors, the innermost first: a menu, a dialog, the
// bottom panel, the highlighted lines; then the editor has the keyboard again.
function escapeKey() {
  if (!$('#menu').classList.contains('hidden')) { hideMenu(); return; }
  if (document.querySelector('.modal')) { closeFinder(); return; }
  if (!$('#bottom').classList.contains('hidden')) { closeBottom(); focusEditor(); return; }
  const f = activeFile();
  if (f && f.marks) { setMarks(f, null); recordHistory(true); }
  focusEditor();
}

// KEYS runs the actions of the window key handler (apputil.appKey).
const KEYS = {
  files: () => openFinder('files'),
  recent: () => openFinder('files'),
  usages: () => editorAction('cb.findUsages'),
  declaration: () => editorAction('cb.gotoDeclaration'),
  typeDefinition: () => editorAction('cb.gotoTypeDefinition'),
  implementation: () => editorAction('cb.gotoImplementation'),
  structure: () => openFinder('structure'),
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
      if (e.key === 'Escape' && !ownsKeys(e.target) && !$('#menu').classList.contains('hidden')) hideMenu();
      return;
    }
    if (e.key === 'Shift' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!e.repeat) {
        const now = Date.now();
        // Not over a dialog other than the finder and help, which the finder would stack on
        if (shiftClean && now - lastShift < 400 && !document.querySelector('.modal:not(.finder):not(.helpm)')) { e.preventDefault(); lastShift = 0; openFinder('files'); return; }
        lastShift = now; shiftClean = true;
      }
      return;
    }
    shiftClean = false;
    // Inside an editor (its widgets and menus too) the keys are Monaco's and the editor actions',
    // but for the finder's chords, and the review letters where nothing types (keyboard policy)
    const scope = CB.editor ? CB.editor.keyScope(e.target) : '';
    const input = !scope && !!(e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]'));
    const doc = !!(e.target.closest && e.target.closest('.pl-doc, .af-report')); // the Plan tab's and the Report's documents (doccomments.js)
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

function initSplitters() {
  const side = $('#sidebar');
  side.style.width = store.get('sideW', 340) + 'px';
  drag($('#splitSide'), (dx, start) => { const w = Math.max(160, Math.min(innerWidth * 0.7, start + dx)); side.style.width = w + 'px'; store.set('sideW', w); }, () => side.offsetWidth, 'x');
  const bottom = $('#bottom');
  drag($('#splitBottom'), (dy, start) => { const h = Math.max(80, Math.min(innerHeight * 0.75, start - dy)); bottom.style.height = h + 'px'; store.set('bottomH', h); }, () => bottom.offsetHeight, 'y');
}

function drag(handle, onMove, getStart, axis) {
  handle.addEventListener('mousedown', e => {
    e.preventDefault();
    const s0 = axis === 'x' ? e.clientX : e.clientY, start = getStart();
    const mv = ev => onMove((axis === 'x' ? ev.clientX : ev.clientY) - s0, start);
    const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); document.body.style.cursor = ''; };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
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

async function boot() {
  await wbprofile.load();
  emit('profile'); // what waits for the profile shows now: the Dashboard a reload brings back
  initMdZoom();
  initTree(); initBottom(); initRight(); initKeys(); initSplitters(); initEditor();
  $('#projBtn').addEventListener('click', e => openProjectMenu(e.currentTarget));
  $('#tbProject').addEventListener('click', e => openProjectMenu(e.currentTarget));
  $('#tbBase').addEventListener('click', e => openBaseMenu(e.currentTarget));
  $('#chgPrev').addEventListener('click', () => goChange(-1));
  $('#chgNext').addEventListener('click', () => goChange(1));
  $('#chgFileUp').addEventListener('click', () => goFileChange(-1));
  $('#chgFileDown').addEventListener('click', () => goFileChange(1));
  $('#chgMark').addEventListener('click', toggleReviewed);
  $('#chgFilter').addEventListener('click', e => openReviewMenu(e.currentTarget));
  $('#tbSearch').addEventListener('click', () => openFinder('files'));
  $('#tbHelp').addEventListener('click', openHelp);
  $('#sbLink').addEventListener('click', copyLink);
  await document.fonts.ready.catch(() => {});
  await loadProjects();
  // Files open in Monaco, so nothing opens before it loaded; without it the tree still works
  await CB.monaco.catch(err => toast('Cannot load the editor: ' + err.message, 10000));
  // A reload's walkthrough comes back at its step, the right panel staying as its place left it
  const nav = performance.getEntriesByType('navigation')[0];
  const { link, tour } = apputil.reloadLink(resolveLink(new URLSearchParams(location.hash.slice(1))), nav && nav.type);
  let pid = link && link.pid ? link.pid : store.get('project', null);
  if (!S.projects.some(p => p.id === pid)) pid = S.projects[0] ? S.projects[0].id : null;
  // A reload's own address: the layout puts the caret, selection and scroll back where they were
  const own = apputil.ownLink(link, pid && CB.groups ? CB.groups.savedSpot(pid) : null);
  await switchProject(pid, { restore: true, skipActive: !own && !!(link && (link.path || link.tour)) });
  if (tour && S.pid === pid) await loadTour(tour.raw, tour.step, false, { show: false });
  if (link && !own && S.pid === pid) await openDeepLink(link); // unless a workspace tab was picked meanwhile
  if (!S.projects.length) addProjectDialog();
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
  else toast('Cannot start Workbench: ' + err.message, 10000);
}));
