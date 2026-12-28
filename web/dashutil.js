'use strict';
// dashutil.js: pure helpers of the terminal and the board (terminal.js, dashboard.js). No DOM or
// app.js state, so the node tests load it; the browser sees it as the global dashutil. What the
// user's profile names (wbprofile: the lanes, the dev env, the ticket tool, the folders) is read
// when a helper runs, never as the script loads.

const dashutil = (() => {
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  // Session states, most urgent first: the dashboard sorts by them and a group shows its first.
  const STATES = ['waiting', 'working', 'starting', 'idle', 'exited'];
  // The states sessions show as, most worth a look first: 'turn' is an idle claude session whose
  // turn ended, which waits for the user unlike an idle shell.
  const DISPLAY_STATES = ['waiting', 'turn', 'working', 'starting', 'idle', 'exited'];
  // claude --effort levels (claude --help); no effort leaves claude's default.
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  // The review efforts a ticket session starts with, as the server takes them: auto, which leaves the
  // review to the ticket operation's judgment of the change's risk, then the levels, lightest first.
  const REVIEW_EFFORTS = ['auto', 'light', 'medium', 'high', 'max'];
  const isReviewLevel = r => REVIEW_EFFORTS.includes(r) && r !== 'auto';
  // The plan efforts a ticket session starts with, how much research its plan takes, as the server
  // takes them: auto, which leaves that to the ticket operation's judgment of the change's risk, then
  // the levels, lightest first.
  const PLAN_EFFORTS = ['auto', 'light', 'medium', 'high', 'max'];
  const isPlanLevel = p => PLAN_EFFORTS.includes(p) && p !== 'auto';
  // codex's model_reasoning_effort values; no effort leaves its config.toml's.
  const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  // Who drafts a ticket session's plan: the session itself, a Fable subagent or Codex; and the efforts
  // of each but the session, which plans at its own.
  const PLANNERS = ['session', 'fable', 'codex'];
  const PLANNER_EFFORTS = { fable: EFFORTS, codex: CODEX_EFFORTS };
  const isPlanner = p => PLANNERS.includes(p) && p !== 'session';
  // claude --model aliases (claude 2.1.301 takes these, sonnet, opus and fable also with [1m]); full
  // model names work too.
  const MODELS = ['fable', 'opus', 'sonnet', 'haiku', 'opusplan', 'best'];
  // Board columns in display order.
  const COLUMNS = ['todo', 'in-progress', 'awaiting-review', 'in-review', 'parked', 'staging', 'done'];

  const KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
  const KEY_IN_TEXT = /(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]+-[0-9]+)(?![A-Za-z0-9])/;
  const KEY_IN_PATH = /(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]+-[0-9]+)(?![A-Za-z0-9])/;
  const BROWSE = /\/browse\/([A-Za-z][A-Za-z0-9]+-[0-9]+)(?![A-Za-z0-9])/;
  const MODEL = /^[A-Za-z0-9._[\]-]{1,64}$/;
  // A no-ticket item's key: lowercase nt- and a kebab-case slug. The ledger is case-sensitive, and
  // upper case would make nt-2026 the Jira key NT-2026. Its sessions, <key>-<n> with n of up to six
  // digits, have to be tmux session names, at most 64 characters.
  const NT_KEY = /^nt-[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const MAX_NT_KEY = 64 - '-999999'.length;

  // isNoTicketKey reports whether a key names work with no Jira ticket (nt-<slug>).
  const isNoTicketKey = key => typeof key === 'string' && key.length <= MAX_NT_KEY && NT_KEY.test(key);

  // isNoTicket reports whether a board ticket is a no-ticket item: the server says so, or its key does.
  const isNoTicket = t => !!t && (t.noTicket === true || isNoTicketKey(t.key));

  // parseTicketKey takes the ticket key out of what was pasted: a no-ticket item's key as it is, else
  // the Jira key of a bare key in any case, a browse link, a board link with selectedIssue=, or
  // another Jira link whose path names an issue; null if none.
  function parseTicketKey(input) {
    const s = String(input ?? '').trim();
    if (isNoTicketKey(s)) return s;
    let url = null;
    try { if (/^https?:\/\//i.test(s)) url = new URL(s); } catch { /* not a link */ }
    if (!url) { const m = KEY_IN_TEXT.exec(s); return m ? m[1].toUpperCase() : null; }
    const sel = (url.searchParams.get('selectedIssue') || '').toUpperCase();
    if (KEY.test(sel)) return sel;
    const m = BROWSE.exec(url.pathname) || KEY_IN_PATH.exec(url.pathname);
    return m ? m[1].toUpperCase() : null;
  }

  const validModel = m => MODEL.test(m);

  // modelNote warns, without refusing it, about a model that is no alias: a typo such as 'opsu'
  // passes validModel like a full model name, and claude only says so once it runs. '' for none, an
  // alias (with or without [1m]), or a model validModel refuses anyway.
  function modelNote(model) {
    const m = String(model ?? '').trim();
    if (!m || MODELS.includes(m.replace(/\[1m\]$/i, '')) || !validModel(m)) return '';
    const known = `${MODELS.slice(0, -1).join(', ')} or ${MODELS[MODELS.length - 1]}`;
    return /^claude-/i.test(m) ? `“${m}” is not one of ${known}; as a full model name it has to match one claude knows`
      : `“${m}” is not one of ${known}; check the spelling, or use a full model name`;
  }

  // ticketOptions are a ticket session's options, each '' for its default: {review, plan, planner,
  // plannerEffort}, the review effort and the plan effort, who drafts the plan and at what effort. A
  // string stands for the review effort alone.
  function ticketOptions(opts) {
    const o = typeof opts === 'string' ? { review: opts } : opts || {};
    return { review: o.review || '', plan: o.plan || '', planner: o.planner || '', plannerEffort: o.plannerEffort || '' };
  }

  const QA_ENVS = ['sandbox', 'dev'];
  const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];
  // permissionPick is the permission mode a start's Permissions row preselects: Settings'
  // ticket_defaults.permission_mode when set, else Auto, as Settings and the server take it unset.
  const permissionPick = setting => (PERMISSION_MODES.includes(setting) ? setting : 'auto');

  // startOptions are a start's options past the efforts, each '' (repos []) for its default: the
  // repos picked, the QA env (sandbox or dev), claude's permission mode and the step to stop after.
  function startOptions(opts) {
    const o = opts || {};
    return {
      repos: [...new Set(list(o.repos).map(r => String(r).trim()).filter(Boolean))],
      qaEnv: QA_ENVS.includes(o.qaEnv) ? o.qaEnv : '',
      permissionMode: PERMISSION_MODES.includes(o.permissionMode) ? o.permissionMode : '',
      stopAfter: o.stopAfter === 'research' ? 'research' : '',
    };
  }

  // startFields are what a start sends POST /api/sessions/ticket of them, each left out at its
  // default, the repos comma-separated.
  function startFields(opts) {
    const o = startOptions(opts), out = {};
    if (o.repos.length) out.repos = o.repos.join(',');
    if (o.qaEnv) out.qaEnv = o.qaEnv;
    if (o.permissionMode) out.permissionMode = o.permissionMode;
    if (o.stopAfter) out.stopAfter = o.stopAfter;
    return out;
  }

  // startLines are the lines the server adds for them to the first message, before the extra
  // instructions (sessions.go startLines).
  function startLines(opts) {
    const o = startOptions(opts), lines = [];
    if (o.repos.length) lines.push('Repos: ' + o.repos.join(', '));
    if (o.qaEnv) lines.push('QA env: ' + o.qaEnv);
    if (o.stopAfter) lines.push('Stop after: ' + o.stopAfter);
    return lines;
  }

  // cleanBlockers reads what blocks a clean up: the dry run's "blocked by:" lines (commits no origin
  // branch has, uncommitted changes), the terminals at work (busy, as busyKillable lists them) and
  // the drafts queued for a round (queued: {round, n}). Each blocker has its fix.
  function cleanBlockers(output, { busy = [], queued = null } = {}) {
    const out = [];
    const text = String(output || '');
    const at = text.indexOf('blocked by:');
    if (at >= 0) {
      for (const line of text.slice(at + 'blocked by:'.length).split('\n')) {
        let m = line.match(/^\s+([^:]+):\s+(\d+) commit\(s\) (?:in|on) \S+ that no origin branch has/);
        if (m) { out.push({ kind: 'unpushed', repo: m[1], detail: `${m[1]}: ${m[2]} commit${m[2] === '1' ? '' : 's'} not pushed`, fix: 'Push to GitHub…' }); continue; }
        m = line.match(/^\s+([^:]+):\s+uncommitted changes in /);
        if (m) { out.push({ kind: 'unpushed', repo: m[1], detail: `${m[1]}: uncommitted changes`, fix: 'Commit…' }); continue; }
        if (/^\S/.test(line)) break;
      }
    }
    for (const b of list(busy)) out.push({ kind: 'terminal', name: b.name, detail: `terminal “${b.name}” is running`, fix: 'Stop ' + String(b.name).replace(/^.*[-·\s]/, '') });
    if (queued && +queued.n > 0) out.push({ kind: 'queued', detail: `round ${queued.round}: ${queued.n} draft${+queued.n === 1 ? '' : 's'} queued`, fix: 'Send or drop' });
    return out;
  }

  // parkedText is Park's toast, beside its Undo: what Undo restores, as it cannot start a stopped agent again.
  const parkedText = (key, from) => `Parked ${key} · Undo moves it back to ${P.statusLabel(from)}`;

  // cleanTitle is the Clean up dialog's title: the action and what it acts on.
  const cleanTitle = key => (key ? `Clean up ${key}` : 'Clean up workspace');

  // cleanLabel is the Clean up dialog's button: all it does, in sentence case. A ticket that is not
  // merged or done is marked done first (done), a move to the merged lane moves first (merge), and
  // force says it discards what blocks it.
  const cleanLabel = ({ merge = false, done = false, force = false } = {}) => {
    const first = merge ? 'Move & ' : done ? 'Mark done & ' : '', clean = force ? 'force clean up' : 'clean up';
    return first ? first + clean : clean[0].toUpperCase() + clean.slice(1);
  };

  // cleanDoneNote is the line under what goes for a ticket Clean up marks done first: why (its PRs
  // are open, or it is not merged yet), what the one action does, and what stays.
  const cleanDoneNote = t => {
    const n = openPRs(t), why = n > 1 ? `Its ${n} PRs are still open` : n === 1 ? 'Its PR is still open' : 'It is not merged yet';
    return `${why}; cleaning up marks the ticket done and removes its workspace. ${n ? `The ${n > 1 ? 'branches and the PRs' : 'branch and the PR'} stay` : 'Its unmerged branches stay'}.`;
  };

  // cleanBlockersText is the clean up dialog's line under its blockers.
  function cleanBlockersText(blockers) {
    const n = list(blockers).length;
    if (!n) return '';
    const all = n === 1 ? 'it is' : n === 2 ? 'both are' : `all ${n === 3 ? 'three' : n} are`;
    return `Clean up enables when ${all} settled · Force clean up (⋯) discards ${n === 1 ? 'it' : n === 2 ? 'both' : `all ${n === 3 ? 'three' : n}`}`;
  }

  // plannerValue says a planner as the first message and the {planner} token do: session for none,
  // else the planner, "at" its effort when one is given ('codex at xhigh').
  const plannerValue = (planner, effort = '') => (!isPlanner(planner) ? 'session' : effort ? `${planner} at ${effort}` : planner);

  // plannerEffort is the planner's effort that effort becomes for planner: none for the session, an
  // effort the planner lacks (ultra for Fable) its highest, as a switch of planner clamps it.
  function plannerEffort(planner, effort) {
    const levels = PLANNER_EFFORTS[planner];
    if (!levels || !effort) return '';
    return levels.includes(effort) ? effort : levels[levels.length - 1];
  }

  // optionLines are the lines of a ticket's first message saying its options, as the server adds them
  // (operations.go's TicketOptions.lines): the review effort, the plan effort, then the planner, each
  // other than its default, but for those the ticket prompt places itself (placed).
  function optionLines(opts, placed = () => false) {
    const o = ticketOptions(opts), lines = [];
    if (isReviewLevel(o.review) && !placed('review')) lines.push('Review effort: ' + o.review);
    if (isPlanLevel(o.plan) && !placed('plan')) lines.push('Plan effort: ' + o.plan);
    if (isPlanner(o.planner) && !placed('planner')) lines.push('Planner: ' + plannerValue(o.planner, o.plannerEffort));
    return lines;
  }

  // planFields are the plan options a start sends the server, each left out at its default: plan,
  // planner and plannerEffort, the last with a planner but the session alone.
  function planFields(opts) {
    const o = ticketOptions(opts), out = {};
    if (isPlanLevel(o.plan)) out.plan = o.plan;
    if (isPlanner(o.planner)) {
      out.planner = o.planner;
      if (o.plannerEffort) out.plannerEffort = o.plannerEffort;
    }
    return out;
  }

  // previewVars fill the tokens of what GET /api/profile previews for a key: the key, in lower case
  // too, the session id the server picks once the session starts, and the options, the review and
  // plan efforts auto and the planner session for none (opts as ticketOptions takes them).
  function previewVars(key, opts = '') {
    const o = ticketOptions(opts);
    return { key, key_lower: String(key).toLowerCase(), session_id: '<its session id>', review: o.review || 'auto', plan: o.plan || 'auto',
      planner: plannerValue(o.planner, o.plannerEffort) };
  }

  // ticketPrompt is the prompt a ticket session starts claude with, as the server words it: the
  // preview of the ticket operation for the key's kind, then the extra instructions after a blank
  // line. With a review effort alone it is the preview with one, which has its line or places it; with
  // plan options, the preview of every option, whose {options} takes the lines of the options given
  // that it does not place itself as a token (optionLines). opts are as ticketOptions takes them.
  function ticketPrompt(key, extra = '', opts = '') {
    const o = ticketOptions(opts), kind = isNoTicketKey(key) ? 'ticketStartNoTicket' : 'ticketStart';
    let msg;
    if (isPlanLevel(o.plan) || isPlanner(o.planner)) {
      const raw = (P.get().previews || {})[kind + 'Options'] || '', lines = optionLines(o, name => raw.includes(`{${name}}`));
      msg = P.preview(kind + 'Options', { ...previewVars(key, o), options: lines.length ? '\n\n' + lines.join('\n') : '' });
    } else msg = P.preview(kind + (isReviewLevel(o.review) ? 'Review' : ''), previewVars(key, o));
    const start = startLines(opts && typeof opts === 'object' ? opts : {});
    const tail = [start.join('\n'), extra.trim()].filter(Boolean).join('\n\n');
    return msg + (tail ? '\n\n' + tail : '');
  }

  const stateRank = st => { const i = STATES.indexOf(st); return i < 0 ? STATES.length : i; };

  // bestState is the most urgent of the states, '' for none.
  const bestState = states => states.reduce((best, st) => (stateRank(st) < stateRank(best) ? st : best), '');

  const isClaude = s => s.agent === 'claude' || (!s.agent && !!s.tmux && s.tmux.kind === 'claude');
  // background is the detail of an idle claude whose turn ended with work left running: a background
  // shell, or "background: 2 teammates, 1 agent" (its teammates, agents or workflows, bgagent-turn)
  const background = s => /^background[ :]/.test(String((s && s.detail) || ''));

  // displayState is the state a session shows as: 'turn' for a claude session whose turn ended (an
  // interrupted one excepted: the user stopped it), 'working' for one whose turn ended with background
  // work still running (a shell, its teammates or agents: it carries on by itself), else its state.
  // The turn's end is the agent's answer all the same: the session is idle, and Approve waits on none
  // of it (steputil.working reads the session's own state).
  const displayState = s => {
    if (!s || s.state !== 'idle' || !isClaude(s) || s.detail === 'interrupted') return (s && s.state) || '';
    return background(s) ? 'working' : 'turn';
  };
  const stateLabel = st => (st === 'turn' ? 'your turn' : st === 'waiting' ? 'asks you' : st || 'unknown');
  // leadState is the state most worth a look among sessions', '' for none: what a card, a tab's dot,
  // Today and the palette lead with, as Home places a workspace (sessutil.stateOf,
  // steputil.bucketOf). A session that asks you is first; one whose turn merely ended goes behind
  // one at work unless the workspace's step is yours (yours), where DISPLAY_STATES is the order.
  const LEAD_STATES = ['waiting', 'working', 'starting', 'turn', 'idle', 'exited'];
  const leadRank = (st, yours = false) => { const order = yours ? DISPLAY_STATES : LEAD_STATES, i = order.indexOf(st); return i < 0 ? order.length : i; };
  const leadState = (states, yours = false) => states.reduce((best, st) => (leadRank(st, yours) < leadRank(best, yours) ? st : best), '');
  // bestDisplayState is leadState by the name Today and the palette call it.
  const bestDisplayState = leadState;
  const yourStep = step => !!step && step.actor === 'you';

  const millis = t => (typeof t === 'number' ? t : Date.parse(t || ''));
  const ms = t => millis(t) || 0;

  // relTime is how long ago (or ahead) a time is in the one duration clock, paneutil.took: 'now',
  // '42s', '5m', '30h', '2d' (days from 48h); '' for no time, for the callers that add their own
  // words. ago is a moment in the one clock every view
  // speaks (TB9): paneutil.when, "5m ago", "Thu 23:20", "in 2d". paneutil loads after this file, so it
  // is looked up when ago runs.
  function relTime(t, now = Date.now()) {
    const at = millis(t);
    if (!t || Number.isNaN(at)) return '';
    const s = Math.round(Math.abs(now - at) / 1000);
    return s < 5 ? 'now' : clock().took(s * 1000);
  }

  const clock = () => (typeof paneutil !== 'undefined' ? paneutil : require('./paneutil.js'));
  const ago = (t, now = Date.now()) => (t ? clock().when(millis(t), now) : '');

  // sessionLabel names a terminal session on its tab: a claude session by its name, as the board's
  // rows do (PROJ-12-4, or PROJ-12-claude as ticket sessions were named before), another by its kind,
  // a shell by the login shell's name, numbered from the second one as the server names them
  // (<base>-sh-2 is 'sh 2').
  function sessionLabel(s) {
    const word = { shell: P.get().shell || 'shell', codex: 'codex' }[s.kind];
    if (!word) return s.name;
    const n = /-(?:sh|codex)-(\d+)$/.exec(s.name);
    return n && +n[1] > 1 ? `${word} ${n[1]}` : word;
  }

  // sessionName is the name a session's row on the board leads with: its tmux session's in
  // Workbench's terminals, else the name Claude's registry gives it; '' when neither has one (a
  // conversation that ended outside Workbench).
  const sessionName = s => (s && ((s.tmux && s.tmux.session) || s.name)) || '';

  // ownsTicket reports whether a dashboard session runs in a ticket's own tmux session, the one its
  // ticket session started in, as the server tells it: tagged with the key and the ticket role (or
  // the kind of an older Workbench), or named <KEY>-claude as ticket sessions were before.
  function ownsTicket(s, key) {
    const tm = (s && s.tmux) || {};
    return !!key && !!tm.session && tm.ticket === key && (tm.role === 'ticket' || tm.kind === 'ticket' || tm.session === key + '-claude');
  }

  // sessionKey identifies a dashboard session: its transcript id, else its tmux session.
  const sessionKey = s => s.id || (s.tmux && s.tmux.session) || s.name || String(s.pid);
  const sessionTime = s => Math.max(ms(s.lastActive), ms(s.since));
  const bySession = (a, b) => stateRank(a.state) - stateRank(b.state) || sessionTime(b) - sessionTime(a);
  const columnRank = g => {
    const i = COLUMNS.indexOf(g.ticket && g.ticket.column);
    return i >= 0 ? i : g.ticket ? COLUMNS.length : COLUMNS.length + 1; // no ticket last
  };

  function byGroup(a, b) {
    if (!a.state !== !b.state) return a.state ? -1 : 1;
    const rank = a.state ? stateRank(a.state) - stateRank(b.state) : columnRank(a) - columnRank(b);
    return rank || b.last - a.last || (a.key === null) - (b.key === null) || String(a.key).localeCompare(String(b.key));
  }

  // groupByTicket groups the dashboard's sessions by ticket: every ticket on the board with its live
  // and recorded sessions, plus a group with key null for sessions of no ticket. A group's state is
  // the most urgent of its live sessions ('' when none is live). Live groups come first, the most
  // urgent and then the most recently active first; the rest follow by board column.
  function groupByTicket(data) {
    const groups = new Map(), seen = new Set();
    const group = (key, ticket) => {
      let g = groups.get(key);
      if (!g) groups.set(key, g = { key, ticket: null, sessions: [] });
      if (ticket) g.ticket = ticket;
      return g;
    };
    const add = (g, s) => { const k = sessionKey(s); if (!seen.has(k)) { seen.add(k); g.sessions.push(s); } };
    for (const s of data.sessions || []) add(group(s.ticket || null), s);
    for (const t of data.tickets || []) { const g = group(t.key, t); for (const s of t.sessions || []) add(g, s); }
    const out = [...groups.values()];
    for (const g of out) {
      g.sessions.sort(bySession);
      g.state = bestState(g.sessions.filter(s => s.state !== 'exited').map(s => s.state));
      g.last = Math.max(ms(g.ticket && g.ticket.lastActivity), ...g.sessions.map(sessionTime));
    }
    return out.sort(byGroup);
  }

  // tmuxStates maps tmux session names to the state their dashboard sessions show as (the terminal's
  // tab dots), the one most worth a look when several sessions name the same tmux session.
  function tmuxStates(data) {
    const states = new Map();
    for (const s of allSessions(data)) {
      const name = s.tmux && s.tmux.session, st = displayState(s);
      if (name && leadRank(st) < leadRank(states.get(name))) states.set(name, st);
    }
    return states;
  }

  // chunkText splits terminal input into strings of at most max UTF-16 units, keeping surrogate
  // pairs whole, so a big paste goes out as messages under the server's size cap.
  function chunkText(s, max) {
    const out = [];
    for (let i = 0; i < s.length;) {
      let end = Math.min(s.length, i + max);
      const high = s.charCodeAt(end - 1);
      if (end < s.length && end - i > 1 && high >= 0xD800 && high <= 0xDBFF) end--;
      out.push(s.slice(i, end));
      i = end;
    }
    return out;
  }

  // backoff is the delay before reconnect attempt n (from 0): doubling from half a second to 30s.
  const backoff = n => Math.min(30000, 500 * 2 ** Math.min(n, 10));

  // ---- the board

  // The to-do lane, which the workflow names (wbprofile.laneName), and the ledger status of the work
  // waiting in it: not started, or back in the backlog.
  const TODO = 'todo';
  const PR_OPEN = 'pr-open';
  // The ledger's ticket statuses in lifecycle order, as the ticket tool's set KEY status takes them.
  const TICKET_STATUSES = [TODO, 'research', 'implementing', 'verifying', 'awaiting-review', PR_OPEN, 'in-review', 'merged', 'done', 'parked'];
  // The staged lane: the merged tickets Jira has in the workflow's staged status, between the merged
  // lane and Done, while the workflow names one. It has no ledger status of its own: the ticket stays
  // merged, and Jira's status puts it there (laneOf).
  const STAGING = 'staging';

  // jiraWorkflow is the Jira workflow of the profile: {startStatus, reopenStatus, reviewStatus,
  // mergedStatus, stagedStatus, path, pastMerged}.
  const jiraWorkflow = () => P.get().jira || {};

  // lanes are the board's lanes in display order, named as the workflow names them: the to-do lane
  // (the Jira issues to start, then the ledger's todo items), sessions of no ticket on the board, then
  // a lane per status, one for both PR statuses (pr-open is the review lane with draft PRs), and the
  // staged lane, when the workflow has one, before Done.
  const lanes = () => [{ id: TODO, name: P.laneName(TODO) }, { id: 'sessions', name: 'Sessions' },
    ...TICKET_STATUSES.filter(id => id !== TODO && id !== PR_OPEN)
      .flatMap(id => [...(id === 'done' && P.laneName(STAGING) ? [{ id: STAGING, name: P.laneName(STAGING) }] : []), { id, name: P.statusLabel(id) }])];
  const DAY = 86400000;

  const list = v => (Array.isArray(v) ? v : []);
  const isFinished = status => status === 'merged' || status === 'done';
  const sameStatus = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

  // staged reports whether a Jira status is the workflow's staged status, the staged lane's.
  const staged = jiraStatus => !!jiraWorkflow().stagedStatus && sameStatus(jiraStatus, jiraWorkflow().stagedStatus);

  // laneOf is the lane of a ticket status, and of the ticket's status in Jira (jiraStatus). todo is
  // the to-do lane's, pr-open shares the review lane, merged is the staged lane's once Jira has it in
  // the staged status; 'starting' and 'session exited' (a session Workbench launched before its
  // ticket session wrote the ledger, which starts at research, running or exited) go to Research, any
  // other status the board doesn't know to Implementing.
  function laneOf(status, jiraStatus = '') {
    if (status === PR_OPEN) return 'in-review';
    if (status === 'merged' && staged(jiraStatus)) return STAGING;
    if (TICKET_STATUSES.includes(status)) return status;
    return status === 'starting' || status === 'session exited' ? 'research' : 'implementing';
  }

  // ticketLane is a ticket's lane: laneOf its status, or that of a move taking it there, and of its
  // issue's status as the board last read it from Jira, a refresh or a move since (its jira).
  const ticketLane = (t, status = t && t.status) => laneOf(status, t && t.jira && t.jira.status);

  const pad2 = n => String(n).padStart(2, '0');
  const localDate = at => { const d = new Date(at); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

  // recentDone reports whether a finished ticket was completed within the last days: by its
  // completed date (local, as the ledger writes it), else by its last activity. A ticket with
  // neither stays on the board.
  function recentDone(t, days, now = Date.now()) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(t.completed || '')) return t.completed >= localDate(now - days * DAY);
    const at = millis(t.lastActivity || t.updated);
    return !at || now - at <= days * DAY;
  }

  // needsYou reports whether one of a ticket's sessions waits for the user.
  const needsYou = t => list(t.sessions).some(s => s && s.state === 'waiting');
  const byKey = (a, b) => String(a.key).localeCompare(String(b.key));

  // Cards keep their place while sessions work: a lane lists the tickets waiting for the user
  // first, then finished ones by completion and the others by start, newest first.
  function byTicket(lane) {
    const date = lane === 'merged' || lane === STAGING || lane === 'done' ? t => t.completed || '' : t => t.started || '';
    return (a, b) => needsYou(b) - needsYou(a) || date(b).localeCompare(date(a)) || byKey(a, b);
  }

  // byWaiting sorts the work waiting in the to-do lane newest first: by when it last changed (going
  // there stamps it), then by its start, then by key.
  const byWaiting = (a, b) => String(b.updated || '').localeCompare(String(a.updated || '')) ||
    String(b.started || '').localeCompare(String(a.started || '')) || byKey(a, b);

  const AGENTS = ['claude', 'codex', 'shell'];
  const agentRank = s => { const i = AGENTS.indexOf(s.agent); return i < 0 ? AGENTS.length : i; };
  const sessionTier = s => (s.state === 'waiting' ? 0 : s.state === 'exited' ? 2 : 1);
  const bySessionCard = (a, b) => sessionTier(a) - sessionTier(b) || agentRank(a) - agentRank(b) ||
    String(sessionKey(a)).localeCompare(String(sessionKey(b)));

  // boardLanes sorts the dashboard into lanes: {id, name, items, older}. The to-do lane holds the Jira
  // issues of data.todo whose key is not on the board, in Jira's order, then the tickets of status todo,
  // newest first, and is left out while empty with neither Jira nor the ticket tool to fill it. The
  // Sessions lane holds the sessions of no ticket on the board but those of an ask space (a PR or a
  // review space, the review board's), and is left out when it has none; the Done lane keeps the
  // tickets completed within doneDays unless showOlder, counting the rest in older, with those the server left out as completed before its own window (data.doneOlder). moves
  // maps ticket keys to the status a move is taking them to.
  function boardLanes(data, { showOlder = false, doneDays = 14, now = Date.now(), moves = new Map() } = {}) {
    const tickets = list(data && data.tickets).filter(t => t && t.key);
    const onBoard = new Set(tickets.map(t => t.key));
    const byId = new Map(lanes().map(l => [l.id, { ...l, items: [], older: 0 }]));
    const todo = byId.get(TODO), waiting = [];
    for (const i of list(data && data.todo && data.todo.issues)) if (i && i.key && !onBoard.has(i.key)) todo.items.push(i);
    for (const s of list(data && data.sessions)) if (s && !s.askspace && !(s.ticket && onBoard.has(s.ticket))) byId.get('sessions').items.push(s);
    for (const t of tickets) {
      const lane = byId.get(ticketLane(t, moves.get(t.key) || t.status));
      if (lane === todo) waiting.push(t);
      else if (lane.id === 'done' && !showOlder && !recentDone(t, doneDays, now)) lane.older++;
      else lane.items.push(t);
    }
    todo.items.push(...waiting.sort(byWaiting));
    const leftOut = +(data && data.doneOlder) || 0;
    if (!showOlder && leftOut > 0) byId.get('done').older += leftOut;
    for (const l of byId.values()) if (l !== todo) l.items.sort(l.id === 'sessions' ? bySessionCard : byTicket(l.id));
    const keep = l => l.items.length > 0 || (l.id !== 'sessions' && (l.id !== TODO || P.feature('jira') || P.feature('ticketTool')));
    return [...byId.values()].filter(keep);
  }

  // cardSessions picks the sessions a ticket card lists: the live ones, then exited ones whose tmux
  // pane is still there to resume, most urgent first; more counts those left out. An active ticket
  // whose sessions all ended outside Workbench (a reboot ends them all) lists the latest it can resume.
  // withTicketSessions puts back the sessions GET /api/dashboard names by id in its tickets (a live one
  // is sent once, at the top: perf r36) as the top-level session of that id, so each view reads
  // ticket.sessions as objects, as before. An id with no session at the top is left out. It changes
  // data in place and returns it.
  function withTicketSessions(data) {
    const byId = new Map(list(data && data.sessions).filter(s => s && s.id).map(s => [s.id, s]));
    for (const t of list(data && data.tickets)) {
      if (t && Array.isArray(t.sessions) && t.sessions.some(s => typeof s === 'string')) {
        t.sessions = t.sessions.map(s => (typeof s === 'string' ? byId.get(s) : s)).filter(Boolean);
      }
    }
    return data;
  }

  function cardSessions(t, max = 3) {
    const all = list(t.sessions).filter(Boolean);
    const rank = (a, b) => stateRank(a.state) - stateRank(b.state) || String(sessionKey(a)).localeCompare(String(sessionKey(b)));
    const rows = [...all.filter(s => s.state !== 'exited').sort(rank), ...all.filter(s => s.state === 'exited' && s.tmux && s.tmux.session).sort(rank)];
    if (!rows.length && !isFinished(t.status)) {
      const last = latest(all.filter(resumableOutside));
      if (last) rows.push(last);
    }
    return { rows: rows.slice(0, max), more: Math.max(0, rows.length - max) };
  }

  const latest = ss => ss.slice().sort((a, b) => sessionTime(b) - sessionTime(a))[0] || null;
  const hasSpace = t => !!((t.local && t.local.space) || (t.space && t.space.exists));
  const hasLive = t => list(t.sessions).some(s => s && s.state !== 'exited');

  // ticketStatus is the status a ticket's card names: the ledger's, or for a ticket Workbench
  // started a session for before the ledger had it, 'starting' while one of its sessions lives and
  // 'session exited' once none does.
  function ticketStatus(t) {
    const st = (t && t.status) || '';
    if (st !== 'starting') return st;
    return hasLive(t) ? 'starting' : 'session exited';
  }

  // openAction is what opening a ticket's card does: 'open' its workspace; 'wait' in a tab for the
  // workspace a live session of the ticket is to create; 'start' a session for an active ticket
  // with neither, as nothing would create the workspace; 'none' for a finished ticket without one.
  function openAction(t) {
    if (hasSpace(t)) return 'open';
    if (isFinished(t.status)) return 'none';
    return hasLive(t) ? 'wait' : 'start';
  }

  // paneAction is what a session's pane in Workbench's tmux offers: 'attach' while it runs; once
  // it died, 'resume' when there is a conversation to resume (the server sets resume only while the
  // transcript exists), 'restart' for a ticket session without one, else ''.
  function paneAction(s) {
    const tm = (s && s.tmux) || {};
    if (!tm.session) return '';
    if (!tm.dead) return 'attach';
    if (!isClaude(s) && tm.kind !== 'claude') return '';
    if (s.resume) return 'resume';
    return tm.role === 'ticket' && (s.ticket || tm.ticket) ? 'restart' : '';
  }

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  // resumableOutside reports an exited session with no pane in Workbench's tmux and a conversation
  // to resume, which a new terminal session can continue (POST /api/sessions/resume-claude).
  const resumableOutside = s => !!s && s.state === 'exited' && !!s.resume && !(s.tmux && s.tmux.session) && UUID.test(s.id || '');

  // projectSlug is the folder Claude Code keeps a directory's transcripts in: the path with every
  // character but a letter or digit replaced by '-'.
  const projectSlug = path => String(path || '').replace(/[^A-Za-z0-9]/g, '-');

  // sessionCwd is the directory a session ran in, where `claude --resume` finds its conversation:
  // its cwd when the server knows it, else the one of dirs its transcript is filed under; '' if none.
  function sessionCwd(s, dirs = []) {
    if (!s) return '';
    if (s.cwd) return s.cwd;
    const m = /\/([^/]+)\/[^/]+\.jsonl$/.exec((s.transcript && s.transcript.path) || '');
    return (m && dirs.find(d => d && projectSlug(d) === m[1])) || '';
  }

  const shellQuote = s => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

  // resumeLine is the command resuming a session from any terminal: its resume command, after a cd
  // into the directory it ran in when that is known; '' without one.
  function resumeLine(s, cwd) {
    if (!s || !s.resume) return '';
    return cwd ? `cd ${shellQuote(cwd)} && ${s.resume}` : s.resume;
  }

  // deadPane finds a ticket's own session (ownsTicket) once its pane died: {name, detail, resume},
  // which a new ticket session replaces, the one created last of several; null while the ticket has
  // none or one of them runs, which a start shows instead.
  function deadPane(data, key) {
    if (!data || !key) return null;
    const own = allSessions(data).filter(x => ownsTicket(x, key));
    if (!own.length || own.some(x => !x.tmux.dead)) return null;
    const s = own.reduce((a, b) => ((+b.tmux.created || 0) > (+a.tmux.created || 0) ? b : a));
    return { name: s.tmux.session, detail: s.detail || 'exited', resume: !!s.resume };
  }

  const prNumberOf = url => +((/\/pull\/(\d+)/.exec(url || '') || [])[1] || 0);

  // prChips lists a ticket's pull requests by repo: {repo, url, number, state, ci}, state and ci in
  // lower case and '' when unknown.
  function prChips(t) {
    return list(t.repos).filter(r => r && r.pr && /^https?:\/\//i.test(r.pr.url)).map(r => ({
      repo: r.name, url: r.pr.url, number: r.pr.number || prNumberOf(r.pr.url),
      state: String(r.pr.state || '').toLowerCase(), ci: r.pr.ci && r.pr.ci !== 'none' ? String(r.pr.ci).toLowerCase() : '',
    }));
  }

  // The states of a pull request that has ended, as the ledger records them; one it records with no
  // state yet was not refreshed since, as the draft PRs a partial approval opens are not.
  const PR_ENDED_STATES = ['MERGED', 'CLOSED'];
  const prEnded = r => PR_ENDED_STATES.includes(String(r.pr.state || '').toUpperCase());

  // openPRs counts a ticket's pull requests that may be open, as the ledger has them: open, or not
  // refreshed since it recorded them; endedPRs those merged or closed.
  const openPRs = t => list(t && t.repos).filter(r => r && r.pr && !prEnded(r)).length;
  const endedPRs = t => list(t && t.repos).filter(r => r && r.pr && prEnded(r)).length;

  const PR_ORDER = ['open', '', 'merged', 'closed']; // the furthest from done first, '' a state not known

  // prSummary sums up a ticket's pull requests (prChips) for its card's PR mark: {state, ci, count,
  // prs, tip}. state is the one furthest from done (PR_ORDER), draft for an open one while the
  // ticket is pr-open; ci the worst checks of the open ones, or of them all once none is open: red,
  // running, then green; tip a line per PR. null without PRs.
  function prSummary(t) {
    const prs = prChips(t || {});
    if (!prs.length) return null;
    const draft = t.status === 'pr-open', named = state => (state === 'open' && draft ? 'draft' : state);
    const state = prs.map(p => (PR_ORDER.includes(p.state) ? p.state : '')).sort((a, b) => PR_ORDER.indexOf(a) - PR_ORDER.indexOf(b))[0];
    const open = prs.filter(p => p.state === 'open'), checks = (open.length ? open : prs).map(p => p.ci);
    const tip = prs.map(p => [`${p.repo} ${p.number ? '#' + p.number : 'PR'}`, named(p.state) || 'state unknown', p.ci && 'CI ' + p.ci].filter(Boolean).join(' · ')).join('\n');
    return { state: named(state), ci: ['red', 'running', 'green'].find(c => checks.includes(c)) || '', count: prs.length, prs, tip };
  }

  // LANE_TIPS say what each lane means and who acts there, for its head's tooltip.
  const LANE_TIPS = {
    todo: 'Not started: issues assigned to you and items waiting. You start one from its card, or by dropping it on a working lane.',
    research: 'An agent reads the ticket and the code and writes a plan. You answer its questions.',
    implementing: 'An agent writes the change. You answer when it asks.',
    verifying: 'The change is built: an agent tests it and checks it against the ticket. You answer when it asks.',
    'awaiting-review': 'The agent is done and waits for you: look over the change, then open its pull requests.',
    'in-review': 'Its pull requests are open: reviewers act, and the agent answers their comments.',
    merged: 'Its pull requests merged: it waits to ship. You clean up its workspace.',
    staging: 'Shipped, as Jira says. Nothing left to do but clean up.',
    done: 'Finished and cleaned up. Older ones hide after two weeks.',
    parked: 'Set aside by you: nothing runs until you move it back.',
  };
  // laneTip is a lane's tooltip: its name, how many cards it holds, and what it means.
  const laneTip = (id, name, n) => [`${name}: ${plural(n, 'card')}`, LANE_TIPS[id]].filter(Boolean).join('\n');

  // boardEmpty reports a board with nothing on it at all: no card in any section, no epic of yours and
  // no session, once the board's data is in. A new user's board, which says what it is for instead.
  const boardEmpty = (data, sections) => !!data && list(sections).every(s => !s.count && !s.key) && !list(data.sessions).length && !list(data.tickets).length;

  // localOf is what a ticket has on disk: {space, worktrees, branches}. Without the server's local
  // field it falls back to the ticket's space and its old-style worktrees, with branches unknown.
  function localOf(t) {
    const l = t.local;
    if (l && typeof l === 'object') return { space: !!l.space, worktrees: list(l.worktrees), branches: list(l.branches) };
    return {
      space: !!(t.space && t.space.exists),
      worktrees: list(t.repos).filter(r => r && r.worktreeExists && !r.inSpace && /\/\.claude\/worktrees\//.test(r.worktree || '')).map(r => r.worktree),
      branches: [],
    };
  }

  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;

  // localSummary words a ticket's local resources for its card: {text: 'space · 4 branches', tip},
  // text '' when there are none.
  function localSummary(local) {
    const { space, worktrees, branches } = local;
    const text = [space && 'space', worktrees.length && plural(worktrees.length, 'worktree'), branches.length && plural(branches.length, 'branch', 'branches')].filter(Boolean).join(' · ');
    const tip = [space && 'The ticket\'s workspace', ...worktrees.map(w => 'Worktree ' + w), ...branches.map(b => 'Branch ' + b)].filter(Boolean).join('\n');
    return { text, tip };
  }

  const allSessions = data => [...list(data && data.sessions), ...list(data && data.tickets).flatMap(t => list(t && t.sessions))].filter(Boolean);

  // killable names the tmux sessions cleaning a ticket would kill: those tagged with its key or its
  // workspace.
  function killable(data, key, space) {
    const names = new Set();
    for (const s of allSessions(data)) {
      const tm = s.tmux;
      if (tm && tm.session && (tm.ticket === key || (space && tm.workspace === space))) names.add(tm.session);
    }
    return [...names].sort();
  }

  // busyKillable is what of those sessions (names) is at work: {name, state} of each working,
  // waiting or starting one, which killing stops halfway.
  function busyKillable(data, names) {
    const busy = new Map();
    for (const s of allSessions(data)) {
      const name = s.tmux && s.tmux.session;
      if (name && list(names).includes(name) && ['working', 'waiting', 'starting'].includes(s.state) && !busy.has(name)) busy.set(name, s.state);
    }
    return [...busy].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([name, state]) => ({ name, state }));
  }

  // resumeSession is the ticket's most recently active exited session that can be resumed, null if none.
  const resumeSession = t => latest(list(t.sessions).filter(x => x && x.resume));

  // resumeCommand is the command resuming the ticket's most recently active exited session, '' if none.
  const resumeCommand = t => (resumeSession(t) || {}).resume || '';

  const firstText = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  const sentence = s => firstText(s).replace(/[.\s]+$/, '');

  // jiraMoves sorts what a refresh did in Jira for the merged tickets and those it moved into review
  // (its jira: [{key, goal, statuses, output, error}], goal the workflow's merged or review status):
  // the issues it moved, through statuses, those it could not take to their goal, and those it changed
  // at all, one it moved part of the way among them; one there already moved nowhere.
  function jiraMoves(r) {
    const all = list(r && r.jira).filter(x => x && x.key), changed = all.filter(x => list(x.statuses).length > 1);
    return { moved: changed.filter(x => !x.error), stuck: all.filter(x => x.error), changed };
  }

  // foldWarnings folds a refresh's warnings that say the same into [{ text, n }], each where it first
  // came, n counting them: the server's own count ("… ×8") is read back, and lines it sent apart add up.
  function foldWarnings(warnings) {
    const out = [], at = new Map();
    for (const w of list(warnings)) {
      const line = typeof w === 'string' ? w.trim() : '';
      if (!line) continue;
      const m = /^([\s\S]*?) ×(\d+)$/.exec(line), counted = !!m && +m[2] > 1;
      const text = counted ? m[1] : line, n = counted ? +m[2] : 1;
      if (at.has(text)) out[at.get(text)].n += n;
      else { at.set(text, out.length); out.push({ text, n }); }
    }
    return out;
  }

  // refreshSummary is the one line a finished refresh ends with, its parts joined by " · ": the tickets
  // it moved on the Board, the issues it moved in Jira toward their goal (the merged status unless it
  // names another) and those it could not, with why, the tickets it closed out (merged and Done in
  // Jira, so cleaned up and marked done), each by name when one or two, the PRs it found, then its
  // warnings; "Up to date" when it changed nothing; or its error. Naming a ticket closed out says it
  // moved to Done. Without warnings (their banner was dismissed) it leaves the warnings out.
  function refreshSummary(r, { warnings = true } = {}) {
    if (!r) return '';
    if (r.running) return 'Refreshing…';
    if (r.error) return 'Refresh failed: ' + firstText(r.error);
    const closed = list(r.closed).filter(Boolean);
    const changed = list(r.changed).filter(c => !(c && c.to === 'done' && closed.includes(c.key)));
    const { moved, stuck } = jiraMoves(r);
    const goal = x => x.goal || jiraWorkflow().mergedStatus || '';
    const goalOf = xs => { const goals = new Set(xs.map(goal)); return goals.size === 1 && goal(xs[0]) ? ` to ${goal(xs[0])}` : ''; };
    const found = list(r.discovered).length, warned = warnings ? foldWarnings(r.warnings).length : 0;
    const parts = [];
    const named = xs => (xs.length <= 2 ? xs.map(x => x.key || x).join(', ') : String(xs.length));
    if (changed.length && changed.length <= 2) parts.push(...changed.map(c => `${c.key} ${P.statusLabel(c.from)} → ${P.statusLabel(c.to)}`));
    else if (changed.length) parts.push(`moved ${changed.length} on the Board`);
    if (moved.length) parts.push(`moved ${named(moved)} in Jira${goalOf(moved)}`);
    if (stuck.length && stuck.length <= 2) parts.push(...stuck.map(x => `${x.key} not moved in Jira${goal(x) ? ' to ' + goal(x) : ''} (${sentence(x.error)})`));
    else if (stuck.length) parts.push(`Jira could not move ${stuck.length}${goalOf(stuck)}`);
    if (closed.length) parts.push(`closed out ${named(closed)}`);
    if (found) parts.push('found ' + plural(found, 'PR'));
    const line = parts.join(' · ');
    return (line ? line.replace(/^(moved|closed|found)\b/, w => w[0].toUpperCase() + w.slice(1)) : REFRESHED_NOTHING) + (warned ? ` (${plural(warned, 'warning')})` : '');
  }
  const REFRESHED_NOTHING = 'Up to date';

  // refreshToasts reports whether a finished refresh shows its toast: one run by hand, or that this
  // page asked for while it ran (mine), always; a background one only when it moved a ticket or an
  // issue in Jira, closed one out or found a PR.
  const refreshToasts = (r, mine = false) => !!r && (mine || r.trigger !== 'auto' ||
    list(r.changed).length > 0 || jiraMoves(r).moved.length > 0 || list(r.closed).length > 0 || list(r.discovered).length > 0);

  // refreshNotice is what Dismiss keeps of a refresh's banner: {at, sig}, when the refresh finished
  // and a hash of its error and warnings.
  const refreshNotice = r => ({ at: (r && r.finishedAt) || '', sig: hash(JSON.stringify([(r && r.error) || '', list(r && r.warnings)])) });

  // bannerDismissed reports whether the banner of a finished refresh was dismissed: for one run by
  // hand, when it is the very refresh dismissed; for a background one, when its error and warnings
  // are those dismissed last, so that a lasting warning does not come back with every background
  // refresh. dismissed is what refreshNotice gave, or the finishedAt older pages kept.
  function bannerDismissed(r, dismissed) {
    const d = typeof dismissed === 'string' ? { at: dismissed, sig: '' } : dismissed || {};
    if (r && r.trigger === 'auto') return !!d.sig && d.sig === refreshNotice(r).sig;
    return !!d.at && d.at === ((r && r.finishedAt) || '');
  }

  // everyText words the background refresh's interval, in seconds: 'every 30 minutes', 'every hour'.
  function everyText(sec) {
    const s = Math.round(+sec || 0);
    if (s > 0 && s % 3600 === 0) return s === 3600 ? 'every hour' : `every ${s / 3600} hours`;
    if (s > 0 && s % 60 === 0) return `every ${s / 60} minutes`;
    return `every ${s} seconds`;
  }

  // autoCleanText says why a refresh could not close out a ticket (merged and Done in Jira), from its
  // autoClean note, as its card's flag is read out; '' for none.
  // The word the flag carries on a card, so that it is no bare glyph.
  const AUTO_CLEAN_WORD = 'auto-clean blocked';
  const autoCleanText = t => (t && t.autoClean && t.autoClean.blocked ? 'Auto-clean blocked: ' + t.autoClean.blocked : '');

  // autoCleanTip is that flag's tooltip: the whole reason, when the close-out was tried, and that the
  // next refresh tries again.
  function autoCleanTip(note, now = Date.now()) {
    const tried = ago(note && note.at, now);
    return `Auto-clean blocked: ${(note && note.blocked) || ''}\n` + (tried ? `Tried ${tried}; retried on the next refresh` : 'Retried on the next refresh');
  }

  // lastRefreshed is when PRs and Jira were last pulled: the last board refresh, else the newest
  // refresh the ticket tool recorded on a ticket; '' when never.
  function lastRefreshed(data) {
    if (data && data.refresh && data.refresh.finishedAt) return data.refresh.finishedAt;
    return list(data && data.tickets).map(t => (t && t.refreshed) || '').filter(t => millis(t)).sort((a, b) => millis(b) - millis(a))[0] || '';
  }

  // summaryCounts counts the sessions waiting for the user, the claude sessions whose turn ended and
  // those working.
  function summaryCounts(data) {
    const n = { waiting: 0, turn: 0, working: 0 };
    for (const s of list(data && data.sessions)) {
      const st = s && displayState(s);
      if (st && Object.hasOwn(n, st)) n[st]++;
    }
    return n;
  }

  // menuLeft places a menu of width w under an anchor rect: at the anchor's left, or ending at its
  // right edge when that would run off the right of a viewport vw wide; never past the margins.
  function menuLeft(rect, w, vw, margin = 8) {
    const left = rect.left + w <= vw - margin ? rect.left : rect.right - w;
    return Math.max(margin, Math.min(left, vw - margin - w));
  }

  // splitTimes separates the times (data-t values) from markup, so a re-render that only moves
  // ages along can update them in place: {shape, times}.
  function splitTimes(html) {
    const times = [];
    const shape = html.replace(/ data-t="([^"]*)"/g, (_, t) => { times.push(t); return ' data-t=""'; });
    return { shape, times };
  }

  // hash is a 32-bit FNV-1a hash of a string, in hex: cheap change detection for large strings.
  function hash(s) {
    let x = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193); }
    return (x >>> 0).toString(16).padStart(8, '0');
  }

  return {
    STATES, DISPLAY_STATES, EFFORTS, REVIEW_EFFORTS, PLAN_EFFORTS, CODEX_EFFORTS, PLANNERS, PLANNER_EFFORTS, MODELS, parseTicketKey, isNoTicketKey, isNoTicket, validModel,
    modelNote, ticketOptions, startOptions, startFields, startLines, cleanBlockers, cleanBlockersText, parkedText, cleanTitle, cleanLabel, cleanDoneNote, QA_ENVS, PERMISSION_MODES, permissionPick, plannerValue, plannerEffort, optionLines, planFields, previewVars, ticketPrompt, stateRank, bestState,
    displayState, stateLabel, bestDisplayState, leadState, leadRank, yourStep, relTime, ago, sessionLabel, sessionName, ownsTicket, groupByTicket, tmuxStates, chunkText, backoff,
    TODO, STAGING, TICKET_STATUSES, jiraWorkflow, lanes, isFinished, sameStatus, staged, laneOf, ticketLane, recentDone, needsYou, boardLanes, withTicketSessions, cardSessions, hasLive, hasSpace,
    ticketStatus, openAction, paneAction, resumableOutside, projectSlug, sessionCwd, shellQuote, resumeLine, deadPane,
    prChips, openPRs, endedPRs, prSummary, laneTip, boardEmpty, localOf, localSummary, killable, busyKillable, resumeSession, resumeCommand, jiraMoves,
    refreshSummary, foldWarnings, refreshToasts, refreshNotice, bannerDismissed, everyText, AUTO_CLEAN_WORD, autoCleanText, autoCleanTip, lastRefreshed, summaryCounts, menuLeft, splitTimes, hash,
  };
})();

