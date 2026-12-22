'use strict';
// settingsutil.js (SETUP): the Settings page's schema and pure helpers: its sections, the browser's own
// settings (CB.prefs keys, the theme, Start each day on Home) beside the server's (GET
// /api/settings), search, per-workspace override resolution and source tags. No DOM, so node tests
// load it; the browser sees it as the global settingsutil.

const settingsutil = (() => {
  // SECTIONS open on what a person changes (look, workspaces, layout, agents); what the machine
  // holds (the config.json keys nobody edits here) stays folded at the end of Advanced.
  const SECTIONS = [
    { id: 'look', name: 'Look & keys', sub: 'colours keep one meaning in every theme' },
    { id: 'workspaces', name: 'Workspaces', sub: 'applies to every workspace' },
    { id: 'layout', name: 'Layout', sub: 'a workspace can override the strips' },
    { id: 'agents', name: 'Agents', sub: 'what a new ticket session starts with' },
    { id: 'connections', name: 'Connections', sub: 'Jira, GitHub and the tools Workbench runs' },
    { id: 'projects', name: 'Projects', sub: 'the folders Workbench indexes' },
    { id: 'advanced', name: 'Advanced', sub: 'rarely changed; config.json keys at the end' },
  ];
  const SECTION_BY_NAME = Object.fromEntries(SECTIONS.map(s => [s.name, s.id]));

  const NAV_CHOICES = [
    { id: 'tree', name: 'Rail + Tree', text: 'Default. Collapses to avatars, expands to the Tree.' },
    { id: 'tabs', name: 'Tab groups', text: 'Workspaces as two-line tabs in coloured groups on top.' },
    { id: 'one', name: 'One tree', text: 'Workspaces are roots; the open one holds Project | Changes.' },
    { id: 'grid', name: 'Workspace map', text: 'The strip\'s map button zooms out to live tiles in areas you draw.' },
  ];
  const BY_CHOICES = [
    { id: 'groups', name: 'My groups', text: 'The groups you make and drag workspaces into' },
    { id: 'epic', name: 'Jira epic', text: 'Each ticket under its Jira epic, a sub-task under its story' },
  ];
  const PLAN_CHOICES = [['light', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['max', 'Max']];
  const PERMISSION_CHOICES = [['default', 'Ask every time'], ['auto', 'Auto']];
  const PASS_CHOICES = [[3, '3'], [6, '6'], [9, '9']];
  const AGENT_CHOICES = [['claude', 'Claude Code'], ['codex', 'Codex']];

  // SELECTED_STYLES are the ways "the one you're on" is drawn (look.css, <html data-sel-style>).
  const SELECTED_STYLES = [['hairline', 'Fill + hairline'], ['soft', 'Soft fill'], ['raised', 'Raised']];

  // ROWS are the settings the page draws itself. kind: seg (one of choices), toggle, nav (the cards),
  // theme or keymap. store: where the value lives: pref (CB.prefs), local (localStorage as app.js's
  // store keeps it), theme, groupBy, ticket (ticket_defaults.<field>), none.
  const ROWS = [
    { key: 'ws.nav', section: 'workspaces', kind: 'nav', label: 'Navigate workspaces with', store: 'pref', def: 'tree' },
    { key: 'rail.hover', section: 'workspaces', kind: 'seg', label: 'Rail hover shows', sub: 'one at a time: Peek the Tree turns the preview off (Rail + Tree only)', store: 'pref', def: 'preview', choices: [['preview', 'Avatar preview'], ['peek', 'Peek the Tree']] },
    { key: 'ws.groupBy', section: 'workspaces', kind: 'seg', label: 'Group workspaces by', sub: 'how the rail, the Tree and the tabs group your workspaces', store: 'groupBy', def: 'groups', choices: [['groups', 'My groups'], ['epic', 'Jira epic']] },
    { key: 'ws.switcher', section: 'workspaces', kind: 'toggle', label: '⌘J switcher', sub: 'the tree switcher with preview, in every mode; off frees the key', store: 'pref', def: true },
    { key: 'ui.switchOrder', section: 'workspaces', kind: 'seg', label: '⌥Tab order', sub: 'the workspace you are in stays first · Most recent: as you last showed them · Needs you first: the ones waiting on you come next', store: 'pref', def: 'recent', choices: [['recent', 'Most recent'], ['needs', 'Needs you first']] },
    { key: 'ui.railLabels', section: 'layout', kind: 'seg', label: 'Rail labels', sub: 'Spine: the group\'s name runs beside its avatars · Two-line: number over name, above them', store: 'pref', def: 'spine', choices: [['spine', 'Spine'], ['two', 'Two-line']] },
    { key: 'ui.railFold', section: 'layout', kind: 'seg', label: 'Folded sections', sub: 'what a folded rail section shows under its avatars · Dots: a dot per hidden workspace in its state\'s colour · Count: +N · Pill: the +N pill · Idle only: only the idle ones fold', store: 'pref', def: 'dots', choices: [['dots', 'Dots'], ['count', 'Count'], ['pill', 'Pill'], ['idle', 'Idle only']] },
    { key: 'ui.railFoldShow', section: 'layout', kind: 'seg', label: 'Avatars in a folded section', sub: 'how many a folded rail section keeps: the open one, then the ones that need you and the ones used last, in the section\'s order; the dots or +N stand for the rest', store: 'pref', def: 3, choices: [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']] },
    { key: 'ui.railByHand', section: 'layout', kind: 'toggle', label: 'Arrange avatars by hand', sub: 'drag an avatar, or Move up and Move down, to set its place in an open rail section; off, each section keeps its ticket order and your groups their own', store: 'pref', def: false },
    { key: 'ui.hoverCard', section: 'layout', kind: 'seg', label: 'Hover card', sub: 'Compact: who, lane and the state chip · Detailed adds PR, CI and recent activity', store: 'pref', def: 'compact', choices: [['detailed', 'Detailed'], ['compact', 'Compact']] },
    { key: 'launch', section: 'layout', kind: 'seg', label: 'On launch', sub: 'where Workbench opens', store: 'pref', def: 'last', choices: [['last', 'Last workspace'], ['home', 'Home']] },
    { key: 'board.todayFirst', section: 'layout', kind: 'toggle', label: 'Start each day on Home', sub: 'the first visit of a day opens Home, not the view you left', store: 'local', def: true },
    { key: 'ui.stripHover', section: 'layout', kind: 'seg', label: 'Side strips on hover', sub: 'a tooltip names the icon, or after a moment the strip opens over the pane as icon + label rows', store: 'pref', def: 'tooltip', choices: [['tooltip', 'Tooltip'], ['expand', 'Expand on hover']], override: true },
    { key: 'ui.stripStyle', section: 'layout', kind: 'seg', label: 'Strip style', sub: 'how the left and right strips show their panes', store: 'pref', def: 'icons', choices: [['icons', 'Icons'], ['label', 'Icon + label'], ['rotated', 'Rotated labels']], override: true },
    { key: 'ui.order', section: 'layout', kind: 'action', label: 'List order', sub: 'side icons, the foot buttons, pane tabs, the Home tabs and menu rows go back to their own order (drag any of them, or Alt+↑/↓, to reorder)', store: 'none', action: 'Reset order', act: 'reset-order' },
    { key: 'theme', section: 'look', kind: 'theme', label: 'Theme', store: 'theme', def: 'material-darker' },
    { key: 'ui.selectedStyle', section: 'look', kind: 'seg', label: 'Selected style', sub: 'how the one you\'re on is drawn, everywhere: tabs, rows, strips, chips, avatars, cards', store: 'pref', def: 'hairline', choices: SELECTED_STYLES },
    { key: 'ui.density', section: 'look', kind: 'seg', label: 'Density', sub: 'Comfortable fits most screens; Compact shows more rows', store: 'pref', def: 'comfortable', choices: [['comfortable', 'Comfortable'], ['compact', 'Compact']] },
    { key: 'ui.textSize', section: 'look', kind: 'seg', label: 'Interface text size', sub: 'every label, row and pane grows with it · ⌘+ / ⌘− / ⌘0 anywhere outside an editor or a terminal', store: 'pref', def: 13, choices: [12, 13, 14, 15, 16, 17, 18].map(n => [n, String(n)]) },
    { key: 'ui.editorSize', section: 'look', kind: 'size', label: 'Editor font size', sub: 'the code editor and diffs · ⌘= / ⌘− in an editor still zooms it, until this changes', store: 'pref', def: 'same', min: 10, max: 24 },
    { key: 'ui.termSize', section: 'look', kind: 'size', label: 'Terminal font size', sub: 'every terminal, refitted as it changes', store: 'pref', def: 'same', min: 10, max: 24 },
    { key: 'keymap', section: 'look', kind: 'keymap', label: 'Keyboard', sub: 'the keys your fingers already know', store: 'none', def: 'jetbrains' },
    { key: 'ticket_defaults.agent', section: 'agents', kind: 'seg', label: 'Default agent', sub: 'does the work in each new ticket workspace', store: 'ticket', def: 'claude', choices: AGENT_CHOICES },
    { key: 'ticket_defaults.plan', section: 'agents', kind: 'seg', label: 'Planning depth', sub: 'Low: a short plan in ~2 min · High: reads more and asks the key decisions up front (~10 min)', store: 'ticket', def: 'high', choices: PLAN_CHOICES },
    { key: 'ticket_defaults.qa_env', section: 'agents', kind: 'seg', label: 'Where QA tests', sub: 'Own sandbox: a private copy of the product per ticket', store: 'ticket', def: 'sandbox', choices: [['sandbox', 'Own sandbox']], devEnv: true },
    { key: 'ticket_defaults.permission_mode', section: 'agents', kind: 'seg', label: 'Agent permissions', sub: 'Auto: edits, builds and runs tests in the workspace without asking; asks before anything leaves your machine. Remote Control follows it too, unless remote_control.args names a mode', store: 'ticket', def: 'auto', choices: PERMISSION_CHOICES },
    { key: 'ticket_defaults.max_passes', section: 'agents', kind: 'seg', label: 'Automatic review passes', sub: 'the agent reviews its own work up to this many times, then hands off to you', store: 'ticket', def: 9, choices: PASS_CHOICES },
    { key: 'notify.desktop', section: 'agents', kind: 'toggle', label: 'Desktop notification', sub: 'only for questions, approvals and failures, never for progress', store: 'pref', def: true },
    { key: 'setup.again', section: 'connections', kind: 'action', label: 'First launch', sub: 'what Workbench found on this machine, and the defaults', store: 'none', action: 'Run setup again', act: 'setup-again' },
    { key: 'remote.control', section: 'advanced', kind: 'action', label: 'Remote Control', sub: 'claude.ai/code and the Claude app reach this machine', store: 'none', action: 'Remote Control…', act: 'remote' },
  ];

  const str = v => (v == null ? '' : String(v));
  const norm = s => str(s).toLowerCase();
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

  // sectionOf is the section id of a server row's section name, advanced when unknown.
  const sectionOf = name => SECTION_BY_NAME[name] || 'advanced';

  // sourceTag is the tag a row wears (default, config, profile, plugin, browser or workspace) with a
  // sentence saying where the value is kept as its title.
  function sourceTag(row) {
    const src = str(row && row.source) || 'default';
    const tag = src.startsWith('plugin') ? 'plugin' : ['config', 'profile', 'default', 'browser', 'workspace'].includes(src) ? src : 'default';
    const file = str(row && row.file);
    const title = {
      config: `Set in ${file || 'config.json'}; a change here is saved there`,
      profile: `Set by your team's profile${file ? ' (' + file + ')' : ''}; change it there`,
      plugin: file ? `Set in the ticket plugin's config (${file})` : 'Set in the ticket plugin\'s config: ' + src,
      browser: 'Kept in this browser', default: 'The built-in default', workspace: 'This workspace\'s own',
    }[tag] || '';
    return { tag, title };
  }

  // HINTS say in a sentence what a config.json key the page lists does, with its unit, and what a
  // field left empty means; the key itself goes in the row's tooltip.
  const HINTS = {
    refresh_every: 'how often the Board reloads, such as 30m or 1h; 0 = only when you press Refresh',
    watch_pr_feedback: 'how often PR reviews are read, such as 15m; empty = never',
    walkthrough_timeout: 'how long writing a walkthrough may take, such as 20m',
    auto_walkthrough: 'the agent writes a guided tour of the change when it hands off',
    auto_close_out: 'the timed refresh cleans up merged tickets Done in Jira and marks them done; Refresh by hand always does',
    fresh_rounds: 'each review round starts the agent on a new conversation',
    review_orgs: 'GitHub organizations, comma-separated',
    review_teams: 'each team and the GitHub logins whose PRs are its, as JSON',
    max_gopls: 'Go language servers kept running at once; more uses more memory',
    agent_model: 'the model the Agent pane asks for; empty = the agent\'s own default',
    task_model: 'the quick model that tidies a typed task; empty = the agent\'s default',
    day_start: 'when the day begins for today\'s list and the standup, as HH:MM',
    jira_todo_jql: 'the Jira search the Board\'s To do column lists',
    ui: 'the look a browser starts with the first time it opens Workbench',
  };

  // durationText is a Go duration as one types it: 20m0s as 20m, 1h30m0s as 1h30m; anything else as is.
  const durationText = v => (typeof v === 'string' && /^(\d+h)?(\d+m)?(\d+(\.\d+)?s)?$/.test(v) && v ? v.replace(/(\d)m0s$/, '$1m').replace(/(\d)h0m$/, '$1h') || v : v);

  // valueText words a server value in one line: lists joined, objects as JSON.
  function valueText(v) {
    if (v == null || v === '') return '';
    if (Array.isArray(v)) return v.map(x => (typeof x === 'object' ? JSON.stringify(x) : str(x))).join(', ');
    if (typeof v === 'object') return JSON.stringify(v);
    return str(v);
  }

  // parseInput turns what was typed for a server key back into its JSON value: JSON for an object
  // or a list (a list may also be typed comma-separated), a number for a number, else the text; ''
  // removes the key.
  function parseInput(text, was) {
    const t = str(text).trim();
    if (t === '') return '';
    if (typeof was === 'number') return Number(t);
    if (Array.isArray(was) || (was && typeof was === 'object') || /^[[{]/.test(t)) {
      try { return JSON.parse(t); } catch { return Array.isArray(was) ? t.split(',').map(s => s.trim()).filter(Boolean) : t; }
    }
    return t;
  }

  // serverRows are GET /api/settings's settings as page rows, those the page draws itself left out.
  // The day's keys (day_start, task_model) fall to Advanced (sectionOf): Today has no gear of its own.

  function serverRows(settings) {
    return (Array.isArray(settings) ? settings : []).filter(r => r && !['ticket_defaults', 'ui', 'setup_done'].includes(r.key))
      .map(r => {
        const raw = isRawKey(r);
        return { key: r.key, section: raw ? 'advanced' : sectionOf(r.section), kind: 'server', label: r.label || r.key, sub: HINTS[r.key] || '', store: 'server', value: durationText(r.value), def: durationText(r.default),
          source: r.source, file: r.file, editable: !!r.editable, restart: !!r.restart, raw };
      });
  }

  // machineLabel is the label the server makes up for a key nobody named: agent_cmd -> "Agent cmd".
  const machineLabel = key => { const t = str(key).replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };

  // isRawKey reports whether a server setting is a raw config.json key: one that cannot be edited
  // here, or that has no name of its own. Those fold under Advanced › config.json keys.
  const isRawKey = r => !r.editable || !r.label || r.label === r.key || r.label === machineLabel(r.key);

  // split parts a section's rows into the settings it shows and the raw keys it folds away.
  const split = rows => ({ shown: rows.filter(r => !r.raw), raw: rows.filter(r => r.raw) });

  // sourceShown reports whether a row's source is worth a tag: only what a file sets (config,
  // profile, plugin). A default or a browser's own pick wears none.
  const sourceShown = tag => ['config', 'profile', 'plugin', 'workspace'].includes(tag);

  // currentSection is the id of the section a scrolled page is reading: the last whose top (tops:
  // [{id, top}] in page order, relative to the scroller) is at or above the fold line, else the first.
  function currentSection(tops, scrollTop, line = 24) {
    let cur = tops.length ? tops[0].id : '';
    for (const t of tops) if (t.top <= scrollTop + line) cur = t.id;
    return cur;
  }

  // qaChoicesFor are Where QA tests' choices: the sandbox, and the profile's shared dev env if any
  // (as first launch offers).
  const qaChoicesFor = devEnv => [['sandbox', 'Own sandbox'], ...(devEnv ? [[devEnv, `Shared ${devEnv}`]] : [])];

  // allRows are the page's rows in section order: its own first, then the server's.
  function allRows(settings) {
    const order = Object.fromEntries(SECTIONS.map((s, i) => [s.id, i]));
    const own = ROWS.map((r, i) => ({ ...r, i }));
    const srv = serverRows(settings).map((r, i) => ({ ...r, i: 1000 + i }));
    return [...own, ...srv].sort((a, b) => order[a.section] - order[b.section] || a.i - b.i);
  }

  // matches reports whether a row matches every word of q, in its label, sub, key, section, choices
  // or a short value (SEARCH_VALUE_MAX: a long one, a JQL, would match words it only quotes).
  const SEARCH_VALUE_MAX = 24;
  function matches(row, q) {
    const words = norm(q).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const sec = SECTIONS.find(s => s.id === row.section), value = row.kind === 'server' ? valueText(row.value) : '';
    const hay = norm([row.label, row.sub, row.key, row.action, sec && sec.name, (row.choices || []).map(c => c[1]).join(' '), value.length <= SEARCH_VALUE_MAX ? value : ''].join(' '));
    return words.every(w => hay.includes(w));
  }

  const search = (rows, q) => rows.filter(r => matches(r, q));

  // isLong reports whether a server row's text is too long to sit beside its label: its field goes
  // under the label at the column's width (D-help-26). LONG_KEYS are long by nature, empty or not.
  const LONG_AT = 48, LONG_KEYS = ['jira_todo_jql'];
  const isLong = row => !!row && (LONG_KEYS.includes(row.key) || valueText(row.value).length > LONG_AT || valueText(row.def).length > LONG_AT);

  // resolve is the value a workspace sees for key: its own override, else the global value, else
  // the default; overridden says which.
  function resolve(key, global, override, def) {
    if (has(override, key)) return { value: override[key], overridden: true };
    return { value: global === undefined || global === null ? def : global, overridden: false };
  }

  // overrideCount counts the workspaces whose overrides (path -> {key: value}) set key.
  const overrideCount = (key, overrides) => Object.values(overrides || {}).filter(o => has(o, key)).length;

  // overridesOf reads every workspace's overrides from storage entries [key, json] kept as
  // cb.layoutOverride.<path>.
  function overridesOf(entries) {
    const out = {};
    for (const [k, v] of entries || []) {
      if (!String(k).startsWith('cb.layoutOverride.')) continue;
      try { const o = JSON.parse(v); if (o && typeof o === 'object' && Object.keys(o).length) out[k.slice('cb.layoutOverride.'.length)] = o; } catch { /* not ours */ }
    }
    return out;
  }

  // navChoices are the navigation cards offered: those the workspaces support.
  const navChoices = supported => NAV_CHOICES.filter(c => !supported || supported.includes(c.id));

  // ticketValue is a ticket_defaults field as shown: what is set, else the row's default.
  function ticketValue(defaults, field, def) {
    const v = defaults && defaults[field];
    return v === undefined || v === null || v === '' || v === 0 ? def : v;
  }

  // CODEX_KEYS are the config.json keys the Codex block of Agents draws itself.
  const CODEX_KEYS = ['codex_cmd', 'codex_model'];

  // codexView words the Codex block from GET /api/agents/codex's answer (null while it loads): the
  // mark, the headline, where it was found, and what its buttons do.
  function codexView(st) {
    if (!st) return { mark: 'optional', head: 'Looking for Codex…', detail: '', found: false, bin: '', model: '', install: '' };
    const bin = (Array.isArray(st.cmd) && st.cmd[0]) || '';
    const base = { bin, model: st.model || '', install: st.install || '', found: !!st.found };
    if (st.found) return { ...base, mark: 'ok', head: `Codex found${st.version ? ' · ' + st.version : ''}`, detail: st.path || bin };
    if (st.failed) return { ...base, mark: 'todo', head: 'Could not look for Codex', detail: st.failed };
    return { ...base, mark: 'todo', head: 'Codex is not installed', detail: bin ? `nothing runs at ${bin}` : 'no codex on your login PATH · optional second agent' };
  }

  // checkedLine says when a Check again last answered (at, ms): just now within a minute, else at its
  // time; '' before any.
  const checkedLine = (at, now = Date.now()) => (!at ? '' : now - at < 60000 ? 'Checked just now'
    : `Checked at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);

  // codexCmdValue is the codex_cmd a typed binary path saves: the path alone, null for none.
  const codexCmdValue = text => { const v = String(text == null ? '' : text).trim(); return v ? [v] : null; };

  // pathEnds splits a path for a one-line, middle-truncated show: [head, tail], the tail its last two
  // parts, which stay whole while the head gives way ("~/…/config/config.json"); a short path is all tail.
  function pathEnds(path) {
    const p = String(path || ''), parts = p.split('/');
    if (parts.length <= 3) return ['', p];
    return [parts.slice(0, -2).join('/'), '/' + parts.slice(-2).join('/')];
  }

  return { pathEnds, HINTS, durationText, CODEX_KEYS, codexView, checkedLine, codexCmdValue, SECTIONS, ROWS, NAV_CHOICES, BY_CHOICES, PLAN_CHOICES, PERMISSION_CHOICES, PASS_CHOICES, AGENT_CHOICES, SELECTED_STYLES,
    machineLabel, isRawKey, split, sourceShown, currentSection, qaChoicesFor, sectionOf, sourceTag, valueText, parseInput, serverRows, allRows, matches, search, isLong, resolve, overrideCount, overridesOf, navChoices, ticketValue };
})();

if (typeof module !== 'undefined') module.exports = settingsutil;
