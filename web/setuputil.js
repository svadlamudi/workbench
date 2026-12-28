'use strict';
// setuputil.js (SETUP): first launch's pure part: its steps, the defaults a skip keeps, the rows of
// what was found, the glossary and stages, the Ready summary and the body POST /api/setup/finish
// takes. No DOM, so node tests load it; the browser sees it as the global setuputil.

const setuputil = (() => {
  const STEPS = [
    { id: 'connect', name: 'Connect' },
    { id: 'how', name: 'How it works' },
    { id: 'agents', name: 'Agents' },
    { id: 'look', name: 'Look & keys' },
    { id: 'ready', name: 'Ready' },
  ];

  // DEFAULTS are the picks a skip keeps.
  const DEFAULTS = Object.freeze({ agent: 'claude', plan: 'high', qaEnv: 'sandbox', permission: 'auto', passes: 9, notify: true, theme: 'material-darker', density: 'comfortable', textSize: 13, keymap: 'jetbrains' });

  const PLANS = [['light', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['max', 'Max']];
  const PERMISSIONS = [['default', 'Ask every time'], ['auto', 'Auto']];
  const PASSES = [3, 6, 9];
  const THEME_NAMES = { 'material-darker': 'Material Darker', 'new-ui-dark': 'New UI Dark' };
  const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex' };
  // REQUIRED are the Connect rows a workspace cannot run without; the others are optional.
  const REQUIRED = ['git', 'gh', 'claude'];

  // STAGES are a ticket's eight stages, start to merge: who acts at each (you or the agent).
  const STAGES = [
    { n: 1, name: 'Start', text: 'creates the folder, worktrees, sandbox', actor: 'agent' },
    { n: 2, name: 'Research', text: 'reads code and docs', actor: 'agent' },
    { n: 3, name: 'Plan', text: 'you answer its decisions', actor: 'you' },
    { n: 4, name: 'Implement', text: 'code + tests', actor: 'agent' },
    { n: 5, name: 'QA', text: 'tests it in the sandbox', actor: 'agent' },
    { n: 6, name: 'Hand-off', text: 'you review the change', actor: 'you' },
    { n: 7, name: 'PRs', text: 'you approve: push + draft PRs', actor: 'you' },
    { n: 8, name: 'Merge', text: 'you press Merge', actor: 'you' },
  ];

  const str = v => (v == null ? '' : String(v));
  const planName = id => (PLANS.find(p => p[0] === id) || PLANS[2])[1];
  const permissionName = id => (PERMISSIONS.find(p => p[0] === id) || PERMISSIONS[1])[1];

  // picksOf are the defaults overlaid with what the server already holds (ticket_defaults) and with
  // the picks made.
  function picksOf(state, made) {
    const td = (state && state.ticketDefaults) || {};
    const fromServer = {};
    if (td.agent) fromServer.agent = td.agent;
    if (td.plan && td.plan !== 'auto') fromServer.plan = td.plan;
    if (td.qa_env) fromServer.qaEnv = td.qa_env;
    if (td.permission_mode) fromServer.permission = td.permission_mode;
    if (td.max_passes) fromServer.passes = td.max_passes;
    return { ...DEFAULTS, ...fromServer, ...(made || {}) };
  }

  // devEnvName is the profile's shared dev env's name, '' without one.
  const devEnvName = profile => (profile && profile.features && profile.features.devEnv && profile.devEnv && profile.devEnv.name) || '';

  // INSTALL are the commands that install a missing tool, by platform (mac, else other).
  const INSTALL = {
    git: { mac: 'xcode-select --install', other: 'sudo apt install git' },
    gh: { mac: 'brew install gh', other: 'sudo apt install gh' },
    claude: { mac: 'npm install -g @anthropic-ai/claude-code', other: 'npm install -g @anthropic-ai/claude-code' },
    codex: { mac: 'npm install -g @openai/codex', other: 'npm install -g @openai/codex' },
  };

  // installCommand is the command that installs tool id on this platform, '' for none.
  const installCommand = (id, mac = true) => (INSTALL[id] ? INSTALL[id][mac ? 'mac' : 'other'] : '');

  // connectRows are the Connect step's found rows: id, name, mark (ok, optional, todo), detail, and
  // the one thing to do about a missing tool: cmd, the command to copy (install, or sign in), or
  // action, a dialog's name (Connect Jira…).
  function connectRows(state, { mac = true } = {}) {
    const p = (state && state.probe) || {};
    const t = name => p[name] || {};
    const jira = (state && state.jira) || {};
    const ghIn = t('gh').found && !!t('gh').detail;
    const rows = [
      { id: 'git', name: 'git', mark: t('git').found ? 'ok' : 'todo', detail: t('git').found ? ('git ' + str(t('git').detail)).trim() : 'not found · makes the workspaces', cmd: t('git').found ? '' : installCommand('git', mac) },
      { id: 'gh', name: 'GitHub', mark: t('gh').found ? 'ok' : 'todo', detail: t('gh').found ? (ghIn ? 'GitHub CLI (gh) signed in · ' + t('gh').detail : 'GitHub CLI (gh) found · not signed in') : 'not found · the GitHub CLI (gh) opens the PRs',
        cmd: !t('gh').found ? installCommand('gh', mac) : ghIn ? '' : 'gh auth login' },
      { id: 'claude', name: 'Claude Code', mark: t('claude').found ? 'ok' : 'todo', detail: t('claude').found ? (t('claude').detail === 'signed in' ? 'signed in · does the work in each workspace' : 'found · does the work in each workspace') : 'not found · runs the agents', cmd: t('claude').found ? '' : installCommand('claude', mac) },
      { id: 'codex', name: 'Codex', mark: t('codex').found ? 'ok' : 'optional', detail: t('codex').found ? 'found · optional second agent' : 'not found · optional second agent; add it later', cmd: t('codex').found ? '' : installCommand('codex', mac) },
      { id: 'ticket', name: 'Ticket plugin', mark: t('ticket').found || (state && state.ticketPlugin) ? 'ok' : 'optional', detail: t('ticket').found || (state && state.ticketPlugin) ? 'found · keeps the ticket ledger and workspaces' : 'not found · install the ticket plugin to start from tickets' },
      { id: 'jira', name: 'Jira', mark: jira.connected ? 'ok' : 'optional', action: jira.connected ? '' : 'Connect Jira…',
        detail: jira.connected ? 'connected · ' + str(jira.site) : 'start from tickets: your site and an API token' },
    ];
    if (p.failed) rows.unshift({ id: 'probe', name: 'Login shell', mark: 'todo', detail: 'could not look: ' + p.failed });
    // done is the status that takes the fix's place once there is nothing to fix (w127b: the slot is
    // kept, off): Installed, Signed in, Connected; none for a row that never had a fix (the plugin)
    const DONE = { git: 'Installed', gh: 'Signed in', claude: 'Installed', codex: 'Installed', jira: 'Connected' };
    return rows.map(r => ({ cmd: '', action: '', ...r, need: REQUIRED.includes(r.id) || r.id === 'probe' ? 'required' : 'optional' }))
      .map(r => ({ ...r, done: !r.cmd && !r.action && r.mark === 'ok' ? DONE[r.id] || '' : '' }));
  }

  // connectHeadline is the Connect step's title and lead, true to what was found: it says "found"
  // only for what is there, and names what is missing, the required apart from the optional.
  function connectHeadline(state) {
    if (!state || !state.probe) return { title: 'Welcome. Let’s see what you already use.', lead: 'Looking for git, the GitHub CLI and your agents on this machine…', missing: [], optional: [] };
    const rows = connectRows(state);
    const missing = rows.filter(r => r.need === 'required' && r.mark !== 'ok').map(r => r.name);
    const optional = rows.filter(r => r.need === 'optional' && r.mark !== 'ok').map(r => r.name);
    const opt = optional.length ? ` Optional, not set up: ${optional.join(', ')}.` : '';
    const jiraNote = optional.includes('Jira') ? ' Without Jira you start from a description instead of a ticket.' : '';
    if (!missing.length) {
      return { title: 'Welcome. Let’s connect what you already use.', missing, optional,
        lead: (optional.length ? 'Workbench found everything it needs.' : 'Workbench found everything.') + opt + jiraNote };
    }
    const most = missing.length * 2 > REQUIRED.length;
    return { title: most ? 'A few things to connect' : `One thing to connect: ${missing[0]}`, missing, optional,
      lead: `Required, not found: ${missing.join(', ')}. You can look around without ${missing.length === 1 ? 'it' : 'them'}, but a workspace needs ${missing.length === 1 ? 'it' : 'them'} to run.` + opt };
  }

  // homePath shortens a path under the user's home folder to ~/…, so a narrow field shows its end.
  const homePath = path => str(path).replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');

  // midPath is a path in at most max characters: its start and its last folders kept, the middle
  // folders given up for one …, so both which tree and which folder still show.
  function midPath(path, max = 48) {
    const p = str(path);
    if (p.length <= max) return p;
    const parts = p.split('/');
    let tail = parts.pop(), head = parts.shift();
    for (let grew = true, back = true; parts.length && grew; back = !back) {
      grew = false;
      if (back && (head + '/…/' + parts[parts.length - 1] + '/' + tail).length <= max) { tail = parts.pop() + '/' + tail; grew = true; }
      else if (parts.length && (head + '/' + parts[0] + '/…/' + tail).length <= max) { head = head + '/' + parts.shift(); grew = true; }
      else if (parts.length && (head + '/…/' + parts[parts.length - 1] + '/' + tail).length <= max) { tail = parts.pop() + '/' + tail; grew = true; }
    }
    const out = parts.length ? head + '/…/' + tail : head + '/' + tail;
    return out.length <= max ? out : '…' + out.slice(out.length - max + 1);
  }

  // folderRows are the Connect step's folders, read-only with a plugin tag when the plugin owns them.
  function folderRows(state) {
    const c = (state && state.clones) || {}, s = (state && state.spaces) || {};
    const n = +c.repos || 0;
    return [
      { id: 'clones', name: 'Your clones', path: homePath(c.path), full: str(c.path), plugin: !!c.plugin, detail: `${n} repo${n === 1 ? '' : 's'} found; Workbench never changes these checkouts` },
      { id: 'spaces', name: 'Workspaces', path: homePath(s.path), full: str(s.path), plugin: !!s.plugin, detail: 'each workspace gets a folder here with a git worktree per repo it touches' },
    ];
  }

  // glossary is How it works' words; the shared dev env's only when the profile has one.
  function glossary(profile, passes) {
    const env = devEnvName(profile);
    const rows = [
      ['Workspace', 'one ticket, PR review or question: its folder (a git worktree per repo), its agent, its terminals and panes.'],
      ['Agent', 'Claude Code running in the workspace. It works until it needs you, then stops and asks.'],
      ['Pass', `the agent reviews and fixes its own work, automatically, up to ${+passes || DEFAULTS.passes} times before the hand-off.`],
      ['Round', 'one batch of comments sent to the agent: yours, or a reviewer\'s. It fixes them and reports back.'],
      ['QA run', 'one test session in the sandbox, checking the ticket\'s acceptance criteria (R-01, R-02…).'],
    ];
    rows.push(env ? [`Sandbox · ${env}`, `your private test environment per ticket · ${env} is the team's shared dev env, booked by queue.`]
      : ['Sandbox', 'your private test environment per ticket.']);
    return rows;
  }

  // reachText is "What reaches your team, and when", with the profile's Jira statuses.
  function reachText(profile) {
    const j = (profile && profile.jira) || {};
    const moves = [j.startStatus && `${j.startStatus} on Start`, j.reviewStatus && `${j.reviewStatus} on Ready for review`, j.mergedStatus && `${j.mergedStatus} on the last merge`].filter(Boolean);
    return 'Nothing leaves your machine on its own. Pushes, PRs, GitHub comments, tags and merges happen only on a button you press, and the button says what it does. '
      + (moves.length ? `Jira moves to ${moves.join(', ')}.` : 'Jira moves on Start, Ready for review and the last merge.');
  }

  // qaChoices are where QA may test: the ticket's own sandbox, and the shared dev env if any.
  function qaChoices(profile) {
    const env = devEnvName(profile);
    return [['sandbox', 'Own sandbox'], ...(env ? [[env, `Shared ${env}`]] : [])];
  }

  // skipLine is what a skip keeps, beside the button.
  const skipLine = picks => `${AGENT_NAMES[picks.agent] || 'Claude Code'} · Rail + Tree · JetBrains keys`;

  // summary is the Ready step's rows: id, mark, name and detail.
  function summary(picks, state, profile) {
    const env = devEnvName(profile);
    const qa = picks.qaEnv === 'sandbox' || !env ? 'QA in its own sandbox' : `QA on the shared ${picks.qaEnv}`;
    const jira = (state && state.jira) || {};
    const missing = connectHeadline(state).missing;
    return [
      ...(missing.length ? [{ id: 'missing', mark: 'todo', name: 'Still to connect', detail: `${missing.join(', ')} · required before a workspace can run; step 1 has the commands` }] : []),
      { id: 'agent', mark: 'ok', name: 'Agent', detail: `${AGENT_NAMES[picks.agent] || 'Claude Code'} · planning ${planName(picks.plan)} · ${qa} · permissions ${permissionName(picks.permission)} · ${picks.passes} passes` },
      { id: 'theme', mark: 'ok', name: 'Theme', detail: `${THEME_NAMES[picks.theme] || picks.theme} · ${picks.density === 'compact' ? 'Compact' : 'Comfortable'} · ${picks.textSize} · JetBrains keys` },
      { id: 'jira', mark: jira.connected ? 'ok' : 'optional', name: 'Jira', detail: jira.connected ? 'connected · ' + str(jira.site) : 'skipped · connect from Settings, or start without a ticket' },
    ];
  }

  // readyHeadline is the Ready step's title and lead; it says nothing is saved yet, as nothing is
  // until its button.
  function readyHeadline(state) {
    const n = connectHeadline(state).missing.length;
    return n ? { title: 'Ready', lead: `${n} required tool${n === 1 ? ' is' : 's are'} still missing, listed below. Save and look around meanwhile; Home opens empty.` }
      : { title: 'Ready', lead: 'These become your defaults when you save. Home opens empty; start your first workspace from there.' };
  }

  // PLACES are the four places to know.
  const PLACES = [
    { name: 'Home', text: 'every question for you, and every workspace by stage' },
    { name: 'Board', text: 'every ticket by lane: start, move, review, clean up' },
    { name: '⌘K · ⌘J', text: 'every command · switch workspace' },
    { name: '? bottom right', text: 'shortcuts, colours, where things live' },
  ];

  // stepState is a step's mark in the list: done (✓), cur or todo.
  const stepState = (i, cur) => (i === cur ? 'cur' : i < cur ? 'done' : 'todo');

  // finishBody is POST /api/setup/finish's body for the picks: the ticket defaults and the prefs
  // seed for a new browser.
  function finishBody(picks) {
    const p = { ...DEFAULTS, ...(picks || {}) };
    return {
      ticket_defaults: { agent: p.agent, plan: p.plan, qa_env: p.qaEnv, permission_mode: p.permission, max_passes: +p.passes },
      ui: { 'ui.density': p.density, 'ui.textSize': +p.textSize, 'notify.desktop': !!p.notify, theme: p.theme },
    };
  }

  // prefsOf are the browser prefs the picks set (CB.prefs keys).
  const prefsOf = picks => ({ 'ui.density': picks.density, 'ui.textSize': +picks.textSize, 'notify.desktop': !!picks.notify });

  // savedPicks are the look picks the browser keeps now (get: a CB.prefs.get, theme: the theme's
  // id), for Run setup again to start from what is saved rather than the defaults.
  function savedPicks(get, theme) {
    const out = {};
    if (theme) out.theme = theme;
    const density = get('ui.density'), size = +get('ui.textSize'), notify = get('notify.desktop');
    if (density === 'comfortable' || density === 'compact') out.density = density;
    if (Number.isFinite(size) && size > 0) out.textSize = size;
    if (typeof notify === 'boolean') out.notify = notify;
    return out;
  }

  // newAsks are the open asks of now not in before (ids), for desktop notifications.
  function newAsks(before, now) {
    const seen = new Set(before || []);
    return (now || []).filter(a => a && a.id && !seen.has(a.id));
  }

  // TEXT_SIZES are the text sizes first launch offers, as Settings does (themes' range).
  const TEXT_SIZES = [12, 13, 14, 15, 16, 17, 18];

  return { savedPicks, STEPS, DEFAULTS, TEXT_SIZES, INSTALL, installCommand, midPath, PLANS, PERMISSIONS, PASSES, STAGES, PLACES, THEME_NAMES, REQUIRED, picksOf, devEnvName, connectRows, connectHeadline, readyHeadline, homePath, folderRows, glossary, reachText, qaChoices,
    skipLine, summary, stepState, finishBody, prefsOf, newAsks, planName, permissionName };
})();

if (typeof module !== 'undefined') module.exports = setuputil;