// The board's drag and drop, to-do lane, hand-off, review and details drawer.
Object.assign(dashutil, (() => {
  const { TODO, STAGING, TICKET_STATUSES, previewVars, jiraWorkflow, localOf, killable, ownsTicket, openAction, ago, isNoTicket, isNoTicketKey, isFinished, hasSpace } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const firstText = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  // The lanes a to-do issue starts a ticket session from; the session shows in Research first.
  const START_LANES = ['sessions', 'research', 'implementing', 'verifying'];
  // Jira's status category of the work in progress, in review too (statusCategory.key), whose to-do
  // issues Track on board records on the board without a session.
  const IN_PROGRESS = 'indeterminate';
  // Track on board's act, a drop's and a menu's, and its name.
  const TRACK = 'track', TRACK_LABEL = 'Track on board';
  // The lanes a to-do issue in progress is tracked onto by a drop, asking for the lane's status: the
  // one it takes when no open PR of yours is found, as with PRs the server puts it in the review lane.
  const TRACK_LANES = ['awaiting-review', 'in-review'];
  const START_FIRST = 'Start it first, from its card';
  const START_FIRST_LABEL = 'Start it first';
  // A to-do issue dropped on a working lane opens Start session on it, the lane picking only the
  // button it gives the keyboard: Research only on Research, Start session elsewhere.
  const startAction = lane => (lane === 'research' ? 'research' : 'start');
  const START_LABELS = { research: 'Research only…', start: 'Start session…' };
  // The status a ticket waits in once its work is done.
  const AWAITING_REVIEW = 'awaiting-review';
  // The status a track that stopped after the ticket tool's start leaves a ticket in, which Track on
  // board takes up again.
  const TRACK_LEFT = 'research';
  // The working lanes a no-ticket item waiting in the to-do lane moves to.
  const LAUNCH_LANES = ['research', 'implementing'];
  const PARKED = 'parked', DONE = 'done', MERGED = 'merged';
  // The lanes a session card of no ticket moves between, and what a drop there does to it.
  const SESSION_DROPS = { implementing: 'restore', parked: 'park', done: 'dismiss' };
  // The statuses of a ticket whose PRs are open, which keep it out of the to-do lane as its open PRs
  // do, until the ledger records the states of its PRs, all ended.
  const PR_STATUSES = ['pr-open', 'in-review'];
  // stagingFollows says why the staged lane takes no drop: Jira puts a ticket there, and the board
  // writes nothing of it.
  const stagingFollows = () => `${P.laneName(STAGING)} follows Jira: a refresh moves a merged ticket here once Jira says so`;
  const OPEN_PRS = 'Close its open PRs first';
  // A refusing rule's lane label, short enough for a lane's head; its sentence is the head's tooltip.
  const STAGING_LABEL = 'Follows Jira', IN_REVIEW_LABEL = 'Still in review';
  const inReview = () => `Refresh, or move it out of ${P.laneName('in-review')} first`;
  // The statuses of a ticket only its sessions know of, before its ticket session wrote its ledger entry.
  const NO_ENTRY = ['starting', 'session exited'];
  // untracked reports a ticket only its sessions know of where no ticket tool keeps a ledger, which
  // so never gets an entry: its card names no status, as none will come.
  const untracked = t => !P.feature('ticketTool') && !!t && NO_ENTRY.includes(t.status);

  // The acts of a drop that the ticket tool does (POST /api/tickets/track, /status, /clean, /submit and
  // /todo, and /api/sessions/local for a launch), whose routes answer 503 while there is none.
  const TOOL_ACTS = [TRACK, 'status', 'done', 'submit', 'merge', TODO];

  // trackable reports whether Track on board takes an issue ({key, category}): a Jira issue that Jira
  // has in progress, or in review, while a ticket tool records it.
  const trackable = issue => P.feature('ticketTool') && !!issue && !!issue.key && !isNoTicketKey(issue.key) && issue.category === IN_PROGRESS;

  // bareTicket reports whether a ticket has nothing to work in: no space, worktree or session, as
  // Track on board records one. No session of its own commits its work, so no hand-off is offered.
  const bareTicket = t => !!t && !hasSpace(t) && !list(t.repos).some(r => r && r.worktree) && !list(t.sessions).length;

  // retrackable reports whether Track on board takes up a ticket on the board, as the server does one
  // a track left unfinished, stopped after the ticket tool's start: a bare Jira ticket in Research.
  const retrackable = t => P.feature('ticketTool') && bareTicket(t) && !isNoTicket(t) && t.status === TRACK_LEFT;

  // dropRule is what dropping a card ({kind: 'todo' | 'ticket' | 'session', key, status, lane, mine,
  // category, noTicket, live, bare, openPRs, endedPRs}) on a lane does: {act: 'start', action} (a to-do issue
  // the board does not track onto a working lane: Start session opens on it, action, 'research' or
  // 'start', the button the lane gives the keyboard: startAction), {act: 'track', status} (one of your to-do issues Jira has in progress onto Awaiting
  // review or the review lane: Track on board, with no session; refused for one Jira has in its To Do
  // category, which starts from its card), {act: 'status', status} (the ticket tool's set), {act:
  // 'done'} (mark done and clean up), {act: 'submit'} (an awaiting-review ticket onto the review
  // lane: commit and open draft PRs, which a bare one, with no session to do it, is moved for
  // instead), {act: 'todo'} (a ticket onto the to-do lane: the dialog sending it back there, or a toast
  // with backRule's refusal), or for a session of no ticket {act: 'park'} onto Parked, {act:
  // 'dismiss'} onto Done and {act: 'restore'} onto Implementing; null where it does nothing. A ticket
  // onto the merged lane is {act: 'merge'}: the move there & Clean Up, which moves one with nothing on
  // this machine at once (keepsNothing). A ticket only its sessions know (NO_ENTRY) has no ledger
  // entry to change. A todo item leaves the to-do lane for Parked or Done as any ticket does
  // (waitingRule) and for a working lane as a move alone. The staged lane refuses every drop of a ticket or an issue (stagingFollows), a session's being none of its business, and a ticket in it moves as one in
  // the merged lane does. Without a ticket tool a lane takes no drop the tool does (TOOL_ACTS), nor
  // says why it would refuse one: a drop starts a session or marks a session's place, and the staged
  // lane still says why it takes none.
  function dropRule(card, lane) {
    if (!card || !lane || lane === card.lane) return null;
    if (lane === STAGING) return card.kind === 'session' ? null : { act: 'status', refuse: stagingFollows(), label: STAGING_LABEL };
    if (card.lane === STAGING && lane === card.status) return null;
    const rule = laneRule(card, lane);
    return rule && TOOL_ACTS.includes(rule.act) && !P.feature('ticketTool') ? null : rule;
  }

  // laneRule is dropRule's for a lane other than the staged one, whatever the ticket tool.
  function laneRule(card, lane) {
    if (card.kind === 'todo') return START_LANES.includes(lane) ? { act: 'start', action: startAction(lane) } : TRACK_LANES.includes(lane) ? trackRule(card, lane) : null;
    if (card.kind === 'session') return Object.hasOwn(SESSION_DROPS, lane) ? { act: SESSION_DROPS[lane] } : null;
    if (card.kind !== 'ticket' || !card.status || NO_ENTRY.includes(card.status)) return null;
    if (lane === TODO) return backRule(card);
    if (lane === DONE) return { act: 'done' };
    if (card.status === TODO) return waitingRule(card, lane);
    if (lane === 'in-review' && card.status === AWAITING_REVIEW && !card.bare) return { act: 'submit' };
    if (lane === MERGED) return { act: 'merge' };
    return TICKET_STATUSES.includes(lane) ? { act: 'status', status: lane } : null;
  }

  // trackRule is what dropping a to-do card onto a lane of TRACK_LANES does: tracks one of your to-do
  // issues there once Jira has it in progress, else refuses, saying to start it. An epic's child that
  // is no to-do issue of yours is no work of yours to track, so the lane takes no drop of it.
  const trackRule = (card, lane) => (!card.mine ? null : trackable(card) ? { act: TRACK, status: lane } : { act: TRACK, refuse: START_FIRST, label: START_FIRST_LABEL });

  // backRule is what sending a ticket back to the to-do lane does: {act: 'todo'}, with refuse saying why
  // it cannot go while a PR of it may be open (its repos' in the ledger, or a status saying so while the
  // ledger records no PR ended); null for a merged or done ticket, which Clean Up suits.
  function backRule(card) {
    if (isFinished(card.status)) return null;
    if (+card.openPRs > 0) return { act: TODO, refuse: OPEN_PRS, label: OPEN_PRS };
    return PR_STATUSES.includes(card.status) && !(+card.endedPRs > 0) ? { act: TODO, refuse: inReview(), label: IN_REVIEW_LABEL } : { act: TODO };
  }

  // waitingRule is what dropping a todo item elsewhere than the to-do lane and Done does: Parked and
  // the working lanes take it, as a move and no more (a session starts from the card, never from a
  // drag); a no-ticket item goes to Research or Implementing alone. No other lane does.
  function waitingRule(card, lane) {
    if (lane === PARKED) return { act: 'status', status: lane };
    return (card.noTicket ? LAUNCH_LANES : START_LANES).includes(lane) && TICKET_STATUSES.includes(lane) ? { act: 'status', status: lane } : null;
  }

  const DROP_LABELS = {
    done: 'Mark done & clean up', merge: 'Move & clean up', submit: 'Commit & open draft PRs',
    park: 'Park', dismiss: 'Dismiss from the board', restore: 'Restore to Implementing', [TRACK]: `${TRACK_LABEL} (no session)`,
  };
  // backLabel names sending a ticket back to the to-do lane: Back to and the lane's name.
  const backLabel = () => `Back to ${P.laneName(TODO)}`;
  // dropLabel says what a drop does, for the lane it would land on (named name), or why it does
  // nothing there in a lane's few words (a rule's label, else its refuse).
  const dropLabel = (rule, name) => (rule ? (rule.refuse && (rule.label || rule.refuse)) || (rule.act === TODO ? backLabel() : rule.act === 'start' ? START_LABELS[rule.action] : DROP_LABELS[rule.act]) || `Move to ${name}` : '');

  // What POST /api/tickets/todo's refusals (409 {error, detail}) say of a ticket (key), by the first
  // line of their detail, and what to do. An open-prs detail says which PRs, or why they may be open.
  const paren = s => (s ? ` (${s})` : '');
  // The refusal of POST /api/tickets/todo for terminals at work, which only Stop ends.
  const TODO_BUSY = 'busy';
  const TODO_REFUSALS = {
    todo: key => `${key} is in ${P.laneName(TODO)} already`,
    finished: key => `${key} is merged or done: Clean up suits it, not ${backLabel()}`,
    'open-prs': (key, detail) => detail || `${key} has open PRs: close them first`,
    blocked: () => `${backLabel()} refuses until what blocks it is fixed, or Force`,
    [TODO_BUSY]: (key, detail) => `Sessions of ${key} are at work${paren(detail)}: tick Stop to end them`,
    submitting: (key, detail) => `A submit or review round of ${key} is running${paren(detail)}; try again once it is through`,
  };

  // todoProblem words why POST /api/tickets/todo refused: its 409 {error, detail}, else text.
  function todoProblem(key, j, text = '') {
    const say = j && Object.hasOwn(TODO_REFUSALS, j.error) ? TODO_REFUSALS[j.error] : null;
    if (say) return say(key, firstText(j.detail));
    return (j && j.error) || text || 'The request failed';
  }

  // todoRetry is how sending a ticket (key) back to the to-do lane takes up a run that did not go through
  // (r, the answer {status, json}) before Try Again, which waits for its dry run run again, Force and
  // Stop unticked: {why, ran, busy}. why words it: a refusal's reason (409), else where the run stopped.
  // ran says the run may have taken steps, anything but a refusal, which the dry run shows under; a
  // refusal changed nothing, and its dry run takes the old one's place. busy keeps Stop to tick after
  // terminals at work refused it.
  function todoRetry(key, r) {
    const j = (r && r.json) || {};
    if (r && r.status === 409) return { why: todoProblem(key, j), ran: false, busy: j.error === TODO_BUSY };
    const bad = list(j.steps).find(s => s && s.exitCode !== 0);
    return { why: bad ? `Stopped at ${bad.cmd} (exit ${bad.exitCode})` : `${backLabel()} failed`, ran: true, busy: false };
  }

  // reviewAside says what becomes of the review of a ticket's space (review, as the board sums it up)
  // as it goes back to the to-do lane: one with comments or a round sent is set aside in the ledger's
  // backups, its drafts never sent with it; '' for none to keep.
  function reviewAside(review) {
    const r = review || {};
    if (!(+r.open > 0 || +r.outdated > 0 || r.verdict)) return '';
    const drafts = +r.drafts > 0 ? `, its ${plural(+r.drafts, 'draft comment')} never sent with it` : '';
    return `Its review is set aside in ${P.get().dirs.tickets}/.backups${drafts}; started again, the ticket begins a new one.`;
  }

  // originKept says, when the dry run of the ticket tool's clean --reset (its output) finds origin
  // keeping branches of the ticket, that the ticket started again resumes from them; '' when it keeps
  // none.
  const originKept = output => (/^ {2}\S+: origin keeps /m.test(String(output || ''))
    ? 'Origin keeps the branches it pushed: started again, the ticket resumes from them.' : '');

  // backTail is the end of what sending a ticket back to the to-do lane does, after its Jira step: its
  // space (the docs and captures in the space's docs folder with it) removed, while the docs of the
  // docs dir stay; it shows in the to-do lane again while Jira lists its issues there, and is archived
  // while Jira is off.
  const backTail = () => `, terminals ended, space (the docs and captures in its ${P.get().spaceDocsFolder} with it) and ticket branches removed, taken off the board` +
    (P.feature('jira') ? `. It shows in ${P.laneName(TODO)} again while it is assigned to you; ` : ' and archived; ') + `its docs in ${P.get().dirs.docsLabel} stay.`;

  // todoPlan says what sending a ticket back to the to-do lane does with it (key, a no-ticket item when
  // noTicket): {text, warn, stop}. Its Jira issue as the dry run read it (jira: {status, category,
  // moves, error}; null before it answered) words the first step: back to the workflow's first reopen
  // status, already in a status of Jira's To Do category, or unread (warn); one done in Jira stops the
  // run before it changes anything, which text says and stop words for the dialog's error line. A
  // no-ticket item has no issue to move, and a workflow with no reopen status, or Jira off, leaves Jira
  // as it is.
  function todoPlan(key, { noTicket = false, jira = null } = {}) {
    const lane = P.laneName(TODO);
    if (noTicket) return { text: `Its brief stays; its space (the docs and captures in its ${P.get().spaceDocsFolder} with it), branches and sessions go; it waits in ${lane}.`, warn: '', stop: '' };
    const reopen = P.feature('jira') ? jiraWorkflow().reopenStatus || '' : '';
    if (!reopen) return { text: `Jira stays as it is${backTail()}`, warn: '', stop: '' };
    const j = jira || {}, status = String(j.status || '');
    const plan = { text: `Jira back to ${reopen}${j.moves && status ? ' from ' + status : ''}${backTail()}`, warn: '', stop: '' };
    if (j.category === DONE) {
      return { text: `Nothing changes: ${backLabel()} stops at Jira, as it never moves an issue back out of done.`, warn: '', stop: `${key} is ${status || 'done'} in Jira; ${backLabel()} does not move it back` };
    }
    if (j.error) return { ...plan, warn: `Cannot read its status in Jira: ${firstText(j.error)}. The reset tries to move it back to ${reopen} all the same.` };
    if (j.category && !j.moves) return { ...plan, text: `Jira already ${status || reopen}${backTail()}` };
    return plan;
  }

  // startTitles keeps of the summaries remembered for the to-do issues started on the board, {key:
  // {title, at}} with at in ms, those still to stand in for a title: younger than keep, of a ticket
  // the board has no title for yet (its own, or its Jira summary).
  function startTitles(saved, tickets, now = Date.now(), keep = 864e5) {
    const titled = new Set(list(tickets).filter(t => t && (t.title || (t.jira && t.jira.summary))).map(t => t.key));
    const out = {};
    for (const [key, v] of Object.entries(saved && typeof saved === 'object' ? saved : {})) {
      if (v && typeof v.title === 'string' && v.title && now - v.at < keep && !titled.has(key)) out[key] = { title: v.title, at: v.at };
    }
    return out;
  }

  // keepsNothing reports whether a ticket keeps nothing on this machine for a clean up to remove or
  // end: no space, worktree, branch or terminal. Without the server's local field nobody knows what is
  // left, so it keeps something, as far as anyone knows, for the Clean Up dialog's dry run to tell.
  function keepsNothing(t, data) {
    if (!t || !t.local || typeof t.local !== 'object') return false;
    const l = localOf(t);
    return !(l.space || l.worktrees.length || l.branches.length || killable(data, t.key, (t.space && t.space.path) || '').length);
  }

  // doneAction is what a drop on Done does with a ticket: 'mark' it done when it keeps nothing on
  // this machine (keepsNothing), else open the 'dialog' that cleans up too.
  const doneAction = (t, data) => (keepsNothing(t, data) ? 'mark' : 'dialog');

  // submitPrompt is what POST /api/tickets/submit types into a reviewed ticket's session, as the
  // server previews the approval for it.
  const submitPrompt = key => P.preview('submit', previewVars(key));

  // submitTarget is the session a submit sends a ticket's prompt to: its claude session in
  // Workbench's tmux, its own one first (ownsTicket), as {name, state, dead}; null when it has none.
  function submitTarget(data, key) {
    const all = [...list(data && data.sessions), ...list(data && data.tickets).flatMap(t => list(t && t.sessions))].filter(Boolean);
    const panes = all.filter(s => s.tmux && s.tmux.session && s.tmux.ticket === key && (s.tmux.kind === 'claude' || s.agent === 'claude'));
    const s = panes.find(x => ownsTicket(x, key)) || panes[0];
    return s ? { name: s.tmux.session, state: s.state || '', dead: !!s.tmux.dead } : null;
  }

  // submitBlocked says why the session a submit goes to (submitTarget) would refuse the request now,
  // as the server does (409 waiting or busy), and what to do instead; '' when it takes it.
  function submitBlocked(target) {
    if (!target || target.dead || !target.state || target.state === 'idle') return '';
    return target.state === 'waiting' ? `${target.name} is waiting for you: answer it before you send this.`
      : `${target.name} is ${target.state}: send this once its turn ends.`;
  }

  // submitProblem words why POST /api/tickets/submit refused: its 409 {error, detail}, else text.
  function submitProblem(key, j, text = '') {
    const why = j && j.detail ? ` (${j.detail})` : '';
    switch (j && j.error) {
      case 'busy': return `${key}'s Claude session is working${why}; send it again once its turn ends`;
      case 'waiting': return `${key}'s Claude session is waiting for you${why}; answer it first`;
      case 'external': return `${key}'s Claude session runs outside Workbench${why}; paste the prompt there yourself`;
      case 'no-session': return `${key} has no Claude session to resume`;
      case 'no-directory': return `Cannot resume ${key}'s conversation${why}`;
      case 'submitting': return `The commit and draft PR request of ${key} is on its way already`;
    }
    return (j && j.error) || text || 'The request failed';
  }

  const PRIORITIES = { highest: 'highest', blocker: 'highest', critical: 'highest', high: 'high', major: 'high', medium: 'medium', normal: 'medium', low: 'low', minor: 'low', lowest: 'lowest', trivial: 'lowest' };
  // priorityLevel maps a Jira priority name to one of five levels, '' for none it knows.
  const priorityLevel = name => PRIORITIES[String(name || '').trim().toLowerCase()] || '';

  // issueKind maps a Jira issue type to the icon it shows: story, bug, task, subtask or epic; ''.
  function issueKind(type) {
    const t = String(type || '').toLowerCase().replace(/[^a-z]/g, '');
    return ['story', 'bug', 'task', 'subtask', 'epic'].includes(t) ? t : '';
  }

  // cardKind is the icon a card shows for its issue type: issueKind's, or 'nt' for a no-ticket item,
  // which has no issue.
  const cardKind = item => (isNoTicket(item) ? 'nt' : issueKind(item && item.type));

  const LINK_PHRASES = {
    blocks: ['blocks', 'is blocked by'], cloners: ['clones', 'is cloned by'], duplicate: ['duplicates', 'is duplicated by'],
    relates: ['relates to', 'relates to'], causes: ['causes', 'is caused by'], 'problem/incident': ['causes', 'is caused by'],
  };

  // linkPhrase words an issue link ({type, direction}): Jira's link type names ('Blocks') read by
  // direction ('blocks', 'is blocked by'); any other type, a phrase already, is kept.
  function linkPhrase(l) {
    const type = String((l && l.type) || '').trim();
    const p = LINK_PHRASES[type.toLowerCase()];
    if (p) return p[/^in/i.test((l && l.direction) || '') ? 1 : 0];
    return type ? type.toLowerCase() : 'links to';
  }

  // docLabel names a ticket's Markdown file by what follows its key: PROJ-1-export-plan.md is
  // 'export-plan'.
  function docLabel(name, key) {
    const base = String(name || '').replace(/\.md$/i, '');
    const rest = key && base.startsWith(key) ? base.slice(key.length).replace(/^[-_ ]+/, '') : base;
    return rest || base;
  }

  // canReview reports whether a ticket's card offers Review: it awaits review, in a workspace on disk.
  const canReview = t => !!t && t.status === 'awaiting-review' && openAction(t) === 'open';

  // reviewChip words the review of a ticket's workspace (GET /api/dashboard's review) for its card:
  // {text, short, tone, tip}, 'Round 4 queued' while rounds wait to reach the agent (a warning once
  // one failed to go out), 'Approved' while the last round sent approved the work and nothing is open
  // since ('Approved in part' while it approved some of the work, partial), else 'Round 2 · 3
  // comments', the round and its open comments ('Round 2 · 7 comments to send' while some are drafted: the
  // number a send takes, as the header counts it); short says the same in the
  // card's footer, in words too: 'Round 4 queued' ('3 rounds queued'), 'Approved', 'Part approved', 'Round 2 · 3 open',
  // 'Round 2 · 7 to send'. null while the review holds
  // nothing.
  function reviewChip(r, now = Date.now()) {
    if (!r || typeof r !== 'object') return null;
    const VERDICT_APPROVED = 'approved';
    const round = +r.round || 1, open = +r.open || 0, drafts = +r.drafts || 0, outdated = +r.outdated || 0;
    const queued = list(r.queued).filter(n => +n > 0);
    const when = r.submitted ? ' ' + ago(r.submitted, now) : '';
    const approved = r.verdict === VERDICT_APPROVED, approval = r.partial ? 'Approved in part' : 'Approved';
    const last = approved ? approval + when : r.verdict ? 'Changes asked for' + when : '';
    const lines = [last && 'Last round: ' + last, open && plural(open, 'open comment') + (outdated ? ' on current lines' : '') + (drafts ? `, ${drafts} not sent yet` : ''),
      outdated && plural(outdated, 'outdated comment')];
    if (queued.length) {
      const rounds = queued.length === 1 ? `Round ${queued[0]}` : `Rounds ${queued.slice(0, -1).join(', ')} and ${queued[queued.length - 1]}`;
      const wait = `${rounds} ${queued.length === 1 ? 'goes' : 'go'} when the agent is idle`;
      return { text: `${rounds} queued`, short: queued.length === 1 ? `Round ${queued[0]} queued` : `${queued.length} rounds queued`, tone: r.queueError ? 'warn' : 'info',
        tip: [wait, r.queueError && 'Last try: ' + r.queueError, ...lines].filter(Boolean).join('\n') };
    }
    if (approved && !open) return { text: approval, short: r.partial ? 'Part approved' : 'Approved', tone: r.partial ? 'info' : 'ok', tip: last };
    if (!r.verdict && !open && !outdated) return null;
    // with drafts the number is what a send takes, as the header's "Send round N · n" counts it
    if (drafts) return { text: `Round ${round} · ${plural(drafts, 'comment')} to send`, short: `Round ${round} · ${drafts} to send`, tone: 'you', tip: lines.filter(Boolean).join('\n') };
    // with none, it is the last round sent, the newest the Rounds pane lists: round counts the one being drafted
    const sent = r.verdict ? Math.max(1, +r.sent || round - 1) : round;
    return { text: open ? `Round ${sent} · ${plural(open, 'comment')}` : `Round ${sent}`, short: open ? `Round ${sent} · ${open} open` : `Round ${sent}`,
      tone: 'none', tip: lines.filter(Boolean).join('\n') };
  }

  // walkNote is the note an awaiting-review ticket's card shows of the walkthrough of its workspace's
  // changes (GET /api/dashboard's walkthrough): {state, text, tip} while it is ready or being written,
  // either opening the workspace's Walkthrough tab; null otherwise, and without a workspace.
  function walkNote(t) {
    if (!t || t.status !== 'awaiting-review' || !(t.space && t.space.path)) return null;
    if (t.walkthrough === 'ready') return { state: 'ready', text: 'Walkthrough ready', tip: 'Walkthrough ready\nOpen it in its workspace\'s Walkthrough tab' };
    if (t.walkthrough === 'writing') return { state: 'writing', text: 'Writing walkthrough…', tip: 'Writing walkthrough…\nFollow it in its workspace\'s Walkthrough tab' };
    return null;
  }

  // feedbackOf is a ticket's review feedback in GET /api/tickets/docs, a file per round sent back for
  // changes, the latest round first.
  const feedbackOf = docs => list(docs && docs.feedback).filter(d => d && typeof d.markdown === 'string').sort((a, b) => (+b.round || 0) - (+a.round || 0));

  // feedbackLabel names a feedback file by its round: 'Round 2'.
  const feedbackLabel = d => (d && +d.round > 0 ? `Round ${+d.round}` : String((d && d.name) || ''));

  // qaOf is a ticket's QA reports in GET /api/tickets/docs, <KEY>-qa-<N>.md, a file per QA run its
  // session saved, the latest run first.
  const qaOf = docs => list(docs && docs.qa).filter(d => d && typeof d.markdown === 'string').sort((a, b) => (+b.round || 0) - (+a.round || 0));

  // qaLabel names a QA report by its run: 'QA 2'.
  const qaLabel = d => (d && +d.round > 0 ? `QA ${+d.round}` : String((d && d.name) || ''));

  return {
    START_LANES, startAction, stagingFollows, backLabel, TRACK, TRACK_LABEL, TRACK_LEFT, trackable, bareTicket, retrackable, untracked, dropRule, dropLabel, startTitles, keepsNothing, doneAction,
    submitPrompt, submitTarget, submitBlocked, submitProblem, todoProblem, todoRetry, todoPlan, reviewAside, originKept, priorityLevel, issueKind,
    cardKind, linkPhrase, docLabel, canReview, reviewChip, walkNote, feedbackOf, feedbackLabel, qaOf, qaLabel,
  };
})());

