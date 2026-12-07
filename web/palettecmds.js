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
  const NAV_NAMES = { tabs: 'Tabs', tree: 'Tree', grid: 'Grid' }; // CB.ws.NAVS, as Settings names them
  const dashViews = () => (typeof dashutil !== 'undefined' ? dashutil.dashViews() : []);
  // offered reports whether a right panel tool offers itself where the panel is
  const offered = tab => !!(CB.rpTabs && CB.rpTabs[tab] && typeof CB.rpTabs[tab].offered === 'function' && CB.rpTabs[tab].offered());
  // beside is the workspace's own place: its editor, not the Dashboard over it
  const beside = ctx => !ctx.dashboard && ctx.place !== 'board';

  // ---- the Dashboard and its views

  register({
    id: 'dash.show', title: 'Dashboard', verb: 'Show', subtitle: 'Today, the Board, the Queue and the Reviews', section: 'Places', icon: 'home', keywords: ['home', 'sessions', 'tickets'],
    when: () => has(CB.ws, 'showDashboard'), here: ctx => ctx.dashboard, suggest: { editor: 90, terminal: 90, panel: 90, workspace: 90 },
    run: () => CB.ws.showDashboard(),
  });
  // The way to every workspace that Settings picked: the Grid, or the Tree's pane
  register({
    id: 'ws.grid', title: 'Workspace Grid', verb: 'Show', subtitle: 'Every workspace as a card: what it was asked and where it is at', section: 'Places', icon: 'view', keywords: ['workspaces', 'overview', 'cards', 'status', 'mission control'],
    when: () => has(CB.ws, 'nav') && CB.ws.nav() === 'grid' && has(CB.overview, 'show'),
    run: () => CB.overview.show(),
  });
  register({
    id: 'ws.tree', title: 'Workspace Tree', verb: 'Show', subtitle: 'The workspaces in their groups, in the side pane', section: 'Places', icon: 'folder', keywords: ['workspaces', 'groups', 'hierarchy', 'sidebar', 'pane'],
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
  for (const [scope, title, subtitle, keywords] of SCOPES) {
    register({
      id: 'ws.scope.' + scope, title, subtitle, section: 'Places', icon: scope === 'reviews' ? 'pr' : 'view', verb: 'Show', keywords: ['workspaces', 'tab', 'tree', 'grid', ...keywords],
      when: () => has(CB.ws, 'setScope') && has(CB.ws, 'nav') && (CB.ws.nav() === 'tree' ? has(CB.wsTree, 'toggle') : CB.ws.nav() === 'grid' && has(CB.overview, 'show')),
      here: () => CB.ws.scope() === scope && (CB.ws.nav() === 'tree' ? !CB.wsTree.folded() : !!CB.overview.view()),
      run: () => {
        CB.ws.setScope(scope);
        if (CB.ws.nav() === 'grid') CB.overview.show();
        else if (CB.wsTree.folded()) CB.wsTree.toggle();
      },
    });
  }
  const VIEWS = [
    ['today', 'Today', 'T', 'today', 'Dashboard: your day, who waits on you and your list', { board: 85, queue: 85 }],
    ['board', 'Board', 'B', 'board', 'Dashboard: the tickets and their sessions', { today: 85, queue: 85 }],
    ['queue', 'Queue', 'Q', 'queue', 'Dashboard: the dev env\'s lock and who waits for it', { today: 86, board: 86 }],
  ];
  for (const [view, title, keys, icon, subtitle, suggest] of VIEWS) {
    register({
      id: 'view.' + view, title, subtitle, section: 'Places', icon, keys, keywords: ['dashboard'], suggest, verb: 'Show',
      when: () => has(CB.dash, 'setView') && dashViews().includes(view),
      here: ctx => ctx.dashboard && ctx.view === view,
      run: () => {
        if (has(CB.ws, 'showDashboard')) CB.ws.showDashboard();
        CB.dash.setView(view);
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
  // Add Slack PRs… while the profile has it
  register({
    id: 'reviewboard.refresh', title: 'Refresh the Review Board', subtitle: 'Fetch the pull requests to review from GitHub again', icon: 'refresh', keywords: ['pull requests', 'github', 'review', 'reviews'],
    when: () => has(CB.reviewBoard, 'refresh') && has(CB.dash, 'setBoardMode') && !!(typeof wbprofile !== 'undefined' && wbprofile.feature('github')),
    origins: ['board'],
    run: () => {
      if (has(CB.ws, 'showDashboard')) CB.ws.showDashboard();
      CB.dash.setBoardMode('review');
      CB.reviewBoard.refresh();
    },
  });
  register({
    id: 'reviewboard.add', title: 'Add PRs to the Review Board…', subtitle: 'Start a card from a message announcing PRs, as the PR announcement (pr_announce) copies one, and its review', icon: 'pr', keywords: ['pull requests', 'github', 'review', 'slack', 'paste'],
    when: () => has(CB.reviewBoard, 'addPRs') && has(CB.dash, 'setBoardMode') && !!(typeof wbprofile !== 'undefined' && wbprofile.feature('github')),
    origins: ['board'],
    run: () => CB.reviewBoard.addPRs(),
  });
  register({
    id: 'reviewboard.addslack', title: 'Add Slack PRs to the Review Board…', subtitle: 'Start a card from a Slack message announcing PRs, by its link, and its review; the message gets a reaction', icon: 'pr',
    keywords: ['pull requests', 'github', 'review', 'slack', 'link', 'message'],
    when: () => has(CB.reviewBoard, 'addFromSlack') && has(CB.reviewBoard, 'slackOn') && CB.reviewBoard.slackOn() && has(CB.dash, 'setBoardMode'),
    origins: ['board'],
    run: () => CB.reviewBoard.addFromSlack(),
  });
  register({
    id: 'reviewboard.cleanup', title: 'Clean Up Review Workspaces…', subtitle: 'Every review or PR space whose PRs you all approved or that merged: what goes, shown first',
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
    id: 'changes.comments', title: () => (commentsOn() ? 'Show Every Changed File' : 'Show Only Files with Comments'),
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
    const pane = document.querySelector(`#rpanel .rp-body[data-rp-pane="${tab}"]`);
    if (pane && !pane.contains(document.activeElement)) pane.focus({ preventScroll: true });
  }
  register({
    id: 'tool.terminal', title: 'Terminal', verb: 'Show', subtitle: 'The workspace\'s sessions', section: 'Places', icon: 'terminal', keys: 'Alt+F12', keywords: ['shell', 'claude', 'session', 'tmux'],
    when: () => has(CB.term, 'open'), origins: ['terminal'], suggest: { editor: 86 },
    run: () => CB.term.open(),
  });
  const TOOLS = [
    ['ticket', 'Ticket', 'Alt+2', 'ticket', ctx => `${ctx.ticket}: its details beside the code`, ctx => !!ctx.ticket, ['ticket', 'details', 'jira']],
    ['plan', 'Plan', 'Alt+3', 'plan', () => 'The ticket\'s plan', () => offered('plan'), ['brief', 'doc']],
    ['artifacts', 'Artifacts', 'Alt+4', 'image', () => 'The ticket\'s QA captures and report', () => offered('artifacts'), ['qa', 'screenshots', 'captures', 'report']],
    ['rounds', 'Rounds', 'Alt+6', 'changes', () => 'The review\'s rounds, their comments and what changed after each', () => offered('rounds'), ['review', 'round', 'history', 'feedback', 'comments']],
    ['prs', 'PRs', '', 'pr', () => 'The workspace\'s pull requests and their reviewers\' comments', () => offered('prs'), ['pull requests', 'github', 'feedback']],
    ['stacks', 'Stacks', 'Alt+5', 'stack', () => 'The groups of the ticket\'s stack and where each is at', () => offered('stacks'), ['stack', 'groups', 'chain', 'split']],
    ['env', 'Env', 'Alt+7', 'env', () => 'The environments the workspace\'s work runs on: sandboxes, dev envs', () => offered('env'), ['environment', 'sandbox', 'dev env', 'deploy', 'lock', 'staging']],
    ['walkthrough', 'Walkthrough', '', 'walk', () => 'The workspace\'s changes, step by step', () => true, ['tour', 'steps']],
  ];
  for (const [tab, title, keys, icon, subtitle, offers, keywords] of TOOLS) {
    register({
      id: 'tool.' + tab, title, subtitle, section: 'Places', icon, keys, keywords, verb: 'Show',
      when: ctx => has(CB.rp, 'show') && beside(ctx) && offers(ctx),
      here: ctx => ctx.origin === 'panel' && has(CB.rp, 'active') && CB.rp.active() === tab,
      run: () => showTool(tab),
    });
  }
  // Split Off Stack… splits the stack's group shown into a workspace and ticket of its own (stacks.js's
  // dialog, which asks where it goes)
  register({
    id: 'stack.split', title: 'Split Off Stack…', subtitle: () => `Move ${CB.stacks.group()}'s worktrees into a workspace and ticket of their own`, icon: 'stack', effect: 'dialog', keywords: ['stack', 'group', 'split', 'ticket'],
    when: ctx => has(CB.stacks, 'split') && beside(ctx) && CB.stacks.offered() && !!CB.stacks.group(),
    run: () => CB.stacks.split(),
  });
  // Break Up Changes… splits the workspace's changes into pieces, each a group of its stack, branched
  // off main or off one another (breakup.js's dialog)
  register({
    id: 'stack.breakup', title: 'Break Up Changes…', subtitle: 'Split the workspace\'s changes into pieces: separate branches off main, or stacked PRs', icon: 'stack', effect: 'dialog',
    keywords: ['stack', 'split', 'pieces', 'branches', 'stacked', 'pr', 'divide', 'chunks'],
    when: ctx => has(CB.breakup, 'open') && beside(ctx) && CB.breakup.offered(),
    run: () => CB.breakup.open(),
  });
  register({
    id: 'tool.agent', title: 'Agent', verb: 'Show', subtitle: ctx => (ctx.dashboard ? 'Ask about the board' : 'Ask about this workspace'), section: 'Places', icon: 'agent', keywords: ['chat', 'claude', 'codex', 'ask'],
    when: () => has(CB.agent, 'open'), here: ctx => ctx.origin === 'panel' && has(CB.rp, 'active') && CB.rp.active() === 'agent',
    run: () => CB.agent.open(),
  });
  register({
    id: 'panel.maximize', title: () => (CB.rp.maximized() ? 'Restore the Right Panel' : 'Maximize the Right Panel'), subtitle: 'As a double click on its header', icon: 'panel', keywords: ['zoom', 'full', 'tool window'],
    when: () => has(CB.rp, 'visible') && CB.rp.visible(),
    run: () => CB.rp.maximize(!CB.rp.maximized()),
  });
  register({
    id: 'panel.hide', title: 'Hide the Right Panel', icon: 'panel', keywords: ['close', 'tool window'],
    when: () => has(CB.rp, 'visible') && CB.rp.visible(),
    run: () => { CB.rp.hide(); if (typeof focusMain === 'function') focusMain(); },
  });

  // ---- Settings, the workspace navigation, the theme and the keyboard shortcuts

  register({
    id: 'settings', title: 'Settings…', subtitle: 'How to navigate the workspaces, and the theme', icon: 'settings', effect: 'dialog', keywords: ['preferences', 'options', 'tabs', 'tree', 'grid', 'theme'],
    when: () => has(CB.settings, 'open'),
    run: () => CB.settings.open(),
  });
  register({
    id: 'ws.nav', title: 'Workspace Navigation', subtitle: () => ((has(CB.ws, 'nav') && NAV_NAMES[CB.ws.nav()]) || ''), icon: 'view', keywords: ['tabs', 'tree', 'grid', 'workspaces', 'sidebar', 'layout'],
    when: () => has(CB.ws, 'setNav'),
    choices: () => Object.keys(NAV_NAMES).map(id => ({ id: 'ws.nav:' + id, kind: 'action', title: NAV_NAMES[id], checked: CB.ws.nav() === id, run: () => CB.ws.setNav(id) })),
  });
  register({
    id: 'theme', title: 'Theme', subtitle: () => (typeof themes !== 'undefined' ? themes.name(CB.theme.current()) : ''), icon: 'theme', keywords: ['colour', 'color', 'dark'],
    when: () => !!(CB.theme && typeof themes !== 'undefined'),
    choices: () => themes.LIST.map(t => ({ id: 'theme:' + t.id, kind: 'action', title: t.name, checked: t.id === CB.theme.current(), run: () => CB.theme.set(t.id) })),
  });
  register({
    id: 'help.shortcuts', title: 'Keyboard Shortcuts', subtitle: 'Every key, in one list', icon: 'keyboard', keywords: ['keys', 'help', 'keymap', 'bindings'],
    when: () => typeof openHelp === 'function', suggest: { editor: 99, terminal: 99, board: 99, today: 99, queue: 99, panel: 99, workspace: 99 },
    run: () => openHelp(),
  });
})();
