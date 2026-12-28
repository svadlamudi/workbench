'use strict';
// settings.js (SETUP): the Settings page, a hidden top tab (CB.settings.open(section): the gear, the +
// menu and the palette). Its sections hold every setting: this browser's (CB.prefs, the theme, Start
// each day on Home), the ticket defaults and the config.json keys (GET / POST /api/settings),
// each with its source. Layout settings can be overridden per workspace ("Workspace settings…" in
// the workspace menu). It opens on what a person changes; the config.json keys nobody edits here
// fold at the end of Advanced. It also applies the look prefs live: strip style and hover on #app,
// density, text size and the selected style on <html>.
(() => {
  const CB = window.CB;
  const U = () => settingsutil;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ic = (name, size = 12) => (CB.icon ? CB.icon(name, size) : '');
  const navList = () => (!CB.nav ? null : typeof CB.nav.choices === 'function' ? CB.nav.choices() : CB.nav.choices);
  const SUPPORTED_NAVS = () => (Array.isArray(navList()) ? navList().map(c => (typeof c === 'string' ? c : c.id)) : ['tree', 'tabs', 'grid']);
  const LAYOUT_KEYS = ['ui.stripStyle', 'ui.stripHover'];

  const SKETCH = {
    tree: '<span class="sk-rail"><i style="background:var(--you)"></i><i style="background:var(--you)"></i><i style="background:var(--fail)"></i><i style="background:var(--wait)"></i><i style="background:var(--work)"></i></span><span class="sk-side"></span><span class="sk-main"></span><span class="sk-right"></span>',
    tabs: '<span class="sk-tabs"><i style="background:var(--you)"></i><i></i><i></i><i style="background:var(--wait)"></i><i style="background:var(--work)"></i></span><span class="sk-side"></span><span class="sk-main"></span><span class="sk-right"></span>',
    one: '<span class="sk-side sk-one"><i></i><b></b><i></i><i></i><i></i></span><span class="sk-main"></span><span class="sk-right"></span>',
    grid: '<span class="sk-map"><b style="background:var(--g-33)"></b><b style="background:var(--g-2a)"></b><b style="background:var(--g-2a)"></b><b></b></span>',
  };

  // checkedAt is when each Check again (Codex's, the machine's) last answered, for its result line
  const checkedAt = { codex: 0, found: 0 };
  let page = null, data = null, found = null, codex = null, prevTab = '', prevWs = '', query = '', wanted = '', reading = '', drawnFor = null;

  const wsPath = () => (CB.ws && CB.ws.current ? CB.ws.current() : '') || '';
  const overrides = () => U().overridesOf(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)]));

  // ---------------------------------------------------------------- look prefs, applied live

  function applyLook() {
    const root = document.documentElement, app = document.getElementById('app'), path = wsPath();
    const p = (key, def) => (CB.prefs ? CB.prefs.get(key, def, path ? { workspace: path } : {}) : def);
    root.dataset.density = p('ui.density', 'comfortable');
    themes.paintType(root, p('ui.textSize', themes.TEXT_BASE));
    root.dataset.selStyle = themes.selectedStyle(p('ui.selectedStyle', 'hairline'));
    if (app) { app.dataset.stripStyle = p('ui.stripStyle', 'icons'); app.dataset.stripHover = p('ui.stripHover', 'tooltip'); }
  }
  if (CB.prefs) for (const key of ['ui.density', 'ui.textSize', 'ui.selectedStyle', ...LAYOUT_KEYS]) CB.prefs.on(key, applyLook);
  // a size picked here or with the keys shows in an open Settings page too
  if (CB.prefs) for (const key of ['ui.textSize', 'ui.editorSize', 'ui.termSize']) CB.prefs.on(key, () => { if (page && page.isConnected) render(); });

  // ⌘+ / ⌘− / ⌘0 size the interface's text wherever the focus is, but in an editor or a terminal,
  // which keep their own zoom, and a Markdown preview, whose ⌘0 app.js took already.
  function onSizeKey(e) {
    if (e.defaultPrevented || !CB.prefs) return;
    const el = e.target && e.target.closest ? e.target : document.body;
    const step = themes.sizeKey(e, { editor: !!el.closest('.monaco-editor, .monaco-diff-editor') || !!(CB.editor && CB.editor.keyScope && CB.editor.keyScope(el)), terminal: !!el.closest('.xterm') });
    if (step === null) return;
    e.preventDefault();
    const size = step === 0 ? themes.TEXT_BASE : themes.stepText(CB.prefs.get('ui.textSize', themes.TEXT_BASE), step);
    if (size !== CB.prefs.get('ui.textSize', themes.TEXT_BASE)) CB.prefs.set('ui.textSize', size);
    if (typeof toast === 'function') toast('Text size ' + size, 1200, { tag: 'text-size' });
  }
  addEventListener('keydown', onSizeKey);
  const MOD = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl+';
  if (Array.isArray(CB.help)) CB.help.push([`${MOD}+ / ${MOD}− / ${MOD}0`, 'Interface text size: larger / smaller / back to 13 (an editor and a terminal keep their own zoom)']);

  // ⌘, (Ctrl+, off the Mac) opens Settings from anywhere but over a dialog, the Mac's key for an
  // app's settings: neither Monaco nor a terminal uses it (a terminal sends nothing for it).
  const ON_MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const KEY = 'Mod+,';
  const settingsKey = e => e.code === 'Comma' && !e.altKey && !e.shiftKey && (ON_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !document.querySelector('.modal');
  if (Array.isArray(CB.chords)) CB.chords.push({ match: settingsKey, run: () => CB.settings.open() });
  if (Array.isArray(CB.help)) CB.help.push([wbutil.keyLabel(KEY, ON_MAC), 'Settings']);
  CB.on('pref', applyLook);
  CB.on('workspace', applyLook);
  addEventListener('DOMContentLoaded', applyLook);

  // ---------------------------------------------------------------- values

  const serverRow = key => ((data && data.settings) || []).find(r => r.key === key) || null;
  const ticketDefaults = () => { const r = serverRow('ticket_defaults'); return (r && r.value) || {}; };

  function valueOf(row) {
    switch (row.store) {
      case 'pref': return row.key === 'ws.nav' && CB.ws && CB.ws.nav ? CB.ws.nav() : CB.prefs.get(row.key, row.def);
      case 'local': return store.get(row.key, row.def);
      case 'theme': return CB.theme.current();
      case 'groupBy': return CB.ws && CB.ws.groupBy ? CB.ws.groupBy() : row.def;
      case 'ticket': return U().ticketValue(ticketDefaults(), row.key.split('.')[1], row.def);
      case 'server': return row.value;
      default: return row.def;
    }
  }

  function sourceOf(row) {
    if (row.store === 'server') return { source: row.source, file: row.file };
    if (row.store === 'ticket') { const t = serverRow('ticket_defaults'); return t ? { source: t.source, file: t.file } : { source: 'default' }; }
    if (row.store === 'none') return { source: 'default' };
    const kept = row.store === 'theme' ? 'theme' : row.key;
    return { source: localStorage.getItem('cb.' + kept) != null ? 'browser' : 'default' };
  }

  async function load() {
    try { data = await api('settings'); } catch (err) { data = { settings: [], error: err.message }; }
  }

  // loadFound asks what first launch found on this machine (git, GitHub, the agents, Jira), for
  // Connections' rows.
  async function loadFound() {
    try { found = await api('setup'); } catch { found = null; }
  }

  async function writeServer(kv) {
    try {
      data = await api('settings', {}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(kv) });
      return true;
    } catch (err) { toast('Settings: ' + err.message, 8000); return false; }
  }

  // saved says a change was kept, at its row: a short "Saved" tick that fades in (CB.motion.enter),
  // stays SAVED_MS, every repaint meanwhile drawing it again as it is, then fades out (leave). Under
  // reduced motion it comes and goes at once (MO-help-5).
  const SAVED_MS = 1400;
  let savedRow = { key: '', until: 0 }, savedTimer = 0;
  function saved(key) {
    savedRow = { key, until: Date.now() + SAVED_MS };
    clearTimeout(savedTimer);
    savedTimer = setTimeout(unmarkSaved, SAVED_MS);
    markSaved(true);
  }
  function markSaved(fresh = false) {
    if (!page) return;
    for (const el of page.querySelectorAll('.set-saved:not(.mo-ghost)')) el.remove();
    if (!savedRow.key || Date.now() >= savedRow.until) return;
    const name = page.querySelector(`.set-row[data-key="${CSS.escape(savedRow.key)}"] :is(.set-name, .set-rawkey)`);
    if (!name) return;
    name.insertAdjacentHTML('afterend', `<span class="set-saved" role="status">${ic('check', 11)} Saved</span>`);
    if (fresh && CB.motion) CB.motion.enter(name.nextElementSibling, { grow: false, dy: 0 });
  }
  function unmarkSaved() {
    savedRow.until = 0;
    const tick = page && page.querySelector('.set-saved:not(.mo-ghost)');
    if (!tick) return;
    if (CB.motion) CB.motion.leave(tick, null, { grow: false, dy: 0 }); else tick.remove();
  }

  function pick(row, raw) {
    const v = row.kind === 'size' ? themes.codePref(raw) : typeof row.def === 'number' ? Number(raw) : raw === 'true' ? true : raw === 'false' ? false : raw;
    switch (row.store) {
      case 'pref':
        if (row.key === 'ws.nav' && CB.ws && CB.ws.setNav) CB.ws.setNav(v);
        else CB.prefs.set(row.key, v);
        break;
      case 'local': store.set(row.key, v); break;
      case 'theme': CB.theme.set(v); break;
      case 'groupBy': if (CB.ws && CB.ws.setGroupBy) CB.ws.setGroupBy(v); break;
      case 'ticket': writeServer({ ticket_defaults: { ...ticketDefaults(), [row.key.split('.')[1]]: v } }).then(ok => { render(); if (ok) saved(row.key); }); return;
      default: return;
    }
    render();
    saved(row.key);
  }

  // ---------------------------------------------------------------- rendering

  function segHTML(row, value) {
    const isBy = row.key === 'ws.groupBy';
    const noJira = isBy && typeof wbprofile !== 'undefined' && wbprofile.isLoaded() && !wbprofile.feature('jira');
    const choices = row.devEnv && typeof wbprofile !== 'undefined' && wbprofile.isLoaded() ? U().qaChoicesFor(setuputil.devEnvName(wbprofile.get())) : row.choices;
    return `<span class="set-seg" role="radiogroup" aria-label="${esc(row.label)}">${choices.map(([v, label]) => {
      const on = String(v) === String(value);
      const off = noJira && v === 'epic' && !on ? ' disabled title="Connect Jira to group by epic"' : '';
      return `<button type="button" class="kd set-opt${isBy ? ' st-by' : ''}${on ? ' sel' : ''}" role="radio" aria-checked="${on}" data-v="${esc(v)}"${isBy ? ` data-by="${esc(v)}"` : ''}${off}>${esc(label)}</button>`;
    }).join('')}</span>`;
  }

  // sizeHTML is a code font's control: Same as interface, or its own size stepped between the row's
  // min and max. The number shown is the size in use either way.
  function sizeHTML(row, value) {
    const same = themes.codePref(value) === themes.SAME, cur = themes.codeSize(value, CB.prefs.get('ui.textSize', themes.TEXT_BASE));
    const step = (d, label, glyph) => `<button type="button" class="kd set-opt set-step" data-step="${d}" aria-label="${label}"${cur + d < row.min || cur + d > row.max ? ' disabled' : ''}>${glyph}</button>`;
    return `<span class="set-seg set-size" role="group" aria-label="${esc(row.label)}"><button type="button" class="kd set-opt${same ? ' sel' : ''}" aria-pressed="${same}" data-v="same">Same as interface</button>`
      + `${step(-1, 'Smaller', '−')}<output class="kd set-size-n${same ? '' : ' sel'}" aria-live="polite" data-size="${cur}">${cur}</output>${step(1, 'Larger', '+')}</span>`;
  }

  const toggleHTML = (row, on) => `<button type="button" class="set-toggle hit" role="switch" aria-checked="${!!on}" aria-label="${esc(row.label)}" data-v="${!on}"><i></i></button>`;

  function navHTML(value) {
    return `<div class="set-navs" role="radiogroup" aria-label="Navigate workspaces with">${U().navChoices(SUPPORTED_NAVS()).map(c => {
      const on = c.id === value;
      return `<button type="button" class="set-card st-nav${on ? ' on' : ''}" role="radio" aria-checked="${on}" tabindex="${on ? 0 : -1}" data-nav="${c.id}" data-v="${c.id}">`
        + `<span class="set-sketch sk-${c.id}">${SKETCH[c.id]}</span><span class="set-card-head"><span class="set-radio"></span><b>${esc(c.name)}</b></span><span class="set-card-text">${esc(c.text)}</span></button>`;
    }).join('')}</div>`;
  }

  function themeHTML(value) {
    const text = { 'material-darker': 'Neutral greys, easy on long days.', 'new-ui-dark': 'Cooler blue-greys, like the newer JetBrains look.' };
    return `<div class="set-cards2" role="radiogroup" aria-label="Theme">${themes.LIST.map(t => {
      const on = t.id === value;
      return `<button type="button" class="set-card st-theme${on ? ' on' : ''}" role="radio" aria-checked="${on}" data-theme-id="${esc(t.id)}" data-v="${esc(t.id)}">`
        + `<span class="set-preview" data-theme-preview="${esc(t.id)}"><i></i><i></i><i></i><b></b></span><span class="set-card-head"><span class="set-radio"></span><b>${esc(t.name)}</b>${t.id === themes.DEFAULT ? '<em>default</em>' : ''}</span><span class="set-card-text">${esc(text[t.id] || '')}</span></button>`;
    }).join('')}</div>`;
  }

  const keymapHTML = () => '<div class="set-cards2" role="radiogroup" aria-label="Keys"><button type="button" class="set-card on" role="radio" aria-checked="true" disabled><span class="set-card-head"><span class="set-radio"></span><b>JetBrains keys</b><em>default</em></span><span class="set-card-text">⌘B go to declaration, ⌥F7 usages, ⌘E recent files, F7 next change</span></button>'
    + '<button type="button" class="set-card" role="radio" aria-checked="false" disabled title="VS Code keys come later"><span class="set-card-head"><span class="set-radio"></span><b>VS Code keys</b><em>later</em></span><span class="set-card-text">F12 go to definition, ⇧F12 references, ⌘P files, F8 next problem</span></button></div>';

  function serverCtlHTML(row) {
    const text = U().valueText(row.value);
    if (!row.editable) return `<span class="set-val" title="${esc(text)}">${text ? esc(text) : '<i>unset</i>'}</span>`;
    if (typeof row.value === 'boolean' || typeof row.def === 'boolean') return toggleHTML(row, row.value == null ? row.def : row.value);
    const attrs = `data-key="${esc(row.key)}" placeholder="${esc(U().valueText(row.def) || 'empty')}" spellcheck="false" aria-label="${esc(row.label)}" title="config.json: ${esc(row.key)}"`;
    // a long value is a field under its label at the column's width, growing to four lines (isLong)
    if (U().isLong(row)) return `<textarea rows="1" class="set-input set-long" ${attrs}>${esc(text)}</textarea>`;
    return `<input class="set-input" ${attrs} value="${esc(text)}">`;
  }

  function rowHTML(row) {
    const value = valueOf(row), tag = U().sourceTag(sourceOf(row));
    const tagHTML = U().sourceShown(tag.tag) ? `<span class="set-src" data-src="${tag.tag}" title="${esc(tag.title)}">${tag.tag}</span>` : '';
    if (row.kind === 'action') return `<div class="set-row" data-key="${esc(row.key)}"><div class="set-lbl"><div class="set-name">${esc(row.label)}</div><div class="set-sub">${esc(row.sub)}</div></div><div class="set-ctl"><button type="button" class="btn-ghost" data-act="${esc(row.act)}">${esc(row.action)}</button></div></div>`;
    if (row.raw) return rawRowHTML(row, tagHTML);
    if (row.kind === 'nav') return `<div class="set-block" data-key="${esc(row.key)}"><div class="set-cap">${esc(row.label)}</div>${navHTML(value)}</div>`;
    if (row.kind === 'theme') return `<div class="set-block" data-key="theme"><div class="set-cap">Theme ${tagHTML}</div>${themeHTML(value)}</div>`;
    if (row.kind === 'keymap') return `<div class="set-block" data-key="keymap"><div class="set-cap">${esc(row.label)}</div>${keymapHTML()}</div>`;
    const ctl = row.kind === 'seg' ? segHTML(row, value) : row.kind === 'size' ? sizeHTML(row, value) : row.kind === 'toggle' ? toggleHTML(row, value) : serverCtlHTML(row);
    let note = '';
    if (row.override) {
      const n = U().overrideCount(row.key, overrides());
      // Reset all keeps its place with no override to reset, off (w127b)
      note = n ? `<span class="set-over">${n} workspace${n === 1 ? '' : 's'} override this · <button type="button" class="set-link" data-reset-all="${esc(row.key)}">Reset all</button></span>`
        : `<span class="set-over"><button type="button" class="set-link" data-reset-all="${esc(row.key)}" disabled title="No workspace overrides this">Reset all</button></span>`;
    }
    if (row.restart) note += '<span class="set-over">applies on restart</span>';
    const keyTip = row.store === 'server' ? ` title="config.json: ${esc(row.key)}"` : '';
    const long = row.kind === 'server' && row.editable && U().isLong(row) ? ' data-long' : '';
    return `<div class="set-row" data-key="${esc(row.key)}"${long}><div class="set-lbl"${keyTip}><div class="set-name">${esc(row.label)}</div>${row.sub && row.sub !== row.label ? `<div class="set-sub">${esc(row.sub)}</div>` : ''}</div>${note}${tagHTML}<div class="set-ctl">${ctl}</div></div>`;
  }

  // projectsHTML are the projects: the folders added by hand, then the workspaces found in the spaces
  // folder, which past FOUND_FOLD of them fold under one closed line, so that a busy machine's
  // dozens of ticket workspaces do not bury the rest of Settings.
  const FOUND_FOLD = 6;
  let foundOpen = false; // the fold stays as it was left across redraws (a Hide redraws)
  const removing = new Set(); // the projects whose Remove (or Hide) is held: off the list meanwhile
  function projectsHTML() {
    const list = ((typeof S !== 'undefined' && S.projects) || []).filter(p => !removing.has(p.id));
    const row = p => `<div class="set-row" data-project="${esc(p.id)}"><div class="set-lbl"><div class="set-name">${esc(p.name)}</div><div class="set-sub" title="${esc(p.path)}">${esc(setuputil.homePath(p.path))}</div></div>`
      + `<span class="set-chk">${toggleHTML({ label: `Show ignored files of ${p.name}` }, p.show_ignored).replace('class="set-toggle hit"', `class="set-toggle hit" data-ignored="${esc(p.id)}"`)}<span aria-hidden="true">show ignored files</span></span>`
      + (p.stack ? '' : `<button type="button" class="btn-ghost" data-remove="${esc(p.id)}" title="Takes it off the list; files on disk are not touched">${p.auto ? 'Hide' : 'Remove'}</button>`) + '</div>';
    const own = list.filter(p => !p.auto), found = list.filter(p => p.auto);
    const add = `<div class="set-row"><button type="button" class="btn-ghost" data-add-project>${ic('plus')} Add project folder…</button></div>`;
    if (found.length <= FOUND_FOLD) return `<div class="set-projects">${list.map(row).join('')}${add}</div>`;
    return `<div class="set-projects">${own.map(row).join('')}${add}<details class="set-raw set-found-projects"${foundOpen ? ' open' : ''}><summary>Workspaces <small>${found.length} · found in the spaces folder; Hide takes one off the list</small></summary>${found.map(row).join('')}</details></div>`;
  }

  // rawRowHTML is a config.json key with no name of its own or that cannot be edited here: its key,
  // where it comes from, and its value on one line (a click unfolds it), or its field when editable.
  function rawRowHTML(row, tagHTML) {
    const text = U().valueText(row.value);
    if (row.editable) return `<div class="set-row set-rawrow" data-key="${esc(row.key)}"><code class="set-rawkey" title="${esc(row.label)}">${esc(row.key)}</code><span class="set-srccell">${tagHTML}</span><div class="set-ctl">${serverCtlHTML(row)}</div></div>`;
    return `<div class="set-row set-rawrow" data-key="${esc(row.key)}"><code class="set-rawkey" title="${esc(row.label)}">${esc(row.key)}</code><span class="set-srccell">${tagHTML}</span>`
      + (text ? `<button type="button" class="set-rawval" data-unfold aria-expanded="false" title="Show the whole value">${esc(text)}</button>` : '<span class="set-rawval set-unset">unset</span>') + '</div>';
  }

  // foundHTML are Connections' rows of what is on this machine, as first launch draws them: each with
  // its one fix (the command to copy, Connect Jira…), and Check again over them.
  function foundHTML() {
    if (!found || !found.probe || !CB.setup) return '';
    return `<div class="set-found"><div class="set-cap">On this machine ${checkedHTML('found')}<button type="button" class="btn-ghost sw-btn sw-recheck" data-act="recheck" title="Looks for git, gh and the agents again">${ic('refresh')} Check again</button></div>`
      + `${setuputil.connectRows(found, { mac: CB.setup.mac }).map(CB.setup.foundRowHTML).join('')}</div>`;
  }

  // checkedHTML is a Check again's result once it answered (Checked just now), beside its button.
  const checkedHTML = which => (checkedAt[which] ? `<span class="set-checked" role="status">${esc(U().checkedLine(checkedAt[which]))}</span>` : '');

  // codexHTML is Agents' Codex block: whether codex is found (its path and version), Install in a
  // terminal the user sees, and the binary and default model config.json keeps.
  function codexHTML() {
    const v = U().codexView(codex), mark = { ok: CB.icon('check', 12), optional: '', todo: '' }[v.mark];
    // found, Install says so in its place, off (w127b); with no install command it has none
    const install = !v.install ? '' : v.found ? `<button type="button" class="btn-ghost" data-act="codex-install" disabled title="Codex is installed">${ic('terminal')} Installed</button>` : `<button type="button" class="btn-ghost" data-act="codex-install" title="Opens a shell in this workspace with “${esc(v.install)}” typed in. Nothing runs until you press Enter.">${ic('terminal')} Install in a terminal…</button>`;
    return `<div class="set-codex" data-codex="${v.found ? 'found' : codex ? 'missing' : 'loading'}"><div class="set-cap">Codex <small>the optional second agent</small></div>`
      + `<div class="set-row set-codex-status"><div class="set-lbl"><div class="set-name"><span class="sw-mark" data-mark="${v.mark}">${mark}</span> ${esc(v.head)}</div><div class="set-sub set-codex-detail" title="${esc(v.detail)}">${esc(v.detail)}</div>`
      + (install ? `<div class="set-sub">Install types <code>${esc(v.install)}</code> into a new shell; you press Enter.</div>` : '') + '</div>'
      + `<div class="set-ctl">${checkedHTML('codex')}${install}<button type="button" class="btn-ghost sw-btn" data-act="codex-check" title="Looks for codex again">${ic('refresh')} Check again</button></div></div>`
      + `<div class="set-row" data-key="codex_cmd"><div class="set-lbl"><div class="set-name">Codex binary</div><div class="set-sub">the path Workbench runs; empty finds <code>codex</code> on your login PATH</div></div><div class="set-ctl"><input class="set-input set-codex-bin" value="${esc(v.bin)}" placeholder="codex" spellcheck="false" aria-label="Codex binary"></div></div>`
      + `<div class="set-row" data-key="codex_model"><div class="set-lbl"><div class="set-name">Codex default model</div><div class="set-sub">what a Codex chat asks for; empty leaves it to Codex</div></div><div class="set-ctl"><input class="set-input set-codex-model" value="${esc(v.model)}" placeholder="Codex's default" spellcheck="false" aria-label="Codex default model"></div></div></div>`;
  }

  async function loadCodex(checked = false) {
    codex = CB.codex ? await CB.codex.refresh() : await api('agents/codex').catch(() => null);
    if (checked) checkedAt.codex = Date.now();
    if (page) render();
  }

  // installCodex goes back to the workspace, starts a shell there and types the install command
  // without running it: the user reads it and presses Enter.
  async function installCodex() {
    const cmd = U().codexView(codex).install;
    if (!cmd || !CB.term) return;
    close();
    for (let i = 0; i < 40 && !wsPath(); i++) await new Promise(r => requestAnimationFrame(r));
    const name = await CB.term.newSession('shell');
    if (!name) return;
    // The server types it where the shell takes a paste; a shell that does not gets it as keys.
    const pasted = await api('sessions/paste', {}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, text: cmd }) }).then(() => true, () => false);
    let typed = pasted;
    for (let i = 0; i < 30 && !typed; i++) { await new Promise(r => setTimeout(r, 100)); typed = i >= 4 && CB.term.input(name, cmd) === true; }
    toast(typed ? 'Press Enter in the terminal to install Codex, then Check again in Settings › Agents' : `Type it in the terminal: ${cmd}`, 9000);
  }

  function sectionHTML(sec, allOfSec) {
    const rows = sec.id === 'agents' ? allOfSec.filter(r => !U().CODEX_KEYS.includes(r.key)) : allOfSec;
    const { shown, raw } = U().split(rows);
    const lead = query ? '' : sec.id === 'connections' ? foundHTML() : '';
    const special = sec.id === 'projects' ? (query ? '' : projectsHTML()) : sec.id === 'agents' && (!query || /codex/i.test(query) || 'codex'.startsWith(query.toLowerCase())) ? codexHTML() : '';
    if (!rows.length && !special && !lead) return '';
    const rawHTML = raw.length ? `<details class="set-raw"${query ? ' open' : ''}><summary>config.json keys <small>${raw.length} · rarely changed; a read-only one is set in its file</small></summary>${raw.map(rowHTML).join('')}</details>` : '';
    return `<section class="set-sec" data-sec="${sec.id}"><h2>${esc(sec.name)} <small>${esc(sec.sub)}</small></h2>${lead}${shown.map(rowHTML).join('')}${special}${rawHTML}</section>`;
  }

  function focusSig(el) {
    if (el.classList.contains('set-search')) return '.set-search';
    const row = el.closest('[data-key]');
    if (!row) return '';
    const v = el.dataset.v != null ? `[data-v="${CSS.escape(el.dataset.v)}"]` : el.dataset.step != null ? `[data-step="${CSS.escape(el.dataset.step)}"]` : '';
    return `[data-key="${CSS.escape(row.dataset.key)}"] ${el.tagName.toLowerCase()}${v}`;
  }

  function render() {
    if (!page) return;
    const rows = U().search(U().allRows(data && data.settings), query);
    const body = page.querySelector('.set-body');
    const rawOpen = !!body.querySelector('.set-raw[open]');
    const scroll = body.scrollTop, focused = document.activeElement && page.contains(document.activeElement) ? focusSig(document.activeElement) : '';
    const draw = () => { body.innerHTML = U().SECTIONS.map(sec => sectionHTML(sec, rows.filter(r => r.section === sec.id))).join('') || `<p class="set-empty">No setting matches “${esc(query)}”.</p>`; };
    // a search that changed: the rows it drops leave where they were, the ones it brings come in, the
    // kept ones slide to their new places (MO-help-5); any other repaint is the change only
    const searched = drawnFor !== null && drawnFor !== query;
    drawnFor = query;
    if (searched && CB.motion) CB.motion.move(body, draw, el => el.dataset.key || '', { selector: '.set-row[data-key]', place: old => (old.dataset && old.dataset.sec && body.querySelector(`.set-sec[data-sec="${CSS.escape(old.dataset.sec)}"]`)) || body });
    else { draw(); if (CB.motion) CB.motion.seen(body); }
    if (rawOpen) { const raw = body.querySelector('.set-raw'); if (raw) raw.open = true; }
    page.querySelector('.set-nav-list').innerHTML = U().SECTIONS.map(sec => `<button type="button" class="set-navbtn" data-go="${sec.id}"${body.querySelector(`[data-sec="${sec.id}"]`) ? '' : ' disabled'}>${esc(sec.name)}</button>`).join('');
    const file = page.querySelector('.set-file');
    const [head, tail] = data && data.file ? U().pathEnds(setuputil.homePath(data.file)) : ['Loading…', ''];
    file.querySelector('.set-file-a').textContent = head;
    file.querySelector('.set-file-b').textContent = tail;
    file.dataset.path = (data && data.file) || '';
    // the path keeps its place until it is known, "Loading…", off (w127b)
    file.disabled = !file.dataset.path;
    file.title = !file.dataset.path ? 'Settings not loaded yet' : [data.file, data.profile ? 'profile: ' + data.profile : '', 'Click to copy the path'].filter(Boolean).join('\n');
    body.scrollTop = scroll;
    markReading();
    markSaved();
    rove(page);
    if (focused) { const el = page.querySelector(focused); if (el && el !== document.activeElement) el.focus({ preventScroll: true }); }
  }

  // rove gives each radiogroup one tab stop, its picked choice (else its first): the arrows move along
  // it (onKey), Tab goes on to the next setting (walkthrough #5)
  function rove(root) {
    for (const g of root.querySelectorAll('[role="radiogroup"]')) {
      const all = [...g.querySelectorAll('[role="radio"]')].filter(r => r.closest('[role="radiogroup"]') === g && !r.disabled);
      const on = all.find(r => r.getAttribute('aria-checked') === 'true') || all[0];
      for (const r of all) r.tabIndex = r === on ? 0 : -1;
    }
  }

  // markReading lights the nav entry of the section being read: the one gone to, else the one the
  // scroll position is in. It survives every repaint.
  function markReading(id) {
    if (!page) return;
    const body = page.querySelector('.set-body');
    if (id) reading = id;
    else {
      const tops = [...body.querySelectorAll('.set-sec')].map(sec => ({ id: sec.dataset.sec, top: sec.offsetTop - body.offsetTop }));
      const atEnd = body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
      const pinned = tops.find(t => t.id === reading);
      const inView = pinned && pinned.top >= body.scrollTop - 4 && pinned.top < body.scrollTop + body.clientHeight;
      if (!(atEnd && inView)) reading = U().currentSection(tops, body.scrollTop);
    }
    page.querySelectorAll('.set-navbtn').forEach(b => b.setAttribute('aria-current', String(b.dataset.go === reading)));
  }

  function goSection(id) {
    const s = page && page.querySelector(`[data-sec="${CSS.escape(id)}"]`);
    if (!s) return;
    s.scrollIntoView({ block: 'start' });
    markReading(id);
  }

  // ---------------------------------------------------------------- the page

  // oneExit says the tab row above already offers the way back ("‹ Back to <workspace>"): the page
  // then has no Done of its own, so there is one exit (and Esc).
  const oneExit = () => !!(CB.shell && CB.shell.tabs && typeof CB.shell.tabs.backTarget === 'function' && CB.shell.tabs.backTarget());

  function mount(host) {
    host.innerHTML = `<div class="st-dialog set-page" role="region" aria-label="Settings" data-own-keys tabindex="-1">
      <aside class="set-aside"><div class="set-title">${ic('settings', 16)} Settings</div><nav class="set-nav-list"></nav><div class="set-foot">Saved as you change them.<button type="button" class="set-file hit" aria-label="Copy the settings file's path"><span class="set-file-a"></span><span class="set-file-b"></span><span class="set-file-ok" aria-hidden="true"></span></button></div></aside>
      <div class="set-main"><div class="set-top"><input class="set-search" type="search" placeholder="Search settings…" aria-label="Search settings" spellcheck="false"></div><div class="set-body"></div></div></div>`;
    page = host.firstElementChild;
    page.addEventListener('click', onClick);
    page.addEventListener('toggle', e => { if (e.target.classList && e.target.classList.contains('set-found-projects')) foundOpen = e.target.open; }, true);
    page.addEventListener('keydown', onKey);
    page.addEventListener('change', onChange);
    page.querySelector('.set-search').addEventListener('input', e => { query = e.target.value; render(); });
    page.querySelector('.set-body').addEventListener('scroll', () => markReading(), { passive: true });
    reading = '';
    render();
    load().then(() => { render(); if (wanted) goSection(wanted); });
    loadFound().then(() => { if (page) render(); });
    loadCodex();
    // the keyboard starts at the top: the search box (walkthrough #4; .st-nav.on was the Navigation
    // card, far down the page)
    queueMicrotask(() => {
      const focus = page && page.querySelector('.set-search');
      if (focus) focus.focus({ preventScroll: true });
    });
  }

  function unmount() {
    if (page) page.remove();
    page = null;
  }

  function onClick(e) {
    const t = e.target.closest('button');
    if (!t || t.disabled) return;
    const copy = t.closest('.set-file');
    if (copy) { copyPath(copy); return; }
    if (t.dataset.go) { goSection(t.dataset.go); return; }
    if (t.dataset.ignored) { showIgnored(t); return; }
    if (t.dataset.resetAll) { resetAll(t.dataset.resetAll); return; }
    if (t.dataset.remove) { removeProject(t.dataset.remove); return; }
    if (t.hasAttribute('data-add-project')) { if (typeof addProjectDialog === 'function') addProjectDialog(); return; }
    if (t.dataset.act === 'codex-install') { installCodex(); return; }
    if (t.dataset.act === 'codex-check') { codex = null; render(); loadCodex(true); return; }
    if (t.dataset.act === 'connect-jira' || t.dataset.act === 'jira') { if (CB.setup) CB.setup.jiraForm(); return; }
    if (t.dataset.act === 'copy') { if (CB.setup) CB.setup.copy(t.dataset.cmd); return; }
    if (t.dataset.act === 'recheck') { t.disabled = true; loadFound().then(() => { checkedAt.found = Date.now(); render(); }); return; }
    if (t.dataset.act === 'reset-order') { resetOrder(); return; }
    if (t.dataset.act === 'setup-again') { if (CB.setup) CB.setup.open(null, { again: true }); return; }
    if (t.dataset.act === 'remote') { const sb = document.getElementById('sbRemote'); if (sb) sb.click(); return; }
    if (t.hasAttribute('data-unfold')) { t.setAttribute('aria-expanded', String(t.getAttribute('aria-expanded') !== 'true')); return; }
    const rowEl = t.closest('[data-key]');
    if (!rowEl || (t.dataset.v == null && t.dataset.step == null)) return;
    const row = U().allRows(data && data.settings).find(r => r.key === rowEl.dataset.key);
    if (!row) return;
    if (t.dataset.step != null) { pick(row, themes.codeSize(valueOf(row), CB.prefs.get('ui.textSize', themes.TEXT_BASE)) + Number(t.dataset.step)); return; }
    if (row.store === 'server') { writeServer({ [row.key]: t.dataset.v === 'true' }).then(ok => { render(); if (ok) saved(row.key); }); return; }
    pick(row, t.dataset.v);
  }

  function onChange(e) {
    const t = e.target;
    if (t.classList.contains('set-codex-bin')) writeServer({ codex_cmd: U().codexCmdValue(t.value) }).then(() => loadCodex());
    else if (t.classList.contains('set-codex-model')) writeServer({ codex_model: t.value.trim() || null }).then(() => loadCodex());
    else if (t.classList.contains('set-input')) {
      const row = serverRow(t.dataset.key);
      writeServer({ [t.dataset.key]: U().parseInput(t.value, row && row.value) }).then(ok => { render(); if (ok) saved(t.dataset.key); });
    }
  }

  // showIgnored turns a project's show ignored files toggle (t) over: the tree reads it again where
  // that project shows.
  function showIgnored(t) {
    const id = t.dataset.ignored, on = t.getAttribute('aria-checked') !== 'true';
    api('projects/settings', { project: id, show_ignored: on ? '1' : '0' }, { method: 'POST' })
      .then(r => { const p = S.projects.find(x => x.id === id); if (p) p.show_ignored = r.show_ignored; if (page) render(); if (p && p.id === S.pid) { S.tree.clear(); refreshTree(true); } })
      .catch(err => toast(err.message));
  }

  function onKey(e) {
    // a field: Esc puts the value it had back and leaves the field, never the page; a long one saves
    // on Enter (no line break)
    if (e.target.classList && e.target.classList.contains('set-input') && !e.isComposing) {
      if (e.key === 'Enter' && e.target.classList.contains('set-long')) { e.preventDefault(); e.stopPropagation(); e.target.blur(); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.target.value = e.target.defaultValue; e.target.blur(); return; }
    }
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (query) { query = ''; page.querySelector('.set-search').value = ''; render(); } else close();
      return;
    }
    const b = e.target.closest && e.target.closest('[role="radio"]');
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (b && step) {
      e.preventDefault();
      const all = [...b.parentElement.querySelectorAll('[role="radio"]:not([disabled])')];
      const next = all[(all.indexOf(b) + step + all.length) % all.length];
      if (next) { const sig = focusSig(next); next.click(); const again = page && page.querySelector(sig); if (again) again.focus(); }
    }
    e.stopPropagation();
  }

  // resetOrder is Reset order: every list goes back to its own order, and the toast's Undo puts
  // the orders kept until then back. With none kept it says so and changes nothing.
  function resetOrder() {
    if (!CB.reorder) return;
    const kept = CB.reorder.snapshot();
    if (!Object.keys(kept).length) { toast('Nothing to reset: every list is in its own order'); return; }
    CB.reorder.reset();
    CB.notify.undo({ text: 'Every list is back in its own order', undone: 'Your order is back', undo: () => CB.reorder.putBack(kept) });
  }

  function resetAll(key) {
    for (const path of Object.keys(overrides())) CB.prefs.reset(key, { workspace: path });
    render();
  }

  // removeProject takes a project off the list (DELETE /api/projects), a hold (CB.notify) with no
  // question: its row leaves at once and comes back on Undo or a refusal; files on disk are not touched.
  async function removeProject(id) {
    const p = S.projects.find(x => x.id === id);
    if (!p || removing.has(id)) return;
    removing.add(id);
    render();
    const o = await CB.notify.hold({ text: `${p.auto ? 'Hiding' : 'Removing'} the project “${p.name}”`, failed: p.auto ? 'Not hidden' : 'Not removed', done: `${p.auto ? 'Hid' : 'Removed'} the project “${p.name}”`, also: 'files on disk are not touched', undone: 'it stays on the list',
      commit: { method: 'DELETE', url: '/api/projects?project=' + encodeURIComponent(p.id) } });
    if (o.state === 'done') await loadProjects().catch(() => {});
    removing.delete(id);
    render();
  }

  function open(section) {
    if (typeof hideMenu === 'function') hideMenu();
    wanted = typeof section === 'string' ? section : '';
    if (!page) {
      prevTab = CB.shell.tabs.current();
      prevWs = prevTab ? '' : wsPath();
      CB.shell.tabs.register(TAB);
    }
    CB.shell.tabs.show('settings', 'api');
    if (page && wanted) goSection(wanted);
  }

  // copyPath copies the settings file's path and shows the copied mark for a moment.
  async function copyPath(b) {
    try { await navigator.clipboard.writeText(b.dataset.path || ''); } catch { toast('The path could not be copied'); return; }
    b.querySelector('.set-file-ok').innerHTML = ic('check', 12) || '✓';
    b.classList.add('copied');
    setTimeout(() => b.classList.remove('copied'), 1600);
  }

  function close() {
    const tab = prevTab, ws = prevWs;
    prevTab = ''; prevWs = ''; query = '';
    if (CB.shell.tabs.backTarget && CB.shell.tabs.backTarget()) { CB.shell.tabs.back(); return; }
    if (tab && tab !== 'settings') { CB.shell.tabs.show(tab, 'api'); return; }
    if (ws && CB.ws && CB.ws.open) { unmount(); CB.ws.open(ws); return; }
    CB.shell.tabs.show('home', 'api');
  }

  // ---------------------------------------------------------------- a workspace's own layout

  function openWorkspaceSettings(path) {
    const item = CB.inventory && CB.inventory.get(path);
    const name = (item && (item.key || item.name)) || String(path).split('/').pop();
    const m = document.createElement('div');
    m.className = 'modal set-wsmodal';
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('data-own-keys', '');
    m.tabIndex = -1;
    const back = $('#modalBack'), was = document.activeElement;
    const rows = U().ROWS.filter(r => LAYOUT_KEYS.includes(r.key));
    const paint = () => {
      const own = store.get('layoutOverride.' + path, {}) || {};
      const n = rows.filter(r => Object.prototype.hasOwnProperty.call(own, r.key)).length;
      m.innerHTML = `<div class="form"><h2>Workspace settings</h2>
        <div class="wm-cks">${rows.map(r => {
          const res = U().resolve(r.key, CB.prefs.get(r.key), own, r.def);
          return `<div class="set-row" data-key="${esc(r.key)}" data-own="${res.overridden}"><div class="set-lbl"><div class="set-name">${esc(r.label)}</div><div class="set-sub">${res.overridden ? 'This workspace' : 'Follows Settings'}</div></div>`
            + `<div class="set-ctl">${segHTML(r, res.value)}</div></div>`;
        }).join('')}</div>
        <div class="row-btns"><button type="button" class="btn set-wsreset" data-wm="cancel" title="Back to Settings › Layout"${n ? '' : ' disabled'}>Reset</button><button type="button" class="btn set-wsdone">Done</button></div></div>`;
    };
    const closeIt = () => { m.remove(); back.classList.add('hidden'); back.onclick = null; if (was && was.isConnected && was.focus) was.focus({ preventScroll: true }); };
    m.addEventListener('click', e => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.classList.contains('set-wsdone')) { closeIt(); return; }
      if (t.classList.contains('set-wsreset')) { for (const r of rows) CB.prefs.reset(r.key, { workspace: path }); paint(); return; }
      const key = t.closest('[data-key]') && t.closest('[data-key]').dataset.key;
      if (key && t.dataset.v != null) { CB.prefs.set(key, t.dataset.v, { workspace: path }); paint(); }
    });
    m.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closeIt(); } e.stopPropagation(); });
    paint();
    document.body.appendChild(m);
    CB.modal?.adopt(m, { size: 'm', icon: 'settings', sub: `${name} · overrides Settings › Layout`, done: true, cancel: '.set-wsdone', note: 'Changes apply at once', close: closeIt });
    back.classList.remove('hidden');
    back.onclick = closeIt;
    m.focus();
    return m;
  }

  const TAB = { id: 'settings', label: 'Settings', order: 90, hidden: true, icon: 'settings', mount, unmount };
  CB.shell.tabs.register(TAB);
  CB.on('projects', () => { if (page) render(); });
  CB.on('setup', () => { if (page) loadFound().then(render); });
  CB.shell.menus.extend('workspace', item => {
    const path = item && typeof item === 'object' ? item.path : item;
    return path ? [{ label: 'Workspace settings…', title: 'This workspace\'s own strip style and hover', run: () => openWorkspaceSettings(path) }] : [];
  });

  CB.settings = { open, close, KEY, openWorkspace: openWorkspaceSettings, applyLook, get NAV_CHOICES() { return U().NAV_CHOICES; }, get BY_CHOICES() { return U().BY_CHOICES; } };
})();