// No-ticket items: work that goes through the ticket lifecycle with no Jira issue, keyed nt-<slug>,
// whose brief (<key>-brief.md in the docs dir: title, acceptance criteria R-01…, guidance) stands in
// for the issue. The New Ticket Session dialog creates them through POST /api/sessions/local.
Object.assign(dashutil, (() => {
  const { TODO, isNoTicket, isNoTicketKey, validModel, hasLive, EFFORTS, REVIEW_EFFORTS, PLAN_EFFORTS, PLANNERS, PLANNER_EFFORTS, planFields } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  // The statuses of a no-ticket item waiting for its session, which moves it to research once it starts.
  const WAITING = [TODO, 'parked'];
  // The lane a no-ticket item launched with no lane named starts in, as the ticket tool's start begins
  // there.
  const LAUNCH_LANE = 'research';
  // What POST /api/sessions/local takes: a title of 1-200 characters, at most 30 criteria of at most
  // 500 characters each, and guidance of at most 16 KiB.
  const MAX_TITLE = 200, MAX_CRITERIA = 30, MAX_CRITERION = 500, MAX_GUIDANCE = 16 << 10, MAX_SLUG = 40;
  const chars = s => [...s].length;
  const utf8 = s => new TextEncoder().encode(s).length;

  // noTicketSlug is the kebab-case of a title that a new item's key is made of, as the server
  // (local.go) makes it: the letters translit (web/translit.json) knows spelled in ASCII, lower case,
  // each run of characters other than a-z and 0-9 one '-', at most 40 characters, cut after a word
  // unless that loses over half of it. A title that starts nt- loses that, so no key reads nt-nt-.
  // 'item' stands in for a title without any, and goes before one of digits only, whose key would be
  // Jira-shaped.
  function noTicketSlug(title, translit = {}) {
    let s = Array.from(String(title ?? ''), c => translit[c] ?? c).join('').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(nt-)+/, '');
    if (s.length > MAX_SLUG) {
      let cut = s.slice(0, MAX_SLUG);
      const i = cut.lastIndexOf('-');
      if (s[MAX_SLUG] !== '-' && i >= MAX_SLUG / 2) cut = cut.slice(0, i);
      s = cut.replace(/-+$/, '');
    }
    if (!s) return 'item';
    return /^[0-9]+$/.test(s) ? 'item-' + s.slice(0, MAX_SLUG - 'item-'.length) : s;
  }

  // noTicketKey is the key a new item of this title gets: nt-<slug>, or with -2, -3… while taken has
  // it. The server decides, so this is a preview.
  function noTicketKey(title, taken = new Set(), translit = {}) {
    const key = 'nt-' + noTicketSlug(title, translit);
    let n = 1;
    while (taken.has(n === 1 ? key : `${key}-${n}`)) n++;
    return n === 1 ? key : `${key}-${n}`;
  }

  // boardKeys is the keys the board knows: its tickets' and its sessions'.
  const boardKeys = data => new Set([...list(data && data.tickets).map(t => t && t.key), ...list(data && data.sessions).map(s => s && s.ticket)].filter(Boolean));

  // CRITERION_MARKER is what a pasted criterion may start with: a list marker, a checkbox, an R-xx
  // label, or some of them. It takes off at least what the server's criterionMarker (local.go) does,
  // so the server finds nothing more to take off the lines sent.
  const CRITERION_MARKER = /^(?:[-*+•]\s+|\d{1,3}[.)]\s+)?(?:\[[ xX]\]\s+)?(?:(?:[Rr]-?\d{1,3}\s*[:.)]|R-\d{1,3}\b)\s*)?/;

  // criteriaLines turns the dialog's acceptance criteria, one per line, into the list the brief
  // numbers R-01, R-02…: runs of white space made one space, blank lines dropped, and the markers of
  // a pasted list taken off until none is left.
  function criteriaLines(text) {
    const out = [];
    for (const raw of String(text ?? '').split(/\r\n|\r|\n/)) {
      let line = raw.split(/\s+/).filter(Boolean).join(' '), before;
      do { before = line; line = line.replace(CRITERION_MARKER, '').trim(); } while (line && line !== before);
      if (line) out.push(line);
    }
    return out;
  }

  // criterionId is the id the brief gives the criterion at index i: R-01, R-02…
  const criterionId = i => 'R-' + String(i + 1).padStart(2, '0');

  // noTicketProblem checks a new item ({title, criteria, guidance, model, review, plan, planner,
  // plannerEffort}) as the server does: {field, message} of the first problem, null when there is none.
  function noTicketProblem({ title = '', criteria = [], guidance = '', model = '', review = '', plan = '', planner = '', plannerEffort = '' }) {
    const t = String(title).trim();
    if (!t) return { field: 'title', message: 'Give the work a title' };
    if (chars(t) > MAX_TITLE) return { field: 'title', message: `A title has at most ${MAX_TITLE} characters` };
    if (criteria.length > MAX_CRITERIA) return { field: 'criteria', message: `At most ${MAX_CRITERIA} acceptance criteria; this is ${criteria.length}` };
    const long = criteria.findIndex(c => chars(c) > MAX_CRITERION);
    if (long >= 0) return { field: 'criteria', message: `${criterionId(long)} is longer than ${MAX_CRITERION} characters` };
    if (utf8(String(guidance)) > MAX_GUIDANCE) return { field: 'guidance', message: 'The guidance has at most 16 KiB' };
    if (model && !validModel(model)) return { field: 'model', message: 'A model is an alias such as opus, or a full model name' };
    if (review && !REVIEW_EFFORTS.includes(review)) return { field: 'review', message: `A review effort is one of ${REVIEW_EFFORTS.join(', ')}` };
    if (plan && !PLAN_EFFORTS.includes(plan)) return { field: 'plan', message: `A plan effort is one of ${PLAN_EFFORTS.join(', ')}` };
    if (planner && !PLANNERS.includes(planner)) return { field: 'planner', message: `A planner is one of ${PLANNERS.join(', ')}` };
    if (plannerEffort && !PLANNER_EFFORTS[planner]) return { field: 'plannerEffort', message: 'A planner effort takes a planner, fable or codex: the session plans at its own effort' };
    if (plannerEffort && !PLANNER_EFFORTS[planner].includes(plannerEffort)) {
      return { field: 'plannerEffort', message: `A ${planner} effort is one of ${PLANNER_EFFORTS[planner].join(', ')}` };
    }
    return null;
  }

  // localRequest is the body of POST /api/sessions/local for a new item, but for the terminal size:
  // a review or plan effort of auto goes as none, which it is, and so does the session as planner
  // (planFields).
  function localRequest({ title, criteria, guidance, model, effort, review, plan, planner, plannerEffort, start }) {
    const body = { title: String(title).trim(), acs: list(criteria), guidance: String(guidance || ''), start: start !== false };
    if (model) body.model = model;
    if (effort) body.effort = effort;
    if (review && review !== 'auto') body.review = review;
    return { ...body, ...planFields({ plan, planner, plannerEffort }) };
  }

  // The details drawer's tabs: a Jira ticket's, a no-ticket item's, whose brief takes the place of the
  // Jira details and which has no Jira comments, and an epic's, its children first. Docked beside a
  // workspace (docked: the right panel's Ticket tab), the details leave the plans to the Plan tab
  // there.
  const PLANS_TAB = 'plans', PRS_TAB = 'prs';
  const TICKET_TABS = [['details', 'Details'], ['handoff', 'Hand-off'], [PLANS_TAB, 'Plans'], ['comments', 'Comments']];
  const BRIEF_TABS = [['brief', 'Brief'], ['handoff', 'Hand-off'], [PLANS_TAB, 'Plans']];
  const EPIC_TABS = [['children', 'Children'], ...TICKET_TABS];
  // prs is how many pull requests the view lists: with some, a PRs tab follows the first tab, so that
  // they show once, under the tabs.
  function drawerTabs(noTicket, epic = false, docked = false, prs = 0) {
    const base = noTicket ? BRIEF_TABS : epic ? EPIC_TABS : TICKET_TABS;
    const tabs = docked ? base.filter(([id]) => id !== PLANS_TAB) : base;
    const first = tabs.findIndex(([id]) => id === 'details' || id === 'brief');
    return prs > 0 ? [...tabs.slice(0, first + 1), [PRS_TAB, 'PRs'], ...tabs.slice(first + 1)] : tabs;
  }

  // headStatus is the status a details view's header shows, once: the lane the ledger has the ticket
  // in (ledger, its label), and Jira's status only where it says something else: not the lane's name,
  // and not the status of the workflow the lane stands for (goal, the stage over the lane). Jira's alone for an issue
  // the board does not track.
  function headStatus(ledger, jira, goal = '') {
    const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    return { ledger: ledger || '', jira: jira && norm(jira) !== norm(ledger) && norm(jira) !== norm(goal) ? jira : '' };
  }

  // drawerTab is the tab of tabs to show for the one asked for, maybe the other kind of drawer's:
  // itself when there, else the first, for which Details and Brief stand in for each other.
  const drawerTab = (tabs, want) => (tabs.some(([id]) => id === want) ? want : tabs[0][0]);

  const briefName = key => key + '-brief.md';

  // briefPath is a no-ticket item's brief as tips name it: <key>-brief.md in the docs dir, after the
  // dir's own name.
  const briefPath = key => `${P.get().dirs.docsName}/${briefName(key)}`;

  // briefOf is a no-ticket item's brief in GET /api/tickets/docs: its brief, else (a server that
  // lists it with the plans) the plan <key>-brief.md; null when there is none.
  function briefOf(docs, key) {
    if (!docs || !isNoTicketKey(key)) return null;
    if (docs.brief && typeof docs.brief.markdown === 'string') return docs.brief;
    return list(docs.plans).find(p => p && p.name === briefName(key)) || null;
  }

  // plansOf is a ticket's plans; a no-ticket item's brief, should the server list it, is not one.
  const plansOf = (docs, key) => list(docs && docs.plans).filter(p => p && !(isNoTicketKey(key) && p.name === briefName(key)));

  // briefOptions is the model, effort, review effort, plan effort and planner a brief's last ## Options
  // section names, as local.go's briefOptions reads them: '' for each it leaves out or names a value
  // claude would refuse, and for a planner, "codex at xhigh", unknown or at an effort it lacks.
  function briefOptions(md) {
    const opts = { model: '', effort: '', review: '', plan: '', planner: '', plannerEffort: '' };
    const lines = String(md || '').split('\n'), start = lines.map(l => l.trim()).lastIndexOf('## Options');
    if (start < 0) return opts;
    for (const line of lines.slice(start + 1)) {
      if (line.startsWith('#')) break;
      const m = /^(?:- )?([^:]*):(.*)$/.exec(line.trim());
      if (!m) continue;
      const name = m[1].trim().toLowerCase(), value = m[2].trim().replace(/^`+|`+$/g, '');
      if (name === 'model' && validModel(value)) opts.model = value;
      else if (name === 'effort' && EFFORTS.includes(value.toLowerCase())) opts.effort = value.toLowerCase();
      else if (name === 'review effort' && REVIEW_EFFORTS.includes(value.toLowerCase())) opts.review = value.toLowerCase();
      else if (name === 'plan effort' && PLAN_EFFORTS.includes(value.toLowerCase())) opts.plan = value.toLowerCase();
      else if (name === 'planner') {
        const v = value.toLowerCase(), at = v.indexOf(' at ');
        const [planner, effort] = at < 0 ? [v, ''] : [v.slice(0, at).trim(), v.slice(at + 4).trim()];
        if (PLANNERS.includes(planner) && (!effort || (PLANNER_EFFORTS[planner] || []).includes(effort))) [opts.planner, opts.plannerEffort] = [planner, effort];
      }
    }
    return opts;
  }

  // launchLane is the lane the New Ticket Session dialog moves a ticket to once it started its
  // session, opened on a card with nothing to open or by Start Session…: Research for a no-ticket item
  // waiting in the to-do lane or Parked with no live session, while a ticket tool moves it; '' for a
  // ticket whose session starts where it is.
  const launchLane = t => (P.feature('ticketTool') && isNoTicket(t) && WAITING.includes(t.status) && !hasLive(t) ? LAUNCH_LANE : '');

  // briefTitle is a brief's title, its first '# ' heading; '' when it has none.
  function briefTitle(md) {
    const m = /^#[ \t]+(.*?)[ \t#]*$/m.exec(String(md || ''));
    return m ? m[1].trim() : '';
  }

  // briefFields is what a brief, as local.go's briefMarkdown writes one, was made of: its title, its
  // acceptance criteria without their R-xx labels, and its guidance, up to its last ## Options.
  function briefFields(md) {
    const lines = String(md || '').split(/\r\n|\r|\n/), at = h => lines.findIndex(l => l.trim() === h);
    const acs = at('## Acceptance criteria'), guide = at('## Guidance'), opts = lines.map(l => l.trim()).lastIndexOf('## Options');
    const criteria = acs < 0 ? [] : lines.slice(acs + 1, guide > acs ? guide : undefined)
      .map(l => /^- R-\d+:\s*(.*)$/.exec(l.trim())).filter(Boolean).map(m => m[1]);
    const guidance = guide < 0 ? '' : lines.slice(guide + 1, opts > guide ? opts : undefined).join('\n').replace(/^\s*\n/, '').trimEnd();
    return { title: briefTitle(md), criteria, guidance };
  }

  return {
    NO_TICKET_LIMITS: { title: MAX_TITLE, criteria: MAX_CRITERIA, criterion: MAX_CRITERION, guidance: MAX_GUIDANCE },
    noTicketSlug, noTicketKey, boardKeys, criteriaLines, criterionId, noTicketProblem, localRequest, drawerTabs, drawerTab, headStatus,
    briefPath, briefOf, plansOf, briefTitle, briefOptions, briefFields, launchLane,
  };
})());

