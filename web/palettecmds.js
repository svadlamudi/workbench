'use strict';
// palettecmds.js: the palette's built-in commands (CB.palette.register; palette.js documents the
// API): the Dashboard, its views and the Board's modes, the workspace's sidebar views, the right
// panel's tools and the panel itself, the theme and the keyboard shortcuts. Each calls what its tab,
// button or key calls.
// The editor's actions and files, the places (workspaces, terminals, chats), the Board's tickets and
// Jira, and the agent's asks register beside these through the same API: a command with
// register(command), the things to find with provide(provider), each in its section.

(() => {
  const CB = window.CB;
  if (!CB || !CB.palette) { console.error('palettecmds.js: load it after palette.js'); return; }
  const { register } = CB.palette;
  const has = (o, k) => !!(o && typeof o[k] === 'function');
  // navChoices are the ways to navigate the workspaces, named as Settings names them (settingsutil),
  // those the workspaces support.
  const navChoices = () => (typeof settingsutil !== 'undefined' ? settingsutil.NAV_CHOICES : []).filter(c => !Array.isArray(CB.ws && CB.ws.NAVS) || CB.ws.NAVS.includes(c.id));
  const navName = id => (navChoices().find(c => c.id === id) || {}).name || '';
  const dashViews = () => (typeof dashutil !== 'undefined' ? dashutil.dashViews() : []);
  // offered reports whether a right panel tool offers itself where the panel is
  const offered = tab => !!(CB.rpTabs && CB.rpTabs[tab] && typeof CB.rpTabs[tab].offered === 'function' && CB.rpTabs[tab].offered());
  // beside is the workspace's own place: its editor, not the Dashboard over it
  const beside = ctx => !ctx.dashboard && ctx.place !== 'board';

  // ---- the sessions a restart ended (restart.js): their dialog again, while any can still resume

  register({
    id: 'restart.resume', title: 'Resume stopped sessions', verb: 'Open', section: 'Commands', icon: 'refresh',
    subtitle: () => {
      const n = CB.restart ? CB.restart.left() : 0, r = CB.restart && CB.restart.record();
      return `The ${n === 1 ? 'agent session' : `${n} agent sessions`} the restart at ${r && typeof restartutil !== 'undefined' ? restartutil.clock(r.at) : ''} ended`;
    },
    keywords: ['resume', 'restart', 'reboot', 'stopped', 'sessions', 'carry on'],
    when: () => !!CB.restart && CB.restart.left() > 0, run: () => CB.restart.open(),
  });

  // ---- the Dashboard and its views

  register({
    id: 'dash.show', title: 'Home', verb: 'Show', subtitle: 'What needs you, the fleet by stage, the merge ladder and today\'s list', section: 'Places', icon: 'home', keys: 'T',
    keywords: ['home', 'today', 'tasks', 'needs you', 'asks', 'questions', 'decisions', 'fleet', 'dashboard', 'sessions', 'tickets'],
    when: () => has(CB.ws, 'showDashboard'), here: ctx => ctx.dashboard, suggest: { editor: 90, terminal: 90, panel: 90, workspace: 90 },
    run: () => (has(CB.ws, 'showHome') ? CB.ws.showHome() : CB.ws.showDashboard()),
  });
  // The way to every workspace that Settings picked: the Grid, or the Tree's pane
  register({
    id: 'ws.grid', title: 'Workspace map', verb: 'Show', subtitle: 'Every workspace as a card: what it was asked and where it is at', section: 'Places', icon: 'view', keywords: ['workspaces', 'overview', 'cards', 'status', 'grid', 'mission control'],
    when: () => has(CB.ws, 'nav') && CB.ws.nav() === 'grid' && has(CB.overview, 'show'),
    run: () => CB.overview.show(),
  });
  register({
    id: 'ws.tree', title: 'Workspace tree', verb: 'Show', subtitle: 'The workspaces in their groups, in the side pane', section: 'Places', icon: 'folder', keywords: ['workspaces', 'groups', 'hierarchy', 'sidebar', 'pane'],
    when: () => has(CB.ws, 'nav') && CB.ws.nav() === 'tree' && has(CB.wsTree, 'toggle'),
    here: () => has(CB.wsTree, 'folded') && !CB.wsTree.folded(),
    run: () => { if (CB.wsTree.folded()) CB.wsTree.toggle(); },
  });
  // The Tree's and the Grid's tabs (CB.ws.scope): each shows the way to the workspaces with its tab
  // picked, the Tree unfolded or the Grid over the window.
  const SCOPES = [
    ['work', 'Workspaces: Work', 'Every workspace but the review spaces, in the Tree or the Grid', ['work', 'tickets', 'implementation']],
    ['reviews', 'Workspaces: Reviews', 'The review spaces, by their PRs\' author, in the Tree or the Grid', ['reviews', 'review spaces', 'authors', 'pull requests']],
    ['all', 'Workspaces: All', 'The work, then the review spaces by author, in the Tree or the Grid', ['all', 'everything', 'combined']],
  ];
  const SCOPE_SAID = { work: 'Showing your work, not the review spaces', reviews: 'Showing review spaces only', all: 'Showing every workspace' };
  for (const [scope, title, subtitle, keywords] of SCOPES) {
    register({
      id: 'ws.scope.' + scope, title, subtitle, section: 'Places', icon: scope === 'reviews' ? 'pr' : 'view', verb: 'Show', keywords: ['workspaces', 'tab', 'tree', 'grid', ...keywords],
      when: () => has(CB.ws, 'setScope') && has(CB.ws, 'nav') && (CB.ws.nav() === 'tree' ? has(CB.wsTree, 'toggle') : CB.ws.nav() === 'grid' && has(CB.overview, 'show')),
      here: () => CB.ws.scope() === scope && (CB.ws.nav() === 'tree' ? !CB.wsTree.folded() : !!CB.overview.view()),
      run: () => {
        const was = CB.ws.scope();
        CB.ws.setScope(scope);
        if (CB.ws.nav() === 'grid') CB.overview.show();
        else if (CB.wsTree.folded()) CB.wsTree.toggle();
        if (was !== scope) CB.notify.undo({ text: SCOPE_SAID[scope], undo: () => CB.ws.setScope(was) });
      },
    });
  }

  // the Board's modes, as the switch leading its header picks them: Implementation, the tickets by
  // status, and Review, the pull requests you review in lanes, which needs GitHub (R)
  const MODES = [
    ['implementation', 'Board: Implementation', 'board', 'Dashboard: the tickets and their sessions by status', ''],
    ['review', 'Board: Review', 'pr', 'Dashboard: the pull requests to review, in lanes by where your review stands', 'R'],
  ];
  for (const [mode, title, icon, subtitle, keys] of MODES) {
    register({
      id: 'board.mode.' + mode, title, subtitle, section: 'Places', icon, ...(keys ? { keys } : {}), keywords: ['dashboard', 'board', 'mode', 'review', 'reviews', 'pull requests'], verb: 'Show',
      when: () => has(CB.dash, 'setBoardMode') && dashViews().includes('board') && !!(typeof wbprofile !== 'undefined' && wbprofile.feature('github')),
      here: ctx => ctx.dashboard && ctx.view === 'board' && has(CB.dash, 'boardMode') && CB.dash.boardMode() === mode,
      suggest: mode === 'review' ? { today: 87, board: 84, queue: 87 } : { board: 84 },
      run: () => {
        if (has(CB.ws, 'showDashboard')) CB.ws.showDashboard();
        CB.dash.setBoardMode(mode);
      },
    });
  }

  // the review board's own: fetch the pull requests from GitHub again, as its Refresh does, Add PRs…, and
  // Add Slack PRs… while the profile has it. None goes to the board: each acts or opens its dialog over
  // whatever shows, and away from the board its toast offers Show on Board
  register({
    id: 'reviewboard.refresh', title: 'Refresh the Review board', subtitle: 'Fetch the pull requests to review from GitHub again', icon: 'refresh', keywords: ['pull requests', 'github', 'review', 'reviews'],
    when: () => has(CB.reviewBoard, 'refresh') && has(CB.dash, 'setBoardMode') && !!(typeof wbprofile !== 'undefined' && wbprofile.feature('github')),
    origins: ['board'],
    run: () => CB.reviewBoard.refresh({ say: true }),
  });
  register({
    id: 'reviewboard.add', title: 'Add PRs to the Review board…', subtitle: 'Start a card from a message announcing PRs, as the PR announcement (pr_announce) copies one, and its review', icon: 'pr', keywords: ['pull requests', 'github', 'review', 'slack', 'paste'],
    when: () => has(CB.reviewBoard, 'addPRs') && has(CB.dash, 'setBoardMode') && !!(typeof wbprofile !== 'undefined' && wbprofile.feature('github')),
    origins: ['board'],
    run: () => CB.reviewBoard.addPRs(),
  });
  register({
    id: 'reviewboard.addslack', title: 'Add Slack PRs to the Review board…', subtitle: 'Start a card from a Slack message announcing PRs, by its link, and its review; the message gets a reaction', icon: 'pr',
    keywords: ['pull requests', 'github', 'review', 'slack', 'link', 'message'],
    when: () => has(CB.reviewBoard, 'addFromSlack') && has(CB.reviewBoard, 'slackOn') && CB.reviewBoard.slackOn() && has(CB.dash, 'setBoardMode'),
    origins: ['board'],
    run: () => CB.reviewBoard.addFromSlack(),
  });
  register({
    id: 'reviewboard.cleanup', title: 'Clean up review workspaces…', subtitle: 'Every review or PR space whose PRs you all approved or that merged: what goes, shown first',
    icon: 'board', keywords: ['clean', 'remove', 'worktrees', 'approved', 'merged', 'broom', 'review', 'spaces'], effect: 'dialog',
    when: () => has(CB.reviewBoard, 'cleanup') && has(CB.dash, 'setBoardMode') && !!(typeof wbprofile !== 'undefined' && wbprofile.feature('github')),
    origins: ['board'],
    run: () => CB.reviewBoard.cleanup(),
  });

  // ---- the workspace's sidebar views (the tool strip)

  register({
    id: 'view.project', title: 'Project', verb: 'Show', subtitle: 'Sidebar: the file tree', section: 'Places', icon: 'folder', keys: 'Alt+1', keywords: ['tree', 'files', 'sidebar'],
    when: ctx => has(CB.views, 'show') && beside(ctx), origins: ['editor'],
    run: () => CB.views.show('project', { focus: true }),
  });
  register({
    id: 'view.changes', title: 'Changes', verb: 'Show', subtitle: 'Sidebar: the changed files by repo, and the review', section: 'Places', icon: 'changes', keys: 'Alt+0', keywords: ['diff', 'review', 'sidebar'],
    when: ctx => has(CB.views, 'show') && beside(ctx), origins: ['editor'], suggest: { editor: 88 },
    run: () => CB.views.show('changes', { focus: true }),
  });
  // the Changes view's Comments chip: the changed files with comments alone, or every file again
  const commentsOn = () => has(CB.commentsFilter, 'on') && CB.commentsFilter.on();
  register({
    id: 'changes.comments', title: () => (commentsOn() ? 'Show every changed file' : 'Show only files with comments'),
    subtitle: () => (commentsOn() ? 'Changes view: the Comments chip off' : 'Changes view: the files with open comments, each opening at its first'),
    icon: 'changes', keywords: ['comments', 'filter', 'chip', 'review', 'diff', 'threads', 'all files'],
    when: ctx => has(CB.commentsFilter, 'toggle') && beside(ctx) && CB.commentsFilter.offered(), origins: ['editor'],
    run: () => CB.commentsFilter.toggle(),
  });

  // ---- the right panel's tools

  // showTool shows a tool of the right panel and gives it the keyboard, as its strip button and its
  // key do.
  function showTool(tab) {
    CB.rp.show(tab, 'api');
    const pane = document.querySelector(`#rpanel .rp-body[data-rp-pane="${tab}"], #bpanel .rp-body[data-rp-pane="${tab}"]`);
    if (pane && !pane.contains(document.activeElement)) pane.focus({ preventScroll: true });
  }
  // paneTitle is a pane's name as its head says it ('QA', 'Terminals'), else the tool's own.
  const paneTitle = (id, own) => ((CB.panes && CB.panes.get(id)) || {}).title || own;
  register({
    id: 'tool.terminal', title: () => paneTitle('terminal', 'Terminals'), verb: 'Show', subtitle: 'The workspace\'s sessions', section: 'Places', icon: 'terminal', keys: 'Alt+F12', keywords: ['shell', 'claude', 'session', 'tmux'],
    when: () => has(CB.term, 'open'), origins: ['terminal'], suggest: { editor: 86 },
    run: () => CB.term.open(),
  });
  const TOOLS = [
    ['ticket', 'Ticket', 'Alt+2', 'ticket', ctx => `${ctx.ticket}: its details beside the code`, ctx => !!ctx.ticket, ['ticket', 'details', 'jira']],
    ['plan', 'Plan', 'Alt+3', 'plan', () => 'The ticket\'s plan', () => offered('plan'), ['brief', 'doc']],
    ['artifacts', 'Artifacts', 'Alt+4', 'image', () => 'The ticket\'s QA captures and report', () => offered('artifacts'), ['qa', 'screenshots', 'captures', 'report', 'evidence', 'run']],
    ['rounds', 'Rounds', 'Alt+6', 'changes', () => 'The review\'s rounds, their comments and what changed after each', () => offered('rounds'), ['review', 'round', 'history', 'feedback', 'comments']],
    ['prs', 'PRs', '', 'pr', () => 'The workspace\'s pull requests and their reviewers\' comments', () => offered('prs'), ['pull requests', 'github', 'feedback']],
    ['stacks', 'Stacks', 'Alt+5', 'stack', () => 'The groups of the ticket\'s stack and where each is at', () => offered('stacks'), ['stack', 'groups', 'chain', 'split']],
    ['env', 'Env', 'Alt+7', 'env', () => 'The environments the workspace\'s work runs on: sandboxes, dev envs', () => offered('env'), ['environment', 'sandbox', 'dev env', 'deploy', 'lock', 'staging']],
    ['walkthrough', 'Walkthrough', '', 'walk', () => 'The workspace\'s changes, step by step', () => true, ['tour', 'steps']],
  ];
  for (const [tab, title, keys, icon, subtitle, offers, keywords] of TOOLS) {
    // Stacks is listed wherever a stack could be made (Break Up Changes takes the workspace), greyed
    // with the way to one until the workspace has a stack
    const noStack = () => tab === 'stacks' && !offered('stacks') && has(CB.breakup, 'offered') && CB.breakup.offered();
    register({
      id: 'tool.' + tab, title: () => paneTitle(tab, title), subtitle, section: 'Places', icon, keys, keywords, verb: 'Show',
      when: ctx => has(CB.rp, 'show') && beside(ctx) && (offers(ctx) || noStack()),
      off: () => (noStack() ? 'No stack yet: Break Up Changes… makes one' : ''),
      here: ctx => ctx.origin === 'panel' && has(CB.rp, 'active') && CB.rp.active() === tab,
      run: () => showTool(tab),
    });
  }
  // Split off stack… splits the stack's group shown into a workspace and ticket of its own (stacks.js's
  // dialog, which asks where it goes)
  register({
    id: 'stack.split', title: 'Split off stack…', subtitle: () => `Move ${CB.stacks.group()} into a workspace and ticket of its own`, icon: 'stack', effect: 'dialog', keywords: ['stack', 'group', 'split', 'ticket'],
    when: ctx => has(CB.stacks, 'split') && beside(ctx) && CB.stacks.offered() && !!CB.stacks.group(),
    run: () => CB.stacks.split(),
  });
  // Break Up Changes… splits the workspace's changes into groups of its stack, branched off main or
  // off one another (breakup.js's dialog). Beside any workspace it is listed; where it does not apply
  // (a stack's group, a folder outside the spaces) it is greyed with the reason, never hidden.
  register({
    id: 'stack.breakup', title: 'Break up changes…', subtitle: 'Split the workspace\'s changes into groups: separate branches off main, or stacked PRs', icon: 'stack', effect: 'dialog',
    keywords: ['stack', 'stacks', 'break', 'split', 'groups', 'pieces', 'branches', 'stacked', 'pr', 'divide', 'chunks'],
    when: ctx => has(CB.breakup, 'open') && beside(ctx),
    off: () => (has(CB.breakup, 'whyNot') ? CB.breakup.whyNot() : CB.breakup.offered() ? '' : 'Not in this workspace'),
    run: () => CB.breakup.open(),
  });
  register({
    id: 'tool.agent', title: () => paneTitle('agent', 'Agent'), verb: 'Show', subtitle: ctx => (ctx.dashboard ? 'Ask about the board' : 'Ask about this workspace'), section: 'Places', icon: 'agent', keywords: ['chat', 'claude', 'codex', 'ask'],
    when: () => has(CB.agent, 'open'), here: ctx => ctx.origin === 'panel' && has(CB.rp, 'active') && CB.rp.active() === 'agent',
    run: () => CB.agent.open(),
  });
  // ---- the pane slots: maximize, minimize, and each pane by name

  const SLOT_ORDER = ['right', 'bottom', 'left'];
  // paneSlot is the slot the pane commands act on: a maximized one, else the first shown.
  const paneSlot = () => SLOT_ORDER.find(s => CB.panes.maximized(s)) || SLOT_ORDER.find(s => CB.panes.visible(s)) || '';
  const paneName = slot => { const p = CB.panes.get(CB.panes.active(slot)); return p ? p.title : ''; };
  const slotMaxed = () => (CB.panes ? !!paneSlot() && CB.panes.maximized(paneSlot()) : CB.rp.maximized());
  register({
    id: 'panel.maximize', title: () => (slotMaxed() ? 'Restore pane' : 'Maximize pane'),
    subtitle: () => `${CB.panes && paneSlot() ? paneName(paneSlot()) + ': ' : ''}as ⤢ or a double click on its header`, icon: 'panel', keywords: ['zoom', 'full', 'tool window', 'expand', 'stage'],
    when: () => (CB.panes ? !!paneSlot() : has(CB.rp, 'visible') && CB.rp.visible()),
    run: () => (CB.panes ? CB.panes.maximize(paneSlot(), !CB.panes.maximized(paneSlot())) : CB.rp.maximize(!CB.rp.maximized())),
  });
  register({
    id: 'panel.hide', title: 'Minimize pane', subtitle: () => (CB.panes && paneSlot() ? `${paneName(paneSlot())}: fold it to its strip icon` : 'Fold it to its strip icon'), icon: 'panel', keywords: ['close', 'hide', 'tool window', 'fold'],
    when: () => (CB.panes ? !!paneSlot() : has(CB.rp, 'visible') && CB.rp.visible()),
    run: () => { if (CB.panes) CB.panes.minimize(paneSlot()); else CB.rp.hide(); if (typeof focusMain === 'function') focusMain(); },
  });

  // slotNow is the slot a pane is docked in now (CB.dock), else its own.
  const slotNow = id => {
    const spec = (CB.panes && CB.panes.get(id)) || {};
    return CB.dock && CB.rp && typeof CB.dock.slotOf === 'function' && CB.rp.slots ? CB.dock.slotOf(id, CB.rp.place(), CB.rp.slots.key()) || spec.slot : spec.slot;
  };
  // paneOffered reports whether a pane offers itself where it would show.
  const paneOffered = (spec, ctx) => {
    if (spec.slot === 'bottom') return true;
    if (!beside(ctx)) return false;
    return spec.slot === 'left' || !(CB.rpTabs && CB.rpTabs[spec.id] && typeof CB.rpTabs[spec.id].offered === 'function') || offered(spec.id);
  };
  // OWN_PANES are the panes a command above already shows (view.*, tool.*): one command a pane.
  const OWN_PANES = new Set(['project', 'changes', 'terminal', 'agent', ...TOOLS.map(t => t[0])]);
  // PANE_WORDS find a pane's row by what it holds (D-29: the words of a twin row it replaced)
  const PANE_WORDS = { comments: ['drafts', 'draft', 'review', 'round', 'triage'] };
  const paneCmds = new Set();
  function registerPanes() {
    if (!CB.panes) return;
    for (const id of CB.panes.list()) {
      if (paneCmds.has(id) || OWN_PANES.has(id)) continue;
      paneCmds.add(id);
      register({
        id: 'pane.' + id, title: () => (CB.panes.get(id) || {}).title || id, verb: 'Show', section: 'Places', icon: 'panel', keys: (CB.panes.get(id) || {}).shortcut || '',
        subtitle: () => ({ left: 'In the left slot', right: 'In the right slot', bottom: 'In the bottom slot' }[slotNow(id)] || ''),
        keywords: ['pane', 'tool window', id, ...(PANE_WORDS[id] || [])],
        when: ctx => !!CB.panes.get(id) && paneOffered(CB.panes.get(id), ctx),
        here: () => CB.panes.active((CB.panes.get(id) || {}).slot) === id,
        run: () => CB.panes.show(id, 'api'),
      });
    }
  }

  // ---- the top tabs: each tab as a place, once

  const tabCmds = new Set();
  function registerTabs() {
    const T = CB.shell && CB.shell.tabs;
    if (!T) return;
    for (const t of T.list()) {
      if (t.hidden || tabCmds.has(t.id)) continue;
      if (t.id === 'home') continue; // Home is listed once, as dash.show
      tabCmds.add(t.id);
      const label = () => ((T.list().find(x => x.id === t.id) || {}).label || t.id);
      register({
        id: 'place.tab.' + t.id, title: label, verb: 'Show', section: 'Places', icon: 'home', keywords: ['tab', 'go to', 'view', 'top', t.id],
        here: () => T.current() === t.id, run: () => T.show(t.id, 'palette'),
      });
    }
  }
  registerPanes();
  registerTabs();
  CB.on('ready', () => { registerPanes(); registerTabs(); });

  register({
    id: 'help.overlay', title: 'Help', subtitle: 'Shortcuts, colours and where things live (the ? in the status bar)', icon: 'keyboard',
    keywords: ['help', 'colours', 'shortcuts', 'guide', '?', 'keyboard shortcuts', 'keys', 'keymap', 'bindings', 'keyboard'],
    when: () => !!(CB.helpOverlay && CB.helpOverlay.open), suggest: { editor: 99, terminal: 99, board: 99, today: 99, queue: 99, panel: 99, workspace: 99 },
    run: () => CB.helpOverlay.open(),
  });

  // ---- Settings, the workspace navigation, the theme and the keyboard shortcuts

  register({
    id: 'settings', title: 'Settings…', subtitle: 'How to navigate the workspaces, and the theme', icon: 'settings', effect: 'dialog', keywords: ['preferences', 'options', 'tabs', 'tree', 'grid', 'theme'], keys: 'Mod+,',
    when: () => has(CB.settings, 'open'),
    run: () => CB.settings.open(),
  });
  register({
    id: 'ws.nav', title: 'Workspace navigation', subtitle: () => (has(CB.ws, 'nav') ? navName(CB.ws.nav()) : ''), icon: 'view', keywords: ['tabs', 'tree', 'grid', 'map', 'one tree', 'workspaces', 'sidebar', 'layout'],
    when: () => has(CB.ws, 'setNav'),
    choices: () => navChoices().map(c => ({ id: 'ws.nav:' + c.id, kind: 'action', title: c.name, subtitle: c.text, checked: CB.ws.nav() === c.id, run: () => CB.ws.setNav(c.id) })),
  });
  register({
    id: 'theme', title: 'Theme', subtitle: () => (typeof themes !== 'undefined' ? themes.name(CB.theme.current()) : ''), icon: 'theme', keywords: ['colour', 'color', 'dark'],
    when: () => !!(CB.theme && typeof themes !== 'undefined'),
    choices: () => themes.LIST.map(t => ({ id: 'theme:' + t.id, kind: 'action', title: t.name, checked: t.id === CB.theme.current(), run: () => CB.theme.set(t.id) })),
  });
})();
