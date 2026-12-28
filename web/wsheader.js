'use strict';
// wsheader.js (CREW): the workspace header (#wshead) and the agent controls (D33, System 1). One 32px
// line: the key, the title, the lane as segments with the current step's word; at the right end the
// ask bar (the state chip, chiputil.js: always there, as wide as its text needs, its segment the
// screen's one orange button), a hairline, then Pause while the agent works and Message agent as
// quiet icons (menu 'agent') and ⋯ (menu 'workspace'). A no-ticket workspace shows its title alone.
// No avatar and no persona: the rail's tab says which workspace this is. The git tools left the
// header with their ids: the branch sits in the status bar (#sbGit); the compare base is the Changes
// head's menu and Pull its count (changes.js), the change filter and navigation in the Changes pane
// (#cvNav), Clean up… in ⋯. The 'crew' inventory
// enricher adds the step notes, Next and the status from the session's activity
// (GET /api/sessions/activity), and CB.crew holds Pause / Stop, the chip and what the agent writes.
// The chip's action is the workspace's step (item.step, steputil.js): the header never derives its own.
(() => {
  const CB = window.CB;
  const C = () => crewutil; // crewutil.js loads after this file (index.html's slice order)
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const head = document.getElementById('wshead');
  const line1 = document.getElementById('wsheadLine1');
  const line2 = document.getElementById('wsheadLine2');
  if (!head || !line1 || !line2) return;
  const POLL = 4000;

  const activity = new Map(); // by workspace path: the last GET /api/sessions/activity answer
  const sessActs = new Map(); // by workspace path: {at, by: {[session key]: activity}}, every agent session's (D40)
  const SESS_FRESH = 30000;
  const holds = new Map(); // by ticket key: 'pausing' until the turn ends, then 'paused'
  const askAt = new Map(); // by workspace path: which of its asks the chip shows, 0 the first
  let primary = null, chip = null, last1 = '', timer = 0, polledPath = '';
  let drawn = null, stepped = 0; // the chip as last drawn {path, state, tone, at}, and the stepper's last move (-1 back, 1 next)

  const isReview = it => it.kind === 'review' || it.kind === 'review-request';
  const isClaude = s => s.agent === 'claude' || (!s.agent && !!s.tmux && s.tmux.kind === 'claude');
  const dashData = () => (CB.ws && CB.ws.dashData ? CB.ws.dashData() : null);

  // sessionOf is the workspace's agent session: its ticket's own claude first, live before dead.
  function sessionOf(item, data = dashData()) {
    if (!item || !data || typeof wbutil === 'undefined') return null;
    const mine = wbutil.sessionsOf(data, { path: item.path, key: isReview(item) ? '' : item.key }).filter(isClaude);
    const own = s => !!s.tmux && s.tmux.ticket === item.key && s.tmux.role === 'ticket';
    const dead = s => !!(s.tmux && s.tmux.dead) || s.state === 'exited';
    mine.sort((a, b) => own(b) - own(a) || dead(a) - dead(b));
    return mine[0] || null;
  }
  const nameOf = s => (s && s.tmux && s.tmux.session) || (s && s.name) || '';
  // agentsOf are all the workspace's agent sessions, claude and codex, never a plain shell (D40).
  const agentsOf = (item, data = dashData()) => (!item || !data || typeof wbutil === 'undefined' ? []
    : wbutil.sessionsOf(data, { path: item.path, key: isReview(item) ? '' : item.key }).filter(sessutil.isAgent));
  const actsOf = path => (sessActs.get(path) || {}).by || null;
  const idOf = s => (s && ((s.tmux && s.tmux.claudeSession) || s.id)) || '';

  function pendingOf(item, data) {
    const tab = CB.ws && CB.ws.list ? CB.ws.list().find(t => t.path === item.path) : null;
    if (!tab || tab.state !== 'pending' || !data || typeof wbutil === 'undefined') return '';
    return wbutil.pendingState(data, { path: item.path, key: item.key }).phase || '';
  }

  // holdOf is the ticket's pause: this page's own Pause/Continue until the server's held list
  // catches up, else the server's (a hold file survives a reload).
  function holdOf(item, data) {
    const local = holds.get(item.key) || '';
    const held = !!(data && Array.isArray(data.held) && data.held.includes(item.key));
    if (local === 'off') {
      if (!held) holds.delete(item.key);
      return '';
    }
    if (local) return local;
    return held ? (item.state === 'work' ? 'pausing' : 'paused') : '';
  }

  // crewData is what the header knows of a workspace: its activity (the polled one, else what the
  // dashboard tells of its session), whether it is still to start, and its pause.
  function crewData(item, data = dashData()) {
    const s = sessionOf(item, data);
    const polled = activity.get(item.path) || null;
    const dead = !!(s && s.tmux && s.tmux.dead);
    const a = polled ? { ...polled } : { subagents: { done: 0, total: 0 }, lastLine: '', exitReason: '', writing: '' };
    if (s && !polled) { a.dead = dead; a.exitCode = s.tmux && s.tmux.deadStatus; }
    a.working = item.state === 'work';
    const hold = holdOf(item, data);
    const ticket = ((data && Array.isArray(data.tickets)) ? data.tickets : []).find(t => t && t.key === item.key);
    const prs = (ticket && Array.isArray(ticket.repos) ? ticket.repos : []).filter(r => r && r.pr && r.pr.url).length;
    return { activity: a, session: s, pending: pendingOf(item, data), pausing: hold === 'pausing', paused: hold === 'paused', prs, loaded: !!(data && Array.isArray(data.sessions)) };
  }

  function enrich(it, ctx) {
    if (!it.key || it.kind === 'review' || it.kind === 'review-request') {
      // a workspace with no agent of its own is still all its sessions (D40): one that died mid-work stops it
      it.agents = agentsOf(it, (ctx && ctx.dash) || undefined);
      const f = sessutil.flags(it.agents, null, actsOf(it.path));
      if (f.stopped && it.kind !== 'review-request') it.crew = f;
      return;
    }
    if (holds.get(it.key) === 'pausing' && it.state !== 'work') holds.set(it.key, 'paused');
    const d = crewData(it, ctx && ctx.dash);
    const sessions = ctx && ctx.dash && typeof wbutil !== 'undefined' ? wbutil.sessionsOf(ctx.dash, { path: it.path, key: it.key }) : [];
    it.sessions = sessions.filter(isClaude);
    it.agents = sessions.filter(sessutil.isAgent);
    it.terminals = sessions.filter(s => !isClaude(s)).length;
    if (d.activity.dead && +d.activity.exitCode !== 0 && it.state !== 'done') it.state = 'fail';
    const notes = C().stageNotes(it, d);
    if (it.stage && Array.isArray(it.stage.steps) && it.stage.steps.some(s => s.id === 'research')) {
      for (const s of it.stage.steps) if (notes[s.id]) s.note = notes[s.id];
    }
    const line = C().statusLine(it, d);
    if (line.text) it.status = line.text;
    it.crew = { pending: d.pending, dead: !!d.activity.dead, exitReason: d.activity.exitReason || '', signIn: !!d.activity.dead && C().isSignIn(d.activity.exitReason),
      gone: C().isGone(it, d), session: nameOf(d.session), paused: d.paused, pausing: d.pausing, ...sessutil.flags(it.agents, d.session, actsOf(it.path)) };
  }

  function item() {
    if (CB.shell.tabs.current()) return null;
    const path = ahead || (CB.ws && CB.ws.current ? CB.ws.current() : null);
    return path ? CB.inventory.get(path) : null;
  }

  // ahead is a workspace pressed on the rail that the header names a frame before the switch
  // reaches it (rail.js): the press paints the header at once, the switch's work comes after that
  // paint. The switch's cb:workspace ends it; AHEAD_MS does, should the switch never come.
  const AHEAD_MS = 1000;
  let ahead = '', aheadTimer = 0;
  function aheadTo(path) {
    const it = path && CB.inventory && CB.inventory.get(path);
    if (!it || CB.shell.tabs.current() || (CB.ws && CB.ws.current && CB.ws.current() === path)) return false;
    ahead = path;
    clearTimeout(aheadTimer);
    aheadTimer = setTimeout(() => { if (ahead === path) { ahead = ''; render(); } }, AHEAD_MS);
    render();
    return true;
  }
  const aheadDone = () => { ahead = ''; clearTimeout(aheadTimer); };

  // STEP_PANE is the pane a stage's page lives in (D3): clicking a reached step's segment opens it
  // there, at the size the pane has.
  const STEP_PANE = { plan: 'plan', implement: 'changes', qa: 'artifacts', review: 'ticket', ship: 'prs', request: 'prs', first: 'comments', yours: 'comments', publish: 'prs', rereview: 'rounds', approve: 'prs' };

  // stepPage is where a stage's page is for a workspace: its pane, and how the pane is told which of
  // its tabs to show. Review is the hand-off on the Ticket pane's Overview until a round is sent,
  // then the Rounds pane.
  function stepPage(it, id) {
    if (id === 'review' && it.ticket && steputil.roundsOf(it.ticket).sent > 0 && CB.panes.get('rounds')) return { pane: 'rounds', via: 'header' };
    return STEP_PANE[id] ? { pane: STEP_PANE[id], via: id === 'review' ? 'handoff' : 'header' } : null;
  }

  // hasLane is whether a workspace walks a pipeline: a ticket (a Jira one, a no-ticket item, a stack)
  // or a pull request's review space; a scratch space, a folder or a main space (a review mark of
  // kind main) has none, only its state chip (Z4-11)
  const LANE_KINDS = new Set(['ticket', 'nt', 'stack', 'review', 'review-request']);
  const hasLane = it => !!it && !!it.stage && LANE_KINDS.has(it.kind) && !(it.card && it.card.kind === 'main');

  // laneHTML is the lane: a segment per step (done, current, to come) and the current step's word.
  // A step reached opens its page; one still to come only names itself.
  function laneHTML(it) {
    const steps = it.stage.steps, cur = steps.find(s => s.cur);
    const tip = `${steps.map(s => s.label).join(' › ')}${cur && cur.note ? ` · ${cur.label}: ${cur.note}` : ''}`;
    // the segments are one tab stop, ←/→ walking them: the current step's, else the last one reached
    const reached = steps.filter(s => (s.done || s.cur) && !!STEP_PANE[s.id]), stop = (reached.find(s => s.cur) || reached[reached.length - 1] || {}).id;
    const seg = s => {
      const opens = (s.done || s.cur) && !!STEP_PANE[s.id];
      return `<span class="step"${s.done ? ' data-done' : ''}${s.cur ? ' data-cur' : ''} data-label="${esc(s.label)}"`
        + (opens ? ` data-step="${s.id}" role="button" tabindex="${s.id === stop ? 0 : -1}" aria-label="Open ${esc(s.label)}" title="${esc(s.label)}: open its page"` : ` title="${esc(s.label)}${s.done || s.cur ? '' : ': not reached yet'}"`) + '></span>';
    };
    return `<span class="wh-vsep"></span><span class="wh-lane stepper"><span class="wh-segs">${steps.map(seg).join('')}</span><b class="wh-step" title="${esc(tip)}">${esc(steputil.stageWord(it))}</b></span>`;
  }

  // rightTools are the header's quiet tools after the chip, which stays put as their anchor: Pause,
  // Message agent, the workspace menu, in the order the user gave them (ui.order.header.right,
  // reorder.js), each known by its data-wh id and not by its place.
  // agentTip is the agent button's tooltip: the menu's first action by its one name (Reply in terminal
  // while the agent waits at its own prompt, as the menu tests it, else Message agent), then what else
  // the menu holds.
  function agentTip() {
    const it = item(), waits = !!(it && sessionOf(it) && steputil.atTerminal(C().realAsk(it), it));
    return waits ? `${C().REPLY_TERMINAL}, attach a file, or change its model or permissions`
      : `${C().messageLabel(false).replace(/…$/, '')}: write to the agent, open its terminal, change its model or permissions`;
  }

  // foldedTools are the header's tool icons folded into ⋯ (fitChip's .wh-fold: a phone's header short
  // of room), named, at the top of its menu: Pause where it shows, then Message agent's own rows. An
  // off Pause that gave way for the chip's description alone (.wh-offfit) is folded there too, never
  // lost: off, its why its second line
  function foldedTools(it) {
    const right = line1.querySelector(':scope > .wh-right'), fold = !!right && right.classList.contains('wh-fold');
    if (!fold && !(right && right.classList.contains('wh-offfit'))) return [];
    const out = [];
    const pb = line1.querySelector('[data-wh="pause"]');
    if (pb && !pb.getClientRects().length) out.push(pb.disabled ? { label: 'Pause', desc: pb.title, disabled: pb.title } : { label: 'Pause', title: PAUSE_TIP, run: () => pause(it) });
    if (fold) out.push({ label: 'Message agent', title: agentTip(), submenu: CB.shell.menus.items('agent', it) });
    return out;
  }

  // pauseHTML is the header's Pause: in its place whenever the workspace is a ticket's (a review space
  // and a workspace of no ticket have none), off with why while the agent is not working or is pausing
  // already (w127b: never hidden by state).
  const PAUSE_TIP = 'Pause: stops before its next step; nothing is lost';
  function pauseHTML(it, d) {
    if (isReview(it) || !it.key) return '';
    const why = d.pausing ? 'Pausing: it stops before its next step' : !(it.agentWorking && d.session) ? 'Not running' : '';
    return `<button class="ib wh-ib wh-pause" data-wh="pause" aria-label="${why ? `Pause: ${esc(why.toLowerCase())}` : 'Pause'}" title="${esc(why || PAUSE_TIP)}"${why ? ' disabled' : ''}>${CB.icon('pause', 14)}</button>`;
  }

  function rightTools(pause, it) {
    const moreTip = `Workspace actions: ${hasLane(it) && it.kind !== 'review' && it.kind !== 'review-request' ? 'this ticket, ' : ''}git, park, close, clean up`;
    const tools = [
      { id: 'pause', html: pause },
      { id: 'agent', html: `<button class="ib wh-ib" data-wh="agent" aria-label="Message agent" title="${esc(agentTip())}">${CB.icon('bot', 15)}</button>` },
      { id: 'more', html: `<button class="ib wh-ib" data-wh="more" aria-label="Workspace actions" aria-haspopup="menu" aria-expanded="false" title="${esc(moreTip)}">${CB.icon('more')}</button>` },
    ];
    return (CB.reorder ? CB.reorder.sort('header.right', tools) : tools).map(t => t.html).join('');
  }

  // ---- the git tools' new homes: they keep their ids, so everything that reads or clicks them works

  const sbGit = Object.assign(document.createElement('span'), { id: 'sbGit', className: 'sb-git' });
  const cvNav = Object.assign(document.createElement('span'), { id: 'cvNav', className: 'cv-nav' });
  // #tbBase stays where the markup has it, never shown: the Changes head's menu picks the base
  const HOMES = [[sbGit, ['tbBranch']], [cvNav, ['chgFilter', 'tbNav']]];

  function moveWidgets() {
    const crumbs = document.getElementById('sbCrumbs'), bar = document.querySelector('#viewChanges .cv-bar');
    if (crumbs && !sbGit.isConnected) crumbs.before(sbGit);
    if (bar && !cvNav.isConnected) bar.append(cvNav);
    for (const [home, ids] of HOMES) {
      if (!home.isConnected) continue;
      for (const id of ids) { const el = document.getElementById(id); if (el && el.parentElement !== home) home.append(el); }
    }
    syncBase();
  }

  // The change navigation shows only while the workspace compares with a base, as the box it left
  // (#tbChanges, app.js) says.
  const changesBox = document.getElementById('tbChanges');
  function syncBase() {
    cvNav.toggleAttribute('data-nobase', !changesBox || changesBox.classList.contains('hidden'));
  }
  if (changesBox && typeof MutationObserver !== 'undefined') new MutationObserver(syncBase).observe(changesBox, { attributes: true, attributeFilter: ['class'] });

  // ---- the chip

  // cleanOf is what opens the workspace's own Clean up dialog, null where its menu offers none.
  const cleanOf = path => (CB.railPreview && CB.railPreview.cleanOf ? CB.railPreview.cleanOf(path) : null);

  // chipOf is the workspace's state chip (chiputil.js), the same for the header and the hover card.
  function chipOf(it, at = 0) {
    const d = crewData(it), pr = it.ticket && typeof dashutil !== 'undefined' ? dashutil.prSummary(it.ticket) : null;
    const c = chiputil.chipOf(it, { primary: CB.shell.primary.current(it.path), activity: stoppedActivity(it) || d.activity, pr, canClean: !!cleanOf(it.path), askAt: at });
    // what a session asks at its prompt reads as what it asks, never as the session's name
    const shown = c.target && c.target.kind === 'ask' ? c.target.ask : at === 0 && it.step && it.step.actor === 'you' ? C().realAsk(it) : null;
    if (shown && String(shown.detail || shown.message || '').trim() && C().isSessionAsk(shown) && steputil.atTerminal(shown, it)) { const asked = steputil.askAsked(shown); c.detail = asked.text; c.whole = asked.whole; c.long = ''; c.tip = chiputil.tipOf(c); }
    // a session waiting at its prompt with no ask of its own (sessutil.lift): the chip goes to its terminal
    if (it.step && it.step.lifted === 'need' && !c.action) {
      c.action = { label: 'Reply…', kind: 'primary', tip: 'Opens that session\'s terminal', disabled: false };
      c.target = { kind: 'session', name: it.step.session || '' };
      c.tip = chiputil.tipOf(c);
    }
    return c;
  }

  // stoppedOf is the session, other than the agent's own, whose stop the workspace's step tells of;
  // stoppedActivity what is known of how it ended.
  const stoppedOf = it => (it.step && it.step.tone === 'fail' && it.crew && it.crew.stoppedSession && !it.crew.dead
    ? (it.agents || []).find(s => nameOf(s) === it.crew.stoppedSession) || null : null);
  function stoppedActivity(it) {
    const s = stoppedOf(it);
    if (!s) return null;
    const a = (actsOf(it.path) || {})[sessutil.keyOf(s)] || {};
    return { ...a, dead: true, exitCode: a.exitCode != null ? a.exitCode : s.tmux && s.tmux.deadStatus };
  }

  // landed tells a box to the agent is open (the message composer above its terminal, or the box
  // under the header), so its own button is the screen's orange and the chip's segment steps aside.
  const landed = path => !!(CB.landing && CB.landing.shown && CB.landing.shown() === path) || !!(composer && composer.dataset.path === path);

  // unpark opens the lane chooser of a parked ticket (the Board's Move to…), from wherever its chip is.
  const unpark = it => { if (it && it.key && CB.dash && CB.dash.moveDialog) CB.dash.moveDialog(it.key); return true; };

  // runChip does what a click on the chip does, here in its own workspace: its segment's action if
  // it has one, else the agent's terminal tab.
  function runChip(it, c, p, onSegment = false) {
    if (!c) return;
    if (c.action && c.action.disabled) return;
    const kind = c.target.kind;
    if (p && ((onSegment && c.action && c.action.own) || kind === 'primary')) return p.run();
    if (kind === 'ask') return CB.direct.toAsk({ ...c.target.ask, workspace: it.path });
    if (kind === 'session') return openTerminal(it, c.target.name);
    if (kind === 'checks') return CB.panes.show('prs', 'header');
    if (kind === 'cleanup') { const clean = cleanOf(it.path); return clean ? clean() : undefined; }
    if (kind === 'unpark') return unpark(it);
    return openTerminal(it);
  }

  // decide lands a Decide… where its question is: the Plan while the plan holds an open decision,
  // else the agent's prompt (steputil.inPlan). A plan not read yet is waited for (its count comes with
  // the inventory, plan.js), up to PLAN_WAIT, so the Plan never opens and then gives way; a plan still
  // unread by then opens. Nothing is maximized.
  const PLAN_WAIT = 1500;
  function planRead(path) {
    const n = () => (CB.plan && CB.plan.openDecisions ? CB.plan.openDecisions(path) : 0);
    if (n() !== undefined) return Promise.resolve(n());
    return new Promise(done => {
      let off = null;
      const t = setTimeout(() => { if (off) off(); done(undefined); }, PLAN_WAIT);
      off = CB.on('inventory', () => { if (n() === undefined) return; clearTimeout(t); off(); done(n()); });
    });
  }
  async function decide(it, via) {
    if (!it) return;
    const n = await planRead(it.path);
    if (n === 0) { const now = CB.inventory.get(it.path) || it; message(now, C().realAsk(now)); return; }
    CB.panes.show('plan', via);
  }

  // AFAR_SPOT opens the pane a primary is done in, for a card that may not run it from afar.
  const AFAR_SPOT = { plan: () => decide(item(), 'card'), workspace: () => {} };

  // goChip is the same click from another workspace's card: it goes to that workspace, where you
  // are needed, and runs only what is safe to run from afar (resume, continue, clean up's dialog:
  // chiputil.afar). What answers, sends, publishes or commits for you opens where you do it instead.
  async function goChip(path) {
    const it = CB.inventory.get(path);
    if (!it) return false;
    const c = chiputil.afar(chipOf(it), it), kind = c.target.kind;
    if (kind === 'cleanup') { const clean = cleanOf(path); if (clean) clean(); return true; }
    if (kind === 'unpark') return unpark(it);
    if (kind === 'ask') return CB.direct.toAsk({ ...c.target.ask, workspace: path });
    if (kind === 'session') return openSession(path, c.target.name);
    if (kind !== 'spot' && it.step && it.step.actor === 'you') return CB.direct.toNeed(path);
    await Promise.resolve(CB.inventory.activate(path)).catch(() => {});
    const now = CB.inventory.get(path), here = item();
    if (!now || !here || here.path !== path) return false;
    if (kind === 'spot') { (AFAR_SPOT[c.target.spot] || (() => CB.panes.show(c.target.spot, 'card')))(); return true; }
    if (kind === 'primary') { const p = CB.shell.primary.current(path); if (p && !p.disabled && c.state !== 'idle') p.run(); return true; }
    if (kind === 'checks') { CB.panes.show('prs', 'card'); return true; }
    if (c.state === 'work') openTerminal(now);
    return true;
  }

  // keepButtons puts the tool buttons drawn before back in the line just drawn, each made what its
  // new copy says: the chip's words change as the agent works, and the line is drawn again, but the
  // button the keyboard is on keeps it, and a menu opened from one gives the keyboard back to it on Esc
  // (its opener). A menu open from one keeps the button's aria-expanded and aria-controls.
  const MENU_ATTRS = ['aria-expanded', 'aria-controls', 'data-quiet-focus'];
  function keepButtons(was) {
    for (const now of line1.querySelectorAll('button[data-wh]')) {
      const b = was.get(now.dataset.wh);
      if (!b) continue;
      for (const { name } of [...b.attributes]) if (!now.hasAttribute(name) && !MENU_ATTRS.includes(name)) b.removeAttribute(name);
      for (const { name, value } of now.attributes) if (!(MENU_ATTRS.includes(name) && b.hasAttribute(name))) b.setAttribute(name, value);
      b.replaceChildren(...now.childNodes);
      now.replaceWith(b);
    }
  }

  function render() {
    const it = item();
    head.classList.toggle('hidden', !it);
    if (!it) { primary = null; chip = null; return; }
    moveWidgets();
    const d = crewData(it);
    primary = CB.shell.primary.current(it.path);
    chip = chipOf(it, askAt.get(it.path) || 0);
    const pause = pauseHTML(it, d);
    const name = it.key || it.name, at = chip.count ? chip.count.at : 0;
    // a no-ticket workspace's key is its title again as a slug: the title alone names it
    const names = C().titleOnly(name, it.title) ? `<span class="wh-title wh-name wclip" title="${esc(`${it.title} (${name})`)}">${esc(it.title)}</span>`
      : `<span class="wh-key" title="${esc(name)}">${esc(name)}</span>${it.title ? `<span class="wh-title wclip" title="${esc(it.title)}">${esc(it.title)}</span>` : ''}`;
    const h1 = names + `${hasLane(it) ? laneHTML(it) : ''}`
      + `<span class="wh-right">${chiputil.html(chip, { icon: CB.icon, quiet: landed(it.path), seg: 'data-wh="primary"' })}<span class="wh-vsep wh-tsep"></span>${rightTools(pause, it)}</span>`;
    // the chip eases from the box it had on any redraw, a switch of workspace too (W58-10)
    const scWas = drawn && h1 !== last1 ? line1.querySelector('.wh-right > .sc') : null;
    const was = scWas ? boxOf(scWas) : null;
    if (h1 !== last1) {
      const focused = line1.contains(document.activeElement) && document.activeElement.closest('.sc');
      // the shell's way back (shell.js placeHeaderBack) stays the node it is across the redraw, so
      // the line is measured with it once, and its removal and return are not news (W58-10)
      const back = line1.querySelector(':scope > [data-back]');
      const buttons = new Map([...line1.querySelectorAll('button[data-wh]')].map(b => [b.dataset.wh, b]));
      const keys = document.activeElement && buttons.get(document.activeElement.dataset && document.activeElement.dataset.wh) === document.activeElement ? document.activeElement : null;
      if (easing) { easing.cancel(); easing = null; }
      line1.innerHTML = last1 = h1;
      if (back) { line1.prepend(back); if (backWatch) backWatch.takeRecords(); }
      keepButtons(buttons);
      if (keys && keys.isConnected) keys.focus({ preventScroll: true });
      const sc = line1.querySelector('.sc');
      // motion only for what changed in the workspace on screen: the stepper's move slides the
      // label in from its side, another state or tone pops the dot
      const move = C().chipMotion(drawn, { path: it.path, state: chip.state, tone: chip.tone, at }, stepped);
      if (sc && move.slide) sc.dataset.slide = move.slide;
      if (sc && move.pop) sc.dataset.pop = '';
      if (sc && focused) sc.focus({ preventScroll: true });
      // another workspace's name is there at the first paint, readable: no fade (perf-r19 fix 7)
    }
    drawn = { path: it.path, state: chip.state, tone: chip.tone, at };
    stepped = 0;
    fitChip();
    easeChip(was);
    if (composer && composer.dataset.path !== it.path) closeComposer();
    if (it.path !== polledPath) { polledPath = it.path; schedule(); }
  }

  // ---- activity polling: the shown workspace's agent session only

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(poll, 50);
  }

  // sessionsQuery asks GET /api/sessions/activity for every agent session of a workspace at once
  // (s=<claude session id>~<terminal name>, the agent's own first), '' without one.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, BATCH_MAX = 16;
  function batchOf(it) {
    const own = sessionOf(it), seen = new Set(), out = [];
    for (const s of [own, ...agentsOf(it)]) {
      if (!s || seen.has(sessutil.keyOf(s))) continue;
      seen.add(sessutil.keyOf(s));
      const id = UUID.test(idOf(s)) ? idOf(s) : '', name = SESSION_NAME.test(nameOf(s)) ? nameOf(s) : '';
      if ((id || name) && out.length < BATCH_MAX) out.push({ s, id, name });
    }
    return out;
  }
  const sessionsQuery = batch => batch.map(b => 's=' + encodeURIComponent(`${b.id}~${b.name}`)).join('&');

  // readSessions reads what every agent session of the workspace does, in one request, and keeps the
  // agent's own as the workspace's activity. It tells whether anything changed.
  async function readSessions(it) {
    const batch = batchOf(it);
    if (!batch.length) return false;
    // a lone session is asked for as ever (?id&name); several go in one request (?s=…&s=…)
    const lone = batch.length === 1 ? new URLSearchParams(Object.entries({ id: batch[0].id, name: batch[0].name }).filter(([, v]) => v)) : null;
    const r = await fetch('/api/sessions/activity?' + (lone || sessionsQuery(batch)));
    if (!r.ok) return false;
    const body = await r.json(), got = lone ? [body] : body.sessions || [], by = {};
    batch.forEach((b, i) => { if (got[i]) { const { id, name, ...a } = got[i]; by[sessutil.keyOf(b.s)] = a; } });
    const own = sessionOf(it), a = own ? by[sessutil.keyOf(own)] || null : null;
    const changed = JSON.stringify(by) !== JSON.stringify(actsOf(it.path)) || (!!a && JSON.stringify(a) !== JSON.stringify(activity.get(it.path)));
    sessActs.set(it.path, { at: Date.now(), by });
    if (a) activity.set(it.path, a);
    if (changed) {
      CB.emit('crew-activity', { path: it.path, activity: a, sessions: by });
      CB.inventory.refresh();
    }
    return changed;
  }

  // loadSessions is the one read a card, the quick look or the ⌘J preview makes of a workspace that
  // is not the one shown (which the poll keeps fresh): once while what it holds is fresh, never a poll.
  const loading = new Map();
  function loadSessions(path) {
    const it = CB.inventory.get(path), had = sessActs.get(path);
    if (!it || (had && Date.now() - had.at < SESS_FRESH)) return Promise.resolve(false);
    if (loading.has(path)) return loading.get(path);
    const p = readSessions(it).catch(() => false).finally(() => loading.delete(path));
    loading.set(path, p);
    return p;
  }

  async function poll() {
    const it = item();
    const s = it && sessionOf(it);
    if (!it || !batchOf(it).length || document.hidden) { timer = setTimeout(poll, POLL); return; }
    if (nameOf(s)) askLaunch(nameOf(s));
    try { await readSessions(it); } catch { /* the next poll tries again */ }
    clearTimeout(timer);
    timer = setTimeout(poll, POLL);
  }

  // ---- controls

  async function postJSON(path, body) {
    const r = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.text()).trim() || r.statusText);
    return r.json();
  }

  async function pause(it) {
    try {
      await postJSON('tickets/pause', { key: it.key, on: true });
      holds.set(it.key, it.state === 'work' ? 'pausing' : 'paused');
      toast(`${it.key} pauses after this step`);
      CB.inventory.refresh();
    } catch (err) { CB.notify.fail({ text: 'Cannot pause: ' + err.message }); }
  }

  // unpause is Continue: it takes the pause back and, only when the agent sits idle or paused, tells
  // it to go on from the step it paused at; an agent still working just loses the pending pause.
  async function unpause(it) {
    const s = sessionOf(it), plan = C().continuePlan({ working: !!it.agentWorking, session: nameOf(s) });
    try {
      await postJSON('tickets/pause', { key: it.key, on: false });
      holds.set(it.key, 'off');
      if (plan.message) {
        const told = await postJSON('sessions/paste', { name: nameOf(s), text: plan.message + '\r' }).then(() => true, () => false);
        if (!told) CB.notify.fail({ text: `Could not reach ${it.key}'s agent: open its terminal (Message agent ▾)` });
      } else toast(it.agentWorking ? `${it.key} keeps going: the pause is off` : `${it.key}: the pause is off`);
      CB.inventory.refresh();
    } catch (err) { CB.notify.fail({ text: 'Cannot continue: ' + err.message }); }
  }

  // ---- writing to the agent. What the agent's session itself asks at its prompt (a question, a
  // picker) is answered in its terminal: message shows that tab with the keyboard in it and docks
  // nothing over it (landing.js, D41). A message of your own gets the composer docked above the
  // terminal. An ask a document raises (a plan decision, a hand-off question, a criterion) is
  // answered where it shows: the box under the header holds it, and the terminal stays as it is.
  // That box is also the fallback for a workspace whose agent has no live terminal to land on.
  const atPrompt = (ask, it) => !ask || steputil.atTerminal(ask, it);

  function message(it, ask = null, text = '') {
    const s = sessionOf(it), name = nameOf(s), live = !!name && !(s.tmux && s.tmux.dead);
    closeComposer();
    if (live && atPrompt(ask, it) && CB.landing && CB.landing.open({ item: it, ask, session: name, text })) return;
    openComposer(it, ask, text);
  }

  // composer is the open composer, opener what had the keyboard before it, which gets it back
  let composer = null, opener = null;
  function closeComposer() {
    if (!composer) return;
    const had = composer.contains(document.activeElement);
    composer.remove();
    composer = null;
    head.classList.remove('wh-composing');
    render();
    if (had && opener && opener.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }

  // openComposer is the one composer of a message to the agent (Z6-13): Message agent's, Run QA
  // again's, Ask for follow-ups' and Feedback's Send to agent…. It opens as a popover under the
  // header's right end, over the panes, so nothing under it moves (Z6-11). It sends to the
  // workspace's live session, or answers ask; with no session, a ticket's workspace sends by starting
  // one on the message (POST /api/tickets/message with fresh), its conversation resumed where it has
  // one, and any other says it has nowhere to send it, the keyboard on Cancel. Esc closes it from
  // anywhere in it (Z6-02). opts.words overrides its words; opts.send(text, {start}) sends in its
  // place (true once it went); opts.empty lets it send with nothing typed.
  function openComposer(it, ask = null, text = '', opts = {}) {
    closeComposer();
    opener = document.activeElement;
    const s = sessionOf(it), name = nameOf(s), live = !!name && !(s.tmux && s.tmux.dead), start = !live && !ask && !!it.key;
    const w = { ...C().composerWords(it, live ? name : '', ask, { start }), ...(opts.words || {}) }, open = live || !!ask || start;
    composer = document.createElement('div');
    composer.className = 'crew-compose ask-composer';
    composer.dataset.path = it.path;
    composer.setAttribute('role', 'dialog');
    composer.setAttribute('aria-label', w.to);
    composer.innerHTML = `<div class="ask-composer-to">${esc(w.to)}</div>${w.question ? `<blockquote class="ask-composer-q">${esc(w.question)}</blockquote>` : ''}`
      + `<textarea class="crew-compose-in" rows="3" placeholder="${esc(w.placeholder)}" aria-label="Message to the agent"${open ? '' : ' disabled'}></textarea>`
      + `<div class="ask-composer-acts"><button class="btn crew-compose-send" data-cc="send" disabled title="${esc(start ? 'Starts a session with this message (⌘↵)' : 'Send it to the agent (⌘↵)')}">${esc(w.send)} <span class="kd">⌘↵</span></button>`
      + `<button class="btn-ghost" data-cc="cancel" title="Close without sending (Esc)">Cancel <span class="kd">Esc</span></button>`
      + `<button class="btn-ghost" data-cc="terminal" title="${live ? "Shows the agent's terminal, for pickers and permission prompts" : 'No agent session in this workspace'}"${live ? '' : ' disabled'}>Open its terminal</button>`
      + `<span class="ask-composer-cons">${esc(w.consequence)}</span></div>`;
    head.append(composer);
    head.classList.add('wh-composing');
    render();
    if (CB.motion) CB.motion.enter(composer, { grow: false, dy: -4 });
    const box = composer.querySelector('textarea'), sendBtn = composer.querySelector('[data-cc="send"]');
    const can = () => open && (!!opts.empty || !!box.value.trim());
    const deliver = async text => {
      if (opts.send) return !!(await opts.send(text, { start }));
      if (ask && CB.asks) return ['delivered', 'queued'].includes(((await CB.asks.answer(ask, { text })) || {}).status);
      if (live) return postJSON('sessions/paste', { name, text: text + '\r' }).then(() => true, () => false);
      return postJSON('tickets/message', { key: it.key, text, fresh: true }).then(() => true, err => { CB.notify.fail({ text: `Could not start ${it.key}'s agent: ${err.message}` }); return false; });
    };
    const send = async () => {
      const text = box.value.trim();
      if (!can() || sendBtn.disabled) return;
      sendBtn.disabled = true;
      if (await deliver(text)) {
        if (!opts.send) toast(start ? `Starting ${it.key}'s agent on your message` : `Sent to ${it.key || it.name}'s agent`);
        closeComposer();
        CB.inventory.refresh();
      } else {
        sendBtn.disabled = false;
        box.focus();
        if (!opts.send && (live || ask)) CB.notify.fail({ key: it.key || '', text: 'Not delivered: open its terminal' });
      }
    };
    // the words asked for show even where no session can take them yet: what to send once one runs
    if (text) box.value = text;
    sendBtn.disabled = !can();
    box.addEventListener('input', () => { sendBtn.disabled = !can(); });
    composer.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeComposer(); }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); send(); }
    });
    composer.addEventListener('click', e => {
      const b = e.target.closest('[data-cc]');
      if (!b) return;
      e.stopPropagation();
      if (b.disabled) return;
      if (b.dataset.cc === 'send') send();
      else if (b.dataset.cc === 'terminal') { closeComposer(); openTerminal(it); } else closeComposer();
    });
    (box.disabled ? composer.querySelector('[data-cc="cancel"]') : box).focus({ preventScroll: true });
    if (!box.disabled && text) box.setSelectionRange(box.value.length, box.value.length);
  }

  async function stop(it, twice = true) {
    const s = sessionOf(it);
    if (!nameOf(s)) { toast('No agent session to stop'); return false; }
    try {
      await postJSON('sessions/interrupt', { name: nameOf(s), twice });
      toast(twice ? 'Stopped the agent (Esc Esc)' : 'Sent Esc to the agent');
      return true;
    } catch (err) { CB.notify.fail({ text: 'Cannot stop: ' + err.message }); return false; }
  }

  function openTerminal(it, name = '') {
    const s = name ? null : stoppedOf(it) || sessionOf(it), to = name || nameOf(s);
    if (CB.panes) CB.panes.show('terminal', 'crew');
    if (to && CB.term) CB.term.show(to, { workspace: it.path });
  }

  // openSession opens the workspace on one session's terminal tab (a card's row, D40); with no name,
  // on its terminals as they are.
  async function openSession(path, name = '') {
    await Promise.resolve(CB.inventory.activate(path)).catch(() => {});
    const it = CB.inventory.get(path), here = item();
    if (!it || !here || here.path !== path) return false;
    openTerminal(it, name);
    return true;
  }

  // resume brings a stopped agent back on the conversation it had (claude --resume): in its dead
  // terminal when that still stands, else through the ticket (POST /api/tickets/resume), which finds
  // the conversation and gives it a new terminal. Only a ticket with no conversation kept goes on to
  // a fresh start, said first.
  async function resume(it, { login = false } = {}) {
    const s = sessionOf(it), pane = s && s.tmux && s.tmux.session ? s.tmux.session : '';
    let name = pane;
    if (pane && CB.term) await CB.term.resume(pane);
    else {
      if (CB.panes) CB.panes.show('terminal', 'crew');
      if (CB.term && CB.term.starting) CB.term.starting(it.path, 'Resuming the agent…');
      const { cols, rows } = CB.term ? CB.term.size() : { cols: 120, rows: 32 };
      const r = await postJSON('tickets/resume', { key: it.key, cols, rows }).then(json => ({ ok: true, json }), err => ({ ok: false, error: err.message || String(err) }));
      if (CB.term && CB.term.starting) CB.term.starting(it.path, '');
      if (!r.ok) {
        const fresh = C().resumeRefusal(r.error);
        let why = r.error;
        try { const j = JSON.parse(r.error); why = j.detail || j.error || why; } catch { /* a plain message */ }
        toast(fresh ? `${it.key} kept no conversation to resume: start it again` : `Cannot resume: ${why}`, 6000);
        if (fresh && CB.dash) CB.dash.start(it.key);
        return;
      }
      name = (r.json && r.json.name) || '';
      toast(`Resumed ${it.key}'s agent on its conversation`);
    }
    openTerminal(it, name);
    if (login && name) await postJSON('sessions/paste', { name, text: '/login\r' }).catch(() => null);
    activity.delete(it.path); sessActs.delete(it.path);
    CB.inventory.refresh();
  }

  const sameFile = (ws, a, path) => !!(a && a.writing && path && (a.writing === path || a.writing === ws + '/' + path));
  const writing = path => [...activity].some(([ws, a]) => !a.dead && sameFile(ws, a, path));

  // agentMark is how an editor tab or a Changes row shows the file the agent writes last: 'writing'
  // while it works, 'stopped' once its pane died, '' for any other file.
  function agentMark(path) {
    for (const [ws, a] of activity) {
      if (!sameFile(ws, a, path)) continue;
      if (a.dead) return 'stopped';
      const it = CB.inventory.get(ws);
      return it && it.state === 'work' ? 'writing' : '';
    }
    return '';
  }

  CB.crew = {
    data: path => { const it = CB.inventory.get(path); return it ? crewData(it) : null; },
    activity: path => activity.get(path) || null,
    writing,
    agentMark,
    session: path => { const it = CB.inventory.get(path); return it ? sessionOf(it) : null; },
    pause: path => { const it = CB.inventory.get(path); if (it) return pause(it); },
    unpause: path => { const it = CB.inventory.get(path); if (it) return unpause(it); },
    stop: (path, twice = true) => { const it = CB.inventory.get(path); return it ? stop(it, twice) : Promise.resolve(false); },
    openTerminal: path => { const it = CB.inventory.get(path); if (it) openTerminal(it); },
    message: (path, ask = null) => { const it = CB.inventory.get(path); if (it) message(it, ask); },
    chip: path => { const it = CB.inventory.get(path); return it ? chipOf(it) : null; },
    cardChip: path => { const it = CB.inventory.get(path); return it ? chiputil.afar(chipOf(it), it) : null; },
    goChip,
    // activityQuery is the query GET /api/sessions/activity takes for a workspace's agent, '' without one.
    activityQuery: path => { const it = CB.inventory.get(path), s = it && sessionOf(it), q = new URLSearchParams(); if (idOf(s)) q.set('id', idOf(s)); if (nameOf(s)) q.set('name', nameOf(s)); return q.toString(); },
    activityOf: path => activity.get(path) || null,
    // every agent session of the workspace (D40): what each does, the one read of them, its rows
    // (sessutil.rowsOf, the most urgent first) and a row's click
    sessionActivities: actsOf,
    loadSessions,
    sessions: path => { const it = CB.inventory.get(path); return it && it.sess ? it.sess.rows : []; },
    openSession,
    // actInPlace runs a workspace's primary from another one without showing it: Resume restarts its
    // agent with its history and leaves its terminal where it is; the others already act in place.
    actInPlace: async (path, id) => {
      const it = CB.inventory.get(path);
      if (!it) return false;
      if (id === 'resume') {
        if (!CB.term) return false;
        await resume(it);
        return true;
      }
      const p = CB.shell.primary.current(path);
      if (!p || p.id !== id || p.disabled) return false;
      await p.run();
      return true;
    },
  };

  // ---- primaries

  const applies = id => it => C().primaryFor(it, crewData(it)) === id;
  CB.shell.primary.register({ id: 'start', order: 10, applies: applies('start'), label: () => 'Start', consequence: it => `Pick repos, efforts and QA env, then start ${it.key}'s agent`, run: it => CB.dash.start(it.key) });
  CB.shell.primary.register({ id: 'signin-resume', order: 11, applies: applies('signin-resume'), label: () => 'Sign in & resume', consequence: () => 'Resumes claude with its history in the agent terminal, then runs /login', run: it => resume(it, { login: true }) });
  CB.shell.primary.register({ id: 'resume', order: 12, applies: applies('resume'), label: () => C().RESUME.label, consequence: () => C().RESUME.consequence, run: it => resume(it) });
  CB.shell.primary.register({ id: 'stop-pending', order: 13, applies: applies('stop-pending'), label: () => 'Continue', consequence: () => 'Takes the pause back and tells the agent to go on from the step it paused at', run: it => unpause(it) });

  // answer-ask is the header's own primary for a step no other primary acts on (crewutil.askAction):
  // an agent waiting at a prompt gets the composer, a gate its plan, a hand-off its review (CB.direct).
  const ASK_RUN = {
    compose: it => message(it, C().realAsk(it)),
    needs: it => { const a = C().realAsk(it); CB.shell.tabs.show('home', 'header'); if (CB.home && a) CB.home.selectAsk(a.id); },
    plan: it => decide(it, 'header'),
    handoff: it => CB.direct.reviewHandoff(it.path),
    prs: () => { CB.panes.show('prs', 'header'); },
    rounds: () => { CB.panes.show('rounds', 'header'); },
    act: it => { const a = C().realAsk(it); if (a && a.act && a.act.run) a.act.run(); },
  };
  CB.shell.primary.register({ id: steputil.ANSWER_ASK, order: 90,
    applies: it => it.kind !== 'review-request' && it.kind !== 'project' && (!!C().realAsk(it) || isReview(it) || (!!it.ticket && !!it.stage && it.stage.cur === 'review')),
    label: it => C().askAction(it).label, consequence: it => C().askAction(it).consequence, run: it => ASK_RUN[C().askAction(it).id](it) });

  // ---- menus

  // ---- Codex: whether it is installed, as the server finds it (GET /api/agents/codex)

  let codex = null, codexAsked = null;
  function codexRefresh() {
    codexAsked = fetch('/api/agents/codex').then(r => (r.ok ? r.json() : null)).catch(() => null).then(st => { codex = st || { found: false, failed: 'unreachable' }; CB.emit('codex', codex); return codex; });
    return codexAsked;
  }
  const codexStatus = () => { if (!codexAsked) codexRefresh(); return codex; };
  codexRefresh();
  CB.codex = { status: codexStatus, refresh: codexRefresh, setup: () => CB.settings && CB.settings.open('agents') };

  // launches are what each session's claude started with (GET /api/sessions/launch): its model, its
  // permission mode, and fixed when Workbench cannot restart it with others. Asked when the header
  // shows a session and again when the pointer reaches Message agent ▾.
  const launches = new Map();
  function askLaunch(name, fresh = false) {
    if (!name) return Promise.resolve(null);
    const had = launches.get(name);
    if (had && !fresh && Date.now() - had.at < 30000) return Promise.resolve(had);
    return fetch('/api/sessions/launch?' + new URLSearchParams({ name })).then(r => (r.ok ? r.json() : null)).catch(() => null)
      .then(l => { if (l) launches.set(name, { ...l, at: Date.now() }); return launches.get(name) || null; });
  }
  head.addEventListener('pointerenter', e => { if (e.target.closest && e.target.closest('[data-wh="agent"]')) { const it = item(); if (it) askLaunch(nameOf(sessionOf(it)), true); } }, true);

  // selectedLines counts the lines the active editor's selection covers, 0 for a bare caret.
  function selectedLines() {
    const ed = CB.groups && typeof CB.groups.activeEditor === 'function' ? CB.groups.activeEditor() : null;
    const info = ed && CB.actions && CB.actions.selectionInfo ? CB.actions.selectionInfo(ed) : null;
    return info && info.path && !info.empty ? Math.max(1, info.b - info.a + 1) : 0;
  }

  // relaunch restarts the session's claude with a model or permission mode, as claude takes both only
  // when it starts: a hold (CB.notify), asking nothing, as it ends the running claude; the relaunch
  // goes out once the hold ends, its Undo sending nothing. It answers whether claude restarted.
  async function relaunch(it, kind, value) {
    const s = sessionOf(it), name = nameOf(s), t = launches.get(name) || {};
    const label = (C().launchChoices(kind, kind === 'model' ? C().MODELS : C().PERMISSIONS, value, name).find(c => c.value === value) || {}).label || value;
    const what = kind === 'model' ? `the ${label} model` : `${label} permissions`;
    // a model change names no mode: the server keeps the session's own pick, else Settings' as it is
    // now; Permissions names one, the session's own from then on
    const body = { name, model: kind === 'model' ? value : t.model || '', permissionMode: kind === 'permissions' ? value : '' };
    const o = await CB.notify.hold({ key: (it && it.key) || '', text: `Restarting ${name} with ${what}`, failed: 'Not restarted', done: `${name} restarted with ${what}`, undone: `${name} keeps running as it was`,
      also: `This ends the running claude${it.agentWorking ? ', mid-step,' : ''} and resumes the same conversation in the same terminal.`,
      commit: { method: 'POST', url: '/api/sessions/relaunch', body } });
    if (o.state !== 'done') return false;
    askLaunch(name, true);
    if (CB.dash && CB.dash.refresh) CB.dash.refresh();
    return true;
  }

  const AGENT_ACTS = {
    message: it => message(it, null),
    reply: (it, m, st) => message(it, st.waits),
    selection: () => (CB.claude ? CB.claude.sendSelection() : toast('Claude Code is not available')),
    attach: () => { if (CB.panes) CB.panes.show('agent', 'menu'); const f = document.querySelector('#rpAgent input[type=file]'); if (f) f.click(); },
    terminal: it => openTerminal(it),
    stop: it => stop(it, true),
    model: (it, m) => relaunch(it, 'model', m.value),
    permissions: (it, m) => relaunch(it, 'permissions', m.value),
    ask: () => CB.askSpace && CB.askSpace.ask(),
    newchat: () => CB.agent && CB.agent.newChat(),
    conversation: (it, m) => CB.agent && CB.agent.openIn({ scope: it.path, id: m.value }),
    codex: it => CB.agent && CB.agent.newChat({ scope: it.path, agent: 'codex', ask: 'Review the diff of this workspace' }),
    'codex-setup': () => CB.codex.setup(),
  };

  // dotHTML is a row's state dot, after its label: a mark, its words in its label for a reader.
  const dotHTML = m => (m.dot ? `${esc(m.label)}<span class="mi2-dot" data-tone="${esc(m.dot)}" role="img" aria-label="${esc(m.dotLabel || m.dot)}"></span>` : undefined);

  // bindMenu turns crewutil.agentMenu's rows into menu rows (CB.menu's): the label with its state
  // dot, its words under it, its current value or its key at the right, a tick in a list of
  // choices; run for callers that read the list, id for the saved order. A submenu opens beside its
  // row (openSub draws it in place, for a caller with only the list).
  function bindMenu(rows, it, st, anchor) {
    const checks = rows.some(m => m && m !== 'sep' && 'check' in m);
    return rows.map(m => {
      if (m === 'sep') return 'sep';
      const sub = m.submenu ? bindMenu(m.submenu, it, st, anchor) : null;
      const run = m.disabled ? () => {} : sub ? () => openSub(m, sub, it, anchor) : () => AGENT_ACTS[m.act](it, m, st);
      return { ...m, submenu: sub, labelHTML: dotHTML(m), sub: '', desc: m.desc || '', hint: '', aside: m.hint || '', ...(checks ? { check: !!m.check } : {}), title: m.tip || m.desc || '', run, action: e => { run(e); return m.disabled || !!sub; } };
    });
  }

  function openSub(m, sub, it, anchor) {
    const a = anchor && anchor.isConnected ? anchor : head.querySelector('[data-wh="agent"]');
    if (!a || typeof showMenu !== 'function') return;
    const back = { id: m.id + '.back', label: m.label, back: true, title: 'Back to the menu', action: () => { CB.shell.menus.open('agent', a, it); return true; } };
    showMenu(a, [back, 'sep', ...sub]);
  }

  function agentState(it) {
    const d = crewData(it), s = d.session, name = nameOf(s), t = launches.get(name);
    if (name && !t) askLaunch(name);
    return {
      session: name, sessionLabel: name ? (isReview(it) ? 'the reviewer' : name) : '', live: !!name && !d.activity.dead, dead: !!d.activity.dead, working: !!name && !!it.agentWorking,
      waits: steputil.atTerminal(C().realAsk(it), it) ? C().realAsk(it) : null, sessionWord: name ? C().sessionWord(it, d.activity) : '', launch: t ? (t.fixed ? 'fixed' : 'known') : 'unknown', model: (t && t.model) || '', permissionMode: (t && t.permissionMode) || '',
      selection: selectedLines(), conversations: CB.agent && CB.agent.conversations ? CB.agent.conversations(it.path) : [], codex: codexStatus() || { found: false },
    };
  }

  function agentMenu(x, anchor) {
    const it = typeof x === 'string' ? CB.inventory.get(x) : x || item();
    if (!it || !it.path) return [];
    const st = agentState(it);
    return bindMenu(C().agentMenu(st), it, st, anchor);
  }

  const labelOf = m => (m && (m.label || String(m.html || '').replace(/<[^>]+>/g, '').trim())) || '';

  function workspaceMenu(x) {
    const it = typeof x === 'string' ? CB.inventory.get(x) || { path: x } : x || item();
    if (!it || !it.path) return [];
    const builder = !isReview(it), key = builder ? it.key : '', d = it.key ? crewData(it) : null, name = d && nameOf(d.session);
    const out = [];
    if (key && CB.dash) out.push({ label: 'Ticket details', aside: key, title: `Jira details, local state, hand-off and plans of ${key}`, run: () => CB.dash.details(key) });
    // a row the state has no use for keeps its place, off, why its second line (w127b)
    const off = (label, why) => ({ label, desc: why, disabled: why });
    if (name) out.push({ label: 'Attach terminal · Resume session', title: 'Shows the agent terminal; resumes the agent if it exited', run: () => (d.activity.dead ? resume(it) : openTerminal(it)) });
    else if (key) out.push(off('Attach terminal · Resume session', 'No agent session in this workspace'));
    const rc = document.getElementById('sbRemote');
    if (rc && !rc.classList.contains('hidden')) out.push({ label: 'Remote Control…', hint: 'this session from your phone', run: () => rc.click() });
    out.push('sep');
    if (CB.pullMain && builder) {
      const n = CB.pullMain.behind ? CB.pullMain.behind() : '';
      out.push({ label: 'Pull in latest main…', hint: n ? `${n} behind` : '', title: 'Pull in latest main, with each repo’s rebase, squash and push', run: () => CB.pullMain.open(it.path) });
    }
    out.push('sep');
    if (key && CB.dash) {
      out.push({ label: 'Park', hint: 'agent stops, nothing deleted', run: async () => { if (name) await stop(it, true); CB.dash.move(key, 'parked'); } });
    }
    out.push({ label: it.hidden ? 'Show in the rail' : 'Close', hint: it.hidden ? '' : 'hide from the rail', title: 'Its sessions keep running', run: () => CB.shell.closeInRail(it) });
    if (CB.dash && CB.dash.cleanWorkspace && (CB.dash.cleanOffered ? CB.dash.cleanOffered(it.path) : key)) out.push({ label: 'Clean up…', hint: 'shows what it removes', run: () => CB.dash.cleanWorkspace(it.path) });
    // Break Up, Stacks and Walkthrough work on the workspace shown: they show it first (from Home, or
    // another workspace's menu), and the first two are offered only for the one shown, as their reads say.
    const act = CB.ws && CB.ws.active ? CB.ws.active() : null, here = !!act && (act.path === it.path || (!!act.stack && act.stack.parent === it.path));
    const onIt = fn => async () => { if (CB.direct) await CB.direct.toWorkspace(it.path); fn(); };
    const extra = [];
    if (builder && CB.breakup && CB.breakup.offered) extra.push(!here ? off('Break up changes…', 'Only for the workspace on screen') : CB.breakup.offered() ? { label: 'Break up changes…', run: onIt(() => CB.breakup.open()) } : off('Break up changes…', 'Nothing to break up here'));
    if (key && CB.stacks && CB.stacks.offered) extra.push(!here ? off('Stacks…', 'Only for the workspace on screen') : CB.stacks.offered() ? { label: 'Stacks…', run: onIt(() => CB.panes.show('stacks', 'menu')) } : off('Stacks…', 'No stack for this ticket'));
    if (CB.walk) extra.push({ label: 'Walkthrough…', run: onIt(() => CB.walk.open()) });
    if (extra.length) out.push('sep', ...extra);
    const seen = new Set(out.filter(m => m && m !== 'sep').map(labelOf).map(l => l.toLowerCase()));
    const more = [];
    for (const m of [...(CB.ws && CB.ws.menuItems ? CB.ws.menuItems(it.path) : []), ...(key && CB.dash && CB.dash.cardMenu ? CB.dash.cardMenu('t:' + key) : [])]) {
      if (m === 'sep' || (m && m.sep)) { if (more.length && more[more.length - 1] !== 'sep') more.push('sep'); continue; }
      const l = labelOf(m).toLowerCase().replace(/…$/, '');
      if (!l || [...seen].some(s => s.replace(/…$/, '') === l)) continue;
      seen.add(l);
      more.push(m);
    }
    if (more.length) out.push('sep', ...more);
    return out;
  }

  CB.shell.menus.set('agent', agentMenu);
  CB.shell.menus.set('workspace', workspaceMenu);

  head.addEventListener('click', e => {
    const it = item();
    if (!it) return;
    const nb = e.target.closest('.cnb[data-chip-step]');
    if (nb) { stepChip(it, +nb.dataset.chipStep); return; }
    if (e.target.closest('.sc')) { runChip(it, chip, primary, !!e.target.closest('.cseg')); return; }
    const b = e.target.closest('[data-wh]');
    if (!b || b.disabled) return; // an off control's click, on its icon too, does nothing
    if (b.dataset.wh === 'pause') pause(it);
    else if (b.dataset.wh === 'agent') CB.shell.menus.open('agent', b, it);
    else if (b.dataset.wh === 'more') CB.shell.menus.open('workspace', b, it, { lead: foldedTools(it) });
  });
  // stepChip moves the chip's stepper to the ask before or after (‹ ›, ← →), round the ends.
  function stepChip(it, dir) {
    if (!chip || !chip.count) return;
    askAt.set(it.path, chiputil.stepAsk(chip.count.at - 1, chip.count.of, dir));
    stepped = dir < 0 ? -1 : 1;
    render();
  }
  // openStep shows a reached stage's page: its pane in its own slot, at the size it has.
  function openStep(it, id) {
    const page = CB.panes ? stepPage(it, id) : null;
    if (!page || !CB.panes.get(page.pane)) return;
    CB.panes.show(page.pane, page.via);
  }
  const ARROWS = { ArrowLeft: -1, ArrowRight: 1 };
  head.addEventListener('keydown', e => {
    const it = item(), on = e.target.classList;
    if (!it || !on || e.metaKey || e.ctrlKey || e.altKey) return;
    const enter = e.key === 'Enter' || e.key === ' ';
    if (on.contains('sc') && ARROWS[e.key] && chip && chip.count) { e.preventDefault(); stepChip(it, ARROWS[e.key]); }
    else if (on.contains('sc') && enter) { e.preventDefault(); runChip(it, chip, primary); }
    else if (on.contains('step') && e.target.dataset.step && enter) { e.preventDefault(); openStep(it, e.target.dataset.step); }
    else if (on.contains('step') && ARROWS[e.key]) {
      const all = [...head.querySelectorAll('.wh-segs [data-step]')], to = all[all.indexOf(e.target) + ARROWS[e.key]];
      if (!to) return;
      e.preventDefault();
      for (const s of all) s.tabIndex = s === to ? 0 : -1;
      to.focus();
    }
  });
  head.addEventListener('click', e => {
    const s = e.target.closest('.stepper [data-step]'), it = item();
    if (s && it) openStep(it, s.dataset.step);
  });
  // the chip's tooltip is only what it hides: its whole text while the detail is cut or is only
  // what a longer question asks, and why it stopped
  // fitChip runs as the header is drawn and as its width changes, so the tooltip is there before any
  // hover. Where the line has the room (the title whole, the ask uncut), the ask shows its whole
  // text rather than only the sentence that asks.
  // It also places the chip: centred on the whole bar where that fits, else as near to it as the
  // left side and the tools allow, never under either.
  const CHIP_FLOOR = 120;
  // FIRST_WORD is the least of a detail worth showing: its first word, a count with its noun ("5 PRs")
  const FIRST_WORD = /^\s*(\d[\d,.]*\s+)?\S+/;
  // wordShows tells whether the detail shows at least its first word whole, before any "…": else it
  // is dropped (cd-gone), not left as a lone "…" (its words are in the tooltip then)
  function wordShows(cd) {
    const text = cd.firstChild, m = text && text.nodeType === 3 ? FIRST_WORD.exec(text.data) : null;
    if (!m || !wbutil.overflows(cd)) return true;
    const r = document.createRange();
    r.setStart(text, 0);
    r.setEnd(text, m[0].length);
    const word = r.getBoundingClientRect(), box = cd.getBoundingClientRect(), dots = parseFloat(getComputedStyle(cd).fontSize) || 12;
    return word.right + dots <= box.right - (parseFloat(getComputedStyle(cd).paddingRight) || 0) + 0.5;
  }
  let easing = null, refit = false, backWatch = null, fitted = null;
  // boxOf is the chip's box as it shows: its width, height and lead, and its group's basis (--wh-side)
  function boxOf(sc) {
    const r = sc.getBoundingClientRect(), right = sc.parentElement;
    return { w: r.width, h: r.height, also: { marginLeft: parseFloat(getComputedStyle(sc).marginLeft) || 0 }, side: right ? parseFloat(right.style.getPropertyValue('--wh-side')) || 0 : 0 };
  }

  // fitChip sets the chip's room and place (chiputil.place: the true centre, else the middle of the
  // free gap); { ease: true } eases it to a new place (a resize, the way back coming or going) from
  // the box its last fit left (fitted: by the time the header's new width is seen, the line has
  // squeezed it already), where a redraw eases it itself (easeChip). Its room is what its text needs
  // as drawn, measured with nothing squeezing it, so that the same line and text always fit the same.
  // A chip at work (CB.busy has pinned its box, or its segment's, and put its spinner in) is not
  // measured: the fit waits until the work is over (busyWait), and the chip keeps its box meanwhile.
  function fitChip({ ease = false } = {}) {
    const right = head.querySelector('.wh-right'), sc = head.querySelector('.wh-right > .sc'), cd = sc && sc.querySelector('.cd'), cw = sc && sc.querySelector('.cw'), title = head.querySelector('.wh-title');
    if (!sc || !chip) return;
    // while the chip eases to its new box, a fit waits for the end (the box it measures is moving)
    if (easing) { refit = true; return; }
    if (sc.matches('.is-busy') || sc.querySelector('.is-busy')) { busyWait(sc); return; }
    const cl = sc.querySelector('.cl'), tsep = right.querySelector('.wh-tsep');
    const was = ease && drawn ? (fitted && fitted.path === drawn.path && fitted.sc === sc ? fitted.box : boxOf(sc)) : null;
    // least is the lead that leaves the chip CLEAR after the left group (the line's own gap counts)
    const least = Math.max(0, chiputil.CLEAR - (parseFloat(getComputedStyle(line1).columnGap) || 0));
    right.style.setProperty('--wh-lead', least + 'px');
    if (cd) cd.classList.remove('cd-gone');
    if (cw) cw.classList.remove('cw-gone');
    const seg = sc.querySelector('.cseg'), act = chip.action, back = line1.querySelector(':scope > .tab-back');
    if (back) back.classList.remove('wh-back-short', 'wh-back-gone');
    sc.classList.remove('sc-tight');
    right.classList.remove('wh-fold', 'wh-offfit');
    line1.classList.remove('wh-noname');
    line1.removeAttribute('title');
    if (title) title.classList.remove('wh-gone');
    if (seg && act && seg.dataset.short) { seg.textContent = act.label; seg.title = seg.dataset.tipWas || ''; seg.removeAttribute('aria-label'); delete seg.dataset.short; delete seg.dataset.tipWas; delete seg.dataset.icon; }
    // the tools are measured unfolded (a fit at a phone's width folds them into ⋯, and the next fit, wider,
    // measured them folded: its chip's room an icon short, its detail dropped until a later fit, W118a)
    const toolsW = () => (tsep ? right.getBoundingClientRect().right - tsep.getBoundingClientRect().left + parseFloat(getComputedStyle(tsep).marginRight || 0) : 0);
    if (cd && chip.long) cd.textContent = chip.detail;
    sc.style.flexShrink = '0';
    sc.style.maxWidth = 'none';
    if (cl) cl.style.flex = 'none';
    const whole = sc.offsetWidth, label = cl ? cl.offsetWidth : 0;
    sc.style.flexShrink = '';
    sc.style.maxWidth = '';
    if (cl) cl.style.flex = '';
    const side = () => right.style.setProperty('--wh-side', Math.ceil(toolsW() + least + chiputil.CLEAR + whole - label + Math.min(label, CHIP_FLOOR)) + 'px');
    side();
    // cut: e's words pass its box by any part of a pixel (wbutil.overflows): the long detail, the
    // title, the state word and the detail, each drawn with its ellipsis for a fraction a rounded
    // scrollWidth misses
    const cut = e => !!e && wbutil.overflows(e);
    if (cd && chip.long) {
      cd.textContent = chip.long;
      if (cut(cd) || cut(title)) cd.textContent = chip.detail;
    }
    // the header's off tools (a Pause with no agent working) give way before the chip's description is
    // cut, folded into ⋯ (foldedTools), and come back once there is room (w127m: fit, not state); the
    // side is measured without them. A segment short of room takes the steps below, the fold among them
    const offFit = () => {
      if (right.classList.contains('wh-offfit') || !right.querySelector(':scope > .wh-ib:disabled:not(.is-busy, [aria-busy="true"])')) return false;
      right.classList.add('wh-offfit');
      side();
      return true;
    };
    if (cd && (cut(cd) || !wordShows(cd)) && offFit()) {
      if (chip.long) { cd.textContent = chip.long; if (cut(cd) || cut(title)) cd.textContent = chip.detail; }
    }
    // a segment is cut when its words pass its own box by any part of a pixel (its ellipsis shows for
    // a fraction scrollWidth and clientWidth round away, so the words are measured as laid out), or
    // when its box (its least width, 96px) passes the chip's, which clips it: the way back's word
    // leaves a phone's chip less than that (K1). A box past the chip's by over half a pixel is clipped
    // where it shows (w119b: 0.89px at 380 with the Tree closed passed the 1px this allowed before)
    const segCut = () => cut(seg) || seg.getBoundingClientRect().right > sc.getBoundingClientRect().right + 0.5;
    // the title is cut where a word ends (wordclip), never inside one; with no whole word that fits it
    // gives way first, whatever the chip needs, its words the line's tooltip (the K1 title ruling)
    if (title && title.getClientRects().length && window.wordclip) {
      wordclip.fit(title);
      if (title.dataset.wclip !== 'cut' && cut(title)) { title.classList.add('wh-gone'); line1.title = title.title || title.textContent; }
    }
    const gone = !!cd && !wordShows(cd);
    if (gone) cd.classList.add('cd-gone');
    // never a cut word: a segment's label with no room for the whole of it swaps to its short form
    // (chiputil.verb: "Push", "Start…") and its least width to its words' (a label with no shorter form
    // keeps its words), and a state word with no room is dropped, the dot left; the tooltips keep the
    // whole of both
    if (seg && act && segCut()) {
      const short = chiputil.verb(act.label);
      seg.dataset.short = '1';
      seg.dataset.tipWas = seg.title;
      if (short !== seg.textContent) { seg.title = act.tip && act.tip !== act.label ? `${act.label}: ${act.tip}` : act.label; seg.textContent = short; }
      // the short form still cut (a phone's header with the way back in it): the way back drops its
      // word for its arrow, its name kept in its label and tooltip; still cut, the chip draws tight
      // (its segment's padding and its clearances halved); still cut, the header's tool icons but ⋯
      // fold into ⋯, named at the top of its menu (foldedTools); still cut, the workspace's key or
      // title gives way, said in the line's tooltip and the status bar. The state's mark never gives
      // way: it is the header's one attention signal (K1 ruling)
      if (segCut() && back) back.classList.add('wh-back-short');
      if (segCut()) sc.classList.add('sc-tight');
      if (segCut()) right.classList.add('wh-fold');
      // a tool icon folded with the keyboard on it hands the focus to ⋯, where it now is
      const on = document.activeElement;
      if (on && right.contains(on) && !on.getClientRects().length) { const more = right.querySelector('[data-wh="more"]'); if (more) more.focus({ preventScroll: true }); }
      const name = line1.querySelector(':scope > .wh-key, :scope > .wh-name');
      if (segCut() && name) { line1.classList.add('wh-noname'); line1.title = name.title || name.textContent; }
      // still cut, with the Tree open: the way back gives way, the Tree's Home and rows on screen doing
      // its job (⌘[ still takes it); with the Tree closed it stays. Still cut, the segment's words give
      // way to its action's icon (chiputil.actIcon), its words its aria-label and tooltip: still one
      // click (the w119b ruling: C, then A)
      if (segCut() && back && treeOpen()) back.classList.add('wh-back-gone');
      const glyph = segCut() ? chiputil.actIcon(act, act.id === steputil.ANSWER_ASK ? C().askAction(item()).id : '') : '';
      if (glyph) { seg.dataset.icon = glyph; seg.setAttribute('aria-label', act.label); seg.title = act.tip && act.tip !== act.label ? `${act.label}: ${act.tip}` : act.label; seg.innerHTML = glyphHTML(glyph); }
    }
    // the title, fitted again at the width the steps above left it (wordclip)
    if (title && title.getClientRects().length && window.wordclip) wordclip.fit(title);
    // the state word cut by any part of a pixel ("Deci…" at 412, w119b) is dropped
    const wordGone = cut(cw);
    if (wordGone) cw.classList.add('cw-gone');
    const bar = line1.getBoundingClientRect(), from = right.getBoundingClientRect().left, width = sc.getBoundingClientRect().width;
    const prev = right.previousElementSibling, ends = prev && prev.getBoundingClientRect();
    const leftEnd = ends && ends.width ? ends.right : from, rightStart = tsep ? tsep.getBoundingClientRect().left : right.getBoundingClientRect().right;
    // the lead is at most what leaves the chip its width and its right margin: chiputil.place's middle
    // of the gap leaves less than the margin where the gap is within 32px of the chip, and the margin
    // then squeezed the chip, cutting its segment after the steps above had fitted it (K1)
    const room = rightStart - from - width - (parseFloat(getComputedStyle(sc).marginRight) || 0);
    right.style.setProperty('--wh-lead', Math.max(sc.classList.contains('sc-tight') ? Math.min(least, 4) : least, Math.min(chiputil.place(bar, leftEnd, rightStart, width) - from, room)).toFixed(2) + 'px');
    const part = !!cd && !!chip.whole && cd.textContent !== chip.long;
    // (a part the header's width hides, its container queries, is hidden as much as a cut one)
    const unseen = e => !!e && !e.getClientRects().length;
    if (chip.why || chip.tail || part || gone || wordGone || cut(cd) || unseen(cw) || (unseen(cd) && !!chip.detail) || (!cd && !!chip.detail)) sc.title = chip.tip; else sc.removeAttribute('title');
    fitted = { path: drawn && drawn.path, sc, box: boxOf(sc) };
    if (was) easeChip(was);
  }
  // glyphHTML draws a segment's icon (chiputil.actIcon): of icons.js, or one of the app's own marks
  // (chiputil.MARKS): Clean up's broom, Home's anvil
  const glyphHTML = name => (name === 'broom' ? CB.railPreview.BROOM : name === 'anvil' ? anvilutil.markHTML() : CB.icon(name, 14));
  // treeOpen tells the Tree is on screen, unfolded or folded to its rail: its Home in view
  const treeOpen = () => [...document.querySelectorAll('#wsnav [data-anvil-home]')].some(e => e.getClientRects().length > 0);
  // busyWait fits the chip once it, and its segment, are no longer at work (busy.js takes is-busy off).
  let busyWatch = null;
  function busyWait(sc) {
    if (busyWatch && busyWatch.sc === sc) return;
    if (busyWatch) busyWatch.mo.disconnect();
    const mo = new MutationObserver(() => {
      if (sc.isConnected && (sc.matches('.is-busy') || sc.querySelector('.is-busy'))) return;
      mo.disconnect();
      busyWatch = null;
      if (sc.isConnected) fitChip();
    });
    mo.observe(sc, { attributes: true, attributeFilter: ['class'], subtree: true });
    busyWatch = { sc, mo };
  }
  // easeChip grows or shrinks the chip from the width and place it had (was: its box before the
  // redraw) to the ones its new text takes, so a change of words is no jump (CB.motion.resize, its
  // width and margin together, so it grows from its centre). Where the line is full (the chip in the
  // gap between a cut title and the tools) its room is its group's basis, which eases with it, the
  // title giving way frame by frame; the chip takes no squeezing meanwhile, and starts no further in
  // than its group has room for at the first frame.
  function easeChip(was) {
    const sc = head.querySelector('.wh-right > .sc'), right = sc && sc.parentElement;
    if (!was || !sc || !(window.CB && CB.motion)) return;
    const side = parseFloat(right.style.getPropertyValue('--wh-side')) || 0, from = was.side && side && Math.abs(was.side - side) >= 0.5 ? was.side : 0;
    if (from) right.style.flexBasis = from + 'px';
    const tsep = right.querySelector('.wh-tsep'), rr = right.getBoundingClientRect();
    const tools = tsep ? rr.right - tsep.getBoundingClientRect().left : 0;
    if (from) right.style.flexBasis = '';
    const lead = Math.max(0, Math.min(was.also.marginLeft, rr.width - tools - was.w - chiputil.CLEAR));
    const a = CB.motion.resize(sc, null, { from: { w: was.w, h: was.h, also: { marginLeft: lead } }, also: ['marginLeft'], hold: { flexShrink: '0', maxWidth: 'none' } })[0];
    if (!a) return;
    if (from) CB.motion.resize(right, null, { from: { w: NaN, h: NaN, also: { flexBasis: from } }, also: ['flexBasis'] });
    easing = a;
    const end = () => { if (easing !== a) return; easing = null; if (refit) { refit = false; fitChip(); } };
    a.finished.then(end, end);
  }
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => fitChip({ ease: true })).observe(head);
  // the way back to a view is put at the left of the line by the shell, after the line is drawn
  backWatch = typeof MutationObserver === 'undefined' ? null : new MutationObserver(m => { if (m.some(r => [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === 1 && n.hasAttribute('data-back')))) fitChip({ ease: true }); });
  if (backWatch) backWatch.observe(line1, { childList: true });
  head.addEventListener('pointerenter', e => { if (e.target.classList && e.target.classList.contains('sc') && !easing) fitChip(); }, true);

  CB.inventory.addEnricher('crew', enrich);
  // message opens the message box of a workspace's agent, holding text for the user to send; fit is
  // what the header does as its width changes (its ResizeObserver): the chip fitted again, eased there.
  CB.wsHeader = { render, hasLane, ahead: aheadTo, fit: () => fitChip({ ease: true }), message: (path, text = '', opts = {}) => {
    // a pane's ask (Run QA again, Ask for follow-ups, Send to agent…) opens the one composer with
    // its words; Message agent with nothing written lands on the terminal as before
    const it = CB.inventory && CB.inventory.get(path);
    if (!it) return false;
    if (text || opts.send) openComposer(it, null, text, opts); else message(it, null);
    return true;
  } };
  // events mark the header, drawn once a frame (CB.draws, perf r33)
  const view = CB.draws ? CB.draws.surface('wsheader', render) : { mark: render };
  CB.on('workspace', aheadDone);
  CB.on('tab', aheadDone);
  for (const ev of ['inventory', 'tab', 'workspace', 'dash', 'primary', 'project', 'landing']) CB.on(ev, view.mark);

  // the switch's wait (app.js CB.switchWait, perf-r19): the loading bar (load.js) along the header's
  // foot, the top edge of the workspace it brings, until the workspace's changes are read: past
  // BAR.after from the switch, BAR.min at least, a BAR.fade fade, so a fast switch, one answered
  // within the grace or a revisit with its changes kept shows nothing. It goes when the changes land
  // or the read fails (app.js says so then, with Try again). A screen reader hears it once it shows.
  const waitWords = document.createElement('div');
  waitWords.className = 'sr-only wh-said';
  waitWords.setAttribute('role', 'status');
  head.appendChild(waitWords);
  // busy while the bar shows and the wait goes on: no longer once the changes land, though the bar
  // keeps its least time on screen
  const waitSaid = on => { head.toggleAttribute('aria-busy', on); waitWords.textContent = on ? 'Loading the workspace…' : ''; };
  function paintWait() {
    const w = CB.switchWait ? CB.switchWait() : null;
    if (!w) waitSaid(false);
    CB.load.bar(head, !!w, w ? { since: performance.now() - w.waited, told: on => { if (on) waitSaid(true); } } : undefined);
  }
  CB.on('switch-wait', paintWait);
  if (CB.prefs) CB.prefs.on('ui.order.header.right', () => render());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render); else render();
})();