// The session panel (a session's host, conversation and the PRs it mentions) and the pull request
// rows it shares with the details drawer: GET /api/prs, /api/sessions/transcript and the dashboard's
// session host.
Object.assign(dashutil, (() => {
  const { shellQuote, hash } = dashutil;
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  // A pull request's web address, https://<host>/<owner>/<repo>/pull/<n>, as GET /api/prs takes it.
  const PR_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)$/;
  const MAX_PRS = 20; // what GET /api/prs takes at once, and the most a section lists

  const isPRURL = u => typeof u === 'string' && PR_URL.test(u);

  // prRef names a pull request by its address: {owner, repo, number}, empty for another address.
  function prRef(url) {
    const m = PR_URL.exec(url || '');
    return m ? { owner: m[1], repo: m[2], number: +m[3] } : { owner: '', repo: '', number: 0 };
  }

  // prURLsOf lists the pull requests the ledger recorded for a ticket's repos, once each.
  function prURLsOf(t) {
    const out = [];
    for (const r of list(t && t.repos)) {
      const u = r && r.pr && r.pr.url;
      if (isPRURL(u) && !out.includes(u)) out.push(u);
    }
    return out;
  }

  // mentionedPRs merges lists of pull requests, keeping their order, once each and at most MAX_PRS:
  // a session's are those its transcript mentions, the latest first, then those Claude linked.
  function mentionedPRs(...lists) {
    const out = [];
    for (const l of lists) for (const u of list(l)) if (isPRURL(u) && !out.includes(u) && out.length < MAX_PRS) out.push(u);
    return out;
  }

  // prState is a pull request's state chip: {key, label}, key draft, open, merged or closed, or
  // empty when unknown.
  function prState(pr) {
    switch (String((pr && pr.state) || '').toUpperCase()) {
      case 'OPEN': return pr.draft ? { key: 'draft', label: 'Draft' } : { key: 'open', label: 'Open' };
      case 'MERGED': return { key: 'merged', label: 'Merged' };
      case 'CLOSED': return { key: 'closed', label: 'Closed' };
    }
    return { key: '', label: '' };
  }

  const names = xs => list(xs).filter(Boolean).join(', ');

  // reviewSummary says where a pull request's review stands: {text, tone}, tone ok once approved,
  // bad when changes were requested, warn while a review it needs is missing, '' otherwise. A repo
  // that requires no review has no decision; what the reviewers said then speaks for it.
  function reviewSummary(pr) {
    const approved = list(pr && pr.approvedBy), changes = list(pr && pr.changesRequestedBy), asked = list(pr && pr.reviewRequested);
    const decision = (pr && pr.reviewDecision) || (changes.length ? 'CHANGES_REQUESTED' : approved.length ? 'APPROVED' : '');
    switch (decision) {
      case 'CHANGES_REQUESTED':
        return { text: (changes.length ? `Changes requested by ${names(changes)}` : 'Changes requested') + (approved.length ? `, approved by ${names(approved)}` : ''), tone: 'bad' };
      case 'APPROVED':
        return { text: (approved.length ? `Approved by ${names(approved)}` : 'Approved') + (asked.length ? `, waiting for ${names(asked)}` : ''), tone: 'ok' };
      case 'REVIEW_REQUIRED':
        return { text: 'Review required' + (asked.length ? ` from ${names(asked)}` : ''), tone: 'warn' };
    }
    return { text: asked.length ? `Review requested from ${names(asked)}` : '', tone: '' };
  }

  const people = ps => list(ps).filter(p => p && p.login).map(p => p.login + (p.bot ? ' (bot)' : ''));

  // commentSummary counts a pull request's comments and names who wrote them, bots marked:
  // '3 comments: alice, github-actions (bot)'; '' for none.
  function commentSummary(pr) {
    const c = (pr && pr.comments) || {}, n = +c.count || 0, who = people(c.authors);
    return n ? plural(n, 'comment') + (who.length ? ': ' + who.join(', ') : '') : '';
  }

  // threadSummary counts a pull request's unresolved review threads and names who started them;
  // '' when none is unresolved.
  function threadSummary(pr) {
    const t = (pr && pr.threads) || {}, n = +t.unresolved || 0, who = people(t.authors);
    return n ? plural(n, 'unresolved thread') + (who.length ? ': ' + who.join(', ') : '') : '';
  }

  const CHECKS = { green: 'CI passing', red: 'CI failing', running: 'CI running', none: 'No CI' };
  // checksText words a pull request's checks, green, red, running or none.
  const checksText = c => CHECKS[c] || '';

  // diffStat is a pull request's size, '+120 −34'; '' before it was fetched.
  const diffStat = pr => (pr && typeof pr.additions === 'number' && typeof pr.deletions === 'number' ? `+${pr.additions} −${pr.deletions}` : '');

  // hasConversation reports a claude session whose conversation has an id a transcript is named by.
  const hasConversation = s => !!s && (s.agent === 'claude' || !s.agent) && UUID.test(s.id || '');

  // outsideTerminals reports a claude session no terminal of Workbench's runs: one started in
  // another terminal app, or one that ended there. Its card opens the session panel.
  const outsideTerminals = s => hasConversation(s) && !(s.tmux && s.tmux.session);

  // hostLabel names where a session runs, 'GoLand · ttys026'; '' when unknown.
  const hostLabel = h => (h ? [h.app, h.tty].filter(Boolean).join(' · ') : '');

  // focusLabel is the Show in button of a session's host: '' when Show in can do nothing there.
  const focusLabel = h => (h && h.app && (h.focus === 'exact' || h.focus === 'app') ? `Show in ${h.app}` : '');

  // resumeCommandOf is the command continuing a session's conversation from any terminal: its resume
  // command once it exited, else claude --resume <id>, after a cd into its directory when known; ''
  // for a session without a conversation.
  function resumeCommandOf(s, cwd) {
    if (!hasConversation(s)) return '';
    const cmd = s.resume || `claude --resume ${s.id}`;
    return cwd ? `cd ${shellQuote(cwd)} && ${cmd}` : cmd;
  }

  // toolName is a tool call's name as the panel shows it: an MCP tool's own name, without its server.
  function toolName(name) {
    const m = /^mcp__.+?__(.+)$/.exec(name || '');
    return m ? m[1] : String(name || '');
  }

  // messageKeys keys a conversation's messages for patching the panel's list: a key stays while its
  // message does, and changes once the message does (a reply calling another tool).
  function messageKeys(msgs) {
    const seen = new Map();
    return list(msgs).map(m => {
      const base = [m.role, m.at, hash(String(m.text || '') + '\u0000' + list(m.tools).map(t => t.name + ' ' + t.detail).join('\n') + '\u0000' + (m.toolsMore || 0))].join('|');
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      return n > 1 ? `${base}#${n}` : base;
    });
  }

  // transcriptParams asks GET /api/sessions/transcript for a session's conversation: with what was
  // read last (conv), unless fresh, the server answers unchanged while the transcript is.
  function transcriptParams(id, conv, limit, fresh = false) {
    const p = { id, limit };
    if (conv && !fresh && conv.modified) Object.assign(p, { size: conv.size, modified: conv.modified });
    return p;
  }

  return {
    MAX_PRS, isPRURL, prRef, prURLsOf, mentionedPRs, prState, reviewSummary, commentSummary, threadSummary, checksText, diffStat,
    hasConversation, outsideTerminals, hostLabel, focusLabel, resumeCommandOf, toolName, messageKeys, transcriptParams,
  };
})());

// What a session offers, by where its conversation runs: Attach and Resume, which open its
// workspace and show its terminal there; Details for a claude running outside Workbench's
// terminals; moving a conversation into its ticket's workspace with Claude Code's /cd (POST
// /api/sessions/move); and Create workspace for one of no ticket (POST /api/sessions/workspace). A
// ticket card's session mark lists its sessions with what each offers.
Object.assign(dashutil, (() => {
  const { paneAction, resumableOutside, hasConversation, outsideTerminals, displayState, leadState, leadRank, yourStep, sessionName, parseTicketKey, cardSessions } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const DEFAULT_BASE = 'origin/main'; // what the ticket tool's space starts a workspace from without --base
  // A base the ticket tool's space --base takes here: a branch, or a remote's, as the server checks it.
  const BASE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
  const MAX_TITLE = 200;

  // rowAction is what a session's row offers first: for a pane of Workbench's what paneAction says
  // ('attach'; 'resume' it in place once its claude exited; 'restart' a ticket session that exited
  // before its first prompt), 'resume-new' for a conversation that ended with no terminal, resumed in
  // a new one, 'details' for a claude running outside Workbench's terminals, which resuming here
  // would put a second claude on, and '' for nothing.
  function rowAction(s) {
    const act = paneAction(s);
    if (act) return act;
    if (resumableOutside(s)) return 'resume-new';
    return outsideTerminals(s) && s.state !== 'exited' ? 'details' : '';
  }

  // sessionActs is what a session's row offers (rowAction), as acts the first of which a click on it
  // does: Details for a claude outside Workbench's terminals too, or for any conversation whose row
  // offers nothing else.
  function sessionActs(s) {
    const act = rowAction(s), acts = act && act !== 'details' ? [act] : [];
    if (outsideTerminals(s) || (!acts.length && hasConversation(s))) acts.push('details');
    return acts;
  }

  // sessionBadge is the session mark of a ticket's card, {state, count}: the display state most worth
  // a look of the sessions the card lists (cardSessions: the live ones, those whose pane is left to
  // resume in, or the latest to resume of an active ticket) and how many they are; null for none.
  // The state is the one the card leads with (leadState): yours says its workspace's step is yours.
  function sessionBadge(t, { yours = false } = {}) {
    const { rows } = cardSessions(t || {}, Infinity);
    return rows.length ? { state: leadState(rows.map(displayState), yours), count: rows.length } : null;
  }

  // sessionMenu is the mark's menu: {items, more}, the first max of those sessions by the state they
  // show as, the one the mark shows first, each {s, name, state, acts} (sessionActs), and how many it
  // leaves out.
  function sessionMenu(t, max = 8, { yours = false } = {}) {
    const rows = cardSessions(t || {}, Infinity).rows.sort((a, b) => leadRank(displayState(a), yours) - leadRank(displayState(b), yours));
    return { items: rows.slice(0, max).map(s => ({ s, name: sessionName(s), state: displayState(s), acts: sessionActs(s) })), more: Math.max(0, rows.length - max) };
  }

  // placeOf names where a session's terminal shows: its ticket, else its workspace's directory.
  function placeOf(s, t) {
    const key = (t && t.key) || (s && (s.ticket || (s.tmux && s.tmux.ticket)));
    if (key) return key;
    const ws = (s && ((s.tmux && s.tmux.workspace) || s.workspace)) || '';
    return ws.slice(ws.lastIndexOf('/') + 1);
  }

  // attachTip and resumeTip say what Attach and Resume on a session of ticket t do.
  const attachTip = (s, t) => { const p = placeOf(s, t); return p ? `Open ${p} and its terminal` : 'Show its terminal'; };
  const resumeTip = (s, t) => { const p = placeOf(s, t); return p ? `Resume this conversation in ${p}'s terminal` : 'Resume this conversation in a terminal'; };

  // moveKind is how a session's conversation moves into a workspace: 'type' /cd into its claude in
  // Workbench's terminal, 'resume' it first (in its dead pane, or in a new terminal for one that
  // ended with none) and type it then, or 'outside' for a claude running outside Workbench's
  // terminals, which nothing can be typed into; '' for a session without a conversation to move.
  function moveKind(s) {
    if (!hasConversation(s)) return '';
    const tm = s.tmux || {};
    if (tm.session) return !tm.dead ? 'type' : s.resume ? 'resume' : '';
    if (s.state !== 'exited') return 'outside';
    return s.resume ? 'resume' : '';
  }

  const within = (dir, path) => !!dir && !!path && (path === dir || path.startsWith(dir.replace(/\/+$/, '') + '/'));
  const spaceOf = t => (t && t.space && t.space.path && ((t.local && t.local.space) || t.space.exists) ? t.space.path : '');

  // moveOffer reports whether a session of ticket t offers to move into the ticket's workspace: one
  // whose conversation can move (moveKind) and lives outside that workspace, which exists.
  function moveOffer(s, t) {
    const space = spaceOf(t);
    return !!space && !!moveKind(s) && !!s.cwd && !within(space, s.cwd);
  }

  // createOffer reports whether a session offers Create workspace: a conversation of no ticket that
  // can move into the workspace made for it, while a ticket tool makes its ticket and workspace.
  const createOffer = s => P.feature('ticketTool') && !!s && !s.ticket && !!moveKind(s);

  // busyNote says why /cd cannot be typed into a session's claude now: it works, waits for an answer
  // or is starting; '' when it can.
  function busyNote(s) {
    if (moveKind(s) !== 'type') return '';
    const name = sessionName(s) || 'its claude';
    switch (displayState(s)) {
      case 'working': return `${name} is working: move it once its turn ends`;
      case 'waiting': return `${name} waits for you: answer it first`;
      case 'starting': return `${name} is starting: move it once it is up`;
    }
    return '';
  }

  // cdCommand is what moves a conversation into a workspace, typed into its claude.
  const cdCommand = path => `/cd ${path}`;

  // moveProblem words why a move did not happen: POST /api/sessions/move's 409 {error, detail,
  // command} (or Create workspace's conflict), else text.
  function moveProblem(j, text = '') {
    const why = j && j.detail ? `: ${j.detail}` : '';
    switch (j && j.error) {
      case 'busy': case 'waiting': case 'exited': return `Not moved${why}`;
      case 'timeout': return `Not moved${why}; move it once it is idle`;
      case 'external': return `Not moved: it runs outside Workbench's terminals, so run ${j.command || '/cd'} in it yourself`;
      case 'no-conversation': case 'no-directory': return `Cannot resume it to move it${why}`;
    }
    return (j && (j.detail || j.error)) || text || 'The move failed';
  }

  // workspaceTitle is the title a new no-ticket item for a session starts from: its conversation's
  // title, else the first line of its first prompt, cut to what a title takes.
  function workspaceTitle(s, prompt = '') {
    const line = String(prompt || '').split('\n').map(l => l.trim()).find(Boolean) || '';
    const t = String((s && s.transcript && s.transcript.title) || line).replace(/\s+/g, ' ').trim();
    return [...t].slice(0, MAX_TITLE).join('');
  }

  // createSub is Create workspace's line under its title, saying which conversation it is for: its
  // name and what it is about (workspaceTitle), else the directory it runs in; never its bare id.
  function createSub(s, prompt = '', where = '') {
    const words = [sessionName(s), workspaceTitle(s, prompt)].filter(Boolean).join(' · ');
    return words || (where ? `A claude session in ${where}` : 'A claude session');
  }

  // repoRow is the Repos row of New ticket workspace: with more clones than fit a line (REPO_ROW + 1),
  // the REPO_ROW picked last (lastPicked: {name: time}; before any pick, the first listed) and any
  // picked now, in the listed order, and how many "More…" opens; all of them once it is open.
  const REPO_ROW = 6;
  function repoRow(names, { picked = [], lastPicked = {}, open = false } = {}) {
    const all = list(names), on = new Set(list(picked)), when = n => +(lastPicked || {})[n] || 0;
    if (open || all.length <= REPO_ROW + 1) return { shown: all, more: 0 };
    const top = new Set(all.map((n, i) => ({ n, i })).sort((a, b) => when(b.n) - when(a.n) || a.i - b.i).slice(0, REPO_ROW).map(x => x.n));
    const shown = all.filter(n => top.has(n) || on.has(n));
    return { shown, more: all.length - shown.length };
  }

  // baseChoices are the bases Create workspace offers: origin/main, then the branch the
  // conversation's directory is on.
  const baseChoices = branch => [DEFAULT_BASE, ...(branch && branch !== DEFAULT_BASE ? [branch] : [])];

  // workspaceRequest checks Create workspace's fields ({id, mode: 'jira' | 'local', ticket, title,
  // repos, base}) as the server does and makes its body: {body}, or {field, message} of the first
  // problem. origin/main, the ticket tool's own base, goes without --base.
  function workspaceRequest({ id, mode = 'jira', ticket = '', title = '', repos = [], base = '' }) {
    const body = { id };
    if (mode === 'jira') {
      const key = parseTicketKey(ticket);
      if (!key) return { field: 'ticket', message: `Enter a ticket key such as ${P.get().examples.issueKey}, or a Jira link` };
      body.ticket = key;
    } else {
      const t = String(title).replace(/\s+/g, ' ').trim();
      if (!t) return { field: 'title', message: 'Give the work a title' };
      if ([...t].length > MAX_TITLE) return { field: 'title', message: `A title has at most ${MAX_TITLE} characters` };
      body.title = t;
    }
    body.repos = [...new Set(list(repos).filter(Boolean))];
    if (!body.repos.length) return { field: 'repos', message: 'Pick the repos of the workspace' };
    const b = String(base).trim();
    if (b && (!BASE.test(b) || b.includes('..'))) return { field: 'base', message: 'A base is a branch, such as origin/main' };
    if (b && b !== DEFAULT_BASE) body.base = b;
    return { body };
  }

  // submitOutside is the live claude working on ticket t outside Workbench's terminals that a submit
  // refuses to go past (409 external), as the server finds it: one of the ticket's, one Claude's
  // registry names after it, or one in its space; unless target, submitTarget's, is a live terminal
  // of the ticket's, which takes the prompt first. null for none.
  function submitOutside(data, t, target) {
    if (!t || (target && !target.dead)) return null;
    const space = (t.space && t.space.path) || '';
    return [...list(t.sessions), ...list(data && data.sessions)].find(s => s && outsideTerminals(s) && s.state !== 'exited' &&
      (s.ticket === t.key || s.name === t.key || (space && within(space, s.cwd)))) || null;
  }

  // strandedSessions are the live sessions working in a ticket's space (space, its path) that no
  // terminal of Workbench's runs, once each: removing the space leaves them running in a deleted
  // folder, as nothing here can stop them.
  function strandedSessions(data, space) {
    const seen = new Set(), all = [...list(data && data.sessions), ...list(data && data.tickets).flatMap(t => list(t && t.sessions))];
    return all.filter(s => {
      if (!s || s.state === 'exited' || (s.tmux && s.tmux.session) || !within(space, s.cwd)) return false;
      const id = s.id || String(s.pid || '');
      return !seen.has(id) && !!seen.add(id);
    });
  }

  // cardSummary is what a ticket's card says on hover, in one place: {key, title, lane, next, sessions,
  // more, prs, flags}: the next step ({word, text, tone}, of steputil's step; null without one), its
  // sessions with the state each shows ({name, state, label}; more those left out), its pull requests
  // with their state and checks ({ref, state, ci}) and what is wrong with it in words (flags' tips).
  // rest is a step's sentence without its leading word, which the card says before it.
  const rest = (word, next) => { const n = String(next || ''); return n.toLowerCase().startsWith(word.toLowerCase() + ' ') ? n.slice(word.length + 1) : n; };
  function cardSummary(t, { step = null, lane = '', flags = [], max = 4 } = {}) {
    const prs = dashutil.prSummary(t), draft = t.status === 'pr-open', { items, more } = sessionMenu(t, max, { yours: yourStep(step) });
    return {
      key: t.key, title: t.title || (t.jira && t.jira.summary) || t.key, lane,
      next: step && step.word ? { word: step.word, text: rest(step.word, step.next), tone: step.tone || '' } : null,
      sessions: items.map(i => ({ name: i.name || 'session', state: i.state || '', label: dashutil.stateLabel(i.state) })), more,
      prs: prs ? prs.prs.map(p => ({ ref: `${p.repo} ${p.number ? '#' + p.number : 'PR'}`, state: (p.state === 'open' && draft ? 'draft' : p.state) || '', ci: p.ci || '' })) : [],
      flags: list(flags).map(f => f && f.tip).filter(Boolean),
    };
  }

  return { cardSummary,
    rowAction, sessionActs, sessionBadge, sessionMenu, placeOf, attachTip, resumeTip, moveKind, moveOffer, createOffer, busyNote, cdCommand, moveProblem, workspaceTitle, createSub,
    REPO_ROW, repoRow, baseChoices, workspaceRequest, submitOutside, strandedSessions,
  };
})());

// The sessions of no ticket the board parks or dismisses (GET /api/dashboard's sessionBoard, POST
// /api/sessions/board): a session card shows in the section of no epic's Implementing, in its Parked
// once parked, and once dismissed nowhere but in its Done while Show dismissed is on. A session that
// shows activity after it was parked or dismissed comes back to Implementing by itself, and the
// server drops its mark then.
Object.assign(dashutil, (() => {
  const PARKED = 'parked', DISMISSED = 'dismissed';
  // Where a session card shows: in Implementing, in Parked, or hidden once dismissed.
  const IMPLEMENTING = 'implementing', HIDDEN = 'hidden';
  // What a session card's menu does to its place, and the state each posts ('' drops the mark).
  const PLACE_STATES = { park: PARKED, dismiss: DISMISSED, restore: '' };
  const PLACE_ACTS = { [IMPLEMENTING]: ['park', 'dismiss'], [PARKED]: ['restore', 'dismiss'], [HIDDEN]: ['restore', 'park'] };
  const PLACE_WORDS = { [PARKED]: 'Parked', [HIDDEN]: 'Dismissed' };
  const millis = t => Date.parse(t || '') || 0;

  // cameBack reports whether a session showed activity after its mark ({state, at}) was set: its last
  // activity, or the start of its state, later than at. A mark on its way to the server, with no at
  // yet, holds.
  const cameBack = (s, mark) => !!s && !!mark && !!mark.at && Math.max(millis(s.lastActive), millis(s.since)) > millis(mark.at);

  // sessionPlace is where a session card shows by its mark in marks (sessionBoard, by session id):
  // 'parked', 'hidden' once dismissed, else 'implementing', where it comes back to once it showed
  // activity since it was marked.
  function sessionPlace(s, marks) {
    const m = s && marks && marks[s.id];
    if (!m || cameBack(s, m)) return IMPLEMENTING;
    return m.state === PARKED ? PARKED : m.state === DISMISSED ? HIDDEN : IMPLEMENTING;
  }

  // sessionLane is the lane a session card of a place (sessionPlace) shows in: a dismissed one in Done
  // while Show dismissed is on (showDismissed), else nowhere ('').
  const sessionLane = (place, showDismissed = false) => (place === HIDDEN ? (showDismissed ? 'done' : '') : place);

  // placeTip says that a session card is parked or dismissed (its place), since at when that is
  // given, and that it comes back once it shows activity; '' in Implementing.
  const placeTip = (place, at = '') => (PLACE_WORDS[place] ? `${PLACE_WORDS[place]}${at ? ' ' + at : ''}: it comes back to Implementing once it shows activity` : '');

  // placeActs is what a session card's menu offers to do with its place, as a drop on a column does:
  // in Implementing park or dismiss it, parked restore or dismiss it, dismissed restore or park it.
  const placeActs = place => PLACE_ACTS[place] || [];

  // placeState is the state POST /api/sessions/board takes for an act of placeActs; undefined for
  // another act.
  const placeState = act => (Object.hasOwn(PLACE_STATES, act) ? PLACE_STATES[act] : undefined);

  // placeNote is the toast saying what an act did to the session named name.
  function placeNote(act, name) {
    switch (act) {
      case 'park': return `Parked ${name || 'the session'}: it comes back to Implementing once it shows activity`;
      case 'dismiss': return `Dismissed ${name || 'the session'}: it comes back to Implementing once it shows activity; Show dismissed in Done lists it`;
      case 'restore': return `${name || 'The session'} is back in Implementing`;
    }
    return '';
  }

  return { SESSION_IMPLEMENTING: IMPLEMENTING, SESSION_HIDDEN: HIDDEN, cameBack, sessionPlace, sessionLane, placeTip, placeActs, placeState, placeNote };
})());

// The board's epics: its sections, one per epic assigned to you and one for the other cards, over the
// columns they share, the parent pill of a card, the avatar of an epic child's assignee and the epic
// drawer's children. GET /api/dashboard gives each ticket and to-do issue its parent ({key, summary,
// type, epic}, epic being the parent's own when the parent is no epic) and lists the epics, with their
// open children ({key, summary, status, category, type, assignee, url, onBoard, parent}) once fetched.
Object.assign(dashutil, (() => {
  const { issueKind, dropRule, hash, SESSION_HIDDEN, sessionPlace, sessionLane, jiraWorkflow } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const NO_EPIC = ''; // the section key of the cards of no epic
  // The lanes of the work in progress: an epic with a ticket in one of them comes first.
  const WORK_LANES = ['research', 'implementing', 'verifying', 'awaiting-review', 'in-review'];
  // The lanes nothing is in flight in: a section with cards in these alone is a backlog.
  const BACKLOG_LANES = ['todo', 'done'];
  // The colours a key or a name is told by: the square of an epic's pill, an assignee's avatar.
  const TINTS = ['var(--g-6b)', 'var(--g-77)', 'var(--g-7e)', 'var(--g-8a)', 'var(--g-8e)', 'var(--g-99)', 'var(--g-9e)', 'var(--g-a8)'];

  // tint is the colour of a key or a name, always the same one.
  const tint = s => TINTS[parseInt(hash(String(s || '')), 16) % TINTS.length];

  // epicKeys is the keys of the epics GET /api/dashboard lists.
  const epicKeys = data => new Set(list(data && data.epics).map(e => e && e.key).filter(Boolean));

  // isEpic reports whether an issue is an epic: by its type, or as one of keys, which tells an epic
  // whose type has another name.
  const isEpic = (item, keys) => !!item && !!item.key && (issueKind(item.type) === 'epic' || (!!keys && keys.has(item.key)));

  // epicOf is the epic a ticket, to-do issue or epic child belongs to, {key, summary}: its parent when
  // that is an epic, else its parent's epic, a sub-task's story's; null for none.
  function epicOf(item, keys) {
    const p = item && item.parent;
    if (!p || !p.key) return null;
    if (isEpic(p, keys)) return { key: p.key, summary: p.summary || '' };
    return p.epic && p.epic.key ? { key: p.epic.key, summary: p.epic.summary || '' } : null;
  }

  // sectionOf is the section an item goes in, {key, summary}: its epic's, its own when it is an epic,
  // else the section of no epic.
  function sectionOf(item, keys) {
    const e = epicOf(item, keys);
    if (e) return e;
    if (isEpic(item, keys)) return { key: item.key, summary: item.summary || item.title || (item.jira && item.jira.summary) || '' };
    return { key: NO_EPIC, summary: '' };
  }

  // parentPill is a card's parent pill, {key, text, tip, color, epic}, in the tint of its epic (color
  // '' while no epic is known). In its epic's section (section) a sub-task's story or task has one,
  // the epic being the section; elsewhere the card's epic has it, the parent itself or a sub-task's
  // story's, whose tooltip names the story too, else a parent that has no epic. Its text is the
  // summary (the key when there is none). null without a parent.
  function parentPill(parent, keys, section = false) {
    if (!parent || !parent.key) return null;
    const epic = isEpic(parent, keys);
    if (epic && section) return null;
    const named = (what, p) => `${what} ${p.key}${p.summary ? ': ' + p.summary : ''}`;
    const up = !epic && parent.epic && parent.epic.key ? parent.epic : null;
    if (up && !section) return { key: up.key, text: up.summary || up.key, tip: named('Epic', up) + '\n' + named(parent.type || 'Parent', parent), color: tint(up.key), epic: true };
    const tip = epic ? named('Epic', parent) : named(parent.type || 'Parent', parent) + (up ? '\n' + named('Epic', up) : '');
    return { key: parent.key, text: parent.summary || parent.key, tip, color: epic ? tint(parent.key) : up ? tint(up.key) : '', epic };
  }

  // yourEpics is the epics assigned to you, key → summary: the to-do issues that are epics, as the
  // to-do lane's query finds your open issues, and the tickets that are.
  function yourEpics(data, keys = epicKeys(data)) {
    const out = new Map();
    for (const i of list(data && data.todo && data.todo.issues)) if (isEpic(i, keys)) out.set(i.key, i.summary || '');
    for (const t of list(data && data.tickets)) if (isEpic(t, keys)) out.set(t.key, t.title || (t.jira && t.jira.summary) || '');
    return out;
  }

  const compareKeys = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });

  // epicSections splits the board's lanes (boardLanes) into its sections: one per epic assigned to
  // you (yourEpics), with its cards in their lanes, then the section of no epic, which holds every
  // other card, those of the other epics too, and first in its columns the sessions of no ticket,
  // each as {session, place} (sessionPlace by marks, the server's sessionBoard unless given): in
  // Implementing, in Parked once parked, and once dismissed in Done while showDismissed, else
  // nowhere, which its dismissed counts. A to-do column lists the section's to-do issues, then its
  // tickets of status todo (a no-ticket item's, of no epic, in the section of no epic's); your epic's
  // then its open children neither on the board nor in the to-do lane, in rank order, anyone's; those
  // of its children carry their assignee. The epic is its section's head, not a to-do card in it, and has
  // its section with nothing in it too. The sections with work in progress come first, then the
  // others by key. Each section: {key, summary, status, category, url, total, done, fetched, error,
  // active, count, dismissed, lanes: Map of lane id → items}.
  function epicSections(data, lanes, { marks = data && data.sessionBoard, showDismissed = false } = {}) {
    const ticketLanes = lanes.filter(l => l.id !== 'sessions');
    const keys = epicKeys(data), mine = yourEpics(data, keys), epics = new Map(list(data && data.epics).filter(e => e && e.key).map(e => [e.key, e]));
    const onBoard = new Set(list(data && data.tickets).map(t => t && t.key).filter(Boolean));
    const children = new Map(), listed = new Set(), secs = new Map();
    for (const e of epics.values()) for (const c of list(e.children)) if (c && c.key) children.set(c.key, c);
    const sectionFor = (key, summary = '') => {
      if (!secs.has(key)) {
        const e = epics.get(key) || {};
        secs.set(key, { key, summary: e.summary || summary, status: e.status || '', category: e.category || '', url: e.url || '',
          total: +e.total || 0, done: +e.done || 0, fetched: e.fetched || '', error: e.error || '', active: false, live: false, count: 0, dismissed: 0,
          lanes: new Map(ticketLanes.map(l => [l.id, []])) });
      }
      return secs.get(key);
    };
    for (const [key, summary] of mine) sectionFor(key, summary);
    for (const l of ticketLanes) {
      for (const it of l.items) {
        if (l.id === 'todo' && mine.has(it.key)) continue;
        const own = sectionOf(it, keys), s = mine.has(own.key) ? sectionFor(own.key, own.summary) : sectionFor(NO_EPIC);
        const c = l.id === 'todo' && children.get(it.key);
        if (l.id === 'todo') listed.add(it.key);
        s.lanes.get(l.id).push(c ? { ...it, assignee: c.assignee || '' } : it);
        s.count++;
        if (WORK_LANES.includes(l.id)) s.active = true;
        if (!BACKLOG_LANES.includes(l.id)) s.live = true;
      }
    }
    if (lanes.some(l => l.id === 'todo')) {
      for (const e of epics.values()) {
        if (!mine.has(e.key)) continue;
        for (const c of list(e.children)) {
          if (!c || !c.key || c.onBoard || onBoard.has(c.key) || listed.has(c.key)) continue;
          listed.add(c.key);
          const s = sectionFor(e.key);
          s.lanes.get('todo').push(c);
          s.count++;
        }
      }
    }
    const none = sectionFor(NO_EPIC), placed = new Map();
    for (const session of (lanes.find(l => l.id === 'sessions') || { items: [] }).items) {
      const place = sessionPlace(session, marks), lane = sessionLane(place, showDismissed);
      if (place === SESSION_HIDDEN) none.dismissed++;
      if (!none.lanes.has(lane)) continue;
      if (!placed.has(lane)) placed.set(lane, []);
      placed.get(lane).push({ session, place });
    }
    for (const [lane, items] of placed) {
      none.lanes.get(lane).unshift(...items);
      none.count += items.length;
      if (WORK_LANES.includes(lane)) none.active = true;
      if (!BACKLOG_LANES.includes(lane)) none.live = true;
    }
    return [...secs.values()].sort((a, b) => sectionRank(a) - sectionRank(b) || (a.key === NO_EPIC) - (b.key === NO_EPIC) || compareKeys(a.key, b.key));
  }

  // sectionRank orders the sections by what is going on in them: work in progress first, then cards
  // anywhere past the backlog (review, deploy, parked), then the sections that hold a backlog only.
  const sectionRank = s => (s.active ? 0 : s.live ? 1 : 2);

  // sectionFolded reports whether a section shows as its head alone: folded by hand (folds, the fold
  // keys), or holding nothing but a backlog and done cards (not live) unless opened by hand (opened).
  const sectionFolded = (s, folds, opened) => folds.has(foldKey(s.key)) || (!s.live && !opened.has(foldKey(s.key)));

  // toggleSection folds or unfolds a section by hand: {folds, opened} as the store keeps them, sorted.
  // A backlog-only section, folded by itself, opens through opened; any other folds through folds.
  function toggleSection(s, folds, opened) {
    const k = foldKey(s.key), f = new Set(folds), o = new Set(opened);
    if (sectionFolded(s, f, o)) { f.delete(k); if (!s.live) o.add(k); } else if (s.live) f.add(k); else o.delete(k);
    return { folds: [...f].sort(), opened: [...o].sort() };
  }

  // capLane cuts a lane's cards to the first cap while it holds more than cap + 1 and is not open:
  // {items, more}, more the cards left out.
  function capLane(items, cap, open = false) {
    const all = list(items);
    return open || all.length <= cap + 1 ? { items: all, more: 0 } : { items: all.slice(0, cap), more: all.length - cap };
  }

  // columnFolded reports whether a lane's column folds to a narrow strip, in every lane of the board
  // at once: as the user folded or unfolded it by hand (folds: {lane id: true | false}), else when no
  // lane has a card in it (n) and it holds nothing else (open: Done while it holds Show older, the
  // lane of the card whose details show). While a filter is on (filtering) exactly the columns with
  // no card fold, and the folds made by hand count for nothing.
  const columnFolded = (id, n, folds = {}, { filtering = false, open = [] } = {}) =>
    (filtering ? !n : folds && typeof folds[id] === 'boolean' ? folds[id] && !open.includes(id) : !n && !open.includes(id));

  // boardColumns are the columns every lane of the board (secs, its sections) shares, so that a
  // column has the same place and width in each: {id, name, n, folded}, a lane each but Sessions,
  // whose cards are in Implementing; n is the column's cards across the lanes (columnFolded), auto
  // whether it folds with no fold by hand.
  function boardColumns(secs, lanes, { folds = {}, filtering = false, open = [] } = {}) {
    return lanes.filter(l => l.id !== 'sessions').map(l => {
      const n = list(secs).reduce((sum, s) => sum + (s.lanes.get(l.id) || []).length, 0);
      return { id: l.id, name: l.name, n, folded: columnFolded(l.id, n, folds, { filtering, open }), auto: columnFolded(l.id, n, {}, { open }) };
    });
  }

  // The widths the columns are laid out by: the least an open column takes while the board shares its
  // width among them (COL_MIN; under that it scrolls sideways), the widths a column's edge drags it
  // to (COL_MIN_SET to COL_MAX_SET), a folded strip's and the gap between columns. COL_MIN lets six
  // open columns and four strips share a laptop's board (1198px: a 1280px screen's, less the right
  // strip, the board's padding and its scrollbar) with no sideways scroll. COL_MIN and STRIP_W are
  // their widths at text size 13: they grow with the text (scaled, by --k), so a larger size keeps the
  // words a line of a title has at 13 (Z8-13); a width set by hand stays as it was set.
  const COL_MIN = 162, COL_MIN_SET = 190, COL_MAX_SET = 400, STRIP_W = 36, LANE_GAP = 8;

  // colWidth is a width the user set for a column, kept within COL_MIN_SET and COL_MAX_SET; 0 for
  // none (one the store holds that is no number).
  const colWidth = w => (Number.isFinite(+w) && +w > 0 ? Math.round(Math.min(COL_MAX_SET, Math.max(COL_MIN_SET, +w))) : 0);

  // colTemplate is the grid-template-columns every row of the board takes (its header and each lane):
  // a strip for a folded column, the width set by hand (widths: {lane id: px}) for one that has it,
  // and an equal share of what is left for the rest, COL_MIN at least and COL_MAX_SET at most, so
  // that a column alone never stretches its cards across the board.
  const scaled = px => `calc(${px}px * var(--k, 1))`;
  const colTemplate = (cols, widths = {}) => list(cols).map(c => (c.folded ? scaled(STRIP_W) : colWidth(widths[c.id]) ? colWidth(widths[c.id]) + 'px' : `minmax(${scaled(COL_MIN)}, ${COL_MAX_SET}px)`)).join(' ');

  // colsWidth is the least width the columns take (colTemplate) at text scale k: what the board
  // scrolls sideways under; colsMin is the same as CSS, its scaled part by --k.
  const colsWidth = (cols, widths = {}, k = 1) => list(cols).reduce((sum, c) => sum + (c.folded ? STRIP_W * k : colWidth(widths[c.id]) || COL_MIN * k), 0) + Math.max(0, list(cols).length - 1) * LANE_GAP;
  function colsMin(cols, widths = {}) {
    const all = list(cols), fixed = all.reduce((sum, c) => sum + (!c.folded && colWidth(widths[c.id]) ? colWidth(widths[c.id]) : 0), 0) + Math.max(0, all.length - 1) * LANE_GAP;
    const grows = all.reduce((sum, c) => sum + (c.folded ? STRIP_W : colWidth(widths[c.id]) ? 0 : COL_MIN), 0);
    return grows ? `calc(${fixed}px + ${scaled(grows)})` : fixed + 'px';
  }

  // colPrefs are the columns' folds and widths as the store keeps them, checked: {folds, widths}.
  // legacy is the lanes folded by hand before the folds were the board's (board.collapsed): a bare
  // lane id folded it everywhere, as Parked starts, and the folds of one section alone are dropped.
  function colPrefs(folds, widths, legacy = ['parked']) {
    const f = {}, w = {};
    if (folds && typeof folds === 'object' && !Array.isArray(folds)) { for (const [k, v] of Object.entries(folds)) if (typeof v === 'boolean') f[k] = v; }
    else for (const k of list(legacy)) if (typeof k === 'string' && k && !k.includes('/')) f[k] = true;
    if (widths && typeof widths === 'object') for (const [k, v] of Object.entries(widths)) if (colWidth(v)) w[k] = colWidth(v);
    return { folds: f, widths: w };
  }

  // cellKey names a lane's cell of a column (a section's cards in one lane), for the cells shown whole.
  const cellKey = (sec, lane) => `${sec || '~none'}|${lane}`;

  // sectionColumns are a section's columns, the board's (boardColumns) each with the section's cards.
  const sectionColumns = (sec, cols) => cols.map(c => ({ ...c, items: sec.lanes.get(c.id) || [] }));

  // epicProgress is an epic's progress bar, {done, total, pct, text, tip}; null before its children
  // were fetched.
  function epicProgress(e) {
    if (!e || !e.fetched) return null;
    const total = Math.max(0, +e.total || 0), done = Math.min(total, Math.max(0, +e.done || 0));
    return { done, total, pct: total ? Math.round((done / total) * 100) : 0, text: `${done}/${total}`, tip: total ? `${done} of ${total} children done` : 'No children' };
  }


  // foldKey names a section among the collapsed ones the store keeps: the epic's key, '~none' for the
  // section of no epic.
  const foldKey = key => key || '~none';
  // foldsOf reads the collapsed sections the store kept.
  const foldsOf = v => new Set(list(v).filter(k => typeof k === 'string' && k));
  // assigneeChip words an epic child's assignee for its row in the epic's drawer, {text, tip, none};
  // null for an issue with none to tell, a to-do issue that is no child.
  function assigneeChip(item) {
    if (!item || typeof item.assignee !== 'string') return null;
    return item.assignee ? { text: item.assignee, tip: `Assigned to ${item.assignee} in Jira`, none: false } : { text: 'Unassigned', tip: 'Unassigned in Jira', none: true };
  }

  // initials are what an avatar shows of a name: the first letters of its first and last words.
  function initials(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean).map(w => [...w][0]);
    return (words.length > 1 ? words[0] + words[words.length - 1] : words.join('')).toUpperCase();
  }

  // assigneeBadge is the avatar of an epic child's assignee on its card, {text, tip, color, none}:
  // their initials in their tint, or none for an unassigned one; null for one of your issues (mine)
  // and for an issue with no assignee to tell, a to-do issue that is no child.
  function assigneeBadge(item, mine = false) {
    const c = assigneeChip(item);
    if (!c || mine) return null;
    return c.none ? { text: '', tip: c.tip, color: '', none: true } : { text: initials(item.assignee), tip: c.tip, color: tint(item.assignee), none: false };
  }

  // startNote is what the start dialog says of an issue's assignee ({assignee}, '' for none; mine for
  // one of your to-do issues or tickets): one assigned to someone else is theirs, which the move to the
  // workflow's start status leaves alone unless asked, saying whose it is and that it would become
  // yours. {theirs, note}
  function startNote(issue, mine) {
    const who = issue && typeof issue.assignee === 'string' ? issue.assignee : null;
    if (mine || who === null) return { theirs: false, note: '' };
    if (!who) return { theirs: false, note: 'unassigned in Jira' };
    return { theirs: true, note: `Assigned to ${who} in Jira: moving it to ${jiraWorkflow().startStatus} assigns it to you` };
  }

  // jiraPlan is what the start dialog's move to the start status in Jira does before the session
  // starts, in POST /api/jira/start's order: assign the issue to you, set its team when jira_team is
  // set (team) and it has none, move it onto the board when it is in the backlog, then move it from
  // status, its status in the new category ('' while unknown), to the start status; the session
  // starts once all of it went through.
  function jiraPlan(status, team) {
    const start = jiraWorkflow().startStatus;
    const steps = ['assign it to you', ...(team ? ['set its team if it has none'] : []), 'move it onto the board if it is in the backlog',
      status ? `then ${status} → ${start}` : `then to ${start} if it is ${P.laneName('todo')}`];
    return `before the session starts: ${steps.join(', ')}; the session starts only once these succeed`;
  }

  // jiraDone words what POST /api/jira/start did in Jira before the session started (its jira: {assigned,
  // team, board, transitioned, transition, status}), for the toast saying it started: an issue Jira had
  // past the to-do lane's status by then is left as it is, which it says; '' for nothing asked.
  function jiraDone(j) {
    if (!j) return '';
    const did = [];
    if (j.assigned) did.push(j.team ? 'assigned to you, team set' : 'assigned to you');
    if (j.board === 'moved') did.push('moved onto the board');
    if (j.transitioned) did.push(j.transition || jiraWorkflow().startStatus);
    if (!did.length && !j.board && j.status) return `${j.status} already, left as it is`;
    return did.join(', ');
  }

  // startFailure is what the start dialog says when POST /api/jira/start started nothing: the
  // server's message, and when a step in Jira failed (jira, with failed), how to go on, which for an
  // issue someone else has (jira.assignee) is taking it over or leaving Jira alone.
  function startFailure(message, jira) {
    const msg = String(message || '').trim();
    if (!jira || !jira.failed) return msg;
    const move = `Move to ${jiraWorkflow().startStatus}`;
    if (jira.assignee) return `${msg}. Checked again, ${move} takes it over from ${jira.assignee}; unchecked, it leaves Jira alone`;
    return `${msg}. Start session tries again, skipping what is done; unchecked, ${move} leaves Jira alone`;
  }

  // epicChildren is what the epic drawer lists of an epic: its open children, each with its ticket
  // when it is on the board, then its tickets on the board that are no open child, done in Jira say.
  // [{key, summary, status, category, type, assignee, ticket}]
  function epicChildren(data, key) {
    const keys = epicKeys(data), tickets = list(data && data.tickets).filter(t => t && t.key);
    const e = list(data && data.epics).find(x => x && x.key === key);
    const ticketOf = k => tickets.find(t => t.key === k) || null;
    const out = list(e && e.children).filter(c => c && c.key).map(c => ({ key: c.key, summary: c.summary || '', status: c.status || '', category: c.category || '',
      type: c.type || '', assignee: typeof c.assignee === 'string' ? c.assignee : '', ticket: ticketOf(c.key) }));
    for (const t of tickets) {
      const ep = epicOf(t, keys);
      if (!ep || ep.key !== key || out.some(c => c.key === t.key)) continue;
      const j = t.jira || {};
      out.push({ key: t.key, summary: t.title || j.summary || '', status: j.status || '', category: j.category || '', type: '', assignee: undefined, ticket: t });
    }
    return out;
  }

  return {
    NO_EPIC, tint, epicKeys, isEpic, epicOf, sectionOf, parentPill, yourEpics, epicSections, sectionFolded, toggleSection, capLane, columnFolded, boardColumns, COL_MIN, COL_MIN_SET, COL_MAX_SET, STRIP_W, LANE_GAP, colWidth, colTemplate, colsWidth, colsMin, colPrefs, cellKey, sectionColumns, epicProgress,
    foldKey, foldsOf, assigneeChip, initials, assigneeBadge, startNote, jiraPlan, jiraDone, startFailure, epicChildren,
  };
})());

// The Dashboard's views, Today, the Board and, with a dev env, the Queue, the one it opens on and the
// day by the clock; and the Board's filters: its header's count chips show only the cards whose live
// sessions wait for you, are at your turn or work, several pressed showing the cards of any of them,
// and its search box only the cards that match what is typed, both at once showing the cards that
// pass both.
Object.assign(dashutil, (() => {
  const { displayState, TODO, prChips, sessionName, parseTicketKey } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const pad2 = n => String(n).padStart(2, '0');
  const TODAY = 'today', BOARD = 'board', QUEUE = 'queue';
  // dashViews are the Dashboard's views, as its tabs list them: the Queue only with a dev env, whose
  // lock it shows. The pull requests to review are the Board's Review mode, not a view.
  const dashViews = () => [TODAY, BOARD, ...(P.feature('devEnv') ? [QUEUE] : [])];
  // The display states the Board filters by, as its chips list them, and what each says of a card:
  // Home's You, Stopped and Working for the tickets on the Board (homeStates). One chip counts what
  // needs you, whatever kind of ask it is, as the step of its workspace says (steputil): a session at
  // your turn counts with those waiting for you (chipState).
  const FILTER_STATES = ['waiting', 'stopped', 'working'];
  const FILTER_WORDS = { waiting: 'waiting for you', stopped: 'stopped', working: 'working' };
  const chipState = st => (st === 'turn' ? 'waiting' : st);
  // ST is steputil, looked up when a chip is worded: it loads after this file in the page.
  const ST = () => (typeof steputil !== 'undefined' ? steputil : typeof require === 'function' ? require('./steputil.js') : null);
  // J is wsjumputil, whose stateWord is the one word every surface says (N-15). The app loads it
  // before this file; a page that runs the Board without it fails here, loudly, rather than reading
  // a turn that ended as a question.
  const J = () => {
    if (typeof wsjumputil !== 'undefined') return wsjumputil;
    if (typeof require === 'function') return require('./wsjumputil.js');
    throw new Error('dashutil needs wsjumputil.js, the one state word (N-15): load it, and chiputil.js, before dashboard.js');
  };
  // The bucket (steputil.BUCKETS) each chip counts, whose word it says.
  const CHIP_BUCKETS = { waiting: 'you', stopped: 'stopped', working: 'working' };
  // bucketWord is the one table's word for a bucket, in lower case.
  function bucketWord(id) {
    const st = ST();
    const word = !st ? id : st.bucketWord ? st.bucketWord(id) : (list(st.BUCKETS).find(b => b[0] === id) || [])[1];
    return String(word || id).toLowerCase();
  }
  // chipLabel is the words after a filter chip's number: the bucket's word, "1 needs you" and "2 need you".
  function chipLabel(state, n) {
    if (!CHIP_BUCKETS[state]) return String(state || '');
    const word = bucketWord(CHIP_BUCKETS[state]);
    return +n === 1 ? word : word.replace(/^needs\b/, 'need');
  }
  // stages are the stages of the Jira board the Board's stage chips show, named as the workflow names
  // its statuses (wbprofile.stages), each with the lanes it spans (the start status spans Workbench's
  // four working lanes) and a name a narrow board shows; none while Jira is off.
  const stages = () => P.stages();
  const stageOf = id => stages().find(s => s.id === id) || null;
  // Where a day starts until GET /api/today's dayStart, which the store keeps as today.dayStart, says.
  const DAY_START = '08:00';
  const HHMM = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

  // cardStates are the display states of a card's live sessions: those of a ticket's agent sessions
  // not exited (a plain shell never counts for a ticket, D40), or that of a session of no ticket
  // ({session}) while it lives; none for a to-do issue or an epic's child, which has no sessions.
  function cardStates(item) {
    if (!item) return [];
    if (item.session) return item.session.state === 'exited' ? [] : [displayState(item.session)];
    return list(item.sessions).filter(s => s && s.agent !== 'shell' && s.state !== 'exited').map(displayState);
  }

  // filterSet is the states of filters (a Set or an array) that the Board filters by.
  const filterSet = filters => new Set([...(filters || [])].map(chipState).filter(st => FILTER_STATES.includes(st)));

  // keepCards is the board's sections with every lane keeping the cards keep(item, lane) keeps, and
  // without the sections left with none; each counts the cards it keeps.
  function keepCards(sections, keep) {
    const out = [];
    for (const s of list(sections)) {
      const lanes = new Map([...s.lanes].map(([id, items]) => [id, items.filter(it => keep(it, id))]));
      const count = [...lanes.values()].reduce((n, items) => n + items.length, 0);
      if (count) out.push({ ...s, lanes, count });
    }
    return out;
  }

  // stageSections is the board's sections as a stage chip (stage, a stages id) shows them: the cards of
  // the stage's lanes only, a section with none of them gone; as they were with no stage.
  function stageSections(sections, stage) {
    const st = stageOf(stage);
    return st ? keepCards(sections, (it, lane) => st.lanes.includes(lane)) : list(sections);
  }

  // stageCounts counts the cards of the sections in each stage, by its id.
  function stageCounts(sections) {
    const all = stages(), n = Object.fromEntries(all.map(s => [s.id, 0]));
    for (const s of list(sections)) {
      for (const [id, items] of s.lanes) for (const st of all) if (st.lanes.includes(id)) n[st.id] += items.length;
    }
    return n;
  }

  // filterSections is the board's sections (epicSections) as filters show them: every lane keeps the
  // cards one of whose live sessions shows one of the filters' states, the to-do lane none, and a section
  // with no card left goes; each counts the cards it keeps. With no filter they are as they were.
  function filterSections(sections, filters, statesOf = cardStates) {
    const on = filterSet(filters);
    if (!on.size) return list(sections);
    return keepCards(sections, (it, lane) => lane !== TODO && list(statesOf(it)).some(st => on.has(chipState(st))));
  }

  // askState is the kind of need an open ask is: at your turn 'turn', any other 'waiting'. Home's
  // line tells them apart (inventoryCounts); the Board's chip counts both as needing you.
  const askState = a => (a && a.kind === 'turn' ? 'turn' : 'waiting');

  // inventoryStates is a card's states as the inventory reads its workspace (item, CB.inventory's,
  // with asks its open asks): 'waiting' when its step is yours (item.step.actor) or an ask is open,
  // and 'working' while its agent works; null without an item, so the card's own sessions count
  // (cardStates).
  // homeStates is a card's states by the state Home gives its workspace (homeutil.stateOf), so that
  // the Board's chips and Home count the same tickets: yours need you, a stopped one is stopped, ask
  // or no ask, an agent at work is working, and no ticket is two of them.
  const homeStates = state => ({ stopped: ['stopped'], you: ['waiting'], agent: ['working'] })[state] || [];

  // edgeState is the state a card's left edge shows: its workspace's, by the state Home gives it
  // (home, homeutil.stateOf) when it has one: stopped red, yours orange (full when it asks you
  // something, asking: asksYou; the lighter turn else), an agent at work blue; else the state its
  // sessions lead with (lead, leadState).
  function edgeState(home, lead, asking) {
    if (home === 'stopped') return 'stopped';
    if (home === 'you') return asking ? 'waiting' : 'turn';
    if (home === 'agent') return 'working';
    return lead || '';
  }

  // asksYou says a workspace that is yours asks you something, rather than waiting at your turn: by
  // its state word (wsjumputil.stateWord, the one the Tree, the header, ⌘J and Home say), an ask of
  // it open that the word is not Your turn for (a turn that ended, or a session waiting at its
  // prompt); with no ask open, a session of it waiting on you (lead 'waiting'). item is the
  // workspace with its open asks.
  function asksYou(item, lead) {
    const it = item || {};
    if (!list(it.asks).some(a => a && (a.state == null || a.state === 'open'))) return lead === 'waiting';
    return J().stateWord(it).word !== J().TURN_WORD;
  }

  function inventoryStates(item, asks) {
    if (!item) return null;
    const out = [];
    if ((item.step && item.step.actor === 'you') || list(asks).length) out.push('waiting');
    if (item.state === 'work') out.push('working');
    return out;
  }

  // inventoryCounts are the session chips' numbers as Home counts: open asks at your turn
  // (turn) and every other open ask (waiting), out of asks (CB.asks.list()), and the workspaces whose
  // agent works (working), out of items (CB.inventory.all()).
  function inventoryCounts(asks, items) {
    const n = { waiting: 0, turn: 0, working: list(items).filter(it => it && (it.agentWorking || it.state === 'work') && !it.hidden).length };
    for (const a of list(asks)) if (a && (a.state == null || a.state === 'open')) n[askState(a)]++;
    return n;
  }

  // drawerNext is the drawer's rows for what comes next: Next is the step of the ticket's workspace
  // (step, item.step of the inventory), as every other surface says it, and the ledger's own next line
  // (ticketNext, written by the ticket's session) shows under it as the agent's note unless it says
  // the same; with no step the ledger's line is all there is to show as Next. [{label, text}].
  function drawerNext(step, ticketNext) {
    const said = String((step && step.next) || '').trim(), note = String(ticketNext ?? '').trim();
    const same = (a, b) => a.replace(/[.\s]+$/, '').toLowerCase() === b.replace(/[.\s]+$/, '').toLowerCase();
    if (!said) return note ? [{ label: 'Next', text: note }] : [];
    return [{ label: 'Next', text: said }, ...(note && !same(note, said) ? [{ label: "Agent's note", text: note }] : [])];
  }

  // KEY is a Jira key in upper case.
  const KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
  // WORD_CHAR is a letter or a digit, a run of which is a word.
  const WORD_CHAR = /[\p{L}\p{N}]/u;

  // searchKey is the Jira key a search names: the whole query a key in any case, or a link to an
  // issue (parseTicketKey), with its scheme or without, as the server takes a link; '' for any other
  // query, whose words are looked for. The board searches Jira for this key, so that both read a link
  // alike.
  function searchKey(query) {
    const q = String(query ?? '').trim();
    if (KEY.test(q.toUpperCase())) return q.toUpperCase();
    if (/\s/.test(q) || !/[/?]/.test(q)) return '';
    return parseTicketKey(/^https?:\/\//i.test(q) ? q : 'https://' + q) || '';
  }

  // hasWhole reports whether text has word whole, not inside a longer run of letters and digits: ab-1
  // is in "fix ab-1 now" and in ab-1-4, not in ab-12.
  function hasWhole(text, word) {
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
      if (!WORD_CHAR.test(text.charAt(at - 1)) && !WORD_CHAR.test(text.charAt(at + word.length))) return true;
    }
    return false;
  }

  // cardKey is the key a card goes by: a ticket's, a to-do issue's or an epic child's, and for a
  // session of no ticket the ticket it names, if any.
  const cardKey = item => String((item.session ? item.session.ticket : item.key) || '');

  // cardWords are the words of a card a search looks in, in lower case: its key, its title (the
  // ledger's, Jira's summary, a session's conversation or pane title), the names of its sessions and
  // its PRs as repo#N.
  function cardWords(item) {
    const s = item.session;
    const words = s ? [s.ticket, s.transcript && s.transcript.title, s.tmux && s.tmux.title, sessionName(s)]
      : [item.key, item.title, item.summary, item.jira && item.jira.summary, ...list(item.sessions).filter(Boolean).map(sessionName),
        ...prChips(item).filter(p => p.number).map(p => `${p.repo}#${p.number}`)];
    return words.filter(Boolean).map(w => String(w).toLowerCase());
  }

  // searchMatch is what a search keeps of the board's cards, null for an empty query: a Jira key, or a
  // link to an issue (searchKey), keeps that key's cards, and those with the query whole in one of
  // their words (hasWhole), as a session named web-3 has web-3, or a title of UTF-8 names
  // utf-8, which is shaped like a key; other words, in any case, keep the cards with each of them in
  // one of their words (cardWords).
  function searchMatch(query) {
    const q = String(query ?? '').trim();
    if (!q) return null;
    const key = searchKey(q), whole = q.toLowerCase();
    if (key) return item => !!item && (cardKey(item).toUpperCase() === key || cardWords(item).some(w => hasWhole(w, whole)));
    const words = whole.split(/\s+/);
    return item => {
      const have = item ? cardWords(item) : [];
      return words.every(w => have.some(h => h.includes(w)));
    };
  }

  // searchSections is the board's sections (epicSections, or what filterSections left of them) as a
  // search shows them: a section whose epic query matches by its key or summary (searchMatch) whole, and
  // of the others every lane, the to-do lane's too, keeping the cards query matches, a section with no
  // card left going; each counts the cards it keeps. With no query they are as they were.
  function searchSections(sections, query) {
    const match = searchMatch(query);
    if (!match) return list(sections);
    return list(sections).flatMap(s => (s.key && match({ key: s.key, summary: s.summary }) ? [s] : keepCards([s], match)));
  }

  // quoted is a query as the board quotes it.
  const quoted = query => `“${String(query ?? '').trim()}”`;

  // noMatchText is what the board says when a search, the chips' filter, or both, show no card.
  function noMatchText(query, filters, stage = '') {
    const q = String(query ?? '').trim(), states = filterLabel(filters), st = stageOf(stage), where = st ? ` in ${st.name}` : '';
    if (q && states) return `No card${where} matching ${quoted(q)} has a session ${states}`;
    if (q) return `No card${where} matches ${quoted(q)}`;
    return states ? `No card${where} has a session ${states}` : `No card is in ${st ? st.name : 'the board'}`;
  }

  // shownTip is the tooltip of the count of the cards a search, the chips' filter, or both, show:
  // what those cards are, of which cards, the chips never showing the to-do lane's.
  function shownTip(query, filters, stage = '') {
    const q = String(query ?? '').trim(), states = filterLabel(filters), st = stageOf(stage);
    const what = [st && `in ${st.name}`, q && `matching ${quoted(q)}`, states && `with a session ${states}`].filter(Boolean).join(' ');
    return `The cards ${what}, of every card${states ? ' but ' + P.laneName(TODO) : ''}`;
  }

  // clearedNote says what a flow bringing a card (key) into view cleared to show it: the search, the
  // chips' filter or both; '' for neither.
  function clearedNote(key, query, filters) {
    const what = [String(query ?? '').trim() && 'search', filterSet(filters).size && 'filter'].filter(Boolean).join(' and the ');
    return what ? `Cleared the ${what} to show ${key}` : '';
  }

  // filterCounts counts, for each state the Board filters by, the cards a filter on it shows, and in
  // total the cards a filter could show, the to-do lane's left out: {waiting, stopped, working, total}.
  // A card counts once however many of its sessions show the state, so a chip's number is what it shows.
  function filterCounts(sections, statesOf = cardStates) {
    const n = { waiting: 0, stopped: 0, working: 0, total: 0 };
    for (const s of list(sections)) {
      for (const [id, items] of s.lanes) {
        if (id === TODO) continue;
        for (const it of items) {
          n.total++;
          for (const st of new Set(list(statesOf(it)).map(chipState))) if (FILTER_STATES.includes(st)) n[st]++;
        }
      }
    }
    return n;
  }

  // filterLabel says what the cards filters show have: 'waiting for you', 'at your turn or working';
  // '' for none.
  function filterLabel(filters) {
    const on = filterSet(filters), words = FILTER_STATES.filter(st => on.has(st)).map(st => FILTER_WORDS[st]);
    return words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}` : words[0] || '';
  }

  // filterTip is the tooltip of a state's chip: how many cards it shows, how many sessions too when
  // those are more (a card may have several), and what a click does.
  function filterTip(state, { cards = 0, sessions = 0, pressed = false } = {}) {
    const what = FILTER_WORDS[state] || state;
    if (state === 'stopped' && !pressed) return `${cards} stopped: the agent stopped, nothing moves until you resume it. Click shows only these.`;
    if (!cards && !pressed) return `No card has a session ${what}`;
    const count = plural(cards, 'card') + (sessions > cards ? ' · ' + plural(sessions, 'session') : '');
    return `${count} ${what}\n${pressed ? 'Click again to show every card' : 'Show only these cards'}`;
  }

  // dayKey is the day it is at now (ms, or a Date) when days start at dayStart ('HH:MM', local time):
  // the local date, the day before while the clock is short of dayStart, as YYYY-MM-DD. The server
  // says which day it is (GET /api/today); this one picks the view the Dashboard opens on, and the
  // day of what the page does before the server said.
  function dayKey(now = Date.now(), dayStart = DAY_START) {
    const [, h, m] = HHMM.exec(String(dayStart)) || HHMM.exec(DAY_START);
    const at = new Date(now);
    const before = at.getHours() * 60 + at.getMinutes() < +h * 60 + +m;
    const day = new Date(at.getFullYear(), at.getMonth(), at.getDate() - (before ? 1 : 0));
    return `${day.getFullYear()}-${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}`;
  }

  // initialView is the view the Dashboard shows on day today (dayKey), as the store keeps it
  // (board.view): {view, day: today}. stored is what the store kept, {view, day}: on a new day Today
  // comes first unless todayFirst is false, else the view shown last does, the Board when none was or
  // that view is gone (the Queue without a dev env, the Reviews without GitHub).
  function initialView({ stored = null, todayFirst = true, today = '' } = {}) {
    const last = stored && dashViews().includes(stored.view) ? stored.view : '';
    const fresh = !stored || stored.day !== today;
    return { view: fresh && todayFirst !== false ? TODAY : last || BOARD, day: today };
  }

  return {
    dashViews, FILTER_STATES, chipState, chipLabel, drawerNext, stages, DAY_START, cardStates, inventoryStates, homeStates, edgeState, asksYou, inventoryCounts, stageSections, stageCounts, filterSections, filterCounts, filterLabel, filterTip, dayKey, initialView,
    searchKey, searchSections, noMatchText, shownTip, clearedNote,
  };
})());

// Track on board: the Jira issues assigned to you that Jira has in progress, or in review, with no
// ticket on the board, which GET /api/dashboard's untracked lists out of the to-do lane's fetch
// itself, so that the Board's chip of them and its to-do lane agree. Track on board (POST
// /api/tickets/track) records one on the board, and its open PRs, without a session or a space:
// from the chip's menu, a to-do card's menu, or a drop on Awaiting review or the review lane; and a
// ticket a track left in Research, stopped after the ticket tool's start, from its card's menu.
Object.assign(dashutil, (() => {
  const { TRACK, TRACK_LABEL, TRACK_LEFT, ago, laneOf } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const firstText = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  const paren = s => (s ? ` (${s})` : '');
  const isURL = u => /^https?:\/\//i.test(u || '');
  // What a row of the chip's menu offers, in its order and by what each is called there, a click on
  // the row doing the first: Track on board while a ticket tool records the issue, New Ticket Session,
  // and Open in Jira for an issue with a link.
  const OPEN_IN_JIRA = 'jira';
  const UNTRACKED_ACTS = { [TRACK]: TRACK_LABEL, start: 'Start session…', [OPEN_IN_JIRA]: 'Open in Jira' };
  // Why POST /api/tickets/track tracked nothing, by its 409's error: the ledger has the issue, Jira has
  // it Done or in the merged status, as its detail says, it is an epic, or a submit, a review round or
  // the like of it runs.
  const TRACK_REFUSALS = {
    tracked: key => `${key} is already on the board`,
    done: (key, detail) => detail || `${key} is Done in Jira`,
    epic: (key, detail) => detail || `${key} is an epic: track its children`,
    submitting: (key, detail) => `${key} is busy${paren(detail)}; try again once that is through`,
  };

  // untrackedLabel is the chip's label for n issues.
  const untrackedLabel = n => `${n} in progress in Jira, untracked`;

  // untrackedTip is the chip's tooltip as of now: what it lists, what Track on board does while a ticket
  // tool records the issues, and when the to-do lane's fetch read the list (checked); once that fetch
  // failed (failed, error), it lists the last issues read.
  function untrackedTip({ checked = '', failed = false, error = '' } = {}, now = Date.now()) {
    const read = ago(checked, now);
    return 'Jira issues assigned to you that Jira has in progress, or in review, with no ticket on the board.' +
      (P.feature('ticketTool') ? ` ${TRACK_LABEL} records one, and its open PRs, without starting a session.` : '') +
      (read ? ` Read ${read}.` : '') + (failed ? `\nCannot update your Jira issues: ${firstText(error) || 'twg failed'}; these are the last ones read` : '');
  }

  // untrackedItems are the rows of the chip's menu, an issue of untracked each: {key, summary, status,
  // type, url, acts}, what the to-do lane has of the issue filling in what the list leaves out, acts
  // what the row offers (the keys of UNTRACKED_ACTS).
  function untrackedItems(data) {
    const todo = new Map(list(data && data.todo && data.todo.issues).filter(i => i && i.key).map(i => [i.key, i]));
    return list(data && data.untracked && data.untracked.issues).filter(i => i && i.key).map(i => {
      const t = todo.get(i.key) || {}, url = [i.url, t.url].find(isURL) || '';
      return { key: i.key, summary: i.summary || t.summary || '', status: i.status || t.status || '', type: i.type || t.type || '', url,
        acts: Object.keys(UNTRACKED_ACTS).filter(a => (a !== OPEN_IN_JIRA || url) && (a !== TRACK || P.feature('ticketTool'))) };
    });
  }

  // laneLabel names the lane of the Board a status puts a card in: the review lane for pr-open too.
  const laneLabel = status => P.statusLabel(laneOf(status)) || status || '';

  // trackOutcome is what an answer of POST /api/tickets/track for key (r: {ok, status, json, text})
  // comes to: {ok, text, onBoard}, text its toast: the lane the ticket went to and with how many PRs,
  // and when its open PRs put it elsewhere than the lane its status was asked for (asked), that they
  // did; or why nothing was tracked: a refusal (409), the step of the ticket tool that failed, or the
  // server's message. onBoard says the ticket is on the board, as the server says it is once the
  // tool's start went through, now or in a track before: in Research when a step after it failed, which
  // Track on board in its card's menu takes up again.
  function trackOutcome(key, r, asked = '') {
    const j = (r && r.json) || {}, steps = list(j.steps).filter(Boolean), k = j.key || key;
    if (r && r.ok && j.ok === true) {
      const where = laneLabel(j.status), n = list(j.prs).length;
      if (n && asked && laneOf(asked) !== laneOf(j.status)) return { ok: true, onBoard: true, text: `Tracked ${k} in ${where}, not ${laneLabel(asked)}: it has ${plural(n, 'open PR')}` };
      return { ok: true, onBoard: true, text: `Tracked ${k}${where ? ' in ' + where : ''}${n ? ' with ' + plural(n, 'PR') : ' (no open PR found)'}` };
    }
    const onBoard = !!(r && r.ok && j.onBoard === true);
    if (r && r.status === 409 && Object.hasOwn(TRACK_REFUSALS, j.error)) return { ok: false, onBoard, text: TRACK_REFUSALS[j.error](key, firstText(j.detail)) };
    const bad = steps.find(s => s.exitCode !== 0), said = bad && firstText(bad.output);
    const stopped = bad && `stopped at ${bad.cmd} (exit ${bad.exitCode})${said ? ': ' + said : ''}`;
    if (onBoard) return { ok: false, onBoard, text: `Tracked ${k} in ${laneLabel(TRACK_LEFT)}, but it ${stopped || 'failed'}; ${TRACK_LABEL} in its menu finishes it` };
    const why = stopped || firstText(j.error) || (r && !r.json && firstText(r.text)) || 'the request failed';
    return { ok: false, onBoard, text: `Cannot track ${key}: ${why}` };
  }

  return { UNTRACKED_ACTS, untrackedLabel, untrackedTip, untrackedItems, trackOutcome };
})());

// The Board's search of Jira (GET /api/jira/search), for a query no card matches: the issues it found,
// {key, summary, status, category, type, assignee, mine, url, onBoard, trackable}, a row each with what
// it offers, Assign to me (POST /api/jira/assign) among them, which also shows in the card menu of an
// epic's child and in the drawer of an issue Jira says is not yours.
Object.assign(dashutil, (() => {
  const { TRACK, TRACK_LABEL, searchKey } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const firstText = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const isURL = u => /^https?:\/\//i.test(u || '');
  // The shortest query searched in Jira, and the most issues a search answers.
  const JIRA_SEARCH_MIN = 2, JIRA_SEARCH_LIMIT = 20;
  // What a row of the issues found offers, in its order, by what each is called there.
  const HIT_ACTS = { assign: 'Assign to me', show: 'Show', [TRACK]: TRACK_LABEL, start: 'Start…', jira: 'Open in Jira', copy: 'Copy ticket' };
  // The answers of GET /api/jira/search that asking again cannot change: a query it refuses, and a
  // server that may not run twg.
  const SEARCH_FINAL = [400, 503];

  // jiraQuery is what Jira is searched for a query no card matches: the key it names (searchKey),
  // which a link names however long, else its words, their white space collapsed; '' for words
  // shorter than JIRA_SEARCH_MIN characters.
  function jiraQuery(query) {
    const key = searchKey(query);
    if (key) return key;
    const q = String(query ?? '').trim().split(/\s+/).join(' ');
    return [...q].length >= JIRA_SEARCH_MIN ? q : '';
  }

  // searchOutcome is what an answer of GET /api/jira/search (r: {ok, status, json, text}) comes to:
  // {issues, error, retry}, the issues found, else why there are none in the server's words, retry
  // saying whether asking again may do better, as it may after a failure of the network or of twg,
  // never after an answer of SEARCH_FINAL.
  function searchOutcome(r) {
    if (r && r.ok) return { issues: list(r.json && r.json.issues).filter(i => i && i.key), error: '', retry: false };
    return { issues: [], error: firstText(r && r.text) || 'the request failed', retry: !SEARCH_FINAL.includes(r && r.status) };
  }

  // hitActs are what the row of an issue found offers (HIT_ACTS' keys): Assign to me while Jira says it
  // is not yours (mine false; null tells nothing); Show when the board has a card of it (shown), or,
  // one of your epics, its section (section), else Track on board for one the server says it takes
  // (trackable) that the ledger lacks, while a ticket tool records it; Start…, but for an epic of
  // yours, whose section holds its work; and Open in Jira for one with a link, Copy ticket beside it.
  // The Show / Track slot stands: Show off where neither is offered (hitShowOff says why; w127d2).
  function hitActs(hit, shown, section = false) {
    const acts = hit.mine === false ? ['assign'] : [];
    if (!shown && !section && !hit.onBoard && hit.trackable === true && P.feature('ticketTool')) acts.push(TRACK);
    else acts.push('show');
    if (!section) acts.push('start');
    if (isURL(hit.url)) acts.push('jira', 'copy');
    return acts;
  }

  // hitShowOff is why the Show of an issue found is off ('' when it is on): the board has no card of it.
  const hitShowOff = (hit, shown, section = false) => (shown || section ? '' : 'No card on the board yet');

  // assigneeLabel is the assignee of an issue found as its row says it, {text, tip, none}: you, their
  // name, or unassigned.
  function assigneeLabel(hit) {
    if (hit.mine === true) return { text: 'you', tip: 'Assigned to you in Jira', none: false };
    if (hit.assignee) return { text: hit.assignee, tip: `Assigned to ${hit.assignee} in Jira`, none: false };
    return { text: 'unassigned', tip: 'Unassigned in Jira', none: true };
  }

  // jiraFound heads what a search of Jira found for query: how many issues, in which order when there
  // are several, or that it found none; for a key, which the server searches for as words when it
  // names no issue, neither the issue nor one that names it.
  function jiraFound(query, n) {
    const key = searchKey(query);
    if (!n) return key ? `Jira has no issue ${key} that you can see, nor one that names it` : `No Jira issue matches “${String(query).trim()}”`;
    const order = n >= JIRA_SEARCH_LIMIT ? `, the ${JIRA_SEARCH_LIMIT} updated last` : n > 1 ? ', the latest updated first' : '';
    return `${plural(n, 'issue')} in Jira${order}`;
  }

  // takeOverWords are the words of the hold that takes issue key over from name, its assignee in Jira:
  // {text, done, failed, undone}, as CB.notify.hold takes them.
  const takeOverWords = (key, name) => ({ text: `Taking ${key} from ${name}`, done: `Took ${key} from ${name}: it is yours in Jira`, failed: 'Not taken over', undone: `${name} keeps ${key}` });

  // assignOutcome is what an answer of POST /api/jira/assign for key (r: {ok, status, json, text})
  // comes to: {ok, text, theirs}, text its toast, theirs whose the issue is when that left it alone
  // (409), which the board's failure offers to take over (takeOverWords); else the server's words of what failed.
  function assignOutcome(key, r) {
    const j = (r && r.json) || {};
    if (r && r.ok && j.assigned === true) return { ok: true, theirs: '', text: `Assigned ${j.key || key} to you${j.team ? ' and set its team' : ''}` };
    if (r && r.status === 409 && j.assignee) return { ok: false, theirs: j.assignee, text: `${key} is assigned to ${j.assignee} in Jira` };
    const why = firstText(j.error) || (r && !r.json && firstText(r.text)) || 'the request failed';
    return { ok: false, theirs: '', text: /^could not /.test(why) ? why.charAt(0).toUpperCase() + why.slice(1) : `Cannot assign ${key} to you: ${why}` };
  }

  return { JIRA_SEARCH_MIN, HIT_ACTS, jiraQuery, searchOutcome, hitActs, hitShowOff, assigneeLabel, jiraFound, takeOverWords, assignOutcome };
})());

// Moving a ticket's card (POST /api/tickets/status): moved to the merged lane, a Jira ticket's issue
// goes to the workflow's merged status in Jira first, and moved to the review lane (in-review) to its
// review status (wbprofile.jiraGoal), each while the workflow names it, and when Jira cannot take it
// there the card stays where it was until the user moves it anyway, leaving Jira as it is
// (leaveJira), as the refresh then leaves it too; the Today overseer's moves leave it to the next
// refresh instead (remember false). A card whose move waits for the server takes no other move
// meanwhile. A merged ticket whose issue Jira still has on its way there offers Move Jira to the
// merged status (POST /api/tickets/jira-merged), the step the refresh takes. Moved there from the
// Board, a ticket that keeps something on this machine opens Clean Up first, as the move to the merged
// lane & Clean Up: the move, then the ticket tool's clean (cleanRun), or Just Move.
Object.assign(dashutil, (() => {
  const { jiraWorkflow, isNoTicket } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const firstText = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  const sentence = s => firstText(s).replace(/[.\s]+$/, '');
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
  const MERGED = 'merged';
  // merged is the workflow's merged status, '' while it names none.
  const merged = () => jiraWorkflow().mergedStatus || '';
  // goalOf is the Jira status a move to status walks a Jira ticket's issue to, the merged status when
  // the move names none.
  const goalOf = status => P.jiraGoal(status) || merged();
  // onTheWay are the Jira statuses on the way to the merged status (the workflow's path), in lower
  // case, from which Move Jira to it walks a merged ticket's issue forward.
  const onTheWay = () => list(jiraWorkflow().path).slice(0, -1).map(s => String(s).trim().toLowerCase());

  const isJiraTicket = t => !!t && KEY.test(t.key) && !isNoTicket(t);
  // jiraFollows reports whether moving ticket t to status moves its issue in Jira too: a Jira ticket
  // moved to merged or to in-review, the merged and review lanes, while the workflow names their
  // status (wbprofile.jiraGoal).
  const jiraFollows = (t, status) => !!P.jiraGoal(status) && isJiraTicket(t);

  // statusBody is the body of POST /api/tickets/status moving ticket key to status. leaveJira moves a
  // Jira ticket to the merged or review lane leaving its issue as it is, which the
  // refresh holds to as well, as the user chose in the confirm; remember false leaves the issue to
  // the next refresh, as the Today overseer's moves do. The server holds to leaveJira sent alone,
  // as a page loaded before remember sends it.
  const statusBody = (key, status, { leaveJira = false, remember = true } = {}) => (leaveJira ? { key, status, leaveJira, remember } : { key, status });

  // moveTip says what Move to ▸ status does with ticket t: the ticket tool's set, its issue taken to the
  // lane's Jira status (wbprofile.jiraGoal) first when jiraFollows; with clean, Clean Up opening first,
  // as the move to the merged lane & Clean Up does for a ticket that keeps something on this machine.
  const moveTip = (t, status, { clean = false } = {}) => (jiraFollows(t, status) ? `Move ${t.key} to ${P.jiraGoal(status)} in Jira, then ` : '') +
    `${jiraFollows(t, status) ? 'move it' : `Move ${t.key}`} to ${P.statusLabel(status)} on the board` + (clean ? '; Clean up opens first, to clean up its workspace after the move, or keep it' : '');

  // mergeFirst says what the move to the merged lane & Clean Up does with ticket t, in that order:
  // Move & Clean Up moves it first, a Jira ticket's issue in Jira too, as the ticket tool's clean
  // cleans only merged tickets, then cleans it up; Just Move keeps its workspace.
  const mergeFirst = t => `Move & clean up moves ${t.key} to ${P.statusLabel(MERGED)} first${jiraFollows(t, MERGED) ? ', in Jira too' : ''}, ` +
    `as Clean up only works on merged or done tickets, then cleans it up; Just move only moves it, keeping its workspace.`;

  // cleanRun runs a Clean Up's steps in order: move, the move a clean needs first when it has one (the
  // move to the merged lane & Clean Up's, answering {ok, text}), then clean, the ticket tool's clean with
  // the choices made, only once the ticket moved and unless closed() says the dialog was closed
  // meanwhile: a move declined or failed, or one the dialog was closed during, cleans nothing. Without
  // clean it moves alone (Just Move). It answers {moved, cleaned}, each step's answer, null for a step
  // not run.
  async function cleanRun({ move = null, clean = null, closed = () => false } = {}) {
    const moved = move ? await move() : null;
    const cleaned = clean && (!moved || moved.ok) && !closed() ? await clean() : null;
    return { moved, cleaned };
  }

  // jiraMerged words what moving a ticket to the merged or review lane did in Jira (the
  // answer's jira: {statuses}, as Jira said them before and after each transition), for its toast:
  // the statuses its issue went through, or the one it was in already, where it was left; '' for
  // none read.
  function jiraMerged(step) {
    const statuses = list(step && step.statuses).filter(Boolean);
    if (statuses.length > 1) return statuses.join(' → ');
    return statuses.length ? `${statuses[0]} already` : '';
  }

  // moveOutcome is what an answer of POST /api/tickets/status moving key to status (r: {ok, status,
  // json, text}) comes to: {ok, text, refused}, text its toast, which says what was done in Jira first
  // (jiraMerged), or why the ticket did not move. refused is why Jira could not take the issue to the
  // lane's Jira status (a 502 carrying the step that failed), which the board's failure offers to move
  // past (Move anyway), the ticket having stayed where it was; '' otherwise.
  function moveOutcome(key, status, r) {
    const j = (r && r.json) || {}, step = j.jira || null, did = jiraMerged(step), jira = did ? ` · Jira: ${did}` : '';
    if (r && r.ok && j.ok !== false) return { ok: true, refused: '', text: `${key} moved to ${P.statusLabel(status)}${jira}` };
    if (r && r.status === 502 && step && step.exitCode !== 0) {
      const refused = sentence(step.output) || 'it failed';
      return { ok: false, refused, text: `Jira could not move ${key}${toGoal(status)}: ${refused}; the card stays where it was` };
    }
    const why = firstText(j.output || j.error) || (r && !r.json && firstText(r.text)) || 'the request failed';
    return { ok: false, refused: '', text: `Cannot move ${key}: ${why}${jira}` };
  }

  // toGoal names where a move to status walks a Jira ticket's issue, ' to <status>'; '' for nowhere.
  const toGoal = status => (goalOf(status) ? ' to ' + goalOf(status) : '');

  // moveOnItsWay says why ticket key takes no other move while its move (the board's moves entry,
  // {status, until}, until Infinity until the server answers) waits for the server, as a move to
  // the merged lane does while Jira walks; '' once the server answered, or with no move.
  const moveOnItsWay = (key, move) => (move && move.until === Infinity ? `A move of ${key} is on its way already` : '');

  // jiraBehind reports whether a merged Jira ticket's issue is on its way to the merged status in Jira,
  // as the board read it last: short of there, where Move Jira to the merged status takes it.
  const jiraBehind = t => !!t && t.status === MERGED && jiraFollows(t, MERGED) && !!t.jira && t.jira.category !== 'done' &&
    onTheWay().includes(String(t.jira.status || '').trim().toLowerCase());

  // mergeNoteText words what the refresh keeps of a merged ticket's issue (its jiraMerge: {leave,
  // reached, tries, error, retries}), for the tooltip of its Jira mark; '' for nothing.
  function mergeNoteText(note) {
    if (note && note.leave) return `You moved it to ${P.laneName(MERGED)} leaving Jira as it is, and the refresh leaves it so`;
    if (note && note.reached) return `It was ${merged()} in Jira since it merged, and the refresh leaves it as Jira has it now`;
    if (!note || !note.tries) return '';
    const tried = plural(note.tries, 'try', 'tries');
    return note.retries ? `The refresh could not move it to ${merged()} (${tried}): ${sentence(note.error)}; it tries again on the next refresh`
      : `The refresh could not move it to ${merged()} in ${tried}, and tries no more: ${sentence(note.error)}`;
  }

  // jiraMergedOutcome is what an answer of POST /api/tickets/jira-merged for key (r: {ok,
  // status, json, text}) comes to: {ok, text}, text its toast: what Jira did (`PROJ-12: Jira In
  // Progress → In Review → Ready to Ship`), why Jira could not (a 502 carrying the step), or why the
  // request failed.
  function jiraMergedOutcome(key, r) {
    const j = (r && r.json) || {}, step = j.jira || null;
    if (r && r.ok && step) return { ok: true, text: `${key}: Jira ${jiraMerged(step) || merged()}` };
    if (r && r.status === 502 && step) return { ok: false, text: `Jira could not move ${key}${toGoal(MERGED)}: ${sentence(step.output) || 'it failed'}` };
    const why = firstText(j.error) || (r && !r.json && firstText(r.text)) || 'the request failed';
    return { ok: false, text: `Cannot move ${key} in Jira: ${why}` };
  }

  return { statusBody, jiraFollows, moveTip, mergeFirst, cleanRun, jiraMerged, moveOutcome, moveOnItsWay, jiraBehind, mergeNoteText, jiraMergedOutcome };
})());

// The details drawer's other host: the right panel's Ticket tab beside a workspace (app.js), which
// shows the details of the ticket the workspace is for.
Object.assign(dashutil, (() => {
  const { isNoTicketKey, localOf, prURLsOf } = dashutil;
  const list = v => (Array.isArray(v) ? v : []);
  const JIRA_KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
  // A Jira key in a pull request's title, in any case: PROJ-12, [proj-12].
  const KEY_IN_TITLE = /(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]+-[0-9]+)(?![A-Za-z0-9])/g;
  const PR_SPACE = 'pr'; // the kind of an ask space on a pull request (askspaceutil.PR)
  const REVIEW_SPACE = 'review'; // the kind of an ask space on a ticket's pull requests (askspaceutil.REVIEW)
  const dirOf = path => String(path || '').replace(/(.)\/+$/, '$1');
  const projectOf = key => key.slice(0, key.indexOf('-'));
  // stackutil.js loads first in the page; a page without it knows no stacks
  const ST = typeof stackutil !== 'undefined' ? stackutil : typeof require === 'function' ? require('./stackutil.js') : null;

  // workspaceTicket is the ticket of a workspace (path, its directory) by the board's data (GET
  // /api/dashboard), '' for none. An ask space (ask, its mark as CB.ws.askSpace gives it) on a pull
  // request has the PR's (prTicket), a review space the ticket its marker names (key), the main space
  // none. Another workspace has the ticket whose
  // space or worktree (main checkouts aside, localOf) it is or sits in, the innermost, else the key
  // a ticket workspace of the spaces dir (data.spaces) is named after; a task space and a project
  // of no ticket have none. A group of a ticket's stack (<spaces>/<KEY>-stack/<group>, or a folder in
  // it) is its ticket's space's: its ticket is KEY's.
  function workspaceTicket(data, path, ask = null) {
    const st = ST && !ask ? ST.parseStackPath(dirOf(path)) : null;
    const dir = st && st.group ? st.parent : dirOf(path);
    if (!data || !dir) return '';
    if (ask && ask.kind === REVIEW_SPACE) return JIRA_KEY.test(ask.key) || isNoTicketKey(ask.key) ? ask.key : '';
    if (ask) return ask.kind === PR_SPACE ? prTicket(data, ask) : '';
    const holds = root => !!root && (dir === root || dir.startsWith(root + '/'));
    let key = '', depth = -1;
    for (const t of list(data.tickets)) {
      if (!t || !t.key) continue;
      for (const root of [t.space && t.space.path, ...localOf(t).worktrees].map(dirOf)) {
        if (holds(root) && root.length > depth) { key = t.key; depth = root.length; }
      }
    }
    if (key) return key;
    const space = list(data.spaces).find(s => s && (JIRA_KEY.test(s.key) || isNoTicketKey(s.key)) && holds(dirOf(s.path)));
    return space ? space.key : '';
  }

  // prTicket is the ticket of a PR space's pull request (ask: {url, title}): the board's ticket whose
  // repos list the PR, else the first Jira key in its title of a project the board knows, so that a
  // title's UTF-8 or SHA-256 is none; '' for neither.
  function prTicket(data, ask) {
    const url = String(ask.url || '').toLowerCase();
    const t = url && list(data.tickets).find(x => x && prURLsOf(x).some(u => u.toLowerCase() === url));
    if (t) return t.key;
    const projects = boardProjects(data);
    const key = [...String(ask.title || '').matchAll(KEY_IN_TITLE)].map(m => m[1].toUpperCase()).find(k => projects.has(projectOf(k)));
    return key || '';
  }

  // boardProjects are the Jira projects of the keys the board knows: its tickets', the to-do lane's, the
  // untracked issues', the epics' and their children's.
  function boardProjects(data) {
    const epics = list(data.epics);
    const issues = [...list(data.tickets), ...list(data.todo && data.todo.issues), ...list(data.untracked && data.untracked.issues), ...epics, ...epics.flatMap(e => list(e && e.children))];
    return new Set(issues.filter(i => i && JIRA_KEY.test(i.key)).map(i => projectOf(i.key)));
  }

  return { workspaceTicket };
})());

// Copy ticket: a details view's header, the drawer's and a dock's, has Copy ticket beside Open in
// Jira, and its ▾ Copy key and Copy link: the ticket as Markdown ready to paste into a chat, a doc or
// an agent, with its rich text beside it, which a paste into a chat or a doc keeps the links of.
Object.assign(dashutil, (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (v == null ? '' : String(v));
  const pad = n => String(n).padStart(2, '0');
  const escHTML = s => str(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // copyDay is the day a time falls on by the local clock, 2026-10-21; '' for none.
  function copyDay(t) {
    const ms = Date.parse(str(t));
    if (Number.isNaN(ms)) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // ticketFields is the line under a copied ticket's heading: its type, status, priority, assignee
  // (an issue Jira read with none is Unassigned, what the board knows names none), epic (epic: its
  // parent is one) or parent, and labels, those known.
  function ticketFields(x, epic = false) {
    const p = x.parent && x.parent.key ? x.parent : null, labels = list(x.labels).filter(Boolean);
    return [x.type && `Type: ${x.type}`, x.status && `Status: ${x.status}`, x.priority && `Priority: ${x.priority}`,
      typeof x.assignee === 'string' && (x.assignee ? `Assignee: ${x.assignee}` : 'Unassigned'),
      p && `${epic ? 'Epic' : 'Parent'}: ${p.key}${p.summary ? ' ' + p.summary : ''}`,
      labels.length > 0 && `Labels: ${labels.join(', ')}`].filter(Boolean).join(' · ');
  }

  // mdLink is a Markdown link's destination: what would end it early or split it, escaped.
  const mdLink = url => str(url).replace(/[()\s<>]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));

  // nestHeadings sets Markdown under a heading of the copy's own: its ATX headings, outside fenced code,
  // go down so that the shallowest is level top, none past ######.
  function nestHeadings(md, top) {
    const lines = str(md).split('\n'), levels = [];
    let fence = '';
    for (const line of lines) {
      const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (f && !fence) { fence = f[1]; levels.push(0); continue; }
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) { fence = ''; levels.push(0); continue; }
      const h = !fence && /^ {0,3}(#{1,6})(?=[ \t]|$)/.exec(line);
      levels.push(h ? h[1].length : 0);
    }
    const by = top - Math.min(...levels.filter(Boolean));
    if (!(by > 0)) return lines.join('\n');
    return lines.map((line, i) => (levels[i] ? line.replace(/#+/, m => '#'.repeat(Math.min(6, m.length + by))) : line)).join('\n');
  }

  // withoutTitle is a brief without its title heading, which the copy's heading holds already.
  function withoutTitle(md, title) {
    const m = /^#[ \t]+(.*?)[ \t#]*$/m.exec(md);
    return m && m[1].trim() === title ? (md.slice(0, m.index) + md.slice(m.index + m[0].length)).trim() : md.trim();
  }

  // ticketCopy is what Copy ticket puts on the clipboard of key: {markdown, what}, the Markdown, and
  // what its toast says was copied. Its heading is the key, linked to the issue's page (url), and the
  // summary; the line under it the fields (ticketFields); then the description, Workbench's Markdown
  // of Jira's, and the comments, each under its author and day, their own headings set under those
  // (nestHeadings). Without the issue (null: Jira could
  // not read it, or has not yet, missing saying which, 'error' or 'loading') it is what Workbench
  // knows of it (known: the same fields); a no-ticket item's is its key, title (known.summary) and
  // brief (Markdown).
  function ticketCopy({ key, url = '', issue = null, known = {}, brief = '', epic = false, missing = '' }) {
    const x = issue || known || {}, title = str(x.summary).trim(), fields = ticketFields(x, epic);
    const parts = [`# ${url ? `[${key}](${mdLink(url)})` : key}${title ? ' ' + title : ''}`];
    if (fields) parts.push(fields);
    const desc = issue ? str(issue.description).trim() : '', comments = issue ? list(issue.comments).filter(Boolean) : [];
    if (desc) parts.push('## Description', nestHeadings(desc, 3));
    if (comments.length) parts.push('## Comments');
    for (const c of comments) {
      parts.push(`### ${[str(c.author) || 'Someone', copyDay(c.created)].filter(Boolean).join(' · ')}`);
      if (str(c.body).trim()) parts.push(nestHeadings(str(c.body).trim(), 4));
    }
    const body = brief ? withoutTitle(str(brief), title) : '';
    if (body) parts.push(body);
    const n = comments.length, extras = [desc && 'its description', n && `${n} comment${n === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
    const what = issue ? `${key} as Markdown${extras ? ', with ' + extras : ''}`
      : missing === 'error' ? `what Workbench has of ${key}: Jira could not read it`
        : missing === 'loading' ? `what Workbench has of ${key}: its Jira details are still loading`
          : body ? `${key} as Markdown, with its brief` : `${key} as Markdown: it has no brief yet`;
    return { markdown: parts.join('\n\n') + '\n', what };
  }

  // keyLinkHTML is Copy link's rich text: the key, linked to the issue's page; '' without one.
  const keyLinkHTML = (key, url) => (url ? `<a href="${escHTML(url)}">${escHTML(key)}</a>` : '');

  return { copyDay, ticketFields, nestHeadings, ticketCopy, keyLinkHTML };
})());

// The dev env's lock and its queue (GET /api/dashboard's devEnv: {deployed, lock, queue, notices}; a
// ticket's devEnvLock, devEnvQueue and devEnvParked), named as the profile names the dev env: the Queue
// view's holder, how its session stands and the nudge of a lock handed over while its waiter's wait
// wasn't running, the waiters and the parked; a ticket's lock chip on its Board card and tag on Today,
// what the Release, Park, Resume and Remove confirms say, and what the answers of POST
// /api/devenv/revoke, /api/devenv/queue/move, /remove, /park and /resume come to. A waiter the user
// parked is held apart from the line, with no place, until they resume it (parked): the lock skips it,
// and the ticket tool never drops it. The lock handed to the first waiter is pending until that ticket's
// session takes it up, for the profile's grantIdleMinutes when its wait wasn't running (idle), which
// Workbench tells the session of; the holder a revoke queued again keeps its place for a while (kept)
// for its session to wait again, and a waiter whose wait isn't running keeps it while its ticket has
// a live Claude session (session); one whose hand-over lapsed is passed over until its session runs
// the dev env's rejoin command (passed); a waiter whose wait stopped polling with no session is
// stale, with no place, until the next command of the ticket tool drops it. Without a dev env there is
// no lock to read.
Object.assign(dashutil, (() => {
  const { ago, displayState } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  // J is wsjumputil, whose stateWord is the one word every surface says (N-15). The app loads it
  // before this file; a page that runs the Board without it fails here, loudly, rather than reading
  // a turn that ended as a question.
  const J = () => {
    if (typeof wsjumputil !== 'undefined') return wsjumputil;
    if (typeof require === 'function') return require('./wsjumputil.js');
    throw new Error('dashutil needs wsjumputil.js, the one state word (N-15): load it, and chiputil.js, before dashboard.js');
  };
  const list = v => (Array.isArray(v) ? v : []);
  const str = v => (typeof v === 'string' ? v : '');
  const firstUp = s => s.charAt(0).toUpperCase() + s.slice(1);
  const pad2 = n => String(n).padStart(2, '0');
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // clockAt is the local time of t as a tooltip says it, which never goes stale as an age drawn once
  // would: 17:40, with its day when that is not now's, Oct 19 17:40; '' for no time.
  function clockAt(t, now = Date.now()) {
    const d = new Date(t || '');
    if (Number.isNaN(+d)) return '';
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return d.toDateString() === new Date(now).toDateString() ? hm : `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`;
  }
  // Where the Release confirm queues the holder again (POST /api/devenv/revoke's to): at the back, the
  // ticket tool's default; at the front, next after the waiter the lock goes to; or at a place,
  // counted among the waiters once the lock went.
  const REVOKE_PLACES = ['back', 'front', 'place'];
  // env is the dev env as GET /api/profile names it: {name, waitCmd, rejoinCmd, grantIdleMinutes (how
  // long the lock handed to a waiter whose wait isn't running waits for its session), queueGraceMinutes
  // (how long a waiter whose wait ran out keeps its place with no session)}; {} without one.
  const env = () => P.get().devEnv || {};
  // unprefixed is what the ticket tool printed without the prefix of its lines about the lock, as
  // '<name> lock: ' and '<name> queue: '.
  const unprefixed = (s, prefix) => (s.startsWith(prefix) ? s.slice(prefix.length) : s);

  const devEnvOf = data => (env().name && data && data.devEnv) || {};
  const lockOf = data => { const l = devEnvOf(data).lock; return l && l.ticket ? l : null; };
  const waitersOf = data => list(devEnvOf(data).queue).filter(w => w && w.ticket);
  const live = w => w.pos > 0;
  const passedOver = w => !!str(w.passed);
  const parkedOf = w => !!str(w && w.parked);
  // A notice of before notices had kinds is a revoke's.
  const kindOf = n => str(n && n.kind) || 'revoke';

  // holdOf is the state of a lock's holder's hold on it, as a ticket's lock field says it: active,
  // pending while it waits for the waiter it was handed to, or expired; '' for no lock.
  const holdOf = l => (!l || !l.ticket ? '' : l.state === 'expired' ? 'expired' : l.granted ? 'pending' : 'active');

  // idleOf reports a lock handed over while its waiter's wait wasn't running, still pending: its
  // session has longer to take it up, and Workbench tells it. idle counts only with granted.
  const idleOf = l => holdOf(l) === 'pending' && l.idle === true;

  // queueCount is how many tickets wait for the lock, the Queue tab's badge: the live waiters.
  const queueCount = data => waitersOf(data).filter(live).length;

  // ahead names who a waiter at pos waits behind, as the ticket tool says it: the holder, then the
  // waiters before it, those passed over said so.
  function ahead(devEnv, pos) {
    const l = devEnv && devEnv.lock && devEnv.lock.ticket ? devEnv.lock : null;
    const names = [...(l ? [`${l.ticket} (${{ pending: 'its turn, not taken up yet', expired: 'expired' }[holdOf(l)] || 'holder'})`] : []),
      ...list(devEnv && devEnv.queue).filter(w => w && w.pos > 0 && w.pos < pos).sort((a, b) => a.pos - b.pos).map(w => w.ticket + (passedOver(w) ? ' (passed over)' : ''))];
    return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }

  // waitNote says why a live waiter keeps its place though its wait isn't running, the end of a
  // sentence: passed over after the lock handed to it lapsed (until its session waits again, or you
  // move it), its place kept by its ticket's Claude session, or its wait just ran out; '' for one
  // whose wait runs, or a holder a revoke queued again (kept says that).
  function waitNote(w) {
    if (!w || str(w.kept)) return '';
    if (passedOver(w)) return `passed over, as the lock handed to it lapsed: back in line once its session runs ${P.fill(env().rejoinCmd, { cli: P.get().tool, key: w.ticket })}, or once you move it`;
    if (w.polling !== false) return '';
    if (w.session) return 'its wait isn\'t running: its Claude session keeps its place, and Workbench tells it when its turn comes';
    return `its wait ran out: it keeps its place if its session waits again within ${env().queueGraceMinutes} minutes`;
  }

  // stuckOf reports a parked waiter the ticket tool would not resume: it lives as one in line must by
  // neither its wait, a place kept nor its ticket's session (lives false), so that the line would drop
  // it as dead; parkedNote says so, the end of a sentence, '' for one it resumes.
  const stuckOf = w => !!w && parkedOf(w) && w.lives === false;
  const parkedNote = w => (stuckOf(w) ? 'its wait isn\'t running and its ticket has no live Claude session: it can be resumed once its session waits again' : '');

  // devEnvMark is a ticket's lock chip on its Board card and its tag on Today, read off its devEnvLock,
  // devEnvQueue and devEnvParked, and the dashboard's lock (optional) for the lock's reason and times and
  // who waits ahead: {state, text, tone, label, tip}, state its hold on the lock (active, pending or
  // expired), queued or parked, text the dev env's name for the lock (with a lock beside it), with a
  // place, as dev #2, or parked, as dev parked; null for a ticket neither holding the lock, waiting for
  // it nor parked, and without a dev env. The tip's times are clock times (clockAt), as a card is drawn
  // again only when it changes.
  function devEnvMark(t, devEnv = null, now = Date.now()) {
    const name = env().name;
    if (!t || !t.key || !name) return null;
    const l = devEnv && devEnv.lock && devEnv.lock.ticket === t.key ? devEnv.lock : null, why = l && l.reason ? ` (${l.reason})` : '';
    const at = v => clockAt(v, now);
    switch (t.devEnvLock) {
      case 'active': return { state: 'active', text: name, tone: 'info', label: `${t.key} holds the ${name} lock`,
        tip: `Holds the ${name} lock${why}` + (l && l.expires ? `; it runs out at ${at(l.expires)} unless its session extends it` : '') };
      case 'pending': return { state: 'pending', text: name, tone: 'info', label: `${t.key} was handed the ${name} lock`,
        tip: `Handed the ${name} lock${l && l.since ? ' at ' + at(l.since) : ''}${l && idleOf(l) ? ' while its wait wasn\'t running' : ''}, its turn in the queue${why}; ` +
          (l && l.expires ? `its session has until ${at(l.expires)} to take it up${idleOf(l) ? ', which Workbench tells it' : ''}, or it passes to the next waiter` : 'its session has not taken it up yet') };
      case 'expired': return { state: 'expired', text: name, tone: 'warn', label: `${t.key}'s ${name} lock expired`,
        tip: `Its ${name} lock${why} ran out${l && l.expires ? ' at ' + at(l.expires) : ''}; Workbench hands it to the first waiter, and while nobody waits its session may still extend it` };
    }
    const pos = +t.devEnvQueue || 0, w = list(devEnv && devEnv.queue).find(x => x && x.ticket === t.key);
    if (str(t.devEnvParked)) {
      const wait = !w ? '' : stuckOf(w) ? '; ' + parkedNote(w) : w.polling === false ? '; its wait isn\'t running' : ', and its session keeps its wait running';
      return { state: 'parked', text: `${name} parked`, tone: 'dim', label: `${t.key} is parked in the ${name} queue`,
        tip: `Parked in the ${name} queue at ${at(t.devEnvParked)}${w && w.reason ? ` (${w.reason})` : ''}: apart from the line, it gets no turn until you resume it${wait}` };
    }
    if (pos < 1) return null;
    const behind = ahead(devEnv, pos), note = waitNote(w);
    return { state: 'queued', text: `${name} #${pos}`, tone: 'dim', label: `${t.key} is #${pos} in the ${name} queue`,
      tip: `#${pos} in the ${name} queue${w && w.reason ? ` (${w.reason})` : ''}${w && w.since ? `, waiting since ${at(w.since)}` : ''}${behind ? ', behind ' + behind : ''}` +
        (w && w.kept ? `; the lock was taken from it, and its place is kept until ${at(w.kept)} for its session to wait again` : note ? '; ' + note : '') };
  }

  // sandboxMark is a ticket's sandbox flag on its Board card, the ticket's own ephemeral environment as
  // the ticket tool last read it: {tone, text, head, runs, tip} (head its state and expiry, runs its
  // builds, which the drawer's line shows as they are), tone ok while it is up, warn when it expires within
  // SANDBOX_SOON_MS or its state is unknown, bad once it failed, is gone or ran out, and '' while it is
  // being made; null for a ticket without one.
  const SANDBOX_SOON_MS = 24 * 3600 * 1000;
  const SANDBOX_STATES = { created: ['up', 'ok'], creating: ['being made', ''], error: ['failed', 'bad'], gone: ['gone (expired or deleted)', 'bad'], deleted: ['deleted', 'bad'] };
  function sandboxMark(t, now = Date.now()) {
    const s = t && t.sandbox;
    if (!s || !str(s.id)) return null;
    const exp = Date.parse(str(s.expires)), [word, base] = SANDBOX_STATES[str(s.state)] || [str(s.state) || 'state unknown', 'warn'];
    let tone = base, when = '';
    if (!Number.isNaN(exp) && exp <= now) [tone, when] = ['bad', `, ran out ${ago(s.expires, now)}`];
    else if (!Number.isNaN(exp)) [tone, when] = [tone !== 'bad' && exp - now < SANDBOX_SOON_MS ? 'warn' : tone, `, expires ${ago(s.expires, now)} (${clockAt(s.expires, now)})`];
    // a build's commit as every view shows it (envutil.buildOf): one hash length, uncommitted marked
    const E = typeof envutil !== 'undefined' ? envutil : require('./envutil.js');
    const builds = list(s.deployed).filter(d => d && str(d.app)).map(d => `${d.app}${str(d.commit) ? ' ' + E.buildOf(d.commit).text : ''}`);
    const head = `${s.id}${str(s.label) ? ` (${s.label})` : ''}: ${word}${when}`, runs = builds.length ? 'Runs ' + builds.join(', ') : 'Runs none of its builds yet';
    return { tone, text: str(s.id), head, runs, tip: `Sandbox ${head}\n${runs}` + (str(s.url) ? '\n' + s.url : '') };
  }

  // SESSION_WORDS are a session mark's words, by the state it shows.
  // A waiting session waits on you (a question, a permission): it asks you, as Home says it.
  const SESSION_WORDS = { waiting: 'asks you', turn: 'your turn', working: 'working', starting: 'starting', exited: 'stopped', ended: 'ended', idle: 'idle' };
  const sessionWord = state => SESSION_WORDS[state] || '';

  // markState is the state a card's session mark shows, its lead session's (state) read with the card's
  // edge (edgeState): stopped (exited) only where the edge is red, a session that ended on a workspace
  // that is not stopped 'ended', and a red edge's mark stopped whatever its sessions show.
  const markState = (state, edge) => (edge === 'stopped' ? 'exited' : state === 'exited' ? 'ended' : state);

  // dockWord is the words of each state a card's dock shows (dockState's keys), all in this one place,
  // Your turn the shared state word of the Tree, the header and ⌘J (wsjumputil.TURN_WORD).
  function dockWord(key) {
    return {
      stopped: 'Stopped', asks: 'Asks you', review: 'Review', turn: J().TURN_WORD, clean: 'Clean-up blocked', check: 'Check blocked',
      blocked: 'Blocked', working: 'working', ended: 'ended',
    }[key] || '';
  }

  // dockState is the one state a card's dock shows at its right end, by priority: Stopped (a red edge,
  // or a session mark stopped) › Asks you (an edge that asks you, or a session mark waiting where the
  // edge does not say it is your turn: asksYou words a session at its prompt Your turn) › Review (its hand-off waits on you: canReview, act 'review')
  // › Your turn › Clean-up blocked, Check blocked, each a chip {kind: 'chip', key, word, tone}; else,
  // while nothing needs you, quiet words {kind: 'quiet'}: working while an agent works, ended once its
  // sessions are done; null with no session and nothing blocked. Review is over Your turn: an agent
  // that handed its work off waits at your turn, and the hand-off is what that turn is. A finished
  // ticket (merged or done: finished) is never your turn, as Home files it under Done: only an
  // explicit ask (an ask open, a session waiting on you) still asks you there.
  // edge is the card's state (edgeState), mark its session mark's (markState), '' for none.
  function dockState({ edge = '', mark = '', review = false, cleanBlocked = false, checkBlocked = false, finished = false } = {}) {
    const chip = (key, tone, more) => ({ kind: 'chip', key, word: dockWord(key), ...more, tone });
    if (edge === 'stopped' || mark === 'exited') return chip('stopped', 'stop');
    if (edge === 'waiting' || (mark === 'waiting' && edge !== 'turn')) return chip('asks', 'you');
    if (review) return chip('review', 'you', { act: 'review' });
    if (!finished && (edge === 'turn' || mark === 'turn')) return chip('turn', 'you');
    if (cleanBlocked) return chip('clean', 'block', { short: dockWord('blocked') });
    if (checkBlocked) return chip('check', 'block', { short: dockWord('blocked') });
    if (edge === 'working' || edge === 'starting' || mark === 'working' || mark === 'starting') return { kind: 'quiet', key: 'working', word: dockWord('working'), tone: 'work' };
    return mark ? { kind: 'quiet', key: 'ended', word: dockWord('ended'), tone: 'dim' } : null;
  }

  // dockRound is the round a card's dock shows after its PRs: Merged once its pull requests merged
  // (prs: prSummary), else its review's in short (review: reviewChip), as 'Round 7 · 32 open' or
  // 'Approved'; '' for none.
  const dockRound = (prs, review) => (prs && prs.state === 'merged' ? 'Merged' : (review && review.short) || '');

  // dockRoundShort is dockRound in a narrow dock: a tick once merged or approved, else the round and
  // its open comments, R7 · 32; '' with no review.
  function dockRoundShort(prs, review) {
    if ((prs && prs.state === 'merged') || (review && review.verdict === 'approved')) return '✓';
    if (!review || !review.round) return '';
    return `R${review.round}${review.open ? ` · ${review.open}` : ''}`;
  }

  // dockRoundNum is dockRound in the narrowest dock: a tick once merged or approved, else the round's
  // number alone, its open count dropped; '' with no review.
  function dockRoundNum(prs, review) {
    if ((prs && prs.state === 'merged') || (review && review.verdict === 'approved')) return '✓';
    return review && review.round ? String(review.round) : '';
  }

  // offBoardText is what the need-you chip adds for the n places Home's Needs you holds with no card
  // on the Board: {text: ' +n', label, tip}.
  const offBoardText = n => ({ text: ` +${n}`, label: `${n} more with no card on the Board`,
    tip: `+${n} ${n === 1 ? 'needs' : 'need'} you with no card on the Board (an ask of no workspace, a review space or a project): Home lists ${n === 1 ? 'it' : 'them'}` });

  // LANE_STAGES are the stages of a workspace (steputil.stageWord) each lane stands for, as
  // shellutil.stageOf places a status: In Review is Review until its PRs are open, then Ship. A lane
  // is the ticket's status; its workspace can be at another stage.
  const LANE_STAGES = { research: ['Research', 'Plan'], implementing: ['Implement'], verifying: ['QA'], 'awaiting-review': ['Review'], 'in-review': ['Review', 'Ship'],
    merged: ['Ship', 'Shipped'], staging: ['Ship', 'Shipped'], done: ['Ship', 'Shipped', 'Done'] };

  // stepChip is the stage of a card's workspace when its lane says another: {word, tip}, null when
  // they agree, the workspace has no stage, or the lane (To Do, Parked) stands for none.
  function stepChip(lane, stage, laneName = '') {
    const stages = LANE_STAGES[lane], word = String(stage || '');
    if (!stages || !word || stages.includes(word)) return null;
    return { word, tip: `Its workspace is at ${word}; the lane${laneName ? ` (${laneName})` : ''} is its ticket's status` };
  }

  // footFlags picks what a card's footer shows of its flags ({icon, tone, tip, word}): the worst of those
  // that say something is wrong (tone bad, then warn), {icon, tone, tip, word, more}, more how many others are
  // wrong too, its tip every flag's line, those wrong first; null while none is wrong.
  function footFlags(flags) {
    const rank = f => ({ bad: 0, warn: 1 })[f.tone] ?? 2;
    const all = list(flags).slice().sort((a, b) => rank(a) - rank(b)), wrong = all.filter(f => rank(f) < 2);
    if (!wrong.length) return null;
    return { icon: wrong[0].icon, tone: wrong[0].tone, word: wrong[0].word || '', more: wrong.length - 1, tip: all.map(f => f.tip).join('\n') };
  }

  // HOLDER says how the session of the lock's holder stands, by its display state (dashutil's, gone
  // when its ticket has no live Claude session): the words and their tone, which says how much it
  // holds the others up.
  const HOLDER = {
    waiting: ['waits on you', 'warn'], turn: ['at its turn', 'warn'], working: ['working', 'info'], starting: ['starting', 'info'],
    idle: ['idle', 'dim'], gone: ['session gone', 'bad'],
  };

  // holderSession is how the holder's session stands (lock.session, as GET /api/dashboard gives it):
  // {state, text, tone, since, id, name, tmux}, state its display state or gone, text what it waits
  // for or does, since when it is so (for gone, since its last claude ended, '' when nothing tells);
  // null without one (an older server).
  function holderSession(s) {
    if (!s || !s.state) return null;
    const state = s.state === 'gone' ? 'gone' : displayState({ agent: 'claude', state: s.state, detail: s.detail }), detail = str(s.detail);
    const [words, tone] = HOLDER[state] || [state, 'dim'];
    const said = state === 'waiting' || state === 'working' ? (detail ? `${words}: ${detail}` : words)
      : state === 'idle' && detail && detail !== 'your turn' ? `${words} (${detail})` : words;
    return { state, text: said, tone, since: str(s.since), id: str(s.id), name: str(s.name), tmux: str(s.tmux) };
  }

  // nudgeOf is what became of the nudge that told the holder's ticket its turn came while its wait wasn't
  // running (holder: queueView's; notices: the lock's notices): {lines: [{tone, text}], copy}, a line per
  // session told or not, and copy the nudge for the user to give a session Workbench could not tell (''
  // when none is left); null for a holder no nudge is for.
  function nudgeOf(notices, holder) {
    if (!holder || !holder.idle) return null;
    const mine = list(notices).filter(n => n && kindOf(n) === 'nudge' && n.ticket === holder.key && n.at === holder.since);
    if (!mine.length) return null;
    const line = n => {
      const who = str(n.session), detail = str(n.detail);
      switch (n.state) {
        case 'delivered': return { tone: 'ok', text: `Told ${who} the lock is its own: ${detail}` };
        case 'queued': return { tone: 'warn', text: `The nudge to ${who} waits: ${detail}` };
        case 'failed': return { tone: 'bad', text: `Could not nudge ${who}: ${detail}` };
        case 'dropped': return { tone: 'dim', text: `The nudge to ${who}: ${detail}` };
      }
      return { tone: 'warn', text: `Could not nudge ${holder.key}'s session: ${detail}` };
    };
    const unreached = mine.find(n => ['none', 'failed'].includes(n.state));
    return { lines: mine.map(line), copy: unreached ? str(unreached.text) : '' };
  }

  // queueView is what the Queue view shows: {holder, waiters, stale, parked, deployed, notices}. holder is the
  // lock, {key, title, reason, since, expires, hold, idle, onDevEnv, session, nudge} (idle: handed over
  // while its wait wasn't running; onDevEnv: its ticket's build is what runs on the dev env; session: how
  // its session stands, holderSession; nudge: what became of the nudge, nudgeOf), null while nobody holds
  // it; waiters are the live ones in their order and stale those whose wait stopped with no session, each
  // {key, title, reason, since, seen, kept, passed, note, pos} (kept: until when the place of a holder a
  // revoke queued again is kept for its session, '' for any other; passed: when the lock handed to it
  // lapsed; note: why it keeps its place with no wait running, waitNote; pos 0 for a stale one); parked
  // are those the user parked, apart from the line, each with since when (parked), in the queue's order,
  // stuck when the ticket tool would not resume it, its note saying why (parkedNote); deployed is the
  // build the dev env runs, {ticket, apps, at}, null when none was recorded; notices are the notices of
  // revokes, nudges, parks and resumes.
  function queueView(data) {
    const tickets = new Map(list(data && data.tickets).filter(t => t && t.key).map(t => [t.key, t]));
    const title = key => { const t = tickets.get(key); return str(t && (t.title || (t.jira && t.jira.summary))); };
    const l = lockOf(data), d = devEnvOf(data).deployed, deployed = d && d.ticket ? d : null, notices = list(devEnvOf(data).notices).filter(n => n && n.ticket);
    const rows = waitersOf(data).map(w => ({ key: w.ticket, title: title(w.ticket), reason: str(w.reason), since: str(w.since), seen: str(w.seen),
      kept: str(w.kept), passed: str(w.passed), parked: str(w.parked), stuck: stuckOf(w), note: parkedOf(w) ? parkedNote(w) : live(w) ? waitNote(w) : '',
      pos: live(w) && !parkedOf(w) ? w.pos : 0 }));
    const holder = l && { key: l.ticket, title: title(l.ticket), reason: str(l.reason), since: str(l.since), expires: str(l.expires), hold: holdOf(l), idle: idleOf(l),
      onDevEnv: !!deployed && deployed.ticket === l.ticket, session: holderSession(l.session) };
    if (holder) holder.nudge = nudgeOf(notices, holder);
    return { holder, waiters: rows.filter(w => w.pos).sort((a, b) => a.pos - b.pos), stale: rows.filter(w => !w.pos && !w.parked), parked: rows.filter(w => w.parked),
      deployed, notices };
  }

  // revokePlan is what the Release confirm says of taking key's lock and queueing it again at place
  // (REVOKE_PLACES; n the number of 'place'), as the ticket tool's lock revoke does it: {to, next, at,
  // of, text}: to as POST /api/devenv/revoke takes it, next the waiter the lock goes to, the first not
  // passed over ('' when no other waits, or every other was passed over: it goes free), at the place
  // key queues again among of waiters then, and text saying so, and that the next one's session has
  // the profile's grantIdleMinutes to take it up, as Workbench tells it, when its wait isn't running
  // and no revoke keeps its place.
  // Place 'none', for a holder whose session is gone, has it leave the queue (at 0) with nobody told;
  // 'parked' has it wait apart from the line (at 0), its session told, until you resume it.
  function revokePlan(data, key, place = 'back', n = 0) {
    const others = waitersOf(data).filter(w => live(w) && w.ticket !== key).sort((a, b) => a.pos - b.pos);
    const first = others.find(w => !passedOver(w)), next = first ? first.ticket : '', of = others.length - (first ? 1 : 0) + 1;
    const p = Math.floor(+n);
    const idle = first && first.polling === false && first.session && !str(first.kept)
      ? ` (its wait isn't running, so its session has ${env().grantIdleMinutes} minutes to take it up, and Workbench tells it)` : '';
    const goes = next ? `The lock goes to ${next}, next in the queue${idle},` : others.length ? 'Every other waiter was passed over, so the lock goes free,' : 'Nobody else waits, so the lock goes free,';
    if (place === 'none') {
      return { to: 'none', next, at: 0, of: of - 1, text: `${goes} and ${key} leaves the queue: it has no live Claude session to tell, or to wait for the lock again.` };
    }
    if (place === 'parked') {
      return { to: 'parked', next, at: 0, of: of - 1,
        text: `${goes} and ${key} is parked in the queue, apart from the line: its session is told to stop using ${env().name} and to keep waiting, and it gets no turn until you resume it.` };
    }
    const [to, at] = place === 'front' ? ['front', 1] : place === 'place' && p >= 1 ? [String(p), Math.min(p, of)] : ['back', of];
    return { to, next, at, of,
      text: `${goes} and ${key}'s session is told to stop using ${env().name} and to wait for the lock again. ${key} queues again at #${at} of ${of}${next && at === 1 ? `, next after ${next}` : ''}.` };
  }

  // cliWords is what the ticket tool printed, a line each, without the '<tool>: ' of its refusals.
  const cliWords = out => str(out).split('\n').map(l => unprefixed(l.trim(), `${P.get().tool}: `)).filter(Boolean).join('\n');

  // why is the reason an answer gives for doing nothing: the tool's words, the route's error, else the
  // text of a failure.
  const why = r => { const j = (r && r.json) || {}; return cliWords(j.output) || str(j.error).trim() || (r && !r.json && str(r.text).trim()) || 'the request failed'; };

  // revokeOutcome is what an answer of POST /api/devenv/revoke for key (r: {ok, status, json, text}) comes
  // to: {ok, text, notice}, text the tool's words of what it did, else why it did nothing, and notice how
  // the notice reached the ticket's sessions (toldOf); null when nobody was to be told (a holder whose
  // session is gone, released to none).
  function revokeOutcome(key, r) {
    const j = (r && r.json) || {};
    if (!r || !r.ok || j.ok !== true) return { ok: false, text: `Cannot revoke ${key}'s ${env().name} lock: ${why(r)}`, notice: null };
    return { ok: true, text: firstUp(unprefixed(cliWords(j.output), `${env().name} lock: `)), notice: j.notice ? toldOf(key, j.notice) : null };
  }

  // toldOf is how a notice of the routes (n: their answer's notice) reached key's sessions, {state, tone,
  // text, copy}: delivered, queued or none, in words, ok only once every claude on the ticket was told,
  // with copy the notice itself for the user to give one that could not be: one waiting, one Workbench
  // could not reach, or one outside its terminals ('' once every one was told).
  function toldOf(key, n) {
    const state = ['delivered', 'queued'].includes(n.state) ? n.state : 'none', told = state === 'delivered' && n.outside !== true;
    const head = { delivered: told ? `Told ${key}'s session` : `Told ${key}'s session in the terminals, but not the claude outside them`,
      queued: `The notice to ${key}'s session waits`, none: `Could not tell ${key}'s session` }[state];
    return { state, tone: told ? 'ok' : 'warn', text: `${head}${n.detail ? ': ' + n.detail : ''}`, copy: told ? '' : str(n.text) };
  }

  // parkOutcome is what an answer of POST /api/devenv/queue/park or /resume (verb: park, resume), or of
  // the revoke that parks the holder (verb park), for key comes to, as revokeOutcome: {ok, text, notice},
  // notice null when its sessions were told nothing (it was parked already, or not parked).
  function parkOutcome(verb, key, r) {
    const j = (r && r.json) || {};
    if (!r || !r.ok || j.ok !== true) return { ok: false, text: `Cannot ${verb} ${key}: ${why(r)}`, notice: null };
    const said = [`${env().name} queue: `, `${env().name} lock: `].reduce(unprefixed, cliWords(j.output));
    return { ok: true, text: firstUp(said), notice: j.notice ? toldOf(key, j.notice) : null };
  }

  // parkText is what Park asks before parking the holder key, {title, text} as CB.confirm takes them: the
  // lock goes to the next waiter, as Release's does (revokePlan), and key waits apart from the line.
  function parkText(data, key) {
    return { title: `Park ${key} in the ${env().name} queue?`, text: revokePlan(data, key, 'parked').text };
  }

  // resumeText is what Resume says (a hold's second line) before putting the parked key back in line at the back, {title, text}
  // as CB.confirm takes them: its place, after those who waited meanwhile, its session told, and the lock
  // going to the first waiter when nobody holds it.
  function resumeText(data, key) {
    const at = waitersOf(data).filter(w => live(w) && !parkedOf(w) && w.ticket !== key).length + 1, free = !lockOf(data);
    return { title: `Resume ${key} in the ${env().name} queue?`,
      text: `It rejoins the line at the back, #${at} of ${at}${at > 1 ? ', after those who waited meanwhile' : ''}, and its session is told it is back in line.` +
        (free ? ` Nobody holds the lock, so it goes to the first waiter${at === 1 ? `, ${key}` : ''}.` : '') };
  }

  // queueOutcome is what an answer of POST /api/devenv/queue/move or /remove (verb: move, remove) for key
  // comes to: {ok, text, note}, the tool's words of what it did, else why it did nothing, and note the
  // revoke notices a removal dropped before they reached the ticket's sessions ('' for none).
  function queueOutcome(verb, key, r) {
    const j = (r && r.json) || {};
    if (!r || !r.ok || j.ok !== true) return { ok: false, text: `Cannot ${verb} ${key}: ${why(r)}`, note: '' };
    const dropped = list(j.dropped).filter(s => typeof s === 'string' && s);
    return { ok: true, text: firstUp(unprefixed(cliWords(j.output), `${env().name} queue: `)),
      note: dropped.length ? `The notice still waiting for ${dropped.join(', ')} was dropped, so ${key}'s session is not told to wait for the lock again.` : '' };
  }

  // removeText is what Remove asks before taking key out of the queue, {title, text} as CB.confirm
  // takes them: its session's wait ends, saying so, and it waits again only once told to; the holder a
  // revoke queued again, whose session has not waited since, loses the place kept for it. A revoke
  // notice already typed into its session told it to wait again, so it may join again; one still
  // waiting to be typed is dropped.
  function removeText(data, key) {
    const w = waitersOf(data).find(x => x.ticket === key), notices = list(devEnvOf(data).notices).filter(n => n && n.ticket === key && ['revoke', 'park', 'resume'].includes(kindOf(n)));
    const told = notices.some(n => n.state === 'delivered'), waiting = notices.some(n => n.state === 'queued');
    return { title: `Take ${key} out of the ${env().name} queue?`,
      text: (w && w.kept ? `It loses the place kept for its session to wait again after the lock was taken from it.`
        : w && parkedOf(w) ? `It loses its parked place: its session's wait ends, saying ${key} is no longer in the queue, and it waits again only once told to.`
          : `Its session's wait ends, saying ${key} is no longer in the queue, and it waits again only once told to.`) +
        (told ? ` Workbench's notice told its session to wait for the lock again, so it may join the queue again: tell it not to.` : '') +
        (waiting ? ' The notice still waiting for its session is dropped.' : '') };
  }

  // stepPlace is the place ↑ (delta -1) or ↓ (+1) moves a waiter at pos to among n; 0 when it is at
  // that end already.
  const stepPlace = (pos, delta, n) => { const to = pos + delta; return pos >= 1 && to >= 1 && to <= n ? to : 0; };

  // dropPlace is the place a waiter dragged from place from lands at when dropped before (or with
  // after, behind) the waiter at place over; 0 when that is where it is.
  function dropPlace(from, over, after) {
    const to = over + (after ? 1 : 0) - (from < over + (after ? 1 : 0) ? 1 : 0);
    return from >= 1 && over >= 1 && to !== from ? to : 0;
  }

  // noticeLine is a notice as the Queue view lists it, {tone, text}: delivered, waiting, failed,
  // dropped, or none for a nudge Workbench could tell no session of; its ticket, a nudge, a park or a
  // resume said so, its session and how it went, and when.
  function noticeLine(n, now = Date.now()) {
    const tone = { delivered: 'ok', queued: 'warn', failed: 'bad', none: 'warn' }[n && n.state] || 'dim';
    const when = ago(n && n.updated, now), who = [kindOf(n) === 'revoke' ? '' : kindOf(n), str(n && n.session)].filter(Boolean).join(' to ');
    return { tone, text: `${str(n && n.ticket)} · ${who}: ${str(n && n.detail)}${when ? ` (${when})` : ''}` };
  }

  return { REVOKE_PLACES, clockAt, holdOf, idleOf, queueCount, devEnvMark, sandboxMark, footFlags, sessionWord, markState, dockWord, dockState, dockRound, dockRoundShort, dockRoundNum, offBoardText, stepChip, holderSession, nudgeOf, queueView, revokePlan, cliWords, revokeOutcome, parkOutcome, parkText,
    resumeText, queueOutcome, removeText, stepPlace, dropPlace, noticeLine };
})());

// The Board's Clean up: the finished tickets that keep a workspace, those the dashboard flags cleanup,
// cleaned up after one confirmation as the refresh closes one out (POST /api/tickets/cleanup, whose
// answer is a line of JSON per ticket): its idle terminals killed, the ticket tool's clean, and a
// merged one marked done unless it waits for its release.
Object.assign(dashutil, (() => {
  const { boardLanes, ticketLane, STAGING } = dashutil;
  const P = typeof wbprofile !== 'undefined' ? wbprofile : require('./profile.js');
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const firstText = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  const andList = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

  // cleanupCandidates are the tickets Clean up looks at: those flagged cleanup, in the Board's order,
  // lane by lane, the Done lane's whatever their age; moves maps the keys a move is taking somewhere to
  // the status it takes them to.
  const cleanupCandidates = (data, moves = new Map()) => boardLanes(data, { showOlder: true, moves })
    .flatMap(l => l.items.filter(t => t && t.key && list(t.flags).includes('cleanup')));

  // cleanupLabel is the header button's {text, tip} for n candidates.
  function cleanupLabel(n) {
    if (!n) return { text: 'Clean up 0', tip: 'No finished ticket has a workspace left' };
    const which = n === 1 ? 'the finished ticket that keeps' : `the ${n} finished tickets that keep`;
    return { text: `Clean up ${n}`, tip: `Clean up ${which} a workspace, as the refresh closes one out: idle terminals killed, its workspace removed, ` +
      'and a merged one marked done; it shows what goes and asks first' };
  }

  // cleanupWhat is the dialog's one line on what a cleanup removes; cleanupGoes is all it
  // removes, [icon, words] each, and CLEANUP_KEEPS what it leaves, for the dialog's What goes fold.
  const cleanupWhat = () => 'Removes each workspace and its merged branches; nothing is forced.';
  const cleanupGoes = () => [['terminal', 'Its idle terminals'], ['folder', `Its space, with the docs and captures in its ${P.get().spaceDocsFolder}`],
    ['branch', 'Its worktrees, and its branches once merged'], ['bot', 'Its Agent tab conversations'], ['comment', 'Its review, set aside first'],
    ['diff', 'Its editor drafts'], ['refresh', 'A queued pull'], ['lock', 'Its hold on the dev env']];
  const CLEANUP_KEEPS = 'A ticket it would refuse, or with work running, is left as it is; each row says what goes for it.';

  // cleanupLane names the lane of a candidate, as the Board names it.
  const cleanupLane = t => { const lane = ticketLane(t); return lane === STAGING ? P.laneName(STAGING) : P.statusLabel(lane); };

  // cleanupStays says where a merged ticket the cleanup does not mark done stays: in its lane, waiting
  // for its release; '' for a done one, or one marked done.
  const cleanupStays = (t, line) => (t && t.status === 'merged' && line && !line.markDone ? `stays in ${cleanupLane(t)} until Jira has it done` : '');

  // END_KEPT says why live work stays while End sessions is off, and END_KEPT_BY why what goes with it
  // stays then, by kind, as the server words them (ticketend.go): the dev env's lock its sessions may
  // still use, a conversation whose answer is being written, the board's marks of the terminals.
  const END_KEPT = 'End sessions is off, so it runs on';
  const END_KEPT_BY = {
    devenv: 'its sessions run on, and may still use it',
    answering: 'End sessions is off, so its answer is written on',
    marks: 'kept with its terminals, which run on',
  };

  // endLines are the lines of what else a ticket leaves beyond its tool's clean, one per kind, from a
  // preview's belongings or an outcome's ended ([{kind, what, names, goes, live, busy, note, why}], as
  // POST /api/tickets/clean, /cleanup and /todo answer them): {kind, text, goes, busy, note, why},
  // text the kind counted with its names. With live false (End sessions off) a preview's live work,
  // and what goes with it, stays.
  function endLines(items, { live = true } = {}) {
    return list(items).filter(b => b && b.what).map(b => {
      const kept = !live && !!b.live, goes = !!b.goes && !kept, names = list(b.names).filter(Boolean);
      return { kind: b.kind || '', text: b.what + (names.length ? ': ' + names.join(', ') : ''), goes, busy: goes && !!b.busy,
        note: b.note || '', why: kept ? END_KEPT_BY[b.kind] || END_KEPT : b.why || '' };
    });
  }

  // endSummary sums an outcome's ended up for a line of text: {went, kept}, what went and what stayed
  // with why, each as a sentence of its kinds, '' for none.
  function endSummary(items) {
    const lines = endLines(items), went = lines.filter(l => l.goes), kept = lines.filter(l => !l.goes);
    return { went: went.length ? `ended ${andList(went.map(l => l.text.split(': ')[0]))}` : '',
      kept: kept.length ? `kept ${kept.map(l => l.text.split(': ')[0] + (l.why ? ` (${l.why})` : '')).join('; ')}` : '' };
  }

  // cleanupPlan is a row's plan from its dry run's line ({ok, reason, steps, sessions, markDone,
  // belongings}): {ok, goes, then}: what the ticket tool's clean would remove, the dry run's lines
  // after its first, one a line, as the server words them (the home directory as ~), the terminals
  // killed and what else of the ticket ends, or stays and why, a line each, then whether it is marked
  // done or where it stays; for a ticket that cannot be cleaned up now, ok false and goes its reason.
  function cleanupPlan(t, line) {
    if (!line || !line.ok) return { ok: false, goes: (line && line.reason) || 'it cannot be cleaned up now', then: '' };
    const dry = list(line.steps)[0], items = String((dry && dry.output) || '').split('\n').slice(1).map(s => s.trim()).filter(Boolean);
    const kills = list(line.sessions);
    const ends = endLines(line.belongings).filter(l => l.kind !== 'terminals').map(l => (l.goes ? `ends ${l.text}` : `keeps ${l.text}${l.why ? ` (${l.why})` : ''}`));
    const goes = [...items, ...(kills.length ? [`kills ${kills.join(', ')}`] : []), ...ends];
    const tool = items.filter(x => x !== 'nothing to remove').length; // its first lines are the tool's own, shown as it wrote them
    return { ok: true, goes: goes.length ? goes.join('\n') : 'nothing to remove', then: line.markDone ? 'marks it done' : cleanupStays(t, line), tool };
  }

  // cleanupKilled says which terminals of a ticket not cleaned up its cleanup killed before the step
  // that failed, '' for none.
  function cleanupKilled(line) {
    const killed = list(line && line.killed);
    if (!killed.length || line.ok) return '';
    return killed.length === 1 ? `its terminal ${killed[0]} was killed` : `its terminals ${andList(killed)} were killed`;
  }

  // CLEANUP_LOST is the outcome of a row the run gave no answer for as its answer broke off: the server
  // goes on with a run whose client left, so it may be cleaning the ticket up still.
  const CLEANUP_LOST = 'No answer: the connection broke, and the server may still be cleaning it up; the Board shows how it ends';

  // cleanupOutcome is a row's outcome from its line of the run: {ok, text}: cleaned up, and marked done
  // or where it stays, or why not, in the ticket tool's words, and the terminals killed before it
  // failed.
  function cleanupOutcome(t, line) {
    if (!line) return { ok: false, text: 'Not cleaned up: the cleanup gave no answer for it' };
    if (!line.ok) return { ok: false, text: [firstText(line.reason) ? line.reason : 'Not cleaned up', cleanupKilled(line)].filter(Boolean).join('; ') };
    const stays = cleanupStays(t, line), ends = endSummary(line.belongings);
    const head = line.markDone ? 'Cleaned up and marked done' : stays ? `Cleaned up; ${stays}` : 'Cleaned up';
    return { ok: true, text: [head, ends.went, ends.kept].filter(Boolean).join('; ') };
  }

  // cleanupSummary is the toast of a run's lines: the tickets cleaned up, by key when one or two, and
  // those not, the one's reason when one, with the terminals killed of those not; then how many it
  // got no answer for (lost), as its answer broke off.
  function cleanupSummary(lines, lost = 0) {
    const ok = list(lines).filter(l => l && l.ok).map(l => l.key), not = list(lines).filter(l => l && !l.ok);
    const parts = [];
    if (ok.length) parts.push(`Cleaned up ${ok.length <= 2 ? andList(ok) : plural(ok.length, 'ticket')}`);
    if (not.length === 1) parts.push([`${not[0].key} not: ${firstText(not[0].reason)}`, cleanupKilled(not[0])].filter(Boolean).join('; '));
    else if (not.length) {
      const killed = not.filter(cleanupKilled).map(l => l.key);
      parts.push(`${not.length} not cleaned up` + (killed.length ? `, the terminals of ${andList(killed)} killed` : ''));
    }
    if (lost) parts.push(`no answer for ${plural(lost, 'ticket')}: the connection broke, and the server may still be cleaning ${lost === 1 ? 'it' : 'them'} up`);
    const text = parts.join('; ');
    return text ? text[0].toUpperCase() + text.slice(1) : 'Nothing was cleaned up';
  }

  // jsonLines takes the complete lines of JSON out of what a stream gave so far (text): {lines, rest},
  // rest the line it has not ended yet, which end (the stream ended) takes too. A line that does not
  // parse is left out.
  function jsonLines(text, end = false) {
    const parts = String(text || '').split('\n'), rest = end ? '' : parts.pop();
    const lines = [];
    for (const p of parts) {
      if (!p.trim()) continue;
      try { lines.push(JSON.parse(p)); } catch { /* a line cut short or garbled */ }
    }
    return { lines, rest };
  }

  return { CLEANUP_LOST, END_KEPT, END_KEPT_BY, cleanupCandidates, cleanupLabel, cleanupWhat, cleanupGoes, CLEANUP_KEEPS, cleanupLane, endLines, endSummary, cleanupPlan, cleanupOutcome, cleanupSummary, jsonLines };
})());

// Clean Up of a workspace that is no ticket's on the Board and no ask space (POST
// /api/workspaces/cleanup): which folders it is for, and how its dialog words the server's line.
Object.assign(dashutil, (() => {
  const list = v => (Array.isArray(v) ? v : []);
  const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
  const tilde = p => String(p || '').replace(/^\/(Users|home)\/[^/]+/, '~').replace(/\/+$/, '');

  // localWorkspace says whether path is a workspace folder right in spaces (the spaces dir as the
  // profile names it, or as the Board's data has it, or both in a list): not a ticket's stack, not a shelf (a dot or underscore folder, archive). False while
  // spaces is unknown, so that no project of the config is ever offered a clean up.
  function localWorkspace(path, spaces) {
    const p = tilde(path), dirs = (Array.isArray(spaces) ? spaces : [spaces]).map(tilde).filter(Boolean), name = p.split('/').pop();
    if (!p || !name || !dirs.includes(p.split('/').slice(0, -1).join('/'))) return false;
    return !/^[._]/.test(name) && name.toLowerCase() !== 'archive' && !name.endsWith('-stack');
  }

  // wsCleanTree words a worktree's state: '' while nothing of it would be lost.
  function wsCleanTree(t) {
    if (!t) return '';
    if (t.unreadable) return 'git cannot read it';
    return [t.dirty ? plural(t.dirty, 'uncommitted file') : '', t.unpushed ? `${plural(t.unpushed, 'commit')} no remote branch holds` : ''].filter(Boolean).join(' · ');
  }

  // wsCleanPlan is what the dialog shows of the server's line (a preview's or an outcome's): a row
  // per worktree, {name, branch, note, warn}, then one for the terminals that end and one for what
  // else the folder holds; the context line; whether Force is offered (blocked) and what the action
  // says. A line that is neither ok nor forceable cannot go at all (stuck names why).
  function wsCleanPlan(line) {
    const l = line || {}, trees = list(l.trees), sessions = list(l.sessions), others = list(l.others);
    const rows = trees.map(t => { const note = wsCleanTree(t); return { name: t.name, branch: t.branch || '', note: note || 'nothing unsaved', warn: !!note }; });
    if (sessions.length) rows.push({ name: `Ends ${plural(sessions.length, 'terminal')}`, branch: '', note: sessions.join(', '), warn: !!l.atWork });
    if (others.length) rows.push({ name: 'Also in the folder', branch: '', note: others.join(', '), warn: true });
    const blocked = !l.ok && !!l.forceable;
    return {
      rows, blocked, stuck: !l.ok && !l.forceable ? String(l.reason || 'It cannot be cleaned up') : '',
      goes: trees.length ? `Removes ${plural(trees.length, 'worktree')} and the folder. Branches stay in the clones.` : 'Removes the folder. It holds no worktree.',
      action: trees.length ? `Remove ${plural(trees.length, 'worktree')}` : 'Remove folder',
      force: 'Force: remove it with what is unsaved' + (l.atWork ? ', ending the terminal at work' : ''),
    };
  }

  // wsCleanDone is the toast of a workspace cleaned up.
  // spacesDirOf is the folder the Board's spaces (data.spaces) sit in, as the server has it; '' for none.
  function spacesDirOf(data) {
    const sp = list(data && data.spaces).find(x => x && typeof x.path === 'string' && x.path.includes('/'));
    return sp ? sp.path.slice(0, sp.path.lastIndexOf('/')) : '';
  }

  const wsCleanDone = (name, line) => `Removed ${name}` + (list(line && line.killed).length ? `; ended ${line.killed.join(', ')}` : '');

  return { localWorkspace, spacesDirOf, wsCleanTree, wsCleanPlan, wsCleanDone };
})());

if (typeof module !== 'undefined') module.exports = dashutil;
